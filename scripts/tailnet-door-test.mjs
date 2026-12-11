// Unit + API integration tests for server/security.js, server/tailnet-door.js, and /api/tailnet.
// Never invokes real `tailscale`; uses stubbed runners and isolated test servers on non-3939 ports.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RequestGuard, isLocalRequest, isLoopbackBindHost, lanStartupWarnings } from '../server/security.js';
import { SignIn } from '../server/signin.js';
import { TailnetDoor } from '../server/tailnet-door.js';
import { keeper, startServer } from './lib/testserver.mjs';
import { fetchPass, passHeaders } from './lib/page-pass.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_BASE = os.tmpdir();

let passed = 0;
let failed = 0;
function check(ok, label) {
  if (ok) {
    passed++;
    console.log(`ok   ${label}`);
  } else {
    failed++;
    console.error(`FAIL ${label}`);
  }
}

function reqJson({ host = '127.0.0.1', port, method = 'GET', reqPath = '/', body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const raw = body !== undefined ? JSON.stringify(body) : null;
    const hdr = {
      Host: headers.Host || headers.host || `${host}:${port}`,
      ...(raw !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) } : {}),
      ...headers,
    };
    const r = http.request({ host, port, method, path: reqPath, headers: hdr }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', reject);
    r.setTimeout(8000, () => r.destroy(new Error('timeout')));
    if (raw !== null) r.write(raw);
    r.end();
  });
}

function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, host, () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

