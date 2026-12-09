// High-octane RAID ARENA combat FX (Stage 2, R1–R4): sustained camera jolt (shake + zoom punch + micro-tilt),
// rapid neon lasers and real-event super-lasers, team CHAIN, mutual hero buffs across lanes (ATK UP / HASTE /
// CRIT UP / SYNC / SHIELD), SYNC → team CROSSFIRE BURST!!, ARENA-local diagonal worker cut-ins, FINISH CHARGE
// (×1.5…×5), LUCKY DATA gold orbs, hero cheer taps, and Balatro-style finale count-up + payout.
// Mixed into Arena by arena.js (`this` is the Arena); uses crisp SEs from sfx.swarm (no BGM loop).
// Respects honest HP caps (M.dealt <= SHARE * 0.95 while running) and zeroes all shake/zoom/tilt/flash/stop in FX: CALM.
import { C, FONT_DISPLAY, FONT_MONO, fmt, fmtBig } from './theme.js';
import { TAU, SHARE, DISPLAY, clamp, ease, fitText, stepOf, stepColor, FONT_BODY, glyph, TITAN_COLOR, FINALE, fmtK } from './arena-common.js';
import { BUFF_LOOK, GOLD } from './swarm-draw.js';
import { t } from './i18n.js';

export const PM_CHARGE = [{ at: 0, m: 1 }, { at: 40, m: 1.5 }, { at: 120, m: 2 }, { at: 260, m: 3 }, { at: 480, m: 4 }, { at: 800, m: 5 }];
const PM_CHARGE_TOP = 1000;
const PM_CHAIN_STEPS = [0, 8, 18, 32, 50, 75];
const PM_CHAIN_WINDOW = 3.8;
const PM_BUFF_KINDS = ['atk', 'haste', 'crit', 'sync'];
const PM_ORB_FIRST = [6, 11];
const PM_ORB_GAP = [14, 28];
const rand = (a, b) => a + Math.random() * (b - a);

function quadPt(p, q, lift, k) {
  const u = 1 - k;
  const cx = (p.x + q.x) / 2 + lift;
  const cy = (p.y + q.y) / 2;
  return { x: u * u * p.x + 2 * u * k * cx + k * k * q.x, y: u * u * p.y + 2 * u * k * cy + k * k * q.y };
}

function starPath(g, x, y, r) {
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU - Math.PI / 2;
    const rr = i % 2 ? r * 0.42 : r;
    if (i) g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    else g.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  g.closePath();
}

function hexPath(g, x, y, r, rot = 0) {
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = rot + (i / 6) * TAU + Math.PI / 6;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i) g.lineTo(px, py);
    else g.moveTo(px, py);
  }
  g.closePath();
}

export class ArenaPartyFx {
  pmCalm() {
    return !!(this.reduceMotion || this.lowFlash || this.density < 0.3);
  }

  pmSfx() {
    return this.sfx ? this.sfx.swarm : null;
  }

  pmInitFx(P) {
    Object.assign(P, {
      cam: { shake: 0, zoom: 0, rot: 0 },
      maxShake: 0,
      beams: [],
      beamCount: 0,
      buffBeams: [],
      buffCount: 0,
      chain: { n: 0, at: -99, best: 0, stage: 0, pop: 0 },
      overdrive: 0,
      cutin: null,
      cutinAt: -99,
      cutinCount: 0,
      crossfire: null,
      crossfireAt: -99,
      crossfireCount: 0,
      charge: 0,
      orbs: [],
      orbAt: this.t + rand(...PM_ORB_FIRST),
      orbsGot: 0,
      supportT: 1.2,
      startedCutin: false,
      tally: null,
    });
    this.pmInitWaves(P);
  }

  // palpable camera jolt for RAID: sustained shake + zoom punch + micro-tilt + flash + hit-stop (all 0 in FX: CALM)
  pmJolt(shake, { zoom = 0, rot = 0, flash = 0, stop = 0 } = {}) {
    const P = this.pm;
    if (!P || !P.cam || this.pmCalm() || this.pmQuiet) return;
    if (shake > 0) {
      this.shake = Math.max(this.shake, shake);
      P.cam.shake = Math.max(P.cam.shake, shake);
      P.maxShake = Math.max(P.maxShake, shake);
    }
    if (zoom > 0) P.cam.zoom = Math.min(0.11, Math.max(P.cam.zoom, zoom));
    if (rot > 0) P.cam.rot = clamp((Math.random() < 0.5 ? -1 : 1) * rot, -0.04, 0.04);
    if (flash > 0) this.flashAll = Math.max(this.flashAll, flash);
    if (stop > 0) this.hitstopReq(stop);
  }

  // hero position helper (centre of hero sprite)
  pmHeroCenter(L) {
    const g = this.pmGeo(L);
    const dx = L.hero && !this.pmCalm() ? L.hero.dx || 0 : 0;
    return { x: g.hx + dx, y: g.feet - 18 * g.s, s: g.s, g };
  }

  // ── rapid neon lasers & real-event SUPER-LASERS cleaving through lane enemy waves ──
  pmFireBeam(L, { color = null, width = 5.5, dur = 0.22, superBeam = false, titan = false, dmg = 0, silent = false } = {}) {
    const P = this.pm;
    if (!P || this.pmQuiet || !L || !L.hero) return;
    const M = L.mon;
    if (!titan && (!M || M.dead)) return;
    const hc = this.pmHeroCenter(L);
    let x1;
    let y1;
    if (titan && P.titan) {
      const tp = this.pmTitanPos();
      x1 = tp.x - tp.R * 0.35;
      y1 = tp.y + (Math.random() - 0.5) * tp.R * 0.7;
    } else {
      const tgt = this.pmPickLaneTarget(L);
      x1 = tgt.x;
      y1 = tgt.y;
    }
    const x0 = hc.x + 12 * hc.s;
    const y0 = hc.y;
    const col = color || L.hero.color;
    P.beams.push({ lid: L.id, x0, y0, x1, y1, color: col, width, dur, superBeam, born: this.t });
    if (P.beams.length > 28) P.beams.shift();
    P.beamCount++;
    L.hero.swingAt = this.t;
    L.hero.dx = Math.max(L.hero.dx || 0, superBeam ? 10 : 5);
    this.spawn(x0, y0, superBeam ? 10 : 4, { colors: [col, '#ffffff'], speed: superBeam ? 220 : 150, g: 0, life: 0.2 });
    if (superBeam) return; // caller handles heavy wave sweep & honest damage
    const hasCrit = this.pmHasBuff(L.hero, 'crit');
    const hasAtk = this.pmHasBuff(L.hero, 'atk');
    const crit = Math.random() < (0.18 + (hasCrit ? 0.35 : 0));
    const liveN = this.pmLanes().filter((x) => this.pmLive(x)).length;
    const crowd = liveN >= 5 ? Math.sqrt(liveN / 4) : 1;
    // respect honest HP cap (SHARE * 0.95)
    const room = Math.max(0, SHARE * 0.95 - M.dealt - M.inflight);
    const deal = Math.min(room, (dmg > 0 ? dmg : 2.5 + Math.random() * 3.5) * (hasAtk ? 1.5 : 1) * (crit ? 2 : 1));
    M.dealt += deal;
    M.flash = Math.max(M.flash, crit ? 0.7 : 0.35);
    M.kv += crit ? 120 : 55;
    M.flinch = Math.min(1, M.flinch + (crit ? 0.55 : 0.25));
    const hitCol = crit ? GOLD : col;
    const killed = this.pmPierceLane(L, x0, y0, x1, y1, { width: hasAtk ? 28 : 22, splash: crit ? 52 : 42, maxKills: hasAtk ? 7 : 5, color: hitCol, power: hasAtk || crit ? 2 : 1 });
    this.pmJolt((crit || killed >= 4 ? 9.5 : 4.2) / crowd, { zoom: (crit || killed >= 4 ? 0.022 : 0.007) / crowd, stop: crit ? 0.02 : 0 });
    this.spawn(x1, y1, crit ? 14 : 7, { colors: [hitCol, '#ffffff', GOLD], speed: crit ? 280 : 200, g: 240, life: crit ? 0.45 : 0.32 });
    if (!this.pmCalm()) this.ring(x1, y1, crit ? 28 : 15, hitCol, crit ? 0.28 : 0.18, crit ? 3 : 2);
    if (!killed) {
      const shown = Math.max(1, Math.round(Math.max(deal, 3) * DISPLAY * (crit ? 1.6 : 1)));
      this.pop(x1 + rand(-10, 10), y1 - 10, `${fmtBig(shown)}${crit ? '!' : ''}`, hitCol, crit ? 17 : 12, crit ? -0.18 : rand(-0.15, 0.15));
      this.pmHitChain(1);
      this.pmAddOverdrive(2.5, L);
    }
    if (crit) this.loot(Math.ceil(1 * this.econ.effect('dividend')), x1, y1, 2, GOLD);
    const s = this.pmSfx();
    if (!silent && s) {
      s.laser(L.idx, P.chain.n, hasAtk || crit);
      if (crit) s.autoHit(L.idx, P.chain.n, true);
    }
  }

