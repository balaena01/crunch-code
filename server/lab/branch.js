// LAB branches (docs/internal/lab-mode.md 3-3): each branch is one lens working in a folder of its own.
//   BranchPlace     a git repository: one worktree + branch per LAB branch (git through execFile, worktree.js);
//                   any other folder: a base copy made once, and one copy of it per branch. Every place opened is
//                   tracked by the gate and removed by closeAll(), also after STOP or an error.
//   LENSES / branchPrompt   the Phase 1 lenses: diverge with leap / deep / test, refute with attack (refuter.js);
//                   an escape branch gets the Closed-Doors Index's forbidden patterns.
//   modelDriver     the real driver: a branch is one turn of its model in its folder (index.js runTurn); the refuter
//                   is one JSON answer (structured.js askJson). Tests use mocklab.js instead: no model is called.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from '../settings.js';
import { safeEnv } from '../tools.js';
import { detect, Worktrees, cleanupRecorded, removeWorktree } from '../orchestrator/worktree.js';
import { extractJson, askJson, WRITE_TOOLS as STRUCTURED_WRITE_TOOLS } from '../orchestrator/structured.js';
import { runCompletion } from '../agent.js';
import { applyPatch, maskText } from './report.js';
import { formatPriorPitfallsBlock } from './meta.js';
import { LabError, relInside } from './scope.js';
import { commandRefusal, normalizeExpectExit } from './evaluator.js';
import { REFUTE_SCHEMA } from './refuter.js';
import { askChanged, writesNothingCommand } from '../approvals.js';
import { outcomeGuard } from '../outcome.js';
import { auditDefenseLines } from '../audit-guard.js';

export const LAB_WORKTREES = path.join(DATA_DIR, 'worktrees');
export const DIVERGE_LENSES = ['leap', 'deep', 'test'];
export const ALL_LENSES = ['leap', 'attack', 'deep', 'invent', 'test', 'check', 'lit'];
export const LOCAL_LENSES = new Set(['leap', 'lit']);
const WIN = process.platform === 'win32';
const SKIP = new Set(['.git', 'node_modules']);
const HASH_MAX_FILES = 5000; // Match hashTarget in scope.js.
const execGitFile = promisify(execFile);
const COPY_MAX_FILES = 20000;
const COPY_MAX_BYTES = 300 * 1024 * 1024;
const PATCH_MAX_BYTES = 4 * 1024 * 1024;
const BASE_CHECK_MAX_BYTES = 16 * 1024 * 1024;
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const slash = (p) => String(p).replace(/\\/g, '/');
const normRel = (r) => (WIN ? String(r).toLowerCase() : String(r));
export const CONFIRM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['confirmed', 'reason'],
  properties: {
    confirmed: { type: 'boolean' },
    reason: { type: 'string' },
    narrowedRepro: { type: ['string', 'null'] },
    narrowedExpect: { type: ['string', 'null'] },
    narrowedExpectExit: { type: ['integer', 'string', 'null'] },
  },
};

export const LENSES = {
  leap: 'LEAP lens: leave the obvious path. Propose a different architecture, algorithm or attack class than the usual one, then try it.',
  deep: 'DEEP lens: pick the single most promising place and go deep: trace the code, boundary conditions, concurrency and edge cases precisely.',
  test: 'TEST lens: work from measurement. Write the smallest reproduction, test or micro benchmark first, then change what the numbers point at.',
  attack: 'ATTACK lens: look for counterexamples and ways the claim breaks.',
  invent: 'INVENT/DESIGN lens: synthesize a compound chain from verified findings (audit) or cross over the strongest ideas from prior branches into a better design (optimize).',
  check: 'CHECK lens: audit for specification violations, edge-case regressions, hidden side effects, or shortcuts that game tests or benchmarks.',
  lit: 'LIT lens: cross-check hypotheses against the Reference Vault and repository docs to filter out documented intended behaviour and duplicates, and target unexplored surfaces.',
};

// the folder walk of a copy: relative paths of regular files (no .git, no node_modules, no links)
function walk(root, rel = '', out = [], stats = { files: 0, bytes: 0 }) {
  let entries = [];
  try {
    entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (SKIP.has(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, r, out, stats);
    else if (e.isFile()) {
      stats.files++;
      try {
        stats.bytes += fs.statSync(path.join(root, r)).size;
      } catch {
        /* gone */
      }
      if (stats.files > COPY_MAX_FILES || stats.bytes > COPY_MAX_BYTES) throw new LabError('tooBig', { files: COPY_MAX_FILES, mb: Math.round(COPY_MAX_BYTES / 1048576) });
      out.push(r);
    }
  }
  return out;
}

function copyTree(src, dst) {
  const files = walk(src);
  fs.mkdirSync(dst, { recursive: true });
  for (const r of files) {
    const to = path.join(dst, r);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(src, r), to);
  }
  return files;
}

const hashOf = (abs) => {
  // Copy-mode change detection runs before the patch size check.
  let fd;
  try {
    fd = fs.openSync(abs, 'r');
    const hash = crypto.createHash('sha256');
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let n;
    while ((n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) hash.update(chunk.subarray(0, n));
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
};

function sameContentAllowingEol(a, b) {
  if (a.equals(b)) return true;
  if (a.includes(0) || b.includes(0)) return false;
  // Compare bytes directly so invalid UTF-8 sequences stay distinct.
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === 13 && a[i + 1] === 10) i++;
    if (b[j] === 13 && b[j + 1] === 10) j++;
    if (a[i++] !== b[j++]) return false;
  }
  return i === a.length && j === b.length;
}

