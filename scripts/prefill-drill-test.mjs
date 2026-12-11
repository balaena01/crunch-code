// Focused unit + simulation test for PREFILL (BREAKTHROUGH) drill boost, wall tracking, and spin speed:
//   1. Planned walls: rapid clicks/hold surge drillX to each breaking wall face (no detached breaks)
//   2. HOT walls: holding pushes drillX forward (up to <= 0.74 * W clamp) glued to front wall face,
//      increases continuous spinRate/spinPhase, and glides cleanly back to ~0.42 * W on release
//   3. reduceMotion: safe spin cap and clean drawPrefill() rendering
// Pure Node (no server, no real models, never touches port 3939).
import assert from 'node:assert/strict';

let passed = 0;
const ok = (label) => {
  passed++;
  console.log(`ok   ${label}`);
};

function makeFakeCanvas(w = 600, h = 300) {
  const grad = { addColorStop() {} };
  const ctx = new Proxy({}, {
    get: (_, p) => {
      if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => grad;
      if (p === 'measureText') return (s) => ({ width: String(s || '').length * 8 });
      return () => {};
    },
  });
  return {
    width: w,
    height: h,
    clientWidth: w,
    clientHeight: h,
    addEventListener() {},
    removeEventListener() {},
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: w, bottom: h, width: w, height: h }),
    getContext: () => ctx,
  };
}

globalThis.document = {
  documentElement: { classList: { contains: () => false }, dataset: {} },
  hidden: false,
  createElement: () => makeFakeCanvas(),
  addEventListener() {},
  removeEventListener() {},
};
globalThis.window = {
  innerWidth: 1280,
  innerHeight: 800,
  devicePixelRatio: 1,
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  addEventListener() {},
};
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const { Arena } = await import('../web/js/arena.js');

function makeArena(w = 600, h = 300) {
  const noop = () => {};
  const sfx = new Proxy({}, { get: () => noop });
  const econ = { effect: () => 1 };
  const arena = new Arena(makeFakeCanvas(w, h), {
    sfx,
    econ,
    onReward() {},
    onScene() {},
    onLoot() {},
    onCelebrate() {},
    onPartyClick() {},
    onPartyPayout() {},
  });
  arena.screen = { ok: false, render() {} };
  arena.setSeen(true);
  return arena;
}

// ── 1. Planned walls: rapid clicks keep drill glued to breaking walls & spin speeds up ──
{
  const arena = makeArena(600, 300);
  arena.startPrefill([
    { label: 'SYS', tokens: 1200, cached: false },
    { label: 'CACHE', tokens: 900, cached: true },
    { label: 'TOOLS', tokens: 1400, cached: false },
    { label: 'PROMPT', tokens: 1600, cached: false },
  ], 100);
  const P = arena.pf;
  assert.equal(P.spinRate, 14, 'baseline spinRate starts at 14');
  assert.equal(P.boost, 0, 'baseline boost starts at 0');

  let maxGapOnBreak = 0;
  const origBreak = arena.breakWall.bind(arena);
  arena.breakWall = (w) => {
    const res = origBreak(w);
    if (!w.hot) {
      const gap = Math.abs(P.drillX - (w.x - 4));
      if (gap > maxGapOnBreak) maxGapOnBreak = gap;
    }
    return res;
  };

  let maxSpin = 0;
  let maxBoost = 0;
  let prevPhase = P.spinPhase;
  for (let i = 0; i < 90; i++) {
    if (i % 7 === 0 && arena.prefillWall() && !arena.prefillWall().hot) {
      arena.click({ clientX: 220, clientY: 150 }, i > 0);
    }
    arena.frame(1 / 60);
    assert.ok(P.spinPhase >= 0 && P.spinPhase < 1, 'spinPhase stays normalized in [0, 1)');
    // continuous forward wrap check
    const delta = (P.spinPhase - prevPhase + 1) % 1;
    assert.ok(delta > 0 && delta < 0.9, `spinPhase advances smoothly forward (delta=${delta.toFixed(4)})`);
    prevPhase = P.spinPhase;
    if (P.spinRate > maxSpin) maxSpin = P.spinRate;
    if (P.boost > maxBoost) maxBoost = P.boost;
    if (P.walls.every((w) => w.broken)) break;
  }
  assert.ok(P.walls.every((w) => w.broken), 'all planned walls broken under rapid clicks');
  assert.ok(maxBoost > 0.7, `boost ramps high during rapid clicks (max=${maxBoost.toFixed(2)})`);
  assert.ok(maxSpin > 32, `spinRate accelerates significantly with boost (max=${maxSpin.toFixed(1)})`);
  assert.ok(maxGapOnBreak <= 12, `drill tip reaches every planned wall when it breaks (maxGap=${maxGapOnBreak.toFixed(1)}px)`);
  ok('Planned walls: drill tracks breaking walls closely, boost ramps, and spinPhase rotates continuously faster');
}

