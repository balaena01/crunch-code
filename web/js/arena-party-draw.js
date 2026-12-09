// The ARENA's PARTY RAID drawn (Issue #8: moved from arena.js as they were): the WAR ROOM (the table, the candles, the
// planner's scroll, the dealt task cards) and the RAID FIELD with its lanes. arena.js adds these methods to Arena with
// mixin(Arena, ArenaPartyDraw): `this` is the Arena.
import { C, FONT_DISPLAY, FONT_MONO } from './theme.js';
import { clamp, TAU, fitText, roundRect, glyphText, ease, FONT_BODY, glyph, TITAN_COLOR, back, STAGE_INFO, BOSS_LOOK, SHARE, fmtK, drawGlow } from './arena-common.js';
import { t } from './i18n.js';
import { typeLabel } from './orch.js';
import { plain } from './icons.js';

export class ArenaPartyDraw {
  // ── drawing ──
  drawParty(g) {
    const P = this.pm;
    if (!P) return;
    // the war table stays up until the party marches (a cancelled RAID ends on the table)
    const war = P.stage === 'plan' || P.stage === 'deal' || P.stage === 'gate' || !P.marched;
    if (war) {
      this.drawWarRoom(g);
      return;
    }
    this.drawField(g);
    // the table dissolves into the field: its cards fly over and become the monsters
    const k = clamp((this.t - P.marchAt) / 0.8, 0, 1);
    if (k < 1) {
      g.save();
      g.globalAlpha = 0.55 * (1 - ease(k));
      g.fillStyle = '#1e1236';
      g.fillRect(0, 0, this.w, this.h);
      g.restore();
    }
    const tb = this.pmTableSize || { cw: 60, ch: 78 };
    for (const L of this.pmLanes()) {
      const M = L.mon;
      if (!M || M.morphAt == null || L.cx == null) continue;
      const mk = (this.t - M.morphAt) / 0.45;
      if (mk < 0) {
        this.drawTaskCard(g, L, L.cx, L.cy, tb.cw, tb.ch, 1);
        continue;
      }
      if (mk >= 1) continue;
      const geo = this.pmGeo(L);
      const e = ease(mk);
      const x = L.cx + (geo.mx - L.cx) * e;
      const y = L.cy + (geo.mid - L.cy) * e - Math.sin(mk * Math.PI) * 30;
      const sc = 1 - 0.55 * e;
      this.drawTaskCard(g, L, x, y, tb.cw * sc, tb.ch * sc, Math.cos(mk * Math.PI * 0.5));
    }
  }

