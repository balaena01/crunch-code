// Unit & integration tests for code-audit fixes:
//   node scripts/audit-fixes-test.mjs
// Never imports server/index.js directly, never touches port 3939, never calls real models/APIs.
// Verifies:
//   1. web/js/settings.js htmlText() escapes &, <, >, ", ' and no partial .replace(/[&<>]/g, '') remains.
//   2. web/js/diffview.js esc() escapes &, <, >, ", '.
//   3. server/crunch-server/api.js readBody() returns 413 too_large for both (> limit) and (> limit * 2)
//      without hanging or turning into a 500, and createRateLimiter() prunes disconnected expired partners.
//   4. server/index.js (tested via isolated child server on a free port) gzips multi-byte UTF-8 JSON
//      whose byteLength >= 32 KB even when UTF-16 string length < 32768, serves static files under
//      WEB_ROOT, and blocks path traversal with 403.
//   5. desktop/tauri.conf.json defines a non-null CSP without unsafe-eval.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { readBody, createRateLimiter } from '../server/crunch-server/api.js';
import { keeper, portAnswers, request, startServer, DAILY_PORT } from './lib/testserver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;
const check = (ok, label) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
};

// Minimal browser globals so web/js/diffview.js and web/js/settings.js can be imported in Node
if (!globalThis.localStorage) {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
}
if (!globalThis.window) globalThis.window = { location: { reload() {}, origin: 'http://127.0.0.1:0', pathname: '/', search: '', hash: '' }, addEventListener() {} };
if (!globalThis.document) {
  globalThis.document = {
    documentElement: { lang: 'ja', dataset: {}, classList: { toggle() {}, add() {}, remove() {} } },
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: () => ({ className: '', textContent: '', innerHTML: '', appendChild() {}, addEventListener() {}, setAttribute() {}, style: {} }),
    addEventListener() {},
  };
}

// ── 1 & 2. Web HTML escaping (settings.js + diffview.js) ──
const { htmlText } = await import('../web/js/settings.js');
const { esc } = await import('../web/js/diffview.js');

const payload = `<img src="x" onerror='alert(1)&'>`;
const expected = '&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&amp;&#39;&gt;';
check(htmlText(payload) === expected, `settings.js htmlText() escapes &, <, >, ", ' (${htmlText(payload)})`);
check(htmlText(null) === '' && htmlText(undefined) === '', 'settings.js htmlText() handles null/undefined');
check(esc(payload) === expected, `diffview.js esc() escapes &, <, >, ", ' (${esc(payload)})`);
check(esc(null) === '' && esc(undefined) === '', 'diffview.js esc() handles null/undefined');

const settingsSrc = fs.readFileSync(path.join(ROOT, 'web/js/settings.js'), 'utf8');
check(!/\.replace\(\/\[\&\<\>\]\/g/.test(settingsSrc), 'web/js/settings.js has no remaining partial .replace(/[&<>]/g, ...)');

// ── 3a. server/crunch-server/api.js readBody() 413 handling ──
function mockReq() {
  const req = new EventEmitter();
  req.destroyed = false;
  req.destroy = () => {
    req.destroyed = true;
    queueMicrotask(() => req.emit('close'));
  };
  return req;
}

{
  // Normal body <= limit
  const r = mockReq();
  const p = readBody(r, 100);
  r.emit('data', Buffer.from('{"ok":true}'));
  r.emit('end');
  const text = await p;
  check(text === '{"ok":true}', 'readBody resolves normal body <= limit');
}
{
  // Body over limit (limit < size <= limit * 2): drains and rejects with 413 too_large
  const r = mockReq();
  const p = readBody(r, 100);
  r.emit('data', Buffer.alloc(150, 0x61));
  r.emit('end');
  let err = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  check(err && err.status === 413 && err.code === 'too_large' && !r.destroyed, `readBody (> limit) rejects with 413 too_large (${err && err.status} ${err && err.code})`);
}
{
  // Huge body (> limit * 2): rejects immediately with 413 too_large AND destroys stream
  const r = mockReq();
  const p = readBody(r, 100);
  r.emit('data', Buffer.alloc(250, 0x61));
  let err = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  check(err && err.status === 413 && err.code === 'too_large' && r.destroyed === true, `readBody (> limit * 2) rejects immediately with 413 too_large and destroys stream (${err && err.status} ${err && err.code})`);
}
{
  // Stream emits error after exceeding limit * 2: still 413 too_large, never generic 500
  const r = mockReq();
  r.destroy = () => {
    r.destroyed = true;
    r.emit('error', new Error('socket hang up'));
  };
  const p = readBody(r, 100);
  r.emit('data', Buffer.alloc(300, 0x61));
  let err = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  check(err && err.status === 413 && err.code === 'too_large', `readBody (> limit * 2 with stream error) still rejects as 413 too_large (${err && err.status} ${err && err.code})`);
}

// ── 3b. server/crunch-server/api.js createRateLimiter() memory pruning ──
{
  const lim = createRateLimiter({ windowMs: 60000, max: 3, pruneAt: 4 });
  const t0 = 1_000_000;
  check(!lim.check('p1', t0) && !lim.check('p1', t0 + 1) && !lim.check('p1', t0 + 2), 'rate limiter allows up to max requests');
  check(lim.check('p1', t0 + 3) === true, 'rate limiter blocks request max + 1');
  check(lim.map.get('p1').length === 3, 'rate limiter does not grow rejected partner list past max');

  // Add disconnected partners, then advance time past window
  lim.check('p2', t0 + 10);
  lim.check('p3', t0 + 20);
  lim.check('p4', t0 + 30);
  check(lim.map.size === 4, 'rate limiter tracks 4 active partners');

  // After window expires, a request from a new partner triggers sweep and removes stale partners
  check(!lim.check('p5', t0 + 61000), 'rate limiter accepts new partner after window expires');
  check(lim.map.size === 1 && lim.map.has('p5') && !lim.map.has('p1') && !lim.map.has('p2'), `rate limiter deletes expired disconnected partners (size=${lim.map.size})`);

  // Direct sweep empties map completely when all entries expired
  lim.sweep(t0 + 130000);
  check(lim.map.size === 0, 'rate limiter sweep removes all expired entries');
}

// ── 4. server/index.js GZIP byteLength & serveStatic path check (via isolated child server) ──
const indexSrc = fs.readFileSync(path.join(ROOT, 'server/index.js'), 'utf8');
check(indexSrc.includes("Buffer.byteLength(text, 'utf8') < GZIP_MIN"), 'server/index.js sendJson checks Buffer.byteLength(text, utf8)');
check(indexSrc.includes('function isInsideDir(') && indexSrc.includes('!isInsideDir(WEB_ROOT, own)') && indexSrc.includes('!isInsideDir(WEB_ROOT, abs)'), 'server/index.js serveStatic uses case-safe isInsideDir(WEB_ROOT, ...)');

function httpRaw(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers, timeout: 10000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  });
}

