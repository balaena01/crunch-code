// Manage prebuilt crunch-sh release binaries pinned in shell/release.json.
// Published to the same repository (balaena01/crunch-code) under `sh-v*` tags (--latest=false).
//
//   node scripts/sh-release.mjs status      show current source hash and pinned release
//   node scripts/sh-release.mjs fetch       download and verify this platform's binary into DATA_DIR/sh/
//   node scripts/sh-release.mjs pin <tag>   download SHA256SUMS + SOURCE from a `sh-v*` release and write shell/release.json
//   node scripts/sh-release.mjs verify      verify pinned release matches source (byte-identical local build, or fetched asset SHA-256 + hello parity)
//   node scripts/sh-release.mjs check-dist  validate all release artifacts before publication
//   node scripts/sh-release.mjs place       ensure a verified binary is placed at shell/target/release/ for tests
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ROOT,
  PLATFORM,
  LOCAL_BIN,
  RELEASE_FILE,
  DEFAULT_RELEASE_REPO,
  sha256,
  sourceHash,
  checkShAssets,
  readRelease,
  fetchShBinary,
  resolveShBinary,
} from '../server/sh/release.js';

const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'check-dist') {
  const dir = path.join(ROOT, 'dist');
  const source = fs.readFileSync(path.join(dir, 'SOURCE'), 'utf8').trim();
  const files = checkShAssets(source, fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8'));
  for (const asset of Object.values(files)) {
    if (sha256(fs.readFileSync(path.join(dir, asset.name))) !== asset.sha256) {
      throw new Error(`Invalid SHA-256 for ${asset.name}`);
    }
  }
  console.log(`Verified ${Object.keys(files).length} crunch-sh assets and SOURCE`);
} else if (cmd === 'status') {
  const r = readRelease();
  const src = sourceHash();
  const sel = resolveShBinary({ release: r });
  console.log(`crunch-sh source ${src.slice(0, 12)}; selected=${sel.source}${sel.tag ? ` (${sel.tag})` : ''}`);
  if (r && r.tag) {
    console.log(`pinned ${r.repo} ${r.tag} (${String(r.source || '').slice(0, 12)}, ${r.source === src ? 'matches' : 'older source'})`);
    console.log(`source ${r.source === src ? 'matches' : 'mismatch'}, ${PLATFORM} ${r.files?.[PLATFORM] ? 'listed' : 'missing'}`);
    for (const [p, f] of Object.entries(r.files || {})) {
      console.log(`  ${p} ${f.name} ${String(f.sha256 || '').slice(0, 12)}`);
    }
  } else {
    console.log('pinned: none (unpinned; uses local build or falls back to legacy shell)');
  }
} else if (cmd === 'fetch') {
  const r = await fetchShBinary({ log: (m) => console.log(m) });
  console.log(r.path ? `ok   crunch-sh at ${r.path}` : `✗ ${r.why}`);
  process.exit(r.path ? 0 : 1);
} else if (cmd === 'pin' && args.length === 1) {
  const tag = args[0];
  if (!/^sh-v\d/.test(tag)) {
    console.error(`✗ tag must start with sh-v (got ${tag})`);
    process.exit(2);
  }
  const repo = readRelease()?.repo || DEFAULT_RELEASE_REPO;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-sh-pin-'));
  try {
    execFileSync('gh', ['release', 'download', tag, '--repo', repo, '--pattern', 'SHA256SUMS', '--pattern', 'SOURCE', '--dir', dir], { cwd: ROOT, stdio: 'inherit' });
    const source = fs.readFileSync(path.join(dir, 'SOURCE'), 'utf8').trim();
    const files = checkShAssets(source, fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8'));
    fs.writeFileSync(RELEASE_FILE, `${JSON.stringify({ repo, tag, source, files }, null, 2)}\n`);
    console.log(`pinned ${tag} (${repo}): ${Object.keys(files).join(', ')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
} else if (cmd === 'verify') {
  const r = readRelease();
  const cur = sourceHash();
  if (!r || !r.tag || r.source !== cur) {
    if (args.includes('--strict')) throw new Error('The pinned release is missing or built from different sources');
    console.log('::warning::shell/release.json is unpinned or for an older source; tag a sh-v* release and pin it (scripts/sh-release.mjs)');
  } else if (!r.files[PLATFORM]) {
    if (args.includes('--strict')) throw new Error(`No pinned release for ${PLATFORM}`);
    console.log(`::warning::pinned release has no ${PLATFORM} binary`);
  } else if (!fs.existsSync(LOCAL_BIN)) {
    console.error(`✗ local build missing: ${path.relative(ROOT, LOCAL_BIN)}`);
    process.exit(1);
  } else {
    const h = sha256(fs.readFileSync(LOCAL_BIN));
    const want = r.files[PLATFORM];
    const wantHash = String(want.sha256 || '').toLowerCase();
    if (h === wantHash) {
      console.log(`ok   ${r.tag} ${want.name} matches local build (${h.slice(0, 12)})`);
    } else {
      // PE/Mach-O builds (e.g. Windows MSVC timestamps/PDB metadata) and runner toolchain updates
      // are not guaranteed byte-reproducible. Verify the published release asset matches the
      // pinned SHA-256 and reports the exact same `hello` capabilities as the local build.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-sh-verify-'));
      try {
        const fetched = await fetchShBinary({ release: r, dataDir: dir, platform: PLATFORM, expectedSource: cur });
        if (!fetched.path) {
          console.error(`✗ ${r.tag} ${want.name} verify failed: ${fetched.why} (local build ${h.slice(0, 12)})`);
          process.exit(1);
        }
        const helloOf = (bin) => execFileSync(bin, ['hello'], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim();
        let localHello;
        let fetchedHello;
        try {
          localHello = helloOf(LOCAL_BIN);
          fetchedHello = helloOf(fetched.path);
        } catch (err) {
          console.error(`✗ ${r.tag} ${want.name} hello probe failed: ${err.message}`);
          process.exit(1);
        }
        if (localHello !== fetchedHello) {
          console.error(`✗ ${r.tag} ${want.name} hello mismatch vs local build`);
          console.error(`  pinned: ${fetchedHello}`);
          console.error(`  local:  ${localHello}`);
          process.exit(1);
        }
        console.log(`ok   ${r.tag} ${want.name} verified (${wantHash.slice(0, 12)}, hello parity; local build ${h.slice(0, 12)})`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
} else if (cmd === 'place') {
  const sel = resolveShBinary();
  if (sel.source === 'local' || sel.source === 'env') {
    console.log(`ok   crunch-sh ready (${sel.source}): ${sel.path}`);
  } else if (sel.source === 'disabled') {
    console.log('ok   crunch-sh disabled by CRUNCH_SH');
  } else {
    const r = sel.source === 'release' ? { path: sel.path, why: '' } : await fetchShBinary({ log: (m) => console.log(m) });
    if (!r.path) {
      console.log(`::warning::tests will run without prebuilt crunch-sh: ${r.why}`);
    } else if (fs.existsSync(LOCAL_BIN)) {
      console.log(`ok   using pinned crunch-sh in cache: ${r.path}`);
    } else {
      fs.mkdirSync(path.dirname(LOCAL_BIN), { recursive: true });
      fs.copyFileSync(r.path, LOCAL_BIN);
      if (process.platform !== 'win32') fs.chmodSync(LOCAL_BIN, 0o755);
      console.log(`ok   pinned crunch-sh placed at ${path.relative(ROOT, LOCAL_BIN)}`);
    }
  }
} else {
  console.error('usage: sh-release.mjs status | fetch | pin <sh-v*> | verify [--strict] | check-dist | place');
  process.exit(2);
}
