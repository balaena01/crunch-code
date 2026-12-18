// GUILD HALL's constants and small helpers (web/js/guild.js), in a file of their own so that the tabs can be split
// into files of their own without importing guild.js (Issue #8, stage G1b). Moved as they were, each one exported.
// guild.js and the tab files (guild-workflows.js, guild-heroes.js) import what they use; guild.js re-exports what it
// exported before.
import { toVar } from './theme.js';
import { t, hasKey } from './i18n.js';
import { rankOf, RANK_COLORS } from './radar.js';
import { ICON_NAMES, icEl, iconOf, emojiOf } from './icons.js';

export const API = '/api/orchestrator';
// harnesses whose CLI can draw pictures (the character studio's drawing AIs)
export const DRAWERS = new Set(['codex', 'grok', 'antigravity', 'gemini']);

// same rules as server/orchestrator/store.js + catalog.js, so problems show before SAVE
export const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const TYPE_ID = /^[a-z][a-z0-9-]{1,23}$/;
export const LIMIT_KEY = /^(\*|[a-z0-9][a-z0-9-]{0,31})$/;

// what each tab loads: req fails → friendly error; opt fails → the tab works with less
export const NEEDS = {
  heroes: { req: ['roster'], opt: ['catalog', 'policy', 'characters'] },
  characters: { req: ['characters'], opt: ['roster'] },
  equipments: { req: ['equipments'], opt: ['models'] },
  skills: { req: ['skills'] },
  profiles: { req: ['profiles'], opt: ['roster', 'catalog'] },
  policy: { req: ['policy'], opt: ['profiles', 'catalog', 'roster'] },
  types: { req: ['catalog'] },
  workflows: { req: ['workflows'], opt: ['catalog', 'profiles'] },
  settings: { req: ['config'], opt: ['profiles', 'roster', 'backstage', 'policy'] },
  kernel: { req: ['kernel'] },
};

export const STRATS = ['best', 'fixed', 'round-robin'];
export const KEEP = ['none', 'failed', 'all'];
export const AUTH = { 1: { roman: 'Ⅰ', color: '#ff8a3d' }, 2: { roman: 'Ⅱ', color: '#4fd8ff' }, 3: { roman: 'Ⅲ', color: '#4fffb0' } };
export const MEDALS = ['🥇', '🥈', '🥉'];
export const RANK_ORDER = ['S', 'A', 'B', 'C', 'D', '?'];

// built-in task types (the catalog sends these; this copy is the fallback and the demo data)
export const BUILTIN_TYPES = [
  { id: 'research', icon: '🔍', color: '#4fd8ff', writes: false, rank: 0 },
  { id: 'design', icon: '📐', color: '#b18cff', writes: false, rank: 1 },
  { id: 'implement', icon: '🔨', color: '#ffb347', writes: true, rank: 2 },
  { id: 'ui', icon: '🎨', color: '#ff4fa3', writes: true, rank: 2 },
  { id: 'refactor', icon: '🧹', color: '#4fffb0', writes: true, rank: 2 },
  { id: 'debug', icon: '🐛', color: '#ff6b6b', writes: true, rank: 2 },
  { id: 'test', icon: '🧪', color: '#7cf27c', writes: true, rank: 3 },
  { id: 'docs', icon: '📜', color: '#ffe14f', writes: true, rank: 3 },
  { id: 'review', icon: '👁', color: '#c0b8ff', writes: false, rank: 4 },
].map((x) => ({ ...x, builtin: true }));

