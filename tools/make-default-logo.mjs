// Makes the neutral default logo (public/img/default-logo.png) from the two speech bubbles in public/favicon.svg, on a transparent
// background. It is what the app shows until someone uploads their own in Settings > General. Run: node tools/make-default-logo.mjs
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
const sharp = createRequire(import.meta.url)('sharp');
const svg = readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8')
  .replace(/<rect width="512"[^>]*\/>/, '').replace('viewBox="0 0 512 512"', 'viewBox="84 96 352 360"');
writeFileSync(new URL('../public/img/default-logo.png', import.meta.url), await sharp(Buffer.from(svg), { density: 384 }).resize({ height: 120 }).png({ compressionLevel: 9 }).toBuffer());
console.log('default logo written');
