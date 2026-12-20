// GameMaster's deferred approvals (docs/internal/gm-always-on.md stage C). A tool of GameMaster's that asks the user
// every time (level danger: session_delete, server_restart, folder_add, party_cancel_task, an AUTO or SWARM start, the
// studio's full, session_create / session_set with FULL ACCESS while GameMaster is not in FULL) does not wait for the
// answer: its card is shown with no turn behind it, the tool answers "Deferred (d1a2b3c)" at once, and GameMaster goes
// on. When the user answers, the server runs that tool once with the same arguments (host.js runDeferred) and the
// result comes to GameMaster as a notice (kind 'deferred'). Kept in the data folder (DATA_DIR/gm-deferred.json, beside
// gm.json) so a restart loses none: a waiting card comes back.
//   One record: { id: 'd' + 6 hex, tool, args (the tool's arguments as given), details (what the card shows: target,
//   note, preview, list, wrap), key (the tool and its arguments: the same call again makes no second card), sessionId
//   (GameMaster's session), uiLang, createdAt, expiresAt, state, endedAt?, result? }
//   state: waiting → running → done | failed, or waiting → refused | expired | cancelled. A record is written as
//   running before the tool runs (written at once, not later), so a restart in the middle never runs it twice: one
//   found running at start becomes failed.
// Limits: 10 waiting at once (DEFERRED_MAX); a card waits 24 hours (D1, DEFERRED_MS). Ended records are kept for
// deferred_list for a week, 50 at most.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DEFERRED_MAX = 10;
export const DEFERRED_MS = 24 * 3600000; // D1
export const STATES = ['waiting', 'running', 'done', 'failed', 'refused', 'expired', 'cancelled'];
const ENDED = new Set(['done', 'failed', 'refused', 'expired', 'cancelled']);
const KEEP_ENDED_MS = 7 * 86400000;
const KEEP_ENDED = 50;
const RESULT_MAX = 2000;
const WRITE_MS = 500;

const clip = (v, n) => {
  const s = String(v == null ? '' : v);
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

// the same JSON whatever the order of the keys (the key of a call)
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}
export const callKey = (tool, args) => `${tool}:${stable(args && typeof args === 'object' ? args : {})}`;

const valid = (x) => !!x && typeof x === 'object' && typeof x.id === 'string' && /^d[0-9a-f]{6}$/.test(x.id) && typeof x.tool === 'string' && STATES.includes(x.state) && Number.isFinite(x.createdAt) && Number.isFinite(x.expiresAt);

export class GmDeferred {
  // file: where they are kept; now(): the clock (host.js: a test may move it); onChange(): told after each change
  constructor(file, { now = () => Date.now(), onChange = null } = {}) {
    this.file = file;
    this.now = now;
    this.onChange = onChange;
    this.items = this.load();
    this.timer = null;
    this.writing = false;
    this.again = false;
  }

  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return (Array.isArray(d.items) ? d.items : []).filter(valid);
    } catch {
      return [];
    }
  }

  get(id) {
    return this.items.find((x) => x.id === id) || null;
  }

  waiting() {
    return this.items.filter((x) => x.state === 'waiting').sort((a, b) => a.createdAt - b.createdAt);
  }

  // a waiting record of the same call (the same tool with the same arguments), or null
  same(tool, args) {
    const key = callKey(tool, args);
    return this.items.find((x) => x.state === 'waiting' && x.key === key) || null;
  }

  // { tool, args, details, sessionId, uiLang, ms } → the record; throws a message when DEFERRED_MAX wait already
  add({ tool, args = {}, details = {}, sessionId = null, uiLang = 'ja', ms = DEFERRED_MS } = {}) {
    if (this.waiting().length >= DEFERRED_MAX) throw Object.assign(new Error(`${DEFERRED_MAX} approvals wait for the user already`), { code: 'limit' });
    const now = this.now();
    let id;
    do id = `d${crypto.randomBytes(3).toString('hex')}`;
    while (this.get(id));
    const x = { id, tool, args: args && typeof args === 'object' ? args : {}, details, key: callKey(tool, args), sessionId, uiLang: uiLang === 'en' ? 'en' : 'ja', createdAt: now, expiresAt: now + Math.max(1000, Number(ms) || DEFERRED_MS), state: 'waiting' };
    this.items.push(x);
    this.changed();
    return x;
  }

  // the next state (and the result's words). now: written before this returns (running: before the tool runs)
  set(id, state, { result = null, now = false } = {}) {
    const x = this.get(id);
    if (!x || !STATES.includes(state)) return null;
    x.state = state;
    if (ENDED.has(state)) x.endedAt = this.now();
    if (result != null) x.result = clip(result, RESULT_MAX);
    this.prune();
    if (now) {
      if (this.onChange) this.onChange();
      this.flush();
    } else this.changed();
    return x;
  }

  // ended ones: a week, the newest 50
  prune() {
    const cut = this.now() - KEEP_ENDED_MS;
    const ended = this.items.filter((x) => ENDED.has(x.state)).sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0));
    const drop = new Set(ended.filter((x, i) => i >= KEEP_ENDED || (x.endedAt || 0) < cut));
    if (drop.size) this.items = this.items.filter((x) => !drop.has(x));
  }

  // the records whose time is over (waiting, expiresAt ≤ now)
  overdue(now = this.now()) {
    return this.waiting().filter((x) => x.expiresAt <= now);
  }

  changed() {
    if (this.onChange) this.onChange();
    if (this.timer) return;
    this.timer = setTimeout(() => this.flushLater(), WRITE_MS);
    if (this.timer.unref) this.timer.unref();
  }

  text() {
    return JSON.stringify({ version: 1, items: this.items });
  }

  // written now, synchronously: before a deferred tool runs, when the process exits, and in the tests
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.writing) this.again = true;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, this.text(), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn(`  ! GameMaster's deferred approvals could not be saved: ${clip(err && err.message, 160)}`);
    }
  }

  // the timer's write: asynchronous (a rename that waits on Windows does not stop the server), one at a time
  flushLater() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.writing) {
      this.again = true;
      return;
    }
    this.writing = true;
    const tmp = `${this.file}.${process.pid}.later.tmp`;
    const end = (err) => {
      if (err) console.warn(`  ! GameMaster's deferred approvals could not be saved: ${clip(err.message, 160)}`);
      this.writing = false;
      if (this.again) {
        this.again = false;
        this.flushLater();
      }
    };
    fs.mkdir(path.dirname(this.file), { recursive: true }, () => {
      fs.writeFile(tmp, this.text(), { mode: 0o600 }, (err) => (err ? end(err) : fs.rename(tmp, this.file, end)));
    });
  }
}
