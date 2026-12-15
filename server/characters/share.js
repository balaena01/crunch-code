// One file to pass a character around: <id>.crunch-character.json
//   { format: 'crunch-character', version: 1, app, exportedAt, full, sheet, files: { '<path>': '<base64>' } }
// light: the settings (sheet) + the app's files (assets/): enough to use it as a mascot or a hero
// full:  also the reference images (ref/) and the latest picture of each asset with its self-check
//        (raw/), so whoever gets it can redraw a picture and import again
// Reading one never trusts it: only known paths, every PNG must decode, the settings go through the
// same cleaning as the studio's form, and the app manifest is rebuilt from checked numbers.
import fs from 'node:fs';
import path from 'node:path';
import { ASSETS, CUTINS, FACES, latestRaw } from './pipeline.js';
import { HOST_ASSETS } from './sheets.js';
import { decodePNG } from './png.js';
import { httpError } from '../sessions.js';

export const FORMAT = 'crunch-character';
export const VERSION = 1;
export const MAX_SHARE_BYTES = 80 * 1024 * 1024; // the request body of an import
const MAX_FILE = 12 * 1024 * 1024;
const MAX_TEXT = 64 * 1024;
const MAX_FILES = 80;
const ASSET_FILE = /^assets\/(character\.json|[a-z0-9-]{1,40}\.png)$/;
const REF_FILE = /^ref\/[a-z0-9-]{1,40}\.png$/;
// (bg.txt: whether the background came out, pipeline.js noteBackdrop)
const RAW_FILE = /^raw\/((?:cutin|arena|host)-[a-z]{1,12}|portrait)(?:-v\d{1,3})?\.(png|check\.txt|boxes\.txt|count\.txt|bg\.txt)$/;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

const fileSize = (f) => (fs.existsSync(f) ? fs.statSync(f).size : 0);
const b64Size = (n) => Math.ceil(n / 3) * 4;

// what goes into a file: [relative path in the file, absolute path on disk]
function entries(w, sheet, full) {
  const out = [];
  if (fs.existsSync(w.outDir)) for (const f of fs.readdirSync(w.outDir).sort()) if (ASSET_FILE.test(`assets/${f}`)) out.push([`assets/${f}`, path.join(w.outDir, f)]);
  if (!full) return out;
  for (const r of sheet.refs || []) if (REF_FILE.test(r) && fs.existsSync(path.join(w.dir, r))) out.push([r, path.join(w.dir, r)]);
  for (const a of [...ASSETS, ...HOST_ASSETS]) {
    const f = latestRaw(w.dir, a);
    if (!f || !RAW_FILE.test(`raw/${path.basename(f)}`)) continue;
    out.push([`raw/${path.basename(f)}`, f]);
    for (const ext of ['.check.txt', '.boxes.txt', '.count.txt', '.bg.txt']) {
      const x = f.replace(/\.png$/, ext);
      if (fs.existsSync(x)) out.push([`raw/${path.basename(x)}`, x]);
    }
  }
  return out;
}

// about how big each kind of file comes out (bytes)
export function shareSizes(w, sheet) {
  const size = (full) => 2048 + entries(w, sheet, full).reduce((n, [, f]) => n + b64Size(fileSize(f)) + 64, 0);
  return { light: size(false), full: size(true) };
}

export function exportShare(w, sheet, { full = false } = {}) {
  const files = {};
  for (const [rel, abs] of entries(w, sheet, full)) files[rel] = fs.readFileSync(abs).toString('base64');
  const { sessionId, backend, ...rest } = sheet; // where it was made stays here
  return { format: FORMAT, version: VERSION, app: 'Crunch Code', exportedAt: new Date().toISOString(), full: !!full, sheet: rest, files };
}

