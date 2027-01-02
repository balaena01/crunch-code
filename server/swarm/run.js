// The Swarm as one session turn. Several agents post, take, work on and finish tasks toward the session's prompt.
// Agents use our loop, the mock, or Claude Code, Codex and Grok Build with the Swarm tools over MCP.
// Every task operation goes through the kernel in enforced mode (server/kernel/gate.js). The agent sees any refusal.
//
// No rounds. Each agent works in long turns. While a turn runs, three kinds of note reach it by interrupting (the
// TELL NOW path, agent.inbox): a message to it, something it waited for is there, a task of its was taken back. A
// note it has not got yet is also added after its next swarm_* result. An agent whose turn ended (idle) is woken
// with a new turn (its conversation goes on) when a note for it comes, or when free work appears that the agents at
// work will not take. The Swarm ends when no agent works and nothing would wake one. No time limit unless GUILD →
// SETTINGS sets one; STOP is the session's STOP.
//
// Leases: a claim holds a task for the lease (3 minutes) on the kernel's clock. It is renewed while the holder's
// turn runs and sends anything (a tool, text, an approval), while the holder waits for a BOSS, and while the task
// waits for something (a dependency, an await). It runs out only when a holder that is not working holds a task
// that could run; then another agent may claim it (the kernel takes it back first: expire).
//
// Files: server/swarm/files.js (each agent's git worktree, the shared branch, the merge into the folder at the end
// after the MERGE TITAN). The board's events go into the session's turn (the LOG, its record); each agent's own
// events go into its AGENT LOG (agent.js), never into the session's stream.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setMaxListeners } from 'node:events';
import { Gate, GateRefused } from '../kernel/gate.js';
import { normPath } from '../kernel/index.js';
import { SWARM_RUNS_DIR, saveSwarmLog, saveAgentLog, writeSwarmRecord } from './events.js';
import { folderStamp, journal } from './resume.js';
import { detect } from '../orchestrator/worktree.js';
import { requestApproval } from '../approvals.js';
import { recordKernelRun } from '../kernel/stats.js';
import { scratchDirOf, describeForApproval, executeTool } from '../tools.js';
import { msg } from '../i18n.js';
import { contentText, messageTokens } from '../tokens.js';
import { resolveReplyLang } from '../languages.js';
import { GitPlace } from './files.js';
import { SwarmAgent } from './agent.js';
import { systemText, firstPrompt, wakePrompt, noteBlock, harnessRules, TOOLS, commandDef } from './prompts.js';
import { isCrunchShAvailable } from '../sh/index.js';
import { runMockSwarmTurn } from './mockagents.js';
import { fenceOf, allocPorts, Backgrounds } from './commands.js';
import { swarmKit, scrubToken } from './mcp.js';
import { folderRefusal, savepointLimits, prepareSavePoint, recordSavePoint, reopenSavePoint, dropSavePoint, savepointEnd, SavePointPlace, savepointLinkDirs, SP_DEFAULTS } from './savepoint.js';
import { nearLimit, limitHolds } from '../usage.js';
import { SWARM_LIMIT_DEFAULTS, swarmLimits } from './limits.js';
import { verifySwarmGoal } from './verification.js';
import { cleanText } from '../diagnostics.js';
import { releaseTask } from './release.js';
import { cancelTask } from './cancel.js';
import { SwarmWindowWatcher } from './watch.js';
import { swarmMouseAgentId } from '../computer-use.js';
import { DETAIL_MAX, cleanCheck, cleanTitle, detectCheck, checkLine, goalTitle, checkCommandOf, checkDue, runCheck, lastCheckOf, resultLines } from './check.js';
import { SWARM_AGENT_NAMES, SWARM_AGENT_SET, SWARM_MIN_AGENTS, SWARM_MAX_AGENTS } from './names.js';

export const NAMES = SWARM_AGENT_NAMES;
// savepoint*: the SAVE POINT (a folder that is not a git repository): days kept after its last action, the check's
// limits (files, MB) and the size over which a file is not recorded (MB)
export const SWARM_DEFAULTS = { agents: 3, ...SWARM_LIMIT_DEFAULTS, stepsPerTurn: 0, leaseSec: 180, savepointDays: SP_DEFAULTS.days, savepointFiles: SP_DEFAULTS.files, savepointMB: SP_DEFAULTS.mb, savepointBigMB: SP_DEFAULTS.bigMB };
const MERGE_WAIT = 10 * 60 * 1000; // how long the MERGE TITAN waits for an answer
const MERGER = '@merge';
const SUMMARY_MAX = 500; // characters of a task's summary (swarm_finish)
const MERGER_LEASE = 365 * 24 * 3600 * 1000; // the merger's own task: held for the whole run, however long it is
const MSG_WAKES = 3; // turns in a row an agent is woken by other agents' messages alone, with no accepted operation
export const STEP_LIMIT_STREAK_MAX = 12; // consecutive step-limit auto-continuations allowed on the same runnable task set
const CONVO_MAX = 60000; // tokens: a longer conversation of our loop starts again at the next wake
const STOP_WAIT = 15000; // after STOP or the time limit: how long the agents' turns may take to end
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};
// a title compared for "the same work": case, spaces and punctuation do not count
const sameTitle = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const INACTIVE = new Set(['done', 'failed', 'cancelled']); // there is no retry tool for a failed task
const capExhausted = (t) => !!t && t.status === 'todo' && !t.owner && Number(t.cap) > 0 && Number(t.attempts) >= Number(t.cap);
const finalAttempt = (t) => !!t && Number(t.cap) > 0 && Number(t.attempts) >= Number(t.cap);
// Normalize a relative path (or fs: key) consistently, folding case on win32 so JS checks match the kernel.
export function normRel(p, { caseInsensitive = process.platform === 'win32' } = {}) {
  const s = path.posix.normalize(String(p || '').replace(/\\/g, '/')).replace(/^\/+/, '').replace(/\/+$/, '');
  if (!s || s === '.') return '';
  return caseInsensitive ? s.toLowerCase() : s;
}
// a path (relative to the repository or folder) under one of these (a held file, or a held folder)
export function coveredNorm(f, held, opts) {
  const nf = normRel(f, opts);
  if (!nf) return false;
  for (const h of held) {
    const nh = normRel(h, opts);
    if (nh && (nf === nh || nf.startsWith(`${nh}/`))) return true;
  }
  return false;
}
const covered = (f, held) => coveredNorm(f, held);
const GIT_PART = /(^|\/)\.git(\/|$)/i;
// the harnesses a Swarm agent can be (stage 2): Claude Code, Codex, and Grok Build (ACP); Gemini CLI not yet
const SWARM_HARNESSES = new Set(['claude-code', 'codex', 'grok']);
// a harness's tools that run a command (their results are checked for files changed outside the agent's tasks)
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell', 'Monitor', 'shell']);
const inside = (dir, p) => {
  const r = path.relative(dir, p);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};

// the tools that name a task (task: its number)
const TASK_TOOLS = new Set(['swarm_claim', 'swarm_start', 'swarm_acquire', 'swarm_publish', 'swarm_finish', 'swarm_await', 'swarm_resume', 'swarm_release', 'swarm_cancel']);
// a tool's arguments with the names models often use instead (task_id, message, path…) taken as ours, and a task
// number given as text made a number
export function toolArgs(tool, args) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : {};
  if (a.task == null) {
    const alt = a.task_id ?? a.taskId;
    if (alt != null) a.task = alt;
  }
  if (typeof a.task === 'string' && /^\s*t?\d+\s*$/i.test(a.task)) a.task = Number(a.task.trim().replace(/^t/i, ''));
  if (tool === 'swarm_say' && (a.text == null || a.text === '')) a.text = a.message ?? a.msg ?? a.content ?? a.text;
  if ((tool === 'swarm_acquire' || tool === 'swarm_revert') && a.paths == null) {
    const p = a.path ?? a.files ?? a.file;
    if (p != null) a.paths = Array.isArray(p) ? p : [p];
  }
  return a;
}

// are the dependencies of this task met (dump's task; byId: every task of the dump)
export function depsMet(t, byId) {
  return (t.deps || []).every((d) => {
    const on = byId.get(d.on);
    if (!on) return false;
    if (d.kind === 'soft') return true;
    if (d.kind === 'hard') return on.status === 'done';
    if (d.kind === 'art') return (on.artifacts || []).includes(d.name);
    if (d.kind === 'merge') return !!on.merged;
    return false;
  });
}

// the Swarm settings of GUILD → SETTINGS (orchestrator config `swarm`), with their defaults
export function swarmConfig(config) {
  const c = (config && config.swarm) || {};
  const int = (v, d, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : d);
  return {
    agents: int(c.agents, SWARM_DEFAULTS.agents, SWARM_MIN_AGENTS, SWARM_MAX_AGENTS),
    timeLimitMin: int(c.timeLimitMin, SWARM_DEFAULTS.timeLimitMin, 0, 24 * 60),
    taskLimit: int(c.taskLimit, SWARM_DEFAULTS.taskLimit, 1, 1000),
    turnLimit: int(c.turnLimit, SWARM_DEFAULTS.turnLimit, 0, 5000),
    stepsPerTurn: c.stepsPerTurn === 0 ? 0 : int(c.stepsPerTurn, SWARM_DEFAULTS.stepsPerTurn, 4, 1000),
    leaseSec: int(c.leaseSec, SWARM_DEFAULTS.leaseSec, 30, 3600),
    savepointDays: int(c.savepointDays, SWARM_DEFAULTS.savepointDays, 1, 90),
    savepointFiles: int(c.savepointFiles, SWARM_DEFAULTS.savepointFiles, 1, 10000000),
    savepointMB: int(c.savepointMB, SWARM_DEFAULTS.savepointMB, 1, 1000000),
    savepointBigMB: int(c.savepointBigMB, SWARM_DEFAULTS.savepointBigMB, 1, 4096),
  };
}

export class Swarm {
  // host: SwarmHost; opts as orchestrator.run's: { s, run, content, display, model, uiLang, replyLang, emit, mode }
  constructor(host, { s, run, content, display, model, uiLang, replyLang, emit, mode, resume = null }) {
    this.host = host;
    this.id = `s${crypto.randomBytes(3).toString('hex')}`;
    this.s = s;
    this.sessionId = s.id;
    this.turn = run;
    this.emitS = emit;
    this.mode = mode;
    this.model = model;
    this.uiLang = uiLang === 'en' ? 'en' : 'ja';
    this.replyLang = replyLang;
    // the agents' rules and the report follow the reply language (ja / en), like a RAID's report
    this.lang = replyLang && replyLang.mode === 'fixed' ? (replyLang.lang.id === 'ja' ? 'ja' : 'en') : this.uiLang;
    const rawGoal = contentText(content).trim() || String((display && display.text) || '').trim();
    this.goal = short(rawGoal, 4000);
    // the merge commit's subject when the leader gives no title (check.js goalTitle: the goal's first line that says
    // something; this.goal has its line breaks folded into spaces)
    this.goalTitle = goalTitle(rawGoal);
    this.cfg = swarmConfig(host.config());
    const set = (s.orch && s.orch.swarm) || {};
    this.n = Number.isInteger(set.agents) && set.agents >= SWARM_MIN_AGENTS && set.agents <= SWARM_MAX_AGENTS ? set.agents : this.cfg.agents;
    this.limits = swarmLimits(this.cfg, this.n);
    this.turnCount = 0;
    this.postsPending = 0;
    this.criteria = [];
    this.verification = null;
    // the check (check.js): the leader's command (swarm_set_criteria check), its title for the result, every run of
    // the check ({ command, by, head, code, ok, output, ms, round, … }), the tasks posted to fix a failing one
    this.check = null;
    this.title = null;
    this.checks = [];
    this.fixRounds = 0;
    this.checking = false;
    this.modelRefs = Array.isArray(set.models) ? set.models.slice(0, SWARM_MAX_AGENTS) : [];
    this.agents = new Map(); // id → SwarmAgent
    this.tasks = new Map(); // kernel id → { title, by, deps, artifacts: {name: summary}, summary, paths: Set, doneBy }
    this.held = new Map(); // kernel id → { agent, epoch, deadline, renewed }
    this.committing = new Map(); // agent id → Map(task id → Set(paths being committed in mergeTask))
    this.waiting = new Set(); // "task:epoch" claimed or awaited with something missing: its holder hears when it is there
    this.readyNoted = new Set();
    this.offered = new Map(); // task → Set of agents woken for it that did not take it
    this.capNotified = new Set(); // task ids whose claim-limit exhaustion was reported to the leader
    this.lost = new Map(); // "<agent>:<task>" → the epoch it held before the kernel took the task back
    this.msgs = []; // { n, from, to, re, task, text, t }
    this.kernelOps = 0; // accepted kernel operations so far (the message wakes' limit counts from it)
    this.errors = [];
    this.mergeFails = [];
    this.chain = Promise.resolve(); // merges onto the shared branch, one at a time, in the order tasks finished
    this.depLock = Promise.resolve(); // serializes dependency mutations (swarm_post, swarm_await, swarm_cancel)
    this.agentLocks = new Map(); // agent id → promise tail (serializes worktree undo/acquire/write/sync)
    this.merger = null;
    this.scratch = new Map();
    this.othersGo = false;
    this.turns = new Set(); // the agents' turns now running (promises)
    this.over = false;
    this.ending = false;
    this.stopped = false;
    this.limitReason = null;
    this.ac = new AbortController(); // every agent turn listens on this one signal
    // 50–100 agents each listen on these signals: raise the limit so Node does not warn
    setMaxListeners(Math.max(200, this.n * 8), this.ac.signal);
    this.stopAc = new AbortController(); // STOP only (the time limit does not take back a merge BOSS)
    setMaxListeners(Math.max(200, this.n * 8), this.stopAc.signal);
    this.ticked = -1;
    this.t0 = Date.now();
    this.resume = resume;
    this.activeMs = 0;
    this.clockBase = 0;
    if (resume) {
      const r = resume.record;
      this.goal = r.goal;
      this.lang = r.lang;
      this.cfg = r.cfg;
      this.criteria = r.criteria;
      this.check = r.check || null;
      this.title = r.title || null;
      this.goalTitle = r.goalTitle || goalTitle(r.goal);
      this.checks = Array.isArray(r.checks) ? r.checks : [];
      this.fixRounds = Number.isInteger(r.fixRounds) ? r.fixRounds : 0;
      this.limits = r.limits;
      this.modelRefs = r.models;
      this.n = r.models.length;
      setMaxListeners(Math.max(200, this.n * 8), this.ac.signal, this.stopAc.signal);
      this.turnCount = r.turns;
      this.activeMs = r.activeMs;
      const dumpById = new Map((resume.dump?.tasks || []).map((t) => [t.id, t]));
      this.tasks = new Map(r.tasks.map(([id, m]) => {
        const kt = dumpById.get(id);
        const meta = { ...m, paths: new Set(), dirtyPaths: new Set() };
        if (kt && kt.status === 'cancelled' && !meta.cancelled) {
          meta.cancelled = { by: r.leader || '', reason: '', at: r.savedAt || Date.now() };
          meta.final = true;
          meta.failed = false;
        }
        return [id, meta];
      }));
      this.merger = r.merger;
      this.othersGo = true;
      this.clockBase = Math.max(resume.dump.now, r.clock) + Math.max(0, Date.now() - r.savedAt);
    }
    this.ended = new Promise((resolve) => (this.endNow = (status) => {
      if (this.ending) return;
      this.ending = true;
      resolve(status);
    }));
    this.sched = { running: false, again: false };
    // our own loop's background commands (a server): bg-<n>.log, stop_background, all stopped at the end
    this.bg = new Backgrounds({ onEvent: (e) => this.emit({ type: 'swarm.bg', ...e }), file: path.join(SWARM_RUNS_DIR, this.id, 'bg.json') });
    this.windowWatcher = new SwarmWindowWatcher(this);
    this.cmdSeq = 0;
    this.procs = new Set(); // Claude Code processes that still run after their answer (background work; agent.live)
    this.leader = null; // the agent that moves first, alone (the first one whose usage is not used up)
    this.near = () => null; // agent → its usage near the limit ({ pct }) or null (D-4)
    // STOP (the session's abort): every agent turn is aborted; nothing is merged into the folder. A restart's handover
    // aborts the turn too (sessions.js abort(id, 'restart')): then the Swarm is suspended, not stopped (suspend)
    this.onSessionAbort = () => (run.abortReason === 'restart' ? this.suspend() : this.stop());
    if (run.ac.signal.aborted) this.onSessionAbort();
    else run.ac.signal.addEventListener('abort', this.onSessionAbort, { once: true });
  }

  emit(ev) {
    if (this.journal && ['swarm.criteria', 'swarm.post', 'swarm.status', 'swarm.publish', 'swarm.merge', 'swarm.verifying'].includes(ev.type)) this.checkpoint();
    this.emitS(ev);
  }

  async releaseAgentMouse(workerId) {
    const mouse = this.host?.mouse;
    if (!mouse || typeof mouse.releaseAgent !== 'function') return [];
    const aid = swarmMouseAgentId({ sessionId: this.sessionId, runId: this.id, agentId: workerId });
    if (!aid) return [];
    return mouse.releaseAgent(aid).catch(() => []);
  }

  async cleanupMouse() {
    this.windowWatcher?.stopAll();
    const mouse = this.host?.mouse;
    if (!mouse || typeof mouse.releaseSwarmRun !== 'function') return [];
    return mouse.releaseSwarmRun(this.id, this.sessionId).catch(() => []);
  }

  stop() {
    if (this.over || this.suspended) return false;
    this.stopped = true;
    this.windowWatcher?.stopAll();
    this.ac.abort();
    this.stopAc.abort();
    this.bg.stopAll('stop').catch(() => {});
    this.schedule();
    return true;
  }

