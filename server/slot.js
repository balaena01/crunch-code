// SHIP IT: the idle ARENA's slot game (docs/internal/slot.md). This file holds the rules only: the board, the
// symbols, BUG, the patterns, the pay formula, luck, the patches, the quotas, the return of the bet, and the steps of
// one run (newRun, move). Nothing here touches the Cr, the disk or the clock: server/casino.js takes the bet, pays
// what a run owes (owed), keeps the run in progress.json (casino.slot) and writes the records.
//
// Every random draw goes through rand(n) → a whole number from 0 to n-1 (server/casino.js: node:crypto; tests and
// scripts/slot-sim.mjs: seeded(seed)). The draws come in a fixed order, so the same seed gives the same run.
//
//   board      3 rows × 5 columns, cell = row * 5 + column. Each cell's symbol is drawn on its own (no reels).
//   BUG        sits on a cell (the symbol stays). A pattern that uses a cell with a BUG pays 0.
//   patterns   LINE 3/4/5 (the longest run of a row only), COLUMN, DIAGONAL, BLOCK (2×2), V, Λ, ZIGZAG,
//              FULL BOARD. Apart from the rows, patterns count on top of each other.
//   pay        (symbol value + added) × symbol multiplier × pattern value × pattern multiplier × all multiplier
//   luck       % per spin: that chance (and one sure try per full 100%) that a random cell takes the neighbour
//              symbol that adds the most PT
//   run        kickoff (one free COMMON patch) → 4 sprints × 3 rounds × 5 spins; a shop after every round; at the
//              end of a sprint the PT must reach the quota (a release: v0.1 … v1.0) or the run is over. The bet comes
//              back × 0.5 / 1 / 2 / 4 for 1 / 2 / 3 / 4 releases.

export const ROWS = 3;
export const COLS = 5;
export const CELLS = ROWS * COLS;

// the symbols: value, and weight (the chance of a cell is weight / the sum of the weights)
export const SYMBOLS = [
  { id: 'semi', value: 2, weight: 21 },
  { id: 'brace', value: 2, weight: 21 },
  { id: 'coffee', value: 3, weight: 16 },
  { id: 'star', value: 4, weight: 14 },
  { id: 'chip', value: 5, weight: 12 },
  { id: 'crown', value: 6, weight: 10 },
  { id: 'rocket', value: 10, weight: 6 },
];
const SYM = Object.fromEntries(SYMBOLS.map((s, i) => [s.id, i]));

// the patterns and their values
export const KINDS = { line3: 10, line4: 30, line5: 80, column: 10, diag: 10, block: 25, v: 60, lambda: 60, zigzag: 60, full: 300 };
export const KIND_IDS = Object.keys(KINDS);

const at = (r, c) => r * COLS + c;
// every pattern but the rows' lines (a row counts its longest run only, found in patternsOf)
export const SHAPES = (() => {
  const s = [];
  for (let c = 0; c < COLS; c++) s.push({ kind: 'column', cells: [at(0, c), at(1, c), at(2, c)] });
  for (let c = 0; c + 2 < COLS; c++) {
    s.push({ kind: 'diag', cells: [at(0, c), at(1, c + 1), at(2, c + 2)] });
    s.push({ kind: 'diag', cells: [at(2, c), at(1, c + 1), at(0, c + 2)] });
  }
  for (let r = 0; r + 1 < ROWS; r++) for (let c = 0; c + 1 < COLS; c++) s.push({ kind: 'block', cells: [at(r, c), at(r, c + 1), at(r + 1, c), at(r + 1, c + 1)] });
  s.push({ kind: 'v', cells: [at(0, 0), at(1, 1), at(2, 2), at(1, 3), at(0, 4)] });
  s.push({ kind: 'lambda', cells: [at(2, 0), at(1, 1), at(0, 2), at(1, 3), at(2, 4)] });
  s.push({ kind: 'zigzag', cells: [at(0, 0), at(1, 1), at(0, 2), at(1, 3), at(0, 4)] });
  s.push({ kind: 'zigzag', cells: [at(1, 0), at(0, 1), at(1, 2), at(0, 3), at(1, 4)] });
  s.push({ kind: 'zigzag', cells: [at(1, 0), at(2, 1), at(1, 2), at(2, 3), at(1, 4)] });
  s.push({ kind: 'zigzag', cells: [at(2, 0), at(1, 1), at(2, 2), at(1, 3), at(2, 4)] });
  return s;
})();

