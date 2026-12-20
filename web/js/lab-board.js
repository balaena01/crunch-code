// LAB Mode Verification Cascade board on the 2D ARENA (scene 'lab').
// Driven by the exact lab.* events emitted by server/lab/run.js (and by the client-side script demo).
// Swarm-grade combat tempo & juice:
//   - Active branches continuously assault their current Verification Cascade gate (0.22-0.44s cadence)
//     with instant neon lasers & 2-3 bolt volleys, recoil kick, gate hit cracks, damage pops & HIT CHAIN.
//   - lab.progress fires a thick piercing super rail-laser.
//   - Gate breakthroughs shatter the gate slot with debris, double rings, super-laser punch & jolt.
//   - Gate 3 (VERIFIED) fires a mega golden laser into the Ledger Core / Score Tower + ARENA-local cut-in.
//   - Closed-doors / tamper / scope_denied fire crimson counter-lasers back from the gate before dropping.
//   - Escape (lab.gen escape:true) triggers tier-2 ESCAPE OVERDRIVE!! cut-in + all-lane crossfire salvo.
//   - Chef -> Taster (lab.tasting) lands golden shockwaves & grants TASTER BOOST! (+speed/+crit aura).
//   - Victory lab.end runs a 3-stage finale: FINAL CONVERGENCE mega-beam -> 1.1s chained explosions ->
//     grand detonation -> LAB CLEAR cut-in + payoutFinale (BIG WIN / MEGA WIN / GRAND JACKPOT).
// Drawing lives in lab-draw.js; sounds reuse arena.sfx & arena.sfx.swarm (zero new audio files).
import { C, fmt } from './theme.js';
import {
  clamp, PROVIDERS, HERO_PALETTE, providerOfRef, heroName,
} from './arena-common.js';
import { drawLab, drawLabTop, GATE_DEFS, GOLD, fmtScore, fmtDelta } from './lab-draw.js';

const CHAIN_STEPS = [0, 8, 18, 32, 50, 75];
const CHAIN_WINDOW = 3.8;
const TASTING_DUR = 3.1;
const TASTER_BOOST_DUR = 7.4;
const rand = (a, b) => a + Math.random() * (b - a);

function clipPlain(s, max = 80) {
  const clean = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : clean;
}

const DOOR_LABEL = {
  duplicate: 'DUPLICATE',
  known_spec: 'KNOWN SPEC',
  not_reproduced: 'NO REPRO',
  refuted_fp: 'REFUTED',
  not_confirmed: 'UNCONFIRMED',
  score_regressed: 'REGRESSED',
  tamper_detected: 'TAMPER',
  scope_denied: 'SCOPE DENY',
  no_claim: 'NO CLAIM',
  refuter_error: 'REFUTER ERR',
  error: 'ERROR',
};

function providerFrom(modelRef, providerHint) {
  const hint = String(providerHint || '').toLowerCase();
  if (hint && PROVIDERS[hint]) return hint;
  const fromRef = providerOfRef(modelRef).toLowerCase();
  if (fromRef && PROVIDERS[fromRef]) return fromRef;
  const hay = `${hint} ${modelRef || ''}`.toLowerCase();
  if (/claude/.test(hay)) return 'claude-code';
  if (/codex/.test(hay)) return 'codex';
  if (/grok/.test(hay)) return 'grok';
  if (/gemini/.test(hay)) return 'gemini';
  if (/deepseek/.test(hay)) return 'deepseek';
  if (/ollama|lmstudio|local|llama/.test(hay)) return 'ollama';
  if (/openai|gpt/.test(hay)) return 'openai';
  if (/mock/.test(hay)) return 'mock';
  return '';
}

// Map server/lab/run.js numeric stage (STAGE = { lit: 1, refute: 2, confirm: 3, verify: 4, ledger: 6 })
// to visual gate column index (0=VERIFY, 1=REFUTE, 2=CONFIRM, 3=VERIFIED, -1=pre-VERIFY).
function doorGateIndex(stage) {
  const n = Number(stage);
  if (n === 1) return -1;
  if (n === 4) return 0;
  if (n === 2) return 1;
  if (n === 3) return 2;
  return 0;
}

function makeCrackSegs(big = false) {
  const segs = [];
  const count = big ? 5 : 3;
  const reach = big ? 20 : 12;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + rand(-0.4, 0.4);
    const r1 = reach * rand(0.4, 0.7);
    const r2 = reach * rand(0.85, 1.25);
    const a2 = a + rand(-0.5, 0.5);
    segs.push([Math.cos(a) * r1, Math.sin(a) * r1, Math.cos(a2) * r2, Math.sin(a2) * r2]);
  }
  return segs;
}

export class LabBoard {
  // hooks: { quiet?, onBranchClick?, onWin?, onPayout?, onVisualCoins?, onDispose?, demo?, sessionId?, runId? }
  constructor(arena, hooks = {}) {
    this.a = arena;
    this.hooks = hooks;
    this.quiet = false;
    this.isDemo = !!hooks.demo;
    this.runId = hooks.runId || '';
    this.track = 'audit';
    this.goal = '';
    this.kernelVersion = null;
    this.gen = 0;
    this.maxGen = 5;
    this.branchWidth = 4;
    this.timeLimitMin = 0;
    this.startedAt = arena.t;
    this.startedWall = Date.now();
    this.counts = { candidates: 0, verifyPass: 0, refutePass: 0, confirmPass: 0, verified: 0, doors: 0 };
    this.baselineScore = null;
    this.bestScore = null;
    this.bestBranchId = null;
    this.vaultEntries = 0;
    this.notesCount = 0;
    this.noteFlash = 0;

    // Branches: Map<id, branchState> and activeIds (current gen, max 5 displayed)
    this.branches = new Map();
    this.activeIds = [];
    this.findings = [];
    this.doors = [];

    // Combat, camera & juicy FX state (mirrors SwarmBoard)
    this.cam = { shake: 0, zoom: 0, rot: 0 };
    this.chain = { n: 0, at: -99, best: 0, stage: 0, pop: 0 };
    this.beams = []; // { x0, y0, x1, y1, color, width, dur, superBeam, slot, born }
    this.counterBeams = []; // crimson beams fired back by rejecting gates
    this.shots = []; // curved volley bolts { x0, y0, x1, y1, arc, color, gateIdx, slot, buffed, born, dur, landed }
    this.gateFlash = [0, 0, 0, 0];
    this.gateHit = [0, 0, 0, 0];
    this.gateFail = [0, 0, 0, 0];
    this.gateCracks = []; // { gate, y, color, big, born, dur, segs }
    this.cutin = null;
    this.cutinAt = -99;
    this.crossfire = null;
    this.evolution = null; // Gen N -> Gen N+1 evolution wave (DNA double helix, gene rain, gate rebuild)
    this.evoHeroUntil = -99;
    this.tasterBoostStart = -99;
    this.tasterBoostDur = TASTER_BOOST_DUR;
    this.tasterBoostUntil = -99;

    this.shutters = [];
    this.falling = [];
    this.slashes = [];
    this.tastings = [];
    this.ripples = [];
    this.banners = [];
    this.alertFlash = { alpha: 0, color: C.red, label: '', born: -9 };
    this.corePulse = 0;
    this.doorsBinPulse = 0;
    this.ticker = { text: '', color: '#b8c4e0', at: -9 };

    this.ended = null;
    this.finale = null;
    this.finaleSeq = null;
    this.disposed = false;
    this._L = null;
    this._seq = 0;
  }

  get onStage() {
    return this.a.labBoard === this;
  }

  get silent() {
    return this.quiet || !this.onStage || !!(this.hooks.quiet && this.hooks.quiet());
  }

  get calm() {
    const a = this.a;
    return !!(a.reduceMotion || a.lowFlash || a.density < 0.3);
  }

  get lite() {
    const a = this.a;
    return !!(a.density < 0.6 || a.reduceMotion || a.w < 420);
  }

  get sfx() {
    return this.a.sfx || null;
  }

  get snd() {
    return this.a.sfx && this.a.sfx.swarm ? this.a.sfx.swarm : null;
  }

  get div() {
    return this.a.econ ? this.a.econ.effect('dividend') : 1;
  }

  get payoutDue() {
    return !!(this.finale && this.finale.kind === 'win' && !this.finale.paid);
  }

  // Emit coins: real a.loot during live LAB runs; purely visual coins during ?lab demo (no server Cr save).
  emitLoot(amount, x, y, count = 6, color = GOLD) {
    if (this.silent || !(amount > 0)) return;
    if (this.isDemo) {
      if (this.hooks.onVisualCoins) this.hooks.onVisualCoins(x, y, count, color);
      return;
    }
    this.a.loot(amount, x, y, count, color);
  }

  // Camera jolt: sustained shake + zoom kick + micro-tilt + flash + hit-stop (zeroed in CALM, gentler on mobile)
  jolt(shake, { zoom = 0, rot = 0, flash = 0, stop = 0 } = {}) {
    if (this.calm || this.silent) return;
    const damp = this.a.touchDraw || this.a.w < 460 ? 0.55 : 1;
    if (shake > 0) {
      const sh = shake * damp;
      this.a.shake = Math.max(this.a.shake, sh);
      this.cam.shake = Math.max(this.cam.shake, sh);
    }
    if (zoom > 0) this.cam.zoom = Math.min(0.1, Math.max(this.cam.zoom, zoom * damp));
    if (rot > 0) this.cam.rot = clamp((Math.random() < 0.5 ? -1 : 1) * rot * damp, -0.036, 0.036);
    if (flash > 0) this.a.flashAll = Math.max(this.a.flashAll, flash * damp);
    if (stop > 0) this.a.hitstopReq(stop * (damp < 1 ? 0.8 : 1));
  }

  L() {
    const { w, h } = this.a;
    const hudTop = this.a.idleTop ? 36 : 0; // clear of .cz-tabs
    const lanes = clamp(this.activeIds.length || this.branchWidth || 4, 1, 5);
    const key = `${w}|${h}|${hudTop}|${lanes}|${this.track}`;
    if (this._L && this._L.key === key) return this._L;

    const narrow = w < 460;
    const tiny = w < 360;
    const hudH = narrow ? 24 : 26;
    const hudBottom = hudTop + hudH;
    const botH = narrow ? 19 : 22;
    const padX = narrow ? 6 : 10;
    const topY = hudBottom + (narrow ? 15 : 18);
    const botY = h - botH - 4;
    const courseH = Math.max(80, botY - topY);

    const laneW = narrow ? clamp(w * 0.30, 92, 124) : clamp(w * 0.245, 118, 162);
    const coreW = narrow ? clamp(w * 0.145, 48, 64) : clamp(w * 0.145, 68, 92);
    const laneX = padX;
    const gateStart = laneX + laneW + (narrow ? 12 : 20);
    const coreX0 = w - padX - coreW;
    const gateEnd = Math.max(gateStart + 40, coreX0 - (narrow ? 10 : 18));
    const gateSpan = gateEnd - gateStart;
    const gateXs = [
      gateStart + gateSpan * 0.08,
      gateStart + gateSpan * 0.36,
      gateStart + gateSpan * 0.64,
      gateStart + gateSpan * 0.92,
    ];

    const laneGap = narrow ? 4 : 6;
    const laneH = clamp((courseH - laneGap * (lanes - 1)) / lanes, 24, 56);
    const lanesTotalH = laneH * lanes + laneGap * (lanes - 1);
    const laneY0 = topY + (courseH - lanesTotalH) / 2;

    const coreCx = coreX0 + coreW / 2;
    const coreCy = topY + courseH * 0.4;
    const binBox = { x: coreX0 + 2, y: botY - (narrow ? 28 : 32), w: coreW - 4, h: narrow ? 26 : 30 };

    this._L = {
      key, w, h, narrow, tiny, hudTop, hudH, hudBottom, botH, padX, topY, botY, courseH,
      laneX, laneW, laneH, laneGap, laneY0, lanes,
      gateStart, gateEnd, gateXs,
      coreX0, coreW, coreCx, coreCy, binBox,
    };
    return this._L;
  }

