// Headless browser verification for AI-only zero-config built-in Crunch Search UI:
//   node scripts/search-meta-ui-test.mjs [--port 3968] [--out <scratch-dir>]
// Combines:
//   1) Live isolated child-process server probe (zero settings touched, no route interception):
//      - Verifies ZERO search buttons/inputs/settings in PC HUD, mobile ☰ menu, composer, and OPTIONS -> EXTENSIONS
//      - Verifies 3D stays directly left of OPTIONS, and Crunch Sh / Crunch Mouse remain intact
//      - Strictly requires real server status === 'ok', webProvider.provider === 'meta', and all 5 built-in sources
//        (fails hard on disabled or empty webProvider).
//   2) Browser UI + real SearchHost (NO crunchSearch:true, NO webProvider setup, NO action:'invoke')
//      with ONLY host.resources.transport faked in-memory (zero external traffic):
//      - Regular & GM sessions: EDIT/FULL standard built-in 5-source search (including FreeSerp 0 hits ->
//        Wikipedia JA/EN, Hacker News, Wiby) & single unsaved HTTPS read complete with 0 confirmation cards
//      - Save-retained read (save:'session') still requires saveApproval card even in EDIT mode
//      - READ mode: offline only (web blocked with 0 transport calls, local docs search works offline)
//      - ASK mode in .cs-inbox (PC, 390px, and 320x640): all 5 built-in destinations on send card, decline (0 calls),
//        5-item / 648-char keepLocal refusal + independent shareOnce 3-way check (DOM == notice == MCP response),
//        all-failed 5-row metaStats, and 320px unclipped layout check
// Never touches production port 3939 or real ~/.crunch-code data; blocks all non-loopback origins.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { setImmediate as tick } from 'node:timers/promises';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT = 60000;

let port = 3968;
let outDir = '';
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--port' && process.argv[i + 1]) port = Number(process.argv[++i]);
  else if (a === '--out' && process.argv[i + 1]) outDir = path.resolve(process.argv[++i]);
}
if (port === 3939) {
  console.error('Refusing production port 3939');
  process.exit(2);
}

function resolveDriver() {
  const require = createRequire(path.join(ROOT, 'package.json'));
  let driver;
  try { driver = require.resolve('playwright-core'); } catch {}
  if (!driver || parseInt(process.versions.node, 10) < 18) {
    const dir = execFileSync('python', ['-B', '-c',
      "import pathlib,playwright;print(pathlib.Path(playwright.__file__).parent/'driver')"],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const node = path.join(dir, 'node.exe');
    if (process.execPath.toLowerCase() !== node.toLowerCase()) {
      const child = spawnSync(node, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
      process.exit(child.status ?? 1);
    }
    driver = path.join(dir, 'package');
  }
  return require(driver);
}

function findChrome() {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  const bin = (build) => path.join(cache, build, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
  const build = fs.readdirSync(cache).filter((n) => /^chromium_headless_shell-\d+$/.test(n))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).find((n) => fs.existsSync(bin(n)));
  if (!build) throw new Error('chromium_headless_shell not found in cache');
  return { build, executablePath: bin(build) };
}

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERTION FAILED: ' + msg);
}

const EXPECTED = {
  ja: {
    dest5: '送信先（メタ検索 · 5 件）',
    dest6: '送信先（メタ検索 · 6 件）',
    viaWikiJa: 'Wikipedia（日本語）',
    viaWikiEn: 'Wikipedia（英語）',
    viaHn: 'Hacker News',
    viaWiby: 'Wiby',
    viaFreeSerp: 'FreeSerp Global',
    viaGourmetPress: 'グルメプレス',
    snippetUnread: '検索結果の抜粋・本文未確認',
    candidateUnread: '候補・本文は未確認',
    shareTitle5: 'AI に渡すのは出典と抜粋のみ（5 件）',
    shareTitleHtml1: 'AI に渡すのは題名と URL のみ（1 件）',
    shared: '今回の結果を AI に渡しました。',
    notShared: 'AI には渡していません。',
    notSent: '検索を取り消しました。検索語は送信していません。',
    queryNotSent: '検索語は未送信',
    rateLimited: '接続先が再試行を制限しています。自動では再送しません。',
    zeroShown: '表示候補 0 件',
  },
  en: {
    dest5: 'Destinations (meta-search · 5)',
    dest6: 'Destinations (meta-search · 6)',
    viaWikiJa: 'Wikipedia (Japanese)',
    viaWikiEn: 'Wikipedia (English)',
    viaHn: 'Hacker News',
    viaWiby: 'Wiby',
    viaFreeSerp: 'FreeSerp Global',
    viaGourmetPress: 'Gourmet Press',
    snippetUnread: 'Search snippet · page text not checked',
    candidateUnread: 'Candidate · page text not checked',
    shareTitle5: 'AI gets only sources and excerpts (5)',
    shareTitleHtml1: 'AI gets only titles and URLs (1)',
    shared: 'Results shared with AI this time.',
    notShared: 'Not shared with AI.',
    notSent: 'Search cancelled. No keywords sent.',
    queryNotSent: 'Query not sent',
    rateLimited: 'The destination limits retries. Search will not resend automatically.',
    zeroShown: '0 shown',
  },
};

const reply = (text, type = 'text/html; charset=utf-8', status = 200, headers = {}) => ({
  status,
  headers: { 'content-type': type, 'cache-control': 'public, max-age=3600', ...headers },
  raw: Buffer.from(text),
});
const jsonReply = (data, status = 200, headers = {}) =>
  reply(JSON.stringify(data), 'application/json; charset=utf-8', status, headers);

// Build an in-process real SearchHost + real MCP searchRoute for regular and GM sessions
// (NO crunchSearch:true, NO webProvider setup, NO action:'invoke').
async function createRealSearchFixture(sessionId, workspace, { SearchFault, searchHost, attachSearch, configureSearch, MCP_PATH, searchRoute, SiteQueue, headOf }) {
  const s = { id: sessionId, workspace, permission: 'edit', modelRef: 'mock/mock-agent' };
  const gm = { id: 'gm-' + sessionId, workspace, permission: 'full', kind: 'gm', modelRef: 'mock/mock-agent' };
  const saved = [];
  const transportCalls = [];
  const store = {
    settings: {},
    sessions: new Map([[s.id, s], [gm.id, gm]]),
    runs: new Map(),
    dir: workspace,
    save: (session) => saved.push(JSON.parse(JSON.stringify(headOf(session)))),
  };
  const host = searchHost(store);
  let queueOffset = 0;
  let handler = () => { throw new SearchFault('unavailable'); };
  Object.assign(host.resources, {
    queue: new SiteQueue(() => Date.now() + queueOffset, async (ms) => { queueOffset += ms; }),
    transport: async (url, options) => {
      transportCalls.push(url.href);
      return handler(url, options);
    },
  });
  const run = { kind: 'turn', turnId: 'ui-fixture', ac: new AbortController(), model: { ref: s.modelRef } };
  const gmRun = { kind: 'turn', turnId: 'gm-fixture', ac: new AbortController(), model: { ref: gm.modelRef } };
  store.runs.set(s.id, run);
  store.runs.set(gm.id, gmRun);
  configureSearch(store, { address: '127.0.0.1', port: 3969 });
  const lease = attachSearch(store, s, run, {
    model: { provider: 'harness', harness: 'codex' },
    mode: () => s.permission,
  });
  const gmLease = attachSearch(store, gm, gmRun, {
    model: { provider: 'harness', harness: 'codex' },
    mode: () => gm.permission,
  });

  async function mcpCall(targetLease, toolName, args) {
    const [server] = targetLease.options.equipKit.acpConfig().mcpServers;
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: args } };
    const req = Readable.from([Buffer.from(JSON.stringify(call))]);
    req.method = 'POST';
    req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = { host: new URL(server.url).host, 'content-type': 'application/json', authorization: server.headers[0].value };
    const res = new EventEmitter();
    let answer;
    res.setTimeout = () => {};
    res.writeHead = (code) => assert(code === 200, `MCP HTTP status ${code}`);
    res.end = (text) => { answer = JSON.parse(JSON.parse(text).result.content[0].text); };
    await searchRoute(req, res, MCP_PATH, store);
    return answer;
  }

  return {
    s,
    gm,
    host,
    saved,
    transportCalls,
    setHandler(fn) { handler = fn; },
    page: (body, target = s) => host.page(target, body, undefined, 'page-1'),
    mcpSearch: (args) => mcpCall(lease, 'search', args),
    mcpRead: (args) => mcpCall(lease, 'read', args),
    gmSearch: (args) => mcpCall(gmLease, 'search', args),
    gmRead: (args) => mcpCall(gmLease, 'read', args),
    close: () => { lease.dispose(); gmLease.dispose(); },
  };
}

