// Per-page memory only. Keep text and a stream cursor, never whole events, turns or DOM nodes.
const SESSIONS = 16, WARNINGS = 8, LENGTH = 240;

export class MonitorNotices {
  constructor() {
    this.sessions = new Map();
  }

  select(id) {
    this.current = null;
    if (!id) return;
    const entry = this.sessions.get(id) || { id, warnings: [], instructions: '' };
    this.sessions.delete(id);
    this.sessions.set(id, entry);
    if (this.sessions.size > SESSIONS) this.sessions.delete(this.sessions.keys().next().value);
    this.current = entry;
  }

  // Only a live subscription may start tracking a turn. Rejoining it, even from a
  // stored record after the stream ended, can only supply the missing suffix.
  advance(id, turnId, seq, live) {
    const entry = this.current;
    if (!entry || entry.id !== id || !turnId || !Number.isSafeInteger(seq)) return false;
    if (entry.turnId !== turnId) {
      if (!live) return false;
      entry.turnId = turnId;
      entry.through = -1;
    }
    if (seq <= entry.through) return false;
    entry.through = seq;
    return true;
  }

  warn(text) {
    const entry = this.current;
    if (!entry || !text) return false;
    const value = String(text).slice(0, LENGTH);
    // advance() rejects replays. A retry may repeat the text of a dismissed warning.
    if (entry.warnings.includes(value)) return false;
    entry.warnings.push(value);
    if (entry.warnings.length > WARNINGS) entry.warnings.shift();
    return true;
  }
}
