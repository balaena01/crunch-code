// SHIP IT, the idle ARENA's slot game (server/slot.js, server/casino.js game 'slot'; docs/internal/slot.md).
//   slotUnitChecks:   the rules in this process — patterns on set boards, the pay formula, BUG, luck, DEBUGGER, the
//                     patches, the shop, the quota and the return of the bet, the same seed → the same run, and a
//                     run through server/casino.js (the bet, the pay, the records, a refused move, a reload)
//   slotServerChecks: against the test server (/api/casino { game: 'slot' }); the record must hold some Cr.
//                     restart(): stop and start the test server (a run is kept in progress.json); optional

// a board written as 15 letters, row by row (spaces are ignored): S ; · B {} · C COFFEE · T STAR · P CHIP · K CROWN ·
// R ROCKET
const LETTERS = 'SBCTPKR';
const board = (s) => s.replace(/\s+/g, '').split('').map((ch) => LETTERS.indexOf(ch));

// a rand that returns the numbers given, in order (each must be below its n)
function queued(list) {
  const q = list.slice();
  return (n) => {
    if (!q.length) throw new Error('queued rand: out of numbers');
    const v = q.shift();
    if (!(v >= 0 && v < n)) throw new Error(`queued rand: ${v} is not below ${n}`);
    return v;
  };
}
// the draws of one spin (server/slot.js spin) for a board, BUGs on the cells given, and the luck draws
// (the default weights: S 0–20, B 21–41, C 42–57, T 58–71, P 72–83, K 84–93, R 94–99)
const PICK = [0, 21, 42, 58, 72, 84, 94];
const spinDraws = (grid, bugs = [], luck = [99]) => [...grid.map((s) => PICK[s]), ...grid.map((_, i) => (bugs.includes(i) ? 0 : 999999)), ...luck];

