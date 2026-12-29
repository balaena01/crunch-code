// The LAB host: a LAB run is one session turn (sessions.js startTurn with a lab spec, run.kind 'lab'), like a Swarm.
//   prepare(s, body)               the request checked: goal, track, Scope Contract (approved), models → spec
//   run(opts)                      one LAB = one turn (turn.start … turn.end with the report)
//   labOf(sessionId)               the session's running LAB, or null
//   view(sessionId, runId)         GET  /api/sessions/:id/lab              → the snapshot (live, in memory, or on disk)
//   stop(sessionId)                POST /api/sessions/:id/lab/stop         → the LAB ends safely after its branches stop
//   note(sessionId, text)          words for the next generation (TELL NOW while a LAB runs)
//   adopt(sessionId, runId, br)    POST /api/sessions/:id/lab/adopt        → the branch's change into the user's folder
//   report(sessionId, runId, fmt)  GET  /api/sessions/:id/lab/report       → Markdown, JSON, or VDP bundle (masked)
//   recover()                      after a restart: a cut-off run's worktrees and copies are removed
// Errors are LabError (scope.js): status + key err.lab.<code>; routes/sessions.js turns them into HTTP answers.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { LabRun, LAB_RUNS_DIR, LAB_RUN_ID } from './run.js';
import { LabError, normalizeScope, TRACKS } from './scope.js';
import { LabRefused } from './gate.js';
import { probeKernelInfoSync } from '../kernel/index.js';
import { Gate } from '../kernel/gate.js';
import { familyOf, tierOf } from './refuter.js';
import { applyWinner, modelDriver, cleanupLabPlaces } from './branch.js';
import { mockLabDriver } from './mocklab.js';
import { auditReport, vdpBundle, readPatch, applyPatch, maskText, evidenceExcerpt, evidenceSummaryItem, generationSummary } from './report.js';
import { readGuiEvidenceImage } from './mouse.js';
import { formatTastingRecord } from './taster.js';
import { buildMetaReflection, LAB_META_DIR, readPrivatePersonaForRedaction } from './meta.js';

const GOAL_MAX = 4000;
const MODELS_MAX = 6;
const RECENT_MAX = 24; // runs kept in memory (adoption needs the gate's state, which lives only there)
const readJsonl = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

export class LabHost {
  // settings: the model registry; runner: index.js runTurn; harnesses: for the refuter's JSON (structured.js);
  // runsDir: where runs are kept (tests: a temp folder); driverFor(spec, ctx): a driver for a run (tests: the mock)
  constructor({ settings = null, runner = null, harnesses = null, runsDir = LAB_RUNS_DIR, driverFor = null, searchProvider = null, tasterConfig = null, mouse = null, kernelProbe = null, openKernel = null, proxyLookup = null, secrets = () => [] } = {}) {
    this.secrets = secrets;
    this.settings = settings;
    this.runner = runner;
    this.harnesses = harnesses;
    this.runsDir = runsDir;
    this.metaDir = path.basename(this.runsDir) === 'runs' ? path.join(path.dirname(this.runsDir), 'meta') : LAB_META_DIR;
    this.driverFor = driverFor;
    this.searchProvider = typeof searchProvider === 'function' ? searchProvider : null;
    this.tasterConfig = tasterConfig;
    this.mouse = mouse;
    this.kernelProbe = typeof kernelProbe === 'function' ? kernelProbe : probeKernelInfoSync;
    this.openKernel = typeof openKernel === 'function' ? openKernel : (opts) => Gate.openForLab(opts);
    this.proxyLookup = typeof proxyLookup === 'function' ? proxyLookup : null;
    this.bySession = new Map();
    this.recent = new Map(); // run id → LabRun (the last few: adoption and reports read them from memory)
  }

  probeKernel() {
    try {
      return this.kernelProbe();
    } catch {
      return { available: false, version: null, theorems: [], supportsLab: false };
    }
  }

