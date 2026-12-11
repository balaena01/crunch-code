// Pipeline Workflow schema validation, normalization, requirement inference, and template rendering.
// Coexists with legacy RAID workflows (phases[]) inside server/orchestrator/store.js.
import path from 'node:path';
import { keyed } from '../i18n.js';

export const STEP_ID = /^[a-z0-9][a-z0-9_-]{0,23}$/;
export const BATCH_JOB_ID = /^[a-z0-9][a-z0-9_]{0,23}$/;
export const INPUT_KEY = /^[a-z0-9][a-z0-9_-]{0,23}$/;
export const PIPELINE_STEP_KINDS = ['cmd', 'sh_batch', 'sh_probe', 'agent', 'gate', 'wait', 'review'];
export const SH_REQUIRED_KINDS = new Set(['sh_batch', 'sh_probe']);
export const PERMISSION_RANK = { read: 0, ask: 1, edit: 2, full: 3 };
export const WF_ENV_VALUE_MAX = 2048;
export const WF_ENV_TOTAL_MAX = 16000;
export const BATCH_MODES = ['allSettled', 'failFast'];
export const REVIEW_ON_BLOCKER = ['gate', 'fail'];
const AGENT_PERMS = ['inherit', 'read', 'ask', 'edit', 'full'];

export function isPartnerRef(ref) {
  return String(ref || '').trim().startsWith('crunchserver/');
}

export function clampAgentPermission(sessionPerm, stepPerm) {
  const base = Object.prototype.hasOwnProperty.call(PERMISSION_RANK, sessionPerm) ? sessionPerm : 'ask';
  if (!stepPerm || stepPerm === 'inherit') return base;
  if (!Object.prototype.hasOwnProperty.call(PERMISSION_RANK, stepPerm)) return base;
  return PERMISSION_RANK[stepPerm] < PERMISSION_RANK[base] ? stepPerm : base;
}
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

function cleanStepCwd(rawCwd, where) {
  const cwd = text(rawCwd, 300).trim();
  if (!cwd) return '';
  if (cwd.includes('\0') || path.isAbsolute(cwd) || /^[A-Za-z]:/.test(cwd)) {
    throw bad(`${where}.cwd: must be a relative path inside the workspace`);
  }
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  if (parts.some((seg) => seg === '..')) {
    throw bad(`${where}.cwd: cannot traverse outside the workspace`);
  }
  return cwd;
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
      if (!BATCH_JOB_ID.test(jid) || ids.has(jid)) throw bad(`${jw}: id "${jid}" (use lowercase letters, digits, and _)`);
      if (/^job_\d+$/.test(jid)) throw bad(`${jw}: id "${jid}" is reserved for auto-numbered jobs`);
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
  const depsById = new Map();
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    const allDeps = [];
    for (const field of ['after', 'after_any']) {
      if (!j[field]) continue;
      for (const dep of j[field]) {
        if (!ids.has(dep) || dep === j.id) throw bad(`${where} job ${i + 1}: ${field} "${dep}"`);
        allDeps.push(dep);
      }
    }
    if (j.id) depsById.set(j.id, allDeps);
  }
  // Reject circular dependencies (e.g. a -> b -> a) via 3-color DFS
  const color = new Map(); // 0=unvisited, 1=visiting, 2=visited
  const visit = (jid) => {
    color.set(jid, 1);
    for (const dep of depsById.get(jid) || []) {
      const c = color.get(dep) || 0;
      if (c === 1) throw bad(`${where}: circular job dependency involving "${dep}"`);
      if (c === 0) visit(dep);
    }
    color.set(jid, 2);
  };
  for (const jid of depsById.keys()) {
    if ((color.get(jid) || 0) === 0) visit(jid);
  }
  return jobs;
}

