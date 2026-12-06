// SHIP IT's balance estimate (docs/internal/slot.md, "7."): plays many runs of server/slot.js with three bots and
// prints how far they get, what the bet brings back on average, and how long a run takes. Seeds are fixed, so the
// same numbers come out every time. No server, no Cr, no network.
//
//   node scripts/slot-sim.mjs                 the table (300 runs per bot)
//   node scripts/slot-sim.mjs --runs 1000     more runs
//   node scripts/slot-sim.mjs --check         fewer runs, and exit 1 when a number leaves its range (CI)
//   node scripts/slot-sim.mjs --fav star      the dealer's favourite symbol (default coffee: くじら's, the default
//                                             mascot; `none` plays without one)
//
// The bots: none (takes the kickoff patch, never buys), random (buys something it can pay for, 8 times in 10),
// greedy (tries each patch it can pay for on the same 40 spins and buys the one that adds the most PT per TICKET;
// rerolls once when nothing helps). No bot takes a patch off to make room.
import { newRun, move, buildOf, spin, seeded, priceOf, PATCH, SLOTS, SPRINTS, RETURNS, TICKETS, VERSIONS, SYMBOLS, FAVORITES } from '../server/slot.js';

const argv = process.argv.slice(2);
const CHECK = argv.includes('--check');
const arg = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
};
const opt = (name, def) => (arg(name) ? Number(arg(name)) : def);
const RUNS = opt('--runs', CHECK ? 200 : 300);
const EVAL_SPINS = opt('--eval', 40);
const FAV_NAME = arg('--fav') || FAVORITES.kujira;
const FAV = FAV_NAME === 'none' ? null : FAV_NAME;
if (FAV && !SYMBOLS.some((s) => s.id === FAV)) {
  console.error(`--fav: one of ${SYMBOLS.map((s) => s.id).join(', ')} or none`);
  process.exit(2);
}

// seconds a player takes (docs/internal/slot.md "2."). A spin's show has the numbers of web/js/slot.js TIMING (keep
// them the same): the reels turn 0.9 s, the five columns stop 0.12 s apart (+0.15 s), a quarter second for each cell
// luck moves and each BUG DEBUGGER fixes, 0.35 s for each pattern shown (2.4 s at most), 0.2 s at the end. render: what
// the page took on top of that in a test server (measured 2026-12-06: about 0.05–0.12 s a spin). press: the player's
// own gap before the next press. The last spin of a round shows the shop 0.6 s after its show (roundEnd)
const T = { bet: 4, kickoff: 5, press: 0.6, reels: 0.9 + 4 * 0.12 + 0.15, reach: 0.5, render: 0.1, luck: 0.25, fix: 0.25, payEach: 0.35, payMax: 2.4, tail: 0.2, roundEnd: 0.6, shop: 6, buy: 2, reroll: 2, release: 2.5, settle: 4 };
// a reach (web/js/slot.js reachOf): a pattern that pays and runs from the other columns into the last one makes the
// last column turn T.reach longer
const reachOf = (r) => r.pays.some((p) => p.pt > 0 && p.cells.some((i) => i % 5 === 4) && p.cells.some((i) => i % 5 < 4));
let reaches = 0;
const spinTime = (r) => T.press + T.reels + T.render + (reachOf(r) ? T.reach : 0) + r.luck.length * T.luck + r.fixed.length * T.fix + Math.min(T.payMax, r.pays.length * T.payEach) + T.tail;
const spinSecs = []; // every spin's show (without the press), all bots

// the PT a build makes over a round, on the same spins for every build (so two builds compare fairly)
function worth(patches, ci, sprint, spins = EVAL_SPINS) {
  const B = buildOf(patches, ci, FAV);
  // CI PIPELINE keeps growing: valued as if three more round ends had passed
  const B2 = B.ciStep ? buildOf(patches, ci + B.ciStep * 3, FAV) : B;
  const rand = seeded(7919 + sprint * 31);
  let pt = 0;
  for (let k = 0; k < spins; k++) pt += spin(B2, sprint, rand).total;
  return (pt / spins) * B.spins;
}

