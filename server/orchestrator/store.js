// Orchestrator settings on disk (GUILD editors), all under DATA_DIR/orchestrator:
//   config.json     authority, parallelism, limits, merge behaviour
//   profiles.json   worker profiles + the default worker
//   policy.json     how a model is picked per task type, and the bench (never picked by itself)
//   catalog.json    custom task types
//   state.json      small runtime memory (round-robin pointers)
//   workflows/*.json  declarative workflows (global: every repository)
// Project workflows (<repo>/.crunch-code/workflows/*.json, kept in git) are listed with a "project:" id prefix.
// GUILD → WORKFLOWS writes and removes them too, for the repository of the session's folder (the user's own action
// on the screen, like installing a skill into the repository). Every PUT validates the whole value and throws keyed
// errors (server/i18n.js).

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, DEFAULT_WORKSPACE, gitRoot } from '../settings.js';
import { keyed } from '../i18n.js';
import { catalogList, cleanCustomTypes, typeDef } from './catalog.js';
import { DEFAULT_BACKSTAGE, backstageOf, cleanBackstage } from '../backstage.js';
import { SWARM_LIMIT_DEFAULTS } from '../swarm/limits.js';
import { SWARM_MIN_AGENTS, SWARM_MAX_AGENTS } from '../swarm/names.js';
import { isPipelineWorkflow, cleanPipelineWorkflow } from '../workflow/schema.js';
import { DEFAULT_TASTER_CONFIG, PERSONA_MODES, stripWrappingQuotes, checkPersonaFilePath, writePersonaText, clearPersonaText, publicTasterConfig } from '../lab/taster.js';

export const ORCH_DIR = path.join(DATA_DIR, 'orchestrator');
const WF_DIR = path.join(ORCH_DIR, 'workflows');

// Match registered local folders before any filesystem access (including gitRoot).
export function allowedWorkflowWorkspace(raw, settings) {
  const local = (p) => typeof p === 'string' && path.isAbsolute(p) && !p.includes('\0') && !/^[\\/]{2}/.test(p);
  if (!local(raw)) return null;
  const folders = [DEFAULT_WORKSPACE, ...(settings?.workspaces || [])];
  const registered = folders.filter(local);
  const workspace = registered.find(folder => path.relative(folder, raw) === '');
  if (!workspace) return null;
  // Project files live at the git root. Registering a subfolder alone must
  // not grant access to a workflow directory above the registered folder.
  const project = gitRoot(workspace) || workspace;
  return registered.some(folder => {
    const rel = path.relative(folder, project);
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  }) ? workspace : null;
}

function safeWorkflowFile(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  return !st || (st.isFile() && st.nlink === 1);
}
const file = (name) => path.join(ORCH_DIR, name);

export const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const WORKFLOW_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KEY_ID = /^[a-z0-9][a-z0-9_-]{0,15}$/;
const PERMISSIONS = ['inherit', 'read', 'ask', 'edit'];
const STRATEGIES = ['best', 'fixed', 'round-robin'];

export function readJson(p, fallback) {
  try {
    const v = JSON.parse(fs.readFileSync(p, 'utf8'));
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

// write to a temp file and rename, so a crash never leaves half a file
export function writeJson(p, value) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
    fs.renameSync(tmp, p);
  } catch {
    fs.writeFileSync(p, JSON.stringify(value, null, 2));
  }
}

// ── defaults ────────────────────────────────────────────────────────────
// Version 2 preserves empty linkIgnoredDirs. Version 3 preserves an explicit 80 steps per turn.
export const CONFIG_V = 3;
export const SHARED_DIRS_DEFAULT = ['node_modules'];
export const DEFAULT_CONFIG = {
  v: CONFIG_V,
  authority: 2,
  maxParallel: 3,
  maxTasks: 6,
  maxAttempts: 2,
  providerLimits: { 'claude-code': 2, codex: 2, grok: 2, gemini: 2, mock: 6, '*': 3 },
  taskTimeoutMs: null,
  plannerProfile: null,
  reviewerProfile: null,
  resolveConflicts: true,
  keepBranches: 'failed',
  formationAnimation: true,
  // GUILD → SETTINGS "Shared folders": linked into a RAID's and a Swarm's worktrees (SHARED_DIRS_DEFAULT below)
  linkIgnoredDirs: SHARED_DIRS_DEFAULT,
  workerCommitHooks: false,
  kernelMode: 'shadow', // shadow: the kernel watches; enforced: every move waits for its yes (docs/guide/party.md, kernel)
  kernelLeaseMs: 600000, // enforced: a worker silent this long is taken back and stopped
  backstage: DEFAULT_BACKSTAGE, // the model for small jobs (server/backstage.js), GUILD → SETTINGS
  // the Swarm (⚔ PARTY → 🐝, server/swarm/): agents by default, time limit in minutes (0: none), steps of our loop per
  // agent turn, the lease in seconds (a holder that does nothing this long loses a task that could run); the SAVE
  // POINT of a folder that is not a git repository: days kept after its last action, the SAVE POINT check's limits
  // (files, MB), the size in MB over which a file is not recorded
  swarm: { agents: 3, ...SWARM_LIMIT_DEFAULTS, stepsPerTurn: 0, leaseSec: 180, savepointDays: 7, savepointFiles: 20000, savepointMB: 500, savepointBigMB: 5 },
  lab: { taster: { ...DEFAULT_TASTER_CONFIG } },
};

