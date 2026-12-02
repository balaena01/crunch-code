// The Swarm, round 2: agents decide their own operations. Each agent is one of our own models running our
// agent loop with the Swarm's operations as tools (read the board, post a task, claim, start, take paths,
// publish an artifact, finish, wait for another task, release, say something, done) next to the usual file
// tools. Nothing is scripted: who posts what, who takes what, and when they talk is up to the models.
//
// Every operation goes through the kernel in enforced mode (server/kernel/gate.js): a refused operation is
// not carried out, and the agent gets the reason back as the tool's result. Commands are refused. Without a
// kernel the Swarm does not run.
//
// Leases: a claim holds a task for LEASE (3 minutes) on the kernel's clock (the app sends tick). Every
// operation of the holder extends its leases (renew). A task whose holder made no operation for longer than
// that can be claimed by another agent: the kernel takes it back first (expire, accepted only after the
// lease), the old holder's changes for it are undone, and the old holder's later operations on it are
// refused (it is no longer the owner, or its epoch is old).
//
// Files: the Swarm runs only in a git repository on a branch. Each agent works in its own git worktree under
// DATA_DIR (a branch from the folder's commit); nothing is written into the folder while it runs.
//   - Each agent also gets a scratch folder for its temporary files, like a session turn:
//     DATA_DIR/scratch/<session id>/<swarm id>-<agent>, inside the starting session's own (removed with the session;
//     no session, no scratch folder). A write there is not a task's work: it is not checked with the kernel.
//   - A write happens only when, right then, the kernel says one of the agent's tasks holds that path
//     (covers), checked and written as one step. Paths are relative to the folder, so two agents cannot hold
//     the same file at the same time even in different worktrees.
//   - When the agent reads the board, starts a task or takes paths, its worktree brings in the shared branch (the
//     work of tasks that have finished), so it edits the newest version of a file.
//   - When a task finishes ok, the files it held are committed in the agent's worktree, that commit is
//     cherry-picked onto the shared branch, and the kernel records the merge (one merger task holding
//     merge:<repo>, as in RAID). A task that fails or is released has its changes to those files undone.
//   - At the end (every task done, or the time limit) the shared branch is merged into the folder with one
//     --no-ff merge, unless the folder has uncommitted changes in a file the Swarm changed. Before it, the
//     MERGE TITAN (merge_worktree) follows the permission mode of the session that started the Swarm: ask
//     shows the BOSS, edit and full let it through, read refuses it. Refused, unanswered for 10 minutes, or
//     STOP: nothing is merged and the shared branch stays.
// The kernel log of every run is written to DATA_DIR/swarm/runs/<id>/kernel.jsonl (scripts/kernel-replay.mjs).
//
// With the mock model there is no language model to decide: a small fixed policy plays three agents instead
// (for tests and the demo), through the same tool handlers.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setMaxListeners } from 'node:events';
import { Gate, GateRefused } from '../kernel/gate.js';
import { normPath } from '../kernel/index.js';
import { SwarmEvents, SWARM_RUNS_DIR, saveSwarmLog } from './events.js';
import { resolveReplyLang } from '../languages.js';
import { detect, Worktrees, dirtyFiles, cleanupRecorded } from '../orchestrator/worktree.js';
import { requestApproval } from '../approvals.js';
import { recordKernelRun } from '../kernel/stats.js';
import { scratchDirOf } from '../tools.js';

const LEASE = 3 * 60 * 1000;
const MERGE_WAIT = 10 * 60 * 1000; // how long the MERGE TITAN waits for an answer
const NAMES = ['A', 'B', 'C', 'D', 'E'];
const MERGER = '@merge';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SYSTEM = {
  ja: [
    'あなたは Swarm の AI の1人。計画役はいない。複数の AI が1つの目標に向けて、タスクを出し、取り、仕事をして、終える。',
    '使える操作（ツール）:',
    '- swarm_board: 盤面（タスク・状態・持ち主・依存・成果物・最近の発言）を読む。最初に必ず読む。',
    '- swarm_post: 必要な仕事をタスクとして出す。依存（hard: 相手が done / artifact: 相手がその名前の成果物を出した / soft: 記録だけ）を付けられる。盤面に同じ内容のタスクがあれば、出さずにそれを取る。',
    '- swarm_claim → swarm_start: タスクを取って始める。依存が満たされるまで start は拒否される。持ち主が {lease} 秒間なにも操作しないと、そのタスクの期限が切れる。期限が切れたタスク（盤面の lease_left_s が 0）は swarm_claim で取り直せる。',
    '- swarm_acquire: ファイルに書く前に、そのパスを取る。取っていないパスへの書き込みは拒否される。',
    '- swarm_publish: 途中の成果物を名前付きで出す（その名前を待つタスクが始められる）。',
    '- swarm_finish: 終える（ok と短い要約）。ok なら、取ったパスの変更が共有ブランチに入る。取った資源は返る。',
    '- swarm_await: 実行中のタスクを止めて、別のタスクを待つ。待つものがそろったら swarm_resume。',
    '- swarm_release: 取ったタスクを戻す（そのタスクで書いた変更は消える）。swarm_say: 他の AI に向けて短く書く。swarm_done: もう自分の仕事がないときに呼ぶ。',
    '規則: 拒否された操作は実行されていない。理由を読んで、別の操作にする。同じタスクを2人で取ることはできない。コマンドは実行できない。',
    '作業フォルダはあなた専用の git worktree。仕事のファイルは、その中だけに書く。1つの操作で1つのことをする。',
  ].join('\n'),
  en: [
    'You are one agent of a Swarm. There is no planner: several agents post, take, work on and finish tasks toward one goal.',
    'Your operations (tools):',
    '- swarm_board: read the board (tasks, status, holder, dependencies, artifacts, recent messages). Read it first.',
    '- swarm_post: post work that is needed as a task, with dependencies (hard: the other is done / artifact: the other published that artifact / soft: noted only). If the board already has the same work, take that task instead.',
    '- swarm_claim then swarm_start: take a task and begin. A start is refused until its dependencies are met. When a holder makes no operation for {lease} seconds, its task\'s lease runs out; such a task (lease_left_s 0 on the board) can be claimed again with swarm_claim.',
    '- swarm_acquire: take a path before you write it. A write to a path you do not hold is refused.',
    '- swarm_publish: publish a named intermediate result (tasks waiting for that name can start).',
    '- swarm_finish: end the task (ok and a short summary). With ok, the changes to the paths it held go into the shared branch. Its resources are given back.',
    '- swarm_await: pause a running task to wait for another task; swarm_resume once it is there.',
    '- swarm_release: give a task back (the changes you wrote for it are undone). swarm_say: a short message to the others. swarm_done: call when nothing is left for you.',
    'Rules: a refused operation was not carried out; read the reason and use a different operation. Two agents cannot hold one task. Commands cannot be run.',
    "Your working folder is your own git worktree. Write the work's files only inside it. One operation does one thing.",
  ].join('\n'),
};

