// The ARENA's THINKING scene, DEEP DIVE (Issue #8: moved from arena.js as it was). arena.js adds these methods to
// Arena with mixin(Arena, ArenaThink): `this` is the Arena.
import { C, FONT_MONO, fmt, FONT_DISPLAY } from './theme.js';
import { TAU, THINK_SPIN, clamp, pick, ease } from './arena-common.js';

export class ArenaThink {
  // ── thinking: deep dive ─────────────────────────────────────────────
  ensureThink() {
    // open / startedAt / blockTok: the thinking block in progress (main.js: thinkStart / thinkEnd) and its tokens
    // spin: the extra turn speed (rad/s) that taps add (THINK_SPIN)
    if (!this.th) this.th = { nodes: [], tokens: 0, text: '', rot: 0, energy: 0, acc: 0, buf: '', seen: new Map(), pending: [], words: [], nextWord: 0, insights: 0, milestone: 0, open: false, startedAt: 0, blockTok: 0, pulseN: 0, coreHit: 0, spin: 0 };
    return this.th;
  }

  // a thinking block began (thinking.start). Its text may never come (Opus 5.5 sends none): then the scene
  // shows how long it has been thinking instead of a growing constellation
  // since: seconds it has already been thinking (joining a running turn); text: some of its text came already
  thinkStart({ since = 0, text = false } = {}) {
    const T = this.ensureThink();
    if (T.open) return;
    T.open = true;
    T.startedAt = this.t - since;
    T.blockTok = text ? 1 : 0;
    T.pulseN = Math.floor(since / 2.5);
  }

  thinkEnd() {
    const T = this.th;
    if (!T || !T.open) return;
    T.open = false;
    T.lastSecs = this.t - T.startedAt;
  }

  // the block in progress has sent no text so far
  get thinkBlind() {
    const T = this.th;
    return !!(T && T.open && T.blockTok === 0);
  }

  // pull content words out of the reasoning stream: kanji compounds, katakana words,
  // identifiers / paths. Only words that are already complete (not cut at the chunk edge).
  harvestWords(T) {
    const STOP = new Set(['that', 'this', 'with', 'from', 'have', 'will', 'then', 'them', 'what', 'when', 'which', 'there', 'their', 'about', 'would', 'could', 'should', 'into', 'your', 'just', 'like', 'more', 'some', 'also', 'need', 'make', 'want']);
    const re = /[\u4E00-\u9FFF\u3005]{2,}|[\u30A0-\u30FF\u30FC]{3,}|[A-Za-z_][A-Za-z0-9_./-]{3,}/g;
    let m;
    let consumed = 0;
    while ((m = re.exec(T.buf))) {
      const end = m.index + m[0].length;
      if (end >= T.buf.length) break; // may continue in the next chunk
      consumed = end;
      const w = m[0].replace(/[./-]+$/, '');
      if (w.length < 2 || STOP.has(w.toLowerCase())) continue;
      const last = T.seen.get(w);
      if (last != null && this.t - last < 8) continue;
      T.seen.set(w, this.t);
      T.pending.push(w.length > 18 ? `${w.slice(0, 17)}…` : w);
    }
    if (consumed) T.buf = T.buf.slice(consumed);
    if (T.buf.length > 80) T.buf = T.buf.slice(-40);
    if (T.pending.length > 12) T.pending.splice(0, T.pending.length - 12);
    if (T.seen.size > 300) T.seen = new Map([...T.seen].slice(-150));
  }

