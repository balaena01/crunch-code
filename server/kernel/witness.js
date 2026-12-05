// RAID through the gate (gate.js). RAID keeps its own scheduling; every move it makes (a worker takes a
// task, starts, writes in its worktree, finishes, the merge) goes to the kernel as well.
//
//   shadow (default)  moves are sent without waiting; RAID never waits or stops for the kernel, a refusal
//                     shows as KERNEL REJECT, and no kernel means no witness.
//   enforced          RAID waits for each answer and does not act on a refusal: a worker is not started,
//                     a stale result is not accepted, a write the task does not hold is refused, a task
//                     the kernel does not have as done is not merged. A missing or dead kernel stops the
//                     RAID (GateDown); nothing runs unchecked. Leases are real: a worker that stays silent
//                     past its lease is taken back (`expire`) and its process stopped.
//
// At the end the kernel's view of every task is compared with RAID's, and the moves are kept so the run
// can be replayed into a fresh kernel (scripts/kernel-replay.mjs).
import { Gate, GateDown, GateRefused } from './gate.js';
import { normPath } from './index.js';

const SYSTEM = 'raid'; // who makes the moves no worker makes
const MERGER = 'raid-merge';
const CAP = 100; // claims per task (RAID retries on its own; this only has to be high enough)
const FOREVER = 1e12; // shadow: RAID has its own timeouts, the kernel's leases never run out

// what each RAID status may be in the kernel at the end
const EXPECT = {
  completed: ['done'],
  failed: ['failed', 'cancelled', 'todo'], // cancelled: it never got a worker; todo: its lease ran out last
  blocked: ['cancelled'],
  cancelled: ['cancelled'],
  pending: ['todo', 'cancelled'],
  ready: ['todo', 'cancelled'],
  dispatched: ['claimed', 'running'],
};

export class Witness {
  constructor(gate, { leaseMs = 10 * 60 * 1000, onExpire = null, onFatal = null } = {}) {
    this.gate = gate;
    this.enforced = gate.mode === 'enforced';
    this.leaseMs = leaseMs;
    this.onExpire = onExpire;
    this.onFatal = onFatal;
    this.t0 = Date.now();
    this.ids = new Map(); // RAID task id → kernel id
    this.tids = new Map(); // kernel id → RAID task id
    this.status = new Map(); // kernel id → its status in the kernel
    this.owner = new Map(); // kernel id → the dispatch holding it
    this.epoch = new Map();
    this.deadline = new Map(); // kernel id → when its lease runs out (enforced)
    this.renewed = new Map();
    this.locks = new Map(); // dispatch id → { k, key }
    this.next = 0; // the id the kernel gives the next post
    this.merger = null;
    if (this.enforced) {
      this.timer = setInterval(() => this.tick(), 1000);
      this.timer.unref();
    }
  }

  static async open({ mode = 'shadow', onReject = null, ...opts } = {}) {
    const gate = await Gate.open(mode, { onReject }); // enforced: throws GateDown when there is no kernel
    return gate ? new Witness(gate, opts) : null;
  }

  now() {
    return Date.now() - this.t0;
  }

  lease() {
    return this.enforced ? this.leaseMs : FOREVER;
  }

  // a move in the background (shadow, or bookkeeping that must not hold RAID up); a dead kernel in
  // enforced mode still stops the RAID
  bg(p) {
    p.catch((err) => {
      if (err && err.code === 'kernelDown' && this.onFatal) this.onFatal(err);
    });
  }

