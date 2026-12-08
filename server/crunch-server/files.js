// The files a CrunchServer partner sent (relay.js addFile: a partner/ folder in the session's scratch folder), for the
// LOG's buttons: GET /api/sessions/:id/partner-file?path=<the event's path>[&save=1] (server/routes/sessions.js).
//   open    a text file as plain text, a PDF as a PDF, a picture as a picture, a video as a video. Nothing else opens: a
//           page or a script from a partner never runs on this page's origin (text/plain, nosniff, CSP sandbox)
//   save=1  any of them as a download
// The real path (links and junctions followed) must be a file in a folder named partner, right in the session's own
// real scratch folder or one folder below it (a RAID worker's or a Swarm agent's scratch folder), and never a key
// file's place (server/keyfiles.js).
import fs from 'node:fs';
import path from 'node:path';
import { keyShapeIn } from '../keyfiles.js';
import { VIDEO_TYPES as VIDEO } from '../media.js';

export const PARTNER_FOLDER = 'partner';
const MAX_BYTES = 25 * 1024 * 1024; // relay.js LIMITS.fileBytes is 20 MB
const IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
// (VIDEO: mp4, webm, mov, as the LOG plays them: server/media.js)
const TEXT = /\.(txt|text|md|markdown|json|jsonl|ndjson|csv|tsv|log|ya?ml|toml|ini|cfg|conf|xml|html?|svg|css|scss|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|ps1|bat|cmd|sql|diff|patch|tex|rst|srt|vtt)$/i;
const WIN = process.platform === 'win32';

// how the LOG shows a file of this name: 'image' or 'video' (its thumbnail, the viewer), 'text' or 'pdf' (an open
// button), '' (save only)
export const openKindOf = (name) => {
  const ext = path.extname(String(name || '')).toLowerCase();
  return IMAGE[ext] ? 'image' : VIDEO[ext] ? 'video' : TEXT.test(ext) ? 'text' : ext === '.pdf' ? 'pdf' : '';
};

// a partner's file into dir (a partner/ folder): a plain name (letters, digits, ".", "_", "-"; never a path), "-2",
// "-3" … when the name is taken. data: a Buffer. → { file, name, size (words: "12 KB"), kind }
const MIME_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' };
export function saveFile(dir, { name, mime, data }) {
  let base = path.basename(String(name || '').replace(/\\/g, '/')).normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 100);
  if (!base || /^[._]+$/.test(base)) base = `file${MIME_EXT[String(mime || '').toLowerCase()] || '.bin'}`;
  if (base.startsWith('.')) base = `_${base}`;
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let file = path.join(dir, base);
  for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${stem}-${n}${ext}`);
  fs.writeFileSync(file, data);
  const size = data.length >= 1024 * 1024 ? `${(data.length / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(data.length / 1024))} KB`;
  return { file, name: path.basename(file), size, kind: openKindOf(file) };
}

const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

// → { file, name, size, kind } or { status, error }. scratch: the session's scratch folder; dataDirs: tools.js OFF_LIMITS
export function partnerFileOf(requested, { scratch, dataDirs = [] }) {
  const want = String(requested || '');
  if (!want || want.includes('\0') || want.length > 2048 || !path.isAbsolute(want)) return { status: 400, error: 'bad path' };
  const root = scratch && real(scratch);
  const file = real(want);
  if (!root || !file) return { status: 404, error: 'no such file' };
  const rel = path.relative(root, file);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return { status: 403, error: 'not a partner file' };
  const parts = rel.split(path.sep);
  const folder = parts.length === 2 ? parts[0] : parts.length === 3 ? parts[1] : '';
  if ((WIN ? folder.toLowerCase() : folder) !== PARTNER_FOLDER) return { status: 403, error: 'not a partner file' };
  if (keyShapeIn(dataDirs.map((d) => d && real(d)).filter(Boolean), file)) return { status: 403, error: 'a key file' };
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return { status: 404, error: 'no such file' };
  }
  if (!st.isFile()) return { status: 404, error: 'no such file' };
  if (st.size > MAX_BYTES) return { status: 413, error: 'file too large' };
  const name = path.basename(file);
  return { file, name, size: st.size, kind: openKindOf(name) };
}

// the answer: open (inline, only the kinds above) or save (a download of any file)
export function sendPartnerFile(req, res, hit, save) {
  const open = !save && !!hit.kind;
  const ext = path.extname(hit.name).toLowerCase();
  const type = !open ? 'application/octet-stream' : hit.kind === 'text' ? 'text/plain; charset=utf-8' : hit.kind === 'pdf' ? 'application/pdf' : IMAGE[ext] || VIDEO[ext];
  // (the names relay.js makes are letters, digits, ".", "_" and "-": the plain name is for older browsers)
  const plain = hit.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': hit.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    // (a PDF viewer does not open under a sandbox; it runs apart from the page anyway)
    ...(open && hit.kind === 'pdf' ? {} : { 'Content-Security-Policy': "default-src 'none'; sandbox" }),
    'Content-Disposition': `${open ? 'inline' : 'attachment'}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(hit.name)}`,
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(hit.file)
    .on('error', () => res.destroy())
    .pipe(res);
}
