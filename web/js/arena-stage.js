// The ARENA's PARTY stage pieces and the jolts over any stage (Issue #8: moved from arena.js as they were): the judge,
// the MERGE TITAN, the field's footer, what is drawn over the field (RAID START, rank-ups, the finale), and the kernel's
// shield, the plan-limit word and STUCK. arena.js adds these methods to Arena with mixin(Arena, ArenaStage): `this` is
// the Arena.
import { C, FONT_DISPLAY, FONT_MONO } from './theme.js';
import { t } from './i18n.js';
import { clamp, ease, TAU, FONT_BODY, TITAN_COLOR, FINALE, back, glyph, fmtK } from './arena-common.js';
import { RANK_COLORS } from './radar.js';
import { drawIcon } from './icons.js';

export class ArenaStage {
  drawJudge(g) {
    const P = this.pm;
    const J = P.judge;
    const t = this.t;
    const W = this.w;
    const lanes = this.pmLanes();
    if (!lanes.length) return;
    const top = lanes[0].y;
    const bottom = lanes[lanes.length - 1].y + lanes[lanes.length - 1].h;
    const k = ease((t - J.at) / 0.6);
    const x = W / 2;
    const y = -30 + k * 58 + Math.sin(t * 1.6) * 2;
    // the scanning beam sweeps the lanes while the reviewer reads
    const sy = top + (bottom - top) * (0.5 + 0.5 * Math.sin(t * 1.3));
    g.save();
    const beam = g.createLinearGradient(0, sy - 14, 0, sy + 14);
    beam.addColorStop(0, 'rgba(163,123,255,0)');
    beam.addColorStop(0.5, 'rgba(163,123,255,0.18)');
    beam.addColorStop(1, 'rgba(163,123,255,0)');
    g.fillStyle = beam;
    g.fillRect(36, sy - 14, W - 44, 28);
    g.globalAlpha = 0.07;
    g.fillStyle = C.grape;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(36, sy);
    g.lineTo(W - 8, sy);
    g.closePath();
    g.fill();
    g.restore();
    const R = 13;
    g.save();
    g.translate(x, y);
    g.fillStyle = '#2a1f4f';
    g.beginPath();
    g.moveTo(0, -4);
    g.lineTo(-R * 1.4, R * 1.6);
    g.lineTo(R * 1.4, R * 1.6);
    g.closePath();
    g.fill();
    g.strokeStyle = C.grape;
    g.lineWidth = 1.5;
    g.stroke();
    g.fillStyle = '#3b2d6b';
    g.beginPath();
    g.arc(0, -6, R, 0, TAU);
    g.fill();
    g.stroke();
    g.fillStyle = '#fff';
    g.beginPath();
    g.ellipse(0, -6, R * 0.7, R * 0.45, 0, 0, TAU);
    g.fill();
    const look = clamp((sy - y) / 120, -1, 1);
    g.fillStyle = C.grape;
    g.beginPath();
    g.arc(0, -6 + look * 2.5, R * 0.32, 0, TAU);
    g.fill();
    g.fillStyle = '#0b0717';
    g.beginPath();
    g.arc(0, -6 + look * 2.5, R * 0.14, 0, TAU);
    g.fill();
    // the gavel comes down on every stamp
    const bonk = clamp((t - J.bonk) / 0.25, 0, 1);
    const ga = bonk < 1 ? -0.2 + Math.sin(bonk * Math.PI) * 1.2 : -0.9 + Math.sin(t * 2) * 0.1;
    g.translate(R * 1.3, R * 0.6);
    g.rotate(ga);
    g.strokeStyle = '#c9a26b';
    g.lineWidth = 2.2;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(0, -16);
    g.stroke();
    g.fillStyle = '#8a5a2b';
    g.fillRect(-6, -21, 12, 6);
    g.restore();
  }

