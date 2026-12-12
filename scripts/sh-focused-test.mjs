// Offline Sh checks for the native binary built by CI. No server or model is needed.
import './lib/test-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { checkDataDir, testPath } from './lib/test-paths.mjs';
import { measureShCache } from './lib/sh-cache-bench.mjs';
import {
  checkShAssets, checkShPlatform, fetchedPath, LOCAL_BIN, PLATFORM, sha256, SH_TARGETS, verifyFetched,
} from '../server/sh/release.js';
import { CrunchShClient, closeSharedShClient, getSharedShClient } from '../server/sh/client.js';
import { buildPolicy } from '../server/sh/policy.js';
import { executeTool } from '../server/tools.js';
import { formatRunOutput, runGuarded, runBatchGuarded, sessionGuarded } from '../server/sh/gate.js';
import { ShMetrics } from '../server/sh/metrics.js';
import { SH_MCP_TOOLS, shMcpRoute } from '../server/sh/mcp.js';

const scratch = testPath(path.join(await checkDataDir(), 'scratch'));
fs.mkdirSync(scratch, { recursive: true });
const work = fs.mkdtempSync(testPath(path.join(scratch, 'sh-focused-')));
const client = new CrunchShClient({ binary: process.env.CRUNCH_SH || LOCAL_BIN });

function checkRelease() {
  const source = sha256('test sources');
  const digest = sha256('test binary');
  const assets = SH_TARGETS.map((t) => digest + '  crunch-sh-' + t + (t.startsWith('win32-') ? '.exe' : ''));
  const sums = assets.join('\n');
  const files = checkShAssets(source, sums, source);
  assert.throws(() => checkShAssets(source, sums, digest), /source differs/);
  assert.throws(() => checkShAssets(source, assets.slice(1).join('\n'), source), /Missing/);
  assert.throws(() => checkShAssets(source, sums + '\n' + assets[0], source), /Duplicate/);
  assert.throws(() => checkShAssets(source, sums.replace(digest, 'bad'), source), /Invalid/);
  const release = { tag: 'sh-v0.0.0', files, source };
  const opts = { dataDir: work, platform: 'linux-arm64', expectedSource: source, release };
  const file = testPath(fetchedPath(release, opts));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'test binary');
  assert.equal(verifyFetched(opts).path, file);
  assert.match(verifyFetched({ ...opts, expectedSource: digest }).why, /source hash/);
  fs.writeFileSync(file, 'changed binary');
  assert.match(verifyFetched(opts).why, /SHA-256 mismatch/);
  assert.throws(() => checkShPlatform({ engine: 'crunch-sh', platform: 'macos-aarch64' }, 'darwin-x64'), /Expected/);
  checkShPlatform({ engine: 'crunch-sh', platform: 'windows-aarch64' }, 'win32-arm64');
  assert.throws(() => checkShPlatform({ engine: 'crunch-sh', platform: 'windows-x86_64' }, 'win32-arm64'), /Expected/);
  assert.throws(() => checkShAssets(source, sums.replace('win32-arm64.exe', 'win32-arm64'), source), /Invalid/);
}

async function checkSearch() {
  const dir = path.join(work, 'search');
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'skip'), 'hit');
  fs.mkdirSync(path.join(dir, 'build'));
  fs.writeFileSync(path.join(dir, 'build', 'skip'), 'hit');
  const file = process.platform === 'win32' ? '日本語.txt' : '日本語:123.txt';
  fs.writeFileSync(path.join(dir, file), 'no\n HIT: ' + 'a'.repeat(65536) + '\nhit 2\nhit 3\n');
  const sh = getSharedShClient();
  const before = await sh.cacheStats();
  const result = await executeTool('grep', { pattern: 'hit', path: '.', max_results: 2 }, dir);
  assert.equal(result.ok, true);
  assert.match(result.summary, /2 hits · 1 files · crunch-sh/);
  assert.equal(result.output, file + ':2: HIT: ' + 'a'.repeat(195) + '\n' + file + ':3: hit 2');
  const after = await sh.cacheStats();
  assert.equal(after.file_misses - before.file_misses, 1);
  fs.writeFileSync(path.join(dir, file), 'hit' + 'a'.repeat(196) + '📁\n');
  const unicode = await executeTool('grep', { pattern: 'hit', path: '.', max_results: 1 }, dir);
  assert.equal(unicode.output, file + ':1: hit' + 'a'.repeat(196));
}

