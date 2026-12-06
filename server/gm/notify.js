// How GameMaster tells the user (docs/internal/gm-always-on.md stage D, "start quietly").
//   noticeClass(ev, …)   the server decides, by a table, whether a notice wakes GameMaster now ('now') or is kept to be
//                        told together later ('digest': with the next notice that wakes it, in front of the user's next
//                        prompt, with the morning summary). The table depends on the user's level (D6):
//                          notice                                          quiet    normal (default)   all
//                          a BOSS, choice card or PARTY SELECT waits       now      now                now
//                          a timer, a deferred approval's answer           now      now                now
//                          a failed turn, a PARTY problem, CI not success  digest   now                now
//                          a turn that succeeded, CI success               digest   digest *           now
//                          a skill candidate                               digest   digest             digest
//                        * the end of the last work GameMaster has running (no other session it made or watches still
//                          runs, and this one has nothing queued) is told now
//   inQuiet(quiet, now)  the user's quiet time (D8: none at first): from–to, this PC's time, across midnight too
//   quietAnswer(text)    a woken turn that has nothing to tell answers "[quiet]" alone (folded to one line in its LOG)
//   GmOutbox             what GameMaster told (the first line of a woken turn's answer), what it sent to the phone
//                        (notify_user), the turns it ended with [quiet]: DATA_DIR/gm-outbox.json, the newest 200
// The phone: a session's BOSS still goes from that session (in "quiet": only after 10 minutes with no answer); the end
// of a session GameMaster watches does not (GameMaster tells it); GameMaster's woken turns send no "done". Its own
// choice goes through notify_user (no count limit, D7), never in the quiet time.
import fs from 'node:fs';
import path from 'node:path';

export const LEVELS = ['quiet', 'normal', 'all'];
export const DIGEST_MAX = 20; // kept notices: at this many, GameMaster is woken once to tell them (normal and all)
export const LATE_PUSH_MS = 10 * 60000; // "quiet": a BOSS of a session it watches goes to the phone after this long
// the quiet times its menu offers (any HH:MM–HH:MM is taken by PATCH /api/gm)
export const QUIET_PRESETS = [null, { from: '23:00', to: '07:00' }, { from: '00:00', to: '08:00' }, { from: '22:00', to: '06:00' }];
const OUTBOX_MAX = 200;
const TEXT_MAX = 200;
const WRITE_MS = 500;

const hm = (s) => {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(s || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const two = (n) => String(n).padStart(2, '0');
const clip = (v, n) => {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

// a notice that tells of something that did not go well (told now from "normal")
function failure(ev) {
  if (ev.kind === 'end') return ev.outcome !== 'ok';
  if (ev.kind === 'ci') return ev.result !== 'success';
  return ev.kind === 'party' || ev.kind === 'held';
}

// ev: an inbox event (server/gm/inbox.js kinds); level: quiet | normal | all; lastOfWork: no other work of GameMaster's
// runs (only asked for a success's end in "normal"). → 'now' | 'digest'
export function noticeClass(ev, { level = 'normal', lastOfWork = false } = {}) {
  const k = ev && ev.kind;
  if (k === 'skill') return 'digest';
  if (k === 'boss' || k === 'timer' || k === 'deferred') return 'now';
  const lv = LEVELS.includes(level) ? level : 'normal';
  if (lv === 'all') return 'now';
  if (failure(ev || {})) return lv === 'quiet' ? 'digest' : 'now';
  if (lv === 'quiet') return 'digest';
  return k === 'end' && lastOfWork ? 'now' : 'digest';
}

// { from, to } (HH:MM) → the same, cleaned; null / false / off → null (none); anything else → undefined (refused)
export function cleanQuiet(v) {
  if (v == null || v === false || v === 'off') return null;
  if (typeof v !== 'object') return undefined;
  const a = hm(v.from);
  const b = hm(v.to);
  if (a == null || b == null || a === b) return undefined;
  return { from: `${two(Math.floor(a / 60))}:${two(a % 60)}`, to: `${two(Math.floor(b / 60))}:${two(b % 60)}` };
}

// is `now` (ms) in the quiet time? From is in it, to is not; 23:00–07:00 runs across midnight
export function inQuiet(quiet, now = Date.now()) {
  const q = cleanQuiet(quiet);
  if (!q) return false;
  const d = new Date(now);
  const m = d.getHours() * 60 + d.getMinutes();
  const a = hm(q.from);
  const b = hm(q.to);
  return a < b ? m >= a && m < b : m >= a || m < b;
}

export const quietAnswer = (text) => /^\s*\[quiet\]\s*$/i.test(String(text || ''));

export class GmOutbox {
  // file: where it is kept; now(): the clock
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.items = this.load();
    this.timer = null;
    this.writing = false;
    this.again = false;
  }

  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return (Array.isArray(d.items) ? d.items : []).filter((x) => x && typeof x === 'object' && ['chat', 'quiet', 'phone'].includes(x.kind) && Number.isFinite(x.at));
    } catch {
      return [];
    }
  }

  // kind: chat (a woken turn told the user something: its first line) | quiet (it ended with [quiet]) | phone
  // (notify_user: its text, why, how many devices got it)
  add({ kind, text = '', why = '', sent = null, turn = null } = {}) {
    if (!['chat', 'quiet', 'phone'].includes(kind)) return null;
    const x = { at: this.now(), kind, ...(text ? { text: clip(text, TEXT_MAX) } : {}), ...(why ? { why: clip(why, TEXT_MAX) } : {}), ...(sent != null ? { sent } : {}), ...(turn ? { turn: String(turn) } : {}) };
    this.items.push(x);
    if (this.items.length > OUTBOX_MAX) this.items = this.items.slice(-OUTBOX_MAX);
    this.changed();
    return x;
  }

  changed() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flushLater(), WRITE_MS);
    if (this.timer.unref) this.timer.unref();
  }

  text() {
    return JSON.stringify({ version: 1, items: this.items });
  }

  // written now: when the process exits, and in the tests
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.writing) this.again = true;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, this.text());
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn(`  ! GameMaster's outbox could not be saved: ${clip(err && err.message, 160)}`);
    }
  }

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
      if (err) console.warn(`  ! GameMaster's outbox could not be saved: ${clip(err.message, 160)}`);
      this.writing = false;
      if (this.again) {
        this.again = false;
        this.flushLater();
      }
    };
    fs.mkdir(path.dirname(this.file), { recursive: true }, () => {
      fs.writeFile(tmp, this.text(), (err) => (err ? end(err) : fs.rename(tmp, this.file, end)));
    });
  }
}
