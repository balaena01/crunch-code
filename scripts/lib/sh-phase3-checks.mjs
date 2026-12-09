// Phase 3 checks: DAG run_batch + DAG prohibition blocking, new built-ins (sed/jq/awk/outline/smart_digest),
// 64 MB RAM cache warm/cold speedup, and 3-OS release SHA-256 + sourceHash verification (local HTTP mock only).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ShHost,
  CrunchShClient,
  SH_MCP_TOOLS,
  resolveShBinary,
  shBinaryStatus,
  sourceHash,
  readRelease,
  verifyFetched,
  fetchShBinary,
  sha256,
  PLATFORM,
  LOCAL_BIN,
  buildPolicy,
} from '../../server/sh/index.js';
import { requestApproval, answerApproval, setWorkspaceOf, forgetScope } from '../../server/approvals.js';
import { releaseFetchChecks } from './release-fetch-checks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function hasForbiddenKeys(obj, found = []) {
  if (!obj || typeof obj !== 'object') return found;
  if (Array.isArray(obj)) {
    for (const x of obj) hasForbiddenKeys(x, found);
    return found;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'anyOf' || k === 'oneOf' || k === '$ref') found.push(k);
    hasForbiddenKeys(v, found);
  }
  return found;
}

function postJson(url, body, token) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = JSON.stringify(body);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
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
      },
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