const TOOLS = [
  ['swarm_board', 'Read the board: tasks, their status, holder, dependencies, artifacts, and recent messages.', {}],
  ['swarm_post', 'Post a task for work that is needed.', { title: { type: 'string' }, deps: { type: 'array', items: { type: 'object', properties: { task: { type: 'integer' }, kind: { type: 'string', enum: ['hard', 'artifact', 'soft'] }, name: { type: 'string' } }, required: ['task', 'kind'] } } }, ['title']],
  ['swarm_claim', 'Take a task nobody holds, or one whose holder made no operation for longer than its lease (lease_left_s 0 on the board): the kernel takes it back first.', { task: { type: 'integer' } }, ['task']],
  ['swarm_start', 'Begin a task you hold (refused until its dependencies are met).', { task: { type: 'integer' } }, ['task']],
  ['swarm_acquire', 'Take paths (relative to the working folder) for writing before you write them; all at once.', { task: { type: 'integer' }, paths: { type: 'array', items: { type: 'string' } } }, ['task', 'paths']],
  ['swarm_publish', 'Publish a named intermediate result of a running task.', { task: { type: 'integer' }, name: { type: 'string' }, summary: { type: 'string' } }, ['task', 'name']],
  ['swarm_finish', 'Finish a running task.', { task: { type: 'integer' }, ok: { type: 'boolean' }, summary: { type: 'string' } }, ['task', 'ok']],
  ['swarm_await', 'Pause a running task to wait for another task (or its artifact).', { task: { type: 'integer' }, on: { type: 'integer' }, kind: { type: 'string', enum: ['hard', 'artifact'] }, name: { type: 'string' } }, ['task', 'on', 'kind']],
  ['swarm_resume', 'Continue a paused task once what it waits for is there.', { task: { type: 'integer' } }, ['task']],
  ['swarm_release', 'Give a task you hold back to the board.', { task: { type: 'integer' } }, ['task']],
  ['swarm_say', 'Write a short message to the other agents.', { text: { type: 'string' } }, ['text']],
  ['swarm_done', 'Say you have nothing more to do.', {}],
].map(([name, description, properties, required = []]) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }));

const runs = new Map();
export const getLiveRun = (id) => runs.get(id) || null;

// a title compared for "the same work": case, spaces and punctuation do not count
const sameTitle = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

// goal, workspace (an existing folder in a git repository on a branch), model (resolved), runner
// (server/index.js runTurn), agents (2..5), session: { id, mode: () => permission mode } of the session that
// started it (its mode decides the merge BOSS; without one the BOSS always asks) → { id } or { error }
export async function startLiveSwarm({ goal, workspace, model, runner, agents = 3, lang = 'ja', timeoutMs = 8 * 60 * 1000, session = null }) {
  if (!goal || !String(goal).trim()) return { error: 'goal' };
  if (!workspace || !fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) return { error: 'workspace' };
  if (model.provider === 'harness') return { error: 'model' };
  const iso = await detect(workspace);
  if (iso.isolation !== 'worktree') return { error: `git.${iso.isolationReason}` };
  const gate = await Gate.open('enforced').catch(() => null);
  if (!gate) return { error: 'kernel' };
  const id = `s${crypto.randomBytes(3).toString('hex')}`;
  const run = new LiveSwarm({ id, gate, iso, goal: String(goal).slice(0, 400), workspace, model, runner, n: Math.max(2, Math.min(5, Number(agents) || 3)), lang: lang === 'en' ? 'en' : 'ja', timeoutMs, session });
  runs.set(id, run);
  for (const old of [...runs.keys()].slice(0, Math.max(0, runs.size - 5))) runs.delete(old);
  run.play().catch(() => {});
  return { id };
}

// after a restart: a live Swarm that was still running left worktrees; remove them, keep branches with commits
export async function recoverLiveSwarms() {
  let ids = [];
  try {
    ids = fs.readdirSync(SWARM_RUNS_DIR);
  } catch {
    return;
  }
  for (const id of ids) {
    const f = path.join(SWARM_RUNS_DIR, id, 'run.json');
    let rec = null;
    try {
      rec = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      continue;
    }
    if (!rec || rec.status !== 'running' || !rec.repo) continue;
    await cleanupRecorded({ repo: rec.repo, record: rec.record || {}, runId: `swarm-${id}` }).catch(() => {});
    rec.status = 'interrupted';
    fs.writeFileSync(f, JSON.stringify(rec, null, 2));
  }
}

