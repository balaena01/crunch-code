// GUILD → WORKFLOWS (Issue #8: moved from guild.js as it was): the list, the editor (form and JSON), the check before
// SAVE (checkWorkflow), the preview, save and delete. guild.js adds these methods to Guild with
// mixin(Guild, GuildWorkflows): `this` is the Guild.
// The small helpers and constants shared with the other tabs come from guild-common.js (this file never imports
// guild.js); the three below are used by WORKFLOWS only (Issue #8, stage G1b: moved from guild.js as they were).
import { api } from './api.js';
import { t } from './i18n.js';
import { API, PROFILE_ID, clone, h, select, field, iconBtn, typeLabel } from './guild-common.js';
import { isPipelineWorkflow, stepKindLabel, stepFlowLabel, workflowRequiresSh, pipelineFlowText, renderDryRunPreview } from './workflow-ui.js';

const PIPE_STEP_ID = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const PIPE_KINDS = ['cmd', 'sh_batch', 'sh_probe', 'agent', 'review', 'lab', 'gate', 'wait'];
const GM_WF_FOLDER_KEY = 'crunch.gm.workflowsFolder';
const normPath = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase();
const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p || '');
const isSpecialSession = (s) => !s || !s.workspace || s.kind === 'gm' || s.kind === 'skill' || s.kind === 'character';
const safeLocalGet = (k) => {
  try {
    return localStorage.getItem(k) || '';
  } catch {
    return '';
  }
};

function computePipelineRequires(steps) {
  const req = [];
  if ((steps || []).some((s) => s && (s.kind === 'sh_batch' || s.kind === 'sh_probe'))) req.push('crunch-sh');
  return req;
}

function defaultPipelineStep(kind, id) {
  if (kind === 'lab') return { id, title: stepKindLabel(kind), kind, track: 'audit', goal: '{{objective}}', evaluator: {}, scope: {} };
  if (kind === 'sh_batch') return { id, title: 'Parallel batch', kind: 'sh_batch', mode: 'allSettled', jobs: [{ id: 'j1', cmd: 'echo ok' }] };
  if (kind === 'sh_probe') return { id, title: 'Probe endpoint', kind: 'sh_probe', target: 'http://127.0.0.1:3000', method: 'GET' };
  if (kind === 'agent') return { id, title: 'AI step', kind: 'agent', prompt: 'Summarize changes for {{objective}}', permission: 'inherit' };
  if (kind === 'review') return { id, title: 'Code review', kind: 'review', prompt: 'Audit the diff and verify edge cases.', onBlocker: 'gate', timeoutSec: 300 };
  if (kind === 'gate') return { id, title: 'Approval gate', kind: 'gate', mode: 'confirm', always: false, prompt: 'Confirm continuing?' };
  if (kind === 'wait') return { id, title: 'Wait', kind: 'wait', waitKind: 'timer', seconds: 10 };
  return { id, title: 'Run command', kind: 'cmd', cmd: 'echo ok' };
}

function cleanPipelineForApi(raw) {
  const c = stripWf(raw);
  const steps = (Array.isArray(c.steps) ? c.steps : []).map((st) => {
    if (!st || typeof st !== 'object') return st;
    const base = { id: String(st.id || '').trim(), title: String(st.title || '').trim() || String(st.id || '').trim(), kind: st.kind || 'cmd' };
    if (st.continueOnFail === true) base.continueOnFail = true;
    const optNum = (v) => {
      if (v == null || v === '') return null;
      const n = Number(v);
      return Number.isInteger(n) ? n : null;
    };
    if (base.kind === 'cmd') {
      base.cmd = String(st.cmd || '').trim();
      if (String(st.cwd || '').trim()) base.cwd = String(st.cwd).trim();
      const ts = optNum(st.timeoutSec);
      if (ts != null) base.timeoutSec = ts;
      if (st.digest === true) base.digest = true;
    } else if (base.kind === 'sh_batch') {
      if (st.mode === 'failFast' || st.mode === 'allSettled') base.mode = st.mode;
      if (String(st.cwd || '').trim()) base.cwd = String(st.cwd).trim();
      const ts = optNum(st.timeoutSec);
      if (ts != null) base.timeoutSec = ts;
      base.jobs = (Array.isArray(st.jobs) ? st.jobs : []).map((j) => {
        const out = { cmd: String((j && j.cmd) || '').trim() };
        if (j && String(j.id || '').trim()) out.id = String(j.id).trim();
        if (j && Array.isArray(j.after) && j.after.length) out.after = j.after.map((x) => String(x || '').trim()).filter(Boolean);
        if (j && Array.isArray(j.after_any) && j.after_any.length) out.after_any = j.after_any.map((x) => String(x || '').trim()).filter(Boolean);
        return out;
      });
    } else if (base.kind === 'sh_probe') {
      base.target = String(st.target || '').trim();
      if (st.tcp === true) base.tcp = true;
      else if (st.method === 'HEAD' || st.method === 'GET') base.method = st.method;
      if (st.wait === true) base.wait = true;
      else {
        const wn = optNum(st.wait);
        if (wn != null && wn > 0) base.wait = wn;
      }
      const ts = optNum(st.timeoutSec);
      if (ts != null) base.timeoutSec = ts;
    } else if (base.kind === 'agent') {
      base.prompt = String(st.prompt || '').trim();
      if (String(st.modelRef || '').trim()) base.modelRef = String(st.modelRef).trim();
      if (st.permission && st.permission !== 'inherit') base.permission = st.permission;
      if (String(st.titlePrefix || '').trim()) base.titlePrefix = String(st.titlePrefix).trim();
    } else if (base.kind === 'lab') {
      for (const k of ['track', 'goal', 'models', 'scope', 'evaluator', 'maxGenerations', 'branchWidth', 'timeLimitMin', 'maxTotalBranches', 'stagnationLimit', 'always', 'adopt', 'fromStep']) {
        if (st[k] !== undefined) base[k] = st[k];
      }
    } else if (base.kind === 'review') {
      base.prompt = String(st.prompt || '').trim();
      if (String(st.modelRef || '').trim()) base.modelRef = String(st.modelRef).trim();
      const ts = optNum(st.timeoutSec);
      if (ts != null) base.timeoutSec = ts;
      for (const k of ['onBlocker', 'maxRounds', 'fixPrompt', 'fixModelRef', 'fixPermission', 'onBlockerFallback']) {
        if (st[k] !== undefined) base[k] = st[k];
      }
    } else if (base.kind === 'gate') {
      base.mode = st.mode === 'choice' ? 'choice' : 'confirm';
      if (String(st.prompt || '').trim()) base.prompt = String(st.prompt).trim();
      if (st.always === true) base.always = true;
      if (base.mode === 'choice' && Array.isArray(st.options)) {
        base.options = st.options.map((o) => String(o || '').trim()).filter(Boolean);
      }
    } else if (base.kind === 'wait') {
      base.waitKind = st.waitKind === 'ci' ? 'ci' : 'timer';
      if (base.waitKind === 'timer') {
        const sec = optNum(st.seconds);
        if (sec != null) base.seconds = sec;
      } else {
        if (String(st.ref || '').trim()) base.ref = String(st.ref).trim();
        if (String(st.workflow || '').trim()) base.workflow = String(st.workflow).trim();
        const tm = optNum(st.timeoutMin);
        if (tm != null) base.timeoutMin = tm;
      }
    }
    return base;
  });
  const inputs = (Array.isArray(c.inputs) ? c.inputs : []).map((inp) => {
    const out = { key: String((inp && inp.key) || '').trim() };
    if (inp && String(inp.label || '').trim()) out.label = String(inp.label).trim();
    if (inp && inp.default != null && String(inp.default) !== '') out.default = String(inp.default);
    if (inp && inp.required === true) out.required = true;
    return out;
  });
  return {
    v: 1,
    kind: 'pipeline',
    id: String(c.id || '').trim(),
    title: String(c.title || '').trim(),
    description: String(c.description || ''),
    inputs,
    steps,
    requires: computePipelineRequires(steps),
  };
}

function checkPipelineWorkflow(wf, { idProblem }) {
  const errors = [];
  if (!wf || typeof wf !== 'object' || Array.isArray(wf)) return { errors: [t('guild.wf.err.shape')], warnings: [] };
  const idp = idProblem && idProblem(wf.id);
  if (idp) errors.push(idp);
  if (!String(wf.title || '').trim()) errors.push(t('guild.wf.err.title'));
  const seenInputs = new Set();
  (Array.isArray(wf.inputs) ? wf.inputs : []).forEach((inp, idx) => {
    const k = String((inp && inp.key) || '').trim();
    if (!PIPE_STEP_ID.test(k) || seenInputs.has(k)) errors.push(t('guild.wf.pipeline.err.inputKey', { n: idx + 1 }));
    else seenInputs.add(k);
  });
  if (!Array.isArray(wf.steps) || !wf.steps.length) {
    errors.push(t('guild.wf.pipeline.err.steps'));
    return { errors, warnings: [] };
  }
  const seenSteps = new Set();
  wf.steps.forEach((st, idx) => {
    const sid = String((st && st.id) || '').trim();
    if (!PIPE_STEP_ID.test(sid) || seenSteps.has(sid)) errors.push(t('guild.wf.pipeline.err.stepId', { n: idx + 1 }));
    else seenSteps.add(sid);
    const label = sid || `#${idx + 1}`;
    if (!st || typeof st !== 'object') return;
    if (st.kind === 'cmd' && !String(st.cmd || '').trim()) errors.push(t('guild.wf.pipeline.err.cmd', { id: label }));
    if (st.kind === 'sh_batch' && (!Array.isArray(st.jobs) || !st.jobs.length || st.jobs.some((j) => !j || !String(j.cmd || '').trim()))) {
      errors.push(t('guild.wf.pipeline.err.jobs', { id: label }));
    }
    if (st.kind === 'sh_probe' && !String(st.target || '').trim()) errors.push(t('guild.wf.pipeline.err.target', { id: label }));
    if (st.kind === 'lab') {
      if (st.fromStep && !wf.steps.slice(0, idx).some((s) => s?.kind === 'lab' && s.track === 'optimize' && s.id === st.fromStep)) {
        errors.push(t('wf.lab.invalidSource', { id: label }));
      }
      if (st.track === 'optimize' && !String(st.evaluator?.bench || '').trim()) errors.push(t('wf.lab.needBench', { id: label }));
      if ([st.evaluator?.test, st.evaluator?.bench].some((v) => String(v || '').includes('{{'))) errors.push(t('wf.lab.invalidCommand', { id: label }));
    }
    if ((st.kind === 'agent' || st.kind === 'review') && !String(st.prompt || '').trim()) errors.push(t('guild.wf.pipeline.err.prompt', { id: label }));
    if (st.kind === 'gate' && st.mode === 'choice') {
      const opts = (Array.isArray(st.options) ? st.options : []).map((o) => String(o || '').trim()).filter(Boolean);
      if (new Set(opts).size < 2) errors.push(t('guild.wf.pipeline.err.choiceOpts', { id: label }));
    }
    if (st.kind === 'wait' && st.waitKind === 'timer') {
      const sec = Number(st.seconds);
      if (!Number.isInteger(sec) || sec < 1) errors.push(t('guild.wf.pipeline.err.timerSec', { id: label }));
    }
  });
  return { errors: [...new Set(errors)], warnings: [] };
}

// the same rules as server/orchestrator/store.js + catalog.js, like the others in guild-common.js
export const WORKFLOW_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const KEY_ID = /^[a-z0-9][a-z0-9_-]{0,15}$/;
export const PHASE_COLORS = ['#4fd8ff', '#ffb347', '#4fffb0', '#ff4fa3', '#a37bff', '#ffe14f', '#ff8a3d', '#7cf27c'];

const stripWf = (w) => {
  const c = clone(w) || {};
  delete c.source;
  delete c.readOnly;
  delete c.file;
  return c;
};
const isFormable = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.phases) && v.phases.every((ph) => ph && typeof ph === 'object' && Array.isArray(ph.tasks) && ph.tasks.every((tk) => tk && typeof tk === 'object'));
const allTasks = (wf) => (wf && Array.isArray(wf.phases) ? wf.phases.flatMap((ph) => (ph && Array.isArray(ph.tasks) ? ph.tasks : [])) : []);
const countOf = (tk) => (Number.isInteger(tk && tk.count) ? tk.count : 1);
const move = (list, i, dir) => {
  const j = i + dir;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
};

