import type { Env } from '../env';
import { randomToken, sha256hex } from '../crypto';
import { HttpError, getCookie, isHttps, now, setCookie } from '../http';

export interface AdminCtx { user: { id: string; email: string; name: string }; kind: 'sso' | 'breakglass' | 'enrol'; sessionHash: string }

const ABSOLUTE_MS = 12 * 3600_000;
const IDLE_MS = 4 * 3600_000;
/** First break-glass sign-in: only long enough to register the authenticator. */
export const ENROL_MS = 15 * 60_000;
/** The break-glass account is for emergencies: one hour, and 20 minutes of quiet ends it. */
export const BREAKGLASS_MS = 3600_000;
const BREAKGLASS_IDLE_MS = 20 * 60_000;

export const cookieName = (req: Request) => (isHttps(req) ? '__Host-qa_session' : 'qa_session');

export async function createSession(env: Env, req: Request, userId: string, kind: 'sso' | 'breakglass' | 'enrol'): Promise<string> {
  const id = randomToken(32);
  const t = Date.now();
  const life = kind === 'enrol' ? ENROL_MS : kind === 'breakglass' ? BREAKGLASS_MS : ABSOLUTE_MS;
  await env.AUTHDB.prepare('INSERT INTO sessions (id_hash, user_id, kind, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?,?)')
    .bind(await sha256hex(id), userId, kind, new Date(t).toISOString(), new Date(t).toISOString(), new Date(t + life).toISOString()).run();
  return setCookie(cookieName(req), id, { maxAge: Math.floor(life / 1000), secure: isHttps(req) });
}

export function clearCookie(req: Request): string {
  return setCookie(cookieName(req), '', { maxAge: 0, secure: isHttps(req) });
}

/**
 * The session is re-checked against the database on every request: the person must still be on the allowed list and active,
 * the session must be inside both its absolute and idle limits.
 */
export async function getAdmin(env: Env, req: Request): Promise<AdminCtx | null> {
  const id = getCookie(req, cookieName(req));
  if (!id) return null;
  const h = await sha256hex(id);
  const row = await env.AUTHDB.prepare(
    `SELECT s.kind, s.last_seen_at, s.expires_at, u.id, u.email, u.name, u.active
       FROM sessions s JOIN admin_users u ON u.id = s.user_id WHERE s.id_hash = ?`,
  ).bind(h).first<{ kind: 'sso' | 'breakglass' | 'enrol'; last_seen_at: string; expires_at: string; id: string; email: string; name: string; active: number }>();
  if (!row) return null;
  const t = Date.now();
  const dead = !row.active || Date.parse(row.expires_at) < t || Date.parse(row.last_seen_at) + (row.kind === 'sso' ? IDLE_MS : BREAKGLASS_IDLE_MS) < t;
  if (dead) {
    await env.AUTHDB.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(h).run();
    return null;
  }
  if (t - Date.parse(row.last_seen_at) > 5 * 60_000) await env.AUTHDB.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?').bind(now(), h).run();
  return { user: { id: row.id, email: row.email, name: row.name }, kind: row.kind, sessionHash: h };
}

export async function requireAdmin(env: Env, req: Request): Promise<AdminCtx> {
  const a = await getAdmin(env, req);
  if (!a) throw new HttpError(401, 'Sign in required', 'signin');
  return a;
}

export async function endSession(env: Env, req: Request): Promise<void> {
  const id = getCookie(req, cookieName(req));
  if (id) await env.AUTHDB.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(await sha256hex(id)).run();
}

/** Mutating requests must come from this site: an Origin header that matches. (Cookies are also SameSite=Lax.) */
export function checkOrigin(req: Request): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
  const o = req.headers.get('origin');
  if (!o || o !== new URL(req.url).origin) throw new HttpError(403, 'Cross-site request refused');
}
