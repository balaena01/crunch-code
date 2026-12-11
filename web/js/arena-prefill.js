// The ARENA's PREFILL scene, BREAKTHROUGH: a drill crunches the context walls (Issue #8: moved from arena.js as it
// was). arena.js adds these methods to Arena with mixin(Arena, ArenaPrefill): `this` is the Arena.
import { C, fmt, FONT_MONO, FONT_DISPLAY } from './theme.js';
import { clamp, makeCracks, WALL_COLORS } from './arena-common.js';

export class ArenaPrefill {
  // ── prefill: breakthrough ───────────────────────────────────────────
  startPrefill(segments, power) {
    const drill = this.econ.effect('drill');
    const walls = segments
      .filter((s) => s.tokens > 0)
      .map((s) => ({
        label: s.label,
        tokens: s.tokens,
        cached: !!s.cached,
        maxHp: s.tokens,
        hp: s.tokens,
        color: WALL_COLORS[s.label] || C.lemon,
        broken: false,
        flash: 0,
        cracks: makeCracks(),
        x: 0,
        w: 0,
      }));
    const uncached = walls.filter((w) => !w.cached).reduce((a, w) => a + w.maxHp, 0);
    const expected = clamp(0.6 + uncached / 2600, 0.7, 5);
    this.pf = {
      walls,
      total: walls.reduce((a, w) => a + w.tokens, 0),
      cachedTok: walls.filter((w) => w.cached).reduce((a, w) => a + w.tokens, 0),
      crunched: 0,
      speedMul: (1 + Math.log10(1 + (power || 0)) * 0.22) * drill,
      dps: Math.max(150, uncached / expected),
      done: false,
      cascadeT: 0,
      drillX: -60,
      born: this.t,
      allBroken: false,
      hot: [], // the HOT walls after the planned ones (spawnHot)
      heat: 0, // how many HOT walls came so far
      boost: 0, // 0..1: overboost built up by tapping/holding (surges drill forward, speeds spin & jet)
      spinPhase: 0, // accumulated flute rotation phase [0..1) so speed changes never jump
      spinRate: 14, // spiral cycles/sec (14 normal -> ~44 at full boost)
      speedOffset: 0, // accumulated speed-line offset (accelerates smoothly with boost)
      layoutW: 0,
    };
    this.layoutWalls();
    if (this.theaterBusy()) this.request('prefill');
    else {
      this.lockUntil = 0;
      this.setScene('prefill');
    }
  }

  prefillEnd() {
    const P = this.pf;
    if (!P || P.done) return;
    P.done = true;
    P.cascadeT = 0.05;
    P.firstAt = this.t;
    if (this.scene === 'prefill') this.sfx.firstToken();
    const left = P.walls.filter((w) => !w.broken).length + P.hot.length;
    this.lockUntil = this.t + 0.35 + left * 0.08;
    // the prefill is over: the model has started its answer. The first token we can show may come much later
    // (a thinking block without text), so this is not called FIRST TOKEN (main.js logs that when it arrives)
    if (this.scene === 'prefill') this.pop(this.w / 2, this.h * 0.2, 'PREFILL CLEAR!', C.lemon, 24);
  }

  layoutWalls() {
    const P = this.pf;
    const W = this.w;
    if (!P || !(W > 0)) return;
    P.layoutW = W;
    const raw = P.walls.map((w) => clamp(14 + Math.log2(1 + w.tokens) * 5, 18, 74));
    const gap = 12;
    const avail = W * 0.62;
    const sum = raw.reduce((a, b) => a + b, 0) + gap * Math.max(0, raw.length - 1);
    const k = sum > avail ? avail / sum : 1;
    let x = W * 0.32;
    P.walls.forEach((w, i) => {
      w.x = x;
      w.w = raw[i] * k;
      x += w.w + gap * k;
    });
  }

  // the wall the drill is on: the first planned wall still standing, then the HOT walls
  prefillWall() {
    const P = this.pf;
    if (!P) return null;
    return P.walls.find((w) => !w.broken) || P.hot[0] || null;
  }

