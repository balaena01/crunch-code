// A fake API turn with a synthetic clock, document server and index. No network listener.
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import { Readable } from 'node:stream';
import { featureWorld } from './lib/feature-world.mjs';

const { world, data, cleanup } = featureWorld('search-share');
const { attachSearch, configureSearch, MCP_PATH, searchRoute } = await import('../server/search/mcp.js');
const { searchHost } = await import('../server/search/host.js');
const { sharePreview } = await import('../server/search/share.js');
const { defaultWebProvider } = await import('../server/search/web.js');
const { SiteQueue } = await import('../server/search/transport.js');
const { parsePage } = await import('../server/search/parser.js');
const { headOf } = await import('../server/session-files.js');
const { searchAuditStatus, searchStatusKey } = await import('../web/js/search.js');
const { lang } = await import('../web/js/i18n.js');
const { default: messages } = await import('../web/js/locales/extensions.js');
const provider = defaultWebProvider();
const destination = new URL(provider.endpoint);
const url = 'https://guide.example.org/intro';
const query = { source: 'web', q: 'sample tutorial' };
const searchRow = { title: 'Sample guide', url, snippet: 'Short search description.', ignored: 'not-for-model' };
const web = (rows = [searchRow]) => ({ ok: true, index: 'web', results: rows });
const pageText = '<title>Public guide</title><main><p>Original page text for the reader.</p></main>';
const response = (body, type, headers = {}) => ({
  status: 200, headers: { 'content-type': type, 'cache-control': 'public, max-age=60', ...headers }, raw: Buffer.from(body),
});
const json = (value, headers) => response(JSON.stringify(value), 'application/json', headers);

function setup(permission = 'ask', kind) {
  const session = { id: 'first', modelRef: 'fixture/one', workspace: world, permission, kind };
  const other = { ...session, id: 'other' };
  const saved = [];
  const store = { sessions: new Map([[session.id, session], [other.id, other]]), runs: new Map(),
    dir: data, save: (s) => saved.push(JSON.parse(JSON.stringify(headOf(s)))) };
  const host = searchHost(store);
  let now = 1000;
  const advance = (ms) => { now += ms; };
  const replies = { search: json(web()), read: response(pageText, 'text/html'),
    robots: response('User-agent: *\nAllow: /', 'text/plain') };
  const sent = [];
  const cards = [];
  const prompt = host.prompt.bind(host);
  host.prompt = (...args) => {
    const notice = prompt(...args);
    cards.push(notice.share ? 'share' : notice.local ? 'local' : 'network');
    return notice;
  };
  host.now = () => now;
  Object.assign(host.resources, {
    now: host.now, queue: new SiteQueue(host.now, async (ms) => advance(ms)),
    transport: async (u, options) => {
      sent.push(u.href);
      const reply = u.pathname === '/robots.txt' ? replies.robots :
        u.hostname === destination.hostname ? replies.search : replies.read;
      return typeof reply === 'function' ? reply(u, options) : reply;
    },
  });
  const run = { ac: new AbortController(), kind: 'turn', turnId: 'first-turn', model: { ref: session.modelRef } };
  store.runs.set(session.id, run);
  const settings = { model: { provider: 'fixture' }, mode: () => session.permission };
  const lease = attachSearch(store, session, run, settings);
  const invoke = (tool, args, signal) =>
    lease.options.extraTools.find((t) => t.def.function.name === 'search_' + tool).run(args, { signal });
  const page = (action, body = {}, target = session, signal) => host.page(target, { action, ...body }, signal);
  const pending = async () => (await page('status')).pending;
  const decide = (ticket, body, target, signal) => page('decide', { ticket, ...body }, target, signal);
  const review = async (tool = 'search', args = query, choice = { allowNetwork: true }, signal) => {
    const job = invoke(tool, args, signal);
    const [outbound] = await pending();
    assert.ok(outbound && !outbound.share);
    const screen = await decide(outbound.ticket, choice);
    const [notice] = await pending();
    return { job, screen, outbound, notice };
  };
  return { session, other, store, host, settings, run, lease, sent, replies, cards, saved, advance, invoke, page, pending, decide, review };
}

const tests = [];
const test = (label, fn) => tests.push([label, fn]);
const output = async (job) => JSON.parse((await job).output);
const noItems = (answer) => assert.deepEqual(Object.keys(answer).sort(), ['network', 'status']);

// Exercise the real MCP serializer with an in-memory request and a fixture turn's own registration.
async function mcpCall(f, name, args, isError) {
  f.lease.dispose();
  configureSearch(f.store, { address: '127.0.0.1', port: 3944 });
  f.lease = attachSearch(f.store, f.session, f.run, { ...f.settings, model: { provider: 'harness', harness: 'codex' } });
  const [server] = f.lease.options.equipKit.acpConfig().mcpServers;
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
  const req = Readable.from([Buffer.from(JSON.stringify(call))]);
  req.method = 'POST';
  req.socket = { remoteAddress: '127.0.0.1' };
  req.headers = { host: new URL(server.url).host, 'content-type': 'application/json', authorization: server.headers[0].value };
  const res = new EventEmitter();
  let reply;
  res.setTimeout = () => {};
  res.writeHead = (status) => assert.equal(status, 200);
  res.end = (text) => { reply = JSON.parse(text); };
  await searchRoute(req, res, MCP_PATH, f.store);
  assert.equal(reply.result.isError, isError);
  assert.equal(reply.result.content.length, 1);
  return JSON.parse(reply.result.content[0].text);
}

const forbidden = { ...response('private refusal body', 'text/html', { 'x-fixture': 'private header' }), status: 403 };
const refused = { status: 'not_public', diagnostic: 'page_http_403', network: true };
for (const kind of [undefined, 'gm']) {
  test((kind || 'regular') + ' unsaved GET 403 reaches built-in and MCP callers in ASK, EDIT and FULL', async () => {
    for (const mode of ['ask', 'edit', 'full']) for (const mcp of [false, true]) {
      const f = setup(mode, kind);
      f.replies.read = forbidden;
      const job = mcp ? mcpCall(f, 'read', { url }, true) : output(f.invoke('read', { url, save: 'none' }));
      try {
        if (mode === 'ask') {
          await new Promise(setImmediate);
          const [notice] = await f.pending();
          assert.equal(notice.actor, kind || (mcp ? 'mcp' : 'builtin'));
          assert.equal(f.sent.length, 0);
          const result = await f.decide(notice.ticket, { allowNetwork: true });
          assert.deepEqual(result, { ...refused, requests: 2 });
          assert.equal(searchStatusKey(result), refused.diagnostic);
        }
        assert.deepEqual(await job, refused);
        assert.deepEqual(f.sent, [new URL('/robots.txt', url).href, url]);
        assert.deepEqual(f.cards, mode === 'ask' ? ['network'] : []);
        const { audit, pending, library } = await f.page('status');
        assert.deepEqual([pending, library, f.saved], [[], [], []]);
        assert.deepEqual(audit.map((r) => [r.type, r.status, searchStatusKey(r)]),
          [['page', 'not_public', 'page_http_403'], ['robots', 'ok', 'ok']]);
        assert.ok(!JSON.stringify(audit).includes(url));
        assert.doesNotMatch(JSON.stringify(audit), /private refusal body|private header|x-fixture/);
      } finally { f.lease.dispose(); }
    }
  });
}

test('manual page 403 selects the Japanese and English messages and revokes a prior saved copy', async () => {
  const f = setup('edit');
  const doc = 'https://docs.python.org/3/library/zipfile.html';
  const manual = async (save) => {
    const request = await f.page('invoke', { tool: 'read', args: { url: doc, save, latest: true } });
    return f.decide(request.notice.ticket, { allowNetwork: true, allowSave: save === 'session' });
  };
  const saved = await manual('session');
  assert.ok(saved.saved && f.host.pool.bytes > 0);
  f.replies.read = forbidden;
  const result = await manual('none');
  assert.deepEqual(result, { ...refused, requests: 2 });
  const key = 'ext.search.' + searchStatusKey(result);
  assert.equal(messages.ja[key], 'サイトがページの取得を拒否しました（HTTP 403）。本文は未取得です。');
  assert.equal(messages.en[key], 'The site refused the page request (HTTP 403). No page text was retrieved.');
  assert.equal(f.host.pool.bytes, 0);
  assert.equal((await f.page('invoke', { tool: 'open', args: { ref: saved.ref } })).status, 'reference_unavailable');
  assert.deepEqual(await manual('session'), { status: 'not_public', network: true, requests: 2 });
  assert.deepEqual(f.cards, ['network', 'network', 'network']);
  assert.equal((await f.pending()).length, 0);
});

