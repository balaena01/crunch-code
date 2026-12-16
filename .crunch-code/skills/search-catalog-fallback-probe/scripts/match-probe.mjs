import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { realpathSync, lstatSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

if (process.argv.includes('--help')) {
  console.log('Usage: node scripts/match-probe.mjs\nOffline GM MCP match and sharing checks. Run from repo root with CRUNCH_SCRATCH.');
  process.exit(0);
}

const root = process.env.CRUNCH_SCRATCH;
if (!root || !isAbsolute(root) || !lstatSync(root, { throwIfNoEntry: false })?.isDirectory() ||
    realpathSync.native(root) !== resolve(root)) {
  console.error('Invalid CRUNCH_SCRATCH');
  process.exit(2);
}
// No files or listeners. Keep even unused paths unique per invocation.
const dir = join(root, 'match-' + randomUUID());
Object.assign(process.env, { CRUNCH_DATA_DIR: dir, CRUNCH_WORKSPACE: dir, TEMP: dir, TMP: dir, TMPDIR: dir,
  CRUNCH_PROVIDER: 'mock', CRUNCH_KERNEL_FETCH: 'off', CRUNCH_UPDATE_CHECK: 'off', CRUNCH_USAGE_AUTO: 'off' });
globalThis.fetch = async () => { throw new Error('Offline'); };
const load = file => import(pathToFileURL(resolve('server/search', file + '.js')));
const { searchHost } = await load('host');
const { attachSearch, configureSearch, searchRoute, MCP_PATH } = await load('mcp');
const { analyze, hits } = await load('relevance');
const { defaultWebProvider } = await load('web');

const q = 'ミツハルナ', other = { title: '別の資料' }, exact = { title: q + ' 公開資料' };
const snippet = { ...other, snippet: q + 'の発売情報' };
const miss = 'no_match_in_scope';
// Expected screen status, MCP status, first shared source rank, excerpt.
const cases = [
  ['empty', [], miss, miss, 0],
  ['unsafe', [{ ...exact, url: 'http://studio.example.org/' }], 'web_no_safe_results', 'web_no_safe_results', 0],
  ['unrelated', [other], 'ok', miss, 0],
  ['katakana', [exact], 'ok', 'ok', 1],
  ['variant', [{ title: 'ﾐﾂﾊﾙﾅ 公開資料' }], 'ok', 'ok', 1],
  ['snippet', [snippet], 'ok', 'ok', 1, true],
  ['lower', [...Array(14).fill(other), exact], 'ok', 'ok', 15],
  ['robots', [{ ...snippet, robots: 'nosnippet' }], 'ok', miss, 0],
  ['title-only', [{ ...snippet, ...exact, robots: 'nosnippet' }], 'ok', 'ok', 1],
];

async function check([test, rows, raw, status, rank, excerpt = false]) {
  const results = rows.map((row, i) => ({ url: 'https://studio.example.org/news-' + (i + 1), ...row }));
  const gm = { id: 'gm', kind: 'gm', permission: 'full', workspace: dir };
  const run = { ac: new AbortController() };
  const store = { dir, settings: { crunchSearch: true }, sessions: new Map([[gm.id, gm]]), runs: new Map([[gm.id, run]]) };
  const host = searchHost(store), calls = [];
  let screen;
  const network = host.network.bind(host);
  host.network = async (...args) => (screen = await network(...args));
  host.resources.transport = async url => {
    const p = url.searchParams;
    calls.push([p.getAll('q').join(','), p.getAll('size').join(',')]);
    if (url.origin + url.pathname !== defaultWebProvider().endpoint) throw new Error('Unexpected route');
    const data = { ok: true, index: 'web', query: q, results: results.slice(0, Number(p.get('size'))) };
    return { status: 200, headers: { 'content-type': 'application/json' }, raw: Buffer.from(JSON.stringify(data)) };
  };
  configureSearch(store, { port: 3944 });
  const lease = attachSearch(store, gm, run, { model: { provider: 'harness', harness: 'codex' }, mode: () => gm.permission });
  try {
    const config = lease.options.equipKit.acpConfig().mcpServers.at(-1);
    const message = { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'search', arguments: { source: 'web', q } } };
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(message))]), {
      method: 'POST', socket: { remoteAddress: '127.0.0.1' },
      headers: { host: new URL(config.url).host, 'content-type': 'application/json', authorization: config.headers[0].value },
    });
    let reply;
    const res = Object.assign(new EventEmitter(), { setTimeout() {}, writeHead() {}, end(body) { reply = JSON.parse(body); } });
    await searchRoute(req, res, MCP_PATH, store);
    const out = JSON.parse(reply.result.content[0].text);
    const items = out.items || [], intent = analyze(q);
    const candidates = screen.items || [];
    const terms = intent.terms.filter((_, i) => candidates.some(item =>
      hits(item.name, intent, true)[i] || hits(item.excerpt, intent)[i]));
    const ranks = items.map(item => results.findIndex(r => r.url === item.url) + 1);
    const match = terms.length > 0 && screen.match !== miss;
    const share = items.length > 0, text = items.some(item => item.excerpt);
    const ok = screen.status === raw && out.status === status && match === !!rank && share === !!rank &&
      (ranks[0] ?? 0) === rank && text === excerpt && calls.length === 1 && calls[0][0] === q && calls[0][1] === '20' &&
      items.length === (rank ? Math.min(3, rows.length) : 0) && ranks.every(n => n > 0) &&
      candidates.length === Math.min(10, test === 'unsafe' ? 0 : rows.length);
    return { test, check: ok ? 'OK' : 'FAIL', screen: screen.status, MCP: out.status, count: candidates.length,
      shared: items.length, match, share, terms: terms.join(',') || '-', ranks: ranks.join(',') || '-', excerpt: text,
      q: calls.map(([v]) => v === q ? v : 'unexpected').join(','), size: calls.map(([,v]) => /^\d+$/.test(v) ? v : '?').join(',') };
  } finally { lease?.dispose(); host.forget(gm.id); }
}

const report = [];
for (const row of cases) {
  try { report.push(await check(row)); }
  catch (error) { report.push({ test: row[0], check: 'FAIL', error: error.name }); }
}
console.table(report.sort((a, b) => a.check.localeCompare(b.check)));
const failed = report.filter(row => row.check === 'FAIL').length;
console.log((failed ? 'FAIL' : 'PASS') + ' cases=' + cases.length + ' failed=' + failed);
process.exitCode = failed ? 1 : 0;