  drawTitanStage(g, E) {
    const P = this.pm;
    const T = P.titan;
    const now = this.t;
    const tp = this.pmTitanPos();
    if (T.shatterAt != null && now - T.shatterAt > 0.05) {
      if (now - T.shatterAt < 2.2) {
        g.textAlign = 'center';
        g.font = `12px ${FONT_DISPLAY}`;
        g.fillStyle = TITAN_COLOR;
        g.globalAlpha = clamp(2.2 - (now - T.shatterAt), 0, 1);
        g.fillText(`⛙ MERGED${T.commit ? ` · ${T.commit}` : ''}`, tp.x, tp.y);
        g.globalAlpha = 1;
      }
      return;
    }
    const rise = ease((now - T.at) / 1.1);
    const y = tp.y + (1 - rise) * tp.R * 2.4;
    // branches flow from the winning heroes into the titan
    if (T.status === 'rising' || T.status === 'pending') {
      for (const L of this.pmLanes()) {
        if (!L.hero || !L.writes || (L.verdict && !L.verdict.success) || L.status !== 'completed') continue;
        const geo = this.pmGeo(L);
        const x0 = geo.hx + 10 * geo.s;
        const y0 = geo.feet - 18 * geo.s;
        g.save();
        g.strokeStyle = L.hero.color;
        g.globalAlpha = 0.28;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(x0, y0);
        g.quadraticCurveTo((x0 + tp.x) / 2, Math.min(y0, y) - 30, tp.x, y);
        g.stroke();
        for (let j = 0; j < 3; j++) {
          const u = (now * 0.6 + j / 3 + L.phase) % 1;
          const bx = (1 - u) * (1 - u) * x0 + 2 * (1 - u) * u * ((x0 + tp.x) / 2) + u * u * tp.x;
          const by = (1 - u) * (1 - u) * y0 + 2 * (1 - u) * u * (Math.min(y0, y) - 30) + u * u * y;
          g.globalAlpha = 0.85;
          g.fillStyle = L.hero.color;
          g.beginPath();
          g.arc(bx, by, 2, 0, TAU);
          g.fill();
        }
        g.restore();
      }
    }
    if (T.wall != null) {
      // blocked by uncommitted changes: a wall in front of the titan
      const wk = ease((now - T.wall) / 0.4);
      g.save();
      g.globalAlpha = wk;
      g.fillStyle = '#5a3a2a';
      const wx = tp.x - tp.R * 1.5;
      for (let r = 0; r < 4; r++) for (let c = 0; c < 2; c++) g.fillRect(wx + c * 12 + (r % 2) * 6, y - tp.R + r * tp.R * 0.5, 11, tp.R * 0.45);
      g.restore();
    }
    const beat = E && E.titan && E.beatAt ? Math.max(0, 1 - (now - E.beatAt) / 0.35) : 0;
    this.drawTitan(g, tp.x, y, tp.R, T, beat);
    if (P.integrator && !P.integrator.endAt) {
      const ih = P.integrator.hero;
      if (now - ih.swingAt > 0.42) ih.swingAt = now;
      this.drawHero(g, tp.x - tp.R * 1.25, y + tp.R * 0.95, clamp(tp.R / 40, 0.5, 1), ih, 1);
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.lemon;
      g.fillText(t('party.arena.integrate'), tp.x, y + tp.R * 1.25 + 12);
    }
    if (T.wait || (E && E.titan)) {
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      g.globalAlpha = 0.55 + 0.4 * Math.sin(now * 3);
      g.fillText(t('party.arena.titanWaits'), this.w / 2, Math.min(this.h - 8, y + tp.R * 1.25 + 12));
      g.globalAlpha = 1;
    }
  }