// ── 1. Unit tests: RequestGuard & isLocalRequest ──────────────────────────
{
  const mkReq = (remote, headers = {}, method = 'GET') => ({ socket: { remoteAddress: remote }, headers, method });

  check(isLocalRequest(mkReq('127.0.0.1', { host: '127.0.0.1:3939' })) === true, 'isLocalRequest allows 127.0.0.1');
  check(isLocalRequest(mkReq('::1', { host: '[::1]:3939' })) === true, 'isLocalRequest allows ::1');
  check(isLocalRequest(mkReq('::ffff:127.0.0.1', { host: 'localhost:3939' })) === true, 'isLocalRequest allows ::ffff:127.0.0.1 localhost');
  check(isLocalRequest(mkReq('127.0.0.1', { host: '127.0.0.1:3939', 'tailscale-user-login': 'me@example.com' })) === false, 'isLocalRequest rejects Tailscale-User-Login');
  check(isLocalRequest(mkReq('127.0.0.1', { host: '127.0.0.1:3939', 'tailscale-headers-info': 'https://tailscale.com/s/serve-headers' })) === false, 'isLocalRequest rejects Tailscale-Headers-Info');
  check(isLocalRequest(mkReq('127.0.0.1', { host: '127.0.0.1:3939', 'x-forwarded-for': '100.64.0.9' })) === false, 'isLocalRequest rejects X-Forwarded-For tailnet');
  check(isLocalRequest(mkReq('127.0.0.1', { host: '127.0.0.1:3939', 'x-forwarded-for': '127.0.0.1' })) === false, 'isLocalRequest rejects any X-Forwarded-For');
  check(isLocalRequest(mkReq('127.0.0.1', { host: 'box.tail1234.ts.net' })) === false, 'isLocalRequest rejects .ts.net Host');
  check(isLocalRequest(mkReq('100.64.0.5', { host: '100.64.0.1:3939' })) === false, 'isLocalRequest rejects Tailnet IP remote');
  check(isLocalRequest(mkReq('192.168.1.5', { host: '192.168.1.2:3939' })) === false, 'isLocalRequest rejects LAN IP remote');

  const g = new RequestGuard({ port: 3946, extraHosts: ['static.example.test:3946'] });
  const ref = g.allowedHosts;
  check(g.check(mkReq('127.0.0.1', { host: '127.0.0.1:3946' })) === null, 'RequestGuard allows loopback static host');
  check(g.check(mkReq('127.0.0.1', { host: 'static.example.test:3946' })) === null, 'RequestGuard allows CRUNCH_ALLOWED_HOSTS static host');
  check(g.check(mkReq('127.0.0.1', { host: 'box.tail1234.ts.net' }))?.[0] === 421, 'RequestGuard blocks unknown host before dynamic add');

  g.setDynamic(['box.tail1234.ts.net', 'box.tail1234.ts.net:443']);
  check(ref === g.allowedHosts && ref.has('box.tail1234.ts.net'), 'RequestGuard mutates allowedHosts Set in-place');
  check(g.check(mkReq('127.0.0.1', { host: 'box.tail1234.ts.net' })) === null, 'RequestGuard allows dynamic host for GET');
  check(g.check(mkReq('127.0.0.1', { host: 'box.tail1234.ts.net', origin: 'https://box.tail1234.ts.net', 'content-type': 'application/json' }, 'POST')) === null, 'RequestGuard allows dynamic origin for POST JSON');
  check(g.check(mkReq('127.0.0.1', { host: 'box.tail1234.ts.net', origin: 'https://evil.example', 'content-type': 'application/json' }, 'POST'))?.[0] === 403, 'RequestGuard rejects cross-origin POST');

  g.clearDynamic();
  check(g.check(mkReq('127.0.0.1', { host: 'box.tail1234.ts.net' }))?.[0] === 421, 'RequestGuard revokes dynamic host after clearDynamic');
  check(g.check(mkReq('127.0.0.1', { host: 'static.example.test:3946' })) === null, 'RequestGuard preserves static host after clearDynamic');

  // 1b. RequestGuard host normalization & security rejection cases
  const gn = new RequestGuard({
    port: 3946,
    extraHosts: [
      '192.168.1.10',
      '  MY-PC.LOCAL  ',
      '[fe80::1]',
      '192.168.1.20:8080',
      '[fd00::1]:8080',
      'http://192.168.1.30:3946/',
      'https://crunch.example.com/',
      'http://192.168.1.31/',
      'http://192.168.1.32:8080/',
      'http://[fd00::2]:3946/',
      '',
      '   ',
      // Invalid / unsafe entries that MUST be ignored:
      '*',
      '192.168.1.0/24',
      '*.example.com',
      '192.168.1.*',
      'http://*.example.com/',
      'user@192.168.1.40',
      'http://user:pass@192.168.1.41:3946/',
      'https://user@bad.example.com/', // secret-scan: allow
      '192.168.1.42/admin',
      '192.168.1.43/',
      'http://192.168.1.44:3946/admin',
      'http://192.168.1.45:3946//',
      'http://192.168.1.46:3946/.',
      'http://192.168.1.47:3946/?a=1',
      'http://192.168.1.48:3946/#frag',
      'ftp://192.168.1.49:3946/',
      'javascript:alert(1)',
      '192.168.1.50 192.168.1.51',
      '192.168.1.52\r\nX-Inject: 1',
      '192.168.1.53:0',
      '192.168.1.54:99999',
      '192.168.1.55:abc',
      '192.168.1.56:',
      'fe80::2',
      'bad$host.local',
      'http://evil.test\\@good.test/',
    ],
  });

  // Port-omitted hosts register both bare host and :<port>
  check(gn.check(mkReq('192.168.1.99', { host: '192.168.1.10' })) === null, 'RequestGuard allows port-omitted IPv4 bare host');
  check(gn.check(mkReq('192.168.1.99', { host: '192.168.1.10:3946' })) === null, 'RequestGuard appends listening port to port-omitted IPv4');
  check(
    gn.check(mkReq('192.168.1.99', { host: '192.168.1.10:3946', origin: 'http://192.168.1.10:3946', 'content-type': 'application/json' }, 'POST')) === null,
    'RequestGuard allows same-origin POST on port-completed host',
  );
  check(gn.check(mkReq('192.168.1.99', { host: 'my-pc.local' })) === null && gn.check(mkReq('192.168.1.99', { host: 'my-pc.local:3946' })) === null, 'RequestGuard normalizes case/padding and completes port for hostname');
  check(gn.check(mkReq('fe80::9', { host: '[fe80::1]' })) === null && gn.check(mkReq('fe80::9', { host: '[fe80::1]:3946' })) === null, 'RequestGuard completes port for port-omitted IPv6 literal');

  // Explicit ports are preserved strictly without adding :<port>
  check(gn.check(mkReq('192.168.1.99', { host: '192.168.1.20:8080' })) === null, 'RequestGuard allows explicit port on IPv4');
  check(gn.check(mkReq('192.168.1.99', { host: '192.168.1.20:3946' }))?.[0] === 421, 'RequestGuard does NOT add listening port when IPv4 port is explicit');
  check(gn.check(mkReq('192.168.1.99', { host: '192.168.1.20' }))?.[0] === 421, 'RequestGuard does NOT add bare host when IPv4 port is explicit');
  check(gn.check(mkReq('fd00::9', { host: '[fd00::1]:8080' })) === null, 'RequestGuard allows explicit port on IPv6 literal');
  check(gn.check(mkReq('fd00::9', { host: '[fd00::1]:3946' }))?.[0] === 421 && gn.check(mkReq('fd00::9', { host: '[fd00::1]' }))?.[0] === 421, 'RequestGuard does NOT add listening port when IPv6 port is explicit');

  // Scheme + trailing slash stripping
  check(gn.check(mkReq('192.168.1.99', { host: '192.168.1.30:3946' })) === null, 'RequestGuard strips http:// and trailing slash with explicit port');
  check(gn.check(mkReq('192.168.1.99', { host: 'crunch.example.com' })) === null, 'RequestGuard strips https:// and trailing slash');
  check(gn.check(mkReq('192.168.1.99', { host: '192.168.1.31' })) === null && gn.check(mkReq('192.168.1.99', { host: '192.168.1.31:3946' })) === null, 'RequestGuard completes port for http:// URL without port');
  check(gn.check(mkReq('192.168.1.99', { host: '192.168.1.32:8080' })) === null && gn.check(mkReq('192.168.1.99', { host: '192.168.1.32:3946' }))?.[0] === 421, 'RequestGuard keeps explicit port from http:// URL without adding listening port');
  check(gn.check(mkReq('fd00::9', { host: '[fd00::2]:3946' })) === null, 'RequestGuard strips http:// and trailing slash for IPv6 URL');

  // Unsafe / malformed entries were rejected and unknown hosts still return 421 with exact message
  const expectedBad = [
    '*',
    'sub.example.com',
    '192.168.1.99',
    '192.168.1.40',
    '192.168.1.41:3946',
    'bad.example.com',
    '192.168.1.42',
    '192.168.1.43',
    '192.168.1.44:3946',
    '192.168.1.45:3946',
    '192.168.1.46:3946',
    '192.168.1.47:3946',
    '192.168.1.48:3946',
    '192.168.1.49:3946',
    '192.168.1.50',
    '192.168.1.52',
    '192.168.1.53:0',
    '192.168.1.54:99999',
    '192.168.1.55:abc',
    '192.168.1.56',
    'fe80::2',
    'bad$host.local',
    'evil.test',
  ];
  const badLeaked = expectedBad.filter((h) => gn.allowedHosts.has(h) || gn.check(mkReq('192.168.1.99', { host: h })) === null);
  check(badLeaked.length === 0, `RequestGuard rejects wildcards, credentials, paths, whitespace, control chars, bad ports/schemes (${badLeaked.join(', ') || 'all blocked'})`);
  const deny421 = gn.check(mkReq('192.168.1.99', { host: 'unknown.example:3946' }));
  check(
    deny421 &&
      deny421[0] === 421 &&
      deny421[1] === 'unexpected Host "unknown.example:3946" (set CRUNCH_ALLOWED_HOSTS=unknown.example:3946 — use the server\'s own address opened in the browser, not the client IP)',
    'RequestGuard returns clear 421 message with copyable CRUNCH_ALLOWED_HOSTS=<host> and server-not-client hint',
  );
  const deny421Empty = gn.check(mkReq('192.168.1.99', {}));
  check(
    deny421Empty &&
      deny421Empty[0] === 421 &&
      deny421Empty[1].includes('unexpected Host ""') &&
      deny421Empty[1].includes('CRUNCH_ALLOWED_HOSTS=<server-ip-or-host>'),
    'RequestGuard 421 message handles missing Host header cleanly',
  );

  // invalidHosts records non-empty rejected entries and skips empty/whitespace entries
  check(
    Array.isArray(gn.invalidHosts) &&
      gn.invalidHosts.includes('*') &&
      gn.invalidHosts.includes('192.168.1.0/24') &&
      gn.invalidHosts.includes('bad$host.local') &&
      !gn.invalidHosts.includes('') &&
      !gn.invalidHosts.includes('   ') &&
      !gn.invalidHosts.includes('192.168.1.10'),
    `RequestGuard records invalid extraHosts entries (${gn.invalidHosts.length} invalid recorded)`,
  );

  // isLoopbackBindHost + lanStartupWarnings
  check(
    isLoopbackBindHost('127.0.0.1') === true &&
      isLoopbackBindHost('localhost') === true &&
      isLoopbackBindHost('::1') === true &&
      isLoopbackBindHost('0.0.0.0') === false &&
      isLoopbackBindHost('192.168.1.10') === false,
    'isLoopbackBindHost distinguishes loopback bind addresses from LAN bind addresses',
  );
  const wAll = lanStartupWarnings({
    host: '127.0.0.1',
    port: 3946,
    allowedHostsEnv: '192.168.1.10,*,192.168.1.0/24,http://alice:supersecret@192.168.1.9/',
    invalidHosts: ['*', '192.168.1.0/24', 'http://alice:supersecret@192.168.1.9/'],
    env: { CRUNCH_ALLOED_HOSTS: '192.168.1.10', CRUNCH_ALLOWED_HOSTS: '192.168.1.10', CRUNCH_HOST: '0.0.0.0', CRUNCH_PORT: '3946' },
  });
  check(
    wAll.length === 3 &&
      wAll.some((w) => w.includes('ignored invalid entry') && w.includes('*') && w.includes('192.168.1.0/24') && !w.includes('supersecret') && w.includes('<redacted>@')) &&
      wAll.some((w) => w.includes('HOST=0.0.0.0') && w.includes('CRUNCH_HOST=0.0.0.0')) &&
      wAll.some((w) => w.includes('CRUNCH_ALLOED_HOSTS') && w.includes('CRUNCH_ALLOWED_HOSTS')),
    'lanStartupWarnings reports invalid entries (redacting credentials), loopback HOST mismatch, and env var typos',
  );
  const wClean = lanStartupWarnings({
    host: '0.0.0.0',
    port: 3946,
    allowedHostsEnv: '192.168.1.10:3946',
    invalidHosts: [],
    env: { CRUNCH_ALLOWED_HOSTS: '192.168.1.10:3946', CRUNCH_HOST: '0.0.0.0', CRUNCH_PORT: '3946', CRUNCH_DATA_DIR: '/tmp/x' },
  });
  check(wClean.length === 0, 'lanStartupWarnings emits no warnings for clean LAN config');

  // setDynamic also normalizes URLs and rejects unsafe inputs
  gn.setDynamic(['https://dyn.tail1234.ts.net/', '*', 'http://user:pass@evil.example/', 'http://evil.example/path', 'dyn.bad$host']);
  check(gn.allowedHosts.has('dyn.tail1234.ts.net') && !gn.allowedHosts.has('dyn.tail1234.ts.net:3946') && !gn.allowedHosts.has('*') && !gn.allowedHosts.has('evil.example') && !gn.allowedHosts.has('dyn.bad$host'), 'setDynamic normalizes valid URLs and rejects unsafe entries without adding listening port');
  gn.clearDynamic();

  // SignIn.lanUrls picks up port-completed and URL-normalized LAN entries as QR-eligible
  const si = new SignIn({ dataDir: path.join(TMP_BASE, 'crunch-lanurls-unused') });
  const lan = si.lanUrls({ port: 3946, allowedHosts: gn.allowedHosts, host: '0.0.0.0' });
  const lanMap = new Map(lan.urls.map((u) => [u.url, u.allowed]));
  check(
    lan.open === true &&
      lanMap.get('http://192.168.1.10:3946') === true &&
      lanMap.get('http://my-pc.local:3946') === true &&
      lanMap.get('http://[fe80::1]:3946') === true &&
      lanMap.get('http://192.168.1.30:3946') === true &&
      lanMap.get('http://192.168.1.31:3946') === true &&
      !lanMap.has('http://192.168.1.41:3946') &&
      !lanMap.has('http://192.168.1.44:3946'),
    'SignIn.lanUrls includes normalized & port-completed hosts as QR-allowed and excludes rejected hosts',
  );
}

