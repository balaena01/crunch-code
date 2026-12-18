// Offline general web search. The dedicated UI job uses the same synthetic transport.
import assert from 'node:assert/strict';
import { searchHost, forModel } from '../server/search/host.js';
import { SiteQueue, resolveTarget } from '../server/search/transport.js';
import { pageUrl } from '../server/search/policy.js';
import { tokensOf } from '../server/search/local.js';
import { discover } from '../server/search/catalog.js';
import { defaultWebProvider, FREESERP, planWeb } from '../server/search/web.js';
import { websiteLookup } from '../server/search/website-index.js';
import locale from '../web/js/locales/extensions.js';
import './search-html-test.mjs';
import './search-meta-test.mjs';
import './search-public-pages-test.mjs';
import './search-spelling-test.mjs';

const ja = 'メガノープ', en = 'Cobalt Harbor';
const candidate = 'https://studio.example.org/';
const custom = { provider: 'searxng', origin: 'https://search.example.org', engine: 'own_index', permitted: true };
const reply = (body, type = 'application/json', status = 200, headers = {}) =>
  ({ status, raw: Buffer.from(body), headers: { 'content-type': type, ...headers } });
const json = (data) => reply(JSON.stringify(data));
const results = [
  { URL: 'https://fans.example.org/', Title: ja + ' 非公式', Snippet: 'hidden-snippet' },
  { URL: candidate, Title: ja + ' 公式サイト', Description: 'hidden-description' },
  { URL: candidate + '#part', Title: 'duplicate' },
  { URL: 'file:///etc/passwd', Title: 'file-scheme' },
  { URL: 'javascript:alert(1)', Title: 'js-scheme' },
  { URL: 'data:text/html,<h1>x</h1>', Title: 'data-scheme' },
  { URL: 'ftp://example.org/file', Title: 'ftp-scheme' },
  { URL: 'mailto:user@example.org', Title: 'mailto-scheme' },
  { URL: 'not a url', Title: 'invalid' },
];
const ownResults = { results: [
  { url: candidate, title: en + ' | Official site', content: 'hidden-body', engine: custom.engine, engines: [custom.engine] },
] };
const index = { name: custom.engine, enabled: true };
const globalIndex = FREESERP;
const builtinMeta = defaultWebProvider();
const sourceCount = builtinMeta.sources.length;
const apiCalls = (list) => list.filter(c => c.type === 'api');
const activeCount = (q, extra = {}) => planWeb({ args: { q, ...extra } }, builtinMeta).urls.length;
const globalResults = {
  ok: true, index: 'web', results: results.map(({ URL, Title }) => ({
    url: URL, title: Title, snippet: URL === candidate ? 'Public search excerpt.' : '<b>hidden-snippet</b>',
    site: { summary: 'hidden-summary' }, ai_summary: 'hidden-ai-summary',
    source: { index: 'FreeSerp Global' },
  })),
};

function setup() {
  let now = Date.now();
  const time = () => now;
  const queue = new SiteQueue(time, async (ms) => { now += ms; });
  const s = { id: 'session', workspace: 'fixture', permission: 'ask' };
  const gm = { id: 'gm', workspace: 'fixture', permission: 'full', kind: 'gm' };
  const store = { settings: {}, sessions: new Map([[s.id, s], [gm.id, gm]]) };
  const calls = [];
  const routes = new Map([
    [globalIndex.endpoint, json(globalResults)],
    ['https://api.wikimedia.org/core/v1/wikipedia/ja/search/page', json({ pages: [] })],
    ['https://api.wikimedia.org/core/v1/wikipedia/en/search/page', json({ pages: [] })],
    ['https://hn.algolia.com/api/v1/search', json({ hits: [] })],
    ['https://wiby.me/json/', json([])],
    ['https://gourmetpress.net/robots.txt', reply('User-agent: *\nAllow: /', 'text/plain')],
    ['https://gourmetpress.net/wp-json/wp/v2/search', json([])],
    [candidate + 'robots.txt', reply('User-agent: *\nAllow: /', 'text/plain')],
    [candidate, reply('<main><h1>Studio</h1><p>Fixture text for the approved page.</p></main>', 'text/html')],
  ]);
  const transport = async (url, options) => {
    calls.push({ url, at: time(), type: options.type, validators: options.validators });
    const route = routes.get(url.origin + url.pathname);
    if (!route) throw new Error('No synthetic response: ' + url.href);
    return typeof route === 'function' ? route(options, url) : route;
  };
  const host = searchHost(store);
  Object.assign(host.resources, { now: time, queue, transport });
  host.now = time;
  const page = (body, session = s) => host.page(session, body);
  const actors = new WeakMap();
  const actorFor = (session) => {
    const state = host.state(session);
    let entry = actors.get(session);
    if (!entry || state.turn !== entry.actor || entry.ac.signal.aborted) {
      const ac = new AbortController();
      const actor = { kind: 'fixture', signal: ac.signal, mode: () => session.permission, over: () => false, dispose: () => ac.abort() };
      state.turn = actor;
      entry = { actor, ac };
      actors.set(session, entry);
    }
    return entry;
  };
  const callTool = async (tool, args, session = s) => {
    const state = host.state(session);
    const before = new Set(state.pending.keys());
    const { actor, ac } = actorFor(session);
    const job = host.model(state, actor, tool, args, ac.signal);
    const added = [...state.pending.values()].find((p) => !before.has(p.notice.ticket));
    if (added) return { status: 'confirmation_required', notice: added.notice, network: false, sent_query: false, job };
    return job;
  };
  const find = (q = ja, extra, session) => callTool('search', { source: 'web', q, ...extra }, session);
  const decide = async (notice, allowNetwork = true, session = s) => {
    const out = await page({ action: 'decide', ticket: notice.ticket, allowNetwork }, session);
    if (host.sessions.has(session.id)) {
      for (const p of [...host.state(session).pending.values()]) {
        if (p.notice.share) await page({ action: 'decide', ticket: p.notice.ticket, allowShare: false }, session);
      }
    }
    return out;
  };
  const status = (session) => page({ action: 'status' }, session);
  const setAll = (resp) => { for (const src of builtinMeta.sources) routes.set(src.endpoint, resp); };
  return { host, store, s, gm, calls, routes, page, callTool, find, decide, status, setAll, advance(ms) { now += ms; } };
}

// Exercise the host with the same actor kinds as the adapters, using only synthetic responses.
function actorFixture(kind, permission, turnMode = permission) {
  const fixture = setup();
  const { host, gm, s, store, calls, routes, setAll } = fixture;
  const session = kind === 'gm' ? gm : s;
  session.permission = permission;
  const state = host.state(session), ac = new AbortController();
  const actor = { kind, mode: () => turnMode, signal: ac.signal, over: () => false, dispose: () => ac.abort() };
  state.turn = actor;
  const model = (tool, args) => host.model(state, actor, tool, args, ac.signal);
  const deliver = (result) => host.delivery(state, actor, result);
  const status = () => fixture.status(session);
  const page = (body) => fixture.page(body, session);
  const decide = (notice, allow = true) => host.page(session, { action: 'decide', ticket: notice.ticket, allowNetwork: allow });
  async function direct(tool, args) {
    const answer = model(tool, args);
    // Check for unexpected approval cards before waiting on a response that would need a human.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((await status()).pending.length, 0, [kind, turnMode, tool, 'unexpected confirmation'].join(' '));
    const result = await answer;
    assert.equal((await status()).pending.length, 0);
    return deliver(result);
  }
  return { session, store, calls, routes, setAll, model, deliver, direct, status, page, decide, advance: fixture.advance,
    find: (q, extra) => fixture.find(q, extra, session),
    close: () => host.forget(session.id) };
}

{
  const { calls, find, page, decide, routes, status, s } = setup();
  assert.deepEqual(defaultWebProvider(), builtinMeta);
  const first = await find();
  assert.equal(first.status, 'confirmation_required');
  assert.deepEqual(first.notice.web, builtinMeta);
  assert.equal(first.notice.urls.length, sourceCount);
  assert.equal(first.notice.query, ja);
  assert.equal(calls.length, 0);
  assert.equal((await decide(first.notice, false)).status, 'query_not_sent');
  const next = (await find()).notice;
  assert.equal(calls.length, 0);
  const web = await decide(next);
  assert.equal(apiCalls(calls).length, sourceCount);
  assert.deepEqual(next.urls.slice().sort(), apiCalls(calls).map(c => c.url.href).sort());
  const fsCall = calls.find(c => c.url.origin + c.url.pathname === globalIndex.endpoint);
  assert.deepEqual([...fsCall.url.searchParams], [['q', ja], ['index', 'web'], ['size', '20']]);
  assert.equal(web.status, 'ok');
  assert.equal(web.items[0].url, candidate);
  assert.equal(web.items[0].excerpt, 'Public search excerpt.');
  assert.ok(web.items[0].homepage_hint);
  assert.equal(web.items.length, 2);
  assert.ok(web.items.every(i => i.via === 'freeserp' && i.source === globalIndex.endpoint && !i.verified_body));
  assert.doesNotMatch(JSON.stringify(web), /hidden-|never-loaded|private\.local|loopback|internal/);
  assert.doesNotMatch(JSON.stringify((await status()).audit), /メガノープ|studio\.example|api\.php/);
  routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [
    { url: 'https://fans.example.org/', title: '星空の会 非公式ホームページ' },
    { url: candidate, title: '星空の会 公式ホームページ' },
  ] }));
  const hints = await decide((await find('星空の会 公式ホームページ')).notice);
  assert.deepEqual(hints.items.map(item => [item.homepage_hint, item.verified_body]), [[true, false], [false, false]]);
  routes.set(globalIndex.endpoint, json({ ...globalResults, results: ownResults.results }));
  for (const [q, lang] of [['星空の観察方法は？', 'ja'], ['気温・湿度の測り方', 'ja'], [en, 'en']]) {
    const before = calls.length;
    const notice = (await find(q, { lang: 'en', limit: 1 })).notice;
    assert.equal(notice.query, q);
    assert.equal((await decide(notice)).status, 'ok');
    const batch = apiCalls(calls.slice(before));
    assert.deepEqual(notice.urls.slice().sort(), batch.map(c => c.url.href).sort());
    const { url } = batch.find(c => c.url.origin + c.url.pathname === globalIndex.endpoint);
    assert.deepEqual([...url.searchParams], [['q', q], ['index', 'web'], ['lang', lang], ['size', '1']]);
  }
  for (const q of ['', '   ', 'a\u0000b', 'a\nb']) {
    assert.equal((await find(q)).status, 'invalid_input');
  }
  assert.equal((await page({ action: 'webProvider', provider: 'off' })).status, 'invalid_input');
  assert.equal((await page({ action: 'tools', enabled: false })).status, 'invalid_input');
  assert.equal((await page({ action: 'invoke', tool: 'search', args: { source: 'web', q: ja } })).status, 'invalid_input');
  s.permission = 'read';
  assert.equal((await find()).status, 'read_mode_denied');
  assert.equal((await find(ja, { source: 'docs' })).status, 'no_match_in_scope');
  const expectedApiTotal = activeCount(ja) + activeCount('星空の会 公式ホームページ') +
    activeCount('星空の観察方法は？', { lang: 'en' }) + activeCount('気温・湿度の測り方', { lang: 'en' }) + activeCount(en, { lang: 'en' });
  assert.equal(apiCalls(calls).length, expectedApiTotal);
  console.log('PASS built-in web, exact Japanese and English previews, rejection, READ and no automatic fetch');
}

{
  const { calls, find, decide, routes, status } = setup();
  const search = async (snippet, extra = {}, headers = {}) => {
    const row = { url: candidate, title: ja + ' Public candidate', snippet, content: 'hidden-content',
      site: { summary: 'hidden-summary' }, ai_summary: 'hidden-ai', ...extra };
    routes.set(globalIndex.endpoint, reply(JSON.stringify({ ok: true, index: 'web', results: [row] }), 'application/json', 200, headers));
    const web = await decide((await find()).notice);
    assert.equal(web.status, 'ok');
    assert.equal(web.items[0].verified_body, false);
    assert.equal(web.items[0].url, candidate);
    assert.doesNotMatch(JSON.stringify(web), /hidden-/);
    assert.deepEqual(forModel(web), { status: 'local_only', network: true });
    return web.items[0];
  };
  const text = '公開情報の概要です。'.repeat(20);
  assert.equal((await search(text)).excerpt, text);
  assert.equal((await search('  A   public result.  ')).excerpt, 'A public result.');
  const complete = 'あ'.repeat(138) + '。';
  assert.equal((await search(complete + '🌙')).excerpt, complete + '🌙');
  for (const invalid of [undefined, null, {}, ' ', '<b>highlight</b>', '&lt;markup&gt;',
    'x\u0000y', 'x\u202ey', 'x\u200dy', 'x\ny', 'x\ty', text + ' <tag>', text + '\u2066', 'a'.repeat(4097)]) {
    assert.ok(!Object.hasOwn(await search(invalid), 'excerpt'));
  }
  for (const headers of [{ 'x-robots-tag': 'noai' }, { 'x-robots-tag': 'nosnippet' }, { 'cache-control': 'no-store' }]) {
    assert.equal((await search(text, {}, headers)).excerpt, text);
  }
  assert.ok(calls.every(c => c.type === 'api'));
  assert.doesNotMatch(JSON.stringify(await status()), /公開情報|public result|hidden-/);
  console.log('PASS short unverified snippets, full-value screening, restricted previews and no page or AI delivery');
}

// Compare the original positions of candidates that reach the simulated AI.
async function ranked(q, records, { blocked = true, limit = 10, reviewCount, reviewOrder, weak = false } = {}) {
  const { routes, calls, direct, model, deliver, status, decide, page, close } = actorFixture('builtin', reviewCount ? 'ask' : 'edit');
  const rows = records.map((record, i) => {
    const base = typeof record === 'string' ? { title: record } : { ...record };
    if (blocked) delete base.snippet;
    return { url: candidate + 'result-' + (i + 1), ...base };
  });
  routes.set(globalIndex.endpoint, reply(JSON.stringify({ ok: true, index: 'web', query: q, results: rows }), 'application/json', 200));
  try {
    const args = { source: 'web', q, limit };
    let result;
    if (reviewCount) {
      const answer = model('search', args);
      const [request] = (await status()).pending;
      assert.equal(request.query, q);
      assert.equal(calls.length, 0);
      const screen = await decide(request);
      assert.equal(screen.metaStats.find(s => s.provider === 'freeserp').received, rows.length);
      assert.equal(screen.items.length, weak ? 0 : reviewOrder.length);
      assert.ok(screen.items.every(item => !item.verified_body && (!blocked || !item.excerpt)));
      const [review] = (await status()).pending;
      if (weak) {
        assert.equal(screen.status, 'no_match_in_scope');
        assert.equal(review, undefined);
      } else {
        assert.ok(review.share);
        assert.deepEqual(review.items.map(item => item.url), reviewOrder.map(i => rows[i - 1].url));
        assert.deepEqual(screen.items.map(item => item.url), reviewOrder.map(i => rows[i - 1].url));
        await page({ action: 'decide', ticket: review.ticket, allowShare: true });
      }
      result = deliver(await answer);
      assert.deepEqual(result.items, review?.items);
    } else result = await direct('search', args);
    assert.equal(apiCalls(calls).length, activeCount(q, args));
    const fsCall = calls.find(c => c.url.origin + c.url.pathname === globalIndex.endpoint);
    assert.equal(fsCall.url.searchParams.get('q'), q);
    assert.equal(fsCall.url.searchParams.get('size'), String(limit));
    assert.equal(result.status, rows.length && !weak ? 'ok' : 'no_match_in_scope');
    const items = result.items || [];
    assert.ok(items.length <= limit);
    assert.ok(items.every(item => item.verified_body === false && (!blocked || !Object.hasOwn(item, 'excerpt'))));
    const order = items.map(item => rows.findIndex(row => new URL(row.url).href === item.url) + 1);
    assert.ok(order.every(Boolean));
    return order;
  } finally { close(); }
}

