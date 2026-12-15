// Offline general web search. The dedicated UI job uses the same synthetic transport.
import assert from 'node:assert/strict';
import { searchHost, forModel } from '../server/search/host.js';
import { SiteQueue, resolveTarget } from '../server/search/transport.js';
import { pageUrl } from '../server/search/policy.js';
import { tokensOf } from '../server/search/local.js';
import { discover } from '../server/search/catalog.js';
import { defaultWebProvider, webProvider } from '../server/search/web.js';
import { websiteLookup } from '../server/search/website-index.js';
import locale from '../web/js/locales/extensions.js';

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
  { URL: 'https://host.local/', Title: 'internal' },
  { URL: 'https://127.0.0.1/', Title: 'loopback' },
  { URL: 'https://redirect.example.org/?to=another', Title: 'query' },
  { URL: 'http://insecure.example.org/', Title: 'http' },
  { URL: 'https://site.example.org/login/', Title: 'action' },
  { URL: 'https://note.example.org/', Title: '<img src="never-loaded">' },
  { URL: 'https://second.example.org/', Title: 'private.local' },
];
const ownResults = { results: [
  { url: candidate, title: en + ' | Official site', content: 'hidden-body', engine: custom.engine, engines: [custom.engine] },
] };
const index = { name: custom.engine, enabled: true };
const globalIndex = { provider: 'freeserp', endpoint: 'https://freeserp.ai/api.php' };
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
  const store = { sessions: new Map([[s.id, s], [gm.id, gm]]) };
  const calls = [];
  const routes = new Map([
    [globalIndex.endpoint, json(globalResults)],
    ['https://wiby.me/json/', json(results)],
    [custom.origin + '/config', json({ engines: [index] })],
    [custom.origin + '/search', json(ownResults)],
    [candidate + 'robots.txt', reply('User-agent: *\nAllow: /', 'text/plain')],
    [candidate, reply('<main><h1>Studio</h1><p>Fixture text for the approved page.</p></main>', 'text/html')],
  ]);
  const transport = async (url, options) => {
    calls.push({ url, at: time(), type: options.type, validators: options.validators });
    const route = routes.get(url.origin + url.pathname);
    if (!route) throw new Error('No synthetic response');
    return typeof route === 'function' ? route(options) : route;
  };
  const host = searchHost(store);
  Object.assign(host.resources, { now: time, queue, transport });
  host.now = time;
  const page = (body, session = s) => host.page(session, body);
  const set = (config = { provider: 'wiby' }, session) => page({ action: 'webProvider', ...config }, session);
  const find = (q = ja, extra, session) => page({ action: 'invoke', tool: 'search', args: { source: 'web', q, ...extra } }, session);
  const decide = (notice, allowNetwork = true, session) => page({ action: 'decide', ticket: notice.ticket, allowNetwork }, session);
  const status = (session) => page({ action: 'status' }, session);
  return { host, store, s, gm, calls, routes, page, set, find, decide, status, advance(ms) { now += ms; } };
}

// Exercise the host with the same actor kinds as the adapters, using only synthetic responses.
function actorFixture(kind, permission, turnMode = permission) {
  const fixture = setup();
  const { host, gm, s, store, calls, routes } = fixture;
  const session = kind === 'gm' ? gm : s;
  session.permission = permission;
  const state = host.state(session), ac = new AbortController();
  const actor = { kind, mode: () => turnMode, signal: ac.signal, over: () => false, dispose: () => ac.abort() };
  state.turn = actor;
  const model = (tool, args) => host.model(state, actor, tool, args, ac.signal);
  const deliver = (result) => host.delivery(state, actor, result);
  const status = () => fixture.status(session);
  const page = (body) => fixture.page(body, session);
  const decide = (notice, allow = true) => fixture.decide(notice, allow, session);
  async function direct(tool, args) {
    const answer = model(tool, args);
    // Check for unexpected approval cards before waiting on a response that would need a human.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((await status()).pending.length, 0, [kind, turnMode, tool, 'unexpected confirmation'].join(' '));
    const result = await answer;
    assert.equal((await status()).pending.length, 0);
    return deliver(result);
  }
  return { session, store, calls, routes, model, deliver, direct, status, page, decide, advance: fixture.advance,
    set: (config) => fixture.set(config, session), find: (q, extra) => fixture.find(q, extra, session),
    close: () => host.forget(session.id) };
}

{
  const { calls, find, set, decide, routes, status, s } = setup();
  assert.deepEqual(defaultWebProvider(), globalIndex);
  assert.deepEqual(webProvider({ provider: 'auto', endpoint: candidate }), globalIndex);
  assert.equal(webProvider({ provider: 'off' }), null);
  const first = await find();
  assert.equal(first.status, 'confirmation_required');
  assert.deepEqual(first.notice.web, globalIndex);
  assert.equal(first.notice.host, 'freeserp.ai');
  assert.equal(first.notice.query, ja);
  assert.equal(calls.length, 0);
  assert.equal((await decide(first.notice, false)).status, 'query_not_sent');
  const next = (await find()).notice;
  assert.equal(calls.length, 0);
  const web = await decide(next);
  assert.equal(calls.length, 1);
  assert.deepEqual(next.urls, [calls[0].url.href]);
  assert.deepEqual([...calls[0].url.searchParams], [['q', ja], ['index', 'web'], ['size', '20']]);
  assert.equal(web.status, 'ok');
  assert.equal(web.items[0].url, candidate);
  assert.equal(web.items[0].excerpt, 'Public search excerpt.');
  assert.ok(web.items[0].homepage_hint);
  assert.equal(web.items.length, 5);
  assert.ok(web.items.some(item => item.url === candidate + '#part'));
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
    const notice = (await find(q, { lang: 'en', limit: 1 })).notice;
    assert.equal(notice.query, q);
    assert.equal((await decide(notice)).status, 'ok');
    const { url } = calls.at(-1);
    assert.deepEqual(notice.urls, [url.href]);
    assert.deepEqual([...url.searchParams], [['q', q], ['index', 'web'], ['lang', lang], ['size', '1']]);
  }
  for (const q of ['threading.local', '127。0。0。1', 'host。internal', '試験機．local', 'localhost', '!g word', 'a&b', 'https://example.org']) {
    assert.ok(['web_keywords_only', 'sensitive_input'].includes((await find(q)).status));
  }
  const pending = (await find()).notice;
  await set({ provider: 'off' });
  assert.equal((await decide(pending)).status, 'confirmation_expired');
  assert.equal((await find()).status, 'provider_not_configured');
  assert.deepEqual((await set({ provider: 'auto' })).webProvider, globalIndex);
  s.permission = 'read';
  assert.equal((await find()).status, 'read_mode_denied');
  assert.equal((await find(ja, { source: 'docs' })).status, 'no_match_in_scope');
  assert.equal(calls.length, 5);
  console.log('PASS default web, exact Japanese and English previews, rejection, explicit OFF, READ and no automatic fetch');
}

