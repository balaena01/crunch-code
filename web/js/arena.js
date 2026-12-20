import { C, FONT_DISPLAY, fmt } from './theme.js';
import { Armory } from './weapons.js';
// arena-cards.js uses theater.js; importing it here too lets the browser find it one import step earlier (Issue #8)
import './theater.js';
import { t } from './i18n.js';
import { DeepSea } from './deepsea.js';
import { Screen } from './screen.js';
// arena-actors.js uses sprites.js; importing it here too lets the browser find it one import step earlier (Issue #8)
import './sprites.js';
import { loadSponsors } from './sponsors.js';
// the scenes in files of their own (Issue #8): their methods are added to Arena at the end of this file (mixin)
import { mixin } from './mixin.js';
import { ArenaThink } from './arena-think.js';
import { ArenaPrefill } from './arena-prefill.js';
import { ArenaWrite } from './arena-write.js';
import { ArenaIdle } from './arena-idle.js';
import { ArenaLive } from './arena-live.js';
import { ArenaCards } from './arena-cards.js';
import { ArenaSpells } from './arena-spells.js';
import { ArenaSolo } from './arena-solo.js';
import { ArenaParty } from './arena-party.js';
import { ArenaPartyFight } from './arena-party-fight.js';
import { ArenaBoss } from './arena-boss.js';
import { ArenaStage } from './arena-stage.js';
import { ArenaActors } from './arena-actors.js';
import { ArenaPartyDraw } from './arena-party-draw.js';
import { ArenaPartyFx } from './arena-party-fx.js';
import { ArenaPartyWaves } from './arena-party-waves.js';
// the constants and small drawing helpers live in arena-common.js (Issue #8); the names other files import from
// arena.js (scripts/simulate.js) are exported from here as before
import {
  SCENES, TAU, pick, clamp, ease, stepColor, glint,
  RUSH_WINDOW, rushStage, RUSH, CALM_STEP, CLEAR_INTRO,
} from './arena-common.js';
export { skillRarity, SCENES, WAIT_AFTER, RUSH, rushStage, CAST_STEP, CAST_GRAZE, CAST_STAGE, castSteps, castMult, castStage, fmtMult, THINK_SPIN, grandAt, grandStage, grandBonus, fmtSecs } from './arena-common.js';