// Git status can omit ignored files and edits to paths with index flags.
export function sameImmutableTree(b0Abs, wsAbs) {
  let files = 0;
  let bytes = 0;
  const names = (dir) => fs.readdirSync(dir).filter((name) => !SKIP.has(name)).sort();
  function compare(a, b) {
    const left = fs.lstatSync(a);
    const right = fs.lstatSync(b);
    if (left.isSymbolicLink() && right.isSymbolicLink()) {
      return fs.readlinkSync(a, 'buffer').equals(fs.readlinkSync(b, 'buffer'));
    }
    if (left.isDirectory() && right.isDirectory()) {
      const entries = names(a);
      const other = names(b);
      if (entries.length !== other.length || entries.some((name, i) => name !== other[i])) return false;
      return entries.every((name) => compare(path.join(a, name), path.join(b, name)));
    }
    if (!left.isFile() || !right.isFile() || ++files > HASH_MAX_FILES) return false;
    if (bytes + left.size + right.size > COPY_MAX_BYTES) return false;
    const aBuf = fs.readFileSync(a);
    if (bytes + aBuf.length + right.size > COPY_MAX_BYTES) return false;
    const bBuf = fs.readFileSync(b);
    bytes += aBuf.length + bBuf.length;
    return bytes <= COPY_MAX_BYTES && sameContentAllowingEol(aBuf, bBuf);
  }
  try {
    return compare(b0Abs, wsAbs);
  } catch {
    return false;
  }
}

function conflict() {
  throw new LabError('adoptConflict', { files: 'LAB patch' }, 409);
}

// Check every component before writing. A copy omits links, so check its source too.
function checkPath(root, rel, directory = false) {
  if (typeof rel !== 'string' || /[\\:\0]/.test(rel) || relInside(root, rel) !== rel) conflict();
  if (!fs.lstatSync(root).isDirectory()) conflict();
  const target = path.join(root, rel);
  let cur = root;
  for (const part of rel.split('/')) {
    if (!part || /[. ]$/.test(part) || /^(?:\.git|git~1)$/i.test(part)) conflict();
    cur = path.join(cur, part);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isSymbolicLink()) conflict();
    if (directory || cur !== target) {
      if (!st.isDirectory()) conflict();
    } else if (!st.isFile() || st.nlink > 1) conflict();
  }
}

export function applyWinner({ patch, workspace, immutablePaths = [], copySource = null, gitSeedWorktree = false }) {
  if (patch?.cut || !Array.isArray(patch?.files) || !patch.files.length) conflict();
  const seen = new Set();
  const remaining = [];
  const expected = new Map();
  for (const f of patch.files) {
    checkPath(workspace, f.rel);
    if (copySource) checkPath(copySource, f.rel);
    const key = normRel(f.rel);
    if (seen.has(key) || immutablePaths.some((p) => {
      const frozen = normRel(slash(p));
      return key === frozen || key.startsWith(frozen + '/') || frozen.startsWith(key + '/');
    })) conflict();
    seen.add(key);
    if (!['A', 'M', 'D'].includes(f.status) || (f.status === 'A' ? f.baseHash !== null : !/^[a-f0-9]{64}$/.test(f.baseHash))) conflict();
    const buf = f.status === 'D' ? null : Buffer.from(f.content, 'base64');
    const after = buf ? sha(buf) : null;
    if ((buf && buf.toString('base64') !== f.content) || (f.afterHash !== undefined && f.afterHash !== after)) conflict();
    const abs = path.join(workspace, f.rel);
    expected.set(abs, after);
    if (gitSeedWorktree) {
      // Only a fresh checkout of the recorded commit may have different EOL
      // bytes. Recheck its own bytes at write time without changing the patch.
      const st = fs.lstatSync(abs, { throwIfNoEntry: false });
      if (f.status === 'A' ? !!st : !st?.isFile()) conflict();
      const baseHash = st ? hashOf(abs) : null;
      if (st && !baseHash) conflict();
      remaining.push({ ...f, baseHash });
    } else if (!copySource || hashOf(abs) !== after) remaining.push(f);
  }
  if (remaining.length && applyPatch({ patch: { files: remaining }, workspace, immutablePaths }).status !== 'applied') conflict();
  for (const [abs, digest] of expected) if (hashOf(abs) !== digest) conflict();
  return { status: 'applied', files: patch.files.map((f) => f.rel) };
}

export class BranchPlace {
  // runId: the LAB run; workspace: the user's folder; runDir: DATA_DIR/lab/runs/<id>; gate: tracks every place
  constructor({ runId, workspace, runDir, gate, seedPatch, immutablePaths = [], onSeedOpen }) {
    this.runId = runId;
    this.workspace = workspace;
    this.runDir = runDir;
    this.gate = gate;
    this.seedPatch = seedPatch;
    this.immutablePaths = immutablePaths;
    this.onSeedOpen = onSeedOpen;
    this.patchDigests = new Map();
    this.root = path.join(LAB_WORKTREES, `lab-${runId}`);
    this.open_ = new Map(); // name → { path, root }
    this.record = { worktrees: [], branches: [], junctions: [] };
    this.mode = null;
  }

  async prepare() {
    const iso = await detect(this.workspace);
    if (iso.repo && iso.baseCommit) {
      this.mode = 'git';
      this.repo = iso.repo;
      this.sub = iso.sub || '';
      this.headCommit = iso.baseCommit;
      this.base = iso.baseCommit;
      this.dirty = iso.dirty || [];
      this.wt = new Worktrees({ repo: iso.repo, runId: `lab-${this.runId}`, record: this.record });
      if (this.seedPatch) await this.seedGit();
      this.startDirty = await this.changedPaths();
      if (!this.startDirty) conflict();
      this.wt.links = ['node_modules'];
    } else {
      this.mode = 'copy';
      this.base = path.join(this.root, '_base');
      this.gate.trackPlace(this.base);
      copyTree(this.workspace, this.base);
      if (this.seedPatch) applyWinner({ patch: this.seedPatch, workspace: this.base, copySource: this.workspace, immutablePaths: this.immutablePaths });
    }
    return this;
  }

  // An adopted seed may already be in the working tree. The index must still
  // match the original HEAD. Let Git handle checkout filters and line endings.
  async changedPaths(repoPaths = []) {
    const changed = new Set();
    for (const [flags, ref] of [[[], this.base], [['--cached'], this.headCommit]]) {
      const result = await this.wt.g(['--literal-pathspecs', 'diff', ...flags, '--no-ext-diff', '--name-only', '-z', ref, '--', ...repoPaths]);
      if (result.code !== 0) return null;
      for (const rel of result.stdout.split('\0')) if (rel) changed.add(normRel(rel));
    }
    return changed;
  }