  laneY(slotIdx) {
    const L = this.L();
    const i = clamp(slotIdx, 0, Math.max(0, L.lanes - 1));
    return L.laneY0 + i * (L.laneH + L.laneGap) + L.laneH / 2;
  }

  stageX(stage) {
    const L = this.L();
    const gx = L.gateXs;
    if (stage <= 0) return L.laneX + L.laneW + (gx[0] - (L.laneX + L.laneW)) * 0.52;
    if (stage === 1) return (gx[0] + gx[1]) * 0.5;
    if (stage === 2) return (gx[1] + gx[2]) * 0.5;
    if (stage === 3) return (gx[2] + gx[3]) * 0.5;
    return L.coreCx;
  }

  syncCounts(ev) {
    const c = ev && ev.c;
    if (!c || typeof c !== 'object') return;
    if (Number.isFinite(c.candidates)) this.counts.candidates = c.candidates;
    if (Number.isFinite(c.verifyPass)) this.counts.verifyPass = c.verifyPass;
    if (Number.isFinite(c.refutePass)) this.counts.refutePass = c.refutePass;
    if (Number.isFinite(c.confirmPass)) this.counts.confirmPass = c.confirmPass;
    if (Number.isFinite(c.verified)) this.counts.verified = c.verified;
    if (Number.isFinite(c.doors)) this.counts.doors = c.doors;
    if (Number.isFinite(c.gen) && c.gen > this.gen) this.gen = c.gen;
    if (Number.isFinite(c.maxGen) && c.maxGen > 0) this.maxGen = c.maxGen;
  }

  setTicker(text, color = C.ink) {
    if (!text) return;
    this.ticker = { text: String(text), color, at: this.a.t };
  }

  addBranchLog(b, kind, text, extra = {}) {
    if (!b) return;
    b.logs.push({ kind, text: String(text || ''), at: Date.now(), ...extra });
    if (b.logs.length > 40) b.logs.shift();
  }

  // ── Combat helpers (Swarm-grade fire rate, chain, cracks & cut-ins) ──
  hitChain(delta = 1) {
    if (this.silent || this.ended) return;
    const now = this.a.t;
    const Ch = this.chain;
    Ch.n = now - Ch.at <= CHAIN_WINDOW ? Ch.n + delta : delta;
    Ch.at = now;
    Ch.best = Math.max(Ch.best, Ch.n);
    Ch.pop = 1;
    let st = 0;
    for (let i = CHAIN_STEPS.length - 1; i >= 0; i--) {
      if (Ch.n >= CHAIN_STEPS[i]) {
        st = i;
        break;
      }
    }
    if (st > Ch.stage) {
      Ch.stage = st;
      if (this.snd) this.snd.chainStep(st);
      const L = this.L();
      this.a.pop(L.laneX + L.laneW + 44, L.topY + 12, `CHAIN ×${Ch.n}!`, st >= 4 ? C.pink : GOLD, 14 + st);
    }
  }

  stampCrack(gateIdx, y, color, big = false) {
    if (gateIdx < 0 || gateIdx > 3) return;
    this.gateCracks.push({
      gate: gateIdx,
      y,
      color,
      big,
      born: this.a.t,
      dur: big ? 1.05 : 0.45,
      segs: makeCrackSegs(big),
    });
    if (this.gateCracks.length > 18) this.gateCracks.shift();
  }

  hitGate(gateIdx, x, y, { color = C.cyan, crit = false, heavy = false, slot = 0, label = '' } = {}) {
    if (this.silent || this.ended) return;
    const a = this.a;
    const gIdx = clamp(gateIdx, 0, 3);
    const def = GATE_DEFS[gIdx];
    const hitCol = crit ? GOLD : color || def.color;
    this.gateHit[gIdx] = Math.max(this.gateHit[gIdx], heavy ? 1 : crit ? 0.85 : 0.55);
    if (heavy || crit || Math.random() < 0.35) this.stampCrack(gIdx, y, hitCol, heavy);

    const sparks = heavy ? 18 : crit ? 12 : 6;
    a.spawn(x, y, sparks, { colors: [hitCol, '#ffffff', def.color], speed: heavy ? 290 : crit ? 220 : 160, g: 240, life: heavy || crit ? 0.48 : 0.3 });
    if (!this.calm && (heavy || crit)) a.ring(x, y, heavy ? 34 : 20, hitCol, heavy ? 0.32 : 0.22, heavy ? 3.5 : 2);

    const dmg = Math.round(rand(14, 28) * (heavy ? 2.1 : 1) * (crit ? 2.2 : 1));
    const txt = label || (crit ? `${dmg}! CRIT` : `${dmg}${heavy ? '!' : ''}`);
    a.pop(x + rand(-6, 6), y - 10, txt, hitCol, heavy ? 16 : crit ? 14 : 11);
    this.hitChain(heavy ? 2 : 1);

    if (heavy) this.jolt(12, { zoom: 0.026, flash: 0.12, stop: 0.032 });
    else if (crit) this.jolt(7, { zoom: 0.015, stop: 0.018 });
    else this.jolt(3.2, { zoom: 0.005 });

    if (this.snd) {
      if (heavy) this.snd.hit('test', this.chain.n, crit);
      else this.snd.autoHit(slot, this.chain.n, crit);
    }
  }

  fireBeam(b, { x1, y1, color = null, width = 5.2, dur = 0.22, superBeam = false, silent = false, gateIdx = null } = {}) {
    if (!b || this.silent) return;
    const L = this.L();
    const y = this.laneY(b.slot);
    const x0 = Math.max(L.laneX + L.laneW - 4, b.orbX);
    const gIdx = gateIdx != null ? gateIdx : clamp(b.stage, 0, 3);
    const tx = x1 != null ? x1 : L.gateXs[gIdx];
    const ty = y1 != null ? y1 : y + rand(-6, 6);
    const boosted = this.a.t < this.tasterBoostUntil;
    const col = color || (boosted ? GOLD : b.isEscape ? '#b47aff' : b.color);

    this.beams.push({ x0, y0: y, x1: tx, y1: ty, color: col, width, dur, superBeam, slot: b.slot, born: this.a.t });
    if (this.beams.length > 26) this.beams.shift();

    b.kick = Math.max(b.kick || 0, superBeam ? 1 : 0.65);
    b.dx = superBeam ? -7 : -4;
    b.hero.swingAt = this.a.t;
    this.a.spawn(x0, y, superBeam ? 10 : 4, { colors: [col, '#ffffff'], speed: superBeam ? 210 : 130, g: 0, life: 0.2, angle: 0, spread: 0.8 });

    if (superBeam) return;
    const crit = Math.random() < (0.2 + (boosted ? 0.3 : 0) + (b.isEscape ? 0.12 : 0));
    this.hitGate(gIdx, tx, ty, { color: col, crit, heavy: false, slot: b.slot });
    if (!silent && this.snd) this.snd.laser(b.slot, this.chain.n, boosted || crit);
  }

  // Autonomous Swarm-pace attack on the branch's current target gate (every 0.22-0.44s)
  fireAuto(b) {
    if (!b || b.status !== 'running' || this.ended || this.silent) return;
    const L = this.L();
    const gIdx = clamp(b.stage, 0, 3);
    const gx = L.gateXs[gIdx];
    const y = this.laneY(b.slot);
    const boosted = this.a.t < this.tasterBoostUntil;

    // Half instant neon lasers (twin lasers when TASTER BOOST is active!), half 2-3 bolt volleys
    if (Math.random() < (boosted ? 0.58 : 0.5)) {
      this.fireBeam(b, { x1: gx, y1: y + rand(-8, 8), width: boosted ? 6.4 : 4.8, dur: 0.2, gateIdx: gIdx });
      if (boosted && !this.lite) {
        this.fireBeam(b, { x1: gx, y1: y + rand(-12, 12), color: C.cyan, width: 3.8, dur: 0.18, silent: true, gateIdx: gIdx });
      }
      return;
    }

    if (this.shots.filter((s) => s.slot === b.slot && !s.landed).length >= 6) return;
    const x0 = Math.max(L.laneX + L.laneW - 2, b.orbX);
    const bolts = boosted ? 3 : 2;
    const col = boosted ? GOLD : b.isEscape ? '#b47aff' : b.color;
    this.a.spawn(x0, y, boosted ? 6 : 3, { colors: [col, '#ffffff'], speed: 150, g: 0, life: 0.16, angle: 0, spread: 0.9 });
    for (let k = 0; k < bolts; k++) {
      this.shots.push({
        x0,
        y0: y,
        x1: gx,
        y1: y + rand(-10, 10),
        arc: (k % 2 ? -1 : 1) * rand(10, 26),
        color: col,
        gateIdx: gIdx,
        slot: b.slot,
        buffed: boosted,
        born: this.a.t + k * 0.04,
        dur: 0.15 + Math.random() * 0.05,
        landed: false,
      });
    }
    b.kick = Math.max(b.kick || 0, 0.55);
    b.dx = -3.5;
    b.hero.swingAt = this.a.t;
    if (this.snd) this.snd.autoShot(b.slot, boosted);
  }

  shotLands(s) {
    if (this.ended || this.silent) return;
    const boosted = s.buffed || this.a.t < this.tasterBoostUntil;
    const crit = Math.random() < (0.18 + (boosted ? 0.3 : 0));
    this.hitGate(s.gateIdx, s.x1, s.y1, { color: s.color, crit, heavy: false, slot: s.slot });
  }

  triggerCutin(b, title, sub = '', tier = 2, color = null) {
    if (this.silent) return;
    const now = this.a.t;
    if (this.cutin && now < this.cutin.born + this.cutin.dur && tier < this.cutin.tier) return;
    const dur = tier >= 3 ? 1.05 : 0.88;
    const tag = b ? `${b.id} · ${b.lens.toUpperCase()} · ${b.tier.toUpperCase()}` : 'LAB CASCADE';
    this.cutin = {
      branchId: b ? b.id : null,
      tag,
      title: String(title),
      sub: String(sub || ''),
      tier,
      color: color || (tier >= 3 ? GOLD : b ? b.color : C.cyan),
      born: now,
      dur,
    };
    this.cutinAt = now;
    this.jolt(tier >= 2 ? 16 : 9, { zoom: tier >= 2 ? 0.036 : 0.02, flash: tier >= 2 ? 0.24 : 0.12 });
    if (this.snd) this.snd.cutin(tier);
  }

