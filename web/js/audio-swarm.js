// The Swarm's sound effects (the board: web/js/swarm.js), made the way web/js/audio.js makes its own:
// short filtered noise for the texture and sine / triangle partials on the major pentatonic scale, through the same Sfx
// (its tone, noise, voice budget, mute, nap and reverb). audio.js makes one of these on first use (sfx.swarm).
// No background music loop plays in Swarm; all presence comes from crisp, punchy combat and event SEs:
//   sounds  a star born, armour on and armour broken, rapid lasers and super-lasers, auto-fire and command shots/hits
//           (climbing the scale with the chain), buffs, worker cut-ins, team crossfire, relays and SYNERGY, the
//           kernel's crystal and hexagon shield, a merge, the near miss, the fix round, the lucky orb, a cheer, the
//           count-up stamps and the core's blast
import { BossSfx } from './audio-boss.js';

const PENTA = [0, 2, 4, 7, 9]; // (the same scale and base as audio.js)
const BASE = 261.63;
const hz = (semi) => BASE * Math.pow(2, semi / 12);
const penta = (step) => Math.floor(step / 5) * 12 + PENTA[((step % 5) + 5) % 5];

export class SwarmSfx {
  constructor(sfx) {
    this.sfx = sfx;
    this.boss = new BossSfx(sfx);
  }

  get live() {
    return !!(this.sfx && this.sfx.live);
  }

  // ── the board's sounds ──
  // a task appears as a star: a bright chime that climbs task by task
  star(i = 0) {
    const s = this.sfx;
    if (!this.live || !s.gate('swStar', 90)) return;
    const f = hz(penta(10 + (i % 10)) + 12);
    s.tone({ f, type: 'triangle', dur: 0.5, vol: 0.06, wet: 0.55 });
    s.tone({ t: 0.045, f: f * 2, type: 'sine', dur: 0.22, vol: 0.028, wet: 0.55 });
    s.noise({ dur: 0.07, vol: 0.04, type: 'highpass', f: 6500, wet: 0.3 });
  }

  // a plate of armour bolts onto the core
  armor() {
    const s = this.sfx;
    if (!this.live || !s.gate('swArmor', 110)) return;
    s._clink({ base: 1500, vol: 0.05, decay: 0.14, partials: 3 });
    s.tone({ t: 0.015, f: 160, f2: 75, dur: 0.09, vol: 0.14, wet: 0.05 });
  }

  // a task done: its plate breaks off, glass shatter, rising chord and sub punch
  crack(n = 0) {
    const s = this.sfx;
    if (!this.live) return;
    s.noise({ dur: 0.18, vol: 0.18, type: 'highpass', f: 2800, wet: 0.2 });
    for (let i = 0; i < 5; i++) s.tone({ t: Math.random() * 0.07, f: 2400 + Math.random() * 3800, dur: 0.07 + Math.random() * 0.1, vol: 0.028, wet: 0.4, pan: Math.random() * 1.2 - 0.6 });
    const step = 7 + (n % 10);
    s.tone({ t: 0.02, f: hz(penta(step) + 12), type: 'triangle', dur: 0.38, vol: 0.085, wet: 0.45 });
    s.tone({ t: 0.06, f: hz(penta(step + 2) + 12), type: 'sine', dur: 0.42, vol: 0.055, wet: 0.5 });
    s.sub({ f: 78, f2: 38, dur: 0.26, vol: 0.26 });
    s.jangle(8, 0.28, 0.042, 0.08);
  }

  // a task failed: its plate goes dark
  dull() {
    const s = this.sfx;
    if (!this.live) return;
    s.tone({ f: 330, f2: 185, type: 'triangle', dur: 0.28, vol: 0.09, wet: 0.2 });
    s.noise({ dur: 0.1, vol: 0.09, type: 'lowpass', f: 700, wet: 0.05 });
  }

