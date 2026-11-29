import { C, FONT_DISPLAY } from './theme.js';

// The RAID armory. Every attack is an item with a timeline:
//   delay → launch (onLaunch) → wind-up / travel → impact(s) (onImpact) → linger → gone
// Items only animate and report impacts; the arena owns damage and hit juice.

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function jagged(x0, y0, x1, y1, segs, amp) {
  const pts = [[x0, y0]];
  for (let i = 1; i < segs; i++) {
    const k = i / segs;
    pts.push([x0 + (x1 - x0) * k + (Math.random() - 0.5) * amp * 2, y0 + (y1 - y0) * k + (Math.random() - 0.5) * amp * 0.6]);
  }
  pts.push([x1, y1]);
  return pts;
}

function bez(it, k) {
  const u = 1 - k;
  return [u * u * it.x0 + 2 * u * k * it.cx + k * k * it.hx, u * u * it.y0 + 2 * u * k * it.cy + k * k * it.hy];
}

export class Armory {
  constructor() {
    this.items = [];
  }

  clear() {
    this.items = [];
  }

  add(it) {
    it.t = -(it.delay || 0);
    it.hitIdx = 0;
    this.items.push(it);
    if (this.items.length > 200) this.items.shift();
    return it;
  }

  // giant hammer: swings down around a grip point, accelerating into the impact
  hammer({ x, y, R, ix, iy, size = 1, color = C.lemon, delay = 0, wind = 0.15, weight, onImpact, onLaunch }) {
    const L = 46 * size;
    ix = ix ?? x - R * 0.25 + (Math.random() - 0.5) * R * 0.6;
    iy = iy ?? y - R * 0.5 + (Math.random() - 0.3) * R * 0.4;
    const side = Math.random() < 0.5 ? -1 : 1;
    const px = ix - L * 0.72 * side;
    const py = iy - L * 0.72;
    const a1 = Math.atan2(iy - py, ix - px);
    return this.add({ kind: 'hammer', hx: ix, hy: iy, px, py, L, size, color, a0: a1 - 2.1 * side, a1, wind, life: wind + 0.2, hits: [wind], delay, weight, onImpact, onLaunch });
  }

  // crescent slash across the target; impact when the blade passes the middle
  sword({ x, y, R, color = C.cyan, delay = 0, flip = false, weight, onImpact, onLaunch }) {
    const ang = (flip ? -1 : 1) * (0.5 + Math.random() * 0.4) + (flip ? Math.PI : 0);
    const dx = Math.cos(ang) * R * 1.4;
    const dy = Math.sin(ang) * R * 1.4;
    const swing = 0.09;
    return this.add({ kind: 'sword', x0: x - dx, y0: y - dy, x1: x + dx, y1: y + dy, hx: x, hy: y, bend: (flip ? -1 : 1) * R * 0.35, color, swing, wind: 0.03, life: 0.03 + swing + 0.16, hits: [0.03 + swing * 0.5], delay, weight, onImpact, onLaunch });
  }

  // forked bolt from the top of the arena
  lightning({ x, y, R, color = C.grape, delay = 0, weight, onImpact, onLaunch }) {
    const hx = x + (Math.random() - 0.5) * R * 0.7;
    const hy = y - R * 0.15 + (Math.random() - 0.5) * R * 0.4;
    const sx = hx + (Math.random() - 0.5) * 90;
    const pts = jagged(sx, -10, hx, hy, 11, 16);
    const branches = [3, 6].map((i) => {
      const [bx, by] = pts[i];
      return jagged(bx, by, bx + (Math.random() - 0.5) * 90, by + 30 + Math.random() * 40, 5, 8);
    });
    return this.add({ kind: 'lightning', pts, branches, hx, hy, color, life: 0.28, hits: [0.01], delay, weight, onImpact, onLaunch });
  }

