// The Swarm board on the arena (scene 'swarm'), built from the swarm.* events of the demo (server/swarm/index.js) and of
// a Swarm session turn (server/swarm/run.js).
//   top     the GOAL CORE, a turning polyhedron. Every posted task puts a plate of armour on it; a finished task breaks
//           its plate; a merge hits it straight (a scar stays, a flash, a short freeze). Its HP is the share of tasks
//           still open: it never reaches 0 while a task is open. With one or two tasks left it glows red and shakes.
//   middle  the agents as drones, in their provider's colour with their role: an aura while they work, a turning ring
//           while they hold files, what they say in a bubble. A command an agent ran flies to the core (its colour and
//           shape by the kind of command; a failed one falls short). An artifact handed on flies as an orb from one
//           agent to the next: hand-offs within SYNERGY_WINDOW seconds count up SYNERGY ×2 … ×4. A move the kernel
//           accepted is a green laser to the task's star; a refused move, a fenced command, stray files and a merge
//           that failed are a blue hexagon shield the move bounces off.
//   bottom  the tasks as a constellation (a star each, their waits as lines), the goal's checklist and the check
//           command's gauge.
// Taps on the core throw the arena's weapons; TAP RUSH pays as in every scene. The core loses HP only by finished tasks,
// so the damage of the taps is stored as FINISH CHARGE (×1.5 … ×5), paid at the next merge or at the end. A gold orb
// (LUCKY DATA) crosses every ORB_GAP seconds: a tap on it pays and cheers every agent. A tap on an agent cheers it.
// At the end the checklist (or the tasks) is counted one row at a time; then the core breaks and the payout finale
// runs (the goal met), or the rows still open stay on screen (a near miss).
// Joining a Swarm already under way (quiet, or an event marked restored) sets the state only: no sound or effect.
// The drawing is in swarm-draw.js, the sounds and the music in audio-swarm.js (sfx.swarm).
import { C, fmt } from './theme.js';
import { api } from './api.js';
import { t } from './i18n.js';
import { Armory } from './weapons.js';
import { PROVIDERS, HERO_PALETTE, WEAPON_CYCLE, heroName, stepOf, clamp, pick } from './arena-common.js';
import { drawSwarm, drawSwarmTop, makeScar, ROLE_ICON, CMD_LOOK, BUFF_LOOK, WORKING, GOLD } from './swarm-draw.js';
import { spawnWave, reinforceWave, pickClusterTarget, pierceSweep, blastArea, wipeWave, updateWaves, waveZone } from './swarm-waves.js';

export function swarmRecoveryCard(sessionId, turnId) {
  const card = document.createElement('div');
  card.className = 'swarm-card sw-resume';
  const title = document.createElement('b');
  title.textContent = t('orch.sw.interrupted');
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  status.textContent = t('orch.sw.resumeCheck');
  card.append(title, status);
  const route = `/api/sessions/${sessionId}/swarm/resume`;
  api('GET', `${route}?turn=${encodeURIComponent(turnId)}`).then(({ recovery }) => {
    if (!recovery?.resumable) {
      status.textContent = recovery?.message || t('orch.sw.resumeUnavailable');
      return;
    }
    status.textContent = '';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    button.textContent = t('orch.sw.continue');
    card.append(button);
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await api('POST', route, { turn: turnId });
        button.remove();
        status.textContent = t('orch.sw.continued');
      } catch (err) {
        status.textContent = err.message;
        const checked = await api('GET', `${route}?turn=${encodeURIComponent(turnId)}`).catch(() => null);
        if (checked?.recovery?.resumable) button.disabled = false;
        else button.remove();
      }
    });
  }).catch(() => { status.textContent = t('orch.sw.resumeUnavailable'); });
  return card;
}

// FINISH CHARGE: the tap damage stored, and the multiplier it gives at each step
export const CHARGE = [{ at: 0, m: 1 }, { at: 40, m: 1.5 }, { at: 120, m: 2 }, { at: 260, m: 3 }, { at: 480, m: 4 }, { at: 800, m: 5 }];
const CHARGE_TOP = 1000;
export const CHAIN_STEPS = [0, 8, 18, 32, 50, 75];
export const CHAIN_WINDOW = 3.8; // seconds: hits within this window keep the team CHAIN climbing
export const SYNERGY_WINDOW = 60; // seconds: a hand-off within this time of the last one counts the SYNERGY up
export const SYNERGY_MAX = 4;
export const ORB_GAP = [18, 36]; // seconds between two gold orbs (a random time in this range)
const ORB_FIRST = [8, 14];
const BUFF_KINDS = ['atk', 'haste', 'crit', 'sync'];
const ROLE_SHOT = { scout: 'lint', db: 'git', fixer: 'build', tester: 'test', free: 'run' };
const FAIL_DONE = new Set(['done', 'failed', 'cancelled']);
const rand = (a, b) => a + Math.random() * (b - a);

// the kind of a command, for its shot's colour and shape (swarm-draw.js CMD_LOOK)
export function cmdKind(cmd) {
  const s = String(cmd || '').toLowerCase();
  if (/\b(test|jest|vitest|mocha|pytest|cargo test|go test)\b|simulate|server-test|check\.js/.test(s)) return 'test';
  if (/^\s*git\b|\bgit (merge|commit|diff|log|status|add|checkout|rebase)\b/.test(s)) return 'git';
  if (/\b(lint|eslint|prettier|tsc|clippy|ruff|i18n-check)\b/.test(s)) return 'lint';
  if (/\b(build|webpack|vite|esbuild|rollup|make|cargo build|compile)\b/.test(s)) return 'build';
  if (/\b(install|npm i|pnpm add|yarn add|pip)\b/.test(s)) return 'install';
  if (/^\s*(rg|grep|cat|ls|find|fd|head|tail|sed -n|less|type|dir)\b/.test(s)) return 'read';
  return 'run';
}

// the provider of an agent, from its model's label and ref (arena-common.js PROVIDERS)
function providerOf(text) {
  const s = String(text || '').toLowerCase();
  if (/claude/.test(s)) return 'claude-code';
  if (/codex/.test(s)) return 'codex';
  if (/grok/.test(s)) return 'grok';
  if (/gemini/.test(s)) return 'gemini';
  if (/deepseek/.test(s)) return 'deepseek';
  if (/ollama/.test(s)) return 'ollama';
  if (/gpt|openai/.test(s)) return 'openai';
  if (/mock|stand-in/.test(s)) return 'mock';
  return '';
}

export class SwarmBoard {
  // hooks (main.js): refusal(error) → the kernel's rule in words; quiet() → true while a joined session catches up;
  // onWin() → the cut-in; onPayout(total, tier) → the payout finale (BIG WIN / MEGA WIN / GRAND JACKPOT)
  constructor(arena, hooks = {}) {
    this.a = arena;
    this.hooks = hooks;
    this.quiet = false;
    this.goal = '';
    this.kernel = null;
    this.agents = new Map();
    this.tasks = new Map();
    this.says = new Map(); // agent → { text, at }
    this.lasers = [];
    this.beams = []; // flashy combat lasers and super-lasers from workers to the core
    this.beamCount = 0;
    this.relays = [];
    this.shots = [];
    this.shields = [];
    this.buffBeams = [];
    this.orbs = [];
    this.banners = [];
    this.enemies = [];
    this.enemyBlasts = [];
    this.wave = 0;
    this.kills = 0;
    this.multiKills = 0;
    this.wipes = 0;
    this.waveText = '';
    this.waveAt = -99;
    this.waveCooldown = 0;
    this.boss = { active: false, phase: 'hidden', born: 0, landAt: 0, fireAt: 0, detonateAt: 0, detonatedAt: -99, landed: false, fired: false, detonated: false, kind: null, y: -90, retreat: false, burstAt: -99, dyingProg: 0, boomT: 0, boomCount: 0, booms: [] };
    this.cam = { shake: 0, zoom: 0, rot: 0 };
    this.maxShake = 0;
    this.cutin = null;
    this.cutinAt = -99;
    this.cutinCount = 0;
    this.crossfire = null;
    this.crossfireAt = -99;
    this.crossfireCount = 0;
    this.overdrive = 0; // 0..100: fills from team buffs, relays & chain → triggers CROSSFIRE BURST!!
    this.buffCount = 0;
    this.supportT = 1.1;
    this.chain = { n: 0, at: -99, best: 0, stage: 0, pop: 0 };
    this.startedCutin = false;
    this.lastMoveAt = -99;
    this.armory = new Armory();
    this.core = { spin: 0, kx: 0, kv: 0, flash: 0, heat: 0, hp: 1, scars: [], dead: false, deadAt: 0 };
    this.charge = 0;
    this.synergy = { n: 0, at: -99, best: 1, shown: 1 };
    this.moves = 0;
    this.refused = 0;
    this.merges = 0;
    this.criteria = [];
    this.checkCmd = '';
    this.check = null;
    this.fixRounds = 0;
    this.verdicts = null;
    this.verifying = false;
    this.verifyAt = 0;
    this.ended = null;
    this.finale = null;
    this.slotN = 0;
    this.lastMover = null;
    this.laserAt = new Map(); // agent → the time of its last move laser (they are thinned)
    this.lastOpen = null;
    this.cycle = 0;
    this.flurry = 0;
    this.orbAt = arena.t + rand(...ORB_FIRST);
    this.orbsGot = 0;
    this.tickAt = 0;
    this.ticks = 0;
    this.rollAt = -99;
    this._L = null;
    this._stars = null;
  }

  get snd() {
    return this.a.sfx ? this.a.sfx.swarm : null;
  }

  get onStage() {
    return this.a.swarmBoard === this;
  }

  // no sound and no effect: catching up, off the stage, or the page catching up with a joined session
  get silent() {
    return this.quiet || !this.onStage || !!(this.hooks.quiet && this.hooks.quiet());
  }

  // FX: CALM or reduced motion: no flash, shake or freeze, fewer particles (the colours, sounds and numbers stay)
  get calm() {
    const a = this.a;
    return !!(a.reduceMotion || a.lowFlash || a.density < 0.3);
  }

  get div() {
    return this.a.econ ? this.a.econ.effect('dividend') : 1;
  }

  // the sizes and places of everything, made again when the canvas or the number of agents changes
  L() {
    const { w, h } = this.a;
    const n = Math.max(1, this.agents.size);
    const hasList = this.criteria.length > 0 || !!this.checkCmd;
    const key = `${w}|${h}|${n}|${hasList}`;
    if (this._L && this._L.key === key) return this._L;
    const narrow = w < 560;
    const rows = n <= 5 ? 1 : n <= 12 ? 2 : n <= 24 ? 3 : n <= 48 ? 4 : n <= 75 ? 5 : 6; const twoRow = rows >= 2;
    const R = twoRow ? clamp(Math.min(w * 0.088, h * 0.1), 17, 52) : clamp(Math.min(w * 0.1, h * 0.12), 20, 62);
    const core = { x: w / 2, y: twoRow ? Math.max(R + 30, h * 0.19) : Math.max(R + 40, h * 0.23), R };
    const backN = rows > 2 ? Math.ceil(n / rows) : twoRow ? Math.ceil(n / 2) : n;
    const frontN = rows === 2 ? n - backN : rows > 2 ? backN : 0;
    const padX = twoRow ? 14 : 0;
    const slot = (w - padX * 2) / Math.max(1, backN);
    const frontSlot = frontN ? (w - padX * 2) / frontN : slot;
    const s = rows > 2 ? clamp(Math.min(slot * 0.28, ((h * 0.34) / rows) * 0.34), 5, 13) : twoRow ? clamp(Math.min(Math.min(slot, frontSlot) * 0.22, h * 0.048), 9, 16) : clamp(Math.min(slot * 0.3, h * 0.07), 12, 24);
    const y0 = h * (twoRow ? 0.79 : 0.76);
    const listW = hasList ? clamp(w * (narrow ? 0.42 : 0.34), 130, 300) : 0;
    const list = hasList ? { x0: w - listW - 6, x1: w - 6, y0: y0 - 4, y1: h - 6 } : null;
    const stars = { x0: 18, x1: list ? list.x0 - 16 : w - 18, y0: y0 + 10, y1: h - 12 };
    const ag = {
      y: twoRow ? h * 0.55 : h * 0.575,
      yBack: h * 0.455,
      yFront: h * 0.645,
      twoRow, rows,
      compact: n >= 7,
      n,
      backN,
      frontN,
      padX,
      slot,
      frontSlot,
      s,
    };
    this._L = { key, w, h, narrow, core, ag, list, stars };
    this._stars = null;
    return this._L;
  }