{
  const q = '星空観察祭', probe = websiteLookup(q);
  assert.ok(probe.requiresConfirmation);
  assert.equal(probe.endpoint, 'https://query-next.wikidata.org/sparql');
  const url = new URL(probe.url);
  assert.equal(url.origin + url.pathname, probe.endpoint);
  assert.equal(url.searchParams.get('query').split(q).length, 2);
  assert.match(url.searchParams.get('query'), /"@ja .*rdfs:label .*p:P856 .*BestRank .*pq:P582/);
  assert.match(new URL(websiteLookup('Sky Light').url).searchParams.get('query'), /"@en /);
  const binding = {
    label: { type: 'literal', value: q, 'xml:lang': 'ja' },
    item: { type: 'uri', value: 'http://www.wikidata.org/entity/Q731' },
    site: { type: 'uri', value: candidate }, description: 'not a page excerpt',
  };
  const decode = (...bindings) => probe.candidates({ results: { bindings } });
  const unsafe = ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.org/', 'data:text/html,hi']
    .map(value => ({ ...binding, site: { type: 'uri', value } }));
  assert.equal(decode().status, 'no_match_in_scope');
  assert.equal(decode(...unsafe).status, 'web_no_safe_results');
  assert.deepEqual(decode(...unsafe, binding, binding, { ...binding, label: { ...binding.label, value: '別名' } }).items,
    [{ name: q, url: candidate, source: 'https://www.wikidata.org/wiki/Q731', via: 'wikidata',
      homepage_hint: false, verified_body: false }]);
  assert.throws(() => probe.candidates({ error: 'failed', results: { bindings: [] } }), /invalid_document/);
  for (const text of ['host.local', '語" }', '語\\u0022', '語\n語']) assert.throws(() => websiteLookup(text));
  const { calls, direct, close } = actorFixture('builtin', 'edit');
  assert.equal((await direct('search', { q, source: 'website' })).status, 'invalid_input');
  assert.equal(calls.length, 0);
  close();
  console.log('PASS isolated exact-label discovery, public links only, no live provider or fallback');
}

// Measure exactly the model payload, including URL, title, JSON and unverified flag.
// ASK must approve the very same bounded values returned to an automatic caller.
async function previewFixture(records, { q = '星空', budget = 1500, headers = {}, ask = false, deny = false, robots, limit } = {}) {
  const run = actorFixture('builtin', ask ? 'ask' : 'edit');
  const results = records.map((row, i) => ({ url: candidate + 'item-' + i, ...row }));
  const args = { source: 'web', q, budget, ...(limit ? { limit } : {}) };
  run.routes.set(globalIndex.endpoint, reply(JSON.stringify({ ok: true, index: 'web', query: q, results, robots }),
    'application/json', 200, headers));
  try {
    let result, screen;
    if (ask) {
      const pending = run.model('search', args);
      const [notice] = (await run.status()).pending;
      assert.ok(notice && notice.query === q && !run.calls.length);
      screen = await run.decide(notice);
      const [review] = (await run.status()).pending;
      assert.ok(review?.share);
      await run.page({ action: 'decide', ticket: review.ticket, allowShare: !deny });
      result = run.deliver(await pending);
      if (deny) assert.ok(result.status === 'local_only' && !result.items);
      else assert.deepEqual(result.items, review.items);
    } else result = await run.direct('search', args);
    assert.equal(apiCalls(run.calls).length, activeCount(q, args));
    const fsCall = run.calls.find(c => c.url.origin + c.url.pathname === globalIndex.endpoint);
    assert.deepEqual(fsCall.url.searchParams.getAll('q'), [q]);
    const items = result.items || [];
    assert.ok(items.length <= (args.limit ?? 10) && items.every(item => item.verified_body === false));
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 24 * 1024);
    const output = JSON.stringify(result);
    assert.ok(tokensOf(output) <= budget);
    return { items, screen, result, bytes: Buffer.byteLength(output), estimate: tokensOf(output), calls: 1 };
  } finally { run.close(); }
}

{
  // The original Web payload is unchanged when the local rows are removed.
  const doc = name => {
    const hit = discover({ q: name, source: 'docs', limit: 10 }).items.find(r => r.lang === 'en' && r.name === name);
    return { title: hit.name, url: hit.url };
  };
  const trials = [
    ['Python 正規表現', [], ['re']], ['HTTP キャッシュ制御', [], ['Cache-Control']],
    ['Python pathlib', [], ['pathlib']], ['HTTP ETag', ['Age'], ['ETag']],
    ['HTTP 304', [], ['If-Modified-Since', 'If-None-Match']], ['Python json', ['json'], ['json']],
    ['ユメノトビラ発売日', [], []], ['Sky Meadow release', [], []], ['Python pathlibX', [], []],
    ['HTTP 305', [], []], ['Age', [], []], ['HTTP 502 retry', [], []],
  ];
  let before = 0, after = 0, added = 0, calls = 0, input = 0, output = 0;
  for (const [q, names, expected] of trials) {
    const rows = names.map(doc);
    const previous = rows.length ? { status: 'ok', network: true, untrusted: true,
      items: rows.map(row => ({ ...row, verified_body: false })) } : { status: 'no_match_in_scope', network: true };
    const run = await previewFixture(rows, { q });
    const extra = run.items.slice(names.length);
    assert.deepEqual(run.items.slice(0, names.length), previous.items || []);
    assert.equal(run.items.filter(item => expected.includes(item.title)).length, expected.length);
    assert.ok(extra.every(item => item.via === 'catalog' && item.requires_read && !item.excerpt &&
      expected.includes(item.title) && discover({ q, limit: 10 }).items.some(row => row.url === item.url && row.name === item.title)));
    assert.equal(new Set(run.items.map(item => item.url)).size, run.items.length);
    if (!extra.length) {
      const { source_summary, ...rest } = run.result;
      assert.deepEqual(rest, previous);
      assert.equal(source_summary?.length, activeCount(q));
    }
    before += Number(names.some(name => expected.includes(name)));
    after += Number(run.items.some(item => expected.includes(item.title)));
    added += extra.length;
    input += tokensOf(JSON.stringify(previous));
    output += run.estimate;
    calls += run.calls;
  }
  assert.deepEqual([before, after, added, calls], [1, 6, 6, 12]);
  console.log('METRICS catalog ' + JSON.stringify({ before, after, added, calls, input, output }));
  const q = 'Python pathlib', ask = { q, ask: true };
  const approved = await previewFixture([], ask);
  assert.equal(approved.screen.web_status, 'no_match_in_scope');
  assert.ok(approved.screen.items[0].sourceRights && approved.screen.items[0].via === 'catalog');
  assert.deepEqual(approved.items, (await previewFixture([], { q })).items);
  await previewFixture([], { ...ask, deny: true });
  const subject = await previewFixture([], { q: '正規表現' });
  assert.equal(subject.items[0].title, 're');
  for (const term of ['有効期限', 'Python ファイルシス', 'HTTP 30', 'Python json OR csv']) {
    assert.equal((await previewFixture([], { q: term })).items.length, 0);
  }
  const raw = { title: 'Guide' };
  const mixed = await previewFixture([raw], ask);
  assert.deepEqual(mixed.items.map(i => [i.title, !!i.excerpt]), [['Guide', false], ['pathlib', false]]);
  assert.equal((await previewFixture([raw], { q, limit: 1 })).items.length, 1);
  assert.equal((await previewFixture([], { q: 'HTTP 304', limit: 1 })).items.length, 1);
  const full = await previewFixture(Array(10).fill(raw), ask);
  assert.equal(full.screen.items.length, 10);
  assert.ok(full.items.length === 10 && !full.items.some(i => i.via === 'catalog'));
  for (const [url, status] of [['file:///etc/passwd', 'web_no_safe_results'], ['javascript:alert(1)', 'web_no_safe_results']]) {
    const blocked = await previewFixture([{ url, title: 'Guide' }], { q });
    assert.ok(blocked.result.status === status && !blocked.items.length);
  }
  for (const term of [ja, 'MEGA NOPE 発売日', 'HTTP 429 再試行']) {
    const empty = await previewFixture([], { q: term });
    assert.ok(!empty.items.length && empty.result.status === 'no_match_in_scope');
  }
  const run = actorFixture('gm', 'full');
  try {
    run.setAll(reply('', 'application/json', 403));
    const args = { source: 'web', q };
    assert.equal((await run.direct('search', args)).status, 'not_public');
    run.routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [] }));
    run.routes.set('https://api.wikimedia.org/core/v1/wikipedia/ja/search/page', json({ pages: [] }));
    run.routes.set('https://api.wikimedia.org/core/v1/wikipedia/en/search/page', json({ pages: [] }));
    run.routes.set('https://hn.algolia.com/api/v1/search', json({ hits: [] }));
    run.routes.set('https://wiby.me/json/', json([]));
    run.routes.set('https://gourmetpress.net/wp-json/wp/v2/search', json([]));
    assert.deepEqual((await run.direct('search', args)).items, approved.items);
    assert.equal(apiCalls(run.calls).length, 2 * activeCount(q));
    const ready = await run.model('search', args);
    run.session.permission = 'read';
    assert.equal(run.deliver(ready).status, 'read_mode_denied');
    assert.equal((await run.direct('search', args)).status, 'read_mode_denied');
    assert.equal(apiCalls(run.calls).length, 3 * activeCount(q));
  } finally { run.close(); }
  const askRun = actorFixture('mcp', 'ask');
  try {
    const args = { q, source: 'web' };
    askRun.routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [] }));
    const pending = askRun.model('search', args);
    await askRun.decide((await askRun.status()).pending[0]);
    const review = (await askRun.status()).pending[0];
    assert.deepEqual(review.items, approved.items);
    assert.equal((await askRun.page({ action: 'clear' })).status, 'invalid_input');
    askRun.close();
    assert.ok(['confirmation_expired', 'session_unavailable'].includes((await pending).status));
    assert.equal(apiCalls(askRun.calls).length, activeCount(q));
  } finally { askRun.close(); }
  for (const metadata of [{ total: 8 }, { partial: true }, { errors: ['unavailable'] }, { engine_fallback: true }]) {
    const session = actorFixture('builtin', 'edit');
    try {
      session.routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [], ...metadata }));
      const answer = await session.direct('search', { q, source: 'web' });
      assert.ok(answer.status !== 'ok' && !answer.items?.length);
      assert.equal(apiCalls(session.calls).length, activeCount(q));
    } finally { session.close(); }
  }
  console.log('PASS catalog supplements only sparse successful default responses, with consent, limits and no extra fetch');
}

{
  const intro = '会場の案内を掲載しています。'.repeat(8);
  const facts = ['入場は4月3日です。', '当日の受付はありません。', '対象は星空観察です。'];
  const long = facts.map((fact, i) => ({ title: '観察案内' + i, snippet: intro + fact }));
  const fixtures = {
    later: [{ title: '観察案内' }, { url: candidate + 'item-0', title: '観察案内', snippet: facts[0] }],
    repeated: [{ title: '観察案内', snippet: '観察案内' }, { title: '観察案内', snippet: facts[1] }],
    long, mixed: [{ ...long[0], snippet: facts[0] }, ...long.slice(1)],
    denied: [{ title: '観察案内' }, { url: candidate + 'item-0', snippet: facts[0], robots: 'nosnippet' },
      { url: candidate + 'item-0', snippet: facts[0] + ' private message' }],
    budget: long,
  };
  const metrics = {}, equal = {};
  for (const [key, records] of Object.entries(fixtures)) {
    const options = { budget: key === 'budget' ? 300 : 1500 };
    const { items, result, bytes, estimate, calls } = await previewFixture(records, options);
    const approved = await previewFixture(records, { ...options, ask: true });
    assert.deepEqual(approved.result, result);
    const sources = new Set(items.map(item => item.url));
    assert.equal(sources.size, items.length);
    assert.deepEqual([...sources], [...new Set(records.map((row, i) => row.url || candidate + 'item-' + i))]);
    const evidence = items.filter(item => facts.some(fact => item.excerpt?.includes(fact))).length;
    metrics[key] = [sources.size, evidence, bytes, estimate, calls];
    if (key === 'long' || key === 'mixed') {
      // All three synthetic inputs are public. Compare a fixed 80-character
      // split without sending another request or exposing any real content.
      const split = items.map((item, i) => ({ ...item, excerpt: Array.from(records[i].snippet).slice(0, 80).join('') }));
      const sample = JSON.stringify({ ...result, items: split });
      equal[key] = [split.filter((item, i) => item.excerpt.includes(facts[i])).length, Buffer.byteLength(sample), tokensOf(sample)];
      assert.ok(approved.screen.items.every((row, i) => row.excerpt === records[i].snippet));
      assert.ok(items.every((item, i) => records[i].snippet.includes(item.excerpt) && item.excerpt.endsWith(facts[i])));
    }
    if (key === 'repeated') {
      assert.ok(!items[0].excerpt && approved.screen.items[0].excerpt === records[0].title);
      assert.equal(items[1].excerpt, facts[1]);
    }
  }
  assert.deepEqual(Object.values(metrics).map(row => row.slice(0, 2)), [[1, 1], [2, 1], [3, 3], [3, 3], [1, 1], [3, 3]]);
  assert.deepEqual([equal.long[0], equal.mixed[0]], [0, 1]);
  assert.ok(metrics.long[3] < equal.long[2]);
  console.log('METRICS ' + JSON.stringify({ metrics, equal }));
  console.log('PASS one request, ASK and EDIT parity, distinct sources and bounded model payloads');
}

