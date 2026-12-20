// Drawing the LAB Mode Verification Cascade board (web/js/lab-board.js).
// Mirrors swarm-draw.js visual juice: camera jolt, kinetic speedlines, neon lasers & super rail-lasers,
// volley bolts, gate hit cracks & shatters, counter-lasers, Taster buff auras, Escape crossfire web,
// ARENA-local slanted cut-ins, 3-stage Final Convergence mega-beam + chained explosions, and result tally.
// Zero direct emojis; uses Canvas geometry, pixel hero sprites (arena.drawHero), and icons.js (drawIcon).
import { C, FONT_DISPLAY, FONT_MONO } from './theme.js';
import { drawIcon } from './icons.js';
import {
  TAU, clamp, ease, fitText, roundRect, drawGlow, glint, stepColor, FONT_BODY,
} from './arena-common.js';

export const GOLD = '#ffd23f';

export const GATE_DEFS = [
  { id: 'verify', label: 'VERIFY', short: 'VRF', color: '#4fffb0', icon: 'bolt' },
  { id: 'refute', label: 'REFUTE', short: 'RFT', color: '#ffb347', icon: 'shield' },
  { id: 'confirm', label: 'CONFIRM', short: 'CFM', color: '#4fd8ff', icon: 'check' },
  { id: 'verified', label: 'VERIFIED', short: 'OK', color: GOLD, icon: 'star' },
];

export const LENS_COLORS = {
  leap: '#4fd8ff',
  deep: '#a37bff',
  test: '#4fffb0',
  lit: '#ffe14f',
  attack: '#ff5c7a',
  invent: '#ff8a3d',
  check: '#7af0ff',
};

export function fmtScore(v) {
  if (v == null || !Number.isFinite(Number(v))) return '-';
  const n = Number(v);
  if (Math.abs(n) >= 100) return n.toFixed(1);
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

export function fmtDelta(best, base) {
  if (best == null || base == null || !Number.isFinite(Number(best)) || !Number.isFinite(Number(base)) || Number(base) === 0) return '';
  const pct = ((Number(best) - Number(base)) / Math.abs(Number(base))) * 100;
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

function shotPoint(x0, y0, x1, y1, arc, k) {
  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5 + arc;
  const u = 1 - k;
  return {
    x: u * u * x0 + 2 * u * k * mx + k * k * x1,
    y: u * u * y0 + 2 * u * k * my + k * k * y1,
  };
}

function hexPath(g, x, y, r, rot = 0) {
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = rot + (i / 6) * TAU + Math.PI / 6;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i) g.lineTo(px, py);
    else g.moveTo(px, py);
  }
  g.closePath();
}

export function drawLab(B, g) {
  const L = B.L();
  const now = B.a.t;
  g.save();
  // Camera punch (sustained shake + zoom kick + micro-tilt; strictly off in CALM / reduceMotion)
  const cam = B.cam;
  if (!B.calm && cam && (cam.shake > 0.35 || cam.zoom > 0.0015 || Math.abs(cam.rot) > 0.0005)) {
    const ox = (Math.random() - 0.5) * cam.shake * 1.25;
    const oy = (Math.random() - 0.5) * cam.shake * 1.25;
    g.translate(L.w / 2 + ox, L.h / 2 + oy);
    if (cam.zoom > 0.0015) g.scale(1 + cam.zoom, 1 + cam.zoom);
    if (Math.abs(cam.rot) > 0.0005) g.rotate(cam.rot);
    g.translate(-L.w / 2, -L.h / 2);
  }
  g.textBaseline = 'alphabetic';

  drawSpeedBackdrop(B, g, L, now);
  drawBackdrop(B, g, L, now);
  drawRails(B, g, L, now);
  drawGates(B, g, L, now);
  drawGateCracks(B, g, L, now);
  drawCoreAndBin(B, g, L, now);
  drawBranches(B, g, L, now);
  drawOrbs(B, g, L, now);
  drawShots(B, g, L, now);
  drawBeams(B, g, L, now);
  drawCounterBeams(B, g, L, now);
  drawCrossfire(B, g, L, now);
  drawEvolution(B, g, L, now);
  drawFinalConvergence(B, g, L, now);
  drawShuttersAndFalling(B, g, L, now);
  drawBooms(B, g, L, now);
  drawRipples(B, g, L, now);
  drawHud(B, g, L, now);
  drawChain(B, g, L, now);
  drawBottomTicker(B, g, L, now);

  g.restore();
}

export function drawLabTop(B, g) {
  const L = B.L();
  const now = B.a.t;
  g.save();
  g.textBaseline = 'alphabetic';
  drawSlashes(B, g, L, now);
  drawAlertOverlay(B, g, L);
  drawTastings(B, g, L, now);
  drawCutin(B, g, L, now);
  drawBanners(B, g, L, now);
  if (B.finale) drawFinale(B, g, L, now);
  g.restore();
}

// Kinetic horizontal streaks behind the cascade course as CHAIN climbs or heavy impacts hit (off in CALM)
function drawSpeedBackdrop(B, g, L, now) {
  if (B.calm || B.lite) return;
  const ch = B.chain ? B.chain.n : 0;
  const shake = B.cam ? B.cam.shake : 0;
  const fin = B.finaleSeq && B.finaleSeq.active && B.finaleSeq.phase !== 'done';
  if (ch < 6 && shake < 7 && !fin && !B.crossfire) return;
  const intensity = clamp(ch / 45 + shake / 28 + (fin ? 0.8 : 0), 0.2, 1);
  const count = Math.round(6 + intensity * 12);
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.strokeStyle = fin || ch >= 28 ? GOLD : B.crossfire ? '#b47aff' : C.cyan;
  g.lineWidth = 1.2;
  g.globalAlpha = 0.08 + intensity * 0.14;
  g.beginPath();
  for (let i = 0; i < count; i++) {
    const y = L.topY + ((i * 53.7 + 11) % Math.max(20, L.courseH));
    const len = 28 + ((i * 37) % 56) * intensity;
    const x = ((now * (320 + (i % 5) * 90) + i * 97) % (L.w + len)) - len;
    g.moveTo(x, y);
    g.lineTo(x + len, y);
  }
  g.stroke();
  g.restore();
}

function drawBackdrop(B, g, L, now) {
  if (B.lite) return;
  g.save();
  g.strokeStyle = 'rgba(79,216,255,0.055)';
  g.lineWidth = 1;
  const step = 28;
  const off = B.a.reduceMotion ? 0 : (now * 14) % step;
  g.beginPath();
  for (let x = L.gateStart - step + off; x < L.coreX0; x += step) {
    if (x < L.laneX + L.laneW) continue;
    g.moveTo(Math.round(x) + 0.5, L.topY);
    g.lineTo(Math.round(x) + 0.5, L.botY);
  }
  for (let y = L.topY; y <= L.botY; y += step) {
    g.moveTo(L.laneX + L.laneW, Math.round(y) + 0.5);
    g.lineTo(L.coreX0, Math.round(y) + 0.5);
  }
  g.stroke();
  g.restore();
}

function drawHud(B, g, L, now) {
  g.save();
  g.fillStyle = 'rgba(7,10,22,0.92)';
  g.fillRect(0, L.hudTop, L.w, L.hudH);
  g.fillStyle = 'rgba(79,216,255,0.22)';
  if (L.hudTop > 0) g.fillRect(0, L.hudTop, L.w, 1);
  g.fillRect(0, L.hudBottom - 1, L.w, 1);

  let lx = L.padX;
  const midY = L.hudTop + (L.hudH - 3) * 0.52;
  g.fillStyle = B.track === 'optimize' ? GOLD : C.cyan;
  drawIcon(g, 'lab', Math.round(lx), Math.round(midY - 8), 16);
  lx += 19;

  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.font = `${L.narrow ? 10 : 12}px ${FONT_DISPLAY}`;
  g.fillStyle = B.track === 'optimize' ? GOLD : C.cyan;
  const modeStr = B.track === 'optimize'
    ? (L.narrow ? 'LAB · OPT' : 'LAB · OPTIMIZE')
    : 'LAB · AUDIT';
  g.fillText(modeStr, lx, midY);
  lx += g.measureText(modeStr).width + (L.narrow ? 6 : 10);

  if (B.isDemo && !L.narrow) {
    g.font = `9px ${FONT_MONO}`;
    const dw = g.measureText('DEMO').width + 8;
    roundRect(g, lx, midY - 6.5, dw, 13, 3);
    g.fillStyle = 'rgba(163,123,255,0.22)';
    g.fill();
    g.strokeStyle = C.grape;
    g.lineWidth = 1;
    g.stroke();
    g.fillStyle = '#e0d0ff';
    g.fillText('DEMO', lx + 4, midY + 0.5);
    lx += dw + 8;
  }

  g.font = `${L.narrow ? 9 : 11}px ${FONT_MONO}`;
  g.fillStyle = C.ink;
  const genStr = `GEN ${B.gen}/${B.maxGen}`;
  g.fillText(genStr, lx, midY);

  g.textAlign = 'right';
  let rx = L.w - L.padX;
  if (!L.narrow) {
    const elapsedS = Math.max(0, Math.floor((Date.now() - B.startedWall) / 1000));
    let timeTxt = '';
    if (B.timeLimitMin > 0 && !B.isDemo) {
      const remS = Math.max(0, B.timeLimitMin * 60 - elapsedS);
      timeTxt = `${Math.floor(remS / 60)}m${String(remS % 60).padStart(2, '0')}s`;
    } else {
      timeTxt = `${Math.floor(elapsedS / 60)}:${String(elapsedS % 60).padStart(2, '0')}`;
    }
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = '#b8c4e0';
    g.fillText(timeTxt, rx, midY);
    rx -= g.measureText(timeTxt).width + 10;
  }

  g.font = `${L.narrow ? 9 : 11}px ${FONT_MONO}`;
  const doorsTxt = `DOORS ${B.counts.doors}`;
  g.fillStyle = B.counts.doors > 0 ? '#ff6b81' : '#b8c4e0';
  g.fillText(doorsTxt, rx, midY);
  rx -= g.measureText(doorsTxt).width + (L.narrow ? 8 : 12);

  if (B.track === 'optimize' && B.bestScore != null) {
    const delta = fmtDelta(B.bestScore, B.baselineScore);
    const bestVal = L.narrow ? Number(B.bestScore).toFixed(1) : fmtScore(B.bestScore);
    const bestTxt = L.tiny ? `BEST ${bestVal}` : `BEST ${bestVal}${delta ? ` (${delta})` : ''}`;
    g.fillStyle = GOLD;
    g.fillText(bestTxt, rx, midY);
  } else {
    const verTxt = `VERIFIED ${B.counts.verified}`;
    g.fillStyle = B.counts.verified > 0 ? C.mint : C.ink;
    g.fillText(verTxt, rx, midY);
  }

  const prog = B.ended ? 1 : clamp((Math.max(0, B.gen - 1) + 0.55) / Math.max(1, B.maxGen), 0.06, 1);
  const barY = L.hudBottom - 3;
  g.fillStyle = 'rgba(79,216,255,0.12)';
  g.fillRect(0, barY, L.w, 3);
  const barCol = B.ended ? GOLD : B.track === 'optimize' ? GOLD : C.cyan;
  g.fillStyle = barCol;
  g.fillRect(0, barY, Math.round(L.w * prog), 3);
  if (!B.a.reduceMotion && !B.ended) {
    const sx = ((now * 160) % Math.max(20, L.w * prog));
    g.fillStyle = 'rgba(255,255,255,0.72)';
    g.fillRect(sx, barY, 20, 3);
  }
  g.restore();
}

