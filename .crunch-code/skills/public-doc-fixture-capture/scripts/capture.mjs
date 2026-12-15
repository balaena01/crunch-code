import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const usage = `Run from the repository root:
  capture.mjs capture URL LANG --terms-checked
  capture.mjs verify URL LANG
  capture.mjs --self-test
Uses CRUNCH_SCRATCH/public-doc-LANG.html.gz.b64 and public-doc-LANG.json.
Verify is offline. JSON fields: url, sha256 (UTF-8 HTML), body, code, source.`;
const [mode, url, lang, flag, ...rest] = process.argv.slice(2);
if (!mode || mode === '--help') {
  console.log(usage);
  process.exit(0);
}

const load = name => import(pathToFileURL(resolve('server/search', name + '.js')));
const { Request } = await load('request');
const { pinnedGet } = await load('transport');
const { pageUrl, rights } = await load('policy');
const { documentOf } = await load('extract');
const hash = text => createHash('sha256').update(text).digest('hex');
function requireCheck(ok, reason) {
  if (!ok) throw new Error(reason);
}

async function getPage(u, get = pinnedGet) {
  const request = new Request({
    host: u.hostname, path: u.pathname, ttl: 60000,
    signal: new AbortController().signal, guard() {}, audit() {},
    async transport(target, options) {
      const response = await get(target, options);
      requireCheck(response.status === 200, 'HTTP status');
      return response;
    }
  });
  const page = await request.page(u.href);
  requireCheck(page.contentType === 'text/html' && documentOf(page).storable, 'storage denied');
  return page.text;
}

function pack(text) {
  return gzipSync(text).toString('base64').match(/.{1,76}/g).join('\n') + '\n';
}
function unpack(data) {
  const encoded = data.replace(/[\r\n]/g, '');
  const bytes = Buffer.from(encoded, 'base64');
  requireCheck(bytes.toString('base64') === encoded, 'base64');
  return gunzipSync(bytes, { maxOutputLength: 32 * 1024 * 1024 }).toString('utf8');
}
function extract(text, url, lang) {
  const doc = documentOf({ text, url, headers: {}, contentType: 'text/html', storable: true });
  requireCheck(doc.storable && doc.lang.toLowerCase().split('-')[0] === lang, 'language or storage');
  return doc.markdown;
}
function verify(data, url, lang, expected) {
  const text = unpack(data);
  requireCheck(expected.url === url && expected.sha256 === hash(text), 'URL or digest');
  const lines = extract(text, url, lang).split('\n');
  for (const key of ['body', 'code', 'source']) {
    const line = expected[key];
    requireCheck(typeof line === 'string' && line.trim() && lines.includes(line), key);
  }
}

async function selfTest() {
  const u = pageUrl('https://docs.python.org/3/library/pathlib.html');
  const expected = { url: u.href, body: 'A public example.', code: 'print(42)', source: 'Source code: Lib/pathlib.py' };
  const html = '<html lang="en"><main><p>A public example.</p><pre>print(42)</pre><p>Source code: Lib/pathlib.py</p></main></html>';
  const calls = [];
  const mock = (deny, redirect) => async target => {
    calls.push(target.pathname);
    const robots = target.pathname === '/robots.txt';
    return { status: redirect && !robots ? 302 : 200,
      headers: { 'content-type': robots ? 'text/plain' : 'text/html', location: u.href },
      raw: Buffer.from(robots ? 'User-agent: *\nDisallow: ' + (deny ? '/' : '/private') : html) };
  };
  await assert.rejects(getPage(u, mock(true, false)), /robots_denied/);
  assert.deepEqual(calls.splice(0), ['/robots.txt']);
  await assert.rejects(getPage(u, mock(false, true)));
  assert.deepEqual(calls.splice(0), ['/robots.txt', u.pathname]);
  const data = pack(await getPage(u, mock(false, false)));
  assert.deepEqual(calls, ['/robots.txt', u.pathname]);
  expected.sha256 = hash(html);
  verify(data, u.href, 'en', expected);
  for (const key of ['body', 'code', 'source', 'sha256']) {
    assert.throws(() => verify(data, u.href, 'en', { ...expected, [key]: 'wrong' }));
  }
  console.log('PASS offline robots redirect gzip body code source');
}

async function main() {
  if (mode === '--self-test') return selfTest();
  requireCheck(!rest.length && (mode === 'capture' ? flag === '--terms-checked' :
    mode === 'verify' && !flag) && /^[a-z]{2,3}$/.test(lang || ''), 'arguments');
  const u = pageUrl(url);
  requireCheck(u.href === url && !u.hash && rights(u), 'unsupported URL');
  const scratch = process.env.CRUNCH_SCRATCH;
  requireCheck(scratch && isAbsolute(scratch), 'CRUNCH_SCRATCH');
  const base = join(scratch, 'public-doc-' + lang);
  const file = base + '.html.gz.b64';
  if (mode === 'verify') {
    verify(await readFile(file, 'utf8'), url, lang, JSON.parse(await readFile(base + '.json', 'utf8')));
    console.log('PASS offline body code source');
    return;
  }
  const text = await getPage(u);
  const markdown = extract(text, url, lang);
  const data = pack(text);
  const restored = unpack(data);
  requireCheck(restored === text && extract(restored, url, lang) === markdown, 'round trip');
  await writeFile(file, data, { flag: 'wx' });
  requireCheck(unpack(await readFile(file, 'utf8')) === text, 'file mismatch');
  console.log('PASS round trip sha256', hash(text));
}
main().catch(error => {
  const safe = ['arguments', 'unsupported URL', 'CRUNCH_SCRATCH', 'storage denied', 'language or storage',
    'base64', 'URL or digest', 'body', 'code', 'source', 'round trip', 'file mismatch', 'robots_denied'];
  console.error('FAIL', error.code === 'EEXIST' ? 'file exists' :
    safe.includes(error.message) ? error.message : 'check input, policy or response');
  process.exitCode = 1;
});
