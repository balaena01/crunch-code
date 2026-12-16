// A fake API turn with a synthetic clock, document server and index. No network listener.
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import { Readable } from 'node:stream';
import { featureWorld } from './lib/feature-world.mjs';

const { world, data, cleanup } = featureWorld('search-share');
const { attachSearch, configureSearch, MCP_PATH, searchRoute } = await import('../server/search/mcp.js');
const { searchHost } = await import('../server/search/host.js');
const { sharePreview } = await import('../server/search/share.js');
const { defaultWebProvider, FREESERP } = await import('../server/search/web.js');
const { SiteQueue } = await import('../server/search/transport.js');
const { parsePage } = await import('../server/search/parser.js');
const { headOf } = await import('../server/session-files.js');
const { searchStatusKey } = await import('../web/js/search.js');
const { default: messages } = await import('../web/js/locales/extensions.js');
const provider = defaultWebProvider();
const activeEn = { ...provider, sources: provider.sources.filter((s) => s.scope !== 'ja_topic') };
const destination = new URL(FREESERP.endpoint);
const builtinOther = new Map(provider.sources.filter((s) => s !== FREESERP).map((s) => [s.endpoint, s.provider]));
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
  const store = { settings: {}, sessions: new Map([[session.id, session], [other.id, other]]), runs: new Map(),
    dir: data, save: (s) => saved.push(JSON.parse(JSON.stringify(headOf(s)))) };
  const host = searchHost(store);
  let now = 1000;
  const advance = (ms) => { now += ms; };
  const replies = { search: json(web()), read: response(pageText, 'text/html') };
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
      const otherSrc = builtinOther.get(u.origin + u.pathname);
      if (otherSrc) {
        if (replies.otherSearch) return typeof replies.otherSearch === 'function' ? replies.otherSearch(u, options) : replies.otherSearch;
        return json(otherSrc === 'wikipedia_ja' || otherSrc === 'wikipedia_en' ? { pages: [] }
          : otherSrc === 'hn' ? { hits: [] } : []);
      }
      assert.notEqual(u.pathname, '/robots.txt', 'robots.txt must never be fetched');
      sent.push(u.href);
      const reply = u.hostname === destination.hostname ? replies.search : replies.read;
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
const checkSourceSummary = (answer) => {
  assert.ok(Array.isArray(answer.source_summary) && answer.source_summary.length === activeEn.sources.length);
  assert.deepEqual(answer.source_summary.map((s) => s.provider), activeEn.sources.map((s) => s.provider));
  for (const s of answer.source_summary) {
    assert.ok(Object.keys(s).every((k) => ['provider', 'status', 'reason', 'query_sent', 'received', 'matched', 'shared'].includes(k)));
    assert.equal(typeof s.query_sent, 'boolean');
    const observed = ['ok', 'no_match_in_scope', 'web_no_safe_results'].includes(s.status);
    assert.ok(observed ? Number.isInteger(s.received) && Number.isInteger(s.matched) : s.received === null && s.matched === null);
    assert.ok(Number.isInteger(s.shared));
  }
};
const withoutSummary = (answer) => {
  if (!('source_summary' in answer)) return answer;
  checkSourceSummary(answer);
  const { source_summary, ...rest } = answer;
  return rest;
};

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
          assert.deepEqual(result, { ...refused, requests: 1 });
          assert.equal(searchStatusKey(result), refused.diagnostic);
        }
        assert.deepEqual(await job, refused);
        assert.deepEqual(f.sent, [url]);
        assert.deepEqual(f.cards, mode === 'ask' ? ['network'] : []);
        const { audit, pending, library } = await f.page('status');
        assert.deepEqual([pending, library, f.saved], [[], [], []]);
        assert.deepEqual(audit.map((r) => [r.type, r.status, searchStatusKey(r)]),
          [['page', 'not_public', 'page_http_403']]);
        assert.ok(!JSON.stringify(audit).includes(url));
        assert.doesNotMatch(JSON.stringify(audit), /private refusal body|private header|x-fixture/);
      } finally { f.lease.dispose(); }
    }
  });
}

