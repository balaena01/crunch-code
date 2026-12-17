// Procedural ASMR sound engine. Everything is synthesized with WebAudio —
// no sample files. Each sound = short filtered-noise transients (texture)
// + sine/triangle partials on a major pentatonic scale (so it never clashes).
// The Swarm's music and sounds are in audio-swarm.js (sfx.swarm).
import { SwarmSfx } from './audio-swarm.js';
import { readingMusic } from './music-signal.js';

const PENTA = [0, 2, 4, 7, 9];
const BASE = 261.63; // C4
const hz = (semi) => BASE * Math.pow(2, semi / 12);
const penta = (step) => Math.floor(step / 5) * 12 + PENTA[((step % 5) + 5) % 5];
const jitter = (amt = 0.06) => 1 + (Math.random() - 0.5) * 2 * amt;

// ── celebration score tables ──
// motifs are [semitone, beats] pairs (original phrases on the major scale)
const MOTIFS = {
  rise: [[0, 0.5], [4, 0.5], [7, 0.5], [12, 1.5]],
  hop: [[0, 0.25], [7, 0.25], [4, 0.25], [12, 0.25], [7, 0.25], [16, 1]],
  swing: [[0, 0.375], [4, 0.125], [7, 0.375], [9, 0.125], [12, 1]],
  power: [[0, 0.5], [7, 0.5], [12, 0.5], [7, 0.25], [12, 0.25], [19, 1.5]],
  triumph: [[7, 0.5], [7, 0.25], [7, 0.25], [12, 1], [11, 0.5], [12, 0.5], [16, 1.5]],
  cascade: [[19, 0.25], [16, 0.25], [12, 0.25], [7, 0.25], [4, 0.25], [7, 0.25], [12, 1.25]],
  sparkle: [[12, 0.125], [16, 0.125], [19, 0.125], [24, 0.125], [19, 0.125], [24, 0.75]],
};
// STREAK ticks climb a major scale
const RUN_STREAK = [0, 2, 4, 5, 7, 9, 11, 12];
// combo / chain tiers each get their own phrase, climbing in complexity
const TIER_MOTIF = ['rise', 'rise', 'hop', 'swing', 'power', 'triumph', 'sparkle'];
const KIND_SOUND = {
  combo: { inst: ['chip', 'lead'], leadIn: ['kyuin', 'zap', 'chime'], key: 0 },
  chain: { inst: ['organ', 'lead'], leadIn: ['zap', 'riser'], key: 3 },
  level: { inst: ['brass', 'bell'], motifs: ['triumph', 'rise', 'power'], leadIn: ['riser', 'chime'], key: 0 },
  money: { inst: ['bell', 'brass'], motifs: ['cascade', 'sparkle', 'hop'], leadIn: ['kyuin', 'register'], key: 5 },
  raid: { inst: ['brass', 'lead'], motifs: ['power', 'triumph'], leadIn: ['riser', 'drum'], key: -3 },
  card: { inst: ['pluck', 'bell'], motifs: ['sparkle', 'cascade', 'rise'], leadIn: ['harp', 'chime'], key: 2 },
  rank: { inst: ['brass', 'organ'], motifs: ['triumph', 'power'], leadIn: ['drum', 'riser'], key: 0 },
  special: { inst: ['lead', 'brass'], motifs: ['power', 'hop', 'swing'], leadIn: ['zap', 'kyuin'], key: -2 },
  think: { inst: ['bell', 'organ'], motifs: ['sparkle', 'cascade', 'rise'], leadIn: ['chime', 'harp'], key: 4 },
};
// payout finale themes: BIG / MEGA / GRAND
const FINALE = {
  1: [[0, 0.5], [4, 0.5], [7, 0.5], [12, 0.5], [7, 0.5], [12, 1.5]],
  2: [[7, 0.5], [7, 0.25], [7, 0.25], [12, 0.5], [11, 0.5], [12, 0.5], [14, 0.5], [16, 2]],
  3: [[0, 0.5], [4, 0.25], [7, 0.25], [12, 0.5], [7, 0.5], [12, 0.5], [16, 0.5], [19, 1], [16, 0.5], [19, 0.5], [24, 2.5]],
};


// The sound naps: after NAP_AFTER seconds with no new sound the context is suspended, so the audio thread (and on a
// phone the audio hardware) rests. The next sound wakes it: it is scheduled on the stopped clock and plays from its
// start once resume() is done (nothing is cut; the wait is resume()'s). It does not nap while a held sound plays (the
// thinking pad, the GRAND CAST background, the music) or while napOk() says no (main.js: an AI works somewhere).
const NAP_AFTER = 10;

export class Sfx {
  constructor() {
    this.ctx = null;
    this.volume = 0.7;
    this.muted = false;
    this.last = new Map();
    this.hum = null;
    this.nap = 'awake'; // 'awake' | 'asleep' (suspended by napCheck) | 'waking' (resume() asked for)
    this.lastSoundAt = 0;
    this.napOk = () => true;
    this.napTimer = 0;
    this.resumeAskedAt = 0; // when a tap first asked a suspended context to resume (init); 0 once it runs
  }

  // every 2 s: suspend the context when nothing has sounded for NAP_AFTER seconds (see NAP_AFTER)
  napCheck() {
    const ctx = this.ctx;
    if (ctx && this.nap === 'asleep' && ctx.state === 'running') this.nap = 'awake'; // resumed by a tap (init) or the sound test
    if (!ctx || this.nap !== 'awake' || ctx.state !== 'running' || typeof ctx.suspend !== 'function') return;
    if (readingMusic() || this.hum || this.drone || this.music) return;
    if (performance.now() - this.lastSoundAt < NAP_AFTER * 1000 || !this.napOk()) return;
    this.nap = 'asleep';
    this.resumeAskedAt = 0;
    this.clockMark = null; // the clock stops on purpose: not a stuck clock (clockStuck)
    ctx.suspend().catch(() => (this.nap = 'awake'));
  }

  // a sound is being made while the context naps: resume it (the sound waits on the stopped clock)
  wake() {
    const ctx = this.ctx;
    this.nap = 'waking';
    ctx
      .resume()
      .then(() => {
        this.nap = 'awake';
        this.clockMark = { wall: performance.now(), audio: ctx.currentTime };
      })
      .catch(() => (this.nap = 'awake'));
  }

  // Called on every tap / key. iPhone (Safari / home-screen app) needs three things:
  //   - resume() from a gesture iOS counts (touchend / click, not touchstart / pointerdown: main.js listens to both)
  //   - every state other than "running" resumed: iOS leaves a context "interrupted" (not "suspended") after the
  //     app was in the background, a call or another app's sound, and the old check never resumed that one
  //   - a context that says "running" but whose clock stopped (seen on iOS after an audio route change) is
  //     closed and built again
  // A one-sample silent sound is played in the gesture too, the usual way to open iOS audio.
  init() {
    this.lastSoundAt = performance.now(); // a tap or a key: something may sound now, no nap right after it
    if (this.ctx) {
      const st = this.ctx.state;
      if (st === 'closed') {
        this.rebuild();
        return;
      }
      if (st !== 'running') {
        // still "suspended" more than 2 s after an earlier tap asked for resume(): that context does not resume (seen in
        // headless Chrome on a Windows runner after a reload). A new one, inside this tap. ("interrupted" waits: iOS
        // gives it back after a call.)
        const asked = this.resumeAskedAt;
        if (st === 'suspended' && asked && performance.now() - asked > 2000) {
          this.rebuild();
          return;
        }
        if (!asked) this.resumeAskedAt = performance.now();
        if (this.nap === 'asleep') this.wake();
        else this.ctx.resume().catch(() => {});
        this.unlockTick();
      } else if (this.clockStuck()) this.rebuild();
      else this.clockMark = { wall: performance.now(), audio: this.ctx.currentTime };
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.nap = 'awake';
    this.resumeAskedAt = 0;
    // running again: the next suspended state (a nap, the background) starts a new count for init()
    ctx.addEventListener?.('statechange', () => {
      if (ctx.state === 'running' && this.ctx === ctx) this.resumeAskedAt = 0;
    });
    if (!this.napTimer && typeof document !== 'undefined') this.napTimer = setInterval(() => this.napCheck(), 2000);
    // Signal chain built for weight:
    //   bus ─┬─ dry ────────────────────────────────┐
    //        └─ mids (bandpass) → tanh saturation ──┴→ master → low shelf (body) → presence
    //                                                         → glue compressor → limiter → out
    // Parallel saturation adds harmonics to thin sounds without muddying the low end;
    // the low shelf + sub layers give hits their weight; the limiter keeps big wins clean.
    this.bus = ctx.createGain();
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.bus.connect(this.master);
    const satIn = ctx.createBiquadFilter();
    satIn.type = 'bandpass';
    satIn.frequency.value = 650;
    satIn.Q.value = 0.55;
    const shaper = ctx.createWaveShaper();
    shaper.curve = this._satCurve(3.2);
    shaper.oversample = '2x';
    const satOut = ctx.createGain();
    satOut.gain.value = 0.24;
    this.bus.connect(satIn).connect(shaper).connect(satOut).connect(this.master);
    const body = ctx.createBiquadFilter();
    body.type = 'lowshelf';
    body.frequency.value = 130;
    body.gain.value = 5;
    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 3200;
    presence.Q.value = 0.8;
    presence.gain.value = 1.5;
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -18;
    glue.knee.value = 8;
    glue.ratio.value = 3;
    glue.attack.value = 0.006;
    glue.release.value = 0.18;
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -2.5;
    limit.knee.value = 0;
    limit.ratio.value = 20;
    limit.attack.value = 0.001;
    limit.release.value = 0.08;
    this.master.connect(body).connect(presence).connect(glue).connect(limit).connect(ctx.destination);
    // darker, longer room so big moments have a tail
    this.verb = ctx.createConvolver();
    this.verb.buffer = this._impulse(2.8, 2.8);
    const verbTone = ctx.createBiquadFilter();
    verbTone.type = 'lowpass';
    verbTone.frequency.value = 5200;
    const verbOut = ctx.createGain();
    verbOut.gain.value = 0.34;
    this.verb.connect(verbTone).connect(verbOut).connect(this.master);
    this.noiseBuf = this._noiseBuffer(2);
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    this.unlockTick();
  }

  // a silent one-sample sound, played inside the gesture (opens audio on iOS); also notes the clock
  unlockTick() {
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      /* not now */
    }
    this.clockMark = { wall: performance.now(), audio: ctx.currentTime };
  }

  // "running" but the audio clock has not moved for more than a second of wall time
  clockStuck() {
    const m = this.clockMark;
    if (!m || !this.ctx) return false;
    const wall = (performance.now() - m.wall) / 1000;
    return wall > 1.2 && this.ctx.currentTime - m.audio < 0.05;
  }

  // a new context and signal chain (the old one closed or stuck); a running hum or music stops with it
  rebuild() {
    try {
      this.humStop();
    } catch {
      /* gone */
    }
    try {
      if (this.musicStop) this.musicStop(false);
    } catch {
      /* gone */
    }
    const old = this.ctx;
    this.ctx = null;
    if (old && old.state !== 'closed' && typeof old.close === 'function') Promise.resolve(old.close()).catch(() => {});
    this.init();
  }

  // OPTIONS → SOUND: what the sound is doing now, read without starting anything.
  // state: 'none' (no tap yet) | 'running' | 'suspended' | 'interrupted' (iOS) | 'closed'
  soundState() {
    // a nap (NAP_AFTER) is this page's own pause, not the browser's: the next sound plays, so it reads as running
    const state = this.ctx ? (this.nap !== 'awake' ? 'running' : this.ctx.state) : 'none';
    return { state, muted: !!this.muted, volume: this.volume };
  }

