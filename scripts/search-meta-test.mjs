// In-memory page and MCP calls share a real SearchHost and a synthetic transport.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { searchHost } from '../server/search/host.js';
import { attachSearch, configureSearch, MCP_PATH, searchRoute } from '../server/search/mcp.js';
import { SiteQueue } from '../server/search/transport.js';
import { headOf } from '../server/session-files.js';
import { searchMeta } from '../server/search/meta.js';
import { prepare } from '../server/search/tools.js';
import { defaultWebProvider, FREESERP } from '../server/search/web.js';

const q = 'メガノープ', args = { source: 'web', q };
const builtin = defaultWebProvider();
assert.equal(builtin.provider, 'meta');
assert.deepEqual(builtin.sources.map(s => s.provider), ['freeserp', 'wikipedia_ja', 'wikipedia_en', 'hn', 'wiby', 'gourmetpress']);
const endpoints = Object.fromEntries(builtin.sources.map(s => [s.provider, s.endpoint]));
const reply = (text, type = 'application/json', status = 200, headers = {}) =>
  ({ status, headers: { 'content-type': type, ...headers }, raw: Buffer.from(text) });
const json = data => reply(JSON.stringify(data));
const link = 'https://studio.example.org/item';
const article = 'https://studio.example.org/news';
const wikiJaArticle = 'https://ja.wikipedia.org/wiki/' + encodeURIComponent(q);
const wikiEnArticle = 'https://en.wikipedia.org/wiki/Cobalt_Harbor';
const emptyReplies = () => new Map([
  [endpoints.freeserp, json({ ok: true, index: 'web', results: [] })],
  [endpoints.wikipedia_ja, json({ pages: [] })],
  [endpoints.wikipedia_en, json({ pages: [] })],
  [endpoints.hn, json({ hits: [] })],
  [endpoints.wiby, json([])],
  ['https://gourmetpress.net/robots.txt', reply('User-agent: *\nAllow: /', 'text/plain')],
  [endpoints.gourmetpress, json([])],
]);
const globalResults = results => json({ ok: true, index: 'web', results });

async function setup({ permission = 'edit', kind, builtinTool = false, legacy = false } = {}) {
  const s = { id: 'test', workspace: 'fixture', permission, kind, modelRef: 'fixture/agent',
    ...(legacy ? { searchEnabled: false, searchWebOff: true } : {}) };
  const saved = [], calls = [];
  // Zero config or legacy crunchSearch:false must never disable built-in search.
  const store = { settings: legacy ? { crunchSearch: false } : {}, sessions: new Map([[s.id, s]]), runs: new Map(),
    dir: 'fixture', save: session => saved.push(JSON.parse(JSON.stringify(headOf(session)))) };
  const host = searchHost(store);
  let now = Date.now();
  const replies = emptyReplies();
  const advance = ms => { now += ms; };
  host.now = () => now;
  Object.assign(host.resources, { queue: new SiteQueue(host.now, async ms => advance(ms)),
    transport: async (url, options) => {
      calls.push(url.href);
      const handler = replies.get(url.origin + url.pathname);
      assert.ok(handler, 'Unexpected synthetic destination: ' + url.href);
      return typeof handler === 'function' ? handler(options.signal, url) : handler;
    } });
  const page = (body, browser = 'first') => host.page(s, body, undefined, browser);
  const status = browser => page({ action: 'status' }, browser);
  const decide = (notice, fields, browser) => page({ action: 'decide', ticket: notice.ticket, ...fields }, browser);
  const initial = await status();
  assert.deepEqual(initial.webProvider, builtin);
  assert.equal('enabled' in initial, false);
  // Settings and manual invoke actions are abolished.
  assert.equal((await page({ action: 'tools', enabled: false })).status, 'invalid_input');
  assert.equal((await page({ action: 'webProvider', provider: 'off' })).status, 'invalid_input');
  assert.equal((await page({ action: 'webProvider', provider: 'html', origin: 'https://index.example.org', permitted: true })).status, 'invalid_input');
  assert.equal((await page({ action: 'invoke', tool: 'search', args })).status, 'invalid_input');
  assert.equal((await page({ action: 'invoke', tool: 'read', args: { url: article } })).status, 'invalid_input');
  assert.equal(calls.length, 0);
  const run = { kind: 'turn', turnId: 'fixture', ac: new AbortController(), model: { ref: s.modelRef } };
  store.runs.set(s.id, run);
  configureSearch(store, { address: '127.0.0.1', port: 3944 });
  const lease = attachSearch(store, s, run, { model: { provider: builtinTool ? 'fixture' : 'harness', harness: 'codex' }, mode: () => s.permission });
  assert.ok(lease);
  async function mcp(name = 'search', input = args) {
    if (builtinTool) {
      const tool = lease.options.extraTools.find(t => t.def.function.name === 'search_' + name);
      return JSON.parse((await tool.run(input, {})).output);
    }
    const [server] = lease.options.equipKit.acpConfig().mcpServers;
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } };
    const req = Readable.from([Buffer.from(JSON.stringify(call))]);
    req.method = 'POST';
    req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = { host: new URL(server.url).host, 'content-type': 'application/json', authorization: server.headers[0].value };
    const res = new EventEmitter();
    let answer;
    res.setTimeout = () => {};
    res.writeHead = code => assert.equal(code, 200);
    res.end = text => { answer = JSON.parse(JSON.parse(text).result.content[0].text); };
    await searchRoute(req, res, MCP_PATH, store);
    return answer;
  }
  async function startAsk(input = args, expectedSources = 6) {
    const beforeCalls = calls.length;
    const answer = mcp('search', input);
    await tick();
    const { pending } = await status();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].web.provider, 'meta');
    assert.equal(pending[0].web.sources.length, expectedSources);
    assert.equal(pending[0].urls.length, expectedSources);
    assert.equal(pending[0].query, input.q);
    assert.equal(calls.length, beforeCalls);
    return { notice: pending[0], answer };
  }
  return { s, host, saved, store, calls, replies, page, status, decide, advance, mcp, startAsk, close: lease.dispose };
}

