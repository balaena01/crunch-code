// Images and videos for the LOG: the browser asks for a picture or a video the agent wrote, read, generated or named in
// its reply, and gets it only when it is an image or video file inside one of the allowed folders: the session's work
// folder and scratch (GameMaster also has the registered projects and other sessions' scratch), the orchestrator's
// worktrees (workers write there), the folders where Codex and Grok save the
// pictures they generate, the folders of this session's own Antigravity conversations (harnessPictureDirs), and the
// copies of pictures a tool handed to the agent (tool-images.js). Nothing else on the disk, and never a URL from the
// internet (that would let a reply leak data by loading it).
// The LOG has a separate list of permitted places in the app's data folder (guard.dataRoots). A registered
// project, even a home folder or a link, never grants access to internal data.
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

const refused = { status: 403, error: 'outside the allowed folders' };
const missing = { status: 404, error: 'no such file' };
const identity = (stat) => `${stat.dev}:${stat.ino}:${stat.nlink}`;
function realFolder(root) {
  try {
    // A project replaced with a junction must not change the files the LOG can open.
    return fs.lstatSync(root).isDirectory() ? real(root) : null;
  } catch {
    return null;
  }
}

// Check the requested location before touching it (including Windows network paths), then check the final
// file against the same root. An internal directory must still be in its original place under the real data
// folder, even when the root itself, or scratch/ above it, was replaced with a junction.
function locate(abs, { roots, guard, text = false }) {
  if (process.platform === 'win32' && (/^\\\\[?.]\\/.test(abs) || abs.slice(2).includes(':'))) return refused;
  if ((guard || text) && secretPlace(abs)) return refused;
  const data = guard?.dataDirs || [];
  const internal = data.find((d) => inside(abs, d));
  const allowed = internal ? guard.dataRoots : roots;
  const candidates = (allowed || []).filter((r) => r && inside(abs, r));
  if (!candidates.length || keyShapeIn(data, abs)) return refused;
  const file = real(abs);
  if (!file) return missing;
  if ((guard || text) && secretPlace(file)) return refused;
  const realData = data.map(real).filter(Boolean);
  if (keyShapeIn(realData, file)) return refused;
  if (internal) {
    const dir = real(internal);
    if (!dir || !candidates.some((r) => inside(r, internal) && inside(file, path.join(dir, path.relative(internal, r))))) return refused;
  } else {
    if (realData.some((d) => inside(file, d))) return refused;
    if (guard) {
      // A broader parent project must not let a link leave a nested project or skip that project's rules.
      const project = candidates.sort((a, b) => b.length - a.length)[0];
      const folder = realFolder(project);
      if (!folder || !inside(file, folder)) return refused;
      if (guard.allowRead && !guard.allowRead(abs, file, folder)) return refused;
      if (path.relative(abs, file)) {
        const target = roots.filter((r) => r && inside(file, r)).sort((a, b) => b.length - a.length)[0];
        if (target && path.relative(target, folder) && guard.allowRead && !guard.allowRead(abs, file, target)) return refused;
      }
    } else if (!candidates.some((r) => {
      const folder = real(r);
      return folder && inside(file, folder);
    })) return refused;
  }
  let st;
  try {
    st = fs.statSync(file, { bigint: true });
  } catch {
    return missing;
  }
  if (!st.isFile()) return missing;
  if (guard && st.nlink > 1n) return refused;
  return { file, size: Number(st.size), identity: identity(st) };
}

// Keep the checked object open for the entire read. A replaced link or file must not redirect a later open.
function openChecked(hit) {
  const fd = fs.openSync(hit.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd, { bigint: true });
    if (st.isFile() && identity(st) === hit.identity && real(hit.file) === hit.file) return fd;
    throw new Error('file changed');
  } catch (err) {
    fs.closeSync(fd);
    throw err;
  }
}

