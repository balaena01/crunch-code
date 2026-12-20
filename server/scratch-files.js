// The files in a scratch folder, for the screen (the WORKER LOG of a RAID worker): a list, and one text file to read.
// Pictures and videos go through media.js (resolveMedia / sendMedia). Links are never followed out of the folder: the
// list skips them, and a file is read only when its real place is inside the folder. Text is shown with keys, tokens
// and e-mail addresses taken out (skills/digest.js redactText), like everything else the screen shows.
import fs from 'node:fs';
import path from 'node:path';
import { IMAGE_TYPES, VIDEO_TYPES } from './media.js';
import { redactText } from './skills/digest.js';
import { isPrivateFileName } from './keyfiles.js';

export const TEXT_MAX = 256 * 1024; // the part of a text file the screen gets
const LIST_MAX = 200; // files in the list (the newest)
const WALK_MAX = 5000; // entries looked at in all (a folder with node_modules in it)
const DEPTH = 4;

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

// → { files: [{ path (relative, with /), size, mtime, image, video }], more (files left out) }; newest first
export function listFiles(dir) {
  const out = [];
  let seen = 0;
  const walk = (d, rel, depth) => {
    let entries;
    try {
      if (!fs.lstatSync(d).isDirectory()) return;
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > WALK_MAX) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const abs = path.join(d, e.name);
      if (e.isSymbolicLink() || isPrivateFileName(e.name)) continue;
      if (e.isDirectory()) {
        if (depth < DEPTH) walk(abs, r, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      let st;
      try {
        st = fs.lstatSync(abs);
        if (!st.isFile() || st.nlink !== 1) continue;
      } catch {
        continue;
      }
      const ext = path.extname(e.name).toLowerCase();
      out.push({ path: r, size: st.size, mtime: Math.round(st.mtimeMs), image: !!IMAGE_TYPES[ext], video: !!VIDEO_TYPES[ext] });
    }
  };
  walk(dir, '', 0);
  out.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path));
  return { files: out.slice(0, LIST_MAX), more: Math.max(0, out.length - LIST_MAX) };
}

// one file as text → { path, size, text, cut } or { path, size, binary: true } or { status, error }
export function readTextFile(dir, requested) {
  const want = String(requested || '');
  if (!want || want.includes('\0') || want.length > 1024) return { status: 400, error: 'bad path' };
  const root = real(dir);
  if (!root) return { status: 404, error: 'no such folder' };
  const denied = { status: 403, error: 'file not allowed' };
  const parts = want.split(/[\\/]/);
  if (path.isAbsolute(want) || parts.some(isPrivateFileName)) return denied;
  let file = dir;
  let fd;
  try {
    if (!fs.lstatSync(dir).isDirectory()) return denied;
    for (const part of parts) {
      file = path.join(file, part);
      if (fs.lstatSync(file).isSymbolicLink()) return denied;
    }
    const target = real(file);
    if (!target || !inside(target, root) || path.relative(root, target).split(path.sep).some(isPrivateFileName)) return denied;
    const before = fs.lstatSync(file, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n) return denied;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(fd, { bigint: true });
    if (opened.dev !== before.dev || opened.ino !== before.ino || real(file) !== target) return denied;
    const size = Number(opened.size);
    const buf = Buffer.alloc(Math.min(size, TEXT_MAX));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    if (buf.subarray(0, n).includes(0)) return { path: want, size, binary: true };
    return { path: want, size, text: redactText(buf.toString('utf8', 0, n)), cut: size > TEXT_MAX };
  } catch {
    return { status: 404, error: 'no such file' };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
