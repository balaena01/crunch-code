// Run only the GameMaster checks (scripts/lib/gm-checks.mjs) of a Crunch Code copy, without the rest of
// scripts/server-test.js. unit = gmUnitChecks in this process; server = a test server of its own (mock model, fake
// CLIs, its own data folder in the OS temp folder) for gmServerChecks, then one restart for gmRestartChecks.
// Every check line goes to <out>/gm-<mode>-<time>.log as PASS / FAIL; the screen shows FAIL lines and the count.
// The script stops only the server process id it started, and removes only the temp folder it made.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HELP = `Usage: node gm-run.mjs --repo <path> --mode <unit|server|all> --out <folder> [options]

  --repo <path>     the Crunch Code copy to test (the folder with server/ and scripts/)
  --mode <m>        unit   gmUnitChecks in this process
                    server gmServerChecks on a test server, then gmRestartChecks after one restart
                    all    unit, then server
  --out <folder>    where the log goes (absolute path; your scratch folder, not the repository)
  --port <n>        the test server's port (default: a free one in 4100-4179; 3939 is refused)
  --show <regex>    also print PASS lines whose text matches (for example "in FULL")
  --no-restart      server mode without the restart part
  --keep-temp       keep the temp data folder (its path is printed)
  --help            this text

Exit code: 0 all passed, 1 a check failed or threw, 2 wrong arguments.
No real model is called: CRUNCH_PROVIDER=mock and the fake CLIs in <repo>/scripts/fixtures.`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || !argv.length) {
  console.log(HELP);
  process.exit(argv.length ? 0 : 2);
}
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const bad = (msg) => {
  console.log(`gm-run: ${msg}\n\n${HELP}`);
  process.exit(2);
};
const repo = opt('--repo') && path.resolve(opt('--repo'));
const mode = opt('--mode');
const out = opt('--out');
const show = opt('--show') ? new RegExp(opt('--show')) : null;
const wantPort = opt('--port') ? Number(opt('--port')) : null;
const realOrResolve = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
const insideRepo = (target) => {
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(cmp(realOrResolve(repo)), cmp(realOrResolve(target)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
if (!repo || !fs.existsSync(path.join(repo, 'scripts', 'lib', 'gm-checks.mjs'))) bad('--repo must be a Crunch Code folder (scripts/lib/gm-checks.mjs not found)');
if (!['unit', 'server', 'all'].includes(mode)) bad('--mode must be unit, server or all');
if (!out || !path.isAbsolute(out)) bad('--out must be an absolute path');
if (insideRepo(out)) bad('--out must be outside the repository');
if (wantPort === 3939) bad('port 3939 is the server in daily use');
if (wantPort !== null && (!Number.isInteger(wantPort) || wantPort < 1024 || wantPort > 65535)) bad('--port must be an integer from 1024 to 65535');

// syntax first (node --check on server/gm/*.js and the checks file): a broken file stops here, before any server
{
  const gmDir = path.join(repo, 'server', 'gm');
  const files = [...fs.readdirSync(gmDir).filter((f) => f.endsWith('.js')).map((f) => path.join(gmDir, f)), path.join(repo, 'scripts', 'lib', 'gm-checks.mjs')];
  const broken = [];
  for (const f of files) {
    try {
      execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    } catch (err) {
      const msg = String(err.stderr || err.message).split('\n').filter((l) => /Error/.test(l))[0] || 'syntax error';
      broken.push(`SYNTAX FAIL ${path.relative(repo, f)}: ${msg.trim()}`);
    }
  }
  console.log(`syntax: ${files.length - broken.length}/${files.length} OK`);
  if (broken.length) {
    for (const b of broken) console.log(b);
    process.exit(1);
  }
}

fs.mkdirSync(out, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const logFile = path.join(out, `gm-${mode}-${stamp}.log`);
const serverLog = path.join(out, `gm-${mode}-${stamp}.server.log`);
const log = fs.createWriteStream(logFile);
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-gm-run-'));
const tmp = path.join(tmpRoot, 'project');
const dataDir = path.join(tmpRoot, 'data');
fs.mkdirSync(tmp, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(tmp, 'README.md'), '# gm-run\n');

// the in-process checks import server modules: they must see the temp data folder, never the real one
process.env.CRUNCH_DATA_DIR = dataDir;
process.env.CRUNCH_CLI_SKILLS = 'off';
process.env.CRUNCH_SKILLS_FIND = 'off';
process.env.CRUNCH_KERNEL_FETCH = 'off';

let passed = 0;
let failed = 0;
const check = (ok, msg) => {
  const line = `${ok ? 'PASS' : 'FAIL'} ${String(msg).replace(/\s+/g, ' ').slice(0, 600)}`;
  log.write(line + '\n');
  if (ok) passed++;
  else failed++;
  if (!ok || (show && show.test(line))) console.log(line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const imp = (rel) => import(pathToFileURL(path.join(repo, rel)).href);

// …and server/settings.js really took it (DATA_DIR is read once, when the module loads): anything else, or a folder
// that is or is inside ~/.crunch-code, stops the run here, before a check writes (docs/testing.md "テストのデータフォルダ")
{
  const { DATA_DIR } = await imp('server/settings.js');
  const norm = (p) => {
    const s = path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? s.toLowerCase() : s;
  };
  const user = norm(path.join(os.homedir(), '.crunch-code'));
  const got = norm(DATA_DIR);
  if (got !== norm(dataDir) || got === user || got.startsWith(`${user}/`) || user.startsWith(`${got}/`)) {
    console.error(`STOP: server/settings.js DATA_DIR is ${DATA_DIR}, not this run's temp folder ${dataDir}. Nothing was written.`);
    log.end();
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
    process.exit(1);
  }
}