class LiveSwarm extends SwarmEvents {
  constructor(o) {
    super();
    Object.assign(this, o);
    this.tasks = new Map(); // kernel id → { title, by, deps, artifacts: {name: summary}, summary, paths: Set }
    this.held = new Map(); // kernel id → { agent, epoch }
    this.roots = new Map(); // agent → { wt, root, branch }
    this.scratch = new Map(); // agent → its scratch folder (scratchFor), made at its first turn
    this.messages = [];
    this.quit = new Set(); // agents that said swarm_done
    this.errors = [];
    this.mergeFails = []; // { task, agent, why }
    this.chain = Promise.resolve(); // merges onto the shared branch, one at a time, in the order tasks finished
    this.merger = null;
    this.stopped = false;
    // the mock's lease story ([reclaim] in the goal) uses a short lease, so a test does not wait 3 minutes
    this.lease = this.model.provider === 'mock' && /\[reclaim\]/.test(this.goal) ? 400 : LEASE;
    this.ticked = -1;
    this.lost = new Map(); // "<agent>:<task>" → the epoch it held before the kernel took the task back
    this.ac = new AbortController();
    setMaxListeners(100, this.ac.signal); // every model request of every agent listens on this one signal
    this.stopAc = new AbortController(); // STOP only (the time limit does not take back a merge BOSS)
  }

  // STOP: every agent turn is aborted; nothing is merged into the folder
  stop() {
    if (this.over) return false;
    this.stopped = true;
    this.ac.abort();
    this.stopAc.abort();
    return true;
  }

  saveRecord(status) {
    try {
      fs.mkdirSync(path.join(SWARM_RUNS_DIR, this.id), { recursive: true });
      fs.writeFileSync(path.join(SWARM_RUNS_DIR, this.id, 'run.json'), JSON.stringify({ id: this.id, status, goal: this.goal, repo: this.iso.repo, record: this.record || {} }, null, 2));
    } catch {
      /* the record is for cleanup after a restart only */
    }
  }

  // ── files: worktrees and the shared branch ───────────────────────────
  async setup(agents) {
    const { repo, baseCommit } = this.iso;
    this.record = {};
    this.wts = new Worktrees({ repo, runId: `swarm-${this.id}`, record: this.record });
    this.saveRecord('running');
    this.int = await this.wts.addBranch({ name: 'shared', base: baseCommit, who: 'swarm' });
    for (const a of agents) {
      const w = await this.wts.addBranch({ name: `agent-${a}`, base: baseCommit, who: a });
      this.roots.set(a, { wt: w.path, root: path.join(w.path, this.iso.sub), branch: w.branch });
    }
    this.saveRecord('running');
    // the merger: one kernel task for the whole run, holding merge:<repo>; it records each task's merge
    const p = await this.gate.move(['post', MERGER, 1], MERGER);
    const c = await this.gate.move(['claim', MERGER, p.id, this.timeoutMs + LEASE], MERGER);
    await this.gate.move(['start', MERGER, p.id, c.epoch], MERGER);
    const key = `merge:${normPath(repo)}`;
    await this.gate.move(['acquire', MERGER, p.id, c.epoch, `x:${key}`], MERGER);
    this.merger = { m: p.id, epoch: c.epoch, key };
  }

  // the agent's scratch folder: DATA_DIR/scratch/<session id>/<swarm id>-<agent>, inside the starting session's own
  // so it goes with that session (sessions.js). Without a session, or when it cannot be made: null
  scratchFor(agent) {
    if (this.scratch.has(agent)) return this.scratch.get(agent);
    let dir = null;
    if (this.session && this.session.id) {
      dir = path.join(scratchDirOf(this.session.id), `${this.id}-${agent}`);
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch {
        dir = null;
      }
    }
    this.scratch.set(agent, dir);
    return dir;
  }

  // a path the agent names, relative to its working folder (null when it leaves the folder)
  relOf(agent, p) {
    const root = this.roots.get(agent).root;
    const r = path.relative(root, path.resolve(root, String(p || '')));
    if (!r || r.startsWith('..') || path.isAbsolute(r)) return null;
    return r.replace(/\\/g, '/');
  }

  // the kernel key of a path: relative to the folder, so it is the same in every agent's worktree
  keyOf(rel) {
    const k = path.posix.normalize(rel);
    return `fs:${process.platform === 'win32' ? k.toLowerCase() : k}`;
  }

  gitPath(rel) {
    return this.iso.sub ? path.posix.join(this.iso.sub.replace(/\\/g, '/'), rel) : rel;
  }

  // bring the shared branch (finished tasks) into the agent's worktree → '' or a note for the agent
  async sync(agent) {
    await this.chain;
    const r = this.roots.get(agent);
    const m = await this.wts.merge(r.wt, this.int.branch, 'Crunch Code Swarm: bring in finished work', agent);
    if (m.ok) return '';
    await this.wts.abortMerge(r.wt);
    return ` Could not bring in the newest finished work (${m.conflicts.join(', ') || m.error || '?'}); you see an older version.`;
  }

  // the files a task held, back to the agent's last commit (a task that failed or was released)
  async undo(agent, task) {
    const r = this.roots.get(agent);
    const meta = this.tasks.get(task);
    for (const rel of meta ? meta.paths : []) {
      const f = this.gitPath(rel);
      const t = await this.wts.g(['cat-file', '-e', `HEAD:${f}`], r.wt);
      if (!t.code) await this.wts.g(['checkout', 'HEAD', '--', f], r.wt);
      else fs.rmSync(path.join(r.wt, f), { force: true });
    }
  }