  getTasterConfig() {
    if (typeof this.tasterConfig === 'function') return this.tasterConfig();
    return this.tasterConfig && typeof this.tasterConfig === 'object' ? this.tasterConfig : null;
  }

  // a model ref → a slot { modelRef, provider (family), tier, mock }
  slotOf(ref) {
    const m = this.settings ? this.settings.resolve(ref) : null;
    if (!m) throw new LabError('badModel', { model: String(ref || '').slice(0, 200) });
    if (!m.ready) throw new LabError('modelNotReady', { model: m.label || ref });
    return { modelRef: m.ref, provider: familyOf(m), tier: tierOf(m), mock: m.provider === 'mock' };
  }

  // body: { goal, track, scope: { approved: true, immutablePaths, evaluator, budgets, … }, models?: [ref],
  // localModels?: [ref], refuters?: [ref] } → the spec startTurn carries
  prepare(s, body = {}, { origin } = {}) {
    if (body.seedPatch !== undefined && origin !== 'workflow') throw new LabError('adoptUnverified', {}, 403);
    const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
    if (!goal) throw new LabError('needGoal');
    const max = origin === 'workflow' ? 8000 : GOAL_MAX;
    if (goal.length > max) throw new LabError('goalTooLong', { max });
    const track = body.track === undefined ? 'audit' : body.track;
    if (!TRACKS.includes(track)) throw new LabError('badTrack');
    if (s.kind && s.kind !== 'chat') throw new LabError('badSession', {}, 409);
    const rawScope = body.scope && typeof body.scope === 'object' && !Array.isArray(body.scope) ? { ...body.scope } : {};
    if (body.evaluator !== undefined && rawScope.evaluator === undefined) rawScope.evaluator = body.evaluator;
    if (body.budgets !== undefined && rawScope.budgets === undefined) rawScope.budgets = body.budgets;
    if (body.targetKind !== undefined && rawScope.targetKind === undefined) rawScope.targetKind = body.targetKind;
    if (body.allowedOrigins !== undefined && rawScope.allowedOrigins === undefined) rawScope.allowedOrigins = body.allowedOrigins;
    if (body.allowedHttpMethods !== undefined && rawScope.allowedHttpMethods === undefined) rawScope.allowedHttpMethods = body.allowedHttpMethods;
    if (body.destructivePolicy !== undefined && rawScope.destructivePolicy === undefined) rawScope.destructivePolicy = body.destructivePolicy;
    if (body.rateLimit !== undefined && rawScope.rateLimit === undefined) rawScope.rateLimit = body.rateLimit;
    if (body.allowedWindows !== undefined && rawScope.allowedWindows === undefined) rawScope.allowedWindows = body.allowedWindows;
    const contract = normalizeScope(rawScope, { workspace: s.workspace, track });
    if (contract.targetKind === 'authorized_external') {
      const kInfo = this.probeKernel();
      if (!kInfo || !kInfo.supportsLab) {
        throw new LabError('needKernelV05', { current: kInfo && kInfo.version ? `v${kInfo.version}` : 'none' }, 409);
      }
    }
    const refs = (list) => {
      if (list === undefined) return [];
      if (!Array.isArray(list) || list.length > MODELS_MAX || list.some((r) => typeof r !== 'string' || !r || r.length > 200)) throw new LabError('badModel', { model: '' });
      return [...new Set(list)];
    };
    const explicitModelRefs = refs(body.models);
    const slots = explicitModelRefs.map((r) => ({ ...this.slotOf(r), explicit: true, autoLocal: false }));
    if (!slots.length) slots.push({ ...this.slotOf(s.modelRef), explicit: false, autoLocal: false });
    // Single-rule D6(a): explicit user models get 1 slot each first; autoLocal fills ONLY surplus slots
    // (branchWidth - explicit.length) when localModels is omitted and autoLocal !== false.
    const explicitLocal = body.localModels !== undefined ? refs(body.localModels) : null;
    const branchWidth = contract.budgets.branchWidth;
    const surplus = Math.max(0, branchWidth - slots.length);
    const localSlots = [];
    if (explicitLocal !== null) {
      for (const r of explicitLocal) {
        try {
          const slot = this.slotOf(r);
          localSlots.push({ ...slot, tier: 'local', autoLocal: false });
        } catch {
          /* not ready: the run goes on with the others */
        }
      }
    } else if (body.autoLocal !== false && surplus > 0 && this.settings && typeof this.settings.models === 'function') {
      const cap = Math.min(2, surplus);
      for (const m of this.settings.models()) {
        if (!m || !m.ready || tierOf(m) !== 'local') continue;
        if (slots.some((x) => x.modelRef === m.ref) || localSlots.some((x) => x.modelRef === m.ref)) continue;
        localSlots.push({ modelRef: m.ref, provider: familyOf(m), tier: 'local', autoLocal: true, mock: m.provider === 'mock' });
        if (localSlots.length >= cap) break;
      }
    }
    const mergedSlots = [];
    for (const x of [...slots, ...localSlots]) {
      if (!mergedSlots.some((y) => y.modelRef === x.modelRef)) mergedSlots.push(x);
    }
    // Keep at least one local slot if present even when frontier slots fill MODELS_MAX (unless explicit models already fill MODELS_MAX)
    let cappedSlots = mergedSlots.slice(0, MODELS_MAX);
    const firstLocal = mergedSlots.find((x) => x.tier === 'local');
    if (firstLocal && !cappedSlots.some((x) => x.tier === 'local') && (explicitLocal !== null || explicitModelRefs.length < MODELS_MAX)) {
      cappedSlots = [...cappedSlots.slice(0, MODELS_MAX - 1), firstLocal];
    }
    const pool = [...refs(body.refuters).map((r) => this.slotOf(r)), ...cappedSlots].map((x) => ({ ref: x.modelRef, provider: x.provider, mock: x.mock }));
    const refuters = [];
    for (const p of pool) if (!refuters.some((q) => q.ref === p.ref)) refuters.push(p);
    // Security: body.taster is NEVER accepted from HTTP/request input; LabRun reads taster config exclusively from host.getTasterConfig().
    const metaFeedback = rawScope.metaFeedback !== false && body.metaFeedback !== false;
    return {
      goal,
      contract,
      strictImmutables: origin === 'workflow',
      ...(origin === 'workflow' && body.seedPatch ? { seedPatch: body.seedPatch } : {}),
      slots: cappedSlots,
      refuters,
      metaFeedback,
      ...(typeof body.searchProvider === 'function' ? { searchProvider: body.searchProvider } : {}),
      mock: cappedSlots.every((x) => x.mock) && refuters.every((x) => x.mock),
    };
  }

