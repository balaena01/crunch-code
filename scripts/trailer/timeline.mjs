// The trailer's cut (edit.mjs): which footage is on screen when, where the camera looks at it, the hits on the beats
// and the words, all counted in beats of the track.
//
// The track (152.8 s): asked for at 150 BPM, it runs a little faster: 64 beats from its last drop (2:00.84) to its
// final hit (2:26.42) take 25.58 s, a beat of 0.3996 s (150.15 BPM). The trailer uses its last 54 s, from the end of
// the second drop to the track's own ending (all times measured on the low end, below 150 Hz):
//   beat 0 (HIT, 1:38.47)  the second drop's last kick, whose pitch falls (about 300 Hz to 120 Hz over 0.5 s); the
//                          bass is out from beat 1 to about beat 13 (low end -45 to -50 dB, against -20 in a drop)
//   beat 50 (1:58.45)      the bass drops out (-18 → -46 dB) and builds back up
//   beat 56 (2:00.84)      the last drop: the bass comes back (-27 → -15 dB), the loudest part of the track
//   beat 113 (2:23.70)     the bass drops out again (-26 → -42 dB)
//   beat 120 (2:26.42)     the final hit (-47 → -16 dB): the end card
//   beat 132.2 (2:31.3)    the last chord ends; the track is silent after it
// The trailer starts 2 beats before beat 0 (1:37.67), on the second drop's last kicks. A second of the trailer is
// t = (beat - START) × BEAT.
export const HIT = 98.47;
export const BEAT = 0.3996;
export const START = -2; // the beat at t = 0
export const MUSIC_START = +(HIT + START * BEAT).toFixed(3); // 97.671
export const at = (b) => +((b - START) * BEAT).toFixed(4);
export const END_BEAT = 132.5; // just after the track's last chord ends
export const LENGTH = at(END_BEAT); // 53.75 s
export const FADE = 0.8; // the picture fades to black over the last FADE seconds, the music over MUSIC_FADE
export const MUSIC_FADE = 0.3; // (the track ends by itself: this only rounds off its silence)

// ── where the camera looks ──
// A region is a part of the recorded page in its CSS px ([x, y, w, h]), or the name of a box record.mjs measured
// (RECTS in scenes.mjs: arena, combo, cr, log, input, send, quest, boss, party, shop, buy …), or 'full'. The camera
// fits it to the board (16:9), with `pad` around it; zoom is never more than MAX_ZOOM (the 3840×2160 footage stays
// sharp up to about that).
export const MAX_ZOOM = 2.6;

// A shot: from `beat` to the next shot's beat. Its boards (one, or several side by side) each show a scene:
//   src     the scene (record.mjs --out <src>/<lang>/<src>.mp4 and its <src>.json: marks and boxes)
//   from    the second of the scene at the shot's start: a number, or [mark, seconds after it]
//   speed   1 = real time; [[beat offset, speed], …] changes it during the shot (slow motion, a ramp)
//   stop    [[beat offset, frames]]: the picture holds for that many frames there (a hit stop)
//   cam     [start, end] (or one for both): { look: region, pad, zoom (extra), rx, ry, rz (degrees), x, y (px), z (px,
//           toward the viewer), s (the board's scale) }; ease: how it goes from start to end
//   place   where the board is: 'full', or a split's cell { x, y, w, h } (px of the 1920×1080 picture, its middle)
//   enter   beat offset the board comes in at (a split's boards come in one by one)
// A shot's punch: the beats (offsets) the picture kicks in on (default: every beat); fx: flash / rgb / shake on its
// start (a cut), see HITS for the strong ones.
const T = (x, y, w, h) => ({ x, y, w, h });
const TILT_L = { rx: 8, ry: 16, rz: -2, z: -260 };
const TILT_R = { rx: 7, ry: -15, rz: 2, z: -260 };
const FLAT = { rx: 3, ry: 0, rz: 0, z: -180 };

