// Swarm ARENA Musou Enemy Wave engine & renderer (web/js/swarm.js, web/js/swarm-draw.js).
// During active Swarm work, diverse waves of enemies flood the upper battlefield so worker lasers,
// command rail-beams, merges, CROSSFIRE bursts and player taps shatter 3-12+ enemies per shot.
// Task progress stays 100% honest in the constellation DAG, checklist and TASKS badge.
import { C, FONT_DISPLAY, FONT_MONO, fmt } from './theme.js';
import { TAU, clamp, ease } from './arena-common.js';

const GOLD = '#ffd23f';
const rand = (a, b) => a + Math.random() * (b - a);

// 6 visually distinct enemy archetypes (shape, colour, size, speed, motion)
export const ENEMY_KINDS = [
  { id: 'tri', color: C.pink, accent: '#ffd0e4', r: 9, speed: 52, hp: 1, score: 12 },
  { id: 'ring', color: C.cyan, accent: '#d6f7ff', r: 9.5, speed: 44, hp: 1, score: 15 },
  { id: 'cube', color: C.orange, accent: '#ffe1bf', r: 9.5, speed: 34, hp: 1, score: 16 },
  { id: 'hex', color: C.grape, accent: '#ebd4ff', r: 10.5, speed: 38, hp: 1, score: 18 },
  { id: 'zig', color: C.lemon, accent: '#fff9cc', r: 8.5, speed: 68, hp: 1, score: 14 },
  { id: 'elite', color: C.red, accent: GOLD, r: 15, speed: 24, hp: 2, score: 48, elite: true },
];

const REGULAR_KINDS = ENEMY_KINDS.filter((k) => !k.elite);
const ELITE_KIND = ENEMY_KINDS.find((k) => k.elite);

let nextEnemyId = 1;

// Enemy battlefield bounds above the agent formation
export function waveZone(B) {
  const L = B.L();
  const ag = L.ag;
  const topY = ag.twoRow ? 34 : 38;
  const agentTop = ag.twoRow ? ag.yBack - ag.s * 1.9 : ag.y - ag.s * 2.3;
  const botY = Math.max(topY + 48, agentTop);
  const x0 = L.narrow ? 16 : 22;
  const x1 = L.w - x0;
  return { x0, x1, y0: topY, y1: botY, w: Math.max(80, x1 - x0), h: Math.max(48, botY - topY), cx: L.w / 2, cy: (topY + botY) / 2 };
}

function makeEnemy(B, kind, x, y, tx, ty, pattern, idx) {
  const z = waveZone(B);
  const scale = B.L().narrow ? 0.84 : 1;
  return {
    id: nextEnemyId++,
    kind: kind.id,
    color: kind.color,
    accent: kind.accent,
    elite: !!kind.elite,
    r: kind.r * scale,
    hp: kind.hp,
    maxHp: kind.hp,
    score: kind.score,
    x,
    y,
    tx: clamp(tx, z.x0 + 10, z.x1 - 10),
    ty: clamp(ty, z.y0 + 10, z.y1 - 10),
    vx: 0,
    vy: 0,
    speed: kind.speed,
    pattern,
    ph: idx * 0.85 + Math.random() * 2,
    rot: Math.random() * TAU,
    born: B.a.t,
    flash: 0,
    dead: false,
  };
}

