// A Swarm run's event stream: every event is kept (a page that opens late gets them all) and sent to whoever
// listens. Used by the live Swarm (live.js); the arena reads the same swarm.* events as round 1.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../settings.js';
import { formatKernelLog } from '../kernel/gate.js';
import { SWARM_AGENT_RE } from './names.js';

// each run's kernel log, for scripts/kernel-replay.mjs: DATA_DIR/swarm/runs/<id>/kernel.jsonl
export const SWARM_RUNS_DIR = path.join(DATA_DIR, 'swarm', 'runs');

export function writeSwarmRecord(id, record) {
  const dir = path.join(SWARM_RUNS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'run.json');
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(record));
  fs.renameSync(temp, file);
}

export function saveSwarmLog(id, version, log) {
  try {
    fs.mkdirSync(path.join(SWARM_RUNS_DIR, id), { recursive: true });
    fs.writeFileSync(path.join(SWARM_RUNS_DIR, id, 'kernel.jsonl'), formatKernelLog(version, log));
  } catch {
    /* no log on disk: the run still has it in memory */
  }
}

// one agent's transcript (the AGENT LOG): DATA_DIR/swarm/runs/<id>/agents/<A>.json
const AGENT_ID = SWARM_AGENT_RE;
const RUN_ID = /^s[0-9a-f]{6}$/;
export function saveAgentLog(id, agent, value) {
  if (!RUN_ID.test(String(id)) || !AGENT_ID.test(String(agent))) return;
  try {
    fs.mkdirSync(path.join(SWARM_RUNS_DIR, id, 'agents'), { recursive: true });
    const f = path.join(SWARM_RUNS_DIR, id, 'agents', `${agent}.json`);
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, f);
  } catch {
    /* the live run still has it in memory */
  }
}

export function loadAgentLog(id, agent) {
  if (!RUN_ID.test(String(id)) || !AGENT_ID.test(String(agent))) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(SWARM_RUNS_DIR, id, 'agents', `${agent}.json`), 'utf8'));
  } catch {
    return null;
  }
}

// a run's record (run.json: status, goal, repo, the session it ran in)
export function loadSwarmRecord(id) {
  if (!RUN_ID.test(String(id))) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(SWARM_RUNS_DIR, id, 'run.json'), 'utf8'));
  } catch {
    return null;
  }
}

export class SwarmEvents {
  constructor() {
    this.events = [];
    this.listeners = new Set();
    this.t0 = Date.now();
    this.over = false;
    this.summary = null;
  }

  get done() {
    return this.over;
  }

  emit(ev) {
    const e = { ...ev, t: Date.now() - this.t0, seq: this.events.length };
    this.events.push(e);
    for (const fn of this.listeners) fn(e);
  }

  subscribe(fn, from = 0) {
    for (const e of this.events.slice(from)) fn(e);
    if (this.over) return () => {};
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  finished() {
    this.over = true;
    this.listeners.clear();
  }
}