  // a working agent fires a snappy neon laser beam (rate-limited, stereo panned by slot)
  laser(agentIdx = 0, chain = 1, buffed = false) {
    const s = this.sfx;
    if (!this.live || !s.gate('swLaser', 48)) return;
    const pan = Math.max(-0.75, Math.min(0.75, (agentIdx - 2) * 0.3));
    const f0 = 1480 + (agentIdx % 5) * 180 + (buffed ? 360 : 0);
    s.tone({ f: f0, f2: f0 * 0.28, type: buffed ? 'sawtooth' : 'triangle', dur: 0.095, vol: buffed ? 0.048 : 0.036, wet: 0.18, pan });
    s.noise({ dur: 0.045, vol: buffed ? 0.09 : 0.06, type: 'highpass', f: 3600, wet: 0.1, pan });
    s.tone({ t: 0.012, f: hz(penta(6 + (Math.max(1, chain) % 15)) + 12), type: 'sine', dur: 0.09, vol: 0.03, wet: 0.28, pan });
  }

  // a real Swarm event fires a colossal super-laser (cmd, armor break, merge)
  superLaser(power = 1) {
    const s = this.sfx;
    if (!this.live || !s.gate('swSuperLaser', 90)) return;
    const p = Math.max(0.7, Math.min(1.5, power));
    s.noise({ dur: 0.22 * p, vol: 0.18 * p, type: 'bandpass', f: 900, f2: 5200, q: 1.2, wet: 0.25 });
    s.tone({ f: 1760, f2: 180, type: 'sawtooth', dur: 0.24 * p, vol: 0.065 * p, wet: 0.28 });
    s.tone({ t: 0.015, f: 880, f2: 110, type: 'triangle', dur: 0.26 * p, vol: 0.16 * p, wet: 0.12 });
    s.sub({ t: 0.02, f: 82, f2: 32, dur: 0.34 * p, vol: 0.28 * p });
    s.impact({ t: 0.03, power: Math.min(1.2, 0.65 * p) });
  }

  // a working agent's autonomous attack fires (rate-limited, stereo panned by slot)
  autoShot(agentIdx = 0, buffed = false) {
    const s = this.sfx;
    if (!this.live || !s.gate('swAutoShot', 55)) return;
    const pan = Math.max(-0.7, Math.min(0.7, (agentIdx - 2) * 0.28));
    const base = 620 + (agentIdx % 5) * 140 + (buffed ? 220 : 0);
    s.noise({ dur: 0.05, vol: buffed ? 0.055 : 0.036, type: 'bandpass', f: 1400, f2: 4600, q: 1.5, wet: 0.08, pan });
    s.tone({ f: base, f2: base * 1.45, type: buffed ? 'triangle' : 'sine', dur: 0.055, vol: buffed ? 0.036 : 0.024, wet: 0.12, pan });
  }

  // an auto-attack or skill strike hits the core: punchy transient + pentatonic note climbing with the chain
  autoHit(agentIdx = 0, chain = 1, crit = false) {
    const s = this.sfx;
    if (!this.live || !s.gate(crit ? 'swCrit' : 'swAutoHit', crit ? 45 : 50)) return;
    const pan = Math.max(-0.65, Math.min(0.65, (agentIdx - 2) * 0.25));
    const note = hz(penta(5 + (Math.max(1, chain) % 15)) + 12);
    s.noise({ dur: 0.014, vol: crit ? 0.16 : 0.085, type: 'bandpass', f: 2800 + (agentIdx % 5) * 320, q: 1.2, wet: 0.04, pan });
    s.noise({ dur: crit ? 0.09 : 0.05, vol: crit ? 0.18 : 0.09, type: 'lowpass', f: crit ? 1400 : 900, f2: 200, wet: 0.05, pan });
    s.tone({ f: crit ? 130 : 185, f2: crit ? 48 : 82, dur: crit ? 0.14 : 0.07, vol: crit ? 0.24 : 0.11, wet: 0.04 });
    s.tone({ t: 0.005, f: note, type: 'triangle', dur: crit ? 0.24 : 0.11, vol: crit ? 0.068 : 0.034, wet: 0.35, pan });
    if (crit) {
      s.sub({ f: 74, f2: 36, dur: 0.22, vol: 0.22 });
      s.tone({ t: 0.01, f: note * 2, type: 'sine', dur: 0.32, vol: 0.042, wet: 0.55, pan });
      s.jangle(4, 0.16, 0.035, 0.01);
    }
  }

