// RAID ARENA Musou Enemy Wave engine & Final Titan 1.1s collapse sequence (mixed into Arena by arena.js).
// Shares the 6 diverse enemy archetypes from swarm-waves.js and the heavyweight native WebAudio BossSfx
// (via sfx.swarm) so RAID FIELD feels as kinetic and explosive as Swarm ARENA:
//   - Active RAID work: diverse waves of enemies rush through each running lane; hero lasers, skills,
//     CROSSFIRE bursts and player taps shatter 3-10+ enemies per shot while keeping task HP 100% honest.
//   - Finale (orch.end): WARNING // FINAL TITAN -> Titan slams down -> FINAL BURST!! hyper-beam ->
//     ~1.1s chained explosions & hull fracture -> colossal detonation -> RAID TALLY count-up + payout.
import { C, FONT_DISPLAY, FONT_MONO } from './theme.js';
import { TAU, clamp, ease, TITAN_COLOR } from './arena-common.js';
import { ENEMY_KINDS } from './swarm-waves.js';
import { GOLD } from './swarm-draw.js';

const REGULAR_KINDS = ENEMY_KINDS.filter((k) => !k.elite);
const ELITE_KIND = ENEMY_KINDS.find((k) => k.elite);
const rand = (a, b) => a + Math.random() * (b - a);

let nextPmEnemyId = 1;

// Build an 8-sided armored Titan polyhedron geometry for the Final Titan collapse
const PHI = (1 + Math.sqrt(5)) / 2;
const norm = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const RAW = [[-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0], [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI], [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1]];
const VERTS = RAW.map(norm);
const EDGES = [];
const near2 = (i, j) => Math.abs(Math.hypot(RAW[i][0] - RAW[j][0], RAW[i][1] - RAW[j][1], RAW[i][2] - RAW[j][2]) - 2) < 1e-6;
for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) if (near2(i, j)) EDGES.push([i, j]);
const FACES = [];
for (const [i, j] of EDGES) for (let k = j + 1; k < 12; k++) if (near2(i, k) && near2(j, k)) FACES.push([i, j, k]);

function rot3(v, spin, tilt = 0.38) {
  const cs = Math.cos(spin);
  const sn = Math.sin(spin);
  const x = v[0] * cs + v[2] * sn;
  const z = -v[0] * sn + v[2] * cs;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  return [x, v[1] * ct - z * st, v[1] * st + z * ct];
}

function makeCrack(now) {
  let p = norm([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5]);
  if (!Number.isFinite(p[0])) p = [0, 0, 1];
  const up = Math.abs(p[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const t1 = norm([p[1] * up[2] - p[2] * up[1], p[2] * up[0] - p[0] * up[2], p[0] * up[1] - p[1] * up[0]]);
  const t2 = [p[1] * t1[2] - p[2] * t1[1], p[2] * t1[0] - p[0] * t1[2], p[0] * t1[1] - p[1] * t1[0]];
  const pts = [];
  let u = -0.22;
  let v = 0;
  for (let i = 0; i < 6; i++) {
    pts.push(norm([p[0] + t1[0] * u + t2[0] * v, p[1] + t1[1] * u + t2[1] * v, p[2] + t1[2] * u + t2[2] * v]));
    u += 0.09 + Math.random() * 0.04;
    v += (Math.random() - 0.5) * 0.14;
  }
  return { pts, born: now };
}

function segDist(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - x0) * dx + (py - y0) * dy) / len2, 0, 1);
  return Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
}

function clampTextX(w, x, str, size) {
  const half = Math.min(w * 0.46, str.length * size * 0.36 + 14);
  return clamp(x, half, Math.max(half, w - half));
}

export class ArenaPartyWaves {
  pmInitWaves(P) {
    Object.assign(P, {
      enemies: [],
      enemyBlasts: [],
      wave: 0,
      kills: 0,
      multiKills: 0,
      wipes: 0,
      finalBoss: {
        active: false,
        phase: 'hidden',
        born: 0,
        landAt: 0,
        fireAt: 0,
        detonateAt: 0,
        detonatedAt: -99,
        landed: false,
        fired: false,
        detonated: false,
        kind: null,
        x: 0,
        y: 0,
        kx: 0,
        kv: 0,
        spin: 0,
        flash: 0,
        retreat: false,
        burstAt: -99,
        dyingProg: 0,
        boomT: 0,
        boomCount: 0,
        booms: [],
        cracks: [],
      },
    });
  }

  // Right-half enemy zone inside lane L
  pmLaneZone(L) {
    const geo = this.pmGeo(L);
    const x0 = Math.min(this.w - 60, Math.max(geo.hx + 40 * geo.s + 18, this.w * 0.34));
    const x1 = Math.max(x0 + 40, this.w - 18);
    const padY = Math.min(8, L.h * 0.16);
    const y0 = L.y + padY;
    const y1 = Math.max(y0 + 10, L.y + L.h - padY);
    return { x0, x1, y0, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, s: geo.s };
  }

