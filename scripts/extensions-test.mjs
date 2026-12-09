// Unit & API integration tests for optional Extensions (Crunch Sh & Crunch Mouse):
//   - mouse/release.json unpublished safe handling
//   - SHA-256 verification pass / mismatch rejection + atomic placement (zero real GitHub calls)
//   - Crunch Mouse binary resolution priority order (env > local build > downloaded release > PATH)
//   - ExtensionsManager install / uninstall / non-Windows handling for Crunch Sh & Crunch Mouse
//   - Local-only 403 guard, page pass, and live REST API on an isolated non-3939 test server
import { TEST_DATA_DIR } from './lib/test-env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDataDir, testPath } from './lib/test-paths.mjs';
import {
  sha256,
  readMouseRelease,
  isMouseReleaseReady,
  mouseFetchedPath,
  verifyMouseFetched,
  fetchMouseBinary,
  removeMouseBinary,
} from '../server/mouse-release.js';
import { discoverCrunchMouse } from '../server/computer-use.js';
import { ExtensionsManager } from '../server/extensions.js';
import { keeper, startServer } from './lib/testserver.mjs';
import { fetchPass, passHeaders } from './lib/page-pass.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRATCH_BASE = process.env.CRUNCH_SCRATCH || os.tmpdir();
const TMP_DIR = path.join(SCRATCH_BASE, `ext-test-${Date.now().toString(36)}-${process.pid}`);
fs.mkdirSync(TMP_DIR, { recursive: true });
await checkDataDir();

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

