// Equipments: what a session can put on besides the built-in tools. One equipment = one folder under
// DATA_DIR/equipments/<id>/ (out of the AI's reach, server/tools.js OFF_LIMITS):
//   equipment.json  the manifest the user approved at install: name, icon, colour, the MCP server to run
//                   (command, args, the variables it needs, shared or per folder) or to reach over HTTP (url,
//                   headers whose values are ${VARIABLES}), card looks per tool
//   env.json        the values of those variables (tokens…): written, never sent back to the browser
//   tools.json      the server's tool list from its last start (listing and weight work without starting it)
//   cards/*.png     card art
// The AI sees the equipped tools as a short listing (a <system-reminder>, cached like AGENTS.md) and two
// tools: equipment_tools (a tool's parameters) and use_equipment (run it; asks first like any write).
// The server process runs outside this one (pool.js); nothing an equipment brings runs inside the server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../settings.js';
import { estimateTokens } from '../tokens.js';
import { decodePNG } from '../characters/png.js';
import { McpPool } from './pool.js';
import { cleanEquipmentText, resolveCommand, fillHeaders, PICTURE_TYPES } from './mcp.js';

const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const VAR_REF = /\$\{([A-Za-z_][A-Za-z0-9_]{0,63})\}/g;
// an HTTP server's address: https, or http on this computer only (a token never goes over plain http to
// another machine); no user:password in it → the URL, or throws err.equip.badUrl
function safeUrl(raw, id) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    throw err(400, 'err.equip.badUrl', { id });
  }
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname);
  if (String(raw).length > 500 || u.username || u.password || !(u.protocol === 'https:' || (u.protocol === 'http:' && local))) throw err(400, 'err.equip.badUrl', { id });
  return u.href;
}

export const EQUIP_DIR = path.join(DATA_DIR, 'equipments');
// pictures equipment tools returned, for the LOG (server/index.js serves images from here); the newest 300 stay
export const EQUIP_IMAGE_DIR = path.join(EQUIP_DIR, '.images');
const KEEP_PICTURES = 300;
const MAX_PICTURE = 8 * 1024 * 1024;

function savePictures(dir, equipId, pictures) {
  const out = [];
  fs.mkdirSync(dir, { recursive: true });
  for (const p of pictures || []) {
    const buf = Buffer.from(String(p.data || ''), 'base64');
    if (!buf.length || buf.length > MAX_PICTURE || !PICTURE_TYPES[p.mime]) continue;
    const file = path.join(dir, `${equipId}-${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}${PICTURE_TYPES[p.mime]}`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
    out.push(file);
  }
  try {
    const all = fs.readdirSync(dir).map((f) => ({ f, at: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at);
    for (const old of all.slice(KEEP_PICTURES)) fs.rmSync(path.join(dir, old.f), { force: true });
  } catch {
    /* the pictures stay; only the oldest are removed */
  }
  return out;
}
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TOOL_NAME = /^[\w.*-]{1,64}$/;
export const ACTS = ['scan', 'read', 'search', 'exec', 'forge', 'summon', 'rummage', 'generic'];
const MAX_ART = 256 * 1024;
const MAX_SHARE = 3 * 1024 * 1024;

const err = (status, key, vars) => Object.assign(new Error(key), { status, key, vars });
const readJson = (p, dflt) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return dflt;
  }
};
const writeJson = (p, v, mode) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(`${p}.tmp`, JSON.stringify(v, null, 2), mode ? { mode } : undefined);
  fs.renameSync(`${p}.tmp`, p);
};
const str = (v, max) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const slug = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '') || 'equipment';