  // Spawn a diverse enemy wave rushing into running lane L from the right edge
  pmSpawnLaneWave(L, { extra = 0, elite = false } = {}) {
    const P = this.pm;
    if (!P || !L || !this.pmLive(L) || P.stage !== 'field' || (P.finalBoss && P.finalBoss.active) || !this.isDrawing()) return 0;
    const z = this.pmLaneZone(L);
    const narrow = this.w < 520;
    const cap = narrow ? 20 : 32;
    const room = Math.max(0, cap - P.enemies.length);
    if (room <= 0) return 0;
    P.wave = (P.wave || 0) + 1;
    const wNum = P.wave;
    const primary = REGULAR_KINDS[(wNum + L.idx) % REGULAR_KINDS.length];
    const secondary = REGULAR_KINDS[(wNum + L.idx + 2) % REGULAR_KINDS.length];
    const count = Math.min(room, clamp((narrow ? 5 : 7) + (wNum % 2) * 2 + extra, 4, 10));
    const rScale = clamp(Math.min(L.h / 56, narrow ? 0.78 : 0.92), 0.48, 0.92);
    const pattern = ['sway', 'zig', 'cruise', 'orbit'][wNum % 4];
    for (let i = 0; i < count; i++) {
      const k = i % 3 === 2 ? secondary : primary;
      const frac = count <= 1 ? 0.5 : i / (count - 1);
      const tx = z.x0 + 12 + frac * Math.max(20, z.w - 24);
      const ty = z.y0 + ((i % 3) / 2) * Math.max(4, z.h - 4) * 0.75 + z.h * 0.12;
      P.enemies.push({
        id: nextPmEnemyId++,
        lid: L.id,
        kind: k.id,
        color: k.color,
        accent: k.accent,
        elite: false,
        r: k.r * rScale,
        hp: 1,
        x: this.w + 14 + i * 14,
        y: clamp(ty + rand(-6, 6), z.y0, z.y1),
        tx,
        ty: clamp(ty, z.y0 + 3, z.y1 - 3),
        pattern,
        ph: i * 0.9 + L.idx * 1.3,
        rot: Math.random() * TAU,
        born: this.t,
        flash: 0,
        dead: false,
      });
    }
    if ((elite || wNum % 2 === 0) && P.enemies.length < cap + 2) {
      P.enemies.push({
        id: nextPmEnemyId++,
        lid: L.id,
        kind: ELITE_KIND.id,
        color: ELITE_KIND.color,
        accent: ELITE_KIND.accent,
        elite: true,
        r: ELITE_KIND.r * rScale,
        hp: 2,
        x: this.w + 26,
        y: z.cy,
        tx: z.x0 + z.w * 0.68,
        ty: z.cy,
        pattern: 'elite',
        ph: wNum,
        rot: 0,
        born: this.t,
        flash: 0,
        dead: false,
      });
    }
    return count;
  }

  // Pick the densest enemy cluster inside lane L so hero lasers always cleave multiple foes
  pmPickLaneTarget(L) {
    const P = this.pm;
    const z = this.pmLaneZone(L);
    const live = P && P.enemies ? P.enemies.filter((e) => !e.dead && e.lid === L.id) : [];
    if (!live.length) return { x: z.cx, y: z.cy, count: 0 };
    let best = live[0];
    let bestSc = -1;
    for (const e of live) {
      let sc = e.elite ? 2.5 : 1;
      for (const o of live) if (o !== e && Math.hypot(o.x - e.x, o.y - e.y) < 58) sc++;
      if (sc > bestSc) {
        bestSc = sc;
        best = e;
      }
    }
    return { x: best.x, y: best.y, count: Math.round(bestSc) };
  }

  // Shatter a set of RAID wave enemies into debris + multi-kill pop + CHAIN + multiKill SE
  pmShatterEnemies(targets, { x = null, y = null, color = GOLD, big = false, label = '', power = 2, silent = false } = {}) {
    const P = this.pm;
    if (!P) return 0;
    const killed = [];
    const now = this.t;
    let sx = 0;
    let sy = 0;
    let elites = 0;
    for (const e of targets) {
      if (!e || e.dead) continue;
      e.hp -= power;
      if (e.hp > 0) {
        e.flash = 1;
        this.spawn(e.x, e.y, 4, { colors: [e.color, '#ffffff'], speed: 150, g: 120, life: 0.24 });
        continue;
      }
      e.dead = true;
      killed.push(e);
      sx += e.x;
      sy += e.y;
      if (e.elite) elites++;
      P.kills++;
      if (!this.pmQuiet) {
        const pieces = e.elite ? 12 : killed.length <= 6 ? 6 : 3;
        this.spawn(e.x, e.y, pieces, {
          kind: 'debris',
          colors: [e.color, e.accent, '#ffffff', '#22143d'],
          speed: e.elite ? 320 : 230,
          size: e.elite ? 3.2 : 2.1,
          g: 500,
          life: e.elite ? 0.72 : 0.48,
        });
        if (!this.pmCalm() && P.enemyBlasts.length < 24) {
          P.enemyBlasts.push({ x: e.x, y: e.y, r: e.r * (e.elite ? 3.0 : 2.1), color: e.color, born: now, dur: e.elite ? 0.32 : 0.22 });
        }
      }
    }
    if (killed.length) P.enemies = P.enemies.filter((e) => !e.dead);
    if (!killed.length || this.pmQuiet) return killed.length;
    const cx = x != null ? x : sx / killed.length;
    const cy = y != null ? y : sy / killed.length;
    const n = killed.length;
    if (n >= 3) P.multiKills++;
    const col = n >= 8 || big ? GOLD : n >= 5 ? C.orange : n >= 3 ? C.lemon : color;
    if (label) this.pop(cx, cy - 8, `${label} ×${n}!!`, col, n >= 8 || big ? 21 : 17);
    else if (n >= 10) this.pop(cx, cy - 8, `WIPEOUT ×${n}!!`, GOLD, 22);
    else if (n >= 3) this.pop(cx, cy - 7, `${n} KILL${n >= 6 ? '!!' : '!'}`, col, n >= 6 ? 18 : 14, rand(-0.14, 0.14));
    else if (elites) this.pop(cx, cy - 8, 'ELITE BREAK!', GOLD, 17);
    if (!this.pmCalm()) this.ring(cx, cy, Math.min(68, 16 + n * 5), col, big ? 0.4 : 0.26, big || n >= 6 ? 4 : 2.5);
    this.pmHitChain(n);
    this.pmAddOverdrive(Math.min(18, n * 1.4 + elites * 4));
    if (n >= 3 || elites) this.loot(Math.ceil((n >= 6 ? 3 : 1 + elites * 2) * this.econ.effect('dividend')), cx, cy, Math.min(8, 2 + Math.floor(n / 2)), GOLD);
    const s = this.pmSfx();
    if (!silent && s && (n >= 3 || elites)) s.multiKill(n + elites * 2);
    return n;
  }