{
  const url = candidate + 'report', title = '観察資料', snippet = '受付は四月です。';
  const first = { url, title }, later = { ...first, snippet };
  const { items } = await previewFixture([first, { title }, later, { ...later, snippet: '別の記載です。' }]);
  assert.deepEqual(items[0], { url, title, excerpt: snippet, verified_body: false });
  assert.equal(items.length, 2);
  assert.equal(items[1].title, title);
  const filled = await previewFixture([{ url, snippet }, later]);
  assert.deepEqual(filled.items, items.slice(0, 1));
  await previewFixture([first, later], { ask: true, deny: true });
  const variants = [url + '/', url + '/next', url.replace('studio.', 'www.studio.')];
  const rejected = ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://studio.example.org/report'];
  const links = await previewFixture([first, ...[...variants, ...rejected].map(link => ({ ...later, url: link }))], { ask: true });
  assert.deepEqual(links.screen.items.map(row => row.url), [url, ...variants]);
  assert.deepEqual(links.items.map(item => item.url), [url, ...variants]);
  assert.ok(!links.items[0].excerpt && !links.screen.items[0].excerpt);
  const unrelated = { ...later, title: '別の発表' };
  const allowedRules = [{ ...later, robots: 'nosnippet' }, { ...later, source: { robots: 'noai' } }];
  for (const row of allowedRules) {
    const view = await previewFixture([first, row], { ask: true });
    assert.equal(view.items[0].excerpt, snippet);
  }
  for (const rules of [{ robots: 'nosnippet' }, { headers: { 'x-robots-tag': 'nosnippet' } },
    { headers: { 'cache-control': 'no-store' } }]) {
    assert.equal((await previewFixture([first, later], rules)).items[0].excerpt, snippet);
  }
  const tail = 'あ'.repeat(140);
  for (const row of [unrelated, { ...later, snippet: tail + ' <markup>' }]) {
    assert.ok(!(await previewFixture([first, row])).items[0].excerpt);
  }
  const guarded = await previewFixture([{ url, snippet: '別の記載です。' }, later]);
  assert.equal(guarded.items[0].title, new URL(url).hostname);
  assert.equal(guarded.items[0].excerpt, '別の記載です。');
  const heading = '案'.repeat(100);
  for (const suffix of ['', '別版']) {
    const clipped = await previewFixture([{ url, title: heading }, { ...later, title: heading + suffix }]);
    assert.equal(clipped.items[0].excerpt, suffix ? undefined : snippet);
  }
  assert.ok(!(await previewFixture([{ ...first, snippet: '<markup>' }, later])).items[0].excerpt);
  const query = 'ユラホシナ';
  const base = [{ title: '資料' }, { title: '一覧' }, { title: '催し' }, first];
  const find = entry => discovery(query, [...base, { ...later, ...entry }], { blocked: false });
  assert.equal((await find({ snippet: '案内。' + query }))[0], 4);
  for (const prefix of [tail, 'a '.repeat(25)]) assert.deepEqual(await find({ snippet: prefix + query }), [4]);
  assert.deepEqual(await find({ snippet: query, title: '別の発表' }), []);
  console.log('PASS exact source enrichment, title conflict guards, non-HTTP scheme filtering, and direct HTTP 200 sharing');
}

{
  const suffix = '観察は2026年4月3日には実施しません。';
  const records = ['🌙', '👍🏽', 'か\u3099'].map((mark, i) => ({
    title: '夜空' + i, snippet: '天体の案内です。'.repeat(12) + mark + suffix,
  }));
  const { items } = await previewFixture(records, { q: '観察', ask: true });
  assert.ok(items.every((item, i) => records[i].snippet.endsWith(item.excerpt) && item.excerpt.endsWith(suffix)));
  const complete = '空'.repeat(137) + '。';
  const joined = await previewFixture([{ title: '観察', snippet: complete + '👍🏽' }], { ask: true });
  assert.equal(joined.items[0].excerpt, complete + '👍🏽');
  const fact = '受付は終了しました。';
  const unchanged = await previewFixture([{ title: '受付は終了', snippet: fact }]);
  assert.equal(unchanged.items[0].excerpt, fact);
  const indivisible = '観察'.repeat(65) + 'は中止です。';
  const dense = await previewFixture(records.map(({ title }) => ({ title, snippet: indivisible })));
  assert.equal(dense.items.length, 3);
  assert.deepEqual(dense.items.flatMap(item => item.excerpt || []), Array(3).fill(indivisible));
  const q = 'ソラヒカリ';
  const end = 'この資料の対象は' + q;
  const leads = [{ title: q + ' 一覧', snippet: q + 'の案内'.repeat(40) },
    { title: q + ' 資料', snippet: q + 'の紹介'.repeat(40) },
    { title: '補足', snippet: '観察資料です。'.repeat(15) + end }];
  const last = await previewFixture(leads, { q, ask: true });
  assert.equal(last.items.length, 3);
  assert.ok(last.items[2].excerpt.endsWith(end));
  assert.equal(last.screen.items[2].excerpt, leads[2].snippet);
  const marked = '展示情報です。'.repeat(18) + '# 4月の開催日です。';
  const edge = await previewFixture(records.map(({ title }) => ({ title, snippet: marked })));
  assert.ok(edge.items.some(item => item.excerpt));
  assert.ok(edge.items.every(item => !item.excerpt || marked.includes(item.excerpt)));
  const rule = '会場内の撮影は可能です。ただし夜間の撮影はできません。';
  const qualified = await previewFixture(records.map(({ title }) => ({
    title, snippet: '案内を掲載しています。'.repeat(9) + rule,
  })));
  assert.ok(qualified.items.every(item => item.excerpt?.endsWith(rule)));
  console.log('PASS contiguous whole passages, protected dates and negation, grapheme boundaries and uncut sentences');
}

{
  const long = ['春'.repeat(133) + '本日開催しますとは限りません。', '夏'.repeat(135) + '入場料は1200円です。'];
  const counts = [];
  for (const snippet of long) {
    const view = await previewFixture([{ title: '開催案内', snippet }], { ask: true });
    counts.push(view.items[0].excerpt?.length || 0);
  }
  const unrelated = ['本日の最新情報', '地域ニュース 速報', '天気予報 2026年5月 更新'];
  counts.push((await discovery('HTTP 503', ['HTTP フォーム 全503件'])).length,
    (await discovery('朝市 最新情報', [...unrelated.slice(0, 2), '朝市 開催日程'])).length,
    (await discovery('朝市 最新情報', unrelated)).length);
  assert.deepEqual(counts, [...long.map(text => text.length), 0, 1, 0]);
  const lead = '案内を確認できます。';
  for (const [snippet, expected] of [
    [lead + '参加条件'.repeat(31) + 'の対象外です。', lead + '参加条件'.repeat(31) + 'の対象外です。'],
    ['The event is open to ' + 'all visitors '.repeat(12) + 'except on Sundays.', 'The event is open to ' + 'all visitors '.repeat(12) + 'except on Sundays.'],
    ['入場料は1200円です。', '入場料は1200円です。'],
    ['必ず開催するとは限りません。', '必ず開催するとは限りません。'],
    [lead + '案'.repeat(150) + ' <markup>', undefined],
  ]) {
    const records = [{ title: '案内', snippet }];
    const approved = await previewFixture(records, { ask: true });
    assert.equal(approved.items[0].excerpt, expected);
    assert.deepEqual((await previewFixture(records)).items, approved.items);
  }
  assert.deepEqual(await discovery('SMTP 421', ['SMTP 統計 421件', 'SMTP 421件', 'SMTP: 421', '421 SMTP']), [3, 4]);
  assert.deepEqual(await discovery('HTTP 503', ['HTTP 5030', 'HTTP 500', 'HTTP 503 Service Unavailable']), [3]);
  const titleLeads = [{ title: '本日のニュース' }, { title: '速報' }, { title: '夜市の予定' }];
  const options = { q: '夜市 最新情報', ask: true };
  const filtered = await previewFixture(titleLeads, options);
  assert.equal(filtered.screen.items.length, 1);
  assert.deepEqual(filtered.items.map(item => item.title), ['夜市の予定']);
  const leads = [{ title: '本日のニュース', snippet: '夜市の出店案内' }, { title: '速報' }, { title: '夜市の予定' }];
  assert.deepEqual(await discovery(options.q, leads, { blocked: false }), [3, 1]);
  assert.deepEqual(await discovery('festival latest news', ['Latest news', 'Weather today', 'Festival dates']), [3]);
  assert.deepEqual(await discovery('市場 2025年 最新情報', ['2025年 最新情報', '市場 2025年の案内']), [2]);
  console.log('PASS bounded sentences, paired status codes and topical news only');
}

{
  const hours = '受付は午後三時です。';
  const long = '前置き'.repeat(52) + '。';
  const open = 'The main entrance is open to all visitors with an admission pass from the main counter on the ground floor today.';
  const cases = [
    ['風'.repeat(129) + '本日開催します。ただし本日は中止です。', 'ただし本日は中止です。'],
    [open + ' However, the venue is closed.', 'However, the venue is closed.'],
    [open + ' The venue is closed today.', open + ' The venue is closed today.'],
    ['海'.repeat(128) + '通常営業です。本日は臨時休業です。', '本日は臨時休業です。'],
    [long + hours, hours],
    [long + 'ただし受付は午後三時です。', 'ただし受付は午後三時です。'],
    ['前置き。'.repeat(40) + hours, hours],
    ['<markup>' + long + hours, undefined],
  ];
  const ok = [];
  for (const [snippet, expected] of cases) {
    const records = [{ title: '案内', snippet }];
    const view = await previewFixture(records, { ask: true });
    assert.deepEqual((await previewFixture(records)).items, view.items);
    const quote = view.items[0].excerpt;
    ok.push(expected ? quote?.endsWith(expected) && snippet.includes(quote) : !quote);
  }
  const titles = ['HTTP/1.1 503 Service Unavailable', 'HTTP: 503', '503 Service Unavailable - HTTP', 'HTTP（503）'];
  const counts = [];
  for (const title of titles) counts.push((await discovery('HTTP 503', [title])).length);
  const paired = 'The venue opens today. The venue is closed this afternoon.';
  const rows = Array.from({ length: 3 }, (_, i) => ({ title: '案内' + i, snippet: '前置き。'.repeat(19) + paired }));
  const shared = await previewFixture(rows, { ask: true });
  assert.equal(shared.items.length, 3);
  assert.ok(shared.items.every(item => item.excerpt?.endsWith(paired)));
  const options = { q: 'HTTP 503', ask: true };
  for (const snippet of titles) {
    const lead = await previewFixture([{ title: '技術資料', snippet }], options);
    assert.ok(lead.items.length === 1 && lead.items[0].excerpt === snippet);
  }
  for (const snippet of ['HTTP://503', 'HTTP/1.1 503 <markup>']) {
    assert.deepEqual(await discovery(options.q, [{ title: '資料', snippet }], { blocked: false }), []);
  }
  assert.deepEqual(await discovery(options.q, [{ title: '資料', snippet: titles[0] }]), []);
  assert.deepEqual(await discovery('HTTP 404', ['HTTP/2 404 Not Found', '404 Not Found — HTTP', 'HTTP/2404',
    'HTTP 4040', 'HTTP フォーム 全404件', 'HTTP 403', 'HTTP 404.2']), [1, 2]);
  const colon = await previewFixture([{ title: 'http: 404' }], { q: 'HTTP 404', ask: true });
  assert.equal(colon.items[0].title, 'http: 404');
  const invalid = ['HTTP: 503件', 'HTTP: 5030', 'HTTP: 403', 'HTTP: 503 <markup>',
    'http://example.org/503', 'HTTP: 503\u200b', 'HTTP: 503\n', 'HTTP: 50', 'HTTPS: 503'];
  for (const value of invalid) {
    const rows = [{ title: value }, { title: '資料', snippet: value }];
    assert.deepEqual(await discovery(options.q, rows, { blocked: false }), []);
  }
  await previewFixture([{ title: 'HTTP: 503' }], { ...options, deny: true });
  assert.deepEqual({ ok, counts }, { ok: cases.map(() => true), counts: titles.map(() => 1) });
  console.log('PASS whole qualifications, independent later sentences and status formats');
}

// Each fixture models one provider response, including its language and page size.
// Compare positions in the original index, not positions after client-side filtering.
async function discovery(q, records, { blocked = true, args = {}, readAt, within, expectedParams } = {}) {
  const { routes, calls, direct, close } = actorFixture('builtin', 'edit');
  const rows = records.map((row, i) => {
    const base = typeof row === 'string' ? { title: row } : { ...row };
    if (blocked) delete base.snippet;
    return { url: candidate + 'news-' + (i + 1), ...base };
  });
  routes.set(globalIndex.endpoint, (_opts, reqUrl) => {
    const params = reqUrl.searchParams;
    const results = rows.filter(row => !params.has('lang') || !row.lang || row.lang === params.get('lang'))
      .slice(0, Number(params.get('size')));
    return reply(JSON.stringify({ ok: true, index: 'web', query: q, results }), 'application/json', 200);
  });
  try {
    const result = await direct('search', { source: 'web', q, ...args });
    assert.equal(apiCalls(calls).length, activeCount(q, args));
    const url = calls.find(c => c.url.origin + c.url.pathname === globalIndex.endpoint).url;
    assert.deepEqual(url.searchParams.getAll('q'), [q]);
    if (expectedParams) assert.deepEqual([...url.searchParams], [['q', q], ['index', 'web'], ...expectedParams]);
    assert.ok(['ok', 'no_match_in_scope'].includes(result.status));
    const items = result.items || [];
    assert.ok(items.length <= (args.limit ?? 10) && items.every(item => item.verified_body === false && (!blocked || !item.excerpt)));
    const order = items.map(item => rows.findIndex(row => row.url === item.url) + 1);
    if (readAt) {
      const link = items[order.indexOf(readAt)];
      assert.ok(link);
      const body = '<main><p>' + '案内文です。'.repeat(80) + '</p><h2>概要</h2><p>公開日は四月です。</p></main>';
      routes.set(link.url, reply(body, 'text/html'));
      const beforeRead = calls.length;
      const read = await direct('read', { url: link.url, q: within });
      assert.equal(read.status, 'ok');
      assert.ok(read.items.some(item => item.url === link.url && item.verified_body && item.excerpt.includes('四月')));
      assert.deepEqual(calls.slice(beforeRead).map(c => c.url.href), [link.url]);
    }
    return order;
  } finally { close(); }
}

