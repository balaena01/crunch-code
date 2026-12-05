// GUILD HALL: the orchestrator's guild. Who your heroes (models and profiles) are, how good they
// are at each task type, and the rules that decide who joins a raid.
//   HEROES      ability stats: a radar of success rate per task type, rank letters, Lv, reset
//   CHARACTERS  the characters (くじら and your own), who can draw, the mascot, "+ new character"
//   PROFILES    named workers: model, effort, permission ceiling, role prompt; the default ★
//   POLICY      who gets which task type: strategy, preferred heroes, exploration
//   TASK TYPES  built-in types (read-only) and your own types
//   WORKFLOWS   reusable raid plans: phases → tasks, in a form or as raw JSON
//   SETTINGS    the orchestrator config: authority, limits, timeouts, merge
// Every editor keeps a draft until it is saved, so switching tabs or closing loses nothing.
// Text inputs never rebuild the page (focus stays put); buttons and selects may.
// open(tab, { demo: true }) shows built-in sample data and makes no API calls (screenshots).

import { toVar } from './theme.js';
import { windowName as usageWindow, fmtWhen as usageWhen } from './usage.js';
import { api } from './api.js';
import { t, hasKey } from './i18n.js';
import { radarSVG, rankOf, RANK_COLORS } from './radar.js';
import { PERMS } from './permission.js';
import { ICON_NAMES, icEl, iconOf, emojiOf, equipGlyph } from './icons.js';
import { faceCanvas, castFor } from './faces.js';
import { renderEquipTab } from './equipments.js';
import { renderSkillsTab, skillsDemo, skillsUrl } from './skills.js';
import { renderKernelTab } from './relics.js';

const API = '/api/orchestrator';
// harnesses whose CLI can draw pictures (the character studio's drawing AIs)
const DRAWERS = new Set(['codex', 'grok', 'antigravity', 'gemini']);

// same rules as server/orchestrator/store.js + catalog.js, so problems show before SAVE
const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const WORKFLOW_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KEY_ID = /^[a-z0-9][a-z0-9_-]{0,15}$/;
const TYPE_ID = /^[a-z][a-z0-9-]{1,23}$/;
const LIMIT_KEY = /^(\*|[a-z0-9][a-z0-9-]{0,31})$/;

const TABS = [
  { id: 'heroes', icon: '🛡', color: '#ffe14f' },
  { id: 'characters', icon: '🎨', color: '#7af0ff' },
  { id: 'equipments', icon: '🎒', color: '#ff8c32' },
  { id: 'skills', icon: '🃏', color: '#ffe14f' },
  { id: 'profiles', icon: '🗡', color: '#ff4fa3' },
  { id: 'policy', icon: '⚖', color: '#4fd8ff' },
  { id: 'types', icon: '🔨', color: '#ff8a3d' },
  { id: 'workflows', icon: '🗺', color: '#4fffb0' },
  { id: 'settings', icon: '⚙', color: '#a37bff' },
  { id: 'kernel', icon: '🔒', color: '#4fffb0' },
];

// what each tab loads: req fails → friendly error; opt fails → the tab works with less
const NEEDS = {
  heroes: { req: ['roster'], opt: ['catalog', 'policy', 'characters'] },
  characters: { req: ['characters'], opt: ['roster'] },
  equipments: { req: ['equipments'], opt: ['models'] },
  skills: { req: ['skills'] },
  profiles: { req: ['profiles'], opt: ['roster', 'catalog'] },
  policy: { req: ['policy'], opt: ['profiles', 'catalog', 'roster'] },
  types: { req: ['catalog'] },
  workflows: { req: ['workflows'], opt: ['catalog', 'profiles'] },
  settings: { req: ['config'], opt: ['profiles', 'roster', 'backstage'] },
  kernel: { req: ['kernel'] },
};

const STRATS = ['best', 'fixed', 'round-robin'];
const KEEP = ['none', 'failed', 'all'];
const AUTH = { 1: { roman: 'Ⅰ', color: '#ff8a3d' }, 2: { roman: 'Ⅱ', color: '#4fd8ff' }, 3: { roman: 'Ⅲ', color: '#4fffb0' } };
const PHASE_COLORS = ['#4fd8ff', '#ffb347', '#4fffb0', '#ff4fa3', '#a37bff', '#ffe14f', '#ff8a3d', '#7cf27c'];
const MEDALS = ['🥇', '🥈', '🥉'];
const RANK_ORDER = ['S', 'A', 'B', 'C', 'D', '?'];

// built-in task types (the catalog sends these; this copy is the fallback and the demo data)
const BUILTIN_TYPES = [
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

const CONFIG_DEFAULTS = {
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
  linkIgnoredDirs: [],
  workerCommitHooks: false,
  kernelMode: 'shadow',
  kernelLeaseMs: 600000,
  backstage: { model: 'auto', jobs: { prohibitions: 'same', bossLine: 'same', skills: 'same' } },
  swarm: { agents: 3, timeLimitMin: 60, taskLimit: 30, turnLimit: 0, stepsPerTurn: 40, leaseSec: 180, savepointDays: 7, savepointFiles: 20000, savepointMB: 500, savepointBigMB: 5 },
};
// the backstage model's jobs (server/backstage.js JOBS), one row each in SETTINGS
const BACKSTAGE_JOBS = ['prohibitions', 'bossLine', 'skills'];

// ── small helpers ─────────────────────────────────────────────────────
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtK = (n) => (n == null || !Number.isFinite(n) ? '—' : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(Math.round(n)));
const pct = (r) => (r == null ? '—' : `${Math.round(r * 100)}%`);
function fmtMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 90) return `${Math.round(s)}s`;
  const m = s / 60;
  return m < 90 ? `${m.toFixed(m < 10 ? 1 : 0)}m` : `${(m / 60).toFixed(1)}h`;
}
const rankCls = (r) => (r === '?' ? 'u' : r);

// the bench: models the policy never picks by itself, "provider/id" or a whole "provider/*"
// (same rule as server/orchestrator/store.js). A player can still drag one into a slot.
const BENCH_REF = /^[a-z0-9][a-z0-9-]{0,31}\/(\*|[^\s*]{1,200})$/;
const BENCH_MAX = 100;
const BENCH_COLOR = '#ff8a3d';
const provOf = (ref) => String(ref || '').split('/')[0] || '?';
const onBench = (bench, ref) => !!ref && Array.isArray(bench) && (bench.includes(ref) || bench.includes(`${provOf(ref)}/*`));
// flip one model; a whole-provider entry becomes the provider's other models one by one
function benchToggle(bench, ref, siblings) {
  const wild = `${provOf(ref)}/*`;
  if (!onBench(bench, ref)) return [...bench, ref];
  const out = bench.filter((x) => x !== ref && x !== wild);
  if (bench.includes(wild)) for (const s of siblings) if (s !== ref && !out.includes(s)) out.push(s);
  return out;
}
// the whole provider on or off; its single entries go too, so the switch always means "all of them"
function benchProvider(bench, prov, on) {
  const out = bench.filter((x) => provOf(x) !== prov);
  return on ? [...out, `${prov}/*`] : out;
}

