// The Swarm host: a Swarm runs as one session turn (sessions.js startTurn, run.kind 'swarm'), like a RAID with the
// orchestrator. It keeps the running Swarm of each session, the AGENT LOG streams, and the agents' scratch folders.
//   run(opts)                    one Swarm = one turn (the same opts as orchestrator.run)
//   swarmOf(sessionId)           the session's running Swarm, or null
//   post(s, body)                the user writes on the board (sessions.js steer while a Swarm runs)
//   streamAgent(...)             GET /api/sessions/:id/swarm/agents/:agent/stream — one agent's transcript (SSE)
//   agentLog(runId, agent)       GET /api/swarm/runs/:id/agents/:agent — the stored one
//   scratchOf(...)               an agent's scratch folder, for the AGENT LOG's file list
//   recover()                    after a restart: the worktrees of a Swarm that was cut off are removed
import path from 'node:path';
import { Swarm } from './run.js';
import { loadAgentLog, loadSwarmRecord, writeSwarmRecord } from './events.js';
import { recoverSwarms } from './files.js';
import { SwarmTokens } from './mcp.js';
import { listSavePoints, readMeta, publicMeta, restoreSavePoint, removeSavePoint, pruneSavePoints, recoverSavePoints, answerGate, isLive, SAVEPOINT_ID } from './savepoint.js';
import { swarmConfig } from './run.js';
import { sseHead, writeSSE, httpError } from '../sessions.js';
import { scratchDirOf } from '../tools.js';
import { inspectResume, interruptedSwarm } from './resume.js';
import { SWARM_AGENT_RE } from './names.js';

const AGENT = SWARM_AGENT_RE;
const RUN = /^s[0-9a-f]{6}$/;

export function keepAlive(res, intervalMs = 15000) {
  const timer = setInterval(() => {
    if (res.writableEnded || res.destroyed || !res.writable) {
      clearInterval(timer);
      return;
    }
    res.write(': keep-alive\n\n');
  }, intervalMs);
  const stop = () => clearInterval(timer);
  res.on('close', stop);
  res.on('finish', stop);
  return timer;
}

export class SwarmHost {
  // settings: the model registry; runner: server/index.js runTurn; config(): the orchestrator config (GUILD → SETTINGS)
  // mcpUrl: where Claude Code / Codex agents reach the board (POST /api/swarm/mcp, server/swarm/mcp.js)
  constructor({ settings, runner, config, harnesses = null, mcpUrl = '', mouse = null }) {
    this.settings = settings;
    this.runner = runner;
    this.harnesses = harnesses;
    this.config = typeof config === 'function' ? config : () => ({});
    this.mcpUrl = mcpUrl;
    this.mouse = mouse;
    this.tokens = new SwarmTokens(); // each Claude Code / Codex agent's own token
    this.bySession = new Map();
    this.resuming = new Set();
    this.recovered = new Map(); // turn id → run id, also when the first LOG event had not been written yet
    this.recent = new Map(); // swarm id → Swarm, the last few (their AGENT LOGs are read from memory while they last)
  }

  async run(opts) {
    const sw = new Swarm(this, opts);
    this.bySession.set(opts.s.id, sw);
    this.recent.set(sw.id, sw);
    for (const old of [...this.recent.keys()].slice(0, Math.max(0, this.recent.size - 6))) this.recent.delete(old);
    try {
      await sw.play();
    } finally {
      this.tokens.revoke(sw);
      await sw.cleanupMouse?.().catch(() => {});
      if (this.bySession.get(opts.s.id) === sw) this.bySession.delete(opts.s.id);
      // the AGENT LOGs' live readers: the Swarm is over
      for (const a of sw.agents.values()) {
        for (const res of a.log.listeners) {
          writeSSE(res, { type: 'stream.end', outcome: sw.summary ? sw.summary.status : 'done' });
          res.end();
        }
        a.log.listeners.clear();
      }
    }
  }

  swarmOf(sessionId) {
    return this.bySession.get(sessionId) || null;
  }

