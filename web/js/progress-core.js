// Cr, levels, the SHOP, STREAK and the TOOL DEX: the arithmetic only (no DOM, no words, no clock, no network).
// The server keeps the one true record (server/progress.js, DATA_DIR/progress.json) and every page shows a copy
// (web/js/economy.js), so the PC and the phone show the same Cr, level and SHOP. Both use this file;
// scripts/simulate.js runs it directly.

// ── the SHOP ─────────────────────────────────────────────────────────────
// group: where it is listed (input · arena · payout · goals). max: the top level, or Infinity (no top: the price keeps
// growing). value(l): the effect at level l. kind: how the value is written (economy.js upgradeLine)
//   sec ("7.2 s") · plus ("+0.05") · pct ("30%") · x ("×3.2") · bonus ("+45%") · pow (SCORE^0.62) · cr ("40 Cr")
// The price of level l+1 is base × growth^l. The ones with no top grow steeply (1.85–2.0 a level): a SKILL CAST chain
// pays 1.2^steps, so an hour can bring 10^8 Cr or more, and a gentler growth let one hour buy 30–40 levels at once.
// Level 1 costs about the same as before; level 20 costs 10–20 times more, level 30 10–80 times more.
export const UPGRADES = [
  { id: 'chain', name: 'Chain Window', icon: '⏱', group: 'input', kind: 'sec', base: 40, growth: 1.55, max: 12, value: (l) => 2.4 + l * 0.4 },
  { id: 'rate', name: 'Mult Rate', icon: '✖', group: 'input', kind: 'plus', base: 70, growth: 1.6, max: 20, value: (l) => 0.03 + l * 0.01 },
  { id: 'crit', name: 'Crit Keys', icon: '✷', group: 'input', kind: 'pct', base: 110, growth: 1.7, max: 14, value: (l) => 0.02 + l * 0.02 },
  { id: 'drill', name: 'Drill Power', icon: '⛏', group: 'arena', kind: 'x', base: 90, growth: 1.85, max: Infinity, value: (l) => 1 + l * 0.25 },
  { id: 'tap', name: 'Tap Power', icon: '👆', group: 'arena', kind: 'x', base: 120, growth: 1.85, max: Infinity, value: (l) => 1 + l * 0.2 },
  { id: 'dividend', name: 'Token Dividend', icon: '◆', group: 'payout', kind: 'x', base: 150, growth: 1.9, max: Infinity, value: (l) => 1 + l },
  { id: 'insight', name: 'Insight Mine', icon: '◎', group: 'payout', kind: 'x', base: 220, growth: 1.8, max: 10, value: (l) => 1.5 ** l },
  { id: 'payout', name: 'Battle Payout', icon: '✖', group: 'payout', kind: 'pow', base: 2000, growth: 2.2, max: 20, value: (l) => 0.5 + l * 0.01 },
  { id: 'loot', name: 'Loot Link', icon: '🎁', group: 'payout', kind: 'bonus', base: 1500, growth: 2.0, max: Infinity, value: (l) => 0.25 + l * 0.05 },
  { id: 'goal', name: 'Goal Bounty', icon: '🏆', group: 'goals', kind: 'x', base: 800, growth: 1.9, max: Infinity, value: (l) => 1 + l * 0.1 },
  { id: 'boss', name: 'Boss Bounty', icon: '⚔', group: 'goals', kind: 'cr', base: 600, growth: 1.9, max: Infinity, value: (l) => 40 * l },
];
export const GROUPS = ['input', 'arena', 'payout', 'goals'];
export const upgradeOf = (id) => UPGRADES.find((u) => u.id === id) || null;

const lvlOf = (levels, id) => Math.max(0, Math.floor(Number((levels || {})[id]) || 0));
export const effectOf = (levels, id) => {
  const u = upgradeOf(id);
  return u ? u.value(lvlOf(levels, id)) : 0;
};
// the price of the next level (levels: what is owned now)
export const costOf = (levels, id) => {
  const u = upgradeOf(id);
  return u ? Math.ceil(u.base * u.growth ** lvlOf(levels, id)) : Infinity;
};
export const maxedOf = (levels, id) => {
  const u = upgradeOf(id);
  return !u || lvlOf(levels, id) >= u.max;
};

// ── levels and XP ────────────────────────────────────────────────────────
// XP = Cr earned since the level began; the level comes from all Cr ever earned (lifetime)
export const xpFor = (level) => Math.floor(120 * 1.45 ** (level - 1));
export function levelOf(lifetime) {
  let level = 1;
  let left = Math.max(0, Number(lifetime) || 0);
  while (left >= xpFor(level) && level < 100000) {
    left -= xpFor(level);
    level++;
  }
  return level;
}
export function xpIntoOf(lifetime, level = levelOf(lifetime)) {
  let spent = 0;
  for (let l = 1; l < level; l++) spent += xpFor(l);
  return (Number(lifetime) || 0) - spent;
}