{
  // The transport suppresses every snippet. Only the public titles can identify the target.
  const old = ['入門', '辞書', '案内', '関連記事'];
  const year = new Date().getUTCFullYear();
  const news = ['星空観察の英訳', '星空観察 楽曲', '星空観察 辞典', '星空観察の由来', '最新情報',
    '星空観察 ' + (year - 4) + '年', '星空観察 音楽', '星空観察 ' + year + '年の予定', '星空観察とは', '星空観察 速報'];
  const codes = ['HTTP 503 再試行', 'HTTP 404 再試行', '再試行の仕組み', 'HTTP サーバー',
    '429番の地域情報', 'HTTP 4290', 'HTTP 429 Too Many Requests', '429 HTTP 再試行の手順'];
  const selected = {
    hyphen: (await discovery('春風 NARO LUNIA', [...old, '春風 NARO-LUNIA 発売案内']))[0] || 0,
    reverse: (await discovery('夜空工房 SORA-FELIO', [...old, '夜空工房 SORA FELIO 仕様']))[0] || 0,
    sound: (await discovery('ナレアコーン', [...old, 'ナレアコオン 発表']))[0] || 0,
    model: await discovery('RILO-72', ['RILO72X', 'RILO-720', 'RILO-72S', 'RILO72 仕様']),
    recent: (await discovery('星空観察 最新情報', news)).slice(0, 2).sort((a, b) => a - b),
    code: await discovery('HTTP 429 再試行', codes),
  };
  assert.deepEqual(selected, { hyphen: 5, reverse: 5, sound: 5, model: [4], recent: [8, 10], code: [8, 7] });
  assert.equal((await discovery('春風 FUWA LUMINA', [...old, '春風 ＦＵＷＡ‐ＬＵＭＩＮＡ の発売案内']))[0], 5);
  assert.equal((await discovery('ミレアトーン', [...old, 'ミレアトオン 発売案内']))[0], 5);
  assert.deepEqual(await discovery('春風 NARO LUNIA', ['春風 NARO-LUNIAX', '春風 NARO-LUNIA-Pro']), []);
  assert.deepEqual(await discovery('ナレアコーン', ['ナレアコウン', 'ナレアコオン2', 'ナレアコオンス']), []);
  assert.equal((await discovery('ナレアコーン', ['ナレアコオン', 'ナレアコーン']))[0], 2);
  assert.deepEqual(await discovery('コンピューター', ['コンピュータア']), []);
  assert.deepEqual(await discovery('春風祭 2026年4月3日', ['春風祭 2026-04-30', '春風祭 2026.04.03', '春風祭 2026年4月4日']), [2]);
  assert.deepEqual(await discovery('RILO-72', [{ title: 'RILO-720', snippet: 'RILO-72' },
    { title: '別の資料', snippet: 'RILO72 の使い方' }, 'RILO72 仕様'], { blocked: false }), [3, 2]);
  const models = await previewFixture(['RILO72X', 'RILO-720', 'RILO-72S', 'RILO72 仕様'].map(title => ({ title })),
    { q: 'RILO-72', ask: true });
  assert.equal(models.screen.items.length, 1);
  assert.deepEqual(models.items.map(item => item.url), [candidate + 'item-3']);
  assert.deepEqual(await discovery('SMTP 421 retry', ['SMTP 451 retry', 'SMTP 4219 retry', 'SMTP 421 status']), [3]);
  assert.deepEqual(await discovery('HTTP 429 再試行', ['HTTP 503 SMTP 429', 'HTTP Status Code 429',
    { title: 'HTTP 503 再試行', snippet: '429' }, '地域番号429', 'HTTP4290 再試行'], { blocked: false }), [2]);
  assert.equal((await discovery('夜空 最新情報', [
    { title: '夜空の英訳', snippet: year + '年の最新情報' }, '夜空 ' + (year - 5) + '年 速報', '夜空 更新',
  ]))[0], 3);
  console.log('PASS title-only compounds, conservative long vowels, exact identifiers, timely leads and technical codes');
}

{
  const trials = [
    ['QZ-950', 'QZ–950 仕様', true], ['QZ-950', 'ＱＺ−９５０ 発売案内', true],
    ['RILO-72', 'RILO–72 specifications', true], ['RILO-72', 'RILO-72 specifications', true],
    ...['QZ–9500', 'QZ–950S', 'QZ-950–Pro', 'QZ–950–2', 'QZ-950−1', 'QZ–951',
      'QZ–950 <markup>', 'QZ – 950'].map(title => ['QZ-950', title, false]),
  ];
  const counts = [0, 0];
  for (const [q, title, valid] of trials) {
    counts[valid ? 0 : 1] += (await discovery(q, [title], { expectedParams: [['size', '20']] })).length;
  }
  assert.deepEqual(counts, [4, 0]);
  const q = 'QZ-950', snippet = 'QZ–950 の比較';
  const conflicts = ['QZ–951', 'AQZ−950', 'ZX–950', 'QZ-950–Pro', 'PRE–QZ-950', 'QZ950–960'];
  assert.deepEqual(await discovery(q, conflicts.map(title => ({ title, snippet })), { blocked: false }), []);
  assert.deepEqual(await discovery(q, [{ title: '資料', snippet }]), []);
  const title = 'ＱＺ−９５０ 仕様';
  const review = await previewFixture([{ title: '資料', snippet }, { title: 'QZ–950S' },
    { title: 'QZ-950−1' }, { title }], { q, ask: true });
  assert.deepEqual(review.items.map(item => item.url), [candidate + 'item-3', candidate + 'item-0']);
  assert.equal(review.items[0].title, title);
  assert.equal(review.items[1].excerpt, snippet);
  assert.deepEqual(await discovery('QZ-950 仕様', ['QZ −950', 'QZ–950 仕様'], {
    expectedParams: [['lang', 'ja'], ['size', '20']],
  }), [2]);
  assert.deepEqual(await discovery('QZ9501', ['QZ–950–1', 'QZ–950-1', 'QZ–9501', 'QZ–950 1', 'QZ95 01']), [3]);
  assert.deepEqual(await discovery(q, ['QZ 950–960', 'QZ 950', 'QZ–950−2']), [2]);
  assert.deepEqual(await discovery('QZ-950-1', ['QZ–9501', 'QZ–950–1', 'QZ–950-1']), [3]);
  assert.deepEqual(await discovery('HTTP 503', ['HTTP–503', 'HTTP 503']), [2]);
  assert.deepEqual(await discovery('春風祭 2026年4月3日', ['春風祭 2026–04–03']), []);
  assert.deepEqual(await discovery(q, ['QZー950', 'QZ−950', 'QZ −950', 'QZ− 950']), [2]);
  assert.deepEqual(await discovery('ミレアトーン', ['ミレアト−ン']), []);
  console.log('PASS local model separators, distinct variants, permitted comparisons and unchanged request parameters');
}

{
  const q = 'iPhone Pixel 価格 比較';
  const options = { expectedParams: [['lang', 'ja'], ['size', '20']] };
  const pair = 'Pixel と iPhone の価格を比較';
  const invalid = ['Pixel iPhone 価格 比較', 'iPhone unrelated Pixel 価格 比較', 'Pixel と iPhoneX の価格を比較'];
  const single = await discovery(q, [pair], options);
  const mixed = await discovery(q, [...invalid, '価格 比較', pair], options);
  const wrong = await discovery(q, [invalid[1]], options);
  assert.deepEqual([single, mixed, wrong], [[1], [5], []]);
  const topic = 'NARO LUNIA 価格 比較';
  const valid = 'ＮＡＲＯとLuniaの価格比較';
  assert.deepEqual(await discovery(topic, [valid, 'LUNIA vs NARO 価格比較', 'LUNIA と NARO の取扱店']), [1, 2]);
  assert.deepEqual(await discovery('NARO LUNIA 価格', [valid]), []);
  assert.deepEqual(await discovery('NARO-LUNIA 価格 比較', [valid, 'NARO LUNIA の価格比較']), [2]);
  assert.deepEqual(await discovery('NARO LUNIA 価格比較', ['LUNIA NARO 価格比較', 'NARO 他 LUNIA 価格比較',
    'NARO-LUNIA 価格比較']), [3]);
  assert.deepEqual(await discovery(topic, [{ title: 'NARO と', snippet: 'LUNIA の価格比較' }], { blocked: false }), []);
  assert.deepEqual(await discovery(topic, [{ title: '資料', snippet: valid }]), []);
  assert.deepEqual(await discovery('NARO LUNIA QZ-950 価格 比較', [valid + ' QZ–950S']), []);
  console.log('PASS explicit product comparisons without crossing fields or admitting unrelated names');
}

{
  const q = 'MEGA NOPE 発売日';
  const options = { expectedParams: [['lang', 'ja'], ['size', '20']] };
  const other = ['MEGA unrelated NOPE 発売日', 'NOPE MEGA 発売日', 'MEGA 別製品 NOPE', '発売日'];
  const wrong = await discovery(q, [other[0]], options);
  const mixed = await discovery(q, [...other, 'Ｍｅｇａ‐Ｎｏｐｅ 新製品'], options);
  const alternate = await discovery('新作 NARO LUNIA 価格', ['NARO 他 LUNIA 価格', 'NaroLunia', 'NARO・LUNIA']);
  assert.deepEqual([wrong, mixed, alternate], [[], [5], [2, 3]]);
  const snippet = 'NARO LUNIA の発売案内';
  const records = [{ title: '資料', snippet }, { title: '概要', snippet: 'NARO and LUNIA 発売日' },
    { title: 'NARO', snippet: 'LUNIA 発売日' }];
  assert.deepEqual(await discovery('NARO LUNIA 発売日', records), []);
  assert.deepEqual(await discovery('NARO LUNIA 発売日', records, { blocked: false }), [1]);
  assert.deepEqual(await discovery('FUWA LUMINA 発売日', ['フワルミナ 発売日', 'FUWA LUMINA 発売日']), [2, 1]);
  assert.equal((await discovery('日本語 HTTP cache', ['解説', 'Cache for HTTP 日本語']))[0], 2);
  assert.equal((await discovery('旅行 train hotel', ['一覧', 'hotel and train 旅行']))[0], 2);
  assert.deepEqual(await discovery('QZ-950 発売日', ['QZ–950S 発売日', 'QZ–950']), [2]);
  assert.deepEqual(await discovery('NARO LUNIA QZ-950 発売日', [
    'NARO LUNIA QZ–950S', 'NARO or LUNIA QZ–950', 'NARO-LUNIA QZ–950',
  ]), [3]);
  assert.deepEqual(await discovery('NARO LUNIA 発売日 2026年4月3日', [
    'NARO LUNIA 2026-04-30', 'NARO vs LUNIA 2026-04-03', 'NARO LUNIA 2026-04-03',
  ]), [3]);
  console.log('PASS contiguous product names, permitted snippets and independent technical and topic terms');
}

{
  const various = ['別の案内', '関連一覧', '他の商品', '資料集'];
  const brand = various.map(t => '夜空工房 ' + t);
  const topic = '夜空工房 ミツハルナ';
  const fair = '星空祭 2026年4月3日';
  const dates = ['星空祭 2026年4月30日', '星空祭 2026-03-04', '星空祭 2025-04-03', '星空祭 2026-04-13'];
  const examples = [
    ['ソラル', ['ソラルス', 'アオソラル', 'ソラル2', 'ソラ', '新製品「ｿﾗﾙ」']],
    [topic, [...brand, '夜空工房 MITSU HALUNA']],
    [topic, [...brand, '夜空工房 ミツHALUNA']],
    [fair, [...dates, '星空祭 2026-04-03']],
    ['ミツハルナ', [...various, { title: '資料', snippet: 'ミツハルナの発売情報' }], { blocked: false }],
    ['ミツハルナの発売日は？', [...various, 'ミツハルナ 発売のお知らせ']],
    [topic, [...Array(14).fill(brand[0]), 'ミツハルナ 夜空工房']],
    ['ミツハルナ', [{ title: 'ミツハルナ 公開資料', lang: 'und' }]],
    [topic, [...Array(4).fill(topic + ' 感想'), topic + ' プレスリリース']],
    ['夜空工房 QZ-950', [...brand, '夜空工房 ＱＺ９５０']],
    [topic, [...brand, '夜空工房 ﾐﾂﾊﾙﾅ']],
    ['星空祭 観覧', [...various, '観覧案内 星空祭']],
    ['SkyLunex', [...various, 'SKYLUNEX overview']],
  ];
  const positions = [];
  for (const [q, rows, options] of examples) {
    const order = await discovery(q, rows, options);
    positions.push(order.indexOf(rows.length) + 1);
  }
  const weak = [];
  for (const [q, rows] of [[topic, various], [topic, brand], [fair, dates],
    ['夜空工房 QZ-950', [...brand, '夜空工房 QZ-9500', '夜空工房 QZ-950-Pro']]]) {
    weak.push((await discovery(q, rows)).length);
  }
  assert.deepEqual({ positions, weak }, { positions: Array(examples.length).fill(1), weak: [0, 0, 0, 0] });
  await discovery(topic, [...brand, '夜空工房 ミツハルナ 発表資料'], { readAt: 5, within: '公開日' });
  console.log('PASS discovery with one unchanged query, weak results withheld and an explicit read with local text search');
}

{
  const brand = 'ユメノカゼ';
  const other = ['案内', '展示', '製品情報', '資料'].map(label => brand + ' ' + label);
  const topic = brand + ' ミツハルナ';
  const variants = [
    [topic, other],
    ['ミツハルナ ' + brand, other],
    [brand + ' ソラル', other],
    [brand + ' MITSU HALUNA', other],
    ['ミツハルナ プレスリリース', Array(4).fill('別の品 プレスリリース')],
    ['夜空工房 ミツハルナ', ['夜空工房 ミツハルナ2', '夜空工房 ミツハルナ-Pro']],
    ['ソラル', ['ソラルス', 'ソラルPro', 'ソラル2', 'そらる2']],
    ['夜空工房 QZ950', ['夜空工房 QZ9500', '夜空工房 QZ950-2', '夜空工房 QZ950A']],
    ['QZ9501', ['QZ-950-1', 'QZ-950-10', 'QZ9501-2']],
    ['星空祭 2026-04-03', ['星空祭 2026-04-30', '星空祭 2026-04-13', '別会場 2026-04-03']],
  ];
  const counts = [];
  for (const [q, rows] of variants) counts.push((await discovery(q, rows)).length);
  assert.deepEqual(counts, Array(variants.length).fill(0));
  const article = 'ミツハルナ 発表資料';
  assert.ok((await discovery(topic, [...Array(4).fill(topic + ' レビュー'), article])).includes(5));
  assert.ok((await discovery(brand + ' MITSU HALUNA', [...other, article])).includes(5));
  assert.ok((await discovery('2026年4月3日の星空祭', [...other, '星空祭 2026.04.03'])).includes(5));
  const leads = [
    ['夜空工房 ミツHALUNA', article],
    ['ミツハルナとは？', article],
    ['夜空工房 QZ-950', 'QZ950 取扱説明書'],
    ['夜空工房 ミツハルナ', article],
  ];
  const sources = [];
  for (const [q, title] of leads) {
    const reviews = [1, 2, 3, 4].map(i => q + ' レビュー ' + i);
    sources.push((await discovery(q, [...reviews, { title, url: 'https://source.example.org/news' }])).includes(5));
  }
  assert.deepEqual(sources, Array(leads.length).fill(true));
  const alternate = { title: article, url: 'https://source.example.org/news' };
  await discovery(topic, [...other, alternate], { readAt: 5, within: '公開日' });
  console.log('PASS ambiguous names, mixed scripts, longer identifiers and alternate publication leads');
}