// ── 2. Unit tests: TailnetDoor ────────────────────────────────────────────
{
  const mkCli = ({ status, initialProxy = '', failServe = false } = {}) => {
    let proxy = initialProxy;
    const calls = [];
    const syncCalls = [];
    const dns = status && status.Self ? String(status.Self.DNSName || '').replace(/\.$/, '') : 'box.tail1234.ts.net';
    const run = async (args) => {
      calls.push(args.join(' '));
      if (status === 'ENOENT') return { error: 'spawn tailscale ENOENT', code: 'ENOENT' };
      if (args[0] === 'status') return { out: JSON.stringify(status) };
      if (args[0] === 'serve' && args[1] === 'status') {
        return { out: JSON.stringify({ Web: proxy ? { [`${dns}:443`]: { Handlers: { '/': { Proxy: proxy } } } } : {} }) };
      }
      if (args[0] === 'serve' && args[1] === '--bg') {
        if (failServe) return { error: 'serve failed in test' };
        proxy = `http://127.0.0.1:${args[2]}`;
        return { out: '' };
      }
      if (args[0] === 'serve' && args.includes('off')) {
        proxy = '';
        return { out: '' };
      }
      return { out: '' };
    };
    const runSync = (args) => {
      syncCalls.push(args.join(' '));
      if (args[0] === 'serve' && args.includes('off')) proxy = '';
      return true;
    };
    return { run, runSync, calls, syncCalls, getProxy: () => proxy };
  };

  // 2a. HTTPS mode open/close + dynamic hosts + QR SVG
  const g1 = new RequestGuard({ port: 3946 });
  const c1 = mkCli({ status: { BackendState: 'Running', Self: { DNSName: 'box.tail1234.ts.net.', TailscaleIPs: ['100.64.0.11'] }, CertDomains: ['box.tail1234.ts.net'] } });
  const d1 = new TailnetDoor({ port: 3946, host: '127.0.0.1', hostGuard: g1, run: c1.run, runSync: c1.runSync, log: () => {} });

  const st0 = await d1.status();
  check(st0.open === false && st0.tailscale.found === true && st0.tailscale.running === true && st0.tailscale.https === true, 'HTTPS status starts closed');

  const on1 = await d1.enable();
  check(
    on1.ok === true &&
      on1.open === true &&
      on1.mode === 'https' &&
      on1.url === 'https://box.tail1234.ts.net/' &&
      on1.dns === 'box.tail1234.ts.net' &&
      on1.ip === '100.64.0.11' &&
      on1.external === false &&
      on1.httpsHint === false &&
      /^<svg\b[^>]*>.*<path\b.*<\/svg>$/.test(on1.qrSvg) &&
      c1.calls.includes('serve --bg 3946') &&
      g1.allowedHosts.has('box.tail1234.ts.net') &&
      g1.allowedHosts.has('box.tail1234.ts.net:443'),
    'HTTPS enable opens serve --bg, allows dynamic hosts, returns QR SVG',
  );

  const off1 = await d1.disable();
  check(
    off1.ok === true &&
      off1.open === false &&
      c1.calls.includes('serve --https=443 off') &&
      !g1.allowedHosts.has('box.tail1234.ts.net') &&
      !g1.allowedHosts.has('box.tail1234.ts.net:443'),
    'HTTPS disable runs serve --https=443 off and revokes dynamic hosts',
  );

  // 2b. :443 conflict refusal
  const g2 = new RequestGuard({ port: 3946 });
  const c2 = mkCli({
    status: { BackendState: 'Running', Self: { DNSName: 'box.tail1234.ts.net.', TailscaleIPs: ['100.64.0.11'] }, CertDomains: ['box.tail1234.ts.net'] },
    initialProxy: 'http://127.0.0.1:9999',
  });
  const d2 = new TailnetDoor({ port: 3946, host: '127.0.0.1', hostGuard: g2, run: c2.run, runSync: c2.runSync, log: () => {} });
  const r2 = await d2.enable();
  check(
    r2.ok === false &&
      r2.open === false &&
      r2.errorCode === 'serveConflict' &&
      r2.conflictProxy === 'http://127.0.0.1:9999' &&
      !c2.calls.some((x) => x.startsWith('serve --bg')) &&
      !c2.calls.some((x) => x.includes('off')) &&
      c2.getProxy() === 'http://127.0.0.1:9999',
    ':443 conflict refuses with serveConflict and leaves existing proxy untouched',
  );

  // 2c. External npm run tailnet detection (must NOT remove serve entry on disable/close)
  const g3 = new RequestGuard({ port: 3946 });
  const c3 = mkCli({
    status: { BackendState: 'Running', Self: { DNSName: 'box.tail1234.ts.net.', TailscaleIPs: ['100.64.0.11'] }, CertDomains: ['box.tail1234.ts.net'] },
    initialProxy: 'http://127.0.0.1:3946',
  });
  const d3 = new TailnetDoor({ port: 3946, host: '127.0.0.1', hostGuard: g3, run: c3.run, runSync: c3.runSync, log: () => {} });
  const st3 = await d3.status();
  check(st3.open === true && st3.mode === 'https' && st3.external === true && st3.url === 'https://box.tail1234.ts.net/' && /^<svg\b/.test(st3.qrSvg), 'detects external tailscale serve pointing to our port');
  await d3.disable();
  await d3.close();
  d3.closeNow();
  check(!c3.calls.some((x) => x.includes('off')) && c3.syncCalls.length === 0 && c3.getProxy() === 'http://127.0.0.1:3946', 'never removes external tailscale serve entry on disable/close/closeNow');

  // 2d. Tailnet-IP HTTP fallback secondary listener + shared handler/upgrade + cleanup
  const ipPort = await findFreePort('127.0.0.2');
  const g4 = new RequestGuard({ port: ipPort });
  const c4 = mkCli({
    status: { BackendState: 'Running', Self: { DNSName: 'box.tail1234.ts.net.', TailscaleIPs: ['127.0.0.2'] }, CertDomains: [] },
  });
  let upgradeAttached = false;
  const d4 = new TailnetDoor({
    port: ipPort,
    host: '127.0.0.1',
    hostGuard: g4,
    run: c4.run,
    runSync: c4.runSync,
    requestHandler: (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, host: req.headers.host }));
    },
    upgradeHandler: () => {
      upgradeAttached = true;
    },
    log: () => {},
  });
  const on4 = await d4.enable();
  const hit4 = await reqJson({ host: '127.0.0.2', port: ipPort, reqPath: '/ping' });
  const hasUpgrade = !!(d4.ipServer && d4.ipServer.listenerCount('upgrade') === 1);
  check(
    on4.ok === true &&
      on4.open === true &&
      on4.mode === 'ip' &&
      on4.httpsHint === true &&
      on4.url === `http://127.0.0.2:${ipPort}/` &&
      /^<svg\b/.test(on4.qrSvg) &&
      !c4.calls.some((x) => x.startsWith('serve --bg')) &&
      g4.allowedHosts.has(`127.0.0.2:${ipPort}`) &&
      hit4.status === 200 &&
      hit4.json &&
      hit4.json.ok === true &&
      hasUpgrade &&
      !upgradeAttached,
    'Tailnet-IP fallback opens secondary listener, shares handler/upgrade, allows host, returns QR + httpsHint',
  );
  await d4.disable();
  let closedErr = false;
  try {
    await reqJson({ host: '127.0.0.2', port: ipPort, reqPath: '/ping' });
  } catch {
    closedErr = true;
  }
  check(closedErr && !g4.allowedHosts.has(`127.0.0.2:${ipPort}`), 'Tailnet-IP fallback disable closes secondary listener and revokes dynamic host');

  // 2e. Reuse main server without EADDRINUSE when main server already listens on 0.0.0.0 or ip4
  let createdServer = false;
  const g5 = new RequestGuard({ port: 3946 });
  const d5 = new TailnetDoor({
    port: 3946,
    host: '0.0.0.0',
    hostGuard: g5,
    run: c4.run,
    createServer: () => {
      createdServer = true;
      return http.createServer();
    },
    log: () => {},
  });
  const on5 = await d5.enable();
  check(on5.ok === true && on5.open === true && on5.mode === 'ip' && !createdServer && g5.allowedHosts.has('127.0.0.2:3946'), 'reuses main server cleanly when already bound to 0.0.0.0 (no EADDRINUSE)');
  await d5.disable();
  check(!g5.allowedHosts.has('127.0.0.2:3946'), 'reused IP mode revokes dynamic host on disable');

  // 2f. Restart keepServe vs normal close vs closeNow
  const g6 = new RequestGuard({ port: 3946 });
  const c6 = mkCli({ status: { BackendState: 'Running', Self: { DNSName: 'box.tail1234.ts.net.', TailscaleIPs: ['100.64.0.11'] }, CertDomains: ['box.tail1234.ts.net'] } });
  const d6 = new TailnetDoor({ port: 3946, host: '127.0.0.1', hostGuard: g6, run: c6.run, runSync: c6.runSync, log: () => {} });
  await d6.enable();
  const beforeRestart = c6.calls.length;
  await d6.close({ keepServe: true });
  check(!c6.calls.slice(beforeRestart).some((x) => x.includes('off')) && c6.getProxy() === 'http://127.0.0.1:3946' && !g6.allowedHosts.has('box.tail1234.ts.net'), 'close({ keepServe: true }) preserves tailscale serve across self-restart');

  await d6.enable();
  await d6.close({ keepServe: false });
  check(c6.calls[c6.calls.length - 1] === 'serve --https=443 off' && c6.getProxy() === '', 'close({ keepServe: false }) removes our tailscale serve entry');

  await d6.enable();
  d6.closeNow();
  check(c6.syncCalls[c6.syncCalls.length - 1] === 'serve --https=443 off' && c6.getProxy() === '', 'closeNow() synchronously removes our tailscale serve entry');

  // 2g. Missing / stopped / disabled
  const cMiss = mkCli({ status: 'ENOENT' });
  const dMiss = new TailnetDoor({ port: 3946, host: '127.0.0.1', run: cMiss.run, log: () => {} });
  const rMiss = await dMiss.enable();
  check(rMiss.ok === false && rMiss.errorCode === 'notFound' && rMiss.tailscale.found === false, 'missing Tailscale returns notFound');

  const cStop = mkCli({ status: { BackendState: 'Stopped', Self: null } });
  const dStop = new TailnetDoor({ port: 3946, host: '127.0.0.1', run: cStop.run, log: () => {} });
  const rStop = await dStop.enable();
  check(rStop.ok === false && rStop.errorCode === 'notRunning' && rStop.tailscale.found === true && rStop.tailscale.running === false, 'stopped Tailscale returns notRunning');

  let calledDisabled = false;
  const dDis = new TailnetDoor({
    port: 3946,
    host: '127.0.0.1',
    disabled: true,
    run: async () => {
      calledDisabled = true;
      return { out: '{}' };
    },
    log: () => {},
  });
  const rDis = await dDis.status();
  check(!calledDisabled && rDis.open === false && rDis.tailscale.found === false, 'disabled mode never invokes tailscale CLI');
}