  drawTitan(g, x, y, R, T, beat = 0) {
    const t = this.t;
    const roar = clamp(1 - (t - T.roarAt) / 1.2, 0, 1);
    const stag = clamp(1 - (t - T.stagger) / 0.5, 0, 1);
    const denied = T.status === 'denied';
    const stone = denied ? '#3d3858' : '#2b3f66';
    const glow = denied ? C.dim : TITAN_COLOR;
    g.save();
    g.translate(x + (roar ? (Math.random() - 0.5) * 4 * roar : 0) + stag * Math.sin(t * 40) * 3, y);
    const br = 1 + Math.sin(t * 2) * 0.02 + beat * 0.05;
    g.scale(br, br);
    g.shadowColor = glow;
    g.shadowBlur = 14 + beat * 18;
    // legs and torso
    g.fillStyle = stone;
    g.fillRect(-R * 0.45, R * 0.45, R * 0.3, R * 0.6);
    g.fillRect(R * 0.15, R * 0.45, R * 0.3, R * 0.6);
    const tg = g.createLinearGradient(0, -R * 0.4, 0, R * 0.6);
    tg.addColorStop(0, denied ? '#4c4670' : '#3d5a8f');
    tg.addColorStop(1, stone);
    g.fillStyle = tg;
    g.beginPath();
    g.moveTo(-R * 0.72, -R * 0.38);
    g.lineTo(R * 0.72, -R * 0.38);
    g.lineTo(R * 0.5, R * 0.55);
    g.lineTo(-R * 0.5, R * 0.55);
    g.closePath();
    g.fill();
    g.shadowBlur = 0;
    g.strokeStyle = glow;
    g.globalAlpha = 0.7;
    g.lineWidth = 1.5;
    g.stroke();
    g.globalAlpha = 1;
    // arms (raised when it roars)
    const lift = roar * 0.9 + Math.sin(t * 1.6) * 0.06;
    for (const sd of [-1, 1]) {
      g.save();
      g.translate(sd * R * 0.72, -R * 0.3);
      g.rotate(sd * (0.25 + lift));
      g.fillStyle = stone;
      g.fillRect(-R * 0.13, 0, R * 0.26, R * 0.75);
      g.fillStyle = denied ? '#4c4670' : '#3d5a8f';
      g.fillRect(-R * 0.17, R * 0.62, R * 0.34, R * 0.24);
      g.restore();
    }
    // head
    g.fillStyle = denied ? '#4c4670' : '#3d5a8f';
    g.fillRect(-R * 0.28, -R * 0.82, R * 0.56, R * 0.44);
    g.fillStyle = roar ? C.red : glow;
    g.shadowColor = g.fillStyle;
    g.shadowBlur = 8;
    g.fillRect(-R * 0.2, -R * 0.66, R * 0.14, R * 0.06 + roar * R * 0.04);
    g.fillRect(R * 0.06, -R * 0.66, R * 0.14, R * 0.06 + roar * R * 0.04);
    g.shadowBlur = 0;
    // core: the branches converge into it (⛙)
    const pulse = 0.7 + 0.3 * Math.sin(t * 4) + beat * 0.3;
    g.strokeStyle = glow;
    g.lineWidth = 2;
    g.globalAlpha = 0.85;
    g.beginPath();
    g.moveTo(-R * 0.32, -R * 0.25);
    g.quadraticCurveTo(-R * 0.1, -R * 0.1, 0, R * 0.08);
    g.moveTo(R * 0.32, -R * 0.25);
    g.quadraticCurveTo(R * 0.1, -R * 0.1, 0, R * 0.08);
    g.moveTo(0, -R * 0.3);
    g.lineTo(0, R * 0.4);
    g.stroke();
    g.globalAlpha = 1;
    const cg = g.createRadialGradient(0, R * 0.08, 1, 0, R * 0.08, R * 0.24);
    cg.addColorStop(0, '#ffffff');
    cg.addColorStop(0.4, glow);
    cg.addColorStop(1, 'rgba(79,216,255,0)');
    g.globalAlpha = pulse;
    g.fillStyle = cg;
    g.beginPath();
    g.arc(0, R * 0.08, R * 0.24, 0, TAU);
    g.fill();
    g.globalAlpha = 1;
    // cracks (conflict / failed)
    if (T.crack) {
      g.strokeStyle = C.orange;
      g.shadowColor = C.orange;
      g.shadowBlur = 6;
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(-R * 0.5, -R * 0.3);
      g.lineTo(-R * 0.2, -R * 0.05);
      g.lineTo(-R * 0.32, R * 0.15);
      g.lineTo(R * 0.05, R * 0.35);
      g.moveTo(R * 0.55, -R * 0.2);
      g.lineTo(R * 0.25, R * 0.02);
      g.lineTo(R * 0.4, R * 0.3);
      g.stroke();
      g.shadowBlur = 0;
    }
    g.restore();
    if (roar > 0.2) {
      g.save();
      g.strokeStyle = C.red;
      for (let i = 0; i < 3; i++) {
        const k = ((t * 2 + i / 3) % 1);
        g.globalAlpha = (1 - k) * roar * 0.6;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(x, y - R * 0.6, R * (0.5 + k * 1.2), -2.4, -0.7);
        g.stroke();
      }
      g.restore();
    }
  }

