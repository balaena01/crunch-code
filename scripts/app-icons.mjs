// The home-screen icons (web/icons/: favicon, web/manifest.webmanifest, iOS "Add to Home Screen").
// The official ones (web/assets/branding/icon: the white C and cyan spiral) are the default. Instead, they can
// be made from a character's portrait: its first face, scaled up whole pixels at a time on black.
//   node scripts/app-icons.mjs <id>       # from a character's app files (kujira, or one made in the studio)
//   node scripts/app-icons.mjs --brand    # back to the official icons
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePNG, encodePNG, blank } from '../server/characters/png.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'web', 'icons');
if (!process.argv[2] || process.argv[2] === '--brand') {
  // the official set, copied as it ships (never re-scaled: the sizes were made from the originals)
  const B = path.join(ROOT, 'web', 'assets', 'branding', 'icon');
  const map = { 'icon-192.png': 'icon-192.png', 'icon-512.png': 'icon-512.png', 'icon-maskable-512.png': 'icon-maskable-512.png', 'apple-touch-icon.png': 'apple-touch-icon.png', 'favicon-32.png': 'icon-32.png', 'favicon-16.png': 'icon-16-pixel.png', 'favicon.ico': 'favicon-pixel.ico' }; // 16 px: the pixel-art C (scripts/brand-pixel-icon.mjs)
  fs.mkdirSync(OUT, { recursive: true });
  for (const [to, from] of Object.entries(map)) fs.copyFileSync(path.join(B, from), path.join(OUT, to));
  console.log(`official icons → web/icons: ${Object.keys(map).join(', ')}${process.argv[2] ? '' : '  (a character\'s face instead: node scripts/app-icons.mjs <id>)'}`);
  process.exit(0);
}
const id = process.argv[2];
const dir = path.join(ROOT, 'web', 'assets', 'characters', id);
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'character.json'), 'utf8'));
if (!manifest.portrait) throw new Error(`${id} has no portrait yet (import it first)`);
const sheet = decodePNG(fs.readFileSync(path.join(dir, manifest.portrait.file)));
const cell = manifest.portrait.cell;
const BG = [0, 0, 0];

// the face's own box inside its cell (so it fills the icon, whatever the margin around it)
let x0 = cell, y0 = cell, x1 = -1, y1 = -1;
for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) if (sheet.data[(y * sheet.width + x) * 4 + 3] > 0) {
  x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
}
if (x1 < 0) throw new Error('the first face is empty');
const fw = x1 - x0 + 1, fh = y1 - y0 + 1;

// fill: how much of the icon the face may take (maskable icons keep to the middle 80% circle)
function icon(size, fill) {
  if (size * fill < Math.max(fw, fh)) return shrunk(size); // smaller than the face: average, never crop
  const out = blank(size, size);
  for (let i = 0; i < out.data.length; i += 4) out.data.set([...BG, 255], i);
  const k = Math.max(1, Math.floor((size * fill) / Math.max(fw, fh)));
  const ox = Math.round((size - fw * k) / 2), oy = Math.round((size - fh * k) / 2);
  for (let y = 0; y < fh * k; y++) for (let x = 0; x < fw * k; x++) {
    const s = ((y0 + Math.floor(y / k)) * sheet.width + x0 + Math.floor(x / k)) * 4;
    const a = sheet.data[s + 3] / 255;
    if (!a) continue;
    const d = ((oy + y) * size + ox + x) * 4;
    for (let c = 0; c < 3; c++) out.data[d + c] = Math.round(sheet.data[s + c] * a + BG[c] * (1 - a));
  }
  return out;
}

// the face shrunk to fit a small icon (16 / 32 px): each icon pixel averages 4×4 samples of the face over the
// background, the face centred in a square
function shrunk(size) {
  const out = blank(size, size);
  const m = Math.max(fw, fh);
  const step = m / size;
  const ox = (m - fw) / 2, oy = (m - fh) / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const acc = [0, 0, 0];
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const sx = Math.floor(x * step + ((i + 0.5) * step) / 4 - ox), sy = Math.floor(y * step + ((j + 0.5) * step) / 4 - oy);
      let px = BG;
      if (sx >= 0 && sy >= 0 && sx < fw && sy < fh) {
        const s = ((y0 + sy) * sheet.width + x0 + sx) * 4;
        const a = sheet.data[s + 3] / 255;
        px = [0, 1, 2].map((c) => sheet.data[s + c] * a + BG[c] * (1 - a));
      }
      for (let c = 0; c < 3; c++) acc[c] += px[c] / 16;
    }
    out.data.set([...acc.map(Math.round), 255], (y * size + x) * 4);
  }
  return out;
}

fs.mkdirSync(OUT, { recursive: true });
const files = { 'icon-192.png': icon(192, 0.86), 'icon-512.png': icon(512, 0.86), 'icon-maskable-512.png': icon(512, 0.6), 'apple-touch-icon.png': icon(180, 0.8), 'favicon-32.png': icon(32, 1), 'favicon-16.png': icon(16, 1) };
for (const [name, img] of Object.entries(files)) fs.writeFileSync(path.join(OUT, name), encodePNG(img));
// favicon.ico too, so the tab shows the same face: an ICO holding one 32px PNG (any browser since Vista-era reads it)
const png32 = encodePNG(files['favicon-32.png']);
const ico = Buffer.alloc(22);
ico.writeUInt16LE(0, 0);
ico.writeUInt16LE(1, 2); // icon
ico.writeUInt16LE(1, 4); // one image
ico.writeUInt8(32, 6);
ico.writeUInt8(32, 7);
ico.writeUInt16LE(1, 10); // planes
ico.writeUInt16LE(32, 12); // bits per pixel
ico.writeUInt32LE(png32.length, 14);
ico.writeUInt32LE(22, 18); // the PNG follows the directory
fs.writeFileSync(path.join(OUT, 'favicon.ico'), Buffer.concat([ico, png32]));
console.log(`icons from ${id} (face ${fw}×${fh}) → web/icons: ${Object.keys(files).join(', ')}, favicon.ico  (back to the official ones: node scripts/app-icons.mjs --brand)`);