{
  const other = ['月食', '彗星', '流星群'];
  const hidden = { url: candidate, title: '星空 公式サイト <markup>' };
  assert.deepEqual(await ranked('星空', [...other, hidden]), [1, 2, 3, 4]);
  assert.deepEqual(await ranked('星空', [...other, { url: candidate, title: '星空 公式サイト' }]), [4, 1, 2, 3]);
  const cover = '星空 公式' + '空'.repeat(95);
  for (const title of [cover, cover + ' 非公式']) {
    assert.deepEqual(await ranked('星空', [...other, { url: candidate, title }]), title === cover ? [4, 1, 2, 3] : [1, 2, 3, 4]);
  }
  const clippedModel = '案'.repeat(95) + 'QZ950';
  for (const title of [clippedModel, clippedModel + '0', '案'.repeat(95) + 'ＱＺ９５００']) {
    assert.deepEqual(await discovery('QZ950', [...other, title]), title === clippedModel ? [4] : []);
  }
  assert.equal((await discovery('日本語 HTTP cache', [...other, 'Cache for HTTP 日本語']))[0], 4);
  const q = '夜空工房 ミツハルナ';
  const rows = ['夜空工房 新着', '夜空工房 発表', '夜空工房 案内'];
  const possible = { title: '夜空工房 資料', snippet: 'ミツハルナの資料' };
  assert.deepEqual(await ranked(q, [...rows, possible], { blocked: false, reviewCount: 4, reviewOrder: [4] }), [4]);
  assert.deepEqual(await ranked(q, [...rows, possible], { weak: true }), []);
  for (const data of [
    { snippet: 'ミツハルナ <markup>' },
    { snippet: '別件', url: candidate + 'ミツハルナ' }, { snippet: '別件', site: { summary: q } },
  ]) assert.deepEqual(await ranked(q, [...rows, { ...possible, ...data }], { blocked: false, weak: true }), []);
  assert.deepEqual(await ranked(q, [...rows, { ...possible, snippet: '案内'.repeat(70) + 'ミツハルナ' }], { blocked: false }), [4]);
  console.log('PASS no promotion or release from a hidden title, snippet, URL path or site summary');
}

{
  const name = 'ミツハルナ';
  const view = setup();
  const latest = name + ' 最新情報';
  const leads = Array.from({ length: 20 }, (_, i) => ({ title: i === 17 ? name : '一覧', url: candidate + 'page-' + i }));
  view.routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: leads }));
  const { notice } = await view.find(latest);
  const displayed = new URL(notice.urls[0]);
  assert.deepEqual([...displayed.searchParams], [['q', latest], ['index', 'web'], ['lang', 'ja'], ['fresh', '1'], ['size', '20']]);
  assert.equal(view.calls.length, 0);
  const screen = await view.decide(notice);
  assert.equal(apiCalls(view.calls).length, sourceCount);
  assert.equal(view.calls.find(c => c.url.origin + c.url.pathname === globalIndex.endpoint).url.href, displayed.href);
  assert.equal(screen.items.length, 1);
  assert.equal(screen.items[0].url, leads[17].url);
  const bounded = (await view.find(name, { lang: 'ja', limit: 2 })).notice;
  assert.deepEqual([...new URL(bounded.urls[0]).searchParams], [['q', name], ['index', 'web'], ['lang', 'ja'], ['size', '2']]);
  await view.decide(bounded, false);
  const past = (await view.find('2020年の最新情報')).notice;
  assert.ok(!new URL(past.urls[0]).searchParams.has('fresh'));
  await view.decide(past, false);
  assert.equal(apiCalls(view.calls).length, sourceCount);
  const empty = json({ ok: true, index: 'web', results: [] });
  for (const [reason, kind] of [['no_match_in_scope', 'empty'], ['timeout', 'slow'], ['not_public', 'forbidden'],
    ['unavailable', 'fallback'], ['web_no_safe_results', 'unsafe'], ['web_no_safe_results', 'protected']]) {
    const run = actorFixture('builtin', 'edit');
    const handler = () => {
      if (kind === 'slow') run.advance(31000);
      if (kind === 'forbidden') return reply('', 'application/json', 403);
      if (kind === 'fallback') return json({ ...globalResults, engine_fallback: true });
      if (kind === 'unsafe' || kind === 'protected') {
        return json({ ok: true, index: 'web', results: [{ title: name, url: 'file:///private/info' }] });
      }
      return empty;
    };
    if (['slow', 'forbidden', 'fallback'].includes(kind)) run.setAll(handler);
    else run.routes.set(globalIndex.endpoint, handler);
    const answer = await run.direct('search', { q: name, source: 'web' });
    assert.equal(answer.status, reason);
    assert.ok(!answer.items);
    assert.ok(apiCalls(run.calls).length >= 1 && apiCalls(run.calls).length <= sourceCount);
    const fsCall = run.calls.find(c => c.url.origin + c.url.pathname === globalIndex.endpoint);
    if (fsCall) assert.equal(fsCall.url.searchParams.get('q'), name);
    run.close();
  }
  console.log('PASS disclosed one-shot pool, explicit limits, recency, no retry on empty, timeout, refusal, fallback or local-only');
}

{
  const q = 'ホシルーク';
  const other = ['ホシルークス', 'ホシルーク2', 'ルークの紹介'];
  const actual = {
    kana: await ranked(q, [...other, '新ホシルート', '新発売「ﾎｼﾙｰｸ」'], { reviewCount: 5, reviewOrder: [5] }),
    model: await ranked('ＱＺ９５０', ['QZ9500', 'QZ950-Pro', 'AQZ950', '仕様 Qz950']),
    latin: await ranked('SkyLunex', ['Skylunexpert', 'XSkylunex', '別製品', 'ＳＫＹＬＵＮＥＸ 入門']),
  };
  assert.deepEqual(actual, { kana: [5], model: [4], latin: [4, 1, 2, 3] });
  assert.deepEqual(await ranked(q, [...other, q + 'の使い方', q]), [4, 5]);
  assert.deepEqual(await ranked(q, [...other, q], { limit: 2 }), [4]);
  assert.deepEqual(await ranked('QZ-950', ['QZ-950X', 'QZ-950.2', 'QZ-950_1', 'qz-950']), [4]);
  assert.deepEqual(await ranked(q, [
    { url: 'https://fans.example.org/', title: q + ' 非公式' }, ...other, { url: candidate, title: q + ' 公式サイト' },
  ]), [5, 1]);
  const same = [1, 2, 3, 4];
  assert.deepEqual(await ranked(q, []), []);
  assert.deepEqual(await ranked(q, [q, q, q, { title: q, snippet: q }], { blocked: false }), same);
  assert.deepEqual(await ranked(q, [...other, 'ホシルークPro', 'ミニホシルーク'], { weak: true }), []);
  assert.deepEqual(await ranked('SkyLunex', [...other, 'SkyLunexé', 'SkyLunex\u2011Pro']), [...same, 5]);
  assert.deepEqual(await ranked(q, [...other, { title: '案内', url: candidate + q },
    { title: 'あ'.repeat(100) + q }, { title: '別製品', snippet: q }], { blocked: false }), [5, 6]);
  for (const word of ['カメラ', 'HTTP', '2026', 'ひらがなのみ']) {
    assert.deepEqual(await ranked(word, [...other, word]), same);
  }
  {
    const { find, routes, decide } = setup();
    const rows = [...other, q].map((title, i) => ({ title, url: candidate + 'item-' + i }));
    routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [] }));
    routes.set('https://wiby.me/json/', json(rows.map(row => ({ Title: row.title, URL: row.url }))));
    const result = await decide((await find(q)).notice);
    assert.deepEqual(result.items.map(item => item.url), [rows.at(-1).url]);
  }
  console.log('PASS single product names favor exact shared titles, preserving ties, short queries and built-in sources');
}

{
  const q = '夜空工房 ホシルーク';
  const other = ['夜空工房 ホシルート', '夜空工房 新製品', '夜空工房 ホシルーム'];
  const shorter = [...other, 'ルーク 使い方', '夜空工房 ホシ', '夜空工房 ルークス', '夜空工房 ルーク'];
  const rows = shorter.map(title => ({ title, snippet: '商品案内' }));
  rows.push({ url: 'file:///a' }, { url: 'javascript:alert(1)' }, { url: 'data:text/plain,x' });
  const actual = {
    complete: await ranked(q, [...other, '夜空工房 ルーク', 'ﾎｼﾙｰｸ　夜空工房']),
    shorter: await ranked('ホシルーク　夜空工房', rows),
    latin: await ranked('Skylit ARC 7', ['Skylit archives', 'Skylit Arcadia 70', 'Skylit Arch 17', 'ＡＲＣ ７  SKYLIT']),
  };
  assert.deepEqual(actual, { complete: [5], shorter: [7, 4, 1, 2, 3, 5, 6], latin: [4, 1, 2, 3] });
  assert.deepEqual(await ranked('ホシルーク　夜空工房', rows, { reviewCount: 7, reviewOrder: actual.shorter }), actual.shorter);
  const hidden = rows.slice();
  hidden[3] = { title: '夜空工房 一覧', snippet: 'ルーク 使い方' };
  hidden[6] = { title: '夜空工房 情報', snippet: '商品案内', url: candidate + 'ルーク' };
  assert.deepEqual(await ranked('ホシルーク　夜空工房', hidden, { reviewCount: 7, weak: true }), []);
  console.log('PASS ASK and EDIT share the same seven safe URLs from ten records, only visible names affect rank');
  assert.deepEqual(await ranked(q, [...other, 'ルーク 特集', '月', '星', 'ルーク 情報']), [4, 7, 1, 2, 3, 5, 6]);
  assert.deepEqual(await ranked(q, [...other, '夜空工房 ホシルーク'], { limit: 2 }), [4]);
  assert.deepEqual(await ranked(q, [...other, 'ほしるーく 新着']), [4]);
  assert.deepEqual(await ranked(q, [...other, '夜空工房 ホシ', '夜空工房 ルークス', '夜空工房 ホシルークス'], { weak: true }), []);
  const kanaOnly = ['カサネ 案内', 'カサネ ルーム', 'カサネ ホシルート', 'ルークの紹介', 'ｶｻﾈﾎｼﾙｰｸ'];
  assert.deepEqual(await ranked('ホシルーク　カサネ', kanaOnly), [5]);
  assert.deepEqual(await ranked('カサネ・ホシルーク', kanaOnly), [5]);
  assert.deepEqual(await ranked('Skylit ARC 7', ['Skylit libraries', 'Skylit arch', 'Skylit 70', 'ARC7 Skylit']), [4, 1, 2, 3]);
  assert.deepEqual(await ranked('Skylit ARC7', ['Skylit tools', 'Skylit ARC70', 'Skylit Arc', 'Skylit ARC 7']), [4]);
  console.log('PASS compound web queries rank distinct full and partial title matches before the AI limit without snippets');
}

{
  const q = 'Skylit Orbit';
  const other = ['Skylit one', 'Skylit two', 'Skylit three'];
  const check = (last, blocked = false) => ranked(q, [...other, { title: 'Skylit four', ...last }], { blocked });
  const untouched = [1, 2, 3, 4];
  assert.deepEqual(await check({ snippet: q }), [4, 1, 2, 3]);
  assert.deepEqual(await check({ snippet: q }, true), untouched);
  for (const last of [
    { url: candidate + 'orbit' }, { site: { summary: q }, ai_summary: q, content: q },
    { snippet: q + ' <b>hidden</b>' }, { snippet: q + '\u202e' },
    { snippet: 'x '.repeat(25) + q + ' <markup>' },
    { url: 'https://skylit-orbit.example.org/', title: '<i>title</i>' },
  ]) assert.deepEqual(await check(last), untouched);
  assert.deepEqual(await check({ url: 'file:///private/info', title: q }), [1, 2, 3]);
  assert.deepEqual(await check({ snippet: 'x '.repeat(25) + q }), [4, 1, 2, 3]);
  const long = { title: q, snippet: 'あ'.repeat(140) };
  const tail = ['Skylit three', { title: 'Skylit four', snippet: 'Orbit' }];
  assert.deepEqual(await ranked(q, [long, long, ...tail], { blocked: false }), [1, 2, 4, 3]);
  const full = { title: 'Skylit', snippet: 'Orbit ' + 'あ'.repeat(114) };
  assert.deepEqual(await ranked(q, [full, full, ...tail], { blocked: false }), [1, 2, 4, 3]);
  console.log('PASS ranking ignores URL matches, unshared fields, restricted or unsafe snippets and text beyond the sharing budget');
}

{
  const none = [1, 2, 3, 4];
  assert.deepEqual(await ranked('星空 観察', []), []);
  assert.deepEqual(await ranked('Skylit rare name', Array(10).fill('Skylit catalog')), Array.from({ length: 10 }, (_, i) => i + 1));
  assert.deepEqual(await ranked('星空 観察', ['雨', '月', '山', '雲']), none);
  assert.deepEqual(await ranked('星空 観察', ['星空 観察', '観察と星空', '星空 星空 観察', '観察 星空']), none);
  assert.deepEqual(await ranked('星空', ['雨', '月', '山', '星空']), none);
  assert.deepEqual(await ranked('HTTP cache', ['HTTP', 'HTTP uncached', 'HTTP cacheable', 'CACHE for HTTP']), [4, 1, 2, 3]);
  // C++ occurs in fewer titles than vector. The longer word alone must not score.
  assert.deepEqual(await ranked('C++ vector', ['C vector', 'vector C#', 'vectorization in C++', 'vector in C++']), [4, 3, 1, 2]);
  assert.deepEqual(await ranked('C++ vector', ['C vector', 'vector C#', 'vectorization in C', 'vector in C++']), [4, 1, 2, 3]);
  assert.deepEqual(await ranked('星空の会 公式サイト', [
    { url: 'https://fans.example.org/', title: '星空の会 非公式サイト' },
    { url: candidate, title: '星空の会' },
  ]), [2, 1]);
  assert.deepEqual(await ranked('Skylit Arc7', [
    { url: 'https://skylit.example.org/', title: 'Skylit Arc70 official' },
    'Skylit Arc7',
  ]), [2]);
  console.log('PASS stable ties, other topics, official navigation hints, no manufactured results and no hard cutoff');
}

