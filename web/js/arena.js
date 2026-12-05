import { C, FONT_DISPLAY, FONT_MONO, fmt } from './theme.js';
import { Armory } from './weapons.js';
// arena-cards.js uses theater.js; importing it here too lets the browser find it one import step earlier (Issue #8)
import './theater.js';
import { t } from './i18n.js';
import { typeLabel } from './orch.js';
import { RANK_COLORS } from './radar.js';
import { drawIcon, plain, equipGlyph, isKrakenEquip } from './icons.js';
import { DeepSea } from './deepsea.js';
import { Screen } from './screen.js';
import { Sprite } from './sprites.js';
import { loadSponsors } from './sponsors.js';
// the scenes in files of their own (Issue #8): their methods are added to Arena at the end of this file (mixin)
import { mixin } from './mixin.js';
import { ArenaThink } from './arena-think.js';
import { ArenaPrefill } from './arena-prefill.js';
import { ArenaWrite } from './arena-write.js';
import { ArenaIdle } from './arena-idle.js';
import { ArenaCards } from './arena-cards.js';
import { ArenaSpells } from './arena-spells.js';
import { ArenaSolo } from './arena-solo.js';
import { ArenaParty } from './arena-party.js';
import { ArenaPartyFight } from './arena-party-fight.js';
// the constants and small drawing helpers live in arena-common.js (Issue #8); the names other files import from
// arena.js (scripts/simulate.js) are exported from here as before
import {
  SCENES, TAU, pick, clamp, ease, stepColor, roundRect, glyph, fitText, SHARE,
  back, glyphText, FINALE, STAGE_INFO, fmtK, TITAN_COLOR, FONT_BODY, BOSS_LOOK,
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
  constructor(canvas, { sfx, econ, onReward, onScene, onLoot, onCelebrate, onPartyClick }) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    // the world every scene stands on, and the old monitor every frame is shown through
    this.sea = new DeepSea();
    this.screen = new Screen(canvas);
    // heroes are drawn as characters (GUILD → CHARACTERS): each hero by the one cast for its model or
    // its provider, else the mascot (Yaseki Kujira); the knight is the fallback while none is loaded
    this.cast = { mascot: 'kujira', by: {} };
    // Guild Master sponsors' names for the RAID monsters (sponsors.js; empty: the monsters keep their own names)
    loadSponsors();
    this.sprites = new Map(); // character id → Sprite, or null (loading, or it has no arena sheet)
    if (typeof document !== 'undefined') this.loadHero('kujira');
    Object.assign(this, { sfx, econ, onReward, onScene, onLoot, onCelebrate, onPartyClick });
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
    this.idle = { power: 0, mult: 1, combo: 0, kick: 0, scroll: 0, spin: 0 };
    // TAP RUSH (tapStrike): the taps in a row, the impacts drawn on top, the screen knocked back from the finger
    this.rush = { n: 0, at: -9, stage: 0, best: 0, lastShape: -1, lastVoice: -1 };
    this.impacts = [];
    this.recoil = { x: 0, y: 0 };
    // waiting: seconds since the AI's last event while a turn runs and nothing waits on you (main.js: waiting())
    this.quiet = 0;
    this.wt = { n: 0, beatAt: -9 };
    // the comfort setting: the motion added for waits and long tools stops (the numbers and sounds stay)
    this.reduceMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // the line under the arena that says what a tap (click) does in this scene (syncTapHint)
    const tapPanel = typeof canvas.closest === 'function' ? canvas.closest('.arena-panel') : null;
    this.tapEl = tapPanel ? tapPanel.querySelector('.arena-tap') : null;
    this.tapShown = '';
    this.tapT = 0;
    // drawing: the seconds since the last drawn frame, and a request to draw on the next one (a tap, a resize)
    this.sinceDraw = 0;
    this.drawNow = true;
    this.resetTurn();
    this.resize();
    // a resize clears the canvas: paint the current frame again right away (a background or
    // headless tab may not get an animation frame for a while)
    new ResizeObserver(() => {
      this.resize();
      if (this.t > 0) this.frame(0);
    }).observe(canvas);
    // on screen or not: while no part of the arena is inside the window (a phone's LOG or MENU page, scrolled
    // away, hidden), nothing is drawn or sent to the GPU; the updates (timers, sounds, Cr) go on. An open modal
    // does not count: its backdrop is see-through, so the arena behind it stays visible and keeps being drawn.
    this.seen = true;
    this.covered = false; // the DIFF panel is in its place (setCovered)
    if (typeof IntersectionObserver === 'function') {
      new IntersectionObserver((entries) => this.setSeen(entries[entries.length - 1].isIntersecting)).observe(canvas);
    }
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
    if (this.scene === 'party') this.setScene('idle');
  }

  // a phone (mobile.js sets html.is-mobile): taps instead of clicks, no wheel or keys
  get touch() {
    return typeof document !== 'undefined' && document.documentElement.classList.contains('is-mobile');
  }

  resize() {
    const r = this.c.getBoundingClientRect();
    // a phone (also held sideways, in the wide layout: a finger is its pointer) draws one canvas pixel per CSS px: every
    // drawn frame is copied whole to the monitor pass (screen.js), and at DPR 2 that was 4 times the pixels (728×569,
    // 1.66 MB a copy on a 390 px phone); the pass shows 2 px cells
    const finger = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    this.dpr = this.touch || finger ? 1 : Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(10, r.width);
    this.h = Math.max(10, r.height);
    this.c.width = Math.round(this.w * this.dpr);
    this.c.height = Math.round(this.h * this.dpr);
    this.drawNow = true; // a resize clears the canvas
  }

  // the arena came on screen or went off it. Coming back, the next frame draws the present picture.
  setSeen(on) {
    if (on && !this.seen) {
      this.drawNow = true;
      if (this.wf) this.wf.routeX = null; // the RAID's route marker starts where it is now, instead of gliding there
    }
    this.seen = on;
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

  // the scene that owns the stage right now: a party (orchestrator) turn, else a running raid.
  // Other scenes wait in the queue; only the result screen may cut in.
  holdScene() {
    if (this.pm && !this.pm.done) return 'party';
    if (this.raidActive) return 'workflow';
    return null;
  }

  request(scene) {
    if (scene === this.scene) {
      this.queued = null;
      return;
    }
    if (this.enc && this.enc.state === 'wait' && !this.enc.party && scene !== 'boss') {
      this.queued = scene;
      return;
    }
    const hold = this.holdScene();
    if (this.t < this.lockUntil || (hold && scene !== hold && scene !== 'clear')) {
      this.queued = scene;
      return;
    }
    this.setScene(scene);
  }

  setScene(scene) {
    this.queued = null;
    if (this.scene === scene) return;
    if (this.scene === 'think') this.sfx.humStop();
    if (scene === 'think') this.sfx.humStart();
    // a finished party leaves with the stage (the result screen takes over)
    if (this.pm && this.pm.done && scene !== 'party') this.pm = null;
    this.scene = scene;
    this.wipe = 1;
    if (this.onScene) this.onScene(scene, scene === 'party' && this.pm ? this.pmInfo() : SCENES[scene]);
  }

  // ── particles & pops ────────────────────────────────────────────────
  spawn(x, y, n, { colors = [C.pink, C.lemon], speed = 180, life = 0.7, size = 2.5, g = 400, kind = 'spark', angle = -Math.PI / 2, spread = TAU, w = 0, h = 0 } = {}) {
    n = Math.round(n * this.density);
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
    if (this.parts.length > 1100) this.parts.splice(0, this.parts.length - 1100);
  }

  pop(x, y, str, color = C.ink, size = 18, rot = 0) {
    this.pops.push({ x, y, str, color, size, rot, born: this.t, life: 1 });
    if (this.pops.length > 60) this.pops.shift();
  }

  updateParts(dt) {
    const floor = this.h - 18;
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.parts.splice(i, 1);
        continue;
      }
      p.vy += p.g * dt;
      p.vx *= 0.985;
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
    g.save();
    for (const p of this.parts) {
      const a = clamp(p.life / (p.max * 0.5), 0, 1);
      g.globalAlpha = a;
      if (p.kind === 'debris') {
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.rot);
        g.fillStyle = p.color;
        g.fillRect(-p.size, -p.size * 0.7, p.size * 2, p.size * 1.4);
        g.restore();
      } else if (p.kind === 'coin') {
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
      } else {
        g.globalCompositeOperation = 'lighter';
        g.strokeStyle = p.color;
        g.lineWidth = p.size;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(p.x, p.y);
        g.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03);
        g.stroke();
        g.globalCompositeOperation = 'source-over';
      }
    }
    g.restore();
    // shockwave rings
    g.save();
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      const k = (this.t - r.born) / r.life;
      if (k >= 1) {
        this.rings.splice(i, 1);
        continue;
      }
      g.globalAlpha = (1 - k) * 0.9;
      g.strokeStyle = r.color;
      g.lineWidth = r.width * (1 - k) + 0.5;
      g.beginPath();
      g.arc(r.x, r.y, 6 + r.r * (1 - Math.pow(1 - k, 3)), 0, TAU);
      g.stroke();
    }
    g.restore();
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const p = this.pops[i];
      const age = this.t - p.born;
      if (age > p.life) {
        this.pops.splice(i, 1);
        continue;
      }
      // pop in big, settle, drift up
      const s = age < 0.08 ? 0.4 + age * 13 : 1.45 - Math.min(0.45, (age - 0.08) * 3);
      g.globalAlpha = clamp((p.life - age) / 0.35, 0, 1);
      g.save();
      g.translate(p.x, p.y - age * 34);
      if (p.rot) g.rotate(p.rot);
      g.font = `${Math.round(p.size * s)}px ${FONT_DISPLAY}`;
      g.lineWidth = 4;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText(p.str, 0, 0);
      g.fillStyle = p.color;
      g.fillText(p.str, 0, 0);
      g.restore();
    }
    g.restore();
  }

  // ── idle: charge ────────────────────────────────────────────────────
  setDraft({ power, mult, combo }) {
    Object.assign(this.idle, { power, mult, combo });
  }

  kick(intensity, crit, key) {
    // during a raid every keystroke is thrown at the boss (in party mode: at a working lane's monster)
    if (this.raidAlive()) this.typeAttack(key, crit);
    else if (this.pmFighting()) this.pmType(key, crit);
    const I = this.idle;
    I.kick = Math.min(1.6, I.kick + 0.1 + intensity * 0.25 + (crit ? 0.6 : 0));
    if (this.scene === 'idle') {
      const cx = this.w / 2;
      const cy = this.h * 0.5;
      this.spawn(cx, cy, crit ? 24 : 3, { colors: crit ? [C.lemon, '#fff'] : [C.pink, C.cyan, C.grape], speed: crit ? 320 : 150, g: 60, life: 0.6 });
    }
    if (this.scene === 'clear' && this.res && this.t - this.res.born > 1.0) this.request('idle');
  }

  // stage a full-screen celebration (main.js) at an arena-local point
  // a banner, bursts over the page and a sound at the arena (main.js celebrate). Not while the DIFF panel covers the
  // arena: they were drawn over the diff being read (the Cr it pays still comes: loot)
  celebrate(level, title, opts = {}) {
    if (!this.onCelebrate || this.covered) return;
    const r = this.c.getBoundingClientRect();
    this.onCelebrate(level, title, { ...opts, x: opts.x != null ? r.left + opts.x : undefined, y: opts.y != null ? r.top + opts.y : undefined });
  }

  loot(amount, x, y, count = 6, color = C.lemon) {
    if (this.onLoot && amount > 0) this.onLoot({ amount, x, y, count, color });
  }

  // ── drawing ──
  drawParty(g) {
    const P = this.pm;
    if (!P) return;
    // the war table stays up until the party marches (a cancelled RAID ends on the table)
    const war = P.stage === 'plan' || P.stage === 'deal' || P.stage === 'gate' || !P.marched;
    if (war) {
      this.drawWarRoom(g);
      return;
    }
    this.drawField(g);
    // the table dissolves into the field: its cards fly over and become the monsters
    const k = clamp((this.t - P.marchAt) / 0.8, 0, 1);
    if (k < 1) {
      g.save();
      g.globalAlpha = 0.55 * (1 - ease(k));
      g.fillStyle = '#1e1236';
      g.fillRect(0, 0, this.w, this.h);
      g.restore();
    }
    const tb = this.pmTableSize || { cw: 60, ch: 78 };
    for (const L of this.pmLanes()) {
      const M = L.mon;
      if (!M || M.morphAt == null || L.cx == null) continue;
      const mk = (this.t - M.morphAt) / 0.45;
      if (mk < 0) {
        this.drawTaskCard(g, L, L.cx, L.cy, tb.cw, tb.ch, 1);
        continue;
      }
      if (mk >= 1) continue;
      const geo = this.pmGeo(L);
      const e = ease(mk);
      const x = L.cx + (geo.mx - L.cx) * e;
      const y = L.cy + (geo.mid - L.cy) * e - Math.sin(mk * Math.PI) * 30;
      const sc = 1 - 0.55 * e;
      this.drawTaskCard(g, L, x, y, tb.cw * sc, tb.ch * sc, Math.cos(mk * Math.PI * 0.5));
    }
  }

  drawWarRoom(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const t = this.t;
    // the war table: a warm glow and a holo map turning slowly
    const tg = g.createRadialGradient(W / 2, H * 0.62, 10, W / 2, H * 0.62, Math.max(W, H) * 0.75);
    tg.addColorStop(0, 'rgba(84,46,128,0.5)');
    tg.addColorStop(1, 'rgba(10,7,22,0)');
    g.fillStyle = tg;
    g.fillRect(0, 0, W, H);
    g.save();
    const cx = W / 2;
    const cy = H * 0.64;
    g.strokeStyle = C.grape;
    g.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      g.globalAlpha = 0.07 + 0.03 * Math.sin(t * 1.5 + i);
      g.beginPath();
      g.ellipse(cx, cy, W * 0.11 * i, H * 0.055 * i, 0, 0, TAU);
      g.stroke();
    }
    g.globalAlpha = 0.05;
    for (let i = 0; i < 12; i++) {
      const a = t * 0.08 + (i * TAU) / 12;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * W * 0.46, cy + Math.sin(a) * H * 0.23);
      g.stroke();
    }
    const sa = t * 0.9;
    g.globalAlpha = 0.14;
    g.strokeStyle = C.cyan;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(cx + Math.cos(sa) * W * 0.44, cy + Math.sin(sa) * H * 0.22);
    g.stroke();
    g.restore();
    this.drawCandle(g, W * 0.055, H - 16, clamp(H / 380, 0.6, 1.1), 0);
    this.drawCandle(g, W * 0.945, H - 16, clamp(H / 380, 0.6, 1.1), 1.7);
    // drifting runes
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const r of P.runes) {
      const age = t - r.born;
      g.globalAlpha = 0.5 * Math.min(1, age / 0.5) * clamp((r.life - age) / 0.8, 0, 1);
      g.fillStyle = r.color;
      g.font = `${Math.round(r.size)}px ${FONT_DISPLAY}`;
      g.save();
      g.translate(r.x, r.y);
      g.rotate(r.spin * age);
      g.fillText(r.ch, 0, 0);
      g.restore();
    }
    g.restore();
    // header
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.grape;
    g.fillText('WAR ROOM', 12, 22);
    const auth = [null, ['Ⅰ AUTO', C.mint], ['Ⅱ DRAFT', C.cyan], ['Ⅲ MANUAL', C.orange]][P.authority] || ['Ⅱ DRAFT', C.cyan];
    const ax = 12 + g.measureText('WAR ROOM').width + 10;
    g.font = `10px ${FONT_DISPLAY}`;
    g.fillStyle = auth[1];
    g.fillText(auth[0], ax, 21);
    if (P.isolation) {
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText(P.isolation === 'serial' ? 'SERIAL' : 'WORKTREE', ax, 33);
    }
    if (P.stage === 'plan') this.drawScroll(g);
    else this.drawTable(g);
    // the swept cards of a replan fly off the table
    for (let i = P.swept.length - 1; i >= 0; i--) {
      const s = P.swept[i];
      const k = (t - s.at) / 0.5;
      if (k >= 1) {
        P.swept.splice(i, 1);
        continue;
      }
      g.save();
      g.globalAlpha = 1 - k;
      this.drawTaskCard(g, s.L, s.x + (W / 2 - s.x) * ease(k), s.y - ease(k) * H * 0.5, s.w, s.h, 1 - k * 2);
      g.restore();
    }
  }

  drawCandle(g, x, y, s, off) {
    const t = this.t;
    const flick = 0.85 + 0.15 * Math.sin(t * 13 + off) * Math.sin(t * 7.3 + off * 2);
    g.save();
    const glow = g.createRadialGradient(x, y - 26 * s, 2, x, y - 26 * s, 60 * s);
    glow.addColorStop(0, `rgba(255,179,71,${0.28 * flick})`);
    glow.addColorStop(1, 'rgba(255,179,71,0)');
    g.fillStyle = glow;
    g.fillRect(x - 60 * s, y - 86 * s, 120 * s, 120 * s);
    g.fillStyle = '#efe0bd';
    g.fillRect(x - 3.5 * s, y - 18 * s, 7 * s, 18 * s);
    g.fillStyle = 'rgba(0,0,0,0.25)';
    g.fillRect(x + 1 * s, y - 18 * s, 2.5 * s, 18 * s);
    g.translate(x, y - 20 * s);
    g.scale(s * (0.9 + 0.1 * flick), s * flick);
    g.fillStyle = '#ffb347';
    g.beginPath();
    g.moveTo(0, -11);
    g.quadraticCurveTo(4.5, -3, 0, 1);
    g.quadraticCurveTo(-4.5, -3, 0, -11);
    g.fill();
    g.fillStyle = '#fff3a8';
    g.beginPath();
    g.moveTo(0, -6);
    g.quadraticCurveTo(2, -1.5, 0, 0.5);
    g.quadraticCurveTo(-2, -1.5, 0, -6);
    g.fill();
    g.restore();
  }

  // WAR ROOM · planning: the scroll, the quill, the plan crystal
  drawScroll(g) {
    const P = this.pm;
    const I = P.ink;
    const now = this.t;
    const S = this.pmScroll();
    g.save();
    g.fillStyle = 'rgba(26,17,48,0.92)';
    roundRect(g, S.x, S.y, S.w, S.h, 8);
    g.fill();
    g.strokeStyle = 'rgba(255,233,168,0.35)';
    g.lineWidth = 1.5;
    g.stroke();
    // rolled ends
    for (const ex of [S.x - 4, S.x + S.w - 6]) {
      const gr = g.createLinearGradient(ex, 0, ex + 10, 0);
      gr.addColorStop(0, '#5a4380');
      gr.addColorStop(0.5, '#b49bd6');
      gr.addColorStop(1, '#4a3670');
      g.fillStyle = gr;
      roundRect(g, ex, S.y - 4, 10, S.h + 8, 5);
      g.fill();
    }
    g.restore();
    const top = S.y + Math.min(42, S.h * 0.34);
    const lh = Math.min(20, Math.max(11, (S.y + S.h - 12 - top) / 3.4));
    const x0 = S.x + 18;
    g.font = `11px ${FONT_MONO}`;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    const rows = [...I.lines];
    const curText = I.cur + (I.word ? `${I.cur ? '  ' : ''}${Array.from(I.word.text).slice(0, I.word.i).join('')}` : '');
    // written top-down like a page; older lines fade as they scroll up
    const base = top + rows.length * lh;
    rows.forEach((line, i) => {
      g.globalAlpha = 0.4 + (0.45 * (i + 1)) / Math.max(1, rows.length);
      g.fillStyle = '#ffe9a8';
      g.fillText(fitText(g, line, S.w - 36), x0, top + i * lh);
    });
    g.globalAlpha = 1;
    g.fillStyle = '#fff3c4';
    const shown = fitText(g, curText, S.w - 60);
    g.fillText(shown, x0, base);
    let qx = x0 + g.measureText(shown).width + 3;
    let qy = base - 3;
    // nothing new to write: the quill doodles, so planning never looks stuck
    if (!I.word) {
      const room = S.x + S.w - 26 - qx;
      const len = room * Math.min(1, I.doodle);
      if (len > 2) {
        g.save();
        g.strokeStyle = 'rgba(255,233,168,0.55)';
        g.lineWidth = 1.2;
        g.globalAlpha = I.doodle > 1 ? clamp(1 - (I.doodle - 1) / 0.3, 0, 1) : 1;
        g.beginPath();
        for (let d = 0; d <= len; d += 2) {
          const yy = qy - 1 + Math.sin((qx + d) * 0.31) * 2.6 + Math.sin((qx + d) * 0.87 + 1.3) * 1.6;
          if (d) g.lineTo(qx + d, yy);
          else g.moveTo(qx + d, yy);
        }
        g.stroke();
        g.restore();
        qx += len;
        qy += Math.sin(qx * 0.31) * 2.6;
      }
    }
    // the quill
    g.save();
    g.translate(qx, qy + Math.sin(now * 18) * 1.2);
    g.rotate(-0.75 + Math.sin(now * 9) * 0.08);
    const fg = g.createLinearGradient(0, 0, 0, -30);
    fg.addColorStop(0, '#ffffff');
    fg.addColorStop(1, C.grape);
    g.fillStyle = fg;
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(7, -14, 2, -30);
    g.quadraticCurveTo(-5, -15, 0, 0);
    g.fill();
    g.strokeStyle = 'rgba(11,7,23,0.6)';
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(2, -28);
    g.stroke();
    g.restore();
    g.fillStyle = '#ffe9a8';
    g.beginPath();
    g.arc(qx, qy + 1, 1.3, 0, TAU);
    g.fill();
    // title on the scroll
    g.textAlign = 'center';
    g.font = `bold 12px ${FONT_BODY}`;
    g.fillStyle = C.lemon;
    g.globalAlpha = 0.75 + 0.25 * Math.sin(now * 3);
    g.fillText(`${t('party.arena.planning')}${'.'.repeat(1 + (Math.floor(now * 2.5) % 3))}`, S.x + S.w / 2, S.y + 18);
    g.globalAlpha = 1;
    // the plan crystal grows with every idea written down
    const c = this.pmCrystal();
    const s = Math.min(26, 10 + I.ideas * 1.2) * (1 + I.glow * 0.18);
    const spin = now * (0.9 + I.energy * 3);
    const wid = s * 0.75 * Math.abs(Math.cos(spin)) + s * 0.08;
    g.save();
    g.shadowColor = C.grape;
    g.shadowBlur = 14 + I.glow * 24;
    g.fillStyle = Math.cos(spin) > 0 ? C.grape : '#7a52d6';
    g.beginPath();
    g.moveTo(c.x, c.y - s);
    g.lineTo(c.x + wid, c.y);
    g.lineTo(c.x, c.y + s);
    g.lineTo(c.x - wid, c.y);
    g.closePath();
    g.fill();
    g.restore();
    g.font = `9px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`IDEAS ${I.ideas}`, c.x, c.y + s + 14);
    // the objective, quoted
    if (P.objective && this.h > 220) {
      g.font = `10px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      g.globalAlpha = 0.6;
      g.fillText(fitText(g, t('party.arena.objective', { text: P.objective.replace(/\s+/g, ' ') }), this.w - 120), this.w / 2, this.h - 14);
      g.globalAlpha = 1;
    }
  }

  // WAR ROOM · the dealt cards (and AWAITING ORDERS while PARTY SELECT is open)
  drawTable(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const now = this.t;
    const tb = this.pmTable();
    this.pmTableSize = tb;
    const lanes = this.pmLanes();
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    // column titles
    tb.levels.forEach((lv, c) => {
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = C.dim;
      g.fillText(`PHASE ${c + 1}`, 10 + tb.colW * (c + 0.5), tb.top - 8);
    });
    for (let i = 0; i < tb.ghosts; i++) {
      const x = 10 + tb.colW * (tb.levels.length + i + 0.5);
      const y = tb.top + (tb.bottom - tb.top) / 2;
      g.save();
      g.globalAlpha = 0.3;
      g.strokeStyle = i ? TITAN_COLOR : C.orange;
      g.setLineDash([4, 4]);
      g.lineWidth = 1.2;
      roundRect(g, x - tb.cw / 2, y - tb.ch / 2, tb.cw, tb.ch, 6);
      g.stroke();
      g.setLineDash([]);
      g.font = `${Math.round(tb.ch * 0.26)}px ${FONT_DISPLAY}`;
      g.fillStyle = i ? TITAN_COLOR : C.orange;
      g.textBaseline = 'middle';
      glyph(g, i ? '⛙' : '👁', x, y);
      g.textBaseline = 'alphabetic';
      g.restore();
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = C.dim;
      g.fillText(i ? 'MERGE' : 'REVIEW', x, tb.top - 8);
    }
    // dependency threads, with a bead running along each (the plan is a flow, not a list)
    for (const L of lanes) {
      if (!L.card || !L.card.landed) continue;
      for (const d of L.deps) {
        const D = P.lanes.get(d);
        if (!D || !D.card || !D.card.landed) continue;
        const x0 = D.cx + tb.cw / 2;
        const y0 = D.cy;
        const x1 = L.cx - tb.cw / 2;
        const y1 = L.cy;
        const mx = (x0 + x1) / 2;
        g.save();
        g.globalAlpha = 0.3;
        g.strokeStyle = L.tp.color;
        g.lineWidth = 1.2;
        g.beginPath();
        g.moveTo(x0, y0);
        g.bezierCurveTo(mx, y0, mx, y1, x1, y1);
        g.stroke();
        const u = (now * 0.45 + L.phase) % 1;
        const v = 1 - u;
        const bx = v * v * v * x0 + 3 * v * v * u * mx + 3 * v * u * u * mx + u * u * u * x1;
        const by = v * v * v * y0 + 3 * v * v * u * y0 + 3 * v * u * u * y1 + u * u * u * y1;
        g.globalAlpha = 0.8;
        g.fillStyle = L.tp.color;
        g.beginPath();
        g.arc(bx, by, 1.8, 0, TAU);
        g.fill();
        g.restore();
      }
    }
    // the cards: dealt from the top of the table, flipped face up on landing
    const gate = P.stage === 'gate';
    for (const L of lanes) {
      if (!L.card) continue;
      const k = (now - L.card.at) / 0.3;
      const rest = Math.sin(L.phase) * 0.04;
      if (k < 1) {
        const e = back(k);
        const x = W / 2 + (L.cx - W / 2) * e;
        const y = -tb.ch + (L.cy + tb.ch) * e;
        g.save();
        g.translate(x, y);
        g.rotate((1 - k) * -0.9 + rest);
        g.translate(-x, -y);
        this.drawTaskCard(g, L, x, y, tb.cw, tb.ch, -1);
        g.restore();
        continue;
      }
      const fk = clamp((now - L.card.at - 0.3) / 0.16, 0, 1);
      const burn = P.cancelled != null ? clamp((now - P.cancelled) / 0.8, 0, 1) : 0;
      g.save();
      if (burn) g.globalAlpha = 1 - burn * 0.7;
      g.translate(L.cx, L.cy + (gate ? Math.sin(now * 1.6 + L.phase) * 1.2 : 0));
      g.rotate(rest);
      g.translate(-L.cx, -L.cy);
      this.drawTaskCard(g, L, L.cx, L.cy, tb.cw, tb.ch, fk < 1 ? Math.cos((1 - fk) * Math.PI) : 1, k < 1.8 ? 1 - (k - 1) / 0.8 : 0);
      g.restore();
      // AWAITING ORDERS: an empty hero slot under each card pulses (a policy pick shows as a ghost)
      if (gate) {
        const sx = L.cx;
        const sy = L.cy + tb.ch / 2 + 2;
        const r = clamp(tb.cw * 0.13, 6, 11);
        const ghost = P.gate && P.gate.slots.get(L.id);
        g.save();
        g.fillStyle = '#120c26';
        g.beginPath();
        g.arc(sx, sy, r + 2, 0, TAU);
        g.fill();
        g.strokeStyle = L.tp.color;
        g.lineWidth = 1.5;
        g.globalAlpha = 0.55 + 0.4 * Math.sin(now * 4 + L.idx * 0.9);
        g.setLineDash([3, 3]);
        g.lineDashOffset = -now * 10;
        g.beginPath();
        g.arc(sx, sy, r * (1 + 0.08 * Math.sin(now * 4 + L.idx)), 0, TAU);
        g.stroke();
        g.setLineDash([]);
        g.restore();
        if (ghost) this.drawHero(g, sx, sy + r * 0.85, r / 17, ghost, 0.55);
        else {
          g.font = `${Math.round(r * 1.2)}px ${FONT_DISPLAY}`;
          g.fillStyle = L.tp.color;
          g.globalAlpha = 0.7;
          g.textBaseline = 'middle';
          g.fillText('+', sx, sy + 0.5);
          g.textBaseline = 'alphabetic';
          g.globalAlpha = 1;
        }
      }
    }
    if (!lanes.length && P.stage !== 'plan') {
      g.font = `bold 12px ${FONT_BODY}`;
      g.fillStyle = C.dim;
      g.fillText(t('party.arena.manual'), W / 2, H * 0.42);
    }
    // status lines
    g.textAlign = 'center';
    if (gate) {
      const pulse = 0.65 + 0.35 * Math.sin(now * 3);
      g.save();
      g.globalAlpha = pulse;
      g.font = `13px ${FONT_DISPLAY}`;
      g.lineWidth = 4;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText('AWAITING ORDERS', W / 2, 22);
      g.fillStyle = C.lemon;
      g.fillText('AWAITING ORDERS', W / 2, 22);
      g.restore();
      // the bench: heroes ready to be picked, idling
      const bench = P.bench;
      const bs = clamp(H / 520, 0.5, 0.8);
      const span = Math.min(W * 0.6, bench.length * 54 * bs + 20);
      bench.forEach((h, i) => {
        const x = W / 2 - span / 2 + (span * (i + 0.5)) / Math.max(1, bench.length);
        const wave = Math.sin(now * 0.7 + h.phase * 3) > 0.93;
        if (wave && now - h.swingAt > 1) h.swingAt = now;
        this.drawHero(g, x, H - 10, bs, h, 0.85);
      });
      g.font = `bold 12px ${FONT_BODY}`;
      g.fillStyle = C.lemon;
      g.fillText(t('party.arena.awaitHint'), W / 2, H - 52 * bs - 26);
      g.font = `11px ${FONT_BODY}`;
      g.fillStyle = C.dim;
      g.fillText(t('party.arena.clickToOpen'), W / 2, H - 52 * bs - 12);
    } else if (lanes.length) {
      g.font = `bold 12px ${FONT_BODY}`;
      g.fillStyle = C.ink;
      g.globalAlpha = 0.8;
      g.fillText(t('party.arena.tasks', { n: lanes.length }), W / 2, 22);
      g.globalAlpha = 1;
      if (P.summary && H > 220) {
        g.font = `10px ${FONT_MONO}`;
        g.fillStyle = C.dim;
        g.fillText(fitText(g, P.summary, W - 120), W / 2, H - 14);
      }
    }
  }

  drawTaskCard(g, L, x, y, w, h, flip = 1, glow = 0) {
    const sx = Math.max(0.04, Math.abs(flip));
    g.save();
    g.translate(x, y);
    g.scale(sx, 1);
    if (flip < 0 || w < 4) {
      g.fillStyle = '#231845';
      roundRect(g, -w / 2, -h / 2, w, h, 6);
      g.fill();
      g.strokeStyle = C.grape;
      g.lineWidth = 1.5;
      g.stroke();
      g.save();
      g.clip();
      g.strokeStyle = 'rgba(163,123,255,0.18)';
      g.lineWidth = 1;
      for (let d = -h; d < w + h; d += 7) {
        g.beginPath();
        g.moveTo(-w / 2 + d, -h / 2);
        g.lineTo(-w / 2 + d - h, h / 2);
        g.stroke();
      }
      g.restore();
      g.fillStyle = C.grape;
      g.font = `${Math.round(h * 0.22)}px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('◆', 0, 0);
      g.restore();
      return;
    }
    const col = L.tp.color;
    if (glow > 0) {
      g.shadowColor = col;
      g.shadowBlur = 18 * glow;
    }
    g.fillStyle = '#170f2e';
    roundRect(g, -w / 2, -h / 2, w, h, 6);
    g.fill();
    g.shadowBlur = 0;
    g.save();
    g.clip();
    g.globalAlpha = 0.28;
    g.fillStyle = col;
    g.fillRect(-w / 2, -h / 2, w, h * 0.34);
    g.restore();
    g.strokeStyle = col;
    g.lineWidth = 2;
    roundRect(g, -w / 2, -h / 2, w, h, 6);
    g.stroke();
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.font = `${Math.round(clamp(h * 0.2, 9, 20))}px ${FONT_DISPLAY}`;
    g.fillStyle = '#fff';
    glyph(g, L.tp.icon || '◆', -w / 2 + 5, -h / 2 + h * 0.17);
    g.textAlign = 'right';
    g.font = `${Math.round(clamp(h * 0.1, 7, 10))}px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    g.fillText(L.id, w / 2 - 5, -h / 2 + h * 0.17);
    if (h >= 40) {
      g.textAlign = 'center';
      const fs = Math.round(clamp(w * 0.115, 7, 10));
      g.font = `${fs}px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      const title = L.title || typeLabel(L.tp);
      const words = Array.from(title);
      let l1 = '';
      let i = 0;
      while (i < words.length && g.measureText(l1 + words[i]).width < w - 10) l1 += words[i++];
      const l2 = fitText(g, words.slice(i).join('').trim(), w - 10);
      g.fillText(l1, 0, h * 0.02);
      if (l2 && l2 !== '…') g.fillText(l2, 0, h * 0.02 + fs + 2);
    }
    g.textAlign = 'left';
    g.font = `${Math.round(clamp(h * 0.12, 7, 11))}px ${FONT_DISPLAY}`;
    g.fillStyle = C.dim;
    if (L.writes) glyph(g, '🌿', -w / 2 + 4, h / 2 - h * 0.11);
    g.textAlign = 'right';
    g.font = `${Math.round(clamp(h * 0.1, 7, 9))}px ${FONT_MONO}`;
    g.fillText(`L${L.level}`, w / 2 - 5, h / 2 - h * 0.11);
    g.restore();
  }

  // ── RAID FIELD ──
  drawField(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const t = this.t;
    const lanes = this.pmLanes();
    const E = this.enc && this.enc.party && this.enc.state === 'wait' ? this.enc : null;
    // header
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `13px ${FONT_DISPLAY}`;
    const title = E ? (E.titan ? '⚠ MERGE TITAN' : '⚠ BOSS ENCOUNTER') : { judge: 'JUDGEMENT', merge: 'MERGE TITAN' }[P.stage] || 'RAID FIELD';
    g.fillStyle = E ? C.red : STAGE_INFO[P.stage] ? STAGE_INFO[P.stage].color : C.pink;
    const tx = 12 + glyphText(g, title, 12, 22) + 10;
    const fighting = lanes.filter((L) => this.pmLive(L)).length;
    const done = lanes.filter((L) => L.status === 'completed').length;
    g.font = `10px ${E ? FONT_DISPLAY : FONT_MONO}`;
    g.fillStyle = E ? E.color : C.dim;
    glyphText(g, E ? (E.titan ? `⛙ ${(P.titan && P.titan.n) || ''}` : E.name || '') : `${fighting ? `⚔ ${fighting}  ` : ''}✓ ${done}/${lanes.length}`, tx, 21);
    // phase brackets
    let i0 = 0;
    const levels = [...new Set(lanes.map((L) => L.level))];
    levels.forEach((lv, n) => {
      const group = lanes.filter((L) => L.level === lv);
      if (!group.length) return;
      const y0 = group[0].y + 3;
      const y1 = group[group.length - 1].y + group[group.length - 1].h - 3;
      const st = group.every((L) => L.status === 'completed') ? C.mint : group.some((L) => L.status === 'running') ? C.lemon : group.every((L) => L.locked) ? C.line : C.dim;
      g.strokeStyle = st;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(30, y0);
      g.lineTo(26, y0);
      g.lineTo(26, y1);
      g.lineTo(30, y1);
      g.stroke();
      if (y1 - y0 > 14) {
        g.save();
        g.translate(14, (y0 + y1) / 2);
        g.rotate(-Math.PI / 2);
        g.textAlign = 'center';
        g.font = `8px ${FONT_DISPLAY}`;
        g.fillStyle = st;
        g.fillText(y1 - y0 > 50 ? `PHASE ${n + 1}` : `P${n + 1}`, 0, 3);
        g.restore();
      }
      i0 += group.length;
    });
    for (const L of lanes) this.drawLane(g, L, E);
    // projectiles
    for (const s of P.shots) {
      const k = (t - s.born) / s.dur;
      if (k < 0 || k >= 1) continue;
      const geo = this.pmGeo(s.L);
      const m = this.pmMonPos(s.L);
      const x0 = geo.hx + 12 * geo.s;
      const y0 = geo.feet - 20 * geo.s;
      const x1 = m.x - m.R * 0.5;
      const e = s.kind === 'mana' ? k * k : k;
      const x = x0 + (x1 - x0) * e;
      const arc = s.kind === 'mana' ? Math.sin(k * Math.PI) * (8 + s.jit * 14) * (s.jit > 0.5 ? 1 : -1) : s.kind === 'hammer' ? -Math.sin(k * Math.PI) * 26 * geo.s : 0;
      const y = y0 + (m.y - y0) * e + arc;
      g.save();
      if (s.kind === 'wave') {
        g.strokeStyle = s.color;
        g.globalAlpha = 0.85;
        g.lineWidth = 2.2 * geo.s + 0.6;
        g.lineCap = 'round';
        g.beginPath();
        g.arc(x - 6 * geo.s, y, 9 * geo.s + 2, -1.0, 1.0);
        g.stroke();
        g.globalAlpha = 0.3;
        g.beginPath();
        g.arc(x - 12 * geo.s, y, 9 * geo.s + 2, -0.8, 0.8);
        g.stroke();
      } else if (s.kind === 'mana') {
        g.globalCompositeOperation = 'lighter';
        g.fillStyle = s.color;
        g.globalAlpha = 0.8 * (1 - k * 0.5);
        g.beginPath();
        g.arc(x, y, 1.6 + geo.s, 0, TAU);
        g.fill();
      } else {
        // a skill: the tool's rarity colour, bigger and brighter
        g.globalCompositeOperation = 'lighter';
        g.shadowColor = s.color;
        g.shadowBlur = 12;
        g.fillStyle = s.color;
        if (s.kind === 'bolt') {
          g.strokeStyle = s.color;
          g.lineWidth = 2.5;
          g.beginPath();
          g.moveTo(x0, y0);
          for (let j = 1; j <= 5; j++) g.lineTo(x0 + ((x - x0) * j) / 5, y0 + ((y - y0) * j) / 5 + (j < 5 ? (Math.random() - 0.5) * 12 : 0));
          g.stroke();
        }
        g.beginPath();
        g.arc(x, y, (s.kind === 'hammer' ? 5 : 4) * geo.s + 1.5, 0, TAU);
        g.fill();
        g.globalAlpha = 0.4;
        g.beginPath();
        g.arc(x - 8 * geo.s, y, 3 * geo.s, 0, TAU);
        g.fill();
      }
      g.restore();
    }
    this.armory.draw(g);
    if (P.titan) this.drawTitanStage(g, E);
    if (P.judge && P.stage === 'judge') this.drawJudge(g);
    if (!E) this.drawFieldFooter(g);
  }

  drawLane(g, L, E) {
    const P = this.pm;
    const W = this.w;
    const now = this.t;
    if (!(L.h > 0)) return;
    const geo = this.pmGeo(L);
    const { s, hx, mx, mid, feet, R } = geo;
    const x0 = 36;
    const x1 = W - 8;
    const asking = !!(E && E.taskId === L.id);
    const M = L.mon;
    // background: a running lane flows, a waiting lane pulses red
    g.save();
    g.beginPath();
    g.rect(x0, L.y + 1, x1 - x0, L.h - 2);
    g.clip();
    g.globalAlpha = L.status === 'running' ? 0.1 : 0.045;
    g.fillStyle = L.status === 'failed' ? C.red : L.status === 'completed' ? C.mint : L.tp.color;
    g.fillRect(x0, L.y, x1 - x0, L.h);
    if (L.status === 'running' && !L.wait) {
      g.globalAlpha = 0.05;
      g.fillStyle = L.tp.color;
      const off = (now * 36) % 26;
      for (let x = x0 - 26 + off; x < x1; x += 26) {
        g.beginPath();
        g.moveTo(x, L.y + L.h);
        g.lineTo(x + 11, L.y + L.h);
        g.lineTo(x + 11 + L.h * 0.5, L.y);
        g.lineTo(x + L.h * 0.5, L.y);
        g.closePath();
        g.fill();
      }
    }
    if (L.wait || asking) {
      g.globalAlpha = 0.08 + 0.07 * Math.sin(now * 6);
      g.fillStyle = C.red;
      g.fillRect(x0, L.y, x1 - x0, L.h);
    }
    g.restore();
    g.fillStyle = 'rgba(143,132,184,0.13)';
    g.fillRect(x0, L.y + L.h - 1, x1 - x0, 1);
    const roomy = L.h >= 46; // below that, the task line rides after the hero name (one row)
    // task line (what this lane is)
    if (roomy) {
      g.textAlign = 'left';
      g.textBaseline = 'alphabetic';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText(fitText(g, plain(`${L.tp.icon} ${L.id} · ${L.title || typeLabel(L.tp)}`), Math.max(40, mx - R - hx - 70)), hx + 34 * s, L.y + 12);
    }
    // the monster (a boss while its approval is on screen; loot once it is beaten)
    if (M && !(M.morphAt != null && now < M.morphAt + 0.45)) {
      const pop = M.morphAt != null ? back((now - M.morphAt - 0.45) / 0.3) : 1;
      if (asking && !E.titan) {
        const BR = clamp(L.h * 0.5, 13, 36);
        const beat = E.beatAt ? Math.max(0, 1 - (now - E.beatAt) / 0.35) : 0;
        g.save();
        g.translate(mx - BR * 0.2, mid);
        g.scale(1 + beat * 0.06, 1 + beat * 0.06);
        g.shadowColor = E.color;
        g.shadowBlur = 16 + beat * 16;
        if (E.tool === 'run_command') this.drawDragon(g, BR, E.color);
        else if (E.tool === 'write_file') this.drawGolem(g, BR, E.color);
        else this.drawHydra(g, BR, E.color);
        g.restore();
        if (L.h >= 34) {
          g.textAlign = 'center';
          g.font = `8px ${FONT_DISPLAY}`;
          g.fillStyle = E.color;
          g.fillText(E.name || '', mx, L.y + 10);
        }
      } else {
        g.save();
        if (pop < 1) {
          g.translate(mx, mid);
          g.scale(Math.max(0.01, pop), Math.max(0.01, pop));
          g.translate(-mx, -mid);
        }
        this.drawMonster(g, mx, mid, R, M, L);
        g.restore();
        if (L.wait && !asking) {
          const boss = BOSS_LOOK[L.wait.tool] || { color: String(L.wait.tool || '').startsWith('use_equipment:') ? '#00e5ff' : C.red };
          g.textAlign = 'center';
          g.font = `${Math.round(clamp(R, 9, 14))}px ${FONT_DISPLAY}`;
          g.fillStyle = boss.color;
          g.globalAlpha = 0.6 + 0.4 * Math.sin(now * 6);
          glyphText(g, '⚠', mx + R + 8, mid - R * 0.5);
          g.globalAlpha = 1;
        }
      }
      // HP bar (with lagging ghost) and flowing ribs while the worker is alive
      if (!M.dead && !asking) {
        const bw = clamp(R * 3, 28, 78);
        const bx = mx - bw / 2;
        let by = mid + R + 5;
        if (by + 5 > L.y + L.h - 1) by = L.y + L.h - 6;
        const frac = this.pmFrac(L);
        g.fillStyle = 'rgba(255,255,255,0.1)';
        g.fillRect(bx, by, bw, 4);
        g.fillStyle = 'rgba(255,255,255,0.6)';
        g.fillRect(bx, by, bw * clamp(M.shown, 0, 1), 4);
        g.fillStyle = M.color;
        g.fillRect(bx, by, bw * frac, 4);
        if (L.status === 'running') {
          g.save();
          g.beginPath();
          g.rect(bx, by, bw * frac, 4);
          g.clip();
          g.strokeStyle = 'rgba(11,7,23,0.45)';
          g.lineWidth = 1.5;
          const off = (now * 16) % 6;
          for (let x = bx + 6 - off; x < bx + bw * frac + 6; x += 6) {
            g.beginPath();
            g.moveTo(x, by + 4);
            g.lineTo(x + 3, by);
            g.stroke();
          }
          g.restore();
          if (M.shield > 0 || SHARE * 0.95 - M.dealt - M.inflight < 1) {
            g.strokeStyle = C.cyan;
            g.globalAlpha = 0.4 + 0.5 * M.shield;
            g.lineWidth = 1;
            g.strokeRect(bx - 1.5, by - 1.5, bw + 3, 7);
            g.globalAlpha = 1;
          }
        }
        if (L.h >= 46) {
          g.textAlign = 'center';
          g.font = `8px ${FONT_DISPLAY}`;
          g.fillStyle = M.color;
          g.globalAlpha = 0.85;
          // a sponsor's monster: "name · MONSTER", cut to the room right of the task's title and inside the arena
          const named = M.sponsor ? fitText(g, `${M.sponsor} · ${M.name}`, 2 * Math.max(36, Math.min(this.w - mx - 4, R + 40))) : M.name;
          g.fillText(named, mx, Math.max(L.y + 10, mid - R - 5));
          g.globalAlpha = 1;
        }
      }
    }
    // the hero (or an empty chair when nobody could take the task)
    if (L.ghost) {
      const k = (now - L.ghost.goneAt) / 1.0;
      if (k < 1) this.drawHero(g, hx - 16 * s, feet, s, L.ghost, 1 - k);
      else L.ghost = null;
    }
    const Hh = L.hero;
    if (Hh) {
      const ek = clamp((now - Hh.enterAt) / 0.75, 0, 1);
      const x = ek < 1 ? -20 + (hx + 20) * ease(ek) : hx;
      this.drawHero(g, x, feet, s, Hh, L.locked ? 0.55 : 1);
      if (Hh.state === 'wait') {
        // frozen, waiting for your call: a "!" over the head
        const bs = clamp(9 * s + 3, 7, 13);
        const by = Math.max(L.y + bs + 2, feet - 44 * s - Math.abs(Math.sin(now * 6)) * 3); // stays inside its lane
        g.save();
        g.fillStyle = C.lemon;
        roundRect(g, x - bs * 0.6, by - bs, bs * 1.2, bs * 1.25, 3);
        g.fill();
        g.fillStyle = '#1a1030';
        g.font = `${Math.round(bs)}px ${FONT_DISPLAY}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('!', x, by - bs * 0.38);
        g.restore();
      }
      if (L.h >= 26 && ek >= 1) {
        g.textBaseline = 'alphabetic';
        const below = L.h >= 46;
        g.textAlign = below ? 'center' : 'left';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = Hh.state === 'ko' ? C.dim : Hh.color;
        const nx = below ? x : x + 14 * s + 4;
        const ny = below ? Math.min(L.y + L.h - 3, feet + 10) : mid + 3;
        const tag = `${Hh.name}${Hh.attempt > 1 ? ` #${Hh.attempt}` : ''}`;
        g.fillText(tag, nx, ny);
        if (!below && !L.locked && L.status !== 'blocked') {
          const tw = g.measureText(tag).width;
          g.fillStyle = C.dim;
          g.fillText(fitText(g, ` · ${plain(`${L.tp.icon} ${L.id} · ${L.title || typeLabel(L.tp)}`)}`, Math.max(20, mx - R - nx - tw - 40)), nx + tw, ny);
        }
        if (Hh.tokens && L.h >= 58) {
          g.fillStyle = C.dim;
          g.fillText(`${fmtK(Hh.tokens)} tok`, nx, ny + 10);
        }
      }
      // what it just did: the tool call (skill) or a note, in a bubble
      const age = now - Hh.noteAt;
      if (Hh.note && age < 2.8 && L.h >= 24) {
        g.font = `10px ${FONT_MONO}`;
        const maxW = Math.max(50, mx - R - hx - 60);
        const icon = Hh.skill && now - Hh.skill.at < 2.8 ? `${Hh.skill.icon} ` : '';
        const text = fitText(g, plain(`${icon}${Hh.note}`), maxW - 12);
        const tw = g.measureText(text).width + 12;
        const bx = x + 14 * s + 6;
        const by = Math.max(L.y + 2, feet - 44 * s);
        g.save();
        g.globalAlpha = Math.min(1, (2.8 - age) / 0.4) * Math.min(1, age / 0.1);
        roundRect(g, bx, by, tw, 16, 5);
        g.fillStyle = C.ink;
        g.fill();
        g.strokeStyle = Hh.noteColor || C.ink;
        g.lineWidth = 1.5;
        g.stroke();
        g.fillStyle = '#1a1030';
        g.textAlign = 'left';
        g.textBaseline = 'alphabetic';
        g.fillText(text, bx + 6, by + 12);
        g.restore();
      }
    } else if (L.benched || (L.status === 'failed' && !L.dispatchId)) {
      this.drawChair(g, hx, feet, s);
      if (L.h >= 26) {
        g.textAlign = 'left';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = C.dim;
        g.fillText(t('party.arena.benched'), hx + 14 * s + 4, mid + 3);
      }
    }
    // fog over a lane whose dependencies are not done yet
    if (L.locked) {
      g.save();
      g.beginPath();
      g.rect(x0, L.y + 1, x1 - x0, L.h - 2);
      g.clip();
      for (let i = 0; i < 5; i++) {
        const fx = x0 + (((i * 0.23 + now * 0.025 + L.phase * 0.1) % 1.2) - 0.1) * (x1 - x0);
        const fy = mid + Math.sin(now * 0.7 + i * 1.7) * L.h * 0.2;
        const fr = L.h * 0.95 + 20;
        const fg = g.createRadialGradient(fx, fy, 2, fx, fy, fr);
        fg.addColorStop(0, 'rgba(34,24,66,0.78)');
        fg.addColorStop(1, 'rgba(34,24,66,0)');
        g.fillStyle = fg;
        g.fillRect(fx - fr, fy - fr, fr * 2, fr * 2);
      }
      g.restore();
      if (L.h >= 18) {
        g.textAlign = 'center';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = C.dim;
        const deps = L.deps.length ? L.deps.join(', ') : '…';
        glyphText(g, fitText(g, `⛓ ${t('party.arena.waitsFor', { list: deps })}`, (x1 - x0) * 0.5), (hx + mx) / 2, mid + 3);
      }
    }
    if (L.status === 'blocked') {
      g.save();
      g.beginPath();
      g.rect(x0, L.y + 1, x1 - x0, L.h - 2);
      g.clip();
      g.strokeStyle = 'rgba(255,79,94,0.22)';
      g.lineWidth = 3;
      for (let x = x0 - L.h; x < x1; x += 14) {
        g.beginPath();
        g.moveTo(x, L.y + L.h);
        g.lineTo(x + L.h, L.y);
        g.stroke();
      }
      g.restore();
      if (L.h >= 18) {
        g.textAlign = 'center';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = C.red;
        glyphText(g, `⛓ ${t('party.arena.blocked')}`, (hx + mx) / 2, mid + 3);
      }
    }
    // dependencies done: the fog lifts in one bright sweep
    const uk = (now - L.unlockAt) / 0.6;
    if (uk >= 0 && uk < 1) {
      g.save();
      g.globalAlpha = (1 - uk) * 0.35 * (this.lowFlash ? 0.3 : 1);
      g.fillStyle = '#fff';
      const sx = x0 + (x1 - x0) * uk;
      g.fillRect(sx - 40, L.y + 1, 80, L.h - 2);
      g.restore();
    }
    // right edge: the verdict stamp, else one status glyph
    const ex = W - 20;
    if (L.verdict) {
      const k = clamp((now - L.verdict.at) / 0.22, 0, 1);
      const sc = (1 + (1 - ease(k)) * 1.4) * clamp(L.h / 44, 0.55, 1);
      const col = L.verdict.success ? C.mint : C.red;
      g.save();
      g.translate(ex - 2, mid);
      g.rotate(-0.22);
      g.scale(sc, sc);
      g.globalAlpha = 0.25 + 0.75 * k;
      g.strokeStyle = col;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(0, 0, 12, 0, TAU);
      g.stroke();
      g.fillStyle = col;
      g.globalAlpha *= 0.18;
      g.fill();
      g.globalAlpha = 0.25 + 0.75 * k;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `12px ${FONT_DISPLAY}`;
      g.fillStyle = col;
      g.fillText(L.verdict.success ? '✓' : '✗', 0, L.verdict.score != null ? -3 : 0);
      if (L.verdict.score != null) {
        g.font = `7px ${FONT_MONO}`;
        g.fillText(String(Math.round(L.verdict.score * 100)), 0, 7);
      }
      g.restore();
      g.textBaseline = 'alphabetic';
    } else {
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `11px ${FONT_DISPLAY}`;
      if (L.status === 'running') {
        g.strokeStyle = L.wait ? C.red : L.tp.color;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(ex, mid, 6, now * 5, now * 5 + 4.2);
        g.stroke();
      } else if (L.status === 'completed') {
        g.fillStyle = C.mint;
        g.fillText('✓', ex, mid);
      } else if (L.status === 'failed') {
        g.fillStyle = C.red;
        g.fillText('✗', ex, mid);
      } else if (L.status === 'blocked' || L.status === 'cancelled') {
        g.fillStyle = C.dim;
        glyphText(g, L.status === 'blocked' ? '⛓' : '■', ex, mid);
      } else {
        g.fillStyle = C.dim;
        glyphText(g, L.locked ? '⛓' : '…', ex, mid);
      }
      g.textBaseline = 'alphabetic';
    }
  }

  // the mascot: what every hero is drawn as unless a character is cast for it
  loadHero(id) {
    this.cast.mascot = id || 'kujira';
    this.spriteFor(this.cast.mascot);
  }

  // who plays whom: { "<model ref>" | "<provider>": characterId } (a model wins over its provider)
  setCast(by) {
    this.cast.by = { ...(by || {}) };
    for (const id of Object.values(this.cast.by)) this.spriteFor(id);
  }

  castOf(Hh) {
    const by = this.cast.by;
    return (Hh && ((Hh.ref && by[Hh.ref]) || (Hh.provider && by[Hh.provider]))) || this.cast.mascot;
  }

  // a character's sheet, loaded once (fresh: its pictures were redrawn, load them again)
  spriteFor(id, { fresh = false } = {}) {
    if (!id) return null;
    if (this.sprites.has(id) && !fresh) return this.sprites.get(id);
    if (!this.sprites.has(id)) this.sprites.set(id, null);
    Sprite.load(id, { fresh }).then((s) => this.sprites.set(id, s));
    return this.sprites.get(id);
  }

  heroSpriteOf(Hh) {
    return this.spriteFor(this.castOf(Hh)) || this.spriteFor(this.cast.mascot);
  }

  // a hero as a character sprite: its state picks the animation (run in, idle, attack, skill, wait for you,
  // get hit, KO, win); a one-shot animation that has finished falls back to idle
  drawHeroSprite(g, S, x, y, s, Hh, alpha, { running, st }) {
    const t = this.t;
    let anim = 'idle';
    let since = t + Hh.phase * 3; // idles out of step, so a row of heroes never moves like one machine
    if (st === 'ko') [anim, since] = ['down', t - Hh.koAt];
    else if (running) [anim, since] = ['run', t - Hh.enterAt];
    else if (st === 'win') [anim, since] = ['win', t - (Hh.winAt || 0)];
    else if (st === 'wait') [anim, since] = ['wait', t - (Hh.waitAt || 0)];
    else if (Hh.hurt > 0.4) [anim, since] = ['hit', (1 - Hh.hurt) / 3];
    else if (Hh.skill && t - Hh.skill.at < 0.45) [anim, since] = ['cast', t - Hh.skill.at];
    else if (t - Hh.swingAt >= 0 && t - Hh.swingAt < 0.36) [anim, since] = ['attack', t - Hh.swingAt];
    if (!S.has(anim)) [anim, since] = ['idle', t + Hh.phase * 3];
    const height = 46 * s;
    g.save();
    g.globalAlpha *= alpha;
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.beginPath();
    g.ellipse(x, y, (st === 'ko' ? 18 : 11) * s, 2.8 * s, 0, 0, TAU);
    g.fill();
    g.restore();
    if (!S.draw(g, anim, since, x, y, height, alpha)) S.draw(g, 'idle', t + Hh.phase * 3, x, y, height, alpha);
    if (Hh.hurt > 0 && !this.lowFlash) {
      g.save();
      g.globalAlpha = Hh.hurt * 0.4 * alpha;
      g.fillStyle = '#fff';
      g.beginPath();
      g.ellipse(x, y - height * 0.45, height * 0.2, height * 0.4, 0, 0, TAU);
      g.fill();
      g.restore();
    }
    return true;
  }

  drawHero(g, x, y, s, Hh, alpha = 1) {
    const t = this.t;
    const ph = Hh.phase;
    const st = Hh.state;
    const enterK = clamp((t - Hh.enterAt) / 0.75, 0, 1);
    const running = enterK < 1 && st !== 'ko' && st !== 'gone';
    const koK = st === 'ko' ? ease((t - Hh.koAt) / 0.35) : 0;
    const goneK = st === 'gone' ? clamp((t - Hh.goneAt) / 0.6, 0, 1) : 0;
    if (goneK >= 1 || alpha <= 0) return;
    const S = this.heroSpriteOf(Hh);
    if (S && this.drawHeroSprite(g, S, x, y, s, Hh, alpha * (1 - goneK), { running, st })) return;
    let bob = 0;
    let legA = 0;
    let lean = 0;
    if (running) {
      legA = Math.sin(t * 16 + ph) * 0.8;
      bob = -Math.abs(Math.sin(t * 16 + ph)) * 2.2;
      lean = 0.16;
    } else if (st === 'win' && t - (Hh.winAt || 0) < 2.4) bob = -Math.abs(Math.sin(t * 4.5 + ph)) * 5; // a victory hop, then a proud idle
    else if (st === 'win') bob = -Math.max(0, Math.sin(t * 2.3 + ph)) * 1.4;
    else if (st === 'fight' || st === 'idle') bob = -Math.max(0, Math.sin(t * 2.3 + ph)) * 1.4;
    const breathe = st === 'wait' || st === 'ko' ? 1 : 1 + 0.035 * Math.sin(t * 2.3 + ph);
    const col = st === 'ko' ? '#6f6790' : Hh.color;
    g.save();
    g.globalAlpha *= alpha * (1 - goneK);
    g.translate(x, y);
    g.scale(s, s);
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.beginPath();
    g.ellipse(st === 'ko' ? -10 : 0, 0, st === 'ko' ? 17 : 10, 2.6, 0, 0, TAU);
    g.fill();
    if (koK) g.rotate((-Math.PI / 2) * koK * 0.98);
    g.translate(0, bob);
    if (lean) g.rotate(lean);
    // a skill glows around the hero for a moment
    if (Hh.skill && t - Hh.skill.at < 0.55 && st !== 'ko') {
      const k = (t - Hh.skill.at) / 0.55;
      const aura = g.createRadialGradient(0, -17, 2, 0, -17, 24);
      aura.addColorStop(0, Hh.skill.color);
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      g.save();
      g.globalAlpha *= 0.55 * (1 - k);
      g.fillStyle = aura;
      g.fillRect(-26, -43, 52, 52);
      g.restore();
    }
    // cape
    const flap = Math.sin(t * (running ? 14 : 3) + ph) * (running ? 3 : 1.4);
    g.save();
    g.globalAlpha *= 0.78;
    g.fillStyle = col;
    g.beginPath();
    g.moveTo(-4, -20);
    g.quadraticCurveTo(-12 - flap, -14, -11 - flap * 1.3, -5);
    g.lineTo(-5, -7);
    g.closePath();
    g.fill();
    g.restore();
    // legs
    g.strokeStyle = '#1a1433';
    g.lineWidth = 3.2;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(-2.5, -9);
    g.lineTo(-2.5 - Math.sin(legA) * 4, -0.6);
    g.moveTo(2.5, -9);
    g.lineTo(2.5 + Math.sin(legA) * 4, -0.6);
    g.stroke();
    // torso (breathing)
    g.save();
    g.translate(0, -9);
    g.scale(1, breathe);
    g.translate(0, 9);
    roundRect(g, -6, -21, 12, 13, 3);
    g.fillStyle = '#2c2452';
    g.fill();
    g.strokeStyle = col;
    g.lineWidth = 1.4;
    g.stroke();
    g.fillStyle = col;
    g.font = `7px ${FONT_DISPLAY}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    glyphText(g, Hh.glyph || '◆', 0, -14.5);
    g.restore();
    // shield arm
    g.fillStyle = col;
    g.globalAlpha *= 0.9;
    g.beginPath();
    g.arc(-7, -14, 3.4, 0, TAU);
    g.fill();
    g.strokeStyle = '#140e26';
    g.lineWidth = 1;
    g.stroke();
    // helmet, visor, plume
    g.fillStyle = col;
    g.beginPath();
    g.arc(0.5, -26.5, 6.2, 0, TAU);
    g.fill();
    if (st === 'ko') {
      g.strokeStyle = '#140e26';
      g.lineWidth = 1.2;
      g.beginPath();
      for (const ex2 of [2.2, 5.2]) {
        g.moveTo(ex2 - 1.2, -28.2);
        g.lineTo(ex2 + 1.2, -25.8);
        g.moveTo(ex2 + 1.2, -28.2);
        g.lineTo(ex2 - 1.2, -25.8);
      }
      g.stroke();
    } else {
      g.fillStyle = '#140e26';
      g.fillRect(1.5, -28, 5.2, 2.2);
    }
    g.fillStyle = 'rgba(255,255,255,0.78)';
    g.beginPath();
    g.moveTo(-1, -32.4);
    g.quadraticCurveTo(-7, -35, -8.5, -28.5);
    g.quadraticCurveTo(-5, -31, -1, -30.6);
    g.closePath();
    g.fill();
    // sword arm: rest, guard (waiting), raised (win), swing (attack)
    let a = -0.55;
    if (st === 'wait') a = -1.5 + Math.sin(t * 22) * 0.03;
    else if (st === 'win') a = -1.45;
    else if (st === 'idle') a = 0.45 + Math.sin(t * 1.2 + ph) * 0.05;
    else if (st === 'ko') a = 0.3;
    const sk = (t - Hh.swingAt) / 0.24;
    if (sk >= 0 && sk < 1 && st !== 'ko' && st !== 'wait') {
      const rest = a;
      if (sk < 0.3) a = rest + (-2.1 - rest) * (sk / 0.3);
      else if (sk < 0.55) a = -2.1 + (0.95 + 2.1) * ((sk - 0.3) / 0.25);
      else a = 0.95 + (rest - 0.95) * ((sk - 0.55) / 0.45);
      if (sk > 0.3 && sk < 0.7) {
        g.save();
        g.globalAlpha *= 0.45;
        g.strokeStyle = col;
        g.lineWidth = 3;
        g.beginPath();
        g.arc(4.5, -17, 18, -2.1, a);
        g.stroke();
        g.restore();
      }
    }
    const shx = 4.5;
    const shy = -17;
    const hx2 = shx + Math.cos(a) * 5;
    const hy2 = shy + Math.sin(a) * 5;
    g.strokeStyle = '#2c2452';
    g.lineWidth = 2.6;
    g.beginPath();
    g.moveTo(shx, shy);
    g.lineTo(hx2, hy2);
    g.stroke();
    g.strokeStyle = '#eef7ff';
    g.lineWidth = 2.1;
    g.beginPath();
    g.moveTo(hx2, hy2);
    g.lineTo(hx2 + Math.cos(a) * 14, hy2 + Math.sin(a) * 14);
    g.stroke();
    g.strokeStyle = C.lemon;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(hx2 - Math.sin(a) * 2.6, hy2 + Math.cos(a) * 2.6);
    g.lineTo(hx2 + Math.sin(a) * 2.6, hy2 - Math.cos(a) * 2.6);
    g.stroke();
    if (Hh.hurt > 0) {
      g.globalAlpha = Hh.hurt * 0.55 * (this.lowFlash ? 0.4 : 1);
      g.fillStyle = '#fff';
      g.beginPath();
      g.ellipse(0, -18, 8, 15, 0, 0, TAU);
      g.fill();
    }
    g.restore();
    if (st === 'ko' && t - Hh.koAt < 2.5 && alpha > 0.5) {
      g.save();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `${Math.round(7 * s + 3)}px ${FONT_DISPLAY}`;
      g.fillStyle = C.lemon;
      for (let i = 0; i < 3; i++) {
        const an = t * 5 + (i * TAU) / 3;
        g.fillText('★', x - 28 * s + Math.cos(an) * 7 * s, y - 8 * s + Math.sin(an) * 3 * s);
      }
      g.restore();
    }
  }

  drawChair(g, x, y, s) {
    g.save();
    g.strokeStyle = C.dim;
    g.globalAlpha = 0.7;
    g.lineWidth = 2;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(x - 7 * s, y - 9 * s);
    g.lineTo(x + 6 * s, y - 9 * s);
    g.moveTo(x - 6 * s, y - 9 * s);
    g.lineTo(x - 6 * s, y);
    g.moveTo(x + 5 * s, y - 9 * s);
    g.lineTo(x + 5 * s, y);
    g.moveTo(x - 7 * s, y - 9 * s);
    g.lineTo(x - 7 * s, y - 24 * s);
    g.moveTo(x - 7 * s, y - 18 * s);
    g.lineTo(x - 1 * s, y - 18 * s);
    g.stroke();
    g.restore();
  }

  drawMonster(g, x, y, R, M, L) {
    const t = this.t;
    if (M.dead) {
      const k = (t - M.deadAt) / 0.45;
      if (k < 1) {
        g.save();
        g.translate(x, y);
        const sc = (1 + 0.35 * Math.sin(Math.min(1, k * 2) * Math.PI * 0.5)) * (1 - ease(k));
        g.scale(Math.max(0.01, sc), Math.max(0.01, sc));
        this.drawMonsterBody(g, M, R);
        g.globalAlpha = 0.7 * (this.lowFlash ? 0.4 : 1);
        g.fillStyle = '#fff';
        g.beginPath();
        g.arc(0, 0, R, 0, TAU);
        g.fill();
        g.restore();
        return;
      }
      this.drawLoot(g, x, y + R * 0.45, R, L);
      return;
    }
    const won = L.status === 'failed';
    const laughing = won || t - M.laugh < 1.4;
    const bob = Math.sin(t * 2.1 + M.phase) * R * 0.07 - (laughing ? Math.abs(Math.sin(t * 9)) * R * 0.16 : 0);
    const sq = 1 + M.flinch * 0.18;
    const big = won ? 1.12 : 1;
    g.save();
    g.translate(x + M.kx, y + bob);
    g.scale(sq * big, (2 - sq) * big);
    if (M.shape === 'ghost') g.globalAlpha *= 0.55 + 0.45 * Math.abs(Math.sin(t * 1.3 + M.phase)); // flaky
    this.drawMonsterBody(g, M, R);
    if (M.flash > 0) {
      g.globalAlpha = M.flash * 0.7;
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(0, 0, R * 0.92, 0, TAU);
      g.fill();
    }
    g.restore();
    if (won) {
      // the monster kept the field: a crown
      const cy = y + bob - R * 1.15 * big;
      const cs = R * 0.5;
      g.fillStyle = C.lemon;
      g.beginPath();
      g.moveTo(x - cs, cy + cs * 0.5);
      g.lineTo(x - cs, cy - cs * 0.3);
      g.lineTo(x - cs * 0.5, cy + cs * 0.1);
      g.lineTo(x, cy - cs * 0.5);
      g.lineTo(x + cs * 0.5, cy + cs * 0.1);
      g.lineTo(x + cs, cy - cs * 0.3);
      g.lineTo(x + cs, cy + cs * 0.5);
      g.closePath();
      g.fill();
    } else if (L.status === 'running' && (M.shield > 0 || SHARE * 0.95 - M.dealt - M.inflight < 1)) {
      // LAST STAND: the monster holds until the worker is really done
      g.save();
      g.strokeStyle = C.cyan;
      g.globalAlpha = 0.35 + 0.5 * M.shield;
      g.lineWidth = 1.5;
      g.setLineDash([6, 4]);
      g.lineDashOffset = -t * 24;
      g.beginPath();
      g.arc(x + M.kx, y, R * 1.3, 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.restore();
    }
  }

  // one body per task type (eyes look left, at the hero)
  drawMonsterBody(g, M, R) {
    const t = this.t;
    const c = M.color;
    const ph = M.phase;
    const blink = (t + ph) % 3.4 < 0.12;
    const eye = (ex, ey, er) => {
      g.fillStyle = '#fff';
      g.beginPath();
      g.ellipse(ex, ey, er, blink ? er * 0.15 : er, 0, 0, TAU);
      g.fill();
      if (blink) return;
      g.fillStyle = '#0b0717';
      g.beginPath();
      g.arc(ex - er * 0.35, ey + er * 0.1, er * 0.5, 0, TAU);
      g.fill();
    };
    const body = () => {
      const gr = g.createRadialGradient(-R * 0.3, -R * 0.35, R * 0.1, 0, 0, R * 1.2);
      gr.addColorStop(0, c);
      gr.addColorStop(1, '#1a0f35');
      g.fillStyle = gr;
    };
    switch (M.shape) {
      case 'wisp': {
        body();
        g.save();
        g.globalAlpha *= 0.88;
        for (const [dx, dy, r] of [[-0.38, 0.12, 0.58], [0.22, -0.18, 0.66], [0.15, 0.36, 0.52]]) {
          g.beginPath();
          g.arc(R * (dx + 0.06 * Math.sin(t * 1.7 + dx * 5 + ph)), R * (dy + 0.05 * Math.cos(t * 1.3 + dy * 4)), R * r, 0, TAU);
          g.fill();
        }
        g.restore();
        eye(-R * 0.28, -R * 0.08, R * 0.17);
        eye(R * 0.12, -R * 0.12, R * 0.17);
        break;
      }
      case 'golem': {
        body();
        roundRect(g, -R * 0.8, -R * 0.85, R * 1.6, R * 1.7, R * 0.18);
        g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.22)';
        g.lineWidth = 1;
        g.beginPath();
        for (let i = 1; i < 4; i++) {
          g.moveTo(-R * 0.8 + i * R * 0.4, -R * 0.85);
          g.lineTo(-R * 0.8 + i * R * 0.4, R * 0.85);
          g.moveTo(-R * 0.8, -R * 0.85 + i * R * 0.425);
          g.lineTo(R * 0.8, -R * 0.85 + i * R * 0.425);
        }
        g.stroke();
        eye(-R * 0.15, -R * 0.25, R * 0.28);
        break;
      }
      case 'page': {
        g.fillStyle = '#efe7ff';
        g.beginPath();
        g.moveTo(-R * 0.75, -R * 0.9);
        g.lineTo(R * 0.4, -R * 0.9);
        g.lineTo(R * 0.75, -R * 0.55);
        g.lineTo(R * 0.75, R * 0.9);
        g.lineTo(-R * 0.75, R * 0.9);
        g.closePath();
        g.fill();
        g.strokeStyle = c;
        g.lineWidth = Math.max(1.5, R * 0.1);
        g.stroke();
        g.fillStyle = c;
        g.beginPath();
        g.moveTo(R * 0.4, -R * 0.9);
        g.lineTo(R * 0.4, -R * 0.55);
        g.lineTo(R * 0.75, -R * 0.55);
        g.closePath();
        g.fill();
        g.strokeStyle = 'rgba(90,70,140,0.28)';
        g.lineWidth = 1;
        g.beginPath();
        for (const ly of [0.28, 0.48, 0.68]) {
          g.moveTo(-R * 0.55, R * ly);
          g.lineTo(R * 0.55, R * ly);
        }
        g.stroke();
        eye(-R * 0.32, -R * 0.3, R * 0.15);
        eye(R * 0.12, -R * 0.3, R * 0.15);
        g.strokeStyle = '#0b0717';
        g.lineWidth = Math.max(1.2, R * 0.08);
        g.beginPath();
        g.moveTo(-R * 0.52, -R * 0.56);
        g.lineTo(-R * 0.18, -R * 0.44);
        g.moveTo(R * 0.32, -R * 0.56);
        g.lineTo(-R * 0.02, -R * 0.44);
        g.stroke();
        break;
      }
      case 'slime': {
        const w = 1 + 0.08 * Math.sin(t * 4 + ph);
        body();
        g.beginPath();
        g.moveTo(-R * w, R * 0.7);
        g.quadraticCurveTo(-R * w, (-R * 0.95) / w, 0, (-R * 0.95) / w);
        g.quadraticCurveTo(R * w, (-R * 0.95) / w, R * w, R * 0.7);
        g.closePath();
        g.fill();
        g.fillStyle = 'rgba(255,255,255,0.7)';
        g.fillRect(-R * 0.5, -R * 0.55, R * 0.16, R * 0.16);
        g.fillRect(-R * 0.3, -R * 0.68, R * 0.11, R * 0.11);
        eye(-R * 0.3, -R * 0.05, R * 0.16);
        eye(R * 0.12, -R * 0.05, R * 0.16);
        break;
      }
      case 'tangle': {
        g.strokeStyle = c;
        g.lineWidth = Math.max(2, R * 0.2);
        g.lineCap = 'round';
        for (let i = -1; i <= 1; i++) {
          const sway = Math.sin(t * 2.6 + i * 1.4 + ph) * R * 0.22;
          g.beginPath();
          g.moveTo(i * R * 0.3, R * 0.85);
          g.bezierCurveTo(i * R * 0.9 + sway, R * 0.3, -i * R * 0.6 - sway, -R * 0.1, i * R * 0.45 + sway, -R * 0.6);
          g.stroke();
          g.fillStyle = c;
          g.beginPath();
          g.arc(i * R * 0.45 + sway, -R * 0.62, R * 0.2, 0, TAU);
          g.fill();
          eye(i * R * 0.45 + sway - R * 0.04, -R * 0.64, R * 0.09);
        }
        break;
      }
      case 'bug': {
        g.strokeStyle = '#2a1a4d';
        g.lineWidth = Math.max(1.2, R * 0.09);
        g.beginPath();
        for (let i = 0; i < 3; i++) {
          const sw = Math.sin(t * 10 + i * 2 + ph) * R * 0.12;
          const lx = -R * 0.35 + i * R * 0.4;
          g.moveTo(lx, R * 0.2);
          g.lineTo(lx - R * 0.15 + sw, R * 0.8);
        }
        g.stroke();
        body();
        g.beginPath();
        g.ellipse(R * 0.1, 0, R * 0.85, R * 0.6, 0, 0, TAU);
        g.fill();
        g.strokeStyle = 'rgba(11,7,23,0.5)';
        g.lineWidth = 1.2;
        g.beginPath();
        g.moveTo(R * 0.1, -R * 0.6);
        g.lineTo(R * 0.1, R * 0.6);
        g.stroke();
        g.fillStyle = '#2a1a4d';
        g.beginPath();
        g.arc(-R * 0.78, R * 0.05, R * 0.32, 0, TAU);
        g.fill();
        g.strokeStyle = c;
        g.lineWidth = 1.2;
        g.beginPath();
        g.moveTo(-R * 0.9, -R * 0.2);
        g.lineTo(-R * 1.2, -R * 0.6 + Math.sin(t * 6 + ph) * R * 0.1);
        g.moveTo(-R * 0.75, -R * 0.25);
        g.lineTo(-R * 0.9, -R * 0.75 + Math.cos(t * 6 + ph) * R * 0.1);
        g.stroke();
        eye(-R * 0.86, 0, R * 0.12);
        break;
      }
      case 'ghost': {
        body();
        g.beginPath();
        g.moveTo(-R * 0.8, R * 0.75);
        g.lineTo(-R * 0.8, -R * 0.1);
        g.arc(0, -R * 0.1, R * 0.8, Math.PI, 0);
        g.lineTo(R * 0.8, R * 0.75);
        for (let i = 0; i < 4; i++) g.quadraticCurveTo(R * 0.8 - (i + 0.5) * R * 0.4, R * (0.98 + 0.07 * Math.sin(t * 5 + i)), R * 0.8 - (i + 1) * R * 0.4, R * 0.75);
        g.closePath();
        g.fill();
        g.fillStyle = '#0b0717';
        g.beginPath();
        g.ellipse(-R * 0.3, -R * 0.15, R * 0.13, R * 0.2, 0, 0, TAU);
        g.ellipse(R * 0.1, -R * 0.15, R * 0.13, R * 0.2, 0, 0, TAU);
        g.fill();
        break;
      }
      case 'mimic': {
        const open = 0.5 + 0.5 * Math.sin(t * 3 + ph);
        body();
        roundRect(g, -R * 0.75, -R * 0.55, R * 1.5, R * 1.1, R * 0.15);
        g.fill();
        g.fillStyle = '#e9d9b0';
        g.beginPath();
        g.ellipse(-R * 0.8, 0, R * 0.17, R * 0.6, 0, 0, TAU);
        g.ellipse(R * 0.8, 0, R * 0.17, R * 0.6, 0, 0, TAU);
        g.fill();
        g.fillStyle = '#0b0717';
        g.fillRect(-R * 0.5, R * 0.02, R * 1.0, R * 0.34 * open + 1);
        g.fillStyle = '#fff';
        g.beginPath();
        for (let i = 0; i < 5; i++) {
          const tx = -R * 0.5 + i * R * 0.2;
          g.moveTo(tx, R * 0.02);
          g.lineTo(tx + R * 0.1, R * 0.16);
          g.lineTo(tx + R * 0.2, R * 0.02);
        }
        g.fill();
        eye(-R * 0.3, -R * 0.28, R * 0.14);
        eye(R * 0.15, -R * 0.28, R * 0.14);
        break;
      }
      default: {
        // imp: a nitpicker with a monocle
        g.fillStyle = c;
        g.beginPath();
        g.moveTo(-R * 0.45, -R * 0.5);
        g.lineTo(-R * 0.75, -R * 1.05);
        g.lineTo(-R * 0.15, -R * 0.7);
        g.moveTo(R * 0.45, -R * 0.5);
        g.lineTo(R * 0.75, -R * 1.05);
        g.lineTo(R * 0.15, -R * 0.7);
        g.fill();
        body();
        g.beginPath();
        g.arc(0, 0, R * 0.75, 0, TAU);
        g.fill();
        eye(-R * 0.3, -R * 0.1, R * 0.13);
        eye(R * 0.14, -R * 0.12, R * 0.1);
        g.strokeStyle = C.lemon;
        g.lineWidth = Math.max(1, R * 0.07);
        g.beginPath();
        g.arc(-R * 0.3, -R * 0.1, R * 0.23, 0, TAU);
        g.moveTo(-R * 0.3, R * 0.13);
        g.lineTo(-R * 0.36, R * 0.5);
        g.stroke();
        g.strokeStyle = '#0b0717';
        g.lineWidth = Math.max(1, R * 0.08);
        g.beginPath();
        g.arc(-R * 0.05, R * 0.25, R * 0.25, 0.3, Math.PI - 0.6);
        g.stroke();
        break;
      }
    }
  }

  // what a beaten monster leaves behind: a little pile of coins that glints now and then
  drawLoot(g, x, y, R, L) {
    const t = this.t;
    const s = clamp(R / 16, 0.45, 1.2);
    g.save();
    g.translate(x, y);
    g.scale(s, s);
    for (const [cx, cy] of [[-6, 2], [0, 2.5], [6, 2], [-3, -1.5], [3, -1.5], [0, -5]]) {
      g.fillStyle = '#ffd23f';
      g.beginPath();
      g.ellipse(cx, cy, 4.2, 2, 0, 0, TAU);
      g.fill();
      g.strokeStyle = '#7a4d00';
      g.lineWidth = 0.8;
      g.stroke();
    }
    if ((t + L.phase) % 1.8 < 0.25) {
      g.strokeStyle = '#fff';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(3, -11);
      g.lineTo(3, -5);
      g.moveTo(0, -8);
      g.lineTo(6, -8);
      g.stroke();
    }
    g.restore();
  }

  drawJudge(g) {
    const P = this.pm;
    const J = P.judge;
    const t = this.t;
    const W = this.w;
    const lanes = this.pmLanes();
    if (!lanes.length) return;
    const top = lanes[0].y;
    const bottom = lanes[lanes.length - 1].y + lanes[lanes.length - 1].h;
    const k = ease((t - J.at) / 0.6);
    const x = W / 2;
    const y = -30 + k * 58 + Math.sin(t * 1.6) * 2;
    // the scanning beam sweeps the lanes while the reviewer reads
    const sy = top + (bottom - top) * (0.5 + 0.5 * Math.sin(t * 1.3));
    g.save();
    const beam = g.createLinearGradient(0, sy - 14, 0, sy + 14);
    beam.addColorStop(0, 'rgba(163,123,255,0)');
    beam.addColorStop(0.5, 'rgba(163,123,255,0.18)');
    beam.addColorStop(1, 'rgba(163,123,255,0)');
    g.fillStyle = beam;
    g.fillRect(36, sy - 14, W - 44, 28);
    g.globalAlpha = 0.07;
    g.fillStyle = C.grape;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(36, sy);
    g.lineTo(W - 8, sy);
    g.closePath();
    g.fill();
    g.restore();
    const R = 13;
    g.save();
    g.translate(x, y);
    g.fillStyle = '#2a1f4f';
    g.beginPath();
    g.moveTo(0, -4);
    g.lineTo(-R * 1.4, R * 1.6);
    g.lineTo(R * 1.4, R * 1.6);
    g.closePath();
    g.fill();
    g.strokeStyle = C.grape;
    g.lineWidth = 1.5;
    g.stroke();
    g.fillStyle = '#3b2d6b';
    g.beginPath();
    g.arc(0, -6, R, 0, TAU);
    g.fill();
    g.stroke();
    g.fillStyle = '#fff';
    g.beginPath();
    g.ellipse(0, -6, R * 0.7, R * 0.45, 0, 0, TAU);
    g.fill();
    const look = clamp((sy - y) / 120, -1, 1);
    g.fillStyle = C.grape;
    g.beginPath();
    g.arc(0, -6 + look * 2.5, R * 0.32, 0, TAU);
    g.fill();
    g.fillStyle = '#0b0717';
    g.beginPath();
    g.arc(0, -6 + look * 2.5, R * 0.14, 0, TAU);
    g.fill();
    // the gavel comes down on every stamp
    const bonk = clamp((t - J.bonk) / 0.25, 0, 1);
    const ga = bonk < 1 ? -0.2 + Math.sin(bonk * Math.PI) * 1.2 : -0.9 + Math.sin(t * 2) * 0.1;
    g.translate(R * 1.3, R * 0.6);
    g.rotate(ga);
    g.strokeStyle = '#c9a26b';
    g.lineWidth = 2.2;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(0, -16);
    g.stroke();
    g.fillStyle = '#8a5a2b';
    g.fillRect(-6, -21, 12, 6);
    g.restore();
  }

  drawTitanStage(g, E) {
    const P = this.pm;
    const T = P.titan;
    const now = this.t;
    const tp = this.pmTitanPos();
    if (T.shatterAt != null && now - T.shatterAt > 0.05) {
      if (now - T.shatterAt < 2.2) {
        g.textAlign = 'center';
        g.font = `12px ${FONT_DISPLAY}`;
        g.fillStyle = TITAN_COLOR;
        g.globalAlpha = clamp(2.2 - (now - T.shatterAt), 0, 1);
        g.fillText(`⛙ MERGED${T.commit ? ` · ${T.commit}` : ''}`, tp.x, tp.y);
        g.globalAlpha = 1;
      }
      return;
    }
    const rise = ease((now - T.at) / 1.1);
    const y = tp.y + (1 - rise) * tp.R * 2.4;
    // branches flow from the winning heroes into the titan
    if (T.status === 'rising' || T.status === 'pending') {
      for (const L of this.pmLanes()) {
        if (!L.hero || !L.writes || (L.verdict && !L.verdict.success) || L.status !== 'completed') continue;
        const geo = this.pmGeo(L);
        const x0 = geo.hx + 10 * geo.s;
        const y0 = geo.feet - 18 * geo.s;
        g.save();
        g.strokeStyle = L.hero.color;
        g.globalAlpha = 0.28;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(x0, y0);
        g.quadraticCurveTo((x0 + tp.x) / 2, Math.min(y0, y) - 30, tp.x, y);
        g.stroke();
        for (let j = 0; j < 3; j++) {
          const u = (now * 0.6 + j / 3 + L.phase) % 1;
          const bx = (1 - u) * (1 - u) * x0 + 2 * (1 - u) * u * ((x0 + tp.x) / 2) + u * u * tp.x;
          const by = (1 - u) * (1 - u) * y0 + 2 * (1 - u) * u * (Math.min(y0, y) - 30) + u * u * y;
          g.globalAlpha = 0.85;
          g.fillStyle = L.hero.color;
          g.beginPath();
          g.arc(bx, by, 2, 0, TAU);
          g.fill();
        }
        g.restore();
      }
    }
    if (T.wall != null) {
      // blocked by uncommitted changes: a wall in front of the titan
      const wk = ease((now - T.wall) / 0.4);
      g.save();
      g.globalAlpha = wk;
      g.fillStyle = '#5a3a2a';
      const wx = tp.x - tp.R * 1.5;
      for (let r = 0; r < 4; r++) for (let c = 0; c < 2; c++) g.fillRect(wx + c * 12 + (r % 2) * 6, y - tp.R + r * tp.R * 0.5, 11, tp.R * 0.45);
      g.restore();
    }
    const beat = E && E.titan && E.beatAt ? Math.max(0, 1 - (now - E.beatAt) / 0.35) : 0;
    this.drawTitan(g, tp.x, y, tp.R, T, beat);
    if (P.integrator && !P.integrator.endAt) {
      const ih = P.integrator.hero;
      if (now - ih.swingAt > 0.42) ih.swingAt = now;
      this.drawHero(g, tp.x - tp.R * 1.25, y + tp.R * 0.95, clamp(tp.R / 40, 0.5, 1), ih, 1);
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.lemon;
      g.fillText(t('party.arena.integrate'), tp.x, y + tp.R * 1.25 + 12);
    }
    if (T.wait || (E && E.titan)) {
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      g.globalAlpha = 0.55 + 0.4 * Math.sin(now * 3);
      g.fillText(t('party.arena.titanWaits'), this.w / 2, Math.min(this.h - 8, y + tp.R * 1.25 + 12));
      g.globalAlpha = 1;
    }
  }

  drawTitan(g, x, y, R, T, beat = 0) {
    const t = this.t;
    const roar = clamp(1 - (t - T.roarAt) / 1.2, 0, 1);
    const stag = clamp(1 - (t - T.stagger) / 0.5, 0, 1);
    const denied = T.status === 'denied';
    const stone = denied ? '#3d3858' : '#2b3f66';
    const glow = denied ? C.dim : TITAN_COLOR;
    g.save();
    g.translate(x + (roar ? (Math.random() - 0.5) * 4 * roar : 0) + stag * Math.sin(t * 40) * 3, y);
    const br = 1 + Math.sin(t * 2) * 0.02 + beat * 0.05;
    g.scale(br, br);
    g.shadowColor = glow;
    g.shadowBlur = 14 + beat * 18;
    // legs and torso
    g.fillStyle = stone;
    g.fillRect(-R * 0.45, R * 0.45, R * 0.3, R * 0.6);
    g.fillRect(R * 0.15, R * 0.45, R * 0.3, R * 0.6);
    const tg = g.createLinearGradient(0, -R * 0.4, 0, R * 0.6);
    tg.addColorStop(0, denied ? '#4c4670' : '#3d5a8f');
    tg.addColorStop(1, stone);
    g.fillStyle = tg;
    g.beginPath();
    g.moveTo(-R * 0.72, -R * 0.38);
    g.lineTo(R * 0.72, -R * 0.38);
    g.lineTo(R * 0.5, R * 0.55);
    g.lineTo(-R * 0.5, R * 0.55);
    g.closePath();
    g.fill();
    g.shadowBlur = 0;
    g.strokeStyle = glow;
    g.globalAlpha = 0.7;
    g.lineWidth = 1.5;
    g.stroke();
    g.globalAlpha = 1;
    // arms (raised when it roars)
    const lift = roar * 0.9 + Math.sin(t * 1.6) * 0.06;
    for (const sd of [-1, 1]) {
      g.save();
      g.translate(sd * R * 0.72, -R * 0.3);
      g.rotate(sd * (0.25 + lift));
      g.fillStyle = stone;
      g.fillRect(-R * 0.13, 0, R * 0.26, R * 0.75);
      g.fillStyle = denied ? '#4c4670' : '#3d5a8f';
      g.fillRect(-R * 0.17, R * 0.62, R * 0.34, R * 0.24);
      g.restore();
    }
    // head
    g.fillStyle = denied ? '#4c4670' : '#3d5a8f';
    g.fillRect(-R * 0.28, -R * 0.82, R * 0.56, R * 0.44);
    g.fillStyle = roar ? C.red : glow;
    g.shadowColor = g.fillStyle;
    g.shadowBlur = 8;
    g.fillRect(-R * 0.2, -R * 0.66, R * 0.14, R * 0.06 + roar * R * 0.04);
    g.fillRect(R * 0.06, -R * 0.66, R * 0.14, R * 0.06 + roar * R * 0.04);
    g.shadowBlur = 0;
    // core: the branches converge into it (⛙)
    const pulse = 0.7 + 0.3 * Math.sin(t * 4) + beat * 0.3;
    g.strokeStyle = glow;
    g.lineWidth = 2;
    g.globalAlpha = 0.85;
    g.beginPath();
    g.moveTo(-R * 0.32, -R * 0.25);
    g.quadraticCurveTo(-R * 0.1, -R * 0.1, 0, R * 0.08);
    g.moveTo(R * 0.32, -R * 0.25);
    g.quadraticCurveTo(R * 0.1, -R * 0.1, 0, R * 0.08);
    g.moveTo(0, -R * 0.3);
    g.lineTo(0, R * 0.4);
    g.stroke();
    g.globalAlpha = 1;
    const cg = g.createRadialGradient(0, R * 0.08, 1, 0, R * 0.08, R * 0.24);
    cg.addColorStop(0, '#ffffff');
    cg.addColorStop(0.4, glow);
    cg.addColorStop(1, 'rgba(79,216,255,0)');
    g.globalAlpha = pulse;
    g.fillStyle = cg;
    g.beginPath();
    g.arc(0, R * 0.08, R * 0.24, 0, TAU);
    g.fill();
    g.globalAlpha = 1;
    // cracks (conflict / failed)
    if (T.crack) {
      g.strokeStyle = C.orange;
      g.shadowColor = C.orange;
      g.shadowBlur = 6;
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(-R * 0.5, -R * 0.3);
      g.lineTo(-R * 0.2, -R * 0.05);
      g.lineTo(-R * 0.32, R * 0.15);
      g.lineTo(R * 0.05, R * 0.35);
      g.moveTo(R * 0.55, -R * 0.2);
      g.lineTo(R * 0.25, R * 0.02);
      g.lineTo(R * 0.4, R * 0.3);
      g.stroke();
      g.shadowBlur = 0;
    }
    g.restore();
    if (roar > 0.2) {
      g.save();
      g.strokeStyle = C.red;
      for (let i = 0; i < 3; i++) {
        const k = ((t * 2 + i / 3) % 1);
        g.globalAlpha = (1 - k) * roar * 0.6;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(x, y - R * 0.6, R * (0.5 + k * 1.2), -2.4, -0.7);
        g.stroke();
      }
      g.restore();
    }
  }

  drawFieldFooter(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const now = this.t;
    const lanes = this.pmLanes();
    const total = lanes.length || 1;
    const frac = lanes.filter((L) => L.status === 'completed' || L.status === 'failed').length / total;
    // progress with backward-flowing ribs: the run is alive even between events
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(12, H - 12, W - 24, 5);
    const pg = g.createLinearGradient(12, 0, W - 12, 0);
    pg.addColorStop(0, C.pink);
    pg.addColorStop(1, C.lemon);
    g.fillStyle = pg;
    g.fillRect(12, H - 12, (W - 24) * frac, 5);
    if (!P.finale) {
      g.save();
      g.beginPath();
      g.rect(12, H - 12, W - 24, 5);
      g.clip();
      g.strokeStyle = 'rgba(255,255,255,0.14)';
      g.lineWidth = 2;
      const off = (now * 22) % 10;
      for (let x = 12 + 10 - off; x < W; x += 10) {
        g.beginPath();
        g.moveTo(x, H - 7);
        g.lineTo(x + 4, H - 12);
        g.stroke();
      }
      g.restore();
    }
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.font = `10px ${FONT_DISPLAY}`;
    if (P.stage === 'judge') {
      g.font = `bold 11px ${FONT_BODY}`;
      g.fillStyle = C.grape;
      g.globalAlpha = 0.7 + 0.3 * Math.sin(now * 3);
      g.fillText(`${t('party.arena.judging')}${'.'.repeat(1 + (Math.floor(now * 2.5) % 3))}`, W / 2, H - 18);
    } else if (P.stage === 'field') {
      if (this.pc.ever < 12 && !this.touch && this.pmLanes().some((L) => this.pmLive(L))) {
        g.globalAlpha = 0.5 + 0.3 * Math.sin(now * 4);
        g.fillStyle = C.ink;
        const hint = 'CLICK=HAMMER · HOLD=RUSH · TYPE=THROW · ⏎=BEAM · WHEEL=ROCKETS';
        g.fillText(g.measureText(hint).width < W - 24 ? hint : 'CLICK · HOLD · TYPE · ⏎ · WHEEL', W / 2, H - 18);
      } else if (now - P.lastEvent > 6) {
        g.globalAlpha = 0.55;
        g.fillStyle = C.dim;
        g.font = `11px ${FONT_BODY}`;
        g.fillText(`${t('party.arena.working')}${'.'.repeat(1 + (Math.floor(now * 2) % 3))}`, W / 2, H - 18);
      }
    } else if (P.stage === 'merge' && P.noMerge) {
      g.font = `11px ${FONT_BODY}`;
      g.fillStyle = C.dim;
      g.fillText(t('party.arena.noMerge'), W / 2, H - 18);
    }
    g.globalAlpha = 1;
    // the player's hit streak (top right)
    const S = this.pc;
    if (S.n > 1 && now - S.lastAt < 1.6) {
      const a = clamp((1.6 - (now - S.lastAt)) / 0.4, 0, 1);
      g.save();
      g.globalAlpha = a;
      g.translate(W - 14, 52);
      g.rotate(-0.05);
      const sc = 1 + S.pop * 0.35;
      g.scale(sc, sc);
      g.textAlign = 'right';
      g.font = `20px ${FONT_DISPLAY}`;
      g.lineWidth = 5;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText(`${S.n} HITS`, 0, 0);
      g.fillStyle = S.n >= 100 ? C.pink : S.n >= 50 ? C.orange : S.n >= 25 ? C.grape : S.n >= 10 ? C.lemon : C.ink;
      g.fillText(`${S.n} HITS`, 0, 0);
      g.restore();
    }
  }

  // drawn over the particles: the RAID START slam, the BOSS vignette, rank-ups, the finale
  drawPartyTop(g) {
    const P = this.pm;
    if (!P) return;
    const W = this.w;
    const H = this.h;
    const t = this.t;
    const E = this.enc && this.enc.party && this.enc.state === 'wait' ? this.enc : null;
    if (E) {
      const beat = E.beatAt ? Math.max(0, 1 - (t - E.beatAt) / 0.35) : 0;
      const vg = g.createRadialGradient(W / 2, H * 0.2, Math.min(W, H) * 0.15, W / 2, H * 0.2, Math.max(W, H) * 0.7);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(1, `rgba(255,59,92,${0.14 + beat * 0.18})`);
      g.fillStyle = vg;
      g.fillRect(0, 0, W, H);
    }
    if (P.finale) this.drawFinale(g);
    for (const L of this.pmLanes()) {
      if (!L.rank || !L.hero) continue;
      const age = t - L.rank.at;
      if (age > 3) continue;
      const geo = this.pmGeo(L);
      const k = back(age / 0.3);
      g.save();
      g.globalAlpha = clamp((3 - age) / 0.5, 0, 1);
      g.translate(geo.hx + 4, geo.feet - 40 * geo.s - age * 6);
      g.scale(k, k);
      g.textAlign = 'center';
      g.font = `12px ${FONT_DISPLAY}`;
      g.lineWidth = 4;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      const txt = `${L.rank.from} → ${L.rank.to} ▲`; // ▲, not ⬆: drawn as text, ⬆ would be a colour emoji
      g.strokeText(txt, 0, 0);
      g.fillStyle = RANK_COLORS[L.rank.to] || C.lemon;
      g.fillText(txt, 0, 0);
      g.restore();
    }
    if (P.slam) {
      const age = t - P.slam.at;
      if (age > 1.4) P.slam = null;
      else {
        const sc = 1 + (1 - ease(age / 0.25)) * 1.4;
        g.save();
        g.globalAlpha = clamp((1.4 - age) / 0.35, 0, 1);
        g.translate(W / 2, H * 0.44);
        g.scale(sc, sc);
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = `${Math.round(Math.min(34, W * 0.075))}px ${FONT_DISPLAY}`;
        g.lineWidth = 6;
        g.lineJoin = 'round';
        g.strokeStyle = '#0b0717';
        g.strokeText(P.slam.text, 0, 0);
        g.fillStyle = P.slam.color;
        g.fillText(P.slam.text, 0, 0);
        g.restore();
      }
    }
  }

  drawFinale(g) {
    const P = this.pm;
    const F = P.finale;
    const W = this.w;
    const H = this.h;
    const now = this.t;
    const age = now - F.at;
    const f = FINALE[F.status] || FINALE.done;
    g.fillStyle = `rgba(10,7,22,${0.42 * ease(age / 0.4)})`;
    g.fillRect(0, 0, W, H);
    const slam = 1 + (1 - ease(age / 0.3)) * 1.5;
    g.save();
    g.translate(W / 2, H * 0.36);
    g.scale(slam, slam);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${Math.round(Math.min(32, W * 0.07))}px ${FONT_DISPLAY}`;
    g.lineWidth = 6;
    g.lineJoin = 'round';
    g.strokeStyle = '#0b0717';
    g.strokeText(f.title, 0, 0);
    g.fillStyle = f.color;
    g.fillText(f.title, 0, 0);
    g.restore();
    if (age < 0.35) return;
    const a = ease((age - 0.35) / 0.3);
    g.globalAlpha = a;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    // one chip per task: its icon, coloured by the verdict
    const lanes = this.pmLanes();
    const cw = Math.min(30, (W - 60) / Math.max(1, lanes.length));
    lanes.forEach((L, i) => {
      const x = W / 2 + (i - (lanes.length - 1) / 2) * cw;
      const ok = L.verdict ? L.verdict.success : L.status === 'completed';
      g.font = `${Math.round(cw * 0.5)}px ${FONT_DISPLAY}`;
      g.fillStyle = '#fff';
      glyph(g, L.tp.icon || '◆', x, H * 0.36 + 36);
      g.font = `${Math.round(cw * 0.42)}px ${FONT_DISPLAY}`;
      g.fillStyle = ok ? C.mint : C.red;
      g.fillText(ok ? '✓' : '✗', x, H * 0.36 + 52);
    });
    const m = F.merge || {};
    const mergeText = m.status === 'merged' ? `⛙ MERGED${m.commit ? ` · ${String(m.commit).slice(0, 7)}` : ''}` : m.status === 'written' ? `⛙ WRITTEN BACK · ${m.n || 0} FILES` : m.status === 'kept' ? t('party.arena.kept') : m.status === 'denied' ? t('party.arena.denied') : m.status === 'conflict' ? t('party.arena.conflict') : m.status === 'blocked-dirty' ? t('party.arena.dirty') : m.status === 'failed' ? t('party.arena.mergeFailed') : P.noMerge || m.status === 'none' ? t('party.arena.noMerge') : '';
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    const tok = F.tokens ? (Number(F.tokens.in) || 0) + (Number(F.tokens.out) || 0) : 0;
    g.fillText([`✓ ${F.ok} / ${F.total}`, mergeText, tok ? `${fmtK(tok)} tok` : ''].filter(Boolean).join('  ·  '), W / 2, H * 0.36 + 72);
    g.globalAlpha = 1;
  }

  // ── approval: boss encounter ────────────────────────────────────────
  // A mutating tool (write / edit / run) waits for the user's call. The boss is staged on the
  // canvas; the readable details and the buttons live in a DOM dialog over the arena.
  // There is deliberately no timer or charge meter: the boss waits as long as you need, and
  // allowing and denying get equally sized feedback, so nothing nudges you toward "yes".
  // auto: decided by the permission mode — the boss only flashes in before it is dealt with
  // the kernel refused a move: a shield slams down over the stage with the rule's name
  shield(label) {
    this.shieldFx = { t: this.t, label };
    this.shake = Math.max(this.shake, 8);
    this.flashAll = Math.max(this.flashAll, 0.18);
    this.ring(this.w / 2, this.h * 0.42, Math.min(this.w, this.h) * 0.32, C.mint, 0.45, 6);
    this.spawn(this.w / 2, this.h * 0.42, 34, { colors: [C.mint, '#ffffff'], speed: 380, g: 500, life: 0.7 });
  }

  drawShield(g) {
    const s = this.shieldFx;
    if (!s) return;
    const age = this.t - s.t;
    if (age > 1.6) {
      this.shieldFx = null;
      return;
    }
    const slam = age < 0.14 ? 1.9 - (age / 0.14) * 0.9 : 1;
    const alpha = age > 1.2 ? 1 - (age - 1.2) / 0.4 : 1;
    const size = Math.round(Math.min(this.w, this.h) * 0.22 * slam);
    g.save();
    g.globalAlpha = alpha;
    g.fillStyle = C.mint;
    drawIcon(g, 'shield', Math.round(this.w / 2 - size / 2), Math.round(this.h * 0.42 - size / 2), size);
    g.textAlign = 'center';
    g.font = `13px ${FONT_DISPLAY}`;
    const max = Math.min(this.w - 32, 460);
    const lines = ['REFUSED'];
    let cur = '';
    for (const ch of Array.from(String(s.label || ''))) {
      if (g.measureText(cur + ch).width > max - 24) {
        lines.push(cur);
        cur = ch.trim() ? ch : '';
      } else cur += ch;
    }
    if (cur) lines.push(cur);
    const tw = Math.min(max, Math.max(...lines.map((l) => g.measureText(l).width)) + 24);
    const top = this.h * 0.42 + size / 2 + 6;
    g.fillStyle = 'rgba(0,0,0,0.8)';
    g.fillRect(Math.round(this.w / 2 - tw / 2), Math.round(top), Math.round(tw), lines.length * 18 + 8);
    g.fillStyle = C.mint;
    lines.forEach((l, i) => g.fillText(l, this.w / 2, top + 18 + i * 18));
    g.restore();
  }

  // STUCK ×n: the model repeating a failing call; a jolt and a red word over the stage
  // a plan window nearly (or fully) used up, said by the harness during the turn
  limit(text, reached) {
    this.shake = Math.max(this.shake, reached ? 10 : 4);
    this.flashAll = Math.max(this.flashAll, reached ? 0.14 : 0.06);
    this.pop(this.w / 2, this.h * 0.26, text, reached ? C.red : C.orange, reached ? 24 : 18);
  }

  stuck(n) {
    this.shake = Math.max(this.shake, 6 + Math.min(10, n * 2));
    this.flashAll = Math.max(this.flashAll, 0.12);
    this.pop(this.w / 2, this.h * 0.32, `STUCK ×${n}`, C.red, 22 + Math.min(10, n * 2));
  }

  // equip: the equipment whose tool asks (its emblem becomes the RELIC WARDEN's face)
  encounterStart({ tool, name, color, risk, target, auto = false, worker = null, id = null, equip = null }) {
    // party mode: the boss shows up on the asking worker's lane (or as the MERGE TITAN); the field
    // keeps moving above the dialog instead of cutting to the boss scene
    if (this.pm && !this.pm.done) return this.pmEncounter({ tool, name, color, risk, target, auto, worker, id });
    this.enc = { tool, name, color, risk, target, equip, born: this.t, state: 'wait', resolvedAt: 0, decision: null, beatT: auto ? 9 : 0.2, auto };
    this.lockUntil = 0;
    this.setScene('boss');
    this.shake = Math.max(this.shake, auto ? 3 : risk === 'high' ? 12 : 7);
    this.flashAll = Math.max(this.flashAll, auto ? 0.12 : 0.3);
  }

  encounterResolve(decision, { auto = false, label = '' } = {}) {
    const E = this.enc;
    if (!E || E.state !== 'wait') return;
    if (auto && E.party) return; // party auto-decisions never open a boss; this one belongs to a real decision
    E.state = decision === 'deny' ? 'dodge' : 'parry';
    E.decision = decision;
    E.resolvedAt = this.t;
    if (E.party) {
      this.pmEncounterDone(E, decision, label);
      return;
    }
    const { x, y, R } = this.encounterPos();
    if (E.state === 'parry') {
      this.flashAll = Math.max(this.flashAll, 0.55);
      this.ring(x, y, R * 3, '#ffffff', 0.5, 8);
      this.ring(x, y, R * 2, C.lemon, 0.4, 5);
      this.spawn(x, y + R * 0.6, 60, { colors: [C.lemon, '#fff', E.color], speed: 420, g: 300, life: 0.9 });
      this.spawn(x, y, 24, { kind: 'debris', colors: [E.color, '#2a1a4d'], speed: 300, g: 900, life: 1.2, size: 3 });
      this.shake = Math.max(this.shake, 12);
      this.hitstopReq(0.09);
      this.pop(x, y + R + 18, label || (decision === 'always' ? 'TRUSTED PARRY!' : 'PARRY!'), C.lemon, auto ? 20 : 26);
    } else {
      this.shake = Math.max(this.shake, 6);
      this.pop(this.w * 0.25, y + R + 18, label || 'DODGE!', C.cyan, auto ? 20 : 26);
      this.spawn(this.w * 0.2, y + R, 30, { colors: [C.cyan, '#fff'], speed: 260, g: 0, life: 0.6, angle: Math.PI, spread: 0.8 });
    }
    this.lockUntil = this.t + (auto ? 0.45 : 0.9);
    // back to the fight when a raid is still running (the raid holds the stage, so 'tool' would
    // leave the arena parked on the resolved boss until the raid ends). A result screen already waiting
    // stays next (an AUTO-PARRY resolves 0.3 s late; a fast turn may have ended meanwhile)
    if (this.queued !== 'clear') this.queued = this.raidActive ? 'workflow' : 'tool';
  }

  // drop the encounter without a verdict (switched to another session)
  encounterDismiss() {
    const party = this.enc && this.enc.party;
    this.enc = null;
    if (party && this.pm && !this.pm.done) return; // the party field stays; only the boss leaves
    this.lockUntil = 0;
    this.queued = null;
    this.setScene('idle');
  }

  encounterClose() {
    if (!this.enc) return;
    if (this.enc.state === 'wait') this.enc.state = 'dodge';
    this.enc.resolvedAt = this.enc.resolvedAt || this.t;
    if (this.scene === 'boss') this.request(this.raidActive ? 'workflow' : 'tool');
  }

  encounterPos() {
    const R = Math.max(22, Math.min(this.w * 0.09, this.h * 0.11));
    return { x: this.w / 2, y: 26 + R * 1.25, R };
  }

  updateEncounter(dt) {
    const E = this.enc;
    if (!E) return;
    if (E.state === 'wait' && (this.scene === 'boss' || (E.party && this.scene === 'party'))) {
      E.beatT -= dt;
      if (E.beatT <= 0) {
        E.beatT = E.risk === 'high' ? 0.5 : 0.75;
        this.sfx.encounterBeat(E.risk);
        E.beatAt = this.t;
      }
      if (!E.party && Math.random() < (E.risk === 'high' ? 0.6 : 0.3)) {
        const { x, y, R } = this.encounterPos();
        this.spawn(x + (Math.random() - 0.5) * R * 1.6, y + R * 0.5, 1, { colors: [E.color, C.orange], speed: 40, g: -120, life: 0.8, size: 2 });
      }
    }
    if (E.state !== 'wait' && this.t - E.resolvedAt > 1.2 && (E.party || this.scene !== 'boss')) this.enc = null;
  }

  drawEncounter(g) {
    const E = this.enc;
    if (!E) return;
    const { w: W, h: H } = this;
    const { x, y, R } = this.encounterPos();
    const beat = E.beatAt ? Math.max(0, 1 - (this.t - E.beatAt) / 0.35) : 0;
    // red vignette pulsing with the heartbeat
    const vg = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.2, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, `rgba(255,59,92,${0.18 + beat * 0.22})`);
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);

    let k = 1;
    let dx = 0;
    let dy = 0;
    const since = this.t - E.resolvedAt;
    if (E.state === 'parry') {
      k = 1 - ease(since / 0.6) * 0.45;
      dy = -ease(since / 0.4) * R * 0.5;
    } else if (E.state === 'dodge') {
      dx = Math.sin(clamp(since / 0.25, 0, 1) * Math.PI) * -R * 0.8;
    }
    const breathe = 1 + Math.sin(this.t * (E.risk === 'high' ? 6 : 3)) * 0.04 + beat * 0.06;
    g.save();
    g.translate(x + dx, y + dy);
    g.scale(k * breathe, k * breathe);
    g.shadowColor = E.color;
    g.shadowBlur = 20 + beat * 20;
    if (E.tool === 'run_command') this.drawDragon(g, R, E.color);
    else if (E.tool === 'write_file') this.drawGolem(g, R, E.color);
    else if (/^(use_equipment|mcp):/.test(String(E.tool || ''))) {
      if (isKrakenEquip(E.equip)) this.drawKraken(g, R, E.color, E.risk);
      else this.drawWarden(g, R, E.color, E.equip);
    }
    else this.drawHydra(g, R, E.color);
    g.restore();

    // dodge: the claw swipes that miss
    if (E.state === 'dodge' && since < 0.5) {
      g.save();
      g.strokeStyle = C.red;
      g.lineCap = 'round';
      for (let i = 0; i < 3; i++) {
        const kk = clamp((since - i * 0.04) / 0.22, 0, 1);
        if (kk <= 0) continue;
        g.globalAlpha = 1 - kk;
        g.lineWidth = 6;
        g.beginPath();
        g.moveTo(W * 0.15 + i * 18, y - R + i * 14);
        g.quadraticCurveTo(W * 0.5, y + R * 1.6, W * (0.15 + 0.7 * kk) + i * 18, y + R * 0.4 + i * 14);
        g.stroke();
      }
      g.restore();
    }

    g.textAlign = 'left';
    g.font = `13px ${FONT_DISPLAY}`;
    g.fillStyle = C.red;
    glyphText(g, '⚠ BOSS ENCOUNTER', 12, 22);
    g.textAlign = 'right';
    g.font = `11px ${FONT_DISPLAY}`;
    g.fillStyle = E.color;
    g.fillText(E.name, W - 12, 22);
    if (E.state === 'wait') {
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.globalAlpha = 0.5 + 0.4 * Math.sin(this.t * 3);
      g.fillStyle = C.ink;
      g.fillText('THE BOSS WAITS FOR YOUR CALL — no time limit', W / 2, y + R * 1.55 + 10);
      g.globalAlpha = 1;
    }
  }

  // REPO KRAKEN (a GitHub equipment's tool asks): a round head with two eyes in the equipment's colour and eight
  // tentacles that sway; their tips hold the marks of a repository in turn: a commit (a ringed dot), a branch
  // (a fork of three dots), a pull request (an arrow into a dot). Over the head, a small commit graph glows.
  // An original creature: it is drawn from shapes here, not from GitHub's logo.
  drawKraken(g, R, color, risk) {
    const t = this.t;
    const fast = risk === 'high' ? 1.8 : 1;
    const bob = Math.sin(t * 1.8) * R * 0.06;
    g.save();
    g.translate(0, bob);
    // tentacles behind the head: out to the left and right from the head's lower edge, curling up at the tips
    // (the BOSS window covers the lower half of the arena, so they spread sideways, not down)
    const N = 8;
    for (let k = 0; k < N; k++) {
      const u = k / (N - 1); // 0 … 1, left to right
      const side = u < 0.5 ? -1 : 1;
      const out = Math.abs(u - 0.5) * 2; // 0 in the middle, 1 at the outer ones
      const bx = (u - 0.5) * R * 1.2;
      const by = R * 0.12;
      const len = R * (0.7 + 1.0 * out);
      const SEG = 12;
      const pts = [[bx, by]];
      let dir = Math.PI / 2 - side * out * 1.45; // down in the middle, sideways at the outside
      for (let i = 1; i <= SEG; i++) {
        const f = i / SEG;
        dir -= side * (0.09 + 0.05 * out) + Math.sin(t * 2.4 * fast + k * 0.9 + f * 3) * 0.06; // curl up, and sway
        const [px, py] = pts[i - 1];
        pts.push([px + Math.cos(dir) * (len / SEG), py + Math.sin(dir) * (len / SEG)]);
      }
      g.strokeStyle = color;
      g.lineCap = 'round';
      for (let i = 0; i < SEG; i++) {
        g.lineWidth = Math.max(2, R * 0.22 * (1 - i / SEG));
        g.beginPath();
        g.moveTo(pts[i][0], pts[i][1]);
        g.lineTo(pts[i + 1][0], pts[i + 1][1]);
        g.stroke();
      }
      // suckers: small dark dots along the first half
      g.fillStyle = '#120a26';
      for (let i = 2; i < SEG / 2; i += 2) g.fillRect(pts[i][0] - 1.5, pts[i][1] - 1.5, 3, 3);
      // the tip holds a repository mark
      const [tx, ty] = pts[SEG];
      const m = (k + Math.floor(t * 0.5)) % 3;
      g.save();
      g.translate(tx, ty);
      g.shadowBlur = 0;
      g.strokeStyle = C.lemon;
      g.fillStyle = C.lemon;
      g.lineWidth = 2;
      const s = Math.max(3, R * 0.09);
      if (m === 0) {
        // a commit: a dot in a ring
        g.beginPath();
        g.arc(0, 0, s * 1.4, 0, Math.PI * 2);
        g.stroke();
        g.fillRect(-s / 2, -s / 2, s, s);
      } else if (m === 1) {
        // a branch: one dot below that forks into two above
        g.beginPath();
        g.moveTo(0, s * 1.6);
        g.lineTo(0, -s * 1.4);
        g.moveTo(0, s * 0.2);
        g.lineTo(s * 1.4, -s * 1.4);
        g.stroke();
        for (const [qx, qy] of [[0, s * 1.6], [0, -s * 1.4], [s * 1.4, -s * 1.4]]) g.fillRect(qx - s / 2, qy - s / 2, s, s);
      } else {
        // a pull request: an arrow from one dot into another
        g.fillRect(-s * 1.6 - s / 2, -s / 2, s, s);
        g.fillRect(s * 1.6 - s / 2, -s / 2, s, s);
        g.beginPath();
        g.moveTo(-s, 0);
        g.lineTo(s * 0.9, 0);
        g.moveTo(s * 0.3, -s * 0.6);
        g.lineTo(s * 0.9, 0);
        g.lineTo(s * 0.3, s * 0.6);
        g.stroke();
      }
      g.restore();
    }
    // the head: a dome in the equipment's colour, a darker band, pixel spots
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(0, -R * 0.25, R * 0.78, R * 0.66, 0, 0, Math.PI * 2);
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(18,10,38,0.35)';
    g.beginPath();
    g.ellipse(0, R * 0.12, R * 0.72, R * 0.2, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(18,10,38,0.45)';
    for (const [sx, sy] of [[-0.42, -0.62], [0.36, -0.7], [-0.15, -0.82], [0.5, -0.38], [-0.55, -0.3]]) g.fillRect(sx * R - 2, sy * R - 2, 4, 4);
    // eyes: dark sockets, lemon pupils that look side to side, a blink now and then
    const open = Math.abs(Math.sin(t * 0.8)) > 0.07 ? 1 : 0.12;
    const look = Math.sin(t * 0.7) * R * 0.06;
    for (const sx of [-1, 1]) {
      g.fillStyle = '#120a26';
      g.beginPath();
      g.ellipse(sx * R * 0.3, -R * 0.22, R * 0.17, R * 0.19 * open, 0, 0, Math.PI * 2);
      g.fill();
      if (open > 0.5) {
        g.fillStyle = C.lemon;
        g.fillRect(sx * R * 0.3 + look - R * 0.06, -R * 0.27, R * 0.12, R * 0.12);
      }
    }
    // the commit graph over the head: three nodes on a line, the newest one pulsing
    const gy = -R * 1.12;
    g.strokeStyle = C.lemon;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(-R * 0.45, gy);
    g.lineTo(R * 0.45, gy);
    g.stroke();
    for (let i = 0; i < 3; i++) {
      const nx = (i - 1) * R * 0.45;
      const pulse = i === 2 ? 1 + 0.35 * Math.sin(t * 5) : 1;
      const ns = R * 0.08 * pulse;
      g.fillStyle = i === 2 ? C.lemon : color;
      g.fillRect(nx - ns, gy - ns, ns * 2, ns * 2);
    }
    g.restore();
  }

  // RELIC WARDEN (an equipment's tool asks): a floating stone tablet in the equipment's colour with the
  // equipment's own emblem as its face (GitHub: the octopus), runes circling it, eyes that blink
  drawWarden(g, R, color, equip) {
    const t = this.t;
    const bob = Math.sin(t * 2.2) * R * 0.06;
    g.save();
    g.translate(0, bob);
    // the tablet: an octagon, a dark core, a bright rim
    const oct = (r) => {
      g.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      g.closePath();
    };
    g.fillStyle = color;
    oct(R * 1.05);
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = '#120a26';
    oct(R * 0.88);
    g.fill();
    g.strokeStyle = color;
    g.lineWidth = 2;
    oct(R * 0.74);
    g.stroke();
    // the face: the equipment's emblem, big, pixel for pixel
    const size = Math.round(R * 1.1);
    g.fillStyle = color;
    if (!drawIcon(g, equipGlyph(equip && equip.icon), -size / 2, -size / 2, size)) drawIcon(g, '🎒', -size / 2, -size / 2, size);
    // eyes over the face: a slow blink
    const open = Math.abs(Math.sin(t * 0.9)) > 0.08 ? 1 : 0.15;
    g.fillStyle = C.lemon;
    for (const s of [-1, 1]) g.fillRect(s * R * 0.36 - R * 0.07, -R * 0.62, R * 0.14, R * 0.1 * open);
    g.restore();
    // runes circling the tablet
    for (let i = 0; i < 6; i++) {
      const a = t * 1.3 + (i * Math.PI) / 3;
      const rx = Math.cos(a) * R * 1.45;
      const ry = Math.sin(a) * R * 0.55 + bob;
      g.globalAlpha = 0.55 + 0.45 * Math.sin(a * 2);
      g.fillStyle = i % 2 ? color : C.lemon;
      g.fillRect(rx - 3, ry - 3, 6, 6);
      g.fillRect(rx - 1, ry - 7, 2, 14);
    }
    g.globalAlpha = 1;
  }

  drawDragon(g, R, color) {
    // horned head with glowing eyes and flickering breath
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(-R, -R * 0.3);
    g.lineTo(-R * 1.25, -R * 1.1);
    g.lineTo(-R * 0.55, -R * 0.65);
    g.lineTo(0, -R * 0.9);
    g.lineTo(R * 0.55, -R * 0.65);
    g.lineTo(R * 1.25, -R * 1.1);
    g.lineTo(R, -R * 0.3);
    g.lineTo(R * 0.7, R * 0.6);
    g.lineTo(0, R);
    g.lineTo(-R * 0.7, R * 0.6);
    g.closePath();
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = C.lemon;
    for (const s of [-1, 1]) {
      g.beginPath();
      g.moveTo(s * R * 0.15, -R * 0.2);
      g.lineTo(s * R * 0.6, -R * 0.35);
      g.lineTo(s * R * 0.5, -R * 0.05);
      g.closePath();
      g.fill();
    }
    g.fillStyle = '#1a0f35';
    g.fillRect(-R * 0.35, R * 0.45, R * 0.7, R * 0.12);
    const f = 0.6 + Math.random() * 0.4;
    g.fillStyle = `rgba(255,138,61,${0.6 * f})`;
    g.beginPath();
    g.arc(0, R * 0.95, R * 0.25 * f, 0, Math.PI * 2);
    g.fill();
  }

  drawGolem(g, R, color) {
    // a body of stacked file pages
    for (let i = 0; i < 4; i++) {
      g.fillStyle = i % 2 ? color : '#c86a2a';
      g.fillRect(-R * (0.9 - i * 0.08), -R + i * R * 0.5, R * (1.8 - i * 0.16), R * 0.46);
    }
    g.shadowBlur = 0;
    g.fillStyle = '#ffe9a8';
    g.fillRect(-R * 0.45, -R * 0.75, R * 0.25, R * 0.16);
    g.fillRect(R * 0.2, -R * 0.75, R * 0.25, R * 0.16);
    g.fillStyle = 'rgba(11,7,23,0.5)';
    for (let i = 0; i < 4; i++) g.fillRect(-R * 0.6, -R * 0.4 + i * R * 0.38, R * 1.2, 2);
  }

  drawHydra(g, R, color) {
    // three swaying necks with heads
    for (let i = -1; i <= 1; i++) {
      const sway = Math.sin(this.t * 3 + i * 1.3) * R * 0.2;
      g.strokeStyle = color;
      g.lineWidth = R * 0.28;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(i * R * 0.35, R);
      g.quadraticCurveTo(i * R * 0.9 + sway, R * 0.1, i * R * 0.75 + sway, -R * 0.55);
      g.stroke();
      g.fillStyle = color;
      g.beginPath();
      g.ellipse(i * R * 0.75 + sway, -R * 0.65, R * 0.3, R * 0.22, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = C.lemon;
      g.beginPath();
      g.arc(i * R * 0.75 + sway + R * 0.1, -R * 0.7, R * 0.06, 0, Math.PI * 2);
      g.fill();
    }
  }

  // ── what a tap (click) does ─────────────────────────────────────────
  // locale keys for the scene on screen: tap = one tap, hold = a long press (null: a long press does
  // nothing more). Matches click() / clickXxx below and the rapid repeat in frame().
  tapHint() {
    const strike = { tap: 'arena.tap.strike', hold: null }; // every scene pays: a plain strike where nothing else is
    // a Cr game covers the idle arena (casino.js): its own line
    if (this.hintOver && this.scene === 'idle') return this.hintOver;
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
  click(e, repeat = false) {
    this.sfx.init();
    this.drawNow = true; // the tap shows on the next frame, even on a calm screen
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
        hit = this.clickThink(x, y);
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

  // TAP RUSH: the shared part of every tap. Counts the rush, pays base × step multiplier × (5 on a crit), and gives
  // the hit its weight by step: hit-stop, a shake that knocks the screen back from the finger, an impact flash
  // (its shape never the same twice in a row), rings, sparks, coins, a number that grows with the rush, and a
  // layered sound with coins that climb in pitch. A new step is a celebrate() of that level. With reduced motion
  // only the number, the sound and the rush counter stay.
  // opts.at: where the number goes (the SKILL CAST needle); opts.fx 'light': the scene made the big hit itself;
  // opts.mult: the scene's own multiplier (the CAST CHAIN)
  tapStrike(x, y, crit, base = 1, { at = null, fx = 'full', mult = 1 } = {}) {
    const R = this.rush;
    R.n = this.t - R.at <= RUSH_WINDOW ? R.n + 1 : 1;
    R.at = this.t;
    R.best = Math.max(R.best, R.n);
    const s = rushStage(R.n);
    const up = s > R.stage;
    R.stage = s;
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
      this.impacts.push({ x, y, born: this.t, s, crit, shape, color: col });
      if (this.impacts.length > 24) this.impacts.shift();
      this.ring(x, y, crit ? 110 : 30 + s * 16, col, 0.32, 3 + s);
      if (s >= 3 || crit) this.ring(x, y, crit ? 170 : 60 + s * 18, '#fff', 0.45, 2);
      this.spawn(x, y, crit ? 34 : 8 + s * 6, { colors: [col, '#fff', C.lemon], speed: 240 + s * 50 + (crit ? 200 : 0), g: 300, life: 0.45 });
      this.spawn(x, y, crit ? 12 : 2 + s * 2, { colors: ['#ffd23f', '#fff3a8', '#e09f1c'], kind: 'coin', speed: 320 + s * 30, g: 900, life: 1.1, angle: -Math.PI / 2, spread: 1.6 });
    }
    // the number grows with the rush (and a crit): a long rush reads as a big one
    const p = at || { x, y };
    const size = Math.round((17 + s * 5 + Math.min(8, R.n * 0.12)) * (crit ? 1.45 : 1));
    this.pop(p.x, p.y - 14, `+${fmt(amount)}${crit ? ' CRIT!' : ''}`, col, size, (Math.random() - 0.5) * 0.25);
    if (up) {
      // a new step: the slot machine's bigger win, at its level (the kinds alternate, so it is not the same twice)
      this.celebrate(s, `${st.name}!`, { sub: `×${st.mult} Cr · ${t('arena.rush.hits', { n: R.n })}`, color: stepColor(s, this.t), rainbow: s >= 5, x, y, kind: s % 2 ? 'special' : 'money' });
      if (!this.reduceMotion) this.ring(this.w / 2, this.h / 2, Math.max(this.w, this.h) * 0.7, stepColor(s, this.t), 0.6, 6);
    }
    return { amount, stage: s };
  }

  // the rush counter: the taps in a row, the multiplier, and a bar for the time left to keep it going
  drawRush(g) {
    const R = this.rush;
    if (R.n < 3 || this.t - R.at > RUSH_WINDOW) return;
    if (this.scene === 'workflow' || (this.scene === 'party' && this.pmFighting())) return; // RAID counts its own hits
    const s = R.stage;
    const left = 1 - (this.t - R.at) / RUSH_WINDOW;
    const col = stepColor(s, this.t);
    const cx = this.w / 2;
    const y = Math.min(78, this.h * 0.3);
    const beat = this.reduceMotion ? 0 : Math.max(0, 1 - (this.t - R.at) / 0.15);
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.font = `${Math.round(22 + s * 4 + beat * 6)}px ${FONT_DISPLAY}`;
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.strokeStyle = '#0b0717';
    const label = `${t('arena.rush.hits', { n: R.n })}${RUSH[s].mult > 1 ? `  ×${RUSH[s].mult}` : ''}`;
    g.strokeText(label, cx, y);
    g.fillStyle = col;
    g.fillText(label, cx, y);
    const bw = 120 + s * 14;
    g.fillStyle = 'rgba(255,255,255,0.15)';
    g.fillRect(cx - bw / 2, y + 6, bw, 4);
    g.fillStyle = col;
    g.fillRect(cx - bw / 2, y + 6, bw * left, 4);
    // the next step: how many taps to go
    const next = RUSH[s + 1];
    if (next) {
      g.font = `10px ${FONT_DISPLAY}`;
      g.fillStyle = C.dim;
      g.fillText(`NEXT ${next.name} ×${next.mult} · ${next.at - R.n}`, cx, y + 22);
    }
    g.restore();
  }

  // the impact flashes of the taps: a starburst, an X or a diamond, white-hot for a tenth of a second
  drawImpacts(g) {
    if (!this.impacts.length) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (let i = this.impacts.length - 1; i >= 0; i--) {
      const it = this.impacts[i];
      const k = (this.t - it.born) / (it.crit ? 0.22 : 0.14);
      if (k >= 1) {
        this.impacts.splice(i, 1);
        continue;
      }
      const R = (it.crit ? 46 : 18 + it.s * 6) * (0.6 + 0.6 * ease(k));
      g.globalAlpha = 1 - k;
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(it.x, it.y, R * 0.35 * (1 - k), 0, TAU);
      g.fill();
      g.strokeStyle = it.color;
      g.lineWidth = 2 + it.s * 0.6 + (it.crit ? 2 : 0);
      g.beginPath();
      const rays = it.shape === 0 ? 10 + it.s * 2 : it.shape === 1 ? 4 : 8;
      for (let r = 0; r < rays; r++) {
        const a = (r / rays) * TAU + (it.shape === 1 ? Math.PI / 4 : 0);
        const r0 = it.shape === 2 ? R * 0.55 : R * 0.3;
        const r1 = it.shape === 2 ? R * 0.8 : R * (r % 2 ? 0.8 : 1.15);
        g.moveTo(it.x + Math.cos(a) * r0, it.y + Math.sin(a) * r0);
        g.lineTo(it.x + Math.cos(a) * r1, it.y + Math.sin(a) * r1);
      }
      g.stroke();
      if (it.shape === 2) {
        g.beginPath();
        g.moveTo(it.x, it.y - R);
        g.lineTo(it.x + R * 0.6, it.y);
        g.lineTo(it.x, it.y + R);
        g.lineTo(it.x - R * 0.6, it.y);
        g.closePath();
        g.stroke();
      }
    }
    g.restore();
  }

  // ── frame ───────────────────────────────────────────────────────────
  frame(dt) {
    this.t += dt;
    const hold = this.holdScene();
    if (this.queued && this.t >= this.lockUntil && !(hold && this.queued !== hold && this.queued !== 'clear')) this.setScene(this.queued);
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
    if (this.hold && (this.scene === 'workflow' || this.scene === 'prefill' || (this.scene === 'party' && this.pmFighting()))) {
      this.hold.t -= dt;
      if (this.hold.t <= 0) {
        this.hold.t = this.scene === 'prefill' ? 0.11 : 0.085;
        this.click({ clientX: this.hold.cx, clientY: this.hold.cy }, true);
      }
    }

    const I = this.idle;
    I.kick *= Math.pow(0.08, dt);
    I.scroll += dt * (0.25 + I.kick * 2.5 + I.combo * 0.01);
    I.spin += dt * (0.6 + I.kick * 4);
    if (this.pf) this.updatePrefill(dt);
    if (this.th) this.updateThink(dt);
    if (this.wr) this.updateWrite(dt);
    if (this.wf) this.updateRaid(simDt);
    if (this.pm) this.pmUpdate(simDt, dt);
    if (this.enc) this.updateEncounter(dt);
    this.updateTools(dt);
    if (this.spells.length) this.updateSpells(simDt);
    this.updateWait();
    this.updateClear();
    this.updateParts(simDt);

    // not on screen (or covered by the DIFF panel): nothing is drawn or sent to the GPU
    if (!this.seen || this.covered) {
      this.fadeUnseen(dt);
      this.sinceDraw = 0;
      this.syncTapHint(dt);
      return;
    }
    // a calm screen is drawn CALM_FPS times a second; on the frames in between the 2D canvas keeps its picture
    // and the screen pass only draws again if its own look changed (the colour stage)
    this.sinceDraw += dt;
    const tier = typeof document !== 'undefined' ? Number(document.documentElement.dataset.tier || 0) : 0;
    const screenT = this.t * (this.lowFlash ? 0.25 : 1);
    if (!this.drawNow && this.sinceDraw < CALM_STEP && !this.everyFrame()) {
      if (this.screen.ok) this.screen.render(tier, screenT, { dpr: this.dpr, fresh: false });
      this.syncTapHint(dt);
      return;
    }
    // the time since the last drawn frame: what the drawing below moves by (dt when every frame is drawn)
    const ddt = this.sinceDraw;
    this.sinceDraw = 0;
    this.drawNow = false;

    const g = this.g;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.sea.backdrop(g, this.w, this.h, this.t, { intensity: this.scene === 'idle' && !this.cz ? 1 : 0.55, dt: ddt }); // a Cr game's table: a calmer sea

    g.save();
    if (this.shake > 0.3) {
      g.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
      this.shake *= Math.pow(0.002, ddt);
    }
    // a tap knocks the screen back from the finger; it springs back in about a tenth of a second
    if (Math.abs(this.recoil.x) + Math.abs(this.recoil.y) > 0.2) {
      g.translate(this.recoil.x, this.recoil.y);
      const k = Math.pow(0.0005, ddt);
      this.recoil.x *= k;
      this.recoil.y *= k;
    }
    g.textBaseline = 'alphabetic';
    switch (this.scene) {
      case 'idle':
        if (this.cz) this.drawCasino(g);
        else this.drawIdle(g);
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
        this.drawClear(g);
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
      default:
        break;
    }
    if (this.waitShown()) this.drawWait(g);
    if (this.spells.length) this.drawSpells(g);
    this.drawParts(g);
    this.drawImpacts(g);
    this.drawRush(g);
    if (this.scene === 'party') this.drawPartyTop(g);
    this.drawShield(g); // over every scene: a kernel refusal can come at any time
    g.restore();

    if (this.flashAll > 0) {
      g.fillStyle = `rgba(255,255,255,${this.flashAll})`;
      g.fillRect(0, 0, this.w, this.h);
    }

    if (this.wipe > 0) {
      const info = this.scene === 'party' && this.pm ? this.pmInfo() : SCENES[this.scene];
      const k = 1 - this.wipe;
      g.save();
      g.globalAlpha = this.wipe * 0.22;
      g.fillStyle = info.color;
      g.fillRect(0, 0, this.w, this.h);
      g.globalAlpha = this.wipe * 0.55;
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
    this.syncTapHint(dt);
  }

  // while the arena is not drawn, what the drawing runs down still runs down by the time (the scene wipe, the
  // shake, the recoil), so coming back shows the present instead of replaying them. The rings, floating numbers
  // and tap flashes are dropped by their age when they are drawn next.
  fadeUnseen(dt) {
    this.wipe = Math.max(0, this.wipe - dt * 3.5);
    if (this.shake > 0.3) this.shake *= Math.pow(0.002, dt);
    if (Math.abs(this.recoil.x) + Math.abs(this.recoil.y) > 0.2) {
      const k = Math.pow(0.0005, dt);
      this.recoil.x *= k;
      this.recoil.y *= k;
    }
  }

  // true while something on the arena moves fast: then it is drawn on every animation frame. Calm (false):
  // IDLE, RESULT after its entrance, and any scene while it shows the WAITING box, with no effect running.
  // The rainbow colour stages alone do not make every frame drawn: the monitor pass (screen.js) turns their colours on
  // every frame by itself, without the 2D canvas being drawn or copied again
  everyFrame() {
    if (this.wipe > 0 || this.flashAll > 0 || this.hitstop > 0 || this.shake > 0.3 || this.hold || this.shieldFx) return true;
    if (Math.abs(this.recoil.x) + Math.abs(this.recoil.y) > 0.2) return true;
    if (this.parts.length || this.rings.length || this.pops.length || this.impacts.length || this.spells.length) return true;
    if (this.idle.kick > 0.02) return true; // typing: the crystal answers each key
    if (this.rush.n >= 3 && this.t - this.rush.at <= RUSH_WINDOW) return true; // the TAP RUSH bar runs down
    if (this.scene === 'idle') return !!this.cz; // a Cr game's table: its bulbs and beams move all the time
    if (this.scene === 'clear') return !this.res || this.t - this.res.born < CLEAR_INTRO;
    return !this.waitShown();
  }
}
mixin(Arena, ArenaIdle, ArenaPrefill, ArenaThink, ArenaWrite, ArenaCards, ArenaSpells, ArenaSolo, ArenaParty, ArenaPartyFight);