test('robots, API, authentication, private responses and untrusted errors cannot claim a page GET 403', async () => {
  for (const [source, reply, status] of [
    ['robots', forbidden, 'not_public'], ['search', forbidden, 'not_public'],
    ['read', { ...forbidden, status: 401 }, 'not_public'], ['read', { ...forbidden, status: 407 }, 'not_public'],
    ['read', response(pageText, 'text/html', { 'cache-control': 'private' }), 'not_public'],
    ['read', response('<input type=password>', 'text/html'), 'not_public'],
    ['read', { ...forbidden, headers: { 'content-signal': 'ai-input=no' } }, 'use_denied'],
    ['read', () => { throw Object.assign(new Error('private failure'), { status: 403, diagnostic: refused.diagnostic }); }, 'unavailable'],
  ]) {
    const f = setup('full');
    f.replies[source] = reply;
    const result = await output(source === 'search' ? f.invoke('search', query) : f.invoke('read', { url }));
    assert.deepEqual(result, { status, network: true });
    assert.equal(searchStatusKey(result), status);
    assert.ok((await f.page('status')).audit.every((row) => !('diagnostic' in row)));
    assert.equal(f.sent.length, source === 'read' ? 2 : 1);
    assert.deepEqual(f.cards, []);
  }
  assert.equal(searchStatusKey({ status: 'not_public', diagnostic: 'other' }), 'not_public');
  assert.equal(searchStatusKey({ status: 'use_denied', diagnostic: refused.diagnostic }), 'use_denied');
});

test('a technical article about verifying an agent is not an age prompt', async () => {
  for (const text of ['Verify your agent configuration.', 'Verify your agents before deployment.']) {
    const f = setup('edit');
    f.replies.read = response('<title>HTTP 429</title><main><p>' + text + '</p></main>', 'text/html');
    const answer = await output(f.invoke('read', { url }));
    assert.equal(answer.status, 'ok');
    assert.equal(answer.items[0].excerpt, text);
    assert.equal(answer.items[0].verified_body, true);
    assert.equal(f.sent.length, 2);
    assert.ok((await f.page('status')).audit.every((r) => !('publicCheck' in r)));
    f.lease.dispose();
  }
});

test('unsaved page checks after HTTP 200 stay on the local audit row only', async () => {
  const article = '<main><p>Verify your agent configuration.</p></main>';
  for (const [stage, gate, headers] of [
    ['headers', '', { 'cache-control': 'private' }],
    ['headers', '', { vary: 'Cookie' }],
    ['headers', '', { vary: '*', 'set-cookie': 'fixture-marker' }],
    ['body', '<input type="password">'], ['body', '<form action="/login"></form>'],
    ['body', '<p>Verify your age to continue.</p>'], ['body', '<p>Verify your <b>age</b>.</p>'],
    ['body', '<p>Verify your age確認</p>'], ['body', '<p>Verify your ageCheck</p>'],
    ['body', '<p>Verify your agent. Verify your age.</p>'],
    ['body', '<p>Verify your age.</p><p>Verify your agent.</p>'],
    ['body', '<dialog>同意して続行</dialog>'], ['body', '<p>認証が必要です。</p>'],
    ['body', '<p>Sign in to continue</p>'], ['body', '<p>Verify you are human</p>'],
    ['body', '<title>Access denied</title>'],
  ]) {
    const f = setup('full', 'gm');
    f.replies.read = response(gate + article, 'text/html', headers);
    assert.deepEqual(await mcpCall(f, 'read', { url }, true), { status: 'not_public', network: true });
    const { audit, pending, library } = await f.page('status');
    assert.deepEqual(audit.map((r) => [r.type, r.status, r.publicCheck]),
      [['page', stage === 'headers' ? 'not_public' : 'ok', stage], ['robots', 'ok', undefined]]);
    assert.doesNotMatch(JSON.stringify(audit), /fixture|verify|agent|login|password|cookie|private|https?:|diagnostic|shareReason/i);
    assert.deepEqual([f.sent.length, f.cards, pending, library, f.saved], [2, [], [], [], []]);
    assert.equal(searchAuditStatus(audit[0]), messages[lang]['ext.search.publicCheck.' + stage]);
    f.lease.dispose();
  }
});

test('manual and ASK reads keep HTTP 200 check stages separate from responses and 403', async () => {
  const f = setup('ask');
  f.replies.read = response('<script>' + ' '.repeat(100000) + '</script><main>ログインしてください</main>', 'text/html');
  const { job, notice, screen } = await f.review('read', { url });
  assert.deepEqual(await output(job), { status: 'not_public', network: true });
  assert.equal(notice, undefined);
  assert.deepEqual(screen, { status: 'not_public', network: true, requests: 2 });
  f.replies.read = response(pageText, 'text/html', { 'cache-control': 'private' });
  const manual = await f.page('invoke', { tool: 'read', args: { url } });
  assert.deepEqual(await f.decide(manual.notice.ticket, { allowNetwork: true }), screen);
  const { audit } = await f.page('status');
  assert.deepEqual(audit.map((r) => r.publicCheck), ['headers', undefined, 'body', undefined]);
  assert.deepEqual(f.cards, ['network', 'network']);
  assert.equal(f.sent.length, 4);
  for (const locale of ['ja', 'en']) {
    const label = (stage) => messages[locale]['ext.search.publicCheck.' + stage];
    assert.ok(label('body').includes('HTTP 200') && label('headers').includes('HTTP 200'));
    assert.notEqual(label('body'), label('headers'));
  }
  const row = { type: 'page', tool: 'read', status: 'ok' };
  for (const change of [refused, { type: 'robots' }, { tool: 'search' }, { status: 'cancelled' }, { status: 'timeout' }]) {
    assert.equal(searchAuditStatus({ ...row, ...change, publicCheck: 'body' }), searchAuditStatus({ ...row, ...change }));
  }
  assert.equal(searchAuditStatus({ ...row, publicCheck: 'fixture-marker' }), searchAuditStatus(row));
  f.lease.dispose();
});

test('standard search records only fixed excerpt rules on its own successful HTTP row', async () => {
  for (const [headers, rules, tagRules, mcp] of [
    [{ 'cache-control': 'public, NO-STORE, fixture-marker' }, ['no_store']],
    [{ vary: 'Accept-Encoding, X-Fixture-Marker' }, ['vary']],
    [{ 'x-robots-tag': 'fixture-marker: nosnippet' }, ['robots_tag'], ['snippet']],
    [{ 'x-robots-tag': 'max-snippet: 12' }, ['robots_tag'], ['limit']],
    [{ 'cache-control': 'no-store', vary: '*', 'x-robots-tag': 'noarchive' }, ['no_store', 'vary', 'robots_tag'], ['archive'], true],
    [{ 'cache-control': 'no-cache', vary: 'Accept, Accept-Encoding, User-Agent', 'x-robots-tag': 'max-snippet: -1' }],
  ]) {
    const f = mcp ? setup('full', 'gm') : setup('edit');
    f.replies.search = json({ ...web(), excerptRules: ['fixture-marker', 'vary'] }, headers);
    const answer = await (mcp ? mcpCall(f, 'search', query, false) : output(f.invoke('search', query)));
    const item = { title: searchRow.title, url, verified_body: false };
    if (!rules) item.excerpt = searchRow.snippet;
    assert.deepEqual(answer, { status: 'ok', network: true, untrusted: true, items: [item] });
    const { audit, pending } = await f.page('status');
    assert.equal(audit.length, 1);
    const [row] = audit;
    assert.deepEqual(Object.keys(row).sort(),
      ['host', 'at', 'type', 'tool', 'status', 'bytes', 'ms', ...(rules ? ['excerptRules'] : []),
        ...(tagRules ? ['excerptTagRules'] : [])].sort());
    assert.deepEqual([row.status, row.tool, row.type, row.excerptRules], ['ok', 'search', 'web', rules]);
    assert.deepEqual(row.excerptTagRules, tagRules);
    for (const value of [url, query.q, searchRow.snippet, searchRow.title, 'fixture-marker', 'not-for-model']) {
      assert.ok(!JSON.stringify(row).toLowerCase().includes(value.toLowerCase()));
    }
    assert.equal(f.sent.length, 1);
    assert.deepEqual([pending, f.saved, f.cards, (await f.page('status', {}, f.other)).audit], [[], [], [], []]);
    f.lease.dispose();
  }
});

test('index tag details describe only effective checks, never directives, numbers or response fields', async () => {
  for (const [tag, details] of [
    ['fixture-marker: NOSNIPPET, nosnippet', ['snippet']],
    ['max-snippet: 0', ['snippet']], ['noindex', ['index']], ['noai', ['ai_use']],
    ['noarchive, noindex, NOAI, nosnippet', ['snippet', 'index', 'ai_use', 'archive']],
    ['max-snippet: -1, max-snippet: 927', ['limit']],
    ['max-snippet: fixture-marker', ['other']], ['max-snippet', ['other']], ['none', ['other']],
    ['max-image-preview: none, max-video-preview: none, max-snippet: -1'],
    ['fixture-marker: nofollow, unknown-fixture'], [''],
  ]) {
    const f = setup('full', 'gm');
    f.replies.search = json({ ...web(), excerptTagRules: ['archive'] }, { 'x-robots-tag': tag });
    const item = { title: searchRow.title, url, verified_body: false };
    if (!details) item.excerpt = searchRow.snippet;
    assert.deepEqual(await output(f.invoke('search', query)), { status: 'ok', network: true, untrusted: true, items: [item] });
    const { audit } = await f.page('status');
    assert.equal(audit.length, 1);
    const [row] = audit;
    assert.deepEqual([row.status, row.excerptRules, row.excerptTagRules], ['ok', details && ['robots_tag'], details]);
    assert.doesNotMatch(JSON.stringify(row), /fixture|nosnippet|noindex|noarchive|noai|max-snippet|927|unknown|sample|tutorial/i);
    assert.equal(f.sent.length, 1);
    f.lease.dispose();
  }
});