  // a task finished ok: commit the files it held, put that commit on the shared branch, tell the kernel
  async mergeTask(agent, task) {
    const r = this.roots.get(agent);
    const meta = this.tasks.get(task) || { paths: new Set(), title: '' };
    const files = [...meta.paths].map((rel) => this.gitPath(rel));
    let note = 'no files changed';
    if (files.length) {
      await this.wts.g(['add', '-A', '--', ...files], r.wt);
      const q = await this.wts.g(['diff', '--cached', '--quiet'], r.wt);
      if (q.code !== 0) {
        const c = await this.wts.g([...this.wts.ident(agent), 'commit', '-q', '--no-verify', '-m', `t${task}: ${meta.title || 'task'}`], r.wt);
        if (c.code) return { ok: false, note: `commit failed: ${(c.stderr || c.stdout).trim().slice(0, 200)}` };
        const sha = (await this.wts.g(['rev-parse', 'HEAD'], r.wt)).stdout.trim();
        const pick = await this.wts.g([...this.wts.ident(agent), 'cherry-pick', sha], this.int.path);
        if (pick.code) {
          const u = await this.wts.g(['diff', '--name-only', '--diff-filter=U'], this.int.path);
          await this.wts.g(['cherry-pick', '--abort'], this.int.path);
          const why = `conflict in ${u.stdout.trim().split('\n').filter(Boolean).join(', ') || '?'}`;
          this.mergeFails.push({ task, agent, why });
          this.emit({ type: 'swarm.mergefail', agent, task, why });
          return { ok: false, note: why };
        }
        note = `${files.join(', ')} went into the shared branch`;
      }
    }
    await this.gate.move(['merge', MERGER, this.merger.m, this.merger.epoch, this.merger.key, task], MERGER);
    this.emit({ type: 'swarm.merge', agent, task });
    return { ok: true, note };
  }

  // ── the kernel ──────────────────────────────────────────────────────
  now() {
    return Date.now() - this.t0;
  }

  // the kernel's clock follows the app's (ms since the run began); a lease is measured on it
  async clock() {
    const now = this.now();
    if (now <= this.ticked) return;
    this.ticked = now;
    await this.gate.move(['tick', now], 'clock');
  }

  // every operation of an agent extends the leases of the tasks it holds (at most every quarter lease)
  async touch(agent) {
    for (const [task, h] of this.held) {
      if (h.agent !== agent || this.now() - (h.renewed || 0) < this.lease / 4) continue;
      h.renewed = this.now();
      try {
        await this.gate.withTask(task, async () => {
          await this.clock();
          await this.gate.move(['renew', agent, task, h.epoch, this.lease], agent);
        });
        h.deadline = this.now() + this.lease;
      } catch {
        /* refused: the task is no longer this agent's (taken back); its next operation says so */
      }
    }
  }

  // the holder of `task` was silent past its lease: the kernel takes it back (expire). → true when it did
  async reclaim(agent, task) {
    const h = this.held.get(task);
    if (!h || h.agent === agent) return false;
    const r = await this.gate.withTask(task, async () => {
      await this.clock();
      return this.move(agent, ['expire', agent, task], task);
    });
    if (r.error) return false;
    this.held.delete(task);
    this.lost.set(`${h.agent}:${task}`, h.epoch);
    await this.undo(h.agent, task);
    const meta = this.tasks.get(task);
    if (meta) meta.paths.clear();
    this.emit({ type: 'swarm.expired', task, from: h.agent, by: agent });
    this.emit({ type: 'swarm.status', task, status: 'todo', agent: h.agent });
    this.emit({ type: 'swarm.lock', agent: h.agent, task, key: '', on: false });
    return true;
  }

  // one operation through the gate; the reason comes back to the agent when it is refused
  async move(agent, fields, task = null) {
    try {
      const res = await this.gate.move(fields, agent);
      this.emit({ type: 'swarm.move', agent, move: fields[0], task });
      return { res };
    } catch (err) {
      if (err instanceof GateRefused) {
        this.emit({ type: 'swarm.refused', agent, move: fields[0], task, error: err.error });
        return { error: err.error };
      }
      throw err;
    }
  }

  refusedText(error, agent = null, task = null) {
    if (agent && task != null && this.lost.has(`${agent}:${task}`))
      return { ok: false, summary: `refused: ${error}`, output: `The kernel refused this operation (${error}). You no longer hold task ${task}: you made no operation for longer than its lease, so the kernel took it back, and your changes for it were undone. Read swarm_board.` };
    return { ok: false, summary: `refused: ${error}`, output: `The kernel refused this operation (${error}). It was not carried out. Read swarm_board and use a different operation.` };
  }

  // the epoch this agent holds the task at (or held it at, before the kernel took it back)
  epochOf(agent, task) {
    const h = this.held.get(task);
    if (h && h.agent === agent) return h.epoch;
    return this.lost.get(`${agent}:${task}`) || 0;
  }

  // the board without the merger's own task
  async boardTasks() {
    const dump = await this.gate.dump();
    return dump.tasks.filter((t) => !this.merger || t.id !== this.merger.m);
  }

  async board(agent) {
    const tasks = (await this.boardTasks()).map((t) => {
      const meta = this.tasks.get(t.id) || {};
      const h = this.held.get(t.id);
      return { id: t.id, title: meta.title || '', status: t.status, holder: t.owner, ...(h ? { lease_left_s: Math.max(0, Math.ceil((h.deadline - this.now()) / 1000)) } : {}), deps: t.deps.map((d) => ({ task: d.on, kind: d.kind === 'art' ? 'artifact' : d.kind, ...(d.name ? { name: d.name } : {}) })), paths: meta.paths ? [...meta.paths] : [], artifacts: meta.artifacts || {}, summary: meta.summary || '' };
    });
    return { goal: this.goal, you: agent, folder: this.roots.get(agent).root, tasks, yours: tasks.filter((t) => t.holder === agent).map((t) => t.id), messages: this.messages.slice(-12) };
  }

