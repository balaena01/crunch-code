// Dedicated per-turn HTTP MCP endpoint. No caller-provided owner, data directory or permission.
import path from 'node:path';
import { Tokens, rpcError, serveMcp, send } from '../mcp-serve.js';
import { isLocalRequest } from '../security.js';
import { PASS_HEADER } from '../pass.js';
import { searchHost } from './host.js';
import { hash } from './policy.js';
import { searchInstructions, searchKit, SEARCH_WAIT_MS } from './kit.js';
import { TOOLS } from './tools.js';

export const SEARCH_PATH = '/api/extensions/search';
export const MCP_PATH = SEARCH_PATH + '/mcp';
const versions = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const success = new Set(['ok', 'local_only', 'no_match_in_scope', 'partial']);
const tables = new WeakMap();
// Use the same listener settings as Sh and Mouse. Never derive an MCP endpoint
// from an incoming Host header, a page request, or a saved session.
export function configureSearch(store, { address, port }) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Invalid Search listener');
  const ip = address === '::1' ? '[::1]' : '127.0.0.1';
  searchHost(store).mcpUrl = 'http://' + ip + ':' + port + MCP_PATH;
}

const table = (host) => {
  if (!tables.has(host)) tables.set(host, new Tokens());
  return tables.get(host);
};

export function attachSearch(store, session, run, { model, caps, mode, turnRef, kit, extras, system }) {
  const host = searchHost(store);
  if (!host.eligible(session) || store.runs.get(session.id) !== run || run.ac.signal.aborted ||
      (run.kind && run.kind !== 'turn') || run.origin === 'partner' || host.enabledDuring.has(run) ||
      (turnRef && turnRef !== session.modelRef) || (run.model?.ref && run.model.ref !== session.modelRef) ||
      ['mock', 'crunchserver'].includes(model.provider) || model.relay) return null;
  const harness = model.provider === 'harness';
  if (harness && (!host.mcpUrl || !(model.harness === 'claude-code' || model.harness === 'codex' ||
      (caps?.acp && caps.equip !== false)))) return null;
  if ((kit?.ids || []).some((key) => /^crunch[-_]search$/i.test(key))) return null;
  const state = host.state(session);
  if (state.turn?.over()) state.turn.dispose();
  if (!state.enabled || state.turn) return null;
  const ctl = new AbortController(), calls = new Map();
  const { turnId, kind, origin } = run;
  const role = session.kind;
  const modelRef = session.modelRef;
  const actor = {
    kind: session.kind === 'gm' ? 'gm' : harness ? 'mcp' : 'builtin', mode, signal: ctl.signal, calls,
    over: () => store.runs.get(session.id) !== run || run.turnId !== turnId || run.kind !== kind || run.origin !== origin ||
      session.kind !== role || !host.eligible(session) ||
      session.modelRef !== modelRef || (run.model?.ref && run.model.ref !== modelRef) || state.turn !== actor || !state.enabled ||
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
    options.equipKit = searchKit(kit, host.mcpUrl, token, path.join(path.dirname(store.dir), 'run'));
    options.system = [system, searchInstructions(model.harness, options.equipKit.claudeServer)].filter(Boolean).join('\n');
  } else {
    const names = new Set((extras || []).map((x) => x.def?.function?.name));
    if (TOOLS.some((t) => names.has('search_' + t.name))) return null;
    options.extraTools = [...(extras || []), ...TOOLS.map(({ name, description, inputSchema }) => ({
      def: { type: 'function', function: { name: 'search_' + name,
        description: name === 'search' ? description + ' ' + searchInstructions('builtin') : description, parameters: inputSchema } },
      searchPrivate: true,
      async run(args, { signal } = {}) {
        const result = await host.model(state, actor, name, args, signal || ctl.signal);
        return { ok: success.has(result.status), summary: result.status,
          get output() { return JSON.stringify(host.delivery(state, actor, result)); } };
      },
    }))];
  }
  state.turn = actor;
  run.ac.signal.addEventListener('abort', actor.dispose, { once: true });
  return { options, dispose: actor.dispose };
}

async function answer(message, hit, host, res, batch, started) {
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
  if (res.destroyed) return rpcError(id, -32001, 'cancelled');
  const ctl = new AbortController();
  actor.calls.set(id, ctl);
  batch.set(id, ctl);
  const result = await host.model(hit.state, actor, params.name, params.arguments ?? {}, ctl.signal, started);
  // A batched reply may wait for another call. Recheck access when the
  // response is serialized, after any intervening cancellation or downgrade.
  return { jsonrpc: '2.0', id, get result() {
    const output = host.delivery(hit.state, actor, result);
    return { isError: !success.has(output.status), content: [{ type: 'text', text: JSON.stringify(output) }] };
  } };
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
    // Keep earlier calls cancellable until the entire JSON-RPC response is sent.
    // Serial calls in one HTTP response share the caller's wait for automatic public reads.
    const batch = new Map(), started = host.now();
    const cancel = () => { for (const ctl of batch.values()) ctl.abort(); };
    res.once('close', cancel);
    let owner;
    try {
      return await serveMcp(req, res, {
        find(token) {
          const hit = table(host).find(token);
          if (!hit || hit.owner.over()) return null;
          owner = hit.owner;
          res.setTimeout(SEARCH_WAIT_MS);
          return hit;
        },
        answer: (m, hit) => answer(m, hit, host, res, batch, started),
      });
    } finally {
      res.off('close', cancel);
      for (const id of batch.keys()) owner.calls.delete(id);
    }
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
    // The page pass was validated by the outer route. Never put the pass in
    // a ticket or accept a browser identity from the JSON body.
    const browser = h[PASS_HEADER] ? hash(h[PASS_HEADER]) : null;
    const output = await host.page(session, body, ac.signal, browser);
    if (!res.destroyed) send(res, 200, output);
  } catch {
    if (!res.destroyed) send(res, 400, { status: 'invalid_input' });
  }
}
