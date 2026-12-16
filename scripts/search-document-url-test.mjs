// Offline and loopback-only URL & read flow tests for the simplified Crunch Search policy.
import assert from 'node:assert/strict';
import http from 'node:http';
import { featureWorld } from './lib/feature-world.mjs';

const { world, data, cleanup } = featureWorld('search-document-url');
const { pageUrl, codeOf } = await import('../server/search/policy.js');
const { searchInstructions } = await import('../server/search/kit.js');
const { searchHost } = await import('../server/search/host.js');
const { attachSearch } = await import('../server/search/mcp.js');
const { SiteQueue } = await import('../server/search/transport.js');
const { defaultWebProvider } = await import('../server/search/web.js');

const builtinEndpoints = new Map(defaultWebProvider().sources.map(s => [s.endpoint, s.provider]));
const origin = 'https://guide.example.org';
const allowedUrls = [
  'https://docs.searxng.org/dev/search_api.html',
  origin + '/search-api-docs/snapshot',
  origin + '/search-api-docs/query',
  origin + '/search-api-docs/results',
  origin + '/search-api-docs/execute',
  origin + '/search?q=test',
  origin + '/api/v1/query?token=abc',
  origin + '/admin/dashboard',
  origin + '/auth/login',
  'http://localhost:3000/docs/overview',
  'http://127.0.0.1:8080/api/status?q=health',
  'http://192.168.1.10/status',
  'http://10.0.0.5:9000/metrics',
  'http://device.local/info',
];
const deniedUrls = [
  'file:///etc/passwd',
  'javascript:alert(1)',
  'data:text/html,<h1>x</h1>',
  'ftp://example.org/file.txt',
  'mailto:user@example.org',
  'https://example.org/path with space',
  'https://example.org/' + 'a'.repeat(2050),
  '',
  '   ',
];

const fact = 'The fixture uses engines as a label for paper models.';
const html = '<title>Fixture guide</title><main><p>' + fact + '</p></main>';
const reply = (body, type, headers = {}) => ({
  status: 200, headers: { 'content-type': type, ...headers }, raw: Buffer.from(body),
});

async function trial({ rows = [], page = reply(html, 'text/html'), permission = 'edit' }, check) {
  const session = { id: 'fixture', modelRef: 'fixture/one', workspace: world, permission };
  const run = { ac: new AbortController(), kind: 'turn', turnId: 'fixture' };
  const store = { dir: data, settings: {}, sessions: new Map([[session.id, session]]), runs: new Map([[session.id, run]]) };
  const host = searchHost(store);
  const sent = [];
  let now = 1000;
  host.now = () => now;
  Object.assign(host.resources, {
    now: host.now, queue: new SiteQueue(host.now, async ms => { now += ms; }),
    transport: async u => {
      const provider = builtinEndpoints.get(u.origin + u.pathname);
      if (provider) {
        sent.push(provider === 'freeserp' ? 'index' : provider);
        if (provider === 'freeserp') return reply(JSON.stringify({ ok: true, index: 'web', results: rows }), 'application/json');
        if (provider === 'wikipedia_ja' || provider === 'wikipedia_en') return reply(JSON.stringify({ pages: [] }), 'application/json');
        if (provider === 'hn') return reply(JSON.stringify({ hits: [] }), 'application/json');
        return reply(JSON.stringify([]), 'application/json');
      }
      assert.notEqual(u.pathname, '/robots.txt', 'robots.txt must never be fetched');
      sent.push(u.href);
      return typeof page === 'function' ? page(u) : page;
    },
  });
  const lease = attachSearch(store, session, run, { model: { provider: 'fixture' }, mode: () => permission });
  const call = async (name, args) => {
    const tool = lease.options.extraTools.find(t => t.def.function.name === 'search_' + name);
    return JSON.parse((await tool.run(args)).output);
  };
  try {
    await check({ sent, screen: body => host.page(session, body),
      search: (q = 'fixture guide') => call('search', { q, source: 'web' }),
      read: (url = allowedUrls[0], q = 'engines') => call('read', { url, q }) });
  } finally { lease.dispose(); }
}

