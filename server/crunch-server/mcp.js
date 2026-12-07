// CrunchServer's MCP door (docs/internal/crunch-server.md 5): the HTTP API as 9 tools, for a partner that connects
// to MCP servers. POST /mcp on the partner doors; api.js has checked the tailnet, the token, the device and the limits
// before this runs. MCP's Streamable HTTP answered as plain JSON (no SSE stream), as Crunch Code's other MCP servers
// (server/mcp-serve.js); GET and the rest: 405.
//   initialize · notifications/initialized (202) · ping · tools/list · tools/call
// The tools do not number the pieces of an answer: each call is the next piece (relay.js append).
// A request's pictures come as MCP image contents after its JSON (the JSON says where each one was).
import { rpcError } from '../mcp-serve.js';
import { API_LIMITS } from './api.js';
import { PARTNER_NOTE } from './relay.js';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']; // as server/swarm/mcp.js
const MAX_WAIT = 25; // seconds: an MCP client gives one tool call 30–60 s at most

const job = { type: 'string', description: 'The job id from crunch_next_request (j + 10 hex).' };
export const MCP_TOOLS = [
  {
    name: 'crunch_next_request',
    description: "Wait for Crunch Code's next request for you (up to wait_seconds) and take it. The result is one JSON object (its words for you are in `note`): one step of a user's session, the conversation as OpenAI chat messages, the tools you may call, and its pictures as image contents after the JSON. From a conversation's second request on, request.messages are only the new messages (new_from; full is false) and tools are left out when tools_unchanged: keep the conversation yourself. If you lost it (you restarted), call this with full: true. Answer with crunch_send_text, then crunch_call_tools or crunch_finish. With no request, job is null: call it again (keep calling it while you work for Crunch Code).",
    inputSchema: { type: 'object', properties: { wait_seconds: { type: 'number', description: `0 to ${MAX_WAIT} (default ${MAX_WAIT}).` }, full: { type: 'boolean', description: 'true: you lost your conversations (a restart): this request and the next ones come whole again.' } } },
  },
  {
    name: 'crunch_full_request',
    description: 'The whole conversation of a request you hold (the system message first, every message, the tool list), as one JSON object like crunch_next_request gives. Use it when request.messages are only the new ones and you no longer have the earlier ones.',
    inputSchema: { type: 'object', properties: { job }, required: ['job'] },
  },
  {
    name: 'crunch_send_text',
    description: 'Send the next piece of your answer to a request (the user sees it as it comes). Then send more, or end with crunch_call_tools or crunch_finish.',
    inputSchema: { type: 'object', properties: { job, text: { type: 'string' } }, required: ['job', 'text'] },
  },
  {
    name: 'crunch_call_tools',
    description: "Call tools of the request (by their names in its tool list) and end this step. Crunch Code runs them as the user's permission settings say (the user may be asked first, a prohibition may stop one). Their results come in your next request: call crunch_next_request.",
    inputSchema: { type: 'object', properties: { job, text: { type: 'string', description: 'Words before the calls (optional).' }, calls: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, arguments: { type: 'object' } }, required: ['name'] } } }, required: ['job', 'calls'] },
  },
  {
    name: 'crunch_finish',
    description: 'End your answer to a request (no tool calls). text: the last piece (optional).',
    inputSchema: { type: 'object', properties: { job, text: { type: 'string' } }, required: ['job'] },
  },
  {
    name: 'crunch_send_file',
    description: "Send a file or a picture to the user (20 MB at most, 10 a request). It goes into the session's scratch folder, partner/; the answer (JSON) says its path. Write that path in your answer text too: the user's screen shows the file from there.",
    inputSchema: { type: 'object', properties: { job, name: { type: 'string' }, mime: { type: 'string' }, data_base64: { type: 'string' } }, required: ['job', 'name', 'data_base64'] },
  },
  {
    name: 'crunch_job_status',
    description: 'The state of a request (waiting, taken, done, cancelled, gone) and the last piece Crunch Code took. After a lost connection, go on from there.',
    inputSchema: { type: 'object', properties: { job }, required: ['job'] },
  },
  {
    name: 'crunch_fail',
    description: 'Say you cannot answer a request; the user sees why and the turn ends.',
    inputSchema: { type: 'object', properties: { job, message: { type: 'string' } }, required: ['job', 'message'] },
  },
  {
    name: 'crunch_send_message',
    description: "Send a message of your own (not an answer to a request) to your session with the user in Crunch Code, with files or pictures if you like (20 MB each). It starts a turn in that session, or waits in its queue while a turn runs: a request for you then comes through crunch_next_request, as for the user's messages. Your tool calls in that turn follow the session's permission switch.",
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, files: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, mime: { type: 'string' }, data_base64: { type: 'string' } }, required: ['name', 'data_base64'] } } } },
  },
];
const NAMES = new Set(MCP_TOOLS.map((t) => t.name));

