import './lib/test-env.mjs';
import { checkDataDir } from './lib/test-paths.mjs';
import assert from 'node:assert/strict';
import { exec, execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keyHit } from '../server/approvals.js';
import { fenceWrites } from '../server/fence.js';
import { matchOperation, parseCommand } from '../server/prohibit-match.js';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { test } from 'node:test';
import { parseRequestUrl, safeRequestHandler } from '../server/http-url.js';
import { getJson } from '../server/usage.js';
import { Kernel } from '../server/kernel/index.js';
import { Swarm } from '../server/swarm/run.js';
import { runCompletion } from '../server/agent.js';
import { fetchModelIds } from '../server/routes/app.js';
import { Push } from '../server/push.js';
import { call as restartCall } from '../server/restart.js';
import { assemble as assembleForged } from '../server/equipments/smith.js';
import { installCrashHandlers, writeCrashLog } from '../server/crash-log.js';
import { cleanText } from '../server/diagnostics.js';
import { installChildStdioGuard } from '../server/child-stdio.js';
import { CrunchShClient } from '../server/sh/client.js';

await checkDataDir();

test('poster preparation selects the dark card palette on site v3', () => {
  const dir = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'sabi-poster-'));
  execFileSync(process.execPath, ['.crunch-code/skills/release-x-image/scripts/release-image.mjs', 'prepare', dir]);
  const prompt = fs.readFileSync(path.join(dir, 'prompt.txt'), 'utf8');
  assert.match(prompt, /near-black base \(#08090a\).*accents \(#f1f1ea, #c4c4bc, #00e5ff/);
});

test('POSIX case distinguishes executable commands from pattern words', () => {
  const cwd = process.cwd();
  const rule = { id: 'stage', commands: ['git add -A'] };
  const hit = (command) => matchOperation({ kind: 'command', command, dialect: 'posix', cwd }, [rule], { root: cwd }).length > 0;
  for (const command of [
    'case $x in *) git add -A ;; esac',
    'case $x in (a|b) echo esac ;& c) true ;;& d) git add -A; esac',
    'case $x in *) case y in y) git add -A ;; esac ;; esac',
    'echo $(case $x in *) git add -A ;; esac)',
    '(case $x in *) git add -A ;; esac)',
    'echo $(case $(echo x) in a\\)) git add -A ;; esac)',
    'case $(git add -A) in *) esac',
    'case x in $(git add -A)) esac',
    'case x in `git add -A`) esac',
    ...['esac', 'esac ', '(esac', 'foo|esac'].map((p) => 'case x in ' + p + ') git add -A ;; esac'),
  ]) assert.ok(hit(command), command);
  const outer = parseCommand('echo $(case x in *) echo ok ;; esac); echo after', 'posix', cwd);
  assert.equal(outer.opaque.length, 0);
  assert.ok(outer.units.some((u) => u.src === 'echo after' && !u.via.length));
  for (const command of ['echo case in', 'case $x in git) echo ok ;; esac']) {
    assert.equal(hit(command), false);
    assert.deepEqual(parseCommand(command, 'posix', cwd).units.map((u) => u.prog), ['echo']);
  }
});

test('POSIX case checks key paths and redirects against the write fence', () => {
  const cwd = process.env.CRUNCH_DATA_DIR;
  assert.ok(keyHit({ kind: 'command', command: 'case x in *) cat config.json ;; esac', dialect: 'posix', cwd }));
  for (const command of ['case x in *) echo ok > ../out ;; esac', 'case x in *) esac > ../out']) {
    assert.equal(fenceWrites(command, 'posix', cwd, [cwd])?.why, 'redirect');
  }
});

test('case arms isolate cwd and assignments remain conditional until esac', () => {
  const cwd = process.cwd();
  for (const term of [';;', ';&', ';;&']) {
    const parsed = parseCommand('case x in a) cd sub ' + term + ' b) echo next ;; esac; echo after', 'posix', cwd);
    assert.deepEqual(parsed.units.filter((u) => u.prog === 'echo').map((u) => u.cwd), [term === ';;' ? cwd : null, null]);
  }
  for (const gap of [' ', '\n']) {
    const parsed = parseCommand('case x' + gap + 'in\n a) A=1 ;; b) B=2\nesac; C=3', 'posix', cwd);
    assert.deepEqual(parsed.assigns.map((a) => a.sure), [false, false, true]);
  }
});

