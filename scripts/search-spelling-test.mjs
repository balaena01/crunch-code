// Offline provider responses only. Exercise ranking and the actual sharing boundary.
import assert from 'node:assert/strict';
import { prepare } from '../server/search/tools.js';
import { defaultWebProvider, FREESERP, searchWeb } from '../server/search/web.js';
import { sharePreview } from '../server/search/share.js';

async function shared(q, rows, excerpts = false, size = 10, lang = '') {
  const plan = prepare('search', { q, source: 'web' }, FREESERP);
  let calls = 0;
  const results = rows.map((row, i) => ({
    url: 'https://example.org/lead/' + (i + 1), ...(typeof row === 'string' ? { title: row } : row),
  }));
  const result = await searchWeb(plan, {
    now: () => 0,
    async searchJson(url) {
      calls++;
      assert.equal(url.origin + url.pathname, FREESERP.endpoint);
      const params = [['q', q], ['index', 'web']];
      if (lang) params.push(['lang', lang]);
      assert.deepEqual([...url.searchParams], [...params, ['size', String(size)]]);
      assert.ok(rows.length <= size);
      return { data: { ok: true, index: 'web', query: q, results }, excerptsAllowed: excerpts };
    },
  });
  assert.equal(calls, 1);
  const output = sharePreview(plan, { ...result, network: true });
  assert.ok(['ok', 'no_match_in_scope'].includes(output.status));
  const items = output.items || [];
  assert.ok(items.length <= 3 && items.every(x => x.verified_body === false && (excerpts || !x.excerpt)));
  return items.map(item => results.findIndex(row => row.url === item.url) + 1);
}

const names = ['MEGA NOPE', 'SORA FELIO', 'NARO LUNIA', 'FUWA LUMINA'];
let wrong = 0, right = 0, mixed = 0;
for (const q of names) {
  const [a, b] = q.split(' ');
  const unrelated = [b, a + ' unrelated ' + b, b + ' ' + a, q + 'X', q + '-2', q + ' Pro',
    'garden river', { title: a, snippet: b }, { title: 'News', snippet: a + ' other ' + b },
    { title: q + 'X', snippet: q + ' comparison' }];
  for (const row of unrelated) wrong += (await shared(q, [row], true)).length;
  for (const title of [q, q.toLowerCase(), a + '-' + b, a + b, a + '・' + b]) {
    right += (await shared(q, [title])).length;
  }
  const order = await shared(q, [...unrelated.slice(0, 7), q]);
  mixed += Number(order.length === 1 && order[0] === 8);
}
const controls = [];
for (const q of ['HTTP CACHE', 'JSON YAML', 'DNS HTTPS', 'TCP UDP', 'SMTP IMAP', 'HTTP TLS API',
  'train hotel', 'Travel Guide', 'SOLAR ENERGY', 'ALPHA VS BETA', 'SOURCE CODE', 'DATA SCIENCE', 'JAVA CACHE']) {
  const [first, second] = q.split(' ');
  controls.push((await shared(q, [first, second + ' and ' + first])).join(','));
}
console.log('Spelling: correct=%d/20 wrong=%d/40 cleanMixed=%d/4 controls=%s', right, wrong, mixed, controls.join('|'));
assert.deepEqual([right, wrong, mixed], [20, 0, 4]);
assert.deepEqual(controls, Array(13).fill('2,1'));
const q = names[0], candidate = { title: '発売情報', snippet: 'ＭＥＧＡ ＮＯＰＥ の発売案内' };
assert.deepEqual(await shared(q, [candidate], true), [1]);
assert.deepEqual(await shared(q, [candidate]), []);
assert.deepEqual(await shared(q, [{ ...candidate, robots: 'nosnippet' }], true), [1]);
assert.deepEqual(await shared(q, ['メガノープ', 'MEGANOPEX', 'MEGA NOPE2', 'MEGA NOPE–X']), []);
assert.deepEqual(await shared(q, ['案'.repeat(91) + q + 'X']), []);
assert.deepEqual(await shared(q, [q, 'NOPE', 'garden river', candidate], true), [1, 4]);
const ordinary = [];
for (const pair of ['AUDIO VIDEO', 'JAVA SCALA']) {
  const [a, b] = pair.split(' ');
  for (const title of [b + ' ' + a, b + ' and ' + a, b + ' と ' + a + ' の比較']) {
    ordinary.push((await shared(pair, [title])).length);
  }
}
const units = [], variants = [];
for (const suffix of ['500ml', '1.5L', '350 mL', '2026年4月の記事', '2025-05-01 発表']) {
  units.push((await shared('SORA FELIO', ['SORA FELIO ' + suffix])).length);
}
for (const suffix of ['2', '2 Pro', 'Pro', '500mlX', '2.0', '2XL']) {
  variants.push((await shared('SORA FELIO', ['SORA FELIO ' + suffix])).length);
}
const late = [];
for (const [query, noise, title] of [
  ['ミツハルナ', 'ミツハルナス', 'ミツハルナ 発売'],
  ['ミツハルナ 夜空工房', '夜空工房 製品一覧', '夜空工房 ミツハルナ'],
  ['ユメノカゼ ミツハルナ', 'ユメノカゼ 別商品', 'ミツハルナ ユメノカゼ'],
]) {
  late.push(await shared(query, [...Array(19).fill(noise), title], false, 20, query.includes(' ') ? 'ja' : ''));
}
console.log('Spelling: independent=%s units=%s variants=%s late=%s', ordinary.join(''), units.join(''), variants.join(''), JSON.stringify(late));
assert.deepEqual(ordinary, Array(6).fill(1));
assert.deepEqual(units, Array(5).fill(1));
assert.deepEqual(variants, Array(6).fill(0));
assert.deepEqual(late, [[20], [20], [20]]);
const split = await shared('メガ ノープ', ['メガ 配信', 'メガ サービス', 'メガ 登録'], false, 10, 'ja');
console.log('Spelling: first-only=%d', split.length);
assert.deepEqual(split, []);
assert.deepEqual(await shared('メガ ノープ', ['メガ サービス', 'メガ・ノープ', 'メガノープス'], false, 10, 'ja'), [2]);
assert.deepEqual(await shared('メガ ノープ', [{ title: 'メガ', snippet: 'ノープ' }], true, 10, 'ja'), []);
assert.deepEqual(await shared('ユメノカゼ ミツハルナ',
  ['ユメノカゼ 製品情報', 'ミツハルナ ユメノカゼ'], false, 20, 'ja'), [2]);
assert.deepEqual(await shared('NARO LUNIA', ['LUNIA vs NARO', 'LUNIA と NARO の比較']), [1, 2]);
assert.deepEqual(await shared('SORA FELIO', [{ title: '資料', snippet: 'SORA FELIO 500ml' }], true), [1]);
assert.deepEqual(await shared('SORA FELIO', [{ title: '資料', snippet: 'SORA FELIO 500ml' }]), []);
console.log('PASS spelling, field boundaries, unchanged request and independent terms');
