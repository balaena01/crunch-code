// The home-screen icons (web/icons/*.png, used by web/manifest.webmanifest and iOS "Add to Home Screen"),
// made from a character's portrait: its first face, scaled up whole pixels at a time on black.
//   node scripts/app-icons.mjs            # from くじら (web/assets/characters/kujira)
//   node scripts/app-icons.mjs <id>       # from another character's app files
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePNG, encodePNG, blank } from '../server/characters/png.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const id = process.argv[2] || 'kujira';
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

const OUT = path.join(ROOT, 'web', 'icons');
fs.mkdirSync(OUT, { recursive: true });
const files = { 'icon-192.png': icon(192, 0.86), 'icon-512.png': icon(512, 0.86), 'icon-maskable-512.png': icon(512, 0.6), 'apple-touch-icon.png': icon(180, 0.8), 'favicon-32.png': icon(32, 1) };
for (const [name, img] of Object.entries(files)) fs.writeFileSync(path.join(OUT, name), encodePNG(img));
console.log(`icons from ${id} (face ${fw}×${fh}) → web/icons: ${Object.keys(files).join(', ')}`);