// 1. Zero-config & legacy-disabled sessions reach built-in 5-source meta search in EDIT/FULL with 0 cards,
//    including FreeSerp empty while Wikipedia (ja) or HN finds the exact match, plus cited single-page read.
for (const [permission, kind, builtinTool, legacy] of [
  ['edit', undefined, false, false],
  ['full', 'gm', false, true],
  ['edit', undefined, true, true],
]) {
  const f = await setup({ permission, kind, builtinTool, legacy });
  // FreeSerp returns 0 hits; only ja Wikipedia has the exact match, and Wiby returns a different product.
  f.replies.set(endpoints.wikipedia_ja, json({ pages: [
    { id: 10, key: q, title: q, excerpt: '<b>html ignored</b>' },
    { id: 11, key: 'メガノープル', title: 'メガノープル' },
  ] }));
  f.replies.set(endpoints.wiby, json([{ URL: link, Title: 'ソラライト' }]));
  f.replies.set('https://ja.wikipedia.org/robots.txt', reply('User-agent: *\nAllow: /', 'text/plain'));
  f.replies.set('https://ja.wikipedia.org/wiki/' + encodeURIComponent(q),
    reply('<title>' + q + '</title><main><p>' + q + 'は炭酸飲料です。</p></main>', 'text/html'));
  const found = await f.mcp('search', args);
  assert.equal((await f.status()).pending.length, 0);
  assert.equal(found.status, 'ok');
  assert.ok(!found.metaStats && !found.web);
  assert.deepEqual(found.items, [{ title: q, url: wikiJaArticle, verified_body: false }]);
  const queryCalls = f.calls.filter(u => !u.endsWith('/robots.txt'));
  assert.equal(queryCalls.length, 6);
  assert.deepEqual(queryCalls.map(u => new URL(u).searchParams.get('q') || new URL(u).searchParams.get('query') || new URL(u).searchParams.get('search')), Array(6).fill(q));
  const audit = (await f.status()).audit;
  const jaRow = audit.find(r => r.provider === 'wikipedia_ja');
  const fsRow = audit.find(r => r.provider === 'freeserp');
  const wibyRow = audit.find(r => r.provider === 'wiby');
  assert.deepEqual([jaRow.received, jaRow.matched, jaRow.shared], [2, 1, 1]);
  assert.deepEqual([fsRow.received, fsRow.matched, fsRow.shared], [0, 0, 0]);
  assert.deepEqual([wibyRow.received, wibyRow.matched, wibyRow.shared], [1, 0, 0]);
  // Follow up with unsaved public HTTPS read of the discovered source.
  const body = await f.mcp('read', { url: found.items[0].url, q });
  assert.equal(body.status, 'ok');
  assert.deepEqual(body.items, [{ title: q, url: wikiJaArticle, excerpt: q + 'は炭酸飲料です。', verified_body: true }]);
  assert.equal((await f.status()).pending.length, 0);
  assert.equal(f.saved.length, 0);
  f.close();
}
console.log('PASS zero-config/legacy EDIT/FULL built-in 6-source search (FreeSerp empty -> Wikipedia hit) and cited read');

