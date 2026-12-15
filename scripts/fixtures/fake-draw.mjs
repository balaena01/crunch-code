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

// backdrop: none (transparent, as Codex saves) or, for an AI whose pictures have no transparency (Grok Build,
// Antigravity), 'magenta' (the flat colour the words ask for), 'checker' (the grey-and-white squares an AI may paint
// when asked for "transparent") or 'busy' (a scene that cannot be taken out: the picture must be marked)
function paint(im, backdrop) {
  if (!backdrop) return;
  for (let y = 0; y < im.height; y++) {
    for (let x = 0; x < im.width; x++) {
      const c = backdrop === 'magenta' ? [252, 4, 250] : backdrop === 'checker' ? ((((x / 24) | 0) + ((y / 24) | 0)) % 2 ? [204, 204, 204] : [255, 255, 255]) : [((x * 37) ^ (y * 91)) & 255, ((x * 13) ^ (y * 57)) & 255, ((x * 71) ^ (y * 29)) & 255];
      im.data.set([...c, 255], (y * im.width + x) * 4);
    }
  }
}

export function drawAsset(asset, backdrop = null, prompt = '') {
  if (prompt.includes('Single frame repair:')) {
    const im = blank(256, 256);
    paint(im, backdrop);
    figure(im, 40, 24, 172, 244, 6);
    return encodePNG(im);
  }
  const parts = /Valid IDs: ([a-z,-]+(?: [a-z,-]+)*)\./.exec(prompt)?.[1].split(', ') || [];
  if (parts[0]?.startsWith('host-')) {
    const im = blank(256 * parts.length, 512);
    paint(im, backdrop);
    for (const [i, part] of parts.entries()) {
      figure(im, i * 256 + 8, 12, 240, 570, 10);
      if (part === 'host-take') rect(im, i * 256 + 8, 216, 100, 42, [194, 56, 30]);
      if (part === 'host-give') rect(im, i * 256 + 44, 236, 168, 48, [241, 193, 65]);
    }
    return encodePNG(im);
  }
  if (parts.length > 1) {
    const arena = parts[0].startsWith('arena-');
    const im = arena ? blank(768, 1024) : blank(768, 384 * Math.ceil(parts.length / 2));
    paint(im, backdrop);
    if (arena) for (let i = 0; i < 12; i++) figure(im, i % 3 * 256 + 86, Math.floor(i / 3) * 256 + 34, 84 + i % 2 * 4, 192, 4);
    else for (let i = 0; i < parts.length; i++) {
      if (parts[i] === 'cutin-oops' && prompt.includes('[skip-cutin-oops]')) continue;
      figure(im, i % 2 * 384 + 50, Math.floor(i / 2) * 384 + 40, 288, 386, 4);
    }
    return encodePNG(im);
  }
  if (asset.startsWith('arena-')) {
    const im = blank(1536, 1024);
    paint(im, backdrop);
    for (let i = 0; i < 6; i++) figure(im, (i % 3) * 512 + 176, ((i / 3) | 0) * 512 + 90, 160 + (i % 2) * 8, 330, 8);
    return encodePNG(im);
  }
  if (asset === 'portrait') {
    const im = blank(1254, 1254);
    paint(im, backdrop);
    for (let i = 0; i < 9; i++) figure(im, (i % 3) * 418 + 60, ((i / 3) | 0) * 418 + 50, 300, 330, 9);
    return encodePNG(im);
  }
  const im = blank(1254, 1254);
  paint(im, backdrop);
  figure(im, 300, 150, 650, 1104, 6);
  return encodePNG(im);
}
