// Update a deployment: apply any new database migrations, then deploy. No questions, no login prompts.
//   npm run deploy            migrations, then deploy
//   npm run migrate:remote    migrations only
// Uses private/wrangler.jsonc (your own database id and domain) when it exists, otherwise the committed wrangler.jsonc. The second is
// what Cloudflare's own build uses when someone deploys with the Deploy to Cloudflare button.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { configArgs, root } from './config.mjs';

if (process.argv.includes('--help') || process.argv.includes('-h') || process.argv.includes('--plan')) {
  console.log('npm run deploy          apply database migrations, then deploy (changes your Cloudflare account)\nnpm run migrate:remote  apply database migrations only\n--plan                  say which config and steps would be used, change nothing');
  if (process.argv.includes('--plan')) console.log(`config: ${configArgs([])[1] || 'wrangler.jsonc'}`);
  process.exit(0);
}

const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const cfg = configArgs([]);
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' } });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
const wr = (...args) => run(process.execPath, [wrangler, ...args, ...cfg]);

if (cfg.length) console.log(`Using ${cfg[1]}`);
// The new code expects the new columns, and migrations only add things, so migrate first.
wr('d1', 'migrations', 'apply', 'DB', '--remote');
if (!process.argv.includes('--migrate-only')) {
  run(process.execPath, [join(root, 'tools', 'copy-vendor.mjs')]);
  wr('deploy');
}
