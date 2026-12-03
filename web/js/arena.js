import { C, FONT_DISPLAY, FONT_MONO, rarityOf, rarityColor, fmt, fmtBig, argsLabel } from './theme.js';
import { Armory } from './weapons.js';
import { actKind, createAct } from './theater.js';
import { t } from './i18n.js';
import { typeInfo, typeLabel, BUILTIN_TYPES } from './orch.js';
import { RANK_COLORS } from './radar.js';
import { drawIcon, iconOf, iconParts, plain, equipGlyph, skillGlyph, isKrakenEquip } from './icons.js';
import { DeepSea } from './deepsea.js';
import { Screen } from './screen.js';
import { Sprite } from './sprites.js';

// an icon slot on the canvas: our pixel icon when there is one, else the glyph as text.
// Placed by the current textAlign / textBaseline like fillText, sized from the font, snapped to 16 px steps.
function glyph(g, s, x, y) {
  if (!iconOf(s)) {
    g.fillText(s, x, y);
    return;
  }
  const px = Number((/([0-9.]+)px/.exec(g.font) || [])[1]) || 16;
  const size = Math.max(16, Math.round(px / 16) * 16);
  const a = g.textAlign;
  const b = g.textBaseline;
  const left = a === 'center' ? x - size / 2 : a === 'right' || a === 'end' ? x - size : x;
  const top = b === 'middle' ? y - size / 2 : b === 'top' || b === 'hanging' ? y : y - size * 0.85;
  drawIcon(g, s, Math.round(left), Math.round(top), size);
}

// a line of text on the canvas, with our pixel icons for the emoji in it: the page's icon swap (icons.js iconize)
// does not reach a canvas, so fillText would draw them as the font's colour emoji. Placed like fillText by
// textAlign / textBaseline; an icon is as big as the font (in 16 px steps from 16 px up) with a quarter of that after
// it. Returns the width drawn.
function glyphText(g, s, x, y) {
  const parts = iconParts(s);
  if (parts.every((p) => typeof p === 'string')) {
    g.fillText(String(s), x, y);
    return g.measureText(String(s)).width;
  }
  const px = Number((/([0-9.]+)px/.exec(g.font) || [])[1]) || 16;
  const size = px >= 16 ? Math.round(px / 16) * 16 : Math.round(px);
  const widths = parts.map((p) => (typeof p === 'string' ? g.measureText(p).width : size * 1.25));
  const total = widths.reduce((a, b) => a + b, 0);
  const a = g.textAlign;
  const b = g.textBaseline;
  let cx = a === 'center' ? x - total / 2 : a === 'right' || a === 'end' ? x - total : x;
  const top = b === 'middle' ? y - size / 2 : b === 'top' || b === 'hanging' ? y : y - size * 0.85;
  g.textAlign = 'left';
  parts.forEach((p, i) => {
    if (typeof p === 'string') g.fillText(p, cx, y);
    else drawIcon(g, p.icon, Math.round(cx), Math.round(top), size);
    cx += widths[i];
  });
  g.textAlign = a;
  return total;
}

// a skill's card on the SKILL CAST (server/skills/: the tool.call carries ev.skill): its rarity from its LV (the
// same steps as the tool cards), its own icon and colour
export function skillRarity(sk) {
  const lv = (sk && sk.level) || 0;
  const tier = lv >= 6 ? 5 : lv >= 5 ? 4 : lv >= 4 ? 3 : lv >= 2 ? 2 : 1;
  return { tier, label: 'SKILL', color: (sk && sk.look && sk.look.color) || C.lemon, icon: skillGlyph(sk && sk.look && sk.look.icon) }; // i18n-ok
}

// The ARENA: one canvas, one scene per agent phase.
//   idle     → charge the POWER gem by typing
//   prefill  → BREAKTHROUGH: a drill crunches context walls (glass = cache hit)
//   think    → DEEP DIVE: reasoning tokens grow a constellation, with a drone hum
//   write    → LOOT STREAM: output glyphs rain down, turn into a coin hoard, jackpots, cash out
//   tool     → SKILL CAST: each tool call is a card with a rarity
//   workflow → RAID: a route of phases; each phase is a boss the members fight
//   party    → orchestrator turn: WAR ROOM → RAID FIELD → JUDGEMENT → MERGE TITAN (see below)
//   clear    → result screen with rank
// Clicking during any live phase is a mini-game that pays Cr; the line under the arena says what a tap does
// in the scene on screen (tapHint). When the AI sends nothing for a few seconds the scene says so (WAITING,
// the seconds, a soft tick), and a tool that runs long ticks and is marked at 10 s / 30 s / 1:00 ….

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
// a lightning path from (x0, y0) to (x1, y1): n segments, each point pushed sideways by up to amp px
const jagged = (x0, y0, x1, y1, n, amp) => {
  const L = Math.hypot(x1 - x0, y1 - y0) || 1;
  const nx = -(y1 - y0) / L;
  const ny = (x1 - x0) / L;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const off = i && i < n ? (Math.random() - 0.5) * 2 * amp : 0;
    pts.push([x0 + (x1 - x0) * f + nx * off, y0 + (y1 - y0) * f + ny * off]);
  }
  return pts;
};
const back = (t) => {
  t = clamp(t, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
const pick = (a) => a[Math.floor(Math.random() * a.length)];

export const SCENES = {
  idle: { label: 'IDLE · CHARGE', color: C.dim },
  prefill: { label: 'PREFILL · BREAKTHROUGH', color: C.orange },
  think: { label: 'THINKING · DEEP DIVE', color: C.grape },
  write: { label: 'DECODE · LOOT STREAM', color: C.mint },
  tool: { label: 'TOOL · SKILL CAST', color: C.cyan },
  workflow: { label: 'WORKFLOW · RAID', color: C.pink },
  clear: { label: 'RESULT', color: C.lemon },
  boss: { label: 'APPROVAL · BOSS ENCOUNTER', color: C.red },
  party: { label: 'PARTY · WAR ROOM', color: C.grape },
  swarm: { label: 'SWARM · RAID FIELD', color: C.mint },
};

// EQUIP: the equipment's weight (its listing); the heavier the equipment, the thicker this wall
const WALL_COLORS = { SYSTEM: C.grape, TOOLS: C.cyan, EQUIP: '#ff8c32', HISTORY: C.mint, CONTEXT: '#ffc94f', PROMPT: C.pink, RESULTS: C.orange };

// one boss per workflow phase; each member owns SHARE hit points of it
const SHARE = 1000;
const DISPLAY = 47; // internal HP units → the big numbers shown on screen

// hit weight → juice. Hit-stop scales with weight (light hits get none so rushes stay snappy).
const WEIGHTS = {
  light: { stop: 0, shake: 2, knock: 60, flash: 0.35, flinch: 0.25, sparks: 6 },
  medium: { stop: 0.025, shake: 4, knock: 140, flash: 0.6, flinch: 0.5, sparks: 12 },
  heavy: { stop: 0.06, shake: 9, knock: 300, flash: 0.9, flinch: 1, sparks: 26, dizzy: 0.35 },
  ultra: { stop: 0.1, shake: 16, knock: 520, flash: 1, flinch: 1, sparks: 50, dizzy: 0.7, flashAll: 0.45 },
};
const WEAPON_CYCLE = ['hammer', 'sword', 'lightning', 'missiles', 'fireball'];
// drawn with glyph()/glyphText(): 🔨 and ⚔ are our pixel icons, the others plain text symbols
const WEAPON_ICON = { hammer: '🔨', sword: '⚔', lightning: 'ϟ', missiles: '➶', fireball: '✹' };
const SPECIALS = [
  { at: 10, name: 'rain' },
  { at: 25, name: 'storm' },
  { at: 50, name: 'meteor' },
  { at: 100, name: 'omni' },
];
const SPECIAL_INFO = {
  rain: { label: 'HAMMER RAIN!!', color: C.lemon },
  storm: { label: 'THUNDER STORM!!', color: C.grape },
  meteor: { label: 'METEOR STRIKE!!!', color: C.orange },
  omni: { label: 'OMNI-STRIKE!!!!', color: C.pink },
};
const BOSSES = [
  { name: 'FOG OF UNKNOWN', color: C.grape },
  { name: 'TANGLE HYDRA', color: C.cyan },
  { name: 'BLANK PAGE GOLEM', color: C.orange },
  { name: 'SCOPE CREEP', color: C.pink },
  { name: 'FLAKY TEST WRAITH', color: C.mint },
];

function makeCracks() {
  const cracks = [];
  for (let i = 0; i < 7; i++) {
    let x = Math.random();
    let y = Math.random();
    const pts = [[x, y]];
    for (let k = 0; k < 4; k++) {
      x = clamp(x + (Math.random() - 0.5) * 0.7, 0, 1);
      y = clamp(y + (Math.random() - 0.5) * 0.35, 0, 1);
      pts.push([x, y]);
    }
    cracks.push(pts);
  }
  return cracks;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function fitText(g, text, max) {
  if (g.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && g.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

// ── party mode (orchestrator) vocabulary ──────────────────────────────
// A hero's colour says who runs it (provider); a monster's colour and shape say what kind of
// task it is (catalog type). One lane = one task, so every row reads as "who vs. what".
const PROVIDERS = {
  'claude-code': { color: '#ff9a5c', glyph: '✻' }, // not ✳: that one is drawn as a colour emoji on a phone
  codex: { color: '#4fffb0', glyph: '◎' },
  grok: { color: '#f4f4f0', glyph: '✕' },
  gemini: { color: '#7aa8ff', glyph: '✦' },
  mock: { color: '#a37bff', glyph: '⚙' },
  openai: { color: '#4fd8ff', glyph: '◇' },
  deepseek: { color: '#5b8cff', glyph: '◆' },
  ollama: { color: '#e8e2ff', glyph: '▲' },
};
const HERO_PALETTE = ['#4fd8ff', '#ff4fa3', '#ffe14f', '#4fffb0', '#a37bff', '#ff8a3d', '#7af0ff'];
const hashOf = (s) => {
  let h = 7;
  for (const c of String(s || '')) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return h;
};
const providerOfRef = (ref) => (ref ? String(ref).split('/')[0] : '');
// "🔨 t2 · Claude Code · Opus 5.5" → 'claude-code'; "🔍 t1 · MOCK AGENT" → 'mock'
function providerOfLabel(label) {
  const parts = String(label || '').split(' · ');
  const p = (parts.length >= 3 ? parts[1] : parts[1] || '').toLowerCase();
  if (/claude/.test(p)) return 'claude-code';
  if (/codex/.test(p)) return 'codex';
  if (/grok/.test(p)) return 'grok';
  if (/gemini/.test(p)) return 'gemini';
  if (/mock/.test(p)) return 'mock';
  if (/deepseek/.test(p)) return 'deepseek';
  if (/ollama/.test(p)) return 'ollama';
  return '';
}
// the short name tag under a hero: the model part of the label ("Opus 5.5"), else the ref tail
function heroName(label, ref) {
  const parts = String(label || '').split(' · ');
  let s = parts.length >= 2 ? parts[parts.length - 1] : '';
  if (!s && ref) s = String(ref).split('/').pop();
  s = String(s).replace(/\s*\([^)]*\)\s*/g, ' ').replace(/🪑/g, '').trim() || String(ref || '?').split('/').pop();
  return s.length > 14 ? `${s.slice(0, 13)}…` : s;
}
const MONSTERS = {
  research: { name: 'FOG WISP', shape: 'wisp' },
  design: { name: 'BLUEPRINT GOLEM', shape: 'golem' },
  implement: { name: 'BLANK PAGE GOLEM', shape: 'page' },
  ui: { name: 'PIXEL SLIME', shape: 'slime' },
  refactor: { name: 'TANGLE HYDRA', shape: 'tangle' },
  debug: { name: 'BUG BEETLE', shape: 'bug' },
  test: { name: 'FLAKY WRAITH', shape: 'ghost' },
  docs: { name: 'SCROLL MIMIC', shape: 'mimic' },
  review: { name: 'NITPICK IMP', shape: 'imp' },
  integrate: { name: 'MERGE KNOT', shape: 'tangle' },
};
const MONSTER_SHAPES = ['wisp', 'golem', 'page', 'slime', 'tangle', 'bug', 'ghost', 'mimic', 'imp'];
const monsterOf = (type) => MONSTERS[type] || { name: `${String(type || 'TASK').toUpperCase().slice(0, 10)} BEAST`, shape: MONSTER_SHAPES[hashOf(type) % MONSTER_SHAPES.length] };
// card art an equipment brings (/api/equipments/<id>/cards/x.png), loaded once
const CARD_ART = new Map();
function cardArt(url) {
  if (!/^\/api\/equipments\/[a-z0-9-]+\/cards\/[\w-]+\.png$/.test(url)) return null;
  if (!CARD_ART.has(url)) {
    const img = new Image();
    img.src = url;
    CARD_ART.set(url, img);
  }
  return CARD_ART.get(url);
}
const BOSS_LOOK = {
  write_file: { name: 'FILE GOLEM', color: '#ff8a3d' },
  edit_file: { name: 'PATCH HYDRA', color: '#a37bff' },
  run_command: { name: 'SHELL DRAGON', color: '#ff3b5c' },
  merge_worktree: { name: 'MERGE TITAN', color: '#4fd8ff' },
};
const TITAN_COLOR = '#4fd8ff';
const STAGE_INFO = {
  plan: { label: 'PARTY · WAR ROOM', color: C.grape },
  deal: { label: 'PARTY · WAR ROOM', color: C.grape },
  gate: { label: 'PARTY · AWAITING ORDERS', color: C.lemon },
  field: { label: 'PARTY · RAID FIELD', color: C.pink },
  judge: { label: 'PARTY · JUDGEMENT', color: C.grape },
  merge: { label: 'PARTY · MERGE TITAN', color: TITAN_COLOR },
  finale: { label: 'PARTY · RAID CLEAR', color: C.lemon },
};
const FINALE = {
  done: { title: 'RAID CLEAR!', color: C.lemon, level: 3 },
  partial: { title: 'PARTIAL CLEAR', color: C.orange, level: 2 },
  failed: { title: 'RAID FAILED', color: C.red, level: 0 },
  aborted: { title: 'RAID ABORTED', color: C.red, level: 0 },
  cancelled: { title: 'RAID CANCELLED', color: C.dim, level: 0 },
};
// localized words on the canvas (t()) use the body face; the display face is for game words
const FONT_BODY = '"Zen Kaku Gothic New", system-ui, sans-serif';
const RUNE_GLYPHS = ['✦', '✧', '◇', '◆', '△', '▽', '○', '◎', '☆', '✶', '⋄', '◈'];
// width of a string in "ASCII cells" (CJK glyphs take about two)
const textUnits = (s) => {
  let n = 0;
  for (const c of String(s)) n += c.codePointAt(0) > 0x2e80 ? 1.85 : 1;
  return n;
};
const numId = (id) => Number(String(id).replace(/\D+/g, '')) || 0;
// waiting for the AI: after WAIT_AFTER seconds without an event the scene says so (a counter, motion, a tick
// every WAIT_BEAT seconds). A tool that runs long ticks every LONG_PULSE seconds and grows a GRAND CAST.
export const WAIT_AFTER = 3;
const WAIT_BEAT = 2;
const LONG_PULSE = 2.5;
// IDLE, RESULT (after its entrance) and the WAITING box move slowly: there the arena is drawn, and sent to the
// screen pass, CALM_FPS times a second (each drawn frame is copied whole to the GPU: fewer of them, less battery).
// Every other scene, and any effect, tap or keystroke, is drawn on every animation frame (everyFrame). The updates
// (timers, sounds, scene changes) run on every frame either way.
const CALM_FPS = 10;
const CALM_STEP = 1 / CALM_FPS - 0.004; // a little under, so 6 frames at 60 Hz count even with timer jitter
const CLEAR_INTRO = 3.6; // seconds: the RESULT rows slide in, SCORE and Cr count up, the coin sounds play
// the idle arena's Cr games (drawCasino): how long the dealer's move lasts, and the colour of DOUBLE UP's wins in a row
// (TAP RUSH's colours: none, blue, green, red, gold, then the rainbow from 9 wins)
const CASINO_POSE = 2.4;
const CASINO_COLORS = ['#c8d0dc', '#4fa8ff', '#4fffb0', '#ff3b5c', '#ffd23f'];
const casinoColor = (heat, t) => (heat >= 9 ? `hsl(${Math.round((t * 160) % 360)}, 100%, 64%)` : CASINO_COLORS[heat ? Math.ceil(heat / 2) : 0]);
// the RESULT's SCORE factors, and how many are shown `age` seconds in (one every 0.3 s from 0.8 s). A queued turn
// (resumed) counts only the BATTLE it gained: "+0.84"
const scoreParts = (S) => {
  const parts = [fmt(S.power), `× ${S.mult.toFixed(2)}`, `× ${S.resumed ? '+' : ''}${S.battle.toFixed(2)}`, `× ${S.rank}${S.rankMult}`];
  if (S.streakMult > 1) parts.push(`× STREAK ${S.streakMult.toFixed(1)}`);
  return parts;
};
const factorsShown = (n, age) => Math.max(0, Math.min(n, Math.floor((age - 0.8) / 0.3) + 1));

// TAP RUSH: every tap on the arena pays Cr, in every scene. Taps less than RUSH_WINDOW s apart count up; at each
// step the Cr of every tap is multiplied and the hit gets heavier (hit-stop, a shake that knocks the screen back
// from the finger, an impact flash, more coins, a bigger number, a fuller sound). Each step is announced with
// celebrate() at its own level (1 … 5), like a slot machine's bigger wins. (The Guitar Hero multiplier steps up
// every 10 notes; here the steps come sooner, then spread out.)
const RUSH_WINDOW = 1.0;
export const RUSH = [
  { at: 0, mult: 1, name: '' },
  { at: 8, mult: 1.5, name: 'RUSH' },
  { at: 20, mult: 2, name: 'BARRAGE' },
  { at: 40, mult: 3, name: 'FEVER' },
  { at: 70, mult: 4, name: 'OVERDRIVE' },
  { at: 110, mult: 6, name: 'GOD HAND' },
];
const stepOf = (table, n) => {
  let s = 0;
  for (let i = 1; i < table.length; i++) if (n >= table[i].at) s = i;
  return s;
};
export const rushStage = (n) => stepOf(RUSH, n);
// the heat colours (blue → green → red → gold → rainbow), one per step
const STEP_COLORS = [C.ink, C.cyan, C.mint, C.red, '#ffd23f'];
const stepColor = (s, t) => (s >= 5 ? `hsl(${Math.round((t * 240) % 360)},100%,66%)` : STEP_COLORS[Math.max(0, s)]);

// CAST CHAIN: timing on the SKILL CAST ring pays more than mashing it. A PERFECT is one step, a GOOD half a step
// (the chain counts half steps); every whole step multiplies the Cr of the hits and of the card's release by
// CAST_STEP, so the multiplier is CAST_STEP ^ steps, with no top. A miss (GRAZE) takes CAST_GRAZE steps away (not
// below 0). Every CAST_STAGE steps is a stage: its colour and a celebrate() of its level (5 at most).
export const CAST_STEP = 1.2;
export const CAST_GRAZE = 5;
export const CAST_STAGE = 5;
export const castSteps = (half) => Math.floor(Math.max(0, half) / 2);
export const castMult = (steps) => Math.pow(CAST_STEP, Math.max(0, steps));
export const castStage = (steps) => Math.floor(Math.max(0, steps) / CAST_STAGE);
// 1.20, 14.9, 383, 12,345, 1.23M
export const fmtMult = (m) => (m < 10 ? m.toFixed(2) : m < 100 ? m.toFixed(1) : m < 1000 ? String(Math.round(m)) : fmtBig(m));

// DEEP DIVE (thinking): each tap adds `add` rad/s, plus `grow` of the speed it already has, to the turn of the node
// network, up to `max` (1 with reduced motion). When the taps stop, the extra speed halves every `half` s.
export const THINK_SPIN = { add: 0.45, grow: 0.06, max: 9, half: 0.8 };

// GRAND CAST: a tool that keeps running grows a spell, one stage at each of these seconds (then every 90 s):
// circles that multiply and turn, pillars of light, a circle the size of the arena, lightning, a rune sky. Each
// stage is a celebrate() of its level; when the result comes the spell is released and pays grandBonus(stage).
const GRAND = [4, 10, 20, 35, 55, 85, 130, 200];
export const grandAt = (i) => (i < GRAND.length ? GRAND[i] : GRAND[GRAND.length - 1] + (i - GRAND.length + 1) * 90);
export const grandStage = (sec) => {
  let s = 0;
  while (sec >= grandAt(s)) s++;
  return s;
};
const GRAND_NAMES = ['', 'MANA SURGE', 'TWIN CIRCLE', 'PILLARS OF LIGHT', 'GRAND CIRCLE', 'ARCANE STORM', 'SKYFALL RUNES', 'ASTRAL GATE', 'ETERNAL CHANT'];
const grandName = (s) => (s < GRAND_NAMES.length ? GRAND_NAMES[s] : `${GRAND_NAMES[GRAND_NAMES.length - 1]} ×${s - GRAND_NAMES.length + 2}`);
export const grandBonus = (stage, dividend = 1) => (stage > 0 ? Math.ceil(6 * Math.pow(stage, 1.6) * dividend) : 0);
// 9 → "9s", 75 → "1:15"
export const fmtSecs = (s) => {
  s = Math.max(0, Math.floor(s));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(Math.round(n || 0)));

export class Arena {
  constructor(canvas, { sfx, econ, onReward, onScene, onLoot, onCelebrate, onPartyClick }) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    // the world every scene stands on, and the old monitor every frame is shown through
    this.sea = new DeepSea();
    this.screen = new Screen(canvas);
    // heroes are drawn as characters (GUILD → CHARACTERS): each hero by the one cast for its model or
    // its provider, else the mascot (Yaseki Kujira); the knight is the fallback while none is loaded
    this.cast = { mascot: 'kujira', by: {} };
    this.sprites = new Map(); // character id → Sprite, or null (loading, or it has no arena sheet)
    if (typeof document !== 'undefined') this.loadHero('kujira');
    Object.assign(this, { sfx, econ, onReward, onScene, onLoot, onCelebrate, onPartyClick });
    this.t = 0;
    this.pm = null; // party mode (orchestrator turn) state, see "party mode" below
    this.pmQuiet = false; // true while a joined session's RAID is rebuilt from its backlog
    this.lowFlash = false; // comfort setting: keep local white flashes faint
    this.scene = 'idle';
    this.queued = null;
    this.lockUntil = 0;
    this.wipe = 0;
    this.parts = [];
    this.pops = [];
    this.rings = [];
    this.spells = []; // the magic a SKILL CAST card fires when its tool is done (castSpell)
    this.shake = 0;
    this.density = 1;
    this.armory = new Armory();
    this.hitstop = 0;
    this.lastStopAt = -9;
    this.flashAll = 0;
    this.hold = null;
    this.pc = { n: 0, lastAt: -9, total: 0, fired: {}, pop: 0, ever: 0 };
    this.idle = { power: 0, mult: 1, combo: 0, kick: 0, scroll: 0, spin: 0 };
    // TAP RUSH (tapStrike): the taps in a row, the impacts drawn on top, the screen knocked back from the finger
    this.rush = { n: 0, at: -9, stage: 0, best: 0, lastShape: -1, lastVoice: -1 };
    this.impacts = [];
    this.recoil = { x: 0, y: 0 };
    // waiting: seconds since the AI's last event while a turn runs and nothing waits on you (main.js: waiting())
    this.quiet = 0;
    this.wt = { n: 0, beatAt: -9 };
    // the comfort setting: the motion added for waits and long tools stops (the numbers and sounds stay)
    this.reduceMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // the line under the arena that says what a tap (click) does in this scene (syncTapHint)
    const tapPanel = typeof canvas.closest === 'function' ? canvas.closest('.arena-panel') : null;
    this.tapEl = tapPanel ? tapPanel.querySelector('.arena-tap') : null;
    this.tapShown = '';
    this.tapT = 0;
    // drawing: the seconds since the last drawn frame, and a request to draw on the next one (a tap, a resize)
    this.sinceDraw = 0;
    this.drawNow = true;
    this.resetTurn();
    this.resize();
    // a resize clears the canvas: paint the current frame again right away (a background or
    // headless tab may not get an animation frame for a while)
    new ResizeObserver(() => {
      this.resize();
      if (this.t > 0) this.frame(0);
    }).observe(canvas);
    // on screen or not: while no part of the arena is inside the window (a phone's LOG or MENU page, scrolled
    // away, hidden), nothing is drawn or sent to the GPU; the updates (timers, sounds, Cr) go on. An open modal
    // does not count: its backdrop is see-through, so the arena behind it stays visible and keeps being drawn.
    this.seen = true;
    this.covered = false; // the DIFF panel is in its place (setCovered)
    if (typeof IntersectionObserver === 'function') {
      new IntersectionObserver((entries) => this.setSeen(entries[entries.length - 1].isIntersecting)).observe(canvas);
    }
    canvas.addEventListener('pointerdown', (e) => this.click(e));
    // a long press on a phone is a hold (below), not a text selection or a context menu (style.css also turns
    // selection off on the arena panel)
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    const panel = typeof canvas.closest === 'function' ? canvas.closest('.arena-panel') : null;
    if (panel) panel.addEventListener('selectstart', (e) => e.preventDefault());
    // hold = rapid repeat (rush in RAID, repeated smashes in PREFILL)
    canvas.addEventListener('pointermove', (e) => {
      if (!this.hold) return;
      const r = this.c.getBoundingClientRect();
      Object.assign(this.hold, { x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY });
    });
    const release = () => {
      this.hold = null;
      this.flurryN = 0;
    };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) => canvas.addEventListener(t, release));
    // wheel = rocket barrage in RAID
    canvas.addEventListener('wheel', (e) => {
      if (!this.raidAlive() && !this.pmFighting()) return;
      e.preventDefault();
      if (this.t - (this.lastWheel || 0) < 0.04) return;
      this.lastWheel = this.t;
      this.wheelAttack(e.clientY - this.c.getBoundingClientRect().top);
    }, { passive: false });
  }

  resetTurn() {
    if (this.sfx) this.sfx.musicStop(false);
    if (this.armory) this.armory.clear();
    this.hold = null;
    this.pf = null;
    this.th = null;
    this.wr = null;
    // cast: the CAST CHAIN of needle hits, kept for the whole turn (across cards): half steps, whole steps, the
    // stage, the best steps, and hits in a row (for the sound's pitch)
    this.tl = { queue: [], cur: null, inv: [], chain: 0, multi: 0, lastResultAt: -9, lastCallAt: -9, cast: { half: 0, steps: 0, stage: 0, best: 0, row: 0 } };
    if (this.sfx && this.sfx.castDrone) this.sfx.castDrone(0);
    this.wf = null;
    this.res = null;
    this.pm = null;
    this.quiet = 0;
    this.wt = { n: 0, beatAt: -9 };
    if (this.scene === 'party') this.setScene('idle');
  }

  // a phone (mobile.js sets html.is-mobile): taps instead of clicks, no wheel or keys
  get touch() {
    return typeof document !== 'undefined' && document.documentElement.classList.contains('is-mobile');
  }

  resize() {
    const r = this.c.getBoundingClientRect();
    // a phone (also held sideways, in the wide layout: a finger is its pointer) draws one canvas pixel per CSS px: every
    // drawn frame is copied whole to the monitor pass (screen.js), and at DPR 2 that was 4 times the pixels (728×569,
    // 1.66 MB a copy on a 390 px phone); the pass shows 2 px cells
    const finger = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    this.dpr = this.touch || finger ? 1 : Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(10, r.width);
    this.h = Math.max(10, r.height);
    this.c.width = Math.round(this.w * this.dpr);
    this.c.height = Math.round(this.h * this.dpr);
    this.drawNow = true; // a resize clears the canvas
  }

  // the arena came on screen or went off it. Coming back, the next frame draws the present picture.
  setSeen(on) {
    if (on && !this.seen) {
      this.drawNow = true;
      if (this.wf) this.wf.routeX = null; // the RAID's route marker starts where it is now, instead of gliding there
    }
    this.seen = on;
  }

  // the DIFF panel (diffview.js) is in the arena's place: nothing is drawn, as off screen; the updates go on.
  // Uncovered, the next frame draws the present picture
  setCovered(on) {
    if (!on && this.covered) this.drawNow = true;
    this.covered = !!on;
  }

  // main.js calls this while a phone's pages scroll. The IntersectionObserver also reports the arena coming back,
  // but only after that frame is painted; this check runs before it, so the first frame back is already current.
  // It only turns drawing on (the observer turns it off).
  checkSeen() {
    if (this.seen) return;
    const r = this.c.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight) this.setSeen(true);
  }

  // ── scene control ───────────────────────────────────────────────────
  get raidActive() {
    return this.wf && !this.wf.done;
  }

  // the scene that owns the stage right now: a party (orchestrator) turn, else a running raid.
  // Other scenes wait in the queue; only the result screen may cut in.
  holdScene() {
    if (this.pm && !this.pm.done) return 'party';
    if (this.raidActive) return 'workflow';
    return null;
  }

  request(scene) {
    if (scene === this.scene) {
      this.queued = null;
      return;
    }
    if (this.enc && this.enc.state === 'wait' && !this.enc.party && scene !== 'boss') {
      this.queued = scene;
      return;
    }
    const hold = this.holdScene();
    if (this.t < this.lockUntil || (hold && scene !== hold && scene !== 'clear')) {
      this.queued = scene;
      return;
    }
    this.setScene(scene);
  }

  setScene(scene) {
    this.queued = null;
    if (this.scene === scene) return;
    if (this.scene === 'think') this.sfx.humStop();
    if (scene === 'think') this.sfx.humStart();
    // a finished party leaves with the stage (the result screen takes over)
    if (this.pm && this.pm.done && scene !== 'party') this.pm = null;
    this.scene = scene;
    this.wipe = 1;
    if (this.onScene) this.onScene(scene, scene === 'party' && this.pm ? this.pmInfo() : SCENES[scene]);
  }

  // ── particles & pops ────────────────────────────────────────────────
  spawn(x, y, n, { colors = [C.pink, C.lemon], speed = 180, life = 0.7, size = 2.5, g = 400, kind = 'spark', angle = -Math.PI / 2, spread = TAU, w = 0, h = 0 } = {}) {
    n = Math.round(n * this.density);
    for (let i = 0; i < n; i++) {
      const a = angle + (Math.random() - 0.5) * spread;
      const s = speed * (0.25 + Math.random() * 0.9);
      this.parts.push({
        x: x + (Math.random() - 0.5) * w,
        y: y + (Math.random() - 0.5) * h,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: life * (0.5 + Math.random() * 0.7),
        max: life,
        size: size * (0.5 + Math.random()),
        color: pick(colors),
        g,
        kind,
        rot: Math.random() * TAU,
        vr: (Math.random() - 0.5) * 12,
      });
    }
    if (this.parts.length > 1100) this.parts.splice(0, this.parts.length - 1100);
  }

  pop(x, y, str, color = C.ink, size = 18, rot = 0) {
    this.pops.push({ x, y, str, color, size, rot, born: this.t, life: 1 });
    if (this.pops.length > 60) this.pops.shift();
  }

  updateParts(dt) {
    const floor = this.h - 18;
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.parts.splice(i, 1);
        continue;
      }
      p.vy += p.g * dt;
      p.vx *= 0.985;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      if ((p.kind === 'debris' || (p.kind === 'coin' && p.g > 0)) && p.y > floor) {
        p.y = floor;
        p.vy *= -0.32;
        p.vx *= 0.7;
        p.vr *= 0.6;
      }
    }
  }

  drawParts(g) {
    g.save();
    for (const p of this.parts) {
      const a = clamp(p.life / (p.max * 0.5), 0, 1);
      g.globalAlpha = a;
      if (p.kind === 'debris') {
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.rot);
        g.fillStyle = p.color;
        g.fillRect(-p.size, -p.size * 0.7, p.size * 2, p.size * 1.4);
        g.restore();
      } else if (p.kind === 'coin') {
        // a spinning gold coin: squash the x scale with the spin angle
        g.save();
        g.translate(p.x, p.y);
        g.scale(Math.max(0.15, Math.abs(Math.cos(p.rot))), 1);
        g.fillStyle = p.color;
        g.beginPath();
        g.arc(0, 0, 3 + p.size * 0.6, 0, TAU);
        g.fill();
        g.strokeStyle = '#7a4d00';
        g.lineWidth = 1;
        g.stroke();
        g.restore();
      } else {
        g.globalCompositeOperation = 'lighter';
        g.strokeStyle = p.color;
        g.lineWidth = p.size;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(p.x, p.y);
        g.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03);
        g.stroke();
        g.globalCompositeOperation = 'source-over';
      }
    }
    g.restore();
    // shockwave rings
    g.save();
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      const k = (this.t - r.born) / r.life;
      if (k >= 1) {
        this.rings.splice(i, 1);
        continue;
      }
      g.globalAlpha = (1 - k) * 0.9;
      g.strokeStyle = r.color;
      g.lineWidth = r.width * (1 - k) + 0.5;
      g.beginPath();
      g.arc(r.x, r.y, 6 + r.r * (1 - Math.pow(1 - k, 3)), 0, TAU);
      g.stroke();
    }
    g.restore();
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const p = this.pops[i];
      const age = this.t - p.born;
      if (age > p.life) {
        this.pops.splice(i, 1);
        continue;
      }
      // pop in big, settle, drift up
      const s = age < 0.08 ? 0.4 + age * 13 : 1.45 - Math.min(0.45, (age - 0.08) * 3);
      g.globalAlpha = clamp((p.life - age) / 0.35, 0, 1);
      g.save();
      g.translate(p.x, p.y - age * 34);
      if (p.rot) g.rotate(p.rot);
      g.font = `${Math.round(p.size * s)}px ${FONT_DISPLAY}`;
      g.lineWidth = 4;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText(p.str, 0, 0);
      g.fillStyle = p.color;
      g.fillText(p.str, 0, 0);
      g.restore();
    }
    g.restore();
  }

  // ── idle: charge ────────────────────────────────────────────────────
  setDraft({ power, mult, combo }) {
    Object.assign(this.idle, { power, mult, combo });
  }

  kick(intensity, crit, key) {
    // during a raid every keystroke is thrown at the boss (in party mode: at a working lane's monster)
    if (this.raidAlive()) this.typeAttack(key, crit);
    else if (this.pmFighting()) this.pmType(key, crit);
    const I = this.idle;
    I.kick = Math.min(1.6, I.kick + 0.1 + intensity * 0.25 + (crit ? 0.6 : 0));
    if (this.scene === 'idle') {
      const cx = this.w / 2;
      const cy = this.h * 0.5;
      this.spawn(cx, cy, crit ? 24 : 3, { colors: crit ? [C.lemon, '#fff'] : [C.pink, C.cyan, C.grape], speed: crit ? 320 : 150, g: 60, life: 0.6 });
    }
    if (this.scene === 'clear' && this.res && this.t - this.res.born > 1.0) this.request('idle');
  }

  drawIdle(g) {
    const { w: W, h: H } = this;
    const I = this.idle;
    const cx = W / 2;
    const cr = this.sea.crystal(g, W, H, this.t, { power: I.power, kick: I.kick, spin: I.spin });
    const cy = cr.y;
    const s = cr.r;

    g.textAlign = 'center';
    g.fillStyle = C.ink;
    g.font = `${Math.round(Math.min(30, H * 0.1))}px ${FONT_DISPLAY}`;
    g.fillText(fmt(I.power), cx, cy + s + Math.min(34, H * 0.12));
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`POWER · x${I.mult.toFixed(2)} · COMBO ${I.combo}`, cx, cy + s + Math.min(52, H * 0.19));
    if (I.power === 0 && I.combo === 0) {
      g.globalAlpha = Math.sin(this.t * 3) > -0.4 ? 1 : 0;
      g.font = `16px ${FONT_DISPLAY}`;
      g.fillStyle = C.lemon;
      g.fillText('TYPE TO CHARGE', cx, 30 + (this.idleTop || 0)); // idleTop: below the mode buttons (casino.js)
      g.globalAlpha = 1;
    }
  }

  // ── idle: the Cr games (casino.js) ──────────────────────────────────
  // casino.js lays the cards and the buttons out in the page; the arena draws what is behind them, in place of the
  // crystal: a casino table round the cards (table), bulbs round its rim that chase each other, light beams from the
  // top, and the dealer — the mascot's arena sprite — standing in the place casino.js keeps for it (stand). DOUBLE UP's
  // wins in a row (heat 0–10) make the bulbs faster, the beams more and brighter, and from 5 wins a sunburst turns
  // behind the dealer. The colours are TAP RUSH's (blue → green → red → gold → rainbow). Rects are in the arena's
  // pixels. null: the usual IDLE scene
  setCasino(c) {
    if (!c) {
      this.cz = null;
      return;
    }
    this.cz = { pose: 'idle', poseAt: this.t, heat: 0, ...(this.cz || {}), ...c };
    this.drawNow = true;
  }

  // the dealer moves (a sprite row: attack, cast, hit, down, win …); it stands idle again after CASINO_POSE seconds,
  // except 'down' (TABLE CLEAR), which stays until the next move
  casinoPose(pose) {
    if (!this.cz) return;
    this.cz.pose = pose;
    this.cz.poseAt = this.t;
  }

  // the dealer's sprite once it has loaded (null: casino.js shows the mascot's face instead)
  dealerSprite() {
    return this.spriteFor(this.cast.mascot);
  }

  // coins and sparks at a point of the page (casino.js: your winning card, the pot), more for a bigger win
  casinoBurst(clientX, clientY, level = 1) {
    const r = this.c.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    const col = this.cz ? casinoColor(this.cz.heat, this.t) : C.lemon;
    this.spawn(x, y, 8 + level * 6, { kind: 'coin', colors: [C.lemon, '#fff'], speed: 200 + level * 40, g: 520, life: 1.1, size: 3 });
    this.spawn(x, y, 10 + level * 6, { colors: [col, '#fff'], speed: 240 + level * 50, g: 120, life: 0.6, size: 2.5 });
    this.shake = Math.max(this.shake, 2 + level * 1.5);
  }

  drawCasino(g) {
    const { w: W, h: H, t } = this;
    const Z = this.cz;
    const heat = Math.max(0, Math.min(10, Z.heat || 0));
    const col = casinoColor(heat, t);
    const T = Z.table || { x: W * 0.1, y: H * 0.35, w: W * 0.8, h: H * 0.3 };
    const cx = T.x + T.w / 2;
    const cy = T.y + T.h / 2;
    const rx = Math.max(T.w / 2 + 44, W * 0.36);
    const ry = Math.max(T.h / 2 + 22, H * 0.14);

    // the room is dim, so the table and the cards stand out from the sea
    g.save();
    g.globalAlpha = 0.45;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    g.restore();

    // a sunburst from 5 wins in a row, turning behind everything
    if (heat >= 5) {
      g.save();
      g.globalAlpha = 0.05 + (heat - 4) * 0.018;
      g.fillStyle = col;
      const n = 14;
      const turn = t * (0.25 + heat * 0.04);
      const R = Math.hypot(W, H);
      for (let i = 0; i < n; i++) {
        const a = turn + (i / n) * TAU;
        g.beginPath();
        g.moveTo(cx, cy);
        g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
        g.lineTo(cx + Math.cos(a + TAU / n / 2) * R, cy + Math.sin(a + TAU / n / 2) * R);
        g.closePath();
        g.fill();
      }
      g.restore();
    }

    // light beams from the top: two, one more for every two wins, sweeping faster with the wins
    const band = heat ? Math.ceil(heat / 2) : 0;
    const beams = 2 + band;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < beams; i++) {
      const bx = W * ((i + 0.5) / beams);
      const tx = cx + Math.sin(t * (0.45 + heat * 0.09) + i * 1.9) * rx * 0.7;
      const ty = cy + ry * 0.4;
      const spread = 34 + heat * 5;
      const grad = g.createLinearGradient(bx, 0, tx, ty);
      grad.addColorStop(0, col);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.globalAlpha = 0.1 + heat * 0.012;
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(bx - 5, 0);
      g.lineTo(bx + 5, 0);
      g.lineTo(tx + spread, ty);
      g.lineTo(tx - spread, ty);
      g.closePath();
      g.fill();
    }
    g.restore();

    // the felt: a dark oval with a fine dot pattern and a light from above, a double rim
    g.save();
    g.beginPath();
    g.ellipse(cx, cy, rx, ry, 0, 0, TAU);
    g.fillStyle = '#04130d';
    g.fill();
    g.clip();
    if (!this.feltPat) {
      const p = document.createElement('canvas');
      p.width = p.height = 6;
      const pg = p.getContext('2d');
      pg.fillStyle = 'rgba(255,255,255,0.07)';
      pg.fillRect(0, 0, 1, 1);
      pg.fillRect(3, 3, 1, 1);
      this.feltPat = g.createPattern(p, 'repeat');
    }
    g.fillStyle = this.feltPat;
    g.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);
    const spot = g.createRadialGradient(cx, cy - ry * 0.3, 0, cx, cy, rx);
    spot.addColorStop(0, 'rgba(120,255,190,0.10)');
    spot.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = spot;
    g.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);
    g.restore();
    g.save();
    g.strokeStyle = col;
    g.globalAlpha = 0.85;
    g.lineWidth = 2;
    g.beginPath();
    g.ellipse(cx, cy, rx, ry, 0, 0, TAU);
    g.stroke();
    g.globalAlpha = 0.3;
    g.lineWidth = 1;
    g.beginPath();
    g.ellipse(cx, cy, rx - 7, ry - 6, 0, 0, TAU);
    g.stroke();
    g.restore();

    // bulbs round the rim: every third one lit, the lit ones chase round; faster with the wins
    const bulbs = Math.max(16, Math.round((rx + ry) / 12));
    const step = Math.floor(t * (3 + heat * 1.4));
    g.save();
    for (let i = 0; i < bulbs; i++) {
      const a = (i / bulbs) * TAU;
      const x = Math.round(cx + Math.cos(a) * rx);
      const y = Math.round(cy + Math.sin(a) * ry);
      const on = (i + step) % 3 === 0;
      if (on) {
        g.globalAlpha = 0.28;
        g.fillStyle = col;
        g.fillRect(x - 4, y - 4, 8, 8);
      }
      g.globalAlpha = on ? 1 : 0.55;
      g.fillStyle = on ? col : '#2b2e33';
      g.fillRect(x - 2, y - 2, 4, 4);
    }
    g.restore();

    // the dealer in its place, on a small pool of light
    const S = Z.stand && this.dealerSprite();
    if (S) {
      const st = Z.stand;
      const height = Math.min(st.h, st.w * 2.4) * 0.95;
      const x = st.x + st.w / 2;
      const feet = st.y + st.h;
      g.save();
      g.globalAlpha = 0.35;
      g.fillStyle = '#000';
      g.beginPath();
      g.ellipse(x, feet, height * 0.32, height * 0.07, 0, 0, TAU);
      g.fill();
      g.restore();
      let since = t - Z.poseAt;
      if (Z.pose !== 'idle' && Z.pose !== 'down' && since > CASINO_POSE) Z.pose = 'idle';
      const base = Z.waiting && S.has('wait') ? 'wait' : 'idle';
      const pose = Z.pose === 'idle' ? base : Z.pose;
      if (pose === base) since = t;
      if (!S.has(pose) || !S.draw(g, pose, since, x, feet, height)) {
        Z.pose = 'idle';
        S.draw(g, base, t, x, feet, height);
      }
    }
  }

  // ── prefill: breakthrough ───────────────────────────────────────────
  startPrefill(segments, power) {
    const drill = this.econ.effect('drill');
    const walls = segments
      .filter((s) => s.tokens > 0)
      .map((s) => ({
        label: s.label,
        tokens: s.tokens,
        cached: !!s.cached,
        maxHp: s.tokens,
        hp: s.tokens,
        color: WALL_COLORS[s.label] || C.lemon,
        broken: false,
        flash: 0,
        cracks: makeCracks(),
        x: 0,
        w: 0,
      }));
    const uncached = walls.filter((w) => !w.cached).reduce((a, w) => a + w.maxHp, 0);
    const expected = clamp(0.6 + uncached / 2600, 0.7, 5);
    this.pf = {
      walls,
      total: walls.reduce((a, w) => a + w.tokens, 0),
      cachedTok: walls.filter((w) => w.cached).reduce((a, w) => a + w.tokens, 0),
      crunched: 0,
      speedMul: (1 + Math.log10(1 + (power || 0)) * 0.22) * drill,
      dps: Math.max(150, uncached / expected),
      done: false,
      cascadeT: 0,
      drillX: -60,
      born: this.t,
      allBroken: false,
      hot: [], // the HOT walls after the planned ones (spawnHot)
      heat: 0, // how many HOT walls came so far
    };
    if (this.theaterBusy()) this.request('prefill');
    else {
      this.lockUntil = 0;
      this.setScene('prefill');
    }
  }

  prefillEnd() {
    const P = this.pf;
    if (!P || P.done) return;
    P.done = true;
    P.cascadeT = 0.05;
    P.firstAt = this.t;
    if (this.scene === 'prefill') this.sfx.firstToken();
    const left = P.walls.filter((w) => !w.broken).length + P.hot.length;
    this.lockUntil = this.t + 0.35 + left * 0.08;
    // the prefill is over: the model has started its answer. The first token we can show may come much later
    // (a thinking block without text), so this is not called FIRST TOKEN (main.js logs that when it arrives)
    if (this.scene === 'prefill') this.pop(this.w / 2, this.h * 0.2, 'PREFILL CLEAR!', C.lemon, 24);
  }

  layoutWalls() {
    const P = this.pf;
    const W = this.w;
    const raw = P.walls.map((w) => clamp(14 + Math.log2(1 + w.tokens) * 5, 18, 74));
    const gap = 12;
    const avail = W * 0.62;
    const sum = raw.reduce((a, b) => a + b, 0) + gap * Math.max(0, raw.length - 1);
    const k = sum > avail ? avail / sum : 1;
    let x = W * 0.32;
    P.walls.forEach((w, i) => {
      w.x = x;
      w.w = raw[i] * k;
      x += w.w + gap * k;
    });
  }

  // the wall the drill is on: the first planned wall still standing, then the HOT walls
  prefillWall() {
    const P = this.pf;
    if (!P) return null;
    return P.walls.find((w) => !w.broken) || P.hot[0] || null;
  }

  // the planned walls are all broken and the prefill still runs: HOT walls come from the right, one after
  // another, each thicker and hotter than the last, so the drill never stops at a wall that does not break.
  // The n-th takes the drill 0.45 × 1.2^n s (2.4 s at most) without taps; it is wider (96 px at most) and its
  // colour goes from red to orange to yellow to white.
  spawnHot() {
    const P = this.pf;
    const n = P.heat++;
    const secs = Math.min(2.4, 0.45 * Math.pow(1.2, n));
    const hp = P.dps * P.speedMul * secs;
    const last = P.hot[P.hot.length - 1];
    P.hot.push({
      hot: true,
      n,
      label: `HOT ${n + 1}`,
      tokens: 0,
      cached: false,
      maxHp: hp,
      hp,
      color: `hsl(${Math.min(55, n * 5)},95%,${Math.min(90, 45 + n * 3.5)}%)`,
      broken: false,
      flash: 0,
      cracks: makeCracks(),
      x: Math.max(this.w + 12, last ? last.x + last.w + 10 : 0),
      w: Math.min(96, 24 + n * 6),
    });
  }

  damageWall(w, dmg) {
    const P = this.pf;
    const before = w.hp;
    w.hp = Math.max(0, w.hp - dmg);
    if (!w.hot) P.crunched += before - w.hp;
    if (w.hp <= 0) this.breakWall(w);
  }

  breakWall(w) {
    if (w.broken) return;
    const P = this.pf;
    if (!w.hot) P.crunched += w.hp;
    w.hp = 0;
    w.broken = true;
    if (w.hot) P.hot.splice(P.hot.indexOf(w), 1);
    const top = this.h * 0.2;
    const bottom = this.h - 18;
    const cx = w.x + w.w / 2;
    const cy = (top + bottom) / 2;
    if (this.scene !== 'prefill') return; // hidden behind another scene: break silently
    if (w.hot) {
      // a HOT wall bursts into embers; the drill goes on into the next one
      const q = Math.min(10, w.n);
      this.spawn(cx, cy, 30 + q * 3, { kind: 'debris', colors: [w.color, '#ff3b5c', '#2b1d4a', '#fff3c4'], speed: 360 + q * 20, size: 4, g: 900, life: 1.4, angle: 0, spread: Math.PI * 1.4, w: w.w, h: bottom - top });
      this.spawn(cx, cy, 16 + q * 2, { colors: ['#fff3c4', '#ffd23f', '#ff8a3d'], speed: 260, g: -60, life: 0.9, size: 2, angle: -Math.PI / 2, spread: 2.2, w: w.w, h: bottom - top });
      this.sfx.wallBreak(false);
      this.shake = Math.max(this.shake, 6 + q * 0.6);
      this.ring(cx, cy, 60 + q * 8, w.color, 0.35, 4);
      this.pop(cx, top - 10, w.label, w.color, 15 + Math.min(8, q));
      return;
    }
    this.spawn(cx, cy, w.cached ? 40 : 34, {
      kind: w.cached ? 'spark' : 'debris',
      colors: w.cached ? [C.cyan, '#fff', '#bdf3ff'] : [w.color, '#2b1d4a', C.ink],
      speed: w.cached ? 300 : 340,
      size: w.cached ? 2 : 4,
      g: w.cached ? 300 : 900,
      life: w.cached ? 0.8 : 1.6,
      angle: 0,
      spread: Math.PI * 1.4,
      w: w.w,
      h: bottom - top,
    });
    this.sfx.wallBreak(w.cached);
    this.shake = Math.max(this.shake, w.cached ? 4 : 11);
    this.pop(cx, top - 10, w.cached ? 'CACHE HIT' : `-${fmt(w.tokens)}`, w.cached ? C.cyan : w.color, 15);
  }

  updatePrefill(dt) {
    const P = this.pf;
    P.walls.forEach((w) => (w.flash = Math.max(0, w.flash - dt * 4)));
    P.hot.forEach((w) => (w.flash = Math.max(0, w.flash - dt * 4)));
    const planned = P.walls.some((w) => !w.broken);
    // past the planned walls and the prefill goes on: three HOT walls are always on the way
    if (!P.done && !planned) while (P.hot.length < 3) this.spawnHot();
    if (P.hot.length) {
      // the drill moves back to 42 % of the width (the view follows it) and the HOT walls line up at its tip,
      // sliding in from the right
      if (!planned) P.drillX += (this.w * 0.42 - P.drillX) * Math.min(1, dt * 1.5);
      let tx = P.drillX + 4;
      for (const w of P.hot) {
        w.x += (tx - w.x) * Math.min(1, dt * 9);
        tx = w.x + w.w + 10;
      }
    }
    const cur = this.prefillWall();
    if (!cur) {
      P.allBroken = true;
      P.drillX += dt * 900;
      return;
    }
    const target = cur.x - 4;
    if (!cur.hot) P.drillX += (target - P.drillX) * Math.min(1, dt * 10);
    if (P.done) {
      P.cascadeT -= dt;
      if (P.cascadeT <= 0) {
        this.breakWall(cur);
        P.cascadeT = 0.08;
      }
      return;
    }
    if (Math.abs(P.drillX - target) > 12) return;
    const dmg = (cur.cached ? cur.maxHp * 4 + 500 : P.dps * P.speedMul) * dt;
    this.damageWall(cur, dmg);
    cur.flash = Math.max(cur.flash, 0.15);
    if (this.scene === 'prefill') {
      if (!cur.cached) this.sfx.grind();
      else this.sfx.wallHit(true);
      const heat = cur.hot ? Math.min(6, 1 + cur.n * 0.5) : 0;
      this.spawn(cur.x, this.h * 0.2 + (this.h - 38 - this.h * 0.2) / 2 + (Math.random() - 0.5) * 16, 2 + Math.round(heat), {
        colors: cur.hot ? ['#fff3c4', '#ffd23f', cur.color] : [C.lemon, C.orange, '#fff'],
        speed: 260 + heat * 30,
        angle: Math.PI,
        spread: 1.6,
        g: 500,
        life: 0.35,
        size: 1.6,
      });
    }
  }

  clickPrefill(x, y, crit) {
    const P = this.pf;
    if (!P) return 0;
    const cur = this.prefillWall();
    const drill = this.econ.effect('drill');
    if (cur) {
      this.damageWall(cur, (cur.maxHp * (cur.hot ? 0.12 : 0.08) + 30) * drill * (crit ? 4 : 1));
      cur.flash = 1;
      this.sfx.wallHit(cur.cached, true);
      this.shake = Math.max(this.shake, crit ? 9 : 4);
    }
    this.spawn(x, y, crit ? 26 : 10, { colors: [C.lemon, C.orange, '#fff'], speed: 300, g: 600, life: 0.5 });
    return Math.ceil(2 * drill);
  }

  drawPrefill(g) {
    const P = this.pf;
    if (!P) return;
    this.layoutWalls();
    const H = this.h;
    const top = H * 0.2;
    const bottom = H - 18;
    const hgt = bottom - top;

    g.fillStyle = 'rgba(255,255,255,0.05)';
    g.fillRect(0, bottom, this.w, 1);

    // HOT walls: lines rush past from right to left (the drill goes forward), and a glow at the tip grows with
    // the heat
    if (P.hot.length && !this.reduceMotion) {
      const heat = Math.min(1, 0.3 + P.heat * 0.07);
      g.save();
      g.globalCompositeOperation = 'lighter';
      const glow = g.createRadialGradient(P.drillX, top + hgt / 2, 0, P.drillX, top + hgt / 2, hgt * (0.5 + heat * 0.4));
      glow.addColorStop(0, `rgba(255,140,60,${0.35 * heat})`);
      glow.addColorStop(1, 'rgba(255,60,40,0)');
      g.fillStyle = glow;
      g.fillRect(0, top - 20, this.w, hgt + 40);
      g.strokeStyle = `rgba(255,190,120,${0.18 + 0.2 * heat})`;
      g.lineWidth = 1.5;
      for (let i = 0; i < 12; i++) {
        const len = 30 + ((i * 37) % 50);
        const x = this.w + 40 - ((this.t * (700 + i * 40) + i * 173) % (this.w + 120));
        const y = top + ((i * 61) % 100) / 100 * hgt;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + len, y);
        g.stroke();
      }
      g.restore();
    }

    for (const w of P.hot.length ? P.walls.concat(P.hot) : P.walls) {
      if (w.broken) continue;
      const dmg = 1 - w.hp / w.maxHp;
      g.save();
      if (w.hot) {
        // a HOT wall: glowing bricks, darker at the back
        const grad = g.createLinearGradient(w.x, 0, w.x + w.w, 0);
        grad.addColorStop(0, '#fff3c4');
        grad.addColorStop(0.15, w.color);
        grad.addColorStop(1, '#4a0f1c');
        g.shadowColor = w.color;
        g.shadowBlur = 10 + Math.min(14, w.n * 1.5);
        g.fillStyle = grad;
        g.fillRect(w.x, top, w.w, hgt);
        g.shadowBlur = 0;
        g.strokeStyle = 'rgba(40,0,10,0.45)';
        g.lineWidth = 1;
        for (let y = top + 14, row = 0; y < bottom; y += 14, row++) {
          g.beginPath();
          g.moveTo(w.x, y);
          g.lineTo(w.x + w.w, y);
          g.stroke();
          const off = row % 2 ? w.w * 0.5 : w.w * 0.25;
          g.beginPath();
          g.moveTo(w.x + off, y - 14);
          g.lineTo(w.x + off, y);
          g.stroke();
        }
      } else if (w.cached) {
        g.fillStyle = 'rgba(79,216,255,0.13)';
        g.fillRect(w.x, top, w.w, hgt);
        g.strokeStyle = 'rgba(79,216,255,0.85)';
        g.lineWidth = 1.5;
        g.strokeRect(w.x + 0.5, top + 0.5, w.w - 1, hgt - 1);
        g.strokeStyle = 'rgba(255,255,255,0.35)';
        g.beginPath();
        g.moveTo(w.x + w.w * 0.2, top + 6);
        g.lineTo(w.x + w.w * 0.75, top + hgt * 0.45);
        g.stroke();
      } else {
        const grad = g.createLinearGradient(w.x, 0, w.x + w.w, 0);
        grad.addColorStop(0, w.color);
        grad.addColorStop(1, '#2a1a4d');
        g.fillStyle = grad;
        g.fillRect(w.x, top, w.w, hgt);
        g.strokeStyle = 'rgba(11,7,23,0.45)';
        g.lineWidth = 1;
        for (let y = top + 14, row = 0; y < bottom; y += 14, row++) {
          g.beginPath();
          g.moveTo(w.x, y);
          g.lineTo(w.x + w.w, y);
          g.stroke();
          const off = row % 2 ? w.w * 0.5 : w.w * 0.25;
          g.beginPath();
          g.moveTo(w.x + off, y - 14);
          g.lineTo(w.x + off, y);
          g.stroke();
        }
      }
      const n = Math.ceil(dmg * w.cracks.length);
      // a HOT wall's cracks glow; on the white-hot ones they are dark, to be seen
      g.strokeStyle = w.hot ? (w.n >= 8 ? '#8a2a10' : '#fff3c4') : w.cached ? 'rgba(255,255,255,0.8)' : '#0b0717';
      g.lineWidth = 1.6;
      for (let i = 0; i < n; i++) {
        const pts = w.cracks[i];
        g.beginPath();
        pts.forEach(([px, py], k) => (k ? g.lineTo(w.x + px * w.w, top + py * hgt) : g.moveTo(w.x + px * w.w, top + py * hgt)));
        g.stroke();
      }
      if (w.flash > 0) {
        g.fillStyle = `rgba(255,255,255,${w.flash * 0.55})`;
        g.fillRect(w.x, top, w.w, hgt);
      }
      // hp bar + labels
      g.fillStyle = 'rgba(255,255,255,0.12)';
      g.fillRect(w.x, top - 8, w.w, 3);
      g.fillStyle = w.cached ? C.cyan : w.color;
      g.fillRect(w.x, top - 8, w.w * (w.hp / w.maxHp), 3);
      g.fillStyle = C.dim;
      g.font = `9px ${FONT_MONO}`;
      g.textAlign = 'center';
      if (!w.hot) g.fillText(fmt(w.tokens), w.x + w.w / 2, top - 13);
      g.translate(w.x + w.w / 2, top + hgt / 2);
      g.rotate(-Math.PI / 2);
      g.font = `${Math.round(clamp(w.w * 0.42, 9, 14))}px ${FONT_DISPLAY}`;
      g.fillStyle = w.cached ? '#dff8ff' : '#0b0717';
      g.textBaseline = 'middle';
      g.fillText(w.cached ? `${w.label} ✧` : w.label, 0, 0);
      g.restore();
    }

    // drill
    const cy = top + hgt / 2;
    const jx = P.done || P.allBroken ? 0 : (Math.random() - 0.5) * 3;
    const tipX = P.drillX + jx;
    g.save();
    g.translate(tipX, cy + (Math.random() - 0.5) * 2);
    g.shadowColor = C.pink;
    g.shadowBlur = 16;
    g.fillStyle = C.pink;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(-44, -15);
    g.lineTo(-44, 15);
    g.closePath();
    g.fill();
    g.shadowBlur = 0;
    g.strokeStyle = '#0b0717';
    g.lineWidth = 2;
    const phase = (this.t * 14) % 1;
    for (let i = 0; i < 4; i++) {
      const x = -44 + ((i + phase) / 4) * 44;
      const hh = 15 * (1 - (x + 44) / 44) + 1;
      g.beginPath();
      g.moveTo(x, -hh);
      g.lineTo(x + 5, hh);
      g.stroke();
    }
    g.fillStyle = C.lemon;
    g.fillRect(-62, -10, 18, 20);
    g.fillStyle = 'rgba(255,225,79,0.5)';
    g.fillRect(-70 - Math.random() * 8, -6, 8, 12);
    g.restore();

    // HUD
    g.textAlign = 'left';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.orange;
    g.fillText('BREAKTHROUGH', 12, 24);
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`CRUNCH ${fmt(P.crunched)} / ${fmt(P.total)} tok · DRILL x${P.speedMul.toFixed(2)}${P.heat ? ` · HOT ${P.heat}` : ''}`, 12, 40);
    if (P.cachedTok) g.fillText(`GLASS ✧ = likely prefix-cache hit (${fmt(P.cachedTok)} tok)`, 12, 53);
    // what a tap does is said under the arena (syncTapHint)
  }

  // ── thinking: deep dive ─────────────────────────────────────────────
  ensureThink() {
    // open / startedAt / blockTok: the thinking block in progress (main.js: thinkStart / thinkEnd) and its tokens
    // spin: the extra turn speed (rad/s) that taps add (THINK_SPIN)
    if (!this.th) this.th = { nodes: [], tokens: 0, text: '', rot: 0, energy: 0, acc: 0, buf: '', seen: new Map(), pending: [], words: [], nextWord: 0, insights: 0, milestone: 0, open: false, startedAt: 0, blockTok: 0, pulseN: 0, coreHit: 0, spin: 0 };
    return this.th;
  }

  // a thinking block began (thinking.start). Its text may never come (Opus 5.5 sends none): then the scene
  // shows how long it has been thinking instead of a growing constellation
  // since: seconds it has already been thinking (joining a running turn); text: some of its text came already
  thinkStart({ since = 0, text = false } = {}) {
    const T = this.ensureThink();
    if (T.open) return;
    T.open = true;
    T.startedAt = this.t - since;
    T.blockTok = text ? 1 : 0;
    T.pulseN = Math.floor(since / 2.5);
  }

  thinkEnd() {
    const T = this.th;
    if (!T || !T.open) return;
    T.open = false;
    T.lastSecs = this.t - T.startedAt;
  }

  // the block in progress has sent no text so far
  get thinkBlind() {
    const T = this.th;
    return !!(T && T.open && T.blockTok === 0);
  }

  // pull content words out of the reasoning stream: kanji compounds, katakana words,
  // identifiers / paths. Only words that are already complete (not cut at the chunk edge).
  harvestWords(T) {
    const STOP = new Set(['that', 'this', 'with', 'from', 'have', 'will', 'then', 'them', 'what', 'when', 'which', 'there', 'their', 'about', 'would', 'could', 'should', 'into', 'your', 'just', 'like', 'more', 'some', 'also', 'need', 'make', 'want']);
    const re = /[\u4E00-\u9FFF\u3005]{2,}|[\u30A0-\u30FF\u30FC]{3,}|[A-Za-z_][A-Za-z0-9_./-]{3,}/g;
    let m;
    let consumed = 0;
    while ((m = re.exec(T.buf))) {
      const end = m.index + m[0].length;
      if (end >= T.buf.length) break; // may continue in the next chunk
      consumed = end;
      const w = m[0].replace(/[./-]+$/, '');
      if (w.length < 2 || STOP.has(w.toLowerCase())) continue;
      const last = T.seen.get(w);
      if (last != null && this.t - last < 8) continue;
      T.seen.set(w, this.t);
      T.pending.push(w.length > 18 ? `${w.slice(0, 17)}…` : w);
    }
    if (consumed) T.buf = T.buf.slice(consumed);
    if (T.buf.length > 80) T.buf = T.buf.slice(-40);
    if (T.pending.length > 12) T.pending.splice(0, T.pending.length - 12);
    if (T.seen.size > 300) T.seen = new Map([...T.seen].slice(-150));
  }

  thinkDelta(text, tok) {
    const T = this.ensureThink();
    if (!T.open) this.thinkStart();
    T.blockTok += tok;
    T.tokens += tok;
    T.text = (T.text + text).slice(-320);
    T.buf += text;
    this.harvestWords(T);
    T.energy = Math.min(1, T.energy + tok * 0.035);
    // insight milestones: thresholds double so long reasoning doesn't spam
    const MS = [120, 360, 800, 1600, 3200];
    if (T.milestone < MS.length && T.tokens >= MS[T.milestone]) {
      const NAMES = ['INSIGHT!', 'DEEP INSIGHT!!', 'EPIPHANY!!!', 'GALAXY BRAIN!!!', 'ENLIGHTENMENT!!!!'];
      const LV = [1, 1, 2, 2, 3];
      const i = T.milestone++;
      const R = Math.min(this.w * 0.42, this.h * 0.42);
      this.celebrate(LV[i], NAMES[i], { sub: `${fmt(T.tokens)} tok · ${T.insights} ideas`, color: C.grape, x: this.w / 2, y: this.h * 0.5, kind: 'think' });
      this.ring(this.w / 2, this.h * 0.5, R, C.grape, 0.5, 5);
    }
    T.acc += tok;
    let spawned = 0;
    while (T.acc >= 2 && spawned < 4) {
      T.acc -= 2;
      spawned++;
      const u = Math.random() * 2 - 1;
      const a = Math.random() * TAU;
      const r = 0.3 + Math.random() * 0.7;
      const s = Math.sqrt(1 - u * u);
      T.nodes.push({ x: r * s * Math.cos(a), y: r * u, z: r * s * Math.sin(a), born: this.t, color: pick([C.cyan, C.grape, C.mint, C.pink, '#ffffff']), sx: 0, sy: 0, p: 1 });
      if (T.nodes.length > 240) T.nodes.shift();
      if (this.scene === 'think') this.sfx.thinkDrop();
    }
  }

  updateThink(dt) {
    const T = this.th;
    T.rot += dt * (0.22 + T.energy * 0.9 + T.spin);
    T.spin *= Math.pow(0.5, dt / THINK_SPIN.half);
    T.energy *= Math.pow(0.55, dt);
    T.coreHit = Math.max(0, T.coreHit - dt * 3);
    // thinking without text: the core keeps breathing, and every 2.5 s a pulse (a soft ping and a ring)
    if (this.thinkBlind && this.scene === 'think') {
      const el = this.t - T.startedAt;
      if (!this.reduceMotion) T.energy = Math.max(T.energy, 0.22 + 0.12 * Math.sin(el * 2.4));
      const n = Math.floor(el / 2.5);
      if (n > T.pulseN) {
        T.pulseN = n;
        this.sfx.thinkPulse(n);
        if (!this.reduceMotion) this.ring(this.w / 2, this.h * 0.5, Math.min(this.w, this.h) * 0.36, C.grape, 1.1, 2);
      }
    }
    if (this.scene === 'think') this.sfx.humLevel(T.energy, T.spin / THINK_SPIN.max);
    // release harvested words one at a time; they spiral into the core and get absorbed
    if (T.pending.length && this.t >= T.nextWord && T.words.length < 9) {
      T.nextWord = this.t + 0.22;
      T.words.push({ text: T.pending.shift(), a: Math.random() * TAU, born: this.t, dur: 1.6 + Math.random() * 0.6, spin: (Math.random() < 0.5 ? -1 : 1) * (1.2 + Math.random()), color: pick([C.cyan, C.mint, C.lemon, C.pink, '#ffffff']) });
    }
    for (let i = T.words.length - 1; i >= 0; i--) {
      const w = T.words[i];
      if (this.t - w.born < w.dur) continue;
      T.words.splice(i, 1);
      T.insights++;
      T.energy = Math.min(1, T.energy + 0.25);
      if (this.scene === 'think') {
        this.sfx.thinkAbsorb();
        this.spawn(this.w / 2, this.h * 0.5, 10, { colors: [w.color, '#fff'], speed: 160, g: 0, life: 0.5 });
      }
    }
  }

  // a star near the finger pops (worth 2); anywhere else the tap goes to the core in the middle, which flares.
  // Every tap also spins the network faster (THINK_SPIN); when the taps stop it slows down again.
  clickThink(x, y) {
    const T = this.ensureThink();
    T.spin = Math.min(this.reduceMotion ? 1 : THINK_SPIN.max, T.spin + THINK_SPIN.add + T.spin * THINK_SPIN.grow);
    let best = -1;
    let bd = 34 * 34;
    T.nodes.forEach((n, i) => {
      const d = (n.sx - x) ** 2 + (n.sy - y) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    const insight = this.econ.effect('insight');
    if (best < 0) {
      const cx = this.w / 2;
      const cy = this.h * 0.5;
      T.energy = Math.min(1, T.energy + 0.2);
      T.coreHit = 1;
      this.spawn(cx, cy, 14, { colors: [C.grape, C.cyan, '#fff'], speed: 200, g: 0, life: 0.5 });
      if (!this.reduceMotion) this.ring(cx, cy, Math.min(this.w, this.h) * 0.25, C.grape, 0.4, 3);
      return { base: Math.ceil(2 * insight) };
    }
    const n = T.nodes.splice(best, 1)[0];
    this.spawn(n.sx, n.sy, 16, { colors: [n.color, '#fff'], speed: 180, g: 0, life: 0.6 });
    this.sfx.pop();
    return { base: Math.ceil(3 * insight) };
  }

  drawThink(g) {
    const T = this.th;
    if (!T) return;
    const { w: W, h: H } = this;
    const cx = W / 2;
    const cy = H * 0.5;
    const R = Math.min(W * 0.42, H * 0.42);
    const pulse = 0.85 + T.energy * 0.5 + 0.06 * Math.sin(this.t * 4);

    const glow = g.createRadialGradient(cx, cy, 0, cx, cy, R * 0.75 * pulse);
    glow.addColorStop(0, 'rgba(163,123,255,0.55)');
    glow.addColorStop(0.4, 'rgba(163,123,255,0.12)');
    glow.addColorStop(1, 'rgba(163,123,255,0)');
    g.fillStyle = glow;
    g.fillRect(0, 0, W, H);

    g.save();
    g.strokeStyle = 'rgba(163,123,255,0.18)';
    g.lineWidth = 1;
    for (let i = 0; i < 2; i++) {
      g.beginPath();
      g.ellipse(cx, cy, R * (0.9 - i * 0.25), R * 0.22, T.rot * (i ? -0.7 : 0.5) + i, 0, TAU);
      g.stroke();
    }
    g.restore();

    const cosR = Math.cos(T.rot);
    const sinR = Math.sin(T.rot);
    const tilt = 0.42;
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);
    for (const n of T.nodes) {
      const x1 = n.x * cosR - n.z * sinR;
      const z1 = n.x * sinR + n.z * cosR;
      const y1 = n.y * cosT - z1 * sinT;
      const z2 = n.y * sinT + z1 * cosT;
      n.p = 2.4 / (2.4 + z2);
      n.sx = cx + x1 * R * n.p;
      n.sy = cy + y1 * R * n.p;
    }
    g.save();
    g.globalCompositeOperation = 'lighter';
    // spun fast by taps: each star leaves a streak back along its turn
    if (T.spin > 1.2 && !this.reduceMotion && T.nodes.length) {
      const lag = Math.min(0.7, T.spin * 0.06);
      const cosB = Math.cos(T.rot - lag);
      const sinB = Math.sin(T.rot - lag);
      g.strokeStyle = `rgba(200,180,255,${Math.min(0.5, (T.spin - 1.2) * 0.08)})`;
      g.lineWidth = 1.5;
      g.beginPath();
      for (const n of T.nodes) {
        const x1 = n.x * cosB - n.z * sinB;
        const z1 = n.x * sinB + n.z * cosB;
        const y1 = n.y * cosT - z1 * sinT;
        const p = 2.4 / (2.4 + n.y * sinT + z1 * cosT);
        g.moveTo(n.sx, n.sy);
        g.lineTo(cx + x1 * R * p, cy + y1 * R * p);
      }
      g.stroke();
    }
    g.lineWidth = 1;
    for (let i = 1; i < T.nodes.length; i++) {
      const a = T.nodes[i];
      const b = T.nodes[i - 1];
      g.strokeStyle = `rgba(160,200,255,${0.22 * a.p})`;
      g.beginPath();
      g.moveTo(a.sx, a.sy);
      g.lineTo(b.sx, b.sy);
      g.stroke();
      if (i % 3 === 0 && i >= 3) {
        const c = T.nodes[i - 3];
        g.strokeStyle = `rgba(255,120,200,${0.12 * a.p})`;
        g.beginPath();
        g.moveTo(a.sx, a.sy);
        g.lineTo(c.sx, c.sy);
        g.stroke();
      }
    }
    for (const n of T.nodes) {
      const age = this.t - n.born;
      if (age < 0.35) {
        g.strokeStyle = `rgba(255,255,255,${0.5 * (1 - age / 0.35)})`;
        g.beginPath();
        g.moveTo(cx, cy);
        g.lineTo(n.sx, n.sy);
        g.stroke();
      }
      const size = (1.1 + 1.9 * n.p) * (age < 0.3 ? 1 + (1 - age / 0.3) * 3 : 1);
      g.fillStyle = n.color;
      g.globalAlpha = 0.55 + 0.45 * n.p;
      g.beginPath();
      g.arc(n.sx, n.sy, size, 0, TAU);
      g.fill();
    }
    g.restore();

    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(cx, cy, 4 + T.energy * 7 + T.coreHit * 5 + T.spin * 0.6, 0, TAU);
    g.fill();

    // a thinking block that sends no text: how long it has been thinking (the seconds only)
    if (this.thinkBlind) {
      const el = this.t - T.startedAt;
      g.save();
      if (!this.reduceMotion) {
        // a slow sweep around the core: it is still at work
        g.strokeStyle = 'rgba(163,123,255,0.7)';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(cx, cy, R * 0.32, el * 1.6, el * 1.6 + Math.PI * 0.6);
        g.stroke();
      }
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.font = `${Math.round(clamp(H * 0.075, 16, 26))}px ${FONT_DISPLAY}`;
      g.fillStyle = C.ink;
      g.fillText(`${el.toFixed(el < 10 ? 1 : 0)}s`, cx, cy + R * 0.32 + Math.round(clamp(H * 0.075, 16, 26)) + 6);
      g.restore();
    }

    // insight words spiralling into the core (the model's actual vocabulary)
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const w of T.words) {
      const k = clamp((this.t - w.born) / w.dur, 0, 1);
      const rr = R * 1.25 * (1 - ease(k)) + 6;
      const ang = w.a + w.spin * k * 2.2;
      const x = cx + Math.cos(ang) * rr;
      const y = cy + Math.sin(ang) * rr * 0.72;
      const alpha = Math.min(1, k / 0.12) * (k > 0.85 ? (1 - k) / 0.15 : 1);
      g.globalAlpha = alpha * 0.35;
      g.strokeStyle = w.color;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(cx + (x - cx) * 0.6, cy + (y - cy) * 0.6);
      g.stroke();
      g.globalAlpha = alpha;
      g.font = `${Math.round(10 + 5 * (1 - k))}px ${FONT_MONO}`;
      g.shadowColor = w.color;
      g.shadowBlur = 10;
      g.fillStyle = w.color;
      g.fillText(w.text, x, y);
      g.shadowBlur = 0;
    }
    g.restore();

    g.textAlign = 'left';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.grape;
    g.fillText('DEEP DIVE', 12, 24);
    g.textAlign = 'right';
    g.font = `11px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    g.fillText(`${fmt(T.tokens)} tok · ${T.insights} IDEAS`, W - 12, 24);

    // thought ticker
    const line = T.text.replace(/\s+/g, ' ');
    g.font = `11px ${FONT_MONO}`;
    g.textAlign = 'right';
    g.fillStyle = 'rgba(246,239,255,0.75)';
    let s = line;
    while (s.length > 1 && g.measureText(s).width > W - 30) s = s.slice(1);
    g.fillText(s, W - 12, H - 14);
    const fade = g.createLinearGradient(0, 0, W * 0.35, 0);
    fade.addColorStop(0, C.bg);
    fade.addColorStop(1, 'rgba(14,10,28,0)');
    g.fillStyle = fade;
    g.fillRect(0, H - 28, W * 0.35, 20);
  }

  // ── decode: loot stream ─────────────────────────────────────────────
  // Output glyphs rain down and turn into coins when they hit the pile.
  // A jackpot gauge fills toward the next payout (anticipation), rare lucky
  // gems drop at random (variable reward), and when the pile gets too tall
  // it CASHES OUT into the Cr counter.
  ensureWrite() {
    if (!this.wr) {
      this.wr = { falling: [], coins: [], cols: new Float32Array(48), tokens: 0, hist: [], loot: 0, lootShown: 0, nextJackpot: 90, lastJackpot: 0, jackpots: 0, cashouts: 0, glow: 0 };
    }
    return this.wr;
  }

  // stage a full-screen celebration (main.js) at an arena-local point
  // a banner, bursts over the page and a sound at the arena (main.js celebrate). Not while the DIFF panel covers the
  // arena: they were drawn over the diff being read (the Cr it pays still comes: loot)
  celebrate(level, title, opts = {}) {
    if (!this.onCelebrate || this.covered) return;
    const r = this.c.getBoundingClientRect();
    this.onCelebrate(level, title, { ...opts, x: opts.x != null ? r.left + opts.x : undefined, y: opts.y != null ? r.top + opts.y : undefined });
  }

  loot(amount, x, y, count = 6, color = C.lemon) {
    if (this.onLoot && amount > 0) this.onLoot({ amount, x, y, count, color });
  }

  textDelta(text, tok, dopa = 0) {
    const Wr = this.ensureWrite();
    Wr.tokens += tok;
    Wr.loot += dopa;
    Wr.hist.push([this.t, tok]);
    const chars = Array.from(text).filter((c) => c.trim());
    for (let i = 0; i < Math.min(chars.length, 5); i++) {
      Wr.falling.push({ ch: chars[i], x: 0.06 + Math.random() * 0.88, y: -14 - Math.random() * 30, vy: 30 + Math.random() * 60, color: pick([C.mint, C.cyan, C.ink]), lucky: false });
    }
    if (Math.random() < 0.005) Wr.falling.push({ ch: '✦', x: 0.1 + Math.random() * 0.8, y: -20, vy: 10, color: C.grape, lucky: true });
    if (Wr.falling.length > 220) Wr.falling.splice(0, Wr.falling.length - 220);
    if (Wr.tokens >= Wr.nextJackpot) this.jackpot();
  }

  jackpot() {
    const Wr = this.wr;
    Wr.jackpots++;
    Wr.lastJackpot = Wr.nextJackpot;
    Wr.nextJackpot += 90 + Wr.jackpots * 30;
    Wr.glow = 1;
    const x = this.w / 2;
    const y = this.h * 0.42;
    this.sfx.jackpot();
    this.shake = Math.max(this.shake, 8);
    this.pop(x, y, `JACKPOT ×${Wr.jackpots}`, C.lemon, 26);
    // each jackpot in a turn escalates: JACKPOT → DOUBLE → TRIPLE → ...
    const JP = ['JACKPOT!', 'DOUBLE JACKPOT!!', 'TRIPLE JACKPOT!!!'];
    this.celebrate(Math.min(4, 1 + Wr.jackpots), JP[Wr.jackpots - 1] || `JACKPOT ×${Wr.jackpots}!!!!`, { sub: `+${fmt(Math.ceil(15 * Wr.jackpots * this.econ.effect('dividend')))} ◆`, color: '#ffd23f', rainbow: Wr.jackpots >= 4, x, y, kind: 'money' });
    this.spawn(x, y, 50, { colors: [C.lemon, '#fff3a8', C.orange], speed: 420, g: 600, life: 1.4, kind: 'coin' });
    this.spawn(x, y, 30, { colors: [C.lemon, '#fff'], speed: 300, g: 100, life: 0.8 });
    this.loot(Math.ceil(15 * Wr.jackpots * this.econ.effect('dividend')), x, y, 12);
  }

  luckyLand(x, y) {
    this.sfx.lucky();
    this.pop(x, y - 18, 'LUCKY ✦ ×10', C.grape, 20);
    this.celebrate(2, 'LUCKY!', { sub: '✦ ×10', color: C.grape, x, y, kind: 'money' });
    this.spawn(x, y, 40, { colors: [C.grape, C.pink, '#fff'], speed: 300, g: 100, life: 0.9 });
    this.loot(Math.ceil(10 * this.econ.effect('dividend')), x, y, 6, C.grape);
  }

  cashOut() {
    const Wr = this.wr;
    const n = Wr.coins.length;
    Wr.cashouts++;
    const bonus = Math.ceil(n * 0.5 * this.econ.effect('dividend'));
    this.sfx.cashOut(Math.min(2, n / 300));
    for (const c of Wr.coins.filter((_, k) => k % 4 === 0)) {
      this.spawn(c.x * this.w, c.y, 1, { colors: ['#ffd23f', '#fff3a8'], speed: 380, g: -120, life: 1.0, kind: 'coin', angle: -Math.PI / 2, spread: 1.4 });
    }
    Wr.coins = [];
    Wr.cols.fill(0);
    Wr.glow = 1;
    this.pop(this.w / 2, this.h * 0.45, `CASH OUT! +${fmt(bonus)}`, C.lemon, 24);
    this.celebrate(3, 'CASH OUT!', { sub: `+${fmt(bonus)} ◆`, color: '#ffd23f', x: this.w / 2, y: this.h * 0.6, kind: 'money' });
    this.shake = Math.max(this.shake, 10);
    this.loot(bonus, this.w / 2, this.h * 0.7, 20);
  }

  updateWrite(dt) {
    const Wr = this.wr;
    const COLS = Wr.cols.length;
    const floorY = this.h - 18;
    Wr.glow = Math.max(0, Wr.glow - dt * 1.4);
    Wr.lootShown += (Wr.loot - Wr.lootShown) * Math.min(1, dt * 6);
    for (let i = Wr.falling.length - 1; i >= 0; i--) {
      const f = Wr.falling[i];
      f.vy += 900 * dt;
      f.y += f.vy * dt;
      const col = clamp(Math.floor(f.x * COLS), 0, COLS - 1);
      const topY = floorY - Wr.cols[col];
      if (f.y < topY) continue;
      Wr.falling.splice(i, 1);
      const cx = (col + 0.5) / COLS;
      if (f.lucky) {
        this.luckyLand(cx * this.w, topY);
        continue;
      }
      Wr.coins.push({ x: cx + (Math.random() - 0.5) * 0.014, y: topY, tilt: (Math.random() - 0.5) * 0.5, shade: Math.random(), born: this.t });
      Wr.cols[col] += 6;
      if (col > 0) Wr.cols[col - 1] = Math.max(Wr.cols[col - 1], Wr.cols[col] - 10);
      if (col < COLS - 1) Wr.cols[col + 1] = Math.max(Wr.cols[col + 1], Wr.cols[col] - 10);
      if (this.scene === 'write') {
        this.sfx.coinLand();
        if (Math.random() < 0.3) this.spawn(cx * this.w, topY, 2, { colors: [C.lemon, '#fff'], speed: 120, g: 400, life: 0.35, size: 1.4 });
      }
    }
    Wr.hist = Wr.hist.filter(([t]) => this.t - t < 1.2);
    let peak = 0;
    for (let i = 0; i < COLS; i++) peak = Math.max(peak, Wr.cols[i]);
    Wr.peak = peak;
    if (peak > this.cashLine()) this.cashOut();
    if (Wr.coins.length > 1400) Wr.coins.splice(0, 300);
  }

  // pile height (px above the floor) that triggers a cash out
  cashLine() {
    return Math.max(60, (this.h - 90) * 0.3);
  }

  // the coins fall onto the hoard (they count toward the CASH OUT line); the coin sound is the TAP RUSH's
  clickWrite(x, y) {
    const Wr = this.ensureWrite();
    this.spawn(x, y, 10, { colors: [C.mint, C.lemon], speed: 260, g: 700, life: 0.6 });
    for (let i = 0; i < 2; i++) Wr.falling.push({ ch: '◆', x: clamp(x / this.w + (Math.random() - 0.5) * 0.06, 0.04, 0.96), y, vy: -120 - Math.random() * 80, color: C.lemon, lucky: false }); // i18n-ok: a coin glyph
    return this.tapBase();
  }

  drawWrite(g) {
    const Wr = this.wr;
    if (!Wr) return;
    const { w: W, h: H } = this;
    if (Wr.glow > 0) {
      const rg = g.createRadialGradient(W / 2, H, 10, W / 2, H, H * 0.9);
      rg.addColorStop(0, `rgba(255,210,63,${0.35 * Wr.glow})`);
      rg.addColorStop(1, 'rgba(255,210,63,0)');
      g.fillStyle = rg;
      g.fillRect(0, 0, W, H);
    }
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(0, H - 18, W, 1);

    // cash-out line: pulses harder as the hoard gets close
    const lineY = H - 18 - this.cashLine();
    const close = clamp((Wr.peak || 0) / this.cashLine(), 0, 1);
    g.save();
    g.setLineDash([6, 6]);
    g.lineDashOffset = -this.t * 20;
    g.strokeStyle = close > 0.75 ? C.lemon : 'rgba(255,225,79,0.35)';
    g.globalAlpha = close > 0.75 ? 0.6 + 0.4 * Math.sin(this.t * 14) : 0.7;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(0, lineY);
    g.lineTo(W, lineY);
    g.stroke();
    g.restore();
    g.textAlign = 'right';
    g.font = `9px ${FONT_DISPLAY}`;
    g.fillStyle = close > 0.75 ? C.lemon : 'rgba(255,225,79,0.55)';
    g.fillText(`CASH OUT ${Math.round(close * 100)}%`, W - 10, lineY - 5);

    // the hoard
    const SHADES = ['#e09f1c', '#f5b82e', '#ffd23f'];
    g.lineWidth = 0.8;
    g.strokeStyle = '#7a4d00';
    for (const c of Wr.coins) {
      const pop = Math.min(1, (this.t - c.born) / 0.1);
      g.fillStyle = SHADES[Math.floor(c.shade * 3)];
      g.beginPath();
      g.ellipse(c.x * W, c.y - 2, 5.5 * (0.5 + 0.5 * pop), 2.5, c.tilt, 0, TAU);
      g.fill();
      g.stroke();
    }
    // fresh coins glint
    g.fillStyle = '#fff';
    for (let i = Math.max(0, Wr.coins.length - 30); i < Wr.coins.length; i++) {
      const c = Wr.coins[i];
      const a = 1 - (this.t - c.born) / 0.5;
      if (a <= 0) continue;
      g.globalAlpha = a;
      g.fillRect(c.x * W - 1, c.y - 4, 2, 2);
    }
    g.globalAlpha = 1;

    // falling glyphs turn gold as they near the hoard
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    const COLS = Wr.cols.length;
    for (const f of Wr.falling) {
      const col = clamp(Math.floor(f.x * COLS), 0, COLS - 1);
      const near = clamp(1 - (H - 18 - Wr.cols[col] - f.y) / 70, 0, 1);
      g.font = `${f.lucky ? 22 : 15}px ${f.lucky ? FONT_DISPLAY : FONT_MONO}`;
      g.shadowColor = f.lucky ? C.grape : near > 0.4 ? C.lemon : C.mint;
      g.shadowBlur = f.lucky ? 16 : 8;
      g.fillStyle = f.lucky ? C.grape : near > 0.4 ? C.lemon : f.color;
      g.fillText(f.ch, f.x * W, f.y);
    }
    g.shadowBlur = 0;

    // HUD: title, loot counter, jackpot gauge, speedometer
    const tps = Wr.hist.reduce((a, [, n]) => a + n, 0) / 1.2;
    g.textAlign = 'left';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.mint;
    g.fillText('LOOT STREAM', 12, 24);
    g.font = `22px ${FONT_DISPLAY}`;
    g.fillStyle = C.lemon;
    g.fillText(`◆ +${fmt(Wr.lootShown)}`, 12, 52);
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`OUT ${fmt(Wr.tokens)} tok${Wr.jackpots ? ` · JACKPOT ×${Wr.jackpots}` : ''}${Wr.cashouts ? ` · CASH OUT ×${Wr.cashouts}` : ''}`, 12, 68);

    const gx0 = 12;
    const gx1 = W - 96;
    const gy = 80;
    const k = clamp((Wr.tokens - Wr.lastJackpot) / (Wr.nextJackpot - Wr.lastJackpot), 0, 1);
    const hot = k > 0.8;
    const jit = hot ? (Math.random() - 0.5) * 2 * (k - 0.8) * 5 : 0;
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(gx0, gy + jit, gx1 - gx0, 6);
    const jg = g.createLinearGradient(gx0, 0, gx1, 0);
    jg.addColorStop(0, C.lemon);
    jg.addColorStop(1, C.orange);
    g.fillStyle = jg;
    g.fillRect(gx0, gy + jit, (gx1 - gx0) * k, 6);
    g.font = `9px ${FONT_DISPLAY}`;
    g.fillStyle = hot ? (Math.sin(this.t * 20) > 0 ? C.lemon : C.orange) : C.dim;
    g.textAlign = 'right';
    g.fillText(hot ? 'JACKPOT!?' : `NEXT JACKPOT ${fmt(Math.max(0, Wr.nextJackpot - Wr.tokens))} tok`, gx1, gy - 4);

    const sx = W - 46;
    const sy = 46;
    g.lineWidth = 5;
    g.lineCap = 'round';
    g.strokeStyle = 'rgba(255,255,255,0.1)';
    g.beginPath();
    g.arc(sx, sy, 28, Math.PI * 0.8, Math.PI * 2.2);
    g.stroke();
    g.strokeStyle = tps > 60 ? C.pink : tps > 30 ? C.lemon : C.mint;
    g.beginPath();
    g.arc(sx, sy, 28, Math.PI * 0.8, Math.PI * 0.8 + Math.PI * 1.4 * clamp(tps / 90, 0, 1));
    g.stroke();
    g.textAlign = 'center';
    g.font = `15px ${FONT_DISPLAY}`;
    g.fillStyle = C.ink;
    g.fillText(Math.round(tps), sx, sy + 4);
    g.font = `8px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText('tok/s', sx, sy + 16);
  }

  // ── tools: skill cast (spell theater) ───────────────────────────────
  // Tool calls queue up and take the stage one at a time:
  //   SUMMON  the card rises from a portal whose colour foretells the rarity
  //           (high tiers sometimes start low and upgrade: "RARITY UP!")
  //   REVEAL  flip + slam; NEW CARD / CARD LV UP are celebrated
  //   WORK    the card becomes the caster on the left and channels into the stage,
  //           where a tool-specific act loops with a beat while the tool runs
  //           (sonar, page flips, lens scan, terminal, anvil, summoning circle...).
  //           An active-reload needle on the caster ring pays GOOD / PERFECT clicks.
  //   PAYOFF  the real output is revealed item by item with accelerating, climbing
  //           ticks until it all snaps into order and a stamp lands; loot pays out then
  //   EXIT    the card files into the deck
  // A backlog speeds the theater up so fast bursts still read as rapid combos.
  toolCall(ev, info = {}) {
    const T = this.tl;
    // a skill's use shows the skill's card: its name, LV and uses (the server counts them, server/skills/usage.js)
    const sk = ev.skill && ev.skill.name ? ev.skill : null;
    const r = sk ? skillRarity(sk) : rarityOf(ev.name);
    let args = {};
    try {
      args = typeof ev.args === 'string' ? JSON.parse(ev.args || '{}') : ev.args || {};
    } catch {
      args = {};
    }
    const pending = T.queue.length > 0 || (T.cur && !T.cur.result);
    T.chain = this.t - T.lastResultAt < 1.2 || pending ? T.chain + 1 : 1;
    T.multi = this.t - T.lastCallAt < 0.35 ? T.multi + 1 : 1;
    T.lastCallAt = this.t;
    const label = argsLabel(ev.args);
    T.queue.push({
      id: ev.id,
      name: sk ? sk.name : ev.name,
      skill: sk,
      label,
      args,
      r,
      kind: actKind(ev.name),
      equip: ev.equip || null, // the equipment it came from: emblem and inner frame on the card
      art: ev.card && ev.card.art ? cardArt(ev.card.art) : null,
      created: this.t,
      phase: 'queued',
      summonDur: [0.25, 0.32, 0.42, 0.55, 0.75, 0.95][r.tier],
      fake: r.tier >= 3 && Math.random() < 0.4 ? { from: Math.max(1, r.tier - 1 - Math.floor(Math.random() * 2)), at: 0, done: false } : null,
      result: null,
      needle: Math.random() * TAU,
      omega: 3.2,
      zone: { a: Math.random() * TAU, w: 0.95, core: 0.32 },
      charge: 0,
      streak: 0,
      lockUntil: 0,
      level: sk ? sk.level || 0 : info.level || 0,
      isNew: sk ? false : !!info.isNew,
      levelUp: sk ? !!sk.levelUp : !!info.levelUp,
      uses: sk ? sk.uses || 0 : info.uses || 0,
      runes: `${ev.name}${label}`.replace(/\s+/g, '').slice(0, 26) || '◆◆◆◆',
      cracks: makeCracks(),
      chain: T.chain,
      multi: T.multi,
      kick: 0,
      act: null,
      px: 0,
      py: 0,
      ts: 1,
    });
    // a backlog that never gets stage time settles silently
    while (T.queue.length > 8) this.settleCard(T.queue.find((c) => c.result) || T.queue[0]);
  }

  toolResult(ev) {
    const T = this.tl;
    const card = [T.cur, ...T.queue].find((c) => c && c.id === ev.id && !c.result);
    if (card) card.result = { ok: !!ev.ok, summary: String(ev.summary || ''), output: String(ev.output || ''), at: this.t };
  }

  settleCard(c) {
    const T = this.tl;
    const i = T.queue.indexOf(c);
    if (i >= 0) T.queue.splice(i, 1);
    if (T.cur === c) T.cur = null;
    T.inv.push({ r: c.r, ok: !c.result || c.result.ok, born: this.t, level: c.level, skill: !!c.skill });
    if (T.inv.length > 16) T.inv.shift();
  }

  // particle that streams inward toward (cx, cy)
  inward(cx, cy, dist, color, life = 0.35, size = 2) {
    const a = Math.random() * TAU;
    const d = dist * (0.8 + Math.random() * 0.4);
    this.parts.push({ x: cx + Math.cos(a) * d, y: cy + Math.sin(a) * d, vx: (-Math.cos(a) * d) / life, vy: (-Math.sin(a) * d) / life, life, max: life, size, color, g: 0, kind: 'spark', rot: 0, vr: 0 });
  }

  // particle flowing from the caster into the stage
  stream(x0, y0, x1, y1, color) {
    const life = 0.32 + Math.random() * 0.12;
    const jy = (Math.random() - 0.5) * 40;
    this.parts.push({ x: x0, y: y0 + jy * 0.2, vx: (x1 - x0) / life, vy: (y1 + jy - y0) / life, life, max: life, size: 1.8, color, g: 0, kind: 'spark', rot: 0, vr: 0 });
  }

  // real results are still waiting to be shown (whatever scene is up right now)
  theaterBusy() {
    const T = this.tl;
    return !!((T.cur && T.cur.phase !== 'exit') || T.queue.some((c) => c.result));
  }

  get theaterSpeed() {
    return Math.min(3, 1 + 0.7 * this.tl.queue.length);
  }

  // the caster stands far enough from the left edge for its whole needle ring (on a phone 17 % of the width is not)
  casterPos() {
    const R = this.castRing();
    return { x: Math.max(this.w * 0.17, R + this.needleWidth(R) + 14), y: this.h * 0.54 };
  }

  stageBox() {
    const R = this.castRing();
    const x = Math.max(this.w * 0.34, this.casterPos().x + R + this.needleWidth(R) + 16);
    const y = 40;
    const w = this.w - x - 12;
    const h = this.h - y - 40;
    return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
  }

  cardSize() {
    const s = clamp((this.h - 70) / 190, 0.5, 0.85);
    return { cw: 118 * s, ch: 156 * s };
  }

  // the caster's ring (the needle game): at least 42 px, so it reads on a phone
  castRing() {
    const { ch } = this.cardSize();
    return Math.max(42, Math.min(ch * 0.72, this.w * 0.17));
  }

  focusCast() {
    const c = this.tl.cur;
    return c && (c.phase === 'work' || c.phase === 'payoff') ? c : null;
  }

  startCard(c) {
    // cards whose tool already finished are recaps: play them brisker
    const ts = Math.min(3.5, this.theaterSpeed * (c.result ? 1.5 : 1));
    const p = this.casterPos();
    c.px = p.x;
    c.py = p.y;
    c.ts = ts;
    c.phase = 'summon';
    c.born = this.t;
    c.revealAt = this.t + c.summonDur / ts;
    c.workAt = c.revealAt + 0.3 / ts;
    if (c.fake) c.fake.at = this.t + (c.summonDur / ts) * 0.6;
    c.act = createAct(c, {
      sfx: this.sfx,
      spawn: (x, y, n, o) => this.spawn(x, y, n, o),
      pop: (x, y, s, col, size) => this.pop(x, y, s, col, size),
      beat: (power) => {
        c.kick = Math.max(c.kick, power);
      },
      complete: (ok) => this.completeCard(c, ok),
    });
    this.sfx.summonCharge(c.fake ? c.fake.from : c.r.tier, c.summonDur / ts);
    if (c.chain >= 2) {
      this.pop(this.w * 0.62, 30, `CHAIN ×${c.chain}`, C.cyan, 18);
      this.sfx.chain(c.chain);
    }
    if (c.multi >= 2) this.pop(this.w * 0.62, 52, `MULTICAST ×${c.multi}`, C.pink, 20);
  }

  // the stamp landed: the card fires its spell (castSpell), which pays out where it lands
  completeCard(c, ok) {
    const T = this.tl;
    T.lastResultAt = this.t;
    const b = this.stageBox();
    if (ok) {
      const res = c.result;
      const bytes = res.output.length;
      const el = Math.max(0, res.at - (c.workStart || res.at));
      const over = el > 3 ? 1 + Math.min(2, (el - 3) * 0.2) : 1;
      const castM = castMult(T.cast.steps); // the CAST CHAIN raises every card's release too
      const mult = (1 + 0.5 * c.charge) * (1 + 0.15 * (c.chain - 1)) * over * castM;
      const size = Math.min(1, Math.log2(1 + bytes / 64) / 8);
      const amount = Math.ceil((3 + Math.log2(1 + bytes / 64)) * this.econ.effect('dividend') * mult);
      this.ring(c.px, c.py, 70, c.r.color, 0.35, 4);
      const tags = [c.charge >= 0.5 ? `CHARGE ×${(1 + 0.5 * c.charge).toFixed(1)}` : '', over > 1 ? `OVERCHANNEL ×${over.toFixed(1)}` : '', c.chain >= 2 ? `CHAIN ×${(1 + 0.15 * (c.chain - 1)).toFixed(2)}` : '', castM > 1 ? `CAST ×${fmtMult(castM)}` : ''].filter(Boolean).join('  ');
      if (tags) this.pop(b.cx, b.y + b.h - 6, tags, C.lemon, 11);
      const grand = c.grand || 0;
      this.castSpell(c, { amount, size, tier: c.r.tier, color: c.r.color, grand, bonus: grand ? grandBonus(grand, this.econ.effect('dividend')) : 0 });
    } else {
      this.sfx.fizzle();
      this.shake = Math.max(this.shake, 7);
      this.ring(c.px, c.py, 90, C.red, 0.35, 4);
      this.spawn(c.px, c.py, 30, { kind: 'debris', colors: ['#3a3456', '#5c5578', '#2a2540'], speed: 200, g: 900, life: 1.2, size: 4 });
    }
  }

  updateTools(dt) {
    const T = this.tl;
    const live = this.scene === 'tool';
    // a workflow card waits for its result: the RAID scene is its live show
    const next = !T.cur && live ? T.queue.find((k) => k.result || k.kind !== 'summon') : null;
    if (next) {
      T.queue.splice(T.queue.indexOf(next), 1);
      T.cur = next;
      this.startCard(next);
    }
    const c = T.cur;
    // the GRAND CAST's drone: on while a growing spell is on the stage, heavier with each stage, off otherwise
    this.sfx.castDrone(live && c && c.phase === 'work' && !c.result ? c.grand || 0 : 0);
    if (!c) return;
    const ts = c.ts || 1;
    if (!live) {
      // the theater pauses while another scene holds the arena; a card on its way out still files away
      if (c.phase === 'exit') this.settleCard(c);
      return;
    }
    // keep the stage while a card is mid-show (a stuck tool releases the stage after 8s)
    if (c.phase !== 'exit' && !(c.phase === 'work' && this.t - c.workStart > 8)) this.lockUntil = Math.max(this.lockUntil, this.t + 0.3);
    c.kick = Math.max(0, c.kick - dt * 5);
    const box = this.stageBox();
    if (c.phase === 'summon') {
      const shown = c.fake && !c.fake.done ? c.fake.from : c.r.tier;
      if (Math.random() < 0.55 + shown * 0.1) this.inward(c.px, c.py, 80, rarityColor(shown, this.t), 0.35, 2 + shown * 0.3);
      if (c.fake && !c.fake.done && this.t >= c.fake.at) {
        c.fake.done = true;
        this.sfx.rarityUp(c.r.tier);
        this.pop(c.px, c.py - 80, 'RARITY UP!', rarityColor(c.r.tier, this.t), 18);
        this.celebrate(2, 'RARITY UP!', { sub: c.r.label, color: c.r.color, rainbow: c.r.tier >= 5, x: c.px, y: c.py, kind: 'card' });
        this.spawn(c.px, c.py, 40, { colors: [c.r.color, '#fff'], speed: 320, g: 0, life: 0.6 });
        this.ring(c.px, c.py, 110, c.r.color, 0.4, 5);
        this.flashAll = Math.max(this.flashAll, 0.25);
      }
      if (this.t >= c.revealAt) {
        c.phase = 'reveal';
        this.sfx.cardReveal(c.r.tier);
        if (c.r.tier >= 4) this.shake = Math.max(this.shake, 6 + (c.r.tier - 4) * 6);
        this.spawn(c.px, c.py, 20 + c.r.tier * 12, { colors: [c.r.color, '#fff'], speed: 240 + c.r.tier * 50, g: 0, life: 0.7 });
      }
    }
    if (c.phase === 'reveal') {
      if (!c.slammed && this.t >= c.revealAt + 0.18 / ts) {
        c.slammed = true;
        const { ch } = this.cardSize();
        this.sfx.cardSlam(c.r.tier);
        this.ring(c.px, c.py + ch * 0.4, 70 + c.r.tier * 16, c.r.color, 0.4, 4);
        this.spawn(c.px, c.py + ch * 0.45, 14, { colors: ['#8f84b8', '#fff'], speed: 170, g: 300, life: 0.5, angle: -Math.PI / 2, spread: Math.PI });
        if (c.r.tier >= 3) this.pop(c.px, c.py - ch * 0.72, `${c.r.label}${'!'.repeat(c.r.tier - 2)}`, rarityColor(c.r.tier, this.t), 14 + c.r.tier * 2);
        if (c.r.tier >= 4) this.celebrate(c.r.tier - 1, `${c.r.label}${'!'.repeat(c.r.tier - 2)}`, { sub: c.name, color: c.r.color, rainbow: c.r.tier >= 5, x: c.px, y: c.py, kind: 'card' });
        if (c.skill && !c.skill.again) this.pop(c.px, c.py - ch * 0.72 - 16, 'SKILL!', C.lemon, 16);
        if (c.isNew) {
          this.pop(c.px, c.py + ch * 0.72, 'NEW CARD!', C.lemon, 18);
          this.celebrate(2, 'NEW CARD!', { sub: c.name, color: C.lemon, x: c.px, y: c.py, kind: 'card' });
          this.loot(Math.ceil(10 * this.econ.effect('dividend')), c.px, c.py, 8);
        } else if (c.levelUp) {
          const up = `${c.skill ? 'SKILL' : 'CARD'} LV UP ★${c.level}`;
          this.pop(c.px, c.py + ch * 0.72, up, C.mint, 16);
          this.celebrate(2, up, { sub: c.name, color: C.mint, x: c.px, y: c.py, kind: 'card' });
        }
      }
      if (this.t >= c.workAt) {
        c.phase = 'work';
        c.workStart = this.t;
      }
    }
    if (c.phase === 'work' || c.phase === 'payoff') {
      c.needle = (((c.needle + c.omega * dt) % TAU) + TAU) % TAU;
      if (Math.random() < 0.45 + c.kick) this.stream(c.px + 24, c.py, box.cx, box.cy, c.r.color);
      if (c.phase === 'work' && !c.result) this.updateLongCast(c);
      c.act.update(dt * ts, box);
      if (c.phase === 'work' && c.result && this.t - c.workStart >= 0.35 / ts) {
        c.phase = 'payoff';
        c.payoffAt = this.t;
        c.act.startPayoff(c.result);
      } else if (c.phase === 'payoff' && c.act.finished) {
        c.phase = 'exit';
        c.exitAt = this.t;
      }
    }
    if (c.phase === 'exit' && this.t - c.exitAt > 0.35 / ts) {
      T.inv.push({ r: c.r, ok: c.result.ok, born: this.t, level: c.level, skill: !!c.skill });
      if (T.inv.length > 16) T.inv.shift();
      T.cur = null;
    }
  }

  // a tool that keeps running (a long Bash) grows a GRAND CAST: a clock tick every 2.5 s that the card breathes
  // on, and a stage at 4 s, 10 s, 20 s, 35 s, 55 s, 1:25, 2:10, 3:20 (then every 90 s). Each stage is a
  // celebrate() of its level with a heavier sound; the spell (drawGrand) gets bigger and wider with each.
  updateLongCast(c) {
    const el = this.t - c.workStart;
    const n = Math.floor(el / LONG_PULSE);
    if (n > (c.pulseN || 0)) {
      c.pulseN = n;
      c.pulseAt = this.t;
      this.sfx.castPulse(n);
      if (!this.reduceMotion) {
        c.kick = Math.max(c.kick, 0.7);
        this.ring(c.px, c.py, this.castRing() + 14, rarityColor(c.r.tier, this.t), 0.5, 2);
      }
    }
    const s = grandStage(el);
    if (s <= (c.grand || 0)) return;
    c.grand = s;
    c.grandAt = this.t;
    const lv = Math.min(5, s);
    const col = stepColor(Math.min(5, Math.ceil(s * 0.66)), this.t);
    this.sfx.grandStage(s);
    this.celebrate(lv, `${grandName(s)}!`, { sub: `GRAND CAST LV ${s} · ${fmtSecs(el)}`, color: col, rainbow: s >= 7, x: c.px, y: c.py, kind: s % 2 ? 'special' : 'raid' });
    const R = this.castRing();
    this.pop(c.px, Math.max(30, c.py - R - 34), `LV ${s}`, col, 18 + Math.min(5, s) * 3);
    if (!this.reduceMotion) {
      this.ring(c.px, c.py, R * 1.8 + s * 26, col, 0.7, 3 + Math.min(6, s));
      if (s >= 4) this.ring(this.w / 2, this.h / 2, Math.max(this.w, this.h) * 0.75, col, 0.9, 5);
      this.spawn(c.px, c.py, 20 + Math.min(6, s) * 10, { colors: [col, '#fff', C.lemon], speed: 220 + s * 40, g: 0, life: 0.8 });
      this.shake = Math.max(this.shake, 3 + Math.min(6, s) * 2);
      this.flashAll = Math.max(this.flashAll, 0.06 + Math.min(6, s) * 0.03);
    }
  }

  // the spell a finished card fires. Orbs fly from the caster and land on the stage (spellLand pays there). The
  // longer the tool ran (p = the GRAND CAST stage it reached), the bigger the spell:
  //   p 0  one orb, a rune circle where it lands      p 1+  one more orb per stage (5 at most), a bigger circle
  //   p 2+ a pillar of light on the spot              p 4+  meteors (one more per stage)
  //   p 6+ lightning and a circle the size of the arena   p 8+  a rain of stars
  // o: { amount, size, tier, color, grand, bonus }. With reduced motion it lands at once, without the pictures.
  castSpell(c, o) {
    const b = this.stageBox();
    const p = o.grand;
    const col = p ? stepColor(Math.min(5, Math.ceil(p * 0.66)), this.t) : o.color;
    this.sfx.spellFire(p);
    if (this.reduceMotion) {
      this.spellLand({ x: b.cx, y: b.cy, col, o });
      return;
    }
    const orbs = 1 + Math.min(4, p);
    const travel = 0.3 + Math.min(6, p) * 0.05;
    for (let i = 0; i < orbs; i++) {
      const side = i % 2 ? 1 : -1;
      const lift = 50 + 34 * Math.ceil(i / 2);
      const x1 = b.cx + (i ? (Math.random() - 0.5) * b.w * 0.5 : 0);
      const y1 = b.cy + (i ? (Math.random() - 0.5) * b.h * 0.4 : 0);
      this.spells.push({ type: 'orb', born: this.t + i * 0.07, dur: travel, x0: c.px + 20, y0: c.py, x1, y1, cx: (c.px + x1) / 2, cy: Math.min(c.py, y1) + side * lift - (i ? 0 : lift), col: i ? (i % 2 ? '#ffffff' : col) : col, size: 5 + Math.min(6, p) * 1.2, o: i ? null : o });
    }
  }

  // the main orb landed: the payout, the burst, and the parts of the spell its stage has (castSpell)
  spellLand(S) {
    const o = S.o;
    const p = o.grand;
    const { x, y, col } = S;
    const b = this.stageBox();
    const W = this.w;
    const H = this.h;
    this.sfx.spellRelease(o.tier, o.size);
    this.loot(o.amount, x, y, Math.min(12, 3 + Math.round(Math.log2(1 + o.amount))));
    if (!this.reduceMotion) {
      const q = Math.min(6, p);
      this.spawn(x, y, 40 + q * 10, { colors: [o.color, '#fff', C.lemon], speed: 340 + q * 40, g: 0, life: 0.6 + q * 0.05 });
      this.ring(x, y, Math.min(b.w, b.h) * 0.6, o.color, 0.45, 6);
      this.shake = Math.max(this.shake, 4 + q * 1.5);
      this.spells.push({ type: 'circle', born: this.t, dur: 0.9 + Math.min(8, p) * 0.22, x, y, r: Math.min(b.w, b.h) * (0.3 + q * 0.06), col });
      if (p >= 2) this.spells.push({ type: 'pillar', born: this.t, dur: 0.7 + Math.min(8, p) * 0.12, x, y, w: 24 + Math.min(8, p) * 9, col });
      if (p >= 4) {
        for (let i = 0; i < Math.min(8, p - 2); i++) {
          const x1 = x + (Math.random() - 0.5) * b.w * 0.8;
          const y1 = y + (Math.random() - 0.3) * b.h * 0.5;
          this.spells.push({ type: 'meteor', born: this.t + 0.12 + i * 0.15, dur: 0.42, x0: x1 + W * 0.35 + Math.random() * 60, y0: -40, x1, y1, col, size: 7 + Math.random() * 5 });
        }
      }
      if (p >= 6) {
        this.spells.push({ type: 'sigil', born: this.t, dur: 2.4, x: W / 2, y: H / 2, r: Math.max(W, H) * 0.55, col });
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU + Math.random() * 0.5;
          this.spells.push({ type: 'bolt', born: this.t + 0.05 + i * 0.07, dur: 0.38, pts: jagged(x, y, x + Math.cos(a) * Math.max(W, H), y + Math.sin(a) * Math.max(W, H), 12, 34), col });
        }
      }
      if (p >= 8) this.spells.push({ type: 'rain', born: this.t + 0.3, dur: 2.6, col, acc: 0 });
    }
    if (p) this.grandRelease(p, o.bonus, x, y, col);
  }

  // the result of a grown spell (GRAND CAST stage s): the words, the sound, and the bonus by the stage (grandBonus)
  grandRelease(s, bonus, x, y, col) {
    this.sfx.grandRelease(s);
    this.celebrate(Math.min(5, 1 + Math.ceil(s / 2)), 'SPELL RELEASE!', { sub: `GRAND CAST LV ${s} · +${fmt(bonus)} ◆`, color: col, rainbow: s >= 6, x, y, kind: 'money' });
    this.pop(x, y - 20, `+${fmt(bonus)}`, C.lemon, 26 + Math.min(6, s) * 4);
    if (!this.reduceMotion) {
      this.flashAll = Math.max(this.flashAll, 0.25 + Math.min(6, s) * 0.05);
      this.shake = Math.max(this.shake, 8 + Math.min(6, s) * 2);
      this.hitstopReq(0.08 + Math.min(6, s) * 0.015);
      for (let i = 0; i < Math.min(4, 1 + Math.floor(s / 2)); i++) this.ring(x, y, Math.max(this.w, this.h) * (0.4 + i * 0.25), i % 2 ? '#fff' : col, 0.6 + i * 0.15, 6 - i);
      this.spawn(x, y, 30 + Math.min(6, s) * 12, { colors: ['#ffd23f', '#fff3a8', '#e09f1c'], kind: 'coin', speed: 420 + s * 30, g: 700, life: 1.6 });
    }
    this.loot(bonus, x, y, Math.min(20, 6 + s * 2), C.lemon);
  }

  updateSpells(dt) {
    const S = this.spells;
    for (let i = S.length - 1; i >= 0; i--) {
      const s = S[i];
      const k = (this.t - s.born) / s.dur;
      if (k < 0) continue;
      if (s.type === 'orb') {
        if (k < 1) {
          const e = k * k;
          const u = 1 - e;
          const px = u * u * s.x0 + 2 * u * e * s.cx + e * e * s.x1;
          const py = u * u * s.y0 + 2 * u * e * s.cy + e * e * s.y1;
          if (Math.random() < 0.7) this.spawn(px, py, 1, { colors: [s.col, '#fff'], speed: 50, g: 0, life: 0.35, size: 1.6 });
          continue;
        }
        S.splice(i, 1);
        if (s.o) this.spellLand({ x: s.x1, y: s.y1, col: s.col, o: s.o });
        else {
          this.spawn(s.x1, s.y1, 14, { colors: [s.col, '#fff'], speed: 220, g: 0, life: 0.45 });
          this.ring(s.x1, s.y1, 50, s.col, 0.3, 3);
        }
        continue;
      }
      if (s.type === 'meteor' && k >= 1) {
        S.splice(i, 1);
        this.sfx.impact({ power: 0.45 });
        this.spawn(s.x1, s.y1, 26, { kind: 'debris', colors: ['#ff8a3d', '#ff3b5c', '#fff3a8', '#2b1d4a'], speed: 380, g: 900, life: 1.1, size: 3.5 });
        this.spawn(s.x1, s.y1, 18, { colors: ['#fff', '#ffd23f', s.col], speed: 300, g: 0, life: 0.5 });
        this.ring(s.x1, s.y1, 90, '#ff8a3d', 0.4, 5);
        this.shake = Math.max(this.shake, 9);
        this.flashAll = Math.max(this.flashAll, 0.12);
        continue;
      }
      if (s.type === 'rain' && k < 1) {
        s.acc += dt * 45;
        while (s.acc >= 1) {
          s.acc -= 1;
          this.spawn(Math.random() * this.w * 1.2, -10, 1, { colors: [s.col, '#fff', C.lemon], speed: 520, angle: Math.PI / 2 + 0.35, spread: 0.15, g: 120, life: 1.5, size: 2.2 });
        }
      }
      if (k >= 1) S.splice(i, 1);
    }
  }

  drawSpells(g) {
    const t = this.t;
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    for (const s of this.spells) {
      const k = (t - s.born) / s.dur;
      if (k < 0 || k > 1) continue;
      if (s.type === 'orb') {
        // the orb and its trail along the curve (it speeds up as it goes)
        for (let j = 5; j >= 0; j--) {
          const e = Math.max(0, k - j * 0.035) ** 2;
          const u = 1 - e;
          const px = u * u * s.x0 + 2 * u * e * s.cx + e * e * s.x1;
          const py = u * u * s.y0 + 2 * u * e * s.cy + e * e * s.y1;
          g.globalAlpha = j ? 0.45 * (1 - j / 6) : 1;
          g.fillStyle = j ? s.col : '#fff';
          g.beginPath();
          g.arc(px, py, s.size * (j ? 1 - j * 0.12 : 0.75), 0, TAU);
          g.fill();
          if (!j) {
            g.globalAlpha = 0.35;
            g.fillStyle = s.col;
            g.beginPath();
            g.arc(px, py, s.size * 2.4, 0, TAU);
            g.fill();
          }
        }
      } else if (s.type === 'circle' || s.type === 'sigil') {
        // a rune circle on the spot it hit (sigil: the size of the arena, slower and fainter)
        const big = s.type === 'sigil';
        const grow = ease(Math.min(1, k * (big ? 2 : 3.5)));
        const r = s.r * (0.3 + 0.7 * grow);
        g.globalAlpha = (big ? 0.4 : 0.85) * (k > 0.6 ? (1 - k) / 0.4 : 1);
        g.strokeStyle = s.col;
        g.save();
        g.translate(s.x, s.y);
        g.rotate(t * (big ? -0.4 : 1.4));
        g.lineWidth = big ? 3 : 2.5;
        g.beginPath();
        g.arc(0, 0, r, 0, TAU);
        g.stroke();
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(0, 0, r * 0.8, 0, TAU);
        g.stroke();
        for (let tri = 0; tri < 2; tri++) {
          g.beginPath();
          for (let i = 0; i <= 3; i++) {
            const a = (i / 3) * TAU + (tri * Math.PI) / 3;
            if (i) g.lineTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
            else g.moveTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
          }
          g.stroke();
        }
        g.fillStyle = s.col;
        g.font = `${Math.round(clamp(r * 0.12, 9, 22))}px ${FONT_DISPLAY}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const n = big ? 24 : 12;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU;
          g.fillText(RUNE_GLYPHS[i % RUNE_GLYPHS.length], Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9);
        }
        g.restore();
      } else if (s.type === 'pillar') {
        // a pillar of light from the top of the arena down onto the spot
        const a = Math.sin(Math.PI * k);
        const w = s.w * (0.5 + 0.5 * a);
        const gr = g.createLinearGradient(s.x - w / 2, 0, s.x + w / 2, 0);
        gr.addColorStop(0, 'rgba(255,255,255,0)');
        gr.addColorStop(0.3, s.col);
        gr.addColorStop(0.5, '#ffffff');
        gr.addColorStop(0.7, s.col);
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        g.globalAlpha = 0.75 * a;
        g.fillStyle = gr;
        g.fillRect(s.x - w / 2, 0, w, s.y + 12);
        g.globalAlpha = 0.6 * a;
        g.fillStyle = '#fff';
        g.beginPath();
        g.ellipse(s.x, s.y + 8, w * 0.9, w * 0.22, 0, 0, TAU);
        g.fill();
      } else if (s.type === 'meteor') {
        // a burning rock that falls fast onto the stage, its tail behind it
        const e = k ** 1.5;
        const px = s.x0 + (s.x1 - s.x0) * e;
        const py = s.y0 + (s.y1 - s.y0) * e;
        const dx = s.x1 - s.x0;
        const dy = s.y1 - s.y0;
        const L = Math.hypot(dx, dy) || 1;
        const tail = 70 + 50 * k;
        const tx = px - (dx / L) * tail;
        const ty = py - (dy / L) * tail;
        const gr = g.createLinearGradient(tx, ty, px, py);
        gr.addColorStop(0, 'rgba(255,90,40,0)');
        gr.addColorStop(1, 'rgba(255,170,60,0.9)');
        g.globalAlpha = 1;
        g.strokeStyle = gr;
        g.lineWidth = s.size * 1.4;
        g.beginPath();
        g.moveTo(tx, ty);
        g.lineTo(px, py);
        g.stroke();
        g.fillStyle = '#fff3c4';
        g.beginPath();
        g.arc(px, py, s.size * 0.8, 0, TAU);
        g.fill();
        g.globalAlpha = 0.4;
        g.fillStyle = '#ff8a3d';
        g.beginPath();
        g.arc(px, py, s.size * 2, 0, TAU);
        g.fill();
      } else if (s.type === 'bolt') {
        // lightning from the spot to the edge of the arena, flickering
        g.globalAlpha = (1 - k) * (0.55 + 0.45 * Math.random());
        for (const [lw, c] of [[5, s.col], [1.6, '#fff']]) {
          g.strokeStyle = c;
          g.lineWidth = lw;
          g.beginPath();
          s.pts.forEach(([px, py], i) => (i ? g.lineTo(px, py) : g.moveTo(px, py)));
          g.stroke();
        }
      }
    }
    g.restore();
  }

  // the GRAND CAST itself, by stage, growing between stages too (k = stage + how far to the next):
  //   1 a rune circle on the floor under the caster   2 a second circle around the caster, turning the other way
  //   3 pillars of light from the floor circle         4 a circle the size of the arena
  //   5 lightning from the caster to the stage         6+ runes falling over the whole arena
  // back: drawn behind the card and the stage; front: in front of them. Nothing moves with reduced motion.
  drawGrand(g, c, front) {
    const s = c.grand || 0;
    if (!s || this.reduceMotion || c.phase !== 'work') return;
    const el = this.t - c.workStart;
    const a0 = grandAt(s - 1);
    const k = s + clamp((el - a0) / (grandAt(s) - a0), 0, 1);
    const t = this.t;
    const col = stepColor(Math.min(5, Math.ceil(s * 0.66)), t);
    const R = this.castRing();
    const cx = c.px;
    const cy = c.py;
    const W = this.w;
    const H = this.h;
    g.save();
    g.globalCompositeOperation = 'lighter';
    if (!front) {
      const fy = Math.min(H - 20, cy + R * 0.95);
      const rx = R * (1.1 + 0.22 * k);
      // 1: the floor circle (flattened), dashes turning, runes on its rim
      g.strokeStyle = col;
      g.globalAlpha = 0.55 + 0.25 * Math.sin(t * 3);
      g.lineWidth = 2.5;
      g.beginPath();
      g.ellipse(cx, fy, rx, rx * 0.3, 0, 0, TAU);
      g.stroke();
      g.setLineDash([10, 8]);
      g.lineDashOffset = -t * 40;
      g.beginPath();
      g.ellipse(cx, fy, rx * 0.78, rx * 0.23, 0, 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.font = `${Math.round(10 + k)}px ${FONT_DISPLAY}`;
      g.fillStyle = col;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const runes = 10 + Math.round(k * 2);
      for (let i = 0; i < runes; i++) {
        const a = (i / runes) * TAU + t * 0.7;
        g.fillText(RUNE_GLYPHS[i % RUNE_GLYPHS.length], cx + Math.cos(a) * rx * 0.9, fy + Math.sin(a) * rx * 0.27);
      }
      // 2: a circle around the caster, turning the other way, with a hexagram
      if (s >= 2) {
        const r2 = R * (1.25 + 0.12 * k);
        g.globalAlpha = 0.6;
        g.lineWidth = 2;
        g.save();
        g.translate(cx, cy);
        g.rotate(-t * 0.8);
        g.beginPath();
        g.arc(0, 0, r2, 0, TAU);
        g.stroke();
        for (let tri = 0; tri < 2; tri++) {
          g.beginPath();
          for (let i = 0; i <= 3; i++) {
            const a = (i / 3) * TAU + tri * Math.PI / 3;
            if (i) g.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
            else g.moveTo(Math.cos(a) * r2, Math.sin(a) * r2);
          }
          g.stroke();
        }
        g.restore();
      }
      // 3: pillars of light rising from the floor circle
      if (s >= 3) {
        const n = 3 + Math.min(5, s - 2);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU + t * 0.5;
          const px = cx + Math.cos(a) * rx * 0.85;
          const py = fy + Math.sin(a) * rx * 0.25;
          const hgt = (H * 0.45 + k * 18) * (0.75 + 0.25 * Math.sin(t * 5 + i));
          const gr = g.createLinearGradient(0, py - hgt, 0, py);
          gr.addColorStop(0, 'rgba(255,255,255,0)');
          gr.addColorStop(1, col.startsWith('hsl') ? '#ffffff' : col);
          g.globalAlpha = 0.35;
          g.fillStyle = gr;
          g.fillRect(px - 3 - k * 0.4, py - hgt, 6 + k * 0.8, hgt);
        }
      }
    } else {
      // 4: one circle the size of the arena, centred on it, slow (in front: the stage's terminal is opaque)
      if (s >= 4) {
        const RR = Math.min(W, H) * (0.42 + 0.02 * k);
        g.globalAlpha = 0.5 + 0.15 * Math.sin(t * 2);
        g.lineWidth = 4;
        g.save();
        g.translate(W / 2, H / 2);
        g.rotate(t * 0.25);
        g.beginPath();
        g.arc(0, 0, RR, 0, TAU);
        g.stroke();
        g.beginPath();
        g.arc(0, 0, RR * 0.82, 0, TAU);
        g.stroke();
        const n = 16;
        g.font = `${Math.round(12 + k)}px ${FONT_DISPLAY}`;
        g.fillStyle = col;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU;
          g.fillText(RUNE_GLYPHS[(i * 5) % RUNE_GLYPHS.length], Math.cos(a) * RR * 0.91, Math.sin(a) * RR * 0.91);
        }
        g.restore();
      }
      // motes rising around the caster (from stage 1), more with each stage
      if (Math.random() < 0.25 + 0.1 * Math.min(6, s)) this.spawn(cx + (Math.random() - 0.5) * R * 2.4, Math.min(H - 20, cy + R), 1, { colors: [col, '#fff'], speed: 60 + s * 12, g: -60 - s * 10, life: 1.2, angle: -Math.PI / 2, spread: 0.4, size: 2 });
      // 5: lightning from the caster to the stage, a new bolt now and then
      if (s >= 5) {
        const box = this.stageBox();
        if (!c.bolt || t - c.bolt.at > 0.18) c.bolt = { at: t, tx: box.x + Math.random() * box.w, ty: box.y + Math.random() * box.h, seed: Math.random() };
        const bk = 1 - (t - c.bolt.at) / 0.18;
        g.globalAlpha = Math.max(0, bk);
        g.strokeStyle = '#fff';
        g.lineWidth = 2.5;
        g.beginPath();
        g.moveTo(cx, cy);
        for (let i = 1; i <= 6; i++) {
          const q = i / 6;
          g.lineTo(cx + (c.bolt.tx - cx) * q + (i < 6 ? (Math.sin(c.bolt.seed * 50 + i * 7) * 18) : 0), cy + (c.bolt.ty - cy) * q + (i < 6 ? (Math.cos(c.bolt.seed * 30 + i * 5) * 18) : 0));
        }
        g.stroke();
      }
      // 6+: runes falling over the whole arena
      if (s >= 6) {
        g.font = `14px ${FONT_DISPLAY}`;
        g.fillStyle = col;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const n = 14 + (s - 6) * 4;
        for (let i = 0; i < n; i++) {
          const x = ((i * 97.3) % 1) * W + ((i * 53) % W);
          const y = ((t * (40 + (i % 5) * 12) + i * 61) % (H + 40)) - 20;
          g.globalAlpha = 0.25 + 0.2 * Math.sin(t * 3 + i);
          g.fillText(RUNE_GLYPHS[i % RUNE_GLYPHS.length], x % W, y);
        }
      }
    }
    g.restore();
  }

  // the needle game on the caster's ring. A hit (GOOD in the zone, PERFECT in its core) adds to the CAST CHAIN:
  // a GOOD half a step, a PERFECT a whole step, and each whole step multiplies the hits' Cr and the card's
  // release by CAST_STEP. The hit gets heavier with the stage (hit-stop, flash, rings, a bigger label, a sound
  // that climbs and fills out). The needle speeds up a little and stops at an easy pace; the zone narrows a
  // little. A miss (GRAZE) takes CAST_GRAZE steps away and still pays a little. A tap while the ring is locked
  // (just after a hit or miss), or with no card on the ring, is a plain strike.
  clickTool(x, y) {
    const c = this.focusCast();
    if (!c || this.t < c.lockUntil) return { base: this.tapBase() };
    const K = this.tl.cast;
    const R = this.castRing();
    const nx = c.px + Math.cos(c.needle) * R;
    const ny = c.py + Math.sin(c.needle) * R;
    const d = Math.abs(((((c.needle - c.zone.a) % TAU) + TAU * 1.5) % TAU) - Math.PI);
    const div = this.econ.effect('dividend');
    if (d <= c.zone.w / 2) {
      const perfect = d <= c.zone.core / 2;
      K.half += perfect ? 2 : 1;
      K.row++;
      const steps = castSteps(K.half);
      const stepUp = steps > K.steps;
      K.steps = steps;
      K.best = Math.max(K.best, steps);
      const m = castMult(steps);
      const stage = castStage(steps);
      const up = stage > K.stage;
      K.stage = stage;
      const s = Math.min(5, stage); // the size of the effects and the sound stop growing at stage 5
      c.streak = perfect ? c.streak + 1 : 0;
      c.charge = Math.min(6, c.charge + (perfect ? 1 : 0.5));
      // next zone lands a little ahead of the needle (in its direction of travel) so attempts come quickly
      c.zone.a = (((c.needle + Math.sign(c.omega) * Math.PI * (0.35 + Math.random() * 0.45)) % TAU) + TAU) % TAU;
      c.omega = Math.min(4.2, Math.abs(c.omega) * 1.05) * (Math.random() < 0.25 ? -Math.sign(c.omega) : Math.sign(c.omega));
      c.zone.w = Math.max(0.6, c.zone.w * 0.97);
      c.zone.core = Math.max(0.24, c.zone.core * 0.98);
      c.lockUntil = this.t + 0.12;
      c.kick = 1;
      c.hitAt = this.t;
      c.hitPerfect = perfect;
      const col = perfect ? C.lemon : stepColor(s, this.t);
      this.sfx.castHit(perfect ? 'perfect' : 'good', K.row, s);
      if (!this.reduceMotion) {
        this.hitstopReq(perfect ? 0.09 : 0.05);
        this.flashAll = Math.max(this.flashAll, perfect ? 0.22 : 0.1);
        this.shake = Math.max(this.shake, (perfect ? 6 : 4) + s * 1.5);
        this.spawn(nx, ny, (perfect ? 34 : 18) + s * 8, { colors: perfect ? [C.lemon, '#fff', c.r.color] : [col, '#fff'], speed: (perfect ? 340 : 220) + s * 40, g: 0, life: 0.55 });
        this.ring(nx, ny, (perfect ? 70 : 40) + s * 12, col, 0.35, 4 + s);
        this.ring(c.px, c.py, R + 18 + s * 6, col, 0.4, 3);
        if (perfect) this.ring(nx, ny, 120 + s * 20, '#fff', 0.45, 2);
      }
      this.pop(nx, ny - 40, perfect ? 'PERFECT!' : 'GOOD', col, (perfect ? 20 : 16) + s * 3);
      if (stepUp) this.pop(c.px, Math.max(24, c.py - R - 22), `CAST ×${fmtMult(m)}`, stepColor(s, this.t), 14 + s * 2);
      if (perfect) this.econ.stat('perfects', 1);
      if (up) this.celebrate(s, `CAST CHAIN ×${fmtMult(m)}!`, { sub: t('arena.cast.steps', { n: steps }), color: stepColor(s, this.t), rainbow: s >= 5, x: c.px, y: c.py, kind: s % 2 ? 'card' : 'special' });
      return { base: (perfect ? 3 + c.charge : 2) * div, mult: m, at: { x: nx, y: ny }, fx: 'light' };
    }
    // a miss: CAST_GRAZE steps are taken away (not below 0), a small GRAZE still pays, the ring locks briefly
    const lost = K.steps - castSteps(K.half - CAST_GRAZE * 2);
    K.half = Math.max(K.half % 2, K.half - CAST_GRAZE * 2);
    K.steps = castSteps(K.half);
    K.stage = castStage(K.steps);
    K.row = 0;
    c.streak = 0;
    c.lockUntil = this.t + 0.25;
    this.sfx.castHit('miss', 0, Math.min(5, K.stage));
    this.pop(nx, ny - 40, 'GRAZE', C.dim, 14);
    if (lost > 0) this.pop(c.px, Math.max(24, c.py - R - 22), `CAST ×${fmtMult(castMult(K.steps))}`, C.dim, 14);
    return { base: Math.ceil(div), at: { x: nx, y: ny }, fx: 'light' };
  }

  drawCardBack(g, c, w, h) {
    roundRect(g, -w / 2, -h / 2, w, h, 10);
    g.fillStyle = '#231546';
    g.fill();
    g.strokeStyle = rarityColor(c.r.tier, this.t);
    g.lineWidth = 3;
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.12)';
    g.lineWidth = 1;
    for (let i = -3; i <= 3; i++) {
      g.beginPath();
      g.moveTo(-w / 2 + 6, (i * h) / 8);
      g.lineTo(w / 2 - 6, (i * h) / 8 + h / 10);
      g.stroke();
    }
    g.fillStyle = rarityColor(c.r.tier, this.t);
    g.font = `${Math.round(h * 0.3)}px ${FONT_DISPLAY}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('◆', 0, 0);
  }

  drawCard(g, c, w, h) {
    const border = rarityColor(c.r.tier, this.t);
    const name = c.equip ? c.name.slice(c.name.indexOf('/') + 1) : c.name;
    g.save();
    g.shadowColor = border;
    g.shadowBlur = 10 + c.r.tier * 5 + c.charge * 4 + (c.kick || 0) * 14;
    roundRect(g, -w / 2, -h / 2, w, h, 10);
    g.fillStyle = '#150d2c';
    g.fill();
    g.shadowBlur = 0;
    g.lineWidth = 3;
    g.strokeStyle = border;
    g.stroke();
    if (c.charge > 0 || c.kick > 0) {
      g.globalAlpha = Math.min(0.4, c.charge * 0.06 + (c.kick || 0) * 0.15);
      g.fillStyle = c.r.color;
      g.fill();
      g.globalAlpha = 1;
    }
    g.restore();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `8px ${FONT_DISPLAY}`;
    g.fillStyle = border;
    g.fillText(c.r.label, 0, -h / 2 + 12);
    if (c.art && c.art.complete && c.art.naturalWidth) {
      // the equipment's own card art, whole pixels (pixel art stays sharp)
      const s = Math.round(h * 0.36);
      g.save();
      g.imageSmoothingEnabled = false;
      g.drawImage(c.art, -s / 2, -h * 0.14 - s / 2, s, s);
      g.restore();
    } else {
      g.font = `${Math.round(h * 0.25)}px ${FONT_DISPLAY}`;
      g.fillStyle = c.r.color;
      glyph(g, c.r.icon, 0, -h * 0.14);
    }
    if (c.skill) {
      // a skill's card: a second, gold frame inside, and its upgrades (+N) under the stars
      g.save();
      roundRect(g, -w / 2 + 5, -h / 2 + 5, w - 10, h - 10, 7);
      g.lineWidth = 1.5;
      g.strokeStyle = C.lemon;
      g.stroke();
      g.restore();
      if (c.skill.plus) {
        g.font = `8px ${FONT_MONO}`;
        g.fillStyle = C.mint;
        g.fillText(`+${c.skill.plus}`, w / 2 - 14, h / 2 - 9);
      }
    }
    if (c.equip) {
      const ec = c.equip.color || C.cyan;
      g.save();
      g.globalAlpha = 0.75;
      roundRect(g, -w / 2 + 5, -h / 2 + 5, w - 10, h - 10, 7);
      g.lineWidth = 1;
      g.strokeStyle = ec;
      g.stroke();
      g.globalAlpha = 1;
      // the emblem: the equipment's icon on a disc of its colour
      g.translate(-w / 2 + 11, -h / 2 + 11);
      g.beginPath();
      g.arc(0, 0, 8, 0, TAU);
      g.fillStyle = ec;
      g.fill();
      g.lineWidth = 1.5;
      g.strokeStyle = '#150d2c';
      g.stroke();
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = '#150d2c';
      glyph(g, equipGlyph(c.equip.icon), 0, 1);
      g.restore();
    }
    g.font = `11px ${FONT_DISPLAY}`;
    g.fillStyle = C.ink;
    g.fillText(fitText(g, name, w - 12), 0, h * 0.12);
    g.font = `8px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(fitText(g, c.label || '—', w - 12), 0, h * 0.23);
    g.font = `8px ${FONT_DISPLAY}`;
    g.fillStyle = C.lemon;
    g.fillText('★'.repeat(Math.min(7, Math.max(1, c.level))), 0, h / 2 - 20);
    g.font = `7px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`#${c.uses}`, 0, h / 2 - 9);
    if (c.isNew) {
      g.save();
      g.translate(w / 2 - 8, -h / 2 + 6);
      g.rotate(0.35);
      g.fillStyle = C.pink;
      g.fillRect(-18, -7, 36, 14);
      g.fillStyle = '#fff';
      g.font = `8px ${FONT_DISPLAY}`;
      g.fillText('NEW', 0, 1);
      g.restore();
    }
  }

  drawSummon(g, c, cw, ch) {
    const age = this.t - c.born;
    const k = clamp(age / (c.summonDur / (c.ts || 1)), 0, 1);
    const tier = c.fake && !c.fake.done ? c.fake.from : c.r.tier;
    const col = rarityColor(tier, this.t);
    if (tier >= 4) {
      g.globalAlpha = 0.3 * k;
      g.fillStyle = col;
      g.fillRect(c.px - cw * 0.3 * k, 0, cw * 0.6 * k, c.py);
      g.globalAlpha = 1;
    }
    g.save();
    g.translate(c.px, c.py);
    const rx = cw * 0.42 * ease(k);
    const ry = ch * 0.55 * ease(k);
    g.shadowColor = col;
    g.shadowBlur = 20 + tier * 8;
    g.globalAlpha = 0.35;
    g.fillStyle = col;
    g.beginPath();
    g.ellipse(0, 0, Math.max(1, rx), Math.max(1, ry), 0, 0, TAU);
    g.fill();
    g.shadowBlur = 0;
    g.globalAlpha = 1;
    g.fillStyle = '#fff';
    g.beginPath();
    g.ellipse(0, 0, Math.max(1, rx * 0.3), Math.max(1, ry * 0.3), 0, 0, TAU);
    g.fill();
    g.strokeStyle = col;
    g.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const a0 = this.t * (4 + i * 1.5);
      g.beginPath();
      g.ellipse(0, 0, Math.max(1, rx * (0.6 + i * 0.22)), Math.max(1, ry * (0.6 + i * 0.22)), 0, a0, a0 + Math.PI * 0.8);
      g.stroke();
    }
    if (tier >= 5) {
      for (let i = 0; i < 3; i++) {
        g.strokeStyle = `hsl(${(this.t * 200 + i * 120) % 360},100%,65%)`;
        g.beginPath();
        g.arc(0, 0, Math.max(1, ry * (1.1 + i * 0.25)), 0, TAU);
        g.stroke();
      }
    }
    g.restore();
  }

  drawReveal(g, c, cw, ch) {
    const age = (this.t - c.revealAt) * (c.ts || 1);
    const flipK = clamp(age / 0.18, 0, 1);
    const scaleX = Math.max(0.03, flipK < 0.5 ? 1 - flipK * 2 : (flipK - 0.5) * 2);
    const slamK = clamp((age - 0.18) / 0.12, 0, 1);
    const sc = age < 0.18 ? 1.25 : 1.25 - 0.25 * ease(slamK);
    const squash = age >= 0.18 && age < 0.36 ? Math.sin(clamp((age - 0.18) / 0.18, 0, 1) * Math.PI) * 0.12 : 0;
    g.save();
    g.translate(c.px, c.py - (age < 0.18 ? 18 : 18 * (1 - ease(slamK))));
    g.scale(scaleX * sc * (1 + squash), sc * (1 - squash));
    if (flipK < 0.5) this.drawCardBack(g, c, cw, ch);
    else this.drawCard(g, c, cw, ch);
    g.restore();
  }

  // the caster: rune ring with the active-reload needle, the card leaning into the stage
  drawCaster(g, c, cw, ch) {
    const el = this.t - c.workStart;
    const hot = c.phase === 'work' && el > 3;
    const col = hot ? C.orange : rarityColor(c.r.tier, this.t);
    const R = this.castRing();
    g.save();
    g.translate(c.px, c.py);
    g.save();
    g.rotate(this.t * (0.6 + c.charge * 0.15));
    g.strokeStyle = col;
    g.globalAlpha = hot ? 0.6 + 0.3 * Math.sin(this.t * 12) : 0.55;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(0, 0, R, 0, TAU);
    g.stroke();
    g.beginPath();
    g.arc(0, 0, R - 12, 0, TAU);
    g.stroke();
    g.fillStyle = col;
    g.font = `8px ${FONT_MONO}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const runes = Array.from(c.runes);
    runes.forEach((ch2, i) => {
      g.save();
      g.rotate((i / runes.length) * TAU);
      g.translate(0, -(R - 6));
      g.fillText(ch2, 0, 0);
      g.restore();
    });
    g.restore();
    g.globalAlpha = 1;
    g.restore();
    // the card leans toward the stage and thrusts on every beat (a little smaller while it casts, so the
    // needle ring around it stays clear)
    g.save();
    g.translate(c.px + c.kick * 10, c.py + Math.sin(this.t * 3) * 2);
    g.rotate(0.06 + c.kick * 0.08);
    g.scale(0.8 + c.kick * 0.05, 0.8 + c.kick * 0.05);
    this.drawCard(g, c, cw, ch);
    if (c.phase === 'payoff' && !c.result.ok) {
      const k = clamp((this.t - c.payoffAt) / 0.35, 0, 1);
      roundRect(g, -cw / 2, -ch / 2, cw, ch, 10);
      g.globalAlpha = 0.7 * k;
      g.fillStyle = '#2a2540';
      g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = '#fff';
      g.lineWidth = 1.5;
      for (let i = 0; i < Math.ceil(k * c.cracks.length); i++) {
        g.beginPath();
        c.cracks[i].forEach(([px, py], j) => (j ? g.lineTo(-cw / 2 + px * cw, -ch / 2 + py * ch) : g.moveTo(-cw / 2 + px * cw, -ch / 2 + py * ch)));
        g.stroke();
      }
    }
    g.restore();
    // the needle game, over the card so nothing hides it
    this.drawNeedle(g, c, R);
    const lw = this.needleWidth(R);
    // a long run: a ring filling toward the next GRAND CAST stage
    const long = c.phase === 'work' && !c.result && el >= LONG_PULSE;
    if (long) {
      const i = c.grand || 0;
      const prev = i ? grandAt(i - 1) : 0;
      const k = clamp((el - prev) / (grandAt(i) - prev), 0, 1);
      g.save();
      g.translate(c.px, c.py);
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(255,255,255,0.14)';
      g.beginPath();
      g.arc(0, 0, R + lw + 12, 0, TAU);
      g.stroke();
      g.strokeStyle = stepColor(Math.min(5, Math.ceil(i * 0.66)), this.t);
      g.beginPath();
      g.arc(0, 0, R + lw + 12, -Math.PI / 2, -Math.PI / 2 + TAU * k);
      g.stroke();
      g.restore();
    }
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    const tags = [c.phase === 'work' ? (el < 10 ? `${el.toFixed(1)}s` : fmtSecs(el)) : 'RESOLVING'];
    if (c.grand) tags.push(`LV ${c.grand}`);
    if (this.tl.cast.steps > 0) tags.push(`CAST ×${fmtMult(castMult(this.tl.cast.steps))}`);
    if (c.charge > 0) tags.push(`${'◆'.repeat(Math.floor(c.charge))}${c.charge % 1 ? '◇' : ''}`);
    // the running time grows with the wait, so it can be read from across the room (or on a phone)
    const big = c.phase === 'work' && el >= 3;
    g.font = big ? `${Math.round(clamp(R * 0.32, 12, 17))}px ${FONT_DISPLAY}` : `9px ${FONT_MONO}`;
    g.fillStyle = big ? stepColor(Math.min(5, Math.ceil((c.grand || 0) * 0.66)), this.t) : hot ? C.orange : C.dim;
    g.fillText(tags.join('  '), c.px, Math.min(this.h - 34, c.py + R + lw + (long ? 30 : 18)));
    if (hot) {
      g.globalAlpha = 0.6 + 0.4 * Math.sin(this.t * 10);
      g.font = `10px ${FONT_DISPLAY}`;
      g.fillText('OVERCHANNEL', c.px, c.py - R - 6);
      g.globalAlpha = 1;
    }
  }

  needleWidth(R) {
    return clamp(R * 0.17, 7, 13);
  }

  // the needle ring, drawn to read on a phone: a dark backing and a wide track; the zone glows brighter as the
  // needle comes near; the core is white-hot; the needle is a bar with a round head and a short trail; around it
  // a meter fills toward the next CAST CHAIN step; a hit flashes the whole ring
  drawNeedle(g, c, R) {
    const K = this.tl.cast;
    const s = K.stage;
    const lw = this.needleWidth(R);
    const col = stepColor(s, this.t);
    const d = Math.abs(((((c.needle - c.zone.a) % TAU) + TAU * 1.5) % TAU) - Math.PI);
    const near = clamp(1 - (d - c.zone.w / 2) / 0.9, 0, 1);
    const locked = this.t < c.lockUntil;
    const arc = (r, a0, a1) => {
      g.beginPath();
      g.arc(0, 0, r, a0, a1);
      g.stroke();
    };
    g.save();
    g.translate(c.px, c.py);
    g.lineCap = 'round';
    g.strokeStyle = 'rgba(0,0,0,0.78)';
    g.lineWidth = lw + 7;
    arc(R, 0, TAU);
    g.strokeStyle = 'rgba(255,255,255,0.3)';
    g.lineWidth = lw;
    arc(R, 0, TAU);
    g.strokeStyle = C.lemon;
    g.globalAlpha = 0.5 + 0.5 * near;
    g.lineWidth = lw + 3 * near;
    arc(R, c.zone.a - c.zone.w / 2, c.zone.a + c.zone.w / 2);
    g.globalAlpha = 1;
    g.strokeStyle = '#fff';
    g.lineWidth = lw + 4;
    g.shadowColor = C.lemon;
    g.shadowBlur = 10 + 10 * near;
    arc(R, c.zone.a - c.zone.core / 2, c.zone.a + c.zone.core / 2);
    g.shadowBlur = 0;
    // the CAST CHAIN meter around the outside: one slot per step of the stage (CAST_STAGE); a GOOD fills half a
    // slot, a PERFECT a whole one
    const inStage = (K.steps % CAST_STAGE) + (K.half % 2) * 0.5;
    const gap = 0.12;
    const span = TAU / CAST_STAGE - gap;
    g.lineWidth = 4;
    for (let i = 0; i < CAST_STAGE; i++) {
      const a0 = -Math.PI / 2 + (i / CAST_STAGE) * TAU + gap / 2;
      g.strokeStyle = 'rgba(255,255,255,0.14)';
      arc(R + lw / 2 + 5, a0, a0 + span);
      const f = clamp(inStage - i, 0, 1);
      if (f > 0) {
        g.strokeStyle = col;
        arc(R + lw / 2 + 5, a0, a0 + span * f);
      }
    }
    // the needle: trail, a dark-outlined bar, a round head
    const dir = Math.sign(c.omega) || 1;
    for (let i = 3; i >= 1; i--) {
      const a = c.needle - dir * 0.08 * i;
      g.globalAlpha = 0.28 / i;
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(Math.cos(a) * R, Math.sin(a) * R, lw * 0.6, 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;
    const x0 = Math.cos(c.needle) * (R - lw - 7);
    const y0 = Math.sin(c.needle) * (R - lw - 7);
    const x1 = Math.cos(c.needle) * (R + lw + 7);
    const y1 = Math.sin(c.needle) * (R + lw + 7);
    g.strokeStyle = '#0b0717';
    g.lineWidth = 8;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
    g.strokeStyle = locked ? C.dim : '#fff';
    g.lineWidth = 4.5;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
    g.fillStyle = locked ? C.dim : '#fff';
    g.strokeStyle = '#0b0717';
    g.lineWidth = 2;
    g.beginPath();
    g.arc(Math.cos(c.needle) * R, Math.sin(c.needle) * R, lw * 0.75, 0, TAU);
    g.fill();
    g.stroke();
    // a hit: the ring flashes in the chain's colour
    const hk = c.hitAt ? (this.t - c.hitAt) / 0.25 : 1;
    if (hk < 1 && !this.reduceMotion) {
      g.globalAlpha = 1 - hk;
      g.strokeStyle = c.hitPerfect ? '#fff' : col;
      g.lineWidth = lw + 8;
      arc(R, 0, TAU);
    }
    g.restore();
  }

  drawTools(g) {
    const T = this.tl;
    const { h: H } = this;
    const { cw, ch } = this.cardSize();
    const box = this.stageBox();
    g.save();
    g.strokeStyle = 'rgba(143,132,184,0.16)';
    g.setLineDash([4, 6]);
    g.strokeRect(box.x, box.y, box.w, box.h);
    g.restore();
    const c = T.cur;
    if (c) this.drawGrand(g, c, false); // a long tool's growing spell, behind everything else
    if (c && c.act && (c.phase === 'work' || c.phase === 'payoff' || c.phase === 'exit')) {
      g.save();
      if (c.phase === 'exit') g.globalAlpha = 1 - clamp((this.t - c.exitAt) / (0.35 / c.ts), 0, 1);
      c.act.draw(g);
      g.restore();
    }
    if (c) {
      if (c.phase === 'summon') this.drawSummon(g, c, cw, ch);
      else if (c.phase === 'reveal') this.drawReveal(g, c, cw, ch);
      else if (c.phase === 'work' || c.phase === 'payoff') {
        this.drawCaster(g, c, cw, ch);
        this.drawGrand(g, c, true);
      }
      else if (c.phase === 'exit' && c.result.ok) {
        const k = clamp((this.t - c.exitAt) / (0.35 / c.ts), 0, 1);
        g.save();
        g.translate(c.px + (22 + T.inv.length * 24 - c.px) * ease(k), c.py + (H - 20 - c.py) * ease(k));
        g.scale(1 - 0.85 * k, 1 - 0.85 * k);
        this.drawCard(g, c, cw, ch);
        g.restore();
      }
    }
    // queued cards wait face-down, glowing their rarity (anticipation)
    T.queue.forEach((q, i) => {
      const x = 16 + i * 20;
      const y = 44 + Math.sin(this.t * 4 + i) * 2;
      g.save();
      g.translate(x, y);
      g.shadowColor = rarityColor(q.r.tier, this.t);
      g.shadowBlur = 10;
      roundRect(g, -7, -10, 14, 20, 3);
      g.fillStyle = '#231546';
      g.fill();
      g.shadowBlur = 0;
      g.strokeStyle = rarityColor(q.r.tier, this.t);
      g.lineWidth = 1.5;
      g.stroke();
      g.restore();
    });
    if (T.queue.length) {
      g.textAlign = 'left';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText(`+${T.queue.length} QUEUED${c && c.ts > 1 ? ` · x${c.ts.toFixed(1)} SPEED` : ''}`, 16 + T.queue.length * 20, 47);
    }
    // deck
    T.inv.forEach((it, i) => {
      const x = 12 + i * 24;
      const y = H - 30;
      const a = ease((this.t - it.born) / 0.3);
      g.save();
      g.globalAlpha = a;
      g.translate(x + 10, y + 10 - (1 - a) * 20);
      roundRect(g, -10, -10, 20, 20, 4);
      g.fillStyle = '#1d1238';
      g.fill();
      g.strokeStyle = it.ok ? rarityColor(it.r.tier, this.t) : C.red;
      g.lineWidth = 1.5;
      g.stroke();
      if (it.skill && it.ok) {
        roundRect(g, -7, -7, 14, 14, 3);
        g.strokeStyle = C.lemon;
        g.lineWidth = 1;
        g.stroke();
      }
      g.fillStyle = it.ok ? it.r.color : C.red;
      g.font = `10px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      glyph(g, it.ok ? it.r.icon : '✗', 0, 1);
      g.restore();
    });
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.cyan;
    g.fillText('SKILL CAST', 12, 24);
    // what a tap does (the needle) is said under the arena (syncTapHint)
  }

  // ── workflow: raid ──────────────────────────────────────────────────
  // Each workflow phase is a boss fight.
  //  - Party members auto-attack with their own weapon (hammer / sword / thunder /
  //    missiles / fireball). Their chip damage approaches, but never reaches, their
  //    share of the boss HP until the member really finishes, so the bar stays honest.
  //  - The player attacks with everything: click = giant hammer, hold = rush,
  //    typing = thrown glyphs, Enter = LINE BREAKER beam, wheel = rockets.
  //    Hit streaks trigger specials (HAMMER RAIN → THUNDER STORM → METEOR → OMNI-STRIKE).
  //    Player damage can push the boss to its last stand but never finishes it.
  //  - Hit feel: hit-stop scaled by weight, knockback spring, white flash, squash,
  //    persistent scars, shake, layered impact sounds, numbers that go up.
  //  - When no event arrives for a while the boss gets angry and spawns minions.
  workflowStart(wf) {
    if (this.pm) return this.pmWorkflow(wf); // an orchestrator RAID plays on the party field
    const phases = (wf.phases || []).map((p, i) => ({
      id: p.id,
      title: p.title,
      idx: i,
      status: 'pending',
      boss: null,
      members: (p.members || []).map((m, j) => ({ id: m.id, label: m.label, idx: j, weapon: WEAPON_CYCLE[(i + j) % WEAPON_CYCLE.length], status: 'pending', at: this.t, dealt: 0, inflight: 0, runSince: 0, atkT: Math.random() * 0.6, atkEvery: 0.6, note: '', noteAt: -9, tokens: 0, x: 0, y: 0, recoil: 0 })),
    }));
    this.wf = { id: wf.id, title: wf.title || 'Workflow', phases, done: false, born: this.t, doneCount: 0, total: phases.reduce((a, p) => a + p.members.length, 0), lastEvent: this.t, minions: [], spawnT: 0.4, routeX: null, enrage: 0 };
    this.armory.clear();
    this.pc = { n: 0, lastAt: -9, total: 0, fired: {}, pop: 0, ever: 0 };
    if (this.theaterBusy()) this.request('workflow');
    else {
      this.lockUntil = 0;
      this.setScene('workflow');
    }
    this.sfx.musicStart();
  }

  raidPhase() {
    const Wf = this.wf;
    if (!Wf || !Wf.phases.length) return null;
    return Wf.phases.find((p) => p.status === 'running') || Wf.phases.find((p) => p.status !== 'done') || Wf.phases[Wf.phases.length - 1];
  }

  raidAlive() {
    if (this.scene !== 'workflow' || !this.wf || this.wf.done) return false;
    const ph = this.raidPhase();
    return !!(ph && ph.boss && !ph.boss.dead && this.t >= ph.boss.born);
  }

  bossPos() {
    const top = 104;
    const bottom = this.h - 40;
    return { x: this.w * 0.66, y: (top + bottom) / 2 + 6, R: Math.max(24, Math.min(this.w * 0.14, (bottom - top) * 0.3)) };
  }

  // a point on (or inside) the boss closest to (x, y)
  onBoss(x, y, frac = 0.85) {
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const cx = bp.x + (ph && ph.boss ? ph.boss.kx : 0);
    const dx = x - cx;
    const dy = y - bp.y;
    const d = Math.hypot(dx, dy);
    const lim = bp.R * frac;
    return d > lim ? [cx + (dx / d) * lim, bp.y + (dy / d) * lim] : [x, y];
  }

  ensureBoss(p) {
    if (!p.boss) {
      const def = BOSSES[p.idx % BOSSES.length];
      // if the previous boss just died, let its explosion play before the next one rises
      const prev = this.wf.phases[p.idx - 1];
      const delay = prev && prev.boss && prev.boss.dead ? Math.max(0, prev.boss.deadAt + 0.6 - this.t) : 0;
      p.boss = { name: def.name, color: def.color, maxHp: SHARE * Math.max(1, p.members.length), shown: 1, born: this.t + delay, flinch: 0, dead: false, deadAt: 0, blink: 0, kx: 0, kv: 0, flash: 0, dizzy: 0, shieldFlash: 0, scars: [] };
      setTimeout(() => this.sfx.bossAppear(), delay * 1000);
    }
    return p.boss;
  }

  bossFrac(p) {
    const dealt = p.members.reduce((a, m) => a + m.dealt, 0);
    return clamp(1 - dealt / p.boss.maxHp, 0, 1);
  }

  // the player has pushed every running member to the honest cap: the boss
  // holds a shield until the agent actually finishes
  lastStand(p) {
    const running = p.members.filter((m) => m.status === 'running');
    return running.length > 0 && running.every((m) => SHARE * 0.95 - m.dealt - m.inflight < 1);
  }

  raidRunning() {
    const p = this.raidPhase();
    return p ? p.members.filter((m) => m.status === 'running').length : 0;
  }

  layoutRaid() {
    const p = this.raidPhase();
    if (!p) return;
    const top = 116;
    const bottom = this.h - 52;
    const k = p.members.length;
    const x = this.w * 0.14;
    p.members.forEach((m, j) => {
      m.x = x;
      m.y = k === 1 ? (top + bottom) / 2 : top + (bottom - top) * (j / (k - 1));
    });
  }

  workflowUpdate(ev) {
    if (this.pm) return this.pmWorkflowUpdate(ev);
    const Wf = this.wf;
    if (!Wf || ev.id !== Wf.id) return;
    Wf.lastEvent = this.t;
    const ph = Wf.phases.find((p) => p.id === ev.phaseId);
    if (!ph) return;
    if (!ev.memberId) {
      ph.status = ev.status;
      if (ev.status === 'running') this.ensureBoss(ph);
      if (ev.status === 'done' || ev.status === 'failed') this.defeatBoss(ph);
      this.sfx.musicIntensity(1 + this.raidRunning());
      return;
    }
    const m = ph.members.find((x) => x.id === ev.memberId);
    if (!m) return;
    if (ph.status === 'pending') ph.status = 'running';
    this.ensureBoss(ph);
    this.layoutRaid();
    if (ev.note) {
      m.note = String(ev.note);
      m.noteAt = this.t;
      this.sfx.bark();
    }
    if (ev.tokens) m.tokens = ev.tokens;
    const prev = m.status;
    m.status = ev.status;
    if (ev.status === 'running' && !m.runSince) m.runSince = this.t;
    if (ev.status !== prev) {
      m.at = this.t;
      if (ev.status === 'done') {
        Wf.doneCount++;
        const rest = SHARE - m.dealt - m.inflight;
        if (rest > 0) this.memberAttack(m, ph, Math.round(rest), true);
        this.spawn(m.x, m.y, 18, { colors: [C.mint, C.lemon, '#fff'], speed: 180, g: 100, life: 0.6 });
        this.pop(m.x + 40, m.y - 20, 'FINISH!', C.mint, 16);
        this.sfx.musicAdvance();
      } else if (ev.status === 'failed') {
        this.sfx.castDone(false);
        this.spawn(m.x, m.y, 18, { colors: [C.red, '#5a1020'], speed: 200, g: 600, life: 0.8, kind: 'debris' });
      }
    }
    this.sfx.musicIntensity(1 + this.raidRunning());
  }

  // ── party attacks ──
  memberAttack(m, ph, dmg, big) {
    const bp = this.bossPos();
    const x = bp.x + (ph.boss ? ph.boss.kx : 0);
    const y = bp.y;
    const R = bp.R;
    m.inflight += dmg;
    m.recoil = 1;
    const impact = (part, w) => (it, idx, last) => this.raidImpact({ x: it.hx, y: it.hy, dmg: part, weight: big && last ? 'heavy' : w, kind: it.kind, by: 'member', m, ph, color: it.color });
    const from = { x0: m.x + 14, y0: m.y };
    const muzzle = () => this.spawn(m.x + 16, m.y, 6, { colors: [C.lemon, '#fff'], speed: 170, g: 0, life: 0.2, angle: 0, spread: 1.2 });
    switch (m.weapon) {
      case 'hammer':
        this.armory.hammer({ x, y, R, size: big ? 1.7 : 1, color: big ? C.lemon : '#ffd23f', onLaunch: () => this.sfx.swing('hammer'), onImpact: impact(dmg, 'medium') });
        break;
      case 'sword':
        this.armory.sword({ x, y, R, color: C.cyan, onLaunch: () => this.sfx.swing('sword'), onImpact: impact(dmg / 2, 'light') });
        this.armory.sword({ x, y, R, color: C.cyan, flip: true, delay: 0.1, onLaunch: () => this.sfx.swing('sword'), onImpact: impact(dmg / 2, 'light') });
        break;
      case 'lightning':
        this.armory.lightning({ x, y, R, color: C.grape, onImpact: impact(dmg, 'medium') });
        break;
      case 'missiles':
        for (let i = 0; i < 4; i++) {
          this.armory.rocket({ ...from, x, y, R, delay: i * 0.06, onLaunch: () => { muzzle(); this.sfx.swing('rocket'); }, onImpact: impact(dmg / 4, 'light') });
        }
        break;
      default:
        this.armory.fireball({ ...from, x, y, R, onLaunch: () => { muzzle(); this.sfx.swing('fireball'); }, onImpact: impact(dmg, 'medium') });
    }
  }

  // ── player attacks ──
  playerSmash(x, y, crit) {
    if (!this.raidAlive()) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const [ix, iy] = this.onBoss(x, y);
    const dmg = 12 * this.econ.effect('drill') * (crit ? 4 : 1);
    this.armory.hammer({ x: bp.x, y: bp.y, R: bp.R, ix, iy, size: crit ? 2.3 : 1.75, color: crit ? '#fff3a8' : C.lemon, wind: 0.12, onLaunch: () => this.sfx.swing('hammer'), onImpact: (it) => this.raidImpact({ x: it.hx, y: it.hy, dmg, weight: crit ? 'ultra' : 'heavy', kind: 'hammer', by: 'player', ph, color: C.lemon, crit }) });
  }

  playerFlurry(x, y) {
    if (!this.raidAlive()) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const crit = Math.random() < this.econ.effect('crit');
    const n = (this.flurryN = (this.flurryN || 0) + 1);
    const dmg = 4 * this.econ.effect('drill') * (crit ? 4 : 1);
    const weight = crit ? 'heavy' : n % 4 === 0 ? 'medium' : 'light';
    const onImpact = (it) => this.raidImpact({ x: it.hx, y: it.hy, dmg, weight, kind: it.kind, by: 'player', ph, color: it.color, crit });
    const [ix, iy] = this.onBoss(x + (Math.random() - 0.5) * 40, y + (Math.random() - 0.5) * 40);
    if (n % 2) {
      this.armory.hammer({ x: bp.x, y: bp.y, R: bp.R, ix, iy, size: crit ? 1.4 : 0.8, wind: 0.08, color: '#ffd23f', onImpact });
    } else {
      this.armory.sword({ x: ix, y: iy, R: bp.R * 0.75, color: C.pink, flip: n % 4 === 0, onLaunch: () => this.sfx.swing('sword'), onImpact });
    }
  }

  typeAttack(key, crit) {
    if (!this.raidAlive()) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const ch = key && key.length === 1 && key.trim() ? key : pick(['ド', 'ー', 'パ', 'ミ', 'ン', '◆', '★']); // i18n-ok: decoration glyphs
    const dmg = (crit ? 10 : 3) * this.econ.effect('drill');
    this.armory.glyph({ x0: this.w * (0.22 + Math.random() * 0.36), y0: this.h + 10, x: bp.x + ph.boss.kx, y: bp.y, R: bp.R, ch, big: crit, onImpact: (it) => this.raidImpact({ x: it.hx, y: it.hy, dmg, weight: crit ? 'heavy' : 'light', kind: 'glyph', by: 'player', ph, color: C.mint, crit }) });
  }

  lineAttack(combo) {
    if (combo > 0 && this.pmFighting()) return this.pmLine(combo);
    if (!this.raidAlive() || combo <= 0) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const total = clamp(combo * 0.9, 6, 90) * this.econ.effect('drill');
    const ticks = 6;
    this.sfx.swing('beam');
    this.pop(this.w * 0.36, bp.y - bp.R - 34, `LINE BREAKER ×${combo}`, C.pink, 18);
    this.armory.beam({ x0: 0, y0: bp.y, x: bp.x + ph.boss.kx, y: bp.y, R: bp.R, ticks, onImpact: (it, idx, last) => this.raidImpact({ x: it.hx + (Math.random() - 0.5) * 20, y: it.hy + (Math.random() - 0.5) * bp.R * 0.6, dmg: total / ticks, weight: last ? 'heavy' : 'light', kind: 'beam', by: 'player', ph, color: C.pink }) });
  }

  wheelAttack(y) {
    if (this.pmFighting()) return this.pmWheel(y);
    if (!this.raidAlive()) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const dmg = 2 * this.econ.effect('drill');
    this.armory.rocket({ x0: -10, y0: clamp(y, 100, this.h - 40), x: bp.x + ph.boss.kx, y: bp.y, R: bp.R, dur: 0.32, color: C.cyan, onLaunch: () => this.sfx.swing('rocket'), onImpact: (it) => this.raidImpact({ x: it.hx, y: it.hy, dmg, weight: 'light', kind: 'rocket', by: 'player', ph, color: C.cyan }) });
  }

  special(name) {
    if (this.pmFighting()) return this.pmSpecial(name);
    if (!this.raidAlive()) return;
    const bp = this.bossPos();
    const ph = this.raidPhase();
    const drill = this.econ.effect('drill');
    const hit = (dmg, weight) => (it) => this.raidImpact({ x: it.hx, y: it.hy, dmg: dmg * drill, weight, kind: it.kind, by: 'player', ph, color: it.color });
    const info = SPECIAL_INFO[name];
    const bpx = this.bossPos();
    this.celebrate({ rain: 2, storm: 3, meteor: 4, omni: 5 }[name] || 2, info.label, { color: info.color, rainbow: name === 'omni', x: bpx.x, y: bpx.y, kind: 'special' });
    this.flashAll = Math.max(this.flashAll, 0.3);
    const x = bp.x + ph.boss.kx;
    const y = bp.y;
    const R = bp.R;
    if (name === 'rain') {
      for (let i = 0; i < 7; i++) this.armory.hammer({ x, y, R, size: 1.25, delay: i * 0.07, wind: 0.12, onLaunch: () => this.sfx.swing('hammer'), onImpact: hit(6, 'medium') });
    } else if (name === 'storm') {
      for (let i = 0; i < 7; i++) this.armory.lightning({ x, y, R, delay: i * 0.06, onImpact: hit(5, 'medium') });
    } else if (name === 'meteor') {
      this.armory.meteor({ W: this.w, x, y, R, onLaunch: () => this.sfx.swing('meteor'), onImpact: hit(40, 'ultra') });
    } else {
      const kinds = ['hammer', 'sword', 'lightning', 'rocket', 'fireball'];
      for (let i = 0; i < 28; i++) {
        const k = kinds[i % kinds.length];
        const o = { x, y, R, delay: i * 0.055, onImpact: hit(3, 'light') };
        const side = { x0: -10, y0: 100 + Math.random() * (this.h - 150) };
        if (k === 'hammer') this.armory.hammer({ ...o, size: 0.9, wind: 0.1 });
        else if (k === 'sword') this.armory.sword({ ...o, flip: i % 2 === 0, color: C.pink });
        else if (k === 'lightning') this.armory.lightning(o);
        else if (k === 'rocket') this.armory.rocket({ ...o, ...side, dur: 0.3 });
        else this.armory.fireball({ ...o, ...side });
      }
      this.armory.meteor({ W: this.w, x, y, R, delay: 28 * 0.055, onLaunch: () => this.sfx.swing('meteor'), onImpact: hit(30, 'ultra') });
    }
  }

  hitstopReq(s) {
    if (!(s > 0)) return;
    // multi-hits get shorter stops so rapid attacks don't feel sluggish
    if (this.t - this.lastStopAt < 0.2) s *= 0.4;
    this.hitstop = Math.max(this.hitstop, s);
    this.lastStopAt = this.t;
  }

  ring(x, y, r, color, life = 0.35, width = 4) {
    this.rings.push({ x, y, r, color, life, width, born: this.t });
    if (this.rings.length > 40) this.rings.shift();
  }

  payout(amount, x, y, crit) {
    if (!this.onReward || !(amount > 0)) return;
    const rect = this.c.getBoundingClientRect();
    this.onReward(amount, rect.left + x, rect.top + y, crit);
  }

  // every hit lands here: damage, juice, numbers, sound, combo, payout
  raidImpact({ x, y, dmg, weight = 'light', kind, by, m, ph, color = '#fff', crit = false }) {
    const Wf = this.wf;
    if (!Wf) return;
    ph = ph || this.raidPhase();
    const b = ph && ph.boss;
    const bp = this.bossPos();
    const W8 = WEIGHTS[weight] || WEIGHTS.light;
    if (by === 'member' && m) {
      m.inflight = Math.max(0, m.inflight - dmg);
      m.dealt = Math.min(SHARE, m.dealt + dmg);
    }
    if (!b || b.dead) {
      this.spawn(x, y, 6, { colors: [color, '#fff'], speed: 140, g: 200, life: 0.3 });
      return;
    }
    let shielded = false;
    if (by === 'player') {
      const running = ph.members.filter((mm) => mm.status === 'running');
      let applied = 0;
      for (const mm of running) {
        const d = Math.min(SHARE * 0.95 - mm.dealt - mm.inflight, dmg / Math.max(1, running.length));
        if (d > 0) {
          mm.dealt += d;
          applied += d;
        }
      }
      shielded = running.length > 0 && applied < dmg * 0.2;
    }
    const shown = Math.max(1, Math.round(dmg * DISPLAY * (0.8 + Math.random() * 0.4)));

    if (shielded) {
      b.shieldFlash = 1;
      this.spawn(x, y, 10, { colors: [C.cyan, '#fff'], speed: 220, g: 0, life: 0.35 });
      this.sfx.shieldHit();
      if (Math.random() < 0.3) this.pop(x, y - 16, 'GUARD', C.cyan, 12);
    } else {
      b.kv += W8.knock * (x <= bp.x + b.kx ? 1 : -1);
      b.flash = Math.max(b.flash, W8.flash);
      b.flinch = Math.min(1, b.flinch + W8.flinch);
      if (W8.dizzy) b.dizzy = Math.max(b.dizzy, W8.dizzy);
      if (weight !== 'light' && b.scars.length < 24) b.scars.push({ dx: (x - bp.x - b.kx) / bp.R, dy: (y - bp.y) / bp.R, rot: Math.random() * TAU, len: 0.1 + Math.random() * 0.14 });
      this.hitstopReq(W8.stop);
      this.shake = Math.max(this.shake, W8.shake);
      if (W8.flashAll) this.flashAll = Math.max(this.flashAll, W8.flashAll);
      this.spawn(x, y, W8.sparks, { colors: [color, '#fff', C.lemon], speed: 200 + W8.shake * 30, g: 250, life: 0.45 });
      if (weight === 'heavy' || weight === 'ultra') {
        this.spawn(x, y, weight === 'ultra' ? 30 : 14, { kind: 'debris', colors: [b.color, '#2a1a4d'], speed: 320, g: 900, life: 1.2, size: 3 });
        this.ring(x, y, weight === 'ultra' ? 170 : 85, color, 0.4, weight === 'ultra' ? 7 : 5);
      } else if (weight === 'medium') {
        this.ring(x, y, 42, color, 0.25, 3);
      }
    }
    const size = { light: 12, medium: 15, heavy: 21, ultra: 30 }[weight] + (crit ? 6 : 0);
    const col = shielded ? C.cyan : crit ? C.lemon : weight === 'ultra' ? C.orange : weight === 'heavy' ? C.lemon : by === 'player' ? C.pink : C.ink;
    this.pop(x + (Math.random() - 0.5) * 28, y - 12 - Math.random() * 12, `${fmtBig(shown)}${crit ? '!' : ''}`, col, size, crit ? -0.22 : (Math.random() - 0.5) * 0.3);
    if (this.scene === 'workflow') this.sfx.weapon(kind, weight, by === 'player' ? this.pc.n : 0);
    if (by === 'player') this.playerHit(shown, x, y, weight, crit);
  }

  playerHit(shown, x, y, weight, crit) {
    const P = this.pc;
    if (this.t - P.lastAt > 1.4) {
      P.n = 0;
      P.total = 0;
      P.fired = {};
      P.encore = 1;
    }
    P.n++;
    P.ever++;
    P.lastAt = this.t;
    P.total += shown;
    P.pop = 1;
    // specials escalate with the streak; a short cooldown keeps them from chaining into a blur
    if (this.t - (P.specialAt || -9) > 1.5) {
      const next = SPECIALS.find((s) => P.n >= s.at && !P.fired[s.at]);
      const encore = P.n >= 200 && Math.floor(P.n / 100) > (P.encore || 1);
      if (next || encore) {
        if (next) P.fired[next.at] = true;
        else P.encore = Math.floor(P.n / 100);
        P.specialAt = this.t;
        this.special(next ? next.name : 'omni');
      }
    }
    const pay = { light: 0.4, medium: 1, heavy: 2, ultra: 5 }[weight] * this.econ.effect('dividend') * (crit ? 5 : 1);
    this.payout(pay, x, y, crit);
  }

  defeatBoss(ph) {
    const b = this.ensureBoss(ph);
    if (b.dead) return;
    ph.members.forEach((m) => {
      m.dealt = SHARE;
      m.inflight = 0;
    });
    b.dead = true;
    b.deadAt = this.t;
    const bp = this.bossPos();
    this.spawn(bp.x, bp.y, 70, { colors: [b.color, C.lemon, '#fff'], speed: 420, g: 300, life: 1.1 });
    this.spawn(bp.x, bp.y, 34, { colors: ['#ffd23f', '#fff3a8'], speed: 320, g: 650, life: 1.6, kind: 'coin' });
    this.ring(bp.x, bp.y, 220, b.color, 0.6, 8);
    this.hitstopReq(0.12);
    this.flashAll = Math.max(this.flashAll, 0.5);
    this.sfx.bossDown();
    this.shake = Math.max(this.shake, 14);
    this.pop(bp.x, bp.y, 'DEFEATED!', C.lemon, 26);
    this.celebrate(2, 'DEFEATED!', { sub: b.name, color: b.color, x: bp.x, y: bp.y, kind: 'raid' });
    this.loot(Math.ceil(10 * ph.members.length * this.econ.effect('dividend')), bp.x, bp.y, 10);
    for (const mn of this.wf.minions) this.spawn(mn.x, mn.y, 8, { colors: [mn.hue, '#fff'], speed: 140, g: 0, life: 0.4 });
    this.wf.minions = [];
  }

  workflowEnd(ev) {
    if (this.pm) return this.pmWorkflowEnd(ev);
    const Wf = this.wf;
    if (!Wf || (ev.id && ev.id !== Wf.id)) return;
    for (const p of Wf.phases) {
      if (p.status !== 'done') {
        p.status = 'done';
        if (p.boss) this.defeatBoss(p);
      }
    }
    Wf.done = true;
    Wf.minions = [];
    this.sfx.musicStop(true);
    this.sfx.fanfare();
    this.lockUntil = this.t + 1.6;
    this.spawn(this.w / 2, this.h / 2, 70, { colors: [C.pink, C.lemon, C.mint, C.cyan], speed: 380, g: 250, life: 1.1 });
    this.pop(this.w / 2, this.h * 0.42, 'RAID CLEAR!', C.lemon, 28);
    this.celebrate(3, 'RAID CLEAR!', { sub: Wf.title, color: C.lemon, x: this.w / 2, y: this.h / 2, kind: 'raid' });
  }

  updateRaid(dt) {
    const Wf = this.wf;
    this.layoutRaid();
    const ph = this.raidPhase();
    const b = ph && ph.boss;
    if (b) {
      const a = -320 * b.kx - 16 * b.kv; // knockback spring
      b.kv += a * dt;
      b.kx += b.kv * dt;
      b.flash = Math.max(0, b.flash - dt * 7);
      b.flinch = Math.max(0, b.flinch - dt * 5);
      b.dizzy = Math.max(0, b.dizzy - dt);
      b.shieldFlash = Math.max(0, b.shieldFlash - dt * 4);
      b.shown += (this.bossFrac(ph) - b.shown) * Math.min(1, dt * 2.2);
      b.blink -= dt;
      if (b.blink < -2.5 - Math.random() * 2) b.blink = 0.12;
    }
    if (ph) for (const m of ph.members) m.recoil = Math.max(0, m.recoil - dt * 6);
    this.pc.pop = Math.max(0, this.pc.pop - dt * 4);
    if (ph && b && !b.dead && this.t >= b.born && dt > 0) {
      for (const m of ph.members) {
        if (m.status !== 'running') continue;
        m.atkT -= dt;
        if (m.atkT > 0) continue;
        m.atkEvery = 0.45 + Math.random() * 0.45;
        m.atkT = m.atkEvery;
        const target = SHARE * 0.9 * (1 - Math.exp(-(this.t - m.runSince) / 3));
        const cap = SHARE * 0.94 - m.dealt - m.inflight;
        const dmg = Math.min(cap, Math.max(0, target - m.dealt - m.inflight) * 0.7 + 2 + Math.random() * 4);
        if (dmg >= 1) this.memberAttack(m, ph, Math.round(dmg), false);
      }
    }
    this.armory.update(dt, (x, y, kind) => {
      if (Math.random() < 0.7) {
        this.spawn(x, y, 1, { colors: kind === 'rocket' ? ['rgba(255,255,255,0.7)', C.dim] : [C.orange, C.lemon, C.red], speed: 30, g: kind === 'rocket' ? -30 : -60, life: kind === 'meteor' ? 0.6 : 0.35, size: kind === 'meteor' ? 4 : 2 });
      }
    });

    if (dt <= 0) return;
    const stall = this.t - Wf.lastEvent;
    Wf.enrage = Wf.done ? 0 : clamp((stall - 1.4) / 1.6, 0, 1);
    if (ph && ph.status === 'running' && b && !b.dead && stall > 1.0 && Wf.minions.length < 5) {
      Wf.spawnT -= dt;
      if (Wf.spawnT <= 0) {
        Wf.spawnT = 0.8 + Math.random() * 0.7;
        const bp = this.bossPos();
        Wf.minions.push({ x: bp.x - bp.R * 0.7, y: bp.y + (Math.random() - 0.5) * bp.R * 1.4, vx: -(26 + Math.random() * 20), vy: (Math.random() - 0.5) * 24, born: this.t, r: 9 + Math.random() * 4, hue: pick([C.red, C.pink, C.orange]) });
        this.sfx.minionSpawn();
      }
    }
    const partyX = this.w * 0.14 + 30;
    for (let i = Wf.minions.length - 1; i >= 0; i--) {
      const mn = Wf.minions[i];
      mn.x += mn.vx * dt;
      mn.y += mn.vy * dt;
      if (mn.y < 110 || mn.y > this.h - 50) mn.vy *= -1;
      if (mn.x < partyX) {
        // reached the party: the members swat it (no penalty, just no reward)
        Wf.minions.splice(i, 1);
        this.spawn(mn.x, mn.y, 8, { colors: [mn.hue, '#fff'], speed: 140, g: 0, life: 0.4 });
      }
    }
  }

  // a minion pops (worth 3); while the boss lives every other tap is a thrown weapon that pays when it lands
  // (null); after the raid a tap is a plain strike
  clickWorkflow(x, y, crit, repeat) {
    const Wf = this.wf;
    if (!Wf) return repeat ? null : { base: this.tapBase() };
    const div = this.econ.effect('dividend');
    for (let i = 0; i < Wf.minions.length; i++) {
      const mn = Wf.minions[i];
      if ((mn.x - x) ** 2 + (mn.y - y) ** 2 < (mn.r + 12) ** 2) {
        Wf.minions.splice(i, 1);
        this.spawn(mn.x, mn.y, 22, { colors: [mn.hue, C.lemon, '#fff'], speed: 240, g: 300, life: 0.6 });
        this.spawn(mn.x, mn.y, 6, { colors: ['#ffd23f'], speed: 220, g: 600, life: 1.0, kind: 'coin' });
        this.hitstopReq(0.03);
        this.sfx.minionPop();
        return { base: Math.ceil(3 * div) };
      }
    }
    // anywhere else in the arena: every input becomes an attack on the boss
    if (this.raidAlive()) {
      if (repeat) this.playerFlurry(x, y);
      else this.playerSmash(x, y, crit);
      return null; // paid on impact
    }
    return repeat ? null : { base: this.tapBase() };
  }

  drawBoss(g, ph, b, bp) {
    const age = this.t - b.born;
    if (age < 0) return;
    let s = back(age / 0.5);
    if (b.dead) {
      const k = (this.t - b.deadAt) / 0.45;
      if (k >= 1) return;
      s *= 1 - ease(k);
    }
    const enr = this.wf.enrage;
    const R = bp.R;
    const cx = bp.x + b.kx;
    g.save();
    g.translate(cx + enr * (Math.random() - 0.5) * 3, bp.y);
    g.scale(s * (1 + b.flinch * 0.14), s * (1 - b.flinch * 0.1));
    const body = new Path2D();
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * TAU;
      const r = R * (1 + 0.06 * Math.sin(a * 5 + this.t * 3) + 0.04 * Math.sin(a * 3 - this.t * 2.2) + enr * 0.05 * Math.sin(a * 9 + this.t * 14));
      if (i) body.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      else body.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    body.closePath();
    const grad = g.createRadialGradient(-R * 0.3, -R * 0.35, R * 0.1, 0, 0, R * 1.15);
    grad.addColorStop(0, b.color);
    grad.addColorStop(1, '#1a0f35');
    g.fillStyle = grad;
    g.shadowColor = enr > 0.3 ? C.red : b.color;
    g.shadowBlur = 18 + enr * 22;
    g.fill(body);
    g.shadowBlur = 0;
    if (enr > 0) {
      g.fillStyle = `rgba(255,79,94,${enr * 0.35})`;
      g.fill(body);
    }
    // scars stay (permanence)
    g.strokeStyle = 'rgba(11,7,23,0.55)';
    g.lineWidth = 2;
    for (const sc of b.scars) {
      const sx = sc.dx * R;
      const sy = sc.dy * R;
      if (sx * sx + sy * sy > R * R * 0.85) continue;
      const lx = Math.cos(sc.rot) * sc.len * R;
      const ly = Math.sin(sc.rot) * sc.len * R;
      g.beginPath();
      g.moveTo(sx - lx, sy - ly);
      g.lineTo(sx + ly * 0.3, sy - lx * 0.3);
      g.lineTo(sx + lx, sy + ly);
      g.stroke();
    }
    g.lineWidth = 3;
    g.strokeStyle = enr > 0.5 ? C.red : b.color;
    g.stroke(body);
    // eye (× when dizzy from a heavy hit)
    const ex = -R * 0.12;
    const ey = -R * 0.14;
    const er = R * 0.34;
    if (b.dizzy > 0) {
      g.strokeStyle = '#fff';
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(ex - er * 0.6, ey - er * 0.6);
      g.lineTo(ex + er * 0.6, ey + er * 0.6);
      g.moveTo(ex + er * 0.6, ey - er * 0.6);
      g.lineTo(ex - er * 0.6, ey + er * 0.6);
      g.stroke();
      g.fillStyle = C.lemon;
      g.font = `${Math.round(R * 0.25)}px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      for (let i = 0; i < 3; i++) {
        const a = this.t * 6 + (i * TAU) / 3;
        g.fillText('★', Math.cos(a) * R * 0.7, -R * 0.95 + Math.sin(a) * R * 0.18);
      }
    } else {
      const open = b.blink > 0 ? 0.12 : 1;
      g.fillStyle = '#fff';
      g.beginPath();
      g.ellipse(ex, ey, er, er * open, 0, 0, TAU);
      g.fill();
      if (open === 1) {
        g.fillStyle = '#0b0717';
        g.beginPath();
        g.arc(ex - er * 0.4 + Math.sin(this.t * 1.3) * er * 0.12, ey + Math.sin(this.t * 0.7) * er * 0.15, er * 0.45 * (1 - b.flinch * 0.45), 0, TAU);
        g.fill();
      }
    }
    if (enr > 0.15) {
      g.strokeStyle = '#0b0717';
      g.lineWidth = 4;
      g.beginPath();
      g.moveTo(ex - er * 1.1, ey - er * 1.2);
      g.lineTo(ex + er * 0.9, ey - er * 0.7 - enr * er * 0.35);
      g.stroke();
    }
    g.strokeStyle = '#0b0717';
    g.lineWidth = 3;
    g.beginPath();
    const mw = R * 0.6;
    const my = R * 0.42;
    for (let i = 0; i <= 6; i++) {
      const px = -mw / 2 + (mw * i) / 6;
      const py = my + (i % 2 ? -1 : 1) * R * (0.05 + b.flinch * 0.09 + enr * 0.05);
      if (i) g.lineTo(px, py);
      else g.moveTo(px, py);
    }
    g.stroke();
    // white impact flash
    if (b.flash > 0) {
      g.fillStyle = `rgba(255,255,255,${b.flash * 0.85})`;
      g.fill(body);
    }
    g.restore();

    // last stand: a shield holds until the agent really finishes
    if (!b.dead && this.lastStand(ph)) {
      g.save();
      g.strokeStyle = C.cyan;
      g.globalAlpha = 0.35 + 0.55 * b.shieldFlash;
      g.lineWidth = 2;
      g.setLineDash([10, 6]);
      g.lineDashOffset = -this.t * 30;
      g.beginPath();
      g.arc(cx, bp.y, R * 1.28, 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = `rgba(79,216,255,${0.05 + 0.18 * b.shieldFlash})`;
      g.fill();
      g.restore();
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.cyan;
      g.fillText(t('arena.lastStand'), cx, bp.y + R * 1.28 + 14);
    }

    // HP bar with a lagging "ghost" chunk
    const frac = this.bossFrac(ph);
    const bw = Math.min(this.w * 0.42, R * 2.8);
    const bx = bp.x - bw / 2;
    const by = bp.y - R - 20;
    g.fillStyle = 'rgba(255,255,255,0.1)';
    g.fillRect(bx, by, bw, 7);
    g.fillStyle = 'rgba(255,255,255,0.75)';
    g.fillRect(bx, by, bw * b.shown, 7);
    g.fillStyle = enr > 0.5 ? C.red : b.color;
    g.fillRect(bx, by, bw * frac, 7);
    g.textAlign = 'left';
    g.font = `10px ${FONT_DISPLAY}`;
    g.fillStyle = b.color;
    g.fillText(b.name, bx, by - 5);
    g.textAlign = 'right';
    g.font = `9px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    g.fillText(`HP ${fmtBig(frac * b.maxHp * DISPLAY)}`, bx + bw, by - 5);
  }

  drawWorkflow(g) {
    const Wf = this.wf;
    if (!Wf) return;
    const { w: W, h: H } = this;
    this.layoutRaid();
    const ph = this.raidPhase();

    // header
    g.textAlign = 'left';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.pink;
    g.fillText('RAID', 12, 22);
    g.textAlign = 'right';
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`${Wf.title} · ${Wf.doneCount}/${Wf.total}`, W - 12, 22);

    // route strip
    const n = Wf.phases.length;
    const ry = 50;
    const rx0 = 44;
    const rx1 = W - 44;
    const nodeX = (i) => (n === 1 ? W / 2 : rx0 + (rx1 - rx0) * (i / (n - 1)));
    g.strokeStyle = 'rgba(143,132,184,0.3)';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(nodeX(0), ry);
    g.lineTo(nodeX(n - 1), ry);
    g.stroke();
    const curIdx = ph ? ph.idx : 0;
    if (curIdx > 0) {
      g.strokeStyle = C.pink;
      g.beginPath();
      g.moveTo(nodeX(0), ry);
      g.lineTo(nodeX(curIdx), ry);
      g.stroke();
    }
    Wf.phases.forEach((p, i) => {
      const x = nodeX(i);
      g.beginPath();
      g.arc(x, ry, 7, 0, TAU);
      if (p.status === 'done') {
        g.fillStyle = C.mint;
        g.fill();
      } else if (p.status === 'running') {
        g.fillStyle = C.lemon;
        g.fill();
        g.strokeStyle = C.lemon;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(x, ry, 10 + 2 * Math.sin(this.t * 6), 0, TAU);
        g.stroke();
      } else {
        g.fillStyle = C.bg;
        g.fill();
        g.strokeStyle = C.dim;
        g.lineWidth = 1.5;
        g.stroke();
      }
      g.textAlign = 'center';
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = p.status === 'done' ? C.mint : p.status === 'running' ? C.lemon : C.dim;
      g.fillText(p.title, x, ry + 22);
    });
    const tx = nodeX(Wf.done ? n - 1 : curIdx);
    Wf.routeX = Wf.routeX == null ? tx : Wf.routeX + (tx - Wf.routeX) * 0.06;
    const moving = Math.abs(tx - Wf.routeX) > 2;
    const tyy = ry - 15 - (moving ? Math.abs(Math.sin(this.t * 10)) * 5 : Math.sin(this.t * 3) * 2);
    g.fillStyle = C.lemon;
    g.beginPath();
    g.moveTo(Wf.routeX, tyy - 6);
    g.lineTo(Wf.routeX + 5, tyy);
    g.lineTo(Wf.routeX, tyy + 6);
    g.lineTo(Wf.routeX - 5, tyy);
    g.closePath();
    g.fill();

    if (!ph) return;
    const bp = this.bossPos();
    if (ph.boss && this.t >= ph.boss.born) this.drawBoss(g, ph, ph.boss, bp);
    else if (!Wf.done) {
      g.textAlign = 'center';
      g.font = `12px ${FONT_DISPLAY}`;
      g.fillStyle = C.dim;
      glyphText(g, `NEXT ▶ ${ph.title}`, bp.x, bp.y + 40);
    }

    this.armory.draw(g);

    // minions
    for (const mn of Wf.minions) {
      const wob = 1 + 0.12 * Math.sin(this.t * 10 + mn.born * 7);
      g.fillStyle = mn.hue;
      g.beginPath();
      g.ellipse(mn.x, mn.y, mn.r * wob, mn.r / wob, 0, 0, TAU);
      g.fill();
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(mn.x - mn.r * 0.35, mn.y - mn.r * 0.15, mn.r * 0.3, 0, TAU);
      g.arc(mn.x + mn.r * 0.25, mn.y - mn.r * 0.15, mn.r * 0.3, 0, TAU);
      g.fill();
      g.fillStyle = '#0b0717';
      g.beginPath();
      g.arc(mn.x - mn.r * 0.45, mn.y - mn.r * 0.1, mn.r * 0.14, 0, TAU);
      g.arc(mn.x + mn.r * 0.15, mn.y - mn.r * 0.1, mn.r * 0.14, 0, TAU);
      g.fill();
      if (Math.sin(this.t * 8 + mn.born) > 0) {
        g.textAlign = 'center';
        g.font = `10px ${FONT_DISPLAY}`;
        g.fillStyle = C.lemon;
        g.fillText('!', mn.x, mn.y - mn.r - 4);
      }
    }

    // party
    const bubbleMax = Math.max(60, bp.x - bp.R - (W * 0.14 + 26) - 10);
    for (const m of ph.members) {
      const r = 13;
      g.save();
      g.translate(m.x - m.recoil * 6, m.y);
      if (m.status === 'running') {
        const pulse = 1 + 0.08 * Math.sin(this.t * 9 + m.idx) + m.recoil * 0.15;
        g.fillStyle = 'rgba(163,123,255,0.4)';
        g.beginPath();
        g.arc(0, 0, r * pulse, 0, TAU);
        g.fill();
        g.strokeStyle = C.grape;
        g.lineWidth = 2;
        g.stroke();
        g.strokeStyle = C.lemon;
        g.lineWidth = 2.5;
        g.beginPath();
        g.arc(0, 0, r + 5, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(1 - m.atkT / m.atkEvery, 0, 1));
        g.stroke();
        g.fillStyle = C.ink;
        g.font = `11px ${FONT_DISPLAY}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        glyphText(g, WEAPON_ICON[m.weapon] || '•', 0, 1);
      } else if (m.status === 'done' || m.status === 'failed') {
        const sc = back((this.t - m.at) / 0.35);
        g.scale(sc, sc);
        g.fillStyle = m.status === 'done' ? C.mint : C.red;
        g.beginPath();
        g.arc(0, 0, r, 0, TAU);
        g.fill();
        g.fillStyle = '#0b0717';
        g.font = `13px ${FONT_DISPLAY}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(m.status === 'done' ? '✓' : '✗', 0, 1);
      } else {
        g.fillStyle = C.bg;
        g.strokeStyle = C.dim;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(0, 0, r - 2, 0, TAU);
        g.fill();
        g.stroke();
      }
      g.restore();
      g.textBaseline = 'alphabetic';
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = m.status === 'pending' ? C.dim : C.ink;
      g.fillText(m.label, m.x, m.y + r + 12);
      if (m.tokens) {
        g.fillStyle = C.dim;
        g.fillText(`${m.tokens >= 1000 ? `${(m.tokens / 1000).toFixed(1)}k` : m.tokens} tok`, m.x, m.y + r + 23);
      }
      const age = this.t - m.noteAt;
      if (m.note && age < 2.6) {
        g.font = `10px ${FONT_MONO}`;
        const text = fitText(g, m.note, bubbleMax - 14);
        const tw = g.measureText(text).width + 14;
        const bx = m.x + r + 12;
        const by = m.y - r - 16;
        g.globalAlpha = Math.min(1, (2.6 - age) / 0.4) * Math.min(1, age / 0.1);
        roundRect(g, bx, by, tw, 18, 6);
        g.fillStyle = C.ink;
        g.fill();
        g.beginPath();
        g.moveTo(bx + 4, by + 18);
        g.lineTo(bx - 4, by + 24);
        g.lineTo(bx + 12, by + 18);
        g.closePath();
        g.fill();
        g.fillStyle = '#1a1030';
        g.textAlign = 'left';
        g.fillText(text, bx + 7, by + 13);
        g.globalAlpha = 1;
      }
    }

    // player hit streak (top right)
    const P = this.pc;
    if (P.n > 1 && this.t - P.lastAt < 1.6) {
      const a = clamp((1.6 - (this.t - P.lastAt)) / 0.4, 0, 1);
      g.save();
      g.globalAlpha = a;
      g.translate(W - 14, 102);
      g.rotate(-0.05);
      const s = 1 + P.pop * 0.35;
      g.scale(s, s);
      g.textAlign = 'right';
      g.font = `24px ${FONT_DISPLAY}`;
      g.lineWidth = 5;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText(`${P.n} HITS`, 0, 0);
      g.fillStyle = P.n >= 100 ? C.pink : P.n >= 50 ? C.orange : P.n >= 25 ? C.grape : P.n >= 10 ? C.lemon : C.ink;
      g.fillText(`${P.n} HITS`, 0, 0);
      g.restore();
      g.globalAlpha = a;
      g.textAlign = 'right';
      g.font = `10px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      g.fillText(`TOTAL ${fmtBig(P.total)}`, W - 14, 118);
      const nx = SPECIALS.find((sp) => sp.at > P.n);
      if (nx) {
        g.fillStyle = C.dim;
        g.fillText(`${nx.at - P.n} → ${SPECIAL_INFO[nx.name].label.replace(/!+$/, '')}`, W - 14, 130);
      }
      g.globalAlpha = 1;
    }

    // footer: party progress + hints
    const frac = Wf.total ? Wf.doneCount / Wf.total : 0;
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(12, H - 14, W - 24, 5);
    const pg = g.createLinearGradient(12, 0, W - 12, 0);
    pg.addColorStop(0, C.pink);
    pg.addColorStop(1, C.lemon);
    g.fillStyle = pg;
    g.fillRect(12, H - 14, (W - 24) * frac, 5);
    g.textAlign = 'center';
    g.font = `10px ${FONT_DISPLAY}`;
    if (Wf.enrage > 0.3) {
      g.globalAlpha = 0.55 + 0.45 * Math.sin(this.t * 7);
      g.fillStyle = C.lemon;
      g.fillText('BOSS ENRAGED — CLICK IT · POP THE MINIONS!', W / 2, H - 22);
      g.globalAlpha = 1;
    } else if (P.ever < 12 && !Wf.done && !this.touch) {
      // the keyboard / wheel inputs (a phone has the tap line under the arena instead)
      g.globalAlpha = 0.5 + 0.3 * Math.sin(this.t * 4);
      g.fillStyle = C.ink;
      g.fillText('CLICK=HAMMER · HOLD=RUSH · TYPE=THROW · ⏎=BEAM · WHEEL=ROCKETS', W / 2, H - 22);
      g.globalAlpha = 1;
    }
  }

  // ══ party mode (orchestrator) ═══════════════════════════════════════
  // One orchestrator turn is one continuous story on the 'party' scene, told in stages:
  //   plan    WAR ROOM: the planner reads the objective; its words are written on the scroll
  //           (the planner's own stream when main.js can tap it, else the objective's words)
  //   deal    the plan's task cards are dealt onto the table, one per beat, in columns by level
  //   gate    AWAITING ORDERS: PARTY SELECT is open; empty slots pulse, heroes idle on the bench
  //   field   RAID FIELD: the cards turn into monsters and the heroes march in. One lane per
  //           task, grouped by phase; later phases stay fogged until their dependencies finish
  //   judge   JUDGEMENT: the reviewer stamps ✓/✗ and the score on every lane
  //   merge   MERGE TITAN: the winning branches feed a titan; the merge BOSS decides its fate
  //   finale  RAID CLEAR / PARTIAL / FAILED / ABORTED / CANCELLED, then the result screen
  // Why it looks like this:
  //  - Waiting must never look frozen. Occupied time feels shorter than empty time, and
  //    unexplained waits feel longest (Maister, "The Psychology of Waiting Lines"), so every wait
  //    says what it waits for (the plan, your orders, t1, your call, the judge), keeps moving and
  //    leaves something to click. Showing the work itself makes a wait feel worth it ("labor
  //    illusion", Buell & Norton): the planner's words on the scroll, every tool call as a skill.
  //  - Progress stays honest, as in the RAID: a monster never drops before its worker is done;
  //    player hits push it to a LAST STAND at most. While a worker is alive its HP bar keeps
  //    flowing backward ribs (animated ribbing makes a bar feel faster: Harrison et al.,
  //    "Rethinking the Progress Bar").
  //  - Readability first: one lane = one task = "who vs. what". Hero colour = provider, monster
  //    shape and colour = task type, one status glyph per lane, running lanes get the most room,
  //    and idle loops are de-synchronised so a row of heroes never moves like one machine.
  //  - Escalation follows real weight: auto-attacks (soft ticks) < a tool call (a named skill) <
  //    a task done (loot + jangle) < a phase cleared (celebration) < MERGED / RAID CLEAR.

  pmInfo() {
    const P = this.pm;
    if (P && P.stage === 'finale' && P.finale) {
      const f = FINALE[P.finale.status] || FINALE.done;
      return { label: `PARTY · ${f.title.replace(/!+$/, '')}`, color: f.color };
    }
    return (P && STAGE_INFO[P.stage]) || STAGE_INFO.plan;
  }

  pmStage(stage) {
    const P = this.pm;
    if (!P || P.stage === stage) return;
    P.stage = stage;
    P.stageAt = this.t;
    if (this.scene !== 'party') return;
    if (!this.pmQuiet) this.wipe = Math.max(this.wipe, 0.55);
    if (this.onScene) this.onScene('party', this.pmInfo());
  }

  pmLanes() {
    const P = this.pm;
    return P ? P.order.map((id) => P.lanes.get(id)).filter(Boolean) : [];
  }

  pmSort() {
    const P = this.pm;
    P.order.sort((a, b) => P.lanes.get(a).level - P.lanes.get(b).level || numId(a) - numId(b));
    P.order.forEach((id, i) => (P.lanes.get(id).idx = i));
  }

  // the lane of task `id` (created on first sight); info may carry type, title, level, dependsOn, writes
  pmLane(id, info = {}) {
    const P = this.pm;
    id = String(id);
    let L = P.lanes.get(id);
    if (!L) {
      L = { id, type: 'implement', title: '', level: 0, deps: [], writes: true, status: 'pending', idx: P.order.length, hero: null, ghost: null, plan: null, mon: null, verdict: null, wait: null, card: null, h: 0, y: 0, runSince: 0, locked: false, unlockAt: -9, blockAt: -9, benched: false, label: '', phase: Math.random() * TAU, rank: null };
      P.lanes.set(id, L);
      P.order.push(id);
    }
    if (info.type) L.type = String(info.type);
    if (info.title != null) L.title = String(info.title);
    if (info.level != null) L.level = Number(info.level) || 0;
    if (Array.isArray(info.dependsOn)) L.deps = info.dependsOn.map(String);
    if (info.writes != null) L.writes = !!info.writes;
    L.tp = typeInfo(L.type, P.catalog);
    const def = monsterOf(L.type);
    if (!L.mon) L.mon = { name: def.name, shape: def.shape, color: L.tp.color, dealt: 0, inflight: 0, shown: 1, flash: 0, kx: 0, kv: 0, flinch: 0, shield: 0, dead: false, deadAt: 0, laugh: -9, phase: Math.random() * TAU, morphAt: null, morphed: false };
    else if (!L.mon.dead) Object.assign(L.mon, { name: def.name, shape: def.shape, color: L.tp.color });
    this.pmSort();
    return L;
  }

  pmHero({ ref = null, label = '', attempt = 1 } = {}) {
    const provider = providerOfRef(ref) || providerOfLabel(label);
    const look = PROVIDERS[provider] || { color: HERO_PALETTE[hashOf(ref || label) % HERO_PALETTE.length], glyph: '◆' };
    return { ref, label, provider, color: look.color, glyph: look.glyph, name: heroName(label, ref), attempt, state: 'idle', enterAt: -9, phase: Math.random() * TAU, atkT: 0.4 + Math.random() * 0.9, swingAt: -9, hurt: 0, tokens: 0, mana: 0, note: '', noteAt: -9, noteColor: C.ink, skill: null, koAt: -9, goneAt: -9, waitAt: -9 };
  }

  // who is planned for a lane: formation slots (modelRef), member labels, later the dispatch itself
  pmPlanHero(L, plan) {
    const prev = L.plan || {};
    L.plan = { ref: plan.ref || prev.ref || null, label: plan.label || prev.label || '' };
    if (/🪑/.test(L.plan.label) && !plan.ref) L.benched = true; // every candidate was benched
    if (L.benched && !plan.ref) return;
    if (!L.hero) {
      if (this.pm.marched) {
        L.hero = this.pmHero(L.plan);
        L.hero.enterAt = this.t;
      }
      return;
    }
    if (L.hero.state !== 'idle' && L.hero.state !== 'fight') return;
    const f = this.pmHero(L.plan);
    Object.assign(L.hero, { ref: f.ref, label: f.label, provider: f.provider, color: f.color, glyph: f.glyph, name: f.name });
  }

  pmTypeFromLabel(label) {
    const icon = String(label || '').split(' ')[0];
    const tp = (this.pm.catalog || []).find((x) => x.icon === icon) || BUILTIN_TYPES.find((x) => x.icon === icon);
    return tp ? tp.id : 'implement';
  }

  // orch.start: the WAR ROOM opens
  partyStart(run = {}) {
    this.armory.clear();
    this.pc = { n: 0, lastAt: -9, total: 0, fired: {}, pop: 0, ever: 0 };
    this.pm = {
      run,
      objective: String(run.objective || ''),
      authority: Number(run.authority) || 2,
      isolation: run.isolation || '',
      stage: 'plan',
      stageAt: this.t,
      born: this.t,
      done: false,
      lanes: new Map(),
      order: [],
      catalog: null,
      deck: [],
      nextDeal: 0,
      dealN: 0,
      swept: [],
      gate: null,
      gateWanted: false,
      bench: [],
      ink: { buf: '', seen: new Map(), pending: [], lines: [], cur: '', word: null, acc: 0, ideas: 0, energy: 0, glow: 0, doodle: 0 },
      runes: [],
      runeT: 0,
      marched: false,
      marchWanted: false,
      marchAt: -9,
      slamAt: -9,
      slam: null,
      phaseDone: {},
      shots: [],
      judge: null,
      stampQ: [],
      nextStamp: 0,
      titan: null,
      noMerge: false,
      integrator: null,
      finale: null,
      sparkQ: [],
      nextSpark: 0,
      doneCount: 0,
      lastEvent: this.t,
      cancelled: null,
    };
    this.pmInk(`${this.pm.objective} `);
    this.lockUntil = 0;
    this.queued = null;
    if (this.scene === 'party') {
      this.wipe = 1;
      if (this.onScene) this.onScene('party', this.pmInfo());
    } else this.setScene('party');
    if (!this.pmQuiet) this.sfx.warRoom();
  }

  // orchestrator events (orch.* and the approvals) → the party arena
  orchEvent(ev) {
    if (!ev || !ev.type) return;
    if (ev.type === 'orch.start') {
      this.partyStart(ev.run || {});
      return;
    }
    const P = this.pm;
    if (!P) return;
    P.lastEvent = this.t;
    switch (ev.type) {
      case 'orch.plan':
        this.pmPlan(ev);
        break;
      case 'orch.party.request':
        this.pmGate(ev.gate || {});
        break;
      case 'orch.party.resolved':
        this.pmResolved(ev);
        break;
      case 'orch.party':
        this.pmAuto(ev);
        break;
      case 'orch.task':
        this.pmTask(ev);
        break;
      case 'orch.dispatch.end':
        this.pmDispatchEnd(ev);
        break;
      case 'orch.review':
        this.pmReview();
        break;
      case 'orch.verdict':
        this.pmVerdict(ev);
        break;
      case 'orch.merge':
        this.pmMerge(ev);
        break;
      case 'orch.end':
        this.pmEnd(ev);
        break;
      case 'approval.request':
      case 'approval.resolved':
      case 'approval.auto':
        this.pmApproval(ev);
        break;
      default:
        break;
    }
  }

  // every party-relevant session event: live (main.js), catch-up, and the simulation
  partyFeed(ev) {
    if (!ev) return;
    if (ev.type === 'workflow.start') this.workflowStart(ev.workflow || {});
    else if (ev.type === 'workflow.update') this.workflowUpdate(ev);
    else if (ev.type === 'workflow.end') this.workflowEnd(ev);
    else if (ev.type === 'dev.planner') this.plannerDelta(ev.ev && ev.ev.text);
    else this.orchEvent(ev);
  }

  // joining a session mid-RAID: rebuild the party from the backlog without effects, then settle
  // every animation so the arena opens on the right stage. false = nothing (left) to show.
  orchRestore(events = []) {
    const i = events.findIndex((e) => e && e.type === 'orch.start');
    if (i < 0 || events.some((e) => e && e.type === 'orch.end')) return false;
    this.pmQuiet = true;
    try {
      for (const ev of events.slice(i)) this.partyFeed(ev);
      this.pmSettle();
    } finally {
      this.pmQuiet = false;
    }
    return true;
  }

  pmSettle() {
    const P = this.pm;
    if (!P) return;
    while (P.deck.length) {
      const L = P.lanes.get(P.deck.shift());
      if (L) L.card = { at: -9, landed: true };
    }
    if (P.marchWanted) this.pmMarch();
    if (P.gateWanted && P.stage === 'deal') this.pmStage('gate');
    for (const L of this.pmLanes()) {
      if (L.hero) L.hero.enterAt = -9;
      if (L.ghost) L.ghost.goneAt = -9;
      L.unlockAt = -9;
      L.locked = this.pmLocked(L);
      const M = L.mon;
      if (!M) continue;
      M.morphAt = -9;
      M.morphed = true;
      if (M.dead) M.deadAt = -9;
      else if (L.status === 'running') M.dealt = Math.min(SHARE * 0.95, this.pmTarget(L));
      M.shown = this.pmFrac(L);
    }
    while (P.stampQ.length) this.pmStamp(P.stampQ.shift());
    P.slamAt = -9;
    P.marchAt = -9;
    if (P.titan) P.titan.at = -9;
    if (P.judge) P.judge.at = -9;
    if (P.marched && !P.finale) this.sfx.musicStart();
    this.pops = [];
    this.parts = [];
    this.rings = [];
  }

  // ── WAR ROOM: the planner's words on the scroll ──
  pmInk(text) {
    const I = this.pm.ink;
    I.buf += String(text || '');
    this.harvestWords(I);
  }

  // the planner's own transcript (main.js taps its dispatch stream; the replay carries it)
  plannerDelta(text) {
    const P = this.pm;
    if (!P || !text || P.stage !== 'plan') return;
    P.ink.energy = Math.min(1, P.ink.energy + String(text).length * 0.01);
    this.pmInk(text);
  }

  // cards on the table fly off (a replan), then the lanes start over
  pmSweep() {
    const P = this.pm;
    const tb = this.pmTable();
    P.swept = this.pmLanes()
      .filter((L) => L.card)
      .map((L) => ({ L, x: L.cx, y: L.cy, w: tb.cw, h: tb.ch, at: this.t }));
    P.lanes = new Map();
    P.order = [];
    P.deck = [];
  }

  pmPlan(ev) {
    const P = this.pm;
    const tasks = Array.isArray(ev.tasks) ? ev.tasks : [];
    if (P.lanes.size && !P.marched) this.pmSweep();
    for (const x of tasks) if (x && x.id != null) this.pmLane(x.id, x);
    P.summary = String(ev.summary || '');
    P.deck = this.pmLanes()
      .filter((L) => !L.card)
      .map((L) => L.id);
    P.nextDeal = this.t + (this.pmQuiet ? 0 : 0.35);
    if (P.stage === 'plan') this.pmStage('deal');
  }

  pmGate(gate) {
    const P = this.pm;
    if (Array.isArray(gate.catalog) && gate.catalog.length) {
      P.catalog = gate.catalog;
      for (const L of this.pmLanes()) this.pmLane(L.id, {});
    }
    if (!P.lanes.size && Array.isArray(gate.tasks)) {
      for (const x of gate.tasks) if (x && x.id != null) this.pmLane(x.id, x);
      P.deck = this.pmLanes()
        .filter((L) => !L.card)
        .map((L) => L.id);
    }
    P.gate = { at: this.t, slots: new Map() };
    for (const s of gate.slots || []) if (s && s.taskId != null && s.modelRef) P.gate.slots.set(String(s.taskId), this.pmHero({ ref: s.modelRef }));
    const models = ((gate.roster && gate.roster.models) || []).filter((m) => m && m.ready && !m.benched);
    P.bench = models.slice(0, 7).map((m) => {
      const h = this.pmHero({ ref: m.modelRef });
      h.name = heroName(` · ${m.label || ''}`, m.modelRef);
      return h;
    });
    P.gateWanted = true;
    if (P.stage === 'plan') this.pmStage(P.deck.length ? 'deal' : 'gate');
    else if (!P.deck.length && P.stage === 'deal') this.pmStage('gate');
  }

  pmResolved(ev) {
    const P = this.pm;
    P.gateWanted = false;
    if (ev.action === 'start') this.pmMarch();
    else if (ev.action === 'replan') {
      P.gate = null;
      this.pmSweep();
      P.ink.lines = [];
      P.ink.cur = '';
      P.ink.word = null;
      this.pmStage('plan');
    } else if (ev.action === 'cancel') {
      P.gate = null;
      P.cancelled = this.t;
    }
  }

  // orch.party (Ⅰ AUTO): the slots say who fights what; a task with no slot gets an empty chair
  pmAuto(ev) {
    const P = this.pm;
    for (const x of ev.tasks || []) if (x && x.id != null) this.pmLane(x.id, x);
    const slotted = new Set();
    for (const s of ev.slots || []) {
      const L = s && s.taskId != null && P.lanes.get(String(s.taskId));
      if (!L || !s.modelRef) continue;
      slotted.add(L.id);
      this.pmPlanHero(L, { ref: s.modelRef });
    }
    for (const L of this.pmLanes()) if (!slotted.has(L.id) && !(L.plan && L.plan.ref)) L.benched = true;
    P.deck = P.deck.filter((id) => P.lanes.has(id));
    for (const L of this.pmLanes()) if (!L.card && !P.deck.includes(L.id)) P.deck.push(L.id);
    this.pmMarch();
  }

  // the party marches in: cards fly to the right and become monsters, heroes run in from the left
  pmMarch() {
    const P = this.pm;
    if (P.marched) return;
    if (P.deck.length && !this.pmQuiet) {
      P.marchWanted = true; // let the deal finish first
      return;
    }
    P.marchWanted = false;
    P.marched = true;
    P.marchAt = this.t;
    P.gateWanted = false;
    this.pmTable(); // remember where every card lies, so it can fly from there
    const lanes = this.pmLanes();
    lanes.forEach((L, i) => {
      if (!L.card) L.card = { at: -9, landed: true };
      if (!L.hero && !L.benched) {
        L.hero = this.pmHero(L.plan || {});
        L.hero.enterAt = this.t + 0.25 + i * 0.12;
        if (L.status === 'running') L.hero.state = 'fight';
      }
      if (L.mon) L.mon.morphAt = this.t + 0.1 + i * 0.07;
    });
    P.slamAt = this.t + 0.95 + lanes.length * 0.12;
    this.pmStage('field');
    if (!this.pmQuiet) this.sfx.march(lanes.length);
  }

  // workflow.start (party): phases → levels, member labels → who fights
  pmWorkflow(wf) {
    const P = this.pm;
    P.wfId = wf.id || P.wfId;
    let li = 0;
    for (const p of wf.phases || []) {
      const members = p.members || [];
      if (p.id === 'REVIEW' || p.id === 'MERGE' || members.every((m) => String(m.id).startsWith('@'))) continue;
      const level = /^L\d+$/.test(String(p.id)) ? Number(String(p.id).slice(1)) : li;
      li++;
      for (const m of members) {
        const label = String(m.label || '');
        const info = { level };
        if (!P.lanes.has(String(m.id))) info.type = this.pmTypeFromLabel(label);
        const L = this.pmLane(m.id, info);
        L.label = label;
        this.pmPlanHero(L, { label });
      }
    }
    this.pmMarch();
  }

  pmWorkflowUpdate(ev) {
    const P = this.pm;
    P.lastEvent = this.t;
    if (!ev.memberId) {
      const pid = String(ev.phaseId || '');
      if (/^L\d+$/.test(pid) && (ev.status === 'done' || ev.status === 'failed') && !P.phaseDone[pid]) {
        P.phaseDone[pid] = ev.status;
        this.pmPhaseClear(Number(pid.slice(1)), ev.status);
      }
      if (pid === 'MERGE' && ev.status === 'running') this.pmTitanRise();
      return;
    }
    if (ev.memberId === '@review') {
      if (ev.status === 'running') this.pmReview();
      return;
    }
    if (ev.memberId === '@merge') {
      if (ev.status === 'running') this.pmTitanRise(ev.note);
      return;
    }
    const L = P.lanes.get(String(ev.memberId));
    if (!L) return;
    if (ev.tokens) this.pmTokens(L, Number(ev.tokens) || 0);
    const note = String(ev.note || '');
    if (note && ev.status === 'running') {
      if (note.startsWith('✦')) this.pmSkill(L, note.replace(/^✦\s*/, ''));
      else if (note.startsWith('✗')) this.pmHurt(L, note);
      else if (!note.startsWith('↻')) this.pmNote(L, note, C.ink);
    }
    if (ev.status === 'running' && L.status === 'pending') this.pmTask({ taskId: L.id, status: 'dispatched', attempt: 1 });
  }

  pmWorkflowEnd() {
    if (this.pm) this.pm.wfDone = true;
  }

  // a phase is over: the bigger beat between a task and the whole RAID
  pmPhaseClear(level, status) {
    const P = this.pm;
    if (this.pmQuiet || status !== 'done') return;
    const lanes = this.pmLanes().filter((L) => L.level === level);
    if (!lanes.some((L) => L.status === 'completed')) return;
    const levels = [...new Set(this.pmLanes().map((L) => L.level))].sort((a, b) => a - b);
    const n = levels.indexOf(level) + 1;
    const y = lanes.reduce((a, L) => a + L.y + L.h / 2, 0) / lanes.length;
    this.celebrate(2, 'PHASE CLEAR!', { sub: `PHASE ${n}${levels.length > 1 ? ` / ${levels.length}` : ''}`, color: C.mint, x: this.w / 2, y, kind: 'raid' });
    this.ring(this.w / 2, y, this.w * 0.4, C.mint, 0.5, 5);
    this.sfx.musicAdvance();
    if (P.doneCount) this.pmUnlockFx();
  }

  pmUnlockFx() {
    for (const L of this.pmLanes()) {
      const lk = this.pmLocked(L);
      if (L.locked && !lk && L.status === 'pending') {
        L.unlockAt = this.t;
        this.sfx.unlock();
      }
      L.locked = lk;
    }
  }

  // ── RAID FIELD: dispatches, skills, defeats ──
  pmTask(ev) {
    const P = this.pm;
    const L = P.lanes.get(String(ev.taskId));
    if (!L) return;
    const st = ev.status;
    if (st === 'dispatched') {
      if (ev.note === 'integrate') {
        P.integrator = { id: L.id, dispatchId: ev.dispatchId, at: this.t, endAt: null, hero: this.pmHero({ ref: ev.modelRef, label: L.label }) };
        P.integrator.hero.state = 'fight';
        this.pmTitanRise();
        return;
      }
      if (!P.marched) this.pmMarch();
      const attempt = Number(ev.attempt) || 1;
      const wasLocked = L.locked;
      L.dispatchId = ev.dispatchId || L.dispatchId;
      L.attempt = attempt;
      L.status = 'running';
      L.benched = false;
      L.locked = false;
      L.runSince = this.pmQuiet && ev.t ? this.t - clamp((Date.now() - ev.t) / 1000, 0, 1800) : this.t;
      const retry = attempt > 1 || (L.hero && (L.hero.state === 'ko' || L.hero.state === 'gone'));
      if (retry) {
        if (L.hero) {
          L.ghost = L.hero;
          L.ghost.goneAt = this.t;
        }
        L.hero = this.pmHero({ ref: ev.modelRef || (L.plan && L.plan.ref), label: ev.modelRef ? '' : L.label, attempt });
        L.hero.enterAt = this.t;
        L.hero.state = 'fight';
        if (L.mon) L.mon.laugh = -9;
        if (!this.pmQuiet) {
          const g = this.pmGeo(L);
          this.pop(g.hx + 30, g.mid - 10, `RETRY #${attempt}`, C.orange, 15);
          this.sfx.heroArrive();
        }
        return;
      }
      if (!L.hero && P.marched) {
        L.hero = this.pmHero({ ref: ev.modelRef, label: (L.plan && L.plan.label) || L.label });
        L.hero.enterAt = this.t;
      }
      if (L.hero) {
        if (ev.modelRef && L.hero.ref !== ev.modelRef) {
          const f = this.pmHero({ ref: ev.modelRef, label: (L.plan && L.plan.label) || L.label });
          Object.assign(L.hero, { ref: f.ref, provider: f.provider, color: f.color, glyph: f.glyph, name: f.name });
        }
        L.hero.state = 'fight';
      }
      if (wasLocked && !this.pmQuiet) {
        L.unlockAt = this.t;
        this.sfx.unlock();
      }
      return;
    }
    if (st === 'blocked') {
      L.status = 'blocked';
      L.blockAt = this.t;
      if (L.hero && L.hero.state !== 'ko') L.hero.state = 'idle';
      if (!this.pmQuiet) this.sfx.chainLock();
      return;
    }
    if (st === 'cancelled') {
      L.status = 'cancelled';
      if (L.hero && L.hero.state !== 'ko') {
        L.hero.state = 'gone';
        L.hero.goneAt = this.t;
      }
      return;
    }
    if (st === 'completed') {
      if (L.mon && !L.mon.dead) this.pmDefeat(L, null);
      L.status = 'completed';
      if (L.hero && L.hero.state !== 'gone') L.hero.state = 'win';
      return;
    }
    if (st === 'failed' || st === 'timeout') {
      if (!L.dispatchId) L.benched = L.benched || !L.hero || !!(L.label && /🪑/.test(L.label));
      if (L.benched && L.hero && !L.dispatchId) L.hero = null; // never ran: an empty chair
      if (L.hero && L.hero.state !== 'ko' && L.hero.state !== 'gone') this.pmKO(L, st);
      L.status = 'failed';
      if (L.mon) L.mon.laugh = this.t;
    }
  }

  pmDispatchEnd(ev) {
    const P = this.pm;
    if (P.integrator && P.integrator.dispatchId === ev.dispatchId) {
      P.integrator.endAt = this.t;
      P.integrator.ok = ev.outcome === 'completed';
      return;
    }
    const L = P.lanes.get(String(ev.taskId));
    if (!L) return;
    if (ev.outcome === 'completed') this.pmDefeat(L, ev);
    else if (ev.outcome === 'failed' || ev.outcome === 'timeout') this.pmKO(L, ev.outcome);
    else if (L.hero && L.hero.state !== 'ko') {
      L.hero.state = 'gone';
      L.hero.goneAt = this.t;
    }
  }

  pmDefeat(L, ev) {
    const P = this.pm;
    const M = L.mon;
    if (!M || M.dead) return;
    M.dead = true;
    M.deadAt = this.t;
    M.dealt = SHARE;
    M.inflight = 0;
    L.status = 'completed';
    if (L.wait) L.wait = null;
    if (L.hero && L.hero.state !== 'gone') {
      L.hero.state = 'win';
      L.hero.winAt = this.t;
      L.hero.swingAt = this.t;
    }
    P.doneCount++;
    if (this.pmQuiet) return;
    const g = this.pmGeo(L);
    const x = g.mx;
    const y = g.mid;
    this.spawn(x, y, 36, { colors: [M.color, C.lemon, '#fff'], speed: 300, g: 260, life: 0.8 });
    this.spawn(x, y, 20, { colors: ['#ffd23f', '#fff3a8'], speed: 280, g: 650, life: 1.3, kind: 'coin' });
    this.ring(x, y, 40 + 40 * g.s, M.color, 0.45, 5);
    this.shake = Math.max(this.shake, 6);
    this.hitstopReq(0.05);
    this.pop(x, y - g.R - 6, 'CLEAR!', C.mint, 16);
    if (ev && ev.tokens) {
      const tok = (Number(ev.tokens.in) || 0) + (Number(ev.tokens.out) || 0);
      const sec = ev.ms ? ` · ${Math.round(ev.ms / 1000)}s` : '';
      if (tok) this.pop(x, y + g.R + 12, `${fmtK(tok)} tok${sec}`, C.dim, 11);
    }
    this.sfx.monsterDown(P.doneCount);
    this.sfx.musicAdvance();
    this.loot(Math.ceil(3 * this.econ.effect('dividend')), x, y, 6);
  }

  pmKO(L, outcome) {
    const H = L.hero;
    if (!H || H.state === 'ko') return;
    H.state = 'ko';
    H.koAt = this.t;
    if (L.wait) L.wait = null;
    if (L.mon) L.mon.laugh = this.t;
    if (this.pmQuiet) return;
    const g = this.pmGeo(L);
    this.spawn(g.hx, g.feet - 14 * g.s, 14, { colors: [C.red, '#5a1020', H.color], speed: 180, g: 500, life: 0.7, kind: 'debris', size: 2 });
    this.pop(g.hx + 12, g.feet - 34 * g.s, outcome === 'timeout' ? 'TIME UP' : 'KO', C.red, 16);
    this.shake = Math.max(this.shake, 5);
    this.sfx.heroKO();
  }

  pmNote(L, text, color) {
    const H = L.hero;
    if (!H) return;
    H.note = String(text);
    H.noteAt = this.t;
    H.noteColor = color;
  }

  pmHurt(L, note) {
    const H = L.hero;
    if (!H) return;
    H.hurt = 1;
    this.pmNote(L, note, C.red);
    if (!this.pmQuiet) this.sfx.bark();
  }

  // a real tool call = a named skill: wind-up, a projectile in the tool's rarity colour, a chunk of HP
  pmSkill(L, text) {
    const H = L.hero;
    if (!H || H.state === 'ko' || H.state === 'gone') return;
    const name = String(text).split(/\s+/)[0] || '';
    const r = rarityOf(name);
    H.skill = { name, icon: r.icon, color: r.color, tier: r.tier, at: this.t };
    this.pmNote(L, text, r.color);
    if (this.pmQuiet) return;
    H.swingAt = this.t;
    const M = L.mon;
    if (!M || M.dead) return;
    const room = SHARE * 0.95 - M.dealt - M.inflight;
    const dmg = Math.max(0, Math.min(room, room * 0.16 + 10));
    M.inflight += dmg;
    const kind = r.tier >= 4 ? 'bolt' : r.tier >= 3 ? 'hammer' : r.tier >= 2 ? 'missile' : 'orb';
    this.pm.shots.push({ L, kind, color: r.color, born: this.t + 0.1, dur: 0.34, dmg, weight: 'medium', tier: r.tier });
    this.sfx.heroSkill(r.tier);
  }

  // streamed tokens = mana flowing from the hero into the fight
  pmTokens(L, tokens) {
    const H = L.hero;
    if (!H) return;
    const d = tokens - H.tokens;
    H.tokens = Math.max(H.tokens, tokens);
    if (d <= 0 || this.pmQuiet) return;
    H.mana = Math.min(1, H.mana + Math.min(0.5, d / 1500));
    const n = Math.min(5, 1 + Math.floor(Math.log2(1 + d / 40)));
    for (let i = 0; i < n; i++) this.pm.shots.push({ L, kind: 'mana', color: H.color, born: this.t + i * 0.07, dur: 0.5 + Math.random() * 0.25, dmg: 0, jit: Math.random() });
  }

  // honest progress: where the worker's HP chip should be by now (time and tokens), never the kill
  pmTarget(L) {
    const el = Math.max(0, this.t - (L.runSince || this.t));
    const tok = L.hero ? L.hero.tokens : 0;
    return SHARE * 0.9 * Math.max(1 - Math.exp(-el / 45), 1 - Math.exp(-tok / 6000));
  }

  pmFrac(L) {
    const M = L.mon;
    return M ? clamp(1 - M.dealt / SHARE, 0, 1) : 1;
  }

  pmLocked(L) {
    if (L.status !== 'pending') return false;
    const P = this.pm;
    if (L.deps.length) {
      return L.deps.some((d) => {
        const D = P.lanes.get(d);
        return D && D.status !== 'completed';
      });
    }
    const open = (D) => D.status === 'pending' || D.status === 'running';
    return L.level > 0 && this.pmLanes().some((D) => D.level < L.level && open(D));
  }

  pmLive(L) {
    return L.status === 'running' && !!L.mon && !L.mon.dead && !!L.hero && L.hero.state !== 'ko' && L.hero.state !== 'gone';
  }

  pmFighting() {
    const P = this.pm;
    if (!P || P.done || this.scene !== 'party' || P.stage !== 'field') return false;
    return this.pmLanes().some((L) => this.pmLive(L));
  }

  // ── approvals on the field ──
  pmApproval(ev) {
    const P = this.pm;
    const w = ev.worker;
    if (ev.tool === 'merge_worktree' && !w) {
      if (ev.type === 'approval.request') {
        this.pmTitanRise();
        P.titan.wait = { id: ev.id, at: this.t };
      } else if (P.titan) {
        P.titan.wait = null;
        if (ev.decision && ev.decision !== 'deny') P.titan.stagger = this.t;
      }
      return;
    }
    const L = w && w.taskId != null && P.lanes.get(String(w.taskId));
    if (!L) return;
    if (ev.type === 'approval.request') {
      L.wait = { id: ev.id, tool: ev.tool, risk: ev.risk, at: this.t };
      if (L.hero && L.hero.state !== 'ko') {
        L.hero.state = 'wait';
        L.hero.waitAt = this.t;
      }
    } else if (ev.type === 'approval.resolved') {
      if (L.wait && L.wait.id === ev.id) this.pmUnwait(L, ev.decision);
    } else if (ev.type === 'approval.auto' && !this.pmQuiet) this.pmFlourish(L, ev.decision === 'deny' ? 'dodge' : 'parry', true);
  }

  pmUnwait(L, decision) {
    L.wait = null;
    if (L.hero && L.hero.state === 'wait') L.hero.state = L.status === 'running' ? 'fight' : 'idle';
    if (!this.pmQuiet) this.pmFlourish(L, decision === 'deny' ? 'dodge' : 'parry', false);
  }

  pmFlourish(L, kind, auto) {
    const g = this.pmGeo(L);
    const x = g.hx + 14 * g.s;
    const y = g.feet - 18 * g.s;
    if (kind === 'parry') {
      this.ring(x, y, 18 + 22 * g.s, C.lemon, 0.35, 3);
      this.spawn(x, y, auto ? 6 : 14, { colors: [C.lemon, '#fff'], speed: 200, g: 120, life: 0.4 });
      this.pop(x + 18, y - 16 * g.s, auto ? 'AUTO-PARRY' : 'PARRY!', C.lemon, auto ? 10 : 14);
      if (L.hero) L.hero.swingAt = this.t;
    } else {
      this.spawn(x, y, auto ? 6 : 12, { colors: [C.cyan, '#fff'], speed: 220, g: 0, life: 0.4, angle: Math.PI, spread: 0.9 });
      this.pop(x + 18, y - 16 * g.s, auto ? 'AUTO-DODGE' : 'DODGE', C.cyan, auto ? 10 : 14);
    }
  }

  // the BOSS dialog opened for a worker (or the merge): the boss stands on that lane, the field
  // squeezes into the strip above the dialog and keeps fighting
  pmEncounter(o) {
    const P = this.pm;
    if (o.auto) return; // the lane flourish comes with approval.auto
    const L = o.worker && o.worker.taskId != null ? P.lanes.get(String(o.worker.taskId)) : null;
    this.enc = { tool: o.tool, name: o.name, color: o.color, risk: o.risk, target: o.target, born: this.t, state: 'wait', resolvedAt: 0, decision: null, beatT: 0.2, auto: false, party: true, taskId: L ? L.id : null, titan: o.tool === 'merge_worktree' };
    if (L) {
      if (!L.wait) L.wait = { id: o.id, tool: o.tool, risk: o.risk, at: this.t };
      if (L.hero && L.hero.state !== 'ko') {
        L.hero.state = 'wait';
        L.hero.waitAt = this.t;
      }
    }
    if (this.enc.titan) {
      this.pmTitanRise();
      if (!P.titan.wait) P.titan.wait = { id: o.id, at: this.t };
    }
    if (!this.pmQuiet) {
      this.shake = Math.max(this.shake, o.risk === 'high' ? 8 : 5);
      this.flashAll = Math.max(this.flashAll, 0.16);
    }
  }

  pmEncounterDone(E, decision) {
    const P = this.pm;
    if (!P) return;
    const L = E.taskId && P.lanes.get(E.taskId);
    if (L && L.wait) this.pmUnwait(L, decision);
    if (E.titan && P.titan) {
      P.titan.wait = null;
      if (decision !== 'deny') P.titan.stagger = this.t;
    }
  }

  // ── JUDGEMENT ──
  pmReview() {
    const P = this.pm;
    if (P.judge) return;
    P.judge = { at: this.t, bonk: -9 };
    for (const L of this.pmLanes()) if (L.hero && (L.hero.state === 'fight' || L.hero.state === 'wait')) L.hero.state = 'idle';
    this.pmStage('judge');
    if (!this.pmQuiet) this.sfx.judgeAppear();
  }

  pmVerdict(ev) {
    const P = this.pm;
    if (!P.judge) this.pmReview();
    if (this.pmQuiet) this.pmStamp(ev);
    else P.stampQ.push(ev);
  }

  pmStamp(ev) {
    const P = this.pm;
    const L = P.lanes.get(String(ev.taskId));
    if (!L) return;
    L.verdict = { success: !!ev.success, score: ev.score, at: this.t };
    if (P.judge) P.judge.bonk = this.t;
    if (this.pmQuiet) return;
    const g = this.pmGeo(L);
    const x = this.w - 24;
    this.sfx.stamp(!!ev.success);
    this.shake = Math.max(this.shake, 4);
    this.ring(x, g.mid, 26, ev.success ? C.mint : C.red, 0.3, 3);
    if (ev.success) {
      this.spawn(x, g.mid, 10, { colors: ['#ffd23f', '#fff3a8'], speed: 200, g: 600, life: 1.0, kind: 'coin' });
      this.sfx.jangle(8, 0.3, 0.04, 0.06);
      this.loot(Math.ceil(5 * this.econ.effect('dividend')), x, g.mid, 4);
    } else this.spawn(x, g.mid, 10, { colors: [C.red, '#5a1020'], speed: 160, g: 500, life: 0.7, kind: 'debris', size: 2 });
  }

  // ── MERGE TITAN ──
  pmTitanRise(note) {
    const P = this.pm;
    if (!P.titan) {
      P.titan = { at: this.t, status: 'rising', wait: null, crack: 0, roarAt: -9, stagger: -9, shatterAt: null, wall: null, n: 0, commit: '' };
      if (!this.pmQuiet) {
        this.sfx.titanRise();
        this.shake = Math.max(this.shake, 6);
      }
    }
    const m = /⛙\s*(\d+)/.exec(String(note || ''));
    if (m) P.titan.n = Number(m[1]);
    if (P.stage !== 'finale') this.pmStage('merge');
  }

  pmMerge(ev) {
    const P = this.pm;
    const st = ev.status;
    if (st === 'none') {
      P.noMerge = true;
      return;
    }
    this.pmTitanRise();
    const T = P.titan;
    T.status = st;
    if (st === 'pending') {
      T.n = (ev.tasks || []).length || T.n;
      return;
    }
    // written: a SAVE POINT's files went back into the folder (a folder that is not a git repository)
    if (st === 'merged' || st === 'written') {
      this.pmTitanShatter(ev);
      return;
    }
    T.wait = null;
    T.roarAt = this.t;
    if (st === 'conflict' || st === 'failed') T.crack = 1;
    if (st === 'blocked-dirty') T.wall = this.t;
    if (this.pmQuiet) return;
    const tp = this.pmTitanPos();
    const key = { denied: 'party.arena.denied', conflict: 'party.arena.conflict', 'blocked-dirty': 'party.arena.dirty', kept: 'party.arena.kept' }[st] || 'party.arena.mergeFailed';
    this.pop(tp.x, tp.y - tp.R - 10, t(key), st === 'denied' ? C.cyan : C.orange, 13);
    this.sfx.titanRoar();
    this.shake = Math.max(this.shake, 9);
    this.ring(tp.x, tp.y, tp.R * 2.4, st === 'denied' ? C.cyan : C.orange, 0.6, 5);
  }

  pmTitanShatter(ev) {
    const P = this.pm;
    const T = P.titan;
    if (T.shatterAt != null) return;
    T.shatterAt = this.t;
    T.status = 'merged';
    T.wait = null;
    T.commit = String(ev.commit || '').slice(0, 7);
    if (this.pmQuiet) return;
    const tp = this.pmTitanPos();
    this.spawn(tp.x, tp.y, 46, { kind: 'debris', colors: ['#2b3f66', '#4a6aa0', TITAN_COLOR], speed: 420, g: 800, life: 1.6, size: 4, w: tp.R, h: tp.R });
    this.spawn(tp.x, tp.y, 60, { colors: [TITAN_COLOR, C.lemon, '#fff'], speed: 460, g: 200, life: 1.1 });
    this.spawn(tp.x, tp.y, 40, { colors: ['#ffd23f', '#fff3a8'], speed: 380, g: 650, life: 1.6, kind: 'coin' });
    this.ring(tp.x, tp.y, tp.R * 3.2, TITAN_COLOR, 0.6, 8);
    this.ring(tp.x, tp.y, tp.R * 2, '#ffffff', 0.4, 5);
    this.flashAll = Math.max(this.flashAll, 0.5);
    this.hitstopReq(0.12);
    this.shake = Math.max(this.shake, 16);
    this.sfx.titanShatter();
    this.celebrate(3, 'MERGED!', { sub: T.commit, color: TITAN_COLOR, x: tp.x, y: tp.y, kind: 'raid' });
    this.loot(Math.ceil(15 * this.econ.effect('dividend')), tp.x, tp.y, 14);
  }

  pmTitanPos() {
    const E = this.enc && this.enc.party && this.enc.state === 'wait' ? this.enc : null;
    if (E) {
      const R = Math.max(18, Math.min(this.h * 0.12, this.w * 0.1));
      return { x: this.w * 0.74, y: 30 + R * 1.15, R };
    }
    const R = Math.max(24, Math.min(this.h * 0.22, this.w * 0.15));
    return { x: this.w * 0.72, y: 34 + (this.h - 60) / 2, R };
  }

  // ── finale ──
  pmEnd(ev) {
    const P = this.pm;
    const s = ev.summary || {};
    const tasks = Array.isArray(s.tasks) ? s.tasks : [];
    const won = (x) => (x.verdict ? !!x.verdict.success : x.status === 'completed');
    const ok = tasks.filter(won).length;
    while (P.stampQ.length) {
      const v = P.stampQ.shift();
      const L = P.lanes.get(String(v.taskId));
      if (L) L.verdict = { success: !!v.success, score: v.score, at: this.t };
    }
    for (const x of tasks) {
      const L = P.lanes.get(String(x.id));
      if (L && x.verdict && !L.verdict) L.verdict = { success: !!x.verdict.success, score: x.verdict.score, at: this.t };
    }
    const status = FINALE[ev.status] ? ev.status : ok && ok === tasks.length ? 'done' : ok ? 'partial' : 'failed';
    P.finale = { at: this.t, status, ok, total: tasks.length, merge: s.merge || null, tokens: ev.tokens || null };
    for (const L of this.pmLanes()) {
      if (L.wait) L.wait = null;
      const H = L.hero;
      if (!H || H.state === 'ko' || H.state === 'gone') continue;
      H.state = L.verdict ? (L.verdict.success ? 'win' : 'idle') : L.status === 'completed' ? 'win' : 'idle';
      H.winAt = this.t + Math.random() * 0.3; // everyone hops at the finale
    }
    // rank-ups from this RAID's stats: a sparkle over each hero who earned one
    const ORDER = { '?': 0, D: 1, C: 2, B: 3, A: 4, S: 5 };
    P.sparkQ = (Array.isArray(s.statsDelta) ? s.statsDelta : []).filter((d) => d && d.before && d.after && (ORDER[d.after.rank] || 0) > (ORDER[d.before.rank] || 0));
    P.nextSpark = this.t + 0.9;
    this.pmStage('finale');
    if (this.pmQuiet) return;
    this.sfx.musicStop(status === 'done' || status === 'partial');
    this.lockUntil = Math.max(this.lockUntil, this.t + 2.8);
    const f = FINALE[status];
    if (f.level) {
      this.celebrate(f.level, f.title, { sub: `✓ ${ok} / ${tasks.length}`, color: f.color, x: this.w / 2, y: this.h * 0.4, kind: 'raid' });
      this.spawn(this.w / 2, this.h * 0.4, 60, { colors: [C.pink, C.lemon, C.mint, C.cyan], speed: 360, g: 260, life: 1.1 });
    } else {
      this.sfx.castDone(false);
      this.shake = Math.max(this.shake, 6);
    }
  }

  // ── player attacks on the field ──
  pmMonPos(L) {
    const g = this.pmGeo(L);
    return { x: g.mx + (L.mon ? L.mon.kx : 0), y: g.mid, R: g.R };
  }

  pmOnMon(m, x, y, frac = 0.85) {
    const dx = x - m.x;
    const dy = y - m.y;
    const d = Math.hypot(dx, dy);
    const lim = m.R * frac;
    return d > lim ? [m.x + (dx / d) * lim, m.y + (dy / d) * lim] : [x, y];
  }

  // the lane under the pointer, else the nearest lane with a fight on
  pmPickLane(x, y) {
    const live = this.pmLanes().filter((L) => this.pmLive(L));
    if (!live.length) return null;
    const under = live.find((L) => y >= L.y && y <= L.y + L.h);
    if (under) return under;
    return live.reduce((a, b) => (Math.abs(b.y + b.h / 2 - y) < Math.abs(a.y + a.h / 2 - y) ? b : a));
  }

  pmClick(x, y, crit, repeat) {
    const P = this.pm;
    if (!P) return repeat ? null : { base: this.tapBase() };
    if (P.stage === 'gate' || (P.stage === 'deal' && P.gateWanted)) {
      // the table is the PARTY SELECT screen's handle: clicking it opens the screen again (and still pays)
      if (repeat) return null;
      if (this.onPartyClick) this.onPartyClick();
      return { base: this.tapBase() };
    }
    if (P.stage === 'plan' || P.stage === 'deal') {
      if (repeat) return null;
      let best = -1;
      let bd = 28 * 28;
      P.runes.forEach((r, i) => {
        const d = (r.x - x) ** 2 + (r.y - y) ** 2;
        if (d < bd) {
          bd = d;
          best = i;
        }
      });
      if (best >= 0) {
        const r = P.runes.splice(best, 1)[0];
        this.spawn(r.x, r.y, 14, { colors: [r.color, '#fff'], speed: 170, g: 0, life: 0.5 });
        this.sfx.pop();
        return { base: Math.ceil(3 * this.econ.effect('insight')) };
      }
      return { base: this.tapBase() };
    }
    const L = P.stage === 'field' ? this.pmPickLane(x, y) : null;
    if (!L) return repeat ? null : { base: this.tapBase() }; // JUDGEMENT, MERGE TITAN, the finale: a plain strike
    if (repeat) this.pmFlurry(L, x, y);
    else this.pmSmash(L, x, y, crit);
    return null; // paid on impact
  }

  pmSmash(L, x, y, crit) {
    const m = this.pmMonPos(L);
    const [ix, iy] = this.pmOnMon(m, x, y);
    const dmg = 12 * this.econ.effect('drill') * (crit ? 4 : 1);
    const k = clamp(m.R / 20, 0.55, 1.1);
    this.armory.hammer({ x: m.x, y: m.y, R: m.R, ix, iy, size: (crit ? 1.7 : 1.3) * k, color: crit ? '#fff3a8' : C.lemon, wind: 0.12, onLaunch: () => this.sfx.swing('hammer'), onImpact: (it) => this.pmImpact(L, { x: it.hx, y: it.hy, dmg, weight: crit ? 'ultra' : 'heavy', kind: 'hammer', by: 'player', color: C.lemon, crit }) });
  }

  pmFlurry(L, x, y) {
    const m = this.pmMonPos(L);
    const crit = Math.random() < this.econ.effect('crit');
    const n = (this.flurryN = (this.flurryN || 0) + 1);
    const dmg = 4 * this.econ.effect('drill') * (crit ? 4 : 1);
    const weight = crit ? 'heavy' : n % 4 === 0 ? 'medium' : 'light';
    const onImpact = (it) => this.pmImpact(L, { x: it.hx, y: it.hy, dmg, weight, kind: it.kind, by: 'player', color: it.color, crit });
    const [ix, iy] = this.pmOnMon(m, x + (Math.random() - 0.5) * 30, y + (Math.random() - 0.5) * 30);
    const k = clamp(m.R / 20, 0.5, 1);
    if (n % 2) this.armory.hammer({ x: m.x, y: m.y, R: m.R, ix, iy, size: (crit ? 1.2 : 0.75) * k, wind: 0.08, color: '#ffd23f', onImpact });
    else this.armory.sword({ x: ix, y: iy, R: m.R * 0.8, color: C.pink, flip: n % 4 === 0, onLaunch: () => this.sfx.swing('sword'), onImpact });
  }

  pmType(key, crit) {
    const live = this.pmLanes().filter((L) => this.pmLive(L));
    if (!live.length) return;
    const L = pick(live);
    const m = this.pmMonPos(L);
    const ch = key && key.length === 1 && key.trim() ? key : pick(RUNE_GLYPHS);
    const dmg = (crit ? 10 : 3) * this.econ.effect('drill');
    this.armory.glyph({ x0: this.w * (0.2 + Math.random() * 0.4), y0: this.h + 10, x: m.x, y: m.y, R: m.R, ch, big: crit, onImpact: (it) => this.pmImpact(L, { x: it.hx, y: it.hy, dmg, weight: crit ? 'heavy' : 'light', kind: 'glyph', by: 'player', color: C.mint, crit }) });
  }

  pmLine(combo) {
    const live = this.pmLanes().filter((L) => this.pmLive(L));
    if (!live.length) return;
    const total = (clamp(combo * 0.9, 6, 90) * this.econ.effect('drill')) / live.length;
    const ticks = 6;
    this.sfx.swing('beam');
    this.pop(this.w * 0.4, live[0].y + 10, `LINE BREAKER ×${combo}`, C.pink, 16);
    for (const L of live) {
      const m = this.pmMonPos(L);
      this.armory.beam({ x0: 0, y0: m.y, x: m.x, y: m.y, R: m.R, ticks, onImpact: (it, idx, last) => this.pmImpact(L, { x: it.hx + (Math.random() - 0.5) * 14, y: it.hy + (Math.random() - 0.5) * m.R * 0.5, dmg: total / ticks, weight: last ? 'heavy' : 'light', kind: 'beam', by: 'player', color: C.pink }) });
    }
  }

  pmWheel(y) {
    const L = this.pmPickLane(0, y);
    if (!L) return;
    const m = this.pmMonPos(L);
    const dmg = 2 * this.econ.effect('drill');
    this.armory.rocket({ x0: -10, y0: clamp(y, 40, this.h - 20), x: m.x, y: m.y, R: m.R, dur: 0.32, color: C.cyan, onLaunch: () => this.sfx.swing('rocket'), onImpact: (it) => this.pmImpact(L, { x: it.hx, y: it.hy, dmg, weight: 'light', kind: 'rocket', by: 'player', color: C.cyan }) });
  }

  // hit-streak specials hit every lane with a fight on
  pmSpecial(name) {
    const live = this.pmLanes().filter((L) => this.pmLive(L));
    if (!live.length) return;
    const info = SPECIAL_INFO[name];
    const drill = this.econ.effect('drill');
    this.celebrate({ rain: 2, storm: 3, meteor: 4, omni: 5 }[name] || 2, info.label, { color: info.color, rainbow: name === 'omni', x: this.w / 2, y: this.h / 2, kind: 'special' });
    this.flashAll = Math.max(this.flashAll, 0.3);
    live.forEach((L, li) => {
      const m = this.pmMonPos(L);
      const hit = (dmg, weight) => (it) => this.pmImpact(L, { x: it.hx, y: it.hy, dmg: dmg * drill, weight, kind: it.kind, by: 'player', color: it.color });
      const o = { x: m.x, y: m.y, R: m.R };
      const k = clamp(m.R / 20, 0.5, 1);
      if (name === 'rain') for (let i = 0; i < 3; i++) this.armory.hammer({ ...o, size: 1.1 * k, delay: li * 0.05 + i * 0.08, wind: 0.12, onLaunch: () => this.sfx.swing('hammer'), onImpact: hit(5, 'medium') });
      else if (name === 'storm') for (let i = 0; i < 3; i++) this.armory.lightning({ ...o, delay: li * 0.05 + i * 0.07, onImpact: hit(4, 'medium') });
      else if (name === 'meteor') this.armory.meteor({ W: this.w, ...o, delay: li * 0.12, onLaunch: () => this.sfx.swing('meteor'), onImpact: hit(30, 'ultra') });
      else {
        for (let i = 0; i < 6; i++) this.armory.fireball({ ...o, x0: -10, y0: 40 + Math.random() * (this.h - 80), delay: li * 0.04 + i * 0.06, onImpact: hit(3, 'light') });
        this.armory.meteor({ W: this.w, ...o, delay: 0.5 + li * 0.1, onLaunch: () => this.sfx.swing('meteor'), onImpact: hit(22, 'ultra') });
      }
    });
  }

  // every hit on a lane's monster lands here: damage (capped while the worker is alive), juice,
  // numbers, sound and — for the player — the hit streak and Cr
  pmImpact(L, { x, y, dmg, weight = 'light', kind, by, color = '#fff', crit = false }) {
    const M = L.mon;
    if (!M) return;
    if (by === 'hero') M.inflight = Math.max(0, M.inflight - dmg);
    if (M.dead) {
      this.spawn(x, y, 5, { colors: [color, '#fff'], speed: 120, g: 200, life: 0.3 });
      return;
    }
    const W8 = WEIGHTS[weight] || WEIGHTS.light;
    const room = Math.max(0, SHARE * 0.95 - M.dealt - (by === 'hero' ? 0 : M.inflight));
    const applied = Math.min(room, dmg);
    const shielded = dmg > 0 && applied < dmg * 0.2;
    M.dealt += applied;
    const lf = this.lowFlash ? 0.3 : 1;
    if (shielded) {
      M.shield = 1;
      this.spawn(x, y, by === 'player' ? 10 : 3, { colors: [C.cyan, '#fff'], speed: 200, g: 0, life: 0.3 });
      if (by === 'player') {
        this.sfx.shieldHit();
        if (Math.random() < 0.3) this.pop(x, y - 14, 'GUARD', C.cyan, 11);
      }
    } else {
      M.kv += W8.knock * 0.45;
      M.flash = Math.max(M.flash, W8.flash * lf * (by === 'hero' ? 0.6 : 1));
      M.flinch = Math.min(1, M.flinch + W8.flinch);
      if (by === 'player') {
        this.hitstopReq(W8.stop);
        this.shake = Math.max(this.shake, W8.shake * 0.8);
        if (W8.flashAll) this.flashAll = Math.max(this.flashAll, W8.flashAll * 0.6);
      }
      this.spawn(x, y, Math.round(W8.sparks * (by === 'hero' ? 0.45 : 0.8)), { colors: [color, '#fff', C.lemon], speed: 150 + W8.shake * 25, g: 250, life: 0.4 });
      if (weight === 'heavy' || weight === 'ultra') {
        this.spawn(x, y, weight === 'ultra' ? 18 : 9, { kind: 'debris', colors: [M.color, '#2a1a4d'], speed: 260, g: 900, life: 1.0, size: 2.5 });
        this.ring(x, y, weight === 'ultra' ? 110 : 60, color, 0.4, weight === 'ultra' ? 6 : 4);
      } else if (weight === 'medium') this.ring(x, y, 30, color, 0.25, 3);
    }
    if (!(dmg > 0)) return;
    if (!(by === 'hero' && shielded)) {
      const shown = Math.max(1, Math.round(dmg * DISPLAY * (0.8 + Math.random() * 0.4)));
      const size = { light: 10, medium: 13, heavy: 18, ultra: 25 }[weight] + (crit ? 5 : 0);
      const col = shielded ? C.cyan : crit ? C.lemon : weight === 'ultra' ? C.orange : weight === 'heavy' ? C.lemon : by === 'player' ? C.pink : L.hero ? L.hero.color : C.ink;
      this.pop(x + (Math.random() - 0.5) * 20, y - 10 - Math.random() * 8, `${fmtBig(shown)}${crit ? '!' : ''}`, col, size, crit ? -0.22 : (Math.random() - 0.5) * 0.3);
      if (by === 'player') {
        this.sfx.weapon(kind, weight, this.pc.n);
        this.playerHit(shown, x, y, weight, crit);
        return;
      }
    }
    if (by === 'hero') {
      if (weight === 'light') this.sfx.heroHit(L.idx);
      else this.sfx.weapon(kind === 'bolt' ? 'lightning' : kind === 'hammer' ? 'hammer' : kind === 'missile' ? 'rocket' : 'sword', 'medium');
    }
  }

  // ── per frame ──
  pmUpdate(dt) {
    const P = this.pm;
    const t = this.t;
    const W = this.w;
    const H = this.h;
    // the war table stays up until the party marches (a cancelled RAID ends on the table)
    const war = P.stage === 'plan' || P.stage === 'deal' || P.stage === 'gate' || !P.marched;
    // drifting runes over the war table
    if (war && dt > 0) {
      P.runeT -= dt * Math.max(0.25, this.density);
      if (P.runeT <= 0 && P.runes.length < 28) {
        P.runeT = 0.26 + Math.random() * 0.3;
        P.runes.push({ x: Math.random() * W, y: H * (0.5 + Math.random() * 0.45), vx: (Math.random() - 0.5) * 8, vy: -(8 + Math.random() * 14), born: t, life: 3 + Math.random() * 2.5, ch: pick(RUNE_GLYPHS), color: pick([C.grape, C.cyan, C.pink, C.lemon]), size: 9 + Math.random() * 5, spin: (Math.random() - 0.5) * 1.2 });
      }
      if (!this.pmQuiet && Math.random() < dt * 0.7 * this.density) this.sfx.crackle();
    }
    for (let i = P.runes.length - 1; i >= 0; i--) {
      const r = P.runes[i];
      r.x += r.vx * dt;
      r.y += r.vy * dt;
      if (t - r.born > r.life) P.runes.splice(i, 1);
    }
    // the quill writes the planner's words; with nothing new it keeps doodling
    const I = P.ink;
    I.energy *= Math.pow(0.6, dt);
    I.glow = Math.max(0, I.glow - dt * 1.5);
    if (P.stage === 'plan' && dt > 0) {
      const maxU = Math.max(14, (this.pmScroll().w - 44) / 6.6);
      if (!I.word && I.pending.length) {
        I.word = { text: I.pending.shift(), i: 0 };
        if (I.cur && textUnits(I.cur) + textUnits(I.word.text) + 2 > maxU) {
          I.lines.push(I.cur);
          I.cur = '';
          if (I.lines.length > 3) I.lines.shift();
        }
      }
      if (I.word) {
        I.doodle = 0;
        I.acc += dt * (15 + I.energy * 25);
        while (I.acc >= 1 && I.word) {
          I.acc -= 1;
          I.word.i++;
          if (!this.pmQuiet) this.sfx.quill();
          if (I.word.i >= Array.from(I.word.text).length) {
            I.cur += (I.cur ? '  ' : '') + I.word.text;
            I.word = null;
            I.ideas++;
            I.glow = 1;
            if (!this.pmQuiet) {
              const c = this.pmCrystal();
              for (let k = 0; k < 4; k++) this.inward(c.x, c.y, 50, pick([C.grape, C.cyan, C.lemon]), 0.45, 1.6);
            }
          }
        }
      } else {
        I.doodle += dt * 0.32;
        if (I.doodle > 1.3) I.doodle = 0;
        if (!this.pmQuiet && Math.random() < dt * 5) this.sfx.quill();
      }
    }
    // dealing: one card per beat; the gate / the march wait for the deck
    if (P.deck.length && t >= P.nextDeal) {
      const L = P.lanes.get(P.deck.shift());
      if (L) {
        L.card = { at: t, landed: false };
        P.dealN++;
        if (!this.pmQuiet) this.sfx.cardDeal(P.dealN);
      }
      P.nextDeal = t + (P.authority === 1 || P.marchWanted ? 0.11 : 0.19);
    }
    if (!P.deck.length) {
      if (P.marchWanted) this.pmMarch();
      else if (P.gateWanted && P.stage === 'deal' && t >= P.nextDeal + 0.25) this.pmStage('gate');
    }
    if (war) {
      this.pmTable();
      for (const L of this.pmLanes()) {
        if (!L.card || L.card.landed || t < L.card.at + 0.3) continue;
        L.card.landed = true;
        if (!this.pmQuiet) this.spawn(L.cx, L.cy + 10, 6, { colors: ['rgba(255,255,255,0.6)', C.grape], speed: 70, g: 0, life: 0.35, size: 1.5, angle: 0, spread: TAU });
      }
    }
    if (war) return;

    // ── the field ──
    this.pmLayout(dt);
    const lanes = this.pmLanes();
    if (P.slamAt > 0 && t >= P.slamAt) {
      P.slamAt = -9;
      P.slam = { text: 'RAID START!', color: C.lemon, at: t };
      if (!this.pmQuiet) {
        this.sfx.raidHorn();
        this.shake = Math.max(this.shake, 6);
      }
      if (!P.finale) this.sfx.musicStart();
    }
    let running = 0;
    for (const L of lanes) {
      const lk = this.pmLocked(L);
      if (L.locked && !lk && L.status === 'pending' && P.stage === 'field' && !this.pmQuiet) {
        L.unlockAt = t;
        this.sfx.unlock();
      }
      L.locked = lk;
      const M = L.mon;
      if (M) {
        if (M.morphAt != null && !M.morphed && t >= M.morphAt + 0.45) {
          M.morphed = true;
          if (!this.pmQuiet && dt > 0) {
            const g = this.pmGeo(L);
            this.spawn(g.mx, g.mid, 12, { colors: [M.color, '#fff'], speed: 160, g: 0, life: 0.4 });
          }
        }
        const a = -260 * M.kx - 14 * M.kv; // knockback spring
        M.kv += a * dt;
        M.kx += M.kv * dt;
        M.flash = Math.max(0, M.flash - dt * 7);
        M.flinch = Math.max(0, M.flinch - dt * 5);
        M.shield = Math.max(0, M.shield - dt * 3);
        M.shown += (this.pmFrac(L) - M.shown) * Math.min(1, dt * 2.2);
      }
      const Hh = L.hero;
      if (!Hh) continue;
      Hh.hurt = Math.max(0, Hh.hurt - dt * 3);
      Hh.mana = Math.max(0, Hh.mana - dt * 0.12);
      if (!this.pmLive(L)) continue;
      running++;
      if (Hh.state !== 'fight' || t < Hh.enterAt + 0.75 || dt <= 0) continue;
      // auto-attack: a slash wave every ~second, so a working lane is never still
      Hh.atkT -= dt;
      if (Hh.atkT > 0) continue;
      Hh.atkT = 0.8 + Math.random() * 0.55;
      Hh.swingAt = t;
      const room = SHARE * 0.95 - M.dealt - M.inflight;
      const dmg = Math.max(0, Math.min(room, Math.max(0, this.pmTarget(L) - M.dealt - M.inflight) * 0.35 + 1.5 + Math.random() * 2.5));
      M.inflight += dmg;
      P.shots.push({ L, kind: 'wave', color: Hh.color, born: t + 0.08, dur: 0.4, dmg, weight: 'light' });
    }
    if (P.stage === 'field' && running) this.sfx.musicIntensity(1 + running);
    // projectiles: slash waves, skills, mana
    for (let i = P.shots.length - 1; i >= 0; i--) {
      const s = P.shots[i];
      if (t - s.born < s.dur) continue;
      P.shots.splice(i, 1);
      if (s.kind === 'mana') {
        if (s.L.mon && !s.L.mon.dead && !this.pmQuiet) {
          const m = this.pmMonPos(s.L);
          this.spawn(m.x - m.R * 0.5, m.y, 2, { colors: [s.color, '#fff'], speed: 60, g: 0, life: 0.25, size: 1.5 });
        }
        continue;
      }
      const m = this.pmMonPos(s.L);
      this.pmImpact(s.L, { x: m.x - m.R * 0.45, y: m.y + (Math.random() - 0.5) * m.R * 0.6, dmg: s.dmg, weight: s.weight, kind: s.kind, by: 'hero', color: s.color });
    }
    if (P.shots.length > 160) P.shots.splice(0, P.shots.length - 160);
    // verdict stamps land one per beat; rank-up sparkles at the finale
    if (P.stampQ.length && t >= P.nextStamp) {
      this.pmStamp(P.stampQ.shift());
      P.nextStamp = t + 0.34;
    }
    if (P.sparkQ.length && t >= P.nextSpark) {
      const d = P.sparkQ.shift();
      P.nextSpark = t + 0.45;
      const L = lanes.find((x) => x.hero && x.hero.ref === d.modelRef && x.type === d.type) || lanes.find((x) => x.hero && x.hero.ref === d.modelRef);
      if (L && L.hero) {
        L.rank = { from: d.before.rank || '?', to: d.after.rank || '?', at: t };
        if (!this.pmQuiet) {
          const g = this.pmGeo(L);
          this.spawn(g.hx, g.feet - 30 * g.s, 18, { colors: [RANK_COLORS[L.rank.to] || C.lemon, '#fff'], speed: 200, g: 60, life: 0.8 });
          this.sfx.rankSparkle(P.sparkQ.length);
        }
      }
    }
    if (P.integrator && !P.integrator.endAt && P.titan && Math.random() < dt * 2.5) {
      const tp = this.pmTitanPos();
      this.spawn(tp.x - tp.R * 0.6, tp.y + tp.R * 0.3, 3, { colors: [C.lemon, C.orange, '#fff'], speed: 160, g: 400, life: 0.4 });
      if (!this.pmQuiet) this.sfx.weapon('hammer', 'light');
    }
    this.pc.pop = Math.max(0, this.pc.pop - dt * 4);
    if (!this.wf) {
      this.armory.update(dt, (x, y, kind) => {
        if (Math.random() < 0.6) this.spawn(x, y, 1, { colors: kind === 'rocket' ? ['rgba(255,255,255,0.7)', C.dim] : [C.orange, C.lemon, C.red], speed: 30, g: kind === 'rocket' ? -30 : -60, life: kind === 'meteor' ? 0.6 : 0.35, size: kind === 'meteor' ? 4 : 2 });
      });
    }
  }

  // lane rectangles: running lanes get the most room; with a BOSS dialog open the whole field
  // squeezes into the strip above it (the dialog covers the lower part of the arena)
  pmLayout(dt) {
    const P = this.pm;
    const lanes = this.pmLanes();
    if (!lanes.length) return;
    const E = this.enc && this.enc.party && this.enc.state === 'wait' ? this.enc : null;
    const top = 34;
    const bottom = E ? Math.max(top + lanes.length * 13 + 8, this.h * 0.36 - 4) : this.h - 26;
    const levels = new Set(lanes.map((L) => L.level)).size;
    const gap = 4;
    const avail = Math.max(20, bottom - top - gap * (levels - 1));
    const field = P.stage === 'field';
    const wOf = (L) => {
      if (E && E.taskId === L.id) return 7;
      if (E) return L.wait || L.status === 'running' ? 1.6 : 1;
      if (!field) return 1;
      if (L.wait) return 3.4;
      if (L.status === 'running') return 3;
      if (L.locked) return 0.85;
      if (L.status === 'completed' || L.status === 'failed') return 1.15;
      return 1.3;
    };
    const ws = lanes.map(wOf);
    const sum = ws.reduce((a, b) => a + b, 0) || 1;
    // ease between layouts; snap when the canvas itself changed size
    const k = this.h !== P.layH || this.w !== P.layW ? 1 : dt > 0 ? Math.min(1, dt * 7) : 0;
    P.layH = this.h;
    P.layW = this.w;
    let y = top;
    let prev = null;
    lanes.forEach((L, i) => {
      if (prev != null && L.level !== prev) y += gap;
      prev = L.level;
      const target = Math.max(12, (avail * ws[i]) / sum);
      L.h = L.h > 0 ? L.h + (target - L.h) * k : target;
      L.y = y;
      y += L.h;
    });
  }

  // where things sit in a lane: hero feet, monster centre, scale
  pmGeo(L) {
    const h = L.h || 40;
    const s = clamp(h / 48, 0.38, 1.45);
    const mid = (L.y || 0) + h / 2;
    return { s, hx: 62 + 10 * s, mx: this.w - 40 - 24 * s, mid, feet: mid + 15 * s, R: clamp(h * 0.3, 6, 27) };
  }

  pmScroll() {
    const w = Math.min(this.w * 0.74, 470);
    const h = clamp(this.h * 0.4, 70, 150);
    return { x: (this.w - w) / 2, y: 40, w, h };
  }

  pmCrystal() {
    const S = this.pmScroll();
    return { x: this.w / 2, y: Math.min(this.h - 40, S.y + S.h + 34) };
  }

  // card positions on the war table: columns by level (+ REVIEW / MERGE ghosts when wide enough)
  pmTable() {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const lanes = this.pmLanes();
    const levels = [...new Set(lanes.map((L) => L.level))].sort((a, b) => a - b);
    const ghosts = W >= 440 ? 2 : 0;
    const cols = Math.max(1, levels.length) + ghosts;
    const top = 62;
    const bottom = H - (P.gateWanted || P.stage === 'gate' ? 88 : 34);
    const colW = (W - 20) / cols;
    const per = Math.max(1, ...levels.map((l) => lanes.filter((L) => L.level === l).length));
    const gap = 8;
    let cw = Math.min(86, colW - 14);
    let ch = cw * 1.3;
    const room = Math.max(30, bottom - top);
    if (ch * per + gap * (per - 1) > room) {
      ch = Math.max(26, (room - gap * (per - 1)) / per);
      cw = Math.min(cw, ch / 1.12);
    }
    levels.forEach((lv, c) => {
      const col = lanes.filter((L) => L.level === lv);
      const tot = col.length * ch + (col.length - 1) * gap;
      const y0 = top + Math.max(0, (room - tot) / 2);
      col.forEach((L, r) => {
        L.cx = 10 + colW * (c + 0.5);
        L.cy = y0 + r * (ch + gap) + ch / 2;
      });
    });
    this.pmTableSize = { cw, ch };
    return { cols, colW, cw, ch, levels, top, bottom, ghosts, gap };
  }

  // ── drawing ──
  drawParty(g) {
    const P = this.pm;
    if (!P) return;
    // the war table stays up until the party marches (a cancelled RAID ends on the table)
    const war = P.stage === 'plan' || P.stage === 'deal' || P.stage === 'gate' || !P.marched;
    if (war) {
      this.drawWarRoom(g);
      return;
    }
    this.drawField(g);
    // the table dissolves into the field: its cards fly over and become the monsters
    const k = clamp((this.t - P.marchAt) / 0.8, 0, 1);
    if (k < 1) {
      g.save();
      g.globalAlpha = 0.55 * (1 - ease(k));
      g.fillStyle = '#1e1236';
      g.fillRect(0, 0, this.w, this.h);
      g.restore();
    }
    const tb = this.pmTableSize || { cw: 60, ch: 78 };
    for (const L of this.pmLanes()) {
      const M = L.mon;
      if (!M || M.morphAt == null || L.cx == null) continue;
      const mk = (this.t - M.morphAt) / 0.45;
      if (mk < 0) {
        this.drawTaskCard(g, L, L.cx, L.cy, tb.cw, tb.ch, 1);
        continue;
      }
      if (mk >= 1) continue;
      const geo = this.pmGeo(L);
      const e = ease(mk);
      const x = L.cx + (geo.mx - L.cx) * e;
      const y = L.cy + (geo.mid - L.cy) * e - Math.sin(mk * Math.PI) * 30;
      const sc = 1 - 0.55 * e;
      this.drawTaskCard(g, L, x, y, tb.cw * sc, tb.ch * sc, Math.cos(mk * Math.PI * 0.5));
    }
  }

  drawWarRoom(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const t = this.t;
    // the war table: a warm glow and a holo map turning slowly
    const tg = g.createRadialGradient(W / 2, H * 0.62, 10, W / 2, H * 0.62, Math.max(W, H) * 0.75);
    tg.addColorStop(0, 'rgba(84,46,128,0.5)');
    tg.addColorStop(1, 'rgba(10,7,22,0)');
    g.fillStyle = tg;
    g.fillRect(0, 0, W, H);
    g.save();
    const cx = W / 2;
    const cy = H * 0.64;
    g.strokeStyle = C.grape;
    g.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      g.globalAlpha = 0.07 + 0.03 * Math.sin(t * 1.5 + i);
      g.beginPath();
      g.ellipse(cx, cy, W * 0.11 * i, H * 0.055 * i, 0, 0, TAU);
      g.stroke();
    }
    g.globalAlpha = 0.05;
    for (let i = 0; i < 12; i++) {
      const a = t * 0.08 + (i * TAU) / 12;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * W * 0.46, cy + Math.sin(a) * H * 0.23);
      g.stroke();
    }
    const sa = t * 0.9;
    g.globalAlpha = 0.14;
    g.strokeStyle = C.cyan;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(cx + Math.cos(sa) * W * 0.44, cy + Math.sin(sa) * H * 0.22);
    g.stroke();
    g.restore();
    this.drawCandle(g, W * 0.055, H - 16, clamp(H / 380, 0.6, 1.1), 0);
    this.drawCandle(g, W * 0.945, H - 16, clamp(H / 380, 0.6, 1.1), 1.7);
    // drifting runes
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const r of P.runes) {
      const age = t - r.born;
      g.globalAlpha = 0.5 * Math.min(1, age / 0.5) * clamp((r.life - age) / 0.8, 0, 1);
      g.fillStyle = r.color;
      g.font = `${Math.round(r.size)}px ${FONT_DISPLAY}`;
      g.save();
      g.translate(r.x, r.y);
      g.rotate(r.spin * age);
      g.fillText(r.ch, 0, 0);
      g.restore();
    }
    g.restore();
    // header
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `14px ${FONT_DISPLAY}`;
    g.fillStyle = C.grape;
    g.fillText('WAR ROOM', 12, 22);
    const auth = [null, ['Ⅰ AUTO', C.mint], ['Ⅱ DRAFT', C.cyan], ['Ⅲ MANUAL', C.orange]][P.authority] || ['Ⅱ DRAFT', C.cyan];
    const ax = 12 + g.measureText('WAR ROOM').width + 10;
    g.font = `10px ${FONT_DISPLAY}`;
    g.fillStyle = auth[1];
    g.fillText(auth[0], ax, 21);
    if (P.isolation) {
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText(P.isolation === 'serial' ? 'SERIAL' : 'WORKTREE', ax, 33);
    }
    if (P.stage === 'plan') this.drawScroll(g);
    else this.drawTable(g);
    // the swept cards of a replan fly off the table
    for (let i = P.swept.length - 1; i >= 0; i--) {
      const s = P.swept[i];
      const k = (t - s.at) / 0.5;
      if (k >= 1) {
        P.swept.splice(i, 1);
        continue;
      }
      g.save();
      g.globalAlpha = 1 - k;
      this.drawTaskCard(g, s.L, s.x + (W / 2 - s.x) * ease(k), s.y - ease(k) * H * 0.5, s.w, s.h, 1 - k * 2);
      g.restore();
    }
  }

  drawCandle(g, x, y, s, off) {
    const t = this.t;
    const flick = 0.85 + 0.15 * Math.sin(t * 13 + off) * Math.sin(t * 7.3 + off * 2);
    g.save();
    const glow = g.createRadialGradient(x, y - 26 * s, 2, x, y - 26 * s, 60 * s);
    glow.addColorStop(0, `rgba(255,179,71,${0.28 * flick})`);
    glow.addColorStop(1, 'rgba(255,179,71,0)');
    g.fillStyle = glow;
    g.fillRect(x - 60 * s, y - 86 * s, 120 * s, 120 * s);
    g.fillStyle = '#efe0bd';
    g.fillRect(x - 3.5 * s, y - 18 * s, 7 * s, 18 * s);
    g.fillStyle = 'rgba(0,0,0,0.25)';
    g.fillRect(x + 1 * s, y - 18 * s, 2.5 * s, 18 * s);
    g.translate(x, y - 20 * s);
    g.scale(s * (0.9 + 0.1 * flick), s * flick);
    g.fillStyle = '#ffb347';
    g.beginPath();
    g.moveTo(0, -11);
    g.quadraticCurveTo(4.5, -3, 0, 1);
    g.quadraticCurveTo(-4.5, -3, 0, -11);
    g.fill();
    g.fillStyle = '#fff3a8';
    g.beginPath();
    g.moveTo(0, -6);
    g.quadraticCurveTo(2, -1.5, 0, 0.5);
    g.quadraticCurveTo(-2, -1.5, 0, -6);
    g.fill();
    g.restore();
  }

  // WAR ROOM · planning: the scroll, the quill, the plan crystal
  drawScroll(g) {
    const P = this.pm;
    const I = P.ink;
    const now = this.t;
    const S = this.pmScroll();
    g.save();
    g.fillStyle = 'rgba(26,17,48,0.92)';
    roundRect(g, S.x, S.y, S.w, S.h, 8);
    g.fill();
    g.strokeStyle = 'rgba(255,233,168,0.35)';
    g.lineWidth = 1.5;
    g.stroke();
    // rolled ends
    for (const ex of [S.x - 4, S.x + S.w - 6]) {
      const gr = g.createLinearGradient(ex, 0, ex + 10, 0);
      gr.addColorStop(0, '#5a4380');
      gr.addColorStop(0.5, '#b49bd6');
      gr.addColorStop(1, '#4a3670');
      g.fillStyle = gr;
      roundRect(g, ex, S.y - 4, 10, S.h + 8, 5);
      g.fill();
    }
    g.restore();
    const top = S.y + Math.min(42, S.h * 0.34);
    const lh = Math.min(20, Math.max(11, (S.y + S.h - 12 - top) / 3.4));
    const x0 = S.x + 18;
    g.font = `11px ${FONT_MONO}`;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    const rows = [...I.lines];
    const curText = I.cur + (I.word ? `${I.cur ? '  ' : ''}${Array.from(I.word.text).slice(0, I.word.i).join('')}` : '');
    // written top-down like a page; older lines fade as they scroll up
    const base = top + rows.length * lh;
    rows.forEach((line, i) => {
      g.globalAlpha = 0.4 + (0.45 * (i + 1)) / Math.max(1, rows.length);
      g.fillStyle = '#ffe9a8';
      g.fillText(fitText(g, line, S.w - 36), x0, top + i * lh);
    });
    g.globalAlpha = 1;
    g.fillStyle = '#fff3c4';
    const shown = fitText(g, curText, S.w - 60);
    g.fillText(shown, x0, base);
    let qx = x0 + g.measureText(shown).width + 3;
    let qy = base - 3;
    // nothing new to write: the quill doodles, so planning never looks stuck
    if (!I.word) {
      const room = S.x + S.w - 26 - qx;
      const len = room * Math.min(1, I.doodle);
      if (len > 2) {
        g.save();
        g.strokeStyle = 'rgba(255,233,168,0.55)';
        g.lineWidth = 1.2;
        g.globalAlpha = I.doodle > 1 ? clamp(1 - (I.doodle - 1) / 0.3, 0, 1) : 1;
        g.beginPath();
        for (let d = 0; d <= len; d += 2) {
          const yy = qy - 1 + Math.sin((qx + d) * 0.31) * 2.6 + Math.sin((qx + d) * 0.87 + 1.3) * 1.6;
          if (d) g.lineTo(qx + d, yy);
          else g.moveTo(qx + d, yy);
        }
        g.stroke();
        g.restore();
        qx += len;
        qy += Math.sin(qx * 0.31) * 2.6;
      }
    }
    // the quill
    g.save();
    g.translate(qx, qy + Math.sin(now * 18) * 1.2);
    g.rotate(-0.75 + Math.sin(now * 9) * 0.08);
    const fg = g.createLinearGradient(0, 0, 0, -30);
    fg.addColorStop(0, '#ffffff');
    fg.addColorStop(1, C.grape);
    g.fillStyle = fg;
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(7, -14, 2, -30);
    g.quadraticCurveTo(-5, -15, 0, 0);
    g.fill();
    g.strokeStyle = 'rgba(11,7,23,0.6)';
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(2, -28);
    g.stroke();
    g.restore();
    g.fillStyle = '#ffe9a8';
    g.beginPath();
    g.arc(qx, qy + 1, 1.3, 0, TAU);
    g.fill();
    // title on the scroll
    g.textAlign = 'center';
    g.font = `bold 12px ${FONT_BODY}`;
    g.fillStyle = C.lemon;
    g.globalAlpha = 0.75 + 0.25 * Math.sin(now * 3);
    g.fillText(`${t('party.arena.planning')}${'.'.repeat(1 + (Math.floor(now * 2.5) % 3))}`, S.x + S.w / 2, S.y + 18);
    g.globalAlpha = 1;
    // the plan crystal grows with every idea written down
    const c = this.pmCrystal();
    const s = Math.min(26, 10 + I.ideas * 1.2) * (1 + I.glow * 0.18);
    const spin = now * (0.9 + I.energy * 3);
    const wid = s * 0.75 * Math.abs(Math.cos(spin)) + s * 0.08;
    g.save();
    g.shadowColor = C.grape;
    g.shadowBlur = 14 + I.glow * 24;
    g.fillStyle = Math.cos(spin) > 0 ? C.grape : '#7a52d6';
    g.beginPath();
    g.moveTo(c.x, c.y - s);
    g.lineTo(c.x + wid, c.y);
    g.lineTo(c.x, c.y + s);
    g.lineTo(c.x - wid, c.y);
    g.closePath();
    g.fill();
    g.restore();
    g.font = `9px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`IDEAS ${I.ideas}`, c.x, c.y + s + 14);
    // the objective, quoted
    if (P.objective && this.h > 220) {
      g.font = `10px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      g.globalAlpha = 0.6;
      g.fillText(fitText(g, t('party.arena.objective', { text: P.objective.replace(/\s+/g, ' ') }), this.w - 120), this.w / 2, this.h - 14);
      g.globalAlpha = 1;
    }
  }

  // WAR ROOM · the dealt cards (and AWAITING ORDERS while PARTY SELECT is open)
  drawTable(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const now = this.t;
    const tb = this.pmTable();
    this.pmTableSize = tb;
    const lanes = this.pmLanes();
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    // column titles
    tb.levels.forEach((lv, c) => {
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = C.dim;
      g.fillText(`PHASE ${c + 1}`, 10 + tb.colW * (c + 0.5), tb.top - 8);
    });
    for (let i = 0; i < tb.ghosts; i++) {
      const x = 10 + tb.colW * (tb.levels.length + i + 0.5);
      const y = tb.top + (tb.bottom - tb.top) / 2;
      g.save();
      g.globalAlpha = 0.3;
      g.strokeStyle = i ? TITAN_COLOR : C.orange;
      g.setLineDash([4, 4]);
      g.lineWidth = 1.2;
      roundRect(g, x - tb.cw / 2, y - tb.ch / 2, tb.cw, tb.ch, 6);
      g.stroke();
      g.setLineDash([]);
      g.font = `${Math.round(tb.ch * 0.26)}px ${FONT_DISPLAY}`;
      g.fillStyle = i ? TITAN_COLOR : C.orange;
      g.textBaseline = 'middle';
      glyph(g, i ? '⛙' : '👁', x, y);
      g.textBaseline = 'alphabetic';
      g.restore();
      g.font = `9px ${FONT_DISPLAY}`;
      g.fillStyle = C.dim;
      g.fillText(i ? 'MERGE' : 'REVIEW', x, tb.top - 8);
    }
    // dependency threads, with a bead running along each (the plan is a flow, not a list)
    for (const L of lanes) {
      if (!L.card || !L.card.landed) continue;
      for (const d of L.deps) {
        const D = P.lanes.get(d);
        if (!D || !D.card || !D.card.landed) continue;
        const x0 = D.cx + tb.cw / 2;
        const y0 = D.cy;
        const x1 = L.cx - tb.cw / 2;
        const y1 = L.cy;
        const mx = (x0 + x1) / 2;
        g.save();
        g.globalAlpha = 0.3;
        g.strokeStyle = L.tp.color;
        g.lineWidth = 1.2;
        g.beginPath();
        g.moveTo(x0, y0);
        g.bezierCurveTo(mx, y0, mx, y1, x1, y1);
        g.stroke();
        const u = (now * 0.45 + L.phase) % 1;
        const v = 1 - u;
        const bx = v * v * v * x0 + 3 * v * v * u * mx + 3 * v * u * u * mx + u * u * u * x1;
        const by = v * v * v * y0 + 3 * v * v * u * y0 + 3 * v * u * u * y1 + u * u * u * y1;
        g.globalAlpha = 0.8;
        g.fillStyle = L.tp.color;
        g.beginPath();
        g.arc(bx, by, 1.8, 0, TAU);
        g.fill();
        g.restore();
      }
    }
    // the cards: dealt from the top of the table, flipped face up on landing
    const gate = P.stage === 'gate';
    for (const L of lanes) {
      if (!L.card) continue;
      const k = (now - L.card.at) / 0.3;
      const rest = Math.sin(L.phase) * 0.04;
      if (k < 1) {
        const e = back(k);
        const x = W / 2 + (L.cx - W / 2) * e;
        const y = -tb.ch + (L.cy + tb.ch) * e;
        g.save();
        g.translate(x, y);
        g.rotate((1 - k) * -0.9 + rest);
        g.translate(-x, -y);
        this.drawTaskCard(g, L, x, y, tb.cw, tb.ch, -1);
        g.restore();
        continue;
      }
      const fk = clamp((now - L.card.at - 0.3) / 0.16, 0, 1);
      const burn = P.cancelled != null ? clamp((now - P.cancelled) / 0.8, 0, 1) : 0;
      g.save();
      if (burn) g.globalAlpha = 1 - burn * 0.7;
      g.translate(L.cx, L.cy + (gate ? Math.sin(now * 1.6 + L.phase) * 1.2 : 0));
      g.rotate(rest);
      g.translate(-L.cx, -L.cy);
      this.drawTaskCard(g, L, L.cx, L.cy, tb.cw, tb.ch, fk < 1 ? Math.cos((1 - fk) * Math.PI) : 1, k < 1.8 ? 1 - (k - 1) / 0.8 : 0);
      g.restore();
      // AWAITING ORDERS: an empty hero slot under each card pulses (a policy pick shows as a ghost)
      if (gate) {
        const sx = L.cx;
        const sy = L.cy + tb.ch / 2 + 2;
        const r = clamp(tb.cw * 0.13, 6, 11);
        const ghost = P.gate && P.gate.slots.get(L.id);
        g.save();
        g.fillStyle = '#120c26';
        g.beginPath();
        g.arc(sx, sy, r + 2, 0, TAU);
        g.fill();
        g.strokeStyle = L.tp.color;
        g.lineWidth = 1.5;
        g.globalAlpha = 0.55 + 0.4 * Math.sin(now * 4 + L.idx * 0.9);
        g.setLineDash([3, 3]);
        g.lineDashOffset = -now * 10;
        g.beginPath();
        g.arc(sx, sy, r * (1 + 0.08 * Math.sin(now * 4 + L.idx)), 0, TAU);
        g.stroke();
        g.setLineDash([]);
        g.restore();
        if (ghost) this.drawHero(g, sx, sy + r * 0.85, r / 17, ghost, 0.55);
        else {
          g.font = `${Math.round(r * 1.2)}px ${FONT_DISPLAY}`;
          g.fillStyle = L.tp.color;
          g.globalAlpha = 0.7;
          g.textBaseline = 'middle';
          g.fillText('+', sx, sy + 0.5);
          g.textBaseline = 'alphabetic';
          g.globalAlpha = 1;
        }
      }
    }
    if (!lanes.length && P.stage !== 'plan') {
      g.font = `bold 12px ${FONT_BODY}`;
      g.fillStyle = C.dim;
      g.fillText(t('party.arena.manual'), W / 2, H * 0.42);
    }
    // status lines
    g.textAlign = 'center';
    if (gate) {
      const pulse = 0.65 + 0.35 * Math.sin(now * 3);
      g.save();
      g.globalAlpha = pulse;
      g.font = `13px ${FONT_DISPLAY}`;
      g.lineWidth = 4;
      g.lineJoin = 'round';
      g.strokeStyle = '#0b0717';
      g.strokeText('AWAITING ORDERS', W / 2, 22);
      g.fillStyle = C.lemon;
      g.fillText('AWAITING ORDERS', W / 2, 22);
      g.restore();
      // the bench: heroes ready to be picked, idling
      const bench = P.bench;
      const bs = clamp(H / 520, 0.5, 0.8);
      const span = Math.min(W * 0.6, bench.length * 54 * bs + 20);
      bench.forEach((h, i) => {
        const x = W / 2 - span / 2 + (span * (i + 0.5)) / Math.max(1, bench.length);
        const wave = Math.sin(now * 0.7 + h.phase * 3) > 0.93;
        if (wave && now - h.swingAt > 1) h.swingAt = now;
        this.drawHero(g, x, H - 10, bs, h, 0.85);
      });
      g.font = `bold 12px ${FONT_BODY}`;
      g.fillStyle = C.lemon;
      g.fillText(t('party.arena.awaitHint'), W / 2, H - 52 * bs - 26);
      g.font = `11px ${FONT_BODY}`;
      g.fillStyle = C.dim;
      g.fillText(t('party.arena.clickToOpen'), W / 2, H - 52 * bs - 12);
    } else if (lanes.length) {
      g.font = `bold 12px ${FONT_BODY}`;
      g.fillStyle = C.ink;
      g.globalAlpha = 0.8;
      g.fillText(t('party.arena.tasks', { n: lanes.length }), W / 2, 22);
      g.globalAlpha = 1;
      if (P.summary && H > 220) {
        g.font = `10px ${FONT_MONO}`;
        g.fillStyle = C.dim;
        g.fillText(fitText(g, P.summary, W - 120), W / 2, H - 14);
      }
    }
  }

  drawTaskCard(g, L, x, y, w, h, flip = 1, glow = 0) {
    const sx = Math.max(0.04, Math.abs(flip));
    g.save();
    g.translate(x, y);
    g.scale(sx, 1);
    if (flip < 0 || w < 4) {
      g.fillStyle = '#231845';
      roundRect(g, -w / 2, -h / 2, w, h, 6);
      g.fill();
      g.strokeStyle = C.grape;
      g.lineWidth = 1.5;
      g.stroke();
      g.save();
      g.clip();
      g.strokeStyle = 'rgba(163,123,255,0.18)';
      g.lineWidth = 1;
      for (let d = -h; d < w + h; d += 7) {
        g.beginPath();
        g.moveTo(-w / 2 + d, -h / 2);
        g.lineTo(-w / 2 + d - h, h / 2);
        g.stroke();
      }
      g.restore();
      g.fillStyle = C.grape;
      g.font = `${Math.round(h * 0.22)}px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('◆', 0, 0);
      g.restore();
      return;
    }
    const col = L.tp.color;
    if (glow > 0) {
      g.shadowColor = col;
      g.shadowBlur = 18 * glow;
    }
    g.fillStyle = '#170f2e';
    roundRect(g, -w / 2, -h / 2, w, h, 6);
    g.fill();
    g.shadowBlur = 0;
    g.save();
    g.clip();
    g.globalAlpha = 0.28;
    g.fillStyle = col;
    g.fillRect(-w / 2, -h / 2, w, h * 0.34);
    g.restore();
    g.strokeStyle = col;
    g.lineWidth = 2;
    roundRect(g, -w / 2, -h / 2, w, h, 6);
    g.stroke();
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.font = `${Math.round(clamp(h * 0.2, 9, 20))}px ${FONT_DISPLAY}`;
    g.fillStyle = '#fff';
    glyph(g, L.tp.icon || '◆', -w / 2 + 5, -h / 2 + h * 0.17);
    g.textAlign = 'right';
    g.font = `${Math.round(clamp(h * 0.1, 7, 10))}px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    g.fillText(L.id, w / 2 - 5, -h / 2 + h * 0.17);
    if (h >= 40) {
      g.textAlign = 'center';
      const fs = Math.round(clamp(w * 0.115, 7, 10));
      g.font = `${fs}px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      const title = L.title || typeLabel(L.tp);
      const words = Array.from(title);
      let l1 = '';
      let i = 0;
      while (i < words.length && g.measureText(l1 + words[i]).width < w - 10) l1 += words[i++];
      const l2 = fitText(g, words.slice(i).join('').trim(), w - 10);
      g.fillText(l1, 0, h * 0.02);
      if (l2 && l2 !== '…') g.fillText(l2, 0, h * 0.02 + fs + 2);
    }
    g.textAlign = 'left';
    g.font = `${Math.round(clamp(h * 0.12, 7, 11))}px ${FONT_DISPLAY}`;
    g.fillStyle = C.dim;
    if (L.writes) glyph(g, '🌿', -w / 2 + 4, h / 2 - h * 0.11);
    g.textAlign = 'right';
    g.font = `${Math.round(clamp(h * 0.1, 7, 9))}px ${FONT_MONO}`;
    g.fillText(`L${L.level}`, w / 2 - 5, h / 2 - h * 0.11);
    g.restore();
  }

  // ── RAID FIELD ──
  drawField(g) {
    const P = this.pm;
    const W = this.w;
    const H = this.h;
    const t = this.t;
    const lanes = this.pmLanes();
    const E = this.enc && this.enc.party && this.enc.state === 'wait' ? this.enc : null;
    // header
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `13px ${FONT_DISPLAY}`;
    const title = E ? (E.titan ? '⚠ MERGE TITAN' : '⚠ BOSS ENCOUNTER') : { judge: 'JUDGEMENT', merge: 'MERGE TITAN' }[P.stage] || 'RAID FIELD';
    g.fillStyle = E ? C.red : STAGE_INFO[P.stage] ? STAGE_INFO[P.stage].color : C.pink;
    const tx = 12 + glyphText(g, title, 12, 22) + 10;
    const fighting = lanes.filter((L) => this.pmLive(L)).length;
    const done = lanes.filter((L) => L.status === 'completed').length;
    g.font = `10px ${E ? FONT_DISPLAY : FONT_MONO}`;
    g.fillStyle = E ? E.color : C.dim;
    glyphText(g, E ? (E.titan ? `⛙ ${(P.titan && P.titan.n) || ''}` : E.name || '') : `${fighting ? `⚔ ${fighting}  ` : ''}✓ ${done}/${lanes.length}`, tx, 21);
    // phase brackets
    let i0 = 0;
    const levels = [...new Set(lanes.map((L) => L.level))];
    levels.forEach((lv, n) => {
      const group = lanes.filter((L) => L.level === lv);
      if (!group.length) return;
      const y0 = group[0].y + 3;
      const y1 = group[group.length - 1].y + group[group.length - 1].h - 3;
      const st = group.every((L) => L.status === 'completed') ? C.mint : group.some((L) => L.status === 'running') ? C.lemon : group.every((L) => L.locked) ? C.line : C.dim;
      g.strokeStyle = st;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(30, y0);
      g.lineTo(26, y0);
      g.lineTo(26, y1);
      g.lineTo(30, y1);
      g.stroke();
      if (y1 - y0 > 14) {
        g.save();
        g.translate(14, (y0 + y1) / 2);
        g.rotate(-Math.PI / 2);
        g.textAlign = 'center';
        g.font = `8px ${FONT_DISPLAY}`;
        g.fillStyle = st;
        g.fillText(y1 - y0 > 50 ? `PHASE ${n + 1}` : `P${n + 1}`, 0, 3);
        g.restore();
      }
      i0 += group.length;
    });
    for (const L of lanes) this.drawLane(g, L, E);
    // projectiles
    for (const s of P.shots) {
      const k = (t - s.born) / s.dur;
      if (k < 0 || k >= 1) continue;
      const geo = this.pmGeo(s.L);
      const m = this.pmMonPos(s.L);
      const x0 = geo.hx + 12 * geo.s;
      const y0 = geo.feet - 20 * geo.s;
      const x1 = m.x - m.R * 0.5;
      const e = s.kind === 'mana' ? k * k : k;
      const x = x0 + (x1 - x0) * e;
      const arc = s.kind === 'mana' ? Math.sin(k * Math.PI) * (8 + s.jit * 14) * (s.jit > 0.5 ? 1 : -1) : s.kind === 'hammer' ? -Math.sin(k * Math.PI) * 26 * geo.s : 0;
      const y = y0 + (m.y - y0) * e + arc;
      g.save();
      if (s.kind === 'wave') {
        g.strokeStyle = s.color;
        g.globalAlpha = 0.85;
        g.lineWidth = 2.2 * geo.s + 0.6;
        g.lineCap = 'round';
        g.beginPath();
        g.arc(x - 6 * geo.s, y, 9 * geo.s + 2, -1.0, 1.0);
        g.stroke();
        g.globalAlpha = 0.3;
        g.beginPath();
        g.arc(x - 12 * geo.s, y, 9 * geo.s + 2, -0.8, 0.8);
        g.stroke();
      } else if (s.kind === 'mana') {
        g.globalCompositeOperation = 'lighter';
        g.fillStyle = s.color;
        g.globalAlpha = 0.8 * (1 - k * 0.5);
        g.beginPath();
        g.arc(x, y, 1.6 + geo.s, 0, TAU);
        g.fill();
      } else {
        // a skill: the tool's rarity colour, bigger and brighter
        g.globalCompositeOperation = 'lighter';
        g.shadowColor = s.color;
        g.shadowBlur = 12;
        g.fillStyle = s.color;
        if (s.kind === 'bolt') {
          g.strokeStyle = s.color;
          g.lineWidth = 2.5;
          g.beginPath();
          g.moveTo(x0, y0);
          for (let j = 1; j <= 5; j++) g.lineTo(x0 + ((x - x0) * j) / 5, y0 + ((y - y0) * j) / 5 + (j < 5 ? (Math.random() - 0.5) * 12 : 0));
          g.stroke();
        }
        g.beginPath();
        g.arc(x, y, (s.kind === 'hammer' ? 5 : 4) * geo.s + 1.5, 0, TAU);
        g.fill();
        g.globalAlpha = 0.4;
        g.beginPath();
        g.arc(x - 8 * geo.s, y, 3 * geo.s, 0, TAU);
        g.fill();
      }
      g.restore();
    }
    this.armory.draw(g);
    if (P.titan) this.drawTitanStage(g, E);
    if (P.judge && P.stage === 'judge') this.drawJudge(g);
    if (!E) this.drawFieldFooter(g);
  }

  drawLane(g, L, E) {
    const P = this.pm;
    const W = this.w;
    const now = this.t;
    if (!(L.h > 0)) return;
    const geo = this.pmGeo(L);
    const { s, hx, mx, mid, feet, R } = geo;
    const x0 = 36;
    const x1 = W - 8;
    const asking = !!(E && E.taskId === L.id);
    const M = L.mon;
    // background: a running lane flows, a waiting lane pulses red
    g.save();
    g.beginPath();
    g.rect(x0, L.y + 1, x1 - x0, L.h - 2);
    g.clip();
    g.globalAlpha = L.status === 'running' ? 0.1 : 0.045;
    g.fillStyle = L.status === 'failed' ? C.red : L.status === 'completed' ? C.mint : L.tp.color;
    g.fillRect(x0, L.y, x1 - x0, L.h);
    if (L.status === 'running' && !L.wait) {
      g.globalAlpha = 0.05;
      g.fillStyle = L.tp.color;
      const off = (now * 36) % 26;
      for (let x = x0 - 26 + off; x < x1; x += 26) {
        g.beginPath();
        g.moveTo(x, L.y + L.h);
        g.lineTo(x + 11, L.y + L.h);
        g.lineTo(x + 11 + L.h * 0.5, L.y);
        g.lineTo(x + L.h * 0.5, L.y);
        g.closePath();
        g.fill();
      }
    }
    if (L.wait || asking) {
      g.globalAlpha = 0.08 + 0.07 * Math.sin(now * 6);
      g.fillStyle = C.red;
      g.fillRect(x0, L.y, x1 - x0, L.h);
    }
    g.restore();
    g.fillStyle = 'rgba(143,132,184,0.13)';
    g.fillRect(x0, L.y + L.h - 1, x1 - x0, 1);
    const roomy = L.h >= 46; // below that, the task line rides after the hero name (one row)
    // task line (what this lane is)
    if (roomy) {
      g.textAlign = 'left';
      g.textBaseline = 'alphabetic';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText(fitText(g, plain(`${L.tp.icon} ${L.id} · ${L.title || typeLabel(L.tp)}`), Math.max(40, mx - R - hx - 70)), hx + 34 * s, L.y + 12);
    }
    // the monster (a boss while its approval is on screen; loot once it is beaten)
    if (M && !(M.morphAt != null && now < M.morphAt + 0.45)) {
      const pop = M.morphAt != null ? back((now - M.morphAt - 0.45) / 0.3) : 1;
      if (asking && !E.titan) {
        const BR = clamp(L.h * 0.5, 13, 36);
        const beat = E.beatAt ? Math.max(0, 1 - (now - E.beatAt) / 0.35) : 0;
        g.save();
        g.translate(mx - BR * 0.2, mid);
        g.scale(1 + beat * 0.06, 1 + beat * 0.06);
        g.shadowColor = E.color;
        g.shadowBlur = 16 + beat * 16;
        if (E.tool === 'run_command') this.drawDragon(g, BR, E.color);
        else if (E.tool === 'write_file') this.drawGolem(g, BR, E.color);
        else this.drawHydra(g, BR, E.color);
        g.restore();
        if (L.h >= 34) {
          g.textAlign = 'center';
          g.font = `8px ${FONT_DISPLAY}`;
          g.fillStyle = E.color;
          g.fillText(E.name || '', mx, L.y + 10);
        }
      } else {
        g.save();
        if (pop < 1) {
          g.translate(mx, mid);
          g.scale(Math.max(0.01, pop), Math.max(0.01, pop));
          g.translate(-mx, -mid);
        }
        this.drawMonster(g, mx, mid, R, M, L);
        g.restore();
        if (L.wait && !asking) {
          const boss = BOSS_LOOK[L.wait.tool] || { color: String(L.wait.tool || '').startsWith('use_equipment:') ? '#00e5ff' : C.red };
          g.textAlign = 'center';
          g.font = `${Math.round(clamp(R, 9, 14))}px ${FONT_DISPLAY}`;
          g.fillStyle = boss.color;
          g.globalAlpha = 0.6 + 0.4 * Math.sin(now * 6);
          glyphText(g, '⚠', mx + R + 8, mid - R * 0.5);
          g.globalAlpha = 1;
        }
      }
      // HP bar (with lagging ghost) and flowing ribs while the worker is alive
      if (!M.dead && !asking) {
        const bw = clamp(R * 3, 28, 78);
        const bx = mx - bw / 2;
        let by = mid + R + 5;
        if (by + 5 > L.y + L.h - 1) by = L.y + L.h - 6;
        const frac = this.pmFrac(L);
        g.fillStyle = 'rgba(255,255,255,0.1)';
        g.fillRect(bx, by, bw, 4);
        g.fillStyle = 'rgba(255,255,255,0.6)';
        g.fillRect(bx, by, bw * clamp(M.shown, 0, 1), 4);
        g.fillStyle = M.color;
        g.fillRect(bx, by, bw * frac, 4);
        if (L.status === 'running') {
          g.save();
          g.beginPath();
          g.rect(bx, by, bw * frac, 4);
          g.clip();
          g.strokeStyle = 'rgba(11,7,23,0.45)';
          g.lineWidth = 1.5;
          const off = (now * 16) % 6;
          for (let x = bx + 6 - off; x < bx + bw * frac + 6; x += 6) {
            g.beginPath();
            g.moveTo(x, by + 4);
            g.lineTo(x + 3, by);
            g.stroke();
          }
          g.restore();
          if (M.shield > 0 || SHARE * 0.95 - M.dealt - M.inflight < 1) {
            g.strokeStyle = C.cyan;
            g.globalAlpha = 0.4 + 0.5 * M.shield;
            g.lineWidth = 1;
            g.strokeRect(bx - 1.5, by - 1.5, bw + 3, 7);
            g.globalAlpha = 1;
          }
        }
        if (L.h >= 46) {
          g.textAlign = 'center';
          g.font = `8px ${FONT_DISPLAY}`;
          g.fillStyle = M.color;
          g.globalAlpha = 0.85;
          g.fillText(M.name, mx, Math.max(L.y + 10, mid - R - 5));
          g.globalAlpha = 1;
        }
      }
    }
    // the hero (or an empty chair when nobody could take the task)
    if (L.ghost) {
      const k = (now - L.ghost.goneAt) / 1.0;
      if (k < 1) this.drawHero(g, hx - 16 * s, feet, s, L.ghost, 1 - k);
      else L.ghost = null;
    }
    const Hh = L.hero;
    if (Hh) {
      const ek = clamp((now - Hh.enterAt) / 0.75, 0, 1);
      const x = ek < 1 ? -20 + (hx + 20) * ease(ek) : hx;
      this.drawHero(g, x, feet, s, Hh, L.locked ? 0.55 : 1);
      if (Hh.state === 'wait') {
        // frozen, waiting for your call: a "!" over the head
        const bs = clamp(9 * s + 3, 7, 13);
        const by = Math.max(L.y + bs + 2, feet - 44 * s - Math.abs(Math.sin(now * 6)) * 3); // stays inside its lane
        g.save();
        g.fillStyle = C.lemon;
        roundRect(g, x - bs * 0.6, by - bs, bs * 1.2, bs * 1.25, 3);
        g.fill();
        g.fillStyle = '#1a1030';
        g.font = `${Math.round(bs)}px ${FONT_DISPLAY}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('!', x, by - bs * 0.38);
        g.restore();
      }
      if (L.h >= 26 && ek >= 1) {
        g.textBaseline = 'alphabetic';
        const below = L.h >= 46;
        g.textAlign = below ? 'center' : 'left';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = Hh.state === 'ko' ? C.dim : Hh.color;
        const nx = below ? x : x + 14 * s + 4;
        const ny = below ? Math.min(L.y + L.h - 3, feet + 10) : mid + 3;
        const tag = `${Hh.name}${Hh.attempt > 1 ? ` #${Hh.attempt}` : ''}`;
        g.fillText(tag, nx, ny);
        if (!below && !L.locked && L.status !== 'blocked') {
          const tw = g.measureText(tag).width;
          g.fillStyle = C.dim;
          g.fillText(fitText(g, ` · ${plain(`${L.tp.icon} ${L.id} · ${L.title || typeLabel(L.tp)}`)}`, Math.max(20, mx - R - nx - tw - 40)), nx + tw, ny);
        }
        if (Hh.tokens && L.h >= 58) {
          g.fillStyle = C.dim;
          g.fillText(`${fmtK(Hh.tokens)} tok`, nx, ny + 10);
        }
      }
      // what it just did: the tool call (skill) or a note, in a bubble
      const age = now - Hh.noteAt;
      if (Hh.note && age < 2.8 && L.h >= 24) {
        g.font = `10px ${FONT_MONO}`;
        const maxW = Math.max(50, mx - R - hx - 60);
        const icon = Hh.skill && now - Hh.skill.at < 2.8 ? `${Hh.skill.icon} ` : '';
        const text = fitText(g, plain(`${icon}${Hh.note}`), maxW - 12);
        const tw = g.measureText(text).width + 12;
        const bx = x + 14 * s + 6;
        const by = Math.max(L.y + 2, feet - 44 * s);
        g.save();
        g.globalAlpha = Math.min(1, (2.8 - age) / 0.4) * Math.min(1, age / 0.1);
        roundRect(g, bx, by, tw, 16, 5);
        g.fillStyle = C.ink;
        g.fill();
        g.strokeStyle = Hh.noteColor || C.ink;
        g.lineWidth = 1.5;
        g.stroke();
        g.fillStyle = '#1a1030';
        g.textAlign = 'left';
        g.textBaseline = 'alphabetic';
        g.fillText(text, bx + 6, by + 12);
        g.restore();
      }
    } else if (L.benched || (L.status === 'failed' && !L.dispatchId)) {
      this.drawChair(g, hx, feet, s);
      if (L.h >= 26) {
        g.textAlign = 'left';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = C.dim;
        g.fillText(t('party.arena.benched'), hx + 14 * s + 4, mid + 3);
      }
    }
    // fog over a lane whose dependencies are not done yet
    if (L.locked) {
      g.save();
      g.beginPath();
      g.rect(x0, L.y + 1, x1 - x0, L.h - 2);
      g.clip();
      for (let i = 0; i < 5; i++) {
        const fx = x0 + (((i * 0.23 + now * 0.025 + L.phase * 0.1) % 1.2) - 0.1) * (x1 - x0);
        const fy = mid + Math.sin(now * 0.7 + i * 1.7) * L.h * 0.2;
        const fr = L.h * 0.95 + 20;
        const fg = g.createRadialGradient(fx, fy, 2, fx, fy, fr);
        fg.addColorStop(0, 'rgba(34,24,66,0.78)');
        fg.addColorStop(1, 'rgba(34,24,66,0)');
        g.fillStyle = fg;
        g.fillRect(fx - fr, fy - fr, fr * 2, fr * 2);
      }
      g.restore();
      if (L.h >= 18) {
        g.textAlign = 'center';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = C.dim;
        const deps = L.deps.length ? L.deps.join(', ') : '…';
        glyphText(g, fitText(g, `⛓ ${t('party.arena.waitsFor', { list: deps })}`, (x1 - x0) * 0.5), (hx + mx) / 2, mid + 3);
      }
    }
    if (L.status === 'blocked') {
      g.save();
      g.beginPath();
      g.rect(x0, L.y + 1, x1 - x0, L.h - 2);
      g.clip();
      g.strokeStyle = 'rgba(255,79,94,0.22)';
      g.lineWidth = 3;
      for (let x = x0 - L.h; x < x1; x += 14) {
        g.beginPath();
        g.moveTo(x, L.y + L.h);
        g.lineTo(x + L.h, L.y);
        g.stroke();
      }
      g.restore();
      if (L.h >= 18) {
        g.textAlign = 'center';
        g.font = `9px ${FONT_MONO}`;
        g.fillStyle = C.red;
        glyphText(g, `⛓ ${t('party.arena.blocked')}`, (hx + mx) / 2, mid + 3);
      }
    }
    // dependencies done: the fog lifts in one bright sweep
    const uk = (now - L.unlockAt) / 0.6;
    if (uk >= 0 && uk < 1) {
      g.save();
      g.globalAlpha = (1 - uk) * 0.35 * (this.lowFlash ? 0.3 : 1);
      g.fillStyle = '#fff';
      const sx = x0 + (x1 - x0) * uk;
      g.fillRect(sx - 40, L.y + 1, 80, L.h - 2);
      g.restore();
    }
    // right edge: the verdict stamp, else one status glyph
    const ex = W - 20;
    if (L.verdict) {
      const k = clamp((now - L.verdict.at) / 0.22, 0, 1);
      const sc = (1 + (1 - ease(k)) * 1.4) * clamp(L.h / 44, 0.55, 1);
      const col = L.verdict.success ? C.mint : C.red;
      g.save();
      g.translate(ex - 2, mid);
      g.rotate(-0.22);
      g.scale(sc, sc);
      g.globalAlpha = 0.25 + 0.75 * k;
      g.strokeStyle = col;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(0, 0, 12, 0, TAU);
      g.stroke();
      g.fillStyle = col;
      g.globalAlpha *= 0.18;
      g.fill();
      g.globalAlpha = 0.25 + 0.75 * k;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `12px ${FONT_DISPLAY}`;
      g.fillStyle = col;
      g.fillText(L.verdict.success ? '✓' : '✗', 0, L.verdict.score != null ? -3 : 0);
      if (L.verdict.score != null) {
        g.font = `7px ${FONT_MONO}`;
        g.fillText(String(Math.round(L.verdict.score * 100)), 0, 7);
      }
      g.restore();
      g.textBaseline = 'alphabetic';
    } else {
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `11px ${FONT_DISPLAY}`;
      if (L.status === 'running') {
        g.strokeStyle = L.wait ? C.red : L.tp.color;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(ex, mid, 6, now * 5, now * 5 + 4.2);
        g.stroke();
      } else if (L.status === 'completed') {
        g.fillStyle = C.mint;
        g.fillText('✓', ex, mid);
      } else if (L.status === 'failed') {
        g.fillStyle = C.red;
        g.fillText('✗', ex, mid);
      } else if (L.status === 'blocked' || L.status === 'cancelled') {
        g.fillStyle = C.dim;
        glyphText(g, L.status === 'blocked' ? '⛓' : '■', ex, mid);
      } else {
        g.fillStyle = C.dim;
        glyphText(g, L.locked ? '⛓' : '…', ex, mid);
      }
      g.textBaseline = 'alphabetic';
    }
  }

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
    if (P.finale) this.drawFinale(g);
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

  // ── approval: boss encounter ────────────────────────────────────────
  // A mutating tool (write / edit / run) waits for the user's call. The boss is staged on the
  // canvas; the readable details and the buttons live in a DOM dialog over the arena.
  // There is deliberately no timer or charge meter: the boss waits as long as you need, and
  // allowing and denying get equally sized feedback, so nothing nudges you toward "yes".
  // auto: decided by the permission mode — the boss only flashes in before it is dealt with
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

  // equip: the equipment whose tool asks (its emblem becomes the RELIC WARDEN's face)
  encounterStart({ tool, name, color, risk, target, auto = false, worker = null, id = null, equip = null }) {
    // party mode: the boss shows up on the asking worker's lane (or as the MERGE TITAN); the field
    // keeps moving above the dialog instead of cutting to the boss scene
    if (this.pm && !this.pm.done) return this.pmEncounter({ tool, name, color, risk, target, auto, worker, id });
    this.enc = { tool, name, color, risk, target, equip, born: this.t, state: 'wait', resolvedAt: 0, decision: null, beatT: auto ? 9 : 0.2, auto };
    this.lockUntil = 0;
    this.setScene('boss');
    this.shake = Math.max(this.shake, auto ? 3 : risk === 'high' ? 12 : 7);
    this.flashAll = Math.max(this.flashAll, auto ? 0.12 : 0.3);
  }

  encounterResolve(decision, { auto = false, label = '' } = {}) {
    const E = this.enc;
    if (!E || E.state !== 'wait') return;
    if (auto && E.party) return; // party auto-decisions never open a boss; this one belongs to a real decision
    E.state = decision === 'deny' ? 'dodge' : 'parry';
    E.decision = decision;
    E.resolvedAt = this.t;
    if (E.party) {
      this.pmEncounterDone(E, decision, label);
      return;
    }
    const { x, y, R } = this.encounterPos();
    if (E.state === 'parry') {
      this.flashAll = Math.max(this.flashAll, 0.55);
      this.ring(x, y, R * 3, '#ffffff', 0.5, 8);
      this.ring(x, y, R * 2, C.lemon, 0.4, 5);
      this.spawn(x, y + R * 0.6, 60, { colors: [C.lemon, '#fff', E.color], speed: 420, g: 300, life: 0.9 });
      this.spawn(x, y, 24, { kind: 'debris', colors: [E.color, '#2a1a4d'], speed: 300, g: 900, life: 1.2, size: 3 });
      this.shake = Math.max(this.shake, 12);
      this.hitstopReq(0.09);
      this.pop(x, y + R + 18, label || (decision === 'always' ? 'TRUSTED PARRY!' : 'PARRY!'), C.lemon, auto ? 20 : 26);
    } else {
      this.shake = Math.max(this.shake, 6);
      this.pop(this.w * 0.25, y + R + 18, label || 'DODGE!', C.cyan, auto ? 20 : 26);
      this.spawn(this.w * 0.2, y + R, 30, { colors: [C.cyan, '#fff'], speed: 260, g: 0, life: 0.6, angle: Math.PI, spread: 0.8 });
    }
    this.lockUntil = this.t + (auto ? 0.45 : 0.9);
    // back to the fight when a raid is still running (the raid holds the stage, so 'tool' would
    // leave the arena parked on the resolved boss until the raid ends). A result screen already waiting
    // stays next (an AUTO-PARRY resolves 0.3 s late; a fast turn may have ended meanwhile)
    if (this.queued !== 'clear') this.queued = this.raidActive ? 'workflow' : 'tool';
  }

  // drop the encounter without a verdict (switched to another session)
  encounterDismiss() {
    const party = this.enc && this.enc.party;
    this.enc = null;
    if (party && this.pm && !this.pm.done) return; // the party field stays; only the boss leaves
    this.lockUntil = 0;
    this.queued = null;
    this.setScene('idle');
  }

  encounterClose() {
    if (!this.enc) return;
    if (this.enc.state === 'wait') this.enc.state = 'dodge';
    this.enc.resolvedAt = this.enc.resolvedAt || this.t;
    if (this.scene === 'boss') this.request(this.raidActive ? 'workflow' : 'tool');
  }

  encounterPos() {
    const R = Math.max(22, Math.min(this.w * 0.09, this.h * 0.11));
    return { x: this.w / 2, y: 26 + R * 1.25, R };
  }

  updateEncounter(dt) {
    const E = this.enc;
    if (!E) return;
    if (E.state === 'wait' && (this.scene === 'boss' || (E.party && this.scene === 'party'))) {
      E.beatT -= dt;
      if (E.beatT <= 0) {
        E.beatT = E.risk === 'high' ? 0.5 : 0.75;
        this.sfx.encounterBeat(E.risk);
        E.beatAt = this.t;
      }
      if (!E.party && Math.random() < (E.risk === 'high' ? 0.6 : 0.3)) {
        const { x, y, R } = this.encounterPos();
        this.spawn(x + (Math.random() - 0.5) * R * 1.6, y + R * 0.5, 1, { colors: [E.color, C.orange], speed: 40, g: -120, life: 0.8, size: 2 });
      }
    }
    if (E.state !== 'wait' && this.t - E.resolvedAt > 1.2 && (E.party || this.scene !== 'boss')) this.enc = null;
  }

  drawEncounter(g) {
    const E = this.enc;
    if (!E) return;
    const { w: W, h: H } = this;
    const { x, y, R } = this.encounterPos();
    const beat = E.beatAt ? Math.max(0, 1 - (this.t - E.beatAt) / 0.35) : 0;
    // red vignette pulsing with the heartbeat
    const vg = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.2, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, `rgba(255,59,92,${0.18 + beat * 0.22})`);
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);

    let k = 1;
    let dx = 0;
    let dy = 0;
    const since = this.t - E.resolvedAt;
    if (E.state === 'parry') {
      k = 1 - ease(since / 0.6) * 0.45;
      dy = -ease(since / 0.4) * R * 0.5;
    } else if (E.state === 'dodge') {
      dx = Math.sin(clamp(since / 0.25, 0, 1) * Math.PI) * -R * 0.8;
    }
    const breathe = 1 + Math.sin(this.t * (E.risk === 'high' ? 6 : 3)) * 0.04 + beat * 0.06;
    g.save();
    g.translate(x + dx, y + dy);
    g.scale(k * breathe, k * breathe);
    g.shadowColor = E.color;
    g.shadowBlur = 20 + beat * 20;
    if (E.tool === 'run_command') this.drawDragon(g, R, E.color);
    else if (E.tool === 'write_file') this.drawGolem(g, R, E.color);
    else if (/^(use_equipment|mcp):/.test(String(E.tool || ''))) {
      if (isKrakenEquip(E.equip)) this.drawKraken(g, R, E.color, E.risk);
      else this.drawWarden(g, R, E.color, E.equip);
    }
    else this.drawHydra(g, R, E.color);
    g.restore();

    // dodge: the claw swipes that miss
    if (E.state === 'dodge' && since < 0.5) {
      g.save();
      g.strokeStyle = C.red;
      g.lineCap = 'round';
      for (let i = 0; i < 3; i++) {
        const kk = clamp((since - i * 0.04) / 0.22, 0, 1);
        if (kk <= 0) continue;
        g.globalAlpha = 1 - kk;
        g.lineWidth = 6;
        g.beginPath();
        g.moveTo(W * 0.15 + i * 18, y - R + i * 14);
        g.quadraticCurveTo(W * 0.5, y + R * 1.6, W * (0.15 + 0.7 * kk) + i * 18, y + R * 0.4 + i * 14);
        g.stroke();
      }
      g.restore();
    }

    g.textAlign = 'left';
    g.font = `13px ${FONT_DISPLAY}`;
    g.fillStyle = C.red;
    glyphText(g, '⚠ BOSS ENCOUNTER', 12, 22);
    g.textAlign = 'right';
    g.font = `11px ${FONT_DISPLAY}`;
    g.fillStyle = E.color;
    g.fillText(E.name, W - 12, 22);
    if (E.state === 'wait') {
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.globalAlpha = 0.5 + 0.4 * Math.sin(this.t * 3);
      g.fillStyle = C.ink;
      g.fillText('THE BOSS WAITS FOR YOUR CALL — no time limit', W / 2, y + R * 1.55 + 10);
      g.globalAlpha = 1;
    }
  }

  // REPO KRAKEN (a GitHub equipment's tool asks): a round head with two eyes in the equipment's colour and eight
  // tentacles that sway; their tips hold the marks of a repository in turn: a commit (a ringed dot), a branch
  // (a fork of three dots), a pull request (an arrow into a dot). Over the head, a small commit graph glows.
  // An original creature: it is drawn from shapes here, not from GitHub's logo.
  drawKraken(g, R, color, risk) {
    const t = this.t;
    const fast = risk === 'high' ? 1.8 : 1;
    const bob = Math.sin(t * 1.8) * R * 0.06;
    g.save();
    g.translate(0, bob);
    // tentacles behind the head: out to the left and right from the head's lower edge, curling up at the tips
    // (the BOSS window covers the lower half of the arena, so they spread sideways, not down)
    const N = 8;
    for (let k = 0; k < N; k++) {
      const u = k / (N - 1); // 0 … 1, left to right
      const side = u < 0.5 ? -1 : 1;
      const out = Math.abs(u - 0.5) * 2; // 0 in the middle, 1 at the outer ones
      const bx = (u - 0.5) * R * 1.2;
      const by = R * 0.12;
      const len = R * (0.7 + 1.0 * out);
      const SEG = 12;
      const pts = [[bx, by]];
      let dir = Math.PI / 2 - side * out * 1.45; // down in the middle, sideways at the outside
      for (let i = 1; i <= SEG; i++) {
        const f = i / SEG;
        dir -= side * (0.09 + 0.05 * out) + Math.sin(t * 2.4 * fast + k * 0.9 + f * 3) * 0.06; // curl up, and sway
        const [px, py] = pts[i - 1];
        pts.push([px + Math.cos(dir) * (len / SEG), py + Math.sin(dir) * (len / SEG)]);
      }
      g.strokeStyle = color;
      g.lineCap = 'round';
      for (let i = 0; i < SEG; i++) {
        g.lineWidth = Math.max(2, R * 0.22 * (1 - i / SEG));
        g.beginPath();
        g.moveTo(pts[i][0], pts[i][1]);
        g.lineTo(pts[i + 1][0], pts[i + 1][1]);
        g.stroke();
      }
      // suckers: small dark dots along the first half
      g.fillStyle = '#120a26';
      for (let i = 2; i < SEG / 2; i += 2) g.fillRect(pts[i][0] - 1.5, pts[i][1] - 1.5, 3, 3);
      // the tip holds a repository mark
      const [tx, ty] = pts[SEG];
      const m = (k + Math.floor(t * 0.5)) % 3;
      g.save();
      g.translate(tx, ty);
      g.shadowBlur = 0;
      g.strokeStyle = C.lemon;
      g.fillStyle = C.lemon;
      g.lineWidth = 2;
      const s = Math.max(3, R * 0.09);
      if (m === 0) {
        // a commit: a dot in a ring
        g.beginPath();
        g.arc(0, 0, s * 1.4, 0, Math.PI * 2);
        g.stroke();
        g.fillRect(-s / 2, -s / 2, s, s);
      } else if (m === 1) {
        // a branch: one dot below that forks into two above
        g.beginPath();
        g.moveTo(0, s * 1.6);
        g.lineTo(0, -s * 1.4);
        g.moveTo(0, s * 0.2);
        g.lineTo(s * 1.4, -s * 1.4);
        g.stroke();
        for (const [qx, qy] of [[0, s * 1.6], [0, -s * 1.4], [s * 1.4, -s * 1.4]]) g.fillRect(qx - s / 2, qy - s / 2, s, s);
      } else {
        // a pull request: an arrow from one dot into another
        g.fillRect(-s * 1.6 - s / 2, -s / 2, s, s);
        g.fillRect(s * 1.6 - s / 2, -s / 2, s, s);
        g.beginPath();
        g.moveTo(-s, 0);
        g.lineTo(s * 0.9, 0);
        g.moveTo(s * 0.3, -s * 0.6);
        g.lineTo(s * 0.9, 0);
        g.lineTo(s * 0.3, s * 0.6);
        g.stroke();
      }
      g.restore();
    }
    // the head: a dome in the equipment's colour, a darker band, pixel spots
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(0, -R * 0.25, R * 0.78, R * 0.66, 0, 0, Math.PI * 2);
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(18,10,38,0.35)';
    g.beginPath();
    g.ellipse(0, R * 0.12, R * 0.72, R * 0.2, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(18,10,38,0.45)';
    for (const [sx, sy] of [[-0.42, -0.62], [0.36, -0.7], [-0.15, -0.82], [0.5, -0.38], [-0.55, -0.3]]) g.fillRect(sx * R - 2, sy * R - 2, 4, 4);
    // eyes: dark sockets, lemon pupils that look side to side, a blink now and then
    const open = Math.abs(Math.sin(t * 0.8)) > 0.07 ? 1 : 0.12;
    const look = Math.sin(t * 0.7) * R * 0.06;
    for (const sx of [-1, 1]) {
      g.fillStyle = '#120a26';
      g.beginPath();
      g.ellipse(sx * R * 0.3, -R * 0.22, R * 0.17, R * 0.19 * open, 0, 0, Math.PI * 2);
      g.fill();
      if (open > 0.5) {
        g.fillStyle = C.lemon;
        g.fillRect(sx * R * 0.3 + look - R * 0.06, -R * 0.27, R * 0.12, R * 0.12);
      }
    }
    // the commit graph over the head: three nodes on a line, the newest one pulsing
    const gy = -R * 1.12;
    g.strokeStyle = C.lemon;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(-R * 0.45, gy);
    g.lineTo(R * 0.45, gy);
    g.stroke();
    for (let i = 0; i < 3; i++) {
      const nx = (i - 1) * R * 0.45;
      const pulse = i === 2 ? 1 + 0.35 * Math.sin(t * 5) : 1;
      const ns = R * 0.08 * pulse;
      g.fillStyle = i === 2 ? C.lemon : color;
      g.fillRect(nx - ns, gy - ns, ns * 2, ns * 2);
    }
    g.restore();
  }

  // RELIC WARDEN (an equipment's tool asks): a floating stone tablet in the equipment's colour with the
  // equipment's own emblem as its face (GitHub: the octopus), runes circling it, eyes that blink
  drawWarden(g, R, color, equip) {
    const t = this.t;
    const bob = Math.sin(t * 2.2) * R * 0.06;
    g.save();
    g.translate(0, bob);
    // the tablet: an octagon, a dark core, a bright rim
    const oct = (r) => {
      g.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      g.closePath();
    };
    g.fillStyle = color;
    oct(R * 1.05);
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = '#120a26';
    oct(R * 0.88);
    g.fill();
    g.strokeStyle = color;
    g.lineWidth = 2;
    oct(R * 0.74);
    g.stroke();
    // the face: the equipment's emblem, big, pixel for pixel
    const size = Math.round(R * 1.1);
    g.fillStyle = color;
    if (!drawIcon(g, equipGlyph(equip && equip.icon), -size / 2, -size / 2, size)) drawIcon(g, '🎒', -size / 2, -size / 2, size);
    // eyes over the face: a slow blink
    const open = Math.abs(Math.sin(t * 0.9)) > 0.08 ? 1 : 0.15;
    g.fillStyle = C.lemon;
    for (const s of [-1, 1]) g.fillRect(s * R * 0.36 - R * 0.07, -R * 0.62, R * 0.14, R * 0.1 * open);
    g.restore();
    // runes circling the tablet
    for (let i = 0; i < 6; i++) {
      const a = t * 1.3 + (i * Math.PI) / 3;
      const rx = Math.cos(a) * R * 1.45;
      const ry = Math.sin(a) * R * 0.55 + bob;
      g.globalAlpha = 0.55 + 0.45 * Math.sin(a * 2);
      g.fillStyle = i % 2 ? color : C.lemon;
      g.fillRect(rx - 3, ry - 3, 6, 6);
      g.fillRect(rx - 1, ry - 7, 2, 14);
    }
    g.globalAlpha = 1;
  }

  drawDragon(g, R, color) {
    // horned head with glowing eyes and flickering breath
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(-R, -R * 0.3);
    g.lineTo(-R * 1.25, -R * 1.1);
    g.lineTo(-R * 0.55, -R * 0.65);
    g.lineTo(0, -R * 0.9);
    g.lineTo(R * 0.55, -R * 0.65);
    g.lineTo(R * 1.25, -R * 1.1);
    g.lineTo(R, -R * 0.3);
    g.lineTo(R * 0.7, R * 0.6);
    g.lineTo(0, R);
    g.lineTo(-R * 0.7, R * 0.6);
    g.closePath();
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = C.lemon;
    for (const s of [-1, 1]) {
      g.beginPath();
      g.moveTo(s * R * 0.15, -R * 0.2);
      g.lineTo(s * R * 0.6, -R * 0.35);
      g.lineTo(s * R * 0.5, -R * 0.05);
      g.closePath();
      g.fill();
    }
    g.fillStyle = '#1a0f35';
    g.fillRect(-R * 0.35, R * 0.45, R * 0.7, R * 0.12);
    const f = 0.6 + Math.random() * 0.4;
    g.fillStyle = `rgba(255,138,61,${0.6 * f})`;
    g.beginPath();
    g.arc(0, R * 0.95, R * 0.25 * f, 0, Math.PI * 2);
    g.fill();
  }

  drawGolem(g, R, color) {
    // a body of stacked file pages
    for (let i = 0; i < 4; i++) {
      g.fillStyle = i % 2 ? color : '#c86a2a';
      g.fillRect(-R * (0.9 - i * 0.08), -R + i * R * 0.5, R * (1.8 - i * 0.16), R * 0.46);
    }
    g.shadowBlur = 0;
    g.fillStyle = '#ffe9a8';
    g.fillRect(-R * 0.45, -R * 0.75, R * 0.25, R * 0.16);
    g.fillRect(R * 0.2, -R * 0.75, R * 0.25, R * 0.16);
    g.fillStyle = 'rgba(11,7,23,0.5)';
    for (let i = 0; i < 4; i++) g.fillRect(-R * 0.6, -R * 0.4 + i * R * 0.38, R * 1.2, 2);
  }

  drawHydra(g, R, color) {
    // three swaying necks with heads
    for (let i = -1; i <= 1; i++) {
      const sway = Math.sin(this.t * 3 + i * 1.3) * R * 0.2;
      g.strokeStyle = color;
      g.lineWidth = R * 0.28;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(i * R * 0.35, R);
      g.quadraticCurveTo(i * R * 0.9 + sway, R * 0.1, i * R * 0.75 + sway, -R * 0.55);
      g.stroke();
      g.fillStyle = color;
      g.beginPath();
      g.ellipse(i * R * 0.75 + sway, -R * 0.65, R * 0.3, R * 0.22, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = C.lemon;
      g.beginPath();
      g.arc(i * R * 0.75 + sway + R * 0.1, -R * 0.7, R * 0.06, 0, Math.PI * 2);
      g.fill();
    }
  }

  // ── result ──────────────────────────────────────────────────────────
  showResult(stats) {
    if (this.pm) this.pm.done = true; // the party's finale (if any) plays out, then the result screen
    this.res = { ...stats, born: this.t };
    for (const c of this.tl.queue.filter((k) => !k.result)) this.settleCard(c);
    if (this.tl.cur && !this.tl.cur.result) this.settleCard(this.tl.cur);
    this.sfx.humStop();
    this.sfx.musicStop(false);
    this.request('clear');
  }

  // a coin as each SCORE factor appears. Here in the updates, not in drawClear, so it sounds on time while the
  // arena is not drawn (a phone on another page).
  updateClear() {
    const R = this.res;
    if (this.scene !== 'clear' || !R || R.factorsDone || !R.score || !R.score.score) return;
    const n = scoreParts(R.score).length;
    const shown = factorsShown(n, this.t - R.born);
    if (shown > (R.factors || 0)) {
      R.factors = shown;
      if (this.sfx.coin) this.sfx.coin();
    }
    if (shown >= n) R.factorsDone = true;
  }

  drawClear(g) {
    const R = this.res;
    if (!R) return;
    const { w: W, h: H } = this;
    const age = this.t - R.born;
    const title = R.aborted ? 'ABORTED' : R.failed ? 'TURN FAILED' : 'TURN CLEAR!';
    const color = R.aborted || R.failed ? C.red : C.lemon;
    const slam = 1 + (1 - ease(age / 0.3)) * 1.6;
    g.save();
    g.translate(W * 0.4, 46 + (this.idleTop ? 10 : 0)); // idleTop: the mode buttons are over the top left (casino.js)
    g.scale(slam, slam);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `${Math.round(Math.min(30, W * 0.07))}px ${FONT_DISPLAY}`;
    g.lineWidth = 6;
    g.lineJoin = 'round';
    g.strokeStyle = '#0b0717';
    g.strokeText(title, 0, 0);
    g.fillStyle = color;
    g.fillText(title, 0, 0);
    g.restore();

    if (!R.aborted && !R.failed && age > 0.45) {
      const k = back((age - 0.45) / 0.4);
      g.save();
      g.translate(W * 0.84, H * 0.42);
      g.rotate(-0.18);
      g.scale(k, k);
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const rc = { S: C.lemon, A: C.pink, B: C.cyan, C: C.mint }[R.rank] || C.ink;
      g.shadowColor = rc;
      g.shadowBlur = 24;
      g.font = `${Math.round(Math.min(90, H * 0.36))}px ${FONT_DISPLAY}`;
      g.fillStyle = rc;
      g.fillText(R.rank, 0, 0);
      g.restore();
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText('RANK', W * 0.84, H * 0.42 + Math.min(52, H * 0.2));
    }

    // SCORE = POWER × MULT × BATTLE × RANK × STREAK (heat.js): one factor every 0.3s, then the total counts up
    // (the coin for each factor is in updateClear)
    const S = R.score;
    let scoreText = '—';
    if (S && S.score) {
      const parts = scoreParts(S);
      const shown = factorsShown(parts.length, age);
      scoreText = parts.slice(0, Math.max(1, shown)).join(' ');
      if (shown >= parts.length && age > 2) scoreText += ` = ${fmt(S.score * ease((age - 2) / 0.8))}`;
    }
    const rows = [
      ['TIME', `${R.time.toFixed(1)}s`],
      ['FIRST TOKEN', R.ttft != null ? `${R.ttft.toFixed(2)}s` : '—'],
      ['IN', `${fmt(R.tokIn)} tok${R.cacheRate != null ? ` · cache ${Math.round(R.cacheRate * 100)}%` : ''}`],
      ['THINK / OUT', `${fmt(R.tokThink)} / ${fmt(R.tokOut)} tok`],
      ['TOOLS', `${R.tools}${R.raid ? ' · RAID ✓' : ''}`],
      ['SCORE', scoreText],
      ['Cr', `+${fmt(R.dopa * ease((age - 0.6) / 1.0))}${R.scoreBonus ? ` +${fmt(R.scoreBonus * ease((age - 2.4) / 0.6))}` : ''}`],
    ];
    g.textBaseline = 'alphabetic';
    const y0 = 88;
    const lh = Math.min(22, (H - y0 - 24) / rows.length);
    rows.forEach(([k, v], i) => {
      const a = ease((age - 0.25 - i * 0.1) / 0.25);
      if (a <= 0) return;
      g.globalAlpha = a;
      const y = y0 + i * lh;
      g.textAlign = 'left';
      g.font = `10px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText(k, 18 - (1 - a) * 20, y);
      // a long value (the SCORE sum on a phone) shrinks to fit before the RANK letter / the edge
      let size = k === 'Cr' ? 15 : k === 'SCORE' ? 11 : 12;
      // the RANK letter (Math.min(90, H * 0.36) px, centred at W * 0.84, H * 0.42) is in the way of the rows beside it
      const rankPx = Math.min(90, H * 0.36);
      const besideRank = !R.aborted && !R.failed && Math.abs(y - 4 - H * 0.42) < rankPx * 0.6 + 8;
      const room = (besideRank ? W * 0.84 - rankPx * 0.45 - 8 : W - 12) - 118;
      g.font = `${size}px ${FONT_DISPLAY}`;
      const wide = g.measureText(v).width;
      if (wide > room && room > 0) {
        size = Math.max(7, Math.floor((size * room) / wide));
        g.font = `${size}px ${FONT_DISPLAY}`;
      }
      g.fillStyle = k === 'Cr' || k === 'SCORE' ? C.lemon : C.ink;
      g.fillText(v, 118 - (1 - a) * 20, y);
    });
    g.globalAlpha = 1;
    if (age > 2) {
      g.textAlign = 'center';
      g.globalAlpha = 0.4 + 0.4 * Math.sin(this.t * 3);
      g.font = `10px ${FONT_DISPLAY}`;
      g.fillStyle = C.ink;
      g.fillText('TYPE TO CONTINUE', W * 0.4, H - 12);
      g.globalAlpha = 1;
    }
  }

  // ── waiting for the AI ──────────────────────────────────────────────
  // main.js calls this every frame: seconds since the AI's last event while a turn runs and no BOSS or
  // PARTY SELECT waits on you (0 otherwise)
  waiting(sec) {
    this.quiet = sec > 0 ? sec : 0;
  }

  // the generic wait is shown when the scene on screen has stopped moving and has no wait of its own
  // (a thinking block without text and a running tool card count the time themselves; RAID and the party
  // field have their own idle motion; a BOSS waits on you, not on the AI)
  waitShown() {
    if (this.quiet < WAIT_AFTER) return false;
    switch (this.scene) {
      case 'prefill':
        return !!(this.pf && this.pf.done);
      case 'think':
        return !this.thinkBlind;
      case 'write':
        return true;
      case 'tool': {
        const c = this.tl.cur;
        return !(c && c.phase === 'work' && !c.result);
      }
      default:
        return false;
    }
  }

  // a soft tick every WAIT_BEAT seconds while the wait is shown (the first one when it appears)
  updateWait() {
    const W = this.wt;
    if (!this.waitShown()) {
      W.n = 0;
      return;
    }
    if (W.n === 0 || this.t - W.beatAt >= WAIT_BEAT) {
      W.beatAt = this.t;
      this.sfx.waitTick(W.n++);
    }
  }

  // a box low in the arena: a spinner, WAITING, and how long nothing has come from the AI
  drawWait(g) {
    const { w: W, h: H } = this;
    const bw = Math.min(W - 24, 320);
    const bh = 42;
    const x = Math.round(W / 2 - bw / 2);
    const y = Math.round(Math.max(30, H - bh - 38));
    g.save();
    g.fillStyle = 'rgba(0,0,0,0.75)';
    g.fillRect(x, y, bw, bh);
    g.strokeStyle = 'rgba(255,255,255,0.4)';
    g.lineWidth = 1;
    g.strokeRect(x + 0.5, y + 0.5, bw - 1, bh - 1);
    const sx = x + 21;
    const sy = y + bh / 2;
    g.strokeStyle = C.ink;
    g.lineWidth = 2;
    const a0 = this.reduceMotion ? -Math.PI / 2 : this.t * 4;
    g.beginPath();
    g.arc(sx, sy, 8, a0, a0 + Math.PI * 1.3);
    g.stroke();
    const beat = this.reduceMotion ? 0 : Math.max(0, 1 - (this.t - this.wt.beatAt) / 0.6);
    if (beat > 0) {
      g.globalAlpha = beat;
      g.beginPath();
      g.arc(sx, sy, 8 + (1 - beat) * 11, 0, TAU);
      g.stroke();
      g.globalAlpha = 1;
    }
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `12px ${FONT_DISPLAY}`;
    g.fillStyle = C.ink;
    g.fillText(`WAITING${this.reduceMotion ? '…' : '.'.repeat(1 + (Math.floor(this.t * 2) % 3))}`, x + 38, y + 17);
    g.font = `12px ${FONT_BODY}`;
    g.fillStyle = 'rgba(246,239,255,0.85)';
    g.fillText(fitText(g, t('arena.wait.quiet', { s: Math.floor(this.quiet) }), bw - 46), x + 38, y + 34);
    g.restore();
  }

  // ── what a tap (click) does ─────────────────────────────────────────
  // locale keys for the scene on screen: tap = one tap, hold = a long press (null: a long press does
  // nothing more). Matches click() / clickXxx below and the rapid repeat in frame().
  tapHint() {
    const strike = { tap: 'arena.tap.strike', hold: null }; // every scene pays: a plain strike where nothing else is
    // a Cr game covers the idle arena (casino.js): its own line
    if (this.hintOver && this.scene === 'idle') return this.hintOver;
    switch (this.scene) {
      case 'prefill':
        return { tap: this.prefillWall() ? 'arena.tap.prefill' : 'arena.tap.prefillDone', hold: 'arena.tap.rapid' };
      case 'think':
        return { tap: this.th && this.th.nodes.length ? 'arena.tap.think' : 'arena.tap.thinkCore', hold: null };
      case 'write':
        return { tap: 'arena.tap.write', hold: null };
      case 'tool':
        return this.focusCast() ? { tap: 'arena.tap.tool', hold: null } : strike;
      case 'workflow':
        return this.raidAlive() ? { tap: 'arena.tap.raid', hold: 'arena.tap.rush' } : strike;
      case 'party': {
        const P = this.pm;
        if (!P) return strike;
        if (P.stage === 'gate' || (P.stage === 'deal' && P.gateWanted)) return { tap: 'arena.tap.partyGate', hold: null };
        if (P.stage === 'plan' || P.stage === 'deal') return { tap: 'arena.tap.partyPlan', hold: null };
        if (this.pmFighting()) return { tap: 'arena.tap.partyField', hold: 'arena.tap.rush' };
        return strike;
      }
      case 'boss':
        return { tap: 'arena.tap.boss', hold: null };
      default:
        return strike;
    }
  }

  // writes tapHint() into the line under the arena when it changes (a phone says TAP, a computer CLICK)
  syncTapHint(dt) {
    if (!this.tapEl) return;
    this.tapT -= dt;
    if (this.tapT > 0) return;
    this.tapT = 0.2;
    const h = this.tapHint();
    const touch = this.touch;
    const key = `${touch}|${h.tap}|${h.hold}`;
    if (key === this.tapShown) return;
    this.tapShown = key;
    const el = this.tapEl;
    el.textContent = '';
    const item = (label, text) => {
      const s = document.createElement('span');
      s.className = 'at-item';
      const b = document.createElement('b');
      b.textContent = label;
      s.append(b, document.createTextNode(text));
      el.appendChild(s);
    };
    item(t(touch ? 'arena.tap.tapLabel' : 'arena.tap.clickLabel'), t(h.tap));
    if (h.hold) item(t('arena.tap.holdLabel'), t(h.hold));
    // a short highlight when it changes (style.css; none with reduced motion): taken off now and put back on the next
    // frame, which starts it again (reading offsetWidth to restart it laid the page out at every scene change)
    el.classList.remove('changed');
    requestAnimationFrame(() => el.classList.add('changed'));
  }

  // ── input ───────────────────────────────────────────────────────────
  click(e, repeat = false) {
    this.sfx.init();
    this.drawNow = true; // the tap shows on the next frame, even on a calm screen
    const r = this.c.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (!repeat) {
      this.hold = { x, y, cx: e.clientX, cy: e.clientY, t: 0.2 };
      try {
        if (e.pointerId != null) this.c.setPointerCapture(e.pointerId);
      } catch {
        /* capture is best effort */
      }
    }
    const crit = Math.random() < this.econ.effect('crit');
    // each scene does its own part of the hit and says what it is worth: { base, mult?, at?, fx? }, or null when
    // the hit is a thrown weapon that pays when it lands (RAID, the party field)
    let hit;
    switch (this.scene) {
      case 'prefill':
        hit = { base: this.clickPrefill(x, y, crit) };
        break;
      case 'think':
        hit = this.clickThink(x, y);
        break;
      case 'write':
        hit = { base: this.clickWrite(x, y) };
        break;
      case 'tool':
        hit = this.clickTool(x, y);
        break;
      case 'workflow':
        hit = this.clickWorkflow(x, y, crit, repeat);
        break;
      case 'party':
        hit = this.pmClick(x, y, crit, repeat);
        break;
      default:
        if (repeat) return;
        hit = this.clickGeneric(x, y);
    }
    if (!hit) return;
    const { amount, stage } = this.tapStrike(x, y, crit, hit.base, hit);
    if (this.onReward) {
      const r = this.c.getBoundingClientRect();
      const at = hit.at || { x, y };
      this.onReward(amount, r.left + at.x, r.top + at.y, crit, stage);
    }
  }

  // what a plain tap is worth before the TAP RUSH multiplier (2, so every step shows: 2 → 3 → 4 → 6 → 8 → 12),
  // times Token Dividend and the SHOP's Tap Power
  tapBase() {
    return Math.ceil(2 * this.econ.effect('dividend') * this.econ.effect('tap'));
  }

  // a scene with no tap game of its own (IDLE, RESULT, a BOSS waiting, the party's JUDGEMENT …): a plain strike.
  // The idle crystal is knocked by it
  clickGeneric() {
    if (this.scene === 'idle') this.idle.kick = Math.min(1.6, this.idle.kick + 0.5);
    return { base: this.tapBase() };
  }

  // TAP RUSH: the shared part of every tap. Counts the rush, pays base × step multiplier × (5 on a crit), and gives
  // the hit its weight by step: hit-stop, a shake that knocks the screen back from the finger, an impact flash
  // (its shape never the same twice in a row), rings, sparks, coins, a number that grows with the rush, and a
  // layered sound with coins that climb in pitch. A new step is a celebrate() of that level. With reduced motion
  // only the number, the sound and the rush counter stay.
  // opts.at: where the number goes (the SKILL CAST needle); opts.fx 'light': the scene made the big hit itself;
  // opts.mult: the scene's own multiplier (the CAST CHAIN)
  tapStrike(x, y, crit, base = 1, { at = null, fx = 'full', mult = 1 } = {}) {
    const R = this.rush;
    R.n = this.t - R.at <= RUSH_WINDOW ? R.n + 1 : 1;
    R.at = this.t;
    R.best = Math.max(R.best, R.n);
    const s = rushStage(R.n);
    const up = s > R.stage;
    R.stage = s;
    const st = RUSH[s];
    const amount = Math.max(1, Math.round(Math.max(1, base) * st.mult * mult * (crit ? 5 : 1)));
    const col = crit ? C.lemon : stepColor(s, this.t);
    const light = fx === 'light';
    let voice = Math.floor(Math.random() * 3);
    if (voice === R.lastVoice) voice = (voice + 1) % 3;
    R.lastVoice = voice;
    this.sfx.tapHit({ n: R.n, stage: s, crit, light, voice });
    if (!this.reduceMotion) {
      this.hitstopReq(crit ? 0.075 : (light ? 0.012 : 0.022) + s * 0.009);
      this.shake = Math.max(this.shake, crit ? 11 : (light ? 1.5 : 2.5) + s * 1.6);
      // the screen is knocked back, away from where the finger landed
      const dx = x - this.w / 2;
      const dy = y - this.h / 2;
      const d = Math.hypot(dx, dy) || 1;
      const push = (crit ? 12 : 3 + s * 1.8) * (light ? 0.5 : 1);
      this.recoil.x = clamp(this.recoil.x - (dx / d) * push, -24, 24);
      this.recoil.y = clamp(this.recoil.y - (dy / d) * push, -24, 24);
      this.flashAll = Math.max(this.flashAll, crit ? 0.2 : 0.03 + s * 0.025);
      let shape = Math.floor(Math.random() * 3);
      if (shape === R.lastShape) shape = (shape + 1) % 3;
      R.lastShape = shape;
      this.impacts.push({ x, y, born: this.t, s, crit, shape, color: col });
      if (this.impacts.length > 24) this.impacts.shift();
      this.ring(x, y, crit ? 110 : 30 + s * 16, col, 0.32, 3 + s);
      if (s >= 3 || crit) this.ring(x, y, crit ? 170 : 60 + s * 18, '#fff', 0.45, 2);
      this.spawn(x, y, crit ? 34 : 8 + s * 6, { colors: [col, '#fff', C.lemon], speed: 240 + s * 50 + (crit ? 200 : 0), g: 300, life: 0.45 });
      this.spawn(x, y, crit ? 12 : 2 + s * 2, { colors: ['#ffd23f', '#fff3a8', '#e09f1c'], kind: 'coin', speed: 320 + s * 30, g: 900, life: 1.1, angle: -Math.PI / 2, spread: 1.6 });
    }
    // the number grows with the rush (and a crit): a long rush reads as a big one
    const p = at || { x, y };
    const size = Math.round((17 + s * 5 + Math.min(8, R.n * 0.12)) * (crit ? 1.45 : 1));
    this.pop(p.x, p.y - 14, `+${fmt(amount)}${crit ? ' CRIT!' : ''}`, col, size, (Math.random() - 0.5) * 0.25);
    if (up) {
      // a new step: the slot machine's bigger win, at its level (the kinds alternate, so it is not the same twice)
      this.celebrate(s, `${st.name}!`, { sub: `×${st.mult} Cr · ${t('arena.rush.hits', { n: R.n })}`, color: stepColor(s, this.t), rainbow: s >= 5, x, y, kind: s % 2 ? 'special' : 'money' });
      if (!this.reduceMotion) this.ring(this.w / 2, this.h / 2, Math.max(this.w, this.h) * 0.7, stepColor(s, this.t), 0.6, 6);
    }
    return { amount, stage: s };
  }

  // the rush counter: the taps in a row, the multiplier, and a bar for the time left to keep it going
  drawRush(g) {
    const R = this.rush;
    if (R.n < 3 || this.t - R.at > RUSH_WINDOW) return;
    if (this.scene === 'workflow' || (this.scene === 'party' && this.pmFighting())) return; // RAID counts its own hits
    const s = R.stage;
    const left = 1 - (this.t - R.at) / RUSH_WINDOW;
    const col = stepColor(s, this.t);
    const cx = this.w / 2;
    const y = Math.min(78, this.h * 0.3);
    const beat = this.reduceMotion ? 0 : Math.max(0, 1 - (this.t - R.at) / 0.15);
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.font = `${Math.round(22 + s * 4 + beat * 6)}px ${FONT_DISPLAY}`;
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.strokeStyle = '#0b0717';
    const label = `${t('arena.rush.hits', { n: R.n })}${RUSH[s].mult > 1 ? `  ×${RUSH[s].mult}` : ''}`;
    g.strokeText(label, cx, y);
    g.fillStyle = col;
    g.fillText(label, cx, y);
    const bw = 120 + s * 14;
    g.fillStyle = 'rgba(255,255,255,0.15)';
    g.fillRect(cx - bw / 2, y + 6, bw, 4);
    g.fillStyle = col;
    g.fillRect(cx - bw / 2, y + 6, bw * left, 4);
    // the next step: how many taps to go
    const next = RUSH[s + 1];
    if (next) {
      g.font = `10px ${FONT_DISPLAY}`;
      g.fillStyle = C.dim;
      g.fillText(`NEXT ${next.name} ×${next.mult} · ${next.at - R.n}`, cx, y + 22);
    }
    g.restore();
  }

  // the impact flashes of the taps: a starburst, an X or a diamond, white-hot for a tenth of a second
  drawImpacts(g) {
    if (!this.impacts.length) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (let i = this.impacts.length - 1; i >= 0; i--) {
      const it = this.impacts[i];
      const k = (this.t - it.born) / (it.crit ? 0.22 : 0.14);
      if (k >= 1) {
        this.impacts.splice(i, 1);
        continue;
      }
      const R = (it.crit ? 46 : 18 + it.s * 6) * (0.6 + 0.6 * ease(k));
      g.globalAlpha = 1 - k;
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(it.x, it.y, R * 0.35 * (1 - k), 0, TAU);
      g.fill();
      g.strokeStyle = it.color;
      g.lineWidth = 2 + it.s * 0.6 + (it.crit ? 2 : 0);
      g.beginPath();
      const rays = it.shape === 0 ? 10 + it.s * 2 : it.shape === 1 ? 4 : 8;
      for (let r = 0; r < rays; r++) {
        const a = (r / rays) * TAU + (it.shape === 1 ? Math.PI / 4 : 0);
        const r0 = it.shape === 2 ? R * 0.55 : R * 0.3;
        const r1 = it.shape === 2 ? R * 0.8 : R * (r % 2 ? 0.8 : 1.15);
        g.moveTo(it.x + Math.cos(a) * r0, it.y + Math.sin(a) * r0);
        g.lineTo(it.x + Math.cos(a) * r1, it.y + Math.sin(a) * r1);
      }
      g.stroke();
      if (it.shape === 2) {
        g.beginPath();
        g.moveTo(it.x, it.y - R);
        g.lineTo(it.x + R * 0.6, it.y);
        g.lineTo(it.x, it.y + R);
        g.lineTo(it.x - R * 0.6, it.y);
        g.closePath();
        g.stroke();
      }
    }
    g.restore();
  }

  // ── frame ───────────────────────────────────────────────────────────
  frame(dt) {
    this.t += dt;
    const hold = this.holdScene();
    if (this.queued && this.t >= this.lockUntil && !(hold && this.queued !== hold && this.queued !== 'clear')) this.setScene(this.queued);
    // the theater reclaims the stage while results are waiting to be shown, so another scene
    // (prefill / thinking / text) can never strand finished tool cards. A raid or a pending
    // approval keeps the stage; whatever was requested meanwhile plays after the theater.
    if (this.scene !== 'tool' && this.scene !== 'boss' && this.t >= this.lockUntil && !this.holdScene() && this.theaterBusy()) {
      const back = this.queued || (this.scene !== 'idle' ? this.scene : null);
      this.setScene('tool');
      this.queued = back;
    }

    // hit-stop: freeze the fight for a few frames on heavy impacts
    const simDt = this.hitstop > 0 ? 0 : dt;
    this.hitstop = Math.max(0, this.hitstop - dt);
    this.flashAll = Math.max(0, this.flashAll - dt * 4);

    // holding the mouse = rapid repeat
    if (this.hold && (this.scene === 'workflow' || this.scene === 'prefill' || (this.scene === 'party' && this.pmFighting()))) {
      this.hold.t -= dt;
      if (this.hold.t <= 0) {
        this.hold.t = this.scene === 'prefill' ? 0.11 : 0.085;
        this.click({ clientX: this.hold.cx, clientY: this.hold.cy }, true);
      }
    }

    const I = this.idle;
    I.kick *= Math.pow(0.08, dt);
    I.scroll += dt * (0.25 + I.kick * 2.5 + I.combo * 0.01);
    I.spin += dt * (0.6 + I.kick * 4);
    if (this.pf) this.updatePrefill(dt);
    if (this.th) this.updateThink(dt);
    if (this.wr) this.updateWrite(dt);
    if (this.wf) this.updateRaid(simDt);
    if (this.pm) this.pmUpdate(simDt, dt);
    if (this.enc) this.updateEncounter(dt);
    this.updateTools(dt);
    if (this.spells.length) this.updateSpells(simDt);
    this.updateWait();
    this.updateClear();
    this.updateParts(simDt);

    // not on screen (or covered by the DIFF panel): nothing is drawn or sent to the GPU
    if (!this.seen || this.covered) {
      this.fadeUnseen(dt);
      this.sinceDraw = 0;
      this.syncTapHint(dt);
      return;
    }
    // a calm screen is drawn CALM_FPS times a second; on the frames in between the 2D canvas keeps its picture
    // and the screen pass only draws again if its own look changed (the colour stage)
    this.sinceDraw += dt;
    const tier = typeof document !== 'undefined' ? Number(document.documentElement.dataset.tier || 0) : 0;
    const screenT = this.t * (this.lowFlash ? 0.25 : 1);
    if (!this.drawNow && this.sinceDraw < CALM_STEP && !this.everyFrame()) {
      if (this.screen.ok) this.screen.render(tier, screenT, { dpr: this.dpr, fresh: false });
      this.syncTapHint(dt);
      return;
    }
    // the time since the last drawn frame: what the drawing below moves by (dt when every frame is drawn)
    const ddt = this.sinceDraw;
    this.sinceDraw = 0;
    this.drawNow = false;

    const g = this.g;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.sea.backdrop(g, this.w, this.h, this.t, { intensity: this.scene === 'idle' && !this.cz ? 1 : 0.55, dt: ddt }); // a Cr game's table: a calmer sea

    g.save();
    if (this.shake > 0.3) {
      g.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
      this.shake *= Math.pow(0.002, ddt);
    }
    // a tap knocks the screen back from the finger; it springs back in about a tenth of a second
    if (Math.abs(this.recoil.x) + Math.abs(this.recoil.y) > 0.2) {
      g.translate(this.recoil.x, this.recoil.y);
      const k = Math.pow(0.0005, ddt);
      this.recoil.x *= k;
      this.recoil.y *= k;
    }
    g.textBaseline = 'alphabetic';
    switch (this.scene) {
      case 'idle':
        if (this.cz) this.drawCasino(g);
        else this.drawIdle(g);
        break;
      case 'prefill':
        this.drawPrefill(g);
        break;
      case 'think':
        this.drawThink(g);
        break;
      case 'write':
        this.drawWrite(g);
        break;
      case 'tool':
        this.drawTools(g);
        break;
      case 'workflow':
        this.drawWorkflow(g);
        break;
      case 'clear':
        this.drawClear(g);
        break;
      case 'boss':
        this.drawEncounter(g);
        break;
      case 'party':
        this.drawParty(g);
        break;
      case 'swarm':
        if (this.swarmBoard) this.swarmBoard.draw(g);
        break;
      default:
        break;
    }
    if (this.waitShown()) this.drawWait(g);
    if (this.spells.length) this.drawSpells(g);
    this.drawParts(g);
    this.drawImpacts(g);
    this.drawRush(g);
    if (this.scene === 'party') this.drawPartyTop(g);
    this.drawShield(g); // over every scene: a kernel refusal can come at any time
    g.restore();

    if (this.flashAll > 0) {
      g.fillStyle = `rgba(255,255,255,${this.flashAll})`;
      g.fillRect(0, 0, this.w, this.h);
    }

    if (this.wipe > 0) {
      const info = this.scene === 'party' && this.pm ? this.pmInfo() : SCENES[this.scene];
      const k = 1 - this.wipe;
      g.save();
      g.globalAlpha = this.wipe * 0.22;
      g.fillStyle = info.color;
      g.fillRect(0, 0, this.w, this.h);
      g.globalAlpha = this.wipe * 0.55;
      const x = k * (this.w + 160) - 80;
      g.beginPath();
      g.moveTo(x - 40, 0);
      g.lineTo(x + 30, 0);
      g.lineTo(x - 10, this.h);
      g.lineTo(x - 80, this.h);
      g.closePath();
      g.fill();
      g.restore();
      this.wipe = Math.max(0, this.wipe - ddt * 3.5);
    }
    if (this.screen.ok) this.screen.render(tier, screenT, { dpr: this.dpr, fresh: true });
    this.syncTapHint(dt);
  }

  // while the arena is not drawn, what the drawing runs down still runs down by the time (the scene wipe, the
  // shake, the recoil), so coming back shows the present instead of replaying them. The rings, floating numbers
  // and tap flashes are dropped by their age when they are drawn next.
  fadeUnseen(dt) {
    this.wipe = Math.max(0, this.wipe - dt * 3.5);
    if (this.shake > 0.3) this.shake *= Math.pow(0.002, dt);
    if (Math.abs(this.recoil.x) + Math.abs(this.recoil.y) > 0.2) {
      const k = Math.pow(0.0005, dt);
      this.recoil.x *= k;
      this.recoil.y *= k;
    }
  }

  // true while something on the arena moves fast: then it is drawn on every animation frame. Calm (false):
  // IDLE, RESULT after its entrance, and any scene while it shows the WAITING box, with no effect running.
  // The rainbow colour stages alone do not make every frame drawn: the monitor pass (screen.js) turns their colours on
  // every frame by itself, without the 2D canvas being drawn or copied again
  everyFrame() {
    if (this.wipe > 0 || this.flashAll > 0 || this.hitstop > 0 || this.shake > 0.3 || this.hold || this.shieldFx) return true;
    if (Math.abs(this.recoil.x) + Math.abs(this.recoil.y) > 0.2) return true;
    if (this.parts.length || this.rings.length || this.pops.length || this.impacts.length || this.spells.length) return true;
    if (this.idle.kick > 0.02) return true; // typing: the crystal answers each key
    if (this.rush.n >= 3 && this.t - this.rush.at <= RUSH_WINDOW) return true; // the TAP RUSH bar runs down
    if (this.scene === 'idle') return !!this.cz; // a Cr game's table: its bulbs and beams move all the time
    if (this.scene === 'clear') return !this.res || this.t - this.res.born < CLEAR_INTRO;
    return !this.waitShown();
  }
}