  // hero high-speed lunge dash leaving fading afterimages
  pmDashHero(L) {
    if (this.pmCalm() || this.pmQuiet || !L || !L.hero) return;
    const Hh = L.hero;
    const hc = this.pmHeroCenter(L);
    if (!Hh.afterimages) Hh.afterimages = [];
    for (let i = 0; i < 3; i++) {
      Hh.afterimages.push({ x: hc.x + i * 4, y: hc.g.feet, s: hc.s, born: this.t + i * 0.025, life: 0.26 });
    }
    if (Hh.afterimages.length > 6) Hh.afterimages.splice(0, Hh.afterimages.length - 6);
    Hh.dx = 12;
  }

  // ── team CHAIN ──
  pmHitChain(delta = 1) {
    const P = this.pm;
    if (!P || !P.chain || this.pmQuiet || P.finale) return;
    const Ch = P.chain;
    Ch.n = this.t - Ch.at <= PM_CHAIN_WINDOW ? Ch.n + delta : delta;
    Ch.at = this.t;
    Ch.best = Math.max(Ch.best, Ch.n);
    Ch.pop = 1;
    let st = 0;
    for (let i = PM_CHAIN_STEPS.length - 1; i >= 0; i--) {
      if (Ch.n >= PM_CHAIN_STEPS[i]) {
        st = i;
        break;
      }
    }
    if (st > Ch.stage) {
      Ch.stage = st;
      const s = this.pmSfx();
      if (s) s.chainStep(st);
      this.pop(this.w * 0.5, 42, `CHAIN ×${Ch.n}!`, st >= 4 ? C.pink : GOLD, 15 + st);
    }
  }

  // ── mutual hero buffs across lanes ──
  pmHasBuff(Hh, kind) {
    if (!Hh || !Hh.buffs) return false;
    const b = Hh.buffs.get(kind);
    return !!b && b.until > this.t;
  }

  pmActiveBuffs(Hh) {
    if (!Hh || !Hh.buffs) return [];
    const out = [];
    for (const [kind, b] of Hh.buffs) if (b.until > this.t) out.push({ kind, ...b });
    return out;
  }

  pmApplyBuff(L, kind, dur = 8.5, announce = true) {
    const P = this.pm;
    if (!P || !L || !L.hero || L.hero.state === 'ko' || L.hero.state === 'gone' || P.finale) return;
    const Hh = L.hero;
    if (!Hh.buffs) Hh.buffs = new Map();
    const prev = Hh.buffs.get(kind);
    const stack = prev && prev.until > this.t ? Math.min(3, prev.stack + 1) : 1;
    Hh.buffs.set(kind, { until: this.t + dur, stack, born: this.t });
    Hh.buffFlash = 1;
    P.buffCount++;
    if (this.pmQuiet) return;
    const hc = this.pmHeroCenter(L);
    const look = BUFF_LOOK[kind] || BUFF_LOOK.atk;
    this.ring(hc.x, hc.y, Math.max(18, 28 * hc.s), look.color, 0.38, 3);
    this.spawn(hc.x, hc.y, 9, { colors: [look.color, '#ffffff'], speed: 150, g: -60, life: 0.45 });
    if (announce && L.h >= 24) this.pop(hc.x + 18, hc.y - 14 * hc.s, `${look.label}${stack > 1 ? ` ×${stack}` : ''}!`, look.color, 12);
    const s = this.pmSfx();
    if (s) s.buff(kind, stack, clamp((L.idx - 2) * 0.25, -0.7, 0.7));
  }

  pmBuffAlly(fromL, toL, kind = null, dur = 8.5) {
    const P = this.pm;
    if (!P || !fromL || !toL || fromL.id === toL.id || !fromL.hero || !toL.hero || this.pmQuiet || P.finale) return;
    const k = kind || PM_BUFF_KINDS[(P.buffCount + fromL.idx) % PM_BUFF_KINDS.length];
    P.buffBeams.push({ from: fromL.id, to: toL.id, kind: k, born: this.t, dur: 0.62 });
    if (P.buffBeams.length > 14) P.buffBeams.shift();
    this.pmApplyBuff(toL, k, dur, true);
    this.pmJolt(5.5, { zoom: 0.012 });
    this.pmAddOverdrive(k === 'sync' ? 18 : 13, fromL);
  }

  // ── ARENA-local worker cut-in (drawn in drawPartyTop above floating pops) ──
  pmTriggerCutin(L, title, sub = '', tier = 1) {
    const P = this.pm;
    if (!P || this.pmQuiet || P.finale) return;
    const Hh = L && L.hero ? L.hero : null;
    if (!Hh) return;
    const now = this.t;
    if (P.cutin && now < P.cutin.born + P.cutin.dur && tier < P.cutin.tier) return;
    if (tier === 1 && now - P.cutinAt < 1.8) return;
    const dur = tier >= 2 ? 0.92 : 0.78;
    P.cutin = { lid: L.id, name: Hh.name, color: Hh.color, glyph: Hh.glyph || '◆', icon: L.tp ? L.tp.icon : '◆', title: String(title), sub: String(sub || ''), tier, born: now, dur };
    P.cutinAt = now;
    P.cutinCount++;
    this.pmJolt(tier >= 2 ? 15 : 9, { zoom: tier >= 2 ? 0.036 : 0.02, flash: tier >= 2 ? 0.24 : 0.14 });
    const s = this.pmSfx();
    if (s) s.cutin(tier);
  }