export const SHOTS = [
  // ── the falling sound: the GRAND JACKPOT in RAINBOW MAX, slow, the board falling back (the first frame is the
  // thumbnail) ──
  { beat: -2, punch: [], boards: [{ src: '07b-rainbow-jackpot', from: 3.3, speed: 0.45, cam: [{ look: 'arena', pad: 1.25, rx: -14, ry: 24, rz: -8, z: 120 }, { look: 'full', rx: 18, ry: 10, rz: 4, z: -900 }], ease: 'inOut' }] },
  // ── beat 0: the logo (the words layer) over the board far back ──
  { beat: 0, punch: [0, 2], boards: [{ src: '07a-rainbow-hyperfocus', from: 1.0, cam: [{ look: 'full', rx: 20, ry: -18, z: -1400, s: 1.1 }, { look: 'full', rx: 14, ry: -6, z: -1100, s: 1.1 }], dim: 0.55 }] },
  // the question: the screen while an AI works, black and white (01: THINKING)
  { beat: 4, punch: [0], boards: [{ src: '01-thinking', from: 1.6, cam: [{ look: 'full', ...TILT_L, z: -420 }, { look: 'log', pad: 1.1, ...TILT_L, ry: 10, z: -120 }], ease: 'inOut' }] },
  { beat: 8, punch: [0], boards: [{ src: '01-thinking', from: 4.0, speed: 0.8, cam: [{ look: 'arena', pad: 1.15, ...TILT_R, z: -60 }, { look: 'arena', pad: 1.35, ...TILT_R, ry: -8, z: -300 }], ease: 'out' }] },
  // the answer: DEMO types, the COMBO counts (the box kicks on every beat)
  { beat: 12, boards: [{ src: 'take-demo', from: ['send', -4.4], cam: [{ look: [27, 760, 1866, 300], pad: 1.0, ...FLAT, rx: 12, z: -120 }, { look: [700, 860, 1193, 200], pad: 1.0, rx: 10, ry: -10, z: 0 }], ease: 'inOut' }] },
  { beat: 16, boards: [{ src: 'take-demo', from: ['send', -2.8], cam: [{ look: 'combo', pad: 1.5, rx: -6, ry: 14, rz: -3, z: 0 }, { look: 'combo', pad: 1.25, rx: -4, ry: 6, rz: -1, z: 60 }], ease: 'out' }] },
  // SEND (the drill) on beat 20: a hit stop
  { beat: 20, fx: { rgb: 14, shake: 10 }, boards: [{ src: 'take-demo', from: ['send', -0.05], stop: [[0, 4]], cam: [{ look: 'full', ...TILT_R, z: -80, s: 1.05 }, { look: 'arena', pad: 1.1, ...TILT_R, ry: -6, z: -40 }], ease: 'out' }] },
  // the tools on the ARENA: SKILL CAST (its rays and NEW CARD about 5.4 s after SEND)
  { beat: 24, boards: [{ src: 'take-demo', from: ['send', 5.1], cam: [{ look: 'arena', pad: 1.05, rx: 6, ry: 12, rz: -2, z: 40 }, { look: 'arena', pad: 1.2, rx: 4, ry: 4, rz: 0, z: -60 }], ease: 'inOut' }] },
  // TAP: the coins fly to the ◆ of the Cr counter (the camera follows them up); CASCADE 3.0, LEVEL UP 3.5, FEVER 5.0
  { beat: 28, boards: [{ src: 'tap-coins', from: 2.6, cam: [{ look: 'arena', pad: 1.05, rx: -6, ry: -12, z: 0 }, { look: [150, 0, 1300, 600], pad: 1.0, rx: -2, ry: -6, z: -80 }], ease: 'inOut' }] },
  { beat: 30, boards: [{ src: 'tap-coins', from: 3.4, cam: [{ look: 'full', ...TILT_L, z: -200, s: 1.05 }, { look: 'full', ...TILT_L, ry: 8, z: -120, s: 1.05 }] }] },
  // the SHOP: one button held, faster and faster, +n LV
  { beat: 32, boards: [{ src: 'shop-hold', from: 1.0, cam: [{ look: 'shop', pad: 1.05, rx: 10, ry: 18, rz: -2, z: -200 }, { look: [880, 380, 760, 250], pad: 1.0, rx: 4, ry: 6, rz: 0, z: 40 }], ease: 'inOut' }] },
  // (Tap Power's row and its "+n LV" about [1000, 380, 560, 180]; it buys 51 levels in 4 s and stops: no Cr left)
  { beat: 34, boards: [{ src: 'shop-hold', from: 3.0, speed: 1.2, cam: [{ look: [960, 360, 740, 240], pad: 1.0, rx: -8, ry: -14, rz: 2, z: 0 }, { look: [880, 300, 900, 300], pad: 1.0, rx: -4, ry: -8, z: 60 }] }] },
  // the RAID inside the ARENA while the colours rise (take-demo: HAMMER RAID 13.5, 16 COLOR 14.5, METEOR STRIKE
  // 17.5, 256 COLOR 18.5)
  { beat: 36, boards: [{ src: 'take-demo', from: ['send', 8.2], cam: [{ look: 'arena', pad: 1.05, ...TILT_L, z: 0 }, { look: 'full', ...TILT_L, z: -300 }], ease: 'inOut' }] },
  { beat: 39, boards: [{ src: 'take-demo', from: ['send', 11.1], cam: [{ look: 'arena', pad: 1.3, rx: -8, ry: -16, rz: 3, z: -40 }, { look: 'arena', pad: 1.05, rx: -4, ry: -10, rz: 1, z: 40 }], ease: 'inOut' }] },
  { beat: 42, boards: [{ src: 'take-demo', from: ['send', 13.2], cam: [{ look: 'full', ...TILT_R, z: -120 }, { look: 'full', ...TILT_R, ry: -22, z: -420 }], ease: 'inOut' }] },
  // ── before the drop (the bass drops out on beat 50): the BOSS comes and waits; slower and slower into it ──
  { beat: 44, fx: { rgb: 10, shake: 14, red: 0.5 }, boards: [{ src: '04-boss-tension-parry', from: ['boss', -0.1], cam: [{ look: 'full', rx: 4, ry: 20, rz: -4, z: -300 }, { look: 'arena', pad: 1.4, rx: 6, ry: 10, rz: -2, z: -160 }], ease: 'out' }] },
  { beat: 48, punch: [], boards: [{ src: '04-boss-tension-parry', from: ['boss', 1.5], speed: 0.6, cam: [{ look: 'boss', pad: 1.3, rx: -8, ry: -12, rz: 2, z: -120 }, { look: 'boss', pad: 1.05, rx: -3, ry: -4, rz: 0, z: 0 }], ease: 'inOut' }] },
  // (the PARRY button: the BOSS card's lower left, about [1098, 503, 302, 43])
  { beat: 52, punch: [], boards: [{ src: '04-boss-tension-parry', from: ['boss', 3.3], speed: [[0, 0.35], [3, 0.12]], cam: [{ look: [1090, 470, 560, 110], pad: 1.0, rx: 10, ry: 8, z: -40 }, { look: 'boss', pad: 1.5, rx: 2, ry: 2, z: -260 }], ease: 'in' }] },
  // ── the drop, beat 56: PARRY ──
  { beat: 56, fx: { rgb: 22, shake: 26 }, boards: [{ src: '04-boss-tension-parry', from: ['boss', 4.02], stop: [[0, 6]], cam: [{ look: 'boss', pad: 1.0, rx: 0, ry: 0, z: 80, s: 1.08 }, { look: 'full', rx: 6, ry: 16, rz: -3, z: -260 }], ease: 'out' }] },
  { beat: 58, boards: [{ src: 'take-demo', from: ['boss', 1.55], cam: [{ look: 'arena', pad: 1.05, ...TILT_R, z: 40 }, { look: 'arena', pad: 1.2, ...TILT_R, ry: -6, z: -40 }] }] },
  // a prohibition: its warning and siren
  { beat: 62, fx: { rgb: 12, shake: 12, red: 0.35 }, boards: [{ src: '04b-prohibition', from: 1.05, cam: [{ look: 'full', rx: 10, ry: -18, rz: 3, z: -360 }, { look: [600, 300, 1100, 620], pad: 1.0, rx: 4, ry: -8, rz: 1, z: -40 }], ease: 'out' }] },
  // the PARTY: PARTY SELECT, then the RAID
  // (05c: PARTY SELECT is open 0.6–5 s after the party mark, its panel about [272, 88, 1376, 892]; RAID START! at
  // +6.6, PHASE CLEAR at +7.6, the 16 COLOR banner at +16.6)
  { beat: 68, boards: [{ src: '05c-party-raid-demo', from: ['party', 0.4], cam: [{ look: [272, 88, 1376, 892], pad: 1.02, ...TILT_L, z: -240 }, { look: [300, 160, 960, 540], pad: 1.0, ...TILT_L, ry: 8, z: -60 }], ease: 'out' }] },
  { beat: 72, boards: [{ src: '05c-party-raid-demo', from: ['party', 6.3], cam: [{ look: 'arena', pad: 1.05, ...TILT_R, z: 20 }, { look: 'full', ...TILT_R, z: -300 }], ease: 'inOut' }] },
  // many at once: the RAID, GameMaster's chat and a working session side by side (above the words), then four
  {
    beat: 76,
    boards: [
      { src: '05c-party-raid-demo', from: ['party', 8.4], place: T(-610, -150, 860, 484), enter: 0, cam: [{ look: 'arena', pad: 1.1, rx: 6, ry: 22, rz: -1, z: -120 }, { look: 'arena', pad: 1.2, rx: 4, ry: 14, z: -80 }] },
      { src: '05b-gm-loot', from: 1.2, place: T(0, -190, 860, 484), enter: 1, cam: [{ look: [0, 160, 1060, 596], pad: 1.0, rx: 4, ry: 0, z: -60 }, { look: [0, 200, 1060, 596], pad: 1.0, rx: 2, ry: 0, z: -20 }] },
      { src: 'take-demo', from: ['send', 9.0], place: T(610, -150, 860, 484), enter: 2, cam: [{ look: 'arena', pad: 1.1, rx: 6, ry: -22, rz: 1, z: -120 }, { look: 'arena', pad: 1.2, rx: 4, ry: -14, z: -80 }] },
    ],
  },
  {
    beat: 84,
    boards: [
      { src: '05c-party-raid-demo', from: ['party', 16.2], place: T(-480, -270, 940, 528), cam: [{ look: 'full', rx: 8, ry: 14, z: -140 }, { look: 'full', rx: 6, ry: 10, z: -100 }] },
      { src: 'take-demo', from: ['send', 14.0], place: T(480, -270, 940, 528), cam: [{ look: 'full', rx: 8, ry: -14, z: -140 }, { look: 'full', rx: 6, ry: -10, z: -100 }] },
      { src: '06a-phone', from: ['send', 5.6], place: T(-480, 270, 940, 528), cam: [{ look: 'full', rx: -8, ry: 14, z: -140 }, { look: 'full', rx: -6, ry: 10, z: -100 }] },
      { src: '04-boss-tension-parry', from: ['boss', 0.6], place: T(480, 270, 940, 528), cam: [{ look: 'arena', pad: 1.1, rx: -8, ry: -14, z: -140 }, { look: 'arena', pad: 1.2, rx: -6, ry: -10, z: -100 }] },
    ],
  },
  // GameMaster's LOOT card opened (a session it made ended while nobody watched)
  { beat: 88, boards: [{ src: '05b-gm-loot', from: 2.6, cam: [{ look: [0, 120, 1060, 600], pad: 1.0, rx: 6, ry: 14, z: -120 }, { look: [0, 160, 1060, 600], pad: 1.0, rx: 4, ry: 8, z: 0 }], ease: 'out' }] },
  // the RAID's boss in the ARENA beaten: DEFEATED! (take-demo, about 15.4 s after SEND)
  { beat: 92, boards: [{ src: 'take-demo', from: ['send', 15.1], cam: [{ look: 'arena', pad: 1.3, rx: -10, ry: -20, rz: 4, z: -120 }, { look: 'arena', pad: 1.05, rx: -6, ry: -10, rz: 2, z: 0 }], ease: 'out' }] },
  // the quick words, a bar each half: the phone, no dependencies, free and open source
  { beat: 96, boards: [{ src: '06a-phone', from: ['send', 4.5], place: 'phone', cam: [{ look: 'full', rx: 6, ry: 22, rz: -4, z: 60, s: 1.1 }, { look: 'full', rx: 4, ry: 12, rz: -2, z: 120, s: 1.1 }] }] },
  { beat: 98, boards: [{ src: 'take-demo', from: ['end', 0.5], cam: [{ look: 'log', pad: 1.0, rx: 8, ry: -20, rz: 2, z: -100 }, { look: 'log', pad: 1.0, rx: 6, ry: -12, rz: 1, z: -20 }] }] },
  { beat: 100, boards: [{ src: 'tap-coins', from: 4.9, cam: [{ look: 'full', rx: -6, ry: 18, rz: -3, z: -160 }, { look: 'full', rx: -4, ry: 10, z: -60 }] }] },
  // ── the end of the drop and the break after it: the colours rise again, then faster and faster into the end card ──
  // (07c: one take of typing, 0.5 → 7.4 s of it over the 18 beats: GREAT 1.0, AWESOME 1.5, DOPAMINE 2.5,
  // HYPERFOCUS 4.0, ∞ FLOW STATE (RAINBOW MAX) 6.5 — about 2 beats before beat 120)
  { beat: 102, punch: [0, 2, 4], boards: [{ src: '07c-rainbow-rise', from: 0.5, speed: 0.8, cam: [{ look: 'full', rx: 16, ry: -4, rz: 0, z: -700 }, { look: 'full', rx: 10, ry: -10, rz: 0, z: -380 }], ease: 'out' }] },
  { beat: 108, punch: [0, 2, 4], boards: [{ src: '07c-rainbow-rise', from: 2.42, speed: 1.0, cam: [{ look: 'arena', pad: 1.2, rx: -6, ry: 14, rz: -2, z: -40 }, { look: 'full', rx: -4, ry: 8, rz: -1, z: -160 }], ease: 'inOut' }] },
  { beat: 114, boards: [{ src: '07c-rainbow-rise', from: 4.82, speed: [[0, 1.0], [6, 1.25]], cam: [{ look: 'combo', pad: 1.8, rx: 8, ry: -14, rz: 2, z: -60 }, { look: 'full', rx: 4, ry: -4, rz: 0, z: -40 }], ease: 'in' }] },
  // ── beat 120: the end card over RAINBOW MAX, far back ──
  { beat: 120, punch: [0], boards: [{ src: '07a-rainbow-hyperfocus', from: 1.9, cam: [{ look: 'full', rx: 24, ry: 0, z: -1500, s: 1.15 }, { look: 'full', rx: 20, ry: 0, z: -1650, s: 1.15 }], dim: 0.6 }] },
];

