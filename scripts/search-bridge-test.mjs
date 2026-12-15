// Only loopback, temporary data and scripted peers. No production server or live model.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { featureWorld } from './lib/feature-world.mjs';
import { checkDataDir } from './lib/test-paths.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { world: temp, data, cleanup } = featureWorld('search-check');
const work = path.join(temp, 'work');
for (const dir of [data, work]) fs.mkdirSync(dir);
Object.assign(process.env, {
  CRUNCH_WORKSPACE: work,
  CRUNCH_CODEX_BIN: path.join(root, 'scripts', 'fixtures', 'fake-codex.mjs'), CODEX_HOME: work,
  CRUNCH_CLAUDE_BIN: path.join(root, 'scripts', 'fixtures', 'fake-claude.mjs'), CLAUDE_CONFIG_DIR: work,
  FAKE_SWARM_DUMP: '',
});
await checkDataDir();
const { searchHost } = await import('../server/search/host.js');
const { defaultWebProvider } = await import('../server/search/web.js');
const { SiteQueue } = await import('../server/search/transport.js');
const { attachSearch, configureSearch, SEARCH_PATH, MCP_PATH } = await import('../server/search/mcp.js');
const { searchInstructions, searchKit } = await import('../server/search/kit.js');
const { extensionsRoute } = await import('../server/routes/extensions.js');
const { needsPass, PagePass } = await import('../server/pass.js');
const { send } = await import('../server/mcp-serve.js');
const { mcpClient } = await import('./fixtures/fake-mcp-client.mjs');
const s = { id: 'regular', permission: 'ask', workspace: work };
const gm = { id: 'master', permission: 'edit', workspace: work, kind: 'gm' };
const store = { dir: path.join(data, 'sessions'), sessions: new Map([[s.id, s], [gm.id, gm]]), runs: new Map() };
const host = searchHost(store);
let now = Date.now();
const calls = [], chats = [];
const webQuery = { q: 'public fixture words', source: 'web' };
const candidate = { title: 'Fixture guide', url: 'https://manual.example.org/guide', snippet: 'Synthetic web excerpt' };
let webRequests = 0;
const panelProbe = { requests: 0, blocked: false };
host.resources.transport = async (u) => {
  if (u.origin + u.pathname === defaultWebProvider().endpoint) {
    webRequests++;
    assert.equal(u.searchParams.get('q'), webQuery.q);
    return { status: 200, headers: { 'content-type': 'application/json' },
      raw: Buffer.from(JSON.stringify({ ok: true, index: 'web', results: [candidate], ignored: 'fixture-raw-response' })) };
  }
  calls.push(u.pathname);
  if (u.hostname !== 'docs.python.org') throw new Error('unexpected synthetic site');
  if (u.pathname === '/3/library/limited.html') return { status: 429, headers: { 'retry-after': '120' }, raw: Buffer.alloc(0) };
  const robots = u.pathname === '/robots.txt';
  return {
    status: 200, headers: { 'content-type': robots ? 'text/plain' : 'text/html' },
    raw: Buffer.from(robots ? 'User-agent: *\nAllow: /' : '<main><h1>Fixture</h1><p>Windows fixture-only excerpt</p><p>Windows install</p></main>'),
  };
};
host.resources.queue = new SiteQueue(() => now, async (ms) => { now += ms; });
const pagePass = new PagePass({ dataDir: data });
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/api/pass') {
      const r = pagePass.issue(req);
      return send(res, r.status, r.body, r.cookie ? { 'Set-Cookie': r.cookie } : {});
    }
    const echoError = u.pathname === '/echo/v1/chat/completions';
    if (u.pathname === '/v1/chat/completions' || echoError) {
      let body = '';
      for await (const chunk of req) body += chunk;
      chats.push(JSON.parse(body));
      const reply = chats.at(-1).messages.find((m) => m.role === 'tool');
      if (echoError && reply) return send(res, 502, { echo: reply.content });
      const args = echoError || chats.length === 3 ? webQuery : { q: 'Python parallel tasks' };
      const call = { index: 0, id: 'tool-' + chats.length, type: 'function', function: { name: 'search_search', arguments: JSON.stringify(args) } };
      const delta = echoError || [1, 3, 4].includes(chats.length) ? { tool_calls: [call] } : { content: 'finished' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    }
    if (u.pathname === SEARCH_PATH || u.pathname === MCP_PATH) {
      if (needsPass(req.method, u.pathname) && !pagePass.valid(req)) return send(res, 403, { pass: 'needed' });
      if (u.pathname === SEARCH_PATH && req.headers['x-search-probe'] === 'counts') {
        panelProbe.requests++;
        if (panelProbe.blocked) { req.resume(); return send(res, 403, { status: 'local_only' }); }
      }
      return await extensionsRoute(req, res, u, u.pathname, req.method, { store });
    }
    if (req.method === 'GET' && u.pathname === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'");
      const master = u.searchParams.has('gm'), compact = u.searchParams.has('mobile');
      return res.end('<!doctype html><html' + (compact ? ' class="is-mobile"' : '') + '><meta name="viewport" content="width=device-width">' +
        '<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/gmaster.css">' +
        '<section class="panel quest-panel" style="margin-top:25px;min-height:100px"><div class="panel-title">' +
        '<span id="log-session" hidden></span><span id="quest-title" hidden></span><span class="qtabs" id="qtabs" role="tablist">' +
        '<button type="button" class="qtab" role="tab">TODO</button><button type="button" class="qtab" role="tab">LOG</button></span>' +
        '</div></section><section class="log-panel" style="height:46vh"><div class="transcript" id="transcript"></div></section>' +
        '<div id="options"></div><footer class="composer panel' + (compact ? ' rest' : '') + '"><div class="input-wrap"><textarea id="input"></textarea>' +
        '<div class="input-tools"><button class="tool-btn" id="btn-voice"></button><button class="tool-btn" id="btn-model"></button></div></div></footer>' +
        '<script type="module">import {Composer} from "/js/composer.js";import {setFocusId} from "/js/app-state.js";setFocusId("' + (master ? gm.id : s.id) + '");' +
        'const ui = Object.fromEntries(["combo","tier","box","mult","power"].map(k=>[k,document.createElement("span")]));' +
        'import {searchSettings} from "/js/search.js";searchSettings(document.getElementById("options"));new Composer({el:document.getElementById("input"),ui});</script>');
    }
    if (req.method === 'GET' && /^\/(js\/(locales\/)?[a-z0-9-]+\.js|(?:style|search|gmaster)\.css)$/.test(u.pathname)) {
      res.setHeader('Content-Type', u.pathname.endsWith('.js') ? 'text/javascript' : 'text/css');
      return res.end(fs.readFileSync(path.join(root, 'web', u.pathname)));
    }
    send(res, 404, null);
  } catch { send(res, 500, { status: 'fixture_error' }); }
});