  // POST /api/sessions/:id/steer while a Swarm runs → { mode: 'board', n }
  post(s, body) {
    const sw = this.swarmOf(s.id);
    if (!sw || sw.ending) throw httpError(409, 'err.swarm.notRunning');
    const r = sw.userPost(body);
    if (r.error === 'noAgent') throw httpError(400, 'err.swarm.noAgent', { name: r.name, list: r.list || [...sw.agents.keys()].join(', ') });
    if (r.error === 'textOnly') throw httpError(400, 'err.swarm.textOnly');
    if (r.error) throw httpError(400, 'err.swarm.empty');
    return { mode: 'board', n: r.n, ns: r.ns };
  }

  // a Swarm of this session: the running one, or one in memory, or its record on disk (another session's: null)
  find(sessionId, runId) {
    const live = this.swarmOf(sessionId);
    if (live && (!runId || live.id === runId)) return { sw: live };
    const mem = runId ? this.recent.get(runId) : null;
    if (mem && mem.sessionId === sessionId) return { sw: mem };
    if (!runId || !RUN.test(runId)) return null;
    const rec = loadSwarmRecord(runId);
    return rec && rec.sessionId === sessionId ? { rec } : null;
  }

  // one agent's transcript: the live one (replay from `from`, stream.live, then live events) or the stored one
  streamAgent(sessionId, runId, agentId, from, res) {
    sseHead(res);
    const hit = AGENT.test(String(agentId)) ? this.find(sessionId, runId) : null;
    const a = hit && hit.sw ? hit.sw.agents.get(agentId) : null;
    if (!a) {
      const stored = hit ? loadAgentLog(runId || '', agentId) : null;
      if (!stored) {
        writeSSE(res, { type: 'stream.idle' });
        res.end();
        return;
      }
      for (const ev of (stored.events || []).slice(Math.max(0, from | 0))) writeSSE(res, ev);
      writeSSE(res, { type: 'stream.end', outcome: stored.state || 'done', agent: agentId });
      res.end();
      return;
    }
    const start = Math.max(0, (from | 0) - a.log.dropped);
    for (let i = start; i < a.log.events.length; i++) writeSSE(res, a.log.events[i]);
    if (hit.sw.over) {
      writeSSE(res, { type: 'stream.end', outcome: a.state, agent: a.id });
      res.end();
      return;
    }
    writeSSE(res, { type: 'stream.live', agent: a.id, label: a.label, runId: hit.sw.id, state: a.state });
    a.log.listeners.add(res);
    keepAlive(res);
    res.on('close', () => a.log.listeners.delete(res));
  }

  // GET /api/swarm/runs/:id/agents/:agent (only for the session the Swarm ran in) → { agent, label, events, state }
  agentLog(sessionId, runId, agentId) {
    if (!AGENT.test(String(agentId))) return null;
    const hit = this.find(sessionId, runId);
    if (!hit) return null;
    const a = hit.sw ? hit.sw.agents.get(agentId) : null;
    if (a) return { agent: a.id, label: a.label, model: a.view().model, state: a.state, turns: a.turnN, events: a.log.events };
    return loadAgentLog(runId, agentId);
  }

  // an agent's scratch folder: DATA_DIR/scratch/<session>/<swarm id>-<agent>, only for a Swarm of this session
  scratchOf(sessionId, runId, agentId) {
    if (!AGENT.test(String(agentId)) || !RUN.test(String(runId))) return null;
    if (!this.find(sessionId, runId)) return null;
    return path.join(scratchDirOf(sessionId), `${runId}-${agentId}`);
  }

  // after a restart: the worktrees of a Swarm cut off go (and its background commands), its SAVE POINT is kept, and
  // the old SAVE POINTs go
  async recover() {
    this.recovering = (async () => {
      const runs = await recoverSwarms();
      for (const run of runs) {
        if (run.turnId && run.ready) this.recovered.set(run.turnId, run.id);
        if (!run.ready || !run.continuedFrom) continue;
        const source = loadSwarmRecord(run.continuedFrom);
        if (source?.sessionId === run.sessionId && !source.continuedBy) {
          writeSwarmRecord(source.id, { ...source, continuedBy: run.id });
        }
      }
      recoverSavePoints();
      this.pruneSavePoints();
      return runs;
    })();
    return this.recovering;
  }

  // a stored turn whole (its events): set by server/index.js to the session store's turnOf (a stored turn of the new
  // form is a row until read: server/session-disk.js)
  turnOf(s, row) {
    return row;
  }

