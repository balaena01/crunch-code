// GUILD HALL: the orchestrator's guild. Who your heroes (models and profiles) are, how good they
// are at each task type, and the rules that decide who joins a raid.
//   HEROES      session activity and separate RAID ranks, success rates, Lv and resets (guild-heroes.js)
//   CHARACTERS  the characters (くじら and your own), who can draw, the mascot, "+ new character" (guild-heroes.js)
//   PROFILES    named workers: model, effort, permission ceiling, role prompt; the default ★ (guild-profiles.js)
//   POLICY      who gets which task type: strategy, preferred heroes, exploration (guild-profiles.js)
//   TASK TYPES  built-in types (read-only) and your own types (guild-types.js)
//   WORKFLOWS   reusable raid plans: phases → tasks, in a form or as raw JSON (guild-workflows.js)
//   SETTINGS    the orchestrator config: authority, limits, timeouts, merge (guild-settings.js)
// Every editor keeps a draft until it is saved, so switching tabs or closing loses nothing.
// Text inputs never rebuild the page (focus stays put); buttons and selects may.
// open(tab, { demo: true }) shows built-in sample data and makes no API calls (screenshots).
// The constants and small helpers this file shares with the tab files are in guild-common.js.

import { toVar } from './theme.js';
import { api } from './api.js';
import { t } from './i18n.js';
import { rankOf } from './radar.js';
import { renderEquipTab } from './equipments.js';
import { renderSkillsTab, skillsDemo, skillsUrl } from './skills.js';
import { renderKernelTab } from './relics.js';
import { mixin } from './mixin.js';
import { GuildWorkflows } from './guild-workflows.js';
import { GuildHeroes } from './guild-heroes.js';
import { GuildProfiles } from './guild-profiles.js';
import { GuildTypes } from './guild-types.js';
import { GuildSettings } from './guild-settings.js';
import { API, NEEDS, BUILTIN_TYPES, clone, onBench, h } from './guild-common.js';

const TABS = [
  { id: 'heroes', icon: '🛡', color: '#ffe14f' },
  { id: 'characters', icon: '🎨', color: '#7af0ff' },
  { id: 'equipments', icon: '🎒', color: '#ff8c32' },
  { id: 'skills', icon: '🃏', color: '#ffe14f' },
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
  constructor(root, { sfx, toast, onChanged, getSession, getSessionHub, openSession, getMascot, setMascot, getHost, setHost, getCast, setCast, equipStore, onUseWorkflow, onRunPipelineWorkflow, onOpenExtensions } = {}) {
    // GUILD → WORKFLOWS: "Start a PARTY with this workflow" (main.js turns the session's lever on with it)
    this.onUseWorkflow = onUseWorkflow || null;
    this.onRunPipelineWorkflow = onRunPipelineWorkflow || null;
    this.onOpenExtensions = onOpenExtensions || null;
    this.equipStore = equipStore; // the installed equipment (equipments.js), shared with the 🎒 chip
    this.root = root;
    this.sfx = sfx || null;
    this.toast = toast || (() => {});
    this.onChanged = onChanged || (() => {});
    this.getSession = getSession || (() => null);
    this.getSessionHub = getSessionHub;
    this.openSession = openSession || (() => {});
    this.getMascot = getMascot || (() => 'kujira');
    this.setMascot = setMascot || (() => {});
    this.getHost = getHost || (() => 'kujira');
    this.setHost = setHost || (() => {});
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
    this.stopActivity();
    this.root.hidden = true;
    this.gen++;
  }

  onKey(e) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      if (this.tab === 'heroes' && this.ui.detail) {
        this.backToHeroes();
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
    // GameMaster's private folder is not a project. ensureWfFolders selects a registered folder after loading.
    if (k === 'workflows') return `${API}/workflows${s.workspace && s.kind !== 'gm' ? `?workspace=${encodeURIComponent(s.workspace)}` : ''}`;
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
    this.stopActivity();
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
    this.stopActivity();
    this.footRefs = null;
    this.foot.replaceChildren();
    this.body.replaceChildren();
    try {
      if (this.tab === 'heroes') this.renderHeroes();
      else if (this.tab === 'characters') this.renderCharacters();
      else if (this.tab === 'equipments') renderEquipTab({ h, guild: this, store: this.equipStore });
      else if (this.tab === 'skills') renderSkillsTab({ h, guild: this });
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
    if (!d) return false;
    if (d.isNew || JSON.stringify(d.value) !== d.base) return true;
    if (key === 'settings') {
      const cleanPath = (s) => {
        let out = String(s == null ? '' : s).trim();
        while (out.length >= 2 && ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("'") && out.endsWith("'")))) {
          out = out.slice(1, -1).trim();
        }
        return out;
      };
      return !!(
        d.benchDirty ||
        (typeof d.tasterDraftText === 'string' && d.tasterDraftText.trim()) ||
        d.tasterClearText ||
        cleanPath(d.tasterDraftFile) ||
        d.tasterClearFile
      );
    }
    return false;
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
}
// every tab's methods live in a file of their own (Issue #8: moved as they were) and join Guild here: WORKFLOWS
// (guild-workflows.js), HEROES and CHARACTERS (guild-heroes.js), PROFILES and POLICY (guild-profiles.js), TASK TYPES
// (guild-types.js), SETTINGS (guild-settings.js)
mixin(Guild, GuildWorkflows, GuildHeroes, GuildProfiles, GuildTypes, GuildSettings);
// the names this file exported before they moved (guild-common.js, guild-workflows.js), exported again from here
export { API, PROFILE_ID, clone, h, select, field, iconBtn, typeLabel } from './guild-common.js';
export { WORKFLOW_ID, KEY_ID, PHASE_COLORS } from './guild-workflows.js';
