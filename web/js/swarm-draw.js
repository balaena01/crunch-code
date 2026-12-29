// Drawing the Swarm board (web/js/swarm.js): the GOAL CORE with its armour, scars and gauges, the agents as drones,
// what flies between them (command shots, relays, the kernel's lasers and shields, the gold orbs), the constellation of
// tasks, the checklist with the check command's gauge, and the count-up at the end. It reads the board and changes
// nothing in it; the board's own sizes come from board.L().
import { C, FONT_DISPLAY, FONT_MONO, fmt } from './theme.js';
import { drawIcon } from './icons.js';
import { TAU, clamp, ease, fitText, FONT_BODY, RUSH, RUSH_WINDOW, stepColor, drawGlow } from './arena-common.js';
import { t } from './i18n.js';
import { drawWaves, waveZone } from './swarm-waves.js';

export const HEX_BLUE = '#4fa8ff';
export const GOLD = '#ffd23f';
export const BUFF_LOOK = {
  atk: { label: 'ATK UP', short: '▲ATK', color: C.pink },
  haste: { label: 'HASTE', short: '⚡SPD', color: C.cyan },
  crit: { label: 'CRIT UP', short: '★CRT', color: GOLD },
  sync: { label: 'SYNC', short: '◈SYN', color: C.mint },
  shield: { label: 'SHIELD', short: '⬡SHD', color: HEX_BLUE },
};
// a command's shot: its colour, its shape, and the size of the number it shows when it lands (it changes no HP)
export const CMD_LOOK = {
  test: { color: C.mint, shape: 'diamond', dmg: [24, 36] },
  build: { color: C.orange, shape: 'block', dmg: [18, 28] },
  git: { color: C.pink, shape: 'orb', dmg: [14, 22] },
  lint: { color: C.cyan, shape: 'needle', dmg: [10, 16] },
  read: { color: C.lemon, shape: 'dart', dmg: [6, 10] },
  install: { color: C.grape, shape: 'tri', dmg: [12, 18] },
  run: { color: '#ffffff', shape: 'star', dmg: [10, 20] },
};
export const STATUS_COLOR = { todo: C.dim, claimed: C.lemon, running: C.cyan, blocked: C.orange, done: C.mint, failed: C.red, cancelled: C.dim };
export const ROLE_ICON = { scout: 'search', db: 'disk', fixer: 'hammer', tester: 'flask' };
export const WORKING = new Set(['claimed', 'running', 'working']);

// ── the core's shape: an icosahedron; its armour sits on the 12 corners and the 30 edge middles ──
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
const SLOTS = [...VERTS, ...EDGES.map(([i, j]) => norm([VERTS[i][0] + VERTS[j][0], VERTS[i][1] + VERTS[j][1], VERTS[i][2] + VERTS[j][2]]))];

// turn a point of the core: spin round the upright axis, then lean it towards the viewer
export function rotate(v, spin, tilt = 0.42) {
  const cs = Math.cos(spin);
  const sn = Math.sin(spin);
  const x = v[0] * cs + v[2] * sn;
  const z = -v[0] * sn + v[2] * cs;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  return [x, v[1] * ct - z * st, v[1] * st + z * ct];
}

// a scar a merge leaves on the Final Core: a short crack across its surface, kept in the core's own frame (it turns with it)
export function makeScar(now) {
  let p = norm([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5]);
  if (!Number.isFinite(p[0])) p = [0, 0, 1];
  const up = Math.abs(p[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const t1 = norm([p[1] * up[2] - p[2] * up[1], p[2] * up[0] - p[0] * up[2], p[0] * up[1] - p[1] * up[0]]);
  const t2 = [p[1] * t1[2] - p[2] * t1[1], p[2] * t1[0] - p[0] * t1[2], p[0] * t1[1] - p[1] * t1[0]];
  const pts = [];
  let u = -0.2;
  let v = 0;
  for (let i = 0; i < 6; i++) {
    pts.push(norm([p[0] + t1[0] * u + t2[0] * v, p[1] + t1[1] * u + t2[1] * v, p[2] + t1[2] * u + t2[2] * v]));
    u += 0.08 + Math.random() * 0.05;
    v += (Math.random() - 0.5) * 0.14;
  }
  return { pts, born: now };
}

// a point on a command's path: a curve from the agent to the core, bent sideways by `arc`
export function shotPoint(p, q, arc, k) {
  const mx = (p.x + q.x) / 2;
  const my = (p.y + q.y) / 2;
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const d = Math.hypot(dx, dy) || 1;
  const cx = mx + (-dy / d) * arc;
  const cy = my + (dx / d) * arc;
  const u = 1 - k;
  return { x: u * u * p.x + 2 * u * k * cx + k * k * q.x, y: u * u * p.y + 2 * u * k * cy + k * k * q.y };
}

// a point on a relay between two agents: an arc over them
function relayPoint(p, q, k) {
  const lift = 34 + Math.abs(q.x - p.x) * 0.18;
  const u = 1 - k;
  const cx = (p.x + q.x) / 2;
  const cy = Math.min(p.y, q.y) - lift;
  return { x: u * u * p.x + 2 * u * k * cx + k * k * q.x, y: u * u * p.y + 2 * u * k * cy + k * k * q.y };
}

const hexPath = (g, x, y, r, rot = 0) => {
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = rot + (i / 6) * TAU + Math.PI / 6;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i) g.lineTo(px, py);
    else g.moveTo(px, py);
  }
  g.closePath();
};

const starPath = (g, x, y, r) => {
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU - Math.PI / 2;
    const rr = i % 2 ? r * 0.42 : r;
    if (i) g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    else g.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  g.closePath();
};

// a line of text on a dark box, kept inside the canvas → the box's { x, y, w, h }
function tagBox(g, text, x, y, { color = C.ink, border = null, font = `10px ${FONT_BODY}`, max = 200, W = 1e9, align = 'center', alpha = 1 } = {}) {
  g.font = font;
  const s = fitText(g, text, max);
  const tw = g.measureText(s).width + 10;
  let bx = align === 'center' ? x - tw / 2 : align === 'right' ? x - tw : x;
  bx = clamp(bx, 3, Math.max(3, W - tw - 3));
  g.globalAlpha = alpha * 0.88;
  g.fillStyle = 'rgba(8,5,20,0.92)';
  g.fillRect(Math.round(bx), Math.round(y - 12), Math.round(tw), 16);
  g.globalAlpha = alpha;
  if (border) {
    g.strokeStyle = border;
    g.lineWidth = 1;
    g.strokeRect(Math.round(bx) + 0.5, Math.round(y - 12) + 0.5, Math.round(tw) - 1, 15);
  }
  g.fillStyle = color;
  g.textAlign = 'left';
  g.fillText(s, bx + 5, y);
  g.globalAlpha = 1;
  return { x: bx, y: y - 12, w: tw, h: 16 };
}

export function drawSwarm(B, g) {
  const L = B.L();
  const now = B.a.t;
  g.save();
  // visceral camera punch: sustained shake + zoom-in kick + micro-tilt (strictly off in FX: CALM)
  const cam = B.cam;
  if (!B.calm && cam && (cam.shake > 0.35 || cam.zoom > 0.0015 || Math.abs(cam.rot) > 0.0005)) {
    const ox = (Math.random() - 0.5) * cam.shake * 1.35;
    const oy = (Math.random() - 0.5) * cam.shake * 1.35;
    g.translate(L.w / 2 + ox, L.h / 2 + oy);
    if (cam.zoom > 0.0015) g.scale(1 + cam.zoom, 1 + cam.zoom);
    if (Math.abs(cam.rot) > 0.0005) g.rotate(cam.rot);
    g.translate(-L.w / 2, -L.h / 2);
  }
  g.textBaseline = 'alphabetic';
  drawSpeedBackdrop(B, g, L, now);
  drawTop(B, g, L, now);
  drawStars(B, g, L, now);
  drawList(B, g, L, now);
  drawSearch(B, g, L, now);
  if (B.boss && B.boss.active) drawCore(B, g, L, now);
  else drawWaves(B, g, L, now);
  drawLinks(B, g, L, now);
  drawBeams(B, g, L, now);
  drawCrossfire(B, g, L, now);
  drawFinalBurst(B, g, L, now);
  drawAgents(B, g, L, now);
  B.armory.draw(g);
  drawShields(B, g, L, now);
  drawOrbs(B, g, L, now);
  drawBubbles(B, g, L, now);
  drawRush(B, g, L, now);
  drawChain(B, g, L, now);
  g.restore();
}

// high-speed kinetic streaks behind the battlefield as CHAIN climbs or heavy impacts hit (off in FX: CALM)
function drawSpeedBackdrop(B, g, L, now) {
  if (B.calm || B.ended) return;
  const ch = B.chain ? B.chain.n : 0;
  const shake = B.cam ? B.cam.shake : 0;
  if (ch < 6 && shake < 8) return;
  const intensity = clamp(ch / 50 + shake / 30, 0.2, 1);
  const count = Math.round(6 + intensity * 12);
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.strokeStyle = ch >= 32 ? GOLD : C.cyan;
  g.lineWidth = 1.2;
  g.globalAlpha = 0.08 + intensity * 0.14;
  g.beginPath();
  for (let i = 0; i < count; i++) {
    const x = ((i * 137.5 + 29) % L.w);
    const len = 22 + ((i * 31) % 44) * intensity;
    const y = L.h - ((now * (260 + (i % 5) * 85) + i * 91) % (L.h + len));
    g.moveTo(x, y);
    g.lineTo(x, y + len);
  }
  g.stroke();
  g.restore();
}

