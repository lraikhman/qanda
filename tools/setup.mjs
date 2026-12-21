// Interactive deploy wizard.   npm run setup
//
//   npm run setup                  asks a few questions, then: creates the D1 database (Oceania), turns on read replication,
//                                  applies migrations, deploys, creates the Worker secret key, builds the break-glass account,
//                                  and prints the secret key and the break-glass username and password ONCE.
//   npm run setup -- --plan        say what it would do with the default answers, change nothing
//   npm run setup -- --yes         take every default without asking (for scripts)
//   npm run setup -- --local       local development only: .dev.vars, local migrations, a local break-glass account
//   npm run deploy                 re-deploy (no questions)
//   npm run migrate:remote         apply database migrations to the deployed database
//   --new-breakglass               replace the break-glass account (old password, authenticator and recovery keys stop working)
//   --breakglass-user=NAME         break-glass username (asked for interactively; default break-glass)
//   --location=oc                  D1 location hint: oc (Oceania, default), apac, wnam, enam, weur, eeur
//   --domain=qanda.example.com.au  serve from this custom domain (asked for interactively; the zone must be in this Cloudflare account)
//   --no-placement  --no-replication  --no-breakglass     skip that step
//
// Microsoft sign-in, SES, Turnstile and the list of admins are NOT set here. They are set in the admin screen (Settings) by the first
// person in, who signs in with the break-glass account this script prints. That account registers its authenticator app in the UI
// the first time it is used.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { configArgs, liveConfig } from './config.mjs';
import { installBreakglass, makeBreakglass, USERNAME_RE } from './breakglass.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const flag = (f) => argv.find((a) => a.startsWith(f + '='))?.slice(f.length + 1);
if (has('--help') || has('-h')) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
// The file setup edits is your private copy (made from the committed template the first time).
const cfgPath = () => liveConfig({ create: !has('--plan') }).path;
const savePath = join(root, '.setup.json');
const plan = has('--plan');
const interactive = !!process.stdin.isTTY && !has('--yes') && !plan;
// The database is made under this name. Every later command refers to it by its binding (DB) from wrangler.jsonc, so a database you
// named differently still works.
const DB_NAME = 'qanda';
const DB_REF = 'DB';
const LOCATIONS = { oc: 'Oceania', apac: 'Asia-Pacific', wnam: 'Western North America', enam: 'Eastern North America', weur: 'Western Europe', eeur: 'Eastern Europe' };
const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const ROUTES_LINE = /^(\s*)"routes": \[.*\],$/m;
const WORKERS_DEV_LINE = /^(\s*)"workers_dev": (?:true|false),$/m;
const PLACEMENT_LINE = /^(\s*)(?:\/\/\s*)?("placement": \{ "region": "aws:ap-southeast-2" \},)$/m;