  // the planned walls are all broken and the prefill still runs: HOT walls come from the right, one after
  // another, each thicker and hotter than the last, so the drill never stops at a wall that does not break.
  // The n-th takes the drill 0.45 × 1.2^n s (2.4 s at most) without taps; it is wider (96 px at most) and its
  // colour goes from red to orange to yellow to white.
  spawnHot() {
    const P = this.pf;
    const n = P.heat++;
    const secs = Math.min(2.4, 0.45 * Math.pow(1.2, n));
    const hp = P.dps * P.speedMul * secs;
    const last = P.hot[P.hot.length - 1];
    P.hot.push({
      hot: true,
      n,
      label: `HOT ${n + 1}`,
      tokens: 0,
      cached: false,
      maxHp: hp,
      hp,
      color: `hsl(${Math.min(55, n * 5)},95%,${Math.min(90, 45 + n * 3.5)}%)`,
      broken: false,
      flash: 0,
      cracks: makeCracks(),
      x: Math.max(this.w + 12, last ? last.x + last.w + 10 : 0),
      w: Math.min(96, 24 + n * 6),
    });
  }

  damageWall(w, dmg) {
    const P = this.pf;
    const before = w.hp;
    w.hp = Math.max(0, w.hp - dmg);
    if (!w.hot) P.crunched += before - w.hp;
    if (w.hp <= 0) this.breakWall(w);
  }

  breakWall(w) {
    if (w.broken) return;
    const P = this.pf;
    if (!w.hot) P.crunched += w.hp;
    w.hp = 0;
    w.broken = true;
    if (w.hot) {
      if (P.boost > 0.05 && w.x - 4 > P.drillX) P.drillX = Math.min(this.w * 0.74, w.x - 4);
      P.hot.splice(P.hot.indexOf(w), 1);
    } else if (P.drillX < w.x - 4) {
      P.drillX = w.x - 4;
    }
    const top = this.h * 0.2;
    const bottom = this.h - 18;
    const cx = w.x + w.w / 2;
    const cy = (top + bottom) / 2;
    if (this.scene !== 'prefill') return; // hidden behind another scene: break silently
    if (w.hot) {
      // a HOT wall bursts into embers; the drill goes on into the next one
      const q = Math.min(10, w.n);
      this.spawn(cx, cy, 30 + q * 3, { kind: 'debris', colors: [w.color, '#ff3b5c', '#2b1d4a', '#fff3c4'], speed: 360 + q * 20, size: 4, g: 900, life: 1.4, angle: 0, spread: Math.PI * 1.4, w: w.w, h: bottom - top });
      this.spawn(cx, cy, 16 + q * 2, { colors: ['#fff3c4', '#ffd23f', '#ff8a3d'], speed: 260, g: -60, life: 0.9, size: 2, angle: -Math.PI / 2, spread: 2.2, w: w.w, h: bottom - top });
      this.sfx.wallBreak(false);
      this.shake = Math.max(this.shake, 6 + q * 0.6);
      this.ring(cx, cy, 60 + q * 8, w.color, 0.35, 4);
      this.pop(cx, top - 10, w.label, w.color, 15 + Math.min(8, q));
      return;
    }
    this.spawn(cx, cy, w.cached ? 40 : 34, {
      kind: w.cached ? 'spark' : 'debris',
      colors: w.cached ? [C.cyan, '#fff', '#bdf3ff'] : [w.color, '#2b1d4a', C.ink],
      speed: w.cached ? 300 : 340,
      size: w.cached ? 2 : 4,
      g: w.cached ? 300 : 900,
      life: w.cached ? 0.8 : 1.6,
      angle: 0,
      spread: Math.PI * 1.4,
      w: w.w,
      h: bottom - top,
    });
    this.sfx.wallBreak(w.cached);
    this.shake = Math.max(this.shake, w.cached ? 4 : 11);
    this.pop(cx, top - 10, w.cached ? 'CACHE HIT' : `-${fmt(w.tokens)}`, w.cached ? C.cyan : w.color, 15);
  }