// workflow check: errors block SAVE, warnings are only shown
function checkWorkflow(wf, { typeIds, profileIds, idProblem }) {
  const errors = [];
  const warnings = [];
  if (!wf || typeof wf !== 'object' || Array.isArray(wf)) return { errors: [t('guild.wf.err.shape')], warnings };
  const idp = idProblem && idProblem(wf.id);
  if (idp) errors.push(idp);
  if (!String(wf.title || '').trim()) errors.push(t('guild.wf.err.title'));
  if (!Array.isArray(wf.phases) || !wf.phases.length) return { errors: [...errors, t('guild.wf.err.phases')], warnings };
  if (wf.phases.length > 8) errors.push(t('guild.wf.err.phasesMax'));
  const keys = new Map(); // key → phase index
  const phaseIds = new Set();
  let total = 0;
  wf.phases.forEach((ph, pi) => {
    if (!ph || typeof ph !== 'object') return errors.push(t('guild.wf.err.phaseShape', { n: pi + 1 }));
    const pname = ph.title || ph.id || `#${pi + 1}`;
    if (!KEY_ID.test(String(ph.id || ''))) errors.push(t('guild.wf.err.phaseId', { phase: pname }));
    else if (phaseIds.has(ph.id)) errors.push(t('guild.wf.err.phaseDup', { id: ph.id }));
    phaseIds.add(ph.id);
    if (!Array.isArray(ph.tasks) || !ph.tasks.length) return errors.push(t('guild.wf.err.noTasks', { phase: pname }));
    if (ph.tasks.length > 8) errors.push(t('guild.wf.err.tasksMax', { phase: pname }));
    ph.tasks.forEach((tk, ti) => {
      if (!tk || typeof tk !== 'object') return errors.push(t('guild.wf.err.taskShape', { phase: pname, n: ti + 1 }));
      const key = String(tk.key || '');
      if (!KEY_ID.test(key)) errors.push(t('guild.wf.err.key', { phase: pname, n: ti + 1 }));
      else if (keys.has(key)) errors.push(t('guild.wf.err.keyDup', { key }));
      else keys.set(key, pi);
      if (!typeIds.has(tk.type)) errors.push(t('guild.wf.err.type', { key: key || '?', type: tk.type == null ? '—' : String(tk.type) }));
      if (tk.count != null && !(Number.isInteger(tk.count) && tk.count >= 1 && tk.count <= 4)) errors.push(t('guild.wf.err.count', { key: key || '?' }));
      total += Number.isInteger(tk.count) ? tk.count : 1;
      if (tk.profile != null && tk.profile !== '' && !PROFILE_ID.test(String(tk.profile))) errors.push(t('guild.wf.err.profile', { key: key || '?' }));
      else if (tk.profile && profileIds && !profileIds.has(tk.profile)) warnings.push(t('guild.wf.warn.profile', { key: key || '?', profile: tk.profile }));
      if (tk.spec != null && typeof tk.spec !== 'string') errors.push(t('guild.wf.err.spec', { key: key || '?' }));
      if (tk.dependsOn != null && !Array.isArray(tk.dependsOn)) errors.push(t('guild.wf.err.depsShape', { key: key || '?' }));
    });
  });
  if (total > 12) errors.push(t('guild.wf.err.total', { n: total }));
  // dependencies: known keys, never itself, no loops (empty dependsOn = the whole previous phase)
  const deps = new Map();
  wf.phases.forEach((ph, pi) => {
    for (const tk of (ph && Array.isArray(ph.tasks) ? ph.tasks : []).filter((x) => x && x.key)) {
      let list = [];
      if (Array.isArray(tk.dependsOn)) {
        for (const dk of tk.dependsOn) {
          if (dk === tk.key) errors.push(t('guild.wf.err.depSelf', { key: tk.key }));
          else if (!keys.has(dk)) errors.push(t('guild.wf.err.dep', { key: tk.key, dep: String(dk) }));
          else {
            list.push(dk);
            if (keys.get(dk) > pi) warnings.push(t('guild.wf.warn.depLater', { key: tk.key, dep: dk }));
          }
        }
      } else if (pi > 0) list = allTasks({ phases: [wf.phases[pi - 1]] }).map((x) => x.key).filter(Boolean);
      deps.set(tk.key, list);
    }
  });
  const state = new Map();
  let loop = null;
  const visit = (k, path) => {
    if (loop || state.get(k) === 2) return;
    if (state.get(k) === 1) {
      loop = [...path.slice(path.indexOf(k)), k];
      return;
    }
    state.set(k, 1);
    for (const d of deps.get(k) || []) visit(d, [...path, k]);
    state.set(k, 2);
  };
  for (const k of deps.keys()) visit(k, []);
  if (loop) errors.push(t('guild.wf.err.loop', { path: loop.join(' → ') }));
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] };
}

export class GuildWorkflows {
  // ════════════════════════════════════════════════════════════════════
  // WORKFLOWS
  // ════════════════════════════════════════════════════════════════════
  serverWorkflows() {
    return (this.cache.workflows && this.cache.workflows.workflows) || [];
  }

  shAvailable() {
    return !(this.cache.workflows && this.cache.workflows.shAvailable === false);
  }

  flowIcons(wf) {
    if (isPipelineWorkflow(wf)) return pipelineFlowText(wf);
    const phases = wf && Array.isArray(wf.phases) ? wf.phases : [];
    return phases
      .filter((ph) => ph && typeof ph === 'object')
      .map((ph) => (Array.isArray(ph.tasks) ? ph.tasks : []).map((tk) => `${this.typeOf(tk && tk.type).icon}${countOf(tk) > 1 ? `×${countOf(tk)}` : ''}`).join(''))
      .join(' › ');
  }

  flowStrip(wf) {
    const out = [];
    const arrow = () => h('span.gd-flow-arrow', '➜');
    if (isPipelineWorkflow(wf)) {
      const steps = Array.isArray(wf.steps) ? wf.steps : [];
      steps.forEach((st, i) => {
        if (!st || typeof st !== 'object') return;
        if (out.length) out.push(arrow());
        out.push(
          h(
            'div.gd-flow-ph.pipe',
            { style: { '--i': i } },
            h('span.wfr-kind', { class: `k-${st.kind || 'cmd'}` }, stepFlowLabel(st)),
            h('small.gd-pipe-flow-t', { title: st.title || st.id }, st.title || st.id || `#${i + 1}`),
          ),
        );
      });
      return out;
    }
    const phases = wf && Array.isArray(wf.phases) ? wf.phases : [];
    phases.forEach((ph, i) => {
      if (!ph || typeof ph !== 'object') return;
      if (out.length) out.push(arrow());
      const tasks = (Array.isArray(ph.tasks) ? ph.tasks : []).filter((x) => x && typeof x === 'object');
      out.push(
        h(
          'div.gd-flow-ph',
          { style: { '--pc': PHASE_COLORS[i % PHASE_COLORS.length], '--i': i } },
          h('b', ph.title || ph.id || `#${i + 1}`),
          h(
            'div',
            tasks.map((tk) => {
              const tp = this.typeOf(tk.type);
              return h('span.gd-flow-t', { style: { '--c': tp.color || '#8f84b8' }, title: `${tk.key || '?'} · ${typeLabel(tp)}${tk.profile ? ` · ${tk.profile}` : ''}` }, tp.icon || '❔', countOf(tk) > 1 ? h('small', `×${countOf(tk)}`) : null);
            }),
          ),
        ),
      );
    });
    // the engine always adds these two at the end
    out.push(arrow(), h('div.gd-flow-ph.auto', { title: t('guild.wf.autoHelp') }, h('b', t('guild.wf.autoReview')), h('div', h('span.gd-flow-t', '⚖'))), arrow(), h('div.gd-flow-ph.auto', { title: t('guild.wf.autoHelp') }, h('b', t('guild.wf.autoMerge')), h('div', h('span.gd-flow-t', '⛙'))));
    return out;
  }

  wfCheck(key) {
    const d = this.drafts[key];
    if (!d) return { errors: [], warnings: [] };
    const txt = this.ui.wfMode[key] === 'json' ? this.ui.wfJson[key] : null;
    if (txt != null) {
      try {
        JSON.parse(txt);
      } catch (err) {
        return { errors: [t('guild.wf.err.json', { error: err.message })], warnings: [] };
      }
    }
    const server = this.serverWorkflows();
    const others = Object.keys(this.drafts).filter((k) => k !== key && k.startsWith('wf:new'));
    // a new one's full id: "project:<id>" when it goes into this repository
    const full = (dr) => `${dr.dest === 'project' ? 'project:' : ''}${dr.value && dr.value.id}`;
    const idProblem = (id) => {
      if (!d.isNew) {
        const orig = String(d.origId || '');
        const bareOrig = orig.startsWith('project:') ? orig.slice('project:'.length) : orig;
        return id !== orig && id !== bareOrig ? t('guild.wf.err.idChanged', { id: d.origId }) : null;
      }
      if (!WORKFLOW_ID.test(String(id || ''))) return t('guild.wf.err.id');
      if (server.some((w) => w.id === full(d)) || others.some((k) => full(this.drafts[k]) === full(d))) return t('guild.wf.err.idTaken', { id });
      return null;
    };
    if (isPipelineWorkflow(d.value)) {
      return checkPipelineWorkflow(d.value, { idProblem });
    }
    return checkWorkflow(d.value, {
      typeIds: new Set(this.types().map((x) => x.id)),
      profileIds: this.savedProfiles().length ? new Set(this.savedProfiles().map((p) => p.id)) : null,
      idProblem,
    });
  }

  // "2 phases · 4 tasks" (RAID) or "5 steps" (pipeline)
  wfCounts(wf) {
    if (isPipelineWorkflow(wf)) {
      const n = wf && Array.isArray(wf.steps) ? wf.steps.length : 0;
      return t('guild.wf.stepCount', { n });
    }
    const phases = wf && Array.isArray(wf.phases) ? wf.phases.length : 0;
    return t('guild.wf.counts', { p: phases, n: allTasks(wf).reduce((s, x) => s + countOf(x), 0) });
  }

  // where a workflow's file is, in words (the full path is the tooltip)
  wfWhere(id, source) {
    const bare = String(id || '').replace(/^project:/, '') || '…';
    return source === 'project' ? t('guild.wf.whereProject', { file: `.crunch-code/workflows/${bare}.json` }) : t('guild.wf.whereGlobal', { file: `orchestrator/workflows/${bare}.json` });
  }

  // Selected workspace folder for GUILD -> WORKFLOWS (never falls back to GameMaster's internal folder)
  wfWorkspace() {
    if (this.ui.wfFolder) return this.ui.wfFolder;
    const s = this.getSession() || {};
    return isSpecialSession(s) ? '' : s.workspace;
  }

  // Load registered workspaces + active non-GM session folders and resolve default folder (especially on GM tab)
  ensureWfFolders() {
    if (this.demo) return;
    const s = this.getSession() || {};
    const sid = s.id || '';
    if (this.ui.wfLastSessionId !== sid) {
      this.ui.wfLastSessionId = sid;
      this.ui.wfUserPicked = false;
      this.ui.wfFolder = isSpecialSession(s) ? '' : s.workspace;
    }
    if (this.cache._wfFolders || this.cache._wfFoldersLoading) return;
    this.cache._wfFoldersLoading = true;
    const gen = this.gen;
    Promise.all([api('GET', '/api/workspaces').catch(() => null), api('GET', '/api/sessions').catch(() => null)])
      .then(async ([wsRes, sesRes]) => {
        if (gen !== this.gen) return;
        const folders = [];
        const seen = new Set();
        const addFolder = (item) => {
          if (!item || !item.path) return;
          const k = normPath(item.path);
          if (!k || seen.has(k)) return;
          seen.add(k);
          folders.push({
            path: item.path,
            name: item.name || baseName(item.path),
            branch: item.branch || '',
            isDefault: !!item.isDefault,
          });
        };
        for (const w of (wsRes && Array.isArray(wsRes.list) ? wsRes.list : [])) addFolder(w);
        const activeSessionWorkspaces = [];
        const sessions = sesRes && Array.isArray(sesRes.sessions) ? sesRes.sessions : [];
        for (const ses of sessions) {
          if (!ses || ses.archived || isSpecialSession(ses)) continue;
          activeSessionWorkspaces.push(ses.workspace);
          addFolder({ path: ses.workspace, name: baseName(ses.workspace), branch: ses.branch || '' });
        }
        if (!isSpecialSession(s)) {
          addFolder({ path: s.workspace, name: baseName(s.workspace), branch: s.branch || '' });
        }

        const findIn = (p) => {
          if (!p) return '';
          const hit = folders.find((f) => normPath(f.path) === normPath(p));
          return hit ? hit.path : '';
        };
        let target = '';
        if (!isSpecialSession(s)) {
          target = (this.ui.wfUserPicked && findIn(this.ui.wfFolder)) || findIn(s.workspace) || s.workspace;
        } else {
          target =
            (this.ui.wfUserPicked && findIn(this.ui.wfFolder)) ||
            findIn(safeLocalGet(GM_WF_FOLDER_KEY)) ||
            findIn(this.ui.wfFolder) ||
            findIn(wsRes && wsRes.last) ||
            findIn(activeSessionWorkspaces[0]) ||
            (folders.find((f) => f.isDefault) || folders[0] || {}).path ||
            '';
        }

        this.cache._wfFolders = folders;
        this.cache._wfFoldersLoading = false;
        this.ui.wfFolder = target;

        const loadedFor = this.cache._wfLoadedFolder !== undefined ? this.cache._wfLoadedFolder : s.workspace || '';
        if (normPath(target) !== normPath(loadedFor)) {
          await this.loadWorkflowsForFolder(target, gen);
        } else {
          this.cache._wfLoadedFolder = target;
          if (gen === this.gen && this.isOpen && this.tab === 'workflows') this.rerender();
        }
      })
      .catch(() => {
        this.cache._wfFoldersLoading = false;
      });
  }

