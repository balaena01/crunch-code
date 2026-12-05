// GUILD HALL: the orchestrator's guild. Who your heroes (models and profiles) are, how good they
// are at each task type, and the rules that decide who joins a raid.
//   HEROES      ability stats: a radar of success rate per task type, rank letters, Lv, reset (guild-heroes.js)
//   CHARACTERS  the characters (くじら and your own), who can draw, the mascot, "+ new character" (guild-heroes.js)
//   PROFILES    named workers: model, effort, permission ceiling, role prompt; the default ★
//   POLICY      who gets which task type: strategy, preferred heroes, exploration
//   TASK TYPES  built-in types (read-only) and your own types
//   WORKFLOWS   reusable raid plans: phases → tasks, in a form or as raw JSON (guild-workflows.js)
//   SETTINGS    the orchestrator config: authority, limits, timeouts, merge
// Every editor keeps a draft until it is saved, so switching tabs or closing loses nothing.
// Text inputs never rebuild the page (focus stays put); buttons and selects may.
// open(tab, { demo: true }) shows built-in sample data and makes no API calls (screenshots).
// The constants and small helpers this file shares with the tab files are in guild-common.js.

import { toVar } from './theme.js';
import { api } from './api.js';
import { t, hasKey } from './i18n.js';
import { rankOf } from './radar.js';
import { PERMS } from './permission.js';
import { equipGlyph } from './icons.js';
import { renderEquipTab } from './equipments.js';
import { renderSkillsTab, skillsDemo, skillsUrl } from './skills.js';
import { renderKernelTab } from './relics.js';
import { mixin } from './mixin.js';
import { GuildWorkflows } from './guild-workflows.js';
import { GuildHeroes } from './guild-heroes.js';
import { API, PROFILE_ID, TYPE_ID, LIMIT_KEY, NEEDS, STRATS, KEEP, AUTH, BUILTIN_TYPES, CONFIG_DEFAULTS, BACKSTAGE_JOBS, clone, pct, BENCH_REF, BENCH_MAX, BENCH_COLOR, provOf, onBench, benchToggle, benchProvider, h, select, sec, row, iconPicker, field, iconBtn, typeLabel } from './guild-common.js';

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
// WORKFLOWS lives in guild-workflows.js, HEROES and CHARACTERS in guild-heroes.js (Issue #8: moved as they were);
// their methods join Guild here
mixin(Guild, GuildWorkflows, GuildHeroes);
// the names this file exported before they moved (guild-common.js, guild-workflows.js), exported again from here
export { API, PROFILE_ID, clone, h, select, field, iconBtn, typeLabel } from './guild-common.js';
export { WORKFLOW_ID, KEY_ID, PHASE_COLORS } from './guild-workflows.js';
