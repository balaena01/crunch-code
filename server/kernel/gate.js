// The gate: the one way RAID and the Swarm talk to the kernel.
//
//   shadow    the move is sent and RAID goes on without waiting; a refusal is recorded (and shown as
//             KERNEL REJECT) but changes nothing. No kernel → no gate, and RAID runs as before.
//   enforced  the move waits for the kernel's answer; a refusal throws GateRefused and the caller does not
//             act. No kernel, a kernel that dies or stops answering → GateDown, and the caller stops: nothing
//             runs unchecked.
//
// Every move and every answer is kept in order (`log`), so a run can be replayed into a fresh kernel and
// must give the same answers (scripts/kernel-replay.mjs). `withTask` runs a check and the action it allows
// as one step for that task (a write after `covers`, or taking a task back after its lease ran out), so
// the two cannot interleave.
import fs from 'node:fs';
import path from 'node:path';
import {
  Kernel,
  field,
  supportsLabKernel,
  labInitFields,
  labBranchOpenFields,
  labCheckTargetFields,
  labRecordEvidenceFields,
  labRecordRefuteFields,
  labPromoteFindingFields,
} from './index.js';
import { DATA_DIR } from '../settings.js';

// tests only (CRUNCH_TEST_HOOKS=1): DATA_DIR/test-kernel-fault says "open" (no kernel) or "after:N" (the
// kernel dies after N moves), so the server tests can check that enforced mode stops
function testFault() {
  if (process.env.CRUNCH_TEST_HOOKS !== '1') return null;
  try {
    return fs.readFileSync(path.join(DATA_DIR, 'test-kernel-fault'), 'utf8').trim();
  } catch {
    return null;
  }
}

export class GateDown extends Error {
  constructor(why) {
    super(`kernel unavailable: ${why}`);
    this.code = 'kernelDown';
  }
}

export class GateRefused extends Error {
  constructor(error, move) {
    super(`kernel refused ${move}: ${error}`);
    this.code = 'kernelRefused';
    this.error = error;
    this.move = move;
  }
}

export function formatKernelLog(version, log) {
  return [{ kernelVersion: version ?? null }, ...log].map((entry) => JSON.stringify(entry)).join('\n') + '\n';
}

export class Gate {
  constructor(kernel, mode, { onReject = null } = {}) {
    this.k = kernel;
    this.mode = mode;
    this.onReject = onReject; // a refusal, as it happens (the arena shows it)
    this.log = [];
    this.pending = [];
    this.rejects = [];
    this.broken = null;
    this.locks = new Map(); // task → the tail of its chain of steps (withTask)
  }

  // shadow: null when there is no kernel; enforced: throws GateDown
  static async open(mode = 'shadow', opts = {}) {
    const fault = testFault();
    const k = fault === 'open' ? null : await Kernel.open();
    if (!k) {
      if (mode === 'enforced') throw new GateDown('no kernel for this machine (see docs/guide/party.md, kernel)');
      return null;
    }
    if (mode === 'enforced' && !k.info.theorems.includes('covers_live')) {
      k.close();
      throw new GateDown('the kernel lacks lease-aware writes (requires kernel v0.4.0 or later)');
    }
    const g = new Gate(k, mode, opts);
    if (fault && fault.startsWith('after:')) g.killAfter = Number(fault.slice(6));
    return g;
  }

  // Open an enforced Gate for LAB (requires kernel v0.5.0+ with all 6 LAB theorems).
  // When required === false, returns null if no v0.5.0+ kernel is available so local_repo/local_service can fall back.
  static async openForLab({ required = false, onReject = null } = {}) {
    const fault = testFault();
    const k = fault === 'open' ? null : await Kernel.open();
    if (!k) {
      if (required) throw new GateDown('no kernel for this machine (requires kernel v0.5.0 or later)');
      return null;
    }
    if (!supportsLabKernel(k.info)) {
      const ver = k.info?.version || 'unknown';
      k.close();
      if (required) throw new GateDown(`the kernel lacks LAB theorems (got v${ver}; requires kernel v0.5.0 or later)`);
      return null;
    }
    const g = new Gate(k, 'enforced', { onReject });
    if (fault && fault.startsWith('after:')) g.killAfter = Number(fault.slice(6));
    return g;
  }