// Spawn a fresh diverse formation wave (6 distinct layouts so waves never feel repetitive)
export function spawnWave(B, { elite = false, extra = 0, quiet = false } = {}) {
  if (B.ended || (B.boss && B.boss.active)) return 0;
  const L = B.L();
  const z = waveZone(B);
  B.wave = (B.wave || 0) + 1;
  const wNum = B.wave;
  const patternIdx = (wNum - 1) % 6;
  const primary = REGULAR_KINDS[(wNum - 1) % REGULAR_KINDS.length];
  const secondary = REGULAR_KINDS[(wNum + 1) % REGULAR_KINDS.length];
  const baseCount = L.narrow ? 10 : 14;
  const count = clamp(baseCount + (wNum % 3) * 2 + extra, 8, L.narrow ? 15 : 22);
  const added = [];
  const cap = L.narrow ? 22 : 32;
  const room = Math.max(0, cap - B.enemies.length);
  const n = Math.min(count, room);

  for (let i = 0; i < n; i++) {
    const frac = n <= 1 ? 0.5 : i / (n - 1);
    const kind = i % 4 === 3 ? secondary : primary;
    let sx;
    let sy;
    let tx;
    let ty;
    let pat = 'sway';
    if (patternIdx === 0) {
      // V-wedge dive from top
      tx = z.x0 + 12 + frac * (z.w - 24);
      ty = z.y0 + 14 + (1 - Math.abs(frac - 0.5) * 2) * (z.h * 0.62);
      sx = tx + (frac - 0.5) * 40;
      sy = -16 - Math.abs(frac - 0.5) * 38;
      pat = 'sway';
    } else if (patternIdx === 1) {
      // Twin-flank pincer rushing from left & right
      const left = i % 2 === 0;
      const row = Math.floor(i / 2);
      const rows = Math.max(1, Math.ceil(n / 2));
      const rf = rows <= 1 ? 0.5 : row / (rows - 1);
      tx = left ? z.x0 + 18 + rf * (z.w * 0.42) : z.x1 - 18 - rf * (z.w * 0.42);
      ty = z.y0 + 12 + ((row * 37) % 100) / 100 * (z.h - 24);
      sx = left ? -18 - row * 12 : L.w + 18 + row * 12;
      sy = ty + rand(-12, 12);
      pat = 'cruise';
    } else if (patternIdx === 2) {
      // Orbiting ring swarm
      const ang = (i / Math.max(1, n)) * TAU;
      const rx = z.w * 0.34;
      const ry = z.h * 0.36;
      tx = z.cx + Math.cos(ang) * rx;
      ty = z.cy + Math.sin(ang) * ry;
      sx = z.cx + Math.cos(ang) * (rx + 90);
      sy = -20;
      pat = 'orbit';
    } else if (patternIdx === 3) {
      // Two-rank phalanx marching in
      const row = i < n / 2 ? 0 : 1;
      const cols = Math.max(1, row === 0 ? Math.ceil(n / 2) : n - Math.ceil(n / 2));
      const col = row === 0 ? i : i - Math.ceil(n / 2);
      const cf = cols <= 1 ? 0.5 : col / (cols - 1);
      tx = z.x0 + 16 + cf * (z.w - 32);
      ty = z.y0 + (row === 0 ? z.h * 0.28 : z.h * 0.68);
      sx = tx;
      sy = -18 - row * 26;
      pat = 'march';
    } else if (patternIdx === 4) {
      // High-speed zigzag runners across the sky
      tx = z.x0 + 14 + frac * (z.w - 28);
      ty = z.y0 + 14 + ((i % 3) / 2) * (z.h - 28);
      sx = i % 2 ? -20 : L.w + 20;
      sy = z.y0 + rand(8, z.h - 8);
      pat = 'zig';
    } else {
      // Scattered ambush cluster with mixed squad
      const mix = REGULAR_KINDS[(wNum + i) % REGULAR_KINDS.length];
      tx = z.x0 + 18 + ((i * 73 + wNum * 29) % 100) / 100 * (z.w - 36);
      ty = z.y0 + 12 + ((i * 41 + wNum * 17) % 100) / 100 * (z.h - 24);
      sx = tx + rand(-35, 35);
      sy = -18 - (i % 4) * 14;
      added.push(makeEnemy(B, mix, sx, sy, tx, ty, 'sway', i));
      continue;
    }
    added.push(makeEnemy(B, kind, sx, sy, tx, ty, pat, i));
  }

  // Add 1-2 Elite cruisers every other wave or when requested
  const wantElite = elite || wNum % 2 === 0;
  if (wantElite && B.enemies.length + added.length < cap + 2) {
    const eCount = elite && !L.narrow ? 2 : 1;
    for (let k = 0; k < eCount; k++) {
      const ex = eCount === 1 ? z.cx + rand(-z.w * 0.18, z.w * 0.18) : z.cx + (k === 0 ? -z.w * 0.22 : z.w * 0.22);
      const ey = z.y0 + z.h * 0.42;
      added.push(makeEnemy(B, ELITE_KIND, ex, -28, ex, ey, 'elite', wNum + k));
    }
  }

  B.enemies.push(...added);
  if (!quiet && !B.silent && added.length) {
    B.waveText = `WAVE ${wNum}`;
    B.waveAt = B.a.t;
  }
  return added.length;
}