  // OPTIONS → SOUND "Play a test sound": opens the sound inside the tap (init), waits up to 0.8 s for the
  // context to run, then plays two short notes at the master volume → soundState() after it
  async testSound() {
    this.init();
    const ctx = this.ctx;
    if (!ctx) return this.soundState();
    if (ctx.state !== 'running') await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 800))]);
    if (this.live && this.volume > 0) {
      this.tone({ f: hz(12), type: 'triangle', dur: 0.22, vol: 0.14, wet: 0.15 });
      this.tone({ t: 0.2, f: hz(19), type: 'triangle', dur: 0.35, vol: 0.14, wet: 0.25 });
    }
    return this.soundState();
  }

  // the Swarm's music and sounds (audio-swarm.js), made on first use
  get swarm() {
    if (!this._swarm) this._swarm = new SwarmSfx(this);
    return this._swarm;
  }

  // Only schedule while the context is actually running; otherwise sounds
  // queued during an autoplay block would all fire at once on resume.
  // A context that naps (NAP_AFTER) counts as running: a sound made then wakes it (_route) and plays from its start.
  get live() {
    return !!this.ctx && !this.muted && (this.ctx.state === 'running' || this.nap !== 'awake');
  }

  setVolume(v) {
    this.volume = v;
    this.recordPlayer?.syncVolume();
    if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : v, this.ctx.currentTime, 0.03);
  }

  setMuted(m) {
    this.muted = m;
    this.recordPlayer?.syncVolume();
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : this.volume, this.ctx.currentTime, 0.03);
    if (m) {
      this.humStop();
      if (this.drone) this.castDrone(0);
    }
  }

  // Voice budget: big moments can schedule thousands of nodes. Past a soft cap, quiet layers
  // (texture, ticks) are skipped first; past the hard cap only loud, important sounds play.
  track(node) {
    this.active = (this.active || 0) + 1;
    node.onended = () => {
      this.active--;
    };
  }

  overBudget(vol) {
    const n = this.active || 0;
    return (n > 280 && vol < 0.06) || (n > 420 && vol < 0.15) || n > 600;
  }

  // rate limiter so streams of events stay pleasant
  gate(key, ms) {
    const now = performance.now();
    if (now - (this.last.get(key) || 0) < ms) return false;
    this.last.set(key, now);
    return true;
  }

  _impulse(seconds, decay) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }

  _satCurve(k) {
    const n = 1024;
    const curve = new Float32Array(n);
    const norm = Math.tanh(k);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(k * x) / norm;
    }
    return curve;
  }

  _noiseBuffer(seconds) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  _route(node, wet, pan) {
    const ctx = this.ctx;
    // every sound passes here: it counts as sound now (NAP_AFTER), and wakes a napping context
    this.lastSoundAt = performance.now();
    if (this.nap === 'asleep') this.wake();
    let out = node;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      node.connect(p);
      out = p;
    }
    out.connect(this.bus);
    if (wet > 0) {
      const s = ctx.createGain();
      s.gain.value = wet;
      out.connect(s).connect(this.verb);
    }
  }

  tone({ f = 440, f2 = 0, type = 'sine', t = 0, dur = 0.15, vol = 0.2, a = 0.004, wet = 0.15, pan = 0 }) {
    if (!this.live || this.overBudget(vol)) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + t;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t0);
    if (f2) o.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g);
    this._route(g, wet, pan);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
    this.track(o);
  }

  noise({ t = 0, dur = 0.05, vol = 0.2, type = 'bandpass', f = 2000, f2 = 0, q = 1, a = 0.002, wet = 0.1, pan = 0 }) {
    if (!this.live || this.overBudget(vol)) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + t;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const flt = ctx.createBiquadFilter();
    flt.type = type;
    flt.frequency.setValueAtTime(f, t0);
    if (f2) flt.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t0 + dur);
    flt.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(flt).connect(g);
    this._route(g, wet, pan);
    src.start(t0, Math.random() * 1.5);
    this.track(src);
    src.stop(t0 + dur + 0.05);
  }

  // ── composer ────────────────────────────────────────────────────────
  key(kind, combo, crit) {
    if (!this.live || this.typingOff) return;
    if (this.tavern) return this.tavern('key',{kind,combo,crit});
    const pan = (Math.random() - 0.5) * 0.5;
    if (kind === 'space') {
      this.noise({ dur: 0.055, vol: 0.32, type: 'bandpass', f: 650 * jitter(), q: 1.1, wet: 0.06, pan });
      this.tone({ f: 115 * jitter(), f2: 70, dur: 0.09, vol: 0.32, wet: 0.03 });
    } else {
      // tactile top "tick" + muted body "thock"
      this.noise({ dur: 0.016, vol: 0.26, type: 'bandpass', f: 3900 * jitter(0.12), q: 2.4, wet: 0.05, pan });
      this.noise({ t: 0.003, dur: 0.045, vol: 0.2, type: 'lowpass', f: 950 * jitter(), q: 0.7, wet: 0.03, pan });
      this.tone({ f: 200 * jitter(), f2: 125, dur: 0.05, vol: 0.14, wet: 0 });
    }
    // endless rise: every keystroke climbs one chromatic step of a Shepard ladder.
    // The step never resets, so typing always sounds like it's going up; harmony voices join
    // as the combo grows (5th at GREAT, 3rd at AWESOME, maj7 at DOPAMINE).
    this.shepStep = (this.shepStep || 0) + 1;
    const heat = Math.min(1, combo / 120);
    const harmony = combo >= 100 ? 3 : combo >= 50 ? 2 : combo >= 25 ? 1 : 0;
    this.shepard({ step: this.shepStep, t: 0.004, dur: 0.11 + heat * 0.09, vol: 0.03 + heat * 0.045, harmony, pan });
    if (crit) {
      this.tone({ f: 1568, f2: 3136, type: 'square', dur: 0.14, vol: 0.045, wet: 0.45 });
      this.shepard({ step: this.shepStep + 12, t: 0.05, dur: 0.45, vol: 0.06, harmony: 1, type: 'triangle' });
      this.noise({ dur: 0.2, vol: 0.08, type: 'highpass', f: 6500, wet: 0.5 });
    }
  }

  // Shepard tone: octave-spaced partials under a fixed bell-shaped loudness curve over
  // log-frequency. Moving every partial up a semitone fades the top one out while a new one
  // fades in at the bottom, so the ladder seems to rise (or fall) forever.
  shepard({ step = 0, t = 0, dur = 0.14, vol = 0.05, type = 'sine', pan = 0, harmony = 0 } = {}) {
    if (!this.live) return;
    const CENTER = Math.log2(700);
    const SIGMA = 1.0;
    const LOW = 55;
    const voices = [0];
    if (harmony >= 1) voices.push(7);
    if (harmony >= 2) voices.push(4);
    if (harmony >= 3) voices.push(11);
    for (const iv of voices) {
      const pc = (((step + iv) % 12) + 12) % 12;
      for (let k = 0; k < 8; k++) {
        const f = LOW * Math.pow(2, k + pc / 12);
        const d = (Math.log2(f) - CENTER) / SIGMA;
        const amp = Math.exp(-0.5 * d * d);
        if (amp < 0.04) continue;
        this.tone({ t, f, type, dur, vol: vol * amp * (iv ? 0.5 : 1), a: 0.003, wet: 0.35, pan });
      }
    }
  }

  backspace() {
    if (!this.live || this.typingOff || !this.gate('bs', 30)) return;
    if (this.tavern) return this.tavern('erase');
    this.noise({ dur: 0.05, vol: 0.13, type: 'bandpass', f: 2400, f2: 900, q: 1.5, wet: 0.04 });
    this.shepStep = (this.shepStep || 0) - 1;
    this.shepard({ step: this.shepStep, dur: 0.09, vol: 0.022, type: 'triangle' });
  }

  enterEmpty() {
    if (this.tavern) return this.tavern('enter');
    this.noise({ dur: 0.06, vol: 0.25, type: 'lowpass', f: 1100, wet: 0.05 });
    this.tone({ f: 95, f2: 60, dur: 0.1, vol: 0.25, wet: 0.02 });
  }

  confirm(combo, mult) {
    if (this.tavern) return this.tavern('enter',{combo,mult});
    if (!this.live) return;
    this.enterEmpty();
    const root = this.shepStep || 0;
    const n = Math.min(7, 2 + Math.floor(combo / 12));
    const ARP = [0, 4, 7, 12, 16, 19, 24];
    const harmony = mult >= 12 ? 2 : mult >= 3 ? 1 : 0;
    for (let i = 0; i < n; i++) {
      this.shepard({ step: root + ARP[i], t: 0.03 + i * 0.048, dur: 0.45, vol: 0.09, harmony, pan: (i / n - 0.5) * 0.6 });
    }
    // the ladder keeps climbing through the chord
    this.shepStep = root + ARP[n - 1];
    this.noise({ t: 0.06, dur: 0.5, vol: 0.05, type: 'highpass', f: 7500, wet: 0.7 });
    // weight: sub thump
    this.sub({ f: 72, f2: 38, dur: 0.3, vol: 0.28 });
  }

  // ── big-win vocabulary (slot / pachinko inspired) ───────────────────
  // weight layer: a low sine that drops in pitch, filtered to pure sub
  sub({ t = 0, f = 60, f2 = 32, dur = 0.4, vol = 0.3 } = {}) {
    if (!this.live) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + t;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(f, t0);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t0 + dur);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 110;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(lp).connect(g);
    this._route(g, 0, 0);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
  }

  // synth brass: detuned saw stacks through a filter that blooms open (fanfare stabs)
  brass({ t = 0, notes = [0, 4, 7], dur = 0.5, vol = 0.05, base = 12, bright = 1 } = {}) {
    if (!this.live) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + t;
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.Q.value = 1.4;
    flt.frequency.setValueAtTime(300, t0);
    flt.frequency.exponentialRampToValueAtTime(1600 + 2400 * bright, t0 + 0.06);
    flt.frequency.exponentialRampToValueAtTime(900, t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.025);
    g.gain.setValueAtTime(vol, t0 + dur * 0.7);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    flt.connect(g);
    this._route(g, 0.3, 0);
    for (const n of notes) {
      for (const d of [-8, 0, 8]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = hz(n + base);
        o.detune.value = d;
        o.connect(flt);
        o.start(t0);
        o.stop(t0 + dur + 0.05);
      }
    }
    // octave-down body
    this.tone({ t, f: hz(notes[0] + base - 12), type: 'triangle', dur, vol: vol * 0.9, a: 0.02, wet: 0.1 });
  }

  bell({ t = 0, f = 1320, vol = 0.06, dur = 1.3, pan = 0 } = {}) {
    [[1, 1], [2.0, 0.5], [2.76, 0.35], [4.07, 0.2]].forEach(([m, v], i) => this.tone({ t, f: f * m, dur: dur / (1 + i * 0.6), vol: vol * v, wet: 0.55, pan }));
  }

  // payout bells ringing in quick succession
  bellTower({ t = 0, n = 6, vol = 0.05, up = true } = {}) {
    for (let i = 0; i < n; i++) this.bell({ t: t + i * 0.07, f: hz(penta(7 + (up ? i : n - 1 - i)) + 12), vol, dur: 1.1, pan: (i / n - 0.5) * 1.2 });
  }

  // pachinko-style "kyu-iiin": a chirp, then a long rising whoop with fast vibrato
  kyuin({ t = 0, vol = 0.07, high = 1 } = {}) {
    if (!this.live) return;
    const ctx = this.ctx;
    const voice = (start, f0, f1, dur, v, type) => {
      const t0 = ctx.currentTime + start;
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(f0, t0);
      o.frequency.exponentialRampToValueAtTime(f1, t0 + dur * 0.4);
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 26;
      const depth = ctx.createGain();
      depth.gain.value = f1 * 0.035;
      lfo.connect(depth).connect(o.frequency);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = f1;
      bp.Q.value = 0.9;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(v, t0 + 0.012);
      g.gain.setValueAtTime(v, t0 + dur * 0.6);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(bp).connect(g);
      this._route(g, 0.4, 0);
      o.start(t0);
      lfo.start(t0);
      o.stop(t0 + dur + 0.05);
      lfo.stop(t0 + dur + 0.05);
    };
    voice(t, 520, 1500 * high, 0.12, vol * 0.7, 'sawtooth');
    voice(t + 0.1, 700, 2300 * high, 0.6, vol, 'sawtooth');
    voice(t + 0.1, 350, 1150 * high, 0.6, vol * 0.5, 'square');
  }

  // tension builder: noise sweep + rising saw + accelerating snare roll
  riser({ t = 0, dur = 0.5, vol = 0.12 } = {}) {
    this.noise({ t, dur, vol, type: 'bandpass', f: 400, f2: 6500, q: 1.4, a: dur * 0.9, wet: 0.4 });
    this.tone({ t, f: 110, f2: 880, type: 'sawtooth', dur, vol: vol * 0.25, a: dur * 0.9, wet: 0.3 });
    this.drumroll({ t, dur, vol: vol * 0.6 });
  }

  drumroll({ t = 0, dur = 0.6, vol = 0.08 } = {}) {
    const n = Math.round(dur * 26);
    for (let i = 0; i < n; i++) {
      const k = i / n;
      const tt = t + dur * (1 - Math.pow(1 - k, 1.6));
      this.noise({ t: tt, dur: 0.05, vol: vol * (0.3 + 0.7 * k), type: 'bandpass', f: 1900, q: 0.8, wet: 0.15 });
      this.tone({ t: tt, f: 190, f2: 140, dur: 0.03, vol: vol * 0.5 * k, wet: 0.05 });
    }
  }

  // cinematic hit: sub drop + low boom + mid crack + transient
  impact({ t = 0, power = 1 } = {}) {
    this.sub({ t, f: 78, f2: 26, dur: 0.6 + 0.6 * power, vol: Math.min(0.55, 0.42 * power) });
    this.noise({ t, dur: 0.35 + 0.45 * power, vol: 0.38 * power, type: 'lowpass', f: 2200, f2: 90, wet: 0.35 });
    this.noise({ t, dur: 0.08, vol: 0.24 * power, type: 'bandpass', f: 1300, q: 1.2, wet: 0.2 });
    this.noise({ t, dur: 0.015, vol: 0.28, type: 'highpass', f: 3000, wet: 0.1 });
  }

  crash({ t = 0, vol = 0.12, dur = 1.6 } = {}) {
    this.noise({ t, dur, vol, type: 'highpass', f: 5200, a: 0.003, wet: 0.5 });
    this.noise({ t, dur: dur * 0.5, vol: vol * 0.6, type: 'bandpass', f: 3500, q: 0.6, a: 0.003, wet: 0.4 });
    [1, 1.47, 1.83, 2.37, 2.91].forEach((m) => this.tone({ t, f: 1620 * m, type: 'square', dur: dur * 0.5, vol: vol * 0.07, wet: 0.5 }));
  }

  // slot payout hopper: a steady stream of coins ("ジャラジャラ")
  hopper({ t = 0, dur = 1.0, rate = 18, vol = 0.04 } = {}) {
    const n = Math.round(dur * rate);
    for (let i = 0; i < n; i++) {
      const tt = t + i / rate + Math.random() * 0.02;
      const fade = 1 - 0.4 * (i / n);
      this._clink({ t: tt, base: 1700 + Math.random() * 1700, vol: vol * fade, decay: 0.12 + Math.random() * 0.1, partials: 3, pan: Math.random() * 1.4 - 0.7 });
      if (i % 4 === 0) this.noise({ t: tt, dur: 0.01, vol: vol * 0.8, type: 'bandpass', f: 3000 + Math.random() * 3000, q: 1.2, wet: 0.05 });
    }
  }

  // jackpot light siren: a whooping alarm
  siren({ t = 0, dur = 0.9, vol = 0.05 } = {}) {
    if (!this.live) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + t;
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = 950;
    const lfo = ctx.createOscillator();
    lfo.type = 'sawtooth';
    lfo.frequency.value = 3.5;
    const depth = ctx.createGain();
    depth.gain.value = 380;
    lfo.connect(depth).connect(o.frequency);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.05);
    g.gain.setValueAtTime(vol, t0 + dur * 0.8);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g);
    this._route(g, 0.3, 0);
    o.start(t0);
    lfo.start(t0);
    o.stop(t0 + dur + 0.05);
    lfo.stop(t0 + dur + 0.05);
  }

  // glitter shine: rapid high arpeggio + air
  sparkle({ t = 0, vol = 0.035 } = {}) {
    for (let i = 0; i < 10; i++) this.tone({ t: t + i * 0.03, f: hz(penta(10 + i) + 12), dur: 0.35, vol, wet: 0.7, pan: Math.random() * 1.6 - 0.8 });
    this.noise({ t, dur: 0.5, vol: vol * 1.6, type: 'highpass', f: 7000, f2: 11000, wet: 0.7 });
  }

  // ── celebration score: every kind of moment has its own voice ──────
  // Each cue = lead-in (varies) → hit → a motif played on the kind's instruments in a key
  // that climbs with the tier → payout layers. Motifs, lead-ins and keys change per tier and
  // per kind, and random picks never repeat back to back, so tier-ups don't all sound alike.
  _pick(key, list) {
    if (!list || !list.length) return null;
    this.picks = this.picks || {};
    let i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && i === this.picks[key]) i = (i + 1 + Math.floor(Math.random() * (list.length - 1))) % list.length;
    this.picks[key] = i;
    return list[i];
  }

  // filtered detuned voice (leads)
  _voice({ t = 0, f = 440, dur = 0.2, vol = 0.05, type = 'sawtooth', detune = 7, open = 3200, wet = 0.3, pan = 0 } = {}) {
    if (!this.live) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + t;
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.Q.value = 2;
    flt.frequency.setValueAtTime(500, t0);
    flt.frequency.exponentialRampToValueAtTime(open, t0 + 0.04);
    flt.frequency.exponentialRampToValueAtTime(900, t0 + Math.max(0.06, dur));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
    g.gain.setValueAtTime(vol, t0 + Math.max(0.02, dur * 0.7));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(0.05, dur));
    flt.connect(g);
    this._route(g, wet, pan);
    for (const d of [-detune, detune]) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = f;
      o.detune.value = d;
      o.connect(flt);
      o.start(t0);
      o.stop(t0 + dur + 0.05);
    }
  }

  // one melodic note on a named instrument (semitones from C5)
  note(inst, { t = 0, semi = 0, dur = 0.2, vol = 0.05, pan = 0 } = {}) {
    const f = hz(semi + 12);
    switch (inst) {
      case 'chip':
        this.tone({ t, f: f * 2, f2: f, type: 'square', dur: 0.018, vol: vol * 0.6, wet: 0.1, pan });
        this.tone({ t: t + 0.015, f, type: 'square', dur: Math.max(0.07, dur), vol: vol * 0.65, wet: 0.25, pan });
        break;
      case 'lead':
        this._voice({ t, f, dur: Math.max(0.1, dur), vol: vol * 0.8, pan });
        break;
      case 'brass':
        this.brass({ t, notes: [semi], base: 12, dur: Math.max(0.12, dur), vol: vol * 0.9 });
        break;
      case 'bell':
        this.bell({ t, f, vol: vol * 1.1, dur: 1.0, pan });
        break;
      case 'organ':
        [1, 2, 3, 4].forEach((m, i) => this.tone({ t, f: (f * m) / 2, dur: Math.max(0.15, dur), vol: vol * [0.7, 0.45, 0.25, 0.12][i], a: 0.01, wet: 0.35, pan }));
        break;
      case 'pluck':
      default:
        this.tone({ t, f, type: 'triangle', dur: 0.35, vol, wet: 0.4, pan });
        this.noise({ t, dur: 0.008, vol: vol * 0.8, type: 'bandpass', f: Math.min(9000, f * 3), q: 3, wet: 0.1, pan });
    }
  }

  // play [semitone, beats] pairs; returns the motif length in seconds
  motif({ t = 0, notes = [], inst = 'brass', key = 0, bpm = 140, vol = 0.05 } = {}) {
    const spb = 60 / bpm;
    let at = t;
    notes.forEach(([s, beats], i) => {
      this.note(inst, { t: at, semi: key + s, dur: beats * spb * 0.95, vol, pan: ((i % 4) - 1.5) * 0.15 });
      at += beats * spb;
    });
    return at - t;
  }

  pad({ t = 0, notes = [0, 4, 7], dur = 1.2, vol = 0.025 } = {}) {
    for (const s of notes) {
      this.tone({ t, f: hz(s), dur, vol, a: dur * 0.3, wet: 0.7 });
      this.tone({ t, f: hz(s) * 1.004, dur, vol: vol * 0.6, a: dur * 0.35, wet: 0.7 });
    }
  }

  // a victory beat under the fanfare: kick on 1 & 3, snare on 2 & 4, offbeat hats
  groove({ t = 0, bars = 2, bpm = 132, vol = 0.08 } = {}) {
    const spb = 60 / bpm;
    for (let b = 0; b < bars * 4; b++) {
      const tb = t + b * spb;
      if (b % 2 === 0) {
        this.sub({ t: tb, f: 90, f2: 42, dur: 0.22, vol: vol * 3 });
        this.noise({ t: tb, dur: 0.012, vol, type: 'highpass', f: 2500, wet: 0.02 });
      } else {
        this.noise({ t: tb, dur: 0.12, vol: vol * 1.4, type: 'bandpass', f: 1900, q: 0.8, wet: 0.2 });
        this.tone({ t: tb, f: 210, f2: 160, dur: 0.06, vol: vol * 0.8, wet: 0.05 });
      }
      this.noise({ t: tb + spb / 2, dur: 0.03, vol: vol * 0.35, type: 'highpass', f: 8000, wet: 0.05 });
    }
  }

  _leadIn(kind, level, land) {
    switch (kind) {
      case 'kyuin':
        this.kyuin({ vol: 0.04 + level * 0.008, high: 0.85 + level * 0.06 });
        if (level >= 4) this.kyuin({ t: 0.22, vol: 0.07, high: 1.15 });
        break;
      case 'zap': {
        const d = Math.max(0.12, land);
        this.tone({ f: 180, f2: 2400, type: 'sawtooth', dur: d, vol: 0.035, a: d * 0.9, wet: 0.3 });
        break;
      }
      case 'chime':
        for (let i = 0; i < 4 + level; i++) this.tone({ t: (i * Math.max(0.12, land)) / (5 + level), f: hz(penta(8 + i) + 12), dur: 0.3, vol: 0.03, wet: 0.6 });
        break;
      case 'harp':
        for (let i = 0; i < 8 + level * 2; i++) this.note('pluck', { t: (i * Math.max(0.15, land)) / (9 + level * 2), semi: penta(i) - 5, vol: 0.035 });
        break;
      case 'register':
        this.bell({ f: 2093, vol: 0.06, dur: 0.8 });
        this.noise({ t: 0.02, dur: 0.15, vol: 0.1, type: 'bandpass', f: 500, f2: 1700, q: 1.6, wet: 0.05 });
        break;
      case 'drum':
        this.drumroll({ dur: Math.max(0.15, land), vol: 0.08 });
        break;
      default:
        if (land > 0.1) this.riser({ dur: land, vol: 0.08 + level * 0.01 });
    }
    if (level >= 4) this.siren({ t: 0.3, dur: Math.max(0.3, land - 0.3), vol: 0.04 });
    if (level >= 3 && kind !== 'riser' && kind !== 'drum') this.riser({ t: Math.max(0, land - 0.45), dur: Math.min(0.45, land), vol: 0.08 });
  }

  celebrate(level = 1, kind = '', opts = {}) {
    if (!this.live) return;
    const now = performance.now();
    if (now < (this.blockUntil || 0)) return; // the payout finale owns the stage
    if (level >= 3 && now - (this.lastBig || 0) < 1100) level = 2; // big ones never pile up
    if (level >= 3) this.lastBig = now;
    const K = KIND_SOUND[kind] || KIND_SOUND.level;
    const tier = Math.max(0, Math.min(6, opts.tier ?? level));
    let key = [0, 2, 4, 5, 7, 9, 11][tier] + (K.key || 0);
    if (key > 6) key -= 12;
    const motifName = kind === 'combo' || kind === 'chain' ? TIER_MOTIF[tier] : this._pick(`m-${kind}`, K.motifs);
    const lead = this._pick(`l-${kind}`, K.leadIn);
    const bpm = 140 * (0.95 + Math.random() * 0.1);
    const land = [0.06, 0.06, 0.24, 0.5, 1.0, 1.1][level];
    this._leadIn(lead, level, land);
    this.impact({ t: land, power: [0, 0.35, 0.6, 0.9, 1.15, 1.3][level] });
    if (level >= 3) this.crash({ t: land, vol: 0.1 + level * 0.01 });
    const notes = MOTIFS[motifName] || MOTIFS.rise;
    const cut = level <= 1 ? 3 : level === 2 ? 5 : notes.length;
    const len = this.motif({ t: land, notes: notes.slice(0, cut), inst: K.inst[0], key, bpm, vol: 0.05 });
    if (level >= 3) this.motif({ t: land, notes: notes.slice(0, cut), inst: K.inst[1], key: key + (K.inst[1] === 'bell' ? 12 : 0), bpm, vol: 0.033 });
    if (level >= 2) this.pad({ t: land, notes: [key, key + 4, key + 7, key + 12], dur: len + 0.6 + level * 0.2, vol: 0.016 + level * 0.004 });
    if (kind === 'money') {
      if (level >= 2) this.bellTower({ t: land, n: 3 + level * 2, vol: 0.04 });
      if (level >= 3) this.hopper({ t: land + 0.1, dur: 0.5 + level * 0.4, rate: 17 + level, vol: 0.035 });
    } else if (level >= 3) {
      this.bellTower({ t: land + 0.02, n: 4 + level, vol: 0.035, up: Math.random() < 0.6 });
    }
    if (level >= 4) this.groove({ t: land, bars: level - 2, bpm });
    if (level >= 5) {
      this.sub({ t: land + len, f: 55, f2: 22, dur: 1.6, vol: 0.4 });
      this.crash({ t: land + len, vol: 0.11, dur: 1.6 });
      this.sparkle({ t: land + 0.3 });
      this.sparkle({ t: land + len, vol: 0.03 });
    }
    return land;
  }

  // The turn's payout climax (BIG WIN / MEGA WIN / GRAND JACKPOT):
  // pachinko pre-notice chirps → siren + riser while the counter rolls → a huge landing →
  // a long fanfare over a victory beat, bell towers, and a coin hopper that keeps paying.
  // Returns the landing time (seconds) so the visuals can sync.
  // COLOR UP: the screen unlocks more colours, like an old computer switching graphics mode. A chip
  // arpeggio runs up through the new palette: each stage starts higher, runs longer (4 notes at 4 COLOR …
  // 14 at RAINBOW MAX) and adds a layer (lead, bell, kyuin, crash, sub), so you can hear which stage it is.
  // soft: a stage another session's work raised (the shared battle): half as loud, without the wind-up, the crash
  // and the sub. Past RAINBOW MAX (stage > 6) it is RAINBOW MAX's run, keyed a step higher for every "+1"
  colorUp(stage = 1, { soft = false } = {}) {
    if (!this.live || performance.now() < (this.blockUntil || 0)) return;
    const over = Math.max(0, stage - 6);
    stage = Math.max(1, Math.min(6, stage));
    const v = soft ? 0.5 : 1;
    const RUN = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28, 31];
    const key = [0, 0, 2, 4, 5, 7, 9][stage] + Math.min(12, over * 2);
    const n = 2 + stage * 2;
    const step = 0.05 - stage * 0.003;
    const lead = stage >= 4 && !soft ? 0.22 : 0; // the bigger stages wind up first
    if (stage >= 4 && !soft) this.kyuin({ vol: 0.05, high: 0.9 + stage * 0.08 });
    this.noise({ t: lead, dur: n * step + 0.1, vol: (0.03 + stage * 0.006) * v, type: 'bandpass', f: 700, f2: 4000 + stage * 1200, q: 2, a: n * step, wet: 0.5 });
    for (let i = 0; i < n; i++) {
      const at = lead + i * step;
      const semi = key + RUN[i];
      this.note('chip', { t: at, semi, dur: 0.08, vol: 0.04 * v, pan: (i / n - 0.5) * 1.4 });
      if (stage >= 3 && i % 2 === 0) this.note('lead', { t: at, semi: semi + 12, dur: 0.1, vol: 0.02 * v });
    }
    const land = lead + n * step;
    // the landing chord: the new stage's own key
    this.impact({ t: land, power: (0.3 + stage * 0.12) * v });
    this.brass({ t: land, notes: [key, key + 4, key + 7, key + 12], base: 12, dur: 0.5 + stage * 0.08, vol: (0.03 + stage * 0.006) * v });
    if (stage >= 4) this.bellTower({ t: land, n: 2 + stage, vol: 0.035 * v });
    if (stage >= 5 && !soft) {
      this.crash({ t: land, vol: 0.09 });
      this.sub({ t: land, f: 60, f2: 26, dur: 1.1, vol: 0.3 });
    }
    if (stage >= 6) this.sparkle({ t: land + 0.15, vol: 0.03 * v });
  }

  // STREAK +1: n quick rising ticks (up to 8), then a bell a step higher for every clear in a row
  streakUp(n = 1) {
    if (!this.live || !this.gate('streak', 400)) return;
    const k = Math.min(8, Math.max(1, n));
    for (let i = 0; i < k; i++) this.note('chip', { t: i * 0.045, semi: 7 + RUN_STREAK[i], dur: 0.05, vol: 0.03 });
    this.bell({ t: k * 0.045, f: hz(Math.min(24, n) + 12), vol: 0.05, dur: 0.9 });
  }

  // the streak is lost: a soft power-down (a sigh, not a punishment)
  streakBreak() {
    if (!this.live) return;
    this.tone({ f: 520, f2: 130, type: 'sawtooth', dur: 0.5, vol: 0.03, a: 0.01, wet: 0.3 });
    this.note('pluck', { t: 0.08, semi: 4, vol: 0.04 });
    this.note('pluck', { t: 0.22, semi: -1, vol: 0.04 });
  }

  jackpotFinale(level = 2) {
    const roll = 1.0 + level * 0.25;
    const t1 = 0.2;
    const hit = t1 + roll;
    if (!this.live) return hit;
    this.blockUntil = performance.now() + (hit + 2.5) * 1000;
    this.lastBig = performance.now() + hit * 1000;
    for (let i = 0; i < 2 + level; i++) this.kyuin({ t: i * 0.15, vol: 0.055, high: 0.9 + i * 0.1 });
    this.siren({ t: t1, dur: roll, vol: 0.05 });
    this.riser({ t: t1, dur: roll, vol: 0.13 });
    this.tally(Math.round(16 + level * 8), roll, t1);
    this.impact({ t: hit, power: 1.3 });
    this.sub({ t: hit, f: 48, f2: 20, dur: 2.4, vol: 0.5 });
    this.crash({ t: hit, vol: 0.17, dur: 2.4 });
    const key = [0, 0, 2, 5][level] || 0;
    const bpm = 132;
    const theme = FINALE[level] || FINALE[2];
    this.groove({ t: hit, bars: 2 + level, bpm, vol: 0.09 });
    const len = this.motif({ t: hit, notes: theme, inst: 'brass', key, bpm, vol: 0.06 });
    this.motif({ t: hit, notes: theme, inst: 'bell', key: key + 12, bpm, vol: 0.03 });
    this.pad({ t: hit, notes: [key, key + 4, key + 7, key + 12], dur: len + 1.2, vol: 0.03 });
    this.bellTower({ t: hit, n: 10, vol: 0.045 });
    this.bellTower({ t: hit + 0.9, n: 10, vol: 0.04, up: false });
    this.hopper({ t: hit + 0.1, dur: 1.6 + level * 0.9, rate: 22, vol: 0.04 });
    this.jangle(30, 1.2, 0.05, hit + 0.05);
    this.sparkle({ t: hit + 0.2 });
    this.sparkle({ t: hit + 1.0 });
    if (level >= 3) {
      this.sparkle({ t: hit + 1.8 });
      this.crash({ t: hit + len, vol: 0.13, dur: 2 });
      this.sub({ t: hit + len, f: 60, f2: 25, dur: 1.5, vol: 0.4 });
    }
    return hit;
  }

  drain() {
    this.tone({ f: 660, f2: 220, type: 'triangle', dur: 0.45, vol: 0.05, wet: 0.3 });
  }

  deny() {
    if (this.tavern) return this.tavern('denied');
    this.tone({ f: 155, type: 'square', dur: 0.11, vol: 0.06, wet: 0.05 });
    this.tone({ t: 0.09, f: 118, type: 'square', dur: 0.14, vol: 0.06, wet: 0.05 });
  }

  pasteBomb() {
    this.noise({ dur: 0.9, vol: 0.45, type: 'lowpass', f: 2400, f2: 90, q: 0.7, wet: 0.35 });
    this.tone({ f: 70, f2: 28, dur: 0.8, vol: 0.5, wet: 0.1 });
    for (let i = 0; i < 6; i++) this.tone({ t: 0.05 + i * 0.05, f: hz(penta(10 + i * 2) + 12), dur: 0.3, vol: 0.05, wet: 0.6 });
  }

  send() {
    if (this.tavern) return this.tavern('send');
    // launch: a short riser into a heavy impact
    this.noise({ dur: 0.55, vol: 0.22, type: 'bandpass', f: 280, f2: 5200, q: 1.2, wet: 0.3 });
    this.tone({ f: hz(12), f2: hz(36), type: 'triangle', dur: 0.45, vol: 0.05, wet: 0.5 });
    this.impact({ t: 0.08, power: 0.8 });
    this.brass({ t: 0.08, notes: [0, 7], dur: 0.35, vol: 0.04, base: 0 });
  }

  // ── prefill: breakthrough ───────────────────────────────────────────
  wallHit(glass, strong) {
    if (!this.live || !this.gate('hit', 35)) return;
    if (glass) {
      for (let i = 0; i < 3; i++) this.tone({ t: i * 0.012, f: 2600 + Math.random() * 3000, dur: 0.12, vol: 0.04, wet: 0.6, pan: Math.random() - 0.5 });
      this.noise({ dur: 0.06, vol: 0.1, type: 'highpass', f: 5000, wet: 0.3 });
      return;
    }
    const v = strong ? 1 : 0.6;
    this.noise({ dur: 0.09, vol: 0.32 * v, type: 'lowpass', f: 700 * jitter(), wet: 0.08 });
    this.tone({ f: 85 * jitter(), f2: 48, dur: 0.12, vol: 0.35 * v, wet: 0.03 });
    this.noise({ dur: 0.03, vol: 0.12 * v, type: 'bandpass', f: 2800 * jitter(), q: 3, wet: 0.05 });
  }

  grind() {
    if (!this.live || !this.gate('grind', 75)) return;
    if (this.tavern) return this.tavern('grind');
    this.noise({ dur: 0.04, vol: 0.05, type: 'bandpass', f: 1300 + Math.random() * 900, q: 4, wet: 0.04, pan: 0.2 });
  }

  wallBreak(glass) {
    if (!this.live) return;
    if (glass) {
      for (let i = 0; i < 9; i++) this.tone({ t: Math.random() * 0.3, f: 2200 + Math.random() * 4200, dur: 0.25, vol: 0.05, wet: 0.7, pan: Math.random() * 2 - 1 });
      this.noise({ dur: 0.5, vol: 0.14, type: 'highpass', f: 4200, wet: 0.5 });
      return;
    }
    this.noise({ dur: 0.7, vol: 0.42, type: 'lowpass', f: 1600, f2: 80, wet: 0.25 });
    this.tone({ f: 58, f2: 30, dur: 0.6, vol: 0.5, wet: 0.08 });
    for (let i = 0; i < 5; i++) this.noise({ t: 0.04 + Math.random() * 0.3, dur: 0.05, vol: 0.12, type: 'bandpass', f: 600 + Math.random() * 1800, q: 2, wet: 0.15, pan: Math.random() - 0.5 });
  }

  firstToken() {
    // bell: inharmonic partials with a long reverb tail
    [[1, 0.13], [2.01, 0.06], [2.76, 0.04], [5.4, 0.02]].forEach(([m, v]) => this.tone({ f: 784 * m, dur: 1.6, vol: v, wet: 0.65 }));
    this.tone({ f: 98, f2: 49, dur: 0.5, vol: 0.3, wet: 0.1 });
  }

  // ── decode: thinking ────────────────────────────────────────────────
  thinkDrop() {
    if (!this.live || !this.gate('think', 85)) return;
    const s = 8 + Math.floor(Math.random() * 12);
    this.tone({ f: hz(penta(s) + 12), dur: 0.55, vol: 0.032, wet: 0.75, pan: Math.random() * 1.6 - 0.8 });
  }

  // a soft pad of sine voices, quiet. Used under the thinking scene (hum*) and the GRAND CAST (castDrone); those
  // can last minutes, so it stays light.
  //   voices: [semitones from C4, wave, level, fade] — fade (Hz, optional): the voice fades in and out on its own
  //           slow cycle (1 / fade s), so the chord keeps changing a little instead of droning
  //   rate / depth: one LFO that moves the whole pad's level (the breathing); depth 0 for none
  //   air: the level of a quiet band of noise (like wind) whose pitch drifts slowly; 0 for none
  _pad(voices, { vol = 0.016, cutoff = 1100, rate = 0.22, depth = 0.3, wet = 0.55, air = 0 } = {}) {
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 1.4);
    const amp = ctx.createGain(); // the breathing: an LFO moves this gain around 1
    amp.gain.value = 1;
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.value = cutoff;
    flt.Q.value = 0.7;
    const sources = [];
    const lfoTo = (param, hzRate, size) => {
      const l = ctx.createOscillator();
      l.frequency.value = hzRate;
      const lg = ctx.createGain();
      lg.gain.value = size;
      l.connect(lg).connect(param);
      l.start(t0);
      sources.push(l);
      return l;
    };
    const oscs = voices.map(([semi, type, level, fade]) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = hz(semi);
      const vg = ctx.createGain();
      vg.gain.value = level;
      if (fade) {
        vg.gain.value = level * 0.55;
        lfoTo(vg.gain, fade, level * 0.45);
      }
      o.connect(vg).connect(flt);
      o.start(t0);
      sources.push(o);
      return { o, semi };
    });
    const lfo = lfoTo(amp.gain, rate, depth);
    if (air > 0 && this.noiseBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 900;
      bp.Q.value = 0.6;
      lfoTo(bp.frequency, 0.035, 350);
      const ag = ctx.createGain();
      ag.gain.value = air;
      src.connect(bp).connect(ag).connect(amp);
      src.start(t0);
      sources.push(src);
    }
    flt.connect(amp).connect(g);
    this._route(g, wet, 0);
    return { g, flt, lfo, oscs, stopAll: (t) => sources.forEach((s) => s.stop(t)) };
  }

  humStart() {
    if (!this.live || this.hum) return;
    // C3 for a little body, C4 and a slowly beating copy, G4; the base level is low
    this.hum = this._pad(
      [
        [-12, 'triangle', 0.25],
        [0, 'sine', 0.5],
        [0.07, 'sine', 0.35],
        [7, 'sine', 0.3],
      ],
      { vol: 0.028, cutoff: 900, rate: 0.2, depth: 0.3 },
    );
  }

  // x: how busy the thinking is (0 … 1); spin: how fast the taps turn the network (0 … 1): the pad opens a
  // little and breathes faster, but stays quiet
  humLevel(x, spin = 0) {
    if (!this.hum) return;
    const t0 = this.ctx.currentTime;
    this.hum.flt.frequency.setTargetAtTime(800 + Math.min(1, x) * 700 + spin * 900, t0, 0.3);
    this.hum.lfo.frequency.setTargetAtTime(0.2 + spin * 2.2, t0, 0.3);
  }

  humStop() {
    if (!this.hum) return;
    const { g, stopAll } = this.hum;
    const t0 = this.ctx.currentTime;
    g.gain.cancelScheduledValues(t0);
    g.gain.setTargetAtTime(0.0001, t0, 0.25);
    stopAll(t0 + 1.5);
    this.hum = null;
  }

  // an idea gets absorbed: a soft bell that climbs its own endless ladder
  thinkAbsorb() {
    if (!this.live || !this.gate('absorb', 90)) return;
    this.thinkStep = (this.thinkStep || 0) + 2;
    this.shepard({ step: this.thinkStep, dur: 0.6, vol: 0.028, type: 'sine', pan: Math.random() * 0.8 - 0.4 });
    this.noise({ dur: 0.2, vol: 0.02, type: 'highpass', f: 7000, wet: 0.6 });
  }

  pop() {
    this.tone({ f: 380, f2: 1100, dur: 0.07, vol: 0.12, wet: 0.2 });
    this.tone({ t: 0.03, f: hz(penta(12 + Math.floor(Math.random() * 6)) + 12), dur: 0.35, vol: 0.05, wet: 0.6 });
  }

  // ── coins: modal synthesis ──────────────────────────────────────────
  // Real coins ring with inharmonic thin-plate modes in the ~3–15 kHz range;
  // close pairs (e.g. 3.5 / 3.75 kHz) beat against each other into a shimmer.
  // A coin = a short strike transient + a few independently decaying partials.
  _clink({ t = 0, base = 2600, vol = 0.05, decay = 0.22, pan = 0, partials = 5, wet = 0.18 }) {
    const R = [1, 1.071, 2.49, 2.68, 4.4];
    const A = [1, 0.75, 0.5, 0.35, 0.2];
    const D = [1, 0.85, 0.5, 0.45, 0.28];
    for (let i = 0; i < partials; i++) {
      this.tone({ t, f: base * R[i] * jitter(0.006), dur: decay * D[i], vol: vol * A[i], a: 0.0015, wet, pan });
    }
    this.noise({ t, dur: 0.009, vol: vol * 1.4, type: 'bandpass', f: Math.min(9000, base * 1.3), q: 2, wet: 0.03, pan });
  }

  // pitch ladder that climbs while pickups keep coming (Peggle / Balatro style)
  _streak(key, resetMs, cap) {
    const now = performance.now();
    const s = (this.streaks = this.streaks || {})[key] || { n: -1, at: 0 };
    s.n = now - s.at > resetMs ? 0 : Math.min(cap, s.n + 1);
    s.at = now;
    this.streaks[key] = s;
    return s.n;
  }

  // a coin arriving at the Cr counter: metallic clink + a pentatonic ping that climbs
  coin() {
    if (!this.live || !this.gate('coin', 48)) return;
    const s = this._streak('hud', 700, 11);
    const pan = 0.35 + Math.random() * 0.3;
    this._clink({ base: 2300 * jitter(0.08), vol: 0.035, decay: 0.16, partials: 4, pan });
    this.tone({ t: 0.004, f: hz(penta(9 + s) + 12), dur: 0.22, vol: 0.04, wet: 0.35, pan });
  }

  // text streaming: one clink per chunk, climbing a 10-step ladder, accent on each wrap
  lootTick() {
    if (!this.live || !this.gate('loot', 68)) return;
    const s = this._streak('loot', 600, 1e9);
    const step = s % 10;
    const pan = Math.random() * 0.8 - 0.4;
    this._clink({ base: 1900 * jitter(0.1), vol: 0.028, decay: 0.12, partials: 3, pan });
    this.tone({ f: hz(penta(5 + step) + 12), type: 'triangle', dur: 0.12, vol: 0.022, wet: 0.3, pan });
    if (step === 9) this.tone({ t: 0.05, f: hz(penta(17) + 12), dur: 0.5, vol: 0.04, wet: 0.6 });
  }

  // a glyph-coin landing on the pile: duller coin-on-coin chink + gravel
  coinLand() {
    if (!this.live || !this.gate('land', 52)) return;
    const pan = Math.random() * 1.2 - 0.6;
    this._clink({ base: 1150 + Math.random() * 700, vol: 0.03, decay: 0.07, partials: 3, pan, wet: 0.08 });
    this.noise({ t: 0.006, dur: 0.008, vol: 0.03, type: 'bandpass', f: 3000 + Math.random() * 3000, q: 1.2, wet: 0.02, pan });
  }

  // a handful of coins: dense at first, thinning out, plus gravelly crackle ("じゃりじゃり")
  jangle(n = 14, spread = 0.35, vol = 0.05, t0 = 0) {
    if (!this.live) return;
    for (let i = 0; i < n; i++) {
      const t = t0 + spread * Math.pow(Math.random(), 1.5);
      const fade = 1 - 0.55 * ((t - t0) / spread);
      this._clink({ t, base: 1400 + Math.random() * 2400, vol: vol * fade * (0.55 + Math.random() * 0.45), decay: 0.09 + Math.random() * 0.2, pan: Math.random() * 1.6 - 0.8, partials: 3, wet: 0.15 });
    }
    for (let k = 0; k < n * 0.7; k++) {
      this.noise({ t: t0 + Math.random() * spread, dur: 0.005 + Math.random() * 0.01, vol: vol * 0.7, type: 'bandpass', f: 2200 + Math.random() * 5000, q: 1.3, wet: 0.04, pan: Math.random() * 1.6 - 0.8 });
    }
  }

  // tally ticks that speed up and climb (number counting up). vol: 1 as before, 0.5 for a quiet one
  tally(n = 8, dur = 0.5, t0 = 0, vol = 1) {
    for (let i = 0; i < n; i++) {
      const k = i / n;
      this.tone({ t: t0 + dur * (1 - Math.pow(1 - k, 1.6)), f: hz(penta(7 + Math.floor(k * 14)) + 12), type: 'square', dur: 0.04, vol: 0.022 * vol, wet: 0.15 });
    }
  }

  // BOSS DEFEAT BONUS: one colour stage regained during the count-up. A short chip run in that stage's key (the
  // COLOR UP run, cut short), a little higher for every stage. soft: half as loud (another session, another device)
  regainStep({ t = 0, step = 1, soft = false } = {}) {
    if (!this.live) return;
    const v = soft ? 0.5 : 1;
    const key = [0, 2, 4, 5, 7, 9, 12][Math.min(6, Math.max(0, step - 1))] + Math.max(0, step - 7) * 2;
    [0, 4, 7].forEach((s, i) => this.note('chip', { t: t + i * 0.035, semi: key + s + 12, dur: 0.07, vol: 0.035 * v, pan: (i - 1) * 0.4 }));
    this.tone({ t: t + 0.1, f: hz(key + 24), type: 'triangle', dur: 0.18, vol: 0.025 * v, wet: 0.4 });
  }

  jackpot() {
    if (!this.live) return;
    // register bell "ka-ching" (two strikes), drawer slide, then a cascade
    [[2093, 0], [2637, 0.09]].forEach(([f, t]) => {
      this.tone({ t, f, dur: 1.1, vol: 0.08, wet: 0.5 });
      this.tone({ t, f: f * 2.76, dur: 0.5, vol: 0.025, wet: 0.5 });
    });
    this.noise({ t: 0.02, dur: 0.16, vol: 0.12, type: 'bandpass', f: 500, f2: 1700, q: 1.6, wet: 0.05 });
    this.tone({ t: 0.15, f: 70, f2: 45, dur: 0.25, vol: 0.2, wet: 0.05 });
    this.jangle(26, 0.85, 0.055, 0.12);
    this.tally(9, 0.55, 0.1);
    this.impact({ t: 0.1, power: 0.7 });
    this.hopper({ t: 0.2, dur: 0.7, vol: 0.03 });
  }

  cashOut(size = 1) {
    if (!this.live) return;
    this.noise({ dur: 0.6, vol: 0.14, type: 'bandpass', f: 300, f2: 4200, q: 1, wet: 0.3 });
    this.tone({ f: 82, f2: 41, dur: 0.6, vol: 0.32, wet: 0.08 });
    this.jangle(Math.round(30 + size * 14), 1.3, 0.06, 0.05);
    this.hopper({ t: 0.15, dur: 1.2, rate: 20, vol: 0.035 });
    this.impact({ t: 0.05, power: 0.9 });
    this.tally(12, 0.9, 0.2);
    [0, 2, 4, 7].forEach((s, i) => this.tone({ t: 1.0 + i * 0.03, f: hz(penta(12 + s) + 12), dur: 1.2, vol: 0.05, wet: 0.7 }));
  }

  lucky() {
    if (!this.live) return;
    for (let i = 0; i < 9; i++) this.tone({ t: i * 0.045, f: hz(penta(8 + i * 2) + 12), dur: 0.5, vol: 0.05, wet: 0.7, pan: (i / 9 - 0.5) * 1.4 });
    this.noise({ dur: 0.7, vol: 0.08, type: 'highpass', f: 7000, wet: 0.8 });
    this.jangle(10, 0.4, 0.04, 0.3);
  }

  // ── raid ────────────────────────────────────────────────────────────
  bossAppear() {
    this.tone({ f: 62, f2: 44, type: 'sawtooth', dur: 0.9, vol: 0.07, wet: 0.2 });
    this.noise({ dur: 0.9, vol: 0.12, type: 'lowpass', f: 300, f2: 120, q: 3, wet: 0.2 });
    this.tone({ t: 0.1, f: hz(-5), type: 'triangle', dur: 0.6, vol: 0.05, wet: 0.4 });
  }

  bark() {
    if (!this.live || !this.gate('bark', 120)) return;
    const f = hz(penta(10 + Math.floor(Math.random() * 4)) + 12);
    this.tone({ f, type: 'square', dur: 0.035, vol: 0.02, wet: 0.1 });
    this.tone({ t: 0.045, f: f * 1.26, type: 'square', dur: 0.035, vol: 0.018, wet: 0.1 });
  }

  minionSpawn() {
    if (!this.live || !this.gate('ms', 200)) return;
    this.tone({ f: 300, f2: 160, type: 'triangle', dur: 0.18, vol: 0.05, wet: 0.2 });
  }

  minionPop() {
    this.pop();
    this.jangle(6, 0.18, 0.04, 0.02);
  }

  bossDown() {
    this.noise({ dur: 0.9, vol: 0.4, type: 'lowpass', f: 2600, f2: 90, wet: 0.3 });
    this.tone({ f: 70, f2: 30, dur: 0.8, vol: 0.45, wet: 0.1 });
    this.jangle(22, 0.9, 0.05, 0.2);
  }

  // ── raid weapons ────────────────────────────────────────────────────
  // Layered impact: transient snap (click) + body (filtered noise) + sub (pitch-dropping sine),
  // scaled by weight, then a per-weapon character layer. Light hits stay short so rushes don't mud.
  weapon(kind, weight = 'light', combo = 0) {
    if (!this.live) return;
    if (weight === 'light' && !this.gate('wl', 40)) return;
    if (weight === 'medium' && !this.gate('wm', 30)) return;
    const W = { light: 0.45, medium: 0.75, heavy: 1, ultra: 1.3 }[weight] || 0.5;
    const pan = 0.2 + Math.random() * 0.35;
    this.noise({ dur: 0.012, vol: 0.2 * W, type: 'bandpass', f: 3000 + Math.random() * 1500, q: 1.1, wet: 0.02, pan });
    this.noise({ dur: 0.06 + 0.12 * W, vol: 0.28 * W, type: 'lowpass', f: 700 + 900 * W, f2: 160, wet: 0.06, pan });
    if (W >= 0.75) this.tone({ f: 90, f2: 30, dur: 0.1 + 0.3 * W, vol: 0.38 * W, wet: 0.02 });
    switch (kind) {
      case 'hammer':
        [1, 2.76, 5.4].forEach((m, i) => this.tone({ f: 190 * m * jitter(0.02), dur: 0.12 + (0.25 * W) / (i + 1), vol: (0.06 - i * 0.015) * W, wet: 0.25, pan }));
        if (W >= 1) this.tone({ t: 0.01, f: 55, f2: 40, dur: 0.6, vol: 0.2, wet: 0.2 });
        break;
      case 'sword':
        this.tone({ f: 2900 * jitter(0.05), dur: 0.35, vol: 0.05 * W + 0.02, wet: 0.45, pan });
        this.tone({ f: 4350 * jitter(0.05), dur: 0.22, vol: 0.03, wet: 0.45, pan });
        break;
      case 'lightning':
        for (let i = 0; i < 7; i++) this.noise({ t: i * 0.018 + Math.random() * 0.01, dur: 0.012, vol: 0.18 * W, type: 'highpass', f: 2500 + Math.random() * 3000, wet: 0.1, pan: Math.random() - 0.5 });
        this.tone({ f: 1400, f2: 160, type: 'square', dur: 0.12, vol: 0.04, wet: 0.2 });
        this.tone({ t: 0.03, f: 48, f2: 34, dur: 0.5, vol: 0.25 * W, wet: 0.3 });
        break;
      case 'rocket':
        this.tone({ f: 260, f2: 70, dur: 0.1, vol: 0.12 * W, wet: 0.05, pan });
        break;
      case 'fireball':
      case 'meteor':
        this.noise({ dur: 0.4 * W + 0.1, vol: 0.3 * W, type: 'lowpass', f: 2600, f2: 110, wet: 0.25 });
        if (kind === 'meteor') {
          this.tone({ f: 60, f2: 25, dur: 1.0, vol: 0.5, wet: 0.2 });
          this.jangle(16, 0.8, 0.04, 0.15);
        }
        break;
      case 'glyph':
        this.tone({ f: hz(penta(9 + (combo % 12)) + 12), type: 'triangle', dur: 0.1, vol: 0.05, wet: 0.3, pan });
        break;
      case 'beam':
        this.tone({ f: 880 * jitter(0.03), type: 'sawtooth', dur: 0.06, vol: 0.03, wet: 0.2 });
        break;
      default:
        break;
    }
    // the player's hit streak climbs the scale (in key with the raid music)
    if (combo > 1) this.tone({ t: 0.004, f: hz(penta(7 + (combo % 14)) + 12), type: 'triangle', dur: 0.12, vol: 0.03, wet: 0.35, pan });
  }

  // wind-up / launch sounds (anticipation before the impact)
  swing(kind) {
    if (!this.live || !this.gate(`sw-${kind}`, kind === 'rocket' ? 50 : 40)) return;
    switch (kind) {
      case 'hammer':
        this.noise({ dur: 0.14, vol: 0.12, type: 'bandpass', f: 250, f2: 1400, q: 1.4, wet: 0.05 });
        break;
      case 'sword':
        this.noise({ dur: 0.09, vol: 0.14, type: 'bandpass', f: 1100, f2: 7000, q: 1.6, wet: 0.08 });
        break;
      case 'rocket':
        this.noise({ dur: 0.12, vol: 0.06, type: 'highpass', f: 2000, f2: 5000, wet: 0.05 });
        break;
      case 'fireball':
        this.noise({ dur: 0.25, vol: 0.14, type: 'lowpass', f: 300, f2: 1600, wet: 0.1 });
        break;
      case 'beam':
        this.tone({ f: 220, f2: 1760, type: 'sawtooth', dur: 0.3, vol: 0.05, wet: 0.3 });
        this.noise({ dur: 0.45, vol: 0.12, type: 'bandpass', f: 600, f2: 3000, wet: 0.2 });
        break;
      case 'meteor':
        this.tone({ f: 2200, f2: 300, dur: 0.55, vol: 0.06, wet: 0.3 });
        this.noise({ dur: 0.55, vol: 0.15, type: 'bandpass', f: 3000, f2: 400, wet: 0.2 });
        break;
      default:
        break;
    }
  }

  shieldHit() {
    if (!this.live || !this.gate('sh', 60)) return;
    this.tone({ f: 1760 * jitter(0.03), dur: 0.25, vol: 0.04, wet: 0.5 });
    this.tone({ f: 2640 * jitter(0.03), dur: 0.18, vol: 0.025, wet: 0.5 });
    this.noise({ dur: 0.02, vol: 0.08, type: 'highpass', f: 5000, wet: 0.1 });
  }

  // ── sessions ──
  // hopping between tabs: a quick card-flip whoosh whose pitch is the session's own colour,
  // so each session also gets a recognisable "note"
  sessionSwitch(hue = 0) {
    if (this.tavern) return this.tavern('switch');
    if (!this.live || !this.gate('sw', 60)) return;
    const s = Math.round((hue / 360) * 12);
    this.noise({ dur: 0.12, vol: 0.12, type: 'bandpass', f: 900, f2: 5200, q: 1.4, wet: 0.15 });
    this.tone({ t: 0.03, f: hz(s + 12), type: 'triangle', dur: 0.12, vol: 0.05, wet: 0.3 });
    this.tone({ t: 0.08, f: hz(s + 19), type: 'triangle', dur: 0.2, vol: 0.045, wet: 0.45 });
  }

  // switching models: a blade-draw "shing" + a bright ping
  equip() {
    if (!this.live) return;
    this.noise({ dur: 0.16, vol: 0.12, type: 'highpass', f: 2500, f2: 9000, wet: 0.25 });
    [2.0, 5.1, 8.3].forEach((k, i) => this.tone({ t: 0.04, f: 880 * k, dur: 0.5 / (i + 1), vol: 0.03 / (i + 1), wet: 0.5 }));
    this.tone({ t: 0.06, f: hz(19), type: 'triangle', dur: 0.3, vol: 0.05, wet: 0.5 });
    this.tone({ t: 0.12, f: hz(26), type: 'triangle', dur: 0.4, vol: 0.04, wet: 0.6 });
  }

  // a scroll unrolls: dry paper flicks, then a soft rune chime (AGENTS.md equipped).
  // 'open' is just the page flip (GRIMOIRE opens)
  scroll(kind = 'equip') {
    if (!this.live) return;
    [0, 0.05, 0.11].forEach((t, i) => this.noise({ t, dur: 0.07, vol: 0.06 - i * 0.012, type: 'bandpass', f: 2400 + i * 900, f2: 1500, q: 1.4, wet: 0.15, pan: (i - 1) * 0.3 }));
    if (kind === 'open') {
      this.tone({ t: 0.08, f: hz(24), dur: 0.35, vol: 0.02, wet: 0.7 });
      return;
    }
    [0, 5, 9, 14].forEach((st, i) => this.bell({ t: 0.16 + i * 0.06, f: hz(st + 7), vol: 0.035, dur: 0.9, pan: (i - 1.5) * 0.25 }));
    this.tone({ t: 0.16, f: hz(-5), type: 'triangle', dur: 0.7, vol: 0.035, wet: 0.6 });
  }

  sessionNew() {
    if (this.tavern) return this.tavern('switch');
    if (!this.live) return;
    [0, 4, 7, 12, 16].forEach((st, i) => this.tone({ t: i * 0.035, f: hz(st + 12), type: 'triangle', dur: 0.22, vol: 0.045, wet: 0.45 }));
    this.noise({ t: 0.1, dur: 0.2, vol: 0.05, type: 'highpass', f: 7000, wet: 0.6 });
  }

  // a background session wants you. Each state has its own unmistakable call:
  //   blocked: a two-note horn + bell, the most urgent
  //   done:    a treasure chime (rising bells + glitter)
  //   error:   a short low buzz
  sessionAlert(kind) {
    if (this.tavern) return this.tavern(kind === 'done' ? 'done' : kind === 'blocked' ? 'blocked' : 'error');
    if (!this.live) return;
    if (kind === 'blocked') {
      [[-5, 0], [-8, 0.2]].forEach(([st, t]) => {
        this.tone({ t, f: hz(st), type: 'sawtooth', dur: 0.22, vol: 0.06, wet: 0.35 });
        this.tone({ t, f: hz(st + 12), type: 'square', dur: 0.18, vol: 0.025, wet: 0.35 });
      });
      this.bell({ t: 0.42, f: hz(19), vol: 0.06, dur: 0.9 });
      this.sub({ f: 80, f2: 45, dur: 0.25, vol: 0.2 });
    } else if (kind === 'done') {
      [0, 7, 12, 16, 19].forEach((st, i) => this.bell({ t: i * 0.07, f: hz(st + 12), vol: 0.045, dur: 0.8, pan: (i - 2) * 0.2 }));
      this.noise({ t: 0.25, dur: 0.35, vol: 0.05, type: 'highpass', f: 6500, wet: 0.7 });
    } else {
      [0, 0.16].forEach((t) => this.tone({ t, f: hz(-17), type: 'square', dur: 0.12, vol: 0.05, wet: 0.1 }));
    }
  }

  // the card of another session slides in (web/js/xboss.js): two short card flicks and two soft high notes.
  // Quieter than the BOSS and the session alert, and without their horn, siren or low hit
  crossCard() {
    if (this.tavern) return this.tavern('cross');
    if (!this.live) return;
    this.noise({ dur: 0.035, vol: 0.05, type: 'bandpass', f: 2600, q: 2.2, wet: 0.1, pan: 0.3 });
    this.noise({ t: 0.06, dur: 0.035, vol: 0.04, type: 'bandpass', f: 3300, q: 2.2, wet: 0.1, pan: 0.3 });
    this.tone({ t: 0.1, f: hz(19), type: 'sine', dur: 0.16, vol: 0.028, wet: 0.35, pan: 0.3 });
    this.tone({ t: 0.19, f: hz(24), type: 'sine', dur: 0.22, vol: 0.02, wet: 0.45, pan: 0.3 });
  }

  // 夜汐くじら calls you (your turn): a sonar ping from the deep sea and its echo, after any BOSS sting
  kujiraCall() {
    if (!this.live) return;
    this.tone({ t: 0.6, f: hz(24), type: 'sine', dur: 0.55, vol: 0.07, wet: 0.7 });
    this.tone({ t: 1.0, f: hz(24), type: 'sine', dur: 0.7, vol: 0.03, wet: 0.85 });
  }

  // collecting a finished background turn: lid creak, sparkle, then the coins pour out
  chestOpen() {
    if (!this.live) return;
    this.noise({ dur: 0.22, vol: 0.12, type: 'bandpass', f: 380, f2: 950, q: 5, wet: 0.2 });
    this.impact({ t: 0.2, power: 0.5 });
    [0, 4, 7, 12, 16, 19, 24].forEach((st, i) => this.tone({ t: 0.22 + i * 0.03, f: hz(st + 12), type: 'triangle', dur: 0.3, vol: 0.04, wet: 0.5 }));
    for (let i = 0; i < 6; i++) setTimeout(() => this.coin(), 260 + i * 55);
  }

  // ── approval encounter ──
  encounterStart(risk = 'medium') {
    if (this.tavern) return this.tavern('approval',risk);
    if (!this.live) return;
    this.bossAppear();
    this.impact({ t: 0.05, power: risk === 'high' ? 1.1 : 0.7 });
    this.siren({ t: 0.05, dur: risk === 'high' ? 0.9 : 0.5, vol: 0.04 });
    this.tone({ t: 0.1, f: hz(-5), f2: hz(-17), type: 'sawtooth', dur: 0.8, vol: 0.05, wet: 0.4 });
  }

  // ── the prohibition warning (web/js/hazard.js): not the BOSS's sound. A low thud, then two tones a fourth apart
  // with an inharmonic overtone (×1.414), in the 3 + 2 pulses of a high-priority alarm (IEC 60601-1-8). Rings again
  // every 5 s while it waits: loud twice, then quieter (docs/internal/sound-and-effects.md)
  hazard(round = 0) {
    if (!this.live) return;
    const loud = round < 2 ? 1 : 0.45;
    if (round === 0) {
      this.sub({ f: 58, f2: 30, dur: 0.5, vol: 0.3 });
      this.noise({ dur: 0.2, vol: 0.1, type: 'lowpass', f: 420, wet: 0.2 });
    }
    const pulse = (t, f) => {
      this.tone({ t, f, type: 'square', dur: 0.1, vol: 0.032 * loud, a: 0.003, wet: 0.1 });
      this.tone({ t, f: f * 1.414, type: 'sawtooth', dur: 0.1, vol: 0.016 * loud, a: 0.003, wet: 0.1 });
    };
    const hi = 988;
    const lo = 740;
    [0, 0.15, 0.3].forEach((t, i) => pulse(0.12 + t, i % 2 ? lo : hi));
    [0.62, 0.77].forEach((t, i) => pulse(0.12 + t, i % 2 ? lo : hi));
  }

  // the warning answered: a short falling pair (stop) or a plain rising pair (this once); no fanfare
  hazardDone(decision = 'deny') {
    if (!this.live) return;
    const [a, b] = decision === 'deny' ? [660, 440] : [440, 660];
    this.tone({ f: a, type: 'triangle', dur: 0.09, vol: 0.05, wet: 0.2 });
    this.tone({ t: 0.09, f: b, type: 'triangle', dur: 0.14, vol: 0.05, wet: 0.25 });
  }

  // heartbeat while the boss waits ("lub-dub")
  encounterBeat(risk = 'medium') {
    if (!this.live) return;
    const v = risk === 'high' ? 0.36 : 0.26;
    this.sub({ f: 70, f2: 40, dur: 0.18, vol: v });
    this.sub({ t: 0.16, f: 62, f2: 36, dur: 0.16, vol: v * 0.7 });
  }

  // allow: a bright metallic clang as the attack is deflected
  parry() {
    if (this.tavern) return this.tavern('approved');
    if (!this.live) return;
    [1, 2.76, 5.4, 8.9].forEach((m, i) => this.tone({ f: 520 * m, dur: 0.6 / (i + 1), vol: 0.07 / (i + 1), wet: 0.4 }));
    this.noise({ dur: 0.05, vol: 0.3, type: 'highpass', f: 3000, wet: 0.1 });
    this.impact({ power: 0.7 });
    [0, 4, 7].forEach((s, i) => this.tone({ t: 0.08 + i * 0.04, f: hz(s + 12), type: 'triangle', dur: 0.5, vol: 0.05, wet: 0.5 }));
  }

  // deny: the attack whiffs past you
  dodge() {
    if (this.tavern) return this.tavern('denied');
    if (!this.live) return;
    this.noise({ dur: 0.28, vol: 0.18, type: 'bandpass', f: 600, f2: 4800, q: 1.6, wet: 0.2 });
    this.noise({ t: 0.06, dur: 0.2, vol: 0.12, type: 'bandpass', f: 3500, f2: 900, q: 1.4, wet: 0.2 });
    this.sub({ t: 0.05, f: 70, f2: 40, dur: 0.25, vol: 0.25 });
    [7, 4, 0].forEach((s, i) => this.tone({ t: 0.1 + i * 0.05, f: hz(s + 12), type: 'triangle', dur: 0.35, vol: 0.04, wet: 0.5 }));
  }

  // something new arrives in your inventory (file attached)
  pickup() {
    if (!this.live) return;
    [0, 7, 12, 16].forEach((s, i) => this.tone({ t: i * 0.04, f: hz(s + 12), type: 'triangle', dur: 0.25, vol: 0.05, wet: 0.4 }));
    this.noise({ dur: 0.15, vol: 0.05, type: 'highpass', f: 6000, wet: 0.5 });
  }

  // camera shutter (image attached)
  shutter() {
    if (!this.live) return;
    this.noise({ dur: 0.02, vol: 0.25, type: 'highpass', f: 1800, wet: 0.05 });
    this.noise({ t: 0.07, dur: 0.03, vol: 0.2, type: 'bandpass', f: 2600, q: 1.5, wet: 0.05 });
    this.tone({ t: 0.12, f: hz(19), dur: 0.4, vol: 0.04, wet: 0.6 });
  }

  voiceToggle(on) {
    if (!this.live) return;
    this.tone({ f: on ? 660 : 990, f2: on ? 990 : 660, type: 'triangle', dur: 0.12, vol: 0.05, wet: 0.3 });
  }

  // ── adaptive raid music ─────────────────────────────────────────────
  // Vertical layering: more running members → more layers.
  // The chord advances on every member completion; a clear resolves to the tonic.
  musicStart() {
    // the clock runs even while muted/suspended (_musicTick skips scheduling), so unmuting mid-raid resumes the groove
    if (this.music || !this.ctx || this.musicOff) return;
    const M = { bpm: 112, step: 0, next: this.ctx.currentTime + 0.08, chord: 0, intensity: 1 };
    M.timer = setInterval(() => this._musicTick(), 25);
    this.music = M;
  }

  musicIntensity(n) {
    if (this.music) this.music.intensity = n;
  }

  musicAdvance() {
    if (this.music) this.music.chord++;
  }

  musicStop(resolve) {
    const M = this.music;
    if (!M) return;
    clearInterval(M.timer);
    this.music = null;
    if (resolve && this.live && !this.recordPlayer?.playing) [0, 4, 7, 12].forEach((s) => this.tone({ t: 0.05, f: hz(s), type: 'triangle', dur: 1.4, vol: 0.05, wet: 0.5 }));
  }

  _musicTick() {
    const M = this.music;
    if (!M || !this.ctx) return;
    if (!this.live || this.recordPlayer?.playing) {
      M.next = this.ctx.currentTime + 0.05;
      return;
    }
    const spb = 60 / M.bpm / 4; // one 16th note
    while (M.next < this.ctx.currentTime + 0.12) {
      this._musicStep(M, M.step, M.next - this.ctx.currentTime);
      M.next += spb;
      M.step++;
    }
  }

  _musicStep(M, step, t) {
    const CHORDS = [[0, 4, 7], [-3, 0, 4], [-7, -3, 0], [-5, -1, 2]]; // I – vi – IV – V
    const ch = CHORDS[M.chord % CHORDS.length];
    const s16 = step % 16;
    const I = M.intensity;
    if (s16 % 8 === 0) this.tone({ t, f: 120, f2: 45, dur: 0.16, vol: 0.085, wet: 0 });
    if (s16 === 0 || s16 === 6 || s16 === 10) this.tone({ t, f: hz(ch[0] - 24), type: 'triangle', dur: 0.2, vol: 0.05, wet: 0.05 });
    if (I >= 1 && s16 % 4 === 2) this.noise({ t, dur: 0.025, vol: 0.025, type: 'highpass', f: 7500, wet: 0.04 });
    if (I >= 2 && s16 % 2 === 0) {
      const n = ch[(step >> 1) % 3] + 12 + 12 * ((step >> 3) % 2);
      this.tone({ t, f: hz(n), type: 'triangle', dur: 0.13, vol: 0.022, wet: 0.3, pan: ((step % 4) - 1.5) * 0.25 });
    }
    if (I >= 3 && s16 % 2 === 1) this.noise({ t, dur: 0.015, vol: 0.012, type: 'highpass', f: 9000, wet: 0.02 });
    if (I >= 4 && s16 % 8 === 4) this.tone({ t, f: hz(ch[2] + 24), dur: 0.5, vol: 0.02, wet: 0.6 });
  }

  // ── tools ───────────────────────────────────────────────────────────
  // ── skill cast ──────────────────────────────────────────────────────
  // summon: a swell whose length and brightness foretell the rarity
  summonCharge(tier, dur) {
    if (!this.live) return;
    this.noise({ dur: dur + 0.1, vol: 0.06 + tier * 0.02, type: 'bandpass', f: 300 + tier * 100, f2: 2500 + tier * 900, q: 2, a: dur * 0.7, wet: 0.3 });
    const n = 3 + tier;
    for (let i = 0; i < n; i++) {
      const k = i / n;
      this.tone({ t: dur * (1 - Math.pow(1 - k, 1.8)), f: hz(penta(4 + i + tier) + 12), type: 'triangle', dur: 0.12, vol: 0.025 + k * 0.03, wet: 0.4 });
    }
    if (tier >= 4) this.tone({ f: 55, f2: 110, dur: dur + 0.2, vol: 0.12, a: dur * 0.8, wet: 0.3 });
  }

  // the fake-out pays off: the portal jumps to a higher rarity
  rarityUp(tier) {
    if (!this.live) return;
    this.tone({ f: hz(penta(8 + tier) + 12), dur: 0.5, vol: 0.08, wet: 0.5 });
    this.tone({ t: 0.06, f: hz(penta(10 + tier) + 12), dur: 0.6, vol: 0.07, wet: 0.5 });
    this.noise({ dur: 0.3, vol: 0.1, type: 'highpass', f: 5000, wet: 0.6 });
  }

  // card flips out: slap + rarity chord (more notes the rarer it is)
  cardReveal(tier) {
    if (!this.live) return;
    this.noise({ dur: 0.025, vol: 0.22, type: 'highpass', f: 2200, wet: 0.08 });
    const n = 2 + tier;
    for (let i = 0; i < n; i++) this.tone({ t: 0.02 + i * 0.045, f: hz(penta(3 + i + tier) + 12), dur: 0.5, vol: 0.07, wet: 0.5, pan: (i / n - 0.5) * 0.8 });
    if (tier >= 4) {
      this.tone({ f: 65, f2: 40, dur: 0.6, vol: 0.3, wet: 0.1 });
      this.noise({ t: 0.05, dur: 0.8, vol: 0.06, type: 'highpass', f: 8000, wet: 0.8 });
    }
  }

  cardSlam(tier) {
    if (!this.live) return;
    this.tone({ f: 120, f2: 50, dur: 0.15, vol: 0.25 + tier * 0.03, wet: 0.02 });
    this.noise({ dur: 0.12, vol: 0.18, type: 'lowpass', f: 900, wet: 0.05 });
    this.noise({ t: 0.02, dur: 0.25, vol: 0.05, type: 'bandpass', f: 1800, q: 0.7, wet: 0.2 });
  }

  // ── spell theater ──
  // work-loop beats: each act has its own tactile, ASMR-ish rhythm
  theaterBeat(kind, n) {
    if (!this.live) return;
    if (this.tavern) return this.tavern('tool', { kind, n });
    const pan = Math.random() * 0.6 - 0.1;
    switch (kind) {
      case 'scan': // sonar ping with a long tail
        this.tone({ f: 1180, dur: 0.9, vol: 0.03, wet: 0.75, pan });
        this.noise({ dur: 0.01, vol: 0.04, type: 'bandpass', f: 4000, wet: 0.1, pan });
        break;
      case 'read': // page flip: airy paper swish + a soft landing
        this.noise({ dur: 0.1, vol: 0.08, type: 'bandpass', f: 1800, f2: 5600, q: 0.9, wet: 0.08, pan });
        this.noise({ t: 0.07, dur: 0.05, vol: 0.05, type: 'lowpass', f: 500, wet: 0.03, pan });
        break;
      case 'search': // lens ticks, a ping every few cells
        this.noise({ dur: 0.008, vol: 0.04, type: 'bandpass', f: 5200 * jitter(0.1), q: 3, wet: 0.05, pan });
        if (n % 6 === 0) this.tone({ f: 1600, dur: 0.35, vol: 0.022, wet: 0.6, pan });
        break;
      case 'exec': // keyboard clatter
        for (let i = 0; i < 3; i++) this.noise({ t: i * 0.028 + Math.random() * 0.01, dur: 0.009, vol: 0.05, type: 'bandpass', f: 3600 * jitter(0.15), q: 2.5, wet: 0.03, pan });
        if (n % 8 === 0) this.tone({ f: 70, dur: 0.3, vol: 0.05, wet: 0.1 });
        break;
      case 'forge': // anvil strike: inharmonic metal + hiss + thump
        [1, 2.76, 5.4].forEach((m, i) => this.tone({ f: 430 * m * jitter(0.01), dur: 0.35 / (i + 1), vol: 0.05 - i * 0.015, wet: 0.3, pan }));
        this.noise({ dur: 0.15, vol: 0.04, type: 'highpass', f: 6000, wet: 0.2 });
        this.tone({ f: 110, f2: 60, dur: 0.1, vol: 0.12, wet: 0.02 });
        break;
      case 'summon':
        this.tone({ f: hz(penta(5 + (n % 8)) + 12), dur: 0.6, vol: 0.03, wet: 0.7, pan });
        break;
      case 'rummage': // a rustle in the bag: a short scrape of cloth and a clack of something hard inside
        this.noise({ dur: 0.06, vol: 0.07, type: 'bandpass', f: 2600 * jitter(0.25), f2: 1100, q: 1.2, wet: 0.04, pan });
        if (n % 2) this.noise({ t: 0.02, dur: 0.006, vol: 0.06, type: 'highpass', f: 5500, wet: 0.02, pan });
        if (n % 3 === 0) this.tone({ t: 0.015, f: 140 * jitter(0.1), f2: 90, dur: 0.05, vol: 0.06, wet: 0.02 });
        break;
      default:
        this.tone({ f: 220, f2: 330, dur: 0.15, vol: 0.035, wet: 0.2 });
    }
  }

  // the bag rips open: a zip tearing upward and a thump
  rummageOpen() {
    if (!this.live) return;
    this.noise({ dur: 0.13, vol: 0.12, type: 'bandpass', f: 1200, f2: 7000, q: 2.5, a: 0.002, wet: 0.05 });
    for (let i = 0; i < 6; i++) this.noise({ t: i * 0.02, dur: 0.008, vol: 0.06, type: 'highpass', f: 4000 + i * 600, wet: 0.02 });
    this.tone({ t: 0.12, f: 120, f2: 55, dur: 0.12, vol: 0.22, wet: 0.02 });
  }

  // the kernel refused a move: a short metal clang on a shield
  shield() {
    if (!this.live || !this.gate('shield', 400)) return;
    this.tone({ t: 0, f: 1180, f2: 900, type: 'square', dur: 0.08, vol: 0.05, wet: 0.2 });
    this.tone({ t: 0.01, f: 1760, f2: 1500, type: 'triangle', dur: 0.22, vol: 0.035, wet: 0.35 });
    this.noise({ t: 0, dur: 0.06, vol: 0.08, type: 'highpass', f: 2500, q: 1, wet: 0.15 });
  }

  // STUCK: the same failing call again: two low buzzes that drop, like a gear that will not turn
  stuck() {
    if (!this.live || !this.gate('stuck', 600)) return;
    for (let i = 0; i < 2; i++) {
      this.tone({ t: i * 0.13, f: 140 - i * 30, f2: 90 - i * 25, type: 'square', dur: 0.11, vol: 0.045, wet: 0.05 });
      this.noise({ t: i * 0.13, dur: 0.05, vol: 0.06, type: 'bandpass', f: 700, q: 3, wet: 0.03 });
    }
  }

  // EQUIP: a metal latch snapping shut (thud + clack + crack), then three quick notes climbing
  equipOn() {
    if (!this.live) return;
    this.tone({ f: 130, f2: 48, dur: 0.1, vol: 0.28, wet: 0.02 });
    this.tone({ f: 2400, type: 'square', dur: 0.014, vol: 0.05, wet: 0.05 });
    this.noise({ dur: 0.025, vol: 0.14, type: 'bandpass', f: 3400, q: 2, wet: 0.04 });
    this.noise({ t: 0.03, dur: 0.012, vol: 0.08, type: 'highpass', f: 6000, wet: 0.03 });
    [0, 4, 7].forEach((s, i) => this.note('chip', { t: 0.06 + i * 0.04, semi: 12 + s, dur: 0.07, vol: 0.045 }));
    this.tone({ t: 0.18, f: hz(31), dur: 0.35, vol: 0.025, wet: 0.6 });
  }

  // taken off: the latch opening, a dull clunk going down
  equipOff() {
    if (!this.live) return;
    this.noise({ dur: 0.02, vol: 0.09, type: 'bandpass', f: 1800, q: 2, wet: 0.04 });
    this.tone({ t: 0.01, f: 95, f2: 40, dur: 0.12, vol: 0.18, wet: 0.02 });
    [7, 3].forEach((s, i) => this.note('pluck', { t: 0.05 + i * 0.06, semi: s, vol: 0.035 }));
  }

  // payoff ticks: one per revealed item, climbing the scale (Balatro-style tally)
  theaterTick(kind, i) {
    if (!this.live || !this.gate('tt', 28)) return;
    const f = hz(penta(4 + Math.min(i, 14)) + 12);
    const pan = (Math.random() - 0.5) * 0.5;
    if (kind === 'bad') {
      this.tone({ f: 150, type: 'square', dur: 0.12, vol: 0.05, wet: 0.05 });
      this.tone({ f: 159, type: 'square', dur: 0.12, vol: 0.04, wet: 0.05 });
      return;
    }
    this.tone({ f, type: 'triangle', dur: 0.1, vol: 0.045, wet: 0.3, pan });
    switch (kind) {
      case 'scan':
        this.tone({ f: 500, f2: 950, dur: 0.05, vol: 0.06, wet: 0.1, pan });
        break;
      case 'read':
      case 'exec':
        this.noise({ dur: 0.01, vol: 0.05, type: 'bandpass', f: 4200 * jitter(0.1), q: 3, wet: 0.02, pan });
        break;
      case 'check':
        this.tone({ f: f * 2, dur: 0.18, vol: 0.03, wet: 0.4, pan });
        this.noise({ dur: 0.012, vol: 0.06, type: 'bandpass', f: 3000, q: 2, wet: 0.03, pan });
        break;
      case 'search':
        this.tone({ f: f * 2, dur: 0.3, vol: 0.025, wet: 0.55, pan });
        break;
      case 'forge':
        this.tone({ f: 860 * jitter(0.03), dur: 0.12, vol: 0.03, wet: 0.2, pan });
        break;
      case 'summon':
        this.tone({ f: f * 1.5, dur: 0.5, vol: 0.035, wet: 0.6, pan });
        break;
      case 'rummage': // each tool popping out: a square pop on the climbing note, a thud and a crack under it
        this.tone({ f: f * 2, type: 'square', dur: 0.045, vol: 0.035, wet: 0.1, pan });
        this.tone({ f: 160, f2: 70, dur: 0.05, vol: 0.09, wet: 0.02 });
        this.noise({ dur: 0.012, vol: 0.08, type: 'bandpass', f: 3200 * jitter(0.1), q: 2.5, wet: 0.02, pan });
        break;
      default:
        break;
    }
  }

  // completion stamp: a solid thunk + paper slap (+ a bright chord when it worked)
  stamp(ok) {
    if (!this.live) return;
    this.sub({ f: 70, f2: 36, dur: 0.28, vol: 0.3 });
    this.tone({ f: 115, f2: 52, dur: 0.15, vol: 0.32, wet: 0.03 });
    this.noise({ dur: 0.06, vol: 0.2, type: 'lowpass', f: 800, wet: 0.04 });
    this.noise({ dur: 0.02, vol: 0.1, type: 'highpass', f: 2600, wet: 0.05 });
    if (ok) [0, 4, 7].forEach((s, i) => this.tone({ t: 0.03 + i * 0.03, f: hz(s + 24), type: 'triangle', dur: 0.5, vol: 0.045, wet: 0.5 }));
  }

  // the spell tears (failure)
  glitch() {
    if (!this.live) return;
    for (let i = 0; i < 8; i++) this.tone({ t: i * 0.035, f: 200 + Math.random() * 1800, type: 'square', dur: 0.025, vol: 0.035, wet: 0.05 });
    this.noise({ dur: 0.25, vol: 0.08, type: 'bandpass', f: 900, q: 4, wet: 0.05 });
  }

  // the needle game (CAST CHAIN). A hit climbs the scale with the chain (Peggle), gets a strike, a body and a
  // sub that grow with the chain's step, and coins; PERFECT adds a bright bell and shimmer. A miss is a soft,
  // low knock with one dull coin: it says "not that one" without punishing the ear.
  castHit(grade, chain = 0, stage = 0) {
    if (!this.live) return;
    const pan = (Math.random() - 0.5) * 0.4;
    if (grade === 'miss') {
      this.tone({ f: 210, f2: 150, type: 'triangle', dur: 0.08, vol: 0.05, wet: 0.08 });
      this._clink({ base: 1300 * jitter(0.05), vol: 0.025, decay: 0.07, partials: 2, pan, wet: 0.05 });
      return;
    }
    const perfect = grade === 'perfect';
    const f = hz(penta(5 + Math.min(16, chain)) + 12);
    this.noise({ dur: 0.012, vol: 0.18 + 0.03 * stage, type: 'highpass', f: 3200, wet: 0.03, pan });
    this.tone({ f: 160, f2: 60, dur: 0.12 + 0.03 * stage, vol: 0.2 + 0.04 * stage, wet: 0.03 });
    if (perfect || stage >= 2) this.sub({ f: 72, f2: 36, dur: 0.25 + 0.06 * stage, vol: 0.18 + 0.05 * stage });
    this.tone({ f, type: perfect ? 'sine' : 'triangle', dur: perfect ? 0.7 : 0.35, vol: perfect ? 0.09 : 0.065, wet: 0.5, pan });
    this.tone({ f: f / 2, type: 'triangle', dur: 0.3, vol: 0.04, wet: 0.3 }); // the octave below: weight
    if (perfect) {
      this.tone({ f: f * 2, dur: 0.4, vol: 0.04, wet: 0.55, pan });
      this.noise({ dur: 0.3, vol: 0.08, type: 'highpass', f: 6500, wet: 0.6 });
    }
    this.jangle(2 + stage * 2 + (perfect ? 3 : 0), 0.18 + stage * 0.04, 0.045, 0.01);
  }

  // TAP RUSH: every tap. Layered like a game hit (a sharp strike + a body + a thump, and a sub from the second
  // step), in one of three timbres that never repeat twice in a row (wood, metal, glass); then coins that climb
  // a pentatonic ladder with the rush (one more coin per step), an accent bell at every 15th tap, and a "kyuin"
  // with a bell on a crit. light: the scene played its own hit (the SKILL CAST needle) — coins and pitch only.
  tapHit({ n = 1, stage = 0, crit = false, light = false, voice = 0 } = {}) {
    if (!this.live || !this.gate('tap', 40)) return;
    if (this.tavern) return this.tavern('tap',{n,stage,crit,light,voice});
    const pan = (Math.random() - 0.5) * 0.6;
    const W = 0.55 + stage * 0.12 + (crit ? 0.4 : 0);
    if (!light) {
      this.noise({ dur: 0.012, vol: 0.16 * W, type: 'highpass', f: 3200 + Math.random() * 1500, wet: 0.02, pan });
      if (voice === 0) this.noise({ dur: 0.06 + 0.04 * W, vol: 0.22 * W, type: 'bandpass', f: 900 + 200 * stage, q: 1.4, wet: 0.05, pan }); // wood
      else if (voice === 1) [1, 2.76].forEach((m, i) => this.tone({ f: 420 * m * jitter(0.02), dur: 0.12 + 0.05 * W, vol: (0.05 - i * 0.02) * W, wet: 0.25, pan })); // metal
      else this.tone({ f: 1760 * jitter(0.03), f2: 1320, dur: 0.12, vol: 0.05 * W, wet: 0.4, pan }); // glass
      this.tone({ f: 150, f2: 55, dur: 0.09 + 0.03 * stage, vol: 0.2 * W, wet: 0.02 });
      if (stage >= 2 || crit) this.sub({ f: 70, f2: 34, dur: 0.22 + 0.05 * stage, vol: 0.14 + 0.05 * stage + (crit ? 0.12 : 0) });
    }
    const step = (n - 1) % 15;
    this.tone({ t: 0.005, f: hz(penta(7 + step) + 12), type: 'triangle', dur: 0.16, vol: 0.05, wet: 0.35, pan });
    const coins = 1 + stage + (crit ? 4 : 0);
    for (let i = 0; i < coins; i++) this._clink({ t: 0.008 + i * 0.022 + Math.random() * 0.01, base: 2100 + Math.random() * 1400 + step * 60, vol: 0.035, decay: 0.12 + Math.random() * 0.1, partials: 3, pan: pan + (Math.random() - 0.5) * 0.4 });
    if (step === 14) this.bell({ t: 0.03, f: hz(penta(17) + 12), vol: 0.05, dur: 0.9 });
    if (crit) {
      this.kyuin({ t: 0.02, vol: 0.05, high: 1.1 });
      this.bell({ t: 0.05, f: hz(penta(15) + 12), vol: 0.06, dur: 1.0 });
    }
  }

  // a GRAND CAST stage: the spell's next level lands with an impact and a sub, a soft chord in C (the key of the
  // background, castDrone; it does not climb with the stage) that gets one more note per stage, and from stage 4
  // a peal of bells (celebrate() adds its own fanfare of that level on top)
  grandStage(stage = 1) {
    if (!this.live) return;
    this.impact({ power: Math.min(1, 0.4 + stage * 0.08) });
    this.sub({ f: 60, f2: 30, dur: 0.6 + Math.min(6, stage) * 0.06, vol: Math.min(0.4, 0.22 + stage * 0.03) });
    [0, 4, 7, 12, 14, 16, 19].slice(0, Math.min(7, 2 + stage)).forEach((s, i) => this.tone({ t: 0.04 + i * 0.03, f: hz(s), dur: 1.2, vol: 0.032, wet: 0.7 }));
    if (stage >= 4) this.bellTower({ t: 0.1, n: Math.min(8, stage), vol: 0.04 });
    if (stage >= 6) this.crash({ t: 0.05, vol: 0.1 });
  }

  // the spell released (its tool's result came): a huge impact, a crash, a long jangle and hopper of coins sized
  // by the stage it reached, bells, and the tally ticking up
  grandRelease(stage = 1) {
    if (!this.live) return;
    this.impact({ power: Math.min(1.4, 0.7 + stage * 0.1) });
    this.crash({ t: 0.04, vol: 0.11 });
    this.jangle(Math.min(60, 18 + stage * 6), 0.6 + stage * 0.08, 0.055, 0.05);
    this.hopper({ t: 0.15, dur: Math.min(2.4, 0.6 + stage * 0.22), rate: 20, vol: 0.035 });
    this.bellTower({ t: 0.2, n: Math.min(9, 3 + stage), vol: 0.045 });
    this.tally(Math.min(16, 6 + stage), 0.5 + stage * 0.06, 0.2);
  }

  // the GRAND CAST background: a quiet ambient chord under a growing spell (_pad). level = its stage (0 stops it).
  // A long tool can run for minutes, so it never changes with the stage (no pitch, no level, no swell): an open
  // C chord (C3 G3 D4 E4 G4) whose voices fade in and out on their own slow cycles (10 to 33 s), dark, with a
  // band of soft noise like wind and a long reverb
  castDrone(level = 0) {
    if (!this.live || this.muted) level = 0;
    const D = this.drone;
    if (!level) {
      if (!D) return;
      const t0 = this.ctx.currentTime;
      D.g.gain.cancelScheduledValues(t0);
      D.g.gain.setTargetAtTime(0.0001, t0, 0.3);
      D.stopAll(t0 + 1.5);
      this.drone = null;
      return;
    }
    if (!D) {
      this.drone = this._pad(
        [
          [-12, 'sine', 0.3, 0.03],
          [-5, 'sine', 0.24, 0.047],
          [2, 'sine', 0.16, 0.061],
          [4, 'sine', 0.14, 0.079],
          [7, 'sine', 0.1, 0.097],
        ],
        { vol: 0.016, cutoff: 750, rate: 0.05, depth: 0.15, wet: 0.8, air: 0.5 },
      );
    }
    this.drone.level = level;
  }

  // a finished card fires its spell (arena castSpell): a rising whoosh and a climbing arpeggio, longer and
  // fuller with the GRAND CAST stage it reached (p); from p 3 a low swell under it. The landing is spellRelease.
  spellFire(p = 0) {
    if (!this.live) return;
    const q = Math.min(8, p);
    this.noise({ dur: 0.3 + q * 0.05, vol: 0.07 + q * 0.01, type: 'bandpass', f: 400, f2: 4000 + q * 400, q: 1.5, wet: 0.4 });
    const notes = 3 + Math.min(5, q);
    for (let i = 0; i < notes; i++) this.tone({ t: i * 0.045, f: hz(penta(7 + i * 2) + 12), dur: 0.35 + q * 0.04, vol: 0.035, wet: 0.6, pan: (i % 2 ? 0.3 : -0.3) });
    if (q >= 3) this.sub({ f: 70, f2: 35, dur: 0.35 + q * 0.05, vol: 0.1 + q * 0.015 });
  }

  // success: whoosh + rarity chord + coins sized by the output
  spellRelease(tier, size) {
    if (!this.live) return;
    this.noise({ dur: 0.35, vol: 0.16, type: 'bandpass', f: 500, f2: 5000, q: 1.2, wet: 0.3 });
    for (let i = 0; i < 2 + Math.min(2, tier); i++) this.tone({ t: 0.04 + i * 0.03, f: hz(penta(5 + tier + i * 2) + 12), dur: 0.7, vol: 0.06, wet: 0.6 });
    this.tone({ f: 90, f2: 40, dur: 0.25, vol: 0.2, wet: 0.05 });
    this.jangle(Math.round(4 + size * 18), 0.4 + size * 0.4, 0.045, 0.08);
  }

  // failure: glitchy descending buzz, then the card crumbles
  fizzle() {
    if (!this.live) return;
    for (let i = 0; i < 6; i++) this.tone({ t: i * 0.05, f: 420 / (1 + i * 0.35), type: 'square', dur: 0.06, vol: 0.04, wet: 0.1 });
    this.noise({ dur: 0.3, vol: 0.12, type: 'bandpass', f: 1200, f2: 300, q: 3, wet: 0.1 });
    for (let i = 0; i < 6; i++) this.noise({ t: 0.35 + Math.random() * 0.2, dur: 0.03, vol: 0.12, type: 'bandpass', f: 500 + Math.random() * 1500, q: 2, wet: 0.1 });
    this.tone({ t: 0.35, f: 90, f2: 45, dur: 0.3, vol: 0.2, wet: 0.05 });
  }

  chain(n) {
    if (!this.live) return;
    const s = Math.min(8, n);
    this.tone({ f: hz(penta(5 + s) + 12), type: 'square', dur: 0.08, vol: 0.035, wet: 0.2 });
    this.tone({ t: 0.06, f: hz(penta(7 + s) + 12), type: 'square', dur: 0.12, vol: 0.035, wet: 0.3 });
  }

  castDone(ok) {
    if (ok) {
      this.tone({ f: 620, f2: 1240, dur: 0.07, vol: 0.12, wet: 0.15 });
      this.tone({ t: 0.06, f: hz(penta(14) + 12), dur: 0.4, vol: 0.07, wet: 0.5 });
    } else {
      this.tone({ f: 120, type: 'sawtooth', dur: 0.3, vol: 0.08, wet: 0.1 });
      this.tone({ f: 127, type: 'sawtooth', dur: 0.3, vol: 0.06, wet: 0.1 });
      this.noise({ dur: 0.18, vol: 0.2, type: 'lowpass', f: 320, wet: 0.05 });
    }
  }

  // ── workflow ────────────────────────────────────────────────────────
  nodeRun() {
    if (!this.live || !this.gate('nr', 60)) return;
    this.tone({ f: 1320, type: 'triangle', dur: 0.05, vol: 0.035, wet: 0.2 });
  }

  nodeDone(i) {
    const f = hz(penta(5 + i) + 12);
    this.tone({ f, dur: 0.32, vol: 0.12, wet: 0.35 });
    this.tone({ f: f * 4, type: 'triangle', dur: 0.06, vol: 0.03, wet: 0.2 });
  }

  fanfare() {
    [0, 2, 4, 5, 7].forEach((s, i) => this.tone({ t: i * 0.075, f: hz(penta(7 + s) + 12), type: 'triangle', dur: 0.3, vol: 0.09, wet: 0.4 }));
    [0, 2, 4].forEach((s) => this.tone({ t: 0.4, f: hz(penta(14 + s) + 12), dur: 1.1, vol: 0.07, wet: 0.6 }));
    this.tone({ t: 0.4, f: 131, dur: 0.8, vol: 0.18, wet: 0.2 });
  }

  // ── party mode (orchestrator): war room → raid field → judgement → merge titan ──
  // The party arena tells one story, so its sounds share one vocabulary: paper and wood at the
  // war table, soft rhythmic hits while heroes work (each lane has its own pentatonic note, so
  // several workers make a little melody instead of noise), and coins that jangle whenever a
  // monster drops loot. Ambient layers stay quiet and rate-limited; big moments are reserved for
  // real results (a task done, a phase cleared, the merge).

  // the war room opens: a low drum on the table, parchment unrolling, a soft open chord
  warRoom() {
    if (!this.live) return;
    this.sub({ f: 66, f2: 38, dur: 0.5, vol: 0.26 });
    this.noise({ dur: 0.08, vol: 0.18, type: 'lowpass', f: 700, wet: 0.2 });
    this.noise({ t: 0.06, dur: 0.45, vol: 0.06, type: 'bandpass', f: 900, f2: 3200, q: 0.9, a: 0.2, wet: 0.3 });
    [0, 7, 12, 16].forEach((s, i) => this.tone({ t: 0.12 + i * 0.07, f: hz(s), type: 'triangle', dur: 1.1, vol: 0.026, wet: 0.6 }));
  }

  // a quill scratching parchment (ASMR texture while the plan is written)
  quill() {
    if (!this.live || !this.gate('quill', 70)) return;
    const pan = Math.random() * 0.6 - 0.3;
    this.noise({ dur: 0.018 + Math.random() * 0.02, vol: 0.022, type: 'highpass', f: 4200 + Math.random() * 2500, wet: 0.05, pan });
    if (Math.random() < 0.4) this.noise({ t: 0.02, dur: 0.012, vol: 0.016, type: 'bandpass', f: 2600, q: 2, wet: 0.05, pan });
  }

  // a candle wick crackles now and then
  crackle() {
    if (!this.live || !this.gate('crackle', 300)) return;
    const pan = Math.random() < 0.5 ? -0.6 : 0.6;
    for (let i = 0; i < 2 + Math.floor(Math.random() * 2); i++) this.noise({ t: i * (0.02 + Math.random() * 0.04), dur: 0.006, vol: 0.03, type: 'bandpass', f: 1800 + Math.random() * 2400, q: 1.5, wet: 0.2, pan });
  }

  // a task card dealt onto the table: flick, slap on the wood, and a pluck that climbs per card
  cardDeal(i = 0) {
    if (this.tavern) return this.tavern('card',i);
    if (!this.live) return;
    const pan = Math.random() * 0.8 - 0.4;
    this.noise({ dur: 0.03, vol: 0.1, type: 'bandpass', f: 3400, f2: 1600, q: 1.2, wet: 0.05, pan });
    this.noise({ t: 0.05, dur: 0.05, vol: 0.14, type: 'lowpass', f: 900, wet: 0.08, pan });
    this.tone({ t: 0.05, f: 170, f2: 95, dur: 0.07, vol: 0.12, wet: 0.03 });
    this.tone({ t: 0.06, f: hz(penta(5 + i) + 12), type: 'triangle', dur: 0.32, vol: 0.04, wet: 0.45, pan });
  }

  // the party marches in: footsteps in a quick rhythm, then a short roll
  march(n = 4) {
    if (!this.live) return;
    const steps = Math.min(10, 4 + n * 2);
    for (let i = 0; i < steps; i++) {
      const t = i * 0.11;
      this.noise({ t, dur: 0.05, vol: 0.12, type: 'lowpass', f: 420, wet: 0.06, pan: i % 2 ? 0.3 : -0.3 });
      this.tone({ t, f: 120, f2: 70, dur: 0.06, vol: 0.1, wet: 0 });
    }
    this.drumroll({ t: steps * 0.11 - 0.3, dur: 0.4, vol: 0.06 });
  }

  // RAID START: a horn stab over a hit
  raidHorn() {
    if (!this.live) return;
    this.impact({ power: 0.6 });
    this.brass({ notes: [0, 7, 12], dur: 0.55, vol: 0.05, base: 0 });
    this.brass({ t: 0.18, notes: [4, 7, 16], dur: 0.7, vol: 0.05, base: 0 });
    this.crash({ t: 0.02, vol: 0.06, dur: 1.0 });
  }

  // a hero's auto-attack connects: short and soft; each lane rings its own pentatonic note
  heroHit(lane = 0) {
    if (!this.live || !this.gate('hh', 55) || !this.gate(`hh${lane % 8}`, 160)) return;
    const pan = 0.25 + Math.random() * 0.3;
    this.noise({ dur: 0.01, vol: 0.07, type: 'bandpass', f: 2600 + Math.random() * 1200, q: 1.3, wet: 0.03, pan });
    this.noise({ dur: 0.05, vol: 0.06, type: 'lowpass', f: 900, f2: 200, wet: 0.04, pan });
    this.tone({ t: 0.004, f: hz(penta(5 + (lane % 6) * 2) + 12), type: 'triangle', dur: 0.09, vol: 0.016, wet: 0.3, pan });
  }

  // a hero uses a skill (a real tool call): a whoosh, then a chime as bright as the tool's rarity
  heroSkill(tier = 0) {
    if (!this.live || !this.gate('hs', 70)) return;
    this.noise({ dur: 0.2, vol: 0.1, type: 'bandpass', f: 600, f2: 4200, q: 1.3, wet: 0.2 });
    for (let i = 0; i < 2 + Math.min(2, tier >> 1); i++) this.tone({ t: 0.05 + i * 0.035, f: hz(penta(6 + tier + i * 2) + 12), type: i ? 'sine' : 'triangle', dur: 0.32, vol: 0.035, wet: 0.5 });
  }

  // a monster drops: crunch, a chime that climbs with each defeat, and the loot jangling out
  monsterDown(n = 0) {
    if (!this.live) return;
    this.noise({ dur: 0.4, vol: 0.22, type: 'lowpass', f: 2200, f2: 120, wet: 0.2 });
    this.tone({ f: 88, f2: 38, dur: 0.35, vol: 0.28, wet: 0.05 });
    this.noise({ dur: 0.012, vol: 0.18, type: 'highpass', f: 3500, wet: 0.05 });
    const f = hz(penta(7 + (n % 8)) + 12);
    this.tone({ t: 0.08, f, dur: 0.6, vol: 0.06, wet: 0.5 });
    this.tone({ t: 0.08, f: f * 2.01, dur: 0.3, vol: 0.02, wet: 0.5 });
    // a pouch of coins spilling: a soft thud, then the jangle
    this.noise({ t: 0.1, dur: 0.06, vol: 0.08, type: 'lowpass', f: 500, wet: 0.05 });
    this.jangle(16, 0.5, 0.05, 0.12);
  }

  // a hero is knocked down (a failed attempt)
  heroKO() {
    if (!this.live) return;
    this.tone({ f: 330, f2: 104, type: 'triangle', dur: 0.4, vol: 0.07, wet: 0.2 });
    this.tone({ t: 0.04, f: 247, f2: 82, type: 'square', dur: 0.32, vol: 0.025, wet: 0.1 });
    this.sub({ t: 0.32, f: 70, f2: 34, dur: 0.3, vol: 0.28 });
    this.noise({ t: 0.32, dur: 0.12, vol: 0.14, type: 'lowpass', f: 600, wet: 0.1 });
  }

  // a fresh hero runs in (retry)
  heroArrive() {
    if (!this.live) return;
    for (let i = 0; i < 4; i++) this.noise({ t: i * 0.08, dur: 0.04, vol: 0.09, type: 'lowpass', f: 520, wet: 0.05, pan: i % 2 ? 0.25 : -0.25 });
    [0, 4, 7].forEach((s, i) => this.tone({ t: 0.3 + i * 0.05, f: hz(s + 24), type: 'triangle', dur: 0.25, vol: 0.04, wet: 0.4 }));
  }

  // a lane unlocks (its dependencies are done): chains fall, a shimmer
  unlock() {
    if (!this.live || !this.gate('unlock', 120)) return;
    [740, 1180, 1560].forEach((f, i) => this.tone({ t: i * 0.03, f: f * jitter(0.02), type: i ? 'sine' : 'square', dur: 0.12 + i * 0.05, vol: 0.03, wet: 0.3 }));
    this.noise({ dur: 0.05, vol: 0.12, type: 'highpass', f: 3000, wet: 0.1 });
    for (let i = 0; i < 4; i++) this.tone({ t: 0.08 + i * 0.04, f: hz(penta(12 + i) + 12), dur: 0.3, vol: 0.022, wet: 0.6 });
  }

  // a lane is chained up (blocked by a failed dependency)
  chainLock() {
    if (!this.live || !this.gate('chain', 120)) return;
    for (let i = 0; i < 3; i++) this.tone({ t: i * 0.06, f: 520 - i * 90, type: 'square', dur: 0.05, vol: 0.03, wet: 0.15 });
    this.noise({ t: 0.18, dur: 0.08, vol: 0.12, type: 'lowpass', f: 800, wet: 0.1 });
  }

  // the judge takes the bench: two gavel knocks and a bell
  judgeAppear() {
    if (!this.live) return;
    for (let i = 0; i < 2; i++) {
      this.noise({ t: i * 0.16, dur: 0.05, vol: 0.2, type: 'bandpass', f: 900, q: 1.6, wet: 0.2 });
      this.tone({ t: i * 0.16, f: 230, f2: 170, dur: 0.08, vol: 0.14, wet: 0.1 });
    }
    this.bell({ t: 0.36, f: hz(19), vol: 0.04, dur: 1.4 });
  }

  // the merge titan rises out of the ground
  titanRise() {
    if (!this.live) return;
    this.noise({ dur: 1.3, vol: 0.2, type: 'lowpass', f: 90, f2: 260, q: 2, a: 0.4, wet: 0.3 });
    this.noise({ t: 0.1, dur: 1.0, vol: 0.06, type: 'bandpass', f: 320, f2: 520, q: 3, a: 0.3, wet: 0.3 });
    this.sub({ f: 48, f2: 30, dur: 1.4, vol: 0.32 });
    this.tone({ t: 0.5, f: hz(-17), type: 'sawtooth', dur: 0.9, vol: 0.035, wet: 0.4 });
  }

  // the titan roars (denied / conflict / blocked)
  titanRoar() {
    if (!this.live) return;
    if (this.ctx) {
      const ctx = this.ctx;
      const t0 = ctx.currentTime;
      const flt = ctx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.Q.value = 3;
      flt.frequency.setValueAtTime(300, t0);
      flt.frequency.exponentialRampToValueAtTime(1400, t0 + 0.35);
      flt.frequency.exponentialRampToValueAtTime(260, t0 + 1.0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.06, t0 + 0.08);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.05);
      flt.connect(g);
      this._route(g, 0.35, 0);
      for (const [f, d] of [[72, -14], [74, 9], [109, 0]]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.setValueAtTime(f, t0);
        o.frequency.exponentialRampToValueAtTime(f * 0.8, t0 + 1.0);
        o.detune.value = d;
        o.connect(flt);
        o.start(t0);
        o.stop(t0 + 1.1);
        this.track(o);
      }
    }
    this.noise({ dur: 0.9, vol: 0.12, type: 'bandpass', f: 380, f2: 180, q: 2, a: 0.08, wet: 0.3 });
    this.sub({ f: 60, f2: 32, dur: 0.8, vol: 0.3 });
  }

  // the titan shatters (merged): impact, glass and stone, a fanfare and a hopper of coins
  titanShatter() {
    if (!this.live) return;
    this.impact({ power: 1.2 });
    this.crash({ vol: 0.1, dur: 1.4 });
    for (let i = 0; i < 14; i++) this.tone({ t: Math.random() * 0.35, f: 2800 + Math.random() * 4200, dur: 0.08 + Math.random() * 0.2, vol: 0.02, wet: 0.4, pan: Math.random() * 1.6 - 0.8 });
    for (let i = 0; i < 6; i++) this.noise({ t: 0.05 + Math.random() * 0.4, dur: 0.06, vol: 0.12, type: 'lowpass', f: 500 + Math.random() * 600, wet: 0.2 });
    this.brass({ t: 0.25, notes: [0, 4, 7], dur: 0.35, vol: 0.05 });
    this.brass({ t: 0.6, notes: [5, 9, 12], dur: 0.35, vol: 0.05 });
    this.brass({ t: 0.95, notes: [7, 12, 16], dur: 0.9, vol: 0.055 });
    this.jangle(30, 1.1, 0.055, 0.3);
    this.hopper({ t: 0.4, dur: 1.2, rate: 18, vol: 0.032 });
  }

  // a hero ranks up in the stats (B → A): glitter and a rising bell
  rankSparkle(i = 0) {
    if (!this.live) return;
    this.sparkle({ vol: 0.028 });
    this.bell({ t: 0.05, f: hz(penta(12 + (i % 5)) + 12), vol: 0.04, dur: 1.0 });
  }

  purchase() {
    this.tone({ f: 1318, type: 'triangle', dur: 0.08, vol: 0.08, wet: 0.2 });
    this.tone({ t: 0.07, f: 1760, type: 'triangle', dur: 0.25, vol: 0.08, wet: 0.4 });
    this.noise({ t: 0.05, dur: 0.15, vol: 0.12, type: 'highpass', f: 5500, wet: 0.3 });
  }

  clear(rank) {
    if (this.tavern) return this.tavern('clear',rank);
    this.fanfare();
    if (rank === 'S') this.tone({ t: 0.6, f: hz(36), dur: 1.5, vol: 0.05, wet: 0.8 });
  }

  fail() {
    if (this.tavern) return this.tavern('error');
    [7, 4, 0].forEach((s, i) => this.tone({ t: i * 0.12, f: hz(s), type: 'triangle', dur: 0.3, vol: 0.08, wet: 0.3 }));
  }

  tick() {
    if (this.tavern) return this.tavern('tick');
    if (!this.gate('ui', 25)) return;
    this.tone({ f: 2100, dur: 0.02, vol: 0.03, wet: 0.05 });
  }

  // ── waiting for the AI ──
  // These are in the middle of the range on purpose: a phone speaker drops the low hum and the tiny clicks,
  // so a long wait sounded silent on an iPhone.
  // no event for a few seconds: a soft wooden tick-tock, and every 4th one a quiet note that climbs
  waitTick(n = 0) {
    if (!this.live || !this.gate('wait', 400)) return;
    if (this.tavern) return this.tavern('sand', n);
    const pan = n % 2 ? 0.25 : -0.25;
    this.tone({ f: n % 2 ? 1180 : 1480, type: 'triangle', dur: 0.05, vol: 0.045, wet: 0.12, pan });
    this.noise({ dur: 0.012, vol: 0.035, type: 'bandpass', f: 2600, q: 4, wet: 0.05, pan });
    if (n % 4 === 3) this.shepard({ step: n, t: 0.06, dur: 0.5, vol: 0.026, type: 'sine', pan: -pan });
  }

  // a thinking block whose text never comes: a soft ping that climbs its own endless ladder
  thinkPulse(n = 0) {
    if (!this.live || !this.gate('thinkPulse', 400)) return;
    this.shepard({ step: n * 2, dur: 0.7, vol: 0.034, type: 'sine', pan: Math.sin(n) * 0.5 });
    this.tone({ t: 0.02, f: hz(penta(9 + (n % 5)) + 12), dur: 0.4, vol: 0.018, wet: 0.7 });
  }

  // a tool that keeps running: a clock tick every couple of seconds (a lower tock every 4th)
  castPulse(n = 0) {
    if (!this.live || !this.gate('castPulse', 400)) return;
    const low = n % 4 === 0;
    this.tone({ f: low ? 660 : 990, type: 'triangle', dur: 0.06, vol: low ? 0.05 : 0.04, wet: 0.15 });
    this.noise({ dur: 0.01, vol: 0.04, type: 'bandpass', f: 3200, q: 3, wet: 0.05 });
  }

}