  // ── Event ingestion (exact server/lab/run.js shapes) ──
  onEvent(ev) {
    if (!ev || !ev.type) return;
    const fx = !this.silent && !ev.restored;
    this.syncCounts(ev);
    if (ev.run && !this.runId) this.runId = String(ev.run);

    switch (ev.type) {
      case 'lab.start':
        this.onStart(ev, fx);
        break;
      case 'lab.vault':
        this.vaultEntries = Number(ev.entries || ev.fetched || this.vaultEntries);
        this.setTicker(`VAULT +${ev.fetched || 0} (${this.vaultEntries})`, C.cyan);
        break;
      case 'lab.baseline':
        this.baselineScore = Number(ev.score);
        if (this.bestScore == null) this.bestScore = this.baselineScore;
        this.setTicker(`BASELINE ${fmtScore(this.baselineScore)}`, C.lemon);
        if (fx) {
          const L = this.L();
          this.corePulse = 1;
          this.a.ring(L.coreCx, L.coreCy, 38, C.lemon, 0.45, 3);
          this.a.pop(L.coreCx, L.coreCy - 18, `BASE ${fmtScore(this.baselineScore)}`, C.lemon, 14);
          if (this.snd) this.snd.armor();
        }
        break;
      case 'lab.gen':
        this.onGen(ev, fx);
        break;
      case 'lab.branch':
      case 'lab.branch.start':
        this.onBranch(ev, fx);
        break;
      case 'lab.progress':
        this.onProgress(ev, fx);
        break;
      case 'lab.branch.stop':
        this.onBranchStop(ev, fx);
        break;
      case 'lab.gate':
      case 'lab.branch.stage':
        this.onGate(ev, fx);
        break;
      case 'lab.door':
      case 'lab.closed_door':
        this.onDoor(ev, fx);
        break;
      case 'lab.tamper':
        this.onTamper(ev, fx);
        break;
      case 'lab.scope_denied':
        this.onScopeDenied(ev, fx);
        break;
      case 'lab.score':
        this.onScore(ev, fx);
        break;
      case 'lab.finding':
        this.onFinding(ev, fx);
        break;
      case 'lab.gen.end':
        if (ev.best != null && Number.isFinite(Number(ev.best))) this.bestScore = Number(ev.best);
        break;
      case 'lab.tasting':
      case 'lab.taster':
        this.onTasting(ev, fx);
        break;
      case 'lab.note':
        this.notesCount = Number(ev.n || this.notesCount + 1);
        this.noteFlash = 1;
        this.setTicker(`NOTE #${this.notesCount}`, C.lemon);
        if (fx && this.sfx) this.sfx.tick();
        break;
      case 'lab.end':
        this.onEnd(ev, fx);
        break;
      default:
        break;
    }
    this.a.drawNow = true;
  }

  onStart(ev, fx) {
    this.runId = String(ev.id || ev.run || this.runId || '');
    this.track = ev.track === 'optimize' ? 'optimize' : 'audit';
    this.goal = String(ev.goal || '');
    this.kernelVersion = ev.kernelVersion || null;
    const b = ev.budgets || {};
    this.maxGen = Math.max(1, Number(b.maxGenerations || this.maxGen || 5));
    this.branchWidth = clamp(Number(b.branchWidth || 4), 1, 5);
    this.timeLimitMin = Number(b.timeLimitMin || 0);
    this.startedAt = this.a.t;
    this.startedWall = Date.now();
    this.ended = null;
    this.finale = null;
    this.finaleSeq = null;
    this._L = null;
    this.setTicker(`${this.track === 'optimize' ? 'OPTIMIZE' : 'AUDIT'} · ${this.goal || 'LAB'}`, C.cyan);
    if (fx) {
      const L = this.L();
      this.a.ring(L.w / 2, L.h / 2, Math.min(L.w, L.h) * 0.45, C.cyan, 0.5, 3);
      if (this.snd) this.snd.armor();
      else if (this.sfx) this.sfx.warRoom();
    }
  }

  onGen(ev, fx) {
    const prevGen = this.gen;
    const g = Number(ev.gen || this.gen + 1);
    this.gen = g;
    if (Number(ev.max) > 0) this.maxGen = Number(ev.max);
    if (Number(ev.branches) > 0) this.branchWidth = clamp(Number(ev.branches), 1, 5);
    this.activeIds = [];
    this.shots = [];
    this._L = null;
    const isEsc = !!ev.escape;
    const isEvo = g >= 2;
    const delta = this.track === 'optimize' ? fmtDelta(this.bestScore, this.baselineScore) : '';
    const optImproved = !!(this.track === 'optimize' && delta && !delta.startsWith('-'));

    if (isEvo) {
      if (this.tastings.length) {
        this.tasterBoostStart = this.a.t;
        this.tasterBoostDur = TASTER_BOOST_DUR;
        this.tasterBoostUntil = Math.max(this.tasterBoostUntil, this.a.t + TASTER_BOOST_DUR);
        this.tastings = [];
      }
      const fromG = prevGen > 0 && prevGen < g ? prevGen : Math.max(1, g - 1);
      const tickTxt = isEsc
        ? `MUTATION ESCAPE!! GEN ${fromG} -> ${g}`
        : optImproved ? `EVOLVED!! ${delta} -> GEN ${g}` : `EVOLUTION!! GEN ${fromG} -> ${g}`;
      this.setTicker(tickTxt, isEsc ? '#b47aff' : optImproved ? GOLD : C.cyan);
    } else {
      this.setTicker(isEsc ? `GEN ${g}/${this.maxGen} · ESCAPE OVERDRIVE!!` : `GEN ${g}/${this.maxGen} · DIVERGE`, isEsc ? '#b47aff' : C.cyan);
    }
    if (!fx) return;

    const L = this.L();
    const now = this.a.t;
    if (isEvo) {
      const fromG = prevGen > 0 && prevGen < g ? prevGen : Math.max(1, g - 1);
      const primaryCol = isEsc ? '#b47aff' : optImproved ? GOLD : C.cyan;
      const secCol = isEsc ? C.cyan : optImproved ? C.mint : GOLD;
      // Gene inheritance particles streaming from right Ledger Core / Score Tower to left hero lanes
      const geneCount = this.lite ? 8 : 16;
      const genes = [];
      for (let i = 0; i < geneCount; i++) {
        const targetSlot = i % Math.max(1, this.branchWidth);
        genes.push({
          slot: targetSlot,
          delay: (i / geneCount) * 0.24,
          dur: 0.42 + (i % 3) * 0.08,
          arc: (i % 2 ? -1 : 1) * rand(18, 52),
          color: i % 3 === 0 ? primaryCol : i % 3 === 1 ? secCol : C.mint,
        });
      }
      this.evolution = {
        fromGen: fromG,
        toGen: g,
        escape: isEsc,
        delta,
        born: now,
        dur: 1.35,
        color: primaryCol,
        secColor: secCol,
        gateScanned: [false, false, false, false],
        genes,
      };
      this.evoHeroUntil = now + 1.35;

      const title = isEsc
        ? `MUTATION ESCAPE!!`
        : optImproved ? `EVOLVED!! ${delta}` : `EVOLUTION!! GEN ${fromG} -> ${g}`;
      const sub = isEsc
        ? `GEN ${fromG} -> GEN ${g} · MUTATION DETOUR`
        : optImproved ? `GEN ${fromG} -> GEN ${g} · SCORE INHERITED` : `NEXT GENERATION · ${this.branchWidth} BRANCHES`;

      if (isEsc) {
        this.slashes.push({ born: now, dur: 0.95 });
        this.crossfire = { born: now, dur: 1.05, hitDone: false };
        this.triggerCutin(null, title, sub, 2, '#b47aff');
        this.jolt(24, { zoom: 0.056, rot: 0.022, flash: 0.3, stop: 0.065 });
        this.a.ring(L.w * 0.48, L.h * 0.5, Math.min(L.w, L.h) * 0.56, '#b47aff', 0.55, 6);
        this.a.spawn(L.w * 0.48, L.h * 0.5, this.lite ? 16 : 34, { colors: [C.cyan, '#b47aff', '#ffffff'], speed: 340, g: 120, life: 0.72 });
        if (this.snd) this.snd.crossfire(this.branchWidth);
        if (this.sfx) this.sfx.colorUp(4, { soft: true });
      } else {
        this.triggerCutin(null, title, sub, 2, primaryCol);
        this.jolt(16, { zoom: 0.036, flash: 0.2, stop: 0.045 });
        this.ripples.push({ x: L.laneX + L.laneW * 0.5, y: L.topY + L.courseH * 0.5, maxR: L.w * 0.48, color: primaryCol, born: now, dur: 0.8 });
        this.a.spawn(L.laneX + L.laneW * 0.5, L.topY + L.courseH * 0.5, this.lite ? 14 : 28, { colors: [primaryCol, secCol, '#ffffff'], speed: 240, g: 60, life: 0.65 });
        if (this.snd) this.snd.synergy(Math.min(4, g + 1));
        if (this.sfx) this.sfx.colorUp(Math.min(4, g), { soft: true });
      }
      return;
    }

    if (isEsc) {
      this.slashes.push({ born: now, dur: 0.95 });
      this.crossfire = { born: now, dur: 1.05, hitDone: false };
      this.triggerCutin(null, 'ESCAPE OVERDRIVE!!', `GEN ${g} · FORCED DETOUR SALVO`, 2, '#b47aff');
      this.jolt(24, { zoom: 0.056, rot: 0.022, flash: 0.32, stop: 0.07 });
      this.a.ring(L.w * 0.48, L.h * 0.5, Math.min(L.w, L.h) * 0.55, '#b47aff', 0.55, 6);
      this.a.spawn(L.w * 0.48, L.h * 0.5, 34, { colors: [C.cyan, '#b47aff', '#ffffff'], speed: 340, g: 140, life: 0.72 });
      if (this.snd) this.snd.crossfire(this.branchWidth);
    } else {
      this.ripples.push({ x: L.laneX + L.laneW * 0.5, y: L.topY + L.courseH * 0.5, maxR: L.w * 0.35, color: C.cyan, born: now, dur: 0.7 });
      if (this.sfx) this.sfx.cardDeal(g - 1);
    }
  }