// Reinforce current wave with a tight squad (called on swarm.post / fix round)
export function reinforceWave(B, { count = 4, elite = false } = {}) {
  if (B.ended || (B.boss && B.boss.active)) return 0;
  const L = B.L();
  const z = waveZone(B);
  const cap = L.narrow ? 24 : 34;
  const room = Math.max(0, cap - B.enemies.length);
  const n = Math.min(count, room);
  const kind = REGULAR_KINDS[(B.wave + B.tasks.size) % REGULAR_KINDS.length];
  let made = 0;
  for (let i = 0; i < n; i++) {
    const tx = z.x0 + 18 + Math.random() * (z.w - 36);
    const ty = z.y0 + 12 + Math.random() * (z.h - 24);
    B.enemies.push(makeEnemy(B, kind, tx, -16 - i * 10, tx, ty, 'sway', i));
    made++;
  }
  if (elite && B.enemies.length < cap + 2) {
    const ex = z.cx + rand(-z.w * 0.25, z.w * 0.25);
    B.enemies.push(makeEnemy(B, ELITE_KIND, ex, -28, ex, z.cy, 'elite', B.wave));
    made++;
  }
  return made;
}

// Pick the densest enemy cluster so beams always cleave through multiple foes at once
export function pickClusterTarget(B, prefX = null) {
  const z = waveZone(B);
  const live = B.enemies.filter((e) => !e.dead);
  if (!live.length) return { x: prefX != null ? clamp(prefX, z.x0 + 20, z.x1 - 20) : z.cx, y: z.cy, count: 0 };
  let best = live[0];
  let bestScore = -1;
  for (const e of live) {
    let sc = e.elite ? 2.5 : 1;
    for (const o of live) {
      if (o === e) continue;
      if (Math.hypot(o.x - e.x, o.y - e.y) < 62) sc += 1;
    }
    if (prefX != null) sc -= Math.abs(e.x - prefX) / Math.max(120, z.w) * 0.9;
    if (sc > bestScore) {
      bestScore = sc;
      best = e;
    }
  }
  return { x: best.x, y: best.y, count: Math.round(bestScore) };
}

// Distance from point (px, py) to segment (x0, y0)-(x1, y1)
function segDist(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - x0) * dx + (py - y0) * dy) / len2, 0, 1);
  return Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
}

// Shatter a set of enemies in one juicy multi-kill burst
export function shatterEnemies(B, targets, { x = null, y = null, color = GOLD, big = false, label = '', power = 1, silent = false } = {}) {
  const killed = [];
  const a = B.a;
  const now = a.t;
  let sx = 0;
  let sy = 0;
  let eliteKilled = 0;

  for (const e of targets) {
    if (!e || e.dead) continue;
    e.hp -= power;
    if (e.hp > 0) {
      e.flash = 1;
      a.spawn(e.x, e.y, 4, { colors: [e.color, '#ffffff'], speed: 150, g: 120, life: 0.25 });
      continue;
    }
    e.dead = true;
    killed.push(e);
    sx += e.x;
    sy += e.y;
    if (e.elite) eliteKilled++;
    B.kills++;
    if (!B.silent) {
      // punchy shattering debris per enemy (PREFILL wall-break feel!)
      const pieces = e.elite ? 14 : killed.length <= 6 ? 7 : 4;
      a.spawn(e.x, e.y, pieces, {
        kind: 'debris',
        colors: [e.color, e.accent, '#ffffff', '#22143d'],
        speed: e.elite ? 340 : 250,
        size: e.elite ? 3.5 : 2.3,
        g: 520,
        life: e.elite ? 0.78 : 0.52,
      });
      if (!B.calm && B.enemyBlasts.length < 28) {
        B.enemyBlasts.push({ x: e.x, y: e.y, r: e.r * (e.elite ? 3.2 : 2.2), color: e.color, born: now, dur: e.elite ? 0.34 : 0.24 });
      }
    }
  }

  if (killed.length) B.enemies = B.enemies.filter((e) => !e.dead);
  if (!killed.length || B.silent) return killed.length;

  const cx = x != null ? x : sx / killed.length;
  const cy = y != null ? y : sy / killed.length;
  const n = killed.length;
  if (n >= 3) B.multiKills++;

  // Multi-kill popup & visceral feedback
  const col = n >= 8 || big ? GOLD : n >= 5 ? C.orange : n >= 3 ? C.lemon : color;
  if (label) {
    a.pop(cx, cy - 10, `${label} ×${n}!!`, col, n >= 8 || big ? 22 : 18);
  } else if (n >= 10) {
    a.pop(cx, cy - 10, `WIPEOUT ×${n}!!`, GOLD, 23);
  } else if (n >= 3) {
    a.pop(cx, cy - 8, `${n} KILL${n >= 6 ? '!!' : '!'}`, col, n >= 6 ? 19 : 15, rand(-0.14, 0.14));
  } else if (eliteKilled) {
    a.pop(cx, cy - 10, 'ELITE BREAK!', GOLD, 18);
  }

  if (!B.calm) {
    a.ring(cx, cy, Math.min(72, 18 + n * 5), col, big ? 0.42 : 0.28, big || n >= 6 ? 4 : 2.5);
  }
  B.hitChain(n);
  B.addOverdrive(Math.min(18, n * 1.4 + eliteKilled * 4));
  if (n >= 3 || eliteKilled) {
    a.loot(Math.ceil((n >= 6 ? 3 : 1 + eliteKilled * 2) * B.div), cx, cy, Math.min(8, 2 + Math.floor(n / 2)), GOLD);
  }
  if (!silent && B.snd && (n >= 3 || eliteKilled)) {
    B.snd.multiKill(n + eliteKilled * 2);
  }
  return n;
}

