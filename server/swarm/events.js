// A Swarm run's event stream: every event is kept (a page that opens late gets them all) and sent to whoever
// listens. Used by the live Swarm (live.js); the arena reads the same swarm.* events as round 1.
export class SwarmEvents {
  constructor() {
    this.events = [];
    this.listeners = new Set();
    this.t0 = Date.now();
    this.over = false;
    this.summary = null;
  }

  get done() {
    return this.over;
  }

  emit(ev) {
    const e = { ...ev, t: Date.now() - this.t0, seq: this.events.length };
    this.events.push(e);
    for (const fn of this.listeners) fn(e);
  }

  subscribe(fn, from = 0) {
    for (const e of this.events.slice(from)) fn(e);
    if (this.over) return () => {};
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  finished() {
    this.over = true;
    this.listeners.clear();
  }
}