  async loadWorkflowsForFolder(folder, gen) {
    const seq = (this._wfFolderSeq = (this._wfFolderSeq || 0) + 1);
    const url = `${API}/workflows${folder ? `?workspace=${encodeURIComponent(folder)}` : ''}`;
    const fresh = await api('GET', url);
    if (seq !== this._wfFolderSeq) return;
    if (gen != null && gen !== this.gen) return;
    for (const k of Object.keys(this.drafts)) {
      if (k.startsWith('wf:project:') && !this.isDirty(k)) delete this.drafts[k];
    }
    this.cache.workflows = fresh && Array.isArray(fresh.workflows) ? fresh : { workflows: [] };
    this.cache._wfLoadedFolder = folder || '';
    if (this.isOpen && this.tab === 'workflows') this.rerender();
  }

  selectWfFolder(nextPath) {
    const s = this.getSession() || {};
    this.ui.wfFolder = nextPath || '';
    this.ui.wfUserPicked = true;
    if (s.kind === 'gm' && nextPath) {
      try {
        localStorage.setItem(GM_WF_FOLDER_KEY, nextPath);
      } catch {
        /* ignore storage errors */
      }
    }
    this.tick();
    this.loadWorkflowsForFolder(this.ui.wfFolder, this.gen).catch((err) => this.toast(err.message, '#ff5f87'));
  }

  renderWorkflows() {
    this.ensureWfFolders();
    const items = this.serverWorkflows().map((w) => ({ key: `wf:${w.id}`, wf: w, ro: !!w.readOnly, source: w.source === 'project' ? 'project' : 'global', file: w.file || '' }));
    for (const k of Object.keys(this.drafts)) if (k.startsWith('wf:new')) items.push({ key: k, wf: this.drafts[k].value, ro: false, source: this.drafts[k].dest === 'project' ? 'project' : 'global', isNew: true });
    if (!items.some((x) => x.key === this.ui.wfSel)) this.ui.wfSel = items[0] ? items[0].key : null;

    const folders = Array.isArray(this.cache._wfFolders) ? this.cache._wfFolders : [];
    const curWs = this.wfWorkspace();

    const list = h('div.gd-list', { 'data-keep-scroll': 'wf' });
    list.append(
      h(
        'div.gd-wf-add-row',
        h('button.gd-add.gd-add-pipe', { type: 'button', on: { click: () => this.newPipelineWorkflow() } }, `+ ${t('guild.wf.pipeline.addNew')}`),
      ),
    );
    for (const src of ['global', 'project']) {
      if (src === 'project' && folders.length > 0) {
        const folderSel = select(
          folders.map((f) => ({ value: f.path, label: `${f.name}${f.branch ? ` (${f.branch})` : ''}` })),
          curWs || folders[0].path,
          (v) => this.selectWfFolder(v),
          'gd-select gd-wf-folder-sel',
          { 'aria-label': t('guild.wf.folder'), title: curWs || folders[0].path },
        );
        list.append(h('div.gd-wf-folder', { title: t('guild.wf.folderHelp') }, h('span.gd-wf-folder-label', t('guild.wf.folder')), folderSel));
      }
      const group = items.filter((x) => x.source === src);
      if (!group.length && src === 'project' && folders.length === 0) continue;
      list.append(h('div.gd-li-group', { title: src === 'project' ? t('guild.wf.projectHelp') : t('guild.wf.globalHelp') }, src === 'project' ? `📁 ${t('guild.wf.project')}` : t('guild.wf.global')));
      if (!group.length) list.append(h('div.gd-dim.gd-li-none', src === 'project' ? t('guild.wf.noneProject') : t('guild.wf.noneGlobal')));
      for (const it of group) {
        const shown = this.drafts[it.key] ? this.drafts[it.key].value : it.wf;
        const sel = it.key === this.ui.wfSel;
        const pipe = isPipelineWorkflow(shown);
        const needsSh = pipe && workflowRequiresSh(shown);
        const shOk = this.shAvailable();
        list.append(
          h(
            'button.gd-li',
            {
              type: 'button',
              class: `${sel ? 'on' : ''} ${it.ro ? 'ro' : ''} ${pipe ? 'is-pipe' : ''}`,
              dataset: { wfId: (shown && shown.id) || '' },
              on: {
                click: () => {
                  this.ui.wfSel = it.key;
                  this.tick();
                  this.rerender();
                },
              },
            },
            h('span.gd-li-ico', pipe ? '▸' : it.ro ? '🔒' : it.isNew ? '✦' : '🗺'),
            h(
              'span.gd-li-text',
              h('b', { 'data-bind': sel ? 'wf-title' : null }, (shown && shown.title) || (shown && shown.id) || t('guild.wf.untitled')),
              pipe
                ? h(
                    'span.gd-li-tags',
                    h('span.gd-tag.pipe', t('wf.badge.pipeline')),
                    needsSh ? h('span.gd-tag.sh', { class: shOk ? null : 'missing' }, t('wf.badge.sh')) : null,
                  )
                : h('span.gd-li-tags', h('span.gd-tag.ro', t('guild.wf.legacyRaid'))),
              h('small', { 'data-bind': sel ? 'wf-flow' : null }, this.flowIcons(shown)),
              h('small.gd-li-meta', { 'data-bind': sel ? 'wf-meta' : null }, this.wfCounts(shown)),
              shown && shown.description ? h('small.gd-li-desc', { title: shown.description }, shown.description) : null,
            ),
            this.isDirty(it.key) ? h('span.gd-li-dot', { title: t('guild.unsaved') }, '●') : null,
          ),
        );
      }
    }
    const ed = h('div.gd-editor.gd-wfed');
    const it = items.find((x) => x.key === this.ui.wfSel);
    if (it) this.wfEditor(ed, it);
    else ed.append(h('div.gd-empty', t('guild.wf.none')));
    this.body.append(h('div.gd-split', list, ed));
  }

  wfEditor(ed, it) {
    const key = it.key;
    const isPipe = isPipelineWorkflow(it.wf);
    const ro = it.ro || !isPipe; // legacy RAID (phases[]) workflows are read-only (D4(a))
    const d = ro ? { value: stripWf(it.wf) } : this.draft(key, () => stripWf(it.wf));
    if (!ro && !d.isNew && d.origId == null) d.origId = d.value.id;
    if (isPipelineWorkflow(d.value)) return this.pipelineEditor(ed, it, d, key, it.ro);
    if (!isFormable(d.value)) this.ui.wfMode[key] = 'json';
    const mode = this.ui.wfMode[key] || 'form';
    if (mode === 'json' && this.ui.wfJson[key] == null) this.ui.wfJson[key] = JSON.stringify(d.value, null, 2);
    const wf = d.value;

    const titleOut = h('b', wf.title || t('guild.wf.untitled'));
    const idOut = h('code', wf.id || '—');
    const flow = h('div.gd-flow', this.flowStrip(wf));
    const valid = h('div.gd-valid', { role: 'status' });
    const where = h('div.gd-wf-where', { title: it.file || '' }, this.wfWhere(wf.id, it.source));
    // Legacy RAID launch is retired (D1(a)/D4(a)): view-only (deletion of global legacy files remains allowed)
    const useBtn = null;
    const syncUse = () => {};
    let jsonTa = null;
    let prev = null;
    const paint = () => {
      const cur = ro ? d.value : this.drafts[key] ? this.drafts[key].value : d.value;
      flow.replaceChildren(...this.flowStrip(cur));
      const title = (cur && cur.title) || t('guild.wf.untitled');
      titleOut.textContent = title;
      const bound = this.body.querySelector('[data-bind="wf-title"]');
      if (bound) bound.textContent = title;
      const boundFlow = this.body.querySelector('[data-bind="wf-flow"]');
      if (boundFlow) boundFlow.textContent = this.flowIcons(cur);
      const boundMeta = this.body.querySelector('[data-bind="wf-meta"]');
      if (boundMeta) boundMeta.textContent = this.wfCounts(cur);
      idOut.textContent = (cur && cur.id) || '—';
      where.textContent = this.wfWhere(cur && cur.id, it.isNew ? (d.dest === 'project' ? 'project' : 'global') : it.source);
      syncUse();
      if (ro) return;
      const { errors, warnings } = this.wfCheck(key);
      valid.className = `gd-valid${errors.length ? ' bad' : warnings.length ? ' warn' : ' ok'}`;
      valid.replaceChildren(...(errors.length || warnings.length ? [...errors.map((e) => h('div.e', `✗ ${e}`)), ...warnings.map((w) => h('div.w', `⚠ ${w}`))] : [h('div', `✓ ${t('guild.wf.valid')}`)]));
      if (jsonTa) jsonTa.classList.toggle('bad', errors.length > 0);
    };
    const live = () => {
      if (!ro) this.touch(key);
      paint();
      if (prev) prev.refresh();
    };

    const head = h(
      'div.gd-ed-head',
      h('span.gd-ed-ico', ro ? '🔒' : '🗺'),
      h('div.gd-ed-title', titleOut, idOut),
      ro
        ? h('span.gd-tag.ro', { title: t('guild.wf.legacyRaidHelp') }, `🔒 ${t('guild.wf.legacyRaid')}`)
        : it.isNew
          ? h('span.gd-tag', `✦ ${t('guild.wf.newTag')}`)
          : h('span.gd-tag', { title: it.source === 'project' ? t('guild.wf.projectHelp') : t('guild.wf.globalHelp') }, it.source === 'project' ? t('guild.wf.project') : t('guild.wf.global')),
      this.seg(
        [
          { value: 'form', label: `☰ ${t('guild.wf.form')}` },
          { value: 'json', label: `{ } ${t('guild.wf.json')}` },
        ],
        mode,
        (m) => this.setWfMode(key, m, d, ro),
      ),
      useBtn,
      !it.ro && !it.isNew ? this.armButton(`🗑 ${t('guild.delete')}`, t('guild.deleteConfirm'), () => this.deleteWorkflow(key, wf.id)) : null,
      it.isNew
        ? h(
            'button.chip.mini.danger',
            {
              type: 'button',
              on: {
                click: () => {
                  delete this.drafts[key];
                  delete this.ui.wfJson[key];
                  this.ui.wfSel = null;
                  this.tick();
                  this.rerender();
                },
              },
            },
            `✕ ${t('guild.wf.discard')}`,
          )
        : null,
    );
    ed.append(head, where, flow);
    if (ro) ed.append(h('div.opt-note', t('guild.wf.projectNote')));
    else ed.append(valid);

    if (mode === 'json') {
      jsonTa = h('textarea.gd-json', { spellcheck: false, readOnly: ro, 'aria-label': t('guild.wf.json'), dataset: { fid: `${key}.json` } });
      jsonTa.value = ro ? JSON.stringify(wf, null, 2) : this.ui.wfJson[key];
      if (!ro) {
        jsonTa.addEventListener('input', () => {
          this.ui.wfJson[key] = jsonTa.value;
          try {
            const parsed = JSON.parse(jsonTa.value);
            if (parsed && typeof parsed === 'object') d.value = parsed;
          } catch {
            /* the check shows the parse error */
          }
          live();
        });
      }
      ed.append(h('div.gd-json-help', t('guild.wf.jsonHelp')), jsonTa);
    } else {
      const form = h('div.gd-form');
      if (it.isNew) {
        // where it is saved: every repository (the data folder) or this repository (its .crunch-code/workflows, in git)
        const ws = this.wfWorkspace();
        const dest = this.seg(
          [
            { value: 'global', label: t('guild.wf.global') },
            { value: 'project', label: t('guild.wf.project'), disabled: !ws },
          ],
          d.dest === 'project' ? 'project' : 'global',
          (v) => {
            d.dest = v;
            live();
            this.rerender();
          },
        );
        form.append(field(t('guild.wf.dest'), dest, ws ? t('guild.wf.destHelp') : t('guild.wf.destNoWs')));
        form.append(
          field(
            t('guild.wf.id'),
            this.input(
              wf.id,
              (val) => {
                wf.id = val.trim();
                live();
              },
              { fid: `${key}.id`, mono: true, maxLength: 40 },
            ),
            t('guild.wf.idHelp'),
          ),
        );
      }
      form.append(
        field(
          t('guild.wf.title'),
          this.input(
            wf.title,
            (val) => {
              wf.title = val;
              live();
            },
            { fid: `${key}.title`, placeholder: t('guild.wf.titlePh'), maxLength: 60, disabled: ro },
          ),
          null,
          !it.isNew,
        ),
      );
      form.append(
        field(
          t('guild.wf.desc'),
          this.textarea(
            wf.description,
            (val) => {
              wf.description = val;
              live();
            },
            { fid: `${key}.desc`, rows: 2, placeholder: t('guild.wf.descPh'), maxLength: 300, disabled: ro },
          ),
          null,
          true,
        ),
      );
      ed.append(form);
      const phases = h('div.gd-phases');
      wf.phases.forEach((ph, pi) => {
        if (pi) phases.append(h('div.gd-phase-arrow', '▼'));
        phases.append(this.phaseCard(wf, ph, pi, { ro, live, key }));
      });
      if (!ro) {
        phases.append(
          h(
            'button.gd-add',
            {
              type: 'button',
              disabled: wf.phases.length >= 8,
              on: {
                click: () => {
                  let n = wf.phases.length + 1;
                  while (wf.phases.some((x) => x.id === `p${n}`)) n++;
                  const type = (this.types().find((x) => x.id === 'implement') || this.types()[0] || { id: 'implement' }).id;
                  wf.phases.push({ id: `p${n}`, title: t('guild.wf.phaseN', { n: wf.phases.length + 1 }), tasks: [{ key: this.newKey(wf, type), type, count: 1, spec: null }] });
                  live();
                  this.sound('equip');
                  this.rerender();
                },
              },
            },
            `+ ${t('guild.wf.addPhase')}`,
          ),
        );
      }
      ed.append(phases);
    }
    // what a RAID makes of it for an example instruction (the server's expandWorkflow, before saving too)
    prev = this.wfPreviewBox(
      key,
      () => (ro ? d.value : this.drafts[key] ? this.drafts[key].value : d.value),
      () => (ro ? { errors: [] } : this.wfCheck(key)),
    );
    ed.append(prev);
    paint();

    if (ro) this.foot.replaceChildren(h('span.gd-hint', `🔒 ${t('guild.wf.legacyRaidHelp')}`));
    else this.saveBar(key, () => this.saveWorkflow(key));
  }

