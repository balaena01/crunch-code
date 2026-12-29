// Settings: model providers, models, registered workspaces, defaults:
//   - a provider = endpoint + write-only API key + its model list (DeepSeek is built in)
//   - a model is referenced as "<provider>/<model id>" (the model id may itself contain "/")
//   - each model declares image input and optional reasoning-effort levels (and, optionally, its context limit:
//     context, in tokens; server/crunch.js reads it before it asks the endpoint)
//   - workspaces are registered project folders; a session works in exactly one
// Stored in ~/.crunch-code/config.json. Environment variables win and show up as locked.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keyed } from './i18n.js';
import { REPLY_LANGS, isReplyLang } from './languages.js';
import { envOf, envKey } from './env.js';
import { usageWayOf } from './usage-way.js';
import { ACP_AGENT_IDS } from './harness/acp-list.js';

// where everything is kept: CRUNCH_DATA_DIR, or ~/.crunch-code
function pickDataDir() {
  const fromEnv = envOf('DATA_DIR');
  return fromEnv ? path.resolve(fromEnv) : path.join(os.homedir(), '.crunch-code');
}
export const DATA_DIR = pickDataDir();
const FILE = path.join(DATA_DIR, 'config.json');
export const DEFAULT_WORKSPACE = path.resolve(envOf('WORKSPACE') || process.cwd());
// Reserve the retired namespace even if a provider reuses its name.
export const retiredModel = (ref) => typeof ref === 'string' && /^crunchserver\//i.test(ref.trim());
const EFFORTS = ['off', 'low', 'medium', 'high'];
// the choices for the background work's limit, in minutes (0: none)
export const BG_LIMITS = [0, 60, 180, 600];
// the storage (server/storage.js, OPTIONS → DATA): the scratch of a session not used for this many days is deleted by
// itself (0: off; 7 by default), and the screen and GameMaster hear when a drive has less free space than this many GB
// (0: off; 5 by default)
export const CLEANUP_DAYS = [0, 1, 3, 7, 14, 30];
export const LOW_DISK_GB = [0, 2, 5, 10, 20];

// providers you can add with one click (the model list is yours to fill or fetch)
export const PRESETS = [
  { id: 'openai', label: 'OpenAI', baseURL: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY' },
  { id: 'openrouter', label: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY' },
  { id: 'ollama', label: 'Ollama (local)', baseURL: 'http://127.0.0.1:11434/v1', noKey: true },
];

const BUILTIN = {
  mock: { id: 'mock', label: 'MOCK', kind: 'mock', builtin: true, models: [{ id: 'mock-agent', label: 'MOCK AGENT', vision: true }] },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    baseURL: 'https://api.deepseek.com',
    builtin: true,
    models: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat' },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
    ],
  },
};

const isLocalURL = (u) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(u || '');
const short = (s, n) => String(s == null ? '' : s).trim().slice(0, n);