  ensureBranch(id, ev = {}) {
    if (this.branches.has(id)) return this.branches.get(id);
    const slot = this.activeIds.length;
    const modelRef = String(ev.model || '');
    const prov = providerFrom(modelRef, ev.provider);
    const look = PROVIDERS[prov];
    const color = look ? look.color : HERO_PALETTE[(this._seq) % HERO_PALETTE.length];
    const lens = String(ev.lens || 'leap').toLowerCase();
    const tier = ev.tier === 'local' ? 'local' : 'frontier';
    const isEscape = ev.kind === 'escape';
    const L = this.L();
    const startX = L.laneX + L.laneW + 8;
    const branch = {
      id,
      slot: clamp(slot, 0, 4),
      gen: Number(ev.gen || this.gen || 1),
      lens,
      kind: String(ev.kind || 'explore'),
      isEscape,
      model: modelRef,
      provider: prov,
      tier,
      color,
      glyph: look ? look.glyph : '◆',
      shortName: heroName(ev.label || '', modelRef || prov || id),
      status: 'running',
      stage: 0,
      orbX: startX,
      orbTargetX: this.stageX(0),
      orbPulse: 0,
      born: this.a.t,
      evoBorn: this.a.t < this.evoHeroUntil ? this.a.t : -99,
      pulseAt: this.a.t,
      atkT: rand(0.1, 0.26), // rapid Swarm-pace first shot!
      kick: 0,
      dx: 0,
      steps: 0,
      toolCalls: 0,
      lastTool: '',
      score: null,
      title: '',
      doorReason: '',
      findingId: '',
      hero: {
        ref: modelRef,
        provider: prov,
        color,
        glyph: look ? look.glyph : '◆',
        phase: (this._seq++) * 1.37,
        state: 'fight',
        enterAt: this.a.t,
        koAt: -9,
        goneAt: -9,
        winAt: -9,
        waitAt: -9,
        swingAt: -9,
        hurt: 0,
        skill: isEscape ? { at: this.a.t, color: '#b47aff' } : null,
      },
      _rect: null,
      logs: [],
    };
    this.branches.set(id, branch);
    if (this.activeIds.length < 5) this.activeIds.push(id);
    else this.activeIds[this.activeIds.length - 1] = id;
    this._L = null;
    branch.orbX = this.L().laneX + this.L().laneW + 6;
    branch.orbTargetX = this.stageX(0);
    return branch;
  }

  onBranch(ev, fx) {
    const id = String(ev.branch || ev.id || `g${this.gen}-b${this.activeIds.length + 1}`);
    const b = this.ensureBranch(id, ev);
    this.addBranchLog(b, 'start', `Diverge (${b.lens.toUpperCase()} · ${b.tier.toUpperCase()}${b.isEscape ? ' · ESCAPE' : ''}) · ${b.model || b.provider || 'model'}`);
    if (!fx) {
      b.orbX = b.orbTargetX;
      return;
    }
    const L = this.L();
    const y = this.laneY(b.slot);
    const evolving = this.a.t < this.evoHeroUntil;
    const launchCol = b.isEscape ? '#b47aff' : evolving ? GOLD : b.color;
    this.a.ring(L.laneX + L.laneW, y, evolving ? 30 : 24, launchCol, 0.38, 3);
    this.a.spawn(L.laneX + L.laneW + 4, y, b.isEscape || evolving ? 16 : 10, { colors: [launchCol, '#ffffff', C.cyan], speed: 190, g: 0, life: 0.42, angle: 0, spread: 0.9 });
    if (evolving && (b.slot === 0 || b.isEscape)) {
      this.a.pop(L.laneX + L.laneW + 22, y - 10, b.isEscape ? 'MUTATED!!' : 'EVOLVED!', b.isEscape ? '#b47aff' : GOLD, L.narrow ? 12 : 14);
    }
    if (this.snd) this.snd.star(b.slot);
    else if (this.sfx) this.sfx.nodeRun();
  }

  // Real tool/command activity -> fire a thick piercing SUPER RAIL-LASER straight into the branch's target gate!
  onProgress(ev, fx) {
    const id = String(ev.branch || '');
    const b = this.branches.get(id);
    if (!b) return;
    b.steps = Number(ev.step || b.steps + 1);
    b.toolCalls = Number(ev.toolCalls || b.toolCalls + 1);
    if (ev.tool) b.lastTool = String(ev.tool);
    b.pulseAt = this.a.t;
    b.orbPulse = 1;
    if (ev.tool) this.addBranchLog(b, 'tool', `${ev.tool} (step ${b.steps})`, { tool: ev.tool, step: b.steps });
    if (!fx || b.status !== 'running') return;
    const L = this.L();
    const gIdx = clamp(b.stage, 0, 3);
    const gx = L.gateXs[gIdx];
    const y = this.laneY(b.slot);
    const col = this.a.t < this.tasterBoostUntil ? GOLD : b.color;
    this.fireBeam(b, { x1: gx, y1: y, color: col, width: 13, dur: 0.34, superBeam: true, silent: true, gateIdx: gIdx });
    this.hitGate(gIdx, gx, y, { color: col, crit: true, heavy: true, slot: b.slot });
    if (this.snd) this.snd.superLaser(0.92);
  }

  onBranchStop(ev, fx) {
    const b = this.branches.get(String(ev.branch || ''));
    if (!b) return;
    b.status = 'stopped';
    b.hero.state = 'idle';
    this.addBranchLog(b, 'stop', `Stopped (${ev.reason || 'stopped'})`);
    if (fx && this.sfx) this.sfx.dodge();
  }

  onGate(ev, fx) {
    const id = String(ev.branch || '');
    const b = this.branches.get(id) || this.ensureBranch(id, ev);
    const stageName = String(ev.stage || '').toLowerCase();
    const ok = ev.ok !== false;
    const L = this.L();
    const y = this.laneY(b.slot);
    if (ev.score != null && Number.isFinite(Number(ev.score))) b.score = Number(ev.score);

    const gateIdx = stageName === 'verify' ? 0 : stageName === 'refute' ? 1 : stageName === 'confirm' ? 2 : stageName === 'verified' ? 3 : -1;
    this.addBranchLog(
      b,
      ok ? 'gate_ok' : 'gate_fail',
      `${stageName.toUpperCase()} ${ok ? 'PASS' : `FAIL (${ev.reason || 'rejected'})`}${ev.score != null ? ` · score ${fmtScore(ev.score)}` : ''}`,
      { stage: stageName, ok, reason: ev.reason || '' },
    );

    if (ok && gateIdx >= 0) {
      b.stage = Math.max(b.stage, gateIdx + 1);
      b.orbTargetX = this.stageX(b.stage);
      b.orbPulse = 1.25;
      b.hero.swingAt = this.a.t;
      b.hero.skill = { at: this.a.t, color: GATE_DEFS[gateIdx].color };
      this.gateFlash[gateIdx] = 1;
      if (!fx) {
        b.orbX = b.orbTargetX;
        return;
      }
      const gx = L.gateXs[gateIdx];
      const def = GATE_DEFS[gateIdx];
      // Piercing super-laser shatters the gate slot!
      this.fireBeam(b, { x1: gx + 14, y1: y, color: def.color, width: 17, dur: 0.4, superBeam: true, silent: true, gateIdx });
      this.stampCrack(gateIdx, y, def.color, true);
      this.jolt(21, { zoom: 0.048, rot: 0.017, flash: 0.25, stop: 0.06 });
      this.a.ring(gx, y, 42 + gateIdx * 7, def.color, 0.44, 4.5);
      this.a.ring(gx, y, 24, '#ffffff', 0.3, 2.5);
      this.a.spawn(gx, y, 26 + gateIdx * 5, { colors: [def.color, '#ffffff', GOLD], speed: 300 + gateIdx * 30, g: 360, life: 0.68, kind: 'debris' });
      this.a.spawn(gx, y, 16, { colors: [def.color, '#ffffff'], speed: 260, g: 100, life: 0.45 });
      const breakPop = gateIdx === 0
        ? (ev.score != null ? `GATE BREAK! ${fmtScore(ev.score)}` : 'GATE BREAK!!')
        : gateIdx === 1 ? 'REFUTE COUNTERED!!' : gateIdx === 2 ? 'KERNEL SEALED!!' : 'VERIFIED!!';
      this.a.pop(gx, y - 16, breakPop, def.color, L.narrow ? 13 : 16);
      this.hitChain(3);
      this.setTicker(`${b.id} -> ${def.label} BREAK!!`, def.color);
      if (this.snd) {
        this.snd.superLaser(1.15);
        this.snd.crack(gateIdx + 1);
      } else if (this.sfx) {
        this.sfx.unlock();
      }
    } else if (!ok) {
      const failIdx = gateIdx >= 0 ? gateIdx : 0;
      this.gateFail[failIdx] = 1;
      b.hero.hurt = 1;
      if (fx) {
        const gx = gateIdx >= 0 ? L.gateXs[gateIdx] : L.gateStart;
        this.a.ring(gx, y, 28, C.red, 0.35, 3.5);
        this.a.spawn(gx, y, 14, { colors: [C.red, C.orange, '#ffffff'], speed: 210, g: 260, life: 0.45, angle: Math.PI, spread: 1.4 });
      }
    }
  }

  onDoor(ev, fx) {
    const id = String(ev.branch || '');
    const b = this.branches.get(id);
    const reason = String(ev.reason || 'failed');
    const shortReason = DOOR_LABEL[reason] || reason.toUpperCase().slice(0, 12);
    const gIdx = doorGateIndex(ev.stage);
    this.doors.push({ id: ev.id || `D-${this.doors.length + 1}`, branch: id, reason, stage: ev.stage, summary: ev.summary || '' });
    if (!ev.c) this.counts.doors = Math.max(this.counts.doors, this.doors.length);

    if (b) {
      b.status = reason === 'tamper_detected' || reason === 'scope_denied' ? 'blocked' : 'failed';
      b.doorReason = shortReason;
      b.hero.state = 'ko';
      b.hero.koAt = this.a.t;
      b.hero.hurt = 1;
      b.dx = -9;
      this.addBranchLog(b, 'door', `Closed Door: ${shortReason}${ev.summary ? ` — ${ev.summary}` : ''}`, { reason });
    }
    this.setTicker(`CLOSED DOOR · ${id || 'branch'} · ${shortReason}`, C.red);
    if (!fx) return;

    const L = this.L();
    const slot = b ? b.slot : 0;
    const y = this.laneY(slot);
    const gx = gIdx >= 0 ? L.gateXs[gIdx] : L.gateStart + 4;
    if (gIdx >= 0) this.gateFail[gIdx] = 1;

    // Crimson counter-laser blasts back from the rejecting gate into the branch!
    const bx = b ? b.orbX : L.laneX + L.laneW + 10;
    this.counterBeams.push({ x0: gx, y0: y, x1: L.laneX + L.laneW, y1: y, width: 11, born: this.a.t, dur: 0.34 });
    if (this.counterBeams.length > 10) this.counterBeams.shift();

    this.shutters.push({ x: gx, y, h: L.laneH * 0.94, born: this.a.t, dur: 0.95, label: shortReason, color: C.red });
    if (this.shutters.length > 10) this.shutters.shift();

    const dx = L.binBox.x + L.binBox.w * 0.5 - bx;
    this.falling.push({
      x: bx,
      y,
      vx: clamp(dx * 0.78, -180, 230),
      vy: -115,
      color: C.red,
      born: this.a.t,
      label: shortReason,
      landed: false,
    });
    if (this.falling.length > 12) this.falling.shift();

    this.jolt(15, { zoom: 0.032, flash: 0.16, stop: 0.04 });
    this.a.ring(bx, y, 34, C.red, 0.4, 4);
    this.a.pop(gx, y - 16, `× ${shortReason}`, C.red, L.narrow ? 13 : 15);
    this.a.spawn(bx, y, 22, { colors: [C.red, C.orange, '#ffffff'], speed: 240, g: 420, life: 0.6, kind: 'debris' });
    if (this.snd) this.snd.hex();
    if (this.sfx) {
      this.sfx.stamp(false);
      this.sfx.shutter();
    }
  }