  // formation coordinates for agent A: single row (1–5), staggered 2-row V (6–12), or grid (13–100)
  agentSlot(A) {
    const L = this.L();
    const ag = L.ag;
    if (ag.rows > 2) { const row = Math.floor(A.i / ag.backN); const col = A.i % ag.backN; const cols = Math.min(ag.backN, ag.n - row * ag.backN); const rowSlot = (L.w - ag.padX * 2) / Math.max(1, cols); return { row, col, cols, slot: rowSlot, scale: clamp(1 - ag.rows * 0.06, 0.58, 0.85), baseX: clamp(ag.padX + rowSlot * (col + 0.5), 14, L.w - 14), baseY: L.h * 0.39 + ((row + 0.5) / ag.rows) * (L.h * 0.34) }; }
    if (!ag.twoRow) {
      return { row: 1, col: A.i, cols: ag.n, slot: ag.slot, scale: 1, baseX: ag.slot * (A.i + 0.5), baseY: ag.y };
    }
    const row = A.i < ag.backN ? 0 : 1;
    const col = row === 0 ? A.i : A.i - ag.backN;
    const cols = row === 0 ? ag.backN : ag.frontN;
    const slot = row === 0 ? ag.slot : ag.frontSlot;
    const stagger = ag.backN === ag.frontN ? (row === 0 ? -slot * 0.14 : slot * 0.14) : 0;
    const frac = cols <= 1 ? 0.5 : col / (cols - 1);
    const vArch = Math.abs(frac - 0.5) * (L.narrow ? 12 : 18);
    const baseX = clamp(ag.padX + slot * (col + 0.5) + stagger, 18, L.w - 18);
    const baseY = (row === 0 ? ag.yBack : ag.yFront) + vArch;
    return { row, col, cols, slot, scale: row === 0 ? 0.86 : 1, baseX, baseY };
  }

  agentPos(A) {
    const L = this.L();
    const sl = this.agentSlot(A);
    const sway = this.calm ? 0 : Math.sin(this.a.t * 0.85 + A.i * 2.1) * sl.slot * (L.ag.twoRow ? 0.03 : 0.05);
    const dx = this.calm ? 0 : A.dx || 0;
    const dy = this.calm ? 0 : A.dy || 0;
    return { x: clamp(sl.baseX + sway + dx, 16, L.w - 16), y: sl.baseY + dy, row: sl.row, scale: sl.scale, slot: sl.slot };
  }

  // palpable camera jolt: sustained shake + zoom punch + micro-tilt + flash + hit-stop (all zeroed in FX: CALM)
  jolt(shake, { zoom = 0, rot = 0, flash = 0, stop = 0 } = {}) {
    if (this.calm || this.silent) return;
    if (shake > 0) {
      this.a.shake = Math.max(this.a.shake, shake);
      this.cam.shake = Math.max(this.cam.shake, shake);
      this.maxShake = Math.max(this.maxShake, shake);
    }
    if (zoom > 0) this.cam.zoom = Math.min(0.11, Math.max(this.cam.zoom, zoom));
    if (rot > 0) this.cam.rot = clamp((Math.random() < 0.5 ? -1 : 1) * rot, -0.04, 0.04);
    if (flash > 0) this.a.flashAll = Math.max(this.a.flashAll, flash);
    if (stop > 0) this.a.hitstopReq(stop);
  }

  // a task's star: its column is how deep it sits in the waits, its row the order it came (a full column wraps)
  starPos(T) {
    const L = this.L();
    if (!this._stars) {
      const depth = new Map();
      for (const x of this.tasks.values()) depth.set(x.id, x.deps.reduce((m, d) => Math.max(m, depth.has(d.on) ? depth.get(d.on) + 1 : 0), 0));
      const cols = new Map();
      for (const x of this.tasks.values()) {
        const c = depth.get(x.id);
        if (!cols.has(c)) cols.set(c, []);
        cols.get(c).push(x.id);
      }
      const S = L.stars;
      const nCols = Math.max(1, ...cols.keys()) + 1;
      const maxRows = Math.max(1, Math.floor((S.y1 - S.y0) / 13) + 1);
      const pos = new Map();
      for (const [c, ids] of cols) {
        const rows = Math.min(ids.length, maxRows);
        ids.forEach((id, k) => {
          const sub = Math.floor(k / maxRows);
          const r = k % maxRows;
          const x = S.x0 + (nCols === 1 ? (S.x1 - S.x0) / 2 : (c / (nCols - 1)) * (S.x1 - S.x0)) + sub * 13;
          const y = rows === 1 ? (S.y0 + S.y1) / 2 : S.y0 + (r / (rows - 1)) * (S.y1 - S.y0);
          pos.set(id, { x: Math.min(S.x1 + 8, x), y });
        });
      }
      this._stars = pos;
    }
    return this._stars.get(T.id) || { x: L.stars.x0, y: L.stars.y0 };
  }

  openCount() {
    let n = 0;
    for (const T of this.tasks.values()) if (T.status !== 'done' && T.status !== 'cancelled') n++;
    return n;
  }

  doneCount() {
    let n = 0;
    for (const T of this.tasks.values()) if (T.status === 'done') n++;
    return n;
  }

  working() {
    let n = 0;
    for (const A of this.agents.values()) if (WORKING.has(A.state) && A.cond !== 'held') n++;
    return n;
  }

  chargeStage() {
    return stepOf(CHARGE, this.charge);
  }

  chargeMult() {
    return CHARGE[this.chargeStage()].m;
  }

  // the FINISH gauge: five equal parts, one per step
  chargeFrac() {
    const s = this.chargeStage();
    const lo = CHARGE[s].at;
    const hi = s + 1 < CHARGE.length ? CHARGE[s + 1].at : CHARGE_TOP;
    return clamp((Math.min(s, 4) + (s >= 5 ? 1 : (this.charge - lo) / (hi - lo))) / 5, 0, 1);
  }

  draw(g) {
    drawSwarm(this, g);
  }

  // banners, ARENA-local worker cut-ins and the finale tally: drawn above particles and floating pops (arena.js)
  drawTop(g) {
    drawSwarmTop(this, g);
  }

  // ── events ──
  onEvent(ev) {
    const fx = !this.silent && !ev.restored;
    switch (ev.type) {
      case 'swarm.start':
        this.start(ev, fx);
        break;
      case 'swarm.post':
        this.post(ev, fx);
        break;
      case 'swarm.status':
        this.status(ev, fx);
        break;
      case 'swarm.say':
        this.say(ev.agent, ev.text);
        if (fx) this.sayBuff(ev.agent, null);
        break;
      // the session-turn Swarm's board messages: said by the agent that wrote them (the user and the check have no
      // drone on the stage)
      case 'swarm.msg':
        if (this.agents.has(ev.from)) {
          this.say(ev.from, `${ev.to !== 'all' ? `→ ${ev.to === 'you' ? 'YOU' : ev.to}: ` : ''}${ev.text}`);
          if (fx) this.sayBuff(ev.from, ev.to);
        }
        break;
      case 'swarm.agent':
        this.agentState(ev, fx);
        break;
      case 'swarm.usage':
        this.usage(ev, fx);
        break;
      case 'swarm.expired':
        this.expired(ev, fx);
        break;
      case 'swarm.move':
        this.kernelMark(ev, fx);
        break;
      case 'swarm.refused':
        this.refused++;
        this.hex(ev.agent, 'KERNEL', this.hooks.refusal ? this.hooks.refusal(ev.error) : String(ev.error || ''), fx);
        break;
      case 'swarm.fence':
        this.hex(ev.agent, 'FENCE', ev.command || ev.why || '', fx);
        break;
      case 'swarm.stray':
        this.hex(ev.agent, 'STRAY', `${((ev.files || []).length + (ev.more || 0)) || ''} ${(ev.files || [])[0] || ''}`.trim(), fx);
        break;
      case 'swarm.mergefail':
        this.hex(ev.agent, 'MERGE ✗', ev.task != null ? `t${ev.task}` : '', fx, true);
        break;
      case 'swarm.cmd':
        this.cmd(ev, fx);
        break;
      case 'swarm.publish':
        this.say(ev.agent, `+ ${ev.artifact}`);
        break;
      case 'swarm.flow':
        this.relay(ev.from, ev.to, ev.artifact, fx, 0);
        break;
      case 'swarm.lock': {
        const A = this.agents.get(ev.agent);
        if (A) A.lock = ev.on ? ev.key : null;
        if (A && ev.on && fx) {
          const p = this.agentPos(A);
          this.a.ring(p.x, p.y, this.L().ag.s * 1.6, C.pink, 0.3, 2);
        }
        break;
      }
      case 'swarm.merge':
        this.merge(ev, fx);
        break;
      case 'swarm.criteria':
        this.criteria = (ev.criteria || []).map((c) => String(c)).slice(0, 7);
        if (ev.check) this.checkCmd = String(ev.check);
        this._L = null;
        if (fx && this.snd) this.snd.star(2);
        break;
      case 'swarm.check':
        this.onCheck(ev, fx);
        break;
      case 'swarm.verifying':
        this.verifying = true;
        this.verifyAt = this.a.t;
        if (fx && this.snd) {
          this.snd.verifyRoll(2.6);
          this.rollAt = this.a.t;
        }
        break;
      case 'swarm.end':
        this.end(ev, fx);
        break;
      default:
        break;
    }
  }

  start(ev, fx) {
    this.goal = ev.goal || '';
    this.kernel = ev.kernel || null;
    (ev.agents || []).forEach((a, i) => this.addAgent(a, i));
    this._L = null;
    if (fx) {
      if (!this.a.isDrawing || this.a.isDrawing()) spawnWave(this, { quiet: false });
      const z = waveZone(this);
      this.a.ring(z.cx, z.cy, Math.min(z.w, z.h) * 0.55, C.mint, 0.5, 3);
      if (this.snd) this.snd.armor();
    }
  }

  addAgent(a, i) {
    if (this.agents.has(a.id)) return;
    const label = (a.model && a.model.label) || a.label || '';
    const ref = (a.model && a.model.ref) || a.ref || '';
    const prov = providerOf(`${label} ${ref} ${a.kind || ''}`);
    const look = PROVIDERS[prov];
    const role = a.role || 'free';
    this.agents.set(a.id, {
      id: a.id,
      i,
      role,
      color: look ? look.color : HERO_PALETTE[i % HERO_PALETTE.length],
      glyph: look ? look.glyph : '◆',
      icon: ROLE_ICON[role] || (look ? null : 'star'),
      tag: role !== 'free' ? role.toUpperCase() : label || ref ? heroName(label, ref) : 'FREE',
      state: 'idle',
      cond: 'new',
      task: null,
      lock: null,
      waitsFor: null,
      usage: null,
      cmdTag: null,
      kick: 0,
      glow: 0,
      cheer: 0,
      err: 0,
      shots: 0,
      atkT: rand(0.12, 0.38),
      dashT: rand(0.6, 1.4),
      dx: 0,
      dxTo: 0,
      dy: 0,
      afterimages: [],
      buffs: new Map(), // kind → { until, stack, born }
      buffFlash: 0,
    });
  }

