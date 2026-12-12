// The idle ARENA's Cr games, DOUBLE UP and HOLD'EM (server/casino.js). Moved out of scripts/server-test.js as they
// were, so that `node scripts/server-test.js --casino` can run the casino's checks alone (with SHIP IT's,
// scripts/lib/slot-checks.mjs).
//   casinoServerChecks: against the test server (/api/casino); the record must hold some Cr (the bets take them)
//   casinoUnitChecks:   server/casino.js and server/progress.js in this process (no disk: Progress without a file)

export async function casinoServerChecks({ check, request, progressNow }) {
  // the idle ARENA's Cr games (server/casino.js): the server deals, takes the bet and pays; only the balance moves
  // (the level's lifetime does not), and a move sent twice is taken once
  const casino = (body) => request('POST', '/api/casino', body);
  const card = (c) => /^[2-9TJQKA][SHDC]$/.test(c);
  const c0 = await progressNow();
  const g0 = await request('GET', '/api/casino');
  // DOUBLE UP: the first press bets 1,000 Cr and turns both cards at once
  const d1 = await casino({ game: 'double', action: 'double' });
  let D = d1.json.casino.double;
  const c1 = await progressNow();
  check(g0.status === 200 && d1.status === 200 && ['won', 'draw', 'lost'].includes(D.phase) && card(D.dealer) && card(D.card) && D.pot === (D.phase === 'won' ? 2000 : D.phase === 'draw' ? 1000 : 0) && c1.dopa === c0.dopa - 1000 && c1.lifetime === c0.lifetime,
    `DOUBLE UP: the first press takes 1,000 Cr from the balance (not from the lifetime) and turns both cards (${d1.status}, ${D.phase}, pot ${D.pot}, Cr ${c1.dopa - c0.dopa})`);
  let most = D.phase === 'won' ? D.round : 0;
  // the same press from two pages at once (while the pot is still open): taken once
  let twice = 'skipped (lost at once)';
  if (!D.done) {
    const [a, b] = await Promise.all([casino({ game: 'double', action: 'double', step: D.step }), casino({ game: 'double', action: 'double', step: D.step })]);
    twice = [a.status, b.status].sort().join();
    D = (a.status === 200 ? a : b).json.casino.double;
    if (D.phase === 'won') most = Math.max(most, D.round);
    check(twice === '200,409', `DOUBLE UP: the same press from two pages is taken once (${twice})`);
  }
  if (!D.done) {
    const c2 = await progressNow();
    const col = await casino({ game: 'double', action: 'collect', step: D.step });
    const c3 = await progressNow();
    check(col.status === 200 && c3.dopa === c2.dopa + D.pot && c3.lifetime === c0.lifetime, `DOUBLE UP: COLLECT pays the pot (${D.pot}) to the balance only (Cr +${c3.dopa - c2.dopa}, lifetime ${c3.lifetime - c0.lifetime})`);
  }
  const recs = (await progressNow()).records || {};
  check((Number(recs.doubleUp) || 0) >= most, `RECORDS: DOUBLE UP keeps the most wins in a row (${recs.doubleUp || 0}, this game ${most})`);
  // a bet of your own (like the BUY-IN): 2,500 Cr taken; a pot that large still doubles 40 times at most
  const b0 = await progressNow();
  let B = (await casino({ game: 'double', action: 'double', bet: 2500 })).json.casino.double;
  const b1 = await progressNow();
  check(B.bet === 2500 && B.pot === (B.phase === 'won' ? 5000 : B.phase === 'draw' ? 2500 : 0) && B.max === 40 && b1.dopa === b0.dopa - 2500,
    `DOUBLE UP: a bet of 2,500 Cr is taken and doubled (${B.phase}, pot ${B.pot}, max ${B.max}, Cr ${b1.dopa - b0.dopa})`);
  if (!B.done) B = (await casino({ game: 'double', action: 'collect', step: B.step })).json.casino.double;
  // HOLD'EM: a BUY-IN of 5,000: blinds 50/100; check or call to the end of a hand, then LEAVE: the stack comes back
  const h0 = await progressNow();
  let H = (await casino({ game: 'holdem', action: 'start', buyIn: 5000 })).json.casino.holdem;
  const sat = await progressNow();
  let chipsOk = H.stacks.you + H.stacks.cpu + H.pot === 10000 && H.blinds.join() === '50,100' && H.you.length === 2 && H.cpu === null;
  for (let i = 0; i < 12 && H.phase === 'act'; i++) {
    H = (await casino({ game: 'holdem', action: 'call', step: H.step })).json.casino.holdem;
    if (H.phase === 'act') chipsOk = chipsOk && H.stacks.you + H.stacks.cpu + H.pot === 10000 && H.cpu === null;
  }
  const shown = !H.result || !H.result.showdown || (H.cpu && H.cpu.length === 2);
  let left = H;
  if (H.phase === 'between') left = (await casino({ game: 'holdem', action: 'leave', step: H.step })).json.casino.holdem;
  const h1 = await progressNow();
  check(sat.dopa === h0.dopa - 5000 && chipsOk && shown && left.done && h1.dopa === h0.dopa - 5000 + left.paid && h1.lifetime === h0.lifetime,
    `HOLD'EM: BUY-IN 5,000 Cr, blinds 50/100; the chips add up; the dealer's cards show only at a showdown; LEAVE pays the stack (paid ${left.paid}, Cr ${h1.dopa - h0.dopa}, ${left.why})`);
  // (an unknown game: not 'slot', SHIP IT's name)
  const bads = await Promise.all([
    casino({ game: 'roulette', action: 'start' }),
    casino({ game: 'double', action: 'collect', step: 99 }),
    casino({ game: 'holdem', action: 'start', buyIn: 50 }),
    casino({ game: 'holdem', action: 'start', buyIn: 1500.5 }),
    casino({ game: 'holdem', action: 'start', buyIn: '1000' }),
    casino({ game: 'double', action: 'double', bet: 50 }),
    casino({ game: 'double', action: 'double', bet: 1e300 }),
  ]);
  check(bads.map((r) => r.status).join() === '400,409,400,400,400,400,400', `an unknown game, a BUY-IN or a bet under 100, over the largest bet the arithmetic takes (about 8e295) or not a whole number is 400; COLLECT with no pot is 409 (${bads.map((r) => r.status).join(', ')})`);
  const dopaNow = Number((await progressNow()).dopa) || 0;
  const limitNow = Math.floor(Math.max(0, dopaNow) * 2);
  const tooMuch = await casino({ game: 'double', action: 'double', bet: limitNow + 100 });
  const sharesNow = g0.json && g0.json.casino && g0.json.casino.shares;
  check(Array.isArray(sharesNow) && sharesNow.join() === '0.25,0.5,1,2' && limitNow > 0 && tooMuch.status === 409 && tooMuch.json.error === 'peak',
    `shares are 25/50/100/200% (${sharesNow && sharesNow.join()}); a bet above 2× current balance (${limitNow}) is 409 peak (${tooMuch.status} ${tooMuch.json && tooMuch.json.error})`);
}