  // Visual Pipeline Editor (kind: 'pipeline') with Form + JSON tabs, A15/A16 guards, and Draft Dry Run preview
  pipelineEditor(ed, it, d, key, ro) {
    if (!this.ui.pipeSyncErr) this.ui.pipeSyncErr = {};
    if (!this.ui.pipeAddKind) this.ui.pipeAddKind = {};
    const wf = d.value;
    if (!Array.isArray(wf.steps)) wf.steps = [];
    if (!Array.isArray(wf.inputs)) wf.inputs = [];
    const mode = this.ui.wfMode[key] === 'json' ? 'json' : 'form';
    if (mode === 'json' && this.ui.wfJson[key] == null) this.ui.wfJson[key] = JSON.stringify(cleanPipelineForApi(wf), null, 2);

    const shOk = this.shAvailable();
    const s = this.getSession() || {};
    const ws = this.wfWorkspace();
    const isProject = it.isNew ? d.dest === 'project' : it.source === 'project';
    const wsMismatch = isProject && !!ws && !!s.workspace && normPath(ws) !== normPath(s.workspace);
    const canRunSession = !this.demo && !!this.onRunPipelineWorkflow && !!s.id && !isSpecialSession(s) && s.kind !== 'review' && !wsMismatch;
    const runWhy = this.demo || !this.onRunPipelineWorkflow ? t('guild.wf.useDemo') : wsMismatch ? t('guild.wf.pipeline.runOtherFolder') : !canRunSession ? t('guild.wf.pipeline.runNoSession') : '';

    const titleOut = h('b', wf.title || t('guild.wf.untitled'));
    const idOut = h('code', wf.id || '—');
    const flow = h('div.gd-flow', this.flowStrip(wf));
    const valid = h('div.gd-valid', { role: 'status' });
    const where = h('div.gd-wf-where', { title: it.file || '' }, this.wfWhere(wf.id, it.isNew ? (d.dest === 'project' ? 'project' : 'global') : it.source));
    const dirtyBanner = h('div.gd-pipe-dirty', { hidden: true }, t('guild.wf.pipeline.dirtyBanner'));
    const reqTag = h('span.gd-tag.sh', { class: shOk ? null : 'missing', hidden: !workflowRequiresSh(wf) }, t('wf.badge.sh'));
    const runBtn = h('button.chip.mini.gd-wf-use.gd-pipe-run', { type: 'button' }, `▶ ${t('guild.wf.pipeline.run')}`);

    // A15 guard: never silently run stale saved version while draft is dirty or unsaved
    runBtn.addEventListener('click', async () => {
      if (!canRunSession) return;
      const dirty = this.isDirty(key) || it.isNew;
      if (dirty) {
        if (this.wfCheck(key).errors.length) return;
        runBtn.disabled = true;
        try {
          const nk = await this.saveWorkflow(key);
          const savedId = String(nk || '').replace(/^wf:/, '');
          const savedWf = this.serverWorkflows().find((w) => w.id === savedId) || cleanPipelineForApi(d.value);
          this.sound('equip');
          if (this.onRunPipelineWorkflow) this.onRunPipelineWorkflow(savedWf);
        } catch (err) {
          this.status[key] = { cls: 'bad', text: `✗ ${err.message}` };
          this.sound('deny');
          this.syncFoot();
          syncRunBtn();
        }
        return;
      }
      if (this.onRunPipelineWorkflow) this.onRunPipelineWorkflow(it.wf);
    });

    const syncRunBtn = () => {
      const cur = ro ? d.value : this.drafts[key] ? this.drafts[key].value : d.value;
      const dirty = !ro && (this.isDirty(key) || !!it.isNew);
      const errs = ro ? [] : this.wfCheck(key).errors;
      dirtyBanner.hidden = !dirty;
      runBtn.classList.toggle('gd-pipe-save-run', dirty);
      runBtn.textContent = dirty ? `▶ ${t('guild.wf.pipeline.saveAndRun')}` : `▶ ${t('guild.wf.pipeline.run')}`;
      runBtn.disabled = !canRunSession || (dirty && errs.length > 0);
      runBtn.title = runWhy || (dirty ? t('guild.wf.pipeline.runUnsaved') : t('guild.wf.pipeline.runHelp'));
      reqTag.hidden = !workflowRequiresSh(cur);
    };

    let jsonTa = null;
    const paint = () => {
      const cur = ro ? d.value : this.drafts[key] ? this.drafts[key].value : d.value;
      cur.requires = computePipelineRequires(cur.steps);
      flow.replaceChildren(...this.flowStrip(cur));
      const title = (cur && cur.title) || t('guild.wf.untitled');
      titleOut.textContent = title;
      idOut.textContent = (cur && cur.id) || '—';
      const bound = this.body.querySelector('[data-bind="wf-title"]');
      if (bound) bound.textContent = title;
      const boundFlow = this.body.querySelector('[data-bind="wf-flow"]');
      if (boundFlow) boundFlow.textContent = this.flowIcons(cur);
      const boundMeta = this.body.querySelector('[data-bind="wf-meta"]');
      if (boundMeta) boundMeta.textContent = this.wfCounts(cur);
      where.textContent = this.wfWhere(cur && cur.id, it.isNew ? (d.dest === 'project' ? 'project' : 'global') : it.source);
      syncRunBtn();
      if (ro) return;
      const { errors } = this.wfCheck(key);
      valid.className = `gd-valid${errors.length ? ' bad' : ' ok'}`;
      valid.replaceChildren(...(errors.length ? errors.map((e) => h('div.e', `✗ ${e}`)) : [h('div', `✓ ${t('guild.wf.valid')}`)]));
      if (jsonTa) jsonTa.classList.toggle('bad', errors.length > 0);
    };

    const live = () => {
      if (!ro) this.touch(key);
      paint();
    };
    const restruct = () => {
      live();
      this.tick();
      this.rerender();
    };

    // A16 guard: JSON -> Form switch validates & parses JSON; blocks switch on syntax/shape error without losing edits
    const modeSeg = this.seg(
      [
        { value: 'form', label: `☰ ${t('guild.wf.pipeline.stepsTab')}` },
        { value: 'json', label: `{ } ${t('guild.wf.json')}` },
      ],
      mode,
      (m) => {
        if (m === mode) return;
        if (m === 'json') {
          delete this.ui.pipeSyncErr[key];
          this.ui.wfJson[key] = JSON.stringify(cleanPipelineForApi(d.value), null, 2);
          this.ui.wfMode[key] = 'json';
          this.rerender();
          return;
        }
        const txt = this.ui.wfJson[key];
        if (!ro && txt != null) {
          let parsed = null;
          try {
            parsed = JSON.parse(txt);
          } catch (err) {
            this.ui.pipeSyncErr[key] = t('guild.wf.pipeline.jsonSyncErr', { error: err.message });
            this.sound('deny');
            this.rerender();
            return;
          }
          const isPlainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
          const badShape =
            !isPlainObj(parsed) ||
            !Array.isArray(parsed.steps) ||
            !parsed.steps.every(
              (s) =>
                isPlainObj(s) &&
                (s.scope === undefined || isPlainObj(s.scope)) &&
                (s.evaluator === undefined || isPlainObj(s.evaluator)) &&
                (s.jobs === undefined || (Array.isArray(s.jobs) && s.jobs.every((j) => isPlainObj(j)))),
            ) ||
            (parsed.inputs !== undefined && (!Array.isArray(parsed.inputs) || !parsed.inputs.every((inp) => isPlainObj(inp))));
          if (badShape) {
            this.ui.pipeSyncErr[key] = t('guild.wf.pipeline.jsonShapeErr');
            this.sound('deny');
            this.rerender();
            return;
          }
          parsed.kind = 'pipeline';
          if (!d.isNew && d.origId && String(d.origId).startsWith('project:') && parsed.id === String(d.origId).slice('project:'.length)) {
            parsed.id = d.origId;
          }
          if (!Array.isArray(parsed.inputs)) parsed.inputs = [];
          parsed.requires = computePipelineRequires(parsed.steps);
          d.value = parsed;
          this.touch(key);
        }
        delete this.ui.pipeSyncErr[key];
        delete this.ui.wfJson[key];
        this.ui.wfMode[key] = 'form';
        this.rerender();
      },
    );

    const head = h(
      'div.gd-ed-head',
      h('span.gd-ed-ico', '▸'),
      h('div.gd-ed-title', titleOut, idOut),
      h('span.gd-tag.pipe', t('wf.badge.pipeline')),
      reqTag,
      it.isNew
        ? h('span.gd-tag', t('guild.wf.newTag'))
        : h('span.gd-tag', { title: it.source === 'project' ? t('guild.wf.projectHelp') : t('guild.wf.globalHelp') }, it.source === 'project' ? t('guild.wf.project') : t('guild.wf.global')),
      modeSeg,
      runBtn,
      !ro && !it.isNew ? this.armButton(t('guild.delete'), t('guild.deleteConfirm'), () => this.deleteWorkflow(key, d.origId || wf.id)) : null,
      it.isNew
        ? h(
            'button.chip.mini.danger',
            {
              type: 'button',
              on: {
                click: () => {
                  delete this.drafts[key];
                  delete this.ui.wfJson[key];
                  delete this.ui.pipeSyncErr[key];
                  this.ui.wfSel = null;
                  this.tick();
                  this.rerender();
                },
              },
            },
            `✕ ${t('guild.wf.discard')}`,
          )
        : null,
    );

    ed.append(head, where, flow, dirtyBanner);

    if (workflowRequiresSh(wf) && !shOk) {
      ed.append(
        h(
          'div.gd-pipe-shwarn',
          h('span', t('guild.wf.pipeline.shMissing')),
          h(
            'button.chip.mini.wfr-ext-btn',
            { type: 'button', on: { click: () => this.onOpenExtensions && this.onOpenExtensions() } },
            t('wf.act.installSh'),
          ),
        ),
      );
    }

    if (this.ui.pipeSyncErr[key]) {
      ed.append(h('div.gd-pipe-sync-err', { role: 'alert' }, `✗ ${this.ui.pipeSyncErr[key]}`));
    }
    if (!ro) ed.append(valid);

    if (mode === 'json') {
      jsonTa = h('textarea.gd-json', { spellcheck: false, readOnly: ro, 'aria-label': t('guild.wf.json'), dataset: { fid: `${key}.json` } });
      jsonTa.value = ro ? JSON.stringify(cleanPipelineForApi(wf), null, 2) : this.ui.wfJson[key];
      if (!ro) {
        jsonTa.addEventListener('input', () => {
          this.ui.wfJson[key] = jsonTa.value;
          delete this.ui.pipeSyncErr[key];
          try {
            const parsed = JSON.parse(jsonTa.value);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              d.value = parsed;
            }
          } catch {
            /* syntax error shown by valid box & guarded on tab switch */
          }
          live();
        });
      }
      ed.append(h('div.gd-json-help', t('guild.wf.jsonHelp')), jsonTa);
    } else {
      // Model datalist for agent / review steps (excludes legacy crunchserver/* refs)
      const dlId = 'gd-pipe-models-list';
      const dl = h('datalist', { id: dlId });
      for (const m of this.models()) {
        if (!m || !m.modelRef || /^crunchserver\//i.test(String(m.modelRef).trim())) continue;
        const opt = document.createElement('option');
        opt.value = m.modelRef;
        if (m.label) opt.label = m.label;
        dl.append(opt);
      }
      ed.append(dl);

      // Basic fields
      const form = h('div.gd-form');
      if (it.isNew) {
        const ws = this.wfWorkspace();
        const dest = this.seg(
          [
            { value: 'global', label: t('guild.wf.global') },
            { value: 'project', label: t('guild.wf.project'), disabled: !ws },
          ],
          d.dest === 'project' ? 'project' : 'global',
          (v) => {
            d.dest = v;
            restruct();
          },
        );
        form.append(field(t('guild.wf.dest'), dest, ws ? t('guild.wf.destHelp') : t('guild.wf.destNoWs')));
        form.append(
          field(
            t('guild.wf.id'),
            this.input(
              wf.id,
              (val) => {
                wf.id = val.trim();
                live();
              },
              { fid: `${key}.id`, mono: true, maxLength: 40 },
            ),
            t('guild.wf.idHelp'),
          ),
        );
      }
      form.append(
        field(
          t('guild.wf.title'),
          this.input(
            wf.title,
            (val) => {
              wf.title = val;
              live();
            },
            { fid: `${key}.title`, placeholder: t('guild.wf.titlePh'), maxLength: 60, disabled: ro },
          ),
          null,
          !it.isNew,
        ),
      );
      form.append(
        field(
          t('guild.wf.desc'),
          this.textarea(
            wf.description,
            (val) => {
              wf.description = val;
              live();
            },
            { fid: `${key}.desc`, rows: 2, placeholder: t('guild.wf.descPh'), maxLength: 300, disabled: ro },
          ),
          null,
          true,
        ),
      );
      const reqList = computePipelineRequires(wf.steps);
      form.append(
        field(
          t('guild.wf.pipeline.requires'),
          h('div.gd-pipe-reqs', ...(reqList.length ? reqList.map((r) => h('span.gd-tag.sh', r)) : [h('span.gd-dim', t('guild.wf.pipeline.requiresNone'))])),
          null,
          true,
        ),
      );
      ed.append(form);

      // Inputs[] editor
      const inputsSec = h('div.gd-pipe-sec');
      inputsSec.append(
        h(
          'div.gd-pipe-sec-bar',
          h('b.gd-pipe-sec-h', t('guild.wf.pipeline.inputs')),
          !ro
            ? h(
                'button.chip.mini.gd-pipe-add-inp',
                {
                  type: 'button',
                  disabled: wf.inputs.length >= 8,
                  on: {
                    click: () => {
                      let n = wf.inputs.length + 1;
                      while (wf.inputs.some((x) => x.key === `arg${n}`)) n++;
                      wf.inputs.push({ key: `arg${n}`, label: '', default: '', required: false });
                      restruct();
                    },
                  },
                },
                `+ ${t('guild.wf.pipeline.addInput')}`,
              )
            : null,
        ),
      );
      if (!wf.inputs.length) {
        inputsSec.append(h('div.gd-dim', t('guild.wf.pipeline.noInputs')));
      } else {
        const inpList = h('div.gd-pipe-inputs');
        wf.inputs.forEach((inp, ii) => {
          const reqCb = h('input', { type: 'checkbox', disabled: ro });
          reqCb.checked = !!inp.required;
          reqCb.addEventListener('change', () => {
            inp.required = reqCb.checked;
            live();
          });
          inpList.append(
            h(
              'div.gd-pipe-inp-row',
              this.input(
                inp.key,
                (v) => {
                  inp.key = v.trim();
                  live();
                },
                { fid: `${key}.in${ii}.key`, mono: true, placeholder: t('guild.wf.pipeline.inputKey'), maxLength: 24, disabled: ro, cls: 'gd-input.gd-pi-key' },
              ),
              this.input(
                inp.label,
                (v) => {
                  inp.label = v;
                  live();
                },
                { fid: `${key}.in${ii}.label`, placeholder: t('guild.wf.pipeline.inputLabel'), maxLength: 60, disabled: ro, cls: 'gd-input.gd-pi-lab' },
              ),
              this.input(
                inp.default,
                (v) => {
                  inp.default = v;
                  live();
                },
                { fid: `${key}.in${ii}.def`, placeholder: t('guild.wf.pipeline.inputDefault'), maxLength: 500, disabled: ro, cls: 'gd-input.gd-pi-def' },
              ),
              h('label.gd-pipe-cb', reqCb, h('span', t('guild.wf.pipeline.inputReq'))),
              !ro
                ? iconBtn(
                    '✕',
                    () => {
                      wf.inputs.splice(ii, 1);
                      restruct();
                    },
                    false,
                    t('guild.delete'),
                  )
                : null,
            ),
          );
        });
        inputsSec.append(inpList);
      }
      ed.append(inputsSec);

      // Steps[] editor
      const stepsSec = h('div.gd-pipe-sec');
      stepsSec.append(h('b.gd-pipe-sec-h', t('guild.wf.pipeline.steps')));
      const stepsList = h('div.gd-pipe-steps');
      wf.steps.forEach((st, si) => {
        stepsList.append(this.pipelineStepEditorCard(wf, st, si, { ro, key, live, restruct, dlId }));
      });
      stepsSec.append(stepsList);

      if (!ro) {
        const addKind = this.ui.pipeAddKind[key] || 'cmd';
        const kindSel = select(
          PIPE_KINDS.map((k) => ({ value: k, label: stepKindLabel(k) })),
          addKind,
          (v) => {
            this.ui.pipeAddKind[key] = v;
          },
          'gd-select gd-pipe-add-kind',
          { 'aria-label': t('guild.wf.pipeline.stepKind') },
        );
        const addStepBtn = h(
          'button.gd-add.gd-pipe-add-step',
          {
            type: 'button',
            disabled: wf.steps.length >= 20,
            on: {
              click: () => {
                const chosen = this.ui.pipeAddKind[key] || 'cmd';
                let n = wf.steps.length + 1;
                while (wf.steps.some((x) => x && x.id === `step_${n}`)) n++;
                wf.steps.push(defaultPipelineStep(chosen, `step_${n}`));
                this.sound('equip');
                restruct();
              },
            },
          },
          `+ ${t('guild.wf.pipeline.addStep')}`,
        );
        stepsSec.append(h('div.gd-pipe-add-bar', kindSel, addStepBtn));
      }
      ed.append(stepsSec);
    }

    // Draft Dry Run Preview box (POST /api/workflow-runs/preview — works on unsaved drafts!)
    ed.append(this.pipelineDryRunBox(key, () => (ro ? d.value : this.drafts[key] ? this.drafts[key].value : d.value),
      () => (it.isNew ? d.dest : it.source) === 'project' ? 'project' : 'global'));

    paint();

    if (ro) {
      this.foot.replaceChildren(h('span.gd-hint', t('guild.wf.pipeline.foot')));
    } else {
      this.saveBar(key, () => this.saveWorkflow(key));
    }
  }