export async function slotUnitChecks({ check }) {
  const S = await import('../../server/slot.js');
  const { buildOf, scoreOf, patternsOf, spin, seeded, newRun, move, offersOf, owedOf, overBonusOf, viewRun, QUOTAS, RETURNS, PRICES, TICKETS, SLOTS, PATCH } = S;
  const B0 = buildOf([]);
  const kinds = (grid) => patternsOf(grid).map((p) => `${p.kind}:${LETTERS[p.sym]}`).sort().join(' ');
  const none = new Set();

  // ── the patterns on set boards (worked out by hand) ──
  const base = board('SBCTP KRSBC TPKRS'); // no pattern at all
  const line5 = board('SBCTP TTTTT TPKRS');
  const line4 = board('SBCTP CCCCK TPKRS');
  const vee = board('KBCTK SKSKC TPKRS');
  const line3 = board('SBCTP CCCKR TPKRS');
  const full = board('SSSSS SSSSS SSSSS');
  // Reel timing describes a settled result. It must never change the grid or turn a blocked pattern into a reach.
  const { spinSeconds, reachOf, TIMING } = await import('../../web/js/slot-timing.js');
  const paid = spin(B0, 1, queued(spinDraws(line5)));
  const blocked = spin(B0, 1, queued(spinDraws(line5, [7])));
  const vertical = { pays: [{ cells: [4, 9, 14], pt: 10 }] };
  const snapshot = JSON.stringify(paid);
  check(reachOf(paid) && !reachOf(blocked) && !reachOf(vertical) &&
    Math.abs(spinSeconds(paid) - spinSeconds(blocked) - TIMING.reach) < 1e-9 && JSON.stringify(paid) === snapshot,
    'SHIP IT timing: only a scoring pattern across the last reel gets a pause, and playback leaves the result alone');
  const samples = [
    ['none', base, '', 0],
    ['LINE 5 of STAR (no LINE 3 / LINE 4 inside it)', line5, 'line5:T', 4 * 80],
    ['LINE 4 of COFFEE (the longest run only)', line4, 'line4:C', 3 * 30],
    ['V of CROWN with the two DIAGONALs inside it', vee, 'diag:K diag:K v:K', 6 * 60 + 2 * 6 * 10],
    ['LINE 3 of COFFEE', line3, 'line3:C', 3 * 10],
    ['FULL BOARD: 29 patterns', full, null, 2 * (3 * 80 + 5 * 10 + 6 * 10 + 8 * 25 + 60 + 60 + 4 * 60 + 300)],
  ];
  const wrong = samples.filter(([, g, want, pt]) => (want !== null && kinds(g) !== want) || scoreOf(g, none, B0).total !== pt);
  check(!wrong.length && patternsOf(full).length === 29,
    `SHIP IT patterns: ${samples.map(([n]) => n).join(' · ')} ${wrong.map(([n, g]) => `| WRONG ${n}: ${kinds(g)} = ${scoreOf(g, none, B0).total}`).join(' ')}`);

  // ── BUG and the pay formula ──
  const bugged = scoreOf(line5, new Set([7]), B0);
  check(bugged.total === 0 && bugged.pays.length === 1 && bugged.pays[0].bug === true && bugged.pays[0].pt === 0,
    `SHIP IT BUG: a pattern on a cell with a BUG pays 0 and says so (${JSON.stringify(bugged.pays.map((p) => [p.kind, p.pt, p.bug]))})`);
  const strong = buildOf([{ id: 'espresso', lv: 1 }, { id: 'ultrawide', lv: 1 }, { id: 'greenBuild', lv: 1 }]);
  const lint2 = buildOf([{ id: 'linter', lv: 2 }]);
  const ci1 = buildOf([], 1);
  const ci3 = buildOf([], 3);
  const formula = [
    ['COFFEE 3 × (1+2) · LINE 4 30 × (1+2) · all × 2', scoreOf(line4, none, strong).total, 3 * 3 * 30 * 3 * 2],
    ['LINTER Lv2: ; and {} values + 2 (STAR unchanged)', scoreOf(line5, none, lint2).total, 320],
    ['CI +0.25: STAR LINE 5', scoreOf(line5, none, ci1).total, 400],
    ['CI +0.75: STAR LINE 5', scoreOf(line5, none, ci3).total, 560],
    ['CI +0.25: COFFEE LINE 3 = 37.5 → 38 (whole PT)', scoreOf(line3, none, ci1).total, 38],
  ];
  const fBad = formula.filter(([, got, want]) => got !== want);
  // each pattern keeps the numbers it was multiplied with (the page writes the formula from them)
  const fs4 = scoreOf(line4, none, strong).pays[0].f;
  const fci = scoreOf(line3, none, ci1).pays[0].f;
  check(!fBad.length && lint2.symAdd[0] === 2 && lint2.symAdd[1] === 2 && JSON.stringify(fs4) === '[3,3,30,3,2]' && JSON.stringify(fci) === '[3,1,10,1.25,1]',
    `SHIP IT pay formula: ${formula.map(([n, got]) => `${n} = ${got}`).join(' · ')}; the numbers kept with a pattern: ${JSON.stringify(fs4)}, ${JSON.stringify(fci)}`);

  // ── the patches' numbers ──
  const ts1 = buildOf([{ id: 'testSuite', lv: 1 }]);
  const ts2 = buildOf([{ id: 'testSuite', lv: 2 }]);
  const scope = buildOf([{ id: 'scopeCut', lv: 3 }]);
  const misc = buildOf([{ id: 'overtime', lv: 2 }, { id: 'pairProgramming', lv: 1 }, { id: 'rubberDuck', lv: 2 }, { id: 'debugger', lv: 1 }, { id: 'pixelArt', lv: 1 }, { id: 'ciPipeline', lv: 2 }]);
  const near = (a, b) => Math.abs(a - b) < 1e-12;
  check(near(S.bugRateOf(4, ts1), 0.02) && near(S.bugRateOf(4, ts2), 0.005) && near(S.bugRateOf(1, B0), 0.02) && scope.weights[1] === 0 && scope.luck === 30 && misc.spins === 7 && misc.luck === 120 && misc.debug === 1 && misc.patMul.block === 4 && misc.patMul.zigzag === 4 && misc.ciStep === 2 && PATCH.testSuite.rarity === 'common' && PRICES.common === 3 && PRICES.rare === 4 && PRICES.epic === 6,
    `SHIP IT patches: TEST SUITE cuts the BUG chance by 75 % a level (sprint 4: 8 % → ${S.bugRateOf(4, ts1)} → ${S.bugRateOf(4, ts2)}); SCOPE CUT takes {} off the board, adds 30 % luck and has no levels; OVERTIME, luck, DEBUGGER, PIXEL ART +3, CI PIPELINE add up per level`);

  // ── luck and DEBUGGER, with set draws ──
  const nearly = board('SBCTP TTTTC TPKRS'); // LINE 4 of STAR; cell 9 next to STARs
  const duck = buildOf([{ id: 'rubberDuck', lv: 1 }]);
  const lucky = spin(duck, 1, queued(spinDraws(nearly, [], [0, 9])));
  const flat = spin(duck, 1, queued(spinDraws(nearly, [], [0, 14])));
  const noLuck = spin(B0, 1, queued(spinDraws(nearly, [], [0])));
  check(JSON.stringify(lucky.luck) === '[{"cell":9,"from":2,"to":3}]' && lucky.total === 320 && lucky.rolled[9] === 2 && lucky.grid[9] === 3 && flat.luck.length === 0 && flat.total === 120 && flat.grid[14] === 0 && noLuck.luck.length === 0 && noLuck.total === 120,
    `SHIP IT luck: the cell drawn takes the neighbour symbol that adds the most PT (COFFEE → STAR makes LINE 5: ${lucky.total} PT); a cell where nothing adds PT stays (${flat.total}); 0 % luck never moves a cell`);
  const dbg1 = spin(buildOf([{ id: 'debugger', lv: 1 }]), 1, queued(spinDraws(line5, [0, 7])));
  const dbg2 = spin(buildOf([{ id: 'debugger', lv: 2 }]), 1, queued(spinDraws(line5, [0, 7])));
  const noDbg = spin(B0, 1, queued(spinDraws(line5, [0, 7])));
  check(JSON.stringify(dbg1.fixed) === '[7]' && JSON.stringify(dbg1.bugs) === '[0,7]' && dbg1.total === 320 && JSON.stringify(dbg2.fixed) === '[7]' && noDbg.total === 0 && noDbg.fixed.length === 0,
    `SHIP IT DEBUGGER: it fixes the BUG that stops the most PT (cell 7 under the LINE 5, not cell 0) and leaves a BUG that stops nothing (${JSON.stringify({ lv1: dbg1.fixed, lv2: dbg2.fixed, pt: dbg1.total, without: noDbg.total })})`);

  // ── settling ──
  const owed = [0, 1, 2, 3, 4].map((k) => owedOf(1000, k));
  const bonus = [[200, 200], [249, 200], [250, 200], [349, 200], [400, 200], [5000, 200]].map(([pt, q]) => overBonusOf(pt, q));
  check(owed.join() === '0,500,1000,2000,4000' && bonus.join() === '0,0,1,2,3,3' && QUOTAS.join() === '210,860,2300,5600' && RETURNS.join() === '0,0.5,1,2,4',
    `SHIP IT settling: a bet of 1,000 comes back as ${owed.join(' / ')} for 0–4 releases; TICKET for going over the quota: ${bonus.join(', ')} (one per quarter, 3 at most); quotas ${QUOTAS.join(' / ')}`);

  // ── the same seed → the same run ──
  const playAll = (seed) => {
    const rand = seeded(seed);
    const R = newRun({ id: 'x', bet: 1000, rand });
    move(R, 'pick', { id: R.offers[0] }, rand);
    for (let i = 0; i < 400 && !R.done; i++) {
      if (R.phase === 'spin') move(R, 'spin', {}, rand);
      else {
        const id = (R.offers || []).find((o) => PRICES[PATCH[o].rarity] <= R.tickets && (R.patches.length < SLOTS || R.patches.some((p) => p.id === o)));
        if (id) move(R, 'buy', { id }, rand);
        else move(R, 'next', {}, rand);
      }
    }
    return R;
  };
  const a = playAll(42);
  const b = playAll(42);
  const c = playAll(43);
  check(a.done && JSON.stringify(a) === JSON.stringify(b) && JSON.stringify(a) !== JSON.stringify(c) && a.owed === owedOf(1000, a.released),
    `SHIP IT seeds: two runs with seed 42 are the same move for move (${a.why}, ${a.released} releases, owed ${a.owed}); seed 43 is another run`);

  // ── one run, step by step (server/slot.js move) ──
  const rand = seeded(7);
  const R = newRun({ id: 'r', bet: 1000, rand });
  const kickoffOk = R.phase === 'kickoff' && R.offers.length === 3 && new Set(R.offers).size === 3 && R.offers.every((id) => PATCH[id].rarity === 'common') && R.tickets === TICKETS.start;
  move(R, 'pick', { id: R.offers[0] }, rand);
  for (let i = 0; i < 5; i++) move(R, 'spin', {}, rand);
  const shopOk = R.phase === 'shop' && R.round === 1 && R.tickets === TICKETS.start + TICKETS.round && R.offers.length === 3 && R.spin === 5;
  const refusal = (action, body) => {
    const before = JSON.stringify(R);
    try {
      move(R, action, body, rand);
      return 'taken';
    } catch (e) {
      return `${e.status} ${e.message}${JSON.stringify(R) === before ? '' : ' (CHANGED the run)'}`;
    }
  };
  const notOffered = Object.keys(PATCH).find((id) => !R.offers.includes(id));
  const refusals = [refusal('spin', {}), refusal('buy', { id: 'nope' }), refusal('buy', { id: notOffered }), refusal('pick', { id: R.offers[0] }), refusal('fly', {})];
  const keep = R.tickets;
  R.tickets = 0;
  const poor = refusal('buy', { id: R.offers[0] });
  R.tickets = keep;
  // every slot full: a new patch needs one taken off (that gives back a TICKET); a patch held goes up a level
  const offer = R.offers[0];
  R.patches = Object.keys(PATCH).filter((id) => !R.offers.includes(id) && !PATCH[id].unique).slice(0, SLOTS).map((id) => ({ id, lv: 1 }));
  const fullRefused = refusal('buy', { id: offer });
  const dropId = R.patches[0].id;
  R.tickets = PRICES[PATCH[offer].rarity] - TICKETS.drop;
  move(R, 'buy', { id: offer, drop: dropId }, rand);
  const swapOk = R.patches.length === SLOTS && !R.patches.some((p) => p.id === dropId) && R.patches.some((p) => p.id === offer) && R.tickets === 0 && !R.offers.includes(offer);
  R.offers = [R.patches[1].id];
  R.tickets = 10;
  move(R, 'buy', { id: R.patches[1].id }, rand);
  const levelOk = R.patches.length === SLOTS && R.patches[1].lv === 2 && R.tickets === 10 - PRICES[PATCH[R.patches[1].id].rarity];
  const t0 = R.tickets;
  move(R, 'reroll', {}, rand);
  const rerollOk = R.tickets === t0 - TICKETS.reroll && R.offers.length === 3;
  move(R, 'next', {}, rand);
  const nextOk = R.phase === 'spin' && R.round === 2 && R.spin === 0 && R.offers === null;
  check(kickoffOk && shopOk && nextOk && swapOk && levelOk && rerollOk && refusals.join() === '409 changed,400 buy: a patch id,409 changed,409 changed,400 slot: pick, spin, buy, reroll, next or leave' && poor === '409 tickets' && fullRefused === '409 full',
    `SHIP IT run: kickoff shows 3 COMMON patches; 5 spins end a round (TICKET +2, a shop of 3); refused moves change nothing (${refusals.join(' | ')} | ${poor} | ${fullRefused}); with every slot full a patch is taken off (TICKET back), a patch held goes up a level, REROLL costs a TICKET, NEXT starts round 2`);
  // a unique patch held is never shown again
  const shown = new Set();
  const r2 = seeded(11);
  for (let i = 0; i < 400; i++) offersOf(r2, [{ id: 'scopeCut', lv: 1 }]).forEach((id) => shown.add(id));
  const share = { common: 0, rare: 0, epic: 0 };
  for (let i = 0; i < 2000; i++) offersOf(r2, []).forEach((id) => share[PATCH[id].rarity]++);
  const n = share.common + share.rare + share.epic;
  check(!shown.has('scopeCut') && shown.has('greenBuild') && Math.abs(share.common / n - 0.6) < 0.04 && Math.abs(share.rare / n - 0.3) < 0.04,
    `SHIP IT shop: SCOPE CUT held is not shown again; the shop shows COMMON ${Math.round((share.common / n) * 100)} %, RARE ${Math.round((share.rare / n) * 100)} %, EPIC ${Math.round((share.epic / n) * 100)} % (60 / 30 / 10)`);

  // ── the deadline: a release, a quota missed, v1.0 (the last spin's board set: no pattern, 0 PT) ──
  const atDeadline = (sprint, pt, released) => Object.assign(newRun({ id: 'd', bet: 1000, rand: seeded(1) }), { phase: 'spin', sprint, round: 3, spin: 4, spins: 5, pt, released, offers: null, patches: [] });
  const zero = () => queued(spinDraws(base, [], [99, ...Array(9).fill(0)]));
  const rel = atDeadline(1, 263, 0);
  const tk = rel.tickets;
  move(rel, 'spin', {}, zero());
  const relOk = rel.phase === 'shop' && rel.released === 1 && rel.release.version === 'v0.1' && rel.release.bonus === 1 && rel.tickets === tk + TICKETS.round + TICKETS.release + 1;
  rel.offers = [];
  move(rel, 'next', {}, zero());
  const sprint2 = rel.sprint === 2 && rel.round === 1 && rel.pt === 0 && rel.release === null;
  const miss = atDeadline(2, 859, 1);
  move(miss, 'spin', {}, zero());
  const ship = atDeadline(4, 5600, 3);
  move(ship, 'spin', {}, zero());
  const left = atDeadline(3, 0, 2);
  left.phase = 'shop';
  move(left, 'leave', {}, zero());
  check(relOk && sprint2 && miss.done && miss.why === 'missed' && miss.owed === 500 && miss.release.missed === true && ship.done && ship.why === 'shipped' && ship.released === 4 && ship.owed === 4000 && left.done && left.why === 'left' && left.owed === 1000,
    `SHIP IT deadline: 263 / 210 PT releases v0.1 (TICKET +2 +2 +1) and the next sprint starts at 0 PT; 859 / 860 is a quota missed (bet × 0.5 back after 1 release: ${miss.owed}); v1.0 brings back × 4 (${ship.owed}); LEAVE after 2 releases brings back × 1 (${left.owed})`);
  // An unversioned save keeps its targets and effects through the shop and the next sprint.
  const original = atDeadline(2, 760, 1);
  delete original.rulesVersion;
  original.patches = ['stargazer', 'testSuite', 'debugger'].map((id) => ({ id, lv: 1 }));
  const current = buildOf(original.patches);
  const legacy = buildOf(original.patches, 0, null, 1);
  const oldRules = S.rulesFor(original);
  move(original, 'spin', {}, zero());
  const legacyRelease = original.phase === 'shop' && original.release.quota === 760 && original.released === 2;
  move(original, 'next', {}, zero());
  const oldSpin = move(original, 'spin', {}, queued(spinDraws(line5, [])));
  check(legacyRelease && viewRun(original).quota === 2450 && oldRules.quotas.join() === '200,760,2450,5600' &&
    oldRules.patches.find((p) => p.id === 'stargazer').fx.symMul.star === 1 && oldSpin.total === 640 &&
    scoreOf(line5, none, current).total === 1280 && current.symAdd[0] === 1 && current.symAdd[1] === 1 &&
    legacy.symAdd[0] === 0 && legacy.symAdd[1] === 0,
    'SHIP IT: old saves keep the original quotas and patches; new common patches help STAR, ; and {}');
  // what the page sees: symbol names, the quota, what LEAVE brings back now
  const V = viewRun(a);
  check(V && V.last && V.last.grid.length === 15 && typeof V.last.grid[0] === 'string' && V.quota === QUOTAS[Math.min(4, a.sprint) - 1] && V.owedNow === a.owed && viewRun(null) === null,
    `SHIP IT view: the board as symbol names, the quota, what LEAVE brings back (${V && V.last && V.last.grid.slice(0, 5).join(' ')} … quota ${V && V.quota})`);

  // ── through server/casino.js: the bet, the pay, the records, a reload, a record from before SHIP IT ──
  const { Casino: CasinoT } = await import('../../server/casino.js');
  const records = [];
  const P = { R: { dopa: 1e6 }, stake(x) { this.R.dopa -= x; return true; }, payout(x) { this.R.dopa += x; return x; }, casinoRecord(id, v, o) { records.push([id, v, !!(o && o.count)]); return []; }, write() {}, publish() {} };
  const cz = new CasinoT(P, { rand: seeded(5) });
  const d0 = P.R.dopa;
  let v = cz.act({ game: 'slot', action: 'start', bet: 2000, mascot: 'elena' }).slot;
  const tookBet = P.R.dopa === d0 - 2000 && v.phase === 'kickoff' && v.bet === 2000 && cz.view().slotRules.quotas.join() === QUOTAS.join() && v.mascot === 'elena' && v.fav === 'chip';
  const busy = (() => {
    try {
      cz.act({ game: 'slot', action: 'start', bet: 2000 });
      return 'taken';
    } catch (e) {
      return `${e.status} ${e.message}`;
    }
  })();
  const stale = (() => {
    try {
      cz.act({ game: 'slot', action: 'pick', id: v.offers[0].id, step: v.step + 5 });
      return 'taken';
    } catch (e) {
      return `${e.status} ${e.message}`;
    }
  })();
  v = cz.act({ game: 'slot', action: 'pick', id: v.offers[0].id, step: v.step }).slot;
  for (let i = 0; i < 3; i++) v = cz.act({ game: 'slot', action: 'spin', step: v.step }).slot;
  // a reload: a new Casino on the same record shows the run as it is
  const reload = JSON.stringify(new CasinoT(P, { rand: seeded(99) }).view().slot) === JSON.stringify(v);
  for (let i = 0; i < 400 && !v.done; i++) v = cz.act({ game: 'slot', action: v.phase === 'spin' ? 'spin' : 'next', step: v.step }).slot;
  const paidOk = v.done && v.paid === 2000 * RETURNS[v.released] && P.R.dopa === d0 - 2000 + v.paid;
  const recOk = records.some(([id, val]) => id === 'slotBest' && val === v.released) && records.filter(([id]) => id === 'slotSpin').every(([, val]) => val > 0) && records.some(([id]) => id === 'slotSpin') === (v.best > 0);
  const PO = { ...P, R: { dopa: 5000, casino: { double: null, holdem: null } } };
  const old = new CasinoT(PO, { rand: seeded(3) });
  const oldEmpty = old.view().slot === null;
  const oldStart = old.act({ game: 'slot', action: 'start', bet: 1000, mascot: { id: 'kujira' } }).slot;
  const oldOk = oldEmpty && oldStart.phase === 'kickoff' && oldStart.mascot === null && oldStart.fav === null;
  check(tookBet && busy === '409 busy' && stale === '409 changed' && reload && paidOk && recOk && oldOk,
    `SHIP IT in server/casino.js: START takes the bet (2,000 Cr) and keeps the dealer (elena → favourite ${v.fav}); a second START is ${busy}; a stale step is ${stale}; a reload shows the same run; the end pays bet × ${RETURNS[v.released]} (${v.why}, paid ${v.paid}); RECORDS slotBest / slotSpin; a record from before SHIP IT starts one (a dealer that is not an id: no favourite)`);
  // the real record: no new run in debt, none above 2× current balance; a run in progress plays on in debt
  const { Progress: ProgressT } = await import('../../server/progress.js');
  const PR = new ProgressT({});
  PR.R.dopa = 500;
  PR.R.records = { peakCr: 50000 };
  const cr = new CasinoT(PR, { rand: seeded(8) });
  const tryAct = (body) => {
    try {
      return cr.act(body);
    } catch (e) {
      return `${e.status} ${e.message}`;
    }
  };
  const overPeak = tryAct({ game: 'slot', action: 'start', bet: 1001 });
  let run = tryAct({ game: 'slot', action: 'start', bet: 1000 }).slot;
  const debt = PR.R.dopa;
  run = tryAct({ game: 'slot', action: 'pick', id: run.offers[0].id, step: run.step }).slot;
  const plays = tryAct({ game: 'slot', action: 'spin', step: run.step });
  const life = PR.R.lifetime;
  const endedRun = tryAct({ game: 'slot', action: 'leave', step: plays.slot.step });
  const inDebt = tryAct({ game: 'slot', action: 'start', bet: 100 });
  check(overPeak === '409 peak' && debt === -500 && typeof plays === 'object' && endedRun.slot.done && endedRun.slot.paid === 0 && inDebt === '409 debt' && PR.R.lifetime === life,
    `SHIP IT with the real record: a bet above 2× current balance is ${overPeak}; a bet of 1,000 (200%) with 500 Cr leaves ${debt} Cr (a debt) and the run plays on; LEAVE with no release pays 0; in debt a new run is ${inDebt}; the lifetime does not move`);

  // ── the dealer's favourite symbol ──
  const { favoriteOf, FAVORITES, FAVORITE_BONUS, SYMBOLS } = S;
  const symIds = SYMBOLS.map((s) => s.id);
  const studio = ['mio', 'chara', 'chara-2', 'kaito-r', 'import-mxbt0a1', 'count-hero', 'constructor', 'toString', 'Hasownproperty'];
  const studioOk = studio.every((id) => symIds.includes(favoriteOf(id)) && favoriteOf(id) === favoriteOf(id));
  const refused = [null, '', '../kujira', '_x', 'a b', { id: 'kujira' }, 'x'.repeat(65)].map((m) => favoriteOf(m));
  const coffee = buildOf([], 0, 'coffee');
  const l4 = scoreOf(line4, none, coffee);
  const withFav = newRun({ id: 'f', bet: 1000, rand: seeded(2), mascot: 'kujira' });
  const badFav = newRun({ id: 'f', bet: 1000, rand: seeded(2), mascot: '../x' });
  // the page works it out the same way to show it before a run (web/js/slot.js favoriteOf, with the rules it gets).
  // (a Windows checkout has CRLF line ends: \r?\n, or the function is not found there)
  const fs = await import('node:fs');
  const pageSrc = fs.readFileSync(new URL('../../web/js/slot.js', import.meta.url), 'utf8');
  const m = pageSrc.match(/export function favoriteOf\(mascot, R\) \{[\s\S]*?\r?\n\}\r?\n/);
  const pageFav = m ? new Function(`return ${m[0].replace(/^export /, '')}`)() : null;
  const rulesJson = JSON.parse(JSON.stringify(S.RULES));
  const ids = ['kujira', 'elena', ...studio, '../x', '', 'x'.repeat(65)];
  const sameOnPage = !!pageFav && ids.every((id) => pageFav(id, rulesJson) === favoriteOf(id));
  check(FAVORITES.kujira === 'coffee' && FAVORITES.elena === 'chip' && FAVORITE_BONUS === 1 && favoriteOf('kujira') === 'coffee' && favoriteOf('elena') === 'chip' && studioOk && refused.every((f) => f === null) && coffee.symAdd[2] === 1 && l4.total === 4 * 30 && l4.pays[0].f[0] === 4 && withFav.fav === 'coffee' && withFav.mascot === 'kujira' && badFav.fav === null && badFav.mascot === null && viewRun(withFav).fav === 'coffee' && sameOnPage,
    `SHIP IT favourite: くじら COFFEE, エレナ CHIP, a studio character's from its id (${studio.slice(0, 4).map((id) => `${id} ${favoriteOf(id)}`).join(', ')}; constructor ${favoriteOf('constructor')}); no id, no favourite; COFFEE LINE 4 pays (3+1) × 30 = ${l4.total}; the run keeps it from START; the page's favoriteOf gives the same for ${ids.length} ids`);

  // ── v1.0: a release note in RECORDS (the newest 10), the GOALS of SHIP IT ──
  const core = await import('../../web/js/battle-core.js');
  const th = core.goalThreshold;
  check(th('slotBest', 4) === 4 && th('slotBest', 5) === Infinity && core.goalStepOf('slotBest', 4) === 4 && th('slotShips', 5) === 10 && th('slotShips', 6) === 15 && core.goalStepOf('slotShips', 12) === 5 && th('slotSpin', 1) === 300 && th('slotSpin', 6) === 20000 && core.goalStepOf('slotSpin', 299) === 0,
    `SHIP IT GOALS: BEST RELEASE v0.1–v1.0 (4 steps, none after), v1.0 SHIPPED 1/2/3/5/10 then +5, BEST SPIN 300/1,000/2,500/5,000/10,000 PT then × 2`);
  const { SLOT_NOTES } = await import('../../server/casino.js');
  const PN = new ProgressT({});
  PN.R.dopa = 1e6;
  PN.R.records = { peakCr: 1e7 };
  const cn = new CasinoT(PN, { rand: seeded(21) });
  const shipOnce = (mascot) => {
    let s = cn.act({ game: 'slot', action: 'start', bet: 1000, mascot }).slot;
    s = cn.act({ game: 'slot', action: 'pick', id: s.offers[0].id, step: s.step }).slot;
    Object.assign(PN.R.casino.slot, { sprint: 4, round: 3, spin: 4, spins: 5, pt: QUOTAS[3], released: 3 });
    return cn.act({ game: 'slot', action: 'spin', step: s.step }).slot;
  };
  const missedOne = (() => {
    let s = cn.act({ game: 'slot', action: 'start', bet: 1000, mascot: 'kujira' }).slot;
    s = cn.act({ game: 'slot', action: 'pick', id: s.offers[0].id, step: s.step }).slot;
    return cn.act({ game: 'slot', action: 'leave', step: s.step }).slot;
  })();
  const noNoteYet = !PN.R.records.slotNotes;
  const ships = [];
  for (let i = 0; i < SLOT_NOTES + 1; i++) ships.push(shipOnce('kujira'));
  ships.push(shipOnce('elena'));
  const notes = PN.R.records.slotNotes || [];
  const top = notes[0] || {};
  const noteOk = notes.length === SLOT_NOTES && top.mascot === 'elena' && top.fav === 'chip' && notes[1].fav === 'coffee' && top.bet === 1000 && top.paid === 4000 && Array.isArray(top.patches) && top.patches.length === 1 && Array.isArray(top.patches[0]) && typeof top.patches[0][0] === 'string' && top.patches[0][1] === 1 && top.best >= 0 && top.secs >= 0 && top.at > 0 && notes.every((n, i) => !i || notes[i - 1].at >= n.at);
  const goalsOk = ships.every((s) => s.why === 'shipped') && PN.R.records.slotShips === SLOT_NOTES + 2 && PN.R.goals.slotShips === 5 && PN.R.goals.slotBest === 4 && PN.R.records.slotBest === 4;
  check(missedOne.why === 'left' && noNoteYet && noteOk && goalsOk && SLOT_NOTES === 10,
    `SHIP IT release notes: a run left early writes none; ${ships.length} runs to v1.0 keep the newest ${notes.length} (dealer ${top.mascot}, favourite ${top.fav}, ${top.patches && top.patches.length} patch, BET ${top.bet} → ${top.paid} Cr); GOALS v1.0 SHIPPED step ${PN.R.goals.slotShips} (${PN.R.records.slotShips} runs), BEST RELEASE step ${PN.R.goals.slotBest}`);
}