  // the plan: tasks go to the kernel in an order where every dependency comes first
  async post(tasks) {
    const order = tasks.slice().sort((a, b) => a.level - b.level || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    for (const t of order) {
      const k = this.next++;
      this.ids.set(t.id, k);
      this.tids.set(k, t.id);
      this.status.set(k, 'todo');
      this.epoch.set(k, 0);
    }
    for (const t of order) {
      const deps = t.dependsOn.filter((d) => this.ids.has(d) && this.ids.get(d) < this.ids.get(t.id)).map((d) => `hard:${this.ids.get(d)}`);
      await this.gate.move(['post', SYSTEM, CAP, ...deps], t.id);
    }
  }

  // a worker (dispatch) takes the task and starts; a writing one also takes its folder.
  // → { ok } or { ok: false, error } (enforced: then the worker must not start)
  async dispatched(taskId, did, writesIn) {
    const k = this.ids.get(taskId);
    if (k == null) return { ok: true };
    try {
      await this.gate.withTask(k, async () => {
        const st = this.status.get(k);
        if (st === 'failed') {
          await this.gate.move(['retry', SYSTEM, k], taskId);
          this.status.set(k, 'todo');
        } else if (st === 'claimed' || st === 'running') {
          await this.gate.move(['release', this.owner.get(k), k, this.epoch.get(k)], taskId);
          this.status.set(k, 'todo');
        }
        const e = this.epoch.get(k) + 1;
        const now = this.now();
        if (this.enforced) await this.gate.move(['tick', now]);
        await this.gate.move(['claim', did, k, this.lease()], taskId);
        this.epoch.set(k, e);
        this.owner.set(k, did);
        this.status.set(k, 'claimed');
        this.deadline.set(k, now + this.lease());
        this.renewed.delete(k);
        await this.gate.move(['start', did, k, e], taskId);
        this.status.set(k, 'running');
        if (writesIn) {
          const key = `fs:${normPath(writesIn)}`;
          const r = await this.gate.move(['acquire', did, k, e, `x:${key}`], taskId);
          if (this.enforced && r && r.granted === false) throw new GateRefused('busy', `acquire ${key}`);
          this.locks.set(did, { k, key });
        }
      });
      return { ok: true };
    } catch (err) {
      if (err instanceof GateRefused) return { ok: false, error: err.error };
      throw err;
    }
  }

  // the worker is still talking: keep its lease alive (enforced)
  heartbeat(taskId, did) {
    if (!this.enforced) return;
    const k = this.ids.get(taskId);
    if (k == null || this.owner.get(k) !== did || this.status.get(k) !== 'running') return;
    const last = this.renewed.get(k) || 0;
    if (Date.now() - last < Math.min(30000, this.leaseMs / 4)) return;
    this.renewed.set(k, Date.now());
    this.bg(this.gate.withTask(k, async () => {
      if (this.owner.get(k) !== did || this.status.get(k) !== 'running') return;
      const now = this.now();
      await this.gate.move(['tick', now]);
      try {
        await this.gate.move(['renew', did, k, this.epoch.get(k), this.leaseMs], taskId);
      } catch (err) {
        if (!(err instanceof GateRefused)) throw err;
        if (!(await this.expireWorker(k, did))) throw new GateDown('the kernel refused both renewal and expiry');
        return;
      }
      this.deadline.set(k, now + this.leaseMs);
    }));
  }

  // Called with the task step held, after advancing the clock.
  async expireWorker(k, did) {
    const taskId = this.tids.get(k);
    try {
      await this.gate.move(['expire', SYSTEM, k], taskId);
    } catch (err) {
      if (err instanceof GateRefused && err.error === 'notExpired') return false;
      if (err instanceof GateRefused) throw new GateDown(`could not expire a running worker: ${err.error}`);
      throw err;
    }
    this.status.set(k, 'todo');
    this.owner.delete(k);
    this.deadline.delete(k);
    this.renewed.delete(k);
    this.locks.delete(did);
    if (this.onExpire) this.onExpire(taskId, did);
    return true;
  }

  // the clock (enforced): a lease that ran out takes the task back, and the worker is stopped. Expiring and
  // a write's check-then-write are steps of the same task (withTask), so they cannot interleave.
  tick() {
    const now = this.now();
    this.bg(this.gate.move(['tick', now]));
    for (const [k, when] of this.deadline) {
      if (when >= now || this.status.get(k) !== 'running') continue;
      const did = this.owner.get(k);
      this.bg(
        this.gate.withTask(k, async () => {
          const now = this.now();
          if (this.owner.get(k) !== did || !(this.deadline.get(k) < now)) return;
          await this.gate.move(['tick', now]);
          await this.expireWorker(k, did);
        }),
      );
    }
  }

  // a guard for the worker's own writes (enforced): the write runs only if, right now, this worker still
  // holds the task at its epoch and the task holds the path; the check and the write are one step
  guardFor(taskId, did) {
    if (!this.enforced) return null;
    const k = this.ids.get(taskId);
    if (k == null) return null;
    return (abs, run) =>
      this.gate.withTask(k, async () => {
        if (this.owner.get(k) !== did) return { refused: 'this worker no longer holds the task (its lease ran out)' };
        await this.gate.move(['tick', this.now()]);
        const ok = await this.gate.covers(k, this.epoch.get(k), `fs:${normPath(abs)}`);
        if (!ok) return { refused: `the task does not hold ${abs}` };
        return { result: await run() };
      });
  }

  // the worker is done: its folder is free; a clear result finishes the task. → { ok } or { ok: false, error }
  // (enforced: a refused result, e.g. after the lease ran out, does not count)
  async dispatchEnd(taskId, did, outcome) {
    const k = this.ids.get(taskId);
    if (k == null) return { ok: true };
    try {
      return await this.gate.withTask(k, async () => {
        const lock = this.locks.get(did);
        if (lock) {
          this.locks.delete(did);
          if (this.owner.get(lock.k) === did) await this.gate.move(['unlock', did, lock.k, this.epoch.get(lock.k), lock.key], taskId);
        }
        if (this.owner.get(k) !== did) return outcome === 'completed' ? { ok: false, error: 'stale' } : { ok: true };
        if (outcome === 'completed' || outcome === 'failed' || outcome === 'timeout') {
          const ok = outcome === 'completed';
          await this.gate.move(['finish', did, k, this.epoch.get(k), ok ? 'ok' : 'fail'], taskId);
          this.status.set(k, ok ? 'done' : 'failed');
          this.owner.delete(k);
          this.deadline.delete(k);
        }
        return { ok: true };
      });
    } catch (err) {
      if (err instanceof GateRefused) return { ok: false, error: err.error };
      throw err;
    }
  }

  // RAID's own status changes that no worker made (bookkeeping, in the background)
  taskStatus(taskId, status) {
    const k = this.ids.get(taskId);
    if (k == null) return;
    const end = status === 'blocked' || status === 'cancelled' || status === 'failed';
    if (!end) return;
    this.bg(
      this.gate.withTask(k, async () => {
        const st = this.status.get(k);
        if (st === 'cancelled' || st === 'done' || (status === 'failed' && st === 'failed')) return;
        if (status === 'failed' && st === 'running') {
          await this.gate.move(['finish', this.owner.get(k), k, this.epoch.get(k), 'fail'], taskId);
          this.status.set(k, 'failed');
        } else {
          await this.gate.move(['cancel', st === 'claimed' || st === 'running' ? this.owner.get(k) : SYSTEM, k], taskId);
          this.status.set(k, 'cancelled');
        }
        this.owner.delete(k);
        this.deadline.delete(k);
      }).catch((err) => {
        if (err && err.code === 'kernelDown') throw err; // bg() reports it
      }),
    );
  }

  // ── the merge: one merger at a time, holding merge:<repo> ──
  async mergeBegin(repoKey) {
    const m = this.next++;
    await this.gate.move(['post', MERGER, 1], 'merge');
    await this.gate.move(['claim', MERGER, m, this.lease()], 'merge');
    await this.gate.move(['start', MERGER, m, 1], 'merge');
    const r = await this.gate.move(['acquire', MERGER, m, 1, `x:${repoKey}`], 'merge');
    if (this.enforced && r && r.granted === false) throw new GateRefused('busy', `acquire ${repoKey}`);
    this.merger = { m, key: repoKey };
  }

  // the kernel has this task as done (its accepted result is the one RAID would merge)
  isDone(taskId) {
    const k = this.ids.get(taskId);
    return k != null && this.status.get(k) === 'done';
  }

  // the merge landed in the folder: record it (never refused while the merger holds the merge: merge_ok)
  async merged(taskIds) {
    if (!this.merger) return;
    for (const id of taskIds) {
      const k = this.ids.get(id);
      if (k != null) await this.gate.move(['merge', MERGER, this.merger.m, 1, this.merger.key, k], 'merge');
    }
  }

  async mergeEnd() {
    if (!this.merger) return;
    const { m } = this.merger;
    this.merger = null;
    await this.gate.move(['finish', MERGER, m, 1, 'ok'], 'merge');
  }

  // wait for every answer, compare the kernel's view with RAID's, and close the kernel
  async finish(tasks) {
    if (this.timer) clearInterval(this.timer);
    const gate = this.gate;
    const out = { mode: gate.mode, checked: 0, rejected: 0, rejects: [], mismatches: [], theorems: gate.info.theorems, version: gate.info.version, log: [] };
    try {
      await gate.settle();
      for (const p of gate.locks.values()) await p;
      if (!gate.broken) {
        const dump = await gate.dump();
        const byK = new Map((dump.tasks || []).map((t) => [t.id, t]));
        for (const t of tasks) {
          const kt = byK.get(this.ids.get(t.id));
          const want = EXPECT[t.status] || [];
          if (!kt || !want.includes(kt.status)) out.mismatches.push({ task: t.id, raid: t.status, kernel: kt ? kt.status : 'missing' });
        }
        if ((dump.locks || []).length) out.mismatches.push({ task: '-', raid: 'nothing held', kernel: `${dump.locks.length} still held` });
      }
    } catch (err) {
      gate.broken = gate.broken || err.message;
    } finally {
      gate.close();
    }
    out.checked = gate.log.filter((e) => e.res).length;
    out.rejected = gate.rejects.length;
    out.rejects = gate.rejects.slice(0, 20);
    out.byError = {};
    for (const r of gate.rejects) out.byError[r.error] = (out.byError[r.error] || 0) + 1;
    out.log = gate.log;
    if (gate.broken) out.broken = gate.broken;
    return out;
  }
}