function cleanStep(raw, idx, seenIds) {
  const where = `step ${idx + 1}`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad(where);
  const id = String(raw.id || '').trim();
  if (!STEP_ID.test(id) || seenIds.has(id)) throw bad(`${where}: id "${id}"`);
  seenIds.add(id);
  const title = text(raw.title != null && raw.title !== '' ? raw.title : raw.name, 80).trim() || id;
  const kind = String(raw.kind || '').trim();
  if (!PIPELINE_STEP_KINDS.includes(kind)) throw bad(`${where}: kind "${kind}"`);

  const base = { id, title, kind };
  if (raw.continueOnFail === true) base.continueOnFail = true;

  if (kind === 'cmd') {
    const cmd = text(raw.cmd, 4000).trim();
    if (!cmd) throw bad(`${where}: cmd required`);
    base.cmd = cmd;
    const cwd = cleanStepCwd(raw.cwd, where);
    if (cwd) base.cwd = cwd;
    const timeoutSec = optInt(raw.timeoutSec, 1, 300, `${where}.timeoutSec`);
    if (timeoutSec != null) base.timeoutSec = timeoutSec;
    if (raw.digest === true) base.digest = true;
    return base;
  }

  if (kind === 'sh_batch') {
    base.jobs = cleanShBatchJobs(raw.jobs, where);
    if (raw.mode != null && raw.mode !== '') {
      const bm = String(raw.mode).trim();
      if (!BATCH_MODES.includes(bm)) throw bad(`${where}: mode "${bm}" (use allSettled or failFast)`);
      base.mode = bm;
    }
    const cwd = cleanStepCwd(raw.cwd, where);
    if (cwd) base.cwd = cwd;
    const timeoutSec = optInt(raw.timeoutSec, 1, 300, `${where}.timeoutSec`);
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
    if (modelRef) {
      if (isPartnerRef(modelRef)) throw bad(`${where}.modelRef: partner models cannot be used in workflows`);
      base.modelRef = modelRef;
    }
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

  if (kind === 'review') {
    const prompt = text(raw.prompt, 8000).trim();
    if (!prompt) throw bad(`${where}: prompt required`);
    base.prompt = prompt;
    const modelRef = text(raw.modelRef, 120).trim();
    if (modelRef) {
      if (isPartnerRef(modelRef)) throw bad(`${where}.modelRef: partner models cannot be used in workflows`);
      base.modelRef = modelRef;
    }
    const timeoutSec = optInt(raw.timeoutSec, 1, 1800, `${where}.timeoutSec`);
    if (timeoutSec != null) base.timeoutSec = timeoutSec;
    if (raw.onBlocker != null && raw.onBlocker !== '') {
      const ob = String(raw.onBlocker).trim();
      if (!REVIEW_ON_BLOCKER.includes(ob)) throw bad(`${where}: onBlocker "${ob}" (use gate or fail)`);
      base.onBlocker = ob;
    }
    return base;
  }

  throw bad(`${where}: unknown kind`);
}

function validateTemplateText(str, { inputKeys, prevStepIds, where }) {
  if (!str) return;
  let pos = 0;
  while (pos < str.length) {
    const open = str.indexOf('{{', pos);
    if (open === -1) break;
    const close = str.indexOf('}}', open + 2);
    if (close === -1) break;
    const inner = str.slice(open + 2, close);
    pos = close + 2;
    const key = inner.trim();
    if (!key || inner.includes('{') || inner.includes('}')) {
      throw bad(`${where}: malformed template placeholder "{{${inner}}}"`);
    }
    if (key === 'objective' || key === 'branch' || key === 'folder') continue;
    if (key.startsWith('input.')) {
      const k = key.slice('input.'.length);
      if (!INPUT_KEY.test(k) || !inputKeys.has(k)) {
        throw bad(`${where}: unknown input "{{${key}}}"`);
      }
      continue;
    }
    const sm = /^steps\.([a-z0-9][a-z0-9_-]{0,23})\.out$/.exec(key);
    if (sm) {
      if (!prevStepIds.has(sm[1])) {
        throw bad(`${where}: step "{{${key}}}" must refer to an earlier step`);
      }
      continue;
    }
    throw bad(`${where}: unknown template placeholder "{{${key}}}"`);
  }
}

// Scan a POSIX shell template from index 0, tracking quotes ('...', "..."), backslash escapes,
// and fail-closed sticky flags once any unsafe construct appears outside protective quotes:
//   - $( (unquoted or in "...")
//   - `  (unquoted or in "...")
//   - $' (unquoted ANSI-C quote, including $$')
//   - #  (unquoted word-start comment, including right after line continuations \\\n)
//   - << (unquoted heredoc; <<< here-string is consumed as 3 chars and stays allowed)
// Any {{...}} placeholder appearing after one of these is rejected with unsafe_template_context.
function scanShellTemplate(src, onPlaceholder) {
  let out = '';
  let quote = ''; // '', "'", '"'
  let escaped = false;
  let atWordStart = true;
  let stickyUnsafe = '';

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];

    // Check for template placeholder {{...}} (when not backslash-escaped)
    if (!escaped && ch === '{' && src[i + 1] === '{') {
      const close = src.indexOf('}}', i + 2);
      if (close !== -1) {
        const inner = src.slice(i + 2, close);
        out += onPlaceholder({ inner, quote, stickyUnsafe });
        atWordStart = false;
        i = close + 1;
        continue;
      }
    }

    if (quote === "'") {
      if (ch === "'") quote = '';
      atWordStart = false;
      out += ch;
      continue;
    }

    if (escaped) {
      escaped = false;
      if (ch === '\r' && src[i + 1] === '\n') {
        // Line continuation \\\r\n: treat next char as word-start (fail-closed for \\\r\n# comments)
        atWordStart = true;
        out += '\r\n';
        i++;
        continue;
      }
      if (ch === '\n') {
        // Line continuation \\\n: fail-closed so \\\n# triggers comment guard
        atWordStart = true;
      } else {
        atWordStart = false;
      }
      out += ch;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      out += ch;
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = '';
      } else if (ch === '`') {
        if (!stickyUnsafe) stickyUnsafe = 'backtick';
      } else if (ch === '$' && src[i + 1] === '(') {
        if (!stickyUnsafe) stickyUnsafe = 'command substitution';
        out += '$(';
        i++;
        continue;
      }
      atWordStart = false;
      out += ch;
      continue;
    }

    // Unquoted state
    if (ch === '#' && atWordStart) {
      if (!stickyUnsafe) stickyUnsafe = 'shell comment (#)';
      out += ch;
      continue;
    }
    if (ch === '<' && src[i + 1] === '<') {
      if (src[i + 2] === '<') {
        // Here-string <<<: consume all 3 chars so index i+1 is not re-read as << heredoc
        out += '<<<';
        atWordStart = true;
        i += 2;
        continue;
      }
      if (!stickyUnsafe) stickyUnsafe = '<< heredoc';
      out += '<<';
      atWordStart = true;
      i++;
      continue;
    }
    if (ch === '$' && src[i + 1] === "'") {
      if (!stickyUnsafe) stickyUnsafe = "$'...' ANSI-C quote";
      out += "$'";
      atWordStart = false;
      i++;
      continue;
    }
    if (ch === '$' && src[i + 1] === '(') {
      if (!stickyUnsafe) stickyUnsafe = 'command substitution';
      out += '$(';
      atWordStart = true;
      i++;
      continue;
    }
    if (ch === '`') {
      if (!stickyUnsafe) stickyUnsafe = 'backtick';
      atWordStart = true;
      out += ch;
      continue;
    }
    if (ch === "'") {
      quote = "'";
      atWordStart = false;
    } else if (ch === '"') {
      quote = '"';
      atWordStart = false;
    } else if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === ';' || ch === '&' || ch === '|' || ch === '(' || ch === ')' || ch === '<' || ch === '>') {
      atWordStart = true;
    } else {
      atWordStart = false;
    }
    out += ch;
  }

  return out;
}