// HIT CHAIN badge sitting cleanly in the reserved header strip directly above Lane 0 (zero overlap)
function drawChain(B, g, L, now) {
  const Ch = B.chain;
  if (!Ch || Ch.n < 2) return;
  const left = 1 - (now - Ch.at) / 3.8;
  if (left <= 0) return;
  const y = L.hudBottom + 9.5;
  const x = L.laneX + 2;

  g.save();
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  const col = Ch.stage >= 5 ? stepColor(5, now) : [C.cyan, C.mint, C.lemon, C.orange, C.pink][Ch.stage] || C.cyan;
  const pop = B.calm ? 1 : 1 + Ch.pop * 0.2;
  g.save();
  g.translate(x, y);
  g.scale(pop, pop);
  g.font = `${L.narrow ? 10 : 12}px ${FONT_DISPLAY}`;
  g.lineWidth = 3.5;
  g.lineJoin = 'round';
  g.strokeStyle = '#070a16';
  const label = `CHAIN ×${Ch.n}`;
  g.strokeText(label, 0, 0);
  g.fillStyle = col;
  g.fillText(label, 0, 0);
  const lw = g.measureText(label).width;
  g.restore();
  // Thin decay bar under chain text
  const barW = Math.min(L.laneW - 8, Math.max(46, lw));
  g.fillStyle = 'rgba(255,255,255,0.16)';
  g.fillRect(x, y + 6, barW, 2);
  g.fillStyle = col;
  g.fillRect(x, y + 6, barW * clamp(left, 0, 1), 2);
  g.restore();
}

function drawRails(B, g, L, now) {
  g.save();
  const x0 = L.laneX + L.laneW;
  const x1 = L.coreX0;
  const boosted = now < B.tasterBoostUntil && !B.ended;
  for (let i = 0; i < L.lanes; i++) {
    const y = B.laneY(i);
    const id = B.activeIds[i];
    const b = id ? B.branches.get(id) : null;
    const alive = b && b.status === 'running';
    const won = b && b.status === 'verified';
    g.strokeStyle = won ? 'rgba(255,210,63,0.4)' : boosted && alive ? 'rgba(255,210,63,0.32)' : alive ? 'rgba(79,216,255,0.24)' : 'rgba(130,140,180,0.12)';
    g.lineWidth = won ? 2 : 1;
    g.beginPath();
    g.moveTo(x0, y);
    g.lineTo(x1, y);
    g.stroke();

    if (alive && !B.a.reduceMotion && !B.lite) {
      g.save();
      g.strokeStyle = boosted ? GOLD : b.isEscape ? '#b47aff' : b.color;
      g.globalAlpha = boosted ? 0.42 : 0.28;
      g.lineWidth = 1.6;
      g.setLineDash([7, 13]);
      g.lineDashOffset = -now * (boosted ? 76 : 44) - i * 11;
      g.beginPath();
      g.moveTo(x0, y);
      g.lineTo(Math.min(x1, b.orbX), y);
      g.stroke();
      g.restore();
    }
  }
  g.restore();
}

function drawGates(B, g, L, now) {
  const topY = L.topY;
  const botY = L.botY;
  const pulse = B.a.reduceMotion ? 0.5 : 0.5 + 0.5 * Math.sin(now * 3.8);

  for (let i = 0; i < 4; i++) {
    const def = GATE_DEFS[i];
    const gx = L.gateXs[i];
    const fl = B.gateFlash[i];
    const hit = B.gateHit[i];
    const fail = B.gateFail[i];
    const col = fail > 0.25 ? C.red : hit > 0.45 && !B.a.lowFlash ? '#ffffff' : def.color;

    g.save();
    // Gate hit/break glow aura
    if (!B.lite && (fl > 0.05 || fail > 0.05 || hit > 0.08)) {
      const strength = Math.max(fl, fail, hit * 0.65);
      const glowA = (B.a.lowFlash ? 0.14 : 0.34) * strength;
      g.fillStyle = fail > 0.25 ? C.red : def.color;
      g.globalAlpha = glowA;
      g.fillRect(gx - (6 + fl * 6), topY, 12 + fl * 12, botY - topY);
      g.globalAlpha = 1;
    }

    if (i === 0) {
      g.strokeStyle = col;
      g.lineWidth = 1.8 + fl * 2.4 + hit * 1.1;
      g.globalAlpha = 0.5 + 0.22 * pulse + fl * 0.35;
      g.beginPath();
      g.moveTo(gx - 2.2, topY + 6);
      g.lineTo(gx - 2.2, botY - 4);
      g.moveTo(gx + 2.2, topY + 6);
      g.lineTo(gx + 2.2, botY - 4);
      g.stroke();
    } else if (i === 1) {
      g.strokeStyle = col;
      g.lineWidth = 1.7 + fl * 2.2 + hit * 1.1;
      g.globalAlpha = 0.52 + 0.2 * pulse + fl * 0.35;
      g.setLineDash([7, 5]);
      g.lineDashOffset = B.a.reduceMotion ? 0 : now * 18;
      g.beginPath();
      g.moveTo(gx, topY + 6);
      g.lineTo(gx, botY - 4);
      g.stroke();
      g.setLineDash([]);
      if (!B.lite) {
        g.globalAlpha = 0.44 + fl * 0.45;
        for (let y = topY + 24; y < botY - 16; y += 32) {
          hexPath(g, gx, y, 5.5 + fl * 2, 0);
          g.stroke();
        }
      }
    } else if (i === 2) {
      g.strokeStyle = col;
      g.lineWidth = 1.9 + fl * 2.4 + hit * 1.1;
      g.globalAlpha = 0.52 + 0.22 * pulse + fl * 0.35;
      g.beginPath();
      g.moveTo(gx, topY + 6);
      g.lineTo(gx, botY - 4);
      g.stroke();
      const step = B.lite ? 44 : 30;
      g.fillStyle = col;
      for (let y = topY + 22; y < botY - 16; y += step) {
        const r = 4.8 + fl * 2.8;
        g.globalAlpha = 0.36 + fl * 0.5;
        g.beginPath();
        g.moveTo(gx, y - r);
        g.lineTo(gx + r * 0.72, y);
        g.lineTo(gx, y + r);
        g.lineTo(gx - r * 0.72, y);
        g.closePath();
        g.fill();
      }
    } else {
      g.strokeStyle = col;
      g.lineWidth = 2.4 + fl * 2.6 + hit * 1.2;
      g.globalAlpha = 0.58 + 0.25 * pulse + fl * 0.35;
      g.beginPath();
      g.moveTo(gx, topY + 6);
      g.lineTo(gx, botY - 4);
      g.stroke();
      if (!B.lite) {
        g.strokeStyle = C.mint;
        g.lineWidth = 1.1;
        g.globalAlpha = 0.4 + fl * 0.4;
        g.beginPath();
        g.moveTo(gx + 4, topY + 10);
        g.lineTo(gx + 4, botY - 8);
        g.stroke();
      }
    }

    // Top gate label cap
    g.globalAlpha = 1;
    g.fillStyle = 'rgba(7,10,22,0.94)';
    const lbl = L.tiny ? def.short : def.label;
    g.font = `${L.narrow ? 8 : 9}px ${FONT_DISPLAY}`;
    const lw = g.measureText(lbl).width + 8;
    const bx = clamp(gx - lw / 2, L.gateStart - 10, L.coreX0 - lw - 2);
    const by = L.hudBottom + 3;
    roundRect(g, bx, by, lw, 13, 3);
    g.fill();
    g.strokeStyle = fail > 0.25 ? C.red : def.color;
    g.lineWidth = 1 + fl * 1.2;
    g.stroke();
    g.fillStyle = fail > 0.25 ? C.red : def.color;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(lbl, bx + lw / 2, by + 7);

    if (i === 2 && !L.narrow) {
      g.font = `7px ${FONT_MONO}`;
      g.fillStyle = 'rgba(79,216,255,0.82)';
      g.fillText('LEAN4', gx, botY + 8);
    }

    g.fillStyle = def.color;
    g.beginPath();
    g.arc(gx, botY - 2, 2.8 + fl * 1.5, 0, TAU);
    g.fill();
    g.restore();
  }
}

// Jagged fracture lines stamped onto gates whenever shots/breaks slam into them
function drawGateCracks(B, g, L, now) {
  if (!B.gateCracks || !B.gateCracks.length) return;
  g.save();
  g.lineCap = 'round';
  for (const cr of B.gateCracks) {
    const k = clamp((now - cr.born) / cr.dur, 0, 1);
    if (k >= 1) continue;
    const gx = L.gateXs[cr.gate];
    const alpha = (1 - k) * (cr.big ? 0.95 : 0.72);
    g.globalAlpha = alpha;
    g.strokeStyle = cr.color;
    g.lineWidth = cr.big ? 2.2 : 1.4;
    for (const seg of cr.segs) {
      g.beginPath();
      g.moveTo(gx, cr.y);
      g.lineTo(gx + seg[0], cr.y + seg[1]);
      g.lineTo(gx + seg[2], cr.y + seg[3]);
      g.stroke();
    }
    if (cr.big && k < 0.45) {
      g.strokeStyle = '#ffffff';
      g.lineWidth = 1;
      g.beginPath();
      g.arc(gx, cr.y, 4 + k * 24, 0, TAU);
      g.stroke();
    }
  }
  g.restore();
}