// the 8 cells round each cell
const AROUND = Array.from({ length: CELLS }, (_, i) => {
  const r = Math.floor(i / COLS);
  const c = i % COLS;
  const out = [];
  for (let dr = -1; dr <= 1; dr++)
    for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr;
      const cc = c + dc;
      if ((dr || dc) && rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) out.push(at(rr, cc));
    }
  return out;
});

// ── the run's numbers ────────────────────────────────────────────────────
export const SPINS = 5; // spins in a round (OVERTIME adds)
export const ROUNDS = 3; // rounds in a sprint
export const SPRINTS = 4; // sprints in a run (the 4th release is v1.0)
export const SLOTS = 5; // patches held at once (a patch held again goes up a level instead)
// Keep the original targets and patch effects for runs already in progress.
const FIRST_QUOTAS = [200, 760, 2450, 5600];
export const QUOTAS = [210, 860, 2300, 5600];
export const VERSIONS = ['v0.1', 'v0.2', 'v0.3', 'v1.0'];
export const BUG_RATES = [0.02, 0.04, 0.06, 0.08]; // the chance of a BUG on each cell, by sprint
export const RETURNS = [0, 0.5, 1, 2, 4]; // the bet comes back × this, by the number of releases
export const PRICES = { common: 3, rare: 4, epic: 6 }; // TICKET
export const ODDS = { common: 60, rare: 30, epic: 10 }; // % of the shop's patches
// TICKET: at the start, at every round's end, at a release; one more for each quarter of the quota a sprint went
// over (overMax at most); a REROLL costs reroll; a patch taken off gives back drop
export const TICKETS = { start: 2, round: 2, release: 2, overMax: 3, reroll: 1, drop: 1 };
export const OFFERS = 3; // patches the shop (and the kickoff) shows

// the patches. Each effect is added once per level:
//   symAdd { symbol: n }   the symbol's value + n        symMul { symbol: n }   its multiplier + n
//   patMul { kind: n }     the pattern's multiplier + n   allMul n               the all multiplier + n
//   luck n                 luck + n %                     debug n                BUGs DEBUGGER fixes per spin
//   bugCut f               the BUG chance × (1 - f)       spins n                spins per round + n
//   ci n                   at every round's end, every pattern multiplier + n / 4 (it keeps growing)
//   remove symbol          the symbol is no longer drawn  unique                 held once at most (no levels)
export const PATCHES = [
  { id: 'linter', rarity: 'common', fx: { symAdd: { semi: 1, brace: 1 } } },
  { id: 'espresso', rarity: 'common', fx: { symMul: { coffee: 2 } } },
  { id: 'stargazer', rarity: 'common', fx: { symMul: { star: 3 } } },
  { id: 'tallMonitor', rarity: 'common', fx: { patMul: { column: 2 } } },
  { id: 'italics', rarity: 'common', fx: { patMul: { diag: 2 } } },
  { id: 'rubberDuck', rarity: 'common', fx: { luck: 30 } },
  { id: 'debugger', rarity: 'common', fx: { debug: 1, symAdd: { brace: 1 } } },
  { id: 'testSuite', rarity: 'common', fx: { bugCut: 0.75, symAdd: { semi: 1 } } },
  { id: 'ultrawide', rarity: 'rare', fx: { patMul: { line3: 1, line4: 2, line5: 2 } } },
  { id: 'pixelArt', rarity: 'rare', fx: { patMul: { block: 3, v: 3, lambda: 3, zigzag: 3 } } },
  { id: 'pairProgramming', rarity: 'rare', fx: { luck: 60 } },
  { id: 'overtime', rarity: 'rare', fx: { spins: 1 } },
  { id: 'ciPipeline', rarity: 'rare', fx: { ci: 1 } },
  { id: 'scopeCut', rarity: 'epic', unique: true, fx: { remove: 'brace', luck: 30 } },
  { id: 'greenBuild', rarity: 'epic', fx: { allMul: 1 } },
];
export const PATCH = Object.fromEntries(PATCHES.map((p) => [p.id, p]));
const FIRST_FX = { stargazer: { symMul: { star: 1 } }, debugger: { debug: 1 }, testSuite: { bugCut: 0.75 } };
const RULES_VERSION = 2;
export const priceOf = (id) => PRICES[PATCH[id].rarity];

