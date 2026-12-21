// Syntax-check every browser module (one syntax error stops a whole page loading), and look for native dialogs the app's style forbids.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = new URL('../public', import.meta.url).pathname;
const files = [];
(function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } })(root);

let bad = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) { bad++; console.error(`syntax error in ${f}\n${r.stderr}`); }
}
const native = /(^|[^.[:alnum:]_])(alert|confirm|prompt)[ \t]*\(|window\.(alert|confirm|prompt)/;
for (const f of files) {
  readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    if (native.test(line.replace(/QAModal\.(alert|confirm|prompt)/g, '').replace(/^\s*(alert|confirm|prompt)\(/, ''))) { bad++; console.error(`native dialog? ${f}:${i + 1}: ${line.trim()}`); }
  });
}
// no inline styles or scripts in HTML (the Content-Security-Policy would block them)
for (const f of readdirSync(root).filter((x) => x.endsWith('.html'))) {
  const t = readFileSync(join(root, f), 'utf8');
  if (/\sstyle=|<style|<script(?![^>]*\ssrc=)/.test(t)) { bad++; console.error(`inline style or script in ${f}`); }
}
console.log(bad ? `${bad} problem(s)` : `ok: ${files.length} modules`);
process.exit(bad ? 1 : 0);
