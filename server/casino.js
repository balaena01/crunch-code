// ARENA's Cr games (web/js/casino.js): DOUBLE UP, HOLD'EM and SHIP IT (rules in server/slot.js).
// A session can earn Cr during a game. Check each bet against the current balance.
// The server deals: the cards are drawn here (node:crypto), a card nobody may see yet never leaves the server, and
// the Cr are taken and paid through server/progress.js (stake, payout). What is won or lost moves the balance only:
// the level (lifetime) counts Cr earned, not Cr won. A bet may be larger than the balance: the Cr go below 0 (a debt;
// the SHOP still needs the Cr there). While they are below 0 no new game starts (409 debt); a turn of any session that
// ends done clears the debt (progress.js clearDebt). A bet is never more than 2× the Cr held now (409 peak).
//
// One table per game for the whole record (the PC and the phone see the same one), kept in progress.json (casino).
// Every game has an id and a step that counts its moves. A move names the step it was made on, so a move sent twice,
// or from two pages at once, is taken once (the other gets 409 changed with the game as it is now).
//
//   DOUBLE UP  Two buttons. DOUBLE UP: the first one bets the amount chosen (like HOLD'EM's BUY-IN, 100 Cr up to
//              MAX_BUY_IN and the most Cr ever held); each one turns the dealer's card and yours.
//              Yours higher: the pot doubles. The same rank: it stays. Lower: it is lost. COLLECT pays the pot.
//              A win and a loss are equally likely, so on average it neither gains nor loses. The most wins in a
//              row is a record (RECORDS, the GOAL "DOUBLE UP").
//   HOLD'EM    No-limit Texas Hold'em, you against the dealer at one table. The BUY-IN you choose is your stack; the
//              dealer sits with the same. Blinds 1/100 and 1/50 of it, the button moves every hand. LEAVE (between
//              hands) pays your stack back; the dealer out of chips pays it at once (TABLE CLEAR, counted in
//              RECORDS); you out of chips ends the table.
//   SHIP IT    A 3×5 slot run of up to 4 sprints (docs/internal/slot.md). START bets the amount chosen (the same range
//              as above); the run's moves are server/slot.js move. When the run ends (a quota missed, v1.0, LEAVE)
//              the bet comes back × 0.5 / 1 / 2 / 4 for the releases made. RECORDS: slotBest (most releases in a
//              run), slotShips (runs that reached v1.0), slotSpin (most PT in one spin).
import crypto from 'node:crypto';
import { newRun as newSlotRun, move as moveSlot, viewRun as viewSlot, rulesFor as slotRulesFor, SlotError } from './slot.js';

export const DOUBLE_BET = 1000; // the amount a new game starts with when the page names none (DOUBLE UP's bet, HOLD'EM's BUY-IN)
export const SLOT_NOTES = 10; // SHIP IT's release notes kept in RECORDS (the newest)
export const MAX_ROUNDS = 40;
// Numbers: the Cr are doubles (finite up to about 1.8e308; whole numbers exact up to 2^53, about 9,007T; past that,
// 15–16 digits, so a balance of 122Qa moves in steps of 16 Cr). Doubling is exact at any size, so DOUBLE UP's pot
// (bet × 2^wins) is exact for any bet; HOLD'EM plays a large BUY-IN in chips (CHIPS_MAX at most, whole numbers) worth
// buyIn / chips Cr each.
// the most wins in a row a pot can take: 40, fewer only when bet × 2^wins would pass the largest finite double
export const maxRoundsOf = (bet) => Math.max(1, Math.min(MAX_ROUNDS, Math.floor(Math.log2(Number.MAX_VALUE / bet)) - 1));
// the page's four amount buttons: these shares of the Cr held now (web/js/casino.js stakeOf: cut to two digits).
// The server checks the amount itself, not the share (MIN_BUY_IN, MAX_BUY_IN, up to MAX_STAKE_MULT × the Cr held now)
export const STAKE_SHARES = [0.25, 0.5, 1, 2];
export const MAX_STAKE_MULT = 2;
export const MIN_BUY_IN = 100;
// the largest bet the arithmetic takes: DOUBLE UP's pot after MAX_ROUNDS wins stays finite (about 8e295 Cr). In play
// MAX_STAKE_MULT × the Cr held now (mayStake) limits it long before
export const MAX_BUY_IN = Number.MAX_VALUE / 2 ** (MAX_ROUNDS + 1);
// HOLD'EM's chips: a BUY-IN up to this is played in Cr themselves; a larger one in this many chips (sums of chips stay
// far below 2^53, so the table's arithmetic is exact)
export const CHIPS_MAX = 2 ** 40;
const TRIALS = 300; // the CPU's guess of its chance to win: this many random run-outs
const RANKS = '23456789TJQKA';
const SUITS = 'SHDC';
const OTHER = { you: 'cpu', cpu: 'you' };

