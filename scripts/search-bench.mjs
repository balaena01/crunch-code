// Small B-only sample. All transfers are synthetic. Do not use this run for language selection.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { SearchHost } from '../server/search/host.js';
import { SiteQueue } from '../server/search/transport.js';
import { documentOf } from '../server/search/extract.js';
import { collectionOf, tokensOf } from '../server/search/local.js';
import { MiB } from '../server/search/policy.js';

const K = 1024, readUrl = 'https://docs.python.org/ja/3/library/pathlib.html';
const urls = ['org', 'net', 'com', 'edu'].map((tld) => 'https://guide.example.' + tld + '/intro');
const header = '<html><body><main><h1>Guide</h1><p>needle version check</p>';
const section = '<p>' + 'A short reference for a local file. '.repeat(10) + '</p>';
function sample(bytes) {
  const end = '</main></body></html>';
  const room = bytes - header.length - end.length;
  return Buffer.from((header + section.repeat(Math.floor(room / section.length))).padEnd(bytes - end.length) + end);
}

function sandbox(bytes = 100 * K, timed = false) {
  const session = { id: 'synthetic', permission: 'ask', workspace: 'fixture' };
  const store = { settings: { crunchSearch: true }, sessions: new Map([[session.id, session]]) };
  const rules = Buffer.from('User-agent: *\nAllow: /\n'.padEnd(K));
  const page = sample(bytes);
  assert.equal(page.length, bytes);
  let ticks = 1, calls = 0;
  const queue = timed ? new SiteQueue() : new SiteQueue(() => ticks, async (ms) => { ticks += ms; });
  const transport = async (url, { type }) => {
    assert.ok(['robots', 'page'].includes(type));
    const raw = type === 'robots' ? rules : page;
    calls++;
    if (timed) await pause(50 + raw.length * 8 / 100000);
    return { status: 200, headers: {
      'content-type': type === 'robots' ? 'text/plain' : 'text/html',
      'cache-control': 'public, max-age=600',
    }, raw };
  };
  const host = new SearchHost(store, { transport, queue });
  const call = (body) => host.page(session, body);
  const invoke = (tool, args) => call({ action: 'invoke', tool, args });
  const read = async (url, save = 'none') => {
    const notice = await invoke('read', { url, save, q: 'needle' });
    assert.equal(notice.status, 'confirmation_required');
    const r = await call({ action: 'decide', ticket: notice.notice.ticket, allowNetwork: true, allowSave: save === 'session' });
    assert.equal(r.status, 'ok');
    assert.equal(r.hits[0].url, url);
    assert.equal(r.hits[0].text, 'needle version check');
    assert.ok(r.hits[0].revision && r.hits[0].lines[0] === 3);
    return r;
  };
  return { read, invoke, library: host.state(session).library, calls: () => calls };
}

async function measure(fn) {
  const cpu = process.cpuUsage(), start = performance.now();
  const result = await fn();
  const json = JSON.stringify(result);
  const wall = performance.now() - start, delta = process.cpuUsage(cpu);
  const peak = process.resourceUsage().maxRSS / K;
  return { ms: wall, cpuMs: (delta.user + delta.system) / 1000, peakMiB: peak, bytes: Buffer.byteLength(json), estimate: tokensOf(json) };
}

const quantile = (a, p) => +a.slice().sort((x, y) => x - y)[Math.ceil(p * a.length) - 1].toFixed(3);
function report(name, rows) {
  const fields = {};
  for (const key of Object.keys(rows[0])) fields[key] = [0.5, 0.95].map((p) => quantile(rows.map((r) => r[key]), p));
  console.log(name, 'n=' + rows.length, JSON.stringify(fields));
}

async function cold(n, timed) {
  const env = sandbox(n === 1 ? 100 * K : MiB, timed);
  const start = performance.now();
  let first;
  const row = await measure(() => Promise.all(urls.slice(0, n).map(async (url) => {
    const value = await env.read(url);
    first ??= performance.now() - start;
    return value;
  })));
  assert.equal(env.calls(), 2 * n);
  return { ...row, firstMs: first, requests: env.calls() };
}

async function resident() {
  const env = sandbox(), warm = [], local = [], searches = [];
  const initial = await env.read(readUrl, 'session');
  for (let i = 0; i < 20; i++) {
    warm.push(await measure(async () => {
      const r = await env.read(readUrl, 'session');
      assert.equal(r.collection, initial.collection);
      assert.equal(r.cacheState, 'fresh');
      return r;
    }));
  }
  assert.equal(env.calls(), 2);
  assert.equal(env.library.list().length, 1);
  report('Revisit / 0 requests', warm);
  const docs = Array.from({ length: 10 }, (_, d) => {
    const text = Array.from({ length: 1000 }, (_, i) =>
      (i === 50 ? '検索対象 reference' : 'その他の文章') + ' ' + d + '/' + i).join('\n\n');
    return documentOf({ text, contentType: 'text/plain', url: readUrl.replace('pathlib', 'doc' + d), headers: {}, fetched: 1, checked: 1 });
  });
  const c = collectionOf(docs, true);
  assert.equal(c.rows.length, 10000);
  assert.ok(c.index.byGram);
  env.library.retain(c);
  for (let i = 0; i < 40; i++) {
    local.push(await measure(async () => {
      const r = await env.invoke('find', { q: '検索対象 reference', collection: c.id });
      assert.equal(r.hits.length, 5);
      assert.ok(r.hits.every((h) => h.lines[0] === 101 && docs.some((d) => d.url === h.url && d.revision === h.revision)));
      return r;
    }));
    searches.push(await measure(async () => {
      const r = await env.invoke('search', { q: i % 2 ? 'Python ファイルシステムパス' : 'HTTP ETag' });
      assert.ok(r.items[0].url.endsWith(i % 2 ? 'pathlib.html' : '/ETag'));
      return r;
    }));
  }
  assert.equal(env.calls(), 2);
  report('III / indexed', local);
  report('Index / ja+en', searches);
}

if (process.argv[2] === '--sample') {
  const row = await cold(process.argv[3] === '4' ? 4 : 1, process.argv[4] === 'wait');
  console.log(JSON.stringify(row));
} else {
  console.log('B only, synthetic, [p50,p95], peak RSS includes runtime and fixtures, timing starts at host invocation');
  const run = promisify(execFile);
  for (const n of [1, 4]) {
    const zero = [], wait = [];
    for (let i = 0; i < 5; i++) {
      for (const mode of i % 2 ? ['wait', 'zero'] : ['zero', 'wait']) {
        const r = await run(process.execPath, [fileURLToPath(import.meta.url), '--sample', String(n), mode], { windowsHide: true });
        (mode === 'wait' ? wait : zero).push(JSON.parse(r.stdout));
      }
    }
    const name = n === 1 ? 'I / 100 KiB' : 'II / 4 x 1 MiB';
    report(name + ' / virtual clock', zero);
    report(name + ' / 50 ms, 100 Mbps, 1s interval', wait);
  }
  await resident();
}