// which offer a bot buys (null: none). full: only a patch held can be bought (it goes up a level)
function choose(bot, S, rand) {
  const full = S.patches.length >= SLOTS;
  const held = (id) => S.patches.some((p) => p.id === id);
  const can = (S.offers || []).filter((id) => priceOf(id) <= S.tickets && (!full || held(id)) && !(PATCH[id].unique && held(id)));
  if (!can.length || bot === 'none') return null;
  if (bot === 'random') return rand(10) < 8 ? can[rand(can.length)] : null;
  const sprint = S.release ? S.sprint + 1 : S.sprint;
  const base = worth(S.patches, S.ci, sprint);
  let best = null;
  let bestScore = 0;
  for (const id of can) {
    const P = held(id) ? S.patches.map((p) => (p.id === id ? { ...p, lv: p.lv + 1 } : p)) : [...S.patches, { id, lv: 1 }];
    const score = (worth(P, S.ci, sprint) - base) / priceOf(id);
    if (score > bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

function play(bot, seed) {
  const rand = seeded(seed);
  const botRand = seeded(seed ^ 0x5bd1e995);
  const S = newRun({ id: 'sim', bet: 1000, rand });
  S.fav = FAV; // (newRun takes it from the mascot; here the symbol is chosen directly)
  let time = T.bet + T.kickoff;
  // kickoff: none and random take one at random, greedy the best
  const pick = bot === 'greedy' ? S.offers.reduce((a, id) => (worth([{ id, lv: 1 }], 0, 1) > worth([{ id: a, lv: 1 }], 0, 1) ? id : a)) : S.offers[botRand(S.offers.length)];
  move(S, 'pick', { id: pick }, rand);
  let rerolled = false;
  for (let guard = 0; guard < 500 && !S.done; guard++) {
    if (S.phase === 'spin') {
      const r = move(S, 'spin', {}, rand);
      time += spinTime(r);
      spinSecs.push(spinTime(r) - T.press);
      if (reachOf(r)) reaches++;
      if (S.phase !== 'spin') time += T.roundEnd + (S.release ? T.release : 0); // the round ended
      if (S.phase === 'shop') {
        time += T.shop;
        rerolled = false;
      }
      continue;
    }
    // the shop
    const id = choose(bot, S, botRand);
    if (id) {
      move(S, 'buy', { id }, rand);
      time += T.buy;
    } else if (bot === 'greedy' && !rerolled && S.tickets >= TICKETS.reroll + 3) {
      move(S, 'reroll', {}, rand);
      rerolled = true;
      time += T.reroll;
    } else move(S, 'next', {}, rand);
  }
  return { released: S.released, time: time + T.settle, patches: S.patches, best: S.best, sprints: S.sprint };
}

function summary(bot) {
  const hist = new Array(SPRINTS + 1).fill(0);
  const times = [];
  const bought = {};
  const bests = [];
  const fourth = []; // runs that played the 4th sprint (to its end: v1.0, or its quota missed)
  for (let i = 0; i < RUNS; i++) {
    const r = play(bot, 1000 + i);
    hist[r.released]++;
    times.push(r.time);
    bests.push(r.best);
    if (r.sprints >= SPRINTS) fourth.push(r.time);
    for (const p of r.patches) bought[p.id] = (bought[p.id] || 0) + p.lv;
  }
  times.sort((a, b) => a - b);
  bests.sort((a, b) => a - b);
  fourth.sort((a, b) => a - b);
  const reach = hist.map((_, k) => hist.slice(k).reduce((a, b) => a + b, 0) / RUNS);
  const back = hist.reduce((a, n, k) => a + (n / RUNS) * RETURNS[k], 0);
  const q = (a, f) => a[Math.min(a.length - 1, Math.floor(a.length * f))];
  return { bot, reach, back, t50: q(times, 0.5) / 60, t90: q(times, 0.9) / 60, tMax: times[times.length - 1] / 60, full50: fourth.length ? q(fourth, 0.5) / 60 : 0, fullN: fourth.length, bought, bestP50: q(bests, 0.5), bestP99: q(bests, 0.99) };
}

const pct = (x) => `${Math.round(x * 100)}%`.padStart(4);
console.log(`SHIP IT estimate: ${RUNS} runs per bot, seeds 1000..${999 + RUNS}, greedy tries each patch on ${EVAL_SPINS} spins, favourite ${FAV || 'none'}`);
console.log(`bot     ${VERSIONS.map((v) => v.padStart(5)).join('')}  return  time p50 / p90 / max   biggest spin p50 / p99`);
const results = {};
for (const bot of ['none', 'random', 'greedy']) {
  const S = summary(bot);
  results[bot] = S;
  console.log(`${bot.padEnd(7)} ${S.reach.slice(1).map((x) => ` ${pct(x)}`).join('')}  ${S.back.toFixed(2).padStart(6)}  ${S.t50.toFixed(1)} / ${S.t90.toFixed(1)} / ${S.tMax.toFixed(1)} min     ${S.bestP50} / ${S.bestP99} PT`);
}
const per100 = (S) => Object.entries(S.bought).sort((a, b) => b[1] - a[1]).map(([id, n]) => [id, Math.round((n / RUNS) * 100)]);
console.log(`greedy, patch levels bought per 100 runs: ${per100(results.greedy).map(([id, n]) => `${id} ${n}`).join(', ')}`);
spinSecs.sort((a, b) => a - b);
const sq = (f) => spinSecs[Math.min(spinSecs.length - 1, Math.floor(spinSecs.length * f))].toFixed(2);
console.log(`a spin's show (web/js/slot.js TIMING, without the press): p50 ${sq(0.5)} s, p90 ${sq(0.9)} s, max ${sq(1)} s, mean ${(spinSecs.reduce((a, b) => a + b, 0) / spinSecs.length).toFixed(2)} s; a reach in ${Math.round((reaches / spinSecs.length) * 100)}% of the spins`);
console.log(`runs that played all 4 sprints: random ${results.random.fullN} (p50 ${results.random.full50.toFixed(1)} min), greedy ${results.greedy.fullN} (p50 ${results.greedy.full50.toFixed(1)} min)`);

if (CHECK) {
  const G = results.greedy;
  const Rn = results.random;
  const ranges = [
    ['greedy v0.1', G.reach[1], 0.85, 0.98],
    ['greedy v0.2', G.reach[2], 0.55, 0.8],
    ['greedy v0.3', G.reach[3], 0.15, 0.35],
    ['greedy v1.0', G.reach[4], 0.02, 0.12],
    ['greedy return', G.back, 0.95, 1.3],
    ['random return', Rn.back, 0.55, 0.9],
    ['greedy time p50 (min)', G.t50, 2.5, 4],
    ['greedy time max (min)', G.tMax, 0, 5.5],
  ];
  let bad = 0;
  for (const [name, v, lo, hi] of ranges) {
    const ok = v >= lo && v <= hi;
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${v.toFixed(3)} (${lo}–${hi})`);
  }
  // a warning only: a patch hardly ever bought, or bought far more than the others
  const ids = Object.keys(PATCH);
  for (const id of ids) {
    const n = ((G.bought[id] || 0) / RUNS) * 100;
    if (n < 2 || n > 200) console.log(`warn patch ${id}: ${n.toFixed(0)} levels per 100 greedy runs`);
  }
  if (bad) {
    console.error(`✗ SHIP IT estimate: ${bad} number(s) out of range`);
    process.exit(1);
  }
  console.log('✓ SHIP IT estimate in range');
}
