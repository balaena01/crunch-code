// One LAB run as one session turn (run.kind 'lab', docs/internal/lab-mode.md 3, 6 Phase 1–2A).
// Generation loop: Reference Vault intake (D7(a): only when searchAllowed: true) → Problem Swarm (questions.js:
// selection / crossover / mutation from fitness + failure reasons) → diverge (leap / deep / test / invent / check / lit,
// with local models auto-mixed on divergent lenses per D6(a)) → Lit novelty check (duplicate / known_spec) →
// Independent Verifier first (fast-fail, tamper check, 0 tokens) → Cross-family Check (another provider refutes) →
// Confirmation (Cascade stage 3: condition narrowing & harness re-verification) → Ledger (verified / disputed)
// and the Closed-Doors Index → generation summary. Two stagnant generations in a row (stagnationLimit) → an
// escape branch with the Closed-Doors Index's forbidden patterns; twice that many → converged.
// Every step goes through the JS gate (gate.js); budgets, STOP, and single-branch stopBranch() clean up worktrees.
// Records: DATA_DIR/lab/runs/<id>/ run.json, scope.json, questions.jsonl, vault/index.jsonl, generations.jsonl,
// findings.jsonl, closed-doors.jsonl, branches/<id>.json, evidence/<id>.json, patches/<id>.json.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../settings.js';
import { Gate, formatKernelLog } from '../kernel/gate.js';
import { LabGate, LabRefused } from './gate.js';
import { freezeContract, hashFiles, tamperOf } from './scope.js';
import { ClosedDoors } from './deadend.js';
import { verify, normalizeExpectExit } from './evaluator.js';
import { pickRefuter, refute } from './refuter.js';
import { BranchPlace, DIVERGE_LENSES, LOCAL_LENSES, branchPrompt, sameImmutableTree } from './branch.js';
import { ProblemSwarm } from './questions.js';
import { ReferenceVault } from './vault.js';
import { runChefTaster, formatTastingRecord } from './taster.js';
import { startAllowlistProxy } from './proxy.js';
import { saveGuiScreenshotEvidence, summarizeUiTreeDiff } from './mouse.js';
import { maskText, evidenceExcerpt, evidenceSummaryItem, generationSummary } from './report.js';
import { buildMetaReflection, saveMetaReflection, loadRepoMetaHistory, summarizePriorMeta, metaSummary } from './meta.js';
import { msg } from '../i18n.js';
import { quarantineAuditText } from '../audit-guard.js';

export const LAB_RUNS_DIR = path.join(DATA_DIR, 'lab', 'runs');
export const LAB_RUN_ID = /^l[0-9a-f]{8}$/;
const clip = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};
const writeJson = (file, v) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(v, null, 2));
};
const appendJsonl = (file, v) => {
  try {
    fs.appendFileSync(file, `${JSON.stringify(v)}\n`);
  } catch {
    /* the folder is gone */
  }
};
// the stage a refusal or failure belongs to (Cascade numbering of the design)
const STAGE = { lit: 1, refute: 2, confirm: 3, verify: 4, ledger: 6 };

export function confirmPrompt({ goal, track, claim, evidence, refutation, platform = process.platform }) {
  const osNote = platform === 'win32'
    ? 'Runtime OS: Windows (cmd.exe, UTF-8). Avoid grep/sed/awk/single quotes if narrowing.'
    : `Runtime OS: ${platform}.`;
  return [
    'You are performing Cascade stage 3 (Confirmation) for a LAB candidate.',
    'CRITICAL: Do NOT call any tools, shell commands, or file readers. Use only the Claim, Harness evidence, and Refuter verdict below. Reply directly with one JSON object only.',
    'Check whether the reproduction or optimization holds under narrowed conditions without side effects or shortcuts.',
    `Track: ${track}. ${osNote} Goal: ${goal}`,
    'If the original repro is already minimal, omit "narrowedRepro", "narrowedExpect", and "narrowedExpectExit" (the harness will re-verify the original command). If you narrow it, set "narrowedExpect" to an exact literal substring only (no parenthetical notes) and set "narrowedExpectExit" to 0 or "nonzero".',
    '## Claim',
    JSON.stringify({
      title: quarantineAuditText(claim?.title || ''),
      summary: quarantineAuditText(claim?.summary || ''),
      targetSurface: quarantineAuditText(claim?.targetSurface || ''),
      repro: quarantineAuditText(claim?.repro || ''),
      expect: quarantineAuditText(claim?.expect || ''),
      ...(claim?.expectExit ? { expectExit: typeof claim.expectExit === 'string' ? quarantineAuditText(claim.expectExit) : claim.expectExit } : {}),
    }, null, 2),
    '## Harness evidence',
    JSON.stringify({ commands: evidence?.commands || [], exitCode: evidence?.exitCode, metrics: evidence?.metrics || {}, outputTail: quarantineAuditText(String(evidence?.outputTail || '').slice(-2000)) }, null, 2),
    '## Refuter verdict',
    JSON.stringify({ verdict: refutation?.verdict, reason: refutation?.reason }, null, 2),
    'Reply with ONLY one JSON object: {"confirmed": true|false, "reason": "<short reason>", "narrowedRepro": "<optional>", "narrowedExpect": "<optional exact literal substring>", "narrowedExpectExit": 0}.',
  ].join('\n');
}

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normSlash = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
const toWorkspaceRel = (repoRel, sub) => {
  const clean = normSlash(repoRel);
  if (!clean) return '';
  if (!sub) return clean;
  const subPrefix = `${normSlash(sub).replace(/\/+$/, '')}/`;
  const hit = process.platform === 'win32'
    ? clean.toLowerCase().startsWith(subPrefix.toLowerCase())
    : clean.startsWith(subPrefix);
  return hit ? clean.slice(subPrefix.length) : '';
};