// a share file → { sheet (still to be cleaned by the studio), files: Map(path → Buffer), manifest }
export function readShare(obj) {
  if (!obj || typeof obj !== 'object' || obj.format !== FORMAT) throw httpError(400, 'err.character.shareFormat');
  if (!(Number(obj.version) >= 1 && Number(obj.version) <= VERSION)) throw httpError(400, 'err.character.shareVersion', { version: String(obj.version) });
  if (!obj.sheet || typeof obj.sheet !== 'object' || !obj.files || typeof obj.files !== 'object') throw httpError(400, 'err.character.shareFormat');
  const list = Object.entries(obj.files);
  if (list.length > MAX_FILES) throw httpError(400, 'err.character.shareFiles');
  const files = new Map();
  let host = null;
  for (const [rel, data] of list) {
    if (!(ASSET_FILE.test(rel) || REF_FILE.test(rel) || RAW_FILE.test(rel))) throw httpError(400, 'err.character.sharePath', { path: String(rel).slice(0, 80) });
    const m = RAW_FILE.exec(rel);
    if (m && !ASSETS.includes(m[1]) && !HOST_ASSETS.includes(m[1])) throw httpError(400, 'err.character.sharePath', { path: rel });
    if (typeof data !== 'string' || !B64.test(data)) throw httpError(400, 'err.character.shareBad', { path: rel });
    const buf = Buffer.from(data, 'base64');
    if (buf.length > (rel.endsWith('.png') ? MAX_FILE : MAX_TEXT)) throw httpError(413, 'err.character.shareBig', { path: rel });
    if (rel.endsWith('.png')) {
      let img = null;
      try {
        img = decodePNG(buf);
      } catch {
        img = null;
      }
      if (!img || (rel === 'assets/ultimate.png' && (img.width !== 1536 || img.height !== 1024))) throw httpError(400, 'err.character.shareBad', { path: rel });
      if (rel === 'assets/ultimate.png') host = img;
    }
    files.set(rel, buf);
  }
  let manifest = null;
  if (files.has('assets/character.json')) {
    try {
      manifest = JSON.parse(files.get('assets/character.json').toString('utf8'));
    } catch {
      throw httpError(400, 'err.character.shareBad', { path: 'assets/character.json' });
    }
    files.delete('assets/character.json'); // written again from checked values
  }
  return { sheet: obj.sheet, files, manifest, host };
}

const num = (v, lo, hi) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Math.round(Number(v)) : null);
const word = (v) => String(v || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 16);

// the app manifest, rebuilt: only files that came with it, only sane numbers
export function cleanManifest(m, { id, name, romaji, has }) {
  const out = { id, name, romaji: romaji || '', cutins: {}, arena: null };
  if (!m || typeof m !== 'object') return out;
  for (const k of Object.keys(CUTINS)) {
    const f = m.cutins && m.cutins[k];
    if (typeof f === 'string' && has(f)) out.cutins[k] = f;
  }
  const a = m.arena;
  if (a && typeof a.file === 'string' && has(a.file) && Array.isArray(a.rows)) {
    const cell = num(a.cell, 8, 512);
    const feet = num(a.feet, 0, 512);
    if (cell && feet != null) {
      out.arena = {
        file: a.file,
        cell,
        cols: num(a.cols, 1, 32) || 6,
        feet,
        figure: num(a.figure, 1, 512) || Math.round(cell * 0.82),
        facing: a.facing === 'left' ? 'left' : 'right',
        rows: a.rows.slice(0, 16).map((r) => ({ name: word(r && r.name), frames: num(r && r.frames, 0, 32) || 0, fps: num(r && r.fps, 1, 60) || 8, loop: !!(r && r.loop), hold: !!(r && r.hold) })),
      };
    }
  }
  const p = m.portrait;
  if (p && typeof p.file === 'string' && has(p.file)) {
    const cell = num(p.cell, 8, 256);
    if (cell) out.portrait = { file: p.file, cell, faces: (Array.isArray(p.faces) ? p.faces : FACES.map(([k]) => k)).slice(0, 16).map(word) };
  }
  return out;
}

// the optional per-picture wording a sheet can carry (poses for cut-ins, faces for the portrait)
export function cleanWording(v, keys) {
  if (!v || typeof v !== 'object') return undefined;
  const out = {};
  for (const k of keys) if (typeof v[k] === 'string' && v[k].trim()) out[k] = v[k].slice(0, 400);
  return Object.keys(out).length ? out : undefined;
}