  // the server restarts (restart.js handover → sessions.js abort(id, 'restart')): the Swarm stops in this process
  // without ending, so the new server can continue it. Called while the handover answers, before the new server reads
  // anything: the record is saved once more as it is now ('running', with the kernel log's count so far), then this
  // process writes no record and no kernel log line again. Nothing is merged, written back or dropped: the shared
  // branch, the SAVE POINT and kernel.jsonl stay. The new server's start marks the run interrupted and removes its
  // worktrees (files.js recoverSwarms, savepoint.js recoverSavePoints). The agents' turns end (their processes with
  // them) and the background commands stop. A Swarm already writing its end ('finishing') stays that way.
  suspend() {
    if (this.suspended || (this.over && !this.ending)) return false;
    if (this.ready && this.journal && !this.finalizing && !this.over) this.saveRecord('running');
    this.suspended = true;
    if (this.gate) this.gate.onRecord = null;
    this.cleanupListeners();
    this.windowWatcher?.stopAll();
    this.ac.abort();
    this.stopAc.abort();
    this.verifierAc?.abort();
    this.host.tokens.revoke(this);
    this.cleanupMouse().catch(() => {});
    this.bg.stopAll('restart').catch(() => {});
    this.endNow('suspended');
    this.schedule();
    return true;
  }

  saveRecord(status) {
    if (this.suspended) return false;
    try {
      writeSwarmRecord(this.id, {
        id: this.id, status, goal: this.goal, sessionId: this.sessionId, turnId: this.turn.turnId,
        repo: this.iso?.repo || null, record: this.place?.record || {}, agents: [...this.agents.values()].map((a) => a.view()),
        workspace: this.s.workspace, folderStamp: this.folderStamp, sharedSeed: this.sharedSeed, sharedHead: this.sharedHead,
        savepoint: this.sp?.id || null, ready: this.ready || false, ...(this.finalizing ? { finalizing: true } : {}), ...(this.resume ? { continuedFrom: this.resume.runId } : {}),
        version: this.gate?.info.version, journal: this.journal, merger: this.merger, leader: this.leader,
        models: [...this.agents.values()].map((a) => a.model.ref), lang: this.lang, cfg: this.cfg, criteria: this.criteria,
        check: this.check, title: this.title, goalTitle: this.goalTitle, checks: this.checks, fixRounds: this.fixRounds, gitLinks: this.gitLinks || [],
        tasks: [...this.tasks].map(([id, { paths, dirtyPaths, dirtyAgent, ...meta }]) => [id, meta]), limits: this.limits, turns: this.turnCount,
        activeMs: this.activeMs + (this.activeSince ? Date.now() - this.activeSince : 0), clock: this.now(),
        savedAt: Date.now(), limitReason: this.limitReason,
      });
      return true;
    } catch {
      return false;
    }
  }

  checkpoint() {
    this.saveRecord(this.finalizing ? 'finishing' : 'running');
  }

  saveAgent(agent) {
    saveAgentLog(this.id, agent.id, { agent: agent.id, label: agent.label, model: agent.view().model, state: agent.state, turns: agent.turnN, events: agent.log.events });
  }

  // ── the whole run ───────────────────────────────────────────────────
  async play() {
    this.emit({ type: 'turn.start' });
    const why = await this.prepare();
    if (why) return why.cancelled ? this.cancelStart() : this.failStart(why);
    // a restart came before anything was made: nothing to keep, nothing to make (a new SAVE POINT whose snapshot was
    // never recorded goes; a continued Swarm's stays as it was, still interrupted)
    if (this.suspended) {
      this.gate?.close();
      if (this.sp && !this.resume) this.dropSavePoint();
      return;
    }
    let status = 'failed';
    try {
      this.gate.k.child.once('exit', () => {
        if (this.stopped || this.over || this.suspended) return;
        this.kernelLost = true;
        this.ac.abort();
        this.verifierAc?.abort();
        this.endNow('kernel-down');
      });
      await this.setup();
      this.ready = true;
      const ready = this.saveRecord('running');
      if (this.resume) {
        if (!ready) throw new Error('could not save continued Swarm');
        writeSwarmRecord(this.resume.runId, { ...this.resume.record, continuedBy: this.id });
      }
      const info = this.gate.info;
      this.emit({ type: 'swarm.start', id: this.id, goal: this.goal, live: true, branch: this.iso.branch, place: this.spMode ? { kind: 'savepoint', id: this.sp.id, folder: this.sp.folder, days: savepointLimits(this.cfg).days } : { kind: 'git', branch: this.iso.branch, ...(this.linkNote ? { linked: this.linkNote } : {}) }, agents: [...this.agents.values()].map((a) => ({ id: a.id, role: 'free', model: a.view().model, kind: a.kind, ...(a.ports ? { ports: a.ports } : {}) })), kernel: { version: info.version, theorems: info.theorems.length }, lease: Math.round(this.lease / 1000), timeLimitMin: this.limits.timeLimitMin, limits: this.limits, ...(this.resume ? { continuedFrom: this.resume.runId, usedMs: this.activeMs, turns: this.turnCount } : {}) });
      if (this.resume) this.showRestoredBoard();
      if (this.spEvent) this.emit(this.spEvent);
      // usage (D-4): once each, in the LOG
      for (const a of this.agents.values()) {
        if (a.state === 'held') this.sayHeld(a);
        else if (this.near(a)) this.emit({ type: 'swarm.usage', agent: a.id, level: 'near', pct: this.near(a).pct, minutes: this.near(a).minutes || null });
      }
      this.activity();
      this.startTimers();
      this.schedule();
      status = await this.ended;
    } catch (err) {
      status = this.stopped ? 'stopped' : err && err.code === 'kernelDown' ? 'kernel-down' : 'failed';
      if (status === 'failed') this.errors.push({ agent: '-', message: short((err && err.message) || err, 300) });
    }
    await this.end(status);
  }

  // → an i18n key + vars when the Swarm cannot start, else null
  async prepare() {
    if (!this.goal) return { key: 'err.swarm.goal' };
    if (this.mode() === 'read') return { key: 'err.swarm.readOnly' };
    // usage (D-4): a model whose window is used up rests until it resets; one near its limit is woken last
    const models = typeof this.host.settings.models === 'function' ? this.host.settings.models() : [];
    const held = limitHolds(models);
    const near = nearLimit(models);
    // tests only: "[near:B]" in the goal says agent B's usage is at 95 %
    const testNear = process.env.CRUNCH_TEST_HOOKS === '1' ? new Set([...this.goal.matchAll(/\[near:([A-Z]{1,2})\]/g)].filter((x) => SWARM_AGENT_SET.has(x[1])).map((x) => x[1])) : new Set();
    this.near = (a) => (testNear.has(a.id) ? { pct: 95, minutes: 300 } : near(a.model.ref));
    for (let i = 0; i < this.n; i++) {
      const ref = this.modelRefs[i] || null;
      const m = ref ? this.host.settings.resolve(ref) : this.model;
      const label = (m && m.label) || ref || '?';
      if (!m || (m.provider === 'harness' && !SWARM_HARNESSES.has(m.harness))) return { key: 'err.swarm.model', vars: { agent: NAMES[i], model: m && m.provider === 'harness' ? `${m.providerLabel} · ${m.label}` : label } };
      if (!m.ready) return { key: 'err.swarm.modelNotReady', vars: { agent: NAMES[i], model: label } };
      const a = new SwarmAgent(this, { id: NAMES[i], model: m, index: i });
      if (this.resume) a.turnN = this.resume.record.agents[i].turn || 0;
      const h = held(m.ref);
      if (h && h.until > Date.now()) {
        a.heldUntil = h.until;
        a.heldInfo = { minutes: h.minutes || null, pct: 100, label: h.label || '' };
        a.state = 'held';
      }
      this.agents.set(NAMES[i], a);
    }
    const first = [...this.agents.values()].find((a) => a.state !== 'held');
    if (!first && !this.resume) return { key: 'err.swarm.allHeld' };
    this.leader = this.resume ? this.resume.record.leader : first.id;
    if (this.resume) {
      this.iso = this.resume.iso;
      this.sp = this.resume.sp;
      this.spMode = !!this.sp;
      this.gate = this.resume.gate;
      this.mockMode = [...this.agents.values()].every((a) => a.model.provider === 'mock');
      this.lease = this.cfg.leaseSec * 1000;
      return null;
    }
    this.iso = await detect(this.s.workspace);
    if (this.iso.isolation !== 'worktree') {
      // not in a git repository: the Swarm works on a SAVE POINT of the folder (E). git itself is still needed
      if (this.iso.isolationReason !== 'notRepo') return { key: `err.swarm.git.${this.iso.isolationReason}` };
      const no = folderRefusal(this.s.workspace);
      if (no) return { key: `err.swarm.sp.${no}` };
      this.spMode = true;
    }
    this.gate = await Gate.open('enforced').catch(() => null);
    if (!this.gate) return { key: 'err.swarm.kernel' };
    const mock = [...this.agents.values()].every((a) => a.model.provider === 'mock');
    // the mock's lease story ([reclaim]) uses a short lease, so a test does not wait 3 minutes
    this.lease = mock && /\[(reclaim|resume-story)\]/.test(this.goal) ? 400 : this.cfg.leaseSec * 1000;
    this.mockMode = mock;
    return this.spMode ? this.prepareSavePoint() : null;
  }

  // ── the SAVE POINT (a folder that is not a git repository: swarm-v3.md E) ──
  // the folders linked into each worktree (GUILD → SETTINGS, as the RAID)
  spLinks() {
    return savepointLinkDirs(this.host.config().linkIgnoredDirs);
  }

  // its git folder, and what it would record; over the limits of GUILD → SETTINGS, the SAVE POINT check: the turn
  // waits while the user leaves folders out (or stops) (savepoint.js prepareSavePoint). → an i18n key + vars,
  // { cancelled }, or null
  async prepareSavePoint() {
    try {
      const emit = (ev) => {
        if (ev.type === 'savepoint.gate') this.turn.activity = '💾 SAVE POINT';
        this.emit(ev);
      };
      const r = await prepareSavePoint({ id: this.id, folder: this.s.workspace, sessionId: this.sessionId, limits: savepointLimits(this.cfg), links: this.spLinks(), emit, signal: this.turn.ac.signal });
      if (r.cancelled) return { cancelled: true };
      this.spPrep = r;
      this.sp = r.sp;
      return null;
    } catch (err) {
      return { key: 'err.swarm.sp.failed', vars: { message: short((err && err.message) || err, 200) } };
    }
  }

  // nothing recorded yet (the start failed): its git folder goes
  dropSavePoint() {
    dropSavePoint(this.sp);
    this.sp = null;
  }

  // the user stopped at the SAVE POINT check (or pressed STOP there): the turn ends without a Swarm
  cancelStart() {
    this.over = true;
    this.cleanupListeners();
    if (this.stopped) {
      this.turn.swarm = this.turnRecord('stopped', { status: 'none' }, null);
      return;
    }
    this.finishTurn(msg(this.uiLang, 'err.swarm.sp.cancelled'), 'cancelled', { merge: { status: 'none' } });
  }

  // the base snapshot, its record and the place the agents work in (after the check)
  async setupSavePoint() {
    // (savepoint.made: said right after the SWARM card, play)
    this.spEvent = await recordSavePoint(this.spPrep, { kind: 'swarm', sessionId: this.sessionId, links: this.spLinks(), days: savepointLimits(this.cfg).days });
    // 5 per folder at most (the oldest last action first; this one is running)
    this.host.pruneSavePoints();
    this.iso = { isolation: 'savepoint', repo: this.sp.gitDir, gitDir: this.sp.gitDir, baseCommit: this.sp.base, sub: '', branch: '' };
    this.place = new SavePointPlace({ sp: this.sp, id: this.id, links: this.sp.linked });
    this.spNote = this.sp.note;
  }

  failStart(why) {
    this.gate?.close();
    this.resume?.gate.close();
    const message = msg(this.uiLang, why.key, why.vars || {});
    this.emit({ type: 'error', message });
    this.over = true;
    this.finishTurn(message, 'failed', { merge: { status: 'none' } });
    this.cleanupListeners();
  }

  async setup() {
    if (this.resume && this.spMode) {
      this.place = new SavePointPlace({ sp: this.sp, id: this.id, links: this.sp.linked });
      this.spNote = { linked: this.sp.linked };
    } else if (this.spMode) await this.setupSavePoint();
    else {
      // a git folder: the folders GUILD → SETTINGS links into a RAID's worktrees (linkIgnoredDirs; none by default),
      // into each agent's worktree and the check's (a continued Swarm keeps the ones it started with)
      const cfgLinks = this.resume ? this.resume.record.gitLinks : this.host.config().linkIgnoredDirs;
      this.gitLinks = Array.isArray(cfgLinks) ? cfgLinks.filter((x) => typeof x === 'string' && x) : [];
      this.place = new GitPlace({ iso: this.iso, id: this.id, links: this.gitLinks });
    }
    this.sharedSeed = this.resume?.record.sharedHead || this.iso.baseCommit;
    this.sharedHead = this.sharedSeed;
    this.folderStamp = this.resume?.record.folderStamp || await folderStamp(this.s.workspace, this.iso, this.sp).catch(() => null);
    this.saveRecord('running');
    await this.place.setup([...this.agents.keys()], this.sharedSeed);
    // what was linked (a folder that is there and git ignores): said in the SWARM card and the agents' first message
    if (!this.spMode && this.place.linkedNames().length) this.linkNote = this.place.linkedNames();
    // each agent's own ports: 10 free ones, from 4300 upward (a range with a port in use is skipped)
    const ports = await allocPorts(this.agents.size);
    [...this.agents.values()].forEach((a, i) => (a.ports = ports[i] || null));
    this.journal = journal(this.id, this.gate, this.resume?.entries);
    if (this.resume) {
      await this.clock();
      for (const t of this.resume.dump.tasks) {
        if (t.id === this.merger.m || !t.owner || !['claimed', 'running', 'blocked'].includes(t.status)) continue;
        // The previous processes and their uncommitted work are gone. Return their tasks through the kernel.
        await this.gate.move(this.ticked > t.lease ? ['expire', t.owner, t.id] : ['release', t.owner, t.id, t.epoch], t.owner);
      }
      if (this.sp) reopenSavePoint(this.sp);
      return;
    }
    // the merger: one kernel task for the whole run, holding merge:<repo>; it records each task's merge
    const p = await this.gate.move(['post', MERGER, 1], MERGER);
    const c = await this.gate.move(['claim', MERGER, p.id, MERGER_LEASE], MERGER);
    await this.gate.move(['start', MERGER, p.id, c.epoch], MERGER);
    const key = `merge:${normPath(this.iso.repo)}`;
    await this.gate.move(['acquire', MERGER, p.id, c.epoch, `x:${key}`], MERGER);
    this.merger = { m: p.id, epoch: c.epoch, key };
  }

  showRestoredBoard() {
    if (this.criteria.length) this.emit({ type: 'swarm.criteria', agent: this.leader, criteria: this.criteria, ...(this.check ? { check: this.check.command } : {}), restored: true });
    for (const t of this.resume.dump.tasks) {
      if (t.id === this.merger.m) continue;
      const meta = this.tasks.get(t.id);
      this.emit({ type: 'swarm.post', agent: meta.by, task: t.id, title: meta.title, deps: meta.deps, ...(meta.fix ? { check: true } : {}), restored: true });
      if (['done', 'failed', 'cancelled'].includes(t.status)) {
        this.emit({
          type: 'swarm.status',
          agent: t.status === 'cancelled' ? (meta.cancelled?.by || this.leader || meta.by) : (meta.doneBy || meta.by),
          task: t.id,
          status: t.status,
          summary: meta.summary,
          ...(t.status === 'cancelled' && meta.cancelled?.reason ? { reason: meta.cancelled.reason } : {}),
          restored: true,
        });
      }
    }
  }

  // The time limit also covers goal verification, before write-back starts.
  startTimers() {
    this.activeSince = Date.now();
    this.checkpoint();
    this.checkpointTimer = setInterval(() => this.checkpoint(), 1000);
    this.checkpointTimer.unref();
    let limit = this.limits.timeLimitMin ? Math.max(1, this.limits.timeLimitMin * 60000 - this.activeMs) : 0;
    // tests only: a limit in milliseconds
    if (process.env.CRUNCH_TEST_HOOKS === '1' && Number(process.env.CRUNCH_TEST_SWARM_LIMIT_MS) > 0 && /\[limit\]/.test(this.goal)) limit = Number(process.env.CRUNCH_TEST_SWARM_LIMIT_MS);
    if (limit > 0) {
      this.limitTimer = setTimeout(() => this.reachLimit('time'), limit);
      this.limitTimer.unref();
    }
    this.keeper = setInterval(() => this.keep().catch(() => {}), Math.max(100, Math.round(this.lease / 4)));
    this.keeper.unref();
  }

  reachLimit(reason) {
    if (this.stopped || this.over || (this.limitReason && this.limitReason !== 'turns')) return;
    this.limitReason = reason;
    this.checkpoint();
    // A worker in its last allowed turn may finish that turn. Hard time/task limits stop ongoing work too.
    if (reason !== 'turns') {
      this.ac.abort();
      this.verifierAc?.abort();
      this.endNow('limit');
    } else this.schedule();
  }

  cleanupListeners() {
    clearInterval(this.checkpointTimer);
    clearTimeout(this.limitTimer);
    clearInterval(this.keeper);
    this.turn.ac.signal.removeEventListener('abort', this.onSessionAbort);
  }

  // ── usage (D-4) ──────────────────────────────────────────────────────
  // an agent whose usage window is used up rests: its line in the LOG, and a look again when the window resets
  sayHeld(a) {
    const until = Number.isFinite(a.heldUntil) ? a.heldUntil : null;
    const info = a.heldInfo || {};
    this.emit({ type: 'swarm.usage', agent: a.id, level: 'held', until, minutes: info.minutes || null, pct: info.pct == null ? 100 : info.pct });
    this.emit({ type: 'swarm.agent', agent: a.id, state: 'held', turn: a.turnN, ...(until ? { until } : {}) });
    if (until) {
      const t = setTimeout(() => this.schedule(), Math.max(50, until - Date.now() + 50));
      t.unref();
    }
  }

  // a harness says a window is used up (a 'limit' event, level 'reached'): the agent rests once its turn ends
  onLimit(agent, ev) {
    if (!ev || ev.level !== 'reached') return;
    const until = ev.resetsAt > Date.now() ? ev.resetsAt : Infinity;
    if (agent.heldUntil >= until) return;
    agent.heldUntil = until;
    agent.heldInfo = { minutes: ev.minutes || null, pct: ev.usedPercent == null ? 100 : ev.usedPercent, label: ev.label || '' };
  }