// 2. ASK mode confirms sending and sharing separately, merges duplicates across built-in sources,
//    distinguishes received/matched/count/shared, and prevents double-submit or cross-browser leakage.
{
  const f = await setup({ permission: 'ask' });
  let release;
  f.replies.set(endpoints.freeserp, () => new Promise(resolve => { release = resolve; }));
  f.replies.set(endpoints.wikipedia_ja, json({ pages: [{ id: 1, key: q, title: q }] }));
  f.replies.set(endpoints.hn, json({ query: q, hits: [
    { title: q + ' 発売のお知らせ', url: article, _highlightResult: { title: { value: '<em>ignored</em>' } } },
    { title: 'Ask HN without URL', url: null },
  ] }));
  f.replies.set(endpoints.wiby, json([{ URL: article, Title: q + ' 発売のお知らせ' }, { URL: link, Title: 'ソラライト' }]));
  const { notice, answer } = await f.startAsk();
  const receiving = f.decide(notice, { allowNetwork: true });
  await tick();
  assert.equal(f.calls.filter(u => !u.endsWith('/robots.txt')).length, 6);
  release(globalResults([
    { title: q + ' レビュー', url: link + '2', snippet: '独自の検証結果です。' },
    { title: 'メガノープル', url: link + '3' },
  ]));
  const local = await receiving;
  assert.deepEqual(f.calls.filter(u => !u.endsWith('/robots.txt')).sort(), notice.urls.slice().sort());
  assert.equal(local.status, 'ok');
  assert.deepEqual(local.metaStats.map(s => [s.provider, s.received, s.matched, s.count, s.shared]), [
    ['freeserp', 2, 1, 1, 1],
    ['wikipedia_ja', 1, 1, 1, 1],
    ['wikipedia_en', 0, 0, 0, 0],
    ['hn', 2, 1, 1, 1],
    ['wiby', 2, 1, 1, 1],
    ['gourmetpress', 0, 0, 0, 0],
  ]);
  // Article found by both hn and wiby merges into one candidate with 2 sources; unique freeserp keeps excerpt.
  const merged = local.items.find(i => i.url === article);
  assert.deepEqual(merged.sources.map(s => s.provider), ['hn', 'wiby']);
  assert.equal((await f.decide(notice, { allowNetwork: true })).status, 'confirmation_expired');
  const [share] = (await f.status()).pending;
  assert.ok(share.share);
  assert.deepEqual(share.metaStats, local.metaStats);
  assert.equal((await f.status('second')).pending.length, 0);
  assert.ok(share.items.every(i => !i.verified_body && !i.sources));
  assert.equal(share.items.find(i => i.url === link + '2').excerpt, '独自の検証結果です。');
  await f.decide(share, { allowShare: true });
  const result = await answer;
  assert.deepEqual(result.items, share.items);
  assert.ok(!result.metaStats && !result.web);
  f.close();
}
console.log('PASS ASK two-step confirmation, duplicate merge, excerpt isolation and diagnostic counts');