{
  const { calls, find, decide, routes, status } = setup();
  const search = async (snippet, extra = {}, headers = {}) => {
    const row = { url: candidate, title: 'Public candidate', snippet, content: 'hidden-content',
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
  assert.equal((await search(text)).excerpt, text.slice(0, 140));
  assert.equal((await search('  A   public result.  ')).excerpt, 'A public result.');
  const complete = 'あ'.repeat(138) + '。';
  assert.equal((await search(complete + '🌙')).excerpt, complete);
  for (const invalid of [undefined, null, {}, ' ', '<b>highlight</b>', '&lt;markup&gt;', '［label］（target）',
    '**raw**', 'x\u0000y', 'x\u202ey', 'x\u200dy', 'x\ny', 'x\ty', 'folder/file', 'D:\\fixture', '%2Ftmp',
    'device.local', '試験機。internal', 'password: test', 'IP 127.0.0.1', 'user' + '@' + 'example.invalid', text + ' <tag>',
    text + ' /fixture', text + ' token: test', text + '\u2066', 'a'.repeat(4097)]) {
    assert.ok(!Object.hasOwn(await search(invalid), 'excerpt'));
  }
  for (const tag of ['noai', 'nosnippet', 'noarchive', 'max-snippet: 12']) {
    assert.ok(!Object.hasOwn(await search(text, {}, { 'x-robots-tag': tag }), 'excerpt'));
  }
  assert.ok(!Object.hasOwn(await search(text, { robots: 'nosnippet' }), 'excerpt'));
  assert.ok(!Object.hasOwn(await search(text, { source: { robots: 'noai' } }), 'excerpt'));
  assert.ok(!Object.hasOwn(await search(text, {}, { 'cache-control': 'no-store' }), 'excerpt'));
  assert.ok(calls.every(c => c.type === 'api'));
  assert.doesNotMatch(JSON.stringify(await status()), /公開情報|public result|hidden-/);
  console.log('PASS short unverified snippets, full-value screening, restricted previews and no page or AI delivery');
}

// Compare the original positions of candidates that reach the simulated AI.
async function ranked(q, records, { blocked = true, limit = 10, reviewCount, weak = false } = {}) {
  const { routes, calls, direct, model, status, decide, page, close } = actorFixture('builtin', reviewCount ? 'ask' : 'edit');
  const rows = records.map((record, i) => ({
    url: candidate + 'result-' + (i + 1), ...(typeof record === 'string' ? { title: record } : record),
  }));
  const headers = blocked ? { 'x-robots-tag': 'nosnippet' } : {};
  routes.set(globalIndex.endpoint, reply(JSON.stringify({ ok: true, index: 'web', query: q, results: rows }), 'application/json', 200, headers));
  try {
    const args = { source: 'web', q, limit };
    let result;
    if (reviewCount) {
      const answer = model('search', args);
      const [request] = (await status()).pending;
      assert.equal(request.query, q);
      assert.equal(calls.length, 0);
      const screen = await decide(request);
      assert.equal(screen.items.length, reviewCount);
      assert.ok(screen.items.every(item => !item.verified_body && (!blocked || !item.excerpt)));
      const [review] = (await status()).pending;
      if (weak) {
        assert.equal(screen.status, 'ok');
        assert.equal(screen.match, 'no_match_in_scope');
        assert.equal(review, undefined);
      } else {
        assert.ok(review.share);
        assert.deepEqual(review.items.map(item => item.url), screen.items.slice(0, 3).map(item => item.url));
        await page({ action: 'decide', ticket: review.ticket, allowShare: true });
      }
      result = await answer;
      assert.deepEqual(result.items, review?.items);
    } else result = await direct('search', args);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url.origin + calls[0].url.pathname, globalIndex.endpoint);
    assert.equal(calls[0].url.searchParams.get('q'), q);
    assert.equal(calls[0].url.searchParams.get('size'), String(limit));
    assert.equal(result.status, rows.length && !weak ? 'ok' : 'no_match_in_scope');
    const items = result.items || [];
    assert.ok(items.length <= Math.min(3, limit));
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
  const unsafe = ['http://example.org/', 'https://host.local/', candidate + 'private/info', candidate + '?x=1']
    .map(value => ({ ...binding, site: { type: 'uri', value } }));
  assert.equal(decode().status, 'no_match_in_scope');
  assert.equal(decode(...unsafe).status, 'web_no_safe_results');
  assert.deepEqual(decode(...unsafe, binding, binding, { ...binding, label: { ...binding.label, value: '別名' } }).items,
    [{ name: q, url: candidate, source: 'https://www.wikidata.org/wiki/Q731', via: 'wikidata',
      homepage_hint: false, verified_body: false }]);
  assert.throws(() => probe.candidates({ error: 'failed', results: { bindings: [] } }), /invalid_document/);
  for (const text of ['host.local', '語" }', '語\\u0022', '会話履歴', '語\n語']) assert.throws(() => websiteLookup(text));
  assert.throws(() => webProvider({ provider: 'wikidata' }), /invalid_input/);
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
    assert.equal(run.calls.length, 1);
    assert.deepEqual(run.calls[0].url.searchParams.getAll('q'), [q]);
    const items = result.items || [];
    assert.ok(items.length <= 3 && items.every(item => item.verified_body === false && (item.excerpt || '').length <= 140));
    assert.ok(items.reduce((n, item) => n + Array.from(item.excerpt || '').length, 0) <= 240);
    const output = JSON.stringify(result);
    assert.ok(tokensOf(output) <= budget);
    return { items, screen, result, bytes: Buffer.byteLength(output), estimate: tokensOf(output), calls: run.calls.length };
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
    if (!extra.length) assert.deepEqual(run.result, previous);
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
  const raw = { title: 'Guide', snippet: 'not shared' };
  const mixed = await previewFixture([raw], { ...ask, headers: { 'x-robots-tag': 'nosnippet' } });
  assert.deepEqual(mixed.items.map(i => [i.title, !!i.excerpt]), [['Guide', false], ['pathlib', false]]);
  assert.equal((await previewFixture([raw], { q, limit: 1 })).items.length, 1);
  assert.equal((await previewFixture([], { q: 'HTTP 304', limit: 1 })).items.length, 1);
  const full = await previewFixture(Array(10).fill(raw), ask);
  assert.equal(full.screen.items.length, 10);
  assert.ok(full.items.length === 3 && !full.items.some(i => i.via === 'catalog'));
  for (const [url, status] of [[candidate + '?query', 'web_no_safe_results'], [candidate + 'profiles/info', 'local_only']]) {
    const blocked = await previewFixture([{ url, title: 'Guide' }], { q });
    assert.ok(blocked.result.status === status && !blocked.items.length);
  }
  for (const term of [ja, 'MEGA NOPE 発売日', 'HTTP 429 再試行']) {
    const empty = await previewFixture([], { q: term });
    assert.ok(!empty.items.length && empty.result.status === 'no_match_in_scope');
  }
  const run = actorFixture('gm', 'full');
  try {
    run.routes.set(globalIndex.endpoint, reply('', 'application/json', 403));
    const args = { source: 'web', q };
    assert.equal((await run.direct('search', args)).status, 'not_public');
    run.routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [] }));
    assert.deepEqual((await run.direct('search', args)).items, approved.items);
    assert.equal(run.calls.length, 2);
    const ready = await run.model('search', args);
    run.session.permission = 'read';
    assert.equal(run.deliver(ready).status, 'read_mode_denied');
    assert.equal((await run.direct('search', args)).status, 'read_mode_denied');
    assert.equal(run.calls.length, 3);
  } finally { run.close(); }
  const manual = actorFixture('mcp', 'ask');
  try {
    const args = { q, source: 'web' };
    manual.routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [] }));
    const pending = manual.model('search', args);
    await manual.decide((await manual.status()).pending[0]);
    const review = (await manual.status()).pending[0];
    assert.deepEqual(review.items, approved.items);
    await manual.set({ provider: 'off' });
    assert.equal((await pending).status, 'confirmation_expired');
    assert.equal((await manual.model('search', args)).status, 'provider_not_configured');
    await manual.set({ provider: 'wiby' });
    manual.routes.set('https://wiby.me/json/', json([]));
    assert.equal((await manual.decide((await manual.find(q)).notice)).status, 'no_match_in_scope');
    assert.equal(manual.calls.length, 2);
  } finally { manual.close(); }
  for (const metadata of [{ total: 8 }, { partial: true }, { errors: ['unavailable'] }, { engine_fallback: true }]) {
    const session = actorFixture('builtin', 'edit');
    try {
      session.routes.set(globalIndex.endpoint, json({ ok: true, index: 'web', results: [], ...metadata }));
      const answer = await session.direct('search', { q, source: 'web' });
      assert.ok(answer.status !== 'ok' && !answer.items?.length);
      assert.equal(session.calls.length, 1);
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
  assert.deepEqual(Object.values(metrics).map(row => row.slice(0, 2)), [[1, 1], [2, 1], [3, 3], [3, 3], [1, 0], [3, 3]]);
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
  const variants = [url + '/', url + '/next', url.replace('studio.', 'www.studio.'), url + '#guide', url + '#chapter'];
  const rejected = [url + '?utm_source=fixture', url + '?to=another', url + '/./', candidate + 'inner/../report',
    'https://host.local/report', 'http://studio.example.org/report'];
  const links = await previewFixture([first, ...[...variants, ...rejected].map(link => ({ ...later, url: link }))], { ask: true });
  assert.deepEqual(links.screen.items.map(row => row.url), [url, ...variants]);
  assert.deepEqual(links.items.map(item => item.url), [url, ...variants.slice(0, 2)]);
  assert.ok(!links.items[0].excerpt && !links.screen.items[0].excerpt);
  const unrelated = { ...later, title: '別の発表' };
  const refused = [{ ...later, robots: 'nosnippet' }, { ...later, source: { robots: 'noai' } }];
  for (const row of refused) {
    for (const order of [[row, later], [later, row], [first, row, later]]) {
      const view = await previewFixture(order, { ask: true });
      assert.ok(!view.items[0].excerpt && !view.screen.items[0].excerpt);
    }
  }
  for (const rules of [{ robots: 'nosnippet' }, { headers: { 'x-robots-tag': 'nosnippet' } },
    { headers: { 'cache-control': 'no-store' } }]) {
    assert.ok(!(await previewFixture([first, later], rules)).items[0].excerpt);
  }
  const tail = 'あ'.repeat(140);
  for (const row of [unrelated, { ...later, title: '社外秘' }, { ...later, snippet: tail + ' private message' },
    { ...later, snippet: tail + ' <markup>' }, { ...later, snippet: tail + ' token:' }]) {
    assert.ok(!(await previewFixture([first, row])).items[0].excerpt);
  }
  const guarded = await previewFixture([{ url, snippet: '別の記載です。' }, later]);
  assert.equal(guarded.items[0].title, new URL(url).hostname);
  assert.equal(guarded.items[0].excerpt, '別の記載です。');
  const heading = '案'.repeat(100);
  for (const suffix of ['', '別版']) {
    const clipped = await previewFixture([{ url, title: heading }, { ...later, title: heading + suffix }]);
    assert.ok(!clipped.items[0].excerpt);
  }
  assert.ok(!(await previewFixture([{ ...first, snippet: '<markup>' }, later])).items[0].excerpt);
  const query = 'ユラホシナ';
  const base = [{ title: '資料' }, { title: '一覧' }, { title: '催し' }, first];
  const find = entry => discovery(query, [...base, { ...later, ...entry }], { blocked: false });
  assert.equal((await find({ snippet: '案内。' + query }))[0], 4);
  for (const entry of [{ snippet: tail + query }, { snippet: 'a '.repeat(25) + query },
    { snippet: query, robots: 'noai' }, { snippet: query, title: '別の発表' }]) assert.deepEqual(await find(entry), []);
  console.log('PASS exact source enrichment only, independent anchors, conflicts, prior restrictions and unsafe suffixes');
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
  assert.equal(joined.items[0].excerpt, complete);
  const fact = '受付は終了しました。';
  const unchanged = await previewFixture([{ title: '受付は終了', snippet: fact }]);
  assert.equal(unchanged.items[0].excerpt, fact);
  const indivisible = '観察'.repeat(65) + 'は中止です。';
  const dense = await previewFixture(records.map(({ title }) => ({ title, snippet: indivisible })));
  assert.equal(dense.items.length, 3);
  assert.deepEqual(dense.items.flatMap(item => item.excerpt || []), [indivisible]);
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
  assert.ok(edge.items.every(item => !item.excerpt || item.excerpt === marked));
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
  assert.deepEqual(counts, [0, 0, 0, 1, 0]);
  const lead = '案内を確認できます。';
  for (const [snippet, expected] of [
    [lead + '参加条件'.repeat(31) + 'の対象外です。', undefined],
    ['The event is open to ' + 'all visitors '.repeat(12) + 'except on Sundays.', undefined],
    ['入場料は1200円です。', '入場料は1200円です。'],
    ['必ず開催するとは限りません。', '必ず開催するとは限りません。'],
    [lead + '案'.repeat(150) + ' private message', undefined],
  ]) {
    const records = [{ title: '案内', snippet }];
    const approved = await previewFixture(records, { ask: true });
    assert.equal(approved.items[0].excerpt, expected);
    assert.deepEqual((await previewFixture(records)).items, approved.items);
  }
  assert.deepEqual(await discovery('SMTP 421', ['SMTP 統計 421件', 'SMTP 421件', 'SMTP: 421', '421 SMTP']), [3, 4]);
  assert.deepEqual(await discovery('HTTP 503', ['HTTP 5030', 'HTTP 500', 'HTTP 503 Service Unavailable']), [3]);
  const leads = [{ title: '本日のニュース', snippet: '夜市の出店案内' }, { title: '速報' }, { title: '夜市の予定' }];
  const options = { q: '夜市 最新情報', ask: true, headers: { 'x-robots-tag': 'nosnippet' } };
  const filtered = await previewFixture(leads, options);
  assert.equal(filtered.screen.items.length, 3);
  assert.deepEqual(filtered.items.map(item => item.title), ['夜市の予定']);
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
    ['風'.repeat(129) + '本日開催します。ただし本日は中止です。', undefined],
    [open + ' However, the venue is closed.', undefined],
    [open + ' The venue is closed today.', undefined],
    ['海'.repeat(128) + '通常営業です。本日は臨時休業です。', undefined],
    [long + hours, hours],
    [long + 'ただし受付は午後三時です。', undefined],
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
  for (const snippet of ['HTTP://503', 'HTTP/1.1 503 /fixture', 'HTTP/1.1 503 private message']) {
    assert.deepEqual(await discovery(options.q, [{ title: '資料', snippet }], { blocked: false }), []);
  }
  assert.deepEqual(await discovery(options.q, [{ title: '資料', snippet: titles[0] }]), []);
  assert.deepEqual(await discovery('HTTP 404', ['HTTP/2 404 Not Found', '404 Not Found — HTTP', 'HTTP/2404',
    'HTTP 4040', 'HTTP フォーム 全404件', 'HTTP 403', 'HTTP 404.2']), [1, 2]);
  const colon = await previewFixture([{ title: 'http: 404' }], { q: 'HTTP 404', ask: true });
  assert.equal(colon.items[0].title, 'http: 404');
  const invalid = ['HTTP:503', 'HTTP: 503件', 'HTTP: 5030', 'HTTP: 403', 'HTTP: 503 private message',
    'HTTP: 503 https://example.org/', 'http://example.org/503', 'HTTP: 503' + ' '.repeat(145) + 'https://example.org/',
    'HTTP: 503\u200b', 'HTTP: 503\n', ' HTTP: 503', 'HTTP:  503', 'ＨＴＴＰ： ５０３', 'HTTP: 50', 'HTTPS: 503'];
  for (const value of invalid) {
    const rows = [{ title: value }, { title: '資料', snippet: value }];
    assert.deepEqual(await discovery(options.q, rows, { blocked: false }), []);
  }
  assert.deepEqual(await discovery(options.q, [{ title: '資料', snippet: 'HTTP: 503', robots: 'nosnippet' },
    { title: 'HTTP: 503', url: candidate + 'profiles/info' }], { blocked: false }), []);
  await previewFixture([{ title: 'HTTP: 503' }], { ...options, deny: true });
  assert.deepEqual({ ok, counts }, { ok: cases.map(() => true), counts: titles.map(() => 1) });
  console.log('PASS whole qualifications, independent later sentences and status formats');
}

// Each fixture models one provider response, including its language and page size.
// Compare positions in the original index, not positions after client-side filtering.
async function discovery(q, records, { blocked = true, args = {}, readAt, within, expectedParams } = {}) {
  const { routes, calls, direct, close } = actorFixture('builtin', 'edit');
  const rows = records.map((row, i) => ({
    url: candidate + 'news-' + (i + 1), ...(typeof row === 'string' ? { title: row } : row),
  }));
  routes.set(globalIndex.endpoint, () => {
    const params = calls.at(-1).url.searchParams;
    const results = rows.filter(row => !params.has('lang') || !row.lang || row.lang === params.get('lang'))
      .slice(0, Number(params.get('size')));
    return reply(JSON.stringify({ ok: true, index: 'web', query: q, results }), 'application/json', 200,
      blocked ? { 'x-robots-tag': 'nosnippet' } : {});
  });
  try {
    const result = await direct('search', { source: 'web', q, ...args });
    assert.equal(calls.length, 1);
    const url = calls[0].url;
    assert.equal(url.origin + url.pathname, globalIndex.endpoint);
    assert.deepEqual(url.searchParams.getAll('q'), [q]);
    if (expectedParams) assert.deepEqual([...url.searchParams], [['q', q], ['index', 'web'], ...expectedParams]);
    assert.ok(['ok', 'no_match_in_scope'].includes(result.status));
    const items = result.items || [];
    assert.ok(items.length <= 3 && items.every(item => item.verified_body === false && (!blocked || !item.excerpt)));
    const order = items.map(item => rows.findIndex(row => row.url === item.url) + 1);
    if (readAt) {
      const link = items[order.indexOf(readAt)];
      assert.ok(link);
      const body = '<main><p>' + '案内文です。'.repeat(80) + '</p><h2>概要</h2><p>公開日は四月です。</p></main>';
      const robots = new URL('/robots.txt', link.url).href;
      routes.set(robots, reply('User-agent: *\nAllow: /', 'text/plain'));
      routes.set(link.url, reply(body, 'text/html'));
      const read = await direct('read', { url: link.url, q: within });
      assert.equal(read.status, 'ok');
      assert.ok(read.items.some(item => item.url === link.url && item.verified_body && item.excerpt.includes('四月')));
      assert.deepEqual(calls.slice(1).map(c => c.url.href), [robots, link.url]);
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
  assert.equal(models.screen.items.length, 4);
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
      'QZ–950 private message', 'QZ – 950'].map(title => ['QZ-950', title, false]),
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
  const hidden = { url: candidate, title: '星空 公式サイト confidential' };
  assert.deepEqual(await ranked('星空', [...other, hidden]), [1, 2, 3]);
  assert.deepEqual(await ranked('星空', [...other, { url: candidate, title: '星空 公式サイト' }]), [4, 1, 2]);
  const cover = '星空 公式' + '空'.repeat(95);
  for (const title of [cover, cover + ' 非公式']) {
    assert.deepEqual(await ranked('星空', [...other, { url: candidate, title }]), [1, 2, 3]);
  }
  const clippedModel = '案'.repeat(95) + 'QZ950';
  for (const title of [clippedModel, clippedModel + '0', '案'.repeat(95) + 'ＱＺ９５００']) {
    assert.deepEqual(await discovery('QZ950', [...other, title]), []);
  }
  assert.equal((await discovery('日本語 HTTP cache', [...other, 'Cache for HTTP 日本語']))[0], 4);
  const q = '夜空工房 ミツハルナ';
  const rows = ['夜空工房 新着', '夜空工房 発表', '夜空工房 案内'];
  const possible = { title: '夜空工房 資料', snippet: 'ミツハルナの資料' };
  assert.deepEqual(await ranked(q, [...rows, possible], { blocked: false, reviewCount: 4 }), [4, 1, 2]);
  assert.deepEqual(await ranked(q, [...rows, possible], { weak: true }), []);
  for (const data of [
    { robots: 'nosnippet' }, { source: { robots: 'noai' } }, { snippet: 'ミツハルナ confidential' },
    { snippet: '案内'.repeat(70) + 'ミツハルナ' }, { snippet: '別件', title: q + ' confidential' },
    { snippet: '別件', url: candidate + 'ミツハルナ' }, { snippet: '別件', site: { summary: q } },
  ]) assert.deepEqual(await ranked(q, [...rows, { ...possible, ...data }], { blocked: false, weak: true }), []);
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
  assert.equal(view.calls.length, 1);
  assert.equal(view.calls[0].url.href, displayed.href);
  assert.equal(screen.items.length, 10);
  assert.equal(screen.items[0].url, leads[17].url);
  const bounded = (await view.find(name, { lang: 'ja', limit: 2 })).notice;
  assert.deepEqual([...new URL(bounded.urls[0]).searchParams], [['q', name], ['index', 'web'], ['lang', 'ja'], ['size', '2']]);
  await view.decide(bounded, false);
  const past = (await view.find('2020年の最新情報')).notice;
  assert.ok(!new URL(past.urls[0]).searchParams.has('fresh'));
  await view.decide(past, false);
  assert.equal(view.calls.length, 1);
  const empty = json({ ok: true, index: 'web', results: [] });
  for (const [reason, kind] of [['no_match_in_scope', 'empty'], ['timeout', 'slow'], ['not_public', 'forbidden'],
    ['unavailable', 'fallback'], ['web_no_safe_results', 'unsafe'], ['local_only', 'protected']]) {
    const run = actorFixture('builtin', 'edit');
    run.routes.set(globalIndex.endpoint, () => {
      if (kind === 'slow') run.advance(31000);
      if (kind === 'forbidden') return reply('', 'application/json', 403);
      if (kind === 'fallback') return json({ ...globalResults, engine_fallback: true });
      if (kind === 'unsafe' || kind === 'protected') {
        const path = kind === 'unsafe' ? 'private/info' : 'profiles/info';
        return json({ ok: true, index: 'web', results: [{ title: name, url: candidate + path }] });
      }
      return empty;
    });
    const answer = await run.direct('search', { q: name, source: 'web' });
    assert.equal(answer.status, reason);
    assert.ok(!answer.items);
    assert.equal(run.calls.length, 1);
    assert.equal(run.calls[0].url.searchParams.get('q'), name);
    run.close();
  }
  console.log('PASS disclosed one-shot pool, explicit limits, recency, no retry on empty, timeout, refusal, fallback or local-only');
}

{
  const q = 'ホシルーク';
  const other = ['ホシルークス', 'ホシルーク2', 'ルークの紹介'];
  const actual = {
    kana: await ranked(q, [...other, '新ホシルート', '新発売「ﾎｼﾙｰｸ」'], { reviewCount: 5 }),
    model: await ranked('ＱＺ９５０', ['QZ9500', 'QZ950-Pro', 'AQZ950', '仕様 Qz950']),
    latin: await ranked('SkyLunex', ['Skylunexpert', 'XSkylunex', '別製品', 'ＳＫＹＬＵＮＥＸ 入門']),
  };
  assert.deepEqual(actual, { kana: [5, 1, 2], model: [4], latin: [4, 1, 2] });
  assert.deepEqual(await ranked(q, [...other, q + 'の使い方', q]), [4, 5, 1]);
  assert.deepEqual(await ranked(q, [...other, q], { limit: 2 }), [4, 1]);
  assert.deepEqual(await ranked('QZ-950', ['QZ-950X', 'QZ-950.2', 'QZ-950_1', 'qz-950']), [4]);
  assert.deepEqual(await ranked(q, [
    { url: 'https://fans.example.org/', title: q + ' 非公式' }, ...other, { url: candidate, title: q + ' 公式サイト' },
  ]), [5, 1, 2]);
  const same = [1, 2, 3];
  assert.deepEqual(await ranked(q, []), []);
  assert.deepEqual(await ranked(q, [q, q, q, { title: q, snippet: q }], { blocked: false }), same);
  assert.deepEqual(await ranked(q, [...other, 'ホシルークPro', 'ミニホシルーク'], { weak: true }), []);
  assert.deepEqual(await ranked('SkyLunex', [...other, 'SkyLunexé', 'SkyLunex\u2011Pro']), same);
  assert.deepEqual(await ranked(q, [...other, { title: '案内', url: candidate + q },
    { url: candidate, title: q + ' 公式 confidential' }, { title: 'あ'.repeat(100) + q },
    { title: '案内', snippet: q, robots: 'nosnippet' }, { title: '別製品', snippet: q }], { blocked: false }), [8, 1, 2]);
  for (const word of ['カメラ', 'HTTP', '2026', 'ひらがなのみ']) {
    assert.deepEqual(await ranked(word, [...other, word]), same);
  }
  for (const config of [{ provider: 'wiby' }, custom]) {
    const { set, find, routes, decide } = setup();
    await set(config);
    const rows = [...other, q].map((title, i) => ({ title, url: candidate + 'item-' + i }));
    routes.set('https://wiby.me/json/', json(rows.map(row => ({ Title: row.title, URL: row.url }))));
    routes.set(custom.origin + '/search', json({ results: rows.map(row => ({ ...row, engine: custom.engine })) }));
    const result = await decide((await find(q)).notice);
    assert.deepEqual(result.items.map(item => item.url), rows.map(row => row.url));
  }
  console.log('PASS single product names favor exact shared titles, preserving ties, short queries and other providers');
}

{
  const q = '夜空工房 ホシルーク';
  const other = ['夜空工房 ホシルート', '夜空工房 新製品', '夜空工房 ホシルーム'];
  const shorter = [...other, 'ルーク 使い方', '夜空工房 ホシ', '夜空工房 ルークス', '夜空工房 ルーク'];
  const rows = shorter.map(title => ({ title, snippet: '商品案内' }));
  rows.push({ url: 'http://insecure.example.org/' }, { url: 'https://host.local/' }, { url: candidate + '?extra' });
  const actual = {
    complete: await ranked(q, [...other, '夜空工房 ルーク', 'ﾎｼﾙｰｸ　夜空工房']),
    shorter: await ranked('ホシルーク　夜空工房', rows),
    latin: await ranked('Skylit ARC 7', ['Skylit archives', 'Skylit Arcadia 70', 'Skylit Arch 17', 'ＡＲＣ ７  SKYLIT']),
  };
  assert.deepEqual(actual, { complete: [5, 4, 1], shorter: [7, 4, 1], latin: [4, 1, 2] });
  assert.deepEqual(await ranked('ホシルーク　夜空工房', rows, { reviewCount: 7 }), actual.shorter);
  const hidden = rows.slice();
  hidden[3] = { title: '夜空工房 一覧', snippet: 'ルーク 使い方' };
  hidden[6] = { title: '夜空工房 情報', snippet: '商品案内', url: candidate + 'ルーク' };
  assert.deepEqual(await ranked('ホシルーク　夜空工房', hidden, { reviewCount: 7, weak: true }), []);
  console.log('PASS ASK and EDIT share the same top three of seven safe URLs from ten records, only visible names affect rank');
  assert.deepEqual(await ranked(q, [...other, 'ルーク 特集', '月', '星', 'ルーク 情報']), [4, 7, 1]);
  assert.deepEqual(await ranked(q, [...other, '夜空工房 ホシルーク'], { limit: 2 }), [4, 1]);
  assert.deepEqual(await ranked(q, [...other, 'ほしるーく 新着']), [4, 1, 2]);
  assert.deepEqual(await ranked(q, [...other, '夜空工房 ホシ', '夜空工房 ルークス', '夜空工房 ホシルークス'], { weak: true }), []);
  const kanaOnly = ['カサネ 案内', 'カサネ ルーム', 'カサネ ホシルート', 'ルークの紹介', 'ｶｻﾈﾎｼﾙｰｸ'];
  assert.deepEqual(await ranked('ホシルーク　カサネ', kanaOnly), [5, 4, 1]);
  assert.deepEqual(await ranked('カサネ・ホシルーク', kanaOnly), [5, 4, 1]);
  assert.deepEqual(await ranked('Skylit ARC 7', ['Skylit libraries', 'Skylit arch', 'Skylit 70', 'ARC7 Skylit']), [4, 1, 2]);
  assert.deepEqual(await ranked('Skylit ARC7', ['Skylit tools', 'Skylit ARC70', 'Skylit Arc', 'Skylit ARC 7']), [4]);
  console.log('PASS compound web queries rank distinct full and partial title matches before the AI limit without snippets');
}

{
  const q = 'Skylit Orbit';
  const other = ['Skylit one', 'Skylit two', 'Skylit three'];
  const check = (last, blocked = false) => ranked(q, [...other, { title: 'Skylit four', ...last }], { blocked });
  const untouched = [1, 2, 3];
  assert.deepEqual(await check({ snippet: q }), [4, 1, 2]);
  assert.deepEqual(await check({ snippet: q }, true), untouched);
  for (const last of [
    { url: candidate + 'orbit' }, { site: { summary: q }, ai_summary: q, content: q },
    { snippet: q, robots: 'nosnippet' }, { snippet: q, source: { robots: 'noai' } },
    { snippet: q + ' <b>hidden</b>' }, { snippet: q + '\u202e' }, { snippet: q + ' private message' },
    { snippet: 'x '.repeat(25) + q }, { snippet: 'あ'.repeat(140) + q },
    { title: 'Skylit ' + 'あ'.repeat(100) + ' Orbit' }, { title: q + ' confidential' },
    { url: candidate + 'private/info', title: q }, { url: 'https://skylit-orbit.example.org/', title: '<i>title</i>' },
  ]) assert.deepEqual(await check(last), untouched);
  // An uncut match can now displace filler. If the two preceding matches
  // already use the entire allowance, the hidden fourth excerpt cannot rank.
  const long = { title: q, snippet: 'あ'.repeat(140) };
  const tail = ['Skylit three', { title: 'Skylit four', snippet: 'Orbit' }];
  assert.deepEqual(await ranked(q, [long, long, ...tail], { blocked: false }), [1, 2, 4]);
  const full = { title: 'Skylit', snippet: 'Orbit ' + 'あ'.repeat(114) };
  assert.deepEqual(await ranked(q, [full, full, ...tail], { blocked: false }), untouched);
  console.log('PASS ranking ignores URL matches, unshared fields, restricted or unsafe snippets and text beyond the sharing budget');
}

{
  const none = [1, 2, 3];
  assert.deepEqual(await ranked('星空 観察', []), []);
  assert.deepEqual(await ranked('Skylit rare name', Array(10).fill('Skylit catalog')), none);
  assert.deepEqual(await ranked('星空 観察', ['雨', '月', '山', '雲']), none);
  assert.deepEqual(await ranked('星空 観察', ['星空 観察', '観察と星空', '星空 星空 観察', '観察 星空']), none);
  assert.deepEqual(await ranked('星空', ['雨', '月', '山', '星空']), none);
  assert.deepEqual(await ranked('HTTP cache', ['HTTP', 'HTTP uncached', 'HTTP cacheable', 'CACHE for HTTP']), [4, 1, 2]);
  // C++ occurs in fewer titles than vector. The longer word alone must not score.
  assert.deepEqual(await ranked('C++ vector', ['C vector', 'vector C#', 'vectorization in C++', 'vector in C++']), [4, 3, 1]);
  assert.deepEqual(await ranked('C++ vector', ['C vector', 'vector C#', 'vectorization in C', 'vector in C++']), [4, 1, 2]);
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
  const { calls, find, decide, routes } = setup();
  for (const [response, code] of [
    [json({ ...globalResults, engine_fallback: true }), 'unavailable'],
    [json({ ...globalResults, index: 'sites' }), 'invalid_document'],
    [json({ ...globalResults, query: 'unrelated' }), 'invalid_document'],
    [json({ ...globalResults, results: [{ url: candidate, source: { index: 'FreeSerp Main' } }] }), 'invalid_document'],
    [json({ ...globalResults, results: [{ url: candidate, source_index: 'sites', snippet: 'hidden-summary' }] }), 'invalid_document'],
    [json({ ...globalResults, results: [] }), 'no_match_in_scope'],
    [json({ ...globalResults, results: [{ url: 'https://host.local/' }] }), 'web_no_safe_results'],
    [json({ ok: false, error: 'hidden-detail' }), 'unavailable'],
    [reply('', 'text/plain', 302, { location: 'https://wiby.me/json/' }), 'redirect_denied'],
    [reply('', 'text/plain', 503, { 'retry-after': '120' }), 'rate_limited'],
  ]) {
    routes.set(globalIndex.endpoint, response);
    const before = calls.length;
    const result = await decide((await find()).notice);
    assert.equal(result.status, code);
    assert.equal(calls.length, before + 1);
    assert.equal(calls.at(-1).url.origin + calls.at(-1).url.pathname, globalIndex.endpoint);
    assert.ok(!result.items?.length);
    assert.doesNotMatch(JSON.stringify(result), /hidden-/);
  }
  console.log('PASS no site-profile fallback, retries or provider changes when general web search fails');
}

{
  const { page, calls, routes, status, decide, find } = setup();
  const anonymous = { 'set-cookie': ['discard-this-cookie'], 'cache-control': 'public, max-age=300' };
  const robots = candidate + 'robots.txt';
  const rules = 'User-agent: *\nDisallow: /restricted';
  const article = '<title>Public page</title><main><p>Public fixture text and an optional cookie notice.</p></main>' +
    '<footer>このサイトではCookieを使用しています。20歳未満の飲酒は禁止されています。</footer>';
  const ask = (url = candidate, save = 'none') => page({ action: 'invoke', tool: 'read', args: { url, save } });
  const read = async () => decide((await ask()).notice);
  const results = await decide((await find()).notice);
  const selected = await ask(results.items[0].url);
  assert.equal(selected.status, 'confirmation_required');
  assert.deepEqual(selected.notice.urls, [candidate]);
  assert.ok(!selected.notice.query && !selected.notice.save && selected.notice.unregistered);
  assert.equal((await ask(candidate, 'session')).status, 'storage_denied');
  assert.equal(calls.length, 1);
  routes.set(robots, reply(rules, 'text/plain', 200, anonymous));
  routes.set(candidate, reply(article, 'text/html', 200, anonymous));
  for (const notice of [selected.notice, (await ask()).notice]) {
    const result = await decide(notice);
    assert.equal(result.status, 'ok');
    assert.equal(result.saved, false);
    assert.equal(result.source.url, candidate);
    assert.match(result.hits[0].text, /Public fixture/);
    assert.equal(result.hits[0].shareLimit, 0);
    assert.doesNotMatch(JSON.stringify(result), /discard-this-cookie/);
  }
  assert.deepEqual(calls.slice(1).map(c => c.url.href), [robots, candidate, robots, candidate]);
  assert.ok(calls.every(c => !Object.keys(c.validators).length));
  assert.equal((await status()).library.length, 0);
  assert.doesNotMatch(JSON.stringify(await status()), /discard-this-cookie|Public fixture|studio\.example/);
  const denied = await decide((await ask(candidate + 'restricted')).notice);
  assert.equal(denied.status, 'robots_denied');
  assert.equal(calls.at(-1).url.href, robots);
  for (const header of [
    { 'cache-control': 'private, max-age=0' }, { 'www-authenticate': 'challenge' },
    { 'proxy-authenticate': 'challenge' }, { 'authentication-info': 'challenge' },
    { 'proxy-authentication-info': 'challenge' }, { 'set-cookie2': 'unknown' },
    { vary: 'Accept-Encoding, Cookie' }, { vary: 'Authorization' }, { vary: '*' },
    { 'content-disposition': 'attachment' }, { 'cf-mitigated': 'challenge' },
  ]) {
    routes.set(candidate, reply(article, 'text/html', 200, { ...anonymous, ...header }));
    assert.equal((await read()).status, 'not_public');
  }
  for (const code of [401, 403, 407]) {
    routes.set(candidate, reply(article, 'text/html', code));
    assert.equal((await read()).status, 'not_public');
  }
  routes.set(candidate, reply(article, 'text/html', 200, { ...anonymous, 'x-robots-tag': 'nosnippet' }));
  assert.equal((await read()).status, 'use_denied');
  routes.set(candidate, reply(article, 'text/html', 200, { ...anonymous, 'content-signal': 'ai-input=no' }));
  assert.equal((await read()).status, 'use_denied');
  routes.set(candidate, reply('', 'text/html', 302, { location: 'https://other.example.org/' }));
  assert.equal((await read()).status, 'redirect_denied');
  routes.set(candidate, reply('', 'text/html', 302, { ...anonymous, location: candidate }));
  assert.equal((await read()).status, 'not_public');
  routes.set(robots, reply(rules, 'text/plain', 200, { ...anonymous, vary: 'Cookie' }));
  const before = calls.length;
  assert.equal((await read()).status, 'not_public');
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).url.href, robots);
  console.log('PASS approved one-off cookie-free reads, no reuse, robots, restricted headers, statuses and redirects');
}

