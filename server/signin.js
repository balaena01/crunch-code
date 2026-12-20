// The LAN sign-in (GitHub issue #3). The agent can write files and run commands, so a request from another computer
// must show that it is the owner's:
//   - from this PC (127.0.0.1, not forwarded for another address): as before, no sign-in
//   - over Tailscale: as before (server/tailnet.js lets in only the account that owns this PC)
//   - from anywhere else (a LAN opened with HOST=0.0.0.0 and CRUNCH_ALLOWED_HOSTS): the sign-in token, once per
//     browser. Until then the API and the event streams answer 401 and every page is the sign-in page
//     (self-contained: nothing else is served before it)
// The token: 32 random bytes (base64url, 43 characters), made the first time it is needed, kept in the data folder's
// signin.json (0600). It is one of the app's key files (server/keyfiles.js: the AI's file tools, its commands and the
// built-in prohibition builtin:keys keep away from it). It is never written in a log or sent anywhere; this PC's
// OPTIONS → DATA shows it on request, and as a QR code whose URL carries it after # (the browser never sends that part
// to a server, so no log keeps it).
// The browser keeps a cookie (HttpOnly, SameSite=Strict, 400 days) whose value is made from the token, not the token
// itself. Making a new token ends every cookie made from the old one.
// Typing wrong: 5 tries, then a wait that doubles (5 s, 10 s, 20 s … up to 5 minutes) for that address; more than 50
// wrong tries from anywhere in 10 minutes: one minute for everyone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeQR, qrToSvg } from './qr.js';
import { msg } from './i18n.js';

export const SIGNIN_FILE = 'signin.json';
export const COOKIE = 'crunch_signin';
const LOOPBACK = /^(::ffff:)?127\.|^::1$/;
const TAILNET_IP = /^(::ffff:)?100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/; // 100.64.0.0/10 (Tailscale)
const FREE_TRIES = 5;
const MAX_WAIT_S = 300;
const GLOBAL_TRIES = 50;
const GLOBAL_WINDOW_MS = 10 * 60 * 1000;
const COOKIE_AGE_S = 400 * 24 * 3600;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

// where a request comes from: 'local' (this PC) | 'tailnet' | 'lan' (anywhere else)
export function whereFrom(req) {
  const remote = String((req.socket && req.socket.remoteAddress) || '');
  if (LOOPBACK.test(remote)) {
    const host = String(req.headers.host || '');
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (req.headers['tailscale-user-login'] || req.headers['tailscale-headers-info'] || /\.ts\.net(:\d+)?$/i.test(host) || TAILNET_IP.test(fwd)) return 'tailnet';
    if (fwd && !LOOPBACK.test(fwd)) return 'lan'; // a proxy on this PC, forwarding someone else
    return 'local';
  }
  return TAILNET_IP.test(remote) ? 'tailnet' : 'lan';
}

// the same length either way, compared in constant time
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

export class SignIn {
  // dataDir: where signin.json is kept; now(): the clock (tests)
  constructor({ dataDir, now = () => Date.now() } = {}) {
    this.file = path.join(dataDir, SIGNIN_FILE);
    this.now = now;
    this.token = null;
    this.fails = new Map(); // address → { n, until }
    this.recent = []; // the times of wrong tries from anywhere
    this.allUntil = 0;
  }

