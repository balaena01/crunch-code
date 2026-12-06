// Cr (credits — and the crunch you put in), XP and levels, the SHOP, STREAK, STATS and the TOOL DEX. Inside the code
// the currency is still called "dopa" (its old name).
// The record is the server's (server/progress.js, DATA_DIR/progress.json), so the PC and the phone show the same.
// This page keeps a copy: the server's record (from /api/events 'progress') plus what this page added and the server
// has not taken yet (ops). Reading (effect, level, dopa …) is instant from that copy, as before.
// What this page adds is sent as ops: only how much was added, each with its own number (n), so two pages adding at
// once simply add up and a batch sent twice is counted once. The ops wait in localStorage ('crunch:ops') until the
// server has taken them: a reload, a lost connection or a server restart loses nothing.
// Buying asks the server (it checks the level you saw and the Cr): never two buys from one press, or from two pages.
// The old record of this browser ('adhd-herness:save:v1') is sent once (importOld) and is never deleted.
import { t } from './i18n.js';
import * as P from './progress-core.js';
import { fmt, fmtBig } from './theme.js';
import { passHeader } from './api.js';

export { UPGRADES, GROUPS, CARD_LEVELS, cardLevel, STREAK_IDLE, streakMult, streakFloor } from './progress-core.js';

const OLD_KEY = 'adhd-herness:save:v1'; // the record before it moved to the server: read once, never deleted
const DEVICE_KEY = 'crunch:device';
const OPS_KEY = 'crunch:ops';
const IMPORTED_KEY = 'crunch:progress-imported';
const USER_SOURCES = new Set(['click', 'combo']); // Cr from what you do yourself; the rest comes from the AI's events
const SERVER_STATS = new Set(['turns', 'tokensIn', 'tokensOut', 'tools']); // the server counts these itself
const MAX_QUEUE = 500;

function makeId() {
  const a = new Uint8Array(10);
  (globalThis.crypto && globalThis.crypto.getRandomValues ? globalThis.crypto.getRandomValues(a) : a.forEach((_, i) => (a[i] = Math.floor(Math.random() * 256))));
  return [...a].map((x) => x.toString(36).padStart(2, '0')).join('').slice(0, 16);
}

export class Economy {
  // storage: localStorage (a stand-in in the tests). replay: a page playing web/dev/replay.json keeps everything here
  constructor({ storage = null, replay = false } = {}) {
    this.store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    this.replay = replay;
    this.listeners = {};
    this.S = { ...P.emptyRecord(), id: null, rev: -1, acks: {} };
    this.ready = false; // the server's record has arrived
    this.online = false;
    this.local = {}; // REPLAY: cards used on this page only
    this.device = this.loadDevice();
    const q = this.read(OPS_KEY) || {};
    this.n = Number.isInteger(q.n) ? q.n : 0; // the ops' count
    this.bn = Number.isInteger(q.bn) ? q.bn : 0; // the purchases' count (its own, see buy)
    this.queue = Array.isArray(q.ops) ? q.ops.filter((o) => o && Number.isInteger(o.n)) : [];
    this.sentUpTo = 0; // the ops up to this n are in a request now: not merged into any more
    this.inflight = null;
    this.post = null; // (path, body) → Promise of the JSON answer (api.js)
    // what this page is doing: { turnId, owner } (owner false: another page drives this turn's coins)
    this.context = () => ({ turnId: null, owner: true });
  }

