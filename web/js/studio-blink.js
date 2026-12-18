import { eyeProfile, eyeRows, poseHasEyes } from './ultimate/host-eyes.js';

const width = 1536;
const smooth = (x) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

// The fully closed frame of workshopEyes, without lighting or gaze.
// Leave alpha, foreground hair and every unmarked pixel untouched.
export function closedStrip(pixels, profile) {
  const out = pixels.slice();
  if (!profile) return out;
  const stride = width * 4;
  for (let x = 0; x < width; x++) {
    const span = x * 4;
    const end = profile[span + 3];
    if (!end) continue;
    const skin = span + stride, travel = skin + stride, clip = travel + stride;
    const top = profile[span], upper = profile[span + 1], lower = profile[span + 2];
    const arc = profile[clip + 2] > 0;
    const u = (x + .5 - profile[travel]) / (profile[travel + 1] + 1 - profile[travel]);
    const arch = 4 * u * (1 - u);
    const slide = arc ? profile[travel + 3] * (2.5 + 3 * arch) : (lower - upper) * .78;
    const lid = upper + slide;
    const band = (upper - top - 2) * (.44 + .3 * arch);
    for (let y = Math.max(0, top, profile[clip]); y < Math.min(end, eyeRows); y++) {
      const p = y + .5;
      let alpha = 0, source = 0;
      if (!profile[clip + 1]) {
        if (arc) {
          alpha = smooth(p - lid + band) * (1 - smooth((p - lid + 1) / 2));
          source = Math.floor(profile[clip + 3]) * stride + Math.floor(profile[clip + 2]) * 4;
        } else if (p < lid) {
          alpha = smooth(p - slide - top - .5);
          source = Math.floor(Math.max(top + 2, Math.min(p - slide, upper - 2))) * stride + span;
        }
      }
      for (let k = 0; k < 3; k++) {
        out[y * stride + span + k] = profile[skin + k] * 255 * (1 - alpha) + pixels[source + k] * alpha;
      }
    }
  }
  return out;
}

// Load the finished atlas only when a preview opens. Share both frames
// across the three cards and retain at most one atlas version.
let current;
export async function blinkFrames(url, column) {
  const result = await loadStrip(url);
  if (!poseHasEyes(result.profile, column)) throw new Error('No eye pair');
  return result;
}

function loadStrip(url) {
  if (current?.url === url) return current.frames;
  const image = new Image();
  image.src = url;
  const frames = image.decode().then(() => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = eyeRows;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const open = ctx.getImageData(0, 0, width, eyeRows);
    const profile = eyeProfile(open.data);
    const closed = new ImageData(closedStrip(open.data, profile), width, eyeRows);
    return { open, closed, profile };
  }).catch((error) => {
    if (current?.frames === frames) current = null;
    throw error;
  });
  current = { url, frames };
  return frames;
}