export const CONFIG_DEFAULTS = {
  v: 1,
  authority: 2,
  maxParallel: 3,
  maxTasks: 6,
  maxAttempts: 2,
  providerLimits: { '*': 3 },
  taskTimeoutMs: null,
  plannerProfile: null,
  reviewerProfile: null,
  resolveConflicts: true,
  keepBranches: 'failed',
  formationAnimation: true,
  linkIgnoredDirs: ['node_modules'],
  workerCommitHooks: false,
  kernelMode: 'shadow',
  kernelLeaseMs: 600000,
  backstage: { model: 'auto', jobs: { prohibitions: 'same', bossLine: 'same', skills: 'same' } },
  swarm: { agents: 3, timeLimitMin: 60, taskLimit: 30, turnLimit: 0, stepsPerTurn: 80, leaseSec: 180, savepointDays: 7, savepointFiles: 20000, savepointMB: 500, savepointBigMB: 5 },
  lab: {
    taster: {
      enabled: false,
      chefModelRef: null,
      tasterModelRef: null,
      personaMode: 'default',
      hasPersonaText: false,
      personaTextLength: 0,
      hasPersonaFile: false,
      personaFileName: '',
      personaFileOk: false,
    },
  },
};
// the backstage model's jobs (server/backstage.js JOBS), one row each in SETTINGS
export const BACKSTAGE_JOBS = ['prohibitions', 'bossLine', 'skills'];

// ── small helpers ─────────────────────────────────────────────────────
export const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
export const fmtK = (n) => (n == null || !Number.isFinite(n) ? '—' : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(Math.round(n)));
export const pct = (r) => (r == null ? '—' : `${Math.round(r * 100)}%`);
export function fmtMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 90) return `${Math.round(s)}s`;
  const m = s / 60;
  return m < 90 ? `${m.toFixed(m < 10 ? 1 : 0)}m` : `${(m / 60).toFixed(1)}h`;
}
export const rankCls = (r) => (r === '?' ? 'u' : r);

// the bench: models the policy never picks by itself, "provider/id" or a whole "provider/*"
// (same rule as server/orchestrator/store.js). A player can still drag one into a slot.
export const BENCH_REF = /^[a-z0-9][a-z0-9-]{0,31}\/(\*|[^\s*]{1,200})$/;
export const BENCH_MAX = 100;
export const BENCH_COLOR = '#ff8a3d';
export const provOf = (ref) => String(ref || '').split('/')[0] || '?';
export const onBench = (bench, ref) => !!ref && Array.isArray(bench) && (bench.includes(ref) || bench.includes(`${provOf(ref)}/*`));
// flip one model; a whole-provider entry becomes the provider's other models one by one
export function benchToggle(bench, ref, siblings) {
  const wild = `${provOf(ref)}/*`;
  if (!onBench(bench, ref)) return [...bench, ref];
  const out = bench.filter((x) => x !== ref && x !== wild);
  if (bench.includes(wild)) for (const s of siblings) if (s !== ref && !out.includes(s)) out.push(s);
  return out;
}
// the whole provider on or off; its single entries go too, so the switch always means "all of them"
export function benchProvider(bench, prov, on) {
  const out = bench.filter((x) => provOf(x) !== prov);
  return on ? [...out, `${prov}/*`] : out;
}

// h('div.a.b', {props}, ...children); props may be skipped
export const PROPS = new Set(['value', 'checked', 'disabled', 'readOnly', 'title', 'placeholder', 'type', 'min', 'max', 'step', 'maxLength', 'rows', 'spellcheck', 'tabIndex', 'hidden', 'autocomplete']);
export function h(sel, props, ...kids) {
  if (props instanceof Node || typeof props === 'string' || typeof props === 'number' || Array.isArray(props)) {
    kids.unshift(props);
    props = null;
  }
  const [tag, ...cls] = sel.split('.');
  const e = document.createElement(tag || 'div');
  if (cls.length) e.className = cls.join(' ');
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (k === 'class') e.classList.add(...String(v).split(/\s+/).filter(Boolean));
      else if (k === 'style') {
        for (const [sk, sv] of Object.entries(v)) if (sv != null) sk.startsWith('--') ? e.style.setProperty(sk, toVar(String(sv))) : (e.style[sk] = sv);
      } else if (k === 'dataset') Object.assign(e.dataset, v);
      else if (PROPS.has(k)) e[k] = v;
      else e.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) e.append(kid instanceof Node ? kid : String(kid));
  return e;
}

export function select(opts, value, onChange, cls = 'gd-select', props = {}) {
  const s = h(`select.${cls}`, props);
  const opt = (o) => h('option', { value: String(o.value), disabled: !!o.disabled }, o.label);
  for (const o of opts) {
    if (o.group) s.append(h('optgroup', { label: o.group }, o.items.map(opt)));
    else s.append(opt(o));
  }
  s.value = value == null ? '' : String(value);
  if (onChange) s.addEventListener('change', () => onChange(s.value));
  return s;
}

