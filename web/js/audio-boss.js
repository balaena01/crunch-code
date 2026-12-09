// Dedicated heavyweight WebAudio boss synthesizer (shared by Swarm ARENA & RAID ARENA).
// Uses native WebAudio nodes directly (WaveShaper distortion, FM modulation, sweeping BiquadFilters,
// stereo panning, and a 55ms vacuum suction bus duck before the colossal detonation) so explosions
// punch hard in the 90-250 Hz chest band even on laptop/PC speakers without high chime/coin bleed.
// All voices register through sfx.track() / sfx.overBudget() and exit through sfx.master's limiter.

function makeSoftCurve(k) {
  const n = 1024;
  const curve = new Float32Array(n);
  const norm = Math.tanh(k) || 1;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / norm;
  }
  return curve;
}

function makeHardClipCurve(k) {
  const n = 1024;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    // asymmetric drive adds even + odd harmonics for brutal metallic crunch
    const v = x * k + 0.14 * x * x * k;
    curve[i] = Math.max(-1, Math.min(1, v));
  }
  return curve;
}

const CURVES = {
  soft4: makeSoftCurve(4),
  soft6: makeSoftCurve(6),
  hard7: makeHardClipCurve(7),
  hard10: makeHardClipCurve(10),
};

export class BossSfx {
  constructor(sfx) {
    this.sfx = sfx;
    this.stats = { waveshapers: 0, fmNodes: 0, ducks: 0 };
  }

  get live() {
    return !!(this.sfx && this.sfx.live && this.sfx.ctx && this.sfx.master);
  }

  // Wake a napping context and record activity
  _touch() {
    const s = this.sfx;
    s.lastSoundAt = performance.now();
    if (s.nap === 'asleep') s.wake();
  }

  _shaper(ctx, curveKey) {
    const ws = ctx.createWaveShaper();
    ws.curve = CURVES[curveKey] || CURVES.soft6;
    ws.oversample = '2x';
    this.stats.waveshapers++;
    return ws;
  }