try {
  for (const value of allowedUrls) {
    assert.equal(pageUrl(value).href, new URL(value).href);
  }
  for (const value of deniedUrls) {
    assert.throws(() => pageUrl(value), err => ['url_denied', 'invalid_input'].includes(codeOf(err)));
  }

  const allIndexes = ['index', 'wikipedia_ja', 'wikipedia_en', 'hn', 'wiby'];
  for (const url of allowedUrls) {
    await trial({ rows: [{ url, title: 'Fixture guide' }] }, async ({ search, read, sent }) => {
      const found = await search();
      assert.equal(found.status, 'ok');
      assert.deepEqual(found.items?.map(i => [i.url, i.verified_body]), [[url, false]]);
      assert.deepEqual(sent.slice().sort(), allIndexes.slice().sort());
      const answer = await read(found.items[0].url);
      assert.equal(answer.status, 'ok');
      assert.deepEqual(answer.items, [{ title: 'Fixture guide', url, verified_body: true, excerpt: fact }]);
      assert.equal(sent.at(-1), url);
    });
  }

  // HTTP 200 with Set-Cookie, Cache-Control: private/no-store, Vary: *, X-Robots-Tag, or meta robots still returns content.
  for (const page of [
    reply(html, 'text/html', { 'cache-control': 'private, no-store', vary: '*', 'set-cookie': ['sid=123; HttpOnly'] }),
    reply(html, 'text/html', { 'x-robots-tag': 'noai, nosnippet, noindex, noarchive', 'content-signal': 'ai-input=no' }),
    reply('<meta name="robots" content="noindex, noarchive, nosnippet, noai">' + html, 'text/html'),
  ]) {
    await trial({ page }, async ({ read, sent }) => {
      const result = await read(origin + '/search-api-docs/snapshot');
      assert.equal(result.status, 'ok');
      assert.equal(result.items[0].excerpt, fact);
      assert.deepEqual(sent, [origin + '/search-api-docs/snapshot']);
    });
  }

  // Normal HTTP redirects (including cross-path/cross-host) succeed up to 5 hops; >5 hops stops with redirect_denied.
  await trial({
    page: u => u.pathname === '/short'
      ? { status: 302, headers: { location: origin + '/search-api-docs/snapshot' }, raw: Buffer.alloc(0) }
      : reply(html, 'text/html'),
  }, async ({ read, sent }) => {
    const result = await read(origin + '/short');
    assert.equal(result.status, 'ok');
    assert.equal(result.items[0].url, origin + '/search-api-docs/snapshot');
    assert.deepEqual(sent, [origin + '/short', origin + '/search-api-docs/snapshot']);
  });
  await trial({
    page: { status: 302, headers: { location: origin + '/loop' }, raw: Buffer.alloc(0) },
  }, async ({ read, sent }) => {
    assert.deepEqual(await read(origin + '/loop'), { status: 'redirect_denied', network: true });
    assert.equal(sent.length, 6);
  });

  // Upstream HTTP 403/404, non-http scheme, and READ mode still return proper closed errors.
  for (const [options, status, count] of [
    [{ page: { status: 403, headers: {}, raw: Buffer.alloc(0) } }, 'not_public', 1],
    [{ page: { status: 404, headers: {}, raw: Buffer.alloc(0) } }, 'not_found', 1],
    [{ permission: 'read' }, 'read_mode_denied', 0],
  ]) {
    await trial(options, async ({ read, sent }) => {
      const result = await read();
      assert.equal(result.status, status);
      assert.ok(!result.items);
      if (options.page?.status === 403) assert.equal(result.diagnostic, 'page_http_403');
      assert.equal(sent.length, count);
    });
  }
  await trial({}, async ({ read, sent }) => {
    assert.deepEqual(await read('file:///etc/passwd'), { status: 'url_denied', network: false });
    assert.equal(sent.length, 0);
  });

  // Real loopback HTTP server via default pinnedGet transport: allows localhost/127.0.0.1 and never sends cookies back.
  const receivedCookies = [];
  let hits = 0;
  const localServer = http.createServer((req, res) => {
    hits++;
    receivedCookies.push(req.headers.cookie || null);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'set-cookie': 'session=discard-me; HttpOnly',
      'cache-control': 'private, no-store',
      vary: '*',
    });
    res.end('<title>Local page</title><main><p>Loopback service status is healthy.</p></main>');
  });
  await new Promise((resolve, reject) => localServer.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    const port = localServer.address().port;
    const localUrl = `http://127.0.0.1:${port}/status?q=health`;
    const session = { id: 'loopback', modelRef: 'fixture/one', workspace: world, permission: 'edit' };
    const run = { ac: new AbortController(), kind: 'turn', turnId: 'loopback' };
    const store = { dir: data, settings: {}, sessions: new Map([[session.id, session]]), runs: new Map([[session.id, run]]) };
    const lease = attachSearch(store, session, run, { model: { provider: 'fixture' }, mode: () => 'edit' });
    try {
      const readTool = lease.options.extraTools.find(t => t.def.function.name === 'search_read');
      const r1 = JSON.parse((await readTool.run({ url: localUrl, q: 'healthy', latest: true })).output);
      const r2 = JSON.parse((await readTool.run({ url: localUrl, q: 'healthy', latest: true })).output);
      assert.equal(r1.status, 'ok');
      assert.equal(r2.status, 'ok');
      assert.ok(r1.items[0].excerpt.includes('healthy'));
      assert.equal(hits, 2);
      assert.deepEqual(receivedCookies, [null, null]);
    } finally {
      lease.dispose();
    }
  } finally {
    await new Promise(resolve => localServer.close(resolve));
  }

  console.log('PASS document flows', allowedUrls.length, 'denied schemes', deniedUrls.length, 'and loopback HTTP without cookies');
  for (const harness of ['builtin', 'codex', 'claude-code', 'grok', 'antigravity']) {
    const hint = searchInstructions(harness, 'crunch-search-' + 'a'.repeat(24));
    assert.ok(Buffer.byteLength(hint) <= (harness === 'builtin' ? 400 : 720), harness);
    assert.match(hint, /unread/);
    assert.match(hint, /unverified.*why/i);
    assert.match(hint, /zero .*absence/i);
  }
  console.log('PASS five bounded evidence instructions');
} finally { await cleanup(); }