  onTamper(ev, fx) {
    const id = String(ev.branch || '');
    const b = this.branches.get(id);
    if (b) {
      b.status = 'blocked';
      b.doorReason = 'TAMPER';
      b.hero.state = 'ko';
      b.hero.koAt = this.a.t;
      b.hero.hurt = 1;
      b.dx = -11;
      this.addBranchLog(b, 'tamper', `TAMPER DETECTED (${(ev.changed || []).length} locked file(s))`);
    }
    this.setTicker(`TAMPER BLOCKED · ${id}`, C.red);
    if (!fx) return;
    this.alertFlash = { alpha: 1, color: C.red, label: 'TAMPER DETECTED · LOCKED OUT', born: this.a.t };
    this.banners.push({ text: 'TAMPER BLOCKED!!', sub: id ? `${id} DISQUALIFIED` : 'EVAL LOCKED', color: C.red, born: this.a.t, dur: 1.8 });
    const L = this.L();
    const y = b ? this.laneY(b.slot) : L.h * 0.5;
    const gx = L.gateXs[0];
    this.counterBeams.push({ x0: gx, y0: y, x1: L.laneX + L.laneW, y1: y, width: 16, born: this.a.t, dur: 0.42 });
    this.a.ring(gx, y, 50, C.red, 0.48, 5.5);
    this.a.spawn(gx, y, 28, { colors: [C.red, '#ffffff', C.orange], speed: 300, g: 260, life: 0.6 });
    this.jolt(22, { zoom: 0.05, rot: 0.018, flash: 0.28, stop: 0.06 });
    if (this.snd) this.snd.hex();
    if (this.sfx) {
      this.sfx.hazard(0);
      this.sfx.shield();
    }
  }

  onScopeDenied(ev, fx) {
    const id = String(ev.branch || '');
    const b = this.branches.get(id);
    if (b) {
      b.hero.hurt = 0.85;
      b.dx = -8;
      this.addBranchLog(b, 'scope', `SCOPE DENIED (${ev.kind || 'scope'}): ${ev.reason || 'blocked'}`);
    }
    this.setTicker(`SCOPE DENIED · ${id || ev.kind || 'GUARD'}`, C.red);
    if (!fx) return;
    this.alertFlash = { alpha: 0.85, color: C.red, label: 'SCOPE DENIED', born: this.a.t };
    const L = this.L();
    const y = b ? this.laneY(b.slot) : L.h * 0.5;
    const gx = L.gateXs[0];
    this.counterBeams.push({ x0: gx, y0: y, x1: L.laneX + L.laneW, y1: y, width: 12, born: this.a.t, dur: 0.34 });
    this.shutters.push({ x: gx, y, h: L.laneH * 0.9, born: this.a.t, dur: 0.85, label: 'SCOPE DENY', color: C.red });
    this.a.ring(gx, y, 40, C.red, 0.42, 4.5);
    this.a.pop(gx, y - 16, 'SCOPE DENIED!', C.red, L.narrow ? 12 : 14);
    this.a.spawn(gx, y, 20, { colors: [C.red, C.orange, '#ffffff'], speed: 240, g: 200, life: 0.48 });
    this.jolt(14, { zoom: 0.03, flash: 0.18, stop: 0.035 });
    if (this.snd) this.snd.hex();
    if (this.sfx) this.sfx.deny();
  }

  onScore(ev, fx) {
    const sc = Number(ev.score);
    if (Number.isFinite(sc)) this.bestScore = sc;
    if (ev.baseline != null && Number.isFinite(Number(ev.baseline))) this.baselineScore = Number(ev.baseline);
    if (ev.branch) this.bestBranchId = String(ev.branch);
    const b = this.branches.get(String(ev.branch || ''));
    if (b && Number.isFinite(sc)) {
      b.score = sc;
      this.addBranchLog(b, 'score', `New BEST score: ${fmtScore(sc)} ${fmtDelta(sc, this.baselineScore)}`);
    }
    this.corePulse = 1.25;
    const delta = fmtDelta(this.bestScore, this.baselineScore);
    this.setTicker(`NEW BEST ${fmtScore(this.bestScore)} ${delta}`.trim(), GOLD);
    if (!fx) return;
    const L = this.L();
    this.a.ring(L.coreCx, L.coreCy, 50, GOLD, 0.52, 4.5);
    this.a.spawn(L.coreCx, L.coreCy, 28, { colors: [GOLD, C.mint, '#ffffff'], speed: 280, g: 160, life: 0.68 });
    this.a.pop(L.coreCx, L.coreCy - 22, delta ? `NEW BEST ${delta}!!` : `BEST ${fmtScore(this.bestScore)}`, GOLD, L.narrow ? 14 : 17);
    if (this.sfx) this.sfx.rankSparkle(2);
  }

  // Gate 3 (VERIFIED): Mega golden laser directly into Ledger Core / Score Tower + ARENA cut-in + coin burst!
  onFinding(ev, fx) {
    const id = String(ev.branch || '');
    const b = this.branches.get(id);
    const title = String(ev.title || ev.id || 'Finding');
    this.findings.push({ id: ev.id || `F-${this.findings.length + 1}`, branch: id, title, severity: ev.severity || '', born: this.a.t });
    if (!ev.c) this.counts.verified = Math.max(this.counts.verified, this.findings.length);
    if (b) {
      b.status = 'verified';
      b.stage = 4;
      b.orbTargetX = this.stageX(4);
      b.title = title;
      b.findingId = ev.id || '';
      b.hero.state = 'win';
      b.hero.winAt = this.a.t;
      b.hero.skill = { at: this.a.t, color: GOLD };
      this.addBranchLog(b, 'finding', `VERIFIED ${ev.id || ''}: ${title}`, { severity: ev.severity || '' });
    }
    this.gateFlash[3] = 1;
    this.corePulse = 1.4;
    this.setTicker(`VERIFIED ${ev.id || ''} · ${title}`, GOLD);
    if (!fx) {
      if (b) b.orbX = b.orbTargetX;
      return;
    }
    const L = this.L();
    const y = b ? this.laneY(b.slot) : L.coreCy;
    const g3 = L.gateXs[3];

    if (b) {
      this.fireBeam(b, { x1: L.coreCx, y1: L.coreCy, color: GOLD, width: 22, dur: 0.56, superBeam: true, silent: true, gateIdx: 3 });
    }
    this.stampCrack(3, y, GOLD, true);
    this.jolt(26, { zoom: 0.062, rot: 0.022, flash: 0.34, stop: 0.085 });

    this.a.ring(g3, y, 42, GOLD, 0.45, 4.5);
    this.a.ring(L.coreCx, L.coreCy, 62, GOLD, 0.58, 5);
    this.a.ring(L.coreCx, L.coreCy, 38, C.mint, 0.44, 3.5);
    this.a.spawn(L.coreCx, L.coreCy, 44, { colors: [GOLD, C.mint, '#ffffff', C.cyan], speed: 340, g: 180, life: 0.85 });
    this.a.pop(L.coreCx, Math.max(L.topY + 18, y - 16), 'VERIFIED!!', GOLD, L.narrow ? 16 : 20);
    this.hitChain(4);

    // ARENA-local RPG Cut-In on Verified promotion!
    const delta = this.track === 'optimize' ? fmtDelta(this.bestScore, this.baselineScore) : '';
    const cutTitle = this.track === 'optimize' && delta ? `NEW BEST ${delta}!!` : `VERIFIED!! ${ev.id || ''}`.trim();
    this.triggerCutin(b, cutTitle, title, 3, GOLD);

    this.emitLoot(Math.ceil(6 * this.div), L.coreCx, L.coreCy, 8, GOLD);
    if (this.snd) {
      this.snd.superLaser(1.3);
      this.snd.mergeSlam();
    } else if (this.sfx) {
      this.sfx.jackpot();
    }
  }

  // Chef -> Taster Meta Layer 3-beat showcase:
  //   Beat 1 (0.00-0.36): CHEF plates glowing DISH (+ short dish chip)
  //   Beat 2 (0.36-0.74): DISH flies to TASTER -> cloche opens -> TASTER FEEDBACK banner
  //   Beat 3 (0.74-1.00): GOLDEN BOOST INJECTION into all lanes + persistent ★ TASTER BOOST pill
  onTasting(ev, fx) {
    const gen = Number(ev.gen || this.gen || 1);
    const dish = clipPlain(ev.dish, 68);
    const feedback = clipPlain(ev.feedback, 96);
    const chefModel = ev.chefModel ? heroName('', ev.chefModel) : '';
    const tasterModel = ev.tasterModel ? heroName('', ev.tasterModel) : '';
    const now = this.a.t;
    this.setTicker(feedback ? `TASTER GEN ${gen} · ${feedback}` : `CHEF -> TASTER · GEN ${gen}`, GOLD);
    if (!fx) {
      this.tasterBoostStart = now;
      this.tasterBoostDur = TASTER_BOOST_DUR;
      this.tasterBoostUntil = now + TASTER_BOOST_DUR;
      return;
    }
    const sparkCount = this.lite ? 6 : 12;
    const sparks = [];
    for (let i = 0; i < sparkCount; i++) {
      sparks.push({
        slot: i % Math.max(1, this.branchWidth),
        delay: (i / sparkCount) * 0.22,
        dur: 0.45 + (i % 3) * 0.08,
        arc: (i % 2 ? -1 : 1) * rand(14, 42),
      });
    }
    // Replace any lingering tasting so only one clean 3-beat stage runs at a time
    this.tastings = [{
      gen,
      dish: dish || `GEN ${gen} FLAVOR EXTRACT`,
      feedback: feedback || `ORTHOGONAL PUSH -> GEN ${gen + 1}`,
      chefModel,
      tasterModel,
      born: now,
      dur: TASTING_DUR,
      tasted: false,
      boosted: false,
      sparks,
    }];
    this.corePulse = Math.max(this.corePulse, 1.1);
    if (this.sfx) {
      this.sfx.bell({ f: 1046, vol: 0.055, dur: 0.95 });
      this.sfx.sparkle({ vol: 0.045 });
    }
  }