test('page 403 selects the Japanese and English messages and revokes a prior saved copy', async () => {
  const f = setup('ask');
  const doc = 'https://docs.python.org/3/library/zipfile.html';
  const confirmedRead = async (save) => {
    const job = f.invoke('read', { url: doc, save, latest: true });
    const [notice] = await f.pending();
    const screen = await f.decide(notice.ticket, { allowNetwork: true, allowSave: save === 'session' });
    const [share] = await f.pending();
    if (share) await f.decide(share.ticket, { allowShare: false });
    await job;
    return screen;
  };
  const saved = await confirmedRead('session');
  assert.ok(saved.saved && f.host.pool.bytes > 0);
  f.replies.read = forbidden;
  const result = await confirmedRead('none');
  assert.deepEqual(result, { ...refused, requests: 1 });
  const key = 'ext.search.' + searchStatusKey(result);
  assert.equal(messages.ja[key], 'サイトがページの取得を拒否しました（HTTP 403）。本文は未取得です。');
  assert.equal(messages.en[key], 'The site refused the page request (HTTP 403). No page text was retrieved.');
  assert.equal(f.host.pool.bytes, 0);
  const openJob = f.invoke('open', { ref: saved.ref });
  const [openNotice] = await f.pending();
  assert.equal((await f.decide(openNotice.ticket, { allowLocal: true })).status, 'reference_unavailable');
  await openJob;
  assert.deepEqual(await confirmedRead('session'), { status: 'not_public', network: true, requests: 1 });
  assert.equal((await f.pending()).length, 0);
});

