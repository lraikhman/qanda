import type { Env } from './env';
import { HttpError } from './http';
import { getSettings } from './settings';

// Cloudflare Turnstile (bot check). Keys and switches are set in Settings > Bot check; the secret key is encrypted like the other secrets.
// It protects the Microsoft sign-in button and the respondent's Submit. It deliberately does NOT cover the break-glass sign-in or
// the first-run flow: a wrong Turnstile key must never be able to lock everyone out.

const VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export interface TurnstileCfg { siteKey: string; secretKey: string; admin: boolean; respond: boolean }

export async function loadTurnstile(env: Env): Promise<TurnstileCfg | null> {
  const s = await getSettings(env, 'turnstile.');
  if (!s.site_key || !s.secret_key) return null;
  return { siteKey: s.site_key, secretKey: s.secret_key, admin: s.admin === '1', respond: s.respond === '1' };
}

/** Check a token with Cloudflare. Fails closed: if Cloudflare cannot be reached the answer is no. */
export async function verifyTurnstile(env: Env, req: Request, token: unknown, cfg: Pick<TurnstileCfg, 'secretKey'>): Promise<void> {
  if (typeof token !== 'string' || !token || token.length > 2048) throw new HttpError(400, 'Please complete the check first.', 'turnstile');
  let ok = false;
  try {
    const body: Record<string, string> = { secret: cfg.secretKey, response: token };
    const ip = req.headers.get('cf-connecting-ip');
    if (ip) body.remoteip = ip;
    const r = await fetch(env.TURNSTILE_VERIFY_URL || VERIFY, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    ok = r.ok && ((await r.json()) as { success?: boolean }).success === true;
  } catch {
    throw new HttpError(503, 'The bot check could not be reached. Try again in a moment.', 'turnstile');
  }
  if (!ok) throw new HttpError(400, 'The check did not pass. Try it again.', 'turnstile');
}

/** For a page: the public site key if that page is protected, else null. */
export async function publicTurnstile(env: Env, scope: 'admin' | 'respond'): Promise<string | null> {
  const c = await loadTurnstile(env);
  return c && c[scope] ? c.siteKey : null;
}

/** Enforce on a request if the scope is protected. */
export async function requireTurnstile(env: Env, req: Request, scope: 'admin' | 'respond', token: unknown): Promise<void> {
  const c = await loadTurnstile(env);
  if (c && c[scope]) await verifyTurnstile(env, req, token, c);
}
