// SHIP IT's sounds (web/js/slot.js), made the way web/js/audio.js makes its own: short filtered noise for the texture
// and sine / triangle partials on the major pentatonic scale, through the same Sfx (its tone, noise and _clink, so the
// volume, the mute, the sound budget and the reverb are the app's). Only the casino's other sounds are called by name
// (cardReveal, drumroll, glitch, stamp, fanfare, fail, jangle).
const PENTA = [0, 2, 4, 7, 9]; // (the same scale and base as audio.js)
const BASE = 261.63;
const hz = (semi) => BASE * Math.pow(2, semi / 12);
const penta = (step) => Math.floor(step / 5) * 12 + PENTA[((step % 5) + 5) % 5];

export class SlotSfx {
  constructor(sfx) {
    this.sfx = sfx;
  }

  get live() {
    return !!(this.sfx && this.sfx.live);
  }

  // A short two-note click for a patch installed successfully.
  install() {
    if (!this.live) return;
    for (const i of [0, 1]) this.sfx.tone({ t: i * 0.055, f: hz(penta(6 + 2 * i)), type: 'triangle', dur: 0.13, vol: 0.045, wet: 0.14 });
  }

  // the reels turning, from now for `dur` seconds: a ratchet's ticks, a little faster at first. from: seconds from now
  reelSpin(dur, from = 0) {
    if (!this.live) return;
    if (this.sfx.tavern) return this.sfx.tavern('reels',{dur,from});
    const s = this.sfx;
    if (from === 0) s.noise({ dur: 0.18, vol: 0.05, type: 'bandpass', f: 600, f2: 2400, q: 0.8, wet: 0.1 }); // the lever
    for (let t = from; t < from + dur; t += 0.06) s.noise({ t, dur: 0.012, vol: 0.022, type: 'bandpass', f: 2400 + Math.random() * 900, q: 2, wet: 0.04, pan: Math.random() * 0.6 - 0.3 });
  }

  // a column stops: a wooden thunk and a pluck that climbs column by column (left to right)
  reelStop(col = 0) {
    if (!this.live) return;
    if (this.sfx.tavern) return this.sfx.tavern('stopReel',col);
    const s = this.sfx;
    const pan = (col - 2) * 0.25;
    s.noise({ dur: 0.05, vol: 0.12, type: 'lowpass', f: 700, wet: 0.05, pan });
    s.tone({ f: 150, f2: 80, dur: 0.08, vol: 0.13, wet: 0.03, pan });
    s.tone({ t: 0.01, f: hz(penta(5 + col) + 12), type: 'triangle', dur: 0.22, vol: 0.035, wet: 0.35, pan });
  }

  // the last column will finish a pattern: a drumroll that rises
  reach(dur = 0.5) {
    if (!this.live) return;
    this.sfx.drumroll({ dur, vol: 0.07 });
    for (let i = 0; i < 6; i++) this.sfx.tone({ t: (i * dur) / 6, f: hz(penta(10 + i) + 12), type: 'square', dur: 0.05, vol: 0.016, wet: 0.2 });
  }

  // a pattern lights up: a coin and a note that climbs with each pattern of the spin; a bigger shape rings more
  pattern(i = 0, cells = 3) {
    if (!this.live) return;
    const s = this.sfx;
    const pan = Math.random() * 0.8 - 0.4;
    s._clink({ base: 2100 + i * 120, vol: 0.035, decay: 0.16, partials: 4, pan });
    s.tone({ t: 0.01, f: hz(penta(8 + i) + 12), dur: 0.3, vol: 0.045, wet: 0.4, pan });
    if (cells >= 5) s.cardReveal(Math.min(3, cells - 4));
  }

  // a pattern on a BUG: it pays 0
  bug() {
    if (this.live) this.sfx.glitch();
  }

  // luck: a cell takes its neighbour's symbol (three quick notes up and a shimmer)
  luck() {
    if (!this.live) return;
    const s = this.sfx;
    [0, 2, 4].forEach((k, i) => s.tone({ t: i * 0.04, f: hz(penta(12 + k) + 12), dur: 0.25, vol: 0.035, wet: 0.6, pan: (i - 1) * 0.4 }));
    s.noise({ t: 0.05, dur: 0.25, vol: 0.03, type: 'highpass', f: 7000, wet: 0.7 });
  }

  // DEBUGGER fixes a BUG: a stamp, and the BUG leaving with a quick zip
  fix() {
    if (!this.live) return;
    this.sfx.stamp(true);
    this.sfx.noise({ t: 0.08, dur: 0.18, vol: 0.04, type: 'bandpass', f: 1800, f2: 6000, q: 1.5, wet: 0.1 });
  }

  // the spin's PT: coins by its size (tier 0 small … 3 the biggest; at most about as many coins as DOUBLE UP's win)
  payout(tier = 0, patterns = 1) {
    if (!this.live) return;
    this.sfx.jangle(Math.min(30, 6 + Math.min(12, patterns * 3) + tier * 4), 0.35 + tier * 0.15, 0.04 + tier * 0.006);
  }

  // a release (the quota made): a rocket lifting off under the casino's fanfare
  release() {
    if (!this.live) return;
    const s = this.sfx;
    s.fanfare();
    s.noise({ dur: 1.1, vol: 0.06, type: 'lowpass', f: 300, f2: 1600, q: 0.7, wet: 0.2 });
    s.tone({ f: 70, f2: 220, dur: 1.0, vol: 0.06, wet: 0.2 });
  }

  // the quota missed at the deadline
  missed() {
    if (!this.live) return;
    this.sfx.fail();
    this.sfx.tone({ t: 0.15, f: hz(7), f2: hz(-5), dur: 0.7, type: 'triangle', vol: 0.05, wet: 0.3 });
  }
}
