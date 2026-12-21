// Which wrangler config to use. The committed wrangler.jsonc is a generic template. Your own values (database id, custom domain, Worker
// name) live in private/wrangler.jsonc, which is git-ignored, and every remote command uses it automatically when it exists. Local
// development and the tests always use the template, which needs no real ids.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const rootConfig = join(root, 'wrangler.jsonc');
export const privateConfig = join(root, 'private', 'wrangler.jsonc');

/** Paths in a config are relative to the config file, so a copy in private/ needs "../". */
export function toPrivate(text) {
  return text
    .replace(/("directory": ")\.\//, '$1../')
    .replace(/("main": ")(?!\.\.\/)/, '$1../')
    .replace(/("migrations_dir": ")(?!\.\.\/)/, '$1../');
}

/** The config remote commands should use, and whether it is your private one. Pass create:true to make private/wrangler.jsonc from the template. */
export function liveConfig({ create = false } = {}) {
  if (existsSync(privateConfig)) return { path: privateConfig, own: true };
  if (!create) return { path: rootConfig, own: false };
  mkdirSync(dirname(privateConfig), { recursive: true });
  let t = toPrivate(readFileSync(rootConfig, 'utf8'));
  if (!/"database_id"/.test(t)) t = t.replace(/("database_name": "[^"]*",)/, '$1 "database_id": "REPLACE_WITH_D1_ID",');
  writeFileSync(privateConfig, t);
  return { path: privateConfig, own: true };
}

/** `-c <file>` for wrangler commands that talk to your real Cloudflare account; nothing for local ones. */
export function configArgs(args) {
  if (args.includes('--local')) return [];
  const own = existsSync(privateConfig);
  return own ? ['-c', relative(root, privateConfig)] : [];
}