// a config.json that exists but cannot be read is moved aside (config.json.broken-<time>) and reported at
// start (CONFIG_NOTE), instead of being treated as empty and overwritten by the next save
export let CONFIG_NOTE = '';
function readFile() {
  let text;
  try {
    text = fs.readFileSync(FILE, 'utf8');
  } catch {
    return {}; // no file yet
  }
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    throw new Error('not an object');
  } catch (err) {
    const aside = `${FILE}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      fs.renameSync(FILE, aside);
      CONFIG_NOTE = `config.json could not be read (${err.message}); kept it as ${path.basename(aside)} and started with fresh settings — copy your keys back from it`;
    } catch {
      CONFIG_NOTE = `config.json could not be read (${err.message}) and could not be moved aside`;
    }
    return {};
  }
}

function cleanModel(m) {
  const id = short(m && m.id, 200);
  if (!id || /\s/.test(id)) return null;
  const efforts = Array.isArray(m.efforts) ? m.efforts.filter((e) => EFFORTS.includes(e)) : null;
  // context: the model's context limit in tokens, when the person knows it better than the lookup (server/crunch.js)
  const context = Math.floor(Number(m.context));
  return { id, label: short(m.label, 60) || id, vision: !!m.vision, efforts: efforts && efforts.some((e) => e !== 'off') ? efforts : null, ...(context >= 1000 && context <= 1e7 ? { context } : {}) };
}

// a data folder that holds sessions already (sessions/, or the older workspaces/): someone uses this one
function hasSessions() {
  return ['sessions', 'workspaces'].some((d) => {
    try {
      return fs.readdirSync(path.join(DATA_DIR, d)).length > 0;
    } catch {
      return false;
    }
  });
}

export const SETUP_STATES = ['done', 'later'];

export class Settings {
  constructor() {
    const existed = fs.existsSync(FILE);
    this.file = readFile();
    this.migrateLegacy();
    if (!this.file.providers || typeof this.file.providers !== 'object') this.file.providers = {};
    if (!Array.isArray(this.file.workspaces)) this.file.workspaces = [];
    if (!this.file.workspaces.includes(DEFAULT_WORKSPACE)) this.file.workspaces.unshift(DEFAULT_WORKSPACE);
    this.env = this.readEnv();
    // the first-run setup (web/js/setup.js): offered once, to a new data folder (no config.json, no session). Kept as
    // "pending" until it is done or put off, so a save in between (a folder added) does not lose it. A data folder
    // someone already uses never gets it by itself (OPTIONS opens it). The mock provider (CRUNCH_PROVIDER=mock: the
    // test servers and demos) is left alone
    if (!existed && !hasSessions() && envOf('PROVIDER') !== 'mock' && !this.file.setup) this.file.setup = { state: 'pending' };
  }

  // whether the page opens the first-run setup by itself. CRUNCH_SETUP=on always (development), off never
  get setupPending() {
    const e = envOf('SETUP');
    if (e !== undefined) return /^(on|1|true|yes)$/i.test(e.trim());
    return !!(this.file.setup && this.file.setup.state === 'pending');
  }

  // done: the last step was finished; later: put off ("Later"). Either way it does not open by itself again
  setSetup(state) {
    if (!SETUP_STATES.includes(state)) throw keyed('err.setupState');
    this.file.setup = { state, at: new Date().toISOString() };
    this.save();
  }

  // the built-in prohibitions a repository's user changed (server/prohibitions.js builtinsOf; GRIMOIRE → RULES):
  // { "<repository key>": { "<builtin id>": { off?: true, gm?: false } } }, only what differs from the default. Kept
  // in this file because no AI can read or write it (a key file): none can turn a built-in item off by itself
  builtinRules(key) {
    const all = this.file.builtinRules;
    const one = all && typeof all === 'object' ? all[key] : null;
    return one && typeof one === 'object' ? one : null;
  }
  setBuiltinRule(key, id, patch) {
    const all = this.file.builtinRules && typeof this.file.builtinRules === 'object' ? { ...this.file.builtinRules } : {};
    const folder = { ...(all[key] || {}) };
    const cur = { ...(folder[id] || {}), ...patch };
    if (cur.off !== true) delete cur.off;
    if (cur.gm !== false) delete cur.gm;
    if (Object.keys(cur).length) folder[id] = cur;
    else delete folder[id];
    if (Object.keys(folder).length) all[key] = folder;
    else delete all[key];
    if (Object.keys(all).length) this.file.builtinRules = all;
    else delete this.file.builtinRules;
    this.save();
  }

  // GameMaster autonomy switches, stored in config.json (a key file protected by builtin:keys, crunch-sh,
  // and outcome.js rollback so no AI can enable them by editing gm.json).
  get gmAutonomy() {
    const a = this.file.gmAutonomy && typeof this.file.gmAutonomy === 'object' ? this.file.gmAutonomy : {};
    return { lab: a.lab === true, prohibitions: a.prohibitions === true };
  }
  setGmAutonomy(v) {
    const a = v && typeof v === 'object' ? v : {};
    const next = { lab: a.lab === true, prohibitions: a.prohibitions === true };
    this.file.gmAutonomy = next;
    this.save();
    return next;
  }

  // the previous single-model OPTIONS wrote provider/model/baseURL/apiKey/vision at the top level
  migrateLegacy() {
    const f = this.file;
    if (!('provider' in f) && !('apiKey' in f) && !('model' in f) && !('baseURL' in f)) return;
    f.providers = f.providers || {};
    const model = f.model || 'deepseek-chat';
    if (f.apiKey || f.provider === 'openai') {
      if (!f.baseURL || /deepseek/i.test(f.baseURL)) {
        f.providers.deepseek = { ...(f.providers.deepseek || {}), apiKey: f.apiKey || undefined };
        f.defaultModel = `deepseek/${model}`;
      } else {
        f.providers.custom = { label: 'Custom', baseURL: f.baseURL, apiKey: f.apiKey || '', models: [{ id: model, label: model, vision: !!f.vision }] };
        f.defaultModel = `custom/${model}`;
      }
    } else if (f.provider === 'mock') f.defaultModel = 'mock/mock-agent';
    for (const k of ['provider', 'apiKey', 'model', 'baseURL', 'vision']) delete f[k];
  }

  readEnv() {
    const e = process.env;
    const baseURL = envOf('BASE_URL');
    const provider = envOf('PROVIDER');
    const out = { keys: {}, extra: null, defaultModel: null, locks: {} };
    if (baseURL) {
      // an OpenAI-compatible endpoint given on the command line becomes a locked "env" provider
      const model = envOf('MODEL') || 'default';
      out.extra = { id: 'env', label: 'ENV', baseURL, apiKey: envOf('API_KEY') || e.OPENAI_API_KEY || '', locked: true, models: [{ id: model, label: model, vision: envOf('VISION') === '1' }] };
      out.defaultModel = `env/${model}`;
    }
    if (e.OPENAI_API_KEY) out.keys.openai = 'OPENAI_API_KEY';
    if (e.OPENROUTER_API_KEY) out.keys.openrouter = 'OPENROUTER_API_KEY';
    if (provider === 'mock') out.defaultModel = 'mock/mock-agent';
    if (out.defaultModel) out.locks.defaultModel = provider === 'mock' ? envKey('PROVIDER') : envKey('BASE_URL');
    if (envOf('MAX_STEPS')) out.locks.maxSteps = envKey('MAX_STEPS');
    if (envOf('USAGE_AUTO')) out.locks.usageAuto = envKey('USAGE_AUTO');
    if (envOf('SH')) out.locks.crunchSh = envKey('SH');
    if (envOf('COMPUTER_USE_MCP')) out.locks.computerUseMcp = envKey('COMPUTER_USE_MCP');
    if (envOf('BG_LIMIT_MIN')) out.locks.bgLimitMin = envKey('BG_LIMIT_MIN');
    return out;
  }

  save() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.file, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, FILE); // whole or not at all
  }

  get maxSteps() {
    return Number(envOf('MAX_STEPS') ?? this.file.maxSteps ?? 0);
  }

  // ── providers ────────────────────────────────────────────────────────
  providers() {
    const list = [];
    const saved = this.file.providers;
    const add = (base, over = {}) => {
      const envName = this.env.keys[base.id] || (base.keyEnv && process.env[base.keyEnv] ? base.keyEnv : '');
      const apiKey = over.apiKey || (envName ? process.env[envName] : '') || base.apiKey || '';
      const models = (Array.isArray(over.models) && over.models.length ? over.models : base.models || []).map(cleanModel).filter(Boolean);
      list.push({
        id: base.id,
        label: over.label || base.label,
        kind: base.kind || 'openai',
        baseURL: over.baseURL || base.baseURL || '',
        apiKey,
        keySource: over.apiKey ? 'saved' : envName ? `env:${envName}` : base.apiKey ? 'env' : '',
        noKey: !!base.noKey || isLocalURL(over.baseURL || base.baseURL),
        builtin: !!base.builtin,
        locked: !!base.locked,
        customModels: Array.isArray(over.models) && over.models.length > 0,
        models,
      });
    };
    add(BUILTIN.mock);
    add(BUILTIN.deepseek, saved.deepseek || {});
    if (this.env.extra) add(this.env.extra);
    for (const [id, p] of Object.entries(saved)) {
      if (BUILTIN[id] || id === 'env' || retiredModel(id + '/') || !p || typeof p !== 'object') continue;
      const preset = PRESETS.find((x) => x.id === id) || {};
      add({ id, label: p.label || preset.label || id, baseURL: p.baseURL || preset.baseURL, keyEnv: preset.keyEnv, noKey: preset.noKey, models: [] }, p);
    }
    return list;
  }

  // external harnesses (Claude Code, Codex): set by server/index.js
  harnessProviders() {
    return this.harness ? this.harness.providers() : [];
  }

  // every model, in the order of every model list on screen (NEW SESSION, the model menu, OPTIONS, SETUP): the
  // harnesses first (harness/index.js MODULES: Claude Code, Codex, Grok Build, Antigravity and the other trial
  // agents, Gemini CLI), then the API providers, then the mock (canned answers, for tests and demos) last
  models() {
    const harness = [];
    const api = [];
    const mock = [];
    for (const h of this.harnessProviders()) {
      for (const m of h.models) {
        harness.push({ ref: `${h.id}/${m.id}`, provider: h.id, providerLabel: h.label, id: m.id, label: m.label, description: m.description || '', vision: m.vision !== false, efforts: m.efforts || null, ready: h.ready, reason: h.ready ? '' : h.reason, harness: true, ...(h.trial ? { trial: true } : {}) });
      }
    }
    for (const p of this.providers()) {
      const ready = p.kind === 'mock' || !!p.apiKey || p.noKey;
      for (const m of p.models) {
        (p.kind === 'mock' ? mock : api).push({ ref: `${p.id}/${m.id}`, provider: p.id, providerLabel: p.label, id: m.id, label: m.label, vision: p.kind === 'mock' || m.vision, efforts: m.efforts, ready, reason: ready ? '' : 'noKey' });
      }
    }
    return [...harness, ...api, ...mock].filter((m) => !retiredModel(m.ref));
  }

  resolve(ref) {
    if (!ref || typeof ref !== 'string' || retiredModel(ref)) return null;
    const i = ref.indexOf('/');
    if (i < 1) return null;
    // a harness model resolves even before (or without) the harness's live model list, so a
    // session keeps its model across restarts; "ready" says whether it can run right now
    const h = this.harnessProviders().find((x) => x.id === ref.slice(0, i));
    if (h) {
      const id = ref.slice(i + 1);
      const m = h.models.find((x) => x.id === id) || { id, label: id, efforts: null };
      return { ref, label: m.label, provider: 'harness', harness: h.id, providerLabel: h.label, model: m.id, vision: m.vision !== false, efforts: m.efforts || null, ready: h.ready, reason: h.reason };
    }
    const p = this.providers().find((x) => x.id === ref.slice(0, i));
    const m = p && p.models.find((x) => x.id === ref.slice(i + 1));
    if (!m) return null;
    return {
      ref,
      label: m.label,
      provider: p.kind === 'mock' ? 'mock' : 'openai',
      providerLabel: p.label,
      baseURL: p.baseURL,
      apiKey: p.apiKey,
      model: m.id,
      vision: p.kind === 'mock' || m.vision,
      efforts: m.efforts,
      ready: p.kind === 'mock' || !!p.apiKey || p.noKey,
    };
  }

  get defaultModel() {
    const want = this.env.defaultModel || this.file.defaultModel;
    // Preserve an unresolved selection until the user picks a replacement.
    if (retiredModel(want) || this.resolve(want)) return want;
    // first usable real model, else the mock
    const first = this.models().find((m) => m.ready && m.provider !== 'mock');
    return first ? first.ref : 'mock/mock-agent';
  }

  setDefaultModel(ref, effort) {
    if (this.env.locks.defaultModel || !this.resolve(ref)) return;
    this.file.defaultModel = ref;
    this.file.defaultEffort = effort || null;
    this.save();
  }

  get defaultEffort() {
    return this.file.defaultEffort || null;
  }

  upsertProvider(id, body = {}) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) throw keyed('err.providerId');
    if (['mock', 'env', 'crunchserver', 'claude-code', 'codex', 'grok', 'gemini', ...ACP_AGENT_IDS].includes(id)) throw keyed('err.idReserved');
    const cur = this.file.providers[id] || {};
    const next = { ...cur };
    if (body.label !== undefined) next.label = short(body.label, 40);
    if (body.baseURL !== undefined) {
      let ok = false;
      try {
        ok = /^https?:$/.test(new URL(String(body.baseURL)).protocol);
      } catch {
        ok = false;
      }
      if (!ok) throw keyed('err.baseUrlScheme');
      next.baseURL = String(body.baseURL).replace(/\/+$/, '');
    }
    if (body.clearKey) delete next.apiKey;
    else if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
      const k = body.apiKey.trim();
      if (k.length > 400 || /\s/.test(k)) throw keyed('err.keyFormat');
      next.apiKey = k;
    }
    if (body.models !== undefined) {
      if (!Array.isArray(body.models)) throw new Error('models must be a list');
      const ms = body.models.map(cleanModel).filter(Boolean);
      const seen = new Set();
      next.models = ms.filter((m) => !seen.has(m.id) && seen.add(m.id));
      if (!next.models.length && !BUILTIN[id]) throw keyed('err.needModel');
    }
    if (!BUILTIN[id] && !next.baseURL) throw keyed('err.baseUrlNeeded');
    this.file.providers[id] = next;
    this.save();
  }

  removeProvider(id) {
    if (BUILTIN[id]) {
      // a built-in provider can only be reset (key and model list)
      delete this.file.providers[id];
    } else delete this.file.providers[id];
    if (this.file.defaultModel && this.file.defaultModel.startsWith(`${id}/`)) delete this.file.defaultModel;
    this.save();
  }

  setMaxSteps(n) {
    if (this.env.locks.maxSteps) throw keyed('err.maxStepsLocked');
    const v = n === null || n === '' ? 0 : n;
    if (!Number.isInteger(v) || v < 0 || v > 1000) throw keyed('err.maxStepsRange');
    this.file.maxSteps = v;
    this.save();
  }

  // USAGE: the server reads every agent's usage every 30 minutes by itself (server/usage.js startAutoRecord).
  // On unless turned off in OPTIONS → DATA. CRUNCH_USAGE_AUTO=off (or 0) turns it off, any other value on;
  // either way the switch is locked.
  get usageAuto() {
    const e = envOf('USAGE_AUTO');
    if (e !== undefined) return !/^(off|0|false|no)$/i.test(e.trim());
    return this.file.usageAuto !== false;
  }

  setUsageAuto(v) {
    if (this.env.locks.usageAuto) throw keyed('err.usageAutoLocked');
    this.file.usageAuto = !!v;
    this.save();
  }

  // Dedicated Rust shell (server/sh/): ON by default. CRUNCH_SH=off (or 0 / false / no) forces it off and locks it.
  get crunchSh() {
    const e = envOf('SH');
    if (e !== undefined) return !/^(off|0|false|no)$/i.test(e.trim());
    return this.file.crunchSh !== false;
  }

  setCrunchSh(v) {
    if (this.env.locks.crunchSh) throw keyed('err.crunchShLocked');
    this.file.crunchSh = !!v;
    this.save();
  }

  // Shared crunch-mouse Streamable HTTP MCP auto-attach (server/computer-use-mcp.js): OFF by default.
  get computerUseMcp() {
    const e = envOf('COMPUTER_USE_MCP');
    if (e !== undefined) return /^(on|1|true|yes)$/i.test(e.trim());
    return this.file.computerUseMcp === true;
  }

  setComputerUseMcp(v) {
    if (this.env.locks.computerUseMcp) throw keyed('err.computerUseMcpLocked');
    this.file.computerUseMcp = !!v;
    this.save();
  }

  // the time an agent's background work may go on after its last answer, in minutes (server/harness/claude.js):
  // 0 = no limit, the default. A long job (training a model, a long test run) is never stopped by itself: the tab
  // says it works in the background, and the user stops it (STOP). CRUNCH_BG_LIMIT_MIN locks it
  get bgLimitMin() {
    const e = envOf('BG_LIMIT_MIN');
    const v = Number(e !== undefined ? e : this.file.bgLimitMin);
    return Number.isFinite(v) && v > 0 ? Math.min(Math.round(v), 7 * 24 * 60) : 0;
  }

  setBgLimitMin(v) {
    if (this.env.locks.bgLimitMin) throw keyed('err.bgLimitLocked');
    const n = Number(v);
    if (!BG_LIMITS.includes(n)) throw keyed('err.bgLimit');
    this.file.bgLimitMin = n;
    this.save();
  }

  // the storage (server/storage.js): days a session's scratch is kept after its last use (0: never deleted by itself),
  // and the free space under which the screen and GameMaster hear of it, in GB (0: not told). A value that is not one
  // of the choices is not taken (the screen offers only those)
  get cleanupDays() {
    const v = this.file.cleanupDays;
    return CLEANUP_DAYS.includes(v) ? v : 7;
  }

  setCleanupDays(v) {
    const n = Number(v);
    if (!CLEANUP_DAYS.includes(n)) return;
    this.file.cleanupDays = n;
    this.save();
  }

  get lowDiskGb() {
    const v = this.file.lowDiskGb;
    return LOW_DISK_GB.includes(v) ? v : 5;
  }

  setLowDiskGb(v) {
    const n = Number(v);
    if (!LOW_DISK_GB.includes(n)) return;
    this.file.lowDiskGb = n;
    this.save();
  }

  // permission mode for new sessions: read | ask | edit. FULL is never a default: it is picked
  // per session, on purpose
  get defaultPermission() {
    return ['read', 'ask', 'edit'].includes(this.file.defaultPermission) ? this.file.defaultPermission : 'ask';
  }

  setDefaultPermission(v) {
    if (!['read', 'ask', 'edit'].includes(v)) return;
    this.file.defaultPermission = v;
    this.save();
  }

  // AI reply language: 'ui' (same as the UI, default) | 'match' | a REPLY_LANGS id
  get replyLang() {
    return isReplyLang(this.file.replyLang) ? this.file.replyLang : 'ui';
  }

  setReplyLang(v) {
    if (!isReplyLang(v)) throw keyed('err.replyLang');
    this.file.replyLang = v;
    this.save();
  }

  // ── workspaces ───────────────────────────────────────────────────────
  get workspaces() {
    return this.file.workspaces.slice();
  }

  get lastWorkspace() {
    const w = this.file.lastWorkspace;
    return w && this.file.workspaces.includes(w) ? w : DEFAULT_WORKSPACE;
  }

  // A music library is never a workspace or part of the model configuration.
  get musicFolder() {
    return typeof this.file.musicFolder === 'string' ? this.file.musicFolder : '';
  }

  setMusicFolder(folder) {
    const before = this.file.musicFolder;
    if (folder) this.file.musicFolder = folder;
    else delete this.file.musicFolder;
    try {
      this.save();
    } catch (err) {
      this.file.musicFolder = before;
      throw err;
    }
  }

  addWorkspace(p, { last = false } = {}) {
    const abs = path.resolve(String(p || ''));
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      throw keyed('err.folderNotFound', { path: abs });
    }
    if (!st.isDirectory()) throw keyed('err.notFolder', { path: abs });
    const list = this.file.workspaces.filter((x) => x !== abs);
    list.unshift(abs);
    this.file.workspaces = list.slice(0, 30);
    if (last) this.file.lastWorkspace = abs;
    this.save();
    return abs;
  }

  removeWorkspace(p) {
    const abs = path.resolve(String(p || ''));
    this.file.workspaces = this.file.workspaces.filter((x) => x !== abs);
    if (!this.file.workspaces.length) this.file.workspaces = [DEFAULT_WORKSPACE];
    if (this.file.lastWorkspace === abs) delete this.file.lastWorkspace;
    this.save();
  }

  // what the OPTIONS screen sees: keys are never sent back, only where they come from
  public() {
    return {
      providers: this.providers().map((p) => ({
        id: p.id,
        label: p.label,
        kind: p.kind,
        baseURL: p.baseURL,
        hasKey: !!p.apiKey,
        keyHint: p.keySource === 'saved' && p.apiKey.length > 8 ? `••••${p.apiKey.slice(-4)}` : p.apiKey ? '••••' : '',
        keySource: p.keySource,
        noKey: p.noKey,
        builtin: p.builtin,
        locked: p.locked,
        customModels: p.customModels,
        models: p.models,
        // how USAGE reads it (server/usage-way.js): shown on the card in OPTIONS → MODELS
        usageWay: usageWayOf({ kind: p.kind, baseURL: p.baseURL, hasKey: !!p.apiKey }),
      })),
      presets: PRESETS,
      models: this.models(),
      defaultModel: this.defaultModel,
      defaultEffort: this.defaultEffort,
      maxSteps: this.maxSteps,
      usageAuto: this.usageAuto,
      crunchSh: this.crunchSh,
      computerUseMcp: this.computerUseMcp,
      bgLimitMin: this.bgLimitMin,
      bgLimits: BG_LIMITS,
      cleanupDays: this.cleanupDays,
      cleanupChoices: CLEANUP_DAYS,
      lowDiskGb: this.lowDiskGb,
      lowDiskChoices: LOW_DISK_GB,
      replyLang: this.replyLang,
      defaultPermission: this.defaultPermission,
      replyLangs: REPLY_LANGS,
      locks: this.env.locks,
      workspaces: this.workspaces,
      defaultWorkspace: DEFAULT_WORKSPACE,
      dataDir: DATA_DIR,
      autoApprove: envOf('AUTO_APPROVE') === '1',
      // the first-run setup (web/js/setup.js): opens by itself while pending
      setup: { pending: this.setupPending, state: (this.file.setup && this.file.setup.state) || null },
    };
  }
}

// ── folder browser (names of directories only) ─────────────────────────
const SKIP = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information']);
// the repository that contains `dir`, found by walking up like git does; null outside a repo
export function gitRoot(dir) {
  if (!dir) return null;
  let d = path.resolve(dir);
  for (let i = 0; i < 64; i++) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
}

export function gitBranch(dir) {
  const root = gitRoot(dir);
  if (!root) return '';
  try {
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) {
      // worktrees and submodules: ".git" is a file that says "gitdir: <path>"
      const m = fs.readFileSync(gitDir, 'utf8').match(/^gitdir:\s*(.+)$/m);
      if (!m) return '';
      gitDir = path.resolve(root, m[1].trim());
    }
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const m = head.match(/^ref: refs\/heads\/(.+)$/);
    return m ? m[1] : head.slice(0, 7);
  } catch {
    return '';
  }
}

export function listDirs(p) {
  const abs = path.resolve(p || os.homedir());
  let entries;
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch (err) {
    throw keyed('err.cantOpen', { path: abs, code: err.code || err.message });
  }
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name))
    .slice(0, 600)
    .map((e) => {
      const full = path.join(abs, e.name);
      return { name: e.name, path: full, git: fs.existsSync(path.join(full, '.git')) };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  const parent = path.dirname(abs);
  let roots = ['/'];
  if (process.platform === 'win32') roots = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => `${d}:\\`).filter((d) => fs.existsSync(d));
  return { path: abs, parent: parent !== abs ? parent : null, dirs, roots, home: os.homedir(), git: fs.existsSync(path.join(abs, '.git')), branch: gitBranch(abs) };
}