// every tool answers one JSON object (its words for the partner in `note`), as text and as structuredContent: a relay
// script reads it with one JSON.parse, never words after the JSON
const json = (o, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(o) }], structuredContent: o, ...(isError ? { isError: true } : {}) });
const text = (note, more = {}) => json({ ...more, note });

// a request for MCP: its pictures (data URLs) out of the JSON, as image contents after it
function asContent(j) {
  const images = [];
  const messages = ((j.request && j.request.messages) || []).map((m) => {
    if (!m || !Array.isArray(m.content)) return m;
    return {
      ...m,
      content: m.content.map((p) => {
        const url = p && p.type === 'image_url' && p.image_url && String(p.image_url.url || '');
        const d = url && /^data:([\w/+.-]+);base64,(.*)$/s.exec(url);
        if (!d) return p;
        images.push({ type: 'image', data: d[2], mimeType: d[1] });
        return { type: 'text', text: `[picture ${images.length}: the image content number ${images.length} after this JSON]` };
      }),
    };
  });
  const out = { ...j, request: { ...j.request, messages } };
  return { content: [{ type: 'text', text: JSON.stringify(out) }, ...images], structuredContent: out };
}

// api.js extra: answers POST /mcp, else false
export function partnerMcp({ host, version = '' }) {
  const { relay } = host;
  return async function mcp(req, res, ctx) {
    if (ctx.p !== '/mcp') return false;
    const send = (status, body) => {
      if (res.writableEnded || res.destroyed) return;
      if (body == null) {
        res.writeHead(status, { 'Cache-Control': 'no-store' });
        return res.end();
      }
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (ctx.m !== 'POST') {
      res.setHeader('Allow', 'POST');
      send(405, rpcError(null, -32601, 'POST only'));
      return true;
    }
    let body;
    try {
      body = await ctx.readJson(API_LIMITS.fileBodyBytes);
    } catch (err) {
      send(err && err.status === 413 ? 413 : 400, rpcError(null, -32700, 'parse error'));
      return true;
    }
    let closed = false;
    req.on('close', () => (closed = true));
    const alive = () => !closed && !res.writableEnded && !res.destroyed;
    const partner = ctx.partner.id;
    const call = async (name, a) => {
      switch (name) {
        case 'crunch_next_request': {
          const wait = Math.max(0, Math.min(MAX_WAIT, a.wait_seconds === undefined ? MAX_WAIT : Number(a.wait_seconds) || 0));
          if (wait > 0 && relay.openWaits(partner) >= API_LIMITS.waits) return json({ error: { code: 'rate_limited', message: `At most ${API_LIMITS.waits} waiting calls at a time. Try again in a few seconds.` } }, true);
          const j = await relay.next(partner, { waitMs: wait * 1000, alive, full: a.full === true, how: 'mcp' });
          if (!j) relay.dropWaits(partner, alive);
          return j ? asContent(j) : text('No request for you now. Call crunch_next_request again to keep waiting.', { job: null });
        }
        case 'crunch_full_request':
          return asContent(relay.whole(partner, String(a.job || ''), 'mcp'));
        case 'crunch_send_text':
          relay.append(partner, String(a.job || ''), [{ type: 'text', text: String(a.text || '') }]);
          return text('Taken.', { ok: true });
        case 'crunch_call_tools': {
          const calls = Array.isArray(a.calls) ? a.calls.slice(0, 50) : [];
          if (!calls.length) return json({ error: { code: 'bad_request', message: 'calls is empty: give at least one tool call, or use crunch_finish.' } }, true);
          const stamp = Date.now().toString(36);
          const events = [...(a.text ? [{ type: 'text', text: String(a.text) }] : []), ...calls.map((c, i) => ({ type: 'tool_call', id: `call_${stamp}_${i}`, name: String((c && c.name) || ''), arguments: typeof (c && c.arguments) === 'string' ? c.arguments : JSON.stringify((c && c.arguments) || {}) }))];
          relay.append(partner, String(a.job || ''), events);
          relay.done(partner, String(a.job || ''), { finish_reason: 'tool_calls' });
          return text('The tools run in Crunch Code now (the user may be asked first). Their results come in your next request: call crunch_next_request.', { ok: true });
        }
        case 'crunch_finish':
          if (a.text) relay.append(partner, String(a.job || ''), [{ type: 'text', text: String(a.text) }]);
          relay.done(partner, String(a.job || ''), { finish_reason: 'stop' });
          return text('Your answer is sent.', { ok: true });
        case 'crunch_send_file': {
          const f = relay.addFile(partner, String(a.job || ''), { name: a.name, mime: a.mime, data: a.data_base64 });
          return text('Saved for the user. Write this path in your answer text too: the user sees the file there.', { path: f.path, name: f.name, bytes: f.bytes });
        }
        case 'crunch_job_status':
          return json(relay.view(partner, String(a.job || '')));
        case 'crunch_fail':
          relay.failed(partner, String(a.job || ''), { message: a.message });
          return text('Crunch Code tells the user you could not answer.', { ok: true });
        case 'crunch_send_message': {
          if (!host.home) return json({ error: { code: 'not_ready', message: 'Crunch Code is starting; try again in a moment.' } }, true);
          const files = Array.isArray(a.files) ? a.files.map((f) => ({ name: f && f.name, mime: f && f.mime, data: f && f.data_base64 })) : [];
          const r = host.home.deliver(partner, { text: typeof a.text === 'string' ? a.text : '', files });
          return text(`Sent to your session "${r.session.title}": ${r.state === 'started' ? 'a turn started; its request comes through crunch_next_request.' : 'a turn runs there now, so it waits in the queue and starts after it.'}${r.files.length ? ' Write the files\' paths in your text when you mention them.' : ''}`, { session: r.session, state: r.state, files: r.files });
        }
        default:
          return null;
      }
    };
    const answer = async (msg) => {
      if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return null;
      if (msg.id === undefined || msg.id === null) return null; // notifications
      const p = msg.params && typeof msg.params === 'object' ? msg.params : {};
      const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
      if (msg.method === 'initialize') {
        // (a new MCP session: the partner (re)started and may have lost its conversations: the next requests are whole)
        relay.forget(partner);
        return ok({
          protocolVersion: VERSIONS.includes(p.protocolVersion) ? p.protocolVersion : VERSIONS[1],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'crunch-server', version: version || '1' },
          instructions: `You are one of the user's models in Crunch Code. Keep calling crunch_next_request; answer each request with crunch_send_text, then crunch_call_tools or crunch_finish. Every tool answers one JSON object (its words for you are in its note field). From a conversation's second request on, only its new messages come (new_from): keep the conversation yourself; after a restart call crunch_next_request with full: true, or crunch_full_request for a request you hold. To start something yourself, send a message to your session with crunch_send_message. ${PARTNER_NOTE}`,
        });
      }
      if (msg.method === 'ping') return ok({});
      if (msg.method === 'tools/list') return ok({ tools: MCP_TOOLS });
      if (msg.method !== 'tools/call') return rpcError(msg.id, -32601, `method not found: ${msg.method}`);
      const name = String(p.name || '');
      if (!NAMES.has(name)) return rpcError(msg.id, -32602, `unknown tool: ${name}`);
      try {
        return ok(await call(name, p.arguments && typeof p.arguments === 'object' ? p.arguments : {}));
      } catch (err) {
        return ok(json({ error: { code: (err && err.code) || 'error', message: String((err && err.message) || err).slice(0, 300) } }, true));
      }
    };
    const batch = Array.isArray(body);
    const out = [];
    for (const msg of batch ? body : [body]) {
      const a = await answer(msg);
      if (a) out.push(a);
    }
    if (!out.length) send(202, null);
    else send(200, batch ? out : out[0]);
    return true;
  };
}
