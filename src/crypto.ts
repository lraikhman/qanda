import type { Env } from './env';

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const p = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(p);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  return [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function sha256b64url(s: string): Promise<string> {
  return b64url(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

/** Constant-time string compare (hashes both sides first so lengths do not leak). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const xa = new Uint8Array(x), ya = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < xa.length; i++) d |= xa[i]! ^ ya[i]!;
  return d === 0;
}

/**
 * The key is either base64 of 32 random bytes (what `npm run setup` makes) or any long random string of at least 32 characters, which is
 * hashed down to 32 bytes. The second form is for people who type one in when deploying with the Deploy to Cloudflare button.
 */
export async function keyBytes(value: string): Promise<Uint8Array<ArrayBuffer>> {
  const v = value.trim();
  if (/^[A-Za-z0-9+/]{43}=$/.test(v)) {
    const raw = Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
    if (raw.length === 32) return raw;
  }
  if (v.length < 32) throw new Error('ENCRYPTION_KEY must be base64 of 32 bytes, or a random string of at least 32 characters');
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
}

async function aesKey(env: Env): Promise<CryptoKey> {
  if (!env.ENCRYPTION_KEY) throw new Error('ENCRYPTION_KEY is not set');
  return crypto.subtle.importKey('raw', await keyBytes(env.ENCRYPTION_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** AES-256-GCM. Output "v1.<iv>.<ciphertext>". `aad` ties the value to its setting name so it cannot be swapped to another row. */
export async function encrypt(env: Env, plain: string, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, await aesKey(env), enc.encode(plain));
  return `v1.${b64url(iv)}.${b64url(ct)}`;
}

export async function decrypt(env: Env, token: string, aad: string): Promise<string> {
  const [v, iv, ct] = token.split('.');
  if (v !== 'v1' || !iv || !ct) throw new Error('bad ciphertext');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(iv), additionalData: enc.encode(aad) }, await aesKey(env), fromB64url(ct));
  return dec.decode(pt);
}
