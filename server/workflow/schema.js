// Pipeline Workflow schema validation, normalization, requirement inference, and template rendering.
// Coexists with legacy RAID workflows (phases[]) inside server/orchestrator/store.js.
import { keyed } from '../i18n.js';

export const STEP_ID = /^[a-z0-9][a-z0-9_-]{0,23}$/;
export const INPUT_KEY = /^[a-z0-9][a-z0-9_-]{0,23}$/;
export const PIPELINE_STEP_KINDS = ['cmd', 'sh_batch', 'sh_probe', 'agent', 'gate', 'wait'];
export const SH_REQUIRED_KINDS = new Set(['sh_batch', 'sh_probe']);
const AGENT_PERMS = ['inherit', 'read', 'ask', 'edit', 'full'];
const GATE_MODES = ['confirm', 'choice'];
const WAIT_KINDS = ['ci', 'timer'];
const PROBE_METHODS = ['GET', 'HEAD'];

const text = (v, max) => String(v == null ? '' : v).slice(0, max);

function bad(reason) {
  return keyed('err.orch.workflowBad', { reason });
}

function optInt(v, min, max, where) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${where}: integer ${min}–${max}`);
  return n;
}

export function isPipelineWorkflow(wf) {
  if (!wf || typeof wf !== 'object') return false;
  if (wf.kind === 'pipeline') return true;
  if (wf.kind === 'raid') return false;
  return Array.isArray(wf.steps) && !Array.isArray(wf.phases);
}

export function computeRequires(steps) {
  const req = new Set();
  for (const s of steps || []) {
    if (s && SH_REQUIRED_KINDS.has(s.kind)) req.add('crunch-sh');
  }
  return [...req];
}

function cleanInputs(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > 8) throw bad('inputs: at most 8 items');
  const seen = new Set();
  return raw.map((it, i) => {
    const where = `input ${i + 1}`;
    if (!it || typeof it !== 'object' || Array.isArray(it)) throw bad(where);
    const key = String(it.key || '').trim();
    if (!INPUT_KEY.test(key) || seen.has(key)) throw bad(`${where}: key "${key}"`);
    seen.add(key);
    const out = { key };
    const label = text(it.label, 60).trim();
    if (label) out.label = label;
    if (it.default != null && it.default !== '') out.default = text(it.default, 500);
    if (it.required === true) out.required = true;
    return out;
  });
}

function cleanShBatchJobs(raw, where) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 32) throw bad(`${where}: jobs 1–32`);
  const ids = new Set();
  const jobs = raw.map((j, idx) => {
    const jw = `${where} job ${idx + 1}`;
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw bad(jw);
    const cmd = text(j.cmd, 4000).trim();
    if (!cmd) throw bad(`${jw}: cmd required`);
    const out = { cmd };
    if (j.id != null && j.id !== '') {
      const jid = String(j.id).trim();
      if (!STEP_ID.test(jid) || ids.has(jid)) throw bad(`${jw}: id "${jid}"`);
      ids.add(jid);
      out.id = jid;
    }
    if (j.after != null) {
      if (!Array.isArray(j.after)) throw bad(`${jw}: after must be array`);
      const list = j.after.map((x) => String(x || '').trim()).filter(Boolean);
      if (list.length) out.after = list;
    }
    if (j.after_any != null) {
      if (!Array.isArray(j.after_any)) throw bad(`${jw}: after_any must be array`);
      const list = j.after_any.map((x) => String(x || '').trim()).filter(Boolean);
      if (list.length) out.after_any = list;
    }
    return out;
  });
  // Verify dependency ids refer to defined jobs and never self-reference
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    for (const field of ['after', 'after_any']) {
      if (!j[field]) continue;
      for (const dep of j[field]) {
        if (!ids.has(dep) || dep === j.id) throw bad(`${where} job ${i + 1}: ${field} "${dep}"`);
      }
    }
  }
  return jobs;
}

function cleanStep(raw, idx, seenIds) {
  const where = `step ${idx + 1}`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad(where);
  const id = String(raw.id || '').trim();
  if (!STEP_ID.test(id) || seenIds.has(id)) throw bad(`${where}: id "${id}"`);
  seenIds.add(id);
  const title = text(raw.title, 80).trim() || id;
  const kind = String(raw.kind || '').trim();
  if (!PIPELINE_STEP_KINDS.includes(kind)) throw bad(`${where}: kind "${kind}"`);

  const base = { id, title, kind };
  if (raw.continueOnFail === true) base.continueOnFail = true;

  if (kind === 'cmd') {
    const cmd = text(raw.cmd, 4000).trim();
    if (!cmd) throw bad(`${where}: cmd required`);
    base.cmd = cmd;
    const cwd = text(raw.cwd, 300).trim();
    if (cwd) base.cwd = cwd;
    const timeoutSec = optInt(raw.timeoutSec, 1, 3600, `${where}.timeoutSec`);
    if (timeoutSec != null) base.timeoutSec = timeoutSec;
    if (raw.digest === true) base.digest = true;
    return base;
  }

  if (kind === 'sh_batch') {
    base.jobs = cleanShBatchJobs(raw.jobs, where);
    const cwd = text(raw.cwd, 300).trim();
    if (cwd) base.cwd = cwd;
    const timeoutSec = optInt(raw.timeoutSec, 1, 3600, `${where}.timeoutSec`);
    if (timeoutSec != null) base.timeoutSec = timeoutSec;
    return base;
  }

  if (kind === 'sh_probe') {
    const target = text(raw.target, 300).trim();
    if (!target) throw bad(`${where}: target required`);
    base.target = target;
    if (raw.wait === true) base.wait = true;
    else if (raw.wait != null && raw.wait !== false && raw.wait !== '') {
      base.wait = optInt(raw.wait, 1, 300, `${where}.wait`);
    }
    if (raw.tcp === true) base.tcp = true;
    if (raw.method != null && raw.method !== '') {
      const m = String(raw.method).trim().toUpperCase();
      if (!PROBE_METHODS.includes(m)) throw bad(`${where}: method "${m}"`);
      base.method = m;
    }
    const timeoutSec = optInt(raw.timeoutSec, 1, 300, `${where}.timeoutSec`);
    if (timeoutSec != null) base.timeoutSec = timeoutSec;
    return base;
  }

  if (kind === 'agent') {
    const prompt = text(raw.prompt, 8000).trim();
    if (!prompt) throw bad(`${where}: prompt required`);
    base.prompt = prompt;
    const modelRef = text(raw.modelRef, 120).trim();
    if (modelRef) base.modelRef = modelRef;
    if (raw.permission != null && raw.permission !== '') {
      const perm = String(raw.permission).trim();
      if (!AGENT_PERMS.includes(perm)) throw bad(`${where}: permission "${perm}"`);
      base.permission = perm;
    }
    const titlePrefix = text(raw.titlePrefix, 60).trim();
    if (titlePrefix) base.titlePrefix = titlePrefix;
    return base;
  }

  if (kind === 'gate') {
    const mode = raw.mode == null || raw.mode === '' ? 'confirm' : String(raw.mode).trim();
    if (!GATE_MODES.includes(mode)) throw bad(`${where}: mode "${mode}"`);
    base.mode = mode;
    const prompt = text(raw.prompt, 1000).trim();
    if (prompt) base.prompt = prompt;
    if (raw.always === true) base.always = true;
    if (mode === 'choice') {
      if (!Array.isArray(raw.options) || raw.options.length < 2 || raw.options.length > 8) {
        throw bad(`${where}: options 2–8 for choice gate`);
      }
      const opts = raw.options.map((o) => text(o, 80).trim()).filter(Boolean);
      if (opts.length < 2) throw bad(`${where}: options 2–8 non-empty strings`);
      base.options = [...new Set(opts)];
      if (base.options.length < 2) throw bad(`${where}: options must be distinct`);
    } else if (Array.isArray(raw.options) && raw.options.length) {
      const opts = raw.options.map((o) => text(o, 80).trim()).filter(Boolean);
      if (opts.length) base.options = [...new Set(opts)].slice(0, 8);
    }
    return base;
  }

  if (kind === 'wait') {
    const waitKind = String(raw.waitKind || '').trim();
    if (!WAIT_KINDS.includes(waitKind)) throw bad(`${where}: waitKind "${waitKind}"`);
    base.waitKind = waitKind;
    if (waitKind === 'timer') {
      const seconds = optInt(raw.seconds, 1, 86400, `${where}.seconds`);
      if (seconds == null) throw bad(`${where}: seconds required for timer`);
      base.seconds = seconds;
    } else {
      const ref = text(raw.ref, 120).trim();
      if (ref) base.ref = ref;
      const wfName = text(raw.workflow, 120).trim();
      if (wfName) base.workflow = wfName;
      const timeoutMin = optInt(raw.timeoutMin, 1, 240, `${where}.timeoutMin`);
      if (timeoutMin != null) base.timeoutMin = timeoutMin;
    }
    return base;
  }

  throw bad(`${where}: unknown kind`);
}

export function cleanPipelineWorkflow(wf, id) {
  if (!wf || typeof wf !== 'object' || Array.isArray(wf)) throw bad('not an object');
  const title = text(wf.title, 60).trim() || id;
  const description = text(wf.description, 300);
  const inputs = cleanInputs(wf.inputs);
  const stepsIn = wf.steps;
  if (!Array.isArray(stepsIn) || !stepsIn.length || stepsIn.length > 20) throw bad('steps: 1–20');
  const seenIds = new Set();
  const steps = stepsIn.map((s, i) => cleanStep(s, i, seenIds));
  return {
    v: 1,
    kind: 'pipeline',
    id,
    title,
    description,
    inputs,
    steps,
    requires: computeRequires(steps),
  };
}

// POSIX-safe value quoting for shell command templates: plain safe tokens stay bare,
// anything with spaces or shell metacharacters is safely quoted to prevent injection.
const SAFE_BARE = /^[A-Za-z0-9._/:@+-]+$/;

export function shellQuoteValue(val, surroundQuote = '') {
  const s = String(val == null ? '' : val);
  if (!s) return surroundQuote ? '' : "''";
  if (surroundQuote === "'") return s.replace(/'/g, "'\\''");
  if (surroundQuote === '"') return s.replace(/([\\"$`])/g, '\\$1');
  if (SAFE_BARE.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

// Expand {{objective}}, {{branch}}, {{folder}}, {{input.<key>}}, {{steps.<id>.out}}.
export function renderTemplate(template, ctx = {}, { shellQuote = false, preserveSteps = false } = {}) {
  const src = String(template == null ? '' : template);
  const lookup = (expr) => {
    const key = expr.trim();
    if (key === 'objective') return { val: String(ctx.objective ?? ''), raw: false };
    if (key === 'branch') return { val: String(ctx.branch ?? ''), raw: false };
    if (key === 'folder') return { val: String(ctx.folder ?? ''), raw: false };
    if (key.startsWith('input.')) {
      const k = key.slice('input.'.length);
      return { val: ctx.inputs && Object.prototype.hasOwnProperty.call(ctx.inputs, k) ? String(ctx.inputs[k] ?? '') : '', raw: false };
    }
    const sm = /^steps\.([a-z0-9][a-z0-9_-]{0,23})\.out$/i.exec(key);
    if (sm) {
      const entry = ctx.steps && ctx.steps[sm[1]];
      if (entry == null) return preserveSteps ? { val: `{{${key}}}`, raw: true } : { val: '', raw: false };
      return { val: typeof entry === 'string' ? entry : String(entry.out ?? ''), raw: false };
    }
    return { val: '', raw: false };
  };

  return src.replace(/\{\{([^}]+)\}\}/g, (match, inner, offset) => {
    const hit = lookup(inner);
    if (!shellQuote || hit.raw) return hit.val;
    const before = offset > 0 ? src[offset - 1] : '';
    const after = offset + match.length < src.length ? src[offset + match.length] : '';
    const quote = (before === "'" && after === "'") ? "'" : (before === '"' && after === '"') ? '"' : '';
    return shellQuoteValue(hit.val, quote);
  });
}
