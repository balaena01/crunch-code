// The Swarm's MCP server (docs/internal/swarm-v3.md D-1). A Claude Code or Codex agent of a Swarm reaches the
// Swarm's operations (swarm_board, swarm_claim, …) as MCP tools of a server named "crunch", over MCP's Streamable
// HTTP: POST /api/swarm/mcp, answered as plain JSON (no SSE stream; GET and the rest are 405).
//   initialize · notifications/initialized (202) · tools/list · tools/call · ping
// tools/call runs the same handlers as our own loop's tools (run.js handlers(agent)).
//
// Who calls: each agent has its own token (32 random bytes, hex), sent as "Authorization: Bearer <token>". It names
// the Swarm and the agent; a call can only act as that agent. Only a hash of it is kept here, compared in constant
// time against every one (a missing, wrong or ended one: 401). The token itself lives in the agent's kit (below):
// Claude Code reads it from its --mcp-config file in DATA_DIR/run/ (a key folder: server/keyfiles.js), Codex from
// the variable CRUNCH_SWARM_TOKEN of its app-server, Grok Build from session/new. It never goes into the page, a log,
// an event, run.json or an AGENT LOG.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../settings.js';
import { TOOLS } from './prompts.js';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const BODY_MAX = 1024 * 1024;
export const SERVER = 'crunch';
export const TOKEN_ENV = 'CRUNCH_SWARM_TOKEN';
// stop_background is our own loop's (run_command background: true); Claude Code has its own background work
const NAMES = new Set(TOOLS.map((t) => t.function.name).filter((n) => n !== 'stop_background'));
export const MCP_TOOLS = TOOLS.filter((t) => NAMES.has(t.function.name)).map((t) => ({ name: t.function.name, description: t.function.description, inputSchema: t.function.parameters }));

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const secrets = new WeakMap(); // agent → its token (not a property: nothing that writes the agent out can carry it)

export class SwarmTokens {
  constructor() {
    this.list = []; // { hash, sw, agent }
  }

  // a new token for this agent of this Swarm (one per agent; asked again, the same one)
  issue(sw, agent) {
    if (secrets.has(agent)) return secrets.get(agent);
    const token = crypto.randomBytes(32).toString('hex');
    secrets.set(agent, token);
    this.list.push({ hash: sha(token), sw, agent: agent.id });
    return token;
  }

  // → { sw, agent } or null. Every entry is compared (the time does not tell which one is close)
  find(token) {
    if (!token) return null;
    const h = sha(token);
    let hit = null;
    for (const e of this.list) if (crypto.timingSafeEqual(e.hash, h) && !hit) hit = e;
    return hit;
  }

  // the Swarm has ended: its tokens open nothing any more (each agent keeps its own only to take it out of a late
  // event: scrubToken; it goes with the agent)
  revoke(sw) {
    this.list = this.list.filter((e) => e.sw !== sw);
  }
}

// What claude.js and codex.js take as equipKit for a Swarm agent: the "crunch" server alone (the session's equipment
// is not worn in a Swarm). Its tools are shown and approved under their own names (swarm_board), like our loop's.
//   url: http://127.0.0.1:<PORT>/api/swarm/mcp;  env: the agent's variables for its commands (PORT, …)
export function swarmKit({ url, token, env = {} }) {
  return {
    ids: [SERVER],
    // Claude Code: --mcp-config <file>, written for one turn in DATA_DIR/run (mode 600) and removed after it
    harnessConfig() {
      const dir = path.join(DATA_DIR, 'run');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `mcp-${crypto.randomBytes(6).toString('hex')}.json`);
      fs.writeFileSync(file, JSON.stringify({ mcpServers: { [SERVER]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }), { mode: 0o600 });
      return { file, ids: [SERVER], dispose: () => fs.rmSync(file, { force: true }) };
    },
    // Codex: -c overrides (url, the token's variable, asking before each use) and the token in the app-server's
    // environment (Codex 0.172: bearer_token_env_var, as `codex mcp add --bearer-token-env-var` writes it).
    // Codex's commands get their environment by shell_environment_policy, and by default it does not drop a name
    // with TOKEN in it (ignore_default_excludes is true: the official config reference). Its `set` comes after
    // every exclusion, so: the token is set empty for the commands, and the agent's own variables are set as they
    // are, whatever the user's inherit (checked on Codex 0.172 with config/read, no model call: a dotted
    // shell_environment_policy.set.<NAME> override is taken and joins the user's own `set`)
    codexConfig() {
      const key = `mcp_servers.${SERVER}`;
      const set = (name, value) => ['-c', `shell_environment_policy.set.${name}=${JSON.stringify(String(value))}`];
      const vars = Object.entries(env).filter(([k]) => /^[A-Z_][A-Z0-9_]*$/.test(k));
      return {
        args: ['-c', `${key}.url=${JSON.stringify(url)}`, '-c', `${key}.bearer_token_env_var=${JSON.stringify(TOKEN_ENV)}`, '-c', `${key}.default_tools_approval_mode="prompt"`, ...set(TOKEN_ENV, ''), ...vars.flatMap(([k, v]) => set(k, v))],
        env: { [TOKEN_ENV]: token },
        ids: [SERVER],
      };
    },
    // Grok Build (ACP): the server goes in session/new / session/load (an HTTP server with its header), so the token
    // is only in that request on Grok's stdin: no file, no variable. Grok calls it through its use_tool with
    // tool_name "crunch__<tool>" and asks session/request_permission first
    acpConfig() {
      return { mcpServers: [{ type: 'http', name: SERVER, url, headers: [{ name: 'Authorization', value: `Bearer ${token}` }] }], ids: [SERVER] };
    },
    // "crunch/<tool>" → shown as the tool's own name; approved as use_equipment:<tool> (SwarmAgent.approve lets it go)
    resolve(full) {
      const m = /^crunch\/([a-z_]{1,40})$/.exec(String(full || ''));
      if (!m || !NAMES.has(m[1])) return null;
      return { id: SERVER, tool: m[1], full: m[1], readOnly: false };
    },
  };
}

