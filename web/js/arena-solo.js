// The ARENA's solo RAID (Issue #8: moved from arena.js as they were): one workflow's phases as boss fights, the
// party's and the player's attacks, the boss, the minions and the RAID screen. arena.js adds these methods to Arena
// with mixin(Arena, ArenaSolo): `this` is the Arena.
import { C, FONT_DISPLAY, FONT_MONO, fmtBig } from './theme.js';
import { TAU, SHARE, clamp, WEAPON_CYCLE, BOSSES, pick, SPECIAL_INFO, WEIGHTS, DISPLAY, SPECIALS, back, fitText, glyphText, ease, WEAPON_ICON, roundRect } from './arena-common.js';
import { arenaNames } from './sponsors.js';
import { t } from './i18n.js';

export class ArenaSolo {
  // ── workflow: raid ──────────────────────────────────────────────────
  // Each workflow phase is a boss fight.
  //  - Party members auto-attack with their own weapon (hammer / sword / thunder /
  //    missiles / fireball). Their chip damage approaches, but never reaches, their
  //    share of the boss HP until the member really finishes, so the bar stays honest.
  //  - The player attacks with everything: click = giant hammer, hold = rush,
  //    typing = thrown glyphs, Enter = LINE BREAKER beam, wheel = rockets.
  //    Hit streaks trigger specials (HAMMER RAIN → THUNDER STORM → METEOR → OMNI-STRIKE).
  //    Player damage can push the boss to its last stand but never finishes it.
  //  - Hit feel: hit-stop scaled by weight, knockback spring, white flash, squash,
  //    persistent scars, shake, layered impact sounds, numbers that go up.
  //  - When no event arrives for a while the boss gets angry and spawns minions.
  workflowStart(wf) {
    if (this.pm) return this.pmWorkflow(wf); // an orchestrator RAID plays on the party field
    const phases = (wf.phases || []).map((p, i) => ({
      id: p.id,
      title: p.title,
      idx: i,
      status: 'pending',
      boss: null,
      members: (p.members || []).map((m, j) => ({ id: m.id, label: m.label, idx: j, weapon: WEAPON_CYCLE[(i + j) % WEAPON_CYCLE.length], status: 'pending', at: this.t, dealt: 0, inflight: 0, runSince: 0, atkT: Math.random() * 0.6, atkEvery: 0.6, note: '', noteAt: -9, tokens: 0, x: 0, y: 0, recoil: 0 })),
    }));
    this.wf = { id: wf.id, title: wf.title || 'Workflow', phases, done: false, born: this.t, doneCount: 0, total: phases.reduce((a, p) => a + p.members.length, 0), lastEvent: this.t, minions: [], spawnT: 0.4, routeX: null, enrage: 0 };
    // a sponsor's name on each phase's boss, one name per phase while they last (sponsors.js)
    this.wf.named = arenaNames(`${wf.id || ''}${wf.title || ''}`);
    this.armory.clear();
    this.pc = { n: 0, lastAt: -9, total: 0, fired: {}, pop: 0, ever: 0 };
    if (this.theaterBusy()) this.request('workflow');
    else {
      this.lockUntil = 0;
      this.setScene('workflow');
    }
  }

  raidPhase() {
    const Wf = this.wf;
    if (!Wf || !Wf.phases.length) return null;
    return Wf.phases.find((p) => p.status === 'running') || Wf.phases.find((p) => p.status !== 'done') || Wf.phases[Wf.phases.length - 1];
  }

  raidAlive() {
    if (this.scene !== 'workflow' || !this.wf || this.wf.done) return false;
    const ph = this.raidPhase();
    return !!(ph && ph.boss && !ph.boss.dead && this.t >= ph.boss.born);
  }

  bossPos() {
    const top = 104;
    const bottom = this.h - 40;
    return { x: this.w * 0.66, y: (top + bottom) / 2 + 6, R: Math.max(24, Math.min(this.w * 0.14, (bottom - top) * 0.3)) };
  }

  // a point on (or inside) the boss closest to (x, y)
  onBoss(x, y, frac = 0.85) {
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const cx = bp.x + (ph && ph.boss ? ph.boss.kx : 0);
    const dx = x - cx;
    const dy = y - bp.y;
    const d = Math.hypot(dx, dy);
    const lim = bp.R * frac;
    return d > lim ? [cx + (dx / d) * lim, bp.y + (dy / d) * lim] : [x, y];
  }

  ensureBoss(p) {
    if (!p.boss) {
      const def = BOSSES[p.idx % BOSSES.length];
      // if the previous boss just died, let its explosion play before the next one rises
      const prev = this.wf.phases[p.idx - 1];
      const delay = prev && prev.boss && prev.boss.dead ? Math.max(0, prev.boss.deadAt + 0.6 - this.t) : 0;
      p.boss = { name: def.name, color: def.color, maxHp: SHARE * Math.max(1, p.members.length), shown: 1, born: this.t + delay, flinch: 0, dead: false, deadAt: 0, blink: 0, kx: 0, kv: 0, flash: 0, dizzy: 0, shieldFlash: 0, scars: [] };
      p.boss.sponsor = (this.wf.named && this.wf.named[p.idx]) || null;
      setTimeout(() => this.sfx.bossAppear(), delay * 1000);
    }
    return p.boss;
  }

  bossFrac(p) {
    const dealt = p.members.reduce((a, m) => a + m.dealt, 0);
    return clamp(1 - dealt / p.boss.maxHp, 0, 1);
  }

  // the player has pushed every running member to the honest cap: the boss
  // holds a shield until the agent actually finishes
  lastStand(p) {
    const running = p.members.filter((m) => m.status === 'running');
    return running.length > 0 && running.every((m) => SHARE * 0.95 - m.dealt - m.inflight < 1);
  }

  raidRunning() {
    const p = this.raidPhase();
    return p ? p.members.filter((m) => m.status === 'running').length : 0;
  }

