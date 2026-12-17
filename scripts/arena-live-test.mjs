// node scripts/arena-live-test.mjs — synthetic audio snapshots, real sprite metadata, no server.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Arena } from '../web/js/arena.js';
import { setBusyState, setCharList } from '../web/js/app-state.js';
import { Sprite } from '../web/js/sprites.js';
import { dance } from '../web/js/arena-live-cast.js';

const sheet = id => {
  const base = new URL(`../web/assets/characters/${id}/`, import.meta.url);
  const png = readFileSync(new URL('arena.png', base));
  const m = JSON.parse(readFileSync(new URL('character.json', base), 'utf8'));
  return new Sprite(m, { id, width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
};
const hero = sheet('kujira'), second = sheet('elena');
const guest = sheet('elena');
guest.rows.delete('idle'); // workshop in progress
guest.rows.delete('win');
const bad = sheet('kujira');
bad.img.height = 1;

const images = [], rects = [], moves = [], arcs = [];
const gradient = () => ({ addColorStop() {} });
const g = new Proxy({
  globalAlpha: 1,
  createRadialGradient: gradient, createLinearGradient: gradient,
  fillRect: (...r) => rects.push(r),
  arc: (x, y, r, start, end) => arcs.push(end - start),
  translate: (x, y) => moves.push([x, y]),
  scale: (x, y) => assert.ok(Math.abs(x) === 1 && y === 1),
  drawImage(img, x, y, w, h, dx, dy, dw, dh) {
    assert.ok(w === h && dw === dh && dw > 0);
    assert.ok(x >= 0 && x + w <= img.width && y >= 0 && y + h <= img.height);
    images.push({ img, col: x / w, row: y / h, dx, dy, dw });
  },
}, { get: (obj, key) => obj[key] ?? (() => {}) });

globalThis.window = { devicePixelRatio: 1 };
let resized = () => {};
globalThis.ResizeObserver = class { constructor(cb) { resized = cb; } observe() {} };
const canvas = { getContext: () => g, getBoundingClientRect: () => ({ width: 610, height: 320 }), addEventListener() {} };
const fail = () => assert.fail('Playback must not trigger game events');
const a = new Arena(canvas, { sfx: { musicStop() {}, castDrone() {} }, onReward: fail, onCelebrate: fail, onLoot: fail, onPartyPayout: fail });
const live = a.live;
const players = new Map([['kujira', hero], ['elena', second], ['guest', guest], ['bad', bad]]);
a.sprites = new Map(players);
setCharList([{ id: 'bad', hasArena: true }, { id: 'skip', hasArena: false }, { id: 'guest', hasArena: true }, { id: 'guest', hasArena: true }]);
const bands = Float32Array.from({ length: 32 }, (_, i) => i / 32);
const original = bands.slice();
const frame = Object.freeze({ playing: true, active: true, beat: 1, bass: 0.75, level: 0.9, track: 1, bands });
const silent = Object.freeze({ ...frame, active: false, beat: 0, bass: 0, level: 0, bands: new Float32Array(32) });
const paint = (input = frame) => {
  images.length = rects.length = moves.length = arcs.length = 0;
  live.paint(a, g, () => input);
};
paint(silent);
assert.ok(!live.stage && !live.band && !images.length && !rects.length);
paint();
assert.equal(a.scene, 'idle');
assert.deepEqual(live.band.ready, [hero, second, guest]);
assert.equal(images.length, 3);
assert.deepEqual(bands, original);
assert.deepEqual(a.sprites, players);
assert.deepEqual(a.cast, { mascot: 'kujira', by: {} });
assert.equal(a.rush.n, 0);
assert.equal(live.step, 1);

// A bass change affects the rings. It cannot replace an onset from the player.
paint({ ...frame, bass: 0, beat: 0 });
const faint = Math.min(...arcs);
paint({ ...frame, bass: 1, beat: 0 });
assert.ok(Math.min(...arcs) > faint);
assert.equal(live.step, 1);

// A jumping sprite uses the win row, clears the ground, and lands with the sheet's own foot offset.
for (const s of [hero, second]) {
  moves.length = images.length = 0;
  for (const k of [0, 0.55, 0.96]) dance(g, s, live, live.beatAt + k * live.span, 0, 100, 200, 128, true);
  assert.deepEqual(images.map(im => im.row), [7, 7, 7]);
  assert.deepEqual(images.map(im => im.col), [0, 2, 3]);
  assert.equal(images[2].dy, -s.m.feet * 2);
  assert.equal(moves[0][1], 200);
  assert.ok(moves[1][1] < 200);
  assert.equal(moves[2][1], 200);
}
live.listen(1, live.beatAt + 0.1);
live.listen(0.9, live.beatAt + 0.33);
assert.equal(live.step, 1);
live.listen(0.1, live.beatAt + 0.44);
live.listen(0.8, live.beatAt + 0.5);
assert.equal(live.step, 2);
a.touchDraw = true;
paint({ ...frame, track: 2 });
assert.deepEqual(live.band.ready, [second, guest]);
assert.equal(images.length, 2);
paint({ ...frame, active: false });
assert.equal(live.moving, false);
assert.equal(live.beatAt, -Infinity);
assert.ok(images.every(im => im.col === 0));

setBusyState(true);
paint();
assert.equal(live.stage, false);
assert.equal(images.length, 0);
assert.ok(rects.length && rects.every(([, y, , h]) => y >= a.h - 6 && y + h <= a.h));
setBusyState(false);
for (const scene of ['prefill', 'think', 'write', 'tool', 'workflow', 'party', 'swarm']) {
  a.scene = scene;
  paint();
  assert.equal(live.stage, false);
}
a.scene = 'boss';
live.paint(a, g, fail);
a.scene = 'idle';
for (const key of ['cz', 'enc', 'tavernFx']) {
  a[key] = {};
  live.paint(a, g, fail);
  a[key] = null;
}
a.scene = 'clear';
const result = a.res = { born: 0 };
a.t = 9; // tools held the scene after the tally began
paint();
assert.equal(live.stage, false);
a.t = 15;
paint();
assert.equal(live.stage, true);
assert.equal(a.res, result);
paint({ ...frame, playing: false });
assert.equal(live.stage, false);
assert.equal(a.scene, 'clear');
assert.equal(a.res, result);

a.scene = 'idle';
a.touchDraw = false;
for (const [density, reduced, fps] of [[1, false, 20], [0.35, false, 10], [0.25, false, 5], [1, true, 2]]) {
  a.density = density;
  a.reduceMotion = reduced;
  let reads = 0;
  const read = () => { reads++; return frame; };
  live.paint(a, g, read);
  assert.equal(live.stage, fps > 5);
  assert.ok(Math.abs(a.targetStep() - (1 / fps - 0.004)) < 1e-6);
  assert.equal(live.moving, fps > 5);
  setBusyState(true);
  live.paint(a, g, read);
  setBusyState(false);
  assert.equal(reads, fps > 5 ? 2 : 0);
}
a.reduceMotion = false;
a.touchDraw = true;
paint();
assert.ok(a.targetStep() >= 1 / 15 - 0.004);
a.setQuality({ fpsCap: 6 });
assert.ok(a.targetStep() >= 1 / 6 - 0.004);

// Tap, approval and simulation code still own their clocks. An invisible canvas must
// never poll the analyser, load a line-up, or paint, including forced refreshes.
const paintLive = live.paint;
live.paint = fail;
for (const key of ['covered', 'paused', 'hidden', 'seen']) {
  const old = a[key];
  a[key] = !old;
  a.drawNow = true;
  a.frame(0.05);
  a[key] = old;
}
live.paint = paintLive;

// Back from the 3D room: the IntersectionObserver turned drawing off while the 2D page was hidden and may not report
// the way back. The canvas shown again (its resize) or the room's exit (checkSeen) turns drawing and reading on.
{
  const rect = canvas.getBoundingClientRect;
  let reads = 0;
  live.paint = () => { reads++; };
  window.innerWidth = 1280;
  window.innerHeight = 800;
  const pen = a.g;
  a.g = new Proxy({}, { get: () => () => ({ addColorStop() {}, width: 0 }) }); // the whole scene: any drawing call
  try {
    canvas.getBoundingClientRect = () => ({ width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 }); // hidden
    a.setSeen(false);
    resized();
    assert.ok(!a.isDrawing(), 'a hidden canvas stays off');
    canvas.getBoundingClientRect = () => ({ width: 610, height: 320, left: 20, top: 60, right: 630, bottom: 380 });
    resized();
    assert.ok(a.isDrawing(), 'shown again: drawing without the observer');
    a.drawNow = true;
    a.frame(0.05);
    assert.ok(reads > 0, 'the arena paints (and reads the music) again');
    a.setSeen(false);
    a.checkSeen();
    assert.ok(a.isDrawing(), 'the room exit path (checkSeen) does the same');
    canvas.getBoundingClientRect = () => ({ width: 610, height: 320, left: -900, top: 60, right: -290, bottom: 380 });
    a.setSeen(false);
    a.checkSeen();
    assert.ok(!a.isDrawing(), 'a canvas off screen (a phone page away) stays off');
    a.setSeen(true);
    assert.equal(canvas.arenaState().drawing, true);
  } finally {
    canvas.getBoundingClientRect = rect;
    a.g = pen;
    delete window.innerWidth;
    delete window.innerHeight;
    live.paint = paintLive;
  }
}

// Advance wall time independently of the simulation. Test an actual pause, a
// track change before the next playing event, and a gap during a pending decode.
const clock = Object.getOwnPropertyDescriptor(globalThis, 'performance');
const load = Sprite.load;
try {
  let ms = 10000, decodes = 0, finish;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => ms } });
  Sprite.load = () => new Promise(resolve => { decodes++; finish = resolve; });
  a.sprites = new Map([['kujira', hero], ['elena', second]]);
  setCharList([{ id: 'guest', hasArena: true }]);
  a.touchDraw = false;
  a.setQuality({ fpsCap: 0 });
  paint({ ...silent, playing: false });
  const labels = [];
  a.onScene = (_, info) => labels.push(info.label);
  for (let i = 0; i < 5; i++) {
    paint(silent);
    ms += 300;
  }
  assert.ok(!live.stage && !live.band && !decodes && !labels.length);
  paint();
  const band = live.band;
  assert.equal(decodes, 1);
  const switchGap = { ...silent, playing: false, track: 2 };
  ms += 100;
  paint(switchGap);
  assert.ok(live.stage && !live.moving && live.band === band && live.track === 1);
  assert.equal(live.beatAt, -Infinity);
  assert.equal(live.step, 1);
  assert.ok(images.every(im => im.col === 0));
  assert.ok(Math.abs(a.targetStep() - 0.096) < 1e-6);
  ms += 250;
  paint({ ...silent, track: 2 });
  assert.equal(live.track, 1);
  ms += 100;
  paint({ ...frame, track: 2, beat: 0 });
  assert.equal(live.step, 0);
  assert.equal(live.track, 2);
  assert.deepEqual(labels, ['ARENA LIVE']);
  assert.equal(decodes, 1);
  finish(guest);
  await Promise.resolve();
  paint({ ...frame, track: 2 });
  assert.deepEqual(live.band.ready, [second, guest, hero]);
  ms += 100;
  paint({ ...silent, track: 2 });
  assert.ok(live.stage && !live.moving);
  ms += 401;
  paint({ ...silent, track: 2 });
  assert.ok(!live.stage && !live.moving && !images.length && !rects.length);
  ms += 10;
  paint({ ...frame, track: 2, beat: 0 });
  assert.ok(live.stage && live.moving && live.beatAt === -Infinity);
  assert.equal(decodes, 1);
  ms += 80;
  setBusyState(true);
  paint({ ...silent, track: 3, playing: false });
  assert.ok(!live.stage && !images.length && rects.every(r => r[3] === 1));
  setBusyState(false);
  paint({ ...silent, track: 3, playing: false });
  assert.ok(!live.stage && !rects.length);
  paint({ ...frame, track: 3 });
  assert.deepEqual(live.band.ready, [guest, hero, second]);
  assert.equal(decodes, 1);
  ms += 501;
  paint({ ...silent, track: 4, playing: false });
  assert.ok(!live.stage && !images.length);
  paint({ ...frame, track: 4 });
  assert.deepEqual(live.band.ready, [hero, second, guest]);
  assert.equal(decodes, 1);
  paint({ ...silent, track: 4, playing: false });
  assert.ok(!live.stage && !live.band && !live.moving);
  assert.equal(a.sprites.size, 2);

  // With two places and three candidates, only the new guest needs a load.
  a.touchDraw = true;
  paint();
  assert.deepEqual(live.band.ready, [hero, second]);
  paint({ ...frame, track: 2 });
  assert.equal(decodes, 2);
  assert.deepEqual(live.band.ready, [hero, second]);
  finish(guest);
  await Promise.resolve();
  paint({ ...frame, track: 2 });
  assert.deepEqual(live.band.ready, [second, guest]);
  assert.equal(live.band.sheets.size, 2);
  a.touchDraw = false;

  // Exhaust a short roster, including a failed load. Never change the game sprite cache.
  let attempts = 0;
  Sprite.load = async () => { attempts++; return null; };
  setCharList([]);
  a.sprites.clear();
  a.sprites.set('elena', second);
  paint();
  await Promise.resolve();
  paint();
  assert.deepEqual(live.band.ready, [second]);
  assert.equal(images.length, 1);
  assert.equal(attempts, 1);
  a.sprites.clear();
  setCharList([]);
  paint();
  await Promise.resolve();
  paint();
  assert.equal(images.length, 0);
  assert.equal(attempts, 3);
  assert.equal(a.sprites.size, 0);
} finally {
  Sprite.load = load;
  Object.defineProperty(globalThis, 'performance', clock);
}
console.log('ok   ARENA LIVE: cast, feet, beat, gaps, pause, priority, reduced reads, pacing, visibility and fallback');