export async function shPhase3Checks({ check }) {
  const scratchBase = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH)
    ? process.env.CRUNCH_SCRATCH
    : os.tmpdir();
  const base = fs.mkdtempSync(path.join(scratchBase, 'crunch-sh-3-'));
  const wsDir = path.join(base, 'repo');
  const scratchDir = path.join(base, 'scratch');
  const mockDataDir = path.join(base, 'dist-data');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(scratchDir, { recursive: true });
  fs.mkdirSync(mockDataDir, { recursive: true });

  // Build temp repo with prohibitions + sample files
  execFileSync('git', ['init', '-q', wsDir], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', wsDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', wsDir, 'config', 'user.name', 'Test'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(wsDir, 'nums.txt'), 'a 10\nb 20\nc 30\n');
  fs.writeFileSync(path.join(wsDir, 'meta.json'), '{"name":"crunch-sh","items":[{"v":1},{"v":2}]}\n');
  fs.writeFileSync(path.join(wsDir, 'code.js'), 'export function alpha() {}\nexport class Beta {}\n');
  fs.mkdirSync(path.join(wsDir, '.crunch-code'), { recursive: true });
  fs.writeFileSync(
    path.join(wsDir, '.crunch-code', 'prohibitions.json'),
    JSON.stringify({
      version: 2,
      sources: [],
      items: [
        { id: 'p-commit', text: 'Do not commit.', enabled: true, commands: ['git commit'], paths: [], reads: false, by: 'user', updatedAt: Date.now() },
      ],
    }, null, 2),
  );

  // ── 1. Schema invariant (0 anyOf/oneOf/$ref after DAG extension) ──
  const badKeys = hasForbiddenKeys(SH_MCP_TOOLS);
  check(SH_MCP_TOOLS.length === 3 && badKeys.length === 0, `Phase 3 MCP schema still has 3 tools and 0 anyOf/oneOf/$ref (found: ${badKeys.join(',')})`);

  // ── 2. MCP DAG execution + DAG prohibition blocking + new built-ins ──
  const client = new CrunchShClient();
  const host = new ShHost({ client });
  const mcpServer = http.createServer((req, res) => host.route(req, res));
  await new Promise((r) => mcpServer.listen(0, '127.0.0.1', r));
  const mcpUrl = `http://127.0.0.1:${mcpServer.address().port}/api/sh/mcp`;
  const scope = 'p3-scope';
  setWorkspaceOf((sc) => (sc === scope ? wsDir : null));
  let autoAnswer = 'deny';
  const emit = (ev) => {
    if (ev.type === 'approval.request' && autoAnswer) {
      setImmediate(() => answerApproval(ev.id, autoAnswer));
    }
  };
  const approve = (opts) => requestApproval({ ...opts, scope, mode: 'full' });
  const lease = host.issue('p3-owner', {
    scope,
    turnId: 'p3-turn',
    workspace: wsDir,
    scratch: scratchDir,
    roots: [scratchDir],
    approve,
    emit,
    outcome: null,
    signal: null,
  });

  try {
    // DAG execution via MCP: id, after, after_any, $OUT_<id>, $FILE_<id>
    const dagRes = await postJson(
      mcpUrl,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'run_batch',
          arguments: {
            jobs: [
              { id: 'step1', cmd: 'jq -r ".name" meta.json' },
              { id: 'step2', after: ['step1'], cmd: 'echo GOT=$OUT_step1' },
              { id: 'step3', after: ['step1'], cmd: 'cat "$FILE_step1"' },
              { id: 'bad', cmd: 'exit 3' },
              { id: 'after_bad', after: ['bad'], cmd: 'echo skipped' },
              { id: 'always_after', after_any: ['bad'], cmd: 'echo cleanup-ok' },
            ],
          },
        },
      },
      lease.token,
    );
    const dagTxt = dagRes.json?.result?.content?.[0]?.text || '';
    check(
      dagRes.status === 200 &&
        /GOT=crunch-sh/.test(dagTxt) &&
        /cleanup-ok/.test(dagTxt) &&
        /skipped: upstream job 'bad' failed/.test(dagTxt),
      `MCP DAG run_batch passes $OUT_/$FILE_, skips failed after, and runs after_any`,
    );

    // DAG prohibition check: prohibited downstream job blocks ENTIRE DAG before step1 runs!
    const marker = path.join(scratchDir, 'dag-should-not-run.txt');
    const dagBlocked = await postJson(
      mcpUrl,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'run_batch',
          arguments: {
            jobs: [
              { id: 'prep', cmd: `echo ran > "${marker.replace(/\\/g, '/')}"` },
              { id: 'commit', after: ['prep'], cmd: 'git commit -m blocked' },
            ],
          },
        },
      },
      lease.token,
    );
    check(
      dagBlocked.json?.result?.isError === true && !fs.existsSync(marker),
      'prohibition on downstream DAG node blocks entire run_batch before upstream node executes',
    );

    // New built-ins via MCP run: sed, jq, awk, outline, smart_digest
    const extRes = await postJson(
      mcpUrl,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'run',
          arguments: {
            cmd: 'sed -n "2p" nums.txt && awk "{ s += \\$2 } END { print s }" nums.txt && outline code.js && smart_digest meta.json',
          },
        },
      },
      lease.token,
    );
    const extTxt = extRes.json?.result?.content?.[0]?.text || '';
    check(
      !extRes.json?.result?.isError &&
        /b 20/.test(extTxt) &&
        /60/.test(extTxt) &&
        /export function alpha/.test(extTxt) &&
        /\[digest:json/.test(extTxt),
      'MCP run executes sed, awk, outline, and smart_digest built-ins',
    );

    // ── 3. Warm vs Cold 64 MB RAM cache benchmark on repo's server/ + web/ ──
    const benchClient = new CrunchShClient();
    try {
      const benchPolicy = { workspace: ROOT, extra_roots: [], off_limits: [], off_limits_except: [], key_files: [], write_fence: null, allow_keys: false };
      const tColdRg0 = performance.now();
      const rColdRg = await benchClient.run({ cmd: 'rg requestApproval server web', cwd: ROOT, policy: benchPolicy });
      const coldRgMs = performance.now() - tColdRg0;

      // Average 5 warm runs
      const tWarmRg0 = performance.now();
      for (let i = 0; i < 5; i++) {
        await benchClient.run({ cmd: 'rg requestApproval server web', cwd: ROOT, policy: benchPolicy });
      }
      const warmRgMs = (performance.now() - tWarmRg0) / 5;

      const tColdFd0 = performance.now();
      await benchClient.run({ cmd: 'fd "\\.js$" server web', cwd: ROOT, policy: benchPolicy });
      const coldFdMs = performance.now() - tColdFd0;

      const tWarmFd0 = performance.now();
      for (let i = 0; i < 5; i++) {
        await benchClient.run({ cmd: 'fd "\\.js$" server web', cwd: ROOT, policy: benchPolicy });
      }
      const warmFdMs = (performance.now() - tWarmFd0) / 5;

      const cStats = await benchClient.cacheStats();
      const rgSpeedup = coldRgMs / Math.max(0.05, warmRgMs);
      check(
        rColdRg.exit_code === 0 && cStats.file_hits > 0 && cStats.tree_hits > 0 && rgSpeedup >= 2.0,
        `warm cache speedup >= 2x (rg cold=${coldRgMs.toFixed(1)}ms -> warm=${warmRgMs.toFixed(1)}ms [${rgSpeedup.toFixed(1)}x]; fd cold=${coldFdMs.toFixed(1)}ms -> warm=${warmFdMs.toFixed(1)}ms; file_hits=${cStats.file_hits}, tree_hits=${cStats.tree_hits})`,
      );
    } finally {
      benchClient.close();
    }
  } finally {
    lease.revoke();
    forgetScope(scope);
    mcpServer.close();
    host.stop();
  }

  // ── 3b. READ mode through the MCP: a command that only reads inside the work folder runs; a write, a place outside
  // and a batch with one write are refused before anything runs; and the binary itself gets an empty write fence, so a
  // write that got past the approval still writes nothing (server/approvals.js readsInsideOnly, server/sh/gate.js) ──
  {
    const readClient = new CrunchShClient();
    const readHost = new ShHost({ client: readClient });
    const readServer = http.createServer((req, res) => readHost.route(req, res));
    await new Promise((r) => readServer.listen(0, '127.0.0.1', r));
    const readUrl = `http://127.0.0.1:${readServer.address().port}/api/sh/mcp`;
    const readScope = 'p3-read-scope';
    setWorkspaceOf((sc) => (sc === readScope ? wsDir : null));
    const autos = [];
    const readApprove = (opts) => requestApproval({ ...opts, scope: readScope, mode: 'read' });
    readApprove.mode = () => 'read';
    const readLease = readHost.issue('p3-read-owner', { scope: readScope, turnId: 'p3-read-turn', workspace: wsDir, scratch: scratchDir, roots: [scratchDir], approve: readApprove, emit: (ev) => ev.type === 'approval.auto' && autos.push(ev), outcome: null, signal: null });
    const call = async (name, args, id) => {
      const r = await postJson(readUrl, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, readLease.token);
      return { isError: r.json?.result?.isError === true, text: r.json?.result?.content?.[0]?.text || '' };
    };
    try {
      const cat = await call('run', { cmd: 'cat nums.txt' }, 41);
      const rg = await call('run', { cmd: 'rg -n alpha .' }, 42);
      check(!cat.isError && /a 10/.test(cat.text) && !rg.isError && /alpha/.test(rg.text) && autos.some((e) => e.reason === 'mode:read:read' && e.decision === 'allow'), `READ: a command that only reads inside the work folder runs through crunch-sh (cat, rg) (${cat.text.slice(0, 40)} / ${rg.text.slice(0, 40)})`);
      const made = path.join(wsDir, 'made-in-read.txt');
      const write = await call('run', { cmd: 'echo hi > made-in-read.txt' }, 43);
      const out = await call('run', { cmd: 'ls ..' }, 44);
      const batchMark = path.join(wsDir, 'batch-in-read.txt');
      const batch = await call('run_batch', { jobs: [{ cmd: 'cat nums.txt' }, { cmd: 'touch batch-in-read.txt' }] }, 45);
      check(write.isError && !fs.existsSync(made) && out.isError && batch.isError && !fs.existsSync(batchMark), `READ: a write, a place outside the work folder, and a batch with one write are refused before anything runs (${write.text.slice(0, 60)} | ${out.text.slice(0, 60)})`);
      check(/refused this command: the session is in READ mode/.test(write.text) && /READ mode/.test(batch.text) && !/The user denied/.test(write.text), `READ: the AI hears that READ mode refused it (not the user) and what does run (${write.text.slice(0, 90)})`);
      // the binary's own wall: an empty write fence (buildPolicy readOnly) refuses a write even with no approval asked
      const fenced = path.join(wsDir, 'fenced.txt');
      const direct = await readClient.run({ cmd: 'echo hi > fenced.txt', cwd: wsDir, policy: buildPolicy({ workspace: wsDir, scratch: scratchDir, readOnly: true }) });
      const directText = `${direct.text || ''}${direct.stdout || ''}${direct.stderr || ''}`;
      const ro = buildPolicy({ workspace: wsDir, readOnly: true, allowKeys: true, writeFence: [wsDir] });
      check(!fs.existsSync(fenced) && /write_fence/.test(directText) && Array.isArray(ro.write_fence) && ro.write_fence.length === 0 && ro.allow_keys === false, `READ: crunch-sh gets an empty write fence and no key access, so a write is refused by the binary too (${directText.replace(/\s+/g, ' ').slice(0, 100)})`);
    } finally {
      readLease.revoke();
      forgetScope(readScope);
      readServer.close();
      readHost.stop();
    }
  }

  // ── 4. 3-OS release verification & SHA-256 / sourceHash checks (local HTTP mock, zero external network) ──
  const srcHash = sourceHash();
  check(/^[0-9a-f]{64}$/.test(srcHash) && srcHash === sourceHash(), `sourceHash() is deterministic 64-hex SHA-256 (${srcHash.slice(0, 12)})`);

  const curRel = readRelease();
  check(curRel && curRel.repo === 'balaena01/crunch-code', `shell/release.json targets same repo balaena01/crunch-code (tag=${curRel && curRel.tag})`);

  // Unpinned release safely falls back when local build is absent
  const unpinnedSel = resolveShBinary({ env: {}, localBin: path.join(base, 'no-local-bin'), release: curRel, dataDir: mockDataDir });
  check(unpinnedSel.path === null && unpinnedSel.source === 'missing', 'unpinned shell/release.json safely falls back when local binary is absent');

  // Explicit CRUNCH_SH=<path> contract (Tauri sidecar / custom binary)
  const sidecarSel = resolveShBinary({ env: { CRUNCH_SH: LOCAL_BIN }, localBin: path.join(base, 'no-local-bin'), release: curRel, dataDir: mockDataDir });
  check(sidecarSel.path === path.resolve(LOCAL_BIN) && sidecarSel.source === 'env', 'CRUNCH_SH=<path> resolves with source=env (Tauri sidecar contract)');

  // Local HTTP mock serving valid & tampered release assets
  const fakePayload = Buffer.from('FAKE-CRUNCH-SH-BINARY-BYTES-v0.1.0\n');
  const goodSha = sha256(fakePayload);
  const binAssetName = `crunch-sh-${PLATFORM}${PLATFORM.startsWith('win32-') ? '.exe' : ''}`;
  let serveTampered = false;
  const distServer = http.createServer((req, res) => {
    if (req.url && req.url.endsWith(`/${binAssetName}`)) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(serveTampered ? Buffer.from('TAMPERED-BYTES') : fakePayload);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => distServer.listen(0, '127.0.0.1', r));
  const distBaseUrl = `http://127.0.0.1:${distServer.address().port}`;

  try {
    const pinnedRelease = {
      repo: 'balaena01/crunch-code',
      tag: 'sh-v0.1.0-test',
      source: srcHash,
      files: { [PLATFORM]: { name: binAssetName, sha256: goodSha } },
    };

    // 4a. Tampered download is rejected by SHA-256 check
    serveTampered = true;
    const badFetch = await fetchShBinary({ release: pinnedRelease, dataDir: mockDataDir, baseUrl: distBaseUrl });
    check(!badFetch.path && /SHA-256 mismatch/.test(badFetch.why), `tampered release download rejected (${badFetch.why})`);

    // 4b. Valid download succeeds, writes to DATA_DIR/sh/<tag>/<platform>/, and resolves as source='release'
    serveTampered = false;
    const goodFetch = await fetchShBinary({ release: pinnedRelease, dataDir: mockDataDir, baseUrl: distBaseUrl });
    check(!!goodFetch.path && fs.existsSync(goodFetch.path), `valid release binary fetched and verified (${goodFetch.path && path.basename(goodFetch.path)})`);

    const relSel = resolveShBinary({ env: {}, localBin: path.join(base, 'no-local-bin'), release: pinnedRelease, dataDir: mockDataDir });
    check(relSel.path === goodFetch.path && relSel.source === 'release' && relSel.tag === 'sh-v0.1.0-test', 'verified downloaded binary resolves as source=release');

    // 4c. Source hash mismatch rejects cached release binary and falls back cleanly
    const oldSourceRel = { ...pinnedRelease, source: '0'.repeat(64) };
    const staleSel = resolveShBinary({ env: {}, localBin: path.join(base, 'no-local-bin'), release: oldSourceRel, dataDir: mockDataDir });
    check(staleSel.path === null && staleSel.source === 'missing', 'sourceHash mismatch rejects outdated release binary and falls back safely');

    // 4d. On-disk tampering of already-downloaded binary is rejected
    fs.writeFileSync(goodFetch.path, 'MODIFIED-ON-DISK');
    const tamperedCheck = verifyFetched({ release: pinnedRelease, dataDir: mockDataDir });
    check(!tamperedCheck.path && /mismatch/.test(tamperedCheck.why), `on-disk tampered binary rejected (${tamperedCheck.why})`);

    // 4f. Download order: Node HTTPS, then curl, then gh with github.com named (stand-ins, no network)
    await releaseFetchChecks({
      check,
      label: 'crunch-sh',
      fetchOne: ({ tag, download, baseUrl }) => fetchShBinary({ release: { ...pinnedRelease, tag }, dataDir: mockDataDir, download, baseUrl: baseUrl || null }),
      bytes: fakePayload,
      repo: pinnedRelease.repo,
      name: binAssetName,
      sha: goodSha,
      envName: 'CRUNCH_SH',
      tmpRoot: base,
    });

    // 4e. Public OPTIONS status hides raw local paths
    const pubStatus = shBinaryStatus();
    check(pubStatus.available === true && pubStatus.source === 'local' && !('path' in pubStatus), `shBinaryStatus() exposes source=local without leaking filesystem paths`);
  } finally {
    distServer.close();
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}
