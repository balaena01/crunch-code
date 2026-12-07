// git for the RAID: isolation detection, one worktree per writing task, the private `int`
// worktree where successful branches are merged, and the final merge into the user's folder.
// Rules:
//   - git runs through execFile (never a shell), with GIT_TERMINAL_PROMPT=0, core.quotepath=off and
//     core.longpaths=true. No abort signal is passed: a git command is never cut off half-way.
//   - calls for one repository go through a queue, so parallel workers never race on its locks
//   - worktrees live under DATA_DIR/worktrees/<runId>/<name>; branches crunch-code/<runId>/<name>
//   - only branches this run created (and recorded) are ever deleted
//   - no auto-stash, ever: uncommitted files in the user's folder are left alone; the merge stops
//     when the RAID touched one of them
//   - junctions (linkIgnoredDirs) are unlinked before anything is deleted, so a delete never
//     follows them into the real folder

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { DATA_DIR } from '../settings.js';
import { safeEnv } from '../tools.js';

export const WORKTREES_DIR = path.join(DATA_DIR, 'worktrees');
const MIN_GIT = [2, 20];
const queues = new Map(); // repo → promise chain
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(args, cwd, env = null) {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=off', '-c', 'core.longpaths=true', ...args],
      { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...safeEnv(), GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no', GIT_OPTIONAL_LOCKS: '0', ...(env || {}) } },
      (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 127) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') + (err && !stderr && typeof err.code !== 'number' ? err.message : '') }),
    );
  });
}

// → { code, stdout, stderr }, never rejects; `lock` (the repo root) serialises calls per repo; env: variables to add
// (the Swarm's SAVE POINT: GIT_INDEX_FILE, server/swarm/savepoint.js)
export function git(args, { cwd, lock, env = null } = {}) {
  if (!lock) return run(args, cwd, env);
  const prev = queues.get(lock) || Promise.resolve();
  const job = prev.then(() => run(args, cwd, env));
  queues.set(
    lock,
    job.catch(() => {}),
  );
  return job;
}

const lines = (s) => String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
const slash = (p) => String(p).replace(/\\/g, '/');

// paths with uncommitted changes (tracked or untracked), relative to the repo root
export async function dirtyFiles(repo) {
  const r = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: repo, lock: repo });
  if (r.code) return [];
  const parts = r.stdout.split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    out.push(slash(e.slice(3)));
    if (e[0] === 'R' || e[0] === 'C') i++; // a rename carries its old path next
  }
  return out;
}