  // one LAB as one turn. opts: { s, run, spec, emit, uiLang, approve, mode }
  async run({ s, run, spec, emit, uiLang = 'ja', approve = null, mode = () => 'ask' }) {
    let lab = null;
    const onEvent = (branchId, ev) => {
      if (lab) lab.onBranchEvent(branchId, ev);
    };
    const ctx = { s, run, approve, mode, emit, onEvent };
    const driver = this.driverFor
      ? this.driverFor(spec, ctx)
      : spec.mock
        ? mockLabDriver({ delayMs: 50 })
        : modelDriver({ runner: this.runner, settings: this.settings, harnesses: this.harnesses, approve, mode, emit, sessionId: s ? s.id : null, onEvent });
    lab = new LabRun(this, { s, run, spec, driver, emit, signal: run && run.ac ? run.ac.signal : null, lang: uiLang });
    if (s) this.bySession.set(s.id, lab);
    this.recent.set(lab.id, lab);
    for (const old of [...this.recent.keys()].slice(0, Math.max(0, this.recent.size - RECENT_MAX))) this.recent.delete(old);
    emit({ type: 'turn.start' });
    let text = '';
    try {
      text = await lab.play();
    } finally {
      if (s && this.bySession.get(s.id) === lab) this.bySession.delete(s.id);
      if (run) run.lab = lab.record();
    }
    emit({ type: 'text.delta', text });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: text }] });
    return lab;
  }

  labOf(sessionId) {
    return this.bySession.get(sessionId) || null;
  }

  // a LAB of this session: { lab } (in memory) or { rec, dir } (on disk); another session's: null
  find(sessionId, runId) {
    const live = this.labOf(sessionId);
    if (live && (!runId || live.id === runId)) return { lab: live };
    if (!runId) {
      // the newest one of this session in memory
      const mine = [...this.recent.values()].filter((l) => l.sessionId === sessionId);
      return mine.length ? { lab: mine[mine.length - 1] } : null;
    }
    if (!LAB_RUN_ID.test(String(runId))) return null;
    const mem = this.recent.get(runId);
    if (mem) return mem.sessionId === sessionId ? { lab: mem } : null;
    const dir = path.join(this.runsDir, runId);
    const rec = readJson(path.join(dir, 'run.json'));
    return rec && rec.sessionId === sessionId ? { rec, dir } : null;
  }

  view(sessionId, runId = null) {
    const hit = this.find(sessionId, runId);
    if (!hit) return null;
    if (hit.lab) return hit.lab.snapshot();
    const r = hit.rec;
    const st = this.stateFromDisk(r, hit.dir);
    const evExcerpt = (evId) => evidenceExcerpt(evId ? st.evidence.get(evId) : null);
    const branchEvidenceItems = (b) =>
      (Array.isArray(b.evidenceIds) ? b.evidenceIds : [])
        .map((eid) => st.evidence.get(eid))
        .filter((e) => e && (e.kind === 'http_trace' || e.kind === 'gui_screenshot'))
        .map((e) => evidenceSummaryItem(e))
        .filter(Boolean);
    const findingEvidenceItems = (f) => {
      const seen = new Set();
      const out = [];
      const add = (e) => {
        if (!e || !e.id || seen.has(e.id)) return;
        seen.add(e.id);
        const item = evidenceSummaryItem(e);
        if (item) out.push(item);
      };
      if (Array.isArray(f.extraEvidenceIds)) {
        for (const eid of f.extraEvidenceIds) add(st.evidence.get(eid));
      }
      if (f.branchId) {
        for (const e of st.evidence.values()) {
          if (e && e.branchId === f.branchId && (e.kind === 'http_trace' || e.kind === 'gui_screenshot')) add(e);
        }
      }
      return out;
    };
    return {
      id: r.id,
      goal: r.goal,
      track: r.track,
      targetKind: r.targetKind || 'local_repo',
      kernelVersion: r.kernelVersion || null,
      status: r.status,
      reason: r.endReason,
      budgets: r.budgets || null,
      proxy: r.proxy || null,
      mouseAllowed: !!r.mouseAllowed,
      allowedWindows: Array.isArray(r.allowedWindows) ? r.allowedWindows : [],
      gen: r.currentGen,
      maxGen: r.budgets ? r.budgets.maxGenerations : 0,
      cascade: { ...(r.counts || {}), doors: r.closedDoors || 0, gen: r.currentGen, maxGen: r.budgets ? r.budgets.maxGenerations : 0 },
      baselineScore: r.baselineScore,
      bestScore: r.bestScore,
      bestBranchId: r.bestBranchId,
      generations: (st.generations || []).map((g) => generationSummary(g)),
      branches: (st.branches || []).map((b) => ({
        id: b.id,
        gen: b.gen,
        questionId: b.questionId || null,
        lens: b.lens,
        kind: b.kind,
        model: b.modelRef,
        tier: b.tier,
        status: b.status,
        stage: b.cascadeStage,
        score: b.score,
        title: maskText(b.title),
        summary: maskText(b.summary || ''),
        files: Array.isArray(b.files) ? b.files.slice(0, 20) : [],
        ...(b.partialPatch ? { partialPatch: true } : {}),
        ...(b.partialPatchCut ? { partialPatchCut: true } : {}),
        evidenceExcerpt: evExcerpt(Array.isArray(b.evidenceIds) && b.evidenceIds.length ? b.evidenceIds[b.evidenceIds.length - 1] : null),
        evidenceItems: branchEvidenceItems(b),
        forbidden: (b.forbiddenPatterns || []).length,
        steps: b.steps || 0,
        toolCalls: b.toolCalls || 0,
        lastTool: b.lastTool || '',
        lastActivityAt: b.lastActivityAt || null,
        pendingApprovals: 0,
      })),
      findings: (st.findings || []).map((f) => ({
        id: f.id,
        title: maskText(f.title),
        summary: maskText(f.summary || ''),
        severity: f.severity,
        state: f.state,
        branch: f.branchId,
        questionId: f.questionId || null,
        novelty: f.novelty ? f.novelty.novelty : 'novel',
        provenance: f.provenance || null,
        reproPath: maskText(f.reproPath || ''),
        expect: maskText(f.expect || ''),
        checks: f.checks ? { verify: !!(f.checks.verify && f.checks.verify.ok), refute: !!(f.checks.refutation && f.checks.refutation.passed), confirm: !!(f.checks.confirmation && f.checks.confirmation.ok), ledger: f.state === 'verified' } : null,
        evidenceExcerpt: evExcerpt(f.evidenceId),
        evidenceItems: findingEvidenceItems(f),
        sameProvider: !!(f.tags && f.tags.includes('same_provider')),
      })),
      closedDoors: (st.closedDoors || []).map((d) => ({ id: d.id, gen: d.gen, branch: d.branchId, questionId: d.questionId || null, reason: d.reason, stage: d.failedAtStage, summary: maskText(d.summary), ...(d.sameProvider ? { sameProvider: true } : {}) })),
      questions: [],
      vault: { searchAllowed: false, count: 0, entries: [] },
      tasting: (st.tasting || []).slice(-10).map((t) => formatTastingRecord(t)),
      meta: st.meta || (r.status !== 'running' ? buildMetaReflection(st, { workspace: st.workspace, evaluator: st.evaluator }) : null),
      placesLeft: r.placesLeft,
      pendingApprovals: 0,
      over: r.status !== 'running',
      adopted: r.adopted || null,
      stored: true,
    };
  }

  // Safe Chef → Taster summary for GM party_read (never exposes personaText or personaFile)
  tastingSummary(sessionId, runId = null, limit = 5) {
    const hit = this.find(sessionId, runId);
    if (!hit) return null;
    const raw = hit.lab ? hit.lab.tastings || [] : readJsonl(path.join(hit.dir, 'tasting.jsonl'));
    const max = Math.max(1, Math.min(10, Number(limit) || 5));
    return {
      tastings: raw.length,
      tasting: raw.slice(-max).map((t) => formatTastingRecord(t, { dishMax: 400, feedbackMax: 400, includeCreatedAt: false })),
    };
  }

  stop(sessionId) {
    const lab = this.labOf(sessionId);
    if (!lab || lab.over) throw new LabError('notRunning', {}, 409);
    lab.stop('stopped');
    return { stopped: true, run: lab.id };
  }

  // stop a single running branch (accepts either a runId or a sessionId; sessionId opt enforces ownership)
  stopBranch(runOrSessionId, branchId, { sessionId = null } = {}) {
    const key = String(runOrSessionId || '').trim();
    const lab = this.bySession.get(key) || this.recent.get(key) || null;
    if (!lab || lab.over) throw new LabError('notRunning', {}, 409);
    if (sessionId && lab.sessionId !== sessionId) throw new LabError('notRunning', {}, 409);
    const res = lab.stopBranch(branchId);
    if (!res.ok) {
      if (res.code === 'branchNotFound') throw new LabError('branchNotFound', { branch: String(branchId || '').slice(0, 60) }, 404);
      throw new LabError('branchNotRunning', { branch: String(branchId || '').slice(0, 60) }, 409);
    }
    return { stopped: true, run: lab.id, branch: res.branch };
  }

  note(sessionId, text) {
    const lab = this.labOf(sessionId);
    if (!lab || lab.over) throw new LabError('notRunning', {}, 409);
    return { mode: 'lab', n: lab.note(text) };
  }

  // the branch's change written into the user's folder: only after the run, only a verified untampered branch (the
  // gate), only when the user's files are still what the branch started from
  winnerPatch(sessionId, runId, branchId) {
    const hit = this.find(sessionId, runId);
    const rec = hit?.lab?.record() || hit?.rec;
    if (!rec || rec.id !== runId || rec.sessionId !== sessionId || rec.status !== 'done' || rec.track !== 'optimize' ||
        rec.bestBranchId !== branchId || !rec.winnerPatchHash || !/^g\d{1,3}-b\d{1,3}$/.test(branchId)) {
      throw new LabError('adoptUnverified', { branch: branchId }, 409);
    }
    const dir = hit.lab?.dir || hit.dir;
    const file = path.join(dir, 'patches', branchId + '.json');
    const patch = fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && readPatch(dir, branchId);
    if (!patch || patch.name !== branchId || patch.cut || !patch.files?.length ||
        createHash('sha256').update(JSON.stringify(patch)).digest('hex') !== rec.winnerPatchHash) {
      throw new LabError('adoptTampered', { branch: branchId }, 409);
    }
    return patch;
  }

  adopt(sessionId, runId, branchId) {
    const hit = this.find(sessionId, runId);
    if (!hit) throw new LabError('runGone', {}, 404);
    if (!hit.lab) throw new LabError('runGone', {}, 409);
    const lab = hit.lab;
    if (!lab.over) throw new LabError('stillRunning', {}, 409);
    if (lab.track !== 'optimize') throw new LabError('adoptOptimizeOnly', {}, 409);
    const id = branchId || lab.bestBranchId;
    if (!id) throw new LabError('nothingToAdopt', {}, 409);
    try {
      lab.gate.adopt(id);
    } catch (err) {
      if (err instanceof LabRefused) throw new LabError(err.code === 'tampered' ? 'adoptTampered' : 'adoptUnverified', { branch: id }, 409);
      throw err;
    }
    const winner = id === lab.bestBranchId;
    const patch = winner ? this.winnerPatch(sessionId, runId, id) : readPatch(lab.dir, id);
    const res = (winner ? applyWinner : applyPatch)({ patch, workspace: lab.raw.workspace, immutablePaths: lab.contract ? lab.contract.immutablePaths : [] });
    if (res.status === 'conflict') throw new LabError('adoptConflict', { files: res.conflicts.slice(0, 8).join(', ') }, 409);
    lab.adopted = { branch: id, files: res.files, at: Date.now() };
    lab.saveRun();
    return { status: res.status, branch: id, files: res.files };
  }

  // format: 'md' | 'json' | 'vdp' → { format, runId, body }
  report(sessionId, runId, format = 'md') {
    const hit = this.find(sessionId, runId);
    if (!hit) throw new LabError('runGone', {}, 404);
    const state = hit.lab ? hit.lab.state() : this.stateFromDisk(hit.rec, hit.dir);
    if (hit.lab && !hit.lab.over) throw new LabError('stillRunning', {}, 409);
    const secrets = [...this.secrets(), ...readPrivatePersonaForRedaction()];
    if (format === 'vdp') {
      return { format: 'vdp', runId: state.id, body: vdpBundle(state, { secrets }) };
    }
    const fmt = format === 'json' ? 'json' : 'md';
    if (fmt === 'json') {
      const withMeta = state.meta
        ? state
        : { ...state, meta: buildMetaReflection(state, { workspace: state.workspace, evaluator: state.evaluator, secrets }) };
      const body = auditReport(withMeta, 'json', { secrets });
      return { format: 'json', runId: state.id, body };
    }
    return { format: 'md', runId: state.id, body: auditReport(state, 'md', { secrets }) };
  }

  // GET /api/sessions/:id/lab/meta → meta.json (or built on demand when missing)
  meta(sessionId, runId = null) {
    const hit = this.find(sessionId, runId);
    if (!hit) throw new LabError('runGone', {}, 404);
    if (hit.lab) {
      if (hit.lab.meta) return hit.lab.meta;
      const st = hit.lab.state();
      return buildMetaReflection(st, {
        workspace: hit.lab.contract ? hit.lab.contract.workspace : hit.lab.raw ? hit.lab.raw.workspace : st.workspace,
        evaluator: st.evaluator,
      });
    }
    const stored = readJson(path.join(hit.dir, 'meta.json'));
    if (stored && typeof stored === 'object') return stored;
    const st = this.stateFromDisk(hit.rec, hit.dir);
    return buildMetaReflection(st, { workspace: st.workspace, evaluator: st.evaluator });
  }

  // Safe GUI screenshot evidence image lookup for GET /api/sessions/:id/lab/evidence/:evId/image
  evidenceImage(sessionId, runId, evId) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(evId || ''))) return null;
    const hit = this.find(sessionId, runId);
    if (!hit) return null;
    const dir = hit.lab ? hit.lab.dir : hit.dir;
    const ev = hit.lab ? hit.lab.evidence.get(evId) : readJson(path.join(dir, 'evidence', `${evId}.json`));
    if (!ev || ev.kind !== 'gui_screenshot' || ev.metrics?.imageSuppressed || !ev.artifactPath) return null;
    if (ev.metrics?.sensitive && !ev.metrics?.sensitiveRedacted) return null;
    return readGuiEvidenceImage(dir, ev.artifactPath);
  }

  stateFromDisk(rec, dir) {
    const evidence = new Map();
    try {
      for (const f of fs.readdirSync(path.join(dir, 'evidence'))) {
        if (!f.endsWith('.json')) continue;
        const e = readJson(path.join(dir, 'evidence', f));
        if (e && e.id) evidence.set(e.id, e);
      }
    } catch {
      /* none */
    }
    const branches = [];
    try {
      for (const f of fs.readdirSync(path.join(dir, 'branches'))) {
        const b = readJson(path.join(dir, 'branches', f));
        if (b && b.id) branches.push(b);
      }
    } catch {
      /* none */
    }
    const scope = readJson(path.join(dir, 'scope.json'));
    return {
      id: rec.id,
      goal: rec.goal,
      track: rec.track,
      targetKind: rec.targetKind || (scope && scope.targetKind) || 'local_repo',
      kernelVersion: rec.kernelVersion || null,
      scopeDigest: rec.scopeDigest || (scope && scope.digest) || null,
      evalDigest: rec.evalDigest || (scope && scope.evalDigest) || null,
      workspace: rec.workspace || (scope && scope.workspace) || null,
      findings: readJsonl(path.join(dir, 'findings.jsonl')),
      evidence,
      closedDoors: readJsonl(path.join(dir, 'closed-doors.jsonl')),
      generations: readJsonl(path.join(dir, 'generations.jsonl')),
      tasting: readJsonl(path.join(dir, 'tasting.jsonl')),
      branches,
      proxy: rec.proxy || null,
      evaluator: (scope && scope.evaluator) || null,
      meta: readJson(path.join(dir, 'meta.json')),
      baselineScore: rec.baselineScore,
      bestScore: rec.bestScore,
      bestBranchId: rec.bestBranchId,
    };
  }

  // after a restart: every run still marked running was cut off; its places go, and it is marked so
  async recover() {
    let names = [];
    try {
      names = fs.readdirSync(this.runsDir);
    } catch {
      return 0;
    }
    let n = 0;
    for (const id of names) {
      if (!LAB_RUN_ID.test(id)) continue;
      const file = path.join(this.runsDir, id, 'run.json');
      const rec = readJson(file);
      if (!rec || rec.status !== 'running') continue;
      await cleanupLabPlaces(rec);
      rec.status = 'failed';
      rec.endReason = 'cut';
      try {
        fs.writeFileSync(file, JSON.stringify(rec, null, 2));
      } catch {
        /* read-only */
      }
      n++;
    }
    return n;
  }
}