export async function casinoUnitChecks({ check }) {
  // the poker hands, and many random tables: the chips always add up, every table ends, the Cr move by bets and payouts
  const { score, handName, cardOf, Casino: CasinoT, raiseTo, blindsOf, MAX_BUY_IN, CHIPS_MAX } = await import('../../server/casino.js');
  const { seeded } = await import('../../server/slot.js');
  const hand = (s) => handName(score(s.split(' ').map(cardOf)));
  const names = [['AS KS QS JS TS 2D 3C', 'ROYAL FLUSH'], ['AS 2S 3S 4S 5S 9D 9C', 'STRAIGHT FLUSH'], ['9S 9H 9D 9C 2S 3D 4C', 'FOUR OF A KIND'], ['9S 9H 9D 2C 2S 2D 4C', 'FULL HOUSE'], ['AS 9S 7S 4S 2S 3D 4C', 'FLUSH'], ['AS 2D 3C 4H 5S 9D KC', 'STRAIGHT'], ['9S 9H 9D 2C 5S 3D KC', 'THREE OF A KIND'], ['9S 9H 2D 2C 5S 5D KC', 'TWO PAIR'], ['9S 9H 2D 3C 5S 7D KC', 'ONE PAIR'], ['9S JH 2D 3C 5S 7D KC', 'HIGH CARD']];
  const wrong = names.filter(([s, want]) => hand(s) !== want);
  const lt = (a, b) => score(a.split(' ').map(cardOf)) < score(b.split(' ').map(cardOf));
  check(!wrong.length && lt('AS 2D 3C 4H 5S 9D KC', '2S 3D 4C 5H 6S 9D KC') && lt('9S 9H 2D 2C 5S 5D KC', '9S 9H 2D 2C 5S 5D AC') && lt('KS KH 4D 4C 2S 3D 7C', 'AS AH 2D 2C 5S 3D 7C'),
    `poker hands: names and order (A-2-3-4-5 below 2-6, kickers) ${wrong.map(([s]) => s).join(' | ')}`);
  let seed = 12345; // xorshift32: the same cards on every run
  const rand = (n) => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return Math.floor(((seed >>> 0) / 4294967296) * n);
  };
  const P = { R: { dopa: 1e9 }, stake(a) { this.R.dopa -= a; return true; }, payout(a) { this.R.dopa += a; return a; }, casinoRecord() { return []; }, write() {}, publish() {} };
  const cz = new CasinoT(P, { rand });
  const rules = cz.view();
  const blinds = { blinds: blindsOf(1000), bets: { you: 10, cpu: 20 }, put: { you: 10, cpu: 20 }, lastRaise: 20, stacks: { you: 990, cpu: 980 } };
  check(rules.bet === 1000 && rules.minBuyIn === 100 && rules.maxBuyIn === Number.MAX_VALUE / 2 ** 41 &&
    MAX_BUY_IN === rules.maxBuyIn && CHIPS_MAX === 2 ** 40 && rules.maxRounds === 40 &&
    rules.shares.join() === '0.25,0.5,1,2' && rules.maxStakeMult === 2 && blinds.blinds.join() === '10,20' &&
    raiseTo(blinds, 'you') === 60 && raiseTo({ ...blinds, stacks: { you: 990, cpu: 25 } }, 'you') === 45,
    'Cr games: default, limits, shares, blinds and pot-sized raise including a short stack');
  let openings = 0;
  let raises = 0;
  for (let seed = 100; seed < 260; seed++) {
    const table = new CasinoT(P, { rand: seeded(seed) }).startHoldem(1000);
    if (table.button !== 'cpu') continue;
    openings++;
    if (table.events.some((e) => e.who === 'cpu' && e.act === 'raise')) raises++;
  }
  check(raises > openings * 0.2 && raises < openings * 0.65,
    `HOLD'EM: the dealer mixes raises and calls from the small blind (${raises} raises in ${openings} openings, seeds 100–259)`);
  const cards = (s) => s.split(' ').map(cardOf);
  const publicHand = {
    ...blinds, buyIn: 1000, hand: 2, step: 1, phase: 'act', street: 'flop', button: 'cpu', toAct: 'you',
    board: cards('6H 9H 3D'), bets: { you: 0, cpu: 0 }, put: { you: 60, cpu: 60 },
    stacks: { you: 940, cpu: 940 }, acted: { you: false, cpu: false }, events: [], won: 0,
  };
  const reply = (hole, hidden, deck, seed) => {
    const h = JSON.parse(JSON.stringify(publicHand));
    h.holes = { cpu: cards(hole), you: cards(hidden) };
    h.deck = cards(deck);
    new CasinoT(P, { rand: seeded(seed) }).moveHoldem(h, 'call');
    return h.events.find((e) => e.who === 'cpu').act;
  };
  let bets = 0, air = 0, different = 0;
  for (let i = 0; i < 32; i++) {
    const a = reply('8H 7H', '4D 5D', '4H 6C', i);
    if (a !== reply('8H 7H', 'AS AD', 'KS QC', i)) different++;
    if (a === 'bet') bets++;
    if (reply('7C 2H', '4D 5D', '4H 6C', i) === 'bet') air++;
  }
  check(!different && bets > air, `HOLD'EM: changing hidden cards changes no decision. Bets with a draw ${bets}/32, with 7-2 offsuit ${air}/32`);
  const test = new CasinoT({ R: { casino: { holdem: { ...publicHand, holes: { cpu: cards('8H 7H'), you: cards('AS AD') } } } } });
  const openHand = test.view().holdem;
  const tHand = test.tables.holdem;
  Object.assign(tHand, { phase: 'between', result: { winner: 'you', showdown: false, folded: 'cpu' } });
  const mucked = test.view().holdem;
  Object.assign(tHand, { board: cards('6H 9H 3D TH KS'), result: { winner: 'cpu', showdown: true } });
  const show = test.view().holdem;
  check(!openHand.cpu && openHand.yourHand === 'ONE PAIR' && !openHand.winningCards.length && !mucked.cpu && !mucked.winningCards.length &&
    show.cpu.join() === '8H,7H' && show.winningCards.sort().join() === '6H,7H,8H,9H,TH',
    'HOLD\'EM: show the current hand from public cards and your pair, never reveal a fold, mark only the winning five at showdown');
  Object.assign(tHand, { board: cards('TS JS QS KS AS'), holes: { cpu: cards('3D 3H'), you: cards('2S 2H') }, result: { winner: 'split', showdown: true } });
  const split = test.view().holdem;
  check(split.cpu.join() === '3D,3H' && !split.winningCards.length && !split.yourHand,
    "HOLD'EM: a split reveals the hands at showdown without marking a winner");
  const acts = ['fold', 'call', 'call', 'raise', 'allin'];
  let bad = 0;
  for (let tbl = 0; tbl < 25; tbl++) {
    const before = P.R.dopa;
    const buyIn = [100, 1000, 12345, 100000][tbl % 4];
    let v = cz.act({ game: 'holdem', action: 'start', buyIn }).holdem;
    for (let i = 0; i < 3000 && !v.done; i++) {
      if (v.phase === 'act' && v.stacks.you + v.stacks.cpu + v.pot !== buyIn * 2) bad++;
      v = cz.act({ game: 'holdem', action: v.phase === 'between' ? (i > 400 ? 'leave' : 'next') : acts[rand(acts.length)], step: v.step }).holdem;
    }
    if (!v.done || P.R.dopa - before !== v.paid - buyIn) bad++;
  }
  check(!bad, `HOLD'EM: 25 random tables (BUY-IN 100 to 100,000) end with the chips adding up and the Cr matching (${bad} wrong)`);
  // a balance of Qa / Qi (past 2^53): HOLD'EM plays it in chips worth buyIn / 2^40 Cr each; DOUBLE UP doubles exactly
  let bigBad = 0;
  for (let tbl = 0; tbl < 6; tbl++) {
    const buyIn = [1.22e17, 1e18, 3e21][tbl % 3];
    const near = (a, b) => Math.abs(a - b) <= buyIn * 1e-9; // Cr this large move in steps of 16 and more
    P.R.dopa = buyIn * 10;
    const before = P.R.dopa;
    let v = cz.act({ game: 'holdem', action: 'start', buyIn }).holdem;
    for (let i = 0; i < 3000 && !v.done; i++) {
      if (v.phase === 'act' && !near(v.stacks.you + v.stacks.cpu + v.pot, buyIn * 2)) bigBad++;
      v = cz.act({ game: 'holdem', action: v.phase === 'between' ? (i > 400 ? 'leave' : 'next') : acts[rand(acts.length)], step: v.step }).holdem;
    }
    if (!v.done || !near(P.R.dopa - before, v.paid - buyIn)) bigBad++;
  }
  P.R.dopa = 1e20;
  const H17 = cz.tables.holdem;
  let big = cz.act({ game: 'double', action: 'double', bet: 1e18 }).double;
  const bigOk = big.max === 40 && (big.phase !== 'won' || big.pot === 2e18) && big.bet === 1e18;
  if (!big.done) big = cz.act({ game: 'double', action: 'collect', step: big.step }).double;
  check(!bigBad && bigOk && H17 && H17.unit > 1, `Qa and Qi: HOLD'EM tables of 122Qa, 1Qi and 3e21 Cr add up and pay back (${bigBad} wrong, a chip = ${H17 && H17.unit} Cr); DOUBLE UP with 1e18 Cr doubles exactly, 40 wins at most (${big.phase}, pot ${big.pot})`);
  // DOUBLE UP over many games: a win and a loss are equally likely (on average the Cr stay about where they were)
  let spent = 0;
  let back = 0;
  for (let g = 0; g < 4000; g++) {
    const v = cz.act({ game: 'double', action: 'double' }).double;
    spent += 1000;
    if (!v.done) back += cz.act({ game: 'double', action: 'collect', step: v.step }).double.paid;
  }
  check(Math.abs(back / spent - 1) < 0.08, `DOUBLE UP: one flip then COLLECT pays back about what was bet (${(back / spent).toFixed(3)})`);
  // the same DOUBLE UP press twice on one open game, where the first one loses: the second is refused (no new bet)
  let lostOnce = 0;
  let extra = 0;
  for (let g = 0; g < 200; g++) {
    const v = cz.act({ game: 'double', action: 'double' }).double;
    if (v.done) continue;
    const before = P.R.dopa;
    const a = cz.act({ game: 'double', action: 'double', step: v.step }).double;
    if (a.phase !== 'lost') {
      cz.act({ game: 'double', action: 'collect', step: a.step });
      continue;
    }
    lostOnce++;
    try {
      cz.act({ game: 'double', action: 'double', step: v.step });
      extra++;
    } catch (err) {
      if (err.status !== 409) extra++;
    }
    if (P.R.dopa !== before) extra++;
  }
  check(lostOnce > 0 && !extra, `DOUBLE UP: a second press on a game the first press lost is refused, not a new bet (${lostOnce} lost, ${extra} wrong)`);
  // a HOLD'EM table saved before the BUY-IN could be chosen (no blinds): it shows and plays on with 10/20
  const PO = { R: { dopa: 1000 }, stake(a) { this.R.dopa -= a; return true; }, payout(a) { this.R.dopa += a; return a; }, casinoRecord() { return []; }, write() {}, publish() {} };
  new CasinoT(PO, { rand }).act({ game: 'holdem', action: 'start', buyIn: 1000 });
  delete PO.R.casino.holdem.blinds;
  let oldShown = 'none';
  try {
    const co = new CasinoT(PO, { rand });
    const ov = co.view().holdem;
    oldShown = JSON.stringify(ov.blinds);
    if (ov.phase === 'act') co.act({ game: 'holdem', action: 'call', step: ov.step });
  } catch (err) {
    oldShown = `error: ${err.message}`;
  }
  check(oldShown === '[10,20]', `HOLD'EM: a table saved without blinds shows and plays with the blinds of its BUY-IN (${oldShown})`);
  // with the real record: a bet larger than the balance makes a debt; the records and the GOAL "DOUBLE UP"
  const { Progress: ProgressT } = await import('../../server/progress.js');
  const PR = new ProgressT({});
  PR.R.dopa = 500;
  PR.R.records = { peakCr: 200000 }; // peakCr no longer raises the bet cap: 2× current balance (1,000 Cr) applies
  const cr = new CasinoT(PR, { rand });
  const refused = (body) => {
    try {
      cr.act(body);
      return 'taken';
    } catch (e) {
      return `${e.status} ${e.message}`;
    }
  };
  const overPeak = refused({ game: 'double', action: 'double', bet: 1001 });
  const debtTable = cr.act({ game: 'holdem', action: 'start', buyIn: 1000 }).holdem;
  const debt = PR.R.dopa;
  const inDebt = refused({ game: 'double', action: 'double', bet: 100 });
  const life = PR.R.lifetime;
  const reached = PR.casinoRecord('doubleUp', 5);
  const reward = PR.R.dopa - debt;
  PR.casinoRecord('doubleUp', 3);
  PR.casinoRecord('tableClears', 1, { count: true });
  PR.casinoRecord('tableClears', 1, { count: true });
  check(debtTable && debt === -500 && reached.length === 1 && reached[0].id === 'doubleUp' && reached[0].step === 1 && reward > 0 && PR.R.goals.doubleUp === 1 && PR.R.records.doubleUp === 5 && PR.R.records.tableClears === 2 && PR.R.lifetime === life + reward,
    `debt: BUY-IN 1,000 (200%) with 500 Cr leaves ${debt} Cr; 5 wins in a row reach the GOAL "DOUBLE UP" step 1 (+${reward} Cr); RECORDS keep the best (${PR.R.records.doubleUp}) and count TABLE CLEAR (${PR.R.records.tableClears})`);
  check(overPeak === '409 peak' && inDebt === '409 debt', `a bet above 2× current balance is refused (${overPeak}); while in debt no game starts (${inDebt})`);
  // a turn that ends done clears the debt: the balance becomes what that turn earned (its reward stays); a turn that
  // did not end done does not
  PR.R.dopa = -5000;
  PR.earned.set('turn-a', 1200);
  PR.turnEnded({ events: [], tokOut: 0, tools: 0 }, { id: 'turn-x', outcome: 'error' });
  const afterFail = PR.R.dopa;
  PR.turnEnded({ events: [], tokOut: 0, tools: 0 }, { id: 'turn-a', outcome: 'ok' });
  const cleared = PR.view().debtClear || {};
  PR.R.dopa = 300;
  PR.turnEnded({ events: [], tokOut: 0, tools: 0 }, { id: 'turn-b', outcome: 'ok' });
  check(afterFail === -5000 && cleared.debt === 5000 && cleared.kept === 1200 && PR.R.dopa === 300 && PR.view().debtClear.at === cleared.at,
    `a finished turn clears a debt of 5,000 Cr and keeps its 1,200 Cr reward; a failed turn does not; with no debt nothing changes (${afterFail} → ${JSON.stringify(cleared)})`);
  // the most Cr ever held grows with the balance (add, payout), never with a bet
  const P2 = new ProgressT({});
  P2.add(1000);
  P2.stake(400);
  P2.payout(2000);
  check(P2.peak() === 2600 && P2.view().records.peakCr === 2600, `the most Cr ever held follows the balance up, not down (${P2.peak()})`);
}
