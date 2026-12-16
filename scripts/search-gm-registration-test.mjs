// Cold start, unattended GM and local page -> synthetic CLI. No production data or server entry point.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const scratch = process.env.CRUNCH_SCRATCH;
if (!path.isAbsolute(scratch || '')) throw new Error('Use an absolute CRUNCH_SCRATCH');
const dir = fs.mkdtempSync(path.join(scratch, 'search-gm-'));
const data = path.join(dir, 'data');
fs.mkdirSync(data);
const fake = (name) => fileURLToPath(new URL('./fixtures/fake-' + name + '.mjs', import.meta.url));
Object.assign(process.env, {
  CRUNCH_DATA_DIR: data, CRUNCH_WORKSPACE: dir, CRUNCH_PROVIDER: 'mock', HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, TMPDIR: dir,
  CRUNCH_CODEX_BIN: fake('codex'), CRUNCH_CLAUDE_BIN: fake('claude'), CODEX_HOME: dir, CLAUDE_CONFIG_DIR: dir,
  FAKE_SWARM_DUMP: '', CRUNCH_SWARM_AGENT: '',
});
const { GmHost } = await import('../server/gm/host.js');
const { shKit } = await import('../server/sh/kit.js');
const { searchHost } = await import('../server/search/host.js');
const { attachSearch, configureSearch, SEARCH_PATH, MCP_PATH } = await import('../server/search/mcp.js');
const { SEARCH_WAIT_MS } = await import('../server/search/kit.js');
const { defaultWebProvider } = await import('../server/search/web.js');
const { SiteQueue } = await import('../server/search/transport.js');
const { extensionsRoute } = await import('../server/routes/extensions.js');
const { PagePass, needsPass } = await import('../server/pass.js');
const { send } = await import('../server/mcp-serve.js');
const { runTurn: codex } = await import('../server/harness/codex.js');
const { runTurn: claude } = await import('../server/harness/claude.js');
const { mcpClient } = await import('./fixtures/fake-mcp-client.mjs');
const gm = { id: 'master', kind: 'gm', permission: 'edit', workspace: dir, modelRef: 'codex/fixture' };
const child = { ...gm, kind: null, id: 'child', modelRef: 'antigravity/fixture', permission: 'read' };
function newStore(settings = {}) {
  const store = { settings, dir: path.join(data, 'sessions'), sessions: new Map([[gm.id, gm], [child.id, child]]), runs: new Map() };
  searchHost(store).resources.transport = () => { throw new Error('No external transport'); };
  return store;
}
let store = newStore();
const pass = new PagePass({ dataDir: data });
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/api/pass') {
    const r = pass.issue(req);
    return send(res, r.status, r.body, { 'Set-Cookie': r.cookie });
  }
  if (needsPass(req.method, u.pathname) && !pass.valid(req)) return send(res, 403, {});
  await extensionsRoute(req, res, u, u.pathname, req.method, { store });
});
server.on('listening', () => configureSearch(store, server.address()));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const config = { url: origin + '/unused', token: 'fixture' };
const host = {
  settings: { workspaces: [] }, mcpUrl: config.url, tokens: { issue: () => 'fixture' },
  noteLang() {}, handlersFor: () => ({}), instructions: () => '',
};
// GM sessions only offer EDIT and FULL. Exercise the runner's separate permission cap synthetically.
let readCap = false;
const mode = () => readCap ? 'read' : gm.permission;
const approve = Object.assign(async () => 'deny', { mode });
function start() {
  const run = { ac: new AbortController(), searchMode: mode, kind: 'turn', model: { ref: gm.modelRef } };
  store.runs.set(gm.id, run);
  return run;
}
function setup(run, harness = 'codex', overrides = {}) {
  const model = harness ? { provider: 'harness', harness } : { provider: 'fixture' };
  const gmSet = GmHost.prototype.turnSetup.call(host, gm, run, { model, approve });
  const search = attachSearch(store, gm, run, {
    model, mode, system: gmSet.system, kit: gmSet.equipKit, extras: gmSet.extraTools, ...overrides,
  });
  return { gmSet, search };
}
function post(route, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      let buf = '';
      res.on('data', (chunk) => buf += chunk);
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(buf), headers: res.headers }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