// a manifest from anywhere (an import, a file on disk) → a clean one, or throws err.equip.*
export function cleanManifest(m) {
  if (!m || typeof m !== 'object') throw err(400, 'err.equip.bad');
  const id = String(m.id || '');
  if (!ID.test(id)) throw err(400, 'err.equip.badId', { id: id.slice(0, 40) });
  const mcp = m.mcp && typeof m.mcp === 'object' ? m.mcp : null;
  if (!mcp) throw err(400, 'err.equip.noServer', { id });
  const looks = {
    format: 'crunch-equipment',
    v: 1,
    id,
    name: str(m.name || id, 40) || id,
    icon: str(m.icon || '🎒', 4) || '🎒',
    color: /^#[0-9a-f]{6}$/i.test(m.color || '') ? m.color : '#00e5ff',
    description: str(m.description, 300),
  };
  const cards = {};
  for (const [tool, c] of Object.entries(m.cards && typeof m.cards === 'object' ? m.cards : {}).slice(0, 200)) {
    if (!TOOL_NAME.test(tool) || !c || typeof c !== 'object') continue;
    const card = {};
    if (Number.isInteger(c.rarity) && c.rarity >= 0 && c.rarity <= 5) card.rarity = c.rarity;
    if (ACTS.includes(c.act)) card.act = c.act;
    if (typeof c.art === 'string' && /^cards\/[\w-]{1,60}\.png$/.test(c.art)) card.art = c.art;
    if (Object.keys(card).length) cards[tool] = card;
  }
  // an HTTP server: its URL and headers; a header value names the equipment's variables as ${NAME}
  if (mcp.url != null && mcp.url !== '') {
    const url = safeUrl(mcp.url, id);
    const headers = {};
    for (const [k, v] of Object.entries(mcp.headers && typeof mcp.headers === 'object' ? mcp.headers : {}).slice(0, 20)) {
      if (!HEADER_NAME.test(k) || typeof v !== 'string' || v.length > 1000 || /[\r\n\0]/.test(v)) throw err(400, 'err.equip.badHeader', { id, name: String(k).slice(0, 64) });
      headers[k] = v;
    }
    const env = (Array.isArray(mcp.env) ? mcp.env : []).filter((n) => typeof n === 'string' && ENV_NAME.test(n));
    for (const v of Object.values(headers)) for (const r of v.matchAll(VAR_REF)) if (!env.includes(r[1])) env.push(r[1]);
    return { ...looks, mcp: { transport: 'http', url, headers, env: env.slice(0, 20), scope: 'shared' }, cards };
  }
  const command = String(mcp.command || '').trim();
  if (!command || command.length > 300 || /[\r\n\0]/.test(command)) throw err(400, 'err.equip.badCommand', { id });
  const args = Array.isArray(mcp.args) ? mcp.args : [];
  if (args.length > 40 || args.some((a) => typeof a !== 'string' || a.length > 1000 || /[\0]/.test(a))) throw err(400, 'err.equip.badArgs', { id });
  const env = (Array.isArray(mcp.env) ? mcp.env : []).filter((n) => typeof n === 'string' && ENV_NAME.test(n)).slice(0, 20);
  const usesFolder = args.some((a) => a.includes('${workspace}'));
  const scope = mcp.scope === 'folder' || usesFolder ? 'folder' : 'shared';
  return { ...looks, mcp: { transport: 'stdio', command, args, env, scope }, cards };
}

