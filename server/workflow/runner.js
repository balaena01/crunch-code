// Persistent, resumable Pipeline Workflow runner (Phase 1A).
// Executes 6 step kinds: cmd, sh_batch, sh_probe, agent, gate, wait (ci | timer).
// Emits workflow.run.start / workflow.run.update / workflow.run.end to the session stream and LOG.
// All external executors (shHost, runAgent, pollCi, runCommand) support dependency injection for mock tests.
import path from 'node:path';
import { execFile } from 'node:child_process';
import { DATA_DIR } from '../settings.js';
import { requestApproval } from '../approvals.js';
import { describeForApproval, executeTool, scratchDirOf } from '../tools.js';
import { runGuarded as defaultRunGuarded, runBatchGuarded as defaultRunBatchGuarded } from '../sh/gate.js';
import { resolveBin, runBin } from '../harness/bin.js';
import { githubOf, scrub } from '../gm/ci.js';
import { WorkflowRunStore, newRunId } from './store.js';
import { isPipelineWorkflow, renderTemplate, shellQuoteValue } from './schema.js';

const OUT_MAX = 16000;
const DIGEST_THRESHOLD = 2000;
const CI_BAD = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

function httpErr(status, message, extra = null) {
  return Object.assign(new Error(message), { status, ...(extra || {}) });
}

function short(s, n = 160) {
  const clean = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return clean.length > n ? `${clean.slice(0, n - 1)}…` : clean;
}

function clipOut(s, max = OUT_MAX) {
  const str = String(s == null ? '' : s);
  if (str.length <= max) return str;
  const head = Math.floor(max * 0.6);
  const tail = max - head - 40;
  return `${str.slice(0, head)}\n… [${str.length - head - tail} chars omitted] …\n${str.slice(-tail)}`;
}

function clipDigest(s, max = DIGEST_THRESHOLD) {
  const str = String(s == null ? '' : s).trim();
  if (str.length <= max) return str;
  const lines = str.split(/\r?\n/);
  if (lines.length > 40) {
    const head = lines.slice(0, 15).join('\n');
    const tail = lines.slice(-20).join('\n');
    const combined = `${head}\n… [${lines.length - 35} lines omitted] …\n${tail}`;
    return combined.length <= max ? combined : clipOut(combined, max);
  }
  return clipOut(str, max);
}

function execGit(args, cwd) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 10000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : String(stdout || '').trim());
    });
  });
}

async function defaultGitInfo(workspace) {
  if (!workspace) return { branch: '', head: '', root: workspace || '', githubSlug: '' };
  const root = (await execGit(['rev-parse', '--show-toplevel'], workspace)) || workspace;
  const branchRaw = (await execGit(['rev-parse', '--abbrev-ref', 'HEAD'], root)) || '';
  const head = (await execGit(['rev-parse', 'HEAD'], root)) || '';
  let repo = githubOf(await execGit(['remote', 'get-url', 'origin'], root));
  if (!repo) {
    const remotes = String((await execGit(['remote'], root)) || '').split(/\s+/).filter(Boolean);
    for (const r of remotes) {
      repo = githubOf(await execGit(['remote', 'get-url', r], root));
      if (repo) break;
    }
  }
  return {
    branch: branchRaw === 'HEAD' ? '' : branchRaw,
    head,
    root,
    githubSlug: repo ? repo.slug : '',
  };
}

