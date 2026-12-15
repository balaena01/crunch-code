// Music only changes what is painted. The actual scene still owns input, rewards and the turn clock.
import { busy, charList } from './app-state.js';
import { musicFrame } from './music-signal.js';
import { CLEAR_INTRO, SCENES, clamp, TAU, drawGlow, glint } from './arena-common.js';
import { C, fmt, FONT_MONO } from './theme.js';
import { lang } from './i18n.js';
import labels from './locales/arena-live.js';
import { lineUp, fillPlaces, dance } from './arena-live-cast.js';

const LIVE = { label: labels[lang]['arena.live.title'], color: C.cyan };
const GAP_SECONDS = 0.5;

// One phrase per actual onset. A decaying beat or a sustained note cannot retrigger a step.
// Intervals only size the current movement. There is no running tempo or catch-up on resume.
export class ArenaLive {
  constructor() {
    this.step = 0;
    this.leave();
  }

  leave() {
    this.stage = false;
    this.holdUntil = 0;
    this.resultAt = null;
    this.rest();
  }

  rest() {
    this.moving = false;
    this.beatAt = -Infinity;
    this.lastBeat = this.strength = 0;
    this.span = 0.44;
  }

  setStage(a, on) {
    if (this.stage === on) return;
    this.stage = on;
    if (!on) this.rest();
    a.onScene?.(a.scene, on ? LIVE : SCENES[a.scene]);
  }

  listen(beat, now) {
    const gap = now - this.beatAt;
    if (gap >= 0.19 && beat > 0.08 && beat - this.lastBeat > 0.045) {
      this.step = (this.step + 1) % 8;
      this.strength = Math.sqrt(beat);
      this.span = clamp(gap, 0.28, 0.54);
      this.beatAt = now;
    }
    this.lastBeat = beat;
  }

  // Called once per painted frame, after visibility and frame-rate checks.
  paint(a, g, read = musicFrame) {
    // A queued RESULT may already be several seconds old when the last tool card
    // or the casino releases the canvas. Count from its first visible paint.
    const result = a.scene === 'clear' && !!a.res && !a.cz;
    if (result && this.resultAt == null) this.resultAt = a.t;
    // Reading the signal can wake the audio context. Skip it altogether in quiet modes.
    const skip = a.reduceMotion || a.density < 0.3 || a.cz || a.enc || a.scene === 'boss' || a.tavernFx;
    const frame = skip ? null : read();
    const active = !!(frame?.playing && frame.active);
    const now = active || this.holdUntil ? performance.now() / 1000 : 0;
    if (active) {
      this.track = frame.track;
      this.holdUntil = now + GAP_SECONDS;
    } else {
      // A new track is announced before playback starts. Keep the existing cast and
      // colours briefly, without extending the deadline, polling faster or inventing a beat.
      const stopped = !frame || (!frame.playing && frame.track === this.track);
      if (stopped || now >= this.holdUntil) {
        this.holdUntil = 0;
        if (stopped) this.band = null;
        this.setStage(a, false);
        return;
      }
      if (this.moving) this.rest();
    }
    // RESULT stays in place until typing resumes. Give its tally two more seconds
    // on screen before the music takes over the settled picture.
    const idle = a.scene === 'idle' || (result && a.t - Math.max(this.resultAt, a.res.born) >= CLEAR_INTRO + 2);
    const idleStage = idle && !busy && !a.quiet && !a.queued && !a.holdScene() && !a.theaterBusy() && !a.spells.length;
    this.setStage(a, idleStage && (active || this.stage));
    if (!this.stage) {
      if (!idleStage) drawStrip(g, a, this.track, active ? frame : null);
      return;
    }

    if (active) {
      const count = a.touchDraw || a.w < 300 ? 2 : 3;
      if (this.band?.track !== frame.track || this.band.count !== count || this.band.list !== charList) {
        this.band = lineUp(frame.track, count, this.band);
        this.step = 0;
        this.rest();
      }
      fillPlaces(this.band, a.sprites);
      this.moving = true;
      this.turn = a.t * 0.33;
      this.listen(frame.beat, now);
    }
    drawStage(g, a, this, active ? frame : null, now);
  }
}

// Cool water, a warm rim for the soloist, then a different lighting rig on the next record.
const LIGHTS = [
  ['#40ecff', '#ad8dff', '#ff77ad'],
  ['#53ffcd', '#5ebaff', '#ffc879'],
  ['#ffa987', '#fa7bd3', '#7bcfff'],
];

function drawStrip(g, a, track, frame) {
  const n = a.saveFrames ? 16 : 32;
  const dx = (a.w - 24) / n;
  if (dx < 2 || a.h < 30) return;
  g.save();
  g.globalAlpha = !frame || a.lowFlash ? 0.38 : 0.7;
  const colors = LIGHTS[track % LIGHTS.length];
  for (let i = 0; i < n; i++) {
    const k = i * 32 / n;
    const v = !frame ? 0 : n === 32 ? frame.bands[k] : Math.max(frame.bands[k], frame.bands[k + 1]);
    g.fillStyle = colors[Math.floor(i * 3 / n)];
    const h = Math.round(1 + 4 * v);
    g.fillRect(Math.round(12 + dx * i), Math.floor(a.h) - h - 1, Math.floor(dx) - 1, h);
  }
  g.restore();
}