async function checkGate() {
  const long = 'x'.repeat(35999) + '📁' + 'x'.repeat(34000) + '📁' + 'x'.repeat(23994) + 'ERROR';
  const clipped = formatRunOutput({ text: long, exit_code: 9 }).output;
  assert(clipped.endsWith('ERROR\n[exit 9]') && clipped.includes('[truncated '));
  assert.equal(Buffer.from(clipped).toString('utf8'), clipped);
  assert.deepEqual(SH_MCP_TOOLS.map((t) => t.name), ['run', 'run_batch', 'session']);
  assert.doesNotMatch(JSON.stringify(SH_MCP_TOOLS), /"(anyOf|oneOf|\$ref)"/);
  const approvals = [];
  const ctx = {
    client, workspace: work, scratch: work, scope: 'check', ownedSessions: new Map(), preview: true,
    roots: [work], metrics: new ShMetrics(),
    approve: async ({ tool }) => {
      approvals.push(tool);
      return tool === 'run_command' && approvals.length !== 3 ? 'allow' : 'deny';
    },
  };
  const single = await runGuarded(ctx, { cmd: 'echo ok', compact: true });
  assert(single.ok && single.output.includes('ok') && !single.stdout);
  assert.equal(ctx.metrics.snapshot().deliveredBytes, Buffer.byteLength(single.output));
  const checkList = async (count) => {
    const before = ctx.metrics.snapshot().deliveredBytes;
    const result = await sessionGuarded(ctx, { action: 'list' });
    assert.equal(result.sessions.length, count);
    assert.equal(ctx.metrics.snapshot().deliveredBytes - before, Buffer.byteLength(result.output));
  };
  await checkList(0);
  const denied = await runBatchGuarded(ctx, { jobs: [{ cmd: 'echo first > forbidden' }, { cmd: 'echo second' }] });
  assert(denied.blocked && !fs.existsSync(path.join(work, 'forbidden')));
  assert.deepEqual(approvals, Array(3).fill('run_command'));

  const batch = await runBatchGuarded(ctx, { jobs: [{ cmd: 'echo one' }, { cmd: 'echo two' }], batch_timeout_ms: 5000 });
  assert(batch.ok && batch.output.includes('one') && batch.output.includes('two'));
  const script = [
    "if (process.argv[2] !== process.env.CRUNCH_SCRATCH || process.argv[3] !== 'two words') process.exit(2)",
    "process.stdout.write('READY\\n')",
    "process.stdin.once('data', () => {",
    "  const text = Buffer.from('日本\\nsecond\\nDONE\\n')",
    "  process.stdout.write(text.subarray(0, 1))",
    "  setTimeout(() => process.stdout.write(text.subarray(1)), 90)",
    "})",
  ].join('\n');
  fs.writeFileSync(testPath(path.join(work, 'log.cjs')), script);
  const refused = await sessionGuarded(ctx, { action: 'start', direct: true, cmd: 'echo not-run > no-shell' });
  assert(!refused.ok && !fs.existsSync(path.join(work, 'no-shell')));
  const started = await sessionGuarded(ctx, {
    action: 'start', direct: true, cmd: 'node log.cjs "$CRUNCH_SCRATCH" "two words"', wait_for: 'READY', timeout_ms: 5000,
  });
  assert(started.ok && started.running && started.matched && started.output.includes('condition matched'));
  await checkList(1);
  const session_id = started.session_id;
  const badSignal = await sessionGuarded(ctx, { action: 'signal', session_id, signal: 'SIGTERM', wait_for: '[' });
  assert(!badSignal.ok);
  const badWrite = await sessionGuarded(ctx, { action: 'write', session_id, eof: true, wait_for: '[' });
  assert(!badWrite.ok);
  const write = await sessionGuarded(ctx, { action: 'write', session_id, input: 'go\n', eof: true });
  assert(write.ok);
  const page = { action: 'read', session_id, max_bytes: 4, wait_for: 'DONE', timeout_ms: 5000 };
  const other = await sessionGuarded({ ...ctx, scope: 'other' }, page);
  assert(!other.ok && other.summary === 'unknown session');
  const first = await sessionGuarded(ctx, page);
  assert(first.ok && first.matched && first.raw.text === '日' && first.raw.has_more && first.output.includes('next_cursor='));
  const next = await sessionGuarded(ctx, { action: 'read', session_id, cursor: first.raw.next_cursor });
  assert(next.raw.text.startsWith('本\nsecond'));
  const filtered = await sessionGuarded(ctx, { action: 'read', session_id, peek: true, grep: '^second' });
  assert.equal(filtered.raw.text, 'second\n');
  assert(filtered.raw.read_bytes > Buffer.byteLength(filtered.raw.text));
  const final = await sessionGuarded(ctx, { action: 'read', session_id, wait_for: 'NOT_PRINTED', timeout_ms: 3000 });
  assert.equal(final.raw.text, '日本\nsecond\nDONE\n');
  assert(!final.running && final.output.includes('exited without a match') && !ctx.ownedSessions.has(session_id));
}

