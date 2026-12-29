// The outcome guard (docs/internal/outcome-guard.md): which files a command really changed, found by looking at the
// folder before and after it runs (not by reading the command's text).
//   - a folder in a git repository (the usual case): `git status` of the whole repository and a hash of each file it
//     lists, before and after. A file listed before keeps a copy of its bytes (DATA_DIR/outcome/<id>/blobs, up to 5 MB),
//     so it can be shown as a diff and put back. A file not listed is the same as HEAD, which git keeps already
//   - a folder outside git: Crunch Code's own git folder (DATA_DIR/outcome/<id>/git, bare, as the SAVE POINT does:
//     nothing is created in the folder), with an index of its own kept between snapshots, so a snapshot hashes only
//     the files whose size or time changed. Names such as node_modules are never recorded (savepoint.js NAME_DIRS)
//   - never: a drive's top, the home folder, the app's data folder, a folder over 20 000 files or 500 MB (kind 'off')
// A window is one command: its snapshot before, its snapshot after, and the files that differ. A file another tool
// wrote inside the window (an edit tool of any session, the app itself: noteWrite) is that tool's, not the command's.
// Windows of other sessions on the same repository that overlap are named (who): the change may be theirs.
// git runs through execFile, never a shell (orchestrator/worktree.js git).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { DATA_DIR } from './settings.js';
import { git } from './orchestrator/worktree.js';
import { safeEnv, keyShapeOf } from './tools.js';
import { NAME_DIRS, NAME_FILES, folderKey, folderRefusal } from './swarm/savepoint.js';
import { lineDiff } from './prohibitions.js';
import { noteWrite, writtenBy, ranBetween, restorerFor, keepWritesFrom } from './written.js';
import { isCrunchShAvailable, getSharedShClient } from './sh/client.js';

function useRustFs() {
  if (String(process.env.CRUNCH_FS || '').trim().toLowerCase() === 'off') return false;
  if (String(process.env.CRUNCH_SH || '').trim().toLowerCase() === 'off') return false;
  return isCrunchShAvailable();
}

export const OUTCOME_DIR = path.join(DATA_DIR, 'outcome');
export const OUTCOME_LIMITS = { bigBytes: 5 * 1024 * 1024, dirty: 5000, treeFiles: 20000, treeBytes: 500 * 1024 * 1024, diffBytes: 256 * 1024, diffLines: 400, diffFiles: 20, files: 200, days: 7 };
const CHUNK = 150; // paths per git call (the Windows command line)
const RECENT_MS = 10 * 60000;

const slash = (p) => String(p).replace(/\\/g, '/');
const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
const chunks = (list, n = CHUNK) => {
  const out = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
};
const z = (s) => String(s || '').split('\0').filter(Boolean);
const ms = (t0) => Math.round(performance.now() - t0);

// git with bytes out (a blob as it is): → Buffer | null
function gitBuf(args, { cwd, env = null }) {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'core.quotepath=off', '-c', 'core.longpaths=true', ...args], { cwd, windowsHide: true, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, env: { ...safeEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...(env || {}) } }, (err, stdout) => resolve(err ? null : stdout));
  });
}

// ── places: one per repository or folder ─────────────────────────────────
const places = new Map(); // workspace key → { place, at }
const PLACE_TTL = 60000; // a folder may become a repository (git init): looked at again after a minute

function storeDirs(top) {
  const id = sha1(folderKey(top)).slice(0, 12);
  const dir = path.join(OUTCOME_DIR, id);
  return { id, dir, blobs: path.join(dir, 'blobs') };
}

