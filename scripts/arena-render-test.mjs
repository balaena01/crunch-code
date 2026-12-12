// A short, deterministic check of the Arena render loop. No browser, model or server.
import assert from 'node:assert/strict';
import { Arena } from '../web/js/arena.js';

const noop = () => {};
const ctx = new Proxy({ measureText: s => ({ width: s.length * 8 }) }, { get: (obj, key) => obj[key] ?? noop });
const rect = { left: 0, top: 0, width: 364, height: 284 };
const canvas = { getContext: () => ctx, getBoundingClientRect: () => rect, addEventListener: noop };
let touch = true;
globalThis.window = { devicePixelRatio: 3, matchMedia: q => ({ matches: touch && q === '(pointer: coarse)' }) };
globalThis.ResizeObserver = class { observe() {} };

function setup() {
  const log = { draws: 0, uploads: 0, passes: 0, ticks: [], paid: [], sounds: [] };
  const sfx = new Proxy({}, { get: (_, name) => () => {
    if (name === 'waitTick') log.ticks.push(a.t);
    if (name === 'spellRelease' || name === 'impact') log.sounds.push([name, a.t]);
  } });
  const a = new Arena(canvas, {
    sfx, econ: { effect: name => name === 'crit' ? 0 : 1 },
    onReward: amount => log.paid.push(amount), onLoot: ({ amount }) => log.paid.push(amount),
  });
  a.sea.backdrop = () => log.draws++;
  a.drawIdle = a.drawWrite = a.drawThink = a.drawSpells = noop;
  a.screen = { ok: true, stage: -1, render(tier, t, { fresh }) {
    this.stage = tier;
    log.passes++;
    if (fresh) log.uploads++;
  } };
  const step = (frames = 1) => {
    for (let i = 0; i < frames; i++) a.frame(1 / 60);
  };
  return { a, log, step };
}

{
  const { a, log, step } = setup();
  assert.equal(a.dpr, 1);
  a.setDraft({ power: 10, combo: 0, mult: 3 });
  step(60);
  assert.equal(log.draws, 10);
  step(360);
  const before = log.draws;
  for (let i = 0; i < 180; i++) {
    a.setDraft({ power: 10, combo: 0, mult: 3 - i / 100 });
    step();
  }
  assert.equal(log.draws - before, 15);
  assert.equal(log.uploads, log.draws);
  globalThis.document = { documentElement: { dataset: { tier: '5' } } };
  step();
  assert.equal(a.screen.stage, 5, 'a palette change is immediate');
  assert.equal(log.uploads, before + 15, 'a palette change does not upload the canvas');
  const passes = log.passes;
  step(60);
  assert.equal(log.passes - passes, 5, 'rainbow redraws follow the phone cadence');
  delete globalThis.document;

  const start = log.draws;
  for (let i = 0; i < 45; i++) {
    const previous = log.draws;
    a.click({ clientX: 180, clientY: 150 });
    a.cancelHold();
    step();
    assert.equal(log.draws, previous + 1, 'a tap paints on the next frame');
    step(3);
    assert.ok(a.parts.length <= 144);
  }
  assert.ok(log.draws - start <= 100);
  assert.equal(a.rush.n, 45);
  assert.equal(log.paid.reduce((sum, v) => sum + v, 0), 166);
  a.density = 0.35;
  a.spawn(20, 20, 1000);
  assert.ok(a.parts.length <= 56);
  a.reduceMotion = true;
  step(120);
  assert.equal(a.impacts.length + a.parts.length, 0);
  a.tapStrike(20, 20, false);
  assert.equal(a.impacts.length + a.parts.length, 0);
  step(480);
  const settled = log.draws;
  step(180);
  assert.equal(log.draws - settled, 6, 'settled reduced motion uses two frames per second');
}

{
  // A static coin pile still pays out when the arena becomes shorter.
  const { a, log, step } = setup();
  a.h = 400;
  a.setScene('write');
  const pile = a.ensureWrite();
  for (let i = 0; i < 11; i++) pile.falling.push({ x: 0.5, y: 400, vy: 1 });
  step(2);
  assert.equal(pile.peak, 66);
  assert.equal(pile.cashouts, 0);
  a.h = 284;
  step(3);
  assert.equal(pile.cashouts, 1);
  assert.equal(pile.peak, 0);
  assert.deepEqual(log.paid, [6]);
}

for (const change of [(a, on) => a.setSeen(!on), (a, on) => a.setCovered(on), (a, on) => a.setEnabled(!on)]) {
  const { a, log, step } = setup();
  a.setScene('write');
  a.waiting(40);
  a.spawn(70, 70, 100);
  change(a, true);
  step(180);
  assert.equal(log.draws + log.passes + a.parts.length, 0);
  assert.equal(log.ticks.length, 2);
  change(a, false);
  step();
  assert.equal(log.uploads, 1);
}

function spell(visible, density) {
  const { a, log, step } = setup();
  a.density = density;
  a.setSeen(visible);
  a.castSpell({ px: 80, py: 130 }, { amount: 10, bonus: 20, color: '#0ff', tier: 2, size: 2, grand: 4 });
  step(180);
  assert.deepEqual(log.paid, [10, 20]);
  assert.deepEqual(log.sounds.map(s => s[0]), ['spellRelease', 'impact', 'impact']);
  return log.sounds;
}
const full = spell(true, 1);
assert.deepEqual(spell(false, 1), full);
assert.deepEqual(spell(true, 0.35), full);

touch = false;
const { a } = setup();
assert.equal(a.dpr, 1.5);
a.setQuality({ maxDpr: 1, fpsCap: 15 });
assert.equal(a.dpr, 1);
a.request('think');
assert.ok(a.targetStep() > 1 / 16);
rect.width = 1200;
a.setQuality({ maxDpr: 2 });
assert.equal(a.dpr, 1);
console.log('Arena render checks passed');