// the strong hits: a short white flash (at most 0.8, gone in under 0.2 s; three in the whole trailer), the colour
// split and a shake. Beat 0 (the logo), beat 56 (the drop: PARRY), beat 120 (the end card)
export const HITS = [
  { beat: 0, flash: 0.75, len: 0.18, rgb: 26, shake: 30, burst: 1 },
  // (PARRY flashes white in the app itself: this flash is smaller)
  { beat: 56, flash: 0.4, len: 0.14, rgb: 30, shake: 34, burst: 1 },
  { beat: 120, flash: 0.7, len: 0.18, rgb: 24, shake: 26, burst: 1 },
];

// the words (content.mjs TITLE_WORDS[lang][key]) and when they show, in beats. kind: big (the main lines), punch (a
// quick word), logo, small (the URL), tag (the end card's line). lineFrom: a later line comes that many beats after
// the first; colors: a line's colour; y: the height of its middle (px of 1080; the main lines sit at 470)
export const TITLES = [
  { kind: 'logo', from: 0, to: 4 },
  { key: 'hook', kind: 'big', from: 4, to: 12, lineFrom: [0, 4] },
  { key: 'play', kind: 'big', from: 12, to: 20, lineFrom: [0, 2], colors: [null, '#FFE34D'] },
  { key: 'boss', kind: 'big', from: 44, to: 55.5, y: 880 },
  { key: 'stop', kind: 'big', from: 62, to: 68, y: 900 },
  { key: 'party', kind: 'big', from: 68, to: 76, lineFrom: [0, 2] },
  { key: 'gm', kind: 'big', from: 76, to: 82, lineFrom: [0, 1], y: 880 },
  { key: 'phone', kind: 'punch', from: 96, to: 98 },
  { key: 'zero', kind: 'punch', from: 98, to: 100 },
  { key: 'free', kind: 'punch', from: 100, to: 102 },
  { key: 'crunch', kind: 'big', from: 102, to: 119.75, lineFrom: [0, 6], colors: [null, '#FFE34D'] },
  { kind: 'logo', from: 120, to: END_BEAT, end: true },
  { key: 'play', kind: 'tag', from: 121, to: END_BEAT, lineFrom: [0, 1], colors: [null, '#FFE34D'] },
  { key: 'url', kind: 'small', from: 122, to: END_BEAT, row: 1 },
].map((x) => ({ ...x, from: at(x.from), to: Math.min(LENGTH, at(x.to)), ...(x.lineFrom ? { lineFrom: x.lineFrom.map((b) => b * BEAT) } : {}) }));

// the drops for the words layer (titles.mjs: its flash), and the end card's start (it dims the picture)
export const DROPS = HITS.map((h) => ({ t: at(h.beat), peak: h.flash, len: h.len }));
export const END_AT = at(120);

// the site's loop: 8 bars of the trailer's picture (no words, no music) from beat 12 (DEMO types, SEND, the ARENA,
// TAP, the SHOP), its last xfade seconds blended into its start
export const LOOP = { from: at(12), len: 32 * BEAT, xfade: 0.5 };