test('invalid request URL drains the request and returns 400 before routing', async () => {
  const req = { headers: { host: 'localhost' }, url: 'http://127.0.0.1:99999/', resume() { this.drained = true; } };
  const res = {};
  const errors = [];
  const listener = safeRequestHandler(async (request, response) => {
    const url = parseRequestUrl(request, response, (r, status, body) => Object.assign(r, { status, body }));
    if (url) throw new Error(url.pathname);
  }, (err) => errors.push(err.message));
  await listener(req, res);
  assert.deepEqual(res, { status: 400, body: { error: 'bad request url' } });
  assert.equal(req.drained, true);
  assert.deepEqual(errors, []);
  req.url = '/route';
  // As in createServer, ignore the listener's promise. node:test fails on unhandled rejection.
  listener(req, res);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(errors, ['/route']);
});

function mockTest(name, run) {
  test(name, async () => {
    const request = https.request;
    const { setTimeout, clearTimeout } = globalThis;
    try {
      await run();
    } finally {
      https.request = request;
      Object.assign(globalThis, { setTimeout, clearTimeout });
    }
  });
}

function mockResponse() {
  const res = Object.assign(new EventEmitter(), { statusCode: 200, setEncoding() {} });
  const req = Object.assign(new EventEmitter(), {
    write() {},
    destroy() { this.destroyed = true; },
  });
  https.request = (_url, _options, receive) => {
    req.end = () => receive(res);
    return req;
  };
  return { req, res };
}

const endpoint = 'https://mock.invalid';
mockTest('usage rejects a partial response immediately and masks repeated secrets', async () => {
  const { res, req } = mockResponse();
  const key = 'fixture';
  const result = getJson(endpoint, key);
  res.emit('data', '{"part":');
  res.emit('error', new Error(`lost ${key} ${key}`));
  req.emit('error', new Error('late request error'));
  res.emit('end');
  await assert.rejects(result, (err) => err.message === 'lost … …');
});

mockTest('usage destroys a stalled response even without a socket error', async () => {
  const { res, req } = mockResponse();
  const result = getJson(endpoint, 'fixture', { timeout: 25 });
  res.emit('data', '{');
  await assert.rejects(result, /no answer in/);
  assert.equal(req.destroyed, true);
});

mockTest('usage resets the idle deadline on data and clears it on completion', async () => {
  const timers = new Set();
  globalThis.setTimeout = (fn) => {
    const timer = { fn };
    timers.add(timer);
    return timer;
  };
  globalThis.clearTimeout = (fn) => timers.delete(fn);
  const { res } = mockResponse();
  const result = getJson(endpoint, 'fixture', { timeout: 100 });
  const [first] = timers;
  assert.equal(timers.size, 1);
  res.emit('data', '{"ok":');
  assert.ok(!timers.has(first));
  assert.equal(timers.size, 1);
  res.emit('data', 'true}');
  res.emit('end');
  assert.deepEqual(await result, { ok: true });
  assert.equal(timers.size, 0);
});

mockTest('usage omits response body on non-200 JSON and text errors', async () => {
  const email = 'owner@example.org';
  const token = 'tok_fixture_987654';
  const org = 'org-example-corp';
  for (const [statusCode, payload] of [
    [502, JSON.stringify({ error: { message: `denied for ${email} ${token} ${org}` } })],
    [403, JSON.stringify({ error: `forbidden ${email} ${token}` })],
    [500, `upstream failure ${email} Bearer ${token} ${org}`],
  ]) {
    const { res } = mockResponse();
    res.statusCode = statusCode;
    const result = getJson(endpoint, 'fixture-api-key');
    res.emit('data', payload);
    res.emit('end');
    await assert.rejects(result, (err) => {
      assert.equal(err.message, `HTTP ${statusCode}`);
      for (const secret of [email, token, org]) assert.equal(err.message.includes(secret), false);
      return true;
    });
  }
});

mockTest('Kernel.send allows 20 seconds by default and respects explicit deadlines', async () => {
  const kernel = Object.assign(Object.create(Kernel.prototype), {
    waiting: [], child: { stdin: { writable: true, write() {} } },
  });
  const deadlines = [];
  globalThis.setTimeout = (_fn, ms) => deadlines.push(ms);
  for (const timeout of [undefined, 8000]) {
    const result = kernel.send('hello', timeout);
    kernel.waiting.shift().resolve();
    await result;
  }
  assert.deepEqual(deadlines, [20000, 8000]);
});