  drawWarRoom(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const t = this.t;
    // the war table: a warm glow and a holo map turning slowly
    const tg = g.createRadialGradient(W / 2, H * 0.62, 10, W / 2, H * 0.62, Math.max(W, H) * 0.75);
    tg.addColorStop(0, 'rgba(84,46,128,0.5)');
    tg.addColorStop(1, 'rgba(10,7,22,0)');
    g.fillStyle = tg;
    g.fillRect(0, 0, W, H);
    g.save();
    const cx = W / 2;
    const cy = H * 0.64;
    g.strokeStyle = C.grape;
    g.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      g.globalAlpha = 0.07 + 0.03 * Math.sin(t * 1.5 + i);
      g.beginPath();
      g.ellipse(cx, cy, W * 0.11 * i, H * 0.055 * i, 0, 0, TAU);
      g.stroke();
    }
    g.globalAlpha = 0.05;
    for (let i = 0; i < 12; i++) {
      const a = t * 0.08 + (i * TAU) / 12;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * W * 0.46, cy + Math.sin(a) * H * 0.23);
      g.stroke();
    }
    const sa = t * 0.9;
    g.globalAlpha = 0.14;
    g.strokeStyle = C.cyan;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(cx + Math.cos(sa) * W * 0.44, cy + Math.sin(sa) * H * 0.22);
    g.stroke();
    g.restore();
    this.drawCandle(g, W * 0.055, H - 16, clamp(H / 380, 0.6, 1.1), 0);
    this.drawCandle(g, W * 0.945, H - 16, clamp(H / 380, 0.6, 1.1), 1.7);
    // drifting runes
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const r of P.runes) {
      const age = t - r.born;
      g.globalAlpha = 0.5 * Math.min(1, age / 0.5) * clamp((r.life - age) / 0.8, 0, 1);
      g.fillStyle = r.color;
      g.font = `${Math.round(r.size)}px ${FONT_DISPLAY}`;
      g.save();
      g.translate(r.x, r.y);
      g.rotate(r.spin * age);
      g.fillText(r.ch, 0, 0);
      g.restore();
    }
    g.restore();
    // header
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.grape;
    g.fillText('WAR ROOM', 12, 22);
    const auth = [null, ['Ⅰ AUTO', C.mint], ['Ⅱ DRAFT', C.cyan], ['Ⅲ MANUAL', C.orange]][P.authority] || ['Ⅱ DRAFT', C.cyan];
    const ax = 12 + g.measureText('WAR ROOM').width + 10;
    g.font = `10px ${FONT_DISPLAY}`;
    g.fillStyle = auth[1];
    g.fillText(auth[0], ax, 21);
    if (P.isolation) {
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText(P.isolation === 'serial' ? 'SERIAL' : 'WORKTREE', ax, 33);
    }
    if (P.stage === 'plan') this.drawScroll(g);
    else this.drawTable(g);
    // the swept cards of a replan fly off the table
    for (let i = P.swept.length - 1; i >= 0; i--) {
      const s = P.swept[i];
      const k = (t - s.at) / 0.5;
      if (k >= 1) {
        P.swept.splice(i, 1);
        continue;
      }
      g.save();
      g.globalAlpha = 1 - k;
      this.drawTaskCard(g, s.L, s.x + (W / 2 - s.x) * ease(k), s.y - ease(k) * H * 0.5, s.w, s.h, 1 - k * 2);
      g.restore();
    }
  }

  drawCandle(g, x, y, s, off) {
    const t = this.t;
    const flick = 0.85 + 0.15 * Math.sin(t * 13 + off) * Math.sin(t * 7.3 + off * 2);
    g.save();
    const glow = g.createRadialGradient(x, y - 26 * s, 2, x, y - 26 * s, 60 * s);
    glow.addColorStop(0, `rgba(255,179,71,${0.28 * flick})`);
    glow.addColorStop(1, 'rgba(255,179,71,0)');
    g.fillStyle = glow;
    g.fillRect(x - 60 * s, y - 86 * s, 120 * s, 120 * s);
    g.fillStyle = '#efe0bd';
    g.fillRect(x - 3.5 * s, y - 18 * s, 7 * s, 18 * s);
    g.fillStyle = 'rgba(0,0,0,0.25)';
    g.fillRect(x + 1 * s, y - 18 * s, 2.5 * s, 18 * s);
    g.translate(x, y - 20 * s);
    g.scale(s * (0.9 + 0.1 * flick), s * flick);
    g.fillStyle = '#ffb347';
    g.beginPath();
    g.moveTo(0, -11);
    g.quadraticCurveTo(4.5, -3, 0, 1);
    g.quadraticCurveTo(-4.5, -3, 0, -11);
    g.fill();
    g.fillStyle = '#fff3a8';
    g.beginPath();
    g.moveTo(0, -6);
    g.quadraticCurveTo(2, -1.5, 0, 0.5);
    g.quadraticCurveTo(-2, -1.5, 0, -6);
    g.fill();
    g.restore();
  }

  // WAR ROOM · planning: the scroll, the quill, the plan crystal
  drawScroll(g) {
    const P = this.pm;
    const I = P.ink;
    const now = this.t;
    const S = this.pmScroll();
    g.save();
    g.fillStyle = 'rgba(26,17,48,0.92)';
    roundRect(g, S.x, S.y, S.w, S.h, 8);
    g.fill();
    g.strokeStyle = 'rgba(255,233,168,0.35)';
    g.lineWidth = 1.5;
    g.stroke();
    // rolled ends
    for (const ex of [S.x - 4, S.x + S.w - 6]) {
      const gr = g.createLinearGradient(ex, 0, ex + 10, 0);
      gr.addColorStop(0, '#5a4380');
      gr.addColorStop(0.5, '#b49bd6');
      gr.addColorStop(1, '#4a3670');
      g.fillStyle = gr;
      roundRect(g, ex, S.y - 4, 10, S.h + 8, 5);
      g.fill();
    }
    g.restore();
    const top = S.y + Math.min(42, S.h * 0.34);
    const lh = Math.min(20, Math.max(11, (S.y + S.h - 12 - top) / 3.4));
    const x0 = S.x + 18;
    g.font = `11px ${FONT_MONO}`;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    const rows = [...I.lines];
    const curText = I.cur + (I.word ? `${I.cur ? '  ' : ''}${Array.from(I.word.text).slice(0, I.word.i).join('')}` : '');
    // written top-down like a page; older lines fade as they scroll up
    const base = top + rows.length * lh;
    rows.forEach((line, i) => {
      g.globalAlpha = 0.4 + (0.45 * (i + 1)) / Math.max(1, rows.length);
      g.fillStyle = '#ffe9a8';
      g.fillText(fitText(g, line, S.w - 36), x0, top + i * lh);
    });
    g.globalAlpha = 1;
    g.fillStyle = '#fff3c4';
    const shown = fitText(g, curText, S.w - 60);
    g.fillText(shown, x0, base);
    let qx = x0 + g.measureText(shown).width + 3;
    let qy = base - 3;
    // nothing new to write: the quill doodles, so planning never looks stuck
    if (!I.word) {
      const room = S.x + S.w - 26 - qx;
      const len = room * Math.min(1, I.doodle);
      if (len > 2) {
        g.save();
        g.strokeStyle = 'rgba(255,233,168,0.55)';
        g.lineWidth = 1.2;
        g.globalAlpha = I.doodle > 1 ? clamp(1 - (I.doodle - 1) / 0.3, 0, 1) : 1;
        g.beginPath();
        for (let d = 0; d <= len; d += 2) {
          const yy = qy - 1 + Math.sin((qx + d) * 0.31) * 2.6 + Math.sin((qx + d) * 0.87 + 1.3) * 1.6;
          if (d) g.lineTo(qx + d, yy);
          else g.moveTo(qx + d, yy);
        }
        g.stroke();
        g.restore();
        qx += len;
        qy += Math.sin(qx * 0.31) * 2.6;
      }
    }
    // the quill
    g.save();
    g.translate(qx, qy + Math.sin(now * 18) * 1.2);
    g.rotate(-0.75 + Math.sin(now * 9) * 0.08);
    const fg = g.createLinearGradient(0, 0, 0, -30);
    fg.addColorStop(0, '#ffffff');
    fg.addColorStop(1, C.grape);
    g.fillStyle = fg;
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(7, -14, 2, -30);
    g.quadraticCurveTo(-5, -15, 0, 0);
    g.fill();
    g.strokeStyle = 'rgba(11,7,23,0.6)';
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(2, -28);
    g.stroke();
    g.restore();
    g.fillStyle = '#ffe9a8';
    g.beginPath();
    g.arc(qx, qy + 1, 1.3, 0, TAU);
    g.fill();
    // title on the scroll
    g.textAlign = 'center';
    g.font = `bold 12px ${FONT_BODY}`;
    g.fillStyle = C.lemon;
    g.globalAlpha = 0.75 + 0.25 * Math.sin(now * 3);
    g.fillText(`${t('party.arena.planning')}${'.'.repeat(1 + (Math.floor(now * 2.5) % 3))}`, S.x + S.w / 2, S.y + 18);
    g.globalAlpha = 1;
    // the plan crystal grows with every idea written down
    const c = this.pmCrystal();
    const s = Math.min(26, 10 + I.ideas * 1.2) * (1 + I.glow * 0.18);
    const spin = now * (0.9 + I.energy * 3);
    const wid = s * 0.75 * Math.abs(Math.cos(spin)) + s * 0.08;
    g.save();
    g.globalCompositeOperation = 'lighter';
    drawGlow(g, c.x, c.y, s * (1.8 + I.glow * 0.8), C.grape, 0.38 + I.glow * 0.3);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = Math.cos(spin) > 0 ? C.grape : '#7a52d6';
    g.beginPath();
    g.moveTo(c.x, c.y - s);
    g.lineTo(c.x + wid, c.y);
    g.lineTo(c.x, c.y + s);
    g.lineTo(c.x - wid, c.y);
    g.closePath();
    g.fill();
    g.restore();
    g.font = `9px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`IDEAS ${I.ideas}`, c.x, c.y + s + 14);
    // the objective, quoted
    if (P.objective && this.h > 220) {
      g.font = `10px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      g.globalAlpha = 0.6;
      g.fillText(fitText(g, t('party.arena.objective', { text: P.objective.replace(/\s+/g, ' ') }), this.w - 120), this.w / 2, this.h - 14);
      g.globalAlpha = 1;
    }
  }

  // WAR ROOM · the dealt cards (and AWAITING ORDERS while PARTY SELECT is open)
  drawTable(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const now = this.t;
    const tb = this.pmTable();
    this.pmTableSize = tb;
    const lanes = this.pmLanes();
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    // column titles
    tb.levels.forEach((lv, c) => {
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = C.dim;
      g.fillText(`PHASE ${c + 1}`, 10 + tb.colW * (c + 0.5), tb.top - 8);
    });
    for (let i = 0; i < tb.ghosts; i++) {
      const x = 10 + tb.colW * (tb.levels.length + i + 0.5);
      const y = tb.top + (tb.bottom - tb.top) / 2;
      g.save();
      g.globalAlpha = 0.3;
      g.strokeStyle = i ? TITAN_COLOR : C.orange;
      g.setLineDash([4, 4]);
      g.lineWidth = 1.2;
      roundRect(g, x - tb.cw / 2, y - tb.ch / 2, tb.cw, tb.ch, 6);
      g.stroke();
      g.setLineDash([]);
      g.font = `${Math.round(tb.ch * 0.26)}px ${FONT_DISPLAY}`;
      g.fillStyle = i ? TITAN_COLOR : C.orange;
      g.textBaseline = 'middle';
      glyph(g, i ? '⛙' : '👁', x, y);
      g.textBaseline = 'alphabetic';
      g.restore();
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = C.dim;
      g.fillText(i ? 'MERGE' : 'REVIEW', x, tb.top - 8);
    }
    // dependency threads, with a bead running along each (the plan is a flow, not a list)
    for (const L of lanes) {
      if (!L.card || !L.card.landed) continue;
      for (const d of L.deps) {
        const D = P.lanes.get(d);
        if (!D || !D.card || !D.card.landed) continue;
        const x0 = D.cx + tb.cw / 2;
        const y0 = D.cy;
        const x1 = L.cx - tb.cw / 2;
        const y1 = L.cy;
        const mx = (x0 + x1) / 2;
        g.save();
        g.globalAlpha = 0.3;
        g.strokeStyle = L.tp.color;
        g.lineWidth = 1.2;
        g.beginPath();
        g.moveTo(x0, y0);
        g.bezierCurveTo(mx, y0, mx, y1, x1, y1);
        g.stroke();
        const u = (now * 0.45 + L.phase) % 1;
        const v = 1 - u;
        const bx = v * v * v * x0 + 3 * v * v * u * mx + 3 * v * u * u * mx + u * u * u * x1;
        const by = v * v * v * y0 + 3 * v * v * u * y0 + 3 * v * u * u * y1 + u * u * u * y1;
        g.globalAlpha = 0.8;
        g.fillStyle = L.tp.color;
        g.beginPath();
        g.arc(bx, by, 1.8, 0, TAU);
        g.fill();
        g.restore();
      }
    }
    // the cards: dealt from the top of the table, flipped face up on landing
    const gate = P.stage === 'gate';
    for (const L of lanes) {
      if (!L.card) continue;
      const k = (now - L.card.at) / 0.3;
      const rest = Math.sin(L.phase) * 0.04;
      if (k < 1) {
        const e = back(k);
        const x = W / 2 + (L.cx - W / 2) * e;
        const y = -tb.ch + (L.cy + tb.ch) * e;
        g.save();
        g.translate(x, y);
        g.rotate((1 - k) * -0.9 + rest);
        g.translate(-x, -y);
        this.drawTaskCard(g, L, x, y, tb.cw, tb.ch, -1);
        g.restore();
        continue;
      }
      const fk = clamp((now - L.card.at - 0.3) / 0.16, 0, 1);
      const burn = P.cancelled != null ? clamp((now - P.cancelled) / 0.8, 0, 1) : 0;
      g.save();
      if (burn) g.globalAlpha = 1 - burn * 0.7;
      g.translate(L.cx, L.cy + (gate ? Math.sin(now * 1.6 + L.phase) * 1.2 : 0));
      g.rotate(rest);
      g.translate(-L.cx, -L.cy);
      this.drawTaskCard(g, L, L.cx, L.cy, tb.cw, tb.ch, fk < 1 ? Math.cos((1 - fk) * Math.PI) : 1, k < 1.8 ? 1 - (k - 1) / 0.8 : 0);
      g.restore();
      // AWAITING ORDERS: an empty hero slot under each card pulses (a policy pick shows as a ghost)
      if (gate) {
        const sx = L.cx;
        const sy = L.cy + tb.ch / 2 + 2;
        const r = clamp(tb.cw * 0.13, 6, 11);
        const ghost = P.gate && P.gate.slots.get(L.id);
        g.save();
        g.fillStyle = '#120c26';
        g.beginPath();
        g.arc(sx, sy, r + 2, 0, TAU);
        g.fill();
        g.strokeStyle = L.tp.color;
        g.lineWidth = 1.5;
        g.globalAlpha = 0.55 + 0.4 * Math.sin(now * 4 + L.idx * 0.9);
        g.setLineDash([3, 3]);
        g.lineDashOffset = -now * 10;
        g.beginPath();
        g.arc(sx, sy, r * (1 + 0.08 * Math.sin(now * 4 + L.idx)), 0, TAU);
        g.stroke();
        g.setLineDash([]);
        g.restore();
        if (ghost) this.drawHero(g, sx, sy + r * 0.85, r / 17, ghost, 0.55);
        else {
          g.font = `${Math.round(r * 1.2)}px ${FONT_DISPLAY}`;
          g.fillStyle = L.tp.color;
          g.globalAlpha = 0.7;
          g.textBaseline = 'middle';
          g.fillText('+', sx, sy + 0.5);
          g.textBaseline = 'alphabetic';
          g.globalAlpha = 1;
        }
      }
    }
    if (!lanes.length && P.stage !== 'plan') {
      g.font = `bold 12px ${FONT_BODY}`;
      g.fillStyle = C.dim;
      g.fillText(t('party.arena.manual'), W / 2, H * 0.42);
    }
    // status lines
    g.textAlign = 'center';
    if (gate) {
      const pulse = 0.65 + 0.35 * Math.sin(now * 3);
      g.save();
      g.globalAlpha = pulse;
      g.font = `13px ${FONT_DISPLAY}`;
      g.lineWidth = 4;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText('AWAITING ORDERS', W / 2, 22);
      g.fillStyle = C.lemon;
      g.fillText('AWAITING ORDERS', W / 2, 22);
      g.restore();
      // the bench: heroes ready to be picked, idling
      const bench = P.bench;
      const bs = clamp(H / 520, 0.5, 0.8);
      const span = Math.min(W * 0.6, bench.length * 54 * bs + 20);
      bench.forEach((h, i) => {
        const x = W / 2 - span / 2 + (span * (i + 0.5)) / Math.max(1, bench.length);
        const wave = Math.sin(now * 0.7 + h.phase * 3) > 0.93;
        if (wave && now - h.swingAt > 1) h.swingAt = now;
        this.drawHero(g, x, H - 10, bs, h, 0.85);
      });
      g.font = `bold 12px ${FONT_BODY}`;
      g.fillStyle = C.lemon;
      g.fillText(t('party.arena.awaitHint'), W / 2, H - 52 * bs - 26);
      g.font = `11px ${FONT_BODY}`;
      g.fillStyle = C.dim;
      g.fillText(t('party.arena.clickToOpen'), W / 2, H - 52 * bs - 12);
    } else if (lanes.length) {
      g.font = `bold 12px ${FONT_BODY}`;
      g.fillStyle = C.ink;
      g.globalAlpha = 0.8;
      g.fillText(t('party.arena.tasks', { n: lanes.length }), W / 2, 22);
      g.globalAlpha = 1;
      if (P.summary && H > 220) {
        g.font = `10px ${FONT_MONO}`;
        g.fillStyle = C.dim;
        g.fillText(fitText(g, P.summary, W - 120), W / 2, H - 14);
      }
    }
  }

  drawTaskCard(g, L, x, y, w, h, flip = 1, glow = 0) {
    const sx = Math.max(0.04, Math.abs(flip));
    g.save();
    g.translate(x, y);
    g.scale(sx, 1);
    if (flip < 0 || w < 4) {
      g.fillStyle = '#231845';
      roundRect(g, -w / 2, -h / 2, w, h, 6);
      g.fill();
      g.strokeStyle = C.grape;
      g.lineWidth = 1.5;
      g.stroke();
      g.save();
      g.clip();
      g.strokeStyle = 'rgba(163,123,255,0.18)';
      g.lineWidth = 1;
      for (let d = -h; d < w + h; d += 7) {
        g.beginPath();
        g.moveTo(-w / 2 + d, -h / 2);
        g.lineTo(-w / 2 + d - h, h / 2);
        g.stroke();
      }
      g.restore();
      g.fillStyle = C.grape;
      g.font = `${Math.round(h * 0.22)}px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('◆', 0, 0);
      g.restore();
      return;
    }
    const col = L.tp.color;
    roundRect(g, -w / 2, -h / 2, w, h, 6);
    if (glow > 0) {
      g.strokeStyle = col;
      g.globalAlpha = 0.25 * glow;
      g.lineWidth = 4 + 8 * glow;
      g.stroke();
      g.globalAlpha = 1;
    }
    g.fillStyle = '#170f2e';
    g.fill();
    g.save();
    g.clip();
    g.globalAlpha = 0.28;
    g.fillStyle = col;
    g.fillRect(-w / 2, -h / 2, w, h * 0.34);
    g.restore();
    g.strokeStyle = col;
    g.lineWidth = 2;
    roundRect(g, -w / 2, -h / 2, w, h, 6);
    g.stroke();
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.font = `${Math.round(clamp(h * 0.2, 9, 20))}px ${FONT_DISPLAY}`;
    g.fillStyle = '#fff';
    glyph(g, L.tp.icon || '◆', -w / 2 + 5, -h / 2 + h * 0.17);
    g.textAlign = 'right';
    g.font = `${Math.round(clamp(h * 0.1, 7, 10))}px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    g.fillText(L.id, w / 2 - 5, -h / 2 + h * 0.17);
    if (h >= 40) {
      g.textAlign = 'center';
      const fs = Math.round(clamp(w * 0.115, 7, 10));
      g.font = `${fs}px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      const title = L.title || typeLabel(L.tp);
      const words = Array.from(title);
      let l1 = '';
      let i = 0;
      while (i < words.length && g.measureText(l1 + words[i]).width < w - 10) l1 += words[i++];
      const l2 = fitText(g, words.slice(i).join('').trim(), w - 10);
      g.fillText(l1, 0, h * 0.02);
      if (l2 && l2 !== '…') g.fillText(l2, 0, h * 0.02 + fs + 2);
    }
    g.textAlign = 'left';
    g.font = `${Math.round(clamp(h * 0.12, 7, 11))}px ${FONT_DISPLAY}`;
    g.fillStyle = C.dim;
    if (L.writes) glyph(g, '🌿', -w / 2 + 4, h / 2 - h * 0.11);
    g.textAlign = 'right';
    g.font = `${Math.round(clamp(h * 0.1, 7, 9))}px ${FONT_MONO}`;
    g.fillText(`L${L.level}`, w / 2 - 5, h / 2 - h * 0.11);
    g.restore();
  }

  // ── RAID FIELD ──
  drawField(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const t = this.t;
    const lanes = this.pmLanes();
    const E = this.enc && this.enc.party && this.enc.state === 'wait' ? this.enc : null;
    // palpable RAID camera jolt: sustained shake + zoom punch + micro-tilt (strictly 0 in FX: CALM)
    g.save();
    const cam = P.cam;
    if (!this.pmCalm() && cam && (cam.shake > 0.35 || cam.zoom > 0.0015 || Math.abs(cam.rot) > 0.0005)) {
      const ox = (Math.random() - 0.5) * cam.shake * 1.35;
      const oy = (Math.random() - 0.5) * cam.shake * 1.35;
      g.translate(W / 2 + ox, H / 2 + oy);
      if (cam.zoom > 0.0015) g.scale(1 + cam.zoom, 1 + cam.zoom);
      if (Math.abs(cam.rot) > 0.0005) g.rotate(cam.rot);
      g.translate(-W / 2, -H / 2);
    }
    this.drawPartySpeed(g);
    // header
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `13px ${FONT_DISPLAY}`;
    const title = E ? (E.titan ? '⚠ MERGE TITAN' : '⚠ BOSS ENCOUNTER') : { judge: 'JUDGEMENT', merge: 'MERGE TITAN' }[P.stage] || 'RAID FIELD';
    g.fillStyle = E ? C.red : STAGE_INFO[P.stage] ? STAGE_INFO[P.stage].color : C.pink;
    const tx = 12 + glyphText(g, title, 12, 22) + 10;
    const fighting = lanes.filter((L) => this.pmLive(L)).length;
    const done = lanes.filter((L) => L.status === 'completed').length;
    g.font = `10px ${E ? FONT_DISPLAY : FONT_MONO}`;
    g.fillStyle = E ? E.color : C.dim;
    const subW = glyphText(g, E ? (E.titan ? `⛙ ${(P.titan && P.titan.n) || ''}` : E.name || '') : `${fighting ? `⚔ ${fighting}  ` : ''}✓ ${done}/${lanes.length}`, tx, 21);
    P._hdrLeftX = tx + subW + 10;
    // phase brackets
    let i0 = 0;
    const levels = [...new Set(lanes.map((L) => L.level))];
    levels.forEach((lv, n) => {
      const group = lanes.filter((L) => L.level === lv);
      if (!group.length) return;
      const y0 = group[0].y + 3;
      const y1 = group[group.length - 1].y + group[group.length - 1].h - 3;
      const st = group.every((L) => L.status === 'completed') ? C.mint : group.some((L) => L.status === 'running') ? C.lemon : group.every((L) => L.locked) ? C.line : C.dim;
      g.strokeStyle = st;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(30, y0);
      g.lineTo(26, y0);
      g.lineTo(26, y1);
      g.lineTo(30, y1);
      g.stroke();
      if (y1 - y0 > 14) {
        g.save();
        g.translate(14, (y0 + y1) / 2);
        g.rotate(-Math.PI / 2);
        g.textAlign = 'center';
        g.font = `8px ${FONT_DISPLAY}`;
        g.fillStyle = st;
        g.fillText(y1 - y0 > 50 ? `PHASE ${n + 1}` : `P${n + 1}`, 0, 3);
        g.restore();
      }
      i0 += group.length;
    });
    for (const L of lanes) this.drawLane(g, L, E);
    // projectiles
    for (const s of P.shots) {
      const k = (t - s.born) / s.dur;
      if (k < 0 || k >= 1) continue;
      const geo = this.pmGeo(s.L);
      const m = this.pmMonPos(s.L);
      const x0 = geo.hx + 12 * geo.s;
      const y0 = geo.feet - 20 * geo.s;
      const x1 = m.x - m.R * 0.5;
      const e = s.kind === 'mana' ? k * k : k;
      const x = x0 + (x1 - x0) * e;
      const arc = s.kind === 'mana' ? Math.sin(k * Math.PI) * (8 + s.jit * 14) * (s.jit > 0.5 ? 1 : -1) : s.kind === 'hammer' ? -Math.sin(k * Math.PI) * 26 * geo.s : 0;
      const y = y0 + (m.y - y0) * e + arc;
      g.save();
      if (s.kind === 'wave') {
        g.strokeStyle = s.color;
        g.globalAlpha = 0.85;
        g.lineWidth = 2.2 * geo.s + 0.6;
        g.lineCap = 'round';
        g.beginPath();
        g.arc(x - 6 * geo.s, y, 9 * geo.s + 2, -1.0, 1.0);
        g.stroke();
        g.globalAlpha = 0.3;
        g.beginPath();
        g.arc(x - 12 * geo.s, y, 9 * geo.s + 2, -0.8, 0.8);
        g.stroke();
      } else if (s.kind === 'mana') {
        g.globalCompositeOperation = 'lighter';
        g.fillStyle = s.color;
        g.globalAlpha = 0.8 * (1 - k * 0.5);
        g.beginPath();
        g.arc(x, y, 1.6 + geo.s, 0, TAU);
        g.fill();
      } else {
        // a skill: the tool's rarity colour, bigger and brighter (additive halo replaces per-shot shadowBlur)
        g.globalCompositeOperation = 'lighter';
        g.fillStyle = s.color;
        if (s.kind === 'bolt') {
          g.strokeStyle = s.color;
          g.lineWidth = 5;
          g.globalAlpha = 0.3;
          g.beginPath();
          g.moveTo(x0, y0);
          for (let j = 1; j <= 5; j++) g.lineTo(x0 + ((x - x0) * j) / 5, y0 + ((y - y0) * j) / 5 + (j < 5 ? (Math.random() - 0.5) * 12 : 0));
          g.stroke();
          g.globalAlpha = 1;
          g.lineWidth = 2.5;
          g.stroke();
        }
        const pr = (s.kind === 'hammer' ? 5 : 4) * geo.s + 1.5;
        g.globalAlpha = 0.35;
        g.beginPath();
        g.arc(x, y, pr * 2.1, 0, TAU);
        g.fill();
        g.globalAlpha = 1;
        g.beginPath();
        g.arc(x, y, pr, 0, TAU);
        g.fill();
        g.globalAlpha = 0.4;
        g.beginPath();
        g.arc(x - 8 * geo.s, y, 3 * geo.s, 0, TAU);
        g.fill();
      }
      g.restore();
    }
    this.drawPartyWaves(g);
    this.drawPartyBeams(g);
    this.drawPartyCrossfire(g);
    this.armory.draw(g);
    this.drawPartyOrbs(g);
    if (P.titan) this.drawTitanStage(g, E);
    if (P.judge && P.stage === 'judge') this.drawJudge(g);
    if (!E) this.drawPartyHud(g);
    if (!E) this.drawFieldFooter(g);
    g.restore();
  }

  drawLane(g, L, E) {
    const P = this.pm;
    const W = this.w;
    const now = this.t;
    if (!(L.h > 0)) return;
    const geo = this.pmGeo(L);
    const { s, hx, mx, mid, feet, R } = geo;
    const x0 = 36;
    const x1 = W - 8;
    const asking = !!(E && E.taskId === L.id);
    const M = L.mon;
    // background: a running lane flows, a waiting lane pulses red (avoid clip() on lanes without diagonal stripes)
    g.globalAlpha = L.status === 'running' ? 0.1 : 0.045;
    g.fillStyle = L.status === 'failed' ? C.red : L.status === 'completed' ? C.mint : L.tp.color;
    g.fillRect(x0, L.y + 1, x1 - x0, L.h - 2);
    if (L.status === 'running' && !L.wait) {
      g.save();
      g.beginPath();
      g.rect(x0, L.y + 1, x1 - x0, L.h - 2);
      g.clip();
      g.globalAlpha = 0.05;
      g.fillStyle = L.tp.color;
      const off = (now * 36) % 26;
      const skew = L.h * 0.5;
      g.beginPath();
      for (let x = x0 - 26 + off; x < x1; x += 26) {
        g.moveTo(x, L.y + L.h);
        g.lineTo(x + 11, L.y + L.h);
        g.lineTo(x + 11 + skew, L.y);
        g.lineTo(x + skew, L.y);
        g.closePath();
      }
      g.fill();
      g.restore();
    }
    if (L.wait || asking) {
      g.globalAlpha = 0.08 + 0.07 * Math.sin(now * 6);
      g.fillStyle = C.red;
      g.fillRect(x0, L.y + 1, x1 - x0, L.h - 2);
    }
    g.globalAlpha = 1;
    g.fillStyle = 'rgba(143,132,184,0.13)';
    g.fillRect(x0, L.y + L.h - 1, x1 - x0, 1);
    const roomy = L.h >= 46; // below that, the task line rides after the hero name (one row)
    // task line (what this lane is)
    if (roomy) {
      g.textAlign = 'left';
      g.textBaseline = 'alphabetic';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText(fitText(g, plain(`${L.tp.icon} ${L.id} · ${L.title || typeLabel(L.tp)}`), Math.max(40, mx - R - hx - 70)), hx + 34 * s, L.y + 12);
    }
    // the monster (a boss while its approval is on screen; loot once it is beaten)
    if (M && !(M.morphAt != null && now < M.morphAt + 0.45)) {
      const pop = M.morphAt != null ? back((now - M.morphAt - 0.45) / 0.3) : 1;
      if (asking && !E.titan) {
        const BR = clamp(L.h * 0.5, 13, 36);
        const beat = E.beatAt ? Math.max(0, 1 - (now - E.beatAt) / 0.35) : 0;
        g.save();
        g.translate(mx - BR * 0.2, mid);
        g.scale(1 + beat * 0.06, 1 + beat * 0.06);
        g.save();
        g.globalCompositeOperation = 'lighter';
        drawGlow(g, 0, 0, BR * (1.45 + beat * 0.25), E.color, 0.34 + beat * 0.2);
        g.restore();
        if (E.tool === 'run_command') this.drawDragon(g, BR, E.color);
        else if (E.tool === 'write_file') this.drawGolem(g, BR, E.color);
        else this.drawHydra(g, BR, E.color);
        g.restore();
        if (L.h >= 34) {
          g.textAlign = 'center';
          g.font = `8px ${FONT_DISPLAY}`;
          g.fillStyle = E.color;
          g.fillText(E.name || '', mx, L.y + 10);
        }
      } else if (L.status === 'running' && P.stage === 'field' && !M.dead) {
        // Active lane fights endless diverse enemy waves (drawn by drawPartyWaves) instead of one static tanky boss
        if (L.wait && !asking) {
          const boss = BOSS_LOOK[L.wait.tool] || { color: String(L.wait.tool || '').startsWith('use_equipment:') ? '#00e5ff' : C.red };
          g.textAlign = 'center';
          g.font = `${Math.round(clamp(R, 9, 14))}px ${FONT_DISPLAY}`;
          g.fillStyle = boss.color;
          g.globalAlpha = 0.6 + 0.4 * Math.sin(now * 6);
          glyphText(g, '⚠', mx + R + 8, mid - R * 0.5);
          g.globalAlpha = 1;
        }
      } else {
        g.save();
        if (pop < 1) {
          g.translate(mx, mid);
          g.scale(Math.max(0.01, pop), Math.max(0.01, pop));
          g.translate(-mx, -mid);
        }
        this.drawMonster(g, mx, mid, R, M, L);
        g.restore();
        if (L.wait && !asking) {
          const boss = BOSS_LOOK[L.wait.tool] || { color: String(L.wait.tool || '').startsWith('use_equipment:') ? '#00e5ff' : C.red };
          g.textAlign = 'center';
          g.font = `${Math.round(clamp(R, 9, 14))}px ${FONT_DISPLAY}`;
          g.fillStyle = boss.color;
          g.globalAlpha = 0.6 + 0.4 * Math.sin(now * 6);
          glyphText(g, '⚠', mx + R + 8, mid - R * 0.5);
          g.globalAlpha = 1;
        }
      }
      // HP bar (with lagging ghost) and flowing ribs while the worker is alive
      if (!M.dead && !asking) {
        const bw = clamp(R * 3, 28, 78);
        const bx = mx - bw / 2;
        let by = mid + R + 5;
        if (by + 5 > L.y + L.h - 1) by = L.y + L.h - 6;
        const frac = this.pmFrac(L);
        g.fillStyle = 'rgba(255,255,255,0.1)';
        g.fillRect(bx, by, bw, 4);
        g.fillStyle = 'rgba(255,255,255,0.6)';
        g.fillRect(bx, by, bw * clamp(M.shown, 0, 1), 4);
        g.fillStyle = M.color;
        g.fillRect(bx, by, bw * frac, 4);
        if (L.status === 'running') {
          g.save();
          g.beginPath();
          g.rect(bx, by, bw * frac, 4);
          g.clip();
          g.strokeStyle = 'rgba(11,7,23,0.45)';
          g.lineWidth = 1.5;
          const off = (now * 16) % 6;
          for (let x = bx + 6 - off; x < bx + bw * frac + 6; x += 6) {
            g.beginPath();
            g.moveTo(x, by + 4);
            g.lineTo(x + 3, by);
            g.stroke();
          }
          g.restore();
          if (M.shield > 0 || SHARE * 0.95 - M.dealt - M.inflight < 1) {
            g.strokeStyle = C.cyan;
            g.globalAlpha = 0.4 + 0.5 * M.shield;
            g.lineWidth = 1;
            g.strokeRect(bx - 1.5, by - 1.5, bw + 3, 7);
            g.globalAlpha = 1;
          }
        }
        if (L.h >= 46) {
          g.textAlign = 'center';
          g.font = `8px ${FONT_DISPLAY}`;
          g.fillStyle = M.color;
          g.globalAlpha = 0.85;
          // a sponsor's monster: "name · MONSTER", cut to the room right of the task's title and inside the arena
          const named = M.sponsor ? fitText(g, `${M.sponsor} · ${M.name}`, 2 * Math.max(36, Math.min(this.w - mx - 4, R + 40))) : M.name;
          g.fillText(named, mx, Math.max(L.y + 10, mid - R - 5));
          g.globalAlpha = 1;
        }
      }
    }
    // the hero (or an empty chair when nobody could take the task)
    if (L.ghost) {
      const k = (now - L.ghost.goneAt) / 1.0;
      if (k < 1) this.drawHero(g, hx - 16 * s, feet, s, L.ghost, 1 - k);
      else L.ghost = null;
    }
    const Hh = L.hero;
    if (Hh) {
      const ek = clamp((now - Hh.enterAt) / 0.75, 0, 1);
      const dx = !this.pmCalm() ? Hh.dx || 0 : 0;
      const x = (ek < 1 ? -20 + (hx + 20) * ease(ek) : hx) + dx;
      this.drawPartyHeroFx(g, L, x, feet, s);
      this.drawHero(g, x, feet, s, Hh, L.locked ? 0.55 : 1);
      if (Hh.state === 'wait') {
        // frozen, waiting for your call: a "!" over the head
        const bs = clamp(9 * s + 3, 7, 13);
        const by = Math.max(L.y + bs + 2, feet - 44 * s - Math.abs(Math.sin(now * 6)) * 3); // stays inside its lane
        g.save();
        g.fillStyle = C.lemon;
        roundRect(g, x - bs * 0.6, by - bs, bs * 1.2, bs * 1.25, 3);
        g.fill();
        g.fillStyle = '#1a1030';
        g.font = `${Math.round(bs)}px ${FONT_DISPLAY}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('!', x, by - bs * 0.38);
        g.restore();
      }
      if (L.h >= 26 && ek >= 1) {
        g.textBaseline = 'alphabetic';
        const below = L.h >= 46;
        g.textAlign = below ? 'center' : 'left';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = Hh.state === 'ko' ? C.dim : Hh.color;
        const nx = below ? x : x + 14 * s + 4;
        const ny = below ? Math.min(L.y + L.h - 3, feet + 10) : mid + 3;
        const tag = `${Hh.name}${Hh.attempt > 1 ? ` #${Hh.attempt}` : ''}`;
        g.fillText(tag, nx, ny);
        if (!below && !L.locked && L.status !== 'blocked') {
          const tw = g.measureText(tag).width;
          g.fillStyle = C.dim;
          g.fillText(fitText(g, ` · ${plain(`${L.tp.icon} ${L.id} · ${L.title || typeLabel(L.tp)}`)}`, Math.max(20, mx - R - nx - tw - 40)), nx + tw, ny);
        }
        if (Hh.tokens && L.h >= 58) {
          g.fillStyle = C.dim;
          g.fillText(`${fmtK(Hh.tokens)} tok`, nx, ny + 10);
        }
      }
      // what it just did: the tool call (skill) or a note, in a bubble
      const age = now - Hh.noteAt;
      if (Hh.note && age < 2.8 && L.h >= 24) {
        g.font = `10px ${FONT_MONO}`;
        const maxW = Math.max(50, mx - R - hx - 60);
        const icon = Hh.skill && now - Hh.skill.at < 2.8 ? `${Hh.skill.icon} ` : '';
        const text = fitText(g, plain(`${icon}${Hh.note}`), maxW - 12);
        const tw = g.measureText(text).width + 12;
        const bx = x + 14 * s + 6;
        const by = Math.max(L.y + 2, feet - 44 * s);
        g.save();
        g.globalAlpha = Math.min(1, (2.8 - age) / 0.4) * Math.min(1, age / 0.1);
        roundRect(g, bx, by, tw, 16, 5);
        g.fillStyle = C.ink;
        g.fill();
        g.strokeStyle = Hh.noteColor || C.ink;
        g.lineWidth = 1.5;
        g.stroke();
        g.fillStyle = '#1a1030';
        g.textAlign = 'left';
        g.textBaseline = 'alphabetic';
        g.fillText(text, bx + 6, by + 12);
        g.restore();
      }
    } else if (L.benched || (L.status === 'failed' && !L.dispatchId)) {
      this.drawChair(g, hx, feet, s);
      if (L.h >= 26) {
        g.textAlign = 'left';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = C.dim;
        g.fillText(t('party.arena.benched'), hx + 14 * s + 4, mid + 3);
      }
    }
    // fog over a lane whose dependencies are not done yet
    if (L.locked) {
      g.save();
      g.beginPath();
      g.rect(x0, L.y + 1, x1 - x0, L.h - 2);
      g.clip();
      for (let i = 0; i < 5; i++) {
        const fx = x0 + (((i * 0.23 + now * 0.025 + L.phase * 0.1) % 1.2) - 0.1) * (x1 - x0);
        const fy = mid + Math.sin(now * 0.7 + i * 1.7) * L.h * 0.2;
        const fr = L.h * 0.95 + 20;
        const fg = g.createRadialGradient(fx, fy, 2, fx, fy, fr);
        fg.addColorStop(0, 'rgba(34,24,66,0.78)');
        fg.addColorStop(1, 'rgba(34,24,66,0)');
        g.fillStyle = fg;
        g.fillRect(fx - fr, fy - fr, fr * 2, fr * 2);
      }
      g.restore();
      if (L.h >= 18) {
        g.textAlign = 'center';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = C.dim;
        const deps = L.deps.length ? L.deps.join(', ') : '…';
        glyphText(g, fitText(g, `⛓ ${t('party.arena.waitsFor', { list: deps })}`, (x1 - x0) * 0.5), (hx + mx) / 2, mid + 3);
      }
    }
    if (L.status === 'blocked') {
      g.save();
      g.beginPath();
      g.rect(x0, L.y + 1, x1 - x0, L.h - 2);
      g.clip();
      g.strokeStyle = 'rgba(255,79,94,0.22)';
      g.lineWidth = 3;
      for (let x = x0 - L.h; x < x1; x += 14) {
        g.beginPath();
        g.moveTo(x, L.y + L.h);
        g.lineTo(x + L.h, L.y);
        g.stroke();
      }
      g.restore();
      if (L.h >= 18) {
        g.textAlign = 'center';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = C.red;
        glyphText(g, `⛓ ${t('party.arena.blocked')}`, (hx + mx) / 2, mid + 3);
      }
    }
    // dependencies done: the fog lifts in one bright sweep
    const uk = (now - L.unlockAt) / 0.6;
    if (uk >= 0 && uk < 1) {
      g.save();
      g.globalAlpha = (1 - uk) * 0.35 * (this.lowFlash ? 0.3 : 1);
      g.fillStyle = '#fff';
      const sx = x0 + (x1 - x0) * uk;
      g.fillRect(sx - 40, L.y + 1, 80, L.h - 2);
      g.restore();
    }
    // right edge: the verdict stamp, else one status glyph
    const ex = W - 20;
    if (L.verdict) {
      const k = clamp((now - L.verdict.at) / 0.22, 0, 1);
      const sc = (1 + (1 - ease(k)) * 1.4) * clamp(L.h / 44, 0.55, 1);
      const col = L.verdict.success ? C.mint : C.red;
      g.save();
      g.translate(ex - 2, mid);
      g.rotate(-0.22);
      g.scale(sc, sc);
      g.globalAlpha = 0.25 + 0.75 * k;
      g.strokeStyle = col;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(0, 0, 12, 0, TAU);
      g.stroke();
      g.fillStyle = col;
      g.globalAlpha *= 0.18;
      g.fill();
      g.globalAlpha = 0.25 + 0.75 * k;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `12px ${FONT_DISPLAY}`;
      g.fillStyle = col;
      g.fillText(L.verdict.success ? '✓' : '✗', 0, L.verdict.score != null ? -3 : 0);
      if (L.verdict.score != null) {
        g.font = `7px ${FONT_MONO}`;
        g.fillText(String(Math.round(L.verdict.score * 100)), 0, 7);
      }
      g.restore();
      g.textBaseline = 'alphabetic';
    } else {
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `11px ${FONT_DISPLAY}`;
      if (L.status === 'running') {
        g.strokeStyle = L.wait ? C.red : L.tp.color;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(ex, mid, 6, now * 5, now * 5 + 4.2);
        g.stroke();
      } else if (L.status === 'completed') {
        g.fillStyle = C.mint;
        g.fillText('✓', ex, mid);
      } else if (L.status === 'failed') {
        g.fillStyle = C.red;
        g.fillText('✗', ex, mid);
      } else if (L.status === 'blocked' || L.status === 'cancelled') {
        g.fillStyle = C.dim;
        glyphText(g, L.status === 'blocked' ? '⛓' : '■', ex, mid);
      } else {
        g.fillStyle = C.dim;
        glyphText(g, L.locked ? '⛓' : '…', ex, mid);
      }
      g.textBaseline = 'alphabetic';
    }
  }
}