function assertSafeShellContext(state, key) {
  if (state.stickyUnsafe) {
    throw Object.assign(
      new Error(`Template placeholder {{${key}}} after ${state.stickyUnsafe} is not allowed; use WF_* environment variables or WF_STEP_*_OUT_FILE instead`),
      { code: 'unsafe_template_context' },
    );
  }
}

function validateShellTemplateContext(cmd, where) {
  if (!cmd) return;
  try {
    scanShellTemplate(cmd, (state) => {
      assertSafeShellContext(state, state.inner.trim());
      return '';
    });
  } catch (err) {
    throw bad(`${where}: ${(err && err.message) || err}`);
  }
}

function validateWorkflowTemplates(steps, inputs) {
  const inputKeys = new Set((inputs || []).map((i) => i.key));
  const prevStepIds = new Set();
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const where = `step ${i + 1} (${st.id})`;
    if (st.kind === 'cmd') {
      validateTemplateText(st.cmd, { inputKeys, prevStepIds, where: `${where}.cmd` });
      validateShellTemplateContext(st.cmd, `${where}.cmd`);
    } else if (st.kind === 'sh_batch') {
      for (let j = 0; j < (st.jobs || []).length; j++) {
        const jw = `${where}.jobs[${j + 1}].cmd`;
        validateTemplateText(st.jobs[j].cmd, { inputKeys, prevStepIds, where: jw });
        validateShellTemplateContext(st.jobs[j].cmd, jw);
      }
    } else if (st.kind === 'sh_probe') {
      validateTemplateText(st.target, { inputKeys, prevStepIds, where: `${where}.target` });
    } else if (st.kind === 'agent' || st.kind === 'review') {
      validateTemplateText(st.prompt, { inputKeys, prevStepIds, where: `${where}.prompt` });
    } else if (st.kind === 'gate') {
      if (st.prompt) validateTemplateText(st.prompt, { inputKeys, prevStepIds, where: `${where}.prompt` });
    } else if (st.kind === 'wait' && st.waitKind === 'ci') {
      if (st.ref) validateTemplateText(st.ref, { inputKeys, prevStepIds, where: `${where}.ref` });
      if (st.workflow) validateTemplateText(st.workflow, { inputKeys, prevStepIds, where: `${where}.workflow` });
    }
    prevStepIds.add(st.id);
  }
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
  validateWorkflowTemplates(steps, inputs);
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

