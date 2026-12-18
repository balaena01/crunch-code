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
import { DATA_DIR } from '../settings.js';
import { detect, Worktrees, cleanupRecorded, removeWorktree } from '../orchestrator/worktree.js';
import { extractJson, askJson } from '../orchestrator/structured.js';
import { LabError } from './scope.js';
import { REFUTE_SCHEMA } from './refuter.js';

export const LAB_WORKTREES = path.join(DATA_DIR, 'worktrees');
export const DIVERGE_LENSES = ['leap', 'deep', 'test'];
const SKIP = new Set(['.git', 'node_modules']);
const COPY_MAX_FILES = 20000;
const COPY_MAX_BYTES = 300 * 1024 * 1024;
const PATCH_MAX_BYTES = 4 * 1024 * 1024;
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const slash = (p) => String(p).replace(/\\/g, '/');

export const LENSES = {
  leap: 'LEAP lens: leave the obvious path. Propose a different architecture, algorithm or attack class than the usual one, then try it.',
  deep: 'DEEP lens: pick the single most promising place and go deep: trace the code, boundary conditions, concurrency and edge cases precisely.',
  test: 'TEST lens: work from measurement. Write the smallest reproduction, test or micro benchmark first, then change what the numbers point at.',
  attack: 'ATTACK lens: look for counterexamples and ways the claim breaks.',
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
  try {
    return sha(fs.readFileSync(abs));
  } catch {
    return null;
  }
};

export class BranchPlace {
  // runId: the LAB run; workspace: the user's folder; runDir: DATA_DIR/lab/runs/<id>; gate: tracks every place
  constructor({ runId, workspace, runDir, gate }) {
    this.runId = runId;
    this.workspace = workspace;
    this.runDir = runDir;
    this.gate = gate;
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
      this.base = iso.baseCommit;
      this.dirty = iso.dirty || [];
      this.wt = new Worktrees({ repo: iso.repo, runId: `lab-${this.runId}`, record: this.record, linkIgnoredDirs: ['node_modules'] });
    } else {
      this.mode = 'copy';
      this.base = path.join(this.root, '_base');
      this.gate.trackPlace(this.base);
      copyTree(this.workspace, this.base);
    }
    return this;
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
          if (!rel || rel.startsWith('..')) continue;
          if (st.startsWith('R')) changes.push({ rel: slash(this.sub ? path.relative(this.sub, rest[0]) : rest[0]), status: 'D' });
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
    const patch = { name, mode: this.mode, files: [] };
    let bytes = 0;
    for (const ch of changes) {
      const abs = path.join(o.root, ch.rel);
      // what the user's file was when the branch's change was made: adopt refuses when it is no longer that
      let baseHash = this.mode === 'copy' ? hashOf(path.join(this.base, ch.rel)) : hashOf(path.join(this.workspace, ch.rel));
      if (this.mode === 'git' && this.dirty.includes(slash(path.join(this.sub, ch.rel)))) baseHash = 'dirty';
      const entry = { rel: ch.rel, status: ch.status, baseHash };
      if (ch.status !== 'D') {
        let buf;
        try {
          buf = fs.readFileSync(abs);
        } catch {
          continue;
        }
        bytes += buf.length;
        if (bytes > PATCH_MAX_BYTES) {
          patch.cut = true;
          break;
        }
        entry.content = buf.toString('base64');
        entry.bytes = buf.length;
      }
      patch.files.push(entry);
    }
    fs.mkdirSync(path.join(this.runDir, 'patches'), { recursive: true });
    fs.writeFileSync(path.join(this.runDir, 'patches', `${name}.json`), JSON.stringify(patch));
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
  try {
    fs.rmSync(path.join(LAB_WORKTREES, runId), { recursive: true, force: true });
  } catch {
    /* gone */
  }
}

