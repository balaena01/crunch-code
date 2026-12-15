// Trailer v4 timeline: exact same BGM, section, tempo, and beat grid as v3
// (8-Bit Victory (1).wav from 97.671 s, 53.75 s total, 150.15 BPM, beat = 0.3996 s,
// drop at beat 56 = 23.18 s, end card at beat 120 = 48.75 s).
// Preserves game-trailer pacing, 3D camera, zooms, hit-stops, and kinetic titles while giving
// first-time viewers clean, readable windows to follow the end-to-end GameMaster demo story.
export const HIT = 98.47;
export const BEAT = 0.3996;
export const START = -2;
export const MUSIC_START = +(HIT + START * BEAT).toFixed(3); // 97.671
export const at = (b) => +((b - START) * BEAT).toFixed(4);
export const END_BEAT = 132.5;
export const LENGTH = at(END_BEAT); // 53.75 s
export const FADE = 0.8;
export const MUSIC_FADE = 0.3;
export const MAX_ZOOM = 2.6;
// Stage colour starts on beat 0 in v4 so the app's UI stays vivid throughout the demo.
export const GREY_UNTIL = 0;

const T = (x, y, w, h) => ({ x, y, w, h });
const TILT_L = { rx: 6, ry: 12, rz: -1.5, z: -220 };
const TILT_R = { rx: 6, ry: -12, rz: 1.5, z: -220 };
const READ_L = { rx: 3, ry: 6, rz: 0, z: -130 };
const READ_R = { rx: 3, ry: -6, rz: 0, z: -130 };

