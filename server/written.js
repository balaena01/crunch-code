// Who wrote a file, besides a session's command, kept for 10 minutes (longer while a command window that started
// before the write is still open: keepWritesFrom). The outcome guard (server/outcome.js) leaves such a change out of a
// command's window: it is that writer's, not the command's.
//   - the app itself: every write this server process makes through node:fs (recordAppWrites patches the module once,
//     at the server's start: writeFile, rename, rm, mkdir …, sync, callback and promise forms, write streams). A
//     command runs in a process of its own, so its writes are never among them
//   - an edit tool of any session (sessions.js onEvent: Write, Edit, write_file …): noteWrite(path, { by: 'edit' })
// Also kept here: when each session's turn ran (noteTurn: a change in a session's own scratch folder, or in
// GameMaster's folder while GameMaster works, is that session's), and how the app puts back a file it keeps in memory
// (onRestore: config.json from the settings, a session's file from the session list).
// Its own module, with no imports of the app, so any module can use it without a circle of imports.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';

const RECENT_MS = 10 * 60000;
const keyOf = (p) => (process.platform === 'win32' ? path.resolve(String(p)).toLowerCase() : path.resolve(String(p)));
const byKey = new Map(); // key → [{ at, by, scope }] (the last few)
const prefixes = []; // { key (a folder + separator), at, by, scope }: a folder removed or renamed whole
let lastPrune = 0;
// the start of the oldest command window still open (server/outcome.js keepWritesFrom): the writes since then stay
// while it is open, however long it runs (a window of an hour must still know the app's write of its first minute)
let keepFrom = Infinity;
export function keepWritesFrom(at) {
  keepFrom = Number.isFinite(at) ? at : Infinity;
}
export const writesKeptFrom = () => keepFrom;
function prune(now) {
  if (now - lastPrune < 30000) return;
  lastPrune = now;
  const cut = Math.min(now - RECENT_MS, keepFrom - 5000);
  for (const [k, list] of byKey) {
    const kept = list.filter((w) => w.at >= cut);
    if (kept.length) byKey.set(k, kept);
    else byKey.delete(k);
  }
  while (prefixes.length && prefixes[0].at < cut) prefixes.shift();
}

export function noteWrite(abs, { scope = '', by = 'app', at = Date.now() } = {}) {
  if (!abs) return;
  prune(at);
  const k = keyOf(abs);
  const cut = Math.min(at - RECENT_MS, keepFrom - 5000);
  const list = (byKey.get(k) || []).filter((w) => w.at >= cut);
  list.push({ at, by, scope });
  if (list.length > 64) list.shift();
  byKey.set(k, list);
}
// a folder written whole (removed, renamed, copied): every file below it counts as written
export function noteFolder(abs, { scope = '', by = 'app', at = Date.now() } = {}) {
  if (!abs) return;
  noteWrite(abs, { scope, by, at });
  prefixes.push({ key: keyOf(abs) + path.sep, at, by, scope });
}

// the write of that file between from and to (ms), or null. by: only that writer ('app' / 'edit')
export function writtenBy(abs, from, to, { by = null } = {}) {
  const k = keyOf(abs);
  const ok = (w) => w.at >= from && w.at <= to && (!by || w.by === by);
  const hit = (byKey.get(k) || []).find(ok);
  if (hit) return hit;
  return prefixes.find((p) => ok(p) && k.startsWith(p.key)) || null;
}