// blobs not used for OUTCOME_LIMITS.days are removed, once per place in a process.
// Callers (server/checkpoints.js) can register a keeper that returns blob hashes still needed.
const blobKeepers = new Set();
export function registerBlobKeeper(fn) {
  if (typeof fn === 'function') blobKeepers.add(fn);
  return () => blobKeepers.delete(fn);
}
export function pruneBlobs(dir, now = Date.now()) {
  const limit = now - OUTCOME_LIMITS.days * 86400000;
  const keep = new Set();
  for (const fn of blobKeepers) {
    try {
      const got = fn(dir);
      if (got) for (const h of got) keep.add(String(h));
    } catch {
      /* keeper errors must not stop pruning */
    }
  }
  let n = 0;
  let subs = [];
  try {
    subs = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  for (const s of subs) {
    const sub = path.join(dir, s);
    let names = [];
    try {
      names = fs.readdirSync(sub);
    } catch {
      continue;
    }
    for (const f of names) {
      if (keep.has(f)) continue;
      const p = path.join(sub, f);
      try {
        if (fs.statSync(p).mtimeMs < limit) {
          fs.rmSync(p, { force: true });
          n++;
        }
      } catch {
        /* in use or gone */
      }
    }
  }
  return n;
}

// a folder outside git: its own bare git folder and index (created once). refuse: false for the folders of the data
// folder the guard keeps copies of (skills, gamemaster)
async function treePlace(top, { refuse = true } = {}) {
  const why = refuse ? folderRefusal(top) : null;
  if (why) return { kind: 'off', why, top };
  const s = storeDirs(top);
  const G = path.join(s.dir, 'git');
  const index = path.join(s.dir, 'index');
  const pl = { kind: 'tree', top, key: folderKey(top), ...s, gitDir: G, index };
  if (!fs.existsSync(path.join(G, 'HEAD'))) {
    fs.mkdirSync(path.join(s.dir, 'no-hooks'), { recursive: true });
    const i = await git(['init', '-q', '--bare', G], { cwd: s.dir });
    if (i.code) return { kind: 'off', why: 'git', top };
    for (const [k, v] of [['core.autocrlf', 'false'], ['core.safecrlf', 'false'], ['core.longpaths', 'true'], ['core.quotepath', 'off'], ['gc.auto', '0'], ['core.hooksPath', path.join(s.dir, 'no-hooks')]]) await tg(pl, ['config', k, v], { work: false });
  }
  // what is never recorded, and the size of what is (the limits)
  fs.mkdirSync(path.join(G, 'info'), { recursive: true });
  fs.writeFileSync(path.join(G, 'info', 'exclude'), `${['# Crunch Code outcome guard: never recorded', ...NAME_DIRS.map((n) => `${n}/`), ...NAME_FILES].join('\n')}\n`);
  const scanIdx = path.join(s.dir, 'scan-index');
  fs.rmSync(scanIdx, { force: true });
  const r = await tg(pl, ['ls-files', '--others', '--exclude-standard', '-z'], { index: scanIdx });
  fs.rmSync(scanIdx, { force: true });
  if (r.code) return { kind: 'off', why: 'git', top };
  const files = z(r.stdout).filter((e) => !e.endsWith('/'));
  if (files.length > OUTCOME_LIMITS.treeFiles) return { kind: 'off', why: 'big', top, files: files.length };
  let bytes = 0;
  const big = [];
  for (const part of chunks(files, 64)) {
    const sizes = await Promise.all(part.map((f) => fs.promises.lstat(path.join(top, f)).then((x) => x.size, () => 0)));
    part.forEach((f, i) => {
      if (sizes[i] > OUTCOME_LIMITS.bigBytes) big.push(f);
      else bytes += sizes[i];
    });
  }
  if (bytes > OUTCOME_LIMITS.treeBytes) return { kind: 'off', why: 'big', top, bytes };
  // files over 5 MB are not recorded either
  if (big.length) fs.appendFileSync(path.join(G, 'info', 'exclude'), `${big.map((b) => `/${slash(b).replace(/[\\*?[\]]/g, (c) => `\\${c}`)}`).join('\n')}\n`);
  pl.files = files.length;
  return pl;
}

// git on a folder's own git folder; work: false (no work tree), index: another index file
function tg(pl, args, { work = true, index = null } = {}) {
  return git(['--literal-pathspecs', '--git-dir', pl.gitDir, ...(work ? ['--work-tree', pl.top] : []), ...args], { cwd: work ? pl.top : pl.dir, lock: pl.gitDir, env: { GIT_INDEX_FILE: index || pl.index } });
}

// the place of a work folder → { kind: 'git' | 'tree' | 'off', top, … }
export async function placeOf(workspace, now = Date.now()) {
  if (!workspace) return { kind: 'off', why: 'none' };
  const wk = folderKey(workspace);
  const hit = places.get(wk);
  if (hit && now - hit.at < PLACE_TTL) return hit.place;
  let place;
  const r = await git(['rev-parse', '--show-toplevel'], { cwd: workspace });
  if (!r.code && r.stdout.trim()) {
    const top = path.resolve(r.stdout.trim());
    const prev = [...places.values()].map((p) => p.place).find((p) => p.kind === 'git' && p.key === folderKey(top));
    place = prev || { kind: 'git', top, key: folderKey(top), ...storeDirs(top), cache: new Map() };
  } else {
    const prev = hit && hit.place.kind === 'tree' ? hit.place : null;
    place = prev || (await treePlace(path.resolve(workspace)));
  }
  if (place.blobs && !place.pruned) {
    place.pruned = true;
    pruneBlobs(place.blobs, now);
  }
  places.set(wk, { place, at: now });
  return place;
}

// ── a file's content as a hash ───────────────────────────────────────────
// → { absent } | { dir } | { hash, size } | { big, size } (over bigBytes: its size and time stand for it) | { link }
async function fileState(pl, rel, { store = false } = {}) {
  const abs = path.join(pl.top, rel);
  let st;
  try {
    st = await fs.promises.lstat(abs, { bigint: true });
  } catch {
    return { absent: true };
  }
  if (st.isDirectory()) return { dir: true };
  if (st.isSymbolicLink()) {
    try {
      return { hash: sha1(`link:${fs.readlinkSync(abs)}`), size: 0, link: true };
    } catch {
      return { absent: true };
    }
  }
  const size = Number(st.size);
  const stamp = `${st.size}:${st.mtimeNs}:${st.ino}`;
  if (size > OUTCOME_LIMITS.bigBytes) return { big: stamp, size };
  const cached = pl.cache && pl.cache.get(rel);
  if (cached && cached.stamp === stamp && (!store || cached.stored)) return { hash: cached.hash, size };
  let buf;
  try {
    buf = await fs.promises.readFile(abs);
  } catch {
    return { absent: true };
  }
  const hash = sha1(buf);
  let stored = !!(cached && cached.hash === hash && cached.stored);
  if (store && !stored) stored = putBlob(pl, hash, buf);
  if (pl.cache) pl.cache.set(rel, { stamp, hash, stored });
  return { hash, size };
}

function blobPath(pl, hash) {
  return path.join(pl.blobs, hash.slice(0, 2), hash);
}
export function hasBlob(pl, hash) {
  if (!pl || !pl.blobs || !hash) return false;
  try {
    return fs.existsSync(blobPath(pl, hash));
  } catch {
    return false;
  }
}
function putBlob(pl, hash, buf) {
  const p = blobPath(pl, hash);
  try {
    if (fs.existsSync(p)) {
      const now = new Date();
      fs.utimesSync(p, now, now); // used again: kept for another OUTCOME_LIMITS.days
      return true;
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, p);
    return true;
  } catch {
    return false;
  }
}
const sameState = (a, b) => {
  if (!a || !b) return false;
  if (a.absent || b.absent) return !!a.absent && !!b.absent;
  if (a.big || b.big) return a.big === b.big;
  return a.hash === b.hash;
};

// ── snapshots ────────────────────────────────────────────────────────────
// git: { kind, top, at, head, status: Map(rel → XY), files: Map(rel → state), partial }
// tree: { kind, top, at, tree }
// store: keep a copy of each listed file (before a command); off after it
export async function snapshot(pl, { store = false } = {}) {
  const t0 = performance.now();
  if (pl.kind === 'git') {
    const [h, s] = await Promise.all([git(['rev-parse', '-q', '--verify', 'HEAD'], { cwd: pl.top }), git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], { cwd: pl.top })]);
    if (s.code) return null;
    const status = new Map();
    for (const e of z(s.stdout)) if (e.length > 3) status.set(e.slice(3), e.slice(0, 2));
    const rels = [...status.keys()];
    const files = new Map();
    const partial = rels.length > OUTCOME_LIMITS.dirty;
    const capped = partial ? rels.slice(0, OUTCOME_LIMITS.dirty) : rels;
    let hashedViaRust = false;
    if (capped.length && useRustFs()) {
      try {
        const client = getSharedShClient();
        await client.ensureReady();
        if (client.hasFeature('crunch_fs')) {
          const cacheObj = {};
          if (pl.cache) {
            for (const rel of capped) {
              const c = pl.cache.get(rel);
              if (c) cacheObj[rel] = { stamp: c.stamp, hash: c.hash, stored: !!c.stored };
            }
          }
          const res = await client.fsHashFiles({
            top: pl.top,
            rels: capped,
            store,
            blobs_dir: pl.blobs || null,
            big_bytes: OUTCOME_LIMITS.bigBytes,
            cache: cacheObj,
          });
          if (res && Array.isArray(res.files) && res.files.length === capped.length) {
            for (const f of res.files) {
              if (f.absent) files.set(f.rel, { absent: true });
              else if (f.dir) files.set(f.rel, { dir: true });
              else if (f.link) files.set(f.rel, { hash: f.hash, size: 0, link: true });
              else if (f.big) files.set(f.rel, { big: f.big, size: f.size });
              else {
                files.set(f.rel, { hash: f.hash, size: f.size });
                if (pl.cache && f.stamp && f.hash) {
                  pl.cache.set(f.rel, { stamp: f.stamp, hash: f.hash, stored: !!f.stored });
                }
              }
            }
            hashedViaRust = true;
          }
        }
      } catch {
        hashedViaRust = false;
      }
    }
    if (!hashedViaRust) {
      for (const part of chunks(capped, 32)) {
        const states = await Promise.all(part.map((rel) => fileState(pl, rel, { store })));
        part.forEach((rel, i) => files.set(rel, states[i]));
      }
    }
    return { kind: 'git', top: pl.top, at: Date.now(), head: h.code ? null : h.stdout.trim() || null, status, files, partial, ms: ms(t0) };
  }
  if (pl.kind === 'tree') {
    const a = await tg(pl, ['add', '-A']);
    if (a.code) return null;
    const w = await tg(pl, ['write-tree']);
    if (w.code) return null;
    return { kind: 'tree', top: pl.top, at: Date.now(), tree: w.stdout.trim(), ms: ms(t0) };
  }
  return null;
}

