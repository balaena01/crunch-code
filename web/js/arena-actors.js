// The ARENA's actors (Issue #8: moved from arena.js as they were): who plays the heroes (the mascot and the cast),
// the character sprites, the drawn hero, the empty chair, the monsters and their bodies, and the loot a beaten monster
// leaves. arena.js adds these methods to Arena with mixin(Arena, ArenaActors): `this` is the Arena.
import { C, FONT_DISPLAY } from './theme.js';
import { TAU, clamp, roundRect, ease, glyphText, SHARE } from './arena-common.js';
import { Sprite } from './sprites.js';

export class ArenaActors {
  // the mascot: what every hero is drawn as unless a character is cast for it
  loadHero(id) {
    this.cast.mascot = id || 'kujira';
    this.spriteFor(this.cast.mascot);
  }

  // who plays whom: { "<model ref>" | "<provider>": characterId } (a model wins over its provider)
  setCast(by) {
    this.cast.by = { ...(by || {}) };
    for (const id of Object.values(this.cast.by)) this.spriteFor(id);
  }

  castOf(Hh) {
    const by = this.cast.by;
    return (Hh && ((Hh.ref && by[Hh.ref]) || (Hh.provider && by[Hh.provider]))) || this.cast.mascot;
  }

  // a character's sheet, loaded once (fresh: its pictures were redrawn, load them again)
  spriteFor(id, { fresh = false } = {}) {
    if (!id) return null;
    if (this.sprites.has(id) && !fresh) return this.sprites.get(id);
    if (!this.sprites.has(id)) this.sprites.set(id, null);
    Sprite.load(id, { fresh }).then((s) => this.sprites.set(id, s));
    return this.sprites.get(id);
  }

  heroSpriteOf(Hh) {
    return this.spriteFor(this.castOf(Hh)) || this.spriteFor(this.cast.mascot);
  }

  // a hero as a character sprite: its state picks the animation (run in, idle, attack, skill, wait for you,
  // get hit, KO, win); a one-shot animation that has finished falls back to idle
  drawHeroSprite(g, S, x, y, s, Hh, alpha, { running, st }) {
    const t = this.t;
    let anim = 'idle';
    let since = t + Hh.phase * 3; // idles out of step, so a row of heroes never moves like one machine
    if (st === 'ko') [anim, since] = ['down', t - Hh.koAt];
    else if (running) [anim, since] = ['run', t - Hh.enterAt];
    else if (st === 'win') [anim, since] = ['win', t - (Hh.winAt || 0)];
    else if (st === 'wait') [anim, since] = ['wait', t - (Hh.waitAt || 0)];
    else if (Hh.hurt > 0.4) [anim, since] = ['hit', (1 - Hh.hurt) / 3];
    else if (Hh.skill && t - Hh.skill.at < 0.45) [anim, since] = ['cast', t - Hh.skill.at];
    else if (t - Hh.swingAt >= 0 && t - Hh.swingAt < 0.36) [anim, since] = ['attack', t - Hh.swingAt];
    if (!S.has(anim)) [anim, since] = ['idle', t + Hh.phase * 3];
    const height = 46 * s;
    g.save();
    g.globalAlpha *= alpha;
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.beginPath();
    g.ellipse(x, y, (st === 'ko' ? 18 : 11) * s, 2.8 * s, 0, 0, TAU);
    g.fill();
    g.restore();
    if (!S.draw(g, anim, since, x, y, height, alpha)) S.draw(g, 'idle', t + Hh.phase * 3, x, y, height, alpha);
    if (Hh.hurt > 0 && !this.lowFlash) {
      g.save();
      g.globalAlpha = Hh.hurt * 0.4 * alpha;
      g.fillStyle = '#fff';
      g.beginPath();
      g.ellipse(x, y - height * 0.45, height * 0.2, height * 0.4, 0, 0, TAU);
      g.fill();
      g.restore();
    }
    return true;
  }