// Laser pierce + end splash: 1 shot cleaves through 3-10 enemies along the beam and around the hit point
export function pierceSweep(B, x0, y0, x1, y1, { width = 26, splash = 46, maxKills = 8, color = GOLD, power = 2, big = false, label = '', silent = false } = {}) {
  const hits = [];
  for (const e of B.enemies) {
    if (e.dead) continue;
    const dLine = segDist(e.x, e.y, x0, y0, x1, y1);
    const dEnd = Math.hypot(e.x - x1, e.y - y1);
    if (dLine <= width + e.r || dEnd <= splash + e.r) hits.push({ e, d: Math.min(dLine, dEnd) });
  }
  hits.sort((a, b) => a.d - b.d);
  const picked = hits.slice(0, maxKills).map((h) => h.e);
  return shatterEnemies(B, picked, { x: x1, y: y1, color, big, label, power, silent });
}

// Area explosion: kills enemies inside radius (used by shots, bombs, player taps)
export function blastArea(B, x, y, { radius = 58, maxKills = 9, color = GOLD, power = 2, big = false, label = '', silent = false } = {}) {
  const hits = [];
  for (const e of B.enemies) {
    if (e.dead) continue;
    const d = Math.hypot(e.x - x, e.y - y);
    if (d <= radius + e.r) hits.push({ e, d });
  }
  hits.sort((a, b) => a.d - b.d);
  const picked = hits.slice(0, maxKills).map((h) => h.e);
  return shatterEnemies(B, picked, { x, y, color, big, label, power, silent });
}

// Full-field screen wipe (MERGE DRIVE, CROSSFIRE BURST, or pre-Boss sweep)
export function wipeWave(B, { color = GOLD, label = 'FULL WIPE', big = true, silent = false } = {}) {
  const all = B.enemies.filter((e) => !e.dead);
  if (!all.length) return 0;
  B.wipes = (B.wipes || 0) + 1;
  const z = waveZone(B);
  const n = shatterEnemies(B, all, { x: z.cx, y: z.cy, color, big, label, power: 99, silent });
  if (!B.calm && !B.silent) {
    B.a.ring(z.cx, z.cy, Math.max(z.w * 0.45, 90), color, 0.55, 6);
  }
  return n;
}

