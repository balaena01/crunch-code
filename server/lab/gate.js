// LAB's enforced gate (Phase 3C: JS mirror checks + Lean 4 kernel v0.5.0 RPC).
// Keeps the 6 invariants proved in kernel/Kernel/Proofs/Lab.lean (L1–L6):
//   L1  init(contract)       once, with an approved, frozen contract; its digest is checked on every later call
//   L2  promote(...)         a finding needs harness evidence (ok, matching evalDigest) and a passed refutation
//   L3  recordRefute(...)    refuter provider ≠ origin provider, unless the contract allows one provider (tagged)
//   L4  recordEvidence(...)  a tampered branch (immutable files changed) is disqualified for good
//   L5  openGeneration / openBranch: generations, branches, cost and time stay within the budgets; STOP closes the gate
//   L6  checkTarget(origin, opts)  only allowed origins, methods, body size, rate window, never port 3939
//   L6+ checkWindow(winInfo)       only allowedWindows (D7: default OFF), never Crunch Code self window
//   +   adopt(branchId)            only a verified, untampered branch; worktrees: trackPlace / releasePlace / assertClean
// When a v0.5.0+ Lean 4 kernel Gate is passed via `{ kernel }`, every state transition runs BOTH JS mirror checks
// (defense-in-depth) AND the Lean 4 kernel RPC fail-closed (a kernel refusal or GateDown throws LabRefused).
// When `kernel` is null (JS-only fallback for local_repo/local_service without v0.5.0), all methods stay synchronous.
import { contractDigest, checkOrigin, DEFAULT_HTTP_METHODS, DESTRUCTIVE_HTTP_METHODS, RATE_LIMIT_DEFAULTS } from './scope.js';
import { checkLabWindowAccess } from './mouse.js';

const MAX_REFUSALS = 500;
const WIN = process.platform === 'win32';
const SKIP_KERNEL_TARGET_ERRS = new Set(['badOrigin', 'privateTarget', 'externalNotYet']);