// ---------------------------------------------------------------------------------------------------------------- helpers
function run(args, { input, inherit = false, allowFail = false } = {}) {
  return new Promise((done, fail) => {
    const cmd = ['deploy', 'secret'].includes(args[0]) || (args[0] === 'd1' && !['create', 'list'].includes(args[1])) ? [...args, ...configArgs(args)] : args;
    const c = spawn(process.execPath, [wrangler, ...cmd], { cwd: root, env: { ...process.env, FORCE_COLOR: '0', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' }, stdio: inherit ? 'inherit' : ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    c.stdout?.on('data', (b) => (out += b)); c.stderr?.on('data', (b) => (err += b));
    c.on('error', fail);
    c.on('close', (code) => (code === 0 || allowFail ? done({ code, out, err }) : fail(new Error(`wrangler ${args.join(' ')} failed:\n${err || out}`))));
    if (!inherit) { if (input !== undefined) c.stdin.write(input); c.stdin.end(); }
  });
}
const step = (m) => console.log('\n\u2022 ' + m);
const save = () => JSON.parse(existsSync(savePath) ? readFileSync(savePath, 'utf8') : '{}');
const writeSave = (o) => writeFileSync(savePath, JSON.stringify(o, null, 2) + '\n');

async function ask(q, def = '') {
  if (!interactive) return def;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${q}${def ? ` [${def}]` : ''} `)).trim(); rl.close();
  return a || def;
}
async function yn(q, def = true) {
  if (!interactive) return def;
  const a = (await ask(`${q} [${def ? 'Y/n' : 'y/N'}]`)).toLowerCase();
  return a ? a.startsWith('y') : def;
}
/** Like ask(), but nothing is echoed: for tokens and keys. Works in a real terminal only. */
function askHidden(q) {
  return new Promise((done) => {
    if (!process.stdin.isTTY) return done('');
    process.stdout.write(q + ' ');
    const stdin = process.stdin;
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let s = '';
    const on = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n' || c === '\u0004') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', on); process.stdout.write('\n'); return done(s.trim()); }
        if (c === '\u0003') { process.stdout.write('\n'); process.exit(130); }
        if (c === '\u007f') s = s.slice(0, -1); else s += c;
      }
    };
    stdin.on('data', on);
  });
}
const clearScreen = () => process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
const rule = (t) => console.log('\n' + '='.repeat(78) + '\n ' + t + '\n' + '='.repeat(78));

// ---------------------------------------------------------------------------------------------------------------- local dev
async function local() {
  step('Local development');
  const f = join(root, '.dev.vars');
  let key;
  if (existsSync(f)) { console.log('.dev.vars already exists, keeping it.'); key = /^ENCRYPTION_KEY=(.+)$/m.exec(readFileSync(f, 'utf8'))?.[1]; }
  else if (plan) console.log('would write .dev.vars with a new ENCRYPTION_KEY');
  else {
    key = randomBytes(32).toString('base64');
    writeFileSync(f, `ENCRYPTION_KEY=${key}\n`, { mode: 0o600 });
    console.log('wrote .dev.vars (kept out of git)');
  }
  if (plan) return;
  await run(['d1', 'migrations', 'apply', DB_REF, '--local']);
  console.log('local database is up to date');
  const have = await run(['d1', 'execute', DB_REF, '--local', '--json', '--command', 'SELECT COUNT(*) AS n FROM breakglass'], { allowFail: true });
  let n = 0; try { n = JSON.parse(have.out)[0].results[0].n; } catch { /* table missing: treat as none */ }
  if ((!n || has('--new-breakglass')) && !has('--no-breakglass')) {
    const bg = makeBreakglass({ username: flag('--breakglass-user') || 'break-glass' });
    await installBreakglass(root, bg.sql, { remote: false });
    await showCredentials({ bg, url: 'http://localhost:8787', encKey: null, localOnly: true });
  } else console.log(n ? 'local break-glass account already exists (--new-breakglass replaces it)' : '');
  console.log('\nRun `npm run dev`, open http://localhost:8787/admin/login and choose "Break-glass sign-in".');
}

// ---------------------------------------------------------------------------------------------------------------- Cloudflare steps
async function ensureLogin() {
  const who = await run(['whoami'], { allowFail: true });
  if (who.code === 0 && /@|account/i.test(who.out)) return who.out;
  step('Log in to Cloudflare');
  if (plan) { console.log('would run: wrangler login'); return ''; }
  await run(['login'], { inherit: true });
  return (await run(['whoami'], { allowFail: true })).out;
}

async function ensureDatabase(location) {
  const cfg = readFileSync(cfgPath(), 'utf8');
  if (/"database_id": "[0-9a-f-]{36}"/.test(cfg)) { console.log('database_id already set in private/wrangler.jsonc, keeping that database (its location cannot be changed)'); return; }
  step(`Create the D1 database ${DB_NAME} in ${LOCATIONS[location]} (location hint "${location}")`);
  if (plan) return console.log(`would run: wrangler d1 create ${DB_NAME} --location ${location}, then write its id into private/wrangler.jsonc`);
  const made = await run(['d1', 'create', DB_NAME, '--location', location], { allowFail: true });
  let id = /"?database_id"?\s*[:=]\s*"([0-9a-f-]{36})"/i.exec(made.out + made.err)?.[1];
  if (!id) { // it may already exist
    const list = await run(['d1', 'list', '--json']);
    id = JSON.parse(list.out).find((d) => d.name === DB_NAME)?.uuid;
  }
  if (!id) throw new Error('Could not find the new database id. Create it in the dashboard (location Oceania) and put its id in wrangler.jsonc.');
  writeFileSync(cfgPath(), cfg.replace('REPLACE_WITH_D1_ID', id));
  console.log('database id written to wrangler.jsonc. D1 treats the location as a hint: it runs in the nearest place it can.');
}

function setPlacement(on) {
  if (plan) return console.log(`would ${on ? 'keep' : 'turn off'} Worker placement near Sydney in wrangler.jsonc`);
  const cfg = readFileSync(cfgPath(), 'utf8');
  if (!PLACEMENT_LINE.test(cfg)) return console.log('wrangler.jsonc has no placement line to change, leaving it.');
  writeFileSync(cfgPath(), cfg.replace(PLACEMENT_LINE, (_m, sp, line) => (on ? `${sp}${line}` : `${sp}// ${line}`)));
  console.log(on ? 'Worker placement: near Sydney (aws:ap-southeast-2).' : 'Worker placement: off, Workers run wherever the visitor is.');
}

/** D1 read replication is switched on through the Cloudflare API (Wrangler has no command for it). The token is used once and never stored. */
async function enableReplication(whoamiText) {
  step('Turn on D1 read replication (Sessions API)');
  if (plan) return console.log('would ask for a Cloudflare API token with "D1 Edit" and set read_replication.mode = auto, then check it');
  const dbId = /database_id"?\s*:\s*"([0-9a-f-]{36})"/i.exec(readFileSync(cfgPath(), 'utf8'))?.[1];
  const ids = [...new Set((whoamiText.match(/\b[0-9a-f]{32}\b/g) ?? []))];
  let account = process.env.CLOUDFLARE_ACCOUNT_ID || (ids.length === 1 ? ids[0] : '');
  if (!account) account = await ask('Cloudflare account id (from the dashboard URL):');
  let token = process.env.CLOUDFLARE_API_TOKEN || '';
  if (!token && interactive) {
    console.log('Wrangler cannot change this setting, so the Cloudflare API is used. Create a token at https://dash.cloudflare.com/profile/api-tokens');
    console.log('with the permission  Account > D1 > Edit.  It is used once, here, and not saved.');
    token = await askHidden('API token (Enter to skip and switch it on in the dashboard instead):');
  }
  const manual = () => console.log(`Not done. Switch it on yourself: Cloudflare dashboard > Workers & Pages > D1 > your database > Settings > Enable read replication.\nThe Worker already uses the Sessions API, so it works either way.`);
  if (!token || !account || !dbId) return manual();
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${dbId}`;
  const call = async (method, body) => {
    const r = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error(j.errors?.[0]?.message || `HTTP ${r.status}`);
    return j.result;
  };
  try {
    if ((await call('GET')).read_replication?.mode !== 'auto') await call('PUT', { read_replication: { mode: 'auto' } });
    const mode = (await call('GET')).read_replication?.mode;
    if (mode !== 'auto') throw new Error(`the database still reports mode "${mode}"`);
    console.log('Read replication is on (mode: auto). Replicas appear in every D1 region, including Oceania, as traffic needs them.');
    const s = save(); s.replication = 'auto'; writeSave(s);
  } catch (e) { console.log('Could not switch it on: ' + e.message); manual(); }
}

/** A custom domain: wrangler creates the DNS record and certificate on deploy. The workers.dev address is switched off when one is set. */
function setDomain(host) {
  if (plan) return console.log(host ? `would serve from https://${host} and switch workers.dev off` : 'would keep the workers.dev address');
  let cfg = readFileSync(cfgPath(), 'utf8');
  cfg = cfg.replace(ROUTES_LINE, (_m, sp) => (host ? `${sp}"routes": [{ "pattern": "${host}", "custom_domain": true }],` : `${sp}"routes": [],`));
  cfg = cfg.replace(WORKERS_DEV_LINE, (_m, sp) => `${sp}"workers_dev": ${host ? 'false' : 'true'},`);
  writeFileSync(cfgPath(), cfg);
  console.log(host ? `Custom domain https://${host} written to wrangler.jsonc.` : 'No custom domain: the workers.dev address is used.');
}

/** So email links use the domain from the start (Settings > General can still change it). */
async function savePublicUrl(host) {
  if (plan || !host) return;
  const at = new Date().toISOString();
  await run(['d1', 'execute', DB_REF, '--remote', '--yes', '--command', `INSERT INTO settings (key, value, encrypted, updated_at) VALUES ('app.public_url', 'https://${host}', 0, '${at}') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`]);
}

async function migrate() {
  step('Apply database migrations');
  if (plan) return console.log(`would run: wrangler d1 migrations apply ${DB_REF} --remote`);
  await run(['d1', 'migrations', 'apply', DB_REF, '--remote'], { inherit: true });
}

async function deploy() {
  step('Fonts and deploy');
  if (plan) return console.log('would run: node tools/copy-vendor.mjs, wrangler deploy');
  await new Promise((ok, no) => spawn(process.execPath, [join(root, 'tools/copy-vendor.mjs')], { stdio: 'inherit' }).on('close', (c) => (c ? no(new Error('copy-vendor failed')) : ok())));
  const r = await run(['deploy'], { allowFail: false });
  const dom = /"pattern": "([^"]+)"/.exec(readFileSync(cfgPath(), 'utf8'))?.[1];
  const url = dom ? `https://${dom}` : /https:\/\/[^\s]+\.workers\.dev/.exec(r.out + r.err)?.[0];
  const s = save(); if (url) { s.url = url; writeSave(s); }
  console.log(r.out.trim());
  return url || s.url;
}

/** Returns what to print once. The encryption key is only known on the run that creates it. */
async function secrets() {
  const s = save();
  step('Worker secrets');
  if (plan) { console.log('would create ENCRYPTION_KEY (once), upload it as a Worker secret, and print it once'); return {}; }
  const out = {};
  if (!s.encryptionKeySet) {
    // Never replaced afterwards: it encrypts the Microsoft client secret, the SES key, the Turnstile key and the break-glass authenticator secret.
    // (The break-glass authenticator is registered later, in the UI, and encrypted with this key then.)
    out.encKey = randomBytes(32).toString('base64');
    await run(['secret', 'put', 'ENCRYPTION_KEY'], { input: out.encKey + '\n' });
    s.encryptionKeySet = true; writeSave(s); console.log('ENCRYPTION_KEY created and uploaded.');
  } else console.log('ENCRYPTION_KEY already set. It was shown on the first run; it cannot be shown again.');
  return out;
}

async function breakglass() {
  step('Break-glass account');
  if (plan) return console.log('would make a break-glass username and password and store only the password hash in D1 (the authenticator is registered in the UI at first sign-in)');
  let username = flag('--breakglass-user') || 'break-glass';
  if (interactive && !flag('--breakglass-user')) {
    for (;;) {
      username = (await ask('Break-glass username', 'break-glass')).trim().toLowerCase();
      if (USERNAME_RE.test(username)) break;
      console.log('3-64 characters: letters, digits and . _ @ + - (an email address is fine).');
    }
  }
  const bg = makeBreakglass({ username });
  await installBreakglass(root, bg.sql, { remote: true });
  const s = save(); s.breakglassAt = new Date().toISOString(); writeSave(s);
  console.log('Break-glass account installed (password hash only).');
  return bg;
}

// ---------------------------------------------------------------------------------------------------------------- the one-time print
async function showCredentials({ bg, url, encKey, localOnly = false }) {
  rule(localOnly ? 'LOCAL BREAK-GLASS ACCOUNT (development database only)' : 'SAVE THESE NOW. They are shown once and are not stored anywhere.');
  const open = `${url || 'your Worker URL'}/admin/login`;
  if (encKey) {
    console.log(`\nWORKER SECRET KEY  (ENCRYPTION_KEY, 32 random bytes, base64)\n\n  ${encKey}\n`);
    console.log('  It encrypts the Microsoft client secret, the SES key, the Turnstile key and the break-glass authenticator secret in the database.');
    console.log('  Keep it in the team password manager. If it is lost, those stored secrets must be typed in again. Do not replace it casually.');
  }
  if (bg) {
    console.log(`\nBREAK-GLASS ACCOUNT  (the way in for the first person, and for when Microsoft sign-in is broken)\n`);
    console.log(`  Where:     ${open}  >  "Break-glass sign-in"`);
    console.log(`  Username:  ${bg.username}`);
    console.log(`  Password:  ${bg.password}`);
    console.log('\n  First sign-in: leave the code box blank. The app then shows a QR code to scan with Microsoft Authenticator or Google');
    console.log('  Authenticator, and your 10 single-use recovery keys, once. Do that straight away: until then the password alone opens it.');
    console.log('  After that every sign-in needs username + password + a code (or one recovery key). Five wrong tries lock it for 15 minutes.');
    console.log('  Every use is logged and emailed to the admins. A session lasts one hour. Replace it any time: npm run setup -- --new-breakglass');
  }
  console.log('\n' + '='.repeat(78));
  if (interactive && (encKey || bg)) {
    await ask('\nPress Enter once you have saved everything above. The screen is then cleared.');
    clearScreen();
    console.log('Cleared. Nothing above was written to disk.');
  }
}

// ---------------------------------------------------------------------------------------------------------------- main
(async () => {
  if (!existsSync(wrangler)) { console.error('Run `npm install` first.'); process.exit(1); }
  if (has('--local')) return local();
  if (has('--migrate-only')) { await ensureLogin(); return migrate(); }
  // Migrate first, then deploy: new code expects the new columns, and the migrations only add things, so the old code keeps working in between.
  if (has('--deploy-only')) { await ensureLogin(); await migrate(); return deploy(); }
  if (has('--new-breakglass')) {
    await ensureLogin();
    if (interactive && !(await yn('Replace the break-glass account? The old password, authenticator and recovery keys stop working.', false))) return;
    await migrate(); // the account table changes between versions, so bring the database up to date first
    const bg = await breakglass();
    if (bg) await showCredentials({ bg, url: save().url, encKey: null });
    return;
  }

  console.log(`Q&A setup. This creates a D1 database and a Worker named ${/"name": "([^"]+)"/.exec(readFileSync(cfgPath(), 'utf8'))?.[1] || 'qanda'} in your Cloudflare account.`);
  console.log('If you have several Cloudflare accounts, set CLOUDFLARE_ACCOUNT_ID first.\n');

  let location = flag('--location') || 'oc';
  if (interactive && !flag('--location')) {
    console.log('Where should the database live?  ' + Object.entries(LOCATIONS).map(([k, v]) => `${k} = ${v}`).join(', '));
    location = (await ask('Location hint', 'oc')).toLowerCase();
  }
  if (!LOCATIONS[location]) { console.error(`Unknown location "${location}". Use one of: ${Object.keys(LOCATIONS).join(', ')}`); process.exit(1); }
  const placement = !has('--no-placement') && (location === 'oc' ? await yn('Run the Worker near Sydney too (placement hint aws:ap-southeast-2)?', true) : false);
  const replication = !has('--no-replication') && (await yn('Turn on D1 read replication (the app already uses the Sessions API)?', true));
  let domain = (flag('--domain') || '').toLowerCase();
  if (interactive && !flag('--domain')) {
    console.log('\nA custom domain needs its DNS zone in this Cloudflare account. Cloudflare creates the record and certificate for you.');
    domain = (await ask('Custom domain, e.g. qanda.example.com.au (Enter for the workers.dev address)', '')).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  }
  if (domain && !HOST_RE.test(domain)) { console.error(`"${domain}" is not a valid host name.`); process.exit(1); }
  const wantBreakglass = !has('--no-breakglass') && (await yn('Create the break-glass admin account (username + password; you register its authenticator app in the UI at first sign-in)?', true));

  console.log(`\nPlan: ${domain ? 'custom domain https://' + domain : 'workers.dev address'}; database in ${LOCATIONS[location]}; Worker placement ${placement ? 'near Sydney' : 'default'}; read replication ${replication ? 'on' : 'off'}; break-glass ${wantBreakglass ? 'yes' : 'no'}.`);
  if (interactive && !(await yn('Go ahead?', true))) return;

  const who = await ensureLogin();
  setPlacement(placement);
  setDomain(domain);
  await ensureDatabase(location);
  if (replication) await enableReplication(who);
  await migrate();
  await savePublicUrl(domain);
  const url = await deploy();
  const sec = await secrets();
  const bg = wantBreakglass ? await breakglass() : null;

  console.log('\n\u2713 Done.' + (plan ? ' (plan only, nothing changed)' : ''));
  if (!plan) {
    await showCredentials({ bg, url, encKey: sec.encKey });
    console.log(`Open ${url ? url + '/admin/login' : 'your Worker URL + /admin/login'}`);
    if (url) console.log(`Microsoft Entra redirect URI to register:  ${url}/auth/callback`);
    if (domain) console.log('The domain can take a minute or two for its certificate to be issued; if the page does not load yet, wait and retry.');
    console.log('Then: sign in with the break-glass account, register its authenticator, and set up Settings > Microsoft sign-in, Admins (add yourself), Email (SES), Bot check (Turnstile).');
  }
})().catch((e) => { console.error('\n' + (e.message || e)); process.exit(1); });