export const DEFAULT_PROFILE = { id: 'default', name: 'Default worker', icon: '🗡', modelRef: null, effort: null, permission: 'inherit', rolePrompt: '', goodAt: [], maxSteps: null, timeoutMs: null, tools: true, equipments: [] };
const DEFAULT_PROFILES = { defaultWorker: 'default', profiles: [DEFAULT_PROFILE] };
// unbenched: models the user brought back off the bench; an older version of a model is not put back on it
// autoBench: the models the app put on the bench itself (an older version), so the page can say why
const DEFAULT_POLICY = { v: 1, pool: 'all-ready', explore: 0.25, maxExplorePerRun: 1, exploreWrites: true, bench: [], unbenched: [], autoBench: [], rules: { '*': { strategy: 'best' } } };
// a bench entry: one model ("provider/id") or a whole provider ("provider/*")
export const BENCH_REF = /^[a-z0-9][a-z0-9-]{0,31}\/(\*|[^\s*]{1,200})$/;
export const BENCH_MAX = 100;

// shipped once, so the WORKFLOWS tab and the party screen have something to start from
export const SEED_WORKFLOWS = [
  {
    v: 1,
    id: 'feature-basic',
    title: 'Research → build → verify',
    description: 'Map the code, build the change, then test and review it.',
    phases: [
      { id: 'scout', title: 'SCOUT', tasks: [{ key: 'r', type: 'research', spec: 'Map the code that matters for: {{objective}}' }] },
      { id: 'build', title: 'BUILD', tasks: [{ key: 'i', type: 'implement', spec: null }] },
      { id: 'verify', title: 'VERIFY', tasks: [{ key: 't', type: 'test', spec: null }, { key: 'v', type: 'review', dependsOn: ['i', 't'], spec: null }] },
    ],
  },
  {
    v: 1, id: 'lab-research-cycle', kind: 'pipeline',
    title: 'Scorer audit → LAB optimization → audit → report review',
    description: 'Prepare and freeze the scorer, compare candidates, then check the evidence. Choose additional LAB models in the editor if needed.',
    inputs: [
      { key: 'target', label: 'Target file', required: true },
      { key: 'immutable', label: 'Frozen scorer / test paths', required: true },
      { key: 'test', label: 'Test command', required: true },
      { key: 'bench', label: 'Benchmark command (higher is better)', required: true },
    ],
    steps: [
      { id: 'prepare', kind: 'agent', title: 'Prepare scorer and baseline',
        prompt: 'For {{objective}} in {{input.target}}, create or update the scorer and anti-cheating tests at {{input.immutable}} and prepare the baseline candidate. Test: {{input.test}}. Benchmark: {{input.bench}}. Record reproducible results. Do not commit or push.' },
      { id: 'scorer', kind: 'review', title: 'Audit scorer', onBlocker: 'fix', maxRounds: 3,
        prompt: 'Independently check the scorer and tests at {{input.immutable}} and the baseline in {{input.target}} for loopholes, leakage and invalid measurements. Inspect the actual code. {{steps.prepare.out}}' },
      { id: 'freeze', kind: 'gate', title: 'Freeze scorer', always: true,
        prompt: 'Confirm that the scorer and tests at {{input.immutable}} are frozen and saved locally in the LAB baseline (HEAD for Git). Test: {{input.test}}. Benchmark: {{input.bench}}.' },
      { id: 'optimize', kind: 'lab', title: 'Compare candidates', track: 'optimize', branchWidth: 3,
        adopt: true, scope: { immutablePaths: ['@input.immutable'] },
        goal: 'Optimize {{input.target}} for {{objective}}. Compare independent candidates. Keep the scorer and tests unchanged.',
        evaluator: { test: '@input.test', bench: '@input.bench', better: 'higher' } },
      { id: 'audit', kind: 'lab', title: 'Check counterexamples', track: 'audit', evaluator: { test: '@input.test' },
        fromStep: 'optimize', scope: { immutablePaths: ['@input.immutable'] },
        goal: 'Find counterexamples and boundary failures in the winning candidate and scorer for {{input.target}}. Check which version is available. Flag any missing evidence. Results: {{steps.optimize.out}}' },
      { id: 'report', kind: 'agent', title: 'Run controls and write report',
        prompt: 'Run controls and ablations for {{input.target}}. Write a report with measured scores, limitations and evidence links. Distinguish unavailable candidates from tested ones. Do not commit or push. Optimization: {{steps.optimize.out}}. Audit: {{steps.audit.out}}' },
      { id: 'verify', kind: 'review', title: 'Verify report', onBlocker: 'fix', maxRounds: 2,
        prompt: 'Independently verify the report numbers, evidence links, controls and ablations against the recorded results. {{steps.report.out}}' },
      { id: 'finish', kind: 'gate', title: 'Final check', always: true,
        prompt: 'Review the report and changes before any commit or push. This workflow ends here. {{steps.verify.out}}' },
    ],
  },
];

