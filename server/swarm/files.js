// The Swarm's files in a git repository on a branch (GitPlace). Each agent works in its own git worktree under
// DATA_DIR (a branch from the folder's commit); nothing is written into the folder while the Swarm runs.
//   - A task that finishes ok: the files it held are committed in the agent's worktree (only those paths: the index
//     is emptied first and the commit names them), that commit is cherry-picked onto the shared branch.
//   - A task that fails, is released or is taken back: its files go back to the agent's last commit.
//   - Reading the board, starting a task and taking paths bring the shared branch into the agent's worktree.
//   - At the end the shared branch is merged into the folder with one --no-ff merge (after the MERGE TITAN), unless
//     the folder has uncommitted changes in a file the Swarm changed.
// git runs through execFile (worktree.js), never a shell.
import fs from 'node:fs';
import path from 'node:path';
import { Worktrees, dirtyFiles, cleanupRecorded, removeWorktree, unlinkJunctions } from '../orchestrator/worktree.js';
import { SWARM_RUNS_DIR, writeSwarmRecord } from './events.js';
import { recoverBackgrounds } from './commands.js';

export class GitPlace {
  // iso: detect() of the folder (isolation 'worktree'); id: the Swarm's id; links: folders git ignores (node_modules…)
  // linked from the repository into each worktree, as a RAID's (GUILD → SETTINGS linkIgnoredDirs): the agents' and the
  // check's. A link is never copied and never written through by a task (notRecorded)
  constructor({ iso, id, links = [] }) {
    this.iso = iso;
    this.id = id;
    this.record = {};
    this.links = Array.isArray(links) ? links : [];
    this.wts = new Worktrees({ repo: iso.repo, runId: `swarm-${id}`, record: this.record, linkIgnoredDirs: this.links });
    this.roots = new Map(); // agent → { wt, root, branch }
    this.int = null;
  }

  // the linked folders' names that are linked now (a worktree's junctions)
  linkedNames() {
    return [...new Set((this.record.junctions || []).map((j) => path.basename(j)))];
  }

  // paths (relative to the folder) no task may take: inside a linked folder (it is the user's own folder; a write or
  // an undo there would change it). (A SAVE POINT's version also leaves out what it does not record)
  async notRecorded(agent, rels) {
    const names = this.linkedNames();
    if (!names.length) return [];
    const sub = this.iso.sub ? this.iso.sub.replace(/\\/g, '/').replace(/\/+$/, '') : '';
    const key = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    return rels.filter((rel) => {
      const g = key(sub ? `${sub}/${rel}` : rel);
      return names.some((n) => g === key(n) || g.startsWith(`${key(n)}/`));
    });
  }

  async setup(agents, baseCommit = this.iso.baseCommit) {
    this.int = await this.wts.addBranch({ name: 'shared', base: baseCommit, who: 'swarm' });
    for (const a of agents) {
      const w = await this.wts.addBranch({ name: `agent-${a}`, base: baseCommit, who: a });
      this.roots.set(a, { wt: w.path, root: path.join(w.path, this.iso.sub), branch: w.branch });
    }
  }

  rootOf(agent) {
    const r = this.roots.get(agent);
    return r ? r.root : null;
  }

  gitPath(rel) {
    return this.iso.sub ? path.posix.join(this.iso.sub.replace(/\\/g, '/'), rel) : rel;
  }

  // the shared branch (finished tasks) into the agent's worktree → '' or a note for the agent
  async sync(agent) {
    const r = this.roots.get(agent);
    if (!r) return '';
    const m = await this.wts.merge(r.wt, this.int.branch, 'Crunch Code Swarm: bring in finished work', agent);
    if (m.ok) return '';
    await this.wts.abortMerge(r.wt);
    return ` Could not bring in the newest finished work (${m.conflicts.join(', ') || m.error || '?'}); you see an older version.`;
  }

  // a path from git (relative to the repository) → relative to the folder (null when it is outside the folder)
  relOfGit(gp) {
    const sub = this.iso.sub ? this.iso.sub.replace(/\\/g, '/').replace(/\/+$/, '') : '';
    if (!sub) return gp;
    return gp === sub ? '' : gp.startsWith(`${sub}/`) ? gp.slice(sub.length + 1) : null;
  }

