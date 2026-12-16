// The ARENA's spells on the SKILL CAST (Issue #8: moved from arena.js as they were): the GRAND CAST a long tool grows,
// and the spell a finished card fires. arena.js adds these methods to Arena with mixin(Arena, ArenaSpells): `this` is
// the Arena.
import { C, FONT_DISPLAY, fmt, rarityColor } from './theme.js';
import { TAU, RUNE_GLYPHS, stepColor, clamp, grandAt, LONG_PULSE, grandStage, grandName, fmtSecs, jagged, ease, glint } from './arena-common.js';

export class ArenaSpells {
  // a tool that keeps running (a long Bash) grows a GRAND CAST: a clock tick every 2.5 s that the card breathes
  // on, and a stage at 4 s, 10 s, 20 s, 35 s, 55 s, 1:25, 2:10, 3:20 (then every 90 s). Each stage is a
  // celebrate() of its level with a heavier sound; the spell (drawGrand) gets bigger and wider with each.
  updateLongCast(c) {
    const el = this.t - c.workStart;
    const n = Math.floor(el / LONG_PULSE);
    if (n > (c.pulseN || 0)) {
      c.pulseN = n;
      c.pulseAt = this.t;
      this.sfx.castPulse(n);
      if (!this.reduceMotion) {
        c.kick = Math.max(c.kick, 0.7);
        this.ring(c.px, c.py, this.castRing() + 14, rarityColor(c.r.tier, this.t), 0.5, 2);
      }
    }
    const s = grandStage(el);
    if (s <= (c.grand || 0)) return;
    c.grand = s;
    c.grandAt = this.t;
    const lv = Math.min(5, s);
    const col = stepColor(Math.min(5, Math.ceil(s * 0.66)), this.t);
    this.sfx.grandStage(s);
    this.celebrate(lv, `${grandName(s)}!`, { sub: `GRAND CAST LV ${s} · ${fmtSecs(el)}`, color: col, rainbow: s >= 7, x: c.px, y: c.py, kind: s % 2 ? 'special' : 'raid' });
    const R = this.castRing();
    this.pop(this.w * 0.56, 42, `LV ${s}`, col, Math.min(21, 15 + s));
    if (!this.reduceMotion) {
      this.ring(c.px, c.py, R * 1.8 + s * 26, col, 0.7, 3 + Math.min(6, s));
      if (s >= 4) this.ring(this.w / 2, this.h / 2, Math.max(this.w, this.h) * 0.75, col, 0.9, 5);
      this.spawn(c.px, c.py, 20 + Math.min(6, s) * 10, { colors: [col, '#fff', C.lemon], speed: 220 + s * 40, g: 0, life: 0.8 });
      this.shake = Math.max(this.shake, 3 + Math.min(6, s));
      this.flashAll = Math.max(this.flashAll, 0.06 + Math.min(6, s) * 0.03);
    }
  }

  // the spell a finished card fires. Orbs fly from the caster and land on the stage (spellLand pays there). The
  // longer the tool ran (p = the GRAND CAST stage it reached), the bigger the spell:
  //   p 0  one orb, a rune circle where it lands      p 1+  one more orb per stage (5 at most), a bigger circle
  //   p 2+ a pillar of light on the spot              p 4+  meteors (one more per stage)
  //   p 6+ lightning and a circle the size of the arena   p 8+  a rain of stars
  // o: { amount, size, tier, color, grand, bonus }. With reduced motion it lands at once, without the pictures.
  castSpell(c, o) {
    const b = this.stageBox();
    const p = o.grand;
    const col = p ? stepColor(Math.min(5, Math.ceil(p * 0.66)), this.t) : o.color;
    this.sfx.spellFire(p);
    if (this.reduceMotion) {
      this.spellLand({ x: b.cx, y: b.cy, col, o });
      return;
    }
    const orbs = 1 + Math.min(4, p);
    const travel = 0.3 + Math.min(6, p) * 0.05;
    for (let i = 0; i < orbs; i++) {
      const side = i % 2 ? 1 : -1;
      const lift = 50 + 34 * Math.ceil(i / 2);
      const x1 = b.cx + (i ? (Math.random() - 0.5) * b.w * 0.5 : 0);
      const y1 = b.cy + (i ? (Math.random() - 0.5) * b.h * 0.4 : 0);
      this.spells.push({ type: 'orb', born: this.t + i * 0.07, dur: travel, x0: c.px + 20, y0: c.py, x1, y1, cx: (c.px + x1) / 2, cy: Math.min(c.py, y1) + side * lift - (i ? 0 : lift), col: i ? (i % 2 ? '#ffffff' : col) : col, size: 5 + Math.min(6, p) * 1.2, o: i ? null : o });
    }
  }