  pipelineStepEditorCard(wf, st, si, { ro, key, live, restruct, dlId }) {
    const fidp = `${key}.st${si}`;
    const card = h('div.gd-pipe-step.gd-pipe-step-ed', { dataset: { stepIdx: String(si), stepId: st.id || '' } });

    const kindSel = select(
      PIPE_KINDS.map((k) => ({ value: k, label: stepKindLabel(k) })),
      st.kind || 'cmd',
      (newKind) => {
        if (newKind === st.kind) return;
        const fresh = defaultPipelineStep(newKind, st.id || `step_${si + 1}`);
        fresh.title = st.title || fresh.title;
        wf.steps[si] = fresh;
        restruct();
      },
      'gd-select gd-pipe-kind-sel',
      { disabled: ro, 'aria-label': t('guild.wf.pipeline.stepKind') },
    );

    const head = h(
      'div.gd-pipe-step-head',
      h('span.gd-phase-n', String(si + 1)),
      kindSel,
      this.input(
        st.id,
        (v) => {
          st.id = v.trim();
          live();
        },
        { fid: `${fidp}.id`, mono: true, placeholder: t('guild.wf.pipeline.stepId'), maxLength: 24, disabled: ro, cls: 'gd-input.gd-ps-id' },
      ),
      this.input(
        st.title,
        (v) => {
          st.title = v;
          live();
        },
        { fid: `${fidp}.title`, placeholder: t('guild.wf.pipeline.stepTitle'), maxLength: 80, disabled: ro, cls: 'gd-input.gd-ps-title' },
      ),
      !ro
        ? h(
            'span.gd-phase-tools',
            iconBtn(
              '↑',
              () => {
                move(wf.steps, si, -1);
                restruct();
              },
              si === 0,
              t('guild.up'),
            ),
            iconBtn(
              '↓',
              () => {
                move(wf.steps, si, 1);
                restruct();
              },
              si === wf.steps.length - 1,
              t('guild.down'),
            ),
            iconBtn(
              '✕',
              () => {
                wf.steps.splice(si, 1);
                restruct();
              },
              wf.steps.length <= 1,
              t('guild.wf.pipeline.removeStep'),
            ),
          )
        : null,
    );
    card.append(head);

    const body = h('div.gd-pipe-step-body');
    const kind = st.kind || 'cmd';
    const opts = (name) => ({ fid: `${fidp}.${name}`, disabled: ro });
    const set = (obj, name) => (v) => {
      if (v === '' || v === undefined) delete obj[name];
      else obj[name] = v;
      live();
    };
    const choice = (label, obj, name, values, fallback) => field(label, select(
      values.map((value) => ({ value, label: value })), obj[name] || fallback, set(obj, name),
      'gd-select', { disabled: ro, dataset: { fid: `${fidp}.${name}` } },
    ));
    const number = (label, name, fallback) => field(label, this.input(st[name],
      (v) => set(st, name)(v.trim() ? Number(v) : undefined), { ...opts(name), placeholder: String(fallback) }));
    const lines = (label, obj, name) => field(label, this.textarea(
      Array.isArray(obj[name]) ? obj[name].join('\n') : '',
      (v) => {
        const list = v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        set(obj, name)(list.length ? list : undefined);
      }, { ...opts(name), rows: 2 },
    ));

    if (kind === 'cmd') {
      body.append(
        field(
          t('guild.wf.pipeline.cmd'),
          this.textarea(
            st.cmd,
            (v) => {
              st.cmd = v;
              live();
            },
            { fid: `${fidp}.cmd`, rows: 2, disabled: ro, maxLength: 4000 },
          ),
          null,
          true,
        ),
      );
      body.append(
        h(
          'div.gd-pipe-row2',
          field(
            t('guild.wf.pipeline.cwd'),
            this.input(
              st.cwd,
              (v) => {
                st.cwd = v;
                live();
              },
              { fid: `${fidp}.cwd`, mono: true, disabled: ro, maxLength: 300 },
            ),
          ),
          field(
            t('guild.wf.pipeline.timeoutSec'),
            this.input(
              st.timeoutSec != null ? String(st.timeoutSec) : '',
              (v) => {
                st.timeoutSec = v.trim() === '' ? null : Number(v);
                live();
              },
              { fid: `${fidp}.timeout`, mono: true, placeholder: '120', disabled: ro },
            ),
          ),
        ),
      );
    } else if (kind === 'sh_batch') {
      if (!Array.isArray(st.jobs)) st.jobs = [{ id: 'j1', cmd: '' }];
      body.append(
        h(
          'div.gd-pipe-row2',
          field(
            t('guild.wf.pipeline.batchMode'),
            select(
              [
                { value: 'allSettled', label: t('wf.batch.mode.allSettled') },
                { value: 'failFast', label: t('wf.batch.mode.failFast') },
              ],
              st.mode || 'allSettled',
              (v) => {
                st.mode = v;
                live();
              },
              'gd-select',
              { disabled: ro, 'aria-label': t('guild.wf.pipeline.batchMode') },
            ),
          ),
          field(
            t('guild.wf.pipeline.timeoutSec'),
            this.input(
              st.timeoutSec != null ? String(st.timeoutSec) : '',
              (v) => {
                st.timeoutSec = v.trim() === '' ? null : Number(v);
                live();
              },
              { fid: `${fidp}.timeout`, mono: true, placeholder: '180', disabled: ro },
            ),
          ),
        ),
      );
      const jobsWrap = h('div.gd-pipe-jobs');
      st.jobs.forEach((j, ji) => {
        jobsWrap.append(
          h(
            'div.gd-pipe-job-row',
            this.input(
              j.id,
              (v) => {
                j.id = v.trim();
                live();
              },
              { fid: `${fidp}.j${ji}.id`, mono: true, placeholder: t('guild.wf.pipeline.jobId'), maxLength: 24, disabled: ro, cls: 'gd-input.gd-pj-id' },
            ),
            this.input(
              j.cmd,
              (v) => {
                j.cmd = v;
                live();
              },
              { fid: `${fidp}.j${ji}.cmd`, mono: true, placeholder: t('guild.wf.pipeline.jobCmd'), maxLength: 4000, disabled: ro, cls: 'gd-input.gd-pj-cmd' },
            ),
            this.input(
              Array.isArray(j.after) ? j.after.join(', ') : '',
              (v) => {
                const arr = v
                  .split(',')
                  .map((x) => x.trim())
                  .filter(Boolean);
                if (arr.length) j.after = arr;
                else delete j.after;
                live();
              },
              { fid: `${fidp}.j${ji}.after`, mono: true, placeholder: t('guild.wf.pipeline.jobAfter'), maxLength: 120, disabled: ro, cls: 'gd-input.gd-pj-after' },
            ),
            !ro
              ? iconBtn(
                  '✕',
                  () => {
                    st.jobs.splice(ji, 1);
                    restruct();
                  },
                  st.jobs.length <= 1,
                  t('guild.delete'),
                )
              : null,
          ),
        );
      });
      body.append(
        h(
          'div.gd-pipe-sec-bar',
          h('small.gd-dim', t('guild.wf.pipeline.jobs')),
          !ro
            ? h(
                'button.chip.mini.gd-pipe-add-job',
                {
                  type: 'button',
                  disabled: st.jobs.length >= 32,
                  on: {
                    click: () => {
                      let n = st.jobs.length + 1;
                      while (st.jobs.some((x) => x && x.id === `j${n}`)) n++;
                      st.jobs.push({ id: `j${n}`, cmd: '' });
                      restruct();
                    },
                  },
                },
                `+ ${t('guild.wf.pipeline.addJob')}`,
              )
            : null,
        ),
        jobsWrap,
      );
    } else if (kind === 'sh_probe') {
      const curMode = st.tcp ? 'TCP' : st.method === 'HEAD' ? 'HEAD' : 'GET';
      body.append(
        field(
          t('guild.wf.pipeline.probeTarget'),
          this.input(
            st.target,
            (v) => {
              st.target = v;
              live();
            },
            { fid: `${fidp}.target`, mono: true, placeholder: 'http://127.0.0.1:3000/health', disabled: ro },
          ),
          null,
          true,
        ),
        h(
          'div.gd-pipe-row3',
          field(
            t('guild.wf.pipeline.probeMode'),
            select(
              [
                { value: 'GET', label: 'HTTP GET' },
                { value: 'HEAD', label: 'HTTP HEAD' },
                { value: 'TCP', label: 'TCP' },
              ],
              curMode,
              (v) => {
                if (v === 'TCP') {
                  st.tcp = true;
                  delete st.method;
                } else {
                  delete st.tcp;
                  st.method = v;
                }
                live();
              },
              'gd-select',
              { disabled: ro },
            ),
          ),
          field(
            t('guild.wf.pipeline.probeWait'),
            this.input(
              st.wait === true ? '1' : st.wait != null && st.wait !== false ? String(st.wait) : '',
              (v) => {
                const raw = v.trim();
                if (!raw) delete st.wait;
                else st.wait = Number(raw);
                live();
              },
              { fid: `${fidp}.wait`, mono: true, placeholder: '30', disabled: ro },
            ),
          ),
          field(
            t('guild.wf.pipeline.timeoutSec'),
            this.input(
              st.timeoutSec != null ? String(st.timeoutSec) : '',
              (v) => {
                st.timeoutSec = v.trim() === '' ? null : Number(v);
                live();
              },
              { fid: `${fidp}.timeout`, mono: true, placeholder: '60', disabled: ro },
            ),
          ),
        ),
      );
    } else if (kind === 'agent') {
      body.append(
        field(
          t('guild.wf.pipeline.prompt'),
          this.textarea(
            st.prompt,
            (v) => {
              st.prompt = v;
              live();
            },
            { fid: `${fidp}.prompt`, rows: 3, disabled: ro, maxLength: 8000 },
          ),
          null,
          true,
        ),
        h(
          'div.gd-pipe-row2',
          field(
            t('guild.wf.pipeline.permission'),
            select(
              [
                { value: 'inherit', label: t('guild.wf.pipeline.permInherit') },
                { value: 'read', label: 'read' },
                { value: 'ask', label: 'ask' },
                { value: 'edit', label: 'edit' },
                { value: 'full', label: 'full' },
              ],
              st.permission || 'inherit',
              (v) => {
                st.permission = v;
                live();
              },
              'gd-select',
              { disabled: ro },
            ),
          ),
          field(
            t('guild.wf.pipeline.modelRef'),
            this.input(
              st.modelRef,
              (v) => {
                st.modelRef = v.trim();
                live();
              },
              { fid: `${fidp}.model`, mono: true, list: dlId, disabled: ro, maxLength: 120 },
            ),
          ),
        ),
      );
    } else if (kind === 'lab') {
      const ev = st.evaluator ??= {};
      const scope = st.scope ??= {};
      const toggle = (label, obj, name) => {
        const cb = h('input', { type: 'checkbox', disabled: ro });
        cb.checked = !!obj[name];
        cb.addEventListener('change', () => set(obj, name)(cb.checked));
        return h('label.gd-pipe-cb', cb, h('span', label));
      };
      const track = choice(t('wf.lab.track'), st, 'track', ['audit', 'optimize'], 'audit');
      const adopt = toggle(t('wf.lab.adopt'), st, 'adopt');
      adopt.hidden = st.track !== 'optimize';
      track.querySelector('select').addEventListener('change', () => {
        adopt.hidden = st.track !== 'optimize';
        if (adopt.hidden) {
          adopt.querySelector('input').checked = false;
          set(st, 'adopt')(undefined);
        }
      });
      body.append(
        h('div.gd-pipe-row2',
          track,
          choice(t('wf.lab.policy'), scope, 'destructivePolicy', ['read_only', 'workspace_write'], 'read_only')),
        field(t('wf.lab.goal'), this.textarea(st.goal ?? '{{objective}}', set(st, 'goal'), { ...opts('goal'), maxLength: 8000 })),
        h('div.gd-pipe-row3',
          field(t('wf.lab.test'), this.input(ev.test, set(ev, 'test'), { ...opts('test'), mono: true, maxLength: 2000 })),
          field(t('wf.lab.bench'), this.input(ev.bench, set(ev, 'bench'), { ...opts('bench'), mono: true, maxLength: 2000 })),
          choice(t('wf.lab.better'), ev, 'better', ['lower', 'higher'], 'lower')),
        h('small.gd-dim', t('wf.lab.commandHint')),
        h('div.gd-pipe-row3',
          lines(t('wf.lab.paths'), scope, 'allowedPaths'), lines(t('wf.lab.immutable'), scope, 'immutablePaths'),
          lines(t('wf.lab.models'), st, 'models')),
        h('div.gd-pipe-row3',
          number(t('wf.lab.generations'), 'maxGenerations', 3), number(t('wf.lab.width'), 'branchWidth', 3),
          field(t('wf.lab.minutes'), this.stepper(st.timeLimitMin ?? 0,
            { ...opts('timeLimitMin'), min: 0, max: 1440, allowEmpty: true, placeholder: '0' },
            (n) => set(st, 'timeLimitMin')(n ?? 0)))),
        h('div.gd-pipe-row2', toggle(t('wf.lab.search'), scope, 'searchAllowed'), toggle(t('wf.gate.always'), st, 'always')),
        adopt,
        field(t('wf.lab.fromStep'), this.input(st.fromStep, (v) => set(st, 'fromStep')(v.trim()), { ...opts('fromStep'), mono: true, maxLength: 24 })),
      );
    } else if (kind === 'review') {
      body.append(
        field(
          t('guild.wf.pipeline.prompt'),
          this.textarea(
            st.prompt,
            (v) => {
              st.prompt = v;
              live();
            },
            { fid: `${fidp}.prompt`, rows: 3, disabled: ro, maxLength: 8000 },
          ),
          null,
          true,
        ),
        h(
          'div.gd-pipe-row3',
          field(
            t('guild.wf.pipeline.modelRef'),
            this.input(
              st.modelRef,
              (v) => {
                st.modelRef = v.trim();
                live();
              },
              { fid: `${fidp}.model`, mono: true, list: dlId, disabled: ro, maxLength: 120 },
            ),
          ),
          field(
            t('guild.wf.pipeline.onBlocker'),
            select(
              [
                { value: 'gate', label: t('guild.wf.pipeline.onBlockerGate') },
                { value: 'fail', label: t('guild.wf.pipeline.onBlockerFail') },
                { value: 'fix', label: t('wf.review.fix') },
              ],
              st.onBlocker || 'gate',
              (v) => {
                st.onBlocker = v;
                restruct();
              },
              'gd-select',
              { disabled: ro },
            ),
          ),
          field(
            t('guild.wf.pipeline.timeoutSec'),
            this.input(
              st.timeoutSec != null ? String(st.timeoutSec) : '300',
              (v) => {
                st.timeoutSec = v.trim() === '' ? null : Number(v);
                live();
              },
              { fid: `${fidp}.timeout`, mono: true, placeholder: '300', disabled: ro },
            ),
          ),
        ),
      );
      if (st.onBlocker === 'fix') {
        body.append(
          h('div.gd-pipe-row2',
            number(t('wf.review.maxRounds'), 'maxRounds', 3),
            choice(t('wf.review.fallback'), st, 'onBlockerFallback', ['gate', 'fail'], 'gate')),
          field(t('wf.review.fixPrompt'), this.textarea(st.fixPrompt, set(st, 'fixPrompt'),
            { ...opts('fixPrompt'), maxLength: 8000, rows: 2, placeholder: t('wf.review.fixDefault') })),
          h('div.gd-pipe-row2',
            field(t('wf.review.fixModel'), this.input(st.fixModelRef, set(st, 'fixModelRef'), { ...opts('fixModelRef'), list: dlId, maxLength: 120 })),
            choice(t('wf.review.fixPerm'), st, 'fixPermission', ['inherit', 'read', 'ask', 'edit', 'full'], 'inherit')),
        );
      }
    } else if (kind === 'gate') {
      const alwaysCb = h('input', { type: 'checkbox', disabled: ro });
      alwaysCb.checked = !!st.always;
      alwaysCb.addEventListener('change', () => {
        st.always = alwaysCb.checked;
        live();
      });
      body.append(
        h(
          'div.gd-pipe-row2',
          field(
            t('guild.wf.pipeline.gateModeField'),
            select(
              [
                { value: 'confirm', label: 'confirm' },
                { value: 'choice', label: 'choice' },
              ],
              st.mode || 'confirm',
              (v) => {
                st.mode = v;
                if (v === 'choice' && (!Array.isArray(st.options) || st.options.length < 2)) {
                  st.options = ['Option A', 'Option B'];
                }
                restruct();
              },
              'gd-select',
              { disabled: ro },
            ),
          ),
          h('label.gd-pipe-cb.align-end', alwaysCb, h('span', t('guild.wf.pipeline.gateAlways'))),
        ),
        field(
          t('guild.wf.pipeline.prompt'),
          this.textarea(
            st.prompt,
            (v) => {
              st.prompt = v;
              live();
            },
            { fid: `${fidp}.prompt`, rows: 2, disabled: ro, maxLength: 1000 },
          ),
          null,
          true,
        ),
      );
      if (st.mode === 'choice') {
        body.append(
          field(
            t('guild.wf.pipeline.gateOptions'),
            this.textarea(
              Array.isArray(st.options) ? st.options.join('\n') : '',
              (v) => {
                st.options = v
                  .split(/\r?\n/)
                  .map((x) => x.trim())
                  .filter(Boolean);
                live();
              },
              { fid: `${fidp}.opts`, rows: 3, disabled: ro },
            ),
            null,
            true,
          ),
        );
      }
    } else if (kind === 'wait') {
      const wk = st.waitKind === 'ci' ? 'ci' : 'timer';
      body.append(
        field(
          t('guild.wf.pipeline.waitKind'),
          select(
            [
              { value: 'timer', label: 'timer' },
              { value: 'ci', label: 'ci' },
            ],
            wk,
            (v) => {
              st.waitKind = v;
              if (v === 'timer' && !st.seconds) st.seconds = 10;
              restruct();
            },
            'gd-select',
            { disabled: ro },
          ),
        ),
      );
      if (wk === 'timer') {
        body.append(
          field(
            t('guild.wf.pipeline.waitSeconds'),
            this.input(
              st.seconds != null ? String(st.seconds) : '10',
              (v) => {
                st.seconds = v.trim() === '' ? null : Number(v);
                live();
              },
              { fid: `${fidp}.sec`, mono: true, disabled: ro },
            ),
          ),
        );
      } else {
        body.append(
          h(
            'div.gd-pipe-row2',
            field(
              t('guild.wf.pipeline.waitRef'),
              this.input(
                st.ref,
                (v) => {
                  st.ref = v.trim();
                  live();
                },
                { fid: `${fidp}.ref`, mono: true, disabled: ro, maxLength: 120 },
              ),
            ),
            field(
              t('guild.wf.pipeline.waitTimeoutMin'),
              this.input(
                st.timeoutMin != null ? String(st.timeoutMin) : '30',
                (v) => {
                  st.timeoutMin = v.trim() === '' ? null : Number(v);
                  live();
                },
                { fid: `${fidp}.tmin`, mono: true, placeholder: '30', disabled: ro },
              ),
            ),
          ),
        );
      }
    }

    card.append(body);
    return card;
  }