{
  const { calls, find, decide, routes, setAll } = setup();
  for (const [response, code, allSources = false] of [
    [json({ ...globalResults, engine_fallback: true }), 'unavailable', true],
    [json({ ...globalResults, index: 'sites' }), 'invalid_document', true],
    [json({ ...globalResults, query: 'unrelated' }), 'invalid_document', true],
    [json({ ...globalResults, results: [{ url: candidate, source: { index: 'FreeSerp Main' } }] }), 'invalid_document', true],
    [json({ ...globalResults, results: [{ url: candidate, source_index: 'sites', snippet: 'hidden-summary' }] }), 'invalid_document', true],
    [json({ ...globalResults, results: [] }), 'no_match_in_scope'],
    [json({ ...globalResults, results: [{ url: 'file:///etc/passwd' }] }), 'web_no_safe_results'],
    [json({ ok: false, error: 'hidden-detail' }), 'unavailable', true],
    [reply('', 'text/plain', 302, { location: 'https://wiby.me/json/' }), 'redirect_denied', true],
    [reply('', 'text/plain', 503, { 'retry-after': '120' }), 'rate_limited', true],
  ]) {
    if (allSources) setAll(response);
    else {
      routes.set(globalIndex.endpoint, response);
      routes.set('https://api.wikimedia.org/core/v1/wikipedia/ja/search/page', json({ pages: [] }));
      routes.set('https://api.wikimedia.org/core/v1/wikipedia/en/search/page', json({ pages: [] }));
      routes.set('https://hn.algolia.com/api/v1/search', json({ hits: [] }));
      routes.set('https://wiby.me/json/', json([]));
      routes.set('https://gourmetpress.net/wp-json/wp/v2/search', json([]));
    }
    const before = apiCalls(calls).length;
    const result = await decide((await find()).notice);
    assert.equal(result.status, code);
    assert.equal(apiCalls(calls).length, before + (code === 'rate_limited' ? sourceCount - 1 : sourceCount));
    assert.ok(!result.items?.length);
    assert.doesNotMatch(JSON.stringify(result), /hidden-/);
  }
  console.log('PASS no site-profile fallback, retries or provider changes when general web search fails');
}

{
  const { callTool, calls, routes, status, decide, find } = setup();
  const anonymous = { 'set-cookie': ['discard-this-cookie'], 'cache-control': 'private, no-store', vary: '*' };
  const article = '<title>Public page</title><main><p>Public fixture text and an optional cookie notice.</p></main>' +
    '<footer>このサイトではCookieを使用しています。</footer>';
  const ask = (url = candidate, save = 'none') => callTool('read', { url, save });
  const read = async () => decide((await ask()).notice);
  const results = await decide((await find()).notice);
  const selected = await ask(results.items[0].url);
  assert.equal(selected.status, 'confirmation_required');
  assert.deepEqual(selected.notice.urls, [candidate]);
  assert.ok(!selected.notice.query && !selected.notice.save && selected.notice.unregistered);
  assert.equal((await ask(candidate, 'session')).status, 'confirmation_required');
  assert.equal(apiCalls(calls).length, sourceCount);
  const beforeReads = calls.length;
  routes.set(candidate, reply(article, 'text/html', 200, anonymous));
  for (const notice of [selected.notice, (await ask()).notice]) {
    const result = await decide(notice);
    assert.equal(result.status, 'ok');
    assert.equal(result.saved, false);
    assert.equal(result.source.url, candidate);
    assert.match(result.hits[0].text, /Public fixture/);
    assert.ok(result.hits[0].shareLimit > 0);
    assert.doesNotMatch(JSON.stringify(result), /discard-this-cookie/);
  }
  assert.deepEqual(calls.slice(beforeReads).map(c => c.url.href), [candidate, candidate]);
  assert.ok(calls.every(c => !Object.keys(c.validators).length));
  assert.equal((await status()).library.length, 0);
  assert.doesNotMatch(JSON.stringify((await status()).audit), /discard-this-cookie|Public fixture|studio\.example/);
  for (const header of [
    { 'cache-control': 'private, max-age=0' }, { 'www-authenticate': 'challenge' },
    { vary: 'Accept-Encoding, Cookie' }, { vary: '*' }, { 'x-robots-tag': 'nosnippet' },
    { 'content-signal': 'ai-input=no' },
  ]) {
    routes.set(candidate, reply(article, 'text/html', 200, { ...anonymous, ...header }));
    assert.equal((await read()).status, 'ok');
  }
  for (const code of [401, 403, 407]) {
    routes.set(candidate, reply(article, 'text/html', code));
    assert.equal((await read()).status, 'not_public');
  }
  routes.set(candidate, reply('', 'text/html', 302, { location: 'https://other.example.org/' }));
  routes.set('https://other.example.org/', reply(article, 'text/html', 200));
  assert.equal((await read()).status, 'ok');
  routes.set(candidate, reply('', 'text/html', 302, { location: candidate }));
  assert.equal((await read()).status, 'redirect_denied');
  console.log('PASS approved one-off cookie-discarding reads, HTTP 200 sharing, upstream 4xx and redirect loop guard');
}

{
  const { page, routes, calls, decide, status, model, close } = actorFixture('builtin', 'ask');
  const headers = {
    'cache-control': 'private, no-store', vary: '*',
    'set-cookie': ['session=discard-me; Path=/; HttpOnly'],
    'x-robots-tag': 'noai, nosnippet, noarchive',
  };
  const body = '<title>Public information</title><main><p>Public fact.</p></main>';
  for (const large of [false, true]) {
    routes.set(candidate, reply((large ? '<!--' + ' '.repeat(100000) + '-->' : '') + body, 'text/html', 200, headers));
    const answer = model('read', { url: candidate });
    const request = (await status()).pending[0];
    assert.ok(!request.save && !request.share);
    const screen = await decide(request);
    assert.equal(screen.status, 'ok');
    assert.equal(screen.saved, false);
    const review = (await status()).pending[0];
    assert.ok(review.share && review.ticket !== request.ticket);
    assert.deepEqual(review.items, [{ title: 'Public information', url: candidate, excerpt: 'Public fact.', verified_body: true }]);
    assert.doesNotMatch(JSON.stringify([screen, review]), /discard-me/);
    await page({ action: 'decide', ticket: review.ticket, allowShare: !large });
    const result = await answer;
    if (large) assert.deepEqual(result, { status: 'local_only', network: true });
    else assert.deepEqual(result.items, review.items);
  }
  assert.deepEqual(calls.map(c => c.type), ['page', 'page']);
  assert.ok(calls.every(c => !Object.keys(c.validators).length));
  assert.equal((await status()).library.length, 0);
  close();
  console.log('PASS ASK HTTP 200 sharing (inline and worker) with cookies discarded and explicit share confirmation');
}

{
  const { host, s, gm, calls, page, callTool, find, decide, status, routes } = setup();
  assert.equal((await find(ja, { source: 'auto' })).status, 'no_match_in_scope');
  const independent = (await find(ja, {}, gm)).notice;
  assert.deepEqual(independent.web, builtinMeta);
  assert.equal((await decide(independent, false, gm)).status, 'query_not_sent');
  assert.equal((await find(ja, { source: 'auto', related: true })).status, 'no_match_in_scope');
  routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [] }));
  routes.set('https://wiby.me/json/', json(results));
  const first = (await find()).notice;
  assert.deepEqual(first.web, builtinMeta);
  assert.equal(first.query, ja);
  assert.equal((await decide(first, false)).status, 'query_not_sent');
  assert.equal((await decide(first)).status, 'confirmation_expired');
  const next = (await find()).notice;
  assert.equal((await decide(next, true, gm)).status, 'confirmation_expired');
  assert.equal(calls.length, 0);
  const web = await decide(next);
  assert.equal(web.status, 'ok');
  assert.equal(web.sent_query, true);
  assert.equal(apiCalls(calls).length, sourceCount);
  const afterWeb = calls.length;
  const wibyCall = calls.find(c => c.url.hostname === 'wiby.me');
  assert.deepEqual([...wibyCall.url.searchParams], [['q', ja]]);
  assert.deepEqual(wibyCall.validators, {});
  assert.equal(web.items.length, 2);
  assert.equal(web.items[0].url, candidate);
  assert.equal(web.items.filter(i => i.homepage_hint).length, 1);
  assert.ok(web.items.every(i => !i.verified_body && i.via === 'wiby'));
  assert.doesNotMatch(JSON.stringify(web), /hidden-|never-loaded|private\.local|loopback|internal/);
  assert.deepEqual(forModel(web), { status: 'local_only', network: true });
  assert.deepEqual(forModel({ ...web, network: false }), { status: 'local_only', network: false });
  const read = (save) => callTool('read', { url: web.items[0].url, q: 'Fixture', save });
  assert.equal((await read('session')).status, 'confirmation_required');
  const single = (await read('none')).notice;
  assert.ok(single.unregistered && !single.save && !single.query);
  assert.equal(single.host, 'studio.example.org');
  assert.equal(calls.length, afterWeb);
  const body = await decide(single);
  assert.equal(body.status, 'ok');
  assert.equal(body.saved, false);
  assert.equal(body.source.url, candidate);
  assert.match(body.hits[0].text, /Fixture text/);
  assert.deepEqual(forModel(body), { status: 'local_only', network: true });
  assert.deepEqual(calls.slice(afterWeb).map(c => c.url.href), [candidate]);
  const summary = await status();
  assert.equal(summary.library.length, 0);
  assert.ok(summary.audit.some(r => r.type === 'web' && r.host === 'wiby.me'));
  assert.doesNotMatch(JSON.stringify(summary.audit), /メガノープ|Fixture|studio\.example|hidden-|never-loaded/);
  host.forget(s.id);
  assert.deepEqual((await find()).notice.web, builtinMeta);
  host.forget(s.id);
  console.log('PASS no fallback, session isolation, built-in meta Wiby hit, filtered candidates, separate robots and page approval');
}

{
  const { s, find, decide, page, calls, advance } = setup();
  for (const body of [
    { action: 'webProvider', ...custom },
    { action: 'webProvider', provider: 'wiby' },
    { action: 'webProvider', provider: 'off' },
    { action: 'tools', enabled: false },
    { action: 'invoke', tool: 'search', args: { source: 'web', q: en } },
  ]) {
    assert.equal((await page(body)).status, 'invalid_input');
  }
  assert.throws(() => pageUrl('file:///etc/passwd'), /url_denied/);
  assert.throws(() => resolveTarget([]), /unavailable/);
  for (const q of ['', '   ', 'a\u0000b']) {
    assert.equal((await find(q)).status, 'invalid_input');
  }
  for (const args of [{ refresh: true }, { related: true }, { endpoint: candidate }, { provider: 'wiby' }, { engine: 'other' }]) {
    assert.equal((await find(en, args)).status, 'invalid_input');
  }
  const stale = (await find(en)).notice;
  advance(90001);
  assert.equal((await decide(stale)).status, 'confirmation_expired');
  const blocked = (await find(en)).notice;
  s.permission = 'read';
  assert.equal((await decide(blocked)).status, 'read_mode_denied');
  assert.equal((await find(en)).status, 'read_mode_denied');
  assert.equal((await find('pathlib', { source: 'docs' })).status, 'ok');
  assert.equal(calls.length, 0);
  console.log('PASS blocked settings, manual invoke, operators, expiry and READ');
}

{
  const { routes, setAll, calls, find, decide, advance } = setup();
  const lookup = async () => decide((await find('C++ テスト')).notice);
  for (const [response, code] of [
    [reply('', 'text/plain', 302, { location: candidate }), 'redirect_denied'],
    [reply('[]', 'text/html'), 'invalid_document'],
    [reply('['), 'invalid_document'],
    [reply('[]', 'application/json', 403), 'not_public'],
    [reply(' '.repeat(1024 * 1024 + 1)), 'too_large'],
    [() => { throw new Error('hidden detail'); }, 'unavailable'],
    [reply('', 'application/json', 429, { 'retry-after': '3600' }), 'rate_limited'],
  ]) {
    setAll(response);
    const before = apiCalls(calls).length;
    const expected = activeCount('C++ テスト');
    const result = await lookup();
    assert.equal(result.status, code);
    assert.equal(apiCalls(calls).length, before + (code === 'rate_limited' ? expected - 1 : expected));
    assert.doesNotMatch(JSON.stringify(result), /hidden detail/);
  }
  const n = calls.length;
  advance(3599000);
  assert.equal((await lookup()).status, 'rate_limited');
  assert.equal(calls.length, n);
  advance(1000);
  routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [{ url: candidate, title: 'C++ テスト ガイド' }] }));
  routes.set('https://api.wikimedia.org/core/v1/wikipedia/ja/search/page', json({ pages: [] }));
  routes.set('https://api.wikimedia.org/core/v1/wikipedia/en/search/page', json({ pages: [] }));
  routes.set('https://hn.algolia.com/api/v1/search', json({ hits: [] }));
  routes.set('https://wiby.me/json/', json([]));
  routes.set('https://gourmetpress.net/wp-json/wp/v2/search', json([]));
  assert.equal((await lookup()).status, 'ok');
  console.log('PASS closed failures, no redirects or retries, response limits, site spacing and Retry-After');
}

{
  const { page, calls, routes, status, decide, model, close } = actorFixture('mcp', 'ask');
  assert.equal((await model('webProvider', custom)).status, 'invalid_input');
  routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [{ url: candidate, title: en + ' | Official site' }] }));
  const answer = model('search', { q: en, source: 'web' });
  const notice = (await status()).pending[0];
  assert.equal(notice.actor, 'mcp');
  assert.equal(notice.query, en);
  assert.equal(calls.length, 0);
  assert.equal((await decide(notice)).items[0].url, candidate);
  const review = (await status()).pending[0];
  assert.equal(review.share, true);
  assert.ok(review.items.every(item => !item.verified_body && !item.excerpt));
  assert.equal((await page({ action: 'decide', ticket: review.ticket, allowShare: false })).status, 'local_only');
  assert.deepEqual(await answer, { status: 'local_only', network: true });
  const next = model('search', { q: en, source: 'web' });
  assert.equal((await page({ action: 'clear' })).status, 'invalid_input');
  close();
  assert.ok(['confirmation_expired', 'session_unavailable'].includes((await next).status));
  const activeRun = actorFixture('mcp', 'ask');
  let cancelled = false;
  activeRun.routes.set('https://wiby.me/json/', ({ signal }) => new Promise((resolve) => {
    signal.addEventListener('abort', () => { cancelled = true; resolve(json([])); }, { once: true });
  }));
  const activeAnswer = activeRun.model('search', { q: en, source: 'web' });
  const active = activeRun.decide((await activeRun.status()).pending[0]);
  await new Promise(setImmediate);
  activeRun.close();
  assert.equal((await active).status, 'cancelled');
  assert.ok(['confirmation_expired', 'session_unavailable'].includes((await activeAnswer).status));
  assert.ok(cancelled);
  assert.equal((await activeRun.status()).pending.length, 0);
  assert.deepEqual((await activeRun.status()).webProvider, builtinMeta);
  activeRun.close();
  close();
  console.log('PASS ASK actor cannot configure, declining sharing, abolished clear rejected, session teardown cancels pending and aborts active requests');
}

