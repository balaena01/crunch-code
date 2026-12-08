#!/usr/bin/env node
// Page load of several copies side by side (docs/internal/split-plan.md, section 8): one throwaway test server per
// copy (the repository's scripts/lib/testserver.mjs: fake AIs, a temp data folder, never port 3939), one headless
// browser, the copies opened in turns (the order rotates every round). Per load: DOMContentLoaded, first contentful
// paint, the end of the last .js response, the number of .js requests and their bytes. Medians are printed.
// No model is called. Everything started is stopped by its pid; the temp folders are removed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import http2 from 'node:http2';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HELP = `node <skill>/scripts/lp-load.mjs [options] <label>=<copy> [<label>=<copy> ...]

  --repo <dir>   the repository whose scripts/lib (testserver.mjs, cdp.mjs) is used (default: the current folder)
  --rounds N     loads per copy (default 7; the plan's table uses 9)
  --h2           go through an HTTPS + HTTP/2 relay in front of each server (a throwaway self-signed certificate
                 made with openssl in a temp folder), as a phone does through Tailscale serve
  --lat MS       one-way latency (default 100)    --down MBIT (default 10)    --up MBIT (default 5)
                 --lat 0 --down 0: no throttling
  --cache        keep the browser cache (one warm-up load per copy first, not counted)
  --port N       first server port (default 3980; relays use port + 10)

Example (one stage, before and after, both protocols):
  node <skill>/scripts/lp-load.mjs --rounds 9 before=<scratch>/a3-before after=<scratch>/a3-after
  node <skill>/scripts/lp-load.mjs --rounds 9 --h2 before=<scratch>/a3-before after=<scratch>/a3-after`;

const a = process.argv.slice(2);
if (a.includes('--help') || a.includes('-h') || !a.length) { console.log(HELP); process.exit(a.length ? 0 : 2); }
const o = { repo: process.cwd(), rounds: 7, h2: false, lat: 100, down: 10, up: 5, cache: false, port: 3980, sides: [] };
for (let i = 0; i < a.length; i++) {
  const k = a[i];
  const take = () => { if (i + 1 >= a.length) { console.error(`${k} needs a value`); process.exit(2); } return a[++i]; };
  if (k === '--repo') o.repo = take();
  else if (k === '--rounds') o.rounds = Number(take());
  else if (k === '--h2') o.h2 = true;
  else if (k === '--cache') o.cache = true;
  else if (k === '--lat') o.lat = Number(take());
  else if (k === '--down') o.down = Number(take());
  else if (k === '--up') o.up = Number(take());
  else if (k === '--port') o.port = Number(take());
  else if (/^[\w.-]+=.+/.test(k)) { const j = k.indexOf('='); o.sides.push({ label: k.slice(0, j), root: path.resolve(k.slice(j + 1)) }); }
  else { console.error(`unknown argument: ${k}`); process.exit(2); }
}
if (!o.sides.length) { console.error('give at least one <label>=<copy>'); process.exit(2); }
if (!Number.isInteger(o.rounds) || o.rounds < 1) { console.error('--rounds must be a positive integer'); process.exit(2); }
if (!Number.isInteger(o.port) || o.port < 1024 || o.port + o.sides.length + 10 > 65535) { console.error('--port must be an integer in range'); process.exit(2); }
if (!Number.isFinite(o.lat) || o.lat < 0 || !Number.isFinite(o.down) || o.down < 0 || !Number.isFinite(o.up) || o.up < 0) { console.error('--lat/--down/--up must be numbers >= 0'); process.exit(2); }
o.sides.forEach((s, i) => (s.port = o.port + i));
if (o.sides.some((s) => s.port === 3939 || s.port + 10 === 3939)) { console.error('port 3939 is the server in daily use: pick another --port'); process.exit(2); }
for (const s of o.sides) if (!fs.existsSync(path.join(s.root, 'server', 'index.js'))) { console.error(`no server/index.js in ${s.root}`); process.exit(2); }

const lib = (f) => import(pathToFileURL(path.resolve(o.repo, 'scripts', 'lib', f)).href);
const { keeper, startServer } = await lib('testserver.mjs');
const { launchBrowser } = await lib('cdp.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (v) => { const s = v.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };

// HTTPS + HTTP/2 in front of a server: each stream becomes one HTTP/1.1 request (Host, Origin, Referer rewritten to
// the server's own so its host and origin checks pass)
function relay(side, cert) {
  return new Promise((resolve, reject) => {
    const srv = http2.createSecureServer(cert);
    const target = `127.0.0.1:${side.port}`;
    srv.on('stream', (stream, headers) => {
      const h = {};
      for (const [k, v] of Object.entries(headers)) if (!k.startsWith(':')) h[k] = v;
      h.host = target;
      if (h.origin) h.origin = `http://${target}`;
      if (h.referer) h.referer = String(h.referer).replace(/^https:\/\/127\.0\.0\.1:\d+/, `http://${target}`);
      const req = http.request({ host: '127.0.0.1', port: side.port, method: headers[':method'], path: headers[':path'], headers: h }, (res) => {
        const out = { ':status': res.statusCode };
        for (const [k, v] of Object.entries(res.headers)) if (!['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection'].includes(k)) out[k] = v;
        try { stream.respond(out); res.pipe(stream); } catch { res.resume(); }
      });
      req.on('error', () => { try { stream.respond({ ':status': 502 }); stream.end(); } catch {} });
      stream.on('close', () => req.destroy());
      stream.on('error', () => req.destroy());
      stream.pipe(req);
    });
    const onListenErr = (err) => reject(new Error(`HTTP/2 relay port ${side.port + 10}: ${err.code || err.message}`));
    srv.once('error', onListenErr);
    srv.on('sessionError', () => {});
    srv.listen(side.port + 10, '127.0.0.1', () => {
      srv.off('error', onListenErr);
      srv.on('error', () => {});
      resolve(srv);
    });
  });
}