  get info() {
    return this.k.info;
  }

  supportsLab() {
    return supportsLabKernel(this.k.info);
  }

  // one move; fields as for the wire (kernel/Kernel/Protocol.lean)
  move(fields, note = '') {
    const line = Array.isArray(fields) ? fields.map(field).join('\t') : String(fields);
    if (this.broken) {
      if (this.mode === 'enforced') return Promise.reject(new GateDown(this.broken));
      return Promise.resolve(null);
    }
    const entry = { line, res: null };
    this.log.push(entry);
    if (this.killAfter != null && this.log.length > this.killAfter) this.k.child.kill();
    const p = this.k.send(line).then(
      (res) => {
        entry.res = res;
        this.onRecord?.(entry);
        // a refusal, or a resource handed out that the kernel would not (two writers in one place)
        if (!res.ok || res.granted === false) {
          const r = { move: line.replace(/\t/g, ' '), error: res.error || 'busy', note };
          this.rejects.push(r);
          if (this.onReject) this.onReject(r);
        }
        return res;
      },
      (err) => {
        this.broken = err.message;
        return null;
      },
    );
    if (this.mode === 'shadow') {
      this.pending.push(p);
      return Promise.resolve(null);
    }
    return p.then((res) => {
      if (!res) throw new GateDown(this.broken || 'no answer');
      if (!res.ok) throw new GateRefused(res.error, line.replace(/\t/g, ' '));
      return res;
    });
  }

  // Read-only requests are recorded for replay but do not count as rejected moves.
  async read(fields) {
    if (this.broken) throw new GateDown(this.broken);
    const line = fields.map(field).join('\t');
    const entry = { line, res: null };
    this.log.push(entry);
    let res;
    try {
      res = await this.k.send(line);
    } catch (err) {
      this.broken = err.message;
      throw new GateDown(err.message);
    }
    entry.res = res;
    this.onRecord?.(entry);
    return res;
  }

  async covers(task, epoch, key) {
    if (this.mode === 'shadow') return true;
    const res = await this.read(['covers', task, epoch, key]);
    return res?.ok === true && res.covers === true;
  }

  async held(task, epoch) {
    const res = await this.read(['held', task, epoch]);
    if (!res?.ok || !Array.isArray(res.held)) throw new GateDown('invalid held response');
    return res.held;
  }

  async dump() {
    if (this.broken) throw new GateDown(this.broken);
    try {
      return await this.k.send('dump');
    } catch (err) {
      this.broken = err.message;
      throw new GateDown(err.message);
    }
  }

  labInit(opts, note = 'lab_init') {
    return this.move(labInitFields(opts), note);
  }

  labBranchOpen(opts, note = 'lab_branch_open') {
    return this.move(labBranchOpenFields(opts), note);
  }

  labCheckTarget(opts, note = 'lab_check_target') {
    return this.move(labCheckTargetFields(opts), note);
  }

  labRecordEvidence(opts, note = 'lab_record_evidence') {
    return this.move(labRecordEvidenceFields(opts), note);
  }

  labRecordRefute(opts, note = 'lab_record_refute') {
    return this.move(labRecordRefuteFields(opts), note);
  }

  labPromoteFinding(opts, note = 'lab_promote_finding') {
    return this.move(labPromoteFindingFields(opts), note);
  }

  // run fn as one step for this task: no other withTask for the same task interleaves
  withTask(task, fn) {
    const prev = this.locks.get(task) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    this.locks.set(task, tail);
    return run;
  }

  // every answer in (shadow moves too)
  async settle() {
    await Promise.all(this.pending);
  }

  close() {
    this.k.close();
  }
}
