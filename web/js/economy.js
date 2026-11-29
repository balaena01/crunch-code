// Incremental layer: Cr (credits — and the crunch you put in) currency, XP/levels, upgrades,
// lifetime stats. Inside the code the currency is still called "dopa" (its old name).
// Persisted per browser in localStorage (best effort).

import { t } from './i18n.js';

export const UPGRADES = [
  { id: 'chain', name: 'Chain Window', icon: '⏱', desc: (l) => t('eco.chain', { a: (2.4 + l * 0.4).toFixed(1), b: (2.4 + (l + 1) * 0.4).toFixed(1) }), base: 40, growth: 1.55, max: 12, effect: (l) => 2.4 + l * 0.4 },
  { id: 'rate', name: 'Mult Rate', icon: '✖', desc: (l) => t('eco.rate', { a: (0.03 + l * 0.01).toFixed(2), b: (0.03 + (l + 1) * 0.01).toFixed(2) }), base: 70, growth: 1.6, max: 20, effect: (l) => 0.03 + l * 0.01 },
  { id: 'crit', name: 'Crit Keys', icon: '✷', desc: (l) => t('eco.crit', { a: 2 + l * 2, b: 2 + (l + 1) * 2 }), base: 110, growth: 1.7, max: 14, effect: (l) => 0.02 + l * 0.02 },
  { id: 'drill', name: 'Drill Power', icon: '⛏', desc: (l) => t('eco.drill', { a: (1 + l * 0.25).toFixed(2), b: (1 + (l + 1) * 0.25).toFixed(2) }), base: 90, growth: 1.6, max: 20, effect: (l) => 1 + l * 0.25 },
  { id: 'dividend', name: 'Token Dividend', icon: '◆', desc: (l) => t('eco.dividend', { a: 1 + l, b: 2 + l }), base: 150, growth: 1.65, max: 20, effect: (l) => 1 + l },
  { id: 'insight', name: 'Insight Mine', icon: '◎', desc: (l) => t('eco.insight', { a: Math.pow(1.5, l).toFixed(2), b: Math.pow(1.5, l + 1).toFixed(2) }), base: 220, growth: 1.8, max: 10, effect: (l) => Math.pow(1.5, l) },
];

const KEY = 'adhd-herness:save:v1'; // old app name kept on purpose: saved progress and settings carry over

// Tool dex: every tool is a card that levels up with use (goal-gradient: the next star is always in sight)
export const CARD_LEVELS = [1, 3, 8, 20, 50, 120, 300];
export const cardLevel = (uses) => CARD_LEVELS.filter((n) => uses >= n).length;

// STREAK: how long after the last clear's SEND a new turn may be sent and still continue it
export const STREAK_IDLE = 30 * 60 * 1000;
// its multiplier: ×1 for the first clear, +0.1 for each one after, up to ×3 (21 in a row)
export const streakMult = (n) => Math.round((1 + 0.1 * Math.min(20, Math.max(0, n - 1))) * 10) / 10;
// and the colour stage the screen keeps while it lasts: 5 in a row → 4 COLOR, 10 → 16 COLOR, 20 → 256 COLOR
export const streakFloor = (n) => (n >= 20 ? 3 : n >= 10 ? 2 : n >= 5 ? 1 : 0);

export class Economy {
  constructor() {
    this.listeners = {};
    this.dopa = 0;
    this.lifetime = 0;
    this.level = 1;
    this.levels = {};
    this.stats = { keys: 0, lines: 0, bestCombo: 0, bestMult: 1, turns: 0, tokensIn: 0, tokensOut: 0, tools: 0, crits: 0, perfects: 0 };
    this.cards = {};
    this.paid = []; // turn ids already rewarded (watched live or collected)
    this.streak = { n: 0, at: 0, best: 0 }; // consecutive clears (STREAK); at: when the last one was sent
    this.load();
  }

  // a tool was cast: returns what the reveal should celebrate
  isPaid(turnId) {
    return this.paid.includes(turnId);
  }

  markPaid(turnId) {
    if (!turnId || this.paid.includes(turnId)) return;
    this.paid.push(turnId);
    if (this.paid.length > 300) this.paid.splice(0, this.paid.length - 300);
    this.dirty = true;
  }

