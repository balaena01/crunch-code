// The ARENA's constants and small drawing helpers (web/js/arena.js), in a file of their own so that the scenes can be
// split into files of their own (Issue #8). Moved as they were, each one exported. arena.js imports what it uses and
// re-exports the names other files import from it (scripts/simulate.js).
import { C, fmt, fmtBig } from './theme.js';
import { drawIcon, iconOf, iconParts, skillGlyph } from './icons.js';

// an icon slot on the canvas: our pixel icon when there is one, else the glyph as text.
// Placed by the current textAlign / textBaseline like fillText, sized from the font, snapped to 16 px steps.
export function glyph(g, s, x, y) {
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
export function glyphText(g, s, x, y) {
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

export const TAU = Math.PI * 2;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const ease = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

// Four narrow points. Stretch the horizontal pair for a slash or keep them short for a glint.
export function glint(g, x, y, rx, ry, color) {
  const d = Math.min(rx, ry) * 0.24;
  g.fillStyle = color;
  g.beginPath();
  g.moveTo(x - rx, y);
  g.lineTo(x - d, y - d);
  g.lineTo(x, y - ry);
  g.lineTo(x + d, y - d);
  g.lineTo(x + rx, y);
  g.lineTo(x + d, y + d);
  g.lineTo(x, y + ry);
  g.lineTo(x - d, y + d);
  g.closePath();
  g.fill();
}

// a lightning path from (x0, y0) to (x1, y1): n segments, each point pushed sideways by up to amp px
export const jagged = (x0, y0, x1, y1, n, amp) => {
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
export const back = (t) => {
  t = clamp(t, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
export const pick = (a) => a[Math.floor(Math.random() * a.length)];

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
  lab: { label: 'LAB · VERIFICATION CASCADE', color: C.cyan },
};

// EQUIP: the equipment's weight (its listing); the heavier the equipment, the thicker this wall
export const WALL_COLORS = { SYSTEM: C.grape, TOOLS: C.cyan, EQUIP: '#ff8c32', HISTORY: C.mint, CONTEXT: '#ffc94f', PROMPT: C.pink, RESULTS: C.orange };

// one boss per workflow phase; each member owns SHARE hit points of it
export const SHARE = 1000;
export const DISPLAY = 47; // internal HP units → the big numbers shown on screen

// hit weight → juice. Hit-stop scales with weight (light hits get none so rushes stay snappy).
export const WEIGHTS = {
  light: { stop: 0, shake: 2, knock: 60, flash: 0.35, flinch: 0.25, sparks: 6 },
  medium: { stop: 0.025, shake: 4, knock: 140, flash: 0.6, flinch: 0.5, sparks: 12 },
  heavy: { stop: 0.06, shake: 9, knock: 300, flash: 0.9, flinch: 1, sparks: 26, dizzy: 0.35 },
  ultra: { stop: 0.1, shake: 16, knock: 520, flash: 1, flinch: 1, sparks: 50, dizzy: 0.7, flashAll: 0.45 },
};
export const WEAPON_CYCLE = ['hammer', 'sword', 'lightning', 'missiles', 'fireball'];
// drawn with glyph()/glyphText(): 🔨 and ⚔ are our pixel icons, the others plain text symbols
export const WEAPON_ICON = { hammer: '🔨', sword: '⚔', lightning: 'ϟ', missiles: '➶', fireball: '✹' };
export const SPECIALS = [
  { at: 10, name: 'rain' },
  { at: 25, name: 'storm' },
  { at: 50, name: 'meteor' },
  { at: 100, name: 'omni' },
];
export const SPECIAL_INFO = {
  rain: { label: 'HAMMER RAIN!!', color: C.lemon },
  storm: { label: 'THUNDER STORM!!', color: C.grape },
  meteor: { label: 'METEOR STRIKE!!!', color: C.orange },
  omni: { label: 'OMNI-STRIKE!!!!', color: C.pink },
};
export const BOSSES = [
  { name: 'FOG OF UNKNOWN', color: C.grape },
  { name: 'TANGLE HYDRA', color: C.cyan },
  { name: 'BLANK PAGE GOLEM', color: C.orange },
  { name: 'SCOPE CREEP', color: C.pink },
  { name: 'FLAKY TEST WRAITH', color: C.mint },
];

export function makeCracks() {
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

export function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

// Cached 64x64 offscreen radial glow sprite per colour: replaces repeated per-frame createRadialGradient and
// expensive shadowBlur passes with a single drawImage blit. Falls back to radial gradient in headless Node.
const GLOW_SZ = 64;
const GLOW_KEEP = 64;
const glowCache = new Map();
export function drawGlow(g, x, y, r, color, alpha = 1) {
  if (!(r > 0.5) || !(alpha > 0.005)) return;
  if (typeof document === 'undefined') {
    const prev = g.globalAlpha;
    g.globalAlpha = prev * alpha;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, color);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
    g.globalAlpha = prev;
    return;
  }
  let c = glowCache.get(color);
  if (!c) {
    if (glowCache.size >= GLOW_KEEP) glowCache.clear();
    c = document.createElement('canvas');
    c.width = c.height = GLOW_SZ;
    const cg = c.getContext('2d');
    const half = GLOW_SZ / 2;
    const gr = cg.createRadialGradient(half, half, 0, half, half, half);
    gr.addColorStop(0, color);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    cg.fillStyle = gr;
    cg.fillRect(0, 0, GLOW_SZ, GLOW_SZ);
    glowCache.set(color, c);
  }
  const prev = g.globalAlpha;
  g.globalAlpha = prev * alpha;
  g.drawImage(c, x - r, y - r, r * 2, r * 2);
  g.globalAlpha = prev;
}

// the text cut to fit `max` px with "…" (the whole text when it fits): the longest start (at least one character)
// whose width with "…" is within max. The length is found by halving (about 11 measureText calls for 1,300
// characters, not one per character), and the answer is kept per font, width and text: the arena draws the same lines
// on every frame (the SKILL CAST's terminal shows a long command, a here-document commit, 60 times a second). A web
// font that finishes loading changes the widths, so the kept answers are dropped then.
const FIT_KEEP = 600;
const fitKept = new Map();
if (typeof document !== 'undefined' && document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', () => fitKept.clear());
export function fitText(g, text, max) {
  text = String(text);
  const key = `${g.font}\n${max}\n${text}`;
  const kept = fitKept.get(key);
  if (kept !== undefined) return kept;
  let out = text;
  if (g.measureText(text).width > max) {
    let lo = 1;
    let hi = text.length - 1;
    let n = 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (g.measureText(`${text.slice(0, mid)}…`).width <= max) {
        n = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    out = `${text.slice(0, n)}…`;
  }
  if (fitKept.size >= FIT_KEEP) fitKept.clear();
  fitKept.set(key, out);
  return out;
}

// ── party mode (orchestrator) vocabulary ──────────────────────────────
// A hero's colour says who runs it (provider); a monster's colour and shape say what kind of
// task it is (catalog type). One lane = one task, so every row reads as "who vs. what".
export const PROVIDERS = {
  'claude-code': { color: '#ff9a5c', glyph: '✻' }, // not ✳: that one is drawn as a colour emoji on a phone
  codex: { color: '#4fffb0', glyph: '◎' },
  grok: { color: '#f4f4f0', glyph: '✕' },
  gemini: { color: '#7aa8ff', glyph: '✦' },
  mock: { color: '#a37bff', glyph: '⚙' },
  openai: { color: '#4fd8ff', glyph: '◇' },
  deepseek: { color: '#5b8cff', glyph: '◆' },
  ollama: { color: '#e8e2ff', glyph: '▲' },
};
export const HERO_PALETTE = ['#4fd8ff', '#ff4fa3', '#ffe14f', '#4fffb0', '#a37bff', '#ff8a3d', '#7af0ff'];
export const hashOf = (s) => {
  let h = 7;
  for (const c of String(s || '')) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return h;
};
export const providerOfRef = (ref) => (ref ? String(ref).split('/')[0] : '');
// "🔨 t2 · Claude Code · Opus 5.5" → 'claude-code'; "🔍 t1 · MOCK AGENT" → 'mock'
export function providerOfLabel(label) {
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
export function heroName(label, ref) {
  const parts = String(label || '').split(' · ');
  let s = parts.length >= 2 ? parts[parts.length - 1] : '';
  if (!s && ref) s = String(ref).split('/').pop();
  s = String(s).replace(/\s*\([^)]*\)\s*/g, ' ').replace(/🪑/g, '').trim() || String(ref || '?').split('/').pop();
  return s.length > 14 ? `${s.slice(0, 13)}…` : s;
}
export const MONSTERS = {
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
export const MONSTER_SHAPES = ['wisp', 'golem', 'page', 'slime', 'tangle', 'bug', 'ghost', 'mimic', 'imp'];
export const monsterOf = (type) => MONSTERS[type] || { name: `${String(type || 'TASK').toUpperCase().slice(0, 10)} BEAST`, shape: MONSTER_SHAPES[hashOf(type) % MONSTER_SHAPES.length] };
// card art an equipment brings (/api/equipments/<id>/cards/x.png), loaded once
export const CARD_ART = new Map();
export function cardArt(url) {
  if (!/^\/api\/equipments\/[a-z0-9-]+\/cards\/[\w-]+\.png$/.test(url)) return null;
  if (!CARD_ART.has(url)) {
    const img = new Image();
    img.src = url;
    CARD_ART.set(url, img);
  }
  return CARD_ART.get(url);
}
export const BOSS_LOOK = {
  write_file: { name: 'FILE GOLEM', color: '#ff8a3d' },
  edit_file: { name: 'PATCH HYDRA', color: '#a37bff' },
  run_command: { name: 'SHELL DRAGON', color: '#ff3b5c' },
  merge_worktree: { name: 'MERGE TITAN', color: '#4fd8ff' },
};
export const TITAN_COLOR = '#4fd8ff';
export const STAGE_INFO = {
  plan: { label: 'PARTY · WAR ROOM', color: C.grape },
  deal: { label: 'PARTY · WAR ROOM', color: C.grape },
  gate: { label: 'PARTY · AWAITING ORDERS', color: C.lemon },
  field: { label: 'PARTY · RAID FIELD', color: C.pink },
  judge: { label: 'PARTY · JUDGEMENT', color: C.grape },
  merge: { label: 'PARTY · MERGE TITAN', color: TITAN_COLOR },
  finale: { label: 'PARTY · RAID CLEAR', color: C.lemon },
};
export const FINALE = {
  done: { title: 'RAID CLEAR!', color: C.lemon, level: 3 },
  partial: { title: 'PARTIAL CLEAR', color: C.orange, level: 2 },
  failed: { title: 'RAID FAILED', color: C.red, level: 0 },
  aborted: { title: 'RAID ABORTED', color: C.red, level: 0 },
  cancelled: { title: 'RAID CANCELLED', color: C.dim, level: 0 },
};
// localized words on the canvas (t()) use the body face; the display face is for game words
export const FONT_BODY = '"Zen Kaku Gothic New", system-ui, sans-serif';
export const RUNE_GLYPHS = ['✦', '✧', '◇', '◆', '△', '▽', '○', '◎', '☆', '✶', '⋄', '◈'];
// width of a string in "ASCII cells" (CJK glyphs take about two)
export const textUnits = (s) => {
  let n = 0;
  for (const c of String(s)) n += c.codePointAt(0) > 0x2e80 ? 1.85 : 1;
  return n;
};
export const numId = (id) => Number(String(id).replace(/\D+/g, '')) || 0;
// waiting for the AI: after WAIT_AFTER seconds without an event the scene says so (a counter, motion, a tick
// every WAIT_BEAT seconds). A tool that runs long ticks every LONG_PULSE seconds and grows a GRAND CAST.
export const WAIT_AFTER = 3;
export const WAIT_BEAT = 2;
export const LONG_PULSE = 2.5;
// Base rate for IDLE, settled RESULT and WAITING. Arena.targetStep lowers it further for long waits
// on a phone or at reduced detail. Timers, sounds and scene changes keep their own update cadence.
export const CALM_FPS = 10;
export const CALM_STEP = 1 / CALM_FPS - 0.004; // a little under, so 6 frames at 60 Hz count even with timer jitter
export const CLEAR_INTRO = 3.6; // seconds: the RESULT rows slide in, SCORE and Cr count up, the coin sounds play
// the idle arena's Cr games (drawCasino): how long the dealer's move lasts, and the colour of DOUBLE UP's wins in a row
// (TAP RUSH's colours: none, blue, green, red, gold, then the rainbow from 9 wins)
export const CASINO_POSE = 2.4;
export const CASINO_COLORS = ['#c8d0dc', '#4fa8ff', '#4fffb0', '#ff3b5c', '#ffd23f'];
export const casinoColor = (heat, t) => (heat >= 9 ? `hsl(${Math.round((t * 160) % 360)}, 100%, 64%)` : CASINO_COLORS[heat ? Math.ceil(heat / 2) : 0]);
// the RESULT's SCORE factors, and how many are shown `age` seconds in (one every 0.3 s from 0.8 s). A queued turn
// (resumed) counts only the BATTLE it gained: "+0.84"
export const scoreParts = (S) => {
  const parts = [fmt(S.power), `× ${S.mult.toFixed(2)}`, `× ${S.resumed ? '+' : ''}${S.battle.toFixed(2)}`, `× ${S.rank}${S.rankMult}`];
  if (S.streakMult > 1) parts.push(`× STREAK ${S.streakMult.toFixed(1)}`);
  return parts;
};
export const factorsShown = (n, age) => Math.max(0, Math.min(n, Math.floor((age - 0.8) / 0.3) + 1));

// TAP RUSH: every tap on the arena pays Cr, in every scene. Taps less than RUSH_WINDOW s apart count up; at each
// step the Cr of every tap is multiplied and the hit gets heavier (hit-stop, a shake that knocks the screen back
// from the finger, an impact flash, more coins, a bigger number, a fuller sound). Each step is announced with
// celebrate() at its own level (1 … 5), like a slot machine's bigger wins. (The Guitar Hero multiplier steps up
// every 10 notes; here the steps come sooner, then spread out.)
export const RUSH_WINDOW = 1.0;
export const RUSH = [
  { at: 0, mult: 1, name: '' },
  { at: 8, mult: 1.5, name: 'RUSH' },
  { at: 20, mult: 2, name: 'BARRAGE' },
  { at: 40, mult: 3, name: 'FEVER' },
  { at: 70, mult: 4, name: 'OVERDRIVE' },
  { at: 110, mult: 6, name: 'GOD HAND' },
];
export const stepOf = (table, n) => {
  let s = 0;
  for (let i = 1; i < table.length; i++) if (n >= table[i].at) s = i;
  return s;
};
export const rushStage = (n) => stepOf(RUSH, n);
// the heat colours (blue → green → red → gold → rainbow), one per step
export const STEP_COLORS = [C.ink, C.cyan, C.mint, C.red, '#ffd23f'];
export const stepColor = (s, t) => (s >= 5 ? `hsl(${Math.round((t * 240) % 360)},100%,66%)` : STEP_COLORS[Math.max(0, s)]);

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
export const GRAND = [4, 10, 20, 35, 55, 85, 130, 200];
export const grandAt = (i) => (i < GRAND.length ? GRAND[i] : GRAND[GRAND.length - 1] + (i - GRAND.length + 1) * 90);
export const grandStage = (sec) => {
  let s = 0;
  while (sec >= grandAt(s)) s++;
  return s;
};
export const GRAND_NAMES = ['', 'MANA SURGE', 'TWIN CIRCLE', 'PILLARS OF LIGHT', 'GRAND CIRCLE', 'ARCANE STORM', 'SKYFALL RUNES', 'ASTRAL GATE', 'ETERNAL CHANT'];
export const grandName = (s) => (s < GRAND_NAMES.length ? GRAND_NAMES[s] : `${GRAND_NAMES[GRAND_NAMES.length - 1]} ×${s - GRAND_NAMES.length + 2}`);
export const grandBonus = (stage, dividend = 1) => (stage > 0 ? Math.ceil(6 * Math.pow(stage, 1.6) * dividend) : 0);
// 9 → "9s", 75 → "1:15"
export const fmtSecs = (s) => {
  s = Math.max(0, Math.floor(s));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(Math.round(n || 0)));
