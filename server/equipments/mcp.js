// One MCP server (Model Context Protocol) run as its own process and spoken to over stdio (McpClient), or
// one reached over HTTP (McpHttpClient, at the end):
// JSON-RPC 2.0, one message per line. Only what an equipment needs: initialize, tools/list, tools/call.
//   - the process starts without our secrets (safeEnv) plus the variables the user gave this equipment
//   - it never goes through a shell: an npm shim (npx.cmd) is resolved to its node script (harness/bin.js)
//   - requests the server sends us: ping and roots/list are answered, anything else is refused
//   - stop() ends the process and everything it started
import { spawn } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { safeEnv, killTree } from '../tools.js';
import { onPath, readJsonLines, unshim, canWriteStdin } from '../harness/bin.js';
import { cleanText } from '../diagnostics.js';

const IS_WIN = process.platform === 'win32';

// Mask before clipping. Even short equipment values are write-only.
export function cleanEquipmentText(text, env) {
  const secrets = Object.values(env || {}).filter(v => typeof v === 'string' && v);
  let out = String(text ?? '');
  for (const value of secrets.sort((a, b) => b.length - a.length)) out = out.split(value).join('[secret]');
  return cleanText(out, { secrets });
}

// ${NAME} in an HTTP equipment's header value → the equipment's value for NAME
export const fillHeaders = (headers, env) => Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k, String(v).replace(/\$\{([A-Za-z_][A-Za-z0-9_]{0,63})\}/g, (_, n) => String(env[n] || ''))]));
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

// the pictures a tool may return that the LOG shows (SVG is left out: it could run script)
export const PICTURE_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };
const MAX_PICTURES = 4;

// a tools/call result → text for the model ({ ok, output, summary, pictures: [{ mime, data }] }); a picture
// the LOG can show is kept (base64) and the model reads one line saying the user sees it
export function resultText(result) {
  const parts = [];
  const pictures = [];
  for (const c of (result && result.content) || []) {
    if (!c || typeof c !== 'object') continue;
    const bytes = Math.round(((c.data || '').length * 3) / 4);
    if (c.type === 'text') parts.push(String(c.text || ''));
    else if (c.type === 'image' && PICTURE_TYPES[c.mimeType] && typeof c.data === 'string' && pictures.length < MAX_PICTURES) {
      pictures.push({ mime: c.mimeType, data: c.data });
      parts.push(`[image: ${c.mimeType}, ${bytes} bytes, shown to the user in the LOG]`);
    } else if (c.type === 'image' || c.type === 'audio') parts.push(`[${c.type}: ${c.mimeType || '?'}, ${bytes} bytes, not shown]`);
    else if (c.type === 'resource' && c.resource) parts.push(c.resource.text != null ? String(c.resource.text) : `[resource ${c.resource.uri || ''}]`);
    else if (c.type === 'resource_link') parts.push(`[link ${c.uri || ''}${c.name ? ` ${c.name}` : ''}]`);
  }
  if (!parts.length && result && result.structuredContent != null) parts.push(JSON.stringify(result.structuredContent, null, 2));
  let output = parts.join('\n') || '(no output)';
  if (output.length > MAX_RESULT) output = `${output.slice(0, MAX_RESULT)}\n… (cut: ${output.length - MAX_RESULT} more characters)`;
  const ok = !(result && result.isError);
  return { ok, output, summary: `${ok ? '' : 'error · '}${summarize(output)}`, ...(pictures.length ? { pictures } : {}) };
}

export class McpClient {
  #stderrTail = '';
  #discardPartialLine = false;

  // root: the folder this server works in (roots/list answers with it), or null for a shared server
  constructor({ command, args = [], env = {}, cwd, root = null, label = 'mcp' }) {
    this.spec = { command, args, env, cwd, root };
    this.label = label;
    this.child = null;
    this.nextId = 1;
    this.waiting = new Map();
    this.alive = false;
    this.busy = 0; // calls in flight (the pool never stops a busy server)
    this.lastUsed = Date.now();
    this.server = null; // the server's name / version from initialize
    this.onExit = null;
  }

