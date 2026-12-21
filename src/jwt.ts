import { fromB64url } from './crypto';

export interface Jwk { kty: string; kid?: string; n?: string; e?: string; alg?: string; use?: string }
export interface IdClaims { iss: string; aud: string | string[]; exp: number; nbf?: number; iat?: number; nonce?: string; tid?: string; oid?: string; sub?: string; email?: string; preferred_username?: string; upn?: string; name?: string; [k: string]: unknown }

const dec = new TextDecoder();

export class JwtError extends Error {}

/**
 * Verify an RS256 ID token: signature against the issuer's keys, then issuer, audience, expiry and nonce.
 * Anything else (HS256, "none", a missing kid) is refused.
 */
export async function verifyIdToken(
  token: string,
  opts: { keys: Jwk[]; issuer: string; audience: string; nonce: string; nowSec?: number; skewSec?: number },
): Promise<IdClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new JwtError('malformed token');
  const [h, p, s] = parts as [string, string, string];
  let header: { alg?: string; kid?: string }, claims: IdClaims;
  try {
    header = JSON.parse(dec.decode(fromB64url(h)));
    claims = JSON.parse(dec.decode(fromB64url(p)));
  } catch { throw new JwtError('malformed token'); }
  if (header.alg !== 'RS256') throw new JwtError('unexpected signing algorithm');
  if (!header.kid) throw new JwtError('token has no key id');
  const jwk = opts.keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
  if (!jwk) throw new JwtError('unknown signing key');
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromB64url(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new JwtError('bad signature');
  const t = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const skew = opts.skewSec ?? 120;
  if (claims.iss !== opts.issuer) throw new JwtError('wrong issuer');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(opts.audience)) throw new JwtError('wrong audience');
  if (typeof claims.exp !== 'number' || claims.exp + skew < t) throw new JwtError('token expired');
  if (typeof claims.nbf === 'number' && claims.nbf - skew > t) throw new JwtError('token not valid yet');
  if (!claims.nonce || claims.nonce !== opts.nonce) throw new JwtError('nonce mismatch');
  return claims;
}