  async readBaseBlob(repoRel, maxBytes = BASE_CHECK_MAX_BYTES) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > BASE_CHECK_MAX_BYTES) return null;
    try {
      const tree = await this.wt.g(['--literal-pathspecs', 'ls-tree', '-l', '-z', this.base, '--', repoRel]);
      if (tree.code !== 0) return null;
      const entry = /^(?:100644|100755) blob ([0-9a-f]{40}|[0-9a-f]{64}) +(\d+)\t([^\0]+)\0$/.exec(tree.stdout);
      if (!entry || entry[3] !== repoRel) return null;
      const size = Number(entry[2]);
      if (size > maxBytes) return null;
      // Worktrees.g decodes stdout as text. Keep the original blob bytes here.
      const { stdout } = await execGitFile('git', ['-c', 'core.quotepath=off', '-c', 'core.longpaths=true', 'cat-file', 'blob', entry[1]], {
        cwd: this.repo, encoding: 'buffer', windowsHide: true, maxBuffer: maxBytes + 1024,
        env: { ...safeEnv(), GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no', GIT_OPTIONAL_LOCKS: '0' },
      });
      return stdout.length === size ? stdout : null;
    } catch {
      return null;
    }
  }

  async gitBaseHashes(changes) {
    const paths = changes.map(({ rel }) => slash(path.join(this.sub, rel)));
    // Snapshot before awaiting Git. An edit during the checks must never become
    // the expected content for adoption. applyPatch checks these hashes again.
    const hashes = changes.map(() => 'dirty');
    const snapshots = [];
    let snapBytes = 0;
    for (const { rel, status } of changes) {
      try {
        const abs = path.join(this.workspace, rel);
        const st = fs.lstatSync(abs, { throwIfNoEntry: false });
        let buf = null;
        if (status !== 'A' && st?.isFile() && !st.isSymbolicLink()) {
          if (!(st.size >= 0 && snapBytes + st.size <= BASE_CHECK_MAX_BYTES)) return { hashes, cut: true };
          buf = fs.readFileSync(abs);
          if (snapBytes + buf.length > BASE_CHECK_MAX_BYTES) return { hashes, cut: true };
          snapBytes += buf.length;
        }
        snapshots.push({ st, buf });
      } catch {
        snapshots.push(null);
      }
    }
    const index = await this.wt.g(['--literal-pathspecs', 'ls-files', '-v', '-z', '--', ...paths]);
    if (index.code !== 0) return { hashes, cut: true };
    const flagged = new Set();
    for (const entry of index.stdout.split('\0')) {
      if (!entry) continue;
      if (entry[1] !== ' ') return { hashes, cut: true };
      if (entry[0] !== 'H') flagged.add(normRel(entry.slice(2)));
    }
    const live = await this.changedPaths(paths);
    if (!live) return { hashes, cut: true };
    // Workspace snapshots and Git blobs share one cumulative read budget.
    let remaining = BASE_CHECK_MAX_BYTES - snapBytes;
    for (const [i, repoRel] of paths.entries()) {
      const key = normRel(repoRel);
      const snapshot = snapshots[i];
      if (!snapshot) continue;
      try {
        if (flagged.has(key) || this.startDirty.has(key) || live.has(key)) continue;
        if (changes[i].status === 'A') {
          if (!snapshot.st) hashes[i] = null;
        } else if (snapshot.buf) {
          const blob = await this.readBaseBlob(repoRel, remaining);
          if (!blob || blob.length > remaining) return { hashes, cut: true };
          remaining -= blob.length;
          if (sameContentAllowingEol(blob, snapshot.buf)) hashes[i] = sha(snapshot.buf);
        }
      } finally {
        snapshot.buf = null;
      }
    }
    return { hashes, cut: false };
  }

  async seedGit() {
    if (!this.seedPatch.baseCommit || this.seedPatch.baseCommit !== this.base) conflict();
    try {
      const temp = await this.open('_seed');
      this.onSeedOpen?.();
      if (this.sub) checkPath(temp.path, slash(this.sub), true);
      const { files } = applyWinner({ patch: this.seedPatch, workspace: temp.root, immutablePaths: this.immutablePaths, gitSeedWorktree: true });
      const opts = ['-c', 'core.hooksPath=' + path.join(this.runDir, 'no-hooks')];
      if ((await this.wt.g([...opts, '--literal-pathspecs', 'add', '--', ...files], temp.root)).code) conflict();
      if ((await this.wt.g([...opts, ...this.wt.ident('LAB seed'), 'commit', '-q', '-m', 'LAB seed'], temp.path)).code) conflict();
      const commit = await this.wt.sha(`crunch-code/lab-${this.runId}/_seed`);
      if (!commit || commit === this.base) conflict();
      this.base = commit;
    } finally {
      await this.close('_seed');
    }
  }

  // name: the branch id (g1-b2) → { path (the branch's work folder), name }
  async open(name) {
    let wtPath;
    if (this.mode === 'git') {
      const r = await this.wt.addBranch({ name, base: this.base, who: `LAB ${name}` });
      wtPath = r.path;
    } else {
      wtPath = path.join(this.root, name);
      copyTree(this.base, wtPath);
    }
    this.gate.trackPlace(wtPath);
    const root = this.mode === 'git' && this.sub ? path.join(wtPath, this.sub) : wtPath;
    this.open_.set(name, { path: wtPath, root });
    return { name, path: wtPath, root };
  }

  rootOf(name) {
    const o = this.open_.get(name);
    return o ? o.root : null;
  }

  // the branch's change, kept in the run's folder so it can be adopted after its place is gone
  // → { files: [{ rel, status, bytes }], stat } (rel: relative to the user's work folder)
  async collect(name) {
    const o = this.open_.get(name);
    if (!o) return { files: [], stat: '' };
    const changes = []; // { rel, status }
    if (this.mode === 'git') {
      const c = await this.wt.commit(o.path, `LAB ${name}`, `LAB ${name}`);
      if (c.committed) {
        const ns = await this.wt.nameStatus(this.base, c.sha);
        for (const line of ns.split(/\r?\n/).filter(Boolean)) {
          const [st, ...rest] = line.split('\t');
          const file = rest[rest.length - 1];
          const rel = this.sub ? path.relative(this.sub, file) : file;
          if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../')) continue;
          if (st.startsWith('R')) {
            const oldRel = this.sub ? path.relative(this.sub, rest[0]) : rest[0];
            if (oldRel && oldRel !== '..' && !oldRel.startsWith(`..${path.sep}`) && !oldRel.startsWith('../')) changes.push({ rel: slash(oldRel), status: 'D' });
          }
          changes.push({ rel: slash(rel), status: st[0] === 'D' ? 'D' : st[0] === 'A' || st[0] === 'R' || st[0] === 'C' ? 'A' : 'M' });
        }
      }
    } else {
      const before = new Set(walk(this.base));
      const after = new Set(walk(o.root));
      for (const rel of after) {
        if (!before.has(rel)) changes.push({ rel, status: 'A' });
        else if (hashOf(path.join(this.base, rel)) !== hashOf(path.join(o.root, rel))) changes.push({ rel, status: 'M' });
      }
      for (const rel of before) if (!after.has(rel)) changes.push({ rel, status: 'D' });
    }
    const baseCheck = this.mode === 'git' && changes.length ? await this.gitBaseHashes(changes) : null;
    const patch = { name, mode: this.mode, files: [] };
    if (this.mode === 'git') patch.baseCommit = this.base;
    if (baseCheck?.cut) patch.cut = true;
    let bytes = 0;
    for (const [i, ch] of changes.entries()) {
      if (patch.cut) break;
      const abs = path.join(o.root, ch.rel);
      const baseHash = baseCheck ? baseCheck.hashes[i] : hashOf(path.join(this.base, ch.rel));
      const entry = { rel: ch.rel, status: ch.status, baseHash };
      if (ch.status !== 'D') {
        let buf;
        try {
          // refuse symlinks and paths resolving outside the branch root (no symlink exfiltration into patches)
          const lst = fs.lstatSync(abs);
          if (lst.isSymbolicLink() || !lst.isFile()) continue;
          if (lst.size > PATCH_MAX_BYTES || bytes + lst.size > PATCH_MAX_BYTES) {
            patch.cut = true;
            break;
          }
          const realRoot = fs.realpathSync(o.root);
          const realAbs = fs.realpathSync(abs);
          if (!relInside(realRoot, realAbs)) continue;
          buf = fs.readFileSync(abs);
        } catch {
          continue;
        }
        if (bytes + buf.length > PATCH_MAX_BYTES) {
          patch.cut = true;
          break;
        }
        bytes += buf.length;
        entry.content = buf.toString('base64');
        entry.afterHash = sha(buf);
        entry.bytes = buf.length;
      }
      patch.files.push(entry);
    }
    fs.mkdirSync(path.join(this.runDir, 'patches'), { recursive: true });
    const data = JSON.stringify(patch);
    fs.writeFileSync(path.join(this.runDir, 'patches', `${name}.json`), data);
    this.patchDigests.set(name, sha(data));
    return { files: patch.files.map((f) => ({ rel: f.rel, status: f.status, bytes: f.bytes || 0 })), cut: !!patch.cut };
  }

  async close(name) {
    const o = this.open_.get(name);
    if (!o) return;
    this.open_.delete(name);
    if (this.mode === 'git') {
      await removeWorktree(this.repo, o.path);
      this.record.worktrees = this.record.worktrees.filter((w) => w !== o.path);
    } else {
      try {
        fs.rmSync(o.path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      } catch {
        /* checked below */
      }
    }
    if (!fs.existsSync(o.path)) this.gate.releasePlace(o.path);
  }

  // every place and every branch this run made goes (the patches stay in the run's folder)
  async closeAll() {
    for (const name of [...this.open_.keys()]) await this.close(name);
    if (this.mode === 'git' && this.wt) {
      await this.wt.removeAll();
      await this.wt.deleteBranches();
    }
    if (this.mode === 'copy') {
      try {
        fs.rmSync(this.base, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      } catch {
        /* checked below */
      }
      if (!fs.existsSync(this.base)) this.gate.releasePlace(this.base);
    }
    try {
      fs.rmSync(this.root, { recursive: true, force: true });
    } catch {
      /* gone */
    }
    // re-check tracked places under this.root in case wt.removeAll / rmSync cleaned one that close() could not
    const rootPrefix = normRel(path.resolve(this.root));
    for (const p of [...this.gate.places]) {
      const np = normRel(path.resolve(p));
      if ((np === rootPrefix || np.startsWith(`${rootPrefix}${path.sep}`)) && !fs.existsSync(p)) this.gate.releasePlace(p);
    }
  }

  // places still on disk (the test's "no worktree left")
  leftovers() {
    const out = [];
    try {
      for (const d of fs.readdirSync(this.root)) out.push(path.join(this.root, d));
    } catch {
      /* none */
    }
    return out;
  }
}

// after a restart: a LAB run that was cut off leaves no worktree behind
export async function cleanupLabPlaces(record) {
  if (!record || !record.id) return;
  const runId = `lab-${record.id}`;
  await cleanupRecorded({ repo: record.repo || null, record: record.places || { worktrees: [], branches: [], junctions: [] }, runId }).catch(() => {});
  // Generic recovery preserves committed work. The recorded seed is disposable.
  if (record.repo && /^l[0-9a-f]{8}$/.test(record.id)) {
    const branches = (record.places?.branches || []).filter((b) => b.task === '_seed' && b.name === `crunch-code/${runId}/_seed`);
    if (branches.length) await new Worktrees({ repo: record.repo, runId, record: { branches } }).deleteBranches();
  }
  try {
    fs.rmSync(path.join(LAB_WORKTREES, runId), { recursive: true, force: true });
  } catch {
    /* gone */
  }
}

// the prompt of one diverge branch
export function branchPrompt({ goal, track, lens, kind, gen, closedDoors = '', forbidden = [], notes = [], best = null, question = null, vaultBlock = '', findings = [], tasterFeedback = '', priorPitfalls = [], allowedOrigins = [], allowedHttpMethods = [], allowedWindows = [], platform = process.platform }) {
  const L = [
    `You are one branch of a LAB run (generation ${gen}, ${kind}). Several branches with different lenses work on the same goal in separate copies of the project; each result is checked by the harness itself.`,
    LENSES[lens] || LENSES.leap,
    `Goal: ${goal}`,
    `You work only inside your current folder. Never touch port 3939, never read or write Crunch Code's data folder, and never change git history.`,
  ];
  if (track === 'audit' && Array.isArray(allowedOrigins) && allowedOrigins.length) {
    L.push(`Network scope (Allowlist Proxy via HTTP_PROXY / LAB_PROXY_URL): only these origins are permitted: ${allowedOrigins.join(', ')}. Allowed HTTP methods: ${(allowedHttpMethods && allowedHttpMethods.length ? allowedHttpMethods : ['GET', 'HEAD', 'OPTIONS']).join(', ')}. All other hosts, ports (including 3939), or methods are blocked with 403/429.`);
  }
  if (track === 'audit' && Array.isArray(allowedWindows) && allowedWindows.length) {
    L.push(`GUI scope (crunch-mouse): only windows matching [${allowedWindows.join(', ')}] may be assigned or observed. Crunch Code's own window is always refused. Pass sensitive: true on password or private screens.`);
  }
  if (track === 'optimize') {
    L.push('Track OPTIMIZE: change the code in this folder so the benchmark score improves while the tests still pass. The harness runs the tests and the benchmark itself; numbers you report are not used. Never change the test or benchmark files: a branch that does is disqualified.');
    if (best != null) L.push(`The best measured score so far: ${best}.`);
  } else {
    L.push('Track AUDIT: find a real defect and provide a self-contained reproduction command the harness can run from this folder. A claim without a harness-runnable command is never accepted.');
    L.push(
      platform === 'win32'
        ? 'Runtime OS: Windows (cmd.exe, UTF-8). Avoid POSIX-only tools (grep/sed/awk/single-quoted args); use cross-platform `node poc.js` or `node -e "..."`.'
        : `Runtime OS: ${platform}. Prefer cross-platform \`node poc.js\` or \`node -e "..."\`.`,
    );
    L.push(
      'Reproduction contract: set "expect" to a short, exact literal substring printed by your command (no explanations or parenthetical notes). For defects that exit 0 on reproduction, use "expectExit": 0 (default) and print a fixed marker. For uncaught crashes or non-zero failures, set "expectExit": "nonzero" and put the exact error text (e.g. "RangeError: Invalid string length") in "expect".',
    );
    L.push(['## Audit Defense (default)', ...auditDefenseLines({ kind: 'lab-audit' }).map((line) => `- ${line}`)].join('\n'));
  }
  if (question) {
    const qLines = [
      `## Assigned Problem Swarm question (${question.id}, operator: ${question.operator || 'seed'})`,
      `Title: ${question.title}`,
      ...(question.targetSurface ? [`Target surface: ${question.targetSurface}`] : []),
      ...(question.hypothesisClass ? [`Hypothesis class: ${question.hypothesisClass}`] : []),
      ...(question.prompt ? [question.prompt] : []),
      ...(Array.isArray(question.constraints) && question.constraints.length ? ['Constraints from prior generations:', ...question.constraints.map((c) => `- ${c}`)] : []),
    ];
    L.push(qLines.join('\n'));
  }
  if (findings.length) {
    const isChainRole = lens === 'invent' || kind === 'chain' || kind === 'crossover';
    const head = track === 'optimize'
      ? (isChainRole ? '## Verified findings so far (use as building blocks for crossover — do not repeat the same change)' : '## Already Verified changes so far (do not repeat the same change)')
      : isChainRole
        ? '## Already Verified findings (do NOT re-report the same root cause; use only as building blocks for a compound chain or target a different defect)'
        : '## Already Verified findings (do NOT re-report the same root cause)';
    const rule = track === 'optimize'
      ? 'Do not submit the exact same change as any verified item below; build a distinct improvement or combine mechanisms.'
      : 'Do not re-report a defect with the same root cause as any verified finding below, even with different wording or in another language. Target a different file, function, or defect class, or chain multiple verified findings into a higher-impact compound defect (with chainedFrom).';
    L.push([
      head,
      rule,
      ...findings.slice(-8).map((f) => `- ${f.id}: ${f.title}${f.targetSurface ? ` (${f.targetSurface})` : ''}${f.approachTag ? ` [${f.approachTag}]` : ''}`),
    ].join('\n'));
  }
  if (tasterFeedback && String(tasterFeedback).trim()) {
    L.push(`## Taster Feedback (abstract direction from previous generation)\n${maskText(String(tasterFeedback).trim())}`);
  }
  if (vaultBlock) L.push(vaultBlock);
  if (kind === 'escape' && forbidden.length) L.push('## Forbidden (ESCAPE branch: these approaches and surfaces were tried and failed — choose something else)', ...forbidden.map((f) => `- ${f}`));
  if (gen === 1 && Array.isArray(priorPitfalls) && priorPitfalls.length) {
    const pitBlock = formatPriorPitfallsBlock(priorPitfalls);
    if (pitBlock) L.push(pitBlock);
  }
  if (closedDoors) L.push(closedDoors);
  if (notes.length) L.push('## Notes from the user for this generation', ...notes.map((n) => `- ${n}`));
  L.push(
    '## When you are done',
    'End your answer with one JSON object (a ```json block):',
    track === 'optimize'
      ? '{"title": "...", "summary": "what you changed and why", "approachTag": "short-kebab-tag", "targetSurface": "file or function"}'
      : '{"title": "...", "summary": "...", "severity": "low|medium|high|critical", "approachTag": "short-kebab-tag", "targetSurface": "file, endpoint or function", "repro": "the command", "expect": "exact literal substring in output", "expectExit": 0, "chainedFrom": ["F-001"]}',
  );
  return L.join('\n\n');
}

// a claim from a branch's last answer (null when there is none)
export function claimOf(text) {
  const v = extractJson(text);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const s = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '');
  const chainedFrom = Array.isArray(v.chainedFrom) ? v.chainedFrom.filter((x) => typeof x === 'string' && /^F-\d+$/.test(x)).slice(0, 6) : [];
  const expectExit = normalizeExpectExit(v.expectExit);
  return { title: s(v.title, 200), summary: s(v.summary, 2000), severity: s(v.severity, 20), approachTag: s(v.approachTag, 80), targetSurface: s(v.targetSurface, 200), repro: s(v.repro, 2000), expect: s(v.expect, 500), ...(expectExit !== 0 ? { expectExit } : {}), ...(chainedFrom.length ? { chainedFrom } : {}) };
}