// Per-frame wave motion and non-stop replenishment (PREFILL HOT-wall tempo: zero empty pauses!)
export function updateWaves(B, dt) {
  const now = B.a.t;
  if (B.enemyBlasts.length) B.enemyBlasts = B.enemyBlasts.filter((b) => now - b.born < b.dur);
  if (B.ended || (B.boss && B.boss.active)) return;

  const z = waveZone(B);
  const calm = B.calm;
  for (const e of B.enemies) {
    e.flash = Math.max(0, e.flash - dt * 5);
    e.rot += dt * (e.elite ? 1.4 : 2.6) * (calm ? 0.25 : 1);
    const age = now - e.born;
    // Snappy entrance glide into formation target, then distinct live pattern motion
    let gx = e.tx;
    let gy = e.ty;
    if (age > 0.35 && !calm) {
      const t = age - 0.35;
      if (e.pattern === 'orbit') {
        const ang = Math.atan2(e.ty - z.cy, e.tx - z.cx) + t * 0.9;
        const radX = Math.max(24, Math.abs(e.tx - z.cx) + 18);
        const radY = Math.max(14, Math.min(z.h * 0.38, Math.abs(e.ty - z.cy) + 10));
        gx = z.cx + Math.cos(ang) * Math.min(z.w * 0.42, radX);
        gy = z.cy + Math.sin(ang) * radY;
      } else if (e.pattern === 'zig') {
        gx = z.cx + Math.sin(t * 2.5 + e.ph) * (z.w * 0.42);
        gy = e.ty + Math.cos(t * 5.2 + e.ph) * 10;
      } else if (e.pattern === 'cruise') {
        gx = e.tx + Math.sin(t * 1.9 + e.ph) * 28;
        gy = e.ty + Math.cos(t * 2.4 + e.ph) * 7;
      } else if (e.pattern === 'elite') {
        gx = z.cx + Math.sin(t * 1.1 + e.ph) * (z.w * 0.26);
        gy = z.y0 + z.h * 0.4 + Math.sin(t * 2.2) * 8;
      } else {
        gx = e.tx + Math.sin(t * 1.6 + e.ph) * 16;
        gy = e.ty + Math.sin(t * 2.8 + e.ph) * 5;
      }
    }
    const pull = Math.min(1, dt * (age < 0.45 ? 11 : 6.5));
    e.x += (clamp(gx, z.x0 + 8, z.x1 - 8) - e.x) * pull;
    e.y += (clamp(gy, z.y0 + 8, z.y1 - 8) - e.y) * pull;
  }

  // Never let the enemy zone stay empty: immediately flood in the next wave!
  const minLive = B.L().narrow ? 4 : 5;
  if (B.agents.size > 0 && B.enemies.length <= minLive) {
    B.waveCooldown = Math.max(0, (B.waveCooldown || 0) - dt);
    if (B.waveCooldown <= 0) {
      spawnWave(B, { elite: B.core.heat > 0.5 });
      B.waveCooldown = 0.25;
    }
  } else {
    B.waveCooldown = 0.12;
  }
}

