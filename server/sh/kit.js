// Built-in crunch-sh MCP kit for external CLI harnesses (Claude Code, Codex, ACP).
// Composes cleanly with existing equipment, GameMaster, and Swarm kits (base),
// marks crunch-sh tools as `selfGuarded: true` so harness permission hooks pass them
// through without a duplicate BOSS prompt (approval, prohibitions, and outcome guard
// execute once inside POST /api/sh/mcp).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../settings.js';

export const SH_MCP_SERVER = 'crunch-sh';
export const SH_MCP_CODEX_SERVER = 'crunch_sh';
export const SH_MCP_TOKEN_ENV = 'CRUNCH_SH_TOKEN';
export const SH_MCP_TOOL_NAMES = new Set(['run', 'run_batch', 'session']);

// Wait ceiling for CLI MCP calls (15 min), matching GameMaster's MCP wait window so a
// BOSS prompt or prohibition warning never hits a CLI's shorter idle tool timeout.
const HARNESS_WAIT_MS = 15 * 60 * 1000;

export function isShMcpServer(name) {
  const s = String(name || '').trim().toLowerCase();
  return s === SH_MCP_SERVER || s === SH_MCP_CODEX_SERVER;
}

export function isShMcpTool(server, tool) {
  return isShMcpServer(server) && (!tool || SH_MCP_TOOL_NAMES.has(String(tool)));
}

export function shKit({ url, token, base = null }) {
  const header = { Authorization: `Bearer ${token}` };
  return {
    ids: [...(base ? base.ids : []), SH_MCP_SERVER],
    hasCrunchSh: true,
    get key() {
      return `${base ? base.key : ''}|sh`;
    },
    get weight() {
      return base ? base.weight : 0;
    },
    // Claude Code: merge crunch-sh HTTP MCP into one --mcp-config file in DATA_DIR/run (mode 600).
    harnessConfig() {
      const b = base ? base.harnessConfig() : null;
      let servers = {};
      if (b) {
        try {
          servers = JSON.parse(fs.readFileSync(b.file, 'utf8')).mcpServers || {};
        } catch {
          servers = {};
        }
      }
      servers[SH_MCP_SERVER] = { type: 'http', url, headers: header, timeout: HARNESS_WAIT_MS };
      const dir = path.join(DATA_DIR, 'run');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `mcp-${crypto.randomBytes(6).toString('hex')}.json`);
      fs.writeFileSync(file, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
      return {
        file,
        ids: [...Object.keys(servers)],
        dispose: () => {
          fs.rmSync(file, { force: true });
          if (b) b.dispose();
        },
      };
    },
    // Codex: pass -c mcp_servers.crunch_sh.* and hide CRUNCH_SH_TOKEN from child shells.
    codexConfig() {
      const b = base ? base.codexConfig() : null;
      const key = `mcp_servers.${SH_MCP_CODEX_SERVER}`;
      return {
        args: [
          ...(b ? b.args : []),
          '-c', `${key}.url=${JSON.stringify(url)}`,
          '-c', `${key}.bearer_token_env_var=${JSON.stringify(SH_MCP_TOKEN_ENV)}`,
          '-c', `${key}.default_tools_approval_mode="prompt"`,
          '-c', `${key}.tool_timeout_sec=${Math.round(HARNESS_WAIT_MS / 1000)}`,
          '-c', `shell_environment_policy.set.${SH_MCP_TOKEN_ENV}=""`,
        ],
        env: { ...(b ? b.env : {}), [SH_MCP_TOKEN_ENV]: token },
        ids: [...(b ? b.ids : []), SH_MCP_CODEX_SERVER],
      };
    },
    // ACP (Grok Build, Gemini CLI, trial ACP agents with CAPS.equip): HTTP MCP entry in session/new & session/load.
    acpConfig() {
      const b = base ? base.acpConfig() : null;
      const mine = { type: 'http', name: SH_MCP_SERVER, url, headers: [{ name: 'Authorization', value: header.Authorization }] };
      return { mcpServers: [...(b ? b.mcpServers : []), mine], ids: [...(b ? b.ids : []), SH_MCP_SERVER] };
    },
    resolve(full) {
      const m = /^(crunch-sh|crunch_sh)\/(run|run_batch|session)$/.exec(String(full || ''));
      if (m) return { id: SH_MCP_SERVER, tool: m[2], full: `${SH_MCP_SERVER}/${m[2]}`, readOnly: false, selfGuarded: true };
      return base ? base.resolve(full) : null;
    },
    get listing() {
      return base ? base.listing : '';
    },
    find: (...a) => (base ? base.find(...a) : Promise.resolve({ ok: false, output: 'no equipment', summary: 'none' })),
    call: (...a) => (base ? base.call(...a) : Promise.resolve({ ok: false, output: 'no equipment', summary: 'none' })),
    toolsOf: (...a) => (base ? base.toolsOf(...a) : Promise.resolve([])),
    findTool: (n) => (base ? base.findTool(n) : null),
  };
}
