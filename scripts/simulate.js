// Regression simulation: drives the real arena / audio / fx / economy modules through the
// recorded turn in web/dev/replay.json at 60 fps, with stubbed canvas + WebAudio, while a
// frantic "player" mashes every input. Then it exercises every celebration cue and payout
// finale. Fails (exit 1) if any invariant breaks.
//
//   npm test            (syntax check + this simulation)
//   node scripts/simulate.js --verbose
//   node scripts/simulate.js --coverage   also list the Arena methods this run never calls (Issue #8: what a split of
//                                         arena.js cannot be checked by here)

// FIRST: a test's own data folder (CRUNCH_DATA_DIR), should any module it loads read one (docs/testing.md)
import './lib/test-env.mjs';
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
// --coverage: every own method and getter of Arena.prototype counts its calls (the wrapper calls the same function
// with the same this and arguments). Without the flag nothing is wrapped
const coverage = process.argv.includes('--coverage') ? new Map() : null;
if (coverage) {
  const proto = Arena.prototype;
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name === 'constructor') continue;
    const d = Object.getOwnPropertyDescriptor(proto, name);
    coverage.set(name, 0);
    const count = () => coverage.set(name, coverage.get(name) + 1);
    if (typeof d.value === 'function') {
      const fn = d.value;
      d.value = function (...args) {
        count();
        return fn.apply(this, args);
      };
    }
    if (d.get) {
      const get = d.get;
      d.get = function () {
        count();
        return get.call(this);
      };
    }
    if (d.set) {
      const set = d.set;
      d.set = function (v) {
        count();
        return set.call(this, v);
      };
    }
    Object.defineProperty(proto, name, d);
  }
}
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
          arena.toolResult(ev); // the card's ✓ / ✗ is counted by the server (server/progress.js)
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
  let partyBgmSeen = false;
  const partyPayouts = [];
  const origPartyPayout = arena.onPartyPayout;
  arena.onPartyPayout = (total, tier) => partyPayouts.push({ total, tier });
  const partyStats = { beams: 0, buffs: 0, cutins: 0, crossfire: 0, maxShake: 0, chain: 0, charge: 0, orbs: 0, cheers: 0, waves: 0, kills: 0, multi: 0, wipes: 0, bossDying: false, bossBooms: 0, bossDetonated: false, bossCollapseDur: 0, bossStartX: 0, bossLandX: 0, tally: null };
  let partyOrbTapped = false;
  let partyHeroTapped = false;
  playParty(partyEvents, {
    extra: 7,
    onFrame: (fr) => {
      if (sfx.music) partyBgmSeen = true;
      const P = arena.pm;
      if (P) {
        lanes = [...P.lanes.values()];
        if (P.titan && P.titan.shatterAt != null) titanShattered = true;
        partyStats.beams = Math.max(partyStats.beams, P.beamCount || 0);
        partyStats.buffs = Math.max(partyStats.buffs, P.buffCount || 0);
        partyStats.cutins = Math.max(partyStats.cutins, P.cutinCount || 0);
        partyStats.crossfire = Math.max(partyStats.crossfire, P.crossfireCount || 0);
        partyStats.maxShake = Math.max(partyStats.maxShake, P.maxShake || 0);
        partyStats.chain = Math.max(partyStats.chain, (P.chain && P.chain.best) || 0);
        partyStats.charge = Math.max(partyStats.charge, P.charge || 0);
        partyStats.orbs = Math.max(partyStats.orbs, P.orbsGot || 0);
        partyStats.cheers = Math.max(partyStats.cheers, P.cheers || 0);
        partyStats.waves = Math.max(partyStats.waves, P.wave || 0);
        partyStats.kills = Math.max(partyStats.kills, P.kills || 0);
        partyStats.multi = Math.max(partyStats.multi, P.multiKills || 0);
        partyStats.wipes = Math.max(partyStats.wipes, P.wipes || 0);
        if (P.finalBoss && P.finalBoss.active) {
          if (!partyStats.bossStartX) partyStats.bossStartX = P.finalBoss.x;
          if (P.finalBoss.landed && !partyStats.bossLandX) partyStats.bossLandX = P.finalBoss.x;
          if (P.finalBoss.phase === 'dying') partyStats.bossDying = true;
          partyStats.bossBooms = Math.max(partyStats.bossBooms, P.finalBoss.boomCount || 0);
          if (P.finalBoss.detonated) {
            partyStats.bossDetonated = true;
            partyStats.bossCollapseDur = P.finalBoss.detonatedAt - P.finalBoss.burstAt;
          }
        }
        if (P.tally) partyStats.tally = { kind: P.tally.kind, rows: P.tally.rows.length, done: P.tally.rows.filter((r) => r.done).length, out: P.tally.out, paid: P.tally.paid, reward: P.tally.reward, tier: P.tally.tier };
        // spawn and tap a LUCKY DATA gold orb + cheer a live hero on the RAID FIELD
        if (P.stage === 'field' && !partyOrbTapped && fr > 360) {
          if (!P.orbs.length) {
            P.orbAt = arena.t - 0.1;
          } else {
            const o = P.orbs[0];
            arena.click({ clientX: 800 + o.x, clientY: 80 + o.y }, false);
            partyOrbTapped = true;
          }
        }
        if (P.stage === 'field' && partyOrbTapped && !partyHeroTapped && fr > 420) {
          const liveL = lanes.find((L) => arena.pmLive(L) && L.hero);
          if (liveL) {
            const hp = arena.pmHeroCenter(liveL);
            arena.click({ clientX: 800 + hp.x, clientY: 80 + hp.y }, false);
            partyHeroTapped = true;
          }
        }
      }
    },
  });
  arena.onPartyPayout = origPartyPayout;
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
  check(!partyBgmSeen && !sfx.music, 'RAID must not start a BGM loop (crisp SE only)');
  check(partyStats.waves >= 2 && partyStats.kills >= 20 && partyStats.multi >= 2 && partyStats.wipes >= 1, `RAID sweeps diverse lane enemy waves with multi-kills and full wipes (${JSON.stringify({ waves: partyStats.waves, kills: partyStats.kills, multi: partyStats.multi, wipes: partyStats.wipes })})`);
  check(partyStats.bossDying && partyStats.bossDetonated && partyStats.bossBooms >= 6 && partyStats.bossCollapseDur >= 0.95, `RAID Final Titan collapses through ~1.1s of chained explosions before colossal detonation (${JSON.stringify({ dying: partyStats.bossDying, booms: partyStats.bossBooms, dur: Number(partyStats.bossCollapseDur.toFixed(2)), detonated: partyStats.bossDetonated })})`);
  check(partyStats.bossStartX > arena.w * 0.9 && partyStats.bossLandX > arena.w * 0.55 && partyStats.bossLandX < arena.w - 20, `RAID Final Titan enters horizontally from right edge and lands center-right (startX ${Math.round(partyStats.bossStartX)}, landX ${Math.round(partyStats.bossLandX)}, w ${arena.w})`);
  check(partyStats.beams >= 12 && partyStats.buffs >= 3 && partyStats.cutins >= 3 && partyStats.crossfire >= 1, `RAID combat fires rapid lasers, mutual buffs, worker cut-ins and team CROSSFIRE (beams ${partyStats.beams}, buffs ${partyStats.buffs}, cutins ${partyStats.cutins}, crossfire ${partyStats.crossfire})`);
  check(partyStats.maxShake >= 20 && partyStats.chain >= 10 && partyStats.charge > 0, `RAID delivers palpable screen shake, CHAIN and FINISH CHARGE (shake ${partyStats.maxShake}, chain ×${partyStats.chain}, charge ${Math.round(partyStats.charge)})`);
  check(partyStats.orbs >= 1 && partyStats.cheers >= 1, `RAID LUCKY DATA orb and hero cheer tap work (orbs ${partyStats.orbs}, cheers ${partyStats.cheers})`);
  check(partyStats.tally && partyStats.tally.kind === 'win' && partyStats.tally.done === partyStats.tally.rows && partyStats.tally.out && partyPayouts.length === 1 && partyPayouts[0].tier >= 1, `RAID finale counts up every row then triggers payout once (${JSON.stringify({ tally: partyStats.tally, payouts: partyPayouts })})`);
  party.fx = `waves ${partyStats.waves} · kills ${partyStats.kills} (multi ${partyStats.multi}, wipes ${partyStats.wipes}) · boss ${partyStats.bossBooms}booms(${partyStats.bossCollapseDur.toFixed(2)}s) · beams ${partyStats.beams} · buffs ${partyStats.buffs} · cutins ${partyStats.cutins} · crossfire ${partyStats.crossfire} · shake ${partyStats.maxShake} · chain ×${partyStats.chain} · tally ${partyStats.tally && `${partyStats.tally.done}/${partyStats.tally.rows} tier ${partyStats.tally.tier}`}`;
  check(arena.scene === 'clear' && !arena.pm && !arena.queued, `after the RAID: scene ${arena.scene}, party ${!!arena.pm}, queued ${arena.queued}`);
  check(!arena.enc || arena.enc.state !== 'wait', 'a party BOSS is still waiting after the RAID');
  check(!sfx.music, 'raid music still running after the party RAID');
  check(arena.armory.items.length === 0, `party attacks left ${arena.armory.items.length} weapon item(s)`);
  for (let k = 0; k < 240; k++) stepFrame();
  check(arena.parts.length === 0 && arena.pops.length === 0 && arena.rings.length === 0, `party FX left behind: ${arena.parts.length} parts, ${arena.pops.length} pops, ${arena.rings.length} rings`);
  arena.kick(0.5, false, 'x');
  for (let k = 0; k < 30; k++) stepFrame();
  check(arena.scene === 'idle', `typing after the result should go back to idle (scene ${arena.scene})`);

  // FX: CALM + 8-lane RAID on phone width (390×300): zero shake/zoom/tilt/flash/hitstop & clean crowded layout
  {
    arena.resetTurn();
    const ct = 1795880000000;
    const eightTasks = Array.from({ length: 8 }, (_, k) => ({ id: `t${k + 1}`, type: ['research', 'implement', 'test', 'ui', 'debug', 'docs', 'design', 'implement'][k], title: `Task ${k + 1}`, level: k < 4 ? 0 : 1, dependsOn: k < 4 ? [] : [`t${k - 3}`], writes: k % 2 === 1 }));
    const eightRun = [
      { t: ct, type: 'orch.start', run: { id: 'r8', objective: '8-lane calm test', authority: 1, isolation: 'worktree' } },
      { t: ct + 60, type: 'orch.plan', tasks: eightTasks, source: 'model', summary: '' },
      { t: ct + 80, type: 'orch.party', auto: true, tasks: eightTasks, slots: eightTasks.map((x) => ({ taskId: x.id, profileId: 'default', modelRef: 'mock/mock-agent' })) },
      { t: ct + 100, type: 'workflow.start', workflow: { id: 'r8', title: 'RAID 8', phases: [{ id: 'L0', title: 'P1', members: eightTasks.slice(0, 4).map((x) => ({ id: x.id, label: x.id })) }, { id: 'L1', title: 'P2', members: eightTasks.slice(4).map((x) => ({ id: x.id, label: x.id })) }] } },
      ...eightTasks.slice(0, 4).map((x, k) => ({ t: ct + 120 + k * 20, type: 'orch.task', taskId: x.id, status: 'dispatched', dispatchId: `d${x.id}`, attempt: 1, modelRef: 'mock/mock-agent' })),
      { t: ct + 900, type: 'workflow.update', id: 'r8', phaseId: 'L0', memberId: 't1', status: 'running', note: '✦ edit_file app.js' },
      { t: ct + 1200, type: 'orch.dispatch.end', dispatchId: 'dt1', taskId: 't1', outcome: 'completed', tokens: { in: 400, out: 120 }, ms: 1000 },
      { t: ct + 1210, type: 'orch.task', taskId: 't1', status: 'completed' },
      { t: ct + 1400, type: 'orch.end', status: 'done', tokens: { in: 400, out: 120 }, summary: { tasks: eightTasks.map((x) => ({ id: x.id, status: 'completed', verdict: { success: true, score: 0.9 } })), merge: { status: 'none' }, statsDelta: [] } },
      { t: ct + 1420, type: 'turn.end' },
    ];
    const savedRect = canvas.getBoundingClientRect;
    canvas.getBoundingClientRect = () => ({ left: 800, top: 80, width: 390, height: 300 });
    arena.resize();
    arena.shake = 0;
    arena.flashAll = 0;
    arena.hitstop = 0;
    arena.lowFlash = true;
    let calmViolations = 0;
    let maxLaneCount = 0;
    let laneOverlap = false;
    playParty(eightRun, {
      extra: 5,
      player: false,
      onFrame: () => {
        const P = arena.pm;
        if (!P) return;
        const ls = arena.pmLanes();
        maxLaneCount = Math.max(maxLaneCount, ls.length);
        for (let k = 1; k < ls.length; k++) {
          if (ls[k].y < ls[k - 1].y + ls[k - 1].h - 0.5) laneOverlap = true;
        }
        const hasGhosts = ls.some((L) => L.hero && L.hero.afterimages && L.hero.afterimages.length > 0);
        if (arena.flashAll > 0 || arena.shake > 0 || arena.hitstop > 0 || P.cam.shake > 0 || P.cam.zoom > 0 || Math.abs(P.cam.rot) > 0 || hasGhosts || (P.enemyBlasts && P.enemyBlasts.length > 0)) {
          calmViolations++;
        }
      },
    });
    arena.lowFlash = false;
    canvas.getBoundingClientRect = savedRect;
    arena.resize();
    check(maxLaneCount === 8 && !laneOverlap, `8-lane RAID fits on 390×300 without lane overlap (lanes ${maxLaneCount}, overlap ${laneOverlap})`);
    check(calmViolations === 0, `FX: CALM zeroes RAID shake/zoom/tilt/flash/hitstop/afterimages/speedlines (${calmViolations} frame violations)`);
  }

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
  // a long command while the AI thinks meanwhile (Antigravity sends thought chunks while its command runs): after 8 s
  // the card stops renewing its lock, and THINK asked for then waits in the queue. It used to take the stage and be
  // taken back in the same frame, on every frame: each change started the scene wipe again, and its cyan stayed over
  // the whole arena until the command ended
  arena.toolCall({ id: 'long2', name: 'Bash', args: JSON.stringify({ command: "wsl -d Ubuntu -- bash -lc 'make'" }) }, { level: 1 });
  arena.request('tool');
  quietFrom = arena.t;
  frames(10, () => arena.t - quietFrom);
  let sceneChanges = 0;
  const onSceneWas = arena.onScene;
  arena.onScene = (...a) => {
    sceneChanges++;
    if (onSceneWas) onSceneWas(...a);
  };
  for (let i = 0; i < 5; i++) {
    arena.request('think');
    frames(2, () => arena.t - quietFrom);
  }
  arena.onScene = onSceneWas;
  check(arena.scene === 'tool' && sceneChanges === 0 && arena.wipe === 0 && arena.queued === 'think', `a long command keeps the SKILL CAST while THINK waits in the queue: no scene change, the wipe done (scene ${arena.scene}, changes ${sceneChanges}, wipe ${arena.wipe.toFixed(2)}, queued ${arena.queued})`);
  arena.toolResult({ id: 'long2', ok: true, summary: 'exit 0', output: 'built' });
  arena.waiting(0);
  frames(4);
  check(arena.scene === 'think' && !arena.tl.cur, `once its card has played out, THINK takes the stage (${arena.scene})`);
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
// celebrate() of their level. CAST CHAIN: a PERFECT is a step, a GOOD half a step, each step ×1.2; a miss takes 5
// steps away and still pays. DEEP DIVE: taps spin the network. PREFILL: the drill goes on into HOT walls.
const rush = { amounts: [], scenesPaid: [], cast: '', spin: '', hot: '' };
try {
  const { RUSH, CAST_STAGE, castMult, castStage, THINK_SPIN } = await import('../web/js/arena.js');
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
  // DEEP DIVE: taps spin the node network faster, up to THINK_SPIN.max; it slows down when the taps stop
  arena.resetTurn();
  arena.lockUntil = 0;
  arena.ensureThink().spin = 0;
  arena.setScene('think');
  step(0.5);
  for (let i = 0; i < 12; i++) {
    tap(30, 30);
    step(0.1);
  }
  const spun = arena.th.spin;
  step(3);
  rush.spin = `${spun.toFixed(2)} → ${arena.th.spin.toFixed(2)} rad/s`;
  check(spun > 3 && spun <= THINK_SPIN.max && arena.th.spin < spun * 0.15, `12 taps spin the thinking network up, 3 s without taps slow it down (${rush.spin})`);
  // PREFILL: past the planned walls the drill does not stop at a wall; HOT walls come, each thicker than the last
  arena.resetTurn();
  arena.lockUntil = 0;
  arena.startPrefill([{ label: 'PROMPT', tokens: 300, cached: false }], 100);
  step(8);
  const P = arena.pf;
  const hotHp = P.hot.map((w) => Math.round(w.maxHp));
  rush.hot = `HOT ${P.heat}, crunched ${Math.round(P.crunched)}/${P.total}, hp ${hotHp.join('/')}`;
  check(P.walls.every((w) => w.broken) && Math.abs(P.crunched - P.total) < 1 && P.heat >= 4 && hotHp.length === 3 && hotHp[1] > hotHp[0] && arena.tapHint().tap === 'arena.tap.prefill', `the drill breaks the planned wall, then HOT walls that get thicker (${rush.hot})`);
  arena.prefillEnd();
  step(1.5);
  check(!arena.prefillWall() && P.allBroken && arena.tapHint().tap === 'arena.tap.prefillDone', `the prefill's end breaks the HOT walls that are left (${P.hot.length} left)`);
  // CAST CHAIN on the SKILL CAST ring
  arena.resetTurn();
  arena.lockUntil = 0;
  arena.toolCall({ id: 'cast1', name: 'Bash', args: JSON.stringify({ command: 'sleep 9' }) }, { level: 1 });
  arena.request('tool');
  step(1.5);
  const card = arena.tl.cur;
  const K = arena.tl.cast;
  // perfect: the zone's core; good: between the core and the zone's edge; miss: the other side of the ring
  const hitNow = (grade) => {
    card.lockUntil = 0;
    const off = grade === 'perfect' ? 0 : grade === 'good' ? (card.zone.core / 2 + card.zone.w / 2) / 2 : Math.PI;
    card.needle = (card.zone.a + off) % (Math.PI * 2);
    const before = paid.length;
    tap(20, 20);
    return paid.slice(before)[0];
  };
  const castCelebBefore = celebrations.length;
  const hits = [];
  hits.push(hitNow('good'));
  const afterGood = K.steps;
  hits.push(hitNow('good'));
  const afterTwo = K.steps;
  for (let i = 0; i < 9; i++) {
    hits.push(hitNow('perfect'));
    step(0.05);
  }
  const stepsUp = K.steps;
  const graze = hitNow('miss');
  const afterGraze = K.steps;
  const castCelebs = celebrations.slice(castCelebBefore).filter((x) => /CAST CHAIN/.test(x));
  rush.cast = `GOOD → ${afterGood}, GOOD → ${afterTwo}, 9 PERFECT → ${stepsUp} steps (×${castMult(stepsUp).toFixed(2)}), miss → ${afterGraze}, hits ${hits.map((h) => h && h.amount).join('/')}, graze ${graze && graze.amount}`;
  check(card && afterGood === 0 && afterTwo === 1 && stepsUp === 10 && afterGraze === 5 && K.stage === castStage(5) && graze && graze.amount > 0, `two GOODs or one PERFECT make a step, a miss takes 5 steps and still pays (${rush.cast})`);
  check(hits[10] && hits[0] && hits[10].amount >= hits[0].amount * castMult(9), `hits pay more with every step (${hits.map((h) => h && h.amount).join('/')})`);
  check(castCelebs.map((x) => x.split(':')[0]).join() === '1,2' && castMult(CAST_STAGE * 2) > 6, `every ${CAST_STAGE} steps is a celebrate() of its level, 1 and 2 (${castCelebs.join(' | ')})`);
  hitNow('miss');
  hitNow('good');
  hitNow('miss');
  check(K.steps === 0 && K.half === 1, `a miss does not go below 0 steps; a GOOD's half step stays (${K.steps} steps, ${K.half} half steps)`);
  check(card && card.omega <= 4.2 && card.zone.w >= 0.6, `the needle stays at an easy pace and the zone stays wide enough (ω ${card && card.omega.toFixed(2)}, zone ${card && card.zone.w.toFixed(2)})`);
  arena.toolResult({ id: 'cast1', ok: true, summary: 'exit 0', output: 'done' });
  let fired = 0;
  for (let k = 0; k < 4 * 60; k++) {
    stepFrame();
    fired = Math.max(fired, arena.spells.length);
  }
  check(fired > 0 && arena.spells.length === 0, `the card fires its spell when the tool is done, and the spell ends (up to ${fired} parts at once, then ${arena.spells.length})`);
  econ.effect = crit;
  arena.onReward = onReward;
  arena.resetTurn();
  arena.setScene('idle');
  step(1);
} catch (err) {
  failures.push(`tap rush exception: ${err.stack || err}`);
}
// GitHub Sponsors (sponsors.js, web/sponsors.json): only GitHub logins are kept (a name is never markup), a long one
// is cut on a monster; Guild Master names go on RAID monsters and workflow bosses, each once per battle, the same
// battle keeps its order; with no sponsor the monsters keep their own names. Drawing a named lane or boss runs
{
  const { setSponsors, cleanLogins, arenaNames, shortLogin } = await import('../web/js/sponsors.js');
  const long = 'a'.repeat(39);
  const kept = cleanLogins(['alice', ' Bob-1 ', '<img src=x onerror=alert(1)>', 'a--b', '-x', 'y-', long, `${long}b`, 'alice', 42, null]);
  check(JSON.stringify(kept) === JSON.stringify(['alice', 'Bob-1', long, '42']), `sponsors: only GitHub logins are kept, each once (${JSON.stringify(kept)})`);
  check(shortLogin(long) === `${'a'.repeat(15)}…` && shortLogin('alice') === 'alice', 'sponsors: a name on a monster is cut to 16 characters');
  setSponsors({ credits: ['alice', 'bob', 'carol'], arena: ['alice', long] });
  const order = arenaNames('run-1demo');
  check(order.length === 2 && order.includes('alice') && order.includes(shortLogin(long)) && JSON.stringify(arenaNames('run-1demo')) === JSON.stringify(order), `sponsors: every Guild Master once, in the same order for the same battle (${order})`);
  try {
    arena.resetTurn();
    arena.partyStart({ id: 'run-1', objective: 'demo' });
    const mons = ['t1', 't2', 't3'].map((id) => arena.pmLane(id, { type: 'research' }).mon.sponsor);
    check(mons[0] === order[0] && mons[1] === order[1] && mons[2] === null, `sponsors: RAID monsters take the names in order, each once, then none (${mons})`);
    for (let i = 0; i < 20; i++) arena.frame(1 / 60);
    arena.resetTurn();
    arena.workflowStart({ id: 'wf-1', title: 'Flow', phases: ['a', 'b', 'c'].map((id) => ({ id, title: id, members: [{ id: `${id}1`, label: 'member' }] })) });
    const bosses = arena.wf.phases.map((p) => arena.ensureBoss(p).sponsor);
    check(bosses[0] && bosses[1] && bosses[0] !== bosses[1] && bosses[2] === null, `sponsors: workflow bosses take names too, each once (${bosses})`);
    for (let i = 0; i < 20; i++) arena.frame(1 / 60);
    arena.resetTurn();
    setSponsors({});
    arena.partyStart({ id: 'run-2', objective: 'demo' });
    check(arena.pmLane('t1', { type: 'research' }).mon.sponsor === null, 'sponsors: with no sponsor a RAID monster has no name on it');
    arena.resetTurn();
    arena.setScene('idle');
  } catch (err) {
    failures.push(`sponsors exception: ${err.stack || err}`);
  }
  setSponsors({});
}
// OPTIONS → VISUAL (look.js): a stage turned off looks as the next stage below it that is on; MONO is always on;
// past RAINBOW MAX counts as RAINBOW MAX; the older rainbowMax: false is RAINBOW MAX turned off
{
  const { lookStage, setLook, stagesOff } = await import('../web/js/look.js');
  setLook({ colorOff: [5, 6] });
  const capped = [0, 3, 4, 5, 6, 9].map(lookStage).join();
  setLook({ colorOff: [1, 2, 3] });
  const gaps = [0, 1, 3, 4].map(lookStage).join();
  setLook({ colorFix: 6, colorOff: [6] });
  const fixedOff = lookStage(2);
  setLook({ rainbowMax: false });
  const legacy = [5, 6, 8].map(lookStage).join();
  setLook({});
  const none = lookStage(9);
  check(capped === '0,3,4,4,4,4' && gaps === '0,0,0,4' && fixedOff === 5 && legacy === '5,5,5' && none === 9 && stagesOff({ colorOff: ['6', 0, 7, 6, 2] }).join() === '2,6', `COLOR stages off: FULL COLOR at most ${capped} · 1-3 off ${gaps} · fixed RAINBOW MAX off → ${fixedOff} · old switch ${legacy} · none off ${none}`);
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
// the shared battle (web/js/battle-core.js, kept by server/battle.js): two sessions side by side, with a fake clock
{
  try {
    const core = await import('../web/js/battle-core.js');
    const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
    // runs as the server sees them: working (quiet = seconds since its last event) or waiting for you (pending ids)
    const work = (sid, quiet = 0) => ({ sid, blocked: false, quiet, pending: [] });
    const wait = (sid, ids) => ({ sid, blocked: true, quiet: 0, pending: ids });
    const ticks = (B, sec, runs, step = 0.1) => {
      for (let k = 0; k < Math.round(sec / step); k++) core.tick(B, step, typeof runs === 'function' ? runs() : runs);
    };
    // 1. A (POWER 100, MULT 1.5, typing stage 2) and B (POWER 60) run together; hits from both, 1 s apart
    const B = core.createBattle();
    core.laneStart(B, 'A', { turnId: 'a1', power: 100, mult: 1.5, stage: 2 });
    core.laneStart(B, 'B', { turnId: 'b1', power: 60, mult: 1 });
    const solo = core.createBattle();
    core.laneStart(solo, 'A', { power: 100, mult: 1.5 });
    for (let i = 0; i < 20; i++) {
      core.hit(B, 0.1, i % 2 ? 'B' : 'A');
      core.hit(solo, 0.1, 'A');
      core.tick(B, 1, [work('A'), work('B')]);
      core.tick(solo, 1, [work('A')]);
    }
    const n1 = core.numbers(B);
    check(B.combo === 20 && near(B.battle, solo.battle) && n1.power === Math.round((150 + 60) * B.battle) && B.start === 2, `battle: hits from two sessions build one combo and one multiplier, each worth the same (combo ${B.combo}, ×${B.battle.toFixed(3)} vs one session ×${solo.battle.toFixed(3)}, POWER ${n1.power}, start ${B.start})`);
    // 2. A ends: the multiplier and the colour stage stay while B runs; POWER is B's only
    const stage2 = core.stageOf(B);
    const endA = core.laneEnd(B, 'A', 'ok');
    check(endA && near(endA.mult, Math.round(B.battle * 100) / 100) && endA.power === 100 && endA.inMult === 1.5 && !endA.resumed && B.state === 'live' && core.stageOf(B) === stage2 && core.numbers(B).power === Math.round(60 * B.battle), `battle: a turn's end gives its SCORE the multiplier as it is; the other session keeps the battle going (${JSON.stringify(endA)})`);
    // 3. B's AI works quietly for 45 s: the clock stops (no combo lost, no sag)
    const m3 = B.battle;
    const c3 = B.combo;
    ticks(B, 45, [work('B', 30)]);
    check(B.combo === c3 && near(B.battle, m3), `battle: 45 s while the AI works quietly keep the COMBO and the multiplier (combo ${B.combo}, ×${B.battle.toFixed(3)})`);
    // 4. B waits for you 12 s: the combo runs out after 6 s, the multiplier sags after 10 s
    ticks(B, 7, [wait('B', ['b:1'])]);
    const combo4 = B.combo;
    const m4 = B.battle;
    ticks(B, 5, [wait('B', ['b:1'])]);
    check(combo4 === 0 && near(m4, m3) && B.battle < m4 && B.held && B.held.pending.includes('b:1'), `battle: waiting for you runs the clock: the combo runs out (${combo4}), then the multiplier sags (×${m4.toFixed(3)} → ×${B.battle.toFixed(3)}), and the numbers before the wait are kept`);
    // BOSS DEFEAT BONUS: the answer brings the multiplier, combo and stage back, then the PARRY's hit
    const before = core.numbers(B);
    const r = core.answered(B, { id: 'b:1', sid: 'B', decision: 'allow', weight: core.HIT.parry });
    check(r && r.from.mult === before.mult && B.combo === c3 + 1 && B.battle > m3 && r.to.mult === core.numbers(B).mult && r.waited >= 11 && !B.held, `BOSS DEFEAT BONUS: the answer brings the numbers back to before the wait, plus the PARRY (×${before.mult} → ×${r && r.to.mult}, combo ${before.combo} → ${B.combo}, waited ${r && r.waited}s)`);
    // 5. B ends: the battle holds, then cools exactly one stage at a time
    for (let i = 0; i < 60; i++) core.hit(B, 0.4, 'B');
    const top = core.stageOf(B);
    const peakMult = B.battle;
    core.laneEnd(B, 'B', 'ok');
    const afterPower = core.numbers(B).power;
    check(B.state === 'after' && afterPower === Math.round(60 * B.battle), `battle: while it holds after the last turn, POWER still shows that turn's (${afterPower}), not 0`);
    ticks(B, core.HOLD - 0.1, []);
    const held5 = core.stageOf(B);
    ticks(B, 0.2, []);
    const one = core.stageOf(B);
    ticks(B, core.COOL, []);
    const two = core.stageOf(B);
    check(B.state === 'after' && held5 === top && one === top - 1 && two === top - 2, `battle: after every session stopped it holds ${core.HOLD} s, then cools one stage at a time (${top} → ${held5} → ${one} → ${two}, ×${peakMult.toFixed(2)} → ×${B.battle.toFixed(2)})`);
    // every cooling step is exactly one stage, from any multiplier
    let steps = true;
    for (const m of [1.5, 2, 3.9, 7.99, 8, 10, 23.9, 24, 30, 100, 700, 1e6]) if (core.gainOf(m) >= 1 && core.gainOf(core.oneStageDown(m)) !== core.gainOf(m) - 1) steps = false;
    check(steps && core.oneStageDown(30) < 24 && core.oneStageDown(30) >= 8, `battle: one stage down is always exactly one stage (×30 → ×${core.oneStageDown(30).toFixed(1)}, ×10 → ×${core.oneStageDown(10).toFixed(1)})`);
    // 6. C starts while it cools: it goes on from there, not from ×1
    const m6 = B.battle;
    core.laneStart(B, 'C', { power: 10, mult: 1, stage: 1 });
    check(B.state === 'live' && near(B.battle, m6) && B.battle > 1, `battle: a turn that starts while it cools goes on from there (×${B.battle.toFixed(2)})`);
    // a queued turn goes on from the session's last turn and scores only what it added
    core.laneEnd(B, 'C', 'ok');
    const q = core.laneStart(B, 'C', { power: 0, mult: 1, stage: 5, queued: true });
    const startStage = B.start;
    const atQ = B.battle;
    core.hit(B, 0.4, 'C');
    const endQ = core.laneEnd(B, 'C', 'ok');
    const sQ = core.scoreOf(endQ, { rank: 'A', ok: true });
    const sFull = core.scoreOf({ ...endQ, resumed: false }, { rank: 'A', ok: true });
    check(q.resumed && q.power === 10 && startStage < 5 && endQ.resumed && near(endQ.gained, Math.round((B.battle - atQ) * 100) / 100, 0.011) && sQ.score < sFull.score && sQ.battle === endQ.gained, `battle: a queued turn goes on from the last turn's POWER (${q.power}) without its typing (start ${startStage}), and its SCORE counts only the multiplier it added (+${endQ.gained}: ${sQ.score} instead of ${sFull.score})`);
    // 7. no top: a million hits just add up
    const big = core.createBattle();
    core.laneStart(big, 'X', { power: 1000, mult: 3 });
    let sum = 1;
    for (let i = 0; i < 1e6; i++) {
      core.hit(big, 0.4, 'X');
      sum += 0.4 * Math.min(1.5, 1 + big.combo / 40);
    }
    check(Number.isFinite(big.battle) && near(big.battle, sum, 1e-3 * sum) && big.battle > 500000 && Number.isFinite(core.numbers(big).power), `battle: no top and no slowing: 1,000,000 hits make ×${Math.round(big.battle).toLocaleString('en-US')} (stage +${core.gainOf(big.battle)})`);
    // 8. the colour stages: ×2 / ×4 / ×8, then every ×3, with no top
    const g = (m) => core.gainOf(m);
    const S8 = { ...core.createBattle(), start: 0, battle: 216 };
    S8.start = 2;
    check(g(7.99) === 2 && g(8) === 3 && g(23.9) === 3 && g(24) === 4 && g(648) === 7 && core.colorOf(core.stageOf(S8)) === 6 && core.overOf(core.stageOf(S8)) === 2, `battle: colour stages at ×2, ×4, ×8, then every ×3 (×648 → +${g(648)}); past RAINBOW MAX the screen stays at 6 and says +${core.overOf(core.stageOf(S8))}`);
    // 9. a failed turn breaks the combo only; STOP changes nothing
    const F = core.createBattle();
    core.laneStart(F, 'A', { power: 5 });
    core.laneStart(F, 'B', { power: 5 });
    for (let i = 0; i < 8; i++) core.hit(F, 0.4, 'A');
    const mF = F.battle;
    const sF = core.stageOf(F);
    const failed = core.laneEnd(F, 'A', 'error');
    const comboAfterFail = F.combo;
    core.hit(F, 0.4, 'B');
    const mStop = F.battle;
    const cStop = F.combo;
    core.laneEnd(F, 'B', 'aborted');
    check(failed.broke === 8 && comboAfterFail === 0 && near(failed.mult, Math.round(mF * 100) / 100) && core.stageOf(F) >= sF && near(F.battle, mStop) && F.combo === cStop, `battle: a failed turn breaks the combo (${failed.broke} → 0) and keeps the multiplier and the colour; STOP changes nothing`);
    // 10. taps: each a little less than the one before, keeping the combo alive; nothing when no turn runs
    const T = core.createBattle();
    core.laneStart(T, 'A', {});
    const gains = [];
    for (let i = 0; i < 5; i++) {
      const b0 = T.battle;
      core.tap(T, false);
      gains.push(T.battle - b0);
    }
    core.laneEnd(T, 'A', 'ok');
    const mT = T.battle;
    core.tap(T, true);
    check(gains.every((x, i) => i === 0 || x < gains[i - 1]) && T.battle === mT, `battle: each tap counts a little less (${gains.map((x) => x.toFixed(4)).join(', ')}); none when no turn runs`);
    // 11. BOSS DEFEAT BONUS: only while every running session waits; STOP drops it; a later answer from the same wait still counts
    const W = core.createBattle();
    core.laneStart(W, 'A', {});
    core.laneStart(W, 'B', {});
    for (let i = 0; i < 10; i++) core.hit(W, 0.4, 'A');
    ticks(W, 15, [work('A', 30), wait('B', ['b:9'])]);
    const noBonus = core.answered(W, { id: 'b:9', sid: 'B', weight: core.HIT.parry });
    ticks(W, 15, [wait('A', ['a:1']), wait('B', ['b:2'])]);
    const keptHeld = !!W.held;
    ticks(W, 1, [wait('A', ['a:1'])]); // b:2 went away without an answer (B was stopped), a:1 still waits
    const stillHeld = !!W.held;
    ticks(W, 1, [work('A', 0)]); // a:1 went away too (A was stopped): nothing comes back
    check(noBonus === null && keptHeld && stillHeld && !W.held, `BOSS DEFEAT BONUS: none while another session's AI works (the clock stops); kept while one of the waits is still open, dropped when they all went away unanswered`);
    // A waits alone (its numbers are kept), then B starts and raises the battle, then B waits too: the kept numbers
    // become the higher ones, so BONUS never shows less than the battle reached
    const U = core.createBattle();
    core.laneStart(U, 'A', {});
    for (let i = 0; i < 4; i++) core.hit(U, 0.4, 'A');
    ticks(U, 1, [wait('A', ['a:1'])]);
    const first = U.held && U.held.battle;
    core.laneStart(U, 'B', {});
    for (let i = 0; i < 6; i++) core.hit(U, 0.4, 'B');
    ticks(U, 1, [wait('A', ['a:1']), work('B', 0)]);
    const raised = U.battle;
    ticks(U, 1, [wait('A', ['a:1']), wait('B', ['b:1'])]);
    check(first > 1 && U.held && near(U.held.battle, raised) && raised > first && U.held.pending.includes('a:1') && U.held.pending.includes('b:1'), `BOSS DEFEAT BONUS: waiting again after another session raised the battle keeps the higher numbers (×${first && first.toFixed(2)} → ×${U.held && U.held.battle.toFixed(2)})`);
    const D = core.createBattle();
    core.laneStart(D, 'A', {});
    for (let i = 0; i < 12; i++) core.hit(D, 0.4, 'A');
    ticks(D, 20, [wait('A', ['a:7'])]);
    const dodge = core.answered(D, { id: 'a:7', sid: 'A', decision: 'deny', weight: core.HIT.dodge });
    check(dodge && dodge.decision === 'deny' && dodge.to.combo === 13 && dodge.to.mult > dodge.from.mult, `BOSS DEFEAT BONUS: a DODGE brings the numbers back too (×${dodge && dodge.from.mult} → ×${dodge && dodge.to.mult})`);
    // the count-up: one stage at a time, ending on the answer's numbers, 0.6–2 s
    const rr = { from: { mult: 3, combo: 0, stage: 1, power: 30 }, to: { mult: 700, combo: 50, stage: 8, power: 7000 } };
    let last = rr.from.stage;
    let jumps = 0;
    for (let p = 0; p <= 1.0001; p += 0.002) {
      const s = core.restoreAt(rr, p).stage;
      if (s - last > 1) jumps++;
      last = s;
    }
    const endAt = core.restoreAt(rr, 1);
    const dur = core.restoreDuration(rr);
    check(!jumps && endAt.stage === 8 && endAt.mult === 700 && endAt.combo === 50 && dur >= 0.6 && dur <= 2, `BOSS DEFEAT BONUS: the count-up climbs one colour stage at a time and lands on the answer's numbers in ${dur} s`);
    // GOALS: steps with no end, and what one battle measures for them
    const th = (id, s) => core.goalThreshold(id, s);
    check(th('battle', 1) === 10 && th('battle', 5) === 100000 && th('battle', 7) === 1e7 && th('combo', 6) === 2000 && th('parallel', 6) === 12 && th('rainbow', 6) === 7200 && th('marathon', 6) === 57600 && th('turns', 6) === 200 && th('over', 5) === 15 && th('bonus', 6) === 8, 'GOALS: the table, then one rule per goal with no end (×10, ×2, +4, +1 h, +8 h, ×2, +5, +2)');
    check(core.goalStepOf('battle', 9.99) === 0 && core.goalStepOf('battle', 10) === 1 && core.goalStepOf('battle', 99999) === 4 && core.goalStepOf('battle', 1e6) === 6 && core.goalStepOf('combo', 49) === 0, 'GOALS: the step a value reaches, at the edges');
    const M = core.createBattle();
    core.laneStart(M, 'A', { stage: 6 });
    core.laneStart(M, 'B', {});
    for (let i = 0; i < 30; i++) core.hit(M, 0.4, 'A');
    ticks(M, 35, [work('A', 0), work('B', 0)]);
    const g1 = core.metrics(M);
    core.laneEnd(M, 'A', 'ok');
    core.laneEnd(M, 'B', 'ok');
    ticks(M, 30, []); // it holds, then cools below RAINBOW MAX
    const g2 = core.metrics(M);
    ticks(M, 10, []); // below it: the held time stops growing
    const g3 = core.metrics(M);
    check(g1.parallel === 2 && g1.rainbow >= 34 && g1.marathon >= 34 && g1.combo >= 30 && g1.over >= 1 && g1.battle === M.peak && g2.turns === 2 && g2.rainbow >= g1.rainbow && g3.rainbow === g2.rainbow, `GOALS: one battle's records (${JSON.stringify(g1)} → turns ${g2.turns}, rainbow ${g2.rainbow}s, still ${g3.rainbow}s once cooled)`);
    // a BOSS DEFEAT BONUS that brings colour stages back counts them
    const K = core.createBattle();
    core.laneStart(K, 'A', {});
    for (let i = 0; i < 40; i++) core.hit(K, 0.4, 'A');
    ticks(K, 60, [wait('A', ['a:9'])]);
    const back2 = core.answered(K, { id: 'a:9', sid: 'A', weight: core.HIT.parry });
    check(back2 && back2.to.stage - back2.from.stage >= 1 && core.metrics(K).bonus === back2.to.stage - back2.from.stage, `GOALS: the colour stages a BOSS DEFEAT BONUS brought back count (${core.metrics(K).bonus})`);
    waits.heat = `shared battle: combo ${n1.combo} · ×${n1.mult} · 1M hits ×${Math.round(big.battle).toLocaleString('en-US')}`;
  } catch (err) {
    failures.push(`battle exception: ${err.stack || err}`);
  }
}
// Cr, levels, the SHOP on the server (web/js/progress-core.js) and the page's copy of it (web/js/economy.js)
{
  try {
    const P = await import('../web/js/progress-core.js');
    const { Economy, upgradeLine } = await import('../web/js/economy.js');
    // the UI language the page would use here (node 22 has a navigator: CI runs in English; node 16 in Japanese)
    const { _dicts, t: tr } = await import('../web/js/i18n.js');
    // the SHOP: 11 upgrades, every line says what it is for, MAX keeps its value, no top means no MAX
    check(P.UPGRADES.length === 11 && P.GROUPS.every((g) => P.UPGRADES.some((u) => u.group === g)), `SHOP: 11 upgrades in 4 groups (${P.UPGRADES.map((u) => u.id).join(', ')})`);
    const bad = [];
    for (const u of P.UPGRADES) {
      if (!_dicts.ja[`eco.what.${u.id}`] || !_dicts.en[`eco.what.${u.id}`]) bad.push(`${u.id}: no words`);
      const top = Number.isFinite(u.max) ? u.max : 100;
      for (const lvl of [0, Math.floor(top / 2), top]) {
        const line = upgradeLine(u, lvl, { lastScore: 600000, dividend: 3 });
        const head = u.kind === 'pow' ? tr('eco.what.payout', { score: '600,000' }) : tr(`eco.what.${u.id}`);
        if (!line.startsWith(head)) bad.push(`${u.id} LV ${lvl}: "${line}" does not start with what it is for`);
        if (lvl === top && Number.isFinite(u.max) && !/[（(]MAX[）)]$/.test(line)) bad.push(`${u.id} MAX: "${line}"`);
        if (lvl === top && Number.isFinite(u.max) && !/[0-9]/.test(line)) bad.push(`${u.id} MAX without its value: "${line}"`);
        if (!Number.isFinite(u.max) && /MAX/.test(line)) bad.push(`${u.id} has no top but says MAX`);
        if (/NaN|Infinity|undefined/.test(line)) bad.push(`${u.id} LV ${lvl}: "${line}"`);
      }
    }
    for (const k of ['eco.line.next', 'eco.line.max']) if (!/\{what\}/.test(_dicts.en[k] || '') || !/\{a\}/.test(_dicts.en[k] || '')) bad.push(`${k} (en)`);
    check(!bad.length, `SHOP lines: what it is for first, "(MAX)" with the value at the top, no MAX without a top (${bad.slice(0, 4).join(' · ') || upgradeLine(P.upgradeOf('chain'), 12)} · ${upgradeLine(P.upgradeOf('tap'), 4)} · ${upgradeLine(P.upgradeOf('payout'), 3, { lastScore: 600000 })})`);
    check(P.costOf({ dividend: 40 }, 'dividend') > 1e10 && !P.maxedOf({ dividend: 999 }, 'dividend') && P.maxedOf({ chain: 12 }, 'chain') && P.effectOf({ tap: 20 }, 'tap') === 5, 'SHOP: no top for Token Dividend (the price keeps growing), a top for Chain Window, Tap Power ×5 at LV 20');
    // the ones with no top: Goal Bounty too (Insight Mine keeps its top), and a steep price (1.85–2 a level), so a
    // SKILL CAST hour of 10^8 Cr buys about 20 levels of Tap Power, not 30
    {
      const open = ['drill', 'tap', 'dividend', 'loot', 'goal', 'boss'];
      const steep = open.every((id) => !Number.isFinite(P.upgradeOf(id).max) && P.upgradeOf(id).growth >= 1.85 && P.upgradeOf(id).growth <= 2);
      let lv = 0;
      let left = 1e8;
      while (left >= P.costOf({ tap: lv }, 'tap')) left -= P.costOf({ tap: lv++ }, 'tap');
      check(steep && !P.maxedOf({ goal: 999 }, 'goal') && P.effectOf({ goal: 40 }, 'goal') === 5 && P.maxedOf({ insight: 10 }, 'insight') && P.costOf({}, 'tap') === 120 && lv >= 18 && lv <= 24, `SHOP prices: no top and 1.85–2× a level for ${open.join(', ')}; Insight Mine keeps its top; LV 1 of Tap Power still 120 Cr; 10^8 Cr buys Tap Power to LV ${lv}`);
    }
    // holding a buy button (economy.js holdDelay): 0.42 s after the first purchase, each gap 0.78 times the one before,
    // never below 0.05 s, reached in about 1.7 s of holding
    {
      const { holdDelay, HOLD_MIN } = await import('../web/js/economy.js');
      const gaps = Array.from({ length: 14 }, (_, i) => holdDelay(i + 1));
      let reach = 0;
      for (let i = 0; gaps[i] > HOLD_MIN; i++) reach += gaps[i];
      check(gaps[0] === 420 && gaps.every((g, i) => !i || g <= gaps[i - 1]) && gaps[13] === 50 && reach > 1500 && reach < 2000, `SHOP hold: the gaps shrink from 420 ms to 50 ms (${gaps.slice(0, 10).join(', ')} … ms; the fastest after ${reach} ms)`);
    }
    // levels from all Cr ever earned (the same as the old page did it step by step)
    let oldLevel = 1;
    let spent = 0;
    const life = 123456;
    while (life - spent >= P.xpFor(oldLevel)) spent += P.xpFor(oldLevel++);
    check(P.levelOf(life) === oldLevel && P.xpIntoOf(life) === life - spent, `levels: LV ${P.levelOf(life)} from ${life} Cr, as before`);
    // the loot of a turn nobody watched: 6 tenths, plus Loot Link's share per colour stage
    const stats = { tokOut: 1000, tokThink: 0, tools: 4, raid: null };
    const l0 = P.lootOf(stats, 0, {});
    const l6 = P.lootOf(stats, 6, {});
    check(l0.amount === Math.round((1000 + 40) * 0.6) && l6.amount === Math.round(l0.base * 2.5) && P.lootOf(stats, 6, { loot: 5 }).amount > l6.amount, `loot: 6 tenths (${l0.amount}), ×2.5 at colour stage 6 (${l6.amount}), more with Loot Link`);
    check(P.scoreBonusOf(600000, {}) === Math.round(Math.sqrt(600000) * 2) && P.scoreBonusOf(600000, { payout: 20 }) > P.scoreBonusOf(600000, {}) * 10, 'SCORE → Cr: √SCORE × 2 at first, SCORE^0.7 at Battle Payout LV 20');
    // a GOAL's reward: a quarter of the level's XP at step 1, doubling every step, times Goal Bounty
    const r1 = P.goalRewardOf(1, {}, 0);
    check(r1 === 30 && P.goalRewardOf(3, {}, 0) === 120 && P.goalRewardOf(1, { goal: 10 }, 0) === 60 && P.goalRewardOf(1, {}, 123456) === Math.round(P.xpFor(P.levelOf(123456)) * 0.25), `GOAL rewards: 30 Cr at LV 1 step 1, ×2 per step, ×2 with Goal Bounty LV 10, growing with the level (${P.goalRewardOf(1, {}, 123456)} at LV ${P.levelOf(123456)})`);
    // an old save brought over keeps the GOALS the server has
    const kept2 = P.importSave({ ...P.emptyRecord(), goals: { battle: 2 }, records: { battle: 150 } }, null, { dopa: 5, lifetime: 50 });
    check(kept2.used && kept2.record.goals.battle === 2 && kept2.record.records.battle === 150, 'import A keeps the GOALS and their records');

    // bringing old browser saves over (choice A): the larger lifetime is used whole; what the server gained since
    // stays on top; the order does not matter
    const A = { dopa: 1000, lifetime: 5000, level: 7, levels: { dividend: 3 }, stats: { keys: 100, bestCombo: 40 }, cards: { grep: { uses: 5, ok: 5, fail: 0 } }, streak: { n: 2, at: 1000, best: 4 }, paid: ['a-1'] };
    const Bs = { dopa: 500, lifetime: 2000, levels: { dividend: 5, chain: 2 }, stats: { keys: 900, bestCombo: 90 }, cards: { grep: { uses: 1, ok: 1, fail: 0 } }, streak: { n: 7, at: 5000, best: 7 }, paid: ['b-1'] };
    const empty = () => ({ ...P.emptyRecord() });
    const ab1 = P.importSave(empty(), null, A);
    const ab2 = P.importSave(ab1.record, ab1.base, Bs);
    const ba1 = P.importSave(empty(), null, Bs);
    const ba2 = P.importSave(ba1.record, ba1.base, A);
    const same = (x, y) => x.dopa === y.dopa && x.lifetime === y.lifetime && JSON.stringify(x.levels) === JSON.stringify(y.levels) && x.stats.keys === y.stats.keys;
    check(ab1.used && !ab2.used && ba2.used && same(ab2.record, ba2.record) && ab2.record.dopa === 1000 && ab2.record.levels.dividend === 3 && !ab2.record.levels.chain && ab2.record.paid.includes('b-1'), `import A: the save with the larger lifetime is used whole, in either order (${JSON.stringify({ dopa: ab2.record.dopa, levels: ab2.record.levels, paid: ab2.record.paid })})`);
    // B first, then the server earns 300 and buys Chain Window LV 1 (cost 40), then A comes
    const b1 = P.importSave(empty(), null, Bs);
    const mid = { ...b1.record, dopa: b1.record.dopa + 300 - 40, lifetime: b1.record.lifetime + 300, levels: { ...b1.record.levels, chain: 3 } };
    const b2 = P.importSave(mid, b1.base, A);
    check(b2.used && b2.record.dopa === 1000 + 260 && b2.record.lifetime === 5300 && b2.record.levels.dividend === 3 && b2.record.levels.chain === 1, `import A: what the server gained after the first save (+300 Cr, Chain Window bought) stays on top of the larger save (${JSON.stringify({ dopa: b2.record.dopa, lifetime: b2.record.lifetime, levels: b2.record.levels })})`);

    // the page's copy (economy.js), with a stand-in for localStorage and the server
    const mem = new Map();
    const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
    const server = { dopa: 0, lifetime: 0, acks: {}, got: [], fail: false };
    const view = () => ({ id: 'srv1', rev: server.got.length, dopa: server.dopa, lifetime: server.lifetime, levels: {}, stats: {}, streak: { n: 0, at: 0, best: 0 }, acks: { ...server.acks }, cards: {}, full: true });
    const post = async (pathName, body) => {
      if (server.fail) throw new Error('offline');
      if (pathName === '/api/progress/ops') {
        const last = server.acks[body.device] || 0;
        for (const op of body.ops) {
          if (op.n <= last) continue;
          server.got.push(op);
          if (op.kind === 'earn') {
            server.dopa += op.amount;
            server.lifetime += op.amount;
          }
          server.acks[body.device] = op.n;
        }
        return { ack: server.acks[body.device] || 0, progress: view() };
      }
      throw new Error('not here');
    };
    const E = new Economy({ storage });
    E.apply(view());
    E.post = post; // as start() does, without its timer
    server.fail = true;
    for (let i = 0; i < 50; i++) E.add(2, 'click');
    E.add(5, 'text');
    E.stat('keys', 3);
    await E.flush();
    const kept = JSON.parse(mem.get('crunch:ops'));
    check(E.dopa === 105 && E.queue.length === 3 && kept.ops.length === 3, `offline: Cr shows at once (${E.dopa}), the ops wait folded into ${E.queue.length} and are kept in localStorage`);
    // a reload while offline: the copy comes back from localStorage, nothing is lost
    const E2 = new Economy({ storage });
    E2.apply(view());
    check(E2.dopa === 105 && E2.device === E.device, `offline: after a reload the waiting Cr are still there (${E2.dopa})`);
    server.fail = false;
    E2.post = post;
    await E2.flush();
    check(server.dopa === 105 && E2.queue.length === 0 && E2.dopa === 105, `back online: the server took them once (${server.dopa}), the copy shows the server's number`);
    // the same batch sent again (its answer was lost) is not counted twice
    await post('/api/progress/ops', { device: E2.device, ops: kept.ops });
    check(server.dopa === 105, `the same batch sent again is counted once (${server.dopa})`);
    // another page's turn: its coins from the AI's events do not count here; your own taps do
    E2.context = () => ({ turnId: 't1', owner: false });
    E2.add(10, 'text');
    E2.add(4, 'click');
    check(E2.dopa === 109, `a turn driven by another page: its AI coins are not added here, your taps are (${E2.dopa})`);
    waits.progress = `shop ${P.UPGRADES.length} · import A ok · ops ${server.got.length}`;
  } catch (err) {
    failures.push(`progress exception: ${err.stack || err}`);
  }
}
// the multiplier and big numbers on the HUD (theme.js)
{
  const { fmtMult, fmtBig } = await import('../web/js/theme.js');
  const cases = [[1, '1.00'], [12.345, '12.35'], [123.4, '123'], [99999, '99,999'], [123456, '123K'], [1.5e9, '1.50B']];
  const bad = cases.filter(([x, want]) => fmtMult(x) !== want);
  check(!bad.length && cases.every(([x]) => fmtMult(x).length <= 7) && fmtBig(Infinity) === '∞', `fmtMult: ${bad.map(([x, w]) => `${x} → ${fmtMult(x)} (want ${w})`).join(', ') || 'ok'}`);
  // the names past Qi (Sx … Vg), a value that rounds up taking the next name, the exponent past Vg, a debt
  const big = [[2.74e23, '274Sx'], [1e21, '1.00Sx'], [9.999e20, '1.00Sx'], [999999, '1.00M'], [9996000, '10.0M'], [99960000, '100M'], [1e33, '1.00Dc'], [5.5e45, '5.50Qad'], [1e63, '1.00Vg'], [9.99e65, '999Vg'], [9.9999e65, '1.00e66'], [1e66, '1.00e66'], [-2.74e23, '-274Sx']];
  const badBig = big.filter(([x, want]) => fmtBig(x) !== want);
  check(!badBig.length && big.every(([x]) => fmtBig(x).length <= 7), `fmtBig: ${badBig.map(([x, w]) => `${x} → ${fmtBig(x)} (want ${w})`).join(', ') || 'ok'}`);
  // the idle ARENA's amount buttons (casino.js): a share of the Cr held, cut down to two digits
  const { stakeOf } = await import('../web/js/theme.js');
  const stakes = [[12345, 0.1, 1200], [987654, 0.25, 240000], [1000, 0.1, 100], [999, 0.1, 99], [5000, 0.5, 2500], [10000, 0.1, 1000], [1e6, 0.1, 100000], [123456789, 0.5, 61000000], [1234.9, 0.1, 120], [0, 0.5, 0], [-500, 0.5, 0], [2.74e23, 0.25, 6.8e22]];
  const badStake = stakes.filter(([held, sh, want]) => stakeOf(held, sh) !== want);
  check(!badStake.length && stakeOf(9.99e20, 0.5) <= 9.99e20 * 0.5, `stakeOf: ${badStake.map(([h, s, w]) => `${h} × ${s} → ${stakeOf(h, s)} (want ${w})`).join(', ') || 'ok'}`);
}
// a skill's icon is always one of ours (icons.js): an emoji we draw stays, any other emoji becomes the card
{
  const { skillGlyph, iconOf, SKILL_ICONS } = await import('../web/js/icons.js');
  const cases = [['📸', 'camera'], ['⏱️', 'timer'], ['🧪', 'flask'], ['🧬', 'card'], ['', 'card'], [undefined, 'card']];
  const bad = cases.filter(([e, want]) => iconOf(skillGlyph(e)) !== want);
  check(!bad.length && iconOf('🏆') === 'trophy' && iconOf('🃏') === 'card', `skillGlyph: ${bad.map(([e, w]) => `${e} → ${iconOf(skillGlyph(e))} (want ${w})`).join(', ') || 'ok'}`);
  // the list the skill maker picks from (server/skills/smith.js): each one is drawn as one of our icons
  const undrawn = SKILL_ICONS.filter(([e]) => !iconOf(e)).map(([e]) => e);
  check(SKILL_ICONS.length >= 20 && !undrawn.length, `SKILL_ICONS: every emoji has an icon (${undrawn.join(' ') || 'ok'})`);
}
// the LOG's Markdown tables (markdown.js)
{
  const { renderMarkdown: md } = await import('../web/js/markdown.js');
  const full = md('Result:\n\n| Name | Count | Note |\n|:--|--:|:-:|\n| `a \\| b` | 12 | <script>x</script> |\n| two<br>lines | 3 |\n\nAfter.');
  check(/<table>/.test(full) && (full.match(/<th[ >]/g) || []).length === 3 && full.includes('<td style="text-align:right">12</td>') && full.includes('<th style="text-align:center">Note</th>'), `a table: 3 head cells, right and centre alignment (${full.slice(0, 160)})`);
  check(full.includes('<code>a | b</code>') && full.includes('&lt;script&gt;') && !full.includes('<script>') && full.includes('two<br>lines') && /<td[^>]*><\/td><\/tr><\/tbody>/.test(full) && /<\/table><\/div><p>After\.<\/p>$/.test(full), 'table cells: an escaped pipe, HTML escaped except <br>, a short row padded, the table ends at the blank line');
  // while the text streams in, a half-written row of dashes is not a table yet; a plain --- under text never is
  const half = md('| a | b | c |\n|---|---');
  const rule = md('text\n---\nmore');
  const noPipe = md('a | b\nnot dashes');
  // lists: a sub-item between two numbered items keeps one numbered list; numbers start where the text says
  const nested = md('1. one\n   - sub a\n   - sub b\n2. two\n3. three');
  const flat = md('1. one\n- sub\n2. two');
  const loose = md('1. one\n\n2. two\n\n   more of two\n\nAfter.');
  check(nested === '<ol><li>one<ul><li>sub a</li><li>sub b</li></ul></li><li>two</li><li>three</li></ol>', `a sub-list inside item 1, then items 2 and 3 in the same list (${nested})`);
  check(flat === '<ol><li>one</li></ol><ul><li>sub</li></ul><ol start="2"><li>two</li></ol>', `an unindented bullet between numbers: the next list starts at 2 (${flat})`);
  check(loose === '<ol><li>one</li><li>two<br>more of two</li></ol><p>After.</p>', `blank lines between items keep one list; an indented line goes on the item (${loose})`);
  // task items: a box instead of the bullet, a pixel check (an svg, no emoji) when done; "[x]" alone is plain text
  const tasks = md('- [ ] to do\n- [x] done\n- [X] done too\n- plain\n- [x]');
  const boxes = tasks.match(/<li class="md-task( done)?"><i class="md-box" aria-hidden="true">(<svg[^]*?<\/svg>)?<\/i>/g) || [];
  check(boxes.length === 3 && /<li class="md-task"><i class="md-box" aria-hidden="true"><\/i>to do<\/li>/.test(tasks) && (tasks.match(/class="md-task done"/g) || []).length === 2 && tasks.includes('<li>plain</li>') && tasks.includes('<li>[x]</li>'), `task items: 1 open box, 2 checked, a plain item, "[x]" alone stays text (${tasks.replace(/<svg[^]*?<\/svg>/g, '<svg/>')})`);
  check(!/<table>/.test(half) && !/<table>/.test(rule) && !/<table>/.test(noPipe) && /<table>/.test(md('a | b\n--- | ---\n1 | 2')), 'no table until the row of dashes has every cell; "---" alone is not one; the outer pipes are optional');
}
// the LOG's maths (markdown.js): what is a formula and what stays text, with Temml from web/vendor (a classic
// script, run here in a vm context as the page runs it)
{
  const { renderMarkdown: md, useMathEngine } = await import('../web/js/markdown.js');
  // before Temml has loaded: the formula waits, as written
  const wait = md('a $x^2$ b');
  check(wait === '<p>a <span class="md-math wait" data-src="$x^2$" data-tex="x^2">$x^2$</span> b</p>', `maths before Temml: shown as written (${wait})`);
  const vm = await import('node:vm');
  const box = {};
  vm.createContext(box);
  vm.runInContext(`${fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'vendor', 'temml', 'temml.min.js'), 'utf8')};this.temml = temml;`, box);
  useMathEngine(box.temml);
  const maths = (h) => (h.match(/class="md-math( display)?"/g) || []).length;
  // a shell variable, a price, "$" inside code, an escaped "\$", a space just inside, a letter after: text
  const text = ['set $S and $T', 'costs $5 and $10', 'from $5-$10 or $5/$10', '$HOME/$USER and ${HOME}/${USER}', 'US$5 or US$6', '`$x$` and `a $b$ c`', '```sh\necho $x$\n$$\ny\n$$\n```', '\\$5 and \\$6', '$ x $', '$n$th', 'kill $$ now'];
  const wrong = text.filter((s) => maths(md(s)) || md(s).includes('<math'));
  check(!wrong.length, `maths: "$" in prose and code stays text (${wrong.map((s) => JSON.stringify(s)).join(', ') || 'ok'})`);
  check(md('`$x$` and `a $b$ c`') === '<p><code>$x$</code> and <code>a $b$ c</code></p>' && md('set $S and $T') === '<p>set $S and $T</p>', 'maths: the text of "$S" and a code span is unchanged');
  // the four delimiters, inside a line
  const four = md('$\\pi r^2$, \\(a+b\\), $$E=mc^2$$ and \\[c\\]');
  check(maths(four) === 4 && (four.match(/class="md-math display"/g) || []).length === 2 && (four.match(/<math/g) || []).length === 4 && four.includes('data-src="$\\pi r^2$"'), `maths: $…$, \\(…\\), $$…$$, \\[…\\] (${four.replace(/<math[^]*?<\/math>/g, '<math/>')})`);
  // escaped: "<" inside a formula never becomes a tag; "*" inside a formula is not italic
  const lt = md('x $a<b$ y **bold $x*y$** *it*');
  check(maths(lt) === 2 && !lt.includes('<b$') && lt.includes('data-src="$a&lt;b$"') && /<b>bold <span class="md-math"/.test(lt) && lt.includes('<i>it</i>') && !/<i>y/.test(lt), 'maths: "<" in a formula is escaped, "*" in one is not italic, bold around one works');
  // display formulas over lines of their own: between paragraphs, under a list item (in its place), in a table
  const block = md('before\n$$\n\\int_0^1 x\\,dx\n$$\nafter');
  check(/^<p>before<\/p><div class="md-eq"><span class="md-math display" data-src="\$\$\n\\int_0\^1 x\\,dx\n\$\$"><math[^]*<\/math><\/span><\/div><p>after<\/p>$/.test(block), `maths: a display formula over lines of its own (${block.replace(/<math[^]*?<\/math>/g, '<math/>')})`);
  const item = md('1. eq:\n   $$\n   a=b\n   $$\n   where a\n2. next').replace(/<math[^]*?<\/math>/g, '<math/>');
  check(item === '<ol><li>eq:<div class="md-eq"><span class="md-math display" data-src="$$\na=b\n$$"><math/></span></div>where a</li><li>next</li></ol>', `maths: a display formula under a list item stays in it, before the item's next line (${item})`);
  check(maths(md('| a | $x^2$ |\n|---|---|\n| 1 | $y$ |')) === 2 && maths(md('# $x$ head')) === 1 && maths(md('値は$x$です')) === 1, 'maths: in table cells, in a heading, between Japanese words');
  // while the text streams in (no closing line yet), after a blank line, and a formula Temml cannot read: as written
  const open = md('x\n$$\n\\frac{a}{');
  const blank = md('$$\na\n\nb\n$$');
  const bad = md('$\\frac{$ bad');
  check(open === '<p>x<br>$$<br>\\frac{a}{</p>' && blank === '<p>$$<br>a</p><p>b<br>$$</p>' && bad === '<p>$\\frac{$ bad</p>', `maths: an open formula, one across a blank line and one Temml cannot read show as written (${open} · ${blank} · ${bad})`);
  // nothing that fetches or links: \includegraphics and \href stay text
  const fetchy = md('$\\includegraphics{http://example.com/a.png}$ $\\href{javascript:x}{y}$');
  check(!fetchy.includes('<math') && !/<img|href=/.test(fetchy), `maths: \\includegraphics and \\href stay text (${fetchy})`);
  // links and formulas side by side: a "$" in a URL is not a formula, a URL in a formula is not a link
  const both = md('$x$ and https://example.com/$5 and $y$ and $\\text{http://a.example}$');
  check(maths(both) === 3 && (both.match(/<a /g) || []).length === 1 && both.includes('href="https://example.com/$5"'), `links and maths: one link, three formulas (${both.replace(/<math[^]*?<\/math>/g, '<math/>')})`);
  useMathEngine(null);
}
// the LOG's links (markdown.js): http(s) only, a new tab, never in code, the sentence's punctuation left out
{
  const { renderMarkdown: md } = await import('../web/js/markdown.js');
  const A = (url, text = url) => `<a class="md-link" target="_blank" rel="noopener noreferrer" href="${url}">${text}</a>`;
  const cases = [
    ['See https://example.com/docs.', `<p>See ${A('https://example.com/docs')}.</p>`],
    ['https://example.com/a?b=1&c=2, then', `<p>${A('https://example.com/a?b=1&amp;c=2')}, then</p>`],
    ['詳しくは https://example.com/docs を見て。', `<p>詳しくは ${A('https://example.com/docs')} を見て。</p>`],
    ['詳しくはhttps://example.comを見て', `<p>詳しくは${A('https://example.com')}を見て</p>`],
    ['（https://example.com/x）と URL: https://example.com/y。', `<p>（${A('https://example.com/x')}）と URL: ${A('https://example.com/y')}。</p>`],
    ['(see https://en.wikipedia.org/wiki/Foo_(bar))', `<p>(see ${A('https://en.wikipedia.org/wiki/Foo_(bar)')})</p>`],
    ['[the docs](https://example.com/docs) and <https://example.com/a>', `<p>${A('https://example.com/docs', 'the docs')} and ${A('https://example.com/a')}</p>`],
    ['**https://example.com/b** http://localhost:3939/#s', `<p><b>${A('https://example.com/b')}</b> ${A('http://localhost:3939/#s')}</p>`],
    ['[`code` in text](https://example.com/c)', `<p>${A('https://example.com/c', '<code>code</code> in text')}</p>`],
    ['| a | b |\n|---|---|\n| 1 | https://example.com/t |', `<div class="md-table"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>${A('https://example.com/t')}</td></tr></tbody></table></div>`],
  ];
  const wrongLinks = cases.filter(([src, want]) => md(src) !== want);
  check(!wrongLinks.length, `links: ${wrongLinks.map(([src, want]) => `${JSON.stringify(src)} → ${md(src)} (want ${want})`).join(' · ') || 'ok'}`);
  // not links: another scheme, code (inline and blocks), a picture's name, a URL with no host
  const plain = ['[bad](javascript:alert(1)) [f](file:///etc/passwd) [d](data:text/html,x)', 'javascript:alert(1) data:text/html,hi mailto:a@b.c ftp://x.y', '`https://example.com/code`', '```\nhttps://example.com/block\n```', '![pic](https://example.com/a.png)', 'https:// and https://)'];
  const linked = plain.filter((s) => /<a |href=/.test(md(s)));
  check(!linked.length, `links: other schemes, code, a picture and an empty host stay text (${linked.map((s) => `${JSON.stringify(s)} → ${md(s)}`).join(' · ') || 'ok'})`);
}
// the LOG's code blocks (markdown.js): a COPY button on each block, none on inline code; the code inside unchanged
{
  const { renderMarkdown: md } = await import('../web/js/markdown.js');
  const { t } = await import('../web/js/i18n.js');
  const btn = `<button type="button" class="md-copy" aria-label="${t('tr.code.copyAria')}">${t('tr.code.copy')}</button>`;
  const one = md('```js\nconst a = 1;\n  indented <b>\n\n```');
  check(one === `<div class="md-code"><pre data-lang="js"><code>const a = 1;\n  indented &lt;b&gt;\n</code></pre><div class="md-code-bar"><span class="md-code-lang">js</span>${btn}</div></div>`, `code: a block keeps its leading spaces, blank line and escaping, with its language and one COPY button (${one})`);
  const noLang = md('```\nplain\n```');
  check(noLang === `<div class="md-code"><pre data-lang=""><code>plain</code></pre><div class="md-code-bar">${btn}</div></div>`, `code: a block with no language has the button and no language label (${noLang})`);
  // inline code: no button; two blocks: two buttons; a block still streaming: the button too, on the open block
  const inline = md('use `npm test` and `x`');
  const two = md('```\na\n```\ntext\n```py\nb\n```');
  const open = md('before\n```sh\necho hi');
  check(!inline.includes('md-copy') && (two.match(/class="md-copy"/g) || []).length === 2 && /<div class="md-code open"><pre data-lang="sh" class="open"><code>echo hi<\/code><\/pre><div class="md-code-bar"><span class="md-code-lang">sh<\/span><button type="button" class="md-copy"/.test(open), `code: none on inline code, one per block, and one on a block still open (${open})`);
  // a formula inside a code block stays code (the copy of a formula as LaTeX does not reach it)
  const mathInCode = md('```\n$x^2$ and \\(y\\)\n```');
  check(!mathInCode.includes('md-math') && mathInCode.includes('<code>$x^2$ and \\(y\\)</code>'), `code: "$…$" inside a block is code, not a formula (${mathInCode})`);
}
// the LOG's quotes (markdown.js): lines starting with ">" are one quote with a COPY button; what COPY puts on the
// clipboard is ready to paste into an X post (no ">" or Markdown marks at the start of a line, one blank line between
// paragraphs)
{
  const { renderMarkdown: md, quoteCopyText } = await import('../web/js/markdown.js');
  const { t } = await import('../web/js/i18n.js');
  const attr = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const qbtn = `<button type="button" class="md-copy" aria-label="${t('tr.quote.copyAria')}">${t('tr.code.copy')}</button>`;
  const box = (copy, body) => `<div class="md-quote" data-copy="${attr(copy)}"><blockquote>${body}</blockquote><div class="md-code-bar">${qbtn}</div></div>`;
  const copyOf = (src) => quoteCopyText(src.split('\n'));
  // one quote: its lines are one paragraph; the ">" and the space after it are gone
  const one = md('> hello\n> world');
  check(one === box('hello\nworld', '<p>hello<br>world</p>'), `quote: two lines, one paragraph, one COPY button (${one})`);
  // paragraphs and a list inside; a line that is only ">" starts a new paragraph
  const inner = md('> Para one.\n>\n> - a\n> - **b**\n>\n> Para two.');
  check(inner.includes('<blockquote><p>Para one.</p><ul><li>a</li><li><b>b</b></li></ul><p>Para two.</p></blockquote>'), `quote: paragraphs and a list inside (${inner})`);
  // ">>": a quote inside the quote, with no button of its own; "> >" is the same
  const nested = md('> outer\n>> inner\n> back');
  const spaced = md('> outer\n> > inner\n> back');
  check(nested.includes('<blockquote><p>outer</p><blockquote><p>inner</p></blockquote><p>back</p></blockquote>') && (nested.match(/class="md-copy"/g) || []).length === 1 && spaced === nested, `quote: ">>" and "> >" nest, one button (${nested})`);
  // a ">" inside a code block is code, also in a code block inside a quote; ">" inside a line is text
  const inCode = md('```\n> not a quote\n```');
  const codeInQuote = md('> ```\n> > still code\n> ```');
  const mid = md('a > b');
  check(!inCode.includes('blockquote') && inCode.includes('<code>&gt; not a quote</code>') && (codeInQuote.match(/<blockquote>/g) || []).length === 1 && codeInQuote.includes('<code>&gt; still code</code>') && mid === '<p>a &gt; b</p>', `quote: ">" in code and inside a line is not a quote (${inCode} · ${codeInQuote} · ${mid})`);
  // where a quote starts and ends: after a paragraph line, a blank line ends it, under a list item it stays in the item
  const after = md('text\n> q');
  const twoQuotes = md('> a\n\n> b');
  const inItem = md('- item\n  > quoted\n- next');
  check(after.startsWith('<p>text</p><div class="md-quote"') && (twoQuotes.match(/class="md-quote"/g) || []).length === 2 && inItem === `<ul><li>item${box('quoted', '<p>quoted</p>')}</li><li>next</li></ul>`, `quote: after a paragraph, two quotes across a blank line, inside a list item (${after} · ${inItem})`);
  // a table, a heading and a link inside a quote use the same rules as outside
  const rich = md('> # Title\n> | a | b |\n> |---|---|\n> | 1 | 2 |\n> see https://example.com/x');
  check(rich.includes('<h3>Title</h3>') && rich.includes('<table>') && rich.includes('href="https://example.com/x"'), `quote: a heading, a table and a link inside (${rich})`);
  // escaped: no tag from the text, in the quote or in data-copy; the copy text itself is the text as written
  const xss = md('> <script>alert(1)</script> & "x" \' onmouseover="y"');
  check(!/<script|onmouseover="y"/.test(xss) && xss.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;') && copyOf('> <script>x</script> & "y"') === '<script>x</script> & "y"', `quote: <script> and quotes stay escaped (${xss})`);
  // while the text streams in: every part of the text gives one quote box at the same place, and never throws
  const stream = '> Line one\n> - item\n>\n> ```js\n> const a = 1;\n> ```\n> Line two';
  const jumps = [];
  for (let k = 1; k <= stream.length; k++) {
    const h = md(stream.slice(0, k));
    if (!h.startsWith('<div class="md-quote"') || (h.match(/class="md-quote"/g) || []).length !== 1) jumps.push(k);
  }
  const openFence = md('> ```js\n> const a');
  check(!jumps.length && openFence.includes('<div class="md-code open">') && openFence.startsWith('<div class="md-quote"'), `quote: one box from the first ">" while the text streams in (${jumps.join(', ') || 'ok'})`);
  // COPY: the words ready for an X post (the most important check). No ">" at any depth, no ** ` # marks, "* " is
  // "- ", a link is "text (url)", a URL keeps its own "*" and "_", a picture is its alt text, blank lines become one,
  // none at the start or the end, no spaces at a line's end
  const post = [
    '>',
    '> **新しい版 0.1.2** を出しました。  ',
    '> モデルを *AI ごと* にたたんで選べます。',
    '>',
    '>',
    '> - `MOCK` を一番下に',
    '> * 検索できる',
    '> 1. one',
    '>',
    '> 詳しくは [サイト](https://crunchcode.app/changelog) と https://example.com/a_b*c*d を見て。',
    '> ![shot](/tmp/a.png) [https://example.com/same](https://example.com/same)',
    '>',
  ].join('\n');
  const want = ['新しい版 0.1.2 を出しました。', 'モデルを AI ごと にたたんで選べます。', '', '- MOCK を一番下に', '- 検索できる', '1. one', '', '詳しくは サイト (https://crunchcode.app/changelog) と https://example.com/a_b*c*d を見て。', 'shot https://example.com/same'].join('\n');
  const got = copyOf(post);
  const lineStarts = got.split('\n').filter((l) => /^\s*(>|\*|#|`|\[)/.test(l));
  check(got === want && !lineStarts.length && !/\n\n\n/.test(got) && !/^\n|\n$/.test(got) && !/ \n|\s$/.test(got) && md(post).includes(`data-copy="${attr(want)}"`), `quote COPY: ready for an X post (${JSON.stringify(got)})`);
  // nested quotes and a heading: one blank line around the inner quote; a code block's lines as they are, its ``` left out
  const copyNested = copyOf('> outer\n>> inner\n> > inner 2\n> back');
  const copyHead = copyOf('> # Title\n> body\n> ```sh\n>   npm test  \n> ```\n> done');
  const copyEn = copyOf('> Crunch Code **0.1.2** is out.\n>\n> - Models are grouped by AI\n>\n> https://crunchcode.app');
  check(copyNested === 'outer\n\ninner\ninner 2\n\nback' && copyHead === 'Title\nbody\n  npm test\ndone' && copyEn === 'Crunch Code 0.1.2 is out.\n\n- Models are grouped by AI\n\nhttps://crunchcode.app', `quote COPY: nested, heading, code, English (${JSON.stringify([copyNested, copyHead, copyEn])})`);
}
// the thinking level kept when the model changes (model-list.js carryEffort): the same level by name, else the
// nearest one in the same AI (a tie: the stronger), else the new AI's own default (null); a model with no levels: null
{
  const { carryEffort } = await import('../web/js/model-list.js');
  const opus = { provider: 'claude-code', efforts: ['low', 'medium', 'high', 'max'] };
  const sonnet = { provider: 'claude-code', efforts: ['low', 'medium', 'high'] };
  const haiku = { provider: 'claude-code', efforts: null };
  const codex = { provider: 'codex', efforts: ['minimal', 'low', 'high', 'xhigh'] };
  const twoLevels = { provider: 'claude-code', efforts: ['low', 'high'] };
  const odd = { provider: 'x', efforts: ['a', 'b', 'c'] };
  const odd2 = { provider: 'x', efforts: ['p', 'q'] };
  const cases = [
    [['high', opus, sonnet], 'high'], // Opus high → Sonnet: high stays
    [['max', opus, sonnet], 'high'], // the same AI without max: the nearest, high
    [['medium', sonnet, twoLevels], 'high'], // a tie (low / high): the stronger
    [['high', opus, haiku], null], // no levels to pick
    [[null, opus, sonnet], null], // none chosen: the AI's own default
    [['high', opus, codex], 'high'], // another AI with the same name
    [['medium', opus, codex], null], // another AI without it: its default
    [['b', odd, odd2], 'q'], // levels the order does not know: by their place in the list
    [['low', null, sonnet], 'low'], // no model before (NEW SESSION's first pick): the same name still counts
  ];
  const wrong = cases.filter(([args, want]) => carryEffort(...args) !== want);
  check(!wrong.length, `carryEffort: ${wrong.map(([args, want]) => `${args[0]} ${JSON.stringify(args[1] && args[1].efforts)} → ${JSON.stringify(args[2] && args[2].efforts)} = ${carryEffort(...args)} (want ${want})`).join(' · ') || 'ok'}`);
}
// the pictures a reply names (media.js imagesInMarkdown): ![](…), `…`, and a path in its text; not in code blocks,
// never a URL, eight at most; the file name a saved picture gets (saveName)
{
  const { imagesInMarkdown: pics, saveName, MAX_REPLY_IMAGES } = await import('../web/js/media.js');
  const srcs = (s) => pics(s).map((x) => x.src);
  const cases = [
    ['作りました: C:\\Users\\me\\.crunch-code\\scratch\\abc\\release-v0.1.0-ja.png', ['C:\\Users\\me\\.crunch-code\\scratch\\abc\\release-v0.1.0-ja.png']],
    ['作りました:C:/work/out/a.webp。', ['C:/work/out/a.webp']],
    ['See out/shot.png.', ['out/shot.png']],
    ['Saved (art/front.jpeg) and ./b.gif, then x.JPG!', ['art/front.jpeg', './b.gif', 'x.JPG']],
    ['![alt](art/a.png) and `docs/b.png`', ['art/a.png', 'docs/b.png']],
    ['「画像は shots/phone.png」', ['shots/phone.png']],
  ];
  const wrong = cases.filter(([s, want]) => JSON.stringify(srcs(s)) !== JSON.stringify(want));
  check(!wrong.length, `reply pictures: paths in the text, Windows and relative (${wrong.map(([s, w]) => `${JSON.stringify(s)} → ${JSON.stringify(srcs(s))} (want ${JSON.stringify(w)})`).join(' · ') || 'ok'})`);
  const none = ['https://example.com/a.png and http://x.y/b.jpg', '```\nls out/\nout/shot.png\n```', 'notes.txt, a.svg, b.tiff, c.bmp.exe', 'the .png format'];
  const leaked = none.filter((s) => srcs(s).length);
  check(!leaked.length, `reply pictures: no URL, nothing in a code block, no other extension (${leaked.map((s) => `${JSON.stringify(s)} → ${JSON.stringify(srcs(s))}`).join(' · ') || 'ok'})`);
  const many = Array.from({ length: 12 }, (_, i) => `p${i}.png`).join(' ');
  check(pics(many).length === MAX_REPLY_IMAGES && MAX_REPLY_IMAGES === 8, `reply pictures: ${MAX_REPLY_IMAGES} at most (${pics(many).length})`);
  // file:// URLs (Antigravity names its pictures this way): the path, %-codes decoded, Windows' /C:/ without its slash
  const { fileUrlPath, isExternal } = await import('../web/js/media.js');
  const agyName = 'a4_message_card_mockup_1796470116251.jpg';
  const agyDir = 'C:/Users/me/.gemini/antigravity-cli/brain/30ec974c-7991-4c2b-9041-8a0a102cbe59';
  const agy = pics(`画像を作りました: [${agyName}](file:///${agyDir}/${agyName})`);
  check(agy.length === 1 && agy[0].src === `${agyDir}/${agyName}` && agy[0].alt === agyName, `reply pictures: [name](file:///C:/…) is the picture at C:/…, once, named by its link (${JSON.stringify(agy)})`);
  const fileCases = [
    ['![図](file:///C:/My%20Pics/%E7%B5%B5.png)', ['C:/My Pics/絵.png']],
    ['作りました file:///home/me/out/a%20b.webp。次は', ['/home/me/out/a b.webp']],
    ['file:///C:/x/shot.pngを作った、(file:///C:/x/two.gif)', ['C:/x/shot.png', 'C:/x/two.gif']],
    ['file://localhost/C:/x/y.gif and FILE:///D:/Z.JPEG?v=2', ['C:/x/y.gif', 'D:/Z.JPEG']],
    ['`file:///D:/z.jpeg` and [a](file:///C:/a.png)[b](file:///C:/b.png)', ['C:/a.png', 'D:/z.jpeg', 'C:/b.png']],
  ];
  const wrongFile = fileCases.filter(([s, want]) => JSON.stringify(srcs(s)) !== JSON.stringify(want));
  check(!wrongFile.length, `reply pictures: file:// URLs in links, pictures, inline code and the text (${wrongFile.map(([s, w]) => `${JSON.stringify(s)} → ${JSON.stringify(srcs(s))} (want ${JSON.stringify(w)})`).join(' · ') || 'ok'})`);
  // not a picture here: another computer, not a picture's extension, a broken %-code, a line break in it, a code
  // block, a web link; a web picture ![](https://…) stays a URL, which thumb() never loads
  const noFile = ['file://server/share/a.png', 'file:///C:/notes.txt and [doc](file:///C:/a.pdf)', 'file:///C:/bad%E0%A4.png', 'file:///C:/x%0Ay.png', '```\nfile:///C:/a.png\n[a](file:///C:/b.png)\n```', '[pic](https://example.com/a.png) http://x.y/b.jpg'];
  const leakedFile = noFile.filter((s) => srcs(s).length);
  const web = srcs('![w](https://example.com/a.png)');
  check(!leakedFile.length && web.every(isExternal) && fileUrlPath('file:///C:/a.png') === 'C:/a.png' && fileUrlPath('https://example.com/a.png') === null, `reply pictures: no file:// URL of another computer, another extension, a broken code or in a code block; web pictures stay URLs (${leakedFile.map((s) => `${JSON.stringify(s)} → ${JSON.stringify(srcs(s))}`).join(' · ') || 'ok'})`);
  const names = [saveName('shot.png', '/x'), saveName('スクショ', '/api/sessions/ab/file?path=out%2Fa.webp'), saveName('a/b:c', 'data:image/jpeg;base64,AAAA'), saveName('', '/x')];
  check(JSON.stringify(names) === JSON.stringify(['shot.png', 'スクショ.webp', 'a_b_c.jpg', 'image.png']), `saved file names keep or get the picture's extension (${names.join(' · ')})`);
  // videos (mp4 / webm / mov) are named the same ways and counted with the pictures; mkv, avi and m4v are not (the
  // browser does not play them); the viewer knows a video by its URL's path= (isVideo); its length (clockOf); a saved
  // video keeps its extension; a video a tool's arguments name (not the command's words)
  const { isVideo, clockOf, imagesInArgs } = await import('../web/js/media.js');
  const vidCases = [
    ['動画を作りました: C:\\Users\\me\\.crunch-code\\scratch\\abc\\demo.mp4', ['C:\\Users\\me\\.crunch-code\\scratch\\abc\\demo.mp4']],
    ['![clip](out/a.webm) and `docs/b.MOV`', ['out/a.webm', 'docs/b.MOV']],
    ['録画: [rec.mp4](file:///C:/My%20Videos/rec.mp4)', ['C:/My Videos/rec.mp4']],
    ['See out/clip.mp4. Then shots/phone.png', ['out/clip.mp4', 'shots/phone.png']],
  ];
  const wrongVid = vidCases.filter(([s, want]) => JSON.stringify(srcs(s)) !== JSON.stringify(want));
  const noVid = ['out/a.mkv and b.avi, c.m4v', 'https://example.com/a.mp4 and file://server/x.webm', '```\nffmpeg -i in.mov out.mp4\n```'];
  const leakedVid = noVid.filter((s) => srcs(s).length);
  check(!wrongVid.length && !leakedVid.length && pics(Array.from({ length: 6 }, (_, i) => `v${i}.mp4 p${i}.png`).join(' ')).length === MAX_REPLY_IMAGES, `reply videos: named like pictures, counted with them; no mkv / avi / m4v, URL or code block (${[...wrongVid.map(([s, w]) => `${JSON.stringify(s)} → ${JSON.stringify(srcs(s))} (want ${JSON.stringify(w)})`), ...leakedVid.map((s) => `${JSON.stringify(s)} → ${JSON.stringify(srcs(s))}`)].join(' · ') || 'ok'})`);
  const vidUrls = ['/api/sessions/ab/file?path=out%2Fa.mp4&v=12', '/api/sessions/ab/orch/scratch/file?run=1&dispatch=2&path=x.webm', 'C:\\x\\a.MOV', '/api/sessions/ab/file?path=out%2Fa.png', 'data:image/png;base64,AAAA', '/studio/x.mp4.png'].map(isVideo);
  const clocks = [7.4, 754, 3723, NaN, Infinity].map(clockOf);
  const vidNames = [saveName('録画', '/api/sessions/ab/file?path=out%2Fa.webm'), saveName('', '/api/sessions/ab/file?path=x.mov'), saveName('clip.mp4', '/x')];
  const argVids = imagesInArgs({ path: 'out/demo.mp4', command: 'ffmpeg -i a.mov b.mp4' });
  check(JSON.stringify(vidUrls) === '[true,true,true,false,false,false]' && JSON.stringify(clocks) === '["0:07","12:34","1:02:03","",""]' && JSON.stringify(vidNames) === '["録画.webm","video.mov","clip.mp4"]' && JSON.stringify(argVids) === '["out/demo.mp4"]', `videos: known by the URL's path, their length, a saved video's name, a tool's argument (${JSON.stringify({ vidUrls, clocks, vidNames, argVids })})`);
}
// ── the Swarm board (swarm.js, swarm-draw.js, audio-swarm.js): a scripted Swarm through the real board, a player
// tapping the core, the gold orb and an agent; then a near miss, a quiet join, FX: CALM, the music's stops and a
// phone-width canvas. Every frame is drawn on the canvas stub (it refuses bad radii)
const swarmSum = { live: '', near: '', quiet: '', music: '' };
{
  const { SwarmBoard, CHARGE, SYNERGY_MAX } = await import('../web/js/swarm.js');
  const S = sfx.swarm;
  const proto = Object.getPrototypeOf(S);
  const heard = {};
  const kept = {};
  for (const k of Object.getOwnPropertyNames(proto)) {
    const d = Object.getOwnPropertyDescriptor(proto, k);
    if (k === 'constructor' || k.startsWith('_') || typeof d.value !== 'function') continue;
    kept[k] = d.value;
    proto[k] = function (...args) {
      heard[k] = (heard[k] || 0) + 1;
      return d.value.apply(this, args);
    };
  }
  const sounds = () => Object.values(heard).reduce((a, n) => a + n, 0);
  const crit = econ.effect.bind(econ);
  econ.effect = (k) => (k === 'crit' ? 0 : crit(k)); // no random crits: the charge is checked
  const onLoot = arena.onLoot;
  const onReward = arena.onReward;
  const looted = [];
  const paid = [];
  arena.onLoot = (o) => looted.push(o.amount);
  arena.onReward = (amount) => paid.push(amount);
  const payouts = [];
  let wins = 0;
  const hooks = { refusal: (e) => `rule ${e}`, quiet: () => false, onWin: () => wins++, onPayout: (total, tier) => payouts.push({ total, tier }) };
  let board = null;
  let hpZero = 0;
  const step = (sec) => {
    for (let k = 0; k < Math.round(sec * 60); k++) {
      stepFrame();
      if (board && board.core.hp <= 0.001 && board.openCount() > 0) hpZero++;
    }
  };
  const tapAt = (x, y) => {
    arena.click({ clientX: 800 + x, clientY: 80 + y });
    arena.hold = null;
  };
  const agents = [
    { id: 'A', role: 'free', model: { ref: 'claude-code/opus', label: 'Claude Code · Opus 5.5' } },
    { id: 'B', role: 'free', model: { ref: 'codex/gpt-5.5', label: 'Codex · GPT-5.5' } },
    { id: 'C', role: 'free', model: { ref: 'grok/grok-5', label: 'Grok · Grok 5' } },
  ];
  const criteria = ['The list page opens in 1 s', 'All tests pass', 'Reviewed and merged'];
  const newBoard = () => {
    board = new SwarmBoard(arena, hooks);
    arena.swarmBoard = board;
    arena.setScene('swarm');
    return board;
  };
  try {
    arena.resetTurn();
    arena.lockUntil = 0;
    arena.lowFlash = false;
    arena.reduceMotion = false;
    newBoard();
    const ev = (o) => board.onEvent(o);
    const post = (agent, task, deps = [], extra = {}) => ev({ type: 'swarm.post', agent, task, title: `task ${task}`, deps, ...extra });
    const status = (agent, task, st) => ev({ type: 'swarm.status', agent, task, status: st });
    const celebBefore = celebrations.length;
    ev({ type: 'swarm.start', id: 'sim', goal: 'Make the list page fast', agents, kernel: { version: '0.4.0', theorems: 31 } });
    ev({ type: 'swarm.criteria', agent: 'A', criteria, check: 'npm test' });
    step(0.5);
    const noBgm = !S.bgm && !S.playing;
    post('A', 1);
    post('A', 2);
    post('B', 3, [{ on: 1, kind: 'hard' }]);
    post('C', 4, [{ on: 2, kind: 'art', name: 'report' }]);
    post('C', 5, [{ on: 1, kind: 'hard' }, { on: 3, kind: 'hard' }]);
    const armour = board.openCount();
    status('A', 1, 'claimed');
    status('A', 1, 'running');
    ev({ type: 'swarm.move', agent: 'A', move: 'start', task: 1 });
    status('B', 2, 'running');
    ev({ type: 'swarm.agent', agent: 'C', state: 'working' });
    ev({ type: 'swarm.say', agent: 'A', text: 'looking for what is slow' });
    ev({ type: 'swarm.cmd', agent: 'A', command: 'rg -n SELECT src/', ok: true });
    ev({ type: 'swarm.cmd', agent: 'B', command: 'npm run build', ok: false });
    ev({ type: 'swarm.refused', agent: 'C', move: 'start', task: 4, error: 'depsNotMet' });
    const shields = board.shields.length;
    ev({ type: 'swarm.fence', agent: 'B', command: 'curl example.com', why: 'network' });
    ev({ type: 'swarm.lock', agent: 'A', task: 1, key: 'src/db.js', on: true });
    ev({ type: 'swarm.usage', agent: 'B', level: 'near', pct: 85 });
    step(1);
    const cmdShake = board.maxShake;
    // the player: 12 taps on the core, a hold, a key
    const P = board.L().core;
    const paidBefore = paid.length;
    for (let i = 0; i < 12; i++) {
      tapAt(P.x, P.y);
      step(0.12);
    }
    step(0.6);
    const chargeTaps = board.charge;
    arena.click({ clientX: 800 + P.x, clientY: 80 + P.y }); // held down for 1 s: the rapid repeat
    step(1);
    arena.hold = null;
    step(0.6);
    const chargeHeld = board.charge;
    const stageBefore = board.chargeStage();
    const tapsPaid = paid.length - paidBefore;
    const items0 = board.armory.items.length;
    arena.kick(0.5, false, 'a');
    const typed = board.armory.items.length > items0;
    step(0.6);
    // a task done, then hand-offs: an artifact (flow) and finished tasks other agents waited on → SYNERGY ×4
    status('A', 1, 'done');
    ev({ type: 'swarm.flow', from: 'B', to: 'C', artifact: 'report' });
    status('B', 3, 'running');
    step(1.2);
    status('B', 2, 'done');
    status('B', 3, 'done');
    status('C', 5, 'running');
    step(2);
    const synergy = board.synergy.best;
    // the check command fails; its fix round is posted
    ev({ type: 'swarm.check', state: 'running', command: 'npm test', by: 'C', round: 0 });
    step(1.3);
    ev({ type: 'swarm.check', state: 'failed', command: 'npm test', by: 'C', code: 1, round: 0 });
    post('CHECK', 6, [], { check: true });
    const banner = board.banners.map((b) => b.text).join();
    step(0.5);
    // a merge pays the FINISH CHARGE
    ev({ type: 'swarm.merge', agent: 'C', task: 3 });
    const released = board.charge === 0 && celebrations.slice(celebBefore).some((c) => /FINISH ×/.test(c));
    step(1);
    // FX: CALM: a merge without flash, shake, camera punch or freeze (the sound and the numbers stay)
    arena.lowFlash = true;
    arena.flashAll = 0;
    arena.shake = 0;
    arena.hitstop = 0;
    board.cam.shake = 0;
    board.cam.zoom = 0;
    board.enemyBlasts = [];
    const heardCalm = heard.mergeSlam || 0;
    ev({ type: 'swarm.merge', agent: 'C', task: 2 });
    const calmOk = arena.flashAll === 0 && arena.shake === 0 && board.cam.shake === 0 && board.cam.zoom === 0 && arena.hitstop === 0 && board.enemyBlasts.length === 0 && (heard.mergeSlam || 0) === heardCalm + 1;
    step(0.5);
    arena.lowFlash = false;
    // the last task: the core glows and its HP stays above 0
    status('C', 4, 'running');
    status('C', 4, 'done');
    status('C', 5, 'done');
    status('A', 6, 'running');
    step(1);
    const last = { open: board.openCount(), hp: board.core.hp, heat: board.core.heat };
    status('A', 6, 'done');
    ev({ type: 'swarm.check', state: 'passed', command: 'npm test', by: 'A', code: 0, round: 1 });
    ev({ type: 'swarm.verifying', turns: 1 });
    step(1);
    const hpOpen = board.core.hp;
    // LUCKY DATA: an orb due now; a tap on it pays and cheers every agent. A tap on an agent cheers it
    board.orbAt = arena.t;
    step(0.3);
    const orb = board.orbs[0];
    const lootOrb = looted.length;
    if (orb) tapAt(orb.x, orb.y);
    const orbOk = !!orb && board.orbsGot === 1 && looted.length > lootOrb && [...board.agents.values()].every((x) => x.cheer > 0.5);
    step(1.2);
    const A = board.agents.get('A');
    const ap = board.agentPos(A);
    tapAt(ap.x, ap.y);
    const cheered = A.cheer > 0.5;
    const hintLive = arena.tapHint();
    const bossHiddenDuringWork = !board.boss.active;
    const waveBeforeEnd = { wave: board.wave, kills: board.kills, multi: board.multiKills, wipes: board.wipes };
    // the end: Final Boss descends → FINAL BURST hit → ~1.1s chained explosions → colossal detonation → count-up & payout
    ev({ type: 'swarm.end', id: 'sim', status: 'met', counts: { moves: 9, refused: 1 }, tasks: { done: 6, failed: 0, left: 0 }, verification: { status: 'met', results: criteria.map((c) => ({ criterion: c, verdict: 'met' })), check: { command: 'npm test', ok: true } } });
    const bossSpawned = board.boss.active && !board.boss.landed && !board.boss.fired;
    const locked = arena.lockUntil - arena.t;
    const F = board.finale;
    step(1.25); // mid-collapse (~0.55s after FINAL BURST hit): boss must still be alive & exploding in chains
    const midCollapse = { phase: board.boss.phase, dead: board.core.dead, booms: board.boss.boomCount, prog: Number(board.boss.dyingProg.toFixed(2)) };
    step(F.span);
    const collapseDur = board.boss.detonatedAt - board.boss.burstAt;
    const hintEnd = arena.tapHint();
    const winCelebs = celebrations.slice(celebBefore).filter((c) => /GOAL CLEAR|SYNERGY ×\d|FIX|FINISH/.test(c));
    const need = ['star', 'armor', 'laser', 'superLaser', 'shot', 'hit', 'autoShot', 'autoHit', 'chainStep', 'buff', 'cutin', 'crossfire', 'fizz', 'crystal', 'hex', 'relay', 'synergy', 'crack', 'fixRound', 'nearMiss', 'checkStart', 'checkTick', 'checkPass', 'verifyRoll', 'mergeSlam', 'chargeUp', 'orbAppear', 'orbGrab', 'cheer', 'lastTask', 'stamp', 'coreBlast', 'multiKill', 'bossWarn', 'bossLand', 'finalBurst', 'bossBoom'];
    const missing = need.filter((k) => !heard[k]);
    swarmSum.live = `waves ${waveBeforeEnd.wave} · kills ${waveBeforeEnd.kills} (multi ${waveBeforeEnd.multi}, wipes ${waveBeforeEnd.wipes}) · boss ${bossHiddenDuringWork && bossSpawned && board.boss.detonated ? `descend→${board.boss.boomCount}booms(${collapseDur.toFixed(2)}s)→shatter` : 'err'} · shields ${shields} · beams ${board.beamCount} · maxShake ${board.maxShake} · chain ×${board.chain.best} · buffs ${board.buffCount} · cutins ${board.cutinCount} · crossfire ${board.crossfireCount} · charge ${Math.round(chargeTaps)}→${Math.round(chargeHeld)} (×${CHARGE[stageBefore].m}) · SYNERGY ×${synergy} · ${banner} · rows ${F.rows.length} ${F.kind} tier ${F.tier} +${F.reward}`;
    check(noBgm && !S.bgm && !S.playing, `Swarm plays crisp SEs without a BGM loop (${noBgm})`);
    check(bossHiddenDuringWork && waveBeforeEnd.wave >= 2 && waveBeforeEnd.kills >= 25 && waveBeforeEnd.multi >= 3 && waveBeforeEnd.wipes >= 1, `Swarm sweeps diverse enemy waves in multi-kill bursts and full wipes while hiding the boss during work (${JSON.stringify({ bossHiddenDuringWork, ...waveBeforeEnd })})`);
    check(bossSpawned && midCollapse.phase === 'dying' && !midCollapse.dead && midCollapse.booms >= 2 && board.boss.detonated && board.boss.boomCount >= 6 && collapseDur >= 0.95 && board.boss.phase === 'dead' && board.core.dead, `Final Boss collapses over ~1.1s of chained explosions before colossal detonation (${JSON.stringify({ bossSpawned, midCollapse, booms: board.boss.boomCount, collapseDur: Number(collapseDur.toFixed(2)), detonated: board.boss.detonated, dead: board.core.dead })})`);
    check(board.beamCount >= 10 && board.maxShake >= 24 && cmdShake >= 14, `high-frequency lasers and strong palpable screen shake fire during Swarm combat (beams ${board.beamCount}, cmdShake ${cmdShake}, maxShake ${board.maxShake})`);
    check(board.chain.best >= 8 && board.buffCount >= 4 && board.cutinCount >= 3 && board.crossfireCount >= 1, `working agents auto-attack to build CHAIN, buff each other, show ARENA-local cut-ins and fire CROSSFIRE (chain ×${board.chain.best}, buffs ${board.buffCount}, cutins ${board.cutinCount}, crossfire ${board.crossfireCount})`);
    check(armour === 5 && shields === 1 && board.moves >= 1 && board.refused === 1, `posts add tasks and a refusal raises a shield (${armour} tasks, ${shields} shield)`);
    check(tapsPaid >= 12 && chargeTaps >= CHARGE[2].at && chargeHeld > chargeTaps && typed, `taps and a hold blast enemy waves, pay Cr and fill the FINISH CHARGE; a key flies too (${tapsPaid} paid, charge ${Math.round(chargeTaps)} → ${Math.round(chargeHeld)}, key ${typed})`);
    check(released && stageBefore >= 2, `a merge pays the FINISH CHARGE (stage ${stageBefore}, released ${released})`);
    check(synergy === SYNERGY_MAX && winCelebs.some((c) => c === `2:SYNERGY ×${SYNERGY_MAX}!`), `hand-offs in a row reach SYNERGY ×${SYNERGY_MAX} (${synergy}; ${winCelebs.join(' | ')})`);
    check(board.fixRounds === 1 && banner === 'FIX ROUND #1!', `a failed check with its fix task shows FIX ROUND #1 (${board.fixRounds}, ${banner})`);
    check(calmOk, `FX: CALM: a merge has no flash, shake, camera punch, blast rings or freeze, and keeps its sound (flash ${arena.flashAll}, shake ${arena.shake}, cam ${board.cam.shake}, stop ${arena.hitstop})`);
    check(last.open === 1 && last.hp > 0.02 && last.heat > 0.5 && hpOpen > 0 && hpZero === 0, `the last task: honest HP stays above 0 while a task is open and heat rises (${JSON.stringify(last)}, frames at 0: ${hpZero})`);
    check(orbOk && cheered, `the gold orb pays and cheers every agent; a tap on an agent cheers it (orb ${orbOk}, cheer ${cheered})`);
    check(hintLive.tap === 'arena.tap.swarm' && hintLive.hold === 'arena.tap.rush' && hintEnd.tap === 'arena.tap.strike', `the tap line says what a tap does on the Swarm board (${hintLive.tap} / ${hintEnd.tap})`);
    check(locked > 3, `the RESULT waits for the boss burst and count-up (${locked.toFixed(1)} s)`);
    check(F.kind === 'win' && F.rows.length === criteria.length + 1 && F.rows.every((r) => r.done && r.ok) && F.out && F.paid && board.core.dead && wins === 1 && payouts.length === 1 && payouts[0].total === F.reward && payouts[0].tier >= 1, `the goal met: every row is stamped, the Final Core breaks, then one payout finale (${JSON.stringify({ kind: F.kind, rows: F.rows.length, wins, payouts })})`);
    check(winCelebs.some((c) => /^[45]:GOAL CLEAR!!$/.test(c)) && (heard.stamp || 0) === F.rows.length, `GOAL CLEAR is a celebrate() of level 4 or 5, with one stamp sound per row (${winCelebs.join(' | ')}, stamps ${heard.stamp})`);
    check(!missing.length, `every Swarm sound is played in the script (missing: ${missing.join(', ') || '-'})`);
    const bs = S.boss && S.boss.stats;
    check(bs && bs.waveshapers >= 20 && bs.fmNodes >= 10 && bs.ducks >= 2, `dedicated native WebAudio BossSfx invokes WaveShaper distortion, FM modulation and 55ms suction bus ducking across Swarm + RAID (${JSON.stringify(bs)})`);
    // a near miss: some criteria not met → Final Boss cracks & retreats, PARTIAL CLEAR and "N left"
    arena.lockUntil = 0;
    newBoard();
    ev({ type: 'swarm.start', id: 'sim2', goal: 'x', agents, kernel: null });
    ev({ type: 'swarm.criteria', agent: 'A', criteria });
    post('A', 1);
    status('A', 1, 'done');
    step(0.3);
    const nearBefore = heard.nearMiss || 0;
    const c2 = celebrations.length;
    ev({ type: 'swarm.end', id: 'sim2', status: 'partial', tasks: { done: 1, failed: 0, left: 0 }, verification: { status: 'partial', results: [{ criterion: criteria[0], verdict: 'met' }, { criterion: criteria[1], verdict: 'unmet' }, { criterion: criteria[2], verdict: 'unknown' }] } });
    step(board.finale.span + 0.3);
    const N = board.finale;
    swarmSum.near = `${N.kind} · ${N.okN}/${N.total} · left ${N.left} · retreat ${board.boss.retreat} · ${celebrations.slice(c2).join(' | ')}`;
    check(N.kind === 'near' && N.left === 2 && !board.core.dead && board.boss.retreat && (heard.nearMiss || 0) > nearBefore && celebrations.slice(c2).includes('2:PARTIAL CLEAR'), `a partial goal: the Final Boss cracks and retreats, rows are counted, a near-miss sound and "2 left" (${swarmSum.near})`);
    // joining a Swarm under way: the state only (no sound, effect, Cr or celebration)
    arena.lockUntil = 0;
    const quiet = new SwarmBoard(arena, hooks);
    quiet.quiet = true;
    const q0 = { s: sounds(), c: celebrations.length, l: looted.length, pops: arena.pops.length, parts: arena.parts.length, rings: arena.rings.length };
    const qev = (o) => quiet.onEvent(o);
    qev({ type: 'swarm.start', id: 'sim3', goal: 'x', agents, kernel: null });
    qev({ type: 'swarm.criteria', agent: 'A', criteria, check: 'npm test' });
    qev({ type: 'swarm.post', agent: 'A', task: 1, title: 'a', deps: [] });
    qev({ type: 'swarm.post', agent: 'B', task: 2, title: 'b', deps: [{ on: 1, kind: 'hard' }] });
    qev({ type: 'swarm.status', agent: 'A', task: 1, status: 'done' });
    qev({ type: 'swarm.status', agent: 'B', task: 2, status: 'running' });
    qev({ type: 'swarm.flow', from: 'A', to: 'B', artifact: 'r' });
    qev({ type: 'swarm.refused', agent: 'C', move: 'claim', task: 2, error: 'badState' });
    qev({ type: 'swarm.cmd', agent: 'B', command: 'npm test', ok: true });
    qev({ type: 'swarm.check', state: 'failed', command: 'npm test', round: 0 });
    qev({ type: 'swarm.post', agent: 'CHECK', task: 3, title: 'fix', deps: [], check: true });
    qev({ type: 'swarm.merge', agent: 'B', task: 1 });
    qev({ type: 'swarm.status', agent: 'B', task: 2, status: 'done' });
    qev({ type: 'swarm.status', agent: 'C', task: 3, status: 'done' });
    qev({ type: 'swarm.end', id: 'sim3', status: 'met', verification: { status: 'met', results: criteria.map((c) => ({ criterion: c, verdict: 'met' })) } });
    const q1 = { s: sounds(), c: celebrations.length, l: looted.length, pops: arena.pops.length, parts: arena.parts.length, rings: arena.rings.length };
    quiet.quiet = false;
    swarmSum.quiet = `tasks ${quiet.tasks.size} · scars ${quiet.core.scars.length} · finale ${quiet.finale && quiet.finale.kind} · sounds +${q1.s - q0.s} · pops +${q1.pops - q0.pops}`;
    check(JSON.stringify(q0) === JSON.stringify(q1) && quiet.tasks.size === 3 && quiet.core.scars.length === 1 && quiet.fixRounds === 1 && quiet.core.dead && quiet.finale.rows.every((r) => r.done) && quiet.finale.paid && !quiet.shields.length && !quiet.relays.length && !quiet.cutinCount && !quiet.buffCount && !quiet.crossfireCount && !quiet.beamCount && !quiet.maxShake && !quiet.kills && !quiet.enemies.length, `a quiet join sets the state only (${swarmSum.quiet}; before ${JSON.stringify(q0)} after ${JSON.stringify(q1)})`);
    // scene switch + phone-width layout (390 × 300): board disposes cleanly and lays out without overlap
    arena.lockUntil = 0;
    newBoard();
    board.onEvent({ type: 'swarm.start', id: 'sim4', goal: 'x', agents, kernel: null });
    step(0.3);
    arena.setScene('idle');
    step(0.2);
    arena.setScene('swarm');
    step(0.2);
    // a phone-width canvas (390 × 300): the board is laid out again and drawn
    const rect = canvas.getBoundingClientRect;
    canvas.getBoundingClientRect = () => ({ left: 800, top: 80, width: 390, height: 300 });
    arena.resize();
    board.onEvent({ type: 'swarm.criteria', agent: 'A', criteria: [...criteria, 'four', 'five', 'six', 'seven'], check: 'npm test' });
    for (let i = 1; i <= 9; i++) board.onEvent({ type: 'swarm.post', agent: agents[i % 3].id, task: i, title: `a long task title number ${i}`, deps: i > 2 ? [{ on: i - 2, kind: 'hard' }] : [] });
    board.onEvent({ type: 'swarm.say', agent: 'B', text: 'a long line that the bubble has to cut at its width' });
    board.onEvent({ type: 'swarm.check', state: 'running', command: 'npm test -- --runInBand', by: 'B', round: 0 });
    step(1);
    const narrow = board.L();
    // 10-agent Swarm 2-row staggered V-formation check on desktop (640×320) and phone (390×300)
    {
      arena.lockUntil = 0;
      newBoard();
      const tenAgents = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].map((id, idx) => ({
        id,
        role: idx === 0 ? 'lead' : 'worker',
        provider: ['claude', 'codex', 'gemini'][idx % 3],
        label: idx === 0 ? 'Lead' : `Worker ${id}`,
      }));
      board.onEvent({ type: 'swarm.start', id: 'sim10', goal: '10-agent formation', agents: tenAgents, kernel: null });
      for (let i = 1; i <= 10; i++) {
        const ag = tenAgents[i - 1].id;
        board.onEvent({ type: 'swarm.post', agent: ag, task: i, title: `T${i}`, deps: [] });
        board.onEvent({ type: 'swarm.status', agent: ag, task: i, status: 'running' });
      }
      board.onEvent({ type: 'swarm.lock', agent: 'A', files: ['a.js'] });
      board.onEvent({ type: 'swarm.lock', agent: 'F', files: ['f.js'] });
      board.onEvent({ type: 'swarm.say', agent: 'B', text: 'front row' });
      board.onEvent({ type: 'swarm.say', agent: 'G', text: 'back row' });
      const checkFormation = (w, h) => {
        canvas.getBoundingClientRect = () => ({ left: 800, top: 80, width: w, height: h });
        arena.resize();
        step(1.2);
        const lay = board.L();
        const pts = [...board.agents.values()].map((A) => board.agentPos(A));
        let minDist = Infinity;
        for (let i = 0; i < pts.length; i++) {
          for (let j = i + 1; j < pts.length; j++) {
            const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
            if (d < minDist) minDist = d;
          }
        }
        const rows = new Set(pts.map((p) => p.row)).size;
        const inBounds = pts.every((p) => p.x >= 10 && p.x <= w - 10 && p.y > lay.core.y + lay.core.R && p.y < lay.stars.y0);
        return { twoRow: lay.ag.twoRow, compact: lay.ag.compact, rows, minDist, s: lay.ag.s, inBounds, beams: board.beams.length, beamCount: board.beamCount, maxShake: board.maxShake };
      };
      const desk10 = checkFormation(640, 320);
      const phone10 = checkFormation(390, 300);
      canvas.getBoundingClientRect = rect;
      arena.resize();
      arena.resetTurn();
      swarmSum.ten = `desk minDist ${desk10.minDist.toFixed(1)} (s ${desk10.s.toFixed(1)}) · phone minDist ${phone10.minDist.toFixed(1)} (s ${phone10.s.toFixed(1)}) · beams ${phone10.beamCount} (live ${phone10.beams}) · maxShake ${phone10.maxShake}`;
      check(desk10.twoRow && desk10.compact && desk10.rows === 2 && desk10.inBounds && desk10.minDist >= desk10.s * 2.1, `10-agent Swarm desktop 2-row formation has no overlap (${JSON.stringify(desk10)})`);
      check(phone10.twoRow && phone10.compact && phone10.rows === 2 && phone10.inBounds && phone10.minDist >= phone10.s * 2.0, `10-agent Swarm phone 390px 2-row formation has no overlap (${JSON.stringify(phone10)})`);
      check(phone10.beamCount >= 8 && phone10.beams <= 30 && phone10.maxShake <= 42, `10-agent Swarm keeps laser density and shake bounded (${swarmSum.ten})`);
    }
    canvas.getBoundingClientRect = rect;
    arena.resize();
    arena.resetTurn();
    swarmSum.music = `bgm none · beams ${board.beams.length} · phone ${narrow.w}×${narrow.h} R ${narrow.core.R.toFixed(0)}`;
    check(!S.bgm && !arena.swarmBoard && arena.scene === 'idle' && !board.beams.length, `the Swarm board clears cleanly when leaving (${swarmSum.music})`);
    check(narrow.narrow && narrow.list && narrow.list.x0 > narrow.stars.x0 && narrow.core.y + narrow.core.R < narrow.ag.y - narrow.ag.s, `the phone-width layout keeps the core above the agents and the checklist beside the stars (${JSON.stringify({ core: narrow.core, ag: narrow.ag, list: narrow.list })})`);
  } catch (err) {
    failures.push(`swarm board: ${err.stack || err}`);
  }
  for (const [k, fn] of Object.entries(kept)) proto[k] = fn;
  econ.effect = crit;
  arena.onLoot = onLoot;
  arena.onReward = onReward;
  arena.lowFlash = false;
  arena.resetTurn();
  arena.setScene('idle');
}
check(maxActive < 700, `audio voice budget exceeded in party mode: ${maxActive} active sources`);
check(fx.rockets.length === 0 && fx.stars.length === 0 && fx.bolts.length === 0 && fx.queue.length === 0, 'fx styles left objects behind after the party RAID');

Object.assign(summary, {
  party: `${party.stages.join('→')} · KO ${party.kos} · retry ${party.retries} · BOSS ${party.encounters} (queue ${party.maxQueue})`,
  partyFx: party.fx,
  partyJoin: party.restore,
  partyBenched: party.benched,
  partyStop: party.stop,
  waiting: `wait ticks ${waits.waitTicks} · think pulses ${waits.thinkPulses} · cast ticks ${waits.castPulses} · grand stages ${waits.marks.join('/')} · release LV ${waits.release} · ${waits.heat || 'heat ?'}`,
  tapRush: `amounts ${rush.amounts} · paid in ${rush.scenesPaid.join('/')} · ${rush.cast} · spin ${rush.spin} · ${rush.hot}`,
  offScreen: `RESULT coins ${unseen.coins} · wait ticks ${unseen.waitTicks} · frames drawn off screen ${unseen.off} · back on screen ${unseen.back}`,
  swarm: swarmSum.live,
  swarmNear: swarmSum.near,
  swarmJoin: swarmSum.quiet,
  swarmMusic: swarmSum.music,
  swarm10: swarmSum.ten,
  maxActiveVoices: maxActive,
});

if (verbose) console.log(JSON.stringify({ ...summary, celebrationList: celebrations }, null, 2));
else console.log(Object.entries(summary).map(([k, v]) => `  ${k}: ${v}`).join('\n'));
if (coverage) {
  const never = [...coverage].filter(([, n]) => !n).map(([k]) => k).sort();
  console.log(`\nArena coverage: ${coverage.size - never.length} of ${coverage.size} methods ran; never called (${never.length}):\n  ${never.join(' ') || '-'}`);
}
if (failures.length) {
  console.error(`\n✗ ${failures.length} check(s) failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\n✓ simulation passed');
