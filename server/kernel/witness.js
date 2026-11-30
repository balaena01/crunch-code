// The kernel as a witness to a RAID: RAID keeps doing its own scheduling, and every move it makes (a worker
// takes a task, starts, finishes, writes in a folder) is also sent to the kernel. The kernel accepts it
// or says which rule it breaks. At the end the kernel's view of every task is compared with RAID's.
//
// It never slows RAID down or stops it: moves are queued without waiting, and a kernel that dies or is
// missing just means no witness (RAID runs as before). The result goes in the run record as `kernel`.
//
// RAID is only watched here, not gated: it can still act without the kernel's yes. The Swarm will go
// through the kernel for every move instead (docs/architecture.md, "kernel").
import { Kernel, field, normPath } from './index.js';

const SYSTEM = 'raid'; // who makes the moves no worker makes (blocking, cancelling a task nobody holds)
const CAP = 100; // claims per task (RAID retries on its own; this only has to be high enough)
const LEASE = 1e12; // RAID has its own timeouts, so the kernel's leases never run out here

// what each RAID status may be in the kernel at the end
const EXPECT = {
  completed: ['done'],
  failed: ['failed', 'cancelled'], // cancelled: it never got a worker (every candidate benched)
  blocked: ['cancelled'],
  cancelled: ['cancelled'],
  pending: ['todo', 'cancelled'],
  ready: ['todo', 'cancelled'],
  dispatched: ['claimed', 'running'],
};

export class Witness {
  constructor(kernel) {
    this.k = kernel;
    this.ids = new Map(); // RAID task id → kernel id
    this.status = new Map(); // kernel id → what the kernel should now say (if it accepted everything)
    this.owner = new Map(); // kernel id → the dispatch holding it
    this.epoch = new Map(); // kernel id → its epoch (one up per claim)
    this.locks = new Map(); // dispatch id → { k, key }
    this.checked = 0;
    this.rejects = [];
    this.pending = [];
    this.broken = null;
  }

  static async open() {
    const k = await Kernel.open();
    return k ? new Witness(k) : null;
  }

  move(fields, note) {
    if (this.broken) return;
    const p = this.k.send(fields).then(
      (r) => {
        this.checked++;
        if (!r.ok) this.rejects.push({ move: fields.map(field).join(' '), error: r.error, note: note || '' });
        // a resource RAID handed out that the kernel would not: two writers in one place
        else if (r.granted === false) this.rejects.push({ move: fields.map(field).join(' '), error: 'busy', note: note || '' });
        return r;
      },
      (err) => {
        this.broken = err.message;
      },
    );
    this.pending.push(p);
  }

  // the plan: tasks go to the kernel in an order where every dependency comes first
  post(tasks) {
    const order = tasks.slice().sort((a, b) => a.level - b.level || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    order.forEach((t, i) => {
      this.ids.set(t.id, i);
      this.status.set(i, 'todo');
      this.epoch.set(i, 0);
    });
    for (const t of order) {
      const deps = t.dependsOn.filter((d) => this.ids.has(d) && this.ids.get(d) < this.ids.get(t.id)).map((d) => `hard:${this.ids.get(d)}`);
      this.move(['post', SYSTEM, CAP, ...deps], t.id);
    }
  }

  // a worker (dispatch) takes the task and starts; a writing one also takes its folder
  dispatched(taskId, did, writesIn) {
    const k = this.ids.get(taskId);
    if (k == null) return;
    const st = this.status.get(k);
    if (st === 'failed') this.move(['retry', SYSTEM, k], taskId);
    else if (st === 'claimed' || st === 'running') this.move(['release', this.owner.get(k), k, this.epoch.get(k)], taskId);
    const e = this.epoch.get(k) + 1;
    this.epoch.set(k, e);
    this.move(['claim', did, k, LEASE], taskId);
    this.move(['start', did, k, e], taskId);
    this.status.set(k, 'running');
    this.owner.set(k, did);
    if (writesIn) {
      const key = `fs:${normPath(writesIn)}`;
      this.locks.set(did, { k, key });
      this.move(['acquire', did, k, e, `x:${key}`], taskId);
    }
  }

  // the worker is done: its folder is free; a clear result finishes the task (a stopped one waits for
  // RAID to say cancelled)
  dispatchEnd(taskId, did, outcome) {
    const k = this.ids.get(taskId);
    const lock = this.locks.get(did);
    if (lock) {
      this.locks.delete(did);
      if (this.owner.get(lock.k) === did) this.move(['unlock', did, lock.k, this.epoch.get(lock.k), lock.key], taskId);
    }
    if (k == null || this.owner.get(k) !== did) return;
    if (outcome === 'completed' || outcome === 'failed' || outcome === 'timeout') {
      const ok = outcome === 'completed';
      this.move(['finish', did, k, this.epoch.get(k), ok ? 'ok' : 'fail'], taskId);
      this.status.set(k, ok ? 'done' : 'failed');
      this.owner.delete(k);
    }
  }

  // RAID's own status changes that no worker made
  taskStatus(taskId, status) {
    const k = this.ids.get(taskId);
    if (k == null) return;
    const st = this.status.get(k);
    const end = status === 'blocked' || status === 'cancelled' || (status === 'failed' && st !== 'failed');
    if (!end || st === 'cancelled' || st === 'done') return;
    if (status === 'failed' && st === 'running') {
      this.move(['finish', this.owner.get(k), k, this.epoch.get(k), 'fail'], taskId);
      this.status.set(k, 'failed');
    } else {
      this.move(['cancel', st === 'claimed' || st === 'running' ? this.owner.get(k) : SYSTEM, k], taskId);
      this.status.set(k, 'cancelled');
    }
    this.owner.delete(k);
  }

  // wait for every answer, compare the kernel's view with RAID's, and close the kernel
  async finish(tasks) {
    const out = { checked: 0, rejected: 0, rejects: [], mismatches: [], theorems: this.k.info.theorems, version: this.k.info.version };
    try {
      await Promise.all(this.pending);
      if (!this.broken) {
        const dump = await this.k.send('dump');
        const byK = new Map((dump.tasks || []).map((t) => [t.id, t]));
        for (const t of tasks) {
          const kt = byK.get(this.ids.get(t.id));
          const want = EXPECT[t.status] || [];
          if (!kt || !want.includes(kt.status)) out.mismatches.push({ task: t.id, raid: t.status, kernel: kt ? kt.status : 'missing' });
        }
        if ((dump.locks || []).length) out.mismatches.push({ task: '-', raid: 'no folder held', kernel: `${dump.locks.length} still held` });
      }
    } catch (err) {
      this.broken = this.broken || err.message;
    } finally {
      this.k.close();
    }
    out.checked = this.checked;
    out.rejected = this.rejects.length;
    out.rejects = this.rejects.slice(0, 20);
    if (this.broken) out.broken = this.broken;
    return out;
  }
}