  // Pierce + splash sweep along a laser beam in lane L
  pmPierceLane(L, x0, y0, x1, y1, { width = 24, splash = 46, maxKills = 8, color = GOLD, power = 2, big = false, label = '', silent = false } = {}) {
    const P = this.pm;
    if (!P || !P.enemies.length) return 0;
    const hits = [];
    for (const e of P.enemies) {
      if (e.dead || (L && e.lid !== L.id)) continue;
      const dL = segDist(e.x, e.y, x0, y0, x1, y1);
      const dE = Math.hypot(e.x - x1, e.y - y1);
      if (dL <= width + e.r || dE <= splash + e.r) hits.push({ e, d: Math.min(dL, dE) });
    }
    hits.sort((a, b) => a.d - b.d);
    return this.pmShatterEnemies(hits.slice(0, maxKills).map((h) => h.e), { x: x1, y: y1, color, big, label, power, silent });
  }

  // Area blast around (x, y) across all lanes (player taps, holds, weapons)
  pmBlastArea(x, y, { radius = 60, maxKills = 9, color = GOLD, power = 2, big = false, label = '', silent = false } = {}) {
    const P = this.pm;
    if (!P || !P.enemies.length) return 0;
    const hits = [];
    for (const e of P.enemies) {
      if (e.dead) continue;
      const d = Math.hypot(e.x - x, e.y - y);
      if (d <= radius + e.r) hits.push({ e, d });
    }
    hits.sort((a, b) => a.d - b.d);
    return this.pmShatterEnemies(hits.slice(0, maxKills).map((h) => h.e), { x, y, color, big, label, power, silent });
  }

  // Wipe every enemy in a single lane (task completed)
  pmWipeLane(L, { color = C.mint, label = 'LANE WIPE', big = true, silent = false } = {}) {
    const P = this.pm;
    if (!P || !L) return 0;
    const targets = P.enemies.filter((e) => !e.dead && e.lid === L.id);
    if (!targets.length) return 0;
    P.wipes++;
    const z = this.pmLaneZone(L);
    return this.pmShatterEnemies(targets, { x: z.cx, y: z.cy, color, big, label, power: 99, silent });
  }

  // Wipe every enemy across the entire RAID FIELD (CROSSFIRE BURST, phase clear, pre-boss)
  pmWipeField({ color = GOLD, label = 'TOTAL WIPEOUT', big = true, silent = false } = {}) {
    const P = this.pm;
    if (!P) return 0;
    const targets = P.enemies.filter((e) => !e.dead);
    if (!targets.length) return 0;
    P.wipes++;
    return this.pmShatterEnemies(targets, { x: this.w * 0.62, y: this.h * 0.5, color, big, label, power: 99, silent });
  }