export const sec = (title, help) => h('div.gd-sec', h('b', title), help ? h('small', help) : null);
export const row = (label, help, control, cls = '') => h(`div.gd-row${cls ? `.${cls}` : ''}`, h('div.gd-label', h('b', label), help ? h('small', help) : null), h('div.gd-ctl', control));
// icons are picked from our own set, never typed: a typed emoji would show up as an emoji
export function iconPicker(current, onPick, label, tick) {
  const cur = iconOf(current);
  const wrap = h('div.gd-emojis.gd-icons', { role: 'radiogroup', 'aria-label': label });
  for (const name of ICON_NAMES) {
    const b = h('button.gd-emoji', { type: 'button', role: 'radio', title: name, 'aria-label': name, 'aria-checked': name === cur ? 'true' : 'false', class: name === cur ? 'on' : null }, icEl(name));
    b.addEventListener('click', () => {
      for (const x of wrap.children) {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-checked', x === b ? 'true' : 'false');
      }
      onPick(emojiOf(name));
      if (tick) tick();
    });
    wrap.append(b);
  }
  return wrap;
}
export const field = (label, control, help, wide = false) => h(`div.gd-field${wide ? '.wide' : ''}`, h('span.gd-flabel', label), control, help ? h('small.gd-fhelp', help) : null);
export const iconBtn = (glyph, onClick, disabled = false, title = null) => h('button.gd-ib', { type: 'button', disabled, title, 'aria-label': title, on: { click: onClick } }, glyph);
export const rankBadge = (rank, size = 'md', title = null) => h(`span.gd-rank.${size}.rk-${rankCls(rank)}`, { style: { '--rk': RANK_COLORS[rank] || RANK_COLORS['?'] }, title }, rank);

export const typeLabel = (tp) => (tp && !tp.label && hasKey(`guild.type.${tp.id}`) ? t(`guild.type.${tp.id}`) : (tp && (tp.label || tp.id)) || '?');
export const bucketOf = (b) => {
  if (!b || !b.n) return { n: 0, ok: 0, rate: null, rank: '?', avgMs: null, avgTok: null, excused: (b && b.excused) || 0 };
  const r = rankOf(b.n, b.ok);
  return { ...b, rate: b.rate != null ? b.rate : r.rate, rank: b.rank || r.rank };
};
export const levelOf = (st) => (st && (st.level != null ? st.level : st.total && st.total.ok)) || 0;
export function totalOf(st) {
  if (st && st.total) return st.total;
  let n = 0;
  let ok = 0;
  for (const b of Object.values((st && st.byType) || {})) {
    n += (b && b.n) || 0;
    ok += (b && b.ok) || 0;
  }
  return { n, ok };
}
export function averages(st) {
  let ms = 0;
  let tok = 0;
  let nm = 0;
  let nt = 0;
  for (const b of Object.values((st && st.byType) || {})) {
    if (!b || !b.n) continue;
    if (b.avgMs != null) (ms += b.avgMs * b.n), (nm += b.n);
    if (b.avgTok != null) (tok += b.avgTok * b.n), (nt += b.n);
  }
  return { ms: nm ? ms / nm : null, tok: nt ? tok / nt : null };
}

// the last judged results across every type, oldest → newest. The engine keeps `last` per
// bucket (newest first: {t, ok, excused, score, judgedBy}); an older shape may send `recent`.
export function recentOf(st, max = 14) {
  if (!st) return null;
  if (Array.isArray(st.recent)) return st.recent.slice(-max).map((r) => ({ type: r.type, ok: r.ok != null ? !!r.ok : !!r.success, score: r.score, t: r.t || r.at, excused: !!r.excused }));
  const out = [];
  for (const [type, b] of Object.entries(st.byType || {})) for (const r of (b && b.last) || []) out.push({ type, ok: !!r.ok, score: r.score, t: r.t || 0, excused: !!r.excused, judgedBy: r.judgedBy });
  if (!out.length) return null;
  return out.sort((a, b) => b.t - a.t).slice(0, max).reverse();
}