  // a command leaves an agent: a bold skill zap whose shape says the kind of command
  shot(kind = 'run') {
    const s = this.sfx;
    if (!this.live || !s.gate('swShot', 60)) return;
    const z = { test: [880, 1480, 'square'], build: [220, 480, 'sawtooth'], git: [660, 1080, 'triangle'], lint: [1200, 1920, 'triangle'], read: [1400, 2200, 'sine'], install: [330, 720, 'square'], run: [520, 880, 'triangle'] }[kind] || [520, 880, 'triangle'];
    s.noise({ dur: 0.14, vol: 0.085, type: 'bandpass', f: 900, f2: 4600, q: 1.3, wet: 0.15 });
    s.tone({ f: z[0], f2: z[1], type: z[2], dur: 0.11, vol: z[2] === 'sine' ? 0.055 : 0.034, wet: 0.2 });
  }

  // a command shot lands on the core (heavier than auto-attack)
  hit(kind = 'run', chain = 1, crit = false) {
    const s = this.sfx;
    if (!this.live || !s.gate('swHit', 50)) return;
    const step = (kind === 'test' ? 12 : kind === 'build' ? 9 : 10) + (chain % 8);
    s.noise({ dur: 0.02, vol: 0.16, type: 'bandpass', f: 3200, q: 1.2, wet: 0.04 });
    s.noise({ dur: 0.09, vol: 0.17, type: 'lowpass', f: 1100, f2: 200, wet: 0.06 });
    s.tone({ f: 155, f2: 64, dur: 0.11, vol: 0.2, wet: 0.04 });
    s.tone({ t: 0.008, f: hz(penta(step) + 12), type: 'triangle', dur: 0.2, vol: 0.058, wet: 0.38 });
    if (crit) {
      s.sub({ f: 70, f2: 34, dur: 0.24, vol: 0.24 });
      s.bell({ t: 0.01, f: hz(penta(step + 4) + 12), vol: 0.045, dur: 0.5 });
    }
  }

  // CHAIN stage milestone (×8 / ×18 / ×32 / ×50 / ×75): crisp rising triad
  chainStep(stage = 1) {
    const s = this.sfx;
    if (!this.live || !s.gate('swChain', 220)) return;
    const base = 7 + Math.min(6, stage) * 2;
    [0, 2, 4].forEach((d, i) => s.tone({ t: i * 0.035, f: hz(penta(base + d) + 12), type: i === 2 ? 'sine' : 'triangle', dur: 0.18 + i * 0.06, vol: 0.052, wet: 0.45, pan: (i - 1) * 0.35 }));
    if (stage >= 3) s.bell({ t: 0.11, f: hz(penta(base + 5) + 12), vol: 0.042, dur: 0.7 });
  }

  // a worker buffs another worker: sparkling upward pentatonic shimmer
  buff(kind = 'atk', stack = 1, pan = 0) {
    const s = this.sfx;
    if (!this.live || !s.gate('swBuff', 120)) return;
    const off = { atk: 0, haste: 2, crit: 4, sync: 3, shield: 1 }[kind] || 0;
    const base = 9 + off + Math.min(4, stack);
    const n = stack >= 2 ? 4 : 3;
    for (let i = 0; i < n; i++) {
      s.tone({ t: i * 0.036, f: hz(penta(base + i * 2) + 12), type: i % 2 ? 'sine' : 'triangle', dur: 0.22, vol: 0.048, wet: 0.5, pan: pan + (i - 1.5) * 0.18 });
    }
    s.noise({ t: 0.02, dur: 0.16, vol: 0.042, type: 'highpass', f: 6800, wet: 0.55, pan });
  }