export const SHOTS = [
  // ── Beat -2..0 (0.00–0.80 s): Pickup & Thumbnail — vibrant RAID/ARENA hero board pulling back ──
  {
    beat: -2,
    punch: [],
    boards: [{
      src: 'v4-rainbow-finale',
      from: 3.3,
      speed: 0.45,
      cam: [
        { look: 'arena', pad: 1.25, rx: -12, ry: 20, rz: -6, z: 100 },
        { look: 'full', rx: 16, ry: 8, rz: 3, z: -850 },
      ],
      ease: 'inOut',
    }],
  },
  // ── Beat 0..4 (0.80–2.40 s): HIT 1 — Official Crunch Code logo + "Multi-Agent Coding Harness" ──
  {
    beat: 0,
    punch: [0, 2],
    boards: [{
      src: 'v4-rainbow-finale',
      from: 1.2,
      cam: [
        { look: 'full', rx: 18, ry: -14, z: -1350, s: 1.08 },
        { look: 'full', rx: 12, ry: -6, z: -1050, s: 1.08 },
      ],
      dim: 0.58,
    }],
  },
  // ── Beat 4..12 (2.40–5.59 s): GameMaster Intro — One concrete development request ──
  {
    beat: 4,
    punch: [0, 4],
    boards: [{
      src: 'v4-gm-hub',
      from: 0.8,
      cam: [
        { look: 'full', ...READ_L, z: -200 },
        { look: [0, 40, 1220, 686], pad: 1.02, ...READ_L, ry: 4, z: -50 },
      ],
      ease: 'inOut',
    }],
  },
  // ── Beat 12..16 (5.59–7.19 s): Typing the concrete login-form request & COMBO charge -> SEND hit-stop ──
  {
    beat: 12,
    boards: [{
      src: 'v4-request-arena',
      from: ['send', -1.55],
      cam: [
        { look: [20, 700, 1880, 380], pad: 1.0, rx: 6, ry: 4, z: -80 },
        { look: [680, 760, 1220, 320], pad: 1.0, rx: 4, ry: -6, z: 20 },
      ],
      ease: 'inOut',
    }],
  },
  // ── Beat 16..20 (7.19–8.79 s): Multiple CLIs & Models in one hub (real model switcher) ──
  {
    beat: 16,
    fx: { rgb: 12, shake: 8 },
    boards: [{
      src: 'v4-models',
      from: 1.0,
      stop: [[0, 3]],
      cam: [
        { look: 'full', ...READ_R, z: -180, y: -30 },
        { look: 'modelMenu', pad: 1.45, rx: 2, ry: -4, z: -20, y: -60 },
      ],
      ease: 'out',
    }],
  },
  // ── Beat 20..28 (8.79–11.99 s): PARTY SELECT — splitting the request into roles ──
  {
    beat: 20,
    boards: [{
      src: 'v4-raid-flow',
      from: ['party', 0.5],
      cam: [
        { look: [240, 70, 1440, 910], pad: 1.02, ...READ_L, z: -180 },
        { look: [270, 120, 1180, 680], pad: 1.0, ...READ_L, ry: 4, z: -40 },
      ],
      ease: 'inOut',
    }],
  },
  // ── Beat 28..32 (11.99–13.59 s): Edits & tools drive ARENA live (SKILL CAST + LOG side by side) ──
  {
    beat: 28,
    fx: { rgb: 12, shake: 10 },
    boards: [{
      src: 'v4-request-arena',
      from: ['send', 5.0],
      cam: [
        { look: 'full', ...TILT_R, z: -140 },
        { look: 'arena', pad: 1.15, rx: 4, ry: -8, z: -20 },
      ],
      ease: 'inOut',
    }],
  },
  // ── Beat 32..36 (13.59–15.18 s): RAID LAUNCH — New ARENA wave combat starts on parallel tasks ──
  {
    beat: 32,
    boards: [{
      src: 'v4-raid-flow',
      from: ['raid', 1.2],
      cam: [
        { look: 'arena', pad: 1.1, ...TILT_L, z: 0 },
        { look: 'full', ...TILT_L, z: -220 },
      ],
      ease: 'inOut',
    }],
  },
  // ── Beat 36..44 (15.18–18.38 s): GameMaster tracks sessions, TODO & BOSS reading notes ──
  {
    beat: 36,
    punch: [0, 4],
    boards: [{
      src: 'v4-gm-hub',
      from: 5.0,
      cam: [
        { look: 'full', ...READ_R, z: -180 },
        { look: [760, 420, 1150, 620], pad: 1.02, rx: 3, ry: -5, z: -30 },
      ],
      ease: 'inOut',
    }],
  },
  // ── Beat 44..48 (18.38–19.98 s): Pre-drop Tension — SHELL DRAGON BOSS asks command approval ──
  {
    beat: 44,
    fx: { rgb: 12, shake: 14, red: 0.45 },
    boards: [{
      src: 'v4-boss-parry',
      from: ['boss', -0.05],
      cam: [
        { look: 'full', rx: 4, ry: 18, rz: -3, z: -260 },
        { look: 'arena', pad: 1.35, rx: 5, ry: 8, rz: -1.5, z: -120 },
      ],
      ease: 'out',
    }],
  },
  // ── Beat 48..52 (19.98–21.58 s): Bass drops out — readable slow-mo zoom on BOSS command & buttons ──
  {
    beat: 48,
    punch: [],
    boards: [{
      src: 'v4-boss-parry',
      from: ['boss', 1.55],
      speed: 0.6,
      cam: [
        { look: 'boss', pad: 1.28, rx: -6, ry: -10, rz: 1.5, z: -100 },
        { look: 'boss', pad: 1.05, rx: -2, ry: -3, rz: 0, z: 0 },
      ],
      ease: 'inOut',
    }],
  },
  // ── Beat 52..56 (21.58–23.18 s): Slow-mo ramp right onto the PARRY button into Beat 56 DROP! ──
  {
    beat: 52,
    punch: [],
    boards: [{
      src: 'v4-boss-parry',
      from: ['boss', 3.3],
      speed: [[0, 0.35], [3, 0.12]],
      cam: [
        { look: [1090, 470, 560, 110], pad: 1.0, rx: 8, ry: 6, z: -30 },
        { look: 'boss', pad: 1.45, rx: 2, ry: 2, z: -220 },
      ],
      ease: 'in',
    }],
  },
  // ── Beat 56..58 (23.18–23.98 s): HIT 2 — THE DROP!! PARRY with 6-frame hit-stop! ──
  {
    beat: 56,
    fx: { rgb: 22, shake: 26 },
    boards: [{
      src: 'v4-boss-parry',
      from: ['boss', 4.02],
      stop: [[0, 6]],
      cam: [
        { look: 'boss', pad: 1.0, rx: 0, ry: 0, z: 80, s: 1.08 },
        { look: 'full', rx: 6, ry: 14, rz: -2.5, z: -220 },
      ],
      ease: 'out',
    }],
  },
  // ── Beat 58..62 (23.98–25.57 s): Parallel RAID wave combat fires up in full energy ──
  {
    beat: 58,
    boards: [{
      src: 'v4-raid-flow',
      from: ['raid', 8.5],
      cam: [
        { look: 'arena', pad: 1.05, ...TILT_R, z: 40 },
        { look: 'full', ...TILT_R, ry: -8, z: -180 },
      ],
      ease: 'inOut',
    }],
  },
  // ── Beat 62..66 (25.57–27.17 s): 3-Board Parallel Split — RAID + GameMaster + Test/ARENA ──
  {
    beat: 62,
    boards: [
      {
        src: 'v4-raid-flow',
        from: ['raid', 12.0],
        place: T(-610, -90, 840, 472),
        enter: 0,
        cam: [{ look: 'arena', pad: 1.1, rx: 5, ry: 20, z: -100 }, { look: 'arena', pad: 1.18, rx: 3, ry: 12, z: -60 }],
      },
      {
        src: 'v4-gm-hub',
        from: 6.2,
        place: T(0, -120, 840, 472),
        enter: 1,
        cam: [{ look: 'full', rx: 3, ry: 0, z: -40 }, { look: 'full', rx: 2, ry: 0, z: 0 }],
      },
      {
        src: 'v4-request-arena',
        from: ['send', 12.0],
        place: T(610, -90, 840, 472),
        enter: 2,
        cam: [{ look: 'arena', pad: 1.1, rx: 5, ry: -20, z: -100 }, { look: 'arena', pad: 1.18, rx: 3, ry: -12, z: -60 }],
      },
    ],
  },
  // ── Beat 66..70 (27.17–28.77 s): Prohibition Guard — forbidden commands blocked automatically ──
  {
    beat: 66,
    fx: { rgb: 12, shake: 12, red: 0.35 },
    boards: [{
      src: 'v4-prohibition',
      from: 1.8,
      cam: [
        { look: 'full', rx: 8, ry: -14, rz: 2, z: -280 },
        { look: [560, 260, 1140, 640], pad: 1.0, rx: 3, ry: -6, rz: 0.5, z: -30 },
      ],
      ease: 'out',
    }],
  },
  // ── Beat 70..78 (28.77–31.97 s): Independent Review — Read-Only Audit & Verdicts ──
  {
    beat: 70,
    boards: [{
      src: 'v4-raid-flow',
      from: ['party', 29.0],
      cam: [
        { look: [720, 80, 1200, 860], pad: 1.02, ...READ_L, z: -120 },
        { look: [960, 110, 950, 810], pad: 1.02, ...READ_L, ry: 4, z: -20 },
      ],
      ease: 'inOut',
    }],
  },
  {
    beat: 74,
    boards: [{
      src: 'v4-request-arena',
      from: ['end', 0.2],
      cam: [
        { look: 'full', ...READ_R, z: -130 },
        { look: [10, 120, 1080, 760], pad: 1.02, rx: 2, ry: -3, z: 10 },
      ],
      ease: 'out',
    }],
  },
  // ── Beat 78..82 (31.97–33.57 s): MERGE TITAN Approval & RAID CLEAR! ──
  {
    beat: 78,
    fx: { rgb: 14, shake: 12 },
    boards: [{
      src: 'v4-raid-flow',
      from: ['party', 32.0],
      cam: [
        { look: [700, 80, 1220, 860], pad: 1.02, ...TILT_L, z: -120 },
        { look: [940, 110, 970, 810], pad: 1.02, ...TILT_L, ry: 6, z: -10 },
      ],
      ease: 'out',
    }],
  },
  // ── Beat 82..86 (33.57–35.16 s): GameMaster LOOT & Verified Result Summary ──
  {
    beat: 82,
    boards: [{
      src: 'v4-gm-result',
      from: 2.8,
      cam: [
        { look: [0, 80, 1140, 640], pad: 1.0, ...READ_L, z: -110 },
        { look: [0, 130, 1140, 640], pad: 1.0, rx: 2, ry: 4, z: 0 },
      ],
      ease: 'out',
    }],
  },
  // ── Beat 86..94 (35.16–38.36 s): WORKFLOWS — Reusable Visual Pipeline Editor ──
  {
    beat: 86,
    punch: [0, 4],
    boards: [{
      src: 'v4-workflows',
      from: 2.0,
      speed: 0.85,
      cam: [
        { look: 'guild', pad: 1.04, ...READ_R, z: -160 },
        { look: 'guild', pad: 1.0, rx: 2, ry: -3, z: -10 },
      ],
      ease: 'inOut',
    }],
  },
  // ── Beat 94..99 (38.36–40.36 s): Mobile Check-in & Approvals (readable 2.0 s phone board) ──
  {
    beat: 94,
    boards: [{
      src: 'v4-phone',
      from: ['send', 3.5],
      place: 'phone',
      cam: [
        { look: 'full', rx: 5, ry: 18, rz: -3, z: 40, s: 1.04 },
        { look: 'full', rx: 3, ry: 10, rz: -1.5, z: 90, s: 1.04 },
      ],
      ease: 'out',
    }],
  },
  // ── Beat 99..102 (40.36–41.56 s): Local & Free Open Source punch ──
  {
    beat: 99,
    boards: [{
      src: 'v4-request-arena',
      from: ['send', 15.0],
      cam: [
        { look: 'full', rx: -5, ry: -14, rz: 2, z: -160 },
        { look: 'full', rx: -3, ry: -8, z: -60 },
      ],
    }],
  },
  // ── Beat 102..108 (41.56–43.96 s): 4-Board Ecosystem Mosaic (GM + RAID + WORKFLOWS + Phone) ──
  {
    beat: 102,
    punch: [0, 2, 4],
    boards: [
      { src: 'v4-gm-hub', from: 5.5, place: T(-475, -265, 930, 523), cam: [{ look: 'full', rx: 7, ry: 12, z: -140 }, { look: 'full', rx: 5, ry: 8, z: -90 }] },
      { src: 'v4-raid-flow', from: ['raid', 10.0], place: T(475, -265, 930, 523), cam: [{ look: 'full', rx: 7, ry: -12, z: -140 }, { look: 'full', rx: 5, ry: -8, z: -90 }] },
      { src: 'v4-workflows', from: 2.0, place: T(-475, 265, 930, 523), cam: [{ look: 'guild', pad: 1.04, rx: -7, ry: 12, z: -140 }, { look: 'guild', pad: 1.04, rx: -5, ry: 8, z: -90 }] },
      { src: 'v4-phone', from: ['send', 4.5], place: T(475, 265, 930, 523), cam: [{ look: 'full', rx: -7, ry: -12, z: -140 }, { look: 'full', rx: -5, ry: -8, z: -90 }] },
    ],
  },
  // ── Beat 108..120 (43.96–48.75 s): RAINBOW MAX Crescendo into Beat 120 End Card! ──
  {
    beat: 108,
    punch: [0, 2, 4],
    boards: [{
      src: 'v4-rainbow-rise',
      from: 2.2,
      speed: 1.0,
      cam: [
        { look: 'arena', pad: 1.2, rx: -6, ry: 14, rz: -2, z: -40 },
        { look: 'full', rx: -4, ry: 8, rz: -1, z: -150 },
      ],
      ease: 'inOut',
    }],
  },
  {
    beat: 114,
    boards: [{
      src: 'v4-rainbow-rise',
      from: 4.6,
      speed: [[0, 1.0], [6, 1.25]],
      cam: [
        { look: 'combo', pad: 1.75, rx: 8, ry: -14, rz: 2, z: -60 },
        { look: 'full', rx: 4, ry: -4, rz: 0, z: -40 },
      ],
      ease: 'in',
    }],
  },
  // ── Beat 120..132.5 (48.75–53.75 s): HIT 3 — Official Logo + Tagline + crunchcode.app ──
  {
    beat: 120,
    punch: [0],
    boards: [{
      src: 'v4-rainbow-finale',
      from: 0.4,
      cam: [
        { look: 'full', rx: 22, ry: 0, z: -1500, s: 1.15 },
        { look: 'full', rx: 18, ry: 0, z: -1650, s: 1.15 },
      ],
      dim: 0.62,
    }],
  },
];

