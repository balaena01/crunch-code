// The SAVE POINT (docs/internal/swarm-v3.md E): a Swarm or a RAID (E-7) in a folder that is not in a git repository.
// Crunch Code records the folder in a git folder of its own, DATA_DIR/savepoints/<run id>/git (a bare repository),
// and nothing is created in the folder itself (no .git): every command passes --git-dir, and --work-tree when it
// reads or writes the folder. git runs through execFile, never a shell (orchestrator/worktree.js git).
//   1. the base: the folder as it is when the Swarm starts, without what is never recorded (E-2: names such as
//      node_modules, the folder's .gitignore, files over the big-file size, folders the user left out at the SAVE POINT
//      check, folders that are git repositories of their own). Branch crunch-code/base
//   2. the agents work in git worktrees of that git folder, exactly as in a repository (SavePointPlace = GitPlace)
//   3. the end: the files the Swarm changed are written back into the folder, but only those the user did not change
//      while the Swarm ran (each compared with the base by its blob); the others stay as the user left them and are
//      listed. After the MERGE TITAN the check runs again, right before the files are written
//   4. restore: the written files back to what they were before (their base), unless they changed after the write
// A SAVE POINT stays for the days set in GUILD → SETTINGS (7) after its last action (the Swarm's end, the write-back,
// a restore); 5 per folder at most. Removed at the server's start and every 6 hours.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../settings.js';
import { git, Worktrees } from '../orchestrator/worktree.js';
import { GitPlace } from './files.js';