// can this folder run writers in parallel worktrees? → isolation 'worktree' or 'serial' + reason
export async function detect(workspace) {
  const serial = (reason, extra = {}) => ({ isolation: 'serial', isolationReason: reason, repo: null, branch: '', baseCommit: null, dirty: [], sub: '', ...extra });
  const v = await git(['--version'], { cwd: workspace });
  if (v.code) return serial('noGit');
  const m = v.stdout.match(/(\d+)\.(\d+)/);
  if (!m || Number(m[1]) < MIN_GIT[0] || (Number(m[1]) === MIN_GIT[0] && Number(m[2]) < MIN_GIT[1])) return serial('oldGit');
  const top = await git(['rev-parse', '--show-toplevel'], { cwd: workspace });
  if (top.code) return serial('notRepo');
  const repo = path.resolve(top.stdout.trim());
  const sub = path.relative(repo, path.resolve(workspace));
  const head = await git(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: repo, lock: repo });
  if (head.code) return serial('unborn', { repo, sub });
  const br = await git(['symbolic-ref', '-q', '--short', 'HEAD'], { cwd: repo, lock: repo });
  const branch = br.code ? '' : br.stdout.trim();
  const dirty = await dirtyFiles(repo);
  const gd = await git(['rev-parse', '--absolute-git-dir'], { cwd: repo, lock: repo });
  const gitDir = gd.code ? path.join(repo, '.git') : path.resolve(gd.stdout.trim());
  const extra = { repo, sub, branch, baseCommit: head.stdout.trim(), dirty, gitDir };
  if (!branch) return serial('detached', extra);
  if (['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((f) => fs.existsSync(path.join(gitDir, f)))) return serial('merging', extra);
  return { isolation: 'worktree', isolationReason: null, ...extra };
}

const CONFLICT_MARK = /^(<{7}|>{7})(\s|$)|^={7}$/m;
export const hasConflictMarkers = (text) => CONFLICT_MARK.test(String(text || ''));

// one run's worktrees and branches in one repository
export class Worktrees {
  // record: { worktrees:[path], branches:[{name, taskId, base}], junctions:[path] } (kept in run.json)
  // linkFrom: where the linked folders are (the repository by default; a Swarm's SAVE POINT: the user's folder, its
  // repository being a bare git folder in DATA_DIR)
  constructor({ repo, runId, record, linkIgnoredDirs = [], hooks = false, linkFrom = null }) {
    this.repo = repo;
    this.runId = runId;
    this.root = path.join(WORKTREES_DIR, runId);
    this.rec = record;
    this.rec.worktrees = this.rec.worktrees || [];
    this.rec.branches = this.rec.branches || [];
    this.rec.junctions = this.rec.junctions || [];
    this.links = linkIgnoredDirs;
    this.hooks = hooks;
    this.linkFrom = linkFrom;
  }

  g(args, cwd = this.repo) {
    return git(args, { cwd, lock: this.repo });
  }

  async sha(ref) {
    const r = await this.g(['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
    return r.code ? null : r.stdout.trim();
  }

  ident(who) {
    return ['-c', `user.name=Crunch Code (${who})`, '-c', 'user.email=crunch-code@localhost', '-c', 'commit.gpgsign=false'];
  }

  // a new branch + worktree for a writing task; extra refs (more writing dependencies) are merged in
  async addBranch({ name, base, merges = [], who = name }) {
    fs.mkdirSync(this.root, { recursive: true });
    const wt = path.join(this.root, name);
    const branch = `crunch-code/${this.runId}/${name}`;
    const baseSha = await this.sha(base);
    if (!baseSha) throw new Error(`git: unknown base ${base}`);
    const r = await this.g(['worktree', 'add', '-b', branch, wt, baseSha]);
    if (r.code) throw new Error(`git worktree add failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    this.rec.worktrees.push(wt);
    this.rec.branches.push({ name: branch, task: name, base: baseSha });
    const notes = await this.mergeExtra(wt, merges, who);
    await this.link(wt);
    return { path: wt, branch, base: baseSha, notes };
  }

  // a detached worktree to read from (a read-only task after writing tasks)
  async addView({ name, base, merges = [] }) {
    fs.mkdirSync(this.root, { recursive: true });
    const wt = path.join(this.root, name);
    const baseSha = await this.sha(base);
    const r = await this.g(['worktree', 'add', '--detach', wt, baseSha || base]);
    if (r.code) throw new Error(`git worktree add failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    this.rec.worktrees.push(wt);
    const notes = await this.mergeExtra(wt, merges, name);
    await this.link(wt);
    return { path: wt, branch: null, base: baseSha, notes };
  }

  async mergeExtra(wt, refs, who) {
    const notes = [];
    for (const ref of refs) {
      const r = await this.merge(wt, ref, `Crunch Code: bring in ${ref}`, who);
      if (!r.ok) {
        await this.abortMerge(wt);
        notes.push(`could not combine ${ref} (conflict in ${r.conflicts.join(', ') || '?'})`);
      }
    }
    return notes;
  }

  // ignored folders such as node_modules are linked from the repository (junctions on Windows)
  async link(wt) {
    for (const name of this.links) {
      const src = path.join(this.linkFrom || this.repo, name);
      const dst = path.join(wt, name);
      try {
        if (!fs.statSync(src).isDirectory() || fs.existsSync(dst)) continue;
      } catch {
        continue;
      }
      // only a folder git ignores: a link to a tracked folder would be committed. Asked as a folder ("name/"): the
      // worktree has no such folder yet, and a .gitignore line "node_modules/" matches only a folder
      const ig = await this.g(['check-ignore', '-q', `${name}/`], wt);
      if (ig.code) continue;
      try {
        fs.symlinkSync(src, dst, 'junction');
        this.rec.junctions.push(dst);
      } catch {
        /* no link: the worker just cannot see that folder */
      }
    }
  }

  // add -A; commit when something changed. → { committed, sha }
  async commit(wt, message, who) {
    await this.g(['add', '-A'], wt);
    const q = await this.g(['diff', '--cached', '--quiet'], wt);
    if (q.code === 0) return { committed: false, sha: null };
    const args = [...this.ident(who), 'commit', '-q', '-m', message];
    if (!this.hooks) args.push('--no-verify'); // scratch branches: the user's hooks run on the final merge
    const r = await this.g(args, wt);
    if (r.code) return { committed: false, sha: null, error: (r.stderr || r.stdout).trim().slice(0, 300) };
    const h = await this.g(['rev-parse', 'HEAD'], wt);
    return { committed: true, sha: h.stdout.trim() };
  }

  async count(base, ref) {
    const r = await this.g(['rev-list', '--count', `${base}..${ref}`]);
    return r.code ? 0 : Number(r.stdout.trim()) || 0;
  }

  async nameStatus(base, ref) {
    const r = await this.g(['diff', '--name-status', `${base}..${ref}`]);
    return r.code ? '' : r.stdout.trim();
  }

  async changedFiles(base, ref) {
    const r = await this.g(['diff', '--name-only', `${base}..${ref}`]);
    return r.code ? [] : lines(r.stdout).map(slash);
  }

  async diffStat(base, ref) {
    const r = await this.g(['diff', '--stat=100', `${base}..${ref}`]);
    return r.code ? '' : r.stdout.trim();
  }

  async diff(base, ref, max = 12 * 1024) {
    const r = await this.g(['diff', `${base}..${ref}`]);
    if (r.code) return '';
    return r.stdout.length > max ? `${r.stdout.slice(0, max)}\n… (diff cut at ${Math.round(max / 1024)} KB)` : r.stdout;
  }

  async deletions(base, ref) {
    const r = await this.g(['diff', '--name-status', '--diff-filter=D', `${base}..${ref}`]);
    return r.code ? 0 : lines(r.stdout).length;
  }

  // merge a ref into the worktree `wt` with a merge commit. → { ok, conflicts }
  async merge(wt, ref, message, who) {
    const args = [...this.ident(who), 'merge', '--no-ff', '--no-edit', '-m', message];
    if (!this.hooks) args.push('--no-verify');
    args.push(ref);
    const r = await this.g(args, wt);
    if (r.code === 0) return { ok: true, conflicts: [] };
    const u = await this.g(['diff', '--name-only', '--diff-filter=U'], wt);
    return { ok: false, conflicts: lines(u.stdout).map(slash), error: (r.stderr || r.stdout).trim().slice(0, 300) };
  }

  async abortMerge(wt) {
    await this.g(['merge', '--abort'], wt);
  }

  // after the integrator: every conflicted file must be free of markers, then the merge commits
  async finishMerge(wt, files, who) {
    for (const f of files) {
      let text = '';
      try {
        text = fs.readFileSync(path.join(wt, f), 'utf8');
      } catch {
        text = '';
      }
      if (hasConflictMarkers(text)) return { ok: false, left: f };
    }
    await this.g(['add', '-A'], wt);
    const args = [...this.ident(who), 'commit', '-q', '--no-edit'];
    if (!this.hooks) args.push('--no-verify');
    const r = await this.g(args, wt);
    return r.code ? { ok: false, error: (r.stderr || r.stdout).trim().slice(0, 300) } : { ok: true };
  }

  // the one merge into the user's folder: --no-ff, the user's own identity (ours only when unset)
  // and hooks. Anything that goes wrong is rolled back with merge --abort.
  async mergeIntoFolder({ ref, message, branch }) {
    const cur = await this.g(['symbolic-ref', '-q', '--short', 'HEAD']);
    if (cur.code || cur.stdout.trim() !== branch) return { status: 'failed', note: `the folder is no longer on ${branch}` };
    const name = await this.g(['config', 'user.name']);
    const mail = await this.g(['config', 'user.email']);
    const ident = [...(name.code ? ['-c', 'user.name=Crunch Code'] : []), ...(mail.code ? ['-c', 'user.email=crunch-code@localhost'] : [])];
    const r = await this.g([...ident, 'merge', '--no-ff', '--no-edit', '-m', message, ref]);
    if (r.code) {
      const u = await this.g(['diff', '--name-only', '--diff-filter=U']);
      const conflicts = lines(u.stdout).map(slash);
      const gd = await this.g(['rev-parse', '--absolute-git-dir']);
      if (!gd.code && fs.existsSync(path.join(gd.stdout.trim(), 'MERGE_HEAD'))) await this.g(['merge', '--abort']);
      return { status: conflicts.length ? 'conflict' : 'failed', conflicts, note: (r.stderr || r.stdout).trim().slice(0, 300) };
    }
    const h = await this.g(['rev-parse', 'HEAD']);
    return { status: 'merged', commit: h.stdout.trim() };
  }

  // ── cleanup ─────────────────────────────────────────────────────────
  async removeAll() {
    unlinkJunctions(this.rec.junctions);
    this.rec.junctions = [];
    for (const wt of this.rec.worktrees.slice().reverse()) await removeWorktree(this.repo, wt);
    this.rec.worktrees = [];
    await this.g(['worktree', 'prune']);
    try {
      fs.rmdirSync(this.root);
    } catch {
      /* not empty or gone */
    }
  }

  // only recorded branches; `keep` names survive
  async deleteBranches(keep = new Set()) {
    for (const b of this.rec.branches) {
      if (keep.has(b.name) || b.deleted) continue;
      const r = await this.g(['branch', '-D', b.name]);
      if (!r.code) b.deleted = true;
    }
  }
}

export function unlinkJunctions(list = []) {
  for (const j of list) {
    try {
      fs.unlinkSync(j);
    } catch {
      try {
        fs.rmdirSync(j);
      } catch {
        /* already gone */
      }
    }
  }
}

// git worktree remove --force, retried (Windows keeps files locked for a moment), then rmSync
export async function removeWorktree(repo, wt) {
  for (let i = 0; i < 3 && fs.existsSync(wt); i++) {
    const r = await git(['worktree', 'remove', '--force', wt], { cwd: repo, lock: repo });
    if (!r.code) break;
    await sleep(250);
  }
  if (fs.existsSync(wt)) {
    try {
      fs.rmSync(wt, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      /* left for the next prune */
    }
  }
}

// after a restart: remove a dead run's worktrees, keep its branches that have commits
export async function cleanupRecorded({ repo, record, runId }) {
  unlinkJunctions(record.junctions || []);
  record.junctions = [];
  const root = path.join(WORKTREES_DIR, runId);
  const listed = new Set(record.worktrees || []);
  try {
    for (const d of fs.readdirSync(root)) listed.add(path.join(root, d));
  } catch {
    /* none */
  }
  if (repo && fs.existsSync(repo)) {
    for (const wt of listed) await removeWorktree(repo, wt);
    await git(['worktree', 'prune'], { cwd: repo, lock: repo });
  } else {
    for (const wt of listed) {
      try {
        fs.rmSync(wt, { recursive: true, force: true });
      } catch {
        /* gone */
      }
    }
  }
  record.worktrees = [];
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* gone */
  }
  const kept = [];
  if (repo && fs.existsSync(repo)) {
    for (const b of record.branches || []) {
      if (b.deleted) continue;
      const c = await git(['rev-list', '--count', `${b.base}..${b.name}`], { cwd: repo, lock: repo });
      const n = c.code ? 0 : Number(c.stdout.trim()) || 0;
      if (n > 0 || c.code) {
        if (!c.code) kept.push(b.name);
        continue;
      }
      const r = await git(['branch', '-D', b.name], { cwd: repo, lock: repo });
      if (!r.code) b.deleted = true;
    }
  }
  return kept;
}
