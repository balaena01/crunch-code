// The ARENA's DECODE scene, LOOT STREAM (Issue #8: moved from arena.js as it was). arena.js adds these methods to
// Arena with mixin(Arena, ArenaWrite): `this` is the Arena. celebrate() and loot(), which every scene uses, stay in
// arena.js.
import { C, fmt, FONT_DISPLAY, FONT_MONO } from './theme.js';
import { clamp, pick, TAU, drawGlow } from './arena-common.js';

export class ArenaWrite {
  // ── decode: loot stream ─────────────────────────────────────────────
  // Output glyphs rain down and turn into coins when they hit the pile.
  // A jackpot gauge fills toward the next payout (anticipation), rare lucky
  // gems drop at random (variable reward), and when the pile gets too tall
  // it CASHES OUT into the Cr counter.
  ensureWrite() {
    if (!this.wr) {
      this.wr = { falling: [], coins: [], cols: new Float32Array(48), peak: 0, tokens: 0, hist: [], loot: 0, lootShown: 0, nextJackpot: 90, lastJackpot: 0, jackpots: 0, cashouts: 0, glow: 0 };
    }
    return this.wr;
  }

  textDelta(text, tok, dopa = 0) {
    const Wr = this.ensureWrite();
    Wr.tokens += tok;
    Wr.loot += dopa;
    Wr.hist.push([this.t, tok]);
    const chars = Array.from(text).filter((c) => c.trim());
    for (let i = 0; i < Math.min(chars.length, 5); i++) {
      Wr.falling.push({ ch: chars[i], x: 0.06 + Math.random() * 0.88, y: -14 - Math.random() * 30, vy: 30 + Math.random() * 60, color: pick([C.mint, C.cyan, C.ink]), lucky: false });
    }
    if (Math.random() < 0.005) Wr.falling.push({ ch: '✦', x: 0.1 + Math.random() * 0.8, y: -20, vy: 10, color: C.grape, lucky: true });
    if (Wr.falling.length > 220) Wr.falling.splice(0, Wr.falling.length - 220);
    if (Wr.tokens >= Wr.nextJackpot) this.jackpot();
  }

  jackpot() {
    const Wr = this.wr;
    Wr.jackpots++;
    Wr.lastJackpot = Wr.nextJackpot;
    Wr.nextJackpot += 90 + Wr.jackpots * 30;
    Wr.glow = 1;
    const x = this.w / 2;
    const y = this.h * 0.42;
    this.sfx.jackpot();
    this.shake = Math.max(this.shake, 8);
    this.pop(x, y, `JACKPOT ×${Wr.jackpots}`, C.lemon, 26);
    // each jackpot in a turn escalates: JACKPOT → DOUBLE → TRIPLE → ...
    const JP = ['JACKPOT!', 'DOUBLE JACKPOT!!', 'TRIPLE JACKPOT!!!'];
    this.celebrate(Math.min(4, 1 + Wr.jackpots), JP[Wr.jackpots - 1] || `JACKPOT ×${Wr.jackpots}!!!!`, { sub: `+${fmt(Math.ceil(15 * Wr.jackpots * this.econ.effect('dividend')))} ◆`, color: '#ffd23f', rainbow: Wr.jackpots >= 4, x, y, kind: 'money', award: 'jackpot' });
    this.spawn(x, y, 50, { colors: [C.lemon, '#fff3a8', C.orange], speed: 420, g: 600, life: 1.4, kind: 'coin' });
    this.spawn(x, y, 30, { colors: [C.lemon, '#fff'], speed: 300, g: 100, life: 0.8 });
    this.loot(Math.ceil(15 * Wr.jackpots * this.econ.effect('dividend')), x, y, 12);
  }

  luckyLand(x, y) {
    this.sfx.lucky();
    this.pop(x, y - 18, 'LUCKY ✦ ×10', C.grape, 20);
    this.celebrate(2, 'LUCKY!', { sub: '✦ ×10', color: C.grape, x, y, kind: 'money' });
    this.spawn(x, y, 40, { colors: [C.grape, C.pink, '#fff'], speed: 300, g: 100, life: 0.9 });
    this.loot(Math.ceil(10 * this.econ.effect('dividend')), x, y, 6, C.grape);
  }