  // the tasks an agent holds go back to the board (the app does it for an agent that rests): its changes for them
  // are undone, and another agent can take them
  async releaseAll(agent, why) {
    for (const [task, held] of [...this.held]) {
      if (held.agent !== agent.id) continue;
      await this.gate.withTask(task, async () => {
        if (this.held.get(task) !== held) return;
        await this.withAgentWorktree(agent.id, async () => {
          if (this.held.get(task) !== held) return;
          const r = await this.move(agent, ['release', agent.id, task, held.epoch], task).catch(() => ({ error: 'gone' }));
          if (r.error) return;
          this.held.delete(task);
          const meta = this.tasks.get(task);
          const { undoFiles } = await this.resolveUndoPaths(agent.id, [...(meta?.paths || []), ...(meta?.dirtyPaths || [])], { excludeTask: task });
          if (undoFiles.length) await this.place.undo(agent.id, undoFiles).catch(() => {});
          if (meta) {
            if (meta.paths) meta.paths.clear();
            if (meta.dirtyPaths) meta.dirtyPaths.clear();
          }
          this.emit({ type: 'swarm.status', task, status: 'todo', agent: agent.id, why });
          this.emit({ type: 'swarm.lock', agent: agent.id, task, key: '', on: false });
        });
      });
    }
  }

  // the tab's line: successful tasks / all, agents at work
  activity() {
    const all = [...this.tasks.values()].filter((m) => !m.cancelled).length;
    const done = [...this.tasks.values()].filter((m) => m.final && !m.failed && !m.cancelled).length;
    const work = [...this.agents.values()].filter((a) => a.state === 'working').length;
    this.turn.phase = 'swarm';
    this.turn.activity = `🐝 SWARM ✓${done}/${all} · ${work}/${this.agents.size}`;
  }

  agent(id) {
    return this.agents.get(id) || null;
  }

  // ── the kernel ──────────────────────────────────────────────────────
  now() {
    return this.clockBase + Date.now() - this.t0;
  }

  // the kernel's clock follows the app's (ms since the run began); a lease is measured on it
  async clock() {
    const now = this.now();
    if (now <= this.ticked) return this.ticked;
    this.ticked = now;
    await this.gate.move(['tick', now], 'clock');
    return now;
  }

  async renew(task, h) {
    h.renewed = this.now();
    try {
      await this.gate.withTask(task, async () => {
        if (this.held.get(task) !== h) return;
        const now = await this.clock();
        await this.gate.move(['renew', h.agent, task, h.epoch, this.lease], h.agent);
        h.deadline = now + this.lease;
      });
    } catch {
      /* refused: the task is no longer this agent's (taken back); its next operation says so */
    }
  }

  // anything from the agent's turn extends the leases of the tasks it holds (at most every quarter lease)
  touch(agent) {
    for (const [task, h] of this.held) {
      if (h.agent !== agent.id || this.now() - (h.renewed || 0) < this.lease / 4) continue;
      this.renew(task, h).catch(() => {});
    }
  }

  // the lease keeper (every quarter lease): renews the tasks that wait, and those whose holder waits for a BOSS or
  // is at work; a runnable task of a holder that is not working runs out, and then counts as free work
  async keep() {
    if (this.over || this.ending || !this.gate || this.gate.broken) return;
    const tasks = await this.boardTasks();
    const byId = new Map(tasks.map((t) => [t.id, t]));
    let expired = false;
    for (const [task, h] of this.held) {
      const t = byId.get(task);
      const a = this.agent(h.agent);
      if (!t || !a) continue;
      const waits = t.status === 'blocked' || (t.status === 'claimed' && !depsMet(t, byId)) || !!this.windowWatcher?.isWatching(a.id);
      const busy = a.pendingApprovals > 0 || (a.state === 'working' && Date.now() - a.lastEventAt < this.lease / 2);
      if ((waits || busy) && this.now() - (h.renewed || 0) >= this.lease / 4) await this.renew(task, h);
      else if (!waits && !busy && h.deadline <= this.now() && a.state !== 'working') expired = true;
    }
    if (expired) this.schedule();
  }

  // the holder of `task` was silent past its lease: the kernel takes it back (expire). → true when it did
  async reclaim(agent, task) {
    return this.gate.withTask(task, async () => {
      const h = this.held.get(task);
      if (!h || h.agent === agent.id) return false;
      return this.withAgentWorktree(h.agent, async () => {
        if (this.held.get(task) !== h) return false;
        await this.clock();
        const r = await this.move(agent, ['expire', agent.id, task], task);
        if (r.error) return false;
        this.held.delete(task);
        this.lost.set(`${h.agent}:${task}`, h.epoch);
        const meta = this.tasks.get(task);
        const old = this.agent(h.agent);
        const { undoFiles, lostPaths } = await this.resolveUndoPaths(h.agent, [...(meta?.paths || []), ...(meta?.dirtyPaths || [])], { excludeTask: task });
        // a late write of the old holder to these paths is put back if it ever holds them again (swarm_acquire)
        if (old) for (const p of lostPaths) old.lostPaths.add(p);
        if (undoFiles.length) await this.place.undo(h.agent, undoFiles);
        if (meta) {
          if (meta.paths) meta.paths.clear();
          if (meta.dirtyPaths) meta.dirtyPaths.clear();
        }
        if (old) old.addNote('lost', `Task ${task}${meta && meta.title ? ` "${meta.title}"` : ''} was taken back by the kernel: you did nothing on it for longer than its lease (${Math.round(this.lease / 1000)} s), and ${agent.id} claimed it. Your changes for it were undone; do not work on it any more.`, { task });
        this.emit({ type: 'swarm.expired', task, from: h.agent, by: agent.id });
        this.emit({ type: 'swarm.status', task, status: 'todo', agent: h.agent, why: 'expired' });
        this.emit({ type: 'swarm.lock', agent: h.agent, task, key: '', on: false });
        return true;
      });
    });
  }

  // Strict lock hierarchy: Level 1 (withDepLock) -> Level 2 (gate.withTask) -> Level 3 (withAgentWorktree).
  withDepLock(fn) {
    const prev = this.depLock || Promise.resolve();
    const run = prev.then(fn, fn);
    this.depLock = run.catch(() => {});
    return run;
  }

  withAgentWorktree(agentId, fn) {
    if (!agentId) return Promise.resolve().then(fn);
    const prev = this.agentLocks.get(agentId) || Promise.resolve();
    const run = prev.then(fn, fn);
    this.agentLocks.set(agentId, run.catch(() => {}));
    return run;
  }

  trackCommitting(agentId, task, paths) {
    if (!agentId || !paths?.length) return;
    let map = this.committing.get(agentId);
    if (!map) {
      map = new Map();
      this.committing.set(agentId, map);
    }
    map.set(task, new Set(paths));
  }

  untrackCommitting(agentId, task) {
    const map = this.committing.get(agentId);
    if (!map) return;
    map.delete(task);
    if (!map.size) this.committing.delete(agentId);
  }

  // Once a task commits its files in agentId's worktree, prune those committed paths from other tasks' dirtyPaths.
  pruneCommittedDirtyPaths(agentId, doneTaskId, committedRels = [], committedGitFiles = []) {
    const rels = [...committedRels];
    if (this.place && typeof this.place.relOfGit === 'function') {
      for (const gf of committedGitFiles) {
        const rel = this.place.relOfGit(gf);
        if (rel) rels.push(rel);
      }
    }
    if (!rels.length) return;
    for (const [id, m] of this.tasks) {
      if (id === doneTaskId || !m?.dirtyPaths?.size) continue;
      const owner = this.held.get(id)?.agent || m.dirtyAgent;
      if (owner && owner !== agentId) continue;
      for (const p of [...m.dirtyPaths]) {
        if (coveredNorm(p, rels)) m.dirtyPaths.delete(p);
      }
    }
  }

  // Prune concrete git paths that were reverted (e.g. during incoming sync) from awaiting tasks' dirtyPaths.
  pruneDirtyGitPaths(agentId, gitPaths = []) {
    if (!agentId || !gitPaths.length) return;
    const relOfGit = (gp) => (this.place && typeof this.place.relOfGit === 'function' ? this.place.relOfGit(gp) : gp);
    const rels = gitPaths.map((g) => relOfGit(g)).filter(Boolean);
    if (!rels.length) return;
    for (const [id, m] of this.tasks) {
      if (!m?.dirtyPaths?.size) continue;
      const owner = this.held.get(id)?.agent || m.dirtyAgent;
      if (owner !== agentId) continue;
      for (const p of [...m.dirtyPaths]) {
        if (coveredNorm(p, rels)) m.dirtyPaths.delete(p);
      }
    }
  }

  // Record concrete file `rel` as dirty for `task` in `agentId`'s worktree, transferring ownership from any
  // other awaiting/paused task of the same agent.
  claimDirtyFile(agentId, task, rel) {
    const k = normRel(rel);
    if (!agentId || !k) return;
    const meta = this.tasks.get(task);
    if (meta) {
      if (!meta.dirtyPaths) meta.dirtyPaths = new Set();
      meta.dirtyAgent = agentId;
      if (![...meta.dirtyPaths].some((p) => normRel(p) === k)) meta.dirtyPaths.add(rel);
    }
    for (const [id, m] of this.tasks) {
      if (id === task || !m?.dirtyPaths?.size) continue;
      const owner = this.held.get(id)?.agent || m.dirtyAgent;
      if (owner !== agentId) continue;
      for (const p of [...m.dirtyPaths]) {
        if (normRel(p) === k) m.dirtyPaths.delete(p);
      }
    }
  }

  // Snapshot concrete dirty files currently covered by `task`'s held `paths` before releasing locks (swarm_await),
  // skipping files already owned by another active, committing, or awaiting task of the same agent.
  async snapshotDirtyForTask(agentId, task) {
    const meta = this.tasks.get(task);
    if (!meta?.paths?.size || !this.place || typeof this.place.changed !== 'function') return;
    const heldPaths = [...meta.paths];
    const otherProt = this.otherTaskProtectedPaths(agentId, task);
    const dirtyGit = await this.place.changed(agentId).catch(() => []);
    const relOfGit = (gp) => (typeof this.place.relOfGit === 'function' ? this.place.relOfGit(gp) : gp);
    for (const gp of dirtyGit) {
      const fileRel = relOfGit(gp);
      if (!fileRel) continue;
      if (coveredNorm(fileRel, heldPaths) && !coveredNorm(fileRel, otherProt)) {
        if (!meta.dirtyPaths) meta.dirtyPaths = new Set();
        meta.dirtyAgent = agentId;
        const k = normRel(fileRel);
        if (![...meta.dirtyPaths].some((p) => normRel(p) === k)) meta.dirtyPaths.add(fileRel);
      }
    }
  }

  // All folder-relative paths currently protected for `agentId`: held by other active tasks or being committed.
  protectedPathsOf(agentId) {
    const out = [];
    if (!agentId) return out;
    for (const [task, h] of this.held) {
      if (h.agent !== agentId) continue;
      for (const p of this.tasks.get(task)?.paths || []) out.push(p);
    }
    const comm = this.committing.get(agentId);
    if (comm) {
      for (const set of comm.values()) for (const p of set) out.push(p);
    }
    return out;
  }

  // All folder-relative paths owned by other active, committing, or awaiting tasks of `agentId`
  // (excluding `excludeTask` when given). Used to protect uncommitted work during lostPaths revert and swarm_revert.
  otherTaskProtectedPaths(agentId, excludeTask = null) {
    const out = [];
    if (!agentId) return out;
    for (const [id, h] of this.held) {
      if (id === excludeTask || h.agent !== agentId) continue;
      for (const p of this.tasks.get(id)?.paths || []) out.push(p);
    }
    const comm = this.committing.get(agentId);
    if (comm) {
      for (const [id, set] of comm) {
        if (id === excludeTask) continue;
        for (const p of set) out.push(p);
      }
    }
    for (const [id, m] of this.tasks) {
      if (id === excludeTask || !m || m.final || m.cancelled || m.failed || !m.dirtyPaths?.size) continue;
      const owner = this.held.get(id)?.agent || m.dirtyAgent;
      if (owner !== agentId) continue;
      for (const p of m.dirtyPaths) out.push(p);
    }
    return out;
  }

  // Resolve concrete uncommitted files to undo for a task of `agentId` and paths to add to `lostPaths`.
  // Queries actual changed files in the worktree and protects paths held, committing, or dirty in other tasks
  // of the same agent (`otherTaskProtectedPaths`).
  async resolveUndoPaths(agentId, candidatePaths, { excludeTask = null, strict = false } = {}) {
    const cands = [...new Set((candidatePaths || []).filter(Boolean))];
    if (!cands.length || !agentId) return { undoFiles: [], lostPaths: [] };
    const prot = this.otherTaskProtectedPaths(agentId, excludeTask);
    const hasChanged = !!(this.place && typeof this.place.changed === 'function');
    const changedGit = hasChanged ? await this.place.changed(agentId, { strict }) : [];
    const relOfGit = (gp) => (this.place && typeof this.place.relOfGit === 'function' ? this.place.relOfGit(gp) : gp);
    const undoFiles = [];
    const seen = new Set();
    for (const gp of changedGit) {
      const rel = relOfGit(gp);
      if (!rel) continue;
      const key = normRel(rel);
      if (!key || seen.has(key)) continue;
      if (coveredNorm(rel, cands) && !coveredNorm(rel, prot)) {
        seen.add(key);
        undoFiles.push(rel);
      }
    }
    const lostPaths = [...undoFiles];
    const lostSeen = new Set(lostPaths.map((p) => normRel(p)));
    for (const p of cands) {
      const k = normRel(p);
      if (!k || lostSeen.has(k)) continue;
      const overlapsProt = coveredNorm(p, prot) || prot.some((pr) => coveredNorm(pr, [p]));
      if (!overlapsProt) {
        lostSeen.add(k);
        lostPaths.push(p);
      }
    }
    return { undoFiles, lostPaths };
  }

  // one operation through the gate; the reason comes back to the agent when it is refused
  async move(agent, fields, task = null) {
    try {
      const res = await this.gate.move(fields, agent.id);
      this.kernelOps++;
      this.emit({ type: 'swarm.move', agent: agent.id, move: fields[0], task });
      return { res };
    } catch (err) {
      if (err instanceof GateRefused) {
        this.emit({ type: 'swarm.refused', agent: agent.id, move: fields[0], task, error: err.error });
        return { error: err.error };
      }
      throw err;
    }
  }

  refusedText(error, agent = null, task = null) {
    if (error !== 'capReached' && agent && task != null && this.lost.has(`${agent.id}:${task}`))
      return { ok: false, summary: `refused: ${error}`, output: `The kernel refused this operation (${error}). You no longer hold task ${task}: you did nothing on it for longer than its lease, so the kernel took it back, and your changes for it were undone. Read swarm_board.` };
    // the refusals agents met most, said in so many words (a general line made them try the same thing again)
    const capMsg = agent && agent.id === this.leader
      ? `Task ${task ?? ''} reached its claim limit and can never be claimed again. Cancel any active dependent tasks first with swarm_cancel, cancel task ${task ?? ''} with swarm_cancel, and post replacement task(s) with swarm_post.`
      : `Task ${task ?? ''} reached its claim limit and can never be claimed again. Do not retry swarm_claim; ask the leader (${this.leader}) with swarm_say (to: "${this.leader}") to cancel task ${task ?? ''} with swarm_cancel and post a replacement task.`;
    const why = {
      holdsLocks: `Task ${task ?? ''} already holds its paths: a task takes all of them in one swarm_acquire. To write other files, finish this task (swarm_finish) and post a new task for them, or ask the agent whose task holds them.`,
      depsNotMet: `Task ${task ?? ''} waits for another task (its dependencies are not met). Claim other work, or end your turn: you are woken when it can start.`,
      notOwner: `You do not hold task ${task ?? ''}. Read swarm_board: claim it first if nobody holds it.`,
      capReached: capMsg,
    }[error];
    return { ok: false, summary: `refused: ${error}`, output: `The kernel refused this operation (${error}). It was not carried out. ${why || 'Read swarm_board and use a different operation.'}` };
  }

  // the epoch this agent holds the task at (or held it at, before the kernel took it back)
  epochOf(agent, task) {
    const h = this.held.get(task);
    if (h && h.agent === agent.id) return h.epoch;
    return this.lost.get(`${agent.id}:${task}`) || 0;
  }

  // the board without the merger's own task
  async boardTasks({ record = false } = {}) {
    const dump = record ? await this.gate.read(['dump']) : await this.gate.dump();
    return dump.tasks.filter((t) => !this.merger || t.id !== this.merger.m);
  }

  // a task this agent holds waits for something: its holder hears when it is there (a `ready` note)
  async noteWaiting(task) {
    const h = this.held.get(task);
    if (!h) return;
    const tasks = await this.boardTasks();
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const t = byId.get(task);
    const key = `${task}:${h.epoch}`;
    if (t && !depsMet(t, byId)) this.waiting.add(key);
  }

  // after a task finished or published: the holders of tasks that waited for it hear that it is there
  async checkReady() {
    if (!this.waiting.size) return;
    const tasks = await this.boardTasks();
    const byId = new Map(tasks.map((t) => [t.id, t]));
    for (const t of tasks) {
      const key = `${t.id}:${t.epoch}`;
      if (!this.waiting.has(key) || !t.owner || !depsMet(t, byId)) continue;
      this.waiting.delete(key);
      const a = this.agent(t.owner);
      const meta = this.tasks.get(t.id) || {};
      const what = (t.deps || []).filter((d) => d.kind !== 'soft').map((d) => (d.kind === 'art' ? `the artifact ${d.name} of task ${d.on}` : `task ${d.on}`)).join(', ');
      if (a) a.addNote('ready', `What task ${t.id}${meta.title ? ` "${meta.title}"` : ''} waited for is there (${what || 'its dependencies'}): call ${t.status === 'blocked' ? 'swarm_resume' : 'swarm_start'} for it.`, { task: t.id });
    }
    this.schedule();
  }