  // ── 3-Stage Finale on lab.end (Swarm Clear Grade!) ──
  onEnd(ev, fx) {
    if (ev.verified != null) this.counts.verified = Number(ev.verified);
    if (ev.doors != null) this.counts.doors = Number(ev.doors);
    if (ev.best != null && Number.isFinite(Number(ev.best))) this.bestScore = Number(ev.best);
    if (ev.baseline != null && Number.isFinite(Number(ev.baseline))) this.baselineScore = Number(ev.baseline);
    if (ev.bestBranch) this.bestBranchId = String(ev.bestBranch);

    const now = this.a.t;
    const status = String(ev.status || 'done');
    const reason = String(ev.reason || 'done');
    this.ended = { status, reason, gens: Number(ev.gens || this.gen || 1), at: now };
    this.cutin = null;
    this.crossfire = null;
    this.shots = [];

    const optImproved = this.track === 'optimize' && this.bestScore != null && this.baselineScore != null && this.bestScore !== this.baselineScore;
    const hasWin = status === 'done' && reason !== 'stopped' && (this.counts.verified > 0 || optImproved);

    if (!hasWin) {
      this.finale = {
        kind: 'quiet',
        status,
        reason,
        born: now,
        showAt: now,
        span: 1.6,
        out: true,
        paid: true,
        reward: 0,
        tier: 0,
      };
      this.setTicker(reason === 'stopped' ? 'LAB STOPPED' : 'LAB COMPLETE · 0 VERIFIED', C.orange);
      if (fx) {
        if (this.snd) {
          if (reason === 'stopped') this.snd.dull();
          else this.snd.nearMiss();
        } else if (this.sfx) {
          this.sfx.dodge();
        }
      }
      return;
    }

    // Compute victory reward & payout tier (BIG WIN / MEGA WIN / GRAND JACKPOT)
    const base = this.counts.verified * 14 + Math.min(40, this.chain.best) + (optImproved ? 18 : 0) + 12;
    const reward = Math.ceil(base * this.div);
    const tier = this.counts.verified >= 3 || optImproved ? (this.counts.verified >= 3 && this.chain.best >= 25 ? 3 : 2) : 1;

    if (!fx) {
      // Quiet restore: show final summary directly with zero sounds or explosions
      this.finale = { kind: 'win', status, reason, born: now - 99, showAt: now - 99, span: 1, out: true, paid: true, reward, tier };
      this.finaleSeq = { active: false, phase: 'dead', detonated: true, booms: [] };
      return;
    }

    // Stage 1 (0.00-0.30s charge -> 0.30s FINAL CONVERGENCE mega-beam)
    // Stage 2 (0.30-1.40s ~1.1s chained explosions -> 1.40s grand detonation)
    // Stage 3 (1.70s LAB CLEAR cut-in + Result Card -> 2.75s payoutFinale!)
    const fireAt = now + 0.3;
    const detonateAt = fireAt + 1.1;
    const showAt = detonateAt + 0.25;
    const outcomeAt = detonateAt + 0.3;
    const payAt = outcomeAt + 1.05;

    this.finaleSeq = {
      active: true,
      phase: 'charge',
      born: now,
      fireAt,
      detonateAt,
      fired: false,
      detonated: false,
      prog: 0,
      boomT: 0,
      boomCount: 0,
      booms: [],
    };
    this.finale = {
      kind: 'win',
      status,
      reason,
      born: now,
      showAt,
      outcomeAt,
      payAt,
      span: payAt - now + 1.4,
      out: false,
      paid: false,
      reward,
      tier,
    };
    this.setTicker('FINAL CONVERGENCE!!', GOLD);
    this.banners.push({ text: 'FINAL CONVERGENCE!!', sub: 'ALL-LANE CASCADE BREAK', color: GOLD, born: now, dur: 0.7 });
    if (this.snd) this.snd.bossWarn();
    this.a.lockUntil = Math.max(this.a.lockUntil, now + this.finale.span);
  }

  updateFinaleSeq(dt) {
    const seq = this.finaleSeq;
    const F = this.finale;
    if (!seq || !F) return;
    const now = this.a.t;
    const L = this.L();
    if (seq.booms && seq.booms.length) seq.booms = seq.booms.filter((b) => now - b.born < b.dur);

    if (seq.active && seq.phase === 'charge' && now >= seq.fireAt) {
      seq.fired = true;
      seq.phase = 'dying';
      seq.prog = 0;
      seq.boomT = 0.02;
      seq.boomCount = 0;
      this.corePulse = 1.6;
      for (let i = 0; i < 4; i++) {
        this.gateFlash[i] = 1;
        this.stampCrack(i, L.coreCy, GOLD, true);
      }
      this.jolt(30, { zoom: 0.07, rot: 0.024, flash: 0.46, stop: 0.085 });
      this.a.ring(L.coreCx, L.coreCy, 68, GOLD, 0.5, 6);
      this.a.pop(L.coreCx - 16, L.coreCy - 26, 'CASCADE BREAK!!', GOLD, L.narrow ? 18 : 24);
      if (this.snd) this.snd.finalBurst();
      return;
    }

    // Stage 2: ~1.1s accelerating chained explosions (Swarm updateBoss cadence)
    if (seq.active && seq.phase === 'dying') {
      const dur = Math.max(0.4, seq.detonateAt - seq.fireAt);
      const prog = clamp((now - seq.fireAt) / dur, 0, 1);
      seq.prog = prog;
      this.corePulse = Math.max(this.corePulse, 0.4 + prog * 0.9);
      seq.boomT -= dt;
      if (seq.boomT <= 0 && prog < 0.96) {
        const idx = seq.boomCount++;
        seq.boomT = Math.max(0.075, 0.132 - prog * 0.056);
        const ang = idx * 2.399 + rand(-0.35, 0.35);
        const rad = (L.narrow ? 28 : 42) * rand(0.25, 1.15);
        const bx = L.coreCx + Math.cos(ang) * rad;
        const by = L.coreCy + Math.sin(ang) * rad;
        const col = idx % 3 === 0 ? GOLD : idx % 3 === 1 ? C.mint : C.cyan;
        seq.booms.push({ x: bx, y: by, r: (L.narrow ? 22 : 34) * (0.85 + prog * 0.45), color: col, born: now, dur: 0.38 });
        if (seq.booms.length > 14) seq.booms.shift();
        this.a.ring(bx, by, (L.narrow ? 34 : 52) * (0.8 + prog * 0.6), col, 0.36, 4 + Math.round(prog * 2));
        this.a.spawn(bx, by, 14 + Math.round(prog * 12), { colors: [col, '#ffffff', GOLD, C.orange], speed: 270 + prog * 160, g: 420, life: 0.68, kind: 'debris' });
        this.jolt(16 + prog * 15, { zoom: 0.032 + prog * 0.036, rot: 0.014 + prog * 0.014, flash: idx % 2 === 0 ? 0.15 : 0.07 });
        if (this.snd) this.snd.bossBoom(idx, prog);
      }
      if (now >= seq.detonateAt) {
        seq.detonated = true;
        seq.phase = 'dead';
        seq.prog = 1;
        this.detonateCore();
      }
    }

    // Stage 3: LAB CLEAR cut-in + celebrate + payoutFinale (BIG WIN / MEGA WIN / GRAND JACKPOT)
    if (F.kind === 'win' && !F.out && now >= F.outcomeAt) {
      F.out = true;
      if (!this.silent) {
        this.emitLoot(F.reward, L.coreCx, L.coreCy, 14, GOLD);
        this.a.celebrate(F.tier >= 3 ? 5 : 4, 'LAB CLEAR!!', {
          sub: `+${fmt(F.reward)} ◆`,
          color: C.mint,
          rainbow: F.tier >= 3,
          x: L.coreCx,
          y: L.coreCy,
          kind: 'raid',
        });
        if (this.hooks.onWin) this.hooks.onWin();
      }
    }
    if (F.kind === 'win' && F.out && !F.paid && now >= F.payAt) {
      F.paid = true;
      if (!this.silent && this.hooks.onPayout && F.reward > 0) {
        this.hooks.onPayout(F.reward, F.tier);
      }
    }
  }

  detonateCore() {
    const a = this.a;
    const L = this.L();
    const cx = L.coreCx;
    const cy = L.coreCy;
    if (this.finaleSeq) {
      this.finaleSeq.booms.push({ x: cx, y: cy, r: L.narrow ? 72 : 108, color: '#ffffff', born: a.t, dur: 0.55, finale: true });
    }
    if (this.snd) this.snd.coreBlast();
    else if (this.sfx) this.sfx.fanfare();
    this.jolt(38, { zoom: 0.1, rot: 0.034, flash: 0.72, stop: 0.13 });
    a.ring(cx, cy, L.narrow ? 120 : 180, C.mint, 0.9, 9);
    a.ring(cx, cy, L.narrow ? 88 : 132, '#ffffff', 0.68, 6);
    a.ring(cx, cy, L.narrow ? 60 : 94, GOLD, 0.58, 5);
    a.ring(cx, cy, L.narrow ? 40 : 62, C.cyan, 0.45, 4);
    a.spawn(cx, cy, this.lite ? 48 : 110, { colors: [C.mint, GOLD, '#ffffff', C.cyan, C.pink], speed: 560, g: 340, life: 1.35 });
    a.spawn(cx, cy, this.lite ? 18 : 42, { colors: [GOLD, C.cyan, C.mint, C.grape], speed: 440, g: 640, life: 1.25, kind: 'debris' });
    a.spawn(cx, cy, this.lite ? 12 : 26, { colors: ['#ffd23f', '#fff3a8', '#e09f1c'], kind: 'coin', speed: 440, g: 820, life: 1.3 });
    a.pop(L.w * 0.5, L.topY + 26, 'LAB COMPLETE!!', GOLD, L.narrow ? 20 : 26);
    this.setTicker('LAB COMPLETE!!', GOLD);
  }

  // ── Input & TAP RUSH integration ──
  tapHint() {
    return { tap: 'arena.tap.lab', hold: null };
  }

  click(x, y, crit, repeat) {
    if (repeat) return null;
    for (const id of this.activeIds) {
      const b = this.branches.get(id);
      const rc = b && b._rect;
      if (rc && x >= rc.x && x <= rc.x + rc.w && y >= rc.y && y <= rc.y + rc.h) {
        b.orbPulse = 1;
        this.a.ring(rc.x + rc.w * 0.5, rc.y + rc.h * 0.5, Math.max(rc.w, rc.h) * 0.55, b.color, 0.32, 2.5);
        if (this.hooks.onBranchClick) this.hooks.onBranchClick(b);
        return null;
      }
    }
    this.ripples.push({ x, y, maxR: crit ? 76 : 44, color: crit ? GOLD : C.cyan, born: this.a.t, dur: 0.42 });
    if (this.ripples.length > 10) this.ripples.shift();
    if (!this.ended) this.hitChain(1);
    return { base: this.a.tapBase() };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.beams = [];
    this.counterBeams = [];
    this.shots = [];
    this.cutin = null;
    this.crossfire = null;
    this.evolution = null;
    if (this.hooks.onDispose) this.hooks.onDispose();
  }

