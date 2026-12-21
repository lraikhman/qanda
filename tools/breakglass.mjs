// Break-glass account: make a username and password and put the password hash in D1.
//
//   node tools/breakglass.mjs --local  [--persist-to DIR] [--username NAME] [--out creds.json]
//   node tools/breakglass.mjs --remote [--username NAME]
//
// `npm run setup` calls makeBreakglass() itself and prints the result once. D1 gets only a PBKDF2 hash of the password. The
// authenticator app and recovery keys are registered in the admin UI the first time the account signs in.
import { configArgs } from './config.mjs';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ITERATIONS = 100_000; // the most Workers allow; keep equal to PBKDF2_ITERATIONS in src/breakglass.ts
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const normCode = (s) => s.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

const code = (len, group) => {
  const b = randomBytes(len);
  let s = '';
  for (const x of b) s += CROCKFORD[x & 31]; // 32 symbols: every value equally likely
  return s.match(new RegExp(`.{1,${group}}`, 'g')).join('-');
};
const b64url = (b) => Buffer.from(b).toString('base64url');

export const USERNAME_RE = /^[a-z0-9][a-z0-9._@+-]{2,63}$/; // no quotes or spaces, so it is safe in the setup SQL

/**
 * A username and a fresh password, plus the SQL that installs the password hash. The SQL contains nothing that can sign in.
 * The authenticator and recovery keys are NOT made here: the first sign-in registers them in the UI.
 */
export function makeBreakglass({ username = 'break-glass' } = {}) {
  username = String(username).trim().toLowerCase();
  if (!USERNAME_RE.test(username)) throw new Error('The username must be 3-64 characters: letters, digits and . _ @ + - (an email address is fine).');
  const password = code(25, 5); // 125 bits
  const salt = randomBytes(16);
  const pw = `pbkdf2$${ITERATIONS}$${b64url(salt)}$${b64url(pbkdf2Sync(normCode(password), salt, ITERATIONS, 32, 'sha256'))}`;
  const at = new Date().toISOString();
  if (!/^[A-Za-z0-9._$-]+$/.test(pw)) throw new Error('unexpected characters in a value');
  const sql = [
    'DELETE FROM breakglass_keys;',
    'DELETE FROM breakglass;',
    "DELETE FROM sessions WHERE user_id = 'breakglass';",
    `INSERT OR IGNORE INTO admin_users (id, email, name, active, created_at, breakglass) VALUES ('breakglass', 'break-glass@qanda.invalid', 'Break-glass account', 1, '${at}', 1);`,
    "UPDATE admin_users SET active = 1 WHERE id = 'breakglass';",
    `INSERT INTO breakglass (id, user_id, username, pw_hash, created_at) VALUES (1, 'breakglass', '${username}', '${pw}', '${at}');`,
    `INSERT INTO events (at, actor, kind, detail) VALUES ('${at}', 'setup', 'breakglass.created', 'authenticator to be registered at first sign-in');`,
  ].join('\n') + '\n';
  return { username, password, sql };
}

/** Run the SQL with wrangler. The file lives in a private temp folder that this function created, and is tidied up afterwards. */
export function installBreakglass(root, sql, { remote, persistTo, db = 'DB' }) {
  const dir = mkdtempSync(join(tmpdir(), 'qa-bg-'));
  const file = join(dir, 'breakglass.sql');
  writeFileSync(file, sql, { mode: 0o600 });
  const args = [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'd1', 'execute', db, remote ? '--remote' : '--local', '--file', file, '--yes'];
  if (persistTo) args.push('--persist-to', persistTo);
  args.push(...configArgs(args)); // your own private/wrangler.jsonc for a remote database, when you have one
  return new Promise((ok, no) => {
    const c = spawn(process.execPath, args, { cwd: root, env: { ...process.env, FORCE_COLOR: '0', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (b) => (out += b)); c.stderr.on('data', (b) => (out += b));
    c.on('close', (status) => { rmSync(dir, { recursive: true, force: true }); status === 0 ? ok() : no(new Error('wrangler d1 execute failed:\n' + out)); });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const val = (f) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : undefined; };
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (!(a.includes('--local') || a.includes('--remote'))) { console.error('usage: node tools/breakglass.mjs --local|--remote [--username NAME] [--persist-to DIR] [--out creds.json]'); process.exit(2); }
  const made = makeBreakglass({ username: val('--username') });
  await installBreakglass(root, made.sql, { remote: a.includes('--remote'), persistTo: val('--persist-to') });
  const { sql: _sql, ...creds } = made;
  if (val('--out')) writeFileSync(val('--out'), JSON.stringify(creds, null, 2) + '\n', { mode: 0o600 });
  else console.log(JSON.stringify(creds, null, 2));
}