// an event of this agent with its token taken out (a command's output, the model's text): what goes into its AGENT
// LOG never carries it, even if a command printed its environment
export function scrubToken(agent, ev) {
  const token = secrets.get(agent);
  if (!token) return ev;
  const text = JSON.stringify(ev);
  if (!text.includes(token)) return ev;
  return JSON.parse(text.split(token).join('[token hidden]'));
}

// is this approval one of the Swarm's own tools (through the kit above)
export function isSwarmTool(tool) {
  const m = /^use_equipment:([a-z_]{1,40})$/.exec(String(tool || ''));
  return !!m && NAMES.has(m[1]);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_MAX) {
        reject(Object.assign(new Error('too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const send = (res, status, body, head = {}) => {
  if (body == null) {
    res.writeHead(status, { 'Cache-Control': 'no-store', ...head });
    res.end();
    return;
  }
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...head });
  res.end(text);
};
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id == null ? null : id, error: { code, message } });

// one JSON-RPC message → its answer, or null (a notification, or a response from the client)
async function answer(msg, hit) {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return null;
  const isRequest = msg.id !== undefined && msg.id !== null;
  if (!isRequest) return null; // notifications/initialized and the like
  const p = msg.params && typeof msg.params === 'object' ? msg.params : {};
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize':
      return ok({
        protocolVersion: VERSIONS.includes(p.protocolVersion) ? p.protocolVersion : VERSIONS[1],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'crunch-swarm', version: '1' },
        instructions: "The Swarm's operations: read the board (swarm_board), post, claim, start, acquire paths before writing, finish. Each call acts as your own agent.",
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: MCP_TOOLS });
    case 'tools/call': {
      const name = String(p.name || '');
      if (!NAMES.has(name)) return rpcError(msg.id, -32602, `unknown tool: ${name}`);
      const agent = hit.sw.agent(hit.agent);
      if (!agent) return rpcError(msg.id, -32602, 'no such agent');
      let r;
      try {
        r = await hit.sw.handlers(agent)[name](p.arguments && typeof p.arguments === 'object' ? p.arguments : {});
      } catch (err) {
        r = { ok: false, output: `The Swarm could not run ${name}: ${String((err && err.message) || err).slice(0, 300)}` };
      }
      return ok({ content: [{ type: 'text', text: String((r && r.output) || '') }], isError: !(r && r.ok) });
    }
    default:
      return rpcError(msg.id, -32601, `method not found: ${msg.method}`);
  }
}

// POST /api/swarm/mcp (index.js has checked the Host, the Origin and the JSON body type)
export async function mcpRoute(req, res, tokens) {
  if (req.method !== 'POST') {
    req.resume();
    return send(res, 405, { error: 'method' }, { Allow: 'POST' });
  }
  const m = /^Bearer\s+([0-9a-f]{64})\s*$/i.exec(String(req.headers.authorization || ''));
  const hit = m ? tokens.find(m[1].toLowerCase()) : null;
  if (!hit || hit.sw.over) {
    req.resume();
    return send(res, 401, rpcError(null, -32001, 'unauthorized'));
  }
  let body;
  try {
    body = JSON.parse((await readBody(req)) || 'null');
  } catch (err) {
    return send(res, err && err.status === 413 ? 413 : 400, rpcError(null, -32700, 'parse error'));
  }
  const batch = Array.isArray(body);
  const out = [];
  for (const msg of batch ? body : [body]) {
    const a = await answer(msg, hit);
    if (a) out.push(a);
  }
  if (!out.length) return send(res, 202, null);
  return send(res, 200, batch ? out : out[0]);
}