// the paths of a commit among rels → Set
async function inCommit(pl, commit, rels) {
  const out = new Set();
  if (!commit || !rels.length) return out;
  for (const part of chunks(rels)) {
    const r = await git(['--literal-pathspecs', 'ls-tree', '-r', '-z', '--name-only', commit, '--', ...part], { cwd: pl.top });
    for (const p of z(r.stdout)) out.add(p);
  }
  return out;
}

// what changed between two snapshots of one place → [{ rel, abs, status: 'A' | 'M' | 'D', from, to }]
// from: { absent } | { hash } | { big } | { head } (the file as in that commit) | { tree }
export async function changesBetween(pl, b, a) {
  const out = new Map();
  const put = (rel, status, from, to) => out.set(rel, { rel: slash(rel), abs: path.join(pl.top, rel), status, from, to });
  if (!b || !a) return [];
  if (pl.kind === 'tree') {
    if (b.tree === a.tree) return [];
    const r = await tg(pl, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', b.tree, a.tree], { work: false });
    const parts = z(r.stdout);
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const st = parts[i][0] === 'A' ? 'A' : parts[i][0] === 'D' ? 'D' : 'M';
      put(parts[i + 1], st, st === 'A' ? { absent: true } : { tree: b.tree }, st === 'D' ? { absent: true } : { tree: a.tree });
    }
    return [...out.values()];
  }
  const cleanBefore = [];
  for (const rel of new Set([...b.status.keys(), ...a.status.keys()])) {
    const fb = b.files.get(rel);
    if (b.status.has(rel) && !fb) continue; // over the limit of listed files (partial): not compared
    if (fb && fb.dir) continue;
    if (!fb) {
      cleanBefore.push(rel);
      continue;
    }
    const fa = a.files.get(rel) || (await fileState(pl, rel));
    if (fa.dir || sameState(fb, fa)) continue;
    put(rel, fb.absent ? 'A' : fa.absent ? 'D' : 'M', fb, fa);
  }
  // listed only after: before, it was the same as HEAD (or not there). Still the same as that HEAD → not changed
  if (cleanBefore.length) {
    const tracked = await inCommit(pl, b.head, cleanBefore);
    const differ = new Set();
    const was = cleanBefore.filter((r) => tracked.has(r));
    for (const part of chunks(was)) {
      const r = await git(['--literal-pathspecs', 'diff', '--name-only', '-z', '--no-renames', b.head, '--', ...part], { cwd: pl.top });
      for (const p of z(r.stdout)) differ.add(p);
    }
    for (const rel of cleanBefore) {
      const fa = a.files.get(rel) || (await fileState(pl, rel));
      if (fa.dir) continue;
      if (!tracked.has(rel)) {
        if (!fa.absent) put(rel, 'A', { absent: true }, fa);
      } else if (fa.absent) put(rel, 'D', { head: b.head }, fa);
      else if (differ.has(rel)) put(rel, 'M', { head: b.head }, fa);
    }
  }
  // HEAD moved (checkout, reset, pull): a file listed neither time follows the new commit, so it changed when the two
  // commits differ on it (a commit of listed files leaves them as they were: compared above)
  if (b.head && a.head && b.head !== a.head) {
    const r = await git(['diff', '--name-only', '-z', '--no-renames', b.head, a.head], { cwd: pl.top });
    const moved = z(r.stdout).filter((rel) => !out.has(rel) && !b.status.has(rel) && !a.status.has(rel));
    const before = await inCommit(pl, b.head, moved);
    for (const rel of moved) {
      const fa = await fileState(pl, rel);
      if (fa.dir) continue;
      put(rel, fa.absent ? 'D' : before.has(rel) ? 'M' : 'A', before.has(rel) ? { head: b.head } : { absent: true }, fa);
    }
  }
  return [...out.values()];
}