  layoutRaid() {
    const p = this.raidPhase();
    if (!p) return;
    const top = 116;
    const bottom = this.h - 52;
    const k = p.members.length;
    const x = this.w * 0.14;
    p.members.forEach((m, j) => {
      m.x = x;
      m.y = k === 1 ? (top + bottom) / 2 : top + (bottom - top) * (j / (k - 1));
    });
  }

  workflowUpdate(ev) {
    if (this.pm) return this.pmWorkflowUpdate(ev);
    const Wf = this.wf;
    if (!Wf || ev.id !== Wf.id) return;
    Wf.lastEvent = this.t;
    const ph = Wf.phases.find((p) => p.id === ev.phaseId);
    if (!ph) return;
    if (!ev.memberId) {
      ph.status = ev.status;
      if (ev.status === 'running') this.ensureBoss(ph);
      if (ev.status === 'done' || ev.status === 'failed') this.defeatBoss(ph);
      return;
    }
    const m = ph.members.find((x) => x.id === ev.memberId);
    if (!m) return;
    if (ph.status === 'pending') ph.status = 'running';
    this.ensureBoss(ph);
    this.layoutRaid();
    if (ev.note) {
      m.note = String(ev.note);
      m.noteAt = this.t;
      this.sfx.bark();
    }
    if (ev.tokens) m.tokens = ev.tokens;
    const prev = m.status;
    m.status = ev.status;
    if (ev.status === 'running' && !m.runSince) m.runSince = this.t;
    if (ev.status !== prev) {
      m.at = this.t;
      if (ev.status === 'done') {
        Wf.doneCount++;
        const rest = SHARE - m.dealt - m.inflight;
        if (rest > 0) this.memberAttack(m, ph, Math.round(rest), true);
        this.spawn(m.x, m.y, 18, { colors: [C.mint, C.lemon, '#fff'], speed: 180, g: 100, life: 0.6 });
        this.pop(m.x + 40, m.y - 20, 'FINISH!', C.mint, 16);
      } else if (ev.status === 'failed') {
        this.sfx.castDone(false);
        this.spawn(m.x, m.y, 18, { colors: [C.red, '#5a1020'], speed: 200, g: 600, life: 0.8, kind: 'debris' });
      }
    }
  }

  // ── party attacks ──
  memberAttack(m, ph, dmg, big) {
    const bp = this.bossPos();
    const x = bp.x + (ph.boss ? ph.boss.kx : 0);
    const y = bp.y;
    const R = bp.R;
    m.inflight += dmg;
    m.recoil = 1;
    const impact = (part, w) => (it, idx, last) => this.raidImpact({ x: it.hx, y: it.hy, dmg: part, weight: big && last ? 'heavy' : w, kind: it.kind, by: 'member', m, ph, color: it.color });
    const from = { x0: m.x + 14, y0: m.y };
    const muzzle = () => this.spawn(m.x + 16, m.y, 6, { colors: [C.lemon, '#fff'], speed: 170, g: 0, life: 0.2, angle: 0, spread: 1.2 });
    switch (m.weapon) {
      case 'hammer':
        this.armory.hammer({ x, y, R, size: big ? 1.7 : 1, color: big ? C.lemon : '#ffd23f', onLaunch: () => this.sfx.swing('hammer'), onImpact: impact(dmg, 'medium') });
        break;
      case 'sword':
        this.armory.sword({ x, y, R, color: C.cyan, onLaunch: () => this.sfx.swing('sword'), onImpact: impact(dmg / 2, 'light') });
        this.armory.sword({ x, y, R, color: C.cyan, flip: true, delay: 0.1, onLaunch: () => this.sfx.swing('sword'), onImpact: impact(dmg / 2, 'light') });
        break;
      case 'lightning':
        this.armory.lightning({ x, y, R, color: C.grape, onImpact: impact(dmg, 'medium') });
        break;
      case 'missiles':
        for (let i = 0; i < 4; i++) {
          this.armory.rocket({ ...from, x, y, R, delay: i * 0.06, onLaunch: () => { muzzle(); this.sfx.swing('rocket'); }, onImpact: impact(dmg / 4, 'light') });
        }
        break;
      default:
        this.armory.fireball({ ...from, x, y, R, onLaunch: () => { muzzle(); this.sfx.swing('fireball'); }, onImpact: impact(dmg, 'medium') });
    }
  }

  // ── player attacks ──
  playerSmash(x, y, crit) {
    if (!this.raidAlive()) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const [ix, iy] = this.onBoss(x, y);
    const dmg = 12 * this.econ.effect('drill') * (crit ? 4 : 1);
    this.armory.hammer({ x: bp.x, y: bp.y, R: bp.R, ix, iy, size: crit ? 2.3 : 1.75, color: crit ? '#fff3a8' : C.lemon, wind: 0.12, onLaunch: () => this.sfx.swing('hammer'), onImpact: (it) => this.raidImpact({ x: it.hx, y: it.hy, dmg, weight: crit ? 'ultra' : 'heavy', kind: 'hammer', by: 'player', ph, color: C.lemon, crit }) });
  }

  playerFlurry(x, y) {
    if (!this.raidAlive()) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const crit = Math.random() < this.econ.effect('crit');
    const n = (this.flurryN = (this.flurryN || 0) + 1);
    const dmg = 4 * this.econ.effect('drill') * (crit ? 4 : 1);
    const weight = crit ? 'heavy' : n % 4 === 0 ? 'medium' : 'light';
    const onImpact = (it) => this.raidImpact({ x: it.hx, y: it.hy, dmg, weight, kind: it.kind, by: 'player', ph, color: it.color, crit });
    const [ix, iy] = this.onBoss(x + (Math.random() - 0.5) * 40, y + (Math.random() - 0.5) * 40);
    if (n % 2) {
      this.armory.hammer({ x: bp.x, y: bp.y, R: bp.R, ix, iy, size: crit ? 1.4 : 0.8, wind: 0.08, color: '#ffd23f', onImpact });
    } else {
      this.armory.sword({ x: ix, y: iy, R: bp.R * 0.75, color: C.pink, flip: n % 4 === 0, onLaunch: () => this.sfx.swing('sword'), onImpact });
    }
  }