// POSIX-safe bare token pattern: no leading '-' (prevents option injection like --force)
// and only safe path/identifier characters without spaces or shell metacharacters.
export const SAFE_BARE = /^[A-Za-z0-9._/:@+][A-Za-z0-9._/:@+-]*$/;

export function shellQuoteValue(val, surroundQuote = '') {
  const s = String(val == null ? '' : val);
  if (s.includes('\0')) {
    throw Object.assign(new Error('Template value contains NUL byte'), { code: 'unsafe_template_value' });
  }
  if (!s) return surroundQuote ? '' : "''";
  if (surroundQuote === "'") return s.replace(/'/g, "'\\''");
  if (surroundQuote === '"') return s.replace(/([\\"$`])/g, '\\$1');
  if (SAFE_BARE.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

// Build bounded WF_* environment variables for crunch-sh cmd / sh_batch steps so commands can
// read values safely without exceeding Windows' 32,767-char environment block limit.
// Full step outputs are also exposed via WF_STEP_<ID>_OUT_FILE when a scratch file map is provided.
export function buildWorkflowEnv(ctx = {}, { maxValueChars = WF_ENV_VALUE_MAX, maxTotalChars = WF_ENV_TOTAL_MAX, stepOutFiles = null } = {}) {
  const env = {};
  let remaining = Math.max(0, Number(maxTotalChars) || WF_ENV_TOTAL_MAX);
  const put = (name, raw, cap = maxValueChars) => {
    const overhead = name.length + 2; // NAME=value\0
    if (remaining <= overhead) return;
    const allowed = Math.min(cap, remaining - overhead);
    const val = String(raw ?? '').slice(0, allowed);
    env[name] = val;
    remaining -= overhead + val.length;
  };

  // Prioritize short metadata and full-output file paths first so large inline values never crowd them out.
  put('WF_BRANCH', ctx.branch, 256);
  put('WF_FOLDER', ctx.folder, 1024);
  if (stepOutFiles && typeof stepOutFiles === 'object') {
    for (const [id, filePath] of Object.entries(stepOutFiles)) {
      if (!STEP_ID.test(id) || !filePath) continue;
      const name = `WF_STEP_${id.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}_OUT_FILE`;
      put(name, filePath, 1024);
    }
  }
  put('WF_OBJECTIVE', ctx.objective, maxValueChars);
  if (ctx.inputs && typeof ctx.inputs === 'object') {
    for (const [k, v] of Object.entries(ctx.inputs)) {
      if (!INPUT_KEY.test(k)) continue;
      const name = `WF_INPUT_${k.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}`;
      put(name, v, maxValueChars);
    }
  }
  if (ctx.steps && typeof ctx.steps === 'object') {
    for (const [id, entry] of Object.entries(ctx.steps)) {
      if (!STEP_ID.test(id)) continue;
      const name = `WF_STEP_${id.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}_OUT`;
      const out = typeof entry === 'string' ? entry : String((entry && entry.out) ?? '');
      put(name, out, maxValueChars);
    }
  }
  return env;
}

// Expand {{objective}}, {{branch}}, {{folder}}, {{input.<key>}}, {{steps.<id>.out}}.
// When shellQuote or strictBare is true, tracks quote/escape/command-substitution/comment/heredoc state
// from index 0 so placeholders are safely escaped or rejected.
export function renderTemplate(template, ctx = {}, { shellQuote = false, strictBare = false, preserveSteps = false } = {}) {
  const src = String(template == null ? '' : template);
  const lookup = (expr) => {
    const key = expr.trim();
    if (!key || expr.includes('{') || expr.includes('}')) {
      return { key, val: '', raw: false, malformed: true };
    }
    if (key === 'objective') return { key, val: String(ctx.objective ?? ''), raw: false };
    if (key === 'branch') return { key, val: String(ctx.branch ?? ''), raw: false };
    if (key === 'folder') return { key, val: String(ctx.folder ?? ''), raw: false };
    if (key.startsWith('input.')) {
      const k = key.slice('input.'.length);
      return { key, val: ctx.inputs && Object.prototype.hasOwnProperty.call(ctx.inputs, k) ? String(ctx.inputs[k] ?? '') : '', raw: false };
    }
    const sm = /^steps\.([a-z0-9][a-z0-9_-]{0,23})\.out$/.exec(key);
    if (sm) {
      const entry = ctx.steps && ctx.steps[sm[1]];
      if (entry == null) return preserveSteps ? { key, val: `{{${key}}}`, raw: true } : { key, val: '', raw: false };
      return { key, val: typeof entry === 'string' ? entry : String(entry.out ?? ''), raw: false };
    }
    return { key, val: '', raw: false };
  };

  if (!shellQuote && !strictBare) {
    let out = '';
    let pos = 0;
    while (pos < src.length) {
      const open = src.indexOf('{{', pos);
      if (open === -1) {
        out += src.slice(pos);
        break;
      }
      const close = src.indexOf('}}', open + 2);
      if (close === -1) {
        out += src.slice(pos);
        break;
      }
      out += src.slice(pos, open);
      out += lookup(src.slice(open + 2, close)).val;
      pos = close + 2;
    }
    return out;
  }

  if (strictBare && /%WF_/i.test(src)) {
    throw Object.assign(
      new Error('Command references %WF_* environment variables, which are disabled in the fallback shell. Install the Crunch Sh extension (OPTIONS → EXTENSIONS) to use WF_* variables safely.'),
      { code: 'unsafe_template_context' },
    );
  }

  return scanShellTemplate(src, (state) => {
    const hit = lookup(state.inner);
    if (hit.malformed) {
      throw Object.assign(new Error(`Malformed template placeholder "{{${state.inner}}}"`), { code: 'unsafe_template_value' });
    }
    if (hit.raw) return hit.val;
    if (hit.val.includes('\0')) {
      throw Object.assign(new Error(`Unsafe NUL byte in template value for {{${hit.key}}}`), { code: 'unsafe_template_value' });
    }
    if (strictBare) {
      if (!SAFE_BARE.test(hit.val)) {
        throw Object.assign(
          new Error(`Unsafe template value for {{${hit.key}}} in fallback shell (must match SAFE_BARE without leading '-'). Install the Crunch Sh extension (OPTIONS → EXTENSIONS) to pass arbitrary values safely.`),
          { code: 'unsafe_template_value' },
        );
      }
      return hit.val;
    }
    assertSafeShellContext(state, hit.key);
    if (state.quote === '' && hit.val.startsWith('-')) {
      throw Object.assign(
        new Error(`Unsafe template value for {{${hit.key}}} starting with '-' in unquoted shell position (risk of option injection); place it after '--' or read from WF_* env vars`),
        { code: 'unsafe_template_value' },
      );
    }
    return shellQuoteValue(hit.val, state.quote);
  });
}