// ── a change's content ───────────────────────────────────────────────────
// the file as it was (from) → Buffer | null (big, or no copy) ; '' for a file that was not there
async function bytesFrom(pl, rel, from) {
  if (!from || from.absent) return Buffer.alloc(0);
  if (from.hash) {
    try {
      return fs.readFileSync(blobPath(pl, from.hash));
    } catch {
      return null;
    }
  }
  if (from.head) return gitBuf(['--literal-pathspecs', 'show', `${from.head}:${slash(rel)}`], { cwd: pl.top });
  if (from.tree) return gitBuf(['--literal-pathspecs', '--git-dir', pl.gitDir, 'cat-file', 'blob', `${from.tree}:${slash(rel)}`], { cwd: pl.dir });
  return null;
}
const isBinary = (buf) => buf && buf.subarray(0, 8000).includes(0);

// a change as lines for the LOG ("+ ", "- ", "  ", "… n lines") → { lines, add, del, binary?, big?, cut? }
export async function diffOf(pl, c) {
  const before = await bytesFrom(pl, c.rel, c.from);
  let after = Buffer.alloc(0);
  if (!c.to || !c.to.absent) {
    try {
      const st = fs.statSync(c.abs);
      after = st.size > OUTCOME_LIMITS.diffBytes ? null : fs.readFileSync(c.abs);
    } catch {
      after = Buffer.alloc(0);
    }
  }
  if (before == null || after == null || before.length > OUTCOME_LIMITS.diffBytes) return { lines: [], add: 0, del: 0, big: true };
  if (isBinary(before) || isBinary(after)) return { lines: [], add: 0, del: 0, binary: true };
  // each changed run with its removed lines first, then its added ones (as a diff reads; server/diffs.js does the same)
  const all = [];
  let gone = [];
  let came = [];
  const flush = () => {
    all.push(...gone, ...came);
    gone = [];
    came = [];
  };
  for (const l of lineDiff(before.toString('utf8'), after.toString('utf8')).split('\n')) {
    if (l.startsWith('- ')) gone.push(l);
    else if (l.startsWith('+ ')) came.push(l);
    else {
      flush();
      all.push(l);
    }
  }
  flush();
  const add = all.filter((l) => l.startsWith('+ ')).length;
  const del = all.filter((l) => l.startsWith('- ')).length;
  const cut = Math.max(0, all.length - OUTCOME_LIMITS.diffLines);
  return { lines: cut ? all.slice(0, OUTCOME_LIMITS.diffLines) : all, add, del, ...(cut ? { cut } : {}) };
}

// ── putting a change back ────────────────────────────────────────────────
// trash: where a file that a command made goes (moved, never deleted). → { ok, how, error? }
//   how: 'trash' (a new file moved away), 'copy' (the copy kept before), 'git' (as in that commit), 'none'
export async function restoreChange(pl, c, { trash }) {
  // the guard's own write: never a later window's change (server/written.js)
  noteWrite(c.abs, { by: 'app' });
  try {
    if (c.from.absent) {
      if (!fs.existsSync(c.abs)) return { ok: true, how: 'trash' };
      const dest = path.join(trash, c.rel);
      noteWrite(dest, { by: 'app' });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try {
        fs.renameSync(c.abs, dest);
      } catch {
        fs.copyFileSync(c.abs, dest);
        fs.rmSync(c.abs, { force: true });
      }
      return { ok: !fs.existsSync(c.abs), how: 'trash', to: dest };
    }
    if (c.from.head && pl.kind === 'git') {
      const r = await git(['--literal-pathspecs', 'restore', '--source', c.from.head, '--worktree', '--', c.rel], { cwd: pl.top });
      if (!r.code) {
        const d = await git(['--literal-pathspecs', 'diff', '--quiet', c.from.head, '--', c.rel], { cwd: pl.top });
        return { ok: d.code === 0 && fs.existsSync(c.abs), how: 'git' };
      }
    }
    const buf = await bytesFrom(pl, c.rel, c.from);
    if (buf == null) return { ok: false, how: 'none' };
    fs.mkdirSync(path.dirname(c.abs), { recursive: true });
    fs.writeFileSync(c.abs, buf);
    const now = fs.readFileSync(c.abs);
    return { ok: now.equals(buf), how: c.from.hash ? 'copy' : 'git' };
  } catch (err) {
    return { ok: false, how: 'none', error: String((err && err.message) || err).slice(0, 200) };
  }
}

// ── who else wrote: edit tools and the app itself (server/written.js) ────
export { noteWrite };

// ── outside the work folder: the app's data folder ───────────────────────
// Only the key files (builtin:keys) are acted on: put back without asking, from what the app keeps (config.json,
// push.json: server/index.js onRestore); one that cannot be put back is reported with what the user does (keyFixOf).
// These places are recorded in the LOG only (files.changed; never asked about, put back or moved to the trash):
//   - skills/ (a writing command is stopped before it runs by its shape: builtin:skills), gamemaster/ (not while
//     GameMaster's own turn runs)
//   - sessions/, the files at the top of the data folder (the app's state), scratch/<id>/ of another session (not
//     while that session's turn runs)
// Never counted: the test browsers all sessions share (scratch/_test-browsers), the app's own files at the top of
// skills/ (candidates.json, shapes.json, usage.json, settings.json: server/skills/), a file whose content did not change
// (a read), and a command that writes nothing (approvals.js writesNothingCommand: no window at all). The rest of the
// data folder is the app's own work (worktrees, savepoints, swarm, kernel, backstage, skill-links, outcome, logs,
// characters …, written by the app and the programs it starts): not looked at.
// The changes are seen by a watcher of the whole data folder (fs.watch recursive: Windows and macOS; on a Linux whose
// Node lacks it only skills/ and gamemaster/ are compared, every window). skills/ and gamemaster/ also have a copy (for
// the LOG's diff), taken again only after the watcher saw a change there. The files at the top of the data folder and
// equipments/<name>/env.json are also looked at by their times on every look (timedDataFiles: Node's watcher on Linux
// misses a file replaced by a rename).
const DATA_TREES = ['skills', 'gamemaster'];
const SHARED_SCRATCH = new Set(['_test-browsers']);
// a file at the top of skills/ is the app's own (the skills are folders)
const appFileInTree = (name, rel) => name === 'skills' && !slash(rel).includes('/');
const dataEvents = []; // { rel (slashes, below DATA_DIR), at }, oldest first
let watcher = null; // fs.FSWatcher, or false (not available)
let rustWatchId = null; // resident crunch-fs notify watch_id (works recursively on Linux too)
let rustWatchLastMs = 0;
let rustWatchStarting = false;
const trees = new Map(); // name → { pl, snap, dirty, busy } | { off: true }

