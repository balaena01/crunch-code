// The page pass (server/pass.js, D7's light form): changes through the API are taken only from Crunch Code's own page.
//   passUnitChecks       in the test process: who gets a pass, what a pass is (cookie and header together), the
//                        secret's file (0600, kept across restarts, a key file), which requests need one, and that
//                        neither the secret nor a pass is in the environment of the AI's commands
//   passServerChecks     the test server: a change without the pass (as curl or Node's http send it) is refused, the
//                        answers and every kind of change included; the page's way to get one; reads need none
//   passRestartPrepare / passRestartChecks   a pass taken before the server restarts still works after it (a page
//                        left open keeps answering)
// The LAN after the sign-in is checked in scripts/lib/signin-checks.mjs (its own server opened to the LAN).
// Every folder is a temporary one; the real ~/.crunch-code is never read. No model is called.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fetchPass, passHeaders } from './page-pass.mjs';

const J = (v) => JSON.stringify(v);

// a request as a program sends it: only the headers given (no Origin, no cookie unless given), never asked again
function raw(port, method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : J(body));
    const h = { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...headers };
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      if (res.statusCode === 200 && /text\/event-stream/.test(String(res.headers['content-type'] || ''))) {
        resolve({ status: res.statusCode, headers: res.headers, json: null, text: '' });
        res.destroy();
        return;
      }
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    r.on('error', reject);
    r.setTimeout(8000, () => r.destroy(new Error('timeout')));
    r.end(data || undefined);
  });
}