  // ── team SYNC overdrive → CROSSFIRE BURST!! ──
  pmAddOverdrive(amt, leadL = null) {
    const P = this.pm;
    if (!P || this.pmQuiet || P.finale || P.stage !== 'field') return;
    P.overdrive = Math.min(100, (P.overdrive || 0) + amt);
    if (P.overdrive >= 100 && this.t - P.crossfireAt >= 5.0) {
      const live = this.pmLanes().filter((L) => this.pmLive(L));
      const allies = this.pmLanes().filter((L) => L.hero && L.hero.state !== 'ko' && L.hero.state !== 'gone');
      if (live.length >= 1 && allies.length >= 2) this.pmTriggerCrossfire(leadL || live[0], 'CROSSFIRE BURST!!');
    }
  }

  pmTriggerCrossfire(leadL, title = 'CROSSFIRE BURST!!') {
    const P = this.pm;
    if (!P || this.pmQuiet || P.finale) return;
    const shooters = this.pmLanes().filter((L) => L.hero && L.hero.state !== 'ko' && L.hero.state !== 'gone');
    const targets = this.pmLanes().filter((L) => this.pmLive(L));
    if (shooters.length < 2 || (!targets.length && !P.titan)) return;
    P.overdrive = 0;
    P.crossfireAt = this.t;
    P.crossfireCount++;
    P.crossfire = { lids: shooters.map((L) => L.id), targets: targets.map((L) => L.id), born: this.t, dur: 1.0, hitDone: false };
    this.pmTriggerCutin(leadL || shooters[0], title, `${shooters.length}× ALL-OUT SALVO`, 2);
    const s = this.pmSfx();
    if (s) s.crossfire(shooters.length);
    for (const L of shooters) this.pmApplyBuff(L, 'haste', 6, false);
  }

  pmCrossfireImpact(cf) {
    const P = this.pm;
    if (!P || this.pmQuiet) return;
    const targets = cf.targets.map((id) => P.lanes.get(id)).filter((L) => L && this.pmLive(L));
    const n = cf.lids.length;
    this.pmWipeField({ color: GOLD, label: 'TOTAL WIPEOUT', big: true });
    this.pmJolt(26, { zoom: 0.068, rot: 0.024, flash: 0.4, stop: 0.09 });
    const div = this.econ.effect('dividend');
    for (const L of targets) {
      const m = this.pmMonPos(L);
      const M = L.mon;
      const room = Math.max(0, SHARE * 0.95 - M.dealt - M.inflight);
      const deal = Math.min(room, 18 * n);
      M.dealt += deal;
      M.flash = 1;
      M.kv += 180;
      M.flinch = 1;
      this.ring(m.x, m.y, m.R * 2.5, GOLD, 0.48, 6);
      this.ring(m.x, m.y, m.R * 1.6, C.cyan, 0.36, 4);
      this.spawn(m.x, m.y, 28, { colors: [GOLD, C.pink, C.cyan, C.mint, '#ffffff'], speed: 420, g: 340, life: 0.8 });
      const shown = Math.round(140 * n * (1 + P.chain.stage * 0.2));
      this.pop(m.x, m.y - m.R - 10, `CROSSFIRE ${fmt(shown)}!!`, GOLD, 20);
      this.loot(Math.ceil(3 * n * div), m.x, m.y, Math.min(10, 4 + n), GOLD);
    }
    this.pmHitChain(n * 2);
    this.pmAddCharge(24 * n);
  }

  // ── FINISH CHARGE (stored from player boss/monster taps, released on defeat / merge / finale) ──
  pmChargeStage() {
    const P = this.pm;
    return P ? stepOf(PM_CHARGE, P.charge || 0) : 0;
  }

  pmChargeMult() {
    return PM_CHARGE[this.pmChargeStage()].m;
  }

  pmChargeFrac() {
    const P = this.pm;
    const ch = P ? P.charge || 0 : 0;
    const s = this.pmChargeStage();
    const lo = PM_CHARGE[s].at;
    const hi = s + 1 < PM_CHARGE.length ? PM_CHARGE[s + 1].at : PM_CHARGE_TOP;
    return clamp((Math.min(s, 4) + (s >= 5 ? 1 : (ch - lo) / (hi - lo))) / 5, 0, 1);
  }

  pmAddCharge(dmg) {
    const P = this.pm;
    if (!P || P.finale || !(dmg > 0)) return;
    const before = this.pmChargeStage();
    P.charge = Math.min(PM_CHARGE_TOP, (P.charge || 0) + dmg);
    const st = this.pmChargeStage();
    if (st <= before || this.pmQuiet) return;
    this.pop(this.w * 0.5, 48, `FIN ×${PM_CHARGE[st].m.toFixed(1)}!`, GOLD, 15 + st * 2);
    const s = this.pmSfx();
    if (s) s.chargeUp(st);
  }

  pmReleaseCharge(reason, { x = this.w / 2, y = this.h * 0.45, pay = true } = {}) {
    const P = this.pm;
    if (!P) return 1;
    const st = this.pmChargeStage();
    const m = PM_CHARGE[st].m;
    if (reason === 'defeat' && st < 1) return 1;
    const charge = P.charge || 0;
    P.charge = 0;
    if (!pay || charge <= 0 || this.pmQuiet) return m;
    const div = this.econ.effect('dividend');
    const amount = Math.ceil(charge * 0.12 * m * div);
    this.loot(amount, x, y, Math.min(16, 4 + st * 2), GOLD);
    this.pop(x, y - 22, `FINISH ×${m.toFixed(1)}  +${fmt(amount)}`, GOLD, 18 + st * 2);
    for (let i = 0; i < Math.min(5, st + 1); i++) this.armory.lightning({ x, y, R: 28, color: GOLD, delay: i * 0.05 });
    if (st >= 1) this.celebrate(Math.min(5, st + 1), `FINISH ×${m.toFixed(1)}!`, { color: GOLD, x, y, kind: 'special' });
    const s = this.pmSfx();
    if (s) s.chargeUp(st);
    return m;
  }

  // ── LUCKY DATA gold orbs & hero cheer taps ──
  pmSpawnOrb() {
    const P = this.pm;
    if (!P || this.pmQuiet) return;
    const side = Math.random() < 0.5 ? -1 : 1;
    const y = clamp(44 + Math.random() * Math.max(20, this.h - 90), 44, this.h - 40);
    const r = clamp(this.w * 0.02, 9, 13);
    P.orbs.push({ x: side < 0 ? -r : this.w + r, y0: y, y, vx: (side < 0 ? 1 : -1) * (this.w / rand(6.2, 8.2)), r, ph: Math.random() * 6, born: this.t });
    const s = this.pmSfx();
    if (s) s.orbAppear();
  }

