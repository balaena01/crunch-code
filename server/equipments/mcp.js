// One MCP server (Model Context Protocol) run as its own process and spoken to over stdio:
// JSON-RPC 2.0, one message per line. Only what an equipment needs: initialize, tools/list, tools/call.
//   - the process starts without our secrets (safeEnv) plus the variables the user gave this equipment
//   - it never goes through a shell: an npm shim (npx.cmd) is resolved to its node script (harness/bin.js)
//   - requests the server sends us: ping and roots/list are answered, anything else is refused
//   - stop() ends the process and everything it started
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { safeEnv, killTree } from '../tools.js';
import { onPath, readJsonLines, unshim } from '../harness/bin.js';

const IS_WIN = process.platform === 'win32';
export const PROTOCOL = '2025-06-18';
const MAX_RESULT = 100 * 1024; // characters of a tool result handed to the model

// the manifest's command → { command, prefix } for spawn, or throws with a reason
export function resolveCommand(cmd) {
  const raw = String(cmd || '').trim();
  if (!raw) throw new Error('no command');
  if (raw === 'node') return { command: process.execPath, prefix: [] };
  const found = path.isAbsolute(raw) ? (fs.existsSync(raw) ? raw : null) : onPath(raw);
  if (!found) throw new Error(`"${raw}" was not found (is it installed, and on PATH?)`);
  if (/\.(m|c)?js$/i.test(found)) return { command: process.execPath, prefix: [found] };
  if (IS_WIN && /\.(cmd|bat)$/i.test(found)) {
    const script = unshim(found);
    if (script) return { command: process.execPath, prefix: [script] };
    throw new Error(`"${path.basename(found)}" is a batch file that would need a shell to start; point the equipment at the program itself`);
  }
  if (IS_WIN && /\.ps1$/i.test(found)) throw new Error(`"${path.basename(found)}" is a PowerShell script; point the equipment at the program itself`);
  return { command: found, prefix: [] };
}