export async function passUnitChecks({ check }) {
  const { PagePass, needsPass, PASS_COOKIE, PASS_HEADER, PASS_FILE } = await import('../../server/pass.js');
  const tools = await import('../../server/tools.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-pass-'));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-pass-other-'));
  try {
    const pp = new PagePass({ dataDir: dir });
    const ask = (headers) => pp.issue({ headers });
    // 1. who gets a pass: a page's same-origin fetch only
    const noOrigin = ask({});
    const nullOrigin = ask({ origin: 'null' });
    const crossSite = ask({ origin: 'http://127.0.0.1:3939', 'sec-fetch-site': 'cross-site' });
    const sameSite = ask({ origin: 'http://127.0.0.1:3939', 'sec-fetch-site': 'same-site' });
    const page = ask({ origin: 'http://127.0.0.1:3939', 'sec-fetch-site': 'same-origin' });
    const oldBrowser = ask({ origin: 'http://127.0.0.1:3939' }); // no Sec-Fetch-Site (an older browser)
    const cookie = String(page.cookie || '');
    check(noOrigin.status === 403 && nullOrigin.status === 403 && crossSite.status === 403 && sameSite.status === 403 && page.status === 200 && oldBrowser.status === 200 && typeof page.body.pass === 'string' && cookie.startsWith(`${PASS_COOKIE}=`) && /; HttpOnly/.test(cookie) && /; SameSite=Strict/.test(cookie) && /; Path=\//.test(cookie) && !cookie.includes(page.body.pass), `a pass is given to the page's own fetch only: no Origin, Origin "null", another site: 403; the cookie is HttpOnly, SameSite=Strict, and is not the header's value (${[noOrigin, nullOrigin, crossSite, sameSite, page, oldBrowser].map((r) => r.status).join(' ')})`);

    // 2. what a pass is: the cookie and the header that goes with it
    const jar = cookie.split(';')[0];
    const req = (c, h) => ({ headers: { ...(c ? { cookie: c } : {}), ...(h ? { [PASS_HEADER]: h } : {}) } });
    const id = jar.slice(PASS_COOKIE.length + 1).split('.')[0];
    const forged = `${PASS_COOKIE}=${id}.${'A'.repeat(43)}`;
    const both = pp.valid(req(`a=1; ${jar}`, page.body.pass));
    const cookieOnly = pp.valid(req(jar, null));
    const headerOnly = pp.valid(req(null, page.body.pass));
    const wrongHeader = pp.valid(req(jar, `${page.body.pass.slice(0, -2)}xx`));
    const forgedCookie = pp.valid(req(forged, page.body.pass));
    // a second browser: its own id; its header does not go with the first one's cookie
    const second = ask({ origin: 'http://127.0.0.1:3939' });
    const crossed = pp.valid(req(jar, second.body.pass));
    // a browser that has a good cookie (another tab) gets the same pass, and no new cookie
    const tab = ask({ origin: 'http://127.0.0.1:3939', cookie: jar });
    check(both && !cookieOnly && !headerOnly && !wrongHeader && !forgedCookie && !crossed && second.body.pass !== page.body.pass && tab.status === 200 && tab.body.pass === page.body.pass && !tab.cookie, `a pass is the cookie and its header together: the cookie alone, the header alone, a changed header, a made-up cookie, or another browser's header are refused; another tab of the same browser gets the same pass (${J({ both, cookieOnly, headerOnly, wrongHeader, forgedCookie, crossed })})`);

    // 3. the secret: kept in the data folder (0600), read back after a restart; another data folder does not know it
    const file = path.join(dir, PASS_FILE);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const mode = process.platform === 'win32' ? 0o600 : fs.statSync(file).mode & 0o777;
    const restarted = new PagePass({ dataDir: dir }).valid(req(jar, page.body.pass));
    const elsewhere = new PagePass({ dataDir: other }).valid(req(jar, page.body.pass));
    check(PASS_FILE === 'page-pass.json' && /^[A-Za-z0-9_-]{43}$/.test(saved.secret) && mode === 0o600 && restarted && !elsewhere && !fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), `the secret is kept in page-pass.json (0600) and read back: a pass still works after a restart; a server on another data folder refuses it (${J({ mode: mode.toString(8), restarted, elsewhere })})`);

    // 4. which requests need a pass: every change through /api/, except the pass itself, the sign-in page, the MCP
    //    endpoints (their own tokens) and the restart's handover
    const table = [
      ['GET', '/api/sessions', false],
      ['HEAD', '/api/sessions', false],
      ['OPTIONS', '/api/approval', false],
      ['GET', '/api/events', false],
      ['POST', '/api/approval', true],
      ['POST', '/api/sessions/abc/question', true],
      ['POST', '/api/turn', true],
      ['POST', '/api/sessions', true],
      ['PATCH', '/api/sessions/abc', true],
      ['DELETE', '/api/sessions/abc', true],
      ['POST', '/api/sessions/abc/turn', true],
      ['PUT', '/api/settings', true],
      ['PUT', '/api/sessions/abc/permission', true],
      ['POST', '/api/prohibitions', true],
      ['POST', '/api/signin/show', true],
      ['POST', '/api/signin/rotate', true],
      ['POST', '/api/signin/qr', true],
      ['POST', '/api/server/restart', true],
      ['POST', '/api/progress/ops', true],
      ['POST', '/api/push/presence', true],
      ['POST', '/api/pass', false],
      ['POST', '/api/signin', false],
      ['POST', '/api/signout', false],
      ['POST', '/api/gm/mcp', false],
      ['POST', '/api/swarm/mcp', false],
      ['POST', '/api/server/handover', false],
      ['POST', '/api/passx', true],
      ['POST', '/api/gm/mcp/x', true],
      ['POST', '/signin', false],
    ];
    const wrong = table.filter(([m, p, want]) => needsPass(m, p) !== want).map(([m, p, want]) => `${m} ${p} → ${!want}`);
    check(!wrong.length, `every change through /api/ needs the pass (answers, settings, permission modes, prohibitions, the sign-in token, a restart); reads, the pass itself, the sign-in, the MCP endpoints and the handover do not (${wrong.join(' | ') || 'all right'})`);

    // 5. kept from the AI: page-pass.json is a key file; neither the secret nor a pass is in its commands' environment
    const data = tools.OFF_LIMITS[0];
    const kfile = path.join(data, 'page-pass.json');
    const msys = (p) => p.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/${d.toLowerCase()}/`).replace(/\\/g, '/');
    const cmds = [`cat ${msys(kfile)}`, `type "${kfile}"`, `Get-Content ${kfile}`, `cp ${msys(kfile)} /tmp/x`, `node -e "require('fs').readFileSync('${msys(kfile)}')"`, `grep -r secret ${msys(data)}/page-pass.json`];
    const missed = cmds.filter((c) => !tools.touchesKeys(c, os.tmpdir()));
    const readFull = await tools.executeTool('read_file', { path: kfile }, os.tmpdir(), undefined, { full: true });
    const envText = Object.values(tools.safeEnv()).join('\n');
    check(tools.keyShapeOf(kfile) === 'page-pass.json' && !missed.length && !readFull.ok && /key files/.test(readFull.output) && !envText.includes(saved.secret) && !envText.includes(page.body.pass) && !envText.includes(id), `page-pass.json is a key file (commands that name it get the built-in prohibition's warning, the file tools refuse it); the secret and the pass are not in the AI's commands' environment (missed: ${missed.join(' | ') || 'none'})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
}

export async function passServerChecks({ check, port, dataDir }) {
  const host = `127.0.0.1:${port}`;
  // 1. a program on this PC (curl, Node's http): no Origin, no cookie → every change is refused, reads are not
  const plain = { id: 'no-such-boss', decision: 'allow' };
  const tries = [
    ['POST', '/api/approval', plain],
    ['POST', '/api/sessions/nope/question', { id: 'no-such-card', answers: {} }],
    ['POST', '/api/sessions', {}],
    ['PUT', '/api/settings', { defaultPermission: 'full' }],
    ['PATCH', '/api/sessions/nope', { title: 'x' }],
    ['DELETE', '/api/sessions/nope', undefined],
    ['POST', '/api/sessions/nope/turn', { content: 'x' }],
    ['POST', '/api/turn', { content: 'x' }],
    ['POST', '/api/signin/show', {}],
    ['POST', '/api/server/restart', { when: 'now' }],
  ];
  const settingsText = () => {
    try {
      return fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8');
    } catch {
      return null;
    }
  };
  const before = settingsText();
  const refused = [];
  for (const [m, p, b] of tries) refused.push([m, p, await raw(port, m, p, { body: b })]);
  const notRefused = refused.filter(([, , r]) => !(r.status === 403 && r.json && r.json.pass === 'needed' && /画面|page/.test(r.json.error || ''))).map(([m, p, r]) => `${m} ${p} → ${r.status}`);
  const reads = await Promise.all(['/api/sessions', '/api/config', '/api/settings'].map((p) => raw(port, 'GET', p)));
  const sseRead = await raw(port, 'GET', '/api/events');
  check(!notRefused.length && reads.every((r) => r.status === 200) && sseRead.status === 200 && settingsText() === before, `without the page pass (as curl or Node's http send it), every change is refused with 403 and a line saying why: the BOSS's answer, a choice card, a new session, the settings (a permission mode), a turn, the sign-in token, a restart; reads and the event stream still work; the settings file is unchanged (${notRefused.join(' | ') || 'all refused'})`);

  // 2. the handshake: only a page's fetch (Origin from an allowed host; Sec-Fetch-Site same-origin when sent)
  const hs = (headers) => raw(port, 'POST', '/api/pass', { body: {}, headers: { Host: host, ...headers } });
  const hNone = await hs({});
  const hEvil = await hs({ Origin: 'http://evil.example' });
  const hCross = await hs({ Origin: `http://${host}`, 'Sec-Fetch-Site': 'cross-site' });
  const hPage = await hs({ Origin: `http://${host}`, 'Sec-Fetch-Site': 'same-origin' });
  const hText = await raw(port, 'POST', '/api/pass', { body: 'x', headers: { Host: host, Origin: `http://${host}`, 'Content-Type': 'text/plain' } });
  const set = String([].concat(hPage.headers['set-cookie'] || [])[0] || '');
  check(hNone.status === 403 && !hNone.headers['set-cookie'] && hEvil.status === 403 && hCross.status === 403 && hText.status >= 400 && hPage.status === 200 && hPage.json && typeof hPage.json.pass === 'string' && /HttpOnly/i.test(set) && /SameSite=Strict/i.test(set), `the pass is given to the page's fetch only: without Origin, from another site, cross-site, or not JSON it is refused (${[hNone, hEvil, hCross, hText, hPage].map((r) => r.status).join(' ')})`);

  // 3. with the pass the change reaches its handler; half a pass is no pass
  const p = await fetchPass(port);
  const withPass = await raw(port, 'POST', '/api/approval', { body: plain, headers: passHeaders(p) });
  const cookieOnly = await raw(port, 'POST', '/api/approval', { body: plain, headers: { Cookie: p.cookie } });
  const headerOnly = await raw(port, 'POST', '/api/approval', { body: plain, headers: { 'X-Crunch-Pass': p.header } });
  const sseNo = await raw(port, 'POST', '/api/turn', { body: { content: 'x' } });
  check(withPass.status === 404 && cookieOnly.status === 403 && cookieOnly.json.pass === 'needed' && headerOnly.status === 403 && headerOnly.json.pass === 'needed' && sseNo.status === 403, `with the pass, the answer reaches the approvals (no such BOSS: 404); the cookie alone or the header alone is refused (${[withPass, cookieOnly, headerOnly, sseNo].map((r) => r.status).join(' ')})`);

  // 4. the endpoints that need no pass still answer for themselves (the MCP endpoints: their own tokens)
  const mcp = await raw(port, 'POST', '/api/gm/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  const swarm = await raw(port, 'POST', '/api/swarm/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  const signin = await raw(port, 'POST', '/api/signin', { body: { token: 'x' } });
  const open = [mcp, swarm, signin].filter((r) => r.json && r.json.pass === 'needed').length;
  check(!open && mcp.status !== 200 && swarm.status !== 200, `the MCP endpoints and the sign-in are not behind the pass, and the MCP endpoints still want their own token (${[mcp, swarm, signin].map((r) => r.status).join(' ')})`);
}

// before the server stops: a pass as a page left open holds it
export async function passRestartPrepare({ port }) {
  return fetchPass(port);
}
// after it started again on the same data folder: that pass still works, as it is
export async function passRestartChecks(pass, { check, port }) {
  const r = await raw(port, 'POST', '/api/approval', { body: { id: 'no-such-boss', decision: 'deny' }, headers: passHeaders(pass) });
  check(r.status === 404, `a page left open keeps its pass across a server restart: its answer reaches the approvals (${r.status}${r.json && r.json.pass ? ' pass needed' : ''})`);
}