  cardUse(name) {
    const c = (this.cards[name] = this.cards[name] || { uses: 0, ok: 0, fail: 0 });
    const before = cardLevel(c.uses);
    c.uses++;
    const level = cardLevel(c.uses);
    this.dirty = true;
    return { isNew: c.uses === 1, levelUp: c.uses > 1 && level > before, level, uses: c.uses, next: CARD_LEVELS[level] || null };
  }

  cardResult(name, ok) {
    const c = this.cards[name];
    if (!c) return;
    if (ok) c.ok++;
    else c.fail++;
    this.dirty = true;
  }

  on(name, fn) {
    (this.listeners[name] = this.listeners[name] || []).push(fn);
  }

  emit(name, ...args) {
    (this.listeners[name] || []).forEach((fn) => fn(...args));
  }

  lvl(id) {
    return this.levels[id] || 0;
  }

  effect(id) {
    const u = UPGRADES.find((x) => x.id === id);
    return u.effect(this.lvl(id));
  }

  cost(id) {
    const u = UPGRADES.find((x) => x.id === id);
    return Math.ceil(u.base * Math.pow(u.growth, this.lvl(id)));
  }

  xpFor(level) {
    return Math.floor(120 * Math.pow(1.45, level - 1));
  }

  // XP = Cr earned since the current level began
  get xpInto() {
    let spent = 0;
    for (let l = 1; l < this.level; l++) spent += this.xpFor(l);
    return this.lifetime - spent;
  }

  add(amount, source = '') {
    if (!(amount > 0)) return;
    this.dopa += amount;
    this.lifetime += amount;
    this.emit('gain', amount, source);
    while (this.xpInto >= this.xpFor(this.level)) {
      this.level++;
      this.emit('levelup', this.level);
    }
    this.dirty = true;
  }

  buy(id) {
    const u = UPGRADES.find((x) => x.id === id);
    if (!u || this.lvl(id) >= u.max) return false;
    const c = this.cost(id);
    if (this.dopa < c) return false;
    this.dopa -= c;
    this.levels[id] = this.lvl(id) + 1;
    this.emit('buy', id);
    this.save();
    return true;
  }

  stat(key, value, mode = 'add') {
    if (mode === 'max') this.stats[key] = Math.max(this.stats[key] || 0, value);
    else this.stats[key] = (this.stats[key] || 0) + value;
    this.dirty = true;
  }

  // STREAK: clears in a row. A turn sent within STREAK_IDLE of the last clear's SEND continues it; a failed
  // turn ends it (a turn you stop yourself neither adds nor ends). Its multiplier joins the SCORE (heat.js).
  streakNow(at = Date.now()) {
    const S = this.streak;
    return S.n && at - S.at <= STREAK_IDLE ? S.n : 0;
  }

  // a clear: the streak it makes (sentAt: when the turn was sent, so a long turn never breaks it)
  streakClear(sentAt = Date.now()) {
    const n = this.streakNow(sentAt) + 1;
    this.streak = { n, at: Math.max(sentAt, this.streak.at || 0), best: Math.max(this.streak.best || 0, n) };
    this.dirty = true;
    return n;
  }

  // a failed turn: returns the streak that was lost (0 when there was none)
  streakBreak(at = Date.now()) {
    const lost = this.streakNow(at);
    this.streak = { n: 0, at: 0, best: this.streak.best || 0 };
    this.dirty = true;
    return lost;
  }

  save() {
    this.dirty = false;
    try {
      localStorage.setItem(KEY, JSON.stringify({ dopa: this.dopa, lifetime: this.lifetime, level: this.level, levels: this.levels, stats: this.stats, cards: this.cards, paid: this.paid, streak: this.streak }));
    } catch {
      /* storage may be unavailable (private mode) — progress just won't persist */
    }
  }

  load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return;
      const s = JSON.parse(raw);
      this.dopa = Number(s.dopa) || 0;
      this.lifetime = Number(s.lifetime) || 0;
      this.level = Number(s.level) || 1;
      this.levels = s.levels || {};
      this.stats = { ...this.stats, ...(s.stats || {}) };
      this.cards = s.cards && typeof s.cards === 'object' ? s.cards : {};
      this.paid = Array.isArray(s.paid) ? s.paid.slice(-300) : [];
      if (s.streak && typeof s.streak === 'object') this.streak = { n: Number(s.streak.n) || 0, at: Number(s.streak.at) || 0, best: Number(s.streak.best) || 0 };
    } catch {
      /* corrupt or unavailable save — start fresh */
    }
  }

  reset() {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  }
}
