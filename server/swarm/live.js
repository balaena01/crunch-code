// The Swarm, round 2: agents decide their own moves. Each agent is one of our own models running our agent
// loop with the Swarm's moves as tools (read the board, post a task, claim, start, take resources, publish
// an artifact, finish, wait for another task, release, say something, done) next to the usual file tools.
// Nothing is scripted: who posts what, who takes what, and when they talk is up to the models.
//
// Every move goes through the kernel in enforced mode (server/kernel/gate.js): a refused move is not made,
// and the agent gets the reason back as the tool's result. A file write happens only when, right then, the
// kernel says this agent's task holds that path (covers), checked and written as one step. Commands are
// refused. Without a kernel the Swarm does not run.
//
// With the mock model there is no language model to decide: a small fixed policy plays three agents instead
// (for tests and the demo), through the same tool handlers.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setMaxListeners } from 'node:events';
import { Gate, GateRefused } from '../kernel/gate.js';
import { normPath } from '../kernel/index.js';
import { SwarmEvents } from './events.js';
import { resolveReplyLang } from '../languages.js';

const LEASE = 10 * 60 * 1000;
const NAMES = ['A', 'B', 'C', 'D', 'E'];

const SYSTEM = {
  ja: [
    'あなたは Swarm の AI の1人。計画役はいない。複数の AI が1つの目標に向けて、タスクを出し、取り、仕事をして、終える。',
    '使える操作（道具）:',
    '- swarm_board: 盤面（タスク・状態・持ち主・依存・成果物・最近の発言）を読む。最初に必ず読む。',
    '- swarm_post: 必要な仕事をタスクとして出す。依存（hard: 相手が done / artifact: 相手がその名前の成果物を出した / soft: 記録だけ）を付けられる。',
    '- swarm_claim → swarm_start: タスクを取って始める。依存が満たされるまで start は拒否される。',
    '- swarm_acquire: ファイルに書く前に、そのパスを取る。取っていないパスへの書き込みは拒否される。',
    '- swarm_publish: 途中の成果物を名前付きで出す（その名前を待つタスクが始められる）。',
    '- swarm_finish: 終える（ok と短い要約）。取った資源は自動で返る。',
    '- swarm_await: 実行中のタスクを止めて、別のタスクを待つ。待つものがそろったら swarm_resume。',
    '- swarm_release: 取ったタスクを戻す。swarm_say: 他の AI に向けて短く書く。swarm_done: もう自分の仕事がないときに呼ぶ。',
    '規則: 拒否された操作は実行されていない。理由を読んで、別の操作にする。同じタスクを2人で取ることはできない。コマンドは実行できない。',
    '書くファイルは作業フォルダの中だけ。1つの操作で1つのことをする。',
  ].join('\n'),
  en: [
    'You are one agent of a Swarm. There is no planner: several agents post, take, work on and finish tasks toward one goal.',
    'Your operations (tools):',
    '- swarm_board: read the board (tasks, status, holder, dependencies, artifacts, recent messages). Read it first.',
    '- swarm_post: post work that is needed as a task, with dependencies (hard: the other is done / artifact: the other published that artifact / soft: noted only).',
    '- swarm_claim then swarm_start: take a task and begin. A start is refused until its dependencies are met.',
    '- swarm_acquire: take a path before you write it. A write to a path you do not hold is refused.',
    '- swarm_publish: publish a named intermediate result (tasks waiting for that name can start).',
    '- swarm_finish: end the task (ok and a short summary). Its resources are given back.',
    '- swarm_await: pause a running task to wait for another task; swarm_resume once it is there.',
    '- swarm_release: give a task back. swarm_say: a short message to the others. swarm_done: call when nothing is left for you.',
    'Rules: a refused operation was not carried out; read the reason and use a different operation. Two agents cannot hold one task. Commands cannot be run.',
    'Write files only inside the working folder. One operation does one thing.',
  ].join('\n'),
};