  // the main orb landed: the payout, the burst, and the parts of the spell its stage has (castSpell)
  spellLand(S) {
    const o = S.o;
    const p = o.grand;
    const { x, y, col } = S;
    const b = this.stageBox();
    const W = this.w;
    const H = this.h;
    this.sfx.spellRelease(o.tier, o.size);
    this.loot(o.amount, x, y, Math.min(12, 3 + Math.round(Math.log2(1 + o.amount))));
    if (!this.reduceMotion) {
      const q = Math.min(6, p);
      this.spawn(x, y, 22 + q * 6, { colors: [o.color, '#fff', C.lemon], speed: 340 + q * 40, g: 0, life: 0.6 + q * 0.05 });
      this.ring(x, y, Math.min(b.w, b.h) * 0.6, o.color, 0.45, 6);
      this.shake = Math.max(this.shake, 4 + q * 1.5);
      this.spells.push({ type: 'circle', born: this.t, dur: 0.9 + Math.min(8, p) * 0.22, x, y, r: Math.min(b.w, b.h) * (0.3 + q * 0.06), col });
      if (p >= 2) this.spells.push({ type: 'pillar', born: this.t, dur: 0.7 + Math.min(8, p) * 0.12, x, y, w: 24 + Math.min(8, p) * 9, col });
      if (p >= 4) {
        for (let i = 0; i < Math.min(8, p - 2); i++) {
          const x1 = x + (Math.random() - 0.5) * b.w * 0.8;
          const y1 = y + (Math.random() - 0.3) * b.h * 0.5;
          this.spells.push({ type: 'meteor', born: this.t + 0.12 + i * 0.15, dur: 0.42, x0: x1 + W * 0.35 + Math.random() * 60, y0: -40, x1, y1, col, size: 7 + Math.random() * 5 });
        }
      }
      if (p >= 6) {
        this.spells.push({ type: 'sigil', born: this.t, dur: 2.4, x: W / 2, y: H / 2, r: Math.max(W, H) * 0.55, col });
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU + Math.random() * 0.5;
          this.spells.push({ type: 'bolt', born: this.t + 0.05 + i * 0.07, dur: 0.38, pts: jagged(x, y, x + Math.cos(a) * Math.max(W, H), y + Math.sin(a) * Math.max(W, H), 12, 34), col });
        }
      }
      if (p >= 8) this.spells.push({ type: 'rain', born: this.t + 0.3, dur: 2.6, col, acc: 0 });
    }
    if (p) this.grandRelease(p, o.bonus, x, y, col);
  }

  // the result of a grown spell (GRAND CAST stage s): the words, the sound, and the bonus by the stage (grandBonus)
  grandRelease(s, bonus, x, y, col) {
    this.sfx.grandRelease(s);
    this.celebrate(Math.min(5, 1 + Math.ceil(s / 2)), 'SPELL RELEASE!', { sub: `GRAND CAST LV ${s} · +${fmt(bonus)} ◆`, color: col, rainbow: s >= 6, x, y, kind: 'money', award: bonus > 0 ? 'grand' : undefined });
    this.pop(x, y - 20, `+${fmt(bonus)}`, C.lemon, 26 + Math.min(6, s) * 4);
    if (!this.reduceMotion) {
      this.flashAll = Math.max(this.flashAll, 0.14 + Math.min(6, s) * 0.02);
      this.shake = Math.max(this.shake, 8 + Math.min(6, s) * 2);
      this.hitstopReq(0.08 + Math.min(6, s) * 0.015);
      const waves = this.saveFrames ? 1 : Math.min(3, 1 + Math.floor(s / 2));
      for (let i = 0; i < waves; i++) this.ring(x, y, Math.max(this.w, this.h) * (0.4 + i * 0.25), i % 2 ? '#fff' : col, 0.6 + i * 0.15, 4 - i);
      this.spawn(x, y, 16 + Math.min(6, s) * 6, { colors: ['#ffd23f', '#fff3a8', '#e09f1c'], kind: 'coin', speed: 420 + s * 30, g: 700, life: 1.6 });
    }
    this.loot(bonus, x, y, Math.min(20, 6 + s * 2), C.lemon);
  }

  updateSpells(dt) {
    const S = this.spells;
    for (let i = S.length - 1; i >= 0; i--) {
      const s = S[i];
      const k = (this.t - s.born) / s.dur;
      if (k < 0) continue;
      if (s.type === 'orb') {
        if (k < 1) {
          if (!this.isDrawing() || this.density < 1 || this.reduceMotion) continue;
          const e = k * k;
          const u = 1 - e;
          const px = u * u * s.x0 + 2 * u * e * s.cx + e * e * s.x1;
          const py = u * u * s.y0 + 2 * u * e * s.cy + e * e * s.y1;
          if (Math.random() < 0.7) this.spawn(px, py, 1, { colors: [s.col, '#fff'], speed: 50, g: 0, life: 0.35, size: 1.6 });
          continue;
        }
        S.splice(i, 1);
        if (s.o) this.spellLand({ x: s.x1, y: s.y1, col: s.col, o: s.o });
        else {
          this.spawn(s.x1, s.y1, 14, { colors: [s.col, '#fff'], speed: 220, g: 0, life: 0.45 });
          this.ring(s.x1, s.y1, 50, s.col, 0.3, 3);
        }
        continue;
      }
      if (s.type === 'meteor' && k >= 1) {
        S.splice(i, 1);
        this.sfx.impact({ power: 0.45 });
        this.spawn(s.x1, s.y1, 26, { kind: 'debris', colors: ['#ff8a3d', '#ff3b5c', '#fff3a8', '#2b1d4a'], speed: 380, g: 900, life: 1.1, size: 3.5 });
        this.spawn(s.x1, s.y1, 18, { colors: ['#fff', '#ffd23f', s.col], speed: 300, g: 0, life: 0.5 });
        this.ring(s.x1, s.y1, 90, '#ff8a3d', 0.4, 5);
        this.shake = Math.max(this.shake, 9);
        this.flashAll = Math.max(this.flashAll, 0.12);
        continue;
      }
      if (s.type === 'rain' && k < 1 && this.isDrawing() && this.density >= 1) {
        s.acc += dt * 45;
        while (s.acc >= 1) {
          s.acc -= 1;
          this.spawn(Math.random() * this.w * 1.2, -10, 1, { colors: [s.col, '#fff', C.lemon], speed: 520, angle: Math.PI / 2 + 0.35, spread: 0.15, g: 120, life: 1.5, size: 2.2 });
        }
      }
      if (k >= 1) S.splice(i, 1);
    }
  }

  drawSpells(g) {
    if (this.reduceMotion) return;
    const t = this.t;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    for (const s of this.spells) {
      const k = (t - s.born) / s.dur;
      if (k < 0 || k > 1) continue;
      if (s.type === 'orb') {
        // A tapered wake follows the actual quadratic path, from an earlier point to the orb.
        const e = k * k, u = 1 - e;
        const tail = Math.max(0, k - 0.4) ** 2, v = 1 - tail;
        const px = u * u * s.x0 + 2 * u * e * s.cx + e * e * s.x1;
        const py = u * u * s.y0 + 2 * u * e * s.cy + e * e * s.y1;
        const tx = v * v * s.x0 + 2 * v * tail * s.cx + tail * tail * s.x1;
        const ty = v * v * s.y0 + 2 * v * tail * s.cy + tail * tail * s.y1;
        const cx = u * v * s.x0 + (u * tail + v * e) * s.cx + e * tail * s.x1;
        const cy = u * v * s.y0 + (u * tail + v * e) * s.cy + e * tail * s.y1;
        const r = s.size * (s.o ? 1 : 0.68);
        g.globalAlpha = s.o ? 0.82 : 0.46;
        g.fillStyle = s.col;
        g.beginPath();
        g.moveTo(tx, ty);
        g.quadraticCurveTo(cx, cy - r, px, py);
        g.quadraticCurveTo(cx, cy + r, tx, ty);
        g.fill();
        glint(g, px, py, r * 2.6, r * 2.1, s.col);
        glint(g, px, py, r, r * 1.5, '#fff');
      } else if (s.type === 'circle' || s.type === 'sigil') {
        // a rune circle on the spot it hit (sigil: the size of the arena, slower and fainter)
        const big = s.type === 'sigil';
        const grow = ease(Math.min(1, k * (big ? 2 : 3.5)));
        const r = s.r * (0.3 + 0.7 * grow);
        g.globalAlpha = (big ? 0.4 : 0.85) * (k > 0.6 ? (1 - k) / 0.4 : 1);
        g.strokeStyle = s.col;
        g.save();
        g.translate(s.x, s.y);
        g.rotate(t * (big ? -0.4 : 1.4));
        g.lineWidth = big ? 3 : 2.5;
        g.beginPath();
        g.arc(0, 0, r, 0, TAU);
        g.stroke();
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(0, 0, r * 0.8, 0, TAU);
        g.stroke();
        for (let tri = 0; tri < 2; tri++) {
          g.beginPath();
          for (let i = 0; i <= 3; i++) {
            const a = (i / 3) * TAU + (tri * Math.PI) / 3;
            if (i) g.lineTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
            else g.moveTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
          }
          g.stroke();
        }
        g.fillStyle = s.col;
        g.font = `${Math.round(clamp(r * 0.12, 9, 22))}px ${FONT_DISPLAY}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const n = this.saveFrames ? 6 : big ? 24 : 12;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU;
          g.fillText(RUNE_GLYPHS[i % RUNE_GLYPHS.length], Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9);
        }
        g.restore();
        if (!big && this.density >= 0.3) {
          // Six crystal points rise out of the seal and separate as it dissolves.
          const h = r * (0.16 + 0.24 * Math.sin(Math.PI * k));
          const orbit = r * (1.08 + k * 0.2);
          g.save();
          g.translate(s.x, s.y);
          g.rotate(k * 0.6);
          for (let i = 0; i < 6; i++) {
            glint(g, 0, -orbit, h * 0.42, h, s.col);
            g.rotate(TAU / 6);
          }
          g.restore();
        }
      } else if (s.type === 'pillar') {
        // a pillar of light from the top of the arena down onto the spot
        const a = Math.sin(Math.PI * k);
        const w = s.w * (0.5 + 0.5 * a);
        const gr = g.createLinearGradient(s.x - w / 2, 0, s.x + w / 2, 0);
        gr.addColorStop(0, 'rgba(255,255,255,0)');
        gr.addColorStop(0.3, s.col);
        gr.addColorStop(0.5, '#ffffff');
        gr.addColorStop(0.7, s.col);
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        g.globalAlpha = (this.lowFlash ? 0.2 : 0.55) * a;
        g.fillStyle = gr;
        g.fillRect(s.x - w / 2, 0, w, s.y + 12);
        g.globalAlpha = 0.6 * a;
        g.fillStyle = '#fff';
        g.beginPath();
        g.ellipse(s.x, s.y + 8, w * 0.9, w * 0.22, 0, 0, TAU);
        g.fill();
      } else if (s.type === 'meteor') {
        // a burning rock that falls fast onto the stage, its tail behind it
        const e = k ** 1.5;
        const px = s.x0 + (s.x1 - s.x0) * e;
        const py = s.y0 + (s.y1 - s.y0) * e;
        const dx = s.x1 - s.x0;
        const dy = s.y1 - s.y0;
        const L = Math.hypot(dx, dy) || 1;
        const tail = 70 + 50 * k;
        const tx = px - (dx / L) * tail;
        const ty = py - (dy / L) * tail;
        const gr = g.createLinearGradient(tx, ty, px, py);
        gr.addColorStop(0, 'rgba(255,90,40,0)');
        gr.addColorStop(1, 'rgba(255,170,60,0.9)');
        g.globalAlpha = 1;
        g.strokeStyle = gr;
        g.lineWidth = s.size * 1.4;
        g.beginPath();
        g.moveTo(tx, ty);
        g.lineTo(px, py);
        g.stroke();
        g.fillStyle = '#fff3c4';
        g.beginPath();
        g.arc(px, py, s.size * 0.8, 0, TAU);
        g.fill();
        g.globalAlpha = 0.4;
        g.fillStyle = '#ff8a3d';
        g.beginPath();
        g.arc(px, py, s.size * 2, 0, TAU);
        g.fill();
      } else if (s.type === 'bolt') {
        if (this.lowFlash || this.density < 1) continue;
        // lightning from the spot to the edge of the arena, flickering
        g.globalAlpha = (1 - k) * (0.55 + 0.45 * Math.random());
        for (const [lw, c] of [[5, s.col], [1.6, '#fff']]) {
          g.strokeStyle = c;
          g.lineWidth = lw;
          g.beginPath();
          s.pts.forEach(([px, py], i) => (i ? g.lineTo(px, py) : g.moveTo(px, py)));
          g.stroke();
        }
      }
    }
    g.restore();
  }

  // the GRAND CAST itself, by stage, growing between stages too (k = stage + how far to the next):
  //   1 a rune circle on the floor under the caster   2 a second circle around the caster, turning the other way
  //   3 pillars of light from the floor circle         4 a circle the size of the arena
  //   5 lightning from the caster to the stage         6+ runes falling over the whole arena
  // back: drawn behind the card and the stage; front: in front of them. Nothing moves with reduced motion.
  drawGrand(g, c, front) {
    const s = c.grand || 0;
    if (!s || this.reduceMotion || c.phase !== 'work') return;
    const el = this.t - c.workStart;
    const a0 = grandAt(s - 1);
    // The bonus keeps growing, but a long tool should not add runes or enlarge the geometry forever.
    const k = Math.min(8, s + clamp((el - a0) / (grandAt(s) - a0), 0, 1));
    const t = this.t;
    const col = stepColor(Math.min(5, Math.ceil(s * 0.66)), t);
    const R = this.castRing();
    const cx = c.px;
    const cy = c.py;
    const W = this.w;
    const H = this.h;
    g.save();
    g.globalCompositeOperation = 'lighter';
    if (!front) {
      const fy = Math.min(H - 20, cy + R * 0.95);
      const rx = R * (1.1 + 0.22 * k);
      // 1: the floor circle (flattened), dashes turning, runes on its rim
      g.strokeStyle = col;
      g.globalAlpha = 0.55 + 0.25 * Math.sin(t * 3);
      g.lineWidth = 2.5;
      g.beginPath();
      g.ellipse(cx, fy, rx, rx * 0.3, 0, 0, TAU);
      g.stroke();
      g.setLineDash([10, 8]);
      g.lineDashOffset = -t * 40;
      g.beginPath();
      g.ellipse(cx, fy, rx * 0.78, rx * 0.23, 0, 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.font = `${Math.round(10 + k)}px ${FONT_DISPLAY}`;
      g.fillStyle = col;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const runes = this.saveFrames ? 8 : 10 + Math.round(k * 2);
      for (let i = 0; i < runes; i++) {
        const a = (i / runes) * TAU + t * 0.7;
        g.fillText(RUNE_GLYPHS[i % RUNE_GLYPHS.length], cx + Math.cos(a) * rx * 0.9, fy + Math.sin(a) * rx * 0.27);
      }
      // 2: a circle around the caster, turning the other way, with a hexagram
      if (s >= 2) {
        const r2 = R * (1.25 + 0.12 * k);
        g.globalAlpha = 0.6;
        g.lineWidth = 2;
        g.save();
        g.translate(cx, cy);
        g.rotate(-t * 0.8);
        g.beginPath();
        g.arc(0, 0, r2, 0, TAU);
        g.stroke();
        for (let tri = 0; tri < 2; tri++) {
          g.beginPath();
          for (let i = 0; i <= 3; i++) {
            const a = (i / 3) * TAU + tri * Math.PI / 3;
            if (i) g.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
            else g.moveTo(Math.cos(a) * r2, Math.sin(a) * r2);
          }
          g.stroke();
        }
        g.restore();
      }
      // 3: pillars of light rising from the floor circle
      if (s >= 3) {
        const n = this.saveFrames ? 3 : 3 + Math.min(5, s - 2);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU + t * 0.5;
          const px = cx + Math.cos(a) * rx * 0.85;
          const py = fy + Math.sin(a) * rx * 0.25;
          const hgt = (H * 0.45 + k * 18) * (0.75 + 0.25 * Math.sin(t * 5 + i));
          const gr = g.createLinearGradient(0, py - hgt, 0, py);
          gr.addColorStop(0, 'rgba(255,255,255,0)');
          gr.addColorStop(1, col.startsWith('hsl') ? '#ffffff' : col);
          g.globalAlpha = 0.35;
          g.fillStyle = gr;
          g.fillRect(px - 3 - k * 0.4, py - hgt, 6 + k * 0.8, hgt);
        }
      }
      // Dim the arcs behind the elapsed time and level, just outside the needle ring.
      const baseline = Math.min(H - 34, cy + R + this.needleWidth(R) + 30);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 0.86;
      g.fillStyle = '#030b1b';
      g.fillRect(cx - R, baseline - 16, 2 * R, 20);
    } else {
      // 4: one circle the size of the arena, centred on it, slow (in front: the stage's terminal is opaque)
      if (s >= 4 && this.density >= 1) {
        const RR = Math.min(W, H) * (0.42 + 0.02 * k);
        g.globalAlpha = this.saveFrames || this.lowFlash ? 0.22 : 0.35 + 0.1 * Math.sin(t * 2);
        g.lineWidth = 4;
        g.save();
        g.translate(W / 2, H / 2);
        g.rotate(t * 0.25);
        g.beginPath();
        g.arc(0, 0, RR, 0, TAU);
        g.stroke();
        g.beginPath();
        g.arc(0, 0, RR * 0.82, 0, TAU);
        g.stroke();
        const n = this.saveFrames ? 8 : 16;
        g.font = `${Math.round(12 + k)}px ${FONT_DISPLAY}`;
        g.fillStyle = col;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU;
          g.fillText(RUNE_GLYPHS[(i * 5) % RUNE_GLYPHS.length], Math.cos(a) * RR * 0.91, Math.sin(a) * RR * 0.91);
        }
        g.restore();
      }
      // motes rising around the caster (from stage 1), more with each stage
      if (this.density >= 1 && Math.random() < 0.25 + 0.1 * Math.min(6, s)) this.spawn(cx + (Math.random() - 0.5) * R * 2.4, Math.min(H - 20, cy + R), 1, { colors: [col, '#fff'], speed: 60 + s * 12, g: -60 - s * 10, life: 1.2, angle: -Math.PI / 2, spread: 0.4, size: 2 });
      // 5: lightning from the caster to the stage, a new bolt now and then
      if (s >= 5 && !this.lowFlash && this.density >= 1) {
        const box = this.stageBox();
        if (!c.bolt || t - c.bolt.at > 0.18) c.bolt = { at: t, tx: box.x + Math.random() * box.w, ty: box.y + Math.random() * box.h, seed: Math.random() };
        const bk = 1 - (t - c.bolt.at) / 0.18;
        g.globalAlpha = Math.max(0, bk);
        g.strokeStyle = '#fff';
        g.lineWidth = 2.5;
        g.beginPath();
        g.moveTo(cx, cy);
        for (let i = 1; i <= 6; i++) {
          const q = i / 6;
          g.lineTo(cx + (c.bolt.tx - cx) * q + (i < 6 ? (Math.sin(c.bolt.seed * 50 + i * 7) * 18) : 0), cy + (c.bolt.ty - cy) * q + (i < 6 ? (Math.cos(c.bolt.seed * 30 + i * 5) * 18) : 0));
        }
        g.stroke();
      }
      // 6+: runes falling over the whole arena
      if (s >= 6 && this.density >= 1) {
        g.font = `14px ${FONT_DISPLAY}`;
        g.fillStyle = col;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const n = this.saveFrames ? 8 : Math.min(24, 14 + (s - 6) * 4);
        for (let i = 0; i < n; i++) {
          const x = ((i * 97.3) % 1) * W + ((i * 53) % W);
          const y = ((t * (40 + (i % 5) * 12) + i * 61) % (H + 40)) - 20;
          g.globalAlpha = 0.25 + 0.2 * Math.sin(t * 3 + i);
          g.fillText(RUNE_GLYPHS[i % RUNE_GLYPHS.length], x % W, y);
        }
      }
    }
    g.restore();
  }
}
