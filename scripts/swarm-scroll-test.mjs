// Focused regression test for mobile LOG scroll smoothness during active Swarm runs:
//   1. Transcript touch & inertial scroll guard (web/js/transcript.js)
//   2. Arena off-screen Swarm update throttling, particle suppression, finale preservation,
//      and visible touch/Duo frame throttling during LOG scroll (web/js/arena.js, web/js/swarm.js)
//   3. Mobile mode-scoped non-passive touchmove listeners & immediate vertical-scroll bailout (web/js/mobile.js)
// Pure Node (no server, no real models, never touches port 3939).
import assert from 'node:assert/strict';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const ok = (label) => {
  passed++;
  console.log(`ok   ${label}`);
};

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...c) => c.forEach((x) => set.add(x)),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) set.add(c); else set.delete(c);
      return !!force;
    },
  };
}

function makeFakeElement(tag = 'div', id = '') {
  const listeners = new Map();
  const children = [];
  let _scrollTop = 0;
  let scrollTopWrites = 0;
  const el = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    id,
    className: '',
    classList: makeClassList(),
    dataset: {},
    style: { setProperty() {} },
    hidden: false,
    children,
    parentNode: null,
    parentElement: null,
    isConnected: true,
    clientHeight: 600,
    clientWidth: 390,
    offsetWidth: 320,
    scrollHeight: 2000,
    scrollWidth: 390,
    scrollLeft: 0,
    textContent: '',
    innerHTML: '',
    get scrollTop() { return _scrollTop; },
    set scrollTop(v) {
      scrollTopWrites++;
      _scrollTop = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, v));
    },
    get _scrollTopWrites() { return scrollTopWrites; },
    _resetScrollWrites() { scrollTopWrites = 0; },
    _setUserScrollTop(v) { _scrollTop = v; },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, opts });
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const i = arr.findIndex((x) => x.fn === fn);
      if (i >= 0) arr.splice(i, 1);
    },
    listenerCount(type) {
      return (listeners.get(type) || []).length;
    },
    emit(type, ev = {}) {
      for (const { fn } of [...(listeners.get(type) || [])]) fn(ev);
    },
    dispatchEvent() {},
    appendChild(child) {
      child.parentNode = el;
      child.parentElement = el;
      children.push(child);
      return child;
    },
    insertBefore(child, before) {
      child.parentNode = el;
      child.parentElement = el;
      const idx = before ? children.indexOf(before) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const i = el.parentNode.children.indexOf(el);
      if (i >= 0) el.parentNode.children.splice(i, 1);
      el.parentNode = null;
      el.parentElement = null;
    },
    cloneNode() { return makeFakeElement(tag); },
    setAttribute() {},
    removeAttribute() {},
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight }; },
    getContext() {
      const grad = { addColorStop() {} };
      return new Proxy({}, {
        get: (_, p) => {
          if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => grad;
          if (p === 'measureText') return (s) => ({ width: String(s || '').length * 8 });
          return () => {};
        },
      });
    },
  };
  return el;
}