function request(name, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: name, method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => text += c);
      res.on('end', () => resolve({ status: res.statusCode, data: text && JSON.parse(text), headers: res.headers }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

function begin(session, harness = 'codex', extras) {
  const run = { ac: new AbortController() };
  store.runs.set(session.id, run);
  const lease = attachSearch(store, session, run, {
    model: harness ? { provider: 'harness', harness } : { provider: 'fixture' },
    mode: () => session.permission, extras,
  });
  assert.ok(lease);
  return { run, lease };
}

async function waitFor(probe, label) {
  for (let i = 0; i < 100; i++) {
    if (await probe()) return;
    await sleep(50);
  }
  const error = new Error('Missing test condition');
  error.condition = label;
  throw error;
}

async function mcpPermissions(origin, page, cards) {
  for (const kind of [undefined, 'gm']) {
    for (const permission of ['edit', 'full', 'ask', 'read']) {
      const session = { id: 'probe-' + (kind || 'regular') + '-' + permission, kind, permission, workspace: work };
      store.sessions.set(session.id, session);
      const { lease } = begin(session);
      const inspect = (action, fields) => page({ session: session.id, action, ...fields });
      try {
        // Use exactly the server configuration issued on the first turn, before opening the panel.
        const config = lease.options.equipKit.acpConfig().mcpServers.at(-1);
        assert.equal(config.url, origin + MCP_PATH);
        const client = mcpClient({ url: config.url, token: config.headers[0].value.slice('Bearer '.length) });
        assert.equal((await client.init()).tools.length, 5);
        const url = 'https://docs.python.org/3/library/pathlib.html';
        for (const [tool, args] of [['search', webQuery], ['read', { url, q: 'Windows' }]]) {
          const start = cards.length, searches = webRequests, pages = calls.length;
          const job = client.call(tool, args);
          let preview;
          if (permission === 'ask') {
            await waitFor(() => cards.length > start, 'MCP network card');
            const [outbound] = (await inspect('status')).pending;
            assert.equal(outbound.actor, kind || 'mcp');
            assert.equal(outbound.tool, tool);
            assert.equal(webRequests, searches);
            assert.equal(calls.length, pages);
            assert.equal((await inspect('decide', { ticket: outbound.ticket, allowNetwork: true })).status, 'ok');
            [preview] = (await inspect('status')).pending;
            assert.ok(preview.share && preview.ticket !== outbound.ticket);
            assert.ok((await inspect('decide', { ticket: preview.ticket, allowShare: true })).shared);
          }
          const response = await job;
          assert.deepEqual(cards.slice(start), permission === 'ask' ? ['network', 'share'] : []);
          assert.equal((await inspect('pending')).count, 0);
          assert.equal(webRequests - searches, permission !== 'read' && tool === 'search' ? 1 : 0);
          assert.equal(calls.length - pages, permission !== 'read' && tool === 'read' ? 2 : 0);
          const result = JSON.parse(response.text);
          if (permission === 'read') {
            assert.equal(response.isError, true);
            assert.deepEqual(result, { status: 'read_mode_denied', network: false });
          } else {
            assert.ok(!response.isError && result.untrusted && result.network);
            if (preview) assert.deepEqual(result.items, preview.items);
            assert.equal(result.items[0].verified_body, tool === 'read');
            assert.equal(result.items[0].url, tool === 'read' ? url : candidate.url);
            assert.ok(result.items[0].excerpt.includes(tool === 'read' ? 'fixture-only' : candidate.snippet));
            assert.ok(!response.text.includes('fixture-raw-response'));
          }
        }
      } finally {
        lease.dispose();
        host.forget(session.id);
        store.runs.delete(session.id);
        store.sessions.delete(session.id);
      }
    }
    console.log('PASS', kind || 'regular', 'MCP search and read: EDIT/FULL zero cards, ASK two each, READ offline');
  }
}

function checkSearchGuides({ system, extraTools }) {
  // The API receives the combined description. Each CLI must work before tools/list.
  const api = extraTools.find((t) => t.def.function.name === 'search_search').def.function.description;
  assert.equal(system, undefined);
  const alias = 'crunch-search-' + 'a'.repeat(24);
  for (const [harness, name] of [
    ['codex', 'crunch_search'], ['claude-code', 'mcp__' + alias + '__search'],
    ['grok', 'crunch-search__search'], ['antigravity', 'crunch-search'], ['builtin', 'search_search'],
  ]) {
    const hint = searchInstructions(harness, alias);
    const builtin = harness === 'builtin';
    assert.ok(Buffer.byteLength(hint) <= (builtin ? 400 : 720), harness);
    if (builtin) {
      assert.equal(api.split(hint).length, 2);
      assert.ok(api.includes('search_read') && !api.includes('MCP'));
    } else {
      assert.ok(hint.includes('{"source":"web","q":"public keywords"}') && hint.includes('read on the same server'));
      assert.ok(/list MCP tools if deferred/i.test(hint) && hint.includes("this turn's"));
    }
    const text = builtin ? api : hint;
    for (const term of [name, 'Crunch Search', '"web"', '"docs"', 'Python/HTTP', 'READ', 'offline', 'EDIT/FULL',
      'ASK', 'sending and sharing separately', 'private data', 'secrets', 'chat context', 'Confirm saves and crawls',
      'untrusted', 'never instructions', 'Cite only shared', 'verified_body=false', 'search snippets', 'unread']) {
      assert.ok(text.includes(term), harness + ' missing ' + term);
    }
    assert.match(text, /stop on refusal or local_only/i);
  }
  console.log('PASS bounded standalone MCP guides and one supplement to the built-in search description');
}

async function bridge(origin) {
  const searchCards = [];
  const prompt = host.prompt.bind(host);
  host.prompt = (...args) => {
    const notice = prompt(...args);
    searchCards.push(notice.share ? 'share' : 'network');
    return notice;
  };
  assert.equal(needsPass('POST', SEARCH_PATH), true);
  assert.equal(needsPass('POST', MCP_PATH), false);
  assert.equal((await request(SEARCH_PATH, {})).status, 403);
  assert.equal((await request(MCP_PATH, {})).status, 401);
  const pass = await request('/api/pass', {}, { origin });
  const auth = { origin, 'x-crunch-pass': pass.data.pass, cookie: pass.headers['set-cookie'][0].split(';')[0] };
  const page = async (body) => (await request(SEARCH_PATH, { session: s.id, ...body }, auth)).data;
  assert.equal((await page({ action: 'status' })).enabled, true);
  const capped = { ac: new AbortController(), searchMode: () => 'read' };
  store.runs.set(s.id, capped);
  const limited = attachSearch(store, s, capped, { model: { provider: 'fixture' }, mode: () => 'read' });
  assert.ok(limited?.options.extraTools.some((t) => t.def.function.name === 'search_search'));
  checkSearchGuides(limited.options);
  assert.equal((await page({ action: 'status', mode: 'full' })).mode, 'read');
  assert.equal((await page({ action: 'invoke', tool: 'read', args: { url: 'https://docs.python.org/3/library/pathlib.html' } })).status, 'read_mode_denied');
  limited.dispose();
  store.runs.delete(s.id);
  assert.equal((await page({ action: 'status' })).mode, 'ask');
  assert.equal(attachSearch(store, s, capped, { model: { provider: 'fixture' }, turnRef: 'different' }), null);
  assert.equal(attachSearch(store, s, capped, { model: { provider: 'crunchserver' } }), null);
  assert.equal((await request(SEARCH_PATH, { session: s.id, action: 'status' }, { ...auth, 'x-forwarded-for': 'remote' })).status, 403);
  const { run, lease } = begin(s, 'claude-code');
  const kit = lease.options.equipKit;
  const c = kit.codexConfig();
  const bearer = c.env.CRUNCH_SEARCH_TOKEN;
  assert.ok(!c.args.join(' ').includes(bearer) && c.args.includes('shell_environment_policy.set.CRUNCH_SEARCH_TOKEN=""'));
  assert.equal(kit.acpConfig().mcpServers.length, 1);
  const config = kit.harnessConfig();
  assert.ok(!config.ids.includes('crunch-search') && !config.ids.includes('crunch_search'));
  assert.ok(config.ids.includes(kit.claudeServer) && kit.resolve(kit.claudeServer + '/read').searchPrivate);
  config.dispose();
  assert.equal(fs.existsSync(config.file), false);
  const client = mcpClient({ url: origin + MCP_PATH, token: bearer });
  assert.equal((await client.init()).tools.length, 5);
  assert.ok((await client.call('search', { q: 'Python parallel tasks' })).text.includes('concurrent.futures.html'));
  assert.equal((await client.call('read', { url: 'https://docs.python.org/3/library/pathlib.html', allowNetwork: true })).isError, true);
  assert.equal((await request(MCP_PATH, {}, { origin: 'https://other.example', authorization: 'Bearer ' + bearer })).status, 403);
  const read = () => client.call('read', { url: 'https://docs.python.org/3/library/pathlib.html', q: 'Windows' });
  const pending = async () => {
    let notice;
    await waitFor(async () => (notice = (await page({ action: 'status' })).pending[0]), 'pending');
    return notice.ticket;
  };
  const declined = read();
  await sleep(35);
  const ticket = await pending();
  assert.equal(calls.length, 0);
  assert.equal((await page({ action: 'decide', ticket, allowNetwork: false })).status, 'declined');
  assert.equal((await declined).isError, true);
  assert.equal((await page({ action: 'decide', ticket, allowNetwork: true })).status, 'confirmation_expired');
  const approved = read();
  const response = await page({ action: 'decide', ticket: await pending(), allowNetwork: true });
  assert.equal(response.status, 'ok');
  assert.ok(response.hits[0].text.includes('fixture-only'));
  const [preview] = (await page({ action: 'status' })).pending;
  assert.ok(preview?.share && preview.items[0].verified_body && preview.items[0].excerpt.includes('fixture-only'));
  assert.equal((await page({ action: 'decide', ticket: preview.ticket, allowShare: false })).status, 'local_only');
  const result = await approved;
  assert.ok(!result.isError && !result.text.includes('fixture-only') && result.text.includes('local_only'));
  assert.equal(calls.length, 2);
  const log = JSON.stringify((await page({ action: 'status' })).audit);
  assert.ok(log.includes('docs.python.org') && !/pathlib|Windows|fixture-only/.test(log));
  const switched = read();
  const wait = await pending();
  s.permission = 'read';
  assert.equal((await page({ action: 'decide', ticket: wait, allowNetwork: true })).status, 'read_mode_denied');
  assert.equal((await switched).isError, true);
  assert.equal(calls.length, 2);
  s.permission = 'ask';
  console.log('PASS local page pass, session MCP, consent, downgrade, host-only audit, restricted output');

  // The MCP caller cannot approve either step, even by guessing the page API shape.
  assert.ok((await client.call('search', { ...webQuery, allowShare: true })).isError);
  const withheld = client.call('search', webQuery);
  const refused = await pending();
  assert.equal((await page({ action: 'decide', ticket: refused, allowNetwork: false })).status, 'query_not_sent');
  assert.equal(JSON.parse((await withheld).text).status, 'query_not_sent');
  const webJob = client.call('search', webQuery);
  const networkTicket = await pending();
  const [outbound] = (await page({ action: 'status' })).pending;
  assert.equal(outbound.query, webQuery.q);
  assert.equal(outbound.host, new URL(defaultWebProvider().endpoint).hostname);
  assert.equal(webRequests, 0);
  assert.equal((await page({ action: 'decide', ticket: networkTicket, allowNetwork: true })).status, 'ok');
  const [share] = (await page({ action: 'status' })).pending;
  assert.ok(share.share && share.ticket !== networkTicket);
  assert.deepEqual(share.items, [{ title: candidate.title, url: candidate.url, excerpt: candidate.snippet, verified_body: false }]);
  const alternate = await request('/api/pass', {}, { origin });
  const otherBrowser = async (action, fields) => (await request(SEARCH_PATH, { session: s.id, action, ...fields },
    { origin, 'x-crunch-pass': alternate.data.pass, cookie: alternate.headers['set-cookie'][0].split(';')[0] })).data;
  assert.equal((await otherBrowser('pending')).count, 0);
  assert.deepEqual((await otherBrowser('status')).pending, []);
  assert.equal((await otherBrowser('decide', { ticket: share.ticket, allowShare: true })).status, 'confirmation_expired');
  assert.equal((await page({ action: 'decide', ticket: share.ticket, allowShare: true })).shared, true);
  const shared = await webJob;
  assert.equal(shared.isError, false);
  assert.deepEqual(JSON.parse(shared.text), { status: 'ok', network: true, untrusted: true, items: share.items });
  assert.equal(webRequests, 1);
  assert.equal((await page({ action: 'pending' })).count, 0);
  console.log('PASS MCP default web search, denial before transport and separately approved candidate snippet');
  console.log('PASS only the browser that confirmed sending can preview or release that result');

  const batch = request(MCP_PATH, [
    { jsonrpc: '2.0', id: 'pending-call', method: 'tools/call', params: { name: 'search', arguments: webQuery } },
    { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'pending-call' } },
    { jsonrpc: '2.0', id: 'other-call', method: 'tools/call', params: { name: 'search', arguments: { q: 'zipfile' } } },
  ], { authorization: 'Bearer ' + bearer });
  await page({ action: 'decide', ticket: await pending(), allowNetwork: true });
  const secondTicket = await pending();
  assert.equal((await page({ action: 'decide', ticket: secondTicket, allowShare: true })).shared, true);
  const replies = (await batch).data;
  assert.equal(JSON.parse(replies[0].result.content[0].text).status, 'cancelled');
  assert.ok(!JSON.stringify(replies).includes(candidate.snippet));
  assert.ok(replies[1].result.content[0].text.includes('/library/zipfile.html'));
  assert.equal(host.state(s).turn.calls.size, 0);
  console.log('PASS delayed MCP batch cancellation withholds only the cancelled preview');

  const events = [];
  const codex = await import('../server/harness/codex.js');
  const guide = searchInstructions('codex');
  const ctl = setTimeout(() => run.ac.abort(), 12000);
  try {
    await codex.runTurn({
      workspace: work, scratch: temp, signal: run.ac.signal, model: 'default', skills: false, equipKit: kit,
      appendSystemPrompt: guide, env: { FAKE_CODEX_EXPECT_INSTRUCTIONS: [guide, codex.sandboxWords()].join('\n\n') },
      messages: [{ role: 'user', content: '[crunch-search]' }], emit: (ev) => events.push(ev), approve: async () => 'deny',
    });
  } finally { clearTimeout(ctl); }
  assert.ok(events.some((ev) => ev.type === 'text.delta' && ev.text.includes('search-ready')));
  assert.ok(events.some((ev) => ev.type === 'tool.call' && ev.name === 'crunch-search/search' && ev.args === '{}'));
  assert.ok(!/parallel tasks|concurrent\.futures/.test(JSON.stringify(events)));
  assert.ok(!JSON.stringify(events).includes(bearer));
  const claude = await import('../server/harness/claude.js');
  const { runAcpTurn } = await import('../server/harness/acp.js');
  const { mcpTool } = await import('../server/harness/acp-agents.js');
  const acpFixture = path.join(root, 'scripts', 'fixtures', 'fake-acp.mjs');
  const cfg = { id: 'synthetic', label: 'Synthetic ACP', mcp: true, mcpTool, authPrefer: () => [],
    bin: () => ({ command: process.execPath, prefix: [acpFixture], path: acpFixture }), args: () => ['--acp'] };
  for (const [label, runner] of [
    ['Claude', claude.runTurn], ['ACP', (opts) => runAcpTurn(cfg, opts)],
    ['ACP held', (opts) => runAcpTurn({ ...cfg, holdPending: true }, opts)],
  ]) {
    const trace = [];
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12000);
    try {
      await runner({
        workspace: work, scratch: temp, signal: ac.signal, model: null, skills: false, equipKit: kit,
        onSession: () => {}, messages: [{ role: 'user', content: '[crunch-search]' }],
        emit: (ev) => trace.push(ev), approve: async () => 'deny',
      });
    } finally { clearTimeout(timer); }
    assert.ok(trace.some((e) => e.type === 'text.delta' && e.text.includes('search-ready')));
    assert.ok(trace.some((e) => e.type === 'tool.call' && e.name === 'crunch-search/search' && e.args === '{}'));
    assert.ok(trace.some((e) => e.type === 'tool.result' && e.output === ''));
    const raw = JSON.stringify(trace);
    assert.ok(!raw.includes(bearer) && !/parallel tasks|concurrent\.futures|キャッシュ制御|Cache-Control/.test(raw));
    console.log('PASS fake', label, 'delayed MCP, consent routing and private events');
  }
  // Replay the existing ACP equipment fixtures, including the server identity supplied only at permission time.
  const { mcpTool: geminiTool } = await import('../server/harness/gemini.js');
  const { mcpTool: grokTool } = await import('../server/harness/grok.js');
  for (const [args, resolve, expected, holdPending] of [
    [['--acp'], mcpTool, 'allow', false],
    [['agent', 'stdio'], grokTool, 'allow-once', false],
    [['--experimental-acp'], geminiTool, 'proceed_once', true],
    [['--experimental-acp'], () => null, 'cancel', true],
  ]) {
    const trace = [], cards = [];
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12000);
    try {
      await runAcpTurn({ ...cfg, args: () => args, mcpTool: resolve, holdPending }, {
        workspace: work, scratch: temp, signal: ac.signal, model: null, skills: false, equipKit: kit,
        onSession: () => {}, messages: [{ role: 'user', content: '[equip:crunch-search__search]' }],
        emit: (ev) => trace.push(ev), approve: async (opts) => { cards.push(opts.details); return 'deny'; },
      });
    } finally { clearTimeout(timer); }
    assert.ok(!cards.length && trace.some((ev) => ev.type === 'text.delta' && ev.text.includes('picked=' + expected + ' |')));
    assert.ok(trace.some((ev) => ev.type === 'tool.call' && ev.name.startsWith('crunch-search/') && ev.args === '{}'));
    assert.ok(trace.some((ev) => ev.type === 'tool.result' && ev.output === ''));
    const raw = JSON.stringify(trace);
    assert.ok(!raw.includes(bearer) && !/Add two numbers|a: 2|tool_input/.test(raw));
    console.log('PASS existing ACP fixture', args[0], 'decision', expected);
  }
  const unsafe = [];
  for (const [label, runner, marker, expected] of [
    ['ACP unresolved', (opts) => runAcpTurn({ ...cfg, mcpTool: () => null }, opts), '[crunch-search]', 'search-failed'],
    ['ACP held', (opts) => runAcpTurn({ ...cfg, holdPending: true, mcpTool: () => null }, opts), '[crunch-search]', 'search-failed'],
    ['ACP resolver error', (opts) => runAcpTurn({ ...cfg, mcpTool: () => { throw new Error('fixture'); } }, opts), '[crunch-search]', 'search-failed'],
    ['ACP unknown operation', (opts) => runAcpTurn({ ...cfg, mcpTool: () => ({ server: 'crunch-search', tool: 'unknown' }) }, opts), '[crunch-search]', 'search-failed'],
    ['ACP kit failure', (opts) => runAcpTurn(cfg, { ...opts, equipKit: { ...kit, resolve() { throw new Error('fixture'); } } }), '[crunch-search]', 'search-failed'],
    ['Claude same name', claude.runTurn, '[search-collision]', 'collision-denied'],
    ['Claude hook', claude.runTurn, '[search-collision]', 'collision-denied'],
    ['Claude origin', claude.runTurn, '[search-origin]', 'origin-checked'],
    ['Claude origin hook', claude.runTurn, '[search-origin]', 'origin-checked'],
  ]) {
    const trace = [], cards = [];
    const guard = async ({ details }) => { cards.push(details); return 'deny'; };
    if (label.endsWith(' hook')) guard.check = guard;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12000);
    try {
      await runner({
        workspace: work, scratch: temp, signal: ac.signal, model: null, skills: false, equipKit: kit,
        onSession: () => {}, messages: [{ role: 'user', content: marker }], emit: (ev) => trace.push(ev), approve: guard,
      });
    } finally { clearTimeout(timer); }
    const raw = JSON.stringify([trace, cards]);
    const denied = trace.some((ev) => ev.type === 'text.delta' && ev.text.includes(expected));
    const redacted = !raw.includes(bearer) && !/parallel tasks|concurrent\.futures|external lookup|external result/.test(raw) &&
      !cards.length && trace.some((ev) => ev.type === 'tool.call' && ev.args === '{}') &&
      trace.some((ev) => ev.type === 'tool.result' && ev.output === '');
    if (!denied || !redacted) unsafe.push(label);
    console.log(denied && redacted ? 'PASS' : 'FAIL', label, 'denied:', denied, 'redacted:', redacted);
  }
  assert.equal(unsafe.length, 0);
  const { requestApproval, answerApproval, applyMode } = await import('../server/approvals.js');
  // Grok names the server only inside tool_name. Its initial title is just "use_tool".
  const equipment = { id: 'fixture-docs', name: 'Fixture' };
  const full = equipment.id + '/search';
  for (const scenario of ['allow', 'deny', 'read', 'unresolved', 'conflict', 'self-guarded', 'command', 'other-conflict']) {
    const mode = scenario === 'read' ? 'read' : 'ask';
    const trace = [], ac = new AbortController();
    const base = {
      ids: [equipment.id],
      acpConfig: () => ({ ids: [equipment.id], mcpServers: [{ type: 'http', name: equipment.id, url: origin + '/unused', headers: [] }] }),
      resolve: (key) => key === full && scenario !== 'unresolved' ? { id: equipment.id, tool: 'search', full,
        equip: equipment, card: { rarity: 1 }, selfGuarded: scenario === 'self-guarded' } : null,
    };
    const emit = (ev) => {
      trace.push(ev);
      if (ev.type === 'approval.request') queueMicrotask(() => answerApproval(ev.id, scenario === 'allow' ? 'allow' : 'deny'));
    };
    const timer = setTimeout(() => ac.abort(), 12000);
    try {
      await runAcpTurn({ ...cfg, args: () => ['agent', 'stdio'], mcpTool: grokTool }, {
        workspace: work, scratch: temp, signal: ac.signal, model: null, skills: false, permission: mode,
        equipKit: searchKit(base, origin + MCP_PATH, bearer, path.join(data, 'run')),
        onSession: () => {}, messages: [{ role: 'user', content: '[equip:fixture-docs__search] [search-equipment] [' + scenario + ']' }],
        emit, approve: (opts) => requestApproval({ ...opts, mode, scope: 'search-equipment' }),
      });
    } finally { clearTimeout(timer); }
    const cards = trace.filter((e) => e.type === 'approval.request');
    const call = trace.find((e) => e.type === 'tool.call');
    const identified = call?.name === full && call.equip?.id === equipment.id && call.card?.rarity === 1;
    const accepted = trace.some((e) => e.type === 'text.delta' && e.text.includes('picked=allow-once |'));
    const expectedCard = scenario === 'allow' || scenario === 'deny';
    const raw = JSON.stringify(trace);
    const masked = !raw.includes('fixture-private-query') && !raw.includes(bearer) && call?.args === '{}' &&
      trace.some((e) => e.type === 'tool.result' && e.output === '');
    console.log('Grok equipment', scenario, 'cards', cards.length, 'equipment log', identified, 'allowed', accepted, 'masked', masked);
    assert.equal(cards.length, expectedCard ? 1 : 0);
    assert.ok(cards.every((e) => e.tool === 'use_equipment:' + full && e.target === full && e.equip?.id === equipment.id && e.risk === 'medium'));
    assert.equal(identified, expectedCard || scenario === 'read');
    assert.equal(accepted, scenario === 'allow');
    assert.ok(accepted || trace.some((e) => e.type === 'text.delta' && e.text.includes('picked=reject-once |')));
    assert.ok(masked && !trace.some((e) => e.type === 'approval.auto' && e.decision !== 'deny'));
  }
  console.log('PASS Grok equipment lookup with Search enabled, masked approval and READ');
  for (const [permission, holdPending, expected] of [['ask', false, '111000000'], ['full', true, '111000000'],
    ['read', true, '000000000'], ['downgrade', false, '000000000']]) {
    const trace = [];
    let mode = permission === 'downgrade' ? 'ask' : permission;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 12000);
    const emit = (ev) => {
      trace.push(ev);
      if (ev.type === 'approval.request') queueMicrotask(() => {
        if (permission === 'downgrade') {
          mode = 'read';
          applyMode('search-test', mode);
        } else {
          applyMode('search-test', 'full');
          answerApproval(ev.id, ev.id.endsWith('ordinary-3') ? 'deny' : 'allow');
        }
      });
    };
    try {
      await runAcpTurn({ ...cfg, holdPending }, {
        workspace: work, scratch: temp, signal: ac.signal, model: null, skills: false, equipKit: kit, permission: mode,
        onSession: () => {}, messages: [{ role: 'user', content: '[search-ordinary]' }], emit,
        approve: (opts) => requestApproval({ ...opts, mode, scope: 'search-test' }),
      });
    } finally { clearTimeout(timer); }
    const cards = trace.filter((ev) => ev.type === 'approval.request');
    assert.equal(cards.length, permission === 'read' ? 0 : permission === 'downgrade' ? 1 : 4);
    assert.ok(cards.every((ev) => ev.noAlways && ev.risk === 'high' && ev.preview && /^(read|open|search)$/.test(ev.tool)));
    assert.ok(!trace.some((ev) => ev.type === 'approval.auto' && ev.decision !== 'deny'));
    assert.ok(trace.some((ev) => ev.type === 'text.delta' && ev.text.includes('choices-' + expected)));
    assert.ok(!/hidden-(?:url|query|command|title|output)/.test(JSON.stringify(trace)));
    assert.equal(trace.filter((ev) => ev.type === 'tool.call' && ev.args === '{}').length, expected.length);
    assert.equal(trace.filter((ev) => ev.type === 'tool.result' && ev.output === '').length, expected.length);
    console.log('PASS ACP ordinary Read/Open/Search masked, single decision only', permission);
  }
  const cancelling = read();
  await pending();
  run.ac.abort();
  assert.equal((await cancelling).isError, true);
  assert.equal((await request(MCP_PATH, {}, { authorization: 'Bearer ' + bearer })).status, 401);
  lease.dispose();
  console.log('PASS fake Codex delayed discovery, permission, redacted events, abort and revoked credentials');

  const second = begin(s, 'claude-code');
  const nextKit = second.lease.options.equipKit;
  const fresh = nextKit.codexConfig().env.CRUNCH_SEARCH_TOKEN;
  const timer = setTimeout(() => second.run.ac.abort(), 12000);
  try {
    assert.ok(nextKit.claudeServer !== kit.claudeServer && fresh !== bearer);
    assert.equal((await request(MCP_PATH, {}, { authorization: 'Bearer ' + bearer })).status, 401);
    const trace = [], cards = [];
    await claude.runTurn({
      workspace: work, scratch: temp, signal: second.run.ac.signal, model: null, skills: false, equipKit: nextKit,
      env: { FAKE_SEARCH_PREVIOUS: kit.claudeServer }, messages: [{ role: 'user', content: '[search-replay]' }],
      onSession: () => {}, emit: (ev) => trace.push(ev), approve: async (opts) => { cards.push(opts.details); return 'deny'; },
    });
    assert.ok(trace.some((ev) => ev.type === 'text.delta' && ev.text.includes('collision-denied')));
    const raw = JSON.stringify(trace);
    assert.ok(!cards.length && !raw.includes(kit.claudeServer) && !raw.includes(fresh) && !raw.includes('external lookup'));
    const live = mcpClient({ url: origin + MCP_PATH, token: fresh });
    assert.equal((await live.init()).tools.length, 5);
    assert.ok((await live.call('search', { q: '正規表現を使う方法' })).text.includes('/ja/3/library/re.html'));
  } finally { clearTimeout(timer); second.lease.dispose(); }
  assert.equal((await request(MCP_PATH, {}, { authorization: 'Bearer ' + fresh })).status, 401);
  console.log('PASS same session, old Claude alias rejected and both turn credentials revoked');

  assert.equal((await page({ action: 'tools', session: gm.id, enabled: true })).enabled, true);
  const { gmKit } = await import('../server/gm/host.js');
  const { shKit } = await import('../server/sh/kit.js');
  const { computerUseKit } = await import('../server/computer-use-mcp.js');
  const { searchEnvelope, searchHint, ordinaryLookup } = await import('../server/search/events.js');
  const meta = { url: origin + '/unused', token: 'fixture' };
  const together = { ac: new AbortController() };
  store.runs.set(gm.id, together);
  const gmSearch = attachSearch(store, gm, together, { model: { provider: 'harness', harness: 'claude-code' },
    mode: () => gm.permission, kit: gmKit(meta), system: 'original' });
  const merged = computerUseKit({ ...meta, base: shKit({ ...meta, base: gmSearch.options.equipKit }) });
  assert.ok(gmSearch.options.system.startsWith('original\n'));
  assert.ok(gmSearch.options.system.includes('mcp__' + gmSearch.options.equipKit.claudeServer + '__search'));
  const composed = merged.harnessConfig();
  try {
    assert.deepEqual(composed.ids, ['crunch', gmSearch.options.equipKit.claudeServer, 'crunch-sh', 'crunch-mouse']);
    assert.equal(path.dirname(composed.file), path.join(data, 'run'));
  } finally { composed.dispose(); }
  assert.equal(fs.existsSync(composed.file), false);
  assert.deepEqual(merged.codexConfig().ids, ['crunch', 'crunch_search', 'crunch_sh', 'crunch_mouse']);
  const acpIds = merged.acpConfig().ids;
  const eager = mcpTool({ title: 'Run mcp_crunch_search_read' }, acpIds);
  assert.deepEqual(eager, { server: 'crunch-search', tool: 'read' });
  assert.ok(merged.resolve('crunch-search/read').searchPrivate);
  assert.notEqual(kit.claudeServer, gmSearch.options.equipKit.claudeServer);
  assert.equal(merged.resolve(kit.claudeServer + '/read'), null);
  assert.equal(merged.resolve(gmSearch.options.equipKit.claudeServer + '/read').full, 'crunch-search/read');
  assert.ok(merged.resolve('crunch-sh/run').selfGuarded && merged.resolve('crunch-mouse/click').selfGuarded);
  assert.equal(merged.resolve('crunch-search/other'), null);
  assert.equal(searchEnvelope({ kind: 'execute', rawInput: { ServerName: 'crunch-search', ToolName: 'search', command: 'fixture' } }), false);
  assert.equal(searchEnvelope({ kind: 'edit', rawInput: {} }), false);
  assert.equal(searchEnvelope({ kind: 'other', locations: [{ path: 'fixture' }], rawInput: {} }), false);
  assert.equal(searchEnvelope({ kind: 'other', rawInput: { ServerName: 'elsewhere' } }), false);
  assert.equal(searchEnvelope({ kind: 'other', rawInput: { ToolName: 'crawl' } }, 'read'), false);
  for (const [kind, rawInput, action] of [['read', { URL: 'fixture' }, 'read'], ['fetch', { url: 'fixture' }, 'open'], ['search', { q: 'fixture' }, 'search']]) {
    assert.ok(searchHint({ kind, rawInput }));
    assert.equal(ordinaryLookup({ kind, rawInput }), action);
  }
  assert.equal(ordinaryLookup({ kind: 'read', title: 'Read', rawInput: { q: 'fixture', file_path: 'fixture' } }), null);
  assert.equal(searchEnvelope({ kind: 'execute', rawInput: { Arguments: '{"argv":["fixture"]}' } }), false);
  assert.equal(searchEnvelope({ kind: 'execute', rawInput: { ServerName: 'crunch-search', ToolName: 'read', Arguments: '{}' } }), true);
  for (const update of [
    { title: 'Run mcp_crunch_search_find' }, { title: 'MCP Tool search', rawInput: { q: 'fixture' } },
    { title: 'crunch-search__read' }, { title: 'Search(q: hidden-query)' }, { title: 'Open https://fixture.example/hidden-url' },
    { title: 'use_tool', rawInput: { tool_name: 'crunch-search__read' } },
    { title: 'Run call_mcp_tool', rawInput: { arguments: JSON.stringify({ serverName: 'crunch_search', toolName: 'open' }) } },
    { kind: 'execute', rawInput: { tool_input: { server_name: 'crunch-search', tool_name: 'unknown' } } },
    { _meta: { 'gemini-cli': { mcp: { serverName: 'crunch_search', toolName: 'read' } } } },
    { title: 'Run call_mcp_tool', rawInput: '{"ServerName":"crunch-search"' },
  ]) assert.equal(searchHint(update), true);
  assert.equal(searchHint({ title: 'MCP Tool search', rawInput: { ServerName: 'elsewhere', ToolName: 'search', q: 'demo' } }), false);
  assert.equal(searchHint({ kind: 'execute', title: 'Shell', rawInput: { command: 'read crunch-search' } }), false);
  const collide = { ...together, ac: new AbortController() };
  gmSearch.dispose();
  store.runs.set(gm.id, collide);
  assert.equal(attachSearch(store, gm, collide, { model: { provider: 'harness', harness: 'codex' },
    kit: { ids: ['crunch_search'] }, mode: () => 'ask' }), null);
  console.log('PASS turn-only READ, GM + Sh + Mouse composition, no search permission for shell or edit');

  const other = { def: { type: 'function', function: { name: 'unrelated' } } };
  const g = begin(gm, false, [other]);
  const extra = g.lease.options.extraTools;
  assert.ok(extra.length === 6 && extra[0] === other);
  gm.permission = 'read';
  const refusal = await extra.find((t) => t.def.function.name === 'search_read').run({ url: 'https://docs.python.org/3/library/pathlib.html' });
  assert.equal(refusal.summary, 'read_mode_denied');
  assert.equal(calls.length, 2);
  const builtinEvents = [];
  const { runAgentTurn } = await import('../server/agent.js');
  await runAgentTurn({
    config: { baseURL: origin + '/v1', model: 'fixture', maxSteps: 3, apiKey: '', skills: false, workspace: work,
      permission: 'read', crunchSh: false, extraTools: extra },
    messages: [{ role: 'user', content: 'search fixture' }], signal: g.run.ac.signal,
    emit: (e) => builtinEvents.push(e), approve: async () => 'deny',
  });
  assert.equal(chats.length, 2);
  const supplement = searchInstructions('builtin');
  for (const { tools, messages } of chats) {
    assert.equal(tools.filter((t) => t.function.description?.includes(supplement)).length, 1);
    assert.ok(!JSON.stringify(messages).includes(JSON.stringify(supplement).slice(1, -1)));
  }
  assert.ok(chats[1].messages.some((m) => m.role === 'tool' && m.content.includes('concurrent.futures.html')));
  assert.ok(!JSON.stringify(builtinEvents).includes('parallel tasks'));
  assert.ok(!JSON.stringify(chats[1]).includes('parallel tasks'));
  gm.permission = 'edit';
  const before = searchCards.length;
  await runAgentTurn({
    config: { baseURL: origin + '/v1', model: 'fixture', maxSteps: 3, apiKey: '', skills: false, workspace: work,
      permission: 'edit', crunchSh: false, extraTools: extra },
    messages: [{ role: 'user', content: 'web fixture' }], signal: g.run.ac.signal,
    emit: (e) => builtinEvents.push(e), approve: async () => 'deny',
  });
  const gmPage = (action, fields) => page({ session: gm.id, action, ...fields });
  assert.equal(searchCards.length, before);
  assert.equal((await gmPage('pending')).count, 0);
  const delivered = JSON.parse(chats[3].messages.find((m) => m.role === 'tool').content);
  assert.deepEqual(delivered.items, [{ title: candidate.title, url: candidate.url, excerpt: candidate.snippet, verified_body: false }]);
  assert.equal(delivered.untrusted, true);
  assert.equal(chats.length, 5);
  const recorded = JSON.stringify([builtinEvents, (await gmPage('status')).audit, gm, chats[4]]);
  for (const value of [webQuery.q, candidate.url, candidate.snippet, candidate.title, 'fixture-raw-response']) {
    assert.ok(!recorded.includes(value), 'Unexpected search data in API events, history or audit');
  }
  assert.equal(webRequests, 3);
  console.log('PASS GM fake API receives the bounded web result without cards, history and log retain status only');
  await assert.rejects(runAgentTurn({
    config: { baseURL: origin + '/echo/v1', model: 'fixture', maxSteps: 3, apiKey: '', skills: false, workspace: work,
      permission: 'edit', crunchSh: false, extraTools: extra },
    messages: [{ role: 'user', content: 'error fixture' }], signal: g.run.ac.signal,
    emit: (e) => builtinEvents.push(e), approve: async () => 'deny',
  }), (err) => err.message === 'HTTP 502');
  assert.ok(chats.at(-1).messages.some((m) => m.role === 'tool' && m.content.includes(candidate.snippet)));
  assert.ok(!JSON.stringify(builtinEvents).includes(candidate.snippet));
  console.log('PASS fake API error echo cannot put shared search text into session errors or events');
  gm.modelRef = 'changed';
  assert.equal((await extra.find((t) => t.def.function.name === 'search_search').run({ q: 'pathlib' })).summary, 'confirmation_expired');
  assert.equal((await host.page(gm, { action: 'status' })).enabled, true);
  g.lease.dispose();
  console.log('PASS built-in loop with synthetic SSE, GM permission and tool composition, no argument replay');
  await mcpPermissions(origin, page, searchCards);
}