{
  const { page, routes, calls, decide, status, model, close } = actorFixture('builtin', 'ask');
  const headers = {
    'cache-control': 'public, max-age=600', etag: '"preference"',
    'set-cookie': ['lang=ja; Path=/; Secure; SameSite=Lax', 'theme=light; Path=/; Expires=Wed, 09 Jun 2027 10:18:14 GMT'],
    'x-robots-tag': 'max-snippet: 12',
  };
  const body = '<title>Public information</title><main>Public facts about the example.</main>';
  for (const large of [false, true]) {
    // Exercise both the in-process parser and its isolated worker.
    routes.set(candidate, reply((large ? '<!--' + ' '.repeat(100000) + '-->' : '') + body, 'text/html', 200, headers));
    const answer = model('read', { url: candidate });
    const request = (await status()).pending[0];
    assert.ok(!request.save && !request.share);
    const screen = await decide(request);
    assert.equal(screen.status, 'ok');
    assert.equal(screen.saved, false);
    assert.equal(screen.hits[0].shareLimit, 12);
    const review = (await status()).pending[0];
    assert.ok(review.share && review.ticket !== request.ticket);
    assert.deepEqual(review.items, [{ title: 'Public information', url: candidate, excerpt: 'Public facts', verified_body: true }]);
    assert.doesNotMatch(JSON.stringify([screen, review]), /lang=ja|theme=light|preference/);
    await page({ action: 'decide', ticket: review.ticket, allowShare: !large });
    const result = await answer;
    if (large) assert.deepEqual(result, { status: 'local_only', network: true });
    else assert.deepEqual(result.items, review.items);
  }
  assert.deepEqual(calls.map(c => c.type), ['robots', 'page', 'robots', 'page']);
  assert.ok(calls.every(c => !Object.keys(c.validators).length));
  assert.equal((await status()).library.length, 0);
  const jaText = '星空観察の受付は夕方からです。';
  routes.set(candidate, reply('<title>公開案内</title><main>' + jaText + '</main>', 'text/html', 200, headers));
  const answerJa = model('read', { url: candidate, q: '星空観察' });
  const noticeJa = (await status()).pending[0];
  assert.ok(!noticeJa.query);
  assert.equal((await decide(noticeJa)).status, 'ok');
  assert.deepEqual(calls.slice(-2).map(c => c.url.href), [candidate + 'robots.txt', candidate]);
  const reviewJa = (await status()).pending[0];
  assert.deepEqual(reviewJa.items, [{ title: '公開案内', url: candidate, excerpt: jaText.slice(0, 12), verified_body: true }]);
  assert.equal((await page({ action: 'decide', ticket: reviewJa.ticket, allowShare: true })).shared, true);
  assert.deepEqual((await answerJa).items, reviewJa.items);
  for (const extra of [
    { 'cache-control': '' }, { 'cache-control': 'public, no-store' }, { 'cache-control': 'public, no-cache' },
    { 'set-cookie': ['session=fixture'] }, { 'set-cookie': ['lang=ja', 'visitor=fixture'] },
    { 'set-cookie': ['lang=ja; Path=/, visitor=fixture'] }, { 'set-cookie': ['lang=ja; id=fixture'] },
    { 'set-cookie': ['lang=ja; HttpOnly'] }, { 'set-cookie': ['lang=unknown'] }, { vary: 'X-Visitor' },
    { 'x-robots-tag': 'noarchive' },
  ]) {
    routes.set(candidate, reply(body, 'text/html', 200, { ...headers, ...extra }));
    const answer = model('read', { url: candidate });
    const result = await decide((await status()).pending[0]);
    assert.equal(result.status, 'ok');
    assert.equal(result.saved, false);
    assert.equal(result.hits[0].shareLimit, 0);
    assert.equal((await status()).pending.length, 0);
    assert.deepEqual(await answer, { status: 'local_only', network: true });
  }
  assert.equal((await status()).library.length, 0);
  assert.doesNotMatch(JSON.stringify(await status()), /lang=ja|theme=light|visitor=fixture|Public facts|星空観察/);
  close();
  console.log('PASS ASK public preference cookie, separate excerpt approval, no retention, identification and policy exclusions');
}

