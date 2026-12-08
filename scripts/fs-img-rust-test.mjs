#!/usr/bin/env node
// Standalone verification and benchmark suite for Phase 3 (`crunch-fs` + `crunch-img` + Phase 2 live wiring):
// 1. Live `gate.js` + `approvals.js` `evaluateGuardViaSh()` integration & `CRUNCH_SH=off` fallback.
// 2. `crunch-fs` parity (`measure`, `diskFree`, `outcome` SHA-1 snapshot/blobs, `notify` watcher) + `CRUNCH_FS=off` fallback.
// 3. `crunch-img` parity (all 9 `backdrop-checks.mjs` cases, PNG roundtrip, `importCharacter` / `importCharacterAsync`) + `CRUNCH_IMG=off` fallback.
// 4. Benchmarks (Node vs Rust) for large tree scan, `diskFree`, 500-file `outcome` snapshot hashing,
//    character import / backdrop cutout, plus final `crunch-sh.exe` release binary size.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratchParent = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH)
  ? process.env.CRUNCH_SCRATCH
  : os.tmpdir();
const base = fs.mkdtempSync(path.join(scratchParent, 'crunch-phase3-'));
const dataDir = path.join(base, '.crunch-code');
fs.mkdirSync(dataDir, { recursive: true });
process.env.CRUNCH_DATA_DIR = dataDir;

