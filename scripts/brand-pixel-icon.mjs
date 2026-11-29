// The 16 px favicon as pixel art (web/assets/branding/icon/icon-16-pixel.png) and the favicon.ico that
// holds it with the brand pack's 32 / 48 px icons (favicon-pixel.ico). At 16 px the pack's spiral turns to
// mud, so this one keeps the white C and puts a Spiral Cyan circle where the spiral is.
//   node scripts/brand-pixel-icon.mjs      (then node scripts/app-icons.mjs --brand to use it)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePNG } from '../server/characters/png.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'web', 'assets', 'branding', 'icon');
const GRID = [
  '.....kkkkkk.....',
  '...kkkkkkkkkk...',
  '..kkkwwwwwwkkk..',
  '.kkwwwwwwwwwwkk.',
  '.kwwwkkkkkkwwwk.',
  'kkwwkkkkkkkkkkkk',
  'kwwkkkCccCkkkkkk',
  'kwwkkkcccckkkkkk',
  'kwwkkkcccckkkkkk',
  'kwwkkkCccCkkkkkk',
  'kkwwkkkkkkkkkkkk',
  '.kwwwkkkkkkwwwk.',
  '.kkwwwwwwwwwwkk.',
  '..kkkwwwwwwkkk..',
  '...kkkkkkkkkk...',
  '.....kkkkkk.....',
];
// Abyss Ink, white, Spiral Cyan (docs/brand-guidelines.md); C is half cyan on the circle's corners so it reads
// round, not as a plus; '.' is transparent
const COLOR = { k: [0x10, 0x10, 0x15, 255], w: [0xff, 0xff, 0xff, 255], c: [0x00, 0xe5, 0xff, 255], C: [0x08, 0x7b, 0x8a, 255], '.': [0, 0, 0, 0] };
const data = new Uint8Array(16 * 16 * 4);
GRID.forEach((row, y) => {
  if (row.length !== 16) throw new Error(`row ${y} is ${row.length} wide`);
  [...row].forEach((ch, x) => data.set(COLOR[ch], (y * 16 + x) * 4));
});
const png16 = encodePNG({ width: 16, height: 16, data });
fs.writeFileSync(path.join(DIR, 'icon-16-pixel.png'), png16);

// favicon-pixel.ico: PNG entries (16 pixel art, then the pack's 32 and 48)
const images = [
  [16, png16],
  [32, fs.readFileSync(path.join(DIR, 'icon-32.png'))],
  [48, fs.readFileSync(path.join(DIR, 'icon-48.png'))],
];
const head = Buffer.alloc(6 + 16 * images.length);
head.writeUInt16LE(0, 0);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(images.length, 4);
let offset = head.length;
images.forEach(([size, png], i) => {
  const e = 6 + i * 16;
  head.writeUInt8(size, e);
  head.writeUInt8(size, e + 1);
  head.writeUInt16LE(1, e + 4);
  head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(png.length, e + 8);
  head.writeUInt32LE(offset, e + 12);
  offset += png.length;
});
fs.writeFileSync(path.join(DIR, 'favicon-pixel.ico'), Buffer.concat([head, ...images.map(([, png]) => png)]));
console.log('icon-16-pixel.png + favicon-pixel.ico (16 pixel art, 32, 48) → web/assets/branding/icon/');