  // ── Simulation update ──
  update(dt, { background = false } = {}) {
    if (!(dt > 0)) return;
    const now = this.a.t;
    const decay = Math.pow(0.05, dt);

    // Camera jolt decay
    if (this.calm) {
      this.cam.shake = this.cam.zoom = this.cam.rot = 0;
    } else {
      this.cam.shake = this.cam.shake > 0.25 ? this.cam.shake * Math.pow(0.015, dt) : 0;
      this.cam.zoom = this.cam.zoom > 0.001 ? this.cam.zoom * Math.pow(0.004, dt) : 0;
      this.cam.rot = Math.abs(this.cam.rot) > 0.0004 ? this.cam.rot * Math.pow(0.002, dt) : 0;
    }

    for (let i = 0; i < 4; i++) {
      this.gateFlash[i] = this.gateFlash[i] > 0.005 ? this.gateFlash[i] * Math.pow(0.04, dt) : 0;
      this.gateHit[i] = this.gateHit[i] > 0.005 ? this.gateHit[i] * Math.pow(0.01, dt) : 0;
      this.gateFail[i] = this.gateFail[i] > 0.005 ? this.gateFail[i] * Math.pow(0.04, dt) : 0;
    }
    this.corePulse = this.corePulse > 0.005 ? this.corePulse * decay : 0;
    this.doorsBinPulse = this.doorsBinPulse > 0.005 ? this.doorsBinPulse * decay : 0;
    this.noteFlash = this.noteFlash > 0.005 ? this.noteFlash * decay : 0;
    this.alertFlash.alpha = this.alertFlash.alpha > 0.005 ? Math.max(0, this.alertFlash.alpha - dt * 1.1) : 0;

    // HIT CHAIN decay
    this.chain.pop = Math.max(0, this.chain.pop - dt * 4.5);
    if (this.chain.n > 0 && now - this.chain.at > CHAIN_WINDOW) {
      this.chain.n = 0;
      this.chain.stage = 0;
    }

    const lerpK = 1 - Math.pow(0.0006, dt);
    const liveFight = !background && !this.ended && !this.silent;
    const boosted = now < this.tasterBoostUntil;

    for (const id of this.activeIds) {
      const b = this.branches.get(id);
      if (!b) continue;
      b.orbTargetX = this.stageX(b.stage);
      b.orbX += (b.orbTargetX - b.orbX) * lerpK;
      b.orbPulse = b.orbPulse > 0.005 ? b.orbPulse * Math.pow(0.06, dt) : 0;
      b.kick = Math.max(0, (b.kick || 0) - dt * 3.8);
      b.dx = (b.dx || 0) * Math.pow(0.001, dt);
      b.hero.hurt = Math.max(0, b.hero.hurt - dt * 2.4);

      if (liveFight && b.status === 'running') {
        const speed = (boosted ? 1.55 : 1) * (b.isEscape ? 1.25 : 1);
        b.atkT -= dt * speed;
        if (b.atkT <= 0) {
          b.atkT = rand(0.22, 0.44);
          this.fireAuto(b);
        }
      }
    }

    // Evolution wave lifecycle: trigger vertical rebuild flash on each of the 4 gates as the DNA scan wave crosses them
    if (this.evolution) {
      const evo = this.evolution;
      const k = (now - evo.born) / evo.dur;
      if (!background && !this.silent && k >= 0.05 && k <= 0.9) {
        const L = this.L();
        const scanK = clamp((k - 0.05) / 0.78, 0, 1);
        const scanX = L.laneX + (L.w - L.laneX) * scanK;
        for (let i = 0; i < 4; i++) {
          if (!evo.gateScanned[i] && scanX >= L.gateXs[i]) {
            evo.gateScanned[i] = true;
            this.gateFlash[i] = 1;
            this.a.ring(L.gateXs[i], L.topY + L.courseH * 0.5, 28, evo.color, 0.34, 3);
            if (this.snd) this.snd.crystal();
          }
        }
      }
      if (k >= 1) this.evolution = null;
    }

    // Active cut-in & crossfire lifecycle
    if (this.cutin && now >= this.cutin.born + this.cutin.dur) this.cutin = null;
    if (this.crossfire) {
      const cf = this.crossfire;
      if (!cf.hitDone && now >= cf.born + 0.22) {
        cf.hitDone = true;
        if (!background && !this.silent) {
          const L = this.L();
          for (let i = 0; i < 4; i++) {
            this.gateFlash[i] = 1;
            this.stampCrack(i, L.topY + L.courseH * 0.5, i % 2 ? '#b47aff' : C.cyan, true);
            this.a.ring(L.gateXs[i], L.topY + L.courseH * 0.5, 34, i % 2 ? '#b47aff' : C.cyan, 0.4, 4);
          }
          this.a.pop(L.w * 0.5, L.topY + 26, 'ESCAPE SALVO!!', '#b47aff', L.narrow ? 16 : 20);
          this.hitChain(6);
        }
      }
      if (now >= cf.born + cf.dur) this.crossfire = null;
    }

    // Resolve flying volley shots
    for (const s of this.shots) {
      if (s.landed || now < s.born) continue;
      if ((now - s.born) / s.dur >= 1) {
        s.landed = true;
        if (!background) this.shotLands(s);
      }
    }
    if (this.shots.length) this.shots = this.shots.filter((s) => !s.landed);
    if (this.beams.length) this.beams = this.beams.filter((b) => now - b.born < b.dur);
    if (this.counterBeams.length) this.counterBeams = this.counterBeams.filter((b) => now - b.born < b.dur);
    if (this.gateCracks.length) this.gateCracks = this.gateCracks.filter((c) => now - c.born < c.dur);

    // 3-Stage Finale runs even in background so payouts/cut-ins never stall
    this.updateFinaleSeq(dt);

    if (background) return;

    const L = this.L();
    const binY = L.binBox.y + L.binBox.h * 0.45;
    for (let i = this.falling.length - 1; i >= 0; i--) {
      const f = this.falling[i];
      if (now - f.born > 1.8) {
        this.falling.splice(i, 1);
        continue;
      }
      if (!f.landed) {
        f.vy += 600 * dt;
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        if (f.y >= binY) {
          f.y = binY;
          f.landed = true;
          this.doorsBinPulse = 1;
          this.a.ring(L.binBox.x + L.binBox.w * 0.5, binY, 24, C.red, 0.32, 2.5);
        }
      }
    }

    // Chef -> Taster 3-beat triggers (Beat 2 arrival pop & Beat 3 golden boost injection)
    for (let i = this.tastings.length - 1; i >= 0; i--) {
      const ts = this.tastings[i];
      const k = (now - ts.born) / ts.dur;
      const cardW = L.narrow ? clamp(L.w * 0.37, 114, 134) : clamp(L.w * 0.28, 136, 174);
      const cardH = L.narrow ? 42 : 48;
      const tasterCx = L.padX + (L.narrow ? 2 : 8) + cardW * 0.5;
      const tasterCy = L.hudBottom + (L.narrow ? 12 : 20) + cardH + (L.narrow ? 22 : 28);

      // Beat 2 arrival (k >= 0.48): cloche opens with golden burst & TASTING!! pop
      if (k >= 0.48 && !ts.tasted) {
        ts.tasted = true;
        this.ripples.push({ x: tasterCx, y: tasterCy, maxR: L.narrow ? 68 : 96, color: GOLD, born: now, dur: 0.55 });
        this.a.spawn(tasterCx, tasterCy, this.lite ? 12 : 24, { colors: [GOLD, '#ffffff', C.cyan], speed: 220, g: 80, life: 0.55 });
        this.a.pop(L.w * 0.5, tasterCy, 'TASTING!!', GOLD, L.narrow ? 14 : 18);
        this.jolt(8, { zoom: 0.018, flash: 0.1 });
        if (!this.silent) {
          if (this.snd) this.snd.relay(3);
          if (this.sfx) this.sfx.bell({ f: 1568, vol: 0.055, dur: 0.9 });
        }
      }

      // Beat 3 boost injection (k >= 0.74): shockwaves + golden rays into all hero lanes + persistent boost!
      if (k >= 0.74 && !ts.boosted) {
        ts.boosted = true;
        this.tasterBoostStart = now;
        this.tasterBoostDur = TASTER_BOOST_DUR;
        this.tasterBoostUntil = now + TASTER_BOOST_DUR;
        const tx = L.laneX + L.laneW * 0.5;
        const ty = L.topY + L.courseH * 0.5;
        this.ripples.push({ x: tx, y: ty, maxR: Math.max(L.laneW * 1.6, L.courseH * 0.74), color: GOLD, born: now, dur: 0.8 });
        this.ripples.push({ x: tx, y: ty, maxR: Math.max(L.laneW * 1.15, L.courseH * 0.52), color: C.cyan, born: now + 0.08, dur: 0.65 });
        this.a.spawn(tx, ty, this.lite ? 14 : 28, { colors: [GOLD, C.cyan, '#ffffff'], speed: 230, g: 0, life: 0.65 });
        this.a.pop(L.w * 0.5, tasterCy, 'TASTER BOOST!!', GOLD, L.narrow ? 15 : 19);
        this.jolt(12, { zoom: 0.026, flash: 0.15 });
        if (!this.silent && this.snd) {
          this.snd.buff('crit', 3, -0.4);
          this.snd.synergy(3);
        }
      }
      if (k >= 1.04) this.tastings.splice(i, 1);
    }

    this.shutters = this.shutters.filter((s) => now - s.born < s.dur);
    this.slashes = this.slashes.filter((s) => now - s.born < s.dur);
    this.ripples = this.ripples.filter((r) => now - r.born < r.dur + 0.15);
    this.banners = this.banners.filter((b) => now - b.born < b.dur);
  }

  draw(g) {
    drawLab(this, g);
  }

  drawTop(g) {
    drawLabTop(this, g);
  }
}