  // the tool handlers, the same for a model and for the mock policy
  handlers(agent) {
    const H = {
      // reading the board also brings in the shared branch, so the files the agent reads next are current
      swarm_board: async () => {
        const note = await this.sync(agent);
        return { ok: true, summary: 'board', output: JSON.stringify(await this.board(agent)) + note };
      },
      swarm_post: async ({ title, deps = [] }) => {
        const t0 = String(title || '').slice(0, 120);
        // the same work posted twice (agents reading the board at the same time): not a kernel rule, ours
        const same = [...this.tasks.entries()].find(([, m]) => m.title && sameTitle(m.title) === sameTitle(t0));
        if (same && sameTitle(t0)) return { ok: false, summary: `same as t${same[0]}`, output: `Not posted: task ${same[0]} already has this title. Claim it, or post different work.` };
        const ds = (Array.isArray(deps) ? deps : []).slice(0, 6).map((d) => (d.kind === 'artifact' ? `art:${Number(d.task)}:${String(d.name || 'result').replace(/[\t:\r\n]/g, ' ')}` : `${d.kind === 'soft' ? 'soft' : 'hard'}:${Number(d.task)}`));
        const r = await this.move(agent, ['post', agent, 3, ...ds]);
        if (r.error) return this.refusedText(r.error);
        const t = r.res.id;
        const parsed = ds.map((x) => {
          const [kind, on, ...name] = x.split(':');
          return { on: Number(on), kind, ...(name.length ? { name: name.join(':') } : {}) };
        });
        this.tasks.set(t, { title: t0, by: agent, deps: parsed, artifacts: {}, summary: '', paths: new Set() });
        this.emit({ type: 'swarm.post', agent, task: t, title: t0, deps: parsed });
        return { ok: true, summary: `posted t${t}`, output: `Posted task ${t}.` };
      },
      swarm_claim: async ({ task }) => {
        await this.clock();
        // held by another agent that was silent past its lease: the kernel takes it back before the claim
        const h0 = this.held.get(task);
        if (h0 && h0.agent !== agent && h0.deadline <= this.now()) await this.reclaim(agent, task);
        const r = await this.move(agent, ['claim', agent, task, this.lease], task);
        const h = this.held.get(task);
        if (r.error === 'badState' && h && h.agent !== agent) {
          const left = Math.max(1, Math.ceil((h.deadline - this.now()) / 1000));
          return { ok: false, summary: `held by ${h.agent}`, output: `The kernel refused the claim: task ${task} is held by agent ${h.agent}. If ${h.agent} makes no operation for ${left} more seconds, its lease runs out and you can claim it.` };
        }
        if (r.error) return this.refusedText(r.error);
        this.lost.delete(`${agent}:${task}`);
        this.held.set(task, { agent, epoch: r.res.epoch, deadline: this.now() + this.lease, renewed: this.now() });
        this.emit({ type: 'swarm.status', task, status: 'claimed', agent });
        return { ok: true, summary: `claimed t${task}`, output: `You hold task ${task}.` };
      },
      swarm_start: async ({ task }) => {
        const r = await this.move(agent, ['start', agent, task, this.epochOf(agent, task)], task);
        if (r.error) return this.refusedText(r.error, agent, task);
        this.emit({ type: 'swarm.status', task, status: 'running', agent });
        // an artifact feeding this task: show it flowing from the agent who made it
        for (const d of (this.tasks.get(task) || {}).deps || []) {
          const from = this.tasks.get(d.on);
          if (d.kind === 'art' && from && from.doneBy && from.doneBy !== agent) this.emit({ type: 'swarm.flow', from: from.doneBy, to: agent, artifact: d.name });
        }
        const note = await this.sync(agent);
        return { ok: true, summary: `started t${task}`, output: `Task ${task} is running.${note}` };
      },
      swarm_acquire: async ({ task, paths = [] }) => {
        const rels = (Array.isArray(paths) ? paths : []).slice(0, 8).map((p) => this.relOf(agent, p));
        if (!rels.length) return { ok: false, summary: 'no paths', output: 'Give at least one path.' };
        if (rels.some((x) => !x)) return { ok: false, summary: 'outside', output: 'Every path must be inside your working folder.' };
        const r = await this.move(agent, ['acquire', agent, task, this.epochOf(agent, task), ...rels.map((x) => `x:${this.keyOf(x)}`)], task);
        if (r.error) return this.refusedText(r.error, agent, task);
        if (r.res.granted === false) {
          this.emit({ type: 'swarm.refused', agent, move: 'acquire', task, error: 'busy' });
          return this.refusedText('busy: another task holds one of these paths; wait or choose other paths');
        }
        const meta = this.tasks.get(task);
        if (meta) for (const x of rels) meta.paths.add(x);
        this.emit({ type: 'swarm.lock', agent, task, key: rels.join(', '), on: true });
        const note = await this.sync(agent);
        return { ok: true, summary: `holds ${rels.join(', ')}`, output: `Task ${task} holds ${rels.join(', ')} for writing.${note}` };
      },
      swarm_publish: async ({ task, name, summary = '' }) => {
        const n = String(name || 'result').replace(/[\t\r\n]/g, ' ').slice(0, 60);
        const r = await this.move(agent, ['publish', agent, task, this.epochOf(agent, task), n], task);
        if (r.error) return this.refusedText(r.error, agent, task);
        const meta = this.tasks.get(task);
        if (meta) {
          meta.artifacts[n] = String(summary).slice(0, 300);
          meta.doneBy = agent;
        }
        this.emit({ type: 'swarm.publish', agent, task, artifact: n });
        return { ok: true, summary: `published ${n}`, output: `Published ${n}.` };
      },
      swarm_finish: async ({ task, ok = true, summary = '' }) => {
        const r = await this.move(agent, ['finish', agent, task, this.epochOf(agent, task), ok ? 'ok' : 'fail'], task);
        if (r.error) return this.refusedText(r.error, agent, task);
        const meta = this.tasks.get(task);
        if (meta) Object.assign(meta, { summary: String(summary).slice(0, 300), doneBy: agent });
        this.held.delete(task);
        this.emit({ type: 'swarm.status', task, status: ok ? 'done' : 'failed', agent });
        this.emit({ type: 'swarm.lock', agent, task, key: '', on: false });
        if (!ok) {
          await this.undo(agent, task);
          return { ok: true, summary: `t${task} failed`, output: `Task ${task} is failed; its changes were undone.` };
        }
        // the merge runs in the order tasks finished; a later sync waits for it
        const job = this.chain.then(() => this.mergeTask(agent, task));
        this.chain = job.catch(() => {});
        const m = await job.catch((err) => ({ ok: false, note: String((err && err.message) || err) }));
        return { ok: true, summary: `finished t${task}`, output: `Task ${task} is done. ${m.ok ? m.note : `It was not merged: ${m.note}.`}` };
      },
      swarm_await: async ({ task, on, kind, name }) => {
        const dep = kind === 'artifact' ? `art:${Number(on)}:${String(name || 'result').replace(/[\t:\r\n]/g, ' ')}` : `hard:${Number(on)}`;
        const r = await this.move(agent, ['await', agent, task, this.epochOf(agent, task), dep], task);
        if (r.error) return this.refusedText(r.error);
        this.emit({ type: 'swarm.status', task, status: 'blocked', agent, waitsFor: Number(on) });
        return { ok: true, summary: `t${task} waits for t${on}`, output: `Task ${task} is paused until task ${on} is ready. Call swarm_resume then.` };
      },
      swarm_resume: async ({ task }) => {
        const r = await this.move(agent, ['resume', agent, task, this.epochOf(agent, task)], task);
        if (r.error) return this.refusedText(r.error);
        this.emit({ type: 'swarm.status', task, status: 'running', agent });
        return { ok: true, summary: `resumed t${task}`, output: `Task ${task} is running again.` };
      },
      swarm_release: async ({ task }) => {
        const r = await this.move(agent, ['release', agent, task, this.epochOf(agent, task)], task);
        if (r.error) return this.refusedText(r.error, agent, task);
        this.held.delete(task);
        await this.undo(agent, task);
        this.emit({ type: 'swarm.status', task, status: 'todo', agent });
        return { ok: true, summary: `released t${task}`, output: `Task ${task} is back on the board; your changes for it were undone.` };
      },
      swarm_say: async ({ text }) => {
        // (models often begin with their own name, which the board already shows: "B: …" becomes "…")
        const t = String(text || '').replace(/\s+/g, ' ').trim().replace(new RegExp(`^(${agent}\\s*[:：]\\s*)+`), '').slice(0, 200);
        this.messages.push({ from: agent, text: t });
        this.emit({ type: 'swarm.say', agent, text: t });
        return { ok: true, summary: 'said', output: 'Sent.' };
      },
      swarm_done: async () => {
        this.quit.add(agent);
        return { ok: true, summary: 'done', output: 'Noted. You will be asked again only if new work appears.' };
      },
    };
    for (const k of Object.keys(H)) {
      const fn = H[k];
      H[k] = async (args) => {
        await this.touch(agent);
        return fn(args);
      };
    }
    return H;
  }