// ── 3. API integration tests against isolated real servers ────────────────
const keep = keeper({ log: null });
const workBase = fs.mkdtempSync(path.join(TMP_BASE, 'tailnet-door-test-'));
keep.dirs.add(workBase);

try {
  // 3a. HTTPS stub mode on isolated port
  const portA = await findFreePort('127.0.0.1');
  const worldA = path.join(workBase, 'https');
  const srvA = await startServer({
    root: ROOT,
    world: worldA,
    port: portA,
    keep,
    env: {
      CRUNCH_SUPERVISOR: '',
      CRUNCH_SUPERVISOR_PID: '',
      CRUNCH_TEST_HOOKS: '1',
      CRUNCH_TEST_TAILNET_STUB: 'https',
      CRUNCH_TAILNET_USERS: 'owner@example.com',
      CRUNCH_TEST_HARNESSES: 'off',
      CRUNCH_KERNEL_FETCH: 'off',
      CRUNCH_UPDATE_CHECK: 'off',
    },
  });
  const passA = await fetchPass(portA);

  const cfgLocal = await reqJson({ port: portA, reqPath: '/api/config' });
  check(cfgLocal.status === 200 && cfgLocal.json && cfgLocal.json.local === true, 'API: GET /api/config reports local: true on PC loopback');

  const stInit = await reqJson({ port: portA, reqPath: '/api/tailnet' });
  check(stInit.status === 200 && stInit.json && stInit.json.open === false && stInit.json.tailscale.https === true, 'API: GET /api/tailnet reports closed initial state');

  // Before enable, dynamic host is rejected (421)
  const preHost = await reqJson({ port: portA, reqPath: '/api/health', headers: { Host: 'crunch-pc.tail1234.ts.net' } });
  check(preHost.status === 421, `API: tailnet host rejected with 421 before enable (got ${preHost.status})`);

  // POST without page pass is rejected (403)
  const noPass = await reqJson({ port: portA, method: 'POST', reqPath: '/api/tailnet', body: { enabled: true }, headers: { Origin: `http://127.0.0.1:${portA}` } });
  check(noPass.status === 403, `API: POST /api/tailnet requires page pass (got ${noPass.status})`);

  // Enable via POST /api/tailnet
  const enA = await reqJson({
    port: portA,
    method: 'POST',
    reqPath: '/api/tailnet',
    body: { enabled: true },
    headers: { Origin: `http://127.0.0.1:${portA}`, ...passHeaders(passA) },
  });
  check(
    enA.status === 200 &&
      enA.json &&
      enA.json.open === true &&
      enA.json.mode === 'https' &&
      enA.json.url === 'https://crunch-pc.tail1234.ts.net/' &&
      /^<svg\b/.test(enA.json.qrSvg),
    `API: POST /api/tailnet { enabled: true } opens HTTPS mode with QR SVG (got ${enA.status})`,
  );

  // Tailnet owner can access /api/sessions and /api/config (with local: false), but gets 403 on /api/tailnet
  const tsOwnerHdrs = {
    Host: 'crunch-pc.tail1234.ts.net',
    'Tailscale-User-Login': 'owner@example.com',
    'Tailscale-Headers-Info': 'https://tailscale.com/s/serve-headers',
    'X-Forwarded-For': '100.64.0.99',
  };
  const ownerSessions = await reqJson({ port: portA, reqPath: '/api/sessions', headers: tsOwnerHdrs });
  const ownerConfig = await reqJson({ port: portA, reqPath: '/api/config', headers: tsOwnerHdrs });
  const ownerGetTn = await reqJson({ port: portA, reqPath: '/api/tailnet', headers: tsOwnerHdrs });
  const ownerPostTn = await reqJson({
    port: portA,
    method: 'POST',
    reqPath: '/api/tailnet',
    body: { enabled: false },
    headers: { ...tsOwnerHdrs, Origin: 'https://crunch-pc.tail1234.ts.net', ...passHeaders(passA) },
  });
  const strangerSessions = await reqJson({
    port: portA,
    reqPath: '/api/sessions',
    headers: { ...tsOwnerHdrs, 'Tailscale-User-Login': 'other@example.com' },
  });
  check(ownerSessions.status === 200, `API: dynamic allowed host lets Tailnet owner access /api/sessions (got ${ownerSessions.status})`);
  check(ownerConfig.status === 200 && ownerConfig.json && ownerConfig.json.local === false, 'API: GET /api/config reports local: false for Tailnet client');
  check(ownerGetTn.status === 403, `API: GET /api/tailnet returns 403 for Tailnet client (got ${ownerGetTn.status})`);
  check(ownerPostTn.status === 403, `API: POST /api/tailnet returns 403 for Tailnet client (got ${ownerPostTn.status})`);
  check(strangerSessions.status === 403, `API: TailnetGate still blocks another Tailscale user (got ${strangerSessions.status})`);

  // Disable via POST /api/tailnet revokes dynamic host
  const disA = await reqJson({
    port: portA,
    method: 'POST',
    reqPath: '/api/tailnet',
    body: { enabled: false },
    headers: { Origin: `http://127.0.0.1:${portA}`, ...passHeaders(passA) },
  });
  const postHost = await reqJson({ port: portA, reqPath: '/api/health', headers: { Host: 'crunch-pc.tail1234.ts.net' } });
  check(disA.status === 200 && disA.json && disA.json.open === false && postHost.status === 421, `API: POST /api/tailnet { enabled: false } closes door and revokes host (got ${disA.status}, host ${postHost.status})`);
  await keep.stopAndWait(srvA.pid);

  // 3b. Conflict stub mode returns 409 with structured error
  const portB = await findFreePort('127.0.0.1');
  const worldB = path.join(workBase, 'conflict');
  const srvB = await startServer({
    root: ROOT,
    world: worldB,
    port: portB,
    keep,
    env: {
      CRUNCH_SUPERVISOR: '',
      CRUNCH_SUPERVISOR_PID: '',
      CRUNCH_TEST_HOOKS: '1',
      CRUNCH_TEST_TAILNET_STUB: 'conflict',
      CRUNCH_TEST_HARNESSES: 'off',
      CRUNCH_KERNEL_FETCH: 'off',
      CRUNCH_UPDATE_CHECK: 'off',
    },
  });
  const passB = await fetchPass(portB);
  const confB = await reqJson({
    port: portB,
    method: 'POST',
    reqPath: '/api/tailnet',
    body: { enabled: true },
    headers: { Origin: `http://127.0.0.1:${portB}`, ...passHeaders(passB) },
  });
  check(
    confB.status === 409 && confB.json && confB.json.errorCode === 'serveConflict' && confB.json.conflictProxy === 'http://127.0.0.1:8080',
    `API: :443 conflict returns 409 with serveConflict and proxy name (got ${confB.status})`,
  );
  await keep.stopAndWait(srvB.pid);

  // 3c. IP fallback stub mode opens secondary listener on 127.0.0.2:<PORT>
  const portC = await findFreePort('127.0.0.2');
  const worldC = path.join(workBase, 'ip');
  const srvC = await startServer({
    root: ROOT,
    world: worldC,
    port: portC,
    keep,
    env: {
      CRUNCH_SUPERVISOR: '',
      CRUNCH_SUPERVISOR_PID: '',
      CRUNCH_TEST_HOOKS: '1',
      CRUNCH_TEST_TAILNET_STUB: 'ip',
      CRUNCH_TEST_HARNESSES: 'off',
      CRUNCH_KERNEL_FETCH: 'off',
      CRUNCH_UPDATE_CHECK: 'off',
    },
  });
  const passC = await fetchPass(portC);
  const enC = await reqJson({
    port: portC,
    method: 'POST',
    reqPath: '/api/tailnet',
    body: { enabled: true },
    headers: { Origin: `http://127.0.0.1:${portC}`, ...passHeaders(passC) },
  });
  const hitC = await reqJson({ host: '127.0.0.2', port: portC, reqPath: '/api/health' });
  const ipTnC = await reqJson({ host: '127.0.0.2', port: portC, reqPath: '/api/tailnet' });
  check(
    enC.status === 200 &&
      enC.json &&
      enC.json.open === true &&
      enC.json.mode === 'ip' &&
      enC.json.httpsHint === true &&
      hitC.status === 200 &&
      ipTnC.status === 403,
    `API: IP fallback opens secondary listener on 127.0.0.2:${portC} and blocks /api/tailnet with 403`,
  );
  const disC = await reqJson({
    port: portC,
    method: 'POST',
    reqPath: '/api/tailnet',
    body: { enabled: false },
    headers: { Origin: `http://127.0.0.1:${portC}`, ...passHeaders(passC) },
  });
  let closedC = false;
  try {
    await reqJson({ host: '127.0.0.2', port: portC, reqPath: '/api/health' });
  } catch {
    closedC = true;
  }
  check(disC.status === 200 && disC.json && disC.json.open === false && closedC, 'API: IP fallback disable closes secondary listener');
  await keep.stopAndWait(srvC.pid);

  // 3d. CRUNCH_HOST / CRUNCH_PORT env vars + startup warnings & headless hint (never prints token)
  const portD = await findFreePort('127.0.0.2');
  const worldD = path.join(workBase, 'crunch-host-env');
  const wsD = path.join(worldD, 'project');
  const dataD = path.join(worldD, 'data');
  fs.mkdirSync(wsD, { recursive: true });
  const envD = {
    ...process.env,
    HOST: '',
    PORT: '',
    CRUNCH_HOST: '127.0.0.2',
    CRUNCH_PORT: String(portD),
    CRUNCH_ALLOWED_HOSTS: '127.0.0.2,*,192.168.1.0/24',
    CRUNCH_ALLOED_HOSTS: '127.0.0.2',
    CRUNCH_PROVIDER: 'mock',
    CRUNCH_WORKSPACE: wsD,
    CRUNCH_DATA_DIR: dataD,
    CRUNCH_TEST_TEMP_ROOT: path.join(worldD, 'temp'),
    CRUNCH_SUPERVISOR: '',
    CRUNCH_SUPERVISOR_PID: '',
    CRUNCH_TEST_HARNESSES: 'off',
    CRUNCH_KERNEL_FETCH: 'off',
    CRUNCH_UPDATE_CHECK: 'off',
    CRUNCH_USAGE_AUTO: 'off',
    CRUNCH_SERVER_TAILSCALE: 'off',
  };
  let outD = '';
  const groupD = process.platform !== 'win32';
  const srvD = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], { cwd: ROOT, env: envD, stdio: ['ignore', 'pipe', 'pipe'], detached: groupD, windowsHide: true });
  keep.track(srvD.pid, 'server-crunch-host', groupD);
  srvD.stdout.on('data', (c) => (outD += c.toString('utf8')));
  srvD.stderr.on('data', (c) => (outD += c.toString('utf8')));
  let readyD = false;
  for (let i = 0; i < 80; i++) {
    try {
      const r = await reqJson({ host: '127.0.0.2', port: portD, reqPath: '/api/health' });
      if (r.status === 200) {
        readyD = true;
        break;
      }
    } catch {
      /* waiting for startup */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const bad421D = readyD ? await reqJson({ host: '127.0.0.2', port: portD, reqPath: '/api/health', headers: { Host: `wrong.example:${portD}` } }) : null;
  check(
    readyD &&
      outD.includes(`http://127.0.0.2:${portD}`) &&
      outD.includes('CRUNCH_ALLOWED_HOSTS ignored invalid entry') &&
      outD.includes('192.168.1.0/24') &&
      outD.includes('CRUNCH_ALLOED_HOSTS') &&
      outD.includes(`ssh -L ${portD}:127.0.0.1:${portD}`) &&
      outD.includes('signin.json') &&
      bad421D &&
      bad421D.status === 421 &&
      bad421D.text.includes(`CRUNCH_ALLOWED_HOSTS=wrong.example:${portD}`) &&
      bad421D.text.includes('not the client IP'),
    `API: CRUNCH_HOST/CRUNCH_PORT bind 127.0.0.2:${portD}, log startup warnings & headless hint, return improved 421`,
  );
  await keep.stopAndWait(srvD.pid);
} finally {
  keep.stopAll();
  await keep.removeDir(workBase);
}

console.log(`\n${failed ? 'FAIL' : 'ok  '} tailnet-door-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