  get stderr() {
    return cleanEquipmentText(this.#stderrTail, this.spec.env).slice(-4000);
  }

  appendStderr(chunk) {
    // A credential can span multiple chunks. Never retain a suffix of a dropped line.
    if (this.#discardPartialLine) {
      const end = chunk.indexOf('\n');
      if (end < 0) return;
      this.#discardPartialLine = false;
      chunk = chunk.slice(end + 1);
    }
    this.#stderrTail += chunk;
    if (this.#stderrTail.length > 16384) {
      const end = this.#stderrTail.indexOf('\n', this.#stderrTail.length - 16384);
      this.#discardPartialLine = end < 0;
      this.#stderrTail = end < 0 ? '' : this.#stderrTail.slice(end + 1);
    }
  }

  async start({ timeout = 30000 } = {}) {
    const bin = resolveCommand(this.spec.command);
    const env = { ...safeEnv(), ...this.spec.env };
    const child = spawn(bin.command, [...bin.prefix, ...this.spec.args], { cwd: this.spec.cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: !IS_WIN });
    this.child = child;
    this.alive = true;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (s) => this.appendStderr(s));
    child.on('error', (err) => this.closed(new Error(cleanEquipmentText(err.message, this.spec.env))));
    child.on('exit', (code, sig) => this.closed(new Error(`the server stopped (${sig || `exit ${code}`})${this.stderr ? `: ${this.stderr.trim().split('\n').slice(-3).join(' / ')}` : ''}`)));
    const onStdinBroken = (why) => {
      if (!this.alive) return;
      this.closed(new Error(cleanEquipmentText(why, this.spec.env)));
      if (child.exitCode === null) killTree(child);
    };
    child.stdin?.on('error', (err) => onStdinBroken(err?.message || 'stdin error'));
    child.stdin?.on('close', () => onStdinBroken('stdin closed'));
    child.stdout?.on('error', (err) => onStdinBroken(err?.message || 'stdout error'));
    child.stderr?.on('error', () => {});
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
    if (!this.alive || !this.child || !canWriteStdin(this.child.stdin)) throw new Error('the server is not running');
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
    if (!this.alive || !this.child || !canWriteStdin(this.child.stdin)) {
      return Promise.reject(new Error('the server is not running'));
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      let timer = null;
      let settled = false;
      const done = (fn, v) => {
        if (settled) return;
        settled = true;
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
      if (msg.error) w.reject(new Error(cleanEquipmentText(`${msg.error.message || 'error'}${msg.error.code != null ? ` (${msg.error.code})` : ''}`, this.spec.env)));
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
      if (child.stdin && !child.stdin.writableEnded && !child.stdin.destroyed) child.stdin.end();
    } catch {
      /* gone */
    }
    killTree(child);
    this.child = null;
  }
}

// One MCP server reached over HTTP (the "Streamable HTTP" transport of the MCP spec): every message is a POST
// of one JSON-RPC message; the answer comes back as JSON or as an SSE stream (which may carry the server's
// own requests first). The server's session id (Mcp-Session-Id) and the protocol version go on every later
// request. Same interface as McpClient (start / listTools / callTool / stop), so the pool treats both alike.
//   - headers: the values the user gave this equipment (a token…), sent to this URL only; redirects are not
//     followed, so they cannot be sent anywhere else
//   - a 404 after the session started means the server ended the session: the client stops, and the pool
//     starts a new session on the next call
const MAX_HTTP_BODY = 8 * 1024 * 1024;

export class McpHttpClient {
  constructor({ url, headers = {}, env = {}, label = 'mcp' }) {
    this.url = new URL(url);
    this.headers = headers;
    this.errorValues = [...Object.values(env), ...Object.values(headers).map(v => String(v).replace(/^Bearer\s+/i, ''))];
    this.label = label;
    this.nextId = 1;
    this.sessionId = null;
    this.protocol = null;
    this.alive = false;
    this.busy = 0;
    this.lastUsed = Date.now();
    this.server = null;
    this.onExit = null;
    this.toolsChanged = false;
  }