  typeAttack(key, crit) {
    if (!this.raidAlive()) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const ch = key && key.length === 1 && key.trim() ? key : pick(['ド', 'ー', 'パ', 'ミ', 'ン', '◆', '★']); // i18n-ok: decoration glyphs
    const dmg = (crit ? 10 : 3) * this.econ.effect('drill');
    this.armory.glyph({ x0: this.w * (0.22 + Math.random() * 0.36), y0: this.h + 10, x: bp.x + ph.boss.kx, y: bp.y, R: bp.R, ch, big: crit, onImpact: (it) => this.raidImpact({ x: it.hx, y: it.hy, dmg, weight: crit ? 'heavy' : 'light', kind: 'glyph', by: 'player', ph, color: C.mint, crit }) });
  }

  lineAttack(combo) {
    if (combo > 0 && this.pmFighting()) return this.pmLine(combo);
    if (!this.raidAlive() || combo <= 0) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const total = clamp(combo * 0.9, 6, 90) * this.econ.effect('drill');
    const ticks = 6;
    this.sfx.swing('beam');
    this.pop(this.w * 0.36, bp.y - bp.R - 34, `LINE BREAKER ×${combo}`, C.pink, 18);
    this.armory.beam({ x0: 0, y0: bp.y, x: bp.x + ph.boss.kx, y: bp.y, R: bp.R, ticks, onImpact: (it, idx, last) => this.raidImpact({ x: it.hx + (Math.random() - 0.5) * 20, y: it.hy + (Math.random() - 0.5) * bp.R * 0.6, dmg: total / ticks, weight: last ? 'heavy' : 'light', kind: 'beam', by: 'player', ph, color: C.pink }) });
  }

  wheelAttack(y) {
    if (this.pmFighting()) return this.pmWheel(y);
    if (!this.raidAlive()) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const dmg = 2 * this.econ.effect('drill');
    this.armory.rocket({ x0: -10, y0: clamp(y, 100, this.h - 40), x: bp.x + ph.boss.kx, y: bp.y, R: bp.R, dur: 0.32, color: C.cyan, onLaunch: () => this.sfx.swing('rocket'), onImpact: (it) => this.raidImpact({ x: it.hx, y: it.hy, dmg, weight: 'light', kind: 'rocket', by: 'player', ph, color: C.cyan }) });
  }

  special(name) {
    if (this.pmFighting()) return this.pmSpecial(name);
    if (!this.raidAlive()) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const drill = this.econ.effect('drill');
    const hit = (dmg, weight) => (it) => this.raidImpact({ x: it.hx, y: it.hy, dmg: dmg * drill, weight, kind: it.kind, by: 'player', ph, color: it.color });
    const info = SPECIAL_INFO[name];
    const bpx = this.bossPos();
    this.celebrate({ rain: 2, storm: 3, meteor: 4, omni: 5 }[name] || 2, info.label, { color: info.color, rainbow: name === 'omni', x: bpx.x, y: bpx.y, kind: 'special' });
    this.flashAll = Math.max(this.flashAll, 0.3);
    const x = bp.x + ph.boss.kx;
    const y = bp.y;
    const R = bp.R;
    if (name === 'rain') {
      for (let i = 0; i < 7; i++) this.armory.hammer({ x, y, R, size: 1.25, delay: i * 0.07, wind: 0.12, onLaunch: () => this.sfx.swing('hammer'), onImpact: hit(6, 'medium') });
    } else if (name === 'storm') {
      for (let i = 0; i < 7; i++) this.armory.lightning({ x, y, R, delay: i * 0.06, onImpact: hit(5, 'medium') });
    } else if (name === 'meteor') {
      this.armory.meteor({ W: this.w, x, y, R, onLaunch: () => this.sfx.swing('meteor'), onImpact: hit(40, 'ultra') });
    } else {
      const kinds = ['hammer', 'sword', 'lightning', 'rocket', 'fireball'];
      for (let i = 0; i < 28; i++) {
        const k = kinds[i % kinds.length];
        const o = { x, y, R, delay: i * 0.055, onImpact: hit(3, 'light') };
        const side = { x0: -10, y0: 100 + Math.random() * (this.h - 150) };
        if (k === 'hammer') this.armory.hammer({ ...o, size: 0.9, wind: 0.1 });
        else if (k === 'sword') this.armory.sword({ ...o, flip: i % 2 === 0, color: C.pink });
        else if (k === 'lightning') this.armory.lightning(o);
        else if (k === 'rocket') this.armory.rocket({ ...o, ...side, dur: 0.3 });
        else this.armory.fireball({ ...o, ...side });
      }
      this.armory.meteor({ W: this.w, x, y, R, delay: 28 * 0.055, onLaunch: () => this.sfx.swing('meteor'), onImpact: hit(30, 'ultra') });
    }
  }

  hitstopReq(s) {
    if (!(s > 0)) return;
    // multi-hits get shorter stops so rapid attacks don't feel sluggish
    if (this.t - this.lastStopAt < 0.2) s *= 0.4;
    this.hitstop = Math.max(this.hitstop, s);
    this.lastStopAt = this.t;
  }

  ring(x, y, r, color, life = 0.35, width = 4) {
    if (!this.isDrawing()) return;
    this.rings.push({ x, y, r, color, life, width, born: this.t });
    if (this.rings.length > 40) this.rings.shift();
  }

  payout(amount, x, y, crit) {
    if (!this.onReward || !(amount > 0)) return;
    const rect = this.c.getBoundingClientRect();
    this.onReward(amount, rect.left + x, rect.top + y, crit);
  }

