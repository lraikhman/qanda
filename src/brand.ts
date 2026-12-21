// Branding, set in Settings > General: organisation name, product name and an optional logo. Nothing here is a secret, and the logo
// and names are shown to anyone (login page, respondent page, emails), so they are served without a session.
import type { Env } from './env';
import { getSettings, setSetting, deleteSetting } from './settings';
import { publicBase } from './data';
import { HttpError } from './http';

export interface Brand { name: string; product: string; custom: boolean; v: string }
export const DEFAULT_NAME = 'Your Company';
export const DEFAULT_PRODUCT = 'Q&A';
export const MAX_LOGO_BYTES = 150 * 1024;

export async function getBrand(env: Env): Promise<Brand> {
  const s = await getSettings(env, 'brand.');
  return { name: s.name || DEFAULT_NAME, product: s.product || DEFAULT_PRODUCT, custom: !!s.logo, v: s.logo ? String(s.logo.length) + ':' + s.logo.slice(-12).replace(/[^A-Za-z0-9]/g, '') : '0' };
}

/** What every email needs to look like the right organisation: where its images live and the names. */
export async function emailBrand(env: Env, req: Request) {
  const b = await getBrand(env);
  return { base: await publicBase(env, req), brand: b };
}

/** The stored logo as bytes and a type, or null for the built-in one. */
export async function getLogo(env: Env): Promise<{ type: string; bytes: Uint8Array } | null> {
  const s = await getSettings(env, 'brand.');
  return s.logo ? parseLogo(s.logo) : null;
}

const LOGO_RE = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/;
export function parseLogo(dataUrl: string): { type: string; bytes: Uint8Array } | null {
  const m = LOGO_RE.exec(dataUrl);
  if (!m) return null;
  const bin = atob(m[2]);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
  if ((m[1] === 'image/png' && !png) || (m[1] === 'image/jpeg' && !jpg)) return null;
  return { type: m[1], bytes };
}

const clean = (v: unknown, max: number, label: string, fallback: string): string => {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v !== 'string') throw new HttpError(400, `${label} must be text.`);
  const t = v.replace(/[\u0000-\u001f<>]/g, '').trim();
  if (t.length > max) throw new HttpError(400, `${label} is too long (most ${max} characters).`);
  return t || fallback;
};

export async function saveBrand(env: Env, b: Record<string, unknown>): Promise<void> {
  const name = clean(b.name, 80, 'Organisation name', DEFAULT_NAME);
  const product = clean(b.product, 40, 'Product name', DEFAULT_PRODUCT);
  if (b.logo === 'default') await deleteSetting(env, 'brand.logo');
  else if (typeof b.logo === 'string' && b.logo) {
    if (b.logo.length > MAX_LOGO_BYTES * 1.4) throw new HttpError(400, 'That logo is too big. Use a PNG or JPEG under 150 KB.');
    if (!parseLogo(b.logo)) throw new HttpError(400, 'The logo must be a PNG or JPEG image.');
    await setSetting(env, 'brand.logo', b.logo);
  }
  await setSetting(env, 'brand.name', name);
  await setSetting(env, 'brand.product', product);
}
