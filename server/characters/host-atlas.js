// One transparent 1536 x 1024 texture. Each pose occupies a 512 px column.
// The counter hides the feet. Register poses at the legs to keep a reaching arm
// from shifting the whole body sideways, and keep the head above the counter.
import fs from 'node:fs';
import path from 'node:path';
import { blank, decodePNG, encodePNG } from './png.js';
import { latestRaw, maskOf } from './pipeline.js';
import { HOST_ASSETS } from './sheets.js';
import { hostBox, hostScale } from './host-guide.js';
import { eyeProfile, eyeRows, poseHasEyes } from '../../web/js/ultimate/host-eyes.js';

// Keep only the verdicts. A revision's check file describes its raw drawing,
// whereas blinking depends on the fitted pixels in the current atlas.
const checks = new Map();
export function hostBlink({ outDir }, atlas) {
  const file = path.join(outDir, 'ultimate.png');
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  const stamp = [stat.ino, stat.mtimeMs, stat.ctimeMs, stat.size].join('/');
  const cached = checks.get(file);
  if (!atlas && cached?.stamp === stamp) return cached.result;
  if (!atlas) {
    try {
      atlas = decodePNG(fs.readFileSync(file));
    } catch {
      return null;
    }
  }
  if (atlas.width !== 1536 || atlas.height !== 1024) return null;
  const profile = eyeProfile(atlas.data.subarray(0, 1536 * eyeRows * 4));
  const missing = HOST_ASSETS.filter((_, i) => !poseHasEyes(profile, i));
  const result = { ready: HOST_ASSETS.length - missing.length, total: HOST_ASSETS.length, missing };
  checks.set(file, { stamp, result });
  return result;
}

function paintPose(out, img, column) {
  const { width: w, height: h, data } = img;
  const mask = maskOf(img);
  let left = w, right = -1, top = h, bottom = -1;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % w, y = Math.floor(i / w);
    left = Math.min(x, left);
    top = Math.min(y, top);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  if (bottom <= top || right <= left) throw new Error('Empty host pose');
  let sum = 0, n = 0;
  for (let y = Math.round(top * .33 + bottom * .67); y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      if (mask[y * w + x]) { sum += x; n++; }
    }
  }
  const scale = hostScale(right - left + 1, bottom - top + 1);
  const center = n ? sum / n : (left + right) / 2;
  const half = hostBox.width / (2 * scale);
  const axis = Math.max(right - half, Math.min(left + half, center));
  // Interpolate with premultiplied alpha so a flat key color never leaks into the outline.
  for (let y = 30; y < 996; y++) {
    const py = (y - hostBox.top) / scale + top, y0 = Math.floor(py), fy = py - y0;
    if (py < top - 1 || py > bottom + 1) continue;
    for (let x = 8; x < 504; x++) {
      const px = (x - 256) / scale + axis, x0 = Math.floor(px), fx = px - x0;
      if (px < left - 1 || px > right + 1) continue;
      let r = 0, g = 0, b = 0, alpha = 0;
      for (let k = 0; k < 4; k++) {
        const u = x0 + (k & 1), v = y0 + (k >> 1), i = v * w + u;
        if (u < 0 || u >= w || v < 0 || v >= h || !mask[i]) continue;
        const a = data[i * 4 + 3] * (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy);
        alpha += a;
        r += data[i * 4] * a;
        g += data[i * 4 + 1] * a;
        b += data[i * 4 + 2] * a;
      }
      if (!alpha) continue;
      const p = (y * out.width + column * 512 + x) * 4;
      out.data[p] = r / alpha;
      out.data[p + 1] = g / alpha;
      out.data[p + 2] = b / alpha;
      out.data[p + 3] = alpha;
    }
  }
}

export function buildHost({ dir, outDir }) {
  const files = HOST_ASSETS.map((a) => latestRaw(dir, a));
  if (files.includes(null)) return false;
  const atlas = blank(1536, 1024);
  files.forEach((f, i) => paintPose(atlas, decodePNG(fs.readFileSync(f)), i));
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, 'ultimate.png');
  fs.writeFileSync(file + '.tmp', encodePNG(atlas));
  fs.renameSync(file + '.tmp', file);
  return hostBlink({ outDir }, atlas);
}