// the prompt of one diverge branch
export function branchPrompt({ goal, track, lens, kind, gen, closedDoors = '', forbidden = [], notes = [], best = null }) {
  const L = [
    `You are one branch of a LAB run (generation ${gen}, ${kind}). Several branches with different lenses work on the same goal in separate copies of the project; each result is checked by the harness itself.`,
    LENSES[lens] || LENSES.leap,
    `Goal: ${goal}`,
    `You work only inside your current folder. Never touch port 3939, never read or write Crunch Code's data folder, and never change git history.`,
  ];
  if (track === 'optimize') {
    L.push('Track OPTIMIZE: change the code in this folder so the benchmark score improves while the tests still pass. The harness runs the tests and the benchmark itself; numbers you report are not used. Never change the test or benchmark files: a branch that does is disqualified.');
    if (best != null) L.push(`The best measured score so far: ${best}.`);
  } else {
    L.push('Track AUDIT: find a real defect. Write a reproduction command the harness can run from this folder: it must exit with code 0 only when the defect is shown. A claim without such a command is never accepted.');
  }
  if (kind === 'escape' && forbidden.length) L.push('## Forbidden (ESCAPE branch: these approaches and surfaces were tried and failed — choose something else)', ...forbidden.map((f) => `- ${f}`));
  if (closedDoors) L.push(closedDoors);
  if (notes.length) L.push('## Notes from the user for this generation', ...notes.map((n) => `- ${n}`));
  L.push(
    '## When you are done',
    'End your answer with one JSON object (a ```json block):',
    track === 'optimize'
      ? '{"title": "...", "summary": "what you changed and why", "approachTag": "short-kebab-tag", "targetSurface": "file or function"}'
      : '{"title": "...", "summary": "...", "severity": "low|medium|high|critical", "approachTag": "short-kebab-tag", "targetSurface": "file, endpoint or function", "repro": "the command", "expect": "text its output shows when the defect is there (optional)"}',
  );
  return L.join('\n\n');
}

// a claim from a branch's last answer (null when there is none)
export function claimOf(text) {
  const v = extractJson(text);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const s = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '');
  return { title: s(v.title, 200), summary: s(v.summary, 2000), severity: s(v.severity, 20), approachTag: s(v.approachTag, 80), targetSurface: s(v.targetSurface, 200), repro: s(v.repro, 2000), expect: s(v.expect, 500) };
}

const LAB_RULES = 'You are a branch of a Crunch Code LAB run. Work only in the current folder. The harness verifies everything you claim by running commands itself.';

// the real driver. runner: index.js runTurn; settings: the model registry; harnesses: for askJson; approve: the
// turn's approvals; mode(): the session's permission; sessionId; onEvent(branchId, ev): a branch's events (kept short)
export function modelDriver({ runner, settings, harnesses, approve, mode, sessionId = null, onEvent = () => {} }) {
  return {
    async diverge({ branch, prompt, root, signal }) {
      const model = settings.resolve(branch.modelRef);
      if (!model) throw new Error(`unknown model ${branch.modelRef}`);
      let text = '';
      await runner({
        messages: [{ role: 'user', content: prompt }],
        emit: (ev) => {
          if (ev.type === 'turn.end') text = String((ev.messages || []).filter((m) => m.role === 'assistant').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n'));
          else if (ev.type === 'text.delta') text += ev.text || '';
          onEvent(branch.id, ev);
        },
        signal,
        approve,
        workspace: root,
        model,
        effort: null,
        harnessSession: null,
        onHarnessSession: () => {},
        permission: mode(),
        maxSteps: 60,
        system: LAB_RULES,
        sessionId,
      });
      return { text: text.slice(-20000), claim: claimOf(text) };
    },
    async refute({ refuter, prompt, signal, workspace }) {
      const model = settings.resolve(refuter.ref);
      if (!model) throw new Error(`unknown model ${refuter.ref}`);
      const r = await askJson({ deps: { harnesses }, model, purpose: 'lab-refute', system: 'You refute candidates of a LAB run. You only read.', prompt, schema: REFUTE_SCHEMA, signal, workspace, emit: () => {}, approve: async () => 'deny', mockInput: null, noTools: true, singleAttempt: true });
      return r.value || { verdict: 'false_positive', reason: 'the refuter gave no usable answer' };
    },
  };
}