function startRustDataWatch() {
  if (rustWatchId !== null || rustWatchStarting || !useRustFs()) return;
  rustWatchStarting = true;
  (async () => {
    try {
      const client = getSharedShClient();
      await client.ensureReady();
      if (!client.hasFeature('crunch_fs')) return;
      const res = await client.fsWatchStart(DATA_DIR);
      if (res && typeof res.watch_id === 'number') {
        rustWatchId = res.watch_id;
        rustWatchLastMs = Date.now();
      }
    } catch {
      /* Node watcher or tree comparison handles fallback */
    } finally {
      rustWatchStarting = false;
    }
  })();
}

async function syncRustDataEvents(sinceMs) {
  if (rustWatchId === null || !useRustFs()) return;
  try {
    const client = getSharedShClient();
    const from = Math.min(sinceMs, rustWatchLastMs || sinceMs);
    const res = await client.fsWatchPoll(rustWatchId, from);
    if (!res || !res.active) {
      rustWatchId = null;
      return;
    }
    const evs = Array.isArray(res.events) ? res.events : [];
    for (const e of evs) {
      const rel = slash(String(e.rel || ''));
      if (!rel) continue;
      const at = Number(e.at) || Date.now();
      if (at > rustWatchLastMs) rustWatchLastMs = at;
      dataEvents.push({ rel, at });
      const t = trees.get(rel.split('/')[0]);
      if (t && !t.off) t.dirty = true;
    }
    if (dataEvents.length > 20000) dataEvents.splice(0, 5000);
  } catch {
    /* ignore */
  }
}

export function startDataWatch() {
  if (watcher !== null) {
    if (!watcher) startRustDataWatch();
    return !!watcher || rustWatchId !== null;
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    watcher = fs.watch(DATA_DIR, { recursive: true, persistent: false }, (type, name) => {
      if (!name) return;
      const rel = slash(String(name));
      dataEvents.push({ rel, at: Date.now() });
      if (dataEvents.length > 20000) dataEvents.splice(0, 5000);
      const t = trees.get(rel.split('/')[0]);
      if (t && !t.off) t.dirty = true;
    });
    watcher.on('error', () => {
      try {
        watcher.close();
      } catch {
        /* closed */
      }
      watcher = false;
      startRustDataWatch();
    });
    if (watcher.unref) watcher.unref();
  } catch {
    watcher = false;
    startRustDataWatch();
  }
  return !!watcher || rustWatchId !== null;
}
export const dataWatchOn = () => !!watcher || rustWatchId !== null;

// a path below the data folder → what it is to the guard, or null (not looked at)
export function dataPlaceOf(rel, scope) {
  const r = slash(rel).replace(/^\/+/, '');
  if (keyShapeOf(path.join(DATA_DIR, r))) return { kind: 'key' };
  const parts = r.split('/');
  if (parts.length === 1) return r ? { kind: 'state' } : null;
  if (DATA_TREES.includes(parts[0])) return appFileInTree(parts[0], parts.slice(1).join('/')) ? null : { kind: parts[0] };
  if (parts[0] === 'sessions') return { kind: 'sessions' };
  if (parts[0] === 'scratch') {
    const sid = parts[1];
    if (!sid || parts.length < 3 || SHARED_SCRATCH.has(sid) || sid === scope) return null;
    return { kind: 'scratch', owner: sid };
  }
  return null;
}

async function treeOf(name) {
  let t = trees.get(name);
  if (!t) {
    const dir = path.join(DATA_DIR, name);
    if (!fs.existsSync(dir)) return null;
    const pl = await treePlace(dir, { refuse: false });
    t = pl.kind === 'tree' ? { pl, snap: null, dirty: true, busy: Promise.resolve() } : { off: true };
    trees.set(name, t);
  }
  return t.off ? null : t;
}
// one at a time per folder: take its copy now
async function retake(t) {
  let s = null;
  t.busy = t.busy
    .then(async () => {
      s = await snapshot(t.pl);
      countSnap(s);
      if (s) {
        t.snap = s;
        t.dirty = false;
      }
    })
    .catch(() => {});
  await t.busy;
  return s;
}
// the copies of skills/ and gamemaster/ before a command: taken again only after a change there → { name: snap }
async function treeSnaps() {
  const out = {};
  for (const name of DATA_TREES) {
    const t = await treeOf(name);
    if (!t) continue;
    if (!t.snap || t.dirty || !watcher) await retake(t);
    if (t.snap) out[name] = t.snap;
  }
  return out;
}

// the files of the data folder looked at by their times on every look, not by the watcher's events alone: the files at
// its top (the app's state and the key files config.json, push.json, signin.json …) and equipments/<name>/env.json.
// Node's recursive watcher on Linux stops reporting a file once it was replaced by a rename (measured with Node 22.23:
// the app saves config.json by writing a temp file and renaming it over the file, so after the first save a command's
// change to config.json gives no event at all), and a Linux whose Node has no recursive watcher gives no events.
// Names only (readdir): the files are never read. → [rel] (slashes, below DATA_DIR)
function timedDataFiles() {
  const out = [];
  try {
    for (const d of fs.readdirSync(DATA_DIR, { withFileTypes: true })) if (d.isFile()) out.push(d.name);
  } catch {
    /* no data folder */
  }
  try {
    for (const d of fs.readdirSync(path.join(DATA_DIR, 'equipments'), { withFileTypes: true })) if (d.isDirectory() && fs.existsSync(path.join(DATA_DIR, 'equipments', d.name, 'env.json'))) out.push(`equipments/${d.name}/env.json`);
  } catch {
    /* no equipments */
  }
  return out;
}