function drawCoreAndBin(B, g, L, now) {
  g.save();
  const seq = B.finaleSeq;
  const dying = seq && seq.active && seq.phase === 'dying';
  const dead = seq && seq.detonated;
  const jitterX = dying && !B.calm ? (Math.random() - 0.5) * (6 + seq.prog * 14) : 0;
  const jitterY = dying && !B.calm ? (Math.random() - 0.5) * (6 + seq.prog * 14) : 0;
  const cx = L.coreCx + jitterX;
  const cy = L.coreCy + jitterY;
  const r = L.narrow ? 20 : 28;
  const pulse = B.a.reduceMotion ? 0 : Math.sin(now * 2.8) * 0.08;
  const scale = 1 + pulse + B.corePulse * 0.18 + (dying ? seq.prog * 0.16 : 0);

  if (B.track === 'optimize') {
    const tw = L.narrow ? 34 : 48;
    const th = Math.max(66, L.binBox.y - L.topY - 24);
    const tx = cx - tw / 2;
    const ty = L.topY + 10;

    if (!B.lite && (B.corePulse > 0.05 || dying || dead)) {
      const ga = (B.a.lowFlash ? 0.16 : 0.42) * Math.max(B.corePulse, dying ? 0.9 : dead ? 0.5 : 0);
      drawGlow(g, cx, ty + th * 0.5, tw * 1.25, GOLD, ga);
    }
    roundRect(g, tx, ty, tw, th, 6);
    g.fillStyle = dying && !B.a.lowFlash && Math.sin(now * 44) > 0.4 ? 'rgba(255,240,180,0.45)' : 'rgba(10,14,28,0.92)';
    g.fill();
    g.strokeStyle = dying ? '#ffffff' : B.bestScore != null && B.baselineScore != null && B.bestScore !== B.baselineScore ? GOLD : C.cyan;
    g.lineWidth = dying ? 2.4 : 1.6;
    g.stroke();

    let fillFrac = 0.25;
    if (B.baselineScore != null && B.bestScore != null && B.baselineScore !== 0) {
      const gain = (B.bestScore - B.baselineScore) / Math.abs(B.baselineScore);
      fillFrac = clamp(0.42 + Math.max(0, gain) * 1.1, 0.15, 0.94);
    } else if (B.counts.verified > 0) {
      fillFrac = clamp(0.35 + B.counts.verified * 0.18, 0.35, 0.92);
    }
    const fh = Math.round((th - 8) * fillFrac);
    const fy = ty + th - 4 - fh;
    const gr = g.createLinearGradient(0, ty + th, 0, fy);
    gr.addColorStop(0, C.cyan);
    gr.addColorStop(0.55, C.mint);
    gr.addColorStop(1, GOLD);
    roundRect(g, tx + 4, fy, tw - 8, Math.max(4, fh), 3);
    g.fillStyle = gr;
    g.fill();

    if (B.baselineScore != null) {
      const by = ty + th - 4 - Math.round((th - 8) * 0.42);
      g.strokeStyle = 'rgba(255,255,255,0.75)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(tx + 2, by);
      g.lineTo(tx + tw - 2, by);
      g.stroke();
    }

    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${L.narrow ? 9 : 11}px ${FONT_DISPLAY}`;
    g.fillStyle = GOLD;
    g.fillText(B.bestScore != null ? fmtScore(B.bestScore) : 'SCORE', cx, ty + 13);
    const delta = fmtDelta(B.bestScore, B.baselineScore);
    if (delta) {
      g.font = `${L.narrow ? 8 : 9}px ${FONT_MONO}`;
      g.fillStyle = C.mint;
      g.fillText(delta, cx, ty + th - 11);
    }
  } else {
    if (!B.lite) {
      drawGlow(g, cx, cy, r * (1.8 + B.corePulse * 0.6 + (dying ? seq.prog : 0)), B.counts.verified > 0 || dying ? GOLD : C.cyan, (B.a.lowFlash ? 0.16 : 0.36) + B.corePulse * 0.25);
    }
    g.save();
    g.translate(cx, cy);
    g.scale(scale, scale);
    const rot = B.a.reduceMotion ? 0 : now * (dying ? 3.4 : 0.55);
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = rot + (i / 8) * TAU;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i) g.lineTo(px, py);
      else g.moveTo(px, py);
    }
    g.closePath();
    g.fillStyle = dying && !B.a.lowFlash && Math.sin(now * 44) > 0.3 ? 'rgba(255,244,190,0.42)' : 'rgba(10,14,28,0.92)';
    g.fill();
    g.strokeStyle = dying ? '#ffffff' : B.counts.verified > 0 ? GOLD : C.cyan;
    g.lineWidth = dying ? 2.8 : 2;
    g.stroke();

    // Expanding fracture lines across Core during dying phase
    if (dying) {
      g.strokeStyle = '#ffffff';
      g.lineWidth = 1.6;
      const nCr = Math.min(7, 2 + Math.floor(seq.prog * 6));
      for (let i = 0; i < nCr; i++) {
        const a = i * 1.15;
        g.beginPath();
        g.moveTo(0, 0);
        g.lineTo(Math.cos(a) * r * 0.5, Math.sin(a) * r * 0.5);
        g.lineTo(Math.cos(a + 0.22) * r * 0.95, Math.sin(a + 0.22) * r * 0.95);
        g.stroke();
      }
    }

    const shards = Math.min(8, B.counts.verified);
    for (let i = 0; i < shards; i++) {
      const a = -Math.PI / 2 + (i / Math.max(4, shards)) * TAU;
      glint(g, Math.cos(a) * (r * 0.62), Math.sin(a) * (r * 0.62), 5, 5, i % 2 ? GOLD : C.mint);
    }
    g.restore();

    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${L.narrow ? 14 : 18}px ${FONT_DISPLAY}`;
    g.fillStyle = B.counts.verified > 0 ? GOLD : C.ink;
    g.fillText(String(B.counts.verified), cx, cy + 1);
    g.font = `${L.narrow ? 7 : 8}px ${FONT_MONO}`;
    g.fillStyle = C.mint;
    g.fillText('LEDGER', cx, cy + r + 10);
  }

  // Bottom-right Closed-Doors Counter Bin
  const bin = L.binBox;
  const bp = B.doorsBinPulse;
  roundRect(g, bin.x, bin.y, bin.w, bin.h, 5);
  g.fillStyle = bp > 0.1 ? 'rgba(95,18,34,0.94)' : 'rgba(18,10,24,0.88)';
  g.fill();
  g.strokeStyle = B.counts.doors > 0 || bp > 0.1 ? C.red : 'rgba(255,92,122,0.35)';
  g.lineWidth = 1 + bp * 1.8;
  g.stroke();

  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `${L.narrow ? 7 : 8}px ${FONT_MONO}`;
  g.fillStyle = '#ff99a8';
  g.fillText('DOORS', bin.x + bin.w / 2, bin.y + 9);
  g.font = `${L.narrow ? 11 : 13}px ${FONT_DISPLAY}`;
  g.fillStyle = B.counts.doors > 0 ? C.red : '#b8c4e0';
  g.fillText(String(B.counts.doors), bin.x + bin.w / 2, bin.y + bin.h - 9);
  g.restore();
}

function drawBranches(B, g, L, now) {
  const narrow = L.narrow;
  const boosted = now < B.tasterBoostUntil && !B.ended;
  for (let i = 0; i < L.lanes; i++) {
    const id = B.activeIds[i];
    const b = id ? B.branches.get(id) : null;
    const y = B.laneY(i);
    const x = L.laneX;
    const h = L.laneH;
    const top = y - h / 2;

    g.save();
    if (!b) {
      roundRect(g, x, top, L.laneW, h, 6);
      g.fillStyle = 'rgba(12,15,30,0.45)';
      g.fill();
      g.strokeStyle = 'rgba(79,216,255,0.12)';
      g.lineWidth = 1;
      g.stroke();
      g.restore();
      continue;
    }

    b._rect = { x, y: top, w: L.laneW, h };
    const alive = b.status === 'running';
    const won = b.status === 'verified';
    const dead = b.status === 'failed' || b.status === 'blocked' || b.status === 'stopped';
    const accent = won ? GOLD : dead ? C.red : boosted && alive ? GOLD : b.isEscape ? '#b47aff' : b.color;

    // Golden TASTER BOOST aura pulsing around active lanes
    if (alive && boosted && !B.lite) {
      const auraA = (B.a.lowFlash ? 0.14 : 0.28) * (0.65 + 0.35 * Math.sin(now * 10 + i));
      roundRect(g, x - 2, top - 2, L.laneW + 4, h + 4, 8);
      g.strokeStyle = GOLD;
      g.globalAlpha = auraA;
      g.lineWidth = 2.5;
      g.stroke();
      g.globalAlpha = 1;
    }

    roundRect(g, x, top, L.laneW, h, 6);
    g.fillStyle = dead ? 'rgba(20,10,18,0.78)' : won ? 'rgba(28,24,12,0.9)' : 'rgba(11,15,30,0.9)';
    g.fill();
    g.strokeStyle = accent;
    g.globalAlpha = dead ? 0.45 : alive ? 0.9 : 0.95;
    g.lineWidth = b.isEscape || won || (boosted && alive) ? 1.9 : 1.2;
    g.stroke();
    g.globalAlpha = 1;

    g.fillStyle = accent;
    g.fillRect(x + 1, top + 4, 3, Math.max(4, h - 8));

    // Pixel hero sprite with combat recoil kick & generation evolution flash/bounce
    const evoAge = b.evoBorn > 0 ? now - b.evoBorn : 99;
    const evolving = evoAge >= 0 && evoAge < 0.95;
    const ek = evolving ? clamp(evoAge / 0.95, 0, 1) : 1;
    const ef = 1 - ek;
    const evoBounce = evolving && !B.a.reduceMotion ? Math.sin(ek * Math.PI) : 0;
    const heroScale = clamp(h / 54, 0.44, narrow ? 0.62 : 0.76) * (1 + evoBounce * 0.22);
    const kickOff = B.calm ? 0 : (b.dx || 0);
    const hx = x + (narrow ? 17 : 22) + kickOff;
    const hy = top + h - 5 - evoBounce * 5;

    // Vertical evolution light pillar & white-to-gold rim flash when hero evolves into new gen
    if (evolving) {
      const eCol = b.isEscape ? '#b47aff' : (B.evolution ? B.evolution.color : GOLD);
      const dim = B.a.lowFlash ? 0.45 : 1;
      g.save();
      const pw = (4 + ef * 16);
      g.globalAlpha = ef * 0.42 * dim;
      g.fillStyle = eCol;
      g.fillRect(hx - pw / 2, top - 6, pw, h + 12);
      g.globalAlpha = ef * 0.72 * dim;
      g.fillStyle = '#ffffff';
      g.fillRect(hx - Math.max(1.5, pw * 0.24), top - 4, Math.max(3, pw * 0.48), h + 8);
      if (ek < 0.38 && !B.calm) {
        roundRect(g, x, top, L.laneW, h, 6);
        g.globalAlpha = (1 - ek / 0.38) * 0.35 * dim;
        g.fillStyle = '#ffffff';
        g.fill();
      }
      g.restore();
    }

    if (alive && boosted && !B.lite) {
      drawGlow(g, hx, hy - h * 0.35, h * 0.55, GOLD, B.a.lowFlash ? 0.14 : 0.32);
    }
    B.a.drawHero(g, hx, hy, heroScale, b.hero, dead ? 0.55 : 1);

    const tx = x + (narrow ? 32 : 42);
    const tw = Math.max(24, L.laneW - (tx - x) - 6);

    const lensTxt = b.lens.toUpperCase();
    const lensCol = LENS_COLORS[b.lens] || C.cyan;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.font = `${narrow ? 9 : 10}px ${FONT_DISPLAY}`;
    g.fillStyle = dead ? '#b0a6c4' : lensCol;
    const line1Y = top + Math.min(13, h * 0.34);
    g.fillText(lensTxt, tx, line1Y);

    const tierTxt = b.tier === 'local' ? 'LOCAL' : (narrow ? 'FRNT' : 'FRONTIER');
    g.font = `${narrow ? 7 : 8}px ${FONT_MONO}`;
    const pillW = g.measureText(tierTxt).width + 6;
    const px = x + L.laneW - pillW - 4;
    if (px > tx + g.measureText(lensTxt).width + 2) {
      roundRect(g, px, line1Y - 6, pillW, 12, 3);
      g.fillStyle = b.tier === 'local' ? 'rgba(79,255,176,0.16)' : 'rgba(163,123,255,0.18)';
      g.fill();
      g.strokeStyle = b.tier === 'local' ? C.mint : C.grape;
      g.lineWidth = 0.8;
      g.stroke();
      g.fillStyle = b.tier === 'local' ? C.mint : '#d8c2ff';
      g.textAlign = 'center';
      g.fillText(tierTxt, px + pillW / 2, line1Y + 0.5);
    }

    if (h >= 32) {
      const line2Y = top + h * 0.67;
      g.textAlign = 'left';
      g.font = `${narrow ? 9 : 10}px ${FONT_MONO}`;
      let sub = b.shortName;
      if (won) sub = b.findingId ? `OK ${b.findingId}` : 'VERIFIED';
      else if (dead && b.doorReason) sub = `× ${b.doorReason}`;
      else if (alive && b.lastTool) sub = b.lastTool;
      g.fillStyle = won ? GOLD : dead ? '#ff99a8' : '#d2dcf5';
      g.fillText(fitText(g, sub, tw), tx, line2Y);
    }

    if (alive) {
      const ribY = top + h - 4;
      const ribX = tx;
      const ribW = tw;
      g.fillStyle = 'rgba(79,216,255,0.16)';
      g.fillRect(ribX, ribY, ribW, 2.5);
      const speed = boosted ? 1.9 : 1.25;
      const phase = B.a.reduceMotion ? 0.5 : (now * speed + i * 0.37) % 1;
      const segW = Math.max(12, ribW * 0.36);
      const sx = ribX + phase * (ribW - segW);
      g.fillStyle = boosted ? GOLD : b.isEscape ? '#b47aff' : b.color;
      g.fillRect(sx, ribY, segW, 2.5);
    }
    g.restore();
  }
}