  updatePrefill(dt) {
    const P = this.pf;
    if (P.layoutW !== this.w) this.layoutWalls();
    P.walls.forEach((w) => (w.flash = Math.max(0, w.flash - dt * 4)));
    P.hot.forEach((w) => (w.flash = Math.max(0, w.flash - dt * 4)));
    // overboost decays smoothly once tapping/holding stops; spin & speed lines integrate continuously
    const holding = !!(this.hold && this.scene === 'prefill');
    P.boost = Math.max(0, P.boost - dt * (holding ? 0.3 : 0.95));
    const heatSpin = P.hot.length ? Math.min(6, P.heat * 0.6) : 0;
    const targetRate = 14 + heatSpin + P.boost * (this.reduceMotion ? 10 : 30);
    P.spinRate += (targetRate - P.spinRate) * Math.min(1, dt * 12);
    P.spinPhase = (P.spinPhase + dt * P.spinRate) % 1;
    P.speedOffset += dt * (700 + P.boost * 1100);

    const planned = P.walls.some((w) => !w.broken);
    // past the planned walls and the prefill goes on: three HOT walls are always on the way
    if (!P.done && !planned) while (P.hot.length < 3) this.spawnHot();
    if (P.hot.length) {
      const minHotX = this.w * 0.36;
      const maxHotX = this.w * 0.74;
      const anchorX = clamp(this.w * (0.42 + P.boost * 0.3), minHotX, maxHotX);
      if (!planned) {
        const front = P.hot[0];
        const frontGoal = clamp(front.x - 4, minHotX, maxHotX);
        if (P.boost > 0.05 && frontGoal > P.drillX) {
          // overboosted drill surges right into the newly exposed HOT wall face
          P.drillX += (frontGoal - P.drillX) * Math.min(1, dt * (10 + P.boost * 26));
        } else if (P.drillX > anchorX) {
          // as boost fades (or right after planned walls), glide smoothly back toward anchorX
          P.drillX += (anchorX - P.drillX) * Math.min(1, dt * (P.boost > 0.05 ? 3 : 1.8));
        } else if (P.drillX < minHotX) {
          P.drillX += (anchorX - P.drillX) * Math.min(1, dt * 4);
        }
      }
      const wallSlide = 9 + P.boost * 12;
      let tx = Math.min(maxHotX, P.drillX) + 4;
      for (const w of P.hot) {
        w.x += (tx - w.x) * Math.min(1, dt * wallSlide);
        tx = w.x + w.w + 10;
      }
    }
    const cur = this.prefillWall();
    if (!cur) {
      P.allBroken = true;
      P.drillX += dt * (900 + P.boost * 450);
      return;
    }
    const target = cur.x - 4;
    if (!cur.hot) {
      const chase = P.done ? 18 : 10 + P.boost * 24;
      P.drillX += (target - P.drillX) * Math.min(1, dt * chase);
    }
    if (P.done) {
      P.cascadeT -= dt;
      if (P.cascadeT <= 0) {
        this.breakWall(cur);
        P.cascadeT = 0.08;
      }
      return;
    }
    if (Math.abs(P.drillX - target) > 12) return;
    const dmg = (cur.cached ? cur.maxHp * 4 + 500 : P.dps * P.speedMul) * dt;
    this.damageWall(cur, dmg);
    cur.flash = Math.max(cur.flash, 0.15);
    if (this.scene === 'prefill') {
      if (!cur.cached) this.sfx.grind();
      else this.sfx.wallHit(true);
      const heat = cur.hot ? Math.min(6, 1 + cur.n * 0.5) : 0;
      const midY = this.h * 0.2 + (this.h - 38 - this.h * 0.2) / 2;
      this.spawn(cur.x, midY + (Math.random() - 0.5) * 16, 2 + Math.round(heat + P.boost * 3), {
        colors: cur.hot ? ['#fff3c4', '#ffd23f', cur.color] : [C.lemon, C.orange, '#fff'],
        speed: 260 + heat * 30 + P.boost * 110,
        angle: Math.PI,
        spread: 1.6,
        g: 500,
        life: 0.35,
        size: 1.6 + P.boost * 0.4,
      });
      if (P.boost > 0.18 && !this.reduceMotion && Math.random() < 0.55) {
        this.spawn(P.drillX - 64, midY + (Math.random() - 0.5) * 10, 1 + Math.round(P.boost * 2), {
          colors: ['#fff3c4', C.lemon, C.orange, C.pink],
          speed: 220 + P.boost * 180,
          angle: Math.PI,
          spread: 0.35,
          g: 0,
          life: 0.22,
          size: 1.7,
        });
      }
    }
  }