// Normalize immutable path keys identically to server/kernel/index.js normPath (forward slashes, no trailing slash,
// lowercase on Windows) so L4 `overlaps` / `under` in Lean matches both files and protected directories (e.g. `eval/`).
export function normImmutableKey(p) {
  let s = String(p || '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (WIN) s = s.toLowerCase();
  return s ? `fs:${s}` : '';
}

export class LabRefused extends Error {
  constructor(code, detail = '') {
    super(`LAB gate refused: ${code}${detail ? ` (${detail})` : ''}`);
    this.code = code;
    this.detail = detail;
  }
}

export class LabGate {
  constructor({ now = () => Date.now(), kernel = null } = {}) {
    this.now = now;
    this.kernel = kernel || null;
    this.kernelVersion = this.kernel && this.kernel.info ? this.kernel.info.version || null : null;
    this._chain = Promise.resolve();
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

  detachKernel() {
    this.kernel = null;
  }

  _assertKernelLive() {
    if (this.kernel && this.kernel.broken) {
      this.stop('kernelDown');
      this.refuse('kernelDown', String(this.kernel.broken));
    }
  }

  _enqueue(fn) {
    this._assertKernelLive();
    const run = this._chain.then(
      () => {
        this._assertKernelLive();
        return fn();
      },
      () => {
        this._assertKernelLive();
        return fn();
      },
    );
    this._chain = run.catch(() => {});
    return run;
  }

  _failFromKernel(err, { fallback = 'kernelRefused', mapBudgetToBranch = false } = {}) {
    if (err instanceof LabRefused) throw err;
    if (err && err.code === 'kernelDown') {
      this.stop('kernelDown');
      this.refuse('kernelDown', err.message || 'kernel unavailable');
    }
    if (err && err.code === 'kernelRefused') {
      const code = mapBudgetToBranch && err.error === 'budgetExceeded' ? 'branchLimit' : err.error || fallback;
      this.refuse(code, err.move || err.message || '');
    }
    this.refuse(fallback, err && err.message ? err.message : String(err));
  }

  refuse(code, detail = '') {
    this.refusals.push({ code, detail, at: this.now() });
    if (this.refusals.length > MAX_REFUSALS) this.refusals.shift();
    throw new LabRefused(code, detail);
  }

  // L1: a run starts only with an approved contract; it is locked for the rest of the run
  init(contract) {
    this._assertKernelLive();
    if (this.contract) this.refuse('contractLocked');
    if (!contract || contract.approved !== true || contract.approvedAt == null) this.refuse('scopeNotApproved');
    if (!contract.immutableDigests || !contract.digest || !Object.isFrozen(contract)) this.refuse('contractNotFrozen');
    if (contractDigest(contract) !== contract.digest) this.refuse('contractChanged');
    if (!this.kernel) {
      this.contract = contract;
      this.digest = contract.digest;
      this.startedAt = this.now();
      return;
    }
    return this._enqueue(async () => {
      if (this.contract) this.refuse('contractLocked');
      const allowedMethods = Array.isArray(contract.allowedHttpMethods) && contract.allowedHttpMethods.length
        ? contract.allowedHttpMethods.slice()
        : DEFAULT_HTTP_METHODS.slice();
      const isExternal = contract.targetKind === 'authorized_external';
      const hasDestructive = allowedMethods.some((m) => DESTRUCTIVE_HTTP_METHODS.has(m));
      const hasHttps = Array.isArray(contract.allowedOrigins) && contract.allowedOrigins.some((o) => String(o).startsWith('https://'));
      // Never auto-enable CONNECT for authorized_external (requires explicit 'CONNECT' in allowedHttpMethods and non-read_only).
      if (!isExternal && contract.destructivePolicy !== 'read_only' && hasDestructive && hasHttps && !allowedMethods.includes('CONNECT')) {
        allowedMethods.push('CONNECT');
      }
      const immutableKeys = [...new Set((contract.immutablePaths || []).map(normImmutableKey).filter(Boolean))];
      const rl = contract.rateLimit || RATE_LIMIT_DEFAULTS;
      try {
        await this.kernel.labInit({
          maxGen: contract.budgets.maxGenerations,
          maxBranches: contract.budgets.maxTotalBranches,
          maxCost: Number.isInteger(contract.budgets.maxCost) && contract.budgets.maxCost >= 0 ? contract.budgets.maxCost : 0,
          maxRate: rl.requestsPerMin,
          requireDistinctProvider: !contract.allowSameProvider,
          evalDigest: contract.evalDigest,
          immutableKeys,
          allowedTargets: contract.allowedOrigins || [],
          deniedTargets: contract.deniedOrigins || [],
          allowedMethods,
        });
      } catch (err) {
        this._failFromKernel(err, { fallback: 'contractLocked' });
      }
      this.contract = contract;
      this.digest = contract.digest;
      this.startedAt = this.now();
    });
  }

  live() {
    if (!this.contract) this.refuse('scopeNotApproved');
    if (contractDigest(this.contract) !== this.digest) this.refuse('contractChanged');
  }

  // the reason no new work may start, or ''
  overBudget() {
    const b = this.contract.budgets;
    if (this.stopped) return this.stopped;
    if (b.timeLimitMin > 0 && this.now() - this.startedAt >= b.timeLimitMin * 60000) return 'timeLimit';
    return '';
  }

  stop(why = 'stopped') {
    if (!this.stopped) this.stopped = why;
  }

  // L5
  openGeneration(gen) {
    this._assertKernelLive();
    this.live();
    const over = this.overBudget();
    if (over) this.refuse(over);
    if (gen > this.contract.budgets.maxGenerations) this.refuse('genLimit', `${gen} > ${this.contract.budgets.maxGenerations}`);
    this.gen = gen;
  }

  openBranch({ id, gen, provider, cost = 0 }) {
    this._assertKernelLive();
    this.live();
    const over = this.overBudget();
    if (over) this.refuse(over);
    if (this.gen < 1 || gen !== this.gen) this.refuse('wrongGeneration', `${gen} ≠ ${this.gen}`);
    if (this.branches.has(id)) this.refuse('branchExists', id);
    const branchCost = Number.isInteger(cost) && cost >= 0 ? cost : 0;
    const prov = String(provider || '?');
    if (!this.kernel) {
      if (this.branches.size >= this.contract.budgets.maxTotalBranches) this.refuse('branchLimit', `${this.contract.budgets.maxTotalBranches}`);
      this.branches.set(id, { id, gen, provider: prov, tampered: false, disqualified: '' });
      return;
    }
    return this._enqueue(async () => {
      this.live();
      const overNow = this.overBudget();
      if (overNow) this.refuse(overNow);
      if (this.gen < 1 || gen !== this.gen) this.refuse('wrongGeneration', `${gen} ≠ ${this.gen}`);
      if (this.branches.has(id)) this.refuse('branchExists', id);
      const hitCap = this.branches.size >= this.contract.budgets.maxTotalBranches;
      try {
        await this.kernel.labBranchOpen({ gen, branchId: id, provider: prov, cost: branchCost });
      } catch (err) {
        this._failFromKernel(err, { fallback: 'budgetExceeded', mapBudgetToBranch: hitCap });
      }
      if (hitCap) this.refuse('branchLimit', `${this.contract.budgets.maxTotalBranches}`);
      this.branches.set(id, { id, gen, provider: prov, tampered: false, disqualified: '' });
    });
  }

  disqualify(branchId, why) {
    const b = this.branches.get(branchId);
    if (b && !b.disqualified) b.disqualified = why;
  }

  // L4 (+ the evidence half of L2): only the harness's own runs count; a digest that is not the contract's means the
  // evaluator or the tests were changed: the branch is out for good
  recordEvidence({ id, branchId, ok, evalDigest, harnessExecuted }) {
    this._assertKernelLive();
    this.live();
    const b = this.branches.get(branchId);
    if (!b) this.refuse('unknownBranch', branchId);
    if (b.tampered || b.disqualified === 'tamper_detected') this.refuse('tampered', branchId);
    if (harnessExecuted !== true) this.refuse('notHarness', id);
    if (!this.kernel) {
      if (evalDigest !== this.contract.evalDigest) {
        b.tampered = true;
        this.disqualify(branchId, 'tamper_detected');
        this.evidence.set(id, { id, branchId, ok: false, evalDigest, harnessExecuted: true, tampered: true });
        this.refuse('evalTampered', branchId);
      }
      this.evidence.set(id, { id, branchId, ok: ok === true, evalDigest, harnessExecuted: true, tampered: false });
      return;
    }
    return this._enqueue(async () => {
      this.live();
      const br = this.branches.get(branchId);
      if (!br) this.refuse('unknownBranch', branchId);
      if (br.tampered || br.disqualified === 'tamper_detected') this.refuse('tampered', branchId);
      const tamperedDigest = evalDigest !== this.contract.evalDigest;
      if (tamperedDigest) {
        br.tampered = true;
        this.disqualify(branchId, 'tamper_detected');
        this.evidence.set(id, { id, branchId, ok: false, evalDigest, harnessExecuted: true, tampered: true });
        try {
          await this.kernel.labRecordEvidence({ evidenceId: id, branchId, ok: false, evalDigest: String(evalDigest || 'tampered') });
        } catch (err) {
          if (err && err.code === 'kernelDown') this._failFromKernel(err);
          // Expected kernel refusal: evalTampered (recorded in kernel.jsonl)
        }
        this.refuse('evalTampered', branchId);
      }
      try {
        await this.kernel.labRecordEvidence({ evidenceId: id, branchId, ok: ok === true, evalDigest: String(evalDigest || '') });
      } catch (err) {
        if (err && err.code === 'kernelRefused' && err.error === 'evalTampered') {
          br.tampered = true;
          this.disqualify(branchId, 'tamper_detected');
          this.evidence.set(id, { id, branchId, ok: false, evalDigest, harnessExecuted: true, tampered: true });
        }
        this._failFromKernel(err, { fallback: 'evalTampered' });
      }
      this.evidence.set(id, { id, branchId, ok: ok === true, evalDigest, harnessExecuted: true, tampered: false });
    });
  }

  // L3
  recordRefute({ id, evidenceId, originProvider, refuterProvider, passed }) {
    this._assertKernelLive();
    this.live();
    const e = this.evidence.get(evidenceId);
    if (!e) this.refuse('unknownEvidence', evidenceId);
    const orig = String(originProvider);
    const refu = String(refuterProvider);
    const same = orig === refu;
    if (!this.kernel) {
      if (same && !this.contract.allowSameProvider) this.refuse('sameProvider', refu);
      const rec = { id, evidenceId, originProvider: orig, refuterProvider: refu, passed: passed === true, sameProvider: same };
      this.refutes.set(id, rec);
      return rec;
    }
    return this._enqueue(async () => {
      this.live();
      if (!this.evidence.get(evidenceId)) this.refuse('unknownEvidence', evidenceId);
      try {
        await this.kernel.labRecordRefute({
          refuteId: id,
          evidenceId,
          originProvider: orig,
          refuterProvider: refu,
          passed: passed === true,
        });
      } catch (err) {
        this._failFromKernel(err, { fallback: 'sameProvider' });
      }
      if (same && !this.contract.allowSameProvider) this.refuse('sameProvider', refu);
      const rec = { id, evidenceId, originProvider: orig, refuterProvider: refu, passed: passed === true, sameProvider: same };
      this.refutes.set(id, rec);
      return rec;
    });
  }

  // L2: verified only with ok evidence from the harness, the contract's digest, an untampered branch and a passed
  // refutation of that very evidence
  promote({ findingId, branchId, evidenceId, refuteId }) {
    this._assertKernelLive();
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
    if (!this.kernel) {
      this.findings.set(findingId, f);
      return f;
    }
    return this._enqueue(async () => {
      this.live();
      if (this.findings.has(findingId)) this.refuse('findingExists', findingId);
      const br = this.branches.get(branchId);
      if (!br) this.refuse('unknownBranch', branchId);
      if (br.tampered || br.disqualified === 'tamper_detected') this.refuse('tampered', branchId);
      if (br.disqualified) this.refuse('disqualified', `${branchId}: ${br.disqualified}`);
      try {
        await this.kernel.labPromoteFinding({ findingId, evidenceId, refuteId });
      } catch (err) {
        this._failFromKernel(err, { fallback: 'unverified' });
      }
      this.findings.set(findingId, f);
      return f;
    });
  }

  // a branch's change into the user's folder: only one that holds a verified finding and was never tampered with
  adopt(branchId) {
    this._assertKernelLive();
    this.live();
    if (this.stopped === 'kernelDown') this.refuse('kernelDown', 'kernel unavailable');
    const b = this.branches.get(branchId);
    if (!b) this.refuse('unknownBranch', branchId);
    if (b.tampered || b.disqualified) this.refuse('tampered', branchId);
    if (![...this.findings.values()].some((f) => f.branchId === branchId)) this.refuse('unverified', branchId);
    this.adopted.add(branchId);
  }

  // L6 (+ L5 rate / method / body size enforcement)
  checkTarget(origin, { method = null, bodyBytes = 0, now = null, checkRate = undefined } = {}) {
    this._assertKernelLive();
    this.live();
    const rl = this.contract.rateLimit || RATE_LIMIT_DEFAULTS;
    if (typeof bodyBytes === 'boolean' || !Number.isFinite(bodyBytes) || bodyBytes < 0 || bodyBytes > rl.maxBodyBytes) {
      this.refuse('bodyTooLarge', `${bodyBytes} > ${rl.maxBodyBytes}`);
    }
    const allowedMethods = Array.isArray(this.contract.allowedHttpMethods) ? this.contract.allowedHttpMethods : DEFAULT_HTTP_METHODS;
    let jsErr = null;
    const bad = checkOrigin(origin, { targetKind: this.contract.targetKind });
    if (bad) jsErr = { code: bad.code, detail: String(origin) };
    let u = null;
    try {
      u = new URL(String(origin));
    } catch {
      if (!jsErr) jsErr = { code: 'badOrigin', detail: String(origin) };
    }
    const o = u ? u.origin : '';
    if (!jsErr) {
      if (this.contract.deniedOrigins.includes(o)) jsErr = { code: 'prodPort', detail: o };
      else if (!this.contract.allowedOrigins.includes(o)) jsErr = { code: 'scopeDenied', detail: o };
    }
    const m = method != null ? String(method).trim().toUpperCase() : null;
    if (!jsErr && m != null) {
      if (m === 'CONNECT') {
        if (!u || u.protocol !== 'https:') jsErr = { code: 'scopeDenied', detail: 'CONNECT requires an allowed https origin' };
        else {
          const readOnly = this.contract.destructivePolicy === 'read_only' || !allowedMethods.some((x) => DESTRUCTIVE_HTTP_METHODS.has(x));
          if (readOnly) jsErr = { code: 'methodDenied', detail: 'CONNECT is refused under read_only HTTP policy' };
          else if (this.contract.targetKind === 'authorized_external' && !allowedMethods.includes('CONNECT')) {
            jsErr = { code: 'methodDenied', detail: 'CONNECT requires explicit opt-in in allowedHttpMethods for authorized_external' };
          }
        }
      } else if (!allowedMethods.includes(m)) {
        jsErr = { code: 'methodDenied', detail: m };
      }
    }
    const doRate = checkRate !== undefined ? checkRate === true : m != null;

    if (!this.kernel) {
      if (jsErr) this.refuse(jsErr.code, jsErr.detail);
      if (doRate) {
        const ts = Number.isFinite(now) ? now : this.now();
        const cutoff = ts - 60000;
        while (this.rateTimestamps.length && this.rateTimestamps[0] <= cutoff) this.rateTimestamps.shift();
        if (this.rateTimestamps.length >= rl.requestsPerMin) {
          this.refuse('rateLimit', `${rl.requestsPerMin}/min`);
        }
        this.rateTimestamps.push(ts);
      }
      return;
    }

    return this._enqueue(async () => {
      this.live();
      const ts = Number.isFinite(now) ? now : this.now();
      const rpcMethod = m || allowedMethods[0] || 'GET';
      if (jsErr) {
        // Never forward badOrigin/privateTarget/externalNotYet to the kernel using a WHATWG-normalized u.origin,
        // because normalization (e.g. stripping userinfo@ or decoding octal/hex IP) could match allowedTargets
        // and consume a kernel rate-limit slot.
        if (u && (doRate || m != null) && !SKIP_KERNEL_TARGET_ERRS.has(jsErr.code)) {
          try {
            await this.kernel.labCheckTarget({ origin: u.origin, method: rpcMethod, now: ts });
          } catch (err) {
            if (err && err.code === 'kernelDown') this._failFromKernel(err);
            // Expected kernel refusal (scopeDenied) logged in kernel.jsonl
          }
        }
        this.refuse(jsErr.code, jsErr.detail);
      }
      if (doRate) {
        const cutoff = ts - 60000;
        while (this.rateTimestamps.length && this.rateTimestamps[0] <= cutoff) this.rateTimestamps.shift();
        const jsRateHit = this.rateTimestamps.length >= rl.requestsPerMin;
        try {
          await this.kernel.labCheckTarget({ origin: o, method: rpcMethod, now: ts });
        } catch (err) {
          this._failFromKernel(err, { fallback: jsRateHit ? 'rateLimit' : 'scopeDenied' });
        }
        if (jsRateHit) this.refuse('rateLimit', `${rl.requestsPerMin}/min`);
        this.rateTimestamps.push(ts);
      }
    });
  }

  // L6 GUI window scope check (D7: default OFF unless allowedWindows is non-empty)
  checkWindow(winInfo) {
    this._assertKernelLive();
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
    return {
      gen: this.gen,
      branches: this.branches.size,
      evidence: this.evidence.size,
      refutes: this.refutes.size,
      findings: this.findings.size,
      kernelVersion: this.kernelVersion,
      stopped: this.stopped || null,
      refusals: this.refusals.slice(-20),
    };
  }
}
