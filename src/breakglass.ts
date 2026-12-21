import type { Env } from './env';
import { HttpError, isHttps, now } from './http';
import { b64url, decrypt, encrypt, fromB64url, safeEqual, sha256hex } from './crypto';
import { BREAKGLASS_MS, createSession, type AdminCtx } from './auth/session';
import { logEvent, publicBase } from './data';
import { base32Encode, matchTotp } from './totp';
import QR from 'qrcode/lib/core/qrcode.js';
import { loadEmailConfig, sendAndLog } from './mail/ses';
import { emailBrand, getBrand } from './brand';
import { breakglassUsed } from './mail/templates';
import { tlsGroup } from './posture';

// The break-glass account is the way in when Microsoft sign-in is broken or not set up yet. `npm run setup` (tools/breakglass.mjs)
// creates it with a username and a long password. The first sign-in (password only) opens a short "enrol" session that can do
// one thing: register an authenticator app and receive recovery keys, in the UI. From then on, signing in needs the username,
// the password AND a code from the app (or one single-use recovery key in place of the code). Sessions last one hour.

export const PBKDF2_ITERATIONS = 100_000; // the most Workers allow
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60_000;
export const TOTP_AAD = 'breakglass.totp';

/** Crockford base32 without the look-alikes: people type these from paper. Case, dashes and spaces do not matter. */
export const normCode = (s: string) => s.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return b64url(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

const USERNAME_RE = /^[a-z0-9][a-z0-9._@+-]{2,63}$/;

/**
 * Deploy to Cloudflare button route: when INITIAL_BREAKGLASS_PASSWORD is set and no break-glass account exists, make one from it. It runs
 * only when there is no account, so changing or leaving the secret afterwards changes nothing. Once an authenticator is registered the
 * password alone no longer signs in, and the authenticator is registered in the UI as always.
 */
export async function ensureInitialBreakglass(env: Env): Promise<void> {
  const secret = env.INITIAL_BREAKGLASS_PASSWORD;
  if (!secret || (await load(env))) return;
  if (normCode(secret).length < 16) { await logEvent(env, 'break-glass', null, 'breakglass.initial.refused', 'INITIAL_BREAKGLASS_PASSWORD needs at least 16 letters or digits'); return; }
  const wanted = (env.INITIAL_BREAKGLASS_USERNAME || '').trim().toLowerCase();
  const username = USERNAME_RE.test(wanted) ? wanted : 'break-glass';
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = `pbkdf2$${PBKDF2_ITERATIONS}$${b64url(salt)}$${await pbkdf2(normCode(secret), salt, PBKDF2_ITERATIONS)}`;
  const at = now();
  await env.AUTHDB.batch([
    env.AUTHDB.prepare("INSERT OR IGNORE INTO admin_users (id, email, name, active, created_at, breakglass) VALUES ('breakglass', 'break-glass@qanda.invalid', 'Break-glass account', 1, ?, 1)").bind(at),
    env.AUTHDB.prepare("INSERT OR IGNORE INTO breakglass (id, user_id, username, pw_hash, created_at) VALUES (1, 'breakglass', ?, ?, ?)").bind(username, hash, at),
  ]);
  await logEvent(env, 'break-glass', null, 'breakglass.created', 'from the initial secret');
}

export async function checkPassword(stored: string, password: string): Promise<boolean> {
  const [alg, it, salt, hash] = stored.split('$');
  const iterations = Number(it);
  if (alg !== 'pbkdf2' || !salt || !hash || !Number.isInteger(iterations) || iterations < 1000 || iterations > PBKDF2_ITERATIONS) return false;
  return safeEqual(await pbkdf2(normCode(password), fromB64url(salt), iterations), hash);
}

interface Row {
  user_id: string; username: string; pw_hash: string; totp_enc: string | null; totp_last_step: number; pending_totp_enc: string | null; pending_at: string | null;
  enrolled_at: string | null; failed: number; locked_until: string | null; created_at: string; last_used_at: string | null;
}
const load = (env: Env) => env.AUTHDB.prepare('SELECT * FROM breakglass WHERE id = 1').first<Row>();

export const normUser = (s: string) => s.trim().toLowerCase();

export async function breakglassStatus(env: Env) {
  const r = await load(env);
  if (!r) return { configured: false as const };
  const left = (await env.AUTHDB.prepare('SELECT COUNT(*) AS n FROM breakglass_keys WHERE used_at IS NULL').first<{ n: number }>())!.n;
  const locked = !!r.locked_until && Date.parse(r.locked_until) > Date.now();
  return { configured: true as const, username: r.username, enrolled: !!r.totp_enc, enrolledAt: r.enrolled_at, createdAt: r.created_at, lastUsedAt: r.last_used_at, recoveryKeysLeft: left, locked };
}

export async function breakglassAvailable(env: Env): Promise<boolean> {
  return !!(await env.AUTHDB.prepare('SELECT 1 AS x FROM breakglass WHERE id = 1').first());
}

const REFUSED = 'Those details are not right.';

/**
 * Returns the session cookie, and whether the authenticator still has to be registered (then the session is an "enrol" one).
 * The same message for a wrong username, password or code, and a lock-out after 5 misses.
 */
export async function breakglassLogin(env: Env, req: Request, ec: ExecutionContext, userIn: unknown, passwordIn: unknown, codeIn: unknown): Promise<{ cookie: string; enrol: boolean }> {
  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  if (typeof userIn !== 'string' || typeof passwordIn !== 'string' || (codeIn !== undefined && typeof codeIn !== 'string') || userIn.length > 100 || passwordIn.length > 100 || (codeIn ?? '').length > 100) throw new HttpError(400, REFUSED);
  const row = await load(env);
  if (!row) {
    await pbkdf2(normCode(passwordIn), new Uint8Array(16), PBKDF2_ITERATIONS); // same work as a real attempt
    throw new HttpError(403, REFUSED);
  }
  if (row.locked_until && Date.parse(row.locked_until) > Date.now()) {
    await logEvent(env, 'break-glass', null, 'breakglass.locked', `refused while locked, ${ip}`);
    throw new HttpError(429, 'Too many wrong attempts. Try again in a few minutes.');
  }

  const fail = async (why: string): Promise<never> => {
    const n = row.failed + 1;
    if (n >= MAX_FAILS) await env.AUTHDB.prepare('UPDATE breakglass SET failed = 0, locked_until = ? WHERE id = 1').bind(new Date(Date.now() + LOCK_MS).toISOString()).run();
    else await env.AUTHDB.prepare('UPDATE breakglass SET failed = ? WHERE id = 1').bind(n).run();
    await logEvent(env, 'break-glass', null, n >= MAX_FAILS ? 'breakglass.locked' : 'breakglass.refused', `${why}, ${ip}`);
    throw new HttpError(403, REFUSED);
  };

  const userOk = await safeEqual(normUser(userIn), row.username);
  const pwOk = await checkPassword(row.pw_hash, passwordIn);
  if (!userOk || !pwOk) return fail(!userOk ? 'wrong username' : 'wrong password');

  // Authenticator not registered yet: the password alone opens a session that can only register it.
  if (!row.totp_enc) {
    await env.AUTHDB.prepare('UPDATE breakglass SET failed = 0, locked_until = NULL, last_used_at = ? WHERE id = 1').bind(now()).run();
    const cookie = await createSession(env, req, row.user_id, 'enrol');
    await logEvent(env, 'break-glass', null, 'breakglass.signin.enrol', `password only, authenticator not registered yet, ${ip}`);
    ec.waitUntil(alertAdmins(env, req, 'enrol', ip, 0).catch(() => undefined));
    return { cookie, enrol: true };
  }

  const code = (codeIn ?? '').replace(/\s+/g, '');
  let how: 'totp' | 'recovery' | null = null;
  if (/^\d{6}$/.test(code)) {
    const step = await matchTotp(await decrypt(env, row.totp_enc, TOTP_AAD), code);
    // A code works once: its step has to be newer than the last one used. The UPDATE is the atomic check.
    if (step !== null) {
      const r = await env.AUTHDB.prepare('UPDATE breakglass SET totp_last_step = ?1 WHERE id = 1 AND totp_last_step < ?1').bind(step).run();
      if (r.meta.changes === 1) how = 'totp';
    }
  } else if (code) {
    const h = await sha256hex(normCode(code));
    const r = await env.AUTHDB.prepare('UPDATE breakglass_keys SET used_at = ? WHERE hash = ? AND used_at IS NULL').bind(now(), h).run();
    if (r.meta.changes === 1) how = 'recovery';
  }
  if (!how) return fail('wrong or reused code');

  await env.AUTHDB.prepare('UPDATE breakglass SET failed = 0, locked_until = NULL, last_used_at = ? WHERE id = 1').bind(now()).run();
  const cookie = await createSession(env, req, row.user_id, 'breakglass');
  const left = (await env.AUTHDB.prepare('SELECT COUNT(*) AS n FROM breakglass_keys WHERE used_at IS NULL').first<{ n: number }>())!.n;
  const detail = `${how === 'totp' ? 'authenticator code' : `recovery key (${left} left)`}, ${ip}, tls ${tlsGroup(req)}`;
  await logEvent(env, 'break-glass', null, how === 'recovery' ? 'breakglass.signin.recovery' : 'breakglass.signin', detail);
  ec.waitUntil(alertAdmins(env, req, how, ip, left).catch(() => undefined));
  return { cookie, enrol: false };
}

// ---------------------------------------------------------------- registering the authenticator in the UI
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const makeCode = (len: number, group: number) => {
  let s = '';
  for (const x of crypto.getRandomValues(new Uint8Array(len))) s += CROCKFORD[x & 31]; // 32 symbols: every value equally likely
  return s.match(new RegExp(`.{1,${group}}`, 'g'))!.join('-');
};
const PENDING_MS = 15 * 60_000;

/** Draw the QR here (the browser has no QR library): size and rows of 0/1, which the page paints on a canvas. */
function qrMatrix(text: string): { size: number; rows: string[] } {
  const q = QR.create(text, { errorCorrectionLevel: 'M' });
  const size: number = q.modules.size, data: Uint8Array = q.modules.data;
  const rows: string[] = [];
  for (let y = 0; y < size; y++) { let r = ''; for (let x = 0; x < size; x++) r += data[y * size + x] ? '1' : '0'; rows.push(r); }
  return { size, rows };
}

/**
 * Step 1: make a new authenticator secret and show it. It is stored as pending and only becomes live once a code from it is confirmed.
 * Allowed in an "enrol" session (first sign-in), or in a break-glass session that proves the password again (to replace the authenticator).
 */
export async function enrolStart(env: Env, admin: AdminCtx, passwordIn: unknown): Promise<{ secret: string; otpauth: string; qr: { size: number; rows: string[] } }> {
  const row = await load(env);
  if (!row || admin.user.id !== row.user_id) throw new HttpError(403, 'Not available');
  if (admin.kind === 'enrol') { if (row.totp_enc) throw new HttpError(409, 'The authenticator is already registered. Sign in again.'); }
  else if (admin.kind === 'breakglass') {
    if (typeof passwordIn !== 'string' || !(await checkPassword(row.pw_hash, passwordIn))) { await logEvent(env, 'break-glass', null, 'breakglass.enrol.refused', 'wrong password when replacing the authenticator'); throw new HttpError(403, 'That password is not right.'); }
  } else throw new HttpError(403, 'Not available');
  const secret = base32Encode(crypto.getRandomValues(new Uint8Array(20)));
  await env.AUTHDB.prepare('UPDATE breakglass SET pending_totp_enc = ?, pending_at = ? WHERE id = 1').bind(await encrypt(env, secret, TOTP_AAD), now()).run();
  const br = await getBrand(env);
  const issuer = `${br.name} ${br.product}`;
  const otpauth = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(row.username)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  return { secret, otpauth, qr: qrMatrix(otpauth) };
}

/** Step 2: a code from the new secret proves the app is set up. Then the secret goes live and the one-time recovery keys are made and returned (never shown again). */
export async function enrolConfirm(env: Env, admin: AdminCtx, codeIn: unknown): Promise<{ recoveryKeys: string[] }> {
  const row = await load(env);
  if (!row || admin.user.id !== row.user_id || (admin.kind !== 'enrol' && admin.kind !== 'breakglass')) throw new HttpError(403, 'Not available');
  if (!row.pending_totp_enc || !row.pending_at || Date.now() - Date.parse(row.pending_at) > PENDING_MS) throw new HttpError(400, 'That setup has expired. Start again.');
  const code = typeof codeIn === 'string' ? codeIn.replace(/\s+/g, '') : '';
  if (!/^\d{6}$/.test(code)) throw new HttpError(400, 'Enter the 6-digit code from the app.');
  const step = await matchTotp(await decrypt(env, row.pending_totp_enc, TOTP_AAD), code);
  if (step === null) throw new HttpError(400, 'That code is not right. Check the time on your phone and try the next code.');
  const t = now();
  const guard = admin.kind === 'enrol' ? 'AND totp_enc IS NULL' : '';
  const r = await env.AUTHDB.prepare(`UPDATE breakglass SET totp_enc = pending_totp_enc, pending_totp_enc = NULL, pending_at = NULL, totp_last_step = ?, enrolled_at = ? WHERE id = 1 AND pending_totp_enc = ? ${guard}`)
    .bind(step, t, row.pending_totp_enc).run();
  if (r.meta.changes !== 1) throw new HttpError(409, 'The authenticator was already registered.');
  const keys = Array.from({ length: 10 }, () => makeCode(16, 4));
  await env.AUTHDB.batch([
    env.AUTHDB.prepare('DELETE FROM breakglass_keys'),
    ...(await Promise.all(keys.map(async (k) => env.AUTHDB.prepare('INSERT INTO breakglass_keys (hash) VALUES (?)').bind(await sha256hex(normCode(k)))))),
    // An enrol session becomes a normal one-hour break-glass session now that the second factor exists.
    env.AUTHDB.prepare("UPDATE sessions SET kind = 'breakglass', created_at = ?1, last_seen_at = ?1, expires_at = ?2 WHERE id_hash = ?3 AND kind = 'enrol'").bind(t, new Date(Date.now() + BREAKGLASS_MS).toISOString(), admin.sessionHash),
  ]);
  await logEvent(env, 'break-glass', null, admin.kind === 'enrol' ? 'breakglass.enrolled' : 'breakglass.reenrolled', '10 new recovery keys');
  return { recoveryKeys: keys };
}

async function alertAdmins(env: Env, req: Request, how: 'totp' | 'recovery' | 'enrol', ip: string, left: number): Promise<void> {
  const cfg = await loadEmailConfig(env);
  if (!cfg) return;
  const to = (await env.AUTHDB.prepare('SELECT email FROM admin_users WHERE active = 1 AND breakglass = 0').all<{ email: string }>()).results;
  const how2 = how === 'totp' ? 'a code from the authenticator app' : how === 'recovery' ? `a recovery key (${left} left)` : 'the password only, to register its authenticator for the first time';
  const msg = breakglassUsed({ ...(await emailBrand(env, req)), at: now(), ip, how: how2, https: isHttps(req) });
  for (const r of to) await sendAndLog(env, cfg, { to: r.email, ...msg }, { kind: 'breakglass' });
}