  clickPrefill(x, y, crit) {
    const P = this.pf;
    if (!P) return 0;
    if (P.layoutW !== this.w) this.layoutWalls();
    P.boost = Math.min(1, P.boost + (crit ? 0.42 : 0.24));
    const cur = this.prefillWall();
    const drill = this.econ.effect('drill');
    if (cur) {
      const maxHotX = this.w * 0.74;
      if (cur.hot) {
        // keep the wall being hit reachable within the right-edge clamp so the drill tip stays locked on its face
        if (cur.x - 4 > maxHotX) {
          const shift = cur.x - (maxHotX + 4);
          for (const w of P.hot) w.x -= shift;
        }
        const goal = clamp(cur.x - 4, this.w * 0.36, maxHotX);
        P.drillX += (goal - P.drillX) * 0.8;
      } else {
        const goal = cur.x - 4;
        P.drillX += (goal - P.drillX) * 0.75;
      }
      const hitX = cur.x;
      const hitY = this.h * 0.2 + (this.h - 18 - this.h * 0.2) / 2;
      this.damageWall(cur, (cur.maxHp * (cur.hot ? 0.12 : 0.08) + 30) * drill * (crit ? 4 : 1));
      cur.flash = 1;
      this.sfx.wallHit(cur.cached, true);
      this.shake = Math.max(this.shake, crit ? 9 : 4);
      // sparks burst from the drill tip / wall face and thruster exhaust behind the drill
      this.spawn(hitX, hitY + (Math.random() - 0.5) * 20, crit ? 24 : 12, {
        colors: cur.hot ? ['#fff3c4', '#ffd23f', cur.color, '#ffffff'] : [C.lemon, C.orange, '#fff', C.pink],
        speed: crit ? 420 : 320,
        angle: Math.PI,
        spread: 1.8,
        g: 550,
        life: crit ? 0.55 : 0.4,
        size: crit ? 2.4 : 1.8,
      });
      if (!this.reduceMotion) {
        this.spawn(P.drillX - 64, hitY + (Math.random() - 0.5) * 10, crit ? 14 : 6, {
          colors: ['#fff3c4', C.lemon, C.orange, C.pink],
          speed: crit ? 380 : 280,
          angle: Math.PI,
          spread: 0.45,
          g: 0,
          life: 0.26,
          size: 2,
        });
      }
    } else {
      this.spawn(x, y, crit ? 26 : 10, { colors: [C.lemon, C.orange, '#fff'], speed: 300, g: 600, life: 0.5 });
    }
    return Math.ceil(2 * drill);
  }

  drawPrefill(g) {
    const P = this.pf;
    if (!P) return;
    this.layoutWalls();
    const H = this.h;
    const top = H * 0.2;
    const bottom = H - 18;
    const hgt = bottom - top;

    g.fillStyle = 'rgba(255,255,255,0.05)';
    g.fillRect(0, bottom, this.w, 1);

    // HOT walls or overboost: speed lines rush past from right to left and a glow builds at the drill tip
    const boost = P.boost || 0;
    if ((P.hot.length || boost > 0.12) && !this.reduceMotion) {
      const heat = Math.min(1, (P.hot.length ? 0.3 + P.heat * 0.07 : 0) + boost * 0.55);
      g.save();
      g.globalCompositeOperation = 'lighter';
      const glow = g.createRadialGradient(P.drillX, top + hgt / 2, 0, P.drillX, top + hgt / 2, hgt * (0.45 + heat * 0.45));
      glow.addColorStop(0, `rgba(255,175,90,${0.36 * heat})`);
      glow.addColorStop(1, 'rgba(255,60,40,0)');
      g.fillStyle = glow;
      g.fillRect(0, top - 20, this.w, hgt + 40);
      g.strokeStyle = `rgba(255,205,140,${0.16 + 0.26 * heat})`;
      g.lineWidth = 1.3 + boost * 0.8;
      const lineCount = 10 + Math.round(boost * 8);
      for (let i = 0; i < lineCount; i++) {
        const len = 30 + ((i * 37) % 50) + boost * 36;
        const x = this.w + 40 - ((P.speedOffset * (1 + (i % 5) * 0.08) + i * 173) % (this.w + 140));
        const y = top + (((i * 61) % 100) / 100) * hgt;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + len, y);
        g.stroke();
      }
      g.restore();
    }