  // a write by this agent: only when one of its tasks holds the path right now (one step with the check). Its own
  // scratch folder is not part of any task: a write there goes through without the kernel
  guardFor(agent) {
    return async (abs, run) => {
      const sc = this.scratch.get(agent);
      if (sc) {
        const r = path.relative(sc, path.resolve(abs));
        if (r && !r.startsWith('..') && !path.isAbsolute(r)) return { result: await run() };
      }
      const rel = this.relOf(agent, abs);
      if (!rel) return { refused: 'the path is outside your working folder' };
      const key = this.keyOf(rel);
      await this.touch(agent);
      for (const [task, h] of this.held) {
        if (h.agent !== agent) continue;
        const ok = await this.gate.withTask(task, () => this.gate.covers(task, h.epoch, key));
        if (ok) return { result: await this.gate.withTask(task, run) };
      }
      return { refused: `none of your tasks holds ${rel} (use swarm_acquire first)` };
    };
  }

  async agentRound(agent, round) {
    const H = this.handlers(agent);
    const extraTools = TOOLS.map((def) => ({ def, run: (args) => H[def.function.name](args || {}) }));
    const L = this.lang;
    const root = this.roots.get(agent).root;
    const scratch = this.scratchFor(agent);
    // the scratch folder itself is named by our loop's system prompt (prompt.js scratchLines); here only how it
    // differs in a Swarm: no swarm_acquire for it, and it never reaches the folder
    const scratchNote = scratch ? `\n${L === 'en' ? 'Temporary files (notes, logs) go in your scratch folder, not in the working folder. Writing there needs no swarm_acquire; it never goes into the shared branch.' : '一時ファイル（メモ・ログ）は、作業フォルダではなく作業場所（scratch）に置く。作業場所に書くのに swarm_acquire はいらない。作業場所のファイルは共有ブランチに入らない。'}` : '';
    // the first agent of round 1 moves alone: it splits the goal into tasks and keeps one, so the others have work
    const first = round === 1 && agent === NAMES[0];
    const firstNote = first
      ? (L === 'en' ? `\nYou move first, alone. Split the goal into tasks that can run in parallel and post them all (files that depend on each other can be one task). Then claim at most one of them; the other ${this.n - 1} agents take the rest.` : `\nあなたが最初に1人で動く。目標を、並行して進められるタスクに分けて全部出す（互いに関係するファイルは1つのタスクにしてよい）。そのあと自分で取るのは1つまで。残りはほかの ${this.n - 1} 人が取る。`)
      : '';
    const prompt = round === 1
      ? (L === 'en' ? `Goal: ${this.goal}\nYou are agent ${agent} of ${this.n}. Working folder: ${root}\nRead the board with swarm_board, then act.${firstNote}` : `目標: ${this.goal}\nあなたは ${this.n} 人のうちの ${agent}。作業フォルダ: ${root}\nswarm_board で盤面を読んでから動いて。${firstNote}`)
      : (L === 'en' ? `Round ${round}. The board may have changed. Read swarm_board and continue; call swarm_done when nothing is left for you.` : `ラウンド ${round}。盤面が変わっているかもしれない。swarm_board を読んで続けて。自分の仕事がもうなければ swarm_done を呼んで。`);
    // our loop takes no separate system text: the Swarm's rules go first in the message
    await this.runner({
      messages: [{ role: 'user', content: `${SYSTEM[L].replace('{lease}', String(Math.round(this.lease / 1000)))}${scratchNote}\n\n${prompt}` }],
      emit: () => {},
      signal: this.ac.signal,
      approve: async ({ tool }) => (tool === 'write_file' || tool === 'edit_file' ? 'allow' : 'deny'),
      workspace: root,
      model: this.model,
      effort: null,
      replyLang: resolveReplyLang(L, L),
      harnessSession: null,
      onHarnessSession: () => {},
      permission: 'edit',
      maxSteps: 24,
      system: SYSTEM[L],
      worker: null,
      equipKit: null,
      guardWrite: this.guardFor(agent),
      extraTools,
      scratch,
    });
  }

