// One opt-in, in-memory observation. This module has no access to tools or delivery.
import { randomUUID } from 'node:crypto';
import { retiredModel } from '../settings.js';
import { OBSERVATION_CHECKS } from './observation-checks.js';

const COMMANDS = new Set(['run_command', 'Bash', 'PowerShell', 'shell']);
const FIELDS = new Set(['command', 'cmd', 'cwd', 'title', 'description', 'timeout', 'timeout_ms', 'background', 'run_in_background']);

function commandOf(call) {
  if (!COMMANDS.has(call.name) || call.equip) return null;
  let a = call.args;
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a);
    } catch {
      return null;
    }
  }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const fields = ['command', 'cmd'].filter((key) => Object.hasOwn(a, key));
  if (fields.length !== 1 || typeof a[fields[0]] !== 'string') return null;
  const single = Object.keys(a).every((key) => FIELDS.has(key)) && !a.background && !a.run_in_background &&
    (fields[0] === 'command' || call.name === 'shell');
  return { command: a[fields[0]], single };
}

// An explicit tool result describes only that invocation. Never use its output, a title or a final answer.
export function observedChecks(events, definitions = OBSERVATION_CHECKS) {
  const byId = new Map();
  const checks = definitions.map(({ id }) => ({ id, state: 'unknown' }));
  if (!Array.isArray(events)) return checks;
  const hits = definitions.map(() => []);
  for (const e of events) {
    if (e?.type !== 'tool.call' && e?.type !== 'tool.result') continue;
    const valid = typeof e.id === 'string' && e.id.length > 0 && e.id.length <= 256;
    if (valid) {
      if (!byId.has(e.id)) byId.set(e.id, []);
      byId.get(e.id).push(e);
    }
    if (e.type !== 'tool.call') continue;
    const invocation = commandOf(e);
    if (!invocation) continue;
    const { command, single } = invocation;
    for (const [i, def] of definitions.entries()) {
      if (single && command === def.command) hits[i].push(valid ? e.id : null);
      else if (command.includes(def.command)) hits[i].push(null); // Ambiguous, even alongside an exact retry.
    }
  }
  return checks.map((check, i) => {
    if (!hits[i].length) return { ...check, unmatched: true };
    const [id] = hits[i];
    if (!id || hits[i].length !== 1) return check;
    const pair = byId.get(id);
    if (pair.length > 2 || pair[0].type !== 'tool.call' || (pair[1] && pair[1].type !== 'tool.result')) return check;
    const ok = pair[1]?.cancelledBy ? undefined : pair[1]?.ok;
    return { ...check, toolId: id, state: ok === true ? 'success' : ok === false ? 'failure' : pair[1] ? 'unknown' : 'missing' };
  });
}

export class GmObservation {
  constructor(host) {
    this.host = host;
    this.bound = new WeakMap();
    this.clear();
  }

  clear() {
    this.generation = randomUUID();
    this.current = null;
  }

  readable(s) {
    return !!(s && this.host.session && this.host.data.shown !== false && !s.archived && !s.partner && !retiredModel(s.modelRef) &&
      (!s.kind || s.kind === 'chat') && this.host.store.sessions.get(s.id) === s && this.host.watching(s.id));
  }

  revoke(id, turnId) {
    const c = this.current;
    if (!c || c.sessionId !== id || (turnId && c.turnId !== turnId)) return false;
    this.clear();
    return true;
  }

  // A stale page must not replace or clear another selection.
  select({ sessionId, turnId, generation, clear } = {}) {
    if (!this.host.session || this.host.data.shown === false || generation !== this.generation) return false;
    if (clear === true) {
      this.clear();
      return true;
    }
    const s = this.host.store.sessions.get(sessionId);
    const run = this.host.store.runs.get(sessionId);
    if (!this.readable(s) || !run || run.kind !== 'turn' || run.ac?.signal.aborted || !turnId || run.turnId !== turnId) return false;
    this.clear();
    this.bound.set(run, this.generation);
    this.current = { sessionId, turnId, number: s.turns.length + 1, state: 'watching' };
    return true;
  }

  end(s, info, source) {
    const c = this.current;
    const run = source?.run;
    if (!c || !run || this.bound.get(run) !== this.generation || c.sessionId !== s.id || run.turnId !== c.turnId) return false;
    if (!this.readable(s)) return this.revoke(s.id);
    const rec = source.rec;
    const outcome = info.outcome;
    if (c.state === 'unknown') return false;
    if (info.turn !== c.turnId || rec?.id !== c.turnId || rec.outcome !== outcome ||
        !['ok', 'error', 'aborted'].includes(outcome) || (c.outcome && c.outcome !== outcome)) {
      this.current = { sessionId: c.sessionId, turnId: c.turnId, number: c.number, state: 'unknown' };
      return true;
    }
    if (c.state !== 'watching') return false;
    c.outcome = outcome;
    c.state = outcome === 'aborted' ? 'aborted' : 'end_seen';
    if (c.state === 'end_seen') {
      c.checks = observedChecks(rec.events);
      c.noMatch = c.checks.every((check) => check.unmatched);
    }
    return true;
  }

  view() {
    const c = this.current;
    if (c && !this.readable(this.host.store.sessions.get(c.sessionId))) this.clear();
    if (!this.current) return { generation: this.generation };
    const { checks, ...rest } = c;
    if (c.state === 'watching' && this.host.store.runs.get(c.sessionId)?.turnId !== c.turnId) rest.state = 'unconfirmed';
    return { generation: this.generation, ...rest, ...(checks ? { checks: checks.map(({ id, state, toolId }) => ({ id, state, linked: !!toolId })) } : {}) };
  }

  // Recheck access and the exact LOG row when the user follows a link. No fallback to the latest turn.
  reference({ generation, check }) {
    const c = this.current;
    if (!c || generation !== this.generation || c.state !== 'end_seen') return null;
    const s = this.host.store.sessions.get(c.sessionId);
    if (!this.readable(s)) return null;
    const rows = s.turns.filter((row) => row.id === c.turnId);
    if (rows.length !== 1) return null;
    const rec = this.host.store.turnOf(s, rows[0]);
    if (rec?.id !== c.turnId || rec.outcome !== c.outcome || !Array.isArray(rec.events)) return null;
    const ref = { sessionId: s.id, turnId: c.turnId };
    if (!check) return ref;
    const found = c.checks.find((x) => x.id === check);
    if (!found?.toolId) return null;
    const match = observedChecks(rec.events).find((x) => x.id === check);
    return match?.toolId === found.toolId && match.state === found.state ? { ...ref, toolId: found.toolId } : null;
  }
}