test('kernel-down retains task states in both the end event and report', async () => {
  const events = [];
  let reported;
  const swarm = Object.assign(Object.create(Swarm.prototype), {
    tasks: new Map([
      ['A', { final: true }], ['B', { failed: true, final: true }],
      ['C', { cancelled: true, final: true }], ['D', {}],
    ]),
    async boardTasks() { throw Object.assign(new Error('offline'), { code: 'kernelDown' }); },
    turns: new Set(), procs: new Set(), agents: new Map(), mergeFails: [], errors: [],
    host: { tokens: { revoke() {} } }, bg: { async stopAll() {} },
    cleanupMouse() {}, saveRecord() {}, lastCheck() {}, cleanupListeners() {}, activity() {},
    emit(event) { events.push(event); },
    report(_status, _merge, states) { reported = states; },
    finishTurn() {},
  });
  await swarm.end('done');
  const end = events.find((event) => event.type === 'swarm.end');
  assert.equal(end.status, 'kernel-down');
  assert.deepEqual(end.tasks, { done: 1, failed: 1, cancelled: 1, left: 1 });
  assert.deepEqual(Object.fromEntries(reported), { A: 'done', B: 'failed', C: 'cancelled', D: 'todo' });
});

function completion(onDelta) {
  return runCompletion({ config: { baseURL: endpoint, model: 'mock' }, messages: [], signal: new AbortController().signal, onDelta });
}

mockTest('SSE joins CRLF data lines and emits consecutive single lines immediately', async () => {
  const { res } = mockResponse();
  const chunks = [];
  const result = completion((_kind, text) => chunks.push(text));
  res.emit('data', ': ping\r\ndata: {bad\r\n\r\ndata: {"choices":[\r');
  res.emit('data', '\ndata: {"delta":{"content":"A"}}\r\ndata: ]}\r\n\r\n');
  res.emit('data', 'data: ping\ndata: {"choices":[{"delta":{"content":"B"}}]}\ndata: {"choices":[{"delta":{"content":"C"}}]}\n');
  assert.deepEqual(chunks, ['A', 'B', 'C']);
  res.emit('data', 'data: [DONE]');
  res.emit('end');
  assert.equal((await result).content, 'ABC');
});

mockTest('SSE flushes a multiline finish reason at EOF', async () => {
  const { res } = mockResponse();
  const result = completion();
  res.emit('data', 'data: {"choices":\ndata: [{"delta":{"content":"end"},"finish_reason":"stop"}]}\n');
  res.emit('end');
  assert.equal((await result).content, 'end');
});

function withMockLibs(run) {
  return async () => {
    const origHttp = http.request;
    const origHttps = https.request;
    try {
      await run();
    } finally {
      http.request = origHttp;
      https.request = origHttps;
    }
  };
}

function makeMockLib(lib, { statusCode = 200, emitResErrorOnDestroy = false, onResume = null } = {}) {
  const res = Object.assign(new EventEmitter(), {
    statusCode,
    headers: {},
    setEncoding() {},
    resume() {
      if (onResume) onResume(res);
    },
  });
  const req = Object.assign(new EventEmitter(), {
    destroyed: false,
    destroyError: null,
    write() {},
    destroy(err) {
      this.destroyed = true;
      this.destroyError = err || null;
      if (emitResErrorOnDestroy && err) res.emit('error', err);
    },
  });
  lib.request = (...args) => {
    const receive = args.at(-1);
    req.end = () => receive(res);
    return req;
  };
  return { req, res };
}

test('agent streamCompletion handles non-200 response error and abort destroy', withMockLibs(async () => {
  {
    const { req, res } = makeMockLib(https, { statusCode: 502 });
    const result = completion();
    res.emit('data', 'partial error');
    res.emit('error', new Error('reset mid-body'));
    req.emit('error', new Error('late req error'));
    res.emit('end');
    await assert.rejects(result, /reset mid-body/);
    assert.equal(req.destroyed, true);
  }
  {
    const { req, res } = makeMockLib(https, { statusCode: 429, emitResErrorOnDestroy: true });
    const ac = new AbortController();
    const result = runCompletion({ config: { baseURL: endpoint, model: 'mock' }, messages: [], signal: ac.signal });
    res.emit('data', 'rate limited');
    const origDestroy = req.destroy.bind(req);
    req.destroy = () => {
      origDestroy(new Error('socket hang up'));
    };
    ac.abort();
    await assert.rejects(result, /aborted/);
    assert.equal(req.destroyed, true);
  }
}));