// what a command changed in the data folder between start and end → [{ rel, abs, status, from, to, kind, owner?, pl? }]
// before: the copies of skills/ and gamemaster/ from before it ran (none for background work: their changes are then
// seen by the watcher only). names: timedDataFiles() at the start of this window or background interval.
async function outsideChanges({ scope, start, end, before = null, names = null }) {
  await syncRustDataEvents(start - 200);
  const watchActive = !!watcher || rustWatchId !== null;
  const out = [];
  const compared = new Set();
  if (before) {
    for (const name of DATA_TREES) {
      const b = before[name];
      const t = trees.get(name);
      if (!b || !t || t.off) continue;
      compared.add(name);
      if (watchActive && !dataEvents.some((e) => e.at >= start - 200 && e.rel.startsWith(`${name}/`))) continue;
      const now = await retake(t);
      if (!now) continue;
      for (const c of await changesBetween(t.pl, b, now)) if (!appFileInTree(name, c.rel)) out.push({ ...c, kind: name, pl: t.pl });
    }
  }
  const seen = new Set();
  const beforeSet = names ? new Set(names) : null;
  // one file: changed inside the window? since: the oldest content time that counts (start - 1000 after an event: the
  // file system's time can be a little older than the event; start - 200 for a file looked at by its time alone)
  const consider = (rel, since) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const place = dataPlaceOf(rel, scope);
    if (!place || compared.has(place.kind)) return;
    const abs = path.join(DATA_DIR, rel);
    let st = null;
    try {
      st = fs.statSync(abs);
    } catch {
      st = null;
    }
    if (st && st.isDirectory()) return;
    // a read comes as an event too (Windows: the last access time; also an attribute or a scan by another program):
    // a file counts only when it was written (its content's time) or made inside the window, or is gone. The time is
    // the file system's, so this needs no copy and never reads the file (a key file stays unread)
    if (st && st.mtimeMs < since && st.birthtimeMs < since) return;
    // Replacing an existing file by rename can give it a new creation time on Windows.
    const isNew = !!st && !(beforeSet && beforeSet.has(rel)) && st.birthtimeMs >= since;
    out.push({ rel, abs, status: !st ? 'D' : isNew ? 'A' : 'M', from: isNew ? { absent: true } : { unknown: true }, to: st ? {} : { absent: true }, kind: place.kind, owner: place.owner });
  };
  if (watchActive) for (const e of dataEvents) if (e.at >= start - 200) consider(e.rel, start - 1000);
  // the top of the data folder and the equipments' env.json by their times too (timedDataFiles: the watcher may miss them)
  const there = timedDataFiles();
  for (const rel of there) consider(rel, start - 200);
  if (names) {
    const now = new Set(there);
    for (const rel of names) if (!now.has(rel)) consider(rel, start - 200);
  }
  // not the command's: the app's own write or an edit tool's (server/written.js), another session's scratch while its
  // turn ran, GameMaster's folder while GameMaster's turn ran
  const lookEnd = Math.max(end, Date.now());
  return out.filter((c) => !writtenBy(c.abs, start - 1500, lookEnd + 1000) &&
    !(c.kind === 'scratch' && ranBetween({ scope: c.owner }, start, lookEnd)) &&
    !(c.kind === 'gamemaster' && ranBetween({ kind: 'gm' }, start, lookEnd)));
}