  pipelineDryRunBox(key, getWf, getSource) {
    if (this.ui.wfObjective == null) this.ui.wfObjective = '';
    const out = h('div.gd-pipe-dryrun-out', { role: 'status', 'aria-live': 'polite' });
    const objIn = this.input(
      this.ui.wfObjective,
      (v) => {
        this.ui.wfObjective = v;
      },
      { fid: `${key}.dryObjective`, placeholder: t('guild.wf.pipeline.dryRunObj'), maxLength: 300 },
    );
    const btn = h(
      'button.chip.mini.gd-pipe-dryrun-btn',
      {
        type: 'button',
        on: {
          click: async () => {
            if (this.demo) {
              out.replaceChildren(h('div.gd-dim', t('guild.wf.previewDemo')));
              return;
            }
            btn.disabled = true;
            out.replaceChildren(h('div.gd-dim', t('wf.preview.loading')));
            const wf = cleanPipelineForApi(getWf());
            const s = this.getSession() || {};
            const ws = this.wfWorkspace();
            const sameFolderSession = !!s.id && !isSpecialSession(s) && (!ws || normPath(s.workspace) === normPath(ws));
            const inputs = {};
            for (const inp of wf.inputs || []) {
              if (inp.default != null && inp.default !== '') inputs[inp.key] = String(inp.default);
            }
            try {
              const res = await api('POST', '/api/workflow-runs/preview', {
                workflowSource: getSource(),
                ...(sameFolderSession ? { sessionId: s.id } : {}),
                ...(ws ? { folder: ws } : {}),
                workflow: wf,
                objective: this.ui.wfObjective || '',
                inputs,
              });
              out.replaceChildren(
                renderDryRunPreview(res && res.preview, {
                  onOpenExtensions: () => this.onOpenExtensions && this.onOpenExtensions(),
                  onClose: () => out.replaceChildren(),
                }),
              );
              this.tick();
            } catch (err) {
              out.replaceChildren(h('div.gd-wfprev-err', `✗ ${err.message}`));
              this.sound('deny');
            } finally {
              btn.disabled = false;
            }
          },
        },
      },
      `▶ ${t('guild.wf.pipeline.dryRun')}`,
    );
    return h(
      'div.gd-wfprev.gd-pipe-dryrun',
      h('div.gd-wfprev-head', h('b', t('wf.preview.title')), btn),
      objIn,
      out,
    );
  }