test('fetchModelIds rejects once on response stream error and timeout destroy', withMockLibs(async () => {
  {
    const { req, res } = makeMockLib(https);
    const result = fetchModelIds(endpoint, 'fixture-key');
    res.emit('data', '{"data":');
    res.emit('error', new Error('res reset'));
    req.emit('error', new Error('late req error'));
    res.emit('end');
    await assert.rejects(result, (err) => err.status === 502 && err.key === 'err.connect' && err.vars.message === 'res reset');
  }
  {
    const { req, res } = makeMockLib(https, { emitResErrorOnDestroy: true });
    const result = fetchModelIds(endpoint, 'fixture-key');
    req.emit('timeout');
    res.emit('end');
    await assert.rejects(result, (err) => err.status === 502 && err.key === 'err.connect' && err.vars.message === 'timeout');
    assert.equal(req.destroyed, true);
  }
}));

test('Push.send attaches res error listener before resume and handles timeout destroy', withMockLibs(async () => {
  const dir = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'sabi-push-'));
  try {
    const push = new Push({ dataDir: dir, allowLocal: true });
    const ecdh = crypto.createECDH('prime256v1');
    const p256dh = ecdh.generateKeys().toString('base64url');
    const auth = crypto.randomBytes(16).toString('base64url');
    const device = { endpoint: 'http://127.0.0.1:9/push', keys: { p256dh, auth } };
    {
      const { req, res } = makeMockLib(http, { onResume: (r) => r.emit('error', new Error('push reset')) });
      const result = push.send(device, { title: 't', body: 'b' });
      req.emit('error', new Error('late req error'));
      res.emit('end');
      await assert.rejects(result, /push reset/);
    }
    {
      const { req, res } = makeMockLib(http, { emitResErrorOnDestroy: true });
      const result = push.send(device, { title: 't', body: 'b' });
      req.emit('timeout');
      res.emit('end');
      await assert.rejects(result, /push service timed out/);
      assert.equal(req.destroyed, true);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('restart call rejects once on response stream error and timeout destroy', withMockLibs(async () => {
  {
    const { req, res } = makeMockLib(http);
    const result = restartCall('GET', { host: '127.0.0.1', port: 9, path: '/api/server' });
    res.emit('data', '{"bootId":');
    res.emit('error', new Error('handover reset'));
    req.emit('error', new Error('late req error'));
    res.emit('end');
    await assert.rejects(result, /handover reset/);
  }
  {
    const { req, res } = makeMockLib(http, { emitResErrorOnDestroy: true });
    const result = restartCall('GET', { host: '127.0.0.1', port: 9, path: '/api/server' });
    req.emit('timeout');
    res.emit('end');
    await assert.rejects(result, /timeout/);
    assert.equal(req.destroyed, true);
  }
}));

test('forged equipment request handles res error, 4 MB abort, and timeout destroy', async () => {
  const src = assembleForged({
    id: 'mock-eq',
    name: 'Mock EQ',
    env: [],
    tools: [{ name: 'ping', description: 'ping', inputSchema: { type: 'object' }, code: 'return request("GET", args.url);' }],
  });
  const start = src.indexOf('function request(');
  const end = src.indexOf('\nconst TOOLS =');
  assert.ok(start > 0 && end > start);
  const mockHttp = {};
  const mockHttps = {};
  const forgedRequest = new Function('http', 'https', `${src.slice(start, end)}\nreturn request;`)(mockHttp, mockHttps);
  {
    const { req, res } = makeMockLib(mockHttps);
    const result = forgedRequest('GET', `${endpoint}/item`);
    res.emit('data', '{"partial":');
    res.emit('error', new Error('forged reset'));
    req.emit('error', new Error('late req error'));
    res.emit('end');
    await assert.rejects(result, /forged reset/);
  }
  {
    const { req, res } = makeMockLib(mockHttps, { emitResErrorOnDestroy: true });
    const result = forgedRequest('GET', `${endpoint}/big`);
    res.emit('data', 'x'.repeat(4 * 1024 * 1024 + 1));
    res.emit('end');
    await assert.rejects(result, /larger than 4 MB/);
    assert.equal(req.destroyed, true);
  }
  {
    const { req, res } = makeMockLib(mockHttps, { emitResErrorOnDestroy: true });
    const result = forgedRequest('GET', `${endpoint}/slow`);
    req.emit('timeout');
    res.emit('end');
    await assert.rejects(result, /no answer within 20 s/);
    assert.equal(req.destroyed, true);
  }
});

test('crash-log redacts secrets, rotates, keeps running on unhandledRejection, and exits on uncaughtException', () => {
  const dir = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'sabi-crash-'));
  try {
    const secretKey = 'custom-secret-token-value-12345';
    const baseUrl = 'https://private-model.invalid/v1';
    const host = 'private-model.invalid';
    const email = 'dev@example.org';
    const pemBody = 'MIIEFAKEKEYDATA';
    const pem = `-----BEGIN RSA PRIVATE KEY-----\n${pemBody}\n-----END RSA PRIVATE KEY-----`; // secret-scan: allow
    const home = os.homedir();
    const stderr = [];
    const recorded = [];
    const exitCalls = [];
    let fatalCalls = 0;
    const proc = Object.assign(new EventEmitter(), {
      pid: 4242,
      stderr: { write: (s) => stderr.push(String(s)) },
    });
    const uninstall = installCrashHandlers({
      dataDir: dir,
      getClean: () => (t) => cleanText(t, { secrets: [secretKey], urls: [baseUrl, host] }),
      recordError: (ev) => recorded.push(ev),
      onFatal: () => { fatalCalls += 1; },
      version: '9.9.9',
      proc,
      exit: (code) => exitCalls.push(code),
      maxBytes: 200,
    });
    const logFile = path.join(dir, 'logs', 'server-crash.log');
    const rotatedFile = `${logFile}.1`;
    const err = new Error(`boom ${secretKey} ${baseUrl} ${email} ${path.join(home, 'secret.txt')}\n${pem}`);

    proc.emit('unhandledRejection', err);
    assert.deepEqual(exitCalls, []);
    assert.equal(fatalCalls, 0);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].where, 'server');
    const firstLog = fs.readFileSync(logFile, 'utf8');
    assert.match(firstLog, /unhandledRejection pid=4242 version=9\.9\.9/);
    for (const leaked of [secretKey, baseUrl, host, email, pemBody, home]) {
      assert.equal(firstLog.includes(leaked), false, `log leaked ${leaked}`);
      assert.equal(recorded[0].message.includes(leaked), false, `recordError leaked ${leaked}`);
      assert.equal(stderr.join('').includes(leaked), false, `stderr leaked ${leaked}`);
    }
    assert.match(firstLog, /\[secret\]/);
    assert.match(firstLog, /<base url>/);
    assert.match(firstLog, /\[email\]/);
    assert.ok(firstLog.includes('~'));

    proc.emit('uncaughtException', new Error(`fatal ${secretKey} Bearer mocktoken99999999`));
    assert.deepEqual(exitCalls, [1]);
    assert.equal(fatalCalls, 1);
    assert.ok(fs.existsSync(rotatedFile));
    assert.equal(fs.readFileSync(rotatedFile, 'utf8'), firstLog);
    const secondLog = fs.readFileSync(logFile, 'utf8');
    assert.match(secondLog, /uncaughtException pid=4242 version=9\.9\.9/);
    assert.equal(secondLog.includes(secretKey), false);
    assert.equal(secondLog.includes('mocktoken99999999'), false);
    assert.equal(stderr.join('').includes(secretKey), false);
    uninstall();
    assert.equal(proc.listenerCount('unhandledRejection'), 0);
    assert.equal(proc.listenerCount('uncaughtException'), 0);

    const fallback = writeCrashLog({
      dataDir: dir,
      kind: 'unhandledRejection',
      err: new Error(`fallback ${email} Bearer fallbacktoken12345`),
      clean: () => { throw new Error('broken cleaner'); },
      version: '1.0.0',
      pid: 7,
      maxBytes: 1024 * 1024,
    });
    assert.equal(fallback.ok, true);
    assert.equal(fallback.entry.includes(email), false);
    assert.equal(fallback.entry.includes('fallbacktoken12345'), false);
    assert.match(fallback.entry, /\[email\]/);
    assert.match(fallback.entry, /Bearer \[secret\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installChildStdioGuard absorbs pipe errors across spawn, execFile, exec, and preserves custom listeners', async () => {
  const uncaught = [];
  const onUncaught = (err) => uncaught.push(err);
  process.on('uncaughtException', onUncaught);
  try {
    const mockProc = { stdin: new EventEmitter(), stdout: new EventEmitter(), stderr: new EventEmitter() };
    installChildStdioGuard({ proc: mockProc });
    installChildStdioGuard({ proc: mockProc });
    assert.equal(mockProc.stdin.listenerCount('error'), 1);
    assert.equal(mockProc.stdout.listenerCount('error'), 1);
    assert.equal(mockProc.stderr.listenerCount('error'), 1);
    const makePipeErr = () => Object.assign(new Error('read Unknown system error -1924942446'), { errno: -1924942446, syscall: 'read' });
    mockProc.stdout.emit('error', makePipeErr());
    mockProc.stderr.emit('error', makePipeErr());

    const waitClose = (child) => new Promise((resolve) => child.once('close', resolve));
    const script = 'process.stdin.resume()';
    const cases = [
      ['spawn', () => spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })],
      ['execFile', () => execFile(process.execPath, ['-e', script], { windowsHide: true }, () => {})],
      ['exec', () => exec(`"${process.execPath}" -e "${script}"`, { windowsHide: true }, () => {})],
    ];
    for (const [label, create] of cases) {
      const child = create();
      const closed = waitClose(child);
      try {
        let seen = null;
        const stdoutErr = makePipeErr();
        child.stdout.on('error', (err) => { seen = err; });
        child.stdout.emit('error', stdoutErr);
        child.stderr.emit('error', makePipeErr());
        assert.equal(seen, stdoutErr, `${label} custom stdout error listener did not receive the error`);
      } finally {
        child.stdin?.end();
        await closed;
      }
    }
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(uncaught, []);
  } finally {
    process.removeListener('uncaughtException', onUncaught);
  }
});