const keep = keeper();
const relays = [];
const results = new Map(o.sides.map((s) => [s.label, []]));
let browser = null;
try {
  let cert = null;
  if (o.h2) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-cert-'));
    keep.dirs.add(d);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-keyout', path.join(d, 'key.pem'), '-out', path.join(d, 'cert.pem')], { stdio: 'ignore' });
    cert = { key: fs.readFileSync(path.join(d, 'key.pem')), cert: fs.readFileSync(path.join(d, 'cert.pem')) };
  }
  for (const side of o.sides) {
    side.world = fs.mkdtempSync(path.join(os.tmpdir(), `lp-${side.label}-`));
    keep.dirs.add(side.world);
    side.pid = (await startServer({ root: side.root, world: side.world, port: side.port, keep })).pid;
    if (o.h2) relays.push(await relay(side, cert));
  }
  browser = await launchBrowser({ group: process.platform !== 'win32' });
  if (!browser) {
    console.error('no Chrome / Edge / Chromium found (set CHROME_PATH)');
    process.exitCode = 4;
  } else {
    keep.track(browser.pid, 'browser', process.platform !== 'win32');
    let pageErrors = 0;
    const probe = `(() => { const n = performance.getEntriesByType('navigation')[0]; if (!n || !n.domContentLoadedEventEnd || !document.getElementById('btn-send')) return null; const fcp = performance.getEntriesByName('first-contentful-paint')[0]; const js = performance.getEntriesByType('resource').filter((e) => /\\.m?js(\\?|$)/.test(e.name)); return { dcl: Math.round(n.domContentLoadedEventEnd), fcp: fcp ? Math.round(fcp.startTime) : NaN, jsEnd: Math.round(Math.max(0, ...js.map((e) => e.responseEnd))), jsCount: js.length, jsKB: Math.round(js.reduce((s, e) => s + (e.transferSize || 0), 0) / 1024), proto: js[0] ? js[0].nextHopProtocol : '' }; })()`;
    const load = async (side) => {
      const p = await browser.page({ width: 1440, height: 900 });
      if (!o.cache) await p.send('Network.setCacheDisabled', { cacheDisabled: true });
      if (o.lat || o.down) await p.send('Network.emulateNetworkConditions', { offline: false, latency: o.lat, downloadThroughput: o.down ? (o.down * 1e6) / 8 : -1, uploadThroughput: o.up ? (o.up * 1e6) / 8 : -1 });
      if (o.h2) await p.send('Security.setIgnoreCertificateErrors', { ignore: true });
      await p.go(o.h2 ? `https://127.0.0.1:${side.port + 10}/` : `http://127.0.0.1:${side.port}/`);
      let r = null;
      for (let k = 0; k < 300 && !r; k++) { await sleep(100); r = await p.eval(probe).catch(() => null); }
      for (const e of p.errors) { pageErrors++; console.log(`page error (${side.label}): ${e}`); }
      await p.send('Page.close').catch(() => {});
      p.close();
      return r || { dcl: NaN, fcp: NaN, jsEnd: NaN, jsCount: 0, jsKB: 0 };
    };
    if (o.cache) for (const side of o.sides) await load(side);
    for (let i = 0; i < o.rounds; i++) for (const side of o.sides.map((_, k) => o.sides[(k + i) % o.sides.length])) results.get(side.label).push(await load(side));
    console.log(`throttle: ${o.lat || o.down ? `${o.lat} ms one way, ${o.down} / ${o.up} Mbit/s` : 'none'} · cache: ${o.cache ? 'kept' : 'off'} · ${o.h2 ? 'HTTPS + HTTP/2' : 'HTTP/1.1'} · ${o.rounds} rounds`);
    let allBad = false;
    for (const side of o.sides) {
      const rs = results.get(side.label);
      const m = (k) => median(rs.map((x) => x[k]));
      if (!Number.isFinite(m('dcl'))) allBad = true;
      console.log(`${side.label.padEnd(10)} DOMContentLoaded ${String(m('dcl')).padStart(5)} ms (${rs.map((x) => x.dcl).join(', ')}) · FCP ${m('fcp')} ms · last .js ${m('jsEnd')} ms · ${m('jsCount')} .js · ${m('jsKB')} KB · ${(rs.find((x) => x.proto) || {}).proto || '?'}`);
    }
    if (pageErrors || allBad) process.exitCode = 1;
  }
} finally {
  if (browser) { await browser.close().catch(() => {}); keep.stop(browser.pid); }
  for (const r of relays) r.close();
  for (const side of o.sides) if (side.pid) await keep.stopAndWait(side.pid);
  for (const d of [...keep.dirs]) await keep.removeDir(d).catch(() => {});
}