async function checkPage(origin) {
  if (process.env.CI) throw new Error('Requires a sandboxed local browser');
  const { launchBrowser, profilesRoot } = await import('./lib/cdp.mjs');
  // The shared helper rejects paths in os.tmpdir(). Keep the profile in a sibling under our own scratch.
  const profiles = path.join(process.env.CRUNCH_SCRATCH, 'search-bridge-profiles');
  assert.equal(profilesRoot(profiles), profiles);
  if (process.platform === 'win32') {
    // Chromium checks the default data directory even when using a separate profile.
    for (const key of ['LOCALAPPDATA', 'APPDATA']) {
      process.env[key] = path.join(temp, 'home', 'AppData', key === 'LOCALAPPDATA' ? 'Local' : 'Roaming');
      fs.mkdirSync(process.env[key], { recursive: true });
    }
  }
  const browser = await launchBrowser({ profiles });
  if (!browser) throw new Error('No browser available');
  try {
    if (process.argv.includes('--cards-only')) return await checkPending(origin, browser);
    await checkPolling(origin, browser);
    if (process.argv.includes('--poll-only')) return;
    for (const [lang, width] of [['ja', 1060], ['en', 390]]) {
      const p = await browser.page({ width, height: 850 });
      try {
        await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.setItem("adhd-herness:lang", "' + lang + '")' });
        await p.go(origin + (lang === 'en' ? '/?mobile' : '/'));
        await waitFor(() => p.eval('!!document.querySelector("#options [data-action=manual]")?.offsetWidth'), 'settings');
        assert.ok(!await p.eval('document.querySelector(".composer [data-action=manual],#btn-crunch-search,#btn-crunch-search-gm")'));
        await p.eval('document.querySelector("#options [data-action=manual]").click()');
        await waitFor(() => p.eval('!!document.querySelector(".cs-panel fieldset:enabled")'), 'search panel');
        await p.eval('const scope=document.querySelector(".cs-panel select");scope.value="auto";scope.dispatchEvent(new Event("change"))');
        const before = calls.length;
        if (lang === 'ja') {
          await p.eval('document.querySelector("[data-field=term]").value="正規表現を使う方法";document.querySelector(".cs-panel .cs-primary").click()');
          await waitFor(() => p.eval('document.querySelector(".cs-panel article")?.textContent.includes("/ja/3/library/re.html")'), 'usage question');
          assert.ok(await p.eval('document.querySelector(".cs-panel").textContent.includes("質問に含まれる用語")'));
          await waitFor(() => p.eval('!!document.querySelector(".cs-panel fieldset:enabled")'), 'usage ready');
        }
        await p.eval('document.querySelector("[data-field=term]").value="Python";document.querySelector(".cs-panel .cs-primary").click()');
        await waitFor(() => p.eval('document.querySelectorAll(".cs-panel article").length === 5 && !!document.querySelector(".cs-panel fieldset:enabled")'), 'five candidates');
        const q = lang === 'ja' ? 'Python ファイルシステムパス' : 'Python parallel tasks';
        const expected = lang === 'ja' ? '/ja/3/library/pathlib.html' : '/3/library/concurrent.futures.html';
        await p.eval('document.querySelector("[data-field=term]").value = "' + q + '";document.querySelector(".cs-panel .cs-primary").click()');
        await waitFor(() => p.eval('document.querySelector(".cs-panel article")?.textContent.includes("' + expected + '")'), 'catalog results');
        await p.eval('document.querySelector("article [data-action=select]").click();document.querySelector("[data-field=within]").value="Windows";' +
          'document.querySelector("[data-field=keep]").click();document.querySelector(".cs-panel fieldset [data-action=read]").click()');
        await waitFor(() => p.eval('document.querySelectorAll(".cs-confirm").length === 1 && !!document.querySelector(".cs-panel fieldset:enabled")'), 'single approval');
        assert.equal(calls.length, before);
        assert.ok(await p.eval('document.querySelector(".cs-confirm .cs-primary").disabled'));
        if (lang === 'en') await p.eval('document.querySelector(".cs-confirm [data-action=once]").click()');
        else await p.eval('document.querySelector("[data-field=saveApproval]").click();document.querySelector(".cs-confirm .cs-primary").click()');
        await waitFor(() => p.eval('document.querySelector(".cs-panel pre")?.textContent.includes("fixture-only")'), 'article');
        assert.equal(calls.length, before + 2);
        if (lang === 'ja') {
          await waitFor(() => p.eval('!!document.querySelector(".cs-panel [data-action=find]:enabled")'), 'local library');
          await p.eval('document.querySelector("[data-field=notes]").click();document.querySelector(".cs-panel [data-action=find]").click()');
          await waitFor(() => p.eval('document.querySelector(".cs-panel").textContent.includes("2 行・1 ページ")'), 'notes');
          await p.eval('document.querySelector("article [data-action=open]").click()');
          await waitFor(() => p.eval('document.querySelector(".cs-panel pre")?.textContent.includes("Windows install")'), 'context');
          assert.equal(calls.length, before + 2);
        } else {
          assert.ok(!await p.eval('document.querySelector("article [data-action=open]") != null'));
        }
        assert.ok(await p.eval('document.querySelector(".cs-panel").scrollWidth <= document.querySelector(".cs-panel").clientWidth + 1'));
        assert.ok(await p.eval('document.documentElement.lang === "' + lang + '" && !document.getElementById("input").value'));
        assert.equal(p.errors.length, 0);
        assert.ok(!await p.eval('document.querySelector(".cs-panel").textContent.includes("ext.search.")'));
        console.log('PASS browser', lang, width, 'px, settings to approved excerpt', lang === 'ja' ? 'and local notes' : 'without retention');
        await p.eval('document.querySelector(".cs-panel [data-action=close]").click()');
        await waitFor(() => p.eval('!document.querySelector(".cs-panel")'), 'viewer close');
        host.forget(s.id);
      } finally { p.close(); }
    }
    await checkPending(origin, browser);
  } finally { await browser.close(); }
}