  // Per-frame RAID enemy wave motion & automatic non-stop replenishment
  pmUpdateWaves(dt, { background = false } = {}) {
    const P = this.pm;
    if (!P || !P.enemies) return;
    const now = this.t;
    if (P.enemyBlasts.length) P.enemyBlasts = P.enemyBlasts.filter((b) => now - b.born < b.dur);
    if (P.stage !== 'field' || (P.finalBoss && P.finalBoss.active) || P.finale) {
      if (P.enemies.length && (P.stage !== 'field' || P.finale)) P.enemies = [];
      return;
    }
    if (background) return;
    const calm = this.pmCalm();
    const byLane = new Map();
    for (const e of P.enemies) {
      const L = P.lanes.get(e.lid);
      if (!L || !this.pmLive(L)) {
        e.dead = true;
        continue;
      }
      byLane.set(e.lid, (byLane.get(e.lid) || 0) + 1);
      e.flash = Math.max(0, e.flash - dt * 5);
      e.rot += dt * (e.elite ? 1.5 : 2.6) * (calm ? 0.25 : 1);
      const z = this.pmLaneZone(L);
      const age = now - e.born;
      let gx = e.tx;
      let gy = e.ty;
      if (age > 0.3 && !calm) {
        const s = age - 0.3;
        if (e.pattern === 'zig') {
          gx = e.tx + Math.sin(s * 2.8 + e.ph) * 20;
          gy = z.cy + Math.sin(s * 4.5 + e.ph) * Math.max(4, z.h * 0.34);
        } else if (e.pattern === 'orbit') {
          gx = e.tx + Math.cos(s * 2.1 + e.ph) * 18;
          gy = z.cy + Math.sin(s * 2.1 + e.ph) * Math.max(4, z.h * 0.32);
        } else if (e.pattern === 'elite') {
          gx = z.x0 + z.w * 0.65 + Math.sin(s * 1.4 + e.ph) * Math.min(28, z.w * 0.2);
          gy = z.cy + Math.sin(s * 2.5) * Math.max(3, z.h * 0.2);
        } else {
          gx = e.tx + Math.sin(s * 2.0 + e.ph) * 16;
          gy = e.ty + Math.cos(s * 3.1 + e.ph) * Math.max(2, z.h * 0.16);
        }
      }
      const pull = Math.min(1, dt * (age < 0.4 ? 11 : 6.5));
      e.x += (clamp(gx, z.x0 + 6, z.x1 - 6) - e.x) * pull;
      e.y += (clamp(gy, z.y0 + 3, z.y1 - 3) - e.y) * pull;
    }
    P.enemies = P.enemies.filter((e) => !e.dead);
    // Keep every live lane flooded with enemies (zero empty pause!)
    for (const L of this.pmLanes()) {
      if (!this.pmLive(L)) continue;
      if ((byLane.get(L.id) || 0) <= 2) this.pmSpawnLaneWave(L);
    }
  }

  // ── Final Boss (FINAL TITAN) Horizontal Right Entry -> FINAL BURST!! -> 1.1s Chained Explosions -> Colossal Detonation ──
  pmFinalBossPos() {
    const R = clamp(Math.min(this.w * 0.11, this.h * 0.14), 22, 52);
    const x = Math.max(this.w * 0.56, Math.min(this.w - R - 26, this.w * 0.74));
    const y = clamp(this.h * 0.54, R + 34, Math.max(R + 34, this.h - R - 24));
    return { x, y, R };
  }

  pmStartFinalBoss(F) {
    const P = this.pm;
    if (!P) return;
    P.enemies = [];
    P.enemyBlasts = [];
    const kind = F.status === 'done' ? 'win' : F.status === 'partial' ? 'near' : 'none';
    const bp = this.pmFinalBossPos();
    if (this.pmQuiet || kind === 'none') {
      if (kind === 'win') Object.assign(P.finalBoss, { active: true, phase: 'dead', landed: true, fired: true, detonated: true, detonatedAt: this.t - 9, kind: 'win', x: bp.x, y: bp.y, dyingProg: 1, booms: [] });
      return;
    }
    const now = this.t;
    P.finalBoss = {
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
      kind,
      x: this.w + bp.R * 2,
      y: bp.y,
      kx: 0,
      kv: 0,
      spin: 0,
      flash: 0,
      retreat: false,
      burstAt: -99,
      dyingProg: 0,
      boomT: 0,
      boomCount: 0,
      booms: [],
      cracks: [],
    };
    const s = this.pmSfx();
    if (s) s.bossWarn();
  }

