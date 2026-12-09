import { C, FONT_DISPLAY } from './theme.js';

// Full-screen overlay: caret sparks, floating numbers, shockwave rings, coins flying to the HUD.
const TAU = Math.PI * 2;
const pick = (a) => a[Math.floor(Math.random() * a.length)];

export class FX {
  constructor(canvas) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.parts = [];
    this.texts = [];
    this.rings = [];
    this.coins = [];
    this.rays = [];
    this.flashes = [];
    this.falls = [];
    this.stars = [];
    this.bolts = [];
    this.rockets = [];
    this.queue = [];
    this.marquee = null;
    this.t = 0;
    this.density = 1;
    this.paused = false;
    this.hidden = typeof document !== 'undefined' ? !!document.hidden : false;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        this.hidden = !!document.hidden;
      });
    }
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    // Full-viewport particle/celebration overlay: 1x DPR cuts 4K/Retina clear & fill bandwidth by 4x without softening particles
    this.dpr = 1;
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    const cw = Math.max(1, Math.round(this.w * this.dpr));
    const ch = Math.max(1, Math.round(this.h * this.dpr));
    if (this.c.width !== cw || this.c.height !== ch) {
      this.c.width = cw;
      this.c.height = ch;
    }
  }

  burst(x, y, { count = 10, colors = [C.pink, C.lemon, C.cyan], speed = 260, life = 0.6, size = 2.4, gravity = 520, angle = -Math.PI / 2, spread = TAU } = {}) {
    const n = Math.round(count * this.density);
    for (let i = 0; i < n; i++) {
      const a = angle + (Math.random() - 0.5) * spread;
      const s = speed * (0.25 + Math.random() * 0.9);
      this.parts.push({
        x, y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: life * (0.5 + Math.random() * 0.7),
        max: life,
        size: size * (0.5 + Math.random()),
        color: pick(colors),
        g: gravity,
      });
    }
    if (this.parts.length > 1400) this.parts.splice(0, this.parts.length - 1400);
  }

  text(x, y, str, { color = C.lemon, size = 22, life = 0.9, vy = -70, stroke = '#0b0717' } = {}) {
    if (this.density === 0 && this.texts.length > 6) return;
    this.texts.push({ x, y, str, color, size, life, max: life, vy, stroke });
    if (this.texts.length > 60) this.texts.shift();
  }

  ring(x, y, { color = C.pink, radius = 80, life = 0.45, width = 4 } = {}) {
    if (this.density === 0) return;
    this.rings.push({ x, y, color, radius, life, max: life, width });
  }

  coin(x0, y0, x1, y1, { color = C.lemon, delay = 0, onArrive } = {}) {
    if (this.coins.length > 120) {
      if (onArrive) onArrive();
      return;
    }
    const dur = 0.55 + Math.random() * 0.35;
    const cx = (x0 + x1) / 2 + (Math.random() - 0.5) * 220;
    const cy = Math.min(y0, y1) - 80 - Math.random() * 120;
    this.coins.push({ x0, y0, x1, y1, cx, cy, t: -delay, dur, color, onArrive, rot: Math.random() * TAU });
  }

  // ── celebrations: the slot-machine "BIG WIN" toolkit ──
  // A celebration = a flash + a burst at the source, plus one or more STYLES. Each tier /
  // kind gets a different mix so stage-ups don't all look the same:
  //   sunburst · ripple · spiral · starfall · lightning · fireworks · marquee · fountain
  // Level 1..5 scales counts and durations; confetti joins from 2, the coin shower from 3.
  celebrate({ x = this.w / 2, y = this.h * 0.35, level = 1, color = C.lemon, rainbow = false, styles = ['sunburst'] } = {}) {
    const L = Math.max(1, Math.min(5, level));
    const palette = rainbow ? [C.pink, C.lemon, C.cyan, C.mint, C.grape, C.orange] : [color, '#ffffff', C.lemon];
    this.flashes.push({ color: rainbow ? '#ffffff' : color, alpha: 0.08 + L * 0.055, life: 0.2 + L * 0.05, born: this.t });
    this.burst(x, y, { count: 16 * L, colors: palette, speed: 360 + L * 100, life: 0.8, size: 3, gravity: 300 });
    for (const st of styles) {
      const fn = this[`style_${st}`];
      if (fn) fn.call(this, x, y, L, color, rainbow, palette);
    }
    const dens = this.density || 0.35;
    if (L >= 2) {
      const n = Math.round(40 * (L - 1) * dens);
      for (let i = 0; i < n; i++) {
        this.falls.push({ kind: 'confetti', x: Math.random() * this.w, y: -20 - Math.random() * this.h * 0.5, vx: (Math.random() - 0.5) * 60, vy: 80 + Math.random() * 160, rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 10, sway: Math.random() * TAU, w: 5 + Math.random() * 5, h: 8 + Math.random() * 8, color: pick([C.pink, C.lemon, C.cyan, C.mint, C.grape, C.orange]), life: 3.2 });
      }
    }
    if (L >= 3) {
      const n = Math.round(26 * (L - 2) * dens);
      for (let i = 0; i < n; i++) {
        this.falls.push({ kind: 'coin', x: Math.random() * this.w, y: -20 - Math.random() * this.h * 0.6, vx: (Math.random() - 0.5) * 80, vy: 200 + Math.random() * 200, rot: Math.random() * TAU, vr: 6 + Math.random() * 8, sway: 0, w: 7, h: 7, color: '#ffd23f', life: 3.0, bounced: 0 });
      }
    }
    if (this.falls.length > 700) this.falls.splice(0, this.falls.length - 700);
  }

  later(delay, fn) {
    this.queue.push({ at: this.t + delay, fn });
  }

  style_sunburst(x, y, L, color, rainbow) {
    this.rays.push({ x, y, color, rainbow, count: 10 + L * 4, life: 0.8 + L * 0.35, born: this.t, spin: (Math.random() < 0.5 ? -1 : 1) * (0.35 + L * 0.12), rot: Math.random() * TAU, width: 0.05 + L * 0.008 });
    if (this.rays.length > 4) this.rays.shift();
  }

  style_ripple(x, y, L, color, rainbow, palette) {
    for (let i = 0; i < 3 + L; i++) {
      this.later(i * 0.08, () => this.rings.push({ x, y, color: palette[i % palette.length], radius: 120 + i * 90, life: 0.55, max: 0.55, width: 5 + L }));
    }
  }

  style_spiral(x, y, L, color, rainbow, palette) {
    const arms = 3 + L;
    const per = 10 + L * 4;
    const base = Math.random() * TAU;
    const dir = Math.random() < 0.5 ? -1 : 1;
    for (let a = 0; a < arms; a++) {
      const col = palette[a % palette.length];
      for (let i = 0; i < per; i++) {
        const ang = base + (a * TAU) / arms + dir * i * 0.28;
        const sp = 70 + i * 26;
        this.parts.push({ x, y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, life: 0.9 + i * 0.02, max: 1.2, size: 3, color: col, g: 0 });
      }
    }
  }

  style_starfall(x, y, L, color, rainbow, palette) {
    const fromLeft = Math.random() < 0.5;
    for (let i = 0; i < 5 + L * 3; i++) {
      this.later(i * 0.08, () => {
        const sx = fromLeft ? -40 + Math.random() * this.w * 0.6 : this.w * 0.4 + Math.random() * this.w * 0.7;
        this.stars.push({ x: sx, y: -30 - Math.random() * 60, vx: (fromLeft ? 1 : -1) * (500 + Math.random() * 320), vy: 520 + Math.random() * 320, life: 1.3, max: 1.3, color: pick(palette) });
      });
    }
  }

  style_lightning(x, y, L, color, rainbow, palette) {
    for (let i = 0; i < 4 + L * 2; i++) {
      this.later(i * 0.06, () => {
        const side = Math.floor(Math.random() * 4);
        const sx = side === 0 ? Math.random() * this.w : side === 1 ? this.w : side === 2 ? Math.random() * this.w : 0;
        const sy = side === 0 ? 0 : side === 1 ? Math.random() * this.h : side === 2 ? this.h : Math.random() * this.h;
        const ex = x + (Math.random() - 0.5) * 80;
        const ey = y + (Math.random() - 0.5) * 60;
        const pts = [[sx, sy]];
        const segs = 12;
        for (let k = 1; k < segs; k++) pts.push([sx + ((ex - sx) * k) / segs + (Math.random() - 0.5) * 50, sy + ((ey - sy) * k) / segs + (Math.random() - 0.5) * 50]);
        pts.push([ex, ey]);
        this.bolts.push({ pts, born: this.t, life: 0.32, color: rainbow ? pick(palette) : color });
      });
    }
  }

  style_fireworks(x, y, L, color, rainbow, palette) {
    for (let i = 0; i < 3 + L * 2; i++) {
      this.later(i * 0.17, () => {
        const sx = this.w * (0.12 + Math.random() * 0.76);
        this.rockets.push({ x: sx, y: this.h + 10, tx: sx + (Math.random() - 0.5) * 90, ty: this.h * (0.12 + Math.random() * 0.33), t: 0, dur: 0.45 + Math.random() * 0.2, color: pick(palette) });
      });
    }
  }

  style_marquee(x, y, L, color, rainbow, palette) {
    this.marquee = { until: this.t + 0.9 + L * 0.45, born: this.t, colors: rainbow ? palette : [color, '#ffd23f', '#ffffff'] };
  }

  style_fountain(x, y, L) {
    const n = Math.round((18 + L * 12) * (this.density || 0.35));
    for (let i = 0; i < n; i++) {
      this.later(Math.random() * 0.5, () => {
        this.falls.push({ kind: 'coin', x: this.w / 2 + (Math.random() - 0.5) * 90, y: this.h + 10, vx: (Math.random() - 0.5) * 520, vy: -(950 + Math.random() * 520), rot: Math.random() * TAU, vr: 6 + Math.random() * 8, sway: 0, w: 7, h: 7, color: '#ffd23f', life: 3.2, bounced: 0 });
      });
    }
  }

  // a long-running marquee for the payout finale
  marqueeFor(seconds, colors) {
    this.marquee = { until: this.t + seconds, born: this.t, colors: colors || ['#ffd23f', C.pink, '#ffffff'] };
  }

  frame(dt) {
    const g = this.g;
    this.t += dt;
    // nothing to show: the overlay was cleared once and is left alone until something starts
    const empty = !(this.parts.length || this.texts.length || this.rings.length || this.coins.length || this.rays.length || this.flashes.length || this.falls.length || this.stars.length || this.bolts.length || this.rockets.length || this.queue.length || this.marquee);
    if (empty && this.blank) return;
    if (this.hidden || this.paused) {
      // Advance expiry & coin callbacks while hidden so Cr never stalls, without touching the canvas
      for (let i = this.queue.length - 1; i >= 0; i--) {
        if (this.t >= this.queue[i].at) this.queue.splice(i, 1)[0].fn();
      }
      for (let i = this.coins.length - 1; i >= 0; i--) {
        const c = this.coins[i];
        c.t += dt;
        if (c.t >= c.dur) {
          this.coins.splice(i, 1);
          if (c.onArrive) c.onArrive();
        }
      }
      this.parts.length = 0;
      this.falls.length = 0;
      this.stars.length = 0;
      this.bolts.length = 0;
      this.rockets.length = 0;
      this.rays.length = 0;
      this.rings.length = 0;
      this.texts.length = 0;
      this.flashes.length = 0;
      if (this.marquee && this.t >= this.marquee.until) this.marquee = null;
      return;
    }
    this.blank = empty;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);

    // sunburst rays (drawn first, faded outward with a destination-out mask)
    if (this.rays.length) {
      g.save();
      g.globalCompositeOperation = 'lighter';
      for (let i = this.rays.length - 1; i >= 0; i--) {
        const r = this.rays[i];
        const age = this.t - r.born;
        const k = age / r.life;
        if (k >= 1) {
          this.rays.splice(i, 1);
          continue;
        }
        const alpha = (k < 0.12 ? k / 0.12 : 1 - (k - 0.12) / 0.88) * 0.55;
        const len = Math.hypot(this.w, this.h);
        g.save();
        g.translate(r.x, r.y);
        g.rotate(r.rot + r.spin * age);
        for (let j = 0; j < r.count; j++) {
          const a = (j / r.count) * TAU;
          g.fillStyle = r.rainbow ? `hsla(${(j * 360) / r.count + this.t * 240},100%,65%,${alpha})` : r.color;
          if (!r.rainbow) g.globalAlpha = alpha;
          g.beginPath();
          g.moveTo(0, 0);
          g.arc(0, 0, len, a - r.width, a + r.width);
          g.closePath();
          g.fill();
        }
        g.globalAlpha = 1;
        g.restore();
        // fade the rays out with distance from the centre
        g.globalCompositeOperation = 'destination-out';
        const mask = g.createRadialGradient(r.x, r.y, 30, r.x, r.y, Math.max(this.w, this.h) * 0.75);
        mask.addColorStop(0, 'rgba(0,0,0,0)');
        mask.addColorStop(1, 'rgba(0,0,0,1)');
        g.fillStyle = mask;
        g.fillRect(0, 0, this.w, this.h);
        g.globalCompositeOperation = 'lighter';
      }
      g.restore();
    }

    // scheduled style events
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.t >= this.queue[i].at) {
        const q = this.queue.splice(i, 1)[0];
        q.fn();
      }
    }

    // fireworks: rockets climb, then burst into spheres
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i];
      r.t += dt;
      const k = Math.min(1, r.t / r.dur);
      const e = 1 - Math.pow(1 - k, 2);
      const x = r.x + (r.tx - r.x) * e;
      const y = r.y + (r.ty - r.y) * e;
      g.globalCompositeOperation = 'lighter';
      g.fillStyle = r.color;
      g.beginPath();
      g.arc(x, y, 3, 0, TAU);
      g.fill();
      if (Math.random() < 0.8) this.parts.push({ x, y, vx: (Math.random() - 0.5) * 30, vy: 40, life: 0.35, max: 0.35, size: 2, color: '#ffe9a8', g: 200 });
      if (k >= 1) {
        this.rockets.splice(i, 1);
        this.burst(x, y, { count: Math.round(70 * Math.max(0.4, this.density)), colors: [r.color, '#ffffff', r.color], speed: 330, life: 1.3, size: 2.6, gravity: 110 });
        this.rings.push({ x, y, color: r.color, radius: 90, life: 0.45, max: 0.45, width: 4 });
      }
    }
    g.globalCompositeOperation = 'source-over';

    // shooting stars
    g.globalCompositeOperation = 'lighter';
    for (let i = this.stars.length - 1; i >= 0; i--) {
      const st = this.stars[i];
      st.life -= dt;
      st.x += st.vx * dt;
      st.y += st.vy * dt;
      if (st.life <= 0 || st.y > this.h + 60) {
        this.stars.splice(i, 1);
        continue;
      }
      const sp = Math.hypot(st.vx, st.vy);
      const tx = st.x - (st.vx / sp) * 140;
      const ty = st.y - (st.vy / sp) * 140;
      const grad = g.createLinearGradient(st.x, st.y, tx, ty);
      grad.addColorStop(0, st.color);
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.strokeStyle = grad;
      g.globalAlpha = Math.min(1, st.life / 0.4);
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(st.x, st.y);
      g.lineTo(tx, ty);
      g.stroke();
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.arc(st.x, st.y, 3, 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;

    // lightning bolts
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const bo = this.bolts[i];
      const k = (this.t - bo.born) / bo.life;
      if (k >= 1) {
        this.bolts.splice(i, 1);
        continue;
      }
      if (k < 0.5 && Math.floor(k * 30) % 2) continue; // flicker
      g.globalAlpha = 1 - k;
      g.strokeStyle = bo.color;
      g.lineWidth = 6;
      g.beginPath();
      bo.pts.forEach(([px, py], j) => (j ? g.lineTo(px, py) : g.moveTo(px, py)));
      g.stroke();
      g.strokeStyle = '#ffffff';
      g.lineWidth = 2;
      g.stroke();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';

    // confetti + coin shower
    for (let i = this.falls.length - 1; i >= 0; i--) {
      const f = this.falls[i];
      f.life -= dt;
      if (f.life <= 0 || f.y > this.h + 40) {
        this.falls.splice(i, 1);
        continue;
      }
      f.sway += dt * 4;
      f.rot += f.vr * dt;
      if (f.kind === 'confetti') {
        f.vy = Math.min(f.vy + 60 * dt, 180);
        f.x += (f.vx + Math.sin(f.sway) * 50) * dt;
      } else {
        f.vy += 900 * dt;
        f.x += f.vx * dt;
        if (f.y > this.h - 14 && f.vy > 0 && f.bounced < 2) {
          f.vy *= -0.38;
          f.bounced++;
        }
      }
      f.y += f.vy * dt;
      g.globalAlpha = Math.min(1, f.life / 0.6);
      g.save();
      g.translate(f.x, f.y);
      g.rotate(f.rot);
      if (f.kind === 'confetti') {
        g.scale(1, Math.cos(f.sway * 1.7));
        g.fillStyle = f.color;
        g.fillRect(-f.w / 2, -f.h / 2, f.w, f.h);
      } else {
        g.scale(Math.max(0.15, Math.abs(Math.cos(f.rot))), 1);
        g.fillStyle = f.color;
        g.beginPath();
        g.arc(0, 0, f.w, 0, TAU);
        g.fill();
        g.strokeStyle = '#8a5a00';
        g.lineWidth = 1.2;
        g.stroke();
        g.fillStyle = '#fff3a8';
        g.fillRect(-1.5, -f.w * 0.6, 3, f.w * 0.5);
      }
      g.restore();
    }
    g.globalAlpha = 1;

    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.parts[i] = this.parts[this.parts.length - 1];
        this.parts.pop();
        continue;
      }
      p.vy += p.g * dt;
      p.vx *= 0.985;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const a = Math.min(1, p.life / p.max);
      g.globalAlpha = a;
      g.strokeStyle = p.color;
      g.lineWidth = p.size;
      g.beginPath();
      g.moveTo(p.x, p.y);
      g.lineTo(p.x - p.vx * 0.025, p.y - p.vy * 0.025);
      g.stroke();
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      if (r.life <= 0) {
        this.rings.splice(i, 1);
        continue;
      }
      const k = 1 - r.life / r.max;
      g.globalAlpha = (1 - k) * 0.9;
      g.strokeStyle = r.color;
      g.lineWidth = r.width * (1 - k) + 0.5;
      g.beginPath();
      g.arc(r.x, r.y, 6 + r.radius * (1 - Math.pow(1 - k, 3)), 0, TAU);
      g.stroke();
    }

    for (let i = this.coins.length - 1; i >= 0; i--) {
      const c = this.coins[i];
      c.t += dt;
      if (c.t < 0) continue;
      const k = Math.min(1, c.t / c.dur);
      const e = k * k * (3 - 2 * k);
      const x = (1 - e) * (1 - e) * c.x0 + 2 * (1 - e) * e * c.cx + e * e * c.x1;
      const y = (1 - e) * (1 - e) * c.y0 + 2 * (1 - e) * e * c.cy + e * e * c.y1;
      c.rot += dt * 9;
      g.globalAlpha = 1;
      g.save();
      g.translate(x, y);
      g.rotate(c.rot);
      g.scale(Math.cos(c.rot * 0.7), 1);
      g.fillStyle = c.color;
      g.beginPath();
      g.moveTo(0, -6);
      g.lineTo(5, 0);
      g.lineTo(0, 6);
      g.lineTo(-5, 0);
      g.closePath();
      g.fill();
      g.restore();
      if (k >= 1) {
        this.coins.splice(i, 1);
        if (c.onArrive) c.onArrive();
      }
    }

    g.globalCompositeOperation = 'source-over';
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      t.life -= dt;
      if (t.life <= 0) {
        this.texts.splice(i, 1);
        continue;
      }
      const age = t.max - t.life;
      t.y += t.vy * dt;
      t.vy *= 0.96;
      const pop = age < 0.12 ? 0.6 + (age / 0.12) * 0.6 : Math.max(1, 1.2 - (age - 0.12) * 2);
      g.globalAlpha = Math.min(1, t.life / (t.max * 0.4));
      g.save();
      g.translate(t.x, t.y);
      g.scale(pop, pop);
      g.font = `${t.size}px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.lineWidth = 5;
      g.lineJoin = 'round';
      g.strokeStyle = t.stroke;
      g.strokeText(t.str, 0, 0);
      g.fillStyle = t.color;
      g.fillText(t.str, 0, 0);
      g.restore();
    }
    g.globalAlpha = 1;

    // slot-cabinet marquee: bulbs chase around the screen edge
    if (this.marquee) {
      const M = this.marquee;
      const left = M.until - this.t;
      if (left <= 0) this.marquee = null;
      else {
        const fade = Math.min(1, left / 0.4, (this.t - M.born) / 0.15);
        const gap = 28;
        const inset = 7;
        const w = this.w - inset * 2;
        const h = this.h - inset * 2;
        const per = 2 * (w + h);
        const n = Math.floor(per / gap);
        const phase = Math.floor(this.t * 16);
        g.globalCompositeOperation = 'lighter';
        for (let i = 0; i < n; i++) {
          let d = i * gap;
          let bx;
          let by;
          if (d < w) { bx = inset + d; by = inset; }
          else if ((d -= w) < h) { bx = inset + w; by = inset + d; }
          else if ((d -= h) < w) { bx = inset + w - d; by = inset + h; }
          else { d -= w; bx = inset; by = inset + h - d; }
          const lit = (i + phase) % 3 === 0;
          const col = M.colors[i % M.colors.length];
          g.globalAlpha = fade * (lit ? 0.95 : 0.18);
          g.fillStyle = col;
          g.beginPath();
          g.arc(bx, by, lit ? 4.5 : 3, 0, TAU);
          g.fill();
          if (lit) {
            g.globalAlpha = fade * 0.25;
            g.beginPath();
            g.arc(bx, by, 11, 0, TAU);
            g.fill();
          }
        }
        g.globalAlpha = 1;
        g.globalCompositeOperation = 'source-over';
      }
    }

    // screen flash on top
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const fl = this.flashes[i];
      const k = (this.t - fl.born) / fl.life;
      if (k >= 1) {
        this.flashes.splice(i, 1);
        continue;
      }
      g.globalAlpha = fl.alpha * (1 - k) * (1 - k) * (this.flashScale ?? 1);
      g.fillStyle = fl.color;
      g.fillRect(0, 0, this.w, this.h);
    }
    g.globalAlpha = 1;
  }
}