test('CrunchShClient and Kernel reject pending requests immediately on stdout error', async () => {
  const uncaught = [];
  const onUncaught = (err) => uncaught.push(err);
  process.on('uncaughtException', onUncaught);
  const dir = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'sabi-sh-stdout-'));
  const script = path.join(dir, 'mock-sh.mjs');
  fs.writeFileSync(script, [
    "let buf = '';",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (chunk) => {",
    "  buf += chunk;",
    "  let nl;",
    "  while ((nl = buf.indexOf('\\n')) >= 0) {",
    "    const line = buf.slice(0, nl).trim();",
    "    buf = buf.slice(nl + 1);",
    "    if (!line) continue;",
    "    const msg = JSON.parse(line);",
    "    if (msg.method === 'hello') {",
    "      process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { engine: 'crunch-sh', version: '0.1', features: [] } }) + '\\n');",
    "    }",
    "  }",
    "});",
  ].join('\n'), 'utf8');
  const client = new CrunchShClient({ binary: script });
  try {
    await client.ensureReady();
    const pipeErr = Object.assign(new Error('read Unknown system error -1924942446'), { errno: -1924942446, syscall: 'read' });
    const t0 = Date.now();
    const pendingSh = client._sendRaw('slow', {}, { timeoutMs: 20000 });
    client._proc.stdout.emit('error', pipeErr);
    await assert.rejects(pendingSh, /crunch-sh stdout error: read Unknown system error -1924942446/);
    assert.ok(Date.now() - t0 < 2000);

    const mockChild = {
      pid: 0,
      exitCode: null,
      stdin: Object.assign(new EventEmitter(), { writable: true, writableEnded: false, destroyed: false, write() {} }),
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    };
    const kernel = new Kernel(mockChild, { version: '1', theorems: [] });
    const t1 = Date.now();
    const pendingKernel = kernel.send('slow', 20000);
    mockChild.stdout.emit('error', pipeErr);
    mockChild.stderr.emit('error', pipeErr);
    await assert.rejects(pendingKernel, /kernel stdout error: read Unknown system error -1924942446/);
    assert.ok(Date.now() - t1 < 2000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(uncaught, []);
  } finally {
    client.close();
    fs.rmSync(dir, { recursive: true, force: true });
    process.removeListener('uncaughtException', onUncaught);
  }
});