// ── a seeded rand for tests and the estimate (mulberry32) ───────────────
export function seeded(seed) {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

// ── the dealer's favourite symbol ────────────────────────────────────────
// Each dealer (the mascot picked in GUILD → CHARACTERS) has one favourite symbol: its value is FAVORITE_BONUS more for
// the whole run (the run keeps the one it started with). The built-in characters' are chosen for them; a character
// made in the studio gets one from its id (FNV-1a of the id, the same symbol every time). web/js/slot.js works it out
// the same way to show it before a run starts
export const FAVORITES = {
  kujira: 'coffee', // 夜汐くじら: sleepy-eyed, broadcasting through the night from the deep sea
  elena: 'chip', // エレナ: gears and machine parts on her arm
};
export const FAVORITE_BONUS = 1;
const CHARACTER_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
export function favoriteOf(mascot) {
  const id = typeof mascot === 'string' ? mascot : '';
  if (!CHARACTER_ID.test(id)) return null;
  if (Object.prototype.hasOwnProperty.call(FAVORITES, id)) return FAVORITES[id];
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return SYMBOLS[h % SYMBOLS.length].id;
}

// ── what the patches add up to ───────────────────────────────────────────
// patches: [{ id, lv }]. ci: the quarter steps CI PIPELINE has added so far (run.ci). fav: the dealer's favourite
// symbol (its value + FAVORITE_BONUS), or none
export function buildOf(patches = [], ci = 0, fav = null, rulesVersion = RULES_VERSION) {
  const B = {
    symAdd: SYMBOLS.map(() => 0),
    symMul: SYMBOLS.map(() => 1),
    weights: SYMBOLS.map((s) => s.weight),
    patMul: Object.fromEntries(KIND_IDS.map((k) => [k, 1])),
    allMul: 1,
    luck: 0,
    debug: 0,
    bugMul: 1,
    spins: SPINS,
    ciStep: 0,
  };
  for (const p of patches) {
    const P = PATCH[p && p.id];
    if (!P) continue;
    const lv = P.unique ? 1 : Math.max(1, Math.floor(Number(p.lv) || 1));
    const f = (rulesVersion === 1 && FIRST_FX[P.id]) || P.fx;
    for (let k = 0; k < lv; k++) {
      for (const [s, n] of Object.entries(f.symAdd || {})) B.symAdd[SYM[s]] += n;
      for (const [s, n] of Object.entries(f.symMul || {})) B.symMul[SYM[s]] += n;
      for (const [kind, n] of Object.entries(f.patMul || {})) B.patMul[kind] += n;
      if (f.allMul) B.allMul += f.allMul;
      if (f.luck) B.luck += f.luck;
      if (f.debug) B.debug += f.debug;
      if (f.bugCut) B.bugMul *= 1 - f.bugCut;
      if (f.spins) B.spins += f.spins;
      if (f.ci) B.ciStep += f.ci;
      if (f.remove) B.weights[SYM[f.remove]] = 0;
    }
  }
  if (ci > 0) for (const k of KIND_IDS) B.patMul[k] += ci / 4;
  if (fav && SYM[fav] !== undefined) B.symAdd[SYM[fav]] += FAVORITE_BONUS;
  return B;
}

const buildFor = (S) => buildOf(S.patches, S.ci, S.fav, S.rulesVersion || 1);

export const bugRateOf = (sprint, B) => BUG_RATES[Math.min(BUG_RATES.length, Math.max(1, sprint)) - 1] * B.bugMul;

// ── the patterns of a board ──────────────────────────────────────────────
// grid: 15 symbol indexes → [{ kind, sym, cells }]
export function patternsOf(grid) {
  const out = [];
  for (let r = 0; r < ROWS; r++) {
    let c = 0;
    while (c < COLS) {
      const s = grid[at(r, c)];
      let e = c;
      while (e + 1 < COLS && grid[at(r, e + 1)] === s) e++;
      const n = e - c + 1;
      if (n >= 3) {
        const cells = [];
        for (let k = c; k <= e; k++) cells.push(at(r, k));
        out.push({ kind: `line${n}`, sym: s, cells });
      }
      c = e + 1;
    }
  }
  for (const sh of SHAPES) {
    const s = grid[sh.cells[0]];
    if (sh.cells.every((i) => grid[i] === s)) out.push({ kind: sh.kind, sym: s, cells: sh.cells });
  }
  if (grid.every((x) => x === grid[0])) out.push({ kind: 'full', sym: grid[0], cells: grid.map((_, i) => i) });
  return out;
}

// one pattern's PT (whole PT; CI PIPELINE's quarter steps can make a part)
export const payOf = (p, B) => Math.round((SYMBOLS[p.sym].value + B.symAdd[p.sym]) * B.symMul[p.sym] * KINDS[p.kind] * B.patMul[p.kind] * B.allMul);

// every pattern with its PT; a pattern on a cell with a BUG pays 0. bugs: a Set of cells.
// f: the numbers multiplied — [symbol value + added, symbol multiplier, pattern value, pattern multiplier, all
// multiplier] (the page writes the formula with the numbers of the spin, not of the patches held later)
export function scoreOf(grid, bugs, B) {
  const pays = [];
  let total = 0;
  for (const p of patternsOf(grid)) {
    const bug = p.cells.some((i) => bugs.has(i));
    const pt = bug ? 0 : payOf(p, B);
    const f = [SYMBOLS[p.sym].value + B.symAdd[p.sym], B.symMul[p.sym], KINDS[p.kind], B.patMul[p.kind], B.allMul];
    pays.push(bug ? { ...p, pt, f, bug: true } : { ...p, pt, f });
    total += pt;
  }
  return { pays, total };
}

const totalOf = (grid, bugs, B) => scoreOf(grid, bugs, B).total;

// ── one spin ─────────────────────────────────────────────────────────────
// The draws, in this order: 15 symbols, 15 BUG chances, one luck chance, one cell for each luck try.
// → { rolled, bugs, luck: [{ cell, from, to }], fixed, grid, pays, total }
export function spin(B, sprint, rand) {
  const sum = B.weights.reduce((a, b) => a + b, 0);
  const rolled = [];
  for (let i = 0; i < CELLS; i++) {
    let x = rand(sum);
    let s = 0;
    while (x >= B.weights[s]) x -= B.weights[s++];
    rolled.push(s);
  }
  const bugChance = Math.round(bugRateOf(sprint, B) * 1e6);
  const bugs = new Set();
  for (let i = 0; i < CELLS; i++) if (rand(1e6) < bugChance) bugs.add(i);
  const grid = rolled.slice();
  // luck: the full hundreds are sure tries, the rest is a chance of one more
  const rest = B.luck % 100;
  const tries = Math.floor(B.luck / 100) + (rand(100) < rest ? 1 : 0);
  const luck = [];
  for (let k = 0; k < tries; k++) {
    const i = rand(CELLS);
    const from = grid[i];
    const choices = [...new Set(AROUND[i].map((j) => grid[j]))].filter((s) => s !== from).sort((a, b) => a - b);
    let best = -1;
    let bestPt = totalOf(grid, bugs, B);
    for (const s of choices) {
      grid[i] = s;
      const pt = totalOf(grid, bugs, B);
      if (pt > bestPt) {
        bestPt = pt;
        best = s;
      }
    }
    grid[i] = best >= 0 ? best : from;
    if (best >= 0) luck.push({ cell: i, from, to: best });
  }
  // DEBUGGER: the BUG whose fix adds the most PT, once per level (a BUG that stops nothing stays)
  const fixed = [];
  for (let k = 0; k < B.debug && bugs.size; k++) {
    const now = totalOf(grid, bugs, B);
    let pick = -1;
    let gain = 0;
    for (const i of [...bugs].sort((a, b) => a - b)) {
      bugs.delete(i);
      const g = totalOf(grid, bugs, B) - now;
      bugs.add(i);
      if (g > gain) {
        gain = g;
        pick = i;
      }
    }
    if (pick < 0) break;
    bugs.delete(pick);
    fixed.push(pick);
  }
  const { pays, total } = scoreOf(grid, bugs, B);
  return { rolled, bugs: [...bugs, ...fixed].sort((a, b) => a - b), luck, fixed, grid, pays, total };
}

// ── the shop ─────────────────────────────────────────────────────────────
// three different patches: COMMON 60 %, RARE 30 %, EPIC 10 % (the kickoff: COMMON only). A unique patch held is not
// shown; a rarity with nothing left to show takes a RARE, then a COMMON
export function offersOf(rand, patches = [], kickoff = false) {
  const held = new Set(patches.map((p) => p.id));
  const out = [];
  for (let k = 0; k < OFFERS; k++) {
    let rarity = 'common';
    if (!kickoff) {
      const x = rand(100);
      rarity = x < ODDS.common ? 'common' : x < ODDS.common + ODDS.rare ? 'rare' : 'epic';
    }
    const ok = (P) => !(P.unique && held.has(P.id)) && !out.includes(P.id);
    let pool = PATCHES.filter((P) => P.rarity === rarity && ok(P));
    if (!pool.length) pool = PATCHES.filter((P) => P.rarity === 'rare' && ok(P));
    if (!pool.length) pool = PATCHES.filter((P) => P.rarity === 'common' && ok(P));
    if (!pool.length) break;
    out.push(pool[rand(pool.length)].id);
  }
  return out;
}

// ── settling ─────────────────────────────────────────────────────────────
export const returnOf = (released) => RETURNS[Math.max(0, Math.min(SPRINTS, released | 0))];
export const owedOf = (bet, released) => bet * returnOf(released);
// TICKET for a sprint that went over its quota: one per full quarter of the quota, overMax at most
export const overBonusOf = (pt, quota) => Math.max(0, Math.min(TICKETS.overMax, Math.floor(((pt - quota) * 4) / quota)));

// ── one run ──────────────────────────────────────────────────────────────
export class SlotError extends Error {
  constructor(status, error) {
    super(error);
    this.status = status;
  }
}

// a new run (the bet is already taken by server/casino.js). mascot: the dealer it starts with (its favourite symbol is
// kept as `fav` for the whole run). → the run as kept in progress.json (casino.slot)
export function newRun({ id, bet, rand, now = 0, mascot = null }) {
  return {
    id,
    rulesVersion: RULES_VERSION,
    step: 1,
    bet,
    mascot: typeof mascot === 'string' && CHARACTER_ID.test(mascot) ? mascot : null,
    fav: favoriteOf(mascot),
    phase: 'kickoff',
    sprint: 1,
    round: 1,
    spin: 0,
    spins: SPINS,
    pt: 0,
    tickets: TICKETS.start,
    released: 0,
    patches: [],
    ci: 0,
    offers: offersOf(rand, [], true),
    last: null,
    release: null,
    best: 0,
    why: null,
    owed: 0,
    paid: 0,
    done: false,
    startedAt: now,
  };
}

// a run over: why 'missed' (a sprint below its quota), 'shipped' (v1.0) or 'left' (LEAVE). owed: what the bet brings
// back (server/casino.js pays it)
function finish(S, why) {
  Object.assign(S, { phase: 'over', why, done: true, offers: null, owed: owedOf(S.bet, S.released) });
}

// the last spin of a round: TICKET, CI PIPELINE, and the shop — or, after the third round, the deadline
function endRound(S, rand) {
  const B = buildFor(S);
  S.tickets += TICKETS.round;
  S.ci += B.ciStep;
  if (S.round < ROUNDS) {
    S.phase = 'shop';
    S.offers = offersOf(rand, S.patches);
    return;
  }
  const quota = rulesFor(S).quotas[S.sprint - 1];
  const version = VERSIONS[S.sprint - 1];
  if (S.pt < quota) {
    S.release = { version, pt: S.pt, quota, missed: true };
    return finish(S, 'missed');
  }
  S.released = S.sprint;
  const bonus = overBonusOf(S.pt, quota);
  S.tickets += TICKETS.release + bonus;
  S.release = { version, pt: S.pt, quota, bonus };
  if (S.sprint >= SPRINTS) return finish(S, 'shipped');
  S.phase = 'shop';
  S.offers = offersOf(rand, S.patches);
}

// a move on a run that is not over: { action, id, drop }. Checks first, then changes S (a refused move changes
// nothing). → the spin's result for a 'spin' (server/casino.js keeps its records), else null
//   pick    kickoff: one of the three COMMON patches, free
//   spin    one spin; the last of a round ends the round
//   buy     shop: a patch shown (TICKET); one held goes up a level; with every slot full, drop names the one taken off
//   reroll  shop: three other patches (TICKET)
//   next    shop: the next round, or after a release the next sprint (its PT starts at 0)
//   leave   the run ends now and the bet comes back for the releases so far
export function move(S, action, body = {}, rand) {
  const phase = S.phase;
  if (action === 'leave') {
    if (S.done) throw new SlotError(409, 'over');
    finish(S, 'left');
    return null;
  }
  if (action === 'pick') {
    if (phase !== 'kickoff') throw new SlotError(409, 'changed');
    const id = String(body.id || '');
    if (!PATCH[id]) throw new SlotError(400, 'pick: a patch id');
    if (!(S.offers || []).includes(id)) throw new SlotError(409, 'changed');
    S.patches.push({ id, lv: 1 });
    S.offers = null;
    S.phase = 'spin';
    S.spins = buildFor(S).spins;
    return null;
  }
  if (action === 'spin') {
    if (phase !== 'spin' || S.spin >= S.spins) throw new SlotError(409, 'changed');
    const r = spin(buildFor(S), S.sprint, rand);
    S.last = r;
    S.pt += r.total;
    S.spin++;
    if (r.total > S.best) S.best = r.total;
    if (S.spin >= S.spins) endRound(S, rand);
    return r;
  }
  if (action === 'buy') {
    if (phase !== 'shop') throw new SlotError(409, 'changed');
    const id = String(body.id || '');
    const P = PATCH[id];
    if (!P) throw new SlotError(400, 'buy: a patch id');
    if (!(S.offers || []).includes(id)) throw new SlotError(409, 'changed');
    const held = S.patches.find((p) => p.id === id);
    if (held && P.unique) throw new SlotError(409, 'changed');
    let dropAt = -1;
    if (!held && S.patches.length >= SLOTS) {
      if (body.drop == null) throw new SlotError(409, 'full');
      dropAt = S.patches.findIndex((p) => p.id === String(body.drop));
      if (dropAt < 0) throw new SlotError(400, 'buy: drop names a patch held');
    }
    const refund = dropAt >= 0 ? TICKETS.drop : 0;
    if (S.tickets + refund < PRICES[P.rarity]) throw new SlotError(409, 'tickets');
    if (dropAt >= 0) S.patches.splice(dropAt, 1);
    S.tickets += refund - PRICES[P.rarity];
    if (held) held.lv++;
    else S.patches.push({ id, lv: 1 });
    S.offers = S.offers.filter((x) => x !== id);
    return null;
  }
  if (action === 'reroll') {
    if (phase !== 'shop') throw new SlotError(409, 'changed');
    if (S.tickets < TICKETS.reroll) throw new SlotError(409, 'tickets');
    S.tickets -= TICKETS.reroll;
    S.offers = offersOf(rand, S.patches);
    return null;
  }
  if (action === 'next') {
    if (phase !== 'shop') throw new SlotError(409, 'changed');
    if (S.release) {
      S.sprint++;
      S.round = 1;
      S.pt = 0;
    } else S.round++;
    S.spin = 0;
    S.spins = buildFor(S).spins;
    S.offers = null;
    S.release = null;
    S.phase = 'spin';
    return null;
  }
  throw new SlotError(400, 'slot: pick, spin, buy, reroll, next or leave');
}

// ── what a page sees ─────────────────────────────────────────────────────
// the rules the page needs to draw and explain (symbols, pattern values, patches, the run's numbers)
export const RULES = {
  rulesVersion: RULES_VERSION,
  rows: ROWS,
  cols: COLS,
  symbols: SYMBOLS.map((s) => ({ id: s.id, value: s.value })),
  kinds: KINDS,
  patches: PATCHES.map((p) => ({ id: p.id, rarity: p.rarity, price: PRICES[p.rarity], unique: !!p.unique, fx: p.fx })),
  spins: SPINS,
  rounds: ROUNDS,
  sprints: SPRINTS,
  slots: SLOTS,
  quotas: QUOTAS,
  versions: VERSIONS,
  bugRates: BUG_RATES,
  returns: RETURNS,
  tickets: TICKETS,
  favorites: FAVORITES,
  favoriteBonus: FAVORITE_BONUS,
};

const FIRST_RULES = {
  ...RULES,
  rulesVersion: 1,
  quotas: FIRST_QUOTAS,
  patches: RULES.patches.map((p) => ({ ...p, fx: FIRST_FX[p.id] || p.fx })),
};
export const rulesFor = (S) => S && (S.rulesVersion || 1) === 1 ? FIRST_RULES : RULES;

// a run as the page gets it: the run itself (nothing in it is secret: no draw is made before its press) and what
// follows from it (the quota, luck, the BUG chance, what LEAVE would bring back)
export function viewRun(S) {
  if (!S || typeof S !== 'object') return null;
  const B = buildFor(S);
  const sprint = Math.min(SPRINTS, S.sprint);
  return {
    id: S.id,
    step: S.step,
    phase: S.phase,
    why: S.why || null,
    bet: S.bet,
    sprint: S.sprint,
    round: S.round,
    spin: S.spin,
    spins: S.spins,
    pt: S.pt,
    quota: rulesFor(S).quotas[sprint - 1],
    version: VERSIONS[sprint - 1],
    tickets: S.tickets,
    released: S.released,
    shipped: S.released ? VERSIONS[S.released - 1] : null,
    returnNow: returnOf(S.released),
    owedNow: owedOf(S.bet, S.released),
    patches: S.patches.map((p) => ({ id: p.id, lv: p.lv, rarity: PATCH[p.id] ? PATCH[p.id].rarity : null })),
    mascot: S.mascot || null,
    fav: S.fav || null,
    luck: B.luck,
    bugRate: bugRateOf(sprint, B),
    ciBonus: S.ci / 4,
    offers: S.offers ? S.offers.map((id) => ({ id, rarity: PATCH[id].rarity, price: priceOf(id), lv: (S.patches.find((p) => p.id === id) || { lv: 0 }).lv })) : null,
    last: S.last ? { ...S.last, rolled: names(S.last.rolled), grid: names(S.last.grid), luck: S.last.luck.map((l) => ({ cell: l.cell, from: SYMBOLS[l.from].id, to: SYMBOLS[l.to].id })), pays: S.last.pays.map((p) => ({ ...p, sym: SYMBOLS[p.sym].id })) } : null,
    release: S.release,
    best: S.best,
    owed: S.owed,
    paid: S.paid,
    done: S.done,
    startedAt: S.startedAt,
  };
}

const names = (grid) => grid.map((s) => SYMBOLS[s].id);
