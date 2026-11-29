// The screen's colour stages, for pictures drawn in JS (くじら's face, the cut-ins). The arena does the same
// on the GPU (screen.js). 0 one bit · 1 Yaseki Kujira's 4 colours · 2 16 colours · 3 256 · 4 full · 5 rainbow · 6 rainbow max
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const P1 = [[5, 6, 8], [13, 43, 77], [0, 229, 255], [244, 248, 255]];
const P2 = [[0, 0, 0], [0, 0, 170], [0, 170, 0], [0, 170, 170], [170, 0, 0], [170, 0, 170], [170, 85, 0], [170, 170, 170],
  [85, 85, 85], [85, 85, 255], [85, 255, 85], [85, 255, 255], [255, 85, 85], [255, 85, 255], [255, 255, 85], [255, 255, 255]];
function nearest(P, r, g, b) {
  let best = P[0];
  let bd = Infinity;
  for (const p of P) {
    const d = (r - p[0]) ** 2 * 0.3 + (g - p[1]) ** 2 * 0.59 + (b - p[2]) ** 2 * 0.11;
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}
function hsl(h, s, l) {
  h = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (x) => {
    x = ((x % 1) + 1) % 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 0.5) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
// flat: no dithering (a hard cut). Small pictures read better that way: dots would eat a 4-pixel eye
export function shade(c, stage, x, y, time, flat = false) {
  const [r, g, b] = c;
  const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const th = flat ? 0.5 : (BAYER[((y & 3) << 2) | (x & 3)] + 0.5) / 16;
  if (stage === 0) {
    const v = Math.min(1, Math.max(0, (L - 0.06) * 1.18));
    return v > th ? [241, 241, 234] : [8, 9, 10];
  }
  if (stage === 1) return nearest(P1, r + (th - 0.5) * 90, g + (th - 0.5) * 90, b + (th - 0.5) * 90);
  if (stage === 2) return nearest(P2, r + (th - 0.5) * 70, g + (th - 0.5) * 70, b + (th - 0.5) * 70);
  if (stage === 3) return [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v + (th - 0.5) * 51)) / 51) * 51);
  if (stage === 5 && L > 0.42) {
    const k = hsl(x * 6 + y * 4 - time * 90, 1, 0.45 + L * 0.3);
    return [r + (k[0] - r) * 0.6, g + (k[1] - g) * 0.6, b + (k[2] - b) * 0.6];
  }
  if (stage === 6 && L > 0.1) return hsl(L * 260 + x * 8 + y * 3 - time * 170, 1, 0.2 + L * 0.6);
  return [r, g, b];
}


// a whole image (ImageData-like {width, height, data}) shaded in place; transparent pixels stay transparent
export function shadeImage(img, stage, time = 0, { flat = false } = {}) {
  if (stage === 4) return img;
  const d = img.data;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      if (d[i + 3] < 8) continue;
      const o = shade([d[i], d[i + 1], d[i + 2]], stage, x, y, time, flat);
      d[i] = o[0];
      d[i + 1] = o[1];
      d[i + 2] = o[2];
    }
  }
  return img;
}