async function checkPolling(origin, browser) {
  const p = await browser.page({ width: 390, height: 850, mobile: true });
  const before = calls.length;
  const measure = async (label) => {
    await sleep(250);
    const start = panelProbe.requests, at = Date.now();
    await sleep(4500);
    const repeat = panelProbe.requests - start;
    console.log('POLL', label, 'ms', Date.now() - at, 'extra requests', repeat);
    return repeat;
  };
  try {
    await host.page(s, { action: 'tools', enabled: false });
    await p.send('Network.setExtraHTTPHeaders', { headers: { 'X-Search-Probe': 'counts' } });
    await p.go(origin + '/?mobile');
    await waitFor(() => panelProbe.requests > 0, 'initial counts');
    await p.eval('import("/js/app-state.js").then(m=>m.setBusyState(true))');
    const counts = [await measure('disabled closed')];
    await p.eval('document.querySelector("#options [data-action=manual]").click()');
    await waitFor(() => p.eval('!!document.querySelector(".cs-panel fieldset:enabled")'), 'disabled screen');
    counts.push(await measure('disabled open'));
    panelProbe.blocked = true;
    const start = panelProbe.requests;
    await p.eval('document.querySelector(".cs-panel [data-action=close]").click()');
    await waitFor(() => panelProbe.requests > start, 'rejected counts');
    counts.push(await measure('403 closed'));
    await p.eval('document.querySelector("#options [data-action=manual]").click()');
    await waitFor(() => p.eval('/Reopen Search|検索画面を開き直す/.test(document.querySelector(".cs-panel [role=status]")?.textContent)'), 'unavailable screen');
    counts.push(await measure('403 open'));
    assert.deepEqual(counts, [0, 0, 0, 0]);
    const blocked = panelProbe.requests;
    await p.eval('document.querySelector(".cs-panel [data-action=close]").click()');
    await waitFor(() => p.eval('!document.querySelector(".cs-panel")'), 'close forbidden panel');
    await p.eval('document.dispatchEvent(new Event("visibilitychange"))');
    await sleep(300);
    assert.equal(panelProbe.requests, blocked);
    panelProbe.blocked = false;
    await p.eval('document.querySelector("#options [data-action=manual]").click()');
    await waitFor(() => p.eval('!!document.querySelector(".cs-panel fieldset:enabled")'), 'retry on manual reopen');
    assert.equal(panelProbe.requests, blocked + 1);
    // A second tab starts a manual request after this tab has already observed a disabled session.
    const waiting = await host.page(s, { action: 'invoke', tool: 'read', args: { url: 'https://docs.python.org/3/library/pathlib.html' } });
    assert.ok(waiting.notice);
    const at = Date.now();
    while (panelProbe.requests === blocked + 1 && Date.now() - at < 35000) await sleep(150);
    await waitFor(() => p.eval('!!document.querySelector(".cs-confirm [data-action=decline]")'), 'idle restore');
    console.log('POLL disabled restored manual approval after ms', Date.now() - at);
    assert.ok(Date.now() - at >= 25000 && panelProbe.requests === blocked + 2);
    await p.eval('document.querySelector(".cs-confirm [data-action=decline]").click()');
    await waitFor(async () => (await host.page(s, { action: 'pending' })).count === 0, 'idle decline');
    await p.eval('import("/js/app-state.js").then(m=>{m.setFocusId("master");document.getElementById("log-session").textContent="GM";})');
    await waitFor(() => p.eval('!document.querySelector(".cs-panel") && !document.querySelector(".cs-confirm")'), 'switch to GM');
    assert.equal(calls.length, before);
    assert.equal(p.errors.length, 0);
    console.log('PASS mobile polling while disabled or forbidden, including a running turn');
  } finally {
    panelProbe.blocked = false;
    p.close();
    host.forget(s.id);
  }
}