  drawHero(g, x, y, s, Hh, alpha = 1) {
    const t = this.t;
    const ph = Hh.phase;
    const st = Hh.state;
    const enterK = clamp((t - Hh.enterAt) / 0.75, 0, 1);
    const running = enterK < 1 && st !== 'ko' && st !== 'gone';
    const koK = st === 'ko' ? ease((t - Hh.koAt) / 0.35) : 0;
    const goneK = st === 'gone' ? clamp((t - Hh.goneAt) / 0.6, 0, 1) : 0;
    if (goneK >= 1 || alpha <= 0) return;
    const S = this.heroSpriteOf(Hh);
    if (S && this.drawHeroSprite(g, S, x, y, s, Hh, alpha * (1 - goneK), { running, st })) return;
    let bob = 0;
    let legA = 0;
    let lean = 0;
    if (running) {
      legA = Math.sin(t * 16 + ph) * 0.8;
      bob = -Math.abs(Math.sin(t * 16 + ph)) * 2.2;
      lean = 0.16;
    } else if (st === 'win' && t - (Hh.winAt || 0) < 2.4) bob = -Math.abs(Math.sin(t * 4.5 + ph)) * 5; // a victory hop, then a proud idle
    else if (st === 'win') bob = -Math.max(0, Math.sin(t * 2.3 + ph)) * 1.4;
    else if (st === 'fight' || st === 'idle') bob = -Math.max(0, Math.sin(t * 2.3 + ph)) * 1.4;
    const breathe = st === 'wait' || st === 'ko' ? 1 : 1 + 0.035 * Math.sin(t * 2.3 + ph);
    const col = st === 'ko' ? '#6f6790' : Hh.color;
    g.save();
    g.globalAlpha *= alpha * (1 - goneK);
    g.translate(x, y);
    g.scale(s, s);
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.beginPath();
    g.ellipse(st === 'ko' ? -10 : 0, 0, st === 'ko' ? 17 : 10, 2.6, 0, 0, TAU);
    g.fill();
    if (koK) g.rotate((-Math.PI / 2) * koK * 0.98);
    g.translate(0, bob);
    if (lean) g.rotate(lean);
    // a skill glows around the hero for a moment
    if (Hh.skill && t - Hh.skill.at < 0.55 && st !== 'ko') {
      const k = (t - Hh.skill.at) / 0.55;
      const aura = g.createRadialGradient(0, -17, 2, 0, -17, 24);
      aura.addColorStop(0, Hh.skill.color);
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      g.save();
      g.globalAlpha *= 0.55 * (1 - k);
      g.fillStyle = aura;
      g.fillRect(-26, -43, 52, 52);
      g.restore();
    }
    // cape
    const flap = Math.sin(t * (running ? 14 : 3) + ph) * (running ? 3 : 1.4);
    g.save();
    g.globalAlpha *= 0.78;
    g.fillStyle = col;
    g.beginPath();
    g.moveTo(-4, -20);
    g.quadraticCurveTo(-12 - flap, -14, -11 - flap * 1.3, -5);
    g.lineTo(-5, -7);
    g.closePath();
    g.fill();
    g.restore();
    // legs
    g.strokeStyle = '#1a1433';
    g.lineWidth = 3.2;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(-2.5, -9);
    g.lineTo(-2.5 - Math.sin(legA) * 4, -0.6);
    g.moveTo(2.5, -9);
    g.lineTo(2.5 + Math.sin(legA) * 4, -0.6);
    g.stroke();
    // torso (breathing)
    g.save();
    g.translate(0, -9);
    g.scale(1, breathe);
    g.translate(0, 9);
    roundRect(g, -6, -21, 12, 13, 3);
    g.fillStyle = '#2c2452';
    g.fill();
    g.strokeStyle = col;
    g.lineWidth = 1.4;
    g.stroke();
    g.fillStyle = col;
    g.font = `7px ${FONT_DISPLAY}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    glyphText(g, Hh.glyph || '◆', 0, -14.5);
    g.restore();
    // shield arm
    g.fillStyle = col;
    g.globalAlpha *= 0.9;
    g.beginPath();
    g.arc(-7, -14, 3.4, 0, TAU);
    g.fill();
    g.strokeStyle = '#140e26';
    g.lineWidth = 1;
    g.stroke();
    // helmet, visor, plume
    g.fillStyle = col;
    g.beginPath();
    g.arc(0.5, -26.5, 6.2, 0, TAU);
    g.fill();
    if (st === 'ko') {
      g.strokeStyle = '#140e26';
      g.lineWidth = 1.2;
      g.beginPath();
      for (const ex2 of [2.2, 5.2]) {
        g.moveTo(ex2 - 1.2, -28.2);
        g.lineTo(ex2 + 1.2, -25.8);
        g.moveTo(ex2 + 1.2, -28.2);
        g.lineTo(ex2 - 1.2, -25.8);
      }
      g.stroke();
    } else {
      g.fillStyle = '#140e26';
      g.fillRect(1.5, -28, 5.2, 2.2);
    }
    g.fillStyle = 'rgba(255,255,255,0.78)';
    g.beginPath();
    g.moveTo(-1, -32.4);
    g.quadraticCurveTo(-7, -35, -8.5, -28.5);
    g.quadraticCurveTo(-5, -31, -1, -30.6);
    g.closePath();
    g.fill();
    // sword arm: rest, guard (waiting), raised (win), swing (attack)
    let a = -0.55;
    if (st === 'wait') a = -1.5 + Math.sin(t * 22) * 0.03;
    else if (st === 'win') a = -1.45;
    else if (st === 'idle') a = 0.45 + Math.sin(t * 1.2 + ph) * 0.05;
    else if (st === 'ko') a = 0.3;
    const sk = (t - Hh.swingAt) / 0.24;
    if (sk >= 0 && sk < 1 && st !== 'ko' && st !== 'wait') {
      const rest = a;
      if (sk < 0.3) a = rest + (-2.1 - rest) * (sk / 0.3);
      else if (sk < 0.55) a = -2.1 + (0.95 + 2.1) * ((sk - 0.3) / 0.25);
      else a = 0.95 + (rest - 0.95) * ((sk - 0.55) / 0.45);
      if (sk > 0.3 && sk < 0.7) {
        g.save();
        g.globalAlpha *= 0.45;
        g.strokeStyle = col;
        g.lineWidth = 3;
        g.beginPath();
        g.arc(4.5, -17, 18, -2.1, a);
        g.stroke();
        g.restore();
      }
    }
    const shx = 4.5;
    const shy = -17;
    const hx2 = shx + Math.cos(a) * 5;
    const hy2 = shy + Math.sin(a) * 5;
    g.strokeStyle = '#2c2452';
    g.lineWidth = 2.6;
    g.beginPath();
    g.moveTo(shx, shy);
    g.lineTo(hx2, hy2);
    g.stroke();
    g.strokeStyle = '#eef7ff';
    g.lineWidth = 2.1;
    g.beginPath();
    g.moveTo(hx2, hy2);
    g.lineTo(hx2 + Math.cos(a) * 14, hy2 + Math.sin(a) * 14);
    g.stroke();
    g.strokeStyle = C.lemon;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(hx2 - Math.sin(a) * 2.6, hy2 + Math.cos(a) * 2.6);
    g.lineTo(hx2 + Math.sin(a) * 2.6, hy2 - Math.cos(a) * 2.6);
    g.stroke();
    if (Hh.hurt > 0) {
      g.globalAlpha = Hh.hurt * 0.55 * (this.lowFlash ? 0.4 : 1);
      g.fillStyle = '#fff';
      g.beginPath();
      g.ellipse(0, -18, 8, 15, 0, 0, TAU);
      g.fill();
    }
    g.restore();
    if (st === 'ko' && t - Hh.koAt < 2.5 && alpha > 0.5) {
      g.save();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `${Math.round(7 * s + 3)}px ${FONT_DISPLAY}`;
      g.fillStyle = C.lemon;
      for (let i = 0; i < 3; i++) {
        const an = t * 5 + (i * TAU) / 3;
        g.fillText('★', x - 28 * s + Math.cos(an) * 7 * s, y - 8 * s + Math.sin(an) * 3 * s);
      }
      g.restore();
    }
  }

  drawChair(g, x, y, s) {
    g.save();
    g.strokeStyle = C.dim;
    g.globalAlpha = 0.7;
    g.lineWidth = 2;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(x - 7 * s, y - 9 * s);
    g.lineTo(x + 6 * s, y - 9 * s);
    g.moveTo(x - 6 * s, y - 9 * s);
    g.lineTo(x - 6 * s, y);
    g.moveTo(x + 5 * s, y - 9 * s);
    g.lineTo(x + 5 * s, y);
    g.moveTo(x - 7 * s, y - 9 * s);
    g.lineTo(x - 7 * s, y - 24 * s);
    g.moveTo(x - 7 * s, y - 18 * s);
    g.lineTo(x - 1 * s, y - 18 * s);
    g.stroke();
    g.restore();
  }

  drawMonster(g, x, y, R, M, L) {
    const t = this.t;
    if (M.dead) {
      const k = (t - M.deadAt) / 0.45;
      if (k < 1) {
        g.save();
        g.translate(x, y);
        const sc = (1 + 0.35 * Math.sin(Math.min(1, k * 2) * Math.PI * 0.5)) * (1 - ease(k));
        g.scale(Math.max(0.01, sc), Math.max(0.01, sc));
        this.drawMonsterBody(g, M, R);
        g.globalAlpha = 0.7 * (this.lowFlash ? 0.4 : 1);
        g.fillStyle = '#fff';
        g.beginPath();
        g.arc(0, 0, R, 0, TAU);
        g.fill();
        g.restore();
        return;
      }
      this.drawLoot(g, x, y + R * 0.45, R, L);
      return;
    }
    const won = L.status === 'failed';
    const laughing = won || t - M.laugh < 1.4;
    const bob = Math.sin(t * 2.1 + M.phase) * R * 0.07 - (laughing ? Math.abs(Math.sin(t * 9)) * R * 0.16 : 0);
    const sq = 1 + M.flinch * 0.18;
    const big = won ? 1.12 : 1;
    g.save();
    g.translate(x + M.kx, y + bob);
    g.scale(sq * big, (2 - sq) * big);
    if (M.shape === 'ghost') g.globalAlpha *= 0.55 + 0.45 * Math.abs(Math.sin(t * 1.3 + M.phase)); // flaky
    this.drawMonsterBody(g, M, R);
    if (M.flash > 0) {
      g.globalAlpha = M.flash * 0.7;
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(0, 0, R * 0.92, 0, TAU);
      g.fill();
    }
    g.restore();
    if (won) {
      // the monster kept the field: a crown
      const cy = y + bob - R * 1.15 * big;
      const cs = R * 0.5;
      g.fillStyle = C.lemon;
      g.beginPath();
      g.moveTo(x - cs, cy + cs * 0.5);
      g.lineTo(x - cs, cy - cs * 0.3);
      g.lineTo(x - cs * 0.5, cy + cs * 0.1);
      g.lineTo(x, cy - cs * 0.5);
      g.lineTo(x + cs * 0.5, cy + cs * 0.1);
      g.lineTo(x + cs, cy - cs * 0.3);
      g.lineTo(x + cs, cy + cs * 0.5);
      g.closePath();
      g.fill();
    } else if (L.status === 'running' && (M.shield > 0 || SHARE * 0.95 - M.dealt - M.inflight < 1)) {
      // LAST STAND: the monster holds until the worker is really done
      g.save();
      g.strokeStyle = C.cyan;
      g.globalAlpha = 0.35 + 0.5 * M.shield;
      g.lineWidth = 1.5;
      g.setLineDash([6, 4]);
      g.lineDashOffset = -t * 24;
      g.beginPath();
      g.arc(x + M.kx, y, R * 1.3, 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.restore();
    }
  }

  // one body per task type (eyes look left, at the hero)
  drawMonsterBody(g, M, R) {
    const t = this.t;
    const c = M.color;
    const ph = M.phase;
    const blink = (t + ph) % 3.4 < 0.12;
    const eye = (ex, ey, er) => {
      g.fillStyle = '#fff';
      g.beginPath();
      g.ellipse(ex, ey, er, blink ? er * 0.15 : er, 0, 0, TAU);
      g.fill();
      if (blink) return;
      g.fillStyle = '#0b0717';
      g.beginPath();
      g.arc(ex - er * 0.35, ey + er * 0.1, er * 0.5, 0, TAU);
      g.fill();
    };
    const body = () => {
      const gr = g.createRadialGradient(-R * 0.3, -R * 0.35, R * 0.1, 0, 0, R * 1.2);
      gr.addColorStop(0, c);
      gr.addColorStop(1, '#1a0f35');
      g.fillStyle = gr;
    };
    switch (M.shape) {
      case 'wisp': {
        body();
        g.save();
        g.globalAlpha *= 0.88;
        for (const [dx, dy, r] of [[-0.38, 0.12, 0.58], [0.22, -0.18, 0.66], [0.15, 0.36, 0.52]]) {
          g.beginPath();
          g.arc(R * (dx + 0.06 * Math.sin(t * 1.7 + dx * 5 + ph)), R * (dy + 0.05 * Math.cos(t * 1.3 + dy * 4)), R * r, 0, TAU);
          g.fill();
        }
        g.restore();
        eye(-R * 0.28, -R * 0.08, R * 0.17);
        eye(R * 0.12, -R * 0.12, R * 0.17);
        break;
      }
      case 'golem': {
        body();
        roundRect(g, -R * 0.8, -R * 0.85, R * 1.6, R * 1.7, R * 0.18);
        g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.22)';
        g.lineWidth = 1;
        g.beginPath();
        for (let i = 1; i < 4; i++) {
          g.moveTo(-R * 0.8 + i * R * 0.4, -R * 0.85);
          g.lineTo(-R * 0.8 + i * R * 0.4, R * 0.85);
          g.moveTo(-R * 0.8, -R * 0.85 + i * R * 0.425);
          g.lineTo(R * 0.8, -R * 0.85 + i * R * 0.425);
        }
        g.stroke();
        eye(-R * 0.15, -R * 0.25, R * 0.28);
        break;
      }
      case 'page': {
        g.fillStyle = '#efe7ff';
        g.beginPath();
        g.moveTo(-R * 0.75, -R * 0.9);
        g.lineTo(R * 0.4, -R * 0.9);
        g.lineTo(R * 0.75, -R * 0.55);
        g.lineTo(R * 0.75, R * 0.9);
        g.lineTo(-R * 0.75, R * 0.9);
        g.closePath();
        g.fill();
        g.strokeStyle = c;
        g.lineWidth = Math.max(1.5, R * 0.1);
        g.stroke();
        g.fillStyle = c;
        g.beginPath();
        g.moveTo(R * 0.4, -R * 0.9);
        g.lineTo(R * 0.4, -R * 0.55);
        g.lineTo(R * 0.75, -R * 0.55);
        g.closePath();
        g.fill();
        g.strokeStyle = 'rgba(90,70,140,0.28)';
        g.lineWidth = 1;
        g.beginPath();
        for (const ly of [0.28, 0.48, 0.68]) {
          g.moveTo(-R * 0.55, R * ly);
          g.lineTo(R * 0.55, R * ly);
        }
        g.stroke();
        eye(-R * 0.32, -R * 0.3, R * 0.15);
        eye(R * 0.12, -R * 0.3, R * 0.15);
        g.strokeStyle = '#0b0717';
        g.lineWidth = Math.max(1.2, R * 0.08);
        g.beginPath();
        g.moveTo(-R * 0.52, -R * 0.56);
        g.lineTo(-R * 0.18, -R * 0.44);
        g.moveTo(R * 0.32, -R * 0.56);
        g.lineTo(-R * 0.02, -R * 0.44);
        g.stroke();
        break;
      }
      case 'slime': {
        const w = 1 + 0.08 * Math.sin(t * 4 + ph);
        body();
        g.beginPath();
        g.moveTo(-R * w, R * 0.7);
        g.quadraticCurveTo(-R * w, (-R * 0.95) / w, 0, (-R * 0.95) / w);
        g.quadraticCurveTo(R * w, (-R * 0.95) / w, R * w, R * 0.7);
        g.closePath();
        g.fill();
        g.fillStyle = 'rgba(255,255,255,0.7)';
        g.fillRect(-R * 0.5, -R * 0.55, R * 0.16, R * 0.16);
        g.fillRect(-R * 0.3, -R * 0.68, R * 0.11, R * 0.11);
        eye(-R * 0.3, -R * 0.05, R * 0.16);
        eye(R * 0.12, -R * 0.05, R * 0.16);
        break;
      }
      case 'tangle': {
        g.strokeStyle = c;
        g.lineWidth = Math.max(2, R * 0.2);
        g.lineCap = 'round';
        for (let i = -1; i <= 1; i++) {
          const sway = Math.sin(t * 2.6 + i * 1.4 + ph) * R * 0.22;
          g.beginPath();
          g.moveTo(i * R * 0.3, R * 0.85);
          g.bezierCurveTo(i * R * 0.9 + sway, R * 0.3, -i * R * 0.6 - sway, -R * 0.1, i * R * 0.45 + sway, -R * 0.6);
          g.stroke();
          g.fillStyle = c;
          g.beginPath();
          g.arc(i * R * 0.45 + sway, -R * 0.62, R * 0.2, 0, TAU);
          g.fill();
          eye(i * R * 0.45 + sway - R * 0.04, -R * 0.64, R * 0.09);
        }
        break;
      }
      case 'bug': {
        g.strokeStyle = '#2a1a4d';
        g.lineWidth = Math.max(1.2, R * 0.09);
        g.beginPath();
        for (let i = 0; i < 3; i++) {
          const sw = Math.sin(t * 10 + i * 2 + ph) * R * 0.12;
          const lx = -R * 0.35 + i * R * 0.4;
          g.moveTo(lx, R * 0.2);
          g.lineTo(lx - R * 0.15 + sw, R * 0.8);
        }
        g.stroke();
        body();
        g.beginPath();
        g.ellipse(R * 0.1, 0, R * 0.85, R * 0.6, 0, 0, TAU);
        g.fill();
        g.strokeStyle = 'rgba(11,7,23,0.5)';
        g.lineWidth = 1.2;
        g.beginPath();
        g.moveTo(R * 0.1, -R * 0.6);
        g.lineTo(R * 0.1, R * 0.6);
        g.stroke();
        g.fillStyle = '#2a1a4d';
        g.beginPath();
        g.arc(-R * 0.78, R * 0.05, R * 0.32, 0, TAU);
        g.fill();
        g.strokeStyle = c;
        g.lineWidth = 1.2;
        g.beginPath();
        g.moveTo(-R * 0.9, -R * 0.2);
        g.lineTo(-R * 1.2, -R * 0.6 + Math.sin(t * 6 + ph) * R * 0.1);
        g.moveTo(-R * 0.75, -R * 0.25);
        g.lineTo(-R * 0.9, -R * 0.75 + Math.cos(t * 6 + ph) * R * 0.1);
        g.stroke();
        eye(-R * 0.86, 0, R * 0.12);
        break;
      }
      case 'ghost': {
        body();
        g.beginPath();
        g.moveTo(-R * 0.8, R * 0.75);
        g.lineTo(-R * 0.8, -R * 0.1);
        g.arc(0, -R * 0.1, R * 0.8, Math.PI, 0);
        g.lineTo(R * 0.8, R * 0.75);
        for (let i = 0; i < 4; i++) g.quadraticCurveTo(R * 0.8 - (i + 0.5) * R * 0.4, R * (0.98 + 0.07 * Math.sin(t * 5 + i)), R * 0.8 - (i + 1) * R * 0.4, R * 0.75);
        g.closePath();
        g.fill();
        g.fillStyle = '#0b0717';
        g.beginPath();
        g.ellipse(-R * 0.3, -R * 0.15, R * 0.13, R * 0.2, 0, 0, TAU);
        g.ellipse(R * 0.1, -R * 0.15, R * 0.13, R * 0.2, 0, 0, TAU);
        g.fill();
        break;
      }
      case 'mimic': {
        const open = 0.5 + 0.5 * Math.sin(t * 3 + ph);
        body();
        roundRect(g, -R * 0.75, -R * 0.55, R * 1.5, R * 1.1, R * 0.15);
        g.fill();
        g.fillStyle = '#e9d9b0';
        g.beginPath();
        g.ellipse(-R * 0.8, 0, R * 0.17, R * 0.6, 0, 0, TAU);
        g.ellipse(R * 0.8, 0, R * 0.17, R * 0.6, 0, 0, TAU);
        g.fill();
        g.fillStyle = '#0b0717';
        g.fillRect(-R * 0.5, R * 0.02, R * 1.0, R * 0.34 * open + 1);
        g.fillStyle = '#fff';
        g.beginPath();
        for (let i = 0; i < 5; i++) {
          const tx = -R * 0.5 + i * R * 0.2;
          g.moveTo(tx, R * 0.02);
          g.lineTo(tx + R * 0.1, R * 0.16);
          g.lineTo(tx + R * 0.2, R * 0.02);
        }
        g.fill();
        eye(-R * 0.3, -R * 0.28, R * 0.14);
        eye(R * 0.15, -R * 0.28, R * 0.14);
        break;
      }
      default: {
        // imp: a nitpicker with a monocle
        g.fillStyle = c;
        g.beginPath();
        g.moveTo(-R * 0.45, -R * 0.5);
        g.lineTo(-R * 0.75, -R * 1.05);
        g.lineTo(-R * 0.15, -R * 0.7);
        g.moveTo(R * 0.45, -R * 0.5);
        g.lineTo(R * 0.75, -R * 1.05);
        g.lineTo(R * 0.15, -R * 0.7);
        g.fill();
        body();
        g.beginPath();
        g.arc(0, 0, R * 0.75, 0, TAU);
        g.fill();
        eye(-R * 0.3, -R * 0.1, R * 0.13);
        eye(R * 0.14, -R * 0.12, R * 0.1);
        g.strokeStyle = C.lemon;
        g.lineWidth = Math.max(1, R * 0.07);
        g.beginPath();
        g.arc(-R * 0.3, -R * 0.1, R * 0.23, 0, TAU);
        g.moveTo(-R * 0.3, R * 0.13);
        g.lineTo(-R * 0.36, R * 0.5);
        g.stroke();
        g.strokeStyle = '#0b0717';
        g.lineWidth = Math.max(1, R * 0.08);
        g.beginPath();
        g.arc(-R * 0.05, R * 0.25, R * 0.25, 0.3, Math.PI - 0.6);
        g.stroke();
        break;
      }
    }
  }

  // what a beaten monster leaves behind: a little pile of coins that glints now and then
  drawLoot(g, x, y, R, L) {
    const t = this.t;
    const s = clamp(R / 16, 0.45, 1.2);
    g.save();
    g.translate(x, y);
    g.scale(s, s);
    for (const [cx, cy] of [[-6, 2], [0, 2.5], [6, 2], [-3, -1.5], [3, -1.5], [0, -5]]) {
      g.fillStyle = '#ffd23f';
      g.beginPath();
      g.ellipse(cx, cy, 4.2, 2, 0, 0, TAU);
      g.fill();
      g.strokeStyle = '#7a4d00';
      g.lineWidth = 0.8;
      g.stroke();
    }
    if ((t + L.phase) % 1.8 < 0.25) {
      g.strokeStyle = '#fff';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(3, -11);
      g.lineTo(3, -5);
      g.moveTo(0, -8);
      g.lineTo(6, -8);
      g.stroke();
    }
    g.restore();
  }
}