// a key file the guard could not put back: what the user does to set it right, by the screen that does it (the LOG's
// line, web/js/transcript.js tr.files.fix.*, and the words to the AI). config.json and push.json are written again by
// the app itself (server/index.js onRestore), so they never come here
const KEY_FIX = [
  [/^equipments\/([^/]+)\/env\.json$/i, 'equip', "re-enters the values of the equipment \"{name}\" in GUILD → EQUIPMENTS"],
  [/^signin\.json$/i, 'signin', 'makes a new LAN sign-in token in OPTIONS → DATA → LAN sign-in ("Make a new one")'],
  [/^crunch-server\.json$/i, 'crunchServer', 'keeps this legacy file private. CrunchServer is retired and no longer reads it'],
  [/^page-pass\.json$/i, 'pagePass', 'stops Crunch Code, deletes page-pass.json in the data folder and starts it again (a new secret is made)'],
  [/^run\//i, 'run', 'has nothing to do: Crunch Code makes these files again for each turn'],
  [/^browser-profiles\//i, 'browser', 'signs in again in the screen tests\' browser, if a login is needed'],
];
export function keyFixOf(dataRel) {
  const r = slash(dataRel || '');
  for (const [re, fix, en] of KEY_FIX) {
    const m = re.exec(r);
    if (m) return { fix, ...(m[1] ? { name: m[1] } : {}), en: en.replace('{name}', m[1] || '') };
  }
  return { fix: 'key', en: 'checks this key file of Crunch Code and enters its values again where the app asks for them' };
}

// one change in the data folder put back → { ok, how }: a copy of skills/ or gamemaster/, a new file to the trash, a
// file the app keeps in memory written again (server/written.js onRestore)
export async function restoreOutside(c, trash) {
  if (c.pl) return restoreChange(c.pl, c, { trash });
  const fn = restorerFor(c.abs);
  if (fn) {
    try {
      noteWrite(c.abs, { by: 'app' });
      const ok = await fn(c.abs);
      if (ok !== false) return fs.existsSync(c.abs) ? { ok: true, how: 'app' } : { ok: false, how: 'none' };
    } catch (err) {
      return { ok: false, how: 'none', error: String((err && err.message) || err).slice(0, 200) };
    }
  }
  if (c.from && c.from.absent) return restoreChange(null, { ...c, rel: `data/${c.rel}` }, { trash });
  return { ok: false, how: 'none' };
}

// windows: open ones, and the ones that ended in the last minutes (for overlaps and background work)
const openWins = new Set();
const openBgs = new Set();
const closedWins = [];
// the app's writes stay known from the start of the oldest open window on (server/written.js): a window longer than
// their 10 minutes still leaves the app's write of its first minutes out
function holdWrites() {
  let oldest = Infinity;
  for (const w of openWins) oldest = Math.min(oldest, w.start);
  for (const b of openBgs) oldest = Math.min(oldest, b.since);
  keepWritesFrom(oldest);
}
export const outcomeStats = { windows: 0, skippedRead: 0, off: 0, snapshots: 0, snapMs: 0, maxSnapMs: 0, changed: 0, restored: 0 };
const countSnap = (s) => {
  if (!s) return;
  outcomeStats.snapshots++;
  outcomeStats.snapMs += s.ms || 0;
  outcomeStats.maxSnapMs = Math.max(outcomeStats.maxSnapMs, s.ms || 0);
};
// the other sessions whose window on this place overlapped [from, to]
function overlapping(key, scope, from, to) {
  const out = new Set();
  for (const w of [...openWins, ...closedWins]) {
    if (w.key !== key || w.scope === scope) continue;
    if (w.start <= to && (w.end == null || w.end >= from)) out.add(w.scope);
  }
  return [...out];
}

// the sessions whose commands the guard looks at (sessions.js startTurn and context): our own loop and every harness
// (Claude Code; Codex and the ACP CLIs through server/harness/turn-guard.js); not the mock, and not GameMaster (its
// folder is in the data folder; its approvals are its own). A RAID's and a Swarm's turns take another way in sessions.js
export const watchedSession = (s, model) => !!s && s.kind !== 'gm' && !!model && model.provider !== 'mock';

// ── the guard of one session's turn ──────────────────────────────────────
// scope: the session; workspace; scratch (a new file a command made goes to <scratch>/outcome-trash when it is put
// back); emit: the turn's events; askChanged({ id, tool, paths, diff, command, signal }) → null (no prohibition) |
// { decision: 'keep' | 'restore', hits } (approvals.js); readsOnly(details) → true for a command that writes nothing
// (approvals.js writesNothingCommand: it gets no window); onLater(words): what a background change says to the AI at its
// next turn (sessions.js run.blocked)
export function outcomeGuard({ scope = '', workspace, scratch = null, emit, askChanged = null, readsOnly = () => false, onLater = null, patrolMs = 30000 }) {
  startDataWatch(); // (once per process: the data folder's watcher)
  const wins = new Map(); // tool call id → window
  const bg = new Map(); // tool call id → { since, snap, names, ... } for background work
  let patrol = null;
  const trashDir = () => path.join(scratch || path.join(OUTCOME_DIR, 'trash'), 'outcome-trash', new Date().toISOString().replace(/[:.]/g, '-'));

  // the changes of a window, minus the files another tool wrote inside it, with their diffs; emits files.changed and
  // asks about protected files. → words for the AI ('' when nothing to say)
  // pl / before / after: the work folder (null when it is not watched); trees: the copies of skills/ and gamemaster/
  // from before the command (the data folder is looked at either way)
  // onHit: told when a protected file is found, before the warning waits (askChanged)
  async function report({ id, tool, by, pl, before, after, start, end, command = '', signal = null, later = false, taken = null, trees: treesBefore = null, names = null, onHit = null }) {
    const t0 = performance.now();
    let list = pl && before && after ? await changesBetween(pl, before, after) : [];
    // an edit tool is noted when it is called, just before it writes; the app's own write before the window is in the
    // snapshot before already (the guard putting back a file a moment ago must not hide this command's change to it)
    list = list.filter((c) => !writtenBy(c.abs, start - 1000, end + 1000, { by: 'edit' }) && !writtenBy(c.abs, start, end + 1000, { by: 'app' }));
    if (taken) list = list.filter((c) => !taken.has(c.rel));
    const outside = await outsideChanges({ scope, start, end, before: treesBefore, names });
    const compareMs = ms(t0);
    if (!list.length && !outside.length) return { words: '', changed: [] };
    outcomeStats.changed += list.length + outside.length;
    const who = pl ? overlapping(pl.key, scope, start, end) : [];
    // each change with the name it is shown by: a work folder's file by its path in the folder, a data folder's by
    // its whole path
    const all = [...list.map((c) => ({ c, shown: c.rel, pl })), ...outside.map((c) => ({ c, shown: slash(c.abs), pl: c.pl || null, outside: true }))];
    const diffs = {};
    const files = [];
    for (const [i, x] of all.slice(0, OUTCOME_LIMITS.files).entries()) {
      const key = x.c.kind === 'key';
      const d = x.pl && !key ? await diffOf(x.pl, x.c) : { lines: [], add: 0, del: 0 };
      // (a data folder's file: its place below the data folder too, the LOG's short name for it)
      files.push({ path: x.shown, status: x.c.status, add: d.add, del: d.del, ...(x.outside ? { outside: x.c.kind, dataRel: slash(path.relative(DATA_DIR, x.c.abs)) } : {}), ...(d.binary ? { binary: true } : {}), ...(d.big ? { big: true } : {}) });
      if (i < OUTCOME_LIMITS.diffFiles && d.lines.length) diffs[x.shown] = d.cut ? [...d.lines, `… ${d.cut} more lines`] : d.lines;
    }
    // protected files: the prohibitions and the built-in items on what the command changed in the work folder, and the
    // data folder's key files (the rest of the data folder stays a LOG record)
    let words = '';
    const asking = all.filter((x) => !x.outside || x.c.kind === 'key');
    if (askChanged && asking.length) {
      const asked = await askChanged({ id: `outcome-${id}`, tool, paths: asking.map((x) => x.c.abs), cwd: pl ? pl.top : DATA_DIR, command, diff: Object.entries(diffs).map(([p, l]) => [`── ${p}`, ...l].join('\n')).join('\n').slice(0, 16000), signal, ...(onHit ? { onHit } : {}) });
      if (asked) {
        // only the files a prohibition or a built-in item covers (askChanged matches them one by one)
        const protKeys = new Set((asked.paths || []).map((p) => folderKey(p)));
        const prot = all.filter((x) => protKeys.has(folderKey(x.c.abs)));
        const names = prot.map((x) => x.shown).join(', ');
        const rule = (asked.hits || []).map((h) => `"${String(h.text || h.id).replace(/\s+/g, ' ').slice(0, 160)}"`).join(', ');
        const what = later ? 'background command' : 'command';
        if (asked.decision === 'restore') {
          const trash = trashDir();
          const results = [];
          for (const x of prot) {
            // a key file the command made goes to the trash of the guard's own folder, never to a scratch folder
            const where = x.c.kind === 'key' ? path.join(OUTCOME_DIR, 'trash', path.basename(trash)) : trash;
            results.push([x, x.outside ? await restoreOutside(x.c, where) : await restoreChange(pl, x.c, { trash })]);
          }
          outcomeStats.restored += results.filter(([, r]) => r.ok).length;
          // a key file that could not be put back: what the user does to set it right (keyFixOf)
          const fixes = [];
          for (const f of files) {
            const r = results.find(([x]) => x.shown === f.path);
            if (!r) continue;
            Object.assign(f, { protected: true, restored: r[1].ok, how: r[1].how });
            if (!r[1].ok && r[0].c.kind === 'key') {
              const k = keyFixOf(f.dataRel);
              Object.assign(f, { fix: k.fix, ...(k.name ? { fixName: k.name } : {}) });
              fixes.push(`${f.dataRel}: the user ${k.en}`);
            }
          }
          const failed = results.filter(([, r]) => !r.ok).map(([x]) => x.shown);
          words = `\n\n[Crunch Code] This ${what} changed protected file(s): ${names} (prohibition ${rule}). Crunch Code put them back as they were${failed.length ? `, except ${failed.join(', ')} (no copy to put back)` : ''}. Do not change them again in another way. Tell the user what you wanted to do and why.${fixes.length ? ` Tell the user how to set the key file(s) right: ${fixes.join('; ')}.` : ''}`;
        } else {
          for (const f of files) if (prot.some((x) => x.shown === f.path)) Object.assign(f, { protected: true, kept: true });
          words = `\n\n[Crunch Code] This ${what} changed protected file(s): ${names} (prohibition ${rule}). The user let the change stay this once.`;
        }
      }
    }
    emit({ type: 'files.changed', id, by, tool, files, ...(all.length > files.length ? { more: all.length - files.length } : {}), ...(who.length ? { who } : {}), ...(Object.keys(diffs).length ? { diff: diffs } : {}), ms: { before: (before && before.ms) || 0, after: (after && after.ms) || 0, compare: compareMs } });
    return { words, changed: list.map((c) => c.rel) };
  }

  const guard = {
    // before a command runs → a window, or null (it only reads, no work folder, a folder that is not watched).
    // Called again for the same id (Claude Code: the hook, then the user's answer much later), the snapshot is taken
    // again, right before the command runs. background: the command goes on after its result (Bash run_in_background)
    async before(id, { tool = 'run_command', details = {}, background = false } = {}) {
      if (!workspace || !id) return null;
      const old = wins.get(id);
      if (old) {
        openWins.delete(old);
        wins.delete(id);
      }
      if (readsOnly(details)) {
        outcomeStats.skippedRead++;
        if (old) holdWrites();
        return null;
      }
      // the work folder (none when it is not watched: a drive's top, the home folder …) and the data folder's copies
      const place = await placeOf(workspace);
      const pl = place.kind === 'off' ? null : place;
      if (!pl) outcomeStats.off++;
      const snap = pl ? await snapshot(pl, { store: true }) : null;
      if (pl) countSnap(snap);
      const treesBefore = await treeSnaps();
      const w = { id, tool, scope, key: pl && snap ? pl.key : '', pl: pl && snap ? pl : null, before: snap, trees: treesBefore, names: timedDataFiles(), start: Date.now(), end: null, background: !!background, command: String((details.op && details.op.command) || details.target || '') };
      wins.set(id, w);
      openWins.add(w);
      holdWrites();
      outcomeStats.windows++;
      return w;
    },
    has(id) {
      return wins.has(id);
    },
    // a window whose command will not run after all (an ACP permission request refused after the call was seen
    // running): closed without a look
    drop(id) {
      const w = wins.get(id);
      if (!w) return;
      wins.delete(id);
      openWins.delete(w);
      holdWrites();
    },
    // after it ran → words for the AI ('' when there is nothing to say). onHit({ files }): told once a protected file
    // is found, before the warning waits (Codex and the ACP CLIs stop their turn there: they cannot wait for it)
    async after(id, { signal = null, onHit = null } = {}) {
      const w = wins.get(id);
      if (!w) return '';
      wins.delete(id);
      const background = w.background;
      const snap = w.pl ? await snapshot(w.pl, { store: background }) : null;
      if (w.pl) countSnap(snap);
      w.end = Date.now();
      openWins.delete(w);
      closedWins.push(w);
      while (closedWins.length && Date.now() - closedWins[0].end > RECENT_MS) closedWins.shift();
      const r = await report({ id, tool: w.tool, by: 'command', pl: snap ? w.pl : null, before: w.before, after: snap, start: w.start, end: w.end, command: w.command, signal, trees: w.trees, names: w.names, onHit });
      holdWrites(); // (after its report: the writes of its time were still needed there)
      w.changed = new Set(r.changed);
      // a command that goes on in the background: what it changes later is looked at from here (patrol, end)
      if (background) {
        const b = { pl: snap ? w.pl : null, since: w.end, snap, names: timedDataFiles(), tool: w.tool, command: w.command };
        openBgs.delete(bg.get(id));
        bg.set(id, b);
        openBgs.add(b);
        holdWrites();
        if (!patrol && patrolMs > 0) {
          patrol = setInterval(() => guard.checkBackground().catch(() => {}), patrolMs);
          if (patrol.unref) patrol.unref();
        }
      }
      return r.words;
    },
    // a command that goes on in the background: the changes since the last look, minus what another window of this
    // session reported or another tool wrote → files.changed (by: 'background'). Its words wait for the next turn
    async checkBackground({ signal = null } = {}) {
      for (const [id, b] of [...bg]) {
        const now = b.pl ? await snapshot(b.pl, { store: true }) : null;
        if (b.pl) countSnap(now);
        if (b.pl && !now) continue;
        const end = Date.now();
        const taken = new Set();
        for (const w of closedWins) if (w.scope === scope && w.id !== id && w.end >= b.since && w.changed) for (const p of w.changed) taken.add(p);
        const r = await report({ id, tool: b.tool, by: 'background', pl: b.pl, before: b.snap, after: now, start: b.since, end, command: b.command, signal, later: true, taken, names: b.names });
        b.snap = now;
        b.since = end;
        b.names = timedDataFiles();
        holdWrites();
        if (r.words && onLater) onLater(r.words.trim());
      }
    },
    get background() {
      return bg.size;
    },
    // words that could not go with a result: the AI hears them at its next turn
    later(words) {
      if (words && onLater) onLater(words);
    },
    // the turn ends: a last look at the background commands, then the patrol stops
    async end({ signal = null } = {}) {
      if (patrol) clearInterval(patrol);
      patrol = null;
      try {
        if (bg.size) await guard.checkBackground({ signal });
      } finally {
        for (const b of bg.values()) openBgs.delete(b);
        bg.clear();
        for (const w of wins.values()) openWins.delete(w);
        wins.clear();
        holdWrites();
      }
    },
  };
  return guard;
}
