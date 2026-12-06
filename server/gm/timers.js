// GameMaster's timers (docs/internal/gm-always-on.md stage B): moments it should wake, kept in the data folder
// (DATA_DIR/gm-timers.json, beside gm.json) so a restart loses none. host.js looks every 30 s (tick) and puts each
// timer that came into its inbox (addNotice kind 'timer'), which wakes it as any notice does (the holds hold it).
//   followup  once: in N minutes (1 at least) or at a time ("2026-12-07 09:00", "18:00": today, or tomorrow when that
//             time has passed). Gone once it came
//   schedule  again and again (only when the user asks for it, its rules say): every 'daily HH:MM', 'weekdays HH:MM',
//             'weekly <mon..sun> HH:MM', 'hourly', or 'every <N>m|<N>h' (1 hour at least, D4). After it comes, its next
//             time is worked out
//   One timer: { id: 'tm' + 6 hex, kind, at (its next time, ms), every?, text, sessionId?, todoId?, by: 'gm' | 'user',
//   builtin? ('morning': the morning summary, a setting of host.js), createdAt, lastAt? }. Times are this PC's.
// Limits: 20 timers (D3; the morning summary is not counted). A moment that passed while the server was stopped: a
// follow-up comes once, late (its notice says how late); a schedule's moment within 2 hours comes once, an older one
// is skipped to its next time (a night off does not bring ten morning summaries).
// The ids start with "tm" so they are never taken for a TODO item's (t + 6 hex).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const TIMER_MAX = 20; // D3
export const SCHEDULE_MIN_MS = 3600000; // D4: a schedule comes once an hour at most
const FOLLOWUP_MIN_MS = 60000; // a follow-up: in 1 minute at least
const FOLLOWUP_MAX_MS = 400 * 86400000; // and within about a year
const LATE_KEEP_MS = 2 * 3600000; // a schedule's moment missed by up to 2 hours still comes (once)
const TEXT_MAX = 300;
const WRITE_MS = 500;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const clip = (v, n) => {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const hm = (s) => {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(s || '').trim());
  return m ? { h: Number(m[1]), m: Number(m[2]) } : null;
};

// every → { type, h, m, dow, ms } or a refusal (a string)
export function parseEvery(every) {
  const e = String(every || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (e === 'hourly') return { type: 'hourly' };
  let m = /^(daily|weekdays) (\S+)$/.exec(e);
  if (m) {
    const t = hm(m[2]);
    return t ? { type: m[1], ...t } : 'every: the time is HH:MM (24 hours), e.g. "daily 08:00".';
  }
  m = /^weekly (\w{3})\w* (\S+)$/.exec(e);
  if (m) {
    const dow = DAYS.indexOf(m[1]);
    const t = hm(m[2]);
    if (dow < 0) return 'every: the day is mon, tue, wed, thu, fri, sat or sun, e.g. "weekly mon 09:00".';
    return t ? { type: 'weekly', dow, ...t } : 'every: the time is HH:MM (24 hours), e.g. "weekly mon 09:00".';
  }
  m = /^every (\d+) ?(m|min|minutes?|h|hours?)$/.exec(e);
  if (m) {
    const ms = Number(m[1]) * (m[2].startsWith('h') ? 3600000 : 60000);
    if (ms < SCHEDULE_MIN_MS) return 'A schedule comes once an hour at most (the user\'s setting). For a moment sooner, use a follow-up (in: minutes).';
    return { type: 'every', ms };
  }
  return 'every is "daily HH:MM", "weekdays HH:MM", "weekly <mon..sun> HH:MM", "hourly" or "every <N>h".';
}

// the next moment of a schedule after `after` (ms)
export function nextOf(rule, after) {
  if (rule.type === 'hourly') {
    const d = new Date(after);
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + 1);
    return d.getTime();
  }
  if (rule.type === 'every') return after + rule.ms;
  const d = new Date(after);
  d.setHours(rule.h, rule.m, 0, 0);
  if (d.getTime() <= after) d.setDate(d.getDate() + 1);
  for (let i = 0; i < 8; i++) {
    const day = d.getDay();
    if (rule.type === 'daily' || (rule.type === 'weekdays' && day >= 1 && day <= 5) || (rule.type === 'weekly' && day === rule.dow)) return d.getTime();
    d.setDate(d.getDate() + 1);
  }
  return d.getTime();
}