  newPipelineWorkflow() {
    const n = ++this.ui.newSeq;
    const key = `wf:new${n}`;
    const server = this.serverWorkflows();
    const ws = this.wfWorkspace();
    const dest = ws ? 'project' : 'global';
    const full = (id) => `${dest === 'project' ? 'project:' : ''}${id}`;
    const taken = (id) => server.some((w) => w.id === full(id)) || Object.keys(this.drafts).some((k) => k.startsWith('wf:') && this.drafts[k].value && this.drafts[k].value.id === id);
    const base = 'my-pipeline';
    let id = base;
    let i = 2;
    while (taken(id)) id = `${base}-${i++}`;
    const value = {
      v: 1,
      kind: 'pipeline',
      id,
      title: t('guild.wf.pipeline.newTitle'),
      description: '',
      inputs: [],
      steps: [defaultPipelineStep('cmd', 'step_1')],
      requires: [],
    };
    this.drafts[key] = { value, base: '', isNew: true, dest };
    this.ui.wfSel = key;
    this.ui.wfMode[key] = 'form';
    this.sound('equip');
    this.syncTabs();
    this.rerender();
    const title = this.card.querySelector(`[data-fid="${CSS.escape(`${key}.title`)}"]`);
    if (title) {
      title.focus();
      title.select();
    }
  }