async function fakeTurn(runner, run, kit, system, content, resume, env) {
  const trace = [];
  const timer = setTimeout(() => run.ac.abort(), 8000);
  try {
    await runner({
      workspace: dir, scratch: dir, skills: false, signal: run.ac.signal, equipKit: kit, permission: mode(),
      appendSystemPrompt: system, resume, env, messages: [{ role: 'user', content }], approve, onSession() {},
      emit: (e) => trace.push(e),
    });
  } finally { clearTimeout(timer); }
  assert.ok(!trace.some((e) => e.type === 'error'));
  assert.ok(!/parallel tasks|concurrent\.futures|external lookup|external result|Cache-Control|crunch-search-[a-f0-9]{24}|[a-f0-9]{64}/.test(JSON.stringify(trace)));
  return { trace, text: trace.filter((e) => e.type === 'text.delta').map((e) => e.text).join('') };
}

try {
  assert.notEqual(server.address().port, 3939);
  // No pass, page, status, enable call or previous turn has run.
  const childRun = { ac: new AbortController(), searchMode: () => child.permission };
  store.runs.set(child.id, childRun);
  const local = attachSearch(store, child, childRun, {
    model: { provider: 'harness', harness: 'antigravity' }, caps: { acp: true, equip: true }, mode: childRun.searchMode,
  });
  try {
    const [endpoint] = local.options.equipKit.acpConfig().mcpServers;
    assert.equal(endpoint.name, 'crunch-search');
    assert.equal(endpoint.url, origin + MCP_PATH);
    const response = await post(MCP_PATH, {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { q: 'pathlib', source: 'python' } },
    }, Object.fromEntries(endpoint.headers.map((h) => [h.name, h.value])));
    assert.ok(response.body.result?.content[0].text.includes('/library/pathlib.html'));
  } finally {
    local.dispose();
    store.runs.delete(child.id);
  }
  const wake = start();
  wake.origin = 'notice';
  const unattended = setup(wake).search;
  const cold = unattended.options.equipKit.codexConfig();
  assert.ok(cold.args.includes('mcp_servers.crunch_search.tool_timeout_sec=' + SEARCH_WAIT_MS / 1000));
  assert.ok(SEARCH_WAIT_MS > 2 * 90000 + 540000);
  assert.ok(unattended.options.system.includes('"source":"web"') && unattended.options.system.includes('verified_body=false'));
  const prefix = 'mcp_servers.crunch_search.url=';
  const url = JSON.parse(cold.args.find((arg) => arg.startsWith(prefix)).slice(prefix.length));
  assert.equal(url, origin + MCP_PATH);
  const early = mcpClient({ url, token: cold.env.CRUNCH_SEARCH_TOKEN });
  assert.equal((await early.init()).tools.length, 5);
  assert.ok((await early.call('search', { q: 'zipfile', source: 'docs' })).text.includes('/library/zipfile.html'));
  // Run the public search and a separate page read on the actual GM kit, without
  // a page pass, status poll, manual setup, browser, DNS or external transport.
  const searchService = searchHost(store);
  const previous = searchService.resources, paths = [];
  const article = 'https://public.example.org/intro';
  const builtinEndpoints = new Map(defaultWebProvider().sources.map((s) => [s.endpoint, s.provider]));
  let clock = 0;
  searchService.resources = {
    now: () => clock, queue: new SiteQueue(() => clock, async (ms) => { clock += ms; }),
    transport: async (target) => {
      paths.push(target.pathname);
      const reply = (type, body) => ({ status: 200, headers: { 'content-type': type }, raw: Buffer.from(body) });
      const provider = builtinEndpoints.get(target.origin + target.pathname);
      if (provider) {
        const sent = target.searchParams.get('q') || target.searchParams.get('query');
        assert.equal(sent, 'public guide');
        if (provider === 'freeserp') return reply('application/json', JSON.stringify({ ok: true, index: 'web',
          results: [{ title: 'Guide', url: article, snippet: 'Public preview.' }] }));
        if (provider === 'wikipedia_ja' || provider === 'wikipedia_en') return reply('application/json', JSON.stringify({ pages: [] }));
        if (provider === 'hn') return reply('application/json', JSON.stringify({ hits: [] }));
        return reply('application/json', JSON.stringify([]));
      }
      if (target.href === new URL('/robots.txt', article).href) return reply('text/plain', 'User-agent: *\nAllow: /');
      if (target.href === article) return reply('text/html', '<title>Guide</title><main>Public page text.</main>');
      throw new Error('Unexpected fixture destination');
    },
  };
  try {
    const web = JSON.parse((await early.call('search', { source: 'web', q: 'public guide' })).text);
    assert.deepEqual(web.items, [{ title: 'Guide', url: article, excerpt: 'Public preview.', verified_body: false }]);
    const body = JSON.parse((await early.call('read', { url: web.items[0].url })).text);
    assert.deepEqual(body.items, [{ title: 'Guide', url: article, excerpt: 'Public page text.', verified_body: true }]);
    assert.equal(paths.length, 6);
    assert.equal(paths.at(-1), '/intro');
    assert.ok(!paths.includes('/robots.txt'));
    assert.equal(searchService.state(gm).pending.size, 0);
    assert.equal(searchService.pool.bytes, 0);
  } finally { searchService.resources = previous; }
  console.log('PASS unattended GM first turn, public query and one page through the configured MCP listener with no page API');
  unattended.dispose();
  store.runs.clear();
  console.log('PASS first ordinary READ and unattended GM MCP calls before any page request');
  const auth = await post('/api/pass', {}, { origin });
  assert.equal(auth.status, 200);
  const headers = { origin, cookie: auth.headers['set-cookie'][0].split(';')[0], 'x-crunch-pass': auth.body.pass };
  const page = async (action, extra) => (await post(SEARCH_PATH, { session: gm.id, action, ...extra }, headers)).body;
  assert.equal((await post(SEARCH_PATH, { action: 'status', session: gm.id }, { origin })).status, 403);
  assert.equal((await post(MCP_PATH, {})).status, 401);
  const initialPending = await page('pending');
  assert.equal(initialPending.gm, true);
  assert.equal('enabled' in initialPending, false);
  const initialStatus = await page('status');
  assert.equal(initialStatus.status, 'ok');
  assert.equal('enabled' in initialStatus, false);
  assert.deepEqual(initialStatus.webProvider, defaultWebProvider());
  // Abolished settings actions are rejected cleanly and leave built-in search active.
  assert.equal((await page('tools', { enabled: false })).status, 'invalid_input');
  assert.equal((await page('webProvider', { provider: 'off' })).status, 'invalid_input');
  const run = start();
  assert.ok(!setup(run, 'codex', { turnRef: 'codex/different' }).search);
  assert.ok(!setup(run, 'trial', { caps: { acp: true, equip: false } }).search);
  assert.ok(!setup(run, 'codex', { kit: { ids: ['crunch-search'] } }).search);
  const { search, gmSet } = setup(run);
  assert.ok(search && search.options.system.startsWith(gmSet.system));
  assert.ok(!setup(run).search);
  assert.equal(gmSet.approve.mode?.(), 'edit');
  const kit = shKit({ ...config, base: search.options.equipKit });
  const cx = kit.codexConfig();
  assert.deepEqual(cx.ids, ['crunch', 'crunch_search', 'crunch_sh']);
  assert.ok(cx.args.includes('mcp_servers.crunch_search.default_tools_approval_mode="prompt"'));
  assert.ok(cx.args.includes('shell_environment_policy.set.CRUNCH_SEARCH_TOKEN=""'));
  assert.ok(search.options.system.includes('crunch_search'));
  assert.equal(searchHost(store).state(gm).turn.kind, 'gm');
  console.log('PASS GM built-in registration, model / capability / name checks, one active registration');

  const probe = await fakeTurn(codex, run, kit, search.options.system, 'fixture', 'old-thread');
  assert.ok(probe.text.includes('resumed=yes') && probe.text.includes('crunch_search'), 'Missing search hint in resumed turn/start');
  const call = await fakeTurn(codex, run, kit, search.options.system, '[crunch-search]', null);
  assert.equal(call.text, 'search-ready');
  assert.ok(call.trace.some((e) => e.type === 'tool.call' && e.name === 'crunch-search/search' && e.args === '{}'));
  assert.ok(call.trace.some((e) => e.type === 'tool.result' && e.ok && e.output === ''));
  const client = mcpClient({ url: origin + MCP_PATH, token: cx.env.CRUNCH_SEARCH_TOKEN });
  assert.deepEqual((await client.init()).tools, ['search', 'read', 'crawl', 'find', 'open']);
  readCap = true;
  assert.equal(gmSet.approve.mode(), 'read');
  assert.ok((await client.call('search', { q: 'pathlib' })).text.includes('/library/pathlib.html'));
  assert.equal(JSON.parse((await client.call('read', { url: 'https://docs.python.org/3/library/pathlib.html' })).text).status, 'read_mode_denied');
  search.dispose();
  await assert.rejects(client.init(), /401/);
  readCap = false;
  console.log('PASS fake Codex new / resumed, HTTP tools/list and masked tools/call, synthetic turn cap and revocation');

  store.runs.clear();
  const firstRun = start();
  const first = setup(firstRun, 'claude-code').search;
  const alias = first.options.equipKit.claudeServer;
  const mcp = first.options.equipKit.harnessConfig();
  try {
    assert.ok(mcp.ids.includes('crunch') && mcp.ids.includes(alias));
    const live = await fakeTurn(claude, firstRun, first.options.equipKit, first.options.system, '[crunch-search]');
    assert.ok(live.text.includes('search-ready'));
  }
  finally { mcp.dispose(); first.dispose(); }
  assert.ok(!fs.existsSync(mcp.file));
  const secondRun = start();
  const second = setup(secondRun, 'claude-code').search;
  const next = second.options.equipKit.claudeServer;
  assert.ok(alias !== next && second.options.equipKit.resolve(alias + '/search') === null);
  assert.ok(first.options.system.includes(alias) && second.options.system.includes(next));
  assert.ok(first.options.system.replace(alias, '_') === second.options.system.replace(next, '_'));
  const stale = await fakeTurn(claude, secondRun, second.options.equipKit, second.options.system, '[search-replay]', null,
    { FAKE_SEARCH_PREVIOUS: alias });
  assert.ok(stale.text.includes('collision-denied'));
  second.dispose();
  console.log('PASS synthetic Claude alias rotation and prompt difference only (no cache measurement)');

  const acp = setup(start(), 'grok', { caps: { acp: true } }).search;
  assert.ok(acp.options.system.includes('crunch-search__search'));
  assert.ok(acp.options.equipKit.acpConfig().mcpServers.some((s) => s.name === 'crunch-search' && s.url === origin + MCP_PATH));
  acp.dispose();
  const direct = setup(start(), null);
  assert.equal(direct.search.options.extraTools.length, direct.gmSet.extraTools.length + 5);
  direct.search.dispose();
  gm.modelRef = 'codex/changed';
  const switched = setup(start()).search;
  assert.ok(switched);
  switched.dispose();
  const afterSwitch = await page('status');
  assert.equal(afterSwitch.status, 'ok');
  assert.equal('enabled' in afterSwitch, false);
  // A model change can precede the first status refresh in an already open panel.
  const changed = start();
  gm.modelRef = 'codex/another';
  const afterAnother = await page('status');
  assert.equal(afterAnother.status, 'ok');
  assert.equal('enabled' in afterAnother, false);
  assert.ok(!setup(changed).search, 'A runner started with the old model cannot register for the new model');
  const staleRun = start();
  const nextRun = start();
  assert.ok(!setup(staleRun).search, 'An old runner cannot claim the active registration');
  const current = setup(nextRun).search;
  assert.ok(current);
  current.dispose();
  store = newStore({ crunchSearch: false }); // Simulate restarting with legacy OFF settings and session flags.
  gm.searchEnabled = false;
  gm.searchWebOff = true;
  configureSearch(store, { ...server.address(), address: '0.0.0.0' });
  const fresh = setup(start()).search;
  assert.equal(fresh.options.equipKit.acpConfig().mcpServers.find((s) => s.name === 'crunch-search').url, origin + MCP_PATH);
  const restarted = await fakeTurn(codex, store.runs.get(gm.id), fresh.options.equipKit, fresh.options.system, '[crunch-search]', 'old-thread');
  assert.equal(restarted.text, 'search-ready');
  fresh.dispose();
  gm.modelRef = 'codex/last';
  store = newStore({ crunchSearch: false });
  configureSearch(store, { ...server.address(), address: '::1' });
  assert.equal(searchHost(store).mcpUrl, 'http://[::1]:' + server.address().port + MCP_PATH);
  const afterRestart = await page('status');
  assert.equal(afterRestart.status, 'ok');
  assert.equal('enabled' in afterRestart, false);
  assert.deepEqual(afterRestart.webProvider, defaultWebProvider());
  const legacyRestart = setup(start()).search;
  assert.ok(legacyRestart);
  legacyRestart.dispose();
  console.log('PASS GM ACP and direct tools, model change, simulated restart with legacy flags, and loopback');
} finally {
  store.runs.get(gm.id)?.ac.abort();
  await new Promise((resolve) => server.close(resolve));
}