// 3. Direct manual invoke is abolished (0 outbound requests); AI EDIT/FULL runs built-in web search
//    and unsaved read with 0 cards, while save/crawl/ASK/READ keep confirmation and offline boundaries.
{
  const f = await setup({ permission: 'edit' });
  f.replies.set(endpoints.wikipedia_en, json({ pages: [{ id: 7, key: 'Cobalt_Harbor', title: 'Cobalt Harbor' }] }));
  f.replies.set(endpoints.hn, json({ query: 'Cobalt Harbor', hits: [{ title: 'Cobalt Harbor release', url: article }] }));
  f.replies.set('https://studio.example.org/robots.txt', reply('User-agent: *\nAllow: /', 'text/plain'));
  f.replies.set(article, reply('<title>Cobalt Harbor</title><main><p>Cobalt Harbor ships today.</p></main>', 'text/html'));
  assert.equal((await f.page({ action: 'invoke', tool: 'search', args: { source: 'web', q: 'Cobalt Harbor' } })).status, 'invalid_input');
  assert.equal((await f.page({ action: 'invoke', tool: 'read', args: { url: article } })).status, 'invalid_input');
  assert.equal(f.calls.length, 0);
  const aiSearch = await f.mcp('search', { source: 'web', q: 'Cobalt Harbor' });
  assert.equal(aiSearch.status, 'ok');
  assert.equal((await f.status()).pending.length, 0);
  assert.deepEqual(aiSearch.items.map(i => i.url), [wikiEnArticle, article]);
  const aiRead = await f.mcp('read', { url: article });
  assert.equal(aiRead.status, 'ok');
  assert.equal(aiRead.items[0].verified_body, true);
  assert.equal((await f.status()).pending.length, 0);
  // Save still requires confirmation even in EDIT/FULL.
  const saveJob = f.mcp('read', { url: 'https://docs.python.org/3/library/pathlib.html', save: 'session' });
  await tick();
  const [saveNotice] = (await f.status()).pending;
  assert.ok(saveNotice?.save);
  assert.equal((await f.decide(saveNotice, { allowNetwork: false })).status, 'declined');
  assert.equal((await saveJob).status, 'declined');
  // READ stays offline for AI.
  f.s.permission = 'read';
  f.host.changed(f.s);
  assert.equal((await f.mcp('search', args)).status, 'read_mode_denied');
  f.close();
}
console.log('PASS manual invoke removed (0 calls), AI EDIT/FULL search/read, save/READ boundaries');