// ── small validators ────────────────────────────────────────────────────
const int = (v, min, max, field) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw keyed('err.orch.range', { field, min, max });
  return n;
};
const bool = (v, field) => {
  if (typeof v !== 'boolean') throw keyed('err.orch.field', { field });
  return v;
};
const oneOf = (v, list, field) => {
  if (!list.includes(v)) throw keyed('err.orch.field', { field });
  return v;
};
const text = (v, max) => String(v == null ? '' : v).slice(0, max);
const nullableInt = (v, min, max, field) => (v == null || v === '' ? null : int(v, min, max, field));

export class OrchStore {
  // resolveModel(ref) → the settings model or null (profiles may only name known models)
  // backstageOk(ref) → may this model be the backstage model (a known model that answers in a JSON schema)
  constructor({ resolveModel, backstageOk } = {}) {
    this.resolveModel = resolveModel || (() => null);
    this.backstageOk = backstageOk || ((ref) => !!this.resolveModel(ref));
  }

  // ── config ──────────────────────────────────────────────────────────
  // Raw saved lab.taster (internal only — contains local personaFile path; never contains personaText).
  labTasterRuntime() {
    const saved = readJson(file('config.json'), {});
    const raw = saved && typeof saved === 'object' && saved.lab && typeof saved.lab === 'object' && saved.lab.taster && typeof saved.lab.taster === 'object' ? saved.lab.taster : {};
    const personaMode = PERSONA_MODES.includes(raw.personaMode) ? raw.personaMode : 'default';
    return {
      enabled: raw.enabled === true,
      chefModelRef: typeof raw.chefModelRef === 'string' && raw.chefModelRef.trim() ? raw.chefModelRef.trim() : null,
      tasterModelRef: typeof raw.tasterModelRef === 'string' && raw.tasterModelRef.trim() ? raw.tasterModelRef.trim() : null,
      personaMode,
      personaFile: typeof raw.personaFile === 'string' && stripWrappingQuotes(raw.personaFile) ? stripWrappingQuotes(raw.personaFile) : null,
    };
  }

  get config() {
    const saved = readJson(file('config.json'), {});
    const s = saved && typeof saved === 'object' ? saved : {};
    const saved0 = s.swarm && typeof s.swarm === 'object' && !Array.isArray(s.swarm) ? s.swarm : {};
    // Swarm settings saved before Swarm stage 4 (no taskLimit in them) hold timeLimitMin 0: that was the default then
    // ("no limit"), and every save of any setting wrote it. It reads as today's default (60 minutes). A 0 saved since
    // stage 4 (taskLimit is there) is kept: "no limit" chosen in GUILD → SETTINGS
    const swarm = { ...saved0 };
    if (saved0.taskLimit == null && saved0.timeLimitMin === 0) swarm.timeLimitMin = SWARM_LIMIT_DEFAULTS.timeLimitMin;
    if (!(Number(s.v) >= CONFIG_V) && saved0.stepsPerTurn === 80) swarm.stepsPerTurn = 0;
    // shared folders: an empty list saved before version 2 was the old default, not the user's choice
    const oldEmpty = !(Number(s.v) >= 2) && Array.isArray(s.linkIgnoredDirs) && !s.linkIgnoredDirs.length;
    const savedTaster = s.lab && typeof s.lab === 'object' && s.lab.taster && typeof s.lab.taster === 'object' ? s.lab.taster : {};
    return {
      ...DEFAULT_CONFIG,
      ...s,
      ...(oldEmpty ? { linkIgnoredDirs: [...SHARED_DIRS_DEFAULT] } : {}),
      providerLimits: { ...DEFAULT_CONFIG.providerLimits, ...(s.providerLimits || {}) },
      backstage: backstageOf(s),
      swarm: { ...DEFAULT_CONFIG.swarm, ...swarm },
      lab: { taster: publicTasterConfig(savedTaster) },
    };
  }