  // ARENA-local worker cut-in: metallic SHING sweep + rising flash + punchy DON impact
  cutin(tier = 1) {
    const s = this.sfx;
    if (!this.live || !s.gate('swCutin', 260)) return;
    const heavy = tier >= 2;
    // SHING: sharp high blade/energy sweep
    s.noise({ dur: 0.14, vol: heavy ? 0.16 : 0.12, type: 'highpass', f: 2200, f2: 9600, wet: 0.28 });
    [1, 2.5, 4.2].forEach((m, i) => s.tone({ t: 0.01 + i * 0.012, f: 920 * m, dur: 0.28 / (i + 1), vol: (heavy ? 0.042 : 0.03) / (i + 1), wet: 0.45 }));
    // quick rising motif into the impact
    const base = heavy ? 12 : 9;
    [0, 2, 4].forEach((d, i) => s.tone({ t: 0.03 + i * 0.032, f: hz(penta(base + d) + 12), type: 'triangle', dur: 0.16, vol: 0.055, wet: 0.4, pan: (i - 1) * 0.4 }));
    // DON: punchy landing drop
    s.impact({ t: 0.11, power: heavy ? 0.85 : 0.55 });
    if (heavy) {
      s.brass({ t: 0.12, notes: [0, 7, 12], dur: 0.36, vol: 0.05, base: 12 });
      s.sub({ t: 0.11, f: 76, f2: 36, dur: 0.32, vol: 0.26 });
    }
  }

  // team crossfire / all-out salvo: charge sweep → converged laser volley + unison brass chord + impact
  crossfire(agents = 3) {
    const s = this.sfx;
    if (!this.live || !s.gate('swCrossfire', 500)) return;
    // charge up
    s.noise({ dur: 0.2, vol: 0.12, type: 'bandpass', f: 500, f2: 5200, q: 1.5, a: 0.16, wet: 0.3 });
    s.tone({ f: 240, f2: 1480, type: 'sawtooth', dur: 0.19, vol: 0.045, a: 0.14, wet: 0.25 });
    // converged impact + power chord
    const land = 0.18;
    s.impact({ t: land, power: 1.05 });
    s.sub({ t: land, f: 68, f2: 30, dur: 0.55, vol: 0.32 });
    s.brass({ t: land + 0.02, notes: [0, 4, 7, 12, 16], dur: 0.58, vol: 0.055, base: 0 });
    s.crash({ t: land + 0.01, vol: 0.075, dur: 1.1 });
    // rapid multi-laser zaps spread across stereo field
    const n = Math.max(2, Math.min(6, agents));
    for (let i = 0; i < n; i++) {
      const pan = n === 1 ? 0 : (i / (n - 1) - 0.5) * 1.4;
      s.tone({ t: land + i * 0.045, f: hz(penta(10 + i * 2) + 12), f2: hz(penta(13 + i * 2) + 12), type: 'triangle', dur: 0.22, vol: 0.052, wet: 0.45, pan });
    }
    s.jangle(14, 0.45, 0.048, land + 0.08);
  }

  // a command that failed: the shot breaks apart before it lands
  fizz() {
    const s = this.sfx;
    if (!this.live || !s.gate('swFizz', 120)) return;
    s.tone({ f: 620, f2: 170, type: 'square', dur: 0.16, vol: 0.04, wet: 0.1 });
    s.noise({ dur: 0.1, vol: 0.075, type: 'bandpass', f: 1300, q: 3, wet: 0.05 });
  }