  // the mock model: three agents with a fixed small policy, through the same handlers and write guard
  async mockPlay(agents) {
    const [A, B, C] = agents;
    const h = Object.fromEntries(agents.map((x) => [x, this.handlers(x)]));
    if (/\[reclaim\]/.test(this.goal)) return this.mockReclaim(agents, h);
    const step = async () => {
      if (this.ac.signal.aborted) throw Object.assign(new Error('stopped'), { code: 'stopped' });
      await sleep(Number(process.env.CRUNCH_MOCK_SPEED) ? 20 : 120);
    };
    const write = async (agent, rel, content) => {
      const abs = path.resolve(this.roots.get(agent).root, rel);
      return this.guardFor(agent)(abs, async () => {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
      });
    };
    await h[A].swarm_say({ text: this.lang === 'en' ? 'I will post what is needed' : '必要な仕事を出す' });
    await h[A].swarm_post({ title: 'outline', deps: [] });
    await h[A].swarm_post({ title: 'notes', deps: [{ task: 1, kind: 'artifact', name: 'outline' }] });
    await h[C].swarm_post({ title: 'Outline!', deps: [] }); // the same work again: not posted
    await step();
    await h[B].swarm_claim({ task: 1 });
    // one holder only: C claims first, A second (in this order: claims sent at once would race on the clock tick)
    await h[C].swarm_claim({ task: 2 });
    await h[A].swarm_claim({ task: 2 });
    await h[C].swarm_start({ task: 2 }); // refused: the outline is not there yet
    await step();
    await h[B].swarm_start({ task: 1 });
    await write(B, 'swarm-out/outline.md', '# Outline\n'); // refused: not acquired yet
    await h[B].swarm_acquire({ task: 1, paths: ['swarm-out/outline.md'] });
    await write(B, 'swarm-out/outline.md', `# Outline\n\n${this.goal}\n`);
    await h[B].swarm_publish({ task: 1, name: 'outline', summary: 'the outline' });
    await step();
    await h[C].swarm_start({ task: 2 });
    await h[C].swarm_acquire({ task: 2, paths: ['swarm-out/notes.md'] });
    await write(C, 'swarm-out/notes.md', '# Notes\n');
    await h[B].swarm_finish({ task: 1, ok: true, summary: 'outline written' });
    await step();
    await h[C].swarm_finish({ task: 2, ok: true, summary: 'notes written' });
    for (const x of agents) await h[x].swarm_done();
  }

  // [reclaim]: B takes a task and goes silent; C must wait for the lease, then the kernel takes it back for C
  async mockReclaim(agents, h) {
    const [A, B, C] = agents;
    const abs = (agent, rel) => path.resolve(this.roots.get(agent).root, rel);
    const write = (agent, rel, content) =>
      this.guardFor(agent)(abs(agent, rel), async () => {
        fs.mkdirSync(path.dirname(abs(agent, rel)), { recursive: true });
        fs.writeFileSync(abs(agent, rel), content);
      });
    await h[A].swarm_post({ title: 'stale work', deps: [] });
    await h[B].swarm_claim({ task: 1 });
    await h[B].swarm_start({ task: 1 });
    await h[B].swarm_acquire({ task: 1, paths: ['swarm-out/stale.md'] });
    await write(B, 'swarm-out/stale.md', 'from B\n'); // B goes silent after this
    const early = await h[C].swarm_claim({ task: 1 }); // refused: the lease has time left
    this.mockNotes = { early: early.summary };
    await sleep(this.lease + 250);
    await h[C].swarm_claim({ task: 1 }); // the kernel takes it back, then C holds it
    await h[C].swarm_start({ task: 1 });
    this.mockNotes.late = (await h[B].swarm_finish({ task: 1, ok: true })).output; // refused: B is not the owner
    await h[C].swarm_acquire({ task: 1, paths: ['swarm-out/stale.md'] });
    await write(C, 'swarm-out/stale.md', `from C: ${this.goal}\n`);
    await h[C].swarm_finish({ task: 1, ok: true, summary: 'done after the take-back' });
    for (const x of agents) await h[x].swarm_done();
  }

  async rounds(agents) {
    for (let round = 1; round <= 4 && !this.ac.signal.aborted; round++) {
      const active = agents.filter((a) => !this.quit.has(a));
      if (!active.length) break;
      const turn = (a) =>
        this.agentRound(a, round).catch((err) => {
          // a turn that failed (the model could not be reached, …): said on the board and in the summary
          if (this.ac.signal.aborted) return;
          const message = String((err && err.message) || err).slice(0, 300);
          this.errors.push({ agent: a, round, message });
          this.emit({ type: 'swarm.error', agent: a, message });
        });
      // round 1: the first agent reads the empty board and posts first, then the others see its tasks
      if (round === 1) {
        await turn(active[0]);
        await Promise.all(active.slice(1).map(turn));
      } else await Promise.all(active.map(turn));
      const tasks = await this.boardTasks();
      // every agent failed this round and nothing is on the board: stop instead of trying again
      if (this.errors.filter((e) => e.round === round).length === active.length && !tasks.length) return 'failed';
      if (tasks.length && tasks.every((t) => t.status === 'done' || t.status === 'cancelled')) break;
    }
    return 'done';
  }