  // a partial update is merged into the current config, then the whole thing is checked
  setConfig(body = {}) {
    if (!body || typeof body !== 'object') throw keyed('err.orch.field', { field: 'config' });
    const cur = this.config;
    const prevTaster = this.labTasterRuntime();
    const next = { ...cur, ...body, v: CONFIG_V };
    const profiles = this.profiles.profiles.map((p) => p.id);
    const lab = body.lab !== undefined ? this.cleanLab(body.lab, prevTaster) : { taster: prevTaster };
    const out = {
      v: CONFIG_V,
      authority: int(next.authority, 1, 3, 'authority'),
      maxParallel: int(next.maxParallel, 1, 8, 'maxParallel'),
      maxTasks: int(next.maxTasks, 1, 12, 'maxTasks'),
      maxAttempts: int(next.maxAttempts, 1, 3, 'maxAttempts'),
      providerLimits: this.cleanLimits(body.providerLimits !== undefined ? body.providerLimits : cur.providerLimits),
      taskTimeoutMs: nullableInt(next.taskTimeoutMs, 1000, 24 * 3600 * 1000, 'taskTimeoutMs'),
      plannerProfile: this.profileRef(next.plannerProfile, profiles, 'plannerProfile'),
      reviewerProfile: this.profileRef(next.reviewerProfile, profiles, 'reviewerProfile'),
      resolveConflicts: bool(next.resolveConflicts, 'resolveConflicts'),
      keepBranches: oneOf(next.keepBranches, ['none', 'failed', 'all'], 'keepBranches'),
      formationAnimation: bool(next.formationAnimation, 'formationAnimation'),
      linkIgnoredDirs: this.cleanDirNames(next.linkIgnoredDirs),
      workerCommitHooks: bool(next.workerCommitHooks, 'workerCommitHooks'),
      kernelMode: oneOf(next.kernelMode || 'shadow', ['shadow', 'enforced'], 'kernelMode'),
      kernelLeaseMs: int(next.kernelLeaseMs == null ? 600000 : next.kernelLeaseMs, 1000, 24 * 3600 * 1000, 'kernelLeaseMs'),
      backstage: body.backstage !== undefined ? cleanBackstage(body.backstage, (ref) => this.backstageOk(ref)) : cur.backstage,
      swarm: this.cleanSwarm(body.swarm !== undefined ? { ...cur.swarm, ...(body.swarm || {}) } : cur.swarm),
      lab,
    };
    writeJson(file('config.json'), out);
    return this.config;
  }

  cleanLab(v, prevTaster = DEFAULT_TASTER_CONFIG) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw keyed('err.orch.field', { field: 'lab' });
    const raw = v.taster === undefined ? {} : v.taster;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw keyed('err.orch.field', { field: 'lab.taster' });
    const enabled = raw.enabled === undefined ? !!prevTaster.enabled : bool(raw.enabled, 'lab.taster.enabled');
    const personaMode = raw.personaMode === undefined ? prevTaster.personaMode || 'default' : oneOf(raw.personaMode, PERSONA_MODES, 'lab.taster.personaMode');
    const cleanModelRef = (val, prev) => {
      if (val === undefined) return prev || null;
      if (val == null || val === '' || val === 'auto') return null;
      const ref = String(val).trim();
      if (!ref || ref.length > 200) throw keyed('err.orch.field', { field: 'lab.taster.modelRef' });
      if (!this.resolveModel(ref)) throw keyed('err.modelUnknown', { ref });
      return ref;
    };
    const chefModelRef = cleanModelRef(raw.chefModelRef, prevTaster.chefModelRef);
    const tasterModelRef = cleanModelRef(raw.tasterModelRef, prevTaster.tasterModelRef);

    // personaFile: strip wrapping quotes (e.g. Windows "Copy as path"), validate before saving; never expose raw path in GET
    let personaFile = prevTaster.personaFile || null;
    if (raw.clearPersonaFile === true || raw.personaFile === '' || raw.personaFile === null) {
      personaFile = null;
    } else if (raw.personaFile !== undefined) {
      if (typeof raw.personaFile !== 'string') throw keyed('err.orch.field', { field: 'lab.taster.personaFile' });
      const cleanedFile = stripWrappingQuotes(raw.personaFile);
      if (!cleanedFile) {
        personaFile = null;
      } else {
        const chk = checkPersonaFilePath(cleanedFile);
        if (!chk.ok) {
          if (chk.code === 'key_file') throw keyed('err.lab.tasterKeyFile');
          if (chk.code === 'directory') throw keyed('err.lab.tasterNotFile');
          if (chk.code === 'too_large') throw keyed('err.lab.tasterTooLarge', { kb: 32 });
          if (chk.code === 'missing') throw keyed('err.lab.tasterFileMissing');
          throw keyed('err.lab.tasterFileBad');
        }
        personaFile = chk.abs;
      }
    }

    // personaText: write-only into DATA_DIR/lab/taster-persona.txt (never written into config.json)
    if (raw.clearPersonaText === true || raw.personaText === '' || raw.personaText === null) {
      clearPersonaText();
    } else if (raw.personaText !== undefined) {
      if (typeof raw.personaText !== 'string') throw keyed('err.orch.field', { field: 'lab.taster.personaText' });
      try {
        writePersonaText(raw.personaText);
      } catch (err) {
        if (err && err.code === 'too_large') throw keyed('err.lab.tasterTooLarge', { kb: 32 });
        throw err;
      }
    }