const actorKinds = ['builtin', 'mcp', 'gm'];
for (const kind of actorKinds) {
  const { calls, status, decide, page, model, close } = actorFixture(kind, 'ask');
  let delivered = false;
  const answer = model('search', { q: ja, source: 'web' }).then(value => {
    delivered = true;
    return value;
  });
  const request = (await status()).pending[0];
  assert.equal(request.query, ja);
  assert.equal(calls.length, 0);
  assert.equal((await decide(request)).items[0].excerpt, 'Public search excerpt.');
  const review = (await status()).pending[0];
  assert.equal(review.share, true);
  assert.notEqual(review.ticket, request.ticket);
  assert.ok(!review.query && !review.urls);
  assert.equal(review.items[0].excerpt, 'Public search excerpt.');
  assert.equal(review.items[0].verified_body, false);
  assert.equal(delivered, false);
  const send = () => page({ action: 'decide', ticket: review.ticket, allowShare: true });
  assert.equal((await send()).shared, true);
  const shared = await answer;
  assert.deepEqual(shared.items, review.items);
  assert.ok(shared.untrusted);
  assert.doesNotMatch(JSON.stringify(shared), /hidden-|site\.summary|ai_summary/);
  assert.equal((await send()).status, 'confirmation_expired');
  assert.equal(apiCalls(calls).length, sourceCount);
  close();
}
console.log('PASS ASK built-in, MCP and GM receive only the previewed search excerpts after the second approval');

for (const kind of actorKinds) {
  // A more restrictive turn must win even if the session itself allows automatic access.
  const ask = actorFixture(kind, 'full', 'ask');
  const answer = ask.model('read', { url: candidate });
  const request = (await ask.status()).pending[0];
  assert.deepEqual(request.urls, [candidate]);
  assert.equal(ask.calls.length, 0);
  assert.equal((await ask.decide(request)).status, 'ok');
  const review = (await ask.status()).pending[0];
  assert.ok(review.share && review.items[0].verified_body && review.ticket !== request.ticket);
  await ask.page({ action: 'decide', ticket: review.ticket, allowShare: false });
  assert.deepEqual(await answer, { status: 'local_only', network: true });
  ask.close();
  const capped = actorFixture(kind, 'ask', 'full');
  const query = capped.model('search', { q: ja, source: 'web' });
  const [notice] = (await capped.status()).pending;
  assert.equal(notice.query, ja);
  await capped.decide(notice, false);
  assert.equal((await query).status, 'query_not_sent');
  assert.equal(capped.calls.length, 0);
  capped.close();
  for (const [session, turn] of [['full', 'read'], ['read', 'full']]) {
    const offline = actorFixture(kind, session, turn);
    assert.equal((await offline.direct('search', { q: ja, source: 'web' })).status, 'read_mode_denied');
    assert.equal((await offline.direct('read', { url: candidate })).status, 'read_mode_denied');
    assert.equal((await offline.direct('search', { q: 'pathlib', source: 'docs' })).status, 'ok');
    assert.equal(offline.calls.length, 0);
    offline.close();
  }
}
console.log('PASS effective ASK requires both read decisions and effective READ permits only offline operations');

for (const permission of ['edit', 'full']) {
  const { model, direct, calls, page, status, decide, close } = actorFixture(permission === 'edit' ? 'builtin' : 'gm', permission);
  const chapter = 'https://docs.python.org/3/library/pathlib.html';
  for (const [tool, args] of [
    ['read', { url: chapter, save: 'session' }], ['crawl', { url: chapter, max_pages: 2 }],
    ['search', { q: 'pathlib', source: 'python', refresh: true }], ['search', { q: en, source: 'crossref' }],
  ]) {
    const answer = model(tool, args);
    const [notice] = (await status()).pending;
    assert.equal(notice.tool, tool);
    assert.equal(notice.save, args.save === 'session');
    assert.equal(calls.length, 0);
    await decide(notice, false);
    assert.equal((await answer).status, notice.query ? 'query_not_sent' : 'declined');
  }
  assert.equal((await direct('webProvider', custom)).status, 'invalid_input');
  assert.equal((await direct('search', { q: ja, source: 'web', provider: 'wiby' })).status, 'invalid_input');
  assert.equal((await direct('read', { url: 'file:///etc/passwd' })).status, 'url_denied');
  assert.equal((await direct('search', { q: ja, source: 'docs' })).status, 'no_match_in_scope');
  assert.equal(calls.length, 0);
  assert.deepEqual((await status()).webProvider, builtinMeta);
  assert.equal((await page({ action: 'invoke', tool: 'search', args: { q: ja, source: 'web' } })).status, 'invalid_input');
  assert.equal((await page({ action: 'webProvider', provider: 'off' })).status, 'invalid_input');
  assert.equal((await page({ action: 'tools', enabled: false })).status, 'invalid_input');
  assert.equal(calls.length, 0);
  assert.equal((await status()).library.length, 0);
  close();
}
console.log('PASS EDIT and FULL reject manual invoke and settings, preserve local scope and approval for saving, crawls and crossref');

for (const kind of actorKinds) {
  for (const permission of ['edit', 'full']) {
    const { direct, calls, routes, status, close } = actorFixture(kind, permission);
    const web = await direct('search', { q: ja, source: 'web', limit: 1 });
    assert.equal(web.status, 'ok');
    assert.ok(web.network && web.untrusted);
    assert.deepEqual(web.items, [{ title: ja + ' 公式サイト', url: candidate, excerpt: 'Public search excerpt.', verified_body: false }]);
    assert.doesNotMatch(JSON.stringify(web), /hidden-|site\.summary|ai_summary|api\.php|ticket/);
    assert.equal(apiCalls(calls).length, sourceCount);
    const afterSearch = calls.length;
    const { url } = calls.find(c => c.url.origin + c.url.pathname === globalIndex.endpoint);
    assert.equal(url.searchParams.get('q'), ja);
    const text = '星空観察の受付は夕方からです。';
    routes.set(candidate, reply('<title>公開案内</title><main>' + text + 'hidden-body</main>', 'text/html', 200, {
      'cache-control': 'public', 'set-cookie': ['lang=ja; Path=/'], 'x-robots-tag': 'max-snippet:20',
    }));
    const args = { url: web.items[0].url, q: '星空観察' };
    if (permission === 'full') args.save = 'none';
    const doc = await direct('read', args);
    assert.equal(doc.status, 'ok');
    assert.ok(doc.network && doc.untrusted);
    assert.deepEqual(doc.items, [{ title: '公開案内', url: candidate, excerpt: text, verified_body: true }]);
    assert.doesNotMatch(JSON.stringify(doc), /hidden-body|lang=ja|ticket|collection|hits/);
    assert.deepEqual(calls.slice(afterSearch).map(c => c.url.href), [candidate]);
    const screen = await status();
    assert.equal(screen.library.length, 0);
    assert.doesNotMatch(JSON.stringify(screen.audit), /メガノープ|星空観察|Public search excerpt|studio\.example|api\.php|[?&]q=|hidden-|lang=ja/);
    close();
  }
}
console.log('PASS EDIT and FULL built-in, MCP and GM complete standard web search and one unsaved read without cards');

{
  const { direct, routes, calls, status, close } = actorFixture('mcp', 'full');
  assert.equal((await direct('read', { url: 'file:///etc/passwd' })).status, 'url_denied');
  assert.equal(calls.length, 0);
  const web = await direct('search', { q: ja, source: 'web', limit: 1 });
  assert.deepEqual(web.items, [{ title: ja + ' 公式サイト', url: candidate, excerpt: 'Public search excerpt.', verified_body: false }]);
  for (const headers of [
    { 'cache-control': 'private' }, { 'x-robots-tag': 'nosnippet' },
    { 'cache-control': 'no-store' }, { 'set-cookie': ['visitor=fixture'] }, { vary: '*' },
  ]) {
    routes.set(candidate, reply('<main>Visible fixture.</main>', 'text/html', 200, headers));
    const doc = await direct('read', { url: candidate });
    assert.equal(doc.status, 'ok');
    assert.equal(doc.items[0].excerpt, 'Visible fixture.');
  }
  routes.set(candidate, reply('', 'text/html', 403));
  assert.deepEqual(await direct('read', { url: candidate }), { status: 'not_public', diagnostic: 'page_http_403', network: true });
  assert.doesNotMatch(JSON.stringify(await status()), /Visible fixture|visitor=fixture/);
  close();
  console.log('PASS automatic requests share HTTP 200 text without custom restrictions and report upstream 403');
}

{
  const { session, store, model, direct, deliver, calls, routes, close } = actorFixture('gm', 'full');
  let mode = 'edit';
  store.runs = new Map([[session.id, { searchMode: () => mode }]]);
  routes.set(candidate, () => {
    mode = 'ask';
    return reply('<main>Downgraded during fetch.</main>', 'text/html');
  });
  const denied = await direct('read', { url: candidate });
  assert.equal(denied.status, 'confirmation_expired');
  assert.ok(!denied.items && !denied.hits);
  assert.deepEqual(calls.map(c => c.type), ['page']);
  mode = 'edit';
  const ready = await model('search', { q: ja, source: 'web' });
  assert.equal(ready.status, 'ok');
  mode = 'read';
  assert.deepEqual(deliver(ready), { status: 'read_mode_denied', network: false });
  mode = 'full';
  session.partner = true;
  assert.equal((await model('search', { q: ja, source: 'web' })).status, 'session_unavailable');
  assert.equal(apiCalls(calls).length, sourceCount);
  assert.equal(calls.filter(c => c.type === 'robots').length, 0);
  close();
  console.log('PASS permission drops stop page delivery, and ineligible sessions cannot send queries');
}

for (const k of Object.keys(locale.ja).filter(k => k.startsWith('ext.search.'))) {
  assert.ok(locale.en[k] && locale.ja[k], k);
  assert.deepEqual(locale.en[k].match(/\{\w+\}/g), locale.ja[k].match(/\{\w+\}/g), k);
}
console.log('PASS search labels in both languages');

// The shared launcher changes browser sandbox settings in CI. Use its discovery only.
// Speak CDP over inherited pipes without exposing a debugging port or attaching to another browser.
async function startBrowser(profile, home) {
  const { spawn } = await import('node:child_process');
  const { findBrowser } = await import('./lib/cdp.mjs');
  const { killTree } = await import('./lib/testserver.mjs');
  const { statSync, mkdirSync } = await import('node:fs');
  const { isAbsolute, join } = await import('node:path');
  const { setTimeout: delay } = await import('node:timers/promises');
  const bin = process.env.CHROME_PATH || process.env.BROWSER_PATH || findBrowser();
  if (!bin || !isAbsolute(bin) || !statSync(bin, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Search UI requires a Chrome or Edge executable');
  }
  if (process.platform === 'win32') {
    // Chromium must be able to resolve its default data directory to verify the new profile is separate.
    const appData = join(home, 'AppData');
    process.env.LOCALAPPDATA = join(appData, 'Local');
    process.env.APPDATA = join(appData, 'Roaming');
    mkdirSync(process.env.LOCALAPPDATA, { recursive: true });
    mkdirSync(process.env.APPDATA, { recursive: true });
  }
  const group = process.platform !== 'win32';
  const child = spawn(bin, [
    '--headless=new', '--remote-debugging-pipe',
    '--user-data-dir=' + profile, '--enable-automation', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update',
    '--disable-default-apps', '--no-pings', '--metrics-recording-only', '--hide-scrollbars', '--disable-gpu',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank',
  ], { windowsHide: true, detached: group, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const alive = () => child.pid && child.exitCode === null && child.signalCode === null;
  const stop = () => { if (alive()) killTree(child.pid, group); };
  process.once('exit', stop);
  const [, , , input, output] = child.stdio;
  // Bound the whole session, not just an individual request. Leave time for a clean browser exit. The first answer
  // (the start) has its own limit: a first start with a new profile took more than 10 s on a busy Windows runner.
  // The session's limit counts from that answer.
  const START_MS = 45000, SESSION_MS = 45000, CLOSE_MS = process.platform === 'win32' ? 15000 : 8000;
  let deadline = Infinity, started = false;
  let buffer = '', serial = 0, pending, broken = false, exceptions = 0;
  const disconnect = () => {
    broken = true;
    pending?.reject(new Error('Search UI browser disconnected'));
  };
  const exited = new Promise(resolve => {
    child.once('error', () => { disconnect(); resolve(false); });
    child.once('exit', () => { disconnect(); resolve(true); });
  });
  input.on('error', disconnect);
  output.on('error', disconnect).on('end', disconnect);
  output.setEncoding('utf8').on('data', chunk => {
    const messages = (buffer + chunk).split('\0');
    buffer = messages.pop();
    for (const message of messages) {
      let m;
      try { m = JSON.parse(message); } catch { disconnect(); return; }
      if (m.method === 'Runtime.exceptionThrown') exceptions++;
      if (!pending || m.id !== serial) continue;
      if (m.error) pending.reject(new Error('Search UI browser command failed: ' + pending.method));
      else pending.resolve(m.result);
    }
  });
  async function command(method, params = {}, sessionId) {
    if (pending || broken) throw new Error('Search UI browser unavailable');
    const timeout = method === 'Browser.close' ? CLOSE_MS : !started ? START_MS : Math.min(10000, deadline - Date.now());
    if (timeout <= 0) throw new Error('Search UI exceeded the browser session deadline');
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending = { method, resolve, reject };
        timer = setTimeout(() => reject(new Error('Search UI browser timed out: ' + method)), timeout);
        input.write(JSON.stringify({ id: ++serial, method, params, sessionId }) + '\0');
      });
    } finally {
      clearTimeout(timer);
      pending = null;
    }
  }
  return {
    async ready() {
      const info = await command('Browser.getBrowserCommandLine');
      started = true;
      deadline = Date.now() + SESSION_MS;
      if (!info.arguments.includes('--user-data-dir=' + profile) ||
          info.arguments.some(s => /^--(?:no-sandbox|disable-(?:setuid|gpu|seccomp-filter)-sandbox)(?:=|$)/.test(s))) {
        throw new Error('Search UI requires an isolated, sandboxed browser');
      }
    },
    async page({ width, height, mobile }) {
      const { browserContextId } = await command('Target.createBrowserContext', { disposeOnDetach: true });
      const { targetId } = await command('Target.createTarget', { browserContextId, url: 'about:blank' });
      const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
      const send = (method, params) => command(method, params, sessionId);
      await send('Runtime.enable');
      await send('Page.enable');
      await send('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: mobile ? 2 : 1 });
      if (mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true });
      return {
        send,
        async go(url) {
          if ((await send('Page.navigate', { url })).errorText) throw new Error('Search UI navigation failed');
        },
        async eval(expression) {
          const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
          if (result.exceptionDetails || exceptions) throw new Error('Search UI page raised an exception');
          return result.result.value;
        },
        async close() {
          await command('Target.disposeBrowserContext', { browserContextId });
          if (exceptions) throw new Error('Search UI page raised an exception');
        },
      };
    },
    async close() {
      // A browser that never answered (or lost its pipe) cannot take Browser.close: stop it by its own process id.
      // Its failure is already the error; here only a browser that does not go away is one more.
      const healthy = started && alive() && !broken;
      if (healthy && !pending) void command('Browser.close').catch(() => {});
      else stop();
      const stopped = () => Promise.race([exited, delay(CLOSE_MS, false, { ref: false })]);
      const graceful = await stopped();
      if (!graceful && alive()) {
        stop();
        if (!await stopped()) throw new Error('Search UI browser did not exit');
      }
      process.off('exit', stop);
      if (healthy && (!graceful || child.exitCode !== 0)) {
        throw new Error(`Search UI browser did not close cleanly (graceful=${graceful}, code=${child.exitCode}, signal=${child.signalCode})`);
      }
    },
  };
}