async function runScenario(browser, server, sessionId, deps, { lang, viewport, tag, shots }) {
  const fixture = await createRealSearchFixture(sessionId, server.ws, deps);
  const { SearchFault } = deps;
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  const blockedOrigins = [];
  const forbiddenApiCalls = [];
  let lastPendingSendNotice = null;
  let lastShareNotice = null;

  page.on('response', (res) => {
    if (res.status() === 404) errors.push(`404 ${res.request().resourceType()} ${new URL(res.url()).pathname}`);
  });
  page.on('pageerror', (err) => {
    errors.push(`pageerror ${err.name}: ${err.message}`);
  });

  await page.addInitScript((chosenLang) => {
    localStorage.setItem('adhd-herness:lang', chosenLang);
  }, lang);

  const makeFileSnippet = (n) => `Public documentation excerpt number ${n} explaining filesystem directory traversal, symbolic link handling, and cross-platform path normalization in readable detail.`;

  fixture.setHandler((url) => {
    const key = url.origin + url.pathname;
    const q = url.searchParams.get('q') || url.searchParams.get('query') || url.searchParams.get('search') || '';

    if (url.pathname === '/robots.txt') {
      throw new Error(`BUG: robots.txt must not be requested (${url.href})`);
    }
    if (key === 'https://docs.python.org/3/library/pathlib.html') {
      return reply('<!doctype html><html lang="en"><head><title>pathlib — Object-oriented filesystem paths</title></head><body><main><h1>Basic use</h1><p>Path represents filesystem paths with semantics appropriate for different operating systems.</p></main></body></html>');
    }

    // FreeSerp 0 hits, candidates ONLY on Wikipedia JA, Wikipedia EN, Hacker News, and Wiby (5-source normal query)
    if (q === 'cobaltguide') {
      if (key === 'https://freeserp.ai/api.php') return jsonReply({ ok: true, index: 'web', results: [] });
      if (key === 'https://api.wikimedia.org/core/v1/wikipedia/ja/search/page') {
        return jsonReply({ pages: [{ key: 'Cobaltguide', title: 'cobaltguide 解説' }] });
      }
      if (key === 'https://api.wikimedia.org/core/v1/wikipedia/en/search/page') {
        return jsonReply({ pages: [{ key: 'Cobaltguide_overview', title: 'cobaltguide overview' }] });
      }
      if (key === 'https://hn.algolia.com/api/v1/search') {
        return jsonReply({ query: q, hits: [{ title: 'cobaltguide release notes', url: 'https://news.example.org/cobaltguide' }] });
      }
      if (key === 'https://wiby.me/json/') {
        return jsonReply([{ Title: 'cobaltguide classic page', URL: 'https://retro.example.org/cobaltguide' }]);
      }
    }

    // 6-source fictional Japanese product query: only gourmetpress returns 1 unread title+URL candidate
    if (q === 'コバルト新商品') {
      if (key === 'https://freeserp.ai/api.php') return jsonReply({ ok: true, index: 'web', results: [] });
      if (key.includes('wikimedia.org')) return jsonReply({ pages: [] });
      if (key === 'https://hn.algolia.com/api/v1/search') return jsonReply({ query: q, hits: [] });
      if (key === 'https://wiby.me/json/') return jsonReply([]);
      if (key === 'https://gourmetpress.net/wp-json/wp/v2/search') {
        return jsonReply([{
          id: 9990001,
          title: 'コバルト新商品の発売案内',
          url: 'https://gourmetpress.net/9990001/',
          type: 'post',
          subtype: 'post',
        }]);
      }
    }

    // 6-source rate-limit + pre-send cooldown stop cases: base 5 return 0 hits, gourmetpress returns 429 then stops pre-send
    if (q === 'ソラリス新商品') {
      if (key === 'https://freeserp.ai/api.php') return jsonReply({ ok: true, index: 'web', results: [] });
      if (key.includes('wikimedia.org')) return jsonReply({ pages: [] });
      if (key === 'https://hn.algolia.com/api/v1/search') return jsonReply({ query: q, hits: [] });
      if (key === 'https://wiby.me/json/') return jsonReply([]);
      if (key === 'https://gourmetpress.net/wp-json/wp/v2/search') {
        return reply('rate limited', 'text/plain', 429, { 'retry-after': '120' });
      }
    }
    if (q === 'アオイ新商品') {
      if (key === 'https://freeserp.ai/api.php') return jsonReply({ ok: true, index: 'web', results: [] });
      if (key.includes('wikimedia.org')) return jsonReply({ pages: [] });
      if (key === 'https://hn.algolia.com/api/v1/search') return jsonReply({ query: q, hits: [] });
      if (key === 'https://wiby.me/json/') return jsonReply([]);
      if (key === 'https://gourmetpress.net/wp-json/wp/v2/search') {
        throw new Error('BUG: gourmetpress search endpoint must not be queried during cooldown');
      }
    }

    // ASK 5-item (>240-char excerpts): item 0 merged (FreeSerp + HN -> excerpt stripped), items 1..4 single-source FreeSerp -> 648 chars total
    if (q === 'filesystem') {
      if (key === 'https://freeserp.ai/api.php') {
        return jsonReply({
          ok: true,
          index: 'web',
          results: [0, 1, 2, 3, 4].map((i) => ({
            title: `filesystem guide part ${i}`,
            url: `https://studio.example.org/docs/filesystem-${i}`,
            snippet: makeFileSnippet(i),
          })),
        });
      }
      if (key.includes('wikimedia.org')) return jsonReply({ pages: [] });
      if (key === 'https://hn.algolia.com/api/v1/search') {
        return jsonReply({ query: q, hits: [{ title: 'filesystem guide part 0', url: 'https://studio.example.org/docs/filesystem-0' }] });
      }
      if (key === 'https://wiby.me/json/') throw new SearchFault('timeout');
    }

    // All 5 sources fail
    if (q === 'allfail') {
      if (key === 'https://wiby.me/json/') return reply('Too many requests', 'text/plain', 429, { 'retry-after': '120' });
      throw new SearchFault('timeout');
    }

    throw new SearchFault('unavailable');
  });

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== server.base) {
      blockedOrigins.push(url.origin);
      return route.abort();
    }
    if (url.pathname === '/api/settings' && route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() || {};
      if ('crunchSearch' in body) forbiddenApiCalls.push('PUT /api/settings crunchSearch');
    }
    if (url.pathname === '/api/extensions/search' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() || {};
      if (['webProvider', 'tools', 'invoke', 'clear'].includes(body.action)) {
        forbiddenApiCalls.push(`POST /api/extensions/search action=${body.action}`);
      }
      const res = await fixture.page(body);
      if (body.action === 'status' && Array.isArray(res?.pending)) {
        const pendingSend = res.pending.find((p) => p.share !== true);
        if (pendingSend) lastPendingSendNotice = pendingSend;
        const share = res.pending.find((p) => p.share === true);
        if (share) lastShareNotice = share;
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(res),
      });
    }
    return route.continue();
  });

  try {
    const resp = await page.goto(`${server.base}/#${sessionId}`, { waitUntil: 'load' });
    assert(resp?.ok(), `${tag}: page load failed`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(700);

    const setupSkip = page.locator('#setup .setup-close, #setup [data-action="skip"], #setup .opt-close');
    if (await setupSkip.first().isVisible().catch(() => false)) {
      await setupSkip.first().click();
      await page.waitForTimeout(200);
    }

    const exp = EXPECTED[lang];

    // 1) Assert ZERO human search UI anywhere (no HUD button, no mobile menu button, no dialog, no settings, 3D/OPTIONS intact)
    const uiClean = await page.evaluate(() => {
      const u = document.getElementById('btn-ultimate');
      const o = document.getElementById('btn-options');
      return {
        threeDLeftOfOptions: !!u && !!o && u.nextElementSibling === o,
        manualButtons: document.querySelectorAll('[data-action="manual"], .cs-launch, #btn-crunch-search, #btn-crunch-search-gm').length,
        searchDialogs: document.querySelectorAll('dialog.cs-panel, .cs-web').length,
        inboxHidden: document.querySelector('.cs-inbox')?.hidden === true,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    assert(uiClean.threeDLeftOfOptions, `${tag}: 3D must remain directly left of OPTIONS`);
    assert(uiClean.manualButtons === 0 && uiClean.searchDialogs === 0 && uiClean.inboxHidden,
      `${tag}: manual search UI leaked into page: ${JSON.stringify(uiClean)}`);
    assert(uiClean.overflow <= 2, `${tag}: page horizontal overflow ${uiClean.overflow}px`);

    // 2) AI EDIT & FULL (regular + GM): built-in 5-source search (FreeSerp 0 hits -> other 4 sources) & single unsaved read need 0 confirmations
    for (const perm of ['edit', 'full']) {
      fixture.s.permission = perm;
      const autoSearch = await fixture.mcpSearch({ source: 'web', q: 'cobaltguide' });
      assert(autoSearch.status === 'ok' && autoSearch.items?.length === 4, `${tag}: AI ${perm} built-in search failed`);
      assert((await fixture.page({ action: 'pending' })).count === 0, `${tag}: AI ${perm} standard search must not open confirmation cards`);
      const autoRead = await fixture.mcpRead({ url: 'https://docs.python.org/3/library/pathlib.html', save: 'none' });
      assert(autoRead.status === 'ok' && autoRead.items?.length >= 1, `${tag}: AI ${perm} unsaved read failed`);
      assert((await fixture.page({ action: 'pending' })).count === 0, `${tag}: AI ${perm} unsaved read must not open confirmation cards`);

      fixture.gm.permission = perm;
      const gmAutoSearch = await fixture.gmSearch({ source: 'web', q: 'cobaltguide' });
      assert(gmAutoSearch.status === 'ok' && gmAutoSearch.items?.length === 4, `${tag}: GM ${perm} built-in search failed`);
      assert((await fixture.page({ action: 'pending' }, fixture.gm)).count === 0, `${tag}: GM ${perm} standard search must not open confirmation cards`);
      const gmAutoRead = await fixture.gmRead({ url: 'https://docs.python.org/3/library/pathlib.html', save: 'none' });
      assert(gmAutoRead.status === 'ok' && gmAutoRead.items?.length >= 1, `${tag}: GM ${perm} unsaved read failed`);
      assert((await fixture.page({ action: 'pending' }, fixture.gm)).count === 0, `${tag}: GM ${perm} unsaved read must not open confirmation cards`);
    }

    // 2b) Page-initiated web invoke must be rejected with invalid_input and 0 transport calls (regular + GM, fake transport)
    const callsBeforeWebInvoke = fixture.transportCalls.length;
    for (const target of [fixture.s, fixture.gm]) {
      const rejectedWebInvoke = await fixture.page({ action: 'invoke', tool: 'search', args: { source: 'web', q: 'cobaltguide' } }, target);
      assert(rejectedWebInvoke?.status === 'invalid_input', `${tag}: page web invoke must return invalid_input, got ${JSON.stringify(rejectedWebInvoke)}`);
      assert((await fixture.page({ action: 'pending' }, target)).count === 0, `${tag}: rejected page web invoke must not queue confirmation cards`);
    }
    assert(fixture.transportCalls.length === callsBeforeWebInvoke, `${tag}: rejected page web invoke must make 0 transport calls`);

    // 3) Save-retained read (save:'session') STILL requires confirmation card in .cs-inbox even in EDIT mode
    fixture.s.permission = 'edit';
    const inbox = page.locator('.cs-inbox');
    const callsBeforeSave = fixture.transportCalls.length;
    const savePromise = fixture.mcpRead({ url: 'https://docs.python.org/3/library/pathlib.html', save: 'session' });
    await tick();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await inbox.locator('[data-field="saveApproval"]').waitFor({ state: 'visible', timeout: 10000 });
    assert(await inbox.locator('[data-action="accept"]').isDisabled(), `${tag}: save accept must stay disabled before saveApproval checked`);
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="decline"]').click();
    await inbox.locator('.cs-message [data-action="close"]').waitFor({ state: 'visible', timeout: 10000 });
    assert(fixture.transportCalls.length === callsBeforeSave, `${tag}: declined save must make 0 transport calls`);
    assert((await savePromise).status === 'declined', `${tag}: declined save status mismatch`);
    await inbox.locator('.cs-message [data-action="close"]').click();

    // 4) READ mode: offline only (web blocked with 0 transport calls, local docs search works offline)
    fixture.s.permission = 'read';
    const callsBeforeReadMode = fixture.transportCalls.length;
    const readBlocked = await fixture.mcpSearch({ source: 'web', q: 'cobaltguide' });
    assert(readBlocked.status === 'read_mode_denied' && fixture.transportCalls.length === callsBeforeReadMode,
      `${tag}: READ mode must block AI external search`);
    const localDocs = await fixture.mcpSearch({ source: 'docs', q: 'pathlib' });
    assert(localDocs.status === 'ok' && localDocs.items?.length >= 1 && fixture.transportCalls.length === callsBeforeReadMode,
      `${tag}: READ mode local docs search failed or hit network`);

    // 5) ASK mode in .cs-inbox: 5-source normal dev query (no gourmetpress), 6-source JP product query (with gourmetpress),
    //    rate-limit and pre-send cooldown stop (query_sent:false), 5-item keepLocal/shareOnce, all-failed
    fixture.s.permission = 'ask';

    // 5a) Decline 5-source normal query send card (must NOT list gourmetpress; 0 transport calls)
    const callsBeforeDecline = fixture.transportCalls.length;
    const declinePromise = fixture.mcpSearch({ source: 'web', q: 'cobaltguide' });
    await tick();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await inbox.locator('[data-action="decline"]').waitFor({ state: 'visible', timeout: 10000 });
    const sendCardText = await inbox.innerText();
    assert(sendCardText.includes(exp.dest5), `${tag}: ASK 5-source send card missing 5-source destinations heading`);
    assert(!sendCardText.includes('gourmetpress.net') && !sendCardText.includes(exp.viaGourmetPress),
      `${tag}: ASK normal 5-source query must not show Gourmet Press`);
    for (const ep of [
      'https://freeserp.ai/api.php',
      'https://api.wikimedia.org/core/v1/wikipedia/ja/search/page',
      'https://api.wikimedia.org/core/v1/wikipedia/en/search/page',
      'https://hn.algolia.com/api/v1/search',
      'https://wiby.me/json/',
    ]) {
      assert(sendCardText.includes(ep), `${tag}: ASK send card missing destination URL ${ep}`);
    }
    if (shots?.askSend) {
      await inbox.screenshot({ path: path.join(outDir, shots.askSend) });
    }
    // On phone runs, also verify 320x640 with 325px LOG panel height: query (pre) and first destination (code)
    // must both fit above the fold while all 5 destinations remain scrollable and actions stay fixed.
    if (viewport.width < 500) {
      await page.setViewportSize({ width: 320, height: 640 });
      const prevLogStyle = await page.evaluate(() => {
        const panel = document.querySelector('.log-panel');
        const prev = panel ? { height: panel.style.height, flex: panel.style.flex } : null;
        if (panel) {
          panel.style.flex = 'none';
          panel.style.height = '325px';
        }
        return prev;
      });
      await page.waitForTimeout(150);
      const send320 = await inbox.evaluate((box) => {
        const card = box.querySelector('.cs-confirm');
        const body = card.querySelector('.cs-body');
        const actions = body.nextElementSibling;
        const boxRect = box.getBoundingClientRect();
        const view = body.getBoundingClientRect();
        const start = actions.getBoundingClientRect();
        const visibleLine = (selector) => {
          const node = body.querySelector(selector);
          if (!node) return false;
          const range = document.createRange();
          range.selectNodeContents(node);
          const line = range.getClientRects()[0];
          return !!line && line.top >= view.top && line.bottom <= view.bottom;
        };
        const preVisible = visibleLine('pre');
        const codeVisible = visibleLine('code');
        const beforeScrollOk = boxRect.width <= 310 && boxRect.height <= 208 && body.scrollTop === 0 &&
          body.scrollWidth <= body.clientWidth + 1 && start.bottom <= Math.min(window.innerHeight, boxRect.bottom) &&
          start.top >= boxRect.top;
        body.scrollTop = body.scrollHeight;
        const afterScrollOk = body.lastElementChild.getBoundingClientRect().bottom <= start.top + 1 &&
          actions.getBoundingClientRect().top === start.top &&
          [...actions.children].every((b) => b.offsetWidth > 0 && b.getBoundingClientRect().right <= window.innerWidth);
        body.scrollTop = 0;
        return {
          preVisible, codeVisible, beforeScrollOk, afterScrollOk,
          boxW: Math.round(boxRect.width), boxH: Math.round(boxRect.height),
          scrollW: body.scrollWidth, clientW: body.clientWidth,
        };
      });
      assert(send320.preVisible && send320.codeVisible && send320.beforeScrollOk && send320.afterScrollOk,
        `${tag}: 320x640 ASK send card check failed: ${JSON.stringify(send320)}`);
      if (shots?.askSend320) {
        await inbox.screenshot({ path: path.join(outDir, shots.askSend320) });
      }
      await page.evaluate((prev) => {
        const panel = document.querySelector('.log-panel');
        if (panel && prev) {
          panel.style.height = prev.height;
          panel.style.flex = prev.flex;
        }
      }, prevLogStyle);
      await page.setViewportSize(viewport);
      await page.waitForTimeout(100);
    }
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="decline"]').click();
    await page.waitForFunction((msg) => document.querySelector('.cs-inbox .cs-message')?.textContent.includes(msg), exp.notSent);
    assert((await declinePromise).status === 'query_not_sent' && fixture.transportCalls.length === callsBeforeDecline, `${tag}: ASK decline failed`);
    await inbox.locator('.cs-message [data-action="close"]').click();

    // 5b) AI ASK 5-item (648-char) keepLocal refusal
    lastPendingSendNotice = null;
    lastShareNotice = null;
    const ai5KeepPromise = fixture.mcpSearch({ source: 'web', q: 'filesystem' });
    await tick();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await inbox.locator('[data-action="accept"]').waitFor({ state: 'visible', timeout: 10000 });
    const keepSendTicket = lastPendingSendNotice?.ticket;
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="accept"]').click();
    await inbox.locator('[data-action="shareOnce"]').waitFor({ state: 'visible', timeout: 10000 });
    const keepShareTicket = lastShareNotice?.ticket;
    if (shots?.askShare) {
      await inbox.screenshot({ path: path.join(outDir, shots.askShare) });
    }
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="keepLocal"]').click();
    await page.waitForFunction((msg) => document.querySelector('.cs-inbox .cs-message')?.textContent.includes(msg), exp.notShared);
    const ai5KeepResult = await ai5KeepPromise;
    assert(ai5KeepResult.status === 'local_only' && !ai5KeepResult.items && !ai5KeepResult.metaStats && !ai5KeepResult.web,
      `${tag}: keepLocal leaked data`);
    await inbox.locator('.cs-message [data-action="close"]').click();

    // 5c) Independent AI ASK 5-item (648-char) shareOnce 3-way verification (DOM == notice == MCP response)
    lastPendingSendNotice = null;
    lastShareNotice = null;
    const callsBeforeShareFlow = fixture.transportCalls.length;
    const ai5SharePromise = fixture.mcpSearch({ source: 'web', q: 'filesystem' });
    await tick();
    assert(fixture.transportCalls.length === callsBeforeShareFlow, `${tag}: shareOnce fetched before send approval`);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await inbox.locator('[data-action="accept"]').waitFor({ state: 'visible', timeout: 10000 });
    assert(lastPendingSendNotice?.ticket && lastPendingSendNotice.ticket !== keepSendTicket, `${tag}: reused send ticket`);
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="accept"]').click();
    await inbox.locator('[data-action="shareOnce"]').waitFor({ state: 'visible', timeout: 10000 });
    const shareNoticeSnapshot = JSON.parse(JSON.stringify(lastShareNotice));
    assert(shareNoticeSnapshot?.share === true && shareNoticeSnapshot.ticket !== keepShareTicket && shareNoticeSnapshot.metaStats?.length === 5,
      `${tag}: share notice missing fresh ticket or 5 metaStats`);

    const share5Dom = await inbox.evaluate((box) => {
      const card = box.querySelector('.cs-confirm');
      const body = card.querySelector('.cs-body');
      const actions = body.nextElementSibling;
      const boxRect = box.getBoundingClientRect();
      const actRect = actions.getBoundingClientRect();
      const items = Array.from(card.querySelectorAll('.cs-preview article'), (art) => {
        const pre = art.querySelector('pre');
        return {
          title: art.querySelector('strong')?.textContent ?? '',
          url: art.querySelector('code')?.textContent ?? '',
          unreadLabel: art.querySelector('small')?.textContent?.trim() ?? '',
          hasExcerpt: !!pre,
          excerpt: pre ? pre.textContent : null,
        };
      });
      return {
        heading: card.querySelector('.cs-body > strong')?.textContent?.trim(),
        totalText: card.querySelector('.cs-share-total')?.textContent?.trim(),
        items,
        hasMetaLocalDetails: card.querySelectorAll('details.cs-meta-local').length,
        metaLocalCollapsed: card.querySelector('details.cs-meta-local')?.open === false,
        metaLocalRows: card.querySelectorAll('details.cs-meta-local .cs-meta-stats li').length,
        buttonsInView: actRect.bottom <= Math.min(window.innerHeight, boxRect.bottom) + 2 &&
          [...actions.children].every((b) => b.offsetWidth > 0 && b.getBoundingClientRect().right <= window.innerWidth + 1),
        overflowBody: body.scrollWidth - body.clientWidth,
      };
    });
    assert(share5Dom.heading === exp.shareTitle5 && share5Dom.items.length === 5, `${tag}: 5-item share card mismatch`);
    assert(share5Dom.hasMetaLocalDetails === 1 && share5Dom.metaLocalCollapsed && share5Dom.metaLocalRows === 5,
      `${tag}: local-only metaStats should have 5 collapsed rows`);
    assert(share5Dom.buttonsInView && share5Dom.overflowBody <= 2, `${tag}: share card buttons off-screen or overflowed`);

    // On narrow phone viewports, also check 320x640 unclipped first item + fixed actions
    if (viewport.width < 500) {
      await page.setViewportSize({ width: 320, height: 640 });
      await page.waitForTimeout(150);
      const narrow320 = await inbox.evaluate((box) => {
        const card = box.querySelector('.cs-confirm');
        const body = card.querySelector('.cs-body');
        const actions = body.nextElementSibling;
        const bodyRect = body.getBoundingClientRect();
        const actRect = actions.getBoundingClientRect();
        const firstArt = card.querySelector('.cs-preview article');
        const fits = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          const line = parseFloat(getComputedStyle(el).lineHeight) || 14;
          return r.height > 0 && r.top >= bodyRect.top - 1 && r.top + Math.min(r.height, line) <= bodyRect.bottom + 1;
        };
        return {
          titleFits: fits(firstArt?.querySelector('strong')),
          urlFits: fits(firstArt?.querySelector('code')),
          unreadFits: fits(firstArt?.querySelector('small')),
          buttonsInView: actRect.bottom <= window.innerHeight + 2 &&
            [...actions.children].every((b) => b.offsetWidth > 0 && b.getBoundingClientRect().right <= window.innerWidth + 1),
          overflowBody: body.scrollWidth - body.clientWidth,
        };
      });
      assert(narrow320.titleFits && narrow320.urlFits && narrow320.unreadFits && narrow320.buttonsInView && narrow320.overflowBody <= 2,
        `${tag}: 320x640 .cs-inbox check failed: ${JSON.stringify(narrow320)}`);
      await page.setViewportSize(viewport);
      await page.waitForTimeout(100);
    }

    const callsBeforeShareClick = fixture.transportCalls.length;
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="shareOnce"]').click();
    await page.waitForFunction((msg) => document.querySelector('.cs-inbox .cs-message')?.textContent.includes(msg), exp.shared);
    assert(fixture.transportCalls.length === callsBeforeShareClick, `${tag}: shareOnce triggered extra transport calls`);

    const ai5ShareResult = await ai5SharePromise;
    assert(ai5ShareResult.status === 'ok' && ai5ShareResult.items?.length === 5, `${tag}: unexpected 5-item MCP response`);
    for (const forbidden of ['web', 'metaStats', 'sources', 'htmlCounts', 'audit', 'query', 'partial', 'requests']) {
      assert(!Object.hasOwn(ai5ShareResult, forbidden), `${tag}: leaked ${forbidden} to AI`);
    }
    let aiExcerptChars = 0;
    for (let i = 0; i < 5; i++) {
      const domItem = share5Dom.items[i], noticeItem = shareNoticeSnapshot.items[i], aiItem = ai5ShareResult.items[i];
      assert(domItem.title === noticeItem.title && noticeItem.title === aiItem.title, `${tag}: item[${i}] title mismatch`);
      assert(domItem.url === noticeItem.url && noticeItem.url === aiItem.url, `${tag}: item[${i}] url mismatch`);
      assert(noticeItem.verified_body === false && aiItem.verified_body === false, `${tag}: item[${i}] verified_body mismatch`);
      assert(domItem.excerpt === (noticeItem.excerpt ?? null) && (noticeItem.excerpt ?? null) === (aiItem.excerpt ?? null),
        `${tag}: item[${i}] excerpt mismatch`);
      assert(domItem.unreadLabel === (domItem.hasExcerpt ? exp.snippetUnread : exp.candidateUnread), `${tag}: item[${i}] unread label mismatch`);
      const allowedKeys = domItem.hasExcerpt ? ['title', 'url', 'verified_body', 'excerpt'] : ['title', 'url', 'verified_body'];
      assert(Object.keys(aiItem).every((k) => allowedKeys.includes(k)), `${tag}: item[${i}] leaked extra fields`);
      if (aiItem.excerpt) aiExcerptChars += Array.from(aiItem.excerpt).length;
    }
    assert(aiExcerptChars > 240 && share5Dom.totalText.includes(String(aiExcerptChars)), `${tag}: excerpt total mismatch`);
    await inbox.locator('.cs-message [data-action="close"]').click();

    // 5d) 6-source fictional Japanese product query: send card lists 6 destinations including Gourmet Press,
    //     320px keeps query + first destination above fold, and share card marks candidate as unread title+URL only.
    const jp6Promise = fixture.mcpSearch({ source: 'web', q: 'コバルト新商品' });
    await tick();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await inbox.locator('[data-action="accept"]').waitFor({ state: 'visible', timeout: 10000 });
    const send6Text = await inbox.innerText();
    assert(send6Text.includes(exp.dest6), `${tag}: ASK 6-source send card missing 6-source heading`);
    assert(send6Text.includes(exp.viaGourmetPress) && send6Text.includes('https://gourmetpress.net/wp-json/wp/v2/search'),
      `${tag}: ASK 6-source send card missing Gourmet Press destination`);
    if (shots?.askSend6) {
      await inbox.screenshot({ path: path.join(outDir, shots.askSend6) });
    }
    if (viewport.width < 500) {
      await page.setViewportSize({ width: 320, height: 640 });
      const prevLogStyle = await page.evaluate(() => {
        const panel = document.querySelector('.log-panel');
        const prev = panel ? { height: panel.style.height, flex: panel.style.flex } : null;
        if (panel) { panel.style.flex = 'none'; panel.style.height = '325px'; }
        return prev;
      });
      await page.waitForTimeout(150);
      const send6_320 = await inbox.evaluate((box) => {
        const card = box.querySelector('.cs-confirm');
        const body = card.querySelector('.cs-body');
        const actions = body.nextElementSibling;
        const boxRect = box.getBoundingClientRect();
        const view = body.getBoundingClientRect();
        const start = actions.getBoundingClientRect();
        const visibleLine = (selector) => {
          const node = body.querySelector(selector);
          if (!node) return false;
          const range = document.createRange();
          range.selectNodeContents(node);
          const line = range.getClientRects()[0];
          return !!line && line.top >= view.top && line.bottom <= view.bottom;
        };
        const preVisible = visibleLine('pre');
        const codeVisible = visibleLine('code');
        const beforeScrollOk = boxRect.width <= 310 && boxRect.height <= 208 && body.scrollTop === 0 &&
          body.scrollWidth <= body.clientWidth + 1 && start.bottom <= Math.min(window.innerHeight, boxRect.bottom) &&
          start.top >= boxRect.top;
        body.scrollTop = body.scrollHeight;
        const afterScrollOk = body.lastElementChild.getBoundingClientRect().bottom <= start.top + 1 &&
          actions.getBoundingClientRect().top === start.top &&
          [...actions.children].every((b) => b.offsetWidth > 0 && b.getBoundingClientRect().right <= window.innerWidth);
        body.scrollTop = 0;
        return { preVisible, codeVisible, beforeScrollOk, afterScrollOk };
      });
      assert(send6_320.preVisible && send6_320.codeVisible && send6_320.beforeScrollOk && send6_320.afterScrollOk,
        `${tag}: 320x640 6-source ASK send card check failed: ${JSON.stringify(send6_320)}`);
      if (shots?.askSend6_320) {
        await inbox.screenshot({ path: path.join(outDir, shots.askSend6_320) });
      }
      await page.evaluate((prev) => {
        const panel = document.querySelector('.log-panel');
        if (panel && prev) { panel.style.height = prev.height; panel.style.flex = prev.flex; }
      }, prevLogStyle);
      await page.setViewportSize(viewport);
      await page.waitForTimeout(100);
    }
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="accept"]').click();
    await inbox.locator('[data-action="shareOnce"]').waitFor({ state: 'visible', timeout: 10000 });
    const jp6ShareDom = await inbox.evaluate((box) => {
      const card = box.querySelector('.cs-confirm');
      const art = card.querySelector('.cs-preview article');
      return {
        heading: card.querySelector('.cs-body > strong')?.textContent?.trim(),
        title: art?.querySelector('strong')?.textContent?.trim(),
        url: art?.querySelector('code')?.textContent?.trim(),
        unreadLabel: art?.querySelector('small')?.textContent?.trim(),
        hasPre: !!art?.querySelector('pre'),
        metaRows: card.querySelectorAll('details.cs-meta-local .cs-meta-stats li').length,
      };
    });
    assert(jp6ShareDom.heading === exp.shareTitleHtml1 && jp6ShareDom.title === 'コバルト新商品の発売案内' &&
      jp6ShareDom.url === 'https://gourmetpress.net/9990001/' && jp6ShareDom.unreadLabel === exp.candidateUnread &&
      !jp6ShareDom.hasPre && jp6ShareDom.metaRows === 6,
      `${tag}: 6-source title-only unread candidate check failed: ${JSON.stringify(jp6ShareDom)}`);
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="shareOnce"]').click();
    await page.waitForFunction((msg) => document.querySelector('.cs-inbox .cs-message')?.textContent.includes(msg), exp.shared);
    const jp6Res = await jp6Promise;
    assert(jp6Res.status === 'ok' && jp6Res.items?.length === 1 && jp6Res.items[0].verified_body === false && !jp6Res.items[0].excerpt,
      `${tag}: 6-source MCP response must stay unread without excerpt`);
    await inbox.locator('.cs-message [data-action="close"]').click();

    // 5f) Rate-limit response (HTTP 429 with Retry-After) on gourmetpress sets cooldown without fetching robots.txt
    const callsBeforeRateLimit = fixture.transportCalls.length;
    const rateLimitPromise = fixture.mcpSearch({ source: 'web', q: 'ソラリス新商品' });
    await tick();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await inbox.locator('[data-action="accept"]').waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="accept"]').click();
    await inbox.locator('.cs-meta-stats').waitFor({ state: 'visible', timeout: 10000 });
    const rateLimitCalls = fixture.transportCalls.slice(callsBeforeRateLimit);
    assert(rateLimitCalls.some((u) => u.startsWith('https://gourmetpress.net/wp-json/wp/v2/search')) &&
      !rateLimitCalls.some((u) => u.endsWith('/robots.txt')),
      `${tag}: rate-limit query should call gourmetpress directly without robots.txt`);
    const rateLimitDom = await inbox.evaluate((box) => ({
      emptyRows: Array.from(box.querySelectorAll('.cs-meta-stats li.is-empty'), (li) => li.textContent.trim()),
      failRows: Array.from(box.querySelectorAll('.cs-meta-stats li.is-fail'), (li) => li.textContent.trim()),
      notSentCount: box.querySelectorAll('.cs-meta-stats li.is-fail.is-not-sent').length,
    }));
    assert(rateLimitDom.emptyRows.length === 5 && rateLimitDom.emptyRows.every((t) => t.includes(exp.zeroShown)),
      `${tag}: expected 5 normal 0-hit rows, got ${JSON.stringify(rateLimitDom)}`);
    assert(rateLimitDom.failRows.length === 1 && rateLimitDom.notSentCount === 0 &&
      rateLimitDom.failRows[0].includes(exp.viaGourmetPress) &&
      rateLimitDom.failRows[0].includes(exp.rateLimited) &&
      !rateLimitDom.failRows[0].includes(exp.queryNotSent),
      `${tag}: sent 429 row must show rate_limited without query-not-sent: ${JSON.stringify(rateLimitDom)}`);
    const rateLimitRes = await rateLimitPromise;
    assert(rateLimitRes.status === 'unavailable' || rateLimitRes.status === 'no_match_in_scope', `${tag}: unexpected rate_limited MCP status`);
    await inbox.locator('.cs-message [data-action="close"]').click();

    // 5g) Pre-send stop during rate-limit cooldown (query_sent:false): must distinguish "query not sent" from normal 0-hit rows
    const callsBeforeCooldown = fixture.transportCalls.length;
    const cooldownPromise = fixture.mcpSearch({ source: 'web', q: 'アオイ新商品' });
    await tick();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await inbox.locator('[data-action="accept"]').waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="accept"]').click();
    await inbox.locator('.cs-meta-stats').waitFor({ state: 'visible', timeout: 10000 });
    const cooldownCalls = fixture.transportCalls.slice(callsBeforeCooldown);
    assert(!cooldownCalls.some((u) => u.startsWith('https://gourmetpress.net/')),
      `${tag}: cooldown must stop before sending query to gourmetpress`);
    const cooldownDom = await inbox.evaluate((box) => ({
      emptyRows: box.querySelectorAll('.cs-meta-stats li.is-empty').length,
      notSentRows: Array.from(box.querySelectorAll('.cs-meta-stats li.is-fail.is-not-sent'), (li) => li.textContent.trim()),
    }));
    assert(cooldownDom.emptyRows === 5 && cooldownDom.notSentRows.length === 1 &&
      cooldownDom.notSentRows[0].includes(exp.viaGourmetPress) &&
      cooldownDom.notSentRows[0].includes(exp.rateLimited) &&
      cooldownDom.notSentRows[0].includes(exp.queryNotSent) &&
      !cooldownDom.notSentRows[0].includes(exp.zeroShown),
      `${tag}: cooldown row must show query-not-sent without 0-shown: ${JSON.stringify(cooldownDom)}`);
    if (shots?.preSendStop) {
      await inbox.screenshot({ path: path.join(outDir, shots.preSendStop) });
    }
    if (viewport.width < 500 && shots?.preSendStop320) {
      await page.setViewportSize({ width: 320, height: 640 });
      await page.waitForTimeout(150);
      await inbox.locator('.cs-meta-stats li.is-not-sent').scrollIntoViewIfNeeded();
      await inbox.screenshot({ path: path.join(outDir, shots.preSendStop320) });
      await page.setViewportSize(viewport);
      await page.waitForTimeout(100);
    }
    await cooldownPromise;
    await inbox.locator('.cs-message [data-action="close"]').click();

    // 5g) All-failed AI search (runs last so Wiby Retry-After:120 does not affect earlier 6-source checks)
    const inboxFailPromise = fixture.mcpSearch({ source: 'web', q: 'allfail' });
    await tick();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await inbox.locator('[data-action="accept"]').waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(600);
    await inbox.locator('[data-action="accept"]').click();
    await inbox.locator('.cs-meta-stats').waitFor({ state: 'visible', timeout: 10000 });
    assert((await inbox.locator('.cs-meta-stats li.is-fail').count()) === 5, `${tag}: inbox all-failed metaStats should show 5 failed rows`);
    assert((await inboxFailPromise).status === 'unavailable', `${tag}: all-failed MCP status mismatch`);
    await inbox.locator('.cs-message [data-action="close"]').click();

    const bodyText = await page.locator('body').innerText();
    assert(!/\bext\.search\.[a-zA-Z0-9_.-]+/.test(bodyText), `${tag}: raw locale key leaked`);
    assert(forbiddenApiCalls.length === 0, `${tag}: UI called forbidden APIs: ${forbiddenApiCalls.join(', ')}`);

    await context.close();
    assert(errors.length === 0, `${tag}: errors: ${errors.join('; ')}`);
    assert(blockedOrigins.length === 0, `${tag}: blocked external origins: ${blockedOrigins.join(', ')}`);
    return {
      tag,
      overflow: share5Dom.overflowBody,
      transportCount: fixture.transportCalls.length,
      shared5Items: ai5ShareResult.items.length,
      shared5ExcerptChars: aiExcerptChars,
    };
  } finally {
    fixture.close();
  }
}