// ── every write of this process (the app's own) ───────────────────────────
let recording = false;
const pathOf = (p) => (typeof p === 'string' ? p : p instanceof URL ? fileURLToPath(p) : Buffer.isBuffer(p) ? p.toString() : null);
const WRITE_FLAGS = /[wa+]/;
// name → [argument indexes that are written paths, whole folder?]
const SYNC = { writeFileSync: [[0]], appendFileSync: [[0]], renameSync: [[0, 1], true], copyFileSync: [[1]], cpSync: [[1], true], unlinkSync: [[0]], rmSync: [[0], true], rmdirSync: [[0], true], mkdirSync: [[0]], truncateSync: [[0]], utimesSync: [[0]], symlinkSync: [[1]], linkSync: [[1]], createWriteStream: [[0]] };
const ASYNC = { writeFile: [[0]], appendFile: [[0]], rename: [[0, 1], true], copyFile: [[1]], cp: [[1], true], unlink: [[0]], rm: [[0], true], rmdir: [[0], true], mkdir: [[0]], truncate: [[0]], utimes: [[0]], symlink: [[1]], link: [[1]] };
// a path that is a folder now (before the call: a rename's or a copy's source, what rm removes)
const isFolder = (p) => {
  try {
    return !!p && fs.lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};
function wrap(obj, name, [idx, folder = false]) {
  const orig = obj && obj[name];
  if (typeof orig !== 'function' || orig.__crunchWrapped) return;
  const w = function (...a) {
    // a whole folder only when it is one (rename, cp, rm of a file: that file; rmdir: always a folder). The app writes
    // most files through a temporary file and a rename: those stay out of the folder list
    const whole = folder && (/^rmdir/.test(name) || isFolder(pathOf(a[0])));
    for (const i of idx) {
      const p = pathOf(a[i]);
      if (p) (whole ? noteFolder : noteWrite)(path.resolve(p), { by: 'app' });
    }
    return orig.apply(this, a);
  };
  Object.defineProperty(w, '__crunchWrapped', { value: true });
  for (const k of Object.getOwnPropertySymbols(orig)) w[k] = orig[k]; // (util.promisify.custom)
  obj[name] = w;
}
// once, at the server's start (server/index.js) and in the tests that need it
export function recordAppWrites() {
  if (recording) return;
  recording = true;
  for (const [name, spec] of Object.entries(SYNC)) wrap(fs, name, spec);
  for (const [name, spec] of Object.entries(ASYNC)) {
    wrap(fs, name, spec);
    wrap(fs.promises, name, spec);
  }
  // a file opened for writing
  for (const [obj, name] of [[fs, 'openSync'], [fs, 'open'], [fs.promises, 'open']]) {
    const orig = obj[name];
    if (typeof orig !== 'function' || orig.__crunchWrapped) continue;
    const w = function (...a) {
      const p = pathOf(a[0]);
      if (p && typeof a[1] === 'string' && WRITE_FLAGS.test(a[1])) noteWrite(path.resolve(p), { by: 'app' });
      return orig.apply(this, a);
    };
    Object.defineProperty(w, '__crunchWrapped', { value: true });
    obj[name] = w;
  }
  syncBuiltinESMExports(); // the named imports (import { writeFileSync } from 'node:fs') follow
}
export const recordingAppWrites = () => recording;

// ── when each session's turn ran ─────────────────────────────────────────
const turns = new Map(); // scope → { kind, spans: [{ from, to|null }] }
export function noteTurn(scope, running, { kind = '', at = Date.now() } = {}) {
  if (!scope) return;
  const t = turns.get(scope) || { kind, spans: [] };
  if (kind) t.kind = kind;
  if (running) t.spans.push({ from: at, to: null });
  else {
    const open = t.spans.find((s) => s.to == null);
    if (open) open.to = at;
  }
  t.spans = t.spans.filter((s) => s.to == null || at - s.to <= RECENT_MS).slice(-20);
  turns.set(scope, t);
}
// did that session (or any session of that kind: 'gm') have a turn running between from and to?
export function ranBetween({ scope = null, kind = null }, from, to) {
  for (const [s, t] of turns) {
    if (scope && s !== scope) continue;
    if (kind && t.kind !== kind) continue;
    if (t.spans.some((x) => x.from <= to && (x.to == null || x.to >= from))) return true;
  }
  return false;
}

// ── putting back what the app keeps in memory ─────────────────────────────
const restorers = []; // { key, prefix, fn(abs) → true when written again }
export function onRestore(abs, fn, { prefix = false } = {}) {
  restorers.push({ key: keyOf(abs) + (prefix ? path.sep : ''), prefix, fn });
}
export function restorerFor(abs) {
  const k = keyOf(abs);
  const r = restorers.find((x) => (x.prefix ? k.startsWith(x.key) : k === x.key));
  return r ? r.fn : null;
}
