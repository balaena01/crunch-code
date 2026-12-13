// The ARENA's quiet scenes (Issue #8: moved from arena.js as they were): IDLE and the table behind the Cr games
// (casino.js), the RESULT, and the WAITING box. arena.js adds these methods to Arena with mixin(Arena, ArenaIdle):
// `this` is the Arena.
import { C, FONT_DISPLAY, fmt, FONT_MONO } from './theme.js';
import { t } from './i18n.js';
import { TAU, ease, casinoColor, scoreParts, factorsShown, CASINO_POSE, back, WAIT_AFTER, WAIT_BEAT, RUSH_WINDOW, FONT_BODY, fitText, drawGlow, glint } from './arena-common.js';

export class ArenaIdle {
  drawIdle(g) {
    const { w: W, h: H } = this;
    const I = this.idle;
    const cx = W / 2;
    const cr = this.sea.crystal(g, W, H, this.t, { power: I.power, kick: I.kick, spin: I.spin });
    const cy = cr.y;
    const s = cr.r;

    g.save();
    g.textAlign = 'center';
    const powerY = cy + s + Math.min(34, H * 0.12);
    const statsY = cy + s + Math.min(54, H * 0.19);
    g.strokeStyle = '#040b19';
    g.lineWidth = 4;
    g.lineJoin = 'round';
    g.fillStyle = C.ink;
    g.font = `${Math.round(Math.min(30, H * 0.1))}px ${FONT_DISPLAY}`;
    g.strokeText(fmt(I.power), cx, powerY);
    g.fillText(fmt(I.power), cx, powerY);
    g.font = `12px ${FONT_MONO}`;
    const stats = `POWER · x${I.mult.toFixed(2)} · COMBO ${I.combo}`;
    const width = Math.min(W - 28, Math.ceil(g.measureText(stats).width) + 18);
    g.fillStyle = '#050f21';
    g.fillRect(cx - width / 2, statsY - 14, width, 19);
    g.fillStyle = C.cyan;
    g.fillRect(cx - width / 2, statsY - 10, 2, 11);
    g.fillRect(cx + width / 2 - 2, statsY - 10, 2, 11);
    g.fillStyle = '#c3ecff';
    g.fillText(stats, cx, statsY, Math.max(1, width - 10));
    if (I.power === 0 && I.combo === 0 && !(this.rush.n >= 3 && this.t - this.rush.at <= RUSH_WINDOW)) {
      const y = 30 + (this.idleTop || 0);
      g.font = `16px ${FONT_DISPLAY}`;
      g.strokeText('TYPE TO CHARGE', cx, y);
      if (!this.reduceMotion && !this.lowFlash) g.globalAlpha = 0.84 + 0.16 * Math.sin(this.t * 3);
      g.fillStyle = C.lemon;
      g.fillText('TYPE TO CHARGE', cx, y);
    }
    g.restore();
  }

  // ── the Cr games (casino.js) ────────────────────────────────────────
  // casino.js lays the cards and the buttons out in the page; the arena draws what is behind them, in place of the
  // crystal: a casino table round the cards (table), bulbs round its rim that chase each other, light beams from the
  // top, and the dealer — the mascot's arena sprite — standing in the place casino.js keeps for it (stand). DOUBLE UP's
  // wins in a row (heat 0–10) make the bulbs faster, the beams more and brighter, and from 5 wins a sunburst turns
  // behind the dealer. The colours are TAP RUSH's (blue → green → red → gold → rainbow). Rects are in the arena's
  // pixels. null: show the current work scene again.
  setCasino(c) {
    if (!!c !== !!this.cz) {
      this.cancelHold();
      this.tapT = 0;
    }
    this.cz = c && { pose: 'idle', poseAt: this.t, heat: 0, ...(this.cz || {}), ...c };
    this.drawNow = true;
  }

  // the dealer moves (a sprite row: attack, cast, hit, down, win …); it stands idle again after CASINO_POSE seconds,
  // except 'down' (TABLE CLEAR), which stays until the next move
  casinoPose(pose) {
    if (!this.cz) return;
    this.cz.pose = pose;
    this.cz.poseAt = this.t;
  }

  // the dealer's sprite once it has loaded (null: casino.js shows the mascot's face instead)
  dealerSprite() {
    return this.spriteFor(this.cast.mascot);
  }

