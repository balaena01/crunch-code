// The shared battle: one battle for every session at once, kept by the server (server/battle.js) and shown by
// every page (web/js/heat.js). This file is the arithmetic only: no DOM, no clock, no network. The server and the
// browser (REPLAY, the screen's labels, the BOSS DEFEAT BONUS count-up) both use it, and scripts/simulate.js runs it
// with a fake clock.
//
// What it holds (createBattle):
//   battle    the multiplier shown as ×1.00 in the HUD. It has no top: every hit adds to it
//   start     the colour stage the battle began from (the typing's stage at SEND; raised by a later SEND)
//   combo     hits in a row, each within COMBO_WINDOW seconds of the last (the HUD's big BATTLE number)
//   lanes     one per running turn: { turnId, power, mult, resumed, at }. POWER on the HUD = Σ power × mult × battle
//   state     'idle' (nothing runs) · 'live' (a turn runs somewhere) · 'after' (all stopped: it holds, then cools)
//
// Hits: every session's events count the same (a tool call 0.06 … a PARRY or a RAID member 0.4). Hits close together
// build the combo, which makes each one count a little more (up to ×1.5).
// The clock: while some session's AI is at work and nothing has come from any session for WAIT_AFTER seconds, the
// clock stops (the combo does not run out, the multiplier does not sag). While every running session waits for you
// (a BOSS, PARTY SELECT, RULES REVIEW) it runs: after QUIET seconds without a hit the multiplier sags.
// BOSS DEFEAT BONUS: when every running session starts waiting for you, the numbers of that moment are kept (held).
// Answering one of those waits brings the multiplier, the combo and the colour stage back to them (answered).
// Colour stages: ×2, ×4, ×8 each add one; from ×8 every ×3 adds one more (×24, ×72, ×216 …). No top: past
// RAINBOW MAX (6) the screen stays at 6 and the label says "+N".

export const HIT = {
  toolCall: 0.06,
  toolOk: 0.1,
  parry: 0.4,
  dodge: 0.12,
  auto: 0.12,
  raidDone: 0.4,
  orchDone: 0.25,
  win: 0.3,
  write: 0.04, // every WRITE_TOKENS tokens of the reply (thinking counts half)
  loot: 0.2, // a loot drop the page's arena threw (the page sends it)
};
export const WRITE_TOKENS = 400;
export const RANK_MULT = { S: 3, A: 2, B: 1.5, C: 1 };
export const COMBO_WINDOW = 6; // seconds between hits that still count as one combo
export const QUIET = 10; // seconds without a hit (clock running) before the multiplier starts to sag
export const SAG = 0.035; // how fast it sags then, per second
export const WAIT_AFTER = 2; // seconds with nothing from any session before the clock stops (the AI is at work)
export const HOLD = 3.2; // seconds the numbers hold after every session stopped
export const COOL = 2.2; // seconds per colour stage while cooling after that
export const MAX_COLOR = 6;

const round2 = (x) => Math.round(x * 100) / 100;
const finite = (x, d = 0) => (Number.isFinite(x) ? x : d);

// the multiplier at which the k-th colour stage is gained: 1, 2, 4, 8, 24, 72, 216, 648 …
export function threshold(k) {
  if (k <= 0) return 1;
  if (k <= 3) return 2 ** k;
  return 8 * 3 ** (k - 3);
}

// colour stages gained from a multiplier (no top)
export function gainOf(b) {
  b = Math.max(1, finite(b, 1));
  if (b < 8) return Math.floor(Math.log2(b) + 1e-12);
  return 3 + Math.floor(Math.log(b / 8) / Math.log(3) + 1e-9);
}

// one colour stage down: the multiplier keeps its place inside the stage below (measured on a log scale), so the
// stage drops by exactly one (×30 → ×10, ×10 → ×4.6). Below ×2 it becomes 1.
export function oneStageDown(b) {
  const g = gainOf(b);
  if (g <= 0) return 1;
  const lo = threshold(g);
  const hi = threshold(g + 1);
  const f = Math.max(0, Math.min(0.999999, Math.log(b / lo) / Math.log(hi / lo)));
  const plo = threshold(g - 1);
  return Math.min(lo * 0.999999, plo * (lo / plo) ** f);
}

