import type { Env } from '../env';
import { b64url, randomToken, sha256b64url } from '../crypto';
import { HttpError, now } from '../http';
import { getSettings } from '../settings';
import { verifyIdToken, type IdClaims, type Jwk } from '../jwt';

export interface SsoConfig { tenantId: string; clientId: string; clientSecret: string }

export const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const base = (env: Env) => (env.OIDC_AUTHORITY_BASE || 'https://login.microsoftonline.com').replace(/\/+$/, '');

export async function loadSso(env: Env): Promise<SsoConfig | null> {
  const s = await getSettings(env, 'sso.');
  if (!s.tenant_id || !s.client_id || !s.client_secret) return null;
  return { tenantId: s.tenant_id, clientId: s.client_id, clientSecret: s.client_secret };
}

export const redirectUri = (req: Request) => new URL('/auth/callback', req.url).toString();

export async function startLogin(env: Env, req: Request, cfg: SsoConfig): Promise<{ url: string; state: string }> {
  const state = randomToken(24), nonce = randomToken(24), verifier = randomToken(48);
  const t = Date.now();
  await env.DB.prepare('INSERT INTO oidc_states (state, nonce, verifier, created_at, expires_at) VALUES (?,?,?,?,?)')
    .bind(state, nonce, verifier, new Date(t).toISOString(), new Date(t + 10 * 60_000).toISOString()).run();
  const u = new URL(`${base(env)}/${cfg.tenantId}/oauth2/v2.0/authorize`);
  u.search = new URLSearchParams({
    client_id: cfg.clientId, response_type: 'code', redirect_uri: redirectUri(req), response_mode: 'query',
    scope: 'openid profile email User.Read', state, nonce, code_challenge: await sha256b64url(verifier), code_challenge_method: 'S256', prompt: 'select_account',
  }).toString();
  return { url: u.toString(), state };
}

let jwksCache: { at: number; url: string; keys: Jwk[] } | null = null;
async function jwks(env: Env, cfg: SsoConfig, force: boolean): Promise<Jwk[]> {
  const url = `${base(env)}/${cfg.tenantId}/discovery/v2.0/keys`;
  if (!force && jwksCache && jwksCache.url === url && Date.now() - jwksCache.at < 3600_000) return jwksCache.keys;
  const r = await fetch(url);
  if (!r.ok) throw new HttpError(502, 'Could not fetch Microsoft signing keys');
  const keys = ((await r.json()) as { keys: Jwk[] }).keys || [];
  jwksCache = { at: Date.now(), url, keys };
  return keys;
}

export interface Identity { email: string; name: string; oid: string; accessToken?: string }

/** Finish sign-in: one-time state, code exchange with PKCE and the client secret, strict ID-token checks. */
export async function finishLogin(env: Env, req: Request, cfg: SsoConfig, code: string, state: string): Promise<Identity> {
  const row = await env.DB.prepare('DELETE FROM oidc_states WHERE state = ? RETURNING nonce, verifier, expires_at').bind(state).first<{ nonce: string; verifier: string; expires_at: string }>();
  if (!row || Date.parse(row.expires_at) < Date.now()) throw new HttpError(400, 'Sign-in expired. Start again.');
  const r = await fetch(`${base(env)}/${cfg.tenantId}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: 'authorization_code', code,
      redirect_uri: redirectUri(req), code_verifier: row.verifier, scope: 'openid profile email User.Read',
    }),
  });
  const body = (await r.json().catch(() => ({}))) as { id_token?: string; access_token?: string; error?: string; error_description?: string };
  if (!r.ok || !body.id_token) {
    console.error('token exchange failed', r.status, body.error, body.error_description);
    throw new HttpError(401, 'Microsoft refused the sign-in. Check the client ID, client secret and redirect URI in Settings.');
  }
  const opts = { issuer: `${base(env)}/${cfg.tenantId}/v2.0`, audience: cfg.clientId, nonce: row.nonce };
  let claims: IdClaims;
  try { claims = await verifyIdToken(body.id_token, { ...opts, keys: await jwks(env, cfg, false) }); }
  catch (e) {
    // The key may have rotated: refetch once.
    try { claims = await verifyIdToken(body.id_token, { ...opts, keys: await jwks(env, cfg, true) }); }
    catch (e2) { console.error('id token rejected', (e2 as Error).message); throw new HttpError(401, 'The sign-in response failed verification.'); }
  }
  if (claims.tid && claims.tid.toLowerCase() !== cfg.tenantId.toLowerCase()) throw new HttpError(403, 'Signed in from the wrong Microsoft tenant.');
  const mail = String(claims.email || claims.preferred_username || claims.upn || '').trim().toLowerCase();
  if (!mail || !mail.includes('@')) throw new HttpError(403, 'Microsoft did not return an email address for this account.');
  const oid = String(claims.oid || claims.sub || '');
  if (!oid) throw new HttpError(403, 'Microsoft did not return an account id.');
  return { email: mail, name: String(claims.name || ''), oid, accessToken: body.access_token };
}

export async function purgeExpired(env: Env): Promise<void> {
  const t = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM oidc_states WHERE expires_at < ?').bind(t),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t),
    env.DB.prepare('DELETE FROM respondent_sessions WHERE expires_at < ?').bind(t),
    env.DB.prepare('DELETE FROM respondent_codes WHERE expires_at < ?').bind(t),
  ]);
}

export { b64url };

/**
 * The person's Microsoft profile photo as a small data: URL, or null if they have none. Best effort: a Graph error (for example the
 * User.Read permission not granted) returns undefined, which means "leave whatever is stored".
 */
export async function fetchPhoto(env: Env, accessToken: string | undefined): Promise<string | null | undefined> {
  if (!accessToken) return undefined;
  try {
    const r = await fetch(`${(env.GRAPH_BASE || 'https://graph.microsoft.com').replace(/\/+$/, '')}/v1.0/me/photos/96x96/$value`, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(4000) });
    if (r.status === 404) return null;
    const type = (r.headers.get('content-type') || '').split(';')[0]!.trim();
    if (!r.ok || !/^image\/(jpeg|png)$/.test(type)) return undefined;
    const buf = new Uint8Array(await r.arrayBuffer());
    if (!buf.length || buf.length > 60_000) return undefined;
    let bin = ''; for (const b of buf) bin += String.fromCharCode(b);
    return `data:${type};base64,${btoa(bin)}`;
  } catch { return undefined; }
}