const keep = keeper({ log: (...a) => console.error(...a) });
const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-audit-fix-'));
keep.dirs.add(world);
let port = 3955;
try {
  while (port === DAILY_PORT || (await portAnswers(port))) port++;
  const server = await startServer({ root: ROOT, world, port, keep });

  // Create ~15,000 Japanese chars in user instructions (~45 KB UTF-8 > 32 KB GZIP_MIN, while .length < 32768!)
  const jaText = 'あ'.repeat(14000);
  check(jaText.length < 32 * 1024 && Buffer.byteLength(jaText, 'utf8') > 32 * 1024, 'test payload has UTF-16 length < 32768 and UTF-8 bytes > 32768');
  const putRes = await request(port, 'PUT', '/api/instructions', { text: jaText });
  check(putRes && String(putRes.text || '').trim() === jaText, 'saved 14000-char Japanese instructions to isolated test server');

  const gz = await httpRaw(port, '/api/instructions', { 'Accept-Encoding': 'gzip' });
  const gunzipped = gz.headers['content-encoding'] === 'gzip' ? JSON.parse(zlib.gunzipSync(gz.body).toString('utf8')) : null;
  check(
    gz.status === 200 && gz.headers['content-encoding'] === 'gzip' && gunzipped && String(gunzipped.text || '').trim() === jaText,
    `sendJson gzips multi-byte UTF-8 JSON > 32 KB even when string.length < 32768 (encoding=${gz.headers['content-encoding']}, rawBytes=${gz.body.length})`,
  );

  // serveStatic: serves normal file and rejects traversal (including encoded slash so URL normalization leaves it to serveStatic)
  const okStatic = await httpRaw(port, '/index.html');
  check(okStatic.status === 200 && okStatic.body.length > 0, `serveStatic serves /index.html (${okStatic.status})`);
  const travStatic = await httpRaw(port, '/..%2fserver%2findex.js');
  check(travStatic.status === 403, `serveStatic blocks traversal /..%2fserver%2findex.js (${travStatic.status})`);
  void server;
} finally {
  keep.stopAll();
}

// ── 5. desktop/tauri.conf.json CSP check ──
const tauriConf = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop/tauri.conf.json'), 'utf8'));
const csp = tauriConf && tauriConf.app && tauriConf.app.security && tauriConf.app.security.csp;
check(
  typeof csp === 'string' &&
    csp.includes("default-src 'self'") &&
    csp.includes("script-src 'self'") &&
    csp.includes("object-src 'none'") &&
    csp.includes("frame-ancestors 'none'") &&
    !csp.includes('unsafe-eval'),
  `desktop/tauri.conf.json defines strict non-null CSP (${csp})`,
);

console.log(`\naudit-fixes-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