// the one-line status of a result: a JSON answer (most MCP servers send one) as what it holds ("16 found",
// "30 issues", a name), not its first characters; anything else as its first line
export function summarize(output) {
  const t = String(output || '').trim();
  if (/^[[{]/.test(t)) {
    try {
      const j = JSON.parse(t);
      if (Array.isArray(j)) return `${j.length} items`;
      if (j && typeof j === 'object') {
        if (typeof j.total_count === 'number') return `${j.total_count} found`;
        for (const [k, v] of Object.entries(j)) if (Array.isArray(v)) return `${v.length} ${k.replace(/_/g, ' ')}`;
        for (const k of ['login', 'full_name', 'title', 'name', 'path', 'sha']) if (typeof j[k] === 'string') return j[k].slice(0, 60);
        const keys = Object.keys(j);
        return `{${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', …' : ''}}`;
      }
    } catch {
      /* not one JSON value: fall through */
    }
  }
  return (t.split('\n').find((l) => l.trim()) || '').slice(0, 80);
}

// a tools/call result → text for the model ({ ok, output, summary })
export function resultText(result) {
  const parts = [];
  for (const c of (result && result.content) || []) {
    if (!c || typeof c !== 'object') continue;
    if (c.type === 'text') parts.push(String(c.text || ''));
    else if (c.type === 'image' || c.type === 'audio') parts.push(`[${c.type}: ${c.mimeType || '?'}, ${Math.round(((c.data || '').length * 3) / 4)} bytes, not shown]`);
    else if (c.type === 'resource' && c.resource) parts.push(c.resource.text != null ? String(c.resource.text) : `[resource ${c.resource.uri || ''}]`);
    else if (c.type === 'resource_link') parts.push(`[link ${c.uri || ''}${c.name ? ` ${c.name}` : ''}]`);
  }
  if (!parts.length && result && result.structuredContent != null) parts.push(JSON.stringify(result.structuredContent, null, 2));
  let output = parts.join('\n') || '(no output)';
  if (output.length > MAX_RESULT) output = `${output.slice(0, MAX_RESULT)}\n… (cut: ${output.length - MAX_RESULT} more characters)`;
  const ok = !(result && result.isError);
  return { ok, output, summary: `${ok ? '' : 'error · '}${summarize(output)}` };
}

export class McpClient {
  // root: the folder this server works in (roots/list answers with it), or null for a shared server
  constructor({ command, args = [], env = {}, cwd, root = null, label = 'mcp' }) {
    this.spec = { command, args, env, cwd, root };
    this.label = label;
    this.child = null;
    this.nextId = 1;
    this.waiting = new Map();
    this.stderr = '';
    this.alive = false;
    this.busy = 0; // calls in flight (the pool never stops a busy server)
    this.lastUsed = Date.now();
    this.server = null; // the server's name / version from initialize
    this.onExit = null;
  }

  async start({ timeout = 30000 } = {}) {
    const bin = resolveCommand(this.spec.command);
    const env = { ...safeEnv(), ...this.spec.env };
    const child = spawn(bin.command, [...bin.prefix, ...this.spec.args], { cwd: this.spec.cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: !IS_WIN });
    this.child = child;
    this.alive = true;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (s) => (this.stderr = (this.stderr + s).slice(-4000)));
    child.on('error', (err) => this.closed(err));
    child.on('exit', (code, sig) => this.closed(new Error(`the server stopped (${sig || `exit ${code}`})${this.stderr ? `: ${this.stderr.trim().split('\n').slice(-3).join(' / ')}` : ''}`)));
    child.stdin.on('error', () => {});
    readJsonLines(child.stdout, (msg) => this.receive(msg));
    const init = await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: { roots: { listChanged: false } }, clientInfo: { name: 'crunch-code', version: '1' } }, { timeout });
    this.server = (init && init.serverInfo) || null;
    this.protocol = (init && init.protocolVersion) || PROTOCOL;
    this.notify('notifications/initialized');
    return this;
  }

  closed(err) {
    if (!this.alive) return;
    this.alive = false;
    for (const w of this.waiting.values()) w.reject(err);
    this.waiting.clear();
    if (this.onExit) this.onExit(err);
  }

  send(msg) {
    if (!this.alive || !this.child) throw new Error('the server is not running');
    this.child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  notify(method, params) {
    try {
      this.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    } catch {
      /* gone */
    }
  }

  request(method, params, { timeout = 60000, signal } = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      let timer = null;
      const done = (fn, v) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        if (signal) signal.removeEventListener('abort', onAbort);
        fn(v);
      };
      const onAbort = () => {
        this.notify('notifications/cancelled', { requestId: id, reason: 'stopped by the user' });
        done(reject, new Error('aborted'));
      };
      if (signal && signal.aborted) return reject(new Error('aborted'));
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      this.waiting.set(id, { resolve: (v) => done(resolve, v), reject: (e) => done(reject, e) });
      timer = setTimeout(() => {
        this.notify('notifications/cancelled', { requestId: id, reason: 'timed out' });
        done(reject, new Error(`no answer to ${method} within ${Math.round(timeout / 1000)} s`));
      }, timeout);
      try {
        this.send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
      } catch (err) {
        done(reject, err);
      }
    });
  }

  receive(msg) {
    if (!msg || typeof msg !== 'object') return;
    // an answer to one of ours
    if (msg.id != null && !msg.method && this.waiting.has(msg.id)) {
      const w = this.waiting.get(msg.id);
      if (msg.error) w.reject(new Error(`${msg.error.message || 'error'}${msg.error.code != null ? ` (${msg.error.code})` : ''}`));
      else w.resolve(msg.result);
      return;
    }
    // a request from the server
    if (msg.id != null && msg.method) {
      const reply = (body) => {
        try {
          this.send({ jsonrpc: '2.0', id: msg.id, ...body });
        } catch {
          /* gone */
        }
      };
      if (msg.method === 'ping') return reply({ result: {} });
      if (msg.method === 'roots/list') return reply({ result: { roots: this.spec.root ? [{ uri: pathToFileURL(this.spec.root).href, name: path.basename(this.spec.root) }] : [] } });
      return reply({ error: { code: -32601, message: `${msg.method} is not supported by this client` } });
    }
    // notifications: a changed tool list is read again next time (the cache is dropped by the pool)
    if (msg.method === 'notifications/tools/list_changed') this.toolsChanged = true;
  }

  async listTools({ timeout = 30000 } = {}) {
    const tools = [];
    let cursor;
    for (let page = 0; page < 20; page++) {
      const r = await this.request('tools/list', cursor ? { cursor } : {}, { timeout });
      for (const t of (r && r.tools) || []) {
        if (t && typeof t.name === 'string') tools.push({ name: t.name, description: String(t.description || ''), inputSchema: t.inputSchema || { type: 'object' }, annotations: t.annotations || null });
      }
      cursor = r && r.nextCursor;
      if (!cursor) break;
    }
    this.toolsChanged = false;
    return tools;
  }

  async callTool(name, args, { timeout = 120000, signal } = {}) {
    this.busy++;
    this.lastUsed = Date.now();
    try {
      const r = await this.request('tools/call', { name, arguments: args || {} }, { timeout, signal });
      return resultText(r);
    } finally {
      this.busy--;
      this.lastUsed = Date.now();
    }
  }

  stop() {
    if (!this.child) return;
    const child = this.child;
    this.closed(new Error('stopped'));
    try {
      child.stdin.end();
    } catch {
      /* gone */
    }
    killTree(child);
    this.child = null;
  }
}