export const stageOf = (B) => (B ? B.start + gainOf(B.battle) : 0);
export const colorOf = (stage) => Math.max(0, Math.min(MAX_COLOR, stage | 0));
export const overOf = (stage) => Math.max(0, (stage | 0) - MAX_COLOR);

export function createBattle() {
  return {
    state: 'idle',
    now: 0, // seconds, moved on by tick()
    battle: 1,
    start: 0,
    combo: 0,
    lastHit: -1e9,
    taps: 0,
    writeAcc: 0,
    lanes: {},
    last: {}, // sid → { power, mult } of the turn that ended last there (a queued turn goes on from it)
    startedAt: 0,
    endedAt: null,
    cooled: 0, // colour stages cooled since endedAt
    announced: true, // the end of this battle has been told (server/battle.js: BATTLE END)
    afterPower: 0, // POWER × MULT of the turn that ended last, shown while it holds and cools
    held: null,
    allBlocked: false, // every running session waited for you at the last tick
    peak: 1,
    maxCombo: 0,
    turns: 0,
    sessions: [],
    // this battle's records for the GOALS (metrics): sessions running at once, RAINBOW MAX held without a break,
    // stages past RAINBOW MAX, colour stages one BOSS DEFEAT BONUS brought back
    maxParallel: 0,
    rainbowSince: null,
    rainbowBest: 0,
    overBest: 0,
    bonusBest: 0,
    hits: {}, // sid → hits since the last time the page was told (the tabs light up)
    up: null, // { by, stage }: who raised the colour stage last
    broke: null, // { sid, combo }: a failed turn broke the combo
  };
}

// a turn begins somewhere: an idle battle starts from 1, one cooling down goes on from where it is
function begin(B) {
  if (B.state === 'live') return;
  if (B.state === 'idle') {
    Object.assign(B, { battle: 1, start: 0, combo: 0, lastHit: -1e9, taps: 0, writeAcc: 0, startedAt: B.now, peak: 1, maxCombo: 0, turns: 0, sessions: [], held: null, maxParallel: 0, rainbowSince: null, rainbowBest: 0, overBest: 0, bonusBest: 0 });
  }
  B.state = 'live';
  B.endedAt = null;
  B.cooled = 0;
  B.announced = true;
}

// the numbers the HUD shows. POWER: the running turns' POWER × MULT × the multiplier; while it holds and cools
// after the last turn ended, that turn's (afterPower), so the HUD does not drop to 0 the moment it ends
export function numbers(B) {
  const stage = stageOf(B);
  let power = 0;
  for (const L of Object.values(B.lanes)) power += L.power * L.mult;
  if (!power && B.state === 'after') power = B.afterPower || 0;
  return { mult: round2(B.battle), combo: B.combo, stage, color: colorOf(stage), over: overOf(stage), power: Math.round(power * B.battle) };
}

// A turn starts (sid = its session). A queued turn (queued: true) goes on from the last turn of the same session:
// its POWER and MULT, and its SCORE counts only the multiplier added while it runs (resumed). The typing's colour
// stage (stage) raises where the battle starts; a queued turn's typing does not count.
export function laneStart(B, sid, { turnId = '', power = 0, mult = 1, stage = 0, queued = false } = {}) {
  begin(B);
  const prev = B.last[sid];
  const lane = queued && prev
    ? { turnId, power: prev.power, mult: prev.mult, resumed: true, at: B.battle }
    : { turnId, power: Math.max(1, Math.round(finite(power))), mult: Math.max(1, finite(mult, 1)), resumed: false, at: B.battle };
  if (!queued) B.start = Math.max(B.start, Math.max(0, Math.min(MAX_COLOR, finite(stage) | 0)));
  B.lanes[sid] = lane;
  if (!B.sessions.includes(sid)) B.sessions.push(sid);
  B.maxParallel = Math.max(B.maxParallel || 0, Object.keys(B.lanes).length);
  watchStage(B);
  return lane;
}

