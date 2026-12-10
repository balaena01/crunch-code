// One agent of a Swarm (server/swarm/run.js): its state, the notes Crunch Code hands it, the inbox its runner reads
// while a turn runs, its own transcript (the AGENT LOG), and the approvals it asks for.
//
// Notes. Three kinds are delivered by interrupting a running turn (the same way as TELL NOW, run.inbox):
//   msg    a message to this agent (from another agent or the user)
//   ready  a task this agent holds waited for something, and it is there now
//   lost   the kernel took a task of this agent back (its lease ran out and another agent claimed it)
// Three more are never interrupts: continue (our loop hit the per-turn step limit while holding work), remind (it
// ended a turn holding a task that can run) and info (a word about its own action). Every note is delivered once, by
// the first of: the runner takes it from the inbox (our loop at the start of its next step), it is added after the
// result of the agent's next swarm_* operation, or a new turn starts with it.
// One more interrupt, for Codex only: why (why Crunch Code declined its change or command; a Codex decline carries no
// words, so they go in with turn/steer).
//
// Kinds of agent (kind): loop (our own loop), mock, claude (Claude Code), codex (Codex), grok (Grok Build, ACP).
// The harnesses reach the board over MCP (swarm/mcp.js) and write with their own tools: a write is checked against
// the kernel before it is allowed (covers), and a command meets the Swarm's fence, in the approval below (stage 2,
// swarm-v3.md D-2). Grok takes nothing while its turn runs (no steer over ACP): its notes wait for its next swarm_*
// result or its next turn.
import { requestApproval, checkProhibited } from '../approvals.js';
import { writeSSE } from '../sessions.js';
import { noteBlock } from './prompts.js';
import { isSwarmTool } from './mcp.js';

const INTERRUPT = new Set(['msg', 'ready', 'lost', 'why']);
const LOG_MAX = 20000; // events kept per agent (a very long Swarm drops its oldest ones)

export class SwarmAgent {
  constructor(swarm, { id, model, index }) {
    this.swarm = swarm;
    this.id = id;
    this.index = index;
    this.model = model;
    this.kind = model.provider === 'mock' ? 'mock' : model.provider === 'harness' ? { codex: 'codex', grok: 'grok' }[model.harness] || 'claude' : 'loop';
    this.label = `🐝 ${id} · ${modelName(model)}`;
    this.worker = { swarm: swarm.id, agent: id, label: this.label };
    // new (not started yet) · working · idle · stalled (ended turns doing nothing) · error (two failed turns)
    this.state = 'new';
    this.turnN = 0;
    this.messages = null; // our loop: the conversation so far (each wake goes on from it)
    this.notes = [];
    this.noteSeq = 0;
    this.log = { events: [], listeners: new Set(), dropped: 0 };
    this.subs = new Set(); // inbox.onPush (a runner that writes a note at once)
    this.ops = 0; // tool calls of the turn that is running, swarm_board left out
    this.okOps = 0; // non-board tool calls that succeeded in the running turn
    this.workCallIds = new Set(); // non-board tool call ids in flight
    this.lastStepLimit = false; // the turn that just ended hit config.maxSteps
    this.stepLimitStreak = 0; // consecutive step-limit continuations on the same runnable task set
    this.stepLimitKey = ''; // task:epoch key for stepLimitStreak
    this.turnKernelOps = 0; // swarm.kernelOps when the running turn started
    this.lastWokeAt = 0;
    this.lastEventAt = 0;
    this.pendingApprovals = 0;
    this.failures = 0; // turns in a row that failed
    this.offer = null; // the free task this turn was woken for
    this.reminded = new Set(); // "task:epoch" it was reminded of
    this.msgWakes = 0; // turns in a row woken by messages from other agents alone
    this.msgWakeOps = -1; // the Swarm's count of accepted kernel operations when that run of wakes began
    this.lastError = '';
    this.ports = null; // { from, to }: its own range (PORT, CRUNCH_SWARM_PORTS)
    this.strays = new Set(); // paths (relative to the repository) it changed outside its tasks and was told about
    this.lostPaths = new Set(); // paths of tasks the kernel took back from it (put back if it holds them again)
    // Claude Code / Codex: the harness's own session (each turn resumes it); a Claude Code process that still runs
    // after its answer because of its background work (live: run.js harnessTurn), and the prompt that wakes it there
    this.harnessSession = null;
    this.live = null;
    this.wake = null;
    // a used-up usage window (D-4): not started or woken before this time (Infinity: not again in this Swarm)
    this.heldUntil = 0;
    this.calls = new Map(); // tool call id → its name (a harness's command results are checked after them)
    const self = this;
    const item = (text, extra = {}) => ({ id: `sw${self.id}${++self.noteSeq}`, content: text, text, display: { text, info: { power: 0, mult: 1, lines: 0 }, attachments: [] }, uiLang: 'en', createdAt: Date.now(), ...extra });
    // the inbox a runner reads (sessions.js makeInbox's shape): its items are the interrupt notes, and the prompt
    // that wakes a Claude Code process that still runs
    this.inbox = {
      // an item the runner could not deliver (Codex refused a steer): its notes count as not delivered again
      push(it) {
        if (it && it.wake) self.wake = it;
        else if (it && Array.isArray(it.noteIds)) for (const n of self.notes) if (it.noteIds.includes(n.id)) n.delivered = false;
      },
      take() {
        const out = [];
        if (self.wake) {
          out.push(self.wake);
          self.wake = null;
        }
        const got = self.takeNotes('interrupt', (n) => INTERRUPT.has(n.kind));
        if (got.length) out.push(item(noteBlock(self.id, got), { noteIds: got.map((n) => n.id) }));
        return out;
      },
      get size() {
        return self.wake || self.notes.some((n) => !n.delivered && INTERRUPT.has(n.kind)) ? 1 : 0;
      },
      onPush(fn) {
        self.subs.add(fn);
        return () => self.subs.delete(fn);
      },
    };
    this.wakeItem = (text) => item(text, { wake: true });
  }