    for (const w of P.hot.length ? P.walls.concat(P.hot) : P.walls) {
      if (w.broken) continue;
      const dmg = 1 - w.hp / w.maxHp;
      g.save();
      if (w.hot) {
        // a HOT wall: glowing bricks, darker at the back (outer glow rect replaces per-wall shadowBlur)
        const glowPad = 4 + Math.min(6, w.n * 0.6);
        g.fillStyle = w.color;
        g.globalAlpha = 0.22;
        g.fillRect(w.x - glowPad, top - glowPad * 0.5, w.w + glowPad * 2, hgt + glowPad);
        g.globalAlpha = 1;
        const grad = g.createLinearGradient(w.x, 0, w.x + w.w, 0);
        grad.addColorStop(0, '#fff3c4');
        grad.addColorStop(0.15, w.color);
        grad.addColorStop(1, '#4a0f1c');
        g.fillStyle = grad;
        g.fillRect(w.x, top, w.w, hgt);
        g.strokeStyle = 'rgba(40,0,10,0.45)';
        g.lineWidth = 1;
        g.beginPath();
        for (let y = top + 14, row = 0; y < bottom; y += 14, row++) {
          g.moveTo(w.x, y);
          g.lineTo(w.x + w.w, y);
          const off = row % 2 ? w.w * 0.5 : w.w * 0.25;
          g.moveTo(w.x + off, y - 14);
          g.lineTo(w.x + off, y);
        }
        g.stroke();
      } else if (w.cached) {
        g.fillStyle = 'rgba(79,216,255,0.13)';
        g.fillRect(w.x, top, w.w, hgt);
        g.strokeStyle = 'rgba(79,216,255,0.85)';
        g.lineWidth = 1.5;
        g.strokeRect(w.x + 0.5, top + 0.5, w.w - 1, hgt - 1);
        g.strokeStyle = 'rgba(255,255,255,0.35)';
        g.beginPath();
        g.moveTo(w.x + w.w * 0.2, top + 6);
        g.lineTo(w.x + w.w * 0.75, top + hgt * 0.45);
        g.stroke();
      } else {
        const grad = g.createLinearGradient(w.x, 0, w.x + w.w, 0);
        grad.addColorStop(0, w.color);
        grad.addColorStop(1, '#2a1a4d');
        g.fillStyle = grad;
        g.fillRect(w.x, top, w.w, hgt);
        g.strokeStyle = 'rgba(11,7,23,0.45)';
        g.lineWidth = 1;
        g.beginPath();
        for (let y = top + 14, row = 0; y < bottom; y += 14, row++) {
          g.moveTo(w.x, y);
          g.lineTo(w.x + w.w, y);
          const off = row % 2 ? w.w * 0.5 : w.w * 0.25;
          g.moveTo(w.x + off, y - 14);
          g.lineTo(w.x + off, y);
        }
        g.stroke();
      }
      const n = Math.ceil(dmg * w.cracks.length);
      // a HOT wall's cracks glow; on the white-hot ones they are dark, to be seen
      g.strokeStyle = w.hot ? (w.n >= 8 ? '#8a2a10' : '#fff3c4') : w.cached ? 'rgba(255,255,255,0.8)' : '#0b0717';
      g.lineWidth = 1.6;
      for (let i = 0; i < n; i++) {
        const pts = w.cracks[i];
        g.beginPath();
        pts.forEach(([px, py], k) => (k ? g.lineTo(w.x + px * w.w, top + py * hgt) : g.moveTo(w.x + px * w.w, top + py * hgt)));
        g.stroke();
      }
      if (w.flash > 0) {
        g.fillStyle = `rgba(255,255,255,${w.flash * 0.55})`;
        g.fillRect(w.x, top, w.w, hgt);
      }
      // hp bar + labels
      g.fillStyle = 'rgba(255,255,255,0.12)';
      g.fillRect(w.x, top - 8, w.w, 3);
      g.fillStyle = w.cached ? C.cyan : w.color;
      g.fillRect(w.x, top - 8, w.w * (w.hp / w.maxHp), 3);
      g.fillStyle = C.dim;
      g.font = `9px ${FONT_MONO}`;
      g.textAlign = 'center';
      if (!w.hot) g.fillText(fmt(w.tokens), w.x + w.w / 2, top - 13);
      g.translate(w.x + w.w / 2, top + hgt / 2);
      g.rotate(-Math.PI / 2);
      g.font = `${Math.round(clamp(w.w * 0.42, 9, 14))}px ${FONT_DISPLAY}`;
      g.fillStyle = w.cached ? '#dff8ff' : '#0b0717';
      g.textBaseline = 'middle';
      g.fillText(w.cached ? `${w.label} ✧` : w.label, 0, 0);
      g.restore();
    }