  // coins and sparks at a point of the page (casino.js: your winning card, the pot), more for a bigger win
  casinoBurst(clientX, clientY, level = 1) {
    const r = this.c.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    const col = this.cz ? casinoColor(this.cz.heat, this.t) : C.lemon;
    this.spawn(x, y, 8 + level * 6, { kind: 'coin', colors: [C.lemon, '#fff'], speed: 200 + level * 40, g: 520, life: 1.1, size: 3 });
    this.spawn(x, y, 10 + level * 6, { colors: [col, '#fff'], speed: 240 + level * 50, g: 120, life: 0.6, size: 2.5 });
    this.shake = Math.max(this.shake, 2 + level * 1.5);
  }

  drawCasino(g) {
    const { w: W, h: H, t } = this;
    const Z = this.cz;
    const heat = Math.max(0, Math.min(10, Z.heat || 0));
    const col = casinoColor(heat, t);
    const T = Z.table || { x: W * 0.1, y: H * 0.35, w: W * 0.8, h: H * 0.3 };
    const cx = T.x + T.w / 2;
    const cy = T.y + T.h / 2;
    const rx = Math.max(T.w / 2 + 44, W * 0.36);
    const ry = Math.max(T.h / 2 + 22, H * 0.14);

    // the room is dim, so the table and the cards stand out from the sea
    g.save();
    g.globalAlpha = 0.45;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    g.restore();

    // a sunburst from 5 wins in a row, turning behind everything
    if (heat >= 5) {
      g.save();
      g.globalAlpha = 0.05 + (heat - 4) * 0.018;
      g.fillStyle = col;
      const n = 14;
      const turn = t * (0.25 + heat * 0.04);
      const R = Math.hypot(W, H);
      for (let i = 0; i < n; i++) {
        const a = turn + (i / n) * TAU;
        g.beginPath();
        g.moveTo(cx, cy);
        g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
        g.lineTo(cx + Math.cos(a + TAU / n / 2) * R, cy + Math.sin(a + TAU / n / 2) * R);
        g.closePath();
        g.fill();
      }
      g.restore();
    }

    // light beams from the top: two, one more for every two wins, sweeping faster with the wins
    const band = heat ? Math.ceil(heat / 2) : 0;
    const beams = 2 + band;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < beams; i++) {
      const bx = W * ((i + 0.5) / beams);
      const tx = cx + Math.sin(t * (0.45 + heat * 0.09) + i * 1.9) * rx * 0.7;
      const ty = cy + ry * 0.4;
      const spread = 34 + heat * 5;
      const grad = g.createLinearGradient(bx, 0, tx, ty);
      grad.addColorStop(0, col);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.globalAlpha = 0.1 + heat * 0.012;
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(bx - 5, 0);
      g.lineTo(bx + 5, 0);
      g.lineTo(tx + spread, ty);
      g.lineTo(tx - spread, ty);
      g.closePath();
      g.fill();
    }
    g.restore();