  // ── the board: what an agent reads ────────────────────────────────────
  async board(agent) {
    const tasks = (await this.boardTasks({ record: !!this.journal })).map((t) => {
      const meta = this.tasks.get(t.id) || {};
      const h = this.held.get(t.id);
      return { id: t.id, title: meta.title || '', ...(meta.detail ? { detail: meta.detail } : {}), ...(meta.fix ? { posted_by: 'Crunch Code (the check failed)' } : {}), ...(meta.released ? { given_back: `by ${meta.released.by}${meta.released.from !== meta.released.by ? ` (${meta.released.from}'s work)` : ''}: ${meta.released.reason}` } : {}), ...(meta.cancelled ? { cancelled: `by ${meta.cancelled.by}: ${meta.cancelled.reason}` } : {}), status: t.status, holder: t.owner, attempts: t.attempts, cap: t.cap, ...(capExhausted(t) ? { claim_exhausted: true } : {}), ...(h ? { lease_left_s: Math.max(0, Math.ceil((h.deadline - this.now()) / 1000)) } : {}), deps: t.deps.map((d) => ({ task: d.on, kind: d.kind === 'art' ? 'artifact' : d.kind, ...(d.name ? { name: d.name } : {}) })), paths: meta.paths ? [...meta.paths] : [], artifacts: meta.artifacts || {}, summary: meta.summary || '' };
    });
    const c = this.checkCommand();
    const last = this.checks[this.checks.length - 1];
    // the check: the command Crunch Code runs on the shared result when every task is done, and its last result
    const check = c ? { command: c.command, by: c.by === 'leader' ? 'the leader' : "the folder's test script", ...(last ? { last: checkLine(last) } : {}) } : null;
    const unreadNotes = agent.pending((n) => n.kind === 'msg');
    const unread = new Set(unreadNotes.map((n) => n.n));
    const forAll = this.msgs.filter((m) => m.to === 'all').slice(-12);
    const toMe = this.msgs.filter((m) => m.to === agent.id && unread.has(m.n));
    const shown = [...new Map([...forAll, ...toMe].sort((a, b) => a.n - b.n).map((m) => [m.n, m])).values()].map((m) => ({ n: m.n, from: m.from, to: m.to, ...(m.re ? { re: m.re } : {}), ...(m.task ? { task: m.task } : {}), text: m.text }));
    if (unread.size) agent.takeNotes('board', (n) => n.kind === 'msg' && unread.has(n.n));
    const yourWatch = this.windowWatcher ? this.windowWatcher.viewFor(agent.id) : null;
    return { goal: this.goal, criteria: this.criteria, check, ...(agent.id === this.leader && !this.criteria.length ? { reminder: 'Post 3–7 checks for the goal with swarm_set_criteria.' } : {}), limits: this.limits, turns: this.turnCount, you: agent.id, agents: [...this.agents.keys()], folder: this.place.rootOf(agent.id), tasks, yours: tasks.filter((t) => t.holder === agent.id).map((t) => t.id), ...(yourWatch ? { your_watch: yourWatch } : {}), messages: shown, unread: [...unread] };
  }

  // notes delivered (agent.takeNotes): a message read by the agent it was for → swarm.read
  delivered(agent, notes, how) {
    const ns = notes.filter((n) => n.kind === 'msg' && n.n).map((n) => n.n);
    if (ns.length) this.emit({ type: 'swarm.read', agent: agent.id, ns, how });
  }

  // a message on the board (an agent's swarm_say, or the user's). → { n } or { error }
  say(from, { text, to = 'all', re = null, task = null }) {
    const t = String(text || '')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 600);
    if (!t) return { error: 'empty' };
    let dest = String(to == null || to === '' ? 'all' : to).trim();
    if (/^(all|everyone|\*|全員)$/i.test(dest)) dest = 'all';
    else if (/^(you|user|ユーザー)$/i.test(dest)) dest = 'you';
    else dest = dest.toUpperCase();
    if (dest !== 'all' && dest !== 'you' && !this.agents.has(dest)) return { error: 'noAgent', name: dest };
    if (dest === from) return { error: 'self' };
    if (from === 'you' && dest === 'you') return { error: 'self' };
    const reN = re == null || re === '' ? null : Number(re);
    if (reN != null && !this.msgs.some((m) => m.n === reN)) return { error: 'noMessage', n: reN };
    const taskN = task == null || task === '' ? null : Number(task);
    if (taskN != null && !this.tasks.has(taskN)) return { error: 'noTask', n: taskN };
    const m = { n: this.msgs.length + 1, from, to: dest, ...(reN ? { re: reN } : {}), ...(taskN ? { task: taskN } : {}), text: t, t: Date.now() };
    this.msgs.push(m);
    this.emit({ type: 'swarm.msg', ...m });
    if (dest !== 'all' && dest !== 'you') {
      const who = from === 'you' ? 'The user' : from;
      this.agent(dest).addNote('msg', `#${m.n} ${who} → you${taskN ? ` [task ${taskN}]` : ''}${reN ? ` (re #${reN})` : ''}: ${t}`, { n: m.n, from });
      this.schedule();
    }
    return { n: m.n };
  }

  // the user writes on the board (the composer's WRITE ON BOARD): "@B …" is for B, "@A @B …" one each, no "@" for all
  userPost(body = {}) {
    if (Array.isArray(body.content) && body.content.some((p) => p && p.type === 'image_url')) return { error: 'textOnly' };
    const raw = String(contentText(body.content != null ? body.content : '') || (body.display && body.display.text) || '').trim();
    if (/<attachment\b/.test(raw)) return { error: 'textOnly' };
    let rest = raw;
    const to = [];
    for (;;) {
      const m = rest.match(/^@(\S+)\s*/u);
      if (!m) break;
      to.push(m[1]);
      rest = rest.slice(m[0].length);
    }
    if (!rest.trim()) return { error: 'empty' };
    const dests = to.length ? to : ['all'];
    for (const d of dests) {
      const x = /^(all|全員)$/i.test(d) ? 'all' : d.toUpperCase();
      if (x !== 'all' && !this.agents.has(x)) return { error: 'noAgent', name: d, list: [...this.agents.keys()].join(', ') };
    }
    const ns = [];
    for (const d of dests) {
      const r = this.say('you', { text: rest, to: d });
      if (r.n) ns.push(r.n);
    }
    return { n: ns[0], ns };
  }

  // ── the tools: the same for a model and for the mock ──────────────────
  handlers(agent) {
    const H = {
      // reading the board also brings in the shared branch, so the files the agent reads next are current
      swarm_board: async () => {
        const note = await this.syncAgent(agent);
        return { ok: true, summary: 'board', output: JSON.stringify(await this.board(agent)) + note };
      },
      swarm_set_criteria: async ({ criteria, check, title }) => {
        if (agent.id !== this.leader || this.criteria.length) return { ok: false, summary: 'criteria locked', output: 'Only the leader can post the checklist, once.' };
        const safe = (s) => cleanText(scrubToken(agent, s), { secrets: [agent.model.apiKey] }).trim();
        const lines = Array.isArray(criteria) ? criteria.map((s) => typeof s === 'string' && !/[\r\n]/.test(s) ? safe(s) : '') : [];
        if (lines.length < 3 || lines.length > 7 || lines.some((s) => !s || s.length > 240) || new Set(lines).size !== lines.length) {
          return { ok: false, summary: 'invalid checklist', output: 'Give 3–7 distinct single-line checks, each at most 240 characters.' };
        }
        const cmd = check == null || check === '' ? null : cleanCheck(safe(String(check)));
        if (check != null && check !== '' && !cmd) return { ok: false, summary: 'invalid check', output: 'check: one command line of at most 300 characters (or leave it out). Nothing was posted.' };
        this.criteria = lines;
        if (cmd) this.check = { command: cmd, by: 'leader' };
        const t = cleanTitle(safe(String(title || '')));
        if (t) this.title = t;
        this.emit({ type: 'swarm.criteria', agent: agent.id, criteria: lines, ...(cmd ? { check: cmd } : {}) });
        const auto = !cmd && this.place?.int ? detectCheck(path.join(this.place.int.path, this.iso.sub || '')) : null;
        const about = cmd ? ` Crunch Code runs \`${cmd}\` on the shared result when every task is done; when it fails, a task to fix it is posted.`
          : auto ? ` No check command was given: Crunch Code runs \`${auto}\` (the folder's test script) on the shared result when every task is done.`
            : ' No check command was given, and the folder has no test script: nothing runs the work before the goal is verified.';
        return { ok: true, summary: 'checklist posted', output: `The goal checklist is on the board.${about}` };
      },
      swarm_post: async ({ title, deps = [], detail = '' }) => {
        if (this.tasks.size + this.postsPending >= this.limits.tasks) return { ok: false, summary: 'task limit', output: 'No more tasks fit in this run.' };
        const full = String(title || '').trim();
        const t0 = full.slice(0, 120);
        const board = await this.boardTasks();
        const byId = new Map(board.map((x) => [x.id, x]));
        // the same work posted twice (agents reading the board at the same time): not a kernel rule, ours
        // (cancelled or claim-exhausted tasks may have their title reused by a replacement task)
        const same = [...this.tasks.entries()].find(([id, m]) => {
          if (!m.title || sameTitle(m.title) !== sameTitle(t0)) return false;
          const bt = byId.get(id);
          return bt?.status !== 'cancelled' && !capExhausted(bt);
        });
        if (same && sameTitle(t0)) return { ok: false, summary: `same as t${same[0]}`, output: `Not posted: task ${same[0]} already has this title. Claim it, or post different work.` };
        const ds = (Array.isArray(deps) ? deps : []).slice(0, 6).map((d) => (d.kind === 'artifact' ? `art:${Number(d.task)}:${String(d.name || 'result').replace(/[\t:\r\n]/g, ' ')}` : `${d.kind === 'soft' ? 'soft' : 'hard'}:${Number(d.task)}`));
        const parsed = ds.map((x) => {
          const [kind, on, ...name] = x.split(':');
          return { on: Number(on), kind, ...(name.length ? { name: name.join(':') } : {}) };
        });
        const blockingDeps = parsed.filter((d) => d.kind === 'hard' || d.kind === 'art');
        if (blockingDeps.length) {
          const bad = blockingDeps.filter((d) => byId.get(d.on)?.status === 'cancelled');
          if (bad.length) {
            const list = bad.map((d) => `t${d.on}${d.kind === 'art' ? ` (artifact ${d.name})` : ''}`).join(', ');
            return {
              ok: false,
              summary: 'cancelled dependency',
              output: `Not posted: cannot add a hard or artifact dependency on cancelled task ${list}. Remove that dependency or depend on an active/done task.`,
            };
          }
          const exhausted = blockingDeps.filter((d) => capExhausted(byId.get(d.on)));
          if (exhausted.length) {
            const list = exhausted.map((d) => `t${d.on}${d.kind === 'art' ? ` (artifact ${d.name})` : ''}`).join(', ');
            return {
              ok: false,
              summary: 'exhausted dependency',
              output: `Not posted: cannot add a hard or artifact dependency on claim-exhausted task ${list} (reached its claim limit and can never be claimed again). Have the leader (${this.leader}) cancel it with swarm_cancel and depend on a replacement task instead.`,
            };
          }
        }
        this.postsPending++;
        let r;
        try {
          r = await this.move(agent, ['post', agent.id, 3, ...ds]);
        } finally {
          this.postsPending--;
        }
        if (r.error) return this.refusedText(r.error);
        const t = r.res.id;
        // the detail: what whoever takes it must know (the files, the shapes agreed, the rules); a title cut at 120
        // characters keeps its rest there
        const cut = full.length > 120 ? full.slice(120).trim() : '';
        const more = cleanText(scrubToken(agent, [cut ? `…${cut}` : '', String(detail || '').trim()].filter(Boolean).join('\n')), { secrets: [agent.model.apiKey] }).slice(0, DETAIL_MAX);
        this.tasks.set(t, { title: t0, by: agent.id, deps: parsed, artifacts: {}, summary: '', paths: new Set(), dirtyPaths: new Set(), ...(more ? { detail: more } : {}) });
        this.emit({ type: 'swarm.post', agent: agent.id, task: t, title: t0, deps: parsed });
        if (this.tasks.size >= this.limits.tasks) this.reachLimit('tasks');
        return { ok: true, summary: `posted t${t}`, output: `Posted task ${t}.${cut ? ' Its title was cut at 120 characters; the rest is in its detail on the board.' : ''}` };
      },
      swarm_claim: async ({ task }) => {
        const h0 = this.held.get(task);
        if (h0 && h0.agent !== agent.id && h0.deadline <= this.now()) await this.reclaim(agent, task);
        return this.gate.withTask(task, async () => {
          await this.clock();
          const r = await this.move(agent, ['claim', agent.id, task, this.lease], task);
          const h = this.held.get(task);
          if (r.error === 'badState' && h && h.agent !== agent.id) {
            const left = Math.max(1, Math.ceil((h.deadline - this.now()) / 1000));
            return { ok: false, summary: `held by ${h.agent}`, output: `The kernel refused the claim: task ${task} is held by agent ${h.agent}. If ${h.agent} does nothing for ${left} more seconds, its lease runs out and you can claim it.` };
          }
          if (r.error) return this.refusedText(r.error, agent, task);
          this.lost.delete(`${agent.id}:${task}`);
          this.held.set(task, { agent: agent.id, epoch: r.res.epoch, deadline: this.now() + this.lease, renewed: this.now() });
          this.emit({ type: 'swarm.status', task, status: 'claimed', agent: agent.id });
          await this.noteWaiting(task);
          return { ok: true, summary: `claimed t${task}`, output: `You hold task ${task}.` };
        });
      },
      swarm_start: async ({ task }) => {
        const r = await this.move(agent, ['start', agent.id, task, this.epochOf(agent, task)], task);
        if (r.error) {
          if (r.error === 'depsNotMet') await this.noteWaiting(task);
          return this.refusedText(r.error, agent, task);
        }
        this.emit({ type: 'swarm.status', task, status: 'running', agent: agent.id });
        // an artifact feeding this task: show it flowing from the agent who made it
        for (const d of (this.tasks.get(task) || {}).deps || []) {
          const from = this.tasks.get(d.on);
          if (d.kind === 'art' && from && from.doneBy && from.doneBy !== agent.id) this.emit({ type: 'swarm.flow', from: from.doneBy, to: agent.id, artifact: d.name });
        }
        const note = await this.syncAgent(agent);
        return { ok: true, summary: `started t${task}`, output: `Task ${task} is running.${note}` };
      },
      swarm_acquire: async ({ task, paths = [] }) => {
        const rels = (Array.isArray(paths) ? paths : []).slice(0, 8).map((p) => this.relOf(agent, p));
        if (!rels.length) return { ok: false, summary: 'no paths', output: 'Give at least one path.' };
        if (rels.some((x) => !x)) return { ok: false, summary: 'outside', output: 'Every path must be inside your working folder.' };
        if (rels.some((x) => GIT_PART.test(x))) return { ok: false, summary: '.git', output: "A path in .git is git's own: the app runs git. Take the work's files only." };
        // a SAVE POINT records no big file, no folder the user left out, no dependency or build folder, nothing its
        // .gitignore names: such a path cannot be written in the Swarm (read it in the folder)
        const notRec = this.place.notRecorded ? await this.place.notRecorded(agent.id, rels) : [];
        if (notRec.length && !this.spMode) return { ok: false, summary: 'linked', output: `In a folder linked to the user's folder (${this.place.linkedNames().join(', ')}: GUILD → SETTINGS links it into every worktree): ${notRec.join(', ')}. You may read it; it cannot be written in this Swarm.` };
        if (notRec.length) return { ok: false, summary: 'not recorded', output: `Not part of the SAVE POINT (a big file, a folder the user left out, a dependency or build folder, or a .gitignore entry): ${notRec.join(', ')}. You may read it in the folder (${notRec.map((x) => path.join(this.place.folder, x)).join(', ')}); it cannot be written in this Swarm.` };
        return this.withAgentWorktree(agent.id, async () => {
          const r = await this.move(agent, ['acquire', agent.id, task, this.epochOf(agent, task), ...rels.map((x) => `x:${this.keyOf(x)}`)], task);
          if (r.error) return this.refusedText(r.error, agent, task);
          if (r.res.granted === false) {
            this.emit({ type: 'swarm.refused', agent: agent.id, move: 'acquire', task, error: 'busy' });
            return this.refusedText('busy: another task holds one of these paths; wait or choose other paths');
          }
          const meta = this.tasks.get(task);
          if (meta) {
            if (!meta.paths) meta.paths = new Set();
            if (!meta.dirtyPaths) meta.dirtyPaths = new Set();
            meta.dirtyAgent = agent.id;
            for (const x of rels) meta.paths.add(x);
          }
          this.emit({ type: 'swarm.lock', agent: agent.id, task, key: rels.join(', '), on: true });
          // A path of an earlier task taken back/cancelled from this agent, changed again after that (a late write):
          // revert ONLY concrete dirty files covered by both `rels` and `agent.lostPaths` that are not protected by
          // another active, awaiting, or committing task of this agent.
          let lateNote = '';
          if (agent.lostPaths.size) {
            const overlapsLost = rels.some((x) => coveredNorm(x, agent.lostPaths) || [...agent.lostPaths].some((lp) => coveredNorm(lp, [x])));
            if (overlapsLost) {
              const otherProt = this.otherTaskProtectedPaths(agent.id, task);
              const relOfGit = (gp) => (this.place && typeof this.place.relOfGit === 'function' ? this.place.relOfGit(gp) : gp);
              try {
                const dirtyGit = await this.place.changed(agent.id, { strict: true });
                const toRevert = [];
                const seen = new Set();
                for (const gp of dirtyGit) {
                  const fileRel = relOfGit(gp);
                  if (!fileRel) continue;
                  const k = normRel(fileRel);
                  if (!k || seen.has(k)) continue;
                  if (coveredNorm(fileRel, rels) && coveredNorm(fileRel, agent.lostPaths) && !coveredNorm(fileRel, otherProt)) {
                    seen.add(k);
                    toRevert.push(gp);
                  }
                }
                const back = toRevert.length ? await this.place.revert(agent.id, toRevert) : [];
                // Only clear lostPaths entries that were fully resolved (covered by `rels` and not overlapping otherProt)
                // AFTER revert() succeeded.
                for (const lp of [...agent.lostPaths]) {
                  const protectedOverlap = coveredNorm(lp, otherProt) || otherProt.some((p) => coveredNorm(p, [lp]));
                  if (coveredNorm(lp, rels) && !protectedOverlap) agent.lostPaths.delete(lp);
                }
                if (back.length) {
                  const shown = back.map((g) => relOfGit(g) || g);
                  this.emit({ type: 'swarm.stray', agent: agent.id, files: shown, action: 'reverted', why: 'lost' });
                  lateNote = ` ${shown.join(', ')} had changes written after an earlier task of yours was taken back or cancelled; they were put back to your last commit first.`;
                }
              } catch (err) {
                const msgErr = short((err && err.message) || err, 200);
                this.errors.push({ agent: agent.id, message: `revert lostPaths for t${task} failed: ${msgErr}` });
                lateNote = ` Warning: could not revert leftover changes from an earlier cancelled/released task (${msgErr}); inspect your worktree before editing.`;
              }
            }
          }
          const note = await this._syncAgent(agent);
          return { ok: true, summary: `holds ${rels.join(', ')}`, output: `Task ${task} holds ${rels.join(', ')} for writing.${lateNote}${note}` };
        });
      },
      swarm_publish: async ({ task, name, summary = '' }) => {
        const n = String(name || 'result').replace(/[\t\r\n]/g, ' ').slice(0, 60);
        const r = await this.move(agent, ['publish', agent.id, task, this.epochOf(agent, task), n], task);
        if (r.error) return this.refusedText(r.error, agent, task);
        const meta = this.tasks.get(task);
        if (meta) {
          meta.artifacts[n] = String(summary).slice(0, 300);
          meta.doneBy = agent.id;
        }
        this.emit({ type: 'swarm.publish', agent: agent.id, task, artifact: n });
        await this.checkReady();
        return { ok: true, summary: `published ${n}`, output: `Published ${n}.` };
      },
      swarm_finish: async ({ task, ok = true, summary = '' }) => {
        const epoch = this.epochOf(agent, task);
        const meta = this.tasks.get(task);
        // The tool wrapper holds the task step through the lock snapshot and finish.
        let paths = [];
        if (this.held.get(task)?.agent === agent.id) {
          await this.clock();
          const locks = await this.gate.held(task, epoch);
          const exclusive = locks.filter((lock) => lock.mode === 'x').map((lock) => lock.key);
          paths = [...(meta?.paths || [])].filter((rel) => covered(this.keyOf(rel), exclusive));
        }
        const r = await this.move(agent, ['finish', agent.id, task, epoch, ok ? 'ok' : 'fail'], task);
        if (r.error) return this.refusedText(r.error, agent, task);
        const sum = short(summary, SUMMARY_MAX);
        if (meta) Object.assign(meta, { summary: sum, doneBy: agent.id, final: true, failed: !ok });
        // Protect committing paths BEFORE removing from `held`, so a concurrent cancel/release of another task
        // cannot undo files waiting to be committed in `mergeTask`.
        if (ok && paths.length) this.trackCommitting(agent.id, task, paths);
        this.held.delete(task);
        this.emit({ type: 'swarm.status', task, status: ok ? 'done' : 'failed', agent: agent.id, ...(sum ? { summary: sum } : {}) });
        this.emit({ type: 'swarm.lock', agent: agent.id, task, key: '', on: false });
        this.activity();
        if (!ok) {
          await this.withAgentWorktree(agent.id, async () => {
            const { undoFiles } = await this.resolveUndoPaths(agent.id, [...paths, ...(meta?.dirtyPaths || [])], { excludeTask: task });
            if (undoFiles.length) await this.place.undo(agent.id, undoFiles);
            if (meta) {
              if (meta.paths) meta.paths.clear();
              if (meta.dirtyPaths) meta.dirtyPaths.clear();
            }
          });
          await this.checkReady();
          return { ok: true, summary: `t${task} failed`, output: `Task ${task} is failed; its changes were undone.` };
        }
        // the merge runs in the order tasks finished; a later sync waits for it
        const job = this.chain.then(async () => {
          try {
            const res = await this.mergeTask(agent, task, paths);
            if (res.ok) this.pruneCommittedDirtyPaths(agent.id, task, paths, res.files || []);
            return res;
          } finally {
            this.untrackCommitting(agent.id, task);
          }
        });
        this.chain = job.catch(() => {});
        const m = await job.catch((err) => ({ ok: false, note: String((err && err.message) || err) }));
        if (m.ok && meta) {
          if (meta.paths) meta.paths.clear();
          if (meta.dirtyPaths) meta.dirtyPaths.clear();
        }
        await this.checkReady();
        return { ok: true, summary: `finished t${task}`, output: `Task ${task} is done. ${m.ok ? m.note : `It was not merged: ${m.note}.`}` };
      },
      swarm_await: async ({ task, on, kind, name }) => {
        const onId = Number(on);
        const dep = kind === 'artifact' ? `art:${onId}:${String(name || 'result').replace(/[\t:\r\n]/g, ' ')}` : `hard:${onId}`;
        const board = await this.boardTasks();
        const target = board.find((x) => x.id === onId);
        if (target?.status === 'cancelled') {
          return {
            ok: false,
            summary: 'cancelled dependency',
            output: `Cannot await task ${onId}: task ${onId} is already cancelled and will never complete. Choose another task or continue without waiting on t${onId}.`,
          };
        }
        if (capExhausted(target)) {
          return {
            ok: false,
            summary: 'exhausted dependency',
            output: `Cannot await task ${onId}: task ${onId} reached its claim limit (${target.attempts}/${target.cap}, capReached) and can never be claimed again. Have the leader (${this.leader}) cancel it with swarm_cancel and wait on a replacement task instead.`,
          };
        }
        const r = await this.move(agent, ['await', agent.id, task, this.epochOf(agent, task), dep], task);
        if (r.error) return this.refusedText(r.error);
        await this.withAgentWorktree(agent.id, () => this.snapshotDirtyForTask(agent.id, task));
        this.tasks.get(task)?.paths.clear();
        this.emit({ type: 'swarm.lock', agent: agent.id, task, key: '', on: false });
        this.emit({ type: 'swarm.status', task, status: 'blocked', agent: agent.id, waitsFor: onId });
        await this.noteWaiting(task);
        return { ok: true, summary: `t${task} waits for t${onId}`, output: `Task ${task} is paused until task ${onId} is ready. Its path locks were released. You may end your turn now: you are woken when it is there. Then call swarm_resume and acquire any paths you still need.` };
      },
      swarm_resume: async ({ task }) => {
        const r = await this.move(agent, ['resume', agent.id, task, this.epochOf(agent, task)], task);
        if (r.error) return this.refusedText(r.error);
        this.emit({ type: 'swarm.status', task, status: 'running', agent: agent.id });
        return { ok: true, summary: `resumed t${task}`, output: `Task ${task} is running again.` };
      },
      // written work goes back only by the leader, with a reason (release.js)
      swarm_release: async (args) => releaseTask(this, agent, args),
      // obsolete/duplicate/replaced task cancelled by the leader, with a reason (cancel.js)
      swarm_cancel: async (args) => cancelTask(this, agent, args),
      swarm_say: async ({ text, to, re, task }) => {
        // (models often begin with their own name, which the board already shows: "B: …" becomes "…")
        const t = String(text || '').replace(/\s+/g, ' ').trim().replace(new RegExp(`^(${agent.id}\\s*[:：]\\s*)+`), '');
        const r = this.say(agent.id, { text: t, to, re, task });
        if (r.error === 'noAgent') return { ok: false, summary: 'no such agent', output: `There is no agent "${r.name}". Agents: ${[...this.agents.keys()].join(', ')}; or "all", or "you" for the user.` };
        if (r.error === 'self') return { ok: false, summary: 'to yourself', output: 'That message is addressed to yourself. Write to another agent, "all" or "you".' };
        if (r.error === 'noMessage') return { ok: false, summary: 'no such message', output: `There is no message #${r.n} to answer.` };
        if (r.error === 'noTask') return { ok: false, summary: 'no such task', output: `There is no task ${r.n}.` };
        if (r.error) return { ok: false, summary: 'empty', output: 'Write some text.' };
        return { ok: true, summary: `said #${r.n}`, output: `Sent as #${r.n}.` };
      },
      swarm_wait_window: async (args) => this.windowWatcher.arm(agent, args || {}),
      // an agent that holds a task that can run has work: "done" would leave the task where it is until its lease
      // runs out
      swarm_done: async () => {
        if (this.windowWatcher?.hasArmedWatch(agent.id)) {
          return { ok: true, summary: 'waiting on window', output: 'Window watch is active. End your turn now; you will be woken when your assigned window matches.' };
        }
        const tasks = await this.boardTasks();
        const byId = new Map(tasks.map((t) => [t.id, t]));
        const mine = tasks.filter((t) => t.owner === agent.id && (t.status === 'running' || (t.status === 'claimed' && depsMet(t, byId))));
        if (mine.length) return { ok: false, summary: 'holds work', output: `You hold task ${mine.map((t) => t.id).join(', ')} and it can run: do it and swarm_finish it, swarm_await another task it waits for, or give it back with swarm_release. Then call swarm_done.` };
        return { ok: true, summary: 'done', output: 'Noted. End your turn now; you are woken when there is something for you.' };
      },
      // files a command changed that none of the agent's tasks holds: back to its last commit (a new one removed)
      swarm_revert: async ({ paths = [] }) => {
        const rels = (Array.isArray(paths) ? paths : [paths]).slice(0, 50).map((p) => this.relOf(agent, p));
        if (!rels.length) return { ok: false, summary: 'no paths', output: 'Give at least one path.' };
        if (rels.some((x) => !x)) return { ok: false, summary: 'outside', output: 'Every path must be inside your working folder.' };
        if (rels.some((x) => GIT_PART.test(x))) return { ok: false, summary: '.git', output: "A path in .git is git's own." };
        return this.withAgentWorktree(agent.id, async () => {
          // Protect all paths held by active tasks, committing in mergeTask, or dirty in awaiting/paused tasks.
          const prot = this.otherTaskProtectedPaths(agent.id, null);
          const overlap = rels.filter((r) => coveredNorm(r, prot) || prot.some((p) => coveredNorm(p, [r])));
          if (overlap.length) {
            const conflicting = prot.filter((p) => coveredNorm(p, rels) || rels.some((r) => coveredNorm(r, [p])));
            const shown = [...new Set([...overlap, ...conflicting])].slice(0, 8);
            return {
              ok: false,
              summary: 'held',
              output: `A task of yours holds or is committing ${shown.join(', ')}: to undo your work on it, write the file again (or give the task back with swarm_release).`,
            };
          }
          const relOfGit = (gp) => (this.place && typeof this.place.relOfGit === 'function' ? this.place.relOfGit(gp) : gp);
          let dirtyGit;
          try {
            dirtyGit = await this.place.changed(agent.id, { strict: true });
          } catch (err) {
            const msgErr = short((err && err.message) || err, 200);
            return { ok: false, summary: 'revert failed', output: `Could not inspect changed files (${msgErr}). Nothing was reverted.` };
          }
          const toRevert = [];
          const seen = new Set();
          for (const gp of dirtyGit) {
            const fileRel = relOfGit(gp);
            if (!fileRel) continue;
            const k = normRel(fileRel);
            if (!k || seen.has(k)) continue;
            if (coveredNorm(fileRel, rels) && !coveredNorm(fileRel, prot)) {
              seen.add(k);
              toRevert.push(gp);
            }
          }
          if (!toRevert.length) return { ok: true, summary: 'put back 0', output: 'Nothing to put back.' };
          let done;
          try {
            done = await this.place.revert(agent.id, toRevert);
          } catch (err) {
            const msgErr = short((err && err.message) || err, 200);
            this.errors.push({ agent: agent.id, message: `swarm_revert failed: ${msgErr}` });
            return { ok: false, summary: 'revert failed', output: `Could not revert files (${msgErr}).` };
          }
          for (const g of done) {
            for (const s of [...agent.strays]) if (normRel(s) === normRel(g)) agent.strays.delete(s);
          }
          const shown = done.map((g) => relOfGit(g) || g);
          if (shown.length) this.emit({ type: 'swarm.stray', agent: agent.id, files: shown.slice(0, 8), more: Math.max(0, shown.length - 8), action: 'undone' });
          return { ok: true, summary: `put back ${shown.length}`, output: shown.length ? `Put back as in your last commit: ${shown.join(', ')}.` : 'Nothing to put back.' };
        });
      },
      // a background command of this agent (run_command background: true)
      stop_background: async ({ n }) => this.bg.stop(agent.id, Number(n)),
    };
    const quiet = new Set(['swarm_board', 'swarm_post', 'swarm_say', 'swarm_set_criteria']);
    const depOps = new Set(['swarm_post', 'swarm_await', 'swarm_cancel']);
    const changesLocks = new Set(['swarm_start', 'swarm_acquire', 'swarm_finish', 'swarm_await', 'swarm_resume', 'swarm_release', 'swarm_cancel']);
    for (const k of Object.keys(H)) {
      const fn = H[k];
      H[k] = async (args) => {
        const input = toolArgs(k, args);
        // a task tool without a task number: said here, before the kernel (it is not the kernel's refusal)
        if (TASK_TOOLS.has(k) && !(Number.isSafeInteger(input.task) && input.task > 0)) {
          return { ok: false, summary: 'no task', output: `${k} needs task: the number of a task on the board (an integer). Nothing was done.${agent.drain()}` };
        }
        const act = () => {
          if (this.ending || this.ac.signal.aborted) return { ok: false, summary: 'over', output: 'The Swarm is ending. End your turn.' };
          this.touch(agent);
          return fn(input);
        };
        const runLocked = () => (changesLocks.has(k) ? this.gate.withTask(input.task, act) : act());
        const res = await (depOps.has(k) ? this.withDepLock(runLocked) : runLocked());
        // the first agent moves alone until it did something besides reading, posting and talking
        if (this.leader === agent.id && !quiet.has(k)) this.letOthersGo();
        this.schedule();
        // the notes it has not got yet come after the result
        const remind = agent.id === this.leader && !this.criteria.length && k === 'swarm_post'
          ? '\nPost 3–7 checks for the user’s goal with swarm_set_criteria before continuing.' : '';
        return res && typeof res.output === 'string' ? { ...res, output: res.output + remind + agent.drain() } : res;
      };
    }
    return H;
  }

  letOthersGo() {
    if (this.othersGo) return;
    this.othersGo = true;
    this.schedule();
  }

  // a path the agent names, relative to its working folder (null when it leaves the folder)
  relOf(agent, p) {
    const root = this.place.rootOf(agent.id);
    const r = path.relative(root, path.resolve(root, String(p || '')));
    if (!r || r.startsWith('..') || path.isAbsolute(r)) return null;
    return r.replace(/\\/g, '/');
  }

  // the kernel key of a path: relative to the folder, so it is the same in every agent's worktree
  keyOf(rel) {
    return `fs:${normRel(rel)}`;
  }

  // a task finished ok: commit the files it held, put that commit on the shared branch, tell the kernel
  async mergeTask(agent, task, paths) {
    // (suspended for a restart: the shared branch stays as the record has it)
    if (this.suspended) return { ok: false, note: 'the server is restarting' };
    const title = this.tasks.get(task)?.title || 'task';
    const c = await this.place.commitTask(agent.id, paths, `t${task}: ${title}`);
    if (!c.ok) {
      this.mergeFails.push({ task, agent: agent.id, why: c.why });
      this.emit({ type: 'swarm.mergefail', agent: agent.id, task, why: c.why });
      return { ok: false, note: c.why };
    }
    await this.gate.move(['merge', MERGER, this.merger.m, this.merger.epoch, this.merger.key, task], MERGER);
    this.sharedHead = await this.place.wts.sha(this.place.int.branch);
    this.tasks.get(task).integrated = true;
    this.emit({ type: 'swarm.merge', agent: agent.id, task, files: c.files.length });
    return { ok: true, note: c.note, files: c.files };
  }

  // A wrapper keeps a successful write distinct from a path the kernel did not cover.
  async withCoveredPath(agent, rel, run = () => true) {
    const key = this.keyOf(rel);
    for (const [task, h] of this.held) {
      if (h.agent !== agent.id) continue;
      const written = await this.gate.withTask(task, async () => {
        if (this.ending || this.ac.signal.aborted || this.held.get(task) !== h) return null;
        return this.withAgentWorktree(agent.id, async () => {
          if (this.ending || this.ac.signal.aborted || this.held.get(task) !== h) return null;
          await this.clock();
          if (!(await this.gate.covers(task, h.epoch, key)) || this.ending || this.ac.signal.aborted) return null;
          const result = await run();
          this.claimDirtyFile(agent.id, task, rel);
          return { result };
        });
      });
      if (written) return written;
    }
    return null;
  }

  // a write by this agent: only when one of its tasks holds the path right now (one step with the check). Its own
  // scratch folder is not part of any task: a write there goes through without the kernel
  guardFor(agent) {
    return async (abs, run) => {
      if (this.ending || this.ac.signal.aborted) return { refused: 'the Swarm is ending' };
      const sc = this.scratch.get(agent.id);
      if (sc) {
        const r = path.relative(sc, path.resolve(abs));
        if (r && !r.startsWith('..') && !path.isAbsolute(r)) return { result: await run() };
      }
      const rel = this.relOf(agent, abs);
      if (!rel) return { refused: 'the path is outside your working folder' };
      this.touch(agent);
      return (await this.withCoveredPath(agent, rel, run)) || { refused: `none of your tasks holds ${rel} (use swarm_acquire first)` };
    };
  }

  // ── commands (stage 1b) ───────────────────────────────────────────────
  // the paths (relative to the repository) the agent's tasks hold now, plus committing paths (and optionally
  // awaiting tasks' concrete dirtyPaths for checkStrays)
  heldGitPaths(agent, { includeAwaitingDirty = false } = {}) {
    const out = new Set();
    const toGit = (p) => (this.place && typeof this.place.gitPath === 'function' ? this.place.gitPath(p) : p);
    for (const [task, h] of this.held) {
      if (h.agent !== agent.id) continue;
      for (const p of (this.tasks.get(task) || { paths: [] }).paths) out.add(toGit(p));
    }
    const comm = this.committing.get(agent.id);
    if (comm) {
      for (const set of comm.values()) for (const p of set) out.add(toGit(p));
    }
    if (includeAwaitingDirty) {
      for (const [id, m] of this.tasks) {
        if (!m || m.final || m.cancelled || m.failed || !m.dirtyPaths?.size) continue;
        const owner = this.held.get(id)?.agent || m.dirtyAgent;
        if (owner !== agent.id) continue;
        for (const p of m.dirtyPaths) out.add(toGit(p));
      }
    }
    return out;
  }

  // the shared branch into the agent's worktree. A change the agent left in a file it does not hold, that this would
  // overwrite, is put back to its last commit first (and the agent hears it) → '' or a note for the agent
  async syncAgent(agent) {
    return this.withAgentWorktree(agent.id, () => this._syncAgent(agent));
  }

  async _syncAgent(agent) {
    await this.chain;
    let note = '';
    const dirty = await this.place.changed(agent.id);
    if (dirty.length) {
      const held = this.heldGitPaths(agent);
      const coming = new Set((await this.place.incoming(agent.id)).map((f) => normRel(f)));
      const hit = dirty.filter((f) => coming.has(normRel(f)) && !coveredNorm(f, held));
      if (hit.length) {
        let back = [];
        try {
          back = await this.place.revert(agent.id, hit);
        } catch (err) {
          note = ` Could not put back stray changes (${short((err && err.message) || err, 160)}).`;
        }
        if (back.length) {
          this.pruneDirtyGitPaths(agent.id, back);
          for (const g of back) {
            for (const s of [...agent.strays]) if (normRel(s) === normRel(g)) agent.strays.delete(s);
          }
          const shown = back.map((g) => this.place.relOfGit(g));
          this.emit({ type: 'swarm.stray', agent: agent.id, files: shown.slice(0, 8), more: Math.max(0, shown.length - 8), action: 'reverted', why: 'sync' });
          note = ` Your changes to ${shown.join(', ')} (no task of yours holds them) were put back to your last commit: a finished task changed them, and its version comes in now.`;
        }
      }
    }
    return note + (await this.place.sync(agent.id));
  }

  // after a command: files it changed that none of the agent's tasks holds, not told yet → the words added after the
  // command's result ('' when there are none)
  async checkStrays(agent) {
    const held = this.heldGitPaths(agent, { includeAwaitingDirty: true });
    const strays = (await this.place.changed(agent.id)).filter((f) => !coveredNorm(f, held) && !GIT_PART.test(f));
    const now = new Set(strays);
    for (const f of [...agent.strays]) if (!now.has(f)) agent.strays.delete(f); // put back or committed since
    const fresh = strays.filter((f) => !agent.strays.has(f));
    for (const f of fresh) agent.strays.add(f);
    if (!fresh.length) return '';
    const shown = fresh.map((g) => this.place.relOfGit(g) || g);
    this.emit({ type: 'swarm.stray', agent: agent.id, files: shown.slice(0, 8), more: Math.max(0, shown.length - 8), action: 'told' });
    return `\n\n[Swarm] Files this command changed that none of your tasks holds: ${shown.slice(0, 20).join(', ')}${shown.length > 20 ? ` and ${shown.length - 20} more` : ''}. They never go into the shared branch. If a task of yours needs one, take it with swarm_acquire; if not, put it back with swarm_revert.`;
  }

  // the Swarm's fence for a command (swarm/commands.js): git that writes, a folder that is not the agent's own named.
  // → null, or { why: 'git' | 'fence', text } (said on the board as swarm.fence)
  fenceCommand(agent, details) {
    const op = details.op || {};
    const command = op.command || details.target || '';
    const r = this.place && this.place.roots.get(agent.id);
    if (!r) return null;
    const others = [...this.place.roots].filter(([id]) => id !== agent.id).map(([, x]) => x.wt);
    if (this.place.int) others.push(this.place.int.path);
    if (this.iso.repo) others.push(this.iso.repo);
    if (this.iso.gitDir) others.push(this.iso.gitDir);
    // a SAVE POINT: the user's folder and the SAVE POINT's own folder (its git folder) too
    others.push(...(this.place.forbidden || []));
    const f = fenceOf(command, { cwd: op.cwd || r.root, dialect: op.dialect, own: r.wt, others, gitFiles: [path.join(r.wt, '.git')] });
    if (f) this.emit({ type: 'swarm.fence', agent: agent.id, command: short(command, 160), why: f.why });
    return f;
  }

  // run_command of a Swarm agent (after its approval): in its folder, with its ports; background: true keeps it running
  async commandRun(agent, rawArgs, signal) {
    if (this.ending || signal.aborted) return { ok: false, summary: 'over', output: 'The Swarm is ending. End your turn.' };
    let args = {};
    try {
      args = typeof rawArgs === 'string' ? (rawArgs.trim() ? JSON.parse(rawArgs) : {}) : rawArgs || {};
    } catch (err) {
      return { ok: false, output: `invalid JSON arguments: ${err.message}`, summary: 'bad args' };
    }
    const root = this.place.rootOf(agent.id);
    if (args.background) {
      return this.bg.start(agent.id, { command: String(args.command || ''), cwd: root, env: agent.env, dir: this.scratchFor(agent.id) });
    }
    const scratch = this.scratchFor(agent.id);
    const useSh = !(this.host && this.host.settings && this.host.settings.crunchSh === false);
    return executeTool('run_command', args, root, signal, {
      env: agent.env,
      ...(scratch ? { roots: [scratch] } : {}),
      ...(useSh ? {} : { crunchSh: false }),
    });
  }

  // after a command ran: its line on the board, and what it changed outside the agent's tasks
  async afterCommand(agent, rawArgs, res) {
    let args = {};
    try {
      args = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : rawArgs || {};
    } catch {
      args = {};
    }
    if (!args.background) this.emit({ type: 'swarm.cmd', agent: agent.id, command: short(args.command || '', 160), ok: !!(res && res.ok), summary: short((res && res.summary) || '', 60) });
    try {
      return await this.checkStrays(agent);
    } catch {
      return '';
    }
  }

  // a command the way our own loop makes one (the mock uses it): its call in the AGENT LOG, the approval (the fence,
  // the session's mode, the prohibitions), the command, the check after it
  async agentCommand(agent, args, signal) {
    const id = `c${agent.id}${++this.cmdSeq}`;
    const root = this.place.rootOf(agent.id);
    const scratch = this.scratchFor(agent.id);
    const emit = (ev) => this.agentEvent(agent, { t: Date.now(), ...ev });
    emit({ type: 'tool.call', id, name: 'run_command', args: JSON.stringify(args) });
    const details = await describeForApproval('run_command', args, root, { roots: scratch ? [scratch] : [] });
    let reason = null;
    const decision = await agent.approve()({ id, tool: 'run_command', emit, signal, details, onBlocked: (x) => (reason = x) });
    let res;
    if (decision === 'deny') res = { ok: false, output: reason || 'The user denied this action. Do not retry it; ask the user or choose another approach.', summary: reason ? 'refused' : 'denied by user' };
    else {
      res = await this.commandRun(agent, args, signal);
      const more = await this.afterCommand(agent, args, res);
      if (more) res = { ...res, output: `${res.output}${more}` };
    }
    emit({ type: 'tool.result', id, ok: res.ok, summary: res.summary, output: String(res.output).slice(0, 4000) });
    return res;
  }

  // the agent's scratch folder: DATA_DIR/scratch/<session id>/<swarm id>-<agent>, inside the session's own, so it
  // goes with that session (sessions.js). null when it cannot be made
  scratchFor(id) {
    if (this.scratch.has(id)) return this.scratch.get(id);
    let dir = path.join(scratchDirOf(this.sessionId), `${this.id}-${id}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      dir = null;
    }
    this.scratch.set(id, dir);
    return dir;
  }

  // ── who works next ────────────────────────────────────────────────────
  // decide() runs after anything that may change who should work; calls that come while it runs make it run again
  schedule() {
    if (this.sched.running) {
      this.sched.again = true;
      return;
    }
    this.sched.running = true;
    setImmediate(async () => {
      try {
        do {
          this.sched.again = false;
          await this.decide();
        } while (this.sched.again && !this.ending);
      } catch (err) {
        if (!this.ending) {
          this.errors.push({ agent: '-', message: short((err && err.message) || err, 300) });
          this.endNow(err && err.code === 'kernelDown' ? 'kernel-down' : 'failed');
        }
      } finally {
        this.sched.running = false;
      }
    });
  }

  async decide() {
    if (this.ending || !this.place || !this.merger) return;
    const list = [...this.agents.values()];
    if (this.ac.signal.aborted) {
      // STOP or the time limit: the turns end (aborted), then the Swarm
      if (!list.some((a) => a.state === 'working')) this.endNow(this.stopped ? 'stopped' : 'limit');
      return;
    }
    if (this.limitReason === 'turns') {
      if (!list.some((a) => a.state === 'working')) this.endNow('limit');
      return;
    }
    // the check runs (every task was done): what comes next is decided when it ends
    if (this.checking) return;
    let launched = false;
    // 0. an agent that rested for its usage, whose window has reset: back to work (D-4)
    for (const a of list) {
      if (a.state !== 'held' || a.heldUntil > Date.now()) continue;
      a.heldUntil = 0;
      a.state = a.turnN ? 'idle' : 'new';
      this.emit({ type: 'swarm.agent', agent: a.id, state: a.state, turn: a.turnN, why: 'unheld' });
    }
    // 1. the agents that have not started: the first one at once, the others once it posted its work
    for (const a of list) {
      if (a.state !== 'new' || (a.id !== this.leader && !this.othersGo)) continue;
      launched = this.launch(a, 'start') || launched;
    }
    let tasks = await this.boardTasks();
    if (this.ending) return;
    let byId = new Map(tasks.map((t) => [t.id, t]));
    const idle = (a) => a.state === 'idle' || a.state === 'stalled';
    const expiredOf = (t) => {
      const h = this.held.get(t.id);
      if (!h || h.deadline > this.now()) return false;
      const holder = this.agent(h.agent);
      if (!holder || holder.state === 'working' || holder.pendingApprovals) return false;
      return t.status === 'running' || (t.status === 'claimed' && depsMet(t, byId));
    };
    // Auto-reclaim expired final-attempt tasks so they become claim-exhausted `todo` instead of waking workers into capReached.
    let reclaimed = false;
    for (const t of tasks) {
      if (!expiredOf(t) || !finalAttempt(t)) continue;
      const h = this.held.get(t.id);
      const lead = this.agent(this.leader);
      const actor = lead && h?.agent !== lead.id ? lead : [...this.agents.values()].find((a) => a.id !== h?.agent);
      if (actor && await this.reclaim(actor, t.id)) reclaimed = true;
    }
    if (reclaimed) {
      if (this.ending) return;
      tasks = await this.boardTasks();
      if (this.ending) return;
      byId = new Map(tasks.map((t) => [t.id, t]));
    }
    // Notify the leader once for each claim-exhausted task before waking idle agents with notes.
    for (const t of tasks) {
      if (!capExhausted(t) || this.capNotified.has(t.id)) continue;
      const lead = this.agent(this.leader);
      if (!lead) continue;
      this.capNotified.add(t.id);
      const meta = this.tasks.get(t.id) || {};
      const title = meta.title ? ` "${meta.title}"` : '';
      const depsOnT = tasks.filter(
        (u) => u.id !== t.id && u.status !== 'done' && u.status !== 'cancelled'
          && (u.deps || []).some((d) => d.on === t.id && (d.kind === 'hard' || d.kind === 'art' || d.kind === 'artifact')),
      );
      if (depsOnT.length > 0) {
        const depIds = depsOnT.map((u) => 't' + u.id).join(', ');
        lead.addNote('remind', `Task ${t.id}${title} reached its claim limit (${t.attempts}/${t.cap}, capReached) and can never be claimed again. Active tasks depending on it (${depIds}) cannot run either: cancel ${depIds} first with swarm_cancel, then cancel task ${t.id} with swarm_cancel, and post replacement task(s) with swarm_post.`, { task: t.id });
      } else {
        lead.addNote('remind', `Task ${t.id}${title} reached its claim limit (${t.attempts}/${t.cap}, capReached) and can never be claimed again. Cancel task ${t.id} with swarm_cancel and post a replacement task with swarm_post if its work is still needed.`, { task: t.id });
      }
    }
    const unfinished = tasks.some((t) => !INACTIVE.has(t.status));
    // 2. an idle agent with a note for it
    for (const a of list) {
      if (!idle(a)) continue;
      const notes = a.pending((n) => n.kind === 'msg' || n.kind === 'ready' || n.kind === 'lost' || n.kind === 'continue' || n.kind === 'remind');
      if (!notes.length) continue;
      const aiOnly = notes.every((n) => n.kind === 'msg' && n.from !== 'you');
      if (aiOnly) {
        // other agents' messages alone: only while work is left, and three wakes in a row at most with no
        // accepted operation in between (two agents could otherwise write to each other for ever)
        if (!unfinished) continue;
        if (a.msgWakeOps !== this.kernelOps) {
          a.msgWakeOps = this.kernelOps;
          a.msgWakes = 0;
        }
        if (a.msgWakes >= MSG_WAKES) continue;
        a.msgWakes++;
      } else a.msgWakes = 0;
      const first = ['lost', 'ready', 'msg', 'continue', 'remind'].find((k) => notes.some((n) => n.kind === k));
      launched = this.launch(a, `wake:${first}`) || launched;
    }
    // 3. free work: a task nobody holds, or a runnable one whose holder is not working and let its lease run out.
    // The agents at work that hold nothing will look for work themselves; idle agents are woken only for what is
    // left beyond them, one per task, the one woken longest ago first
    // (a task that waits for another one or exhausted its claim limit is not offered: the agent woken for it could not start or claim it)
    const free = tasks.filter((t) => (t.status === 'todo' && !this.held.has(t.id) && !capExhausted(t) && depsMet(t, byId)) || (expiredOf(t) && !finalAttempt(t)));
    const holdsAny = (a) => [...this.held.values()].some((h) => h.agent === a.id);
    const seekers = list.filter((a) => a.state === 'new' || (a.state === 'working' && a.offer == null && !holdsAny(a))).length;
    const offers = new Set(list.filter((a) => a.state === 'working' && a.offer != null).map((a) => a.offer));
    let room = free.length - seekers;
    for (const t of free) {
      if (room <= 0) break;
      if (offers.has(t.id)) {
        room--;
        continue;
      }
      const no = this.offered.get(t.id) || new Set();
      const h = this.held.get(t.id);
      // an agent near its usage limit comes last (D-4): it is woken only when no other agent can be
      const nearN = (a) => (this.near(a) ? 1 : 0);
      const cand = list.filter((a) => idle(a) && !holdsAny(a) && !this.windowWatcher?.isWatching(a.id) && !no.has(a.id) && (!h || h.agent !== a.id)).sort((x, y) => nearN(x) - nearN(y) || x.lastWokeAt - y.lastWokeAt);
      if (!cand.length) continue;
      const a = cand[0];
      a.offer = t.id;
      const meta = this.tasks.get(t.id) || {};
      const detail = meta.detail ? `\nIts detail: ${meta.detail}` : '';
      a.addNote('task', h ? `Task ${t.id}${meta.title ? ` "${meta.title}"` : ''} is held by ${h.agent}, who did nothing on it for longer than its lease: you may take it with swarm_claim.${detail}` : `Task ${t.id}${meta.title ? ` "${meta.title}"` : ''} is free: nobody holds it. Take it with swarm_claim if you can do it.${detail}`, { task: t.id });
      launched = this.launch(a, 'wake:task') || launched;
      room--;
    }
    // 4. nobody works and nothing would wake anyone: the end. A lease still running on a task that could run, held by
    // an agent that is not working, is something that will wake someone (it runs out, then that task is free work)
    const runsOut = tasks.some((t) => {
      const h = this.held.get(t.id);
      if (!h || h.deadline <= this.now()) return false;
      const holder = this.agent(h.agent);
      return !!holder && holder.state !== 'working' && (t.status === 'running' || (t.status === 'claimed' && depsMet(t, byId)));
    });
    const watching = !!this.windowWatcher?.hasActive();
    if (!launched && !runsOut && !watching && !list.some((a) => a.state === 'working' || (a.state === 'new' && (a.id === this.leader || this.othersGo)))) {
      const status = !tasks.length
        ? 'empty'
        : tasks.some((t) => t.status === 'done') && tasks.every((t) => t.status === 'done' || t.status === 'cancelled') && !this.mergeFails.length
          ? 'done'
          : 'left';
      // every task done: the check runs on the shared result first (once for each state of it)
      if (status === 'done' && this.checkDue()) {
        this.runCheck();
        return;
      }
      this.endNow(status);
    }
  }

  // ── the check (check.js): the command that checks the whole result, run on it when every task is done ──
  checkCommand() {
    return checkCommandOf(this);
  }

  checkDue() {
    return checkDue(this);
  }

  runCheck() {
    return runCheck(this);
  }

  // start a turn of this agent (not awaited: the scheduler runs on)
  launch(agent, why) {
    if (this.ending || this.ac.signal.aborted || this.limitReason) return false;
    this.turnCount++;
    if (this.limits.turns > 0 && this.turnCount >= this.limits.turns) this.reachLimit('turns');
    agent.state = 'working';
    agent.turnN++;
    this.checkpoint();
    agent.lastWokeAt = Date.now();
    agent.lastEventAt = Date.now();
    agent.ops = 0;
    agent.okOps = 0;
    agent.workCallIds.clear();
    agent.lastStepLimit = false;
    agent.turnKernelOps = this.kernelOps;
    if (why !== 'wake:task') agent.offer = null;
    this.windowWatcher?.onAgentTurnStart(agent.id);
    this.emit({ type: 'swarm.agent', agent: agent.id, state: 'working', why, turn: agent.turnN, turns: this.turnCount });
    this.activity();
    const p = this.agentTurn(agent, why).catch(() => {});
    this.turns.add(p);
    p.finally(() => this.turns.delete(p));
    return true;
  }

  async agentTurn(agent, why) {
    agent.record({ type: 'swarm.turn', n: agent.turnN, why });
    // (Claude Code that goes on by itself after a background task: its notes come as interrupts while it works)
    const notes = why === 'bg' ? [] : agent.takeNotes('wake');
    const block = noteBlock(agent.id, notes);
    let failed = null;
    try {
      if (agent.model.provider === 'mock') await runMockSwarmTurn(this, agent, { why, notes, signal: this.ac.signal });
      else if (agent.harness) await this.harnessTurn(agent, block, why);
      else await this.modelTurn(agent, block, why);
      agent.failures = 0;
    } catch (err) {
      if (!this.ac.signal.aborted) {
        failed = short((err && err.message) || err, 300);
        agent.failures++;
        agent.lastError = failed;
        agent.record({ type: 'error', message: failed });
        this.errors.push({ agent: agent.id, message: failed });
      }
    }
    await this.afterTurn(agent, failed).catch(() => {});
  }

  // one turn of our own loop: the Swarm's rules and tools, the agent's folder, its inbox, the kernel's write check
  async modelTurn(agent, block, why = 'start') {
    const H = this.handlers(agent);
    const extraTools = TOOLS.map((def) => ({ def, run: (args) => H[def.function.name](args || {}) }));
    const root = this.place.rootOf(agent.id);
    const scratch = this.scratchFor(agent.id);
    const useSh = !(this.host && this.host.settings && this.host.settings.crunchSh === false) && isCrunchShAvailable();
    const sys = systemText(this.lang, { lease: this.lease, scratch: !!scratch, crunchSh: useSh });
    const fresh = agent.turnN === 1 || !agent.messages || agent.messages.reduce((n, m) => n + messageTokens(m), 0) > CONVO_MAX;
    const start = firstPrompt(this.lang, { goal: this.goal, agent: agent.id, n: this.agents.size, root, first: !this.resume && agent.turnN === 1 && this.leader === agent.id, resumed: !!this.resume, ports: agent.ports, sp: this.spNote || null, linked: this.linkNote || null });
    const prompt = agent.turnN === 1 ? (block ? `${start}\n\n${block}` : start) : wakePrompt(this.lang, block, { continued: why === 'wake:continue' });
    // our loop takes no separate system text: the Swarm's rules go first in the message
    const messages = fresh ? [{ role: 'user', content: `${sys}\n\n${agent.turnN === 1 ? prompt : `${start}\n\n${prompt}`}` }] : [...agent.messages, { role: 'user', content: prompt }];
    let ended = null;
    await this.host.runner({
      messages,
      emit: (ev) => {
        if (ev.type === 'turn.end') {
          ended = Array.isArray(ev.messages) ? ev.messages : [];
          if (ev.stepLimitReached) agent.lastStepLimit = true;
          agent.record({ type: 'turn.end', ...(ev.stepLimitReached ? { stepLimitReached: true } : {}) });
          return;
        }
        this.agentEvent(agent, ev);
      },
      signal: this.ac.signal,
      approve: agent.approve(),
      workspace: root,
      model: agent.model,
      effort: null,
      replyLang: resolveReplyLang(this.lang, this.lang),
      harnessSession: null,
      onHarnessSession: () => {},
      permission: this.mode(),
      maxSteps: this.cfg.stepsPerTurn,
      system: sys,
      worker: null,
      equipKit: null,
      guardWrite: this.guardFor(agent),
      extraTools,
      scratch,
      inbox: agent.inbox,
      sessionId: this.sessionId || null,
      swarmAgent: { runId: this.id, agentId: agent.id },
      parentTaskId: this.id || null,
      participants: [...this.agents.values()].filter((a) => a && a.model).map((a) => ({ role: 'swarm_worker', model: a.model })),
      // run_command with background, in the agent's folder with its ports; after it, the files it changed outside
      // the agent's tasks (server/agent.js commandDef, runCommand, afterTool)
      swarmTools: {
        commandDef: commandDef({ crunchSh: useSh }),
        runCommand: (args, signal) => this.commandRun(agent, args, signal),
        afterTool: (name, args, res) => (name === 'run_command' ? this.afterCommand(agent, args, res) : ''),
      },
    });
    agent.messages = ended ? [...messages, ...ended] : messages;
    if (!ended && !this.ac.signal.aborted) throw new Error('the turn ended without an answer');
  }

  // ── Claude Code, Codex and Grok Build as agents (stage 2, swarm-v3.md D) ─────────
  // One turn: the Swarm's rules on top of the harness's own prompt (index.js runTurn appends them with the scratch
  // folder, the prohibitions and the reply rules), the board as the MCP server "crunch" (swarm/mcp.js, with the
  // agent's own token), its working folder and scratch folder, its ports in the environment, its inbox (Claude Code:
  // a user line on stdin; Codex: turn/steer; Grok: none, its notes come after its next swarm_* result). The
  // harness's own session goes on from turn to turn (resume; Grok: session/load).
  // Claude Code may still run background work after its answer (Bash run_in_background: a server): the process
  // stays, the agent counts as idle (or the Swarm would never end), and a wake goes in on that process's stdin
  // (agent.live). When it goes on by itself (a background task reported back), the agent is at work again ('bg').
  async harnessTurn(agent, block, why) {
    const root = this.place.rootOf(agent.id);
    const start = firstPrompt(this.lang, { goal: this.goal, agent: agent.id, n: this.agents.size, root, first: !this.resume && agent.turnN === 1 && this.leader === agent.id, resumed: !!this.resume, ports: agent.ports, sp: this.spNote || null, linked: this.linkNote || null });
    const prompt = agent.harnessSession ? wakePrompt(this.lang, block) : block ? `${start}\n\n${block}` : start;
    if (agent.live) {
      const live = agent.live;
      const ended = live.next();
      if (why !== 'bg') {
        agent.wake = agent.wakeItem(prompt);
        agent.poke();
      }
      const how = await ended;
      // the process ended before it took the wake: a new one starts with it below
      if (how !== 'exit' || !agent.wake) return this.liveEnded(live);
      agent.wake = null;
    }
    const live = {
      waiter: null,
      error: null,
      next() {
        this.error = null;
        return new Promise((r) => (this.waiter = r));
      },
      signal(how) {
        const w = this.waiter;
        this.waiter = null;
        if (w) w(how);
      },
    };
    const first = live.next();
    const token = this.host.tokens.issue(this, agent);
    const running = this.host.runner({
      messages: [{ role: 'user', content: prompt }],
      emit: (ev) => {
        if (ev.type === 'bg.work' && ev.n > 0) live.signal('bg');
        else if (ev.type === 'error') live.error = String(ev.message || 'error');
        else if (ev.type === 'limit') this.onLimit(agent, ev);
        // Claude Code goes on by itself after its answer (a background task reported back): at work again
        if (agent.live === live && agent.state !== 'working' && !this.ending && !this.ac.signal.aborted && ['step.start', 'thinking.start', 'text.delta', 'tool.call'].includes(ev.type)) this.launch(agent, 'bg');
        if (ev.type === 'turn.end') {
          agent.record({ type: 'turn.end' });
          return;
        }
        this.agentEvent(agent, ev);
      },
      signal: this.ac.signal,
      approve: agent.approve(),
      workspace: root,
      model: agent.model,
      effort: null,
      replyLang: resolveReplyLang(this.lang, this.lang),
      harnessSession: agent.harnessSession,
      onHarnessSession: (id) => (agent.harnessSession = id),
      permission: this.mode(),
      maxSteps: null,
      system: harnessRules(this.lang, { kind: agent.kind, lease: this.lease }),
      worker: null,
      equipKit: swarmKit({ url: this.host.mcpUrl, token, env: agent.env }),
      scratch: this.scratchFor(agent.id),
      inbox: agent.inbox,
      env: agent.env,
      sessionId: this.sessionId || null,
      swarmAgent: { runId: this.id, agentId: agent.id },
      parentTaskId: this.id || null,
      participants: [...this.agents.values()].filter((a) => a && a.model).map((a) => ({ role: 'swarm_worker', model: a.model })),
    });
    const done = Promise.resolve(running).then(
      () => live.signal('exit'),
      (err) => {
        if (!this.ac.signal.aborted) live.error = live.error || String((err && err.message) || err);
        live.signal('exit');
      },
    );
    const how = await first;
    if (how === 'bg') {
      // the answer came, the background work runs on: the process stays until it ends or the Swarm does
      agent.live = live;
      this.procs.add(done);
      done.finally(() => {
        this.procs.delete(done);
        if (agent.live === live) agent.live = null;
        this.schedule();
      });
    }
    return this.liveEnded(live);
  }

  // a harness turn has ended: an error it reported fails it (two in a row: the agent is out)
  liveEnded(live) {
    if (live.error && !this.ac.signal.aborted) throw new Error(live.error);
  }

  // a write of a Claude Code / Codex agent with its own tools (Write, Edit, apply_patch), before it is allowed
  // (SwarmAgent.approve, D-2): in its working folder only where one of its tasks holds the path (covers); its
  // scratch folder freely; another agent's folder, the shared branch's folder, the user's folder and .git never.
  // Somewhere else, the session's approval decides as usual. The check and the write are not one step (the harness
  // writes after the answer): what reaches the shared branch is still only what a task held when it finished (B-4).
  // → null, or { why: 'covers' | 'fence', text }
  async writeRefusal(agent, details) {
    const op = details && details.op;
    if (!op || op.kind !== 'write' || !Array.isArray(op.paths) || !this.place) return null;
    const r = this.place.roots.get(agent.id);
    const sc = this.scratch.get(agent.id);
    const others = [...this.place.roots].filter(([id]) => id !== agent.id).map(([, x]) => x.wt);
    if (this.place.int) others.push(this.place.int.path);
    if (this.iso.repo) others.push(this.iso.repo);
    if (this.iso.gitDir) others.push(this.iso.gitDir);
    others.push(...(this.place.forbidden || []));
    for (const p of op.paths) {
      const abs = path.resolve(String(p));
      if (sc && inside(sc, abs)) continue;
      const rel = this.relOf(agent, abs);
      if (!rel) {
        if ((r && inside(r.wt, abs)) || others.some((d) => inside(d, abs))) {
          this.emit({ type: 'swarm.fence', agent: agent.id, command: short(`write ${abs}`, 160), why: 'fence' });
          return { why: 'fence', text: `you write only inside your own working folder (${r ? r.root : 'yours'}) and your scratch folder; ${abs} is not in them` };
        }
        continue;
      }
      if (GIT_PART.test(rel)) return { why: 'fence', text: "a path in .git is git's own: the app runs git" };
      if (!(await this.withCoveredPath(agent, rel))) return { why: 'covers', text: `none of your tasks holds ${rel}; call swarm_acquire first (the task's number and this path), then write it again` };
    }
    this.touch(agent);
    return null;
  }

  // after a harness's command (Bash, PowerShell, Codex's shell): its line on the board, and the files it changed
  // outside the agent's tasks (told after its next swarm_* result: the harness made the result, not us)
  async harnessAfterTool(agent, ev) {
    const call = agent.calls.get(ev.id);
    agent.calls.delete(ev.id);
    if (!call || !COMMAND_TOOLS.has(call.name)) return;
    if (!ev.ok && /denied|declined/i.test(String(ev.summary || ''))) return;
    let command = '';
    try {
      command = String(JSON.parse(call.args || '{}').command || '');
    } catch {
      command = '';
    }
    this.emit({ type: 'swarm.cmd', agent: agent.id, command: short(command, 160), ok: !!ev.ok, summary: short(ev.summary || '', 60) });
    const more = await this.checkStrays(agent).catch(() => '');
    if (more) agent.addNote('info', more.replace(/^\s*\[Swarm\]\s*/, '').trim());
  }

  // an event of an agent's turn: its AGENT LOG; anything keeps its leases
  agentEvent(agent, ev) {
    if (agent.harness) {
      // (a command that printed its environment: the token never reaches the AGENT LOG)
      ev = scrubToken(agent, ev);
      if (ev.type === 'tool.call') agent.calls.set(ev.id, { name: ev.name, args: ev.args });
      else if (ev.type === 'tool.result') this.harnessAfterTool(agent, ev).catch(() => {});
    }
    agent.record(ev);
    agent.lastEventAt = Date.now();
    // (reading the board and saying "done" are not work: a reminded turn with only those counts as stalled)
    if (ev.type === 'tool.call' && !/^(?:mcp__crunch__|crunch__)?swarm_(?:board|done)$/.test(String(ev.name || ''))) {
      agent.ops++;
      if (ev.id != null) agent.workCallIds.add(ev.id);
    } else if (ev.type === 'tool.result' && ev.id != null && agent.workCallIds.delete(ev.id) && ev.ok) {
      agent.okOps++;
    }
    this.touch(agent);
  }

  // a turn ended: the task it was woken for, the work it left holding, its state; then who works next
  async afterTurn(agent, failed) {
    if (agent.offer != null) {
      const h = this.held.get(agent.offer);
      if (!h || h.agent !== agent.id) {
        if (!this.offered.has(agent.offer)) this.offered.set(agent.offer, new Set());
        this.offered.get(agent.offer).add(agent.id);
      }
      agent.offer = null;
    }
    // its usage window is used up (a harness said so during the turn): it rests, and the tasks it held go back to
    // the board for the others (D-4)
    if (agent.heldUntil > Date.now() && !this.ac.signal.aborted && this.gate && !this.gate.broken) {
      agent.state = 'held';
      this.windowWatcher?.cancel(agent.id, 'held');
      await this.releaseAgentMouse(agent.id);
      this.sayHeld(agent);
      await this.releaseAll(agent, 'held').catch(() => {});
      if (this.leader === agent.id) this.letOthersGo();
      this.activity();
      this.saveAgent(agent);
      this.schedule();
      return;
    }
    let state = agent.failures >= 2 ? 'error' : 'idle';
    let holdOthers = false;
    const armedWatch = !failed && state === 'idle' && !!this.windowWatcher?.hasArmedWatch(agent.id);
    if (!this.ac.signal.aborted && this.gate && !this.gate.broken && state === 'idle' && !armedWatch) {
      // it holds a task that could run: reminded once (per task and epoch); a reminded turn that did nothing: stalled
      const tasks = await this.boardTasks().catch(() => []);
      const byId = new Map(tasks.map((t) => [t.id, t]));
      const runnable = tasks.filter((t) => t.owner === agent.id && (t.status === 'running' || (t.status === 'claimed' && depsMet(t, byId))));
      const hasWork = runnable.length > 0 || (!tasks.length && agent.id === this.leader);
      const hitStepLimit = !failed && !agent.harness && agent.lastStepLimit;
      if (hitStepLimit && hasWork) {
        if (!this.ending && !this.stopped && !this.limitReason) {
          const workKey = runnable.map((t) => `${t.id}:${t.epoch}`).sort().join(',');
          if (workKey !== agent.stepLimitKey) {
            agent.stepLimitKey = workKey;
            agent.stepLimitStreak = 0;
          }
          const madeProgress = agent.okOps > 0 || this.kernelOps !== agent.turnKernelOps;
          if (madeProgress && agent.stepLimitStreak < STEP_LIMIT_STREAK_MAX) {
            agent.stepLimitStreak++;
            const remaining = STEP_LIMIT_STREAK_MAX - agent.stepLimitStreak;
            const list = runnable.map((t) => {
              const meta = this.tasks.get(t.id) || {};
              return `task ${t.id}${meta.title ? ` "${meta.title}"` : ''} (${t.status})`;
            });
            const holding = list.length ? ` You still hold ${list.join(', ')}.` : '';
            const wrapUp = remaining === 0
              ? ' WARNING: This is your FINAL auto-continue turn for this task (hitting the step limit again will mark you stalled). Stop exploring or reading more files, write your deliverables right now, and call swarm_finish.'
              : remaining <= 2
                ? ` Only ${remaining} auto-continue turn${remaining === 1 ? '' : 's'} remain${remaining === 1 ? 's' : ''} after this one for this task. Start wrapping up exploration, write your deliverables, and call swarm_finish.`
                : '';
            agent.addNote(
              'continue',
              `Your previous turn hit the per-turn step limit (${this.cfg.stepsPerTurn} steps) and is continuing automatically.${holding} Resume from where you left off without redoing finished work.${wrapUp} Finish your task (swarm_finish) or call swarm_done when nothing is left for you.`,
              runnable.length === 1 ? { task: runnable[0].id } : {},
            );
            if (!tasks.length && agent.id === this.leader) holdOthers = true;
          } else if (runnable.length) {
            state = 'stalled';
          }
        }
      } else {
        agent.stepLimitStreak = 0;
        agent.stepLimitKey = '';
        if (!this.ending && !this.stopped && !this.limitReason) {
          const fresh = runnable.filter((t) => !agent.reminded.has(`${t.id}:${t.epoch}`));
          for (const t of fresh) {
            agent.reminded.add(`${t.id}:${t.epoch}`);
            const meta = this.tasks.get(t.id) || {};
            agent.addNote('remind', `You ended your turn holding task ${t.id}${meta.title ? ` "${meta.title}"` : ''} (${t.status}). Do it and finish it (swarm_finish); if it needs another task's result first, wait for it with swarm_await (you are woken when it is there); or give it back (swarm_release).`, { task: t.id });
          }
          if (runnable.length && !fresh.length && !agent.ops && !failed) state = 'stalled';
        }
      }
    }
    if (failed && state === 'idle' && agent.failures === 1) this.emit({ type: 'swarm.agent', agent: agent.id, state: 'error', why: failed, again: true });
    agent.state = state;
    if (state === 'error') {
      this.windowWatcher?.cancel(agent.id, 'error');
      await this.releaseAgentMouse(agent.id);
    } else if (armedWatch) {
      this.windowWatcher?.onAgentIdle(agent.id);
    } else if (failed) {
      this.windowWatcher?.cancel(agent.id, 'turn_failed');
    }
    if (this.leader === agent.id && !holdOthers) this.letOthersGo();
    this.emit({ type: 'swarm.agent', agent: agent.id, state, turn: agent.turnN, ...(state === 'error' ? { why: agent.lastError } : {}) });
    this.activity();
    this.saveAgent(agent);
    this.schedule();
  }

  // ── the end ───────────────────────────────────────────────────────────
  // the MERGE TITAN before the merge into the folder, in the session's permission mode. A SAVE POINT: `changed` is
  // its write-back plan, and the card lists what is written, what is not (changed while the Swarm ran), what goes
  async askMerge(changed) {
    const { branch } = this.iso;
    const done = [...this.tasks.entries()].filter(([, m]) => m.doneBy && m.final && !m.failed && !m.cancelled);
    const L = (key, vars) => msg(this.uiLang, key, vars);
    // what the goal check and the check command found comes first: the card is where the user decides
    const head = this.resultLines(L);
    const ck = this.lastCheck();
    // the check ran and still fails (after the fix tasks, if any): the user decides, whatever the mode (FULL too). The
    // card shows the command and the end of its output
    const failing = !!(ck && ck.ok === false && ck.code != null && !ck.aborted);
    const bad = failing || ck?.ok === false || (this.verification?.results || []).some((r) => r.verdict === 'unmet');
    const out = failing ? String(this.checks[this.checks.length - 1].output || '').trimEnd() : '';
    const failText = failing ? [L('swarm.titan.checkAsk'), ...head, '', L('swarm.titan.checkOut', { cmd: short(ck.command, 80) }), out ? (out.length > 1200 ? `…${out.slice(-1200)}` : out) : L('swarm.titan.noOutput')] : head;
    const lines = [...failText, ...(failText.length ? [''] : []), ...done.map(([id, m]) => `t${id} ${short(m.title, 80)} · ${m.doneBy}`)];
    let details;
    if (this.place.titanDetails) {
      const d = this.place.titanDetails(changed, L);
      details = { target: d.target, preview: [...lines, '', ...d.lines].join('\n').slice(0, 4000), risk: bad ? 'high' : d.risk, note: `SWARM ${this.id} · ${d.note}` };
    } else {
      const p = await this.place.preview();
      details = { target: `SWARM → ${branch}`, preview: [...lines, '', p.stat].join('\n').slice(0, 4000), risk: bad || p.dels > 0 || changed.length > 25 ? 'high' : 'medium', note: `SWARM ${this.id} · ${L('swarm.titan.files', { n: changed.length })}` };
    }
    if (failing) details.alwaysAsk = true;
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
        scope: this.sessionId,
        mode: this.mode(),
        signal: wait.signal,
        emit: (ev) => this.emit(ev),
        details,
      });
    } finally {
      clearTimeout(timer);
      this.stopAc.signal.removeEventListener('abort', onStop);
    }
  }

  async end(status) {
    // a restart suspended it (suspend): no merge, no write-back, no drop, no record (also when it comes part-way)
    if (this.suspended) return this.endSuspended();
    this.ending = true;
    // STOP or the time limit: the agents' turns end first (aborted), so nothing writes during the merge. A Claude
    // Code process that still runs for its background work ends the same way (its background work with it)
    if (this.turns.size || this.procs.size) {
      this.ac.abort();
      await Promise.race([Promise.allSettled([...this.turns, ...this.procs]), sleep(STOP_WAIT)]);
    }
    // the MCP tokens stop working (a late call of a harness gets 401)
    this.host.tokens.revoke(this);
    // release only this Swarm run's Crunch Mouse window locks and stop its window watches
    await this.cleanupMouse();
    // background commands (servers) stop before the merge: nothing writes while the result goes into the folder
    await this.bg.stopAll(this.stopped ? 'stop' : 'end').catch(() => {});
    await this.chain;
    if (this.suspended) return this.endSuspended();
    // Mark finalizing and detach the resume journal hook BEFORE sending cleanup cancel moves,
    // so even if saveRecord('finishing') fails, cleanup cancellations never enter kernel.jsonl.
    this.finalizing = true;
    this.saveRecord('finishing');
    if (this.gate) this.gate.onRecord = null;
    let tasks = [];
    const preCancelled = new Set();
    try {
      tasks = await this.boardTasks();
      for (const t of tasks) {
        if (t.status === 'cancelled' || (t.status !== 'done' && this.tasks.get(t.id)?.cancelled)) preCancelled.add(t.id);
      }
      for (const t of tasks) {
        if (t.status === 'done' || t.status === 'cancelled') continue;
        const agent = t.owner || this.tasks.get(t.id)?.doneBy || MERGER;
        await this.gate.withTask(t.id, () => this.gate.move(['cancel', agent, t.id], agent));
        if (t.owner) this.emit({ type: 'swarm.lock', agent: t.owner, task: t.id, key: '', on: false });
        this.held.delete(t.id);
        t.status = 'cancelled';
      }
    } catch (err) {
      const kernelDown = err?.code === 'kernelDown';
      if (!kernelDown && this.gate) this.errors.push({ agent: '-', message: short((err && err.message) || err, 300) });
      if (status === 'done') status = kernelDown ? 'kernel-down' : 'failed';
      if (!tasks.length) {
        for (const [id, m] of this.tasks) {
          if (m.cancelled) preCancelled.add(id);
          tasks.push({ id, status: m.cancelled ? 'cancelled' : m.failed ? 'failed' : m.final ? 'done' : 'todo' });
        }
      }
    }
    if (status === 'done' && (!tasks.some((t) => t.status === 'done') || tasks.some((t) => t.status !== 'done' && !preCancelled.has(t.id)) || this.mergeFails.length)) status = 'left';
    if (status === 'done' && !this.stopped && !this.limitReason) {
      this.verification = await this.verifyGoal();
      if (this.verification.status !== 'unchecked') status = this.verification.status;
    }
    if (this.suspended) return this.endSuspended();
    // the check's last run goes with the result (the report, the LOG, GameMaster): a failing one is said at the top
    const lastCheck = this.lastCheck();
    if (lastCheck) this.verification = { ...(this.verification || { status: 'unchecked', reason: 'not-run', results: [] }), check: lastCheck };
    if (this.stopped) status = 'stopped';
    else if (this.kernelLost) status = 'kernel-down';
    else if (this.limitReason && ['done', 'met', 'partial', 'left', 'empty'].includes(status)) status = 'limit';
    this.over = true;
    this.saveRecord('finishing');
    this.cleanupListeners();
    if (this.merger) {
      try {
        await this.gate.move(['finish', MERGER, this.merger.m, this.merger.epoch, 'ok'], MERGER);
      } catch (err) {
        if (err?.code === 'kernelDown' && status !== 'stopped') status = 'kernel-down';
      }
    }
    let merge = { status: 'none' };
    try {
      if (this.place) {
        const keepAgents = this.mergeFails.map((f) => f.agent);
        if (['done', 'met', 'partial', 'left', 'limit'].includes(status)) merge = await this.place.finish({ merge: true, ask: (changed) => this.askMerge(changed), message: this.commitMessage(), keepAgents });
        // (a restart that came while the end was being written: nothing is dropped; the new server's start takes it)
        else if (!this.suspended) merge = await this.place.drop();
      }
    } catch (err) {
      merge = { status: 'failed', note: short((err && err.message) || err, 200) };
      // a SAVE POINT stays as it is (kept): its record says so
      if (this.place && this.place.close) {
        try {
          merge = { ...this.place.close({ status: 'kept' }), status: 'failed', note: merge.note };
        } catch {
          /* the record stays as it was */
        }
      }
    }
    // a SAVE POINT whose snapshot was never made (the start failed): nothing to keep
    if (this.sp && !this.place) this.dropSavePoint();
    const savedEnd = this.saveRecord(status);
    const log = this.gate ? this.gate.log : [];
    if (savedEnd) saveSwarmLog(this.id, this.gate?.info.version, log);
    for (const a of this.agents.values()) {
      if (a.state === 'working') a.state = 'idle';
      this.saveAgent(a);
    }
    // GUILD → KERNEL counts what the kernel checked and refused for real agents (the demo is scripted: not counted)
    const rejects = this.gate ? this.gate.rejects : [];
    const byError = {};
    for (const r of rejects) byError[r.error] = (byError[r.error] || 0) + 1;
    if (this.gate) recordKernelRun({ mode: 'enforced', checked: log.filter((e) => e.res).length, byError }, 'swarm');
    const counts = { moves: log.filter((e) => e.res && !/^(?:covers\t|held\t|dump$)/.test(e.line)).length, covers: log.filter((e) => e.line.startsWith('covers\t')).length, refused: rejects.length };
    const reported = new Map(tasks.map((t) => [t.id, preCancelled.has(t.id) ? 'cancelled' : this.tasks.get(t.id)?.failed ? 'failed' : t.status]));
    const done = tasks.filter((t) => t.status === 'done').length;
    const failed = [...reported.values()].filter((s) => s === 'failed').length;
    const cancelled = tasks.filter((t) => preCancelled.has(t.id)).length;
    const tally = { done, failed, left: tasks.length - done - failed - cancelled, ...(cancelled ? { cancelled } : {}) };
    const result = { limits: this.limits, turns: this.turnCount, limitReason: status === 'limit' ? this.limitReason : null, verification: this.verification };
    this.summary = { status, merge, ...result, mockNotes: this.mockNotes || null, mergeFails: this.mergeFails, errors: this.errors.slice(0, 10), ...counts, refusals: rejects.map((r) => r.error), tasks: tasks.map((t) => t.status), log };
    if (this.gate) this.gate.close();
    this.emit({ type: 'swarm.end', id: this.id, status, merge, counts, tasks: tally, ...result });
    // the SAVE POINT's line in the LOG (what went back, "Undo the write-back"): the same for a RAID
    if (merge.savepoint) this.emit(savepointEnd(merge, 'swarm'));
    this.activity();
    if (status === 'stopped') {
      // the session's turn is aborted: it ends as aborted, with no answer
      this.turn.swarm = this.turnRecord(status, merge, tally);
      return;
    }
    if (status === 'failed' || status === 'kernel-down') this.emit({ type: 'error', message: msg(this.uiLang, 'swarm.report.crashed', { message: (this.errors[this.errors.length - 1] || {}).message || status }) });
    this.finishTurn(this.report(status, merge, reported), status, { merge, tally });
  }

  // the end of a suspended Swarm (suspend): its turns end (their processes with them) and its background commands
  // stop; its kernel closes. Nothing else: the shared branch, the SAVE POINT, kernel.jsonl and run.json stay as the
  // new server will find them
  async endSuspended() {
    this.ending = true;
    this.over = true;
    this.windowWatcher?.stopAll();
    this.ac.abort();
    if (this.turns.size || this.procs.size) await Promise.race([Promise.allSettled([...this.turns, ...this.procs]), sleep(STOP_WAIT)]);
    await this.cleanupMouse();
    await this.bg.stopAll('restart').catch(() => {});
    for (const a of this.agents.values()) if (a.state === 'working') a.state = 'idle';
    if (this.gate) this.gate.close();
    this.turn.swarm = this.turnRecord('interrupted', { status: 'none' }, null);
  }

  // the merge commit: the leader's title, or the goal's first line that says something (check.js goalTitle)
  commitMessage() {
    const subject = this.title || this.goalTitle || short(this.goal, 60);
    const doneLines = [...this.tasks.values()].filter((m) => m.final && !m.failed && !m.cancelled).map((m) => `- ${short(m.title, 100)}`);
    const body = doneLines.length ? `\n\n${doneLines.join('\n')}` : '';
    return `Crunch Code Swarm: ${subject} (${this.id})${body}`;
  }

  lastCheck() {
    return lastCheckOf(this);
  }

  async verifyGoal() {
    if (!this.criteria.length) return { status: 'unchecked', reason: 'no-checklist', results: [] };
    const model = this.agents.get(this.leader)?.model;
    const workspace = this.scratchFor('verify');
    if (!workspace) return { status: 'unchecked', reason: 'unavailable', results: [] };
    const ac = new AbortController();
    this.verifierAc = ac;
    const onStop = () => ac.abort();
    this.stopAc.signal.addEventListener('abort', onStop, { once: true });
    const timer = setTimeout(onStop, 90000);
    timer.unref();
    try {
      if (this.stopped || this.limitReason) ac.abort();
      const evidence = await this.place.verificationDiff().catch(() => ({}));
      if (ac.signal.aborted) return { status: 'unchecked', reason: 'unavailable', results: [] };
      // Outside any agent worktree, with evidence sent explicitly and all approvals denied.
      const check = this.checks.length && this.checks[this.checks.length - 1].head === this.sharedHead ? this.checks[this.checks.length - 1] : null;
      return await verifySwarmGoal({ model, harnesses: this.host.harnesses, criteria: this.criteria, goal: this.goal,
        evidence, place: this.spMode ? 'savepoint' : 'git', check, workspace, signal: ac.signal,
        lang: this.lang, replyLang: resolveReplyLang(this.lang, this.lang),
        onStart: () => {
          this.turnCount++;
          if (this.limits.turns > 0 && this.turnCount >= this.limits.turns) this.reachLimit('turns');
          this.emit({ type: 'swarm.verifying', turns: this.turnCount });
        },
        tasks: [...this.tasks.values()].filter((m) => !m.cancelled).map(({ title, summary }) => ({ title, summary })) });
    } finally {
      clearTimeout(timer);
      this.stopAc.signal.removeEventListener('abort', onStop);
      this.verifierAc = null;
    }
  }

  turnRecord(status, merge, tally) {
    return { id: this.id, goal: short(this.goal, 300), status, merge, tasks: tally || null, limits: this.limits, turns: this.turnCount, limitReason: status === 'limit' ? this.limitReason : null, verification: this.verification, agents: [...this.agents.values()].map((a) => ({ id: a.id, model: a.view().model, turns: a.turnN, state: a.state })) };
  }

  // the check's result and the goal check's counts (check.js resultLines)
  resultLines(L) {
    return resultLines(this, L);
  }

  // statusOf: kernel task id → its status at the end
  report(status, merge, statusOf = new Map()) {
    const L = (key, vars) => msg(this.lang, key, vars);
    const lines = [L('swarm.report.head', { id: this.id, n: this.agents.size, status: L(`swarm.report.status.${status}`) })];
    // which AI each letter is (the board and the LOG name them A, B, C…)
    lines.push([...this.agents.values()].map((a) => `${a.id}: ${a.view().model.label}`).join(' · '));
    if (status === 'limit' && this.limitReason) lines.push(L(`swarm.report.limit.${this.limitReason}`));
    lines.push(...this.resultLines(L));
    if (this.verification?.status === 'unchecked' && this.verification.reason !== 'not-run') lines.push(L(`swarm.report.unchecked.${this.verification.reason}`));
    else if (this.verification?.results.length) {
      lines.push('', L('swarm.report.verification'));
      for (const row of this.verification.results) lines.push(`- ${L(`swarm.report.verdict.${row.verdict}`)} · ${row.criterion} — ${row.evidence}`);
    }
    const rows = [...this.tasks.entries()];
    if (rows.length) lines.push('');
    for (const [id, m] of rows) {
      const t = statusOf.get(id) || '';
      if (t === 'cancelled' && m.cancelled) {
        const why = m.cancelled.reason ? `: ${short(m.cancelled.reason, 120)}` : '';
        lines.push(`- · t${id} ${m.title} (cancelled${why})`);
      } else {
        lines.push(`- ${t === 'done' ? '✓' : t === 'failed' ? '✗' : '·'} t${id} ${m.title}${m.doneBy ? ` · ${m.doneBy}` : ''}${m.summary ? ` — ${m.summary}` : t && t !== 'done' ? ` (${t})` : ''}`);
      }
    }
    // what the agents wrote to the user (swarm_say to "you"): the newest five
    const toYou = this.msgs.filter((m) => m.to === 'you' && m.from !== 'you').slice(-5);
    if (toYou.length) {
      lines.push('', L('swarm.report.toYou'));
      for (const m of toYou) lines.push(`- #${m.n} ${m.from}: ${short(m.text, 300)}`);
    }
    const b = merge.branch || '';
    // a SAVE POINT: written back into the folder, or kept in the SAVE POINT (nothing written)
    if (merge.savepoint) {
      const skipped = (merge.skipped || []).length;
      const sl = {
        written: L('swarm.report.spWritten', { n: merge.n || 0, days: this.cfg.savepointDays }) + (skipped ? ` ${L('swarm.report.spSkipped', { n: skipped, list: merge.skipped.slice(0, 8).join(', ') })}` : ''),
        none: L('swarm.report.none'),
        denied: L('swarm.report.spDenied'),
        kept: skipped ? L('swarm.report.spAllChanged', { n: skipped, list: merge.skipped.slice(0, 8).join(', ') }) : L('swarm.report.spKept'),
      }[merge.status] || L('swarm.report.spFailed', { note: merge.note || merge.status });
      lines.push('', sl);
      return lines.join('\n');
    }
    const ml = { merged: L('swarm.report.merged', { branch: this.iso ? this.iso.branch : '', commit: String(merge.commit || '').slice(0, 7), n: (merge.files || []).length }), none: L('swarm.report.none'), denied: L('swarm.report.denied', { branch: b }), 'blocked-dirty': L('swarm.report.dirty', { list: (merge.files || []).join(', '), branch: b }), kept: L('swarm.report.kept', { branch: b }) }[merge.status] || L('swarm.report.mergeFailed', { note: merge.note || (merge.conflicts || []).join(', ') || merge.status, branch: b });
    lines.push('', ml);
    return lines.join('\n');
  }

  // the turn's answer and its end (the session's own agent keeps the report; a harness session hears it once)
  finishTurn(text, status, { merge, tally = null }) {
    if (this.model && this.model.provider === 'harness') {
      this.s.raidNote = { at: Date.now(), runId: this.id, text: [`While you were away from this conversation, a Swarm of other agents worked on the user's request: "${short(this.goal, 300)}" (Swarm ${this.id}: ${status}).`, 'Its result, as the user saw it:', String(text || '').slice(0, 3000)].join('\n') };
    }
    this.turn.swarm = this.turnRecord(status, merge, tally);
    this.emit({ type: 'text.delta', text });
    this.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: text }] });
  }

  // GET /api/sessions/:id/swarm: what the page needs to draw a Swarm it joins
  snapshot() {
    return { id: this.id, goal: this.goal, agents: [...this.agents.values()].map((a) => a.view()), msgs: this.msgs.slice(-50), over: this.over };
  }
}