// The text the user pasted or the file they chose → [{ manifest, env, files }]. It can be:
//   - a .crunch-equipment.json (one manifest, card art inside as base64)
//   - an MCP config: { "mcpServers": { "<name>": { command, args, env } } } (Claude Code, Codex and most
//     MCP READMEs use it), or one server { command, args, env } — one equipment per server
//   - an HTTP server in the same config: { "type": "http", "url": …, "headers": {…} }. A header value written
//     out (a token) becomes a variable (HEADER_<NAME>) whose value goes to env.json, never into the manifest;
//     "${NAME}" in a header stays a variable to fill in. The old SSE-only transport ("type": "sse") is refused.
export function parseImport(text, { name } = {}) {
  if (String(text || '').length > MAX_SHARE) throw err(413, 'err.equip.tooBig');
  let j;
  try {
    j = JSON.parse(String(text || ''));
  } catch {
    throw err(400, 'err.equip.notJson');
  }
  if (j && j.format === 'crunch-equipment') {
    const manifest = cleanManifest(j);
    const files = {};
    let total = 0;
    for (const [rel, b64] of Object.entries(j.files && typeof j.files === 'object' ? j.files : {})) {
      if (!/^cards\/[\w-]{1,60}\.png$/.test(rel) || typeof b64 !== 'string') continue;
      const buf = Buffer.from(b64, 'base64');
      total += buf.length;
      if (buf.length > MAX_ART || total > MAX_SHARE) throw err(413, 'err.equip.tooBig');
      try {
        const img = decodePNG(buf);
        if (img.width > 512 || img.height > 512) continue;
      } catch {
        continue; // not a picture: left out
      }
      files[rel] = buf;
    }
    return [{ manifest, env: {}, files }];
  }
  const servers = j && j.mcpServers && typeof j.mcpServers === 'object' ? j.mcpServers : j && (j.command || j.url) ? { [name || j.name || 'mcp']: j } : null;
  if (!servers || !Object.keys(servers).length) throw err(400, 'err.equip.unknownFormat');
  return Object.entries(servers)
    .slice(0, 20)
    .map(([key, s]) => {
      if (s && typeof s === 'object' && s.type === 'sse') throw err(400, 'err.equip.sseOnly', { id: slug(key) });
      if (s && typeof s === 'object' && (s.url || s.type === 'http' || s.type === 'streamable-http')) {
        const headers = {};
        const env = {};
        for (const [k, v] of Object.entries(s.headers && typeof s.headers === 'object' ? s.headers : {})) {
          if (typeof v !== 'string') continue;
          if (/\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(v)) headers[k] = v;
          else if (/^authorization$/i.test(k) && /^Bearer\s+\S/i.test(v)) {
            // a bearer token: only the token is the value (Codex takes it as bearer_token_env_var)
            headers[k] = 'Bearer ${BEARER_TOKEN}';
            env.BEARER_TOKEN = v.replace(/^Bearer\s+/i, '').slice(0, 4095);
          } else {
            const n = `HEADER_${String(k).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`.slice(0, 64);
            headers[k] = `\${${n}}`;
            env[n] = v.slice(0, 4095);
          }
        }
        const manifest = cleanManifest({ id: slug(key), name: key, mcp: { url: s.url, headers } });
        return { manifest, env, files: {} };
      }
      if (!s || typeof s !== 'object' || !s.command) throw err(400, 'err.equip.noCommand', { id: slug(key) });
      const envVals = s.env && typeof s.env === 'object' ? s.env : {};
      const manifest = cleanManifest({ id: slug(key), name: key, mcp: { command: s.command, args: s.args || [], env: Object.keys(envVals), scope: s.scope } });
      const env = {};
      for (const [k, v] of Object.entries(envVals)) if (ENV_NAME.test(k) && typeof v === 'string' && v.length < 4096) env[k] = v;
      return { manifest, env, files: {} };
    });
}

// what the browser may see of an install candidate or an installed one (never the variable values)
const commandLine = (mcp) =>
  mcp.transport === 'http'
    ? `${mcp.url}${Object.keys(mcp.headers).length ? `  (headers: ${Object.keys(mcp.headers).join(', ')})` : ''}`
    : [mcp.command, ...mcp.args].map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ');

export class Equipments {
  constructor({ dir = EQUIP_DIR, pool = new McpPool() } = {}) {
    this.dir = dir;
    this.pool = pool;
    this.items = new Map(); // id → { manifest, tools, toolsAt, error }
    fs.mkdirSync(dir, { recursive: true });
    this.load();
  }

  load() {
    this.items.clear();
    for (const id of fs.readdirSync(this.dir)) {
      if (!ID.test(id)) continue;
      const raw = readJson(path.join(this.dir, id, 'equipment.json'), null);
      if (!raw) continue;
      try {
        const manifest = cleanManifest({ ...raw, id });
        const cache = readJson(path.join(this.dir, id, 'tools.json'), null);
        this.items.set(id, { manifest, tools: cache && Array.isArray(cache.tools) ? cache.tools : null, toolsAt: (cache && cache.at) || 0, error: '' });
      } catch {
        /* a broken manifest is skipped */
      }
    }
    this.state = readJson(path.join(this.dir, 'state.json'), { defaults: [] });
    this.state.defaults = (this.state.defaults || []).filter((id) => this.items.has(id));
  }

  get(id) {
    const it = this.items.get(id);
    if (!it) throw err(404, 'err.equip.notFound', { id: String(id).slice(0, 40) });
    return it;
  }

  envOf(id) {
    return readJson(path.join(this.dir, id, 'env.json'), {});
  }

  // the equipped listing the AI reads, and its weight in tokens (the per-turn cost of wearing it)
  listingOf(id) {
    const { manifest: m, tools } = this.get(id);
    const names = tools ? tools.map((t) => t.name) : null;
    return `- ${m.id} (${m.name})${m.description ? `: ${m.description.slice(0, 120)}` : ''}\n  tools: ${names ? (names.length ? names.join(', ') : '(none)') : '(not read yet: call equipment_tools to see them)'}`;
  }

  weightOf(id) {
    const it = this.get(id);
    return { weight: Math.round(estimateTokens(this.listingOf(id))), full: it.tools ? Math.round(estimateTokens(JSON.stringify(it.tools))) : null };
  }