  pmUpdateFinalBoss(dt, { background = false } = {}) {
    const P = this.pm;
    const B = P && P.finalBoss;
    if (!B || !B.active) return;
    const now = this.t;
    const bp = this.pmFinalBossPos();
    if (B.booms.length) B.booms = B.booms.filter((b) => now - b.born < b.dur);
    if (B.phase === 'dead') return;
    B.spin += dt * (B.phase === 'dying' ? 3.0 + B.dyingProg * 5.5 : 0.9);
    B.kv += (-B.kx * 130 - B.kv * 11) * dt;
    B.kx = clamp(B.kx + B.kv * dt, -10, 28);
    B.flash = Math.max(0, B.flash - dt * 3.2);
    const s = this.pmSfx();

    if (B.retreat) {
      B.x += dt * 190;
      B.y = bp.y;
      if (background) return;
      B.boomT -= dt;
      if (B.boomCount < 4 && B.boomT <= 0 && B.x < this.w + bp.R) {
        B.boomCount++;
        B.boomT = 0.16;
        const bx = B.x + rand(-bp.R * 0.7, bp.R * 0.7);
        const by = bp.y + rand(-bp.R * 0.7, bp.R * 0.7);
        B.booms.push({ x: bx, y: by, r: bp.R * rand(0.55, 0.9), color: C.orange, born: now, dur: 0.34 });
        this.ring(bx, by, bp.R * 1.1, C.orange, 0.32, 4);
        this.spawn(bx, by, 14, { colors: [C.orange, GOLD, '#4a2b36', '#ffffff'], speed: 250, g: 340, life: 0.62, kind: 'debris' });
        this.pmJolt(14, { zoom: 0.028, rot: 0.014, flash: 0.1 });
        if (s) s.bossBoom(B.boomCount, B.boomCount / 5);
      }
      return;
    }

    if (!B.landed) {
      const k = clamp((now - B.born) / Math.max(0.05, B.landAt - B.born), 0, 1);
      const startX = this.w + bp.R * 2;
      B.x = startX + (bp.x - startX) * (1 - Math.pow(1 - k, 3));
      B.y = bp.y;
      if (now >= B.landAt) {
        B.landed = true;
        B.phase = 'charge';
        B.x = bp.x;
        B.y = bp.y;
        B.flash = 0.85;
        if (!background) {
          this.pmJolt(22, { zoom: 0.052, flash: 0.25, stop: 0.045 });
          this.ring(bp.x, bp.y, bp.R * 2.2, C.red, 0.45, 6);
        }
        if (s) s.bossLand();
      }
      return;
    }

    if (!B.fired && now >= B.fireAt) {
      B.fired = true;
      B.burstAt = now;
      B.detonateAt = now + 1.1;
      if (s) s.finalBurst();
      if (B.kind === 'win') {
        B.phase = 'dying';
        B.dyingProg = 0;
        B.boomT = 0.02;
        B.boomCount = 0;
        B.flash = 1;
        B.kv += 240;
        if (!background) {
          this.pmJolt(30, { zoom: 0.072, rot: 0.026, flash: 0.54, stop: 0.085 });
          this.ring(bp.x, bp.y, bp.R * 2.6, GOLD, 0.5, 6);
          const sz = this.w < 480 ? 21 : 26;
          this.pop(clampTextX(this.w, bp.x, 'FINAL BURST!!', sz), Math.max(30, bp.y - bp.R - 14), 'FINAL BURST!!', GOLD, sz);
        }
      } else {
        B.phase = 'retreat';
        B.retreat = true;
        B.x = bp.x;
        B.y = bp.y;
        B.boomT = 0.14;
        B.flash = 1;
        B.kv += 220;
        if (!background) {
          this.pmJolt(24, { zoom: 0.058, rot: 0.022, flash: 0.36, stop: 0.08 });
          this.ring(bp.x, bp.y, bp.R * 2.4, C.orange, 0.55, 6);
          this.spawn(bp.x, bp.y, 40, { colors: [C.orange, GOLD, '#ffffff'], speed: 360, g: 380, life: 0.8, kind: 'debris' });
          const sz = this.w < 480 ? 19 : 22;
          this.pop(clampTextX(this.w, bp.x, 'TITAN CRACKED!', sz), Math.max(30, bp.y - bp.R - 12), 'TITAN CRACKED!', C.orange, sz);
        }
      }
      return;
    }

    if (B.phase === 'dying') {
      const dur = Math.max(0.4, B.detonateAt - B.burstAt);
      const prog = clamp((now - B.burstAt) / dur, 0, 1);
      B.dyingProg = prog;
      B.flash = Math.max(B.flash, 0.25 + prog * 0.65);
      if (!background) {
        B.boomT -= dt;
        if (B.boomT <= 0 && prog < 0.96) {
          const idx = B.boomCount++;
          B.boomT = Math.max(0.075, 0.135 - prog * 0.06);
          const ang = idx * 2.399 + rand(-0.35, 0.35);
          const dist = bp.R * rand(0.2, 1.15);
          const bx = clamp(bp.x + B.kx + Math.cos(ang) * dist, bp.R, this.w - 10);
          const by = clamp(bp.y + Math.sin(ang) * dist, 18, this.h - 14);
          const col = idx % 3 === 0 ? GOLD : idx % 3 === 1 ? C.orange : TITAN_COLOR;
          B.booms.push({ x: bx, y: by, r: bp.R * rand(0.6, 1.15) * (0.85 + prog * 0.4), color: col, born: now, dur: 0.38 });
          if (B.booms.length > 14) B.booms.shift();
          this.ring(bx, by, bp.R * (1.1 + prog * 0.9), col, 0.36, 4 + Math.round(prog * 2));
          this.spawn(bx, by, 18 + Math.round(prog * 12), { colors: [col, '#ffffff', GOLD, C.red], speed: 290 + prog * 170, g: 460, life: 0.7, kind: 'debris' });
          this.spawn(bx, by, 10, { colors: ['#ffffff', GOLD, C.orange], speed: 340, g: 160, life: 0.4 });
          if (idx < 6) B.cracks.push(makeCrack(now));
          B.kv += rand(75, 165) + prog * 70;
          this.pmJolt(18 + prog * 16, { zoom: 0.036 + prog * 0.038, rot: 0.015 + prog * 0.015, flash: idx % 2 === 0 ? 0.16 : 0.08 });
          if (s) s.bossBoom(idx, prog);
        }
      }
      if (now >= B.detonateAt) {
        B.detonated = true;
        B.detonatedAt = now;
        B.phase = 'dead';
        B.dyingProg = 1;
        if (s) s.coreBlast();
        if (!background) {
          B.booms.push({ x: bp.x, y: bp.y, r: bp.R * 2.8, color: '#ffffff', born: now, dur: 0.55, finale: true });
          this.pmJolt(42, { zoom: 0.11, rot: 0.038, flash: 0.85, stop: 0.15 });
          this.ring(bp.x, bp.y, bp.R * 4.4, C.mint, 0.95, 10);
          this.ring(bp.x, bp.y, bp.R * 3.1, '#ffffff', 0.72, 7);
          this.ring(bp.x, bp.y, bp.R * 2.1, GOLD, 0.62, 6);
          this.ring(bp.x, bp.y, bp.R * 1.3, TITAN_COLOR, 0.48, 5);
          this.spawn(bp.x, bp.y, 120, { colors: [C.mint, GOLD, '#ffffff', C.pink, TITAN_COLOR], speed: 600, g: 360, life: 1.4 });
          this.spawn(bp.x, bp.y, 44, { colors: [TITAN_COLOR, C.red, '#2b3f66', GOLD], speed: 460, g: 680, life: 1.3, kind: 'debris' });
          this.spawn(bp.x, bp.y, 28, { colors: ['#ffd23f', '#fff3a8', '#e09f1c'], kind: 'coin', speed: 460, g: 880, life: 1.35 });
          const sz = this.w < 480 ? 20 : 25;
          this.pop(clampTextX(this.w, bp.x, 'TITAN SHATTERED!!', sz), bp.y - 6, 'TITAN SHATTERED!!', GOLD, sz);
        }
      }
    }
  }