const TOOLS = [
  ['swarm_board', 'Read the board: tasks, their status, holder, dependencies, artifacts, and recent messages.', {}],
  ['swarm_post', 'Post a task for work that is needed.', { title: { type: 'string' }, deps: { type: 'array', items: { type: 'object', properties: { task: { type: 'integer' }, kind: { type: 'string', enum: ['hard', 'artifact', 'soft'] }, name: { type: 'string' } }, required: ['task', 'kind'] } } }, ['title']],
  ['swarm_claim', 'Take a task nobody holds.', { task: { type: 'integer' } }, ['task']],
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

// goal, workspace (an existing folder), model (resolved), runner (server/index.js runTurn), agents (2..5)
export async function startLiveSwarm({ goal, workspace, model, runner, agents = 3, lang = 'ja', timeoutMs = 8 * 60 * 1000 }) {
  if (!goal || !String(goal).trim()) return { error: 'goal' };
  if (!workspace || !fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) return { error: 'workspace' };
  if (model.provider === 'harness') return { error: 'model' };
  const gate = await Gate.open('enforced').catch(() => null);
  if (!gate) return { error: 'kernel' };
  const id = `s${crypto.randomBytes(3).toString('hex')}`;
  const run = new LiveSwarm({ id, gate, goal: String(goal).slice(0, 400), workspace, model, runner, n: Math.max(2, Math.min(5, Number(agents) || 3)), lang: lang === 'en' ? 'en' : 'ja', timeoutMs });
  runs.set(id, run);
  for (const old of [...runs.keys()].slice(0, Math.max(0, runs.size - 5))) runs.delete(old);
  run.play().catch(() => {});
  return { id };
}

class LiveSwarm extends SwarmEvents {
  constructor(o) {
    super();
    Object.assign(this, o);
    this.tasks = new Map(); // kernel id → { title, by, deps, artifacts: {name: summary}, summary }
    this.held = new Map(); // kernel id → { agent, epoch }
    this.messages = [];
    this.quit = new Set(); // agents that said swarm_done
    this.errors = [];
    this.ac = new AbortController();
    setMaxListeners(100, this.ac.signal); // every model request of every agent listens on this one signal
  }

  // one move through the gate; the reason comes back to the agent when it is refused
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

  refusedText(error) {
    return { ok: false, summary: `refused: ${error}`, output: `The kernel refused this operation (${error}). It was not carried out. Read swarm_board and use a different operation.` };
  }

  epochOf(agent, task) {
    const h = this.held.get(task);
    return h && h.agent === agent ? h.epoch : 0;
  }

  async board(agent) {
    const dump = await this.gate.dump();
    const tasks = dump.tasks.map((t) => {
      const meta = this.tasks.get(t.id) || {};
      return { id: t.id, title: meta.title || '', status: t.status, holder: t.owner, deps: t.deps.map((d) => ({ task: d.on, kind: d.kind === 'art' ? 'artifact' : d.kind, ...(d.name ? { name: d.name } : {}) })), artifacts: meta.artifacts || {}, summary: meta.summary || '' };
    });
    return { goal: this.goal, you: agent, folder: this.workspace, tasks, yours: tasks.filter((t) => t.holder === agent).map((t) => t.id), messages: this.messages.slice(-12) };
  }

  // the tool handlers, the same for a model and for the mock policy
  handlers(agent) {
    const H = {
      swarm_board: async () => ({ ok: true, summary: 'board', output: JSON.stringify(await this.board(agent)) }),
      swarm_post: async ({ title, deps = [] }) => {
        const ds = (Array.isArray(deps) ? deps : []).slice(0, 6).map((d) => (d.kind === 'artifact' ? `art:${Number(d.task)}:${String(d.name || 'result').replace(/[\t:\r\n]/g, ' ')}` : `${d.kind === 'soft' ? 'soft' : 'hard'}:${Number(d.task)}`));
        const r = await this.move(agent, ['post', agent, 3, ...ds]);
        if (r.error) return this.refusedText(r.error);
        const t = r.res.id;
        const parsed = ds.map((x) => {
          const [kind, on, ...name] = x.split(':');
          return { on: Number(on), kind, ...(name.length ? { name: name.join(':') } : {}) };
        });
        this.tasks.set(t, { title: String(title || '').slice(0, 120), by: agent, deps: parsed, artifacts: {}, summary: '' });
        this.emit({ type: 'swarm.post', agent, task: t, title: String(title || '').slice(0, 120), deps: parsed });
        return { ok: true, summary: `posted t${t}`, output: `Posted task ${t}.` };
      },
      swarm_claim: async ({ task }) => {
        const r = await this.move(agent, ['claim', agent, task, LEASE], task);
        if (r.error) return this.refusedText(r.error);
        this.held.set(task, { agent, epoch: r.res.epoch });
        this.emit({ type: 'swarm.status', task, status: 'claimed', agent });
        return { ok: true, summary: `claimed t${task}`, output: `You hold task ${task}.` };
      },
      swarm_start: async ({ task }) => {
        const r = await this.move(agent, ['start', agent, task, this.epochOf(agent, task)], task);
        if (r.error) return this.refusedText(r.error);
        this.emit({ type: 'swarm.status', task, status: 'running', agent });
        // an artifact feeding this task: show it flowing from the agent who made it
        for (const d of (this.tasks.get(task) || {}).deps || []) {
          const from = this.tasks.get(d.on);
          if (d.kind === 'art' && from && from.doneBy && from.doneBy !== agent) this.emit({ type: 'swarm.flow', from: from.doneBy, to: agent, artifact: d.name });
        }
        return { ok: true, summary: `started t${task}`, output: `Task ${task} is running.` };
      },
      swarm_acquire: async ({ task, paths = [] }) => {
        const keys = (Array.isArray(paths) ? paths : []).slice(0, 8).map((p) => `x:fs:${normPath(path.resolve(this.workspace, String(p)))}`);
        if (!keys.length) return { ok: false, summary: 'no paths', output: 'Give at least one path.' };
        const r = await this.move(agent, ['acquire', agent, task, this.epochOf(agent, task), ...keys], task);
        if (r.error) return this.refusedText(r.error);
        if (r.res.granted === false) {
          this.emit({ type: 'swarm.refused', agent, move: 'acquire', task, error: 'busy' });
          return this.refusedText('busy: another task holds one of these paths; wait or choose other paths');
        }
        this.emit({ type: 'swarm.lock', agent, task, key: paths.join(', '), on: true });
        return { ok: true, summary: `holds ${paths.join(', ')}`, output: `Task ${task} holds ${paths.join(', ')} for writing.` };
      },
      swarm_publish: async ({ task, name, summary = '' }) => {
        const n = String(name || 'result').replace(/[\t\r\n]/g, ' ').slice(0, 60);
        const r = await this.move(agent, ['publish', agent, task, this.epochOf(agent, task), n], task);
        if (r.error) return this.refusedText(r.error);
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
        if (r.error) return this.refusedText(r.error);
        const meta = this.tasks.get(task);
        if (meta) Object.assign(meta, { summary: String(summary).slice(0, 300), doneBy: agent });
        this.held.delete(task);
        this.emit({ type: 'swarm.status', task, status: ok ? 'done' : 'failed', agent });
        this.emit({ type: 'swarm.lock', agent, task, key: '', on: false });
        return { ok: true, summary: `finished t${task}`, output: `Task ${task} is ${ok ? 'done' : 'failed'}.` };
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
        if (r.error) return this.refusedText(r.error);
        this.held.delete(task);
        this.emit({ type: 'swarm.status', task, status: 'todo', agent });
        return { ok: true, summary: `released t${task}`, output: `Task ${task} is back on the board.` };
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
    return H;
  }

  // a write by this agent: only when one of its tasks holds the path right now (one step with the check)
  guardFor(agent) {
    return async (abs, run) => {
      const key = `fs:${normPath(abs)}`;
      for (const [task, h] of this.held) {
        if (h.agent !== agent) continue;
        const ok = await this.gate.withTask(task, () => this.gate.covers(task, h.epoch, key));
        if (ok) return { result: await this.gate.withTask(task, run) };
      }
      return { refused: `none of your tasks holds ${path.relative(this.workspace, abs) || abs} (use swarm_acquire first)` };
    };
  }

  async agentRound(agent, round) {
    const H = this.handlers(agent);
    const extraTools = TOOLS.map((def) => ({ def, run: (args) => H[def.function.name](args || {}) }));
    const L = this.lang;
    const prompt = round === 1
      ? (L === 'en' ? `Goal: ${this.goal}\nYou are agent ${agent} of ${this.n}. Working folder: ${this.workspace}\nRead the board with swarm_board, then act.` : `目標: ${this.goal}\nあなたは ${this.n} 人のうちの ${agent}。作業フォルダ: ${this.workspace}\nswarm_board で盤面を読んでから動いて。`)
      : (L === 'en' ? `Round ${round}. The board may have changed. Read swarm_board and continue; call swarm_done when nothing is left for you.` : `ラウンド ${round}。盤面が変わっているかもしれない。swarm_board を読んで続けて。自分の仕事がもうなければ swarm_done を呼んで。`);
    // our loop takes no separate system text: the Swarm's rules go first in the message
    await this.runner({
      messages: [{ role: 'user', content: `${SYSTEM[L]}

${prompt}` }],
      emit: () => {},
      signal: this.ac.signal,
      approve: async ({ tool }) => (tool === 'write_file' || tool === 'edit_file' ? 'allow' : 'deny'),
      workspace: this.workspace,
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
    });
  }

  // the mock model: three agents with a fixed small policy, through the same handlers and write guard
  async mockPlay(agents) {
    const [A, B, C] = agents;
    const h = Object.fromEntries(agents.map((x) => [x, this.handlers(x)]));
    const write = async (agent, rel, content) => {
      const abs = path.resolve(this.workspace, rel);
      return this.guardFor(agent)(abs, async () => {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
      });
    };
    await h[A].swarm_say({ text: this.lang === 'en' ? 'I will post what is needed' : '必要な仕事を出す' });
    await h[A].swarm_post({ title: 'outline', deps: [] });
    await h[A].swarm_post({ title: 'notes', deps: [{ task: 0, kind: 'artifact', name: 'outline' }] });
    await h[B].swarm_claim({ task: 0 });
    await Promise.all([h[C].swarm_claim({ task: 1 }), h[A].swarm_claim({ task: 1 })]); // one holder only
    await h[C].swarm_start({ task: 1 }); // refused: the outline is not there yet
    await h[B].swarm_start({ task: 0 });
    await write(B, 'swarm-out/outline.md', '# Outline\n'); // refused: not acquired yet
    await h[B].swarm_acquire({ task: 0, paths: ['swarm-out/outline.md'] });
    await write(B, 'swarm-out/outline.md', `# Outline\n\n${this.goal}\n`);
    await h[B].swarm_publish({ task: 0, name: 'outline', summary: 'the outline' });
    await h[C].swarm_start({ task: 1 });
    await h[C].swarm_acquire({ task: 1, paths: ['swarm-out/notes.md'] });
    await write(C, 'swarm-out/notes.md', '# Notes\n');
    await h[B].swarm_finish({ task: 0, ok: true, summary: 'outline written' });
    await h[C].swarm_finish({ task: 1, ok: true, summary: 'notes written' });
    for (const x of agents) await h[x].swarm_done();
  }

  async play() {
    const agents = NAMES.slice(0, this.n);
    const info = this.gate.info;
    this.emit({ type: 'swarm.start', goal: this.goal, live: true, agents: agents.map((id) => ({ id, role: 'free' })), kernel: { version: info.version, theorems: info.theorems.length } });
    const timer = setTimeout(() => this.ac.abort(), this.timeoutMs);
    timer.unref();
    let status = 'done';
    try {
      if (this.model.provider === 'mock') await this.mockPlay(agents.length >= 3 ? agents : [...agents, 'C'].slice(0, 3));
      else {
        for (let round = 1; round <= 4 && !this.ac.signal.aborted; round++) {
          const active = agents.filter((a) => !this.quit.has(a));
          if (!active.length) break;
          await Promise.all(
            active.map((a) =>
              this.agentRound(a, round).catch((err) => {
                // a turn that failed (the model could not be reached, …): said on the board and in the summary
                const message = String((err && err.message) || err).slice(0, 300);
                this.errors.push({ agent: a, round, message });
                this.emit({ type: 'swarm.error', agent: a, message });
              }),
            ),
          );
          // every agent failed this round and nothing is on the board: stop instead of trying again
          if (this.errors.filter((e) => e.round === round).length === active.length && !(await this.gate.dump()).tasks.length) {
            status = 'failed';
            break;
          }
          const dump = await this.gate.dump();
          const open = dump.tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled').length;
          if (dump.tasks.length && !open) break;
        }
      }
      if (this.ac.signal.aborted) status = 'timeout';
    } catch (err) {
      status = err && err.code === 'kernelDown' ? 'kernel-down' : 'failed';
    } finally {
      clearTimeout(timer);
    }
    await this.end(status);
  }

  async end(status) {
    let dump = null;
    try {
      dump = await this.gate.dump();
    } catch {
      /* the kernel is gone */
    }
    const log = this.gate.log;
    this.summary = { status, errors: this.errors.slice(0, 10), moves: log.filter((e) => e.res && !e.line.startsWith('covers')).length, covers: log.filter((e) => e.line.startsWith('covers')).length, refused: this.gate.rejects.length, refusals: this.gate.rejects.map((r) => r.error), tasks: dump ? dump.tasks.map((t) => t.status) : [], log };
    this.gate.close();
    this.emit({ type: 'swarm.end', status, moves: this.summary.moves, refused: this.summary.refused, tasks: this.summary.tasks });
    this.finished();
  }
}