test('excerpt rules stay out of ASK prompts, manual results and AI responses', async () => {
  const f = setup();
  f.replies.search = json(web(), { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
  const { job, notice, screen, outbound } = await f.review();
  assert.deepEqual(notice.items, [{ title: searchRow.title, url, verified_body: false }]);
  await f.decide(notice.ticket, { allowShare: true });
  const answer = await output(job);
  assert.deepEqual(answer, { status: 'ok', network: true, items: notice.items, untrusted: true });
  const manual = await f.page('invoke', { tool: 'search', args: query });
  const own = await f.decide(manual.notice.ticket, { allowNetwork: true });
  assert.equal(own.status, 'ok');
  assert.doesNotMatch(JSON.stringify([outbound, screen, notice, own]), /excerptRules|excerptTagRules|noindex|no_store|no-store|Short search description/);
  const { audit } = await f.page('status');
  assert.deepEqual(audit.map((row) => row.excerptRules), [['no_store', 'robots_tag'], ['no_store', 'robots_tag']]);
  assert.deepEqual(audit.map((row) => row.excerptTagRules), [['index'], ['index']]);
  assert.deepEqual(f.cards, ['network', 'share', 'network']);
  assert.equal(f.sent.length, 2);
  f.lease.dispose();
});

test('missing snippets and alternate indexes do not imply an HTTP restriction on standard search', async () => {
  const f = setup('edit');
  f.replies.search = json(web([{ title: searchRow.title, url }]));
  const items = [{ title: searchRow.title, url, verified_body: false }];
  assert.deepEqual(await output(f.invoke('search', query)), { status: 'ok', network: true, items, untrusted: true });
  assert.equal((await f.page('webProvider', { provider: 'wiby' })).status, 'web_configured');
  f.replies.read = json([{ Title: searchRow.title, URL: url }], { 'cache-control': 'no-store', vary: '*' });
  const manual = await f.page('invoke', { tool: 'search', args: query });
  assert.equal((await f.decide(manual.notice.ticket, { allowNetwork: true })).status, 'ok');
  const { audit } = await f.page('status');
  assert.equal(audit.length, 2);
  assert.ok(audit.every((row) => row.status === 'ok' && !('excerptRules' in row)));
  f.lease.dispose();
});

test('unsaved read policy stays on the successful page audit row, outside the AI reply', async () => {
  for (const [reason, headers, html = pageText, status = 'local_only'] of [
    ['no_store', { 'cache-control': 'no-store, fixture-marker' }],
    ['vary', { vary: 'Accept, X-Fixture-Marker' }],
    ['response_policy', { 'set-cookie': 'sample=fixture-marker; HttpOnly' }],
    ['site_rule', { 'x-robots-tag': 'noarchive' }],
    ['site_rule', {}, '<meta name="robots" content="noarchive">' + pageText],
    ['site_rule', {}, '<main data-nosnippet>Fixture article.</main>'],
    ['site_rule', { 'x-robots-tag': 'nosnippet' }, pageText, 'use_denied'],
    ['no_passage', {}, '<main><h1>Fixture heading</h1></main>'],
  ]) {
    const f = setup('full', 'gm');
    f.replies.read = response(html, 'text/html', headers);
    const answer = await mcpCall(f, 'read', { url, save: 'none' }, status === 'use_denied');
    assert.deepEqual(answer, { status, network: true });
    const { audit } = await f.page('status');
    assert.deepEqual(audit.map((row) => [row.type, row.status, row.shareReason]),
      [['page', 'ok', reason], ['robots', 'ok', undefined]]);
    assert.deepEqual(Object.keys(audit[0]).sort(), ['at', 'bytes', 'host', 'ms', 'shareReason', 'status', 'tool', 'type']);
    assert.doesNotMatch(JSON.stringify(audit), /fixture|cookie|guide\.example|intro|Original page|https?:|noarchive|nosnippet/i);
    assert.deepEqual([f.saved, f.cards, (await f.page('status', {}, f.other)).audit], [[], [], []]);
    assert.equal(f.sent.length, 2);
    f.lease.dispose();
  }
});

test('read audit does not disclose match presence, private content or untrusted reasons', async () => {
  for (const q of ['sample', 'missing']) {
    for (const restricted of [false, true]) {
      const f = setup('edit');
      f.replies.read = response('<main><p>Confidential sample material.</p></main>', 'text/html',
        { ...(restricted ? { vary: '*' } : {}), shareReason: 'declined' });
      assert.deepEqual(await output(f.invoke('read', { url, q })), { status: 'local_only', network: true });
      const { audit } = await f.page('status');
      assert.equal(audit[0].shareReason, restricted ? 'vary' : 'no_passage');
      assert.doesNotMatch(JSON.stringify(audit), /sample|missing|material|confidential|matches|hits|declined/i);
      f.lease.dispose();
    }
  }
});

test('only an explicit valid ASK refusal records declined on its own read', async () => {
  const f = setup();
  const first = await f.review('read', { url });
  assert.ok(!JSON.stringify([first.screen, first.notice]).includes('shareReason'));
  const second = f.invoke('read', { url: url + '-other' });
  const request = (await f.pending()).find((notice) => !notice.share);
  await f.decide(request.ticket, { allowNetwork: true });
  const other = (await f.pending()).find((notice) => notice.ticket !== first.notice.ticket);
  const rows = async () => (await f.page('status')).audit.filter((row) => row.type === 'page').map((row) => row.shareReason);
  assert.deepEqual(await rows(), [undefined, undefined]);
  await f.decide(first.notice.ticket, { allowShare: false });
  assert.deepEqual(await output(first.job), { status: 'local_only', network: true });
  await f.decide(other.ticket, { allowShare: true });
  assert.equal((await output(second)).items[0].verified_body, true);
  assert.deepEqual(await rows(), [undefined, 'declined']);
  const invalid = await f.review('read', { url });
  await f.decide(invalid.notice.ticket, { allowShare: false, shareReason: 'declined' });
  assert.equal((await output(invalid.job)).status, 'declined');
  const ac = new AbortController();
  const cancelled = await f.review('read', { url }, { allowNetwork: true }, ac.signal);
  ac.abort();
  assert.equal((await output(cancelled.job)).status, 'cancelled');
  assert.deepEqual(await rows(), [undefined, undefined, undefined, 'declined']);
  assert.equal(f.sent.length, 8);
  f.lease.dispose();
});

test('a shared GET is marked declined only when both read decisions decline', async () => {
  for (const allowShare of [true, false]) {
    const f = setup();
    const jobs = [f.invoke('read', { url }), f.invoke('read', { url })];
    await Promise.all((await f.pending()).map((p) => f.decide(p.ticket, { allowNetwork: true })));
    const [one, two] = await f.pending();
    assert.ok(one.share && two.share);
    assert.equal(f.sent.length, 2);
    await f.decide(one.ticket, { allowShare: false });
    assert.ok(!('shareReason' in (await f.page('status')).audit[0]));
    await f.decide(two.ticket, { allowShare });
    const results = await Promise.all(jobs.map(output));
    assert.equal(results.filter((r) => r.items).length, Number(allowShare));
    assert.equal((await f.page('status')).audit[0].shareReason, allowShare ? undefined : 'declined');
    f.lease.dispose();
  }
});

test('overlapping reads and a cancelled wait cannot overwrite another audit row', async () => {
  for (const cancel of [false, true]) {
    const f = setup('edit'), ac = new AbortController();
    let arrive, release;
    const started = new Promise((resolve) => { arrive = resolve; });
    const waiting = new Promise((resolve) => { release = resolve; });
    f.replies.read = (u) => {
      if (u.href === url) { arrive(); return waiting; }
      return response(pageText, 'text/html', { 'x-robots-tag': 'noarchive' });
    };
    const first = f.invoke('read', { url }, ac.signal);
    await started;
    const second = await output(f.invoke('read', { url: 'https://other.example.net/post' }));
    assert.deepEqual(second, { status: 'local_only', network: true });
    if (cancel) ac.abort();
    release(response(pageText, 'text/html', { 'cache-control': 'no-store' }));
    assert.equal((await output(first)).status, cancel ? 'cancelled' : 'local_only');
    await new Promise(setImmediate);
    const { audit } = await f.page('status');
    assert.deepEqual(audit.filter((r) => r.type === 'page').map((r) => [r.status, r.shareReason]),
      [['ok', 'site_rule'], cancel ? ['cancelled', undefined] : ['ok', 'no_store']]);
    assert.ok(audit.filter((r) => r.type === 'robots').every((r) => !('shareReason' in r)));
    assert.equal(f.sent.length, 4);
    f.lease.dispose();
  }
});

test('read redirects label only the affected page row, never a blocked target or the AI output', async () => {
  const f = setup('edit');
  f.replies.read = { ...response('', 'text/html', { location: 'https://other.example.net/redirect' }), status: 302 };
  assert.deepEqual(await output(f.invoke('read', { url })), { status: 'redirect_denied', network: true });
  assert.deepEqual(f.sent, [new URL('/robots.txt', url).href, url]);
  const { audit } = await f.page('status');
  assert.deepEqual(audit.map((row) => [row.status, row.shareReason]), [['ok', 'redirect_denied'], ['ok', undefined]]);
  assert.doesNotMatch(JSON.stringify(audit), /other\.example|https?:/);
  f.lease.dispose();
});

test('a mismatched final source is recorded only locally, even if a reader returns a valid page', async () => {
  const f = setup('edit');
  // Simulate a final-source mismatch at the reader boundary. Never request the other path.
  const execute = f.host.execute.bind(f.host);
  f.host.execute = async (...args) => {
    const result = await execute(...args);
    const target = url + '-other';
    return { ...result, source: { ...result.source, url: target, redirects: [target] },
      hits: result.hits.map((hit) => ({ ...hit, url: target })) };
  };
  assert.deepEqual(await output(f.invoke('read', { url })), { status: 'local_only', network: true });
  assert.deepEqual(f.sent, [new URL('/robots.txt', url).href, url]);
  const { audit } = await f.page('status');
  assert.deepEqual(audit.map((row) => row.shareReason), ['source_changed', undefined]);
  assert.doesNotMatch(JSON.stringify(audit), /other|Original page|https?:/);
  f.lease.dispose();
});

test('manual reads, saved reads and transport failures get no read sharing diagnostic', async () => {
  const f = setup('edit');
  f.replies.read = response(pageText, 'text/html', { 'cache-control': 'no-store' });
  const manual = await f.page('invoke', { tool: 'read', args: { url } });
  const result = await f.decide(manual.notice.ticket, { allowNetwork: true });
  assert.equal(result.status, 'ok');
  assert.ok(result.hits.length && !('shareReason' in result));
  const saved = await f.review('read', { url: 'https://docs.python.org/3/library/pathlib.html', save: 'session' },
    { allowNetwork: true, allowSave: true });
  assert.equal((await output(saved.job)).status, 'storage_denied');
  f.replies.read = forbidden;
  assert.deepEqual(await output(f.invoke('read', { url })), refused);
  f.replies.read = () => { throw Object.assign(new Error('fixture-marker'), { shareReason: 'no_store' }); };
  assert.deepEqual(await output(f.invoke('read', { url })), { status: 'unavailable', network: true });
  assert.ok((await f.page('status')).audit.every((row) => !('shareReason' in row)));
  f.lease.dispose();
});

test('audit text keeps the original status and translates only known web search restrictions', () => {
  const row = { type: 'web', tool: 'search', status: 'ok' };
  const label = (key) => messages[lang]['ext.search.' + key];
  for (const [rule, name] of [['no_store', 'no-store'], ['vary', 'Vary'], ['robots_tag', 'X-Robots-Tag']]) {
    const text = searchAuditStatus({ ...row, excerptRules: [rule, 'fixture-marker', rule] });
    assert.equal(text, label('ok') + ' · ' + label('excerptExcluded').replace('{rules}', label('excerptRule.' + rule)));
    assert.ok(text.includes(name) && text.includes(lang === 'ja' ? '抜粋を除外しました' : 'excluded snippets'));
  }
  assert.equal(searchAuditStatus(row), label('ok'));
  assert.equal(searchAuditStatus({ ...row, excerptRules: ['fixture-marker', 'toString'] }), label('ok'));
  for (const change of [{ status: 'unavailable' }, { status: undefined }, { type: 'api' }, { tool: 'read' }, refused]) {
    const entry = { ...row, ...change, excerptRules: ['vary'] };
    assert.equal(searchAuditStatus(entry), label(searchStatusKey(entry) || 'running'));
  }
});

test('only a successful standard index tag check can display its fixed local details', () => {
  const row = { type: 'web', tool: 'search', status: 'ok', excerptRules: ['robots_tag'] };
  const label = (key) => messages[lang]['ext.search.' + key];
  const keys = ['snippet', 'index', 'ai_use', 'archive', 'limit', 'other'];
  for (const locale of ['ja', 'en']) {
    const dict = messages[locale];
    assert.ok(dict['ext.search.tagCheck'].includes('{details}'));
    const names = keys.map((key) => dict['ext.search.tagRule.' + key]);
    assert.ok(names.every(Boolean) && new Set(names).size === keys.length);
  }
  const details = keys.map((key) => label('tagRule.' + key)).join(' / ');
  const reason = label('tagCheck').replace('{details}', details);
  assert.equal(searchAuditStatus({ ...row, excerptTagRules: [...keys, 'fixture-marker', 'snippet'] }),
    label('ok') + ' · ' + label('excerptExcluded').replace('{rules}', reason));
  for (const data of [[], ['fixture-marker', 'toString'], 'snippet', {}]) {
    assert.equal(searchAuditStatus({ ...row, excerptTagRules: data }), searchAuditStatus(row));
  }
  for (const entry of [{ status: 'cancelled' }, { type: 'page' }, { tool: 'read' }, { excerptRules: ['vary'] }]) {
    assert.equal(searchAuditStatus({ ...row, ...entry, excerptTagRules: keys }), searchAuditStatus({ ...row, ...entry }));
  }
});

test('read audit explains only known sharing outcomes after HTTP success in both languages', () => {
  const base = { type: 'page', tool: 'read', status: 'ok' };
  const done = messages[lang]['ext.search.ok'];
  for (const key of ['no_store', 'vary', 'response_policy', 'site_rule', 'source_changed', 'redirect_denied', 'no_passage', 'declined']) {
    const id = 'ext.search.readShare.' + key;
    for (const locale of ['ja', 'en']) assert.ok(messages[locale][id]?.includes('AI'));
    assert.equal(searchAuditStatus({ ...base, shareReason: key }), done + ' · ' + messages[lang][id]);
  }
  for (const change of [{}, { shareReason: 'fixture-marker' }, { shareReason: ['site_rule'] }, { shareReason: 'toString' },
    { type: 'robots', shareReason: 'site_rule' }, { tool: 'crawl', shareReason: 'no_store' },
    { type: 'web', tool: 'search', shareReason: 'declined' }]) {
    assert.equal(searchAuditStatus({ ...base, ...change }), done);
  }
  for (const failure of [refused, { status: 'timeout' }, { status: 'cancelled' }, { status: undefined }]) {
    const row = { ...base, ...failure, shareReason: 'declined' };
    assert.equal(searchAuditStatus(row), messages[lang]['ext.search.' + (searchStatusKey(row) || 'running')]);
  }
});

test('status reports the live effective mode and readOnly together, ignoring client claims', async () => {
  const f = setup('full');
  const check = async (mode) => {
    const status = await f.page('status', { mode: 'full', permission: 'full' });
    assert.equal(status.mode, mode);
    assert.equal(status.readOnly, mode === 'read');
  };
  await check('full');
  f.run.searchMode = () => 'edit';
  await check('edit');
  f.session.permission = 'ask';
  f.host.changed(f.session);
  await check('ask');
  f.run.searchMode = () => 'read';
  await check('read');
  f.run.searchMode = () => 'full';
  await check('ask');
  f.session.permission = 'read';
  f.host.changed(f.session);
  await check('read');
  f.lease.dispose();
  f.store.runs.clear();
  await check('read');
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.cards, []);
});

for (const kind of [undefined, 'gm']) {
  test((kind || 'regular') + ' built-in: EDIT/FULL zero cards, ASK two per tool, READ zero traffic', async () => {
    for (const permission of ['edit', 'full', 'ask', 'read']) {
      const f = setup(permission, kind);
      for (const [tool, args] of [['search', query], ['read', { url, save: 'none' }]]) {
        const start = f.cards.length;
        const before = f.sent.length;
        const job = f.invoke(tool, args);
        let reviewed;
        if (permission === 'ask') {
          const [outbound] = await f.pending();
          assert.equal(outbound.actor, kind || 'builtin');
          assert.equal(f.sent.length, before);
          assert.equal((await f.decide(outbound.ticket, { allowNetwork: true })).status, 'ok');
          const [preview] = await f.pending();
          reviewed = preview.items;
          assert.equal((await f.decide(preview.ticket, { allowShare: true })).shared, true);
        }
        assert.deepEqual(f.cards.slice(start), permission === 'ask' ? ['network', 'share'] : []);
        const answer = await output(job);
        assert.deepEqual(f.cards.slice(start), permission === 'ask' ? ['network', 'share'] : []);
        assert.equal((await f.page('pending')).count, 0);
        if (permission === 'read') {
          assert.deepEqual(answer, { status: 'read_mode_denied', network: false });
          assert.equal(f.sent.length, 0);
          continue;
        }
        const item = tool === 'search'
          ? { title: searchRow.title, url, excerpt: searchRow.snippet, verified_body: false }
          : { title: 'Public guide', url, excerpt: 'Original page text for the reader.', verified_body: true };
        assert.deepEqual(answer, { status: 'ok', network: true, items: [item], untrusted: true });
        if (reviewed) assert.deepEqual(answer.items, reviewed);
        if (tool === 'search') {
          const target = new URL(f.sent[0]);
          assert.equal(target.origin + target.pathname, provider.endpoint);
          assert.deepEqual(Object.fromEntries(target.searchParams), { q: query.q, index: 'web', size: '10' });
        } else assert.deepEqual(f.sent.slice(before), [new URL('/robots.txt', url).href, url]);
      }
      assert.equal(f.host.pool.bytes, 0);
      assert.equal(f.saved.length, 0);
      const history = JSON.stringify(await f.page('status'));
      for (const sample of [query.q, url, searchRow.snippet, 'Original page', 'not-for-model']) assert.ok(!history.includes(sample));
      f.lease.dispose();
    }
  });
}

test('ASK decision clocks remain separate from the public call deadline', async () => {
  const f = setup('ask');
  f.replies.search = () => { f.advance(29500); return json(web()); };
  const job = f.invoke('search', query);
  const [send] = await f.pending();
  f.advance(89000);
  assert.equal((await f.decide(send.ticket, { allowNetwork: true })).status, 'ok');
  const [share] = await f.pending();
  f.advance(89000);
  assert.ok((await f.decide(share.ticket, { allowShare: true })).shared);
  assert.deepEqual((await output(job)).items, share.items);
  assert.deepEqual(f.cards, ['network', 'share']);
  assert.equal(f.sent.length, 1);
  f.lease.dispose();
});

test('an overdue transport result cannot race the timer or appear as user cancellation', async () => {
  const f = setup('edit');
  f.replies.search = () => { f.advance(30500); return json(web()); };
  assert.deepEqual(await output(f.invoke('search', query)), { status: 'timeout', network: true });
  const { audit, pending } = await f.page('status');
  assert.deepEqual(audit.map((row) => row.status), ['timeout']);
  assert.deepEqual([pending, f.cards], [[], []]);
  assert.equal(f.sent.length, 1);
  f.lease.dispose();
});

test('ASK needs two explicit decisions, no cross-session or duplicate release', async () => {
  const f = setup();
  const job = f.invoke('search', query);
  const [request] = await f.pending();
  assert.equal(f.sent.length, 0);
  assert.equal(request.query, query.q);
  assert.equal(request.web.endpoint, provider.endpoint);
  assert.equal((await f.decide(request.ticket, { allowNetwork: true }, f.other)).status, 'confirmation_expired');
  const screen = await f.decide(request.ticket, { allowNetwork: true, allowSave: true });
  assert.deepEqual(f.sent, request.urls);
  assert.deepEqual(await f.page('pending'), { status: 'ok', enabled: true, gm: false, count: 1 });
  const [review] = await f.pending();
  assert.deepEqual(Object.keys(review).sort(), ['actor', 'expires', 'items', 'share', 'ticket', 'tool']);
  assert.ok(review.share && review.ticket !== request.ticket);
  assert.equal(review.items[0].verified_body, false);
  assert.equal(review.items[0].excerpt, searchRow.snippet);
  screen.items[0].excerpt = 'substituted';
  assert.throws(() => { review.items[0].title = 'substituted'; }, TypeError);
  assert.equal((await f.decide(request.ticket, { allowShare: true })).status, 'confirmation_expired');
  assert.equal((await f.decide(review.ticket, { allowShare: true }, f.other)).status, 'confirmation_expired');
  const tabs = await Promise.all([true, false].map((allowShare) => f.decide(review.ticket, { allowShare })));
  assert.equal(tabs[0].shared, true);
  assert.equal(tabs[1].status, 'confirmation_expired');
  assert.deepEqual(await output(job), { status: 'ok', network: true, untrusted: true, items: review.items });
  assert.equal((await f.pending()).length, 0);
  assert.ok(!JSON.stringify([await f.page('status'), f.saved]).includes('sample tutorial'));
});

test('legacy network and save fields, mixed decisions and replacement data cannot authorize sharing', async () => {
  for (const choice of [{ allowNetwork: true }, { allowSave: true }, { allowShare: 'true' }, { allowShare: 1 },
    { allowShare: true, items: [] }, { allowShare: true, allowNetwork: true }, { allowShare: true, actor: 'other' }, {}]) {
    const f = setup();
    const { notice, job } = await f.review();
    assert.equal((await f.decide(notice.ticket, choice)).status, 'declined');
    const result = await output(job);
    noItems(result);
    assert.equal(result.status, 'declined');
    assert.equal((await f.decide(notice.ticket, { allowShare: true })).status, 'confirmation_expired');
  }
  for (const choice of [{ allowShare: true }, { allowNetwork: true, allowShare: true }, { allowNetwork: true, query: 'changed' }]) {
    const f = setup();
    const job = f.invoke('search', query);
    const [request] = await f.pending();
    await f.decide(request.ticket, choice);
    assert.equal(f.sent.length, 0);
    assert.equal((await output(job)).status, 'query_not_sent');
  }
});

test('server permission caps override tool arguments and earlier ASK cards never run on upgrade', async () => {
  const f = setup('full');
  f.run.searchMode = () => 'read';
  assert.equal((await output(f.invoke('search', query))).status, 'read_mode_denied');
  f.run.searchMode = () => 'unknown';
  assert.equal((await output(f.invoke('read', { url }))).status, 'read_mode_denied');
  f.run.searchMode = () => 'ask';
  for (const extra of [{ permission: 'full' }, { mode: 'edit' }, { actor: 'gm' }, { allowShare: true },
    { session: 'other' }, { provider: 'auto' }, { save: 'none' }, { headers: {} }]) {
    assert.equal((await output(f.invoke('search', { ...query, ...extra }))).status, 'invalid_input');
  }
  assert.deepEqual(f.cards, []);
  assert.deepEqual(f.sent, []);
  const capped = f.invoke('search', query);
  const [request] = await f.pending();
  assert.equal((await f.decide(request.ticket, { allowNetwork: false })).status, 'query_not_sent');
  assert.equal((await output(capped)).status, 'query_not_sent');
  assert.deepEqual(f.sent, []);
  f.session.permission = 'ask';
  f.host.changed(f.session);
  f.run.searchMode = () => 'full';
  const job = f.invoke('search', query);
  const [outbound] = await f.pending();
  f.session.permission = 'edit';
  f.host.changed(f.session);
  assert.deepEqual(await f.pending(), [outbound]);
  assert.deepEqual(f.sent, []);
  await f.decide(outbound.ticket, { allowNetwork: true });
  const [share] = await f.pending();
  f.session.permission = 'full';
  f.host.changed(f.session);
  assert.deepEqual(await f.pending(), [share]);
  assert.equal((await f.decide(share.ticket, { allowShare: false })).status, 'local_only');
  assert.deepEqual(await output(job), { status: 'local_only', network: true });
  assert.deepEqual(f.cards, ['network', 'network', 'share']);
  assert.equal(f.sent.length, 1);
});

test('sensitive or ambiguous input never reaches the network or a prompt in any online mode', async () => {
  for (const permission of ['ask', 'edit', 'full']) {
    const f = setup(permission);
    const check = async (tool, args) => {
      const job = f.invoke(tool, args);
      assert.equal(f.cards.length, 0);
      const answer = await output(job);
      noItems(answer);
      assert.equal(answer.network, false);
      assert.ok(['sensitive_input', 'web_keywords_only', 'url_denied', 'invalid_input'].includes(answer.status));
    };
    for (const q of ['token sample', 'private key sample', '社外秘の会話履歴', 'ＡＰＩキー', 'system   prompt excerpt',
      'confidential note', '000-0000-0000', '０９０ー００００ー００００', '123-00-0000', 'aB7'.repeat(13),
      'fixture\u200bsecret', '\u2066public', 'sample.internal', 'read .env file', ' public', 'two\nlines', 'site:localhost',
      'session id sample', '000.0000.0000']) {
      await check('search', { ...query, q });
    }
    for (const value of ['http://example.org/', 'https://localhost/', 'https://127.0.0.1/', 'https://intranet.local/',
      'https://intranet.example.org/', 'https://accounts.example.org/', url + '#%74oken',
      url + '?next=hidden', url + '/signin', url + '/private/test', url + '/%75sers/test', url + '/%0d',
      url + '/%73ecret/test', url + '/%252e', url + '/..', url + '/token-sample', url + '/000-0000-0000',
      url + '/' + 'ab'.repeat(17), ' ' + url, url + '//other']) await check('read', { url: value });
    assert.deepEqual(f.cards, []);
    assert.deepEqual(f.sent, []);
  }
});

test('FULL keeps storage, crawling, refreshes, non-default indexes and manual searches outside automation', async () => {
  const f = setup('full');
  const docs = 'https://docs.python.org/3/library/pathlib.html';
  const decline = async (tool, args) => {
    const job = f.invoke(tool, args);
    const [notice] = await f.pending();
    assert.equal(notice.tool, tool);
    assert.equal(notice.share, undefined);
    await f.decide(notice.ticket, { allowNetwork: false });
    assert.ok(['declined', 'query_not_sent'].includes((await output(job)).status));
  };
  await decline('read', { url: docs, save: 'session' });
  await decline('crawl', { url: docs, max_pages: 1 });
  await decline('search', { source: 'python', q: 'pathlib', refresh: true });
  await decline('search', { source: 'crossref', q: 'pathlib' });
  for (const provider of [{ provider: 'wiby' },
    { provider: 'searxng', origin: 'https://index.example.org', engine: 'fixture', permitted: true }]) {
    assert.equal((await f.page('webProvider', provider)).status, 'web_configured');
    await decline('search', query);
  }
  await f.page('webProvider', { provider: 'off' });
  assert.equal((await output(f.invoke('search', query))).status, 'provider_not_configured');
  assert.deepEqual(f.sent, []);
  assert.equal(f.host.pool.bytes, 0);
  await f.page('webProvider', { provider: 'auto' });
  const manual = await f.page('invoke', { tool: 'search', args: query, actor: 'gm', permission: 'full' });
  assert.equal(manual.notice.actor, 'page');
  assert.equal(f.sent.length, 0);
  const response = await f.decide(manual.notice.ticket, { allowNetwork: true });
  assert.equal(response.items[0].excerpt, searchRow.snippet);
  assert.deepEqual(f.cards, Array(7).fill('network'));
  assert.equal((await f.pending()).length, 0);
  await f.page('tools', { enabled: false });
  noItems(await output(f.invoke('search', query)));
  noItems(await output(f.invoke('read', { url })));
  assert.equal(f.sent.length, 1);
});

test('READ, expiry, cancellation, turn, workspace, model and provider changes revoke reviews', async () => {
  for (const invalidate of [
    (f) => { f.session.permission = 'read'; },
    (f) => { f.session.permission = 'edit'; f.host.changed(f.session); f.session.permission = 'ask'; f.host.changed(f.session); },
    (f) => f.advance(90000),
    (f) => f.run.ac.abort(),
    (f) => f.lease.dispose(),
    (f) => { f.run.turnId = 'later-turn'; },
    (f) => f.store.runs.set(f.session.id, { ac: new AbortController() }),
    (f) => { f.session.modelRef = 'fixture/other'; },
    (f) => { f.session.workspace = 'another-fixture'; },
    (f) => f.page('webProvider', { provider: 'auto' }),
    (f) => f.page('webProvider', { provider: 'off' }),
    (f) => f.page('tools', { enabled: false }),
    (f) => f.page('clear'),
  ]) {
    const f = setup();
    const { job, notice } = await f.review();
    await invalidate(f);
    assert.equal((await f.pending()).length, 0);
    assert.equal((await f.decide(notice.ticket, { allowShare: true })).status, 'confirmation_expired');
    const answer = await output(job);
    noItems(answer);
    assert.ok(['confirmation_expired', 'cancelled', 'read_mode_denied', 'session_unavailable'].includes(answer.status));
  }
  const f = setup();
  const ac = new AbortController();
  const { job, notice } = await f.review('search', query, { allowNetwork: true }, ac.signal);
  ac.abort();
  assert.equal((await f.decide(notice.ticket, { allowShare: true })).status, 'confirmation_expired');
  noItems(await output(job));
});

test('automatic reads stop after robots on any downgrade, including a changing turn cap', async () => {
  for (const [mode, lower, cap] of [['edit', 'read'], ['edit', 'ask'], ['full', 'edit'], ['full', 'ask', true]]) {
    const f = setup(mode);
    const original = f.replies.robots;
    f.replies.robots = () => {
      if (cap) f.run.searchMode = () => lower;
      else {
        f.session.permission = lower;
        f.host.changed(f.session);
      }
      return original;
    };
    const answer = await output(f.invoke('read', { url }));
    noItems(answer);
    assert.ok(['read_mode_denied', 'cancelled', 'confirmation_expired'].includes(answer.status));
    assert.deepEqual(f.sent, [new URL('/robots.txt', url).href]);
    assert.deepEqual(f.cards, []);
    assert.equal(f.host.state(f.session).active.size, 0);
    assert.equal(f.host.pool.bytes, 0);
  }
});

test('automatic search is bound to the live turn and provider through final delivery', async () => {
  const downgrade = (f) => {
    f.session.permission = 'edit';
    f.host.changed(f.session);
    f.session.permission = 'full';
    f.host.changed(f.session);
  };
  for (const revoke of [downgrade, (f) => { f.session.permission = 'ask'; },
    (f) => { f.run.searchMode = () => 'read'; }, (f) => { f.session.kind = 'gm'; },
    (f) => { f.run.origin = 'partner'; }, (f) => { f.run.turnId = 'changed'; },
    (f) => { f.run.model.ref = 'changed'; }, (f) => { f.session.modelRef = 'changed'; },
    (f) => f.run.ac.abort(), (f) => f.lease.dispose(), (f) => f.page('clear'),
    (f) => f.page('tools', { enabled: false }), (f) => f.page('webProvider', { provider: 'auto' }),
    (f) => f.page('webProvider', { provider: 'off' })]) {
    for (const during of [true, false]) {
      const f = setup('full');
      if (during) f.replies.search = async () => { await revoke(f); return json(web()); };
      const ready = await f.invoke('search', query);
      if (!during) {
        assert.equal(ready.summary, 'ok');
        await revoke(f);
      }
      const result = JSON.parse(ready.output);
      noItems(result);
      assert.ok(['cancelled', 'confirmation_expired', 'read_mode_denied'].includes(result.status));
      assert.equal(f.sent.length, 1);
      assert.deepEqual(f.cards, []);
    }
  }
  const f = setup('edit');
  const late = await f.invoke('search', query);
  f.advance(90000);
  assert.equal(JSON.parse(late.output).status, 'confirmation_expired');
});

test('concurrent automatic results stay separate and a cancelled read cannot cancel its peer', async () => {
  const f = setup('edit');
  f.replies.search = (u) => {
    const title = u.searchParams.get('q');
    return json(web([{ ...searchRow, title }]), title === 'one' ? { vary: '*' } : { 'cache-control': 'no-store' });
  };
  const jobs = ['one', 'two', 'three'].map((q) => f.invoke('search', { ...query, q }));
  assert.equal((await output(jobs[2])).status, 'busy');
  assert.equal((await output(jobs[1])).items[0].title, 'two');
  assert.equal((await output(jobs[0])).items[0].title, 'one');
  assert.deepEqual((await f.page('status')).audit.map((row) => row.excerptRules), [['no_store'], ['vary']]);
  const ac = new AbortController();
  const first = f.invoke('read', { url }, ac.signal);
  const second = f.invoke('read', { url });
  ac.abort();
  assert.equal((await output(first)).status, 'cancelled');
  assert.equal((await output(second)).items[0].verified_body, true);
  assert.deepEqual(f.sent.slice(2), [new URL('/robots.txt', url).href, url]);
  assert.deepEqual(f.cards, []);
  assert.equal(f.host.state(f.session).flights.size, 0);
});

test('automatic responses distinguish withheld content, no results, use restrictions and transport errors', async () => {
  const f = setup('edit');
  for (const [tool, reply, status] of [
    ['search', json(web([]), { 'cache-control': 'no-store' }), 'no_match_in_scope'],
    ['search', json({}, { vary: '*' }), 'invalid_document'],
    ['search', json(web(), { 'cache-control': 'private, no-store' }), 'not_public'],
    ['search', json(web(), { vary: 'Cookie' }), 'not_public'],
    ['search', json(web(), { 'content-signal': 'search=no', vary: '*' }), 'use_denied'],
    ['search', () => { throw new Error('not-for-model'); }, 'unavailable'],
    ['read', response(pageText, 'text/html', { 'cache-control': 'no-store' }), 'local_only'],
    ['read', response(pageText, 'text/html', { 'x-robots-tag': 'noarchive' }), 'local_only'],
    ['read', response(pageText, 'text/html', { 'content-signal': 'ai-input=no' }), 'use_denied'],
    ['read', () => { throw new Error('not-for-model'); }, 'unavailable'],
  ]) {
    f.replies[tool] = reply;
    const answer = await output(f.invoke(tool, tool === 'search' ? query : { url }));
    assert.deepEqual(answer, { status, network: true });
  }
  assert.deepEqual(f.cards, []);
  assert.equal(f.host.pool.bytes, 0);
  assert.doesNotMatch(JSON.stringify(await f.page('status')), /not-for-model|excerptRules/);
});

test('parallel callers receive only their own result, with a final check before delivery', async () => {
  const f = setup();
  f.replies.search = (u) => json(web([{ ...searchRow, title: u.searchParams.get('q') }]));
  const jobs = ['first', 'second'].map((q) => f.invoke('search', { ...query, q }));
  const pending = await f.pending();
  await Promise.all(pending.map((p) => f.decide(p.ticket, { allowNetwork: true })));
  const reviews = await f.pending();
  assert.equal(reviews.length, 2);
  for (const r of reviews.reverse()) await f.decide(r.ticket, { allowShare: r.items[0].title === 'second' });
  assert.deepEqual(await output(jobs[0]), { status: 'local_only', network: true });
  assert.equal((await output(jobs[1])).items[0].title, 'second');
  const { notice, job } = await f.review();
  await f.decide(notice.ticket, { allowShare: true });
  const ready = await job;
  await f.page('webProvider', { provider: 'off' });
  await f.page('webProvider', { provider: 'auto' });
  assert.equal(JSON.parse(ready.output).status, 'confirmation_expired');
});

test('errors, no matches and restricted pages return a reason without results or another prompt', async () => {
  for (const [reply, expected] of [
    [json(web([])), 'no_match_in_scope'], [json(web([{ ...searchRow, url: 'http://localhost/' }])), 'web_no_safe_results'],
    [json(web(), { 'cache-control': 'private' }), 'not_public'], [json({}), 'invalid_document'],
    [() => { throw new Error('not-for-model'); }, 'unavailable'],
  ]) {
    const f = setup();
    f.replies.search = reply;
    const { job, notice } = await f.review();
    assert.equal(notice, undefined);
    const answer = await output(job);
    noItems(answer);
    assert.equal(answer.status, expected);
  }
  for (const headers of [{ 'cache-control': 'no-store' }, { 'x-robots-tag': 'noarchive' }, { 'content-signal': 'ai-input=no' }]) {
    const f = setup();
    f.replies.read = response(pageText, 'text/html', headers);
    const { job, notice } = await f.review('read', { url });
    assert.equal(notice, undefined);
    assert.equal((await output(job)).status, headers['content-signal'] ? 'use_denied' : 'local_only');
  }
});

test('body verification, snippet limits, save consent and manual search remain independent', async () => {
  const f = setup();
  const docs = 'https://docs.python.org/3/library/zipfile.html';
  f.replies.read = response(pageText, 'text/html', { 'x-robots-tag': 'max-snippet: 13' });
  const { job, notice, screen } = await f.review('read', { url: docs, save: 'session' }, { allowNetwork: true, allowSave: true });
  assert.ok(screen.saved && screen.collection);
  assert.deepEqual(notice.items, [{ title: 'Public guide', url: docs, excerpt: 'Original page', verified_body: true }]);
  assert.equal((await f.decide(notice.ticket, { allowShare: false })).status, 'local_only');
  assert.deepEqual(await output(job), { status: 'local_only', network: true });
  const fresh = await f.review('read', { url });
  assert.equal(fresh.screen.saved, false);
  await f.decide(fresh.notice.ticket, { allowShare: true });
  const result = await output(fresh.job);
  assert.deepEqual(result.items, fresh.notice.items);
  assert.equal(result.items[0].verified_body, true);
  const manual = await f.page('invoke', { tool: 'search', args: query });
  const own = await f.decide(manual.notice.ticket, { allowNetwork: true });
  assert.equal(own.items[0].excerpt, searchRow.snippet);
  assert.equal((await f.pending()).length, 0);
});

const announcement = '春空の発売日は四月一日です。';
const introduction = '製品に関するお知らせをこちらでご案内します。';
test('cancelling an active large-page parser removes its listener before completion', async () => {
  const ac = new AbortController();
  const result = parsePage({ url, text: '<main>' + '説明文。'.repeat(26000) + '</main>',
    contentType: 'text/html', headers: {}, excerptAllowed: true }, ac.signal);
  await Promise.resolve();
  assert.equal(getEventListeners(ac.signal, 'abort').length, 1);
  ac.abort();
  await assert.rejects(result, /cancelled/);
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0);
});