  // the preview: an example instruction, and the tasks t1… a RAID would make from it (POST workflows/preview, the
  // same expandWorkflow + normalizePlan as the RAID). getWf: the workflow as edited now; getCheck: its check
  wfPreviewBox(key, getWf, getCheck) {
    if (this.ui.wfObjective == null) this.ui.wfObjective = t('guild.wf.previewSample');
    const out = h('div.gd-wfprev-out', { role: 'status', 'aria-live': 'polite' });
    let timer = null;
    let seq = 0;
    const go = async () => {
      const my = ++seq;
      if (getCheck().errors.length) return out.replaceChildren(h('div.gd-dim', t('guild.wf.previewFix')));
      if (this.demo) return out.replaceChildren(h('div.gd-dim', t('guild.wf.previewDemo')));
      out.classList.add('busy');
      try {
        const r = await api('POST', `${API}/workflows/preview`, { workflow: stripWf(getWf()), objective: this.ui.wfObjective });
        if (my === seq) out.replaceChildren(...this.previewRows(r));
      } catch (err) {
        if (my === seq) out.replaceChildren(h('div.gd-wfprev-err', `✗ ${err.message}`));
      }
      if (my === seq) out.classList.remove('busy');
    };
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(go, 350);
    };
    const obj = this.input(
      this.ui.wfObjective,
      (val) => {
        this.ui.wfObjective = val;
        refresh();
      },
      { fid: `${key}.previewObjective`, maxLength: 300 },
    );
    const box = h('div.gd-wfprev', h('div.gd-wfprev-head', h('b', `▶ ${t('guild.wf.preview')}`), h('small', t('guild.wf.previewHelp'))), field(t('guild.wf.previewObjective'), obj, null, true), out);
    box.refresh = refresh;
    go();
    return box;
  }

  // the preview's rows: id, type, title, what it waits for, and its instructions ({{objective}} filled in)
  previewRows(r) {
    const tasks = (r && Array.isArray(r.tasks) ? r.tasks : []).filter(Boolean);
    const rows = tasks.map((tk) => {
      const tp = this.typeOf(tk.type);
      const waits = Array.isArray(tk.dependsOn) && tk.dependsOn.length ? t('guild.wf.previewWaits', { list: tk.dependsOn.join(', ') }) : t('guild.wf.previewFirst');
      return h(
        'div.gd-wfprev-task',
        { style: { '--c': tp.color || '#8f84b8' } },
        h('div.gd-wfprev-line', h('code', tk.id), h('span.gd-task-ico', { title: typeLabel(tp) }, tp.icon || '❔'), h('b', tk.title || tk.id), tk.profile ? h('span.gd-tag', tk.profile) : null, h('small.gd-dim', waits)),
        tk.spec ? h('div.gd-wfprev-spec', tk.spec) : h('div.gd-wfprev-spec.empty', t('guild.wf.previewEmpty')),
      );
    });
    if (r && r.total > tasks.length) rows.push(h('div.gd-wfprev-cut', `⚠ ${t('guild.wf.previewCut', { n: r.total - tasks.length, max: r.maxTasks })}`));
    if (!rows.length) rows.push(h('div.gd-dim', '—'));
    return rows;
  }

  newKey(wf, type) {
    const used = new Set(allTasks(wf).map((x) => x.key));
    const base = (String(type || 'k').match(/[a-z0-9]/) || ['k'])[0];
    if (!used.has(base)) return base;
    let n = 2;
    while (used.has(`${base}${n}`)) n++;
    return `${base}${n}`;
  }

  phaseCard(wf, ph, pi, { ro, live, key }) {
    const total = allTasks(wf).reduce((s, x) => s + countOf(x), 0);
    const card = h('div.gd-phase', { style: { '--pc': PHASE_COLORS[pi % PHASE_COLORS.length] } });
    const restruct = () => {
      live();
      this.tick();
      this.rerender();
    };
    card.append(
      h(
        'div.gd-phase-head',
        h('span.gd-phase-n', String(pi + 1)),
        this.input(
          ph.title,
          (val) => {
            ph.title = val;
            live();
          },
          { fid: `${key}.ph${pi}.title`, placeholder: t('guild.wf.phaseTitle'), maxLength: 24, disabled: ro, cls: 'gd-input.ph-title' },
        ),
        h(
          'label.gd-mini-field',
          h('small', t('guild.wf.phaseId')),
          this.input(
            ph.id,
            (val) => {
              ph.id = val.trim();
              live();
            },
            { fid: `${key}.ph${pi}.id`, mono: true, disabled: ro, maxLength: 16, cls: 'gd-input.tiny' },
          ),
        ),
        ro
          ? null
          : h(
              'span.gd-phase-tools',
              iconBtn(
                '▲',
                () => {
                  move(wf.phases, pi, -1);
                  restruct();
                },
                pi === 0,
                t('guild.up'),
              ),
              iconBtn(
                '▼',
                () => {
                  move(wf.phases, pi, 1);
                  restruct();
                },
                pi === wf.phases.length - 1,
                t('guild.down'),
              ),
              iconBtn(
                '✕',
                () => {
                  const gone = new Set(ph.tasks.map((x) => x.key));
                  wf.phases.splice(pi, 1);
                  this.scrubDeps(wf, gone);
                  restruct();
                },
                wf.phases.length === 1,
                t('guild.wf.removePhase'),
              ),
            ),
      ),
    );
    const earlier = wf.phases.slice(0, pi).flatMap((x) => x.tasks.map((tk) => tk.key));
    ph.tasks.forEach((tk, ti) => card.append(this.taskRow(wf, ph, pi, tk, ti, { ro, live, key, restruct, earlierKeys: [...earlier, ...ph.tasks.slice(0, ti).map((x) => x.key)] })));
    if (!ro) {
      card.append(
        h(
          'button.gd-add.small',
          {
            type: 'button',
            disabled: ph.tasks.length >= 8 || total >= 12,
            title: total >= 12 ? t('guild.wf.err.total', { n: total }) : null,
            on: {
              click: () => {
                const type = (this.types()[0] || { id: 'research' }).id;
                ph.tasks.push({ key: this.newKey(wf, type), type, count: 1, spec: null });
                this.sound('equip');
                restruct();
              },
            },
          },
          `+ ${t('guild.wf.addTask')}`,
        ),
      );
    }
    return card;
  }

  scrubDeps(wf, gone) {
    for (const x of allTasks(wf)) {
      if (!Array.isArray(x.dependsOn)) continue;
      const next = x.dependsOn.filter((k) => !gone.has(k));
      if (next.length) x.dependsOn = next;
      else delete x.dependsOn;
    }
  }

  taskRow(wf, ph, pi, tk, ti, { ro, live, key, restruct, earlierKeys }) {
    const tp = this.typeOf(tk.type);
    const fidp = `${key}.ph${pi}.t${ti}`;
    const row2 = h('div.gd-task', { style: { '--c': tp.color || '#8f84b8' } });
    const typeOpts = this.types().map((x) => ({ value: x.id, label: `${x.icon} ${typeLabel(x)}` }));
    if (!this.types().some((x) => x.id === tk.type)) typeOpts.push({ value: tk.type || '', label: `⚠ ${tk.type || '—'}` });
    const typeSel = select(
      typeOpts,
      tk.type,
      (val) => {
        tk.type = val;
        restruct();
      },
      'gd-select',
      { disabled: ro, 'aria-label': t('guild.wf.type') },
    );
    // renaming a key renames it in every dependsOn (on blur, so half-typed keys don't spread)
    const keyIn = this.input(
      tk.key,
      (val) => {
        tk.key = val.trim();
        live();
      },
      { fid: `${fidp}.key`, mono: true, disabled: ro, maxLength: 16, cls: 'gd-input.key' },
    );
    keyIn.title = t('guild.wf.keyHelp');
    let focusKey = tk.key;
    keyIn.addEventListener('focus', () => (focusKey = tk.key));
    keyIn.addEventListener('change', () => {
      const nk = tk.key;
      if (!focusKey || !nk || nk === focusKey || allTasks(wf).filter((x) => x.key === nk).length > 1) return;
      for (const x of allTasks(wf)) if (Array.isArray(x.dependsOn)) x.dependsOn = x.dependsOn.map((k) => (k === focusKey ? nk : k));
      for (const c of this.body.querySelectorAll('.gd-dep')) {
        if (c.dataset.dep === focusKey) {
          c.dataset.dep = nk;
          c.textContent = nk;
        }
      }
      focusKey = nk;
      live();
    });
    const counts = this.seg(
      [1, 2, 3, 4].map((n) => ({ value: n, label: `×${n}`, disabled: ro })),
      countOf(tk),
      (n) => {
        tk.count = n;
        restruct();
      },
      'count',
    );
    counts.title = t('guild.wf.countHelp');
    const profs = this.savedProfiles();
    const profOpts = [{ value: '', label: `⚖ ${t('guild.wf.byPolicy')}` }, ...profs.map((p) => ({ value: p.id, label: `${p.icon || '🗡'} ${p.name || p.id}` }))];
    if (tk.profile && !profs.some((p) => p.id === tk.profile)) profOpts.push({ value: tk.profile, label: `⚠ ${tk.profile}` });
    const profSel = select(
      profOpts,
      tk.profile || '',
      (val) => {
        if (val) tk.profile = val;
        else delete tk.profile;
        live();
      },
      'gd-select',
      { disabled: ro, 'aria-label': t('guild.wf.profile'), title: t('guild.wf.profileHelp') },
    );
    const rm = ro
      ? null
      : iconBtn(
          '✕',
          () => {
            ph.tasks.splice(ti, 1);
            this.scrubDeps(wf, new Set([tk.key]));
            restruct();
          },
          ph.tasks.length === 1,
          t('guild.wf.removeTask'),
        );
    row2.append(h('div.gd-task-line', h('span.gd-task-ico', { title: typeLabel(tp) }, tp.icon || '❔'), keyIn, typeSel, counts, profSel, h('span.gd-spacer'), tp.writes ? h('span.gd-tag.writes', { title: t('guild.types.writesHelp') }, '🌿') : null, rm));
    // the task's title in PARTY SELECT and the RAID (empty: "phase · type")
    row2.append(
      this.input(
        tk.title,
        (val) => {
          if (val.trim()) tk.title = val;
          else delete tk.title;
          live();
        },
        { fid: `${fidp}.title`, placeholder: t('guild.wf.taskTitlePh'), maxLength: 80, disabled: ro, cls: 'gd-input.gd-task-title' },
      ),
    );
    const spec = this.textarea(
      tk.spec,
      (val) => {
        if (val.trim()) tk.spec = val;
        else tk.spec = null;
        live();
      },
      { fid: `${fidp}.spec`, rows: 2, placeholder: t('guild.wf.specPh'), disabled: ro, maxLength: 4000 },
    );
    // {{objective}} at the caret: the RAID puts the instruction you send there
    const objBtn = h(
      'button.chip.mini.gd-obj',
      {
        type: 'button',
        disabled: ro,
        title: t('guild.wf.objectiveHelp'),
        on: {
          click: () => {
            const tag = '{{objective}}';
            const a = spec.selectionStart == null ? spec.value.length : spec.selectionStart;
            const b = spec.selectionEnd == null ? a : spec.selectionEnd;
            spec.value = `${spec.value.slice(0, a)}${tag}${spec.value.slice(b)}`;
            spec.focus();
            spec.setSelectionRange(a + tag.length, a + tag.length);
            spec.dispatchEvent(new Event('input'));
          },
        },
      },
      `+ {{objective}}`,
    );
    row2.append(h('div.gd-spec', spec, objBtn));
    // waits for: chips of earlier keys; none picked = the whole previous phase
    const deps = h('div.gd-deps', h('small', t('guild.wf.waitsFor')));
    const cur = Array.isArray(tk.dependsOn) ? tk.dependsOn : null;
    const options = [...new Set([...earlierKeys, ...(cur || [])])].filter((k) => k && k !== tk.key);
    const autoText = pi === 0 ? t('guild.wf.startsFirst') : t('guild.wf.depsAuto');
    if (!options.length) deps.append(h('span.gd-dim', autoText));
    else {
      const hint = h('span.gd-dim.gd-deps-hint', cur && cur.length ? '' : autoText);
      for (const k of options) {
        const on = !!cur && cur.includes(k);
        const c = h('button.gd-dep', { type: 'button', class: on ? 'on' : null, disabled: ro, 'aria-pressed': on ? 'true' : 'false', dataset: { dep: k } }, k);
        c.addEventListener('click', () => {
          const dk = c.dataset.dep;
          const list = Array.isArray(tk.dependsOn) ? tk.dependsOn.slice() : [];
          const i = list.indexOf(dk);
          if (i >= 0) list.splice(i, 1);
          else list.push(dk);
          if (list.length) tk.dependsOn = list;
          else delete tk.dependsOn;
          c.classList.toggle('on', i < 0);
          c.setAttribute('aria-pressed', i < 0 ? 'true' : 'false');
          hint.textContent = list.length ? '' : autoText;
          this.tick();
          live();
        });
        deps.append(c);
      }
      deps.append(hint);
    }
    row2.append(deps);
    return row2;
  }

  setWfMode(key, m, d, ro) {
    if (m === 'form') {
      const txt = this.ui.wfJson[key];
      if (!ro && txt != null) {
        let parsed = null;
        try {
          parsed = JSON.parse(txt);
        } catch {
          parsed = null;
        }
        if (!isFormable(parsed)) {
          this.status[key] = { cls: 'bad', text: `✗ ${t('guild.wf.fixJsonFirst')}` };
          this.sound('deny');
          this.rerender();
          return;
        }
        d.value = parsed;
      }
      delete this.ui.wfJson[key];
    } else this.ui.wfJson[key] = JSON.stringify(d.value, null, 2);
    this.ui.wfMode[key] = m;
    delete this.status[key];
    this.rerender();
  }

  newWorkflow(from) {
    const n = ++this.ui.newSeq;
    const key = `wf:new${n}`;
    const server = this.serverWorkflows();
    // a copy of a repository workflow goes into the repository too (the save destination can still be changed)
    const dest = from && String(from.id || '').startsWith('project:') && this.wfWorkspace() ? 'project' : 'global';
    const full = (id) => `${dest === 'project' ? 'project:' : ''}${id}`;
    const taken = (id) => server.some((w) => w.id === full(id)) || Object.keys(this.drafts).some((k) => k.startsWith('wf:') && this.drafts[k].value && this.drafts[k].value.id === id);
    const base = from ? `${String(from.id || 'workflow').replace(/^project:/, '').slice(0, 34)}-copy` : 'my-workflow';
    let id = base;
    let i = 2;
    while (taken(id)) id = `${base}-${i++}`;
    const types = this.types();
    const first = (types.find((x) => x.id === 'research') || types[0] || { id: 'research' }).id;
    const build = (types.find((x) => x.id === 'implement') || types[0] || { id: 'implement' }).id;
    const value = from
      ? { ...stripWf(from), id }
      : {
          v: 1,
          id,
          title: t('guild.wf.newTitle'),
          description: '',
          phases: [
            { id: 'scout', title: 'SCOUT', tasks: [{ key: 'r', type: first, count: 1, spec: '{{objective}}' }] },
            { id: 'build', title: 'BUILD', tasks: [{ key: 'i', type: build, count: 1, spec: null }] },
          ],
        };
    this.drafts[key] = { value, base: '', isNew: true, dest };
    this.ui.wfSel = key;
    this.ui.wfMode[key] = 'form';
    this.sound('equip');
    this.syncTabs();
    this.rerender();
    const title = this.card.querySelector(`[data-fid="${CSS.escape(`${key}.title`)}"]`);
    if (title) {
      title.focus();
      title.select();
    }
  }

  async refreshWorkflows(patch) {
    let fresh = null;
    if (!this.demo) {
      try {
        const ws = this.wfWorkspace();
        fresh = await api('GET', `${API}/workflows${ws ? `?workspace=${encodeURIComponent(ws)}` : ''}`);
        this.cache._wfLoadedFolder = ws || '';
      } catch {
        fresh = null;
      }
    }
    if (fresh && Array.isArray(fresh.workflows)) this.cache.workflows = fresh;
    else this.cache.workflows = { workflows: patch(this.serverWorkflows().slice()) };
  }

  // ?workspace= of a repository workflow ("project:<id>"): the selected folder, whose repository holds the file
  wfQuery(id) {
    const ws = this.wfWorkspace();
    return String(id).startsWith('project:') && ws ? `?workspace=${encodeURIComponent(ws)}` : '';
  }

  async saveWorkflow(key) {
    const d = this.drafts[key];
    const body = isPipelineWorkflow(d.value) ? cleanPipelineForApi(d.value) : stripWf(d.value);
    if (body.v == null) body.v = 1;
    // a new one goes where its save destination says; an existing one stays where it is
    const project = d.isNew ? d.dest === 'project' : String(d.origId || body.id).startsWith('project:');
    const bare = String(body.id || '').replace(/^project:/, '');
    const id = project ? `project:${bare}` : bare;
    body.id = bare;
    const r = await this.put(`${API}/workflows/${encodeURIComponent(id)}${this.wfQuery(id)}`, body);
    const saved = r && r.source ? r : { ...(r && (Array.isArray(r.phases) || Array.isArray(r.steps)) ? r : body), id };
    await this.refreshWorkflows((list) => {
      const entry = { ...saved, source: project ? 'project' : 'global', readOnly: false };
      const i = list.findIndex((w) => w.id === saved.id);
      if (i >= 0) list[i] = entry;
      else list.push(entry);
      return list;
    });
    delete this.drafts[key];
    delete this.ui.wfJson[key];
    const mode = this.ui.wfMode[key];
    delete this.ui.wfMode[key];
    const nk = `wf:${saved.id}`;
    if (mode) this.ui.wfMode[nk] = mode;
    if (mode === 'json') this.ui.wfJson[nk] = JSON.stringify(isPipelineWorkflow(saved) ? cleanPipelineForApi(saved) : stripWf(saved), null, 2);
    this.ui.wfSel = nk;
    this.onChanged('workflows', saved);
    return nk;
  }

  async deleteWorkflow(key, id) {
    try {
      await this.put(`${API}/workflows/${encodeURIComponent(id)}${this.wfQuery(id)}`, undefined, 'DELETE');
      await this.refreshWorkflows((list) => list.filter((w) => w.id !== id));
      delete this.drafts[key];
      delete this.status[key];
      delete this.ui.wfJson[key];
      this.ui.wfSel = null;
      this.sound('deny');
      this.toast(t('guild.wf.deleted', { id }), '#4fffb0');
      this.onChanged('workflows', null);
      if (this.isOpen && this.tab === 'workflows') this.rerender();
    } catch (err) {
      this.status[key] = { cls: 'bad', text: `✗ ${err.message}` };
      this.sound('deny');
      this.syncFoot();
    }
  }
}