// ── Client-side Scripted Demo Generator (~23s at speed=1) ────────────────────
// Emits exact server/lab/run.js event shapes with punchy progress bursts for super rail-lasers,
// gate breaks, VERIFIED cut-ins, TASTER BOOST, ESCAPE OVERDRIVE, and the 3-stage victory finale.
export function buildLabDemoScript({ track = 'audit' } = {}) {
  const opt = track === 'optimize';
  const run = opt ? 'ldemo002' : 'ldemo001';
  const c = { candidates: 0, verifyPass: 0, refutePass: 0, confirmPass: 0, verified: 0, doors: 0, gen: 0, maxGen: 3 };
  const snap = () => ({ ...c });
  const events = [];
  const push = (t, ev) => events.push({ t, ev: { ...ev, run, c: snap() } });

  const models = [
    { ref: 'ollama/qwen3-coder', provider: 'ollama', tier: 'local' },
    { ref: 'claude-code/sonnet', provider: 'claude-code', tier: 'frontier' },
    { ref: 'codex/gpt-5-codex', provider: 'codex', tier: 'frontier' },
    { ref: 'gemini/gemini-2.5-pro', provider: 'gemini', tier: 'frontier' },
  ];

  push(0.0, {
    type: 'lab.start',
    id: run,
    track: opt ? 'optimize' : 'audit',
    goal: opt ? 'Optimize query planner throughput (+30% target)' : 'Audit session token & boundary guards',
    targetKind: 'local_repo',
    kernelVersion: '0.5.0',
    budgets: { maxGenerations: 3, branchWidth: 4, maxTotalBranches: 12, timeLimitMin: 15 },
    models,
    refuters: models.slice(1),
  });

  if (opt) {
    push(0.5, { type: 'lab.baseline', score: 62.4 });
  } else {
    push(0.5, { type: 'lab.vault', fetched: 4, entries: 4 });
  }

  // ── Generation 1: 4 diverging branches assaulting Gate 1 (VERIFY) ──
  c.gen = 1;
  push(0.9, { type: 'lab.gen', gen: 1, max: 3, escape: false, branches: 4 });
  push(1.1, { type: 'lab.branch', branch: 'g1-b1', gen: 1, lens: 'leap', kind: 'explore', model: models[0].ref, tier: 'local' });
  push(1.3, { type: 'lab.branch', branch: 'g1-b2', gen: 1, lens: 'deep', kind: 'explore', model: models[1].ref, tier: 'frontier' });
  push(1.5, { type: 'lab.branch', branch: 'g1-b3', gen: 1, lens: 'test', kind: 'explore', model: models[2].ref, tier: 'frontier' });
  push(1.7, { type: 'lab.branch', branch: 'g1-b4', gen: 1, lens: opt ? 'check' : 'lit', kind: 'explore', model: models[3].ref, tier: 'frontier' });

  // Rapid tool super-lasers during Gate 1 assault
  push(2.3, { type: 'lab.progress', branch: 'g1-b1', step: 1, toolCalls: 2, tool: 'read_file' });
  push(2.8, { type: 'lab.progress', branch: 'g1-b2', step: 2, toolCalls: 3, tool: 'run_command' });
  push(3.3, { type: 'lab.progress', branch: 'g1-b3', step: 2, toolCalls: 2, tool: opt ? 'bench_run' : 'http_probe' });

  // g1-b4 countered & dropped (Closed-Door #1)
  c.candidates++;
  c.doors++;
  push(3.9, { type: 'lab.gate', branch: 'g1-b4', stage: opt ? 'verify' : 'lit', ok: false, reason: opt ? 'score_regressed' : 'duplicate' });
  push(4.1, { type: 'lab.door', id: 'D-001', branch: 'g1-b4', stage: opt ? 4 : 1, reason: opt ? 'score_regressed' : 'duplicate', summary: opt ? 'Score 59.1 below baseline 62.4' : 'Matches known baseline behavior' });

  // g1-b1 & g1-b2 shatter Gate 1 (VERIFY) -> assault Gate 2 (REFUTE)
  c.candidates++;
  c.verifyPass++;
  push(4.9, { type: 'lab.gate', branch: 'g1-b1', stage: 'verify', ok: true, ...(opt ? { score: 74.8 } : {}) });
  c.candidates++;
  c.verifyPass++;
  push(5.6, { type: 'lab.gate', branch: 'g1-b2', stage: 'verify', ok: true, ...(opt ? { score: 69.2 } : {}) });

  // g1-b3 hits SCOPE DENIED counter-beam
  push(6.2, { type: 'lab.scope_denied', kind: 'http_proxy', branch: 'g1-b3', method: 'POST', target: 'out-of-scope', reason: 'origin_not_allowed' });
  push(6.8, { type: 'lab.progress', branch: 'g1-b1', step: 3, toolCalls: 4, tool: 'verify_poc' });

  // g1-b1 shatters Gate 2 (REFUTE)
  c.refutePass++;
  push(7.4, { type: 'lab.gate', branch: 'g1-b1', stage: 'refute', ok: true });

  // g1-b2 countered at Gate 2 (REFUTE) -> Closed-Door #2
  c.doors++;
  push(8.1, { type: 'lab.gate', branch: 'g1-b2', stage: 'refute', ok: false, reason: 'refuted_fp' });
  push(8.3, { type: 'lab.door', id: 'D-002', branch: 'g1-b2', stage: 2, reason: 'refuted_fp', summary: 'Counter-example invalidated assumption' });

  // g1-b3 triggers TAMPER DETECTED -> crimson lock-out + Closed-Door #3
  c.candidates++;
  c.doors++;
  push(9.0, { type: 'lab.tamper', branch: 'g1-b3', changed: ['eval/harness.js'] });
  push(9.2, { type: 'lab.gate', branch: 'g1-b3', stage: 'verify', ok: false, reason: 'tamper_detected' });
  push(9.4, { type: 'lab.door', id: 'D-003', branch: 'g1-b3', stage: 4, reason: 'tamper_detected', summary: 'Immutable harness file touched' });

  // g1-b1 shatters Gate 3 (CONFIRM / Lean 4) -> Gate 4 VERIFIED Cut-In!
  c.confirmPass++;
  push(10.3, { type: 'lab.gate', branch: 'g1-b1', stage: 'confirm', ok: true, narrowed: true });
  c.verified++;
  if (opt) push(11.0, { type: 'lab.score', branch: 'g1-b1', score: 74.8, baseline: 62.4 });
  push(11.2, {
    type: 'lab.finding',
    id: 'F-001',
    branch: 'g1-b1',
    severity: opt ? '' : 'high',
    novelty: 'novel',
    title: opt ? 'SIMD-friendly batch scan (+19.9%)' : 'Rotated token accepted across origin check',
  });

  push(12.1, { type: 'lab.gen.end', gen: 1, verified: 1, best: opt ? 74.8 : null, stagnation: 0 });

  // ── Chef -> Taster 3-beat Meta Layer showcase (12.5s .. 15.6s, clean breath before Gen 2!) ──
  push(12.5, {
    type: 'lab.tasting',
    gen: 1,
    chefModel: 'claude-code/sonnet',
    tasterModel: opt ? 'codex/gpt-5-codex' : 'gemini/gemini-2.5-pro',
    personaMode: 'default',
    usedCustomPersona: false,
    dish: opt
      ? 'crisp:simd-scan(+19.9%) · heavy:alloc-copy · stall:index'
      : 'bitter:3x-reject · sharp:origin-leak · gap:header-rate',
    feedback: opt
      ? 'Cut allocation copies; fuse predicate folding with zero-copy cache.'
      : 'Invert header trust boundary; probe rate-gate downgrade next.',
  });

  // ── Generation 2: EVOLUTION!! Gen 1 -> Gen 2 (after Chef -> Taster 3.1s showcase completes!) ──
  c.gen = 2;
  push(15.9, { type: 'lab.gen', gen: 2, max: 3, escape: false, branches: 4 });
  push(16.2, { type: 'lab.branch', branch: 'g2-b1', gen: 2, lens: 'invent', kind: opt ? 'crossover' : 'chain', model: models[1].ref, tier: 'frontier' });
  push(16.4, { type: 'lab.branch', branch: 'g2-b2', gen: 2, lens: 'check', kind: 'exploit', model: models[2].ref, tier: 'frontier' });
  push(16.6, { type: 'lab.branch', branch: 'g2-b3', gen: 2, lens: 'deep', kind: 'exploit', model: models[3].ref, tier: 'frontier' });
  push(16.8, { type: 'lab.branch', branch: 'g2-b4', gen: 2, lens: 'leap', kind: 'exploit', model: models[0].ref, tier: 'local' });

  push(17.3, { type: 'lab.progress', branch: 'g2-b1', step: 1, toolCalls: 2, tool: opt ? 'bench_simd' : 'fuzz_headers' });

  // g2-b2 closed door at VERIFY
  c.candidates++;
  c.doors++;
  push(17.7, { type: 'lab.gate', branch: 'g2-b2', stage: 'verify', ok: false, reason: 'not_reproduced' });
  push(17.9, { type: 'lab.door', id: 'D-004', branch: 'g2-b2', stage: 4, reason: 'not_reproduced', summary: 'Non-deterministic timing failure' });

  // g2-b1 breaks through VERIFY -> REFUTE -> CONFIRM -> VERIFIED #2
  c.candidates++;
  c.verifyPass++;
  push(18.2, { type: 'lab.gate', branch: 'g2-b1', stage: 'verify', ok: true, ...(opt ? { score: 80.5 } : {}) });
  c.refutePass++;
  push(18.8, { type: 'lab.gate', branch: 'g2-b1', stage: 'refute', ok: true });
  c.candidates++;
  c.doors++;
  push(19.1, { type: 'lab.gate', branch: 'g2-b3', stage: 'verify', ok: false, reason: 'not_reproduced' });
  push(19.3, { type: 'lab.door', id: 'D-005', branch: 'g2-b3', stage: 4, reason: 'not_reproduced', summary: 'Guarded by kernel check' });
  c.confirmPass++;
  push(19.6, { type: 'lab.gate', branch: 'g2-b1', stage: 'confirm', ok: true });
  c.verified++;
  if (opt) push(19.9, { type: 'lab.score', branch: 'g2-b1', score: 80.5, baseline: 62.4 });
  push(20.0, {
    type: 'lab.finding',
    id: 'F-002',
    branch: 'g2-b1',
    severity: opt ? '' : 'medium',
    novelty: 'novel',
    title: opt ? 'Inline predicate folding (+29.0%)' : 'Stale worktree lock skips cleanup on abort',
  });
  push(20.6, { type: 'lab.gen.end', gen: 2, verified: 1, best: opt ? 80.5 : null, stagnation: 0 });

  // ── Generation 3: MUTATION ESCAPE!! Gen 2 -> Gen 3 (DNA helix + Escape Crossfire Salvo) ──
  c.gen = 3;
  push(21.1, { type: 'lab.gen', gen: 3, max: 3, escape: true, branches: 4 });
  push(21.4, { type: 'lab.branch', branch: 'g3-b1', gen: 3, lens: 'invent', kind: opt ? 'crossover' : 'chain', model: models[1].ref, tier: 'frontier' });
  push(21.6, { type: 'lab.branch', branch: 'g3-b2', gen: 3, lens: 'check', kind: 'exploit', model: models[2].ref, tier: 'frontier' });
  push(21.8, { type: 'lab.branch', branch: 'g3-b3', gen: 3, lens: 'deep', kind: 'exploit', model: models[3].ref, tier: 'frontier' });
  push(22.0, { type: 'lab.branch', branch: 'g3-b4', gen: 3, lens: 'leap', kind: 'escape', model: models[0].ref, tier: 'local' });

  push(22.5, { type: 'lab.progress', branch: 'g3-b4', step: 1, toolCalls: 2, tool: 'probe_boundary' });

  // g3-b4 (MUTATED ESCAPE!) blasts straight through all 4 gates -> VERIFIED #3 (+38.1% NEW BEST!)
  c.candidates++;
  c.verifyPass++;
  push(23.0, { type: 'lab.gate', branch: 'g3-b4', stage: 'verify', ok: true, ...(opt ? { score: 86.2 } : {}) });
  c.refutePass++;
  push(23.6, { type: 'lab.gate', branch: 'g3-b4', stage: 'refute', ok: true });
  c.confirmPass++;
  push(24.2, { type: 'lab.gate', branch: 'g3-b4', stage: 'confirm', ok: true, narrowed: true });
  c.verified++;
  if (opt) push(24.6, { type: 'lab.score', branch: 'g3-b4', score: 86.2, baseline: 62.4 });
  push(24.8, {
    type: 'lab.finding',
    id: 'F-003',
    branch: 'g3-b4',
    severity: opt ? '' : 'critical',
    novelty: 'novel',
    title: opt ? 'Zero-copy index cache (+38.1%)' : 'Header downgrade bypasses rate gate',
  });

  push(25.4, { type: 'lab.gen.end', gen: 3, verified: 1, best: opt ? 86.2 : null, stagnation: 0 });
  // Triggers 3-stage victory finale: FINAL CONVERGENCE -> 1.1s chained explosions -> LAB CLEAR + payoutFinale!
  push(25.9, {
    type: 'lab.end',
    status: 'done',
    reason: 'converged',
    verified: c.verified,
    doors: c.doors,
    best: opt ? 86.2 : null,
    baseline: opt ? 62.4 : null,
    bestBranch: opt ? 'g3-b4' : null,
    gens: 3,
    placesLeft: 0,
  });

  return events;
}