test('one public read selects Japanese evidence beyond a long introduction, with or without a query', async () => {
  for (const body of ['<p>' + introduction.repeat(64) + announcement + '</p>',
    ('<p>' + introduction + '</p>').repeat(180) + '<h2>発売日</h2><p>' + announcement + '</p>',
    '<p>2026年12月1日</p><p>' + introduction + '</p><p>' + announcement + '</p>',
    '<p><a href="/overview">春空</a>の発売日は四月一日です。</p><p><a href="/more">過去のお知らせ</a></p>']) {
    for (const args of [{ url }, { url, q: '発売日' }]) {
      const f = setup('edit');
      f.replies.read = response('<title>春空</title><main><h1>春空</h1>' + body + '</main>', 'text/html');
      const result = await output(f.invoke('read', args));
      assert.equal(result.status, 'ok');
      assert.equal(result.items.length, 1);
      const [item] = result.items;
      assert.equal(item.url, url);
      assert.equal(item.verified_body, true);
      assert.ok(item.excerpt.includes(announcement) && Array.from(item.excerpt).length <= 160);
      assert.doesNotMatch(item.excerpt, /https?|overview|過去のお知らせ/);
      assert.deepEqual(f.sent, [new URL('/robots.txt', url).href, url]);
      assert.deepEqual([f.cards, f.saved, f.host.pool.bytes], [[], [], 0]);
      f.lease.dispose();
    }
  }
});