  thinkDelta(text, tok) {
    const T = this.ensureThink();
    if (!T.open) this.thinkStart();
    T.blockTok += tok;
    T.tokens += tok;
    T.text = (T.text + text).slice(-320);
    T.buf += text;
    this.harvestWords(T);
    T.energy = Math.min(1, T.energy + tok * 0.035);
    // insight milestones: thresholds double so long reasoning doesn't spam
    const MS = [120, 360, 800, 1600, 3200];
    if (T.milestone < MS.length && T.tokens >= MS[T.milestone]) {
      const NAMES = ['INSIGHT!', 'DEEP INSIGHT!!', 'EPIPHANY!!!', 'GALAXY BRAIN!!!', 'ENLIGHTENMENT!!!!'];
      const LV = [1, 1, 2, 2, 3];
      const i = T.milestone++;
      const R = Math.min(this.w * 0.42, this.h * 0.42);
      this.celebrate(LV[i], NAMES[i], { sub: `${fmt(T.tokens)} tok · ${T.insights} ideas`, color: C.grape, x: this.w / 2, y: this.h * 0.5, kind: 'think' });
      this.ring(this.w / 2, this.h * 0.5, R, C.grape, 0.5, 5);
    }
    T.acc += tok;
    let spawned = 0;
    while (T.acc >= 2 && spawned < 4) {
      T.acc -= 2;
      spawned++;
      const u = Math.random() * 2 - 1;
      const a = Math.random() * TAU;
      const r = 0.3 + Math.random() * 0.7;
      const s = Math.sqrt(1 - u * u);
      T.nodes.push({ x: r * s * Math.cos(a), y: r * u, z: r * s * Math.sin(a), born: this.t, color: pick([C.cyan, C.grape, C.mint, C.pink, '#ffffff']), sx: 0, sy: 0, p: 1 });
      if (T.nodes.length > 240) T.nodes.shift();
      if (this.scene === 'think') this.sfx.thinkDrop();
    }
  }

  updateThink(dt) {
    const T = this.th;
    T.rot += dt * (0.22 + T.energy * 0.9 + T.spin);
    T.spin *= Math.pow(0.5, dt / THINK_SPIN.half);
    T.energy *= Math.pow(0.55, dt);
    T.coreHit = Math.max(0, T.coreHit - dt * 3);
    // thinking without text: the core keeps breathing, and every 2.5 s a pulse (a soft ping and a ring)
    if (this.thinkBlind && this.scene === 'think') {
      const el = this.t - T.startedAt;
      if (!this.reduceMotion) T.energy = Math.max(T.energy, 0.22 + 0.12 * Math.sin(el * 2.4));
      const n = Math.floor(el / 2.5);
      if (n > T.pulseN) {
        T.pulseN = n;
        this.sfx.thinkPulse(n);
        if (!this.reduceMotion) this.ring(this.w / 2, this.h * 0.5, Math.min(this.w, this.h) * 0.36, C.grape, 1.1, 2);
      }
    }
    if (this.scene === 'think') this.sfx.humLevel(T.energy, T.spin / THINK_SPIN.max);
    // release harvested words one at a time; they spiral into the core and get absorbed
    if (T.pending.length && this.t >= T.nextWord && T.words.length < 9) {
      T.nextWord = this.t + 0.22;
      T.words.push({ text: T.pending.shift(), a: Math.random() * TAU, born: this.t, dur: 1.6 + Math.random() * 0.6, spin: (Math.random() < 0.5 ? -1 : 1) * (1.2 + Math.random()), color: pick([C.cyan, C.mint, C.lemon, C.pink, '#ffffff']) });
    }
    for (let i = T.words.length - 1; i >= 0; i--) {
      const w = T.words[i];
      if (this.t - w.born < w.dur) continue;
      T.words.splice(i, 1);
      T.insights++;
      T.energy = Math.min(1, T.energy + 0.25);
      if (this.scene === 'think') {
        this.sfx.thinkAbsorb();
        this.spawn(this.w / 2, this.h * 0.5, 10, { colors: [w.color, '#fff'], speed: 160, g: 0, life: 0.5 });
      }
    }
  }