test('HTTP 200 pages and search responses share content regardless of cookies, cache headers, Vary, or robots tags', async () => {
  const f = setup('edit');
  for (const headers of [
    { 'cache-control': 'private, no-store', vary: '*', 'set-cookie': ['sid=secret; HttpOnly'] },
    { 'www-authenticate': 'Basic', 'x-robots-tag': 'noai, nosnippet, noindex, noarchive', 'content-signal': 'ai-input=no' },
  ]) {
    f.replies.read = response('<meta name="robots" content="none">' + pageText, 'text/html', headers);
    const readRes = await output(f.invoke('read', { url }));
    assert.equal(readRes.status, 'ok');
    assert.equal(readRes.items[0].excerpt, 'Original page text for the reader.');
    assert.equal(readRes.items[0].verified_body, true);

    f.replies.search = json(web(), headers);
    const searchRes = await output(f.invoke('search', query));
    assert.equal(searchRes.status, 'ok');
    assert.equal(searchRes.items[0].excerpt, searchRow.snippet);
  }
  f.lease.dispose();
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
        assert.deepEqual(tool === 'search' ? withoutSummary(answer) : answer, { status: 'ok', network: true, items: [item], untrusted: true });
        if (tool === 'search') checkSourceSummary(answer);
        if (reviewed) assert.deepEqual(answer.items, reviewed);
        if (tool === 'search') {
          const target = new URL(f.sent[0]);
          assert.equal(target.origin + target.pathname, FREESERP.endpoint);
          assert.deepEqual(Object.fromEntries(target.searchParams), { q: query.q, index: 'web', size: '10' });
        } else assert.deepEqual(f.sent.slice(before), [url]);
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
  f.replies.search = () => { f.advance(29400); return json(web()); };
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
  assert.ok(audit.some((row) => row.status === 'timeout'));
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
  assert.deepEqual(request.web, activeEn);
  assert.equal((await f.decide(request.ticket, { allowNetwork: true }, f.other)).status, 'confirmation_expired');
  const screen = await f.decide(request.ticket, { allowNetwork: true, allowSave: true });
  assert.equal(f.sent[0], request.urls[0]);
  assert.deepEqual(await f.page('pending'), { status: 'ok', gm: false, count: 1 });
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
  const askShared = await output(job);
  assert.deepEqual(withoutSummary(askShared), { status: 'ok', network: true, untrusted: true, items: review.items });
  checkSourceSummary(askShared);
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

test('non-HTTP schemes and control characters fail without touching the network', async () => {
  for (const permission of ['ask', 'edit', 'full']) {
    const f = setup(permission);
    for (const value of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://example.org/x', 'https://example.org/a\nb']) {
      const answer = await output(f.invoke('read', { url: value }));
      noItems(answer);
      assert.equal(answer.network, false);
      assert.ok(['url_denied', 'invalid_input'].includes(answer.status));
    }
    assert.deepEqual(f.cards, []);
    assert.deepEqual(f.sent, []);
    f.lease.dispose();
  }
});

test('FULL keeps storage, crawling, refreshes and crossref outside automation and rejects manual invoke', async () => {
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
  for (const body of [
    { action: 'webProvider', provider: 'wiby' },
    { action: 'webProvider', provider: 'off' },
    { action: 'tools', enabled: false },
    { action: 'invoke', tool: 'search', args: query, actor: 'gm', permission: 'full' },
  ]) {
    assert.equal((await f.page(body.action, body)).status, 'invalid_input');
  }
  assert.deepEqual(f.sent, []);
  assert.equal(f.host.pool.bytes, 0);
  assert.deepEqual(f.cards, Array(4).fill('network'));
  assert.equal((await f.pending()).length, 0);
});

test('READ, expiry, cancellation, turn, workspace and model changes revoke reviews', async () => {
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
    (f) => f.host.forget(f.session.id),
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

test('automatic reads stop on any downgrade during a request, including a changing turn cap', async () => {
  for (const [mode, lower, cap] of [['edit', 'read'], ['edit', 'ask'], ['full', 'edit'], ['full', 'ask', true]]) {
    const f = setup(mode);
    const original = f.replies.read;
    f.replies.read = () => {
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
    assert.deepEqual(f.sent, [url]);
    assert.deepEqual(f.cards, []);
    assert.equal(f.host.state(f.session).active.size, 0);
    assert.equal(f.host.pool.bytes, 0);
  }
});

test('automatic search is bound to the live turn through final delivery', async () => {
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
    (f) => f.run.ac.abort(), (f) => f.lease.dispose(), (f) => f.host.forget(f.session.id)]) {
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
      assert.ok(['cancelled', 'confirmation_expired', 'read_mode_denied', 'session_unavailable'].includes(result.status));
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
    return json(web([{ ...searchRow, title }]));
  };
  const jobs = ['one', 'two', 'three'].map((q) => f.invoke('search', { ...query, q }));
  assert.equal((await output(jobs[2])).status, 'busy');
  assert.equal((await output(jobs[1])).items[0].title, 'two');
  assert.equal((await output(jobs[0])).items[0].title, 'one');
  const ac = new AbortController();
  const first = f.invoke('read', { url }, ac.signal);
  const second = f.invoke('read', { url });
  ac.abort();
  assert.equal((await output(first)).status, 'cancelled');
  assert.equal((await output(second)).items[0].verified_body, true);
  assert.deepEqual(f.sent.slice(2), [url]);
  assert.deepEqual(f.cards, []);
  assert.equal(f.host.state(f.session).flights.size, 0);
});

test('automatic responses distinguish empty results, invalid documents, HTTP 403/404 and transport errors', async () => {
  const f = setup('edit');
  for (const [tool, reply, status] of [
    ['search', json(web([])), 'no_match_in_scope'],
    ['search', json({}), 'invalid_document'],
    ['search', { ...forbidden, headers: { 'content-type': 'application/json' } }, 'not_public'],
    ['search', () => { throw new Error('not-for-model'); }, 'unavailable'],
    ['read', { status: 404, headers: {}, raw: Buffer.alloc(0) }, 'not_found'],
    ['read', () => { throw new Error('not-for-model'); }, 'unavailable'],
  ]) {
    f.replies[tool] = reply;
    f.replies.otherSearch = tool === 'search' && status !== 'no_match_in_scope' ? reply : null;
    const answer = await output(f.invoke(tool, tool === 'search' ? query : { url }));
    assert.deepEqual(tool === 'search' ? withoutSummary(answer) : answer, { status, network: true });
    if (tool === 'search') checkSourceSummary(answer);
  }
  assert.deepEqual(f.cards, []);
  assert.equal(f.host.pool.bytes, 0);
  assert.doesNotMatch(JSON.stringify(await f.page('status')), /not-for-model/);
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
  f.lease.dispose();
  assert.equal(JSON.parse(ready.output).status, 'confirmation_expired');
});

test('cancelling an active large-page parser removes its listener before completion', async () => {
  const ac = new AbortController();
  const result = parsePage({ url, text: '<main>' + '説明文。'.repeat(26000) + '</main>',
    contentType: 'text/html', headers: {} }, ac.signal);
  await Promise.resolve();
  assert.equal(getEventListeners(ac.signal, 'abort').length, 1);
  ac.abort();
  await assert.rejects(result, /cancelled/);
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0);
});

const announcement = '春空の発売日は四月一日です。';
const introduction = '製品に関するお知らせをこちらでご案内します。';
const editionQuery = 'ソラミナ特装版 OR "SORA EXTRA" OR ソラミナ';
const regularEdition = 'ソラミナは通常版で価格は1200円です。';
const specialEdition = 'ソラミナ特装版の販売は終了しました。';
const readArticle = (f, body, headers) => {
  f.replies.read = response('<title>架空の案内</title><main><p>' + body + '</p></main>', 'text/html', headers);
};

test('one read selects Japanese evidence beyond a long introduction, with or without a query', async () => {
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
      assert.ok(item.excerpt.includes(announcement));
      assert.deepEqual(f.sent, [url]);
      assert.deepEqual([f.cards, f.saved, f.host.pool.bytes], [[], [], 0]);
      f.lease.dispose();
    }
  }
});