{
  const { page, decide, routes, calls } = setup();
  const read = async (url = candidate, save = 'none') => {
    const r = await page({ action: 'invoke', tool: 'read', args: { url, save } });
    return page({ action: 'decide', ticket: r.notice.ticket, allowNetwork: true, allowSave: save === 'session' });
  };
  const gate = { 'set-cookie': ['discard-this-cookie'] };
  for (const prompt of [
    '<form><input type="password"></form>', '<form action="/login"></form>', '<title>Sign in required</title>',
    '<title>年齢確認</title>', '<div id="age-gate"></div>', '<dialog>あなたは<b>２０</b>歳以上ですか？</dialog>',
    '<h1>年齢確認</h1>', '<div role="dialog"><b>年齢認証</b></div>', '<p>You must be 20 or older.</p>',
    '<form>年齢を確認してください</form>', '<script src="/js/age_check.js"></script>',
    '<div role="dialog" aria-label="同意が必要です"></div>', '<p>同意して続行</p>',
    '<dialog>Enable cookies to continue</dialog>', '<div>Cookieを有効にしてください</div>',
    '<p>Cookies must be enabled.</p>', '<dialog>Please accept all cookies to proceed</dialog>',
    '<title>Just a moment</title>', '<p>Verify you are human</p>', '<div class="cookie-wall"></div>',
  ]) {
    routes.set(candidate, reply(prompt + '<main>Do not extract this protected article.</main>', 'text/html', 200, gate));
    const result = await read();
    assert.equal(result.status, 'not_public');
    assert.ok(!result.hits && !result.source);
    assert.doesNotMatch(JSON.stringify(result), /discard-this-cookie|protected article/);
  }
  routes.set(candidate, reply('Cookies are required', 'text/plain', 200, gate));
  assert.equal((await read()).status, 'not_public');
  const chapter = 'https://docs.python.org/3/library/pathlib.html';
  routes.set('https://docs.python.org/robots.txt', reply('User-agent: *\nAllow: /', 'text/plain'));
  routes.set(chapter, reply('<main>Test chapter</main>', 'text/html', 200, gate));
  assert.equal((await read(chapter, 'session')).status, 'not_public');
  const crawl = await page({ action: 'invoke', tool: 'crawl', args: { url: chapter, depth: 0 } });
  assert.equal((await decide(crawl.notice)).status, 'not_public');
  assert.ok(calls.every(c => ['robots', 'page'].includes(c.type)));
  console.log('PASS login, age, consent, cookie and challenge gates including overlays, no relaxation for save or crawl');
}