async function checkPage(dataDir, profile, home) {
  const fs = await import('node:fs');
  const { createServer } = await import('node:http');
  const { setTimeout: delay } = await import('node:timers/promises');
  fs.mkdirSync(dataDir);
  fs.mkdirSync(profile);
  const { searchRoute, SEARCH_PATH } = await import('../server/search/mcp.js');
  const { PagePass } = await import('../server/pass.js');
  const { send } = await import('../server/mcp-serve.js');
  const pass = new PagePass({ dataDir });
  const { store, host, calls, routes, s } = setup();
  const restricted = candidate + 'members/';
  routes.set(restricted, reply('Protected fixture', 'text/html', 401));
  const server = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      if (pathname === '/api/pass') {
        const issued = pass.issue(req);
        return send(res, issued.status, issued.body, issued.cookie ? { 'Set-Cookie': issued.cookie } : {});
      }
      if (pathname === SEARCH_PATH) {
        if (!pass.valid(req)) return send(res, 403, { pass: 'needed' });
        return await searchRoute(req, res, pathname, store);
      }
      if (pathname === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'none'");
        res.setHeader('X-DNS-Prefetch-Control', 'off');
        return res.end('<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css">' +
          '<div id="hud-options"><button id="btn-ultimate" type="button">3D</button><button id="btn-options" type="button">OPTIONS</button></div>' +
          '<section class="log-panel"><div id="transcript" class="transcript"></div></section><div class="composer"><textarea id="input"></textarea><div class="input-tools"></div></div>' +
          '<script type="module">import {setFocusId} from "/js/app-state.js";import {mountSearch} from "/js/search.js";' +
          'setFocusId("session");mountSearch();</script>');
      }
      if (/^\/(js\/(locales\/)?[a-z0-9-]+\.js|(?:style|search)\.css)$/.test(pathname)) {
        res.setHeader('Content-Type', pathname.endsWith('.js') ? 'text/javascript' : 'text/css');
        return res.end(fs.readFileSync(new URL('../web' + pathname, import.meta.url)));
      }
      send(res, 404, null);
    } catch { send(res, 500, { status: 'fixture_error' }); }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  let browser, failure;
  try {
    browser = await startBrowser(profile, home);
    await browser.ready();
    const layoutFailures = [];
    const fourItemChecked = [];
    for (const [lang, width, q] of [['ja', 980, ja], ['en', 390, en]]) {
      s.permission = 'ask';
      const p = await browser.page({ width, height: 840, mobile: width < 500 });
      const wait = async (check, label) => {
        for (let i = 0; i < 120; i++) {
          if (await p.eval(check)) return;
          await delay(40);
        }
        throw new Error('Timed out waiting for ' + label);
      };
      const visible = (selector) => wait('!!document.querySelector("' + selector + '")?.offsetWidth', selector);
      const checkActions = async () => {
        const layout = await p.eval(`(() => {
          const inbox = document.querySelector('.cs-inbox');
          const body = inbox.querySelector('.cs-body'), actions = body.nextElementSibling;
          const box = inbox.getBoundingClientRect(), start = actions.getBoundingClientRect();
          const visibleLine = selector => {
            const node = body.querySelector(selector);
            if (!node) return false;
            const range = document.createRange();
            range.selectNodeContents(node);
            const line = range.getClientRects()[0], view = body.getBoundingClientRect();
            return line && line.top >= view.top && line.bottom <= view.bottom;
          };
          const first = body.querySelector('article');
          const required = first ? ['article strong', 'article small', 'article code'] : ['code', 'pre'];
          // A URL-only candidate may precede the first snippet. Preserve the provider's order.
          if (first?.querySelector('pre')) required.push('article pre');
          for (const selector of required) if (!visibleLine(selector)) return 'clipped ' + selector;
          if (box.width > 310 || box.height > 208 || body.scrollTop || body.scrollWidth > body.clientWidth + 1 ||
              start.bottom > Math.min(innerHeight, box.bottom) || start.top < box.top) return 'card bounds';
          body.scrollTop = body.scrollHeight;
          return body.lastElementChild.getBoundingClientRect().bottom <= start.top + 1 &&
            actions.getBoundingClientRect().top === start.top &&
            [...actions.children].every(b => b.offsetWidth && b.getBoundingClientRect().right <= innerWidth);
        })()`);
        if (layout !== true) layoutFailures.push({ lang, layout });
      };
      const expectedSources = activeCount(q);
      routes.set(globalIndex.endpoint, json(lang === 'ja' ? globalResults : {
        ok: true, index: 'web', results: [
          { url: candidate, title: en + ' | Official site', snippet: 'Public search excerpt.',
            site: { summary: 'hidden-summary' }, ai_summary: 'hidden-ai-summary', source: { index: 'FreeSerp Global' } },
          ...globalResults.results,
        ],
      }));
      routes.set('https://api.wikimedia.org/core/v1/wikipedia/ja/search/page', json({ pages: [] }));
      routes.set('https://api.wikimedia.org/core/v1/wikipedia/en/search/page', json({ pages: [] }));
      routes.set('https://hn.algolia.com/api/v1/search', json({ query: q, hits: [] }));
      routes.set('https://wiby.me/json/', json([]));
      routes.set('https://gourmetpress.net/robots.txt', reply('User-agent: *\nAllow: /', 'text/plain'));
      routes.set('https://gourmetpress.net/wp-json/wp/v2/search', json([]));
      const text = lang === 'ja' ? 'この素材集には、木片を打ち合わせて収録した十二種類の効果音が含まれています。' :
        'The collection includes twelve recordings of wooden blocks striking each other.';
      routes.set(candidate, reply('<html><head><title>Studio</title><link rel="stylesheet" href="/site.css"></head><body>' +
        '<div class="layout"><aside id="comments"><h2>Comments</h2><form action="/login" method="post">' +
        '<input name="username"><input type="password"><button>Sign in to comment</button></form></aside>' +
        '<main><h1>Studio</h1><p>' + text + '</p><p>Fixture text for the approved page.</p></main></div></body></html>',
        'text/html', 200, { 'cache-control': 'public, max-age=60' }));
      try {
        await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.setItem("adhd-herness:lang","' + lang + '")' });
        await p.go('http://127.0.0.1:' + server.address().port + '/');
        await wait('!!document.querySelector(".cs-inbox")', 'search inbox mounted');
        // No manual search button, dialog, or settings UI anywhere on the page; 3D stays left of OPTIONS.
        assert.ok(!await p.eval('document.querySelector("[data-action=manual],.cs-launch,dialog.cs-panel,.cs-web,.input-tools button")'));
        assert.ok(await p.eval('document.getElementById("btn-ultimate").nextElementSibling === document.getElementById("btn-options")'));
        assert.ok(await p.eval('!document.querySelector(".cs-inbox").offsetHeight && !document.activeElement.matches("input")'));

        // A synthetic AI request at 320x640 must not move the caret or share on network approval.
        await p.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, mobile: true, deviceScaleFactor: 2 });
        await p.eval('document.querySelector(".log-panel").style.height="325px"');
        const state = host.state(s), ac = new AbortController();
        state.turn = { kind: 'fixture', mode: () => s.permission, signal: ac.signal, over: () => false, dispose: () => ac.abort() };

        const before = apiCalls(calls).length;
        let delivered = false;
        const answer = host.model(state, state.turn, 'search', { q, source: 'web' }, ac.signal)
          .then(value => { delivered = true; return value; });
        await p.eval('document.querySelector("#input").focus();document.dispatchEvent(new Event("visibilitychange"))');
        await visible('.cs-inbox [data-action=accept]');
        await checkActions();
        assert.equal(await p.eval('document.querySelector(".cs-inbox pre").textContent'), q);
        assert.equal(apiCalls(calls).length, before);
        await p.eval('document.querySelector(".cs-inbox [data-action=accept]").click()');
        await visible('.cs-inbox .cs-confirm:not([inert]) [data-action=shareOnce]');
        await checkActions();
        assert.equal(delivered, false);
        assert.equal(apiCalls(calls).length, before + expectedSources);
        assert.ok(await p.eval('document.activeElement.id==="input" && !document.querySelector("#input").value && !document.querySelector("#transcript").textContent'));
        const shown = await p.eval('Array.from(document.querySelectorAll(".cs-preview article"),r=>[r.querySelector("strong").textContent,r.querySelector("code").textContent,r.querySelector("pre")?.textContent||""])');
        assert.ok(await p.eval('document.querySelector(".cs-preview").textContent.includes(' + JSON.stringify(locale[lang]['ext.search.searchExcerpt']) + ')'));
        await p.eval('document.querySelector(".cs-inbox [data-action=shareOnce]").click()');
        await wait('!!document.querySelector(".cs-message")', 'shared');
        assert.deepEqual((await answer).items.map(i => [i.title, i.url, i.excerpt || '']), shown);
        assert.equal(apiCalls(calls).length, before + expectedSources);
        await p.eval('document.querySelector(".cs-message [data-action=close]").click()');

        // Verify 4-item ASK shareOnce and keepLocal in .cs-inbox at 320x640 for both ja and en.
        const fourResults = [1, 2, 3, 4].map(i => ({ title: q + ' | Product ' + i, url: candidate + 'product/' + i }));
        const prevGlobal = routes.get(globalIndex.endpoint);
        routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: fourResults }));
        try {
          const t = key => locale[lang]['ext.search.' + key];
          const expected = fourResults.map(({ title, url }) => ({ title, url, verified_body: false }));
          for (const allowShare of [true, false]) {
            const start = apiCalls(calls).length;
            let returned = false;
            const response = host.model(state, state.turn, 'search', { source: 'web', q }, ac.signal)
              .then(value => { returned = true; return value; });
            await p.eval('document.dispatchEvent(new Event("visibilitychange"))');
            const action = name => '.cs-inbox .cs-confirm:not([inert]) [data-action=' + name + ']';
            await visible(action('accept'));
            assert.equal(apiCalls(calls).length, start);
            await p.eval('document.querySelector("' + action('accept') + '").click()');
            await visible(action('shareOnce'));
            assert.equal(apiCalls(calls).length, start + expectedSources);
            assert.equal(await p.eval('document.querySelector(".cs-inbox .cs-body > strong").textContent'),
              t('shareTitleHtml').replace('{n}', '4'));
            const preview = await p.eval(`Array.from(document.querySelectorAll(".cs-inbox article"), row =>
              row.closest('.cs-preview') && !row.querySelector('pre') && {
                title: row.querySelector('strong').textContent, url: row.querySelector('code').textContent,
                label: row.querySelector('small').textContent
              })`);
            assert.deepEqual(preview, expected.map(({ title, url }) => ({ title, url, label: t('unverified') })));
            for (const choice of ['shareOnce', 'keepLocal']) {
              await wait(`(() => {
                const button = document.querySelector("${action(choice)}");
                const { left, right, top, bottom, width, height } = button.getBoundingClientRect();
                return !button.disabled && width >= 36 && height >= 36 &&
                  [left + 6, right - 6].every(x => [top + 6, bottom - 6].every(y =>
                    button.contains(document.elementFromPoint(x, y))));
              })()`, 'unclipped 4-item ' + choice + ' button');
            }
            assert.equal(returned, false);
            await p.eval('document.querySelector("' + action(allowShare ? 'shareOnce' : 'keepLocal') + '").click()');
            if (allowShare) {
              await wait('document.querySelector(".cs-message span")?.textContent === ' + JSON.stringify(t('shared')), '4-item shared');
              assert.deepEqual((await response).items, expected);
            } else {
              await visible('.cs-message .cs-preview');
              assert.deepEqual(await p.eval('Array.from(document.querySelectorAll(".cs-message span"), n => n.textContent)'), [t('notShared')]);
              assert.deepEqual(await response, { status: 'local_only', network: true });
            }
            await p.eval('document.querySelector(".cs-message [data-action=close]").click()');
            assert.equal(apiCalls(calls).length, start + expectedSources);
          }
          fourItemChecked.push(lang);
        } finally {
          routes.set(globalIndex.endpoint, prevGlobal);
        }
      } finally {
        host.forget(s.id);
        await p.close();
      }
      if (!layoutFailures.some(entry => entry.lang === lang)) {
        console.log('PASS browser', lang, width, 'px, AI-only zero-config confirmation and 320px 4-item share/decline');
      }
    }
    assert.deepEqual(fourItemChecked, ['ja', 'en'], '320px 4-item share/decline must run in both ja and en');
    assert.deepEqual(layoutFailures, [], 'The first lines fit before scrolling and both actions stay visible to the end');
  } catch (e) {
    failure = e;
    throw e;
  } finally {
    try {
      if (browser) await browser.close();
    } catch (e) {
      if (failure) throw new AggregateError([failure, e], 'Search UI failed and browser cleanup failed');
      throw e;
    } finally {
      const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections?.();
      await closed;
    }
  }
}

if (process.argv.includes('--ui')) {
  const { featureWorld } = await import('./lib/feature-world.mjs');
  const { data, home, cleanup } = featureWorld('search-ui');
  try {
    await checkPage(data, process.env.CRUNCH_BROWSER_PROFILES, home);
  } finally {
    await cleanup();
  }
  console.log('PASS Search UI browser and server closed, isolated profile and data removed');
}
