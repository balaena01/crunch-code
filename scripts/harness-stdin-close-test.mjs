// Offline regression tests for child-process stdin / stream close & error safety (#305):
//   node scripts/harness-stdin-close-test.mjs
// Covers:
//   (i)   AppServer & AcpPeer: trailing JSON-RPC request after close() (stdout still open),
//         and immediate reject on request() after close() (including timeout = 0).
//   (ii)  AppServer & AcpPeer: stdin 'error' (EPIPE) AND errorless stdin.destroy() ('close')
//         while child stays stubbornly alive immediately reject pending (incl. timeout = 0).
//   (iii) AppServer & AcpPeer: backpressure (stdin.write() returning false) still returns true
//         from write() and resolves requests normally.
//   (iv)  codex.runTurn & acp.runAcpTurn:
//         (a) onAbort with slow listProcs keeps CLI alive & stdin open during listing, then sends
//             polite interrupt/cancel exactly once BEFORE stdin:end;
//         (b) abort during startup (before turn/start or session/new completes) exits aborted
//             without hanging, and sends polite interrupt/cancel once IDs arrive if in-flight;
//         (c) post-turn/start broken stdin during s.respond() unblocks turnOver cleanly.
//   (v)   runBin, ComputerUseClient, CrunchShClient, McpClient, Kernel: closed stdin / errorless
//         stdin.destroy() / EPIPE / early exit causes 0 uncaught errors, immediate reject, and
//         terminates stubborn broken children (no orphan leak).
//   (vi)  swarm/host.js keepAlive (checks _destroyed === true) and lab/proxy.js _handleConnect
//         with injected connect guard.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'crunch-stdin-close-'));
process.env.CRUNCH_DATA_DIR = path.join(tmp, 'data');
fs.mkdirSync(process.env.CRUNCH_DATA_DIR, { recursive: true });
const work = path.join(tmp, 'work');
fs.mkdirSync(work, { recursive: true });

const uncaught = [];
const onUncaught = (err) => uncaught.push(`uncaughtException: ${err?.stack || err}`);
const onUnhandled = (err) => uncaught.push(`unhandledRejection: ${err?.stack || err}`);
process.on('uncaughtException', onUncaught);
process.on('unhandledRejection', onUnhandled);

let passed = 0;
let failed = 0;
function check(ok, label) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pidAlive = (pid) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};
async function waitFor(fn, ms = 5000, step = 20) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(step);
  }
}

async function expectRejectQuick(promise, maxMs = 400) {
  const t0 = Date.now();
  let timer = null;
  try {
    const res = await Promise.race([
      promise.then(
        (val) => ({ rejected: false, timedOut: false, val, err: null }),
        (err) => ({ rejected: true, timedOut: false, val: null, err }),
      ),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ rejected: false, timedOut: true, val: null, err: null }), maxMs);
      }),
    ]);
    return { ...res, ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
  }
}

// Helper scripts placed strictly inside tmp (never in the repository)
const writeScript = (name, src) => {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, src, 'utf8');
  return file;
};

const trailingPeerScript = writeScript('trailing-peer.mjs', `
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.method === 'echo' && msg.id != null) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { echo: msg.method } }) + '\\n');
      }
    } catch {}
  }
});
process.stdin.on('end', () => {
  setTimeout(() => {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 999, method: 'trailing/ping', params: {} }) + '\\n');
    setTimeout(() => process.exit(0), 120);
  }, 20);
});
`);

// Ignores stdin EOF and stays alive until explicitly killed.
const stubbornPeerScript = writeScript('stubborn-peer.mjs', `
process.stdin.resume();
setInterval(() => {}, 1000);
`);

const echoPeerScript = writeScript('echo-peer.mjs', `
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.id != null) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { echo: msg.method } }) + '\\n');
      }
    } catch {}
  }
});
process.stdin.on('end', () => process.exit(0));
`);

const earlyExitScript = writeScript('early-exit.mjs', `process.exit(0);`);

// Responds to initialize and slow_ok tools/call, then stays stubbornly alive even if stdin closes (until killed).
const fakeMouseStubbornScript = writeScript('fake-mouse-stubborn.mjs', `
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize' && msg.id != null) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'fake-mouse', version: '0.1' } } }) + '\\n');
      } else if (msg.method === 'tools/call' && msg.params?.name === 'slow_ok' && msg.id != null) {
        setTimeout(() => {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ pid: process.pid }) }] } }) + '\\n');
        }, 80);
      }
    } catch {}
  }
});
setInterval(() => {}, 1000);
`);

// Responds to hello, delayed ping, and get_cancels, recording any cancel methods; stays stubbornly alive until killed.
const fakeShStubbornScript = writeScript('fake-sh-stubborn.mjs', `
const cancels = [];
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.method === 'hello' && msg.id != null) {
        process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { engine: 'crunch-sh', version: '0.1', features: [] } }) + '\\n');
      } else if (msg.method === 'cancel') {
        cancels.push(msg.params || {});
      } else if (msg.method === 'ping' && msg.id != null) {
        setTimeout(() => {
          process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { pid: process.pid } }) + '\\n');
        }, 80);
      } else if (msg.method === 'get_cancels' && msg.id != null) {
        process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { cancels } }) + '\\n');
      }
    } catch {}
  }
});
setInterval(() => {}, 1000);
`);

// Responds to MCP initialize, then stays stubbornly alive even if stdin closes (until killed).
const fakeMcpStubbornScript = writeScript('fake-mcp-stubborn.mjs', `
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize' && msg.id != null) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'fake-mcp', version: '1' }, capabilities: {} } }) + '\\n');
      }
    } catch {}
  }
});
setInterval(() => {}, 1000);
`);