const gm = await imp('scripts/lib/gm-checks.mjs');
const pp = await imp('scripts/lib/page-pass.mjs');
const { fakeAcpAgents } = await imp('scripts/lib/testserver.mjs');

let server = null;
let PORT = wantPort;

async function portFree(port) {
  const answers = await new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => (s.destroy(), resolve(true)));
    s.on('error', () => resolve(false));
    s.setTimeout(500, () => (s.destroy(), resolve(false)));
  });
  if (answers) return false;
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}
async function pickPort() {
  const start = Math.floor(Math.random() * 80);
  for (let k = 0; k < 80; k++) {
    const p = 4100 + ((start + k) % 80);
    if (await portFree(p)) return p;
  }
  throw new Error('no free port in 4100-4179');
}

function requestOnce(method, pathname, body, headers, pass) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const { Cookie: cookie, ...rest } = headers;
    const h = { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...pp.passHeaders(pass, cookie || ''), ...rest };
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers: h }, (res) => {
      res.setEncoding('utf8');
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(buf);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, json, body: buf });
      });
    });
    req.on('error', reject);
    req.end(data || undefined);
  });
}
// the same as scripts/server-test.js: every change carries the page pass
async function request(method, pathname, body, headers = {}) {
  const r = await requestOnce(method, pathname, body, headers, pp.changes(method) ? await pp.passFor(PORT) : null);
  if (r.status !== 403 || !r.json || r.json.pass !== 'needed' || !pp.changes(method)) return r;
  pp.forgetPass(PORT);
  return requestOnce(method, pathname, body, headers, await pp.passFor(PORT));
}

// the env of scripts/server-test.js's startServer, for the parts the GameMaster checks use
function serverEnv() {
  const F = path.join(repo, 'scripts', 'fixtures');
  return {
    ...process.env,
    CRUNCH_TEST_GOALS: 'off',
    PORT: String(PORT),
    CRUNCH_PROVIDER: 'mock',
    CRUNCH_WORKSPACE: tmp,
    CRUNCH_DATA_DIR: dataDir,
    CRUNCH_TEST_TEMP_ROOT: path.join(tmp, 'temp'),
    CRUNCH_AUTO_APPROVE: '',
    CRUNCH_MOCK_SPEED: '4',
    CRUNCH_CLAUDE_BIN: path.join(F, 'fake-claude.mjs'),
    CRUNCH_CODEX_BIN: path.join(F, 'fake-codex.mjs'),
    CRUNCH_GROK_BIN: path.join(F, 'fake-acp.mjs'),
    CRUNCH_GEMINI_BIN: path.join(F, 'fake-acp.mjs'),
    ...fakeAcpAgents(F),
    FAKE_ACP_SIGNIN: '1',
    // Gemini CLI counts as signed in when one of its sign-in variables is set (server/harness/gemini.js only checks
    // that it is there); this flag needs no key value
    GOOGLE_GENAI_USE_VERTEXAI: '1',
    CRUNCH_STREAM_IDLE_TIMEOUT: '5',
    CRUNCH_FIRST_BYTE_TIMEOUT: '5',
    CRUNCH_TEST_HOOKS: '1',
    CRUNCH_TEST_USAGE_FIRST: '1000',
    CRUNCH_TEST_RESULT_WAIT: '3600000',
    CRUNCH_KERNEL_FETCH: 'off',
    CRUNCH_TEST_SWARM_LIMIT_MS: '1500',
    FAKE_SWARM_DUMP: path.join(tmp, 'swarm-dump'),
    CRUNCH_TEST_BG_WAIT_MS: '300',
    CRUNCH_TEST_GM_BATCH_MS: '300',
    // (the push checks: a fake push service on 127.0.0.1, as scripts/server-test.js has it)
    CRUNCH_PUSH_ALLOW_LOCAL: '1',
    ...gm.ciEnv(dataDir),
  };
}