function drawOrbs(B, g, L, now) {
  for (const id of B.activeIds) {
    const b = B.branches.get(id);
    if (!b || b.status === 'failed' || b.status === 'blocked' || b.status === 'stopped') continue;
    if (b.status === 'verified' && Math.abs(b.orbX - L.coreCx) < 6) continue;

    const y = B.laneY(b.slot);
    const bob = B.a.reduceMotion ? 0 : Math.sin(now * 5.8 + b.slot * 1.4) * 2.4;
    const ox = b.orbX;
    const oy = y + bob;
    const col = b.stage >= 3 ? GOLD : b.stage === 2 ? C.cyan : b.stage === 1 ? '#ffb347' : b.isEscape ? '#b47aff' : b.color;
    const r = (L.narrow ? 6.5 : 8.5) + b.orbPulse * 2.8;

    g.save();
    if (!B.lite) drawGlow(g, ox, oy, r * 2.5, col, B.a.lowFlash ? 0.25 : 0.55);

    const dashBoost = Math.abs(b.orbTargetX - b.orbX) > 12 ? 2.1 : 1;
    const tailLen = (L.narrow ? 16 : 26) * dashBoost;
    const tg = g.createLinearGradient(ox - tailLen, oy, ox, oy);
    tg.addColorStop(0, 'rgba(0,0,0,0)');
    tg.addColorStop(1, col);
    g.strokeStyle = tg;
    g.lineWidth = r * 0.8;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(Math.max(L.laneX + L.laneW, ox - tailLen), oy);
    g.lineTo(ox, oy);
    g.stroke();

    g.fillStyle = '#0a0f1f';
    g.strokeStyle = col;
    g.lineWidth = 2.2;
    g.beginPath();
    g.arc(ox, oy, r, 0, TAU);
    g.fill();
    g.stroke();

    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(ox, oy, r * 0.45, 0, TAU);
    g.fill();

    if (!L.tiny && b.score != null && B.track === 'optimize') {
      g.font = `8px ${FONT_MONO}`;
      g.textAlign = 'center';
      g.fillStyle = GOLD;
      g.fillText(fmtScore(b.score), ox, oy - r - 4);
    }
    g.restore();
  }
}

// Rapid volley bolts arcing from heroes/orbs into the 4 Verification Cascade gates
function drawShots(B, g, L, now) {
  if (!B.shots || !B.shots.length) return;
  g.save();
  g.lineCap = 'round';
  for (const s of B.shots) {
    if (s.landed || now < s.born) continue;
    const k = clamp((now - s.born) / s.dur, 0, 1);
    const at = shotPoint(s.x0, s.y0, s.x1, s.y1, s.arc, k);
    const back = shotPoint(s.x0, s.y0, s.x1, s.y1, s.arc, Math.max(0, k - 0.16));
    const col = s.buffed ? GOLD : s.color;
    g.strokeStyle = col;
    g.globalAlpha = s.buffed ? 0.82 : 0.65;
    g.lineWidth = s.buffed ? 3.2 : 2.2;
    g.beginPath();
    g.moveTo(back.x, back.y);
    g.lineTo(at.x, at.y);
    g.stroke();

    g.strokeStyle = '#ffffff';
    g.globalAlpha = 0.85;
    g.lineWidth = 1.1;
    g.stroke();

    g.globalAlpha = 1;
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.arc(at.x, at.y, s.buffed ? 3.2 : 2.4, 0, TAU);
    g.fill();
  }
  g.restore();
}

// Instant neon lasers & colossal super rail-lasers (mirrors swarm-draw.js drawBeams)
function drawBeams(B, g, L, now) {
  if (!B.beams || !B.beams.length) return;
  g.save();
  g.lineCap = 'round';
  g.globalCompositeOperation = 'lighter';
  const dim = B.a.lowFlash ? 0.62 : 1;
  for (const bm of B.beams) {
    const age = now - bm.born;
    if (age < 0 || age > bm.dur) continue;
    const k = age / bm.dur;
    const fade = clamp(1 - k * k, 0, 1);
    const pulse = B.calm ? 1 : 0.86 + Math.sin(now * 60 + bm.slot) * 0.16;
    const w = bm.width * (1 - k * 0.55) * pulse;

    // Outer neon aura
    g.strokeStyle = bm.color;
    g.globalAlpha = (bm.superBeam ? 0.52 : 0.36) * fade * dim;
    g.lineWidth = Math.max(2, w * 2.1);
    g.beginPath();
    g.moveTo(bm.x0, bm.y0);
    g.lineTo(bm.x1, bm.y1);
    g.stroke();

    // Main beam body
    g.globalAlpha = 0.88 * fade * dim;
    g.lineWidth = Math.max(1.5, w);
    g.stroke();

    // Blazing white core
    g.strokeStyle = '#ffffff';
    g.globalAlpha = 0.94 * fade * dim;
    g.lineWidth = Math.max(1, w * 0.42);
    g.stroke();

    // Muzzle flash + gate impact flare
    const mr = (bm.superBeam ? 13 : 6) * fade;
    const ir = (bm.superBeam ? 24 : 11) * fade;
    g.fillStyle = '#ffffff';
    g.globalAlpha = 0.9 * fade * dim;
    g.beginPath();
    g.arc(bm.x0, bm.y0, Math.max(1, mr * 0.55), 0, TAU);
    g.arc(bm.x1, bm.y1, Math.max(1, ir * 0.55), 0, TAU);
    g.fill();
    g.fillStyle = bm.color;
    g.globalAlpha = 0.45 * fade * dim;
    g.beginPath();
    g.arc(bm.x1, bm.y1, Math.max(2, ir), 0, TAU);
    g.fill();

    // Racing energy rings along super rail-lasers
    if (bm.superBeam && !B.calm) {
      g.strokeStyle = '#ffffff';
      g.lineWidth = 2;
      for (let r = 0; r < 3; r++) {
        const rk = clamp(k * 1.65 - r * 0.22, 0, 1);
        if (rk <= 0 || rk >= 1) continue;
        const rx = bm.x0 + (bm.x1 - bm.x0) * rk;
        const ry = bm.y0 + (bm.y1 - bm.y0) * rk;
        g.globalAlpha = (1 - rk) * 0.85 * fade * dim;
        g.beginPath();
        g.arc(rx, ry, Math.max(3, w * 0.72), 0, TAU);
        g.stroke();
      }
    }
  }
  g.restore();
}

// Crimson counter-lasers firing back from rejecting gates on Closed-Door / Tamper / Scope Denied
function drawCounterBeams(B, g, L, now) {
  if (!B.counterBeams || !B.counterBeams.length) return;
  g.save();
  g.lineCap = 'round';
  g.globalCompositeOperation = 'lighter';
  const dim = B.a.lowFlash ? 0.6 : 1;
  for (const cb of B.counterBeams) {
    const age = now - cb.born;
    if (age < 0 || age > cb.dur) continue;
    const k = age / cb.dur;
    const fade = clamp(1 - k * k, 0, 1);
    const w = cb.width * (1 - k * 0.5);
    g.strokeStyle = C.red;
    g.globalAlpha = 0.55 * fade * dim;
    g.lineWidth = Math.max(2, w * 2);
    g.beginPath();
    g.moveTo(cb.x0, cb.y0);
    g.lineTo(cb.x1, cb.y1);
    g.stroke();

    g.strokeStyle = '#ff99a8';
    g.globalAlpha = 0.9 * fade * dim;
    g.lineWidth = Math.max(1.2, w * 0.55);
    g.stroke();

    // Hexagonal barrier flash at gate origin
    g.strokeStyle = C.red;
    g.globalAlpha = 0.8 * fade * dim;
    g.lineWidth = 2;
    hexPath(g, cb.x0, cb.y0, 10 + k * 14, 0);
    g.stroke();
  }
  g.restore();
}

// Escape Overdrive Crossfire Salvo: cyan-to-purple all-lane laser web sweeping across the 4 gates
function drawCrossfire(B, g, L, now) {
  const cf = B.crossfire;
  if (!cf) return;
  const age = now - cf.born;
  if (age < 0 || age > cf.dur) return;
  const fade = age > cf.dur - 0.28 ? clamp((cf.dur - age) / 0.28, 0, 1) : 1;
  const dim = B.a.lowFlash ? 0.55 : 1;
  const x0 = L.laneX + L.laneW;
  const cx = (L.gateStart + L.gateEnd) * 0.52;
  const cy = L.topY + L.courseH * 0.5;

  g.save();
  g.globalCompositeOperation = 'lighter';
  // Left formation tether connecting all diverging lanes
  g.strokeStyle = '#b47aff';
  g.globalAlpha = 0.72 * fade * dim;
  g.lineWidth = 2.6;
  g.beginPath();
  g.moveTo(x0, B.laneY(0));
  g.lineTo(x0, B.laneY(L.lanes - 1));
  g.stroke();

  if (age >= 0.14) {
    const bk = clamp((age - 0.14) / (cf.dur - 0.14), 0, 1);
    const w = (1 - bk * 0.55) * (L.narrow ? 7 : 11);
    for (let i = 0; i < L.lanes; i++) {
      const sy = B.laneY(i);
      const col = i % 2 === 0 ? C.cyan : '#b47aff';
      const ty = cy + (i - (L.lanes - 1) * 0.5) * 18 * (1 - bk * 0.7);
      const tx = L.gateXs[Math.min(3, 1 + (i % 3))] + bk * 34;
      g.strokeStyle = col;
      g.globalAlpha = 0.55 * fade * dim;
      g.lineWidth = Math.max(2, w * 1.7);
      g.beginPath();
      g.moveTo(x0, sy);
      g.lineTo(tx, ty);
      g.stroke();
      g.strokeStyle = '#ffffff';
      g.globalAlpha = 0.9 * fade * dim;
      g.lineWidth = Math.max(1, w * 0.42);
      g.stroke();
    }
    drawGlow(g, cx, cy, Math.min(L.w * 0.22, 74), '#b47aff', 0.45 * fade * dim);
  }
  g.restore();
}