// Configurable fake Codex CLI for abort-order, startup-abort, and post-turn/start broken-stdin tests.
// Reads mode/paths from env: TEST_LOG_FILE, TEST_READY_FILE, TEST_PID_FILE, TEST_MODE
const fakeCodexScript = writeScript('fake-codex-stdin.mjs', `
import fs from 'node:fs';
const logFile = process.env.TEST_LOG_FILE;
const readyFile = process.env.TEST_READY_FILE;
const pidFile = process.env.TEST_PID_FILE;
const mode = process.env.TEST_MODE || 'normal';
const delayMs = Number(process.env.TEST_DELAY_MS) || 180;
if (pidFile) fs.writeFileSync(pidFile, String(process.pid), 'utf8');
const events = [];
const save = () => { if (logFile) fs.writeFileSync(logFile, JSON.stringify(events), 'utf8'); };
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const keep = setInterval(() => {}, 1000);
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method) { events.push(msg.method); save(); }
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { serverInfo: { name: 'fake-codex' } } });
    } else if (msg.method === 'thread/start') {
      if (mode === 'delay-thread-start') {
        if (readyFile) fs.writeFileSync(readyFile, '1', 'utf8');
        setTimeout(() => send({ id: msg.id, result: { thread: { id: 'thr-late' } } }), delayMs);
      } else {
        send({ id: msg.id, result: { thread: { id: 'thr-1' } } });
      }
    } else if (msg.method === 'turn/start') {
      if (mode === 'delay-turn-start') {
        if (readyFile) fs.writeFileSync(readyFile, '1', 'utf8');
        setTimeout(() => {
          send({ id: msg.id, result: { turn: { id: 'turn-late' } } });
          send({ method: 'turn/started', params: { threadId: 'thr-1', turn: { id: 'turn-late' } } });
        }, 180);
      } else if (mode === 'approval-hang') {
        send({ id: msg.id, result: { turn: { id: 'turn-1' } } });
        send({ method: 'turn/started', params: { threadId: 'thr-1', turn: { id: 'turn-1' } } });
        setTimeout(() => {
          send({ id: 501, method: 'item/commandExecution/requestApproval', params: { itemId: 'cmd-1', command: 'echo hi', cwd: process.cwd() } });
        }, 20);
      } else {
        send({ id: msg.id, result: { turn: { id: 'turn-1' } } });
        send({ method: 'turn/started', params: { threadId: 'thr-1', turn: { id: 'turn-1' } } });
        if (readyFile) fs.writeFileSync(readyFile, '1', 'utf8');
      }
    } else if (msg.method === 'turn/interrupt') {
      send({ id: msg.id, result: {} });
    }
  }
});
process.stdin.on('end', () => {
  events.push('stdin:end');
  save();
  if (mode !== 'approval-hang') {
    setTimeout(() => { clearInterval(keep); process.exit(0); }, 50);
  }
});
`);

// Configurable fake ACP CLI for abort-order and startup-abort tests.
const fakeAcpScript = writeScript('fake-acp-stdin.mjs', `
import fs from 'node:fs';
const logFile = process.env.TEST_LOG_FILE;
const readyFile = process.env.TEST_READY_FILE;
const pidFile = process.env.TEST_PID_FILE;
const mode = process.env.TEST_MODE || 'normal';
const delayMs = Number(process.env.TEST_DELAY_MS) || 180;
if (pidFile) fs.writeFileSync(pidFile, String(process.pid), 'utf8');
const events = [];
const save = () => { if (logFile) fs.writeFileSync(logFile, JSON.stringify(events), 'utf8'); };
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method) { events.push(msg.method); save(); }
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
    } else if (msg.method === 'session/new') {
      if (mode === 'delay-session-new') {
        if (readyFile) fs.writeFileSync(readyFile, '1', 'utf8');
        setTimeout(() => send({ id: msg.id, result: { sessionId: 'sess-late' } }), delayMs);
      } else {
        send({ id: msg.id, result: { sessionId: 'sess-1' } });
      }
    } else if (msg.method === 'session/prompt') {
      if (readyFile) fs.writeFileSync(readyFile, '1', 'utf8');
    }
  }
});
process.stdin.on('end', () => {
  events.push('stdin:end');
  save();
  setTimeout(() => process.exit(0), 50);
});
`);

const { canWriteStdin, runBin, resolveBin } = await import('../server/harness/bin.js');
const { AppServer, runTurn: runCodexTurn } = await import('../server/harness/codex.js');
const { AcpPeer, runAcpTurn } = await import('../server/harness/acp.js');
const { ComputerUseClient } = await import('../server/computer-use.js');
const { CrunchShClient } = await import('../server/sh/client.js');
const { McpClient } = await import('../server/equipments/mcp.js');
const { Kernel } = await import('../server/kernel/index.js');
const { keepAlive } = await import('../server/swarm/host.js');
const { LabAllowlistProxy } = await import('../server/lab/proxy.js');

const nodeBin = (script) => ({ command: process.execPath, prefix: [script], path: script, keep: null });
const spawnedChildren = [];
const trackChild = (c) => { if (c) spawnedChildren.push(c); return c; };
const killChildSync = (c) => {
  if (c && c.exitCode === null && c.pid) {
    try { process.kill(c.pid); } catch { /* gone */ }
  }
};

