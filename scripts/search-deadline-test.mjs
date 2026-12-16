// In-memory MCP, DNS and TLS. Advance a virtual clock rather than sleeping or opening sockets.
import assert from 'node:assert/strict';
import dns from 'node:dns';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { featureWorld } from './lib/feature-world.mjs';

const { world, data, cleanup } = featureWorld('search-deadline');
const { attachSearch, configureSearch, MCP_PATH, searchRoute } = await import('../server/search/mcp.js');
const { searchHost } = await import('../server/search/host.js');
const { SiteQueue } = await import('../server/search/transport.js');
const { defaultWebProvider, FREESERP } = await import('../server/search/web.js');
const builtinEndpoints = new Map(defaultWebProvider().sources.map((s) => [s.endpoint, s.provider]));
const url = 'https://guide.example.org/news';
const args = { source: 'web', q: '春空' };
const leadSentence = '春空の発売日は四月一日です。';
const text = leadSentence + '販売日は地域によって異なります。';
const emptyBody = (provider) => provider === 'freeserp' ? JSON.stringify({ ok: true, index: 'web', results: [] })
  : provider === 'wikipedia_ja' || provider === 'wikipedia_en' ? JSON.stringify({ pages: [] })
    : provider === 'hn' ? JSON.stringify({ hits: [] }) : JSON.stringify([]);
const contents = {
  api: ['application/json', JSON.stringify({ ok: true, index: 'web', results: [{ title: '春空', url, snippet: text }] })],
  robots: ['text/plain', 'User-agent: *\nAllow: /'],
  page: ['text/html', '<main><p>' + text + '</p></main>'],
};
const original = { lookup: dns.lookup, request: https.request, setTimeout, clearTimeout };

function clock() {
  let now = 0;
  const events = new Set();
  function schedule(fn, ms) {
    const event = { fn, at: now + ms, unref() { return this; }, refresh() { this.at = now + ms; return this; } };
    events.add(event);
    return event;
  }
  globalThis.setTimeout = schedule;
  globalThis.clearTimeout = (event) => events.delete(event);
  async function run(job) {
    let done = false;
    job.finally(() => { done = true; }).catch(() => {});
    for (let i = 0; i < 5000; i++) {
      await new Promise(setImmediate);
      if (done) return job;
      const next = [...events].sort((a, b) => a.at - b.at)[0];
      assert.ok(next, 'No event can complete the request');
      events.delete(next);
      now = next.at;
      next.fn();
    }
    assert.fail('The request did not settle');
  }
  return { run, now: () => now, events };
}

// Each step models a peer, including one that stops before ending a response.
function peers(steps, { read = false, allFail = false } = {}) {
  const open = new Set();
  let requests = 0, sends = 0, primaryIndex = 0;
  dns.lookup = (_host, _options, done) => done(null, [{ address: '8.8.8.8', family: 4 }]);
  https.request = (target, options, respond) => {
    const provider = !read && builtinEndpoints.get(target.origin + target.pathname);
    const primary = read || provider === 'freeserp';
    const step = primary ? steps[primaryIndex++]
      : allFail ? steps[Math.min(primaryIndex - 1, steps.length - 1)] || steps[0]
        : { type: 'api', connect: 10, headers: 10, empty: true };
    if (primary) requests++;
    assert.ok(step, 'Unexpected additional request');
    const { type = 'api', connect = 100, headers = 100, chunks = [0], status = 200, stall } = step;
    const [mime, value] = contents[type];
    const body = !primary && type === 'api' ? emptyBody(provider) : step.empty ? emptyBody('freeserp') : value;
    const req = new EventEmitter(), socket = new EventEmitter();
    Object.assign(socket, { remoteAddress: '8.8.8.8', authorized: true });
    const res = Object.assign(new EventEmitter(), { socket, statusCode: status, headers: { 'content-type': mime } });
    open.add(req);
    let pending;
    const later = (fn, ms) => { pending = setTimeout(fn, ms); };
    const abort = () => req.destroy(new Error('aborted'));
    const close = (err) => {
      if (!open.delete(req)) return;
      clearTimeout(pending);
      options.signal?.removeEventListener('abort', abort);
      req.destroyed = res.destroyed = true;
      if (err) req.emit('error', err);
      res.emit('close');
      req.emit('close');
    };
    req.destroy = res.destroy = close;
    options.signal?.addEventListener('abort', abort, { once: true });
    req.end = () => {
      if (primary) sends++;
      if (stall === 'headers') return;
      later(() => {
        if (stall === 'close') return close();
        respond(res);
        if (res.destroyed) return;
        let start = 0, i = 0;
        const send = () => {
          const end = Math.floor(body.length * ++i / chunks.length);
          res.emit('data', Buffer.from(body.slice(start, end)));
          start = end;
          if (res.destroyed) return;
          if (i < chunks.length) later(send, chunks[i]);
          else if (stall !== 'body') { res.complete = stall !== 'truncated'; res.emit('end'); close(); }
        };
        later(send, chunks[0]);
      }, headers);
    };
    queueMicrotask(() => {
      req.emit('socket', socket);
      if (stall === 'dns') return;
      if (typeof options.lookup === 'function') {
        options.lookup(target.hostname, { all: true }, (err) => {
          if (err) return close(err);
          if (stall !== 'connect') later(() => socket.emit('secureConnect'), connect);
        });
      } else if (stall !== 'connect') {
        later(() => socket.emit('secureConnect'), connect);
      }
    });
    return req;
  };
  return () => ({ open: open.size, requests, sends });
}