  pmGrabOrb(o) {
    const P = this.pm;
    if (!P) return;
    P.orbs = P.orbs.filter((x) => x !== o);
    P.orbsGot++;
    const big = Math.random() < 0.08;
    const amount = Math.ceil(rand(12, 30) * this.econ.effect('dividend') * (big ? 4 : 1));
    this.loot(amount, o.x, o.y, big ? 14 : 8, GOLD);
    this.pop(o.x, o.y - 14, `LUCKY DATA +${fmt(amount)}`, GOLD, big ? 22 : 17);
    this.ring(o.x, o.y, 46, GOLD, 0.42, 4);
    this.spawn(o.x, o.y, 26, { colors: [GOLD, '#fff8d0', '#ffffff'], speed: 320, g: 280, life: 0.7 });
    this.pmJolt(big ? 16 : 9, { zoom: big ? 0.036 : 0.02, flash: big ? 0.2 : 0.1 });
    for (const L of this.pmLanes()) {
      if (!L.hero || L.hero.state === 'ko' || L.hero.state === 'gone') continue;
      L.hero.cheer = 1;
      this.pmApplyBuff(L, big ? 'atk' : 'haste', 9, false);
      this.pmApplyBuff(L, 'crit', 9, false);
    }
    this.pmAddOverdrive(35);
    const s = this.pmSfx();
    if (s) s.orbGrab(big);
    if (big) this.celebrate(2, 'MEGA DATA!', { color: GOLD, x: o.x, y: o.y, kind: 'money' });
  }

  pmHeroAt(x, y) {
    const P = this.pm;
    if (!P || P.stage !== 'field') return null;
    for (const L of this.pmLanes()) {
      if (!L.hero || L.hero.state === 'ko' || L.hero.state === 'gone') continue;
      const hc = this.pmHeroCenter(L);
      const r = Math.max(20, 22 * hc.s);
      if (Math.hypot(x - hc.x, y - hc.y) <= r) return L;
    }
    return null;
  }

  pmCheerHero(L) {
    const P = this.pm;
    if (!P || !L || !L.hero) return;
    P.cheers = (P.cheers || 0) + 1;
    const hc = this.pmHeroCenter(L);
    L.hero.cheer = 1;
    L.hero.dx = 8;
    this.ring(hc.x, hc.y, Math.max(24, 34 * hc.s), GOLD, 0.4, 3);
    this.spawn(hc.x, hc.y, 14, { colors: [GOLD, '#ffffff', L.hero.color], speed: 200, g: 140, life: 0.55 });
    this.pmApplyBuff(L, 'haste', 8, true);
    this.pmApplyBuff(L, 'crit', 8, false);
    this.pmAddOverdrive(14, L);
    const s = this.pmSfx();
    if (s) s.cheer(L.idx);
  }

  // ── Balatro-style finale count-up + RAID CLEAR!! + payout ──
  pmStartTally(F) {
    const P = this.pm;
    const lanes = this.pmLanes();
    const rows = lanes.map((L) => {
      const ok = L.verdict ? !!L.verdict.success : L.status === 'completed';
      const sc = L.verdict && L.verdict.score != null ? ` ${Math.round(L.verdict.score * 100)}` : '';
      return { text: `${L.id} ${L.title || ''}`.trim(), ok, mark: ok ? `OK${sc}` : String(L.status || 'FAIL').toUpperCase() };
    });
    const m = F.merge || {};
    if (m.status && m.status !== 'none') {
      const mok = m.status === 'merged' || m.status === 'written';
      rows.push({ text: `⛙ MERGE${m.commit ? ` · ${String(m.commit).slice(0, 7)}` : ''}`, ok: mok, mark: mok ? 'MERGED' : String(m.status).toUpperCase() });
    }
    if (rows.length > 7) {
      const rest = rows.splice(6);
      const okN = rest.filter((r) => r.ok).length;
      rows.push({ text: `+${rest.length} more`, ok: okN === rest.length, more: true, n: rest.length, okN, mark: `${okN}/${rest.length}` });
    }
    const now = this.t;
    const kind = F.status === 'done' ? 'win' : F.status === 'partial' ? 'near' : 'none';
    // Start tally cleanly after the 1.1s Final Titan collapse + colossal detonation settle
    let at = now + (kind === 'win' ? 2.15 : kind === 'near' ? 1.55 : 0.25);
    rows.forEach((r, i) => {
      r.at = at;
      r.done = this.pmQuiet;
      at += Math.max(0.11, 0.25 * Math.pow(0.84, i));
    });
    const outcomeAt = at + 0.14;
    const payAt = outcomeAt + 0.85;
    const total = rows.reduce((s, r) => s + (r.more ? r.n : 1), 0);
    const okN = rows.reduce((s, r) => s + (r.more ? r.okN : r.ok ? 1 : 0), 0);
    const T = { kind, status: F.status, rows, total, okN, left: Math.max(0, F.total - F.ok), born: this.pmQuiet ? now - 99 : now, outcomeAt, payAt, span: (kind === 'win' ? payAt : outcomeAt + 0.7) - now + 0.45, out: this.pmQuiet, paid: this.pmQuiet, mult: 1, reward: 0, tier: 0 };
    P.tally = T;
    return T;
  }

  pmUpdateTally() {
    const P = this.pm;
    const T = P && P.tally;
    if (!T || this.pmQuiet) return;
    const now = this.t;
    const s = this.pmSfx();
    T.rows.forEach((r, i) => {
      if (r.done || now < r.at) return;
      r.done = true;
      if (s) s.stamp(i, r.ok);
      this.pmJolt(r.ok ? 8 : 5, { zoom: 0.016 });
    });
    if (!T.out && now >= T.outcomeAt) {
      T.out = true;
      const f = FINALE[T.status] || FINALE.done;
      if (T.kind === 'win') {
        T.mult = this.pmReleaseCharge('end', { pay: false });
        const base = P.finale.ok * 10 + (P.titan && P.titan.status === 'merged' ? 14 : 0) + P.crossfireCount * 6 + 12;
        T.reward = Math.ceil(base * this.econ.effect('dividend') * T.mult);
        T.tier = T.mult >= 3 ? 3 : P.finale.total >= 3 || T.mult >= 2 ? 2 : 1;
        if (s && !(P.finalBoss && P.finalBoss.detonated)) s.coreBlast();
        this.pmJolt(24, { zoom: 0.06, rot: 0.02, flash: 0.35, stop: 0.08 });
        this.ring(this.w / 2, this.h * 0.4, Math.min(this.w, this.h) * 0.65, C.mint, 0.7, 8);
        this.spawn(this.w / 2, this.h * 0.4, 80, { colors: [C.pink, C.lemon, C.mint, C.cyan, '#ffffff'], speed: 460, g: 320, life: 1.2 });
        this.loot(T.reward, this.w / 2, this.h * 0.4, 14, GOLD);
        this.celebrate(T.tier >= 3 ? 5 : 4, 'RAID CLEAR!!', { sub: `+${fmt(T.reward)} ◆`, color: f.color, rainbow: T.tier >= 3, x: this.w / 2, y: this.h * 0.4, kind: 'raid' });
      } else if (T.kind === 'near') {
        this.pmReleaseCharge('end');
        if (s) s.nearMiss();
        const left = T.left > 0 ? t('arena.swarm.left', { n: T.left }) : `✓ ${P.finale.ok} / ${P.finale.total}`;
        this.celebrate(2, 'PARTIAL CLEAR', { sub: left, color: C.orange, x: this.w / 2, y: this.h * 0.4, kind: 'raid' });
      } else {
        this.pmReleaseCharge('end');
        this.sfx.castDone(false);
        this.pmJolt(12, { zoom: 0.025 });
      }
    }
    if (T.kind === 'win' && T.out && !T.paid && now >= T.payAt) {
      T.paid = true;
      if (this.onPartyPayout && T.reward > 0) this.onPartyPayout(T.reward, T.tier);
    }
  }

