// How GameMaster tells the user (docs/internal/gm-always-on.md stage D, "start quietly").
//   noticeClass(ev, …)   the server decides, by a table, whether a notice wakes GameMaster now ('now') or is kept to be
//                        told together later ('digest': with the next notice that wakes it, in front of the user's next
//                        prompt, with the morning summary). The table depends on the user's level (D6):
//                          notice                                          quiet    normal (default)   all
//                          a BOSS, choice card or PARTY SELECT waits       now      now                now
//                          a timer, a deferred approval's answer           now      now                now
//                          a drive's free space under the user's line      now      now                now
//                          a failed turn, a PARTY problem, CI not success  digest   now                now
//                          a turn that succeeded, CI success               digest   digest *           now
//                          a skill candidate                               digest   digest             digest
//                          a report of its own that did not match (check)  digest   digest             digest
//                        * the end of the last work GameMaster has running (no other session it made or watches still
//                          runs, and this one has nothing queued) is told now
//                        digest: the kinds the user chose to keep for later (the weekly card, its menu: server/gm/review.js
//                        DIGESTABLE) are kept whatever the level says
//   inQuiet(quiet, now)  the user's quiet time (D8: none at first): from–to, this PC's time, across midnight too
//   quietAnswer(text)    a woken turn that has nothing to tell answers "[quiet]" alone (folded to one line in its LOG)
//   GmOutbox             what GameMaster told (the first line of a woken turn's answer), what it sent to the phone
//                        (notify_user), the turns it ended with [quiet]: DATA_DIR/gm-outbox.json, the newest 200. For the
//                        review (docs/internal/gm-always-on.md 6, server/gm/review.js): a woken turn's kinds (wake: the
//                        notices that woke it, kept: how many came along kept), whether the user answered within 30 min
//                        (reacted: { at, by: prompt | tell | card }), the user's button on it (rated: { v: useful |
//                        noisy, at }), the counts per day (days, 35 days), and what the check of its reports found
//                        (addCheck; mismatches: the newest 20)
// The phone: a session's BOSS still goes from that session (in "quiet": only after 10 minutes with no answer); the end
// of a session GameMaster watches does not (GameMaster tells it); GameMaster's woken turns send no "done". Its own
// choice goes through notify_user (no count limit, D7), never in the quiet time.
import fs from 'node:fs';
import path from 'node:path';
import { groupOf, dayKey, REACT_MS, GROUPS, RATES, RATE_DAYS, mismatchType } from './review.js';

