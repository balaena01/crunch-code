// Compose with the existing GM / equipment kit before the optional Sh and Mouse wrappers.
import fs from 'node:fs';
import path from 'node:path';
import { id } from './policy.js';
import { TOOLS } from './tools.js';

const SERVER = 'crunch-search';
const CODEX = 'crunch_search';
const ENV = 'CRUNCH_SEARCH_TOKEN';
const names = new Set(TOOLS.map((t) => t.name));

export function searchKit(base, url, token, runDir) {
  const headers = { Authorization: 'Bearer ' + token };
  // Claude also loads user and project servers. Only this turn's explicit configuration owns this alias.
  const claudeServer = SERVER + '-' + id();
  return {
    ids: [...(base?.ids || []), SERVER],
    claudeServer,
    get key() { return (base?.key || '') + '|search'; },
    get weight() { return base?.weight || 0; },
    get listing() { return base?.listing || ''; },
    find: (...args) => base ? base.find(...args) : Promise.resolve({ ok: false, output: 'no equipment', summary: 'none' }),
    call: (...args) => base ? base.call(...args) : Promise.resolve({ ok: false, output: 'no equipment', summary: 'none' }),
    toolsOf: (...args) => base ? base.toolsOf(...args) : Promise.resolve([]),
    findTool: (name) => base?.findTool(name) || null,
    resolve(full) {
      const alias = typeof full === 'string' && full.startsWith(claudeServer + '/');
      const m = /^crunch[-_]search\/([a-z]+)$/.exec(alias ? SERVER + full.slice(claudeServer.length) : full);
      if (m && names.has(m[1])) return { full: SERVER + '/' + m[1], id: SERVER, tool: m[1], selfGuarded: true, searchPrivate: true, readOnly: false };
      return base?.resolve(full) || null;
    },
    codexConfig() {
      const b = base?.codexConfig();
      const key = 'mcp_servers.' + CODEX;
      return {
        ids: [...(b?.ids || []), CODEX], env: { ...b?.env, [ENV]: token },
        args: [...(b?.args || []), '-c', key + '.url=' + JSON.stringify(url),
          '-c', key + '.bearer_token_env_var=' + JSON.stringify(ENV), '-c', key + '.default_tools_approval_mode="prompt"',
          '-c', key + '.tool_timeout_sec=900', '-c', 'shell_environment_policy.set.' + ENV + '=""'],
      };
    },
    acpConfig() {
      const b = base?.acpConfig();
      return {
        // Match a flattened mcp_crunch_search_* name before the shorter GM server id.
        ids: [SERVER, ...(b?.ids || [])],
        mcpServers: [...(b?.mcpServers || []), { type: 'http', name: SERVER, url, headers: [{ name: 'Authorization', value: headers.Authorization }] }],
      };
    },
    harnessConfig() {
      const b = base?.harnessConfig();
      try {
        const servers = b ? JSON.parse(fs.readFileSync(b.file, 'utf8')).mcpServers : {};
        if (!servers || [SERVER, CODEX, claudeServer].some((key) => Object.hasOwn(servers, key))) throw new Error();
        servers[claudeServer] = { type: 'http', url, headers, timeout: 900000 };
        fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
        const file = path.join(runDir, 'mcp-' + id() + '.json');
        fs.writeFileSync(file, JSON.stringify({ mcpServers: servers }), { flag: 'wx', mode: 0o600 });
        return {
          file, ids: Object.keys(servers),
          dispose() {
            try { fs.rmSync(file, { force: true }); } finally { b?.dispose(); }
          },
        };
      } catch {
        b?.dispose();
        throw new Error('Search configuration unavailable');
      }
    },
  };
}
