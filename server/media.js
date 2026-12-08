// Images and videos for the LOG: the browser asks for a picture or a video the agent wrote, read, generated or named in
// its reply, and gets it only when it is an image or video file inside one of the allowed folders: the session's work
// folder, the session's own
// scratch folder, the orchestrator's worktrees (workers write there), the folders where Codex and Grok save the
// pictures they generate, the folders of this session's own Antigravity conversations (harnessPictureDirs), and the
// copies of pictures a tool handed to the agent (tool-images.js). Nothing else on the disk, and never a URL from the
// internet (that would let a reply leak data by loading it).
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
// videos the browser plays itself (nothing is converted): the LOG shows their first frame, the viewer plays them.
// A video has its own size limit; its player asks for the part it needs (Range, sendMedia below)
export const VIDEO_TYPES = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
export const MEDIA_TYPES = { ...IMAGE_TYPES, ...VIDEO_TYPES };

// where Codex's built-in image_gen saves its pictures
export const codexImageDir = () => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'generated_images');

// where Antigravity saves the pictures it makes: a folder per conversation (its ACP session id),
// ~/.gemini/antigravity-cli/brain/<id>/ (agy 1.5.24). CRUNCH_ANTIGRAVITY_BRAIN moves it (the tests' fake brain)
export const antigravityBrain = () => process.env.CRUNCH_ANTIGRAVITY_BRAIN || path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
// the harnesses that keep their pictures in a folder per conversation: harness id → (conversation id) → that folder
const PICTURES_PER_CONVERSATION = { antigravity: (id) => path.join(antigravityBrain(), id) };
// a conversation id that can be a folder's name: letters, digits, "_" and "-" (no "." or slash: never another folder)
const CONVERSATION_ID = /^[\w-]{1,80}$/;
const KEEP_IDS = 20;

// a harness's conversation id, kept to resume it next turn (s.harnessSessions). For a harness of
// PICTURES_PER_CONVERSATION every id the session used is kept as well (s.harnessUsed, the newest 20): when a
// conversation could not be resumed and a new one started, the pictures of the earlier one still show
export function noteHarnessSession(s, harness, hid) {
  if (!s || !harness || !hid) return;
  s.harnessSessions = { ...(s.harnessSessions || {}), [harness]: hid };
  if (!PICTURES_PER_CONVERSATION[harness]) return;
  const used = ((s.harnessUsed || {})[harness] || []).filter((x) => x !== hid);
  s.harnessUsed = { ...(s.harnessUsed || {}), [harness]: [...used, hid].slice(-KEEP_IDS) };
}

// the picture folders of this session's own conversations with such a harness (Antigravity: brain/<id>/ for each id
// it used). Never the whole brain folder, so no other session's pictures; none when no id is known (an older session
// that never ran Antigravity, or one from before ids were kept: its newest id still counts)
export function harnessPictureDirs(s) {
  const out = [];
  for (const [harness, dirOf] of Object.entries(PICTURES_PER_CONVERSATION)) {
    const ids = new Set([...(((s && s.harnessUsed) || {})[harness] || []), ((s && s.harnessSessions) || {})[harness]]);
    for (const id of ids) if (typeof id === 'string' && CONVERSATION_ID.test(id)) out.push(dirOf(id));
  }
  return out;
}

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

// → { file, type, size, video } or { status, error }. The real path (links and junctions followed) must be inside a
// root, and its own extension decides the kind and the size limit. guard: { dataDirs } (the LOG's route): the data
// folders' rules above
export function resolveMedia(requested, { base, roots, guard = null }) {
  const want = String(requested || '');
  if (!want || want.includes('\0') || want.length > 2048) return { status: 400, error: 'bad path' };
  if (!base) return { status: 404, error: 'the session has no work folder' };
  const abs = path.resolve(base, want);
  if (!MEDIA_TYPES[path.extname(abs).toLowerCase()]) return { status: 415, error: 'not an image or video file' };
  const file = real(abs);
  if (!file) return { status: 404, error: 'no such file' };
  const type = MEDIA_TYPES[path.extname(file).toLowerCase()];
  if (!type) return { status: 415, error: 'not an image or video file' };
  const video = !!VIDEO_TYPES[path.extname(file).toLowerCase()];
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
  if (video && st.size > MAX_VIDEO_BYTES) return { status: 413, error: 'video too large', maxBytes: MAX_VIDEO_BYTES };
  if (!video && st.size > MAX_BYTES) return { status: 413, error: 'image too large', maxBytes: MAX_BYTES };
  return { file, type, size: st.size, video };
}

// the part of a file a Range header asks for: "bytes=a-b", "bytes=a-" or "bytes=-n" (the last n bytes) → { start, end }
// (end included); a part that starts past the end → 'unsatisfiable'. No header, or a form this does not read (several
// parts at once) → null: the whole file
export function rangeOf(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start;
  let end;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (!n) return 'unsatisfiable';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isSafeInteger(start) || start >= size || end < start) return 'unsatisfiable';
  return { start, end };
}

// the file found by resolveMedia: whole (200), or the part a Range header asks for (206 with Content-Range: a video's
// player asks for the part it seeks to). A part past the end: 416 with the file's size. HEAD: the headers only
export function sendMedia(req, res, hit) {
  const head = {
    'Content-Type': hit.type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Disposition': 'inline',
  };
  const part = rangeOf(req && req.headers && req.headers.range, hit.size);
  if (part === 'unsatisfiable') {
    res.writeHead(416, { ...head, 'Content-Range': `bytes */${hit.size}`, 'Content-Length': 0 });
    return res.end();
  }
  if (part) res.writeHead(206, { ...head, 'Content-Range': `bytes ${part.start}-${part.end}/${hit.size}`, 'Content-Length': part.end - part.start + 1 });
  else res.writeHead(200, { ...head, 'Content-Length': hit.size });
  if (req && req.method === 'HEAD') return res.end();
  fs.createReadStream(hit.file, part || undefined)
    .on('error', () => res.destroy())
    .pipe(res);
}
