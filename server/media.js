// Images for the LOG: the browser asks for a picture the agent wrote, read, generated or named in its reply, and gets
// it only when it is an image file inside one of the allowed folders: the session's work folder, the session's own
// scratch folder, the orchestrator's worktrees (workers write there), the folders where Codex and Grok save the
// pictures they generate, and the copies of pictures a tool handed to the agent (tool-images.js). Nothing else on the
// disk, and never a URL from the internet (that would let a reply leak data by loading it).
// Inside the app's data folder (guard.dataDirs) a picture is shown only through a root that does not hold the data
// folder itself (the session's own scratch, tool-images, the equipment pictures, the worktrees, a work folder inside
// the data folder): a work folder that holds the data folder (a home folder) shows nothing of it, so no other
// session's scratch and nothing near the key files. A key file's place (server/keyfiles.js) is never shown.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keyShapeIn } from './keyfiles.js';

export const IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
};
// SVG is left out on purpose: opened directly in a tab it could run script on this page's origin
const MAX_BYTES = 25 * 1024 * 1024;

// where Codex's built-in image_gen saves its pictures
export const codexImageDir = () => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'generated_images');

const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};
const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// → { file, type, size } or { status, error }. The real path (links and junctions followed) must be inside a root.
// guard: { dataDirs } (the LOG's route): the data folders' rules above
export function resolveImage(requested, { base, roots, guard = null }) {
  const want = String(requested || '');
  if (!want || want.includes('\0') || want.length > 2048) return { status: 400, error: 'bad path' };
  if (!base) return { status: 404, error: 'the session has no work folder' };
  const abs = path.resolve(base, want);
  if (!IMAGE_TYPES[path.extname(abs).toLowerCase()]) return { status: 415, error: 'not an image file' };
  const file = real(abs);
  if (!file) return { status: 404, error: 'no such file' };
  const type = IMAGE_TYPES[path.extname(file).toLowerCase()];
  if (!type) return { status: 415, error: 'not an image file' };
  const realRoots = roots.map((r) => r && real(r)).filter(Boolean);
  const ok = realRoots.some((r) => inside(file, r));
  if (!ok) return { status: 403, error: 'outside the work folder' };
  if (guard) {
    const data = (guard.dataDirs || []).map((d) => d && real(d)).filter(Boolean);
    if (keyShapeIn(data, file)) return { status: 403, error: 'a key file' };
    const holds = (r) => data.some((d) => d === r || inside(d, r));
    if (data.some((d) => inside(file, d)) && !realRoots.filter((r) => !holds(r)).some((r) => inside(file, r))) return { status: 403, error: 'inside the data folder' };
  }
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return { status: 404, error: 'no such file' };
  }
  if (!st.isFile()) return { status: 404, error: 'no such file' };
  if (st.size > MAX_BYTES) return { status: 413, error: 'image too large' };
  return { file, type, size: st.size };
}

export function sendImage(res, hit) {
  res.writeHead(200, {
    'Content-Type': hit.type,
    'Content-Length': hit.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Disposition': 'inline',
  });
  fs.createReadStream(hit.file).pipe(res);
}
