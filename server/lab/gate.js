// LAB's JS enforced gate (Phase 1–2, D5 (a)). It keeps the same invariants that kernel v0.5.0 will prove in Phase 3
// (docs/internal/lab-mode.md 4-2, L1–L6), checked here in code. Every state change of a run goes through it; a
// refusal throws LabRefused and is recorded (refusals) so the run can write it into the Closed-Doors Index.
//   L1  init(contract)       once, with an approved, frozen contract; its digest is checked on every later call
//   L2  promote(...)         a finding needs harness evidence (ok, matching evalDigest) and a passed refutation
//   L3  recordRefute(...)    refuter provider ≠ origin provider, unless the contract allows one provider (tagged)
//   L4  recordEvidence(...)  a tampered branch (immutable files changed) is disqualified for good
//   L5  openGeneration / openBranch: generations, branches and time stay within the budgets; STOP closes the gate
//   L6  checkTarget(origin, opts)  only allowed origins, methods, body size, rate window, never port 3939
//   L6+ checkWindow(winInfo)       only allowedWindows (D7: default OFF), never Crunch Code self window
//   +   adopt(branchId)            only a verified, untampered branch; worktrees: trackPlace / releasePlace / assertClean
import { contractDigest, checkOrigin, DEFAULT_HTTP_METHODS, DESTRUCTIVE_HTTP_METHODS, RATE_LIMIT_DEFAULTS } from './scope.js';
import { checkLabWindowAccess } from './mouse.js';

const MAX_REFUSALS = 500;

export class LabRefused extends Error {
  constructor(code, detail = '') {
    super(`LAB gate refused: ${code}${detail ? ` (${detail})` : ''}`);
    this.code = code;
    this.detail = detail;
  }
}