const fact = 'The model supports a context window of 32,768 tokens.';
const intro = 'This document describes the model and its intended use. ';
const outline = (link) => '<ul>' + Array.from({ length: 20 }, (_, i) =>
  '<li><a href="' + link + i + '">Section ' + i + '</a></li>').join('') + '</ul>';
const wideOutline = Array.from({ length: 80 }, (_, i) =>
  '<a href="#topic-' + i + '">Topic ' + i + '</a>').join(' | ');
const modelCard = (start) => '<title>Example Model Card</title><main>' + start +
  '<h2>Capabilities</h2><p>' + fact + '</p></main>';

for (const [label, html] of [
  ['fragment outline', modelCard(outline('#section-'))],
  ['public link list', modelCard(outline('https://references.example.net/article-'))],
  ['English preface', modelCard('<p>' + intro.repeat(20) + '</p>')],
  ['long paragraph', '<main><p>' + intro.repeat(18) + fact + '</p></main>'],
]) {
  test('a public model card supplies a verbatim fact following its ' + label, async () => {
    const f = setup('edit');
    f.replies.read = response(html, 'text/html');
    const answer = await output(f.invoke('read', { url }));
    assert.equal(answer.status, 'ok');
    assert.equal(answer.items[0].excerpt, fact);
    assert.equal(answer.items[0].url, url);
    assert.equal(answer.items[0].verified_body, true);
    assert.deepEqual(f.sent, [new URL('/robots.txt', url).href, url]);
    assert.deepEqual(f.cards, []);
    assert.ok((await f.page('status')).audit.every((row) => !('shareReason' in row)));
    f.lease.dispose();
  });
}