// ── 1. Transcript touch & inertial scroll protection ─────────────────────────
async function testTranscriptTouchScroll() {
  const docEl = makeFakeElement('html');
  const parent = makeFakeElement('div');
  const logEl = makeFakeElement('div', 'transcript');
  parent.appendChild(logEl);

  globalThis.document = {
    documentElement: docEl,
    body: makeFakeElement('body'),
    hidden: false,
    createElement: (tag) => makeFakeElement(tag),
    createComment: () => ({ parentNode: null, remove() {} }),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    getElementById: () => null,
  };
  globalThis.window = {
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    scrollTo() {},
  };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };

  const { Transcript } = await import('../web/js/transcript.js');
  const tr = new Transcript(logEl);
  const activity = [];
  tr.onScrollActivity = (active) => activity.push(active);

  // Start at bottom (scrollTop = 1400, scrollHeight = 2000, clientHeight = 600)
  tr.setTop(2000);
  assert.equal(logEl.scrollTop, 1400);
  logEl._resetScrollWrites();

  // Touch down and drag finger downward (scrolling UP toward older lines) while rapid Swarm events arrive
  logEl.emit('touchstart', { touches: [{ clientY: 500 }] });
  assert.equal(tr.touching, true);
  assert.equal(activity[activity.length - 1], true);

  // Rapid Swarm lines arrive while finger is down (before scrolling away)
  logEl.scrollHeight = 2120;
  tr.scroll(false);
  tr.scroll(false);
  await Promise.resolve();
  assert.equal(logEl._scrollTopWrites, 0, 'no setTop while finger is touching LOG');

  // Drag finger down by 30px (user scrolling up)
  logEl.emit('touchmove', { touches: [{ clientY: 530 }] });
  assert.equal(tr.follow, false, 'downward finger drag disables follow immediately');
  assert.equal(tr.newBtn.hidden, false, 'NEWEST button appears when lines arrived during upward drag');

  // Browser fires native scroll event moving upward
  logEl._setUserScrollTop(1200);
  logEl.emit('scroll');
  assert.equal(tr.follow, false);

  // Finger lifts -> inertial momentum scroll continues
  logEl.emit('touchend', { touches: [] });
  assert.equal(tr.touching, false);
  assert.equal(tr.isTouchScrolling(), true, 'inertial scroll window active right after touchend');

  // More Swarm lines arrive during inertial scroll
  logEl.scrollHeight = 2300;
  tr.scroll(false);
  await Promise.resolve();
  assert.equal(logEl._scrollTopWrites, 0, 'no setTop during inertial scroll');

  // Momentum scroll fires another scroll event at 900px
  logEl._setUserScrollTop(900);
  logEl.emit('scroll');
  assert.equal(logEl.scrollTop, 900);

  // Wait for settle timer (~240ms)
  await sleep(290);
  assert.equal(tr.isTouchScrolling(), false, 'inertial scroll settles after quiet window');
  assert.equal(activity[activity.length - 1], false, 'onScrollActivity(false) fired on settle');
  assert.equal(logEl._scrollTopWrites, 0, 'still no setTop because user scrolled away');
  assert.equal(tr.newBtn.hidden, false, 'NEWEST button stays visible');

  // Tapping NEWEST overrides immediately and jumps to bottom
  tr.toNewest();
  assert.equal(tr.follow, true);
  assert.equal(logEl.scrollTop, 1700);
  assert.equal(tr.newBtn.hidden, true);
  ok('Transcript suppresses setTop during touch drag and inertial scroll, shows NEWEST, and jumps on toNewest()');

  // Touching at bottom without scrolling away defers follow until release settles, then snaps once
  logEl._resetScrollWrites();
  logEl.emit('touchstart', { touches: [{ clientY: 500 }] });
  logEl.scrollHeight = 2500;
  tr.scroll(false);
  await Promise.resolve();
  assert.equal(logEl._scrollTopWrites, 0, 'deferred while finger rests on LOG');
  logEl.emit('touchend', { touches: [] });
  await sleep(290);
  assert.equal(logEl.scrollTop, 1900, 'flushes deferred follow once after touch settles at bottom');
  assert.equal(tr.newBtn.hidden, true);

  // scroll(true) (force, e.g. user sent prompt) overrides active touch immediately
  logEl.emit('touchstart', { touches: [{ clientY: 500 }] });
  logEl.emit('touchmove', { touches: [{ clientY: 540 }] });
  assert.equal(tr.follow, false);
  logEl.scrollHeight = 2600;
  tr.scroll(true);
  await Promise.resolve();
  assert.equal(tr.follow, true);
  assert.equal(logEl.scrollTop, 2000);
  ok('Transcript flushes deferred follow at bottom after settle and honors scroll(true) immediately');
}