  summary(id) {
    const it = this.get(id);
    const m = it.manifest;
    const env = this.envOf(id);
    const running = this.pool.status().filter((s) => s.equipId === id);
    return {
      id,
      name: m.name,
      icon: m.icon,
      color: m.color,
      description: m.description,
      scope: m.mcp.scope,
      transport: m.mcp.transport,
      command: commandLine(m.mcp),
      env: m.mcp.env.map((n) => ({ name: n, set: !!env[n], hint: env[n] ? (String(env[n]).length > 8 ? `••••${String(env[n]).slice(-4)}` : '••••') : '' })),
      tools: it.tools ? it.tools.map((t) => ({ name: t.name, description: t.description.slice(0, 200) })) : null,
      toolsAt: it.toolsAt,
      cards: m.cards,
      ...this.weightOf(id),
      running: running.map((r) => ({ folder: r.folder, busy: r.busy, starting: r.starting })),
      error: it.error,
      isDefault: this.state.defaults.includes(id),
    };
  }

  list() {
    return [...this.items.keys()].sort().map((id) => this.summary(id));
  }

  defaults() {
    return this.state.defaults.slice();
  }

  setDefault(id, on) {
    this.get(id);
    const d = new Set(this.state.defaults);
    if (on) d.add(id);
    else d.delete(id);
    this.state.defaults = [...d];
    writeJson(path.join(this.dir, 'state.json'), this.state);
  }

  // an import, checked but not installed: what the confirmation shows (the command it will run…)
  preview(text, opts) {
    return parseImport(text, opts).map(({ manifest, env, files }) => ({
      id: manifest.id,
      name: manifest.name,
      icon: manifest.icon,
      color: manifest.color,
      description: manifest.description,
      scope: manifest.mcp.scope,
      transport: manifest.mcp.transport,
      command: commandLine(manifest.mcp),
      env: manifest.mcp.env.map((n) => ({ name: n, given: !!env[n] })),
      cards: Object.keys(manifest.cards).length,
      art: Object.keys(files).length,
      exists: this.items.has(manifest.id),
    }));
  }

  install(text, { replace = false, name } = {}) {
    const list = parseImport(text, { name });
    for (const { manifest } of list) if (this.items.has(manifest.id) && !replace) throw err(409, 'err.equip.exists', { id: manifest.id });
    const ids = [];
    for (const { manifest, env, files } of list) {
      const dir = path.join(this.dir, manifest.id);
      if (this.items.has(manifest.id)) this.pool.stopEquip(manifest.id);
      fs.rmSync(path.join(dir, 'cards'), { recursive: true, force: true });
      fs.rmSync(path.join(dir, 'tools.json'), { force: true });
      writeJson(path.join(dir, 'equipment.json'), manifest);
      const keep = { ...this.envOf(manifest.id), ...env };
      for (const k of Object.keys(keep)) if (!manifest.mcp.env.includes(k)) delete keep[k];
      writeJson(path.join(dir, 'env.json'), keep, 0o600);
      for (const [rel, buf] of Object.entries(files)) {
        fs.mkdirSync(path.join(dir, 'cards'), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), buf);
      }
      ids.push(manifest.id);
    }
    this.load();
    return ids;
  }

  remove(id) {
    this.get(id);
    this.pool.stopEquip(id);
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    this.load();
    if (this.state.defaults.includes(id)) this.setDefault(id, false);
  }

  // the variable values (write-only: an empty string removes one)
  setEnv(id, values) {
    const { manifest } = this.get(id);
    const env = this.envOf(id);
    for (const [k, v] of Object.entries(values || {})) {
      if (!manifest.mcp.env.includes(k)) continue;
      if (v === '' || v == null) delete env[k];
      else env[k] = String(v).slice(0, 4096);
    }
    writeJson(path.join(this.dir, id, 'env.json'), env, 0o600);
    this.pool.stopEquip(id); // the next call starts it with the new values
  }

  // a .crunch-equipment.json to hand to someone else: the manifest and the card art, never the values
  exportShare(id) {
    const { manifest } = this.get(id);
    const files = {};
    const cards = path.join(this.dir, id, 'cards');
    if (fs.existsSync(cards)) for (const f of fs.readdirSync(cards)) if (/^[\w-]{1,60}\.png$/.test(f)) files[`cards/${f}`] = fs.readFileSync(path.join(cards, f)).toString('base64');
    return { ...manifest, files };
  }

  artFile(id, file) {
    this.get(id);
    if (!/^[\w-]{1,60}\.png$/.test(file)) return null;
    const p = path.join(this.dir, id, 'cards', file);
    return fs.existsSync(p) ? p : null;
  }

  // start the server (if it isn't running), read its tools, keep them
  async refreshTools(id, { workspace, signal } = {}) {
    const it = this.get(id);
    const lease = await this.acquire(id, { workspace, signal });
    try {
      it.tools = await lease.client.listTools();
      it.toolsAt = Date.now();
      it.error = '';
      writeJson(path.join(this.dir, id, 'tools.json'), { at: it.toolsAt, tools: it.tools });
      return it.tools;
    } catch (e) {
      it.error = cleanEquipmentText(e.message || e, this.envOf(id)).slice(0, 300);
      throw new Error(it.error);
    } finally {
      this.pool.release(lease.key);
    }
  }

  async acquire(id, { workspace, signal } = {}) {
    const it = this.get(id);
    const env = this.envOf(id);
    const missing = it.manifest.mcp.env.filter((n) => !env[n]);
    if (missing.length) throw err(400, 'err.equip.needsEnv', { id, names: missing.join(', ') });
    try {
      // a shared server works in the temp folder (never in its own equipment folder: Windows could not remove a
      // folder a running process sits in); a folder server works in the work folder
      const lease = await this.pool.acquire(it.manifest, { workspace, env, cwd: os.tmpdir(), signal });
      it.error = '';
      return lease;
    } catch (e) {
      it.error = cleanEquipmentText(e.message || e, env).slice(0, 300);
      throw new Error(it.error);
    }
  }

  // what a turn gets for its equipped ids (unknown ids are dropped)
  kit(ids, { workspace } = {}) {
    const list = [...new Set(ids || [])].filter((id) => this.items.has(id));
    if (!list.length) return null;
    return new Kit(this, list, workspace);
  }
}

