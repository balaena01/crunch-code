// The backstage model: a model for small jobs (now the prohibition suggestions; later the skill suggestions and
// the BOSS's one-line description). GUILD → SETTINGS keeps it in the orchestrator config:
//   backstage: { model: 'auto' | 'off' | '<provider>/<model>', jobs: { <job>: 'same' | 'auto' | 'off' | ref } }
// 'auto' (the default) picks a fast, cheap model that is ready, in this order (AUTO_ORDER):
//   1. a small model of our own loop (an API or a local endpoint, its name says small / mini / lite …)
//   2. Claude Code's Haiku
//   3. a small Codex model
// skipping the models whose plan is nearly used up (USAGE, 90% or more) and the ones held until a window resets.
// The mock is never picked by itself (a test names it). None at all: the job is not done.
// A call gets no tools: our loop is called without tools, Claude Code with --tools "" and no MCP, Codex with its
// shell tool turned off and a read-only sandbox, and every approval a harness still asks for is refused. It runs
// in an empty folder (ROOM), so a harness does not read the repository's own CLAUDE.md / AGENTS.md / settings:
// what the job needs is in the prompt.

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './settings.js';
import { nearLimit, limitHolds } from './usage.js';
import { askJson } from './orchestrator/structured.js';

export const JOBS = ['prohibitions'];
export const DEFAULT_BACKSTAGE = { model: 'auto', jobs: { prohibitions: 'same' } };
export const ROOM = path.join(DATA_DIR, 'backstage', 'room');
export const TIMEOUT_MS = 90 * 1000;
const REF = /^[a-z0-9][a-z0-9-]{0,31}\/\S{1,200}$/;

// "small" in a model's id or label: a whole word (Inkling 2 Small, gpt-…-codex-mini, flash-lite), never inside
// another word (gemini, minimax)
export const SMALL = /(^|[^a-z])(small|mini|nano|lite|flash|haiku|tiny)([^a-z]|$)/i;
const nameOf = (m) => `${m.id || ''} ${m.label || ''}`;

// what a harness can do for a backstage job (its CAPS): structured 'schema' answers in a given JSON schema;
// a harness without it (the ACP CLIs: Gemini CLI, Grok) is never a backstage model
export const canBackstage = (m, capsOf) => {
  if (!m) return false;
  if (!m.harness && m.provider !== 'harness') return true;
  const id = m.harness === true ? m.provider : m.harness;
  const caps = capsOf ? capsOf(id) : null;
  return !!(caps && caps.structured === 'schema');
};

// the steps of 'auto'; a new harness whose CAPS say structured: 'schema' and backstage: { small: /…/ } comes after
export function autoOrder(capsOf, harnessIds = []) {
  const order = [
    { id: 'api', match: (m) => !m.harness && m.provider !== 'mock' && SMALL.test(nameOf(m)) },
    { id: 'claude-code', match: (m) => m.harness && m.provider === 'claude-code' && /haiku/i.test(nameOf(m)) },
    { id: 'codex', match: (m) => m.harness && m.provider === 'codex' && SMALL.test(nameOf(m)) },
  ];
  for (const id of harnessIds) {
    if (id === 'claude-code' || id === 'codex') continue;
    const caps = capsOf ? capsOf(id) : null;
    if (!caps || caps.structured !== 'schema' || !caps.backstage || !(caps.backstage.small instanceof RegExp)) continue;
    order.push({ id, match: (m) => m.harness && m.provider === id && caps.backstage.small.test(nameOf(m)) });
  }
  return order;
}

// models: settings.models(); near / held: (ref) → usage.js nearLimit / limitHolds results
// → { ref, label, steps: [{ id, state, ref?, label?, pct?, until? }] } — ref null when none fits.
// A step's state: pick (this one), spare (usable, an earlier step was picked), none (no such model),
// notReady (not signed in / no key), near (plan nearly used up), held (stopped until a window resets)
export function pickAuto(models, { near = () => null, held = () => null, capsOf = null, harnessIds = [] } = {}) {
  let pick = null;
  const steps = [];
  for (const step of autoOrder(capsOf, harnessIds)) {
    const found = (models || []).filter((m) => step.match(m));
    if (!found.length) {
      steps.push({ id: step.id, state: 'none' });
      continue;
    }
    let usable = null;
    let why = null;
    for (const m of found) {
      if (!m.ready) {
        why = why || { state: 'notReady', ref: m.ref, label: m.label };
        continue;
      }
      const h = held(m.ref);
      if (h) {
        if (!why || why.state === 'notReady') why = { state: 'held', ref: m.ref, label: m.label, until: h.until };
        continue;
      }
      const n = near(m.ref);
      if (n) {
        if (!why || why.state === 'notReady') why = { state: 'near', ref: m.ref, label: m.label, pct: n.pct };
        continue;
      }
      usable = m;
      break;
    }
    if (usable) {
      steps.push({ id: step.id, state: pick ? 'spare' : 'pick', ref: usable.ref, label: usable.label });
      if (!pick) pick = usable;
    } else steps.push({ id: step.id, ...why });
  }
  return { ref: pick ? pick.ref : null, label: pick ? pick.label : '', steps };
}

