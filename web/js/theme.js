export const C = {
  bg: '#0e0a1c',
  panel: '#171030',
  ink: '#f6efff',
  dim: '#8f84b8',
  line: '#2c2156',
  pink: '#ff4fa3',
  lemon: '#ffe14f',
  mint: '#4fffb0',
  cyan: '#4fd8ff',
  grape: '#a37bff',
  orange: '#ff8a3d',
  red: '#ff4f5e',
};

export const FONT_DISPLAY = '"DotGothic16", "MS Gothic", monospace';
export const FONT_MONO = '"M PLUS 1 Code", "BIZ UDGothic", Consolas, monospace';

// The screen earns its colours with the combo (style.css, :root[data-tier]). A colour handed to the DOM
// goes through toVar(), so it becomes the token of the current colour stage instead of a fixed hex.
// The canvas keeps the hex values above.
const VAR_OF = {
  '#ff4fa3': 'var(--pink)', '#ffe14f': 'var(--lemon)', '#4fffb0': 'var(--mint)', '#7cf27c': 'var(--mint)',
  '#4fd8ff': 'var(--cyan)', '#4fa8ff': 'var(--cyan)', '#a37bff': 'var(--grape)', '#c9b8ff': 'var(--grape)', '#c0b8ff': 'var(--grape)',
  '#ff8a3d': 'var(--orange)', '#ff4f5e': 'var(--red)', '#ff3b5c': 'var(--red)', '#ff6b6b': 'var(--red)',
  '#ffb347': 'var(--gold)', '#ffc94f': 'var(--gold)', '#ffd23f': 'var(--gold)',
  '#f6efff': 'var(--ink)', '#ffffff': 'var(--ink)', '#fff': 'var(--ink)', '#8f84b8': 'var(--dim)', '#a9b1d6': 'var(--dim)', '#5a4f86': 'var(--dim)',
};
// A hex colour that is not in the table (a type's colour picked in GUILD, a new built-in) goes to the token
// whose hue is closest, so it follows the colour stage too instead of staying coloured on the mono screen.
const HUES = [
  [330, 'var(--pink)'], [355, 'var(--red)'], [25, 'var(--orange)'], [42, 'var(--gold)'], [55, 'var(--lemon)'],
  [150, 'var(--mint)'], [195, 'var(--cyan)'], [262, 'var(--grape)'],
];
function nearestVar(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  // grey: no hue to follow
  if (d < 0.12) return max > 0.7 ? 'var(--ink)' : 'var(--dim)';
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  let best = HUES[0];
  for (const x of HUES) if (Math.min(Math.abs(x[0] - h), 360 - Math.abs(x[0] - h)) < Math.min(Math.abs(best[0] - h), 360 - Math.abs(best[0] - h))) best = x;
  return best[1];
}
export const toVar = (c) => {
  if (typeof c !== 'string') return c;
  const k = c.toLowerCase();
  if (VAR_OF[k]) return VAR_OF[k];
  return /^#[0-9a-f]{6}$/.test(k) ? nearestVar(k) : c;
};

// Heat tiers follow the pachinko "激アツ" colour ladder: blue → green → red → gold → rainbow.
// The UI tier is the higher of the combo tier and the chain-multiplier tier, so the colour
// holds across lines while a chain is alive (a 確変-like hot state) and cools when it drains.
export const TIERS = [
  { at: 0, mult: 1, label: '', color: C.ink },
  { at: 10, mult: 1.5, label: 'NICE', color: '#4fa8ff' },
  { at: 25, mult: 3, label: 'GREAT', color: '#4fffb0' },
  { at: 50, mult: 6, label: 'AWESOME', color: '#ff3b5c' },
  { at: 100, mult: 12, label: 'DOPAMINE!!', color: '#ffd23f' },
  { at: 200, mult: 25, label: 'HYPERFOCUS', color: '#ff4fa3', rainbow: true },
  { at: 400, mult: 50, label: '∞ FLOW STATE', color: '#ffffff', rainbow: true },
];

export function tierIndex(combo) {
  let i = 0;
  for (let k = 0; k < TIERS.length; k++) if (combo >= TIERS[k].at) i = k;
  return i;
}

export function multTierIndex(mult) {
  let i = 0;
  for (let k = 0; k < TIERS.length; k++) if (mult >= TIERS[k].mult) i = k;
  return i;
}

// Rarity follows the genre's colour grammar: cool and muted at the bottom,
// warmer as it climbs, gold at the top, and rainbow for the mythic tier.
export const RARITY_COLORS = ['#a9b1d6', C.mint, C.cyan, C.grape, '#ffb347', C.pink];
export const RARITY_LABELS = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC'];

// Card looks an equipment brings for its tools ("github/create_issue" → { rarity, act }): they win over the
// guess from the name below. Registered from tool.call events and the equipment list (main.js).
const CARD_LOOKS = new Map();
const TIER_ICON = ['▤', '❐', '⌕', '✎', '⚡', '✦'];
export function registerCard(name, look) {
  if (!name || !look) return;
  const keep = {};
  if (Number.isInteger(look.rarity) && look.rarity >= 0 && look.rarity <= 5) keep.rarity = look.rarity;
  if (typeof look.act === 'string') keep.act = look.act;
  if (Object.keys(keep).length) CARD_LOOKS.set(String(name), keep);
}
export const cardLook = (name) => CARD_LOOKS.get(String(name)) || null;

