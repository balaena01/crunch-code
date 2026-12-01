// Pictures a tool handed back to the agent, kept for the LOG: Claude Code's Read of an image file (the tool_result
// carries the picture), a picture from an MCP tool (Claude Code, Codex, ACP agents) and Codex's view_image. The
// session's record holds only the saved file's path; the picture itself is written once, named by its content, in
// DATA_DIR/tool-images (server/index.js serves pictures for the LOG from there). The copy is what the agent saw at
// that moment: a file read from outside the work folder shows too, and a file written over later does not change
// the old cards.
//   - one picture: at most MAX_TOOL_IMAGE bytes (decoded). A bigger one is not kept; the event says how many were
//     left out (imagesOver) and the LOG says so under the card.
//   - the folder: the newest KEEP_FILES pictures and at most KEEP_BYTES; older ones are removed (their thumbnails
//     in old sessions then stay hidden, like any picture that is gone).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './settings.js';

export const TOOL_IMAGE_DIR = path.join(DATA_DIR, 'tool-images');
export const MAX_TOOL_IMAGE = 5 * 1024 * 1024;
const MAX_PER_RESULT = 8;
const KEEP_FILES = 400;
const KEEP_BYTES = 300 * 1024 * 1024;
// SVG is left out: opened directly it could run script
const TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };
const EXTS = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

// remove the oldest pictures beyond the limits
function prune(dir) {
  try {
    const all = fs
      .readdirSync(dir)
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { f, at: st.mtimeMs, size: st.size };
      })
      .sort((a, b) => b.at - a.at);
    let bytes = 0;
    all.forEach((x, i) => {
      bytes += x.size;
      if (i >= KEEP_FILES || bytes > KEEP_BYTES) fs.rmSync(path.join(dir, x.f), { force: true });
    });
  } catch {
    // the pictures stay; only the oldest are removed
  }
}

// pictures: [{ mime, data: base64 } | { mime, buf: Buffer }] → { images: [saved file paths], over: how many were too big }
export function keepToolImages(pictures, { dir = TOOL_IMAGE_DIR } = {}) {
  const images = [];
  let over = 0;
  const list = (Array.isArray(pictures) ? pictures : []).filter((p) => p && TYPES[String(p.mime || '').toLowerCase()]);
  for (const p of list.slice(0, MAX_PER_RESULT)) {
    const ext = TYPES[String(p.mime).toLowerCase()];
    let buf = p.buf;
    if (!buf) {
      const data = typeof p.data === 'string' ? p.data : '';
      if (Math.floor((data.length * 3) / 4) > MAX_TOOL_IMAGE + 4) {
        over++;
        continue;
      }
      buf = Buffer.from(data, 'base64');
    }
    if (!buf.length) continue;
    if (buf.length > MAX_TOOL_IMAGE) {
      over++;
      continue;
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20)}${ext}`);
      if (fs.existsSync(file)) {
        const now = new Date();
        fs.utimesSync(file, now, now); // seen again: counts as new for the limits
      } else fs.writeFileSync(file, buf);
      if (!images.includes(file)) images.push(file);
    } catch {
      // not saved: the card shows without it
    }
  }
  over += Math.max(0, list.length - MAX_PER_RESULT);
  if (images.length) prune(dir);
  return { images, over };
}

// an image file on the disk (Codex's view_image names one) → a picture for keepToolImages, { over: true } when it
// is too big, or null when it is not a readable image file
export function pictureFromFile(file) {
  const mime = EXTS[path.extname(String(file || '')).toLowerCase()];
  if (!mime) return null;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    if (st.size > MAX_TOOL_IMAGE) return { over: true };
    return { mime, buf: fs.readFileSync(file) };
  } catch {
    return null;
  }
}

// the fields a tool.result event gets from keepToolImages
export const imageFields = (kept) => ({ ...(kept.images.length ? { images: kept.images } : {}), ...(kept.over ? { imagesOver: kept.over } : {}) });