// the setting as it is kept (unknown values become the defaults; the store checks what the page sends)
export function backstageOf(config) {
  const b = (config && config.backstage) || {};
  const val = (v, def) => (v === 'auto' || v === 'off' || v === 'same' || (typeof v === 'string' && REF.test(v)) ? v : def);
  const model = val(b.model, 'auto') === 'same' ? 'auto' : val(b.model, 'auto');
  const jobs = {};
  for (const j of JOBS) jobs[j] = val(b.jobs && b.jobs[j], 'same');
  return { model, jobs };
}

// the store's check of what the page sends; ok(ref) says whether a model may be a backstage model
export function cleanBackstage(v, ok = () => true) {
  const bad = (field) => Object.assign(new Error('err.orch.field'), { key: 'err.orch.field', vars: { field } });
  if (v == null) return { ...DEFAULT_BACKSTAGE, jobs: { ...DEFAULT_BACKSTAGE.jobs } };
  if (typeof v !== 'object' || Array.isArray(v)) throw bad('backstage');
  const one = (x, field, allowSame) => {
    if (x === 'auto' || x === 'off' || (allowSame && x === 'same')) return x;
    if (typeof x === 'string' && REF.test(x) && ok(x)) return x;
    throw bad(field);
  };
  const model = one(v.model == null ? 'auto' : v.model, 'backstage.model', false);
  const jobs = {};
  const given = v.jobs && typeof v.jobs === 'object' ? v.jobs : {};
  for (const k of Object.keys(given)) if (!JOBS.includes(k)) throw bad(`backstage.jobs.${k}`);
  for (const j of JOBS) jobs[j] = one(given[j] == null ? 'same' : given[j], `backstage.jobs.${j}`, true);
  return { model, jobs };
}

// one job → { off } | { model (resolved), ref, label, how: 'auto' | 'chosen', steps } | { none, reason, ref?, steps? }
// deps: { config (the orchestrator config), settings, capsOf, harnessIds }
export function resolveJob(job, { config, settings, capsOf = null, harnessIds = [] }) {
  const b = backstageOf(config);
  let want = b.jobs[job] || 'same';
  if (want === 'same') want = b.model;
  if (want === 'off') return { off: true };
  const models = settings.models();
  const held = limitHolds(models);
  if (want === 'auto') {
    const r = pickAuto(models, { near: nearLimit(models), held, capsOf, harnessIds });
    if (!r.ref) return { none: true, reason: 'noModel', steps: r.steps, how: 'auto' };
    return { model: settings.resolve(r.ref), ref: r.ref, label: r.label, how: 'auto', steps: r.steps };
  }
  const model = settings.resolve(want);
  if (!model) return { none: true, reason: 'unknown', ref: want, how: 'chosen' };
  if (!canBackstage(model, capsOf)) return { none: true, reason: 'unknown', ref: want, how: 'chosen' };
  if (!model.ready) return { none: true, reason: 'notReady', ref: want, label: model.label, how: 'chosen' };
  const h = held(want);
  if (h) return { none: true, reason: 'held', ref: want, label: model.label, until: h.until, how: 'chosen' };
  return { model, ref: want, label: model.label, how: 'chosen' };
}

// where the text goes, for the line on the screen: { kind: 'local' | 'api' | 'harness' | 'mock', host?, company? }
export function destinationOf(model) {
  if (!model) return null;
  if (model.provider === 'mock') return { kind: 'mock' };
  if (model.provider === 'harness') return { kind: 'harness', company: model.harness === 'claude-code' ? 'Anthropic' : model.harness === 'codex' ? 'OpenAI' : model.providerLabel || model.harness };
  let host = '';
  try {
    host = new URL(model.baseURL).host;
  } catch {
    host = '';
  }
  return /^(127\.0\.0\.1|localhost|\[::1\])(:|$)/i.test(host) ? { kind: 'local', host } : { kind: 'api', host, company: model.providerLabel || host };
}

// one call → { value, errors, outcome: 'ok' | 'badJson' | 'timeout' | 'stopped' | 'error', error?, ms }
// signal: the caller's (the turn's STOP, the "stop" button); emit: the call's own events (a transcript, never the
// session stream) — onChars(n) hears how many characters have come
export async function askBackstage({ model, harnesses, purpose, system, prompt, schema, signal, mockInput, onChars = null, timeoutMs = TIMEOUT_MS }) {
  try {
    fs.mkdirSync(ROOM, { recursive: true });
  } catch {
    /* the harness reports a missing folder itself */
  }
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, timeoutMs);
  const onAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  let chars = 0;
  const emit = (ev) => {
    if (!onChars || !ev || (ev.type !== 'text.delta' && ev.type !== 'thinking.delta')) return;
    chars += String(ev.text || '').length;
    onChars(chars);
  };
  const t0 = Date.now();
  try {
    const r = await askJson({ deps: { harnesses }, model, effort: null, purpose, system, prompt, schema, signal: ac.signal, workspace: ROOM, emit, approve: async () => 'deny', mockInput, replyLang: null, noTools: true });
    const ms = Date.now() - t0;
    if (ac.signal.aborted) return { value: null, errors: [], outcome: timedOut ? 'timeout' : 'stopped', ms };
    return r.value ? { value: r.value, errors: [], outcome: 'ok', ms } : { value: null, errors: r.errors || [], outcome: 'badJson', ms };
  } catch (err) {
    const ms = Date.now() - t0;
    if (ac.signal.aborted) return { value: null, errors: [], outcome: timedOut ? 'timeout' : 'stopped', ms };
    return { value: null, errors: [], outcome: 'error', error: String((err && err.message) || err).slice(0, 300), ms };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}
