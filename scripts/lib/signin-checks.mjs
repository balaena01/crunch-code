// The LAN sign-in (GitHub issue #3, server/signin.js):
//   signinUnitChecks    in the test process: where a request comes from, the token and its cookie, the waits after
//                       wrong tries, a new token ending the old cookies, the token file kept from the AI (key files)
//   signinServerChecks  its own test server opened to the LAN (HOST=0.0.0.0, CRUNCH_ALLOWED_HOSTS=<this PC's LAN
//                       address>:<port>), asked from 127.0.0.1 and from that LAN address. Skipped (said so) when this
//                       PC has no LAN address
// Every folder is a temporary one; the real ~/.crunch-code is never read. No model is called.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { fetchPass, passHeaders, changes } from './page-pass.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TAILNET = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;

export async function signinUnitChecks({ check }) {
  const { SignIn, whereFrom, COOKIE } = await import('../../server/signin.js');
  const tools = await import('../../server/tools.js');
  const ap = await import('../../server/approvals.js');
  // 1. where a request comes from
  const req = (remote, headers = {}) => ({ socket: { remoteAddress: remote }, headers: { host: '127.0.0.1:3939', ...headers } });
  const where = [
    [req('127.0.0.1'), 'local'],
    [req('::1'), 'local'],
    [req('::ffff:127.0.0.1'), 'local'],
    [req('127.0.0.1', { 'tailscale-user-login': 'me@example.com' }), 'tailnet'],
    [req('127.0.0.1', { host: 'box.tail1234.ts.net' }), 'tailnet'],
    [req('127.0.0.1', { 'x-forwarded-for': '192.168.1.5' }), 'lan'],
    [req('127.0.0.1', { 'x-forwarded-for': '127.0.0.1' }), 'local'],
    [req('192.168.1.5'), 'lan'],
    [req('::ffff:10.0.0.7'), 'lan'],
    [req('fe80::1'), 'lan'],
    [req('100.101.102.103'), 'tailnet'],
  ];
  const wrongWhere = where.filter(([r, want]) => whereFrom(r) !== want).map(([r, want]) => `${r.socket.remoteAddress} ${JSON.stringify(r.headers)} → ${whereFrom(r)} (want ${want})`);
  check(!wrongWhere.length, `where a request comes from: this PC (127.0.0.1, ::1, not forwarded), Tailscale (its headers, *.ts.net, 100.64/10), anything else is the LAN (${wrongWhere.join(' | ') || 'all right'})`);

  // 2. the token, its cookie, the waits after wrong tries, a new token
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-signin-'));
  try {
    let clock = 1_000_000;
    const s = new SignIn({ dataDir: dir, now: () => clock });
    const tok = s.current();
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'signin.json'), 'utf8'));
    const mode = process.platform === 'win32' ? 0o600 : fs.statSync(path.join(dir, 'signin.json')).mode & 0o777;
    const again = new SignIn({ dataDir: dir }).current();
    check(/^[A-Za-z0-9_-]{43}$/.test(tok) && file.token === tok && mode === 0o600 && again === tok && s.cookieValue() !== tok && !s.cookieValue().includes(tok), `the token: 32 random bytes (43 characters), kept in signin.json (0600) and read back; the cookie is made from it, not the token (${tok.length}, ${mode.toString(8)})`);
    const withCookie = (v) => ({ socket: { remoteAddress: '192.168.1.5' }, headers: { cookie: `other=1; ${COOKIE}=${v}` } });
    check(s.signedIn(withCookie(s.cookieValue())) && !s.signedIn(withCookie(tok)) && !s.signedIn(withCookie('x')) && !s.signedIn({ socket: {}, headers: {} }), 'a request carries a good cookie only with the value made from the token (the token itself is not one)');
    const tries = [];
    for (let i = 0; i < 5; i++) tries.push(s.attempt('192.168.1.5', 'wrong-token-value-that-is-long-enough-xyz'));
    const during = s.attempt('192.168.1.5', tok);
    const other = s.attempt('192.168.1.6', tok);
    clock += 6000;
    const later = s.attempt('192.168.1.5', tok);
    check(tries.slice(0, 4).every((r, i) => r.wrong && r.left === 4 - i && !r.wait) && tries[4].wait === 5 && during.wait > 0 && other.ok && later.ok, `wrong tries: 4 with the count left, the 5th makes that address wait 5 s (even with the right token), another address is not held, after the wait the right token works (${JSON.stringify({ last: tries[4], during, later })})`);
    for (let i = 0; i < 5; i++) s.attempt('192.168.1.7', 'nope-nope-nope-nope-nope-nope-nope-nope-1');
    const heldTry = s.attempt('192.168.1.7', 'nope'); // during the wait: not counted
    clock += 6000;
    const longer = s.attempt('192.168.1.7', 'nope');
    check(heldTry.wait > 0 && !heldTry.wrong && longer.wait === 10, `the wait doubles with each more wrong try after it (5 s, then 10 s); a try during the wait is not counted (${JSON.stringify({ heldTry, longer })})`);
    const oldCookie = s.cookieValue();
    const fresh = s.rotate();
    check(fresh !== tok && /^[A-Za-z0-9_-]{43}$/.test(fresh) && !s.signedIn(withCookie(oldCookie)) && s.signedIn(withCookie(s.cookieValue())) && s.attempt('192.168.1.5', tok).wrong && JSON.parse(fs.readFileSync(path.join(dir, 'signin.json'), 'utf8')).token === fresh, 'a new token: the old token and every cookie made from it stop working; the file keeps the new one');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 3. the token file is one of the app's key files: the AI's file tools, its commands and the built-in prohibition
  const data = tools.OFF_LIMITS[0];
  const tfile = path.join(data, 'signin.json');
  const msys = (p) => p.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/${d.toLowerCase()}/`).replace(/\\/g, '/');
  const cmds = [`cat ${msys(tfile)}`, `type "${tfile}"`, `Get-Content ${tfile}`, `cp ${msys(tfile)} /tmp/x`, `node -e "console.log(require('fs').readFileSync('${msys(tfile)}','utf8'))"`];
  const missed = cmds.filter((c) => !tools.touchesKeys(c, os.tmpdir()));
  const readFull = await tools.executeTool('read_file', { path: tfile }, os.tmpdir(), undefined, { full: true });
  const evs = [];
  const p = ap.requestApproval({ id: 's1', tool: 'run_command', emit: (e) => evs.push(e), details: await tools.describeForApproval('run_command', { command: `cat ${msys(tfile)}` }, os.tmpdir(), { dialect: 'posix' }), scope: 'signin-keys', mode: 'full' });
  await new Promise((r) => setTimeout(r, 20));
  const warn = evs.find((e) => e.type === 'approval.request');
  if (warn) ap.answerApproval(warn.id, 'deny');
  await p;
  ap.forgetScope('signin-keys');
  check(tools.keyShapeOf(tfile) === 'signin.json' && !missed.length && !readFull.ok && /key files/.test(readFull.output) && warn && warn.prohibited && warn.prohibited.hits[0].id === 'builtin:keys' && warn.prohibited.hidden, `the sign-in token's file is a key file: commands that name it are the built-in prohibition's warning even in FULL (hidden), the file tools refuse it (missed: ${missed.join(' | ') || 'none'}; ${readFull.output.slice(0, 80)})`);
}

// a free port from `from` on
async function freePort(from) {
  for (let p = from; p < from + 60; p++) {
    const ok = await new Promise((resolve) => {
      const s = net.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)));
      s.listen(p, '0.0.0.0');
    });
    if (ok) return p;
  }
  throw new Error('no free port');
}

// one request to `host`, with the headers given → { status, headers, text, json }; `pass`: the page pass
// (scripts/lib/page-pass.mjs), its cookie joined to `cookie`
function ask(host, port, method, p, { body, cookie, hostHeader, pass, origin } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = { Host: hostHeader || `${host}:${port}`, 'Accept-Language': 'ja,en;q=0.8', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...(origin ? { Origin: origin } : {}), ...passHeaders(pass, cookie) };
    const r = http.request({ host, port, path: p, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      // an event stream that was let in stays open: its answer's status is enough
      if (res.statusCode === 200 && /text\/event-stream/.test(String(res.headers['content-type'] || ''))) {
        resolve({ status: res.statusCode, headers: res.headers, text: '', json: null });
        res.destroy();
        return;
      }
      res.on('data', (c) => (text += c));
      const done = () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      };
      res.on('end', done);
      res.on('close', done);
    });
    r.on('error', reject);
    r.setTimeout(8000, () => r.destroy(new Error('timeout')));
    r.end(data || undefined);
  });
}

export async function signinServerChecks({ check }) {
  const lanIp = Object.values(os.networkInterfaces()).flat().find((a) => a && !a.internal && a.family === 'IPv4' && !TAILNET.test(a.address));
  if (!lanIp) {
    console.log('  (skipped the LAN sign-in server checks: this PC has no LAN address)');
    return;
  }
  const ip = lanIp.address;
  const { keeper, startServer } = await import('./testserver.mjs');
  const keep = keeper({ log: () => {} });
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-signin-srv-'));
  const port = await freePort(4380);
  let srv = null;
  try {
    srv = await startServer({ root: ROOT, world, port, keep, env: { HOST: '0.0.0.0', CRUNCH_ALLOWED_HOSTS: `${ip}:${port}`, CRUNCH_TEST_HARNESSES: 'off' } });
    // this PC's changes carry the page pass, as from the page (server/pass.js)
    const localPass = await fetchPass(port);
    const local = (m, p, o = {}) => ask('127.0.0.1', port, m, p, { pass: changes(m) ? localPass : null, ...o });
    const lan = (m, p, o) => ask(ip, port, m, p, o);
    // from this PC: as before
    const lApi = await local('GET', '/api/config');
    const lPage = await local('GET', '/');
    check(lApi.status === 200 && lPage.status === 200 && !/id="tok"/.test(lPage.text), `127.0.0.1: the API and the app as before, no sign-in (${lApi.status}, ${lPage.status})`);
    // from the LAN, without the cookie: 401 everywhere, the sign-in page for pages
    const nApi = await lan('GET', '/api/config');
    const nPage = await lan('GET', '/');
    const nAsset = await lan('GET', '/js/main.js');
    const nSse = await lan('GET', '/api/events');
    const nFs = await lan('GET', `/api/fs?path=${encodeURIComponent(os.homedir())}`);
    const nPost = await lan('POST', '/api/sessions', { body: {} });
    const nShow = await lan('POST', '/api/signin/show', { body: {} });
    const nPass = await fetchPass(port, { host: ip }).then(() => 'given', (e) => String(e.message).slice(0, 20));
    check(nApi.status === 401 && nApi.json && nApi.json.signin === true && nPage.status === 401 && /id="tok"/.test(nPage.text) && /サインイン/.test(nPage.text) && nAsset.status === 401 && /id="tok"/.test(nAsset.text) && nSse.status === 401 && nFs.status === 401 && !nFs.text.includes(path.basename(os.homedir())) && nPost.status === 401 && nShow.status === 401 && /401/.test(nPass), `the LAN without signing in: the API, the event stream, /api/fs, a POST and the page pass answer 401; every page (and the app's files) is the sign-in page (${[nApi, nPage, nAsset, nSse, nFs, nPost, nShow].map((r) => r.status).join(' ')} ${nPass})`);
    // the token, from this PC only
    const st = await local('GET', '/api/signin');
    const shown = await local('POST', '/api/signin/show', { body: {} });
    const token = shown.json && shown.json.token;
    const lanUrl = `http://${ip}:${port}`;
    const qrPath = '/api/signin/qr';
    const body = { url: lanUrl };
    const getQr = await local('GET', qrPath);
    const noOrigin = await local('POST', qrPath, { body });
    const origin = `http://127.0.0.1:${port}`;
    const noPass = await local('POST', qrPath, { body, origin, pass: null });
    check(getQr.status === 404 && noOrigin.status === 403 && noPass.status === 403, 'QR rejects GET, missing Origin and missing page pass');
    const qr = await local('POST', qrPath, { body, origin });
    const badQr = await local('POST', qrPath, { body: { url: 'http://example.com:1' }, origin });
    check(st.status === 200 && st.json.local && st.json.lan.open && st.json.lan.urls.some((u) => u.url === lanUrl && u.allowed) && !JSON.stringify(st.json).includes(token) && /^[A-Za-z0-9_-]{43}$/.test(token || '') && qr.status === 200 && qr.headers['cache-control'] === 'no-store' && qr.json?.url === `${lanUrl}/signin` && /<svg/.test(qr.json.svg) && badQr.status === 400 && fs.existsSync(path.join(world, 'data', 'signin.json')), `this PC: the state (open, the LAN address) without the token, the token on "show", a QR code for an allowed address only (${st.status} ${qr.status} ${badQr.status})`);
    // signing in from the LAN
    const wrong = await lan('POST', '/api/signin', { body: { token: 'x'.repeat(43) } });
    const right = await lan('POST', '/api/signin', { body: { token } });
    const set = String((right.headers['set-cookie'] || [])[0] || '');
    const cookie = set.split(';')[0];
    const cApi = await lan('GET', '/api/config', { cookie });
    const cPage = await lan('GET', '/', { cookie });
    const cSse = await lan('GET', '/api/events', { cookie });
    // after the sign-in, the page on the phone gets its page pass the same way (both cookies go along)
    const lanPass = await fetchPass(port, { host: ip, cookie });
    const cShow = await lan('POST', '/api/signin/show', { body: {}, cookie, pass: lanPass });
    const cRotate = await lan('POST', '/api/signin/rotate', { body: {}, cookie, pass: lanPass });
    check(wrong.status === 401 && wrong.json && wrong.json.left === 4 && right.status === 200 && /HttpOnly/i.test(set) && /SameSite=Strict/i.test(set) && /Path=\//.test(set) && !set.includes(token) && cApi.status === 200 && cPage.status === 200 && !/id="tok"/.test(cPage.text) && cSse.status === 200 && cShow.status === 403 && cRotate.status === 403 && !(cShow.json && cShow.json.pass) && !(cRotate.json && cRotate.json.pass), `the LAN: a wrong token is 401 (4 left), the right one sets an HttpOnly, SameSite=Strict cookie (not the token); with it the API, the app and the event stream answer; the token and a new token stay this PC's, even with the page pass (${[wrong, right, cApi, cPage, cSse, cShow, cRotate].map((r) => r.status).join(' ')})`);
    // the page pass from the LAN: an approval answer without it is refused, with it it gets through (no such BOSS: 404)
    const aNo = await lan('POST', '/api/approval', { body: { id: 'no-such-boss', decision: 'deny' }, cookie });
    const aYes = await lan('POST', '/api/approval', { body: { id: 'no-such-boss', decision: 'deny' }, cookie, pass: lanPass });
    const aOther = await lan('POST', '/api/approval', { body: { id: 'no-such-boss', decision: 'deny' }, cookie, pass: localPass });
    check(lanPass.cookie.startsWith('crunch_pass=') && aNo.status === 403 && aNo.json && aNo.json.pass === 'needed' && aYes.status === 404 && aOther.status === 404, `the LAN after the sign-in: the page gets its page pass; an approval answer without it is 403 (pass needed), with it it reaches the approvals (no such BOSS: 404); a pass is not tied to an address (${[aNo, aYes, aOther].map((r) => r.status).join(' ')})`);
    // a new token ends the old cookie
    const rot = await local('POST', '/api/signin/rotate', { body: {} });
    const old = await lan('GET', '/api/config', { cookie });
    const relog = await lan('POST', '/api/signin', { body: { token: rot.json && rot.json.token } });
    const cookie2 = String((relog.headers['set-cookie'] || [])[0] || '').split(';')[0];
    const back = await lan('GET', '/api/config', { cookie: cookie2 });
    check(rot.status === 200 && rot.json.token !== token && old.status === 401 && relog.status === 200 && back.status === 200, `a new token made on this PC: the old cookie is refused (401), the new token signs in again (${rot.status} ${old.status} ${relog.status} ${back.status})`);
    // many wrong tries: a wait (429, Retry-After)
    const many = [];
    for (let i = 0; i < 6; i++) many.push(await lan('POST', '/api/signin', { body: { token: `bad-${i}-${'y'.repeat(40)}` } }));
    const held = many[many.length - 1];
    check(many.slice(0, 4).every((r) => r.status === 401) && many[4].status === 429 && held.status === 429 && Number(held.headers['retry-after']) > 0 && /待って/.test(held.json && held.json.error), `wrong tries from the LAN: after 5 the address waits (429, Retry-After, in the page's language) (${many.map((r) => r.status).join(' ')})`);
    // a QR code's URL carries the token after #: the page takes it and removes it (read from the page's own script)
    check(/location\.hash/.test(nPage.text) && /history\.replaceState/.test(nPage.text) && /hashchange/.test(nPage.text) && !/<script[^>]+src=/.test(nPage.text) && !/<link[^>]+href=/.test(nPage.text) && /\{n\}/.test(nPage.text) && /\{s\}/.test(nPage.text) && !/未設定/.test(nPage.text), 'the sign-in page loads nothing else, takes the token from the URL after # (also when only that part changes) and removes it from the address bar; its words keep {n} and {s} for the page to fill in');
    // the Host guard still comes first (an unknown Host from the LAN: 421)
    const badHost = await ask(ip, port, 'GET', '/api/config', { hostHeader: `evil.example:${port}` });
    check(badHost.status === 421, `an unknown Host is refused before the sign-in (${badHost.status})`);
  } catch (err) {
    check(false, `the LAN sign-in server checks threw: ${String((err && err.stack) || err).slice(0, 400)}`);
  } finally {
    if (srv) await keep.stopAndWait(srv.pid);
    await keep.removeDir(world);
  }
}