test('a clipped opening is checked to the end of its original line before selecting a later fact', async () => {
  for (const suffix of ['', ' Confidential sample.', ' <a href="/private/file">More</a>', ' [redacted]']) {
    const f = setup('ask', 'gm');
    f.replies.read = response(modelCard('<p>' + wideOutline + suffix + '</p>'), 'text/html');
    const { screen, notice, job } = await f.review('read', { url });
    assert.ok(screen.hits[0].clipped && !screen.hits[0].text.includes(fact));
    if (suffix) {
      assert.equal(notice, undefined);
      assert.deepEqual(await output(job), { network: true, status: 'local_only' });
      assert.equal((await f.page('status')).audit[0].shareReason, 'no_passage');
    } else {
      assert.deepEqual(notice.items, [{ url, title: 'Example Model Card', excerpt: fact, verified_body: true }]);
      await f.decide(notice.ticket, { allowShare: true });
      assert.deepEqual((await output(job)).items, notice.items);
    }
    assert.deepEqual(f.sent, [new URL('/robots.txt', url).href, url]);
    f.lease.dispose();
  }
});

test('navigation alone is not verified text, and a query does not fall back to another section', async () => {
  for (const [html, q] of [
    ['<main><p>Table of contents</p>' + outline('#part-') + '<p>Back to top</p></main>'],
    ['<main><p>目次</p>' + outline('https://references.example.net/topic-') + '</main>'],
    [modelCard(outline('#part-')), 'unlisted'],
    [modelCard('<p>Confidential sample.</p>'), 'sample'],
  ]) {
    const f = setup('edit');
    f.replies.read = response(html, 'text/html');
    const args = q ? { url, q } : { url };
    assert.deepEqual(await output(f.invoke('read', args)), { status: 'local_only', network: true });
    assert.equal((await f.page('status')).audit[0].shareReason, 'no_passage');
    assert.deepEqual(f.sent, [new URL('/robots.txt', url).href, url]);
    f.lease.dispose();
  }
});

