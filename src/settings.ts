import type { Env } from './env';
import { decrypt, encrypt } from './crypto';
import { now } from './http';

/** Keys kept encrypted at rest. They are write-only through the API: reads say whether one is set, never what it is. */
export const SECRET_KEYS = new Set(['sso.client_secret', 'email.secret_access_key', 'turnstile.secret_key']);

export async function getSetting(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT value, encrypted FROM settings WHERE key = ?').bind(key).first<{ value: string; encrypted: number }>();
  if (!row) return null;
  return row.encrypted ? decrypt(env, row.value, key) : row.value;
}

export async function getSettings(env: Env, prefix: string): Promise<Record<string, string>> {
  const rows = await env.DB.prepare('SELECT key, value, encrypted FROM settings WHERE key LIKE ?').bind(prefix + '%').all<{ key: string; value: string; encrypted: number }>();
  const out: Record<string, string> = {};
  for (const r of rows.results) out[r.key.slice(prefix.length)] = r.encrypted ? await decrypt(env, r.value, r.key) : r.value;
  return out;
}

export async function setSetting(env: Env, key: string, value: string): Promise<void> {
  const secret = SECRET_KEYS.has(key);
  const stored = secret ? await encrypt(env, value, key) : value;
  await env.DB.prepare(
    'INSERT INTO settings (key, value, encrypted, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET value = ?2, encrypted = ?3, updated_at = ?4',
  ).bind(key, stored, secret ? 1 : 0, now()).run();
}

export async function deleteSetting(env: Env, key: string): Promise<void> {
  await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
}

export async function hasSetting(env: Env, key: string): Promise<boolean> {
  return !!(await env.DB.prepare('SELECT 1 AS x FROM settings WHERE key = ?').bind(key).first());
}