// Beams originate at the submerged rig. Keep the top of the picture dark under the casino tabs.
function spot(g, x, y, tx, floor, r, color, power, full) {
  const gradient = g.createLinearGradient(0, y, 0, floor);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, color + '08');
  g.globalAlpha = 0.18 + power * 0.28;
  g.fillStyle = gradient;
  g.beginPath();
  g.moveTo(x - 4, y);
  g.lineTo(x + 4, y);
  g.lineTo(tx + r, floor);
  g.lineTo(tx - r, floor);
  g.closePath();
  g.fill();
  g.globalAlpha = 1;
  g.fillStyle = color;
  g.fillRect(x - 6, y - 1, 12, 2);
  g.fillStyle = '#e3fdff';
  g.fillRect(x - 2, y - 2, 4, 3);
  if (full) drawGlow(g, x, y, 18, color, 0.52);
}

// The two banks of LEDs meet at the centre. The end lamps read the lowest bins.
function columns(g, w, floor, room, colors, signal, full, subdued) {
  const n = full ? 32 : 16;
  const pitch = (w - 20) / n;
  const width = Math.max(2, Math.floor(pitch * 0.59));
  const unit = full ? Math.max(5, Math.ceil(room * 0.045)) : Math.max(7, Math.ceil(room * 0.07));
  for (let i = 0; i < n; i++) {
    const k = (i < n / 2 ? i : n - 1 - i) * 64 / n;
    let value = 0;
    if (signal) {
      for (let j = k; j < k + 64 / n; j++) value = Math.max(value, signal.bands[j]);
    }
    const steps = Math.floor(room * 0.61 * value / unit);
    const x = Math.round(10 + pitch * (i + 0.5) - width / 2);
    g.fillStyle = colors[Math.floor(i * 3 / n)];
    g.globalAlpha = (subdued ? 0.12 : 0.21) + value * (subdued ? 0.1 : 0.2);
    for (let j = 0; j < steps; j++) g.fillRect(x, floor - j * unit, width, 2 - unit);
    g.globalAlpha = subdued ? 0.48 : 0.85;
    g.fillRect(x, floor - steps * unit - 2, width, 2);
  }
  g.globalAlpha = 1;
}

// Sonar rings behind the performers. The broken arcs and beads outline the back of the stage.
function sonar(g, x, y, r, color, bass, turn, wave, full) {
  g.save();
  g.translate(x, y);
  g.strokeStyle = color;
  g.globalAlpha = 0.32 + bass * 0.22;
  g.lineWidth = 2;
  g.beginPath();
  g.arc(0, 0, r, 0, TAU);
  g.stroke();
  if (full && wave < 1) {
    g.globalAlpha = 0.56 * (1 - wave);
    g.beginPath();
    g.arc(0, 0, r * (1 + wave * 0.54), 0, TAU);
    g.stroke();
  }
  g.globalAlpha = 0.78;
  g.lineWidth = 3;
  for (let i = 0; i < 4; i++) {
    const start = i * TAU / 4 + turn;
    g.beginPath();
    g.arc(0, 0, r + 5, start, start + 0.44 + bass * 0.26);
    g.stroke();
    const px = Math.cos(start) * (r + 5), py = Math.sin(start) * (r + 5);
    glint(g, px, py, 3 + bass, 5 + 2 * bass, '#c6feff');
  }
  g.restore();
}

// A lit riser with a fixed contact shadow. The artist can jump above the light.
function platform(g, x, y, r, color, energy, wave, full) {
  const ry = r * 0.21;
  g.save();
  g.translate(x, y);
  g.beginPath();
  g.ellipse(0, ry * 0.46, r, ry, 0, 0, TAU);
  g.fillStyle = '#03081a';
  g.fill();
  g.strokeStyle = color;
  g.globalAlpha = 0.44;
  g.stroke();
  g.globalAlpha = 1;
  g.beginPath();
  g.ellipse(0, 0, r, ry, 0, 0, TAU);
  g.fillStyle = '#070f27';
  g.fill();
  g.lineWidth = 2;
  g.stroke();
  g.fillStyle = color;
  g.globalAlpha = 0.2 + energy * 0.32;
  g.fill();
  if (full && wave < 1) {
    g.beginPath();
    g.ellipse(0, 0, r * (1 + wave * 0.27), ry * (1 + 0.72 * wave), 0, 0, TAU);
    g.globalAlpha = (1 - wave) * 0.75;
    g.stroke();
  }
  g.globalAlpha = 0.82;
  g.fillStyle = '#000b1a';
  g.beginPath();
  g.ellipse(0, 1, r * 0.48, ry * 0.44, 0, 0, TAU);
  g.fill();
  g.restore();
}