  async start({ timeout = 30000 } = {}) {
    this.alive = true;
    const init = await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: { roots: { listChanged: false } }, clientInfo: { name: 'crunch-code', version: '1' } }, { timeout });
    this.server = (init && init.serverInfo) || null;
    this.protocol = (init && init.protocolVersion) || PROTOCOL;
    this.notify('notifications/initialized');
    return this;
  }

  closed(err) {
    if (!this.alive) return;
    this.alive = false;
    if (this.onExit) this.onExit(err);
  }

  // one request → { status, type, text }; onMessage sees each JSON-RPC message of the answer as it arrives
  // (an SSE answer can carry the server's own requests before the answer)
  post(msg, { timeout = 60000, signal, method = 'POST', onMessage = null } = {}) {
    const lib = this.url.protocol === 'https:' ? https : http;
    const body = method === 'POST' ? Buffer.from(JSON.stringify(msg)) : null;
    const headers = {
      ...this.headers,
      'User-Agent': 'crunch-code',
      Accept: 'application/json, text/event-stream',
      ...(body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {}),
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...(this.protocol ? { 'MCP-Protocol-Version': this.protocol } : {}),
    };
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const finish = (fn, v) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        fn(v);
      };
      const req = lib.request(this.url, { method, headers }, (res) => {
        const sid = res.headers['mcp-session-id'];
        if (sid && !this.sessionId) this.sessionId = String(sid);
        const type = String(res.headers['content-type'] || '');
        const sse = type.includes('text/event-stream');
        // onMessage returns true at the answer it waits for: done, even if the server keeps the stream open
        const take = (m) => {
          if (onMessage && onMessage(m) === true) {
            finish(resolve, { status: res.statusCode, type, text: '' });
            req.destroy();
          }
        };
        let size = 0;
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_HTTP_BODY) {
            req.destroy();
            finish(reject, new Error('the server sent more than 8 MB'));
            return;
          }
          buf += chunk.replace(/\r\n/g, '\n');
          if (!sse) return;
          // SSE: an event ends with a blank line; its data: lines are one JSON-RPC message
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const event = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = event
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).replace(/^ /, ''))
              .join('\n');
            if (!data) continue;
            try {
              take(JSON.parse(data));
            } catch {
              /* not JSON: skipped */
            }
          }
        });
        res.on('end', () => {
          if (!sse && buf.trim() && type.includes('json')) {
            try {
              const j = JSON.parse(buf);
              for (const m of Array.isArray(j) ? j : [j]) take(m);
            } catch {
              finish(reject, new Error(`the server's answer is not JSON (HTTP ${res.statusCode})`));
              return;
            }
          }
          finish(resolve, { status: res.statusCode, type, text: sse || type.includes('json') ? '' : buf.trim() });
        });
        res.on('error', (e) => finish(reject, e));
      });
      timer = setTimeout(() => {
        req.destroy();
        finish(reject, new Error(`no answer from ${this.url.host} within ${Math.round(timeout / 1000)} s`));
      }, timeout);
      const onAbort = () => {
        req.destroy();
        finish(reject, new Error('aborted'));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      req.on('error', (e) => finish(reject, new Error(`${this.url.host}: ${e.message}`)));
      req.end(body || undefined);
    });
  }

  // a request the server sent inside an answer: ping and roots/list are answered, anything else refused
  answerServer(msg) {
    const reply = (b) => this.post({ jsonrpc: '2.0', id: msg.id, ...b }, { timeout: 15000 }).catch(() => {});
    if (msg.method === 'ping') return reply({ result: {} });
    if (msg.method === 'roots/list') return reply({ result: { roots: [] } });
    return reply({ error: { code: -32601, message: `${msg.method} is not supported by this client` } });
  }

  notify(method, params) {
    this.post({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }, { timeout: 15000 }).catch(() => {});
  }

  async request(method, params, { timeout = 60000, signal } = {}) {
    if (!this.alive) throw new Error('the server is not running');
    const id = this.nextId++;
    let answer = null;
    const onMessage = (m) => {
      if (!m || typeof m !== 'object') return;
      if (m.id === id && !m.method) {
        answer = m;
        return true;
      }
      if (m.id != null && m.method) this.answerServer(m);
      else if (m.method === 'notifications/tools/list_changed') this.toolsChanged = true;
      return false;
    };
    let r;
    try {
      r = await this.post({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }, { timeout, signal, onMessage });
    } catch (e) {
      if (e.message === 'aborted') this.notify('notifications/cancelled', { requestId: id, reason: 'stopped by the user' });
      throw new Error(cleanEquipmentText(e.message, this.errorValues));
    }
    if (r.status === 404 && this.sessionId) {
      this.closed(new Error('the server ended the session'));
      throw new Error('the server ended the session (a new one starts on the next call)');
    }
    if (r.status === 401 || r.status === 403) throw new Error(`the server refused the request (HTTP ${r.status}): check this equipment's values`);
    if (r.status < 200 || r.status >= 300) {
      const reason = cleanEquipmentText(r.text, this.errorValues).slice(0, 200);
      throw new Error(`HTTP ${r.status} from ${this.url.host}${reason ? `: ${reason}` : ''}`);
    }
    if (!answer) throw new Error(`no answer to ${method} in the server's reply`);
    if (answer.error) throw new Error(cleanEquipmentText(`${answer.error.message || 'error'}${answer.error.code != null ? ` (${answer.error.code})` : ''}`, this.errorValues));
    return answer.result;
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
      return resultText(await this.request('tools/call', { name, arguments: args || {} }, { timeout, signal }));
    } finally {
      this.busy--;
      this.lastUsed = Date.now();
    }
  }

  // end the session on the server (best effort) and stop
  stop() {
    if (this.sessionId && this.alive) this.post(null, { method: 'DELETE', timeout: 5000 }).catch(() => {});
    this.closed(new Error('stopped'));
  }
}