    // drill
    const cy = top + hgt / 2;
    const jitter = P.done || P.allBroken || this.reduceMotion ? 0 : 1 + boost * 0.8;
    const jx = jitter ? (Math.random() - 0.5) * 3 * jitter : 0;
    const jy = jitter ? (Math.random() - 0.5) * 2 * jitter : 0;
    const tipX = P.drillX + jx;
    g.save();
    g.translate(tipX, cy + jy);
    // rear overboost jet flame (scales smoothly with P.boost)
    const jetLen = 10 + boost * (this.reduceMotion ? 10 : 34) + (this.reduceMotion ? 0 : Math.random() * (6 + boost * 12));
    const jetHalf = 6 + boost * 5;
    g.beginPath();
    g.moveTo(-62, -jetHalf);
    g.lineTo(-62 - jetLen, 0);
    g.lineTo(-62, jetHalf);
    g.closePath();
    g.fillStyle = boost > 0.35 ? `rgba(255,120,60,${0.55 + boost * 0.35})` : 'rgba(255,225,79,0.5)';
    g.fill();
    if (boost > 0.15) {
      g.beginPath();
      g.moveTo(-62, -jetHalf * 0.55);
      g.lineTo(-62 - jetLen * 0.68, 0);
      g.lineTo(-62, jetHalf * 0.55);
      g.closePath();
      g.fillStyle = `rgba(255,248,200,${0.5 + boost * 0.45})`;
      g.fill();
    }
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(-44, -15);
    g.lineTo(-44, 15);
    g.closePath();
    g.strokeStyle = boost > 0.55 ? C.lemon : C.pink;
    g.globalAlpha = 0.28 + boost * 0.36;
    g.lineWidth = 8 + boost * 6;
    g.stroke();
    g.globalAlpha = 1;
    g.fillStyle = C.pink;
    g.fill();
    if (boost > 0.2) {
      // white-hot nose glow as the drill overboosts
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(-22, -7.5);
      g.lineTo(-22, 7.5);
      g.closePath();
      g.fillStyle = `rgba(255,245,196,${boost * 0.48})`;
      g.fill();
    }
    g.strokeStyle = '#0b0717';
    g.lineWidth = 2;
    const phase = P.spinPhase || 0;
    for (let i = 0; i < 4; i++) {
      const x = -44 + ((i + phase) / 4) * 44;
      const hh = 15 * (1 - (x + 44) / 44) + 1;
      g.beginPath();
      g.moveTo(x, -hh);
      g.lineTo(x + 5, hh);
      g.stroke();
    }
    if (boost > 0.35 && !this.reduceMotion) {
      // bright high-speed spin sheen along the flutes
      g.strokeStyle = `rgba(255,248,210,${(boost - 0.35) * 0.85})`;
      g.lineWidth = 1.4;
      const hiPhase = (phase + 0.5) % 1;
      for (let i = 0; i < 4; i++) {
        const x = -44 + ((i + hiPhase) / 4) * 44;
        const hh = 14 * (1 - (x + 44) / 44);
        g.beginPath();
        g.moveTo(x, -hh);
        g.lineTo(x + 4, hh);
        g.stroke();
      }
    }
    g.fillStyle = C.lemon;
    g.fillRect(-62, -10, 18, 20);
    g.restore();

    // HUD
    g.textAlign = 'left';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.orange;
    g.fillText('BREAKTHROUGH', 12, 24);
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`CRUNCH ${fmt(P.crunched)} / ${fmt(P.total)} tok · DRILL x${P.speedMul.toFixed(2)}${P.heat ? ` · HOT ${P.heat}` : ''}`, 12, 40);
    if (P.cachedTok) g.fillText(`GLASS ✧ = likely prefix-cache hit (${fmt(P.cachedTok)} tok)`, 12, 53);
    // what a tap does is said under the arena (syncTapHint)
  }
}