export const SAVEPOINTS_DIR = path.join(DATA_DIR, 'savepoints');
// never recorded, at any depth (E-2)
export const NAME_DIRS = ['node_modules', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.tox', 'dist', 'build', '.next', '.nuxt', '.svelte-kit', '.turbo', '.parcel-cache', '.cache', 'target', '.gradle', 'coverage'];
export const NAME_FILES = ['.DS_Store', 'Thumbs.db'];
// linked into each agent's worktree from the folder (top level only; junctions on Windows), as the RAID does
export const LINK_DIRS = ['node_modules', '.venv', 'venv'];
// the folders a SAVE POINT links, from GUILD → SETTINGS "Shared folders" (linkIgnoredDirs): LINK_DIRS while the list
// is empty or only the shared default (['node_modules']: server/orchestrator/store.js SHARED_DIRS_DEFAULT), as before
// that default came; any other list as it is
export function savepointLinkDirs(list) {
  const l = Array.isArray(list) ? list : [];
  return !l.length || (l.length === 1 && l[0] === 'node_modules') ? LINK_DIRS : l;
}
export const SP_DEFAULTS = { days: 7, files: 20000, mb: 500, bigMB: 5 };
// a SAVE POINT has its run's id: a Swarm's (s…) or a RAID's (r…)
export const SAVEPOINT_ID = /^[sr][0-9a-f]{6}$/;
// the SAVE POINTs whose run (a Swarm or a RAID) is going on: never removed
const live = new Set();
export const isLive = (id) => live.has(id);
const MB = 1024 * 1024;
const DAY = 86400000;
const PER_FOLDER = 5;
const BASE = 'crunch-code/base';
const IDENT = ['-c', 'user.name=Crunch Code', '-c', 'user.email=crunch-code@localhost', '-c', 'commit.gpgsign=false'];

const slash = (p) => String(p).replace(/\\/g, '/');
export const folderKey = (p) => (process.platform === 'win32' ? path.resolve(String(p)).toLowerCase() : path.resolve(String(p)));
const inside = (dir, p) => {
  const r = path.relative(dir, p);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};

// git on a SAVE POINT's git folder G; work: the user's folder as the work tree; index: the file for GIT_INDEX_FILE
// (each snapshot and each write has an index of its own, removed after it). Pathspecs are literal
function sg(G, args, { work = null, index = null } = {}) {
  return git(['--literal-pathspecs', '--git-dir', G, ...(work ? ['--work-tree', work] : []), ...args], { cwd: work || G, lock: G, env: index ? { GIT_INDEX_FILE: index } : null });
}
const fail = (what, r) => new Error(`git ${what}: ${String(r.stderr || r.stdout || '').trim().slice(0, 300)}`);

// ── the folder ─────────────────────────────────────────────────────────
// why a folder cannot have a SAVE POINT, or null: it is missing, the top of a drive, the home folder, or in the data
// folder (or holds it: the app's keys would be recorded)
export function folderRefusal(folder) {
  const f = path.resolve(String(folder || ''));
  try {
    if (!fs.statSync(f).isDirectory()) return 'missing';
  } catch {
    return 'missing';
  }
  if (folderKey(path.parse(f).root) === folderKey(f)) return 'root';
  if (folderKey(f) === folderKey(os.homedir())) return 'home';
  if (inside(DATA_DIR, f) || inside(f, DATA_DIR)) return 'data';
  return null;
}

// a path relative to the folder as a line of info/exclude that matches only it (from the top)
const ignoreLine = (rel) => `/${slash(rel).replace(/[\\*?[\]]/g, (c) => `\\${c}`).replace(/ +$/, (s) => s.replace(/ /g, '\\ '))}`;

// (the linked folders also as plain top-level names: `git check-ignore node_modules` in a worktree that has no such
// folder yet must say "ignored", and a "name/" pattern matches only a folder that is there: worktree.js link.
// links: the folders a run links (a RAID's GUILD → SETTINGS list); they are never recorded either)
function writeExclude(G, { nested = [], big = [], user = [], links = LINK_DIRS } = {}) {
  const names = [...new Set([...LINK_DIRS, ...links])].filter((n) => /^[^/\\]+$/.test(n));
  const lines = ['# Crunch Code SAVE POINT: never recorded (docs/guide/party.md)', ...NAME_DIRS.map((n) => `${n}/`), ...names.map((n) => ignoreLine(n)), ...NAME_FILES, ...nested.map((d) => `${ignoreLine(d)}/`), ...user.map((d) => `${ignoreLine(d)}/`), ...big.map((b) => ignoreLine(b.path))];
  fs.mkdirSync(path.join(G, 'info'), { recursive: true });
  fs.writeFileSync(path.join(G, 'info', 'exclude'), `${lines.join('\n')}\n`);
}

// a new SAVE POINT's git folder (bare): bytes as they are (core.autocrlf false), long paths, no hooks of the user's
// template, no automatic gc. → { id, dir, gitDir, folder }
export async function initSavePoint({ id, folder, dir = SAVEPOINTS_DIR }) {
  const d = path.join(dir, id);
  const G = path.join(d, 'git');
  fs.mkdirSync(path.join(d, 'no-hooks'), { recursive: true });
  const i = await git(['init', '-q', '--bare', G], { cwd: d });
  if (i.code) throw fail('init', i);
  for (const [k, v] of [['core.autocrlf', 'false'], ['core.safecrlf', 'false'], ['core.longpaths', 'true'], ['core.quotepath', 'off'], ['gc.auto', '0'], ['core.hooksPath', path.join(d, 'no-hooks')]]) await sg(G, ['config', k, v]);
  return { id, dir: d, gitDir: G, folder: path.resolve(folder) };
}

// what would be recorded (git's own rules: the names above, the folder's .gitignore files, the user's choices), with
// sizes. → { files, bytes, big: [{path, size}] (over bigBytes: not recorded), nested: [folders that are git
// repositories of their own], folders: [{path, files, bytes, depth}] (the first two levels) }
export async function scanFolder(sp, { bigBytes, user = [], links = LINK_DIRS }) {
  writeExclude(sp.gitDir, { user, links });
  const idx = path.join(sp.gitDir, 'crunch-scan-index');
  fs.rmSync(idx, { force: true });
  const r = await sg(sp.gitDir, ['ls-files', '--others', '--exclude-standard', '-z'], { work: sp.folder, index: idx });
  fs.rmSync(idx, { force: true });
  if (r.code) throw fail('ls-files', r);
  const entries = r.stdout.split('\0').filter(Boolean);
  const nested = entries.filter((e) => e.endsWith('/')).map((e) => e.slice(0, -1));
  const files = entries.filter((e) => !e.endsWith('/'));
  const sized = [];
  for (let i = 0; i < files.length; i += 64) {
    const chunk = files.slice(i, i + 64);
    const st = await Promise.all(chunk.map((f) => fs.promises.lstat(path.join(sp.folder, f)).then((s) => s.size, () => 0)));
    chunk.forEach((f, j) => sized.push({ path: f, size: st[j] }));
  }
  const big = sized.filter((x) => x.size > bigBytes);
  const kept = sized.filter((x) => x.size <= bigBytes);
  const per = new Map();
  for (const x of kept) {
    const parts = x.path.split('/');
    for (let d = 1; d <= Math.min(2, parts.length - 1); d++) {
      const k = parts.slice(0, d).join('/');
      const e = per.get(k) || { path: k, files: 0, bytes: 0, depth: d };
      e.files++;
      e.bytes += x.size;
      per.set(k, e);
    }
  }
  return { files: kept.length, bytes: kept.reduce((s, x) => s + x.size, 0), big, nested, folders: [...per.values()] };
}

// the limits of GUILD → SETTINGS (swarm.savepoint*) → { days, files, bytes, bigBytes }
export function savepointLimits(cfg = {}) {
  return { days: cfg.savepointDays || SP_DEFAULTS.days, files: cfg.savepointFiles || SP_DEFAULTS.files, bytes: (cfg.savepointMB || SP_DEFAULTS.mb) * MB, bigBytes: (cfg.savepointBigMB || SP_DEFAULTS.bigMB) * MB };
}
export const overLimits = (scan, lim) => scan.files > lim.files || scan.bytes > lim.bytes;

// the SAVE POINT check's list: the folders with the most files first (the top level; under the three biggest, their
// own folders too), 40 at most
export function gateFolders(scan) {
  const byFiles = (a, b) => b.files - a.files || a.path.localeCompare(b.path);
  const top = scan.folders.filter((f) => f.depth === 1).sort(byFiles);
  const out = [];
  top.forEach((f, i) => {
    out.push({ path: f.path, files: f.files, bytes: f.bytes });
    if (i < 3) {
      const kids = scan.folders.filter((k) => k.depth === 2 && k.path.startsWith(`${f.path}/`)).sort(byFiles).slice(0, 8);
      for (const k of kids) out.push({ path: k.path, files: k.files, bytes: k.bytes, parent: f.path });
    }
  });
  return out.slice(0, 40);
}

// the base snapshot (E-1 step 3): the folder, minus what is never recorded → its commit, on crunch-code/base
export async function snapshotBase(sp, { big = [], nested = [], user = [], links = LINK_DIRS }) {
  const G = sp.gitDir;
  writeExclude(G, { nested, big, user, links });
  const idx = path.join(G, 'crunch-base-index');
  fs.rmSync(idx, { force: true });
  try {
    const a = await sg(G, ['add', '-A'], { work: sp.folder, index: idx });
    if (a.code) throw fail('add', a);
    const tree = await sg(G, ['write-tree'], { index: idx });
    if (tree.code) throw fail('write-tree', tree);
    const c = await sg(G, [...IDENT, 'commit-tree', tree.stdout.trim(), '-m', 'Crunch Code SAVE POINT: the folder when the run started']);
    if (c.code) throw fail('commit-tree', c);
    const sha = c.stdout.trim();
    await sg(G, ['update-ref', `refs/heads/${BASE}`, sha]);
    await sg(G, ['symbolic-ref', 'HEAD', `refs/heads/${BASE}`]);
    return sha;
  } finally {
    fs.rmSync(idx, { force: true });
  }
}

// ── a run's SAVE POINT: the Swarm's and the RAID's (E-7) ───────────────
// the SAVE POINT checks that wait: gateId → { sessionId, folder, done }
const gates = new Map();

// the SAVE POINT check (decision 7): the folders with the most files, to be left out; the run waits for the answer.
// emit: the run's events (savepoint.gate, savepoint.gate.done); signal: its STOP (= stop there).
// → { action: 'start' | 'cancel', exclude: [folders] }
export function waitGate({ sessionId, folder, scan, limits, checked = [], emit, signal = null }) {
  const gateId = `g${crypto.randomBytes(3).toString('hex')}`;
  emit({ type: 'savepoint.gate', gateId, folder, files: scan.files, bytes: scan.bytes, big: scan.big.length, limits: { files: limits.files, bytes: limits.bytes }, folders: gateFolders(scan), checked });
  return new Promise((resolve) => {
    const onStop = () => done({ action: 'cancel', exclude: [] });
    const done = (a) => {
      if (!gates.has(gateId)) return;
      gates.delete(gateId);
      if (signal) signal.removeEventListener('abort', onStop);
      emit({ type: 'savepoint.gate.done', gateId, action: a.action, exclude: a.exclude });
      resolve(a);
    };
    gates.set(gateId, { sessionId, folder, done });
    if (signal && signal.aborted) onStop();
    else if (signal) signal.addEventListener('abort', onStop, { once: true });
  });
}

// POST /api/sessions/:id/savepoint/gate {gateId, action: start | cancel, exclude} → { ok } | { error: 'stale' }.
// Only folders inside the run's folder are taken
export function answerGate(sessionId, body = {}) {
  const g = gates.get(String(body.gateId || ''));
  if (!g || g.sessionId !== sessionId) return { error: 'stale' };
  const root = path.resolve(g.folder);
  const exclude = [];
  for (const x of (Array.isArray(body.exclude) ? body.exclude : []).slice(0, 200)) {
    const rel = path.relative(root, path.resolve(root, String(x || '')));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    try {
      if (!fs.statSync(path.join(root, rel)).isDirectory()) continue;
    } catch {
      continue;
    }
    exclude.push(slash(rel));
  }
  g.done({ action: body.action === 'start' ? 'start' : 'cancel', exclude: [...new Set(exclude)] });
  return { ok: true };
}

// a SAVE POINT that recorded nothing yet (its run stopped at the check, or failed to start): it goes
export function dropSavePoint(sp) {
  if (!sp) return;
  live.delete(sp.id);
  fs.rmSync(sp.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

// a run's SAVE POINT before it starts: its git folder and what it would record; over the limits, the check (asked
// again while still over). → { sp, scan, user } or { cancelled: true } (its git folder is gone then); throws when git
// fails (also gone then)
export async function prepareSavePoint({ id, folder, sessionId, limits, links = LINK_DIRS, emit, signal = null }) {
  const sp = await initSavePoint({ id, folder });
  try {
    let user = [];
    const before = lastExcluded(folder);
    for (;;) {
      const scan = await scanFolder(sp, { bigBytes: limits.bigBytes, user, links });
      if (!overLimits(scan, limits)) return { sp, scan, user };
      const ans = await waitGate({ sessionId, folder, scan, limits, checked: user.length ? user : before, emit, signal });
      if (ans.action !== 'start') {
        dropSavePoint(sp);
        return { cancelled: true };
      }
      user = ans.exclude;
    }
  } catch (err) {
    dropSavePoint(sp);
    throw err;
  }
}

// the base snapshot and the record of a prepared SAVE POINT (kind: swarm | raid); from now on its run holds it.
// sp gets base, meta, linked (the folders linked into worktrees) and note (what the agents must know).
// → the event savepoint.made
export async function recordSavePoint({ sp, scan, user }, { kind, sessionId, links = LINK_DIRS, days = SP_DEFAULTS.days }) {
  sp.base = await snapshotBase(sp, { big: scan.big, nested: scan.nested, user, links });
  const linked = links.filter((n) => {
    try {
      return fs.statSync(path.join(sp.folder, n)).isDirectory();
    } catch {
      return false;
    }
  });
  const now = Date.now();
  sp.meta = { id: sp.id, kind, folder: sp.folder, sessionId, createdAt: now, lastActionAt: now, endedAt: null, base: sp.base, files: scan.files, bytes: scan.bytes, bigFiles: scan.big.slice(0, 200), nested: scan.nested.slice(0, 100), excludedDirs: NAME_DIRS, excludedByUser: user, linked, status: 'running', written: [], skipped: [], restored: null };
  writeMeta(sp.meta, path.dirname(sp.dir));
  live.add(sp.id);
  sp.linked = linked;
  sp.note = { big: scan.big.map((b) => path.join(sp.folder, b.path)), left: user.map((d) => path.join(sp.folder, d)), linked };
  return { type: 'savepoint.made', id: sp.id, kind, folder: sp.folder, files: scan.files, bytes: scan.bytes, big: scan.big.slice(0, 8).map((b) => ({ path: b.path, size: b.size })), bigN: scan.big.length, nested: scan.nested.slice(0, 8), excluded: user, linked, days };
}

// E-4 step 2: each file the run changed from the base to `ref` (its result), against the folder now. → { write:
// [{path, kind A|M|D, blob, was}], keep: [paths the user changed while the run went], same: [already as the run left
// them] }
export async function writeBackPlan(sp, ref) {
  const G = sp.gitDir;
  const d = await sg(G, ['diff', '--name-status', '--no-renames', '-z', `${sp.base}..${ref}`]);
  const parts = d.stdout.split('\0');
  const b0 = await blobsOf(G, sp.base);
  const b1 = await blobsOf(G, ref);
  const plan = { write: [], keep: [], same: [] };
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const st = parts[i].trim()[0];
    const p = parts[i + 1];
    if (!st || !p) continue;
    const cur = await hashNow(G, sp.folder, p);
    if (st === 'A') {
      if (cur == null) plan.write.push({ path: p, kind: 'A', blob: b1.get(p) || null, was: null });
      else if (cur === b1.get(p)) plan.same.push(p);
      else plan.keep.push(p);
    } else if (st === 'D') {
      if (cur != null && cur === b0.get(p)) plan.write.push({ path: p, kind: 'D', blob: null, was: b0.get(p) });
      else if (cur == null) plan.same.push(p);
      else plan.keep.push(p);
    } else if (cur != null && cur === b0.get(p)) plan.write.push({ path: p, kind: 'M', blob: b1.get(p) || null, was: b0.get(p) });
    else if (cur != null && cur === b1.get(p)) plan.same.push(p);
    else plan.keep.push(p);
  }
  return plan;
}

// E-4 step 5: the files of the plan into the folder; each is checked after (its blob) → { written, failed }
export async function writeBackFiles(sp, ref, plan) {
  const G = sp.gitDir;
  const put = plan.write.filter((w) => w.kind !== 'D');
  await checkoutInto(G, sp.folder, ref, put.map((w) => w.path));
  const written = [];
  const failed = [];
  for (const w of put) ((await hashNow(G, sp.folder, w.path)) === w.blob ? written : failed).push(w);
  for (const w of plan.write.filter((x) => x.kind === 'D')) {
    try {
      removeFile(sp.folder, w.path);
    } catch {
      /* checked below */
    }
    (fs.existsSync(path.join(sp.folder, w.path)) ? failed : written).push(w);
  }
  return { written, failed: failed.map((w) => w.path) };
}

// the write-back as a whole (after the MERGE TITAN said yes): the plan again (the folder may have changed while the
// TITAN waited), the files, and what the run reports. → { out: {status, n, files, deleted, skipped}, written }
export async function writeBack(sp, ref) {
  const plan = await writeBackPlan(sp, ref);
  const w = await writeBackFiles(sp, ref, plan);
  const out = { status: w.written.length ? 'written' : 'kept', n: w.written.length, files: w.written.filter((x) => x.kind !== 'D').map((x) => x.path).slice(0, 50), deleted: w.written.filter((x) => x.kind === 'D').map((x) => x.path).slice(0, 50), skipped: [...plan.keep, ...w.failed].slice(0, 50) };
  return { out, written: w.written };
}

// the MERGE TITAN's card: what is written back, what is not (changed while the run went), what is removed; a
// removal makes it high risk. L: the server's words (i18n)
export function titanDetails(sp, plan, L, what = 'SWARM') {
  const mark = { A: '+', M: '~', D: '−' };
  const dels = plan.write.filter((w) => w.kind === 'D').length;
  const lines = [L('swarm.sp.titanWrite', { n: plan.write.length }), ...plan.write.slice(0, 40).map((w) => `  ${mark[w.kind]} ${w.path}`)];
  if (plan.keep.length) lines.push('', L('swarm.sp.titanKeep', { n: plan.keep.length }), ...plan.keep.slice(0, 20).map((p) => `  · ${p}`));
  return { target: `${what} → SAVE POINT → ${path.basename(sp.folder) || sp.folder}`, lines, risk: dels > 0 ? 'high' : plan.write.length > 25 ? 'medium' : 'low', note: L('swarm.sp.titanNote', { n: plan.write.length, d: dels, k: plan.keep.length }) };
}

// the end of the run's SAVE POINT (meta.json): written (with what restore needs: each file's written and earlier
// blob) or kept; the run no longer holds it. → out with its id (savepoint)
export function closeSavePoint(sp, out, { written = [], shared = null } = {}) {
  const dir = path.dirname(sp.dir);
  const m = readMeta(sp.id, dir) || sp.meta || {};
  const now = Date.now();
  Object.assign(m, { status: out.status === 'written' ? 'written' : 'kept', endedAt: now, lastActionAt: now, written, skipped: out.skipped || [], shared });
  m.size = dirSize(sp.dir);
  writeMeta(m, dir);
  live.delete(sp.id);
  return { ...out, savepoint: sp.id };
}

// the LOG's line of a run's SAVE POINT at its end (both runs): what went back, with "Undo the write-back"
export const savepointEnd = (m, kind) => ({ type: 'savepoint.end', id: m.savepoint, kind, status: m.status, n: m.n || 0, files: m.files || [], deleted: m.deleted || [], skipped: m.skipped || [], ...(m.note ? { note: m.note } : {}) });

// ── the record (meta.json) ─────────────────────────────────────────────
export function readMeta(id, dir = SAVEPOINTS_DIR) {
  if (!SAVEPOINT_ID.test(String(id))) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, id, 'meta.json'), 'utf8'));
  } catch {
    return null;
  }
}
export function writeMeta(meta, dir = SAVEPOINTS_DIR) {
  fs.mkdirSync(path.join(dir, meta.id), { recursive: true });
  fs.writeFileSync(path.join(dir, meta.id, 'meta.json'), JSON.stringify(meta, null, 2));
}
function dirSize(d) {
  let n = 0;
  const walk = (p) => {
    let list = [];
    try {
      list = fs.readdirSync(p, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      const f = path.join(p, e.name);
      if (e.isDirectory()) walk(f);
      else
        try {
          n += fs.lstatSync(f).size;
        } catch {
          /* gone */
        }
    }
  };
  walk(d);
  return n;
}

// what the page shows of one (no blobs)
export function publicMeta(m) {
  if (!m) return null;
  return {
    id: m.id,
    kind: m.kind === 'raid' ? 'raid' : 'swarm',
    folder: m.folder,
    sessionId: m.sessionId,
    status: m.status,
    createdAt: m.createdAt,
    endedAt: m.endedAt || null,
    lastActionAt: m.lastActionAt || m.createdAt,
    files: m.files || 0,
    bytes: m.bytes || 0,
    size: m.size || 0,
    big: (m.bigFiles || []).length,
    excludedByUser: m.excludedByUser || [],
    written: (m.written || []).map((w) => ({ path: w.path, kind: w.kind })),
    skipped: m.skipped || [],
    restored: m.restored ? { at: m.restored.at, files: m.restored.files.length, list: m.restored.files.slice(0, 500), skipped: m.restored.skipped } : null,
  };
}

// every SAVE POINT (newest action first); folder: only those of this folder
export function listSavePoints({ folder = null, dir = SAVEPOINTS_DIR } = {}) {
  let ids = [];
  try {
    ids = fs.readdirSync(dir).filter((x) => SAVEPOINT_ID.test(x));
  } catch {
    return [];
  }
  const key = folder ? folderKey(folder) : null;
  return ids
    .map((id) => readMeta(id, dir))
    .filter((m) => m && (!key || folderKey(m.folder) === key))
    .sort((a, b) => (b.lastActionAt || b.createdAt || 0) - (a.lastActionAt || a.createdAt || 0));
}

// the folders the user left out the last time a Swarm ran in this folder (they start checked)
export function lastExcluded(folder, dir = SAVEPOINTS_DIR) {
  const last = listSavePoints({ folder, dir }).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
  return last ? last.excludedByUser || [] : [];
}

// a SAVE POINT away (not one whose Swarm runs: live(id))
export function removeSavePoint(id, { dir = SAVEPOINTS_DIR, live = () => false } = {}) {
  const m = readMeta(id, dir);
  if (!m) return { error: 'missing' };
  if (m.status === 'running' && live(id)) return { error: 'running' };
  fs.rmSync(path.join(dir, id), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  return { ok: true };
}

// the old ones away (E-5, decision 6): last action more than `days` ago, and more than 5 in one folder (the oldest
// last action first). One whose Swarm runs stays. → the ids removed
export function pruneSavePoints({ dir = SAVEPOINTS_DIR, now = Date.now(), days = SP_DEFAULTS.days, live = () => false, perFolder = PER_FOLDER } = {}) {
  const gone = [];
  const all = listSavePoints({ dir });
  const busy = (m) => m.status === 'running' && live(m.id);
  const rest = [];
  for (const m of all) {
    if (!busy(m) && now - (m.lastActionAt || m.createdAt || 0) > days * DAY) {
      if (!removeSavePoint(m.id, { dir, live }).error) gone.push(m.id);
    } else rest.push(m);
  }
  const byFolder = new Map();
  for (const m of rest) {
    const k = folderKey(m.folder);
    byFolder.set(k, [...(byFolder.get(k) || []), m]);
  }
  for (const list of byFolder.values()) {
    const old = list.filter((m) => !busy(m)).sort((a, b) => (b.lastActionAt || 0) - (a.lastActionAt || 0)).slice(Math.max(0, perFolder - list.filter(busy).length));
    for (const m of old) if (!removeSavePoint(m.id, { dir, live }).error) gone.push(m.id);
  }
  return gone;
}

// after a restart: a SAVE POINT whose Swarm was cut off is kept (its result stays on its shared branch)
export function recoverSavePoints(dir = SAVEPOINTS_DIR) {
  for (const m of listSavePoints({ dir })) {
    if (m.status !== 'running') continue;
    m.status = 'kept';
    m.endedAt = m.endedAt || Date.now();
    m.lastActionAt = Date.now();
    m.interrupted = true;
    writeMeta(m, dir);
  }
}

export function reopenSavePoint(sp) {
  const meta = readMeta(sp.id, path.dirname(sp.dir));
  if (!meta || meta.status !== 'kept' || !meta.interrupted) throw new Error('SAVE POINT is unavailable');
  writeMeta({ ...meta, status: 'running', endedAt: null, lastActionAt: Date.now() }, path.dirname(sp.dir));
  live.add(sp.id);
}

// ── the files ──────────────────────────────────────────────────────────
// the folder's file now as a blob id (git's filters for its path, as `add` did), or null when it is not a file there
async function hashNow(G, folder, rel) {
  const abs = path.join(folder, rel);
  try {
    if (!fs.lstatSync(abs).isFile()) return null;
  } catch {
    return null;
  }
  const h = await sg(G, ['hash-object', `--path=${rel}`, '--', abs], { work: folder });
  return h.code ? `?${rel}` : h.stdout.trim();
}

// path → blob of a commit's tree
async function blobsOf(G, ref) {
  const r = await sg(G, ['ls-tree', '-r', '-z', ref]);
  const out = new Map();
  for (const e of r.stdout.split('\0')) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(e);
    if (m) out.set(m[2], m[1]);
  }
  return out;
}

// a file away, then its folders that became empty (inside the folder only)
function removeFile(folder, rel) {
  const abs = path.join(folder, rel);
  fs.rmSync(abs, { force: true });
  for (let d = path.dirname(abs); inside(folder, d) && folderKey(d) !== folderKey(folder); d = path.dirname(d)) {
    try {
      fs.rmdirSync(d);
    } catch {
      break;
    }
  }
}

// these files of `ref` into the folder (an index of its own, 50 paths at a time)
async function checkoutInto(G, folder, ref, files) {
  const idx = path.join(G, 'crunch-write-index');
  fs.rmSync(idx, { force: true });
  try {
    for (let i = 0; i < files.length; i += 50) await sg(G, ['checkout', ref, '--', ...files.slice(i, i + 50)], { work: folder, index: idx });
  } finally {
    fs.rmSync(idx, { force: true });
  }
}

// ── where the Swarm works (the same interface as GitPlace) ─────────────
export class SavePointPlace extends GitPlace {
  // sp: { id, dir, gitDir, folder, base, meta }; links: the folders linked into each worktree
  constructor({ sp, id, links = LINK_DIRS }) {
    super({ iso: { repo: sp.gitDir, gitDir: sp.gitDir, baseCommit: sp.base, sub: '', branch: BASE }, id });
    this.sp = sp;
    this.folder = sp.folder;
    this.wts = new Worktrees({ repo: sp.gitDir, runId: `swarm-${id}`, record: this.record, linkIgnoredDirs: links, linkFrom: sp.folder });
  }

  // the folders an agent's command must not name (the fence, commands.js fenceOf): the user's folder and the SAVE
  // POINT's own folder (its git folder inside)
  get forbidden() {
    return [this.folder, this.sp.dir];
  }

  // paths (relative to the folder) the SAVE POINT does not record, so no task can take them: the names never
  // recorded, .gitignore, big files, folders the user left out (git check-ignore in the agent's worktree)
  async notRecorded(agent, rels) {
    const r = this.roots.get(agent);
    if (!r) return [];
    const out = [];
    for (const rel of rels) if ((await this.wts.g(['check-ignore', '-q', rel], r.wt)).code === 0) out.push(rel);
    return out;
  }

  // the MERGE TITAN's card (run.js askMerge)
  titanDetails(plan, L) {
    return titanDetails(this.sp, plan, L, 'SWARM');
  }

  // the end (E-4). ask(plan) → 'allow' | 'deny' (the MERGE TITAN). Nothing is merged with git: the files are written
  // into the folder. The shared branch stays in the SAVE POINT whenever it has commits (the Swarm's result)
  async finish({ merge, ask, keepAgents = [] }) {
    if (!this.int) return this.close({ status: 'none' });
    const shared = this.int.branch;
    const n = await this.wts.count(this.sp.base, shared);
    let out = { status: 'none' };
    let meta = {};
    if (n > 0 && merge) {
      const plan = await writeBackPlan(this.sp, shared);
      if (!plan.write.length) out = plan.keep.length ? { status: 'kept', skipped: plan.keep.slice(0, 50) } : { status: 'none' };
      else if ((await ask(plan)) === 'deny') out = { status: 'denied', skipped: plan.keep.slice(0, 50) };
      else {
        const w = await writeBack(this.sp, shared);
        meta = { written: w.written };
        out = w.out;
      }
    } else if (n > 0) out = { status: 'kept' };
    const keep = new Set(n > 0 ? [shared] : []);
    for (const a of keepAgents) if (this.roots.get(a)) keep.add(this.roots.get(a).branch);
    await this.wts.removeAll().catch(() => {});
    await this.wts.deleteBranches(keep).catch(() => {});
    return this.close(out, { ...meta, shared: n > 0 ? shared : null });
  }

  // STOP or a failure before the end: nothing is written; the worktrees go, the shared branch stays
  async drop() {
    if (!this.int) return this.close({ status: 'none' });
    const n = await this.wts.count(this.sp.base, this.int.branch).catch(() => 0);
    const keep = new Set(n > 0 ? [this.int.branch] : []);
    await this.wts.removeAll().catch(() => {});
    await this.wts.deleteBranches(keep).catch(() => {});
    return this.close({ status: n > 0 ? 'kept' : 'none' }, { shared: n > 0 ? this.int.branch : null });
  }

  // meta.json at the end (closeSavePoint)
  close(out, extra = {}) {
    return closeSavePoint(this.sp, out, extra);
  }
}

// ── restore (E-5) ──────────────────────────────────────────────────────
// the files written back, as they were before; one that changed after the write-back is left and listed.
// dry: only which ones would be restored. → { restore: [paths], skipped: [paths] } (dry) or { restored, skipped }
export async function restoreSavePoint(id, { dir = SAVEPOINTS_DIR, dry = false } = {}) {
  const m = readMeta(id, dir);
  if (!m) return { error: 'missing' };
  if (m.status !== 'written') return { error: 'notWritten' };
  if (folderRefusal(m.folder) === 'missing') return { error: 'noFolder' };
  const G = path.join(dir, id, 'git');
  const go = [];
  const skipped = [];
  for (const w of m.written || []) {
    const cur = await hashNow(G, m.folder, w.path);
    (cur === (w.kind === 'D' ? null : w.blob) ? go : skipped).push(w);
  }
  if (dry) return { restore: go.map((w) => w.path), skipped: skipped.map((w) => w.path) };
  // changed or removed by the Swarm: their earlier content (the base); added by the Swarm: removed
  const back = go.filter((w) => w.kind !== 'A');
  await checkoutInto(G, m.folder, m.base, back.map((w) => w.path));
  for (const w of go.filter((x) => x.kind === 'A')) {
    try {
      removeFile(m.folder, w.path);
    } catch {
      /* checked below */
    }
  }
  const restored = [];
  for (const w of go) {
    const cur = await hashNow(G, m.folder, w.path);
    if (cur === (w.kind === 'A' ? null : w.was)) restored.push(w.path);
    else skipped.push(w);
  }
  const now = Date.now();
  Object.assign(m, { status: 'restored', lastActionAt: now, restored: { at: now, files: restored, skipped: skipped.map((w) => w.path) } });
  writeMeta(m, dir);
  return { restored, skipped: skipped.map((w) => w.path) };
}
