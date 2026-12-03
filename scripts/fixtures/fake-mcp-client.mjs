// A small MCP client over Streamable HTTP for the fake CLIs (fake-claude.mjs, fake-codex.mjs), the way Claude Code and
// Codex reach an HTTP MCP server: JSON-RPC POSTs with "Authorization: Bearer <token>", no Origin, Host 127.0.0.1.
// Used by their "[swarm…]" stories to reach the Swarm's board (server/swarm/mcp.js). It also keeps the token it was
// given in FAKE_SWARM_DUMP/tokens.txt when the test sets that folder (the test then looks for it where it must never be).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

export function mcpClient({ url, token }) {
  let n = 0;
  if (process.env.FAKE_SWARM_DUMP && token) {
    try {
      fs.mkdirSync(process.env.FAKE_SWARM_DUMP, { recursive: true });
      fs.appendFileSync(path.join(process.env.FAKE_SWARM_DUMP, 'tokens.txt'), `${token}\n`);
    } catch {
      /* the test reads what is there */
    }
  }
  // (node:http, not fetch: Node 16.17 has no fetch)
  const post = (body) =>
    new Promise((resolve, reject) => {
      const data = Buffer.from(JSON.stringify(body));
      const u = new URL(url);
      const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Content-Length': data.length, ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null });
          } catch (err) {
            reject(err);
          }
        });
      });
      req.on('error', reject);
      req.end(data);
    });
  const rpc = async (method, params = {}) => {
    const r = await post({ jsonrpc: '2.0', id: ++n, method, params });
    if (r.status !== 200 || !r.json || r.json.error) throw new Error(`mcp ${method}: ${r.status} ${JSON.stringify(r.json && r.json.error)}`);
    return r.json.result;
  };
  return {
    async init() {
      const r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '0' } });
      const note = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const list = await rpc('tools/list');
      return { version: r.protocolVersion, notified: note.status, tools: (list.tools || []).map((t) => t.name) };
    },
    // → { text, isError, images: the image items ({ data, mimeType }: GameMaster's character_image) }
    async call(name, args = {}) {
      const r = await rpc('tools/call', { name, arguments: args });
      return { text: (r.content || []).map((c) => c.text || '').join('\n'), isError: !!r.isError, images: (r.content || []).filter((c) => c.type === 'image') };
    },
  };
}

// swarm_board's JSON (the first object of its text; words may follow it)
export function boardOf(text) {
  const s = String(text);
  let depth = 0;
  let str = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (str) {
      if (ch === '\\') i++;
      else if (ch === '"') str = false;
    } else if (ch === '"') str = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      try {
        return JSON.parse(s.slice(0, i + 1));
      } catch {
        break;
      }
    }
  }
  return { tasks: [] };
}

// the id of the task with this title on the board, or null
export const taskId = (board, title) => ((board.tasks || []).find((t) => t.title === title) || {}).id || null;