// ── the TOOL DEX: every tool is a card that levels up with use ───────────
export const CARD_LEVELS = [1, 3, 8, 20, 50, 120, 300];
export const cardLevel = (uses) => CARD_LEVELS.filter((n) => uses >= n).length;

// ── STREAK: clears in a row ──────────────────────────────────────────────
// a turn sent within STREAK_IDLE of the last clear's SEND continues it; a failed turn ends it; a turn you stopped
// yourself neither adds nor ends it
export const STREAK_IDLE = 30 * 60 * 1000;
// its multiplier: ×1 for the first clear, +0.1 for each one after, up to ×3 (21 in a row)
export const streakMult = (n) => Math.round((1 + 0.1 * Math.min(20, Math.max(0, n - 1))) * 10) / 10;
// and the colour stage the screen keeps while it lasts: 5 in a row → 4 COLOR, 10 → 16 COLOR, 20 → 256 COLOR
export const streakFloor = (n) => (n >= 20 ? 3 : n >= 10 ? 2 : n >= 5 ? 1 : 0);
export const streakNow = (S, at = Date.now()) => (S && S.n && at - S.at <= STREAK_IDLE ? S.n : 0);

// ── a turn's result ──────────────────────────────────────────────────────
// the rank: the Cr the turn earned against what the current level needs
export function rankOf(earned, level) {
  const ratio = (Number(earned) || 0) / xpFor(level);
  return { ratio, rank: ratio >= 0.5 ? 'S' : ratio >= 0.25 ? 'A' : ratio >= 0.1 ? 'B' : 'C' };
}
// the Cr a SCORE pays: SCORE^(Battle Payout) × 2 × Token Dividend
export function scoreBonusOf(score, levels) {
  if (!(score > 0)) return 0;
  const v = Math.round(score ** effectOf(levels, 'payout') * 2 * effectOf(levels, 'dividend'));
  return Number.isFinite(v) ? v : 0;
}
// a turn that ended while nobody watched it pays 6 tenths of what watching would have paid, and Loot Link's share
// for every colour stage the shared battle had at its end (stats: the turn's tokens, tools, RAID; stage: its colour
// stage, past 6 too)
export function lootOf(stats, stage, levels) {
  if (!stats) return { amount: 0, bonus: 0, base: 0 };
  const div = effectOf(levels, 'dividend');
  const raid = stats.raid ? (stats.raid.done * 3 + 20) * div : 0;
  const base = ((stats.tokOut || 0) * div + (stats.tokThink || 0) * div * effectOf(levels, 'insight') * 0.5 + (stats.tools || 0) * 10 * div + raid) * 0.6;
  const bonus = Math.max(0, stage | 0) * effectOf(levels, 'loot');
  const amount = Math.round(base * (1 + bonus));
  return { amount: Number.isFinite(amount) ? amount : 0, bonus, base: Math.round(base) };
}
// BOSS DEFEAT BONUS with Boss Bounty: Cr for every colour stage that came back
export const bossBountyOf = (stages, levels) => Math.round(Math.max(0, stages | 0) * effectOf(levels, 'boss') * effectOf(levels, 'dividend'));
// a goal's step reached: a quarter of what the current level needs for step 1, doubling every step, times Goal Bounty.
// It grows with the level, so it keeps its weight however big the numbers get
export function goalRewardOf(step, levels, lifetime) {
  if (!(step >= 1)) return 0;
  const v = Math.round(xpFor(levelOf(lifetime)) * 0.25 * 2 ** (step - 1) * effectOf(levels, 'goal'));
  return Number.isFinite(v) ? v : 0;
}