  // ── Drawing: RAID lane enemy waves & blast rings ──
  drawPartyWaves(g) {
    const P = this.pm;
    if (!P || !P.enemies || (P.finalBoss && P.finalBoss.active)) return;
    const now = this.t;
    const calm = this.pmCalm();
    if (!calm && P.enemyBlasts.length) {
      g.save();
      g.globalCompositeOperation = 'lighter';
      for (const b of P.enemyBlasts) {
        const k = clamp((now - b.born) / b.dur, 0, 1);
        const r = Math.max(2, b.r * ease(k));
        g.globalAlpha = (1 - k) * 0.7;
        g.strokeStyle = b.color;
        g.lineWidth = Math.max(1, 2.8 * (1 - k));
        g.beginPath();
        g.arc(b.x, b.y, r, 0, TAU);
        g.stroke();
      }
      g.restore();
    }
    for (const e of P.enemies) {
      const enter = ease((now - e.born) / 0.2);
      const r = Math.max(2, e.r * (0.45 + enter * 0.55));
      const col = e.flash > 0.2 ? '#ffffff' : e.color;
      g.save();
      g.translate(e.x, e.y);
      if (e.elite) {
        g.strokeStyle = GOLD;
        g.lineWidth = 1.8;
        g.fillStyle = '#240b24';
        g.beginPath();
        g.moveTo(-r, 0);
        g.lineTo(-r * 0.45, -r * 0.85);
        g.lineTo(r * 0.5, -r * 0.9);
        g.lineTo(r * 1.1, 0);
        g.lineTo(r * 0.5, r * 0.9);
        g.lineTo(-r * 0.45, r * 0.85);
        g.closePath();
        g.fill();
        g.stroke();
        g.fillStyle = col;
        g.beginPath();
        g.arc(0, 0, r * 0.38, 0, TAU);
        g.fill();
      } else if (e.kind === 'tri') {
        // Pointing left toward the heroes
        g.rotate(Math.sin(e.rot) * 0.16);
        g.fillStyle = '#1b0d2d';
        g.strokeStyle = col;
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(-r * 1.05, 0);
        g.lineTo(r * 0.85, -r * 0.88);
        g.lineTo(r * 0.35, 0);
        g.lineTo(r * 0.85, r * 0.88);
        g.closePath();
        g.fill();
        g.stroke();
      } else if (e.kind === 'ring') {
        g.strokeStyle = col;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(0, 0, r * 0.82, 0, TAU);
        g.stroke();
        g.rotate(e.rot);
        g.strokeStyle = e.accent;
        g.lineWidth = 1.2;
        g.beginPath();
        g.arc(0, 0, r * 0.44, 0, Math.PI * 1.2);
        g.stroke();
      } else if (e.kind === 'cube') {
        g.rotate(e.rot * 0.65);
        g.fillStyle = '#23121f';
        g.strokeStyle = col;
        g.lineWidth = 1.6;
        g.fillRect(-r * 0.68, -r * 0.68, r * 1.36, r * 1.36);
        g.strokeRect(-r * 0.68, -r * 0.68, r * 1.36, r * 1.36);
      } else if (e.kind === 'hex') {
        g.rotate(e.rot * 0.35);
        g.fillStyle = '#170f2e';
        g.strokeStyle = col;
        g.lineWidth = 1.6;
        g.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU;
          if (i) g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
          else g.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        }
        g.closePath();
        g.fill();
        g.stroke();
      } else {
        g.rotate(Math.cos(e.rot) * 0.24);
        g.fillStyle = '#241c0d';
        g.strokeStyle = col;
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(-r, 0);
        g.lineTo(0, -r * 0.72);
        g.lineTo(r, 0);
        g.lineTo(0, r * 0.72);
        g.closePath();
        g.fill();
        g.stroke();
      }
      g.restore();
    }
  }

  // ── Drawing: WARNING // FINAL TITAN + fracturing 3D boss + FINAL BURST!! hyper-beam + 1.1s fireballs ──
  drawPartyFinalBoss(g) {
    const P = this.pm;
    const B = P && P.finalBoss;
    if (!B || !B.active) return;
    const now = this.t;
    const calm = this.pmCalm();
    const bp = this.pmFinalBossPos();
    const R = bp.R;

    // 1. WARNING // FINAL TITAN band during descent/charge
    const warnAge = now - B.born;
    if (warnAge >= 0 && warnAge < 0.7) {
      const a = warnAge > 0.5 ? (0.7 - warnAge) / 0.2 : 1;
      const y = this.h * 0.5;
      g.save();
      g.globalAlpha = a;
      g.fillStyle = 'rgba(18,4,14,0.88)';
      g.fillRect(0, y - 18, this.w, 30);
      g.fillStyle = C.red;
      g.fillRect(0, y - 18, this.w, 2);
      g.fillRect(0, y + 10, this.w, 2);
      g.textAlign = 'center';
      g.font = `${this.w < 400 ? 16 : this.w < 520 ? 18 : 22}px ${FONT_DISPLAY}`;
      g.lineWidth = 5;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText('WARNING // FINAL TITAN', this.w / 2, y + 4);
      g.fillStyle = C.red;
      g.fillText('WARNING // FINAL TITAN', this.w / 2, y + 4);
      g.restore();
    }

    // 2. Final Titan polyhedron body (enters from right edge, faces left heroes, fractures over 1.1s, or retreats right)
    const bossX = B.landed && !B.retreat ? bp.x : B.x;
    const bossY = bp.y;
    if (B.phase !== 'dead' && bossX < this.w + R * 2.2) {
      const dying = B.phase === 'dying';
      const prog = dying ? clamp(B.dyingProg || 0, 0, 1) : 0;
      const jx = !calm ? Math.sin(now * (dying ? 95 : 54)) * (dying ? 3 + prog * 8.5 : 2.2) : 0;
      const jy = !calm && dying ? Math.cos(now * 83) * (2.5 + prog * 7) : 0;
      const cx = bossX + B.kx + jx;
      const cy = bossY + jy;
      const hue = dying ? (now * 240) % 45 : 350;
      const bodyAlpha = dying ? clamp(1 - prog * 0.82, 0.14, 1) : 1;
      const sc = dying ? 1 + prog * 0.24 : 1;
      const flashW = dying && !calm ? (Math.sin(now * 58) > 0 ? 1 : 0.35) : B.flash;
      g.save();
      g.globalAlpha = bodyAlpha;
      const auraR = R * (dying ? 2.4 + prog * 1.1 : 2.1);
      const glow = g.createRadialGradient(cx, cy, Math.max(1, R * 0.3), cx, cy, Math.max(2, auraR));
      glow.addColorStop(0, dying ? `rgba(255,${Math.round(210 - prog * 90)},${Math.round(90 + prog * 165)},${0.55 + prog * 0.35})` : 'rgba(255,60,96,0.45)');
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = glow;
      g.fillRect(cx - auraR, cy - auraR, auraR * 2, auraR * 2);
      const V = VERTS.map((v) => rot3(v, B.spin));
      const faces = FACES.map((f) => ({ f, z: (V[f[0]][2] + V[f[1]][2] + V[f[2]][2]) / 3 })).filter((x) => x.z > 0).sort((a, b) => a.z - b.z);
      for (const { f, z } of faces) {
        const lit = clamp(0.25 + z * 0.75, 0, 1);
        const mx = (V[f[0]][0] + V[f[1]][0] + V[f[2]][0]) / 3;
        const my = (V[f[0]][1] + V[f[1]][1] + V[f[2]][1]) / 3;
        const split = dying ? prog * prog * R * 0.55 : 0;
        const ox = mx * split;
        const oy = my * split;
        const rad = R * sc;
        g.beginPath();
        g.moveTo(cx + ox + V[f[0]][0] * rad, cy + oy + V[f[0]][1] * rad);
        g.lineTo(cx + ox + V[f[1]][0] * rad, cy + oy + V[f[1]][1] * rad);
        g.lineTo(cx + ox + V[f[2]][0] * rad, cy + oy + V[f[2]][1] * rad);
        g.closePath();
        g.fillStyle = `hsl(${hue}, ${dying ? 95 : 80}%, ${Math.min(96, Math.round(12 + lit * 26 + flashW * 48 + prog * 24))}%)`;
        g.fill();
        g.strokeStyle = dying ? `rgba(255,245,210,${0.75 + prog * 0.25})` : `hsla(${hue}, 100%, ${74 + B.flash * 20}%, ${0.45 + lit * 0.55})`;
        g.lineWidth = dying ? 2.2 : 1.4;
        g.stroke();
      }
      for (const s of B.cracks) {
        const pts = s.pts.map((v) => rot3(v, B.spin));
        const z = pts.reduce((a, v) => a + v[2], 0) / pts.length;
        if (z <= 0.05) continue;
        const rad = R * sc;
        g.beginPath();
        pts.forEach((v, i) => (i ? g.lineTo(cx + v[0] * rad, cy + v[1] * rad) : g.moveTo(cx + v[0] * rad, cy + v[1] * rad)));
        g.lineCap = 'round';
        g.strokeStyle = '#ffffff';
        g.lineWidth = 3 + prog * 2.5;
        g.stroke();
        g.strokeStyle = GOLD;
        g.lineWidth = 1.5;
        g.stroke();
      }
      g.textAlign = 'center';
      g.font = `10px ${FONT_DISPLAY}`;
      const lbl = dying ? 'CRITICAL COLLAPSE!!' : B.retreat ? 'TITAN RETREATING' : 'FINAL TITAN';
      const lw = g.measureText(lbl).width;
      const lx = clamp(cx, lw / 2 + 8, Math.max(lw / 2 + 8, this.w - lw / 2 - 8));
      const ly = Math.min(this.h - 8, cy + R * sc + 13);
      g.fillStyle = dying ? GOLD : B.retreat ? C.orange : C.red;
      g.fillText(lbl, lx, ly);
      g.restore();
    }

    // 3. Hero charge-up convergence & horizontal FINAL BURST!! hyper-beam (left -> right)
    const heroes = this.pmLanes().filter((L) => L.hero).map((L) => ({ L, ...this.pmHeroCenter(L) }));
    const emitX = this.w * 0.26;
    const emitY = bossY;
    if (B.phase === 'charge' && heroes.length) {
      const k = clamp((now - B.landAt) / Math.max(0.1, B.fireAt - B.landAt), 0, 1);
      g.save();
      g.globalCompositeOperation = 'lighter';
      for (const h of heroes) {
        g.strokeStyle = h.L.hero.color;
        g.globalAlpha = 0.5 + k * 0.45;
        g.lineWidth = 2 + k * 4;
        g.beginPath();
        g.moveTo(h.x, h.y);
        g.lineTo(emitX, emitY);
        g.stroke();
      }
      const orbR = Math.max(6, (10 + k * 22) * (calm ? 1 : 0.9 + Math.sin(now * 45) * 0.14));
      const og = g.createRadialGradient(emitX, emitY, 1, emitX, emitY, orbR * 2.1);
      og.addColorStop(0, '#ffffff');
      og.addColorStop(0.4, GOLD);
      og.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = og;
      g.beginPath();
      g.arc(emitX, emitY, orbR * 2.1, 0, TAU);
      g.fill();
      g.restore();
    }
    const bAge = now - B.burstAt;
    if (B.fired && bAge >= 0 && bAge < 0.72) {
      const fade = clamp(1 - bAge / 0.72, 0, 1);
      const w = (this.w < 520 ? 26 : 42) * (0.4 + fade * 0.8);
      const tx = Math.min(this.w + R, bossX + B.kx);
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.lineCap = 'round';
      for (const h of heroes) {
        g.strokeStyle = h.L.hero.color;
        g.globalAlpha = 0.65 * fade;
        g.lineWidth = Math.max(2, 6 * fade);
        g.beginPath();
        g.moveTo(h.x, h.y);
        g.lineTo(emitX, emitY);
        g.stroke();
      }
      g.strokeStyle = B.kind === 'win' ? GOLD : C.orange;
      g.globalAlpha = 0.65 * fade;
      g.lineWidth = w * 1.6;
      g.beginPath();
      g.moveTo(emitX, emitY);
      g.lineTo(tx, bossY);
      g.stroke();
      g.strokeStyle = C.cyan;
      g.globalAlpha = 0.85 * fade;
      g.lineWidth = w;
      g.stroke();
      g.strokeStyle = '#ffffff';
      g.globalAlpha = 0.98 * fade;
      g.lineWidth = w * 0.46;
      g.stroke();
      g.restore();
    }

    // 4. Chained fireballs & finale supernova
    if (B.booms.length) {
      g.save();
      g.globalCompositeOperation = 'lighter';
      for (const bm of B.booms) {
        const k = clamp((now - bm.born) / bm.dur, 0, 1);
        const rad = Math.max(4, bm.r * (0.28 + ease(k) * 0.95));
        const a = clamp(1 - k * k, 0, 1);
        const gr = g.createRadialGradient(bm.x, bm.y, 1, bm.x, bm.y, rad);
        gr.addColorStop(0, `rgba(255,255,255,${(bm.finale ? 0.98 : 0.9) * a})`);
        gr.addColorStop(0.38, bm.finale ? `rgba(255,220,90,${0.75 * a})` : `rgba(255,195,70,${0.68 * a})`);
        gr.addColorStop(0.72, bm.finale ? `rgba(79,255,176,${0.38 * a})` : `rgba(255,68,96,${0.42 * a})`);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gr;
        g.beginPath();
        g.arc(bm.x, bm.y, rad, 0, TAU);
        g.fill();
        if (!calm) {
          g.strokeStyle = bm.color || GOLD;
          g.globalAlpha = a * 0.85;
          g.lineWidth = bm.finale ? 4 : 2.2;
          g.beginPath();
          g.arc(bm.x, bm.y, rad * 0.92, 0, TAU);
          g.stroke();
          g.globalAlpha = 1;
        }
      }
      g.restore();
    }
  }
}