{
  const { host, page, s, routes, advance } = setup();
  const read = async (url = candidate, save = 'none') => {
    const r = await page({ action: 'invoke', tool: 'read', args: { url, save } });
    return page({ action: 'decide', ticket: r.notice.ticket, allowNetwork: true, allowSave: save === 'session' });
  };
  for (const [html, headers, cap] of [
    ['<meta name="robots" content="max-snippet:8">', { 'x-robots-tag': 'max-snippet:12' }, 8],
    ['<div data-nosnippet>Restricted.</div>', {}, 0],
    ['', { 'cache-control': 'no-store' }, 0],
    ['', { 'x-robots-tag': 'noarchive' }, 0],
    ['', { 'x-robots-tag': 'max-snippet:unknown' }, 0],
  ]) {
    routes.set(candidate, reply(html + '<main>Document content.</main>', 'text/html', 200, headers));
    const response = await read();
    assert.equal(response.status, 'ok');
    assert.equal(response.hits[0].shareLimit, cap);
  }
  const path = 'https://docs.python.org/3/library/pathlib.html';
  const headers = { etag: '"chapter"', 'cache-control': 'max-age=1' };
  routes.set('https://docs.python.org/robots.txt', reply('User-agent: *\nAllow: /', 'text/plain'));
  routes.set(path, reply('<meta name="robots" content="max-snippet:12"><main>Chapter text here</main>', 'text/html', 200, headers));
  const first = await read(path, 'session');
  assert.equal(first.hits[0].shareLimit, 12);
  for (const limit of [5, 30]) {
    advance(5000);
    routes.set(path, reply('', 'text/html', 304, { ...headers, 'x-robots-tag': 'max-snippet:' + limit }));
    const next = await read(path, 'session');
    assert.equal(next.collection, first.collection);
    assert.equal(next.hits[0].shareLimit, 5);
  }
  advance(5000);
  routes.set(path, reply('', 'text/html', 304, { ...headers, 'set-cookie': ['lang=ja'], 'cache-control': 'public' }));
  assert.equal((await read(path, 'session')).status, 'not_public');
  assert.equal((await page({ action: 'status' })).library.length, 0);
  host.forget(s.id);
  console.log('PASS document excerpt restrictions, most restrictive limit and revalidation of cached text');
}