// → { file, type, size, video } or { status, error }. The real path (links and junctions followed) must be inside a
// root, and its own extension decides the kind and the size limit. The LOG also checks the data and project rules.
export function resolveMedia(requested, { base, roots, guard = null }) {
  const want = String(requested || '');
  if (!want || want.includes('\0') || want.length > 2048) return { status: 400, error: 'bad path' };
  if (!base) return { status: 404, error: 'the session has no work folder' };
  const abs = path.resolve(base, want);
  if (!MEDIA_TYPES[path.extname(abs).toLowerCase()]) return { status: 415, error: 'not an image or video file' };
  const hit = locate(abs, { roots, guard });
  if (hit.status) return hit;
  const type = MEDIA_TYPES[path.extname(hit.file).toLowerCase()];
  if (!type) return { status: 415, error: 'not an image or video file' };
  const video = !!VIDEO_TYPES[path.extname(hit.file).toLowerCase()];
  if (video && hit.size > MAX_VIDEO_BYTES) return { status: 413, error: 'video too large', maxBytes: MAX_VIDEO_BYTES };
  if (!video && hit.size > MAX_BYTES) return { status: 413, error: 'image too large', maxBytes: MAX_BYTES };
  return { ...hit, type, video };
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
  let fd;
  if (req?.method !== 'HEAD' && hit.size) {
    try {
      fd = openChecked(hit);
    } catch {
      res.writeHead(404, { 'Content-Length': 0 });
      return res.end();
    }
  }
  if (part) res.writeHead(206, { ...head, 'Content-Range': `bytes ${part.start}-${part.end}/${hit.size}`, 'Content-Length': part.end - part.start + 1 });
  else res.writeHead(200, { ...head, 'Content-Length': hit.size });
  if (fd == null) return res.end();
  const stream = fs.createReadStream(hit.file, { fd, end: hit.size - 1, ...part });
  res.once('close', () => stream.destroy());
  stream.on('error', () => res.destroy()).pipe(res);
}

// ── text files for the LOG's file view (web/js/diffview.js; GET /api/sessions/:id/text) ──
// A reply's link to a text file ([x-post.md](file:///…), a tool row's file) opens in the side panel. The same folders
// and the same data-folder rules as a picture (locate), with a separate list of text extensions:
//   - only these extensions (and a few files without one): Markdown, plain text, data files, logs, source code. No
//     .env, .ini, .pem, .key and no file without an extension outside TEXT_NAMES
//   - never a file whose name or folder says it holds a secret (SECRET_NAME, SECRET_DIRS), even with such an extension
//   - a file with a NUL byte is binary: refused (a UTF-16 file with its BOM is read as text)
// The first MAX_TEXT_BYTES are sent; the rest is left out and the answer says how much (cut)
export const TEXT_EXTS = new Set(
  ('md markdown mdx txt text rst adoc json jsonc jsonl ndjson yaml yml toml csv tsv log xml html htm css scss sass less ' +
    'js mjs cjs jsx ts mts cts tsx py pyi rb go rs java kt kts swift c h cc cpp cxx hpp hh cs fs php sh bash zsh fish ' +
    'ps1 psm1 bat cmd sql lua r dart vue svelte scala pl ex exs erl hs ml clj zig nim gradle tf hcl proto graphql gql ' +
    'diff patch tex lean')
    .split(' ')
    .map((e) => `.${e}`),
);
export const TEXT_NAMES = new Set(['dockerfile', 'makefile', 'license', '.gitignore', '.gitattributes', '.editorconfig']);
export const MAX_TEXT_BYTES = 512 * 1024;
// names that hold keys and sign-ins: secrets.json, client_secret.json, credentials.yaml, .git-credentials, Codex's
// auth.json, Gemini's oauth_creds.json, token.json, service-account.json, id_rsa…
const SECRET_NAME = /(?:^|[^a-z])(?:secrets?|credentials?|client[-_.]?secret|service[-_.]?account|private[-_.]?key|api[-_.]?keys?|passwords?)(?:[^a-z]|$)|^(?:\.env(?:\..*)?|\.netrc|\.npmrc|\.pypirc|\.htpasswd|auth\.json|oauth_creds\.json|tokens?\.(?:json|ya?ml|txt)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?)$/i;
// folders that hold keys (ssh, gpg, cloud sign-ins, the GitHub CLI's hosts.yml)
const SECRET_DIRS = ['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.git', 'browser-profiles', '_test-browsers'];
const textKind = (p) => TEXT_EXTS.has(path.extname(p).toLowerCase()) || TEXT_NAMES.has(path.basename(p).toLowerCase());
const secretPlace = (p) => {
  const segs = String(p).split(/[\\/]+/).map((s) => s.toLowerCase());
  const name = segs[segs.length - 1] || '';
  if (SECRET_NAME.test(name)) return true;
  if (segs.slice(0, -1).some((s) => SECRET_DIRS.includes(s) || SECRET_NAME.test(s))) return true;
  // the GitHub CLI's sign-ins: …/.config/gh/hosts.yml
  return segs.slice(-3, -1).join('/') === '.config/gh';
};