  // an artifact or a finished task passes to the next agent: two bright notes up, higher with the SYNERGY step
  relay(step = 1) {
    const s = this.sfx;
    if (!this.live || !s.gate('swRelay', 100)) return;
    const k = Math.min(6, step);
    s.tone({ f: hz(penta(8 + k) + 12), type: 'triangle', dur: 0.16, vol: 0.068, wet: 0.4 });
    s.tone({ t: 0.075, f: hz(penta(10 + k) + 12), type: 'triangle', dur: 0.34, vol: 0.075, wet: 0.5 });
    s.noise({ t: 0.075, dur: 0.14, vol: 0.036, type: 'highpass', f: 6800, wet: 0.45 });
  }

  // SYNERGY ×2 / ×3 / ×4: a run that gets longer with the step, and a bell on the top
  synergy(mult = 2) {
    const s = this.sfx;
    if (!this.live) return;
    const n = 3 + Math.min(4, mult);
    for (let i = 0; i < n; i++) s.tone({ t: i * 0.045, f: hz(penta(9 + i + mult) + 12), type: i % 2 ? 'sine' : 'triangle', dur: 0.24, vol: 0.055, wet: 0.48, pan: (i / n - 0.5) * 0.9 });
    s.bell({ t: n * 0.045, f: hz(penta(12 + mult * 2) + 12), vol: 0.06, dur: 1.1 });
  }

  // the kernel accepted a move: a crisp crystal ping (at most every 140 ms)
  crystal() {
    const s = this.sfx;
    if (!this.live || !s.gate('swCrystal', 140)) return;
    const f = 2637 * (1 + (Math.random() - 0.5) * 0.04);
    s.tone({ f, type: 'sine', dur: 0.11, vol: 0.028, wet: 0.45 });
    s.tone({ t: 0.015, f: f * 1.5, type: 'sine', dur: 0.08, vol: 0.015, wet: 0.45 });
  }

  // the kernel's hexagon shield: a glassy fifth, a metal ring and the move bouncing off
  hex() {
    const s = this.sfx;
    if (!this.live || !s.gate('swHex', 200)) return;
    s.tone({ f: hz(19), type: 'sine', dur: 0.34, vol: 0.055, wet: 0.45 });
    s.tone({ f: hz(26), type: 'sine', dur: 0.3, vol: 0.04, wet: 0.45 });
    s.tone({ t: 0.005, f: 1568, f2: 1480, type: 'triangle', dur: 0.26, vol: 0.048, wet: 0.35 });
    s.noise({ dur: 0.06, vol: 0.12, type: 'highpass', f: 3600, wet: 0.2 });
    s.tone({ t: 0.12, f: 920, f2: 460, type: 'square', dur: 0.08, vol: 0.038, wet: 0.1 });
  }

  // a merge lands on the core: a heavy hit and a bold brass chord stab
  mergeSlam() {
    const s = this.sfx;
    if (!this.live) return;
    s.impact({ power: 1.05 });
    s.sub({ f: 70, f2: 32, dur: 0.4, vol: 0.3 });
    s.brass({ t: 0.03, notes: [0, 4, 7, 12], dur: 0.5, vol: 0.06 });
    s.crash({ t: 0.02, vol: 0.075, dur: 1.1 });
    s.jangle(14, 0.42, 0.048, 0.1);
  }

  // the near miss: a run that climbs and stops one step short, its last note held and bent up a little
  nearMiss() {
    const s = this.sfx;
    if (!this.live) return;
    [7, 9, 10, 11].forEach((st, i) => s.tone({ t: i * 0.08, f: hz(penta(st) + 12), type: 'triangle', dur: 0.16, vol: 0.04, wet: 0.35 }));
    const f = hz(penta(12) + 12) * 0.985;
    s.tone({ t: 0.32, f, f2: f * 1.025, type: 'triangle', dur: 0.75, vol: 0.05, wet: 0.55 });
    s.tone({ t: 0.32, f: f / 2, type: 'sine', dur: 0.8, vol: 0.025, wet: 0.5 });
  }

