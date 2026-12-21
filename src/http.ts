export class HttpError extends Error {
  constructor(public status: number, message: string, public code = '') { super(message); }
}

export const now = () => new Date().toISOString();

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
}

export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) return json({ error: e.message, code: e.code || undefined }, e.status);
  console.error(e);
  return json({ error: 'Something went wrong on our side.' }, 500);
}

export async function readJson<T = Record<string, unknown>>(req: Request, maxBytes = 512 * 1024): Promise<T> {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > maxBytes) throw new HttpError(413, 'Request too large');
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, 'Request too large');
  try {
    const v = JSON.parse(text || '{}');
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v as T;
  } catch {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
}

export function str(v: unknown, max: number, field: string, { required = false, trim = true }: { required?: boolean; trim?: boolean } = {}): string {
  if (v === undefined || v === null || v === '') {
    if (required) throw new HttpError(400, `${field} is required`);
    return '';
  }
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be text`);
  const s = trim ? v.trim() : v;
  if (required && !s) throw new HttpError(400, `${field} is required`);
  if (s.length > max) throw new HttpError(400, `${field} is too long (max ${max} characters)`);
  return s;
}

export function isoDate(v: unknown, field: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00Z'))) throw new HttpError(400, `${field} must be a date`);
  return v;
}

const EMAIL_RE = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]{2,}$/;
export function email(v: unknown, field = 'Email'): string {
  const s = str(v, 254, field, { required: true }).toLowerCase();
  if (!EMAIL_RE.test(s)) throw new HttpError(400, `${field} is not a valid address`);
  return s;
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function getCookie(req: Request, name: string): string | null {
  const c = req.headers.get('cookie');
  if (!c) return null;
  for (const part of c.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function setCookie(name: string, value: string, { maxAge, secure, path = '/', sameSite = 'Lax' }: { maxAge?: number; secure: boolean; path?: string; sameSite?: 'Lax' | 'Strict' }): string {
  const bits = [`${name}=${value}`, `Path=${path}`, 'HttpOnly', `SameSite=${sameSite}`];
  if (secure) bits.push('Secure');
  if (maxAge !== undefined) bits.push(`Max-Age=${maxAge}`);
  return bits.join('; ');
}

export const isHttps = (req: Request) => new URL(req.url).protocol === 'https:';