// 4. Failures, refusals (403/not_public/rate_limited), cancellation, downgrade, decline, timeout and limit=1 counts.
for (const scenario of ['empty', 'all_refused', 'partial_refused', 'permission', 'decline', 'local', 'expired']) {
  const f = await setup({ permission: 'ask' });
  if (scenario === 'all_refused') {
    for (const ep of Object.values(endpoints)) f.replies.set(ep, reply('', 'application/json', 403));
  } else if (scenario === 'partial_refused') {
    f.replies.set(endpoints.freeserp, reply('', 'application/json', 403));
    f.replies.set(endpoints.wikipedia_ja, json({ pages: [{ id: 1, key: q, title: q }] }));
  } else if (scenario !== 'empty') {
    f.replies.set(endpoints.wikipedia_ja, json({ pages: [{ id: 1, key: q, title: q }] }));
  }
  const { notice, answer } = await f.startAsk();
  if (scenario === 'expired') f.advance(91000);
  if (scenario === 'permission') {
    let aborted = false;
    f.replies.set(endpoints.freeserp, signal => new Promise(() => {
      signal.addEventListener('abort', () => { aborted = true; });
    }));
    const task = f.decide(notice, { allowNetwork: true });
    await tick();
    f.s.permission = 'read';
    f.host.changed(f.s);
    assert.ok(!(await task).items && aborted);
  } else {
    const local = await f.decide(notice, { allowNetwork: scenario !== 'decline' });
    if (scenario === 'decline' || scenario === 'expired') assert.equal(f.calls.length, 0);
    else if (scenario === 'all_refused') {
      assert.equal(local.status, 'not_public');
      assert.equal(f.calls.filter(u => !u.endsWith('/robots.txt')).length, 6);
    } else if (scenario === 'empty') assert.equal(local.status, 'no_match_in_scope');
    else {
      assert.equal(!!local.partial, scenario === 'partial_refused');
      const [share] = (await f.status()).pending;
      assert.deepEqual(share.items.map(i => i.url), [wikiJaArticle]);
      await f.decide(share, { allowShare: false });
      assert.ok((await f.status()).audit.filter(r => r.type === 'web').every(r => r.shared === 0));
    }
  }
  const out = await answer;
  assert.ok(!out.items && !out.metaStats && !out.web);
  f.close();
}
{
  const plan = prepare('search', args, builtin);
  const result = await searchMeta(plan, new AbortController().signal, Date.now() + 30, Date.now,
    (part, signal) => part === plan.parts[1]
      ? { status: 'ok', requests: 1, received: 1, items: [{ url: wikiJaArticle, name: q, via: 'wikipedia_ja' }] }
      : new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: signal.reason, requests: 1, received: 0 }))));
  assert.equal(result.metaStats[0].status, 'timeout');
  assert.equal(result.metaStats[1].status, 'ok');
  assert.equal(result.items[0].url, wikiJaArticle);
  assert.ok(result.partial);
}
{
  const f = await setup({ permission: 'edit' });
  const rows = Array.from({ length: 5 }, (_, i) => ({ title: q + ' 発売情報', url: link + i,
    snippet: '会場の展示と交通案内、体験教室、夏休みの参加申し込みと当日の受付に関するお知らせによると、参加費は1200円ではありません。' }));
  f.replies.set(endpoints.freeserp, globalResults([...rows, { title: q, url: 'file:///etc/passwd' }]));
  f.replies.set(endpoints.wiby, json([{ Title: q, URL: link + '4' }]));
  const result = await f.mcp('search', args);
  assert.deepEqual(result.items.map(item => item.url), [4, 0, 1, 2, 3].map(i => link + i));
  assert.ok(!result.items[0].excerpt);
  assert.ok(result.items.slice(1).every(item => item.excerpt === rows[0].snippet));
  assert.ok(result.items.reduce((n, item) => n + (item.excerpt?.length || 0), 0) > 240);
  f.close();
}
{
  const f = await setup({ permission: 'ask' });
  f.replies.set(endpoints.freeserp, globalResults([{ title: q, url: article }, { title: q, url: link }]));
  f.replies.set(endpoints.wiby, json([{ Title: q, URL: article }, { Title: q, URL: article }]));
  f.replies.set(endpoints.hn, json({ query: q, hits: [{ title: q, url: link + '2' }] }));
  f.replies.set(endpoints.wikipedia_en, reply('', 'application/json', 500));
  const { notice, answer } = await f.startAsk({ ...args, limit: 1 });
  const result = await f.decide(notice, { allowNetwork: true });
  assert.equal(result.status, 'ok');
  assert.equal(result.partial, true);
  assert.deepEqual(result.items.map(item => item.url), [article]);
  assert.deepEqual(result.items[0].sources.map(s => s.provider), ['freeserp', 'wiby']);
  assert.deepEqual(result.metaStats.map(s => [s.provider, s.status, s.received, s.matched, s.count, s.shared]), [
    ['freeserp', 'ok', 2, 2, 1, 1],
    ['wikipedia_ja', 'no_match_in_scope', 0, 0, 0, 0],
    ['wikipedia_en', 'unavailable', null, null, 0, 0],
    ['hn', 'ok', 1, 1, 0, 0],
    ['wiby', 'ok', 2, 1, 1, 1],
    ['gourmetpress', 'no_match_in_scope', 0, 0, 0, 0],
  ]);
  const [share] = (await f.status()).pending;
  await f.decide(share, { allowShare: true });
  assert.deepEqual((await answer).items, [{ title: q, url: article, verified_body: false }]);
  f.close();
}

// 5. Cookies, Vary:*, and Cache-Control: private on HTTP 200 API responses are accepted (cookies discarded);
// upstream HTTP 403 still reports not_public (http_403), and source_summary reports closed reasons.
{
  const f = await setup({ permission: 'edit' });
  f.replies.set(endpoints.wikipedia_ja, reply(JSON.stringify({ pages: [{ id: 1, key: q, title: q }] }), 'application/json', 200,
    { 'set-cookie': ['WMF-Last-Access=16-Dec-2026; Path=/; HttpOnly; Secure'], 'cache-control': 'public, max-age=60' }));
  f.replies.set(endpoints.wikipedia_en, reply(JSON.stringify({ pages: [{ id: 2, key: q, title: q }] }), 'application/json', 200,
    { 'set-cookie': ['session=secret'], vary: '*', 'cache-control': 'private, no-store' }));
  f.replies.set(endpoints.hn, reply('', 'application/json', 403));
  f.replies.set(endpoints.wiby, json([{ URL: link, Title: '別製品' }]));
  const found = await f.mcp('search', args);
  assert.equal(found.status, 'ok');
  assert.equal(found.items.length, 2);
  assert.deepEqual(found.source_summary, [
    { provider: 'freeserp', status: 'no_match_in_scope', reason: 'empty', query_sent: true, received: 0, matched: 0, shared: 0 },
    { provider: 'wikipedia_ja', status: 'ok', query_sent: true, received: 1, matched: 1, shared: 1 },
    { provider: 'wikipedia_en', status: 'ok', query_sent: true, received: 1, matched: 1, shared: 1 },
    { provider: 'hn', status: 'not_public', reason: 'http_403', query_sent: true, received: null, matched: null, shared: 0 },
    { provider: 'wiby', status: 'no_match_in_scope', reason: 'filtered_match', query_sent: true, received: 1, matched: 0, shared: 0 },
    { provider: 'gourmetpress', status: 'no_match_in_scope', reason: 'empty', query_sent: true, received: 0, matched: 0, shared: 0 },
  ]);
  f.close();
}