  say(agent, text) {
    if (!this.agents.has(agent) || !text) return;
    this.says.set(agent, { text: String(text), at: this.a.t });
  }

  post(ev, fx) {
    if (this.tasks.has(ev.task)) return;
    const now = this.a.t;
    const T = { id: ev.task, title: ev.title || '', by: ev.agent, deps: ev.deps || [], status: 'todo', born: fx ? now : -1, owner: null, merged: false, check: !!ev.check, slot: this.slotN++, mark: 0, flash: 0, handed: false };
    this.tasks.set(ev.task, T);
    this._stars = null;
    if (ev.check) this.fixRounds++;
    if (!fx) return;
    const a = this.a;
    const p = this.starPos(T);
    a.spawn(p.x, p.y, 14, { colors: [C.lemon, '#ffffff', C.cyan], speed: 140, g: 0, life: 0.55 });
    reinforceWave(this, { count: T.check ? 6 : 3, elite: !!T.check });
    const z = waveZone(this);
    a.ring(z.cx, z.cy, 24, T.check ? C.orange : C.cyan, 0.36, 3);
    this.jolt(7, { zoom: 0.018 });
    if (this.snd) {
      this.snd.star(this.tasks.size);
      this.snd.armor();
    }
    if (ev.check) {
      this.banners.push({ text: `FIX ROUND #${this.fixRounds}!`, color: C.orange, born: now, life: 2.2 });
      a.ring(z.cx, z.cy, Math.min(z.w, z.h) * 0.8, C.orange, 0.5, 6);
      a.spawn(z.cx, z.cy, 34, { colors: [C.orange, GOLD, '#ffffff'], speed: 340, g: 320, life: 0.75 });
      this.jolt(20, { zoom: 0.052, rot: 0.018, flash: 0.3, stop: 0.055 });
      if (this.snd) this.snd.fixRound(this.fixRounds);
    }
  }

  status(ev, fx) {
    const T = this.tasks.get(ev.task);
    const A = this.agents.get(ev.agent);
    const prev = T ? T.status : null;
    const prevOwner = ev.from || (T ? T.owner : null);
    if (T) {
      T.status = ev.status;
      if (ev.status === 'cancelled' || ev.status === 'todo') T.owner = null;
      else if (ev.agent) T.owner = ev.agent;
    }
    if (ev.status === 'cancelled' && prevOwner && prevOwner !== ev.agent) {
      const P = this.agents.get(prevOwner);
      if (P && P.task === ev.task) Object.assign(P, { task: null, state: 'idle', waitsFor: null });
    }
    if (A) {
      if (FAIL_DONE.has(ev.status)) {
        if (A.task === ev.task || A.task == null) Object.assign(A, { task: null, state: 'idle', waitsFor: null });
      } else Object.assign(A, { task: ev.task, state: ev.status, waitsFor: ev.status === 'blocked' && ev.waitsFor != null ? ev.waitsFor : null });
    }
    if (!T || prev === ev.status || !fx) return;
    if (ev.status === 'done') this.breakArmor(T, A);
    else if (ev.status === 'failed') {
      const p = this.starPos(T);
      this.a.pop(p.x, p.y - 12, `✗ t${T.id}`, C.red, 14);
      if (this.snd) this.snd.dull();
    } else if (ev.status === 'running' && A) {
      this.handoffs(T, A);
      if (T.check) {
        this.triggerCutin(A, 'COUNTER FIX!', T.title || `t${T.id}`, 2);
        this.applyBuff(A, 'atk', 10, true);
        this.applyBuff(A, 'haste', 10, false);
      } else if (!this.startedCutin) {
        this.startedCutin = true;
        this.triggerCutin(A, 'OPERATION START!', T.title || this.goal, 1);
      }
    }
  }

  // a task done: a finisher super-laser cleaves through a dense enemy wave + elite, and sends victory buffs to allies
  breakArmor(T, A) {
    const a = this.a;
    const z = waveZone(this);
    const ap = A ? this.agentPos(A) : { x: z.cx, y: z.y1 + 20 };
    const tgt = pickClusterTarget(this, ap.x);
    T.mark = 1;
    T.flash = 1;
    if (A) {
      this.fireBeam(A, { x1: tgt.x, y1: tgt.y, color: C.mint, width: 18, dur: 0.44, superBeam: true, silent: true });
      A.glow = 1;
      A.kick = 1;
    }
    pierceSweep(this, ap.x, ap.y, tgt.x, tgt.y, { width: 52, splash: 86, maxKills: 12, color: C.mint, power: 99, big: true, label: 'WAVE BREAK' });
    this.jolt(24, { zoom: 0.058, rot: 0.02, flash: 0.32, stop: 0.075 });
    a.spawn(tgt.x, tgt.y, 38, { colors: [C.cyan, '#ffffff', C.mint, GOLD], speed: 340, g: 480, life: 0.85, kind: 'debris' });
    a.ring(tgt.x, tgt.y, 52, C.mint, 0.44, 5);
    a.ring(tgt.x, tgt.y, 30, '#ffffff', 0.32, 3);
    a.pop(tgt.x, tgt.y - 16, `✓ t${T.id} BREAK!!`, C.mint, 20);
    if (this.snd) {
      this.snd.superLaser(1.15);
      this.snd.crack(this.doneCount());
    }
    a.loot(Math.ceil(3 * this.div), tgt.x, tgt.y, 5, C.mint);
    this.hitChain(3);
    this.addOverdrive(20, A);
    if (A) {
      // finishing a task sends a victory buff beam to working teammates
      const allies = [...this.agents.values()].filter((x) => x.id !== A.id && WORKING.has(x.state) && x.cond !== 'held');
      allies.slice(0, 2).forEach((ally, idx) => this.buffAlly(A, ally, idx === 0 ? 'atk' : 'crit', 8));
      if (this.a.t - this.cutinAt >= 2.6) this.triggerCutin(A, 'WAVE BREAK!', `✓ t${T.id} ${T.title}`, 2);
    }
  }

  // a task starts that waited for other agents' finished tasks: each of them hands on to this agent
  handoffs(T, A) {
    if (T.handed) return;
    T.handed = true;
    let k = 0;
    for (const d of T.deps) {
      if (d.kind === 'art') continue; // an artifact comes as its own swarm.flow
      const D = this.tasks.get(d.on);
      if (!D || D.status !== 'done' || !D.owner || D.owner === A.id || !this.agents.has(D.owner)) continue;
      this.relay(D.owner, A.id, `t${D.id}`, true, k++ * 0.28);
    }
  }

  agentState(ev, fx) {
    const A = this.agents.get(ev.agent);
    if (!A) return;
    A.cond = ev.state;
    if (A.task == null) A.state = ev.state === 'working' ? 'working' : 'idle';
    if (ev.state === 'error') {
      A.err = 1;
      if (fx) {
        const p = this.agentPos(A);
        this.a.pop(p.x, p.y - this.L().ag.s - 8, 'ERROR', C.red, 14);
        if (this.snd) this.snd.error();
        this.jolt(10, { zoom: 0.02 });
      }
    } else if (ev.state === 'held' && fx && this.snd) this.snd.usage(true);
  }

  usage(ev, fx) {
    const A = this.agents.get(ev.agent);
    if (!A) return;
    A.usage = { level: ev.level, pct: ev.pct, until: ev.until };
    if (ev.level === 'held') A.cond = 'held';
    if (!fx) return;
    const p = this.agentPos(A);
    this.a.pop(p.x, p.y - this.L().ag.s - 8, ev.level === 'held' ? 'HELD' : `LIMIT ${ev.pct != null ? `${ev.pct}%` : ''}`.trim(), C.orange, 13);
    if (this.snd) this.snd.usage(ev.level === 'held');
  }

  expired(ev, fx) {
    const A = this.agents.get(ev.from);
    if (A && A.task === ev.task) Object.assign(A, { task: null, state: 'idle' });
    if (!fx) return;
    const p = A ? this.agentPos(A) : this.L().core;
    this.a.pop(p.x, p.y - 20, `⏱ t${ev.task}`, C.orange, 14);
    if (this.snd) this.snd.expired();
  }

  // a move the kernel accepted: a green laser from the agent to the task's star (at most one per agent every 0.3 s);
  // alternating accepted moves between two agents sparks a resonance buff
  kernelMark(ev, fx) {
    this.moves++;
    const now = this.a.t;
    const prevMover = this.lastMover;
    const prevAt = this.lastMoveAt;
    if (ev.agent) {
      this.lastMover = ev.agent;
      this.lastMoveAt = now;
    }
    if (!fx || ev.task == null || !this.agents.has(ev.agent) || !this.tasks.has(ev.task)) return;
    if (prevMover && prevMover !== ev.agent && now - prevAt < 3.5 && this.agents.has(prevMover)) {
      const from = this.agents.get(prevMover);
      const to = this.agents.get(ev.agent);
      if (from && to && now - (from._resAt || -9) > 2.2) {
        from._resAt = now;
        this.buffAlly(from, to, 'sync', 7);
      }
    }
    if (now - (this.laserAt.get(ev.agent) || -9) < 0.3) return;
    this.laserAt.set(ev.agent, now);
    this.lasers.push({ agent: ev.agent, task: ev.task, kind: 'move', born: now });
    const T = this.tasks.get(ev.task);
    T.flash = Math.max(T.flash, 0.6);
    if (this.snd) this.snd.crystal();
  }

  // the kernel's blue hexagon: dramatic deflect shockwave on a refused move, fenced command, stray files or failed merge
  hex(agent, title, label, fx, core = false) {
    if (!fx) return;
    const a = this.a;
    if (a.scene !== 'swarm' || !this.onStage) {
      a.shield(label || title);
      if (a.sfx) a.sfx.shield();
      return;
    }
    const A = this.agents.get(agent);
    this.shields = this.shields.filter((s) => s.agent !== agent || s.core !== core);
    this.shields.push({ agent: A ? agent : null, title, label: String(label || '').slice(0, 80), core: core || !A, born: a.t });
    if (this.shields.length > 6) this.shields.shift();
    const sx = core || !A ? this.L().core.x : this.agentPos(A).x;
    const sy = core || !A ? this.L().core.y : this.agentPos(A).y - this.L().ag.s * 2.1;
    a.ring(sx, sy, core || !A ? this.L().core.R * 1.9 : this.L().ag.s * 2.6, '#4fa8ff', 0.42, 5);
    a.ring(sx, sy, core || !A ? this.L().core.R * 1.3 : this.L().ag.s * 1.8, '#ffffff', 0.28, 3);
    a.spawn(sx, sy, 22, { colors: ['#4fa8ff', '#ffffff', C.red], speed: 300, g: 240, life: 0.55 });
    this.jolt(15, { zoom: 0.032, flash: 0.18, stop: 0.04 });
    if (A) A.kick = 1;
    if (this.snd) this.snd.hex();
  }