// ── 2. Arena + SwarmBoard off-screen throttling & touch pacing ───────────────
async function testArenaSwarmThrottling() {
  let coarse = false;
  globalThis.window.matchMedia = (q) => ({ matches: q.includes('coarse') ? coarse : false, addEventListener() {} });

  const canvas = makeFakeElement('canvas', 'arena');
  canvas.width = 400;
  canvas.height = 300;
  canvas.clientWidth = 400;
  canvas.clientHeight = 300;

  const { Arena } = await import('../web/js/arena.js');
  const { SwarmBoard } = await import('../web/js/swarm.js');

  let payouts = 0;
  let lastPayout = 0;
  const noop = () => {};
  const subProxy = new Proxy({}, { get: () => noop });
  const sfx = new Proxy({}, { get: (_, prop) => (prop === 'swarm' ? subProxy : noop) });
  const arena = new Arena(canvas, {
    sfx,
    econ: null,
    onReward() {},
    onScene() {},
    onLoot() {},
    onCelebrate() {},
    onPartyClick() {},
    onPartyPayout() {},
  });
  // Disable WebGL screen overlay in fake DOM
  arena.screen = { ok: false, render() {} };

  const board = new SwarmBoard(arena, {
    quiet: () => false,
    onWin() {},
    onPayout: (reward) => {
      payouts++;
      lastPayout = reward;
    },
  });
  arena.swarmBoard = board;
  arena.setScene('swarm');
  // Set ARENA off-screen (phone LOG view) before Swarm starts
  arena.setSeen(false);
  arena.parts = [];
  arena.pops = [];
  board.onEvent({
    type: 'swarm.start',
    id: 'sw-1',
    goal: 'Fix scroll',
    agents: [
      { id: 'worker-1', name: 'worker-1', role: 'worker' },
      { id: 'worker-2', name: 'worker-2', role: 'worker' },
      { id: 'worker-3', name: 'worker-3', role: 'worker' },
      { id: 'worker-4', name: 'worker-4', role: 'worker' },
    ],
  });
  board.onEvent({ type: 'swarm.post', agent: 'worker-1', task: 1, title: 'Task 1' });
  board.onEvent({ type: 'swarm.agent', agent: 'worker-1', state: 'working' });
  board.onEvent({ type: 'swarm.agent', agent: 'worker-2', state: 'working' });
  board.onEvent({ type: 'swarm.agent', agent: 'worker-3', state: 'working' });
  board.onEvent({ type: 'swarm.agent', agent: 'worker-4', state: 'working' });

  let updateCalls = 0;
  let bgCalls = 0;
  let drawCalls = 0;
  const origUpdate = board.update.bind(board);
  board.update = (dt, opts) => {
    updateCalls++;
    if (opts && opts.background) bgCalls++;
    return origUpdate(dt, opts);
  };
  const origBackdrop = arena.sea.backdrop.bind(arena.sea);
  arena.sea.backdrop = (...args) => {
    drawCalls++;
    return origBackdrop(...args);
  };

  // Run 60 frames (1.0s) off-screen + inject swarm.tool events
  for (let i = 0; i < 60; i++) {
    if (i % 10 === 0) board.onEvent({ type: 'swarm.tool', agent: 'worker-1', tool: 'Read' });
    arena.frame(1 / 60);
  }
  assert.equal(drawCalls, 0, 'zero canvas draws while ARENA is off-screen');
  assert.ok(updateCalls >= 3 && updateCalls <= 4, `off-screen SwarmBoard.update throttled to ~250ms (got ${updateCalls})`);
  assert.equal(bgCalls, updateCalls, 'all off-screen updates use background: true');
  assert.equal(arena.parts.length, 0, 'zero particles spawned while off-screen');
  assert.equal(arena.pops.length, 0, 'zero floating pops spawned while off-screen');
  assert.equal(board.enemies.length, 0, 'zero wave enemies spawned while off-screen');
  assert.equal(board.lasers.length, 0, 'zero fireAuto lasers spawned while off-screen');
  ok('Off-screen Swarm throttles updates to ~250ms and suppresses particles, lasers, pops, and waves');

  // Trigger Swarm win finale while STILL off-screen: updateFinale() and onPayout must still run
  board.onEvent({ type: 'swarm.status', agent: 'worker-1', task: 1, status: 'done' });
  board.onEvent({
    type: 'swarm.end',
    status: 'done',
    tasks: { done: 1, failed: 0 },
    verification: { results: [{ criterion: 'Smooth scroll', verdict: 'met' }] },
  });
  assert.equal(board.payoutDue, true, 'payoutDue set on win');
  for (let i = 0; i < 360; i++) arena.frame(1 / 60); // 6s
  assert.equal(payouts, 1, 'off-screen Swarm finale still completes and triggers onPayout');
  assert.ok(lastPayout > 0, `off-screen payout amount positive (${lastPayout})`);
  assert.equal(drawCalls, 0, 'still zero draws while off-screen');

  // Come back on screen: next frame draws immediately
  arena.setSeen(true);
  arena.frame(1 / 60);
  assert.equal(drawCalls, 1, 'coming back on screen draws on the very next frame');
  ok('Off-screen Swarm finale preserves payout timing and resumes drawing on setSeen(true)');

  // Visible touch/Duo targetStep() pacing
  arena.pops.push({ x: 10, y: 10, str: '120', color: '#fff', size: 14, rot: 0, born: arena.t, life: 1 });
  arena.wipe = 0;
  arena.flashAll = 0;
  arena.hitstop = 0;
  arena.impacts = [];
  arena.recoil = { x: 0, y: 0 };
  arena.hold = null;

  // Desktop PC (non-touch): full 60fps (step === 0)
  coarse = false;
  document.documentElement.classList.remove('is-mobile', 'is-duo');
  assert.equal(arena.targetStep(), 0, 'desktop PC Swarm keeps full 60fps');

  // Duo touch device: passive Swarm capped to ~24fps even while damage pops exist
  coarse = true;
  document.documentElement.classList.add('is-duo');
  const duoStep = arena.targetStep();
  assert.ok(duoStep >= 0.035 && duoStep <= 0.045, `Duo passive Swarm throttled to ~24fps (step=${duoStep.toFixed(4)})`);

  // Active LOG scroll on Duo: drops further to ~10fps
  arena.noteScroll(true);
  const scrollStep = arena.targetStep();
  assert.ok(scrollStep >= 0.09 && scrollStep <= 0.11, `Duo LOG scrolling drops ARENA to ~10fps (step=${scrollStep.toFixed(4)})`);

  // Direct tap/hold on ARENA overrides scroll throttle back to full speed
  arena.hold = { x: 50, y: 50, cx: 50, cy: 50, t: 0.1 };
  assert.equal(arena.targetStep(), 0, 'direct ARENA hold stays responsive at full fps');
  arena.hold = null;
  arena.noteScroll(false);
  assert.ok(arena.targetStep() >= 0.035 && arena.targetStep() <= 0.045, 'clearing noteScroll restores ~24fps');
  document.documentElement.classList.remove('is-duo');
  ok('Visible touch/Duo Swarm caps passive rendering to ~24fps and yields to ~10fps during LOG scroll');
}