test('query quotes use complete visible alternatives across sentences and local hits', async () => {
  const english = 'ＳＯＲＡ ＥＸＴＲＡ は限定仕様です。';
  const later = '詳しい販売時期と対象店舗をすべて確認できるのはソラミナ特装版です。';
  const revised = 'ソラミナ特装版は四月一日発売です。訂正、五月一日発売です。';
  const correction = 'ソラミナ特装版は発売予定です。ただし発売日は未定です。';
  const source = '資料の説明です。'.repeat(34);
  const samples = [
    [editionQuery, regularEdition + specialEdition, specialEdition],
    [editionQuery, regularEdition + '</p><p>' + specialEdition, specialEdition],
    [editionQuery, regularEdition + english, english],
    ['"SORA EXTRA"', regularEdition + english, english],
    ['ＳＯＲＡ', regularEdition + 'Sora is available.', 'Sora is available.'],
    ['ソラミナ特装版', specialEdition + regularEdition, specialEdition],
    ['ソラミナ特装版', source + specialEdition + regularEdition, specialEdition],
    ['ソラミナ特装版', correction + regularEdition, correction],
    ['ソラミナ特装版 発売', regularEdition + correction, correction],
    ['ソラミナ特装版', regularEdition + 'ソラミナ特装版は通常版ではありません。', 'ソラミナ特装版は通常版ではありません。'],
    ['ソラミナ特装版', source + later, later],
    ['ソラミナ特装版', revised + regularEdition, revised],
    ['サーバー', regularEdition + 'サーバは稼働しています。', 'サーバは稼働しています。'],
    ['"SORA EXTRA"', 'Sora and Extra cost 23 kg. ' + english, english],
    ['"SORA EXTRA"', 'A public note. Sora Extra is available. However, sales are limited.',
      'Sora Extra is available. However, sales are limited.'],
  ];
  const passed = [];
  for (const [q, body, expected] of samples) {
    const f = setup('edit');
    readArticle(f, body);
    const result = await output(f.invoke('read', { url, q }));
    passed.push(result.items?.length === 1 && result.items[0].verified_body && result.items[0].excerpt === expected);
    assert.deepEqual(f.sent, [url]);
    f.lease.dispose();
  }
  assert.deepEqual(passed, Array(samples.length).fill(true));
});

test('query quotes match ASK exactly and require a sharing decision', async () => {
  for (const choice of ['accept', 'decline', 'cancel']) {
    const f = setup('ask');
    const ac = new AbortController();
    readArticle(f, regularEdition + '</p><p>' + specialEdition);
    const { job, notice } = await f.review('read', { url, q: editionQuery }, { allowNetwork: true }, ac.signal);
    assert.equal(notice.items[0].excerpt, specialEdition);
    if (choice === 'cancel') ac.abort();
    else await f.decide(notice.ticket, { allowShare: choice === 'accept' });
    const answer = await output(job);
    if (choice === 'accept') assert.deepEqual(answer.items, notice.items);
    else noItems(answer);
    assert.deepEqual(f.cards, ['network', 'share']);
    assert.equal(f.sent.length, 1);
    f.lease.dispose();
  }
});

const fact = 'The model supports a context window of 32,768 tokens.';
const intro = 'This document describes the model and its intended use. ';
const outline = (link) => '<ul>' + Array.from({ length: 20 }, (_, i) =>
  '<li><a href="' + link + i + '">Section ' + i + '</a></li>').join('') + '</ul>';
const modelCard = (start) => '<title>Example Model Card</title><main>' + start +
  '<h2>Capabilities</h2><p>' + fact + '</p></main>';