  async recoveryOf(s, turnId = null) {
    const row = turnId ? s.turns.find((t) => t.id === turnId) : s.turns.at(-1);
    // (read whole only for an interrupted Swarm turn: GameMaster's sessions_list asks this of every session)
    if (!row || row.kind !== 'swarm' || row.outcome !== 'interrupted') return null;
    const turn = this.turnOf(s, row);
    if (!interruptedSwarm(turn)) return null;
    await this.recovering;
    return inspectResume(s, turn, this.settings, { runId: this.recovered.get(turn.id) });
  }

  async continueTurn(store, s, turnId, uiLang) {
    if (store.runs.has(s.id) || this.resuming.has(s.id)) throw httpError(409, 'err.turnRunning');
    this.resuming.add(s.id);
    let resume;
    let started = false;
    try {
      await this.recovering;
      const row = s.turns.find((t) => t.id === turnId);
      const turn = row ? this.turnOf(s, row) : row;
      resume = await inspectResume(s, turn, this.settings, { keepGate: true, runId: this.recovered.get(turnId) });
      if (!resume.resumable) throw httpError(409, `err.swarm.resume.${resume.reason}`);
      const goal = resume.record.goal;
      const result = store.startTurn(s.id, { mode: 'swarm', content: goal, display: { text: goal } }, { uiLang, origin: 'swarm-resume', swarmResume: resume });
      started = true;
      return result;
    } finally {
      if (!started) resume?.gate?.close();
      this.resuming.delete(s.id);
    }
  }

  // ── the SAVE POINT check (a Swarm or a RAID in a folder that is not a git repository) ──
  // POST /api/sessions/:id/savepoint/gate {gateId, action, exclude} → { ok }
  gate(s, body) {
    const r = answerGate(s.id, body || {});
    if (r.error) throw httpError(409, 'err.swarm.gateGone');
    return { ok: true };
  }

  // ── SAVE POINTs (OPTIONS → DATA, the LOG's "Undo the write-back") ──
  // one whose run (a Swarm or a RAID) is going on: never undone or removed
  liveSwarm(id) {
    return isLive(id) || [...this.bySession.values()].some((sw) => sw.id === id && !sw.over);
  }

  // GET /api/savepoints?folder=
  savePoints(folder = null) {
    return listSavePoints({ folder: folder || null }).map(publicMeta);
  }

  // GET /api/savepoints/:id (?plan=1: which files a restore would put back, and which not) → null when there is none
  async savePoint(id, { plan = false } = {}) {
    if (!SAVEPOINT_ID.test(String(id))) return null;
    const m = readMeta(id);
    if (!m) return null;
    const out = publicMeta(m);
    if (plan && m.status === 'written') out.plan = await restoreSavePoint(id, { dry: true });
    return out;
  }

  // POST /api/savepoints/:id/restore → { restored, skipped }
  async restoreSavePoint(id) {
    if (!SAVEPOINT_ID.test(String(id)) || !readMeta(id)) throw httpError(404, 'err.sp.missing');
    if (this.liveSwarm(id)) throw httpError(409, 'err.sp.running');
    const r = await restoreSavePoint(id);
    if (r.error === 'notWritten') throw httpError(409, 'err.sp.notWritten');
    if (r.error === 'noFolder') throw httpError(409, 'err.sp.noFolder');
    if (r.error) throw httpError(404, 'err.sp.missing');
    return r;
  }

  // DELETE /api/savepoints/:id
  removeSavePoint(id) {
    if (!SAVEPOINT_ID.test(String(id))) throw httpError(404, 'err.sp.missing');
    const r = removeSavePoint(id, { live: (x) => this.liveSwarm(x) });
    if (r.error === 'running') throw httpError(409, 'err.sp.running');
    if (r.error) throw httpError(404, 'err.sp.missing');
    return { ok: true };
  }

  // the old ones away (the days of GUILD → SETTINGS; 5 per folder): at the start, every 6 hours, and when a Swarm
  // or a RAID makes a new one
  pruneSavePoints(now = Date.now()) {
    try {
      return pruneSavePoints({ now, days: swarmConfig(this.config()).savepointDays, live: (id) => this.liveSwarm(id) });
    } catch {
      return [];
    }
  }
}