// a follow-up's moment: { in: minutes } or { at: 'YYYY-MM-DD HH:MM' | 'HH:MM' } → ms, or a refusal (a string)
export function followupAt({ in: inMin, at }, now) {
  if (inMin != null && String(inMin).trim() !== '') {
    const n = Number(inMin);
    if (!Number.isFinite(n) || n * 60000 < FOLLOWUP_MIN_MS) return 'in is minutes, 1 at least.';
    if (n * 60000 > FOLLOWUP_MAX_MS) return 'in is too far: give at (a date and time) instead.';
    return now + Math.round(n * 60000);
  }
  // (a moment in ms: the page's ⏰)
  if (typeof at === 'number' || /^\d{12,}$/.test(String(at || '').trim())) {
    const ms = Number(at);
    if (!Number.isFinite(ms) || ms - now < FOLLOWUP_MIN_MS) return 'at is past, or less than a minute away.';
    if (ms - now > FOLLOWUP_MAX_MS) return 'at is too far.';
    return ms;
  }
  const s = String(at || '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(s);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
    if (Number.isNaN(d.getTime()) || d.getMonth() !== Number(m[2]) - 1) return 'at: not a date ("YYYY-MM-DD HH:MM").';
    if (d.getTime() - now < FOLLOWUP_MIN_MS) return 'at is past, or less than a minute away.';
    if (d.getTime() - now > FOLLOWUP_MAX_MS) return 'at is too far.';
    return d.getTime();
  }
  const t = hm(s);
  if (t) {
    const d = new Date(now);
    d.setHours(t.h, t.m, 0, 0);
    if (d.getTime() - now < FOLLOWUP_MIN_MS) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return 'Give in (minutes) or at ("HH:MM" or "YYYY-MM-DD HH:MM"), or every for a schedule.';
}

const valid = (x) => !!x && typeof x === 'object' && typeof x.id === 'string' && ['followup', 'schedule'].includes(x.kind) && Number.isFinite(x.at) && typeof x.text === 'string';

export class GmTimers {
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

  list() {
    return [...this.items].sort((a, b) => a.at - b.at).map((x) => ({ ...x }));
  }

  get(id) {
    return this.items.find((x) => x.id === id) || null;
  }

  // { in?, at?, every?, text, sessionId?, todoId?, by?, builtin? } → the timer; throws a message for a bad one
  add({ in: inMin, at, every, text, sessionId = null, todoId = null, by = 'gm', builtin = null } = {}) {
    const words = clip(text, TEXT_MAX);
    if (!words) throw new Error('text is empty: say what to do when it comes.');
    if (!builtin && this.items.filter((x) => !x.builtin).length >= TIMER_MAX) throw new Error(`${TIMER_MAX} timers already (the user's limit): remove one with timer_remove first.`);
    const now = this.now();
    let item;
    if (every != null && String(every).trim()) {
      const rule = parseEvery(every);
      if (typeof rule === 'string') throw new Error(rule);
      item = { kind: 'schedule', every: String(every).trim().toLowerCase().replace(/\s+/g, ' '), at: nextOf(rule, now) };
    } else {
      const when = followupAt({ in: inMin, at }, now);
      if (typeof when === 'string') throw new Error(when);
      item = { kind: 'followup', at: when };
    }
    const t = { id: `tm${crypto.randomBytes(3).toString('hex')}`, ...item, text: words, ...(sessionId ? { sessionId } : {}), ...(todoId ? { todoId } : {}), by: by === 'user' ? 'user' : 'gm', ...(builtin ? { builtin } : {}), createdAt: now };
    this.items.push(t);
    this.changed();
    return { ...t };
  }

  remove(id) {
    const n = this.items.length;
    this.items = this.items.filter((x) => x.id !== id);
    if (this.items.length === n) return false;
    this.changed();
    return true;
  }

  // the timers whose moment came (now: ms) → [{ timer, due, late }]: a follow-up leaves; a schedule gets its next
  // moment. A schedule's moment missed by more than 2 hours does not come (it is skipped to the next one)
  due(now = this.now()) {
    const out = [];
    let diff = false;
    for (const x of [...this.items]) {
      if (x.at > now) continue;
      diff = true;
      const late = now - x.at;
      if (x.kind === 'followup') {
        this.items = this.items.filter((y) => y !== x);
        out.push({ timer: { ...x }, due: x.at, late });
        continue;
      }
      const rule = parseEvery(x.every);
      if (typeof rule === 'string') {
        this.items = this.items.filter((y) => y !== x); // (a rule no longer read: dropped)
        continue;
      }
      if (late <= LATE_KEEP_MS) {
        out.push({ timer: { ...x }, due: x.at, late });
        x.lastAt = now;
      }
      x.at = nextOf(rule, now);
    }
    if (diff) this.changed();
    return out;
  }

  // what the page and timer_list get
  view() {
    return this.list().map((x) => ({ id: x.id, kind: x.kind, at: x.at, ...(x.every ? { every: x.every } : {}), text: x.text, ...(x.sessionId ? { sessionId: x.sessionId } : {}), ...(x.todoId ? { todoId: x.todoId } : {}), by: x.by, ...(x.builtin ? { builtin: x.builtin } : {}) }));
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

  // written now, synchronously: when the process exits, and in the tests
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
      console.warn(`  ! GameMaster's timers could not be saved: ${clip(err && err.message, 160)}`);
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
      if (err) console.warn(`  ! GameMaster's timers could not be saved: ${clip(err.message, 160)}`);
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