// Three crisp impact hits (max 0.75 opacity, < 0.2 s): Logo (beat 0), Drop PARRY (beat 56), End card (beat 120).
export const HITS = [
  { beat: 0, flash: 0.75, len: 0.18, rgb: 26, shake: 30, burst: 1 },
  { beat: 56, flash: 0.4, len: 0.14, rgb: 30, shake: 34, burst: 1 },
  { beat: 120, flash: 0.7, len: 0.18, rgb: 24, shake: 26, burst: 1 },
];

export const TITLES = [
  { kind: 'logo', from: 0, to: 4 },
  { key: 'sub', kind: 'sub', from: 1.0, to: 4, y: 740 },
  { key: 'intro', kind: 'cap', from: 4, to: 12, lineFrom: [0, 2.5], colors: ['#FFE34D', null], y: 900 },
  { key: 'request', kind: 'cap', from: 12, to: 16, y: 150 },
  { key: 'models', kind: 'cap', from: 16, to: 20, y: 940 },
  { key: 'party', kind: 'cap', from: 20, to: 28, y: 940 },
  { key: 'arena', kind: 'cap', from: 28, to: 36, y: 930 },
  { key: 'gm', kind: 'cap', from: 36, to: 44, y: 930 },
  { key: 'boss', kind: 'big', from: 44, to: 55.5, y: 900 },
  { key: 'drop', kind: 'cap', from: 57, to: 62, colors: ['#FFE34D'], y: 930 },
  { key: 'parallel', kind: 'cap', from: 62, to: 66, y: 920 },
  { key: 'stop', kind: 'cap', from: 66, to: 70, colors: ['#FF6B78'], y: 930 },
  { key: 'review', kind: 'cap', from: 70, to: 78, y: 930 },
  { key: 'merge', kind: 'cap', from: 78, to: 86, y: 930 },
  { key: 'workflows', kind: 'cap', from: 86, to: 94, y: 940 },
  { key: 'phone', kind: 'cap', from: 94, to: 99, colors: ['#00E5FF'], y: 930 },
  { key: 'oss', kind: 'cap', from: 99, to: 102, colors: ['#36D66B'], y: 910 },
  { key: 'all', kind: 'big', from: 102, to: 108, y: 540 },
  { key: 'crunch', kind: 'big', from: 108, to: 119.75, lineFrom: [0, 6], colors: [null, '#FFE34D'] },
  { kind: 'logo', from: 120, to: END_BEAT, end: true },
  { key: 'endtag', kind: 'tag', from: 121, to: END_BEAT, lineFrom: [0, 1], colors: [null, '#FFE34D'] },
  { key: 'url', kind: 'small', from: 122, to: END_BEAT, row: 1 },
].map((x) => ({
  ...x,
  from: at(x.from),
  to: Math.min(LENGTH, at(x.to)),
  ...(x.lineFrom ? { lineFrom: x.lineFrom.map((b) => b * BEAT) } : {}),
}));

export const DROPS = HITS.map((h) => ({ t: at(h.beat), peak: h.flash, len: h.len }));
export const END_AT = at(120);
export const LOOP = { from: at(12), len: 32 * BEAT, xfade: 0.5 };