  cashOut() {
    const Wr = this.wr;
    const n = Wr.coins.length;
    Wr.cashouts++;
    const bonus = Math.ceil(n * 0.5 * this.econ.effect('dividend'));
    this.sfx.cashOut(Math.min(2, n / 300));
    for (const c of Wr.coins.filter((_, k) => k % 4 === 0)) {
      this.spawn(c.x * this.w, c.y, 1, { colors: ['#ffd23f', '#fff3a8'], speed: 380, g: -120, life: 1.0, kind: 'coin', angle: -Math.PI / 2, spread: 1.4 });
    }
    Wr.coins = [];
    Wr._hoardBaked = 0;
    if (Wr._hoard) Wr._hoard.g.clearRect(0, 0, Wr._hoard.c.width, Wr._hoard.c.height);
    Wr.cols.fill(0);
    Wr.peak = 0;
    Wr.glow = 1;
    this.pop(this.w / 2, this.h * 0.45, `CASH OUT! +${fmt(bonus)}`, C.lemon, 24);
    this.celebrate(3, 'CASH OUT!', { sub: `+${fmt(bonus)} ◆`, color: '#ffd23f', x: this.w / 2, y: this.h * 0.6, kind: 'money', award: 'cashout' });
    this.shake = Math.max(this.shake, 10);
    this.loot(bonus, this.w / 2, this.h * 0.7, 20);
  }

  updateWrite(dt) {
    const Wr = this.wr;
    const COLS = Wr.cols.length;
    const floorY = this.h - 18;
    Wr.glow = Math.max(0, Wr.glow - dt * 1.4);
    Wr.lootShown += (Wr.loot - Wr.lootShown) * Math.min(1, dt * 6);
    // The pile only changes when a coin lands. A resize can still lower the cash-out line.
    if (Wr.hist.length && this.t - Wr.hist[0][0] >= 1.2) Wr.hist = Wr.hist.filter(([t]) => this.t - t < 1.2);
    if (!Wr.falling.length && Wr.peak <= this.cashLine()) return;
    for (let i = Wr.falling.length - 1; i >= 0; i--) {
      const f = Wr.falling[i];
      f.vy += 900 * dt;
      f.y += f.vy * dt;
      const col = clamp(Math.floor(f.x * COLS), 0, COLS - 1);
      const topY = floorY - Wr.cols[col];
      if (f.y < topY) continue;
      Wr.falling.splice(i, 1);
      const cx = (col + 0.5) / COLS;
      if (f.lucky) {
        this.luckyLand(cx * this.w, topY);
        continue;
      }
      Wr.coins.push({ x: cx + (Math.random() - 0.5) * 0.014, y: topY, tilt: (Math.random() - 0.5) * 0.5, shade: Math.random(), born: this.t });
      Wr.cols[col] += 6;
      if (col > 0) Wr.cols[col - 1] = Math.max(Wr.cols[col - 1], Wr.cols[col] - 10);
      if (col < COLS - 1) Wr.cols[col + 1] = Math.max(Wr.cols[col + 1], Wr.cols[col] - 10);
      if (this.scene === 'write') {
        this.sfx.coinLand();
        if (Math.random() < 0.3) this.spawn(cx * this.w, topY, 2, { colors: [C.lemon, '#fff'], speed: 120, g: 400, life: 0.35, size: 1.4 });
      }
    }
    let peak = 0;
    for (let i = 0; i < COLS; i++) peak = Math.max(peak, Wr.cols[i]);
    Wr.peak = peak;
    if (peak > this.cashLine()) this.cashOut();
    if (Wr.coins.length > 1400) {
      Wr.coins.splice(0, 300);
      Wr._hoardBaked = 0;
      if (Wr._hoard) Wr._hoard.g.clearRect(0, 0, Wr._hoard.c.width, Wr._hoard.c.height);
    }
  }

  // pile height (px above the floor) that triggers a cash out
  cashLine() {
    return Math.max(60, (this.h - 90) * 0.3);
  }