  // small homing rocket on a curved path
  rocket({ x0, y0, x, y, R, color = C.orange, delay = 0, dur = 0.42, weight, onImpact, onLaunch }) {
    const hx = x - R * 0.4 + (Math.random() - 0.5) * R * 0.5;
    const hy = y + (Math.random() - 0.5) * R * 0.9;
    const cx = (x0 + hx) / 2 + (Math.random() - 0.5) * 90;
    const cy = Math.min(y0, hy) - 30 - Math.random() * 100;
    return this.add({ kind: 'rocket', x0, y0, cx, cy, hx, hy, color, wind: dur, life: dur + 0.01, hits: [dur], delay, weight, onImpact, onLaunch });
  }

  fireball({ x0, y0, x, y, R, color = C.red, delay = 0, weight, onImpact, onLaunch }) {
    const hx = x - R * 0.3 + (Math.random() - 0.5) * R * 0.4;
    const hy = y + (Math.random() - 0.5) * R * 0.6;
    const dur = 0.38;
    return this.add({ kind: 'fireball', x0, y0, cx: (x0 + hx) / 2, cy: Math.min(y0, hy) - 70, hx, hy, color, wind: dur, life: dur + 0.01, hits: [dur], delay, weight, onImpact, onLaunch });
  }

  // a typed character thrown at the boss
  glyph({ x0, y0, x, y, R, ch, big = false, color = C.mint, delay = 0, weight, onImpact, onLaunch }) {
    const hx = x + (Math.random() - 0.5) * R * 0.8;
    const hy = y + (Math.random() - 0.5) * R * 0.8;
    const dur = 0.3;
    return this.add({ kind: 'glyph', ch, big, x0, y0, cx: (x0 + hx) / 2 + (Math.random() - 0.5) * 60, cy: Math.min(y0, hy) - 60 - Math.random() * 60, hx, hy, color, wind: dur, life: dur + 0.01, hits: [dur], spin: (Math.random() - 0.5) * 18, delay, weight, onImpact, onLaunch });
  }

  // horizontal multi-hit beam (LINE BREAKER)
  beam({ x0, y0, x, y, R, ticks = 6, color = C.pink, delay = 0, weight, onImpact, onLaunch }) {
    const life = 0.5;
    const hits = Array.from({ length: ticks }, (_, i) => 0.05 + (i * 0.36) / Math.max(1, ticks - 1));
    return this.add({ kind: 'beam', x0, y0, hx: x - R * 0.2, hy: y, color, life, hits, delay, weight, onImpact, onLaunch });
  }

  meteor({ W, x, y, R, color = C.orange, delay = 0, weight, onImpact, onLaunch }) {
    const dur = 0.55;
    return this.add({ kind: 'meteor', x0: W + 60, y0: -60, cx: W * 0.8, cy: -20, hx: x, hy: y, R, color, wind: dur, life: dur + 0.01, hits: [dur], delay, weight, onImpact, onLaunch });
  }

