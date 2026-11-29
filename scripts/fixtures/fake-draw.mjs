// Test pictures for the fake Codex / ACP agents: simple figures on a transparent background, shaped
// like what the character pipeline expects (a 3×2 sprite sheet, a square bust, a 3×3 face sheet), so
// the importer has something real to clean up.
import { encodePNG, blank } from '../../server/characters/png.js';

function rect(im, x0, y0, w, h, c) {
  for (let y = Math.max(0, y0); y < Math.min(im.height, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(im.width, x0 + w); x++) {
      const o = (y * im.width + x) * 4;
      im.data[o] = c[0];
      im.data[o + 1] = c[1];
      im.data[o + 2] = c[2];
      im.data[o + 3] = 255;
    }
  }
}

// a little figure (dark outline, brown head, white body, red scarf) filling a w×h box, drawn in blocks of k px
function figure(im, x, y, w, h, k) {
  const snap = (v) => Math.round(v / k) * k;
  const ol = [16, 18, 34];
  const hw = snap(w * 0.5), hh = snap(h * 0.34), bw = snap(w * 0.7), bh = snap(h * 0.5);
  const hx = snap(x + (w - hw) / 2), hy = snap(y);
  const bx = snap(x + (w - bw) / 2), by = hy + hh;
  rect(im, hx - k, hy - k, hw + 2 * k, hh + 2 * k, ol);
  rect(im, bx - k, by - k, bw + 2 * k, bh + 2 * k, ol);
  rect(im, hx, hy, hw, hh, [150, 100, 70]);
  rect(im, hx + snap(hw * 0.2), hy + snap(hh * 0.45), k * 2, k * 2, [0, 220, 255]);
  rect(im, hx + snap(hw * 0.65), hy + snap(hh * 0.45), k * 2, k * 2, [0, 220, 255]);
  rect(im, bx, by, bw, bh, [240, 242, 248]);
  rect(im, bx, by, bw, k * 3, [200, 30, 40]);
}

export function drawAsset(asset) {
  if (asset.startsWith('arena-')) {
    const im = blank(1536, 1024);
    for (let i = 0; i < 6; i++) figure(im, (i % 3) * 512 + 176, ((i / 3) | 0) * 512 + 90, 160 + (i % 2) * 8, 330, 8);
    return encodePNG(im);
  }
  if (asset === 'portrait') {
    const im = blank(1254, 1254);
    for (let i = 0; i < 9; i++) figure(im, (i % 3) * 418 + 60, ((i / 3) | 0) * 418 + 50, 300, 330, 9);
    return encodePNG(im);
  }
  const im = blank(1254, 1254);
  figure(im, 300, 150, 650, 1104, 6);
  return encodePNG(im);
}