async function startServer() {
  const sink = fs.createWriteStream(serverLog, { flags: 'a' });
  server = spawn(process.execPath, [path.join(repo, 'server', 'index.js')], { cwd: repo, env: serverEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  console.log(`server pid ${server.pid} on port ${PORT}`);
  server.stdout.pipe(sink);
  server.stderr.pipe(sink);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start in 15 s (see the server log)')), 15000);
    let seen = '';
    server.stdout.on('data', (d) => {
      seen += d;
      if (/sessions :/.test(seen)) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.once('exit', (code) => reject(new Error(`server exited ${code} while starting (see the server log)`)));
  });
  // wait for the harness checks: a turn sent before they end is refused
  for (let i = 0; i < 480; i++) {
    const r = await request('GET', '/api/harnesses').catch(() => null);
    const hs = r && r.json && r.json.harnesses;
    if (!r || r.status !== 200 || !Array.isArray(hs) || hs.every((h) => h.checkedAt && !h.checking)) break;
    await sleep(250);
  }
}
// stop the server this script started, by its pid only (with its children on Windows: the fake CLIs)
async function stopServer() {
  if (!server) return;
  const s = server;
  server = null;
  const gone = s.exitCode !== null ? Promise.resolve() : new Promise((r) => s.once('exit', r));
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(s.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else s.kill();
  } catch {
    // already gone
  }
  await Promise.race([gone, sleep(10000)]);
  console.log(`stopped server pid ${s.pid}`);
}

const onSig = async () => {
  await stopServer();
  if (!argv.includes('--keep-temp')) try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  process.exit(1);
};
process.once('SIGINT', onSig);
process.once('SIGTERM', onSig);

async function part(name, fn) {
  try {
    await fn();
  } catch (err) {
    check(false, `${name}: threw ${(err && err.stack) || err}`);
  }
}

let code = 0;
try {
  if (mode === 'unit' || mode === 'all') {
    console.log('-- unit (gmUnitChecks)');
    await part('gmUnitChecks', () => gm.gmUnitChecks({ check }));
  }
  if (mode === 'server' || mode === 'all') {
    if (PORT === null) PORT = await pickPort();
    else if (!(await portFree(PORT))) throw new Error(`port ${PORT} is in use`);
    // as server-test.js: no prohibition suggestions and no BOSS line from the backstage model
    fs.mkdirSync(path.join(dataDir, 'orchestrator'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'orchestrator', 'config.json'), JSON.stringify({ backstage: { model: 'auto', jobs: { prohibitions: 'off', bossLine: 'off' } } }, null, 2));
    console.log('-- server (gmServerChecks)');
    await startServer();
    let gmId = null;
    await part('gmServerChecks', async () => {
      gmId = await gm.gmServerChecks({ check, request, sleep, tmp, dataDir });
    });
    if (!argv.includes('--no-restart')) {
      console.log('-- restart (gmRestartChecks)');
      await stopServer();
      pp.forgetPass(PORT);
      await startServer();
      await part('gmRestartChecks', () => gm.gmRestartChecks(gmId, { check, request }));
    }
  }
} catch (err) {
  check(false, `gm-run: ${(err && err.stack) || err}`);
} finally {
  await stopServer();
  const st = gm.gmStats || { checks: 0, failed: 0 };
  const summary = `checks ${passed + failed}, PASS ${passed}, FAIL ${failed} (gmStats: ${st.checks} checks, ${st.failed} failed)`;
  log.write(summary + '\n');
  await new Promise((r) => log.end(r));
  console.log(summary);
  console.log(`log: ${logFile}`);
  if (fs.existsSync(serverLog)) console.log(`server log: ${serverLog}`);
  if (argv.includes('--keep-temp')) console.log(`temp kept: ${tmpRoot}`);
  else fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  code = failed ? 1 : 0;
}
process.exit(code);
