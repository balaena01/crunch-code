#!/usr/bin/env node
// Starts a throwaway Crunch Code server (scripts/lib/testserver.mjs of --root: its own temp data folder, the fake AIs,
// never port 3939), sends static-file requests and prints one table: status, ETag, Cache-Control, body bytes, and an
// OK / FAIL verdict per check (ETag on 200, 304 for If-None-Match on GET and HEAD, no body on 304 and HEAD, a weak
// W/ tag also 304, a wrong tag 200, /api/config answers JSON with no-store, ../ paths are never 200).
// Stops the server and removes the temp folder at the end. Exit code: 0 all OK, 1 some FAIL, 2 could not run.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HELP = `usage: node <skill>/scripts/probe.mjs [--root <repo>] [--port <n>] [--path <p>]... [--json <file>]

  --root   the Crunch Code copy to start (default: the current folder). A commit copy works too.
  --port   test port (default 3986). 3939 is refused (the server in daily use).
  --path   extra static path to check, may repeat (default set: /, /index.html, /js/main.js, /style.css,
           the fonts CSS, one font file, /fonts/ as a folder)
  --json   also write the rows as JSON to this file (put it in your scratch folder)

Prints a table and a summary line "RESULT: <n> OK, <m> FAIL".`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const die = (msg) => {
  console.error(`http-cache-probe: ${msg}`);
  process.exit(2);
};
let rootArg = null;
let portArg = '3986';
let JSON_OUT = null;
const extra = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const take = () => {
    const v = args[++i];
    if (v === undefined || v.startsWith('-')) die(`missing value for ${a}`);
    return v;
  };
  if (a === '--root') rootArg = take();
  else if (a === '--port') portArg = take();
  else if (a === '--path') extra.push(take());
  else if (a === '--json') JSON_OUT = take();
  else die(`unknown option or argument: ${a} (see --help)`);
}
const ROOT = path.resolve(rootArg || process.cwd());
const PORT = Number(portArg);
if (PORT === 3939) die('port 3939 is the server in daily use: use another port (3943, 3986)');
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) die('--port wants an integer (1024-65535)');
function realOrParent(p) {
  const abs = path.resolve(p);
  let cur = abs;
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const baseReal = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  return path.join(baseReal, ...tail);
}
function isInsideDir(base, target) {
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = path.relative(norm(realOrParent(base)), norm(realOrParent(target)));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}
if (JSON_OUT && isInsideDir(ROOT, JSON_OUT)) die('--json must be outside the repository (use your scratch folder)');
const helper = path.join(ROOT, 'scripts', 'lib', 'testserver.mjs');
if (!fs.existsSync(helper) || !fs.existsSync(path.join(ROOT, 'server', 'index.js'))) {
  console.error(`not a Crunch Code folder (no scripts/lib/testserver.mjs or server/index.js): ${ROOT}`);
  process.exit(2);
}
const { keeper, startServer } = await import(pathToFileURL(helper).href);

// the font files in web/fonts carry a content hash in their names: pick the CSS and one font file that exist now
function fontPaths() {
  const dir = path.join(ROOT, 'web', 'fonts');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const css = fs.readdirSync(dir).find((f) => f.endsWith('.css'));
  if (css) out.push(`/fonts/${css}`);
  for (const sub of fs.readdirSync(dir)) {
    const p = path.join(dir, sub);
    if (!fs.statSync(p).isDirectory()) continue;
    const w = fs.readdirSync(p).find((f) => f.endsWith('.woff2'));
    if (w) {
      out.push(`/fonts/${sub}/${w}`);
      break;
    }
  }
  return out;
}

// raw request: the path is sent as written (no URL normalising, so ../ reaches the server)
const send = (p, method = 'GET', headers = {}) =>
  new Promise((resolve) => {
    const rq = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, (r) => {
      let n = 0;
      r.on('data', (c) => (n += c.length));
      r.on('end', () => resolve({ status: r.statusCode, etag: r.headers.etag || '', cc: r.headers['cache-control'] || '', ct: r.headers['content-type'] || '', bytes: n }));
    });
    rq.on('error', (e) => resolve({ status: 0, etag: '', cc: '', ct: '', bytes: 0, error: e.message }));
    rq.setTimeout(8000, () => rq.destroy(new Error('timeout')));
    rq.end();
  });

const rows = [];
const row = (check, p, req, r, ok, note = '') => rows.push({ check, path: p, req, status: r.status, etag: r.etag, cc: r.cc, bytes: r.bytes, ok, note: r.error || note });

async function probeFile(p) {
  const a = await send(p);
  row('200+ETag', p, 'GET', a, a.status === 200 && !!a.etag && a.bytes > 0 && !!a.cc);
  if (a.status !== 200 || !a.etag) return;
  const b = await send(p, 'GET', { 'If-None-Match': a.etag });
  row('304 GET', p, 'GET If-None-Match', b, b.status === 304 && b.bytes === 0 && b.etag === a.etag);
  const h = await send(p, 'HEAD', { 'If-None-Match': a.etag });
  row('304 HEAD', p, 'HEAD If-None-Match', h, h.status === 304 && h.bytes === 0);
  const h2 = await send(p, 'HEAD');
  row('HEAD no body', p, 'HEAD', h2, h2.status === 200 && h2.bytes === 0 && h2.etag === a.etag);
  const w = await send(p, 'GET', { 'If-None-Match': `"x", W/${a.etag}` });
  row('304 weak/list', p, 'GET If-None-Match W/', w, w.status === 304 && w.bytes === 0);
  const x = await send(p, 'GET', { 'If-None-Match': '"not-this-one"' });
  row('200 other tag', p, 'GET If-None-Match other', x, x.status === 200 && x.bytes === a.bytes);
}

const keep = keeper({ log: null });
const scratchBase = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH) ? process.env.CRUNCH_SCRATCH : os.tmpdir();
const world = fs.mkdtempSync(path.join(scratchBase, 'crunch-http-probe-'));
keep.dirs.add(world);
let srv = null;
let code = 0;
const onSig = (sig) => {
  keep.stopAll();
  try { fs.rmSync(world, { recursive: true, force: true }); } catch {}
  process.exit(sig === 'SIGINT' ? 130 : 143);
};
process.once('SIGINT', onSig);
process.once('SIGTERM', onSig);
try {
  srv = await startServer({ root: ROOT, world, port: PORT, keep });
  const paths = [...new Set(['/', '/index.html', '/js/main.js', '/style.css', ...fontPaths(), ...extra])];
  for (const p of paths) await probeFile(p);

  const dirr = await send('/fonts/');
  row('folder', '/fonts/', 'GET', dirr, dirr.status === 404, 'no folder listing');
  const cfg = await send('/api/config');
  row('api', '/api/config', 'GET', cfg, cfg.status === 200 && /json/.test(cfg.ct) && cfg.bytes > 0 && cfg.cc === 'no-store', cfg.cc === 'no-store' ? '' : `expected no-store, got ${cfg.cc || '(none)'}`);
  for (const t of ['/../package.json', '/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/js/..%2f..%2fserver%2findex.js', '/..%5c..%5cpackage.json']) {
    const r = await send(t);
    row('traversal', t, 'GET', r, r.status !== 200 && r.status !== 0, 'must not be 200');
  }
  const bad = await send('/%E0%A4%A');
  row('bad %', '/%E0%A4%A', 'GET', bad, bad.status === 400);
} catch (e) {
  console.error('FAIL', e.message);
  code = 2;
} finally {
  if (srv) await keep.stopAndWait(srv.pid).catch(() => {});
  await keep.removeDir(world).catch(() => {});
  keep.stopAll();
}

if (rows.length) {
  const cols = [
    ['check', (r) => r.check],
    ['path', (r) => r.path],
    ['request', (r) => r.req],
    ['st', (r) => String(r.status)],
    ['etag', (r) => (r.etag.length > 14 ? r.etag.slice(0, 13) + '…' : r.etag)],
    ['cache-control', (r) => r.cc],
    ['bytes', (r) => String(r.bytes)],
    ['', (r) => (r.ok ? 'OK' : 'FAIL') + (r.note && !r.ok ? ` (${r.note})` : '')],
  ];
  const w = cols.map(([h, f]) => Math.max(h.length, ...rows.map((r) => f(r).length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd();
  console.log(line(cols.map(([h]) => h)));
  for (const r of rows) console.log(line(cols.map(([, f]) => f(r))));
  const fails = rows.filter((r) => !r.ok).length;
  console.log(`RESULT: ${rows.length - fails} OK, ${fails} FAIL`);
  if (fails && !code) code = 1;
  if (JSON_OUT) {
    fs.mkdirSync(path.dirname(path.resolve(JSON_OUT)), { recursive: true });
    fs.writeFileSync(JSON_OUT, JSON.stringify(rows, null, 2));
  }
}
process.exit(code);