  async play() {
    const agents = NAMES.slice(0, this.n);
    const mockAgents = agents.length >= 3 ? agents : [...agents, 'C'].slice(0, 3);
    const info = this.gate.info;
    const who = this.model.provider === 'mock' ? mockAgents : agents;
    this.emit({ type: 'swarm.start', goal: this.goal, live: true, branch: this.iso.branch, agents: who.map((id) => ({ id, role: 'free' })), kernel: { version: info.version, theorems: info.theorems.length } });
    const timer = setTimeout(() => this.ac.abort(), this.timeoutMs);
    timer.unref();
    let status = 'done';
    try {
      await this.setup(who);
      if (this.ac.signal.aborted) throw Object.assign(new Error('stopped'), { code: 'stopped' });
      if (this.model.provider === 'mock') await this.mockPlay(mockAgents);
      else status = await this.rounds(agents);
      await this.chain;
      if (this.ac.signal.aborted) status = this.stopped ? 'stopped' : 'timeout';
    } catch (err) {
      status = this.stopped ? 'stopped' : err && err.code === 'kernelDown' ? 'kernel-down' : this.ac.signal.aborted ? 'timeout' : 'failed';
      if (status === 'failed') this.errors.push({ agent: '-', round: 0, message: String((err && err.message) || err).slice(0, 300) });
    } finally {
      clearTimeout(timer);
    }
    await this.end(status);
  }

  // the MERGE TITAN before the merge into the folder, in the starting session's permission mode
  async askMerge(changed) {
    const { baseCommit, branch } = this.iso;
    const stat = await this.wts.diffStat(baseCommit, this.int.branch);
    const dels = await this.wts.deletions(baseCommit, this.int.branch);
    const done = [...this.tasks.entries()].filter(([, m]) => m.doneBy && m.summary !== undefined);
    const lines = done.map(([id, m]) => `t${id} ${m.title.slice(0, 60)} · ${m.doneBy}`);
    const wait = new AbortController();
    const timer = setTimeout(() => wait.abort(), MERGE_WAIT);
    timer.unref();
    const onStop = () => wait.abort();
    this.stopAc.signal.addEventListener('abort', onStop, { once: true });
    try {
      return await requestApproval({
        id: `swarm-merge-${this.id}`,
        tool: 'merge_worktree',
        noAlways: true,
        scope: this.session ? this.session.id : `swarm-${this.id}`,
        mode: this.session ? this.session.mode() : 'ask',
        signal: wait.signal,
        emit: (ev) => this.emit(ev),
        details: {
          target: `SWARM → ${branch}`,
          preview: [...lines, '', stat].join('\n').slice(0, 4000),
          risk: dels > 0 || changed.length > 25 ? 'high' : 'medium',
          note: `SWARM ${this.id} · ${changed.length} file${changed.length === 1 ? '' : 's'}`,
        },
      });
    } finally {
      clearTimeout(timer);
      this.stopAc.signal.removeEventListener('abort', onStop);
    }
  }

  // the shared branch into the folder (done or time limit), worktrees away, the kernel log saved
  async finishFiles(status) {
    if (!this.wts || !this.int) return { status: 'none' };
    const { repo, baseCommit, branch } = this.iso;
    let merge = { status: 'none' };
    const n = await this.wts.count(baseCommit, this.int.branch);
    if (n > 0 && (status === 'done' || status === 'timeout')) {
      const changed = await this.wts.changedFiles(baseCommit, this.int.branch);
      const dirty = new Set(await dirtyFiles(repo));
      const overlap = changed.filter((f) => dirty.has(f));
      if (overlap.length) merge = { status: 'blocked-dirty', files: overlap.slice(0, 8) };
      else if ((await this.askMerge(changed)) === 'deny') merge = { status: 'denied' };
      else merge = await this.wts.mergeIntoFolder({ ref: this.int.branch, message: `Crunch Code Swarm: ${this.goal.slice(0, 72)} (${this.id})`, branch });
      if (merge.status === 'merged') merge.files = changed.slice(0, 20);
    } else if (n > 0) merge = { status: 'kept' };
    // branches: the shared one stays unless it is in the folder now; an agent's stays when a merge of its failed
    const keep = new Set();
    if (n > 0 && merge.status !== 'merged') {
      keep.add(this.int.branch);
      merge.branch = this.int.branch;
    }
    for (const f of this.mergeFails) keep.add(this.roots.get(f.agent).branch);
    await this.wts.removeAll().catch(() => {});
    await this.wts.deleteBranches(keep).catch(() => {});
    return merge;
  }

  async end(status) {
    if (this.merger) await this.gate.move(['finish', MERGER, this.merger.m, this.merger.epoch, 'ok'], MERGER).catch(() => {});
    let tasks = [];
    try {
      tasks = await this.boardTasks();
    } catch {
      /* the kernel is gone */
    }
    let merge = { status: 'none' };
    try {
      merge = await this.finishFiles(status);
    } catch (err) {
      merge = { status: 'failed', note: String((err && err.message) || err).slice(0, 200) };
    }
    const log = this.gate.log;
    saveSwarmLog(this.id, log);
    this.saveRecord(status);
    // GUILD → KERNEL counts what the kernel checked and refused for real agents (the demo is scripted: not counted)
    const byError = {};
    for (const r of this.gate.rejects) byError[r.error] = (byError[r.error] || 0) + 1;
    recordKernelRun({ mode: 'enforced', checked: log.filter((e) => e.res).length, byError }, 'swarm');
    this.summary = { status, merge, mockNotes: this.mockNotes || null, mergeFails: this.mergeFails, errors: this.errors.slice(0, 10), moves: log.filter((e) => e.res && !e.line.startsWith('covers')).length, covers: log.filter((e) => e.line.startsWith('covers')).length, refused: this.gate.rejects.length, refusals: this.gate.rejects.map((r) => r.error), tasks: tasks.map((t) => t.status), log };
    this.gate.close();
    this.emit({ type: 'swarm.end', status, merge, moves: this.summary.moves, refused: this.summary.refused, tasks: this.summary.tasks });
    this.finished();
  }
}