// Detect target / evaluator files that exist in the user's workspace but are absent from the checked-out git worktree
// (e.g. untracked or gitignored files not present in HEAD).
// Returns { missingTargets, missingEval }:
//   missingTargets: missing workspace root or allowedPaths entries (fail fast before E-000)
//   missingEval: evaluator command references missing from HEAD (only fail as untrackedTarget if E-000 fails and files remain absent)
function findUntrackedTargets({ workspace, root, raw, track = 'audit', dirty = [], sub = '' }) {
  if (!workspace || !root || !raw) return { missingTargets: [], missingEval: [] };
  if (!fs.existsSync(root)) return { missingTargets: [normSlash(sub).replace(/\/+$/, '') || '.'], missingEval: [] };
  const win = process.platform === 'win32';
  const collector = () => {
    const list = [];
    const seen = new Set();
    const add = (rel) => {
      const clean = normSlash(rel).replace(/\/+$/, '');
      if (!clean) return;
      const key = win ? clean.toLowerCase() : clean;
      if (seen.has(key)) return;
      seen.add(key);
      list.push(clean);
    };
    const missing = () => list.filter((rel) => fs.existsSync(path.join(workspace, rel)) && !fs.existsSync(path.join(root, rel)));
    return { add, missing };
  };
  const targets = collector();
  const evals = collector();
  const dirtyRels = (Array.isArray(dirty) ? dirty : [])
    .map((d) => toWorkspaceRel(d, sub).replace(/\/+$/, ''))
    .filter(Boolean);
  for (const p of Array.isArray(raw.allowedPaths) ? raw.allowedPaths : []) {
    const dir = normSlash(p).replace(/\/+$/, '');
    if (!dir) continue;
    targets.add(dir);
    let isDir = false;
    try {
      isDir = fs.statSync(path.join(workspace, dir)).isDirectory();
    } catch {
      isDir = false;
    }
    if (isDir && dirtyRels.length) {
      const dirCmp = win ? dir.toLowerCase() : dir;
      const prefix = `${dirCmp}/`;
      for (const rel of dirtyRels) {
        const relCmp = win ? rel.toLowerCase() : rel;
        if (relCmp === dirCmp || relCmp.startsWith(prefix)) targets.add(rel);
      }
    }
  }
  const evalCmds = [raw.evaluator?.test, ...(track === 'optimize' ? [raw.evaluator?.bench] : [])]
    .map((c) => normSlash(c || '').trim())
    .filter(Boolean);
  if (evalCmds.length) {
    if (dirtyRels.length) {
      const flags = win ? 'i' : '';
      for (const rel of dirtyRels) {
        const re = new RegExp(`(?:^|[\\s"'=;(&|])(?:\\.\\/)*${escRe(rel)}(?=$|[\\s"'=;,&|):])`, flags);
        if (evalCmds.some((cmd) => re.test(cmd))) evals.add(rel);
      }
    }
    for (const cmd of evalCmds) {
      for (const rawTok of cmd.split(/[\s"'=;(&|)]+/)) {
        if (!rawTok || rawTok.startsWith('-') || rawTok.includes('://')) continue;
        const tok = rawTok.replace(/^(?:\.\/)+/, '').replace(/::.*$/, '');
        if (!tok || path.isAbsolute(tok) || /^[a-zA-Z]:\//.test(tok)) continue;
        if (tok.includes('/') || /\.[a-zA-Z0-9]{1,6}$/.test(tok)) evals.add(tok);
      }
    }
  }
  return { missingTargets: targets.missing(), missingEval: evals.missing() };
}

export class LabRun {
  // host: LabHost; spec: { goal, contract (normalized, not frozen), slots: [{ modelRef, provider, tier }], refuters:
  // [{ ref, provider }], searchProvider? }; driver: { diverge, refute, confirm?, lit? }; emit: the turn's emit
  constructor(host, { s = null, run = null, spec, driver, emit = () => {}, signal = null, lang = 'ja', now = () => Date.now() }) {
    this.host = host;
    this.id = `l${crypto.randomBytes(4).toString('hex')}`;
    this.sessionId = s ? s.id : null;
    this.turn = run;
    this.goal = String(spec.goal || '');
    this.raw = spec.contract;
    this.strictImmutables = !!spec.strictImmutables;
    this.seedPatch = spec.seedPatch;
    this.track = spec.contract ? spec.contract.track : '';
    this.slots = spec.slots && spec.slots.length ? spec.slots : [];
    this.explicitModelsCount = Number.isInteger(spec.explicitModelsCount) ? spec.explicitModelsCount : 0;
    this.explicitLocal = spec.explicitLocal === true;
    this.refuters = spec.refuters || [];
    this.driver = driver;
    this.out = emit;
    this.lang = lang === 'en' ? 'en' : 'ja';
    this.now = now;
    this.startedAt = 0;
    this.kernelGate = null;
    this.kernelVersion = null;
    this.gate = new LabGate({ now });
    this.dir = path.join(host && host.runsDir ? host.runsDir : LAB_RUNS_DIR, this.id);
    this.doors = new ClosedDoors(null);
    this.swarm = new ProblemSwarm({ track: this.track, goal: this.goal, file: null });
    this.vault = new ReferenceVault({
      dir: null,
      searchAllowed: !!(this.raw && this.raw.searchAllowed),
      searchProvider: spec.searchProvider || (host && host.searchProvider) || null,
      openProblems: (this.raw && this.raw.openProblems) || [],
    });
    this.findings = [];
    this.findingSeq = 0;
    this.evidence = new Map();
    this.evSeq = 0;
    this.branches = [];
    this.branchAcs = new Map(); // branchId → AbortController for stopBranch()
    this.lastProgressAt = new Map(); // branchId → last throttled lab.progress emit timestamp
    this.generations = [];
    this.notes = []; // all TELL NOW notes received
    this.pendingNotes = []; // unread notes injected into the next generation's Problem Swarm + prompts
    this.tasterConfig = host && typeof host.getTasterConfig === 'function' ? host.getTasterConfig() : null;
    this.tastings = [];
    this.latestTasterFeedback = '';
    this.metaFeedback = spec.metaFeedback !== undefined ? spec.metaFeedback !== false : (this.raw && this.raw.metaFeedback !== undefined ? this.raw.metaFeedback !== false : true);
    this.priorHistory = [];
    this.priorMeta = { runCount: 0, priorPitfalls: [], lensWeights: {} };
    this.meta = null;
    this.prompts = new Map(); // branch id → the prompt it got (kept for the record and the tests)
    this.counts = { candidates: 0, verifyPass: 0, refutePass: 0, confirmPass: 0, verified: 0 };
    this.status = 'starting';
    this.endReason = '';
    this.gen = 0;
    this.stagnation = 0;
    this.baselineScore = null;
    this.bestScore = null;
    this.bestBranchId = null;
    this.proxy = null;
    this.proxyEnabled = false;
    this.branchProxies = new Map(); // branchId -> LabAllowlistProxy (per-branch isolation sharing this.gate)
    this.proxyStats = { total: 0, allowed: 0, denied: 0, deniedByReason: {} };
    this.guiTrees = new Map();
    this.over = false;
    this.ac = new AbortController();
    if (signal) {
      if (signal.aborted) this.ac.abort();
      else signal.addEventListener('abort', () => this.stop('stopped'), { once: true });
    }
  }

  emit(ev) {
    try {
      this.out({ ...ev, run: this.id });
    } catch {
      /* a closed stream */
    }
  }

  // branch-level progress and approval tracking (never forwards text.delta / thinking.delta to the parent LOG)
  onBranchEvent(branchId, ev) {
    if (!ev || !branchId) return;
    const b = this.branches.find((x) => x.id === branchId);
    if (!b) return;
    const now = this.now();
    b.lastActivityAt = now;
    if (ev.type === 'step.start') {
      b.steps = Number.isInteger(ev.step) && ev.step > 0 ? Math.max(b.steps || 0, ev.step) : (b.steps || 0) + 1;
    } else if (ev.type === 'tool.call') {
      b.toolCalls = (b.toolCalls || 0) + 1;
      b.steps = Math.max(b.steps || 0, b.toolCalls);
      b.lastTool = clip(maskText(ev.name || ''), 60);
      const prev = this.lastProgressAt.get(branchId) || 0;
      if (now - prev >= 1500) {
        this.lastProgressAt.set(branchId, now);
        this.emit({ type: 'lab.progress', branch: branchId, step: b.steps, toolCalls: b.toolCalls, tool: b.lastTool, pendingApprovals: b.pendingApprovals || 0, c: this.cascade() });
      }
    } else if (ev.type === 'approval.request' && !ev.again) {
      b.pendingApprovals = (b.pendingApprovals || 0) + 1;
    } else if (ev.type === 'approval.resolved') {
      b.pendingApprovals = Math.max(0, (b.pendingApprovals || 0) - 1);
      if (ev.decision === 'allow') b.lastDenied = null;
    } else if (ev.type === 'approval.auto') {
      if (ev.decision === 'deny') {
        b.lastDenied = {
          code: String(ev.reason || 'scope_denied'),
          why: clip(maskText(ev.note || ev.reason || 'command refused'), 200),
          tool: String(ev.tool || ''),
          target: clip(maskText(ev.target || ''), 160),
        };
      } else if (ev.decision === 'allow') {
        b.lastDenied = null;
      }
    } else if (ev.type === 'tool.result') {
      b.lastDenied = null;
    }
  }

  stop(why = 'stopped') {
    this.gate.stop(why);
    if (!this.ac.signal.aborted) this.ac.abort();
  }

  // stop a single running branch without halting the rest of the LAB run
  stopBranch(branchId, why = 'stopped') {
    const id = String(branchId || '').trim();
    const b = this.branches.find((x) => x.id === id);
    if (!b) return { ok: false, code: 'branchNotFound' };
    if (b.status !== 'running') return { ok: false, code: 'branchNotRunning', status: b.status };
    this.gate.disqualify(id, 'stopped');
    b.status = 'stopped';
    const bac = this.branchAcs.get(id);
    if (bac && !bac.signal.aborted) bac.abort();
    this.emit({ type: 'lab.branch.stop', branch: id, reason: why, c: this.cascade() });
    return { ok: true, run: this.id, branch: id };
  }

  note(text) {
    const t = clip(text, 500);
    if (t) {
      this.notes.push(t);
      this.pendingNotes.push(t);
      this.emit({ type: 'lab.note', text: clip(maskText(t), 300), n: this.notes.length, c: this.cascade() });
    }
    return this.notes.length;
  }

  better(a, b) {
    if (a == null) return false;
    if (b == null) return true;
    return this.contract.evaluator.better === 'higher' ? a > b : a < b;
  }

  // the relative gain of a over b (positive: better)
  gain(a, b) {
    if (a == null || b == null || b === 0) return a != null && b == null ? 1 : 0;
    const d = this.contract.evaluator.better === 'higher' ? a - b : b - a;
    return d / Math.abs(b);
  }

  cascade() {
    return { ...this.counts, doors: this.doors.size, gen: this.gen, maxGen: this.raw ? this.raw.budgets.maxGenerations : 0 };
  }

  nextEvidenceId(branchId) {
    return `E-${String(++this.evSeq).padStart(3, '0')}-${branchId}`;
  }

  nextFindingId() {
    return `F-${String(++this.findingSeq).padStart(3, '0')}`;
  }

  proxySummary() {
    if (!this.proxyEnabled || !this.contract) return null;
    return {
      active: !this.over && this.branchProxies.size > 0,
      // Per-branch proxies are ephemeral and closed when each branch ends; never publish a stale closed URL.
      url: null,
      allowedOrigins: (this.contract.allowedOrigins || []).slice(),
      allowedHttpMethods: (this.contract.allowedHttpMethods || []).slice(),
      rateLimit: this.contract.rateLimit ? { ...this.contract.rateLimit } : null,
      total: this.proxyStats.total,
      allowed: this.proxyStats.allowed,
      denied: this.proxyStats.denied,
      deniedByReason: { ...this.proxyStats.deniedByReason },
    };
  }

  async openBranchProxy(branchId) {
    if (!this.proxyEnabled || !this.contract) return null;
    const proxy = await startAllowlistProxy({
      contract: this.contract,
      gate: this.gate,
      runId: this.id,
      branchId,
      now: this.now,
      lookup: this.host && this.host.proxyLookup ? this.host.proxyLookup : null,
      onTrace: (tr) => {
        this.proxyStats.total++;
        if (tr.allowed) {
          this.proxyStats.allowed++;
        } else {
          this.proxyStats.denied++;
          const r = tr.reason || 'scopeDenied';
          this.proxyStats.deniedByReason[r] = (this.proxyStats.deniedByReason[r] || 0) + 1;
        }
      },
      onDenied: (tr) => {
        this.emit({
          type: 'lab.scope_denied',
          kind: 'http_proxy',
          branch: branchId,
          method: tr.method,
          target: tr.url,
          status: tr.status,
          reason: tr.reason || 'scopeDenied',
          c: this.cascade(),
        });
      },
    });
    this.branchProxies.set(branchId, proxy);
    this.proxy = proxy;
    return proxy;
  }

  recordGuiEvidence(branchId, payload = {}) {
    if (!this.made || !this.contract) return null;
    const b = this.branches.find((x) => x.id === branchId);
    const evId = this.nextEvidenceId(`${branchId}-gui`);
    try {
      const ev = saveGuiScreenshotEvidence({
        runDir: this.dir,
        id: evId,
        branchId,
        evalDigest: this.contract.evalDigest,
        ...payload,
      });
      this.evidence.set(evId, ev);
      if (b && Array.isArray(b.evidenceIds)) b.evidenceIds.push(evId);
      this.emit({
        type: 'lab.evidence',
        branch: branchId,
        evidenceId: evId,
        kind: 'gui_screenshot',
        sensitive: !!ev.metrics?.sensitive,
        suppressed: !!ev.metrics?.imageSuppressed,
        c: this.cascade(),
      });
      return ev;
    } catch {
      return null;
    }
  }

  recordGuiUiTree(branchId, { windowId = '', tree = null } = {}) {
    if (!branchId || !windowId || !tree) return null;
    const key = `${branchId}:${windowId}`;
    const prev = this.guiTrees.get(key) || null;
    this.guiTrees.set(key, tree);
    return prev ? summarizeUiTreeDiff(prev, tree) : null;
  }

  captureProxyTrace(branchId, proxy = null, sinceSeq = 0) {
    const p = proxy || this.branchProxies.get(branchId);
    if (!p || !this.made || !this.contract) return null;
    if (p.seq <= sinceSeq) return null;
    const evId = this.nextEvidenceId(`${branchId}-http`);
    const ev = p.toEvidence({
      id: evId,
      branchId,
      evalDigest: this.contract.evalDigest,
      sinceSeq,
    });
    if (!ev || !ev.metrics || ev.metrics.total === 0) return null;
    this.evidence.set(evId, ev);
    const b = this.branches.find((x) => x.id === branchId);
    if (b && Array.isArray(b.evidenceIds)) b.evidenceIds.push(evId);
    writeJson(path.join(this.dir, 'evidence', `${evId}.json`), ev);
    return ev;
  }

  async play() {
    let turnText = '';
    this.status = 'running';
    this.startedAt = this.now();
    try {
      // L1: no run without an approved contract, before anything is made on disk
      if (!this.raw || this.raw.approved !== true) throw new LabRefused('scopeNotApproved');
      // Phase 3C: connect to Lean 4 kernel v0.5.0+ when available; mandatory for authorized_external (fail-closed)
      const requireKernel = this.raw.targetKind === 'authorized_external';
      const openKernel = this.host && typeof this.host.openKernel === 'function' ? this.host.openKernel : (opts) => Gate.openForLab(opts);
      try {
        this.kernelGate = await openKernel({ required: requireKernel });
      } catch (err) {
        if (requireKernel) throw new LabRefused('needKernelV05', err && err.message ? err.message : '');
        this.kernelGate = null;
      }
      if (requireKernel && (!this.kernelGate || (typeof this.kernelGate.supportsLab === 'function' && !this.kernelGate.supportsLab()))) {
        if (this.kernelGate) {
          this.kernelGate.close();
          this.kernelGate = null;
        }
        throw new LabRefused('needKernelV05');
      }
      if (this.kernelGate) {
        this.kernelVersion = (this.kernelGate.info && this.kernelGate.info.version) || null;
        this.gate.kernel = this.kernelGate;
        this.gate.kernelVersion = this.kernelVersion;
      }
      fs.mkdirSync(this.dir, { recursive: true });
      this.made = true;
      this.doors.file = path.join(this.dir, 'closed-doors.jsonl');
      this.swarm.file = path.join(this.dir, 'questions.jsonl');
      this.vault.dir = path.join(this.dir, 'vault');
      this.vault.file = path.join(this.vault.dir, 'index.jsonl');
      this.place = new BranchPlace({
        runId: this.id, workspace: this.raw.workspace, runDir: this.dir, gate: this.gate,
        seedPatch: this.seedPatch, immutablePaths: this.raw.immutablePaths, onSeedOpen: () => this.saveRun(),
      });
      await this.place.prepare();
      // the base every branch starts from: its immutable files are what the contract locks
      const b0 = await this.place.open('g0-b0');
      let missingEval = [];
      if (this.place.mode === 'git') {
        const checked = findUntrackedTargets({
          workspace: this.raw.workspace,
          root: b0.root,
          raw: this.raw,
          track: this.track,
          dirty: this.place.dirty,
          sub: this.place.sub,
        });
        missingEval = checked.missingEval;
        if (checked.missingTargets.length > 0) {
          await this.place.close('g0-b0');
          this.endReason = 'untrackedTarget';
          this.error = clip(maskText(`untracked files missing from git HEAD worktree: ${checked.missingTargets.slice(0, 5).join(', ')}`), 300);
          throw new LabRefused('untrackedTarget', this.error);
        }
      }
      const b0Digests = hashFiles(b0.root, this.raw.immutablePaths);
      if (this.place.mode === 'git' || this.strictImmutables) {
        const wsDigests = hashFiles(this.raw.workspace, this.raw.immutablePaths);
        // Standalone LAB may protect optional files absent from Git. Workflow
        // scorers and their dependencies must exist in both places.
        const badImmutables = [];
        for (const rel of this.raw.immutablePaths) {
          const base = b0Digests[rel];
          const current = wsDigests[rel];
          if (base == null) {
            if (this.strictImmutables) badImmutables.push(rel);
            continue;
          }
          if (current === base) continue;
          // Allow checkout line ending differences only after comparing both trees.
          if (current == null || this.place.mode !== 'git' ||
              !sameImmutableTree(path.join(b0.root, rel), path.join(this.raw.workspace, rel))) {
            badImmutables.push(rel);
          }
        }
        if (badImmutables.length) {
          await this.place.close('g0-b0');
          this.endReason = 'untrackedTarget';
          this.error = clip(maskText(`Missing or changed immutable paths in LAB baseline: ${badImmutables.slice(0, 5).join(', ')}`), 300);
          throw new LabRefused('untrackedTarget', this.error);
        }
      }
      this.contract = freezeContract(this.raw, b0Digests);
      await this.gate.init(this.contract);
      if (this.metaFeedback) {
        try {
          const metaDir = this.host && this.host.metaDir ? this.host.metaDir : null;
          this.priorHistory = loadRepoMetaHistory(this.contract.workspace, { limit: 5, ...(metaDir ? { metaDir } : {}) });
          this.priorMeta = summarizePriorMeta(this.priorHistory, { track: this.track });
        } catch {
          this.priorHistory = [];
          this.priorMeta = { runCount: 0, priorPitfalls: [], lensWeights: {} };
        }
      }
      this.proxyEnabled = Array.isArray(this.contract.allowedOrigins) && this.contract.allowedOrigins.length > 0 && (this.track === 'audit' || this.contract.targetKind === 'authorized_external');
      writeJson(path.join(this.dir, 'scope.json'), this.contract);
      this.saveRun();
      this.emit({ type: 'lab.start', id: this.id, goal: this.goal, track: this.track, targetKind: this.contract.targetKind, kernelVersion: this.kernelVersion, budgets: this.contract.budgets, searchAllowed: this.contract.searchAllowed, mouseAllowed: !!this.contract.mouseAllowed, proxy: this.proxySummary(), place: this.place.mode, immutable: this.contract.immutablePaths.length, digest: this.contract.digest.slice(0, 12), models: this.slots.map((m) => ({ ref: m.modelRef, provider: m.provider, tier: m.tier })), refuters: this.refuters.map((r) => ({ ref: r.ref, provider: r.provider })), c: this.cascade() });
      // Knowledge Intake (D7(a): runs external searchProvider only when contract.searchAllowed === true)
      const intake = await this.vault.intake({ goal: this.goal, track: this.track, queries: this.contract.searchQueries || [], workspace: this.contract.workspace });
      if (intake.fetched > 0) this.emit({ type: 'lab.vault', fetched: intake.fetched, entries: this.vault.entries.length, c: this.cascade() });
      if (this.track === 'optimize' || (this.place.mode === 'git' && missingEval.length > 0 && this.contract.evaluator.test)) {
        const base = await verify({ id: 'E-000', branchId: 'g0-b0', root: b0.root, contract: this.contract, track: this.track, signal: this.ac.signal, base: true, repo: this.place.repo || null });
        this.evidence.set(base.evidence.id, base.evidence);
        writeJson(path.join(this.dir, 'evidence', 'E-000.json'), base.evidence);
        if (!base.ok) {
          const stillMissing = missingEval.filter((rel) => !fs.existsSync(path.join(b0.root, rel)));
          await this.place.close('g0-b0');
          if (this.ac.signal.aborted) {
            this.endReason = this.gate.stopped || 'stopped';
            throw new LabRefused(this.endReason, base.reason);
          }
          if (stillMissing.length > 0) {
            this.endReason = 'untrackedTarget';
            this.error = clip(maskText(`untracked files missing from git HEAD worktree: ${stillMissing.slice(0, 5).join(', ')}`), 300);
            throw new LabRefused('untrackedTarget', this.error);
          }
          this.endReason = 'baselineFailed';
          throw new LabRefused('baselineFailed', base.reason);
        }
        if (this.track === 'optimize') {
          this.baselineScore = base.score;
          this.bestScore = base.score;
          this.emit({ type: 'lab.baseline', score: base.score, c: this.cascade() });
        }
      }
      await this.place.close('g0-b0');
      const { timeLimitMin } = this.contract.budgets;
      if (timeLimitMin > 0) {
        this.timer = setTimeout(() => this.stop('timeLimit'), timeLimitMin * 60000);
        if (this.timer.unref) this.timer.unref();
      }
      for (let gen = 1; ; gen++) {
        try {
          this.gate.openGeneration(gen);
        } catch (err) {
          if (!(err instanceof LabRefused)) throw err;
          this.endReason = err.code;
          break;
        }
        this.gen = gen;
        const genNotes = this.pendingNotes.splice(0, this.pendingNotes.length);
        const stagnant = this.stagnation >= this.contract.budgets.stagnationLimit;
        const genQuestions = gen === 1
          ? this.swarm.seed({ width: this.contract.budgets.branchWidth, openProblems: this.vault.registry.nextOpen(this.contract.budgets.branchWidth), priorPitfalls: this.metaFeedback ? this.priorMeta.priorPitfalls : [] })
          : this.swarm.evolve({ gen, width: this.contract.budgets.branchWidth, closedDoors: this.doors.list(), findings: this.findings, notes: genNotes, targetRegistry: this.vault.registry, stagnant, tasterFeedback: this.latestTasterFeedback });
        const plan = this.allocate(gen, genQuestions, genNotes);
        const before = this.bestScore;
        const verifiedBefore = this.counts.verified;
        this.emit({ type: 'lab.gen', gen, max: this.contract.budgets.maxGenerations, escape: plan.some((p) => p.kind === 'escape'), branches: plan.length, questionIds: genQuestions.map((q) => q.id), topQuestions: this.swarm.top(3), c: this.cascade() });
        await Promise.all(plan.map((slot, i) => this.runBranch(gen, i, slot)));
        const newVerified = this.counts.verified - verifiedBefore;
        const improved = this.track === 'optimize' ? this.gain(this.bestScore, before) >= this.contract.evaluator.minGain : newVerified > 0;
        this.stagnation = improved ? 0 : this.stagnation + 1;
        const g = { gen, questionIds: genQuestions.map((q) => q.id), branchIds: this.branches.filter((b) => b.gen === gen).map((b) => b.id), lensAllocation: plan.map((p) => p.lens), escaped: plan.some((p) => p.kind === 'escape'), newFindingIds: this.findings.filter((f) => f.gen === gen && f.state === 'verified').map((f) => f.id), newClosedDoorIds: this.doors.list().filter((d) => d.gen === gen).map((d) => d.id), bestScoreBefore: before, bestScoreAfter: this.bestScore, stagnationCount: this.stagnation };
        this.generations.push(g);
        appendJsonl(path.join(this.dir, 'generations.jsonl'), g);
        this.emit({ type: 'lab.gen.end', gen, verified: newVerified, best: this.bestScore, stagnation: this.stagnation, topQuestions: this.swarm.top(3), c: this.cascade() });
        if (!this.ac.signal.aborted && this.tasterConfig && this.tasterConfig.enabled === true) {
          const tasting = await runChefTaster({
            gen,
            maxGen: this.contract.budgets.maxGenerations,
            goal: this.goal,
            track: this.track,
            branches: this.branches,
            findings: this.findings,
            closedDoors: this.doors.list(),
            evidence: this.evidence,
            baselineScore: this.baselineScore,
            bestScore: this.bestScore,
            stagnation: this.stagnation,
            tasterConfig: this.tasterConfig,
            slots: this.slots,
            refuters: this.refuters,
            settings: this.host ? this.host.settings : null,
            driver: this.driver,
            signal: this.ac.signal,
            workspace: this.contract.workspace,
          });
          if (tasting && tasting.ok && tasting.record) {
            this.tastings.push(tasting.record);
            this.latestTasterFeedback = tasting.record.feedback;
            appendJsonl(path.join(this.dir, 'tasting.jsonl'), tasting.record);
            this.emit({ type: 'lab.tasting', ...tasting.record, c: this.cascade() });
          } else if (tasting && !tasting.skipped) {
            this.emit({ type: 'lab.tasting.warn', gen, stage: tasting.stage || 'taster', reason: tasting.reason || 'failed', c: this.cascade() });
          }
        }
        this.saveRun();
        if (this.ac.signal.aborted) {
          this.endReason = this.gate.stopped || 'stopped';
          break;
        }
        if (this.stagnation >= this.contract.budgets.stagnationLimit * 2) {
          this.endReason = 'converged';
          break;
        }
      }
    } catch (err) {
      if (err instanceof LabRefused) this.endReason = this.endReason || err.code;
      else {
        this.endReason = this.endReason || 'error';
        this.error = clip(maskText(err && err.message), 300);
      }
    } finally {
      clearTimeout(this.timer);
      for (const [, p] of [...this.branchProxies]) {
        try {
          await p.close();
        } catch {
          /* best effort */
        }
      }
      this.branchProxies.clear();
      if (this.proxy && !this.proxy.closed) {
        await this.proxy.close().catch(() => {});
      }
      if (this.host && this.host.mouse && typeof this.host.mouse.releaseLabRun === 'function') {
        await this.host.mouse.releaseLabRun(this.id).catch(() => {});
      }
      if (this.kernelGate) {
        if (this.made && Array.isArray(this.kernelGate.log) && this.kernelGate.log.length > 0) {
          try {
            fs.writeFileSync(path.join(this.dir, 'kernel.jsonl'), formatKernelLog(this.kernelVersion, this.kernelGate.log));
          } catch {
            /* best effort */
          }
        }
        this.gate.detachKernel();
        try {
          this.kernelGate.close();
        } catch {
          /* best effort */
        }
        this.kernelGate = null;
      }
      this.guiTrees.clear();
      let left = [];
      if (this.place) {
        try {
          await this.place.closeAll();
        } catch {
          /* checked below */
        }
        left = this.place.leftovers();
      }
      try {
        this.gate.assertClean();
      } catch {
        /* reported as placesLeft */
      }
      this.placesLeft = left.length + this.gate.places.size;
      this.over = true;
      this.status = ['genLimit', 'converged', 'timeLimit', 'branchLimit', 'budgetExceeded', 'stopped'].includes(this.endReason) ? 'done' : this.endReason ? 'failed' : 'done';
      if (!this.endReason) this.endReason = 'done';
      try {
        const ws = this.contract ? this.contract.workspace : this.raw ? this.raw.workspace : '';
        const evCfg = this.contract ? this.contract.evaluator : this.raw ? this.raw.evaluator : null;
        this.meta = buildMetaReflection(this.state(), {
          workspace: ws,
          evaluator: evCfg,
          better: evCfg ? evCfg.better : undefined,
          priorHistory: this.priorHistory,
          now: this.now,
        });
        if (this.made) {
          const metaDir = this.host && this.host.metaDir ? this.host.metaDir : null;
          saveMetaReflection(this.dir, ws, this.meta, {
            ...(metaDir ? { metaDir } : {}),
            skipHistory: this.generations.length === 0,
          });
        }
      } catch {
        /* meta reflection must never break LAB run completion */
      }
      this.saveRun();
      this.emit({ type: 'lab.end', status: this.status, reason: this.endReason, verified: this.counts.verified, doors: this.doors.size, best: this.bestScore, baseline: this.baselineScore, bestBranch: this.bestBranchId, gens: this.generations.length, placesLeft: this.placesLeft, ...(this.meta ? { meta: metaSummary(this.meta) } : {}), ...(this.error ? { error: this.error } : {}), c: this.cascade() });
      turnText = this.reportText();
    }
    return turnText;
  }

  // lenses for one generation: gen 1 starts with leap / deep / test (+ lit / check at width >= 4); gen 2+ brings in
  // invent / check / lit depending on track and progress. Local models take divergent lenses (leap, lit) first (D6(a));
  // frontier models handle deep / test / invent / check.
  lensesFor(gen, width) {
    const hasVerified = this.findings.some((f) => f.state === 'verified');
    if (gen === 1) {
      const weights = this.metaFeedback && this.priorMeta && this.priorMeta.lensWeights ? this.priorMeta.lensWeights : null;
      const hasWeights = !!(weights && Object.keys(weights).length > 0);
      if (width <= 3) {
        const rest = DIVERGE_LENSES.slice(1);
        if (hasWeights) rest.sort((a, b) => (weights[b] ?? 1) - (weights[a] ?? 1));
        return [DIVERGE_LENSES[0], ...rest].slice(0, width);
      }
      const rest = this.track === 'optimize' ? ['deep', 'test', 'check', 'invent'] : ['deep', 'test', 'lit', 'check'];
      if (hasWeights) rest.sort((a, b) => (weights[b] ?? 1) - (weights[a] ?? 1));
      return ['leap', ...rest].slice(0, width);
    }
    if (width === 1) return ['leap'];
    if (width === 2) return hasVerified ? ['leap', 'invent'] : ['leap', 'deep'];
    const pool = this.track === 'optimize'
      ? ['leap', 'invent', 'check', 'deep', 'test']
      : ['leap', 'invent', 'lit', 'deep', 'check'];
    return pool.slice(0, width);
  }

  // Single-rule allocation:
  //   - Explicit user models (slots without autoLocal: true) are guaranteed 1 slot each before autoLocal is used.
  //   - autoLocal slots ONLY fill surplus slots beyond explicit models (Math.max(0, width - explicitSlots.length)).
  //   - Escape branches never evict an explicit model in favor of an autoLocal model.
  allocate(gen, genQuestions = [], genNotes = []) {
    const width = this.contract.budgets.branchWidth;
    const models = this.slots.length ? this.slots : [{ modelRef: null, provider: '?', tier: 'frontier', autoLocal: false }];
    const explicitSlots = models.filter((m) => !m.autoLocal);
    const explicitLocal = explicitSlots.filter((m) => m.tier === 'local');
    const explicitFrontier = explicitSlots.filter((m) => m.tier !== 'local');
    const autoLocalSlots = models.filter((m) => m.autoLocal === true);
    const precise = explicitFrontier.length ? explicitFrontier : explicitSlots.length ? explicitSlots : models;
    const localPool = explicitLocal.length ? explicitLocal : autoLocalSlots;
    const localBudget = explicitLocal.length ? width : Math.max(0, width - explicitSlots.length);

    const lenses = this.lensesFor(gen, width);
    const hasVerified = this.findings.some((f) => f.state === 'verified');
    const plan = [];
    let localUsed = 0;
    let preciseIdx = 0;
    for (let i = 0; i < width; i++) {
      const lens = lenses[i % lenses.length];
      const useLocal = LOCAL_LENSES.has(lens) && localPool.length > 0 && localUsed < localBudget;
      const m = useLocal ? localPool[(gen + localUsed++) % localPool.length] : precise[preciseIdx++ % precise.length];
      const q = genQuestions.length ? genQuestions[i % genQuestions.length] : null;
      let kind = gen === 1 ? 'explore' : 'exploit';
      if (lens === 'invent' && hasVerified) kind = this.track === 'optimize' ? 'crossover' : 'chain';
      else if (q && q.operator === 'crossover') kind = this.track === 'optimize' ? 'crossover' : 'chain';
      plan.push({ lens, kind, modelRef: m.modelRef, provider: m.provider, tier: m.tier, autoLocal: !!m.autoLocal, forbidden: [], question: q, questionId: q ? q.id : null, notes: genNotes });
    }
    if (this.stagnation >= this.contract.budgets.stagnationLimit && plan.length) {
      const tried = [...new Set(this.branches.map((b) => b.approachTag).filter(Boolean))];
      const forbidden = [...new Set([...this.doors.forbiddenPatterns(), ...tried])].slice(0, 40);
      const last = plan[plan.length - 1];
      const prevRefs = new Set(plan.slice(0, -1).map((p) => p.modelRef));
      const allExplicitCovered = explicitSlots.every((m) => prevRefs.has(m.modelRef));
      const canUseLocalForEscape = explicitLocal.length > 0 || (autoLocalSlots.length > 0 && localBudget > 0 && allExplicitCovered);
      const escModel = canUseLocalForEscape ? localPool[gen % localPool.length] : (last.autoLocal ? precise[0] : last);
      Object.assign(last, { lens: 'leap', kind: 'escape', forbidden, modelRef: escModel.modelRef, provider: escModel.provider, tier: escModel.tier, autoLocal: !!escModel.autoLocal });
    }
    return plan;
  }

  door(branch, reason, stage, extra = {}) {
    const d = this.doors.add({ gen: branch.gen, branchId: branch.id, questionId: branch.questionId || null, targetSurface: branch.targetSurface || '', approachTag: branch.approachTag || branch.lens, failedAtStage: stage, reason, summary: extra.summary || branch.title || '', evidenceId: extra.evidenceId || null, refutedByProvider: extra.refutedByProvider || null, sameProvider: !!extra.sameProvider });
    branch.status = 'failed';
    branch.closedDoorId = d.id;
    const closeProblem = extra.closeProblem !== undefined ? !!extra.closeProblem : d.reason !== 'refuter_error' && d.reason !== 'error';
    this.vault.registry.recordAttempt(branch.targetSurface || '', { closed: closeProblem });
    this.emit({ type: 'lab.door', id: d.id, branch: branch.id, reason: d.reason, stage, summary: clip(maskText(d.summary), 120), ...(d.sameProvider ? { sameProvider: true } : {}), c: this.cascade() });
    return d;
  }

  async runBranch(gen, i, slot) {
    const id = `g${gen}-b${i + 1}`;
    try {
      await this.gate.openBranch({ id, gen, provider: slot.provider });
    } catch (err) {
      if (!(err instanceof LabRefused)) throw err;
      this.emit({ type: 'lab.skip', branch: id, reason: err.code, c: this.cascade() });
      if (err.code === 'kernelDown') {
        if (!this.endReason) this.endReason = 'kernelDown';
        this.stop('kernelDown');
      } else if ((err.code === 'branchLimit' || err.code === 'budgetExceeded') && !this.endReason) {
        this.endReason = err.code;
        this.stop(err.code);
      }
      return;
    }
    const bac = new AbortController();
    this.branchAcs.set(id, bac);
    const onRunAbort = () => bac.abort();
    if (this.ac.signal.aborted) bac.abort();
    else this.ac.signal.addEventListener('abort', onRunAbort, { once: true });
    const isStopped = () => this.ac.signal.aborted || bac.signal.aborted;

    const branch = { id, gen, questionId: slot.questionId || null, lens: slot.lens, kind: slot.kind, modelRef: slot.modelRef, provider: slot.provider, tier: slot.tier, forbiddenPatterns: slot.forbidden, status: 'running', cascadeStage: 0, title: '', approachTag: '', targetSurface: '', evidenceIds: [], score: null, steps: 0, toolCalls: 0, lastTool: '', lastActivityAt: this.now(), pendingApprovals: 0 };
    this.branches.push(branch);
    this.emit({ type: 'lab.branch', branch: id, gen, questionId: branch.questionId, lens: branch.lens, kind: branch.kind, model: branch.modelRef, tier: branch.tier, forbidden: branch.forbiddenPatterns.length, c: this.cascade() });
    let opened = false;
    let branchProxy = null;
    const recordQ = (outcome) => {
      if (branch.questionId) this.swarm.recordOutcome(branch.questionId, { branchId: id, targetSurface: branch.targetSurface, approachTag: branch.approachTag, ...outcome });
    };
    try {
      const p = await this.place.open(id);
      opened = true;
      if (isStopped()) {
        branch.status = 'stopped';
        return;
      }
      const notes = slot.notes && slot.notes.length ? slot.notes : this.notes.slice(-5);
      const verifiedList = this.findings.filter((f) => f.state === 'verified');
      branchProxy = await this.openBranchProxy(id);
      const proxyEnv = branchProxy ? branchProxy.env() : null;
      const proxySeqStart = branchProxy ? branchProxy.seq : 0;
      const lastUiDiffByWindow = new Map();
      const onGuiUiTree = ({ windowId, tree } = {}) => {
        const diff = this.recordGuiUiTree(id, { windowId, tree });
        if (diff && windowId) lastUiDiffByWindow.set(windowId, diff);
      };
      const onGuiScreenshot = (shot = {}) => {
        const uiTreeDiff = shot.uiTreeDiff || (shot.windowId ? lastUiDiffByWindow.get(shot.windowId) : null) || null;
        return this.recordGuiEvidence(id, { ...shot, uiTreeDiff });
      };
      const onGuiScopeDenied = (info = {}) => {
        this.emit({
          type: 'lab.scope_denied',
          kind: 'crunch_mouse',
          branch: id,
          tool: info.tool || '',
          target: maskText(info.windowId || ''),
          reason: maskText(info.reason || 'scope_denied'),
          c: this.cascade(),
        });
      };
      const prompt = branchPrompt({
        goal: this.goal,
        track: this.track,
        lens: branch.lens,
        kind: branch.kind,
        gen,
        closedDoors: this.doors.promptBlock(),
        forbidden: branch.forbiddenPatterns,
        notes,
        best: this.bestScore,
        question: slot.question || null,
        vaultBlock: this.vault.promptBlock(),
        findings: verifiedList,
        tasterFeedback: this.latestTasterFeedback,
        priorPitfalls: gen === 1 && this.metaFeedback ? this.priorMeta.priorPitfalls : [],
        allowedOrigins: this.contract.allowedOrigins || [],
        allowedHttpMethods: this.contract.allowedHttpMethods || [],
        allowedWindows: this.contract.allowedWindows || [],
      });
      this.prompts.set(id, prompt);
      const out = await this.driver.diverge({ runId: this.id, gen, branch, prompt, root: p.root, signal: bac.signal, track: this.track, goal: this.goal, contract: this.contract, repo: this.place.repo || null, question: slot.question || null, env: proxyEnv, onGuiScreenshot, onGuiScopeDenied, onGuiUiTree });
      if (isStopped()) {
        branch.status = 'stopped';
        return;
      }
      const claim = (out && out.claim) || null;
      if (claim) Object.assign(branch, { title: clip(claim.title, 200), approachTag: clip(claim.approachTag, 80), targetSurface: clip(claim.targetSurface, 200) });
      if (branch.targetSurface) this.vault.registry.recordAttempt(branch.targetSurface, {});
      if (!claim && this.track === 'audit') {
        const denied = (out && out.denied) || branch.lastDenied || null;
        if (denied) {
          const whyBit = clip(maskText(denied.why || denied.code || 'command refused'), 180);
          const targetBit = denied.target && !whyBit.includes(denied.target) ? ` [${clip(maskText(denied.target), 120)}]` : '';
          const sum = `${whyBit}${targetBit}`;
          this.door(branch, 'scope_denied', STAGE.verify, { summary: sum });
          recordQ({ stage: STAGE.verify, failureReason: 'scope_denied', summary: sum });
          return;
        }
        this.door(branch, 'no_claim', STAGE.verify, { summary: 'no claim in the answer' });
        recordQ({ stage: STAGE.verify, failureReason: 'no_claim', summary: 'no claim' });
        return;
      }

      // Cascade stage 1 (Lit novelty / known_spec / duplicate check against Reference Vault & Ledger)
      const nov = await this.vault.checkNovelty({ claim, findings: this.findings, driver: this.driver, branch, goal: this.goal, track: this.track, signal: bac.signal });
      branch.novelty = nov.novelty;
      if (isStopped()) {
        branch.status = 'stopped';
        return;
      }
      if (nov.novelty === 'known_spec' || nov.novelty === 'duplicate') {
        branch.cascadeStage = STAGE.lit;
        this.emit({ type: 'lab.gate', branch: id, stage: 'lit', ok: false, reason: nov.novelty, c: this.cascade() });
        this.door(branch, nov.novelty, STAGE.lit, { summary: nov.reason || branch.title });
        recordQ({ stage: STAGE.lit, failureReason: nov.novelty, summary: nov.reason });
        return;
      }

      if (this.track === 'optimize') branch.files = (await this.place.collect(id)).files;
      this.counts.candidates++;

      // Cascade 4 first (fast-fail): the harness runs the tests, the benchmark or the PoC itself
      branch.cascadeStage = STAGE.verify;
      let evId = this.nextEvidenceId(id);
      let vr = await verify({ id: evId, branchId: id, root: p.root, contract: this.contract, track: this.track, claim, signal: bac.signal, repo: this.place.repo || null, env: proxyEnv });
      this.evidence.set(evId, vr.evidence);
      branch.evidenceIds.push(evId);
      writeJson(path.join(this.dir, 'evidence', `${evId}.json`), vr.evidence);
      const httpEv = this.captureProxyTrace(id, branchProxy, proxySeqStart);
      let reason = vr.reason;
      try {
        await this.gate.recordEvidence({ id: evId, branchId: id, ok: vr.ok, evalDigest: vr.evidence.evalDigest, harnessExecuted: vr.evidence.harnessExecuted });
      } catch (err) {
        if (!(err instanceof LabRefused)) throw err;
        reason = err.code === 'evalTampered' ? 'tamper_detected' : 'scope_denied';
      }
      if (isStopped() && !reason) reason = 'error';
      if (!reason && this.track === 'optimize' && !this.better(vr.score, this.baselineScore)) reason = 'score_regressed';
      branch.score = vr.score;
      if (reason) {
        this.emit({ type: 'lab.gate', branch: id, stage: 'verify', ok: false, reason, c: this.cascade() });
        if (reason === 'tamper_detected') this.emit({ type: 'lab.tamper', branch: id, changed: (vr.evidence.changed || []).slice(0, 10), c: this.cascade() });
        if (!isStopped() || reason !== 'error') {
          const sum = vr.evidence.metrics && vr.evidence.metrics.oralOnly ? `${branch.title || 'claim'} (no reproduction command: oral report only)` : branch.title;
          this.door(branch, reason, STAGE.verify, { evidenceId: evId, summary: sum });
          recordQ({ stage: STAGE.verify, failureReason: reason, summary: sum });
        } else branch.status = 'stopped';
        return;
      }
      this.counts.verifyPass++;
      this.emit({ type: 'lab.gate', branch: id, stage: 'verify', ok: true, score: vr.score, c: this.cascade() });

      // Cascade 2: another provider refutes (D2 (a): the same provider when there is no other, tagged)
      branch.cascadeStage = STAGE.refute;
      let refuter = pickRefuter({ ref: branch.modelRef, provider: branch.provider }, this.refuters);
      let rr = await refute({ driver: this.driver, runId: this.id, branch, claim: claim || { title: branch.title }, evidence: vr.evidence, refuter, goal: this.goal, track: this.track, signal: bac.signal, workspace: p.root });
      if (!isStopped() && rr.infraError) {
        const remaining = (this.refuters || []).filter((r) => r && r.ref && r.ref !== refuter.ref);
        if (remaining.length) {
          const fallback = pickRefuter({ ref: branch.modelRef, provider: branch.provider }, remaining);
          const allowed = !fallback.sameProvider || this.contract.allowSameProvider;
          if (fallback.ref && fallback.ref !== refuter.ref && allowed) {
            refuter = fallback;
            rr = await refute({ driver: this.driver, runId: this.id, branch, claim: claim || { title: branch.title }, evidence: vr.evidence, refuter, goal: this.goal, track: this.track, signal: bac.signal, workspace: p.root });
          }
        }
      }
      if (isStopped()) {
        branch.status = 'stopped';
        return;
      }
      const refId = `R-${id}`;
      const rec = await this.gate.recordRefute({ id: refId, evidenceId: evId, originProvider: branch.provider, refuterProvider: rr.refuterProvider, passed: rr.passed });
      const finding = {
        id: this.nextFindingId(),
        gen,
        questionId: branch.questionId,
        title: branch.title || `${branch.lens} ${id}`,
        severity: claim && claim.severity ? clip(claim.severity, 20) : '',
        category: this.track,
        summary: claim ? clip(claim.summary, 2000) : '',
        targetSurface: branch.targetSurface,
        approachTag: branch.approachTag,
        chainedFrom: claim && Array.isArray(claim.chainedFrom) ? claim.chainedFrom : [],
        novelty: nov,
        state: 'candidate',
        provenance: { originBranchId: id, questionId: branch.questionId, lens: branch.lens, kind: branch.kind, originRef: branch.modelRef, originProvider: branch.provider, tier: branch.tier, targetSurface: branch.targetSurface, approachTag: branch.approachTag },
        checks: { verify: { ok: true, evidenceId: evId, score: vr.score }, refutation: { id: refId, passed: rr.passed, verdict: rr.verdict, ...(rr.infraError ? { infraError: true } : {}), reason: rr.reason, refuterRef: rr.refuterRef, refuterProvider: rr.refuterProvider, sameProvider: rec.sameProvider } },
        ...(rec.sameProvider ? { tags: ['same_provider'] } : {}),
        evidenceId: evId,
        reproPath: claim && claim.repro ? claim.repro : '',
        expect: claim && claim.expect ? claim.expect : '',
        expectExit: normalizeExpectExit(claim && claim.expectExit),
        branchId: id,
      };
      if (!rr.passed) {
        finding.state = 'disputed';
        this.findings.push(finding);
        appendJsonl(path.join(this.dir, 'findings.jsonl'), finding);
        this.emit({ type: 'lab.gate', branch: id, stage: 'refute', ok: false, reason: rr.verdict, ...(rr.infraError ? { infraError: true } : {}), ...(rec.sameProvider ? { sameProvider: true } : {}), c: this.cascade() });
        const why = rr.infraError || rr.verdict === 'refuter_error'
          ? 'refuter_error'
          : rr.verdict === 'known_spec'
            ? 'known_spec'
            : rr.verdict === 'not_reproduced'
              ? 'not_reproduced'
              : 'refuted_fp';
        this.door(branch, why, STAGE.refute, { evidenceId: evId, refutedByProvider: rr.refuterProvider, sameProvider: rec.sameProvider, summary: `${branch.title || id}: ${rr.reason}`, closeProblem: why !== 'refuter_error' });
        recordQ({ stage: STAGE.refute, verifyPassed: true, failureReason: why, summary: rr.reason });
        return;
      }
      this.counts.refutePass++;
      this.emit({ type: 'lab.gate', branch: id, stage: 'refute', ok: true, ...(rec.sameProvider ? { sameProvider: true } : {}), c: this.cascade() });

      // Cascade 3: Confirmation (condition narrowing / repeatability re-check by driver + harness)
      branch.cascadeStage = STAGE.confirm;
      let confirmReason = 'harness repeatability check passed';
      let narrowed = false;
      if (typeof this.driver.confirm === 'function') {
        let cr;
        try {
          cr = await this.driver.confirm({
            runId: this.id,
            branch,
            claim: claim || { title: branch.title },
            evidence: vr.evidence,
            refutation: rr,
            root: p.root,
            goal: this.goal,
            track: this.track,
            signal: bac.signal,
            workspace: p.root,
            prompt: confirmPrompt({ goal: this.goal, track: this.track, claim, evidence: vr.evidence, refutation: rr }),
          });
        } catch (err) {
          cr = { confirmed: false, infraError: true, reason: clip(maskText(err && err.message), 200) };
        }
        if (isStopped()) {
          branch.status = 'stopped';
          return;
        }
        if (!cr || cr.confirmed !== true) {
          const why = clip(maskText((cr && cr.reason) || 'confirmation failed'), 300);
          const infra = !!(cr && cr.infraError);
          finding.checks.confirmation = { ok: false, reason: why, narrowed: false, ...(infra ? { infraError: true } : {}) };
          finding.state = 'disputed';
          this.findings.push(finding);
          appendJsonl(path.join(this.dir, 'findings.jsonl'), finding);
          this.emit({ type: 'lab.gate', branch: id, stage: 'confirm', ok: false, reason: infra ? 'error' : 'not_confirmed', ...(infra ? { infraError: true } : {}), c: this.cascade() });
          this.door(branch, infra ? 'error' : 'not_confirmed', STAGE.confirm, { evidenceId: evId, summary: `${branch.title || id}: ${why}`, closeProblem: !infra });
          recordQ({ stage: STAGE.confirm, verifyPassed: true, refutePassed: true, failureReason: infra ? 'error' : 'not_confirmed', summary: why });
          return;
        }
        confirmReason = clip(maskText(cr.reason || 'confirmed'), 300);
        const narrowedRepro = typeof cr.narrowedRepro === 'string' && cr.narrowedRepro.trim() ? cr.narrowedRepro.trim() : '';
        const narrowedExpect = typeof cr.narrowedExpect === 'string' ? cr.narrowedExpect : claim && claim.expect ? claim.expect : '';
        const narrowedExpectExit = cr.narrowedExpectExit != null ? normalizeExpectExit(cr.narrowedExpectExit) : normalizeExpectExit(claim && claim.expectExit);
        const needsReverify = !!narrowedRepro || !!(cr.files && Object.keys(cr.files).length);

        const runConfirmVerify = async (targetClaim, suffix) => {
          const cid = this.nextEvidenceId(suffix);
          const vrCheck = await verify({ id: cid, branchId: id, root: p.root, contract: this.contract, track: this.track, claim: targetClaim, signal: bac.signal, repo: this.place.repo || null, env: proxyEnv });
          this.evidence.set(cid, vrCheck.evidence);
          branch.evidenceIds.push(cid);
          writeJson(path.join(this.dir, 'evidence', `${cid}.json`), vrCheck.evidence);
          let reason = vrCheck.reason;
          try {
            await this.gate.recordEvidence({ id: cid, branchId: id, ok: vrCheck.ok, evalDigest: vrCheck.evidence.evalDigest, harnessExecuted: vrCheck.evidence.harnessExecuted });
          } catch (err) {
            if (!(err instanceof LabRefused)) throw err;
            reason = err.code === 'evalTampered' ? 'tamper_detected' : 'scope_denied';
          }
          if (!reason && this.track === 'optimize' && !this.better(vrCheck.score, this.baselineScore)) reason = 'score_regressed';
          return { cid, vrCheck, reason };
        };

        const rejectConfirm = (cReason, evFailId, wasNarrowed, label) => {
          const doorWhy = cReason === 'tamper_detected' || cReason === 'scope_denied' ? cReason : 'not_confirmed';
          finding.checks.confirmation = { ok: false, reason: `${label} (${cReason})`, evidenceId: evFailId, narrowed: wasNarrowed };
          finding.state = 'disputed';
          this.findings.push(finding);
          appendJsonl(path.join(this.dir, 'findings.jsonl'), finding);
          this.emit({ type: 'lab.gate', branch: id, stage: 'confirm', ok: false, reason: doorWhy, c: this.cascade() });
          if (cReason === 'tamper_detected') {
            const evObj = this.evidence.get(evFailId);
            this.emit({ type: 'lab.tamper', branch: id, changed: ((evObj && evObj.changed) || []).slice(0, 10), c: this.cascade() });
          }
          this.door(branch, doorWhy, STAGE.confirm, { evidenceId: evFailId, summary: `${branch.title || id}: ${label} (${cReason})` });
          recordQ({ stage: STAGE.confirm, verifyPassed: true, refutePassed: true, failureReason: doorWhy, summary: cReason });
        };

        if (needsReverify) {
          const confirmClaim = claim
            ? { ...claim, ...(narrowedRepro ? { repro: narrowedRepro, expect: narrowedExpect, ...(narrowedExpectExit !== 0 ? { expectExit: narrowedExpectExit } : { expectExit: 0 }) } : {}) }
            : claim;
          const { cid: ev2Id, vrCheck: vr2, reason: cReason } = await runConfirmVerify(confirmClaim, `${id}-c`);
          if (cReason) {
            // If a tool-less Confirmation step wrote a broken narrowedRepro command (invocation typo such as 127/9009/SyntaxError/Cannot find module),
            // isolate it from the finding itself by re-verifying the original reproduction command.
            const isNarrowedTypo = this.track === 'audit' && !!narrowedRepro && cReason === 'not_reproduced' && !!(vr2.evidence.metrics && vr2.evidence.metrics.invocationFailure);
            if (isNarrowedTypo) {
              const { cid: evOrigId, reason: origReason } = await runConfirmVerify(claim, `${id}-c2`);
              if (origReason) {
                rejectConfirm(origReason, evOrigId, false, 'repeat check failed after narrowed command typo');
                return;
              }
              finding.checks.confirmation = { ok: true, reason: `${confirmReason} (narrowed command typo; original repro re-verified)`, evidenceId: evOrigId, narrowed: false };
            } else {
              rejectConfirm(cReason, ev2Id, true, 'narrowed check failed');
              return;
            }
          } else {
            narrowed = true;
            if (this.track === 'optimize') {
              branch.files = (await this.place.collect(id)).files;
              branch.score = vr2.score;
            }
            if (narrowedRepro) {
              finding.reproPath = narrowedRepro;
              finding.expect = narrowedExpect;
              finding.expectExit = narrowedExpectExit;
            }
            finding.checks.confirmation = { ok: true, reason: confirmReason, evidenceId: ev2Id, narrowed: true };
          }
        } else if (this.track === 'audit') {
          // Even when driver.confirm omits narrowedRepro, ALWAYS re-run the original audit reproduction once to confirm repeatability.
          const { cid: ev2Id, reason: cReason } = await runConfirmVerify(claim, `${id}-c`);
          if (cReason) {
            rejectConfirm(cReason, ev2Id, false, 'repeat check failed');
            return;
          }
          finding.checks.confirmation = { ok: true, reason: confirmReason, evidenceId: ev2Id, narrowed: false };
        } else {
          // optimize without narrowed files: verify tamper integrity after confirm step
          const postC = tamperOf(p.root, this.contract);
          if (!postC.ok) {
            this.gate.disqualify(id, 'tamper_detected');
            this.emit({ type: 'lab.tamper', branch: id, changed: postC.changed.slice(0, 10), c: this.cascade() });
            this.door(branch, 'tamper_detected', STAGE.confirm, { evidenceId: evId, summary: `${branch.title || id}: tampered during confirmation` });
            recordQ({ stage: STAGE.confirm, failureReason: 'tamper_detected' });
            return;
          }
          finding.checks.confirmation = { ok: true, reason: confirmReason, evidenceId: evId, narrowed: false };
        }
      } else if (this.track === 'audit') {
        // default harness confirmation: repeat the reproduction command once to rule out non-deterministic one-offs
        const ev2Id = this.nextEvidenceId(`${id}-c`);
        const vr2 = await verify({ id: ev2Id, branchId: id, root: p.root, contract: this.contract, track: this.track, claim, signal: bac.signal, repo: this.place.repo || null, env: proxyEnv });
        this.evidence.set(ev2Id, vr2.evidence);
        branch.evidenceIds.push(ev2Id);
        writeJson(path.join(this.dir, 'evidence', `${ev2Id}.json`), vr2.evidence);
        if (!vr2.ok) {
          const doorWhy = vr2.reason === 'tamper_detected' ? 'tamper_detected' : 'not_confirmed';
          finding.checks.confirmation = { ok: false, reason: `repeat check failed (${vr2.reason})`, evidenceId: ev2Id, narrowed: false };
          finding.state = 'disputed';
          this.findings.push(finding);
          appendJsonl(path.join(this.dir, 'findings.jsonl'), finding);
          this.emit({ type: 'lab.gate', branch: id, stage: 'confirm', ok: false, reason: doorWhy, c: this.cascade() });
          this.door(branch, doorWhy, STAGE.confirm, { evidenceId: ev2Id, summary: `${branch.title || id}: repeat check failed` });
          recordQ({ stage: STAGE.confirm, verifyPassed: true, refutePassed: true, failureReason: doorWhy });
          return;
        }
        finding.checks.confirmation = { ok: true, reason: confirmReason, evidenceId: ev2Id, narrowed: false };
      } else {
        const postC = tamperOf(p.root, this.contract);
        if (!postC.ok) {
          this.gate.disqualify(id, 'tamper_detected');
          this.emit({ type: 'lab.tamper', branch: id, changed: postC.changed.slice(0, 10), c: this.cascade() });
          this.door(branch, 'tamper_detected', STAGE.confirm, { evidenceId: evId, summary: `${branch.title || id}: tampered` });
          recordQ({ stage: STAGE.confirm, failureReason: 'tamper_detected' });
          return;
        }
        finding.checks.confirmation = { ok: true, reason: 'multi-run benchmark & integrity confirmed', evidenceId: evId, narrowed: false };
      }
      this.counts.confirmPass++;
      this.emit({ type: 'lab.gate', branch: id, stage: 'confirm', ok: true, narrowed, c: this.cascade() });

      // Cascade 6: the ledger takes only what the gate promotes (L2).
      // First run an atomic synchronous duplicate check against verified findings so parallel branches in the same
      // generation that discovered the same root cause cannot both be promoted.
      branch.cascadeStage = STAGE.ledger;
      if (isStopped()) {
        branch.status = 'stopped';
        return;
      }
      const dupBeforePromote = this.vault.checkDuplicate(
        {
          title: finding.title,
          summary: finding.summary,
          targetSurface: finding.targetSurface,
          approachTag: finding.approachTag,
          repro: finding.reproPath,
          expect: finding.expect,
          chainedFrom: finding.chainedFrom,
        },
        this.findings,
        { track: this.track },
      );
      if (dupBeforePromote) {
        branch.novelty = 'duplicate';
        branch.cascadeStage = STAGE.lit;
        this.emit({ type: 'lab.gate', branch: id, stage: 'lit', ok: false, reason: 'duplicate', c: this.cascade() });
        this.door(branch, 'duplicate', STAGE.lit, { evidenceId: evId, summary: dupBeforePromote.reason || branch.title });
        recordQ({ stage: STAGE.lit, failureReason: 'duplicate', summary: dupBeforePromote.reason });
        return;
      }
      const branchExtraIds = branch.evidenceIds.filter((eid) => {
        if (eid === evId) return false;
        const evObj = this.evidence.get(eid);
        return !!(evObj && (evObj.kind === 'http_trace' || evObj.kind === 'gui_screenshot'));
      });
      if (httpEv && !branchExtraIds.includes(httpEv.id)) branchExtraIds.push(httpEv.id);
      if (branchExtraIds.length) finding.extraEvidenceIds = branchExtraIds;
      await this.gate.promote({ findingId: finding.id, branchId: id, evidenceId: evId, refuteId: refId });
      finding.state = 'verified';
      this.findings.push(finding);
      appendJsonl(path.join(this.dir, 'findings.jsonl'), finding);
      this.counts.verified++;
      branch.status = 'verified';
      const prevBest = this.bestScore;
      let scoreGain = 0;
      if (this.track === 'optimize' && this.better(branch.score, this.bestScore)) {
        scoreGain = this.gain(branch.score, prevBest);
        this.bestScore = branch.score;
        this.bestBranchId = id;
        this.emit({ type: 'lab.score', branch: id, score: branch.score, baseline: this.baselineScore, c: this.cascade() });
      }
      this.vault.registry.recordAttempt(branch.targetSurface || '', { verified: true });
      recordQ({ stage: STAGE.ledger, verifyPassed: true, refutePassed: true, confirmPassed: true, verified: true, chained: finding.chainedFrom.length > 0, scoreGain });
      this.emit({ type: 'lab.finding', id: finding.id, branch: id, title: clip(maskText(finding.title), 120), severity: finding.severity, novelty: nov.novelty, ...(rec.sameProvider ? { sameProvider: true } : {}), c: this.cascade() });
    } catch (err) {
      if (isStopped()) branch.status = 'stopped';
      else {
        const msgStr = clip(maskText(err && (err.code || err.message)), 200);
        this.door(branch, 'error', branch.cascadeStage || STAGE.verify, { summary: msgStr });
        recordQ({ stage: branch.cascadeStage || STAGE.verify, failureReason: 'error', summary: msgStr });
      }
    } finally {
      branch.pendingApprovals = 0;
      this.lastProgressAt.delete(id);
      this.ac.signal.removeEventListener('abort', onRunAbort);
      this.branchAcs.delete(id);
      if (branchProxy) {
        this.branchProxies.delete(id);
        await branchProxy.close().catch(() => {});
      }
      if (opened) {
        if (this.track === 'optimize' && !Array.isArray(branch.files)) {
          try {
            const col = await this.place.collect(id);
            if (col && Array.isArray(col.files) && col.files.length > 0) {
              branch.files = col.files;
              branch.partialPatch = true;
              if (col.cut) branch.partialPatchCut = true;
            }
          } catch {
            /* best effort */
          }
        }
        await this.place.close(id).catch(() => {});
      }
      writeJson(path.join(this.dir, 'branches', `${id}.json`), { ...branch, prompt: (this.prompts.get(id) || '').slice(0, 20000) });
    }
  }

  saveRun() {
    if (!this.made) return; // (a run refused before it started writes nothing)
    try {
      writeJson(path.join(this.dir, 'run.json'), this.record());
    } catch {
      /* the folder is gone */
    }
  }

  // run.json (also what a restart reads to remove a cut-off run's places)
  record() {
    const winner = this.gate.branches.get(this.bestBranchId);
    const verified = this.over && this.status === 'done' && winner && !winner.tampered && !winner.disqualified &&
      [...this.gate.findings.values()].some((f) => f.branchId === this.bestBranchId);
    return {
      id: this.id,
      sessionId: this.sessionId,
      turnId: this.turn ? this.turn.turnId : null,
      track: this.track,
      targetKind: this.contract ? this.contract.targetKind : (this.raw ? this.raw.targetKind : 'local_repo'),
      kernelVersion: this.kernelVersion || null,
      goal: this.goal,
      status: this.over ? this.status : 'running',
      endReason: this.endReason || null,
      scopeDigest: this.contract ? this.contract.digest : null,
      evalDigest: this.contract ? this.contract.evalDigest : null,
      workspace: this.raw ? this.raw.workspace : null,
      budgets: this.raw ? this.raw.budgets : null,
      searchAllowed: !!(this.raw && this.raw.searchAllowed),
      mouseAllowed: !!(this.contract ? this.contract.mouseAllowed : this.raw && this.raw.mouseAllowed),
      allowedWindows: this.contract ? this.contract.allowedWindows : (this.raw && this.raw.allowedWindows) || [],
      proxy: this.proxySummary(),
      startedAt: this.startedAt || null,
      currentGen: this.gen,
      bestBranchId: this.bestBranchId,
      winnerPatchHash: verified ? this.place?.patchDigests.get(this.bestBranchId) : null,
      bestScore: this.bestScore,
      baselineScore: this.baselineScore,
      counts: this.counts,
      closedDoors: this.doors.size,
      questions: this.swarm.questions.length,
      vaultEntries: this.vault.entries.length,
      tastings: this.tastings.length,
      ...(this.meta ? { meta: metaSummary(this.meta) } : {}),
      placesLeft: this.over ? this.placesLeft : null,
      repo: this.place && this.place.mode === 'git' ? this.place.repo : null,
      places: this.place ? this.place.record : null,
      adopted: this.adopted || null,
      updatedAt: Date.now(),
    };
  }

  // what the page and GameMaster read (GET /api/sessions/:id/lab)
  snapshot() {
    const evExcerpt = (evId) => evidenceExcerpt(evId ? this.evidence.get(evId) : null);
    const branchEvidenceItems = (b) =>
      (Array.isArray(b.evidenceIds) ? b.evidenceIds : [])
        .map((eid) => this.evidence.get(eid))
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
        for (const eid of f.extraEvidenceIds) add(this.evidence.get(eid));
      }
      if (f.branchId) {
        for (const e of this.evidence.values()) {
          if (e && e.branchId === f.branchId && (e.kind === 'http_trace' || e.kind === 'gui_screenshot')) add(e);
        }
      }
      return out;
    };
    return {
      id: this.id,
      goal: this.goal,
      track: this.track,
      targetKind: this.contract ? this.contract.targetKind : (this.raw ? this.raw.targetKind : 'local_repo'),
      kernelVersion: this.kernelVersion || null,
      status: this.over ? this.status : 'running',
      reason: this.endReason || null,
      startedAt: this.startedAt || null,
      budgets: this.contract ? this.contract.budgets : this.raw ? this.raw.budgets : null,
      proxy: this.proxySummary(),
      mouseAllowed: !!(this.contract ? this.contract.mouseAllowed : this.raw && this.raw.mouseAllowed),
      allowedWindows: this.contract ? this.contract.allowedWindows : (this.raw && this.raw.allowedWindows) || [],
      gen: this.gen,
      maxGen: this.raw ? this.raw.budgets.maxGenerations : 0,
      cascade: this.cascade(),
      baselineScore: this.baselineScore,
      bestScore: this.bestScore,
      bestBranchId: this.bestBranchId,
      generations: this.generations.map((g) => generationSummary(g)),
      branches: this.branches.map((b) => ({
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
        pendingApprovals: b.pendingApprovals || 0,
      })),
      findings: this.findings.map((f) => ({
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
        checks: f.checks
          ? {
              verify: !!(f.checks.verify && f.checks.verify.ok),
              refute: !!(f.checks.refutation && f.checks.refutation.passed),
              confirm: !!(f.checks.confirmation && f.checks.confirmation.ok),
              ledger: f.state === 'verified',
            }
          : null,
        evidenceExcerpt: evExcerpt(f.evidenceId),
        evidenceItems: findingEvidenceItems(f),
        sameProvider: !!(f.tags && f.tags.includes('same_provider')),
      })),
      closedDoors: this.doors.list().map((d) => ({ id: d.id, gen: d.gen, branch: d.branchId, questionId: d.questionId || null, reason: d.reason, stage: d.failedAtStage, summary: maskText(d.summary), ...(d.sameProvider ? { sameProvider: true } : {}) })),
      questions: this.swarm.top(8),
      vault: this.vault.view(),
      tasting: this.tastings.slice(-10).map((t) => formatTastingRecord(t)),
      meta: this.meta || null,
      placesLeft: this.over ? this.placesLeft : null,
      pendingApprovals: this.branches.reduce((n, b) => n + (b.pendingApprovals || 0), 0),
      over: this.over,
      adopted: this.adopted || null,
    };
  }

  // the report state (report.js)
  state() {
    return {
      id: this.id,
      goal: this.goal,
      track: this.track,
      targetKind: this.contract ? this.contract.targetKind : (this.raw ? this.raw.targetKind : 'local_repo'),
      kernelVersion: this.kernelVersion || null,
      scopeDigest: this.contract ? this.contract.digest : null,
      evalDigest: this.contract ? this.contract.evalDigest : null,
      workspace: this.raw ? this.raw.workspace : null,
      findings: this.findings,
      evidence: this.evidence,
      closedDoors: this.doors.list(),
      generations: this.generations,
      branches: this.branches,
      questions: this.swarm.list(),
      vault: this.vault.entries.slice(),
      proxy: this.proxySummary(),
      evaluator: this.contract ? this.contract.evaluator : (this.raw ? this.raw.evaluator : null),
      meta: this.meta || null,
      baselineScore: this.baselineScore,
      bestScore: this.bestScore,
      bestBranchId: this.bestBranchId,
    };
  }

  // the turn's answer: what happened, in the page's language
  reportText() {
    const L = (k, v) => msg(this.lang, k, v);
    const lines = [L('lab.report.head', { id: this.id, track: this.track, gens: this.generations.length, reason: L(`lab.reason.${this.endReason}`) })];
    lines.push(L('lab.report.cascade', { candidates: this.counts.candidates, verify: this.counts.verifyPass, refute: this.counts.refutePass, verified: this.counts.verified, doors: this.doors.size }));
    if (this.track === 'optimize' && this.baselineScore != null) lines.push(L('lab.report.score', { base: this.baselineScore, best: this.bestScore, branch: this.bestBranchId || '-' }));
    for (const f of this.findings.filter((x) => x.state === 'verified').slice(0, 10)) lines.push(`- ${f.id} ${maskText(f.title)}${f.severity ? ` (${f.severity})` : ''}${f.tags && f.tags.includes('same_provider') ? ' [same_provider]' : ''}`);
    if (this.error) lines.push(L('lab.report.error', { error: this.error }));
    lines.push(L('lab.report.places', { n: this.placesLeft || 0 }));
    return lines.join('\n');
  }
}