let passed = 0;
let failed = 0;
function check(cond, msg) {
  if (cond) passed++;
  else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

try {
  const { getSharedShClient, closeSharedShClient, resolveBinary } = await import('../server/sh/client.js');
  const { evaluateGuardViaSh, buildCommandDetails } = await import('../server/sh/adapter.js');
  const approvals = await import('../server/approvals.js');
  const storageMod = await import('../server/storage.js');
  const outcomeMod = await import('../server/outcome.js');
  const pngMod = await import('../server/characters/png.js');
  const pipelineMod = await import('../server/characters/pipeline.js');
  const backdropChecks = await import('./lib/backdrop-checks.mjs');

  const client = getSharedShClient();
  const requireBin = /^(1|true|yes|on)$/i.test(String(process.env.CRUNCH_SH_REQUIRE || '')) || process.argv.includes('--require-bin');
  if (!client.isAvailable()) {
    if (requireBin) {
      console.error('✗ fs-img-rust-test: crunch-sh binary required but missing');
      process.exitCode = 1;
    } else {
      console.log('::warning::skip fs-img-rust-test: no crunch-sh binary for this platform');
    }
  } else {
  const hello = await client.ensureReady();
  check(client.hasFeature('evaluate_guard'), 'crunch-sh advertises evaluate_guard');
  check(client.hasFeature('crunch_fs'), 'crunch-sh advertises crunch_fs');
  check(client.hasFeature('crunch_img'), 'crunch-sh advertises crunch_img');
  console.log(`crunch-sh features: ${(hello.features || []).join(', ')}`);

  // ── 1. Live gate.js / approvals.js `evaluateGuardViaSh()` integration ────
  console.log('\n[1] Testing live approvals.js + gate.js evaluateGuardViaSh integration...');
  const guardRepo = path.join(base, 'guard-repo');
  const guardScratch = path.join(dataDir, 'scratch', 'g1');
  fs.mkdirSync(guardRepo, { recursive: true });
  fs.mkdirSync(guardScratch, { recursive: true });
  execFileSync('git', ['init', '-q', guardRepo], { stdio: 'ignore', windowsHide: true });
  fs.mkdirSync(path.join(guardRepo, '.crunch-code'), { recursive: true });
  fs.writeFileSync(
    path.join(guardRepo, '.crunch-code', 'prohibitions.json'),
    JSON.stringify({
      version: 2,
      sources: [],
      items: [{ id: 'p-test-git', enabled: true, text: 'No git add -A', commands: ['git add -A'], paths: [], reads: false }],
    }),
  );

  const scope = 'phase3-guard-scope';
  approvals.setWorkspaceOf((sc) => (sc === scope ? guardRepo : null));
  approvals.setFenceOf((sc) => (sc === scope ? { dirs: [guardScratch], why: 'skill' } : null));

  // Pre-evaluate a fenced write outside scratch + prohibition + key hit through Rust
  const opProh = { kind: 'command', command: 'git add -A', dialect: 'posix', cwd: guardRepo };
  const prepProh = approvals.prepareGuardRequest(scope, opProh, { fenceDirs: [guardScratch] });
  const rustProh = await evaluateGuardViaSh(client, prepProh.payload);
  check(!!rustProh && rustProh.prohibitions.length > 0, 'Rust evaluate_guard catches repo prohibition');
  const detProh = await buildCommandDetails('git add -A', guardRepo, {
    parsed: rustProh.parsedJs,
    guardResult: rustProh,
    guardMeta: prepProh.meta,
    scratch: guardScratch,
  });
  check(detProh.op.parsed._source === 'crunch-guard', 'buildCommandDetails preserves Rust parsed AST');
  check(!!detProh.op._guard, 'buildCommandDetails attaches _guard for approvals.js');

  const opOutFence = { kind: 'command', command: 'echo hi > outside.txt', dialect: 'posix', cwd: guardRepo };
  const prepFence = approvals.prepareGuardRequest(scope, opOutFence, { fenceDirs: [guardScratch] });
  const rustFence = await evaluateGuardViaSh(client, prepFence.payload);
  approvals.attachGuardResult(opOutFence, rustFence, prepFence.meta);
  const fenceRef = approvals.fenceRefusal(scope, { op: opOutFence });
  check(!!fenceRef && /outside/.test(fenceRef.reason), 'approvals.fenceRefusal consumes Rust _guard.fence');

  const opInFence = { kind: 'command', command: `echo hi > "${path.join(guardScratch, 'ok.txt').replace(/\\/g, '/')}"`, dialect: 'posix', cwd: guardRepo };
  const prepInFence = approvals.prepareGuardRequest(scope, opInFence, { fenceDirs: [guardScratch] });
  const rustInFence = await evaluateGuardViaSh(client, prepInFence.payload);
  approvals.attachGuardResult(opInFence, rustInFence, prepInFence.meta);
  check(approvals.fenceRefusal(scope, { op: opInFence }) === null, 'approvals.fenceRefusal allows write inside scratch via Rust _guard');

  const opKey = { kind: 'command', command: `cat "${path.join(dataDir, 'config.json').replace(/\\/g, '/')}"`, dialect: 'posix', cwd: guardRepo };
  const prepKey = approvals.prepareGuardRequest(scope, opKey, { fenceDirs: [] });
  const rustKey = await evaluateGuardViaSh(client, prepKey.payload);
  approvals.attachGuardResult(opKey, rustKey, prepKey.meta);
  const kh = approvals.keyHit(opKey);
  check(!!kh && kh.id === 'builtin:keys', 'approvals.keyHit consumes Rust _guard.keys');

  // Verify CRUNCH_SH=off fallback
  const offEval = await evaluateGuardViaSh(client, prepProh.payload, { env: { ...process.env, CRUNCH_SH: 'off' } });
  check(offEval === null, 'evaluateGuardViaSh returns null when CRUNCH_SH=off');

  // ── 2. `crunch-fs` parity & benchmarks ───────────────────────────────────
  console.log('\n[2] Testing crunch-fs parity (storage.measure, diskFree, outcome, notify)...');
  const treeDir = path.join(base, 'big-tree');
  for (let d = 0; d < 30; d++) {
    const sub = path.join(treeDir, `dir-${d}`);
    fs.mkdirSync(sub, { recursive: true });
    for (let f = 0; f < 100; f++) {
      fs.writeFileSync(path.join(sub, `file-${f}.txt`), `payload-${d}-${f}-`.repeat(20));
    }
  }

  // Parity & bench: measure()
  process.env.CRUNCH_FS = 'off';
  const tNodeMeasure0 = performance.now();
  const nodeMeasure = await storageMod.measure(treeDir);
  const nodeMeasureMs = performance.now() - tNodeMeasure0;

  delete process.env.CRUNCH_FS;
  const tRustMeasure0 = performance.now();
  const rustMeasure = await storageMod.measure(treeDir);
  const rustMeasureMs = performance.now() - tRustMeasure0;

  check(
    nodeMeasure.files === 3000 && rustMeasure.files === nodeMeasure.files && rustMeasure.bytes === nodeMeasure.bytes && rustMeasure.cut === nodeMeasure.cut,
    `measure() parity on 3000-file tree (node=${JSON.stringify(nodeMeasure)}, rust=${JSON.stringify(rustMeasure)})`,
  );

  // Parity & bench: diskFree()
  process.env.CRUNCH_FS = 'off';
  const tNodeDisk0 = performance.now();
  const nodeDisk = await storageMod.diskFree(base);
  const nodeDiskMs = performance.now() - tNodeDisk0;

  delete process.env.CRUNCH_FS;
  const tRustDisk0 = performance.now();
  const rustDisk = await storageMod.diskFree(base);
  const rustDiskMs = performance.now() - tRustDisk0;

  check(
    !!nodeDisk && !!rustDisk && nodeDisk.drive === rustDisk.drive && nodeDisk.total === rustDisk.total && Math.abs(nodeDisk.free - rustDisk.free) < 512 * 1024 * 1024,
    `diskFree() parity (node=${JSON.stringify(nodeDisk)}, rust=${JSON.stringify(rustDisk)})`,
  );

  // Parity & bench: outcome.snapshot() hashing 500 dirty files
  const outRepo = path.join(base, 'outcome-repo');
  fs.mkdirSync(outRepo, { recursive: true });
  execFileSync('git', ['init', '-q', outRepo], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', outRepo, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', outRepo, 'config', 'user.name', 'Test'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(outRepo, 'init.txt'), 'init\n');
  execFileSync('git', ['-C', outRepo, 'add', 'init.txt'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', outRepo, 'commit', '-q', '-m', 'init'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 500; i++) {
    fs.writeFileSync(path.join(outRepo, `dirty-${i}.txt`), `line-${i}\n`.repeat(200));
  }

  const pl = await outcomeMod.placeOf(outRepo);
  check(pl.kind === 'git', 'outcome placeOf detects git repo');

  pl.cache.clear();
  process.env.CRUNCH_FS = 'off';
  const tNodeSnap0 = performance.now();
  const nodeSnap = await outcomeMod.snapshot(pl, { store: true });
  const nodeSnapMs = performance.now() - tNodeSnap0;

  pl.cache.clear();
  delete process.env.CRUNCH_FS;
  const tRustSnap0 = performance.now();
  const rustSnap = await outcomeMod.snapshot(pl, { store: true });
  const rustSnapMs = performance.now() - tRustSnap0;

  let hashMismatches = 0;
  for (const [rel, st] of nodeSnap.files) {
    const rs = rustSnap.files.get(rel);
    if (!rs || rs.hash !== st.hash || rs.size !== st.size) hashMismatches++;
  }
  check(
    nodeSnap.files.size === 500 && rustSnap.files.size === 500 && hashMismatches === 0,
    `outcome.snapshot() SHA-1 parity across 500 files (mismatches=${hashMismatches})`,
  );

  // Also test pure hash time: Node lstat+read+sha1 vs Rust fsHashFiles RPC (excluding git status subprocess)
  const relList = [...nodeSnap.status.keys()];
  const crypto = await import('node:crypto');
  const tNodeHashOnly0 = performance.now();
  for (let i = 0; i < relList.length; i += 32) {
    await Promise.all(
      relList.slice(i, i + 32).map(async (rel) => {
        const abs = path.join(pl.top, rel);
        await fs.promises.lstat(abs);
        const buf = await fs.promises.readFile(abs);
        crypto.createHash('sha1').update(buf).digest('hex');
      }),
    );
  }
  const nodeHashOnlyMs = performance.now() - tNodeHashOnly0;

  const tRustHashOnly0 = performance.now();
  const hashOnlyRes = await client.fsHashFiles({ top: pl.top, rels: relList, store: false, big_bytes: outcomeMod.OUTCOME_LIMITS.bigBytes });
  const rustHashOnlyMs = performance.now() - tRustHashOnly0;
  check(hashOnlyRes.files.length === 500 && hashOnlyRes.hashed === 500, 'fsHashFiles RPC hashes all 500 files');

  // Test crunch-fs notify watcher via resident crunch-sh
  const watchDir = path.join(base, 'watch-test');
  fs.mkdirSync(watchDir, { recursive: true });
  const ws = await client.fsWatchStart(watchDir);
  check(typeof ws.watch_id === 'number', `fsWatchStart returned watch_id=${ws.watch_id}`);
  const tWatchStart = Date.now() - 500;
  fs.writeFileSync(path.join(watchDir, 'touched.txt'), 'hello');
  let watchSeen = false;
  for (let i = 0; i < 30; i++) {
    const polled = await client.fsWatchPoll(ws.watch_id, tWatchStart);
    if (polled.events && polled.events.some((e) => e.rel === 'touched.txt')) {
      watchSeen = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  check(watchSeen, 'crunch-fs notify watcher observes touched.txt via NDJSON RPC');
  const wstop = await client.fsWatchStop(ws.watch_id);
  check(wstop.stopped === true, 'fsWatchStop stops watcher cleanly');

  // ── 3. `crunch-img` parity & benchmarks ──────────────────────────────────
  console.log('\n[3] Testing crunch-img parity (backdrop-checks, PNG codec, importCharacter)...');

  // Run existing backdropUnitChecks (with Rust enabled AND with CRUNCH_IMG=off)
  await backdropChecks.backdropUnitChecks({ check });
  process.env.CRUNCH_IMG = 'off';
  await backdropChecks.backdropUnitChecks({ check });
  delete process.env.CRUNCH_IMG;

  // Exact pixel-for-pixel parity on ALL 9 backdropCases() between JS maskOf and Rust maskOfViaRust!
  let backdropPixelDiffs = 0;
  for (const c of backdropChecks.backdropCases()) {
    process.env.CRUNCH_IMG = 'off';
    const jsMask = pipelineMod.maskOf(c.img);
    delete process.env.CRUNCH_IMG;
    const rustMask = pipelineMod.maskOfViaRust(c.img);
    check(!!rustMask && rustMask.length === jsMask.length, `maskOfViaRust returns mask for "${c.name}"`);
    let diff = 0;
    if (rustMask) {
      for (let i = 0; i < jsMask.length; i++) if (jsMask[i] !== rustMask[i]) diff++;
    }
    backdropPixelDiffs += diff;
    check(diff === 0, `100% pixel parity on backdrop case "${c.name}" (diffs=${diff})`);
  }
  check(backdropPixelDiffs === 0, `total backdrop pixel diffs across all 9 cases = ${backdropPixelDiffs}`);

  // Synthetic realistic character folder (1024x1024 cutin + 960x640 arena 3x2 + 960x960 portrait 3x3)
  function makeSyntheticChar(dir) {
    fs.mkdirSync(path.join(dir, 'raw'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'character.json'), JSON.stringify({ name: 'BenchChar', romaji: 'benchchar' }));

    // 1024x1024 cutin-go on flat magenta with 8px pixel-art blocks
    const cw = 1024, ch = 1024;
    const cutin = pngMod.blank(cw, ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const o = (y * cw + x) * 4;
        const dx = x - cw / 2, dy = y - ch / 2;
        const r = Math.hypot(dx, dy);
        if (r < 340) {
          const bx = (x / 8) | 0, by = (y / 8) | 0;
          if (r > 320) { cutin.data[o] = 20; cutin.data[o + 1] = 24; cutin.data[o + 2] = 60; }
          else if ((bx + by) % 3 === 0) { cutin.data[o] = 70; cutin.data[o + 1] = 110; cutin.data[o + 2] = 210; }
          else { cutin.data[o] = 236; cutin.data[o + 1] = 196; cutin.data[o + 2] = 170; }
        } else {
          cutin.data[o] = 252; cutin.data[o + 1] = 4; cutin.data[o + 2] = 248;
        }
        cutin.data[o + 3] = 255;
      }
    }
    fs.writeFileSync(path.join(dir, 'raw', 'cutin-go.png'), pngMod.encodePNGViaRust(cutin) || pngMod.encodePNG(cutin));

    // 960x640 arena-idle (3x2 grid, 4 frames)
    const aw = 960, ah = 640;
    const arena = pngMod.blank(aw, ah);
    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        const o = (y * aw + x) * 4;
        const col = Math.min(2, (x / 320) | 0);
        const row = Math.min(1, (y / 320) | 0);
        const frameIdx = row * 3 + col;
        const lx = x - col * 320 - 160;
        const ly = y - row * 320 - 160;
        if (frameIdx < 4 && Math.hypot(lx, ly) < 95) {
          arena.data[o] = 60 + frameIdx * 20; arena.data[o + 1] = 120; arena.data[o + 2] = 200;
        } else {
          arena.data[o] = 4; arena.data[o + 1] = 250; arena.data[o + 2] = 8;
        }
        arena.data[o + 3] = 255;
      }
    }
    fs.writeFileSync(path.join(dir, 'raw', 'arena-idle.png'), pngMod.encodePNGViaRust(arena) || pngMod.encodePNG(arena));

    // 960x960 portrait (3x3 grid, 9 faces)
    const pw = 960, ph = 960;
    const port = pngMod.blank(pw, ph);
    for (let y = 0; y < ph; y++) {
      for (let x = 0; x < pw; x++) {
        const o = (y * pw + x) * 4;
        const col = Math.min(2, (x / 320) | 0);
        const row = Math.min(2, (y / 320) | 0);
        const lx = x - col * 320 - 160;
        const ly = y - row * 320 - 160;
        if (Math.hypot(lx, ly) < 100) {
          port.data[o] = 230; port.data[o + 1] = 180 + col * 10; port.data[o + 2] = 150 + row * 10;
        } else {
          port.data[o] = 250; port.data[o + 1] = 250; port.data[o + 2] = 250;
        }
        port.data[o + 3] = 255;
      }
    }
    fs.writeFileSync(path.join(dir, 'raw', 'portrait.png'), pngMod.encodePNGViaRust(port) || pngMod.encodePNG(port));
  }

  const charNodeDir = path.join(base, 'char-node');
  const charRustDir = path.join(base, 'char-rust');
  const charNodeOut = path.join(base, 'out-node');
  const charRustOut = path.join(base, 'out-rust');
  makeSyntheticChar(charNodeDir);
  makeSyntheticChar(charRustDir);

  process.env.CRUNCH_IMG = 'off';
  const tNodeImport0 = performance.now();
  const nodeImport = pipelineMod.importCharacter({ dir: charNodeDir, outDir: charNodeOut, id: 'benchchar' });
  const nodeImportMs = performance.now() - tNodeImport0;

  delete process.env.CRUNCH_IMG;
  const tRustImportAsync0 = performance.now();
  const rustImportAsync = await pipelineMod.importCharacterAsync({ dir: charRustDir, outDir: charRustOut, id: 'benchchar' });
  const rustImportAsyncMs = performance.now() - tRustImportAsync0;

  const charRustSyncOut = path.join(base, 'out-rust-sync');
  const tRustImportSync0 = performance.now();
  const rustImportSync = pipelineMod.importCharacter({ dir: charRustDir, outDir: charRustSyncOut, id: 'benchchar' });
  const rustImportSyncMs = performance.now() - tRustImportSync0;

  const deepEq = (a, b) => {
    try {
      assert.deepStrictEqual(a, b);
      return true;
    } catch {
      return false;
    }
  };
  check(
    deepEq(nodeImport.manifest, rustImportAsync.manifest),
    `importCharacterAsync manifest 100% matches Node\n  node=${JSON.stringify(nodeImport.manifest)}\n  rust=${JSON.stringify(rustImportAsync.manifest)}`,
  );
  check(
    deepEq(nodeImport.manifest, rustImportSync.manifest),
    'importCharacter (sync CLI) manifest 100% matches Node',
  );
  for (const name of ['cutin-go.png', 'arena.png', 'portrait.png']) {
    process.env.CRUNCH_IMG = 'off';
    const nIm = pngMod.decodePNG(fs.readFileSync(path.join(charNodeOut, name)));
    const rIm = pngMod.decodePNG(fs.readFileSync(path.join(charRustOut, name)));
    delete process.env.CRUNCH_IMG;
    check(nIm.width === rIm.width && nIm.height === rIm.height, `${name} dimensions match (${nIm.width}x${nIm.height})`);
    let exactPx = 0;
    let alphaExact = 0;
    const totalPx = nIm.width * nIm.height;
    for (let i = 0; i < totalPx * 4; i += 4) {
      if (nIm.data[i + 3] === rIm.data[i + 3]) alphaExact++;
      if (Math.abs(nIm.data[i] - rIm.data[i]) <= 2 && Math.abs(nIm.data[i + 1] - rIm.data[i + 1]) <= 2 && Math.abs(nIm.data[i + 2] - rIm.data[i + 2]) <= 2 && nIm.data[i + 3] === rIm.data[i + 3]) {
        exactPx++;
      }
    }
    const sim = exactPx / totalPx;
    const alphaSim = alphaExact / totalPx;
    check(alphaSim >= 0.995 && sim >= 0.98, `${name} pixel parity >= 98% & alpha >= 99.5% (rgb=${(sim * 100).toFixed(2)}%, alpha=${(alphaSim * 100).toFixed(2)}%)`);
  }

  // Cutout file RPC benchmark (1024x1024 PNG decode + maskOf + backdropIssues)
  const cutinPath = path.join(charRustDir, 'raw', 'cutin-go.png');
  process.env.CRUNCH_IMG = 'off';
  const tNodeCutout0 = performance.now();
  const nDec = pngMod.decodePNG(fs.readFileSync(cutinPath));
  const nMask = pipelineMod.maskOf(nDec);
  const nIssues = pipelineMod.backdropIssues(nDec, nMask);
  const nodeCutoutMs = performance.now() - tNodeCutout0;
  delete process.env.CRUNCH_IMG;

  const tRustCutout0 = performance.now();
  const rCutout = await client.imgCutoutFile({ path: cutinPath, cols: 1, rows: 1 });
  const rustCutoutMs = performance.now() - tRustCutout0;
  check(rCutout.width === 1024 && rCutout.height === 1024 && rCutout.issues.length === nIssues.length, 'imgCutoutFile matches JS cutout on 1024x1024 PNG');

  // Binary size
  const binPath = resolveBinary();
  const binSizeBytes = binPath && fs.existsSync(binPath) ? fs.statSync(binPath).size : 0;

  console.log('\n── BENCHMARKS (Node vs Rust) ────────────────────────────────────────');
  console.log(`  1. storage.measure (3,000 files):       Node ${nodeMeasureMs.toFixed(1)} ms  vs  Rust ${rustMeasureMs.toFixed(1)} ms  (${(nodeMeasureMs / Math.max(0.01, rustMeasureMs)).toFixed(1)}x)`);
  console.log(`  2. storage.diskFree (Win32 API vs PS):  Node ${nodeDiskMs.toFixed(1)} ms  vs  Rust ${rustDiskMs.toFixed(2)} ms  (${(nodeDiskMs / Math.max(0.01, rustDiskMs)).toFixed(0)}x)`);
  console.log(`  3. outcome.snapshot (500 dirty files):  Node ${nodeSnapMs.toFixed(1)} ms  vs  Rust ${rustSnapMs.toFixed(1)} ms  (${(nodeSnapMs / Math.max(0.01, rustSnapMs)).toFixed(1)}x)`);
  console.log(`     └ pure SHA-1 hashing (500 files):    Node ${nodeHashOnlyMs.toFixed(1)} ms  vs  Rust ${rustHashOnlyMs.toFixed(1)} ms  (${(nodeHashOnlyMs / Math.max(0.01, rustHashOnlyMs)).toFixed(1)}x)`);
  console.log(`  4. cutout 1024x1024 PNG (decode+mask):  Node ${nodeCutoutMs.toFixed(1)} ms  vs  Rust ${rustCutoutMs.toFixed(1)} ms  (${(nodeCutoutMs / Math.max(0.01, rustCutoutMs)).toFixed(1)}x)`);
  console.log(`  5. importCharacter (3 MP sheets):       Node ${nodeImportMs.toFixed(1)} ms  vs  Rust async ${rustImportAsyncMs.toFixed(1)} ms (${(nodeImportMs / Math.max(0.01, rustImportAsyncMs)).toFixed(1)}x) / sync ${rustImportSyncMs.toFixed(1)} ms (${(nodeImportMs / Math.max(0.01, rustImportSyncMs)).toFixed(1)}x)`);
  console.log(`  6. crunch-sh.exe release binary size:   ${(binSizeBytes / 1024 / 1024).toFixed(2)} MB (${binSizeBytes} bytes)`);

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
  closeSharedShClient();
  }
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