// A turn ends. outcome: 'ok' · 'error' (the combo breaks) · 'aborted' (STOP: nothing changes). Returns what its
// SCORE needs: the multiplier at this moment, the lane's POWER and MULT, and for a queued turn what it added.
// When it was the last running turn, the battle holds and then cools (after).
export function laneEnd(B, sid, outcome = 'ok') {
  const lane = B.lanes[sid];
  if (!lane) return null;
  delete B.lanes[sid];
  B.last[sid] = { power: lane.power, mult: lane.mult };
  if (outcome !== 'aborted') B.turns++;
  let broke = 0;
  if (outcome === 'error' && B.combo > 0) {
    broke = B.combo;
    B.combo = 0;
    B.lastHit = -1e9;
    B.broke = { sid, combo: broke };
  }
  const n = numbers(B);
  const out = { mult: n.mult, stage: n.stage, color: n.color, over: n.over, power: lane.power, inMult: round2(lane.mult), resumed: lane.resumed, gained: round2(Math.max(0, B.battle - lane.at)), broke };
  if (!Object.keys(B.lanes).length && B.state === 'live') {
    B.state = 'after';
    B.endedAt = B.now;
    B.cooled = 0;
    B.announced = false;
    B.held = null;
    B.afterPower = lane.power * lane.mult;
  }
  return out;
}

function add(B, amount, by) {
  const before = stageOf(B);
  const next = B.battle + amount;
  if (!Number.isFinite(next)) return; // never a broken value (this is no game limit: ~9×10^15 is far away)
  B.battle = next;
  B.peak = Math.max(B.peak, B.battle);
  const after = stageOf(B);
  if (after > before) B.up = { by, stage: after };
  watchStage(B);
}

// RAINBOW MAX held without a break, and the stages past it (the GOALS)
function watchStage(B) {
  const s = stageOf(B);
  B.overBest = Math.max(B.overBest || 0, s - MAX_COLOR);
  if (s >= MAX_COLOR && B.state !== 'idle') {
    if (B.rainbowSince == null) B.rainbowSince = B.now;
    B.rainbowBest = Math.max(B.rainbowBest || 0, B.now - B.rainbowSince);
  } else B.rainbowSince = null;
}

// something went well in a session (sid); weight from HIT
export function hit(B, weight, sid = '') {
  if (B.state !== 'live' || !(weight > 0)) return false;
  B.combo = B.now - B.lastHit <= COMBO_WINDOW ? B.combo + 1 : 1;
  B.lastHit = B.now;
  B.maxCombo = Math.max(B.maxCombo, B.combo);
  if (sid) B.hits[sid] = (B.hits[sid] || 0) + 1;
  add(B, weight * Math.min(1.5, 1 + B.combo / 40), sid);
  return true;
}

// your taps on a page's arena: each counts a little less than the one before in this battle, and a tap keeps the
// combo alive without building it (tapping helps, but cannot carry the screen to the top alone)
export function tap(B, crit = false) {
  if (B.state !== 'live') return false;
  B.taps++;
  if (B.now - B.lastHit <= COMBO_WINDOW) B.lastHit = B.now;
  add(B, (crit ? 0.07 : 0.02) / (1 + B.taps / 40), 'you');
  return true;
}

// the reply being written counts too, a little at a time (thinking counts half)
export function write(B, tokens, thinking = false, sid = '') {
  if (B.state !== 'live') return;
  B.writeAcc += finite(tokens) * (thinking ? 0.5 : 1);
  while (B.writeAcc >= WRITE_TOKENS) {
    B.writeAcc -= WRITE_TOKENS;
    hit(B, HIT.write, sid);
  }
}