// The equipped set for one turn: the listing for the AI and the two tools behind it.
class Kit {
  constructor(mgr, ids, workspace) {
    this.mgr = mgr;
    this.ids = ids;
    this.workspace = workspace;
  }

  get listing() {
    return [
      'You are wearing equipment: extra tools from MCP servers. They are not in your tool list.',
      'Two tools reach them, named exactly equipment_tools and use_equipment. Call equipment_tools (with the equipment id or a word to search) to read a tool\'s parameters, then use_equipment with tool "<equipment>/<tool>" and its arguments. use_equipment asks the user first.',
      '',
      ...this.ids.map((id) => this.mgr.listingOf(id)),
    ].join('\n');
  }

  get key() {
    return this.ids.map((id) => `${id}:${this.mgr.get(id).toolsAt}`).join('|');
  }

  get weight() {
    return this.ids.reduce((s, id) => s + this.mgr.weightOf(id).weight, 0);
  }

  async toolsOf(id, signal) {
    const it = this.mgr.get(id);
    if (it.tools) return it.tools;
    return this.mgr.refreshTools(id, { workspace: this.workspace, signal });
  }

  // equipment_tools: the matching tools with their parameters
  async find({ query = '', equipment = '' } = {}, signal) {
    const q = String(query || '').toLowerCase().trim();
    const ids = equipment ? this.ids.filter((id) => id === equipment) : this.ids;
    if (!ids.length) return { ok: false, output: `No equipped equipment named "${equipment}". Equipped: ${this.ids.join(', ')}.`, summary: 'not equipped' };
    const hits = [];
    const errors = [];
    for (const id of ids) {
      let tools;
      try {
        tools = await this.toolsOf(id, signal);
      } catch (e) {
        errors.push(`${id}: ${e.key ? `${e.key} ${JSON.stringify(e.vars || {})}` : e.message}`);
        continue;
      }
      for (const t of tools) {
        if (!q || `${t.name} ${t.description}`.toLowerCase().includes(q)) hits.push({ tool: `${id}/${t.name}`, description: t.description.slice(0, 400), parameters: t.inputSchema });
      }
    }
    const shown = hits.slice(0, 12);
    const lines = shown.map((h) => JSON.stringify(h));
    if (hits.length > shown.length) lines.push(`(${hits.length - shown.length} more: search with a narrower word)`);
    if (errors.length) lines.push(`could not start: ${errors.join('; ')}`);
    return { ok: shown.length > 0, output: lines.join('\n') || 'no matching tool', summary: `${shown.length} tools` };
  }

