// Copy the self-hosted fonts (Inter 400-700, Manrope 600-800) into public/fonts. Run by `npm run dev` and before deploy. Only copies a font that is missing, and is silent when nothing needed copying.
import { cpSync, mkdirSync, existsSync } from 'node:fs';
const out = new URL('../public/fonts/', import.meta.url);
mkdirSync(out, { recursive: true });
const files = [
  ['@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'inter-latin.woff2'],
  ['@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2', 'manrope-latin.woff2'],
];
let copied = 0;
for (const [from, to] of files) {
  if (existsSync(new URL(to, out))) continue;
  const src = new URL('../node_modules/' + from, import.meta.url);
  if (!existsSync(src)) { console.error('missing ' + from + ' (run npm install)'); process.exit(1); }
  cpSync(src, new URL(to, out));
  copied++;
}
if (copied) console.log(`fonts copied (${copied})`);