try {
  // ── (i) AppServer & AcpPeer: trailing request after close() + request() after close() ──
  for (const [name, makePeer] of [
    ['AppServer', () => new AppServer(nodeBin(trailingPeerScript), { cwd: work })],
    ['AcpPeer', () => new AcpPeer(nodeBin(trailingPeerScript), [], { cwd: work, label: 'test-acp' })],
  ]) {
    const peer = makePeer();
    trackChild(peer.child);
    let trailingSeen = false;
    peer.onRequest = (msg) => {
      trailingSeen = true;
      peer.respond(msg.id, { ok: true });
    };
    const pZero = peer.request('never/zero', {}, 0);
    const pTimed = peer.request('never/timed', {}, 60000);
    peer.close();
    const r1 = await expectRejectQuick(pZero);
    const r2 = await expectRejectQuick(pTimed);
    check(r1.rejected && !r1.timedOut && r2.rejected && !r2.timedOut && peer.pending.size === 0, `${name} (i): close() rejects pending requests immediately (incl. timeout=0)`);
    const sawTrailing = await waitFor(() => trailingSeen, 3000);
    check(sawTrailing, `${name} (i): trailing JSON-RPC request arrived after close() while stdout open`);
    check(peer.write({ method: 'after/close' }) === false, `${name} (i): write() after close() returns false`);
    const postZero = await expectRejectQuick(peer.request('post/zero', {}, 0));
    const postTimed = await expectRejectQuick(peer.request('post/timed', {}, 5000));
    check(postZero.rejected && !postZero.timedOut && postTimed.rejected && !postTimed.timedOut && peer.pending.size === 0, `${name} (i): request() after close() rejects immediately with no pending leak`);
    await peer.exited;
  }

  // ── (ii) AppServer & AcpPeer: stdin 'error' (EPIPE) AND errorless stdin.destroy() ('close') while child stays alive ──
  for (const [name, makePeer] of [
    ['AppServer', () => new AppServer(nodeBin(stubbornPeerScript), { cwd: work })],
    ['AcpPeer', () => new AcpPeer(nodeBin(stubbornPeerScript), [], { cwd: work, label: 'test-acp' })],
  ]) {
    // (ii-a) EPIPE
    {
      const peer = makePeer();
      trackChild(peer.child);
      const pZero = peer.request('hang/zero', {}, 0);
      const pTimed = peer.request('hang/timed', {}, 60000);
      check(peer.pending.size === 2, `${name} (ii-a): two pending requests registered before stdin error`);
      peer.child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      const r1 = await expectRejectQuick(pZero);
      const r2 = await expectRejectQuick(pTimed);
      const childStillAlive = peer.child.exitCode === null;
      check(
        r1.rejected && !r1.timedOut && r2.rejected && !r2.timedOut && /stdin error.*EPIPE/i.test(r1.err?.message || '') && childStillAlive && peer.pending.size === 0,
        `${name} (ii-a): stdin EPIPE rejects pending (incl. timeout=0) immediately while child stays alive`,
      );
      peer.close();
      killChildSync(peer.child);
      await peer.exited;
    }

    // (ii-b) Errorless stdin.destroy() ('close' without 'error') while stubborn child stays alive
    {
      const peer = makePeer();
      trackChild(peer.child);
      const pZero = peer.request('hang/close-zero', {}, 0);
      const pTimed = peer.request('hang/close-timed', {}, 60000);
      peer.child.stdin.destroy();
      const r1 = await expectRejectQuick(pZero);
      const r2 = await expectRejectQuick(pTimed);
      const childStillAlive = peer.child.exitCode === null;
      check(
        r1.rejected && !r1.timedOut && r2.rejected && !r2.timedOut && /stdin closed/i.test(r1.err?.message || '') && childStillAlive && peer.pending.size === 0,
        `${name} (ii-b): errorless stdin.destroy() rejects pending (incl. timeout=0) immediately while child stays alive`,
      );
      peer.close();
      killChildSync(peer.child);
      await peer.exited;
    }
  }

  // ── (iii) AppServer & AcpPeer: backpressure (stdin.write returns false) ──
  for (const [name, makePeer] of [
    ['AppServer', () => new AppServer(nodeBin(echoPeerScript), { cwd: work })],
    ['AcpPeer', () => new AcpPeer(nodeBin(echoPeerScript), [], { cwd: work, label: 'test-acp' })],
  ]) {
    const peer = makePeer();
    trackChild(peer.child);
    const origWrite = peer.child.stdin.write.bind(peer.child.stdin);
    peer.child.stdin.write = (...args) => {
      origWrite(...args);
      return false;
    };
    const writeOk = peer.write({ method: 'bp/notify' });
    const res = await peer.request('bp/echo', { a: 1 }, 15000);
    check(writeOk === true && res && res.echo === 'bp/echo', `${name} (iii): backpressure false from stdin.write still returns true and resolves request`);
    peer.close();
    await peer.exited;
  }

  // ── (iv) codex.runTurn & acp.runAcpTurn: onAbort order, startup abort, and post-turn/start broken stdin ──
  {
    const prevCodexBin = process.env.CRUNCH_CODEX_BIN;
    process.env.CRUNCH_CODEX_BIN = fakeCodexScript;
    try {
      // (iv-a) Slow listProcs: CLI must remain alive and stdin open during listing; then turn/interrupt -> stdin:end
      {
        const logFile = path.join(tmp, 'codex-order-a.json');
        const readyFile = path.join(tmp, 'codex-ready-a.flag');
        const pidFile = path.join(tmp, 'codex-pid-a.txt');
        const ctl = new AbortController();
        let listCalls = 0;
        let aliveDuringList = false;
        let stdinStillOpenDuringList = false;
        const slowList = async () => {
          listCalls++;
          await sleep(300);
          if (listCalls === 1) {
            const cliPid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0;
            aliveDuringList = pidAlive(cliPid);
            const evsNow = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, 'utf8')) : [];
            stdinStillOpenDuringList = !evsNow.includes('stdin:end');
          }
          return new Map();
        };
        const turn = runCodexTurn({
          messages: [{ role: 'user', content: 'hello' }],
          emit: () => {},
          signal: ctl.signal,
          approve: async () => 'allow',
          workspace: work,
          model: 'default',
          skills: false,
          env: { TEST_LOG_FILE: logFile, TEST_READY_FILE: readyFile, TEST_PID_FILE: pidFile, TEST_MODE: 'normal' },
          _listProcs: slowList,
          _abortFallbackMs: 120,
        });
        const ready = await waitFor(() => fs.existsSync(readyFile), 15000);
        check(ready, 'codex (iv-a): fake codex reached turn/start');
        ctl.abort();
        const res = await expectRejectQuick(turn, 5000);
        await waitFor(() => fs.existsSync(logFile) && JSON.parse(fs.readFileSync(logFile, 'utf8')).includes('stdin:end'), 3000);
        const evs = JSON.parse(fs.readFileSync(logFile, 'utf8'));
        const iInt = evs.indexOf('turn/interrupt');
        const iEnd = evs.indexOf('stdin:end');
        const intCount = evs.filter((e) => e === 'turn/interrupt').length;
        check(
          aliveDuringList && stdinStillOpenDuringList && res.rejected && !res.timedOut && res.err?.message === 'aborted' && iInt >= 0 && iEnd > iInt && intCount === 1,
          `codex (iv-a): CLI alive & stdin open during slowList, then turn/interrupt sent once before stdin:end (${JSON.stringify(evs)})`,
        );
      }

      // (iv-b1) Abort during thread/start (before turn/start is sent): exits aborted and never sends turn/start
      {
        const logFile = path.join(tmp, 'codex-order-b1.json');
        const readyFile = path.join(tmp, 'codex-ready-b1.flag');
        const ctl = new AbortController();
        const turn = runCodexTurn({
          messages: [{ role: 'user', content: 'hello' }],
          emit: () => {},
          signal: ctl.signal,
          approve: async () => 'allow',
          workspace: work,
          model: 'default',
          skills: false,
          env: { TEST_LOG_FILE: logFile, TEST_READY_FILE: readyFile, TEST_MODE: 'delay-thread-start' },
          _listProcs: async () => new Map(),
          _abortFallbackMs: 120,
        });
        const ready = await waitFor(() => fs.existsSync(readyFile), 15000);
        check(ready, 'codex (iv-b1): fake codex received thread/start');
        ctl.abort();
        const res = await expectRejectQuick(turn, 5000);
        await waitFor(() => fs.existsSync(logFile) && JSON.parse(fs.readFileSync(logFile, 'utf8')).includes('stdin:end'), 3000);
        const evs = JSON.parse(fs.readFileSync(logFile, 'utf8'));
        check(
          res.rejected && !res.timedOut && res.err?.message === 'aborted' && !evs.includes('turn/start'),
          `codex (iv-b1): abort during thread/start exits aborted without starting turn (${JSON.stringify(evs)})`,
        );
      }

      // (iv-b1-listed) Turn aborts and enters finally while initial slowList is still running: finally waits for s.stopping.listed before stdin:end
      {
        const logFile = path.join(tmp, 'codex-order-listed.json');
        const readyFile = path.join(tmp, 'codex-ready-listed.flag');
        const pidFile = path.join(tmp, 'codex-pid-listed.txt');
        const ctl = new AbortController();
        let listCalls = 0;
        let aliveDuringList = false;
        let stdinOpenDuringList = false;
        const slowList = async () => {
          listCalls++;
          await sleep(280);
          if (listCalls === 1) {
            const cliPid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0;
            aliveDuringList = pidAlive(cliPid);
            const evsNow = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, 'utf8')) : [];
            stdinOpenDuringList = !evsNow.includes('stdin:end');
          }
          return new Map();
        };
        const turn = runCodexTurn({
          messages: [{ role: 'user', content: 'hello' }],
          emit: () => {},
          signal: ctl.signal,
          approve: async () => 'allow',
          workspace: work,
          model: 'default',
          skills: false,
          env: { TEST_LOG_FILE: logFile, TEST_READY_FILE: readyFile, TEST_PID_FILE: pidFile, TEST_MODE: 'delay-thread-start', TEST_DELAY_MS: '40' },
          _listProcs: slowList,
          _abortFallbackMs: 120,
        });
        const ready = await waitFor(() => fs.existsSync(readyFile), 15000);
        check(ready, 'codex (iv-listed): fake codex received thread/start');
        ctl.abort();
        const res = await expectRejectQuick(turn, 5000);
        await waitFor(() => fs.existsSync(logFile) && JSON.parse(fs.readFileSync(logFile, 'utf8')).includes('stdin:end'), 3000);
        const evs = JSON.parse(fs.readFileSync(logFile, 'utf8'));
        check(
          aliveDuringList && stdinOpenDuringList && res.rejected && !res.timedOut && res.err?.message === 'aborted' && evs.includes('stdin:end'),
          `codex (iv-listed): finally waits for initial slowList before closing stdin (${JSON.stringify(evs)})`,
        );
      }

      // (iv-b2) Abort while turn/start is in-flight & listProcs completes before turnId arrives: sends turn/interrupt once turnId arrives
      {
        const logFile = path.join(tmp, 'codex-order-b2.json');
        const readyFile = path.join(tmp, 'codex-ready-b2.flag');
        const ctl = new AbortController();
        const turn = runCodexTurn({
          messages: [{ role: 'user', content: 'hello' }],
          emit: () => {},
          signal: ctl.signal,
          approve: async () => 'allow',
          workspace: work,
          model: 'default',
          skills: false,
          env: { TEST_LOG_FILE: logFile, TEST_READY_FILE: readyFile, TEST_MODE: 'delay-turn-start' },
          _listProcs: async () => { await sleep(10); return new Map(); },
          _abortFallbackMs: 400,
        });
        const ready = await waitFor(() => fs.existsSync(readyFile), 15000);
        check(ready, 'codex (iv-b2): fake codex received in-flight turn/start');
        ctl.abort();
        const res = await expectRejectQuick(turn, 5000);
        await waitFor(() => fs.existsSync(logFile) && JSON.parse(fs.readFileSync(logFile, 'utf8')).includes('stdin:end'), 3000);
        const evs = JSON.parse(fs.readFileSync(logFile, 'utf8'));
        const iInt = evs.indexOf('turn/interrupt');
        const iEnd = evs.indexOf('stdin:end');
        const intCount = evs.filter((e) => e === 'turn/interrupt').length;
        check(
          res.rejected && !res.timedOut && res.err?.message === 'aborted' && iInt >= 0 && iEnd > iInt && intCount === 1,
          `codex (iv-b2): abort while turn/start in-flight sends turn/interrupt once turnId arrives (${JSON.stringify(evs)})`,
        );
      }

      // (iv-c) Post-turn/start broken stdin during s.respond() (approval response) while child stays alive unblocks turnOver
      for (const [kind, breakStdin] of [
        ['EPIPE', (s) => s.child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))],
        ['close', (s) => s.child.stdin.destroy()],
      ]) {
        const events = [];
        let srv = null;
        const turn = runCodexTurn({
          messages: [{ role: 'user', content: 'hello' }],
          emit: (e) => events.push(e),
          approve: async () => {
            breakStdin(srv);
            return 'allow';
          },
          workspace: work,
          model: 'default',
          skills: false,
          env: { TEST_MODE: 'approval-hang' },
          _onServer: (s) => { srv = s; trackChild(s.child); },
        });
        const settled = await Promise.race([
          turn.then(() => ({ done: true, timedOut: false, err: null }), (err) => ({ done: true, timedOut: false, err })),
          sleep(2000).then(() => ({ done: false, timedOut: true, err: null })),
        ]);
        const errEv = events.find((e) => e.type === 'error');
        check(
          settled.done && !settled.timedOut && !!errEv && /stdin/i.test(errEv.message || ''),
          `codex (iv-c): post-turn/start stdin ${kind} during s.respond() unblocks turnOver with error event`,
        );
        killChildSync(srv?.child);
        if (srv) await srv.exited;
      }
    } finally {
      if (prevCodexBin === undefined) delete process.env.CRUNCH_CODEX_BIN;
      else process.env.CRUNCH_CODEX_BIN = prevCodexBin;
    }
  }

  {
    const prevAcpBin = process.env.CRUNCH_TEST_ACP_BIN;
    process.env.CRUNCH_TEST_ACP_BIN = fakeAcpScript;
    try {
      const cfg = {
        id: 'test-acp',
        label: 'TestACP',
        bin: () => resolveBin('test-acp', 'TEST_ACP_BIN'),
        args: () => [],
        authPrefer: () => [],
      };

      // (iv-a) ACP slow listProcs: CLI alive & stdin open during listing; then session/cancel -> stdin:end
      {
        const logFile = path.join(tmp, 'acp-order-a.json');
        const readyFile = path.join(tmp, 'acp-ready-a.flag');
        const pidFile = path.join(tmp, 'acp-pid-a.txt');
        const ctl = new AbortController();
        let listCalls = 0;
        let aliveDuringList = false;
        let stdinStillOpenDuringList = false;
        const slowList = async () => {
          listCalls++;
          await sleep(300);
          if (listCalls === 1) {
            const cliPid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0;
            aliveDuringList = pidAlive(cliPid);
            const evsNow = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, 'utf8')) : [];
            stdinStillOpenDuringList = !evsNow.includes('stdin:end');
          }
          return new Map();
        };
        const turn = runAcpTurn(cfg, {
          messages: [{ role: 'user', content: 'hello' }],
          emit: () => {},
          signal: ctl.signal,
          approve: async () => 'allow',
          workspace: work,
          model: 'default',
          skills: false,
          env: { TEST_LOG_FILE: logFile, TEST_READY_FILE: readyFile, TEST_PID_FILE: pidFile, TEST_MODE: 'normal' },
          _listProcs: slowList,
          _abortFallbackMs: 120,
        });
        const ready = await waitFor(() => fs.existsSync(readyFile), 15000);
        check(ready, 'acp (iv-a): fake ACP reached session/prompt');
        ctl.abort();
        const res = await expectRejectQuick(turn, 5000);
        await waitFor(() => fs.existsSync(logFile) && JSON.parse(fs.readFileSync(logFile, 'utf8')).includes('stdin:end'), 3000);
        const evs = JSON.parse(fs.readFileSync(logFile, 'utf8'));
        const iCancel = evs.indexOf('session/cancel');
        const iEnd = evs.indexOf('stdin:end');
        const cancelCount = evs.filter((e) => e === 'session/cancel').length;
        check(
          aliveDuringList && stdinStillOpenDuringList && res.rejected && !res.timedOut && res.err?.message === 'aborted' && iCancel >= 0 && iEnd > iCancel && cancelCount === 1,
          `acp (iv-a): CLI alive & stdin open during slowList, then session/cancel sent once before stdin:end (${JSON.stringify(evs)})`,
        );
      }

      // (iv-b) ACP abort while session/new is in-flight & listProcs finishes before sessionId arrives: sends session/cancel once sessionId arrives and skips session/prompt
      {
        const logFile = path.join(tmp, 'acp-order-b.json');
        const readyFile = path.join(tmp, 'acp-ready-b.flag');
        const ctl = new AbortController();
        const turn = runAcpTurn(cfg, {
          messages: [{ role: 'user', content: 'hello' }],
          emit: () => {},
          signal: ctl.signal,
          approve: async () => 'allow',
          workspace: work,
          model: 'default',
          skills: false,
          env: { TEST_LOG_FILE: logFile, TEST_READY_FILE: readyFile, TEST_MODE: 'delay-session-new' },
          _listProcs: async () => { await sleep(10); return new Map(); },
          _abortFallbackMs: 400,
        });
        const ready = await waitFor(() => fs.existsSync(readyFile), 15000);
        check(ready, 'acp (iv-b): fake ACP received in-flight session/new');
        ctl.abort();
        const res = await expectRejectQuick(turn, 5000);
        await waitFor(() => fs.existsSync(logFile) && JSON.parse(fs.readFileSync(logFile, 'utf8')).includes('stdin:end'), 3000);
        const evs = JSON.parse(fs.readFileSync(logFile, 'utf8'));
        const iCancel = evs.indexOf('session/cancel');
        const iEnd = evs.indexOf('stdin:end');
        const cancelCount = evs.filter((e) => e === 'session/cancel').length;
        check(
          res.rejected && !res.timedOut && res.err?.message === 'aborted' && iCancel >= 0 && iEnd > iCancel && cancelCount === 1 && !evs.includes('session/prompt'),
          `acp (iv-b): abort during session/new sends session/cancel once sessionId arrives and skips session/prompt (${JSON.stringify(evs)})`,
        );
      }

      // (iv-listed) ACP turn exits into finally while initial slowList is still running: finally waits for peer.stopping.listed before stdin:end
      {
        const logFile = path.join(tmp, 'acp-order-listed.json');
        const readyFile = path.join(tmp, 'acp-ready-listed.flag');
        const pidFile = path.join(tmp, 'acp-pid-listed.txt');
        const ctl = new AbortController();
        let listCalls = 0;
        let aliveDuringList = false;
        let stdinOpenDuringList = false;
        const slowList = async () => {
          listCalls++;
          await sleep(280);
          if (listCalls === 1) {
            const cliPid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0;
            aliveDuringList = pidAlive(cliPid);
            const evsNow = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, 'utf8')) : [];
            stdinOpenDuringList = !evsNow.includes('stdin:end');
          }
          return new Map();
        };
        const turn = runAcpTurn(cfg, {
          messages: [{ role: 'user', content: 'hello' }],
          emit: () => {},
          signal: ctl.signal,
          approve: async () => 'allow',
          workspace: work,
          model: 'default',
          skills: false,
          env: { TEST_LOG_FILE: logFile, TEST_READY_FILE: readyFile, TEST_PID_FILE: pidFile, TEST_MODE: 'delay-session-new', TEST_DELAY_MS: '40' },
          _listProcs: slowList,
          _abortFallbackMs: 120,
        });
        const ready = await waitFor(() => fs.existsSync(readyFile), 15000);
        check(ready, 'acp (iv-listed): fake ACP received session/new');
        ctl.abort();
        const res = await expectRejectQuick(turn, 5000);
        await waitFor(() => fs.existsSync(logFile) && JSON.parse(fs.readFileSync(logFile, 'utf8')).includes('stdin:end'), 3000);
        const evs = JSON.parse(fs.readFileSync(logFile, 'utf8'));
        check(
          aliveDuringList && stdinOpenDuringList && res.rejected && !res.timedOut && res.err?.message === 'aborted' && evs.includes('stdin:end'),
          `acp (iv-listed): finally waits for initial slowList before closing stdin (${JSON.stringify(evs)})`,
        );
      }
    } finally {
      if (prevAcpBin === undefined) delete process.env.CRUNCH_TEST_ACP_BIN;
      else process.env.CRUNCH_TEST_ACP_BIN = prevAcpBin;
    }
  }

  // ── (v) runBin, ComputerUseClient, CrunchShClient, McpClient, Kernel ──
  {
    // runBin with early-exiting child and large stdin payload
    const bigInput = 'x'.repeat(256 * 1024);
    const r = await runBin(nodeBin(earlyExitScript), [], { cwd: work, input: bigInput, timeout: 5000 });
    check(r && typeof r.code === 'number', `runBin (v): early exit with large stdin completes without uncaught error (code=${r.code})`);
  }

  {
    // ComputerUseClient: ended stdin + errorless stdin.destroy() kills stubborn child & rejects pending
    const cu = new ComputerUseClient({ binary: fakeMouseStubbornScript, env: {}, initTimeoutMs: 15000, callTimeoutMs: 60000 });
    await cu.ensureReady();
    const child = trackChild(cu._proc);
    cu._proc.stdin.end();
    check(cu._proc.stdin.writableEnded === true && !canWriteStdin(cu._proc.stdin), 'computer-use (v): stdin ended sets writableEnded and canWriteStdin=false');
    cu._sendNotification('after/end', {});
    const rpcRes = await expectRejectQuick(cu._sendRpc('tools/call', { name: 'noop' }, { timeoutMs: 5000 }));
    check(rpcRes.rejected && !rpcRes.timedOut && cu._pending.size === 0, 'computer-use (v): _sendNotification no-ops and _sendRpc rejects immediately on ended stdin');
    await cu.close({ timeoutMs: 300 });
    killChildSync(child);

    const cu2 = new ComputerUseClient({ binary: fakeMouseStubbornScript, env: {}, initTimeoutMs: 15000, callTimeoutMs: 60000 });
    await cu2.ensureReady();
    const child2 = trackChild(cu2._proc);
    const pending2 = cu2._sendRpc('tools/call', { name: 'hang' }, { timeoutMs: 60000 });
    child2.stdin.destroy();
    const r2 = await expectRejectQuick(pending2);
    const exited2 = await waitFor(() => child2.exitCode !== null || child2.signalCode !== null, 3000);
    check(r2.rejected && !r2.timedOut && cu2._pending.size === 0 && exited2, 'computer-use (v): errorless stdin.destroy() rejects pending RPC immediately and terminates stubborn child');
    await cu2.close({ timeoutMs: 300 });

    // Reconnect immediately after stdin break: delayed old child close / stdout data must not break new child RPC
    const cu3 = new ComputerUseClient({ binary: fakeMouseStubbornScript, env: {}, initTimeoutMs: 15000, callTimeoutMs: 15000 });
    await cu3.ensureReady();
    const oldMouse = trackChild(cu3._proc);
    oldMouse.stdin.destroy();
    await waitFor(() => cu3._proc === null, 2000);
    await cu3.ensureReady();
    const newMouse = trackChild(cu3._proc);
    const newRpcP = cu3._sendRpc('tools/call', { name: 'slow_ok' }, { timeoutMs: 5000 });
    oldMouse.stdout.emit('data', Buffer.from('{"stale":'));
    oldMouse.emit('close', 1, null);
    const newRpcRes = await newRpcP;
    const parsedMouse = JSON.parse(newRpcRes?.content?.[0]?.text || '{}');
    check(newMouse && newMouse !== oldMouse && parsedMouse.pid === newMouse.pid, 'computer-use (v): delayed close/stdout from old child does not reject or corrupt reconnected child RPC');
    await cu3.close({ timeoutMs: 300 });
    killChildSync(newMouse);

    // Same-tick stdin.destroy() -> immediate ensureReady() (before 'close' event): reaps old child & rejects pending
    const cu4 = new ComputerUseClient({ binary: fakeMouseStubbornScript, env: {}, initTimeoutMs: 15000, callTimeoutMs: 60000 });
    await cu4.ensureReady();
    const oldMouse4 = trackChild(cu4._proc);
    const oldHang4 = cu4._sendRpc('tools/call', { name: 'hang' }, { timeoutMs: 0 });
    oldMouse4.stdin.destroy();
    const readyMouse4 = cu4.ensureReady();
    const oldHangRes4 = await expectRejectQuick(oldHang4);
    await readyMouse4;
    const newMouse4 = trackChild(cu4._proc);
    const oldExited4 = await waitFor(() => oldMouse4.exitCode !== null || oldMouse4.signalCode !== null, 3000);
    const newRpcRes4 = await cu4._sendRpc('tools/call', { name: 'slow_ok' }, { timeoutMs: 5000 });
    const parsedMouse4 = JSON.parse(newRpcRes4?.content?.[0]?.text || '{}');
    check(
      oldHangRes4.rejected && !oldHangRes4.timedOut && oldExited4 && newMouse4 && newMouse4 !== oldMouse4 && parsedMouse4.pid === newMouse4.pid,
      'computer-use (v): same-tick ensureReady() after stdin.destroy() rejects old timeout=0 RPC, kills old child, and succeeds on new child',
    );
    await cu4.close({ timeoutMs: 300 });
    killChildSync(newMouse4);
  }

  {
    // CrunchShClient: early exit during ensureReady + ended stdin + errorless stdin.destroy() kills stubborn child
    const shFail = new CrunchShClient({ binary: earlyExitScript, env: {}, helloTimeoutMs: 5000 });
    const initRes = await expectRejectQuick(shFail.ensureReady(), 5000);
    check(initRes.rejected && !initRes.timedOut, 'sh/client (v): early exit during ensureReady rejects cleanly with 0 uncaught errors');
    shFail.close();

    const sh = new CrunchShClient({ binary: fakeShStubbornScript, env: {}, helloTimeoutMs: 15000 });
    await sh.ensureReady();
    const child = trackChild(sh._proc);
    child.stdin.end();
    sh._fireCancel({ request_id: 1 });
    const rawRes = await expectRejectQuick(sh._sendRaw('run', { cmd: 'echo hi' }, { timeoutMs: 5000 }));
    check(rawRes.rejected && !rawRes.timedOut && sh._pending.size === 0, 'sh/client (v): _fireCancel no-ops and _sendRaw rejects immediately on ended stdin');
    sh.close();
    killChildSync(child);

    const sh2 = new CrunchShClient({ binary: fakeShStubbornScript, env: {}, helloTimeoutMs: 15000 });
    await sh2.ensureReady();
    const child2 = trackChild(sh2._proc);
    const pending2 = sh2._sendRaw('run', { cmd: 'sleep 60' }, { timeoutMs: 0 });
    child2.stdin.destroy();
    const r2 = await expectRejectQuick(pending2);
    const exited2 = await waitFor(() => child2.exitCode !== null || child2.signalCode !== null, 3000);
    check(r2.rejected && !r2.timedOut && sh2._pending.size === 0 && exited2, 'sh/client (v): errorless stdin.destroy() rejects pending RPC (timeout=0) immediately and terminates stubborn child');
    sh2.close();

    // Reconnect after stdin break + stale abort signal must not reject new child or send stale cancel
    const sh3 = new CrunchShClient({ binary: fakeShStubbornScript, env: {}, helloTimeoutMs: 15000 });
    await sh3.ensureReady();
    const oldSh = trackChild(sh3._proc);
    const staleCtl = new AbortController();
    const staleReq = sh3._sendRaw('hang', {}, { signal: staleCtl.signal, timeoutMs: 60000, cancellable: true });
    oldSh.stdin.destroy();
    const staleRes = await expectRejectQuick(staleReq);
    await sh3.ensureReady();
    const newSh = trackChild(sh3._proc);
    const pingP = sh3._sendRaw('ping', {}, { timeoutMs: 5000 });
    oldSh.stdout.emit('data', '{"stale":');
    oldSh.emit('close', 1, null);
    staleCtl.abort();
    const pingRes = await pingP;
    const cancelStats = await sh3._sendRaw('get_cancels', {}, { timeoutMs: 5000 });
    check(
      staleRes.rejected && !staleRes.timedOut && newSh && newSh !== oldSh && pingRes?.pid === newSh.pid,
      'sh/client (v): delayed close/stdout from old child does not reject or corrupt reconnected child RPC',
    );
    check(
      Array.isArray(cancelStats?.cancels) && cancelStats.cancels.length === 0,
      'sh/client (v): aborting signal from rejected pre-disconnect request sends 0 stale cancels to new child',
    );
    sh3.close();
    killChildSync(newSh);

    // Same-tick stdin.destroy() -> immediate ensureReady() (before 'close' event): reaps old child & rejects timeout=0 RPC
    const sh4 = new CrunchShClient({ binary: fakeShStubbornScript, env: {}, helloTimeoutMs: 15000 });
    await sh4.ensureReady();
    const oldSh4 = trackChild(sh4._proc);
    const oldHangSh4 = sh4._sendRaw('hang', {}, { timeoutMs: 0 });
    oldSh4.stdin.destroy();
    const readySh4 = sh4.ensureReady();
    const oldHangShRes4 = await expectRejectQuick(oldHangSh4);
    await readySh4;
    const newSh4 = trackChild(sh4._proc);
    const oldShExited4 = await waitFor(() => oldSh4.exitCode !== null || oldSh4.signalCode !== null, 3000);
    const pingRes4 = await sh4._sendRaw('ping', {}, { timeoutMs: 5000 });
    check(
      oldHangShRes4.rejected && !oldHangShRes4.timedOut && oldShExited4 && newSh4 && newSh4 !== oldSh4 && pingRes4?.pid === newSh4.pid,
      'sh/client (v): same-tick ensureReady() after stdin.destroy() rejects old timeout=0 RPC, kills old child, and succeeds on new child',
    );
    sh4.close();
    killChildSync(newSh4);
  }

  {
    // McpClient: ended stdin, EPIPE, and errorless stdin.destroy() kills stubborn child
    const mcp = new McpClient({ command: fakeMcpStubbornScript, cwd: work, label: 'fake-mcp' });
    await mcp.start({ timeout: 15000 });
    const child1 = trackChild(mcp.child);
    mcp.child.stdin.end();
    mcp.notify('notifications/cancelled', {});
    const r = await expectRejectQuick(mcp.request('tools/list', {}, { timeout: 5000 }));
    check(r.rejected && !r.timedOut && mcp.waiting.size === 0, 'equipments/mcp (v): request rejects immediately with no waiting leak on ended stdin');
    mcp.stop();
    killChildSync(child1);

    const mcp2 = new McpClient({ command: fakeMcpStubbornScript, cwd: work, label: 'fake-mcp-2' });
    await mcp2.start({ timeout: 15000 });
    const child2 = trackChild(mcp2.child);
    const pending2 = mcp2.request('tools/list', {}, { timeout: 60000 });
    child2.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    const r2 = await expectRejectQuick(pending2);
    const exited2 = await waitFor(() => child2.exitCode !== null || child2.signalCode !== null, 3000);
    check(r2.rejected && !r2.timedOut && mcp2.waiting.size === 0 && exited2, 'equipments/mcp (v): stdin EPIPE rejects pending request immediately and terminates stubborn child');
    mcp2.stop();

    const mcp3 = new McpClient({ command: fakeMcpStubbornScript, cwd: work, label: 'fake-mcp-3' });
    await mcp3.start({ timeout: 15000 });
    const child3 = trackChild(mcp3.child);
    const pending3 = mcp3.request('tools/list', {}, { timeout: 60000 });
    child3.stdin.destroy();
    const r3 = await expectRejectQuick(pending3);
    const exited3 = await waitFor(() => child3.exitCode !== null || child3.signalCode !== null, 3000);
    check(r3.rejected && !r3.timedOut && mcp3.waiting.size === 0 && exited3, 'equipments/mcp (v): errorless stdin.destroy() rejects pending request immediately and terminates stubborn child');
    mcp3.stop();
  }

  {
    // Kernel: uses constructor's built-in stdin error/close listeners (no manual listener registration)
    const child1 = trackChild(spawn(process.execPath, [stubbornPeerScript], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }));
    const k1 = new Kernel(child1, { version: '0.5.0', theorems: [] });
    child1.stdin.end();
    const r1 = await expectRejectQuick(k1.send('hello', 5000));
    check(r1.rejected && !r1.timedOut && k1.waiting.length === 0, 'kernel (v): send() rejects immediately with no waiting leak on ended stdin');
    k1.close();
    killChildSync(child1);

    const child2 = trackChild(spawn(process.execPath, [stubbornPeerScript], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }));
    const k2 = new Kernel(child2, { version: '0.5.0', theorems: [] });
    const p2 = k2.send('hello', 60000);
    child2.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    const r2 = await expectRejectQuick(p2);
    const exited2 = await waitFor(() => child2.exitCode !== null || child2.signalCode !== null, 3000);
    check(r2.rejected && !r2.timedOut && k2.waiting.length === 0 && exited2, 'kernel (v): constructor stdin EPIPE rejects pending send() immediately and terminates stubborn child');
    k2.close();

    const child3 = trackChild(spawn(process.execPath, [stubbornPeerScript], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }));
    const k3 = new Kernel(child3, { version: '0.5.0', theorems: [] });
    const p3 = k3.send('hello', 60000);
    child3.stdin.destroy();
    const r3 = await expectRejectQuick(p3);
    const exited3 = await waitFor(() => child3.exitCode !== null || child3.signalCode !== null, 3000);
    check(r3.rejected && !r3.timedOut && k3.waiting.length === 0 && exited3, 'kernel (v): constructor errorless stdin.destroy() rejects pending send() immediately and terminates stubborn child');
    k3.close();
  }

  // ── (vi) swarm/host.js keepAlive & lab/proxy.js _handleConnect ──
  {
    // Case A: res.end() triggers 'finish' before 'close'
    const resA = Object.assign(new EventEmitter(), {
      writable: true,
      writableEnded: false,
      destroyed: false,
      writes: 0,
      write() {
        if (this.writableEnded) throw new Error('ERR_STREAM_WRITE_AFTER_END');
        this.writes++;
        return true;
      },
      end() {
        this.writableEnded = true;
        this.writable = false;
        this.emit('finish');
      },
    });
    const timerA = keepAlive(resA, 20);
    resA.end();
    await sleep(75);
    const destroyedA = timerA._destroyed === true;
    clearInterval(timerA);
    check(resA.writes === 0 && destroyedA, 'swarm/host (vi): keepAlive stops on finish before close (0 writes, timer._destroyed=true)');

    // Case B: writableEnded becomes true without finish/close event
    const resB = Object.assign(new EventEmitter(), {
      writable: false,
      writableEnded: true,
      destroyed: false,
      writes: 0,
      write() {
        this.writes++;
        throw new Error('ERR_STREAM_WRITE_AFTER_END');
      },
    });
    const timerB = keepAlive(resB, 15);
    await sleep(60);
    const destroyedB = timerB._destroyed === true;
    clearInterval(timerB);
    check(resB.writes === 0 && destroyedB, 'swarm/host (vi): keepAlive checks writableEnded/writable before write and self-clears (timer._destroyed=true)');
  }

  {
    // lab/proxy.js _handleConnect: clientSocket emits 'error' during async await; injected connect forbids real network calls
    const proxy = new LabAllowlistProxy({
      contract: {
        targetKind: 'authorized_external',
        allowedOrigins: ['https://example.test:443'],
        deniedOrigins: [],
        allowedHttpMethods: ['GET', 'POST'],
        httpPolicy: 'read_write',
      },
      lookup: async () => {
        await sleep(60);
        return [{ address: '93.184.216.34', family: 4 }];
      },
      connect: () => {
        throw new Error('unexpected external connect');
      },
    });
    proxy._checkAccess = async () => {
      await sleep(50);
      return { ok: true };
    };
    const sock = Object.assign(new EventEmitter(), {
      writable: true,
      writableEnded: false,
      destroyed: false,
      writes: 0,
      pause() {},
      resume() {},
      setTimeout() {},
      pipe() {},
      write() {
        this.writes++;
        if (this.writableEnded) throw new Error('ERR_STREAM_WRITE_AFTER_END');
        return true;
      },
      destroy() {
        this.destroyed = true;
        this.writable = false;
      },
    });
    const handleP = proxy._handleConnect({ url: 'example.test:443', headers: {} }, sock, Buffer.alloc(0));
    await sleep(15);
    sock.writableEnded = true;
    sock.writable = false;
    sock.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
    await handleP;
    check(sock.writes === 0 && sock.destroyed === true, 'lab/proxy (vi): _handleConnect catches clientSocket error during await with 0 writes and 0 external connects');

    // Also verify denyTunnel skips write when socket is already writableEnded
    const sock2 = Object.assign(new EventEmitter(), {
      writable: false,
      writableEnded: true,
      destroyed: false,
      writes: 0,
      pause() {},
      resume() {},
      setTimeout() {},
      write() {
        this.writes++;
        throw new Error('ERR_STREAM_WRITE_AFTER_END');
      },
      destroy() {
        this.destroyed = true;
      },
    });
    await proxy._handleConnect({ url: 'bad-authority', headers: {} }, sock2, Buffer.alloc(0));
    check(sock2.writes === 0 && sock2.destroyed === true, 'lab/proxy (vi): denyTunnel skips write when clientSocket.writableEnded is true');
  }

  // Final settle to catch any delayed uncaught errors
  await sleep(100);
  check(uncaught.length === 0, `0 uncaughtException / unhandledRejection across all scenarios${uncaught.length ? `: ${uncaught.join(' | ')}` : ''}`);
} finally {
  process.removeListener('uncaughtException', onUncaught);
  process.removeListener('unhandledRejection', onUnhandled);
  for (const c of spawnedChildren) killChildSync(c);
  await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