try {
  // ── 1. mouse/release.json pinned + unpublished safe handling ────────────
  {
    const rel = readMouseRelease();
    check(!!rel && rel.repo === 'balaena01/crunch-mouse', 'mouse/release.json loads with balaena01/crunch-mouse repo');
    check(isMouseReleaseReady(rel, 'win32-x64') === true, 'pinned mouse/release.json reports releaseReady=true for win32-x64');

    const pendingRel = { repo: 'balaena01/crunch-mouse', tag: null, status: 'pending', files: {} };
    check(isMouseReleaseReady(pendingRel, 'win32-x64') === false, 'pending release reports releaseReady=false safely');

    let downloadCalled = false;
    const res = await fetchMouseBinary({
      release: pendingRel,
      dataDir: path.join(TMP_DIR, 'pending-data'),
      platform: 'win32-x64',
      download: async () => {
        downloadCalled = true;
        return Buffer.from('nope');
      },
    });
    check(res.path === null && res.code === 'unreleased' && !downloadCalled, 'fetchMouseBinary handles pending release safely without calling network');
  }

  // ── 2. fetchMouseBinary SHA-256 pass/mismatch + non-Windows guard ───────
  {
    const dataDir = path.join(TMP_DIR, 'mouse-fetch-data');
    const goodBytes = Buffer.from('MZ-mock-crunch-mouse-binary-v0.3.0');
    const goodHash = sha256(goodBytes);
    const pinnedRel = {
      repo: 'balaena01/crunch-mouse',
      tag: 'v0.3.0',
      files: {
        'win32-x64': { name: 'crunch-mouse-win32-x64.exe', sha256: goodHash },
      },
    };

    // Non-Windows refused cleanly
    const nonWin = await fetchMouseBinary({ release: pinnedRel, dataDir, platform: 'darwin-arm64' });
    check(nonWin.path === null && nonWin.code === 'unsupportedPlatform', 'fetchMouseBinary rejects non-Windows platform cleanly');

    // Mismatched SHA-256 rejected and nothing written
    const badRes = await fetchMouseBinary({
      release: pinnedRel,
      dataDir,
      platform: 'win32-x64',
      download: async () => Buffer.from('TAMPERED-BINARY'),
    });
    const expectedDest = mouseFetchedPath(pinnedRel, { dataDir, platform: 'win32-x64' });
    check(badRes.path === null && badRes.code === 'sha256Mismatch' && !fs.existsSync(expectedDest), 'fetchMouseBinary rejects SHA-256 mismatch and writes nothing');

    // Matching SHA-256 succeeds and writes atomically to DATA_DIR/extensions/crunch-mouse/<tag>/win32-x64/crunch-mouse.exe
    const okRes = await fetchMouseBinary({
      release: pinnedRel,
      dataDir,
      platform: 'win32-x64',
      download: async () => goodBytes,
    });
    check(okRes.code === 'ok' && okRes.path === expectedDest && fs.existsSync(expectedDest), 'fetchMouseBinary writes verified binary to extensions/crunch-mouse/<tag>/win32-x64/crunch-mouse.exe');
    check(verifyMouseFetched({ release: pinnedRel, dataDir, platform: 'win32-x64' }).path === expectedDest, 'verifyMouseFetched verifies downloaded binary SHA-256');

    // Remove downloaded binary cleanly
    const rm = removeMouseBinary({ dataDir });
    check(rm.removed === true && !fs.existsSync(expectedDest), 'removeMouseBinary deletes downloaded crunch-mouse files cleanly');
  }

  // ── 3. Crunch Mouse binary resolution priority order ────────────────────
  {
    const fakeRoot = path.join(TMP_DIR, 'fake-repo');
    const fakeData = path.join(TMP_DIR, 'fake-data');
    const fakePathDir = path.join(TMP_DIR, 'fake-path');
    fs.mkdirSync(fakeRoot, { recursive: true });
    fs.mkdirSync(fakePathDir, { recursive: true });

    const binName = process.platform === 'win32' ? 'crunch-mouse.exe' : 'crunch-mouse';
    const envBin = path.join(TMP_DIR, 'env-mouse.exe');
    const localBin = path.join(fakeRoot, 'binaries', binName);
    const pathBin = path.join(fakePathDir, binName);
    const relBytes = Buffer.from('MZ-release-crunch-mouse');
    const relObj = {
      repo: 'balaena01/crunch-mouse',
      tag: 'v0.3.1',
      files: { 'win32-x64': { name: 'crunch-mouse-win32-x64.exe', sha256: sha256(relBytes) } },
    };
    const relDest = mouseFetchedPath(relObj, { dataDir: fakeData, platform: 'win32-x64' });

    fs.writeFileSync(pathBin, 'path-bin');
    fs.mkdirSync(path.dirname(relDest), { recursive: true });
    fs.writeFileSync(relDest, relBytes);

    // Downloaded verified release beats PATH
    const dRel = discoverCrunchMouse({
      env: { PATH: fakePathDir },
      rootDir: fakeRoot,
      dataDir: fakeData,
      release: relObj,
      platform: 'win32-x64',
    });
    check(dRel.available && dRel.source === 'release' && dRel.binaryPath === path.resolve(relDest) && dRel.tag === 'v0.3.1', 'discoverCrunchMouse selects verified downloaded release over PATH');

    // Local staged build beats downloaded release
    fs.mkdirSync(path.dirname(localBin), { recursive: true });
    fs.writeFileSync(localBin, 'local-bin');
    const dLocal = discoverCrunchMouse({
      env: { PATH: fakePathDir },
      rootDir: fakeRoot,
      dataDir: fakeData,
      release: relObj,
      platform: 'win32-x64',
    });
    check(dLocal.available && dLocal.source === 'staged' && dLocal.binaryPath === path.resolve(localBin), 'discoverCrunchMouse prefers local build over downloaded release');

    // CRUNCH_MOUSE_BIN env var beats local build
    fs.writeFileSync(envBin, 'env-bin');
    const dEnv = discoverCrunchMouse({
      env: { CRUNCH_MOUSE_BIN: envBin, PATH: fakePathDir },
      rootDir: fakeRoot,
      dataDir: fakeData,
      release: relObj,
      platform: 'win32-x64',
    });
    check(dEnv.available && dEnv.source === 'env' && dEnv.binaryPath === path.resolve(envBin), 'discoverCrunchMouse prefers CRUNCH_MOUSE_BIN over local build');

    // Tampered downloaded release is ignored (falls back to PATH)
    fs.rmSync(localBin, { force: true });
    fs.writeFileSync(relDest, 'TAMPERED');
    const dTampered = discoverCrunchMouse({
      env: { PATH: fakePathDir },
      rootDir: fakeRoot,
      dataDir: fakeData,
      release: relObj,
      platform: 'win32-x64',
    });
    check(dTampered.available && dTampered.source === 'path' && dTampered.binaryPath === path.resolve(pathBin), 'discoverCrunchMouse ignores tampered downloaded binary and falls back safely');
  }

  // ── 4. ExtensionsManager unit tests (Crunch Sh + Crunch Mouse, DI mock) ─
  {
    const extData = path.join(TMP_DIR, 'mgr-data');
    const shBytes = Buffer.from('MZ-mock-crunch-sh-binary');
    const shSrcHash = 'a'.repeat(64);
    const shRel = {
      repo: 'balaena01/crunch-code',
      tag: 'sh-v0.9.9',
      source: shSrcHash,
      files: {
        'win32-x64': { name: 'crunch-sh-win32-x64.exe', sha256: sha256(shBytes) },
        'linux-x64': { name: 'crunch-sh-linux-x64', sha256: sha256(shBytes) },
      },
    };
    const mouseBytes = Buffer.from('MZ-mock-crunch-mouse-binary');
    const mouseRel = {
      repo: 'balaena01/crunch-mouse',
      tag: 'v0.4.0',
      files: {
        'win32-x64': { name: 'crunch-mouse-win32-x64.exe', sha256: sha256(mouseBytes) },
      },
    };
    const fakeSettings = { crunchSh: true, computerUseMcp: false, env: { locks: {} } };
    const noSiblingRoot = path.join(TMP_DIR, 'empty-root');
    fs.mkdirSync(noSiblingRoot, { recursive: true });

    const mgr = new ExtensionsManager({
      settings: fakeSettings,
      dataDir: extData,
      platform: 'win32',
      arch: 'x64',
      env: () => ({ PATH: '' }),
      shRelease: shRel,
      mouseRelease: mouseRel,
      localShBin: path.join(TMP_DIR, 'nonexistent-local-sh.exe'),
      expectedShSource: shSrcHash,
      discoverMouse: (o) => discoverCrunchMouse({ ...o, rootDir: noSiblingRoot }),
    });

    const initial = await mgr.list();
    check(initial.extensions.length === 2 && initial.isWindows === true, 'ExtensionsManager.list returns Crunch Sh and Crunch Mouse');
    check(initial.extensions[0].id === 'crunch-sh' && initial.extensions[0].installed === false, 'Crunch Sh starts uninstalled in isolated data dir');
    check(initial.extensions[1].id === 'crunch-mouse' && initial.extensions[1].installed === false, 'Crunch Mouse starts uninstalled in isolated data dir');

    // Crunch Sh SHA-256 mismatch refused
    const shBad = await mgr.install('crunch-sh', { download: async () => Buffer.from('WRONG-SH') });
    check(shBad.ok === false && shBad.errorCode === 'sha256Mismatch', 'ExtensionsManager rejects Crunch Sh SHA-256 mismatch');

    // Crunch Sh install + uninstall
    const shOk = await mgr.install('crunch-sh', { download: async () => shBytes });
    check(shOk.ok === true && shOk.extension.installed === true && shOk.extension.downloaded === true && shOk.extension.canUninstall === true, 'ExtensionsManager installs Crunch Sh with SHA-256 verification');
    const shRm = await mgr.uninstall('crunch-sh');
    check(shRm.ok === true && shRm.removed === true && shRm.extension.installed === false && shRm.extension.downloaded === false, 'ExtensionsManager uninstalls downloaded Crunch Sh cleanly');

    // Crunch Mouse install + uninstall
    const mouseOk = await mgr.install('crunch-mouse', { download: async () => mouseBytes });
    check(mouseOk.ok === true && mouseOk.extension.installed === true && mouseOk.extension.source === 'release' && mouseOk.extension.downloaded === true, 'ExtensionsManager installs Crunch Mouse with SHA-256 verification');
    const mouseRm = await mgr.uninstall('crunch-mouse');
    check(mouseRm.ok === true && mouseRm.removed === true && mouseRm.extension.installed === false && mouseRm.extension.downloaded === false, 'ExtensionsManager uninstalls downloaded Crunch Mouse cleanly');

    // Unknown extension id
    const unk = await mgr.install('unknown-ext');
    check(unk.ok === false && unk.status === 404 && unk.errorCode === 'unknown', 'ExtensionsManager rejects unknown extension id with 404');

    // Non-Windows platform: Crunch Mouse is unsupported, Crunch Sh stays supported
    const linuxMgr = new ExtensionsManager({
      settings: fakeSettings,
      dataDir: path.join(TMP_DIR, 'linux-data'),
      platform: 'linux',
      arch: 'x64',
      env: () => ({ PATH: '' }),
      shRelease: shRel,
      mouseRelease: mouseRel,
      localShBin: path.join(TMP_DIR, 'nonexistent-local-sh'),
      expectedShSource: shSrcHash,
    });
    const linuxList = await linuxMgr.list();
    const linuxMouse = linuxList.extensions.find((e) => e.id === 'crunch-mouse');
    const linuxSh = linuxList.extensions.find((e) => e.id === 'crunch-sh');
    check(linuxSh.supported === true && linuxMouse.supported === false && linuxMouse.source === 'unsupported', 'Non-Windows list marks Crunch Sh supported and Crunch Mouse Windows-only');
    const linuxMouseInstall = await linuxMgr.install('crunch-mouse', { download: async () => mouseBytes });
    check(linuxMouseInstall.ok === false && linuxMouseInstall.status === 400 && linuxMouseInstall.errorCode === 'unsupportedPlatform', 'Non-Windows install of Crunch Mouse returns 400 unsupportedPlatform');
  }

  // ── 5. REST API /api/extensions on isolated non-3939 test server ────────
  {
    const port = await findFreePort();
    const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-ext-world-'));
    const keep = keeper();
    const srv = await startServer({
      root: ROOT,
      world,
      port,
      keep,
      env: {
        CRUNCH_MOUSE_BIN: 'off',
        CRUNCH_MOUSE_BASE_URL: 'not-a-valid-url',
        CRUNCH_ALLOWED_HOSTS: `box.tail1234.ts.net:${port}`,
      },
    });
    try {
      const listOk = await reqJson({ port, method: 'GET', reqPath: '/api/extensions' });
      check(
        listOk.status === 200 &&
        listOk.json &&
        Array.isArray(listOk.json.extensions) &&
        listOk.json.extensions.map((e) => e.id).join(',') === 'crunch-sh,crunch-mouse',
        'GET /api/extensions returns Crunch Sh and Crunch Mouse on 127.0.0.1',
      );

      // Remote / Tailnet requests rejected with 403
      const rTail = await reqJson({
        port,
        method: 'GET',
        reqPath: '/api/extensions',
        headers: { 'Tailscale-User-Login': 'remote@example.test' },
      });
      check(rTail.status === 403, 'GET /api/extensions returns 403 for Tailscale remote request');

      const rXff = await reqJson({
        port,
        method: 'GET',
        reqPath: '/api/extensions',
        headers: { 'X-Forwarded-For': '100.64.0.9' },
      });
      check(rXff.status === 403, 'GET /api/extensions returns 403 for X-Forwarded-For request');

      // POST install without page pass rejected with 403
      const noPass = await reqJson({
        port,
        method: 'POST',
        reqPath: '/api/extensions/crunch-mouse/install',
        headers: { Origin: `http://127.0.0.1:${port}` },
        body: {},
      });
      check(noPass.status === 403, 'POST /api/extensions/crunch-mouse/install requires page pass');

      // POST install with page pass fails cleanly without touching network (invalid mirror on win32, unsupportedPlatform elsewhere)
      const pass = await fetchPass(port);
      const pHdrs = { Origin: `http://127.0.0.1:${port}`, ...passHeaders(pass) };
      const expectStatus = process.platform === 'win32' ? 502 : 400;
      const expectCode = process.platform === 'win32' ? 'downloadFailed' : 'unsupportedPlatform';
      const instJa = await reqJson({
        port,
        method: 'POST',
        reqPath: '/api/extensions/crunch-mouse/install',
        headers: { ...pHdrs, 'X-Crunch-Lang': 'ja' },
        body: {},
      });
      check(
        instJa.status === expectStatus &&
        instJa.json &&
        instJa.json.errorCode === expectCode &&
        typeof instJa.json.error === 'string' &&
        instJa.json.error.length > 0 &&
        !instJa.json.error.includes('release.json'),
        `POST /api/extensions/crunch-mouse/install returns clean localized ${expectStatus} (${expectCode}) without internal jargon`,
      );

      const instEn = await reqJson({
        port,
        method: 'POST',
        reqPath: '/api/extensions/crunch-mouse/install',
        headers: { ...pHdrs, 'X-Crunch-Lang': 'en' },
        body: {},
      });
      check(
        instEn.status === expectStatus &&
        instEn.json &&
        instEn.json.errorCode === expectCode &&
        typeof instEn.json.error === 'string' &&
        instEn.json.error.length > 0,
        `POST /api/extensions/crunch-mouse/install returns clean English ${expectStatus} (${expectCode})`,
      );

      const badId = await reqJson({
        port,
        method: 'POST',
        reqPath: '/api/extensions/nonexistent/install',
        headers: pHdrs,
        body: {},
      });
      check(badId.status === 404 && badId.json && badId.json.errorCode === 'unknown', 'POST /api/extensions/nonexistent/install returns 404');

      const delOk = await reqJson({
        port,
        method: 'DELETE',
        reqPath: '/api/extensions/crunch-mouse/install',
        headers: pHdrs,
      });
      check(delOk.status === 200 && delOk.json && delOk.json.ok === true, 'DELETE /api/extensions/crunch-mouse/install succeeds safely when nothing downloaded');
    } finally {
      await keep.stopAndWait(srv.pid);
      await keep.removeDir(world);
    }
  }
} finally {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
    fs.rmSync(testPath(TEST_DATA_DIR), { recursive: true, force: true });
  } catch {
    /* scratch cleanup best effort */
  }
}

console.log(`\nextensions-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