// 6. Mixed empty + failure returns unavailable with safe source_summary (never mistaking failed sources for 0 hits),
// and ASK decline (local_only) or query_not_sent never leaks source_summary.
{
  const f = await setup({ permission: 'edit', kind: 'gm', builtinTool: true });
  f.replies.set(endpoints.wikipedia_ja, reply('', 'text/html', 200));
  f.replies.set(endpoints.wikipedia_en, reply('not-json', 'application/json', 200));
  f.replies.set(endpoints.hn, json({ wrong: true }));
  f.replies.set(endpoints.wiby, reply('', 'application/json', 403));
  const out = await f.mcp('search', args);
  assert.equal(out.status, 'unavailable');
  assert.equal(out.network, true);
  assert.deepEqual(out.source_summary, [
    { provider: 'freeserp', status: 'no_match_in_scope', reason: 'empty', query_sent: true, received: 0, matched: 0, shared: 0 },
    { provider: 'wikipedia_ja', status: 'invalid_document', reason: 'content_type', query_sent: true, received: null, matched: null, shared: 0 },
    { provider: 'wikipedia_en', status: 'invalid_document', reason: 'json_parse', query_sent: true, received: null, matched: null, shared: 0 },
    { provider: 'hn', status: 'invalid_document', reason: 'schema', query_sent: true, received: null, matched: null, shared: 0 },
    { provider: 'wiby', status: 'not_public', reason: 'http_403', query_sent: true, received: null, matched: null, shared: 0 },
    { provider: 'gourmetpress', status: 'no_match_in_scope', reason: 'empty', query_sent: true, received: 0, matched: 0, shared: 0 },
  ]);
  assert.doesNotMatch(JSON.stringify(out), /https?:|not-json|wrong|メガノープ/);
  f.close();

  const askDecline = await setup({ permission: 'ask' });
  askDecline.replies.set(endpoints.wikipedia_ja, json({ pages: [{ id: 1, key: q, title: q }] }));
  const first = await askDecline.startAsk(args);
  await askDecline.decide(first.notice, { allowNetwork: false });
  assert.deepEqual(await first.answer, { status: 'query_not_sent', network: false });
  const second = await askDecline.startAsk(args);
  await askDecline.decide(second.notice, { allowNetwork: true });
  const [share] = (await askDecline.status()).pending;
  await askDecline.decide(share, { allowShare: false });
  assert.deepEqual(await second.answer, { status: 'local_only', network: true });
  askDecline.close();
}