  // Connect directly to sfx.master (still protected by lowshelf -> presence -> glue -> limiter),
  // optionally panning & sending to the dark room reverb. Bypassing sfx.bus lets coreBlast duck sfx.bus cleanly.
  _out(node, { wet = 0, pan = 0, directMaster = false } = {}) {
    const s = this.sfx;
    const ctx = s.ctx;
    this._touch();
    let tail = node;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      tail.connect(p);
      tail = p;
    }
    tail.connect(directMaster ? s.master : s.bus);
    if (wet > 0 && s.verb) {
      const send = ctx.createGain();
      send.gain.value = wet;
      tail.connect(send).connect(s.verb);
    }
  }

  // Helper: FM voice (modulator -> modGain -> carrier.frequency -> shaper -> filter -> amp)
  _fm({ t0, dur, carF, carF2, modF, modF2, modDepth, modDepth2 = 20, vol, curve = 'soft4', filterType = 'lowpass', filterF = 2400, filterF2 = 0, q = 1, a = 0.006, wet = 0.2, pan = 0, directMaster = false }) {
    const s = this.sfx;
    const ctx = s.ctx;
    if (s.overBudget(vol)) return;
    const car = ctx.createOscillator();
    car.type = 'sine';
    car.frequency.setValueAtTime(Math.max(20, carF), t0);
    if (carF2) car.frequency.exponentialRampToValueAtTime(Math.max(20, carF2), t0 + dur);
    const mod = ctx.createOscillator();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(Math.max(20, modF), t0);
    if (modF2) mod.frequency.exponentialRampToValueAtTime(Math.max(20, modF2), t0 + dur);
    const mg = ctx.createGain();
    mg.gain.setValueAtTime(Math.max(1, modDepth), t0);
    mg.gain.exponentialRampToValueAtTime(Math.max(1, modDepth2), t0 + dur);
    mod.connect(mg).connect(car.frequency);
    this.stats.fmNodes++;

    let chain = car;
    if (curve) {
      const ws = this._shaper(ctx, curve);
      chain.connect(ws);
      chain = ws;
    }
    if (filterF) {
      const flt = ctx.createBiquadFilter();
      flt.type = filterType;
      flt.frequency.setValueAtTime(Math.max(30, filterF), t0);
      if (filterF2) flt.frequency.exponentialRampToValueAtTime(Math.max(30, filterF2), t0 + dur);
      flt.Q.value = q;
      chain.connect(flt);
      chain = flt;
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    chain.connect(g);
    this._out(g, { wet, pan, directMaster });

    car.start(t0);
    mod.start(t0);
    car.stop(t0 + dur + 0.04);
    mod.stop(t0 + dur + 0.04);
    s.track(car);
    s.track(mod);
  }

  // Helper: distorted noise blast with sweeping filter
  _noiseBlast({ t0, dur, vol, curve = 'hard7', filterType = 'lowpass', f = 1800, f2 = 140, q = 1, a = 0.004, wet = 0.2, pan = 0, directMaster = false }) {
    const s = this.sfx;
    const ctx = s.ctx;
    if (!s.noiseBuf || s.overBudget(vol)) return;
    const src = ctx.createBufferSource();
    src.buffer = s.noiseBuf;
    const pre = ctx.createGain();
    pre.gain.value = 1.35;
    const ws = this._shaper(ctx, curve);
    const flt = ctx.createBiquadFilter();
    flt.type = filterType;
    flt.frequency.setValueAtTime(Math.max(30, f), t0);
    if (f2) flt.frequency.exponentialRampToValueAtTime(Math.max(30, f2), t0 + dur);
    flt.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(pre).connect(ws).connect(flt).connect(g);
    this._out(g, { wet, pan, directMaster });
    src.start(t0, Math.random() * 0.8);
    src.stop(t0 + dur + 0.04);
    s.track(src);
  }

  // Helper: distorted mid-low punch oscillator (90-250 Hz chest harmonics audible on PC speakers)
  _punch({ t0, dur, f, f2, type = 'triangle', vol, curve = 'soft6', lp = 480, lp2 = 110, a = 0.003, wet = 0.1, pan = 0, directMaster = false }) {
    const s = this.sfx;
    const ctx = s.ctx;
    if (s.overBudget(vol)) return;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(Math.max(20, f), t0);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t0 + dur);
    const ws = this._shaper(ctx, curve);
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(Math.max(40, lp), t0);
    if (lp2) flt.frequency.exponentialRampToValueAtTime(Math.max(40, lp2), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(ws).connect(flt).connect(g);
    this._out(g, { wet, pan, directMaster });
    o.start(t0);
    o.stop(t0 + dur + 0.04);
    s.track(o);
  }

  // ── 1. WARNING // FINAL CORE / TITAN: heavy metallic FM klaxon + opening suction riser ──
  bossWarn() {
    if (!this.live) return;
    const t0 = this.sfx.ctx.currentTime;
    // Two dark metallic alarm blasts
    [0, 0.21].forEach((dt, i) => {
      this._fm({ t0: t0 + dt, dur: 0.17, carF: 310, carF2: 230, modF: 465, modF2: 345, modDepth: 260, modDepth2: 60, vol: 0.14, curve: 'soft4', filterType: 'bandpass', filterF: 880, q: 1.4, wet: 0.26, pan: i ? 0.28 : -0.28 });
    });
    // Opening-filter suction riser + dark sub swell
    this._noiseBlast({ t0, dur: 0.56, vol: 0.12, curve: 'soft4', filterType: 'lowpass', f: 160, f2: 2600, q: 3.0, a: 0.44, wet: 0.28 });
    this._punch({ t0, dur: 0.56, f: 58, f2: 125, type: 'sawtooth', vol: 0.11, curve: 'soft4', lp: 260, lp2: 620, a: 0.42, wet: 0.15 });
  }

  // ── 2. BOSS LANDING: distorted 160->36Hz punch + floor rumble + metallic resonance ──
  bossLand() {
    if (!this.live) return;
    const t0 = this.sfx.ctx.currentTime;
    this._punch({ t0, dur: 0.42, f: 160, f2: 36, type: 'triangle', vol: 0.34, curve: 'soft6', lp: 460, lp2: 110, wet: 0.14 });
    this._noiseBlast({ t0, dur: 0.3, vol: 0.24, curve: 'soft4', filterType: 'lowpass', f: 620, f2: 85, q: 0.9, wet: 0.18 });
    this._fm({ t0, dur: 0.26, carF: 215, carF2: 96, modF: 342, modF2: 150, modDepth: 290, modDepth2: 30, vol: 0.13, curve: 'soft6', filterType: 'lowpass', filterF: 1400, filterF2: 280, wet: 0.26 });
  }

  // ── 3. FINAL BURST!!: FM metallic roar + detuned sawtooth beam body + WaveShaper mid-low push ──
  finalBurst() {
    if (!this.live) return;
    const s = this.sfx;
    const ctx = s.ctx;
    const t0 = ctx.currentTime;
    // FM metallic cannon roar
    this._fm({ t0, dur: 0.46, carF: 440, carF2: 118, modF: 710, modF2: 192, modDepth: 620, modDepth2: 85, vol: 0.19, curve: 'soft6', filterType: 'lowpass', filterF: 3600, filterF2: 420, wet: 0.28, directMaster: true });
    // Detuned sawtooth beam body through WaveShaper & sweeping resonant filter
    if (!s.overBudget(0.16)) {
      const ws = this._shaper(ctx, 'soft6');
      const flt = ctx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(2900, t0);
      flt.frequency.exponentialRampToValueAtTime(340, t0 + 0.52);
      flt.Q.value = 2.4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.18, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.54);
      ws.connect(flt).connect(g);
      this._out(g, { wet: 0.24, directMaster: true });
      [-15, 15].forEach((cents) => {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.setValueAtTime(132, t0);
        o.frequency.exponentialRampToValueAtTime(68, t0 + 0.52);
        o.detune.value = cents;
        o.connect(ws);
        o.start(t0);
        o.stop(t0 + 0.58);
        s.track(o);
      });
    }
    // Mid-low chest push + high-pressure plasma jet
    this._punch({ t0, dur: 0.48, f: 175, f2: 48, type: 'triangle', vol: 0.28, curve: 'soft6', lp: 540, lp2: 140, wet: 0.12, directMaster: true });
    this._noiseBlast({ t0, dur: 0.4, vol: 0.2, curve: 'hard7', filterType: 'bandpass', f: 650, f2: 3200, q: 1.1, wet: 0.25, directMaster: true });
  }

  // ── 4. 1-SECOND CHAINED EXPLOSIONS (bossBoom): zero chimes — hard-clip blast + 180->40Hz punch + metal rip ──
  bossBoom(idx = 0, prog = 0) {
    if (!this.live || !this.sfx.gate('bossBoom', 55)) return;
    const t0 = this.sfx.ctx.currentTime;
    const p = Math.max(0, Math.min(1, prog));
    const scale = 0.78 + p * 0.42;
    const pan = (idx % 2 ? 1 : -1) * (0.28 + (idx % 3) * 0.2);
    // Hard-clipped noise explosion crackle
    this._noiseBlast({ t0, dur: 0.22 + p * 0.12, vol: 0.22 * scale, curve: p > 0.5 ? 'hard10' : 'hard7', filterType: 'lowpass', f: 1900 + p * 1200, f2: 130, q: 1.0, wet: 0.22, pan });
    // Steep distorted mid-low punch (180 -> 40 Hz)
    this._punch({ t0, dur: 0.18 + p * 0.08, f: 185 - p * 20, f2: 40, type: 'triangle', vol: 0.28 * scale, curve: 'soft6', lp: 520, lp2: 120, wet: 0.08, pan });
    // Metallic hull tearing FM burst (no high chime!)
    const fBase = 360 + (idx % 4) * 42;
    this._fm({ t0, dur: 0.13 + p * 0.05, carF: fBase, carF2: 95, modF: fBase * 1.414, modF2: 135, modDepth: 340, modDepth2: 35, vol: 0.12 * scale, curve: 'hard7', filterType: 'bandpass', filterF: 1350, filterF2: 340, q: 1.2, wet: 0.24, pan });
  }

  // ── 5. COLOSSAL DETONATION (coreBlast): 55ms silent suction duck -> super-heavy blast + 1.8s closing-LP tail ──
  coreBlast() {
    if (!this.live) return;
    const s = this.sfx;
    const ctx = s.ctx;
    const t0 = ctx.currentTime;
    const gap = 0.055; // 55ms silent suction vacuum before the drop!
    // Duck all competing sounds on sfx.bus down to near-silence for 55ms, then release cleanly
    if (s.bus && s.bus.gain) {
      s.bus.gain.cancelScheduledValues(t0);
      s.bus.gain.setValueAtTime(1, t0);
      s.bus.gain.exponentialRampToValueAtTime(0.015, t0 + 0.012);
      s.bus.gain.setValueAtTime(0.015, t0 + gap - 0.004);
      s.bus.gain.exponentialRampToValueAtTime(1, t0 + gap + 0.025);
      this.stats.ducks++;
    }
    const hit = t0 + gap;
    // Dual distorted chest-punch + sub drop routed straight to sfx.master (limiter-protected)
    this._punch({ t0: hit, dur: 0.72, f: 195, f2: 34, type: 'triangle', vol: 0.42, curve: 'hard10', lp: 560, lp2: 95, wet: 0.18, directMaster: true });
    this._punch({ t0: hit + 0.008, dur: 0.95, f: 112, f2: 28, type: 'sine', vol: 0.36, curve: 'soft6', lp: 320, lp2: 75, wet: 0.14, directMaster: true });
    // 1.85-second colossal blast wave tail with slowly closing lowpass filter
    this._noiseBlast({ t0: hit, dur: 1.85, vol: 0.32, curve: 'hard7', filterType: 'lowpass', f: 3400, f2: 105, q: 0.85, a: 0.006, wet: 0.44, directMaster: true });
    // Secondary stereo blast width
    this._noiseBlast({ t0: hit + 0.02, dur: 1.4, vol: 0.16, curve: 'soft6', filterType: 'bandpass', f: 1100, f2: 160, q: 0.9, a: 0.01, wet: 0.38, pan: -0.55, directMaster: true });
    this._noiseBlast({ t0: hit + 0.025, dur: 1.4, vol: 0.16, curve: 'soft6', filterType: 'bandpass', f: 1180, f2: 160, q: 0.9, a: 0.01, wet: 0.38, pan: 0.55, directMaster: true });
    // Deep metallic structural collapse FM groan (zero sparkle/coins!)
    this._fm({ t0: hit, dur: 1.05, carF: 255, carF2: 56, modF: 392, modF2: 82, modDepth: 460, modDepth2: 24, vol: 0.18, curve: 'soft6', filterType: 'lowpass', filterF: 1600, filterF2: 180, wet: 0.42, directMaster: true });
  }
}