  // ── per-frame RAID FX update (called from pmUpdate) ──
  pmUpdateFx(dt) {
    const P = this.pm;
    if (!P || !P.cam) return;
    const now = this.t;
    if (this.pmCalm()) {
      P.cam.shake = 0;
      P.cam.zoom = 0;
      P.cam.rot = 0;
    } else if (dt > 0) {
      P.cam.shake = P.cam.shake > 0.25 ? P.cam.shake * Math.pow(0.015, dt) : 0;
      P.cam.zoom = P.cam.zoom > 0.001 ? P.cam.zoom * Math.pow(0.004, dt) : 0;
      P.cam.rot = Math.abs(P.cam.rot) > 0.0004 ? P.cam.rot * Math.pow(0.002, dt) : 0;
    }
    const lanes = this.pmLanes();
    const live = [];
    for (const L of lanes) {
      const Hh = L.hero;
      if (!Hh) continue;
      Hh.dx = (Hh.dx || 0) * Math.pow(0.002, dt);
      Hh.buffFlash = Math.max(0, (Hh.buffFlash || 0) - dt * 2.2);
      Hh.cheer = Math.max(0, (Hh.cheer || 0) - dt * 1.1);
      if (Hh.afterimages && Hh.afterimages.length) Hh.afterimages = Hh.afterimages.filter((g) => now - g.born < g.life);
      if (Hh.buffs && Hh.buffs.size) {
        for (const [k, b] of Hh.buffs) if (b.until <= now) Hh.buffs.delete(k);
      }
      if (this.pmLive(L)) live.push(L);
    }
    // mutual support buff beams between active parallel workers
    if (!this.pmQuiet && !P.finale && P.stage === 'field' && dt > 0 && live.length >= 2) {
      P.supportT -= dt;
      if (P.supportT <= 0) {
        P.supportT = rand(1.5, 2.4);
        const from = live[P.buffCount % live.length];
        const to = live[(P.buffCount + 1) % live.length];
        if (from && to && from.id !== to.id) this.pmBuffAlly(from, to);
      }
    }
    // chain decay & pop
    P.chain.pop = Math.max(0, P.chain.pop - dt * 4.5);
    if (P.chain.n > 0 && now - P.chain.at > PM_CHAIN_WINDOW) {
      P.chain.n = 0;
      P.chain.stage = 0;
    }
    if (P.cutin && now >= P.cutin.born + P.cutin.dur) P.cutin = null;
    if (P.crossfire) {
      const cf = P.crossfire;
      if (!cf.hitDone && now >= cf.born + 0.2) {
        cf.hitDone = true;
        this.pmCrossfireImpact(cf);
      }
      if (now >= cf.born + cf.dur) P.crossfire = null;
    }
    if (P.beams.length) P.beams = P.beams.filter((b) => now - b.born < b.dur);
    if (P.buffBeams.length) P.buffBeams = P.buffBeams.filter((b) => now - b.born < b.dur);
    // gold orbs on the RAID FIELD
    for (const o of P.orbs) {
      o.x += o.vx * dt;
      o.y = o.y0 + (this.pmCalm() ? 0 : Math.sin((now - o.born) * 2.2 + o.ph) * 12);
    }
    if (P.orbs.length) P.orbs = P.orbs.filter((o) => o.x > -o.r * 3 && o.x < this.w + o.r * 3);
    const orbOk = !P.finale && !this.pmQuiet && this.scene === 'party' && P.stage === 'field' && this.seen !== false && !this.covered && live.length > 0;
    if (!orbOk) P.orbAt = Math.max(P.orbAt, now + 4);
    else if (now >= P.orbAt) {
      this.pmSpawnOrb();
      P.orbAt = now + rand(...PM_ORB_GAP);
    }
    this.pmUpdateWaves(dt);
    this.pmUpdateFinalBoss(dt);
    this.pmUpdateTally();
  }