  // FIX ROUND #n: a call to go again, a step higher each round
  fixRound(n = 1) {
    const s = this.sfx;
    if (!this.live) return;
    s.kyuin({ vol: 0.045 });
    s.impact({ t: 0.18, power: 0.45 });
    s.brass({ t: 0.2, notes: [0, 7, 12].map((x) => x + Math.min(5, n - 1) * 2), dur: 0.5, vol: 0.045, base: 0 });
  }

  // the last open task: a short rising call
  lastTask() {
    const s = this.sfx;
    if (!this.live) return;
    s.riser({ dur: 0.45, vol: 0.06 });
    s.tone({ t: 0.42, f: hz(19), type: 'triangle', dur: 0.4, vol: 0.04, wet: 0.4 });
  }

  // a gold orb appears: a 0.1 s glint that turns the eyes to it
  orbAppear() {
    const s = this.sfx;
    if (!this.live || !s.gate('swOrb', 400)) return;
    s.tone({ f: 3520, type: 'sine', dur: 0.1, vol: 0.026, wet: 0.35 });
    s.tone({ t: 0.03, f: 4699, type: 'sine', dur: 0.07, vol: 0.014, wet: 0.35 });
    s.noise({ dur: 0.04, vol: 0.014, type: 'highpass', f: 8500, wet: 0.3 });
  }

  // the orb caught: coins and an arpeggio (more of both for a MEGA one)
  orbGrab(big = false) {
    const s = this.sfx;
    if (!this.live) return;
    s.jangle(big ? 24 : 12, big ? 0.6 : 0.35, 0.05);
    for (let i = 0; i < (big ? 7 : 5); i++) s.tone({ t: i * 0.045, f: hz(penta(10 + i) + 12), type: 'triangle', dur: 0.2, vol: 0.04, wet: 0.4 });
    if (big) s.bell({ t: 0.3, f: hz(31), vol: 0.05, dur: 1.4 });
  }

  // an agent cheered on
  cheer(i = 0) {
    const s = this.sfx;
    if (!this.live || !s.gate('swCheer', 70)) return;
    const pan = (i - 2) * 0.25;
    s.tone({ f: hz(penta(11 + (i % 5)) + 12), type: 'sine', dur: 0.22, vol: 0.035, wet: 0.45, pan });
    s.tone({ t: 0.06, f: hz(penta(13 + (i % 5)) + 12), type: 'sine', dur: 0.3, vol: 0.03, wet: 0.5, pan });
  }

  // the FINISH CHARGE goes up a step
  chargeUp(stage = 1) {
    const s = this.sfx;
    if (!this.live) return;
    for (let i = 0; i < 3; i++) s.tone({ t: i * 0.04, f: hz(penta(6 + stage * 2 + i) + 12), type: 'square', dur: 0.08, vol: 0.016, wet: 0.2 });
  }

  // the check command starts / ticks while it runs / passed
  checkStart() {
    const s = this.sfx;
    if (!this.live) return;
    s.tone({ f: 660, type: 'triangle', dur: 0.08, vol: 0.035, wet: 0.2 });
    s.tone({ t: 0.09, f: 990, type: 'triangle', dur: 0.12, vol: 0.035, wet: 0.25 });
  }

  checkTick(n = 0) {
    const s = this.sfx;
    if (!this.live || !s.gate('swCheckTick', 300)) return;
    s.tone({ f: n % 2 ? 1180 : 1480, type: 'triangle', dur: 0.04, vol: 0.022, wet: 0.1 });
  }

  checkPass() {
    const s = this.sfx;
    if (!this.live) return;
    [0, 4, 7, 12].forEach((n, i) => s.tone({ t: i * 0.06, f: hz(n + 12), type: 'triangle', dur: 0.3, vol: 0.05, wet: 0.4 }));
    s.bell({ t: 0.26, f: hz(31), vol: 0.04, dur: 1.2 });
  }

  // the goal check starts: a drumroll under a rising swell
  verifyRoll(dur = 1.4) {
    const s = this.sfx;
    if (!this.live) return;
    s.drumroll({ dur, vol: 0.045 });
    s.riser({ dur, vol: 0.04 });
  }