  // every hit lands here: damage, juice, numbers, sound, combo, payout
  raidImpact({ x, y, dmg, weight = 'light', kind, by, m, ph, color = '#fff', crit = false }) {
    const Wf = this.wf;
    if (!Wf) return;
    ph = ph || this.raidPhase();
    const b = ph && ph.boss;
    const bp = this.bossPos();
    const W8 = WEIGHTS[weight] || WEIGHTS.light;
    if (by === 'member' && m) {
      m.inflight = Math.max(0, m.inflight - dmg);
      m.dealt = Math.min(SHARE, m.dealt + dmg);
    }
    if (!b || b.dead) {
      this.spawn(x, y, 6, { colors: [color, '#fff'], speed: 140, g: 200, life: 0.3 });
      return;
    }
    let shielded = false;
    if (by === 'player') {
      const running = ph.members.filter((mm) => mm.status === 'running');
      let applied = 0;
      for (const mm of running) {
        const d = Math.min(SHARE * 0.95 - mm.dealt - mm.inflight, dmg / Math.max(1, running.length));
        if (d > 0) {
          mm.dealt += d;
          applied += d;
        }
      }
      shielded = running.length > 0 && applied < dmg * 0.2;
    }
    const shown = Math.max(1, Math.round(dmg * DISPLAY * (0.8 + Math.random() * 0.4)));

    if (shielded) {
      b.shieldFlash = 1;
      this.spawn(x, y, 10, { colors: [C.cyan, '#fff'], speed: 220, g: 0, life: 0.35 });
      this.sfx.shieldHit();
      if (Math.random() < 0.3) this.pop(x, y - 16, 'GUARD', C.cyan, 12);
    } else {
      b.kv += W8.knock * (x <= bp.x + b.kx ? 1 : -1);
      b.flash = Math.max(b.flash, W8.flash);
      b.flinch = Math.min(1, b.flinch + W8.flinch);
      if (W8.dizzy) b.dizzy = Math.max(b.dizzy, W8.dizzy);
      if (weight !== 'light' && b.scars.length < 24) b.scars.push({ dx: (x - bp.x - b.kx) / bp.R, dy: (y - bp.y) / bp.R, rot: Math.random() * TAU, len: 0.1 + Math.random() * 0.14 });
      this.hitstopReq(W8.stop);
      this.shake = Math.max(this.shake, W8.shake);
      if (W8.flashAll) this.flashAll = Math.max(this.flashAll, Math.min(0.18, W8.flashAll));
      this.spawn(x, y, W8.sparks, { colors: [color, '#fff', C.lemon], speed: 200 + W8.shake * 30, g: 250, life: 0.45 });
      if (weight === 'heavy' || weight === 'ultra') {
        this.impact(x, y, 3, weight === 'ultra', this.pc.n % 2, color);
        this.spawn(x, y, weight === 'ultra' ? 30 : 14, { kind: 'debris', colors: [b.color, '#2a1a4d'], speed: 320, g: 900, life: 1.2, size: 3 });
        this.ring(x, y, weight === 'ultra' ? 170 : 85, color, 0.4, weight === 'ultra' ? 7 : 5);
      } else if (weight === 'medium') {
        this.ring(x, y, 42, color, 0.25, 3);
      }
    }
    // Read player and party damage on opposite sides of the impact. Keep the face and HP bar clear.
    const size = Math.min(this.w * 0.075, { light: 12, medium: 15, heavy: 21, ultra: 30 }[weight] + (crit ? 6 : 0));
    const col = shielded ? C.cyan : crit ? C.lemon : weight === 'ultra' ? C.orange : weight === 'heavy' ? C.lemon : by === 'player' ? C.pink : C.ink;
    const player = by === 'player';
    const px = player ? bp.x - bp.R - Math.min(48, this.w * 0.14) : Math.min(this.w - size * 2, bp.x + bp.R + 28);
    this.pop(px, bp.y + 12 + Math.random() * 10, `${fmtBig(shown)}${crit ? '!' : ''}`, col, size, crit ? -0.16 : 0, player);
    if (this.scene === 'workflow') this.sfx.weapon(kind, weight, by === 'player' ? this.pc.n : 0);
    if (by === 'player') this.playerHit(shown, x, y, weight, crit);
  }

  playerHit(shown, x, y, weight, crit) {
    const P = this.pc;
    if (this.t - P.lastAt > 1.4) {
      P.n = 0;
      P.total = 0;
      P.fired = {};
      P.encore = 1;
    }
    P.n++;
    P.ever++;
    P.lastAt = this.t;
    P.total += shown;
    P.pop = 1;
    // specials escalate with the streak; a short cooldown keeps them from chaining into a blur
    if (this.t - (P.specialAt || -9) > 1.5) {
      const next = SPECIALS.find((s) => P.n >= s.at && !P.fired[s.at]);
      const encore = P.n >= 200 && Math.floor(P.n / 100) > (P.encore || 1);
      if (next || encore) {
        if (next) P.fired[next.at] = true;
        else P.encore = Math.floor(P.n / 100);
        P.specialAt = this.t;
        this.special(next ? next.name : 'omni');
      }
    }
    const pay = { light: 0.4, medium: 1, heavy: 2, ultra: 5 }[weight] * this.econ.effect('dividend') * (crit ? 5 : 1);
    this.payout(pay, x, y, crit);
  }

  defeatBoss(ph) {
    const b = this.ensureBoss(ph);
    if (b.dead) return;
    ph.members.forEach((m) => {
      m.dealt = SHARE;
      m.inflight = 0;
    });
    b.dead = true;
    b.deadAt = this.t;
    const bp = this.bossPos();
    this.spawn(bp.x, bp.y, 70, { colors: [b.color, C.lemon, '#fff'], speed: 420, g: 300, life: 1.1 });
    this.spawn(bp.x, bp.y, 34, { colors: ['#ffd23f', '#fff3a8'], speed: 320, g: 650, life: 1.6, kind: 'coin' });
    this.ring(bp.x, bp.y, 220, b.color, 0.6, 8);
    this.hitstopReq(0.12);
    this.impact(bp.x, bp.y, 5, true, 2, b.color);
    this.flashAll = Math.max(this.flashAll, 0.2);
    this.sfx.bossDown();
    this.shake = Math.max(this.shake, 14);
    this.pop(bp.x, bp.y, 'DEFEATED!', C.lemon, 26);
    this.celebrate(2, 'DEFEATED!', { sub: b.name, color: b.color, x: bp.x, y: bp.y, kind: 'raid' });
    this.loot(Math.ceil(10 * ph.members.length * this.econ.effect('dividend')), bp.x, bp.y, 10);
    for (const mn of this.wf.minions) this.spawn(mn.x, mn.y, 8, { colors: [mn.hue, '#fff'], speed: 140, g: 0, life: 0.4 });
    this.wf.minions = [];
  }