async function scenario({ steps, gm, builtin, read, cancel, batch, silent, queued = 0, allFail = false }) {
  const session = { id: 'fixture', modelRef: 'fixture/model', workspace: world, permission: gm ? 'full' : 'edit',
    kind: gm ? 'gm' : undefined };
  const run = { ac: new AbortController(), kind: 'turn', turnId: 'case', model: { ref: session.modelRef } };
  const store = { settings: {}, sessions: new Map([[session.id, session]]), runs: new Map([[session.id, run]]), dir: data };
  const host = searchHost(store), time = clock(), counts = peers(steps, { read, allFail });
  host.now = host.resources.now = time.now;
  if (silent) host.resources.transport = () => new Promise(() => {});
  const queue = host.resources.queue = new SiteQueue(time.now, (ms, _, { signal }) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(new Error('cancelled')); };
    signal.addEventListener('abort', abort, { once: true });
  }));
  configureSearch(store, { address: '127.0.0.1', port: 3944 });
  const lease = attachSearch(store, session, run, { mode: () => session.permission,
    model: builtin ? { provider: 'fixture' } : { provider: 'harness', harness: 'codex' } });
  const state = host.state(session);
  if (queued) {
    for (const src of state.web.sources) {
      const site = new URL(src.endpoint).hostname.split('.').slice(-2).join('.');
      queue.sites.set(site, { after: queued, last: -Infinity, busy: false });
    }
  }
  const params = read ? { name: 'read', arguments: { url } } : { name: 'search', arguments: args };
  const res = new EventEmitter();
  async function invoke() {
    if (builtin) {
      const tool = lease.options.extraTools.find((t) => t.def.function.name === 'search_' + params.name);
      return [JSON.parse((await tool.run(params.arguments)).output)];
    }
    const [server] = lease.options.equipKit.acpConfig().mcpServers;
    const msg = { jsonrpc: '2.0', id: 1, method: 'tools/call', params };
    const req = Readable.from([Buffer.from(JSON.stringify(batch ? [msg, { ...msg, id: 2 }] : msg))]);
    req.method = 'POST';
    req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = { host: new URL(server.url).host, 'content-type': 'application/json', authorization: server.headers[0].value };
    let answer;
    res.setTimeout = (ms) => assert.ok(ms > 180000);
    res.writeHead = (status) => assert.equal(status, 200);
    res.end = (body) => { answer = JSON.parse(body); };
    await searchRoute(req, res, MCP_PATH, store);
    return [answer].flat().map((msg) => {
      const payload = JSON.parse(msg.result.content[0].text);
      assert.equal(msg.result.isError, !['ok', 'no_match_in_scope'].includes(payload.status));
      return payload;
    });
  }
  try {
    if (cancel) setTimeout(() => res.emit('close'), cancel);
    const results = await time.run(invoke());
    await new Promise(setImmediate);
    const { requests, sends, open } = counts();
    assert.deepEqual([open, time.events.size, queue.active, state.active.size, state.pending.size,
      state.flights.size, state.turn.calls.size, res.listenerCount('close')], Array(8).fill(0));
    return { results, requests, sends, elapsed: time.now(), audit: state.audit };
  } finally {
    lease.dispose();
    Object.assign(globalThis, { setTimeout: original.setTimeout, clearTimeout: original.clearTimeout });
    dns.lookup = original.lookup;
    https.request = original.request;
  }
}