// h('div.a.b', {props}, ...children); props may be skipped
const PROPS = new Set(['value', 'checked', 'disabled', 'readOnly', 'title', 'placeholder', 'type', 'min', 'max', 'step', 'maxLength', 'rows', 'spellcheck', 'tabIndex', 'hidden', 'autocomplete']);
function h(sel, props, ...kids) {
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

function select(opts, value, onChange, cls = 'gd-select', props = {}) {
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

const sec = (title, help) => h('div.gd-sec', h('b', title), help ? h('small', help) : null);
const row = (label, help, control, cls = '') => h(`div.gd-row${cls ? `.${cls}` : ''}`, h('div.gd-label', h('b', label), help ? h('small', help) : null), h('div.gd-ctl', control));
// icons are picked from our own set, never typed: a typed emoji would show up as an emoji
function iconPicker(current, onPick, label, tick) {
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
const field = (label, control, help, wide = false) => h(`div.gd-field${wide ? '.wide' : ''}`, h('span.gd-flabel', label), control, help ? h('small.gd-fhelp', help) : null);
const iconBtn = (glyph, onClick, disabled = false, title = null) => h('button.gd-ib', { type: 'button', disabled, title, 'aria-label': title, on: { click: onClick } }, glyph);
const rankBadge = (rank, size = 'md', title = null) => h(`span.gd-rank.${size}.rk-${rankCls(rank)}`, { style: { '--rk': RANK_COLORS[rank] || RANK_COLORS['?'] }, title }, rank);

const typeLabel = (tp) => (tp && !tp.label && hasKey(`guild.type.${tp.id}`) ? t(`guild.type.${tp.id}`) : (tp && (tp.label || tp.id)) || '?');
const bucketOf = (b) => {
  if (!b || !b.n) return { n: 0, ok: 0, rate: null, rank: '?', avgMs: null, avgTok: null, excused: (b && b.excused) || 0 };
  const r = rankOf(b.n, b.ok);
  return { ...b, rate: b.rate != null ? b.rate : r.rate, rank: b.rank || r.rank };
};
const levelOf = (st) => (st && (st.level != null ? st.level : st.total && st.total.ok)) || 0;
function totalOf(st) {
  if (st && st.total) return st.total;
  let n = 0;
  let ok = 0;
  for (const b of Object.values((st && st.byType) || {})) {
    n += (b && b.n) || 0;
    ok += (b && b.ok) || 0;
  }
  return { n, ok };
}
function averages(st) {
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
function recentOf(st, max = 14) {
  if (!st) return null;
  if (Array.isArray(st.recent)) return st.recent.slice(-max).map((r) => ({ type: r.type, ok: r.ok != null ? !!r.ok : !!r.success, score: r.score, t: r.t || r.at, excused: !!r.excused }));
  const out = [];
  for (const [type, b] of Object.entries(st.byType || {})) for (const r of (b && b.last) || []) out.push({ type, ok: !!r.ok, score: r.score, t: r.t || 0, excused: !!r.excused, judgedBy: r.judgedBy });
  if (!out.length) return null;
  return out.sort((a, b) => b.t - a.t).slice(0, max).reverse();
}

const stripWf = (w) => {
  const c = clone(w) || {};
  delete c.source;
  delete c.readOnly;
  delete c.file;
  return c;
};
const isFormable = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.phases) && v.phases.every((ph) => ph && typeof ph === 'object' && Array.isArray(ph.tasks) && ph.tasks.every((tk) => tk && typeof tk === 'object'));
const allTasks = (wf) => (wf && Array.isArray(wf.phases) ? wf.phases.flatMap((ph) => (ph && Array.isArray(ph.tasks) ? ph.tasks : [])) : []);
const countOf = (tk) => (Number.isInteger(tk && tk.count) ? tk.count : 1);
const move = (list, i, dir) => {
  const j = i + dir;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
};

// workflow check: errors block SAVE, warnings are only shown
function checkWorkflow(wf, { typeIds, profileIds, idProblem }) {
  const errors = [];
  const warnings = [];
  if (!wf || typeof wf !== 'object' || Array.isArray(wf)) return { errors: [t('guild.wf.err.shape')], warnings };
  const idp = idProblem && idProblem(wf.id);
  if (idp) errors.push(idp);
  if (!String(wf.title || '').trim()) errors.push(t('guild.wf.err.title'));
  if (!Array.isArray(wf.phases) || !wf.phases.length) return { errors: [...errors, t('guild.wf.err.phases')], warnings };
  if (wf.phases.length > 8) errors.push(t('guild.wf.err.phasesMax'));
  const keys = new Map(); // key → phase index
  const phaseIds = new Set();
  let total = 0;
  wf.phases.forEach((ph, pi) => {
    if (!ph || typeof ph !== 'object') return errors.push(t('guild.wf.err.phaseShape', { n: pi + 1 }));
    const pname = ph.title || ph.id || `#${pi + 1}`;
    if (!KEY_ID.test(String(ph.id || ''))) errors.push(t('guild.wf.err.phaseId', { phase: pname }));
    else if (phaseIds.has(ph.id)) errors.push(t('guild.wf.err.phaseDup', { id: ph.id }));
    phaseIds.add(ph.id);
    if (!Array.isArray(ph.tasks) || !ph.tasks.length) return errors.push(t('guild.wf.err.noTasks', { phase: pname }));
    if (ph.tasks.length > 8) errors.push(t('guild.wf.err.tasksMax', { phase: pname }));
    ph.tasks.forEach((tk, ti) => {
      if (!tk || typeof tk !== 'object') return errors.push(t('guild.wf.err.taskShape', { phase: pname, n: ti + 1 }));
      const key = String(tk.key || '');
      if (!KEY_ID.test(key)) errors.push(t('guild.wf.err.key', { phase: pname, n: ti + 1 }));
      else if (keys.has(key)) errors.push(t('guild.wf.err.keyDup', { key }));
      else keys.set(key, pi);
      if (!typeIds.has(tk.type)) errors.push(t('guild.wf.err.type', { key: key || '?', type: tk.type == null ? '—' : String(tk.type) }));
      if (tk.count != null && !(Number.isInteger(tk.count) && tk.count >= 1 && tk.count <= 4)) errors.push(t('guild.wf.err.count', { key: key || '?' }));
      total += Number.isInteger(tk.count) ? tk.count : 1;
      if (tk.profile != null && tk.profile !== '' && !PROFILE_ID.test(String(tk.profile))) errors.push(t('guild.wf.err.profile', { key: key || '?' }));
      else if (tk.profile && profileIds && !profileIds.has(tk.profile)) warnings.push(t('guild.wf.warn.profile', { key: key || '?', profile: tk.profile }));
      if (tk.spec != null && typeof tk.spec !== 'string') errors.push(t('guild.wf.err.spec', { key: key || '?' }));
      if (tk.dependsOn != null && !Array.isArray(tk.dependsOn)) errors.push(t('guild.wf.err.depsShape', { key: key || '?' }));
    });
  });
  if (total > 12) errors.push(t('guild.wf.err.total', { n: total }));
  // dependencies: known keys, never itself, no loops (empty dependsOn = the whole previous phase)
  const deps = new Map();
  wf.phases.forEach((ph, pi) => {
    for (const tk of (ph && Array.isArray(ph.tasks) ? ph.tasks : []).filter((x) => x && x.key)) {
      let list = [];
      if (Array.isArray(tk.dependsOn)) {
        for (const dk of tk.dependsOn) {
          if (dk === tk.key) errors.push(t('guild.wf.err.depSelf', { key: tk.key }));
          else if (!keys.has(dk)) errors.push(t('guild.wf.err.dep', { key: tk.key, dep: String(dk) }));
          else {
            list.push(dk);
            if (keys.get(dk) > pi) warnings.push(t('guild.wf.warn.depLater', { key: tk.key, dep: dk }));
          }
        }
      } else if (pi > 0) list = allTasks({ phases: [wf.phases[pi - 1]] }).map((x) => x.key).filter(Boolean);
      deps.set(tk.key, list);
    }
  });
  const state = new Map();
  let loop = null;
  const visit = (k, path) => {
    if (loop || state.get(k) === 2) return;
    if (state.get(k) === 1) {
      loop = [...path.slice(path.indexOf(k)), k];
      return;
    }
    state.set(k, 1);
    for (const d of deps.get(k) || []) visit(d, [...path, k]);
    state.set(k, 2);
  };
  for (const k of deps.keys()) visit(k, []);
  if (loop) errors.push(t('guild.wf.err.loop', { path: loop.join(' → ') }));
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] };
}

// ── demo fixtures (no API calls) ──────────────────────────────────────
function demoData() {
  const now = Date.now();
  const B = (n, ok, ms, tok, okList = '') => {
    const r = rankOf(n, ok);
    const last = [...okList].map((c, i) => ({ t: now - (i + 1) * 3.6e6 - n * 1e5, ok: c === '1', excused: false, score: c === '1' ? 0.8 + (i % 3) * 0.06 : 0.3, judgedBy: 'model' }));
    return { n, ok, excused: 0, rate: r.rate, rank: r.rank, avgMs: ms, avgTok: tok, last };
  };
  const S = (byType) => {
    let n = 0;
    let ok = 0;
    for (const b of Object.values(byType)) (n += b.n), (ok += b.ok);
    return { level: ok, total: { n, ok }, byType };
  };
  const types = BUILTIN_TYPES.map((x) => ({ ...x, role: t(`guild.type.role.${x.id}`) })).concat([{ id: 'perf', label: t('guild.demo.type.perf'), icon: '⚡', color: '#ffd23f', writes: true, rank: 2, builtin: false, role: t('guild.demo.type.perfRole') }]);
  const models = [
    { modelRef: 'claude-code/opus', label: 'Opus 5.5', providerLabel: 'Claude Code', harness: true, ready: true, reason: '', efforts: ['low', 'medium', 'high'], vision: true, stats: S({ research: B(6, 5, 38000, 9800, '111'), design: B(5, 5, 61000, 14200, '11'), implement: B(12, 10, 84000, 22100, '11011'), ui: B(3, 2, 90000, 25000, '10'), debug: B(4, 3, 72000, 18000, '101'), test: B(2, 2, 40000, 9100, '1'), review: B(9, 9, 30000, 8200, '1111') }) },
    { modelRef: 'claude-code/sonnet', label: 'Sonnet 5', providerLabel: 'Claude Code', harness: true, ready: true, reason: '', efforts: ['low', 'medium', 'high'], vision: true, stats: S({ research: B(4, 3, 30000, 7600, '101'), implement: B(9, 6, 66000, 17400, '1101'), ui: B(5, 4, 70000, 19900, '111'), refactor: B(3, 2, 52000, 12800, '10'), test: B(4, 3, 36000, 8800, '11'), docs: B(3, 3, 24000, 6100, '11'), review: B(3, 2, 26000, 7000, '01') }) },
    { modelRef: 'codex/gpt-5-codex', label: 'GPT-5 Codex', providerLabel: 'Codex', harness: true, ready: true, reason: '', efforts: ['low', 'medium', 'high'], vision: false, stats: S({ implement: B(10, 8, 71000, 20500, '1110'), refactor: B(6, 5, 64000, 16400, '111'), debug: B(5, 3, 80000, 21000, '0110'), test: B(4, 3, 42000, 9900, '11') }) },
    { modelRef: 'deepseek/deepseek-chat', label: 'DeepSeek V3', providerLabel: 'DeepSeek', harness: false, ready: true, reason: '', efforts: null, vision: false, stats: S({ research: B(4, 2, 21000, 6400, '01'), docs: B(3, 2, 18000, 5200, '10'), implement: B(3, 1, 47000, 13800, '001') }) },
    { modelRef: 'claude-code/haiku', label: 'Haiku 4.5', providerLabel: 'Claude Code', harness: true, ready: true, reason: '', efforts: null, vision: true, stats: S({}) },
    { modelRef: 'mock/mock-agent', label: 'Mock Agent', providerLabel: 'Mock', harness: false, ready: true, reason: '', efforts: null, vision: false, stats: S({ implement: B(8, 4, 3000, 900, '0101'), test: B(5, 2, 2000, 700, '010'), research: B(3, 2, 1500, 500, '11') }) },
    { modelRef: 'openrouter/qwen3-coder', label: 'Qwen3 Coder', providerLabel: 'OpenRouter', harness: false, ready: false, reason: t('guild.demo.noKey'), efforts: null, vision: false, stats: S({ implement: B(2, 1, 58000, 16000, '10') }) },
  ];
  const profiles = [
    { id: 'default', name: t('guild.demo.prof.default'), icon: '🗡', modelRef: null, effort: null, permission: 'inherit', rolePrompt: '', goodAt: [], maxSteps: null, timeoutMs: null, tools: true },
    { id: 'opus-reviewer', name: t('guild.demo.prof.reviewer'), icon: '👁', modelRef: 'claude-code/opus', effort: 'high', permission: 'read', rolePrompt: t('guild.demo.prof.reviewerRole'), goodAt: ['review', 'design'], maxSteps: null, timeoutMs: null, tools: true },
    { id: 'codex-coder', name: t('guild.demo.prof.coder'), icon: '🔨', modelRef: 'codex/gpt-5-codex', effort: 'medium', permission: 'edit', rolePrompt: t('guild.demo.prof.coderRole'), goodAt: ['implement', 'refactor', 'debug'], maxSteps: 40, timeoutMs: 900000, tools: true },
    { id: 'scout', name: t('guild.demo.prof.scout'), icon: '🏹', modelRef: 'claude-code/haiku', effort: null, permission: 'read', rolePrompt: '', goodAt: ['research', 'docs'], maxSteps: 20, timeoutMs: null, tools: true },
  ];
  const pstats = {
    default: S({ research: B(3, 2, 30000, 7000, '11'), implement: B(6, 4, 70000, 18000, '101'), test: B(2, 1, 40000, 9000, '0') }),
    'opus-reviewer': S({ review: B(8, 8, 29000, 8000, '1111'), design: B(3, 3, 60000, 14000, '11') }),
    'codex-coder': S({ implement: B(9, 7, 69000, 19800, '1101'), refactor: B(4, 4, 61000, 15800, '11'), debug: B(3, 2, 79000, 20000, '10') }),
    scout: S({}),
  };
  const workflows = [
    {
      v: 1, id: 'feature-basic', title: t('guild.demo.wf.feature'), description: t('guild.demo.wf.featureDesc'), source: 'global', readOnly: false,
      phases: [
        { id: 'scout', title: 'SCOUT', tasks: [{ key: 'r', type: 'research', count: 1, spec: t('guild.demo.wf.scoutSpec') }] },
        { id: 'build', title: 'BUILD', tasks: [{ key: 'i', type: 'implement', count: 2, profile: 'codex-coder', spec: null }] },
        { id: 'verify', title: 'VERIFY', tasks: [{ key: 't', type: 'test', count: 1, spec: null }, { key: 'v', type: 'review', count: 1, spec: null, dependsOn: ['i', 't'] }] },
      ],
    },
    {
      v: 1, id: 'bugfix', title: t('guild.demo.wf.bugfix'), description: t('guild.demo.wf.bugfixDesc'), source: 'global', readOnly: false,
      phases: [
        { id: 'find', title: 'FIND', tasks: [{ key: 'd', type: 'debug', count: 1, spec: null }] },
        { id: 'prove', title: 'PROVE', tasks: [{ key: 't', type: 'test', count: 1, spec: null }, { key: 'v', type: 'review', count: 1, spec: null, profile: 'opus-reviewer', dependsOn: ['d'] }] },
      ],
    },
    {
      v: 1, id: 'project:release-check', title: t('guild.demo.wf.release'), description: t('guild.demo.wf.releaseDesc'), source: 'project', readOnly: true,
      phases: [
        { id: 'check', title: 'CHECK', tasks: [{ key: 't', type: 'test', count: 1, spec: null }, { key: 'd', type: 'docs', count: 1, spec: null }] },
        { id: 'sign', title: 'SIGN OFF', tasks: [{ key: 'v', type: 'review', count: 1, spec: null, profile: 'opus-reviewer' }] },
      ],
    },
  ];
  return {
    roster: { models, profiles: profiles.map((p) => ({ ...p, stats: pstats[p.id] })), types, defaultWorker: 'default' },
    profiles: { defaultWorker: 'default', profiles },
    policy: { v: 1, pool: 'all-ready', explore: 0.25, maxExplorePerRun: 1, exploreWrites: true, bench: ['claude-code/opus', 'mock/*'], rules: { '*': { prefer: [], strategy: 'best', allowOthers: true }, review: { prefer: ['opus-reviewer'], strategy: 'fixed', allowOthers: true }, implement: { prefer: ['codex-coder', 'default'], strategy: 'best', allowOthers: true }, test: { prefer: ['codex-coder', 'scout'], strategy: 'round-robin', allowOthers: false } } },
    catalog: { types },
    workflows: { workflows },
    config: { v: 1, authority: 2, maxParallel: 3, maxTasks: 6, maxAttempts: 2, providerLimits: { 'claude-code': 2, codex: 2, grok: 2, gemini: 2, mock: 6, '*': 3 }, taskTimeoutMs: null, plannerProfile: null, reviewerProfile: 'opus-reviewer', resolveConflicts: true, keepBranches: 'failed', formationAnimation: true, linkIgnoredDirs: ['node_modules'], workerCommitHooks: false },
    skills: skillsDemo(),
    stats: null,
  };
}

// ── the modal ─────────────────────────────────────────────────────────
export class Guild {
  constructor(root, { sfx, toast, onChanged, getSession, openSession, getMascot, setMascot, getCast, setCast, equipStore, onUseWorkflow } = {}) {
    // GUILD → WORKFLOWS: "Start a PARTY with this workflow" (main.js turns the session's lever on with it)
    this.onUseWorkflow = onUseWorkflow || null;
    this.equipStore = equipStore; // the installed equipment (equipments.js), shared with the 🎒 chip
    this.root = root;
    this.sfx = sfx || null;
    this.toast = toast || (() => {});
    this.onChanged = onChanged || (() => {});
    this.getSession = getSession || (() => null);
    this.openSession = openSession || (() => {});
    this.getMascot = getMascot || (() => 'kujira');
    this.setMascot = setMascot || (() => {});
    // who plays whom in the arena: { "<model ref>" | "<provider>": characterId }
    this.getCast = getCast || (() => ({}));
    this.setCast = setCast || (() => {});
    this.tab = 'heroes';
    this.demo = false;
    this.cache = {};
    this.stale = new Set();
    this.drafts = {};
    this.status = {};
    this.gen = 0;
    this.footRefs = null;
    this.newProfiles = new WeakSet();
    this.newTypes = new WeakSet();
    this.ui = { sort: 'level', sortType: null, detail: null, profIdx: 0, wfSel: null, wfMode: {}, wfJson: {}, newSeq: 0, openOld: new Set(), wfObjective: null, wfPreview: {} };

    this.sub = h('span.gd-sub');
    this.demoTag = h('span.gd-demo', { hidden: true }, t('guild.demoTag'));
    this.tabs = h('nav.gd-tabs', { role: 'tablist' });
    this.body = h('div.gd-body');
    this.foot = h('div.gd-foot');
    this.card = h(
      'div.gd-card',
      { role: 'dialog', 'aria-label': 'GUILD', tabIndex: -1 },
      h('div.gd-head', h('b.gd-logo', h('span.gd-logo-ico', '⚔'), t('guild.title')), this.sub, this.demoTag, h('button.chip.icon.gd-close', { type: 'button', 'aria-label': t('guild.close'), title: t('guild.closeKey'), on: { click: () => this.close() } }, '✕')),
      this.tabs,
      this.body,
      this.foot,
    );
    for (const tb of TABS) {
      this.tabs.append(
        h(
          'button.gd-tab',
          { type: 'button', role: 'tab', style: { '--tc': tb.color }, dataset: { id: tb.id }, on: { click: () => this.switchTab(tb.id) } },
          h('i', tb.icon),
          h('span.gd-tab-text', h('b', t(`guild.tab.${tb.id}`)), h('small', t(`guild.tab.${tb.id}.sub`))),
          h('em.gd-dirty', { title: t('guild.unsaved') }, '●'),
        ),
      );
    }
    root.innerHTML = '';
    root.append(this.card);
    root.addEventListener('pointerdown', (e) => {
      if (e.target === root) this.close();
    });
    root.addEventListener('keydown', (e) => this.onKey(e));
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open(tab = 'heroes', { demo = false } = {}) {
    if (!!demo !== this.demo) {
      this.drafts = {};
      this.ui.detail = null;
      this.ui.wfSel = null;
    }
    this.demo = !!demo;
    this.cache = this.demo ? demoData() : {};
    this.stale.clear();
    // keep unsaved drafts (nothing typed is lost); drop clean ones so fresh data shows
    for (const k of Object.keys(this.drafts)) if (!this.isDirty(k)) delete this.drafts[k];
    this.status = {};
    this.demoTag.hidden = !this.demo;
    this.root.hidden = false;
    this.card.focus({ preventScroll: true });
    if (this.sfx && this.sfx.scroll) this.sfx.scroll('open');
    this.show(TABS.some((x) => x.id === tab) ? tab : 'heroes');
  }

  close() {
    this.root.hidden = true;
    this.gen++;
  }

  onKey(e) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      if (this.tab === 'heroes' && this.ui.detail) {
        this.ui.detail = null;
        this.rerender();
        return;
      }
      this.close();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      e.stopPropagation();
      const b = this.foot.querySelector('.gd-save');
      if (b && !b.disabled) b.click();
    }
  }

  tick() {
    if (this.sfx && this.sfx.tick) this.sfx.tick();
  }

  sound(name) {
    if (this.sfx && typeof this.sfx[name] === 'function') this.sfx[name]();
  }

  switchTab(id) {
    if (id === this.tab && !this.ui.detail) return;
    this.tick();
    if (id !== 'heroes') this.ui.detail = null;
    this.show(id);
  }

  // ── loading ─────────────────────────────────────────────────────────
  url(k) {
    const s = this.getSession() || {};
    if (k === 'characters') return '/api/characters';
    if (k === 'equipments') return '/api/equipments';
    if (k === 'skills') return skillsUrl(this);
    if (k === 'models') return '/api/models';
    if (k === 'kernel') return '/api/kernel';
    if (k === 'roster') return `${API}/roster${s.id ? `?session=${encodeURIComponent(s.id)}` : ''}`;
    if (k === 'workflows') return `${API}/workflows${s.workspace ? `?workspace=${encodeURIComponent(s.workspace)}` : ''}`;
    return `${API}/${k}`;
  }

  async need({ req = [], opt = [] }) {
    const one = async (k) => {
      if (k in this.cache) return;
      const v = await api('GET', this.url(k));
      this.cache[k] = v;
    };
    await Promise.all([...req.map(one), ...opt.map((k) => one(k).catch(() => (this.cache[k] = null)))]);
  }

  async show(tab) {
    this.tab = tab;
    const tb = TABS.find((x) => x.id === tab);
    this.card.style.setProperty('--tc', toVar(tb.color));
    for (const b of this.tabs.children) {
      const on = b.dataset.id === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    this.sub.textContent = t(`guild.tab.${tab}.help`);
    const gen = ++this.gen;
    if (!this.demo) for (const k of this.stale) delete this.cache[k];
    this.stale.clear();
    const needs = NEEDS[tab];
    if (![...needs.req, ...(needs.opt || [])].every((k) => k in this.cache)) {
      this.footRefs = null;
      this.foot.replaceChildren();
      this.body.replaceChildren(h('div.gd-loading', h('span.gd-loading-ico', '⚔'), h('span', t('guild.loading')), h('span.gd-loading-bar', h('i'))));
    }
    try {
      await this.need(needs);
    } catch (err) {
      if (gen === this.gen) this.renderError(err);
      return;
    }
    if (gen !== this.gen || !this.isOpen) return;
    this.render();
    this.body.scrollTop = 0;
    if (!this.card.contains(document.activeElement)) this.card.focus({ preventScroll: true });
  }

  renderError(err) {
    const missing = err && (err.status === 404 || err.status === 501);
    this.footRefs = null;
    this.foot.replaceChildren();
    this.body.replaceChildren(
      h(
        'div.gd-closed',
        h('div.gd-closed-art', missing ? '🏚' : '⚠'),
        h('b', t(missing ? 'guild.err.noApiTitle' : 'guild.err.loadTitle')),
        h('p', missing ? t('guild.err.noApi') : t('guild.err.load')),
        h('code', String((err && err.message) || err)),
        h(
          'div.gd-closed-acts',
          h('button.chip', { type: 'button', on: { click: () => this.show(this.tab) } }, t('guild.err.retry')),
          this.demo ? null : h('button.chip', { type: 'button', on: { click: () => this.open(this.tab, { demo: true }) } }, t('guild.err.demo')),
        ),
      ),
    );
  }

  render() {
    this.footRefs = null;
    this.foot.replaceChildren();
    this.body.replaceChildren();
    try {
      if (this.tab === 'heroes') this.renderHeroes();
      else if (this.tab === 'characters') this.renderCharacters();
      else if (this.tab === 'equipments') renderEquipTab({ h, guild: this, store: this.equipStore });
      else if (this.tab === 'skills') renderSkillsTab({ h, guild: this });
      else if (this.tab === 'profiles') this.renderProfiles();
      else if (this.tab === 'policy') this.renderPolicy();
      else if (this.tab === 'types') this.renderTypes();
      else if (this.tab === 'workflows') this.renderWorkflows();
      else if (this.tab === 'kernel') renderKernelTab({ h, guild: this });
      else this.renderSettings();
    } catch (err) {
      console.error('guild render failed', err);
      this.renderError(err);
    }
    this.syncTabs();
  }

  // rebuild the current tab from memory, keeping the scroll spots and the focused control
  rerender() {
    const top = this.body.scrollTop;
    const lists = [...this.body.querySelectorAll('[data-keep-scroll]')].map((e) => [e.dataset.keepScroll, e.scrollTop]);
    const fid = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.fid : null;
    this.render();
    this.body.scrollTop = top;
    for (const [k, s] of lists) {
      const e = this.body.querySelector(`[data-keep-scroll="${k}"]`);
      if (e) e.scrollTop = s;
    }
    if (fid) {
      const e = this.card.querySelector(`[data-fid="${CSS.escape(fid)}"]`);
      if (e) e.focus({ preventScroll: true });
    }
    // a rebuilt button takes the focus with it; keep it inside so Esc and Ctrl+S still work
    if (this.isOpen && !this.card.contains(document.activeElement)) this.card.focus({ preventScroll: true });
  }

  // ── shared data ─────────────────────────────────────────────────────
  types() {
    const src = (this.cache.catalog && this.cache.catalog.types) || (this.cache.roster && this.cache.roster.types) || BUILTIN_TYPES;
    return src.filter((x) => x && x.id && x.id !== 'integrate' && !x.internal);
  }

  typeOf(id) {
    return this.types().find((x) => x.id === id) || { id: id || '?', icon: '❔', color: '#8f84b8', label: id || '?' };
  }

  models() {
    return (this.cache.roster && this.cache.roster.models) || [];
  }

  savedProfiles() {
    return (this.cache.profiles && this.cache.profiles.profiles) || (this.cache.roster && this.cache.roster.profiles) || [];
  }

  modelLabel(ref) {
    if (!ref) return t('guild.sessionModel');
    const m = this.models().find((x) => x.modelRef === ref);
    return m ? m.label || ref : ref;
  }

  // the saved bench: from the policy when it loaded, else from the roster (null = unknown)
  savedBench() {
    if (this.cache.policy && Array.isArray(this.cache.policy.bench)) return this.cache.policy.bench;
    const r = this.cache.roster;
    return r && Array.isArray(r.bench) ? r.bench : null;
  }

  // flag = the roster's own "benched" (used when the bench list is unknown)
  heroBenched(ref, flag) {
    const b = this.savedBench();
    return b ? onBench(b, ref) : !!flag;
  }

  async put(path, body, method = 'PUT') {
    if (this.demo) {
      await sleep(300);
      return method === 'DELETE' ? { ok: true } : clone(body);
    }
    return api(method, path, body);
  }

  // ── drafts + the save bar ───────────────────────────────────────────
  draft(key, make) {
    if (!this.drafts[key]) {
      const value = clone(make());
      this.drafts[key] = { value, base: JSON.stringify(value) };
    }
    return this.drafts[key];
  }

  isDirty(key) {
    if (key === 'workflows') return Object.keys(this.drafts).some((k) => k.startsWith('wf:') && this.isDirty(k));
    const d = this.drafts[key];
    return !!d && (!!d.isNew || JSON.stringify(d.value) !== d.base);
  }

  touch(key) {
    delete this.status[key];
    this.syncFoot();
    this.syncTabs();
  }

  revert(key) {
    delete this.drafts[key];
    delete this.status[key];
    if (key.startsWith('wf:')) {
      delete this.ui.wfJson[key];
      delete this.ui.wfMode[key];
    }
    this.tick();
    this.rerender();
  }

  syncTabs() {
    for (const b of this.tabs.children) b.classList.toggle('dirty', b.dataset.id !== 'heroes' && this.isDirty(b.dataset.id));
  }

  validate(key) {
    const d = this.drafts[key];
    if (!d) return [];
    if (key === 'profiles') return this.checkProfiles(d.value);
    if (key === 'policy') return this.checkPolicy(d.value);
    if (key === 'types') return this.checkTypes(d.value);
    if (key === 'settings') return this.checkSettings(d);
    if (key.startsWith('wf:')) return this.wfCheck(key).errors;
    return [];
  }

  saveBar(key, saveFn, left = []) {
    const status = h('span.gd-status', { role: 'status' });
    const revert = h('button.chip.gd-revert', { type: 'button', on: { click: () => this.revert(key) } }, `↺ ${t('guild.revert')}`);
    const save = h('button.chip.save.gd-save', { type: 'button', title: t('guild.saveKey'), on: { click: () => this.runSave(key, saveFn) } }, `✔ ${t('guild.save')}`);
    this.foot.replaceChildren(...left, h('span.gd-spacer'), status, revert, save);
    this.footRefs = { key, status, save, revert, busy: false };
    this.syncFoot();
  }

  syncFoot() {
    const f = this.footRefs;
    if (!f) return;
    const errs = this.validate(f.key);
    const dirty = this.isDirty(f.key);
    f.save.disabled = f.busy || !dirty || errs.length > 0;
    f.revert.disabled = f.busy || !dirty;
    const st = this.status[f.key];
    let cls = '';
    let text = t('guild.allSaved');
    if (st) [cls, text] = [st.cls, st.text];
    else if (errs.length) [cls, text] = ['bad', `⚠ ${errs[0]}${errs.length > 1 ? `  ${t('guild.moreProblems', { n: errs.length - 1 })}` : ''}`];
    else if (dirty) [cls, text] = ['dirty', `● ${t('guild.unsaved')}`];
    f.status.className = `gd-status ${cls}`;
    f.status.textContent = text;
    f.status.title = st ? st.text : errs.join('\n');
  }

  // saveFn may return a new draft key (a new workflow gets its real id)
  async runSave(key, saveFn) {
    const f = this.footRefs;
    if (!f || f.busy || this.validate(key).length) return;
    f.busy = true;
    this.status[key] = { cls: 'busy', text: t('guild.saving') };
    this.syncFoot();
    try {
      const nk = (await saveFn()) || key;
      delete this.status[key];
      this.status[nk] = { cls: 'ok', text: `✓ ${t('guild.saved')}` };
      this.sound('equip');
      f.busy = false;
      if (this.isOpen) this.rerender();
    } catch (err) {
      f.busy = false;
      this.status[key] = { cls: 'bad', text: `✗ ${err.message}` };
      this.sound('deny');
      this.syncFoot();
    }
  }

  // ── controls ────────────────────────────────────────────────────────
  input(value, onInput, { fid, placeholder, maxLength, mono, cls = 'gd-input', disabled, list } = {}) {
    const i = h(`input.${cls}${mono ? '.mono' : ''}`, { type: 'text', spellcheck: false, autocomplete: 'off', placeholder, maxLength, disabled, dataset: fid ? { fid } : null });
    if (list) i.setAttribute('list', list);
    i.value = value == null ? '' : String(value);
    i.addEventListener('input', () => onInput(i.value));
    return i;
  }

  textarea(value, onInput, { fid, placeholder, rows = 3, disabled, maxLength } = {}) {
    const ta = h('textarea.gd-textarea', { spellcheck: false, placeholder, rows, disabled, maxLength, dataset: fid ? { fid } : null });
    ta.value = value == null ? '' : String(value);
    ta.addEventListener('input', () => onInput(ta.value));
    return ta;
  }

  toggle(on, onChange, { disabled } = {}) {
    const b = h('button.switch', { type: 'button', disabled });
    let cur = !!on;
    const sync = () => {
      b.setAttribute('aria-pressed', cur ? 'true' : 'false');
      b.replaceChildren(h('i'), h('span', cur ? t('guild.on') : t('guild.off')));
    };
    sync();
    b.addEventListener('click', () => {
      cur = !cur;
      sync();
      this.tick();
      onChange(cur);
    });
    return b;
  }

  seg(options, current, onPick, cls = '') {
    const w = h(`div.seg.gd-seg${cls ? `.${cls}` : ''}`, { role: 'radiogroup' });
    for (const o of options) {
      const on = String(o.value) === String(current);
      const b = h('button', { type: 'button', title: o.title, disabled: o.disabled, class: on ? 'on' : null, role: 'radio', 'aria-checked': on ? 'true' : 'false' }, o.label);
      b.addEventListener('click', () => {
        for (const x of w.children) {
          x.classList.toggle('on', x === b);
          x.setAttribute('aria-checked', x === b ? 'true' : 'false');
        }
        this.tick();
        onPick(o.value);
      });
      w.append(b);
    }
    return w;
  }

  stepper(value, { min = 0, max = 99, allowEmpty = false, start = null, placeholder = '', suffix = '', fid, disabled } = {}, onChange) {
    const inp = h('input.gd-num', { type: 'number', min, max, step: 1, placeholder, disabled, dataset: fid ? { fid } : null });
    inp.value = value == null ? '' : String(value);
    const clamp = (n) => Math.max(min, Math.min(max, Math.round(n)));
    const emit = () => {
      const raw = inp.value.trim();
      if (raw === '') {
        if (allowEmpty) onChange(null);
        return;
      }
      const n = Number(raw);
      if (Number.isFinite(n)) onChange(clamp(n));
    };
    inp.addEventListener('input', emit);
    inp.addEventListener('change', () => {
      const raw = inp.value.trim();
      if (raw === '' && !allowEmpty) inp.value = String(min);
      else if (raw !== '') inp.value = String(clamp(Number(raw) || min));
      emit();
    });
    const step = (dir) => {
      const raw = inp.value.trim();
      let n;
      if (raw === '') n = dir > 0 ? (start != null ? start : min) : null;
      else {
        n = Number(raw) + dir;
        if (n < min) n = allowEmpty ? null : min;
      }
      inp.value = n == null ? '' : String(clamp(n));
      emit();
      this.tick();
    };
    return h(
      'div.gd-step',
      h('button.gd-step-b', { type: 'button', disabled, 'aria-label': t('guild.less'), on: { click: () => step(-1) } }, '−'),
      inp,
      h('button.gd-step-b', { type: 'button', disabled, 'aria-label': t('guild.more'), on: { click: () => step(1) } }, '+'),
      suffix ? h('small', suffix) : null,
    );
  }

  // first click arms (the label asks again), a second click within 3.5 s does it
  armButton(label, armedLabel, onConfirm, { cls = 'chip.mini.danger', disabled = false, title = null } = {}) {
    const b = h(`button.${cls}`, { type: 'button', disabled, title }, label);
    let timer = 0;
    b.addEventListener('click', async () => {
      if (!b.classList.contains('armed')) {
        b.classList.add('armed');
        b.textContent = armedLabel;
        this.tick();
        timer = setTimeout(() => {
          b.classList.remove('armed');
          b.textContent = label;
        }, 3500);
        return;
      }
      clearTimeout(timer);
      b.classList.remove('armed');
      b.textContent = label;
      b.disabled = true;
      try {
        await onConfirm();
      } finally {
        if (b.isConnected) b.disabled = false;
      }
    });
    return b;
  }

  // ════════════════════════════════════════════════════════════════════
  // HEROES
  // ════════════════════════════════════════════════════════════════════
  // ── CHARACTERS ───────────────────────────────────────────────────────
  renderCharacters() {
    const data = this.cache.characters || { characters: [], backends: [] };
    const ready = (data.backends || []).filter((b) => b.ready);
    const drawers = h(
      'div.gd-drawers',
      h('b', t('guild.chr.drawers')),
      (data.backends || []).map((b) =>
        h('span.gd-drawer', { class: b.ready ? 'ok' : 'off', title: b.note === 'plan' ? t('guild.chr.grokPlan') : '' }, icEl('brush'), h('span', b.label), h('small', b.ready ? t('guild.chr.ready') : t(`studio.reason.${b.reason}`))),
      ),
    );
    const mascot = this.getMascot();
    const grid = h('div.gd-chars');
    // the mascot first; the others keep the server's order (built-in ones, then your own)
    const list = [...(data.characters || [])].sort((a, b) => (b.id === mascot) - (a.id === mascot));
    for (const c of list) {
      const face = this.charFace(c);
      const open = async () => {
        try {
          const r = await api('POST', `/api/characters/${encodeURIComponent(c.id)}/session`, {});
          this.close();
          this.openSession(r.session.id);
        } catch (err) {
          this.toast(err.message);
        }
      };
      grid.append(
        h(
          'div.gd-char',
          { class: c.id === mascot ? 'mascot' : null },
          face,
          h('div.gd-char-name', h('b', c.name), h('small', c.romaji || c.id)),
          h(
            'div.gd-char-tags',
            h('span.gd-badge', c.builtIn ? t('guild.chr.builtIn') : t('guild.chr.own')),
            c.fromFile && !c.drawn ? h('span.gd-badge', { title: t('guild.chr.fromFile.help') }, `📦 ${t('guild.chr.fromFile')}`) : h('span.gd-badge', t('guild.chr.drawn', { n: c.drawn, total: c.total })),
            c.id === mascot ? h('span.gd-badge.mascot', `★ ${t('guild.chr.mascot')}`) : null,
          ),
          h(
            'div.gd-char-acts',
            c.builtIn ? null : h('button.chip.mini', { type: 'button', on: { click: open } }, t('guild.chr.open')),
            h('button.chip.mini', { type: 'button', disabled: !c.imported || c.id === mascot, on: { click: () => {
              this.setMascot(c.id);
              this.sound('equip');
              this.rerender();
            } } }, t('guild.chr.makeMascot')),
            h('button.chip.mini', { type: 'button', disabled: !c.share, title: c.share ? t('guild.chr.export.help') : t('guild.chr.export.notYet'), 'aria-expanded': 'false', on: { click: (e) => {
              const box = e.currentTarget.closest('.gd-char').querySelector('.gd-char-export');
              box.hidden = !box.hidden;
              e.currentTarget.setAttribute('aria-expanded', String(!box.hidden));
              this.tick();
            } } }, t('guild.chr.export')),
          ),
          c.share ? this.exportBox(c) : null,
        ),
      );
    }
    const nameIn = h('input.gd-input', { placeholder: t('guild.chr.name.ph'), maxLength: 40, disabled: !ready.length });
    const romajiIn = h('input.gd-input', { placeholder: t('guild.chr.romaji.ph'), maxLength: 60, disabled: !ready.length });
    const create = h('button.chip', { type: 'button', disabled: !ready.length, on: { click: async () => {
      if (!nameIn.value.trim()) {
        nameIn.focus();
        return;
      }
      create.disabled = true;
      try {
        const r = await api('POST', '/api/characters', { name: nameIn.value.trim(), romaji: romajiIn.value.trim() });
        delete this.cache.characters;
        this.close();
        this.openSession(r.session.id);
      } catch (err) {
        this.toast(err.message);
        create.disabled = false;
      }
    } } }, t('guild.chr.create'));
    grid.append(h('div.gd-char.new', h('b', `＋ ${t('guild.chr.new')}`), h('small', ready.length ? t('guild.chr.new.help') : t('guild.chr.new.need')), nameIn, romajiIn, create));
    grid.append(this.importCard());
    this.body.append(drawers, grid);
    this.renderCast(data.characters || []);
  }

  // the two kinds of file a character can be saved as (share.js on the server)
  exportBox(c) {
    const mb = (n) => (n >= 1024 * 1024 ? `${(n / 1048576).toFixed(n >= 10 * 1048576 ? 0 : 1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
    const link = (full) =>
      h(
        'a.chip.mini.gd-export',
        { href: `/api/characters/${encodeURIComponent(c.id)}/export${full ? '?full=1' : ''}`, download: `${c.id}${full ? '-full' : ''}.crunch-character.json`, on: { click: () => this.sound('equip') } },
        h('b', t(full ? 'guild.chr.export.full' : 'guild.chr.export.light')),
        h('small', mb(full ? c.share.full : c.share.light)),
      );
    return h('div.gd-char-export', { hidden: true }, h('small', t('guild.chr.export.which')), link(false), link(true));
  }

  // a character someone shared: one .crunch-character.json file (no drawing AI needed)
  importCard() {
    const input = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
    const btn = h('button.chip', { type: 'button', on: { click: () => input.click() } }, t('guild.chr.import.pick'));
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      btn.disabled = true;
      btn.textContent = t('guild.chr.import.busy');
      try {
        const r = await api('POST', '/api/characters/import', await file.text());
        delete this.cache.characters;
        this.cache.characters = await api('GET', '/api/characters');
        this.sound('equip');
        this.onChanged('characters', this.cache.characters);
        this.toast(t('guild.chr.import.done', { name: r.character.name }));
        this.rerender();
      } catch (err) {
        this.toast(err.message);
        btn.disabled = false;
        btn.textContent = t('guild.chr.import.pick');
      }
    });
    return h('div.gd-char.new.import', h('b', `📦 ${t('guild.chr.import')}`), h('small', t('guild.chr.import.help')), btn, input);
  }

  // one face (the first cell of a character's portrait sheet); cls picks the size
  charFace(c, cls = 'gd-char-face') {
    return faceCanvas(c, cls);
  }

  // the character a hero is drawn as: its model's, else its provider's, else the mascot
  castFor(ref) {
    return castFor(this.getCast(), this.getMascot(), ref);
  }

  // ── who plays whom (the arena heroes in a RAID) ──────────────────────
  renderCast(chars) {
    const roster = (this.cache.roster && this.cache.roster.models) || [];
    const playable = chars.filter((c) => c.hasArena);
    const mascot = chars.find((c) => c.id === this.getMascot());
    const byId = new Map(chars.map((c) => [c.id, c]));
    const cast = this.getCast() || {};
    this.body.append(sec(t('guild.cast.title'), t('guild.cast.help')));
    if (!roster.length) {
      this.body.append(h('div.gd-empty', t('guild.cast.noHeroes')));
      return;
    }
    // providers in the roster order, the ones with a ready model first
    const groups = new Map();
    for (const m of roster) {
      const key = String(m.modelRef || '').split('/')[0];
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, { key, label: m.providerLabel || key, models: [], ready: false });
      const g = groups.get(key);
      g.models.push(m);
      if (m.ready !== false) g.ready = true;
    }
    const list = [...groups.values()].sort((a, b) => Number(b.ready) - Number(a.ready));
    const pick = (key, fallbackLabel) =>
      select(
        [{ value: '', label: fallbackLabel }, ...playable.map((c) => ({ value: c.id, label: c.name }))],
        cast[key] && playable.some((c) => c.id === cast[key]) ? cast[key] : '',
        (v) => {
          this.setCast(key, v);
          this.sound('equip');
          this.rerender();
        },
        'gd-select',
        { 'aria-label': t('guild.cast.pick', { who: key }) },
      );
    const row = (key, who, sub, fallbackLabel, off, cls = '') =>
      h(
        `div.gd-cast-row${cls}`,
        { class: off ? 'off' : null },
        this.charFace(byId.get(this.castFor(key.includes('/') ? key : `${key}/`)) || mascot, 'gd-face-sm'),
        h('div.gd-cast-who', h('b', who), h('small', sub)),
        pick(key, fallbackLabel),
      );
    const wrap = h('div.gd-cast');
    const mascotName = mascot ? mascot.name : this.getMascot();
    for (const g of list) wrap.append(row(g.key, g.label, t('guild.cast.models', { n: g.models.length }), t('guild.cast.mascot', { name: mascotName }), !g.ready));
    // one model can differ from its provider
    const more = h('details.gd-cast-more', { open: Object.keys(cast).some((k) => k.includes('/')) || null }, h('summary', t('guild.cast.perModel')));
    for (const g of list) {
      for (const m of g.models) {
        const own = byId.get(cast[g.key]);
        more.append(row(m.modelRef, m.label || m.modelRef, g.label, t('guild.cast.same', { who: g.label, name: own ? own.name : mascotName }), m.ready === false, '.sub'));
      }
    }
    wrap.append(more);
    if (!playable.length) wrap.append(h('div.gd-hint', t('guild.cast.none')));
    this.body.append(wrap);
  }

  heroes() {
    const r = this.cache.roster || {};
    const models = (r.models || []).map((m) => ({ kind: 'model', key: m.modelRef, name: m.label || m.modelRef, sub: m.modelRef, provider: m.providerLabel || String(m.modelRef || '').split('/')[0], ready: m.ready !== false, reason: m.reason, harness: !!m.harness, vision: !!m.vision, efforts: m.efforts, benched: this.heroBenched(m.modelRef, m.benched), newer: m.newer || null, held: m.held || null, autoBench: !!m.autoBench && this.heroBenched(m.modelRef, m.benched), mock: !!m.mock || String(m.modelRef || '').startsWith('mock/'), stats: m.stats || {} }));
    const plist = r.profiles || (this.cache.profiles && this.cache.profiles.profiles) || [];
    const def = r.defaultWorker || (this.cache.profiles && this.cache.profiles.defaultWorker);
    // a profile is benched when the model it runs on is
    const profiles = plist.map((p) => ({ kind: 'profile', key: p.id, modelRef: p.resolvedModelRef || p.modelRef || null, name: p.name || p.id, icon: p.icon || '🗡', sub: `🤖 ${this.modelLabel(p.modelRef)}`, isDefault: p.id === def, permission: p.permission, ready: p.ready !== false, reason: p.reason, benched: this.heroBenched(p.resolvedModelRef || p.modelRef, p.benched), stats: p.stats || {} }));
    return { models, profiles };
  }

  sortHeroes(list) {
    const by = this.ui.sort;
    const tp = this.ui.sortType;
    const rate = (x) => {
      const b = bucketOf(x.stats.byType && x.stats.byType[tp]);
      return b.n ? b.rate : -1;
    };
    const nOf = (x) => ((x.stats.byType && x.stats.byType[tp]) || {}).n || 0;
    const totalRate = (x) => {
      const tt = totalOf(x.stats);
      return tt.n ? rankOf(tt.n, tt.ok).rate : -1;
    };
    return [...list].sort((a, b) => {
      // the mock (canned answers, for trying the app) is always last
      if (!!a.mock !== !!b.mock) return a.mock ? 1 : -1;
      if (a.ready !== b.ready) return a.ready ? -1 : 1;
      if (by === 'name') return a.name.localeCompare(b.name);
      if (by === 'type') return rate(b) - rate(a) || nOf(b) - nOf(a) || levelOf(b.stats) - levelOf(a.stats) || a.name.localeCompare(b.name);
      return levelOf(b.stats) - levelOf(a.stats) || totalRate(b) - totalRate(a) || a.name.localeCompare(b.name);
    });
  }

  renderHeroes() {
    const all = this.heroes();
    if (this.ui.detail) {
      const pool = this.ui.detail.kind === 'model' ? all.models : all.profiles;
      const hero = pool.find((x) => x.key === this.ui.detail.key);
      if (hero) return this.renderHeroDetail(hero);
      this.ui.detail = null;
    }
    const types = this.types();
    if (this.ui.sort === 'type' && !types.some((x) => x.id === this.ui.sortType)) this.ui.sortType = types[0] ? types[0].id : null;
    const typeSel = select(
      types.map((x) => ({ value: x.id, label: `${x.icon} ${typeLabel(x)}` })),
      this.ui.sortType || (types[0] && types[0].id),
      (v) => {
        this.ui.sort = 'type';
        this.ui.sortType = v;
        this.tick();
        this.rerender();
      },
      'gd-select',
      { 'aria-label': t('guild.heroes.sortType') },
    );
    typeSel.classList.toggle('on', this.ui.sort === 'type');
    const sortSeg = this.seg(
      [
        { value: 'level', label: t('guild.heroes.sortLevel') },
        { value: 'name', label: t('guild.heroes.sortName') },
        { value: 'type', label: t('guild.heroes.sortType') },
      ],
      this.ui.sort,
      (v) => {
        this.ui.sort = v;
        if (v === 'type' && !this.ui.sortType) this.ui.sortType = types[0] && types[0].id;
        this.rerender();
      },
    );
    this.body.append(h('div.gd-toolbar', h('span.gd-tlabel', t('guild.heroes.sort')), sortSeg, typeSel, h('span.gd-spacer'), h('span.gd-count', t('guild.heroes.count', { models: all.models.length, profiles: all.profiles.length }))));

    if (!all.models.length && !all.profiles.length) this.body.append(h('div.gd-empty', t('guild.heroes.empty')));
    this.oldGroups = this.foldGroups(all.models);
    const section = (title, help, list, fold) => {
      if (!list.length) return;
      this.body.append(sec(title, help));
      const grid = h('div.gd-grid');
      const sorted = this.sortHeroes(fold ? list.filter((x) => !this.isFolded(x)) : list);
      let medal = 0;
      sorted.forEach((hero, i) => {
        const b = this.ui.sort === 'type' && hero.ready ? bucketOf(hero.stats.byType && hero.stats.byType[this.ui.sortType]) : null;
        const m = b && b.n && medal < 3 ? MEDALS[medal++] : null;
        grid.append(this.heroCard(hero, types, m, i));
        if (fold && this.ui.openOld.has(hero.key)) (this.oldGroups.get(hero.key) || []).forEach((o, j) => grid.append(this.heroCard(o, types, null, j, { old: hero })));
      });
      this.body.append(grid);
    };
    section(t('guild.heroes.profiles'), t('guild.heroes.profilesHelp'), all.profiles, false);
    section(t('guild.heroes.models'), t('guild.heroes.modelsHelp'), all.models, true);

    // footer: what the letters mean + reset everything
    const legend = h('div.gd-legend', RANK_ORDER.map((r) => h('span', rankBadge(r, 'sm'), h('small', t(`guild.rank.${rankCls(r)}`)))));
    const resetAll = this.armButton(`⟲ ${t('guild.heroes.resetAll')}`, t('guild.heroes.resetAllConfirm'), () => this.resetStats(null), { title: t('guild.heroes.resetAllHelp') });
    this.foot.replaceChildren(legend, h('span.gd-spacer'), h('span.gd-hint', t('guild.heroes.hint')), resetAll);
  }

  // older versions under their newest card: Map(newest ref → [older heroes, in the grid's order])
  foldGroups(models) {
    const present = new Set(models.map((x) => x.key));
    const groups = new Map();
    for (const x of this.sortHeroes(models)) {
      if (!x.newer || !present.has(x.newer.ref)) continue;
      if (!groups.has(x.newer.ref)) groups.set(x.newer.ref, []);
      groups.get(x.newer.ref).push(x);
    }
    return groups;
  }

  isFolded(hero) {
    return !!(hero.kind === 'model' && hero.newer && this.oldGroups && this.oldGroups.has(hero.newer.ref));
  }

  // show / hide one model's older versions, in place: the newest card is rebuilt (its button) and the older
  // cards are put right after it or taken out; nothing else moves
  toggleOld(key) {
    const open = !this.ui.openOld.has(key);
    if (open) this.ui.openOld.add(key);
    else this.ui.openOld.delete(key);
    this.sound(open ? 'equip' : 'tick');
    const all = this.heroes();
    this.oldGroups = this.foldGroups(all.models);
    const card = [...this.body.querySelectorAll('.gd-hero[data-hk]')].find((el) => el.dataset.hk === `model:${key}` && !el.classList.contains('old'));
    const hero = all.models.find((x) => x.key === key);
    if (!card || !hero) return this.rerender();
    for (const el of [...this.body.querySelectorAll('.gd-hero.old')]) if (el.dataset.of === key) el.remove();
    const types = this.types();
    const fresh = this.heroCard(hero, types, card.dataset.medal || null, Number(card.dataset.i) || 0);
    fresh.classList.add('static');
    card.replaceWith(fresh);
    if (open) {
      let at = fresh;
      (this.oldGroups.get(key) || []).forEach((o, j) => {
        const c = this.heroCard(o, types, null, j, { old: hero });
        at.after(c);
        at = c;
      });
    }
    const btn = fresh.querySelector('.gd-oldbtn');
    if (btn) btn.focus({ preventScroll: true });
  }

  heroCard(hero, types, medal, index, { old = null } = {}) {
    const st = hero.stats || {};
    const total = totalOf(st);
    const overall = bucketOf(total);
    const rc = RANK_COLORS[overall.rank];
    const focus = this.ui.sort === 'type' && this.ui.sortType ? this.typeOf(this.ui.sortType) : null;
    const open = () => {
      this.ui.detail = { kind: hero.kind, key: hero.key };
      this.sound('equip');
      this.rerender();
      this.body.scrollTop = 0;
    };
    const card = h('div.gd-hero', {
      class: `rk-${rankCls(overall.rank)}${hero.ready ? '' : ' off'}${hero.kind === 'profile' ? ' prof' : ''}${hero.benched ? ' benched' : ''}${old ? ' old' : ''}`,
      role: 'button',
      tabIndex: 0,
      dataset: { hk: `${hero.kind}:${hero.key}`, medal: medal || '', i: String(index), ...(old ? { of: old.key } : {}) },
      style: { '--rc': rc, '--i': index },
      title: t('guild.heroes.open'),
      on: {
        click: open,
        keydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open();
          }
        },
      },
    });
    const badges = h('div.gd-badges', { class: hero.kind === 'model' ? 'has-bench' : null });
    const chars = (this.cache.characters && this.cache.characters.characters) || [];
    const playsAs = chars.find((c) => c.id === this.castFor(hero.kind === 'model' ? hero.key : hero.modelRef));
    if (playsAs) badges.append(h('span.gd-badge.face', { title: t('guild.cast.playsAs', { name: playsAs.name }) }, this.charFace(playsAs, 'gd-face-xs')));
    if (hero.benched) badges.append(h('span.gd-badge.bench', { title: t(hero.kind === 'model' ? 'guild.bench.badgeHelp' : 'guild.bench.badgeProfHelp') }, `🪑 ${t('guild.bench.badge')}`));
    if (hero.kind === 'model') {
      badges.append(h('span.gd-badge', { class: hero.harness ? 'hx' : 'api', title: t(hero.harness ? 'guild.badge.harnessHelp' : 'guild.badge.apiHelp') }, hero.harness ? `⛓ ${hero.provider}` : `⚡ ${hero.provider}`));
      if (hero.vision) badges.append(h('span.gd-badge.ico', { title: t('guild.badge.vision') }, '🖼'));
      if (DRAWERS.has(String(hero.key || '').split('/')[0])) badges.append(h('span.gd-badge.ico.draws', { title: t('guild.badge.draws') }, icEl('brush')));
      if (hero.efforts && hero.efforts.length) badges.append(h('span.gd-badge.ico', { title: t('guild.badge.efforts', { list: hero.efforts.join(' / ') }) }, '◎'));
      badges.append(this.benchButton(hero));
    } else {
      badges.append(h('span.gd-badge.prof', t('guild.badge.profile')));
      if (hero.isDefault) badges.append(h('span.gd-badge.star', { title: t('guild.prof.defaultHelp') }, `★ ${t('guild.badge.default')}`));
      const perm = PERMS.find((p) => p.id === hero.permission);
      if (perm) badges.append(h('span.gd-badge.ico', { title: t('guild.badge.perm', { mode: perm.label }) }, perm.icon));
    }
    if (old) card.append(h('div.gd-oldof', `↳ ${t('guild.old.of', { name: old.name })}`));
    card.append(
      h(
        'div.gd-hero-top',
        rankBadge(overall.rank, 'md', t('guild.heroes.overall', { rank: overall.rank })),
        h('div.gd-hero-name', h('b', hero.icon ? `${hero.icon} ${hero.name}` : hero.name), h('small', hero.sub)),
        h('div.gd-lv', { title: t('guild.heroes.lvHelp') }, h('small', t('guild.lv')), h('b', String(levelOf(st)))),
      ),
      badges,
    );
    const values = {};
    for (const tp of types) {
      const b = bucketOf(st.byType && st.byType[tp.id]);
      values[tp.id] = b.n ? b.rate : null;
    }
    const radar = h('div.gd-radar', radarSVG({ axes: types.map((tp) => ({ id: tp.id, label: typeLabel(tp), icon: tp.icon })), values, size: 112, color: rc }));
    if (focus) {
      const fb = bucketOf(st.byType && st.byType[focus.id]);
      radar.append(h('div.gd-focus', { style: { '--rk': RANK_COLORS[fb.rank] }, title: typeLabel(focus) }, h('i', focus.icon), rankBadge(fb.rank, 'lg'), h('small', fb.n ? pct(fb.rate) : t('guild.untried'))));
    }
    if (medal) radar.append(h('span.gd-medal', medal));
    card.append(radar);
    const trs = h('div.gd-trs');
    for (const tp of types) {
      const b = bucketOf(st.byType && st.byType[tp.id]);
      trs.append(
        h(
          'span.gd-tr',
          { class: focus && focus.id === tp.id ? 'on' : null, style: { '--rk': RANK_COLORS[b.rank] }, title: `${typeLabel(tp)} · ${b.n ? `${b.rank} · ${pct(b.rate)} · ${b.ok}/${b.n}` : t('guild.untried')}` },
          h('i', tp.icon),
          h('b', b.rank),
          h('small', b.n ? String(b.n) : ''),
        ),
      );
    }
    card.append(trs);
    const avg = averages(st);
    card.append(h('div.gd-hero-foot', h('span', { title: t('guild.heroes.winsHelp') }, `✓ ${total.ok}/${total.n}`), h('span', { title: t('guild.heroes.timeHelp') }, `⏱ ${fmtMs(avg.ms)}`), h('span', { title: t('guild.heroes.tokHelp') }, `◈ ${fmtK(avg.tok)}`)));
    if (!hero.ready) card.append(h('div.gd-notready', `⛔ ${hero.reason || t('guild.heroes.notReady')}`));
    if (hero.held) card.append(h('div.gd-held', `⏳ ${t('guild.held', { when: usageWhen(hero.held.until), win: usageWindow({ minutes: hero.held.minutes, scope: hero.held.scope, label: '' }), name: hero.held.label })}`));
    if (hero.autoBench && (hero.newer || hero.mock)) card.append(h('div.gd-autobench', `🪑 ${hero.mock ? t('guild.bench.autoMock') : t('guild.bench.auto', { name: hero.newer.label })}`));
    const olds = !old && hero.kind === 'model' && this.oldGroups ? this.oldGroups.get(hero.key) : null;
    if (olds && olds.length) {
      const open = this.ui.openOld.has(hero.key);
      const outside = olds.filter((o) => !o.benched).length;
      card.append(
        h(
          'button.gd-oldbtn',
          {
            type: 'button',
            class: open ? 'on' : null,
            'aria-expanded': open ? 'true' : 'false',
            title: t('guild.old.help', { names: olds.map((o) => o.name).join(' · ') }),
            on: {
              click: (e) => {
                e.stopPropagation();
                this.toggleOld(hero.key);
              },
              keydown: (e) => e.stopPropagation(),
            },
          },
          open ? `− ${t('guild.old.hide')}` : `＋ ${t('guild.old.show', { n: olds.length })}${outside ? t('guild.old.outside', { n: outside }) : ''}`,
        ),
      );
    }
    return card;
  }

  renderHeroDetail(hero) {
    const types = this.types();
    const st = hero.stats || {};
    const total = totalOf(st);
    const overall = bucketOf(total);
    const rc = RANK_COLORS[overall.rank];
    const avg = averages(st);
    const back = () => {
      this.ui.detail = null;
      this.tick();
      this.rerender();
    };
    const stat = (label, value, cls = '') => h(`div.gd-dstat${cls ? `.${cls}` : ''}`, h('small', label), h('b', value));
    const wrap = h('div.gd-detail', { style: { '--rc': rc } });
    wrap.append(
      h('div.gd-dbar', h('button.chip.gd-back', { type: 'button', on: { click: back } }, `← ${t('guild.heroes.back')}`), h('span.gd-hint', t('guild.heroes.backHint'))),
      h(
        'div.gd-dhead',
        rankBadge(overall.rank, 'xl', t('guild.heroes.overall', { rank: overall.rank })),
        h('div.gd-dname', h('b', hero.icon ? `${hero.icon} ${hero.name}` : hero.name), h('small', hero.kind === 'model' ? `${hero.provider} · ${hero.key}` : `${hero.sub} · ${hero.key}`), hero.ready ? null : h('em.gd-dnr', `⛔ ${hero.reason || t('guild.heroes.notReady')}`), hero.benched ? h('em.gd-dbench', `🪑 ${t('guild.bench.badge')} · ${hero.autoBench && hero.mock ? t('guild.bench.autoMock') : hero.autoBench && hero.newer ? t('guild.bench.auto', { name: hero.newer.label }) : t(hero.kind === 'model' ? 'guild.bench.badgeHelp' : 'guild.bench.badgeProfHelp')}`) : null, hero.newer ? h('em.gd-dnewer', t('guild.heroes.newer', { name: hero.newer.label })) : null),
        h('div.gd-dstats', stat(t('guild.lv'), String(levelOf(st)), 'lv'), stat(t('guild.heroes.wins'), `${total.ok}/${total.n}`), stat(t('guild.heroes.rate'), pct(overall.rate)), stat(t('guild.heroes.avgTime'), fmtMs(avg.ms)), stat(t('guild.heroes.avgTok'), fmtK(avg.tok))),
      ),
    );
    const values = {};
    for (const tp of types) {
      const b = bucketOf(st.byType && st.byType[tp.id]);
      values[tp.id] = b.n ? b.rate : null;
    }
    const radar = h('div.gd-dradar', radarSVG({ axes: types.map((tp) => ({ id: tp.id, label: typeLabel(tp), icon: tp.icon })), values, size: 230, color: rc }), h('small', t('guild.heroes.radarHelp')));
    const table = h('table.gd-table', h('thead', h('tr', ['type', 'rank', 'rate', 'wins', 'time', 'tokens'].map((k) => h('th', { class: k === 'wins' || k === 'time' || k === 'tokens' ? 'num' : null }, t(`guild.col.${k}`))))));
    const tb = h('tbody');
    types.forEach((tp, i) => {
      const b = bucketOf(st.byType && st.byType[tp.id]);
      tb.append(
        h(
          'tr',
          { class: b.n ? null : 'untried' },
          h('td', h('span.gd-tname', { style: { '--c': tp.color || '#8f84b8' } }, h('i', tp.icon), typeLabel(tp))),
          h('td', rankBadge(b.rank, 'sm')),
          h('td', h('div.gd-meter', { style: { '--v': b.rate || 0, '--rk': RANK_COLORS[b.rank], '--i': i } }, h('i'), h('span', b.n ? pct(b.rate) : t('guild.untried')))),
          h('td.num', { title: b.excused ? t('guild.heroes.excused', { n: b.excused }) : null }, b.n ? `${b.ok}/${b.n}${b.excused ? ' ⚑' : ''}` : '—'),
          h('td.num', fmtMs(b.avgMs)),
          h('td.num', fmtK(b.avgTok)),
        ),
      );
    });
    table.append(tb);
    wrap.append(h('div.gd-dmain', radar, h('div.gd-dside', table)));

    // the last results row (from the roster; else from GET /stats)
    const pips = h('div.gd-pips');
    const fill = (list) => {
      pips.replaceChildren();
      if (!list || !list.length) return pips.append(h('span.gd-dim', t('guild.heroes.noRecent')));
      list.forEach((r, i) => {
        const tp = this.typeOf(r.type);
        const score = r.score == null ? '' : ` · ${t('guild.heroes.score', { n: Math.round(r.score <= 1 ? r.score * 100 : r.score) })}`;
        const when = r.t ? ` · ${new Date(r.t).toLocaleString()}` : '';
        pips.append(h('span.gd-pip', { class: r.excused ? 'ex' : r.ok ? 'ok' : 'bad', style: { '--i': i }, title: `${typeLabel(tp)} · ${r.excused ? t('guild.heroes.pipExcused') : r.ok ? t('guild.heroes.pipOk') : t('guild.heroes.pipFail')}${score}${when}` }, h('i', tp.icon), h('b', r.excused ? '⚑' : r.ok ? '✓' : '✗')));
      });
    };
    const local = recentOf(st);
    if (local || this.demo || 'stats' in this.cache) fill(local || this.statsRecent(hero));
    else {
      pips.append(h('span.gd-dim', t('guild.loading')));
      this.need({ opt: ['stats'] }).then(() => {
        if (pips.isConnected) fill(this.statsRecent(hero));
      });
    }
    wrap.append(h('div.gd-recent', h('b', t('guild.heroes.recent')), pips));
    this.body.append(wrap);

    const acts = [];
    if (hero.kind === 'model') {
      acts.push(this.benchButton(hero, true));
      acts.push(this.armButton(`⟲ ${t('guild.heroes.reset')}`, t('guild.heroes.resetConfirm', { name: hero.name }), () => this.resetStats(hero), { cls: 'chip.danger', title: t('guild.heroes.resetHelp') }));
    } else {
      acts.push(
        h(
          'button.chip',
          {
            type: 'button',
            on: {
              click: () => {
                const list = this.drafts.profiles ? this.drafts.profiles.value.profiles : this.savedProfiles();
                const i = list.findIndex((p) => p.id === hero.key);
                if (i >= 0) this.ui.profIdx = i;
                this.ui.detail = null;
                this.switchTab('profiles');
              },
            },
          },
          `✎ ${t('guild.heroes.editProfile')}`,
        ),
      );
    }
    this.foot.replaceChildren(...[h('button.chip', { type: 'button', on: { click: back } }, `← ${t('guild.heroes.back')}`), h('span.gd-spacer'), hero.kind === 'profile' ? h('span.gd-hint', t('guild.heroes.profileResetNote')) : null, ...acts].filter(Boolean));
  }

  // 🪑 on a model card (or a big one in the detail view): benches or brings back that model at once
  benchButton(hero, big = false) {
    const bench = this.savedBench() || [];
    const viaProvider = hero.benched && bench.includes(`${provOf(hero.key)}/*`) && !bench.includes(hero.key);
    const title = !hero.benched ? t('guild.bench.bench') : viaProvider ? t('guild.bench.unbenchOne') : t('guild.bench.unbench');
    return h(
      big ? 'button.chip.gd-bench-big' : 'button.gd-bench-btn',
      {
        type: 'button',
        class: hero.benched ? 'on' : null,
        title,
        'aria-label': title,
        'aria-pressed': hero.benched ? 'true' : 'false',
        on: {
          click: (e) => {
            e.stopPropagation();
            this.quickBench(hero);
          },
          // Enter / Space press this button, not the card under it (Esc still closes the guild)
          keydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          },
        },
      },
      big ? `🪑 ${hero.benched ? t('guild.bench.unbenchShort') : t('guild.bench.benchShort')}` : '🪑',
    );
  }

  // the quick bench: the card changes at once, in place (no re-deal, no re-sort), and the save follows behind,
  // one PUT at a time in the order of the presses (PUT {bench} merges into the saved policy)
  async quickBench(hero) {
    if (!this.savedBench()) {
      try {
        await this.need({ req: ['policy'] });
      } catch {
        /* the roster's own bench is used */
      }
    }
    const siblings = this.models().filter((m) => provOf(m.modelRef) === provOf(hero.key)).map((m) => m.modelRef);
    const next = benchToggle(this.savedBench() || [], hero.key, siblings);
    this.setBenchLocal(next);
    const on = onBench(next, hero.key);
    if (!on && this.cache.roster && Array.isArray(this.cache.roster.models)) for (const m of this.cache.roster.models) if (m.modelRef === hero.key) m.autoBench = false;
    this.sound(on ? 'deny' : 'equip');
    this.toast(t(on ? 'guild.bench.onDone' : 'guild.bench.offDone', { name: hero.name }), on ? BENCH_COLOR : '#4fffb0');
    this.refreshHeroesInPlace();
    this.benchChain = (this.benchChain || Promise.resolve()).then(async () => {
      try {
        const r = await this.put(`${API}/policy`, { bench: next });
        // the newest press wins: a later toggle already changed the local bench, so only the rest is taken
        this.cache.policy = r && r.rules ? { ...r, bench: this.savedBench() || r.bench } : this.cache.policy;
        this.onChanged('policy', this.cache.policy);
      } catch (err) {
        this.sound('deny');
        this.toast(t('guild.bench.failed', { error: err.message }), '#ff4f5e');
        // back to what the server has
        delete this.cache.policy;
        try {
          await this.need({ req: ['policy'] });
        } catch {
          /* shown as it was */
        }
        this.refreshHeroesInPlace();
      }
    });
  }

  // the bench in memory (and in an open POLICY draft, not counted as a change there)
  setBenchLocal(bench) {
    this.cache.policy = { ...(this.cache.policy || {}), bench };
    const d = this.drafts.policy;
    if (d) {
      d.value.bench = clone(bench);
      const base = JSON.parse(d.base);
      base.bench = clone(bench);
      d.base = JSON.stringify(base);
    }
  }

  // every hero card rebuilt where it is, without the deal-in animation and without sorting again (a bench
  // change must not shuffle or replay the grid); the detail view is drawn again, its animations off
  refreshHeroesInPlace() {
    if (!this.isOpen || this.tab !== 'heroes') return;
    if (this.ui.detail) {
      this.rerender();
      for (const e of this.body.querySelectorAll('.gd-detail, .gd-meter i, .gd-pip')) e.style.animation = 'none';
      return;
    }
    const all = this.heroes();
    const types = this.types();
    this.oldGroups = this.foldGroups(all.models);
    const byKey = new Map([...all.models, ...all.profiles].map((x) => [`${x.kind}:${x.key}`, x]));
    for (const el of this.body.querySelectorAll('.gd-hero[data-hk]')) {
      const hero = byKey.get(el.dataset.hk);
      if (!hero) continue;
      const old = el.dataset.of ? byKey.get(`model:${el.dataset.of}`) || null : null;
      const fresh = this.heroCard(hero, types, el.dataset.medal || null, Number(el.dataset.i) || 0, { old });
      fresh.classList.add('static');
      el.replaceWith(fresh);
    }
  }

  statsRecent(hero) {
    const s = this.cache.stats;
    if (!s) return null;
    const group = hero.kind === 'model' ? s.models : s.profiles;
    return recentOf(group && group[hero.key]);
  }

  async resetStats(hero) {
    try {
      await this.put(`${API}/stats${hero ? `?modelRef=${encodeURIComponent(hero.key)}` : ''}`, undefined, 'DELETE');
      if (this.demo) {
        const r = this.cache.roster;
        const empty = () => ({ level: 0, total: { n: 0, ok: 0 }, byType: {} });
        for (const m of r.models) if (!hero || m.modelRef === hero.key) m.stats = empty();
        if (!hero) for (const p of r.profiles) p.stats = empty();
      } else {
        delete this.cache.roster;
        delete this.cache.stats;
        await this.need(NEEDS.heroes);
      }
      this.sound('deny');
      this.toast(hero ? t('guild.heroes.resetDone', { name: hero.name }) : t('guild.heroes.resetAllDone'), '#4fffb0');
      this.onChanged('stats', { modelRef: hero ? hero.key : null });
      if (this.isOpen && this.tab === 'heroes') this.rerender();
    } catch (err) {
      this.toast(t('guild.heroes.resetFailed', { error: err.message }), '#ff4f5e');
    }
  }

  // ════════════════════════════════════════════════════════════════════
  // PROFILES
  // ════════════════════════════════════════════════════════════════════
  checkProfiles(v) {
    const errs = [];
    const seen = new Set();
    if (!v.profiles.length) errs.push(t('guild.prof.err.none'));
    if (v.profiles.length > 24) errs.push(t('guild.prof.err.many'));
    v.profiles.forEach((p, i) => {
      const name = p.name || p.id || `#${i + 1}`;
      if (!PROFILE_ID.test(p.id || '')) errs.push(t('guild.prof.err.id', { name }));
      else if (seen.has(p.id)) errs.push(t('guild.prof.err.idTaken', { id: p.id }));
      seen.add(p.id);
      if (!String(p.name || '').trim()) errs.push(t('guild.prof.err.name', { id: p.id || `#${i + 1}` }));
    });
    if (v.profiles.length && !v.profiles.some((p) => p.id === v.defaultWorker)) errs.push(t('guild.prof.err.default'));
    return errs;
  }

  renderProfiles() {
    const src = this.cache.profiles || {};
    const norm = (p) => ({ id: '', name: '', icon: '🗡', modelRef: null, effort: null, permission: 'inherit', rolePrompt: '', goodAt: [], maxSteps: null, timeoutMs: null, tools: true, equipments: [], ...p });
    const d = this.draft('profiles', () => ({ defaultWorker: src.defaultWorker || 'default', profiles: (src.profiles || []).map(norm) }));
    const v = d.value;
    if (this.ui.profIdx >= v.profiles.length) this.ui.profIdx = Math.max(0, v.profiles.length - 1);
    const touch = () => this.touch('profiles');

    const list = h('div.gd-list', { 'data-keep-scroll': 'prof' });
    const items = [];
    v.profiles.forEach((p, i) => {
      const item = h(
        'button.gd-li',
        {
          type: 'button',
          class: i === this.ui.profIdx ? 'on' : null,
          on: {
            click: () => {
              this.ui.profIdx = i;
              this.tick();
              this.rerender();
            },
          },
        },
        h('span.gd-li-ico', p.icon || '🗡'),
        h('span.gd-li-text', h('b', p.name || p.id), h('small', this.modelLabel(p.modelRef))),
        p.id === v.defaultWorker ? h('span.gd-li-star', { title: t('guild.prof.default') }, '★') : null,
      );
      items[i] = item;
      list.append(item);
    });
    list.append(h('button.gd-add', { type: 'button', disabled: v.profiles.length >= 24, on: { click: () => this.addProfile() } }, `+ ${t('guild.prof.add')}`));

    const ed = h('div.gd-editor');
    const p = v.profiles[this.ui.profIdx];
    if (!p) ed.append(h('div.gd-empty', t('guild.prof.none')));
    else {
      const item = items[this.ui.profIdx];
      const isNew = this.newProfiles.has(p);
      const isDefault = p.id === v.defaultWorker;
      const icoBig = h('span.gd-ed-ico', p.icon || '🗡');
      const titleOut = h('b', p.name || p.id);
      const idOut = h('code', p.id);
      const del = this.armButton(
        `🗑 ${t('guild.delete')}`,
        t('guild.deleteConfirm'),
        () => {
          v.profiles.splice(this.ui.profIdx, 1);
          this.ui.profIdx = Math.max(0, this.ui.profIdx - 1);
          touch();
          this.rerender();
        },
        { disabled: isDefault, title: isDefault ? t('guild.prof.cantDeleteDefault') : null },
      );
      ed.append(
        h(
          'div.gd-ed-head',
          icoBig,
          h('div.gd-ed-title', titleOut, idOut),
          isDefault
            ? h('span.gd-star-badge', { title: t('guild.prof.defaultHelp') }, `★ ${t('guild.prof.default')}`)
            : h(
                'button.chip.gd-mkdef',
                {
                  type: 'button',
                  title: t('guild.prof.defaultHelp'),
                  on: {
                    click: () => {
                      v.defaultWorker = p.id;
                      touch();
                      this.sound('equip');
                      this.rerender();
                    },
                  },
                },
                `☆ ${t('guild.prof.makeDefault')}`,
              ),
          del,
        ),
      );
      const form = h('div.gd-form');
      form.append(
        field(
          t('guild.prof.name'),
          this.input(
            p.name,
            (val) => {
              p.name = val;
              titleOut.textContent = item.querySelector('b').textContent = val || p.id;
              touch();
            },
            { fid: 'p.name', placeholder: t('guild.prof.namePh'), maxLength: 40 },
          ),
        ),
      );
      if (isNew) {
        form.append(
          field(
            t('guild.prof.id'),
            this.input(
              p.id,
              (val) => {
                const old = p.id;
                p.id = val.trim();
                if (v.defaultWorker === old) v.defaultWorker = p.id;
                idOut.textContent = p.id;
                touch();
              },
              { fid: 'p.id', mono: true, maxLength: 32 },
            ),
            t('guild.prof.idHelp'),
          ),
        );
      } else form.append(field(t('guild.prof.id'), h('code.gd-idfixed', p.id), t('guild.prof.idLocked')));
      const picks = iconPicker(
        p.icon,
        (code) => {
          p.icon = code;
          icoBig.textContent = item.querySelector('.gd-li-ico').textContent = p.icon;
          touch();
        },
        t('guild.prof.icon'),
        () => this.tick(),
      );
      form.append(field(t('guild.prof.icon'), picks, null, true));

      // model (grouped by provider; models that aren't ready can't be picked)
      const models = this.models();
      const groups = [];
      for (const m of models) {
        const g = m.providerLabel || String(m.modelRef).split('/')[0];
        let grp = groups.find((x) => x.group === g);
        if (!grp) groups.push((grp = { group: g, items: [] }));
        grp.items.push({ value: m.modelRef, label: m.ready === false ? `${m.label} — ${m.reason || t('guild.heroes.notReady')}` : m.label, disabled: m.ready === false && m.modelRef !== p.modelRef });
      }
      const opts = [{ value: '', label: `↺ ${t('guild.sessionModel')}` }, ...groups];
      if (p.modelRef && !models.some((m) => m.modelRef === p.modelRef)) opts.push({ value: p.modelRef, label: t('guild.prof.unknownModel', { ref: p.modelRef }) });
      form.append(
        field(
          t('guild.prof.model'),
          select(opts, p.modelRef || '', (val) => {
            p.modelRef = val || null;
            const m = models.find((x) => x.modelRef === p.modelRef);
            if (!m || !(m.efforts || []).includes(p.effort)) p.effort = null;
            touch();
            this.rerender();
          }),
          models.length ? t('guild.prof.modelHelp') : t('guild.prof.noRoster'),
        ),
      );
      const m = models.find((x) => x.modelRef === p.modelRef);
      const efforts = (m && m.efforts) || [];
      form.append(
        field(
          t('guild.prof.effort'),
          select(
            [{ value: '', label: t('guild.default') }, ...efforts.map((e) => ({ value: e, label: `◎ ${e}` }))],
            p.effort || '',
            (val) => {
              p.effort = val || null;
              touch();
            },
            'gd-select',
            { disabled: !efforts.length },
          ),
          efforts.length ? t('guild.prof.effortHelp') : p.modelRef ? t('guild.prof.noEffort') : t('guild.prof.effortPickModel'),
        ),
      );
      const perms = [{ value: 'inherit', label: `↺ ${t('guild.perm.inherit')}`, title: t('guild.perm.inheritHelp') }, ...PERMS.filter((x) => x.id !== 'full').map((x) => ({ value: x.id, label: `${x.icon} ${x.label}`, title: x.help }))];
      form.append(
        field(
          t('guild.prof.perm'),
          this.seg(perms, p.permission || 'inherit', (val) => {
            p.permission = val;
            touch();
          }),
          t('guild.prof.permHelp'),
          true,
        ),
      );
      const chips = h('div.gd-chips');
      for (const tp of this.types()) {
        const on = (p.goodAt || []).includes(tp.id);
        const c = h('button.gd-chipt', { type: 'button', class: on ? 'on' : null, style: { '--c': tp.color || '#a37bff' }, 'aria-pressed': on ? 'true' : 'false' }, h('i', tp.icon), typeLabel(tp));
        c.addEventListener('click', () => {
          const cur = (p.goodAt || []).slice();
          const i = cur.indexOf(tp.id);
          if (i >= 0) cur.splice(i, 1);
          else cur.push(tp.id);
          p.goodAt = cur;
          c.classList.toggle('on', i < 0);
          c.setAttribute('aria-pressed', i < 0 ? 'true' : 'false');
          this.tick();
          touch();
        });
        chips.append(c);
      }
      form.append(field(t('guild.prof.goodAt'), chips, t('guild.prof.goodAtHelp'), true));
      // its own equipment: a worker with this profile wears these instead of the session's
      const kit = this.equipStore ? this.equipStore.list : [];
      if (kit.length) {
        const eq = h('div.gd-chips');
        for (const e of kit) {
          const on = (p.equipments || []).includes(e.id);
          const c = h('button.gd-chipt', { type: 'button', class: on ? 'on' : null, style: { '--c': e.color || '#ff8c32' }, 'aria-pressed': on ? 'true' : 'false', title: t('guild.eq.weight', { w: e.weight }) }, h('i', equipGlyph(e.icon)), e.name);
          c.addEventListener('click', () => {
            const cur = (p.equipments || []).slice();
            const i = cur.indexOf(e.id);
            if (i >= 0) cur.splice(i, 1);
            else cur.push(e.id);
            p.equipments = cur;
            c.classList.toggle('on', i < 0);
            c.setAttribute('aria-pressed', i < 0 ? 'true' : 'false');
            this.tick();
            touch();
          });
          eq.append(c);
        }
        form.append(field(t('guild.prof.equip'), eq, t('guild.prof.equipHelp'), true));
      }
      form.append(
        h(
          'div.gd-form3',
          field(
            t('guild.prof.maxSteps'),
            this.stepper(p.maxSteps, { min: 1, max: 50, allowEmpty: true, start: 20, placeholder: t('guild.default'), fid: 'p.steps' }, (n) => {
              p.maxSteps = n;
              touch();
            }),
            t('guild.prof.maxStepsHelp'),
          ),
          field(
            t('guild.prof.timeout'),
            this.stepper(p.timeoutMs ? Math.max(1, Math.round(p.timeoutMs / 60000)) : null, { min: 1, max: 1440, allowEmpty: true, start: 15, placeholder: t('guild.none'), suffix: t('guild.min'), fid: 'p.timeout' }, (n) => {
              p.timeoutMs = n ? n * 60000 : null;
              touch();
            }),
            t('guild.prof.timeoutHelp'),
          ),
          field(
            t('guild.prof.tools'),
            this.toggle(p.tools !== false, (on) => {
              p.tools = on;
              touch();
            }),
            t('guild.prof.toolsHelp'),
          ),
        ),
      );
      form.append(
        field(
          t('guild.prof.role'),
          this.textarea(
            p.rolePrompt,
            (val) => {
              p.rolePrompt = val;
              touch();
            },
            { fid: 'p.role', rows: 4, placeholder: t('guild.prof.rolePh'), maxLength: 4000 },
          ),
          t('guild.prof.roleHelp'),
          true,
        ),
      );
      ed.append(form);
    }
    this.body.append(h('div.gd-split', list, ed));
    this.saveBar('profiles', () => this.saveProfiles());
  }

  addProfile() {
    const v = this.drafts.profiles.value;
    let n = v.profiles.length + 1;
    let id = `hero-${n}`;
    while (v.profiles.some((p) => p.id === id)) id = `hero-${++n}`;
    const p = { id, name: t('guild.prof.newName', { n }), icon: '🛡', modelRef: null, effort: null, permission: 'inherit', rolePrompt: '', goodAt: [], maxSteps: null, timeoutMs: null, tools: true };
    this.newProfiles.add(p);
    v.profiles.push(p);
    this.ui.profIdx = v.profiles.length - 1;
    this.touch('profiles');
    this.sound('equip');
    this.rerender();
    const name = this.card.querySelector('[data-fid="p.name"]');
    if (name) {
      name.focus();
      name.select();
    }
  }

  async saveProfiles() {
    const v = clone(this.drafts.profiles.value);
    const r = await this.put(`${API}/profiles`, v);
    const saved = r && Array.isArray(r.profiles) ? r : v;
    this.cache.profiles = saved;
    delete this.drafts.profiles;
    // the roster lists profiles too: patch it now, refetch it on the next visit
    const roster = this.cache.roster;
    if (roster) {
      const old = new Map((roster.profiles || []).map((x) => [x.id, x.stats]));
      roster.profiles = saved.profiles.map((x) => ({ ...x, stats: old.get(x.id) || { level: 0, total: { n: 0, ok: 0 }, byType: {} } }));
      roster.defaultWorker = saved.defaultWorker;
    }
    this.stale.add('roster');
    this.onChanged('profiles', saved);
  }

  // ════════════════════════════════════════════════════════════════════
  // POLICY
  // ════════════════════════════════════════════════════════════════════
  renderPolicy() {
    const src = this.cache.policy || {};
    const d = this.draft('policy', () => ({ v: 1, pool: 'all-ready', explore: 0.25, maxExplorePerRun: 1, exploreWrites: true, ...clone(src), bench: Array.isArray(src.bench) ? src.bench.slice() : [], rules: { '*': { prefer: [], strategy: 'best', allowOthers: true }, ...(src.rules || {}) } }));
    const p = d.value;
    const touch = () => this.touch('policy');
    this.body.append(sec(t('guild.pol.global'), t('guild.pol.globalHelp')));
    this.body.append(
      row(
        t('guild.pol.pool'),
        t('guild.pol.poolHelp'),
        this.seg(
          [
            { value: 'all-ready', label: t('guild.pol.poolAll'), title: t('guild.pol.poolAllHelp') },
            { value: 'profiles', label: t('guild.pol.poolProfiles'), title: t('guild.pol.poolProfilesHelp') },
          ],
          p.pool,
          (val) => {
            p.pool = val;
            touch();
          },
        ),
      ),
    );
    const out = h('output', pct(p.explore));
    const range = h('input', { type: 'range', min: 0, max: 1, step: 0.05, 'aria-label': t('guild.pol.explore') });
    range.value = String(p.explore);
    range.addEventListener('input', () => {
      p.explore = Math.round(Number(range.value) * 100) / 100;
      out.textContent = pct(p.explore);
      touch();
    });
    this.body.append(row(t('guild.pol.explore'), t('guild.pol.exploreHelp'), h('div.gd-slider', h('small', t('guild.pol.exploreLow')), range, h('small', t('guild.pol.exploreHigh')), out)));
    this.body.append(
      row(
        t('guild.pol.maxExplore'),
        t('guild.pol.maxExploreHelp'),
        this.stepper(p.maxExplorePerRun, { min: 0, max: 6, fid: 'pol.maxExplore' }, (n) => {
          p.maxExplorePerRun = n;
          touch();
        }),
      ),
    );
    this.body.append(
      row(
        t('guild.pol.exploreWrites'),
        t('guild.pol.exploreWritesHelp'),
        this.toggle(p.exploreWrites !== false, (on) => {
          p.exploreWrites = on;
          touch();
        }),
      ),
    );
    this.renderBench(p);
    this.body.append(sec(t('guild.pol.rules'), t('guild.pol.rulesHelp')));
    this.body.append(h('div.gd-legend-line', STRATS.map((s) => h('span', h('b', t(`guild.strat.${s}`)), ` ${t(`guild.strat.${s}.help`)}`))));
    const rules = h('div.gd-rules');
    rules.append(this.ruleRow(p, '*', null));
    for (const tp of this.types()) rules.append(this.ruleRow(p, tp.id, tp));
    // rules for types the catalog no longer has: shown so they can be cleared
    for (const id of Object.keys(p.rules)) if (id !== '*' && !this.types().some((x) => x.id === id)) rules.append(this.ruleRow(p, id, { id, icon: '❔', color: '#ff8a3d', label: id }));
    this.body.append(rules);
    if (!this.savedProfiles().length) this.body.append(h('div.opt-note', t('guild.pol.noProfiles')));
    this.saveBar('policy', () => this.savePolicy());
  }

  // 🪑 BENCH: models grouped by provider; a chip per model and a "whole provider" switch
  renderBench(p) {
    const set = (next) => {
      p.bench = next;
      this.touch('policy');
      this.rerender();
    };
    this.body.append(sec(`🪑 ${t('guild.bench.title')}`, t('guild.bench.help')));
    const models = this.models();
    const groups = new Map();
    for (const m of models) {
      const prov = provOf(m.modelRef);
      if (!groups.has(prov)) groups.set(prov, { label: m.providerLabel || prov, models: [] });
      groups.get(prov).models.push(m);
    }
    const box = h('div.gd-bench');
    for (const [prov, g] of groups) {
      const refs = g.models.map((m) => m.modelRef);
      const whole = p.bench.includes(`${prov}/*`);
      const n = refs.filter((ref) => onBench(p.bench, ref)).length;
      const chips = h('div.gd-chips');
      for (const m of g.models) {
        const on = onBench(p.bench, m.modelRef);
        const notReady = m.ready === false ? ` · ⛔ ${m.reason || t('guild.heroes.notReady')}` : '';
        chips.append(
          h(
            'button.gd-chipt.gd-bchip',
            {
              type: 'button',
              class: `${on ? 'on' : ''}${m.ready === false ? ' nr' : ''}`,
              style: { '--c': BENCH_COLOR },
              'aria-pressed': on ? 'true' : 'false',
              title: `${m.modelRef} · ${t(on ? 'guild.bench.chipOn' : 'guild.bench.chipOff')}${notReady}`,
              on: {
                click: () => {
                  this.tick();
                  set(benchToggle(p.bench, m.modelRef, refs));
                },
              },
            },
            h('i', on ? '🪑' : '○'),
            m.label || m.modelRef,
          ),
        );
      }
      const head = h(
        'div.gd-bench-head',
        h('b', g.label),
        h('small.gd-bench-n', t('guild.bench.count', { n, total: refs.length })),
        h('span.gd-spacer'),
        h('div.gd-bench-all', { title: t('guild.bench.wholeHelp') }, h('small', `🪑 ${t('guild.bench.whole')}`), this.toggle(whole, (on) => set(benchProvider(p.bench, prov, on)))),
      );
      box.append(h('div.gd-bench-group', { class: whole ? 'whole' : n ? 'some' : null }, head, chips));
    }
    // entries for models (or providers) the roster does not list: shown so they can be removed
    const known = new Set(models.map((m) => m.modelRef));
    const extra = p.bench.filter((x) => (x.endsWith('/*') ? !groups.has(provOf(x)) : !known.has(x)));
    if (extra.length) {
      const chips = extra.map((x) =>
        h(
          'button.gd-chipt.gd-bchip.on',
          {
            type: 'button',
            style: { '--c': BENCH_COLOR },
            title: t('guild.bench.unknownHelp'),
            on: {
              click: () => {
                this.tick();
                set(p.bench.filter((y) => y !== x));
              },
            },
          },
          h('i', '🪑'),
          h('code', x),
          h('b.gd-bchip-x', '✕'),
        ),
      );
      box.append(h('div.gd-bench-group.extra', h('div.gd-bench-head', h('b', t('guild.bench.unknown')), h('small', t('guild.bench.unknownHelp'))), h('div.gd-chips', chips)));
    }
    if (!models.length) box.append(h('div.opt-note', t('guild.bench.noRoster')));
    else if (!p.bench.length) box.append(h('div.gd-bench-empty', t('guild.bench.empty')));
    this.body.append(box);
  }

  checkPolicy(v) {
    const bench = Array.isArray(v.bench) ? v.bench : [];
    const errs = [];
    const bad = bench.find((x) => typeof x !== 'string' || !BENCH_REF.test(x));
    if (bad !== undefined) errs.push(t('guild.bench.err.bad', { ref: String(bad) }));
    if (bench.length > BENCH_MAX) errs.push(t('guild.bench.err.many', { max: BENCH_MAX }));
    return errs;
  }

  ruleRow(p, id, tp) {
    const touch = () => this.touch('policy');
    const rule = p.rules[id];
    const isStar = id === '*';
    const name = h('div.gd-rule-name', { style: { '--c': tp ? tp.color || '#a37bff' : '#ffe14f' } }, h('i', tp ? tp.icon : '★'), h('span', h('b', isStar ? t('guild.pol.star') : typeLabel(tp)), h('small', isStar ? t('guild.pol.starHelp') : tp.writes ? `🌿 ${t('guild.types.writes')}` : `👁 ${t('guild.types.readOnly')}`)));
    const r = h('div.gd-rule', { class: rule ? null : 'inherit' }, name);
    if (!rule) {
      r.append(
        h('span.gd-rule-inh', `↳ ${t('guild.pol.inherit')}`),
        h(
          'button.chip.mini',
          {
            type: 'button',
            on: {
              click: () => {
                p.rules[id] = { prefer: [], strategy: 'best', allowOthers: true };
                touch();
                this.tick();
                this.rerender();
              },
            },
          },
          `+ ${t('guild.pol.setRule')}`,
        ),
      );
      return r;
    }
    const strat = this.seg(
      STRATS.map((s) => ({ value: s, label: t(`guild.strat.${s}`), title: t(`guild.strat.${s}.help`) })),
      rule.strategy || 'best',
      (val) => {
        rule.strategy = val;
        touch();
        this.rerender();
      },
    );
    const prefer = Array.isArray(rule.prefer) ? rule.prefer : [];
    const setPrefer = (list) => {
      rule.prefer = list;
      touch();
      this.rerender();
    };
    const profs = this.savedProfiles();
    const list = h('div.gd-prefer');
    if (!prefer.length) list.append(h('span.gd-dim', t('guild.pol.noPrefer')));
    prefer.forEach((pid, i) => {
      const pr = profs.find((x) => x.id === pid);
      list.append(
        h(
          'span.gd-pref',
          { class: pr ? null : 'unknown', title: pr ? `🤖 ${this.modelLabel(pr.modelRef)}` : t('guild.pol.unknownProfile') },
          h('em', String(i + 1)),
          h('span', pr ? `${pr.icon || '🗡'} ${pr.name || pr.id}` : `⚠ ${pid}`),
          pr && pr.modelRef && onBench(p.bench, pr.modelRef) ? h('i.gd-pref-bench', { title: t('guild.bench.prefSkipped') }, '🪑') : null,
          h('button', { type: 'button', title: t('guild.up'), 'aria-label': t('guild.up'), disabled: i === 0, on: { click: () => setPrefer(Object.assign(prefer.slice(), { [i - 1]: prefer[i], [i]: prefer[i - 1] })) } }, '▲'),
          h('button', { type: 'button', title: t('guild.down'), 'aria-label': t('guild.down'), disabled: i === prefer.length - 1, on: { click: () => setPrefer(Object.assign(prefer.slice(), { [i + 1]: prefer[i], [i]: prefer[i + 1] })) } }, '▼'),
          h('button.x', { type: 'button', title: t('guild.remove'), 'aria-label': t('guild.remove'), on: { click: () => setPrefer(prefer.filter((_, j) => j !== i)) } }, '✕'),
        ),
      );
    });
    const avail = profs.filter((x) => !prefer.includes(x.id));
    if (avail.length && prefer.length < 12) {
      list.append(
        select(
          [{ value: '', label: `+ ${t('guild.pol.addHero')}` }, ...avail.map((x) => ({ value: x.id, label: `${x.icon || '🗡'} ${x.name || x.id}` }))],
          '',
          (val) => {
            if (!val) return;
            this.sound('equip');
            setPrefer([...prefer, val]);
          },
          'gd-select.mini',
          { 'aria-label': t('guild.pol.addHero') },
        ),
      );
    }
    const others = h(
      'div.gd-rule-others',
      { title: t('guild.pol.allowOthersHelp') },
      h('small', t('guild.pol.allowOthers')),
      this.toggle(rule.allowOthers !== false, (on) => {
        rule.allowOthers = on;
        touch();
      }),
    );
    r.append(strat, list, others);
    if (!isStar) {
      r.append(
        h(
          'button.chip.mini.gd-rule-clear',
          {
            type: 'button',
            title: t('guild.pol.clearHelp'),
            on: {
              click: () => {
                delete p.rules[id];
                touch();
                this.tick();
                this.rerender();
              },
            },
          },
          t('guild.pol.clear'),
        ),
      );
    } else r.append(h('span'));
    if (rule.strategy === 'fixed' && !prefer.length) r.append(h('div.gd-warn', `⚠ ${t('guild.pol.fixedEmpty')}`));
    if (rule.allowOthers === false && !prefer.length) r.append(h('div.gd-warn', `⚠ ${t('guild.pol.nobody')}`));
    return r;
  }

  async savePolicy() {
    const v = clone(this.drafts.policy.value);
    const r = await this.put(`${API}/policy`, v);
    this.cache.policy = r && r.rules ? r : v;
    delete this.drafts.policy;
    this.onChanged('policy', this.cache.policy);
  }

  // ════════════════════════════════════════════════════════════════════
  // TASK TYPES
  // ════════════════════════════════════════════════════════════════════
  checkTypes(v) {
    const errs = [];
    const builtin = new Set(this.types().filter((x) => x.builtin).map((x) => x.id).concat(BUILTIN_TYPES.map((x) => x.id), 'integrate'));
    const seen = new Set();
    if (v.custom.length > 24) errs.push(t('guild.types.err.many'));
    v.custom.forEach((tp, i) => {
      const name = tp.label || tp.id || `#${i + 1}`;
      if (!TYPE_ID.test(tp.id || '')) errs.push(t('guild.types.err.id', { name }));
      else if (builtin.has(tp.id) || seen.has(tp.id)) errs.push(t('guild.types.err.idTaken', { id: tp.id }));
      seen.add(tp.id);
      if (!String(tp.label || '').trim()) errs.push(t('guild.types.err.label', { id: tp.id || `#${i + 1}` }));
      if (!/^#[0-9a-f]{6}$/i.test(tp.color || '')) errs.push(t('guild.types.err.color', { name }));
    });
    return errs;
  }

  stageTag(rank, help = true) {
    return h(
      'span.gd-stage',
      { title: help ? t('guild.types.stageHelp') : null },
      h('small', t('guild.types.stage')),
      [0, 1, 2, 3, 4].map((n) => h('i', { class: n === rank ? 'on' : null }, String(n))),
    );
  }

  writesTag(writes) {
    return writes ? h('span.gd-tag.writes', { title: t('guild.types.writesHelp') }, `🌿 ${t('guild.types.writes')}`) : h('span.gd-tag.reads', { title: t('guild.types.readOnlyHelp') }, `👁 ${t('guild.types.readOnly')}`);
  }

  renderTypes() {
    const all = (this.cache.catalog && this.cache.catalog.types) || BUILTIN_TYPES;
    const builtins = all.filter((x) => x.builtin && x.id !== 'integrate' && !x.internal);
    const d = this.draft('types', () => ({ custom: all.filter((x) => !x.builtin && x.id !== 'integrate').map((x) => ({ label: '', icon: '◆', color: '#a37bff', writes: false, rank: 2, role: '', ...x })) }));
    const v = d.value;
    const touch = () => this.touch('types');
    this.body.append(sec(`🔒 ${t('guild.types.builtin')}`, t('guild.types.builtinHelp')));
    this.body.append(
      h(
        'div.gd-types',
        builtins.map((tp) =>
          h(
            'div.gd-type',
            { style: { '--c': tp.color || '#8f84b8' } },
            h('div.gd-type-ico', tp.icon),
            h('div.gd-type-main', h('div', h('b', typeLabel(tp)), h('code', tp.id)), h('div.gd-type-tags', this.writesTag(tp.writes), this.stageTag(tp.rank))),
            tp.role ? h('p.gd-type-role', { title: t('guild.types.prompt', { text: tp.role }) }, hasKey(`guild.type.role.${tp.id}`) ? t(`guild.type.role.${tp.id}`) : tp.role) : null,
          ),
        ),
      ),
    );
    this.body.append(sec(t('guild.types.custom'), t('guild.types.customHelp')));
    const list = h('div.gd-ctypes');
    if (!v.custom.length) list.append(h('div.gd-empty', t('guild.types.none')));
    v.custom.forEach((tp, i) => list.append(this.customTypeCard(v, tp, i, touch)));
    list.append(h('button.gd-add', { type: 'button', disabled: v.custom.length >= 24, on: { click: () => this.addType() } }, `+ ${t('guild.types.add')}`));
    this.body.append(list);
    this.saveBar('types', () => this.saveTypes());
  }

  customTypeCard(v, tp, i, touch) {
    const isNew = this.newTypes.has(tp);
    const card = h('div.gd-ctype', { style: { '--c': tp.color || '#a37bff' } });
    const icoOut = h('div.gd-type-ico', tp.icon || '◆');
    const idOut = h('code', tp.id);
    const del = this.armButton(`🗑 ${t('guild.delete')}`, t('guild.deleteConfirm'), () => {
      v.custom.splice(i, 1);
      touch();
      this.rerender();
    });
    const label = this.input(
      tp.label,
      (val) => {
        tp.label = val;
        touch();
      },
      { fid: `ct${i}.label`, placeholder: t('guild.types.labelPh'), maxLength: 24, cls: 'gd-input.big' },
    );
    const head = h('div.gd-ctype-head', label, isNew ? null : idOut, del);
    const colorIn = h('input.gd-color', { type: 'color', 'aria-label': t('guild.types.color'), dataset: { fid: `ct${i}.color` } });
    colorIn.value = /^#[0-9a-f]{6}$/i.test(tp.color || '') ? tp.color : '#a37bff';
    colorIn.addEventListener('input', () => {
      tp.color = colorIn.value;
      card.style.setProperty('--c', toVar(tp.color));
      touch();
    });
    const fields = h(
      'div.gd-form.gd-form4',
      isNew
        ? field(
            t('guild.types.id'),
            this.input(
              tp.id,
              (val) => {
                tp.id = val.trim();
                touch();
              },
              { fid: `ct${i}.id`, mono: true, maxLength: 24 },
            ),
            t('guild.types.idHelp'),
          )
        : null,
      field(
        t('guild.types.icon'),
        iconPicker(
          tp.icon,
          (code) => {
            tp.icon = code;
            icoOut.textContent = tp.icon;
            touch();
          },
          t('guild.types.icon'),
          () => this.tick(),
        ),
        null,
        true,
      ),
      field(t('guild.types.color'), colorIn),
      field(
        t('guild.types.writesField'),
        this.toggle(tp.writes, (on) => {
          tp.writes = on;
          touch();
        }),
        t('guild.types.writesHelp'),
      ),
      field(
        t('guild.types.stage'),
        this.seg(
          [0, 1, 2, 3, 4].map((n) => ({ value: n, label: String(n) })),
          tp.rank,
          (n) => {
            tp.rank = n;
            touch();
          },
          'stage',
        ),
        t('guild.types.stageHelp'),
      ),
      field(
        t('guild.types.role'),
        this.textarea(
          tp.role,
          (val) => {
            tp.role = val;
            touch();
          },
          { fid: `ct${i}.role`, rows: 2, placeholder: t('guild.types.rolePh'), maxLength: 1200 },
        ),
        t('guild.types.roleHelp'),
        true,
      ),
    );
    card.append(icoOut, h('div.gd-ctype-main', head, fields));
    return card;
  }

  addType() {
    const v = this.drafts.types.value;
    let n = v.custom.length + 1;
    let id = `custom-${n}`;
    while (v.custom.some((x) => x.id === id)) id = `custom-${++n}`;
    const tp = { id, label: t('guild.types.newLabel'), icon: '◆', color: '#a37bff', writes: false, rank: 2, role: '' };
    this.newTypes.add(tp);
    v.custom.push(tp);
    this.touch('types');
    this.sound('equip');
    this.rerender();
    const inp = this.card.querySelector(`[data-fid="ct${v.custom.length - 1}.label"]`);
    if (inp) {
      inp.scrollIntoView({ block: 'center' });
      inp.focus();
      inp.select();
    }
  }

  async saveTypes() {
    const custom = clone(this.drafts.types.value.custom).map((x) => {
      delete x.builtin;
      return x;
    });
    const r = await this.put(`${API}/catalog`, { custom });
    const builtins = ((this.cache.catalog && this.cache.catalog.types) || BUILTIN_TYPES).filter((x) => x.builtin);
    if (r && Array.isArray(r.types)) this.cache.catalog = r;
    else {
      const saved = r && Array.isArray(r.custom) ? r.custom : Array.isArray(r) ? r : custom;
      this.cache.catalog = { types: [...builtins, ...saved.map((x) => ({ ...x, builtin: false }))] };
    }
    delete this.drafts.types;
    if (this.cache.roster) this.cache.roster.types = this.cache.catalog.types;
    this.stale.add('roster');
    this.onChanged('catalog', this.cache.catalog);
  }

  // ════════════════════════════════════════════════════════════════════
  // WORKFLOWS
  // ════════════════════════════════════════════════════════════════════
  serverWorkflows() {
    return (this.cache.workflows && this.cache.workflows.workflows) || [];
  }

  flowIcons(wf) {
    const phases = wf && Array.isArray(wf.phases) ? wf.phases : [];
    return phases
      .filter((ph) => ph && typeof ph === 'object')
      .map((ph) => (Array.isArray(ph.tasks) ? ph.tasks : []).map((tk) => `${this.typeOf(tk && tk.type).icon}${countOf(tk) > 1 ? `×${countOf(tk)}` : ''}`).join(''))
      .join(' › ');
  }

  flowStrip(wf) {
    const phases = wf && Array.isArray(wf.phases) ? wf.phases : [];
    const out = [];
    const arrow = () => h('span.gd-flow-arrow', '➜');
    phases.forEach((ph, i) => {
      if (!ph || typeof ph !== 'object') return;
      if (out.length) out.push(arrow());
      const tasks = (Array.isArray(ph.tasks) ? ph.tasks : []).filter((x) => x && typeof x === 'object');
      out.push(
        h(
          'div.gd-flow-ph',
          { style: { '--pc': PHASE_COLORS[i % PHASE_COLORS.length], '--i': i } },
          h('b', ph.title || ph.id || `#${i + 1}`),
          h(
            'div',
            tasks.map((tk) => {
              const tp = this.typeOf(tk.type);
              return h('span.gd-flow-t', { style: { '--c': tp.color || '#8f84b8' }, title: `${tk.key || '?'} · ${typeLabel(tp)}${tk.profile ? ` · ${tk.profile}` : ''}` }, tp.icon || '❔', countOf(tk) > 1 ? h('small', `×${countOf(tk)}`) : null);
            }),
          ),
        ),
      );
    });
    // the engine always adds these two at the end
    out.push(arrow(), h('div.gd-flow-ph.auto', { title: t('guild.wf.autoHelp') }, h('b', t('guild.wf.autoReview')), h('div', h('span.gd-flow-t', '⚖'))), arrow(), h('div.gd-flow-ph.auto', { title: t('guild.wf.autoHelp') }, h('b', t('guild.wf.autoMerge')), h('div', h('span.gd-flow-t', '⛙'))));
    return out;
  }

  wfCheck(key) {
    const d = this.drafts[key];
    if (!d) return { errors: [], warnings: [] };
    const txt = this.ui.wfMode[key] === 'json' ? this.ui.wfJson[key] : null;
    if (txt != null) {
      try {
        JSON.parse(txt);
      } catch (err) {
        return { errors: [t('guild.wf.err.json', { error: err.message })], warnings: [] };
      }
    }
    const server = this.serverWorkflows();
    const others = Object.keys(this.drafts).filter((k) => k !== key && k.startsWith('wf:new'));
    // a new one's full id: "project:<id>" when it goes into this repository
    const full = (dr) => `${dr.dest === 'project' ? 'project:' : ''}${dr.value && dr.value.id}`;
    return checkWorkflow(d.value, {
      typeIds: new Set(this.types().map((x) => x.id)),
      profileIds: this.savedProfiles().length ? new Set(this.savedProfiles().map((p) => p.id)) : null,
      idProblem: (id) => {
        if (!d.isNew) return id !== d.origId ? t('guild.wf.err.idChanged', { id: d.origId }) : null;
        if (!WORKFLOW_ID.test(String(id || ''))) return t('guild.wf.err.id');
        if (server.some((w) => w.id === full(d)) || others.some((k) => full(this.drafts[k]) === full(d))) return t('guild.wf.err.idTaken', { id });
        return null;
      },
    });
  }

  // "2 phases · 4 tasks" (a task with count 3 is 3 tasks)
  wfCounts(wf) {
    const phases = wf && Array.isArray(wf.phases) ? wf.phases.length : 0;
    return t('guild.wf.counts', { p: phases, n: allTasks(wf).reduce((s, x) => s + countOf(x), 0) });
  }

  // where a workflow's file is, in words (the full path is the tooltip)
  wfWhere(id, source) {
    const bare = String(id || '').replace(/^project:/, '') || '…';
    return source === 'project' ? t('guild.wf.whereProject', { file: `.crunch-code/workflows/${bare}.json` }) : t('guild.wf.whereGlobal', { file: `orchestrator/workflows/${bare}.json` });
  }

  renderWorkflows() {
    const items = this.serverWorkflows().map((w) => ({ key: `wf:${w.id}`, wf: w, ro: !!w.readOnly, source: w.source === 'project' ? 'project' : 'global', file: w.file || '' }));
    for (const k of Object.keys(this.drafts)) if (k.startsWith('wf:new')) items.push({ key: k, wf: this.drafts[k].value, ro: false, source: this.drafts[k].dest === 'project' ? 'project' : 'global', isNew: true });
    if (!items.some((x) => x.key === this.ui.wfSel)) this.ui.wfSel = items[0] ? items[0].key : null;

    const list = h('div.gd-list', { 'data-keep-scroll': 'wf' });
    list.append(h('button.gd-add', { type: 'button', on: { click: () => this.newWorkflow() } }, `+ ${t('guild.wf.add')}`));
    for (const src of ['global', 'project']) {
      const group = items.filter((x) => x.source === src);
      if (!group.length && src === 'project') continue;
      list.append(h('div.gd-li-group', { title: src === 'project' ? t('guild.wf.projectHelp') : t('guild.wf.globalHelp') }, src === 'project' ? `📁 ${t('guild.wf.project')}` : t('guild.wf.global')));
      if (!group.length) list.append(h('div.gd-dim.gd-li-none', t('guild.wf.noneGlobal')));
      for (const it of group) {
        const shown = this.drafts[it.key] ? this.drafts[it.key].value : it.wf;
        const sel = it.key === this.ui.wfSel;
        list.append(
          h(
            'button.gd-li',
            {
              type: 'button',
              class: `${sel ? 'on' : ''} ${it.ro ? 'ro' : ''}`,
              on: {
                click: () => {
                  this.ui.wfSel = it.key;
                  this.tick();
                  this.rerender();
                },
              },
            },
            h('span.gd-li-ico', it.ro ? '🔒' : it.isNew ? '✦' : '🗺'),
            h(
              'span.gd-li-text',
              h('b', { 'data-bind': sel ? 'wf-title' : null }, (shown && shown.title) || (shown && shown.id) || t('guild.wf.untitled')),
              h('small', { 'data-bind': sel ? 'wf-flow' : null }, this.flowIcons(shown)),
              h('small.gd-li-meta', { 'data-bind': sel ? 'wf-meta' : null }, this.wfCounts(shown)),
              shown && shown.description ? h('small.gd-li-desc', { title: shown.description }, shown.description) : null,
            ),
            this.isDirty(it.key) ? h('span.gd-li-dot', { title: t('guild.unsaved') }, '●') : null,
          ),
        );
      }
    }
    const ed = h('div.gd-editor.gd-wfed');
    const it = items.find((x) => x.key === this.ui.wfSel);
    if (it) this.wfEditor(ed, it);
    else ed.append(h('div.gd-empty', t('guild.wf.none')));
    this.body.append(h('div.gd-split', list, ed));
  }

  wfEditor(ed, it) {
    const key = it.key;
    const ro = it.ro;
    const d = ro ? { value: stripWf(it.wf) } : this.draft(key, () => stripWf(it.wf));
    if (!ro && !d.isNew && d.origId == null) d.origId = d.value.id;
    if (!isFormable(d.value)) this.ui.wfMode[key] = 'json';
    const mode = this.ui.wfMode[key] || 'form';
    if (mode === 'json' && this.ui.wfJson[key] == null) this.ui.wfJson[key] = JSON.stringify(d.value, null, 2);
    const wf = d.value;

    const titleOut = h('b', wf.title || t('guild.wf.untitled'));
    const idOut = h('code', wf.id || '—');
    const flow = h('div.gd-flow', this.flowStrip(wf));
    const valid = h('div.gd-valid', { role: 'status' });
    const where = h('div.gd-wf-where', { title: it.file || '' }, this.wfWhere(wf.id, it.source));
    // "Start a PARTY with this workflow": the saved one, in the session open now (not GameMaster's: it has no lever)
    const useBtn = it.isNew ? null : h('button.chip.mini.gd-wf-use', { type: 'button', on: { click: () => this.onUseWorkflow && this.onUseWorkflow(it.wf.id) } }, `⚔ ${t('guild.wf.use')}`);
    const syncUse = () => {
      if (!useBtn) return;
      const s = this.getSession() || {};
      const why = this.demo || !this.onUseWorkflow ? t('guild.wf.useDemo') : !s.id || s.kind === 'gm' ? t('guild.wf.useNoSession') : this.isDirty(key) ? t('guild.wf.useSaveFirst') : '';
      useBtn.disabled = !!why;
      useBtn.title = why || t('guild.wf.useHelp');
    };
    let jsonTa = null;
    let prev = null;
    const paint = () => {
      const cur = ro ? d.value : this.drafts[key] ? this.drafts[key].value : d.value;
      flow.replaceChildren(...this.flowStrip(cur));
      const title = (cur && cur.title) || t('guild.wf.untitled');
      titleOut.textContent = title;
      const bound = this.body.querySelector('[data-bind="wf-title"]');
      if (bound) bound.textContent = title;
      const boundFlow = this.body.querySelector('[data-bind="wf-flow"]');
      if (boundFlow) boundFlow.textContent = this.flowIcons(cur);
      const boundMeta = this.body.querySelector('[data-bind="wf-meta"]');
      if (boundMeta) boundMeta.textContent = this.wfCounts(cur);
      idOut.textContent = (cur && cur.id) || '—';
      where.textContent = this.wfWhere(cur && cur.id, it.isNew ? (d.dest === 'project' ? 'project' : 'global') : it.source);
      syncUse();
      if (ro) return;
      const { errors, warnings } = this.wfCheck(key);
      valid.className = `gd-valid${errors.length ? ' bad' : warnings.length ? ' warn' : ' ok'}`;
      valid.replaceChildren(...(errors.length || warnings.length ? [...errors.map((e) => h('div.e', `✗ ${e}`)), ...warnings.map((w) => h('div.w', `⚠ ${w}`))] : [h('div', `✓ ${t('guild.wf.valid')}`)]));
      if (jsonTa) jsonTa.classList.toggle('bad', errors.length > 0);
    };
    const live = () => {
      if (!ro) this.touch(key);
      paint();
      if (prev) prev.refresh();
    };

    const head = h(
      'div.gd-ed-head',
      h('span.gd-ed-ico', ro ? '🔒' : '🗺'),
      h('div.gd-ed-title', titleOut, idOut),
      ro
        ? h('span.gd-tag.ro', { title: t('guild.wf.projectHelp') }, `🔒 ${t('guild.wf.readOnly')}`)
        : it.isNew
          ? h('span.gd-tag', `✦ ${t('guild.wf.newTag')}`)
          : h('span.gd-tag', { title: it.source === 'project' ? t('guild.wf.projectHelp') : t('guild.wf.globalHelp') }, it.source === 'project' ? t('guild.wf.project') : t('guild.wf.global')),
      this.seg(
        [
          { value: 'form', label: `☰ ${t('guild.wf.form')}` },
          { value: 'json', label: `{ } ${t('guild.wf.json')}` },
        ],
        mode,
        (m) => this.setWfMode(key, m, d, ro),
      ),
      useBtn,
      h('button.chip.mini', { type: 'button', title: t('guild.wf.duplicateHelp'), on: { click: () => this.newWorkflow(d.value) } }, `⧉ ${t('guild.wf.duplicate')}`),
      !ro && !it.isNew ? this.armButton(`🗑 ${t('guild.delete')}`, t('guild.deleteConfirm'), () => this.deleteWorkflow(key, d.origId || wf.id)) : null,
      it.isNew
        ? h(
            'button.chip.mini.danger',
            {
              type: 'button',
              on: {
                click: () => {
                  delete this.drafts[key];
                  delete this.ui.wfJson[key];
                  this.ui.wfSel = null;
                  this.tick();
                  this.rerender();
                },
              },
            },
            `✕ ${t('guild.wf.discard')}`,
          )
        : null,
    );
    ed.append(head, where, flow);
    if (ro) ed.append(h('div.opt-note', t('guild.wf.projectNote')));
    else ed.append(valid);

    if (mode === 'json') {
      jsonTa = h('textarea.gd-json', { spellcheck: false, readOnly: ro, 'aria-label': t('guild.wf.json'), dataset: { fid: `${key}.json` } });
      jsonTa.value = ro ? JSON.stringify(wf, null, 2) : this.ui.wfJson[key];
      if (!ro) {
        jsonTa.addEventListener('input', () => {
          this.ui.wfJson[key] = jsonTa.value;
          try {
            const parsed = JSON.parse(jsonTa.value);
            if (parsed && typeof parsed === 'object') d.value = parsed;
          } catch {
            /* the check shows the parse error */
          }
          live();
        });
      }
      ed.append(h('div.gd-json-help', t('guild.wf.jsonHelp')), jsonTa);
    } else {
      const form = h('div.gd-form');
      if (it.isNew) {
        // where it is saved: every repository (the data folder) or this repository (its .crunch-code/workflows, in git)
        const ws = (this.getSession() || {}).workspace;
        const dest = this.seg(
          [
            { value: 'global', label: t('guild.wf.global') },
            { value: 'project', label: t('guild.wf.project'), disabled: !ws },
          ],
          d.dest === 'project' ? 'project' : 'global',
          (v) => {
            d.dest = v;
            live();
            this.rerender();
          },
        );
        form.append(field(t('guild.wf.dest'), dest, ws ? t('guild.wf.destHelp') : t('guild.wf.destNoWs')));
        form.append(
          field(
            t('guild.wf.id'),
            this.input(
              wf.id,
              (val) => {
                wf.id = val.trim();
                live();
              },
              { fid: `${key}.id`, mono: true, maxLength: 40 },
            ),
            t('guild.wf.idHelp'),
          ),
        );
      }
      form.append(
        field(
          t('guild.wf.title'),
          this.input(
            wf.title,
            (val) => {
              wf.title = val;
              live();
            },
            { fid: `${key}.title`, placeholder: t('guild.wf.titlePh'), maxLength: 60, disabled: ro },
          ),
          null,
          !it.isNew,
        ),
      );
      form.append(
        field(
          t('guild.wf.desc'),
          this.textarea(
            wf.description,
            (val) => {
              wf.description = val;
              live();
            },
            { fid: `${key}.desc`, rows: 2, placeholder: t('guild.wf.descPh'), maxLength: 300, disabled: ro },
          ),
          null,
          true,
        ),
      );
      ed.append(form);
      const phases = h('div.gd-phases');
      wf.phases.forEach((ph, pi) => {
        if (pi) phases.append(h('div.gd-phase-arrow', '▼'));
        phases.append(this.phaseCard(wf, ph, pi, { ro, live, key }));
      });
      if (!ro) {
        phases.append(
          h(
            'button.gd-add',
            {
              type: 'button',
              disabled: wf.phases.length >= 8,
              on: {
                click: () => {
                  let n = wf.phases.length + 1;
                  while (wf.phases.some((x) => x.id === `p${n}`)) n++;
                  const type = (this.types().find((x) => x.id === 'implement') || this.types()[0] || { id: 'implement' }).id;
                  wf.phases.push({ id: `p${n}`, title: t('guild.wf.phaseN', { n: wf.phases.length + 1 }), tasks: [{ key: this.newKey(wf, type), type, count: 1, spec: null }] });
                  live();
                  this.sound('equip');
                  this.rerender();
                },
              },
            },
            `+ ${t('guild.wf.addPhase')}`,
          ),
        );
      }
      ed.append(phases);
    }
    // what a RAID makes of it for an example instruction (the server's expandWorkflow, before saving too)
    prev = this.wfPreviewBox(
      key,
      () => (ro ? d.value : this.drafts[key] ? this.drafts[key].value : d.value),
      () => (ro ? { errors: [] } : this.wfCheck(key)),
    );
    ed.append(prev);
    paint();

    if (ro) this.foot.replaceChildren(h('span.gd-hint', `🔒 ${t('guild.wf.projectFoot')}`), h('span.gd-spacer'), h('button.chip', { type: 'button', on: { click: () => this.newWorkflow(d.value) } }, `⧉ ${t('guild.wf.duplicate')}`));
    else this.saveBar(key, () => this.saveWorkflow(key));
  }

  // the preview: an example instruction, and the tasks t1… a RAID would make from it (POST workflows/preview, the
  // same expandWorkflow + normalizePlan as the RAID). getWf: the workflow as edited now; getCheck: its check
  wfPreviewBox(key, getWf, getCheck) {
    if (this.ui.wfObjective == null) this.ui.wfObjective = t('guild.wf.previewSample');
    const out = h('div.gd-wfprev-out', { role: 'status', 'aria-live': 'polite' });
    let timer = null;
    let seq = 0;
    const go = async () => {
      const my = ++seq;
      if (getCheck().errors.length) return out.replaceChildren(h('div.gd-dim', t('guild.wf.previewFix')));
      if (this.demo) return out.replaceChildren(h('div.gd-dim', t('guild.wf.previewDemo')));
      out.classList.add('busy');
      try {
        const r = await api('POST', `${API}/workflows/preview`, { workflow: stripWf(getWf()), objective: this.ui.wfObjective });
        if (my === seq) out.replaceChildren(...this.previewRows(r));
      } catch (err) {
        if (my === seq) out.replaceChildren(h('div.gd-wfprev-err', `✗ ${err.message}`));
      }
      if (my === seq) out.classList.remove('busy');
    };
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(go, 350);
    };
    const obj = this.input(
      this.ui.wfObjective,
      (val) => {
        this.ui.wfObjective = val;
        refresh();
      },
      { fid: `${key}.previewObjective`, maxLength: 300 },
    );
    const box = h('div.gd-wfprev', h('div.gd-wfprev-head', h('b', `▶ ${t('guild.wf.preview')}`), h('small', t('guild.wf.previewHelp'))), field(t('guild.wf.previewObjective'), obj, null, true), out);
    box.refresh = refresh;
    go();
    return box;
  }

  // the preview's rows: id, type, title, what it waits for, and its instructions ({{objective}} filled in)
  previewRows(r) {
    const tasks = (r && Array.isArray(r.tasks) ? r.tasks : []).filter(Boolean);
    const rows = tasks.map((tk) => {
      const tp = this.typeOf(tk.type);
      const waits = Array.isArray(tk.dependsOn) && tk.dependsOn.length ? t('guild.wf.previewWaits', { list: tk.dependsOn.join(', ') }) : t('guild.wf.previewFirst');
      return h(
        'div.gd-wfprev-task',
        { style: { '--c': tp.color || '#8f84b8' } },
        h('div.gd-wfprev-line', h('code', tk.id), h('span.gd-task-ico', { title: typeLabel(tp) }, tp.icon || '❔'), h('b', tk.title || tk.id), tk.profile ? h('span.gd-tag', tk.profile) : null, h('small.gd-dim', waits)),
        tk.spec ? h('div.gd-wfprev-spec', tk.spec) : h('div.gd-wfprev-spec.empty', t('guild.wf.previewEmpty')),
      );
    });
    if (r && r.total > tasks.length) rows.push(h('div.gd-wfprev-cut', `⚠ ${t('guild.wf.previewCut', { n: r.total - tasks.length, max: r.maxTasks })}`));
    if (!rows.length) rows.push(h('div.gd-dim', '—'));
    return rows;
  }

  newKey(wf, type) {
    const used = new Set(allTasks(wf).map((x) => x.key));
    const base = (String(type || 'k').match(/[a-z0-9]/) || ['k'])[0];
    if (!used.has(base)) return base;
    let n = 2;
    while (used.has(`${base}${n}`)) n++;
    return `${base}${n}`;
  }

  phaseCard(wf, ph, pi, { ro, live, key }) {
    const total = allTasks(wf).reduce((s, x) => s + countOf(x), 0);
    const card = h('div.gd-phase', { style: { '--pc': PHASE_COLORS[pi % PHASE_COLORS.length] } });
    const restruct = () => {
      live();
      this.tick();
      this.rerender();
    };
    card.append(
      h(
        'div.gd-phase-head',
        h('span.gd-phase-n', String(pi + 1)),
        this.input(
          ph.title,
          (val) => {
            ph.title = val;
            live();
          },
          { fid: `${key}.ph${pi}.title`, placeholder: t('guild.wf.phaseTitle'), maxLength: 24, disabled: ro, cls: 'gd-input.ph-title' },
        ),
        h(
          'label.gd-mini-field',
          h('small', t('guild.wf.phaseId')),
          this.input(
            ph.id,
            (val) => {
              ph.id = val.trim();
              live();
            },
            { fid: `${key}.ph${pi}.id`, mono: true, disabled: ro, maxLength: 16, cls: 'gd-input.tiny' },
          ),
        ),
        ro
          ? null
          : h(
              'span.gd-phase-tools',
              iconBtn(
                '▲',
                () => {
                  move(wf.phases, pi, -1);
                  restruct();
                },
                pi === 0,
                t('guild.up'),
              ),
              iconBtn(
                '▼',
                () => {
                  move(wf.phases, pi, 1);
                  restruct();
                },
                pi === wf.phases.length - 1,
                t('guild.down'),
              ),
              iconBtn(
                '✕',
                () => {
                  const gone = new Set(ph.tasks.map((x) => x.key));
                  wf.phases.splice(pi, 1);
                  this.scrubDeps(wf, gone);
                  restruct();
                },
                wf.phases.length === 1,
                t('guild.wf.removePhase'),
              ),
            ),
      ),
    );
    const earlier = wf.phases.slice(0, pi).flatMap((x) => x.tasks.map((tk) => tk.key));
    ph.tasks.forEach((tk, ti) => card.append(this.taskRow(wf, ph, pi, tk, ti, { ro, live, key, restruct, earlierKeys: [...earlier, ...ph.tasks.slice(0, ti).map((x) => x.key)] })));
    if (!ro) {
      card.append(
        h(
          'button.gd-add.small',
          {
            type: 'button',
            disabled: ph.tasks.length >= 8 || total >= 12,
            title: total >= 12 ? t('guild.wf.err.total', { n: total }) : null,
            on: {
              click: () => {
                const type = (this.types()[0] || { id: 'research' }).id;
                ph.tasks.push({ key: this.newKey(wf, type), type, count: 1, spec: null });
                this.sound('equip');
                restruct();
              },
            },
          },
          `+ ${t('guild.wf.addTask')}`,
        ),
      );
    }
    return card;
  }

  scrubDeps(wf, gone) {
    for (const x of allTasks(wf)) {
      if (!Array.isArray(x.dependsOn)) continue;
      const next = x.dependsOn.filter((k) => !gone.has(k));
      if (next.length) x.dependsOn = next;
      else delete x.dependsOn;
    }
  }

  taskRow(wf, ph, pi, tk, ti, { ro, live, key, restruct, earlierKeys }) {
    const tp = this.typeOf(tk.type);
    const fidp = `${key}.ph${pi}.t${ti}`;
    const row2 = h('div.gd-task', { style: { '--c': tp.color || '#8f84b8' } });
    const typeOpts = this.types().map((x) => ({ value: x.id, label: `${x.icon} ${typeLabel(x)}` }));
    if (!this.types().some((x) => x.id === tk.type)) typeOpts.push({ value: tk.type || '', label: `⚠ ${tk.type || '—'}` });
    const typeSel = select(
      typeOpts,
      tk.type,
      (val) => {
        tk.type = val;
        restruct();
      },
      'gd-select',
      { disabled: ro, 'aria-label': t('guild.wf.type') },
    );
    // renaming a key renames it in every dependsOn (on blur, so half-typed keys don't spread)
    const keyIn = this.input(
      tk.key,
      (val) => {
        tk.key = val.trim();
        live();
      },
      { fid: `${fidp}.key`, mono: true, disabled: ro, maxLength: 16, cls: 'gd-input.key' },
    );
    keyIn.title = t('guild.wf.keyHelp');
    let focusKey = tk.key;
    keyIn.addEventListener('focus', () => (focusKey = tk.key));
    keyIn.addEventListener('change', () => {
      const nk = tk.key;
      if (!focusKey || !nk || nk === focusKey || allTasks(wf).filter((x) => x.key === nk).length > 1) return;
      for (const x of allTasks(wf)) if (Array.isArray(x.dependsOn)) x.dependsOn = x.dependsOn.map((k) => (k === focusKey ? nk : k));
      for (const c of this.body.querySelectorAll('.gd-dep')) {
        if (c.dataset.dep === focusKey) {
          c.dataset.dep = nk;
          c.textContent = nk;
        }
      }
      focusKey = nk;
      live();
    });
    const counts = this.seg(
      [1, 2, 3, 4].map((n) => ({ value: n, label: `×${n}`, disabled: ro })),
      countOf(tk),
      (n) => {
        tk.count = n;
        restruct();
      },
      'count',
    );
    counts.title = t('guild.wf.countHelp');
    const profs = this.savedProfiles();
    const profOpts = [{ value: '', label: `⚖ ${t('guild.wf.byPolicy')}` }, ...profs.map((p) => ({ value: p.id, label: `${p.icon || '🗡'} ${p.name || p.id}` }))];
    if (tk.profile && !profs.some((p) => p.id === tk.profile)) profOpts.push({ value: tk.profile, label: `⚠ ${tk.profile}` });
    const profSel = select(
      profOpts,
      tk.profile || '',
      (val) => {
        if (val) tk.profile = val;
        else delete tk.profile;
        live();
      },
      'gd-select',
      { disabled: ro, 'aria-label': t('guild.wf.profile'), title: t('guild.wf.profileHelp') },
    );
    const rm = ro
      ? null
      : iconBtn(
          '✕',
          () => {
            ph.tasks.splice(ti, 1);
            this.scrubDeps(wf, new Set([tk.key]));
            restruct();
          },
          ph.tasks.length === 1,
          t('guild.wf.removeTask'),
        );
    row2.append(h('div.gd-task-line', h('span.gd-task-ico', { title: typeLabel(tp) }, tp.icon || '❔'), keyIn, typeSel, counts, profSel, h('span.gd-spacer'), tp.writes ? h('span.gd-tag.writes', { title: t('guild.types.writesHelp') }, '🌿') : null, rm));
    // the task's title in PARTY SELECT and the RAID (empty: "phase · type")
    row2.append(
      this.input(
        tk.title,
        (val) => {
          if (val.trim()) tk.title = val;
          else delete tk.title;
          live();
        },
        { fid: `${fidp}.title`, placeholder: t('guild.wf.taskTitlePh'), maxLength: 80, disabled: ro, cls: 'gd-input.gd-task-title' },
      ),
    );
    const spec = this.textarea(
      tk.spec,
      (val) => {
        if (val.trim()) tk.spec = val;
        else tk.spec = null;
        live();
      },
      { fid: `${fidp}.spec`, rows: 2, placeholder: t('guild.wf.specPh'), disabled: ro, maxLength: 4000 },
    );
    // {{objective}} at the caret: the RAID puts the instruction you send there
    const objBtn = h(
      'button.chip.mini.gd-obj',
      {
        type: 'button',
        disabled: ro,
        title: t('guild.wf.objectiveHelp'),
        on: {
          click: () => {
            const tag = '{{objective}}';
            const a = spec.selectionStart == null ? spec.value.length : spec.selectionStart;
            const b = spec.selectionEnd == null ? a : spec.selectionEnd;
            spec.value = `${spec.value.slice(0, a)}${tag}${spec.value.slice(b)}`;
            spec.focus();
            spec.setSelectionRange(a + tag.length, a + tag.length);
            spec.dispatchEvent(new Event('input'));
          },
        },
      },
      `+ {{objective}}`,
    );
    row2.append(h('div.gd-spec', spec, objBtn));
    // waits for: chips of earlier keys; none picked = the whole previous phase
    const deps = h('div.gd-deps', h('small', t('guild.wf.waitsFor')));
    const cur = Array.isArray(tk.dependsOn) ? tk.dependsOn : null;
    const options = [...new Set([...earlierKeys, ...(cur || [])])].filter((k) => k && k !== tk.key);
    const autoText = pi === 0 ? t('guild.wf.startsFirst') : t('guild.wf.depsAuto');
    if (!options.length) deps.append(h('span.gd-dim', autoText));
    else {
      const hint = h('span.gd-dim.gd-deps-hint', cur && cur.length ? '' : autoText);
      for (const k of options) {
        const on = !!cur && cur.includes(k);
        const c = h('button.gd-dep', { type: 'button', class: on ? 'on' : null, disabled: ro, 'aria-pressed': on ? 'true' : 'false', dataset: { dep: k } }, k);
        c.addEventListener('click', () => {
          const dk = c.dataset.dep;
          const list = Array.isArray(tk.dependsOn) ? tk.dependsOn.slice() : [];
          const i = list.indexOf(dk);
          if (i >= 0) list.splice(i, 1);
          else list.push(dk);
          if (list.length) tk.dependsOn = list;
          else delete tk.dependsOn;
          c.classList.toggle('on', i < 0);
          c.setAttribute('aria-pressed', i < 0 ? 'true' : 'false');
          hint.textContent = list.length ? '' : autoText;
          this.tick();
          live();
        });
        deps.append(c);
      }
      deps.append(hint);
    }
    row2.append(deps);
    return row2;
  }

  setWfMode(key, m, d, ro) {
    if (m === 'form') {
      const txt = this.ui.wfJson[key];
      if (!ro && txt != null) {
        let parsed = null;
        try {
          parsed = JSON.parse(txt);
        } catch {
          parsed = null;
        }
        if (!isFormable(parsed)) {
          this.status[key] = { cls: 'bad', text: `✗ ${t('guild.wf.fixJsonFirst')}` };
          this.sound('deny');
          this.rerender();
          return;
        }
        d.value = parsed;
      }
      delete this.ui.wfJson[key];
    } else this.ui.wfJson[key] = JSON.stringify(d.value, null, 2);
    this.ui.wfMode[key] = m;
    delete this.status[key];
    this.rerender();
  }

  newWorkflow(from) {
    const n = ++this.ui.newSeq;
    const key = `wf:new${n}`;
    const server = this.serverWorkflows();
    // a copy of a repository workflow goes into the repository too (the save destination can still be changed)
    const dest = from && String(from.id || '').startsWith('project:') && (this.getSession() || {}).workspace ? 'project' : 'global';
    const full = (id) => `${dest === 'project' ? 'project:' : ''}${id}`;
    const taken = (id) => server.some((w) => w.id === full(id)) || Object.keys(this.drafts).some((k) => k.startsWith('wf:') && this.drafts[k].value && this.drafts[k].value.id === id);
    const base = from ? `${String(from.id || 'workflow').replace(/^project:/, '').slice(0, 34)}-copy` : 'my-workflow';
    let id = base;
    let i = 2;
    while (taken(id)) id = `${base}-${i++}`;
    const types = this.types();
    const first = (types.find((x) => x.id === 'research') || types[0] || { id: 'research' }).id;
    const build = (types.find((x) => x.id === 'implement') || types[0] || { id: 'implement' }).id;
    const value = from
      ? { ...stripWf(from), id }
      : {
          v: 1,
          id,
          title: t('guild.wf.newTitle'),
          description: '',
          phases: [
            { id: 'scout', title: 'SCOUT', tasks: [{ key: 'r', type: first, count: 1, spec: '{{objective}}' }] },
            { id: 'build', title: 'BUILD', tasks: [{ key: 'i', type: build, count: 1, spec: null }] },
          ],
        };
    this.drafts[key] = { value, base: '', isNew: true, dest };
    this.ui.wfSel = key;
    this.ui.wfMode[key] = 'form';
    this.sound('equip');
    this.syncTabs();
    this.rerender();
    const title = this.card.querySelector(`[data-fid="${CSS.escape(`${key}.title`)}"]`);
    if (title) {
      title.focus();
      title.select();
    }
  }

  async refreshWorkflows(patch) {
    let fresh = null;
    if (!this.demo) {
      try {
        fresh = await api('GET', this.url('workflows'));
      } catch {
        fresh = null;
      }
    }
    if (fresh && Array.isArray(fresh.workflows)) this.cache.workflows = fresh;
    else this.cache.workflows = { workflows: patch(this.serverWorkflows().slice()) };
  }

  // ?workspace= of a repository workflow ("project:<id>"): the session's folder, whose repository holds the file
  wfQuery(id) {
    const ws = (this.getSession() || {}).workspace;
    return String(id).startsWith('project:') && ws ? `?workspace=${encodeURIComponent(ws)}` : '';
  }

  async saveWorkflow(key) {
    const d = this.drafts[key];
    const body = stripWf(d.value);
    if (body.v == null) body.v = 1;
    // a new one goes where its save destination says; an existing one stays where it is
    const project = d.isNew ? d.dest === 'project' : String(d.origId || body.id).startsWith('project:');
    const bare = String(body.id || '').replace(/^project:/, '');
    const id = project ? `project:${bare}` : bare;
    body.id = bare;
    const r = await this.put(`${API}/workflows/${encodeURIComponent(id)}${this.wfQuery(id)}`, body);
    const saved = r && r.source ? r : { ...(r && Array.isArray(r.phases) ? r : body), id };
    await this.refreshWorkflows((list) => {
      const entry = { ...saved, source: project ? 'project' : 'global', readOnly: false };
      const i = list.findIndex((w) => w.id === saved.id);
      if (i >= 0) list[i] = entry;
      else list.push(entry);
      return list;
    });
    delete this.drafts[key];
    delete this.ui.wfJson[key];
    const mode = this.ui.wfMode[key];
    delete this.ui.wfMode[key];
    const nk = `wf:${saved.id}`;
    if (mode) this.ui.wfMode[nk] = mode;
    if (mode === 'json') this.ui.wfJson[nk] = JSON.stringify(stripWf(saved), null, 2);
    this.ui.wfSel = nk;
    this.onChanged('workflows', saved);
    return nk;
  }

  async deleteWorkflow(key, id) {
    try {
      await this.put(`${API}/workflows/${encodeURIComponent(id)}${this.wfQuery(id)}`, undefined, 'DELETE');
      await this.refreshWorkflows((list) => list.filter((w) => w.id !== id));
      delete this.drafts[key];
      delete this.status[key];
      delete this.ui.wfJson[key];
      this.ui.wfSel = null;
      this.sound('deny');
      this.toast(t('guild.wf.deleted', { id }), '#4fffb0');
      this.onChanged('workflows', null);
      if (this.isOpen && this.tab === 'workflows') this.rerender();
    } catch (err) {
      this.status[key] = { cls: 'bad', text: `✗ ${err.message}` };
      this.sound('deny');
      this.syncFoot();
    }
  }

  // ════════════════════════════════════════════════════════════════════
  // SETTINGS
  // ════════════════════════════════════════════════════════════════════
  checkSettings(d) {
    const errs = [];
    const seen = new Set();
    for (const [k, v] of d.limits || []) {
      const key = String(k).trim();
      if (!key) {
        errs.push(t('guild.set.err.limitKey'));
        continue;
      }
      if (!LIMIT_KEY.test(key)) errs.push(t('guild.set.err.limitBad', { key }));
      else if (seen.has(key)) errs.push(t('guild.set.err.limitDup', { key }));
      seen.add(key);
      if (!(Number.isInteger(v) && v >= 1 && v <= 8)) errs.push(t('guild.set.err.limitVal', { key }));
    }
    const dirs = d.value.linkIgnoredDirs || [];
    if (dirs.length > 8 || dirs.some((s) => /[\\/:*?"<>|]/.test(s) || s === '.' || s === '..' || s === '.git')) errs.push(t('guild.set.err.dirs'));
    return errs;
  }

  renderSettings() {
    const d = this.draft('settings', () => ({ ...CONFIG_DEFAULTS, ...clone(this.cache.config || {}) }));
    if (!d.limits) d.limits = Object.entries(d.value.providerLimits || {}).map(([k, v]) => [k, v]);
    const c = d.value;
    const touch = () => this.touch('settings');
    const B = this.body;

    this.renderBackstage(c, touch);

    B.append(sec(t('guild.set.raid'), t('guild.set.raidHelp')));
    const auth = h('div.gd-auth', { role: 'radiogroup', 'aria-label': t('guild.set.authority') });
    for (const n of [1, 2, 3]) {
      const on = c.authority === n;
      const b = h(
        'button.gd-auth-opt',
        { type: 'button', class: on ? 'on' : null, role: 'radio', 'aria-checked': on ? 'true' : 'false', style: { '--ac': AUTH[n].color } },
        h('span.gd-auth-n', AUTH[n].roman),
        h('b', t(`guild.auth.${n}`)),
        h('small', t(`guild.auth.${n}.help`)),
      );
      b.addEventListener('click', () => {
        c.authority = n;
        for (const x of auth.children) {
          x.classList.toggle('on', x === b);
          x.setAttribute('aria-checked', x === b ? 'true' : 'false');
        }
        this.tick();
        touch();
      });
      auth.append(b);
    }
    B.append(row(t('guild.set.authority'), t('guild.set.authorityHelp'), auth, 'stack'));
    const num = (label, help, k, min, max) =>
      B.append(
        row(
          label,
          help,
          this.stepper(c[k], { min, max, fid: `set.${k}` }, (n) => {
            c[k] = n;
            touch();
          }),
        ),
      );
    num(t('guild.set.maxParallel'), t('guild.set.maxParallelHelp'), 'maxParallel', 1, 8);
    num(t('guild.set.maxTasks'), t('guild.set.maxTasksHelp'), 'maxTasks', 1, 12);
    num(t('guild.set.maxAttempts'), t('guild.set.maxAttemptsHelp'), 'maxAttempts', 1, 3);
    B.append(
      row(
        t('guild.set.timeout'),
        t('guild.set.timeoutHelp'),
        this.stepper(c.taskTimeoutMs ? Math.max(1, Math.round(c.taskTimeoutMs / 60000)) : null, { min: 1, max: 1440, allowEmpty: true, start: 15, placeholder: t('guild.none'), suffix: t('guild.min'), fid: 'set.timeout' }, (n) => {
          c.taskTimeoutMs = n ? n * 60000 : null;
          touch();
        }),
      ),
    );

    B.append(sec(t('guild.set.limits'), t('guild.set.limitsHelp')));
    const provIds = [...new Set(this.models().map((m) => String(m.modelRef || '').split('/')[0]).filter(Boolean))];
    const sync = () => {
      c.providerLimits = Object.fromEntries(d.limits.filter(([k]) => String(k).trim()).map(([k, v]) => [String(k).trim(), v]));
      touch();
    };
    const limits = h('div.gd-limits', h('datalist', { id: 'gd-prov-list' }, ['*', ...provIds].map((p) => h('option', { value: p }))));
    d.limits.forEach((pair, i) => {
      limits.append(
        h(
          'div.gd-limit',
          this.input(
            pair[0],
            (val) => {
              pair[0] = val;
              sync();
            },
            { fid: `lim${i}.k`, mono: true, list: 'gd-prov-list', placeholder: t('guild.set.limitKeyPh'), cls: 'gd-input.mid', maxLength: 32 },
          ),
          h('span.gd-dim', pair[0] === '*' ? t('guild.set.limitStar') : t('guild.set.limitAtOnce')),
          this.stepper(pair[1], { min: 1, max: 8, fid: `lim${i}.v` }, (n) => {
            pair[1] = n;
            sync();
          }),
          iconBtn(
            '✕',
            () => {
              d.limits.splice(i, 1);
              sync();
              this.rerender();
            },
            false,
            t('guild.remove'),
          ),
        ),
      );
    });
    limits.append(
      h(
        'button.gd-add.small',
        {
          type: 'button',
          on: {
            click: () => {
              d.limits.push(['', 2]);
              sync();
              this.rerender();
              const k = this.card.querySelector(`[data-fid="lim${d.limits.length - 1}.k"]`);
              if (k) k.focus();
            },
          },
        },
        `+ ${t('guild.set.addLimit')}`,
      ),
    );
    B.append(limits);

    B.append(sec(t('guild.set.team'), t('guild.set.teamHelp')));
    const profs = this.savedProfiles();
    const profSelect = (k) => {
      const opts = [{ value: '', label: `↺ ${t('guild.sessionModel')}` }, ...profs.map((p) => ({ value: p.id, label: `${p.icon || '🗡'} ${p.name || p.id}` }))];
      if (c[k] && !profs.some((p) => p.id === c[k])) opts.push({ value: c[k], label: `⚠ ${c[k]}` });
      return select(opts, c[k] || '', (val) => {
        c[k] = val || null;
        touch();
      });
    };
    // (the plan is written by the session's own AI, in its conversation with you: no planner to pick here)
    // (the long words go on the label side, which wraps; the control side is short: it never grows past a phone)
    B.append(row(t('guild.set.planner'), `${t('guild.set.plannerHelp')} · ${t('guild.set.plannerSession')}`, h('span.gd-fhelp', t('guild.set.plannerWho'))));
    B.append(row(t('guild.set.reviewer'), t('guild.set.reviewerHelp'), profSelect('reviewerProfile')));

    B.append(sec(t('guild.set.merge'), t('guild.set.mergeHelp')));
    B.append(
      row(
        t('guild.set.resolve'),
        t('guild.set.resolveHelp'),
        this.toggle(c.resolveConflicts !== false, (on) => {
          c.resolveConflicts = on;
          touch();
        }),
      ),
    );
    B.append(
      row(
        t('guild.set.keep'),
        t('guild.set.keepHelp'),
        this.seg(
          KEEP.map((k) => ({ value: k, label: t(`guild.keep.${k}`), title: t(`guild.keep.${k}.help`) })),
          c.keepBranches || 'failed',
          (val) => {
            c.keepBranches = val;
            touch();
          },
        ),
      ),
    );
    B.append(
      row(
        t('guild.set.hooks'),
        t('guild.set.hooksHelp'),
        this.toggle(!!c.workerCommitHooks, (on) => {
          c.workerCommitHooks = on;
          touch();
        }),
      ),
    );
    // the kernel (docs/kernel.md): shadow watches, enforced waits for its yes on every move
    B.append(
      row(
        t('guild.set.kernel'),
        t('guild.set.kernelHelp'),
        this.seg(
          ['shadow', 'enforced'].map((k) => ({ value: k, label: t(`guild.kernel.${k}`), title: t(`guild.kernel.${k}.help`) })),
          c.kernelMode || 'shadow',
          (val) => {
            c.kernelMode = val;
            touch();
          },
        ),
      ),
    );
    B.append(
      row(
        t('guild.set.dirs'),
        t('guild.set.dirsHelp'),
        this.input(
          (c.linkIgnoredDirs || []).join(', '),
          (val) => {
            c.linkIgnoredDirs = val
              .split(/[,\n]/)
              .map((s) => s.trim())
              .filter(Boolean);
            touch();
          },
          { fid: 'set.dirs', mono: true, placeholder: 'node_modules, .venv', cls: 'gd-input.wide' },
        ),
      ),
    );

    // the Swarm (⚔ PARTY → SWARM, server/swarm/): nothing stops it by time unless a limit is set here
    if (!c.swarm || typeof c.swarm !== 'object') c.swarm = clone(CONFIG_DEFAULTS.swarm);
    const sw = c.swarm;
    B.append(sec(t('guild.set.swarm'), t('guild.set.swarmHelp')));
    const swNum = (label, help, k, opts) =>
      B.append(
        row(
          label,
          help,
          this.stepper(opts.allowEmpty ? (sw[k] ?? CONFIG_DEFAULTS.swarm[k]) || null : sw[k] ?? CONFIG_DEFAULTS.swarm[k], { ...opts, fid: `set.swarm.${k}` }, (n) => {
            sw[k] = opts.allowEmpty ? n || 0 : n;
            touch();
          }),
        ),
      );
    swNum(t('guild.set.swarmAgents'), t('guild.set.swarmAgentsHelp'), 'agents', { min: 2, max: 5 });
    swNum(t('guild.set.swarmLimit'), t('guild.set.swarmLimitHelp'), 'timeLimitMin', { min: 1, max: 1440, allowEmpty: true, start: 60, placeholder: t('guild.none'), suffix: t('guild.min') });
    swNum(t('guild.set.swarmTaskLimit'), t('guild.set.swarmTaskLimitHelp'), 'taskLimit', { min: 1, max: 1000 });
    swNum(t('guild.set.swarmTurnLimit'), t('guild.set.swarmTurnLimitHelp'), 'turnLimit', { min: 1, max: 5000, allowEmpty: true, start: (sw.agents ?? CONFIG_DEFAULTS.swarm.agents) * 20, placeholder: t('guild.set.swarmTurnAuto') });
    swNum(t('guild.set.swarmSteps'), t('guild.set.swarmStepsHelp'), 'stepsPerTurn', { min: 4, max: 200 });
    swNum(t('guild.set.swarmLease'), t('guild.set.swarmLeaseHelp'), 'leaseSec', { min: 30, max: 3600, suffix: t('guild.sec') });
    // the SAVE POINT (a folder that is not a git repository): how long it stays, when the SAVE POINT check comes, and
    // the size over which a file is not recorded
    swNum(t('guild.set.spDays'), t('guild.set.spDaysHelp'), 'savepointDays', { min: 1, max: 90, suffix: t('guild.days') });
    swNum(t('guild.set.spFiles'), t('guild.set.spFilesHelp'), 'savepointFiles', { min: 100, max: 10000000, suffix: t('guild.files') });
    swNum(t('guild.set.spMB'), t('guild.set.spMBHelp'), 'savepointMB', { min: 10, max: 1000000, suffix: 'MB' });
    swNum(t('guild.set.spBigMB'), t('guild.set.spBigMBHelp'), 'savepointBigMB', { min: 1, max: 4096, suffix: 'MB' });

    B.append(sec(t('guild.set.show'), null));
    B.append(
      row(
        t('guild.set.formation'),
        t('guild.set.formationHelp'),
        this.toggle(c.formationAnimation !== false, (on) => {
          c.formationAnimation = on;
          touch();
        }),
      ),
    );
    this.saveBar('settings', () => this.saveSettings());
  }

  async saveSettings() {
    const v = clone(this.drafts.settings.value);
    const r = await this.put(`${API}/config`, v);
    this.cache.config = r && typeof r === 'object' && 'maxParallel' in r ? r : v;
    delete this.drafts.settings;
    delete this.cache.backstage; // what each job uses now is read again next time
    this.onChanged('config', this.cache.config);
  }

  // the backstage model (server/backstage.js): a model for small jobs, 'auto' by default. "Now" says which model
  // auto picks and why (each step: ✓ picked, ・ usable, ✗ none / not signed in / nearly used up / stopped)
  renderBackstage(c, touch) {
    const B = this.body;
    const bs = this.cache.backstage || null;
    if (!c.backstage || typeof c.backstage !== 'object' || c.backstage === CONFIG_DEFAULTS.backstage) c.backstage = clone(c.backstage && typeof c.backstage === 'object' ? c.backstage : CONFIG_DEFAULTS.backstage);
    if (!c.backstage.jobs) c.backstage.jobs = clone(CONFIG_DEFAULTS.backstage.jobs);
    B.append(sec(t('guild.set.backstage'), t('guild.set.backstageHelp')));
    const choices = (bs && bs.choices) || [];
    const fixed = ['same', 'auto', 'off'];
    // a model's average time per call so far (server/backstage.js): "1.9 s"
    const secs = (ms) => t('guild.bs.ms', { s: (ms / 1000).toFixed(1) });
    const nameOf = (ref) => {
      const m = choices.find((x) => x.ref === ref);
      return m ? `${m.providerLabel} · ${m.label}${m.ms != null ? ` · ${secs(m.ms)}` : ''}` : ref;
    };
    const opts = (withSame, cur) => {
      const list = [...(withSame ? [{ value: 'same', label: `↑ ${t('guild.bs.same')}` }] : []), { value: 'auto', label: `✦ ${t('guild.bs.auto')}` }, { value: 'off', label: `✕ ${t('guild.bs.off')}` }];
      if (choices.length) list.push({ group: t('guild.bs.models'), items: choices.map((m) => ({ value: m.ref, label: `${nameOf(m.ref)}${m.ready ? '' : ` (${m.reason || t('guild.bs.notReady')})`}` })) });
      // a saved model that is not listed now stays visible
      if (cur && !fixed.includes(cur) && !choices.some((m) => m.ref === cur)) list.push({ value: cur, label: `⚠ ${cur}` });
      return list;
    };
    const now = h('div.gd-bs-now');
    const paint = () => {
      now.textContent = '';
      const want = c.backstage.model;
      if (want === 'off') {
        now.append(h('p', t('guild.bs.nowOff')));
        return;
      }
      if (want !== 'auto') {
        const m = choices.find((x) => x.ref === want);
        now.append(h('p', t('guild.bs.nowChosen', { model: nameOf(want) })));
        if (m && !m.ready) now.append(h('p.gd-bs-warn', t('guild.bs.chosenNotReady', { why: m.reason || t('guild.bs.notReady') })));
        return;
      }
      if (!bs || !bs.auto) {
        now.append(h('p', t('guild.bs.nowUnknown')));
        return;
      }
      now.append(h('p', bs.auto.ref ? t('guild.bs.now', { model: nameOf(bs.auto.ref) }) : t('guild.bs.nowNone')));
      const steps = h('ul.gd-bs-steps');
      for (const s of bs.auto.steps || []) {
        const mark = s.state === 'pick' ? '✓' : s.state === 'spare' ? '·' : '✗';
        const state = t(`guild.bs.st.${s.state}`, { pct: s.pct || 0 });
        steps.append(h(`li.st-${s.state}`, `${mark} ${t(`guild.bs.step.${s.id}`)}: ${state}${s.label && s.state !== 'none' ? ` (${s.label}${s.ms != null ? ` · ${secs(s.ms)}` : ''})` : ''}`));
      }
      now.append(steps);
      now.append(h('p.gd-bs-speed', t('guild.bs.speedHelp')));
    };
    // each job: its menu, and the model it uses with what is chosen now ("same" follows the menu above; a job's own
    // "auto" may use fewer steps: the BOSS line only small API models)
    const jobPainters = [];
    const jobLine = (job, node) => {
      node.textContent = '';
      const v = c.backstage.jobs[job] || 'same';
      const eff = v === 'same' ? c.backstage.model : v;
      if (eff === 'off') return node.append(h('p', t('guild.bs.jobOff')));
      if (eff !== 'auto') return node.append(h('p', t('guild.bs.nowChosen', { model: nameOf(eff) })));
      const a = bs && bs.autoJobs && bs.autoJobs[job];
      if (!a) return node.append(h('p', t('guild.bs.nowUnknown')));
      node.append(h('p', a.ref ? t('guild.bs.now', { model: nameOf(a.ref) }) : t('guild.bs.jobNone')));
    };
    const modelSel = select(opts(false, c.backstage.model), c.backstage.model, (v) => {
      c.backstage.model = v;
      paint();
      for (const p of jobPainters) p();
      touch();
    });
    paint();
    // gd-bsrow / gd-bsjob: a model's name can be long; the menus shrink to the screen (web/guild.css)
    B.append(row(t('guild.set.bsModel'), t('guild.set.bsModelHelp'), h('div.gd-bs', modelSel, now), 'stack.gd-bsrow'));
    for (const job of BACKSTAGE_JOBS) {
      const line = h('div.gd-bs-now');
      const paintJob = () => jobLine(job, line);
      jobPainters.push(paintJob);
      const jobSel = select(opts(true, c.backstage.jobs[job]), c.backstage.jobs[job] || 'same', (v) => {
        c.backstage.jobs[job] = v;
        paintJob();
        touch();
      });
      paintJob();
      B.append(row(t(`guild.set.bsJob.${job}`), t(`guild.set.bsJobHelp.${job}`), h('div.gd-bs', jobSel, line), 'gd-bsjob'));
    }
    B.append(h('p.gd-bs-data', t('guild.set.bsData')));
  }
}