  workflowEnd(ev) {
    if (this.pm) return this.pmWorkflowEnd(ev);
    const Wf = this.wf;
    if (!Wf || (ev.id && ev.id !== Wf.id)) return;
    for (const p of Wf.phases) {
      if (p.status !== 'done') {
        p.status = 'done';
        if (p.boss) this.defeatBoss(p);
      }
    }
    Wf.done = true;
    Wf.minions = [];
    this.sfx.fanfare();
    this.lockUntil = this.t + 1.6;
    this.spawn(this.w / 2, this.h / 2, 70, { colors: [C.pink, C.lemon, C.mint, C.cyan], speed: 380, g: 250, life: 1.1 });
    this.pop(this.w / 2, this.h * 0.42, 'RAID CLEAR!', C.lemon, 28);
    this.celebrate(3, 'RAID CLEAR!', { sub: Wf.title, color: C.lemon, x: this.w / 2, y: this.h / 2, kind: 'raid', award: 'workflow' });
  }

  updateRaid(dt, { background = false } = {}) {
    const Wf = this.wf;
    this.layoutRaid();
    const ph = this.raidPhase();
    const b = ph && ph.boss;
    if (b) {
      const a = -320 * b.kx - 16 * b.kv; // knockback spring
      b.kv += a * dt;
      b.kx += b.kv * dt;
      b.flash = Math.max(0, b.flash - dt * 7);
      b.flinch = Math.max(0, b.flinch - dt * 5);
      b.dizzy = Math.max(0, b.dizzy - dt);
      b.shieldFlash = Math.max(0, b.shieldFlash - dt * 4);
      b.shown += (this.bossFrac(ph) - b.shown) * Math.min(1, dt * 2.2);
      b.blink -= dt;
      if (b.blink < -2.5 - Math.random() * 2) b.blink = 0.12;
    }
    if (ph) for (const m of ph.members) m.recoil = Math.max(0, m.recoil - dt * 6);
    this.pc.pop = Math.max(0, this.pc.pop - dt * 4);
    if (ph && b && !b.dead && this.t >= b.born && dt > 0) {
      for (const m of ph.members) {
        if (m.status !== 'running') continue;
        if (background) {
          // off screen: keep honest HP progress synced without throwing weapons, trails, or sounds
          const target = Math.min(SHARE * 0.94, SHARE * 0.9 * (1 - Math.exp(-(this.t - m.runSince) / 3)));
          if (m.dealt < target) m.dealt += (target - m.dealt) * Math.min(1, dt * 1.5);
          continue;
        }
        m.atkT -= dt;
        if (m.atkT > 0) continue;
        m.atkEvery = 0.45 + Math.random() * 0.45;
        m.atkT = m.atkEvery;
        const target = SHARE * 0.9 * (1 - Math.exp(-(this.t - m.runSince) / 3));
        const cap = SHARE * 0.94 - m.dealt - m.inflight;
        const dmg = Math.min(cap, Math.max(0, target - m.dealt - m.inflight) * 0.7 + 2 + Math.random() * 4);
        if (dmg >= 1) this.memberAttack(m, ph, Math.round(dmg), false);
      }
    }
    if (background) {
      if (this.armory.items && this.armory.items.length) this.armory.update(dt);
    } else {
      this.armory.update(dt, (x, y, kind) => {
        if (Math.random() < 0.7) {
          this.spawn(x, y, 1, { colors: kind === 'rocket' ? ['rgba(255,255,255,0.7)', C.dim] : [C.orange, C.lemon, C.red], speed: 30, g: kind === 'rocket' ? -30 : -60, life: kind === 'meteor' ? 0.6 : 0.35, size: kind === 'meteor' ? 4 : 2 });
        }
      });
    }

    if (dt <= 0) return;
    const stall = this.t - Wf.lastEvent;
    Wf.enrage = Wf.done ? 0 : clamp((stall - 1.4) / 1.6, 0, 1);
    if (!background && ph && ph.status === 'running' && b && !b.dead && stall > 1.0 && Wf.minions.length < 5) {
      Wf.spawnT -= dt;
      if (Wf.spawnT <= 0) {
        Wf.spawnT = 0.8 + Math.random() * 0.7;
        const bp = this.bossPos();
        Wf.minions.push({ x: bp.x - bp.R * 0.7, y: bp.y + (Math.random() - 0.5) * bp.R * 1.4, vx: -(26 + Math.random() * 20), vy: (Math.random() - 0.5) * 24, born: this.t, r: 9 + Math.random() * 4, hue: pick([C.red, C.pink, C.orange]) });
        this.sfx.minionSpawn();
      }
    }
    const partyX = this.w * 0.14 + 30;
    for (let i = Wf.minions.length - 1; i >= 0; i--) {
      const mn = Wf.minions[i];
      mn.x += mn.vx * dt;
      mn.y += mn.vy * dt;
      if (mn.y < 110 || mn.y > this.h - 50) mn.vy *= -1;
      if (mn.x < partyX) {
        // reached the party: the members swat it (no penalty, just no reward)
        Wf.minions.splice(i, 1);
        this.spawn(mn.x, mn.y, 8, { colors: [mn.hue, '#fff'], speed: 140, g: 0, life: 0.4 });
      }
    }
  }

  // a minion pops (worth 3); while the boss lives every other tap is a thrown weapon that pays when it lands
  // (null); after the raid a tap is a plain strike
  clickWorkflow(x, y, crit, repeat) {
    const Wf = this.wf;
    if (!Wf) return repeat ? null : { base: this.tapBase() };
    const div = this.econ.effect('dividend');
    for (let i = 0; i < Wf.minions.length; i++) {
      const mn = Wf.minions[i];
      if ((mn.x - x) ** 2 + (mn.y - y) ** 2 < (mn.r + 12) ** 2) {
        Wf.minions.splice(i, 1);
        this.spawn(mn.x, mn.y, 22, { colors: [mn.hue, C.lemon, '#fff'], speed: 240, g: 300, life: 0.6 });
        this.spawn(mn.x, mn.y, 6, { colors: ['#ffd23f'], speed: 220, g: 600, life: 1.0, kind: 'coin' });
        this.hitstopReq(0.03);
        this.sfx.minionPop();
        return { base: Math.ceil(3 * div) };
      }
    }
    // anywhere else in the arena: every input becomes an attack on the boss
    if (this.raidAlive()) {
      if (repeat) this.playerFlurry(x, y);
      else this.playerSmash(x, y, crit);
      return null; // paid on impact
    }
    return repeat ? null : { base: this.tapBase() };
  }