// overlays drawn after arena.js paints particles, rings and floating pops: banners, worker cut-in, finale tally
export function drawSwarmTop(B, g) {
  const L = B.L();
  const now = B.a.t;
  g.save();
  g.textBaseline = 'alphabetic';
  drawBanners(B, g, L, now);
  drawCutin(B, g, L, now);
  drawFinale(B, g, L, now);
  g.restore();
}

// ── the top line: the goal, the kernel's count, honest task progress, and SYNERGY ──
function drawTop(B, g, L, now) {
  const won = B.finale && B.finale.kind === 'win' && B.finale.out;
  g.textAlign = 'left';
  g.font = `11px ${FONT_DISPLAY}`;
  g.fillStyle = won ? C.mint : C.dim;
  g.fillText(won ? 'GOAL CLEAR' : 'SHARED GOAL', 8, 13);
  g.font = `${L.narrow ? 11 : 12}px ${FONT_BODY}`;
  g.fillStyle = won ? C.mint : C.ink;
  g.fillText(fitText(g, B.goal, L.w * 0.54), 8, 28);
  g.textAlign = 'right';
  g.font = `11px ${FONT_MONO}`;
  g.fillStyle = C.mint;
  g.fillText(`KERNEL ✓${B.moves}${B.refused ? ` ✗${B.refused}` : ''}`, L.w - 8, 13);
  // Line 2 right (stays above .swarm-stop at top: 40px): honest task count + SYNERGY badge
  const total = B.tasks.size;
  const done = B.doneCount();
  const open = B.openCount();
  const S = B.synergy;
  let rx = L.w - 8;
  if (S.n >= 2 && !B.ended) {
    const left = 1 - (now - S.at) / 60;
    const m = Math.min(4, S.n);
    g.font = `${L.narrow ? 11 : 12}px ${FONT_DISPLAY}`;
    g.fillStyle = C.lemon;
    const synTxt = `SYN ×${m}`;
    g.fillText(synTxt, rx, 28);
    const sw = g.measureText(synTxt).width;
    g.fillStyle = 'rgba(255,225,79,0.25)';
    g.fillRect(rx - sw, 31, sw, 2);
    g.fillStyle = C.lemon;
    g.fillRect(rx - sw, 31, sw * clamp(left, 0, 1), 2);
    rx -= sw + 8;
  }
  if (total > 0 && !B.ended) {
    const hot = open === 1 && total >= 2;
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = B.verifying ? C.lemon : hot ? C.orange : C.ink;
    const tLabel = B.verifying ? `VERIFY ${done}/${total}` : hot ? `LAST! ${done}/${total}` : `TASKS ${done}/${total}`;
    g.fillText(tLabel, rx, 28);
  }
}

// ── the Final Boss GOAL CORE (descends right before the goal finale, then shatters in one FINAL BURST!!) ──
function drawCore(B, g, L, now) {
  const P = L.core;
  const K = B.core;
  const R = P.R;
  const boss = B.boss;
  if (K.dead) {
    // the goal is reached: the place where the Final Core shattered, a fading mint ring
    const age = now - K.deadAt;
    g.save();
    g.globalAlpha = clamp(1 - age / 3, 0.25, 1);
    g.strokeStyle = C.mint;
    g.lineWidth = 2;
    g.setLineDash([3, 5]);
    g.beginPath();
    g.arc(P.x, P.y, Math.max(1, R * (0.9 + Math.min(1, age) * 0.2)), 0, TAU);
    g.stroke();
    g.setLineDash([]);
    g.textAlign = 'center';
    g.font = `${L.narrow ? 13 : 15}px ${FONT_DISPLAY}`;
    g.fillStyle = C.mint;
    g.fillText('GOAL CLEAR', P.x, P.y + 5);
    g.restore();
    return;
  }
  const calm = B.calm;
  const dying = !!(boss && boss.phase === 'dying');
  const prog = dying ? clamp(boss.dyingProg || 0, 0, 1) : 0;
  const heat = Math.max(0.75, K.heat, dying ? 1 : 0);
  const jitterX = !calm ? Math.sin(now * (dying ? 95 : 54)) * (dying ? 3 + prog * 8.5 : 2.2) : 0;
  const jitterY = !calm && dying ? Math.cos(now * 83) * (2.5 + prog * 7) : 0;
  const cx = P.x + K.kx + jitterX;
  const cy = (boss && boss.active ? boss.y : P.y) + jitterY;
  if (cy < -R * 2.2) return;
  const hue = dying ? (now * 240) % 45 : (340 + heat * 25) % 360;
  const bodyAlpha = dying ? clamp(1 - prog * 0.82, 0.14, 1) : 1;
  const scale = dying ? 1 + prog * 0.24 : 1;
  const flashWave = dying && !calm ? (Math.sin(now * 58) > 0 ? 1 : 0.35) : K.flash;
  g.save();
  g.globalAlpha = bodyAlpha;
  // dramatic crimson-gold boss aura (flares incandescent during 1.1s collapse)
  const auraR = R * (dying ? 2.4 + prog * 1.1 : 2.1);
  const glow = g.createRadialGradient(cx, cy, Math.max(1, R * 0.3), cx, cy, Math.max(2, auraR));
  glow.addColorStop(0, dying ? `rgba(255,${Math.round(210 - prog * 90)},${Math.round(90 + prog * 165)},${0.55 + prog * 0.35})` : `hsla(${hue}, 100%, 60%, ${0.38 + (calm ? 0 : Math.sin(now * 9) * 0.08)})`);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = glow;
  g.fillRect(cx - auraR, cy - auraR, auraR * 2, auraR * 2);
  const V = VERTS.map((v) => rotate(v, K.spin));
  const faces = FACES.map((f) => ({ f, z: (V[f[0]][2] + V[f[1]][2] + V[f[2]][2]) / 3 })).filter((x) => x.z > 0).sort((a, b) => a.z - b.z);
  for (const { f, z } of faces) {
    const lit = clamp(0.25 + z * 0.75, 0, 1);
    // During dying collapse, faces fracture and pull radially outward as glowing energy leaks out
    const mx = (V[f[0]][0] + V[f[1]][0] + V[f[2]][0]) / 3;
    const my = (V[f[0]][1] + V[f[1]][1] + V[f[2]][1]) / 3;
    const split = dying ? prog * prog * R * 0.55 : 0;
    const ox = mx * split;
    const oy = my * split;
    const rad = R * scale;
    g.beginPath();
    g.moveTo(cx + ox + V[f[0]][0] * rad, cy + oy + V[f[0]][1] * rad);
    g.lineTo(cx + ox + V[f[1]][0] * rad, cy + oy + V[f[1]][1] * rad);
    g.lineTo(cx + ox + V[f[2]][0] * rad, cy + oy + V[f[2]][1] * rad);
    g.closePath();
    g.fillStyle = `hsl(${hue}, ${dying ? 95 : 78}%, ${Math.min(96, Math.round(12 + lit * 26 + flashWave * 48 + prog * 24))}%)`;
    g.fill();
    g.strokeStyle = dying ? `rgba(255,245,210,${0.75 + prog * 0.25})` : `hsla(${hue}, 100%, ${74 + K.flash * 20}%, ${0.42 + lit * 0.58})`;
    g.lineWidth = dying ? 2.2 : 1.4;
    g.stroke();
  }
  g.save();
  g.globalCompositeOperation = 'lighter';
  const eyeR = R * (dying ? 0.65 + prog * 0.65 : 0.58);
  const eye = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(1, eyeR));
  eye.addColorStop(0, dying ? `rgba(255,255,255,${0.75 + prog * 0.25})` : `hsla(${hue}, 100%, 78%, 0.65)`);
  eye.addColorStop(0.5, dying ? `rgba(255,190,70,${0.55 + prog * 0.3})` : `hsla(${hue}, 100%, 60%, 0.2)`);
  eye.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = eye;
  g.beginPath();
  g.arc(cx, cy, Math.max(1, eyeR), 0, TAU);
  g.fill();
  g.restore();
  // merge & collapse fracture scars glowing white-hot as the boss breaks apart
  for (const s of K.scars) {
    const pts = s.pts.map((v) => rotate(v, K.spin));
    const z = pts.reduce((a, v) => a + v[2], 0) / pts.length;
    if (z <= 0.05) continue;
    const rad = R * scale;
    g.beginPath();
    pts.forEach((v, i) => (i ? g.lineTo(cx + v[0] * rad, cy + v[1] * rad) : g.moveTo(cx + v[0] * rad, cy + v[1] * rad)));
    g.lineCap = 'round';
    if (dying) {
      g.strokeStyle = '#ffffff';
      g.lineWidth = 3.2 + prog * 2.5;
      g.stroke();
      g.strokeStyle = GOLD;
      g.lineWidth = 1.6;
      g.stroke();
    } else {
      g.strokeStyle = `rgba(20,4,16,${0.6 + z * 0.4})`;
      g.lineWidth = 2.2;
      g.stroke();
      g.strokeStyle = `hsla(${hue}, 100%, 72%, ${0.4 + z * 0.5})`;
      g.lineWidth = 0.9;
      g.stroke();
    }
  }
  // boss nameplate
  g.textAlign = 'center';
  g.font = `10px ${FONT_DISPLAY}`;
  g.fillStyle = dying ? GOLD : boss && boss.retreat ? C.orange : C.red;
  g.fillText(dying ? 'CRITICAL COLLAPSE!!' : boss && boss.retreat ? 'CORE RETREATING' : 'FINAL CORE', cx, cy + R * scale + 13);
  g.restore();
}