  // Mask existing credentials without creating a token on a fresh installation.
  peekToken() {
    if (this.token) return this.token;
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (j && typeof j.token === 'string' && TOKEN_RE.test(j.token)) this.token = j.token;
    } catch {
      this.token = null;
    }
    return this.token;
  }
  current() {
    return this.peekToken() || this.make();
  }
  make() {
    const token = crypto.randomBytes(32).toString('base64url');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, token, at: new Date(this.now()).toISOString() }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.token = token;
    return token;
  }
  // a new token: every cookie made from the old one stops working
  rotate() {
    this.fails.clear();
    this.recent = [];
    this.allUntil = 0;
    return this.make();
  }

  cookieValue() {
    return crypto.createHash('sha256').update(`crunch-code sign-in v1\n${this.current()}`).digest('base64url');
  }
  signedIn(req) {
    const raw = String(req.headers.cookie || '');
    for (const part of raw.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0 || part.slice(0, eq).trim() !== COOKIE) continue;
      const v = part.slice(eq + 1).trim();
      if (v && same(v, this.cookieValue())) return true;
    }
    return false;
  }
  cookieHeader(clear = false) {
    return `${COOKIE}=${clear ? '' : this.cookieValue()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : COOKIE_AGE_S}`;
  }

  // a token typed (or from the QR code) from an address → { ok } | { wait: s } | { wrong, left, wait }
  attempt(ip, typed) {
    const now = this.now();
    if (this.allUntil > now) return { wait: Math.ceil((this.allUntil - now) / 1000) };
    const f = this.fails.get(ip) || { n: 0, until: 0 };
    if (f.until > now) return { wait: Math.ceil((f.until - now) / 1000) };
    const t = String(typed || '').trim();
    if (t && TOKEN_RE.test(t) && same(t, this.current())) {
      this.fails.delete(ip);
      return { ok: true };
    }
    f.n++;
    if (f.n >= FREE_TRIES) f.until = now + Math.min(MAX_WAIT_S, 5 * 2 ** (f.n - FREE_TRIES)) * 1000;
    this.fails.delete(ip);
    this.fails.set(ip, f);
    if (this.fails.size > 1000) this.fails.delete(this.fails.keys().next().value);
    this.recent = this.recent.filter((t0) => now - t0 < GLOBAL_WINDOW_MS);
    this.recent.push(now);
    if (this.recent.length > GLOBAL_TRIES) this.allUntil = now + 60 * 1000;
    return { wrong: true, left: Math.max(0, FREE_TRIES - f.n), wait: f.until > now ? Math.ceil((f.until - now) / 1000) : 0 };
  }

  // the addresses a phone on the LAN can open: the allowed hosts that are not this PC or Tailscale, and this PC's own
  // LAN addresses with the port (allowed: the request guard lets that Host in)
  lanUrls({ port, allowedHosts, host }) {
    const out = new Map();
    const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/i;
    for (const h of allowedHosts || []) if (!local.test(h) && !/\.ts\.net(:\d+)?$/i.test(h) && /:\d+$/.test(h)) out.set(h, { url: `http://${h}`, allowed: true });
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.internal || a.family !== 'IPv4' || TAILNET_IP.test(a.address)) continue;
        const h = `${a.address}:${port}`;
        if (!out.has(h)) out.set(h, { url: `http://${h}`, allowed: (allowedHosts || new Set()).has(h) });
      }
    }
    const open = !['127.0.0.1', 'localhost', '::1'].includes(String(host || '').toLowerCase());
    return { open, host: String(host || ''), urls: [...out.values()] };
  }

  // the routes under /api/signin and the page /signin → true when answered. where: whereFrom(req); signed: whether
  // a LAN request carries a good cookie. ctx: { sendJson, readJson, port, allowedHosts, host, lang }
  async handle(req, res, url, where, ctx) {
    const p = url.pathname;
    const m = req.method;
    const asked = url.searchParams.get('lang');
    const lang = asked === 'ja' || asked === 'en' ? asked : ctx.lang || 'ja';
    if (p === '/signin' && (m === 'GET' || m === 'HEAD')) {
      // ?preview on this PC: the page as the LAN sees it (screenshots, the manual); it holds nothing secret
      if (where === 'local' && url.searchParams.has('preview')) this.sendPage(res, lang, 200);
      else if (where !== 'lan' || this.signedIn(req)) {
        res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
        res.end();
      } else this.sendPage(res, lang, 200);
      return true;
    }
    if (!p.startsWith('/api/signin') && p !== '/api/signout') return false;
    if (p === '/api/signin' && m === 'POST') {
      const body = await ctx.readJson(req, 4 * 1024);
      if (where !== 'lan') {
        ctx.sendJson(res, 200, { ok: true, where });
        return true;
      }
      const ip = String((req.socket && req.socket.remoteAddress) || '');
      const r = this.attempt(ip, body && body.token);
      if (r.ok) {
        res.setHeader('Set-Cookie', this.cookieHeader());
        ctx.sendJson(res, 200, { ok: true });
      } else if (r.wrong && !r.wait) ctx.sendJson(res, 401, { error: msg(lang, 'signin.wrong', { n: r.left }), left: r.left });
      else {
        res.setHeader('Retry-After', String(r.wait));
        ctx.sendJson(res, 429, { error: msg(lang, 'signin.wait', { s: r.wait }), wait: r.wait });
      }
      return true;
    }
    if (p === '/api/signout' && m === 'POST') {
      res.setHeader('Set-Cookie', this.cookieHeader(true));
      ctx.sendJson(res, 200, { ok: true });
      return true;
    }
    if (p === '/api/signin' && m === 'GET') {
      // what OPTIONS → DATA shows: never the token itself
      const lan = where === 'local' ? this.lanUrls(ctx) : null;
      ctx.sendJson(res, 200, { where, local: where === 'local', ...(lan ? { lan: { open: lan.open, host: lan.host, urls: lan.urls } } : {}) });
      return true;
    }
    // the token, a new one, its QR code: on this PC only
    if (where !== 'local') {
      ctx.sendJson(res, 403, { error: msg(lang, 'signin.localOnly') });
      return true;
    }
    if (p === '/api/signin/show' && m === 'POST') {
      ctx.sendJson(res, 200, { token: this.current() });
      return true;
    }
    if (p === '/api/signin/rotate' && m === 'POST') {
      this.rotate();
      ctx.sendJson(res, 200, { token: this.current(), rotated: true });
      return true;
    }
    if (p === '/api/signin/qr' && m === 'POST') {
      // RequestGuard validates supplied origins but allows non-browser clients to omit them.
      if (!req.headers.origin) {
        ctx.sendJson(res, 403, { error: 'Origin required' });
        return true;
      }
      const want = (await ctx.readJson(req, 4 * 1024))?.url;
      const pick = this.lanUrls(ctx).urls.find((u) => u.url === want && u.allowed);
      if (!pick) {
        ctx.sendJson(res, 400, { error: msg(lang, 'signin.qrNoUrl') });
        return true;
      }
      const svg = qrToSvg(makeQR(`${pick.url}/signin#${this.current()}`, 'M'));
      res.setHeader('Cache-Control', 'no-store');
      ctx.sendJson(res, 200, { url: `${pick.url}/signin`, svg });
      return true;
    }
    ctx.sendJson(res, 404, { error: 'unknown endpoint' });
    return true;
  }

  // a request from the LAN without a good cookie: the sign-in page (any page), or 401 (the API, the event streams)
  refuse(req, res, url, ctx) {
    const lang = ctx.lang || 'ja';
    if (url.pathname.startsWith('/api/')) {
      ctx.sendJson(res, 401, { error: msg(lang, 'signin.needed'), signin: true });
      return;
    }
    this.sendPage(res, lang, 401);
  }

  // the sign-in page: one file, nothing else loaded (no script or style from elsewhere)
  sendPage(res, lang, status) {
    const t = (k, v) => msg(lang, k, v);
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    // ({n} and {s} stay in the words: the page fills them in)
    const words = { wrong: t('signin.page.wrong', { n: '{n}' }), wait: t('signin.page.wait', { s: '{s}' }), fail: t('signin.page.fail'), going: t('signin.page.going') };
    const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Crunch Code · ${esc(t('signin.page.title'))}</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#08090a;color:#e8e8e8;font:15px/1.7 ui-monospace,Menlo,Consolas,monospace;padding:20px}
main{width:100%;max-width:460px;border:2px solid #e8e8e8;padding:22px 22px 18px;background:#0e0f11}
h1{font-size:20px;letter-spacing:.12em;margin:0 0 4px}h1 b{display:inline-block;margin-right:8px}
.sub{color:#9aa0a6;font-size:13px;margin:0 0 16px}p{margin:0 0 12px}
label{display:block;font-size:13px;color:#9aa0a6;margin:14px 0 6px}
input{width:100%;padding:12px;border:2px solid #555;background:#000;color:#fff;font:15px ui-monospace,Menlo,Consolas,monospace}
input:focus{outline:none;border-color:#fff}
button{margin-top:12px;width:100%;padding:12px;border:2px solid #fff;background:#fff;color:#000;font:700 15px ui-monospace,Menlo,Consolas,monospace;cursor:pointer}
button:disabled{opacity:.45;cursor:default}
#msg{min-height:1.7em;margin:10px 0 0;color:#ffb3b3;font-size:14px}#msg.ok{color:#b8f5c8}
ol{margin:0 0 6px;padding-left:20px;color:#c9ccd1;font-size:13px}
</style></head><body><main>
<h1><b>◆</b>CRUNCH CODE</h1><p class="sub">${esc(t('signin.page.sub'))}</p>
<p>${esc(t('signin.page.why'))}</p>
<ol><li>${esc(t('signin.page.step1'))}</li><li>${esc(t('signin.page.step2'))}</li></ol>
<form id="f" autocomplete="off"><label for="tok">${esc(t('signin.page.label'))}</label>
<input id="tok" type="password" spellcheck="false" autocapitalize="off" autocomplete="off" inputmode="text" required>
<button id="go" type="submit">${esc(t('signin.page.button'))}</button></form>
<p id="msg" role="status" aria-live="polite"></p>
</main><script>
(function () {
  var W = ${JSON.stringify(words)};
  var f = document.getElementById('f'), tok = document.getElementById('tok'), go = document.getElementById('go'), out = document.getElementById('msg');
  var timer = null;
  function say(text, ok) { out.textContent = text; out.className = ok ? 'ok' : ''; }
  function hold(s) {
    go.disabled = true; clearInterval(timer);
    var left = s;
    say(W.wait.replace('{s}', left));
    timer = setInterval(function () { left--; if (left <= 0) { clearInterval(timer); go.disabled = false; say(''); } else say(W.wait.replace('{s}', left)); }, 1000);
  }
  function send(value) {
    if (!value) return;
    go.disabled = true;
    fetch('/api/signin', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Crunch-Lang': ${JSON.stringify(lang)} }, body: JSON.stringify({ token: value }), credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { s: r.status, j: j }; }); })
      .then(function (x) {
        if (x.s === 200) { say(W.going, true); location.replace('/'); return; }
        tok.value = '';
        if (x.s === 429) return hold(x.j.wait || 5);
        go.disabled = false;
        say(x.s === 401 ? W.wrong.replace('{n}', x.j.left == null ? '?' : x.j.left) : W.fail);
      })
      .catch(function () { go.disabled = false; say(W.fail); });
  }
  f.addEventListener('submit', function (e) { e.preventDefault(); send(tok.value.trim()); });
  // the QR code's URL carries the token after #: taken and removed at once (it never goes to a server); also when
  // only the part after # changes on this page (no reload then)
  function fromHash() {
    var h = location.hash.replace(/^#/, '');
    if (!h) return false;
    history.replaceState(null, '', location.pathname);
    send(decodeURIComponent(h));
    return true;
  }
  window.addEventListener('hashchange', fromHash);
  if (!fromHash()) tok.focus();
})();
</script></body></html>`;
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    res.end(html);
  }
}