test('a Markdown card can supply a short measured fact after a local outline and an English introduction', async () => {
  const f = setup('full');
  const detail = 'The model has 3 billion parameters.';
  const contents = Array.from({ length: 24 }, (_, i) => '- [Part ' + i + '](#part-' + i + ')');
  const card = ['# Example card', ...contents, intro.repeat(12), '## Specifications', detail].join('\n');
  f.replies.read = response(card, 'text/markdown');
  const answer = await output(f.invoke('read', { url }));
  assert.equal(answer.items?.[0]?.excerpt, detail);
  assert.equal(answer.items[0].verified_body, true);
  assert.deepEqual(f.sent, [new URL('/robots.txt', url).href, url]);
  f.lease.dispose();
});

test('a later paragraph cannot override a protected opening or a site restriction', async () => {
  for (const [opening, headers] of [
    ['<p>Confidential sample.</p>'], ['<p>[redacted]</p>'], ['<p>非公開の資料です。</p>'],
    ['<p><a href="/private/file">Contents</a></p>'], ['<p>https://links.example.org/test</p>'],
    ['<p>See <a href="https://references.example.net/article">the original</a>.</p>'],
    ['<p>Private message.</p>' + outline('#part-')],
    ['<p><a href="https://references.example.net/article" rel="nofollow">Contents</a></p>'],
    [outline('#part-'), { 'cache-control': 'no-store' }], [outline('#part-'), { vary: '*' }],
    [outline('#part-'), { 'x-robots-tag': 'noarchive' }], ['<span data-nosnippet>Section</span>'],
  ]) {
    const f = setup('full');
    f.replies.read = response(modelCard(opening), 'text/html', headers);
    assert.deepEqual(await output(f.invoke('read', { url })), { status: 'local_only', network: true });
    assert.equal(f.sent.length, 2);
    assert.deepEqual([f.cards, f.saved], [[], []]);
    f.lease.dispose();
  }
});