const robots = { type: 'robots' }, page = { type: 'page' };
const deadline = 29750, metaDeadline = 29500;
const cases = [
  ['near limit', { steps: [{ headers: 29300 }] }, 'ok', 29400],
  ['slow empty index', { gm: true, steps: [{ headers: 29300, empty: true }] }, 'no_match_in_scope', 29400],
  ['over limit', { steps: [{ headers: 30400 }], allFail: true }, 'timeout', metaDeadline],
  ['queue delay', { gm: true, queued: 1000, steps: [{ headers: 29300 }], allFail: true }, 'timeout', metaDeadline],
  ['slow first byte', { steps: [{ headers: 27500 }], queued: 500 }, 'ok', 28100],
  ['slow progress', { gm: true, steps: [{ headers: 6500, chunks: [0, 7000, 7000, 7000] }] }, 'ok', 27600],
  ['delayed TLS', { steps: [{ connect: 6500 }] }, 'ok', 6600],
  ['stalled DNS', { steps: [{ stall: 'dns' }], allFail: true }, 'timeout', 20000, 0],
  ['stalled TLS', { gm: true, steps: [{ stall: 'connect' }], allFail: true }, 'timeout', 20000, 0],
  ['stalled headers', { steps: [{ stall: 'headers' }], allFail: true }, 'timeout', metaDeadline],
  ['stalled body', { gm: true, steps: [{ stall: 'body' }], allFail: true }, 'timeout', metaDeadline],
  ['closed connection', { steps: [{ stall: 'close' }], allFail: true }, 'unavailable', 1200],
  ['incomplete body', { steps: [{ stall: 'truncated' }], allFail: true }, 'unavailable', 1200],
  ['cancel before send', { steps: [{ connect: 1000 }], cancel: 500, allFail: true }, 'cancelled', 500, 0],
  ['cancel during body', { gm: true, steps: [{ stall: 'body' }], cancel: 500, allFail: true }, 'cancelled', 500],
  ['cancel in queue', { steps: [], queued: 3000, cancel: 500, allFail: true }, 'cancelled', 500, 0],
  ['silent transport', { steps: [], silent: true }, 'timeout', metaDeadline],
  ['cancel silent transport', { steps: [], silent: true, cancel: 500 }, 'cancelled', 500],
  ['built-in timeout', { builtin: true, steps: [{ stall: 'headers' }], allFail: true }, 'timeout', metaDeadline],
  ['page deadline', { read: true, steps: [{ ...page, stall: 'headers' }] }, 'timeout', deadline],
  ['slow page', { read: true, gm: true, steps: [{ ...page, headers: 26000 }] }, 'ok', 26100],
  ['page refusal', { read: true, steps: [{ ...page, status: 403, stall: 'body' }] }, 'not_public', 200],
  ['API refusal', { steps: [{ status: 403, stall: 'body' }], allFail: true }, 'not_public', 1200],
  ['rate limit', { steps: [{ status: 429, stall: 'body' }], allFail: true }, 'rate_limited', 1200],
  ['batch deadline', { gm: true, batch: true, steps: [{ headers: 20000 }, { headers: 15000 }] }, 'unavailable', metaDeadline],
  ['expired batch sends nothing further', { batch: true, steps: [{ stall: 'headers' }], allFail: true }, 'timeout', metaDeadline],
];
try {
  for (const [label, options, expected, elapsed, sends = options.steps.length] of cases) {
    let measured;
    try {
      measured = await scenario(options);
      const { results, audit } = measured;
      const result = results.at(-1);
      assert.equal(result.status, expected);
      assert.ok(measured.elapsed <= elapsed + 100 && measured.elapsed >= elapsed - 1000, 'elapsed ' + measured.elapsed + ' vs ' + elapsed);
      assert.equal(measured.sends, sends);
      assert.equal(measured.requests, options.steps.length);
      if (options.batch) {
        assert.equal(results[0].status, options.steps.length === 1 ? 'timeout' : 'ok');
        assert.equal(result.network, options.steps.length > 1);
      }
      if (expected === 'ok') {
        assert.deepEqual(result.items, [{ title: options.read ? 'guide.example.org' : '春空', url,
          excerpt: options.read ? leadSentence : text, verified_body: !!options.read }]);
      } else {
        assert.ok(!result.items);
        if (expected === 'timeout') assert.ok(audit.some((row) => row.status === 'timeout'));
        if (expected === 'cancelled' && audit.length) assert.ok(audit.some((row) => row.status === 'cancelled'));
        assert.equal(result.diagnostic, label === 'page refusal' ? 'page_http_403' : undefined);
      }
      console.log('PASS', label, measured.elapsed);
    } catch (err) {
      console.log('FAIL', label, measured?.elapsed, measured?.results.at(-1)?.status,
        err.name, String(err.stack).match(/search-deadline-test\.mjs:\d+:\d+/)?.[0] || '');
      process.exitCode = 1;
    }
  }
} finally { await cleanup(); }