{
  const { host, s, gm, calls, page, set, find, decide, status } = setup();
  assert.equal((await find(ja, { source: 'auto' })).status, 'no_match_in_scope');
  assert.equal((await set()).status, 'web_configured');
  const independent = (await find(ja, {}, gm)).notice;
  assert.deepEqual(independent.web, globalIndex);
  assert.equal((await decide(independent, false, gm)).status, 'query_not_sent');
  assert.equal((await find(ja, { source: 'auto', related: true })).status, 'no_match_in_scope');
  const first = (await find()).notice;
  assert.equal(first.host, 'wiby.me');
  assert.equal(first.web.endpoint, 'https://wiby.me/json/');
  assert.equal(first.query, ja);
  assert.equal((await decide(first, false)).status, 'query_not_sent');
  assert.equal((await decide(first)).status, 'confirmation_expired');
  const next = (await find()).notice;
  assert.equal((await decide(next, true, gm)).status, 'confirmation_expired');
  assert.equal(calls.length, 0);
  const web = await decide(next);
  assert.equal(web.status, 'ok');
  assert.equal(web.sent_query, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.origin + calls[0].url.pathname, next.web.endpoint);
  assert.deepEqual([...calls[0].url.searchParams], [['q', ja]]);
  assert.deepEqual(calls[0].validators, {});
  assert.equal(web.items.length, 5);
  assert.ok(web.items.some(item => item.url === candidate + '#part'));
  assert.equal(web.items[0].url, candidate);
  assert.equal(web.items.filter(i => i.homepage_hint).length, 1);
  assert.ok(web.items.every(i => !i.verified_body && i.source === next.web.endpoint && i.via === 'wiby'));
  assert.doesNotMatch(JSON.stringify(web), /hidden-|never-loaded|private\.local|loopback|internal/);
  assert.deepEqual(forModel(web), { status: 'local_only', network: true });
  assert.deepEqual(forModel({ ...web, network: false }), { status: 'local_only', network: false });
  const read = (save) => page({ action: 'invoke', tool: 'read', args: { url: web.items[0].url, q: 'Fixture', save } });
  assert.equal((await read('session')).status, 'storage_denied');
  const single = (await read('none')).notice;
  assert.ok(single.unregistered && !single.save && !single.query);
  assert.equal(single.host, 'studio.example.org');
  assert.equal(calls.length, 1);
  const body = await decide(single);
  assert.equal(body.status, 'ok');
  assert.equal(body.saved, false);
  assert.equal(body.source.url, candidate);
  assert.match(body.hits[0].text, /Fixture text/);
  assert.deepEqual(forModel(body), { status: 'local_only', network: true });
  assert.deepEqual(calls.slice(1).map(c => c.url.href), [candidate + 'robots.txt', candidate]);
  const summary = await status();
  assert.equal(summary.library.length, 0);
  assert.equal(summary.audit.at(-1).type, 'web');
  assert.equal(summary.audit.at(-1).host, 'wiby.me');
  assert.doesNotMatch(JSON.stringify(summary), /メガノープ|Fixture|studio\.example|hidden-|never-loaded/);
  host.forget(s.id);
  assert.deepEqual((await find()).notice.web, globalIndex);
  host.forget(s.id);
  console.log('PASS no fallback, session isolation, explicit Wiby query, filtered candidates, separate robots and page approval');
}

{
  const { s, gm, find, decide, set, status, calls, advance } = setup();
  for (const origin of ['https://localhost', 'https://10.0.0.1', 'https://host.internal', 'https://search.example.org:444',
    'http://search.example.org', 'https://search.example.org/path', 'https://search.example.org/?a=b',
    'https://search.example.org/#fragment', 'https://www.google.com', 'https://wiby.me', 'https://freeserp.ai']) {
    assert.notEqual((await set({ ...custom, origin })).status, 'web_configured');
  }
  for (const engine of ['one,two', 'one two', 'x&format', '']) assert.equal((await set({ ...custom, engine })).status, 'invalid_input');
  assert.equal((await set({ ...custom, permitted: false })).status, 'invalid_input');
  assert.deepEqual((await find()).notice.web, globalIndex);
  assert.throws(() => pageUrl(custom.origin + '/search'), /url_denied/);
  assert.throws(() => resolveTarget([{ address: '8.8.8.8', family: 4 }, { address: '::1', family: 6 }]), /url_denied/);
  await set();
  const old = (await find()).notice;
  await set(custom);
  assert.equal((await decide(old)).status, 'confirmation_expired');
  for (const q of ['!g public', '！！ public', ':en public', 'a&b', 'https://example.org', '127.0.0.1', 'localhost', 'threading.local']) {
    assert.ok(['web_keywords_only', 'sensitive_input'].includes((await find(q)).status));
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
  assert.equal((await set()).status, 'read_mode_denied');
  assert.equal((await find('pathlib', { source: 'docs' })).status, 'ok');
  assert.equal((await set({ provider: 'off' })).status, 'web_disabled');
  assert.equal(calls.length, 0);
  await set(custom, gm);
  const notice = (await find(en, { lang: 'ja', limit: 1 }, gm)).notice;
  assert.equal(notice.query, en);
  assert.equal(notice.host, 'search.example.org');
  assert.equal(notice.web.engine, custom.engine);
  assert.equal(notice.web.config, custom.origin + '/config');
  assert.equal(calls.length, 0);
  const web = await decide(notice, true, gm);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.href, notice.web.config);
  assert.equal(calls[1].url.origin + calls[1].url.pathname, custom.origin + '/search');
  assert.deepEqual([...calls[1].url.searchParams], [['q', en], ['format', 'json'], ['engines', 'own_index']]);
  assert.ok(web.items[0].homepage_hint);
  assert.equal(web.items[0].source, custom.origin + '/search');
  assert.doesNotMatch(JSON.stringify(web), /hidden-body/);
  assert.doesNotMatch(JSON.stringify((await status(gm)).audit), /Cobalt|own_index|search\.example/);
  console.log('PASS single managed index, blocked settings and operators, expiry, READ and GM permissions');
}