  // a star near the finger pops (worth 2); anywhere else the tap goes to the core in the middle, which flares.
  // Every tap also spins the network faster (THINK_SPIN); when the taps stop it slows down again.
  clickThink(x, y, star = null) {
    const T = this.ensureThink();
    T.spin = Math.min(this.reduceMotion ? 1 : THINK_SPIN.max, T.spin + THINK_SPIN.add + T.spin * THINK_SPIN.grow);
    // Outside the 2D view drawThink never projects the stars. A dedicated
    // 3D button selects its actual star, even when every sx/sy is zero.
    let best = star ? T.nodes.indexOf(star) : -1;
    let bd = 34 * 34;
    if (!star) T.nodes.forEach((n, i) => {
      const d = (n.sx - x) ** 2 + (n.sy - y) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    const insight = this.econ.effect('insight');
    if (best < 0) {
      const cx = this.w / 2;
      const cy = this.h * 0.5;
      T.energy = Math.min(1, T.energy + 0.2);
      T.coreHit = 1;
      this.spawn(cx, cy, 14, { colors: [C.grape, C.cyan, '#fff'], speed: 200, g: 0, life: 0.5 });
      if (!this.reduceMotion) this.ring(cx, cy, Math.min(this.w, this.h) * 0.25, C.grape, 0.4, 3);
      return { base: Math.ceil(2 * insight) };
    }
    const n = T.nodes.splice(best, 1)[0];
    this.spawn(n.sx, n.sy, 16, { colors: [n.color, '#fff'], speed: 180, g: 0, life: 0.6 });
    this.sfx.pop();
    return { base: Math.ceil(3 * insight) };
  }

  drawThink(g) {
    const T = this.th;
    if (!T) return;
    const { w: W, h: H } = this;
    const cx = W / 2;
    const cy = H * 0.5;
    const R = Math.min(W * 0.42, H * 0.42);
    const pulse = 0.85 + T.energy * 0.5 + 0.06 * Math.sin(this.t * 4);

    const gr = R * 0.75 * pulse;
    const glow = g.createRadialGradient(cx, cy, 0, cx, cy, gr);
    glow.addColorStop(0, 'rgba(163,123,255,0.55)');
    glow.addColorStop(0.4, 'rgba(163,123,255,0.12)');
    glow.addColorStop(1, 'rgba(163,123,255,0)');
    g.fillStyle = glow;
    g.fillRect(cx - gr, cy - gr, gr * 2, gr * 2);

    g.save();
    g.strokeStyle = 'rgba(163,123,255,0.18)';
    g.lineWidth = 1;
    for (let i = 0; i < 2; i++) {
      g.beginPath();
      g.ellipse(cx, cy, R * (0.9 - i * 0.25), R * 0.22, T.rot * (i ? -0.7 : 0.5) + i, 0, TAU);
      g.stroke();
    }
    g.restore();

    const cosR = Math.cos(T.rot);
    const sinR = Math.sin(T.rot);
    const tilt = 0.42;
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);
    for (const n of T.nodes) {
      const x1 = n.x * cosR - n.z * sinR;
      const z1 = n.x * sinR + n.z * cosR;
      const y1 = n.y * cosT - z1 * sinT;
      const z2 = n.y * sinT + z1 * cosT;
      n.p = 2.4 / (2.4 + z2);
      n.sx = cx + x1 * R * n.p;
      n.sy = cy + y1 * R * n.p;
    }
    g.save();
    g.globalCompositeOperation = 'lighter';
    // spun fast by taps: each star leaves a streak back along its turn
    if (T.spin > 1.2 && !this.reduceMotion && T.nodes.length) {
      const lag = Math.min(0.7, T.spin * 0.06);
      const cosB = Math.cos(T.rot - lag);
      const sinB = Math.sin(T.rot - lag);
      g.strokeStyle = `rgba(200,180,255,${Math.min(0.5, (T.spin - 1.2) * 0.08)})`;
      g.lineWidth = 1.5;
      g.beginPath();
      for (const n of T.nodes) {
        const x1 = n.x * cosB - n.z * sinB;
        const z1 = n.x * sinB + n.z * cosB;
        const y1 = n.y * cosT - z1 * sinT;
        const p = 2.4 / (2.4 + n.y * sinT + z1 * cosT);
        g.moveTo(n.sx, n.sy);
        g.lineTo(cx + x1 * R * p, cy + y1 * R * p);
      }
      g.stroke();
    }
    // Batch constellation edges into 3 depth alpha bands (~6 stroke calls instead of ~320 per frame)
    if (T.nodes.length > 1) {
      g.lineWidth = 1;
      const bands = [0.75, 1.05, 1.45];
      for (let bi = 0; bi < 3; bi++) {
        const lo = bi === 0 ? -1 : bi === 1 ? 0.88 : 1.2;
        const hi = bi === 0 ? 0.88 : bi === 1 ? 1.2 : 99;
        g.strokeStyle = `rgba(160,200,255,${(0.22 * bands[bi]).toFixed(2)})`;
        g.beginPath();
        let any = false;
        for (let i = 1; i < T.nodes.length; i++) {
          const a = T.nodes[i];
          if (a.p < lo || a.p >= hi) continue;
          const b = T.nodes[i - 1];
          g.moveTo(a.sx, a.sy);
          g.lineTo(b.sx, b.sy);
          any = true;
        }
        if (any) g.stroke();
      }
      g.strokeStyle = 'rgba(255,120,200,0.13)';
      g.beginPath();
      let anySkip = false;
      for (let i = 3; i < T.nodes.length; i += 3) {
        const a = T.nodes[i];
        const c = T.nodes[i - 3];
        g.moveTo(a.sx, a.sy);
        g.lineTo(c.sx, c.sy);
        anySkip = true;
      }
      if (anySkip) g.stroke();
    }
    for (let i = 0; i < T.nodes.length; i++) {
      const n = T.nodes[i];
      const age = this.t - n.born;
      if (age < 0.35) {
        g.strokeStyle = `rgba(255,255,255,${0.5 * (1 - age / 0.35)})`;
        g.beginPath();
        g.moveTo(cx, cy);
        g.lineTo(n.sx, n.sy);
        g.stroke();
      }
      const size = (1.1 + 1.9 * n.p) * (age < 0.3 ? 1 + (1 - age / 0.3) * 3 : 1);
      g.fillStyle = n.color;
      g.globalAlpha = 0.55 + 0.45 * n.p;
      g.beginPath();
      g.arc(n.sx, n.sy, size, 0, TAU);
      g.fill();
    }
    g.restore();

    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(cx, cy, 4 + T.energy * 7 + T.coreHit * 5 + T.spin * 0.6, 0, TAU);
    g.fill();

    // a thinking block that sends no text: how long it has been thinking (the seconds only)
    if (this.thinkBlind) {
      const el = this.t - T.startedAt;
      g.save();
      if (!this.reduceMotion) {
        // a slow sweep around the core: it is still at work
        g.strokeStyle = 'rgba(163,123,255,0.7)';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(cx, cy, R * 0.32, el * 1.6, el * 1.6 + Math.PI * 0.6);
        g.stroke();
      }
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.font = `${Math.round(clamp(H * 0.075, 16, 26))}px ${FONT_DISPLAY}`;
      g.fillStyle = C.ink;
      g.fillText(`${el.toFixed(el < 10 ? 1 : 0)}s`, cx, cy + R * 0.32 + Math.round(clamp(H * 0.075, 16, 26)) + 6);
      g.restore();
    }

    // insight words spiralling into the core (the model's actual vocabulary)
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const w of T.words) {
      const k = clamp((this.t - w.born) / w.dur, 0, 1);
      const rr = R * 1.25 * (1 - ease(k)) + 6;
      const ang = w.a + w.spin * k * 2.2;
      const x = cx + Math.cos(ang) * rr;
      const y = cy + Math.sin(ang) * rr * 0.72;
      const alpha = Math.min(1, k / 0.12) * (k > 0.85 ? (1 - k) / 0.15 : 1);
      g.globalAlpha = alpha * 0.35;
      g.strokeStyle = w.color;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(cx + (x - cx) * 0.6, cy + (y - cy) * 0.6);
      g.stroke();
      g.globalAlpha = alpha;
      g.font = `${Math.round(10 + 5 * (1 - k))}px ${FONT_MONO}`;
      g.lineWidth = 3;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText(w.text, x, y);
      g.fillStyle = w.color;
      g.fillText(w.text, x, y);
    }
    g.restore();

    g.textAlign = 'left';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.grape;
    g.fillText('DEEP DIVE', 12, 24);
    g.textAlign = 'right';
    g.font = `11px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    g.fillText(`${fmt(T.tokens)} tok · ${T.insights} IDEAS`, W - 12, 24);

    // thought ticker (cached per text & width with binary search instead of linear measureText loop every frame)
    if (T.text) {
      g.font = `11px ${FONT_MONO}`;
      g.textAlign = 'right';
      g.fillStyle = 'rgba(246,239,255,0.75)';
      const maxW = W - 30;
      if (T._tickSrc !== T.text || T._tickW !== maxW) {
        const line = T.text.replace(/\s+/g, ' ');
        let s = line;
        if (s.length > 1 && g.measureText(s).width > maxW) {
          let lo = 1;
          let hi = s.length;
          let best = 1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (g.measureText(s.slice(-mid)).width <= maxW) {
              best = mid;
              lo = mid + 1;
            } else hi = mid - 1;
          }
          s = s.slice(-best);
        }
        T._tickSrc = T.text;
        T._tickW = maxW;
        T._tickOut = s;
      }
      g.fillText(T._tickOut, W - 12, H - 14);
      const fade = g.createLinearGradient(0, 0, W * 0.35, 0);
      fade.addColorStop(0, C.bg);
      fade.addColorStop(1, 'rgba(14,10,28,0)');
      g.fillStyle = fade;
      g.fillRect(0, H - 28, W * 0.35, 20);
    }
  }
}