  // ── storage ─────────────────────────────────────────────────────────────
  read(key) {
    try {
      const raw = this.store && this.store.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  write(key, value) {
    try {
      if (this.store) this.store.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    } catch {
      /* private mode: the ops live in memory only */
    }
  }

  loadDevice() {
    let id = null;
    try {
      id = this.store && this.store.getItem(DEVICE_KEY);
    } catch {
      id = null;
    }
    if (!id || !/^[a-z0-9]{8,40}$/i.test(id)) {
      id = makeId();
      this.write(DEVICE_KEY, id);
    }
    return id;
  }

  save() {
    if (this.replay) return;
    this.write(OPS_KEY, { n: this.n, bn: this.bn, ops: this.queue });
  }

  // ── the copy: the server's record + this page's ops not taken yet ───────
  pendingEarn() {
    let s = 0;
    for (const o of this.queue) if (o.kind === 'earn') s += o.amount;
    return s;
  }

  get dopa() {
    return this.S.dopa + this.pendingEarn();
  }

  get lifetime() {
    return this.S.lifetime + this.pendingEarn();
  }

  get level() {
    return P.levelOf(this.lifetime);
  }

  get levels() {
    return this.S.levels;
  }

  get xpInto() {
    return P.xpIntoOf(this.lifetime);
  }

  get stats() {
    const out = { ...this.S.stats };
    for (const o of this.queue) {
      if (o.kind !== 'stat') continue;
      out[o.key] = o.mode === 'max' || P.STAT_BEST.includes(o.key) ? Math.max(out[o.key] || 0, o.value) : (out[o.key] || 0) + o.value;
    }
    return out;
  }

  get cards() {
    return this.S.cards;
  }

  get streak() {
    return this.S.streak;
  }

  // the GOALS: the step reached per goal, and the best of every battle (server/progress.js goalsCheck)
  get goals() {
    return this.S.goals || {};
  }

  get records() {
    return this.S.records || {};
  }

  xpFor(level) {
    return P.xpFor(level);
  }

  lvl(id) {
    return Math.floor(Number(this.S.levels[id]) || 0);
  }

  effect(id) {
    return P.effectOf(this.S.levels, id);
  }

  cost(id) {
    return P.costOf(this.S.levels, id);
  }

  maxed(id) {
    return P.maxedOf(this.S.levels, id);
  }

  streakNow(at = Date.now()) {
    return P.streakNow(this.S.streak, at);
  }

  on(name, fn) {
    (this.listeners[name] = this.listeners[name] || []).push(fn);
  }

  emit(name, ...args) {
    (this.listeners[name] || []).forEach((fn) => fn(...args));
  }

  // ── what this page adds ─────────────────────────────────────────────────
  // source: where it came from. Cr from what you do yourself (taps, typing) counts from every page; Cr from the AI's
  // events counts only from the page that drives the turn (context().owner), so two pages watching one turn do not
  // pay it twice
  add(amount, source = '', { auto } = {}) {
    if (!(amount > 0) || !Number.isFinite(amount)) return;
    const ctx = this.context() || {};
    const isAuto = auto != null ? !!auto : !USER_SOURCES.has(source);
    if (isAuto && ctx.owner === false) return;
    const before = this.level;
    this.push({ kind: 'earn', amount, source: String(source).slice(0, 20), turnId: ctx.turnId || null, auto: isAuto });
    this.emit('gain', amount, source);
    this.levelCheck(before);
  }

  stat(key, value, mode = 'add') {
    if (SERVER_STATS.has(key) || !(value >= 0)) return;
    this.push({ kind: 'stat', key, value, mode: mode === 'max' ? 'max' : 'add' });
  }

  // one more op, folded into the last one of the same kind when that one has not been sent yet (a long reply is
  // thousands of small earnings: they travel as one)
  push(op) {
    const last = this.queue[this.queue.length - 1];
    const same = last && last.n > this.sentUpTo && last.kind === op.kind && (op.kind === 'earn' ? last.source === op.source && last.turnId === op.turnId && last.auto === op.auto : last.key === op.key && last.mode === op.mode);
    if (same) {
      if (op.kind === 'earn') last.amount += op.amount;
      else last.value = op.mode === 'max' ? Math.max(last.value, op.value) : last.value + op.value;
    } else {
      // a very long time offline: fold the oldest ones of a kind together instead of growing without end
      if (this.queue.length >= MAX_QUEUE) this.fold();
      this.queue.push({ ...op, n: ++this.n });
    }
    this.dirty = true;
  }

  fold() {
    const keep = [];
    for (const o of this.queue) {
      const k = keep.find((x) => x.n > this.sentUpTo && o.n > this.sentUpTo && x.kind === o.kind && (o.kind === 'earn' ? x.source === o.source && x.turnId === o.turnId && x.auto === o.auto : x.key === o.key && x.mode === o.mode));
      if (!k) keep.push({ ...o });
      else if (o.kind === 'earn') {
        k.amount += o.amount;
        k.n = Math.max(k.n, o.n);
      } else {
        k.value = o.mode === 'max' ? Math.max(k.value, o.value) : k.value + o.value;
        k.n = Math.max(k.n, o.n);
      }
    }
    this.queue = keep.sort((a, b) => a.n - b.n);
  }

  levelCheck(before) {
    const now = this.level;
    if (this.ready && now > before) this.emit('levelup', now);
  }

  // a card shown before the server says what it is (REPLAY, a tool call without ev.card): counted on this page only
  cardUse(name) {
    const base = (this.S.cards[name] && this.S.cards[name].uses) || 0;
    const uses = base + (this.local[name] = (this.local[name] || 0) + 1);
    const before = P.cardLevel(uses - 1);
    const level = P.cardLevel(uses);
    return { isNew: uses === 1, levelUp: uses > 1 && level > before, level, uses, next: P.CARD_LEVELS[level] || null };
  }

  // ── the server's record ─────────────────────────────────────────────────
  apply(v) {
    if (!v || typeof v !== 'object') return;
    const newer = v.id !== this.S.id || v.rev >= this.S.rev;
    const before = this.level;
    const first = !this.ready;
    if (newer) {
      const cards = v.full || v.id !== this.S.id ? { ...(v.cards || {}) } : { ...this.S.cards, ...(v.cards || {}) };
      this.S = { ...this.S, id: v.id, rev: v.rev, dopa: v.dopa, lifetime: v.lifetime, levels: v.levels || {}, stats: { ...this.S.stats, ...(v.stats || {}) }, streak: v.streak || this.S.streak, goals: v.goals || this.S.goals || {}, records: v.records || this.S.records || {}, acks: v.acks || {}, cards };
    } else if (v.cards) this.S.cards = { ...this.S.cards, ...v.cards };
    const ack = (v.acks || {})[this.device];
    if (Number.isInteger(ack)) this.dropTaken(ack);
    this.ready = true;
    this.local = {};
    this.emit('sync', v);
    if (!first) this.levelCheck(before);
  }

  dropTaken(ack) {
    const left = this.queue.filter((o) => o.n > ack);
    if (left.length === this.queue.length) return;
    this.queue = left;
    this.save();
  }

  // ── sending ─────────────────────────────────────────────────────────────
  // post: api.js. Sends the ops every 0.6 s while there are any, and once more when the page goes away
  start(post) {
    if (this.replay) return;
    this.post = post;
    setInterval(() => this.flush(), 600);
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => {
        this.save();
        if (!this.queue.length) return;
        try {
          fetch('/api/progress/ops', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', ...passHeader() }, body: JSON.stringify({ device: this.device, ops: this.queue.slice(0, 200) }) }).catch(() => {});
        } catch {
          /* the next page load sends them */
        }
      });
    }
  }

  // send what waits (one request at a time, in order). → resolves when the server has answered (or failed)
  flush() {
    if (this.dirty) {
      this.dirty = false;
      this.save();
    }
    if (this.inflight) return this.inflight;
    if (!this.post || !this.queue.length) return Promise.resolve(true);
    const batch = this.queue.slice(0, 200);
    this.sentUpTo = batch[batch.length - 1].n;
    this.inflight = this.post('/api/progress/ops', { device: this.device, ops: batch })
      .then((r) => {
        this.online = true;
        if (r && r.progress) this.apply(r.progress);
        if (r && Number.isInteger(r.ack)) this.dropTaken(r.ack);
        return true;
      })
      .catch((err) => {
        // a batch the server refuses (400: a broken op) can never be taken: it is dropped, so the rest still goes
        if (err && err.status === 400) {
          this.dropTaken(this.sentUpTo);
          return false;
        }
        this.online = false;
        return false;
      })
      .finally(() => {
        this.inflight = null;
        this.sentUpTo = 0;
      });
    return this.inflight;
  }

  // a SHOP purchase: the server buys it only at the level this page shows and with the Cr there.
  // → { ok: true, level } or { ok: false, error: 'changed' | 'cr' | 'max' | 'offline' }
  async buy(id) {
    if (!this.post) return { ok: false, error: 'offline' };
    await this.flush(); // the Cr this page just earned first
    if (this.queue.length && !this.online) return { ok: false, error: 'offline' };
    // its own count: taps made while this is on its way keep their own numbers (server/progress.js buy)
    const n = ++this.bn;
    this.save();
    const from = this.lvl(id);
    try {
      const r = await this.post('/api/progress/buy', { device: this.device, n, id, from });
      if (r && r.progress) this.apply(r.progress);
      this.emit('buy', id);
      return { ok: true, level: r.level };
    } catch (err) {
      if (err && err.body && err.body.progress) this.apply(err.body.progress);
      if (err && err.status === 409) return { ok: false, error: (err.body && err.body.error) || 'changed' };
      return { ok: false, error: 'offline' };
    }
  }

  // a watched turn's result, from the server (rank, STREAK, SCORE and its Cr). Sends this page's ops first, so the
  // Cr the turn just earned counts for its rank. null: the server could not be reached
  async result(turnId) {
    if (!this.post || !turnId) return null;
    await this.flush();
    try {
      const r = await this.post('/api/progress/result', { device: this.device, turnId });
      if (r && r.progress) this.apply(r.progress);
      return (r && r.result) || null;
    } catch {
      return null;
    }
  }

  // The record this browser kept before it moved to the server: sent once to this server (choice A: the larger one
  // is used, server/progress.js import). The old record stays where it is; a copy is kept next to it.
  // → { used, level, dopa } (the first time on this server), or null
  async importOld() {
    if (this.replay || !this.post || !this.S.id) return null;
    const old = this.read(OLD_KEY);
    if (!old || typeof old !== 'object') return null;
    let done = null;
    try {
      done = this.store && this.store.getItem(IMPORTED_KEY);
    } catch {
      done = null;
    }
    if (done === this.S.id) return null;
    if (!this.read(`${OLD_KEY}:backup`)) this.write(`${OLD_KEY}:backup`, old);
    try {
      const r = await this.post('/api/progress/import', { device: this.device, save: old });
      this.write(IMPORTED_KEY, r.id || this.S.id);
      if (r.progress) this.apply(r.progress);
      return r.already ? null : r;
    } catch {
      return null;
    }
  }
}

// ── holding a SHOP button (shop-panel.js shopHold) ────────────────────────
// The press buys one at once. Held, the next one comes HOLD_FIRST ms after the first purchase began, and every gap
// after that is HOLD_SPEEDUP times the one before, down to HOLD_MIN ms (about 1.7 s of holding reaches it). A gap
// never starts before the server has answered the last purchase, so on a slow link the pace is the link's.
export const HOLD_FIRST = 420;
export const HOLD_SPEEDUP = 0.78;
export const HOLD_MIN = 50;
// the wait (ms) after the n-th purchase of one hold (n = 1, 2, …), counted from when that purchase was sent
export const holdDelay = (n) => Math.max(HOLD_MIN, Math.round(HOLD_FIRST * HOLD_SPEEDUP ** Math.max(0, n - 1)));

// ── the SHOP's words (the values are progress-core's) ─────────────────────
// a value as the line writes it, with what it is for
export function showValue(u, v, { lastScore = 0, dividend = 1 } = {}) {
  switch (u.kind) {
    case 'sec':
      return t('eco.unit.sec', { n: v.toFixed(1) });
    case 'plus':
      return `+${v.toFixed(2)}`;
    case 'pct':
      return `${Math.round(v * 100)}%`;
    case 'bonus':
      return `+${Math.round(v * 100)}%`;
    case 'cr':
      return `${fmtBig(v * dividend)} Cr`;
    case 'pow': {
      const score = lastScore > 0 ? lastScore : 1000000;
      return fmtBig(Math.round(score ** v * 2 * dividend));
    }
    default:
      return `×${v < 10 ? v.toFixed(2).replace(/0$/, '') : fmt(v)}`;
  }
}

// One SHOP line, always starting with what the upgrade is for: "what now → after buying", or "what now (MAX)".
// Battle Payout says it with a SCORE (the last turn's, else 1,000,000): "Cr from SCORE 600,000: 1,549 → 1,890"
export function upgradeLine(u, lvl, { lastScore = 0, dividend = 1 } = {}) {
  const opts = { lastScore, dividend };
  const now = showValue(u, u.value(lvl), opts);
  const what = u.kind === 'pow' ? t('eco.what.payout', { score: fmt(lastScore > 0 ? lastScore : 1000000) }) : t(`eco.what.${u.id}`);
  if (lvl >= u.max) return t('eco.line.max', { what, a: now });
  return t('eco.line.next', { what, a: now, b: showValue(u, u.value(lvl + 1), opts) });
}