// Default GitHub Actions CI poller via execFile('gh', ...) — never through a shell.
async function defaultPollCi({ workspace, ref, workflow, secrets = [] }) {
  const info = await defaultGitInfo(workspace);
  if (!info.githubSlug) {
    return { state: 'error', error: 'No GitHub remote found for this repository', runs: [] };
  }
  let sha = ref || info.head;
  if (sha && !/^[0-9a-f]{7,40}$/i.test(sha)) {
    sha = (await execGit(['rev-parse', '--verify', `${sha}^{commit}`], info.root)) || sha;
  }
  if (!sha) return { state: 'error', error: 'Could not resolve git commit SHA for CI wait', runs: [] };

  const bin = resolveBin('gh', 'GH_BIN', { keep: /^(GH|GITHUB|FAKE_GH)_/i });
  if (!bin) return { state: 'error', error: 'gh CLI is not installed', runs: [] };

  const r = await runBin(
    bin,
    ['run', 'list', '-R', info.githubSlug, '--commit', sha, '--json', 'databaseId,name,workflowName,status,conclusion,url', '--limit', '30'],
    { cwd: info.root, timeout: 30000 },
  );
  if (r.code !== 0) {
    return {
      state: 'error',
      error: scrub(String(r.stderr || r.stdout || `gh exited ${r.code}`).trim().split(/\r?\n/).pop(), secrets).slice(0, 240),
      runs: [],
    };
  }
  let list;
  try {
    list = JSON.parse(r.stdout || '[]');
  } catch {
    return { state: 'error', error: 'Invalid JSON from gh run list', runs: [] };
  }
  if (!Array.isArray(list)) return { state: 'error', error: 'Unexpected gh run list output', runs: [] };

  const filtered = workflow
    ? list.filter((x) => {
        const want = workflow.toLowerCase();
        return String(x.workflowName || '').toLowerCase() === want || String(x.name || '').toLowerCase() === want;
      })
    : list;

  const runs = filtered.map((x) => ({
    id: x.databaseId,
    name: String(x.workflowName || x.name || 'CI').slice(0, 80),
    status: String(x.status || ''),
    conclusion: String(x.conclusion || ''),
    url: String(x.url || ''),
  }));

  if (!runs.length) return { state: 'pending', runs: [] };
  if (!runs.every((x) => x.status === 'completed')) return { state: 'pending', runs };

  const failed = runs.filter((x) => CI_BAD.has(x.conclusion));
  if (failed.length) {
    return {
      state: 'failure',
      runs,
      failed,
      error: failed.map((x) => `${x.name} (${x.conclusion || 'failed'}${x.url ? ` ${x.url}` : x.id ? ` #${x.id}` : ''})`).join(', '),
    };
  }
  if (runs.some((x) => x.conclusion === 'cancelled')) {
    const cancelled = runs.filter((x) => x.conclusion === 'cancelled');
    return {
      state: 'cancelled',
      runs,
      failed: cancelled,
      error: cancelled.map((x) => `${x.name} (cancelled${x.url ? ` ${x.url}` : x.id ? ` #${x.id}` : ''})`).join(', '),
    };
  }
  return { state: 'success', runs };
}

function summarizeStep(s) {
  return {
    id: s.id,
    title: s.title,
    kind: s.kind,
    status: s.status,
    summary: s.summary || '',
    note: s.note || '',
    durationMs: s.durationMs ?? null,
    ...(s.error ? { error: s.error } : {}),
    ...(s.errorCode ? { errorCode: s.errorCode } : {}),
    ...(s.requiredExtension ? { requiredExtension: s.requiredExtension } : {}),
    ...(s.gate ? { gate: s.gate } : {}),
    ...(s.wait ? { wait: s.wait } : {}),
    ...(Array.isArray(s.jobs) ? { jobs: s.jobs } : {}),
    ...(s.turnId ? { turnId: s.turnId } : {}),
  };
}

export class WorkflowRunner {
  constructor({
    runsDir = path.join(DATA_DIR, 'workflow-runs'),
    orchStore = null,
    sessionStore = null,
    shHost = null,
    settings = null,
    runCommand = null,
    runGuardedFn = null,
    runBatchGuardedFn = null,
    runAgent = null,
    pollCi = null,
    getGitInfo = null,
    approve = null,
    secrets = () => [],
    now = () => Date.now(),
    ciPollMs = 15000,
  } = {}) {
    this.store = new WorkflowRunStore({ dir: runsDir });
    this.orchStore = orchStore;
    this.sessionStore = sessionStore;
    this.shHost = shHost;
    this.settings = settings;
    this.runCommandFn = runCommand;
    this.runGuardedFn = runGuardedFn || defaultRunGuarded;
    this.runBatchGuardedFn = runBatchGuardedFn || defaultRunBatchGuarded;
    this.runAgentFn = runAgent;
    this.pollCiFn = pollCi || defaultPollCi;
    this.getGitInfoFn = getGitInfo || defaultGitInfo;
    this.approveFn = approve;
    this.secrets = secrets;
    this.now = now;
    this.ciPollMs = ciPollMs;

    this.active = new Map(); // runId → { run, ac, timer, driving }
  }

  isShAvailable() {
    if (this.settings && this.settings.crunchSh === false) return false;
    return !!(this.shHost && typeof this.shHost.isAvailable === 'function' && this.shHost.isAvailable());
  }

  sessionOf(sessionId) {
    if (!this.sessionStore || !sessionId) return null;
    if (typeof this.sessionStore.get === 'function') {
      try {
        return this.sessionStore.get(sessionId);
      } catch {
        return null;
      }
    }
    return this.sessionStore.sessions && this.sessionStore.sessions.get ? this.sessionStore.sessions.get(sessionId) : null;
  }

  sessionPermission(sessionId) {
    const s = this.sessionOf(sessionId);
    return (s && s.permission) || (this.settings && this.settings.defaultPermission) || 'ask';
  }

  emitSession(run, ev) {
    const ss = this.sessionStore;
    if (!ss || !run.sessionId) return;
    const payload = { t: this.now(), ...ev, sessionId: run.sessionId, runId: run.id };
    const s = this.sessionOf(run.sessionId);
    if (s && ss.runs && typeof ss.runs.get === 'function') {
      const liveTurn = ss.runs.get(s.id);
      if (liveTurn && typeof ss.onEvent === 'function') {
        ss.onEvent(s, liveTurn, payload);
        return;
      }
    }
    if (s && Array.isArray(s.turns) && s.turns.length && typeof ss.noteTurn === 'function') {
      const last = s.turns[s.turns.length - 1];
      if (last && ss.noteTurn(s.id, last.id, payload)) return;
    }
    if (typeof ss.tell === 'function') ss.tell(payload);
  }

  publicView(run) {
    if (!run) return null;
    return {
      id: run.id,
      workflowId: run.workflowId,
      workflowTitle: run.workflowTitle,
      kind: 'pipeline',
      sessionId: run.sessionId,
      workspace: run.workspace,
      objective: run.objective,
      inputs: run.inputs || {},
      status: run.status,
      currentStepId: run.currentStepId || null,
      currentStepIndex: run.currentStepIndex ?? 0,
      startedAt: run.startedAt,
      updatedAt: run.updatedAt,
      endedAt: run.endedAt || null,
      durationMs: (run.endedAt || this.now()) - (run.startedAt || this.now()),
      error: run.error || null,
      errorCode: run.errorCode || null,
      requiredExtension: run.requiredExtension || null,
      outputs: run.outputs || {},
      steps: (run.steps || []).map((s) => ({
        ...summarizeStep(s),
        out: s.out || '',
      })),
    };
  }

  list({ sessionId = null, limit = 50 } = {}) {
    const byId = new Map();
    for (const r of this.store.list({ sessionId, limit })) byId.set(r.id, r);
    for (const { run } of this.active.values()) {
      if (!sessionId || run.sessionId === sessionId) byId.set(run.id, run);
    }
    const all = [...byId.values()].sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
    return (limit > 0 ? all.slice(0, limit) : all).map((r) => this.publicView(r));
  }

  get(runId) {
    const slot = this.active.get(runId);
    const run = slot ? slot.run : this.store.get(runId);
    return this.publicView(run);
  }

  loadRun(runId) {
    const slot = this.active.get(runId);
    if (slot) return slot.run;
    return this.store.get(runId);
  }

  ensureSlot(run) {
    let slot = this.active.get(run.id);
    if (!slot) {
      slot = { run, ac: new AbortController(), timer: null, driving: false };
      this.active.set(run.id, slot);
    } else {
      slot.run = run;
    }
    return slot;
  }

  clearSlotTimer(runId) {
    const slot = this.active.get(runId);
    if (slot && slot.timer) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
  }

  saveRun(run) {
    run.updatedAt = this.now();
    this.store.save(run);
    return run;
  }

  // Restore persisted runs on server boot:
  //   - 'running'      → 'interrupted' (user can resume from the interrupted step)
  //   - 'waiting_gate' → kept in waiting_gate state (ready for /gate)
  //   - 'waiting'      → re-arm timer or CI polling
  restore() {
    const runs = this.store.list({ limit: 200 });
    const restored = { interrupted: 0, waitingGate: 0, waiting: 0 };
    for (const run of runs) {
      if (run.status === 'running') {
        run.status = 'interrupted';
        run.error = run.error || 'Interrupted by server restart';
        const cur = run.steps && run.steps[run.currentStepIndex];
        if (cur && cur.status === 'running') {
          cur.status = 'failed';
          cur.error = 'Interrupted by server restart';
          cur.endedAt = this.now();
        }
        this.saveRun(run);
        restored.interrupted++;
      } else if (run.status === 'waiting_gate') {
        this.ensureSlot(run);
        restored.waitingGate++;
      } else if (run.status === 'waiting') {
        const slot = this.ensureSlot(run);
        this.resumeWaitStep(run, slot);
        restored.waiting++;
      }
    }
    return restored;
  }

  stopAll() {
    for (const [id, slot] of this.active) {
      if (slot.timer) clearTimeout(slot.timer);
      slot.timer = null;
      if (slot.ac && !slot.ac.signal.aborted) slot.ac.abort();
      this.active.delete(id);
    }
  }

  // Dry-run preview: validates inputs, expands templates, checks crunch-sh availability and FULL ACCESS gate skips
  // without executing any step or writing a run file.
  async previewRun({ sessionId = null, workflowId, folder = null, objective = '', inputs = {} } = {}) {
    const s = sessionId ? this.sessionOf(sessionId) : null;
    if (sessionId && !s) throw httpErr(404, `Session not found: ${sessionId}`, { key: 'err.sessionUnknown' });
    const workspace = (s && s.workspace) || (folder ? path.resolve(String(folder)) : null);
    if (!workspace) throw httpErr(400, 'Session or folder workspace is required', { key: 'err.workflow.noWorkspace' });

    const wid = String(workflowId || '').trim();
    if (!wid) throw httpErr(400, 'workflowId is required', { key: 'err.orch.workflowUnknown', vars: { id: '' } });
    const wf = this.orchStore && typeof this.orchStore.workflow === 'function' ? this.orchStore.workflow(wid, workspace) : null;
    if (!wf) throw httpErr(404, `Workflow not found: ${wid}`, { key: 'err.orch.workflowUnknown', vars: { id: wid } });
    if (!isPipelineWorkflow(wf)) {
      throw httpErr(400, `Workflow "${wid}" is a RAID workflow, not a pipeline workflow.`, {
        key: 'err.workflow.notPipeline',
        vars: { id: wid },
      });
    }

    const warnings = [];
    const resolvedInputs = {};
    const given = inputs && typeof inputs === 'object' && !Array.isArray(inputs) ? inputs : {};
    for (const def of wf.inputs || []) {
      const raw = Object.prototype.hasOwnProperty.call(given, def.key) ? given[def.key] : def.default;
      const val = raw == null ? '' : String(raw);
      if (def.required && !val.trim()) {
        warnings.push(`Missing required input: ${def.key}`);
      }
      resolvedInputs[def.key] = val;
    }
    for (const [k, v] of Object.entries(given)) {
      if (!Object.prototype.hasOwnProperty.call(resolvedInputs, k) && /^[a-z0-9][a-z0-9_-]{0,23}$/.test(k)) {
        resolvedInputs[k] = String(v == null ? '' : v);
      }
    }

    let branch = '';
    try {
      const info = await this.getGitInfoFn(workspace);
      branch = (info && info.branch) || '';
    } catch {
      branch = '';
    }

    const tplCtx = {
      objective: String(objective == null ? '' : objective).slice(0, 4000),
      inputs: resolvedInputs,
      steps: {},
      branch,
      folder: workspace,
    };
    const shAvailable = this.isShAvailable();
    const permission = s ? this.sessionPermission(s.id) : (this.settings && this.settings.defaultPermission) || 'ask';

    let warnedSh = false;
    const steps = wf.steps.map((st) => {
      const item = { id: st.id, title: st.title, kind: st.kind };
      if (st.kind === 'cmd') {
        item.resolvedCmd = renderTemplate(st.cmd, tplCtx, { shellQuote: true, preserveSteps: true }).trim();
        if (st.digest) item.digest = true;
      } else if (st.kind === 'sh_batch') {
        item.requiresCrunchSh = true;
        const jobs = (st.jobs || []).map((j) => ({
          ...(j.id ? { id: j.id } : {}),
          resolvedCmd: renderTemplate(j.cmd, tplCtx, { shellQuote: true, preserveSteps: true }).trim(),
          ...(j.after ? { after: j.after } : {}),
          ...(j.after_any ? { after_any: j.after_any } : {}),
        }));
        item.jobs = jobs;
        item.resolvedCmd = jobs.map((j) => j.resolvedCmd).join(' && ');
        if (!shAvailable) {
          item.blockedReason = 'crunch_sh_required';
          if (!warnedSh) {
            warnings.push('Crunch Sh extension is not installed; sh_batch/sh_probe steps will stop with crunch_sh_required.');
            warnedSh = true;
          }
        }
      } else if (st.kind === 'sh_probe') {
        item.requiresCrunchSh = true;
        const target = renderTemplate(st.target, tplCtx, { preserveSteps: true }).trim();
        const args = ['probe'];
        if (st.wait === true) args.push('--wait');
        else if (typeof st.wait === 'number' && st.wait > 0) args.push('--wait', String(st.wait));
        if (st.tcp) args.push('--tcp');
        if (st.method === 'HEAD') args.push('-X', 'HEAD');
        if (target) args.push(shellQuoteValue(target));
        item.resolvedCmd = args.join(' ');
        if (!shAvailable) {
          item.blockedReason = 'crunch_sh_required';
          if (!warnedSh) {
            warnings.push('Crunch Sh extension is not installed; sh_batch/sh_probe steps will stop with crunch_sh_required.');
            warnedSh = true;
          }
        }
      } else if (st.kind === 'agent') {
        item.resolvedPrompt = renderTemplate(st.prompt, tplCtx, { preserveSteps: true }).trim();
      } else if (st.kind === 'gate') {
        const mode = st.mode || 'confirm';
        item.mode = mode;
        item.always = !!st.always;
        if (Array.isArray(st.options) && st.options.length) item.options = st.options.slice();
        item.resolvedPrompt = renderTemplate(st.prompt || st.title, tplCtx, { preserveSteps: true }).trim();
        item.willSkipInFull = permission === 'full' && !st.always && mode !== 'choice';
      } else if (st.kind === 'wait') {
        item.waitKind = st.waitKind;
        if (st.waitKind === 'timer') item.seconds = st.seconds;
        else {
          if (st.ref) item.ref = renderTemplate(st.ref, tplCtx, { preserveSteps: true }).trim();
          if (st.workflow) item.workflow = renderTemplate(st.workflow, tplCtx, { preserveSteps: true }).trim();
        }
      }
      return item;
    });

    return {
      workflow: {
        id: wf.id,
        title: wf.title || wf.id,
        kind: 'pipeline',
        requires: wf.requires || [],
      },
      shAvailable,
      permission,
      warnings,
      steps,
    };
  }

  // Start a new pipeline workflow run on a session.
  async start({ sessionId, workflowId, objective = '', inputs = {} } = {}) {
    if (!sessionId) throw httpErr(400, 'sessionId is required', { key: 'err.workflow.sessionRequired' });
    const s = this.sessionOf(sessionId);
    if (!s) throw httpErr(404, `Session not found: ${sessionId}`, { key: 'err.sessionUnknown' });
    const workspace = s.workspace;
    if (!workspace) throw httpErr(400, 'Session has no workspace', { key: 'err.workflow.noWorkspace' });

    const wid = String(workflowId || '').trim();
    if (!wid) throw httpErr(400, 'workflowId is required', { key: 'err.orch.workflowUnknown', vars: { id: '' } });
    const wf = this.orchStore && typeof this.orchStore.workflow === 'function' ? this.orchStore.workflow(wid, workspace) : null;
    if (!wf) throw httpErr(404, `Workflow not found: ${wid}`, { key: 'err.orch.workflowUnknown', vars: { id: wid } });
    if (!isPipelineWorkflow(wf)) {
      throw httpErr(400, `Workflow "${wid}" is a RAID workflow, not a pipeline workflow.`, {
        key: 'err.workflow.notPipeline',
        vars: { id: wid },
      });
    }

    // Resolve inputs with defaults and required checks
    const resolvedInputs = {};
    const given = inputs && typeof inputs === 'object' && !Array.isArray(inputs) ? inputs : {};
    for (const def of wf.inputs || []) {
      const raw = Object.prototype.hasOwnProperty.call(given, def.key) ? given[def.key] : def.default;
      const val = raw == null ? '' : String(raw);
      if (def.required && !val.trim()) {
        throw httpErr(400, `Missing required input: ${def.key}`, { key: 'err.workflow.inputRequired', vars: { key: def.key } });
      }
      resolvedInputs[def.key] = val;
    }
    // Pass through extra user inputs safely (stringified)
    for (const [k, v] of Object.entries(given)) {
      if (!Object.prototype.hasOwnProperty.call(resolvedInputs, k) && /^[a-z0-9][a-z0-9_-]{0,23}$/.test(k)) {
        resolvedInputs[k] = String(v == null ? '' : v);
      }
    }

    const now = this.now();
    const run = {
      v: 1,
      id: newRunId(),
      workflowId: wf.id,
      workflowTitle: wf.title || wf.id,
      kind: 'pipeline',
      sessionId: s.id,
      workspace,
      objective: String(objective == null ? '' : objective).slice(0, 4000),
      inputs: resolvedInputs,
      status: 'running',
      currentStepId: wf.steps[0] ? wf.steps[0].id : null,
      currentStepIndex: 0,
      startedAt: now,
      updatedAt: now,
      endedAt: null,
      error: null,
      errorCode: null,
      requiredExtension: null,
      outputs: {},
      steps: wf.steps.map((st) => ({
        id: st.id,
        title: st.title,
        kind: st.kind,
        status: 'pending',
        startedAt: null,
        endedAt: null,
        durationMs: null,
        summary: '',
        out: '',
        note: '',
        error: null,
        errorCode: null,
        requiredExtension: null,
        gate: null,
        wait: null,
      })),
      workflow: {
        id: wf.id,
        title: wf.title,
        description: wf.description || '',
        kind: 'pipeline',
        inputs: wf.inputs || [],
        steps: wf.steps,
        requires: wf.requires || [],
      },
    };

    this.saveRun(run);
    this.ensureSlot(run);
    this.emitSession(run, {
      type: 'workflow.run.start',
      workflowId: run.workflowId,
      workflowTitle: run.workflowTitle,
      status: run.status,
      steps: run.steps.map(summarizeStep),
    });

    // Drive asynchronously so HTTP caller gets runId right away (callers in tests can await waitForSettlement)
    this.kickDrive(run);
    return this.publicView(run);
  }

  // Helper primarily for tests: waits until the run reaches a non-running state (waiting_gate, waiting, completed, failed, cancelled, interrupted).
  waitUntilSettled(runId, timeoutMs = 15000) {
    const start = Date.now();
    return new Promise((resolve, reject) => {
      const tick = () => {
        const r = this.loadRun(runId);
        if (!r) return reject(new Error(`Run ${runId} disappeared`));
        const slot = this.active.get(runId);
        if (r.status !== 'running' && (!slot || !slot.driving)) return resolve(this.publicView(r));
        if (Date.now() - start > timeoutMs) return reject(new Error(`Timeout waiting for run ${runId} (status=${r.status})`));
        setTimeout(tick, 15);
      };
      tick();
    });
  }

  kickDrive(run) {
    const slot = this.ensureSlot(run);
    if (slot.driving) return;
    slot.driving = true;
    setImmediate(() => {
      this.drive(run, slot)
        .catch((err) => {
          if (run.status === 'running') {
            this.failRun(run, String((err && err.message) || err));
          }
        })
        .finally(() => {
          slot.driving = false;
          if (['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status)) {
            this.clearSlotTimer(run.id);
            this.active.delete(run.id);
          }
        });
    });
  }

  async buildTemplateContext(run) {
    let branch = '';
    try {
      const info = await this.getGitInfoFn(run.workspace);
      branch = (info && info.branch) || '';
    } catch {
      branch = '';
    }
    return {
      objective: run.objective || '',
      inputs: run.inputs || {},
      steps: run.outputs || {},
      branch,
      folder: run.workspace || '',
    };
  }

  makeApprove(run, signal) {
    if (typeof this.approveFn === 'function') return this.approveFn;
    const mode = this.sessionPermission(run.sessionId);
    const fn = (opts) =>
      requestApproval({
        ...opts,
        scope: run.sessionId,
        mode,
        signal: opts.signal || signal,
        emit: (ev) => this.emitSession(run, ev),
      });
    fn.mode = () => this.sessionPermission(run.sessionId);
    fn.full = () => this.sessionPermission(run.sessionId) === 'full';
    return fn;
  }

  async drive(run, slot) {
    while (run.status === 'running' && run.currentStepIndex < run.steps.length) {
      if (slot.ac.signal.aborted) {
        this.cancelInternal(run);
        return;
      }
      const idx = run.currentStepIndex;
      const stepDef = run.workflow.steps[idx];
      const stepState = run.steps[idx];
      run.currentStepId = stepDef.id;

      // Skip already completed/skipped steps (for example on resume)
      if (stepState.status === 'done' || stepState.status === 'skipped') {
        run.currentStepIndex++;
        continue;
      }

      stepState.status = 'running';
      stepState.startedAt = this.now();
      stepState.endedAt = null;
      stepState.durationMs = null;
      stepState.error = null;
      stepState.errorCode = null;
      stepState.requiredExtension = null;
      this.saveRun(run);
      this.emitUpdate(run, stepState);

      const tplCtx = await this.buildTemplateContext(run);
      if (slot.ac.signal.aborted || run.status !== 'running') return;

      let outcome;
      try {
        if (stepDef.kind === 'cmd') outcome = await this.execCmd(run, stepDef, tplCtx, slot.ac.signal);
        else if (stepDef.kind === 'sh_batch') outcome = await this.execShBatch(run, stepDef, tplCtx, slot.ac.signal);
        else if (stepDef.kind === 'sh_probe') outcome = await this.execShProbe(run, stepDef, tplCtx, slot.ac.signal);
        else if (stepDef.kind === 'agent') outcome = await this.execAgent(run, stepDef, tplCtx, slot.ac.signal);
        else if (stepDef.kind === 'gate') outcome = await this.execGate(run, stepDef, stepState, tplCtx);
        else if (stepDef.kind === 'wait') outcome = await this.execWait(run, stepDef, stepState, tplCtx, slot);
        else outcome = { ok: false, error: `Unknown step kind: ${stepDef.kind}` };
      } catch (err) {
        outcome = { ok: false, error: String((err && err.message) || err), out: '' };
      }

      if (slot.ac.signal.aborted || run.status === 'cancelled') {
        if (run.status !== 'cancelled') this.cancelInternal(run);
        return;
      }

      // Paused step (gate or async wait): stop driving loop cleanly until resumed by API or timer
      if (outcome && outcome.paused) {
        return;
      }

      const endAt = this.now();
      stepState.endedAt = endAt;
      stepState.durationMs = Math.max(0, endAt - (stepState.startedAt || endAt));
      stepState.out = clipOut(outcome.out || '');
      stepState.summary = short(outcome.summary || (outcome.ok ? 'ok' : outcome.error || 'failed'), 160);
      if (outcome.note) stepState.note = String(outcome.note);
      if (Array.isArray(outcome.jobs)) stepState.jobs = outcome.jobs;
      if (outcome.turnId) stepState.turnId = outcome.turnId;

      if (outcome.skipped) {
        stepState.status = 'skipped';
        run.outputs[stepDef.id] = { out: stepState.out, ok: true, status: 'skipped', ...(stepState.note ? { note: stepState.note } : {}) };
        run.currentStepIndex++;
        this.saveRun(run);
        this.emitUpdate(run, stepState);
        continue;
      }

      if (outcome.ok) {
        stepState.status = 'done';
        run.outputs[stepDef.id] = { out: stepState.out, ok: true, status: 'done' };
        run.currentStepIndex++;
        this.saveRun(run);
        this.emitUpdate(run, stepState);
        continue;
      }

      // Step failed
      stepState.status = 'failed';
      stepState.error = short(outcome.error || 'Step failed', 400);
      if (outcome.errorCode) stepState.errorCode = outcome.errorCode;
      if (outcome.requiredExtension) stepState.requiredExtension = outcome.requiredExtension;
      run.outputs[stepDef.id] = { out: stepState.out, ok: false, status: 'failed', error: stepState.error };

      if (stepDef.continueOnFail) {
        run.currentStepIndex++;
        this.saveRun(run);
        this.emitUpdate(run, stepState);
        continue;
      }

      this.failRun(run, stepState.error, {
        errorCode: stepState.errorCode || null,
        requiredExtension: stepState.requiredExtension || null,
      });
      return;
    }

    if (run.status === 'running' && run.currentStepIndex >= run.steps.length) {
      run.status = 'completed';
      run.currentStepId = null;
      run.endedAt = this.now();
      this.saveRun(run);
      this.emitEnd(run);
    }
  }

  emitUpdate(run, stepState) {
    this.emitSession(run, {
      type: 'workflow.run.update',
      workflowId: run.workflowId,
      status: run.status,
      currentStepId: run.currentStepId,
      step: stepState ? summarizeStep(stepState) : null,
      steps: run.steps.map(summarizeStep),
    });
  }

  emitEnd(run) {
    this.emitSession(run, {
      type: 'workflow.run.end',
      workflowId: run.workflowId,
      status: run.status,
      error: run.error || null,
      errorCode: run.errorCode || null,
      requiredExtension: run.requiredExtension || null,
      steps: run.steps.map(summarizeStep),
      durationMs: Math.max(0, (run.endedAt || this.now()) - (run.startedAt || this.now())),
    });
  }

  failRun(run, error, { errorCode = null, requiredExtension = null } = {}) {
    run.status = 'failed';
    run.error = short(error || 'Workflow failed', 400);
    run.errorCode = errorCode;
    run.requiredExtension = requiredExtension;
    run.endedAt = this.now();
    this.saveRun(run);
    this.emitEnd(run);
  }

  cancelInternal(run) {
    this.clearSlotTimer(run.id);
    const cur = run.steps[run.currentStepIndex];
    if (cur && (cur.status === 'running' || cur.status === 'waiting_gate' || cur.status === 'waiting')) {
      cur.status = 'cancelled';
      cur.endedAt = this.now();
      cur.durationMs = Math.max(0, cur.endedAt - (cur.startedAt || cur.endedAt));
    }
    run.status = 'cancelled';
    run.endedAt = this.now();
    this.saveRun(run);
    this.emitEnd(run);
  }

  // ── Step 1: cmd ────────────────────────────────────────────────────────
  async execCmd(run, step, tplCtx, signal) {
    const cmd = renderTemplate(step.cmd, tplCtx, { shellQuote: true }).trim();
    if (!cmd) return { ok: false, error: 'Rendered command is empty', out: '' };
    const timeoutMs = (step.timeoutSec || 120) * 1000;
    const scratch = this.scratchFor(run.sessionId);
    const approve = this.makeApprove(run, signal);

    if (this.isShAvailable()) {
      const shCtx = {
        client: this.shHost.client,
        scope: run.sessionId,
        turnId: run.id,
        workspace: run.workspace,
        scratch,
        roots: scratch ? [scratch] : [],
        approve,
        emit: (ev) => this.emitSession(run, ev),
        onPush: this.shHost.onPush || null,
        signal,
        why: `Workflow ${run.workflowTitle}: ${step.title}`,
      };
      const res = await this.runGuardedFn(shCtx, {
        cmd,
        ...(step.cwd ? { cwd: step.cwd } : {}),
        timeout_ms: timeoutMs,
      });
      let out = String(res.output || '');
      if (step.digest && out.length > DIGEST_THRESHOLD) {
        out = await this.digestWithSh(shCtx, out, res.spill_path || null, signal);
      }
      return {
        ok: !!res.ok,
        out,
        summary: res.summary || (res.ok ? 'exit 0' : 'failed'),
        ...(res.ok ? {} : { error: res.summary || 'Command failed' }),
      };
    }

    // Fallback without crunch-sh: check prohibitions/approval then execute via executeTool (crunchSh: false)
    const cwd = step.cwd ? path.resolve(run.workspace, step.cwd) : run.workspace;
    if (typeof this.runCommandFn === 'function') {
      const res = await this.runCommandFn({ cmd, cwd, timeoutMs, signal, approve, run, step });
      let out = String((res && res.output) || '');
      if (step.digest && out.length > DIGEST_THRESHOLD) out = clipDigest(out);
      return {
        ok: !!(res && res.ok),
        out,
        summary: (res && res.summary) || (res && res.ok ? 'exit 0' : 'failed'),
        ...(res && res.ok ? {} : { error: (res && (res.error || res.summary)) || 'Command failed' }),
      };
    }

    const args = { command: cmd, timeout_ms: timeoutMs };
    const details = await describeForApproval('run_command', args, cwd, { roots: scratch ? [scratch] : [] });
    details.why = `Workflow ${run.workflowTitle}: ${step.title}`;
    let reason = null;
    const decision = await approve({
      id: `wf_${run.id}_${step.id}`,
      tool: 'run_command',
      emit: (ev) => this.emitSession(run, ev),
      signal,
      details,
      onBlocked: (r) => (reason = r),
    });
    if (decision === 'deny') {
      const msgText = reason || 'Denied by permission policy or user';
      return { ok: false, out: msgText, summary: reason ? 'stopped by prohibition' : 'denied', error: msgText };
    }
    const res = await executeTool('run_command', args, cwd, signal, {
      crunchSh: false,
      roots: scratch ? [scratch] : [],
      ...(scratch ? { env: { CRUNCH_SCRATCH: scratch } } : {}),
    });
    let out = String((res && res.output) || '');
    if (step.digest && out.length > DIGEST_THRESHOLD) out = clipDigest(out);
    return {
      ok: !!(res && res.ok),
      out,
      summary: (res && res.summary) || (res && res.ok ? 'exit 0' : 'failed'),
      ...(res && res.ok ? {} : { error: (res && res.summary) || 'Command failed' }),
    };
  }

  async digestWithSh(shCtx, rawOut, spillPath, signal) {
    try {
      if (spillPath && this.shHost && this.shHost.client && typeof this.shHost.client.run === 'function') {
        const dr = await this.shHost.client.run(
          {
            cmd: `smart_digest ${shellQuoteValue(spillPath)}`,
            cwd: shCtx.workspace,
            timeout_ms: 15000,
          },
          { signal },
        );
        const digested = String((dr && (dr.text || dr.stdout)) || '').trim();
        if (digested) return digested;
      }
    } catch {
      /* fall through to deterministic digest clip */
    }
    return clipDigest(rawOut);
  }

  // ── Step 2: sh_batch (crunch-sh required) ──────────────────────────────
  async execShBatch(run, step, tplCtx, signal) {
    if (!this.isShAvailable()) {
      return {
        ok: false,
        out: '',
        summary: 'Crunch Sh required',
        error: 'Crunch Sh extension is required for sh_batch steps. Install it in OPTIONS → EXTENSIONS.',
        errorCode: 'crunch_sh_required',
        requiredExtension: 'crunch-sh',
      };
    }
    const jobs = step.jobs.map((j) => ({
      ...(j.id ? { id: j.id } : {}),
      cmd: renderTemplate(j.cmd, tplCtx, { shellQuote: true }),
      ...(j.after ? { after: j.after } : {}),
      ...(j.after_any ? { after_any: j.after_any } : {}),
    }));
    const scratch = this.scratchFor(run.sessionId);
    const shCtx = {
      client: this.shHost.client,
      scope: run.sessionId,
      turnId: run.id,
      workspace: run.workspace,
      scratch,
      roots: scratch ? [scratch] : [],
      approve: this.makeApprove(run, signal),
      emit: (ev) => this.emitSession(run, ev),
      onPush: this.shHost.onPush || null,
      signal,
      why: `Workflow ${run.workflowTitle}: ${step.title}`,
    };
    const res = await this.runBatchGuardedFn(shCtx, {
      jobs,
      ...(step.cwd ? { cwd: step.cwd } : {}),
      timeout_ms: (step.timeoutSec || 180) * 1000,
    });
    const jobSummaries = Array.isArray(res.results)
      ? res.results.map((r, i) => ({
          id: (jobs[i] && jobs[i].id) || `job_${i + 1}`,
          ok: r.exit_code === 0 && !r.timed_out,
          exitCode: r.exit_code ?? (r.timed_out ? 124 : 1),
          durationMs: r.elapsed_ms || 0,
        }))
      : [];
    return {
      ok: !!res.ok,
      out: String(res.output || ''),
      summary: res.summary || (res.ok ? 'batch ok' : 'batch failed'),
      jobs: jobSummaries,
      ...(res.ok ? {} : { error: res.summary || 'Batch failed' }),
    };
  }

  // ── Step 3: sh_probe (crunch-sh required) ──────────────────────────────
  async execShProbe(run, step, tplCtx, signal) {
    if (!this.isShAvailable()) {
      return {
        ok: false,
        out: '',
        summary: 'Crunch Sh required',
        error: 'Crunch Sh extension is required for sh_probe steps. Install it in OPTIONS → EXTENSIONS.',
        errorCode: 'crunch_sh_required',
        requiredExtension: 'crunch-sh',
      };
    }
    const target = renderTemplate(step.target, tplCtx).trim();
    if (!target) return { ok: false, error: 'Rendered probe target is empty', out: '' };

    const args = ['probe'];
    if (step.wait === true) args.push('--wait');
    else if (typeof step.wait === 'number' && step.wait > 0) args.push('--wait', String(step.wait));
    if (step.tcp) args.push('--tcp');
    if (step.method === 'HEAD') args.push('-X', 'HEAD');
    args.push(shellQuoteValue(target));
    const cmd = args.join(' ');

    const scratch = this.scratchFor(run.sessionId);
    const shCtx = {
      client: this.shHost.client,
      scope: run.sessionId,
      turnId: run.id,
      workspace: run.workspace,
      scratch,
      roots: scratch ? [scratch] : [],
      approve: this.makeApprove(run, signal),
      emit: (ev) => this.emitSession(run, ev),
      signal,
      why: `Workflow ${run.workflowTitle}: ${step.title}`,
    };
    const res = await this.runGuardedFn(shCtx, {
      cmd,
      timeout_ms: (step.timeoutSec || 60) * 1000,
    });
    return {
      ok: !!res.ok,
      out: String(res.output || ''),
      summary: res.summary || (res.ok ? 'ready' : 'probe failed'),
      ...(res.ok ? {} : { error: res.summary || 'Probe failed' }),
    };
  }

  // ── Step 4: agent ──────────────────────────────────────────────────────
  async execAgent(run, step, tplCtx, signal) {
    const prompt = renderTemplate(step.prompt, tplCtx).trim();
    if (!prompt) return { ok: false, error: 'Rendered agent prompt is empty', out: '' };

    if (typeof this.runAgentFn === 'function') {
      const res = await this.runAgentFn({
        run,
        step,
        prompt,
        sessionId: run.sessionId,
        workspace: run.workspace,
        modelRef: step.modelRef || null,
        permission: step.permission || 'inherit',
        signal,
      });
      return {
        ok: !!(res && res.ok),
        out: String((res && res.out) || ''),
        summary: (res && res.summary) || (res && res.ok ? 'done' : 'agent failed'),
        ...(res && res.turnId ? { turnId: res.turnId } : {}),
        ...(res && res.ok ? {} : { error: (res && res.error) || 'Agent turn failed' }),
      };
    }

    const ss = this.sessionStore;
    const s = this.sessionOf(run.sessionId);
    if (!ss || !s || typeof ss.startTurn !== 'function') {
      return { ok: false, error: 'Session runner is not available', out: '' };
    }
    if (ss.runs && ss.runs.has(s.id)) {
      return { ok: false, error: 'Session is already running another turn', out: '' };
    }

    const prevModelRef = s.modelRef;
    const prevPerm = s.permission;
    const restoreOverrides = () => {
      if (step.modelRef && s.modelRef !== prevModelRef) s.modelRef = prevModelRef;
      if (step.permission && step.permission !== 'inherit' && s.permission !== prevPerm) s.permission = prevPerm;
    };

    try {
      if (step.modelRef) s.modelRef = step.modelRef;
      if (step.permission && step.permission !== 'inherit') s.permission = step.permission;
      const prefix = step.titlePrefix ? `${step.titlePrefix} ` : '';
      const displayText = `${prefix}${step.title}: ${short(prompt, 120)}`;
      const started = ss.startTurn(
        s.id,
        { content: prompt, display: { text: displayText }, mode: 'normal' },
        { uiLang: s.uiLang || 'ja', origin: 'workflow' },
      );
      const turnId = started && started.turnId ? started.turnId : null;

      // Wait until the turn finishes or the workflow run is aborted
      await new Promise((resolve) => {
        const onAbort = () => {
          if (typeof ss.abort === 'function') ss.abort(s.id);
          resolve();
        };
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        const check = () => {
          if (!ss.runs || !ss.runs.has(s.id) || signal.aborted) {
            signal.removeEventListener('abort', onAbort);
            return resolve();
          }
          const t = setTimeout(check, 50);
          if (t.unref) t.unref();
        };
        check();
      });

      if (signal.aborted) return { ok: false, error: 'Cancelled', out: '', turnId };

      const row = turnId ? (s.turns || []).find((t) => t.id === turnId) : (s.turns || [])[s.turns.length - 1];
      const full = row && typeof ss.turnOf === 'function' ? ss.turnOf(s, row) : row;
      const answer = full && Array.isArray(full.events)
        ? full.events.filter((e) => e && e.type === 'text.delta').map((e) => String(e.text || '')).join('')
        : '';
      const outcome = (row && row.outcome) || 'ok';
      if (outcome === 'error' || outcome === 'aborted') {
        const errEv = full && Array.isArray(full.events) ? full.events.find((e) => e && e.type === 'error') : null;
        return {
          ok: false,
          out: answer,
          turnId,
          summary: outcome,
          error: (errEv && errEv.message) || `Agent turn ended with ${outcome}`,
        };
      }
      return { ok: true, out: answer, turnId, summary: short(answer, 80) || 'done' };
    } finally {
      restoreOverrides();
    }
  }

  // ── Step 5: gate ───────────────────────────────────────────────────────
  async execGate(run, step, stepState, tplCtx) {
    const mode = step.mode || 'confirm';
    const perm = this.sessionPermission(run.sessionId);
    const prompt = renderTemplate(step.prompt || step.title, tplCtx);

    // FULL ACCESS bypass: confirm gates without always:true auto-pass!
    if (perm === 'full' && !step.always && mode !== 'choice') {
      return {
        ok: true,
        skipped: true,
        out: '',
        note: 'FULL ACCESS',
        summary: 'Auto-passed (FULL ACCESS)',
      };
    }

    stepState.status = 'waiting_gate';
    stepState.gate = {
      prompt,
      mode,
      options: Array.isArray(step.options) ? step.options.slice() : [],
      always: !!step.always,
    };
    run.status = 'waiting_gate';
    this.saveRun(run);
    this.emitUpdate(run, stepState);
    return { paused: true };
  }

  // ── Step 6: wait (ci | timer) ──────────────────────────────────────────
  async execWait(run, step, stepState, tplCtx, slot) {
    if (step.waitKind === 'timer') {
      const resumeAt = (stepState.wait && stepState.wait.resumeAt) || (this.now() + step.seconds * 1000);
      stepState.status = 'waiting';
      stepState.wait = { waitKind: 'timer', seconds: step.seconds, resumeAt };
      run.status = 'waiting';
      this.saveRun(run);
      this.emitUpdate(run, stepState);
      this.armTimerWait(run, slot, step, stepState);
      return { paused: true };
    }

    // waitKind === 'ci'
    const refRendered = step.ref ? renderTemplate(step.ref, tplCtx).trim() : '';
    const wfRendered = step.workflow ? renderTemplate(step.workflow, tplCtx).trim() : '';
    let ref = refRendered;
    if (!ref) {
      try {
        const info = await this.getGitInfoFn(run.workspace);
        ref = (info && info.head) || '';
      } catch {
        ref = '';
      }
    }
    const timeoutAt = (stepState.wait && stepState.wait.timeoutAt) || (this.now() + (step.timeoutMin || 30) * 60000);
    stepState.status = 'waiting';
    stepState.wait = {
      waitKind: 'ci',
      ref,
      workflow: wfRendered || null,
      timeoutAt,
      runs: (stepState.wait && stepState.wait.runs) || [],
    };
    run.status = 'waiting';
    this.saveRun(run);
    this.emitUpdate(run, stepState);
    this.armCiPoll(run, slot, step, stepState, 0);
    return { paused: true };
  }

  resumeWaitStep(run, slot) {
    const idx = run.currentStepIndex;
    const stepDef = run.workflow && run.workflow.steps && run.workflow.steps[idx];
    const stepState = run.steps && run.steps[idx];
    if (!stepDef || !stepState || stepDef.kind !== 'wait') return;
    if (stepDef.waitKind === 'timer') this.armTimerWait(run, slot, stepDef, stepState);
    else this.armCiPoll(run, slot, stepDef, stepState, 0);
  }

  armTimerWait(run, slot, stepDef, stepState) {
    this.clearSlotTimer(run.id);
    const delay = Math.max(0, ((stepState.wait && stepState.wait.resumeAt) || this.now()) - this.now());
    slot.timer = setTimeout(() => {
      slot.timer = null;
      if (run.status !== 'waiting' || slot.ac.signal.aborted) return;
      const endAt = this.now();
      stepState.status = 'done';
      stepState.endedAt = endAt;
      stepState.durationMs = Math.max(0, endAt - (stepState.startedAt || endAt));
      stepState.out = `Waited ${stepDef.seconds}s`;
      stepState.summary = `waited ${stepDef.seconds}s`;
      run.outputs[stepDef.id] = { out: stepState.out, ok: true, status: 'done' };
      run.status = 'running';
      run.currentStepIndex++;
      this.saveRun(run);
      this.emitUpdate(run, stepState);
      this.kickDrive(run);
    }, delay);
    if (slot.timer.unref) slot.timer.unref();
  }

  armCiPoll(run, slot, stepDef, stepState, delayMs) {
    this.clearSlotTimer(run.id);
    slot.timer = setTimeout(async () => {
      slot.timer = null;
      if (run.status !== 'waiting' || slot.ac.signal.aborted) return;
      let res;
      try {
        res = await this.pollCiFn({
          workspace: run.workspace,
          ref: stepState.wait && stepState.wait.ref,
          workflow: stepState.wait && stepState.wait.workflow,
          secrets: typeof this.secrets === 'function' ? this.secrets() : [],
          run,
          step: stepDef,
        });
      } catch (err) {
        res = { state: 'error', error: String((err && err.message) || err), runs: [] };
      }
      if (run.status !== 'waiting' || slot.ac.signal.aborted) return;

      const runsList = Array.isArray(res && res.runs) ? res.runs : [];
      if (stepState.wait) stepState.wait.runs = runsList;

      const state = res && res.state;
      if (state === 'pending') {
        if (this.now() > ((stepState.wait && stepState.wait.timeoutAt) || Infinity)) {
          this.concludeCiFail(run, stepDef, stepState, 'CI wait timed out', runsList);
          return;
        }
        this.saveRun(run);
        this.emitUpdate(run, stepState);
        this.armCiPoll(run, slot, stepDef, stepState, this.ciPollMs);
        return;
      }

      if (state === 'success') {
        const endAt = this.now();
        stepState.status = 'done';
        stepState.endedAt = endAt;
        stepState.durationMs = Math.max(0, endAt - (stepState.startedAt || endAt));
        const lines = runsList.map((r) => `${r.name}: ${r.conclusion || 'success'}${r.url ? ` (${r.url})` : r.id ? ` (#${r.id})` : ''}`);
        stepState.out = lines.join('\n') || 'CI passed';
        stepState.summary = runsList.length ? `${runsList.length} CI run(s) passed` : 'CI passed';
        run.outputs[stepDef.id] = { out: stepState.out, ok: true, status: 'done', runs: runsList };
        run.status = 'running';
        run.currentStepIndex++;
        this.saveRun(run);
        this.emitUpdate(run, stepState);
        this.kickDrive(run);
        return;
      }

      const failMsg = (res && res.error) || `CI ended with ${state || 'failure'}`;
      this.concludeCiFail(run, stepDef, stepState, failMsg, runsList);
    }, Math.max(0, delayMs));
    if (slot.timer.unref) slot.timer.unref();
  }

  concludeCiFail(run, stepDef, stepState, message, runsList) {
    const endAt = this.now();
    stepState.status = 'failed';
    stepState.endedAt = endAt;
    stepState.durationMs = Math.max(0, endAt - (stepState.startedAt || endAt));
    stepState.error = short(message, 400);
    const lines = runsList.map((r) => `${r.name}: ${r.conclusion || r.status}${r.url ? ` (${r.url})` : r.id ? ` (#${r.id})` : ''}`);
    stepState.out = lines.length ? `${message}\n${lines.join('\n')}` : message;
    stepState.summary = short(message, 120);
    run.outputs[stepDef.id] = { out: stepState.out, ok: false, status: 'failed', error: stepState.error, runs: runsList };

    if (stepDef.continueOnFail) {
      run.status = 'running';
      run.currentStepIndex++;
      this.saveRun(run);
      this.emitUpdate(run, stepState);
      this.kickDrive(run);
      return;
    }

    this.failRun(run, stepState.error);
    this.active.delete(run.id);
  }

  // ── External controls: gate / resume / cancel ──────────────────────────
  answerGate(runId, { decision, choice = null, note = '' } = {}) {
    const run = this.loadRun(runId);
    if (!run) throw httpErr(404, `Workflow run not found: ${runId}`, { key: 'err.workflow.runUnknown', vars: { id: runId } });
    if (run.status !== 'waiting_gate') {
      throw httpErr(409, `Workflow run ${runId} is not waiting at a gate (status: ${run.status})`, {
        key: 'err.workflow.notWaitingGate',
        vars: { status: run.status },
      });
    }
    const dec = String(decision || '').trim().toLowerCase();
    if (dec !== 'approve' && dec !== 'cancel') {
      throw httpErr(400, 'Gate decision must be "approve" or "cancel"', { key: 'err.workflow.badDecision' });
    }

    const idx = run.currentStepIndex;
    const stepDef = run.workflow.steps[idx];
    const stepState = run.steps[idx];

    if (dec === 'cancel') {
      const slot = this.active.get(run.id);
      if (slot) slot.ac.abort();
      this.cancelInternal(run);
      this.active.delete(run.id);
      return this.publicView(run);
    }

    const chosen = choice == null ? '' : String(choice).trim();
    const noteText = note == null ? '' : String(note).trim().slice(0, 1000);
    if (stepDef.mode === 'choice' && Array.isArray(stepDef.options) && stepDef.options.length) {
      if (!chosen || !stepDef.options.includes(chosen)) {
        throw httpErr(400, `choice must be one of: ${stepDef.options.join(', ')}`, {
          key: 'err.workflow.badChoice',
          vars: { options: stepDef.options.join(', ') },
        });
      }
    }

    const endAt = this.now();
    const out = [chosen, noteText].filter(Boolean).join(chosen && noteText ? '\n' : '');
    stepState.status = 'done';
    stepState.endedAt = endAt;
    stepState.durationMs = Math.max(0, endAt - (stepState.startedAt || endAt));
    stepState.out = out;
    stepState.note = noteText || chosen || 'approved';
    stepState.summary = chosen ? `chosen: ${chosen}` : noteText ? short(noteText, 80) : 'approved';
    run.outputs[stepDef.id] = { out, ok: true, status: 'done', ...(chosen ? { choice: chosen } : {}), ...(noteText ? { note: noteText } : {}) };
    run.status = 'running';
    run.currentStepIndex++;
    this.saveRun(run);
    this.emitUpdate(run, stepState);
    this.kickDrive(run);
    return this.publicView(run);
  }

  resume(runId, { fromStepId = null } = {}) {
    const run = this.loadRun(runId);
    if (!run) throw httpErr(404, `Workflow run not found: ${runId}`, { key: 'err.workflow.runUnknown', vars: { id: runId } });
    if (!['failed', 'interrupted', 'cancelled'].includes(run.status)) {
      throw httpErr(409, `Workflow run ${runId} cannot be resumed from status "${run.status}"`, {
        key: 'err.workflow.cannotResume',
        vars: { status: run.status },
      });
    }

    let idx = run.currentStepIndex;
    if (fromStepId) {
      const found = run.steps.findIndex((s) => s.id === String(fromStepId).trim());
      if (found < 0) {
        throw httpErr(400, `Unknown step id: ${fromStepId}`, { key: 'err.workflow.stepUnknown', vars: { id: fromStepId } });
      }
      idx = found;
    } else if (idx >= run.steps.length) {
      const firstNotDone = run.steps.findIndex((s) => s.status !== 'done' && s.status !== 'skipped');
      idx = firstNotDone >= 0 ? firstNotDone : run.steps.length - 1;
    }

    // Preserve outputs of steps 0..idx-1; reset steps idx..end to pending
    for (let i = idx; i < run.steps.length; i++) {
      const st = run.steps[i];
      st.status = 'pending';
      st.startedAt = null;
      st.endedAt = null;
      st.durationMs = null;
      st.summary = '';
      st.out = '';
      st.note = '';
      st.error = null;
      st.errorCode = null;
      st.requiredExtension = null;
      st.gate = null;
      st.wait = null;
      delete run.outputs[st.id];
    }

    run.status = 'running';
    run.currentStepIndex = idx;
    run.currentStepId = run.steps[idx] ? run.steps[idx].id : null;
    run.endedAt = null;
    run.error = null;
    run.errorCode = null;
    run.requiredExtension = null;

    // Fresh AbortController for the resumed execution
    this.clearSlotTimer(run.id);
    this.active.set(run.id, { run, ac: new AbortController(), timer: null, driving: false });
    this.saveRun(run);
    this.emitUpdate(run, run.steps[idx] || null);
    this.kickDrive(run);
    return this.publicView(run);
  }

  cancel(runId) {
    const run = this.loadRun(runId);
    if (!run) throw httpErr(404, `Workflow run not found: ${runId}`, { key: 'err.workflow.runUnknown', vars: { id: runId } });
    if (['completed', 'failed', 'cancelled'].includes(run.status)) {
      return this.publicView(run);
    }
    const slot = this.active.get(run.id);
    if (slot) {
      this.clearSlotTimer(run.id);
      if (slot.ac && !slot.ac.signal.aborted) slot.ac.abort();
    }
    this.cancelInternal(run);
    this.active.delete(run.id);
    return this.publicView(run);
  }

  scratchFor(sessionId) {
    if (!sessionId) return null;
    try {
      return scratchDirOf(sessionId);
    } catch {
      return null;
    }
  }
}
