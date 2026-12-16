// URL scheme policy and candidate projection with synthetic transport only.
import assert from 'node:assert/strict';
import { pageUrl, codeOf } from '../server/search/policy.js';
import { prepare } from '../server/search/tools.js';
import { defaultWebProvider, searchWeb } from '../server/search/web.js';
import { publicRequest, sharePreview } from '../server/search/share.js';

const origin = 'https://guide.example.org';
const pages = [
  '/docs/api.html', '/manual/intro.html?hl=ja', '/search?q=test', '/api/v1/query',
  '/search-api-docs/snapshot', '/search-api-docs/query', '/admin/panel', '/auth/login',
  '/docs/api-reference/', '/docs/api-reference/v1/pagination.html',
  '/ja/dev/docs/api-reference/overview.html', '/docs/rest-api-reference/v2.0/overview.html',
];
const directAllowed = [
  ...pages.map(path => origin + path),
  'http://localhost:3000/page',
  'http://127.0.0.1:8080/api/items',
  'http://192.168.1.50/status',
  'http://guide.example.org/plain-http',
];
const forbidden = [
  'file:///etc/passwd',
  'javascript:alert(1)',
  'data:text/html,hello',
  'ftp://example.org/pub/readme',
  'mailto:user@example.org',
  'https://guide.example.org/path with spaces',
  'https://guide.example.org/' + 'a'.repeat(2050),
];
const denied = value => ['url_denied', 'invalid_input'].includes(codeOf(value));
const web = defaultWebProvider().sources[0];
const search = prepare('search', { source: 'web', q: 'public guide' }, web);
let calls = 0;

async function candidates(urls) {
  const result = await searchWeb(search, {
    now: () => 0,
    async searchJson(target) {
      calls++;
      assert.equal(target.href, search.webUrl);
      return { data: { ok: true, index: 'web', results: urls.map(url => ({ url, title: 'Public guide' })) }, excerptsAllowed: true };
    },
  });
  return sharePreview(search, { ...result, network: true }).items || [];
}

const results = [];
for (const url of directAllowed) {
  const items = await candidates([url, 'file:///etc/passwd', 'javascript:alert(1)']);
  if (!items.length) { results.push(false); continue; }
  assert.deepEqual(items.map(item => [item.url, item.verified_body]), [[url, false]]);
  const input = { url: url + '#section' };
  const plan = prepare('read', input, web);
  assert.equal(plan.url, url);
  assert.equal(publicRequest(plan, input), true);
  results.push(true);
}
console.log('Candidates', results.filter(Boolean).length, '/', results.length, results.map(Number).join(''));
assert.ok(results.every(Boolean));
for (const [index, url] of forbidden.entries()) {
  assert.throws(() => pageUrl(url), denied, 'direct case ' + index);
}
assert.equal((await candidates(forbidden)).length, 0);
assert.equal(calls, directAllowed.length + 1);
console.log('PASS HTTP/HTTPS URLs allowed (incl. localhost/LAN/any path), non-HTTP schemes rejected:', forbidden.length);
