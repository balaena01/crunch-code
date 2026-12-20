// The page pass (D7 in docs/internal/swarm-gm.md, the light form): the user's answers, and every other change, are taken
// only from Crunch Code's own page. Another program on this PC (a command an AI runs, `node x.js`, curl) could otherwise
// call the API on 127.0.0.1 and answer its own BOSS, its PARTY SELECT, a prohibition's warning, or raise its session's
// permission mode.
//   - the page asks for a pass when it opens: POST /api/pass, a same-origin fetch (it must carry Origin, as every
//     browser's POST does; a Sec-Fetch-Site, when sent, must be same-origin)
//   - the answer: a cookie (HttpOnly, SameSite=Strict) and a value the page keeps in memory and sends as the
//     X-Crunch-Pass header with every change. Both are made from one id per browser (cookie: the id and its mark;
//     header: another mark of the same id), so every tab of a browser shares one pass and a header without its cookie,
//     or a cookie without its header, is no pass
//   - the marks are HMAC-SHA256 with a secret kept in the data folder's page-pass.json (0600). It is one of the app's
//     key files (server/keyfiles.js: the AI's file tools, its commands and the built-in prohibition keep away from it)
//     and never goes into a child process's environment. The secret stays across restarts: a page left open keeps
//     answering after the server restarts (a page whose pass is refused asks for a new one by itself: web/js/api.js)
// What is not stopped (docs/guide/approvals.md): an AI that drives a browser and presses the buttons on the screen, and
// a program written to act as the page (it asks for a pass the way the page does, or reads the browser's own data).
// A strict mode (each new browser paired by the user) would add its check in issue(): the one place a pass is made.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PASS_FILE = 'page-pass.json';
export const PASS_COOKIE = 'crunch_pass';
export const PASS_HEADER = 'x-crunch-pass';
const COOKIE_AGE_S = 400 * 24 * 3600;
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{40,128}$/;

// the same length either way, compared in constant time
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

export class PagePass {
  constructor({ dataDir } = {}) {
    this.file = path.join(dataDir, PASS_FILE);
    this.secret = null;
  }

  peekSecret() {
    if (this.secret) return this.secret;
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (j && typeof j.secret === 'string' && SECRET_RE.test(j.secret)) this.secret = j.secret;
    } catch {
      this.secret = null;
    }
    return this.secret;
  }

  key() {
    const existing = this.peekSecret();
    if (existing) return existing;
    const secret = crypto.randomBytes(32).toString('base64url');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, secret, at: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.secret = secret;
    return secret;
  }
  mark(kind, id) {
    return crypto.createHmac('sha256', this.key()).update(`crunch-code page pass v1\n${kind}\n${id}`).digest('base64url');
  }

  // the browser's id from its pass cookie, when the cookie is a good one; else null
  idOf(req) {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0 || part.slice(0, eq).trim() !== PASS_COOKIE) continue;
      const v = part.slice(eq + 1).trim();
      const dot = v.indexOf('.');
      if (dot < 0) continue;
      const id = v.slice(0, dot);
      if (ID_RE.test(id) && same(v.slice(dot + 1), this.mark('cookie', id))) return id;
    }
    return null;
  }
  // does the request carry a pass (its cookie and the header that goes with it)?
  valid(req) {
    const id = this.idOf(req);
    const h = req.headers[PASS_HEADER];
    return !!(id && typeof h === 'string' && h && same(h, this.mark('header', id)));
  }

  // POST /api/pass → { status, body, cookie? }. Only a page's same-origin fetch: Origin is there (the request guard has
  // checked that it is an allowed host), and Sec-Fetch-Site, when the browser sends it, says same-origin
  issue(req) {
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    if (!origin || origin === 'null' || (site && site !== 'same-origin')) return { status: 403, body: { error: 'a pass is given to Crunch Code\'s own page only' } };
    let id = this.idOf(req);
    let cookie = null;
    if (!id) {
      id = crypto.randomBytes(18).toString('base64url');
      cookie = `${PASS_COOKIE}=${id}.${this.mark('cookie', id)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${COOKIE_AGE_S}`;
    }
    return { status: 200, body: { pass: this.mark('header', id) }, cookie };
  }
}

// the changes that need no pass: the pass itself, the LAN sign-in page (it has none yet), the MCP endpoints (the
// agents' own tools, each with its own token: server/mcp-serve.js), and the restart's handover (the new server asks
// the old one; restart.js checks it itself)
const OPEN = new Set(['/api/pass', '/api/signin', '/api/signout', '/api/gm/mcp', '/api/swarm/mcp', '/api/sh/mcp', '/api/computer-use/mcp', '/api/extensions/search/mcp', '/api/server/handover']);
export function needsPass(method, pathname) {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  return pathname.startsWith('/api/') && !OPEN.has(pathname);
}