// what a session event is worth (the same events count for every session)
export function eventWeight(ev) {
  switch (ev && ev.type) {
    case 'tool.call':
      return HIT.toolCall;
    case 'tool.result':
      return ev.ok !== false ? HIT.toolOk : 0;
    case 'approval.resolved':
      return ev.decision === 'deny' ? HIT.dodge : HIT.parry;
    case 'approval.auto':
      return HIT.auto;
    case 'workflow.update':
      return ev.memberId && ev.status === 'done' ? HIT.raidDone : 0;
    case 'orch.dispatch.end':
      return ev.outcome === 'done' || ev.outcome === 'ok' ? HIT.orchDone : 0;
    case 'orch.verdict':
      return ev.success ? HIT.win : 0;
    // a Swarm (server/swarm/run.js): a task done counts like a RAID member's, its files into the shared branch like
    // a worker's end, an artifact like a tool that worked
    case 'swarm.status':
      return ev.status === 'done' ? HIT.raidDone : 0;
    case 'swarm.merge':
      return HIT.orchDone;
    case 'swarm.publish':
      return HIT.toolOk;
    default:
      return 0;
  }
}

// Move the clock on by dt seconds. runs: what the server sees now ([{ sid, blocked, quiet, pending: [ids] }]).
// keep: ids being answered right now (already gone from runs, still held for answered()).
// Returns true when something the HUD shows changed (the combo ran out, a stage cooled, the battle ended).
export function tick(B, dt, runs = [], { keep = [] } = {}) {
  dt = Math.max(0, finite(dt));
  B.now += dt;
  let changed = false;
  if (B.state === 'live') {
    const working = runs.filter((r) => !r.blocked);
    const quietest = runs.length ? Math.min(...runs.map((r) => finite(r.quiet, 0))) : 0;
    const waiting = working.length > 0 && quietest >= WAIT_AFTER;
    if (waiting) B.lastHit += dt;
    else if (B.battle > 1 && B.now - B.lastHit > QUIET) {
      B.battle = Math.max(1, B.battle * (1 - SAG * dt));
      changed = true;
    }
    if (B.combo > 0 && B.now - B.lastHit > COMBO_WINDOW) {
      B.combo = 0;
      changed = true;
    }
    // BOSS DEFEAT BONUS: every running session waits for you → keep the numbers of this moment. When it happens
    // again while some numbers are still kept (another session worked in between and raised them), the kept numbers
    // become the higher of the two, from now
    const pending = runs.flatMap((r) => r.pending || []);
    const allBlocked = runs.length > 0 && working.length === 0;
    if (allBlocked && !B.held) {
      B.held = { at: B.now, battle: B.battle, combo: B.combo, start: B.start, pending: [...pending] };
      changed = true;
    } else if (allBlocked && B.held) {
      if (!B.allBlocked && B.battle >= B.held.battle) {
        Object.assign(B.held, { at: B.now, battle: B.battle, combo: Math.max(B.combo, B.held.combo), start: Math.max(B.start, B.held.start) });
        changed = true;
      }
      for (const id of pending) if (!B.held.pending.includes(id)) B.held.pending.push(id);
    }
    B.allBlocked = allBlocked;
    // what it waited for went away without an answer (STOP, a failed turn): nothing comes back
    if (B.held && !B.held.pending.some((id) => pending.includes(id) || keep.includes(id))) {
      B.held = null;
      changed = true;
    }
  } else if (B.state === 'after') {
    const age = B.now - B.endedAt;
    const due = age < HOLD ? 0 : Math.floor((age - HOLD) / COOL) + 1;
    while (B.cooled < due && B.state === 'after') {
      B.cooled++;
      changed = true;
      if (gainOf(B.battle) >= 1) B.battle = oneStageDown(B.battle);
      else if (B.start > 0) {
        B.battle = 1;
        B.start--;
      } else B.battle = 1;
      if (stageOf(B) <= 0) {
        B.state = 'idle';
        B.battle = 1;
        B.start = 0;
        B.combo = 0;
        B.held = null;
      }
    }
    if (B.combo > 0 && B.now - B.lastHit > COMBO_WINDOW) {
      B.combo = 0;
      changed = true;
    }
  }
  if (B.state !== 'idle') watchStage(B);
  else B.rainbowSince = null;
  return changed;
}