// → { file, size, name } or { status, error }: the requested path (relative to base) as a text file one of the roots
// holds, after the same checks as a picture's place
export function resolveText(requested, { base, roots, guard = null }) {
  const want = String(requested || '');
  if (!want || want.includes('\0') || want.length > 2048) return { status: 400, error: 'bad path' };
  if (!base) return { status: 404, error: 'the session has no work folder' };
  const abs = path.resolve(base, want);
  if (!textKind(abs)) return { status: 415, error: 'not a text file' };
  const hit = locate(abs, { roots, guard, text: true });
  if (hit.status) return hit;
  if (!textKind(hit.file)) return { status: 415, error: 'not a text file' };
  return { ...hit, name: path.basename(hit.file) };
}

// UTF-8 bytes cut at max: the cut moved back to the start of a character, so the last one is not split
function cutUtf8(buf, max) {
  if (buf.length <= max) return buf;
  let end = max;
  while (end > 0 && end > max - 4 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end);
}

// the text of a file found by resolveText → { text, cut (bytes left out), lossy (bytes that were not UTF-8, shown as
// U+FFFD) } or { status, error }. Only the first max bytes are read (a large log is not read whole)
export function readText(hit, { max = MAX_TEXT_BYTES } = {}) {
  let buf;
  try {
    const fd = openChecked(hit);
    try {
      const want = Math.min(hit.size, max + 4); // (a few bytes more: a character cut at max is found below)
      buf = Buffer.alloc(want);
      let got = 0;
      while (got < want) {
        const n = fs.readSync(fd, buf, got, want - got, got);
        if (!n) break;
        got += n;
      }
      buf = buf.subarray(0, got);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { status: 404, error: 'no such file' };
  }
  // UTF-16 with its byte order mark (PowerShell 5 writes it): read as such
  const le = buf[0] === 0xff && buf[1] === 0xfe;
  const be = buf[0] === 0xfe && buf[1] === 0xff;
  let text;
  let lossy = false;
  let kept;
  if (le || be) {
    kept = buf.subarray(0, Math.min(buf.length, max) - (Math.min(buf.length, max) % 2));
    text = new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(kept.subarray(2));
  } else {
    if (buf.includes(0)) return { status: 415, error: 'a binary file' };
    kept = cutUtf8(buf, max);
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(kept);
    } catch {
      text = new TextDecoder('utf-8').decode(kept);
      const bad = (text.match(/�/g) || []).length;
      // mostly not UTF-8 (a file in another encoding, or binary without a NUL): not shown
      if (bad > Math.max(8, text.length / 20)) return { status: 415, error: 'not UTF-8 text' };
      lossy = true;
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  }
  if (text.includes('\0')) return { status: 415, error: 'a binary file' };
  return { text, cut: Math.max(0, hit.size - kept.length), lossy };
}