  // the coins fall onto the hoard (they count toward the CASH OUT line); the coin sound is the TAP RUSH's
  clickWrite(x, y) {
    const Wr = this.ensureWrite();
    this.spawn(x, y, 10, { colors: [C.mint, C.lemon], speed: 260, g: 700, life: 0.6 });
    for (let i = 0; i < 2; i++) Wr.falling.push({ ch: '◆', x: clamp(x / this.w + (Math.random() - 0.5) * 0.06, 0.04, 0.96), y, vy: -120 - Math.random() * 80, color: C.lemon, lucky: false }); // i18n-ok: a coin glyph
    return this.tapBase();
  }

  drawWrite(g) {
    const Wr = this.wr;
    if (!Wr) return;
    const { w: W, h: H } = this;
    if (Wr.glow > 0) {
      const rg = g.createRadialGradient(W / 2, H, 10, W / 2, H, H * 0.9);
      rg.addColorStop(0, `rgba(255,210,63,${0.35 * Wr.glow})`);
      rg.addColorStop(1, 'rgba(255,210,63,0)');
      g.fillStyle = rg;
      g.fillRect(0, 0, W, H);
    }
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(0, H - 18, W, 1);

    // cash-out line: pulses harder as the hoard gets close
    const lineY = H - 18 - this.cashLine();
    const close = clamp((Wr.peak || 0) / this.cashLine(), 0, 1);
    g.save();
    g.setLineDash([6, 6]);
    g.lineDashOffset = -this.t * 20;
    g.strokeStyle = close > 0.75 ? C.lemon : 'rgba(255,225,79,0.35)';
    g.globalAlpha = close > 0.75 ? 0.6 + 0.4 * Math.sin(this.t * 14) : 0.7;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(0, lineY);
    g.lineTo(W, lineY);
    g.stroke();
    g.restore();
    g.textAlign = 'right';
    g.font = `9px ${FONT_DISPLAY}`;
    g.fillStyle = close > 0.75 ? C.lemon : 'rgba(255,225,79,0.55)';
    g.fillText(`CASH OUT ${Math.round(close * 100)}%`, W - 10, lineY - 5);

    // the hoard: settled coins (>0.12s old) are baked incrementally into an offscreen canvas (1 blit vs 2,800 draws)
    const SHADES = ['#e09f1c', '#f5b82e', '#ffd23f'];
    const drawCoin = (ctx, c, pop) => {
      ctx.fillStyle = SHADES[Math.floor(c.shade * 3)];
      ctx.beginPath();
      ctx.ellipse(c.x * W, c.y - 2, 5.5 * (0.5 + 0.5 * pop), 2.5, c.tilt, 0, TAU);
      ctx.fill();
      ctx.stroke();
    };
    if (typeof document !== 'undefined' && Wr.coins.length) {
      const cw = Math.max(1, Math.round(W));
      const ch = Math.max(1, Math.round(H));
      let Hc = Wr._hoard;
      if (!Hc) {
        const c = document.createElement('canvas');
        Hc = Wr._hoard = { c, g: c.getContext('2d'), w: 0, h: 0 };
      }
      if (Hc.w !== cw || Hc.h !== ch) {
        Hc.c.width = cw;
        Hc.c.height = ch;
        Hc.w = cw;
        Hc.h = ch;
        Wr._hoardBaked = 0;
      }
      let baked = Wr._hoardBaked || 0;
      if (baked < Wr.coins.length) {
        const hg = Hc.g;
        hg.lineWidth = 0.8;
        hg.strokeStyle = '#7a4d00';
        while (baked < Wr.coins.length && this.t - Wr.coins[baked].born >= 0.12) {
          drawCoin(hg, Wr.coins[baked], 1);
          baked++;
        }
        Wr._hoardBaked = baked;
      }
      if (baked > 0) g.drawImage(Hc.c, 0, 0, W, H);
      if (baked < Wr.coins.length) {
        g.lineWidth = 0.8;
        g.strokeStyle = '#7a4d00';
        for (let i = baked; i < Wr.coins.length; i++) {
          const c = Wr.coins[i];
          drawCoin(g, c, Math.min(1, (this.t - c.born) / 0.1));
        }
      }
    } else {
      g.lineWidth = 0.8;
      g.strokeStyle = '#7a4d00';
      for (const c of Wr.coins) drawCoin(g, c, Math.min(1, (this.t - c.born) / 0.1));
    }
    // fresh coins glint
    g.fillStyle = '#fff';
    for (let i = Math.max(0, Wr.coins.length - 30); i < Wr.coins.length; i++) {
      const c = Wr.coins[i];
      const a = 1 - (this.t - c.born) / 0.5;
      if (a <= 0) continue;
      g.globalAlpha = a;
      g.fillRect(c.x * W - 1, c.y - 4, 2, 2);
    }
    g.globalAlpha = 1;

    // falling glyphs turn gold as they near the hoard (no per-glyph shadowBlur across up to 220 glyphs)
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    const COLS = Wr.cols.length;
    const monoFont = `15px ${FONT_MONO}`;
    const luckyFont = `22px ${FONT_DISPLAY}`;
    let curFont = '';
    for (let i = 0; i < Wr.falling.length; i++) {
      const f = Wr.falling[i];
      const fx = f.x * W;
      const col = clamp(Math.floor(f.x * COLS), 0, COLS - 1);
      const near = clamp(1 - (H - 18 - Wr.cols[col] - f.y) / 70, 0, 1);
      const wantFont = f.lucky ? luckyFont : monoFont;
      if (curFont !== wantFont) {
        g.font = wantFont;
        curFont = wantFont;
      }
      if (f.lucky) {
        g.save();
        g.globalCompositeOperation = 'lighter';
        drawGlow(g, fx, f.y - 6, 22, C.grape, 0.55);
        g.restore();
      }
      g.fillStyle = f.lucky ? C.grape : near > 0.4 ? C.lemon : f.color;
      g.fillText(f.ch, fx, f.y);
    }

    // HUD: title, loot counter, jackpot gauge, speedometer
    const tps = Wr.hist.reduce((a, [, n]) => a + n, 0) / 1.2;
    g.textAlign = 'left';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.mint;
    g.fillText('LOOT STREAM', 12, 24);
    g.font = `22px ${FONT_DISPLAY}`;
    g.fillStyle = C.lemon;
    g.fillText(`◆ +${fmt(Wr.lootShown)}`, 12, 52);
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`OUT ${fmt(Wr.tokens)} tok${Wr.jackpots ? ` · JACKPOT ×${Wr.jackpots}` : ''}${Wr.cashouts ? ` · CASH OUT ×${Wr.cashouts}` : ''}`, 12, 68);