test('a large article uses the same bounded evidence for the GM review and delivery', async () => {
  const f = setup('ask', 'gm');
  const html = '<title>春空</title><script>' + ' '.repeat(100000) + '</script><main><h1>春空</h1>' +
    '<p>' + introduction.repeat(35) + '</p><p>' + announcement + '</p></main>';
  f.replies.read = response(html, 'text/html', { 'x-robots-tag': 'max-snippet: 12' });
  const { notice, job } = await f.review('read', { url });
  assert.deepEqual(notice.items, [{ title: '春空', url, verified_body: true, excerpt: announcement.slice(0, 12) }]);
  await f.decide(notice.ticket, { allowShare: true });
  assert.deepEqual((await output(job)).items, notice.items);
  assert.deepEqual(f.cards, ['network', 'share']);
  assert.equal(f.sent.length, 2);
  assert.ok(!JSON.stringify(await f.page('status')).includes(announcement));
  f.lease.dispose();
});

test('titles, boilerplate, hidden text and private or restricted passages cannot verify a page', async () => {
  for (const [html, headers] of [
    ['<h1>春空</h1><div hidden>' + announcement + '</div>'],
    ['<p>春空</p><p>お問い合わせ</p><p>All rights reserved.</p>'],
    ['<h1>春空</h1><p>2026年12月1日</p><p>詳しくはこちら</p>'],
    ['<a href="/more">過去のお知らせ</a>'],
    ['<p><a href="/more">過去のお知らせ</a> | <a href="/guide">利用案内</a></p>'],
    ['<p>---</p><p>© 2026</p>'],
    ['<p>春空の発売日は<a href="/private/info">四月一日</a>です。</p>'],
    ['<p>' + announcement + ' [redacted]</p>'],
    ['<p>' + announcement + ' 非公開の資料です。</p>'],
    ['<p data-nosnippet>' + announcement + '</p>'],
    ['<p>' + announcement + '</p>', { 'cache-control': 'no-store' }],
    ['<p>' + announcement + '</p>', { vary: '*' }],
    ['<p>' + announcement + '</p>', { 'x-robots-tag': 'noarchive' }],
  ]) {
    const f = setup('full');
    f.replies.read = response('<title>春空</title><main>' + html + '</main>', 'text/html', headers);
    assert.deepEqual(await output(f.invoke('read', { url })), { status: 'local_only', network: true });
    assert.equal(f.sent.length, 2);
    assert.deepEqual([f.cards, f.saved], [[], []]);
    f.lease.dispose();
  }
});

test('preview limits, private paths, encoded fields and untrusted index snippets', () => {
  const plan = { name: 'search', args: {}, web: provider };
  const candidate = { url, name: 'Fixture', via: provider.provider, excerpt: 'Public text', verified_body: true };
  const preview = (items, p = plan) => sharePreview(p, { status: 'ok', network: true, scope: 'web', items });
  for (const path of ['?query=private', '#fragment', '/users/hidden', '/profile/hidden', '/%70rivate/hidden', '/login', '/%0a']) {
    noItems(preview([{ ...candidate, url: url + path }]));
  }
  for (const text of ['[redacted]', 'token: synthetic', 'https://hidden.example.org/', 'x\u202ehidden', 'any'.repeat(100) + ' password=hidden']) {
    const [item] = preview([{ ...candidate, excerpt: text }]).items;
    assert.equal(item.verified_body, false);
    assert.ok(!item.excerpt);
  }
  const other = { ...plan, web: { provider: 'searxng', endpoint: 'https://index.example.org/search' } };
  assert.ok(!preview([candidate], other).items[0].excerpt);
  const many = Array.from({ length: 10 }, (_, i) => ({ ...candidate, url: url + i, excerpt: '短文'.repeat(250) }));
  const limited = preview(many);
  assert.equal(limited.items.length, 3);
  assert.ok(limited.items.reduce((total, i) => total + (i.excerpt?.length || 0), 0) <= 240);
  assert.ok(limited.items.every((item) => !item.verified_body && (item.excerpt?.length || 0) <= 160));
  const read = { name: 'read', url, args: {} };
  const hit = { url, text: 'Page evidence', shareLimit: 20 };
  const document = { status: 'ok', network: true, source: { url, title: 'Page' }, hits: [hit] };
  for (const result of [{ ...document, hits: [] }, { ...document, hits: [], match: 'no_match_in_scope' },
    { ...document, source: { url: url + '/swapped' } }, { ...document, hits: [{ ...hit, url: url + '/swapped' }] },
    { ...document, hits: [{ ...hit, shareLimit: 0 }] }, { ...document, hits: [{ ...hit, text: 'session id sample' }] }]) {
    assert.deepEqual(sharePreview(read, result), { status: 'local_only', network: true });
  }
});

test('persistent opt-outs do not retain an endpoint or enable an ineligible turn', async () => {
  const f = setup();
  await f.page('webProvider', { provider: 'off' });
  await f.page('tools', { enabled: false });
  const restored = f.saved.at(-1);
  assert.ok(!JSON.stringify(restored).includes(provider.endpoint));
  const restarted = { sessions: new Map([[restored.id, restored]]), runs: new Map() };
  const status = await searchHost(restarted).page(restored, { action: 'status' });
  assert.equal(status.enabled, false);
  assert.equal(status.webProvider, null);
  assert.equal((await searchHost(restarted).page(restored, { action: 'invoke', tool: 'search', args: query })).status,
    'provider_not_configured');
  const g = setup();
  g.lease.dispose();
  for (const kind of ['orch', 'swarm', 'review', 'skill']) {
    g.run.kind = kind;
    assert.equal(attachSearch(g.store, g.session, g.run, g.settings), null);
  }
  g.run.kind = 'turn';
  for (const kind of ['review', 'character', 'skill']) {
    g.session.kind = kind;
    assert.equal(attachSearch(g.store, g.session, g.run, g.settings), null);
  }
  delete g.session.kind;
  g.session.partner = true;
  assert.equal(attachSearch(g.store, g.session, g.run, g.settings), null);
});

try {
  for (const [label, fn] of tests) {
    const timer = setTimeout(() => { throw new Error('Unresolved synthetic request'); }, 5000);
    try { await fn(); console.log('PASS', label); }
    catch (err) {
      console.log('FAIL', label, err.name, String(err.stack).match(/search-share-test\.mjs:\d+:\d+/)?.[0] || '');
      process.exitCode = 1;
    } finally { clearTimeout(timer); }
  }
} finally { await cleanup(); }