export async function slotServerChecks({ check, request, progressNow, restart = null }) {
  const casino = (body) => request('POST', '/api/casino', body);
  const g0 = await request('GET', '/api/casino');
  const rules = g0.json && g0.json.casino && g0.json.casino.slotRules;
  check(g0.status === 200 && rules && rules.quotas.join() === '210,860,2300,5600' && rules.returns.join() === '0,0.5,1,2,4' && rules.patches.length === 15 && rules.favorites.kujira === 'coffee' && rules.favoriteBonus === 1,
    `SHIP IT API: GET /api/casino has the slot run (${g0.json && g0.json.casino && JSON.stringify(g0.json.casino.slot && g0.json.casino.slot.phase)}) and its rules (quotas, returns, 15 patches, the dealers' favourites)`);
  // START: the bet leaves the balance, not the lifetime; the dealer named is the run's
  const c0 = await progressNow();
  const s1 = await casino({ game: 'slot', action: 'start', bet: 1000, mascot: 'kujira' });
  let v = s1.json.casino && s1.json.casino.slot;
  const c1 = await progressNow();
  check(s1.status === 200 && v.phase === 'kickoff' && v.offers.length === 3 && c1.dopa === c0.dopa - 1000 && c1.lifetime === c0.lifetime && v.fav === 'coffee',
    `SHIP IT API: START takes 1,000 Cr from the balance (not the lifetime), shows 3 kickoff patches and keeps the dealer's favourite (${s1.status}, ${v && v.phase}, Cr ${c1.dopa - c0.dopa}, favourite ${v && v.fav})`);
  v = (await casino({ game: 'slot', action: 'pick', id: v.offers[0].id, step: v.step })).json.casino.slot;
  // the same SPIN from two pages at once: taken once
  const [a, b] = await Promise.all([casino({ game: 'slot', action: 'spin', step: v.step }), casino({ game: 'slot', action: 'spin', step: v.step })]);
  const twice = [a.status, b.status].sort().join();
  v = (a.status === 200 ? a : b).json.casino.slot;
  check(twice === '200,409' && v.spin === 1 && v.last && v.last.grid.length === 15, `SHIP IT API: the same SPIN from two pages is taken once (${twice}, spin ${v.spin})`);
  // the page reloads (or another page opens): GET shows the run as the last answer did
  const g1 = (await request('GET', '/api/casino')).json.casino.slot;
  let kept = JSON.stringify(g1) === JSON.stringify(v);
  // the server restarts: the run is in progress.json
  if (restart) {
    await restart();
    const g2 = (await request('GET', '/api/casino')).json.casino.slot;
    kept = kept && JSON.stringify(g2) === JSON.stringify(v);
  }
  check(kept, `SHIP IT API: a reload${restart ? ' and a server restart' : ''} show the same run (step ${v.step}, PT ${v.pt})`);
  const bads = await Promise.all([
    casino({ game: 'slot', action: 'start', bet: 1000 }),
    casino({ game: 'slot', action: 'fly', step: v.step }),
    casino({ game: 'slot', action: 'spin', step: v.step - 1 }),
    casino({ game: 'slot', action: 'buy', id: 'linter', step: v.step }),
  ]);
  check(bads.map((r) => `${r.status} ${r.json && r.json.error}`).join() === '409 busy,400 slot: pick, spin, buy, reroll, next or leave,409 changed,409 changed',
    `SHIP IT API: START on a run in progress, an unknown move, a stale step, BUY outside the shop are refused (${bads.map((r) => `${r.status} ${r.json && r.json.error}`).join(', ')})`);
  // play to the end (NEXT in every shop): the bet comes back × 0.5 / 1 / 2 / 4 for the releases; the lifetime stays
  const p0 = await progressNow();
  for (let i = 0; i < 200 && !v.done; i++) v = (await casino({ game: 'slot', action: v.phase === 'spin' ? 'spin' : 'next', step: v.step })).json.casino.slot;
  const p1 = await progressNow();
  const recs = p1.records || {};
  check(v.done && v.paid === 1000 * rules.returns[v.released] && p1.dopa === p0.dopa + v.paid && p1.lifetime === p0.lifetime && Number(recs.slotBest || 0) >= v.released && (v.best === 0 || Number(recs.slotSpin) >= v.best),
    `SHIP IT API: a run played to the end pays bet × ${rules.returns[v.released]} (${v.why}, ${v.released} releases, paid ${v.paid}); RECORDS slotBest ${recs.slotBest}, slotSpin ${recs.slotSpin}`);
  // a new run, LEAVE at once: no release, nothing back
  const l0 = await progressNow();
  let w = (await casino({ game: 'slot', action: 'start', bet: 500 })).json.casino.slot;
  w = (await casino({ game: 'slot', action: 'leave', step: w.step })).json.casino.slot;
  const l1 = await progressNow();
  const smallBet = await casino({ game: 'slot', action: 'start', bet: 50 });
  check(w.done && w.why === 'left' && w.paid === 0 && l1.dopa === l0.dopa - 500 && smallBet.status === 400,
    `SHIP IT API: LEAVE right after START brings back nothing (Cr ${l1.dopa - l0.dopa}); a bet under 100 is ${smallBet.status}`);
}