// ── 2. HOT walls: hold surges drill forward (clamped <= 0.74*W), stays on wall face, returns cleanly on release ──
{
  const arena = makeArena(600, 300);
  arena.startPrefill([{ label: 'PROMPT', tokens: 300, cached: false }], 100);
  const P = arena.pf;

  // Let planned wall break naturally so HOT phase begins at ~0.42 * W
  for (let i = 0; i < 120; i++) arena.frame(1 / 60);
  assert.ok(P.walls.every((w) => w.broken) && P.hot.length === 3, 'entered HOT wall phase');

  let hotBreaks = 0;
  let maxHotBreakGap = 0;
  const origBreak = arena.breakWall.bind(arena);
  arena.breakWall = (w) => {
    const res = origBreak(w);
    if (w.hot) {
      hotBreaks++;
      const gap = Math.abs(P.drillX - (w.x - 4));
      if (gap > maxHotBreakGap) maxHotBreakGap = gap;
    }
    return res;
  };

  // Start holding down (click + rapid repeat via arena.hold every 0.11s)
  arena.click({ clientX: 250, clientY: 150 });
  let maxDrillX = P.drillX;
  let maxSpin = 0;
  const rightClamp = arena.w * 0.74 + 1;

  for (let i = 0; i < 180; i++) { // 3s of continuous hold
    arena.frame(1 / 60);
    if (P.drillX > maxDrillX) maxDrillX = P.drillX;
    if (P.spinRate > maxSpin) maxSpin = P.spinRate;
    assert.ok(P.drillX <= rightClamp, `HOT drillX never exceeds right clamp (${P.drillX.toFixed(1)} <= ${rightClamp})`);
  }

  assert.ok(hotBreaks >= 3, `hold breaks multiple HOT walls (${hotBreaks})`);
  assert.ok(maxDrillX > arena.w * 0.52, `drill visibly surges rightward while holding HOT walls (maxDrillX=${maxDrillX.toFixed(1)} > ${(arena.w * 0.52).toFixed(1)})`);
  assert.ok(maxHotBreakGap <= 16, `drill tip stays locked to HOT wall face on break (maxGap=${maxHotBreakGap.toFixed(1)}px)`);
  assert.ok(maxSpin > 36, `HOT hold accelerates drill spin rate (maxSpin=${maxSpin.toFixed(1)})`);

  // Release hold: boost fades to 0, spin slows down, drill & wall glide smoothly back to ~0.42 * W together
  arena.hold = null;
  let maxReturnGap = 0;
  for (let i = 0; i < 180; i++) { // 3s cooldown
    arena.frame(1 / 60);
    if (i > 20 && P.hot[0]) {
      const gap = Math.abs((P.hot[0].x - 4) - P.drillX);
      if (gap > maxReturnGap) maxReturnGap = gap;
    }
  }
  assert.equal(P.boost, 0, 'boost decays cleanly to 0 after release');
  assert.ok(P.spinRate < 22, `spinRate decelerates back toward idle after release (${P.spinRate.toFixed(1)})`);
  assert.ok(Math.abs(P.drillX - arena.w * 0.42) < 20, `drill returns smoothly near 42% width (${P.drillX.toFixed(1)} vs ${(arena.w * 0.42).toFixed(1)})`);
  // allow up to 0.5s for a wall that just broke during cooldown to finish sliding onto the drill tip
  let settledGap = Math.abs((P.hot[0].x - 4) - P.drillX);
  for (let i = 0; i < 30 && settledGap >= 10; i++) {
    arena.frame(1 / 60);
    settledGap = P.hot[0] ? Math.abs((P.hot[0].x - 4) - P.drillX) : 999;
  }
  assert.ok(settledGap < 10, `front HOT wall stays glued to drill tip after returning (gap=${settledGap.toFixed(1)}px, drillX=${P.drillX.toFixed(1)}, hot0=${P.hot[0] && P.hot[0].x.toFixed(1)})`);
  ok('HOT walls: hold surges drill forward within right-edge clamp on wall face and returns smoothly to 42% on release');
}

// ── 3. reduceMotion safety ──
{
  const arena = makeArena(600, 300);
  arena.reduceMotion = true;
  arena.startPrefill([{ label: 'PROMPT', tokens: 2000, cached: false }], 100);
  const P = arena.pf;
  for (let i = 0; i < 30; i++) {
    if (i % 5 === 0) arena.click({ clientX: 200, clientY: 150 }, i > 0);
    arena.frame(1 / 60);
  }
  assert.ok(P.boost > 0.5, 'reduceMotion still tracks boost');
  assert.ok(P.spinRate <= 30, `reduceMotion caps spin acceleration gently (${P.spinRate.toFixed(1)})`);
  ok('reduceMotion keeps spin acceleration gentle and renders drawPrefill cleanly');
}

console.log(`\nALL ${passed} CHECKS PASSED`);