  // Claude Code starts MCP servers itself (--mcp-config): the config for this kit, written to a file only this
  // turn uses (it carries the equipment's values) in the data folder, out of the AI's reach; dispose() removes
  // it. An equipment whose program is missing or whose values are not set is left out.
  harnessConfig() {
    const mcpServers = {};
    for (const id of this.ids) {
      const { manifest } = this.mgr.get(id);
      const env = this.mgr.envOf(id);
      if (manifest.mcp.env.some((n) => !env[n])) continue;
      if (manifest.mcp.transport === 'http') {
        mcpServers[id] = { type: 'http', url: manifest.mcp.url, headers: fillHeaders(manifest.mcp.headers, env) };
        continue;
      }
      let bin;
      try {
        bin = resolveCommand(manifest.mcp.command);
      } catch {
        continue;
      }
      const root = manifest.mcp.scope === 'folder' ? path.resolve(this.workspace || '.') : null;
      const args = manifest.mcp.args.map((a) => (root ? a.split('${workspace}').join(root) : a));
      mcpServers[id] = { type: 'stdio', command: bin.command, args: [...bin.prefix, ...args], env };
    }
    const ids = Object.keys(mcpServers);
    if (!ids.length) return null;
    const dir = path.join(path.dirname(this.mgr.dir), 'run');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `mcp-${crypto.randomBytes(6).toString('hex')}.json`);
    fs.writeFileSync(file, JSON.stringify({ mcpServers }), { mode: 0o600 });
    return { file, ids, dispose: () => fs.rmSync(file, { force: true }) };
  }

  // Codex takes MCP servers as -c overrides of its config (~/.codex/config.toml itself is never touched):
  // command, args, the variables to pass through (their values go in the Codex process's environment), and
  // default_tools_approval_mode = "prompt", without which Codex runs MCP tools without asking (checked with a
  // real Codex 0.172 turn: with "prompt" it sends mcpServer/elicitation/request, kind mcp_tool_call, first).
  // An HTTP server goes as url, and "Authorization: Bearer ${VAR}" as bearer_token_env_var = "VAR" (the keys
  // `codex mcp add --url … --bearer-token-env-var` writes, Codex 0.172); an HTTP equipment with any other
  // header is left out for Codex (how Codex takes other headers is not checked).
  codexConfig() {
    const args = [];
    const env = {};
    const ids = [];
    for (const id of this.ids) {
      const { manifest } = this.mgr.get(id);
      const values = this.mgr.envOf(id);
      if (manifest.mcp.env.some((n) => !values[n])) continue;
      if (manifest.mcp.transport === 'http') {
        const hs = Object.entries(manifest.mcp.headers);
        const bearer = hs.length === 1 && /^authorization$/i.test(hs[0][0]) ? hs[0][1].match(/^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/) : null;
        if (hs.length && !bearer) continue;
        const key = `mcp_servers.${id}`;
        args.push('-c', `${key}.url=${JSON.stringify(manifest.mcp.url)}`, '-c', `${key}.default_tools_approval_mode="prompt"`);
        if (bearer) {
          args.push('-c', `${key}.bearer_token_env_var=${JSON.stringify(bearer[1])}`);
          env[bearer[1]] = values[bearer[1]];
        }
        ids.push(id);
        continue;
      }
      let bin;
      try {
        bin = resolveCommand(manifest.mcp.command);
      } catch {
        continue;
      }
      const root = manifest.mcp.scope === 'folder' ? path.resolve(this.workspace || '.') : null;
      const a = manifest.mcp.args.map((x) => (root ? x.split('${workspace}').join(root) : x));
      const key = `mcp_servers.${id}`;
      // JSON strings are valid TOML basic strings, so JSON.stringify quotes paths and arrays safely
      args.push('-c', `${key}.command=${JSON.stringify(bin.command)}`, '-c', `${key}.args=${JSON.stringify([...bin.prefix, ...a])}`, '-c', `${key}.default_tools_approval_mode="prompt"`);
      if (manifest.mcp.env.length) {
        args.push('-c', `${key}.env_vars=${JSON.stringify(manifest.mcp.env)}`);
        for (const n of manifest.mcp.env) env[n] = values[n];
      }
      ids.push(id);
    }
    // Only MCP needs these values, never the shell spawned by Codex.
    for (const n of Object.keys(env)) args.push('-c', `shell_environment_policy.set.${n}=""`);
    return ids.length ? { args, env, ids } : null;
  }

  // ACP agents that take MCP servers in session/new and session/load (Grok Build; checked with a real grok 1.0.100
  // turn: it starts them itself, and asks session/request_permission before each use of their tools, which it calls
  // "<server>__<tool>" through its use_tool). The ACP shapes: stdio { name, command, args, env: [{ name, value }] },
  // http { type: 'http', name, url, headers: [{ name, value }] }. The values go in the request itself (no file).
  // An equipment whose program is missing or whose values are not set is left out.
  acpConfig() {
    const mcpServers = [];
    for (const id of this.ids) {
      const { manifest } = this.mgr.get(id);
      const env = this.mgr.envOf(id);
      if (manifest.mcp.env.some((n) => !env[n])) continue;
      const pairs = (o) => Object.entries(o || {}).map(([name, value]) => ({ name, value: String(value) }));
      if (manifest.mcp.transport === 'http') {
        mcpServers.push({ type: 'http', name: id, url: manifest.mcp.url, headers: pairs(fillHeaders(manifest.mcp.headers, env)) });
        continue;
      }
      let bin;
      try {
        bin = resolveCommand(manifest.mcp.command);
      } catch {
        continue;
      }
      const root = manifest.mcp.scope === 'folder' ? path.resolve(this.workspace || '.') : null;
      const args = manifest.mcp.args.map((a) => (root ? a.split('${workspace}').join(root) : a));
      mcpServers.push({ name: id, command: bin.command, args: [...bin.prefix, ...args], env: pairs(env) });
    }
    return mcpServers.length ? { mcpServers, ids: mcpServers.map((s) => s.name) } : null;
  }

  // a tool named by itself: "github/get_me", or "get_me" when exactly one equipped equipment has it → its full
  // name, or null
  findTool(name) {
    const n = String(name || '');
    if (this.resolve(n)) return n;
    const hits = [];
    for (const id of this.ids) {
      const it = this.mgr.get(id);
      if (it.tools && it.tools.some((t) => t.name === n)) hits.push(`${id}/${n}`);
    }
    return hits.length === 1 ? hits[0] : null;
  }

  // "<equipment>/<tool>" → what the approval and the arena card show, or null
  resolve(full) {
    const m = String(full || '').match(/^([a-z0-9][a-z0-9-]{0,31})\/(.{1,64})$/);
    if (!m || !this.ids.includes(m[1])) return null;
    const it = this.mgr.get(m[1]);
    const tool = m[2];
    const def = it.tools ? it.tools.find((t) => t.name === tool) : null;
    if (it.tools && !def) return null;
    const c = it.manifest.cards[tool] || it.manifest.cards['*'] || {};
    return {
      id: m[1],
      tool,
      full: `${m[1]}/${tool}`,
      equip: { id: m[1], name: it.manifest.name, icon: it.manifest.icon, color: it.manifest.color },
      card: { ...(c.rarity != null ? { rarity: c.rarity } : {}), ...(c.act ? { act: c.act } : {}), ...(c.art ? { art: `/api/equipments/${m[1]}/${c.art}` } : {}) },
      readOnly: !!(def && def.annotations && def.annotations.readOnlyHint),
    };
  }

  // use_equipment: run it (the approval came first)
  async call(full, args, signal) {
    const r = this.resolve(full);
    if (!r) return { ok: false, output: `Unknown equipment tool "${full}". Call equipment_tools to see the tools.`, summary: 'unknown tool' };
    let lease;
    try {
      lease = await this.mgr.acquire(r.id, { workspace: this.workspace, signal });
    } catch (e) {
      return { ok: false, output: `The equipment "${r.id}" could not start: ${e.key ? `${e.key} ${JSON.stringify(e.vars || {})}` : e.message}`, summary: 'could not start' };
    }
    try {
      const res = await lease.client.callTool(r.tool, args, { signal });
      if (!res.pictures) return res;
      const { pictures, ...rest } = res;
      const images = savePictures(path.join(this.mgr.dir, '.images'), r.id, pictures);
      return images.length ? { ...rest, images } : rest;
    } catch (e) {
      return { ok: false, output: `${r.full} failed: ${e.message}`, summary: 'failed' };
    } finally {
      this.mgr.pool.release(lease.key);
    }
  }
}