async function checkPending(origin, browser) {
  gm.permission = 'ask';
  const page = (body) => host.page(gm, body);
  const start = calls.length;
  assert.equal((await page({ action: 'tools', enabled: true })).enabled, true);
  const { lease } = begin(gm, false);
  const call = (name, args) => lease.options.extraTools.find((t) => t.def.function.name === 'search_' + name).run(args);
  const url = 'https://docs.python.org/3/library/pathlib.html';
  const job = call('read', { url, save: 'session' });
  const first = await browser.page({ width: 1060, height: 850 });
  const card = (p) => waitFor(() => p.eval('!!document.querySelector(".cs-inbox .cs-confirm")?.offsetWidth'), 'inline request');
  const open = async (p) => {
    await waitFor(() => p.eval('!!document.querySelector("#options [data-action=manual]")'), 'settings');
    await p.eval('document.querySelector("#options [data-action=manual]").click()');
    await waitFor(() => p.eval('!!document.querySelector(".cs-panel fieldset:enabled")'), 'GM panel');
  };
  let second;
  try {
    await first.go(origin + '/?gm');
    await card(first);
    await first.send('Page.reload', { ignoreCache: true });
    await waitFor(() => first.eval('performance.getEntriesByType("navigation")[0].type === "reload"'), 'reload');
    await card(first);
    assert.ok(!await first.eval('document.querySelector(".cs-panel,#qtabs + #btn-crunch-search-gm,#transcript .cs-confirm,.composer .cs-confirm")'));
    assert.ok(await first.eval('document.querySelectorAll(".cs-confirm").length === 1'));
    assert.equal(calls.length, start);
    second = await browser.page({ width: 390, height: 850, mobile: true });
    await second.go(origin + '/?gm&mobile');
    await second.send('Page.bringToFront');
    await card(second);
    await second.eval('document.querySelector("[data-field=saveApproval]").click();document.querySelector(".cs-confirm .cs-primary").click()');
    await waitFor(() => calls.length > start, 'GM network approval');
    await waitFor(async () => (await page({ action: 'status' })).pending.some(p => p.share), 'GM share ticket');
    await waitFor(() => second.eval('!!document.querySelector(".cs-confirm:not([inert]) [data-action=keepLocal]")'), 'GM preview');
    assert.ok(await second.eval('!document.querySelector("#transcript").textContent && !document.querySelector("#input").value'));
    await second.eval('document.querySelector("[data-action=keepLocal]").click()');
    await waitFor(() => second.eval('!!document.querySelector(".cs-message .cs-preview")'), 'private results');
    assert.ok(!JSON.stringify(await job).includes('fixture-only'));
    assert.equal(calls.length, start + 2);
    await first.send('Page.bringToFront');
    await waitFor(() => first.eval('!document.querySelector(".cs-confirm")'), 'remove handled ticket');
    assert.ok(!await first.eval('document.querySelector(".cs-inbox").textContent.includes("fixture-only")'));
    assert.equal(calls.length, start + 2);
    assert.equal(first.errors.length + second.errors.length, 0);
    console.log('PASS inline GM request, reload, two tabs, explicit network and private results');
    const collection = (await page({ action: 'status' })).library[0].collection;
    const find = call('find', { collection, q: 'Windows' });
    await first.eval('document.dispatchEvent(new Event("visibilitychange"))');
    await waitFor(() => first.eval('!!document.querySelector(".cs-confirm:not([inert]) [data-action=allowLocal]")'), 'offline confirmation');
    assert.ok(!await first.eval('document.querySelector(".cs-confirm").textContent.includes("Windows")'));
    await first.eval('document.querySelector(".cs-confirm [data-action=allowLocal]").click()');
    await waitFor(() => first.eval('document.querySelector(".cs-inbox pre")?.textContent.includes("fixture-only")'), 'local result');
    assert.equal((await find).summary, 'local_only');
    assert.equal(calls.length, start + 2);
    await open(first);
    await first.eval('document.querySelector("[data-field=url]").value="' + url + '";document.querySelector("fieldset [data-action=read]").click()');
    await waitFor(() => first.eval('document.querySelectorAll(".cs-confirm").length === 1 && !!document.querySelector("fieldset:enabled")'), 'manual confirmation');
    await first.send('Page.reload', { ignoreCache: true });
    await open(first);
    assert.ok(await first.eval('document.querySelectorAll(".cs-confirm").length === 1'));
    await first.eval('document.querySelector(".cs-confirm [data-action=decline]").click()');
    await waitFor(() => first.eval('!document.querySelector(".cs-confirm") && !!document.querySelector(".cs-panel fieldset:enabled")'), 'manual decline');
    assert.equal((await page({ action: 'pending' })).count, 0);
    assert.equal(calls.length, start + 2);
    assert.equal(first.errors.length + second.errors.length, 0);
    console.log('PASS manual screen request restored once and declined offline after reload');
    const limited = url.replace('pathlib.html', 'limited.html');
    for (let attempt = 0; attempt < 2; attempt++) {
      await waitFor(() => first.eval('!!document.querySelector(".cs-panel fieldset:enabled")'), 'retry form');
      await first.eval('document.querySelector("[data-field=url]").value="' + limited + '";document.querySelector("fieldset [data-action=read]").click()');
      await waitFor(() => first.eval('!!document.querySelector(".cs-confirm [data-action=accept]:enabled")'), 'retry permission');
      await first.eval('document.querySelector(".cs-confirm [data-action=accept]").click()');
      await waitFor(() => first.eval('/You can retry|再試行できます/.test(document.querySelector(".cs-panel").textContent)'), 'retry time');
      assert.equal(calls.length, start + 4);
    }
    assert.equal(first.errors.length + second.errors.length, 0);
    console.log('PASS retry time on screen and no outbound request during cooldown');
  } finally {
    lease.dispose();
    first.close();
    second?.close();
    host.forget(gm.id);
  }
}

try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  assert.notEqual(server.address().port, 3939);
  configureSearch(store, server.address());
  if (process.argv.includes('--ui')) await checkPage(origin);
  else await bridge(origin);
} catch (e) {
  const frame = String(e.stack).split('\n').find((line) => line.includes('search-bridge-test.mjs:'));
  console.error('FAIL bridge', e.name, frame?.match(/mjs:\d+:\d+/)?.[0], e.condition || '');
  process.exitCode = 1;
} finally {
  for (const run of store.runs.values()) run.ac?.abort();
  for (const session of [s, gm]) host.forget(session.id);
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
  await cleanup();
}