// ── Rendering: diverse enemy silhouettes + blast rings + subtle WAVE banner ──
export function drawWaves(B, g, L, now) {
  if (B.boss && B.boss.active) return;
  const z = waveZone(B);
  const calm = B.calm;

  // Subtle red-hot danger rim on the enemy zone when 1 task remains (LAST TASK)
  if (B.core.heat > 0.35 && !B.ended) {
    g.save();
    const h = B.core.heat;
    const gr = g.createRadialGradient(z.cx, z.cy, 8, z.cx, z.cy, Math.max(z.w * 0.55, 80));
    gr.addColorStop(0, `rgba(255,80,60,${0.12 * h})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(z.x0, z.y0, z.w, z.h);
    g.restore();
  }

  // Expanding shatter rings left by dead enemies
  if (!calm && B.enemyBlasts.length) {
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const b of B.enemyBlasts) {
      const k = clamp((now - b.born) / b.dur, 0, 1);
      const r = Math.max(2, b.r * ease(k));
      g.globalAlpha = (1 - k) * 0.72;
      g.strokeStyle = b.color;
      g.lineWidth = Math.max(1, 3 * (1 - k));
      g.beginPath();
      g.arc(b.x, b.y, r, 0, TAU);
      g.stroke();
      g.fillStyle = '#ffffff';
      g.globalAlpha = (1 - k) * 0.28;
      g.beginPath();
      g.arc(b.x, b.y, Math.max(1, r * 0.45), 0, TAU);
      g.fill();
    }
    g.restore();
  }

  // Draw each enemy with crisp vector silhouette & glowing core
  for (const e of B.enemies) {
    const enter = ease((now - e.born) / 0.22);
    const r = Math.max(2, e.r * (0.4 + enter * 0.6));
    const col = e.flash > 0.2 ? '#ffffff' : e.color;
    g.save();
    g.translate(e.x, e.y);

    if (e.elite) {
      // Elite cruiser pulsing aura
      const aura = g.createRadialGradient(0, 0, 2, 0, 0, r * 1.9);
      aura.addColorStop(0, 'rgba(255,59,92,0.42)');
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = aura;
      g.fillRect(-r * 2, -r * 2, r * 4, r * 4);
      // Armored octagon hull + twin wings
      g.strokeStyle = GOLD;
      g.lineWidth = 2;
      g.fillStyle = '#240b24';
      g.beginPath();
      g.moveTo(0, -r);
      g.lineTo(r * 0.9, -r * 0.45);
      g.lineTo(r * 1.25, 0);
      g.lineTo(r * 0.85, r * 0.6);
      g.lineTo(0, r * 0.95);
      g.lineTo(-r * 0.85, r * 0.6);
      g.lineTo(-r * 1.25, 0);
      g.lineTo(-r * 0.9, -r * 0.45);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = col;
      g.beginPath();
      g.arc(0, 0, r * 0.42, 0, TAU);
      g.fill();
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.arc(0, 0, r * 0.18, 0, TAU);
      g.fill();
    } else if (e.kind === 'tri') {
      // Sharp triangle dart pointing down toward the squad
      g.rotate(Math.sin(e.rot) * 0.18);
      g.fillStyle = '#1b0d2d';
      g.strokeStyle = col;
      g.lineWidth = 1.8;
      g.beginPath();
      g.moveTo(0, r * 1.05);
      g.lineTo(r * 0.92, -r * 0.85);
      g.lineTo(0, -r * 0.35);
      g.lineTo(-r * 0.92, -r * 0.85);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = e.accent;
      g.beginPath();
      g.arc(0, 0, r * 0.25, 0, TAU);
      g.fill();
    } else if (e.kind === 'ring') {
      // Turbo spinning ring interceptor
      g.strokeStyle = col;
      g.lineWidth = 2.2;
      g.beginPath();
      g.arc(0, 0, r * 0.86, 0, TAU);
      g.stroke();
      g.rotate(e.rot);
      g.strokeStyle = e.accent;
      g.lineWidth = 1.4;
      g.beginPath();
      g.arc(0, 0, r * 0.48, 0, Math.PI * 1.2);
      g.stroke();
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.arc(0, 0, r * 0.2, 0, TAU);
      g.fill();
    } else if (e.kind === 'cube') {
      // Tumbling armored cube
      g.rotate(e.rot * 0.65);
      g.fillStyle = '#23121f';
      g.strokeStyle = col;
      g.lineWidth = 1.8;
      g.fillRect(-r * 0.72, -r * 0.72, r * 1.44, r * 1.44);
      g.strokeRect(-r * 0.72, -r * 0.72, r * 1.44, r * 1.44);
      g.fillStyle = e.accent;
      g.fillRect(-r * 0.26, -r * 0.26, r * 0.52, r * 0.52);
    } else if (e.kind === 'hex') {
      // Double-ring hex shield trooper
      g.rotate(e.rot * 0.35);
      g.fillStyle = '#170f2e';
      g.strokeStyle = col;
      g.lineWidth = 1.8;
      g.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU;
        if (i) g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        else g.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = e.accent;
      g.beginPath();
      g.arc(0, 0, r * 0.34, 0, TAU);
      g.fill();
    } else {
      // Zigzag runner: elongated glowing diamond
      g.rotate(Math.cos(e.rot) * 0.25);
      g.fillStyle = '#241c0d';
      g.strokeStyle = col;
      g.lineWidth = 1.8;
      g.beginPath();
      g.moveTo(0, -r * 1.05);
      g.lineTo(r * 0.78, 0);
      g.lineTo(0, r * 1.05);
      g.lineTo(-r * 0.78, 0);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.arc(0, 0, r * 0.22, 0, TAU);
      g.fill();
    }
    g.restore();
  }

  // Brief unobtrusive WAVE N announcement sweeping across the top of the enemy zone
  if (B.waveText && now - B.waveAt < 1.15) {
    const age = now - B.waveAt;
    const alpha = age < 0.2 ? age / 0.2 : clamp((1.15 - age) / 0.4, 0, 1);
    g.save();
    g.globalAlpha = alpha * 0.85;
    g.textAlign = 'center';
    g.font = `${L.narrow ? 12 : 14}px ${FONT_DISPLAY}`;
    g.lineWidth = 4;
    g.lineJoin = 'round';
    g.strokeStyle = '#0b0717';
    const wy = z.y0 + 14;
    g.strokeText(B.waveText, z.cx, wy);
    g.fillStyle = B.core.heat > 0.5 ? C.orange : C.cyan;
    g.fillText(B.waveText, z.cx, wy);
    g.restore();
  }
}
