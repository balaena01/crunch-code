// Regression simulation: drives the real arena / audio / fx / economy modules through the
// recorded turn in web/dev/replay.json at 60 fps, with stubbed canvas + WebAudio, while a
// frantic "player" mashes every input. Then it exercises every celebration cue and payout
// finale. Fails (exit 1) if any invariant breaks.
//
//   npm test            (syntax check + this simulation)
//   node scripts/simulate.js --verbose

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const verbose = process.argv.includes('--verbose');
const trace = process.argv.includes('--trace');

// ── stubs ──────────────────────────────────────────────────────────────
let now = 0;
const timers = [];
globalThis.performance = { now: () => now };
globalThis.setInterval = (fn, ms) => {
  const h = { fn, ms, next: now + ms, repeat: true };
  timers.push(h);
  return h;
};
globalThis.setTimeout = (fn, ms = 0) => {
  const h = { fn, ms, next: now + ms, repeat: false };
  timers.push(h);
  return h;
};
globalThis.clearInterval = (h) => {
  const i = timers.indexOf(h);
  if (i >= 0) timers.splice(i, 1);
};
globalThis.clearTimeout = globalThis.clearInterval;
globalThis.ResizeObserver = class {
  observe() {}
};
globalThis.Path2D = class {
  moveTo() {}
  lineTo() {}
  closePath() {}
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const stops = [];
let maxActive = 0;
const param = () => ({
  value: 0,
  setValueAtTime() {},
  exponentialRampToValueAtTime(v) {
    if (!(v > 0)) throw new Error(`exponential ramp to ${v}`);
  },
  setTargetAtTime() {},
  cancelScheduledValues() {},
  linearRampToValueAtTime() {},
});
const audioNode = () => ({
  connect: (n) => n,
  start() {},
  stop(t) {
    stops.push({ node: this, t });
  },
  onended: null,
  frequency: param(),
  detune: param(),
  gain: param(),
  Q: param(),
  pan: param(),
  threshold: param(),
  knee: param(),
  ratio: param(),
  attack: param(),
  release: param(),
  type: '',
  buffer: null,
  curve: null,
  oversample: '',
});
class FakeAudioContext {
  constructor() {
    this.state = 'running';
    this.sampleRate = 8000;
    this.destination = audioNode();
    this.t = 0;
  }
  get currentTime() {
    return this.t;
  }
  createGain() {
    return audioNode();
  }
  createOscillator() {
    return audioNode();
  }
  createBiquadFilter() {
    return audioNode();
  }
  createBufferSource() {
    return audioNode();
  }
  createStereoPanner() {
    return audioNode();
  }
  createConvolver() {
    return audioNode();
  }
  createDynamicsCompressor() {
    return audioNode();
  }
  createWaveShaper() {
    return audioNode();
  }
  createBuffer(ch, len) {
    return { getChannelData: () => new Float32Array(len) };
  }
  resume() {
    return Promise.resolve();
  }
}
globalThis.window = { devicePixelRatio: 1, AudioContext: FakeAudioContext, addEventListener() {}, innerWidth: 1440, innerHeight: 900 };

// like a real canvas, refuse negative / non-finite radii (a browser throws IndexSizeError there)
const radius = (name, ...r) => {
  for (const v of r) if (!(v >= 0) || !Number.isFinite(v)) throw new Error(`canvas ${name}: bad radius ${v}`);
};
const ctx2d = new Proxy(
  {},
  {
    get: (t, k) => {
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} });
      if (k === 'createRadialGradient') return (x0, y0, r0, x1, y1, r1) => (radius(k, r0, r1), { addColorStop() {} });
      if (k === 'arc') return (x, y, r) => radius(k, r);
      if (k === 'ellipse') return (x, y, rx, ry) => radius(k, rx, ry);
      if (k === 'arcTo') return (x1, y1, x2, y2, r) => radius(k, r);
      if (k === 'measureText') return (s) => ({ width: String(s).length * 6 });
      if (k in t) return t[k];
      return () => {};
    },
    set: (t, k, v) => {
      t[k] = v;
      return true;
    },
  },
);
const canvas = { getContext: () => ctx2d, getBoundingClientRect: () => ({ left: 800, top: 80, width: 600, height: 390 }), addEventListener() {}, setPointerCapture() {}, width: 0, height: 0 };

// ── the real modules ───────────────────────────────────────────────────
const { Arena } = await import('../web/js/arena.js');
const { Sfx } = await import('../web/js/audio.js');
const { FX } = await import('../web/js/fx.js');
const { Economy } = await import('../web/js/economy.js');
const { estimateTokens } = await import('../web/js/theme.js');

const failures = [];
const check = (ok, msg) => {
  if (!ok) failures.push(msg);
};

const sfx = new Sfx();
sfx.init();
const econ = new Economy();
const fx = new FX(canvas);
const celebrations = [];
const stamps = [];
let earlyKill = 0;
let maxCombo = 0;
let perfects = 0;
let encounters = 0;

const arena = new Arena(canvas, {
  sfx,
  econ,
  onReward: () => {},
  onScene: () => {},
  onLoot: () => {},
  onCelebrate: (level, title, o) => {
    celebrations.push(`${level}:${title}`);
    sfx.celebrate(level, o.kind, { tier: level });
    fx.celebrate({ x: o.x, y: o.y, level, color: o.color, rainbow: o.rainbow, styles: ['sunburst', 'ripple', 'spiral', 'starfall', 'lightning', 'fireworks', 'marquee', 'fountain'] });
  },
});
const completeCard = arena.completeCard.bind(arena);
arena.completeCard = (c, ok) => {
  stamps.push(`${c.name}:${ok ? 'ok' : 'fail'}`);
  completeCard(c, ok);
};

const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/dev/replay.json'), 'utf8'));
const t0 = events[0].t;
const toolNames = {};
let ei = 0;
const dt = 1 / 60;