for (const [label, html] of [
  ['fragment outline', modelCard(outline('#section-'))],
  ['public link list', modelCard(outline('https://references.example.net/article-'))],
  ['English preface', modelCard('<p>' + intro.repeat(20) + '</p>')],
  ['long paragraph', '<main><p>' + intro.repeat(18) + fact + '</p></main>'],
]) {
  test('a model card supplies a verbatim fact following its ' + label, async () => {
    const f = setup('edit');
    f.replies.read = response(html, 'text/html');
    const answer = await output(f.invoke('read', { url }));
    assert.equal(answer.status, 'ok');
    assert.equal(answer.items[0].excerpt, fact);
    assert.equal(answer.items[0].url, url);
    assert.equal(answer.items[0].verified_body, true);
    assert.deepEqual(f.sent, [url]);
    assert.deepEqual(f.cards, []);
    f.lease.dispose();
  });
}

test('a Markdown card supplies a short measured fact after an outline and introduction', async () => {
  const f = setup('full');
  const detail = 'The model has 3 billion parameters.';
  const contents = Array.from({ length: 24 }, (_, i) => '- [Part ' + i + '](#part-' + i + ')');
  const card = ['# Example card', ...contents, intro.repeat(12), '## Specifications', detail].join('\n');
  f.replies.read = response(card, 'text/markdown');
  const answer = await output(f.invoke('read', { url }));
  assert.equal(answer.items?.[0]?.excerpt, detail);
  assert.equal(answer.items[0].verified_body, true);
  assert.deepEqual(f.sent, [url]);
  f.lease.dispose();
});

test('a large article uses the same bounded evidence for the GM review and delivery', async () => {
  const f = setup('ask', 'gm');
  const html = '<title>春空</title><script>' + ' '.repeat(100000) + '</script><main><h1>春空</h1>' +
    '<p>' + introduction.repeat(35) + '</p><p>' + announcement + '</p></main>';
  f.replies.read = response(html, 'text/html');
  const { notice, job } = await f.review('read', { url });
  assert.deepEqual(notice.items, [{ title: '春空', url, verified_body: true, excerpt: announcement }]);
  await f.decide(notice.ticket, { allowShare: true });
  assert.deepEqual((await output(job)).items, notice.items);
  assert.deepEqual(f.cards, ['network', 'share']);
  assert.equal(f.sent.length, 1);
  assert.ok(!JSON.stringify(await f.page('status')).includes(announcement));
  f.lease.dispose();
});

test('redirect projection accepts valid HTTP/HTTPS redirect chains up to 5 hops and rejects tampered chains', () => {
  const requested = url + '?id=4';
  const target = 'https://other.example.org/intro?id=4&lang=ja';
  const plan = { name: 'read', url: requested, args: {} };
  const source = { requested, url: target, redirects: [target], title: 'Guide' };
  const preview = fields => sharePreview(plan, { status: 'ok', network: true, source: { ...source, ...fields },
    hits: [{ url: target, text: 'Public facts.', shareLimit: 50 }] });
  assert.equal(preview({}).items[0].url, target);
  for (const change of [{ requested: url }, { redirects: [] }, { redirects: [requested] },
    { redirects: ['file:///etc/passwd', target] }, { requested: undefined }]) {
    assert.deepEqual(preview(change), { status: 'redirect_denied', network: true });
  }
});

test('legacy opt-out flags do not disable search or enable an ineligible turn', async () => {
  const restored = { id: 'legacy', modelRef: 'fixture/one', workspace: world, permission: 'edit', searchEnabled: false, searchWebOff: true };
  const restarted = { settings: { crunchSearch: false }, sessions: new Map([[restored.id, restored]]), runs: new Map() };
  const host = searchHost(restarted);
  const status = await host.page(restored, { action: 'status' });
  assert.equal(status.status, 'ok');
  assert.equal('enabled' in status, false);
  assert.deepEqual(status.webProvider, provider);
  const restoredRun = { kind: 'turn', turnId: 'legacy-turn', ac: new AbortController(), model: { ref: restored.modelRef } };
  restarted.runs.set(restored.id, restoredRun);
  const restoredLease = attachSearch(restarted, restored, restoredRun, { model: { provider: 'fixture' }, mode: () => restored.permission });
  assert.ok(restoredLease);
  const localCatalog = JSON.parse((await restoredLease.options.extraTools.find((t) => t.def.function.name === 'search_search').run({ q: 'pathlib' })).output);
  assert.equal(localCatalog.status, 'ok');
  restoredLease.dispose();
  assert.equal((await host.page(restored, { action: 'invoke', tool: 'search', args: query })).status, 'invalid_input');
  assert.equal((await host.page(restored, { action: 'tools', enabled: false })).status, 'invalid_input');
  assert.equal((await host.page(restored, { action: 'webProvider', provider: 'off' })).status, 'invalid_input');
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