// An answer to something a session waited for (an approval id, or a gate id for PARTY SELECT / RULES REVIEW).
// When it is one the held numbers were kept for: the multiplier, the combo and the colour stage come back to them
// (never below where they are now), then the answer's own hit (weight) is added. Returns the BOSS DEFEAT BONUS
// ({ from, to, waited, sid, decision }) when something came back, else null.
export function answered(B, { id, sid = '', decision = 'allow', weight = 0 } = {}) {
  const H = B.held && B.held.pending.includes(id) ? B.held : null;
  let from = null;
  let lost = false;
  if (H) {
    from = numbers(B);
    const heldStage = H.start + gainOf(H.battle);
    lost = H.battle > B.battle * 1.05 || heldStage > from.stage || (H.combo > 1 && B.combo < H.combo);
    B.battle = Math.max(B.battle, H.battle);
    B.start = Math.max(B.start, H.start);
    B.combo = Math.max(B.combo, H.combo);
    B.lastHit = B.now; // the combo goes on from here
    B.maxCombo = Math.max(B.maxCombo, B.combo);
    B.held = null;
  }
  if (weight > 0) hit(B, weight, sid);
  if (!H || !lost) return null;
  const to = numbers(B);
  B.bonusBest = Math.max(B.bonusBest || 0, to.stage - from.stage);
  return { from, to, waited: Math.round(B.now - H.at), sid, decision };
}

// ── GOALS ────────────────────────────────────────────────────────────────
// Every goal has steps with no end: the table, then one rule for every step after it. What is measured is this
// battle's record (metrics); the server keeps the best of all battles and the steps reached (server/progress.js).
export const GOALS = [
  { id: 'battle', table: [10, 100, 1000, 10000, 100000], after: (v) => v * 10 }, // the battle's top multiplier
  { id: 'combo', table: [50, 100, 250, 500, 1000], after: (v) => v * 2 }, // its longest combo (the BATTLE number)
  { id: 'parallel', table: [2, 3, 4, 6, 8], after: (v) => v + 4 }, // sessions running at the same time
  { id: 'rainbow', table: [30, 120, 600, 1800, 3600], after: (v) => v + 3600 }, // RAINBOW MAX held, seconds
  { id: 'marathon', table: [600, 1800, 3600, 10800, 28800], after: (v) => v + 28800 }, // one battle, seconds
  { id: 'turns', table: [5, 10, 25, 50, 100], after: (v) => v * 2 }, // turns that ended in one battle
  { id: 'over', table: [1, 3, 5, 10], after: (v) => v + 5 }, // stages past RAINBOW MAX
  { id: 'bonus', table: [1, 2, 3, 4, 6], after: (v) => v + 2 }, // colour stages one BOSS DEFEAT BONUS brought back
  // DOUBLE UP (the idle ARENA's game, server/casino.js): wins in a row. Not a battle record: the game sends it
  // (server/progress.js casinoRecord)
  { id: 'doubleUp', table: [5, 7, 10, 15], after: (v) => v + 5 },
  // SHIP IT (the idle ARENA's slot game, server/casino.js), sent the same way: the most releases in one run (4 is v1.0:
  // no step after it), the runs that reached v1.0, the most PT in one spin. From scripts/slot-sim.mjs (2026-12-06,
  // くじら's COFFEE): a greedy player releases v0.1 in 96 % of its runs, v0.2 73 %, v0.3 20 %, v1.0 5 % (a random one
  // under 1 %); the biggest spin of a run is 300 PT at the median for a random player, 520 for a greedy one, 5,400 at
  // the greedy 99th percentile
  { id: 'slotBest', table: [1, 2, 3, 4], after: () => Infinity },
  { id: 'slotShips', table: [1, 2, 3, 5, 10], after: (v) => v + 5 },
  { id: 'slotSpin', table: [300, 1000, 2500, 5000, 10000], after: (v) => v * 2 },
];
export const goalOf = (id) => GOALS.find((g) => g.id === id) || null;