    return {
      taster: {
        enabled,
        chefModelRef,
        tasterModelRef,
        personaMode,
        personaFile,
      },
    };
  }

  cleanSwarm(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw keyed('err.orch.field', { field: 'swarm' });
    return {
      agents: int(v.agents, SWARM_MIN_AGENTS, SWARM_MAX_AGENTS, 'swarm.agents'),
      timeLimitMin: int(v.timeLimitMin ?? SWARM_LIMIT_DEFAULTS.timeLimitMin, 0, 24 * 60, 'swarm.timeLimitMin'),
      taskLimit: int(v.taskLimit ?? SWARM_LIMIT_DEFAULTS.taskLimit, 1, 1000, 'swarm.taskLimit'),
      turnLimit: int(v.turnLimit ?? SWARM_LIMIT_DEFAULTS.turnLimit, 0, 5000, 'swarm.turnLimit'),
      stepsPerTurn: v.stepsPerTurn === 0 || v.stepsPerTurn == null || v.stepsPerTurn === '' ? 0 : int(v.stepsPerTurn, 4, 1000, 'swarm.stepsPerTurn'),
      leaseSec: int(v.leaseSec, 30, 3600, 'swarm.leaseSec'),
      savepointDays: int(v.savepointDays == null ? 7 : v.savepointDays, 1, 90, 'swarm.savepointDays'),
      savepointFiles: int(v.savepointFiles == null ? 20000 : v.savepointFiles, 1, 10000000, 'swarm.savepointFiles'),
      savepointMB: int(v.savepointMB == null ? 500 : v.savepointMB, 1, 1000000, 'swarm.savepointMB'),
      savepointBigMB: int(v.savepointBigMB == null ? 5 : v.savepointBigMB, 1, 4096, 'swarm.savepointBigMB'),
    };
  }

  cleanLimits(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw keyed('err.orch.field', { field: 'providerLimits' });
    const out = {};
    for (const [k, n] of Object.entries(v)) {
      if (!/^(\*|[a-z0-9][a-z0-9-]{0,31})$/.test(k)) throw keyed('err.orch.field', { field: `providerLimits.${k}` });
      out[k] = int(n, 1, 8, `providerLimits.${k}`);
    }
    if (!out['*']) out['*'] = 3;
    return out;
  }

  profileRef(v, ids, field) {
    if (v == null || v === '') return null;
    if (!ids.includes(v)) throw keyed('err.orch.profileUnknown', { id: String(v), field });
    return v;
  }

  // folder names only: they are linked from the repository into each worktree
  cleanDirNames(v) {
    if (v == null) return [];
    if (!Array.isArray(v) || v.length > 8) throw keyed('err.orch.field', { field: 'linkIgnoredDirs' });
    return v.map((n) => {
      const s = String(n || '').trim();
      if (!s || /[\\/:*?"<>|]/.test(s) || s === '.' || s === '..' || s === '.git') throw keyed('err.orch.field', { field: 'linkIgnoredDirs' });
      return s;
    });
  }

  // ── custom task types ───────────────────────────────────────────────
  get customTypes() {
    const v = readJson(file('catalog.json'), {});
    return Array.isArray(v.custom) ? v.custom : [];
  }

  get catalog() {
    return catalogList(this.customTypes);
  }

  typeDef(id) {
    return typeDef(id, this.customTypes);
  }

  setCustomTypes(list) {
    const custom = cleanCustomTypes(list, keyed);
    writeJson(file('catalog.json'), { v: 1, custom });
    return custom;
  }

  // ── profiles ────────────────────────────────────────────────────────
  get profiles() {
    const v = readJson(file('profiles.json'), null);
    if (!v || !Array.isArray(v.profiles) || !v.profiles.length) return JSON.parse(JSON.stringify(DEFAULT_PROFILES));
    const profiles = v.profiles.map((p) => ({ ...DEFAULT_PROFILE, ...p }));
    const defaultWorker = profiles.some((p) => p.id === v.defaultWorker) ? v.defaultWorker : profiles[0].id;
    return { defaultWorker, profiles };
  }

  profile(id) {
    return this.profiles.profiles.find((p) => p.id === id) || null;
  }

  setProfiles(body = {}) {
    const list = body.profiles;
    if (!Array.isArray(list) || !list.length || list.length > 24) throw keyed('err.orch.profilesList');
    const types = new Set(this.catalog.map((t) => t.id));
    const seen = new Set();
    const profiles = list.map((p) => {
      const id = String((p && p.id) || '');
      if (!PROFILE_ID.test(id)) throw keyed('err.orch.profileId', { id });
      if (seen.has(id)) throw keyed('err.orch.profileDup', { id });
      seen.add(id);
      const name = text(p.name, 40).trim();
      if (!name) throw keyed('err.orch.profileName', { id });
      let modelRef = p.modelRef == null || p.modelRef === '' ? null : String(p.modelRef);
      if (modelRef && !this.resolveModel(modelRef)) throw keyed('err.modelUnknown', { ref: modelRef });
      const model = modelRef ? this.resolveModel(modelRef) : null;
      const effort = p.effort == null || p.effort === '' ? null : String(p.effort).slice(0, 16);
      return {
        id,
        name,
        icon: Array.from(String(p.icon || '🗡').trim()).slice(0, 4).join('') || '🗡',
        modelRef,
        effort: model && model.efforts && !model.efforts.includes(effort) ? null : effort,
        permission: oneOf(p.permission == null ? 'inherit' : p.permission, PERMISSIONS, 'permission'),
        rolePrompt: text(p.rolePrompt, 4000),
        goodAt: (Array.isArray(p.goodAt) ? p.goodAt : []).filter((t) => types.has(t)).slice(0, 12),
        maxSteps: nullableInt(p.maxSteps, 1, 1000, 'maxSteps'),
        timeoutMs: nullableInt(p.timeoutMs, 1000, 24 * 3600 * 1000, 'timeoutMs'),
        tools: p.tools !== false,
        // its own equipment (GUILD → EQUIPMENTS ids): a worker with this profile wears these instead of the
        // session's; empty = the session's
        equipments: [...new Set((Array.isArray(p.equipments) ? p.equipments : []).filter((x) => typeof x === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(x)))].slice(0, 8),
      };
    });
    const defaultWorker = body.defaultWorker == null ? profiles[0].id : String(body.defaultWorker);
    if (!seen.has(defaultWorker)) throw keyed('err.orch.defaultWorker');
    const out = { defaultWorker, profiles };
    writeJson(file('profiles.json'), out);
    return out;
  }

  // ── policy ──────────────────────────────────────────────────────────
  get policy() {
    const v = readJson(file('policy.json'), null);
    if (!v || typeof v !== 'object') return JSON.parse(JSON.stringify(DEFAULT_POLICY));
    const bench = Array.isArray(v.bench) ? v.bench.filter((x) => typeof x === 'string' && BENCH_REF.test(x)) : [];
    const unbenched = Array.isArray(v.unbenched) ? v.unbenched.filter((x) => typeof x === 'string' && BENCH_REF.test(x)) : [];
    const autoBench = Array.isArray(v.autoBench) ? v.autoBench.filter((x) => typeof x === 'string' && BENCH_REF.test(x)) : [];
    return { ...DEFAULT_POLICY, ...v, bench, unbenched, autoBench, rules: { '*': { strategy: 'best' }, ...(v.rules || {}) } };
  }

  // the models the policy never picks by itself; unknown models are kept (a harness may come back)
  cleanBench(v) {
    if (v == null) return [];
    if (!Array.isArray(v)) throw keyed('err.orch.field', { field: 'bench' });
    const out = [];
    for (const x of v) {
      const ref = typeof x === 'string' ? x.trim() : '';
      if (!BENCH_REF.test(ref)) throw keyed('err.orch.bench', { ref: typeof x === 'string' ? x : JSON.stringify(x) });
      if (!out.includes(ref)) out.push(ref);
    }
    if (out.length > BENCH_MAX) throw keyed('err.orch.benchMany', { max: BENCH_MAX });
    return out;
  }

  setPolicy(body = {}) {
    if (!body || typeof body !== 'object') throw keyed('err.orch.field', { field: 'policy' });
    const cur = this.policy;
    const next = { ...cur, ...body };
    const explore = Number(next.explore);
    if (!(explore >= 0 && explore <= 1)) throw keyed('err.orch.range', { field: 'explore', min: 0, max: 1 });
    const types = new Set(this.catalog.map((t) => t.id));
    const rulesIn = next.rules && typeof next.rules === 'object' && !Array.isArray(next.rules) ? next.rules : {};
    const rules = {};
    for (const [type, r] of Object.entries(rulesIn)) {
      if (type !== '*' && !types.has(type)) throw keyed('err.orch.typeUnknown', { type });
      if (!r || typeof r !== 'object') throw keyed('err.orch.field', { field: `rules.${type}` });
      const prefer = Array.isArray(r.prefer) ? r.prefer.map(String) : [];
      if (prefer.length > 12 || prefer.some((id) => !PROFILE_ID.test(id))) throw keyed('err.orch.field', { field: `rules.${type}.prefer` });
      rules[type] = { prefer: [...new Set(prefer)], strategy: oneOf(r.strategy || 'best', STRATEGIES, `rules.${type}.strategy`), allowOthers: r.allowOthers !== false };
    }
    if (!rules['*']) rules['*'] = { prefer: [], strategy: 'best', allowOthers: true };
    const out = {
      v: 1,
      pool: oneOf(next.pool, ['all-ready', 'profiles'], 'pool'),
      explore: Math.round(explore * 100) / 100,
      maxExplorePerRun: int(next.maxExplorePerRun, 0, 6, 'maxExplorePerRun'),
      exploreWrites: bool(next.exploreWrites, 'exploreWrites'),
      bench: this.cleanBench(next.bench),
      unbenched: (Array.isArray(next.unbenched) ? next.unbenched : []).filter((x) => typeof x === 'string' && BENCH_REF.test(x)).slice(-BENCH_MAX),
      autoBench: (Array.isArray(next.autoBench) ? next.autoBench : []).filter((x) => typeof x === 'string' && BENCH_REF.test(x)).slice(-BENCH_MAX),
      rules,
    };
    writeJson(file('policy.json'), out);
    return out;
  }

  // ── state (round-robin pointers) ────────────────────────────────────
  get state() {
    const v = readJson(file('state.json'), {});
    return { rr: {}, ...(v && typeof v === 'object' ? v : {}) };
  }

  bumpRoundRobin(type) {
    const st = this.state;
    st.rr = st.rr || {};
    st.rr[type] = (Number(st.rr[type]) || 0) + 1;
    writeJson(file('state.json'), st);
    return st.rr[type] - 1;
  }

  // ── workflows ───────────────────────────────────────────────────────
  seedWorkflows() {
    const marker = path.join(WF_DIR, '.seed-lab-research-cycle');
    if (fs.existsSync(marker)) return;
    const fresh = !fs.existsSync(WF_DIR);
    // Upgrade existing installations once. Preserve edited workflows and subsequent deletions.
    for (const wf of SEED_WORKFLOWS) {
      const target = path.join(WF_DIR, `${wf.id}.json`);
      if ((fresh || wf.id === 'lab-research-cycle') && !fs.lstatSync(target, { throwIfNoEntry: false })) writeJson(target, wf);
    }
    writeJson(marker, true);
  }

  // the folder of a workspace's project workflows: <repo>/.crunch-code/workflows (the workspace itself outside git)
  projectWorkflowDir(workspace) {
    const parent = path.join(gitRoot(workspace) || workspace, '.crunch-code');
    const dir = path.join(parent, 'workflows');
    for (const p of [parent, dir]) {
      if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw keyed('err.orch.workflowReadOnly');
    }
    return dir;
  }

  // global + project workflows for a workspace. file: where each one is
  workflows(workspace) {
    this.seedWorkflows();
    const out = [];
    for (const f of safeList(WF_DIR)) {
      const wf = readJson(path.join(WF_DIR, f), null);
      if (!wf) continue;
      try {
        out.push({ ...this.cleanWorkflow(wf, wf.id || f.replace(/\.json$/, '')), source: 'global', readOnly: false, file: path.join(WF_DIR, f) });
      } catch {
        /* a hand-edited file that no longer validates is skipped */
      }
    }
    if (workspace) {
      const dir = this.projectWorkflowDir(workspace);
      const seen = new Set();
      for (const file of safeList(dir).map((f) => path.join(dir, f))) {
        const wf = readJson(file, null);
        const id = path.basename(file).replace(/\.json$/, '').toLowerCase();
        if (!wf || !WORKFLOW_ID.test(id) || seen.has(id)) continue;
        seen.add(id);
        try {
          out.push({ ...this.cleanWorkflow(wf, id), id: `project:${id}`, source: 'project', readOnly: false, file });
        } catch {
          /* skipped */
        }
      }
    }
    return out;
  }

  workflow(id, workspace) {
    if (!id) return null;
    return this.workflows(workspace).find((w) => w.id === id) || null;
  }

  // "project:<id>" → { dir, id } of the session's repository; a project id needs the workspace
  workflowPlace(id, workspace) {
    const project = String(id).startsWith('project:');
    const bare = project ? String(id).slice('project:'.length) : String(id);
    if (!WORKFLOW_ID.test(bare)) throw keyed('err.orch.workflowId', { id: bare });
    if (!project) return { dir: WF_DIR, id: bare, project: false };
    if (!workspace || !fs.existsSync(workspace)) throw keyed('err.orch.workflowReadOnly');
    return { dir: this.projectWorkflowDir(workspace), id: bare, project: true };
  }

  setWorkflow(id, body, { workspace = null } = {}) {
    const place = this.workflowPlace(id, workspace);
    const wf = this.cleanWorkflow(body, place.id);
    const p = path.join(place.dir, `${place.id}.json`);
    if (place.project) {
      // a file in the user's repository: one JSON with a line break at the end, like a hand-written one
      fs.mkdirSync(place.dir, { recursive: true });
      if (!safeWorkflowFile(p)) throw keyed('err.orch.workflowReadOnly');
      fs.writeFileSync(p, `${JSON.stringify(wf, null, 2)}\n`);
      return { ...wf, id: `project:${place.id}`, source: 'project', readOnly: false, file: p };
    }
    this.seedWorkflows();
    writeJson(p, wf);
    return { ...wf, source: 'global', readOnly: false, file: p };
  }

  removeWorkflow(id, { workspace = null } = {}) {
    const place = this.workflowPlace(id, workspace);
    if (!place.project) this.seedWorkflows();
    const p = path.join(place.dir, `${place.id}.json`);
    if (!safeWorkflowFile(p) || !fs.existsSync(p)) return false;
    fs.rmSync(p, { force: true });
    return true;
  }

  // Preview a pipeline workflow or a legacy read-only phases[] workflow without running RAID.
  previewWorkflow(body, objective, maxTasks = (this.config && this.config.maxTasks) || 6) {
    const wf = this.cleanWorkflow(body, WORKFLOW_ID.test(String(body && body.id)) ? body.id : 'preview');
    if (wf.kind === 'pipeline') {
      return {
        kind: 'pipeline',
        steps: wf.steps.map((s) => ({ id: s.id, title: s.title, kind: s.kind })),
        requires: wf.requires || [],
        total: wf.steps.length,
      };
    }
    const obj = String(objective == null ? '' : objective).slice(0, 2000);
    const { tasks, total } = previewLegacyPhases(wf, obj, this.catalog, maxTasks);
    return { tasks, total, maxTasks };
  }

  // phases → tasks (legacy RAID) OR kind:'pipeline' steps[] (persistent pipeline runbook)
  cleanWorkflow(wf, id) {
    if (!wf || typeof wf !== 'object') throw keyed('err.orch.workflowBad', { reason: 'not an object' });
    if (isPipelineWorkflow(wf)) return cleanPipelineWorkflow(wf, id);
    const title = text(wf.title, 60).trim() || id;
    const phasesIn = wf.phases;
    if (!Array.isArray(phasesIn) || !phasesIn.length || phasesIn.length > 8) throw keyed('err.orch.workflowBad', { reason: 'phases: 1–8' });
    const types = new Map(this.catalog.map((t) => [t.id, t]));
    const keys = new Set();
    let total = 0;
    const phases = phasesIn.map((ph, i) => {
      if (!ph || typeof ph !== 'object') throw keyed('err.orch.workflowBad', { reason: `phase ${i + 1}` });
      const tasksIn = ph.tasks;
      if (!Array.isArray(tasksIn) || !tasksIn.length || tasksIn.length > 8) throw keyed('err.orch.workflowBad', { reason: `phase ${i + 1}: tasks 1–8` });
      const tasks = tasksIn.map((t, j) => {
        const where = `phase ${i + 1} task ${j + 1}`;
        if (!t || typeof t !== 'object') throw keyed('err.orch.workflowBad', { reason: where });
        const key = String(t.key || `k${i + 1}${j + 1}`);
        if (!KEY_ID.test(key) || keys.has(key)) throw keyed('err.orch.workflowBad', { reason: `${where}: key "${key}"` });
        if (!types.has(t.type)) throw keyed('err.orch.typeUnknown', { type: String(t.type) });
        const count = t.count == null ? 1 : int(t.count, 1, 4, `${where}.count`);
        const dependsOn = t.dependsOn == null ? null : (Array.isArray(t.dependsOn) ? t.dependsOn : []).map(String);
        // dependencies name keys defined earlier (this phase or before), so there are no cycles
        if (dependsOn && dependsOn.some((k) => !keys.has(k))) throw keyed('err.orch.workflowBad', { reason: `${where}: dependsOn` });
        const profile = t.profile == null || t.profile === '' ? null : String(t.profile);
        if (profile && !PROFILE_ID.test(profile)) throw keyed('err.orch.workflowBad', { reason: `${where}: profile` });
        total += count;
        keys.add(key);
        const out = { key, type: t.type, count, spec: t.spec == null || t.spec === '' ? null : text(t.spec, 4000) };
        if (t.title) out.title = text(t.title, 80);
        if (profile) out.profile = profile;
        if (dependsOn) out.dependsOn = dependsOn;
        return out;
      });
      return { id: KEY_ID.test(String(ph.id || '')) ? String(ph.id) : `p${i + 1}`, title: text(ph.title, 24).trim() || `PHASE ${i + 1}`, tasks };
    });
    if (total > 12) throw keyed('err.orch.workflowBad', { reason: 'at most 12 tasks' });
    return { v: 1, id, title, description: text(wf.description, 300), phases };
  }
}

function previewLegacyPhases(wf, objective, catalog, maxTasks) {
  const known = new Map((catalog || []).map((t) => [t.id, t]));
  const keyIds = new Map();
  let prev = [];
  const raw = [];
  for (const ph of wf.phases || []) {
    const phaseIds = [];
    for (const t of ph.tasks || []) {
      const ids = [];
      const count = t.count || 1;
      for (let c = 0; c < count; c++) {
        const id = `w${raw.length + 1}`;
        ids.push(id);
        const deps = t.dependsOn ? t.dependsOn.flatMap((k) => keyIds.get(k) || []) : prev;
        raw.push({
          id,
          type: t.type,
          title: t.title ? `${t.title}${count > 1 ? ` ${c + 1}` : ''}` : `${ph.title} · ${t.type}${count > 1 ? ` ${c + 1}` : ''}`,
          spec: t.spec ? String(t.spec).replace(/\{\{\s*objective\s*\}\}/g, objective) : '',
          dependsOn: [...deps],
          ...(t.profile ? { profile: t.profile } : {}),
        });
      }
      keyIds.set(t.key, ids);
      phaseIds.push(...ids);
    }
    prev = phaseIds;
  }
  const cap = Math.max(1, Number(maxTasks) || 6);
  const sliced = raw.slice(0, cap);
  const idMap = new Map(sliced.map((t, i) => [t.id, `t${i + 1}`]));
  const tasks = sliced.map((t, i) => ({
    id: `t${i + 1}`,
    type: t.type,
    title: t.title,
    spec: t.spec,
    dependsOn: [...new Set(t.dependsOn.map((d) => idMap.get(d)).filter((d) => d && d !== `t${i + 1}`))],
    level: 0,
    writes: !!(known.get(t.type) && known.get(t.type).writes),
    ...(t.profile ? { profile: t.profile } : {}),
  }));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const memo = new Map();
  const lv = (t, depth = 0) => {
    if (memo.has(t.id)) return memo.get(t.id);
    if (depth > tasks.length) return 0;
    const v = t.dependsOn.length ? 1 + Math.max(...t.dependsOn.map((d) => (byId.get(d) ? lv(byId.get(d), depth + 1) : 0))) : 0;
    memo.set(t.id, v);
    return v;
  };
  for (const t of tasks) t.level = lv(t);
  return { tasks, total: raw.length };
}

function safeList(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && safeWorkflowFile(path.join(dir, f))).sort();
  } catch {
    return [];
  }
}