// Small lights rise from the rim on an accent. Draw the current positions directly,
// so the effect has no particle queue to drain when a game or an approval takes over.
function bubbles(g, x, y, r, color, wave, strength) {
  g.save();
  g.globalAlpha = (1 - wave) * strength;
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const dx = r * (0.76 + 0.14 * i + wave * 0.15);
      const dy = r * (0.2 + wave * (1.4 - 0.4 * i));
      const px = Math.round(x + side * dx), py = Math.round(y - dy);
      g.fillStyle = color;
      g.fillRect(px - 2, py - 2, 4, 4);
      g.fillStyle = '#eaffff';
      if (i === 0) {
        g.fillRect(px - 1, py - 5, 2, 10);
        g.fillRect(px - 4, py - 1, 8, 2);
      } else g.fillRect(px - 2, py - 2, 2, 2);
    }
  }
  g.restore();
}

const TRIO = [0, -1, 1];

function drawStage(g, a, live, frame, now) {
  const { w, h, idle } = a;
  const top = a.idleTop ? 46 : 10;
  const room = Math.max(1, h - top);
  const charging = idle.power || idle.combo || idle.mult > 1;
  const floor = Math.round(h - clamp(room * 0.21, charging ? 34 : 16, 51));
  const cx = Math.round(w / 2);
  const full = !a.saveFrames;
  const mono = a.screen.ok && a.screen.stage === 0;
  const subdued = a.lowFlash;
  const colors = LIGHTS[live.track % LIGHTS.length];
  const level = frame ? frame.level * (subdued ? 0.28 : 1) : 0;
  const bass = frame ? frame.bass * (subdued ? 0.22 : 1) : 0;
  const wave = live.moving && !subdued ? Math.min(1, (now - live.beatAt) / 0.48) : 1;
  const turn = live.turn;
  const dancers = live.band.ready;
  const n = dancers.length;
  const gap = Math.min(w / (n === 3 ? 3.35 : 2.65), room * 0.8, 188);
  const size = Math.max(1, Math.floor(Math.min((floor - top) * 0.72, gap * 1.03, 172)));

  g.save();
  g.fillStyle = '#03092559';
  g.fillRect(0, 0, w, h);
  const beams = full ? 5 : 3;
  for (let i = 0; i < beams; i++) {
    const x = Math.round(w * (i + 0.5) / beams);
    const swing = Math.sin(turn * 2.7 + i * 2) * gap * 0.49;
    spot(g, x, top, cx + (x - cx) * 0.65 + swing, floor, gap * 0.6, colors[Math.floor(i * 3 / beams)], level, full);
  }
  const cy = floor - size * 0.55;
  const radius = Math.max(1, size * 0.69);
  if (full && !mono) drawGlow(g, cx, cy, radius * 1.7, colors[1], 0.09 + level * 0.14);
  sonar(g, cx, cy, radius, colors[1], bass, turn, wave, full);
  columns(g, w, floor, room, colors, frame, full, subdued);

  // The lead stands downstage. On a duet the pair face one another.
  for (let i = n - 1; i >= 0; i--) {
    const side = n === 3 ? TRIO[i] : i - (n - 1) / 2;
    const wing = n === 3 && i > 0;
    const x = Math.round(cx + side * gap);
    const y = Math.round(floor - (wing ? size * 0.09 : 0));
    const height = Math.round(size * (wing ? 0.86 : 1));
    const color = colors[1 + Math.sign(side)];
    const r = Math.max(1, Math.min(gap * 0.41, height * 0.46));
    // On a one-bit screen a bright halo dithers into the figure's own highlights.
    if (mono) drawGlow(g, x, y - height * 0.54, height * 0.82, '#000000', 1);
    else if (full) drawGlow(g, x, y - height * 0.44, height * 0.59, color, 0.12 + bass * 0.13);
    platform(g, x, y, r, color, bass, wave, full);
    if (wave < 1 && live.step % 4 === 1 && a.density >= 1) bubbles(g, x, y, r, color, wave, live.strength);
    dance(g, dancers[i], live, now, i, x, y, height, side > 0);
  }
  if (!n) glint(g, cx, cy, radius * 0.33, radius * 0.58, colors[0]);

  // Preserve the draft readout while typing without giving the music a score of its own.
  if (charging) {
    const label = labels[lang]['arena.live.charge']({ power: fmt(idle.power), mult: idle.mult.toFixed(2), combo: idle.combo });
    g.font = `12px ${FONT_MONO}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const width = Math.max(1, Math.min(w - 20, Math.ceil(g.measureText(label).width) + 18));
    g.fillStyle = '#040c20';
    g.fillRect(cx - width / 2, h - 22, width, 20);
    g.fillStyle = C.ink;
    g.fillText(label, cx, h - 12, Math.max(1, width - 10));
  }
  g.restore();
}