// what step `step` (1, 2, …) of a goal asks for
export function goalThreshold(id, step) {
  const g = goalOf(id);
  if (!g || step < 1) return 0;
  if (step <= g.table.length) return g.table[step - 1];
  let v = g.table[g.table.length - 1];
  for (let i = g.table.length; i < step && Number.isFinite(v); i++) v = g.after(v);
  return v;
}

// how many steps a value reaches
export function goalStepOf(id, value) {
  if (!goalOf(id) || !(value > 0)) return 0;
  let s = 0;
  while (s < 10000 && value >= goalThreshold(id, s + 1)) s++;
  return s;
}

// this battle's records, for the goals
export function metrics(B) {
  const running = B.state === 'idle' ? 0 : (B.endedAt != null && B.state === 'after' ? B.endedAt : B.now) - B.startedAt;
  return { battle: B.peak || 1, combo: B.maxCombo || 0, parallel: B.maxParallel || 0, rainbow: Math.floor(B.rainbowBest || 0), marathon: Math.floor(Math.max(0, running)), turns: B.turns || 0, over: Math.max(0, B.overBest || 0), bonus: B.bonusBest || 0 };
}

// The page's count-up for a BOSS DEFEAT BONUS: how long it takes, and the numbers at p (0 … 1). The colour stage
// climbs one stage at a time, the multiplier and POWER on a log scale, the combo in a straight line.
export function restoreDuration(r) {
  const stages = Math.max(0, ((r && r.to && r.to.stage) || 0) - ((r && r.from && r.from.stage) || 0));
  return Math.min(2, 0.6 + 0.3 * stages);
}
const easeOut = (p) => 1 - (1 - p) ** 3;
export function restoreAt(r, p) {
  const e = easeOut(Math.max(0, Math.min(1, p)));
  const geo = (a, b) => (a > 0 && b > 0 ? a * (b / a) ** e : a + (b - a) * e);
  // each stage is reached halfway through its share of the count-up (a single stage: at the middle)
  const stage = p >= 1 ? r.to.stage : Math.min(r.to.stage, r.from.stage + Math.floor((r.to.stage - r.from.stage) * e + 0.5));
  return { mult: round2(geo(r.from.mult, r.to.mult)), combo: Math.round(r.from.combo + (r.to.combo - r.from.combo) * e), stage, color: colorOf(stage), over: overOf(stage), power: Math.round(geo(r.from.power || 0, r.to.power || 0)) };
}

// The view the pages get (server/battle.js adds the wall times and the sequence number)
export function view(B) {
  const n = numbers(B);
  return {
    state: B.state,
    ...n,
    lanes: Object.entries(B.lanes).map(([sid, L]) => ({ sid, power: Math.round(L.power * L.mult) })),
    held: B.held ? { mult: round2(B.held.battle), combo: B.held.combo, stage: B.held.start + gainOf(B.held.battle) } : null,
    peak: round2(B.peak),
    maxCombo: B.maxCombo,
    turns: B.turns,
    sessions: B.sessions.length,
  };
}

// A turn's SCORE from what the server sent at its end (laneEnd): POWER × MULT × the multiplier × RANK × STREAK.
// A queued turn (resumed) counts only the multiplier it added: the last turn's SCORE already paid for the rest.
export function scoreOf(b, { rank = 'C', ok = true, streak = 0, streakMult = 1 } = {}) {
  if (!b) return null;
  const rankMult = ok ? RANK_MULT[rank] || 1 : 1;
  const resumed = !!b.resumed;
  const battle = round2(resumed ? b.gained || 0 : b.mult || 1);
  const mult = round2(b.inMult || 1);
  const sm = ok ? Math.max(1, streakMult) : 1;
  const score = ok ? Math.round((b.power || 1) * mult * battle * rankMult * sm) : 0;
  return { power: b.power || 1, mult, battle, resumed, rank, rankMult, streak: ok ? streak : 0, streakMult: sm, score: Number.isFinite(score) ? score : 0 };
}