  // ── drawing helpers ──
  drawPartySpeed(g) {
    const P = this.pm;
    if (!P || this.pmCalm() || P.finale) return;
    const ch = P.chain ? P.chain.n : 0;
    const sh = P.cam ? P.cam.shake : 0;
    if (ch < 6 && sh < 8) return;
    const k = clamp(ch / 48 + sh / 28, 0.2, 1);
    const n = Math.round(6 + k * 12);
    const now = this.t;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = ch >= 32 ? GOLD : C.cyan;
    g.lineWidth = 1.2;
    for (let i = 0; i < n; i++) {
      const y = 34 + ((i * 73.1 + 19) % Math.max(20, this.h - 54));
      const len = 28 + ((i * 41) % 60) * k;
      const x = ((now * (320 + (i % 5) * 95) + i * 113) % (this.w + len)) - len;
      g.globalAlpha = 0.08 + k * 0.14;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + len, y);
      g.stroke();
    }
    g.restore();
  }

  drawPartyBeams(g) {
    const P = this.pm;
    if (!P) return;
    const now = this.t;
    g.save();
    g.lineCap = 'round';
    g.globalCompositeOperation = 'lighter';
    // cross-lane mutual buff beams
    for (const bb of P.buffBeams || []) {
      const k = (now - bb.born) / bb.dur;
      if (k < 0 || k > 1) continue;
      const FL = P.lanes.get(bb.from);
      const TL = P.lanes.get(bb.to);
      if (!FL || !TL) continue;
      const p = this.pmHeroCenter(FL);
      const q = this.pmHeroCenter(TL);
      const look = BUFF_LOOK[bb.kind] || BUFF_LOOK.atk;
      const fade = k > 0.7 ? (1 - k) / 0.3 : 1;
      const lift = 34 + Math.abs(q.y - p.y) * 0.22;
      g.strokeStyle = look.color;
      g.globalAlpha = 0.55 * fade;
      g.lineWidth = 4;
      g.beginPath();
      for (let i = 0; i <= 12; i++) {
        const pt = quadPt(p, q, lift, i / 12);
        if (i) g.lineTo(pt.x, pt.y);
        else g.moveTo(pt.x, pt.y);
      }
      g.stroke();
      g.strokeStyle = '#ffffff';
      g.globalAlpha = 0.75 * fade;
      g.lineWidth = 1.4;
      g.stroke();
      for (let b = 0; b < 3; b++) {
        const bk = clamp(k * 1.45 - b * 0.14, 0, 1);
        if (bk <= 0 || bk >= 1) continue;
        const pt = quadPt(p, q, lift, ease(bk));
        g.fillStyle = b === 0 ? '#ffffff' : look.color;
        g.globalAlpha = (1 - b * 0.25) * fade;
        g.beginPath();
        g.arc(pt.x, pt.y, 4 - b * 0.8, 0, TAU);
        g.fill();
      }
    }
    // combat lasers & real-event super-lasers
    for (const b of P.beams || []) {
      const age = now - b.born;
      if (age < 0 || age > b.dur) continue;
      const k = age / b.dur;
      const fade = clamp(1 - k * k, 0, 1);
      const pulse = this.pmCalm() ? 1 : 0.85 + Math.sin(now * 58) * 0.18;
      const w = b.width * (1 - k * 0.6) * pulse;
      g.strokeStyle = b.color;
      g.globalAlpha = (b.superBeam ? 0.52 : 0.38) * fade;
      g.lineWidth = Math.max(2, w * 2.1);
      g.beginPath();
      g.moveTo(b.x0, b.y0);
      g.lineTo(b.x1, b.y1);
      g.stroke();
      g.globalAlpha = 0.9 * fade;
      g.lineWidth = Math.max(1.5, w);
      g.stroke();
      g.strokeStyle = '#ffffff';
      g.globalAlpha = 0.95 * fade;
      g.lineWidth = Math.max(1, w * 0.42);
      g.stroke();
      const ir = (b.superBeam ? 24 : 11) * fade;
      g.fillStyle = '#ffffff';
      g.globalAlpha = 0.9 * fade;
      g.beginPath();
      g.arc(b.x1, b.y1, Math.max(1, ir * 0.55), 0, TAU);
      g.fill();
      if (b.superBeam && !this.pmCalm()) {
        g.strokeStyle = '#ffffff';
        g.lineWidth = 2;
        for (let r = 0; r < 3; r++) {
          const rk = clamp(k * 1.6 - r * 0.22, 0, 1);
          if (rk <= 0 || rk >= 1) continue;
          const rx = b.x0 + (b.x1 - b.x0) * rk;
          const ry = b.y0 + (b.y1 - b.y0) * rk;
          g.globalAlpha = (1 - rk) * 0.85 * fade;
          g.beginPath();
          g.arc(rx, ry, Math.max(3, w * 0.8), 0, TAU);
          g.stroke();
        }
      }
    }
    g.restore();
  }

  drawPartyCrossfire(g) {
    const P = this.pm;
    const cf = P && P.crossfire;
    if (!cf) return;
    const now = this.t;
    const age = now - cf.born;
    if (age < 0 || age > cf.dur) return;
    const shooters = cf.lids.map((id) => P.lanes.get(id)).filter((L) => L && L.hero).map((L) => ({ L, ...this.pmHeroCenter(L) }));
    const targets = cf.targets.map((id) => P.lanes.get(id)).filter((L) => L && L.mon && !L.mon.dead).map((L) => this.pmMonPos(L));
    if (shooters.length < 2) return;
    if (!targets.length && P.titan) targets.push(this.pmTitanPos());
    if (!targets.length) return;
    const fade = age > cf.dur - 0.25 ? clamp((cf.dur - age) / 0.25, 0, 1) : 1;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = GOLD;
    g.globalAlpha = 0.65 * fade;
    g.lineWidth = 2.5;
    g.beginPath();
    shooters.forEach((pt, i) => (i ? g.lineTo(pt.x, pt.y) : g.moveTo(pt.x, pt.y)));
    g.stroke();
    if (age >= 0.16) {
      const bk = clamp((age - 0.16) / (cf.dur - 0.16), 0, 1);
      const pulse = this.pmCalm() ? 1 : 0.85 + Math.sin(now * 44) * 0.2;
      const bw = (1 - bk * 0.55) * (this.w < 560 ? 7 : 10) * pulse;
      shooters.forEach((pt, i) => {
        const tgt = targets[i % targets.length];
        g.strokeStyle = pt.L.hero.color;
        g.globalAlpha = 0.55 * fade;
        g.lineWidth = Math.max(2, bw * 1.6);
        g.beginPath();
        g.moveTo(pt.x + 8, pt.y);
        g.lineTo(tgt.x, tgt.y);
        g.stroke();
        g.strokeStyle = '#ffffff';
        g.globalAlpha = 0.9 * fade;
        g.lineWidth = Math.max(1, bw * 0.45);
        g.stroke();
      });
      for (const tgt of targets) {
        const fr = (tgt.R || 20) * (1.3 + (1 - bk) * 0.6);
        const cg = g.createRadialGradient(tgt.x, tgt.y, 2, tgt.x, tgt.y, Math.max(4, fr));
        cg.addColorStop(0, `rgba(255,255,255,${0.85 * fade})`);
        cg.addColorStop(0.5, `rgba(255,210,63,${0.45 * fade})`);
        cg.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = cg;
        g.beginPath();
        g.arc(tgt.x, tgt.y, Math.max(4, fr), 0, TAU);
        g.fill();
      }
    }
    g.restore();
  }

  drawPartyHeroFx(g, L, x, feet, s) {
    const Hh = L.hero;
    if (!Hh || Hh.state === 'ko' || Hh.state === 'gone') return;
    const now = this.t;
    const calm = this.pmCalm();
    // dash afterimages
    if (!calm && Hh.afterimages && Hh.afterimages.length) {
      g.save();
      for (const gh of Hh.afterimages) {
        const age = now - gh.born;
        if (age < 0 || age > gh.life) continue;
        g.globalAlpha = (1 - age / gh.life) * 0.35;
        g.strokeStyle = Hh.color;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(gh.x, gh.y - 16 * gh.s, Math.max(4, 12 * gh.s), 0, TAU);
        g.stroke();
      }
      g.restore();
    }
    const buffs = this.pmActiveBuffs(Hh);
    if (!buffs.length) return;
    const lead = BUFF_LOOK[buffs[buffs.length - 1].kind] || BUFF_LOOK.atk;
    // ground buff magic ring under the hero's feet
    g.save();
    g.translate(x, feet);
    g.scale(1, 0.34);
    g.strokeStyle = lead.color;
    g.globalAlpha = 0.78;
    g.lineWidth = 2;
    g.setLineDash([5, 3]);
    g.lineDashOffset = calm ? 0 : -now * 24;
    g.beginPath();
    g.arc(0, 0, Math.max(7, 16 * s), 0, TAU);
    g.stroke();
    g.setLineDash([]);
    g.globalAlpha = 0.25 + (Hh.buffFlash || 0) * 0.35;
    g.fillStyle = lead.color;
    g.beginPath();
    g.arc(0, 0, Math.max(5, 12 * s), 0, TAU);
    g.fill();
    g.restore();
    // compact buff badge right above/beside the hero (adapts for 6–10 compact lanes)
    const compact = L.h < 34 || this.w < 440;
    const txt = buffs
      .slice(0, compact ? 2 : 3)
      .map((b) => (compact ? (BUFF_LOOK[b.kind] || BUFF_LOOK.atk).short.slice(0, 1) : (BUFF_LOOK[b.kind] || BUFF_LOOK.atk).short))
      .join(compact ? '' : ' ');
    g.save();
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `bold ${compact ? 8 : 9}px ${FONT_MONO}`;
    g.lineWidth = 3;
    g.lineJoin = 'round';
    g.strokeStyle = '#0b0717';
    const bx = x + 13 * s + 4;
    const by = Math.max(L.y + 10, feet - 24 * s);
    g.strokeText(txt, bx, by);
    g.fillStyle = lead.color;
    g.fillText(txt, bx, by);
    g.restore();
  }

  drawPartyOrbs(g) {
    const P = this.pm;
    if (!P || !P.orbs || !P.orbs.length) return;
    const now = this.t;
    const calm = this.pmCalm();
    for (const o of P.orbs) {
      const exitK = o.vx > 0 ? o.x / this.w : 1 - o.x / this.w;
      const blink = exitK > 0.8 && !calm ? (Math.sin(now * 22) > 0 ? 1 : 0.45) : 1;
      g.save();
      g.globalAlpha = blink;
      const gr = g.createRadialGradient(o.x, o.y, 1, o.x, o.y, Math.max(2, o.r * 2.5));
      gr.addColorStop(0, 'rgba(255,225,120,0.75)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      g.fillRect(o.x - o.r * 2.5, o.y - o.r * 2.5, o.r * 5, o.r * 5);
      g.fillStyle = GOLD;
      g.beginPath();
      g.arc(o.x, o.y, Math.max(1, o.r), 0, TAU);
      g.fill();
      g.strokeStyle = '#7a4d00';
      g.lineWidth = 1.5;
      g.stroke();
      g.fillStyle = '#fff8d0';
      g.save();
      g.translate(o.x, o.y);
      g.rotate(calm ? 0 : now * 2.2);
      starPath(g, 0, 0, o.r * 0.72);
      g.fill();
      g.restore();
      g.font = `8px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      g.fillStyle = GOLD;
      g.fillText('DATA', o.x, o.y + o.r + 9);
      g.restore();
    }
  }

  // top-right compact HUD on the RAID FIELD header bar: CHAIN, SYNC %, FIN ×M (zero overlap with lanes)
  drawPartyHud(g) {
    const P = this.pm;
    if (!P || P.finale) return;
    const now = this.t;
    const W = this.w;
    let rx = W - 10;
    g.save();
    g.textBaseline = 'alphabetic';
    g.textAlign = 'right';
    // FIN CHARGE
    const mult = this.pmChargeMult();
    if ((P.charge || 0) > 0) {
      const st = this.pmChargeStage();
      const txt = `FIN ×${mult.toFixed(1)}`;
      g.font = `10px ${FONT_DISPLAY}`;
      g.fillStyle = st ? GOLD : C.dim;
      g.fillText(txt, rx, 19);
      const bw = 44;
      g.fillStyle = 'rgba(255,210,63,0.16)';
      g.fillRect(rx - bw, 23, bw, 3);
      g.fillStyle = GOLD;
      g.fillRect(rx - bw, 23, bw * this.pmChargeFrac(), 3);
      rx -= Math.max(bw, g.measureText(txt).width) + 10;
    }
    // SYNC overdrive
    if ((P.overdrive || 0) > 0 || P.crossfire) {
      const frac = P.crossfire ? 1 : clamp(P.overdrive / 100, 0, 1);
      const hot = frac >= 0.75 || !!P.crossfire;
      const txt = P.crossfire ? 'CROSSFIRE!!' : `SYNC ${Math.round(frac * 100)}%`;
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = hot ? GOLD : C.cyan;
      g.fillText(txt, rx, 19);
      const bw = 46;
      g.fillStyle = 'rgba(79,216,255,0.2)';
      g.fillRect(rx - bw, 23, bw, 3);
      g.fillStyle = hot ? GOLD : C.cyan;
      g.fillRect(rx - bw, 23, bw * frac, 3);
      rx -= Math.max(bw, g.measureText(txt).width) + 10;
    }
    const leftX = Math.max(120, P._hdrLeftX || 150);
    // CHAIN
    const Ch = P.chain;
    if (Ch && Ch.n >= 2 && now - Ch.at <= PM_CHAIN_WINDOW) {
      const ctxt = `CHAIN ×${Ch.n}`;
      g.font = `12px ${FONT_DISPLAY}`;
      const cw = g.measureText(ctxt).width;
      if (rx - cw > leftX) {
        const col = Ch.stage >= 5 ? stepColor(5, now) : [C.cyan, C.mint, C.lemon, C.orange, C.pink][Ch.stage] || C.cyan;
        const pop = this.pmCalm() ? 1 : 1 + Ch.pop * 0.2;
        g.save();
        g.translate(rx, 20);
        g.scale(pop, pop);
        g.lineWidth = 3;
        g.lineJoin = 'round';
        g.strokeStyle = '#0b0717';
        g.strokeText(ctxt, 0, 0);
        g.fillStyle = col;
        g.fillText(ctxt, 0, 0);
        g.restore();
        rx -= cw * pop + 10;
      }
    }
    // KILLS + WAVE readout (only when it fits without overlapping left header or CHAIN)
    if (P.kills > 0) {
      g.font = `bold 10px ${FONT_MONO}`;
      const full = `KILLS ${P.kills} · W${Math.max(1, P.wave)}`;
      const fw = g.measureText(full).width;
      const short = `K${P.kills}`;
      const sw = g.measureText(short).width;
      g.fillStyle = P.kills >= 40 ? GOLD : C.cyan;
      if (rx - fw > leftX) {
        g.fillText(full, rx, 19);
      } else if (rx - sw > leftX) {
        g.fillText(short, rx, 19);
      }
    }
    g.restore();
  }

  // ARENA-local diagonal worker cut-in (drawn in drawPartyTop above floating pops)
  drawPartyCutin(g) {
    const P = this.pm;
    const ci = P && P.cutin;
    if (!ci) return;
    const now = this.t;
    const age = now - ci.born;
    if (age < 0 || age > ci.dur) return;
    const calm = this.pmCalm();
    const narrow = this.w < 560;
    const inK = ease(age / 0.13);
    const outK = age > ci.dur - 0.15 ? clamp((ci.dur - age) / 0.15, 0, 1) : 1;
    const alpha = clamp(inK * outK, 0, 1);
    const cy = this.h * 0.42;
    const bh = (narrow ? 52 : 64) * (calm ? 1 : 0.4 + inK * 0.6);
    const top = cy - bh / 2;
    const skew = narrow ? 10 : 18;
    const slideX = calm ? 0 : (1 - inK) * -this.w * 0.22 + (1 - outK) * this.w * 0.18;
    const col = ci.tier >= 3 ? GOLD : ci.color || C.cyan;
    const ex = (narrow ? 36 : Math.max(56, this.w * 0.14)) + slideX * 0.5;
    const er = narrow ? 18 : 24;
    g.save();
    g.globalAlpha = alpha;
    g.beginPath();
    g.moveTo(0, top + skew * 0.35);
    g.lineTo(this.w, top - skew * 0.35);
    g.lineTo(this.w, top + bh - skew * 0.35);
    g.lineTo(0, top + bh + skew * 0.35);
    g.closePath();
    g.save();
    g.clip();
    g.fillStyle = '#090616';
    g.fillRect(0, top - skew, this.w, bh + skew * 2);
    const wash = g.createLinearGradient(0, 0, ex + er + 26, 0);
    wash.addColorStop(0, col);
    wash.addColorStop(1, 'rgba(9,6,22,0)');
    g.globalAlpha = alpha * 0.28;
    g.fillStyle = wash;
    g.fillRect(0, top - skew, ex + er + 32, bh + skew * 2);
    if (!calm) {
      g.globalAlpha = alpha * 0.24;
      g.fillStyle = col;
      for (let i = 0; i < 6; i++) {
        const sy = i % 2 === 0 ? top + 5 + (i % 3) * 3 : top + bh - 8 - (i % 3) * 3;
        const sw = 48 + ((i * 53) % 100);
        const sx = ((now * (480 + i * 60) + i * 113) % (this.w + sw * 2)) - sw;
        g.fillRect(sx, sy, sw, 1.5);
      }
      if (age < 0.1) {
        g.globalAlpha = alpha * (1 - age / 0.1) * 0.38;
        g.fillStyle = '#ffffff';
        g.fillRect(0, top - skew, this.w, bh + skew * 2);
      }
    }
    g.restore();
    g.strokeStyle = col;
    g.lineWidth = 2.5;
    g.beginPath();
    g.moveTo(0, top + skew * 0.35);
    g.lineTo(this.w, top - skew * 0.35);
    g.moveTo(0, top + bh + skew * 0.35);
    g.lineTo(this.w, top + bh - skew * 0.35);
    g.stroke();
    g.save();
    g.translate(ex, cy);
    if (!calm) {
      g.strokeStyle = col;
      g.globalAlpha = alpha * 0.6;
      g.lineWidth = 1.5;
      g.setLineDash([6, 4]);
      hexPath(g, 0, 0, er * 1.3, now * 2.2);
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = alpha;
    }
    hexPath(g, 0, 0, er);
    g.fillStyle = '#140c2c';
    g.fill();
    g.strokeStyle = col;
    g.lineWidth = 2.5;
    g.stroke();
    g.fillStyle = col;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${Math.round(er * 1.05)}px ${FONT_DISPLAY}`;
    glyph(g, ci.icon || ci.glyph, 0, 1);
    g.restore();
    const tx = ex + er + (narrow ? 12 : 18) + slideX;
    const maxW = Math.max(80, this.w - tx - 14);
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `bold ${narrow ? 9 : 10}px ${FONT_MONO}`;
    g.fillStyle = col;
    g.fillText(fitText(g, `${ci.lid} · ${ci.name}`, maxW), tx, cy - (narrow ? 11 : 14));
    g.font = `${narrow ? 17 : 22}px ${FONT_DISPLAY}`;
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.strokeStyle = '#0b0717';
    const head = fitText(g, ci.title, maxW);
    g.strokeText(head, tx, cy + (narrow ? 7 : 9));
    g.fillStyle = ci.tier >= 2 ? GOLD : '#ffffff';
    g.fillText(head, tx, cy + (narrow ? 7 : 9));
    if (ci.sub) {
      g.font = `${narrow ? 9 : 11}px ${FONT_BODY}`;
      g.fillStyle = C.ink;
      g.fillText(fitText(g, ci.sub, maxW), tx, cy + (narrow ? 20 : 24));
    }
    g.restore();
  }

  // Balatro-style row count-up panel for the RAID finale (replaces flat static summary)
  drawPartyTally(g) {
    const P = this.pm;
    const T = P && P.tally;
    const F = P && P.finale;
    if (!T || !F) return false;
    const now = this.t;
    const W = this.w;
    const H = this.h;
    const narrow = W < 560;
    // Wait until the 1.1s Final Titan collapse + colossal detonation complete before opening RAID TALLY
    let showAt = T.born;
    const fb = P.finalBoss;
    if (T.kind !== 'none' && T.rows.length && fb && fb.active) {
      if (fb.kind === 'win') {
        if (!fb.detonated) return true; // boss collapse still running: hide legacy drawFinale too!
        showAt = Math.min(T.rows[0].at - 0.15, fb.detonatedAt + 0.25);
      } else {
        showAt = T.rows[0].at - 0.2;
      }
    }
    const age = now - showAt;
    if (age < 0) return true;
    const f = FINALE[T.status] || FINALE.done;
    const win = T.kind === 'win';
    const n = T.rows.length;
    const rh = narrow ? 14 : 16;
    const bw = Math.min(W - 18, 440);
    const bh = 26 + n * rh + (T.out ? 30 : 10);
    const x0 = W / 2 - bw / 2;
    const y0 = clamp(H * 0.52 - bh / 2, 26, Math.max(4, H - bh - 6));
    g.save();
    g.fillStyle = `rgba(8,5,20,${0.48 * ease(age / 0.25)})`;
    g.fillRect(0, 0, W, H);
    g.globalAlpha = clamp(age / 0.18, 0, 1);
    g.fillStyle = 'rgba(8,5,20,0.94)';
    g.fillRect(x0, y0, bw, bh);
    g.strokeStyle = win ? C.mint : f.color;
    g.lineWidth = 1.6;
    g.strokeRect(x0 + 0.5, y0 + 0.5, bw - 1, bh - 1);
    const shown = T.rows.filter((r) => r.done);
    const okShown = shown.reduce((a, r) => a + (r.more ? r.okN : r.ok ? 1 : 0), 0);
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `11px ${FONT_DISPLAY}`;
    g.fillStyle = win ? C.mint : f.color;
    g.fillText('RAID TALLY', x0 + 8, y0 + 16);
    g.textAlign = 'right';
    g.fillText(`${okShown}/${T.total}`, x0 + bw - 8, y0 + 16);
    const tok = F.tokens ? (Number(F.tokens.in) || 0) + (Number(F.tokens.out) || 0) : 0;
    T.rows.forEach((r, i) => {
      const y = y0 + 24 + i * rh;
      const fs = narrow ? 10 : 11;
      if (!r.done) {
        g.globalAlpha = 0.45;
        g.textAlign = 'left';
        g.font = `${fs}px ${FONT_BODY}`;
        g.fillStyle = C.dim;
        g.fillText(fitText(g, r.text, bw - 88), x0 + 10, y + rh - 4);
        g.globalAlpha = 1;
        return;
      }
      const since = now - r.at;
      if (since < 0.24) {
        g.fillStyle = r.ok ? 'rgba(79,255,176,0.18)' : 'rgba(255,138,61,0.18)';
        g.fillRect(x0 + 2, y, bw - 4, rh);
      }
      g.textAlign = 'left';
      g.font = `${fs}px ${FONT_BODY}`;
      g.fillStyle = C.ink;
      g.fillText(fitText(g, r.text, bw - 92), x0 + 10, y + rh - 4);
      const pop = this.pmCalm() ? 1 : 1 + Math.max(0, 0.14 - since) * 3.8;
      g.save();
      g.translate(x0 + bw - 8, y + rh - 4);
      g.scale(pop, pop);
      g.textAlign = 'right';
      g.font = `${fs}px ${FONT_DISPLAY}`;
      g.fillStyle = r.ok ? C.mint : C.orange;
      g.fillText(`${r.ok ? '✓' : '✗'} ${r.mark}`, 0, 0);
      g.restore();
    });
    if (T.out) {
      const y = y0 + 24 + n * rh + 20;
      g.textAlign = 'center';
      g.font = `${narrow ? 13 : 15}px ${FONT_DISPLAY}`;
      if (win) {
        g.fillStyle = C.mint;
        const leftTxt = `RAID CLEAR!!${T.mult > 1 ? `  FIN ×${T.mult.toFixed(1)}` : ''}`;
        g.fillText(leftTxt, W / 2 - (narrow ? 0 : 44), y);
        if (!narrow) {
          g.textAlign = 'right';
          g.fillStyle = GOLD;
          g.fillText(`+${fmt(T.reward)} ◆`, x0 + bw - 8, y);
        }
      } else {
        g.fillStyle = f.color;
        const sub = T.kind === 'near' && T.left > 0 ? `PARTIAL · ${t('arena.swarm.left', { n: T.left })}` : `${f.title}${tok ? ` · ${fmtK(tok)} tok` : ''}`;
        g.fillText(fitText(g, sub, bw - 16), W / 2, y);
      }
    }
    g.restore();
    return true;
  }
}