// ── 3. Mobile touchmove listener scoping & vertical-scroll bailout ───────────
async function testMobileTouchListeners() {
  const byId = new Map();
  const bySel = new Map();
  const regId = (id, tag = 'div') => {
    const el = makeFakeElement(tag, id);
    byId.set(id, el);
    return el;
  };
  const regSel = (sel, el) => {
    bySel.set(sel, el);
    return el;
  };

  const pager = regId('m-pager');
  const menu = regId('m-menu');
  const main = regId('m-main');
  const side = regId('m-side');
  const scrim = regId('m-scrim');
  const dScrim = regId('d-scrim');
  const duoLog = regId('duo-log');
  const mRow = regId('m-row');
  const sideRow = regId('side-row');
  const menuBtns = regId('m-menu-btns');
  const dots = regId('m-dots');
  dots.appendChild(makeFakeElement('span'));
  dots.appendChild(makeFakeElement('span'));
  dots.appendChild(makeFakeElement('span'));
  for (const id of [
    'sessions', 'btn-shop', 'btn-records', 'btn-guild', 'btn-usage', 'btn-sound', 'btn-options',
    'kujira', 'combo-box', 'm-open-menu', 'm-open-side', 'd-open-menu-r', 'd-open-menu-top-r',
  ]) {
    const el = regId(id);
    makeFakeElement('div').appendChild(el);
  }
  for (const sel of ['.brand', '.hud-dopa', '.hud-level', '.log-panel', '.composer', '.input-tools', '.quest-panel', '.arena-panel', '.m-top']) {
    const el = makeFakeElement('div');
    makeFakeElement('div').appendChild(el);
    regSel(sel, el);
  }
  pager.appendChild(menu);
  pager.appendChild(main);
  pager.appendChild(side);
  main.appendChild(scrim);

  const docListeners = new Map();
  const docEl = makeFakeElement('html');
  globalThis.document = {
    documentElement: docEl,
    body: makeFakeElement('body'),
    activeElement: null,
    createElement: (tag) => makeFakeElement(tag),
    createComment: () => ({ parentNode: null, remove() {} }),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => bySel.get(sel) || null,
    addEventListener(type, fn, opts) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push({ fn, opts });
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (!arr) return;
      const i = arr.findIndex((x) => x.fn === fn);
      if (i >= 0) arr.splice(i, 1);
    },
    listenerCount(type) {
      return (docListeners.get(type) || []).length;
    },
    emit(type, ev = {}) {
      for (const { fn } of [...(docListeners.get(type) || [])]) fn(ev);
    },
  };

  let curMode = 'wide';
  const mqMap = new Map();
  const makeMQ = (kind) => {
    const obj = {
      get matches() {
        if (kind === 'duo') return curMode === 'duo';
        if (kind === 'phone') return curMode === 'phone';
        if (kind === 'narrow') return curMode === 'narrow';
        return false;
      },
      addEventListener() {},
    };
    mqMap.set(kind, obj);
    return obj;
  };
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 900,
    scrollX: 0,
    scrollY: 0,
    matchMedia: (q) => {
      if (q.includes('min-width: 600px')) return makeMQ('duo');
      if (q.includes('max-width: 699px')) return makeMQ('phone');
      if (q.includes('max-width: 1100px')) return makeMQ('narrow');
      return { matches: false, addEventListener() {} };
    },
    addEventListener() {},
    scrollTo() {},
  };
  globalThis.getComputedStyle = () => ({ overflowX: 'visible' });
  globalThis.IntersectionObserver = undefined;

  const { Mobile } = await import('../web/js/mobile.js');
  const mob = new Mobile();

  // Wide mode: zero touchmove listeners on either document or pager
  assert.equal(mob.mode, 'wide');
  assert.equal(document.listenerCount('touchmove'), 0, 'wide mode has 0 document touchmove listeners');
  assert.equal(pager.listenerCount('touchmove'), 0, 'wide mode has 0 pager touchmove listeners');

  // Switch to phone mode: pager has 1 touchmove, document has 0
  curMode = 'phone';
  globalThis.window.innerWidth = 390;
  mob.layout();
  assert.equal(mob.mode, 'phone');
  assert.equal(pager.listenerCount('touchmove'), 1, 'phone mode attaches pager touchmove');
  assert.equal(document.listenerCount('touchmove'), 0, 'phone mode has 0 document touchmove listeners');

  // Phone vertical scroll immediately clears mob.drag
  pager.emit('touchstart', { touches: [{ clientX: 200, clientY: 400 }], target: main });
  assert.ok(mob.drag, 'drag initialized on touchstart');
  let prevented = false;
  pager.emit('touchmove', { touches: [{ clientX: 202, clientY: 424 }], cancelable: true, preventDefault() { prevented = true; } });
  assert.equal(mob.drag, null, 'vertical drag clears phone drag immediately');
  assert.equal(prevented, false, 'vertical drag never calls preventDefault');

  // Phone horizontal swipe still takes over and calls preventDefault
  pager.emit('touchstart', { touches: [{ clientX: 200, clientY: 400 }], target: main });
  pager.emit('touchmove', { touches: [{ clientX: 160, clientY: 402 }], cancelable: true, preventDefault() { prevented = true; } });
  assert.equal(mob.drag && mob.drag.mode, 'side', 'horizontal swipe enters side mode');
  assert.equal(prevented, true, 'horizontal swipe prevents default');
  pager.emit('touchend', { touches: [] });

  // Switch to duo mode: document has 1 touchmove, pager has 0
  curMode = 'duo';
  globalThis.window.innerWidth = 890;
  mob.layout();
  assert.equal(mob.mode, 'duo');
  assert.equal(document.listenerCount('touchmove'), 1, 'duo mode attaches document touchmove');
  assert.equal(pager.listenerCount('touchmove'), 0, 'duo mode detaches pager touchmove');

  // Duo vertical scroll immediately clears mob.duoDrag
  document.emit('touchstart', { touches: [{ clientX: 200, clientY: 400 }], target: duoLog });
  assert.ok(mob.duoDrag, 'duoDrag initialized on touchstart');
  prevented = false;
  document.emit('touchmove', { touches: [{ clientX: 204, clientY: 430 }], cancelable: true, preventDefault() { prevented = true; } });
  assert.equal(mob.duoDrag, null, 'vertical drag clears duoDrag immediately');
  assert.equal(prevented, false, 'duo vertical drag never calls preventDefault');

  // Duo left-edge swipe still opens MENU drawer
  document.emit('touchstart', { touches: [{ clientX: 120, clientY: 400 }], target: duoLog });
  document.emit('touchmove', { touches: [{ clientX: 180, clientY: 402 }], cancelable: true, preventDefault() { prevented = true; } });
  assert.equal(mob.duoDrag && mob.duoDrag.mode, 'duo', 'duo horizontal swipe enters duo drawer mode');
  assert.equal(mob.duoDrag.side, 'left');
  assert.equal(prevented, true);
  document.emit('touchend', { touches: [] });

  // Back to wide mode: all touchmove listeners detached
  curMode = 'wide';
  globalThis.window.innerWidth = 1280;
  mob.layout();
  assert.equal(document.listenerCount('touchmove'), 0, 'returning to wide detaches document touchmove');
  assert.equal(pager.listenerCount('touchmove'), 0, 'returning to wide detaches pager touchmove');
  ok('Mobile scopes non-passive touchmove listeners per mode and bails out immediately on vertical scroll');
}

await testTranscriptTouchScroll();
await testArenaSwarmThrottling();
await testMobileTouchListeners();
console.log(`\nALL ${passed} CHECKS PASSED`);