export class LabGate {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.contract = null;
    this.digest = null;
    this.startedAt = 0;
    this.gen = 0;
    this.branches = new Map(); // id → { id, gen, provider, tampered, disqualified }
    this.evidence = new Map(); // id → { id, branchId, ok, evalDigest, harnessExecuted }
    this.refutes = new Map(); // id → { id, evidenceId, originProvider, refuterProvider, passed, sameProvider }
    this.findings = new Map(); // id → { id, branchId, evidenceId, refuteId, sameProvider }
    this.adopted = new Set();
    this.places = new Set(); // worktrees / copies open now
    this.rateTimestamps = []; // sliding 60-second request timestamps for L5/L6 rate limiting
    this.stopped = '';
    this.refusals = [];
  }

  refuse(code, detail = '') {
    this.refusals.push({ code, detail, at: this.now() });
    if (this.refusals.length > MAX_REFUSALS) this.refusals.shift();
    throw new LabRefused(code, detail);
  }

  // L1: a run starts only with an approved contract; it is locked for the rest of the run
  init(contract) {
    if (this.contract) this.refuse('contractLocked');
    if (!contract || contract.approved !== true || contract.approvedAt == null) this.refuse('scopeNotApproved');
    if (!contract.immutableDigests || !contract.digest || !Object.isFrozen(contract)) this.refuse('contractNotFrozen');
    if (contractDigest(contract) !== contract.digest) this.refuse('contractChanged');
    this.contract = contract;
    this.digest = contract.digest;
    this.startedAt = this.now();
  }

  live() {
    if (!this.contract) this.refuse('scopeNotApproved');
    if (contractDigest(this.contract) !== this.digest) this.refuse('contractChanged');
  }

  // the reason no new work may start, or ''
  overBudget() {
    const b = this.contract.budgets;
    if (this.stopped) return this.stopped;
    if (this.now() - this.startedAt >= b.timeLimitMin * 60000) return 'timeLimit';
    return '';
  }

  stop(why = 'stopped') {
    if (!this.stopped) this.stopped = why;
  }

  // L5
  openGeneration(gen) {
    this.live();
    const over = this.overBudget();
    if (over) this.refuse(over);
    if (gen > this.contract.budgets.maxGenerations) this.refuse('genLimit', `${gen} > ${this.contract.budgets.maxGenerations}`);
    this.gen = gen;
  }

  openBranch({ id, gen, provider }) {
    this.live();
    const over = this.overBudget();
    if (over) this.refuse(over);
    if (this.gen < 1 || gen !== this.gen) this.refuse('wrongGeneration', `${gen} ≠ ${this.gen}`);
    if (this.branches.has(id)) this.refuse('branchExists', id);
    if (this.branches.size >= this.contract.budgets.maxTotalBranches) this.refuse('branchLimit', `${this.contract.budgets.maxTotalBranches}`);
    this.branches.set(id, { id, gen, provider: String(provider || '?'), tampered: false, disqualified: '' });
  }

  disqualify(branchId, why) {
    const b = this.branches.get(branchId);
    if (b && !b.disqualified) b.disqualified = why;
  }

  // L4 (+ the evidence half of L2): only the harness's own runs count; a digest that is not the contract's means the
  // evaluator or the tests were changed: the branch is out for good
  recordEvidence({ id, branchId, ok, evalDigest, harnessExecuted }) {
    this.live();
    const b = this.branches.get(branchId);
    if (!b) this.refuse('unknownBranch', branchId);
    if (b.tampered || b.disqualified === 'tamper_detected') this.refuse('tampered', branchId);
    if (harnessExecuted !== true) this.refuse('notHarness', id);
    if (evalDigest !== this.contract.evalDigest) {
      b.tampered = true;
      this.disqualify(branchId, 'tamper_detected');
      this.evidence.set(id, { id, branchId, ok: false, evalDigest, harnessExecuted: true, tampered: true });
      this.refuse('evalTampered', branchId);
    }
    this.evidence.set(id, { id, branchId, ok: ok === true, evalDigest, harnessExecuted: true, tampered: false });
  }

  // L3
  recordRefute({ id, evidenceId, originProvider, refuterProvider, passed }) {
    this.live();
    const e = this.evidence.get(evidenceId);
    if (!e) this.refuse('unknownEvidence', evidenceId);
    const same = String(originProvider) === String(refuterProvider);
    if (same && !this.contract.allowSameProvider) this.refuse('sameProvider', String(refuterProvider));
    const rec = { id, evidenceId, originProvider: String(originProvider), refuterProvider: String(refuterProvider), passed: passed === true, sameProvider: same };
    this.refutes.set(id, rec);
    return rec;
  }

  // L2: verified only with ok evidence from the harness, the contract's digest, an untampered branch and a passed
  // refutation of that very evidence
  promote({ findingId, branchId, evidenceId, refuteId }) {
    this.live();
    if (this.findings.has(findingId)) this.refuse('findingExists', findingId);
    const b = this.branches.get(branchId);
    const e = evidenceId ? this.evidence.get(evidenceId) : null;
    const r = refuteId ? this.refutes.get(refuteId) : null;
    if (!b) this.refuse('unknownBranch', branchId);
    if (b.tampered || b.disqualified === 'tamper_detected') this.refuse('tampered', branchId);
    if (b.disqualified) this.refuse('disqualified', `${branchId}: ${b.disqualified}`);
    if (!e || e.branchId !== branchId || !e.ok || !e.harnessExecuted || e.evalDigest !== this.contract.evalDigest) this.refuse('unverified', `${findingId}: no passing harness evidence`);
    if (!r || r.evidenceId !== evidenceId || !r.passed) this.refuse('unverified', `${findingId}: no passed refutation`);
    const f = { id: findingId, branchId, evidenceId, refuteId, sameProvider: r.sameProvider };
    this.findings.set(findingId, f);
    return f;
  }

  // a branch's change into the user's folder: only one that holds a verified finding and was never tampered with
  adopt(branchId) {
    this.live();
    const b = this.branches.get(branchId);
    if (!b) this.refuse('unknownBranch', branchId);
    if (b.tampered || b.disqualified) this.refuse('tampered', branchId);
    if (![...this.findings.values()].some((f) => f.branchId === branchId)) this.refuse('unverified', branchId);
    this.adopted.add(branchId);
  }

  // L6 (+ L5 rate / method / body size enforcement)
  checkTarget(origin, { method = null, bodyBytes = 0, now = null, checkRate = undefined } = {}) {
    this.live();
    const bad = checkOrigin(origin);
    if (bad) this.refuse(bad.code, String(origin));
    let u;
    try {
      u = new URL(String(origin));
    } catch {
      this.refuse('badOrigin', String(origin));
    }
    const o = u.origin;
    if (this.contract.deniedOrigins.includes(o)) this.refuse('prodPort', o);
    if (!this.contract.allowedOrigins.includes(o)) this.refuse('scopeDenied', o);
    if (method != null) {
      const m = String(method).trim().toUpperCase();
      const allowedMethods = Array.isArray(this.contract.allowedHttpMethods) ? this.contract.allowedHttpMethods : DEFAULT_HTTP_METHODS;
      if (m === 'CONNECT') {
        if (u.protocol !== 'https:') this.refuse('scopeDenied', 'CONNECT requires an allowed https origin');
        const readOnly = this.contract.destructivePolicy === 'read_only' || !allowedMethods.some((x) => DESTRUCTIVE_HTTP_METHODS.has(x));
        if (readOnly) this.refuse('methodDenied', 'CONNECT is refused under read_only HTTP policy');
      } else if (!allowedMethods.includes(m)) {
        this.refuse('methodDenied', m);
      }
    }
    const rl = this.contract.rateLimit || RATE_LIMIT_DEFAULTS;
    if (typeof bodyBytes === 'boolean' || !Number.isFinite(bodyBytes) || bodyBytes < 0 || bodyBytes > rl.maxBodyBytes) {
      this.refuse('bodyTooLarge', `${bodyBytes} > ${rl.maxBodyBytes}`);
    }
    const doRate = checkRate !== undefined ? checkRate === true : method != null;
    if (doRate) {
      const ts = Number.isFinite(now) ? now : this.now();
      const cutoff = ts - 60000;
      while (this.rateTimestamps.length && this.rateTimestamps[0] <= cutoff) this.rateTimestamps.shift();
      if (this.rateTimestamps.length >= rl.requestsPerMin) {
        this.refuse('rateLimit', `${rl.requestsPerMin}/min`);
      }
      this.rateTimestamps.push(ts);
    }
  }

  // L6 GUI window scope check (D7: default OFF unless allowedWindows is non-empty)
  checkWindow(winInfo) {
    this.live();
    const res = checkLabWindowAccess(winInfo, this.contract.allowedWindows || []);
    if (!res.allowed) this.refuse('scopeDenied', res.reason || 'window denied');
  }

  // the cleanup guarantee: every place opened is released before the run ends
  trackPlace(p) {
    this.places.add(p);
  }

  releasePlace(p) {
    this.places.delete(p);
  }

  assertClean() {
    if (this.places.size) this.refuse('placesLeft', [...this.places].join(', '));
  }

  view() {
    return { gen: this.gen, branches: this.branches.size, evidence: this.evidence.size, refutes: this.refutes.size, findings: this.findings.size, stopped: this.stopped || null, refusals: this.refusals.slice(-20) };
  }
}