  // a real command an agent ran: heavy piercing super rail-laser + area bomb that clears 6–12 enemies at once
  cmd(ev, fx) {
    const A = this.agents.get(ev.agent);
    if (!A) return;
    const kind = cmdKind(ev.command);
    const head = String(ev.command || '').trim().split(/\s+/).slice(0, 3).join(' ');
    A.cmdTag = { text: `$ ${head}`, ok: ev.ok !== false, kind, at: this.a.t };
    if (!fx) return;
    if (this.shots.filter((s) => s.agent === A.id && !s.landed).length >= 6) return;
    const p = this.agentPos(A);
    const tgt = pickClusterTarget(this, p.x);
    const look = CMD_LOOK[kind] || CMD_LOOK.run;
    const buffed = this.hasBuff(A, 'atk') || this.hasBuff(A, 'crit');
    this.a.spawn(p.x, p.y - this.L().ag.s * 0.5, 14, { colors: [look.color, '#ffffff', GOLD], speed: 220, g: 0, life: 0.3 });
    // real succeeded command blasts an immediate piercing super rail-laser through the enemy wave
    if (ev.ok !== false && !this.ended) {
      this.fireBeam(A, { x1: tgt.x, y1: tgt.y, color: look.color, width: 14, dur: 0.38, superBeam: true, silent: true });
      pierceSweep(this, p.x, p.y, tgt.x, tgt.y, { width: 36, splash: 68, maxKills: 10, color: look.color, power: 2, big: true });
      this.jolt(16, { zoom: 0.038, flash: 0.16, stop: 0.045 });
      if (this.snd) this.snd.superLaser(0.95);
    }
    this.shots.push({ agent: A.id, kind, ok: ev.ok !== false, heavy: true, buffed, born: this.a.t, dur: 0.24 + Math.random() * 0.08, arc: (Math.random() < 0.5 ? -1 : 1) * rand(24, 68), x1: tgt.x, y1: tgt.y, landed: false });
    A.kick = 1;
    A.dy = -8;
    A.shots++;
    if (this.snd) this.snd.shot(kind);
  }

  // fire an instant flashy neon laser beam from agent A cleaving straight through an enemy cluster
  fireBeam(A, { x1 = null, y1 = null, color = null, width = 5.5, dur = 0.22, superBeam = false, silent = false } = {}) {
    if (!A || this.core.dead || this.ended || this.silent) return;
    const a = this.a;
    const p = this.agentPos(A);
    let tx = x1;
    let ty = y1;
    if (tx == null || ty == null) {
      const tgt = pickClusterTarget(this, p.x + rand(-70, 70));
      tx = tgt.x;
      ty = tgt.y;
    }
    const col = color || A.color;
    this.beams.push({ agent: A.id, x1: tx, y1: ty, color: col, width, dur, superBeam, born: a.t });
    if (this.beams.length > 26) this.beams.shift();
    this.beamCount++;
    a.spawn(p.x, p.y - this.L().ag.s * 0.4, superBeam ? 12 : 5, { colors: [col, '#ffffff'], speed: superBeam ? 240 : 160, g: 0, life: 0.2 });
    if (superBeam) return; // caller handles its own big wave sweep & explosion
    const hasCrit = this.hasBuff(A, 'crit');
    const hasAtk = this.hasBuff(A, 'atk');
    const crit = Math.random() < (0.2 + (hasCrit ? 0.35 : 0) + (this.synergy.n >= 3 ? 0.12 : 0));
    const hitCol = crit ? GOLD : col;
    const killed = pierceSweep(this, p.x, p.y, tx, ty, { width: hasAtk ? 28 : 22, splash: crit ? 54 : 42, maxKills: hasAtk ? 7 : 5, color: hitCol, power: hasAtk || crit ? 2 : 1, silent: false });
    const crowd = this.agents.size >= 6 ? Math.sqrt(this.agents.size / 5) : 1;
    this.jolt((crit || killed >= 4 ? 9.5 : 4.5) / crowd, { zoom: (crit || killed >= 4 ? 0.022 : 0.008) / crowd, stop: crit ? 0.02 : 0 });
    if (!killed) {
      const dmg = Math.round(rand(16, 30) * (hasAtk ? 1.55 : 1) * (crit ? 2.2 : 1));
      a.spawn(tx, ty, crit ? 14 : 7, { colors: [hitCol, '#ffffff', GOLD], speed: crit ? 290 : 210, g: 240, life: 0.36 });
      a.pop(tx + rand(-8, 8), ty - 8, `${dmg}${crit ? '!' : ''}`, hitCol, crit ? 17 : 12);
      this.hitChain(1);
      this.addOverdrive(2.5, A);
    }
    if (!silent && this.snd) {
      this.snd.laser(A.i, this.chain.n, hasAtk || crit);
      if (crit) this.snd.autoHit(A.i, this.chain.n, true);
    }
  }

  // high-speed autonomous combat: rapid piercing lasers & area-blast volleys mowing down enemy waves
  fireAuto(A, covering = false) {
    if (this.core.dead || this.ended || this.silent) return;
    const hasAtk = this.hasBuff(A, 'atk');
    const hasHaste = this.hasBuff(A, 'haste');
    const buffed = hasAtk || hasHaste || this.hasBuff(A, 'crit');
    // half the shots are instantaneous piercing neon lasers (twin lasers when ATK UP!)
    if (covering || Math.random() < (buffed ? 0.6 : 0.5)) {
      const col = buffed && Math.random() < 0.35 ? GOLD : A.color;
      this.fireBeam(A, { color: col, width: buffed ? 6.5 : 4.8, dur: 0.22 });
      if (hasAtk && !covering) this.fireBeam(A, { color: C.pink, width: 4.5, dur: 0.2, silent: true });
      A.kick = Math.max(A.kick, buffed ? 0.85 : 0.6);
      A.dy = -4;
      A.shots++;
      return;
    }
    if (this.shots.filter((s) => s.agent === A.id && !s.landed).length >= 5) return;
    const kind = ROLE_SHOT[A.role] || 'run';
    const bolts = hasAtk ? 3 : 2;
    const p = this.agentPos(A);
    const col = buffed ? GOLD : A.color;
    this.a.spawn(p.x, p.y - this.L().ag.s * 0.5, buffed ? 7 : 4, { colors: [col, '#ffffff'], speed: 170, g: 0, life: 0.18 });
    for (let b = 0; b < bolts; b++) {
      const tgt = pickClusterTarget(this, p.x + (b - 0.5) * 65);
      this.shots.push({
        agent: A.id,
        kind,
        color: A.color,
        ok: true,
        auto: true,
        buffed,
        born: this.a.t + b * 0.038,
        dur: 0.18 + Math.random() * 0.06,
        arc: (b % 2 ? -1 : 1) * (Math.random() < 0.5 ? -1 : 1) * rand(18, 52),
        x1: tgt.x + rand(-12, 12),
        y1: tgt.y + rand(-8, 8),
        landed: false,
      });
    }
    A.kick = Math.max(A.kick, buffed ? 0.75 : 0.55);
    A.shots++;
    if (this.snd) this.snd.autoShot(A.i, buffed);
  }

  // snappy lateral dash with afterimage trail for active drones
  dashAgent(A) {
    if (this.calm || this.silent) return;
    const cur = this.agentPos(A);
    const limit = Math.min(this.L().ag.twoRow ? 14 : 26, cur.slot * (this.L().ag.twoRow ? 0.14 : 0.24));
    const next = (A.dx > 0 ? -1 : 1) * rand(limit * 0.45, limit);
    for (let i = 0; i < 3; i++) {
      A.afterimages.push({ x: cur.x + (next - A.dx) * (i * 0.25), y: cur.y, born: this.a.t + i * 0.025, life: 0.28 });
    }
    if (A.afterimages.length > 6) A.afterimages.splice(0, A.afterimages.length - 6);
    A.dxTo = next;
  }

  shotLands(s) {
    const a = this.a;
    const z = waveZone(this);
    const look = CMD_LOOK[s.kind] || CMD_LOOK.run;
    const A = this.agents.get(s.agent);
    const tx = s.x1 != null ? s.x1 : z.cx;
    const ty = s.y1 != null ? s.y1 : z.cy;
    if (!s.ok) {
      // a failed command fizzles mid-flight
      const p = A ? this.agentPos(A) : { x: z.cx, y: z.y1 };
      const x = p.x + (tx - p.x) * 0.7;
      const y = p.y + (ty - p.y) * 0.7;
      a.spawn(x, y, 12, { colors: [C.dim, C.red, C.orange], speed: 160, g: 400, life: 0.55, kind: 'debris' });
      a.pop(x, y - 8, '✗', C.red, 16);
      this.jolt(8, { zoom: 0.015 });
      if (this.snd) this.snd.fizz();
      return;
    }
    if (this.ended) return;
    const hasCrit = A && this.hasBuff(A, 'crit');
    const hasAtk = A && this.hasBuff(A, 'atk');
    const critChance = (s.heavy ? 0.35 : 0.18) + (hasCrit ? 0.35 : 0) + (this.synergy.n >= 3 ? 0.12 : 0);
    const crit = Math.random() < critChance;
    const col = crit ? GOLD : s.auto && A ? A.color : look.color;
    const killed = blastArea(this, tx, ty, { radius: s.heavy ? 68 : crit ? 54 : 42, maxKills: s.heavy ? 9 : 5, color: col, power: s.heavy || hasAtk || crit ? 2 : 1, big: !!s.heavy });
    const crowd = this.agents.size >= 6 ? Math.sqrt(this.agents.size / 5) : 1;
    if (s.heavy) this.jolt(16, { zoom: 0.038, flash: 0.18, stop: 0.045 });
    else if (crit || killed >= 3) this.jolt(9 / crowd, { zoom: 0.02 / crowd, stop: 0.02 });
    else this.jolt(4 / crowd, { zoom: 0.007 / crowd });
    a.spawn(tx, ty, s.heavy ? 22 : crit ? 14 : 7, { colors: [col, '#ffffff', GOLD], speed: s.heavy ? 340 : 240, g: 320, life: s.heavy || crit ? 0.55 : 0.34 });
    if (!this.calm && (crit || s.heavy || s.buffed)) a.ring(tx, ty, s.heavy ? 40 : 24, col, s.heavy ? 0.34 : 0.24, s.heavy ? 4 : 2.5);
    if (!killed) {
      const dmg = Math.round(rand(look.dmg[0], look.dmg[1]) * (s.heavy ? 2.2 : 1) * (hasAtk ? 1.55 : 1) * (crit ? 2.2 : 1));
      a.pop(tx + rand(-8, 8), ty - 8, `${dmg}${crit || s.heavy ? '!' : ''}`, col, s.heavy ? 20 : crit ? 17 : 12);
      this.hitChain(s.heavy ? 2 : 1);
      this.addOverdrive(s.heavy ? 7 : 2, A);
    }
    if (crit || s.heavy) a.loot(Math.ceil((s.heavy ? 2 : 1) * this.div), tx, ty, s.heavy ? 3 : 2, GOLD);
    if (this.snd) {
      if (s.heavy) this.snd.hit(s.kind, this.chain.n, crit);
      else this.snd.autoHit(A ? A.i : 0, this.chain.n, crit);
    }
  }