  // a stamp in the count-up: each one higher than the last; a miss is lower and softer
  stamp(i = 0, ok = true) {
    const s = this.sfx;
    if (!this.live) return;
    s.sub({ f: 74, f2: 36, dur: 0.2, vol: 0.22 });
    s.noise({ dur: 0.04, vol: 0.15, type: 'bandpass', f: 1600, q: 1.2, wet: 0.05 });
    s.tone({ f: 160, f2: 72, dur: 0.09, vol: 0.2, wet: 0.03 });
    if (ok) {
      const f = hz(penta(7 + i) + 12);
      s.tone({ t: 0.01, f, type: 'triangle', dur: 0.26, vol: 0.08, wet: 0.38 });
      s._clink({ t: 0.02, base: 2400 + i * 160, vol: 0.045, decay: 0.18 });
    } else s.tone({ t: 0.01, f: hz(penta(3 + i)), type: 'triangle', dur: 0.2, vol: 0.05, wet: 0.25 });
  }

  // the 5 heavyweight boss sounds delegate to BossSfx (native WebAudio WaveShaper / FM / vacuum duck)
  coreBlast() {
    this.boss.coreBlast();
  }

  bossBoom(idx = 0, prog = 0) {
    this.boss.bossBoom(idx, prog);
  }

  // multi-kill enemy wave burst: cascading pentatonic pops + crisp shatter (scales with kill count)
  multiKill(count = 3) {
    const s = this.sfx;
    if (!this.live || !s.gate('swMultiKill', 75)) return;
    const n = Math.max(2, Math.min(6, Math.round(count / 2) + 1));
    const big = count >= 7;
    s.noise({ dur: big ? 0.14 : 0.075, vol: big ? 0.17 : 0.11, type: 'highpass', f: 2400, wet: 0.22 });
    s.tone({ f: big ? 130 : 175, f2: 46, dur: big ? 0.18 : 0.1, vol: big ? 0.24 : 0.14, wet: 0.05 });
    for (let i = 0; i < n; i++) {
      const pan = (i / Math.max(1, n - 1) - 0.5) * 1.1;
      s.tone({ t: i * 0.024, f: hz(penta(8 + i * 2) + 12), type: i % 2 ? 'sine' : 'triangle', dur: 0.16, vol: 0.048, wet: 0.4, pan });
    }
    if (big) {
      s.sub({ f: 72, f2: 34, dur: 0.26, vol: 0.24 });
      s.jangle(8, 0.25, 0.042, 0.04);
    }
  }

  bossWarn() {
    this.boss.bossWarn();
  }

  bossLand() {
    this.boss.bossLand();
  }

  finalBurst() {
    this.boss.finalBurst();
  }

  // an agent near its usage limit / resting at it / an error / a task whose lease ran out
  usage(held = false) {
    const s = this.sfx;
    if (!this.live || !s.gate('swUsage', 400)) return;
    s.tone({ f: held ? 523 : 784, f2: held ? 330 : 659, type: 'triangle', dur: 0.22, vol: 0.035, wet: 0.25 });
  }

  error() {
    const s = this.sfx;
    if (!this.live || !s.gate('swError', 400)) return;
    s.tone({ f: 150, f2: 92, type: 'square', dur: 0.16, vol: 0.03, wet: 0.05 });
    s.noise({ dur: 0.06, vol: 0.04, type: 'bandpass', f: 700, q: 3, wet: 0.03 });
  }

  expired() {
    const s = this.sfx;
    if (!this.live || !s.gate('swExpired', 400)) return;
    s.tone({ f: 1180, type: 'triangle', dur: 0.05, vol: 0.03, wet: 0.1 });
    s.tone({ t: 0.16, f: 880, type: 'triangle', dur: 0.06, vol: 0.03, wet: 0.1 });
  }
}