// Generation Evolution wave (Gen N -> Gen N+1): DNA double helix + vertical scan beam + gene inheritance rain.
// High-contrast dotted/solid strokes so both 1-bit MONO and full color read crisply.
function drawEvolution(B, g, L, now) {
  const evo = B.evolution;
  if (!evo) return;
  const k = clamp((now - evo.born) / evo.dur, 0, 1);
  if (k >= 1) return;

  const fade = k < 0.1 ? k / 0.1 : k > 0.72 ? (1 - k) / 0.28 : 1;
  const dim = B.a.lowFlash ? 0.55 : 1;
  const cy = L.topY + L.courseH * 0.5;
  const amp = clamp(L.courseH * 0.34, 26, 66);
  const xStart = L.laneX + L.laneW * 0.45;
  const scanK = B.a.reduceMotion ? 1 : clamp((k - 0.04) / 0.76, 0, 1);
  const scanX = L.laneX + (L.w - L.laneX) * ease(scanK);
  const xEnd = Math.min(L.coreCx, scanX + 4);
  const freq = (Math.PI * 2) / (L.narrow ? 74 : 94);
  const phase = B.a.reduceMotion ? 0 : -now * 5.2;

  g.save();
  // 1. Vertical glowing scan wave sweeping across the 4 gates
  if (!B.a.reduceMotion && scanK > 0 && scanK < 1) {
    const wakeW = L.narrow ? 22 : 34;
    const sg = g.createLinearGradient(scanX - wakeW, 0, scanX, 0);
    sg.addColorStop(0, 'rgba(0,0,0,0)');
    sg.addColorStop(1, evo.color);
    g.globalAlpha = 0.36 * fade * dim;
    g.fillStyle = sg;
    g.fillRect(Math.max(L.laneX, scanX - wakeW), L.topY, wakeW, L.courseH);

    g.globalAlpha = 0.92 * fade * dim;
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2.4;
    g.beginPath();
    g.moveTo(scanX, L.topY);
    g.lineTo(scanX, L.botY);
    g.stroke();
  }

  // 2. DNA Double Helix (interlocking sin / cos strands + base-pair rungs + bright node beads)
  if (xEnd > xStart + 10) {
    const rungStep = B.lite ? 16 : 11;
    // Base-pair rungs connecting Strand A and Strand B
    g.lineCap = 'round';
    for (let x = xStart + 4; x < xEnd - 2; x += rungStep) {
      const s = Math.sin(x * freq + phase);
      const yA = cy + s * amp;
      const yB = cy - s * amp;
      const dist = Math.abs(yA - yB);
      if (dist > 6) {
        g.globalAlpha = 0.62 * fade * dim;
        g.strokeStyle = Math.floor((x - xStart) / rungStep) % 2 === 0 ? evo.color : evo.secColor;
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(x, yA);
        g.lineTo(x, yB);
        g.stroke();
      }
      // Crisp node beads on both strands (high contrast in 1-bit MONO)
      g.globalAlpha = 0.95 * fade * dim;
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.arc(x, yA, B.lite ? 2 : 2.5, 0, TAU);
      g.arc(x, yB, B.lite ? 2 : 2.5, 0, TAU);
      g.fill();
    }

    // Two smooth interlocking helix backbones
    const drawStrand = (sign, col, dashed) => {
      g.beginPath();
      const step = B.lite ? 6 : 4;
      for (let x = xStart; x <= xEnd; x += step) {
        const y = cy + sign * Math.sin(x * freq + phase) * amp;
        if (x === xStart) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.strokeStyle = col;
      g.globalAlpha = 0.85 * fade * dim;
      g.lineWidth = B.lite ? 2.2 : 3;
      g.setLineDash(dashed ? [7, 4] : []);
      g.stroke();
      g.strokeStyle = '#ffffff';
      g.globalAlpha = 0.9 * fade * dim;
      g.lineWidth = 1.2;
      g.stroke();
      g.setLineDash([]);
    };
    drawStrand(1, evo.color, false);
    drawStrand(-1, evo.secColor, true);
  }

  // 3. Gene inheritance particles streaming from Ledger Core / Score Tower to left hero lanes
  if (!B.a.reduceMotion && evo.genes && evo.genes.length) {
    const p0x = L.coreCx;
    const p0y = L.coreCy;
    for (const gn of evo.genes) {
      const gk = (now - evo.born - gn.delay) / gn.dur;
      if (gk < 0 || gk > 1) continue;
      const p2x = L.laneX + L.laneW * 0.45;
      const p2y = B.laneY(gn.slot);
      const pt = shotPoint(p0x, p0y, p2x, p2y, gn.arc, ease(gk));
      const prev = shotPoint(p0x, p0y, p2x, p2y, gn.arc, ease(Math.max(0, gk - 0.12)));
      const ga = (gk < 0.15 ? gk / 0.15 : 1 - (gk - 0.15) / 0.85) * dim;
      g.globalAlpha = clamp(ga, 0, 1);
      g.strokeStyle = gn.color;
      g.lineWidth = 2.4;
      g.beginPath();
      g.moveTo(prev.x, prev.y);
      g.lineTo(pt.x, pt.y);
      g.stroke();
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.arc(pt.x, pt.y, 2.8, 0, TAU);
      g.fill();
    }
  }
  g.restore();
}

// Stage 1 Finale: All lanes charge and fire a unified golden/rainbow FINAL CONVERGENCE mega-beam into Core/Tower
function drawFinalConvergence(B, g, L, now) {
  const seq = B.finaleSeq;
  if (!seq || !seq.active) return;
  const x0 = L.laneX + L.laneW;
  const tx = L.coreCx;
  const ty = L.coreCy;
  const dim = B.a.lowFlash ? 0.58 : 1;

  g.save();
  g.globalCompositeOperation = 'lighter';
  if (seq.phase === 'charge') {
    const k = clamp((now - seq.born) / Math.max(0.05, seq.fireAt - seq.born), 0, 1);
    for (let i = 0; i < L.lanes; i++) {
      const sy = B.laneY(i);
      const r = 6 + k * 14;
      drawGlow(g, x0, sy, r * 2.2, GOLD, 0.48 * k * dim);
      g.strokeStyle = GOLD;
      g.globalAlpha = 0.65 * k * dim;
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(x0, sy);
      g.lineTo(x0 + (tx - x0) * k * 0.35, sy + (ty - sy) * k * 0.35);
      g.stroke();
    }
  } else if (seq.phase === 'dying') {
    const beamAge = now - seq.fireAt;
    if (beamAge >= 0 && beamAge < 0.72) {
      const k = beamAge / 0.72;
      const fade = clamp(1 - k * k, 0, 1);
      const w = (L.narrow ? 16 : 24) * (1 - k * 0.45);
      // Converging lane beams into central rail
      const mergeX = L.gateXs[0];
      for (let i = 0; i < L.lanes; i++) {
        const sy = B.laneY(i);
        g.strokeStyle = i % 2 ? C.cyan : GOLD;
        g.globalAlpha = 0.68 * fade * dim;
        g.lineWidth = Math.max(2, w * 0.42);
        g.beginPath();
        g.moveTo(x0, sy);
        g.lineTo(mergeX, ty);
        g.stroke();
      }
      // Colossal unified golden-rainbow mega-beam piercing all 4 gates straight into the Core/Tower
      const mainCol = B.a.reduceMotion ? GOLD : stepColor(5, now);
      g.strokeStyle = mainCol;
      g.globalAlpha = 0.55 * fade * dim;
      g.lineWidth = Math.max(4, w * 2.1);
      g.beginPath();
      g.moveTo(mergeX, ty);
      g.lineTo(tx, ty);
      g.stroke();

      g.strokeStyle = GOLD;
      g.globalAlpha = 0.9 * fade * dim;
      g.lineWidth = Math.max(2, w);
      g.stroke();

      g.strokeStyle = '#ffffff';
      g.globalAlpha = 0.96 * fade * dim;
      g.lineWidth = Math.max(1.5, w * 0.45);
      g.stroke();

      drawGlow(g, tx, ty, w * 2.4, '#ffffff', 0.65 * fade * dim);
    }
  }
  g.restore();
}

// Chained explosion rings around the Core/Tower during Stage 2 collapse
function drawBooms(B, g, L, now) {
  const booms = B.finaleSeq && B.finaleSeq.booms;
  if (!booms || !booms.length) return;
  g.save();
  g.globalCompositeOperation = 'lighter';
  const dim = B.a.lowFlash ? 0.55 : 1;
  for (const bm of booms) {
    const k = clamp((now - bm.born) / bm.dur, 0, 1);
    if (k >= 1) continue;
    const rad = Math.max(2, bm.r * (0.28 + 0.95 * ease(k)));
    g.globalAlpha = (1 - k) * (bm.finale ? 0.9 : 0.72) * dim;
    g.fillStyle = bm.color;
    g.beginPath();
    g.arc(bm.x, bm.y, rad * (1 - k * 0.35), 0, TAU);
    g.fill();
    g.strokeStyle = '#ffffff';
    g.lineWidth = Math.max(1, (bm.finale ? 5 : 3) * (1 - k));
    g.beginPath();
    g.arc(bm.x, bm.y, rad, 0, TAU);
    g.stroke();
  }
  g.restore();
}

function drawShuttersAndFalling(B, g, L, now) {
  for (const s of B.shutters) {
    const k = clamp((now - s.born) / s.dur, 0, 1);
    const alpha = k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85;
    const slam = ease(Math.min(1, k * 5));
    const hh = (s.h / 2) * slam;
    g.save();
    g.globalAlpha = clamp(alpha, 0, 1);
    g.fillStyle = 'rgba(255,59,92,0.3)';
    g.fillRect(s.x - 10, s.y - hh, 20, hh * 2);
    g.strokeStyle = s.color;
    g.lineWidth = 2.4;
    g.strokeRect(s.x - 10, s.y - hh, 20, hh * 2);
    const xr = 7;
    g.lineWidth = 2.8;
    g.beginPath();
    g.moveTo(s.x - xr, s.y - xr);
    g.lineTo(s.x + xr, s.y + xr);
    g.moveTo(s.x + xr, s.y - xr);
    g.lineTo(s.x - xr, s.y + xr);
    g.stroke();
    g.restore();
  }

  for (const f of B.falling) {
    const age = now - f.born;
    const alpha = clamp(1 - Math.max(0, age - 1.0) / 0.7, 0, 1);
    g.save();
    g.globalAlpha = alpha;
    g.fillStyle = 'rgba(30,8,18,0.92)';
    g.strokeStyle = f.color;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(f.x, f.y, 6, 0, TAU);
    g.fill();
    g.stroke();
    g.strokeStyle = '#ffffff';
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(f.x - 3, f.y - 3);
    g.lineTo(f.x + 3, f.y + 3);
    g.moveTo(f.x + 3, f.y - 3);
    g.lineTo(f.x - 3, f.y + 3);
    g.stroke();
    g.restore();
  }
}

function drawRipples(B, g, L, now) {
  if (B.a.reduceMotion) return;
  for (const r of B.ripples) {
    const k = (now - r.born) / r.dur;
    if (k < 0 || k >= 1) continue;
    const rad = Math.max(1, 6 + r.maxR * ease(k));
    g.save();
    g.globalAlpha = (1 - k) * (B.a.lowFlash ? 0.32 : 0.7);
    g.strokeStyle = r.color;
    g.lineWidth = Math.max(0.8, 3.4 * (1 - k));
    g.beginPath();
    g.arc(r.x, r.y, rad, 0, TAU);
    g.stroke();
    g.restore();
  }
}

// Geometric Chef toque emblem (pure Canvas geometry, zero emoji)
function drawChefEmblem(g, cx, cy, r, col) {
  g.save();
  g.translate(cx, cy);
  g.fillStyle = '#ffffff';
  g.strokeStyle = col;
  g.lineWidth = 1.4;
  // Puffy 3-lobe chef hat crown
  g.beginPath();
  g.arc(-r * 0.38, -r * 0.16, r * 0.34, Math.PI * 0.6, Math.PI * 1.9);
  g.arc(0, -r * 0.4, r * 0.38, Math.PI * 1.05, Math.PI * 1.95);
  g.arc(r * 0.38, -r * 0.16, r * 0.34, Math.PI * 1.1, Math.PI * 0.4);
  g.lineTo(r * 0.44, r * 0.44);
  g.lineTo(-r * 0.44, r * 0.44);
  g.closePath();
  g.fill();
  g.stroke();
  // Hat band
  g.fillStyle = col;
  g.fillRect(-r * 0.44, r * 0.16, r * 0.88, r * 0.24);
  g.restore();
}

// Geometric Taster chalice + star emblem (pure Canvas geometry, zero emoji)
function drawTasterEmblem(g, cx, cy, r, col) {
  g.save();
  g.translate(cx, cy);
  g.strokeStyle = col;
  g.fillStyle = '#ffffff';
  g.lineWidth = 1.6;
  // Tasting glass bowl
  g.beginPath();
  g.moveTo(-r * 0.48, -r * 0.46);
  g.lineTo(r * 0.48, -r * 0.46);
  g.quadraticCurveTo(r * 0.42, r * 0.08, 0, r * 0.12);
  g.quadraticCurveTo(-r * 0.42, r * 0.08, -r * 0.48, -r * 0.46);
  g.closePath();
  g.fill();
  g.stroke();
  // Stem & base
  g.beginPath();
  g.moveTo(0, r * 0.12);
  g.lineTo(0, r * 0.56);
  g.moveTo(-r * 0.34, r * 0.56);
  g.lineTo(r * 0.34, r * 0.56);
  g.stroke();
  // Glint star above rim
  glint(g, r * 0.3, -r * 0.56, r * 0.28, r * 0.28, col);
  g.restore();
}

// Serving platter + glowing flavor orb + dome cloche lid (lid lifts open on arrival)
function drawDishCloche(g, cx, cy, r, lidLift, col, now, reduceMotion, lite) {
  g.save();
  g.translate(cx, cy);
  if (!lite) drawGlow(g, 0, -r * 0.1, r * 2.1, col, 0.48);

  // Rising aroma wisps when plating or open
  if (!reduceMotion && !lite) {
    g.strokeStyle = '#ffffff';
    g.globalAlpha = 0.5;
    g.lineWidth = 1.2;
    for (let i = -1; i <= 1; i++) {
      const ph = now * 4.5 + i * 1.4;
      const sx = i * r * 0.42;
      const sy = -r * 0.7 - lidLift * r * 0.75;
      g.beginPath();
      g.moveTo(sx, sy);
      g.quadraticCurveTo(sx + Math.sin(ph) * 4, sy - r * 0.35, sx - Math.sin(ph) * 3, sy - r * 0.7);
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  // Serving platter base
  g.fillStyle = '#ffffff';
  g.strokeStyle = col;
  g.lineWidth = 1.6;
  roundRect(g, -r * 1.08, r * 0.12, r * 2.16, r * 0.28, 3);
  g.fill();
  g.stroke();

  // Radiant golden flavor orb sitting on platter (revealed when cloche lifts)
  const orbR = r * (0.44 + lidLift * 0.18);
  g.fillStyle = col;
  g.beginPath();
  g.arc(0, -orbR * 0.45, orbR, 0, TAU);
  g.fill();
  glint(g, 0, -orbR * 0.45, orbR * (0.95 + lidLift * 0.7), orbR * (0.95 + lidLift * 0.7), '#ffffff');

  // Dome cloche lid (lifts and tilts open as lidLift -> 1)
  g.save();
  g.translate(lidLift * r * 0.35, -lidLift * r * 1.05);
  g.rotate(lidLift * 0.38);
  g.globalAlpha = clamp(1 - lidLift * 0.55, 0.35, 1);
  g.fillStyle = 'rgba(20,16,36,0.92)';
  g.strokeStyle = '#ffffff';
  g.lineWidth = 1.8;
  g.beginPath();
  g.arc(0, r * 0.1, r * 0.86, Math.PI, 0);
  g.closePath();
  g.fill();
  g.stroke();
  // Cloche handle knob
  g.fillStyle = col;
  g.beginPath();
  g.arc(0, -r * 0.82, r * 0.16, 0, TAU);
  g.fill();
  g.restore();
  g.restore();
}

// Chef -> Taster 3-beat Meta Layer showcase (~3.1s):
//   Beat 1 (0.00-0.36): Warm gold spotlight + CHEF card + converging flavor sparks + DISH cloche & dish chip
//   Beat 2 (0.36-0.74): Glowing DISH arcs to TASTER card -> cloche opens -> TASTER FEEDBACK banner
//   Beat 3 (0.74-1.00): Golden boost rays inject into all 4 hero lanes & Vault -> persistent ★ TASTER BOOST pill
function drawTastings(B, g, L, now) {
  if (!B.tastings || !B.tastings.length) return;
  for (const ts of B.tastings) {
    const k = clamp((now - ts.born) / ts.dur, 0, 1);
    if (k >= 1) continue;

    const fadeIn = ease(clamp(k / 0.08, 0, 1));
    const fadeOut = k > 0.9 ? clamp((1 - k) / 0.1, 0, 1) : 1;
    const masterA = clamp(fadeIn * fadeOut, 0, 1);
    const dim = B.a.lowFlash ? 0.52 : 1;
    const rm = !!B.a.reduceMotion;

    const stageTop = L.hudBottom + (L.narrow ? 6 : 10);
    const stageBot = L.h - L.botH - (L.narrow ? 6 : 10);
    const stageH = Math.max(90, stageBot - stageTop);

    // 0. Warm golden spotlight / vignette strictly over the course stage (never covers HUD or ticker)
    g.save();
    g.globalAlpha = masterA * (B.a.lowFlash ? 0.42 : 0.62);
    g.fillStyle = '#09070d';
    g.fillRect(0, L.hudBottom, L.w, L.h - L.hudBottom - L.botH);
    if (!B.lite) {
      drawGlow(g, L.w * 0.5, stageTop + stageH * 0.46, Math.max(L.w, stageH) * 0.52, GOLD, (B.a.lowFlash ? 0.1 : 0.2) * masterA);
    }
    g.globalAlpha = masterA * 0.55 * dim;
    g.strokeStyle = GOLD;
    g.lineWidth = 1.5;
    g.strokeRect(2, L.hudBottom + 2, L.w - 4, L.h - L.hudBottom - L.botH - 4);
    g.restore();

    // Card layout metrics (symmetric left TASTER / right CHEF, zero overlap on 390px phone & 1280px desktop)
    const cardW = L.narrow ? clamp(L.w * 0.42, 120, 146) : clamp(L.w * 0.29, 142, 184);
    const cardH = L.narrow ? 40 : 46;
    const pad = L.narrow ? 6 : 14;
    const chefX = L.w - L.padX - cardW - pad * 0.4;
    const tasterX = L.padX + pad * 0.4;
    const cardY = stageTop + (L.narrow ? 4 : 8);

    const dishStartX = chefX + cardW * 0.5;
    const dishEndX = tasterX + cardW * 0.5;
    const dishY = cardY + cardH + (L.narrow ? 24 : 30);

    // Helper: emblem card for CHEF or TASTER
    const drawRoleCard = (x, y, title, badge, modelTxt, active, isChef, alpha) => {
      if (alpha <= 0.01) return;
      g.save();
      g.globalAlpha = alpha;
      const borderCol = active ? GOLD : 'rgba(255,210,63,0.45)';
      roundRect(g, x, y, cardW, cardH, 6);
      g.fillStyle = active ? 'rgba(22,16,10,0.95)' : 'rgba(11,13,26,0.92)';
      g.fill();
      g.strokeStyle = borderCol;
      g.lineWidth = active ? 2 : 1.2;
      g.stroke();

      const er = L.narrow ? 12 : 14;
      const ex = x + (L.narrow ? 18 : 22);
      const ey = y + cardH * 0.5;
      if (isChef) drawChefEmblem(g, ex, ey, er, GOLD);
      else drawTasterEmblem(g, ex, ey, er, GOLD);

      const tx = x + (L.narrow ? 34 : 42);
      const maxTw = Math.max(36, cardW - (tx - x) - 6);
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.font = `${L.narrow ? 11 : 13}px ${FONT_DISPLAY}`;
      g.fillStyle = active ? GOLD : '#ffffff';
      g.fillText(title, tx, y + cardH * (modelTxt ? 0.34 : 0.5));

      // Right-aligned micro badge (GEN N / META)
      g.font = `${L.narrow ? 8 : 9}px ${FONT_MONO}`;
      g.fillStyle = active ? C.mint : '#b8c4e0';
      g.textAlign = 'right';
      g.fillText(badge, x + cardW - 6, y + cardH * (modelTxt ? 0.34 : 0.5));

      if (modelTxt) {
        g.textAlign = 'left';
        g.font = `${L.narrow ? 8 : 9}px ${FONT_MONO}`;
        g.fillStyle = '#d4def5';
        g.fillText(fitText(g, modelTxt, maxTw), tx, y + cardH * 0.72);
      }
      g.restore();
    };

    const chefActive = k < 0.44;
    const tasterActive = k >= 0.46;
    const chefAlpha = masterA * (k > 0.85 ? clamp((1 - k) / 0.15, 0.25, 1) : 1);
    const tasterAlpha = masterA * clamp((k - 0.32) / 0.1, 0, 1);

    drawRoleCard(chefX, cardY, 'CHEF', `GEN ${ts.gen}`, ts.chefModel, chefActive, true, chefAlpha);
    drawRoleCard(tasterX, cardY, 'TASTER', 'META', ts.tasterModel, tasterActive, false, tasterAlpha);

    // Beat 1 (0.00 - 0.36): Converging golden particles from lanes/Core into CHEF's DISH
    if (k < 0.38 && !rm && ts.sparks) {
      g.save();
      for (const sp of ts.sparks) {
        const sk = (now - ts.born - sp.delay) / sp.dur;
        if (sk < 0 || sk > 1) continue;
        const sx0 = sp.slot % 2 === 0 ? L.laneX + L.laneW : L.coreCx;
        const sy0 = sp.slot % 2 === 0 ? B.laneY(sp.slot) : L.coreCy;
        const pt = shotPoint(sx0, sy0, dishStartX, dishY, sp.arc, ease(sk));
        const prev = shotPoint(sx0, sy0, dishStartX, dishY, sp.arc, ease(Math.max(0, sk - 0.14)));
        g.globalAlpha = clamp((1 - sk * 0.6) * masterA * dim, 0, 1);
        g.strokeStyle = GOLD;
        g.lineWidth = 2.2;
        g.beginPath();
        g.moveTo(prev.x, prev.y);
        g.lineTo(pt.x, pt.y);
        g.stroke();
        g.fillStyle = '#ffffff';
        g.beginPath();
        g.arc(pt.x, pt.y, 2.4, 0, TAU);
        g.fill();
      }
      g.restore();
    }

    // Center stage title chip above the arc (Beat 1: CHEF PLATING, Beat 2: TASTER TASTING, Beat 3: BOOST INJECTION)
    const phaseLabel = k < 0.36 ? 'CHEF PLATING' : k < 0.74 ? 'TASTER TASTING' : 'GOLDEN BOOST!!';
    if (!L.narrow) {
      g.save();
      g.globalAlpha = masterA;
      g.font = `10px ${FONT_DISPLAY}`;
      const pw = g.measureText(phaseLabel).width + 16;
      const px = L.w * 0.5 - pw * 0.5;
      const py = cardY + 6;
      if (px > tasterX + cardW + 4 && px + pw < chefX - 4) {
        roundRect(g, px, py, pw, 18, 4);
        g.fillStyle = 'rgba(12,10,22,0.92)';
        g.fill();
        g.strokeStyle = GOLD;
        g.lineWidth = 1.2;
        g.stroke();
        g.fillStyle = GOLD;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(phaseLabel, L.w * 0.5, py + 9.5);
      }
      g.restore();
    }

    // Golden parabolic flight guide between CHEF DISH and TASTER DISH (Beat 2)
    const arcLift = L.narrow ? -26 : -36;
    if (k >= 0.34 && k < 0.78) {
      const arcA = clamp((k - 0.34) / 0.08, 0, 1) * clamp((0.78 - k) / 0.12, 0, 1) * masterA;
      g.save();
      g.globalAlpha = arcA * 0.72 * dim;
      g.strokeStyle = GOLD;
      g.lineWidth = 2.4;
      g.setLineDash([7, 5]);
      g.beginPath();
      g.moveTo(dishStartX, dishY);
      g.quadraticCurveTo((dishStartX + dishEndX) * 0.5, dishY + arcLift, dishEndX, dishY);
      g.stroke();
      g.setLineDash([]);
      g.restore();
    }

    // Compute DISH position & cloche lid lift across the 3 beats
    let dx = dishStartX;
    let dy = dishY;
    let lidLift = 0;
    let dishAlpha = masterA;
    if (k < 0.36) {
      const grow = ease(clamp(k / 0.16, 0, 1));
      dishAlpha = masterA * grow;
    } else if (k < 0.5) {
      const fk = ease(clamp((k - 0.36) / 0.14, 0, 1));
      if (rm) {
        dx = fk < 0.5 ? dishStartX : dishEndX;
        dy = dishY;
      } else {
        const pt = shotPoint(dishStartX, dishY, dishEndX, dishY, arcLift, fk);
        dx = pt.x;
        dy = pt.y;
        // Glowing golden flight comet trail behind DISH
        g.save();
        g.globalCompositeOperation = 'lighter';
        g.strokeStyle = GOLD;
        g.lineCap = 'round';
        g.globalAlpha = 0.85 * masterA * dim;
        g.lineWidth = L.narrow ? 5 : 7;
        const tail = shotPoint(dishStartX, dishY, dishEndX, dishY, arcLift, Math.max(0, fk - 0.28));
        g.beginPath();
        g.moveTo(tail.x, tail.y);
        g.lineTo(dx, dy);
        g.stroke();
        g.strokeStyle = '#ffffff';
        g.lineWidth = 2.2;
        g.stroke();
        g.restore();
      }
    } else {
      dx = dishEndX;
      dy = dishY;
      lidLift = ease(clamp((k - 0.5) / 0.14, 0, 1));
      if (k > 0.78) dishAlpha = masterA * clamp((0.92 - k) / 0.14, 0, 1);
    }

    if (dishAlpha > 0.02) {
      g.save();
      g.globalAlpha = dishAlpha;
      drawDishCloche(g, dx, dy, L.narrow ? 14 : 18, lidLift, GOLD, now, rm, B.lite);
      g.restore();
    }

    // Beat 1 DISH formula chip (safe single-line plain text via fillText, clamped inside canvas)
    if (k < 0.44 && ts.dish) {
      const chipA = masterA * ease(clamp((k - 0.08) / 0.1, 0, 1)) * (k > 0.36 ? clamp((0.44 - k) / 0.08, 0, 1) : 1);
      if (chipA > 0.02) {
        const maxChipW = Math.min(L.w - L.padX * 2 - 12, L.narrow ? 330 : 390);
        const chipH = L.narrow ? 28 : 30;
        const chipY = Math.min(stageBot - chipH - 4, dishY + (L.narrow ? 16 : 22));
        g.save();
        g.globalAlpha = chipA;
        g.font = `${L.narrow ? 9 : 10}px ${FONT_MONO}`;
        const prefix = 'DISH: ';
        const textFit = fitText(g, `${prefix}${ts.dish}`, maxChipW - 16);
        const cw = clamp(g.measureText(textFit).width + 18, L.narrow ? 170 : 210, maxChipW);
        const cx = clamp(dishStartX - cw * 0.65, L.padX + 6, L.w - L.padX - cw - 6);
        roundRect(g, cx, chipY, cw, chipH, 5);
        g.fillStyle = 'rgba(12,10,24,0.95)';
        g.fill();
        g.strokeStyle = GOLD;
        g.lineWidth = 1.4;
        g.stroke();
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillStyle = GOLD;
        g.fillText(prefix, cx + 9, chipY + chipH * 0.52);
        const preW = g.measureText(prefix).width;
        g.fillStyle = '#ffffff';
        g.fillText(textFit.slice(prefix.length), cx + 9 + preW, chipY + chipH * 0.52);
        g.restore();
      }
    }

    // Beat 2 & Beat 3: TASTER FEEDBACK banner card (lower-center of stage, zero overlap with cards or ticker)
    if (k >= 0.5) {
      const fbIn = ease(clamp((k - 0.5) / 0.1, 0, 1));
      const fbA = masterA * fbIn;
      const fbW = Math.min(L.w - L.padX * 2 - 12, L.narrow ? 336 : 460);
      const fbH = L.narrow ? 42 : 46;
      const fbX = (L.w - fbW) * 0.5;
      const fbY = Math.max(dishY + (L.narrow ? 16 : 20), stageBot - fbH - (L.narrow ? 2 : 6));
      g.save();
      g.globalAlpha = fbA;
      roundRect(g, fbX, fbY, fbW, fbH, 7);
      g.fillStyle = 'rgba(10,9,22,0.96)';
      g.fill();
      g.strokeStyle = GOLD;
      g.lineWidth = 2;
      g.stroke();

      // Top accent line
      g.fillStyle = GOLD;
      g.fillRect(fbX + 8, fbY + 2, fbW - 16, 2);

      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.font = `${L.narrow ? 9 : 10}px ${FONT_DISPLAY}`;
      g.fillStyle = GOLD;
      const fbHead = k >= 0.74
        ? `★ TASTER BOOST INJECTED · GEN ${ts.gen} -> ${ts.gen + 1}`
        : `★ TASTER FEEDBACK · GEN ${ts.gen}`;
      g.fillText(fitText(g, fbHead, fbW - 20), fbX + 10, fbY + (L.narrow ? 13 : 14));

      g.font = `${L.narrow ? 10 : 12}px ${FONT_BODY}`;
      g.fillStyle = '#ffffff';
      g.fillText(fitText(g, ts.feedback, fbW - 20), fbX + 10, fbY + (L.narrow ? 29 : 32));
      g.restore();
    }

    // Beat 3 (0.74 - 1.00): Golden boost rays shooting from TASTER into all left hero lanes & Vault
    if (k >= 0.74 && !rm) {
      const bk = clamp((k - 0.74) / 0.26, 0, 1);
      const rayA = (bk < 0.25 ? bk / 0.25 : 1 - (bk - 0.25) / 0.75) * dim;
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.lineCap = 'round';
      for (let i = 0; i < L.lanes; i++) {
        const ly = B.laneY(i);
        const lx = L.laneX + L.laneW * 0.5;
        g.strokeStyle = i % 2 === 0 ? GOLD : C.cyan;
        g.globalAlpha = 0.65 * rayA;
        g.lineWidth = L.narrow ? 3.5 : 5;
        g.beginPath();
        g.moveTo(dishEndX, dishY);
        g.lineTo(lx, ly);
        g.stroke();
        g.strokeStyle = '#ffffff';
        g.globalAlpha = 0.85 * rayA;
        g.lineWidth = 1.6;
        g.stroke();
      }
      // Also send a golden ray up toward the Vault / HUD
      g.strokeStyle = GOLD;
      g.globalAlpha = 0.55 * rayA;
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(dishEndX, dishY);
      g.lineTo(L.w * 0.5, L.hudBottom + 2);
      g.stroke();
      g.restore();
    }
  }
}

function drawSlashes(B, g, L, now) {
  if (B.a.reduceMotion) return;
  for (const s of B.slashes) {
    const k = clamp((now - s.born) / s.dur, 0, 1);
    const alpha = k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85;
    g.save();
    g.globalAlpha = clamp(alpha * (B.a.lowFlash ? 0.35 : 0.88), 0, 1);
    const gr = g.createLinearGradient(0, L.h, L.w, 0);
    gr.addColorStop(0, C.cyan);
    gr.addColorStop(0.5, '#ffffff');
    gr.addColorStop(1, '#b47aff');
    g.strokeStyle = gr;
    g.lineWidth = (1 - k) * 16 + 2;
    g.beginPath();
    g.moveTo(L.w * 0.06, L.h * 0.86);
    g.lineTo(L.w * 0.94, L.h * 0.16);
    g.stroke();
    g.restore();
  }
}

function drawAlertOverlay(B, g, L) {
  const al = B.alertFlash;
  if (al.alpha <= 0.01) return;
  g.save();
  const maxA = B.a.lowFlash ? 0.11 : 0.26;
  g.strokeStyle = al.color;
  g.globalAlpha = al.alpha * (B.a.lowFlash ? 0.55 : 0.92);
  g.lineWidth = 5;
  g.strokeRect(2.5, L.hudTop + 2.5, L.w - 5, L.h - L.hudTop - 5);
  if (!B.a.reduceMotion) {
    g.fillStyle = al.color;
    g.globalAlpha = al.alpha * maxA;
    g.fillRect(0, L.hudTop, L.w, L.h - L.hudTop);
  }
  g.restore();
}

// ARENA-local slanted RPG Cut-In (mirrors swarm-draw.js drawCutin): VERIFIED!!, NEW BEST!!, ESCAPE OVERDRIVE!!
function drawCutin(B, g, L, now) {
  const ci = B.cutin;
  if (!ci) return;
  const age = now - ci.born;
  if (age < 0 || age > ci.dur) return;
  const calm = B.calm;
  const inK = ease(age / 0.13);
  const outK = age > ci.dur - 0.16 ? clamp((ci.dur - age) / 0.16, 0, 1) : 1;
  const alpha = clamp(inK * outK, 0, 1);
  const cy = L.hudBottom + (L.h - L.hudBottom - L.botH) * 0.44;
  const bh = (L.narrow ? 52 : 66) * (calm ? 1 : 0.45 + inK * 0.55);
  const top = cy - bh / 2;
  const skew = L.narrow ? 9 : 16;
  const slideX = calm ? 0 : (1 - inK) * -L.w * 0.2 + (1 - outK) * L.w * 0.16;
  const col = ci.color || GOLD;
  const ex = (L.narrow ? 34 : Math.max(54, L.w * 0.13)) + slideX * 0.45;
  const er = L.narrow ? 18 : 23;

  g.save();
  g.globalAlpha = alpha;
  g.beginPath();
  g.moveTo(0, top + skew * 0.35);
  g.lineTo(L.w, top - skew * 0.35);
  g.lineTo(L.w, top + bh - skew * 0.35);
  g.lineTo(0, top + bh + skew * 0.35);
  g.closePath();
  g.save();
  g.clip();
  g.fillStyle = '#090616';
  g.fillRect(0, top - skew, L.w, bh + skew * 2);

  const wash = g.createLinearGradient(0, 0, ex + er + 32, 0);
  wash.addColorStop(0, col);
  wash.addColorStop(1, 'rgba(9,6,22,0)');
  g.globalAlpha = alpha * 0.3;
  g.fillStyle = wash;
  g.fillRect(0, top - skew, ex + er + 36, bh + skew * 2);

  if (!calm) {
    g.globalAlpha = alpha * 0.25;
    g.fillStyle = col;
    for (let i = 0; i < 6; i++) {
      const sy = i % 2 === 0 ? top + 5 + (i % 3) * 3 : top + bh - 8 - (i % 3) * 3;
      const sw = 48 + ((i * 53) % 96);
      const sx = ((now * (480 + i * 60) + i * 113) % (L.w + sw * 2)) - sw;
      g.fillRect(sx, sy, sw, 1.5);
    }
    if (age < 0.1 && !B.a.lowFlash) {
      g.globalAlpha = alpha * (1 - age / 0.1) * 0.36;
      g.fillStyle = '#ffffff';
      g.fillRect(0, top - skew, L.w, bh + skew * 2);
    }
  }
  g.restore();

  g.strokeStyle = col;
  g.lineWidth = 2.5;
  g.beginPath();
  g.moveTo(0, top + skew * 0.35);
  g.lineTo(L.w, top - skew * 0.35);
  g.moveTo(0, top + bh + skew * 0.35);
  g.lineTo(L.w, top + bh - skew * 0.35);
  g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.75)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(0, top + skew * 0.35 + 3);
  g.lineTo(L.w, top - skew * 0.35 + 3);
  g.stroke();

  // Left emblem (branch hero sprite inside hex frame, else lab icon)
  g.save();
  g.translate(ex, cy);
  if (!calm) {
    g.strokeStyle = col;
    g.globalAlpha = alpha * 0.6;
    g.lineWidth = 1.5;
    g.setLineDash([6, 4]);
    hexPath(g, 0, 0, er * 1.28, now * 2.4);
    g.stroke();
    g.setLineDash([]);
    g.globalAlpha = alpha;
  }
  hexPath(g, 0, 0, er);
  g.fillStyle = '#140c2c';
  g.fill();
  g.strokeStyle = col;
  g.lineWidth = 2.4;
  g.stroke();
  const br = ci.branchId ? B.branches.get(ci.branchId) : null;
  if (br && br.hero) {
    B.a.drawHero(g, 0, er * 0.72, L.narrow ? 0.54 : 0.68, br.hero, 1);
  } else {
    const is = Math.round(er * 1.05);
    g.fillStyle = '#ffffff';
    drawIcon(g, 'lab', Math.round(-is / 2), Math.round(-is / 2), is);
  }
  g.restore();

  // Text block
  const tx = ex + er + (L.narrow ? 12 : 16) + slideX;
  const maxW = Math.max(80, L.w - tx - 14);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.font = `bold ${L.narrow ? 9 : 10}px ${FONT_MONO}`;
  g.fillStyle = col;
  g.fillText(fitText(g, ci.tag || 'LAB CASCADE', maxW), tx, cy - (L.narrow ? 10 : 13));

  g.font = `${L.narrow ? 16 : 22}px ${FONT_DISPLAY}`;
  g.lineWidth = 5;
  g.lineJoin = 'round';
  g.strokeStyle = '#070a16';
  const head = fitText(g, ci.title, maxW);
  g.strokeText(head, tx, cy + (L.narrow ? 7 : 9));
  g.fillStyle = ci.tier >= 2 ? GOLD : '#ffffff';
  g.fillText(head, tx, cy + (L.narrow ? 7 : 9));

  if (ci.sub) {
    g.font = `${L.narrow ? 9 : 11}px ${FONT_BODY}`;
    g.fillStyle = C.ink;
    g.fillText(fitText(g, ci.sub, maxW), tx, cy + (L.narrow ? 19 : 23));
  }
  g.restore();
}

function drawBanners(B, g, L, now) {
  for (const b of B.banners) {
    const k = clamp((now - b.born) / b.dur, 0, 1);
    const a = k < 0.12 ? k / 0.12 : k > 0.8 ? (1 - k) / 0.2 : 1;
    const bw = Math.min(L.w - 32, L.narrow ? 210 : 280);
    const bh = 42;
    const bx = (L.w - bw) / 2;
    const by = L.hudBottom + 14;
    g.save();
    g.globalAlpha = clamp(a, 0, 1);
    roundRect(g, bx, by, bw, bh, 7);
    g.fillStyle = 'rgba(8,10,22,0.95)';
    g.fill();
    g.strokeStyle = b.color;
    g.lineWidth = 2.2;
    g.stroke();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${L.narrow ? 15 : 18}px ${FONT_DISPLAY}`;
    g.fillStyle = b.color;
    g.fillText(b.text, L.w / 2, by + 16);
    if (b.sub) {
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      g.fillText(fitText(g, b.sub, bw - 16), L.w / 2, by + 32);
    }
    g.restore();
  }
}

function drawBottomTicker(B, g, L, now) {
  g.save();
  const y = L.h - L.botH;
  g.fillStyle = 'rgba(7,10,22,0.88)';
  g.fillRect(0, y, L.w, L.botH);
  g.fillStyle = 'rgba(79,216,255,0.16)';
  g.fillRect(0, y, L.w, 1);

  // Persistent ★ TASTER BOOST gold pill on the far right while boost is active (never overlaps HUD or gates)
  let maxTextW = L.w - L.padX * 2;
  const boosted = now < B.tasterBoostUntil && !B.ended;
  if (boosted) {
    const dur = Math.max(0.5, B.tasterBoostDur || 7.4);
    const rem = clamp((B.tasterBoostUntil - now) / dur, 0, 1);
    const label = L.tiny ? '★ BOOST' : '★ TASTER BOOST';
    g.font = `${L.narrow ? 8 : 9}px ${FONT_DISPLAY}`;
    const pw = Math.ceil(g.measureText(label).width) + 14;
    const ph = Math.max(13, L.botH - 4);
    const px = L.w - L.padX - pw;
    const py = y + Math.floor((L.botH - ph) * 0.5) + 0.5;
    const pulse = B.a.reduceMotion || B.a.lowFlash ? 1 : 0.78 + 0.22 * Math.sin(now * 8);

    roundRect(g, px, py, pw, ph, 4);
    g.fillStyle = 'rgba(34,24,6,0.96)';
    g.fill();
    // Remaining duration gold bar fill along the bottom inside the pill
    g.fillStyle = 'rgba(255,210,63,0.32)';
    g.fillRect(px + 2, py + ph - 3.5, Math.max(2, (pw - 4) * rem), 2);
    g.strokeStyle = GOLD;
    g.globalAlpha = pulse;
    g.lineWidth = 1.2;
    g.stroke();
    g.globalAlpha = 1;

    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = GOLD;
    g.fillText(label, px + pw * 0.5, py + ph * 0.46);
    maxTextW = Math.max(40, px - L.padX - 8);
  }

  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.font = `${L.narrow ? 9 : 10}px ${FONT_BODY}`;
  const txt = B.ticker.text || (B.goal ? B.goal : 'LAB VERIFICATION CASCADE');
  g.fillStyle = B.ticker.color || '#b8c4e0';
  g.fillText(fitText(g, txt, maxTextW), L.padX, y + L.botH * 0.54);
  g.restore();
}

// Staged Result Summary Card: waits until Stage 2 detonation finishes on victory, then stamps metrics cleanly
function drawFinale(B, g, L, now) {
  const F = B.finale;
  if (!F) return;
  if (F.kind === 'win' && B.finaleSeq && !B.finaleSeq.detonated) return;
  const showAt = F.showAt != null ? F.showAt : F.born;
  const age = now - showAt;
  if (age < 0) return;

  const pop = B.a.reduceMotion ? 1 : ease(clamp(age / 0.32, 0, 1));
  const win = F.kind === 'win';
  const accent = win ? GOLD : F.status === 'stopped' ? C.orange : C.red;
  const cw = Math.min(L.w - 24, L.narrow ? 290 : 370);
  const ch = L.narrow ? 116 : 132;
  const cx = L.w / 2;
  const cy = L.hudBottom + (L.h - L.hudBottom - L.botH) * 0.5;

  g.save();
  g.translate(cx, cy);
  g.scale(0.88 + 0.12 * pop, 0.88 + 0.12 * pop);
  g.globalAlpha = clamp(pop, 0, 1);

  roundRect(g, -cw / 2, -ch / 2, cw, ch, 10);
  g.fillStyle = 'rgba(7,10,22,0.95)';
  g.fill();
  g.strokeStyle = accent;
  g.lineWidth = 2.6;
  g.stroke();

  roundRect(g, -cw / 2 + 4, -ch / 2 + 4, cw - 8, ch - 8, 7);
  g.strokeStyle = win ? 'rgba(79,255,176,0.55)' : 'rgba(255,179,71,0.35)';
  g.lineWidth = 1;
  g.stroke();

  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `${L.narrow ? 19 : 24}px ${FONT_DISPLAY}`;
  g.fillStyle = accent;
  const title = win ? 'LAB COMPLETE!!' : F.reason === 'stopped' ? 'LAB STOPPED' : 'LAB COMPLETE';
  g.fillText(title, 0, -ch * 0.28);

  const delta = fmtDelta(B.bestScore, B.baselineScore);
  const stat1 = B.track === 'optimize' && B.bestScore != null
    ? `BEST ${fmtScore(B.bestScore)}${delta ? ` (${delta})` : ''}`
    : `VERIFIED ${B.counts.verified}`;
  const stat2 = `DOORS ${B.counts.doors}`;
  const stat3 = `GEN ${B.ended ? B.ended.gens : B.gen}`;
  g.font = `${L.narrow ? 11 : 13}px ${FONT_MONO}`;
  g.fillStyle = win ? C.mint : C.ink;
  g.fillText(`${stat1}  ·  ${stat2}  ·  ${stat3}`, 0, -2);

  // Secondary metric line (Max Chain & Verified/Track)
  const chainBit = B.chain && B.chain.best >= 4 ? `MAX CHAIN ×${B.chain.best}` : '';
  const subParts = [
    B.track === 'optimize' ? `VERIFIED ${B.counts.verified}` : 'AUDIT CASCADE',
    chainBit,
    win && F.reward > 0 ? `+${F.reward} ◆` : '',
  ].filter(Boolean);
  g.font = `${L.narrow ? 10 : 11}px ${FONT_MONO}`;
  g.fillStyle = win ? GOLD : '#d4def5';
  g.fillText(fitText(g, subParts.join('  ·  '), cw - 24), 0, ch * 0.18);

  g.font = `${L.narrow ? 9 : 10}px ${FONT_BODY}`;
  g.fillStyle = '#d4def5';
  g.fillText(fitText(g, B.goal || (B.track === 'optimize' ? 'OPTIMIZE' : 'AUDIT'), cw - 28), 0, ch * 0.36);
  g.restore();
}