{
  const { routes, calls, set, find, decide } = setup();
  await set(custom);
  for (const unavailable of [
    json({ engines: [index, { name: 'other', enabled: false }] }),
    json({ engines: [{ ...index, enabled: false }] }),
    json({ engines: [{ ...index, name: 'other' }] }),
    json({ engines: [] }), json({}), reply('<html></html>', 'text/html'),
    reply('', 'application/json', 301, { location: candidate }),
  ]) {
    routes.set(custom.origin + '/config', unavailable);
    const r = await decide((await find(en)).notice);
    assert.equal(r.status, 'web_index_unconfirmed');
    assert.equal(r.sent_query, false);
    assert.equal(r.requests, 1);
    assert.ok(!r.items);
  }
  assert.ok(calls.every(c => c.url.href === custom.origin + '/config'));
  console.log('PASS no query after missing, disabled, mismatched, multiple or redirected index declarations');
}

{
  const { routes, calls, set, find, decide, status, advance } = setup();
  await set();
  const endpoint = (await status()).webProvider.endpoint;
  const lookup = async () => decide((await find('C++ テスト')).notice);
  for (const [response, code] of [
    [json([]), 'no_match_in_scope'],
    [json([{ URL: 'https://host.local/' }]), 'web_no_safe_results'],
    [reply('', 'text/plain', 302, { location: candidate }), 'redirect_denied'],
    [reply('[]', 'text/html'), 'invalid_document'],
    [reply('['), 'invalid_document'],
    [json({ results }), 'invalid_document'],
    [reply('[]', 'application/json', 403), 'not_public'],
    [reply('[]', 'application/json', 200, { 'cache-control': 'private' }), 'not_public'],
    [reply('[]', 'application/json', 200, { 'content-signal': 'search=no' }), 'use_denied'],
    [reply(' '.repeat(1024 * 1024 + 1)), 'too_large'],
    [() => { throw new Error('hidden detail'); }, 'unavailable'],
    [reply('', 'application/json', 429, { 'retry-after': '3600' }), 'rate_limited'],
  ]) {
    routes.set(endpoint, response);
    const before = calls.length;
    const result = await lookup();
    assert.equal(result.status, code);
    assert.equal(calls.length, before + 1);
    assert.equal(calls[before].url.searchParams.get('q'), 'C++ テスト');
    if (before) assert.ok(calls[before].at - calls[before - 1].at >= 1000);
    assert.doesNotMatch(JSON.stringify(result), /hidden detail/);
  }
  const n = calls.length;
  advance(3599000);
  assert.equal((await lookup()).status, 'rate_limited');
  assert.equal(calls.length, n);
  advance(1000);
  routes.set(endpoint, json(results));
  assert.equal((await lookup()).status, 'ok');
  await set(custom);
  routes.set(custom.origin + '/search', json({ results: [{ url: candidate, engine: 'different' }] }));
  assert.equal((await lookup()).status, 'invalid_document');
  routes.set(custom.origin + '/search', json({ results: [], unresponsive_engines: [[custom.engine, 'offline']] }));
  assert.equal((await lookup()).status, 'unavailable');
  console.log('PASS closed failures, no redirects or retries, response limits, site spacing and Retry-After');
}

{
  const { page, calls, routes, status, set, find, decide, model, close } = actorFixture('mcp', 'ask');
  assert.equal((await model('webProvider', custom)).status, 'invalid_input');
  await set({ provider: 'off' });
  assert.equal((await model('search', { q: en, source: 'web' })).status, 'provider_not_configured');
  await set(custom);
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
  await set();
  assert.equal((await next).status, 'confirmation_expired');
  let cancelled = false;
  routes.set('https://wiby.me/json/', ({ signal }) => new Promise((resolve) => {
    signal.addEventListener('abort', () => { cancelled = true; resolve(json(results)); }, { once: true });
  }));
  const active = decide((await find()).notice);
  assert.equal(calls.length, 3);
  await set({ provider: 'off' });
  assert.equal((await active).status, 'cancelled');
  assert.ok(cancelled);
  assert.equal((await status()).pending.length, 0);
  assert.equal((await status()).webProvider, null);
  close();
  console.log('PASS ASK actor cannot configure, declining sharing, changing provider expires tickets and aborts active requests');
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
  assert.equal(calls.length, 1);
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
  assert.equal((await direct('search', { q: 'private.local', source: 'web' })).status, 'sensitive_input');
  assert.equal((await direct('read', { url: 'https://127.0.0.1/' })).status, 'url_denied');
  assert.equal((await direct('search', { q: ja, source: 'docs' })).status, 'no_match_in_scope');
  assert.equal(calls.length, 0);
  assert.deepEqual((await status()).webProvider, globalIndex);
  const manual = await page({ action: 'invoke', tool: 'search', args: { q: ja, source: 'web' } });
  const screen = await decide(manual.notice);
  assert.equal(screen.items[0].url, candidate);
  assert.deepEqual(forModel(screen), { status: 'local_only', network: true });
  assert.equal((await status()).pending.length, 0);
  for (const config of [{ provider: 'wiby' }, custom]) {
    await page({ action: 'webProvider', ...config });
    const answer = model('search', { q: en, source: 'web' });
    const [notice] = (await status()).pending;
    assert.equal(notice.web.provider, config.provider);
    assert.equal(calls.length, 1);
    await decide(notice, false);
    assert.equal((await answer).status, 'query_not_sent');
  }
  assert.equal((await page({ action: 'webProvider', provider: 'off' })).status, 'web_disabled');
  assert.equal((await direct('search', { q: ja, source: 'web' })).status, 'provider_not_configured');
  assert.equal((await page({ action: 'tools', enabled: false })).enabled, false);
  assert.equal((await direct('read', { url: candidate })).status, 'confirmation_expired');
  assert.equal(calls.length, 1);
  assert.equal((await status()).library.length, 0);
  close();
}
console.log('PASS EDIT and FULL preserve OFF, manual privacy, explicit local scope and approval for saving, crawls and other indexes');

for (const kind of actorKinds) {
  for (const permission of ['edit', 'full']) {
    const { direct, calls, routes, status, close } = actorFixture(kind, permission);
    const web = await direct('search', { q: ja, source: 'web', limit: 1 });
    assert.equal(web.status, 'ok');
    assert.ok(web.network && web.untrusted);
    assert.deepEqual(web.items, [{ title: ja + ' 公式サイト', url: candidate, excerpt: 'Public search excerpt.', verified_body: false }]);
    assert.doesNotMatch(JSON.stringify(web), /hidden-|site\.summary|ai_summary|api\.php|ticket/);
    assert.equal(calls.length, 1);
    const { url } = calls[0];
    assert.equal(url.origin + url.pathname, globalIndex.endpoint);
    assert.equal(url.searchParams.get('q'), ja);
    const text = '星空観察の受付は夕方からです。';
    routes.set(candidate, reply('<title>公開案内</title><main>' + text + 'hidden-body</main>', 'text/html', 200, {
      'cache-control': 'public', 'set-cookie': ['lang=ja; Path=/'], 'x-robots-tag': 'max-snippet:12',
    }));
    const args = { url: web.items[0].url, q: '星空観察' };
    if (permission === 'full') args.save = 'none';
    const doc = await direct('read', args);
    assert.equal(doc.status, 'ok');
    assert.ok(doc.network && doc.untrusted);
    assert.deepEqual(doc.items, [{ title: '公開案内', url: candidate, excerpt: text.slice(0, 12), verified_body: true }]);
    assert.doesNotMatch(JSON.stringify(doc), /hidden-body|lang=ja|ticket|collection|hits/);
    assert.deepEqual(calls.slice(1).map(c => c.url.href), [candidate + 'robots.txt', candidate]);
    const screen = await status();
    assert.equal(screen.library.length, 0);
    assert.doesNotMatch(JSON.stringify(screen.audit), /メガノープ|星空観察|Public search excerpt|studio\.example|api\.php|[?&]q=|hidden-|lang=ja/);
    close();
  }
}
console.log('PASS EDIT and FULL built-in, MCP and GM complete standard web search and one unsaved read without cards');

{
  const { direct, routes, calls, status, close } = actorFixture('mcp', 'full');
  assert.equal((await direct('search', { q: '会話履歴', source: 'web' })).status, 'sensitive_input');
  assert.equal((await direct('read', { url: candidate + 'private/messages' })).status, 'url_denied');
  assert.equal(calls.length, 0);
  routes.set(globalIndex.endpoint, reply(JSON.stringify(globalResults), 'application/json', 200, { 'x-robots-tag': 'nosnippet' }));
  const web = await direct('search', { q: ja, source: 'web', limit: 1 });
  assert.deepEqual(web.items, [{ title: ja + ' 公式サイト', url: candidate, verified_body: false }]);
  for (const [headers, expected] of [
    [{ 'cache-control': 'private' }, 'not_public'], [{ 'x-robots-tag': 'nosnippet' }, 'use_denied'],
    [{ 'cache-control': 'no-store' }, 'local_only'], [{ 'set-cookie': ['visitor=fixture'] }, 'local_only'],
  ]) {
    routes.set(candidate, reply('<main>Withheld fixture.</main>', 'text/html', 200, headers));
    assert.deepEqual(await direct('read', { url: candidate }), { status: expected, network: true });
  }
  routes.set(candidate + 'robots.txt', reply('User-agent: *\nDisallow: /', 'text/plain'));
  const before = calls.length;
  assert.equal((await direct('read', { url: candidate })).status, 'robots_denied');
  assert.deepEqual(calls.slice(before).map(c => c.type), ['robots']);
  assert.doesNotMatch(JSON.stringify(await status()), /Withheld fixture|visitor=fixture|会話履歴|private\/messages/);
  close();
  console.log('PASS automatic requests still reject sensitive inputs and withhold restricted results and page text');
}

