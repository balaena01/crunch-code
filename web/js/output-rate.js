// The focused turn already counts estimated text.delta tokens separately from thinking, tools and usage.
// Never take a difference across sessions, turns, stream subscriptions, or a pause in observation.
export const WINDOW_MS = 30000;
export const STEP_MS = 1000;

export class OutputRate {
  constructor() {
    this.reset();
  }

  reset() {
    this.previous = null;
    this.history = [];
  }

  sample({ focusId, busy, turn, catchingUp, disconnected }, now) {
    if (this.id !== focusId) {
      this.reset();
      this.id = focusId;
    }
    const last = this.previous;
    this.previous = null;
    let state = 'waiting', rate = null;
    if (!focusId || disconnected || turn?.link?.cut) {
      state = 'unavailable';
    } else if (!busy) {
      state = 'idle';
      rate = 0;
    } else if (turn && (!turn.turnId || turn.sessionId !== focusId || !Number.isFinite(turn.tokOut))) {
      state = 'unavailable';
    } else if (turn?.live && turn.link?.atLiveEdge && !catchingUp && turn.link.sub && !turn.link.sub.signal.aborted) {
      const { turnId, tokOut, link } = turn;
      this.previous = { turnId, sub: link.sub, count: tokOut, at: now };
      if (last && last.turnId === turnId && last.sub === link.sub && tokOut > 0 && tokOut >= last.count) {
        const elapsed = now - last.at;
        if (elapsed >= STEP_MS / 2 && elapsed <= STEP_MS * 2.5) {
          rate = (tokOut - last.count) * 1000 / elapsed;
          state = rate > 0 ? 'live' : 'quiet';
        }
      }
    }
    const points = this.history;
    if (points.length && now < points[points.length - 1].at) points.length = 0;
    points.push({ at: now, rate });
    while (points.length > 31 || points[0].at < now - WINDOW_MS) points.shift();
    return { state, rate, points };
  }
}