// 7. Standard built-in gourmetpress WordPress search through real MCP (no provider overrides):
// ja_topic scoping, explicit lang:'en' exclusion, robots check, duplicate-URL retention, audit query_sent, and read.
{
  const f = await setup({ permission: 'ask' });
  const gpArticle = 'https://gourmetpress.net/2026/05/mitsuharuna';
  const gpArticleSlash = gpArticle + '/';
  f.replies.set(endpoints.gourmetpress, json([
    { id: 1, title: '新商品カテゴリ', url: 'https://gourmetpress.net/category/new', type: 'term', subtype: 'category' },
    { id: 2, title: 'ミツハルナ 別サイト記事', url: 'https://other.example.net/mitsuharuna', type: 'post', subtype: 'post' },
    { id: 3, title: '新商品特集', url: gpArticle, type: 'post', subtype: 'post' },
    { id: 4, title: '新発売「ミツハルナ」限定炭酸が登場', url: gpArticle, type: 'post', subtype: 'post' },
  ]));

  // (a) Non-product Japanese queries, dev queries (incl. UI menu/katakana terms), and explicit lang:'en' NEVER contact gourmetpress.
  for (const queryArgs of [
    { source: 'web', q: 'Python pathlib' },
    { source: 'web', q: 'HTTP 404' },
    { source: 'web', q: '配列の並べ替え' },
    { source: 'web', q: 'ビルド失敗の原因' },
    { source: 'web', q: '画像を縮小したい' },
    { source: 'web', q: 'キャッシュ制御' },
    { source: 'web', q: 'CSS ドロップダウンメニュー' },
    { source: 'web', q: 'React コンテキストメニュー 実装' },
    { source: 'web', q: 'TypeScript コールバック' },
    { source: 'web', q: 'JavaScript 配列 フィルター' },
    { source: 'web', q: 'GitHub Actions キャッシュ' },
    { source: 'web', q: 'ドロップダウンメニュー' },
    { source: 'web', q: 'コールバック' },
    { source: 'web', q: 'ミツハルナ', lang: 'en' },
  ]) {
    const before = f.calls.length;
    const { notice, answer } = await f.startAsk(queryArgs, 5);
    assert.equal(notice.web.sources.length, 5);
    assert.equal(notice.urls.length, 5);
    assert.ok(!notice.urls.some(u => u.includes('gourmetpress.net')));
    await f.decide(notice, { allowNetwork: true });
    const [share] = (await f.status()).pending;
    if (share) await f.decide(share, { allowShare: true });
    const out = await answer;
    assert.ok(!f.calls.slice(before).some(u => u.includes('gourmetpress.net')));
    if (out.source_summary) assert.equal(out.source_summary.length, 5);
  }
  f.close();

  // (b) Standalone fictional product names, halfwidth katakana, and food new-menu queries DO contact gourmetpress.
  for (const jaQuery of ['ﾐﾂﾊﾙﾅ', 'カゼミント', '食品 新メニュー', 'カフェ 限定メニュー']) {
    const plan = prepare('search', { source: 'web', q: jaQuery });
    assert.equal(plan.urls.length, 6, 'expected 6 sources for ' + jaQuery);
    assert.ok(plan.urls.some(u => u.startsWith(endpoints.gourmetpress)), 'expected gourmetpress for ' + jaQuery);
  }
  const ed = await setup({ permission: 'edit' });
  ed.replies.set(endpoints.gourmetpress, json([
    { id: 1, title: '新商品カテゴリ', url: 'https://gourmetpress.net/category/new', type: 'term', subtype: 'category' },
    { id: 2, title: 'ミツハルナ 別サイト記事', url: 'https://other.example.net/mitsuharuna', type: 'post', subtype: 'post' },
    { id: 3, title: '新商品特集', url: gpArticle, type: 'post', subtype: 'post' },
    { id: 4, title: '新発売「ミツハルナ」限定炭酸が登場', url: gpArticle, type: 'post', subtype: 'post' },
  ]));
  const beforeJa = ed.calls.length;
  const jaOut = await ed.mcp('search', { source: 'web', q: 'ミツハルナ' });
  assert.equal(jaOut.status, 'ok');
  assert.deepEqual(jaOut.items, [{ title: '新発売「ミツハルナ」限定炭酸が登場', url: gpArticle, verified_body: false }]);
  const gpCalls = ed.calls.slice(beforeJa).filter(u => u.includes('gourmetpress.net'));
  assert.deepEqual(gpCalls, [
    'https://gourmetpress.net/wp-json/wp/v2/search?search=%E3%83%9F%E3%83%84%E3%83%8F%E3%83%AB%E3%83%8A&type=post&per_page=10',
  ]);
  assert.deepEqual(jaOut.source_summary.find(r => r.provider === 'gourmetpress'),
    { provider: 'gourmetpress', status: 'ok', query_sent: true, received: 4, matched: 1, shared: 1 });
  const gpAudit = (await ed.status()).audit.filter(r => r.provider === 'gourmetpress');
  assert.ok(!gpAudit.some(r => r.type === 'robots'));
  assert.ok(gpAudit.some(r => r.type === 'web' && r.status === 'ok' && r.query_sent === true));

  // 8. Real MCP read(save:'none', q): skewed halfwidth dakuten NFKC clipping, redirects, and HTTP 200 sharing
  // regardless of Set-Cookie / Cache-Control: private / no-store / Vary:* / meta robots noai/nosnippet/noarchive.
  const skewedLead = 'ｶﾞ'.repeat(450) + '。';
  const articleHtml = `<title>新発売 ミツハルナ</title><main><p>${skewedLead}新製品「ﾐﾂﾊﾙﾅ」は内容量600mlで全国発売されます。</p></main>`;

  ed.replies.set(gpArticle, reply('', 'text/html', 301, { location: gpArticleSlash }));
  ed.replies.set(gpArticleSlash, reply(articleHtml, 'text/html', 200,
    { 'cache-control': 'private, no-store', vary: '*', 'set-cookie': ['sid=secret; HttpOnly'] }));
  const okRead = await ed.mcp('read', { url: gpArticle, q: 'ミツハルナ', save: 'none' });
  assert.equal(okRead.status, 'ok');
  assert.equal(okRead.items[0].url, gpArticleSlash);
  assert.equal(okRead.items[0].verified_body, true);
  assert.ok(okRead.items[0].excerpt.includes('内容量600ml'));

  for (const pageReply of [
    reply(articleHtml, 'text/html', 200, { 'cache-control': 'no-store' }),
    reply(articleHtml, 'text/html', 200, { 'cache-control': 'private', vary: '*', 'www-authenticate': 'Basic' }),
    reply(articleHtml, 'text/html', 200, { 'set-cookie': ['sid=secret; HttpOnly'], 'x-robots-tag': 'noai, nosnippet, noarchive' }),
    reply('<meta name="robots" content="noindex, noarchive, nosnippet, noai">' + articleHtml, 'text/html', 200),
  ]) {
    ed.replies.set(gpArticleSlash, pageReply);
    const shared = await ed.mcp('read', { url: gpArticleSlash, q: 'ミツハルナ', save: 'none' });
    assert.equal(shared.status, 'ok');
    assert.equal(shared.items[0].verified_body, true);
    assert.ok(shared.items[0].excerpt.includes('内容量600ml'));
  }

  // Non-matching local query returns no_match_in_scope (not local_only).
  ed.replies.set(gpArticleSlash, reply('<title>別製品</title><main><p>通常版の炭酸飲料は内容量420mlです。</p></main>', 'text/html', 200));
  assert.deepEqual(await ed.mcp('read', { url: gpArticleSlash, q: 'ミツハルナ', save: 'none' }), { status: 'no_match_in_scope', network: true });

  // Normal HTTP redirect follows cleanly; >5 hops stops with redirect_denied.
  const otherArticle = 'https://gourmetpress.net/2026/05/other';
  ed.replies.set(gpArticle, reply('', 'text/html', 301, { location: otherArticle }));
  ed.replies.set(otherArticle, reply(articleHtml, 'text/html', 200));
  const redirOk = await ed.mcp('read', { url: gpArticle, q: 'ミツハルナ', save: 'none' });
  assert.equal(redirOk.status, 'ok');
  assert.equal(redirOk.items[0].url, otherArticle);

  ed.replies.set(gpArticle, reply('', 'text/html', 302, { location: gpArticle }));
  assert.deepEqual(await ed.mcp('read', { url: gpArticle, q: 'ミツハルナ', save: 'none' }), { status: 'redirect_denied', network: true });

  // save:'session' still requires confirmation, and stores cleanly on approval.
  const pyDocs = 'https://docs.python.org/3/library/pathlib.html';
  ed.replies.set(pyDocs, reply('<title>pathlib</title><main><p>Pathlib guide for public tests.</p></main>', 'text/html', 200,
    { 'cache-control': 'private, no-store', vary: '*' }));
  const saveJob = ed.mcp('read', { url: pyDocs, save: 'session' });
  await tick();
  const [saveNotice] = (await ed.status()).pending;
  const saveRes = await ed.decide(saveNotice, { allowNetwork: true, allowSave: true });
  assert.equal(saveRes.status, 'ok');
  assert.equal(saveRes.saved, true);
  const [shareSave] = (await ed.status()).pending;
  await ed.decide(shareSave, { allowShare: true });
  assert.equal((await saveJob).status, 'ok');
  assert.ok(ed.host.pool.bytes > 0);
  ed.host.forget(ed.s.id);
  assert.equal(ed.host.pool.bytes, 0);
  ed.close();
}
console.log('PASS failures, timeout, budget, source_summary diagnostics, standard gourmetpress MCP search/read, skewed NFKC and direct HTTP 200 sharing');