export const LEVELS = ['quiet', 'normal', 'all'];
export const DIGEST_MAX = 20; // kept notices: at this many, GameMaster is woken once to tell them (normal and all)
export const LATE_PUSH_MS = 10 * 60000; // "quiet": a BOSS of a session it watches goes to the phone after this long
// the quiet times its menu offers (any HH:MM–HH:MM is taken by PATCH /api/gm)
export const QUIET_PRESETS = [null, { from: '23:00', to: '07:00' }, { from: '00:00', to: '08:00' }, { from: '22:00', to: '06:00' }];
const OUTBOX_MAX = 200;
const TEXT_MAX = 200;
const WRITE_MS = 500;
const DAYS_KEEP = 35; // the counts per day (the weekly card reads 14 of them, its menu 7)
const MISMATCH_MAX = 20;
const BY = new Set(['prompt', 'tell', 'card']);
const RATE_MS = RATE_DAYS * 86400000;
const RATE_LIST = 40; // the woken turns the page gets the buttons' state of (the newest)
const ROW = 5; // a kind's row of a day: [woke, told, reacted, useful, noisy]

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
// runs (only asked for a success's end in "normal"); digest: the kinds the user keeps for later (review.js groups).
// → 'now' | 'digest'
export function noticeClass(ev, { level = 'normal', lastOfWork = false, digest = null } = {}) {
  const k = ev && ev.kind;
  if (k === 'skill' || k === 'check') return 'digest';
  // (disk: a drive's free space under the user's line, server/storage.js. GameMaster decides whether the phone hears it)
  if (k === 'boss' || k === 'timer' || k === 'deferred' || k === 'disk') return 'now';
  if (Array.isArray(digest) && digest.includes(groupOf(ev))) return 'digest';
  const lv = LEVELS.includes(level) ? level : 'normal';
  if (lv === 'all') return 'now';
  // A registration receipt needs to reach GameMaster before the result. Quiet and explicit digests still apply.
  if (k === 'ci' && ev.registration) return lv === 'quiet' ? 'digest' : 'now';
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
    this.days = {};
    this.mismatches = [];
    this.from = 0; // the counting started over then (clearReview): what was told before it is not counted as answered
    this.items = this.load();
    this.timer = null;
    this.writing = false;
    this.again = false;
  }

  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      // (version 1 had the items only)
      if (d.days && typeof d.days === 'object' && !Array.isArray(d.days)) this.days = d.days;
      if (Number.isFinite(d.from)) this.from = d.from;
      // (a version-1 file: its items were never counted, so none of them counts as answered either)
      else if (!d.days && Array.isArray(d.items) && d.items.length) this.from = Math.max(...d.items.map((x) => (x && Number.isFinite(x.at) ? x.at : 0))) + 1;
      if (Array.isArray(d.mismatches)) this.mismatches = d.mismatches.filter((x) => x && typeof x === 'object' && mismatchType(x.type) && Number.isFinite(x.at)).slice(-MISMATCH_MAX);
      return (Array.isArray(d.items) ? d.items : []).filter((x) => x && typeof x === 'object' && ['chat', 'quiet', 'phone'].includes(x.kind) && Number.isFinite(x.at));
    } catch {
      return [];
    }
  }

  // the counts of one day (made when needed; days older than DAYS_KEEP go)
  day(at) {
    const key = dayKey(at);
    if (!this.days[key]) {
      this.days[key] = { told: 0, reacted: 0, quiet: 0, phone: 0, phoneReacted: 0, useful: 0, noisy: 0, claims: 0, unverified: 0, mismatched: 0, g: {} };
      const oldest = dayKey(at - DAYS_KEEP * 86400000);
      for (const k of Object.keys(this.days)) if (k < oldest) delete this.days[k];
    }
    const d = this.days[key];
    if (!d.g || typeof d.g !== 'object') d.g = {};
    return d;
  }

  // one kind's [woke, told, reacted, useful, noisy] that day (a row of version 2's first days had 3: filled up)
  groupRow(d, group) {
    if (!Array.isArray(d.g[group])) d.g[group] = [];
    const r = d.g[group];
    while (r.length < ROW) r.push(0);
    return r;
  }

  // kind: chat (a woken turn told the user something: its first line) | quiet (it ended with [quiet]) | phone
  // (notify_user: its text, why, how many devices got it). wake: the kinds that woke the turn (review.js groups);
  // kept: how many kept notices came with it
  add({ kind, text = '', why = '', sent = null, turn = null, wake = null, kept = 0 } = {}) {
    if (!['chat', 'quiet', 'phone'].includes(kind)) return null;
    const groups = kind === 'phone' || !Array.isArray(wake) ? [] : [...new Set(wake.filter((g) => GROUPS.includes(g)))];
    const x = { at: this.now(), kind, ...(text ? { text: clip(text, TEXT_MAX) } : {}), ...(why ? { why: clip(why, TEXT_MAX) } : {}), ...(sent != null ? { sent } : {}), ...(turn ? { turn: String(turn) } : {}), ...(groups.length ? { wake: groups } : {}), ...(kind !== 'phone' && Number.isInteger(kept) && kept > 0 ? { kept } : {}) };
    this.items.push(x);
    if (this.items.length > OUTBOX_MAX) this.items = this.items.slice(-OUTBOX_MAX);
    const d = this.day(x.at);
    if (kind === 'phone') d.phone++;
    else {
      d[kind === 'chat' ? 'told' : 'quiet']++;
      for (const g of groups) {
        const r = this.groupRow(d, g);
        r[0]++;
        if (kind === 'chat') r[1]++;
      }
    }
    this.changed();
    return x;
  }

  // the user wrote to GameMaster (by: prompt | tell) or answered a card in its chat (card): what it told within REACT_MS
  // before and that nobody answered yet counts as answered, once (the day it was told counts it). → how many
  react(by) {
    if (!BY.has(by)) return 0;
    const now = this.now();
    let n = 0;
    for (const x of this.items) {
      if ((x.kind !== 'chat' && x.kind !== 'phone') || x.reacted || x.at < this.from || x.at > now || now - x.at > REACT_MS) continue;
      x.reacted = { at: now, by };
      const d = this.day(x.at);
      if (x.kind === 'phone') d.phoneReacted++;
      else {
        d.reacted++;
        for (const g of x.wake || []) if (GROUPS.includes(g)) this.groupRow(d, g)[2]++;
      }
      n++;
    }
    if (n) this.changed();
    return n;
  }

  // The user's button on a woken turn that told something (web/js/gm-cards.js): v useful | noisy, or null (taken off).
  // Only such a turn of the last RATE_DAYS (counted since the counting started). Counted the day it was told, once: a
  // press on the other button moves the count. Not an answer (react): the share answered stays what the user did.
  // → the item, or null (no such turn here)
  rate(turn, v) {
    if (!turn || (v !== null && !RATES.includes(v))) return null;
    const now = this.now();
    let x = null;
    for (let i = this.items.length - 1; i >= 0 && !x; i--) {
      const y = this.items[i];
      if (y.kind === 'chat' && y.turn === String(turn)) x = y;
    }
    if (!x || x.at < this.from || now - x.at > RATE_MS) return null;
    const was = x.rated && RATES.includes(x.rated.v) ? x.rated.v : null;
    if (was === v) return x;
    const d = this.day(x.at);
    const move = (name, by) => {
      d[name] = Math.max(0, (Number.isFinite(d[name]) ? d[name] : 0) + by);
      const at = name === 'useful' ? 3 : 4;
      for (const g of x.wake || []) {
        if (!GROUPS.includes(g)) continue;
        const r = this.groupRow(d, g);
        r[at] = Math.max(0, r[at] + by);
      }
    };
    if (was) move(was, -1);
    if (v) {
      move(v, 1);
      x.rated = { v, at: now };
    } else delete x.rated;
    this.changed();
    return x;
  }

  // the buttons' state for the page: { turn id: 'useful' | 'noisy' | '' } of the newest RATE_LIST woken turns that told
  // something in the last RATE_DAYS (a turn not in it has no buttons: an answer to the user, an older one)
  rates() {
    const now = this.now();
    const out = {};
    let n = 0;
    for (let i = this.items.length - 1; i >= 0 && n < RATE_LIST; i--) {
      const x = this.items[i];
      if (now - x.at > RATE_MS) break;
      if (x.kind !== 'chat' || !x.turn || x.at < this.from || x.turn in out) continue;
      out[x.turn] = x.rated && RATES.includes(x.rated.v) ? x.rated.v : '';
      n++;
    }
    return out;
  }

  // what the check of one of its reports found (review.js checkClaims): counted that day; each mismatch kept (the newest
  // MISMATCH_MAX) with the turn, for its menu
  addCheck({ turn = null, claims = 0, unverified = 0, mismatches = [] } = {}) {
    if (!claims) return;
    const at = this.now();
    const d = this.day(at);
    d.claims += claims;
    d.unverified += unverified;
    d.mismatched += mismatches.length;
    for (const m of mismatches) {
      const type = mismatchType(m.type);
      if (!type) continue;
      this.mismatches.push({ at, type, ...(turn ? { turn: String(turn) } : {}), ...(m.n ? { n: m.n } : {}), ...(m.sha ? { sha: String(m.sha).slice(0, 40) } : {}), line: clip(m.line, TEXT_MAX) });
    }
    if (this.mismatches.length > MISMATCH_MAX) this.mismatches = this.mismatches.slice(-MISMATCH_MAX);
    this.changed();
  }

  // the review starts over (a test's hook): no counts, no mismatches, and what was told before now is not counted
  clearReview() {
    this.days = {};
    this.mismatches = [];
    this.from = this.now() + 1;
    this.changed();
  }

  changed() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flushLater(), WRITE_MS);
    if (this.timer.unref) this.timer.unref();
  }

  text() {
    return JSON.stringify({ version: 2, items: this.items, days: this.days, mismatches: this.mismatches, ...(this.from ? { from: this.from } : {}) });
  }

  // written now: when the process exits, and in the tests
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
      fs.writeFile(tmp, this.text(), { mode: 0o600 }, (err) => (err ? end(err) : fs.rename(tmp, this.file, end)));
    });
  }
}
