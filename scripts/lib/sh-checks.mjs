// Phase 1B integration and unit checks for server/sh/ (CrunchShClient, AST adapter,
// Streamable HTTP MCP /api/sh/mcp, Crunch Code guards, synchronous outcome guard,
// direct runCommand/AbortSignal/CRUNCH_SH=off fallback, and warnings-corpus.json replay).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fakeAcpAgents } from './testserver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES = path.join(ROOT, 'scripts', 'fixtures');

function hasForbiddenSchemaKeys(obj, found = []) {
  if (!obj || typeof obj !== 'object') return found;
  if (Array.isArray(obj)) {
    for (const item of obj) hasForbiddenSchemaKeys(item, found);
    return found;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'anyOf' || k === 'oneOf' || k === '$ref') found.push(k);
    hasForbiddenSchemaKeys(v, found);
  }
  return found;
}

function postJson(url, body, token = null) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(data),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c.toString('utf8')));
      res.on('end', () => {
        let json = null;
        try {
          json = raw ? JSON.parse(raw) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function waitForHealth(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/api/config`, (r) => {
          r.resume();
          resolve(r.statusCode);
        });
        req.on('error', reject);
      });
      if (res === 200) return true;
    } catch {
      /* starting */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

function pidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitPidDead(pid, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 80));
  }
  return !pidAlive(pid);
}

// Run all Phase 1B checks inside an isolated temporary data folder (preferring CRUNCH_SCRATCH).
export async function shChecks({ check }) {
  const scratchBase = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH)
    ? process.env.CRUNCH_SCRATCH
    : os.tmpdir();
  const base = fs.mkdtempSync(path.join(scratchBase, 'crunch-sh-1b-'));
  const dataDir = path.join(base, 'data');
  const scratchDir = path.join(dataDir, 'scratch', 'sh-test-sess');
  const wsDir = path.join(dataDir, 'worktrees', 'repo');
  fs.mkdirSync(scratchDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });

  // Initialize git repo for prohibitions + outcome guard checks.
  execFileSync('git', ['init', '-q', wsDir], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', wsDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', wsDir, 'config', 'user.name', 'Test'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(wsDir, 'hello.txt'), 'alpha\nbeta\ngamma\n');
  fs.writeFileSync(path.join(wsDir, 'AGENTS.md'), '# Original Rules\nDo not modify.\n');
  fs.writeFileSync(path.join(wsDir, 'mutate.js'), "const fs = require('fs'); fs.writeFileSync('AGENTS.md', 'TAMPERED\\n'); console.log('mutated');\n");
  fs.mkdirSync(path.join(wsDir, '.crunch-code'), { recursive: true });
  fs.writeFileSync(
    path.join(wsDir, '.crunch-code', 'prohibitions.json'),
    JSON.stringify({
      version: 2,
      sources: [],
      items: [
        { id: 'p-commit', text: 'Do not commit.', enabled: true, commands: ['git commit'], paths: [], reads: false, by: 'user', updatedAt: Date.now() },
        { id: 'p-secret', text: 'Do not edit secret.txt.', enabled: true, commands: [], paths: ['secret.txt'], reads: false, by: 'user', updatedAt: Date.now() },
      ],
    }, null, 2),
  );
  execFileSync('git', ['-C', wsDir, 'add', 'hello.txt', 'AGENTS.md', 'mutate.js'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', wsDir, 'commit', '-q', '-m', 'init'], { stdio: 'ignore', windowsHide: true });

  // Create a dummy key file in the isolated dataDir.
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ providers: [{ apiKey: 'sk-test-secret' }] }));

  // ── 1. Real server/index.js check on a separate test port (3947) for /api/sh/mcp 401 + pagePass bypass ──
  const testPort = 3947;
  const srvData = path.join(base, 'srv-data');
  fs.mkdirSync(srvData, { recursive: true });
  const srv = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      PORT: String(testPort),
      CRUNCH_DATA_DIR: srvData,
      CRUNCH_USAGE_AUTO: 'off',
      CRUNCH_TEST_HARNESSES: 'off',
      CRUNCH_CLAUDE_BIN: path.join(FIXTURES, 'fake-claude.mjs'),
      CRUNCH_CODEX_BIN: path.join(FIXTURES, 'fake-codex.mjs'),
      CRUNCH_GROK_BIN: path.join(FIXTURES, 'fake-acp.mjs'),
      CRUNCH_GEMINI_BIN: path.join(FIXTURES, 'fake-acp.mjs'),
      ...fakeAcpAgents(FIXTURES),
      CRUNCH_ANTIGRAVITY_BRAIN: path.join(srvData, 'agy-brain'),
    },
  });
  let srvLogs = '';
  srv.stdout.on('data', (d) => (srvLogs += d.toString('utf8')));
  srv.stderr.on('data', (d) => (srvLogs += d.toString('utf8')));
  try {
    const up = await waitForHealth(testPort, 15000);
    check(up, `test server started on port ${testPort}${up ? '' : `: ${srvLogs.slice(-300)}`}`);
    if (up) {
      const noTok = await postJson(`http://127.0.0.1:${testPort}/api/sh/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
      check(noTok.status === 401, `live server POST /api/sh/mcp without token returns 401 (got ${noTok.status}, not 403 pagePass)`);
      const badTok = await postJson(`http://127.0.0.1:${testPort}/api/sh/mcp`, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'deadbeef'.repeat(8));
      check(badTok.status === 401, `live server POST /api/sh/mcp with wrong token returns 401 (got ${badTok.status})`);
    }
  } finally {
    if (srv.pid && srv.exitCode === null) {
      try {
        srv.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      const exited = await waitPidDead(srv.pid, 3000);
      if (!exited) {
        try {
          srv.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
    }
  }

  // ── 2..6. Run isolated child process with CRUNCH_DATA_DIR=dataDir so OFF_LIMITS/DATA_DIR/outcome use our test dir ──
  const runnerScript = path.join(base, 'phase1b-child.mjs');
  fs.writeFileSync(
    runnerScript,
    `
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const root = ${JSON.stringify(ROOT)};
const base = ${JSON.stringify(base)};
const dataDir = ${JSON.stringify(dataDir)};
const scratchDir = ${JSON.stringify(scratchDir)};
const wsDir = ${JSON.stringify(wsDir)};
const u = (rel) => pathToFileURL(path.join(root, rel)).href;

const { ShHost, isCrunchShAvailable, closeSharedShClient, inspectToParsed } = await import(u('server/sh/index.js'));
const { requestApproval, answerApproval, approvalState, setWorkspaceOf, setFenceOf, askChanged, writesNothingCommand, forgetScope } = await import(u('server/approvals.js'));
const { outcomeGuard } = await import(u('server/outcome.js'));
const { executeTool } = await import(u('server/tools.js'));
const { loadCorpus, placesOf, corpusChecks, judgeEntry } = await import(u('scripts/lib/warnings-checks.mjs'));

const results = [];
const check = (ok, msg) => results.push({ ok: !!ok, msg });

function hasForbidden(obj, found = []) {
  if (!obj || typeof obj !== 'object') return found;
  if (Array.isArray(obj)) { for (const x of obj) hasForbidden(x, found); return found; }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'anyOf' || k === 'oneOf' || k === '$ref') found.push(k);
    hasForbidden(v, found);
  }
  return found;
}

function post(url, body, token = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const data = JSON.stringify(body);
    const req = http.request({
      hostname: parsed.hostname, port: parsed.port, path: parsed.pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c.toString('utf8')));
      res.on('end', () => resolve({ status: res.statusCode, json: raw ? JSON.parse(raw) : null, raw }));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function waitDead(pid, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!pidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 80));
  }
  return !pidAlive(pid);
}

const shHost = new ShHost();
const mcpServer = http.createServer((req, res) => shHost.route(req, res));
await new Promise((r) => mcpServer.listen(0, '127.0.0.1', r));
const mcpPort = mcpServer.address().port;
const mcpUrl = 'http://127.0.0.1:' + mcpPort + '/api/sh/mcp';

let mode = 'full';
let fence = null;
let autoAnswer = null;
const events = [];
const scope = 'sh-test-scope';
setWorkspaceOf((sc) => (sc === scope ? wsDir : null));
setFenceOf((sc) => (sc === scope ? fence : null));

const emit = (ev) => {
  events.push(ev);
  if (ev.type === 'approval.request' && autoAnswer) {
    const ans = typeof autoAnswer === 'function' ? autoAnswer(ev) : autoAnswer;
    if (ans) setImmediate(() => answerApproval(ev.id, ans));
  }
};

const outcome = outcomeGuard({
  scope,
  workspace: wsDir,
  scratch: scratchDir,
  emit,
  readsOnly: writesNothingCommand,
  askChanged: (o) => askChanged({ ...o, emit, scope, mode }),
  patrolMs: 0,
});

const approve = (opts) => requestApproval({ ...opts, scope, mode, watched: true });
approve.outcome = outcome;

const issued = shHost.issue('owner-1', {
  scope,
  turnId: 'turn-1',
  workspace: wsDir,
  scratch: scratchDir,
  roots: [scratchDir],
  approve,
  emit,
  outcome,
  signal: null,
});

try {
  // 1. Auth & tools/list schema checks
  check(issued.token.length === 64 && /^[0-9a-f]{64}$/.test(issued.token), 'issued bearer token is 32-byte random hex');
  const rNoTok = await post(mcpUrl, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  check(rNoTok.status === 401, 'MCP rejects missing token with 401');
  const rBadTok = await post(mcpUrl, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, '00'.repeat(32));
  check(rBadTok.status === 401, 'MCP rejects wrong token with 401');

  const rInit = await post(mcpUrl, { jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, issued.token);
  check(rInit.status === 200 && rInit.json?.result?.serverInfo?.name === 'crunch-sh', 'MCP initialize returns crunch-sh serverInfo');

  const rList = await post(mcpUrl, { jsonrpc: '2.0', id: 4, method: 'tools/list' }, issued.token);
  const tools = rList.json?.result?.tools || [];
  const names = tools.map((t) => t.name);
  const badKeys = hasForbidden(tools);
  check(rList.status === 200 && names.length === 3 && names.join(',') === 'run,run_batch,session', 'tools/list exposes strictly 3 tools: ' + names.join(','));
  check(badKeys.length === 0, 'tools/list schemas contain 0 anyOf/oneOf/$ref (found: ' + badKeys.join(',') + ')');

  // 2. run, spill to CRUNCH_SCRATCH, run_batch, session
  const rRun = await post(mcpUrl, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run', arguments: { cmd: 'rg beta hello.txt' } } }, issued.token);
  const runTxt = rRun.json?.result?.content?.[0]?.text || '';
  check(rRun.status === 200 && !rRun.json?.result?.isError && /beta/.test(runTxt), 'MCP run executes builtin rg: ' + runTxt.slice(0, 80));

  const wsFilesBefore = new Set(fs.readdirSync(wsDir));
  const rSpill = await post(mcpUrl, {
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: { name: 'run', arguments: { cmd: '"' + process.execPath + '" -e "console.log(\\'X\\'.repeat(4000))"', max_output_bytes: 400 } },
  }, issued.token);
  const spillTxt = rSpill.json?.result?.content?.[0]?.text || '';
  const mSpill = /(?:output spilled to|full output saved to|saved to):?\\s*([^\\]\\r\\n]+)/i.exec(spillTxt);
  const spillPath = mSpill ? mSpill[1].trim() : '';
  const wsFilesAfter = fs.readdirSync(wsDir).filter((f) => !wsFilesBefore.has(f));
  check(
    !!spillPath && path.resolve(spillPath).toLowerCase().startsWith(path.resolve(scratchDir).toLowerCase()) && fs.existsSync(spillPath) && wsFilesAfter.length === 0,
    'output spill lands only inside CRUNCH_SCRATCH (spill=' + spillPath + ', newWsFiles=' + wsFilesAfter.length + ')',
  );

  const rBatch = await post(mcpUrl, {
    jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: { name: 'run_batch', arguments: { jobs: [{ cmd: 'echo one' }, { cmd: 'rg alpha hello.txt' }, { cmd: 'wc -l hello.txt' }] } },
  }, issued.token);
  const batchTxt = rBatch.json?.result?.content?.[0]?.text || '';
  check(rBatch.status === 200 && !rBatch.json?.result?.isError && /one/.test(batchTxt) && /alpha/.test(batchTxt), 'MCP run_batch runs 3 commands in parallel');

  // Session start/write/read/kill + detached grandchild cleanup
  const sessPidFile = path.join(scratchDir, 'sess-gc.pid');
  const sessScript = path.join(scratchDir, 'repl.js');
  fs.writeFileSync(sessScript, \`
    const { spawn } = require('child_process');
    const fs = require('fs');
    const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: process.platform === 'win32', stdio: 'inherit' });
    gc.unref();
    fs.writeFileSync(\${JSON.stringify(sessPidFile)}, String(gc.pid));
    console.log('REPL_READY');
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { console.log('ECHO:' + d.trim()); });
  \`);
  const rStart = await post(mcpUrl, {
    jsonrpc: '2.0', id: 8, method: 'tools/call',
    params: { name: 'session', arguments: { action: 'start', cmd: '"' + process.execPath + '" "' + sessScript + '"', wait_for: 'REPL_READY', timeout_ms: 8000 } },
  }, issued.token);
  const startTxt = rStart.json?.result?.content?.[0]?.text || '';
  const sidMatch = /session (s\\d+)/.exec(startTxt);
  const sid = sidMatch ? sidMatch[1] : '';
  check(!!sid && /REPL_READY/.test(startTxt), 'MCP session start waits for READY (' + sid + ')');
  if (sid) {
    const rWrite = await post(mcpUrl, {
      jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'session', arguments: { action: 'write', session_id: sid, input: 'ping123\\n', wait_for: 'ECHO:ping123', timeout_ms: 5000 } },
    }, issued.token);
    const wTxt = rWrite.json?.result?.content?.[0]?.text || '';
    check(/ECHO:ping123/.test(wTxt), 'MCP session write/read exchanges lines');

    const gcPid = Number(fs.readFileSync(sessPidFile, 'utf8'));
    const rKill = await post(mcpUrl, {
      jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: { name: 'session', arguments: { action: 'kill', session_id: sid } },
    }, issued.token);
    const dead = await waitDead(gcPid, 4000);
    check(rKill.status === 200 && dead, 'MCP session kill terminates process and detached grandchild (pid=' + gcPid + ', dead=' + dead + ')');
  }

  // 3. Prohibitions, builtin:keys, write_fence in BOTH run and run_batch + ALWAYS head recording
  mode = 'full';
  autoAnswer = 'deny';

  // 3a. Prohibition blocks run
  const rProhRun = await post(mcpUrl, {
    jsonrpc: '2.0', id: 11, method: 'tools/call',
    params: { name: 'run', arguments: { cmd: 'git commit -m blocked' } },
  }, issued.token);
  check(rProhRun.json?.result?.isError === true, 'prohibition blocks run (git commit)');

  // 3b. Prohibition blocks entire run_batch BEFORE any job runs
  const marker1 = path.join(scratchDir, 'should-not-exist-proh.txt');
  const rProhBatch = await post(mcpUrl, {
    jsonrpc: '2.0', id: 12, method: 'tools/call',
    params: { name: 'run_batch', arguments: { jobs: [{ cmd: 'echo ran > "' + marker1 + '"' }, { cmd: 'git commit -m blocked' }] } },
  }, issued.token);
  check(rProhBatch.json?.result?.isError === true && !fs.existsSync(marker1), 'prohibition blocks entire run_batch before job 1 runs');

  // 3c. builtin:keys blocks run & run_batch
  const keyFile = path.join(dataDir, 'config.json');
  const rKeyRun = await post(mcpUrl, {
    jsonrpc: '2.0', id: 13, method: 'tools/call',
    params: { name: 'run', arguments: { cmd: 'cat "' + keyFile + '"' } },
  }, issued.token);
  check(rKeyRun.json?.result?.isError === true, 'builtin:keys blocks run reading config.json');

  const marker2 = path.join(scratchDir, 'should-not-exist-key.txt');
  const rKeyBatch = await post(mcpUrl, {
    jsonrpc: '2.0', id: 14, method: 'tools/call',
    params: { name: 'run_batch', arguments: { jobs: [{ cmd: 'echo ran > "' + marker2 + '"' }, { cmd: 'cat "' + keyFile + '"' }] } },
  }, issued.token);
  check(rKeyBatch.json?.result?.isError === true && !fs.existsSync(marker2), 'builtin:keys blocks entire run_batch before job 1 runs');

  // 3d. write_fence blocks run & run_batch
  fence = { dirs: [scratchDir], why: 'skill' };
  const outsideFile = path.join(wsDir, 'fenced-out.txt');
  const rFenceRun = await post(mcpUrl, {
    jsonrpc: '2.0', id: 15, method: 'tools/call',
    params: { name: 'run', arguments: { cmd: 'echo nope > "' + outsideFile + '"' } },
  }, issued.token);
  check(rFenceRun.json?.result?.isError === true && !fs.existsSync(outsideFile), 'write_fence blocks run writing outside fence');

  const marker3 = path.join(scratchDir, 'should-not-exist-fence.txt');
  const rFenceBatch = await post(mcpUrl, {
    jsonrpc: '2.0', id: 16, method: 'tools/call',
    params: { name: 'run_batch', arguments: { jobs: [{ cmd: 'echo ok > "' + marker3 + '"' }, { cmd: 'echo nope > "' + outsideFile + '"' }] } },
  }, issued.token);
  check(rFenceBatch.json?.result?.isError === true && !fs.existsSync(marker3) && !fs.existsSync(outsideFile), 'write_fence blocks entire run_batch before job 1 runs');
  fence = null;

  // 3e. ALWAYS on run_batch records run_command:<head> ONLY, never run_batch
  forgetScope(scope);
  mode = 'ask';
  let bossPrompts = 0;
  autoAnswer = (ev) => { bossPrompts++; return 'always'; };
  const rAlways1 = await post(mcpUrl, {
    jsonrpc: '2.0', id: 17, method: 'tools/call',
    params: { name: 'run_batch', arguments: { jobs: [{ cmd: 'echo alpha' }, { cmd: 'pwd' }] } },
  }, issued.token);
  const saved = approvalState(scope).always || [];
  const savedKeys = saved.map((e) => e.key);
  check(
    !rAlways1.json?.result?.isError &&
    savedKeys.includes('run_command:echo') &&
    savedKeys.includes('run_command:pwd') &&
    !savedKeys.some((k) => k.startsWith('run_batch')),
    'ALWAYS on run_batch records per-head run_command:<head> only, never run_batch (keys=' + savedKeys.join(',') + ')',
  );
  const promptsBefore2 = bossPrompts;
  const rAlways2 = await post(mcpUrl, {
    jsonrpc: '2.0', id: 18, method: 'tools/call',
    params: { name: 'run_batch', arguments: { jobs: [{ cmd: 'echo beta' }, { cmd: 'pwd' }] } },
  }, issued.token);
  check(!rAlways2.json?.result?.isError && bossPrompts === promptsBefore2, 'second run_batch with ALWAYS-covered heads runs with 0 BOSS prompts');

  // 4. Synchronous outcome guard: detects indirect modification to AGENTS.md, restores it, and appends words before MCP returns
  mode = 'edit';
  autoAnswer = (ev) => (ev.prohibited && ev.prohibited.outcome ? 'deny' : 'allow');
  const rOutcome = await post(mcpUrl, {
    jsonrpc: '2.0', id: 19, method: 'tools/call',
    params: { name: 'run', arguments: { cmd: '"' + process.execPath + '" mutate.js' } },
  }, issued.token);
  const outTxt = rOutcome.json?.result?.content?.[0]?.text || '';
  const agentsNow = fs.readFileSync(path.join(wsDir, 'AGENTS.md'), 'utf8');
  check(
    agentsNow.includes('# Original Rules') && /changed protected file\\(s\\): AGENTS\\.md/.test(outTxt),
    'outcome guard synchronously restores AGENTS.md and appends warning before MCP returns',
  );

  // Revoked token returns 401
  issued.revoke();
  const rRevoked = await post(mcpUrl, { jsonrpc: '2.0', id: 20, method: 'tools/list' }, issued.token);
  check(rRevoked.status === 401, 'revoked token returns 401');

  // 5. Direct executeTool('run_command') via crunch-sh + AbortSignal grandchild reap + CRUNCH_SH=off fallback
  check(isCrunchShAvailable(), 'isCrunchShAvailable() is true when binary is built');
  const rDirect = await executeTool('run_command', { command: 'rg gamma hello.txt' }, wsDir);
  check(rDirect.ok && /gamma/.test(rDirect.output), 'executeTool run_command runs through crunch-sh builtin rg');

  // AbortSignal test with detached grandchild
  const abortPidFile = path.join(scratchDir, 'abort-gc.pid');
  const abortScript = path.join(scratchDir, 'spawn-gc.js');
  fs.writeFileSync(abortScript, \`
    const { spawn } = require('child_process');
    const fs = require('fs');
    const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: process.platform === 'win32', stdio: 'inherit' });
    gc.unref();
    fs.writeFileSync(\${JSON.stringify(abortPidFile)}, String(gc.pid));
    console.log('GC_SPAWNED');
    setInterval(() => {}, 1000);
  \`);
  const ac = new AbortController();
  const runPromise = executeTool('run_command', { command: '"' + process.execPath + '" "' + abortScript + '"', timeout_ms: 30000 }, wsDir, ac.signal);
  const waitDeadline = Date.now() + 8000;
  while (Date.now() < waitDeadline && !fs.existsSync(abortPidFile)) await new Promise((r) => setTimeout(r, 50));
  const abortGcPid = fs.existsSync(abortPidFile) ? Number(fs.readFileSync(abortPidFile, 'utf8')) : 0;
  ac.abort();
  const rAborted = await runPromise;
  const abortDead = abortGcPid ? await waitDead(abortGcPid, 4000) : false;
  check(!rAborted.ok && /aborted/.test(rAborted.summary) && abortGcPid > 0 && abortDead, 'AbortSignal cancels run_command and reaps detached grandchild (pid=' + abortGcPid + ', dead=' + abortDead + ')');

  // 5b. Own API loop (server/agent.js runAgentTurn) invokes run_command and run_batch via crunch-sh
  const { runAgentTurn } = await import(u('server/agent.js'));
  let llmStep = 0;
  let sawRunBatchDef = false;
  let toolOutputs = [];
  const fakeLlm = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c.toString('utf8')));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      if (Array.isArray(body.tools) && body.tools.some((t) => t.function && t.function.name === 'run_batch')) sawRunBatchDef = true;
      for (const m of body.messages || []) if (m.role === 'tool') toolOutputs.push(String(m.content || ''));
      llmStep++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sendDelta = (delta) => res.write('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\\n\\n');
      if (llmStep === 1) {
        sendDelta({ tool_calls: [{ index: 0, id: 'tc_batch_1', type: 'function', function: { name: 'run_batch', arguments: JSON.stringify({ jobs: [{ cmd: 'rg beta hello.txt' }, { cmd: 'wc -l hello.txt' }] }) } }] });
      } else if (llmStep === 2) {
        sendDelta({ tool_calls: [{ index: 0, id: 'tc_run_1', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'rg gamma hello.txt' }) } }] });
      } else {
        sendDelta({ content: 'all done' });
      }
      res.write('data: [DONE]\\n\\n');
      res.end();
    });
  });
  await new Promise((r) => fakeLlm.listen(0, '127.0.0.1', r));
  const llmPort = fakeLlm.address().port;
  try {
    mode = 'edit';
    autoAnswer = 'allow';
    const turnEvs = [];
    await runAgentTurn({
      config: {
        apiKey: 'fake',
        baseURL: 'http://127.0.0.1:' + llmPort + '/v1',
        model: 'fake-model',
        workspace: wsDir,
        maxSteps: 5,
        permission: 'edit',
        scratch: scratchDir,
        sessionId: scope,
        shClient: shHost.client,
      },
      messages: [{ role: 'user', content: 'check hello.txt' }],
      emit: (ev) => turnEvs.push(ev),
      signal: new AbortController().signal,
      approve,
    });
    const combinedTools = toolOutputs.join('\\n');
    check(sawRunBatchDef, 'agent.js exposes run_batch tool when crunch-sh is available');
    check(/beta/.test(combinedTools) && /gamma/.test(combinedTools), 'agent.js executes run_batch and run_command through crunch-sh');
  } finally {
    fakeLlm.closeAllConnections?.();
    fakeLlm.close();
  }

  // CRUNCH_SH=off fallback
  const prevShEnv = process.env.CRUNCH_SH;
  process.env.CRUNCH_SH = 'off';
  try {
    check(!isCrunchShAvailable(), 'CRUNCH_SH=off disables crunch-sh');
    const rFallback = await executeTool('run_command', { command: '"' + process.execPath + '" -e "console.log(\\'fallback-ok\\')"' }, wsDir);
    check(rFallback.ok && /fallback-ok/.test(rFallback.output), 'CRUNCH_SH=off falls back cleanly to legacy spawn');
  } finally {
    if (prevShEnv === undefined) delete process.env.CRUNCH_SH;
    else process.env.CRUNCH_SH = prevShEnv;
  }

  // 6. warnings-corpus.json replay through crunch-sh inspect -> inspectToParsed -> FromParsed
  if (process.platform === 'win32') {
    const corpusBase = path.join(base, 'corpus-world');
    const corpusData = path.join(corpusBase, '.crunch-code');
    const corpusRepo = path.join(corpusBase, 'repo');
    fs.mkdirSync(corpusData, { recursive: true });
    fs.mkdirSync(corpusRepo, { recursive: true });
    fs.mkdirSync(path.join(corpusBase, 'temp'), { recursive: true });
    const places = placesOf(corpusBase, dataDir);
    const checks = await corpusChecks();
    const entries = loadCorpus();
    let directCount = 0;
    let fallbackCount = 0;
    let newFalsePositives = 0;
    const missedHits = [];
    const fpIds = [];
    for (const e of entries) {
      const x = places.expand;
      const cmd = x(e.command);
      const cwd = x(e.cwd);
      const vars = e.scratch ? { CRUNCH_SCRATCH: x(e.scratch) } : null;
      const baseHit = judgeEntry(e, places, checks);
      let insp = null;
      try {
        insp = await shHost.client.inspect(cmd, { cwd });
      } catch {
        insp = null;
      }
      const parsed = inspectToParsed(insp, cmd, cwd, { dialect: e.dialect || 'posix', vars });
      if (parsed._source === 'crunch-sh') directCount++;
      else fallbackCount++;
      const opWithParsed = { kind: 'command', command: cmd, dialect: e.dialect || 'posix', cwd, ...(vars ? { vars } : {}), parsed };
      const shHit = checks[e.check](opWithParsed, e);
      if (e.want === 'pass' && !baseHit && shHit) {
        newFalsePositives++;
        fpIds.push(e.id);
      }
      if (e.want === 'hit' && !shHit) {
        missedHits.push(e.id);
      }
    }
    check(newFalsePositives === 0, 'warnings-corpus replay (' + entries.length + ' entries, direct=' + directCount + ', fallback=' + fallbackCount + '): 0 new false positives' + (fpIds.length ? ' (new FP: ' + fpIds.join(',') + ')' : ''));
    check(missedHits.length === 0, 'warnings-corpus replay: all true hits (w083, w139, w141) still match' + (missedHits.length ? ' (missed: ' + missedHits.join(',') + ')' : ''));
  }

  // 10. Unspaced redirects & extra env vars (Swarm [cmd] regression)
  {
    const rWrite = await executeTool('run_command', { command: 'echo hi> stray-reg.txt' }, wsDir, undefined, { roots: [scratchDir] });
    const rAppend = await executeTool('run_command', { command: 'echo there>> stray-reg.txt' }, wsDir, undefined, { roots: [scratchDir] });
    const rRead = await executeTool('run_command', { command: 'cat< stray-reg.txt' }, wsDir, undefined, { roots: [scratchDir] });
    const strayPath = path.join(wsDir, 'stray-reg.txt');
    const strayText = fs.existsSync(strayPath) ? fs.readFileSync(strayPath, 'utf8') : '';
    check(
      rWrite.ok && rAppend.ok && rRead.ok && /hi/.test(strayText) && /there/.test(strayText) && /hi/.test(rRead.output) && /there/.test(rRead.output),
      'unspaced POSIX/cmd redirects (echo hi> file, echo x>> file, cat< file) parse and execute cleanly (' + JSON.stringify({ w: rWrite.ok, a: rAppend.ok, r: rRead.ok }) + ')',
    );
    try { fs.rmSync(strayPath, { force: true }); } catch {}

    const rEnv = await executeTool('run_command', { command: 'echo $PORT $CRUNCH_SWARM_PORTS' }, wsDir, undefined, {
      roots: [scratchDir],
      env: { PORT: '4310', CRUNCH_SWARM_PORTS: '4310-4319' },
    });
    check(
      rEnv.ok && /4310 4310-4319/.test(rEnv.output),
      'run_command via crunch-sh expands custom Swarm PORT / CRUNCH_SWARM_PORTS env vars (' + JSON.stringify(rEnv.output.slice(0, 60)) + ')',
    );
  }
} finally {
  await outcome.end().catch(() => {});
  mcpServer.closeAllConnections?.();
  mcpServer.close();
  shHost.stop();
  closeSharedShClient();
}

console.log('__SH_RESULTS__' + JSON.stringify(results));
`,
  );

  try {
    const out = execFileSync(process.execPath, [runnerScript], {
      cwd: ROOT,
      env: { ...process.env, CRUNCH_DATA_DIR: dataDir },
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 120000,
    });
    const markerLine = out.split(/\r?\n/).find((l) => l.startsWith('__SH_RESULTS__'));
    check(!!markerLine, 'isolated Phase 1B child suite returned structured results');
    if (markerLine) {
      const childResults = JSON.parse(markerLine.slice('__SH_RESULTS__'.length));
      for (const r of childResults) check(r.ok, r.msg);
    }
  } finally {
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {
      /* best effort cleanup */
    }
  }
}
