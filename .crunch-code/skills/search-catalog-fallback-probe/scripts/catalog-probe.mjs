import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (process.argv.includes('--help')) {
  console.log('Usage: node scripts/catalog-probe.mjs\nRun from the repository root. Compare offline search previews without and with catalog fallback.');
  process.exit(0);
}

const load = file => import(pathToFileURL(resolve('server/search', file)));
const { defaultWebProvider, planWeb, searchWeb } = await load('web.js');
const { discover } = await load('catalog.js');
const { sharePreview } = await load('share.js');
const { tokensOf } = await load('local.js');

function doc(name) {
  const hit = discover({ q: name, source: 'docs', limit: 10 }).items
    .find(row => row.lang === 'en' && row.name === name);
  assert.ok(hit, 'Missing local fixture: ' + name);
  return { title: hit.name, url: hit.url };
}

async function probe(args, results, enabled) {
  // Only the exact default provider object enables supplement() in web.js.
  const provider = defaultWebProvider();
  const plan = planWeb({ name: 'search', args }, enabled ? provider : { ...provider });
  let calls = 0;
  const screen = await searchWeb(plan, {
    now: () => Date.UTC(2026, 0, 1),
    async searchJson(url) {
      calls++;
      assert.deepEqual(url.searchParams.getAll('q'), [args.q]);
      return { data: { ok: true, index: 'web', query: args.q, results: results.map(row => ({ ...row })) },
        excerptsAllowed: true };
    },
  });
  const preview = sharePreview(plan, { ...screen, network: true });
  const items = preview.items || [];
  assert.equal(calls, 1, args.q);
  assert.ok(screen.items.length <= (args.limit ?? 10), args.q);
  assert.ok(items.length <= Math.min(3, args.limit ?? 10), args.q);
  assert.equal(new Set(items.map(row => row.url)).size, items.length, args.q);
  if (!enabled) assert.ok(!screen.items.some(row => row.via === 'catalog'), args.q);
  return { items, calls, tokens: tokensOf(JSON.stringify(preview)) };
}

// Query, synthetic web titles, relevant titles, optional result limit.
const cases = [
  ['Python 正規表現', [], ['re']],
  ['HTTP キャッシュ制御', [], ['Cache-Control']],
  ['Python pathlib', [], ['pathlib']],
  ['HTTP ETag', ['Age'], ['ETag']],
  ['HTTP 304', [], ['If-Modified-Since', 'If-None-Match']],
  ['Python json', ['json'], ['json']],
  ['Sky Meadow release', [], []],
  ['Python pathlibX', [], []],
  ['HTTP 305', [], []],
  ['Age', [], []],
  ['HTTP 502 retry', [], []],
  ['HTTP 304', [], ['If-Modified-Since', 'If-None-Match'], 1],
  ['HTTP ETag', ['Age'], ['ETag'], 1],
  ['HTTP ETag', ['Age', 'If-None-Match', 'Cache-Control'], ['ETag']],
];

const pair = (a, b) => a + ' → ' + b;
console.log('| Query | Web rows | Limit | Hit | Unrelated | Items | Calls | Estimated tokens | Delta |');
console.log('|---|---:|---:|---|---|---|---|---|---:|');
let recovered = 0;
for (const [q, names, expected, limit] of cases) {
  const args = { source: 'web', q, limit };
  const results = names.map(doc);
  const before = await probe(args, results, false);
  const after = await probe(args, results, true);
  const a = before.items, b = after.items;
  const relevant = row => expected.includes(row.title);
  const miss = rows => rows.filter(row => !relevant(row)).length;
  const hit = rows => expected.length ? Number(rows.some(relevant)) : '-';
  console.log('| ' + [q, names.length, limit ?? 10, pair(hit(a), hit(b)), pair(miss(a), miss(b)),
    pair(a.length, b.length), pair(before.calls, after.calls), pair(before.tokens, after.tokens),
    after.tokens - before.tokens].join(' | ') + ' |');
  assert.deepEqual(b.slice(0, a.length), a, q);
  assert.ok(b.slice(a.length).every(row => relevant(row) && row.via === 'catalog' &&
    row.requires_read && !row.verified_body && !row.excerpt), q);
  assert.equal(b.length - a.length, Math.min(Math.min(limit ?? 3, 3) - a.length,
    expected.filter(title => !a.some(row => row.title === title)).length), q);
  if (!a.some(relevant) && b.some(relevant)) recovered++;
}
assert.ok(recovered > 0);
console.log('PASS cases=' + cases.length + ' recovered=' + recovered);