  drawFieldFooter(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const now = this.t;
    const lanes = this.pmLanes();
    const total = lanes.length || 1;
    const frac = lanes.filter((L) => L.status === 'completed' || L.status === 'failed').length / total;
    // progress with backward-flowing ribs: the run is alive even between events
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(12, H - 12, W - 24, 5);
    const pg = g.createLinearGradient(12, 0, W - 12, 0);
    pg.addColorStop(0, C.pink);
    pg.addColorStop(1, C.lemon);
    g.fillStyle = pg;
    g.fillRect(12, H - 12, (W - 24) * frac, 5);
    if (!P.finale) {
      g.save();
      g.beginPath();
      g.rect(12, H - 12, W - 24, 5);
      g.clip();
      g.strokeStyle = 'rgba(255,255,255,0.14)';
      g.lineWidth = 2;
      const off = (now * 22) % 10;
      for (let x = 12 + 10 - off; x < W; x += 10) {
        g.beginPath();
        g.moveTo(x, H - 7);
        g.lineTo(x + 4, H - 12);
        g.stroke();
      }
      g.restore();
    }
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.font = `10px ${FONT_DISPLAY}`;
    if (P.stage === 'judge') {
      g.font = `bold 11px ${FONT_BODY}`;
      g.fillStyle = C.grape;
      g.globalAlpha = 0.7 + 0.3 * Math.sin(now * 3);
      g.fillText(`${t('party.arena.judging')}${'.'.repeat(1 + (Math.floor(now * 2.5) % 3))}`, W / 2, H - 18);
    } else if (P.stage === 'field') {
      if (this.pc.ever < 12 && !this.touch && this.pmLanes().some((L) => this.pmLive(L))) {
        g.globalAlpha = 0.5 + 0.3 * Math.sin(now * 4);
        g.fillStyle = C.ink;
        const hint = 'CLICK=HAMMER · HOLD=RUSH · TYPE=THROW · ⏎=BEAM · WHEEL=ROCKETS';
        g.fillText(g.measureText(hint).width < W - 24 ? hint : 'CLICK · HOLD · TYPE · ⏎ · WHEEL', W / 2, H - 18);
      } else if (now - P.lastEvent > 6) {
        g.globalAlpha = 0.55;
        g.fillStyle = C.dim;
        g.font = `11px ${FONT_BODY}`;
        g.fillText(`${t('party.arena.working')}${'.'.repeat(1 + (Math.floor(now * 2) % 3))}`, W / 2, H - 18);
      }
    } else if (P.stage === 'merge' && P.noMerge) {
      g.font = `11px ${FONT_BODY}`;
      g.fillStyle = C.dim;
      g.fillText(t('party.arena.noMerge'), W / 2, H - 18);
    }
    g.globalAlpha = 1;
    // the player's hit streak (top right)
    const S = this.pc;
    if (S.n > 1 && now - S.lastAt < 1.6) {
      const a = clamp((1.6 - (now - S.lastAt)) / 0.4, 0, 1);
      g.save();
      g.globalAlpha = a;
      g.translate(W - 14, 52);
      g.rotate(-0.05);
      const sc = 1 + S.pop * 0.35;
      g.scale(sc, sc);
      g.textAlign = 'right';
      g.font = `20px ${FONT_DISPLAY}`;
      g.lineWidth = 5;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText(`${S.n} HITS`, 0, 0);
      g.fillStyle = S.n >= 100 ? C.pink : S.n >= 50 ? C.orange : S.n >= 25 ? C.grape : S.n >= 10 ? C.lemon : C.ink;
      g.fillText(`${S.n} HITS`, 0, 0);
      g.restore();
    }
  }