// ── the constellation: every task as a star, its waits as lines ──
function drawStars(B, g, L, now) {
  if (!B.tasks.size) return;
  const posMap = new Map();
  for (const T of B.tasks.values()) posMap.set(T.id, B.starPos(T));
  for (const T of B.tasks.values()) {
    const p = posMap.get(T.id);
    for (const d of T.deps) {
      const D = B.tasks.get(d.on);
      if (!D) continue;
      const q = posMap.get(D.id);
      g.strokeStyle = d.kind === 'art' ? C.lemon : D.status === 'done' ? 'rgba(79,255,176,0.55)' : 'rgba(143,132,184,0.6)';
      g.setLineDash(d.kind === 'art' ? [3, 3] : []);
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(q.x, q.y);
      g.lineTo(p.x, p.y);
      g.stroke();
    }
  }
  g.setLineDash([]);
  const r0 = L.narrow ? 4.5 : 5.5;
  for (const T of B.tasks.values()) {
    const p = posMap.get(T.id);
    const age = T.born < 0 ? 9 : now - T.born;
    const grow = ease(age / 0.35);
    const col = T.check ? C.orange : STATUS_COLOR[T.status] || C.dim;
    // a star being born: a ring and rays
    if (age < 0.7 && !B.calm) {
      g.strokeStyle = C.lemon;
      g.globalAlpha = 1 - age / 0.7;
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(p.x, p.y, Math.max(1, 4 + age * 30), 0, TAU);
      g.stroke();
      g.globalAlpha = 1;
    }
    const pulse = T.status === 'running' && !B.calm ? 1 + Math.sin(now * 6 + T.slot) * 0.18 : 1;
    const r = Math.max(0.5, r0 * grow * pulse);
    starPath(g, p.x, p.y, r * 1.5);
    if (T.status === 'todo' || T.status === 'blocked') {
      g.strokeStyle = col;
      g.lineWidth = 1.2;
      g.stroke();
    } else {
      g.fillStyle = col;
      g.fill();
    }
    if (T.merged) {
      g.strokeStyle = C.lemon;
      g.lineWidth = 1.2;
      g.beginPath();
      g.arc(p.x, p.y, r + 4, 0, TAU);
      g.stroke();
    }
    if (T.mark > 0) {
      g.globalAlpha = T.mark;
      g.fillStyle = C.mint;
      g.font = `10px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      g.fillText('✓', p.x + r + 5, p.y - r);
      g.globalAlpha = 1;
    }
    if (T.flash > 0) {
      g.strokeStyle = '#ffffff';
      g.globalAlpha = T.flash;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(p.x, p.y, r + 2 + (1 - T.flash) * 10, 0, TAU);
      g.stroke();
      g.globalAlpha = 1;
    }
    g.textAlign = 'center';
    g.font = `9px ${FONT_MONO}`;
    g.fillStyle = T.status === 'failed' ? C.red : C.ink;
    g.fillText(`t${T.id}`, p.x, p.y - r - 5);
  }
}

// the checklist's rows (shared by the list and the searchlight) → { rows: [{ y, h }], gauge: { y, h } | null, compact }
function listGeom(B, L) {
  const P = L.list;
  if (!P) return null;
  const n = B.criteria.length;
  const gaugeH = B.check || B.checkCmd ? 13 : 0;
  const top = P.y0 + 15;
  const bottom = P.y1 - gaugeH - 3;
  const rowH = n ? Math.min(13, (bottom - top) / n) : 0;
  const compact = n > 0 && rowH < 8.5;
  const rows = compact ? [] : B.criteria.map((_, i) => ({ y: top + i * rowH, h: rowH }));
  return { rows, compact, top, rowH, gauge: gaugeH ? { y: P.y1 - gaugeH, h: gaugeH } : null };
}

// ── the goal's checklist and the check command's gauge ──
function drawList(B, g, L, now) {
  const P = L.list;
  if (!P) return;
  const G = listGeom(B, L);
  const w = P.x1 - P.x0;
  g.fillStyle = 'rgba(10,6,24,0.6)';
  g.fillRect(P.x0, P.y0, w, P.y1 - P.y0);
  g.strokeStyle = C.line;
  g.lineWidth = 1;
  g.strokeRect(P.x0 + 0.5, P.y0 + 0.5, w - 1, P.y1 - P.y0 - 1);
  const V = B.verdicts;
  const n = B.criteria.length;
  const met = V ? V.filter((v) => v === 'met').length : 0;
  g.textAlign = 'left';
  g.font = `9px ${FONT_DISPLAY}`;
  g.fillStyle = V ? (met === n ? C.mint : C.orange) : B.verifying ? C.lemon : C.dim;
  g.fillText(V ? `GOAL ✓ ${met}/${n}` : B.verifying ? 'VERIFYING' : n ? `CHECKLIST ${n}` : 'CHECK', P.x0 + 5, P.y0 + 11);
  const scan = B.verifying && !B.ended && n ? Math.floor((now - B.verifyAt) / 0.55) % n : -1;
  if (G.compact) {
    for (let i = 0; i < n; i++) {
      const x = P.x0 + 6 + i * 11;
      if (x + 8 > P.x1) break;
      const v = V ? V[i] : null;
      g.fillStyle = v === 'met' ? C.mint : v ? C.orange : i === scan ? C.lemon : 'rgba(143,132,184,0.5)';
      g.fillRect(x, G.top + 2, 8, 8);
    }
  } else {
    G.rows.forEach((r, i) => {
      const v = V ? V[i] : null;
      if (i === scan) {
        g.fillStyle = 'rgba(255,225,79,0.18)';
        g.fillRect(P.x0 + 2, r.y, w - 4, r.h);
      }
      const fs = Math.max(8, Math.min(10, Math.floor(r.h - 1)));
      g.font = `${fs}px ${FONT_DISPLAY}`;
      g.fillStyle = v === 'met' ? C.mint : v ? C.orange : i === scan ? C.lemon : C.dim;
      g.fillText(v === 'met' ? '✓' : v ? '△' : '□', P.x0 + 5, r.y + r.h - 2);
      g.font = `${fs}px ${FONT_BODY}`;
      g.fillStyle = v === 'met' ? C.mint : C.ink;
      g.fillText(fitText(g, B.criteria[i], w - 22), P.x0 + 16, r.y + r.h - 2);
    });
  }
  // the check command: a gauge that moves while it runs
  if (G.gauge) {
    const ck = B.check || { state: 'idle', command: B.checkCmd };
    const y = G.gauge.y;
    const bx = P.x0 + 4;
    const bw = w - 8;
    const col = { running: C.cyan, passed: C.mint, failed: C.red }[ck.state] || C.dim;
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(bx, y, bw, 11);
    if (ck.state === 'running') {
      g.save();
      g.beginPath();
      g.rect(bx, y, bw, 11);
      g.clip();
      g.fillStyle = 'rgba(79,216,255,0.35)';
      const off = B.calm ? 0 : (now * 40) % 16;
      g.beginPath();
      for (let x = bx - 16 + off; x < bx + bw; x += 16) {
        g.moveTo(x, y + 11);
        g.lineTo(x + 8, y);
        g.lineTo(x + 14, y);
        g.lineTo(x + 6, y + 11);
        g.closePath();
      }
      g.fill();
      g.restore();
      g.globalAlpha = B.calm ? 0.8 : 0.55 + Math.sin(now * 7) * 0.3;
      g.strokeStyle = C.cyan;
      g.strokeRect(bx + 0.5, y + 0.5, bw - 1, 10);
      g.globalAlpha = 1;
    } else if (ck.state === 'passed' || ck.state === 'failed') {
      g.fillStyle = col;
      g.globalAlpha = 0.45;
      g.fillRect(bx, y, bw, 11);
      g.globalAlpha = 1;
    }
    g.font = `9px ${FONT_MONO}`;
    g.fillStyle = ck.state === 'idle' ? C.dim : '#ffffff';
    const mark = { running: '▶', passed: '✓', failed: '✗' }[ck.state] || '·';
    const fix = B.fixRounds ? ` · FIX ${B.fixRounds}` : '';
    g.fillText(fitText(g, `${mark} ${ck.command || 'CHECK'}${fix}`, bw - 6), bx + 3, y + 9);
  }
}

// the goal check: a beam from the core sweeps the checklist row by row (the stars when there is no checklist)
function drawSearch(B, g, L, now) {
  if (!B.verifying || B.ended || B.calm) return;
  const P = L.core;
  const G = listGeom(B, L);
  let x0;
  let x1;
  let y0;
  let y1;
  if (G && G.rows.length) {
    const i = Math.floor((now - B.verifyAt) / 0.55) % G.rows.length;
    const r = G.rows[i];
    [x0, x1, y0, y1] = [L.list.x0, L.list.x1, r.y, r.y + r.h];
  } else if (B.tasks.size) {
    const list = [...B.tasks.values()];
    const T = list[Math.floor((now - B.verifyAt) / 0.4) % list.length];
    const p = B.starPos(T);
    [x0, x1, y0, y1] = [p.x - 10, p.x + 10, p.y - 8, p.y + 8];
  } else return;
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.fillStyle = 'rgba(255,225,79,0.07)';
  g.beginPath();
  g.moveTo(P.x - 4, P.y + P.R * 0.7);
  g.lineTo(P.x + 4, P.y + P.R * 0.7);
  g.lineTo(x1, y1);
  g.lineTo(x0, y0);
  g.closePath();
  g.fill();
  g.restore();
}

// ── what flies: the kernel's lasers, the relays, the commands' shots ──
function drawLinks(B, g, L, now) {
  const P = L.core;
  g.save();
  g.lineCap = 'round';
  for (const l of B.lasers) {
    const age = now - l.born;
    const A = B.agents.get(l.agent);
    if (!A) continue;
    const p = B.agentPos(A);
    let q;
    let col = C.mint;
    let life = 0.5;
    if (l.kind === 'merge') {
      q = { x: P.x, y: P.y };
      col = C.lemon;
      life = 0.45;
    } else if (l.kind === 'cheer') {
      q = p;
      col = GOLD;
      life = 0.6;
    } else {
      const T = l.task != null ? B.tasks.get(l.task) : null;
      if (!T) continue;
      q = B.starPos(T);
    }
    if (age > life) continue;
    const from = l.kind === 'cheer' ? { x: l.x, y: l.y } : { x: p.x, y: p.y };
    g.globalAlpha = 1 - age / life;
    g.strokeStyle = col;
    g.lineWidth = l.kind === 'merge' ? 6 : 1.5;
    g.beginPath();
    g.moveTo(from.x, from.y);
    g.lineTo(q.x, q.y);
    g.stroke();
    if (l.kind === 'merge' || l.kind === 'cheer') {
      g.strokeStyle = '#ffffff';
      g.lineWidth = l.kind === 'merge' ? 2 : 0.8;
      g.stroke();
    }
  }
  g.globalAlpha = 1;
  // relays: a glowing orb over an arc from one agent to the next
  for (const r of B.relays) {
    const k = (now - r.born) / r.dur;
    if (k < 0 || k > 1) continue;
    const A = B.agents.get(r.from);
    const Bq = B.agents.get(r.to);
    if (!A || !Bq) continue;
    const p = B.agentPos(A);
    const q = B.agentPos(Bq);
    g.setLineDash([3, 4]);
    g.strokeStyle = 'rgba(255,225,79,0.35)';
    g.lineWidth = 1;
    g.beginPath();
    for (let i = 0; i <= 16; i++) {
      const s = relayPoint(p, q, i / 16);
      if (i) g.lineTo(s.x, s.y);
      else g.moveTo(s.x, s.y);
    }
    g.stroke();
    g.setLineDash([]);
    const e = ease(k);
    for (let i = 3; i >= 0; i--) {
      const s = relayPoint(p, q, Math.max(0, e - i * 0.04));
      g.globalAlpha = 1 - i * 0.22;
      g.fillStyle = i ? 'rgba(255,225,79,0.7)' : '#fff8c8';
      g.beginPath();
      g.arc(s.x, s.y, Math.max(0.5, (r.mult >= 2 ? 6 : 5) - i), 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;
  }
  // mutual worker buff beams: glowing energy arcs + traveling light beads between teammates
  for (const bb of B.buffBeams || []) {
    const k = (now - bb.born) / bb.dur;
    if (k < 0 || k > 1) continue;
    const From = B.agents.get(bb.from);
    const To = B.agents.get(bb.to);
    if (!From || !To) continue;
    const look = BUFF_LOOK[bb.kind] || BUFF_LOOK.atk;
    const p = B.agentPos(From);
    const q = B.agentPos(To);
    const fade = k > 0.7 ? (1 - k) / 0.3 : 1;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = look.color;
    g.globalAlpha = 0.55 * fade;
    g.lineWidth = 4;
    g.beginPath();
    for (let i = 0; i <= 14; i++) {
      const s = relayPoint(p, q, i / 14);
      if (i) g.lineTo(s.x, s.y);
      else g.moveTo(s.x, s.y);
    }
    g.stroke();
    g.strokeStyle = '#ffffff';
    g.globalAlpha = 0.75 * fade;
    g.lineWidth = 1.4;
    g.stroke();
    // three fast light pulses zipping from giver to receiver
    for (let b = 0; b < 3; b++) {
      const bk = clamp(k * 1.45 - b * 0.14, 0, 1);
      if (bk <= 0 || bk >= 1) continue;
      const pt = relayPoint(p, q, ease(bk));
      g.fillStyle = b === 0 ? '#ffffff' : look.color;
      g.globalAlpha = (1 - b * 0.25) * fade;
      g.beginPath();
      g.arc(pt.x, pt.y, 4.5 - b, 0, TAU);
      g.fill();
    }
    g.restore();
  }
  // command shots & autonomous worker fire
  for (const s of B.shots) {
    if (s.landed || now < s.born) continue;
    const A = B.agents.get(s.agent);
    if (!A) continue;
    const look = CMD_LOOK[s.kind] || CMD_LOOK.run;
    const col = s.auto && !s.heavy ? (s.buffed ? GOLD : s.color || A.color) : look.color;
    const p = B.agentPos(A);
    const q = { x: s.x1 != null ? s.x1 : P.x + (s.tx || 0), y: s.y1 != null ? s.y1 : P.y + (s.ty || 0) };
    const k = clamp((now - s.born) / s.dur, 0, s.ok ? 1 : 0.7);
    const at = shotPoint(p, q, s.arc, k);
    const back = shotPoint(p, q, s.arc, Math.max(0, k - (s.heavy ? 0.14 : 0.1)));
    const ang = Math.atan2(at.y - back.y, at.x - back.x);
    g.strokeStyle = col;
    g.globalAlpha = s.heavy || s.buffed ? 0.7 : 0.48;
    g.lineWidth = s.heavy ? 4 : s.buffed ? 3 : 2;
    g.beginPath();
    g.moveTo(back.x, back.y);
    g.lineTo(at.x, at.y);
    g.stroke();
    if (s.heavy || s.buffed) {
      g.strokeStyle = '#ffffff';
      g.globalAlpha = 0.65;
      g.lineWidth = 1.2;
      g.stroke();
    }
    g.globalAlpha = 1;
    g.fillStyle = col;
    g.save();
    g.translate(at.x, at.y);
    g.rotate(look.shape === 'block' ? now * 9 : ang);
    const sc = s.heavy ? 1.35 : s.buffed ? 1.15 : 0.95;
    g.scale(sc, sc);
    switch (look.shape) {
      case 'diamond':
        g.beginPath();
        g.moveTo(6, 0);
        g.lineTo(0, 3.5);
        g.lineTo(-6, 0);
        g.lineTo(0, -3.5);
        g.closePath();
        g.fill();
        break;
      case 'block':
        g.fillRect(-3.5, -3.5, 7, 7);
        break;
      case 'orb':
        g.beginPath();
        g.arc(0, 0, 3.5, 0, TAU);
        g.fill();
        g.strokeStyle = look.color;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(-3, 0);
        g.lineTo(-8, -3);
        g.moveTo(-3, 0);
        g.lineTo(-8, 3);
        g.stroke();
        break;
      case 'needle':
        g.fillRect(-7, -1, 12, 2);
        break;
      case 'dart':
      case 'tri':
        g.beginPath();
        g.moveTo(5, 0);
        g.lineTo(-4, look.shape === 'dart' ? 2.5 : 4);
        g.lineTo(-4, look.shape === 'dart' ? -2.5 : -4);
        g.closePath();
        g.fill();
        break;
      default:
        starPath(g, 0, 0, 5);
        g.fill();
    }
    g.restore();
  }
  g.restore();
}

// ── flashy combat lasers & real-event SUPER-LASERS from workers into the GOAL CORE ──
function drawBeams(B, g, L, now) {
  if (!B.beams || !B.beams.length) return;
  const P = L.core;
  g.save();
  g.lineCap = 'round';
  g.globalCompositeOperation = 'lighter';
  for (const b of B.beams) {
    const age = now - b.born;
    if (age < 0 || age > b.dur) continue;
    const A = B.agents.get(b.agent);
    if (!A) continue;
    const k = age / b.dur;
    const fade = clamp(1 - k * k, 0, 1);
    const pulse = B.calm ? 1 : 0.85 + Math.sin(now * 58 + A.i) * 0.18;
    const w = b.width * (1 - k * 0.6) * pulse;
    const p = B.agentPos(A);
    const x0 = p.x;
    const y0 = p.y - L.ag.s * 0.4;
    const x1 = b.x1 != null ? b.x1 : P.x + B.core.kx + (b.tx || 0);
    const y1 = b.y1 != null ? b.y1 : P.y + (b.ty || 0);
    // outer neon glow
    g.strokeStyle = b.color;
    g.globalAlpha = (b.superBeam ? 0.52 : 0.36) * fade;
    g.lineWidth = Math.max(2, w * 2.1);
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
    // main beam body
    g.globalAlpha = 0.88 * fade;
    g.lineWidth = Math.max(1.5, w);
    g.stroke();
    // blazing white core
    g.strokeStyle = '#ffffff';
    g.globalAlpha = 0.95 * fade;
    g.lineWidth = Math.max(1, w * 0.42);
    g.stroke();
    // muzzle flash & core impact flare
    const mr = (b.superBeam ? 16 : 7) * fade;
    const ir = (b.superBeam ? 28 : 12) * fade;
    g.fillStyle = '#ffffff';
    g.globalAlpha = 0.9 * fade;
    g.beginPath();
    g.arc(x0, y0, Math.max(1, mr * 0.55), 0, TAU);
    g.arc(x1, y1, Math.max(1, ir * 0.55), 0, TAU);
    g.fill();
    g.fillStyle = b.color;
    g.globalAlpha = 0.45 * fade;
    g.beginPath();
    g.arc(x1, y1, Math.max(2, ir), 0, TAU);
    g.fill();
    // super-laser energy rings racing up the beam toward the core
    if (b.superBeam && !B.calm) {
      g.strokeStyle = '#ffffff';
      g.lineWidth = 2;
      for (let r = 0; r < 3; r++) {
        const rk = clamp(k * 1.6 - r * 0.22, 0, 1);
        if (rk <= 0 || rk >= 1) continue;
        const rx = x0 + (x1 - x0) * rk;
        const ry = y0 + (y1 - y0) * rk;
        g.globalAlpha = (1 - rk) * 0.85 * fade;
        g.beginPath();
        g.arc(rx, ry, Math.max(3, w * 0.85), 0, TAU);
        g.stroke();
      }
    }
  }
  g.restore();
}

// ── team CROSSFIRE BURST: formation tether + sweeping multi-color laser web vaporizing the enemy field ──
function drawCrossfire(B, g, L, now) {
  const cf = B.crossfire;
  if (!cf) return;
  const age = now - cf.born;
  if (age < 0 || age > cf.dur) return;
  const z = waveZone(B);
  const pts = [];
  for (const id of cf.agents) {
    const A = B.agents.get(id);
    if (A) pts.push({ A, ...B.agentPos(A) });
  }
  if (pts.length < 2) return;
  const fade = age > cf.dur - 0.25 ? clamp((cf.dur - age) / 0.25, 0, 1) : 1;
  g.save();
  g.globalCompositeOperation = 'lighter';
  // formation tether connecting all participating workers
  g.strokeStyle = GOLD;
  g.globalAlpha = 0.65 * fade;
  g.lineWidth = 2.5;
  g.beginPath();
  pts.forEach((pt, i) => (i ? g.lineTo(pt.x, pt.y) : g.moveTo(pt.x, pt.y)));
  if (pts.length > 2) g.closePath();
  g.stroke();
  // criss-cross sweeping laser web across the enemy wave zone (after 0.16s charge-up)
  if (age >= 0.16) {
    const bk = clamp((age - 0.16) / (cf.dur - 0.16), 0, 1);
    const pulse = B.calm ? 1 : 0.85 + Math.sin(now * 42) * 0.2;
    const beamW = (1 - bk * 0.55) * (L.narrow ? 7 : 10) * pulse;
    pts.forEach((pt, idx) => {
      // each agent sweeps across opposite flank through center to form a dense X-web over the enemy zone
      const sweep = (idx / Math.max(1, pts.length - 1) - 0.5) * z.w * 0.55 * (1 - bk * 0.7);
      const tx = z.cx - sweep;
      const ty = z.cy + (idx % 2 ? -1 : 1) * z.h * 0.22;
      g.strokeStyle = pt.A.color;
      g.globalAlpha = 0.55 * fade;
      g.lineWidth = Math.max(2, beamW * 1.6);
      g.beginPath();
      g.moveTo(pt.x, pt.y);
      g.lineTo(tx, ty);
      g.stroke();
      g.strokeStyle = '#ffffff';
      g.globalAlpha = 0.9 * fade;
      g.lineWidth = Math.max(1, beamW * 0.45);
      g.stroke();
    });
    // central convergence flare across the wiped enemy zone
    const fr = Math.min(z.w * 0.35, 86) * (0.9 + (1 - bk) * 0.6);
    const cg = g.createRadialGradient(z.cx, z.cy, 2, z.cx, z.cy, Math.max(4, fr));
    cg.addColorStop(0, `rgba(255,255,255,${0.85 * fade})`);
    cg.addColorStop(0.45, `rgba(255,210,63,${0.45 * fade})`);
    cg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = cg;
    g.beginPath();
    g.arc(z.cx, z.cy, Math.max(4, fr), 0, TAU);
    g.fill();
  }
  g.restore();
}

// ── FINAL BURST!!: all agents charge energy into the descended Final Core, then obliterate it in one hyper-beam ──
function drawFinalBurst(B, g, L, now) {
  const boss = B.boss;
  if (!boss || !boss.active) return;
  const P = L.core;
  const agents = [...B.agents.values()];
  if (!agents.length) return;
  const pts = agents.map((A) => ({ A, ...B.agentPos(A) }));
  const cx = P.x + B.core.kx;
  const cy = boss.landed ? P.y : boss.y;

  // Phase 1: Charge-up golden energy convergence from all agents into center emitter
  if (boss.phase === 'charge') {
    const k = clamp((now - boss.landAt) / Math.max(0.1, boss.fireAt - boss.landAt), 0, 1);
    const emitX = P.x;
    const emitY = L.ag.y - L.ag.s * 1.5;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const pt of pts) {
      g.strokeStyle = pt.A.color;
      g.globalAlpha = 0.5 + k * 0.45;
      g.lineWidth = 2 + k * 4;
      g.beginPath();
      g.moveTo(pt.x, pt.y);
      g.lineTo(emitX, emitY);
      g.stroke();
      g.strokeStyle = '#ffffff';
      g.lineWidth = 1 + k * 1.5;
      g.stroke();
    }
    const orbR = Math.max(6, (10 + k * 24) * (B.calm ? 1 : 0.9 + Math.sin(now * 45) * 0.14));
    const og = g.createRadialGradient(emitX, emitY, 1, emitX, emitY, orbR * 2.2);
    og.addColorStop(0, '#ffffff');
    og.addColorStop(0.4, GOLD);
    og.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = og;
    g.beginPath();
    g.arc(emitX, emitY, orbR * 2.2, 0, TAU);
    g.fill();
    g.restore();
    return;
  }

  // Phase 2: One-shot colossal FINAL BURST!! hyper-beam slamming into the Final Core
  const age = now - boss.burstAt;
  if (boss.fired && age >= 0 && age < 0.7) {
    const fade = clamp(1 - age / 0.7, 0, 1);
    const emitX = P.x;
    const emitY = L.ag.y - L.ag.s * 1.4;
    const w = (L.narrow ? 28 : 44) * (0.4 + fade * 0.8);
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    // Every agent's beam pours into the emitter + straight into the Final Core
    for (const pt of pts) {
      g.strokeStyle = pt.A.color;
      g.globalAlpha = 0.65 * fade;
      g.lineWidth = Math.max(2, 7 * fade);
      g.beginPath();
      g.moveTo(pt.x, pt.y);
      g.lineTo(cx, cy);
      g.stroke();
    }
    // Giant main hyper-beam column
    g.strokeStyle = boss.kind === 'win' ? GOLD : C.orange;
    g.globalAlpha = 0.65 * fade;
    g.lineWidth = w * 1.65;
    g.beginPath();
    g.moveTo(emitX, emitY);
    g.lineTo(cx, cy);
    g.stroke();
    g.strokeStyle = C.cyan;
    g.globalAlpha = 0.85 * fade;
    g.lineWidth = w;
    g.stroke();
    g.strokeStyle = '#ffffff';
    g.globalAlpha = 0.98 * fade;
    g.lineWidth = w * 0.48;
    g.stroke();
    g.restore();
  }

  // Phase 3: Arcade chained fireballs & finale supernova flash during the 1.1s boss collapse
  if (boss.booms && boss.booms.length) {
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const bm of boss.booms) {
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
      if (!B.calm) {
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

// ── the agents as drones, drawn back to front ──
function drawAgents(B, g, L, now) {
  const calm = B.calm;
  const compact = !!L.ag.compact;
  const twoRow = !!L.ag.twoRow;
  const dense = (L.ag.rows || 1) > 2;
  // back row first, then front row (painter's depth order)
  const ordered = [...B.agents.values()].map((A) => ({ A, p: B.agentPos(A) })).sort((a, b) => a.p.y - b.p.y);
  for (const { A, p } of ordered) {
    const s = L.ag.s * (p.scale || 1);
    const working = WORKING.has(A.state);
    const held = A.cond === 'held' || !!A.held;
    const bob = calm ? 0 : Math.sin(now * (working ? 4 : 1.6) + A.i * 1.7) * (working ? 2.2 : 1.0);
    const x = p.x;
    const y = p.y + bob - A.kick * 4.5;
    const col = held ? C.dim : A.color;
    const buffs = B.activeBuffs ? B.activeBuffs(A) : [];
    const leadBuff = buffs.length ? BUFF_LOOK[buffs[buffs.length - 1].kind] || BUFF_LOOK.atk : null;
    // high-speed dash afterimages trailing behind the drone (off in FX: CALM)
    if (!calm && A.afterimages && A.afterimages.length) {
      g.save();
      for (const gh of A.afterimages) {
        const gage = now - gh.born;
        if (gage < 0 || gage > gh.life) continue;
        g.globalAlpha = (1 - gage / gh.life) * 0.38;
        hexPath(g, gh.x, gh.y, s * 0.78);
        g.strokeStyle = leadBuff ? leadBuff.color : col;
        g.lineWidth = 1.6;
        g.stroke();
      }
      g.restore();
    }
    // the aura while it works (cached glow stamp instead of per-drone createRadialGradient every frame)
    const glow = Math.max(working && !held ? 0.55 + (calm ? 0 : Math.sin(now * 5 + A.i) * 0.15) : 0, A.glow, A.cheer, buffs.length ? 0.85 : 0);
    if (glow > 0.02) {
      const auraR = s * (buffs.length ? 2.5 : 2.1);
      drawGlow(g, x, y, Math.max(2, auraR), leadBuff ? leadBuff.color : col, (buffs.length ? 0.38 : 0.28) * glow);
    }
    // ground buff magic ring under buffed drones
    if (buffs.length && !held) {
      const bCol = leadBuff.color;
      const pulse = calm ? 1 : 1 + Math.sin(now * 7 + A.i) * 0.08;
      g.save();
      g.translate(x, p.y + s * 0.72);
      g.scale(1, 0.34);
      g.strokeStyle = bCol;
      g.globalAlpha = 0.75;
      g.lineWidth = 2.2;
      g.setLineDash([6, 4]);
      g.lineDashOffset = calm ? 0 : -now * 26;
      g.beginPath();
      g.arc(0, 0, Math.max(4, s * 1.45 * pulse), 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha = 0.28 + (A.buffFlash || 0) * 0.4;
      g.fillStyle = bCol;
      g.beginPath();
      g.arc(0, 0, Math.max(3, s * 1.1), 0, TAU);
      g.fill();
      g.restore();
    }
    // the lock ring: a turning hexagon while it holds files
    if (A.lock) {
      g.strokeStyle = C.pink;
      g.lineWidth = 1.5;
      g.setLineDash([4, 3]);
      g.lineDashOffset = calm ? 0 : -now * 18;
      hexPath(g, x, y, s * 1.5, calm ? 0 : now * 0.7);
      g.stroke();
      g.setLineDash([]);
      g.lineDashOffset = 0;
    }
    // arms and rotors
    const spin = working && !held ? 26 : 6;
    g.strokeStyle = col;
    g.lineWidth = 2;
    for (const side of [-1, 1]) {
      const ax = x + side * s * 0.6;
      const bx = x + side * s * 1.15;
      const by = y - s * 0.55;
      g.beginPath();
      g.moveTo(ax, y - s * 0.15);
      g.lineTo(bx, by);
      g.stroke();
      const bw = s * 0.6 * Math.abs(Math.cos(now * spin + A.i + side));
      g.fillStyle = col;
      g.globalAlpha = 0.85;
      g.fillRect(bx - bw, by - 1.5, bw * 2, 2);
      g.globalAlpha = 1;
    }
    // the body
    hexPath(g, x, y, s * 0.78);
    g.fillStyle = A.err > 0 && !calm && Math.sin(now * 30) > 0 ? '#3a0710' : '#120c26';
    g.fill();
    g.strokeStyle = A.err > 0 ? C.red : col;
    g.lineWidth = 2;
    g.stroke();
    // its mark: the provider's glyph, or the demo role's icon
    g.fillStyle = col;
    if (A.icon) {
      const is = Math.max(8, Math.round(s * 0.9));
      drawIcon(g, A.icon, Math.round(x - is / 2), Math.round(y - is / 2), is);
    } else {
      g.textAlign = 'center';
      g.font = `${Math.round(s * 0.95)}px ${FONT_DISPLAY}`;
      g.fillText(A.glyph, x, y + s * 0.33);
    }
    // badges: waiting, resting at the usage limit, an error
    g.font = `10px ${FONT_DISPLAY}`;
    g.textAlign = 'left';
    if (A.state === 'blocked') {
      g.fillStyle = C.orange;
      g.fillText('‖', x + s * 0.7, y - s * 0.7);
    }
    if (held) {
      g.fillStyle = C.dim;
      g.fillText('Zz', x + s * 0.7, y - s * 0.7 - (calm ? 0 : (now * 6) % 4));
    }
    if (A.err > 0) {
      g.fillStyle = C.red;
      g.fillText('!', x + s * 0.75, y - s * 0.7);
    }
    const maxW = (p.slot || L.ag.slot) - 6;
    const T = A.task != null ? B.tasks.get(A.task) : null;
    g.textAlign = 'center';
    if (dense) {
      const error = A.cond === 'error' && A.err > 0;
      const detail = held ? 'HELD' : error ? 'ERR' : T ? `t${T.id}` : '';
      const label = detail ? `${A.id}·${detail}` : A.id;
      g.font = `8px ${FONT_DISPLAY}`;
      g.fillStyle = held ? C.dim : error ? C.red : C.ink;
      g.fillText(g.measureText(label).width <= maxW ? label : A.id, x, p.y + s + 8);
    } else {
      g.font = `${compact || L.narrow ? 9 : 11}px ${FONT_DISPLAY}`;
      g.fillStyle = C.ink;
      const nameTxt = compact ? (L.narrow ? `${A.id}` : `${A.id}·${A.tag.slice(0, 3)}`) : `${A.id} · ${A.tag}`;
      g.fillText(fitText(g, nameTxt, maxW), x, p.y + s + (twoRow ? 10 : 12));
      let line;
      let lc;
      if (held) {
        line = 'HELD';
        lc = C.dim;
      } else if (A.cond === 'error' && A.err > 0) {
        line = 'ERR';
        lc = C.red;
      } else if (A.state === 'blocked') {
        line = compact ? `W·t${A.waitsFor ?? ''}` : `WAIT${A.waitsFor != null ? ` t${A.waitsFor}` : ''}${T ? ` · t${T.id}` : ''}`;
        lc = C.orange;
      } else if (T) {
        line = compact ? `${A.lock ? '✎' : ''}t${T.id}` : `${A.lock ? '✎ ' : ''}t${T.id} ${T.title}`;
        lc = STATUS_COLOR[T.status] || C.ink;
      } else {
        line = compact ? (A.state === 'working' ? 'RUN' : '') : A.state === 'working' ? 'WORKING' : A.cond === 'stalled' ? 'STALLED' : 'IDLE';
        lc = A.state === 'working' ? C.cyan : C.dim;
      }
      if (line) {
        g.font = `${compact || L.narrow ? 8 : 10}px ${FONT_BODY}`;
        g.fillStyle = lc;
        g.fillText(fitText(g, line, maxW), x, p.y + s + (twoRow ? 19 : 24));
      }
    }
    if (!L.narrow && !twoRow) {
      const u = A.usage && A.usage.level === 'near' && A.usage.pct != null ? `LIMIT ${A.usage.pct}%` : '';
      const third = A.lock ? `✎ ${A.lock}` : u;
      if (third) {
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = A.lock ? C.pink : C.orange;
        g.fillText(fitText(g, third, maxW), x, p.y + s + 35);
      }
    }
    // compact active buff badges right above the drone rotors (1px shadow avoids expensive per-drone strokeText)
    if (buffs.length && !held) {
      const shown = buffs.slice(0, compact ? 2 : L.narrow ? 2 : 3);
      const txt = compact
        ? shown.map((b) => (BUFF_LOOK[b.kind] || BUFF_LOOK.atk).short.slice(0, 1)).join('')
        : shown.map((b) => (BUFF_LOOK[b.kind] || BUFF_LOOK.atk).short).join(' ');
      g.textAlign = 'center';
      g.font = `bold ${compact || L.narrow ? 8 : 9}px ${FONT_MONO}`;
      const by = p.y - s - 2;
      const bline = fitText(g, txt, maxW);
      g.fillStyle = '#0b0717';
      g.fillText(bline, x + 1, by + 1);
      g.fillStyle = leadBuff.color;
      g.fillText(bline, x, by);
    }
    // the command it just ran, over its head for a moment
    const ct = A.cmdTag;
    if (ct && now - ct.at < 1.4) {
      g.globalAlpha = clamp(1.4 - (now - ct.at), 0, 1);
      g.font = `${compact ? 8 : 9}px ${FONT_MONO}`;
      g.fillStyle = ct.ok ? (CMD_LOOK[ct.kind] || CMD_LOOK.run).color : C.red;
      g.fillText(fitText(g, ct.text, maxW), x, p.y - s - (buffs.length ? 11 : 4));
      g.globalAlpha = 1;
    }
  }
}

// ── the kernel's blue hexagon shield: a refused move, a fenced command, stray files, a merge that failed ──
function drawShields(B, g, L, now) {
  const P = L.core;
  for (const sh of B.shields) {
    const age = now - sh.born;
    const A = sh.agent ? B.agents.get(sh.agent) : null;
    let x;
    let y;
    let r;
    if (sh.core) {
      x = P.x;
      y = P.y;
      r = P.R * 1.35;
    } else if (A) {
      const p = B.agentPos(A);
      x = p.x;
      y = p.y - L.ag.s * 2.1;
      r = L.ag.s * 0.95;
    } else continue;
    const slam = B.calm ? 1 : age < 0.12 ? 1.6 - (age / 0.12) * 0.6 : 1;
    const alpha = age > 1.1 ? Math.max(0, 1 - (age - 1.1) / 0.5) : 1;
    g.save();
    g.globalAlpha = alpha;
    hexPath(g, x, y, Math.max(1, r * slam));
    g.fillStyle = 'rgba(79,168,255,0.18)';
    g.fill();
    g.strokeStyle = HEX_BLUE;
    g.lineWidth = 2;
    g.stroke();
    g.strokeStyle = 'rgba(79,168,255,0.45)';
    g.lineWidth = 1;
    hexPath(g, x, y, Math.max(1, r * slam * 0.55));
    g.stroke();
    // the move that bounced off: up to the shield, then back down
    if (A && age < 0.6) {
      const p = B.agentPos(A);
      const k = age / 0.6;
      const up = k < 0.5 ? k * 2 : 2 - k * 2;
      const by = p.y - L.ag.s + (y + r - (p.y - L.ag.s)) * up;
      g.fillStyle = C.red;
      g.beginPath();
      g.arc(p.x + (k < 0.5 ? 0 : (k - 0.5) * 30), by, 3, 0, TAU);
      g.fill();
    }
    // its words: what the kernel (or the fence) said
    const ly = sh.core ? y + r + 16 : y - r - 6;
    g.textAlign = 'center';
    g.font = `10px ${FONT_DISPLAY}`;
    const title = sh.label ? `${sh.title} · ${sh.label}` : sh.title;
    tagBox(g, title, x, ly, { color: HEX_BLUE, border: HEX_BLUE, font: `10px ${FONT_BODY}`, max: Math.min(L.w * 0.6, 300), W: L.w, alpha });
    g.restore();
  }
}

// ── LUCKY DATA: the gold orbs that cross now and then ──
function drawOrbs(B, g, L, now) {
  for (const o of B.orbs) {
    const exitK = o.vx > 0 ? o.x / L.w : 1 - o.x / L.w;
    const blink = exitK > 0.8 && !B.calm ? (Math.sin(now * 22) > 0 ? 1 : 0.45) : 1;
    g.save();
    g.globalAlpha = blink;
    drawGlow(g, o.x, o.y, Math.max(2, o.r * 2.6), '#ffe178', 0.75);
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
    g.rotate(B.calm ? 0 : now * 2);
    starPath(g, 0, 0, o.r * 0.75);
    g.fill();
    g.restore();
    g.font = `8px ${FONT_DISPLAY}`;
    g.textAlign = 'center';
    g.fillStyle = GOLD;
    g.fillText('DATA', o.x, o.y + o.r + 10);
    g.restore();
  }
}

// ── what the agents say: one bubble each, staggered so neighbours and rows do not cover each other ──
function drawBubbles(B, g, L, now) {
  const max = Math.min(L.ag.twoRow ? 170 : 240, L.ag.slot * 1.6);
  for (const A of B.agents.values()) {
    const say = B.says.get(A.id);
    if (!say || now - say.at > 3.4) continue;
    const p = B.agentPos(A);
    const s = L.ag.s * (p.scale || 1);
    const rowOff = L.ag.twoRow ? (p.row === 0 ? 0 : 4) : (B.agents.size > 2 ? (A.i % 2) * 19 : 0);
    const y = p.y - s - (L.ag.twoRow ? 16 : 22) - rowOff;
    const alpha = now - say.at > 2.8 ? 1 - (now - say.at - 2.8) / 0.6 : 1;
    const box = tagBox(g, say.text, p.x, y, { color: C.ink, border: A.color, font: `${L.narrow || L.ag.compact ? 9 : 11}px ${FONT_BODY}`, max, W: L.w, alpha });
    // its tail, down to the drone
    g.globalAlpha = alpha;
    g.fillStyle = A.color;
    const tx = clamp(p.x, box.x + 6, box.x + box.w - 6);
    g.beginPath();
    g.moveTo(tx - 3, box.y + box.h);
    g.lineTo(tx + 3, box.y + box.h);
    g.lineTo(tx, box.y + box.h + 4);
    g.closePath();
    g.fill();
    g.globalAlpha = 1;
  }
}

// the TAP RUSH counter (the arena's own one would sit on the core): top left, under the goal
function drawRush(B, g, L, now) {
  const R = B.a.rush;
  if (!R || R.n < 3 || now - R.at > RUSH_WINDOW) return;
  const s = R.stage;
  const col = stepColor(s, now);
  g.textAlign = 'left';
  g.font = `${L.narrow ? 13 : 15}px ${FONT_DISPLAY}`;
  g.lineWidth = 4;
  g.lineJoin = 'round';
  g.strokeStyle = '#0b0717';
  const label = `${t('arena.rush.hits', { n: R.n })}${RUSH[s].mult > 1 ? ` ×${RUSH[s].mult}` : ''}`;
  g.strokeText(label, 8, 50);
  g.fillStyle = col;
  g.fillText(label, 8, 50);
  g.fillRect(8, 54, 80 * clamp(1 - (now - R.at) / RUSH_WINDOW, 0, 1), 2);
}

// team combat KILLS + CHAIN counter + SYNC/OVERDRIVE + FINISH CHARGE gauge (top left, clear of enemy center & STOP)
function drawChain(B, g, L, now) {
  if (B.ended) return;
  const R = B.a.rush;
  const rushOn = !!(R && R.n >= 3 && now - R.at <= RUSH_WINDOW);
  let y = rushOn ? 70 : 48;
  // Musou KILLS + WAVE pill
  if (B.kills > 0 || B.wave > 0) {
    g.textAlign = 'left';
    g.font = `bold ${L.narrow ? 10 : 11}px ${FONT_MONO}`;
    const kTxt = `KILLS ${B.kills} · W${Math.max(1, B.wave)}`;
    g.fillStyle = '#0b0717';
    g.fillText(kTxt, 9, y + 1);
    g.fillStyle = B.kills >= 40 ? GOLD : C.cyan;
    g.fillText(kTxt, 8, y);
    y += 15;
  }
  const Ch = B.chain;
  if (Ch && Ch.n >= 2) {
    const left = 1 - (now - Ch.at) / 3.8;
    if (left > 0) {
      const col = Ch.stage >= 5 ? stepColor(5, now) : [C.cyan, C.mint, C.lemon, C.orange, C.pink][Ch.stage] || C.cyan;
      const pop = B.calm ? 1 : 1 + Ch.pop * 0.24;
      g.save();
      g.translate(8, y);
      g.scale(pop, pop);
      g.textAlign = 'left';
      g.font = `${L.narrow ? 12 : 14}px ${FONT_DISPLAY}`;
      g.lineWidth = 4;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      const label = `CHAIN ×${Ch.n}`;
      g.strokeText(label, 0, 0);
      g.fillStyle = col;
      g.fillText(label, 0, 0);
      g.restore();
      g.fillStyle = 'rgba(255,255,255,0.14)';
      g.fillRect(8, y + 4, 72, 2);
      g.fillStyle = col;
      g.fillRect(8, y + 4, 72 * clamp(left, 0, 1), 2);
      y += 18;
    }
  }
  // team SYNC / OVERDRIVE bar toward the next CROSSFIRE BURST!!
  if (B.agents.size >= 2 && (B.overdrive > 0 || B.crossfire)) {
    const frac = B.crossfire ? 1 : clamp(B.overdrive / 100, 0, 1);
    const hot = frac >= 0.75 || !!B.crossfire;
    g.textAlign = 'left';
    g.font = `9px ${FONT_DISPLAY}`;
    g.fillStyle = hot ? GOLD : C.cyan;
    g.globalAlpha = hot && !B.calm ? 0.75 + Math.sin(now * 14) * 0.25 : 0.92;
    g.fillText(B.crossfire ? 'CROSSFIRE!!' : `SYNC ${Math.round(frac * 100)}%`, 8, y);
    g.globalAlpha = 1;
    g.fillStyle = 'rgba(79,216,255,0.2)';
    g.fillRect(8, y + 3, 66, 3);
    g.fillStyle = hot ? GOLD : C.cyan;
    g.fillRect(8, y + 3, 66 * frac, 3);
    y += 15;
  }
  // compact FINISH CHARGE bar (stored by taps & crossfire, released on MERGE DRIVE or FINAL BURST!!)
  const st = B.chargeStage();
  if (B.charge > 0 || st > 0) {
    const frac = B.chargeFrac();
    g.textAlign = 'left';
    g.font = `9px ${FONT_DISPLAY}`;
    g.fillStyle = st ? GOLD : C.dim;
    g.fillText(`FIN ×${B.chargeMult().toFixed(1)}`, 8, y);
    g.fillStyle = 'rgba(255,210,63,0.18)';
    g.fillRect(8, y + 3, 66, 3);
    g.fillStyle = st ? GOLD : 'rgba(255,210,63,0.6)';
    g.fillRect(8, y + 3, 66 * frac, 3);
  }
}

// ── ARENA-local Worker Cut-In: slanted RPG battle panel clipped strictly inside the arena canvas ──
function drawCutin(B, g, L, now) {
  const ci = B.cutin;
  if (!ci) return;
  const A = B.agents.get(ci.agent);
  if (!A) return;
  const age = now - ci.born;
  if (age < 0 || age > ci.dur) return;
  const calm = B.calm;
  const inK = ease(age / 0.13);
  const outK = age > ci.dur - 0.15 ? clamp((ci.dur - age) / 0.15, 0, 1) : 1;
  const alpha = clamp(inK * outK, 0, 1);
  const cy = L.h * 0.4;
  const bh = (L.narrow ? 54 : 68) * (calm ? 1 : 0.4 + inK * 0.6);
  const top = cy - bh / 2;
  const skew = L.narrow ? 10 : 18;
  const slideX = calm ? 0 : (1 - inK) * -L.w * 0.22 + (1 - outK) * L.w * 0.18;
  const col = ci.tier >= 3 ? GOLD : A.color;
  const ex = (L.narrow ? 36 : Math.max(58, L.w * 0.14)) + slideX * 0.5;
  const er = L.narrow ? 19 : 25;
  g.save();
  g.globalAlpha = alpha;
  // slanted cut-in band path clipped inside the arena
  g.beginPath();
  g.moveTo(0, top + skew * 0.35);
  g.lineTo(L.w, top - skew * 0.35);
  g.lineTo(L.w, top + bh - skew * 0.35);
  g.lineTo(0, top + bh + skew * 0.35);
  g.closePath();
  g.save();
  g.clip();
  // solid deep dark backdrop so text stays crisp even under MONO dithering
  g.fillStyle = '#090616';
  g.fillRect(0, top - skew, L.w, bh + skew * 2);
  // colour energy accent strictly in the left emblem zone
  const wash = g.createLinearGradient(0, 0, ex + er + 26, 0);
  wash.addColorStop(0, col);
  wash.addColorStop(1, 'rgba(9,6,22,0)');
  g.globalAlpha = alpha * 0.28;
  g.fillStyle = wash;
  g.fillRect(0, top - skew, ex + er + 32, bh + skew * 2);
  // crisp speedlines near the top and bottom edges (clear of the headline text)
  if (!calm) {
    g.globalAlpha = alpha * 0.24;
    g.fillStyle = col;
    for (let i = 0; i < 6; i++) {
      const sy = i % 2 === 0 ? top + 5 + (i % 3) * 3 : top + bh - 8 - (i % 3) * 3;
      const sw = 48 + ((i * 53) % 100);
      const sx = ((now * (480 + i * 60) + i * 113) % (L.w + sw * 2)) - sw;
      g.fillRect(sx, sy, sw, 1.5);
    }
    // opening white impact flash
    if (age < 0.1) {
      g.globalAlpha = alpha * (1 - age / 0.1) * 0.38;
      g.fillStyle = '#ffffff';
      g.fillRect(0, top - skew, L.w, bh + skew * 2);
    }
  }
  g.restore();
  // crisp top & bottom slanted border stripes
  g.strokeStyle = col;
  g.lineWidth = 2.5;
  g.beginPath();
  g.moveTo(0, top + skew * 0.35);
  g.lineTo(L.w, top - skew * 0.35);
  g.moveTo(0, top + bh + skew * 0.35);
  g.lineTo(L.w, top + bh - skew * 0.35);
  g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.7)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(0, top + skew * 0.35 + 3);
  g.lineTo(L.w, top - skew * 0.35 + 3);
  g.stroke();
  // zoomed worker drone emblem on the left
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
  if (A.icon) {
    const is = Math.round(er * 1.15);
    drawIcon(g, A.icon, Math.round(-is / 2), Math.round(-is / 2), is);
  } else {
    g.textAlign = 'center';
    g.font = `${Math.round(er * 1.1)}px ${FONT_DISPLAY}`;
    g.fillText(A.glyph, 0, er * 0.36);
  }
  g.restore();
  // worker tag, bold move headline, and short sub-line
  const tx = ex + er + (L.narrow ? 12 : 18) + slideX;
  const maxW = Math.max(80, L.w - tx - 14);
  g.textAlign = 'left';
  g.font = `bold ${L.narrow ? 9 : 10}px ${FONT_MONO}`;
  g.fillStyle = col;
  g.fillText(fitText(g, `WORKER ${A.id} · ${A.tag}`, maxW), tx, cy - (L.narrow ? 11 : 14));
  g.font = `${L.narrow ? 17 : 23}px ${FONT_DISPLAY}`;
  g.lineWidth = 5;
  g.lineJoin = 'round';
  g.strokeStyle = '#0b0717';
  const head = fitText(g, ci.title, maxW);
  g.strokeText(head, tx, cy + (L.narrow ? 7 : 9));
  g.fillStyle = ci.tier >= 2 ? GOLD : '#ffffff';
  g.fillText(head, tx, cy + (L.narrow ? 7 : 9));
  if (ci.sub) {
    g.font = `${L.narrow ? 9 : 11}px ${FONT_BODY}`;
    g.fillStyle = C.ink;
    g.fillText(fitText(g, ci.sub, maxW), tx, cy + (L.narrow ? 20 : 24));
  }
  g.restore();
}

// FIX ROUND #n and the like: a band across the stage
function drawBanners(B, g, L, now) {
  for (const b of B.banners) {
    const age = now - b.born;
    const k = B.calm ? 1 : ease(age / 0.25);
    const alpha = age > b.life - 0.4 ? Math.max(0, (b.life - age) / 0.4) : 1;
    const y = L.h * 0.44;
    g.save();
    g.globalAlpha = alpha;
    g.fillStyle = b.color === C.red ? 'rgba(18,4,14,0.88)' : 'rgba(255,138,61,0.22)';
    g.fillRect(0, y - 20, L.w, 30);
    g.fillStyle = b.color;
    g.fillRect(0, y - 20, L.w, 2);
    g.fillRect(0, y + 8, L.w, 2);
    g.textAlign = 'center';
    g.font = `${L.narrow ? 20 : 24}px ${FONT_DISPLAY}`;
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.strokeStyle = '#0b0717';
    const x = L.w / 2 + (1 - k) * L.w * 0.6;
    g.strokeText(b.text, x, y + 3);
    g.fillStyle = b.color;
    g.fillText(b.text, x, y + 3);
    g.restore();
  }
}

// ── the end: the checklist (or the tasks) counted one by one, then the result ──
function drawFinale(B, g, L, now) {
  const F = B.finale;
  if (!F) return;
  // Wait until the 1.1s Final Boss collapse + colossal detonation have completely finished before opening GOAL CHECK
  let showAt = F.born;
  if (F.kind !== 'none' && F.rows.length && B.boss && B.boss.active) {
    if (B.boss.kind === 'win') {
      if (!B.boss.detonated) return;
      showAt = Math.min(F.rows[0].at - 0.18, B.boss.detonatedAt + 0.32);
    } else {
      showAt = F.rows[0].at - 0.22;
    }
  }
  const age = now - showAt;
  if (age < 0) return;
  if (F.kind === 'none') {
    g.textAlign = 'center';
    tagBox(g, `SWARM · ${F.label}`, L.w / 2, L.h * 0.47, { color: F.status === 'stopped' ? C.dim : C.red, border: C.line, font: `13px ${FONT_BODY}`, max: L.w - 30, W: L.w });
    return;
  }
  const n = F.rows.length;
  const rh = L.narrow ? 14 : 16;
  const bw = Math.min(L.w - 16, 460);
  const bh = 24 + n * rh + (F.out ? 28 : 8);
  const x0 = L.w / 2 - bw / 2;
  const y0 = clamp(L.h * 0.58 - bh / 2, L.core.y + L.core.R * 0.4, Math.max(4, L.h - bh - 4));
  const win = F.kind === 'win';
  const fade = age > F.span + 3 ? 0.6 : 1;
  g.save();
  g.globalAlpha = fade * clamp(age / 0.2, 0, 1);
  g.fillStyle = 'rgba(8,5,20,0.9)';
  g.fillRect(x0, y0, bw, bh);
  g.strokeStyle = win ? C.mint : C.orange;
  g.lineWidth = 1.5;
  g.strokeRect(x0 + 0.5, y0 + 0.5, bw - 1, bh - 1);
  const shown = F.rows.filter((r) => r.done);
  const okShown = shown.reduce((a, r) => a + (r.more ? r.okN : r.ok ? 1 : 0), 0);
  g.textAlign = 'left';
  g.font = `11px ${FONT_DISPLAY}`;
  g.fillStyle = win ? C.mint : C.orange;
  g.fillText(F.fromTasks ? 'TASK TALLY' : 'GOAL CHECK', x0 + 8, y0 + 15);
  g.textAlign = 'right';
  g.fillText(`${okShown}/${F.total}`, x0 + bw - 8, y0 + 15);
  F.rows.forEach((r, i) => {
    const y = y0 + 24 + i * rh;
    const fs = L.narrow ? 10 : 11;
    if (!r.done) {
      g.globalAlpha = fade * 0.55;
      g.textAlign = 'left';
      g.font = `${fs}px ${FONT_BODY}`;
      g.fillStyle = C.dim;
      g.fillText(fitText(g, r.text, bw - 90), x0 + 10, y + rh - 4);
      g.globalAlpha = fade;
      return;
    }
    const since = now - r.at;
    if (since < 0.25) {
      g.fillStyle = r.ok ? 'rgba(79,255,176,0.18)' : 'rgba(255,138,61,0.18)';
      g.fillRect(x0 + 2, y, bw - 4, rh);
    }
    g.textAlign = 'left';
    g.font = `${fs}px ${FONT_BODY}`;
    g.fillStyle = C.ink;
    g.fillText(fitText(g, r.text, bw - 96), x0 + 10, y + rh - 4);
    const pop = B.calm ? 1 : 1 + Math.max(0, 0.15 - since) * 4;
    g.save();
    g.translate(x0 + bw - 8, y + rh - 4);
    g.scale(pop, pop);
    g.textAlign = 'right';
    g.font = `${fs}px ${FONT_DISPLAY}`;
    g.fillStyle = r.ok ? C.mint : C.orange;
    g.fillText(`${r.ok ? '✓' : '△'} ${r.mark}`, 0, 0);
    g.restore();
  });
  if (F.out) {
    const y = y0 + 24 + n * rh + 18;
    g.textAlign = 'center';
    g.font = `${L.narrow ? 14 : 16}px ${FONT_DISPLAY}`;
    if (win) {
      g.fillStyle = C.mint;
      g.fillText(`GOAL CLEAR!!${F.mult > 1 ? `  FINISH ×${F.mult.toFixed(1)}` : ''}`, L.w / 2 - (L.narrow ? 0 : 40), y);
      if (!L.narrow) {
        g.textAlign = 'right';
        g.fillStyle = GOLD;
        g.fillText(`+${fmt(F.reward)} ◆`, x0 + bw - 8, y);
      }
    } else {
      g.fillStyle = C.orange;
      g.fillText(F.left > 0 ? `NEAR MISS · ${t('arena.swarm.left', { n: F.left })}` : 'PARTIAL CLEAR', L.w / 2, y);
    }
  }
  g.restore();
}
