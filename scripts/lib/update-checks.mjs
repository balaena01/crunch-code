// Checks for the new-version notice (server/update.js). Called from scripts/server-test.js. It starts its own test
// servers (scripts/lib/testserver.mjs: fake CLIs, a temporary data folder, the mock model) and a fake latest.json on
// this computer (CRUNCH_UPDATE_URL); the real network is never used. Every process it started is stopped by its id.
//   - a newer version: GET /api/update says show, the pages hear { type: 'update' }; the fake was asked for the file
//     with the plain User-Agent and nothing of the user's (no query, no cookie)
//   - "don't tell me about this version": no bar, kept after a restart; a newer version shows again
//   - the same version: no bar
//   - a broken file: no bar, the last good answer is kept, the server goes on
//   - off in OPTIONS → DATA: nothing is read; CRUNCH_UPDATE_CHECK=off: off and locked
//   - a test server (the mock) without CRUNCH_UPDATE_URL reads nothing
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { keeper, startServer, portAnswers } from './testserver.mjs';
import { passFor, forgetPass, passHeaders, changes } from './page-pass.mjs';
import { readLatest, parseInstallerUrl, cleanSha256 } from '../../server/update.js';

const J = (v) => JSON.stringify(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const updateStats = { checks: 0, failed: 0 };

export async function updateChecks({ check, root }) {
  const c = (ok, msg) => {
    updateStats.checks++;
    if (!ok) updateStats.failed++;
    check(ok, msg);
  };
  let PORT = 4480;
  while (PORT < 4560 && (await portAnswers(PORT))) PORT++;
  const keep = keeper({ log: () => {} });
  const worlds = [];
  const world = () => {
    const w = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-update-'));
    keep.dirs.add(w);
    worlds.push(w);
    return w;
  };
  const current = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  // the fake site: /latest.json is `served` (an object, or a string for a broken file); /assets/<name> serves mock binaries
  let served = null;
  const mockAssets = new Map();
  const asked = [];
  const fake = http.createServer((q, res) => {
    asked.push({ url: q.url, headers: q.headers });
    if (q.url === '/latest.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(typeof served === 'string' ? served : J(served));
      return;
    }
    if (mockAssets.has(q.url)) {
      const buf = mockAssets.get(q.url);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length });
      res.end(buf);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const fakePort = fake.address().port;
  const URL_ = `http://127.0.0.1:${fakePort}/latest.json`;
  const latest = (version, extra = {}) => ({ version, date: '2030-01-02', notes: { ja: ['一行目', '二行目'], en: ['line one', 'line two'] }, url: 'https://crunchcode.app/changelog', ...extra });
  // a POST always carries JSON (the server refuses one without: server/index.js guard); a change carries the page pass,
  // as from the page (scripts/lib/page-pass.mjs)
  const req = async (method, p, body = method === 'POST' ? {} : undefined, extraHeaders = {}) => {
    const pass = changes(method) ? await passFor(PORT).catch(() => null) : null;
    return new Promise((resolve) => {
      const data = body ? Buffer.from(J(body)) : null;
      const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, timeout: 15000, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...passHeaders(pass), ...extraHeaders } }, (res) => {
        let t = '';
        res.on('data', (x) => (t += x));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(t);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, json });
        });
      });
      r.on('error', () => resolve({ status: 0, json: null }));
      r.on('timeout', () => r.destroy());
      r.end(data || undefined);
    });
  };
  const until = async (fn, ms) => {
    for (let i = 0; i < ms / 100; i++) {
      const v = await fn();
      if (v) return v;
      await sleep(100);
    }
    return null;
  };
  // the page's event feed: the 'update' events it hears
  const heard = [];
  const listen = () => {
    const r = http.get({ host: '127.0.0.1', port: PORT, path: '/api/events' }, (res) => {
      let buf = '';
      res.on('data', (d) => {
        buf += d;
        let at;
        while ((at = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, at);
          buf = buf.slice(at + 2);
          const line = block.split('\n').find((l) => l.startsWith('data:'));
          if (!line) continue;
          try {
            const ev = JSON.parse(line.slice(5));
            if (ev.type === 'update') heard.push(ev.update);
          } catch {
            /* not ours */
          }
        }
      });
    });
    r.on('error', () => {});
    return r;
  };
  let server = null;
  const start = async (w, env) => {
    server = await startServer({ root, world: w, port: PORT, keep, env: { CRUNCH_TEST_HOOKS: '1', CRUNCH_TEST_HARNESSES: 'off', ...env } });
  };
  const stop = async () => {
    if (server) await keep.stopAndWait(server.pid);
    server = null;
  };
  try {
    // ── a newer version, read 0.5 s after the start ──
    served = latest('9999.0.0');
    const w1 = world();
    await start(w1, { CRUNCH_UPDATE_URL: URL_, CRUNCH_TEST_UPDATE_FIRST: '500' });
    const feed = listen();
    const v1 = await until(async () => {
      const r = await req('GET', '/api/update');
      return r.json && r.json.latest ? r.json : null;
    }, 15000);
    c(v1 && v1.show === true && v1.newer === true && v1.current === current && v1.latest.version === '9999.0.0' && v1.latest.notes.ja.length === 2 && v1.latest.url === 'https://crunchcode.app/changelog' && v1.on === true && !v1.locked, `a newer version: the bar shows (${J(v1)})`);
    const first = asked[0];
    c(asked.length >= 1 && first.url === '/latest.json' && first.headers['user-agent'] === 'crunch-code' && !first.headers.cookie && !Object.keys(first.headers).some((h) => /^x-/i.test(h)), `the file is asked for with the plain User-Agent, no query, no cookie (${J(first && { url: first.url, headers: first.headers })})`);
    // the pages hear a check
    const before = heard.length;
    await req('POST', '/api/update/check');
    await until(() => heard.length > before, 3000);
    c(heard.length > before && heard[heard.length - 1].show === true, `every page hears the check ({ type: 'update' }: ${heard.length - before} event(s))`);
    // "don't tell me about this version": hidden, and still hidden after a restart
    const sk = await req('PUT', '/api/update', { skip: '9999.0.0' });
    c(sk.status === 200 && sk.json.show === false && sk.json.skipped === '9999.0.0' && sk.json.newer === true, `"don't tell me about this version" hides the bar (${J(sk.json)})`);
    feed.destroy();
    await stop();
    await start(w1, { CRUNCH_UPDATE_URL: URL_ });
    const v2 = (await req('GET', '/api/update')).json;
    c(v2 && v2.show === false && v2.skipped === '9999.0.0' && v2.latest && v2.latest.version === '9999.0.0', `after a restart the version stays hidden, and what was read is kept (${J(v2)})`);
    // a newer one shows again
    served = latest('9999.1.0');
    const v3 = (await req('POST', '/api/update/check')).json;
    c(v3 && v3.show === true && v3.latest.version === '9999.1.0', `a newer version than the hidden one shows again (${J(v3 && v3.latest)})`);
    // the same version as package.json: no bar
    served = latest(current);
    const v4 = (await req('POST', '/api/update/check')).json;
    c(v4 && v4.show === false && v4.newer === false && v4.latest.version === current, `the same version: no bar (${J(v4 && { show: v4.show, newer: v4.newer })})`);
    // a broken file: no bar, the last good answer kept, the server goes on
    served = '{ not json';
    const v5 = (await req('POST', '/api/update/check')).json;
    const alive = (await req('GET', '/api/server')).status === 200;
    c(v5 && v5.failed && v5.failed.why && v5.latest && v5.latest.version === current && v5.show === false && alive, `a broken file: no bar, the last good answer kept, the server goes on (${J(v5 && v5.failed)})`);
    // off in OPTIONS → DATA: nothing is read, no bar; on again
    served = latest('9999.2.0');
    const off = await req('PUT', '/api/update', { on: false });
    const n0 = asked.length;
    const v6 = (await req('POST', '/api/update/check')).json;
    c(off.status === 200 && off.json.on === false && v6 && v6.show === false && asked.length === n0, `off: nothing is read and no bar (${asked.length - n0} request(s))`);
    const on = await req('PUT', '/api/update', { on: true });
    c(on.status === 200 && on.json.on === true, 'on again');
    await stop();
    // ── CRUNCH_UPDATE_CHECK=off: off and locked, nothing read ──
    const n1 = asked.length;
    await start(world(), { CRUNCH_UPDATE_URL: URL_, CRUNCH_UPDATE_CHECK: 'off', CRUNCH_TEST_UPDATE_FIRST: '300' });
    await sleep(1200);
    const v7 = (await req('GET', '/api/update')).json;
    const put = await req('PUT', '/api/update', { on: true });
    await req('POST', '/api/update/check');
    c(v7 && v7.on === false && v7.locked === 'CRUNCH_UPDATE_CHECK' && put.status === 400 && asked.length === n1, `CRUNCH_UPDATE_CHECK=off: off, locked, nothing read (${put.status}, ${asked.length - n1} request(s))`);
    await stop();
    // ── a test server without CRUNCH_UPDATE_URL: reads nothing (not even crunchcode.app) ──
    await start(world(), { CRUNCH_TEST_UPDATE_FIRST: '300' });
    await sleep(1200);
    const v8 = (await req('POST', '/api/update/check')).json;
    c(v8 && v8.on === true && !v8.checkedAt && !v8.failed && !v8.latest, `a test server (the mock) without CRUNCH_UPDATE_URL reads nothing (${J(v8 && { checkedAt: v8.checkedAt, failed: v8.failed })})`);
    // git mode refuses desktop install endpoint
    const gitInst = await req('POST', '/api/update/install', { when: 'idle' });
    c(gitInst.status === 400 && v8 && v8.mode === 'git' && v8.canInstall === false, `git mode reports mode="git", canInstall=false and refuses POST /api/update/install (${gitInst.status})`);
    await stop();

    // ── unit checks: installer URL allowlist, SHA-256 validation, backward-compatible readLatest ──
    const validSha = 'a'.repeat(64);
    const goodUrl = 'https://github.com/balaena01/crunch-code/releases/download/v0.4.0/CrunchCode_0.4.0_x64-setup.exe';
    c(!!parseInstallerUrl(goodUrl) && parseInstallerUrl(goodUrl).tag === 'v0.4.0', 'parseInstallerUrl accepts allowlisted GitHub Release .exe URL');
    c(parseInstallerUrl('http://github.com/balaena01/crunch-code/releases/download/v0.4.0/setup.exe') === null, 'parseInstallerUrl rejects non-HTTPS GitHub URL');
    c(parseInstallerUrl('https://evil.example.com/balaena01/crunch-code/releases/download/v0.4.0/setup.exe') === null, 'parseInstallerUrl rejects non-allowlisted host');
    c(parseInstallerUrl('https://github.com/other/repo/releases/download/v0.4.0/setup.exe') === null, 'parseInstallerUrl rejects other GitHub repos');
    c(parseInstallerUrl('https://github.com/balaena01/crunch-code/releases/download/v0.4.0/setup.zip') === null, 'parseInstallerUrl rejects non-.exe installer');
    c(parseInstallerUrl(`${goodUrl}?token=1`) === null, 'parseInstallerUrl rejects query strings');
    c(cleanSha256(validSha.toUpperCase()) === validSha && cleanSha256('short') === null, 'cleanSha256 normalizes valid 64-hex and rejects invalid hashes');
    const parsedGood = readLatest(J(latest('0.4.0', { desktop: { win32_x64: { url: goodUrl, sha256: validSha, size: 12345 }, bad_host: { url: 'https://evil.example.com/x.exe', sha256: validSha } } })));
    c(parsedGood.desktop && parsedGood.desktop.win32_x64 && parsedGood.desktop.win32_x64.sha256 === validSha && !parsedGood.desktop.bad_host, 'readLatest keeps valid desktop installer entry and drops invalid host');
    const parsedPlain = readLatest(J(latest('0.4.0')));
    c(parsedPlain.desktop === null, 'readLatest keeps backward compatibility when desktop field is absent');

    // ── desktop (.exe) supervisor mode integration: recognition, remote block, SHA-256 fail/pass, fallback ──
    const wDesk = world();
    const deskData = path.join(wDesk, 'data');
    const deskWs = path.join(wDesk, 'project');
    fs.mkdirSync(deskData, { recursive: true });
    fs.mkdirSync(deskWs, { recursive: true });
    const platKey = `${process.platform}_${process.arch}`;
    const fakeInstallerBytes = Buffer.from('MZ-fake-nsis-installer-payload-for-update-checks');
    const fakeInstallerSha = crypto.createHash('sha256').update(fakeInstallerBytes).digest('hex');
    mockAssets.set('/CrunchCode_9999.4.0_setup.exe', fakeInstallerBytes);
    mockAssets.set('/CrunchCode_9999.3.0_bad_setup.exe', Buffer.from('MZ-tampered-payload'));

    // Start desktop-supervised Node server with piped stdin/stdout so we capture supervisor JSON events
    forgetPass(PORT);
    const fixtures = path.join(root, 'scripts', 'fixtures');
    const deskChild = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(PORT),
        CRUNCH_SUPERVISOR: 'desktop',
        CRUNCH_PROVIDER: 'mock',
        CRUNCH_WORKSPACE: deskWs,
        CRUNCH_DATA_DIR: deskData,
        CRUNCH_UPDATE_URL: URL_,
        CRUNCH_TEST_HOOKS: '1',
        CRUNCH_TEST_HARNESSES: 'off',
        CRUNCH_USAGE_AUTO: 'off',
        CRUNCH_KERNEL_FETCH: 'off',
        CRUNCH_SERVER_TAILSCALE: 'off',
        CRUNCH_TAILNET_USERS: 'remote@example.com',
        CRUNCH_CLAUDE_BIN: path.join(fixtures, 'fake-claude.mjs'),
        CRUNCH_CODEX_BIN: path.join(fixtures, 'fake-codex.mjs'),
      },
    });
    keep.track(deskChild.pid, 'desktop-update-server', false);
    const supEvents = [];
    let outBuf = '';
    deskChild.stdout.setEncoding('utf8');
    deskChild.stdout.on('data', (chunk) => {
      outBuf += chunk;
      let nl;
      while ((nl = outBuf.indexOf('\n')) >= 0) {
        const line = outBuf.slice(0, nl).trim();
        outBuf = outBuf.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        try {
          const ev = JSON.parse(line);
          if (ev && ev.crunch === 'supervisor') supEvents.push(ev);
        } catch {
          /* ignore */
        }
      }
    });
    const readyEv = await until(() => supEvents.find((e) => e.type === 'ready'), 15000);
    c(!!readyEv && readyEv.port === PORT, `desktop-supervised server emits ready on port ${PORT}`);

    // (a) No desktop metadata in latest.json -> mode="desktop", canInstall=false, fallback only
    served = latest('9999.2.0');
    const dNoMeta = (await req('POST', '/api/update/check')).json;
    const dNoMetaInst = await req('POST', '/api/update/install', { when: 'idle' });
    c(dNoMeta && dNoMeta.mode === 'desktop' && dNoMeta.local === true && dNoMeta.canInstall === false && dNoMetaInst.status === 400, `desktop mode without installer metadata reports canInstall=false and refuses install (${dNoMetaInst.status})`);

    // (b) Remote/forwarded requests see local=false on GET /api/update and get HTTP 403 on install/cancel
    served = latest('9999.3.0', {
      desktop: { [platKey]: { url: `http://127.0.0.1:${fakePort}/CrunchCode_9999.3.0_bad_setup.exe`, sha256: fakeInstallerSha } },
    });
    await req('POST', '/api/update/check');
    // X-Forwarded-For: 127.0.0.1 and Tailscale-User-Login: remote@example.com (allowed via CRUNCH_TAILNET_USERS)
    // both pass guard/tailnet/signin and reach appRoute, proving isLocalRequest(req) enforces local-only directly
    const remGet = await req('GET', '/api/update', undefined, { 'X-Forwarded-For': '127.0.0.1' });
    const remGetTs = await req('GET', '/api/update', undefined, { 'Tailscale-User-Login': 'remote@example.com' });
    const remPost1 = await req('POST', '/api/update/install', { when: 'idle' }, { 'X-Forwarded-For': '127.0.0.1' });
    const remPost2 = await req('POST', '/api/update/install', { when: 'idle' }, { 'Tailscale-User-Login': 'remote@example.com' });
    const remDel = await req('DELETE', '/api/update/install', undefined, { 'X-Forwarded-For': '127.0.0.1' });
    c(
      remGet.status === 200 &&
        remGet.json &&
        remGet.json.local === false &&
        remGetTs.status === 200 &&
        remGetTs.json &&
        remGetTs.json.local === false &&
        remPost1.status === 403 &&
        remPost2.status === 403 &&
        remDel.status === 403,
      `remote/forwarded requests get local=false and HTTP 403 on install/cancel (get=${remGet.status}/${remGet.json && remGet.json.local}, tsGet=${remGetTs.status}/${remGetTs.json && remGetTs.json.local}, posts=${remPost1.status}/${remPost2.status}, del=${remDel.status})`,
    );

    // (c) SHA-256 mismatch -> fails safely, no .exe written, no install_update event emitted
    const badStart = await req('POST', '/api/update/install', { when: 'idle' });
    const badDone = await until(async () => {
      const r = await req('GET', '/api/update');
      return r.json && r.json.install && r.json.install.phase === 'failed' ? r.json : null;
    }, 10000);
    const updatesDir = path.join(deskData, 'updates');
    const hasBadFile = fs.existsSync(updatesDir) && fs.readdirSync(updatesDir).some((f) => /\.exe$/i.test(f));
    const hasInstallEvAfterBad = supEvents.some((e) => e.type === 'install_update');
    c(badStart.status === 200 && badDone && badDone.install.whyKey === 'hashMismatch' && !hasBadFile && !hasInstallEvAfterBad, `SHA-256 mismatch stops safely without writing or launching (${J(badDone && badDone.install)})`);

    // (d) Download 404 failure -> fails safely with whyKey="download"
    served = latest('9999.3.5', {
      desktop: { [platKey]: { url: `http://127.0.0.1:${fakePort}/missing-9999.3.5.exe`, sha256: fakeInstallerSha } },
    });
    await req('POST', '/api/update/check');
    const missStart = await req('POST', '/api/update/install', { when: 'idle' });
    const missDone = await until(async () => {
      const r = await req('GET', '/api/update');
      return r.json && r.json.install && r.json.install.phase === 'failed' ? r.json : null;
    }, 10000);
    c(missStart.status === 200 && missDone && missDone.install.whyKey === 'download' && !supEvents.some((e) => e.type === 'install_update'), `download 404 fails safely with whyKey="download" (${J(missDone && missDone.install)})`);

    // (e) Valid download + matching SHA-256 -> writes verified .exe under DATA_DIR/updates and emits install_update
    served = latest('9999.4.0', {
      desktop: { [platKey]: { url: `http://127.0.0.1:${fakePort}/CrunchCode_9999.4.0_setup.exe`, sha256: fakeInstallerSha, size: fakeInstallerBytes.length } },
    });
    const dReady = (await req('POST', '/api/update/check')).json;
    c(dReady && dReady.mode === 'desktop' && dReady.canInstall === true && dReady.installer && dReady.installer.sha256 === fakeInstallerSha, 'desktop mode exposes verified installer metadata when present');
    const okStart = await req('POST', '/api/update/install', { when: 'idle' });
    const installEv = await until(() => supEvents.find((e) => e.type === 'install_update'), 10000);
    const savedPath = installEv && installEv.path;
    const savedMatches = !!savedPath && fs.existsSync(savedPath) && fs.readFileSync(savedPath).equals(fakeInstallerBytes);
    c(okStart.status === 200 && !!installEv && installEv.version === '9999.4.0' && installEv.sha256 === fakeInstallerSha && savedMatches, `verified download writes installer under DATA_DIR/updates and emits supervisor install_update (${J(installEv)})`);

    try {
      deskChild.stdin.write('quit\n');
    } catch {
      /* ignore */
    }
    await sleep(300);
    await keep.stopAndWait(deskChild.pid);

    // ── scripts/release.mjs: backward-compatible + --win-file / --win-installer / --win-sha256 ──
    const relRoot = world();
    fs.mkdirSync(path.join(relRoot, 'site'), { recursive: true });
    fs.writeFileSync(path.join(relRoot, 'package.json'), J({ name: 'crunch-code', version: '0.3.0' }));
    fs.writeFileSync(path.join(relRoot, 'site', 'changelog.json'), J([]));
    const fakeRelExe = path.join(relRoot, 'CrunchCode_0.4.0_x64-setup.exe');
    fs.writeFileSync(fakeRelExe, fakeInstallerBytes);

    execFileSync(process.execPath, [path.join(root, 'scripts', 'release.mjs'), '0.4.0', '--ja', '変更点', '--en', 'Change', '--date', '2030-01-02', '--root', relRoot], { stdio: 'pipe' });
    const relPlain = JSON.parse(fs.readFileSync(path.join(relRoot, 'site', 'latest.json'), 'utf8'));
    c(relPlain.version === '0.4.0' && relPlain.desktop === undefined, 'scripts/release.mjs without --win-* stays backward-compatible (no desktop field)');

    execFileSync(process.execPath, [path.join(root, 'scripts', 'release.mjs'), '0.4.0', '--ja', '変更点', '--en', 'Change', '--date', '2030-01-02', '--win-file', fakeRelExe, '--root', relRoot], { stdio: 'pipe' });
    const relWithFile = JSON.parse(fs.readFileSync(path.join(relRoot, 'site', 'latest.json'), 'utf8'));
    c(
      relWithFile.desktop &&
        relWithFile.desktop.win32_x64 &&
        relWithFile.desktop.win32_x64.sha256 === fakeInstallerSha &&
        relWithFile.desktop.win32_x64.size === fakeInstallerBytes.length &&
        relWithFile.desktop.win32_x64.url === 'https://github.com/balaena01/crunch-code/releases/download/v0.4.0/CrunchCode_0.4.0_x64-setup.exe',
      `scripts/release.mjs --win-file writes desktop.win32_x64 URL, SHA-256, and size (${J(relWithFile.desktop)})`,
    );

    let badReleaseFailed = false;
    try {
      execFileSync(process.execPath, [path.join(root, 'scripts', 'release.mjs'), '0.4.0', '--ja', '変更点', '--en', 'Change', '--win-installer', 'https://evil.example.com/x.exe', '--win-sha256', fakeInstallerSha, '--dry-run', '--root', relRoot], { stdio: 'pipe' });
    } catch {
      badReleaseFailed = true;
    }
    c(badReleaseFailed, 'scripts/release.mjs rejects non-allowlisted --win-installer host');
  } catch (err) {
    c(false, `update checks threw: ${(err && err.stack) || err}`);
  } finally {
    await stop();
    fake.close();
    for (const w of worlds) await keep.removeDir(w);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  let passed = 0;
  let failed = 0;
  const check = (ok, msg) => {
    if (ok) {
      passed++;
      console.log(`  ok   ${msg}`);
    } else {
      failed++;
      console.error(`  FAIL ${msg}`);
    }
  };
  await updateChecks({ check, root });
  console.log(`\nupdate-checks: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