// Exercise the existing tools/call handler in memory, without a socket or live session.
async function checkMcp() {
  const metrics = new ShMetrics();
  const ctx = {
    workspace: work, scratch: work, roots: [work], scope: 'mock-mcp',
    approve: async ({ tool, details }) =>
      tool === 'run_command' && details.op?.command === 'cat synthetic.log' ? 'allow' : 'deny',
  };
  const log = 'test pass ... ok\n'.repeat(1000) + 'ERROR: details\n';
  fs.writeFileSync(testPath(path.join(work, 'synthetic.log')), log);
  const auth = '0'.repeat(64);
  const tokens = { find: (key) => (key === auth ? ctx : null) };
  const invoke = async (compact) => {
    const msg = { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'run', arguments: { cmd: 'cat synthetic.log', max_output_bytes: 2048, compact } } };
    const req = Readable.from([Buffer.from(JSON.stringify(msg))]);
    req.method = 'POST';
    req.headers = { authorization: 'Bearer ' + auth };
    let reply;
    const res = { writeHead(status) { assert.equal(status, 200); }, end(body) { reply = JSON.parse(body); } };
    await shMcpRoute(req, res, { tokens, client, ownedSessions: new Map(), metrics });
    assert.equal(reply.result.isError, false);
    const text = reply.result.content[0].text;
    assert(text.includes('ERROR: details') && text.includes('[exit 0]'));
    if (compact) assert(text.includes('folded 1000'));
    return Buffer.byteLength(text);
  };
  const normal = await invoke(false);
  const compact = await invoke(true);
  assert(compact < normal);
  assert.equal(metrics.snapshot().deliveredBytes, normal + compact);
  console.log('Synthetic MCP text bytes (standard, compact)', normal, compact);
}

async function checkCacheTimings() {
  const policy = buildPolicy({ workspace: work, scratch, roots: [scratch] });
  assert(policy.off_limits.length && policy.off_limits_except.length && policy.key_files.length);
  for (const invalid of [{ off_limits: [] }, { off_limits_except: [] }, { key_files: [] }, { allow_keys: true }]) {
    await assert.rejects(measureShCache({ policy: { ...policy, ...invalid } }), /protected search policy/);
  }
  // Script the clock so scheduling jitter is never needed to test the CI decision.
  async function measure(cold, faulty = false) {
    let time = 0;
    let opened = 0;
    let closed = 0;
    const result = await measureShCache({
      cmd: 'rg fixture .', cwd: work, policy, now: () => time,
      createClient() {
        const pair = opened++;
        const times = [cold[pair], 5, 50, 50, 50, 500];
        return {
          async ensureReady() { time += 200; },
          async run(payload) {
            assert.equal(payload.policy, policy);
            time += times.shift();
            const changed = faulty && pair === 1 && times.length === 0;
            return { exit_code: 0, stdout: changed ? 'changed' : 'same', stderr: '' };
          },
          async cacheStats() {
            return {
              tree_hits: 5, file_hits: faulty && pair === 3 ? 0 : 5,
              parent_reuses: faulty && pair === 2 ? 0 : 4, invalidations: 0,
            };
          },
          close() { assert.equal(times.length, 0); closed++; },
        };
      },
    });
    assert.equal(opened, 5);
    assert.equal(closed, opened);
    return result;
  }
  const jitter = await measure([60, 110, 110, 110, 110]);
  assert(jitter.equal && jitter.hit && jitter.reused);
  assert.equal(jitter.speedup, 2.2);
  const regression = await measure([600, 95, 95, 95, 95]);
  assert.equal(regression.speedup, 1.9);
  const faulty = await measure([110, 110, 110, 110, 110], true);
  assert(!faulty.equal && !faulty.hit && !faulty.reused);
}

async function checkDeadline() {
  const mock = new CrunchShClient();
  mock.ensureReady = async () => {};
  mock.request = (method, args, opts) => opts.timeoutMs;
  const jobs = [{ cmd: 'echo one', timeout_ms: 70000 }, { cmd: 'echo two' }];
  assert.equal(await mock.runBatch({ jobs, timeout_ms: 3000 }), 93000);
  await assert.rejects(mock.runBatch({ jobs, batch_timeout_ms: 10000 }), /deadline/);
  await assert.rejects(mock.session({ action: 'read', peek: true }), /No output was consumed/);
  await assert.rejects(mock.session({ action: 'start', direct: true }), /direct sessions/);
  mock.hasFeature = (name) => name === 'batch_timeout';
  assert.equal(await mock.runBatch({ jobs, batch_timeout_ms: 10000 }), 30000);
}

try {
  checkRelease();
  const hello = await client.ensureReady();
  if (process.argv[2]) assert.equal(PLATFORM, process.argv[2]);
  checkShPlatform(hello, process.argv[2] || PLATFORM);
  await checkGate();
  await checkMcp();
  await checkCacheTimings();
  await checkDeadline();
  await checkSearch();
  const res = await client.run({ cmd: 'echo "日本語"', cwd: work });
  assert.equal(res.exit_code, 0);
  assert.equal(res.stdout.trim(), '日本語');
  console.log('Sh release and runtime checks passed on ' + PLATFORM);
} finally {
  closeSharedShClient();
  client.close();
  fs.rmSync(testPath(work), { recursive: true, force: true });
}