    const gx0 = 12;
    const gx1 = W - 96;
    const gy = 80;
    const k = clamp((Wr.tokens - Wr.lastJackpot) / (Wr.nextJackpot - Wr.lastJackpot), 0, 1);
    const hot = k > 0.8;
    const jit = hot ? (Math.random() - 0.5) * 2 * (k - 0.8) * 5 : 0;
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(gx0, gy + jit, gx1 - gx0, 6);
    const jg = g.createLinearGradient(gx0, 0, gx1, 0);
    jg.addColorStop(0, C.lemon);
    jg.addColorStop(1, C.orange);
    g.fillStyle = jg;
    g.fillRect(gx0, gy + jit, (gx1 - gx0) * k, 6);
    g.font = `9px ${FONT_DISPLAY}`;
    g.fillStyle = hot ? (Math.sin(this.t * 20) > 0 ? C.lemon : C.orange) : C.dim;
    g.textAlign = 'right';
    g.fillText(hot ? 'JACKPOT!?' : `NEXT JACKPOT ${fmt(Math.max(0, Wr.nextJackpot - Wr.tokens))} tok`, gx1, gy - 4);

    const sx = W - 46;
    const sy = 46;
    g.lineWidth = 5;
    g.lineCap = 'round';
    g.strokeStyle = 'rgba(255,255,255,0.1)';
    g.beginPath();
    g.arc(sx, sy, 28, Math.PI * 0.8, Math.PI * 2.2);
    g.stroke();
    g.strokeStyle = tps > 60 ? C.pink : tps > 30 ? C.lemon : C.mint;
    g.beginPath();
    g.arc(sx, sy, 28, Math.PI * 0.8, Math.PI * 0.8 + Math.PI * 1.4 * clamp(tps / 90, 0, 1));
    g.stroke();
    g.textAlign = 'center';
    g.font = `15px ${FONT_DISPLAY}`;
    g.fillStyle = C.ink;
    g.fillText(Math.round(tps), sx, sy + 4);
    g.font = `8px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText('tok/s', sx, sy + 16);
  }
}