// ── the record ───────────────────────────────────────────────────────────
export const STAT_KEYS = ['keys', 'lines', 'bestCombo', 'bestMult', 'turns', 'tokensIn', 'tokensOut', 'tools', 'crits', 'perfects'];
export const STAT_BEST = ['bestCombo', 'bestMult'];
export function emptyRecord() {
  return { dopa: 0, lifetime: 0, levels: {}, stats: { keys: 0, lines: 0, bestCombo: 0, bestMult: 1, turns: 0, tokensIn: 0, tokensOut: 0, tools: 0, crits: 0, perfects: 0 }, cards: {}, streak: { n: 0, at: 0, best: 0 }, paid: [], goals: {}, records: {} };
}

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
// an old browser save (localStorage 'adhd-herness:save:v1'), cleaned: only numbers, known upgrades, sane cards
export function normalizeSave(s = {}) {
  const r = emptyRecord();
  if (!s || typeof s !== 'object') return r;
  r.dopa = Math.max(0, num(s.dopa));
  r.lifetime = Math.max(r.dopa, num(s.lifetime));
  for (const u of UPGRADES) {
    const l = Math.max(0, Math.floor(num((s.levels || {})[u.id])));
    if (l) r.levels[u.id] = Number.isFinite(u.max) ? Math.min(u.max, l) : l;
  }
  for (const k of STAT_KEYS) if (s.stats && s.stats[k] != null) r.stats[k] = Math.max(0, num(s.stats[k]));
  if (s.cards && typeof s.cards === 'object') {
    for (const [name, c] of Object.entries(s.cards).slice(0, 2000)) {
      if (!c || typeof c !== 'object' || typeof name !== 'string' || name.length > 200) continue;
      r.cards[name] = { uses: Math.max(0, Math.floor(num(c.uses))), ok: Math.max(0, Math.floor(num(c.ok))), fail: Math.max(0, Math.floor(num(c.fail))) };
    }
  }
  if (s.streak && typeof s.streak === 'object') r.streak = { n: Math.max(0, Math.floor(num(s.streak.n))), at: num(s.streak.at), best: Math.max(0, Math.floor(num(s.streak.best))) };
  r.paid = Array.isArray(s.paid) ? s.paid.filter((x) => typeof x === 'string').slice(-300) : [];
  return r;
}

// the same record seen twice (the same browser's save, sent again from another id)
export function fingerprint(r) {
  const levels = Object.keys(r.levels || {}).sort().map((k) => `${k}:${r.levels[k]}`).join(',');
  return `${Math.round(num(r.lifetime))}|${levelOf(r.lifetime)}|${levels}`;
}

// Bringing an old browser save onto the server (choice A): the save whose lifetime (all Cr ever earned) is larger
// is used whole. base: the save used last (null: none yet, the server's record counts from zero). What the server
// gained since then (Cr earned and spent, levels bought, counts) is kept on top of the save that is used.
// → { used, record, base }: record = the server's record after it; base = the save to compare the next one with.
export function importSave(record, base, save) {
  const rec = normalizeSave(save);
  const b = base || emptyRecord();
  const paid = [...new Set([...(record.paid || []), ...rec.paid])].slice(-300);
  if (base && rec.lifetime <= num(b.lifetime)) return { used: false, record: { ...record, paid }, base };
  const out = emptyRecord();
  out.dopa = Math.max(0, rec.dopa + (num(record.dopa) - num(b.dopa)));
  out.lifetime = Math.max(out.dopa, rec.lifetime + Math.max(0, num(record.lifetime) - num(b.lifetime)));
  for (const u of UPGRADES) {
    const bought = Math.max(0, lvlOf(record.levels, u.id) - lvlOf(b.levels, u.id));
    const l = lvlOf(rec.levels, u.id) + bought;
    if (l) out.levels[u.id] = Number.isFinite(u.max) ? Math.min(u.max, l) : l;
  }
  for (const k of STAT_KEYS) {
    const now = num((record.stats || {})[k]);
    out.stats[k] = STAT_BEST.includes(k) ? Math.max(rec.stats[k], now) : rec.stats[k] + Math.max(0, now - num((b.stats || {})[k]));
  }
  const names = new Set([...Object.keys(rec.cards), ...Object.keys(record.cards || {})]);
  for (const name of names) {
    const a = rec.cards[name] || { uses: 0, ok: 0, fail: 0 };
    const c = (record.cards || {})[name] || { uses: 0, ok: 0, fail: 0 };
    const d = (b.cards || {})[name] || { uses: 0, ok: 0, fail: 0 };
    out.cards[name] = { uses: a.uses + Math.max(0, c.uses - d.uses), ok: a.ok + Math.max(0, c.ok - d.ok), fail: a.fail + Math.max(0, c.fail - d.fail) };
  }
  const rs = record.streak || { n: 0, at: 0, best: 0 };
  out.streak = { ...(num(rs.at) >= rec.streak.at ? rs : rec.streak), best: Math.max(num(rs.best), rec.streak.best) };
  out.paid = paid;
  // the GOALS and their records are the server's own (old saves have none): kept as they are
  out.goals = { ...(record.goals || {}) };
  out.records = { ...(record.records || {}) };
  return { used: true, record: out, base: rec };
}
