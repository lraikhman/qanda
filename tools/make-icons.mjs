// Renders public/favicon.svg into the PNG, ICO and Apple icons. Run once after changing the SVG: node tools/make-icons.mjs
// Uses `sharp`, which is already in node_modules (a dependency of wrangler's tooling); it is not a runtime dependency.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
const sharp = createRequire(import.meta.url)('sharp');
const svg = readFileSync(new URL('../public/favicon.svg', import.meta.url));
const out = (p) => new URL('../public/' + p, import.meta.url);
const png = (size, bg) => { let s = sharp(svg, { density: 384 }).resize(size, size); if (bg) s = s.flatten({ background: bg }); return s.png({ compressionLevel: 9 }).toBuffer(); };

writeFileSync(out('img/favicon-32.png'), await png(32));
writeFileSync(out('img/icon-192.png'), await png(192));
writeFileSync(out('img/icon-512.png'), await png(512));
// iOS rounds the corners itself and dislikes transparency: full-bleed square on the tile's navy.
const square = Buffer.from(readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8').replace('rx="112"', 'rx="0"'));
writeFileSync(out('img/apple-touch-icon.png'), await sharp(square, { density: 384 }).resize(180, 180).flatten({ background: '#004675' }).png().toBuffer());

// favicon.ico with 16, 32 and 48 px PNG frames (PNG-in-ICO is supported everywhere that matters).
const sizes = [16, 32, 48], frames = await Promise.all(sizes.map((s) => png(s)));
const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const dir = frames.map((f, i) => { const e = Buffer.alloc(16); e[0] = sizes[i]; e[1] = sizes[i]; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(f.length, 8); e.writeUInt32LE(offset, 12); offset += f.length; return e; });
writeFileSync(out('favicon.ico'), Buffer.concat([head, ...dir, ...frames]));
console.log('icons written');