  // the runner that writes at once (Claude Code's stdin, Codex's turn/steer) is told there is something now
  poke() {
    for (const fn of this.subs) {
      try {
        fn();
      } catch {
        /* it stays in the inbox */
      }
    }
  }

  get harness() {
    return this.kind === 'claude' || this.kind === 'codex' || this.kind === 'grok';
  }

  // one event in the agent's own transcript (its live readers get it at once)
  record(ev) {
    const e = { t: Date.now(), ...ev, seq: this.log.events.length + this.log.dropped };
    this.log.events.push(e);
    if (this.log.events.length > LOG_MAX) {
      this.log.events.shift();
      this.log.dropped++;
    }
    for (const res of this.log.listeners) writeSSE(res, e);
    return e;
  }

  // ── notes ──
  addNote(kind, text, extra = {}) {
    const note = { id: ++this.noteSeq, kind, text, delivered: false, at: Date.now(), ...extra };
    this.notes.push(note);
    if (this.notes.length > 200) this.notes = this.notes.filter((n) => !n.delivered).slice(-200);
    // a runner that writes at once (Claude Code, stage 2) is told now; ours reads the inbox at its next step
    if (this.state === 'working' && INTERRUPT.has(kind)) {
      for (const fn of this.subs) {
        try {
          fn(note);
        } catch {
          /* the note stays undelivered: the next tool result carries it */
        }
      }
    }
    return note;
  }

  pending(filter = () => true) {
    return this.notes.filter((n) => !n.delivered && filter(n));
  }

  // mark these delivered (how: interrupt · result · wake · board), record them, tell the Swarm (swarm.read)
  takeNotes(how, filter = () => true) {
    const got = this.pending(filter);
    if (!got.length) return [];
    for (const n of got) n.delivered = how;
    this.record({ type: 'swarm.note', how, text: noteBlock(this.id, got) });
    this.swarm.delivered(this, got, how);
    return got;
  }

  // the notes not delivered yet, as the block added after a swarm_* result ('' when there is none)
  drain() {
    const got = this.takeNotes('result');
    return got.length ? `\n\n${noteBlock(this.id, got, { after: true })}` : '';
  }