  // drawn over the particles: the RAID START slam, the BOSS vignette, rank-ups, the finale
  drawPartyTop(g) {
    const P = this.pm;
    if (!P) return;
    const W = this.w;
    const H = this.h;
    const t = this.t;
    const E = this.enc && this.enc.party && this.enc.state === 'wait' ? this.enc : null;
    if (E) {
      const beat = E.beatAt ? Math.max(0, 1 - (t - E.beatAt) / 0.35) : 0;
      const vg = g.createRadialGradient(W / 2, H * 0.2, Math.min(W, H) * 0.15, W / 2, H * 0.2, Math.max(W, H) * 0.7);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(1, `rgba(255,59,92,${0.14 + beat * 0.18})`);
      g.fillStyle = vg;
      g.fillRect(0, 0, W, H);
    }
    for (const L of this.pmLanes()) {
      if (!L.rank || !L.hero) continue;
      const age = t - L.rank.at;
      if (age > 3) continue;
      const geo = this.pmGeo(L);
      const k = back(age / 0.3);
      g.save();
      g.globalAlpha = clamp((3 - age) / 0.5, 0, 1);
      g.translate(geo.hx + 4, geo.feet - 40 * geo.s - age * 6);
      g.scale(k, k);
      g.textAlign = 'center';
      g.font = `12px ${FONT_DISPLAY}`;
      g.lineWidth = 4;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      const txt = `${L.rank.from} → ${L.rank.to} ▲`; // ▲, not ⬆: drawn as text, ⬆ would be a colour emoji
      g.strokeText(txt, 0, 0);
      g.fillStyle = RANK_COLORS[L.rank.to] || C.lemon;
      g.fillText(txt, 0, 0);
      g.restore();
    }
    this.drawPartyFinalBoss(g);
    if (P.finale) this.drawFinale(g);
    this.drawPartyCutin(g);
    if (P.slam) {
      const age = t - P.slam.at;
      if (age > 1.4) P.slam = null;
      else {
        const sc = 1 + (1 - ease(age / 0.25)) * 1.4;
        g.save();
        g.globalAlpha = clamp((1.4 - age) / 0.35, 0, 1);
        g.translate(W / 2, H * 0.44);
        g.scale(sc, sc);
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = `${Math.round(Math.min(34, W * 0.075))}px ${FONT_DISPLAY}`;
        g.lineWidth = 6;
        g.lineJoin = 'round';
        g.strokeStyle = '#0b0717';
        g.strokeText(P.slam.text, 0, 0);
        g.fillStyle = P.slam.color;
        g.fillText(P.slam.text, 0, 0);
        g.restore();
      }
    }
  }