  // team combat chain counter: rises on every hit, plays a chime on milestones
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
      const P = this.L().core;
      this.a.pop(P.x - P.R - 14, P.y + 8, `CHAIN ×${Ch.n}!`, st >= 4 ? C.pink : GOLD, 15 + st);
    }
  }

  // ── mutual worker buffs ──
  hasBuff(A, kind) {
    if (!A || !A.buffs) return false;
    const b = A.buffs.get(kind);
    return !!b && b.until > this.a.t;
  }

  activeBuffs(A) {
    if (!A || !A.buffs) return [];
    const now = this.a.t;
    const out = [];
    for (const [kind, b] of A.buffs) if (b.until > now) out.push({ kind, ...b });
    return out;
  }

  applyBuff(A, kind, dur = 8, announce = true) {
    if (!A || this.ended) return;
    const now = this.a.t;
    const prev = A.buffs.get(kind);
    const stack = prev && prev.until > now ? Math.min(3, prev.stack + 1) : 1;
    A.buffs.set(kind, { until: now + dur, stack, born: now });
    A.glow = Math.max(A.glow, 0.9);
    A.buffFlash = 1;
    this.buffCount++;
    if (this.silent) return;
    const p = this.agentPos(A);
    const look = BUFF_LOOK[kind] || BUFF_LOOK.atk;
    this.a.ring(p.x, p.y, this.L().ag.s * 2.1, look.color, 0.42, 3);
    this.a.spawn(p.x, p.y, 10, { colors: [look.color, '#ffffff'], speed: 150, g: -60, life: 0.48 });
    if (announce) this.a.pop(p.x + rand(-8, 8), p.y - this.L().ag.s - 12, `${look.label}${stack > 1 ? ` ×${stack}` : ''}!`, look.color, 13);
    if (this.snd) this.snd.buff(kind, stack, clamp((A.i - 2) * 0.25, -0.7, 0.7));
  }

  // one worker sends a luminous buff beam to another worker (and feeds OVERDRIVE)
  buffAlly(from, to, kind = null, dur = 8.5) {
    if (!from || !to || from.id === to.id || this.silent || this.ended) return;
    const k = kind || BUFF_KINDS[(this.buffCount + from.i) % BUFF_KINDS.length];
    const now = this.a.t;
    this.buffBeams.push({ from: from.id, to: to.id, kind: k, born: now, dur: 0.65 });
    if (this.buffBeams.length > 14) this.buffBeams.shift();
    from.kick = Math.max(from.kick, 0.55);
    this.applyBuff(to, k, dur, true);
    this.jolt(5.5, { zoom: 0.012 });
    this.addOverdrive(k === 'sync' ? 18 : 13, from);
  }

  // when a worker speaks or messages, it buffs the addressee or nearby working teammates
  sayBuff(fromId, toId) {
    const from = this.agents.get(fromId);
    if (!from || this.ended) return;
    if (toId && toId !== 'all' && this.agents.has(toId) && toId !== fromId) {
      this.buffAlly(from, this.agents.get(toId), 'atk', 9);
      return;
    }
    const others = [...this.agents.values()].filter((x) => x.id !== fromId && x.cond !== 'held');
    const working = others.filter((x) => WORKING.has(x.state));
    const pool = working.length ? working : others;
    if (!pool.length) return;
    const target = pool[(from.i + this.buffCount) % pool.length];
    this.buffAlly(from, target, BUFF_KINDS[this.buffCount % BUFF_KINDS.length], 8);
  }

  // ── ARENA-local worker cut-in (drawn strictly inside the arena canvas) ──
  triggerCutin(A, title, sub = '', tier = 1) {
    if (!A || this.silent || this.ended) return;
    const now = this.a.t;
    if (this.cutin && now < this.cutin.born + this.cutin.dur && tier < this.cutin.tier) return;
    if (tier === 1 && now - this.cutinAt < 1.8) return;
    const dur = tier >= 2 ? 0.92 : 0.78;
    this.cutin = { agent: A.id, title: String(title), sub: String(sub || ''), tier, born: now, dur };
    this.cutinAt = now;
    this.cutinCount++;
    this.jolt(tier >= 2 ? 15 : 9, { zoom: tier >= 2 ? 0.036 : 0.02, flash: tier >= 2 ? 0.26 : 0.14 });
    if (this.snd) this.snd.cutin(tier);
  }

  // ── team OVERDRIVE → CROSSFIRE BURST!! (converged all-agent combo volley) ──
  addOverdrive(amt, lead = null) {
    if (this.silent || this.ended || this.core.dead) return;
    this.overdrive = Math.min(100, this.overdrive + amt);
    if (this.overdrive >= 100 && this.a.t - this.crossfireAt >= 5.5 && this.agents.size >= 2) {
      this.triggerCrossfire(lead || [...this.agents.values()].find((x) => WORKING.has(x.state)) || [...this.agents.values()][0], 'CROSSFIRE BURST!!');
    }
  }

  triggerCrossfire(lead, title = 'CROSSFIRE BURST!!') {
    if (this.silent || this.ended || this.core.dead) return;
    const shooters = [...this.agents.values()].filter((x) => x.cond !== 'held');
    if (shooters.length < 2) return;
    const now = this.a.t;
    this.overdrive = 0;
    this.crossfireAt = now;
    this.crossfireCount++;
    this.crossfire = { agents: shooters.map((x) => x.id), born: now, dur: 1.05, hitDone: false, lead: lead ? lead.id : shooters[0].id };
    this.triggerCutin(lead || shooters[0], title, `${shooters.length}× ALL-OUT SALVO`, 2);
    if (this.snd) this.snd.crossfire(shooters.length);
    for (const ag of shooters) {
      ag.glow = 1;
      ag.kick = 1;
      this.applyBuff(ag, 'haste', 6, false);
    }
  }

  // the converged crossfire web vaporizes every enemy across the battlefield (TOTAL WIPEOUT!!)
  crossfireImpact(cf) {
    if (this.ended || this.silent) return;
    const a = this.a;
    const z = waveZone(this);
    const n = cf.agents.length;
    const wiped = wipeWave(this, { color: GOLD, label: 'TOTAL WIPEOUT', big: true });
    this.jolt(28, { zoom: 0.072, rot: 0.026, flash: 0.44, stop: 0.095 });
    a.ring(z.cx, z.cy, Math.min(z.w, z.h) * 0.95, GOLD, 0.52, 7);
    a.ring(z.cx, z.cy, Math.min(z.w, z.h) * 0.65, C.cyan, 0.4, 5);
    a.ring(z.cx, z.cy, Math.min(z.w, z.h) * 0.4, '#ffffff', 0.3, 4);
    a.spawn(z.cx, z.cy, 58, { colors: [GOLD, C.pink, C.cyan, C.mint, '#ffffff'], speed: 460, g: 360, life: 0.9 });
    if (!wiped) a.pop(z.cx, z.cy - 10, `CROSSFIRE ×${n}!!`, GOLD, 23);
    this.hitChain(n * 2);
    this.addCharge(28 * n);
    a.loot(Math.ceil(4 * n * this.div), z.cx, z.cy, Math.min(12, 4 + n * 2), GOLD);
  }

  // an artifact or a finished task handed from one agent to another: an orb over an arc, and the SYNERGY count
  relay(from, to, label, fx, delay = 0) {
    if (!fx || !this.agents.has(from) || !this.agents.has(to) || from === to) return;
    const now = this.a.t;
    const S = this.synergy;
    S.n = now - S.at <= SYNERGY_WINDOW ? S.n + 1 : 1;
    S.at = now;
    if (S.n === 1) S.shown = 1;
    const mult = Math.min(SYNERGY_MAX, S.n);
    S.best = Math.max(S.best, mult);
    this.relays.push({ from, to, label, born: now + delay, dur: 0.85, mult, n: S.n, launched: false });
  }

  relayLands(r) {
    const a = this.a;
    const B = this.agents.get(r.to);
    const From = this.agents.get(r.from);
    if (!B) return;
    const q = this.agentPos(B);
    B.glow = 1;
    a.ring(q.x, q.y, this.L().ag.s * 2.4, C.lemon, 0.42, 4);
    a.spawn(q.x, q.y, 20, { colors: [C.lemon, '#ffffff', C.mint], speed: 230, g: 180, life: 0.6 });
    this.jolt(12, { zoom: 0.028, flash: 0.12 });
    a.pop(q.x, q.y - this.L().ag.s - 10, r.mult >= 2 ? `SYNERGY ×${r.mult}` : `RELAY · ${r.label}`, C.lemon, r.mult >= 2 ? 17 : 13);
    a.loot(Math.ceil(2 * this.div * r.mult), q.x, q.y, 2 + r.mult, C.lemon);
    // a relay grants stacked ATK UP + SYNC buffs and charges team CROSSFIRE
    if (From) this.buffAlly(From, B, 'atk', 10);
    else this.applyBuff(B, 'atk', 10, true);
    this.applyBuff(B, 'sync', 10, false);
    this.addOverdrive(22, B);
    if (r.mult > this.synergy.shown) {
      this.synergy.shown = r.mult;
      if (this.snd) this.snd.synergy(r.mult);
      a.celebrate(r.mult >= SYNERGY_MAX ? 2 : 1, `SYNERGY ×${r.mult}!`, { color: C.lemon, x: q.x, y: q.y, kind: 'chain' });
      if (r.mult >= 3 && this.a.t - this.crossfireAt >= 4.5) {
        this.triggerCrossfire(B, `SYNERGY ×${r.mult} OVERDRIVE!!`);
      }
    }
  }

  // a merge: golden orbital mega-laser annihilates the entire enemy field (FULL WIPE!!), scars the Final Core, and pays FINISH CHARGE
  merge(ev, fx) {
    const T = this.tasks.get(ev.task);
    if (T) T.merged = true;
    this.merges++;
    const K = this.core;
    if (!fx) {
      K.scars.push(makeScar(-99));
      return;
    }
    const a = this.a;
    const z = waveZone(this);
    const agent = ev.agent || this.lastMover;
    const A = this.agents.get(agent);
    if (A) {
      this.lasers.push({ agent, kind: 'merge', born: a.t });
      this.fireBeam(A, { x1: z.cx, y1: z.cy, color: GOLD, width: 28, dur: 0.62, superBeam: true, silent: true });
      this.triggerCutin(A, 'MERGE DRIVE!!', T ? `t${T.id} ${T.title}` : 'BRANCH MERGED', 3);
    }
    K.scars.push(makeScar(a.t));
    if (K.scars.length > 12) K.scars.shift();
    wipeWave(this, { color: GOLD, label: 'FULL WIPE', big: true });
    this.jolt(30, { zoom: 0.075, rot: 0.028, flash: 0.48, stop: 0.11 });
    a.ring(z.cx, z.cy, Math.min(z.w, z.h) * 0.95, C.lemon, 0.52, 7);
    a.ring(z.cx, z.cy, Math.min(z.w, z.h) * 0.6, '#ffffff', 0.4, 5);
    a.ring(z.cx, z.cy, Math.min(z.w, z.h) * 0.35, C.mint, 0.32, 4);
    a.spawn(z.cx, z.cy, 64, { colors: [C.lemon, '#ffffff', C.mint, GOLD], speed: 480, g: 480, life: 0.95 });
    a.pop(z.cx, z.cy + 18, T ? `MERGE · t${T.id}!!` : 'MERGE!!', C.lemon, 24);
    this.hitChain(4);
    if (this.snd) {
      this.snd.superLaser(1.35);
      this.snd.mergeSlam();
    }
    a.loot(Math.ceil(6 * this.div), z.cx, z.cy, 9, C.lemon);
    this.release('merge');
  }

  onCheck(ev, fx) {
    const now = this.a.t;
    if (ev.command) this.checkCmd = String(ev.command);
    this.check = { state: ev.state, command: ev.command || this.checkCmd, round: ev.round || 0, at: now };
    this._L = null;
    if (!fx) return;
    const L = this.L();
    const x = L.list ? (L.list.x0 + L.list.x1) / 2 : L.core.x;
    const y = L.list ? L.list.y1 - 8 : L.core.y + L.core.R + 30;
    const s = this.snd;
    if (ev.state === 'running') {
      this.tickAt = now;
      this.ticks = 0;
      if (s) s.checkStart();
    } else if (ev.state === 'passed') {
      this.a.ring(x, y, 52, C.mint, 0.45, 4);
      this.a.spawn(x, y, 22, { colors: [C.mint, '#ffffff', GOLD], speed: 260, g: 240, life: 0.6 });
      this.a.pop(x, y - 14, 'CHECK ✓', C.mint, 20);
      this.jolt(14, { zoom: 0.032, flash: 0.18 });
      if (s) s.checkPass();
      const by = ev.by ? this.agents.get(ev.by) : null;
      if (by) this.triggerCutin(by, 'CHECK CLEARED!', ev.command || this.checkCmd, 2);
    } else if (ev.state === 'failed') {
      this.a.ring(x, y, 48, C.red, 0.42, 4);
      this.a.pop(x, y - 14, 'CHECK ✗', C.red, 20);
      this.jolt(14, { zoom: 0.03, flash: 0.18 });
      if (s) s.nearMiss();
    } else if (s) s.error();
  }

  // ── the end: Final Boss descends → one-shot FINAL BURST obliteration → count-up & payout ──
  end(ev, fx) {
    const now = this.a.t;
    this.ended = { status: ev.status, at: now };
    this.verifying = false;
    this.cutin = null;
    this.crossfire = null;
    const V = ev.verification;
    if (V && Array.isArray(V.results) && this.criteria.length) {
      this.verdicts = this.criteria.map((c, i) => {
        const r = V.results.find((x) => x && x.criterion === c) || V.results[i];
        return r ? r.verdict : 'unknown';
      });
    }
    const F = this.tally(ev, !fx);
    this.finale = F;
    if (!fx) {
      // joined after the end: the state only (zero sounds or FX)
      this.enemies = [];
      this.enemyBlasts = [];
      if (F.kind === 'win') {
        Object.assign(this.core, { dead: true, deadAt: now - 9, hp: 0 });
        Object.assign(this.boss, { active: true, phase: 'dead', landed: true, fired: true, detonated: true, detonatedAt: now - 9, kind: 'win', dyingProg: 1, booms: [] });
      }
      return;
    }
    // Live finale: sweep leftover wave mooks silently and drop in the Final Boss Core!
    this.enemies = [];
    this.enemyBlasts = [];
    if (F.kind === 'win' || F.kind === 'near') {
      const P = this.L().core;
      this.boss = {
        active: true,
        phase: 'descend',
        born: now,
        landAt: now + 0.36,
        fireAt: now + 0.7,
        detonateAt: now + 1.8,
        detonatedAt: -99,
        landed: false,
        fired: false,
        detonated: false,
        kind: F.kind,
        y: -P.R * 2,
        retreat: false,
        burstAt: -99,
        dyingProg: 0,
        boomT: 0,
        boomCount: 0,
        booms: [],
      };
      this.banners.push({ text: 'WARNING // FINAL CORE', color: C.red, born: now, life: 0.7 });
      if (this.snd) this.snd.bossWarn();
    }
    this.a.lockUntil = Math.max(this.a.lockUntil, now + F.span);
  }

  // Final Boss descent → charge-up → FINAL BURST!! hit → ~1.1s chained explosions → colossal detonation
  updateBoss(dt) {
    const B = this.boss;
    if (!B || !B.active) return;
    const now = this.a.t;
    const P = this.L().core;
    if (B.booms && B.booms.length) B.booms = B.booms.filter((b) => now - b.born < b.dur);
    if (B.phase === 'dead') return;
    if (B.retreat) {
      // Partial clear: boss suffers staggered explosions & smoke while retreating skyward
      B.y -= dt * 135;
      B.boomT -= dt;
      if (B.boomCount < 4 && B.boomT <= 0 && B.y > -P.R) {
        B.boomCount++;
        B.boomT = 0.17;
        const ox = rand(-P.R * 0.9, P.R * 0.9);
        const oy = rand(-P.R * 0.8, P.R * 0.8);
        const bx = P.x + ox;
        const by = B.y + oy;
        B.booms.push({ x: bx, y: by, r: P.R * rand(0.55, 0.9), color: C.orange, born: now, dur: 0.36 });
        this.a.ring(bx, by, P.R * 1.1, C.orange, 0.34, 4);
        this.a.spawn(bx, by, 16, { colors: [C.orange, GOLD, '#4a2b36', '#ffffff'], speed: 260, g: 340, life: 0.65, kind: 'debris' });
        this.jolt(14, { zoom: 0.028, rot: 0.014, flash: 0.1 });
        if (this.snd) this.snd.bossBoom(B.boomCount, B.boomCount / 5);
      }
      return;
    }
    if (!B.landed) {
      const k = clamp((now - B.born) / Math.max(0.05, B.landAt - B.born), 0, 1);
      B.y = -P.R * 2 + (P.y + P.R * 2) * (1 - Math.pow(1 - k, 3));
      if (now >= B.landAt) {
        B.landed = true;
        B.phase = 'charge';
        B.y = P.y;
        this.core.flash = 0.85;
        this.jolt(22, { zoom: 0.052, flash: 0.25, stop: 0.045 });
        this.a.ring(P.x, P.y, P.R * 2.2, C.red, 0.45, 6);
        if (this.snd) this.snd.bossLand();
      }
      return;
    }
    if (!B.fired && now >= B.fireAt) {
      B.fired = true;
      B.burstAt = now;
      B.detonateAt = now + 1.1;
      if (this.snd) this.snd.finalBurst();
      if (B.kind === 'win') {
        // Direct hit: brief heavy impact freeze + white flash, then enter 1.1s chained-explosion collapse!
        B.phase = 'dying';
        B.dyingProg = 0;
        B.boomT = 0.02;
        B.boomCount = 0;
        this.core.flash = 1;
        this.core.kv += 210;
        this.jolt(30, { zoom: 0.072, rot: 0.026, flash: 0.54, stop: 0.085 });
        this.a.ring(P.x, P.y, P.R * 2.6, GOLD, 0.5, 6);
        this.a.pop(P.x, P.y - P.R - 14, 'FINAL BURST!!', GOLD, 26);
      } else {
        // Near miss: boss cracks violently and retreats skyward through smoke & explosions
        B.phase = 'retreat';
        this.core.flash = 1;
        this.core.kv += 190;
        this.jolt(24, { zoom: 0.058, rot: 0.022, flash: 0.36, stop: 0.08 });
        this.a.ring(P.x, P.y, P.R * 2.4, C.orange, 0.55, 6);
        this.a.spawn(P.x, P.y, 44, { colors: [C.orange, GOLD, '#ffffff'], speed: 380, g: 380, life: 0.85, kind: 'debris' });
        this.a.pop(P.x, P.y - P.R - 12, 'CORE CRACKED!', C.orange, 22);
        B.retreat = true;
        B.boomT = 0.14;
      }
      return;
    }
    // 1.1-second arcade boss collapse: 8-10 chained explosions + fracturing cracks + sustained heavy shake
    if (B.phase === 'dying') {
      const dur = Math.max(0.4, B.detonateAt - B.burstAt);
      const prog = clamp((now - B.burstAt) / dur, 0, 1);
      B.dyingProg = prog;
      this.core.spin += dt * (2.5 + prog * 5.5);
      this.core.flash = Math.max(this.core.flash, 0.25 + prog * 0.65);
      B.boomT -= dt;
      if (B.boomT <= 0 && prog < 0.96) {
        const idx = B.boomCount++;
        // accelerate chained explosions from 0.13s down to 0.075s as boss reaches critical collapse
        B.boomT = Math.max(0.075, 0.135 - prog * 0.06);
        const ang = idx * 2.399 + rand(-0.35, 0.35); // golden-angle distribution around the hull
        const dist = P.R * rand(0.2, 1.15);
        const bx = P.x + this.core.kx + Math.cos(ang) * dist;
        const by = P.y + Math.sin(ang) * dist;
        const col = idx % 3 === 0 ? GOLD : idx % 3 === 1 ? C.orange : C.pink;
        B.booms.push({ x: bx, y: by, r: P.R * rand(0.6, 1.15) * (0.85 + prog * 0.4), color: col, born: now, dur: 0.38 });
        if (B.booms.length > 14) B.booms.shift();
        this.a.ring(bx, by, P.R * (1.1 + prog * 0.9), col, 0.36, 4 + Math.round(prog * 2));
        this.a.spawn(bx, by, 18 + Math.round(prog * 14), { colors: [col, '#ffffff', GOLD, C.red], speed: 290 + prog * 180, g: 460, life: 0.72, kind: 'debris' });
        this.a.spawn(bx, by, 10, { colors: ['#ffffff', GOLD, C.orange], speed: 340, g: 160, life: 0.42 });
        if (idx < 6) {
          this.core.scars.push(makeScar(now));
          if (this.core.scars.length > 14) this.core.scars.shift();
        }
        this.core.kv += (Math.cos(ang) >= 0 ? -1 : 1) * (95 + prog * 90);
        this.jolt(18 + prog * 16, { zoom: 0.036 + prog * 0.038, rot: 0.015 + prog * 0.015, flash: idx % 2 === 0 ? 0.16 : 0.08 });
        if (this.snd) this.snd.bossBoom(idx, prog);
      }
      if (now >= B.detonateAt) {
        B.detonated = true;
        B.detonatedAt = now;
        B.phase = 'dead';
        B.dyingProg = 1;
        this.blast();
      }
    }
  }

  // the rows counted at the end: the check command and the goal's checklist, else the tasks
  tally(ev, instant = false) {
    const now = this.a.t;
    const V = ev.verification || null;
    let rows = [];
    let fromTasks = false;
    if (V && Array.isArray(V.results) && V.results.length) {
      rows = V.results.map((r) => ({ text: String((r && r.criterion) || '?'), ok: !!r && r.verdict === 'met', mark: r && r.verdict === 'met' ? 'MET' : r && r.verdict === 'unmet' ? 'UNMET' : '?' }));
    } else if (this.tasks.size) {
      fromTasks = true;
      rows = [...this.tasks.values()].map((T) => ({ text: `t${T.id} ${T.title}`, ok: T.status === 'done', mark: String(T.status).toUpperCase() }));
    }
    if (V && V.check && V.check.command) rows.unshift({ text: `$ ${V.check.command}`, ok: !!V.check.ok, mark: V.check.ok ? 'PASS' : 'FAIL' });
    if (rows.length > 8) {
      const rest = rows.splice(7);
      const okN = rest.filter((r) => r.ok).length;
      rows.push({ text: `+${rest.length}`, ok: okN === rest.length, more: true, n: rest.length, okN, mark: `${okN}/${rest.length}` });
    }
    const total = rows.reduce((s, r) => s + (r.more ? r.n : 1), 0);
    const okN = rows.reduce((s, r) => s + (r.more ? r.okN : r.ok ? 1 : 0), 0);
    const st = ev.status;
    const success = st === 'met' || (st === 'done' && (!V || !V.status || V.status === 'met'));
    const kind = success && okN === total ? 'win' : total > 0 && (success || st === 'partial' || st === 'left' || st === 'limit') ? 'near' : 'none';
    // Start tally cleanly after the 1.1s chained explosions + colossal Final Core detonation finish
    let at = now + (kind === 'none' ? 0.4 : kind === 'win' ? 2.25 : 1.7);
    rows.forEach((r, i) => {
      r.at = at;
      r.done = instant;
      at += Math.max(0.14, 0.42 * Math.pow(0.84, i));
    });
    const outcomeAt = at + 0.2;
    const payAt = outcomeAt + 2.4;
    const label = t(`orch.sw.status.${st}`);
    return {
      kind,
      status: st,
      label: label === `orch.sw.status.${st}` ? String(st || '?').toUpperCase() : label,
      rows: kind === 'none' ? [] : rows,
      fromTasks,
      total,
      okN,
      left: total - okN,
      born: instant ? now - 99 : now,
      outcomeAt,
      payAt,
      span: (kind === 'win' ? payAt : outcomeAt + 1.6) - now + 0.6,
      out: instant,
      paid: instant,
      mult: 1,
      reward: 0,
      tier: 0,
    };
  }

  updateFinale() {
    const F = this.finale;
    if (!F || (F.kind === 'none' && F.out)) return;
    const now = this.a.t;
    F.rows.forEach((r, i) => {
      if (r.done || now < r.at) return;
      r.done = true;
      if (this.snd && !this.silent) this.snd.stamp(i, r.ok);
    });
    if (!F.out && now >= F.outcomeAt) {
      F.out = true;
      if (!this.silent) this.outcome(F);
    }
    if (F.kind === 'win' && F.out && !F.paid && now >= F.payAt) {
      F.paid = true;
      if (!this.silent && this.hooks.onPayout && F.reward > 0) this.hooks.onPayout(F.reward, F.tier);
    }
  }

  outcome(F) {
    const a = this.a;
    const P = this.L().core;
    if (F.kind === 'win') {
      F.mult = this.release('end', false);
      const base = this.doneCount() * 4 + this.merges * 6 + F.okN * 10 + this.synergy.best * 3 + 10;
      F.reward = Math.ceil(base * this.div * F.mult);
      F.tier = F.mult >= 3 ? 3 : F.total >= 3 || F.mult >= 2 ? 2 : 1;
      if (!this.core.dead) this.blast();
      a.loot(F.reward, P.x, P.y, 14, GOLD);
      a.celebrate(F.tier >= 3 ? 5 : 4, 'GOAL CLEAR!!', { sub: `+${fmt(F.reward)} ◆`, color: C.mint, rainbow: F.tier >= 3, x: P.x, y: P.y, kind: 'raid' });
      if (this.hooks.onWin) this.hooks.onWin();
    } else if (F.kind === 'near') {
      this.release('end');
      if (this.snd) this.snd.nearMiss();
      const pay = Math.ceil(F.okN * 6 * this.div);
      if (pay > 0) a.loot(pay, P.x, P.y, 6, C.orange);
      const left = F.left > 0 ? t('arena.swarm.left', { n: F.left }) : '';
      a.celebrate(2, 'PARTIAL CLEAR', { sub: left || undefined, color: C.orange, x: P.x, y: P.y, kind: 'raid' });
    } else {
      this.release('end');
      if (this.snd) this.snd.dull();
    }
  }

  // the grand finale detonation at the end of the 1.1s boss collapse: colossal flash, rings, debris & coins
  blast() {
    const a = this.a;
    const P = this.L().core;
    Object.assign(this.core, { dead: true, deadAt: a.t, hp: 0 });
    if (this.boss) {
      this.boss.booms.push({ x: P.x, y: P.y, r: P.R * 2.8, color: '#ffffff', born: a.t, dur: 0.55, finale: true });
    }
    if (this.snd) this.snd.coreBlast();
    this.jolt(42, { zoom: 0.11, rot: 0.038, flash: 0.85, stop: 0.15 });
    a.ring(P.x, P.y, P.R * 4.4, C.mint, 0.95, 10);
    a.ring(P.x, P.y, P.R * 3.1, '#ffffff', 0.72, 7);
    a.ring(P.x, P.y, P.R * 2.1, GOLD, 0.62, 6);
    a.ring(P.x, P.y, P.R * 1.3, C.pink, 0.48, 5);
    a.spawn(P.x, P.y, 130, { colors: [C.mint, GOLD, '#ffffff', C.pink, C.orange], speed: 620, g: 360, life: 1.45 });
    a.spawn(P.x, P.y, 48, { colors: [C.pink, C.red, '#5a1040', C.grape, GOLD], speed: 480, g: 680, life: 1.35, kind: 'debris' });
    a.spawn(P.x, P.y, 30, { colors: ['#ffd23f', '#fff3a8', '#e09f1c'], kind: 'coin', speed: 480, g: 880, life: 1.4 });
    a.pop(P.x, P.y - 6, 'CORE SHATTERED!!', GOLD, 26);
  }

  // FINISH CHARGE paid out: at a merge (from ×1.5 on; a smaller charge waits for the next one) or at the end.
  // pay = false: the caller multiplies its own reward by the returned multiplier
  release(reason, pay = true) {
    const st = this.chargeStage();
    const m = CHARGE[st].m;
    if (reason === 'merge' && st < 1) return 1;
    const charge = this.charge;
    this.charge = 0;
    if (!pay || charge <= 0) return m;
    const a = this.a;
    const P = this.L().core;
    const amount = Math.ceil(charge * 0.12 * m * this.div);
    a.loot(amount, P.x, P.y, Math.min(16, 4 + st * 2), GOLD);
    a.pop(P.x, P.y - P.R - 14, `FINISH ×${m.toFixed(1)}  +${fmt(amount)}`, GOLD, 18 + st * 2);
    for (let i = 0; i < Math.min(5, st + 1); i++) this.armory.lightning({ x: P.x, y: P.y, R: P.R, color: GOLD, delay: i * 0.06 });
    if (st >= 1) a.celebrate(Math.min(5, st + 1), `FINISH ×${m.toFixed(1)}!`, { color: GOLD, x: P.x, y: P.y, kind: 'special' });
    if (this.snd) this.snd.chargeUp(st);
    return m;
  }

  // ── taps ──
  // a tap (repeat: the rapid repeat of a hold) → what it pays ({ base, fx }), or null for nothing
  click(x, y, crit, repeat) {
    const a = this.a;
    const base = a.tapBase();
    const orb = this.orbs.find((o) => Math.hypot(o.x - x, o.y - y) <= Math.max(24, o.r * 2.4));
    if (orb) {
      this.grab(orb);
      return { base, fx: 'light' };
    }
    if (!repeat) {
      const A = this.agentAt(x, y);
      if (A) {
        this.cheer(A);
        return { base, fx: 'light' };
      }
    }
    if (this.ended || this.core.dead) return repeat ? null : { base };
    this.throwAt(x, y, crit, repeat);
    return { base, fx: repeat ? 'light' : 'full' };
  }

  agentAt(x, y) {
    const s = this.L().ag.s;
    for (const A of this.agents.values()) {
      const p = this.agentPos(A);
      if (Math.abs(x - p.x) <= Math.max(22, s * 1.4) && y >= p.y - Math.max(22, s * 1.4) && y <= p.y + s + 16) return A;
    }
    return null;
  }

  // taps blast enemy clusters in the upper zone; holds fire rapid sweeping multi-kill weapons
  throwAt(x, y, crit, repeat) {
    const a = this.a;
    const z = waveZone(this);
    const ix = clamp(x, z.x0 + 10, z.x1 - 10);
    const iy = clamp(y, z.y0 + 10, z.y1 - 10);
    const R = Math.min(34, z.h * 0.4);
    const drill = a.econ ? a.econ.effect('drill') : 1;
    const hit = (dmg, weight) => (it) => this.waveHit(it.hx, it.hy, dmg, weight, it.kind, crit);
    if (repeat) {
      const n = ++this.flurry;
      const dmg = 4 * drill * (crit ? 4 : 1);
      // rapid sweeping blast through enemy wave under pointer
      if (n % 2) this.armory.hammer({ x: ix, y: iy, R, ix, iy, size: crit ? 1.2 : 0.75, wind: 0.08, color: GOLD, onImpact: hit(dmg, crit ? 'heavy' : 'light') });
      else this.armory.sword({ x: ix, y: iy, R: R * 0.85, color: C.pink, flip: n % 4 === 0, onImpact: hit(dmg, 'light') });
      return;
    }
    const kind = crit ? 'hammer' : WEAPON_CYCLE[this.cycle++ % WEAPON_CYCLE.length];
    const dmg = 12 * drill * (crit ? 4 : 1);
    const from = { x0: clamp(x, 10, a.w - 10), y0: a.h + 10 };
    const sx = a.sfx;
    switch (kind) {
      case 'hammer':
        this.armory.hammer({ x: ix, y: iy, R, ix, iy, size: crit ? 2 : 1.4, color: crit ? '#fff3a8' : C.lemon, wind: 0.12, onLaunch: () => sx.swing('hammer'), onImpact: hit(dmg, crit ? 'ultra' : 'heavy') });
        break;
      case 'sword':
        this.armory.sword({ x: ix, y: iy, R: R * 0.9, color: C.cyan, onLaunch: () => sx.swing('sword'), onImpact: hit(dmg / 2, 'medium') });
        this.armory.sword({ x: ix, y: iy, R: R * 0.9, color: C.cyan, flip: true, delay: 0.1, onLaunch: () => sx.swing('sword'), onImpact: hit(dmg / 2, 'medium') });
        break;
      case 'lightning':
        this.armory.lightning({ x: ix, y: iy, R: R * 0.65, color: C.grape, onImpact: hit(dmg, 'medium') });
        break;
      case 'missiles':
        for (let i = 0; i < 3; i++) this.armory.rocket({ ...from, x: ix + (i - 1) * 20, y: iy, R: R * 0.5, delay: i * 0.06, onLaunch: () => sx.swing('rocket'), onImpact: hit(dmg / 3, 'light') });
        break;
      default:
        this.armory.fireball({ ...from, x: ix, y: iy, R: R * 0.5, onLaunch: () => sx.swing('fireball'), onImpact: hit(dmg, 'medium') });
    }
  }

  // player weapon lands in the enemy wave: area-blasts 3-9 enemies + feeds FINISH CHARGE and CHAIN
  waveHit(x, y, dmg, weight, kind, crit) {
    const a = this.a;
    if (this.ended) return;
    const light = weight === 'light';
    const rad = weight === 'ultra' ? 92 : weight === 'heavy' ? 74 : light ? 52 : 64;
    const killed = blastArea(this, x, y, { radius: rad, maxKills: weight === 'ultra' ? 12 : light ? 5 : 8, color: crit ? '#fff3a8' : GOLD, power: 2, big: weight === 'ultra' });
    this.jolt(weight === 'ultra' ? 20 : weight === 'heavy' ? 12 : light ? 4 : 7, { zoom: weight === 'ultra' ? 0.045 : weight === 'heavy' ? 0.025 : 0.008, stop: weight === 'ultra' ? 0.06 : weight === 'heavy' ? 0.03 : 0 });
    if (a.sfx) a.sfx.weapon(kind, weight, a.rush ? a.rush.n : 0);
    a.spawn(x, y, light ? 6 : 16, { colors: [C.lemon, '#ffffff', C.pink], speed: light ? 180 : 280, g: 500, life: 0.4 });
    if (!light && !this.calm) a.ring(x, y, rad * 0.55, crit ? '#fff3a8' : C.lemon, 0.25, 3);
    if (!killed) {
      a.pop(x + rand(-10, 10), y - 6, fmt(Math.round(dmg * 47)), crit ? '#fff3a8' : C.ink, light ? 12 : crit ? 22 : 16);
      this.hitChain(1);
    }
    this.addCharge(dmg + killed * 2);
  }

  addCharge(dmg) {
    const before = this.chargeStage();
    this.charge = Math.min(CHARGE_TOP, this.charge + dmg);
    const st = this.chargeStage();
    if (st <= before) return;
    const L = this.L();
    this.a.pop(64, 72, `FIN ×${CHARGE[st].m.toFixed(1)}!`, GOLD, 15 + st * 2);
    this.a.ring(64, 72, 26, GOLD, 0.35, 3);
    if (this.snd) this.snd.chargeUp(st);
  }

  // a key typed during the Swarm: the glyph flies into an enemy cluster and detonates it
  typeAttack(key, crit) {
    if (this.ended || this.core.dead) return;
    const a = this.a;
    const tgt = pickClusterTarget(this);
    const ch = key && key.length === 1 && key.trim() ? key : pick(['◆', '★', '✦', '▲']);
    const dmg = (crit ? 10 : 3) * (a.econ ? a.econ.effect('drill') : 1);
    this.armory.glyph({ x0: a.w * rand(0.2, 0.8), y0: a.h + 10, x: tgt.x, y: tgt.y, R: 22, ch, big: crit, onImpact: (it) => {
      this.waveHit(it.hx, it.hy, dmg, crit ? 'heavy' : 'light', 'glyph', crit);
      a.payout(Math.max(1, Math.round((crit ? 3 : 1) * this.div)), it.hx, it.hy, crit);
    } });
  }

  // a tap on an agent: a ring, a chime, stars, and a HASTE + CRIT UP boost
  cheer(A) {
    const a = this.a;
    const p = this.agentPos(A);
    A.cheer = 1;
    A.kick = 1;
    a.ring(p.x, p.y, this.L().ag.s * 2.1, GOLD, 0.4, 3);
    a.spawn(p.x, p.y, 14, { colors: [GOLD, '#ffffff', A.color], speed: 210, g: 150, life: 0.6 });
    this.applyBuff(A, 'haste', 8, true);
    this.applyBuff(A, 'crit', 8, false);
    this.addOverdrive(14, A);
    if (this.snd) this.snd.cheer(A.i);
  }

  // LUCKY DATA: a tap on the gold orb pays (now and then four times as much) and buffs every agent
  grab(o) {
    const a = this.a;
    this.orbs = this.orbs.filter((x) => x !== o);
    this.orbsGot++;
    const big = Math.random() < 0.08;
    const amount = Math.ceil(rand(12, 30) * this.div * (big ? 4 : 1));
    a.loot(amount, o.x, o.y, big ? 14 : 8, GOLD);
    a.pop(o.x, o.y - 14, `LUCKY DATA +${fmt(amount)}`, GOLD, big ? 22 : 17);
    a.ring(o.x, o.y, 44, GOLD, 0.42, 4);
    a.spawn(o.x, o.y, 28, { colors: [GOLD, '#fff8d0', '#ffffff'], speed: 320, g: 300, life: 0.72 });
    for (const A of this.agents.values()) {
      A.cheer = 1;
      this.lasers.push({ agent: A.id, kind: 'cheer', x: o.x, y: o.y, born: a.t });
      this.applyBuff(A, big ? 'atk' : 'haste', 9, false);
      this.applyBuff(A, 'crit', 9, false);
    }
    this.addOverdrive(35);
    if (this.snd) this.snd.orbGrab(big);
    if (big) a.celebrate(2, 'MEGA DATA!', { color: GOLD, x: o.x, y: o.y, kind: 'money' });
  }

  spawnOrb() {
    const L = this.L();
    const side = Math.random() < 0.5 ? -1 : 1;
    const top = L.core.y - L.core.R * 0.4;
    const bottom = L.ag.y - L.ag.s * 2.4;
    const y = top + Math.random() * Math.max(10, bottom - top);
    const r = clamp(L.ag.s * 0.55, 9, 14);
    this.orbs.push({ x: side < 0 ? -r : L.w + r, y0: y, y, vx: (side < 0 ? 1 : -1) * (L.w / rand(6.5, 8.5)), r, ph: Math.random() * 6, born: this.a.t });
    if (this.snd) this.snd.orbAppear();
  }

  tapHint() {
    return this.ended || this.core.dead ? { tap: 'arena.tap.strike', hold: null } : { tap: 'arena.tap.swarm', hold: 'arena.tap.rush' };
  }

  // ── every frame (dt is 0 during a hit-stop; background: true skips visual-only combat/waves when ARENA is off-screen) ──
  update(dt, { background = false } = {}) {
    const a = this.a;
    const now = a.t;
    const K = this.core;
    // camera impulse decay (immediately zeroed in FX: CALM)
    if (this.calm) {
      this.cam.shake = 0;
      this.cam.zoom = 0;
      this.cam.rot = 0;
    } else if (dt > 0) {
      this.cam.shake = this.cam.shake > 0.25 ? this.cam.shake * Math.pow(0.015, dt) : 0;
      this.cam.zoom = this.cam.zoom > 0.001 ? this.cam.zoom * Math.pow(0.004, dt) : 0;
      this.cam.rot = Math.abs(this.cam.rot) > 0.0004 ? this.cam.rot * Math.pow(0.002, dt) : 0;
    }
    const open = this.openCount();
    const total = this.tasks.size;
    if (!K.dead) {
      K.spin += dt * (0.5 + K.heat * 1.1 + (this.verifying ? 0.7 : 0));
      K.kv += (-K.kx * 130 - K.kv * 11) * dt;
      K.kx = clamp(K.kx + K.kv * dt, -34, 34);
      K.flash = Math.max(0, K.flash - dt * 3.2);
      const heatTo = this.ended ? 0 : this.verifying ? 0.85 : total >= 2 && open > 0 && open <= 2 ? (open === 1 ? 1 : 0.65) : 0;
      K.heat += (heatTo - K.heat) * Math.min(1, dt * 2.2);
      // the HP is the share of tasks still open; it stays above 0 until the goal is reached
      const hpTo = total ? Math.max(0.03, open / total) : 1;
      K.hp += (hpTo - K.hp) * Math.min(1, dt * 4);
    }
    if (open !== this.lastOpen) {
      if (open === 1 && this.lastOpen != null && this.lastOpen > 1 && total >= 2 && !this.ended && !this.silent) {
        const P = this.L().core;
        a.pop(P.x, P.y + P.R + 30, 'LAST TASK!', C.orange, 22);
        this.jolt(16, { zoom: 0.04, flash: 0.22 });
        if (this.snd) this.snd.lastTask();
      }
      this.lastOpen = open;
    }
    const fade = (v, rate) => Math.max(0, v - dt * rate);
    const liveFight = !background && !this.ended && !this.core.dead && !this.silent && dt > 0;
    const nAg = Math.max(1, this.agents.size);
    const rateScale = nAg >= 6 ? Math.sqrt(nAg / 4) : 1;
    const workers = [];
    for (const A of this.agents.values()) {
      A.kick = fade(A.kick, 3.8);
      A.glow = fade(A.glow, 1.1);
      A.cheer = fade(A.cheer, 1.0);
      A.err = fade(A.err, 0.4);
      A.buffFlash = fade(A.buffFlash, 2.2);
      A.dx += ((A.dxTo || 0) - (A.dx || 0)) * Math.min(1, dt * 11);
      A.dy = (A.dy || 0) * Math.pow(0.002, dt);
      if (A.afterimages && A.afterimages.length) A.afterimages = A.afterimages.filter((g) => now - g.born < g.life);
      if (A.buffs && A.buffs.size) {
        for (const [k, b] of A.buffs) if (b.until <= now) A.buffs.delete(k);
      }
      if (!liveFight || A.cond === 'held') continue;
      const busy = WORKING.has(A.state);
      if (busy) {
        workers.push(A);
        const speed = (this.hasBuff(A, 'haste') ? 1.75 : 1) * (this.synergy.n >= 3 ? 1.25 : 1);
        A.atkT -= dt * speed;
        if (A.atkT <= 0) {
          A.atkT = rand(0.22, 0.44) * rateScale;
          this.fireAuto(A, false);
        }
        A.dashT -= dt * speed;
        if (A.dashT <= 0) {
          A.dashT = rand(0.85, 1.65) * rateScale;
          this.dashAgent(A);
        }
      } else if (open > 0 && A.cond !== 'error') {
        // standby squad members fire covering lasers so the whole formation stays fast and energetic
        A.atkT -= dt;
        if (A.atkT <= 0) {
          A.atkT = rand(0.85, 1.45) * rateScale;
          this.fireAuto(A, true);
        }
      }
    }
    // mutual support buffs between active teammates so they visibly empower each other
    if (liveFight && workers.length >= 2) {
      this.supportT -= dt;
      if (this.supportT <= 0) {
        this.supportT = rand(1.4, 2.2);
        const giver = workers[this.buffCount % workers.length];
        const receiver = workers[(this.buffCount + 1) % workers.length];
        if (giver && receiver && giver.id !== receiver.id) this.buffAlly(giver, receiver);
      }
    }
    // chain decay & pop animation
    this.chain.pop = fade(this.chain.pop, 4.5);
    if (this.chain.n > 0 && now - this.chain.at > CHAIN_WINDOW) {
      this.chain.n = 0;
      this.chain.stage = 0;
    }
    // active cut-in & crossfire lifecycle
    if (this.cutin && now >= this.cutin.born + this.cutin.dur) this.cutin = null;
    if (this.crossfire) {
      const cf = this.crossfire;
      if (!cf.hitDone && now >= cf.born + 0.22) {
        cf.hitDone = true;
        this.crossfireImpact(cf);
      }
      if (now >= cf.born + cf.dur) this.crossfire = null;
    }
    if (this.beams.length) this.beams = this.beams.filter((b) => now - b.born < b.dur);
    if (this.buffBeams.length) this.buffBeams = this.buffBeams.filter((b) => now - b.born < b.dur);
    for (const T of this.tasks.values()) {
      T.mark = fade(T.mark, 0.6);
      T.flash = fade(T.flash, 2);
    }
    for (const [id, s] of this.says) if (now - s.at > 3.4) this.says.delete(id);
    if (this.lasers.length) this.lasers = this.lasers.filter((l) => now - l.born < 0.7);
    if (this.shields.length) this.shields = this.shields.filter((s) => now - s.born < 1.6);
    if (this.banners.length) this.banners = this.banners.filter((b) => now - b.born < b.life);
    for (const s of this.shots) {
      if (s.landed || now < s.born) continue;
      const k = (now - s.born) / s.dur;
      if (k >= (s.ok ? 1 : 0.7)) {
        s.landed = true;
        this.shotLands(s);
      }
    }
    if (this.shots.length) this.shots = this.shots.filter((s) => !s.landed);
    for (const r of this.relays) {
      if (!r.launched && now >= r.born) {
        r.launched = true;
        if (this.snd) this.snd.relay(r.n);
      }
      if (!r.landed && now >= r.born + r.dur) {
        r.landed = true;
        this.relayLands(r);
      }
    }
    if (this.relays.length) this.relays = this.relays.filter((r) => !r.landed);
    // the gold orbs: they cross the stage, and come only while the board is on screen and the Swarm runs
    for (const o of this.orbs) {
      o.x += o.vx * dt;
      o.y = o.y0 + (this.calm ? 0 : Math.sin((now - o.born) * 2.2 + o.ph) * 14);
    }
    if (this.orbs.length) this.orbs = this.orbs.filter((o) => o.x > -o.r * 3 && o.x < a.w + o.r * 3);
    const live = !background && !this.ended && !this.silent && a.scene === 'swarm' && (a.seen !== false || a.tapVisible) && !a.covered && this.agents.size > 0;
    if (!live) this.orbAt = Math.max(this.orbAt, now + 4);
    else if (now >= this.orbAt) {
      this.spawnOrb();
      this.orbAt = now + rand(...ORB_GAP);
    }
    // the check command's gauge ticks while it runs; the goal check rolls the drums
    if (this.check && this.check.state === 'running' && !this.ended && !this.silent && now - this.tickAt >= 0.6) {
      this.tickAt = now;
      if (this.snd) this.snd.checkTick(this.ticks++);
    }
    if (this.verifying && !this.ended && !this.silent && now - this.rollAt >= 2.6) {
      this.rollAt = now;
      if (this.snd) this.snd.verifyRoll(2.6);
    }
    if (background) {
      if (this.armory.items && this.armory.items.length) this.armory.update(dt);
    } else {
      this.armory.update(dt, (x, y, kind, color) => a.spawn(x, y, 1, { colors: [color, '#ffffff'], speed: 30, g: 0, life: 0.25 }));
      updateWaves(this, dt);
    }
    this.updateBoss(dt);
    this.updateFinale();
  }

  // the board leaves (another session, a new turn): what flies stops
  dispose() {
    this.orbs = [];
    this.armory.clear();
    this.relays = [];
    this.shots = [];
    this.beams = [];
    this.buffBeams = [];
    this.enemies = [];
    this.enemyBlasts = [];
    this.cutin = null;
    this.crossfire = null;
  }

  // main.js: a payout finale of its own is due at the end (the RESULT waits for it)
  get payoutDue() {
    return !!(this.finale && this.finale.kind === 'win' && !this.finale.paid);
  }
}