export function rarityOf(name = '') {
  const make = (tier, icon) => ({ tier, label: RARITY_LABELS[tier], color: RARITY_COLORS[tier], icon });
  const look = CARD_LOOKS.get(String(name));
  if (look && look.rarity != null) return make(look.rarity, TIER_ICON[look.rarity]);
  // an equipment tool is guessed from its own name, not the equipment's
  const n = String(name).toLowerCase().replace(/^[a-z0-9-]+\//, '');
  if (/workflow|subagent|agent|team|task/.test(n)) return make(5, '✦');
  if (/bash|shell|exec|run|terminal|command/.test(n)) return make(4, '⚡');
  if (/write|edit|patch|apply|create|delete|move/.test(n)) return make(3, '✎');
  if (/grep|search|find|glob|web|fetch|query/.test(n)) return make(2, '⌕');
  if (/read|cat|view|open/.test(n)) return make(1, '❐');
  return make(0, '▤');
}

// rainbow for the mythic tier, flat colour otherwise
export function rarityColor(tier, t = 0) {
  return tier >= 5 ? `hsl(${(t * 140) % 360},100%,66%)` : RARITY_COLORS[Math.max(0, Math.min(4, tier))];
}

export function estimateTokens(text = '') {
  let ascii = 0;
  let other = 0;
  for (const ch of String(text)) {
    if (ch.charCodeAt(0) < 128) ascii++;
    else other++;
  }
  return ascii / 4 + other * 0.75;
}

export const fmt = (n) => Math.floor(n).toLocaleString('en-US');

export function fmtBig(n) {
  n = Math.floor(Number(n) || 0);
  if (!Number.isFinite(n)) return n < 0 ? '-∞' : '∞';
  if (n < 0) return `-${fmtBig(-n)}`; // a debt (the idle ARENA's games): the same short form with a minus
  if (n < 100000) return n.toLocaleString('en-US');
  // the names incremental games use, a step of 1,000 each: … Qi (10^18), Sx (10^21), Sp, Oc, No, Dc (10^33), Ud, Dd,
  // Td, Qad, Qid, Sxd, Spd, Ocd, Nod, Vg (10^63). Past Vg: 1.23e66 (no ever-longer "1234Vg")
  if (n >= 1e66) return n.toExponential(2).replace('e+', 'e');
  const units = ['K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx', 'Sp', 'Oc', 'No', 'Dc', 'Ud', 'Dd', 'Td', 'Qad', 'Qid', 'Sxd', 'Spd', 'Ocd', 'Nod', 'Vg'];
  let u = -1;
  let v = n;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u++;
  }
  // three figures; a value that rounds up to the next power of ten takes one decimal less (9.996 → 10.0, not 10.00),
  // and one that rounds to 1000 is the next name (999.9…Qi → 1.00Sx, not 1000Qi; 1e33 after its divisions → 1.00Dc)
  const three = (x) => {
    const d = x < 10 ? 2 : x < 100 ? 1 : 0;
    const s = x.toFixed(d);
    return d && Number(s) >= (d === 2 ? 10 : 100) ? x.toFixed(d - 1) : s;
  };
  let s = three(v);
  if (Number(s) >= 1000) {
    if (u === units.length - 1) return n.toExponential(2).replace('e+', 'e'); // no name past Vg
    v /= 1000;
    u++;
    s = three(v);
  }
  return `${s}${units[u]}`;
}

// a share of the Cr held (the idle ARENA's amount buttons, casino.js), cut down to its first two digits: 12,345 × 10%
// → 1,200; 987,654 × 25% → 240,000; below 100 it stays as it is; nothing held (or a debt) → 0
export function stakeOf(held, share) {
  const n = Math.floor((Number(held) || 0) * share);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n < 100) return n;
  let d = Math.floor(Math.log10(n));
  if (10 ** (d + 1) <= n) d += 1; // log10 a hair off at a power of ten
  else if (10 ** d > n) d -= 1;
  const step = 10 ** (d - 1);
  return Math.floor(n / step) * step;
}

// a multiplier without its ×: 12.34 below 100, 1,234 below 100,000, then fmtBig (123K, 1.23M). At most 7 characters
export function fmtMult(x) {
  x = Number(x) || 1;
  if (x < 100) return x.toFixed(2);
  if (x < 100000) return Math.floor(x).toLocaleString('en-US');
  return fmtBig(x);
}

// The short description of a tool call (its card, the quest log, the LOG row): the argument that says what
// it works on, in this order; else the first other text argument. A true / false / number alone is never it
// (Claude Code's Edit sends replace_all: false, which showed as "Edit false"). A long path keeps its end.
const LABEL_KEYS = ['file_path', 'path', 'notebook_path', 'command', 'pattern', 'url', 'query', 'name', 'title', 'description', 'prompt', 'skill'];
const PATH_KEYS = new Set(['file_path', 'path', 'notebook_path']);
const LABEL_MAX = 48;
export function argsLabel(args) {
  let obj = args;
  if (typeof args === 'string') {
    try {
      obj = JSON.parse(args);
    } catch {
      return args.slice(0, LABEL_MAX);
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return '';
  const text = (v) => (typeof v === 'string' && v.trim() && !/^(true|false)$/i.test(v.trim()) ? v.trim() : '');
  let key = LABEL_KEYS.find((k) => text(obj[k]));
  if (!key) key = Object.keys(obj).find((k) => text(obj[k]));
  if (!key) return '';
  const v = text(obj[key]).replace(/\s+/g, ' ');
  if (v.length <= LABEL_MAX) return v;
  return PATH_KEYS.has(key) ? `…${v.slice(-(LABEL_MAX - 1))}` : v.slice(0, LABEL_MAX);
}