  // trail(x, y, kind) lets the arena spawn smoke / embers along projectile paths
  update(dt, trail) {
    if (dt <= 0) return;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      const before = it.t;
      it.t += dt;
      if (before < 0 && it.t >= 0 && it.onLaunch) it.onLaunch(it);
      if (it.t < 0) continue;
      while (it.hitIdx < it.hits.length && it.t >= it.hits[it.hitIdx]) {
        const idx = it.hitIdx++;
        if (it.onImpact) it.onImpact(it, idx, idx === it.hits.length - 1);
      }
      if (trail && (it.kind === 'rocket' || it.kind === 'fireball' || it.kind === 'meteor') && it.t < it.wind) {
        const [x, y] = bez(it, clamp(it.t / it.wind, 0, 1));
        trail(x, y, it.kind, it.color);
      }
      if (it.t >= it.life) this.items.splice(i, 1);
    }
  }

  draw(g) {
    for (const it of this.items) {
      if (it.t < 0) continue;
      g.save();
      switch (it.kind) {
        case 'hammer':
          this.drawHammer(g, it);
          break;
        case 'sword':
          this.drawSword(g, it);
          break;
        case 'lightning':
          this.drawLightning(g, it);
          break;
        case 'rocket':
          this.drawRocket(g, it);
          break;
        case 'fireball':
          this.drawFireball(g, it);
          break;
        case 'glyph':
          this.drawGlyph(g, it);
          break;
        case 'beam':
          this.drawBeam(g, it);
          break;
        case 'meteor':
          this.drawMeteor(g, it);
          break;
        default:
          break;
      }
      g.restore();
    }
  }

  hammerShape(g, it, angle, alpha) {
    const s = it.size;
    g.save();
    g.globalAlpha = alpha;
    g.translate(it.px, it.py);
    g.rotate(angle);
    g.fillStyle = '#8a5a2b';
    g.fillRect(0, -3 * s, it.L, 6 * s);
    g.fillStyle = it.color;
    g.strokeStyle = '#0b0717';
    g.lineWidth = 2;
    g.fillRect(it.L - 12 * s, -17 * s, 24 * s, 34 * s);
    g.strokeRect(it.L - 12 * s, -17 * s, 24 * s, 34 * s);
    g.fillStyle = 'rgba(255,255,255,0.55)';
    g.fillRect(it.L - 9 * s, -14 * s, 5 * s, 28 * s);
    g.restore();
  }

  drawHammer(g, it) {
    if (it.t < it.wind) {
      const k = it.t / it.wind;
      const ang = (q) => it.a0 + (it.a1 - it.a0) * q * q;
      // motion ghosts sell the speed of the swing
      if (k > 0.3) {
        this.hammerShape(g, it, ang(Math.max(0, k - 0.25)), 0.12);
        this.hammerShape(g, it, ang(Math.max(0, k - 0.12)), 0.25);
      }
      this.hammerShape(g, it, ang(k), 1);
    } else {
      const post = clamp((it.t - it.wind) / (it.life - it.wind), 0, 1);
      this.hammerShape(g, it, it.a1 - 0.3 * Math.sin(post * Math.PI) * (1 - post) * Math.sign(it.a1 - it.a0), 1 - post);
    }
  }

  drawSword(g, it) {
    const k = clamp((it.t - it.wind) / it.swing, 0, 1);
    const fade = 1 - clamp((it.t - it.wind - it.swing) / (it.life - it.wind - it.swing), 0, 1);
    if (k <= 0) return;
    const u0 = Math.max(0, k - 0.7);
    const nx = -(it.y1 - it.y0);
    const ny = it.x1 - it.x0;
    const nl = Math.hypot(nx, ny) || 1;
    const pt = (u) => [it.x0 + (it.x1 - it.x0) * u + (nx / nl) * it.bend * Math.sin(Math.PI * u), it.y0 + (it.y1 - it.y0) * u + (ny / nl) * it.bend * Math.sin(Math.PI * u)];
    const path = () => {
      g.beginPath();
      for (let i = 0; i <= 14; i++) {
        const [x, y] = pt(u0 + ((k - u0) * i) / 14);
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
      }
    };
    g.lineCap = 'round';
    g.globalAlpha = fade * 0.55;
    g.strokeStyle = it.color;
    g.lineWidth = 12;
    g.shadowColor = it.color;
    g.shadowBlur = 16;
    path();
    g.stroke();
    g.shadowBlur = 0;
    g.globalAlpha = fade;
    g.strokeStyle = '#fff';
    g.lineWidth = 3;
    path();
    g.stroke();
  }

  drawLightning(g, it) {
    const flicker = it.t < 0.12 ? (Math.floor(it.t * 60) % 2 === 0 ? 1 : 0.35) : 1 - (it.t - 0.12) / (it.life - 0.12);
    const line = (pts) => {
      g.beginPath();
      pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
    };
    g.globalAlpha = flicker;
    g.lineJoin = 'round';
    g.shadowColor = it.color;
    g.shadowBlur = 18;
    g.strokeStyle = it.color;
    g.lineWidth = 7;
    line(it.pts);
    g.lineWidth = 3;
    it.branches.forEach(line);
    g.shadowBlur = 0;
    g.strokeStyle = '#fff';
    g.lineWidth = 2.5;
    line(it.pts);
    g.lineWidth = 1;
    it.branches.forEach(line);
  }

  drawRocket(g, it) {
    const k = clamp(it.t / it.wind, 0, 1);
    const [x, y] = bez(it, k);
    const [x2, y2] = bez(it, Math.min(1, k + 0.02));
    g.translate(x, y);
    g.rotate(Math.atan2(y2 - y, x2 - x));
    g.fillStyle = it.color;
    g.beginPath();
    g.moveTo(8, 0);
    g.lineTo(-5, -4);
    g.lineTo(-5, 4);
    g.closePath();
    g.fill();
    g.fillStyle = Math.random() < 0.5 ? C.lemon : '#fff';
    g.beginPath();
    g.moveTo(-5, -2.5);
    g.lineTo(-11 - Math.random() * 6, 0);
    g.lineTo(-5, 2.5);
    g.closePath();
    g.fill();
  }

  drawFireball(g, it) {
    const k = clamp(it.t / it.wind, 0, 1);
    const [x, y] = bez(it, k);
    const f = 1 + 0.15 * Math.sin(it.t * 60);
    g.shadowColor = C.orange;
    g.shadowBlur = 22;
    g.fillStyle = C.red;
    g.beginPath();
    g.arc(x, y, 11 * f, 0, TAU);
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = C.orange;
    g.beginPath();
    g.arc(x + 1, y - 1, 7.5 * f, 0, TAU);
    g.fill();
    g.fillStyle = '#fff3a8';
    g.beginPath();
    g.arc(x + 2, y - 2, 4, 0, TAU);
    g.fill();
  }

  drawGlyph(g, it) {
    const k = clamp(it.t / it.wind, 0, 1);
    const [x, y] = bez(it, k);
    g.translate(x, y);
    g.rotate(it.spin * it.t);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${it.big ? 30 : 18}px ${FONT_DISPLAY}`;
    g.shadowColor = it.color;
    g.shadowBlur = 12;
    g.lineWidth = 4;
    g.strokeStyle = '#0b0717';
    g.strokeText(it.ch, 0, 0);
    g.fillStyle = it.big ? C.lemon : it.color;
    g.fillText(it.ch, 0, 0);
  }

  drawBeam(g, it) {
    const k = clamp(it.t / it.life, 0, 1);
    const w = 26 * Math.sin(Math.PI * k);
    if (w <= 0.5) return;
    g.lineCap = 'round';
    g.shadowColor = it.color;
    g.shadowBlur = 24;
    g.strokeStyle = it.color;
    g.globalAlpha = 0.7;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(it.x0, it.y0);
    g.lineTo(it.hx, it.hy);
    g.stroke();
    g.shadowBlur = 0;
    g.globalAlpha = 1;
    g.strokeStyle = '#fff';
    g.lineWidth = w * 0.35;
    g.beginPath();
    g.moveTo(it.x0, it.y0);
    g.lineTo(it.hx, it.hy);
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.6)';
    g.lineWidth = 1;
    for (let i = 0; i < 3; i++) {
      const off = (Math.random() - 0.5) * w * 1.4;
      g.beginPath();
      g.moveTo(it.x0, it.y0 + off);
      g.lineTo(it.hx, it.hy + off * 0.4);
      g.stroke();
    }
  }

  drawMeteor(g, it) {
    const k = clamp(it.t / it.wind, 0, 1);
    const [x, y] = bez(it, k * k);
    const r = 20;
    g.shadowColor = C.orange;
    g.shadowBlur = 40;
    g.fillStyle = C.orange;
    g.beginPath();
    g.arc(x, y, r * 1.25, 0, TAU);
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = '#3a2416';
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fill();
    g.strokeStyle = C.lemon;
    g.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      const a = i * 1.7 + it.t * 3;
      g.beginPath();
      g.moveTo(x + Math.cos(a) * r * 0.2, y + Math.sin(a) * r * 0.2);
      g.lineTo(x + Math.cos(a + 0.4) * r * 0.85, y + Math.sin(a + 0.4) * r * 0.85);
      g.stroke();
    }
  }
}