  // the agent's worktree: every path with a change not committed (tracked or new), relative to the repository
  async changed(agent) {
    const r = this.roots.get(agent);
    if (!r) return [];
    const s = await this.wts.g(['status', '--porcelain=v1', '-z', '--untracked-files=all'], r.wt);
    if (s.code) return [];
    const parts = s.stdout.split('\0');
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i];
      if (e.length < 4) continue;
      out.push(e.slice(3).replace(/\\/g, '/'));
      if (e[0] === 'R' || e[0] === 'C') i++; // a rename carries its old path next
    }
    return out;
  }

  // the paths the shared branch changed since the agent's worktree last took it in (what the next sync brings)
  async incoming(agent) {
    const r = this.roots.get(agent);
    if (!r || !this.int) return [];
    const d = await this.wts.g(['diff', '--name-only', `HEAD...${this.int.branch}`], r.wt);
    return d.code ? [] : d.stdout.split(/\r?\n/).map((x) => x.trim().replace(/\\/g, '/')).filter(Boolean);
  }

  // these paths (relative to the repository) back to the agent's last commit: a tracked file is checked out again, a
  // new one is taken out of the index and removed (a folder too, inside the worktree only)
  async revert(agent, gitPaths) {
    const r = this.roots.get(agent);
    if (!r) return [];
    const done = [];
    for (const f of gitPaths) {
      const abs = path.join(r.wt, f);
      if (path.relative(r.wt, abs).startsWith('..') || /(^|\/)\.git(\/|$)/.test(f)) continue;
      const t = await this.wts.g(['cat-file', '-e', `HEAD:${f}`], r.wt);
      if (!t.code) await this.wts.g(['checkout', 'HEAD', '--', f], r.wt);
      else {
        await this.wts.g(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', f], r.wt);
        fs.rmSync(abs, { recursive: true, force: true });
      }
      done.push(f);
    }
    return done;
  }

  // these paths (relative to the folder), back to the agent's last commit
  async undo(agent, rels) {
    const r = this.roots.get(agent);
    if (!r) return;
    for (const rel of rels) {
      const f = this.gitPath(rel);
      const t = await this.wts.g(['cat-file', '-e', `HEAD:${f}`], r.wt);
      if (!t.code) await this.wts.g(['checkout', 'HEAD', '--', f], r.wt);
      else fs.rmSync(path.join(r.wt, f), { force: true });
    }
  }

  // a task finished ok: commit only the paths it held, then put that commit on the shared branch.
  // → { ok, note, files } ; ok false: { why } (the commit failed, or a conflict on the shared branch)
  async commitTask(agent, rels, message) {
    const r = this.roots.get(agent);
    if (!r || !rels.length) return { ok: true, note: 'no files changed', files: [] };
    // a held path the agent never wrote (not on disk, not in its last commit) would make `git add` fail for all
    const files = [];
    for (const rel of rels) {
      const f = this.gitPath(rel);
      if (fs.existsSync(path.join(r.wt, f)) || !(await this.wts.g(['cat-file', '-e', `HEAD:${f}`], r.wt)).code) files.push(f);
    }
    if (!files.length) return { ok: true, note: 'no files changed', files: [] };
    // the index back to the last commit, then only the held paths staged: nothing else goes into the commit
    const reset = await this.wts.g(['reset', '-q'], r.wt);
    if (reset.code) return { ok: false, why: `reset failed: ${(reset.stderr || reset.stdout).trim().slice(0, 200)}` };
    const add = await this.wts.g(['--literal-pathspecs', 'add', '--', ...files], r.wt);
    if (add.code) return { ok: false, why: `staging failed: ${(add.stderr || add.stdout).trim().slice(0, 200)}` };
    const q = await this.wts.g(['diff', '--cached', '--quiet'], r.wt);
    if (q.code === 0) return { ok: true, note: 'no files changed', files: [] };
    const c = await this.wts.g([...this.wts.ident(agent), 'commit', '-q', '--no-verify', '-m', message], r.wt);
    if (c.code) return { ok: false, why: `commit failed: ${(c.stderr || c.stdout).trim().slice(0, 200)}` };
    const sha = (await this.wts.g(['rev-parse', 'HEAD'], r.wt)).stdout.trim();
    const pick = await this.wts.g([...this.wts.ident(agent), 'cherry-pick', sha], this.int.path);
    if (pick.code) {
      const u = await this.wts.g(['diff', '--name-only', '--diff-filter=U'], this.int.path);
      await this.wts.g(['cherry-pick', '--abort'], this.int.path);
      return { ok: false, why: `conflict in ${u.stdout.trim().split('\n').filter(Boolean).join(', ') || '?'}` };
    }
    return { ok: true, note: `${files.join(', ')} went into the shared branch`, files };
  }

  // what the MERGE TITAN shows
  async preview() {
    const { baseCommit } = this.iso;
    return { stat: await this.wts.diffStat(baseCommit, this.int.branch), dels: await this.wts.deletions(baseCommit, this.int.branch) };
  }

  // the goal verification's evidence: every changed path (name-status, complete up to 300 lines) and the diff of the
  // shared result against the start, cut at 24000 characters (truncated says whether it was). Secrets' files are
  // left out of the diff (their names stay in the list)
  async verificationDiff() {
    const excludes = ['**/.env*', '**/.npmrc', '**/*.pem', '**/*.p12', '**/*key*', '**/*secret*', '**/*token*', '**/*credential*', '**/*password*'];
    const scope = ['--', this.iso.sub || '.'];
    const diff = await this.wts.g(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=2', this.iso.baseCommit, this.int.branch, ...scope, ...excludes.map((p) => `:(exclude,glob,icase)${p}`)], this.int.path);
    const ns = await this.wts.g(['diff', '--name-status', '--no-renames', this.iso.baseCommit, this.int.branch, ...scope], this.int.path);
    const files = ns.code ? [] : ns.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const text = diff.code ? '' : diff.stdout;
    return { diff: text.slice(0, 24000), truncated: text.length > 24000, files: files.slice(0, 300), more: Math.max(0, files.length - 300) };
  }

  // a fresh worktree of the shared result at `ref` for the check command (check.js), apart from the agents' folders
  // and the shared branch's own folder. → { path, root } (root: the folder inside it, as the agents' roots)
  async checkView(name, ref) {
    const v = await this.wts.addView({ name, base: ref });
    return { path: v.path, root: path.join(v.path, this.iso.sub || '') };
  }

  // that worktree away again (its links first: a delete never goes through a link)
  async dropView(view) {
    if (!view) return;
    const inView = (p) => {
      const r = path.relative(view.path, p);
      return r && !r.startsWith('..') && !path.isAbsolute(r);
    };
    const links = this.wts.rec.junctions.filter(inView);
    unlinkJunctions(links);
    this.wts.rec.junctions = this.wts.rec.junctions.filter((j) => !links.includes(j));
    await removeWorktree(this.wts.repo, view.path);
    this.wts.rec.worktrees = this.wts.rec.worktrees.filter((w) => w !== view.path);
  }

  // the shared branch into the folder (when `merge` is true and something changed), worktrees away.
  // ask(changed) → 'allow' | 'deny' (the MERGE TITAN). keepAgents: agents whose branch stays (a merge of theirs failed)
  async finish({ merge, ask, message, keepAgents = [] }) {
    if (!this.int) return { status: 'none' };
    const { repo, baseCommit, branch } = this.iso;
    let out = { status: 'none' };
    const n = await this.wts.count(baseCommit, this.int.branch);
    if (n > 0 && merge) {
      const changed = await this.wts.changedFiles(baseCommit, this.int.branch);
      const dirty = new Set(await dirtyFiles(repo));
      const overlap = changed.filter((f) => dirty.has(f));
      if (overlap.length) out = { status: 'blocked-dirty', files: overlap.slice(0, 8) };
      else if ((await ask(changed)) === 'deny') out = { status: 'denied' };
      else out = await this.wts.mergeIntoFolder({ ref: this.int.branch, message, branch });
      if (out.status === 'merged') out.files = changed.slice(0, 20);
    } else if (n > 0) out = { status: 'kept' };
    // branches: the shared one stays unless it is in the folder now; an agent's stays when a merge of its failed
    const keep = new Set();
    if (n > 0 && out.status !== 'merged') {
      keep.add(this.int.branch);
      out.branch = this.int.branch;
    }
    for (const a of keepAgents) if (this.roots.get(a)) keep.add(this.roots.get(a).branch);
    await this.wts.removeAll().catch(() => {});
    await this.wts.deleteBranches(keep).catch(() => {});
    return out;
  }

  // STOP or a failure before the end: worktrees away, branches with commits kept
  async drop() {
    if (!this.int) return { status: 'none' };
    const { baseCommit } = this.iso;
    const n = await this.wts.count(baseCommit, this.int.branch).catch(() => 0);
    const keep = new Set(n > 0 ? [this.int.branch] : []);
    await this.wts.removeAll().catch(() => {});
    await this.wts.deleteBranches(keep).catch(() => {});
    return n > 0 ? { status: 'kept', branch: this.int.branch } : { status: 'none' };
  }
}

// after a restart: a Swarm that was still running left background commands and worktrees. The background commands
// its record lists are stopped first (only a process id whose start time still matches the record:
// commands.js recoverBackgrounds), then the worktrees are removed (Windows cannot remove a folder a running process
// holds files in); branches with commits are kept. → [{ id, sessionId, turnId, background: [{ agent, n, pid, stopped }] }]
export async function recoverSwarms() {
  let ids = [];
  try {
    ids = fs.readdirSync(SWARM_RUNS_DIR);
  } catch {
    return [];
  }
  const done = [];
  for (const id of ids) {
    if (!/^s[0-9a-f]{6}$/.test(id)) continue;
    const f = path.join(SWARM_RUNS_DIR, id, 'run.json');
    const bgFile = path.join(SWARM_RUNS_DIR, id, 'bg.json');
    const background = fs.existsSync(bgFile) ? await recoverBackgrounds(bgFile).catch(() => []) : [];
    let rec = null;
    try {
      rec = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      rec = null;
    }
    if (!rec || !['running', 'finishing'].includes(rec.status) || !rec.repo) {
      if (background.length || rec?.status === 'interrupted') done.push({ id, sessionId: rec?.sessionId, turnId: rec?.turnId, continuedFrom: rec?.continuedFrom, ready: rec?.ready, background });
      continue;
    }
    await cleanupRecorded({ repo: rec.repo, record: rec.record || {}, runId: `swarm-${id}` }).catch(() => {});
    if (rec.status === 'finishing') rec.finalizing = true;
    rec.status = 'interrupted';
    try {
      writeSwarmRecord(id, rec);
    } catch {
      /* Other interrupted runs can still be recovered. */
    }
    done.push({ id, sessionId: rec.sessionId, turnId: rec.turnId, continuedFrom: rec.continuedFrom, ready: rec.ready, background });
  }
  return done;
}