async function main() {
  const pw = resolveDriver();
  const chrome = findChrome();
  const lib = (name) => import(pathToFileURL(path.join(ROOT, 'scripts/lib', name + '.mjs')));
  const { featureWorld } = await lib('feature-world');
  const { startServer, request } = await lib('testserver');

  // Load real SearchHost modules (never imports server/index.js or touches real data dir)
  const { SearchFault } = await import('../server/search/policy.js');
  const { searchHost } = await import('../server/search/host.js');
  const { attachSearch, configureSearch, MCP_PATH, searchRoute } = await import('../server/search/mcp.js');
  const { SiteQueue } = await import('../server/search/transport.js');
  const { headOf } = await import('../server/session-files.js');
  const deps = { SearchFault, searchHost, attachSearch, configureSearch, MCP_PATH, searchRoute, SiteQueue, headOf };

  const { world, keep, cleanup } = featureWorld('search-meta-ui');
  if (outDir) fs.mkdirSync(outDir, { recursive: true });
  let browser;
  try {
    const server = await startServer({ root: ROOT, world, keep, port });
    browser = await pw.chromium.launch({ executablePath: chrome.executablePath, timeout: TIMEOUT, headless: true });
    console.log(`browser=${chrome.build} version=${browser.version()} port=${port}`);

    // 1) Strict Live Isolated Server Probe (zero settings touched, NO route mocking):
    //    Verifies PC HUD, mobile ☰ menu, OPTIONS -> EXTENSIONS have ZERO search buttons/settings,
    //    3D & OPTIONS & other extensions remain intact, and real server returns status:'ok' + built-in 5-source meta!
    const ses = await request(port, 'POST', '/api/sessions', { title: 'AI-Only Search Probe', workspace: server.ws, modelRef: 'mock/mock-agent' });
    const gmStarted = await request(port, 'POST', '/api/gm/start', { modelRef: 'mock/mock-agent', permission: 'edit' });
    const gmSes = gmStarted?.session || null;
    assert(gmSes?.id, `LIVE_SERVER_PROBE: failed to start GM session: ${JSON.stringify(gmStarted)}`);

    const probeCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const probePage = await probeCtx.newPage();
    await probePage.route('**/*', (route) => {
      const u = new URL(route.request().url());
      return u.origin === server.base ? route.continue() : route.abort();
    });
    await probePage.addInitScript(() => localStorage.setItem('adhd-herness:lang', 'ja'));
    await probePage.goto(`${server.base}/#${ses.id}`, { waitUntil: 'load', timeout: TIMEOUT });
    await probePage.waitForTimeout(700);
    const setupSkip = probePage.locator('#setup .setup-close, #setup [data-action="skip"], #setup .opt-close');
    if (await setupSkip.first().isVisible().catch(() => false)) {
      await setupSkip.first().click();
      await probePage.waitForTimeout(200);
    }

    await probePage.locator('#btn-options').click();
    await probePage.waitForSelector('.opt-tab[data-id="extensions"]');
    await probePage.locator('.opt-tab[data-id="extensions"]').click();
    await probePage.waitForSelector('[data-ext-id="crunch-sh"], [data-ext-id="crunch-mouse"]');
    assert((await probePage.locator('[data-ext-id="crunch-search"], [data-ext-switch="crunch-search"]').count()) === 0,
      'LIVE_SERVER_PROBE: Crunch Search card/switch must not exist in EXTENSIONS');
    await probePage.locator('#options .opt-close').click();

    const liveProbe = await probePage.evaluate(async ({ sid, gmId }) => {
      const { api } = await import('/js/api.js');
      const u = document.getElementById('btn-ultimate');
      const o = document.getElementById('btn-options');
      const status = await api('POST', '/api/extensions/search', { session: sid, action: 'status' });
      const gmStatus = gmId ? await api('POST', '/api/extensions/search', { session: gmId, action: 'status' }) : null;
      // Offline local docs input guarantees zero outbound traffic even on a regression; exceptions/pending fail the probe.
      const invokeRes = await api('POST', '/api/extensions/search', { session: sid, action: 'invoke', tool: 'search', args: { source: 'docs', q: 'pathlib' } });
      const gmInvokeRes = gmId ? await api('POST', '/api/extensions/search', { session: gmId, action: 'invoke', tool: 'search', args: { source: 'docs', q: 'pathlib' } }) : null;
      const pendingAfter = await api('POST', '/api/extensions/search', { session: sid, action: 'pending' });
      const gmPendingAfter = gmId ? await api('POST', '/api/extensions/search', { session: gmId, action: 'pending' }) : null;
      return {
        threeDLeftOfOptions: !!u && !!o && u.nextElementSibling === o,
        manualButtons: document.querySelectorAll('[data-action="manual"], .cs-launch, #btn-crunch-search, #btn-crunch-search-gm').length,
        status: status?.status || null,
        provider: status?.webProvider?.provider || null,
        sources: Array.isArray(status?.webProvider?.sources) ? status.webProvider.sources.map((s) => s.provider) : [],
        gmOk: gmStatus ? gmStatus.status === 'ok' && gmStatus.webProvider?.provider === 'meta' &&
          Array.isArray(gmStatus.webProvider?.sources) && gmStatus.webProvider.sources.length === 6 : false,
        invokeStatus: invokeRes?.status || null,
        gmInvokeStatus: gmInvokeRes?.status || null,
        pendingAfter: (pendingAfter?.count ?? -1) === 0 && (gmPendingAfter?.count ?? -1) === 0,
      };
    }, { sid: ses.id, gmId: gmSes?.id || null });
    assert(liveProbe.threeDLeftOfOptions && liveProbe.manualButtons === 0,
      `LIVE_SERVER_PROBE HUD check failed: ${JSON.stringify(liveProbe)}`);
    assert(liveProbe.status === 'ok' && liveProbe.provider === 'meta',
      `LIVE_SERVER_PROBE: expected real server status:'ok' + built-in meta, got ${JSON.stringify(liveProbe)}`);
    for (const expectedProvider of ['freeserp', 'wikipedia_ja', 'wikipedia_en', 'hn', 'wiby', 'gourmetpress']) {
      assert(liveProbe.sources.includes(expectedProvider),
        `LIVE_SERVER_PROBE: missing built-in source ${expectedProvider}`);
    }
    assert(liveProbe.gmOk === true, `LIVE_SERVER_PROBE: GM status check failed: ${JSON.stringify(liveProbe)}`);
    assert(liveProbe.invokeStatus === 'invalid_input' && liveProbe.gmInvokeStatus === 'invalid_input' && liveProbe.pendingAfter === true,
      `LIVE_SERVER_PROBE: manual invoke must return invalid_input with 0 pending cards: ${JSON.stringify(liveProbe)}`);
    if (outDir) {
      await probePage.locator('header.hud').screenshot({ path: path.join(outDir, 'live-hud-ja-pc.png') });
    }
    await probeCtx.close();

    // Check mobile 390px ☰ menu has ZERO search buttons and keeps 3D & OPTIONS clean
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const phonePage = await phoneCtx.newPage();
    await phonePage.route('**/*', (route) => {
      const u = new URL(route.request().url());
      return u.origin === server.base ? route.continue() : route.abort();
    });
    await phonePage.addInitScript(() => localStorage.setItem('adhd-herness:lang', 'ja'));
    await phonePage.goto(`${server.base}/#${ses.id}`, { waitUntil: 'load', timeout: TIMEOUT });
    await phonePage.waitForTimeout(700);
    const pSkip = phonePage.locator('#setup .setup-close, #setup [data-action="skip"], #setup .opt-close');
    if (await pSkip.first().isVisible().catch(() => false)) {
      await pSkip.first().click();
      await phonePage.waitForTimeout(200);
    }
    await phonePage.locator('#m-open-menu').click();
    await phonePage.waitForTimeout(300);
    assert((await phonePage.locator('[data-action="manual"], .cs-launch').count()) === 0,
      'LIVE_SERVER_PROBE phone menu: manual search button must not exist');
    assert(await phonePage.locator('#btn-options').isVisible(), 'LIVE_SERVER_PROBE phone menu: OPTIONS must remain visible');
    if (outDir) {
      await phonePage.screenshot({ path: path.join(outDir, 'live-phone-menu-ja.png') });
    }
    await phoneCtx.close();

    console.log(`LIVE_SERVER_PROBE status=ok provider=${liveProbe.provider} sources=[${liveProbe.sources.join(',')}] gmOk=${liveProbe.gmOk} invokeStatus=${liveProbe.invokeStatus} gmInvokeStatus=${liveProbe.gmInvokeStatus} manualButtons=0 threeDLeftOfOptions=true`);

    // 2) AI-initiated browser checks with real SearchHost + fake transport
    const runs = [
      {
        lang: 'ja', viewport: { width: 1440, height: 900 }, tag: 'ja-pc',
        shots: outDir ? {
          askSend: 'ai-ask-send5-pc-ja.png',
          askSend6: 'ai-ask-send6-pc-ja.png',
          askShare: 'ai-ask-share-ja-pc.png',
          preSendStop: 'ai-presend-stop-pc-ja.png',
        } : null,
      },
      {
        lang: 'en', viewport: { width: 1440, height: 900 }, tag: 'en-pc',
        shots: outDir ? {
          askSend6: 'ai-ask-send6-pc-en.png',
          preSendStop: 'ai-presend-stop-pc-en.png',
        } : null,
      },
      {
        lang: 'ja', viewport: { width: 390, height: 844 }, tag: 'ja-phone',
        shots: outDir ? {
          askSend320: 'ai-ask-send5-320-ja.png',
          askSend6_320: 'ai-ask-send6-320-ja.png',
          askShare: 'ai-ask-share-ja-phone.png',
          preSendStop320: 'ai-presend-stop-320-ja.png',
        } : null,
      },
      {
        lang: 'en', viewport: { width: 390, height: 844 }, tag: 'en-phone',
        shots: outDir ? {
          askSend320: 'ai-ask-send5-320-en.png',
          askSend6_320: 'ai-ask-send6-320-en.png',
          preSendStop320: 'ai-presend-stop-320-en.png',
        } : null,
      },
    ];

    for (const cfg of runs) {
      const res = await runScenario(browser, server, ses.id, deps, cfg);
      console.log(`PASS ${res.tag} overflow=${res.overflow}px fakeTransportCalls=${res.transportCount} shared5Items=${res.shared5Items} shared5ExcerptChars=${res.shared5ExcerptChars}`);
    }
    console.log('ALL_AI_ONLY_SEARCH_UI_CHECKS_PASSED');
  } finally {
    try { await browser?.close(); } finally { await cleanup(); }
  }
}

main().catch((err) => {
  console.error(err?.stack || err);
  process.exitCode = 1;
});