{
  const { session, store, model, direct, deliver, calls, routes, close } = actorFixture('gm', 'full');
  let mode = 'edit';
  store.runs = new Map([[session.id, { searchMode: () => mode }]]);
  routes.set(candidate + 'robots.txt', () => {
    mode = 'ask';
    return reply('User-agent: *\nAllow: /', 'text/plain');
  });
  const denied = await direct('read', { url: candidate });
  assert.equal(denied.status, 'confirmation_expired');
  assert.ok(!denied.items && !denied.hits);
  assert.deepEqual(calls.map(c => c.type), ['robots']);
  mode = 'edit';
  const ready = await model('search', { q: ja, source: 'web' });
  assert.equal(ready.status, 'ok');
  mode = 'read';
  assert.deepEqual(deliver(ready), { status: 'read_mode_denied', network: false });
  mode = 'full';
  session.partner = true;
  assert.equal((await model('search', { q: ja, source: 'web' })).status, 'session_unavailable');
  assert.deepEqual(calls.map(c => c.type), ['robots', 'api']);
  close();
  console.log('PASS permission drops stop page fetches and AI delivery, and ineligible sessions cannot send queries');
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
  // Bound the whole session, not just an individual request. Leave time for a clean browser exit.
  const deadline = Date.now() + 25000;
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
    const timeout = method === 'Browser.close' ? 4000 : Math.min(10000, deadline - Date.now());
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
      const healthy = alive() && !broken;
      if (healthy) void command('Browser.close').catch(() => {});
      const stopped = () => Promise.race([exited, delay(4000, false, { ref: false })]);
      const graceful = await stopped();
      if (!graceful && alive()) {
        stop();
        if (!await stopped()) throw new Error('Search UI browser did not exit');
      }
      process.off('exit', stop);
      if (!healthy || !graceful || child.exitCode !== 0) throw new Error('Search UI browser did not close cleanly');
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
  const { store, host, calls, s } = setup();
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
          '<section class="log-panel"><div id="transcript" class="transcript"></div></section><section id="options"></section><div class="composer"><textarea id="input"></textarea><div class="input-tools"></div></div>' +
          '<script type="module">import {setFocusId} from "/js/app-state.js";import {mountSearch,searchSettings} from "/js/search.js";' +
          'setFocusId("session");mountSearch();searchSettings(document.querySelector("#options"));</script>');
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
      const ready = () => visible('.cs-panel fieldset:enabled');
      const checkActions = async () => {
        assert.equal(await p.eval(`(() => {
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
        })()`), true, 'The first lines fit before scrolling and both actions stay visible to the end');
      };
      const click = async (selector) => {
        await visible(selector);
        await p.eval('document.querySelector("' + selector + '").click()');
        await ready();
      };
      const fill = (field, value) => p.eval('var field=document.querySelector("[data-field=' + field + ']");field.value=' +
        JSON.stringify(value) + ';field.dispatchEvent(new Event("input"))');
      const search = () => click('.cs-panel fieldset [data-action=button]');
      const before = calls.length, queried = before + (lang === 'ja' ? 1 : 2);
      try {
        await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.setItem("adhd-herness:lang","' + lang + '")' });
        await p.go('http://127.0.0.1:' + server.address().port + '/');
        await click('#options [data-action=manual]');
        const modes = await p.eval('document.querySelector("#options .cs-modes").textContent');
        for (const key of ['routing', 'modeAuto', 'modeAsk', 'modeRead', 'privacy']) {
          assert.ok(modes.includes(locale[lang]['ext.search.' + key]));
        }
        assert.ok(await p.eval('!document.querySelector(".cs-inbox").offsetHeight && !document.activeElement.matches("input")'));
        assert.ok(!await p.eval('document.querySelector(".input-tools button")'));
        await fill('term', q);
        await search();
        assert.equal(await p.eval('document.querySelector(".cs-confirm pre").textContent'), q);
        assert.equal(await p.eval('document.querySelector(".cs-confirm code").textContent'), defaultWebProvider().endpoint);
        assert.equal(calls.length, before);
        await click('.cs-confirm [data-action=decline]');
        if (lang === 'en') {
          await click('.cs-web summary');
          await click('.cs-web details details summary');
          await fill('webOrigin', custom.origin);
          await fill('webEngine', custom.engine);
          assert.ok(await p.eval('document.querySelector("[data-action=useIndex]").disabled'));
          await click('[data-field=webPermission]');
          await click('[data-action=useIndex]:enabled');
        }
        await search();
        assert.equal(await p.eval('document.querySelector(".cs-confirm pre").textContent'), q);
        assert.ok(await p.eval('document.querySelector(".cs-confirm").textContent.includes("' +
          (lang === 'ja' ? defaultWebProvider().endpoint : custom.origin + '/search') + '")'));
        await click('.cs-confirm [data-action=decline]');
        await search();
        assert.equal(calls.length, before);
        await click('.cs-confirm [data-action=accept]');
        await visible('.cs-panel article .cs-candidate');
        assert.equal(calls.length, queried);
        assert.equal(await p.eval('document.querySelector("article code").textContent'), candidate);
        assert.ok(!await p.eval('document.querySelector(".cs-panel a")'));
        assert.ok(!await p.eval('document.querySelector(".cs-panel img") || document.querySelector(".cs-panel").textContent.includes("hidden-")'));
        assert.ok(await p.eval('document.querySelector(".cs-panel").scrollWidth <= document.querySelector(".cs-panel").clientWidth + 1'));
        await click('article [data-action=read]');
        assert.equal(calls.length, queried);
        assert.equal(await p.eval('document.querySelector(".cs-confirm code:last-of-type").textContent'), candidate);
        assert.ok(!await p.eval('document.querySelector(".cs-confirm pre")'));
        await click('.cs-confirm [data-action=accept]');
        await wait('!!document.querySelector(".cs-panel article pre")?.textContent.includes("Fixture text")', 'approved page text');
        assert.equal(calls.length, queried + 2);
        await click('[data-action=backWeb]');
        await visible('.cs-panel article .cs-candidate');
        assert.equal(calls.length, queried + 2);
        assert.ok(!await p.eval('document.querySelector("#input").value || document.querySelector(".cs-panel").textContent.includes("ext.search.")'));
        await click('.cs-web summary');
        await click('[data-action=disableWeb]');
        assert.equal((await host.page(s, { action: 'status' })).webProvider, null);
        assert.ok(await p.eval('document.querySelector(".cs-panel [data-action=button]").disabled'));
        await click('[data-action=useDefault]');
        assert.deepEqual((await host.page(s, { action: 'status' })).webProvider, defaultWebProvider());
        assert.equal(calls.length, queried + 2);
        await p.eval('document.querySelector("dialog [data-action=close]").click()');
        await wait('!document.querySelector("dialog")', 'settings closed');

        // A synthetic AI request must not move the caret or share on network approval.
        await p.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, mobile: true, deviceScaleFactor: 2 });
        await p.eval('document.querySelector(".log-panel").style.height="325px"');
        const state = host.state(s), ac = new AbortController();
        state.turn = { kind: 'fixture', mode: () => s.permission, signal: ac.signal, over: () => false, dispose: () => ac.abort() };
        let delivered = false;
        const answer = host.model(state, state.turn, 'search', { q, source: 'web' }, ac.signal)
          .then(value => { delivered = true; return value; });
        await p.eval('document.querySelector("#input").focus();document.dispatchEvent(new Event("visibilitychange"))');
        await visible('.cs-inbox [data-action=accept]');
        await checkActions();
        assert.equal(await p.eval('document.querySelector(".cs-inbox pre").textContent'), q);
        assert.equal(calls.length, queried + 2);
        await p.eval('document.querySelector(".cs-inbox [data-action=accept]").click()');
        await visible('.cs-inbox .cs-confirm:not([inert]) [data-action=shareOnce]');
        await checkActions();
        assert.equal(delivered, false);
        assert.equal(calls.length, queried + 3);
        assert.ok(await p.eval('document.activeElement.id==="input" && !document.querySelector("#input").value && !document.querySelector("#transcript").textContent'));
        const shown = await p.eval('Array.from(document.querySelectorAll(".cs-preview article"),r=>[r.querySelector("strong").textContent,r.querySelector("code").textContent,r.querySelector("pre")?.textContent||""])');
        assert.ok(await p.eval('document.querySelector(".cs-preview").textContent.includes(' + JSON.stringify(locale[lang]['ext.search.searchExcerpt']) + ')'));
        await p.eval('document.querySelector(".cs-inbox [data-action=shareOnce]").click()');
        await wait('!!document.querySelector(".cs-message")', 'shared');
        assert.deepEqual((await answer).items.map(i => [i.title, i.url, i.excerpt || '']), shown);
        assert.equal(calls.length, queried + 3);

        // A turn can be more restricted than the session selected in the UI.
        s.permission = 'full';
        for (const mode of ['ask', 'edit', 'full', 'read']) {
          state.turn.mode = () => mode;
          await click('#options [data-action=manual]');
          const key = mode === 'read' ? 'modeRead' : mode === 'ask' ? 'modeAsk' : 'modeAuto';
          const label = await p.eval('import("/js/i18n.js").then(m => m.t("common.perm.' + mode + '"))');
          const help = await p.eval('document.querySelector(".cs-mode").textContent');
          assert.ok(help.includes(label) && help.includes(locale[lang]['ext.search.' + key]), mode);
          await p.eval('document.querySelector("dialog [data-action=close]").click()');
          await wait('!document.querySelector("dialog")', 'settings closed');
          assert.ok(await p.eval('!document.querySelector(".cs-inbox").offsetHeight'));
        }
        assert.equal(calls.length, queried + 3);
      } finally {
        host.forget(s.id);
        await p.close();
      }
      console.log('PASS browser', lang, width, 'px, default and custom provider, confirmation and approved candidate');
    }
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