  // ── approvals: the session's scope and permission mode, read when each request arrives; the BOSS says which
  // agent asks (worker). A command meets the Swarm's fence first (swarm/commands.js fenceOf: git that writes, another
  // folder named): refused whatever the mode, and the AI hears why. Then the session's approval as for any turn
  // (the mode, the BOSS, ALWAYS, the prohibitions) ──
  approve() {
    const sw = this.swarm;
    const args = (o) => ({
      ...o,
      id: `${sw.id}.${this.id}.${o.id}`,
      scope: sw.sessionId,
      mode: sw.mode(),
      signal: o.signal || sw.ac.signal,
      details: { ...(o.details || {}), worker: this.worker, note: [this.label, o.details && o.details.note].filter(Boolean).join(' · ') },
      emit: (ev) => {
        const e = { ...ev, worker: this.worker };
        this.record(e);
        if (e.type === 'approval.request' && !e.again) this.pendingApprovals++;
        else if (e.type === 'approval.resolved') this.pendingApprovals = Math.max(0, this.pendingApprovals - 1);
        sw.emit(e);
        if (e.type === 'approval.resolved' || e.type === 'approval.request') sw.touch(this);
      },
    });
    // the Swarm's own refusals, whatever the mode: a command that meets the fence; for Claude Code and Codex also a
    // write a task of this agent does not hold, or one into another agent's or the user's folder (run.js
    // writeRefusal). → 'deny' (the AI hears why), or null
    const refuse = async (o) => {
      let f = null;
      if (o.tool === 'run_command') f = sw.fenceCommand(this, o.details || {});
      else if (this.harness) f = await sw.writeRefusal(this, o.details || {});
      if (!f) return null;
      if (typeof o.onBlocked === 'function') o.onBlocked(f.text);
      // a Codex or Grok decline carries no words: they go into Codex's running turn (TELL NOW, turn/steer); Grok
      // takes nothing mid-turn, so it reads them after its next swarm_* result
      if (this.kind === 'codex' || this.kind === 'grok') this.addNote('why', `Crunch Code declined your ${o.tool === 'run_command' ? 'command' : 'change'} ${String((o.details && o.details.target) || '').slice(0, 160)}: ${f.text}`);
      const e = args(o);
      const ev = { type: 'approval.auto', id: `${sw.sessionId}:${e.id}`, tool: o.tool, reason: `swarm:${f.why}`, mode: e.mode, decision: 'deny', target: (o.details && o.details.target) || '' };
      // a write before swarm_acquire is the agent's own business (its AGENT LOG); a fence is the LOG's too
      if (f.why === 'covers') this.record({ ...ev, worker: this.worker });
      else e.emit(ev);
      return 'deny';
    };
    const approve = async (o) => {
      // the Swarm's own tools over MCP (Claude Code's can_use_tool, Codex's elicitation): no BOSS
      if (isSwarmTool(o.tool)) return 'allow';
      return (await refuse(o)) || requestApproval(args(o));
    };
    // Claude Code's PreToolUse hook: every tool call, also one its own settings allow without asking
    approve.check = async (o) => (await refuse(o)) || checkProhibited(args(o));
    return approve;
  }

  // the variables its commands get: its own ports, its name
  get env() {
    return this.ports ? { PORT: String(this.ports.from), CRUNCH_SWARM_PORTS: `${this.ports.from}-${this.ports.to}`, CRUNCH_SWARM_AGENT: this.id } : { CRUNCH_SWARM_AGENT: this.id };
  }

  view() {
    return { id: this.id, model: { ref: this.model.ref, label: modelName(this.model) }, kind: this.kind, state: this.state, turn: this.turnN, ...(this.ports ? { ports: this.ports } : {}), ...(this.heldUntil > Date.now() && Number.isFinite(this.heldUntil) ? { heldUntil: this.heldUntil } : {}) };
  }
}

// the name on the agent's tag: a harness's model with the harness ("Claude Code · Opus 5.5")
export function modelName(m) {
  const label = m.label || m.ref;
  return m.provider === 'harness' && m.providerLabel && !String(label).startsWith(m.providerLabel) ? `${m.providerLabel} · ${label}` : label;
}