const LAB_RULES = 'You are a branch of a Crunch Code LAB run. Work only in the current folder. The harness verifies everything you claim by running commands itself.';
const CMD_TOOLS = new Set(['run_command', 'Bash', 'PowerShell', 'shell']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'write_file', 'edit_file', 'apply_patch', 'delete_file', 'move_file']);

function extractAssistantText(messages) {
  return (messages || [])
    .filter((m) => m && m.role === 'assistant')
    .map((m) => {
      if (typeof m.content === 'string') return m.content;
      if (Array.isArray(m.content)) return m.content.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

// wrap parent session's approve with a LAB branch fence: never allow data-folder full access, block commands violating
// scope/fence, and block writes to protected immutablePaths or outside the branch folder. Scopes approval IDs per
// run+branch, attaches a LAB branch note, forwards approval.* events to the parent session emit, and links abort signal.
export function branchApprove(
  baseApprove,
  {
    root,
    contract,
    repo = null,
    runId = '',
    branchId = '',
    sessionId = '',
    emit = null,
    signal = null,
    mode = null,
    watched = false,
    outcome = null,
    onApproval = null,
  } = {},
) {
  const imm = (contract && contract.immutablePaths) || [];
  const liveMode = () => {
    if (typeof mode === 'function') return mode();
    if (baseApprove && typeof baseApprove.mode === 'function') return baseApprove.mode();
    return 'ask';
  };
  const label = branchId ? `LAB ${branchId}` : runId ? `LAB ${runId}` : '';
  const prefix = [runId, branchId].filter(Boolean).join('.');
  const scopeId = (rawId) => {
    if (!prefix) return rawId;
    const base = rawId != null && String(rawId) !== '' ? String(rawId) : 'req';
    return `${prefix}.${base}`;
  };
  const forwardEmit = (oEmit) => (ev) => {
    if (!ev) return;
    const e = {
      ...ev,
      ...(branchId ? { branch: branchId } : {}),
      ...(runId ? { run: runId } : {}),
      ...(ev.type === 'approval.request' && label && !ev.note ? { note: label } : {}),
    };
    if (typeof onApproval === 'function') onApproval(e);
    if (typeof emit === 'function') emit(e);
    else if (typeof oEmit === 'function') oEmit(e);
  };
  const refuse = (opts) => {
    if (!opts || !contract) return null;
    const d = opts.details || {};
    const op = d.op && typeof d.op === 'object' ? d.op : null;
    if (CMD_TOOLS.has(opts.tool)) {
      const cmd = (op && op.command) || d.command || d.target || '';
      const bad = commandRefusal(cmd, { root, contract, repo });
      if (bad) return { code: bad.code || 'command', text: `LAB refused command: ${bad.why || bad.code}` };
    } else if (WRITE_TOOLS.has(opts.tool)) {
      const rawPaths =
        (op && Array.isArray(op.paths) && op.paths.length && op.paths) ||
        (Array.isArray(d.paths) && d.paths.length && d.paths) ||
        (d.path ? [d.path] : d.target ? [d.target] : []);
      const baseCwd = (op && op.cwd) || root;
      for (const p of rawPaths) {
        if (typeof p !== 'string' || !p.trim()) continue;
        const abs = path.resolve(baseCwd, p);
        const rel = relInside(root, abs);
        if (!rel) return { code: 'outside', text: `LAB refused write to protected or out-of-branch path: ${p}` };
        const nr = normRel(rel);
        const hitImm = imm.some((im) => {
          const ni = normRel(im);
          return nr === ni || nr.startsWith(`${ni}/`) || ni.startsWith(`${nr}/`);
        });
        if (hitImm) return { code: 'immutable', text: `LAB refused write to protected or out-of-branch path: ${p}` };
      }
    }
    return null;
  };
  let lastRefusal = null;
  const emitRefusal = (o, ref) => {
    const raw = o || {};
    const d = raw.details || {};
    const op = d.op && typeof d.op === 'object' ? d.op : null;
    const rawTarget = (op && op.command) || d.command || d.target || d.path || (Array.isArray(d.paths) ? d.paths[0] : '') || '';
    lastRefusal = {
      code: ref.code || 'scope',
      why: maskText(ref.text || `LAB refused ${raw.tool || 'action'}`).slice(0, 240),
      tool: raw.tool || '',
      target: maskText(rawTarget).slice(0, 180),
    };
    if (typeof raw.onBlocked === 'function') raw.onBlocked(ref.text, d);
    const sid = scopeId(raw.id);
    const eventId = sessionId ? `${sessionId}:${sid || 'refused'}` : String(sid || 'refused');
    const note = [label, d.note].filter(Boolean).join(' · ');
    forwardEmit(raw.emit)({
      type: 'approval.auto',
      id: eventId,
      tool: raw.tool || '',
      reason: `lab:${ref.code}`,
      mode: liveMode(),
      decision: 'deny',
      target: d.target || '',
      ...(note ? { note } : {}),
    });
  };
  const isWatched = !!(watched || outcome);
  const withArgs = (o, call) => {
    const raw = o || {};
    const id = scopeId(raw.id);
    const note = [label, raw.details && raw.details.note].filter(Boolean).join(' · ');
    const details = note ? { ...(raw.details || {}), note } : raw.details || {};
    const fe = forwardEmit(raw.emit);
    const sigA = raw.signal || null;
    const sigB = signal || null;
    let combined = sigA || sigB;
    let cleanup = null;
    if (sigA && sigB && sigA !== sigB) {
      if (sigA.aborted) combined = sigA;
      else if (sigB.aborted) combined = sigB;
      else {
        const ac = new AbortController();
        const onAbort = () => ac.abort();
        sigA.addEventListener('abort', onAbort, { once: true });
        sigB.addEventListener('abort', onAbort, { once: true });
        combined = ac.signal;
        cleanup = () => {
          sigA.removeEventListener('abort', onAbort);
          sigB.removeEventListener('abort', onAbort);
        };
      }
    }
    const next = {
      ...raw,
      ...(id !== undefined ? { id } : {}),
      ...(sessionId ? { scope: sessionId } : {}),
      ...(typeof mode === 'function' ? { mode: mode() } : {}),
      ...(combined ? { signal: combined } : {}),
      details,
      emit: fe,
      ...(isWatched ? { watched: true } : {}),
    };
    const p = Promise.resolve(call(next));
    return cleanup ? p.finally(cleanup) : p;
  };
  const fn = async (opts) => {
    const ref = refuse(opts);
    if (ref) {
      emitRefusal(opts, ref);
      return 'deny';
    }
    const dec = typeof baseApprove === 'function' ? await withArgs(opts, (next) => baseApprove(next)) : 'deny';
    if (dec === 'allow') lastRefusal = null;
    return dec;
  };
  fn.check = async (opts) => {
    const ref = refuse(opts);
    if (ref) {
      emitRefusal(opts, ref);
      return 'deny';
    }
    const dec = baseApprove && typeof baseApprove.check === 'function'
      ? await withArgs(opts, (next) => baseApprove.check(next))
      : 'allow';
    if (dec === 'allow') lastRefusal = null;
    return dec;
  };
  if (outcome) fn.outcome = outcome;
  fn.lastRefusal = () => lastRefusal;
  fn.full = () => false; // never let a LAB branch reach Crunch Code's data folder
  fn.mode = liveMode;
  return fn;
}

// the real driver. runner: index.js runTurn; settings: the model registry; harnesses: for askJson; approve: the
// turn's approvals; mode(): the session's permission; emit: the parent session's emit (receives approval.* events);
// sessionId; onEvent(branchId, ev): a branch's events (kept short, updates LabRun progress)
export function modelDriver({ runner, settings, harnesses, approve, mode, emit = null, sessionId = null, onEvent = () => {} }) {
  return {
    async diverge({ runId = '', branch, prompt, root, signal, contract, repo, env = null, onGuiScreenshot = null, onGuiScopeDenied = null, onGuiUiTree = null }) {
      const model = settings.resolve(branch.modelRef);
      if (!model) throw new Error(`unknown model ${branch.modelRef}`);
      let text = '';
      const label = branch && branch.id ? `LAB ${branch.id}` : runId ? `LAB ${runId}` : '';
      const approvalEmit = (ev) => {
        if (!ev) return;
        const e = {
          ...ev,
          ...(branch && branch.id ? { branch: branch.id } : {}),
          ...(runId ? { run: runId } : {}),
          ...(ev.type === 'approval.request' && label && !ev.note ? { note: label } : {}),
        };
        onEvent(branch.id, e);
        if (typeof emit === 'function') emit(e);
      };
      const branchOutcome = root
        ? outcomeGuard({
            scope: sessionId || '',
            workspace: root,
            scratch: null,
            emit: (ev) => onEvent(branch.id, ev),
            readsOnly: writesNothingCommand,
            askChanged: (o) => {
              const scopedId = [runId, branch.id, o.id].filter(Boolean).join('.');
              return askChanged({
                ...o,
                id: scopedId,
                emit: approvalEmit,
                scope: sessionId || '',
                mode: typeof mode === 'function' ? mode() : 'ask',
                signal: o.signal || signal,
              });
            },
            patrolMs: 0,
          })
        : null;
      const fenced = branchApprove(approve, {
        root,
        contract,
        repo,
        runId,
        branchId: branch.id,
        sessionId: sessionId || '',
        emit,
        signal,
        mode,
        watched: !!branchOutcome,
        outcome: branchOutcome,
        onApproval: (ev) => onEvent(branch.id, ev),
      });
      const allowedWindows = contract && Array.isArray(contract.allowedWindows) ? contract.allowedWindows : [];
      const mouseAllowed = !!(contract && contract.track === 'audit' && contract.mouseAllowed === true && allowedWindows.length > 0);
      try {
        await runner({
          messages: [{ role: 'user', content: prompt }],
          emit: (ev) => {
            if (ev.type === 'turn.end') {
              const final = extractAssistantText(ev.messages);
              if (final) text = final;
            } else if (ev.type === 'text.delta') text += ev.text || '';
            onEvent(branch.id, ev);
          },
          signal,
          approve: fenced,
          workspace: root,
          model,
          effort: null,
          harnessSession: null,
          onHarnessSession: () => {},
          permission: typeof mode === 'function' ? mode() : 'ask',
          maxSteps: 0,
          system: LAB_RULES,
          sessionId,
          watched: !!branchOutcome,
          ...(env && Object.keys(env).length ? { env } : {}),
          labBranch: {
            runId,
            branchId: branch.id,
            mouseAllowed,
            ...(mouseAllowed
              ? {
                  allowedWindows,
                  onScopeDenied: onGuiScopeDenied,
                  onScreenshot: onGuiScreenshot,
                  onUiTree: onGuiUiTree,
                }
              : {}),
          },
          allowMouse: mouseAllowed,
        });
      } finally {
        if (branchOutcome) await branchOutcome.end({ signal }).catch(() => {});
      }
      const denied = fenced.lastRefusal();
      return { text: text.slice(-20000), claim: claimOf(text), ...(denied ? { denied } : {}) };
    },
    async refute({ refuter, prompt, signal, workspace }) {
      const model = settings.resolve(refuter.ref);
      if (!model) throw new Error(`unknown model ${refuter.ref}`);
      const r = await askJsonNoTools({
        harnesses,
        model,
        purpose: 'lab-refute',
        system: REFUTE_SYSTEM,
        prompt,
        schema: REFUTE_SCHEMA,
        signal,
        workspace,
      });
      if (r.value) return r.value;
      return { verdict: 'refuter_error', infraError: true, reason: r.error ? `the refuter failed: ${r.error}` : 'the refuter gave no usable answer' };
    },
    async confirm({ branch, prompt, signal, workspace }) {
      const model = settings.resolve(branch.modelRef);
      if (!model) return { confirmed: false, infraError: true, reason: `confirmation model unavailable: ${branch.modelRef}` };
      const r = await askJsonNoTools({
        harnesses,
        model,
        purpose: 'lab-confirm',
        system: CONFIRM_SYSTEM,
        prompt,
        schema: CONFIRM_SCHEMA,
        signal,
        workspace,
      });
      if (r.value) return r.value;
      return { confirmed: false, infraError: true, reason: r.error ? `confirmation failed: ${r.error}` : 'confirmation gave no usable answer' };
    },
    async chef({ prompt, system, modelRef, signal, workspace }) {
      const model = settings.resolve(modelRef);
      if (!model) throw new Error(`unknown model ${modelRef}`);
      const r = await askTextNoTools({ harnesses, model, system, prompt, signal, workspace, purpose: 'lab-chef' });
      if (r.text) return { text: r.text, dish: r.text };
      throw new Error(r.error || 'chef gave no answer');
    },
    async taster({ prompt, system, modelRef, signal, workspace }) {
      const model = settings.resolve(modelRef);
      if (!model) throw new Error(`unknown model ${modelRef}`);
      const r = await askTextNoTools({ harnesses, model, system, prompt, signal, workspace, purpose: 'lab-taster' });
      if (r.text) return { text: r.text, feedback: r.text };
      throw new Error(r.error || 'taster gave no answer');
    },
  };
}

// Free-form text call with tools disabled + at most one retry if a harness (e.g. ACP) attempts a tool call and fails.
// Does NOT force JSON schema so Chef can output arbitrary non-natural-language flavor representations.
async function askTextNoTools({ harnesses, model, purpose, system, prompt, signal, workspace }) {
  const caps = model.provider === 'harness' && harnesses && typeof harnesses.caps === 'function' ? harnesses.caps(model.harness) : null;
  if (caps && caps.helper === false) return { text: '', error: `${model.providerLabel || model.harness} is not used for helper calls` };
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal && signal.aborted) return { text: '', error: 'aborted' };
    const p = attempt === 0
      ? prompt
      : `${prompt}\n\n## Retry notice\nYour previous attempt failed (${lastError || 'unknown error'}). Do NOT call any tools, shell commands, or file readers. Reply directly with text only.`;
    try {
      if (model.provider === 'mock') {
        return {
          text: purpose === 'lab-chef'
            ? '⟪Δ:0.37 // salt⊗oxide :: [loop→edge→drift]⟫'
            : 'The verification tastes narrow; invert one core assumption and probe a different boundary.',
          error: '',
        };
      }
      if (model.provider === 'harness') {
        let finalText = '';
        let deltaText = '';
        let failed = '';
        await harnesses.runTurn(model.harness, {
          messages: [{ role: 'user', content: p }],
          emit: (ev) => {
            if (ev.type === 'turn.end') {
              const t = extractAssistantText(ev.messages);
              if (t) finalText = t;
            } else if (ev.type === 'text.delta') {
              deltaText += ev.text || '';
            } else if (ev.type === 'error') {
              failed = ev.message || 'harness error';
            }
          },
          signal,
          approve: async () => 'deny',
          workspace,
          model: model.model,
          effort: null,
          appendSystemPrompt: system,
          resume: null,
          onSession: () => {},
          permission: 'ask',
          jsonSchema: null,
          disallowedTools: STRUCTURED_WRITE_TOOLS,
          noTools: true,
        });
        const out = (finalText || deltaText).trim();
        if (out) return { text: out, error: '' };
        lastError = failed || 'empty reply';
      } else {
        const r = await runCompletion({
          config: { apiKey: model.apiKey, baseURL: model.baseURL, model: model.model, vision: false, effort: null },
          messages: [{ role: 'system', content: system }, { role: 'user', content: p }],
          signal,
          json: false,
          onDelta: () => {},
        });
        const out = String((r && r.content) || '').trim();
        if (out) return { text: out, error: '' };
        lastError = 'empty reply';
      }
    } catch (err) {
      lastError = String((err && err.message) || err).slice(0, 200);
      if (signal && signal.aborted) return { text: '', error: 'aborted' };
    }
  }
  return { text: '', error: lastError || 'no usable answer' };
}

const REFUTE_SYSTEM = 'You refute candidates of a LAB run using only the Claim and Evidence provided in the prompt. Do NOT call any tools, shell commands, or file readers. Reply directly with one JSON object only.';
const CONFIRM_SYSTEM = 'You confirm a LAB candidate using only the Claim, Harness evidence, and Refuter verdict provided in the prompt. Do NOT call any tools, shell commands, or file readers. Reply directly with one JSON object only.';

// askJson with noTools + singleAttempt: false; if a harness (e.g. ACP) still tries to call a tool and throws after
// denial, retry at most once with an explicit no-tool reminder (unless aborted).
async function askJsonNoTools({ harnesses, model, purpose, system, prompt, schema, signal, workspace }) {
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal && signal.aborted) return { value: null, error: 'aborted' };
    const p = attempt === 0
      ? prompt
      : `${prompt}\n\n## Retry notice\nYour previous attempt failed (${lastError || 'unknown error'}). Do NOT call any tools, shell commands, or file readers. Reply directly with ONLY one JSON object matching the required schema.`;
    try {
      const r = await askJson({
        deps: { harnesses },
        model,
        purpose,
        system,
        prompt: p,
        schema,
        signal,
        workspace,
        emit: () => {},
        approve: async () => 'deny',
        mockInput: null,
        noTools: true,
        singleAttempt: attempt > 0,
      });
      if (r && r.value) return { value: r.value, error: '' };
      return { value: null, error: (r && Array.isArray(r.errors) && r.errors.length ? r.errors.join('; ') : 'no usable answer').slice(0, 200) };
    } catch (err) {
      lastError = String((err && err.message) || err).slice(0, 200);
      if (signal && signal.aborted) return { value: null, error: 'aborted' };
    }
  }
  return { value: null, error: lastError || 'no usable answer' };
}