  drawBoss(g, ph, b, bp) {
    const age = this.t - b.born;
    if (age < 0) return;
    let s = back(age / 0.5);
    if (b.dead) {
      const k = (this.t - b.deadAt) / 0.45;
      if (k >= 1) return;
      s *= 1 - ease(k);
    }
    const enr = this.wf.enrage;
    const R = bp.R;
    const cx = bp.x + b.kx;
    g.save();
    g.translate(cx + enr * (Math.random() - 0.5) * 3, bp.y);
    g.scale(s * (1 + b.flinch * 0.14), s * (1 - b.flinch * 0.1));
    const body = new Path2D();
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * TAU;
      const r = R * (1 + 0.06 * Math.sin(a * 5 + this.t * 3) + 0.04 * Math.sin(a * 3 - this.t * 2.2) + enr * 0.05 * Math.sin(a * 9 + this.t * 14));
      if (i) body.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      else body.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    body.closePath();
    const grad = g.createRadialGradient(-R * 0.3, -R * 0.35, R * 0.1, 0, 0, R * 1.15);
    grad.addColorStop(0, b.color);
    grad.addColorStop(1, '#1a0f35');
    const glowCol = enr > 0.3 ? C.red : b.color;
    g.strokeStyle = glowCol;
    g.globalAlpha = 0.18 + enr * 0.12;
    g.lineWidth = 14 + enr * 10;
    g.stroke(body);
    g.globalAlpha = 0.32 + enr * 0.15;
    g.lineWidth = 6 + enr * 4;
    g.stroke(body);
    g.globalAlpha = 1;
    g.fillStyle = grad;
    g.fill(body);
    if (enr > 0) {
      g.fillStyle = `rgba(255,79,94,${enr * 0.35})`;
      g.fill(body);
    }
    // scars stay (permanence)
    g.strokeStyle = 'rgba(11,7,23,0.55)';
    g.lineWidth = 2;
    for (const sc of b.scars) {
      const sx = sc.dx * R;
      const sy = sc.dy * R;
      if (sx * sx + sy * sy > R * R * 0.85) continue;
      const lx = Math.cos(sc.rot) * sc.len * R;
      const ly = Math.sin(sc.rot) * sc.len * R;
      g.beginPath();
      g.moveTo(sx - lx, sy - ly);
      g.lineTo(sx + ly * 0.3, sy - lx * 0.3);
      g.lineTo(sx + lx, sy + ly);
      g.stroke();
    }
    g.lineWidth = 3;
    g.strokeStyle = enr > 0.5 ? C.red : b.color;
    g.stroke(body);
    // eye (× when dizzy from a heavy hit)
    const ex = -R * 0.12;
    const ey = -R * 0.14;
    const er = R * 0.34;
    if (b.dizzy > 0) {
      g.strokeStyle = '#fff';
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(ex - er * 0.6, ey - er * 0.6);
      g.lineTo(ex + er * 0.6, ey + er * 0.6);
      g.moveTo(ex + er * 0.6, ey - er * 0.6);
      g.lineTo(ex - er * 0.6, ey + er * 0.6);
      g.stroke();
      g.fillStyle = C.lemon;
      g.font = `${Math.round(R * 0.25)}px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      for (let i = 0; i < 3; i++) {
        const a = this.t * 6 + (i * TAU) / 3;
        g.fillText('★', Math.cos(a) * R * 0.7, -R * 0.95 + Math.sin(a) * R * 0.18);
      }
    } else {
      const open = b.blink > 0 ? 0.12 : 1;
      g.fillStyle = '#fff';
      g.beginPath();
      g.ellipse(ex, ey, er, er * open, 0, 0, TAU);
      g.fill();
      if (open === 1) {
        g.fillStyle = '#0b0717';
        g.beginPath();
        g.arc(ex - er * 0.4 + Math.sin(this.t * 1.3) * er * 0.12, ey + Math.sin(this.t * 0.7) * er * 0.15, er * 0.45 * (1 - b.flinch * 0.45), 0, TAU);
        g.fill();
      }
    }
    if (enr > 0.15) {
      g.strokeStyle = '#0b0717';
      g.lineWidth = 4;
      g.beginPath();
      g.moveTo(ex - er * 1.1, ey - er * 1.2);
      g.lineTo(ex + er * 0.9, ey - er * 0.7 - enr * er * 0.35);
      g.stroke();
    }
    g.strokeStyle = '#0b0717';
    g.lineWidth = 3;
    g.beginPath();
    const mw = R * 0.6;
    const my = R * 0.42;
    for (let i = 0; i <= 6; i++) {
      const px = -mw / 2 + (mw * i) / 6;
      const py = my + (i % 2 ? -1 : 1) * R * (0.05 + b.flinch * 0.09 + enr * 0.05);
      if (i) g.lineTo(px, py);
      else g.moveTo(px, py);
    }
    g.stroke();
    // white impact flash
    if (b.flash > 0) {
      g.fillStyle = `rgba(255,255,255,${b.flash * (this.lowFlash || this.reduceMotion ? 0.12 : 0.58)})`;
      g.fill(body);
    }
    g.restore();

    // last stand: a shield holds until the agent really finishes
    if (!b.dead && this.lastStand(ph)) {
      g.save();
      g.strokeStyle = C.cyan;
      g.globalAlpha = 0.35 + 0.55 * b.shieldFlash;
      g.lineWidth = 2;
      g.setLineDash([10, 6]);
      g.lineDashOffset = -this.t * 30;
      g.beginPath();
      g.arc(cx, bp.y, R * 1.28, 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = `rgba(79,216,255,${0.05 + 0.18 * b.shieldFlash})`;
      g.fill();
      g.restore();
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.cyan;
      g.fillText(t('arena.lastStand'), cx, bp.y + R * 1.28 + 14);
    }

    // HP bar with a lagging "ghost" chunk
    const frac = this.bossFrac(ph);
    const bw = Math.min(this.w * 0.42, Math.max(120, R * 2.8));
    const bx = bp.x - bw / 2;
    const by = bp.y - R - 20;
    g.fillStyle = 'rgba(255,255,255,0.1)';
    g.fillRect(bx, by, bw, 7);
    g.fillStyle = 'rgba(255,255,255,0.75)';
    g.fillRect(bx, by, bw * b.shown, 7);
    g.fillStyle = enr > 0.5 ? C.red : b.color;
    g.fillRect(bx, by, bw * frac, 7);
    const hp = `HP ${fmtBig(frac * b.maxHp * DISPLAY)}`;
    g.font = `9px ${FONT_MONO}`;
    const nameWidth = Math.max(12, bw - g.measureText(hp).width - 6);
    g.textAlign = 'left';
    g.font = `10px ${FONT_DISPLAY}`;
    g.fillStyle = b.color;
    g.fillText(fitText(g, b.sponsor ? `${b.sponsor} · ${b.name}` : b.name, nameWidth), bx, by - 5);
    g.textAlign = 'right';
    g.font = `9px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    g.fillText(hp, bx + bw, by - 5);
  }

  drawWorkflow(g) {
    const Wf = this.wf;
    if (!Wf) return;
    const { w: W, h: H } = this;
    this.layoutRaid();
    const ph = this.raidPhase();

    // header
    g.textAlign = 'left';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.pink;
    g.fillText('RAID', 12, 22);
    g.textAlign = 'right';
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`${Wf.title} · ${Wf.doneCount}/${Wf.total}`, W - 12, 22);

    // route strip
    const n = Wf.phases.length;
    const ry = 50;
    const rx0 = 44;
    const rx1 = W - 44;
    const nodeX = (i) => (n === 1 ? W / 2 : rx0 + (rx1 - rx0) * (i / (n - 1)));
    g.strokeStyle = 'rgba(143,132,184,0.3)';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(nodeX(0), ry);
    g.lineTo(nodeX(n - 1), ry);
    g.stroke();
    const curIdx = ph ? ph.idx : 0;
    if (curIdx > 0) {
      g.strokeStyle = C.pink;
      g.beginPath();
      g.moveTo(nodeX(0), ry);
      g.lineTo(nodeX(curIdx), ry);
      g.stroke();
    }
    Wf.phases.forEach((p, i) => {
      const x = nodeX(i);
      g.beginPath();
      g.arc(x, ry, 7, 0, TAU);
      if (p.status === 'done') {
        g.fillStyle = C.mint;
        g.fill();
      } else if (p.status === 'running') {
        g.fillStyle = C.lemon;
        g.fill();
        g.strokeStyle = C.lemon;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(x, ry, 10 + 2 * Math.sin(this.t * 6), 0, TAU);
        g.stroke();
      } else {
        g.fillStyle = C.bg;
        g.fill();
        g.strokeStyle = C.dim;
        g.lineWidth = 1.5;
        g.stroke();
      }
      g.textAlign = 'center';
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = p.status === 'done' ? C.mint : p.status === 'running' ? C.lemon : C.dim;
      g.fillText(p.title, x, ry + 22);
    });
    const tx = nodeX(Wf.done ? n - 1 : curIdx);
    Wf.routeX = Wf.routeX == null ? tx : Wf.routeX + (tx - Wf.routeX) * 0.06;
    const moving = Math.abs(tx - Wf.routeX) > 2;
    const tyy = ry - 15 - (moving ? Math.abs(Math.sin(this.t * 10)) * 5 : Math.sin(this.t * 3) * 2);
    g.fillStyle = C.lemon;
    g.beginPath();
    g.moveTo(Wf.routeX, tyy - 6);
    g.lineTo(Wf.routeX + 5, tyy);
    g.lineTo(Wf.routeX, tyy + 6);
    g.lineTo(Wf.routeX - 5, tyy);
    g.closePath();
    g.fill();

    if (!ph) return;
    const bp = this.bossPos();
    if (ph.boss && this.t >= ph.boss.born) this.drawBoss(g, ph, ph.boss, bp);
    else if (!Wf.done) {
      g.textAlign = 'center';
      g.font = `12px ${FONT_DISPLAY}`;
      g.fillStyle = C.dim;
      glyphText(g, `NEXT ▶ ${ph.title}`, bp.x, bp.y + 40);
    }

    this.armory.draw(g);

    // minions
    for (const mn of Wf.minions) {
      const wob = 1 + 0.12 * Math.sin(this.t * 10 + mn.born * 7);
      g.fillStyle = mn.hue;
      g.beginPath();
      g.ellipse(mn.x, mn.y, mn.r * wob, mn.r / wob, 0, 0, TAU);
      g.fill();
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(mn.x - mn.r * 0.35, mn.y - mn.r * 0.15, mn.r * 0.3, 0, TAU);
      g.arc(mn.x + mn.r * 0.25, mn.y - mn.r * 0.15, mn.r * 0.3, 0, TAU);
      g.fill();
      g.fillStyle = '#0b0717';
      g.beginPath();
      g.arc(mn.x - mn.r * 0.45, mn.y - mn.r * 0.1, mn.r * 0.14, 0, TAU);
      g.arc(mn.x + mn.r * 0.15, mn.y - mn.r * 0.1, mn.r * 0.14, 0, TAU);
      g.fill();
      if (Math.sin(this.t * 8 + mn.born) > 0) {
        g.textAlign = 'center';
        g.font = `10px ${FONT_DISPLAY}`;
        g.fillStyle = C.lemon;
        g.fillText('!', mn.x, mn.y - mn.r - 4);
      }
    }

    // party
    const bubbleMax = Math.max(60, bp.x - bp.R - (W * 0.14 + 26) - 10);
    for (const m of ph.members) {
      const r = 13;
      g.save();
      g.translate(m.x - m.recoil * 6, m.y);
      if (m.status === 'running') {
        const pulse = 1 + 0.08 * Math.sin(this.t * 9 + m.idx) + m.recoil * 0.15;
        g.fillStyle = 'rgba(163,123,255,0.4)';
        g.beginPath();
        g.arc(0, 0, r * pulse, 0, TAU);
        g.fill();
        g.strokeStyle = C.grape;
        g.lineWidth = 2;
        g.stroke();
        g.strokeStyle = C.lemon;
        g.lineWidth = 2.5;
        g.beginPath();
        g.arc(0, 0, r + 5, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(1 - m.atkT / m.atkEvery, 0, 1));
        g.stroke();
        g.fillStyle = C.ink;
        g.font = `11px ${FONT_DISPLAY}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        glyphText(g, WEAPON_ICON[m.weapon] || '•', 0, 1);
      } else if (m.status === 'done' || m.status === 'failed') {
        const sc = back((this.t - m.at) / 0.35);
        g.scale(sc, sc);
        g.fillStyle = m.status === 'done' ? C.mint : C.red;
        g.beginPath();
        g.arc(0, 0, r, 0, TAU);
        g.fill();
        g.fillStyle = '#0b0717';
        g.font = `13px ${FONT_DISPLAY}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(m.status === 'done' ? '✓' : '✗', 0, 1);
      } else {
        g.fillStyle = C.bg;
        g.strokeStyle = C.dim;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(0, 0, r - 2, 0, TAU);
        g.fill();
        g.stroke();
      }
      g.restore();
      g.textBaseline = 'alphabetic';
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = m.status === 'pending' ? C.dim : C.ink;
      g.fillText(m.label, m.x, m.y + r + 12);
      if (m.tokens) {
        g.fillStyle = C.dim;
        g.fillText(`${m.tokens >= 1000 ? `${(m.tokens / 1000).toFixed(1)}k` : m.tokens} tok`, m.x, m.y + r + 23);
      }
      const age = this.t - m.noteAt;
      if (m.note && age < 2.6) {
        g.font = `10px ${FONT_MONO}`;
        const text = fitText(g, m.note, bubbleMax - 14);
        const tw = g.measureText(text).width + 14;
        const bx = m.x + r + 12;
        const by = m.y - r - 16;
        g.globalAlpha = Math.min(1, (2.6 - age) / 0.4) * Math.min(1, age / 0.1);
        roundRect(g, bx, by, tw, 18, 6);
        g.fillStyle = C.ink;
        g.fill();
        g.beginPath();
        g.moveTo(bx + 4, by + 18);
        g.lineTo(bx - 4, by + 24);
        g.lineTo(bx + 12, by + 18);
        g.closePath();
        g.fill();
        g.fillStyle = '#1a1030';
        g.textAlign = 'left';
        g.fillText(text, bx + 7, by + 13);
        g.globalAlpha = 1;
      }
    }

    // Keep the streak clear of the boss HP bar on a narrow field.
    const P = this.pc;
    if (P.n > 1 && this.t - P.lastAt < 1.6) {
      const a = clamp((1.6 - (this.t - P.lastAt)) / 0.4, 0, 1);
      const compact = W < 500;
      const x = compact ? W * 0.34 : W - 14;
      const align = compact ? 'center' : 'right';
      g.save();
      g.globalAlpha = a;
      g.translate(x, 102);
      g.rotate(-0.05);
      const s = this.reduceMotion ? 1 : 1 + P.pop * (compact ? 0.14 : 0.35);
      g.scale(s, s);
      g.textAlign = align;
      g.font = `${compact ? 17 : 24}px ${FONT_DISPLAY}`;
      g.lineWidth = 5;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText(`${P.n} HITS`, 0, 0);
      g.fillStyle = P.n >= 100 ? C.pink : P.n >= 50 ? C.orange : P.n >= 25 ? C.grape : P.n >= 10 ? C.lemon : C.ink;
      g.fillText(`${P.n} HITS`, 0, 0);
      g.restore();
      g.globalAlpha = a;
      g.textAlign = align;
      g.font = `10px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      g.fillText(`TOTAL ${fmtBig(P.total)}`, x, 116, W * 0.32);
      const nx = SPECIALS.find((sp) => sp.at > P.n);
      if (nx) {
        g.fillStyle = C.dim;
        g.fillText(`${nx.at - P.n} → ${SPECIAL_INFO[nx.name].label.replace(/!+$/, '')}`, x, 128, W * 0.32);
      }
      g.globalAlpha = 1;
    }

    // footer: party progress + hints
    const frac = Wf.total ? Wf.doneCount / Wf.total : 0;
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(12, H - 14, W - 24, 5);
    const pg = g.createLinearGradient(12, 0, W - 12, 0);
    pg.addColorStop(0, C.pink);
    pg.addColorStop(1, C.lemon);
    g.fillStyle = pg;
    g.fillRect(12, H - 14, (W - 24) * frac, 5);
    g.textAlign = 'center';
    g.font = `10px ${FONT_DISPLAY}`;
    if (Wf.enrage > 0.3) {
      g.globalAlpha = 0.55 + 0.45 * Math.sin(this.t * 7);
      g.fillStyle = C.lemon;
      g.fillText('BOSS ENRAGED — CLICK IT · POP THE MINIONS!', W / 2, H - 22);
      g.globalAlpha = 1;
    } else if (P.ever < 12 && !Wf.done && !this.touch) {
      // the keyboard / wheel inputs (a phone has the tap line under the arena instead)
      g.globalAlpha = 0.5 + 0.3 * Math.sin(this.t * 4);
      g.fillStyle = C.ink;
      g.fillText('CLICK=HAMMER · HOLD=RUSH · TYPE=THROW · ⏎=BEAM · WHEEL=ROCKETS', W / 2, H - 22);
      g.globalAlpha = 1;
    }
  }
}