try {
  for (let frame = 0; frame < 60 * 45; frame++) {
    now = frame * dt * 1000;
    sfx.ctx.t = now / 1000;
    for (const h of timers.slice()) {
      while (h.next <= now) {
        h.fn();
        if (!h.repeat) {
          timers.splice(timers.indexOf(h), 1);
          break;
        }
        h.next += h.ms;
      }
    }
    for (let i = stops.length - 1; i >= 0; i--) {
      if (stops[i].t <= sfx.ctx.t) {
        const { node } = stops.splice(i, 1)[0];
        if (node.onended) node.onended();
      }
    }
    while (ei < events.length && events[ei].t - t0 <= now) {
      const ev = events[ei++];
      switch (ev.type) {
        case 'prefill.start':
          arena.startPrefill(ev.segments, 120);
          break;
        case 'prefill.end':
          arena.prefillEnd();
          break;
        case 'thinking.delta':
          arena.request('think');
          arena.thinkDelta(ev.text, estimateTokens(ev.text));
          break;
        case 'text.delta': {
          arena.request('write');
          const tok = estimateTokens(ev.text);
          arena.textDelta(ev.text, tok, tok);
          sfx.lootTick();
          break;
        }
        case 'tool.call':
          toolNames[ev.id] = ev.name;
          arena.request('tool');
          arena.toolCall(ev, econ.cardUse(ev.name));
          break;
        case 'tool.result':
          arena.toolResult(ev);
          econ.cardResult(toolNames[ev.id], ev.ok);
          break;
        case 'workflow.start':
          arena.workflowStart(ev.workflow);
          break;
        case 'workflow.update':
          arena.workflowUpdate(ev);
          break;
        case 'workflow.end':
          arena.workflowEnd(ev);
          break;
        case 'approval.request':
          encounters++;
          arena.encounterStart({ tool: ev.tool, name: ev.tool, color: '#ff3b5c', risk: ev.risk, target: ev.target });
          break;
        case 'approval.resolved':
          arena.encounterResolve(ev.decision);
          break;
        case 'turn.end':
          arena.showResult({ time: 20, ttft: 1, tokIn: 5000, tokOut: 300, tokThink: 200, cacheRate: 0.8, tools: 5, raid: true, dopa: 500, rank: 'A' });
          break;
        default:
          break;
      }
    }
    arena.frame(dt);
    fx.frame(dt);
    if (trace && frame % 30 === 0) {
      const c = arena.tl.cur;
      console.log(`t=${(frame / 60).toFixed(1)} scene=${arena.scene} queued=${arena.queued} lock=${(arena.lockUntil - arena.t).toFixed(2)} cur=${c ? `${c.name}:${c.phase}${c.result ? '+res' : ''}` : '-'} queue=[${arena.tl.queue.map((q) => q.name + (q.result ? '+res' : '')).join(',')}] enc=${arena.enc ? arena.enc.state : '-'}`);
    }
    maxActive = Math.max(maxActive, sfx.active || 0);

    // SKILL CAST: a player who clicks the gold zone
    const cast = arena.scene === 'tool' && arena.focusCast();
    if (cast && arena.t >= cast.lockUntil) {
      const d = Math.abs(((((cast.needle - cast.zone.a) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      if (d <= cast.zone.core * 0.3) {
        const before = econ.stats.perfects || 0;
        arena.click({ clientX: 800 + cast.px, clientY: 80 + cast.py }, true);
        perfects += (econ.stats.perfects || 0) - before;
      }
    }
    // RAID: a frantic player using every input
    if (arena.wf && arena.scene === 'workflow') {
      const bp = arena.bossPos();
      const mn = arena.wf.minions[0];
      if (mn && frame % 15 === 0) arena.click({ clientX: 800 + mn.x, clientY: 80 + mn.y });
      if (frame % 5 === 0) arena.click({ clientX: 800 + bp.x, clientY: 80 + bp.y }, frame % 60 !== 0);
      if (frame % 7 === 0) arena.kick(0.5, Math.random() < 0.05, 'あ');
      if (frame % 11 === 0) arena.wheelAttack(200);
      if (frame % 120 === 0) arena.lineAttack(30);
      maxCombo = Math.max(maxCombo, arena.pc.n);
      for (const p of arena.wf.phases) if (p.boss && p.boss.dead && p.status !== 'done' && p.status !== 'failed') earlyKill++;
    }
  }

  // every celebration cue (kind x level) and every payout finale
  for (const kind of ['combo', 'chain', 'level', 'money', 'raid', 'card', 'rank', 'special', 'think', '']) {
    for (let lv = 1; lv <= 5; lv++) {
      sfx.lastBig = 0;
      sfx.blockUntil = 0;
      sfx.celebrate(lv, kind, { tier: lv });
    }
  }
  for (const lv of [1, 2, 3]) {
    sfx.blockUntil = 0;
    check(sfx.jackpotFinale(lv) > 0, `jackpotFinale(${lv}) returned no landing time`);
  }
  for (let i = 0; i < 400; i++) {
    now += 16;
    fx.frame(1 / 60);
  }
} catch (err) {
  failures.push(`exception: ${err.stack || err}`);
}

// ── invariants ─────────────────────────────────────────────────────────
const T = arena.tl;
const wf = arena.wf;
const toolCalls = events.filter((e) => e.type === 'tool.call').length;
check(stamps.length === toolCalls, `expected ${toolCalls} tool stamps, got ${stamps.length} (${stamps.join(', ')})`);
check(stamps.every((s) => s.endsWith(':ok')), `a tool card fizzled unexpectedly: ${stamps.join(', ')}`);
check(T.queue.length === 0 && !T.cur, `theater left ${T.queue.length} queued card(s)${T.cur ? ' + a current card' : ''}`);
check(wf && wf.done, 'raid did not complete');
check(wf && wf.phases.every((p) => p.boss && p.boss.dead), 'not every raid boss was defeated');
check(earlyKill === 0, `player damage killed a boss before its phase finished (${earlyKill} frames)`);
check(arena.wr && arena.wr.jackpots >= 1, 'no jackpot during the answer');
check(arena.th && arena.th.insights > 0, 'no insight words were harvested from the reasoning');
check(!sfx.music, 'raid music still running after the turn');
check(maxActive < 700, `audio voice budget exceeded: ${maxActive} active sources`);
check(fx.rockets.length === 0 && fx.stars.length === 0 && fx.bolts.length === 0 && fx.queue.length === 0, 'fx styles left objects behind');
check(celebrations.length > 0, 'no celebrations fired');
check(encounters > 0 && (!arena.enc || arena.enc.state !== 'wait'), `approval encounters: ${encounters}, last state ${arena.enc && arena.enc.state}`);

const summary = {
  stamps: stamps.join(', '),
  raid: wf && `${wf.doneCount}/${wf.total} members, bosses ${wf.phases.map((p) => (p.boss && p.boss.dead ? '✓' : '✗')).join('')}`,
  loot: arena.wr && `jackpots ${arena.wr.jackpots}, cashouts ${arena.wr.cashouts}`,
  insights: arena.th && arena.th.insights,
  perfects,
  encounters,
  maxCombo,
  celebrations: celebrations.length,
  maxActiveVoices: maxActive,
};

// ── party mode (orchestrator RAID) ─────────────────────────────────────
// Drives web/dev/raid-replay.json (a recorded mock RAID: planner → PARTY SELECT gate → workers
// with BOSS approvals and a retry → review → MERGE TITAN) through the same calls main.js makes,
// with a player clicking lanes, typing and scrolling. Then: joining mid-RAID (orchRestore), a
// benched slot (no hero), and STOP during a worker BOSS.
const party = { stages: [], scenes: new Set(), kos: 0, retries: 0, earlyKill: 0, overCap: 0, encounters: 0, maxQueue: 0, restore: '', benched: '', stop: '' };
function stepFrame() {
  now += dt * 1000;
  sfx.ctx.t = now / 1000;
  for (const h of timers.slice()) {
    while (h.next <= now) {
      h.fn();
      if (!h.repeat) {
        timers.splice(timers.indexOf(h), 1);
        break;
      }
      h.next += h.ms;
    }
  }
  for (let i = stops.length - 1; i >= 0; i--) {
    if (stops[i].t <= sfx.ctx.t) {
      const { node } = stops.splice(i, 1)[0];
      if (node.onended) node.onended();
    }
  }
  arena.frame(dt);
  fx.frame(dt);
  maxActive = Math.max(maxActive, sfx.active || 0);
}
// main.js shows one BOSS dialog at a time and queues the rest; the arena hears every request
function partyDriver() {
  const enc = { active: null, queue: [] };
  const done = new Set();
  const open = (ev) => {
    enc.active = ev;
    party.encounters++;
    arena.encounterStart({ tool: ev.tool, name: ev.tool, color: '#ff3b5c', risk: ev.risk, target: ev.target, worker: ev.worker, id: ev.id });
  };
  const feed = (ev) => {
    switch (ev.type) {
      case 'approval.request':
        arena.orchEvent(ev);
        if (enc.active) enc.queue.push(ev);
        else open(ev);
        party.maxQueue = Math.max(party.maxQueue, enc.queue.length);
        break;
      case 'approval.resolved':
        if (enc.active && enc.active.id === ev.id) {
          arena.encounterResolve(ev.decision);
          enc.active = null;
          if (enc.queue.length) open(enc.queue.shift());
        } else enc.queue = enc.queue.filter((q) => q.id !== ev.id);
        arena.orchEvent(ev);
        break;
      case 'approval.auto':
        arena.orchEvent(ev);
        if (!enc.active) arena.encounterStart({ tool: ev.tool, name: ev.tool, color: '#ff3b5c', risk: ev.risk, target: ev.target, auto: true, worker: ev.worker });
        break;
      case 'text.delta': {
        arena.request('write');
        const tok = estimateTokens(ev.text);
        arena.textDelta(ev.text, tok, tok);
        break;
      }
      case 'turn.end':
        arena.showResult({ time: 40, ttft: null, tokIn: 7000, tokOut: 800, tokThink: 0, cacheRate: null, tools: 0, raid: true, dopa: 300, rank: 'A' });
        break;
      case 'workflow.start':
      case 'workflow.update':
      case 'workflow.end':
      case 'dev.planner':
        arena.partyFeed(ev);
        break;
      default:
        if (ev.type.startsWith('orch.')) arena.orchEvent(ev);
    }
    if ((ev.type === 'orch.dispatch.end' && ev.outcome === 'completed') || (ev.type === 'orch.task' && ev.status === 'completed')) done.add(String(ev.taskId));
  };
  return { feed, done, enc };
}
// play events on their own clock while a frantic player attacks; returns frames played
function playParty(list, { player = true, extra = 6, onFrame = null } = {}) {
  const drv = partyDriver();
  const p0 = list[0].t;
  let i = 0;
  let frame = 0;
  const end = (list[list.length - 1].t - p0) / 1000 + extra;
  for (; frame < end * 60; frame++) {
    while (i < list.length && list[i].t - p0 <= (frame / 60) * 1000) drv.feed(list[i++]);
    stepFrame();
    const P = arena.pm;
    party.scenes.add(arena.scene);
    if (P && party.stages[party.stages.length - 1] !== P.stage) party.stages.push(P.stage);
    if (P) {
      for (const L of P.lanes.values()) {
        if (L.mon && L.mon.dead && !drv.done.has(L.id)) party.earlyKill++;
        if (L.mon && !L.mon.dead && L.mon.dealt > 1000 * 0.95 + 1e-6) party.overCap++;
      }
    }
    if (player && P && arena.scene === 'party' && P.stage === 'field') {
      const live = [...P.lanes.values()].filter((L) => arena.pmLive(L));
      if (live.length) {
        const L = live[frame % live.length];
        const m = arena.pmMonPos(L);
        if (frame % 6 === 0) arena.click({ clientX: 800 + m.x, clientY: 80 + m.y }, frame % 30 !== 0);
        if (frame % 9 === 0) arena.kick(0.5, Math.random() < 0.05, 'a');
        if (frame % 13 === 0) arena.wheelAttack(m.y);
        if (frame % 150 === 0) arena.lineAttack(30);
      }
    }
    if (player && P && P.stage === 'gate' && frame % 40 === 0) arena.click({ clientX: 820, clientY: 200 });
    if (onFrame) onFrame(frame, drv);
  }
  return drv;
}
const partyEvents = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/dev/raid-replay.json'), 'utf8'));
try {
  arena.resetTurn();
  const pmKO = arena.pmKO.bind(arena);
  arena.pmKO = (L, o) => {
    if (L.hero && L.hero.state !== 'ko') party.kos++;
    pmKO(L, o);
  };
  const pmTask = arena.pmTask.bind(arena);
  arena.pmTask = (ev) => {
    if (ev.status === 'dispatched' && ev.attempt > 1) party.retries++;
    pmTask(ev);
  };
  let lanes = null;
  let titanShattered = false;
  playParty(partyEvents, {
    extra: 7,
    onFrame: () => {
      const P = arena.pm;
      if (P) {
        lanes = [...P.lanes.values()];
        if (P.titan && P.titan.shatterAt != null) titanShattered = true;
      }
    },
  });
  const tasks = partyEvents.find((e) => e.type === 'orch.plan').tasks.length;
  const verdicts = partyEvents.filter((e) => e.type === 'orch.verdict').length;
  const want = ['plan', 'deal', 'gate', 'field', 'judge', 'merge', 'finale'];
  check(want.every((s, k) => party.stages.indexOf(s) >= 0 && (k === 0 || party.stages.indexOf(s) > party.stages.indexOf(want[k - 1]))), `party stages out of order: ${party.stages.join(' → ')}`);
  check(!party.scenes.has('boss') && !party.scenes.has('workflow'), `a party turn left the party scene: ${[...party.scenes].join(', ')}`);
  check(lanes && lanes.length === tasks && lanes.every((L) => L.status === 'completed' && L.mon.dead), `party lanes not all cleared: ${lanes && lanes.map((L) => `${L.id}:${L.status}`).join(' ')}`);
  check(lanes && lanes.filter((L) => L.verdict).length === verdicts, `verdict stamps: want ${verdicts}`);
  check(party.kos >= 1 && party.retries >= 1, `the failed first attempt should knock a hero down and a retry hero should run in (KO ${party.kos}, retries ${party.retries})`);
  check(titanShattered, 'the MERGE TITAN did not shatter on merged');
  check(party.earlyKill === 0, `a monster died before its worker finished (${party.earlyKill} frames)`);
  check(party.overCap === 0, `a monster went past the honest cap while its worker was running (${party.overCap} frames)`);
  check(party.encounters >= 4, `worker / merge BOSS encounters on the field: ${party.encounters}`);
  check(arena.scene === 'clear' && !arena.pm && !arena.queued, `after the RAID: scene ${arena.scene}, party ${!!arena.pm}, queued ${arena.queued}`);
  check(!arena.enc || arena.enc.state !== 'wait', 'a party BOSS is still waiting after the RAID');
  check(!sfx.music, 'raid music still running after the party RAID');
  check(arena.armory.items.length === 0, `party attacks left ${arena.armory.items.length} weapon item(s)`);
  for (let k = 0; k < 240; k++) stepFrame();
  check(arena.parts.length === 0 && arena.pops.length === 0 && arena.rings.length === 0, `party FX left behind: ${arena.parts.length} parts, ${arena.pops.length} pops, ${arena.rings.length} rings`);
  arena.kick(0.5, false, 'x');
  for (let k = 0; k < 30; k++) stepFrame();
  check(arena.scene === 'idle', `typing after the result should go back to idle (scene ${arena.scene})`);

  // joining mid-RAID: the backlog up to a moment inside the field, then the live rest
  arena.resetTurn();
  const cut = partyEvents.find((e) => e.type === 'orch.task' && e.attempt === 2).t + 1500;
  const backlog = partyEvents.filter((e) => e.t <= cut);
  const live = partyEvents.filter((e) => e.t > cut);
  check(arena.orchRestore(partyEvents) === false, 'orchRestore should refuse a RAID that already ended');
  const loud = sfx.active || 0;
  const ok = arena.orchRestore(backlog);
  const P = arena.pm;
  const L1 = P && P.lanes.get('t1');
  const L3 = P && P.lanes.get('t3');
  party.restore = P ? `${P.stage} t1:${L1 && L1.status} t3:${L3 && L3.status}#${L3 && L3.hero && L3.hero.attempt}` : 'none';
  check(ok && arena.scene === 'party' && P && P.stage === 'field', `restore should open on the RAID FIELD: ${party.restore}`);
  check(L1 && L1.status === 'completed' && L1.mon.dead && L3 && L3.status === 'running' && L3.hero && L3.hero.attempt === 2, `restored lane state: ${party.restore}`);
  check(arena.pops.length === 0 && arena.parts.length === 0 && (sfx.active || 0) - loud < 40, `restore must be quiet (pops ${arena.pops.length}, parts ${arena.parts.length}, new voices ${(sfx.active || 0) - loud})`);
  for (const ev of backlog.filter((e) => e.type === 'approval.request' && !backlog.some((r) => r.type === 'approval.resolved' && r.id === e.id))) {
    arena.encounterStart({ tool: ev.tool, name: ev.tool, color: '#ff3b5c', risk: ev.risk, target: ev.target, worker: ev.worker, id: ev.id });
  }
  if (live.length) playParty(live.map((e) => ({ ...e })), { extra: 7 });
  check(arena.scene === 'clear' && !arena.pm, `a joined RAID should finish cleanly (scene ${arena.scene})`);

  // a benched slot: every candidate benched → no hero; the task fails without running
  arena.resetTurn();
  const bt = 1795900000000;
  const benchedRun = [
    { t: bt, type: 'orch.start', run: { id: 'rbench', objective: 'bench test', authority: 1, isolation: 'worktree' } },
    { t: bt + 100, type: 'orch.plan', tasks: [{ id: 't1', type: 'research', title: 'Look', level: 0, dependsOn: [], writes: false }, { id: 't2', type: 'implement', title: 'Build', level: 0, dependsOn: [], writes: true }], source: 'model', summary: '' },
    { t: bt + 110, type: 'orch.party', auto: true, tasks: [{ id: 't1', type: 'research', level: 0 }, { id: 't2', type: 'implement', level: 0 }], slots: [{ taskId: 't1', profileId: 'default', modelRef: 'mock/mock-agent' }] },
    { t: bt + 120, type: 'workflow.start', workflow: { id: 'rbench', title: 'RAID', phases: [{ id: 'L0', title: 'PHASE 1', members: [{ id: 't1', label: '🔍 t1 · MOCK AGENT' }, { id: 't2', label: '🔨 t2 · 🪑' }] }, { id: 'REVIEW', members: [{ id: '@review' }] }, { id: 'MERGE', members: [{ id: '@merge' }] }] } },
    { t: bt + 130, type: 'orch.task', taskId: 't2', status: 'failed', note: 'benched' },
    { t: bt + 140, type: 'orch.task', taskId: 't1', status: 'dispatched', dispatchId: 'd1', attempt: 1, modelRef: 'mock/mock-agent' },
    { t: bt + 1500, type: 'workflow.update', id: 'rbench', phaseId: 'L0', memberId: 't1', status: 'running', note: '✦ read_file README.md' },
    { t: bt + 3000, type: 'orch.dispatch.end', dispatchId: 'd1', taskId: 't1', outcome: 'completed', tokens: { in: 900, out: 120 }, ms: 2800 },
    { t: bt + 3010, type: 'orch.task', taskId: 't1', status: 'completed' },
    { t: bt + 3100, type: 'orch.review' },
    { t: bt + 3600, type: 'orch.verdict', taskId: 't1', success: true, score: 0.9 },
    { t: bt + 3600, type: 'orch.verdict', taskId: 't2', success: false, score: 0 },
    { t: bt + 3700, type: 'orch.merge', status: 'none', tasks: [] },
    { t: bt + 3800, type: 'text.delta', text: 'report' },
    { t: bt + 3810, type: 'orch.end', status: 'partial', tokens: { in: 900, out: 120 }, summary: { tasks: [{ id: 't1', status: 'completed', verdict: { success: true, score: 0.9 } }, { id: 't2', status: 'failed', verdict: null }], merge: { status: 'none' }, statsDelta: [] } },
    { t: bt + 3820, type: 'turn.end' },
  ];
  let benchSeen = null;
  // played on a small arena, so the compact drawing paths run too
  const fullRect = canvas.getBoundingClientRect;
  canvas.getBoundingClientRect = () => ({ left: 800, top: 80, width: 320, height: 210 });
  arena.resize();
  playParty(benchedRun, {
    extra: 5,
    onFrame: () => {
      const L = arena.pm && arena.pm.lanes.get('t2');
      if (L) benchSeen = `${L.status}${L.benched ? ' benched' : ''}${L.hero ? ' hero' : ''}`;
    },
  });
  canvas.getBoundingClientRect = fullRect;
  arena.resize();
  party.benched = benchSeen;
  check(benchSeen === 'failed benched', `a benched slot should stay an empty chair: ${benchSeen}`);
  check(arena.scene === 'clear', `benched run should end on the result screen (scene ${arena.scene})`);

  // Ⅱ DRAFT with a REPLAN: the cards are swept off, the planner writes again, a new deal, then CANCEL
  arena.resetTurn();
  const rt = 1795950000000;
  const replanRun = [
    { t: rt, type: 'orch.start', run: { id: 'rplan', objective: 'replan test', authority: 2, isolation: 'serial' } },
    { t: rt + 1500, type: 'orch.plan', tasks: [{ id: 't1', type: 'design', title: 'Sketch', level: 0, dependsOn: [] }, { id: 't2', type: 'ui', title: 'Paint', level: 1, dependsOn: ['t1'] }], source: 'model', summary: 'first' },
    { t: rt + 1510, type: 'orch.party.request', gate: { gateId: 'g1', authority: 2, tasks: [], slots: [{ taskId: 't1', modelRef: 'codex/gpt-5' }], roster: { models: [{ modelRef: 'mock/mock-agent', label: 'Mock', ready: true }, { modelRef: 'codex/gpt-5', label: 'GPT-5', ready: true, benched: true }] } } },
    { t: rt + 3500, type: 'orch.party.resolved', gateId: 'g1', action: 'replan' },
    { t: rt + 3600, type: 'dev.planner', ev: { type: 'thinking.delta', text: 'Split the login into form, styles and tests ' } },
    { t: rt + 5000, type: 'orch.plan', tasks: [{ id: 't1', type: 'debug', title: 'Find it', level: 0 }, { id: 't2', type: 'test', title: 'Prove it', level: 1 }, { id: 't3', type: 'docs', title: 'Write it up', level: 1 }, { id: 't4', type: 'custom-x', title: 'Custom', level: 2 }], source: 'model', summary: 'second' },
    { t: rt + 5010, type: 'orch.party.request', gate: { gateId: 'g2', authority: 2, tasks: [], slots: [], roster: { models: [] } } },
    { t: rt + 7000, type: 'orch.party.resolved', gateId: 'g2', action: 'cancel' },
    { t: rt + 7100, type: 'text.delta', text: 'cancelled' },
    { t: rt + 7110, type: 'orch.end', status: 'cancelled', tokens: { in: 0, out: 0 }, summary: { tasks: [], merge: { status: 'none' }, statsDelta: [] } },
    { t: rt + 7120, type: 'turn.end' },
  ];
  let replanSeen = '';
  playParty(replanRun, {
    extra: 4,
    onFrame: () => {
      const P = arena.pm;
      if (P) replanSeen = `${P.stage}:${P.lanes.size}${P.cancelled != null ? ':cancel' : ''}`;
    },
  });
  check(replanSeen === 'finale:4:cancel' && arena.scene === 'clear', `replan + cancel should end on a cancelled finale with the new plan: ${replanSeen} (scene ${arena.scene})`);

  // STOP during a worker BOSS: orch.end aborted while the dialog is up
  arena.resetTurn();
  const stopAt = partyEvents.find((e) => e.type === 'approval.request').t + 300;
  const stopped = partyEvents.filter((e) => e.t <= stopAt);
  stopped.push({ t: stopAt + 200, type: 'orch.end', status: 'aborted', tokens: { in: 0, out: 0 }, summary: { tasks: [], merge: { status: 'none' }, statsDelta: [] } });
  const drv = playParty(stopped, { player: false, extra: 0.5 });
  if (drv.enc.active) arena.encounterResolve('deny'); // finishTurn closes the dialog as a dodge
  arena.showResult({ time: 9, ttft: null, tokIn: 0, tokOut: 0, tokThink: 0, cacheRate: null, tools: 0, raid: true, dopa: 0, rank: 'C', aborted: true });
  for (let k = 0; k < 60 * 4; k++) stepFrame();
  party.stop = `${arena.scene}${arena.pm ? ' +party' : ''}`;
  check(arena.scene === 'clear' && !arena.pm && (!arena.enc || arena.enc.state !== 'wait'), `STOP during a BOSS should end on the result screen: ${party.stop}`);
} catch (err) {
  failures.push(`party exception: ${err.stack || err}`);
}
// an equipment's card (equipments.js): the looks it brings win over the name guess; the card shows its
// emblem (a disc in the equipment's colour), its own art instead of the icon, and the tool's own name
{
  const { registerCard, rarityOf } = await import('../web/js/theme.js');
  const { actKind } = await import('../web/js/theater.js');
  registerCard('calc/add', { rarity: 4, act: 'forge' });
  check(rarityOf('calc/add').tier === 4 && actKind('calc/add') === 'forge', 'an equipment card look sets the rarity and the act');
  check(actKind('calc/list_issues') === 'scan' && rarityOf('calc/read_page').tier === 1, 'without a look, an equipment tool is guessed from its own name');
  const calls = [];
  const rec = new Proxy(
    {},
    {
      get: (t, k) => {
        if (k === 'measureText') return (s) => ({ width: String(s).length * 6 });
        if (k in t) return t[k];
        return (...a) => calls.push([k, a]);
      },
      set: (t, k, v) => {
        t[k] = v;
        if (k === 'fillStyle') calls.push(['fillStyle=', [v]]);
        return true;
      },
    },
  );
  const art = { complete: true, naturalWidth: 16 };
  arena.drawCard(rec, { name: 'calc/add', label: '', r: rarityOf('calc/add'), equip: { id: 'calc', name: 'Calc', icon: '🧮', color: '#ffe34d' }, art, charge: 0, kick: 0, level: 1, uses: 1 }, 120, 170);
  check(calls.some(([k, a]) => k === 'drawImage' && a[0] === art), "an equipment card draws the equipment's own art");
  check(calls.some(([k, a]) => k === 'fillStyle=' && a[0] === '#ffe34d'), "the emblem is in the equipment's colour");
  check(calls.some(([k, a]) => k === 'fillText' && a[0] === 'add') && !calls.some(([k, a]) => k === 'fillText' && a[0] === 'calc/add'), 'the card shows the tool name without the equipment id');
  // equipment_tools plays the bag: it shakes while the lookup runs, then the tools it found fly out
  const { createAct } = await import('../web/js/theater.js');
  check(actKind('equipment_tools') === 'rummage', 'equipment_tools is the bag act');
  const env = { sfx, beat() {}, pop() {}, complete() {} };
  const act = createAct({ name: 'equipment_tools', kind: 'rummage', r: rarityOf('equipment_tools'), label: 'calc', args: {}, equip: null }, env);
  const box = { x: 0, y: 0, w: 300, h: 200, cx: 150, cy: 100 };
  for (let i = 0; i < 30; i++) {
    act.update(1 / 60, box);
    act.draw(ctx2d);
  }
  act.startPayoff({ ok: true, output: '{"tool":"calc/add","description":"x"}\n{"tool":"calc/echo"}\ncalc/slow' });
  let frames = 0;
  while (!act.finished && frames < 240) {
    act.update(1 / 60, box);
    act.draw(ctx2d);
    frames++;
  }
  check(act.finished && act.total === 3 && act.stampText() === '3 TOOLS' && act.items.map((x) => x.name).join() === 'add,echo,slow', `the bag finds the tools and stamps (${act.total} tools, ${frames} frames)`);
  check(frames < 90, `the bag is quick: done in ${(frames / 60).toFixed(2)} s`);
  // FORGING: the hammer lands on the anvil at the beat and is raised above it in between (it used to swing up
  // from below). The head sits 66 px out along a left-pointing handle: its height is -66 · sin(angle)
  const forge = createAct({ name: 'Edit', kind: 'forge', r: rarityOf('Edit'), label: 'a.js', args: {}, equip: null }, env);
  const swing = forge.constructor.swing;
  const headY = (p) => -66 * Math.sin(swing(p));
  check(typeof swing === 'function' && Math.abs(headY(0)) < 0.5 && headY(0.6) < -40 && [0.2, 0.4, 0.6, 0.8, 0.9].every((p) => headY(p) < 0), `the forge hammer comes down from above (head y at p=0 ${swing ? headY(0).toFixed(1) : '?'}, p=0.6 ${swing ? headY(0.6).toFixed(1) : '?'})`);
  // the short description of a tool call: the argument that says what it works on, never "false"
  const { argsLabel } = await import('../web/js/theme.js');
  const edit = argsLabel(JSON.stringify({ replace_all: false, file_path: 'C:\\Users\\me\\project\\web\\js\\arena.js', old_string: 'a', new_string: 'b' }));
  check(edit.endsWith('arena.js') && !/false/.test(edit), `Claude Code Edit shows its file, not "false" (${edit})`);
  check(argsLabel({ command: 'npm test', run_in_background: true }) === 'npm test' && argsLabel({ verbose: true, n: 3 }) === '' && argsLabel({ url: 'https://example.com/x', timeout: 30 }) === 'https://example.com/x', 'a command / url wins; true, false and numbers alone are never the label');
  const longPath = argsLabel({ path: `/home/me/${'deep/'.repeat(20)}file.txt` });
  check(longPath.startsWith('…') && longPath.endsWith('file.txt') && longPath.length <= 48, `a long path keeps its end (${longPath})`);
}
// ── waiting for the AI, a thinking block without text, a long tool, the tap line ──
// What a phone showed during an Opus 5.5 turn: PREFILL, then a thinking block that sends no text, then a
// Bash that runs for a minute. Nothing may look or sound stopped, and the tap line must match the scene.
const waits = { thinkPulses: 0, waitTicks: 0, castPulses: 0, marks: [], coreReward: 0, hints: {} };
try {
  const { hasKey } = await import('../web/js/i18n.js');
  const count = (name, fn) => {
    const orig = sfx[name].bind(sfx);
    sfx[name] = (...a) => {
      fn(...a);
      return orig(...a);
    };
  };
  count('thinkPulse', () => waits.thinkPulses++);
  count('waitTick', () => waits.waitTicks++);
  count('castPulse', () => waits.castPulses++);
  count('grandStage', (s) => waits.marks.push(s));
  count('grandRelease', (s) => (waits.release = s));
  const frames = (sec, quiet = null) => {
    for (let k = 0; k < sec * 60; k++) {
      if (quiet) arena.waiting(quiet());
      stepFrame();
    }
  };
  arena.resetTurn();
  arena.lockUntil = 0;
  arena.setScene('idle');
  const hint = () => {
    const h = arena.tapHint();
    waits.hints[arena.scene] = h.tap;
    check(hasKey(h.tap) && (!h.hold || hasKey(h.hold)), `tap line: ${h.tap} / ${h.hold} must be in the locale files`);
    return h;
  };
  check(hint().tap === 'arena.tap.strike', `idle: the tap line says a tap earns Cr (${arena.tapHint().tap})`);
  // PREFILL: hit the wall, hold for rapid hits
  arena.startPrefill([{ label: 'PROMPT', tokens: 595, cached: false }], 100);
  frames(0.3);
  const hp = hint();
  check(arena.scene === 'prefill' && hp.tap === 'arena.tap.prefill' && hp.hold === 'arena.tap.rapid', `prefill tap line: ${hp.tap} / ${hp.hold}`);
  // the prefill ends with the start of a thinking block; no text and no other event follows
  arena.prefillEnd();
  frames(1);
  check(arena.tapHint().tap === 'arena.tap.prefillDone', `after the walls: ${arena.tapHint().tap}`);
  arena.waiting(1);
  check(!arena.waitShown(), 'one quiet second is not a wait yet');
  let quietFrom = arena.t;
  frames(6, () => arena.t - quietFrom);
  check(arena.waitShown() && waits.waitTicks >= 2, `the stopped BREAKTHROUGH screen says WAITING after 3 s and ticks every 2 s (${waits.waitTicks} ticks in 6 s)`);
  arena.request('think');
  arena.thinkStart();
  quietFrom = arena.t;
  frames(12, () => arena.t - quietFrom);
  check(arena.scene === 'think' && arena.thinkBlind && !arena.waitShown(), `a thinking block without text is the THINK scene with its own count (scene ${arena.scene}, blind ${arena.thinkBlind})`);
  check(waits.thinkPulses >= 4, `thinking without text pulses every 2.5 s (${waits.thinkPulses} in 12 s)`);
  const ht = hint();
  check(ht.tap === 'arena.tap.thinkCore', `thinking without stars: the tap line points at the core (${ht.tap})`);
  const onReward = arena.onReward;
  arena.onReward = (amount) => (waits.coreReward += amount);
  arena.click({ clientX: 800 + arena.w / 2, clientY: 80 + arena.h * 0.5 });
  arena.onReward = onReward;
  arena.hold = null;
  check(waits.coreReward > 0, 'a tap on the core pays while the thinking text does not come');
  arena.thinkEnd();
  check(!arena.thinkBlind && arena.th.lastSecs >= 11.9, `thinkEnd closes the block (${arena.th.lastSecs && arena.th.lastSecs.toFixed(1)} s)`);
  // a Bash that runs for 65 s: a tick every 2.5 s and a GRAND CAST stage at 4, 10, 20, 35 and 55 s, a drone
  // under it, and a release that pays by the stage when the result comes
  const celebBefore = celebrations.length;
  arena.toolCall({ id: 'long1', name: 'Bash', args: JSON.stringify({ command: 'npm test' }) }, { level: 1 });
  arena.request('tool');
  quietFrom = arena.t;
  frames(65, () => arena.t - quietFrom);
  const c = arena.tl.cur;
  check(arena.scene === 'tool' && c && c.phase === 'work' && !arena.waitShown(), `a running tool card keeps the stage and counts the time itself (scene ${arena.scene}, ${c && c.phase})`);
  check(waits.marks.join() === '1,2,3,4,5' && c && c.grand === 5, `GRAND CAST stages at 4, 10, 20, 35, 55 s (${waits.marks.join()})`);
  const grandCelebs = celebrations.slice(celebBefore).filter((x) => /MANA SURGE|TWIN CIRCLE|PILLARS|GRAND CIRCLE|ARCANE STORM/.test(x));
  check(grandCelebs.map((x) => x.split(':')[0]).join() === '1,2,3,4,5', `each GRAND CAST stage is a celebrate() of its level (${grandCelebs.join(' | ')})`);
  check(!!sfx.drone && sfx.drone.level === 5, `the drone runs under the growing spell at its stage (${sfx.drone && sfx.drone.level})`);
  check(waits.castPulses >= 24, `a tick every 2.5 s while it runs (${waits.castPulses} in 65 s)`);
  check(arena.tapHint().tap === 'arena.tap.tool', `tool tap line: ${arena.tapHint().tap}`);
  const stampsBefore = stamps.length;
  const looted = [];
  const onLoot = arena.onLoot;
  arena.onLoot = (o) => looted.push(o.amount);
  arena.toolResult({ id: 'long1', ok: true, summary: 'exit 0', output: 'ok 1\nok 2' });
  arena.waiting(0);
  frames(3);
  arena.onLoot = onLoot;
  const { grandBonus } = await import('../web/js/arena.js');
  check(stamps.length === stampsBefore + 1 && !arena.tl.cur, 'the long card still lands its stamp when the result comes');
  check(waits.release === 5 && looted.includes(grandBonus(5, econ.effect('dividend'))) && grandBonus(5) > grandBonus(1) * 10 && !sfx.drone, `the spell is released and pays by its stage, and the drone stops (release LV ${waits.release}, loot ${looted.join('/')})`);
  // write / boss lines, and no wait while a BOSS waits on you
  arena.request('write');
  arena.textDelta('hello world', 3, 3);
  frames(0.5);
  check(hint().tap === 'arena.tap.write', `write tap line: ${arena.tapHint().tap}`);
  arena.encounterStart({ tool: 'run_command', name: 'run_command', color: '#ff3b5c', risk: 'medium', target: 'rm -rf x' });
  arena.waiting(30);
  check(arena.scene === 'boss' && !arena.waitShown() && hint().tap === 'arena.tap.boss', `a BOSS shows no WAITING and its tap line says the buttons answer (${arena.scene}, ${arena.tapHint().tap})`);
  arena.encounterResolve('deny');
  arena.waiting(0);
  frames(2);
  arena.resetTurn();
  arena.setScene('idle');
  frames(1);
} catch (err) {
  failures.push(`waiting exception: ${err.stack || err}`);
}
// TAP RUSH: every scene pays a tap; taps less than 1 s apart climb steps that multiply the Cr and are each a
// celebrate() of their level. CAST CHAIN: needle hits in a row multiply; a miss halves the chain and still pays.
const rush = { amounts: [], scenesPaid: [], cast: '' };
try {
  const { RUSH, CAST, castStage } = await import('../web/js/arena.js');
  const paid = [];
  const onReward = arena.onReward;
  arena.onReward = (amount, x, y, crit, stage) => paid.push({ amount, crit, stage });
  const tap = (x = 300, y = 200) => {
    arena.click({ clientX: 800 + x, clientY: 80 + y });
    arena.hold = null;
  };
  const step = (sec) => {
    for (let k = 0; k < sec * 60; k++) stepFrame();
  };
  const crit = econ.effect.bind(econ);
  econ.effect = (k) => (k === 'crit' ? 0 : crit(k)); // no random crits here: the amounts are checked
  arena.resetTurn();
  arena.lockUntil = 0;
  arena.setScene('idle');
  step(1.5);
  const celebBefore = celebrations.length;
  for (let i = 0; i < 25; i++) {
    tap();
    step(0.1);
  }
  const amounts = paid.map((p) => p.amount);
  rush.amounts = amounts.join(',');
  const steps = celebrations.slice(celebBefore).filter((x) => /RUSH!|BARRAGE!/.test(x));
  check(paid.length === 25 && amounts[0] >= 1 && amounts[24] >= amounts[0] * RUSH[2].mult && arena.rush.stage === 2, `25 quick taps reach BARRAGE and each tap pays more (${amounts.join(',')}, step ${arena.rush.stage})`);
  check(steps.map((x) => x.split(':')[0]).join() === '1,2', `RUSH and BARRAGE are celebrate() levels 1 and 2 (${steps.join(' | ')})`);
  check(arena.impacts.length > 0, `the taps leave impact flashes (${arena.impacts.length})`);
  step(1.3);
  tap();
  check(arena.rush.n === 1, `a pause over 1 s starts a new rush (n ${arena.rush.n})`);
  // every scene pays (the old "no effect" scenes included)
  const scenes = [['idle', () => arena.setScene('idle')], ['clear', () => arena.showResult({ time: 1, ttft: 1, tokIn: 1, tokOut: 1, tokThink: 0, cacheRate: null, tools: 0, raid: false, dopa: 1, rank: 'C' })], ['boss', () => arena.encounterStart({ tool: 'run_command', name: 'x', color: '#ff3b5c', risk: 'medium', target: 'ls' })], ['swarm', () => arena.setScene('swarm')], ['write', () => { arena.setScene('write'); arena.textDelta('abc', 1, 1); }], ['think', () => arena.setScene('think')], ['tool', () => arena.setScene('tool')]];
  for (const [name, open] of scenes) {
    arena.lockUntil = 0;
    open();
    step(1.2);
    const before = paid.length;
    tap(80, 120);
    if (paid.length === before + 1 && paid[paid.length - 1].amount > 0) rush.scenesPaid.push(name);
    if (name === 'boss') arena.encounterResolve('deny');
  }
  check(rush.scenesPaid.length === scenes.length, `a tap pays in every scene (${rush.scenesPaid.join(', ')} of ${scenes.map((s) => s[0]).join(', ')})`);
  // reduced motion: the same Cr and sound, no shake / flash / impact
  arena.reduceMotion = true;
  arena.impacts.length = 0;
  const shake0 = (arena.shake = 0);
  step(1.2);
  tap();
  check(arena.impacts.length === 0 && arena.shake === shake0 && paid[paid.length - 1].amount > 0, 'with reduced motion a tap still pays, without impact flash or shake');
  arena.reduceMotion = false;
  // CAST CHAIN on the SKILL CAST ring
  arena.resetTurn();
  arena.lockUntil = 0;
  arena.toolCall({ id: 'cast1', name: 'Bash', args: JSON.stringify({ command: 'sleep 9' }) }, { level: 1 });
  arena.request('tool');
  step(1.5);
  const card = arena.tl.cur;
  const hitNow = (perfect = true) => {
    card.lockUntil = 0;
    card.needle = perfect ? card.zone.a : (card.zone.a + Math.PI) % (Math.PI * 2);
    const before = paid.length;
    tap(20, 20);
    return paid.slice(before)[0];
  };
  const castCelebBefore = celebrations.length;
  const hits = [];
  for (let i = 0; i < 6; i++) {
    hits.push(hitNow(true));
    step(0.05);
  }
  const chainAt6 = arena.tl.cast.chain;
  const graze = hitNow(false);
  const castSteps = celebrations.slice(castCelebBefore).filter((x) => /CAST CHAIN/.test(x));
  rush.cast = `chain ${chainAt6} → miss → ${arena.tl.cast.chain}, hits ${hits.map((h) => h && h.amount).join('/')}, graze ${graze && graze.amount}`;
  check(card && chainAt6 === 6 && arena.tl.cast.stage === castStage(3) && arena.tl.cast.chain === 3 && graze && graze.amount > 0, `six hits make a chain of 6, a miss halves it and still pays (${rush.cast})`);
  check(hits[5] && hits[0] && hits[5].amount >= hits[0].amount * CAST[2].mult, `hits pay more as the chain grows (${hits.map((h) => h && h.amount).join('/')})`);
  check(castSteps.map((x) => x.split(':')[0]).join() === '1,2', `CAST CHAIN steps are celebrate() levels 1 and 2 (${castSteps.join(' | ')})`);
  check(card && card.omega <= 4.2 && card.zone.w >= 0.6, `the needle stays at an easy pace and the zone stays wide enough (ω ${card && card.omega.toFixed(2)}, zone ${card && card.zone.w.toFixed(2)})`);
  arena.toolResult({ id: 'cast1', ok: true, summary: 'exit 0', output: 'done' });
  step(3);
  econ.effect = crit;
  arena.onReward = onReward;
  arena.resetTurn();
  arena.setScene('idle');
  step(1);
} catch (err) {
  failures.push(`tap rush exception: ${err.stack || err}`);
}
// off screen (a phone's other page): nothing is drawn, but the sounds and the effects keep their time, and the
// first frame back on screen is drawn
const unseen = { coins: 0, waitTicks: 0, draws: 0, off: null, back: null };
{
  const step = (sec) => {
    for (let k = 0; k < sec * 60; k++) stepFrame();
  };
  const backdrop = arena.sea.backdrop;
  const coin = sfx.coin;
  const waitTick = sfx.waitTick;
  const waitsTicks = waits.waitTicks; // sfx.waitTick also counts for the waiting summary above: kept as it was
  arena.sea.backdrop = (...a) => {
    unseen.draws++;
    return backdrop.apply(arena.sea, a);
  };
  sfx.coin = (...a) => {
    unseen.coins++;
    return coin.apply(sfx, a);
  };
  sfx.waitTick = (...a) => {
    unseen.waitTicks++;
    return waitTick.apply(sfx, a);
  };
  try {
    arena.resetTurn();
    arena.lockUntil = 0;
    arena.setScene('idle');
    step(0.5);
    arena.setSeen(false);
    const drawsBefore = unseen.draws;
    // a RESULT with a SCORE of 4 factors: a coin as each one appears
    arena.showResult({ time: 5, ttft: 1, tokIn: 100, tokOut: 50, tokThink: 0, cacheRate: null, tools: 1, raid: false, dopa: 10, rank: 'A', score: { power: 10, mult: 1.2, battle: 1.5, rank: 'A', rankMult: 2, streak: 0, streakMult: 1, score: 36 } });
    step(3);
    check(arena.scene === 'clear' && unseen.coins === 4, `off screen, the RESULT still plays a coin for each SCORE factor (${arena.scene}, ${unseen.coins} of 4)`);
    check(arena.wipe === 0, `off screen, the scene wipe still runs out (${arena.wipe.toFixed(2)})`);
    // the WAITING tick every 2 s
    arena.setScene('write');
    arena.textDelta('abc', 1, 1);
    for (let k = 0; k < 6 * 60; k++) {
      arena.waiting(4 + k / 60);
      stepFrame();
    }
    check(unseen.waitTicks >= 2, `off screen, WAITING still ticks (${unseen.waitTicks} in 6 s)`);
    unseen.off = unseen.draws - drawsBefore;
    check(unseen.off === 0, `off screen, nothing is drawn (${unseen.off} frames drawn)`);
    arena.waiting(0);
    arena.setSeen(true);
    stepFrame();
    unseen.back = unseen.draws - drawsBefore;
    check(unseen.back === 1, `back on screen, the next frame is drawn (${unseen.back})`);
  } catch (err) {
    failures.push(`off-screen exception: ${err.stack || err}`);
  }
  arena.sea.backdrop = backdrop;
  sfx.coin = coin;
  sfx.waitTick = waitTick;
  waits.waitTicks = waitsTicks;
  arena.setSeen(true);
  arena.resetTurn();
  arena.setScene('idle');
  step(1);
}
// the battle clock stops while the AI is quiet: the COMBO does not run out (heat.js)
{
  const doc = globalThis.document;
  globalThis.document = { body: { classList: { toggle() {} } }, documentElement: { classList: { contains: () => false } } };
  try {
    const { Heat } = await import('../web/js/heat.js');
    const root = { dataset: {}, style: { setProperty() {} } };
    const h = new Heat({ root });
    h.start({ power: 100, mult: 1 });
    h.hit(0.4);
    h.hit(0.4);
    const tick = (sec, waiting) => {
      for (let k = 0; k < sec * 60; k++) h.tick(1 / 60, { waiting });
    };
    tick(1, false);
    const battle = h.battle;
    tick(45, true);
    check(h.combo === 2 && h.battle === battle, `45 s of waiting keeps the COMBO and BATTLE (combo ${h.combo}, battle ${h.battle.toFixed(2)} vs ${battle.toFixed(2)})`);
    tick(7, false);
    check(h.combo === 0, `without the wait the COMBO still runs out after its window (combo ${h.combo})`);
    waits.heat = `combo kept through 45 s of waiting`;
  } catch (err) {
    failures.push(`heat exception: ${err.stack || err}`);
  }
  if (doc === undefined) delete globalThis.document;
  else globalThis.document = doc;
}
check(maxActive < 700, `audio voice budget exceeded in party mode: ${maxActive} active sources`);
check(fx.rockets.length === 0 && fx.stars.length === 0 && fx.bolts.length === 0 && fx.queue.length === 0, 'fx styles left objects behind after the party RAID');

Object.assign(summary, {
  party: `${party.stages.join('→')} · KO ${party.kos} · retry ${party.retries} · BOSS ${party.encounters} (queue ${party.maxQueue})`,
  partyJoin: party.restore,
  partyBenched: party.benched,
  partyStop: party.stop,
  waiting: `wait ticks ${waits.waitTicks} · think pulses ${waits.thinkPulses} · cast ticks ${waits.castPulses} · grand stages ${waits.marks.join('/')} · release LV ${waits.release} · ${waits.heat || 'heat ?'}`,
  tapRush: `amounts ${rush.amounts} · paid in ${rush.scenesPaid.join('/')} · ${rush.cast}`,
  offScreen: `RESULT coins ${unseen.coins} · wait ticks ${unseen.waitTicks} · frames drawn off screen ${unseen.off} · back on screen ${unseen.back}`,
  maxActiveVoices: maxActive,
});

if (verbose) console.log(JSON.stringify({ ...summary, celebrationList: celebrations }, null, 2));
else console.log(Object.entries(summary).map(([k, v]) => `  ${k}: ${v}`).join('\n'));
if (failures.length) {
  console.error(`\n✗ ${failures.length} check(s) failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\n✓ simulation passed');