    // the felt: a dark oval with a fine dot pattern and a light from above, a double rim
    g.save();
    g.beginPath();
    g.ellipse(cx, cy, rx, ry, 0, 0, TAU);
    g.fillStyle = '#04130d';
    g.fill();
    g.clip();
    if (!this.feltPat) {
      const p = document.createElement('canvas');
      p.width = p.height = 6;
      const pg = p.getContext('2d');
      pg.fillStyle = 'rgba(255,255,255,0.07)';
      pg.fillRect(0, 0, 1, 1);
      pg.fillRect(3, 3, 1, 1);
      this.feltPat = g.createPattern(p, 'repeat');
    }
    g.fillStyle = this.feltPat;
    g.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);
    const spot = g.createRadialGradient(cx, cy - ry * 0.3, 0, cx, cy, rx);
    spot.addColorStop(0, 'rgba(120,255,190,0.10)');
    spot.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = spot;
    g.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);
    g.restore();
    g.save();
    g.strokeStyle = col;
    g.globalAlpha = 0.85;
    g.lineWidth = 2;
    g.beginPath();
    g.ellipse(cx, cy, rx, ry, 0, 0, TAU);
    g.stroke();
    g.globalAlpha = 0.3;
    g.lineWidth = 1;
    g.beginPath();
    g.ellipse(cx, cy, rx - 7, ry - 6, 0, 0, TAU);
    g.stroke();
    g.restore();

    // bulbs round the rim: every third one lit, the lit ones chase round; faster with the wins
    const bulbs = Math.max(16, Math.round((rx + ry) / 12));
    const step = Math.floor(t * (3 + heat * 1.4));
    g.save();
    for (let i = 0; i < bulbs; i++) {
      const a = (i / bulbs) * TAU;
      const x = Math.round(cx + Math.cos(a) * rx);
      const y = Math.round(cy + Math.sin(a) * ry);
      const on = (i + step) % 3 === 0;
      if (on) {
        g.globalAlpha = 0.28;
        g.fillStyle = col;
        g.fillRect(x - 4, y - 4, 8, 8);
      }
      g.globalAlpha = on ? 1 : 0.55;
      g.fillStyle = on ? col : '#2b2e33';
      g.fillRect(x - 2, y - 2, 4, 4);
    }
    g.restore();

    // the dealer in its place, on a small pool of light
    const S = Z.stand && this.dealerSprite();
    if (S) {
      const st = Z.stand;
      const height = Math.min(st.h, st.w * 2.4) * 0.95;
      const x = st.x + st.w / 2;
      const feet = st.y + st.h;
      g.save();
      g.globalAlpha = 0.35;
      g.fillStyle = '#000';
      g.beginPath();
      g.ellipse(x, feet, height * 0.32, height * 0.07, 0, 0, TAU);
      g.fill();
      g.restore();
      let since = t - Z.poseAt;
      if (Z.pose !== 'idle' && Z.pose !== 'down' && since > CASINO_POSE) Z.pose = 'idle';
      const base = Z.waiting && S.has('wait') ? 'wait' : 'idle';
      const pose = Z.pose === 'idle' ? base : Z.pose;
      if (pose === base) since = t;
      if (!S.has(pose) || !S.draw(g, pose, since, x, feet, height)) {
        Z.pose = 'idle';
        S.draw(g, base, t, x, feet, height);
      }
    }
  }

  // ── result ──────────────────────────────────────────────────────────
  showResult(stats) {
    if (this.pm) this.pm.done = true; // the party's finale (if any) plays out, then the result screen
    this.res = { ...stats, born: this.t };
    for (const c of this.tl.queue.filter((k) => !k.result)) this.settleCard(c);
    if (this.tl.cur && !this.tl.cur.result) this.settleCard(this.tl.cur);
    this.sfx.humStop();
    this.sfx.musicStop(false);
    this.request('clear');
  }

  // a coin as each SCORE factor appears. Here in the updates, not in drawClear, so it sounds on time while the
  // arena is not drawn (a phone on another page).
  updateClear() {
    const R = this.res;
    if (this.scene !== 'clear' || !R || R.factorsDone || !R.score || !R.score.score) return;
    const n = scoreParts(R.score).length;
    const shown = factorsShown(n, this.t - R.born);
    if (shown > (R.factors || 0)) {
      R.factors = shown;
      if (this.sfx.coin) this.sfx.coin();
    }
    if (shown >= n) R.factorsDone = true;
  }

  // A rank stamp. The rim locks into place on the rank beat, then the glint runs up the edge.
  drawRank(g, rank, age, r) {
    const x = this.w * 0.84, y = this.h * 0.42;
    const color = { S: C.lemon, A: C.pink, B: C.cyan, C: C.mint }[rank] || C.ink;
    const still = this.reduceMotion || this.density < 0.3;
    const k = still ? 1 : back((age - 0.45) / 0.4);
    g.save();
    g.translate(x, y);
    g.scale(k, k);
    if (!still && this.density >= 1 && age < 1.2) {
      const f = ease((age - 0.45) / 0.75);
      g.save();
      g.globalAlpha = (1 - f) * 0.85;
      g.fillStyle = color;
      for (let i = 0; i < 12; i++) {
        g.rotate(TAU / 12);
        g.fillRect(r * (1 + f * 0.1), -2, r * f * (i % 2 ? 0.5 : 0.8), 4);
      }
      g.restore();
    }
    g.fillStyle = '#07122a';
    g.strokeStyle = color;
    g.lineWidth = 3;
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i + 0.5) * TAU / 8;
      g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    g.closePath();
    g.fill();
    g.stroke();
    drawGlow(g, 0, 0, r, color, 0.23);
    g.lineWidth = 1;
    g.beginPath();
    g.arc(0, 0, r * 0.81, 0, TAU);
    g.stroke();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = color;
    g.font = `${Math.round(r * 1.42)}px ${FONT_DISPLAY}`;
    g.save();
    g.rotate(-0.14);
    g.fillText(rank, 0, -r * 0.06);
    g.restore();
    g.fillStyle = '#070c1c';
    g.fillRect(-r * 0.57, r * 0.84 - 8, r * 1.14, 16);
    g.font = `11px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    g.fillText('RANK', 0, r * 0.84);
    const shine = still || this.lowFlash ? 0 : Math.max(0, 1 - Math.abs(age - 0.95) * 4);
    glint(g, r * 0.68, -r * 0.64, 6 + shine * 9, 8 + shine * 14, C.ink);
    g.restore();
  }

  drawClear(g) {
    const R = this.res;
    if (!R) return;
    const { w: W, h: H } = this;
    const age = this.t - R.born;
    const title = R.aborted ? 'ABORTED' : R.failed ? 'TURN FAILED' : 'TURN CLEAR!';
    const color = R.aborted || R.failed ? C.red : C.lemon;
    const slam = this.reduceMotion ? 1 : 1 + (1 - ease(age / 0.3)) * 0.6;
    const y0 = Math.min(90, Math.max(84, H * 0.37));
    const rankR = Math.min(51, W * 0.126, H * 0.17);
    const ranked = !R.aborted && !R.failed;
    g.fillStyle = 'rgba(3, 8, 22, 0.52)';
    g.fillRect(0, 0, W, H);
    g.save();
    g.translate(W * 0.4, y0 - (this.idleTop ? 34 : 44));
    g.scale(slam, slam);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${Math.round(Math.min(30, W * 0.07))}px ${FONT_DISPLAY}`;
    g.lineWidth = 6;
    g.lineJoin = 'round';
    g.strokeStyle = '#0b0717';
    g.strokeText(title, 0, 0);
    g.fillStyle = color;
    g.fillText(title, 0, 0);
    g.restore();

    if (ranked && age > 0.45) this.drawRank(g, R.rank, age, rankR);

    // SCORE = POWER × MULT × BATTLE × RANK × STREAK (heat.js): one factor every 0.3s, then the total counts up
    // (the coin for each factor is in updateClear)
    const S = R.score;
    let scoreText = '—';
    if (S && S.score) {
      const parts = scoreParts(S);
      const shown = factorsShown(parts.length, age);
      scoreText = parts.slice(0, Math.max(1, shown)).join(' ');
      if (shown >= parts.length && age > 2) scoreText += ` = ${fmt(S.score * ease((age - 2) / 0.8))}`;
    }
    const rows = [
      ['TIME', `${R.time.toFixed(1)}s`],
      ['FIRST TOKEN', R.ttft != null ? `${R.ttft.toFixed(2)}s` : '—'],
      ['IN', `${fmt(R.tokIn)} tok${R.cacheRate != null ? ` · cache ${Math.round(R.cacheRate * 100)}%` : ''}`],
      ['THINK / OUT', `${fmt(R.tokThink)} / ${fmt(R.tokOut)} tok`],
      ['TOOLS', `${R.tools}${R.raid ? ' · RAID ✓' : ''}`],
      ['SCORE', scoreText],
      ['Cr', `+${fmt(R.dopa * ease((age - 0.6) / 1.0))}${R.scoreBonus ? ` +${fmt(R.scoreBonus * ease((age - 2.4) / 0.6))}` : ''}`],
    ];
    g.textBaseline = 'alphabetic';
    const lh = Math.min(23, (H - y0 - 24) / rows.length);
    const valueX = Math.min(118, W * 0.29);
    const rule = (ranked ? W * 0.84 - rankR - 32 : W - 36) * (this.reduceMotion ? 1 : ease(age / 0.45));
    g.fillStyle = color;
    g.fillRect(18, y0 - 17, rule, 2);
    rows.forEach(([k, v], i) => {
      const a = ease((age - 0.25 - i * 0.1) / 0.25);
      if (a <= 0) return;
      g.globalAlpha = a;
      const y = y0 + i * lh;
      g.textAlign = 'left';
      g.font = `10px ${FONT_MONO}`;
      g.fillStyle = '#b6bed8';
      const dx = this.reduceMotion ? 0 : (1 - a) * 16;
      g.fillText(k, 18 - dx, y);
      // a long value (the SCORE sum on a phone) shrinks to fit before the RANK letter / the edge
      let size = k === 'Cr' ? 15 : k === 'SCORE' ? 11 : 12;
      const besideRank = ranked && Math.abs(y - 4 - H * 0.42) < rankR + 8;
      const room = (besideRank ? W * 0.84 - rankR - 8 : W - 12) - valueX;
      g.font = `${size}px ${FONT_DISPLAY}`;
      const wide = g.measureText(v).width;
      if (wide > room && room > 0) {
        size = Math.max(7, Math.floor((size * room) / wide));
        g.font = `${size}px ${FONT_DISPLAY}`;
      }
      g.fillStyle = k === 'Cr' || k === 'SCORE' ? C.lemon : C.ink;
      g.fillText(v, valueX - dx, y, Math.max(1, room));
    });
    g.globalAlpha = 1;
    if (age > 2) {
      g.textAlign = 'center';
      if (!this.reduceMotion && !this.lowFlash) g.globalAlpha = 0.8 + 0.2 * Math.sin(this.t * 3);
      g.font = `12px ${FONT_DISPLAY}`;
      g.fillStyle = C.ink;
      g.fillText('TYPE TO CONTINUE', W * 0.4, H - 12);
      g.globalAlpha = 1;
    }
  }

  // ── waiting for the AI ──────────────────────────────────────────────
  // main.js calls this every frame: seconds since the AI's last event while a turn runs and no BOSS or
  // PARTY SELECT waits on you (0 otherwise)
  waiting(sec) {
    this.quiet = sec > 0 ? sec : 0;
  }

  // the generic wait is shown when the scene on screen has stopped moving and has no wait of its own
  // (a thinking block without text and a running tool card count the time themselves; RAID and the party
  // field have their own idle motion; a BOSS waits on you, not on the AI)
  waitShown() {
    if (this.quiet < WAIT_AFTER) return false;
    switch (this.scene) {
      case 'prefill':
        return !!(this.pf && this.pf.done);
      case 'think':
        return !this.thinkBlind;
      case 'write':
        return true;
      case 'tool': {
        const c = this.tl.cur;
        return !(c && c.phase === 'work' && !c.result);
      }
      default:
        return false;
    }
  }

  // a soft tick every WAIT_BEAT seconds while the wait is shown (the first one when it appears)
  updateWait() {
    const W = this.wt;
    if (!this.waitShown()) {
      W.n = 0;
      return;
    }
    if (W.n === 0 || this.t - W.beatAt >= WAIT_BEAT) {
      W.beatAt = this.t;
      this.sfx.waitTick(W.n++);
    }
  }

  // The sonar pings on the existing wait tick. Elapsed seconds are independent of the sweep.
  drawWait(g) {
    const { w: W, h: H } = this;
    const bw = Math.min(W - 24, 320);
    const bh = 42;
    const x = Math.round(W / 2 - bw / 2);
    const y = Math.round(Math.max(30, H - bh - 38));
    g.save();
    g.fillStyle = 'rgba(3,12,27,0.94)';
    g.fillRect(x, y, bw, bh);
    g.strokeStyle = '#285977';
    g.lineWidth = 1;
    g.strokeRect(x + 0.5, y + 0.5, bw - 1, bh - 1);
    const sx = x + 21;
    const sy = y + bh / 2;
    g.fillStyle = C.cyan;
    g.fillRect(x, y + 5, 2, bh - 10);
    const a0 = this.reduceMotion ? -Math.PI / 2 : this.t * 2;
    g.beginPath();
    g.arc(sx, sy, 12, 0, TAU);
    g.stroke();
    g.strokeStyle = C.cyan;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(sx, sy);
    g.arc(sx, sy, 11, a0, a0 + 0.8);
    g.stroke();
    g.fillRect(sx - 2, sy - 2, 4, 4);
    const beat = this.reduceMotion ? 0 : Math.max(0, 1 - (this.t - this.wt.beatAt) / 0.6);
    if (beat > 0) {
      g.globalAlpha = beat;
      g.beginPath();
      g.arc(sx, sy, 4 + (1 - beat) * 12, 0, TAU);
      g.stroke();
      g.globalAlpha = 1;
    }
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `12px ${FONT_DISPLAY}`;
    g.fillStyle = C.cyan;
    g.fillText(`WAITING${this.reduceMotion ? '…' : '.'.repeat(1 + (Math.floor(this.t * 2) % 3))}`, x + 38, y + 17);
    g.font = `12px ${FONT_BODY}`;
    g.fillStyle = 'rgba(246,239,255,0.85)';
    g.fillText(fitText(g, t('arena.wait.quiet', { s: Math.floor(this.quiet) }), bw - 46), x + 38, y + 34);
    g.restore();
  }
}