export class CasinoError extends Error {
  constructor(status, error) {
    super(error);
    this.status = status;
  }
}

// ── cards ────────────────────────────────────────────────────────────────
// a card is 0–51: rank 2–14 (ace high), suit 0–3. The page gets names: 'AS', 'TD' (rank, suit)
const rankOf = (c) => (c % 13) + 2;
const suitOf = (c) => Math.floor(c / 13);
export const cardName = (c) => RANKS[c % 13] + SUITS[suitOf(c)];
export const cardOf = (name) => {
  const r = RANKS.indexOf(String(name)[0]);
  const s = SUITS.indexOf(String(name)[1]);
  return r < 0 || s < 0 || String(name).length !== 2 ? -1 : s * 13 + r;
};

// rand(n): a whole number from 0 to n-1
export const cryptoRand = (n) => crypto.randomInt(n);

export function shuffled(rand) {
  const d = Array.from({ length: 52 }, (_, i) => i);
  for (let i = d.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

// ── poker hands ──────────────────────────────────────────────────────────
export const CATEGORY = ['HIGH CARD', 'ONE PAIR', 'TWO PAIR', 'THREE OF A KIND', 'STRAIGHT', 'FLUSH', 'FULL HOUSE', 'FOUR OF A KIND', 'STRAIGHT FLUSH'];

function straightHigh(mask) {
  if (mask & (1 << 14)) mask |= 1 << 1; // the ace also counts as 1 (A-2-3-4-5)
  for (let h = 14; h >= 5; h--) {
    const need = 0b11111 << (h - 4);
    if ((mask & need) === need) return h;
  }
  return 0;
}

const pack = (cat, ks) => {
  let v = cat;
  for (let i = 0; i < 5; i++) v = v * 15 + (ks[i] || 0);
  return v;
};

// the best five of 5–7 cards as one number: a larger number is the better hand, the same number a tie
export function score(cards) {
  const cnt = new Array(15).fill(0);
  const suitMask = [0, 0, 0, 0];
  const suitN = [0, 0, 0, 0];
  let mask = 0;
  for (const c of cards) {
    const r = rankOf(c);
    const s = suitOf(c);
    cnt[r]++;
    suitMask[s] |= 1 << r;
    suitN[s]++;
    mask |= 1 << r;
  }
  let flush = -1;
  for (let s = 0; s < 4; s++) if (suitN[s] >= 5) flush = s;
  if (flush >= 0) {
    const sf = straightHigh(suitMask[flush]);
    if (sf) return pack(8, [sf]);
  }
  const quads = [];
  const trips = [];
  const pairs = [];
  const ranks = [];
  for (let r = 14; r >= 2; r--) {
    if (!cnt[r]) continue;
    ranks.push(r);
    if (cnt[r] === 4) quads.push(r);
    else if (cnt[r] === 3) trips.push(r);
    else if (cnt[r] === 2) pairs.push(r);
  }
  const others = (...used) => ranks.filter((r) => !used.includes(r));
  if (quads.length) return pack(7, [quads[0], others(quads[0])[0]]);
  if (trips.length && (trips.length > 1 || pairs.length)) return pack(6, [trips[0], Math.max(trips[1] || 0, pairs[0] || 0)]);
  if (flush >= 0) {
    const top = [];
    for (let r = 14; r >= 2 && top.length < 5; r--) if (suitMask[flush] & (1 << r)) top.push(r);
    return pack(5, top);
  }
  const st = straightHigh(mask);
  if (st) return pack(4, [st]);
  if (trips.length) return pack(3, [trips[0], ...others(trips[0]).slice(0, 2)]);
  if (pairs.length >= 2) return pack(2, [pairs[0], pairs[1], others(pairs[0], pairs[1])[0]]);
  if (pairs.length) return pack(1, [pairs[0], ...others(pairs[0]).slice(0, 3)]);
  return pack(0, ranks.slice(0, 5));
}

export function handName(v) {
  const cat = Math.floor(v / 15 ** 5);
  if (cat === 8 && Math.floor(v / 15 ** 4) % 15 === 14) return 'ROYAL FLUSH';
  return CATEGORY[cat];
}

// the chance (0–1) that hole + board beats one unknown hand, from random run-outs (a tie counts half)
export function equity(hole, board, rand, trials = TRIALS) {
  const known = new Set([...hole, ...board]);
  const a = [];
  for (let c = 0; c < 52; c++) if (!known.has(c)) a.push(c);
  const k = 2 + (5 - board.length);
  let win = 0;
  for (let t = 0; t < trials; t++) {
    for (let i = 0; i < k; i++) {
      const j = i + rand(a.length - i);
      [a[i], a[j]] = [a[j], a[i]];
    }
    const full = board.concat(a.slice(2, k));
    const me = score(hole.concat(full));
    const op = score([a[0], a[1], ...full]);
    win += me > op ? 1 : me === op ? 0.5 : 0;
  }
  return win / trials;
}

// ── HOLD'EM: the betting ─────────────────────────────────────────────────
// the blinds of a table: 1/100 and 1/50 of the BUY-IN (1,000 → 10/20)
export const blindsOf = (buyIn) => {
  const sb = Math.max(1, Math.round(buyIn / 100));
  return [sb, sb * 2];
};
const roundUp = (n, unit) => Math.ceil(n / unit) * unit;

// p still has to act on this street
const needs = (H, p) => H.stacks[p] > 0 && (!H.acted[p] || H.bets[p] < H.bets[OTHER[p]]);

function put(H, p, amount) {
  const a = Math.max(0, Math.min(amount, H.stacks[p]));
  H.stacks[p] -= a;
  H.bets[p] += a;
  H.put[p] += a;
  return a;
}

// what RAISE makes p's bet on this street: a raise the size of the pot after calling (at least the last raise),
// never more than the other player can still match
export function raiseTo(H, p) {
  const o = OTHER[p];
  const toCall = H.bets[o] - H.bets[p];
  const size = Math.max(H.lastRaise, H.blinds[1], H.put.you + H.put.cpu + toCall);
  return Math.min(roundUp(H.bets[o] + size, H.blinds[0]), H.bets[o] + H.stacks[o]);
}

// p's move: fold | call (a check when there is nothing to call) | raise | allin
function move(H, p, act) {
  const o = OTHER[p];
  const toCall = H.bets[o] - H.bets[p];
  const canRaise = H.stacks[p] > toCall && H.stacks[o] > 0;
  if ((act === 'raise' || act === 'allin') && !canRaise) act = 'call';
  if (act === 'raise' && raiseTo(H, p) - H.bets[p] >= H.stacks[p]) act = 'allin';
  if (act === 'fold' && toCall <= 0) act = 'call'; // nothing to call: folding gives nothing away, so it checks
  if (act === 'fold') {
    H.folded = p;
    H.events.push({ who: p, act: 'fold' });
    return;
  }
  if (act === 'call') {
    const a = put(H, p, toCall);
    H.acted[p] = true;
    H.events.push({ who: p, act: toCall > 0 ? 'call' : 'check', amount: a, allin: H.stacks[p] === 0 });
    return;
  }
  const target = act === 'allin' ? H.bets[p] + H.stacks[p] : raiseTo(H, p);
  put(H, p, target - H.bets[p]);
  const by = H.bets[p] - H.bets[o];
  if (by >= H.lastRaise) H.lastRaise = by;
  H.acted[p] = true;
  if (by > 0) H.acted[o] = false;
  H.events.push({ who: p, act: H.stacks[p] === 0 ? 'allin' : H.bets[o] > 0 ? 'raise' : 'bet', to: H.bets[p] });
}

// A four-flush or a straight with two open ends. A draw on the board alone is not a reason to bet.
function hasDraw(hole, board) {
  if (board.length !== 3 && board.length !== 4) return false;
  const cards = hole.concat(board);
  if (hole.some((c) => cards.filter((x) => suitOf(x) === suitOf(c)).length === 4)) return true;
  const ranks = new Set(cards.map(rankOf));
  const shared = new Set(board.map(rankOf));
  for (let low = 2; low <= 10; low++) {
    const run = [low, low + 1, low + 2, low + 3];
    if (run.every((r) => ranks.has(r)) && run.some((r) => !shared.has(r)) && !ranks.has(low + 4) && !ranks.has(low === 2 ? 14 : low - 1)) return true;
  }
  return false;
}

// The dealer sees its own two cards and public information only. Equity is against a random hand.
// Allow for a stronger range after a raise, especially when the call would commit most of the stack.
function strategy({ equity: e, odds, facing, opening, inPosition, draw, canRaise, committed }, r) {
  if (opening) {
    // First to act from the small blind. Mix in raises instead of almost always completing.
    const raise = e >= 0.58 ? 0.78 : e >= 0.5 ? 0.52 : e >= 0.43 ? 0.26 : 0.08;
    return canRaise && r < raise ? 'raise' : 'call';
  }
  if (!facing) {
    // After a check, take more opportunities to bet. Draws can improve on the next street.
    const bluff = committed ? 0 : draw ? 0.38 : inPosition ? 0.12 : 0.05;
    const raise = e >= 0.73 ? 0.82 : e >= 0.58 ? (inPosition ? 0.55 : 0.39) : bluff;
    return canRaise && r < raise ? 'raise' : 'call';
  }
  const margin = committed ? 0.09 : inPosition ? 0.045 : 0.075;
  const edge = e - odds - margin;
  if (canRaise && (e >= 0.78 || (!committed && e >= 0.58)) && r < (e >= 0.78 ? 0.59 : 0.27)) return 'raise';
  if (canRaise && !committed && draw && edge > -0.08 && r < 0.15) return 'raise';
  // Mix close calls over a narrow band, without bluffing into an all-in.
  return r < 0.5 + edge / 0.15 ? 'call' : 'fold';
}

function cpuMove(H, rand) {
  const toCall = H.bets.you - H.bets.cpu;
  const e = equity(H.holes.cpu, H.board, rand);
  // Unmatched chips go back at the end of the street. They cannot improve the price of a call.
  const price = Math.min(Math.max(0, toCall), H.stacks.cpu);
  const odds = price ? price / (2 * (H.put.cpu + price)) : 0;
  const r = rand(1000) / 1000;
  const canRaise = H.stacks.cpu > toCall && H.stacks.you > 0;
  let act = strategy({
    equity: e, odds, canRaise,
    facing: toCall > 0,
    opening: H.street === 'preflop' && H.button === 'cpu' && !H.acted.you && H.bets.you === H.blinds[1],
    inPosition: H.button === 'cpu',
    draw: hasDraw(H.holes.cpu, H.board),
    committed: !canRaise || Math.min(H.stacks.cpu - price, H.stacks.you) <= H.put.cpu + price,
  }, r);
  if (act === 'raise' && (raiseTo(H, 'cpu') - H.bets.cpu >= H.stacks.cpu * 0.6 || (e > 0.85 && r < 0.15))) act = 'allin';
  move(H, 'cpu', act);
}

function deal(H, n) {
  const cards = H.deck.splice(0, n);
  H.board.push(...cards);
  return cards;
}

function newHand(H, rand) {
  H.hand++;
  H.button = H.hand === 1 ? (rand(2) ? 'you' : 'cpu') : OTHER[H.button];
  H.deck = shuffled(rand);
  const [a, b, c, d] = H.deck.splice(0, 4);
  H.holes = { you: [a, c], cpu: [b, d] };
  H.board = [];
  H.street = 'preflop';
  H.bets = { you: 0, cpu: 0 };
  H.put = { you: 0, cpu: 0 };
  H.acted = { you: false, cpu: false };
  H.folded = null;
  H.result = null;
  const sb = H.button;
  put(H, sb, H.blinds[0]);
  put(H, OTHER[sb], H.blinds[1]);
  H.lastRaise = H.blinds[1];
  H.toAct = sb; // heads-up: the button posts the small blind and acts first before the flop
  H.events.push({ act: 'hand', hand: H.hand, button: H.button });
}

const STREETS = { preflop: ['flop', 3], flop: ['turn', 1], turn: ['river', 1] };

// the street is over: what one player bet beyond what the other could match goes back to them
function endStreet(H) {
  const diff = H.bets.you - H.bets.cpu;
  if (diff) {
    const p = diff > 0 ? 'you' : 'cpu';
    H.stacks[p] += Math.abs(diff);
    H.put[p] -= Math.abs(diff);
  }
  H.bets = { you: 0, cpu: 0 };
}

function finish(H, winner, { showdown = false, you = null, cpu = null } = {}) {
  const pot = H.put.you + H.put.cpu;
  if (winner === 'split') {
    H.stacks.you += Math.floor(pot / 2);
    H.stacks.cpu += pot - Math.floor(pot / 2);
  } else H.stacks[winner] += pot;
  const back = winner === 'you' ? pot : winner === 'split' ? Math.floor(pot / 2) : 0;
  H.result = { winner, pot, net: back - H.put.you, showdown, you, cpu, folded: H.folded };
  if (winner === 'you') H.won++;
  H.street = 'done';
  H.toAct = null;
  H.events.push({ act: 'result', winner });
  if (H.stacks.cpu === 0) Object.assign(H, { phase: 'over', why: 'cpuOut' });
  else if (H.stacks.you === 0) Object.assign(H, { phase: 'over', why: 'youOut' });
  else H.phase = 'between';
}

// runs the CPU and the dealer until it is your move or the hand is over
function advance(H, rand) {
  for (let guard = 0; guard < 60; guard++) {
    if (H.folded) return finish(H, OTHER[H.folded]);
    if (!needs(H, 'you') && !needs(H, 'cpu')) {
      endStreet(H);
      if (H.street === 'river') {
        const sy = score([...H.holes.you, ...H.board]);
        const sc = score([...H.holes.cpu, ...H.board]);
        return finish(H, sy > sc ? 'you' : sc > sy ? 'cpu' : 'split', { showdown: true, you: handName(sy), cpu: handName(sc) });
      }
      const [street, n] = STREETS[H.street];
      H.street = street;
      H.events.push({ act: 'deal', street, cards: deal(H, n).map(cardName) });
      // both still with chips: a new round of bets, the big blind first; else the cards are dealt to the river
      const open = H.stacks.you > 0 && H.stacks.cpu > 0;
      H.acted = { you: !open, cpu: !open };
      H.lastRaise = H.blinds[1];
      H.toAct = OTHER[H.button];
      continue;
    }
    const p = needs(H, H.toAct) ? H.toAct : OTHER[H.toAct];
    if (p === 'you') {
      H.toAct = 'you';
      H.phase = 'act';
      return;
    }
    cpuMove(H, rand);
    H.toAct = 'you';
  }
  throw new Error('hold’em: the hand did not settle');
}

// ── the tables ───────────────────────────────────────────────────────────
const newId = () => crypto.randomBytes(6).toString('hex');

export class Casino {
  // progress: server/progress.js (R.casino keeps the tables; stake and payout move the Cr). rand: tests deal fixed cards
  constructor(progress, { rand = cryptoRand } = {}) {
    this.progress = progress;
    this.rand = rand;
  }

  get tables() {
    const R = this.progress.R;
    if (!R.casino || typeof R.casino !== 'object') R.casino = { double: null, holdem: null, slot: null };
    if (R.casino.slot === undefined) R.casino.slot = null; // a record from before SHIP IT
    // a HOLD'EM table saved before the BUY-IN could be chosen has no blinds: they follow from its BUY-IN (1,000 → the
    // 10/20 it was played with)
    const H = R.casino.holdem;
    if (H && typeof H === 'object' && !Array.isArray(H.blinds)) H.blinds = blindsOf(Number(H.buyIn) || DOUBLE_BET);
    return R.casino;
  }

  view() {
    const T = this.tables;
    return { double: viewDouble(T.double), holdem: viewHoldem(T.holdem), slot: viewSlot(T.slot), slotRules: slotRulesFor(T.slot), bet: DOUBLE_BET, shares: STAKE_SHARES, maxStakeMult: MAX_STAKE_MULT, minBuyIn: MIN_BUY_IN, maxBuyIn: MAX_BUY_IN, maxRounds: MAX_ROUNDS };
  }

  // a move: { game: 'double' | 'holdem' | 'slot', action, step, buyIn, bet, id, drop }. → the tables as they are now.
  // The Cr may go below 0 (a debt): a bet is taken whatever the balance is
  act(body = {}) {
    const game = body.game;
    if (game !== 'double' && game !== 'holdem' && game !== 'slot') throw new CasinoError(400, 'game: double, holdem or slot');
    const action = String(body.action || '');
    const T = this.tables;
    const cur = T[game];
    const live = cur && !cur.done;
    // a new DOUBLE UP only from a press made on no open game (no step): a press that names a step was made on a game,
    // and if that game has ended since (the same press from another page lost it), it is refused, not a new bet
    // the amount a new game starts with (DOUBLE UP's bet, HOLD'EM's BUY-IN): a whole number in the same range
    const amount = (v, name) => {
      const n = v ?? DOUBLE_BET;
      if (!Number.isInteger(n) || n < MIN_BUY_IN || n > MAX_BUY_IN) throw new CasinoError(400, `${name}: a whole number from ${MIN_BUY_IN} to ${MAX_BUY_IN}`);
      return n;
    };
    if (game === 'double' && action === 'double' && !live && body.step == null) T.double = this.startDouble(this.mayStake(amount(body.bet, 'bet')));
    else if (game === 'holdem' && action === 'start') {
      if (live) throw new CasinoError(409, 'busy');
      const buyIn = this.mayStake(amount(body.buyIn, 'buyIn'));
      this.progress.stake(buyIn);
      T.holdem = this.startHoldem(buyIn);
    } else if (game === 'slot' && action === 'start') {
      if (live) throw new CasinoError(409, 'busy');
      const bet = this.mayStake(amount(body.bet, 'bet'));
      this.progress.stake(bet);
      T.slot = newSlotRun({ id: newId(), bet, rand: this.rand, now: Date.now(), mascot: body.mascot });
    } else {
      if (!live) throw new CasinoError(409, 'over');
      if (body.step !== cur.step) throw new CasinoError(409, 'changed');
      if (game === 'double') this.moveDouble(cur, action);
      else if (game === 'holdem') this.moveHoldem(cur, action);
      else this.moveSlotRun(cur, action, body);
      cur.step++;
    }
    this.progress.write(); // on disk before the page hears it
    this.progress.publish(true);
    return this.view();
  }

  // a new game's bet: refused while the balance is below 0 (409 debt: a turn that ends done clears it, progress.js
  // clearDebt) and above MAX_STAKE_MULT × the Cr held now (409 peak). → the amount
  mayStake(n) {
    const dopa = Number(this.progress.R.dopa) || 0;
    if (dopa < 0) throw new CasinoError(409, 'debt');
    const limit = Math.floor(dopa * MAX_STAKE_MULT);
    if (n > limit) throw new CasinoError(409, 'peak');
    return n;
  }

  // ── DOUBLE UP ──
  // the first DOUBLE UP: the bet is taken and the first cards are turned at once
  startDouble(bet = DOUBLE_BET) {
    this.progress.stake(bet);
    const D = { id: newId(), step: 1, bet, pot: bet, round: 0, max: maxRoundsOf(bet), phase: 'ready', dealer: -1, card: -1, done: false };
    this.flip(D);
    return D;
  }

  // the dealer's card and yours: yours higher → the pot doubles; the same rank → it stays; lower → it is lost
  flip(D) {
    const deck = shuffled(this.rand);
    D.dealer = deck[0];
    D.card = deck[1];
    const a = rankOf(D.card);
    const b = rankOf(D.dealer);
    if (a > b) {
      D.pot *= 2;
      D.round++;
      D.phase = 'won';
      this.progress.casinoRecord('doubleUp', D.round); // RECORDS: the most wins in a row (the GOAL "DOUBLE UP")
    } else if (a === b) D.phase = 'draw';
    else Object.assign(D, { phase: 'lost', lostPot: D.pot, pot: 0, done: true });
  }

  moveDouble(D, action) {
    const open = D.phase === 'won' || D.phase === 'draw';
    if (action === 'double') {
      if (!open || D.round >= (D.max || MAX_ROUNDS)) throw new CasinoError(409, 'changed');
      this.flip(D);
    } else if (action === 'collect') {
      if (!open) throw new CasinoError(409, 'changed');
      D.paid = this.progress.payout(D.pot);
      Object.assign(D, { phase: 'collected', done: true });
    } else throw new CasinoError(400, 'double up: double or collect');
  }

  // ── SHIP IT ──
  // a move on the run (server/slot.js move: a refused move changes nothing). The most PT in one spin is a record;
  // a run that ends pays what it owes and keeps its records
  moveSlotRun(S, action, body) {
    let r;
    try {
      r = moveSlot(S, action, { id: body.id, drop: body.drop }, this.rand);
    } catch (err) {
      if (err instanceof SlotError) throw new CasinoError(err.status, err.message);
      throw err;
    }
    if (r && r.total > 0) this.progress.casinoRecord('slotSpin', r.total);
    if (S.done) {
      S.paid = this.progress.payout(S.owed);
      S.endedAt = Date.now();
      this.progress.casinoRecord('slotBest', S.released);
      if (S.why === 'shipped') {
        this.progress.casinoRecord('slotShips', 1, { count: true });
        this.releaseNote(S);
      }
    }
  }

  // a run that reached v1.0: one release note line in RECORDS (records.slotNotes, the newest SLOT_NOTES first): when,
  // how long, the dealer and its favourite, the patches held at the end, the biggest spin, the bet and what came back
  releaseNote(S) {
    const R = this.progress.R;
    if (!R || !R.records) return;
    const note = {
      at: S.endedAt || Date.now(),
      secs: S.startedAt ? Math.max(0, Math.round(((S.endedAt || Date.now()) - S.startedAt) / 1000)) : 0,
      mascot: S.mascot || null,
      fav: S.fav || null,
      patches: S.patches.map((p) => [p.id, p.lv]),
      best: S.best,
      bet: S.bet,
      paid: S.paid,
    };
    const old = Array.isArray(R.records.slotNotes) ? R.records.slotNotes : [];
    R.records = { ...R.records, slotNotes: [note, ...old].slice(0, SLOT_NOTES) };
    if (typeof this.progress.changed === 'function') this.progress.changed();
  }

  // ── HOLD'EM ──
  // the table counts chips: as many as the BUY-IN's Cr, or CHIPS_MAX for a larger one (unit: the Cr one chip is worth)
  startHoldem(buyIn) {
    const chips = buyIn <= CHIPS_MAX ? buyIn : CHIPS_MAX;
    const unit = buyIn / chips;
    const H = { id: newId(), step: 1, buyIn, unit, blinds: blindsOf(chips), hand: 0, button: 'cpu', stacks: { you: chips, cpu: chips }, events: [], phase: 'act', done: false, won: 0 };
    newHand(H, this.rand);
    advance(H, this.rand);
    return H;
  }

  moveHoldem(H, action) {
    H.events = [];
    if (action === 'leave' || action === 'next') {
      if (H.phase !== 'between') throw new CasinoError(409, 'changed');
      if (action === 'leave') Object.assign(H, { phase: 'over', why: 'left' });
      else {
        newHand(H, this.rand);
        advance(H, this.rand);
      }
    } else if (['fold', 'call', 'raise', 'allin'].includes(action)) {
      if (H.phase !== 'act' || H.toAct !== 'you') throw new CasinoError(409, 'changed');
      move(H, 'you', action);
      H.toAct = 'cpu';
      advance(H, this.rand);
    } else throw new CasinoError(400, "hold'em: fold, call, raise, allin, next or leave");
    if (H.phase === 'over') {
      H.done = true;
      if (H.stacks.you > 0) H.paid = this.progress.payout(H.stacks.you * (H.unit || 1)); // chips → Cr
      if (H.why === 'cpuOut') this.progress.casinoRecord('tableClears', 1, { count: true }); // RECORDS: TABLE CLEAR
    }
  }
}

// ── what a page sees (no card it may not see yet) ────────────────────────
function viewDouble(D) {
  if (!D) return null;
  return {
    id: D.id,
    step: D.step,
    phase: D.phase,
    bet: D.bet,
    pot: D.pot,
    lostPot: D.lostPot || 0,
    round: D.round,
    max: D.max || MAX_ROUNDS,
    dealer: D.dealer >= 0 ? cardName(D.dealer) : null,
    card: D.card >= 0 ? cardName(D.card) : null,
    paid: D.paid || 0,
    done: D.done,
  };
}

// Mark one best five only after a showdown. Prefer shared cards when two selections tie.
function winningCards(H) {
  if (!H.result?.showdown || H.result.winner === 'split') return [];
  const cards = H.holes[H.result.winner].concat(H.board);
  const best = score(cards);
  for (let i = 0; i < cards.length - 1; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const five = cards.filter((_, k) => i !== k && j !== k);
      if (score(five) === best) return five.map(cardName);
    }
  }
  return [];
}

function viewHoldem(H) {
  if (!H) return null;
  const mine = H.phase === 'act' && H.toAct === 'you';
  const toCall = mine ? H.bets.cpu - H.bets.you : 0;
  const canRaise = mine && H.stacks.you > toCall && H.stacks.cpu > 0;
  const rt = canRaise ? raiseTo(H, 'you') : 0;
  const shown = H.result && H.result.showdown;
  // the page sees Cr: a large BUY-IN's chips times what one is worth (unit; 1 for most tables)
  const u = H.unit || 1;
  const cr = (n) => (u === 1 ? n : n * u);
  const r = H.result;
  return {
    id: H.id,
    step: H.step,
    phase: H.phase,
    why: H.why || null,
    hand: H.hand,
    won: H.won,
    button: H.button,
    street: H.street,
    stacks: { you: cr(H.stacks.you), cpu: cr(H.stacks.cpu) },
    bets: { you: cr(H.bets.you), cpu: cr(H.bets.cpu) },
    pot: cr(H.put.you + H.put.cpu),
    board: H.board.map(cardName),
    you: H.holes.you.map(cardName),
    yourHand: mine && H.board.length >= 3 ? handName(score(H.holes.you.concat(H.board))) : null,
    winningCards: winningCards(H),
    cpu: shown ? H.holes.cpu.map(cardName) : null,
    toCall: cr(Math.min(toCall, H.stacks.you)),
    // RAISE: the bet it makes; 0 when only ALL IN is left (the raise would take every chip) or no raise is possible
    raiseTo: canRaise && rt - H.bets.you < H.stacks.you ? cr(rt) : 0,
    allinTo: canRaise ? cr(H.bets.you + H.stacks.you) : 0,
    mine,
    result: r && u !== 1 ? { ...r, pot: cr(r.pot), net: cr(r.net) } : r,
    events: u === 1 ? H.events : (H.events || []).map((e) => ({ ...e, ...(e.amount != null ? { amount: cr(e.amount) } : {}), ...(e.to != null ? { to: cr(e.to) } : {}) })),
    buyIn: H.buyIn,
    blinds: [cr(H.blinds[0]), cr(H.blinds[1])],
    paid: H.paid || 0,
    done: H.done,
  };
}
