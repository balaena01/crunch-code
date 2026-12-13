// Dedicated per-turn HTTP MCP endpoint. No caller-provided owner, data directory or permission.
import path from 'node:path';
import { Tokens, rpcError, serveMcp, send } from '../mcp-serve.js';
import { isLocalRequest } from '../security.js';
import { searchHost } from './host.js';
import { searchKit } from './kit.js';
import { TOOLS } from './tools.js';

export const SEARCH_PATH = '/api/extensions/search';
export const MCP_PATH = SEARCH_PATH + '/mcp';
const versions = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const success = new Set(['ok', 'local_only', 'no_match_in_scope', 'partial']);
const tables = new WeakMap();
const table = (host) => {
  if (!tables.has(host)) tables.set(host, new Tokens());
  return tables.get(host);
};

export function attachSearch(store, session, run, { model, caps, mode, turnRef, kit, extras, system }) {
  const host = searchHost(store);
  const state = host.sessions.get(session.id);
  if (!state?.enabled || state.session !== session || state.workspace !== session.workspace ||
      state.modelRef !== session.modelRef || (turnRef && turnRef !== session.modelRef) || state.turn || run.ac.signal.aborted ||
      ['mock', 'crunchserver'].includes(model.provider) || model.relay || session.partner) return null;
  const harness = model.provider === 'harness';
  if (harness && (!state.mcpUrl || !(model.harness === 'claude-code' || model.harness === 'codex' ||
      (caps?.acp && caps.equip !== false)))) return null;
  if ((kit?.ids || []).some((key) => /^crunch[-_]search$/i.test(key))) return null;
  const ctl = new AbortController(), calls = new Map();
  const actor = {
    kind: session.kind === 'gm' ? 'gm' : harness ? 'mcp' : 'builtin', mode, signal: ctl.signal, calls,
    over: () => store.runs.get(session.id) !== run || state.modelRef !== session.modelRef ||
      state.workspace !== session.workspace || run.ac.signal.aborted || ctl.signal.aborted,
    dispose() {
      if (ctl.signal.aborted) return;
      table(host).revoke(actor);
      ctl.abort();
      for (const c of calls.values()) c.abort();
      calls.clear();
      if (state.turn === actor) state.turn = null;
      run.ac.signal.removeEventListener('abort', actor.dispose);
    },
  };
  const options = {};
  if (harness) {
    const token = table(host).issue(actor, { state });
    options.equipKit = searchKit(kit, state.mcpUrl, token, path.join(path.dirname(store.dir), 'run'));
    const tool = model.harness === 'claude-code' ? 'mcp__' + options.equipKit.claudeServer + '__search' : 'crunch-search/search';
    options.system = [system, `Crunch Search can find Python and HTTP references without sending keywords. Use ${tool}. Network requests require confirmation in the Search panel. A URL is not evidence. Never infer text from local_only results.`].filter(Boolean).join('\n');
  } else {
    const names = new Set((extras || []).map((x) => x.def?.function?.name));
    if (TOOLS.some((t) => names.has('search_' + t.name))) return null;
    options.extraTools = [...(extras || []), ...TOOLS.map(({ name, description, inputSchema }) => ({
      def: { type: 'function', function: { name: 'search_' + name, description, parameters: inputSchema } },
      searchPrivate: true,
      async run(args) {
        const result = await host.model(state, actor, name, args, ctl.signal);
        return { ok: success.has(result.status), summary: result.status, output: JSON.stringify(result) };
      },
    }))];
  }
  state.turn = actor;
  run.ac.signal.addEventListener('abort', actor.dispose, { once: true });
  return { options, dispose: actor.dispose };
}

async function answer(message, hit, host, res) {
  const actor = hit.owner;
  const { id, method, params } = message || {};
  if (actor.over()) return rpcError(id, -32001, 'expired');
  if (method === 'notifications/cancelled') {
    actor.calls.get(params?.requestId)?.abort();
    return null;
  }
  if (id == null) return null;
  if (message.jsonrpc !== '2.0' || !['string', 'number'].includes(typeof id)) return rpcError(null, -32600, 'invalid request');
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') {
    const version = versions.has(params?.protocolVersion) ? params.protocolVersion : '2025-06-18';
    return reply({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'crunch-search', version: '1.0' } });
  }
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: TOOLS });
  if (method !== 'tools/call') return rpcError(id, -32601, 'method not found');
  if (!TOOLS.some((t) => t.name === params?.name) || actor.calls.has(id)) return rpcError(id, -32602, 'invalid parameters');
  const ctl = new AbortController();
  const abort = () => ctl.abort();
  res.once('close', abort);
  actor.calls.set(id, ctl);
  try {
    const result = await host.model(hit.state, actor, params.name, params.arguments ?? {}, ctl.signal);
    return reply({ isError: !success.has(result.status), content: [{ type: 'text', text: JSON.stringify(result) }] });
  } finally {
    res.off('close', abort);
    actor.calls.delete(id);
  }
}

export async function searchRoute(req, res, pathname, store) {
  const h = req.headers;
  if (!isLocalRequest(req) || h.forwarded || h['x-forwarded-host'] || h['x-forwarded-proto'] ||
      (h.origin != null && h.origin !== 'http://' + h.host && h.origin !== 'https://' + h.host)) {
    req.resume();
    return send(res, 403, { status: 'local_only' });
  }
  if (req.method !== 'POST' || !/^application\/json(?:;|$)/i.test(h['content-type'] || '')) {
    req.resume();
    return send(res, 405, { status: 'invalid_input' });
  }
  const host = searchHost(store);
  if (pathname === MCP_PATH) {
    return serveMcp(req, res, {
      find(token) {
        const hit = table(host).find(token);
        if (!hit || hit.owner.over() || hit.state.turn !== hit.owner || !hit.state.enabled) return null;
        return hit;
      },
      answer: (m, hit) => answer(m, hit, host, res),
    });
  }
  if (pathname !== SEARCH_PATH || !h.origin) {
    req.resume();
    return send(res, 403, { status: 'local_only' });
  }
  const ac = new AbortController();
  res.once('close', () => ac.abort());
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16384) return send(res, 413, { status: 'invalid_input' });
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const session = store.sessions.get(body?.session);
    if (!session) return send(res, 200, { status: 'session_unavailable' });
    const output = await host.page(session, body, ac.signal);
    if (body.action === 'tools' && output.enabled) {
      const ip = req.socket.localAddress === '::1' ? '[::1]' : '127.0.0.1';
      host.state(session).mcpUrl = 'http://' + ip + ':' + req.socket.localPort + MCP_PATH;
    }
    if (!res.destroyed) send(res, 200, output);
  } catch {
    if (!res.destroyed) send(res, 400, { status: 'invalid_input' });
  }
}