// The ARENA: one canvas, one scene per agent phase.
//   idle     → charge the POWER gem by typing
//   prefill  → BREAKTHROUGH: a drill crunches context walls (glass = cache hit)
//   think    → DEEP DIVE: reasoning tokens grow a constellation, with a drone hum
//   write    → LOOT STREAM: output glyphs rain down, turn into a coin hoard, jackpots, cash out
//   tool     → SKILL CAST: each tool call is a card with a rarity
//   workflow → RAID: a route of phases; each phase is a boss the members fight
//   party    → orchestrator turn: WAR ROOM → RAID FIELD → JUDGEMENT → MERGE TITAN (see below)
//   clear    → result screen with rank
// Clicking during any live phase is a mini-game that pays Cr; the line under the arena says what a tap does
// in the scene on screen (tapHint). When the AI sends nothing for a few seconds the scene says so (WAITING,
// the seconds, a soft tick), and a tool that runs long ticks and is marked at 10 s / 30 s / 1:00 ….
export class Arena {
  constructor(canvas, { sfx, econ, onReward, onScene, onLoot, onCelebrate, onPartyClick, onPartyPayout }) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    // the world every scene stands on, and the old monitor every frame is shown through
    this.sea = new DeepSea();
    this.screen = new Screen(canvas);
    this.live = new ArenaLive();
    // heroes are drawn as characters (GUILD → CHARACTERS): each hero by the one cast for its model or
    // its provider, else the mascot (Yaseki Kujira); the knight is the fallback while none is loaded
    this.cast = { mascot: 'kujira', by: {} };
    // Guild Master sponsors' names for the RAID monsters (sponsors.js; empty: the monsters keep their own names)
    loadSponsors();
    this.sprites = new Map(); // character id → Sprite, or null (loading, or it has no arena sheet)
    if (typeof document !== 'undefined') this.loadHero('kujira');
    Object.assign(this, { sfx, econ, onReward, onScene, onLoot, onCelebrate, onPartyClick, onPartyPayout });
    this.t = 0;
    this.pm = null; // party mode (orchestrator turn) state, see "party mode" below
    this.pmQuiet = false; // true while a joined session's RAID is rebuilt from its backlog
    this.lowFlash = false; // comfort setting: keep local white flashes faint
    this.scene = 'idle';
    this.queued = null;
    this.lockUntil = 0;
    this.wipe = 0;
    this.parts = [];
    this.pops = [];
    this.rings = [];
    this.spells = []; // the magic a SKILL CAST card fires when its tool is done (castSpell)
    this.shake = 0;
    this.density = 1;
    this.armory = new Armory();
    this.hitstop = 0;
    this.lastStopAt = -9;
    this.flashAll = 0;
    this.hold = null;
    this.pc = { n: 0, lastAt: -9, total: 0, fired: {}, pop: 0, ever: 0 };
    this.idle = { power: 0, mult: 1, combo: 0, kick: 0, spin: 0 };
    // TAP RUSH (tapStrike): the taps in a row, the impacts drawn on top, the screen knocked back from the finger
    this.rush = { n: 0, at: -9, stage: 0, best: 0, lastShape: -1, lastVoice: -1 };
    this.impacts = [];
    this.recoil = { x: 0, y: 0 };
    // waiting: seconds since the AI's last event while a turn runs and nothing waits on you (main.js: waiting())
    this.quiet = 0;
    this.wt = { n: 0, beatAt: -9 };
    // Keep numbers and sounds when the operating system requests less motion.
    const motion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.reduceMotion = !!motion?.matches;
    motion?.addEventListener?.('change', ({ matches }) => {
      this.reduceMotion = this.sea.reduce = matches;
      this.drawNow = true;
    });
    // the line under the arena that says what a tap (click) does in this scene (syncTapHint)
    const tapPanel = typeof canvas.closest === 'function' ? canvas.closest('.arena-panel') : null;
    this.tapEl = tapPanel ? tapPanel.querySelector('.arena-tap') : null;
    this.tapShown = '';
    this.tapT = 0;
    // drawing: the seconds since the last drawn frame, and a request to draw on the next one (a tap, a resize)
    this.sinceDraw = 0;
    this.partsDt = 0;
    this.calmSince = 0;
    this.quickUntil = 0;
    this.drawNow = true;
    this.resetTurn();
    this.resize();
    // a resize clears the canvas: paint the current frame again right away (a background or
    // headless tab may not get an animation frame for a while)
    new ResizeObserver(() => {
      this.resize();
      // Shown again (the 3D room closed, the panel came back): the IntersectionObserver turned drawing off while it
      // was hidden and may not report the way back (a Windows CI runner: no reads for 16 s). Look now.
      this.checkSeen();
      if (this.t > 0) this.frame(0);
    }).observe(canvas);
    // on screen or not: while no part of the arena is inside the window (a phone's LOG or MENU page, scrolled
    // away, hidden), nothing is drawn or sent to the GPU; the updates (timers, sounds, Cr) go on. An open modal
    // does not count: its backdrop is see-through, so the arena behind it stays visible and keeps being drawn.
    this.seen = true;
    this.covered = false; // the DIFF panel is in its place (setCovered)
    this.paused = false; // external display pause/off hook (setPaused / setEnabled)
    this.tapVisible = false; // another view can expose targets while the 2D canvas is off screen
    this.hidden = typeof document !== 'undefined' ? !!document.hidden : false;
    this.maxDpr = 1.5; // PC DPR cap: keeps text crisp and Bayer cells integer (2 * 1.5 = 3 px) with 44% fewer pixels than 2x
    this.fpsCap = 0; // optional external FPS cap (0 = automatic per-scene pacing)
    this.swarmBgAcc = 0; // accumulated dt while Swarm runs off-screen (throttled ~250ms)
    this.labBgAcc = 0; // accumulated dt while LAB board runs off-screen (throttled ~250ms)
    this.pmBgAcc = 0; // accumulated dt while party RAID runs off-screen (throttled ~250ms)
    this.wfBgAcc = 0; // accumulated dt while solo RAID runs off-screen (throttled ~250ms)
    this.scrollBusyUntil = 0; // performance.now() timestamp while LOG is touched/scrolling
    this.lastTapAt = -9; // Last input time, used to pace passive combat on touch screens.
    if (typeof document !== 'undefined') {
      this._onVis = () => {
        this.hidden = !!document.hidden;
        if (!this.hidden) this.drawNow = true;
      };
      document.addEventListener('visibilitychange', this._onVis);
    }
    if (typeof IntersectionObserver === 'function') {
      new IntersectionObserver((entries) => this.setSeen(entries[entries.length - 1].isIntersecting)).observe(canvas);
    }
    // for checks and diagnostics only (scripts/ultimate-test.mjs): why the arena draws or not, read without changing it
    canvas.arenaState = () => ({
      seen: this.seen, covered: this.covered, hidden: this.hidden, paused: this.paused, drawing: this.isDrawing(),
      density: this.density, reduceMotion: !!this.reduceMotion, tavernFx: !!this.tavernFx, casino: !!this.cz,
      scene: this.scene, t: Math.round(this.t * 10) / 10,
    });
    canvas.addEventListener('pointerdown', (e) => this.click(e));
    // a long press on a phone is a hold (below), not a text selection or a context menu (style.css also turns
    // selection off on the arena panel)
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    const panel = typeof canvas.closest === 'function' ? canvas.closest('.arena-panel') : null;
    if (panel) panel.addEventListener('selectstart', (e) => e.preventDefault());
    // hold = rapid repeat (rush in RAID, repeated smashes in PREFILL)
    canvas.addEventListener('pointermove', (e) => {
      if (!this.hold) return;
      const r = this.c.getBoundingClientRect();
      Object.assign(this.hold, { x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY });
    });
    const release = () => {
      this.hold = null;
      this.flurryN = 0;
    };
    this.cancelHold = release;
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) => canvas.addEventListener(t, release));
    // wheel = rocket barrage in RAID
    canvas.addEventListener('wheel', (e) => {
      if (!this.raidAlive() && !this.pmFighting()) return;
      e.preventDefault();
      if (this.t - (this.lastWheel || 0) < 0.04) return;
      this.lastWheel = this.t;
      this.wheelAttack(e.clientY - this.c.getBoundingClientRect().top);
    }, { passive: false });
  }

  resetTurn() {
    if (this.sfx) this.sfx.musicStop(false);
    if (this.armory) this.armory.clear();
    this.hold = null;
    this.pf = null;
    this.th = null;
    this.wr = null;
    // cast: the CAST CHAIN of needle hits, kept for the whole turn (across cards): half steps, whole steps, the
    // stage, the best steps, and hits in a row (for the sound's pitch)
    this.tl = { queue: [], cur: null, inv: [], chain: 0, multi: 0, lastResultAt: -9, lastCallAt: -9, cast: { half: 0, steps: 0, stage: 0, best: 0, row: 0 } };
    if (this.sfx && this.sfx.castDrone) this.sfx.castDrone(0);
    this.wf = null;
    this.res = null;
    this.pm = null;
    this.quiet = 0;
    this.wt = { n: 0, beatAt: -9 };
    // a Swarm board leaves with the turn (its music stops: swarm.js dispose)
    if (this.swarmBoard) {
      this.swarmBoard.dispose();
      this.swarmBoard = null;
    }
    if (this.labBoard) {
      this.labBoard.dispose();
      this.labBoard = null;
    }
    if (this.scene === 'party' || this.scene === 'swarm' || this.scene === 'lab') this.setScene('idle');
  }

  // a phone or open foldable (mobile.js sets html.is-mobile / html.is-duo): taps instead of clicks, no wheel or keys
  get touch() {
    if (typeof document === 'undefined') return false;
    const cl = document.documentElement.classList;
    return cl.contains('is-mobile') || cl.contains('is-duo');
  }

  resize() {
    const r = this.c.getBoundingClientRect();
    // a phone (also held sideways, in the wide layout: a finger is its pointer) draws one canvas pixel per CSS px.
    // On high-DPR PCs, cap at maxDpr (default 1.5 so screen.js's 2 CSS px Bayer cells stay integer 3 px cells) and
    // drop to 1x on very large canvases so texImage2D uploads stay fast and bounded.
    const finger = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    const rawDpr = window.devicePixelRatio || 1;
    this.w = Math.max(10, r.width);
    this.h = Math.max(10, r.height);
    this.touchDraw = this.touch || finger;
    let dpr = this.touchDraw ? 1 : Math.min(this.maxDpr || 1.5, rawDpr);
    if (dpr > 1 && this.w * this.h * dpr * dpr > 520000) dpr = 1;
    this.dpr = dpr;
    const cw = Math.round(this.w * this.dpr);
    const ch = Math.round(this.h * this.dpr);
    if (this.c.width !== cw || this.c.height !== ch) {
      this.c.width = cw;
      this.c.height = ch;
      this.drawNow = true; // a resize clears the canvas
    }
  }

  // external pause/off hook for callers (e.g. ARENA display OFF): stops drawing and GPU uploads while keeping
  // simulation state consistent; resuming repaints on the very next frame
  setPaused(on) {
    const next = !!on;
    if (!next && this.paused) this.drawNow = true;
    this.paused = next;
  }

  setEnabled(on) {
    this.setPaused(!on);
  }

  // optional quality hook (e.g. effect presets): update maxDpr / fpsCap safely at runtime
  setQuality({ maxDpr, fpsCap } = {}) {
    if (typeof maxDpr === 'number' && maxDpr > 0) {
      this.maxDpr = maxDpr;
      this.resize();
    }
    if (typeof fpsCap === 'number' && fpsCap >= 0) this.fpsCap = fpsCap;
    this.drawNow = true;
  }

  isDrawing() {
    return this.seen && !this.covered && !this.hidden && !this.paused;
  }

  // the arena came on screen or went off it. Coming back, the next frame draws the present picture.
  setSeen(on) {
    if (on && !this.seen) {
      this.drawNow = true;
      this.swarmBgAcc = 0;
      this.labBgAcc = 0;
      this.pmBgAcc = 0;
      this.wfBgAcc = 0;
      if (this.wf) this.wf.routeX = null; // the RAID's route marker starts where it is now, instead of gliding there
    }
    this.seen = on;
  }

  // called by transcript.js while LOG is touched or inertially scrolling so visible touch/Duo ARENA yields frames
  noteScroll(active) {
    const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    this.scrollBusyUntil = active ? now + 280 : 0;
  }

  // the DIFF panel (diffview.js) is in the arena's place: nothing is drawn, as off screen; the updates go on.
  // Uncovered, the next frame draws the present picture
  setCovered(on) {
    if (!on && this.covered) this.drawNow = true;
    this.covered = !!on;
  }

  // main.js calls this while a phone's pages scroll. The IntersectionObserver also reports the arena coming back,
  // but only after that frame is painted; this check runs before it, so the first frame back is already current.
  // It only turns drawing on (the observer turns it off).
  checkSeen() {
    if (this.seen) return;
    const r = this.c.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight) this.setSeen(true);
  }

  // ── scene control ───────────────────────────────────────────────────
  get raidActive() {
    return this.wf && !this.wf.done;
  }

  // true while a Swarm board owns the stage (running fight or active finale / payout)
  get swarmActive() {
    const B = this.swarmBoard;
    if (!B) return false;
    if (!B.ended) return true;
    if (B.payoutDue) return true;
    if (B.boss && B.boss.active && B.boss.phase !== 'dead') return true;
    const F = B.finale;
    if (F && F.kind !== 'none' && (!F.out || this.t < F.born + F.span)) return true;
    return false;
  }

  // true while a LAB Verification Cascade board owns the stage (running or active finale / payout)
  get labActive() {
    const B = this.labBoard;
    if (!B) return false;
    if (!B.ended) return true;
    if (B.payoutDue) return true;
    if (B.finaleSeq && B.finaleSeq.active && !B.finaleSeq.detonated) return true;
    return !!(B.finale && this.t < B.finale.born + Math.max(8, B.finale.span || 0));
  }

  // the scene that owns the stage right now: a party (orchestrator) turn, a running Swarm, LAB, or raid.
  // Other scenes wait in the queue; only the result screen may cut in.
  holdScene() {
    if (this.pm && !this.pm.done) return 'party';
    if (this.swarmActive) return 'swarm';
    if (this.labActive) return 'lab';
    if (this.raidActive) return 'workflow';
    return null;
  }

  request(scene) {
    if (scene === this.scene) {
      this.queued = null;
      return;
    }
    const hold = this.holdScene();
    if (this.enc && this.enc.state === 'wait' && !this.enc.party && scene !== 'boss') {
      if (scene === 'clear' || !hold) this.queued = scene;
      else if (this.queued !== 'clear') this.queued = hold;
      return;
    }
    if (hold && scene !== hold && scene !== 'clear') {
      if (this.scene !== hold && this.queued !== hold && this.queued !== 'clear') this.queued = hold;
      return;
    }
    if (this.t < this.lockUntil || this.theaterKeeps(scene)) {
      if (this.queued !== 'clear' || scene === 'clear') this.queued = scene;
      return;
    }
    this.setScene(scene);
  }

  // The SKILL CAST keeps the stage while its card is on: the scene asked for waits in the queue. frame() takes the stage
  // back for the theater whenever its card is on (not for a BOSS, nor while a PARTY or a RAID holds it), so letting
  // the other scene in would only last until that check, in the same frame. A card that has worked more than 8 s stops
  // renewing its lock (arena-cards.js updateTools): without this, the stage went to the other scene and back on every
  // frame, and each change started the scene wipe again — its colour (the SKILL CAST's cyan at 22 %) stayed over the
  // whole arena until the command ended
  theaterKeeps(scene) {
    return this.scene === 'tool' && scene !== 'tool' && scene !== 'boss' && !this.holdScene() && this.theaterBusy();
  }

  setScene(scene) {
    this.queued = null;
    if (this.scene === scene) return;
    if (this.scene === 'think') this.sfx.humStop();
    if (scene === 'think') this.sfx.humStart();
    // a finished party leaves with the stage (the result screen takes over)
    if (this.pm && this.pm.done && scene !== 'party') this.pm = null;
    this.scene = scene;
    this.live.leave();
    this.wipe = 1;
    this.tapT = 0;
    this.drawNow = true;
    if (this.onScene) this.onScene(scene, scene === 'party' && this.pm ? this.pmInfo() : SCENES[scene]);
  }

  // ── particles & pops ────────────────────────────────────────────────
  // Visual effects share a budget. Leave the newest strike legible even during a long rush.
  get partLimit() {
    if (this.reduceMotion || this.density < 0.3) return 24;
    if (this.density < 1) return 56;
    return this.touchDraw ? 144 : 640;
  }

  spawn(x, y, n, { colors = [C.pink, C.lemon], speed = 180, life = 0.7, size = 2.5, g = 400, kind = 'spark', angle = -Math.PI / 2, spread = TAU, w = 0, h = 0 } = {}) {
    if (!this.isDrawing() || this.reduceMotion) return;
    const limit = this.partLimit;
    n = Math.min(limit, Math.round(n * this.density * (this.touchDraw ? 0.6 : 1)));
    if (!n) return;
    if (this.parts.length + n > limit) this.parts.splice(0, this.parts.length + n - limit);
    for (let i = 0; i < n; i++) {
      const a = angle + (Math.random() - 0.5) * spread;
      const s = speed * (0.25 + Math.random() * 0.9);
      this.parts.push({
        x: x + (Math.random() - 0.5) * w,
        y: y + (Math.random() - 0.5) * h,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: life * (0.5 + Math.random() * 0.7),
        max: life,
        size: size * (0.5 + Math.random()),
        color: pick(colors),
        g,
        kind,
        rot: Math.random() * TAU,
        vr: (Math.random() - 0.5) * 12,
      });
    }
  }

  pop(x, y, str, color = C.ink, size = 18, rot = 0, tap = false) {
    if (!this.isDrawing()) return;
    // Replace overlapping tap numbers at the same spot. Payouts are independent of these labels.
    if (tap) {
      for (let i = this.pops.length - 1; i >= 0; i--) {
        const p = this.pops[i];
        if (p.tap && Math.abs(p.x - x) < size * 1.4 && Math.abs(p.y - y) < size) this.pops.splice(i, 1);
      }
    }
    // Reserve the header for small release bonuses. Rising from the stage floor covers the result stamp.
    const castNote = this.scene === 'tool' && !tap && size <= 12 && y > this.h * 0.7;
    this.pops.push({ x, y, str, color, size, rot, tap, castNote, born: this.t, life: tap ? 0.68 : 1 });
    if (this.pops.length > 60) this.pops.shift();
  }

  updateParts(dt) {
    const floor = this.h - 18;
    const parts = this.parts;
    // The caster can also add a spark directly. Keep the cap when quality changes mid-burst.
    const limit = this.partLimit;
    if (parts.length > limit) parts.splice(0, parts.length - limit);
    if (dt <= 0) return;
    const drag = Math.pow(0.985, dt * 60);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life -= dt;
      if (p.life <= 0) {
        parts[i] = parts[parts.length - 1];
        parts.pop();
        continue;
      }
      p.vy += p.g * dt;
      p.vx *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      if ((p.kind === 'debris' || (p.kind === 'coin' && p.g > 0)) && p.y > floor) {
        p.y = floor;
        p.vy *= -0.32;
        p.vx *= 0.7;
        p.vr *= 0.6;
      }
    }
  }

  drawParts(g) {
    if (this.parts.length && !this.reduceMotion) {
      g.save();
      let hasSparks = false;
      // Pass 1: opaque particles (debris & coins) in source-over without toggling composite modes per particle
      for (let i = 0; i < this.parts.length; i++) {
        const p = this.parts[i];
        if (p.kind !== 'debris' && p.kind !== 'coin') {
          hasSparks = true;
          continue;
        }
        if (p.x < -12 || p.x > this.w + 12 || p.y < -12 || p.y > this.h + 12) continue;
        g.globalAlpha = clamp(p.life / (p.max * 0.5), 0, 1);
        if (p.kind === 'debris') {
          // Direct 4-corner rotated quad avoids save/translate/rotate/restore per debris particle
          const c = Math.cos(p.rot);
          const s = Math.sin(p.rot);
          const hw = p.size;
          const hh = p.size * 0.7;
          const cx = c * hw;
          const sx = s * hw;
          const cy = -s * hh;
          const sy = c * hh;
          g.fillStyle = p.color;
          g.beginPath();
          g.moveTo(p.x - cx - cy, p.y - sx - sy);
          g.lineTo(p.x + cx - cy, p.y + sx - sy);
          g.lineTo(p.x + cx + cy, p.y + sx + sy);
          g.lineTo(p.x - cx + cy, p.y - sx + sy);
          g.closePath();
          g.fill();
        } else {
          // a spinning gold coin: squash the x scale with the spin angle
          g.save();
          g.translate(p.x, p.y);
          g.scale(Math.max(0.15, Math.abs(Math.cos(p.rot))), 1);
          g.fillStyle = p.color;
          g.beginPath();
          g.arc(0, 0, 3 + p.size * 0.6, 0, TAU);
          g.fill();
          g.strokeStyle = '#7a4d00';
          g.lineWidth = 1;
          g.stroke();
          g.restore();
        }
      }
      // Pass 2: all additive sparks under a single lighter composite switch and lineCap
      if (hasSparks) {
        g.globalCompositeOperation = 'lighter';
        g.lineCap = 'round';
        for (let i = 0; i < this.parts.length; i++) {
          const p = this.parts[i];
          if (p.kind === 'debris' || p.kind === 'coin') continue;
          if (p.x < -24 || p.x > this.w + 24 || p.y < -24 || p.y > this.h + 24) continue;
          g.globalAlpha = clamp(p.life / (p.max * 0.5), 0, 1);
          g.strokeStyle = p.color;
          g.lineWidth = p.size;
          g.beginPath();
          g.moveTo(p.x, p.y);
          g.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03);
          g.stroke();
        }
      }
      g.restore();
    }
    // shockwave rings
    g.save();
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      const k = (this.t - r.born) / r.life;
      if (k >= 1) {
        this.rings.splice(i, 1);
        continue;
      }
      if (this.reduceMotion || this.density < 0.3) continue;
      g.globalAlpha = (1 - k) * (this.lowFlash ? 0.36 : 0.78);
      g.strokeStyle = r.color;
      g.lineWidth = r.width * (1 - k) + 0.5;
      g.beginPath();
      g.arc(r.x, r.y, 6 + r.r * (1 - Math.pow(1 - k, 3)), 0, TAU);
      g.stroke();
    }
    g.restore();
    this.drawImpacts(g);
    if (this.pops.length) {
      g.save();
      const canSprite = typeof document !== 'undefined';
      for (let i = this.pops.length - 1; i >= 0; i--) {
        const p = this.pops[i];
        const age = this.t - p.born;
        if (age > p.life) {
          this.pops.splice(i, 1);
          continue;
        }
        // pop in big, settle, drift up
        const s = this.reduceMotion ? 1 : age < 0.08 ? 0.4 + age * 13 : 1.45 - Math.min(0.45, (age - 0.08) * 3);
        g.globalAlpha = clamp((p.life - age) / 0.35, 0, 1);
        if (p.castNote) {
          const cx = (this.w + 78) / 2;
          g.font = `${p.size}px ${FONT_DISPLAY}`;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          p.width ??= Math.ceil(g.measureText(p.str).width);
          const width = Math.min(p.width, Math.max(1, this.w - 104));
          g.fillStyle = '#030b1b';
          g.fillRect(cx - width / 2 - 6, 10, width + 12, 20);
          g.fillStyle = p.color;
          g.fillText(p.str, cx, 20, width);
          continue;
        }
        if (canSprite) {
          // Bake strokeText + fillText once per pop at constant p.size so animated pops blit via drawImage
          let sp = p._sp;
          if (!sp) {
            const sc = Math.min(2, this.dpr || 1);
            const pad = 8;
            g.font = `${p.size}px ${FONT_DISPLAY}`;
            const tw = Math.ceil(g.measureText(p.str).width);
            const lw = tw + pad * 2;
            const lh = Math.ceil(p.size * 1.35) + pad * 2;
            const c = document.createElement('canvas');
            c.width = Math.max(2, Math.ceil(lw * sc));
            c.height = Math.max(2, Math.ceil(lh * sc));
            const cg = c.getContext('2d');
            cg.setTransform(sc, 0, 0, sc, 0, 0);
            cg.textAlign = 'center';
            cg.textBaseline = 'middle';
            cg.font = `${p.size}px ${FONT_DISPLAY}`;
            cg.lineWidth = 4;
            cg.lineJoin = 'round';
            cg.strokeStyle = '#0b0717';
            cg.strokeText(p.str, lw / 2, lh / 2);
            cg.fillStyle = p.color;
            cg.fillText(p.str, lw / 2, lh / 2);
            sp = p._sp = { c, w: lw, h: lh };
          }
          g.save();
          g.translate(p.x, p.y - (this.reduceMotion ? 0 : age * 34));
          if (p.rot) g.rotate(p.rot);
          g.scale(s, s);
          g.drawImage(sp.c, -sp.w / 2, -sp.h / 2, sp.w, sp.h);
          g.restore();
        } else {
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.save();
          g.translate(p.x, p.y - (this.reduceMotion ? 0 : age * 34));
          if (p.rot) g.rotate(p.rot);
          g.scale(s, s);
          g.font = `${p.size}px ${FONT_DISPLAY}`;
          g.lineWidth = 4;
          g.lineJoin = 'round';
          g.strokeStyle = '#0b0717';
          g.strokeText(p.str, 0, 0);
          g.fillStyle = p.color;
          g.fillText(p.str, 0, 0);
          g.restore();
        }
      }
      g.restore();
    }
  }

  // ── idle: charge ────────────────────────────────────────────────────
  setDraft({ power, mult, combo }) {
    const I = this.idle;
    // The multiplier drains every frame. Only an increase needs to bypass the idle cap.
    if (this.scene === 'idle' && (power > I.power || mult > I.mult || combo > I.combo)) this.drawNow = true;
    Object.assign(I, { power, mult, combo });
  }

  kick(intensity, crit, key) {
    this.drawNow = true;
    // during a raid every keystroke is thrown at the boss (in party mode: at a working lane's monster)
    if (this.raidAlive()) this.typeAttack(key, crit);
    else if (this.pmFighting()) this.pmType(key, crit);
    else if (this.scene === 'swarm' && this.swarmBoard) this.swarmBoard.typeAttack(key, crit);
    const I = this.idle;
    I.kick = Math.min(1.6, I.kick + 0.1 + intensity * 0.25 + (crit ? 0.6 : 0));
    if (this.scene === 'idle') {
      const cx = this.w / 2;
      const cy = this.h * 0.5;
      this.spawn(cx, cy, crit ? 24 : 3, { colors: crit ? [C.lemon, '#fff'] : [C.pink, C.cyan, C.grape], speed: crit ? 320 : 150, g: 60, life: 0.6 });
    }
    if (this.scene === 'clear' && this.res && this.t - this.res.born > 1.0) this.request('idle');
  }

  // stage a full-screen celebration (celebrate.js) at an arena-local point
  // a banner, bursts over the page and a sound at the arena (celebrate.js celebrate). Not while the DIFF panel covers the
  // arena: they were drawn over the diff being read (the Cr it pays still comes: loot)
  celebrate(level, title, opts = {}) {
    if (!this.onCelebrate || this.covered) return;
    const r = this.c.getBoundingClientRect();
    this.onCelebrate(level, title, { ...opts, x: opts.x != null ? r.left + opts.x : undefined, y: opts.y != null ? r.top + opts.y : undefined });
  }

  loot(amount, x, y, count = 6, color = C.lemon) {
    if (this.onLoot && amount > 0) this.onLoot({ amount, x, y, count, color });
  }

  // The selected table covers the work scene without changing its timeline.
  // A real approval takes the controls until it is answered or dismissed.
  get showingTable() {
    return !!this.cz && !(this.enc?.state === 'wait' && !this.enc.auto);
  }

  // ── what a tap (click) does ─────────────────────────────────────────
  // locale keys for the scene on screen: tap = one tap, hold = a long press (null: a long press does
  // nothing more). Matches click() / clickXxx below and the rapid repeat in frame().
  tapHint() {
    const strike = { tap: 'arena.tap.strike', hold: null }; // every scene pays: a plain strike where nothing else is
    if (this.showingTable && this.hintOver) return this.hintOver;
    switch (this.scene) {
      case 'prefill':
        return { tap: this.prefillWall() ? 'arena.tap.prefill' : 'arena.tap.prefillDone', hold: 'arena.tap.rapid' };
      case 'think':
        return { tap: this.th && this.th.nodes.length ? 'arena.tap.think' : 'arena.tap.thinkCore', hold: null };
      case 'write':
        return { tap: 'arena.tap.write', hold: null };
      case 'tool':
        return this.focusCast() ? { tap: 'arena.tap.tool', hold: null } : strike;
      case 'workflow':
        return this.raidAlive() ? { tap: 'arena.tap.raid', hold: 'arena.tap.rush' } : strike;
      case 'party': {
        const P = this.pm;
        if (!P) return strike;
        if (P.stage === 'gate' || (P.stage === 'deal' && P.gateWanted)) return { tap: 'arena.tap.partyGate', hold: null };
        if (P.stage === 'plan' || P.stage === 'deal') return { tap: 'arena.tap.partyPlan', hold: null };
        if (this.pmFighting()) return { tap: 'arena.tap.partyField', hold: 'arena.tap.rush' };
        return strike;
      }
      case 'boss':
        return { tap: 'arena.tap.boss', hold: null };
      case 'swarm':
        return this.swarmBoard ? this.swarmBoard.tapHint() : strike;
      case 'lab':
        return this.labBoard ? this.labBoard.tapHint() : strike;
      default:
        return strike;
    }
  }

  // writes tapHint() into the line under the arena when it changes (a phone says TAP, a computer CLICK)
  syncTapHint(dt) {
    if (!this.tapEl) return;
    this.tapT -= dt;
    if (this.tapT > 0) return;
    this.tapT = 0.2;
    const h = this.tapHint();
    const touch = this.touch;
    const key = `${touch}|${h.tap}|${h.hold}`;
    if (key === this.tapShown) return;
    this.tapShown = key;
    const el = this.tapEl;
    el.textContent = '';
    const item = (label, text) => {
      const s = document.createElement('span');
      s.className = 'at-item';
      const b = document.createElement('b');
      b.textContent = label;
      s.append(b, document.createTextNode(text));
      el.appendChild(s);
    };
    item(t(touch ? 'arena.tap.tapLabel' : 'arena.tap.clickLabel'), t(h.tap));
    if (h.hold) item(t('arena.tap.holdLabel'), t(h.hold));
    // a short highlight when it changes (style.css; none with reduced motion): taken off now and put back on the next
    // frame, which starts it again (reading offsetWidth to restart it laid the page out at every scene change)
    el.classList.remove('changed');
    requestAnimationFrame(() => el.classList.add('changed'));
  }

  // ── input ───────────────────────────────────────────────────────────
  click(e, repeat = false, star = null) {
    this.sfx.init();
    this.drawNow = true; // the tap shows on the next frame, even on a calm screen
    if (this.t - this.lastTapAt > 0.35) this.quickUntil = this.t + 0.15;
    this.lastTapAt = this.t;
    const r = this.c.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (!repeat) {
      this.hold = { x, y, cx: e.clientX, cy: e.clientY, t: 0.2 };
      try {
        if (e.pointerId != null) this.c.setPointerCapture(e.pointerId);
      } catch {
        /* capture is best effort */
      }
    }
    const crit = Math.random() < this.econ.effect('crit');
    // each scene does its own part of the hit and says what it is worth: { base, mult?, at?, fx? }, or null when
    // the hit is a thrown weapon that pays when it lands (RAID, the party field)
    let hit;
    switch (this.scene) {
      case 'prefill':
        hit = { base: this.clickPrefill(x, y, crit) };
        break;
      case 'think':
        hit = this.clickThink(x, y, star);
        break;
      case 'write':
        hit = { base: this.clickWrite(x, y) };
        break;
      case 'tool':
        hit = this.clickTool(x, y);
        break;
      case 'workflow':
        hit = this.clickWorkflow(x, y, crit, repeat);
        break;
      case 'party':
        hit = this.pmClick(x, y, crit, repeat);
        break;
      case 'swarm':
        hit = this.swarmBoard ? this.swarmBoard.click(x, y, crit, repeat) : repeat ? null : { base: this.tapBase() };
        break;
      case 'lab':
        hit = this.labBoard ? this.labBoard.click(x, y, crit, repeat) : repeat ? null : { base: this.tapBase() };
        break;
      default:
        if (repeat) return;
        hit = this.clickGeneric(x, y);
    }
    if (!hit) return;
    const { amount, stage } = this.tapStrike(x, y, crit, hit.base, hit);
    if (this.onReward) {
      const r = this.c.getBoundingClientRect();
      const at = hit.at || { x, y };
      this.onReward(amount, r.left + at.x, r.top + at.y, crit, stage);
    }
  }

  // what a plain tap is worth before the TAP RUSH multiplier (2, so every step shows: 2 → 3 → 4 → 6 → 8 → 12),
  // times Token Dividend and the SHOP's Tap Power
  tapBase() {
    return Math.ceil(2 * this.econ.effect('dividend') * this.econ.effect('tap'));
  }

  // a scene with no tap game of its own (IDLE, RESULT, a BOSS waiting, the party's JUDGEMENT …): a plain strike.
  // The idle crystal is knocked by it
  clickGeneric() {
    if (this.scene === 'idle') this.idle.kick = Math.min(1.6, this.idle.kick + 0.5);
    return { base: this.tapBase() };
  }

  // A glass joins the same rush at pickup, but pays independently at impact.
  countRush() {
    const R = this.rush;
    R.n = this.t - R.at <= RUSH_WINDOW ? R.n + 1 : 1;
    R.at = this.t;
    R.best = Math.max(R.best, R.n);
    const previous = R.stage;
    R.stage = rushStage(R.n);
    return R.stage > previous;
  }

  announceRush(x, y) {
    const { stage: s, n } = this.rush;
    const st = RUSH[s];
    this.celebrate(s, `${st.name}!`, { sub: `×${st.mult} Cr · ${t('arena.rush.hits', { n })}`, color: stepColor(s, this.t), rainbow: s >= 5, x, y, kind: s % 2 ? 'special' : 'money', drink: { rush: s } });
  }

  // TAP RUSH: the shared part of every tap. Counts the rush, pays base × step multiplier × (5 on a crit), and gives
  // the hit its weight by step: hit-stop, a shake that knocks the screen back from the finger, an impact flash
  // (its shape never the same twice in a row), rings, sparks, coins, a number that grows with the rush, and a
  // layered sound with coins that climb in pitch. A new step is a celebrate() of that level. With reduced motion
  // only the number, the sound and the rush counter stay.
  // opts.at: where the number goes (the SKILL CAST needle); opts.fx 'light': the scene made the big hit itself;
  // opts.mult: the scene's own multiplier (the CAST CHAIN)
  tapStrike(x, y, crit, base = 1, { at = null, fx = 'full', mult = 1 } = {}) {
    const R = this.rush;
    const up = this.countRush();
    const s = R.stage;
    const st = RUSH[s];
    const amount = Math.max(1, Math.round(Math.max(1, base) * st.mult * mult * (crit ? 5 : 1)));
    const col = crit ? C.lemon : stepColor(s, this.t);
    const light = fx === 'light';
    let voice = Math.floor(Math.random() * 3);
    if (voice === R.lastVoice) voice = (voice + 1) % 3;
    R.lastVoice = voice;
    this.sfx.tapHit({ n: R.n, stage: s, crit, light, voice });
    if (!this.reduceMotion) {
      this.hitstopReq(crit ? 0.075 : (light ? 0.012 : 0.022) + s * 0.009);
      this.shake = Math.max(this.shake, crit ? 11 : (light ? 1.5 : 2.5) + s * 1.6);
      // the screen is knocked back, away from where the finger landed
      const dx = x - this.w / 2;
      const dy = y - this.h / 2;
      const d = Math.hypot(dx, dy) || 1;
      const push = (crit ? 12 : 3 + s * 1.8) * (light ? 0.5 : 1);
      this.recoil.x = clamp(this.recoil.x - (dx / d) * push, -24, 24);
      this.recoil.y = clamp(this.recoil.y - (dy / d) * push, -24, 24);
      this.flashAll = Math.max(this.flashAll, crit ? 0.2 : 0.03 + s * 0.025);
      let shape = Math.floor(Math.random() * 3);
      if (shape === R.lastShape) shape = (shape + 1) % 3;
      R.lastShape = shape;
      this.impact(x, y, s, crit, shape, s || crit ? col : C.cyan);
      if (up || crit || !this.saveFrames) this.ring(x, y, crit ? 96 : 28 + s * 12, col, 0.28, 2 + s);
      this.spawn(x, y, crit ? 24 : 6 + s * 4, { colors: [col, '#fff', C.lemon], speed: 240 + s * 50 + (crit ? 200 : 0), g: 300, life: 0.38 });
      this.spawn(x, y, crit ? 9 : 2 + s, { colors: ['#ffd23f', '#fff3a8', '#e09f1c'], kind: 'coin', speed: 320 + s * 30, g: 900, life: 0.9, angle: -Math.PI / 2, spread: 1.6 });
    }
    // the number grows with the rush (and a crit): a long rush reads as a big one
    const p = at || { x, y };
    const size = Math.round((17 + s * 3 + Math.min(5, R.n * 0.12)) * (crit ? 1.3 : 1));
    const pad = Math.min(this.w / 2, size * (crit ? 3 : 1.4));
    this.pop(clamp(p.x, pad, this.w - pad), Math.max(size, p.y - 22), `+${fmt(amount)}${crit ? ' CRIT!' : ''}`, col, size, this.reduceMotion ? 0 : (Math.random() - 0.5) * 0.2, true);
    if (up) {
      // a new step: the slot machine's bigger win, at its level (the kinds alternate, so it is not the same twice)
      this.announceRush(x, y);
      if (!this.reduceMotion) this.ring(this.w / 2, this.h / 2, Math.max(this.w, this.h) * 0.7, stepColor(s, this.t), 0.6, 6);
    }
    return { amount, stage: s };
  }

  // the rush counter: the taps in a row, the multiplier, and a bar for the time left to keep it going
  drawRush(g) {
    const R = this.rush;
    if (R.n < 3 || this.t - R.at > RUSH_WINDOW) return;
    if (this.scene === 'workflow' || (this.scene === 'party' && this.pmFighting())) return; // RAID counts its own hits
    if (this.scene === 'swarm' && this.swarmBoard) return; // the Swarm board shows it top right (its core is in the middle)
    const s = R.stage;
    const left = 1 - (this.t - R.at) / RUSH_WINDOW;
    const col = stepColor(s, this.t);
    const cx = this.w / 2;
    const y = this.scene === 'lab' ? Math.max(88, this.h * 0.28) : this.idleTop ? this.idleTop + 30 : Math.min(58, this.h * 0.24);
    const beat = this.reduceMotion ? 0 : Math.max(0, 1 - (this.t - R.at) / 0.15);
    const bw = Math.min(this.w - 50, 148 + s * 14);
    const next = RUSH[s + 1];
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.fillStyle = 'rgba(4,9,21,0.9)';
    g.fillRect(cx - bw / 2 - 4, y - 25, bw + 8, next ? 51 : 37);
    // A new pair of fins lights up at each multiplier. The thin bar is the remaining rush time.
    g.fillStyle = col;
    for (let i = 0; i <= s; i++) {
      const dx = bw / 2 + 6 + i * 5;
      const len = 19 - i * 3 + 5 * beat;
      g.fillRect(cx - dx - 3, y - 10 - len / 2, 3, len);
      g.fillRect(cx + dx, y - 10 - len / 2, 3, len);
    }
    g.font = `${Math.round(18 + s * 1.5 + beat * 3)}px ${FONT_DISPLAY}`;
    const label = `${t('arena.rush.hits', { n: R.n })}${RUSH[s].mult > 1 ? `  ×${RUSH[s].mult}` : ''}`;
    g.fillText(label, cx, y, bw);
    g.fillStyle = '#343457';
    g.fillRect(cx - bw / 2, y + 5, bw, 4);
    g.fillStyle = col;
    g.fillRect(cx - bw / 2, y + 5, bw * left, 4);
    g.fillStyle = C.ink;
    if (next) {
      g.font = `11px ${FONT_DISPLAY}`;
      g.fillText(`NEXT ${next.name} ×${next.mult} · ${next.at - R.n}`, cx, y + 22, bw);
    }
    g.restore();
  }

  impact(x, y, s, crit, shape, color) {
    if (!this.isDrawing() || this.reduceMotion || this.density < 0.3) return;
    this.impacts.push({ x, y, born: this.t, s, crit, shape, color });
    if (this.impacts.length > (this.saveFrames ? 3 : 8)) this.impacts.shift();
  }

  // A cut opens across the contact point, then two arcs peel away. A heavy hit crosses the first cut.
  drawImpacts(g) {
    for (let i = this.impacts.length - 1; i >= 0; i--) {
      const it = this.impacts[i];
      const k = (this.t - it.born) / (it.crit ? 0.28 : 0.2);
      if (k >= 1 || this.reduceMotion) {
        this.impacts.splice(i, 1);
        continue;
      }
      const reach = (it.crit ? 74 : 38 + it.s * 7) * (0.45 + 0.65 * ease(k));
      const fade = 1 - k;
      g.save();
      g.translate(it.x, it.y);
      g.rotate(it.shape === 0 ? -0.56 : it.shape === 1 ? 0.62 : -0.14);
      g.globalAlpha = fade * (this.lowFlash ? 0.55 : 1);
      glint(g, 0, 0, reach, reach * 0.58 * fade, it.color);
      glint(g, 0, 0, reach * 0.85, reach * 0.28 * fade, C.ink);
      if (it.crit || it.s >= 3) {
        g.rotate(1.1);
        glint(g, 0, 0, reach * 0.68, reach * 0.2 * fade, it.color);
      }
      if (this.density >= 1) {
        const r = reach * (0.27 + k * 0.45);
        g.strokeStyle = it.color;
        g.lineWidth = (3 + it.s) * fade;
        g.beginPath();
        for (let j = 0; j < 2; j++) {
          const a = k * 2 + j * Math.PI;
          g.moveTo(Math.cos(a) * r, Math.sin(a) * r);
          g.arc(0, 0, r, a, a + 1.9 * fade);
        }
        g.stroke();
      }
      g.restore();
    }
  }

  // ── frame ───────────────────────────────────────────────────────────
  frame(dt) {
    this.t += dt;
    const hold = this.holdScene();
    if (this.queued && this.t >= this.lockUntil && !(hold && this.queued !== hold && this.queued !== 'clear') && !this.theaterKeeps(this.queued)) this.setScene(this.queued);
    // the theater reclaims the stage while results are waiting to be shown, so another scene
    // (prefill / thinking / text) can never strand finished tool cards. A raid or a pending
    // approval keeps the stage; whatever was requested meanwhile plays after the theater.
    if (this.scene !== 'tool' && this.scene !== 'boss' && this.t >= this.lockUntil && !this.holdScene() && this.theaterBusy()) {
      const back = this.queued || (this.scene !== 'idle' ? this.scene : null);
      this.setScene('tool');
      this.queued = back;
    }

    // hit-stop: freeze the fight for a few frames on heavy impacts
    const simDt = this.hitstop > 0 ? 0 : dt;
    this.hitstop = Math.max(0, this.hitstop - dt);
    this.flashAll = Math.max(0, this.flashAll - dt * 4);

    // holding the mouse = rapid repeat
    if (this.hold && (this.scene === 'workflow' || this.scene === 'prefill' || (this.scene === 'party' && this.pmFighting()) || (this.scene === 'swarm' && this.swarmBoard))) {
      this.hold.t -= dt;
      if (this.hold.t <= 0) {
        this.hold.t = this.scene === 'prefill' ? 0.11 : 0.085;
        this.click({ clientX: this.hold.cx, clientY: this.hold.cy }, true);
      }
    }

    const visible = this.isDrawing();
    // A live counter needs the same target simulation (minions, runes,
    // orbs, allies) even though it never asks us to paint the 2D canvas.
    const interactive = !this.showingTable && (visible || (this.tapVisible && !this.hidden && !this.covered && !this.paused));
    const I = this.idle;
    if (I.kick) I.kick = I.kick < 0.001 ? 0 : I.kick * Math.pow(0.08, dt);
    if (visible && this.scene === 'idle' && !this.cz && !this.reduceMotion) I.spin += dt * (0.6 + I.kick * 4);
    if (this.pf && (!this.pf.done || !this.pf.allBroken || this.pf.drillX <= this.w + 200)) this.updatePrefill(dt);
    if (this.th) this.updateThink(dt);
    if (this.wr) this.updateWrite(dt);
    if (this.wf) {
      if (interactive) {
        this.wfBgAcc = 0;
        this.updateRaid(simDt);
      } else {
        // off screen: throttle solo RAID updates (~250ms) and skip visual-only attacks/minions/trails
        this.wfBgAcc += simDt;
        if (this.wfBgAcc >= 0.25) {
          const stepDt = this.wfBgAcc;
          this.wfBgAcc = 0;
          this.updateRaid(stepDt, { background: true });
        }
      }
    }
    if (this.pm) {
      if (interactive) {
        this.pmBgAcc = 0;
        this.pmUpdate(simDt);
      } else {
        // off screen: throttle party RAID updates (~250ms, ~100ms during dealing/finale/stamps) and skip visual-only FX
        this.pmBgAcc += simDt;
        const P = this.pm;
        const fast = !!(P.finale || P.tally || (P.finalBoss && P.finalBoss.active) || P.deck.length || P.marchWanted || P.gateWanted || P.stampQ.length || P.sparkQ.length);
        const bgStep = fast ? 0.1 : 0.25;
        if (this.pmBgAcc >= bgStep) {
          const stepDt = this.pmBgAcc;
          this.pmBgAcc = 0;
          this.pmUpdate(stepDt, { background: true });
        }
      }
    }
    if (this.swarmBoard) {
      if (interactive) {
        this.swarmBgAcc = 0;
        this.swarmBoard.update(simDt);
      } else {
        // off screen: throttle Swarm board updates (~250ms, ~100ms during finale) and skip visual-only combat/waves
        this.swarmBgAcc += simDt;
        const bgStep = this.swarmBoard.finale ? 0.1 : 0.25;
        if (this.swarmBgAcc >= bgStep) {
          const stepDt = this.swarmBgAcc;
          this.swarmBgAcc = 0;
          this.swarmBoard.update(stepDt, { background: true });
        }
      }
    }
    if (this.labBoard) {
      if (interactive) {
        this.labBgAcc = 0;
        this.labBoard.update(simDt);
      } else {
        this.labBgAcc += simDt;
        const bgStep = this.labBoard.finale ? 0.1 : 0.25;
        if (this.labBgAcc >= bgStep) {
          const stepDt = this.labBgAcc;
          this.labBgAcc = 0;
          this.labBoard.update(stepDt, { background: true });
        }
      }
    }
    if (this.enc) this.updateEncounter(dt);
    this.updateTools(dt);
    if (this.spells.length) this.updateSpells(simDt);
    this.updateWait();
    this.updateClear();

    // Discard only cosmetic effects. Spells, hits, payouts and audio above still run on the simulation clock.
    if (!visible) {
      if (this.live.moving) this.live.rest();
      if (this.parts.length || this.pops.length || this.rings.length || this.impacts.length) {
        this.parts.length = this.pops.length = this.rings.length = this.impacts.length = 0;
      }
      this.fadeUnseen(dt);
      this.partsDt = this.sinceDraw = this.tapT = 0;
      return;
    }
    if (this.parts.length) this.partsDt += simDt;
    this.sinceDraw += dt;
    const tier = typeof document !== 'undefined' ? Number(document.documentElement.dataset.tier || 0) : 0;
    const screenT = this.t * (this.lowFlash ? 0.25 : 1);
    const step = this.targetStep();
    if (!this.drawNow && step > 0 && this.sinceDraw < step) {
      // Keep a palette change immediate. On a phone the moving rainbow can reuse the canvas cadence too.
      if (this.screen.ok && (tier !== this.screen.stage || (tier >= 5 && !this.saveFrames))) {
        this.screen.render(tier, screenT, { dpr: this.dpr, fresh: false });
      }
      return;
    }
    this.syncTapHint(this.sinceDraw);
    // A tap on a quiet scene starts its recoil on this frame.
    const ddt = this.drawNow ? dt : this.sinceDraw;
    this.sinceDraw = 0;
    this.drawNow = false;
    if (this.parts.length) this.updateParts(this.partsDt);
    this.partsDt = 0;

    const g = this.g;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.sea.backdrop(g, this.w, this.h, this.t, {
      intensity: this.scene === 'idle' && !this.cz ? 1 : 0.55, lite: this.saveFrames,
    });
    // Paint below game targets, TAP RUSH and the shield. LIVE never changes the scene.
    this.live.paint(this, g);

    g.save();
    const steady = this.reduceMotion || this.lowFlash || this.density < 0.3;
    if (this.shake > 0.3) {
      if (!steady) g.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
      this.shake *= Math.pow(0.002, ddt);
    }
    // a tap knocks the screen back from the finger; it springs back in about a tenth of a second
    if (Math.abs(this.recoil.x) + Math.abs(this.recoil.y) > 0.2) {
      if (!steady) g.translate(this.recoil.x, this.recoil.y);
      const k = Math.pow(0.0005, ddt);
      this.recoil.x *= k;
      this.recoil.y *= k;
    }
    g.textBaseline = 'alphabetic';
    const table = this.showingTable;
    switch (table ? 'casino' : this.scene) {
      case 'casino':
        this.drawCasino(g);
        break;
      case 'idle':
        if (!this.live.stage) this.drawIdle(g);
        break;
      case 'prefill':
        this.drawPrefill(g);
        break;
      case 'think':
        this.drawThink(g);
        break;
      case 'write':
        this.drawWrite(g);
        break;
      case 'tool':
        this.drawTools(g);
        break;
      case 'workflow':
        this.drawWorkflow(g);
        break;
      case 'clear':
        if (!this.live.stage) this.drawClear(g);
        break;
      case 'boss':
        this.drawEncounter(g);
        break;
      case 'party':
        this.drawParty(g);
        break;
      case 'swarm':
        if (this.swarmBoard) this.swarmBoard.draw(g);
        break;
      case 'lab':
        if (this.labBoard) this.labBoard.draw(g);
        break;
      default:
        break;
    }
    if (!table && this.waitShown()) this.drawWait(g);
    if (!table && this.spells.length) this.drawSpells(g);
    if (table) this.pops.length = this.rings.length = this.impacts.length = 0;
    this.drawParts(g);
    if (!table) {
      this.drawRush(g);
      if (this.scene === 'party') this.drawPartyTop(g);
      if (this.scene === 'swarm' && this.swarmBoard) this.swarmBoard.drawTop(g);
      if (this.scene === 'lab' && this.labBoard) this.labBoard.drawTop(g);
    }
    this.drawShield(g); // over every scene: a kernel refusal can come at any time
    g.restore();

    if (!table && this.flashAll > 0 && !this.reduceMotion && this.density >= 0.3) {
      g.fillStyle = `rgba(255,255,255,${this.lowFlash ? Math.min(0.045, this.flashAll) : this.flashAll})`;
      g.fillRect(0, 0, this.w, this.h);
    }

    if (table || this.reduceMotion || this.density < 0.3) this.wipe = 0;
    if (this.wipe > 0) {
      const info = this.scene === 'party' && this.pm ? this.pmInfo() : SCENES[this.scene];
      const k = 1 - this.wipe;
      g.save();
      g.globalAlpha = this.wipe * (this.lowFlash ? 0.04 : 0.22);
      g.fillStyle = info.color;
      g.fillRect(0, 0, this.w, this.h);
      g.globalAlpha = this.wipe * (this.lowFlash ? 0.1 : 0.55);
      const x = k * (this.w + 160) - 80;
      g.beginPath();
      g.moveTo(x - 40, 0);
      g.lineTo(x + 30, 0);
      g.lineTo(x - 10, this.h);
      g.lineTo(x - 80, this.h);
      g.closePath();
      g.fill();
      g.restore();
      this.wipe = Math.max(0, this.wipe - ddt * 3.5);
    }
    if (this.screen.ok) this.screen.render(tier, screenT, { dpr: this.dpr, fresh: true });
  }

  // while the arena is not drawn, what the drawing runs down still runs down by the time (the scene wipe, the
  // shake, the recoil), so coming back shows the present instead of replaying them.
  fadeUnseen(dt) {
    this.wipe = Math.max(0, this.wipe - dt * 3.5);
    if (this.shake > 0.3) this.shake *= Math.pow(0.002, dt);
    if (Math.abs(this.recoil.x) + Math.abs(this.recoil.y) > 0.2) {
      const k = Math.pow(0.0005, dt);
      this.recoil.x *= k;
      this.recoil.y *= k;
    }
  }

  get saveFrames() {
    return this.touchDraw || this.density < 1 || this.reduceMotion;
  }

  // Rates only affect painting and uploads. In particular the needle, waits and hit-stop still tick every frame.
  targetStep() {
    const cap = this.fpsCap > 0 ? Math.max(0, 1 / this.fpsCap - 0.004) : 0;
    const save = this.saveFrames;
    if (!this.everyFrame()) {
      if (this.live.moving && !this.reduceMotion && this.density >= 0.3) {
        if (this.density < 1 || (this.touchDraw && this.scrollBusyUntil > performance.now())) return Math.max(CALM_STEP, cap);
        return Math.max(1 / (this.touchDraw ? 15 : 20) - 0.004, cap);
      }
      const settled = this.t - this.calmSince >= 6 || this.quiet >= 10;
      // Hold the picture longer after the entrance. Keep the clock and the waiting indicator alive.
      if (save && settled) return Math.max(1 / (this.reduceMotion ? 2 : 5) - 0.004, cap);
      return Math.max(CALM_STEP, cap);
    }
    this.calmSince = this.t;
    if (this.touchDraw && !this.hold && this.scrollBusyUntil > performance.now()) return Math.max(CALM_STEP, cap);
    if (this.showingTable) return cap;

    // A first strike gets a short full-speed response. Further taps always force their own next frame.
    const active = save ? Math.max(1 / 30 - 0.004, cap) : cap;
    if (this.t < this.quickUntil && !this.reduceMotion && this.density >= 1) return cap;
    if (this.wipe > 0 || this.flashAll > 0 || this.hitstop > 0 || this.hold || this.shieldFx ||
        Math.abs(this.recoil.x) + Math.abs(this.recoil.y) > 0.2 || this.impacts.length) return active;
    if (this.touchDraw && this.t - this.lastTapAt > 0.45 && (this.scene === 'swarm' || this.scene === 'lab' || this.scene === 'party' || this.scene === 'workflow')) {
      return Math.max(1 / 24 - 0.004, cap);
    }
    if (this.shake > 0.3 || this.pops.length || this.spells.length || this.idle.kick > 0.02 ||
        (this.rush.n >= 3 && this.t - this.rush.at <= RUSH_WINDOW)) return active;

    if (this.scene === 'think' && this.thinkBlind && !this.parts.length && this.th.spin < 0.05 &&
        !this.th.nodes.length && !this.th.words.length && this.th.coreHit <= 0.01) {
      return Math.max(save && this.t - this.th.startedAt >= 10 ? CALM_STEP : 1 / 30 - 0.004, cap);
    }
    if (this.scene === 'boss' && this.enc?.state === 'wait') {
      if (save && this.t - this.enc.born >= 10) return Math.max(1 / 15 - 0.004, cap);
      if (!this.enc.beatAt || this.t - this.enc.beatAt > 0.36) return Math.max(1 / 30 - 0.004, cap);
    }
    return active;
  }

  hasActiveFx() {
    if (this.wipe > 0 || this.flashAll > 0 || this.hitstop > 0 || this.shake > 0.3 || this.hold || this.shieldFx) return true;
    if (Math.abs(this.recoil.x) + Math.abs(this.recoil.y) > 0.2) return true;
    if (this.parts.length || this.rings.length || this.pops.length || this.impacts.length || this.spells.length) return true;
    if (this.idle.kick > 0.02) return true;
    if (this.rush.n >= 3 && this.t - this.rush.at <= RUSH_WINDOW) return true;
    return false;
  }

  // IDLE, settled RESULT and the WAITING box use calm pacing when no effect is running.
  everyFrame() {
    if (this.showingTable || this.hasActiveFx()) return true;
    if (this.scene === 'idle') return false;
    if (this.scene === 'clear') return !this.res || this.t - this.res.born < CLEAR_INTRO;
    return !this.waitShown();
  }
}
mixin(Arena, ArenaIdle, ArenaPrefill, ArenaThink, ArenaWrite, ArenaCards, ArenaSpells, ArenaSolo, ArenaParty, ArenaPartyFight, ArenaBoss, ArenaStage, ArenaActors, ArenaPartyDraw, ArenaPartyFx, ArenaPartyWaves);