  drawFinale(g) {
    if (this.drawPartyTally(g)) return;
    const P = this.pm;
    const F = P.finale;
    const W = this.w;
    const H = this.h;
    const now = this.t;
    const age = now - F.at;
    const f = FINALE[F.status] || FINALE.done;
    g.fillStyle = `rgba(10,7,22,${0.42 * ease(age / 0.4)})`;
    g.fillRect(0, 0, W, H);
    const slam = 1 + (1 - ease(age / 0.3)) * 1.5;
    g.save();
    g.translate(W / 2, H * 0.36);
    g.scale(slam, slam);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${Math.round(Math.min(32, W * 0.07))}px ${FONT_DISPLAY}`;
    g.lineWidth = 6;
    g.lineJoin = 'round';
    g.strokeStyle = '#0b0717';
    g.strokeText(f.title, 0, 0);
    g.fillStyle = f.color;
    g.fillText(f.title, 0, 0);
    g.restore();
    if (age < 0.35) return;
    const a = ease((age - 0.35) / 0.3);
    g.globalAlpha = a;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    // one chip per task: its icon, coloured by the verdict
    const lanes = this.pmLanes();
    const cw = Math.min(30, (W - 60) / Math.max(1, lanes.length));
    lanes.forEach((L, i) => {
      const x = W / 2 + (i - (lanes.length - 1) / 2) * cw;
      const ok = L.verdict ? L.verdict.success : L.status === 'completed';
      g.font = `${Math.round(cw * 0.5)}px ${FONT_DISPLAY}`;
      g.fillStyle = '#fff';
      glyph(g, L.tp.icon || '◆', x, H * 0.36 + 36);
      g.font = `${Math.round(cw * 0.42)}px ${FONT_DISPLAY}`;
      g.fillStyle = ok ? C.mint : C.red;
      g.fillText(ok ? '✓' : '✗', x, H * 0.36 + 52);
    });
    const m = F.merge || {};
    const mergeText = m.status === 'merged' ? `⛙ MERGED${m.commit ? ` · ${String(m.commit).slice(0, 7)}` : ''}` : m.status === 'written' ? `⛙ WRITTEN BACK · ${m.n || 0} FILES` : m.status === 'kept' ? t('party.arena.kept') : m.status === 'denied' ? t('party.arena.denied') : m.status === 'conflict' ? t('party.arena.conflict') : m.status === 'blocked-dirty' ? t('party.arena.dirty') : m.status === 'failed' ? t('party.arena.mergeFailed') : P.noMerge || m.status === 'none' ? t('party.arena.noMerge') : '';
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    const tok = F.tokens ? (Number(F.tokens.in) || 0) + (Number(F.tokens.out) || 0) : 0;
    g.fillText([`✓ ${F.ok} / ${F.total}`, mergeText, tok ? `${fmtK(tok)} tok` : ''].filter(Boolean).join('  ·  '), W / 2, H * 0.36 + 72);
    g.globalAlpha = 1;
  }

  // the kernel refused a move: a shield slams down over the stage with the rule's name
  shield(label) {
    this.shieldFx = { t: this.t, label };
    this.shake = Math.max(this.shake, 8);
    this.flashAll = Math.max(this.flashAll, 0.18);
    this.ring(this.w / 2, this.h * 0.42, Math.min(this.w, this.h) * 0.32, C.mint, 0.45, 6);
    this.spawn(this.w / 2, this.h * 0.42, 34, { colors: [C.mint, '#ffffff'], speed: 380, g: 500, life: 0.7 });
  }

  drawShield(g) {
    const s = this.shieldFx;
    if (!s) return;
    const age = this.t - s.t;
    if (age > 1.6) {
      this.shieldFx = null;
      return;
    }
    const slam = age < 0.14 ? 1.9 - (age / 0.14) * 0.9 : 1;
    const alpha = age > 1.2 ? 1 - (age - 1.2) / 0.4 : 1;
    const size = Math.round(Math.min(this.w, this.h) * 0.22 * slam);
    g.save();
    g.globalAlpha = alpha;
    g.fillStyle = C.mint;
    drawIcon(g, 'shield', Math.round(this.w / 2 - size / 2), Math.round(this.h * 0.42 - size / 2), size);
    g.textAlign = 'center';
    g.font = `13px ${FONT_DISPLAY}`;
    const max = Math.min(this.w - 32, 460);
    const lines = ['REFUSED'];
    let cur = '';
    for (const ch of Array.from(String(s.label || ''))) {
      if (g.measureText(cur + ch).width > max - 24) {
        lines.push(cur);
        cur = ch.trim() ? ch : '';
      } else cur += ch;
    }
    if (cur) lines.push(cur);
    const tw = Math.min(max, Math.max(...lines.map((l) => g.measureText(l).width)) + 24);
    const top = this.h * 0.42 + size / 2 + 6;
    g.fillStyle = 'rgba(0,0,0,0.8)';
    g.fillRect(Math.round(this.w / 2 - tw / 2), Math.round(top), Math.round(tw), lines.length * 18 + 8);
    g.fillStyle = C.mint;
    lines.forEach((l, i) => g.fillText(l, this.w / 2, top + 18 + i * 18));
    g.restore();
  }

  // STUCK ×n: the model repeating a failing call; a jolt and a red word over the stage
  // a plan window nearly (or fully) used up, said by the harness during the turn
  limit(text, reached) {
    this.shake = Math.max(this.shake, reached ? 10 : 4);
    this.flashAll = Math.max(this.flashAll, reached ? 0.14 : 0.06);
    this.pop(this.w / 2, this.h * 0.26, text, reached ? C.red : C.orange, reached ? 24 : 18);
  }

  stuck(n) {
    this.shake = Math.max(this.shake, 6 + Math.min(10, n * 2));
    this.flashAll = Math.max(this.flashAll, 0.12);
    this.pop(this.w / 2, this.h * 0.32, `STUCK ×${n}`, C.red, 22 + Math.min(10, n * 2));
  }
}
