// Manage prebuilt crunch-sh release binaries pinned in shell/release.json.
// Published to the same repository (balaena01/crunch-code) under `sh-v*` tags (--latest=false).
//
//   node scripts/sh-release.mjs status      show current source hash and pinned release
//   node scripts/sh-release.mjs fetch       download and verify this platform's binary into DATA_DIR/sh/
//   node scripts/sh-release.mjs pin <tag>   download SHA256SUMS + SOURCE from a `sh-v*` release and write shell/release.json
//   node scripts/sh-release.mjs verify      check local release build matches pinned SHA-256
//   node scripts/sh-release.mjs place       ensure a verified binary is available for tests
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
  readRelease,
  fetchShBinary,
  resolveShBinary,
} from '../server/sh/release.js';

const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'status') {
  const r = readRelease();
  const src = sourceHash();
  const sel = resolveShBinary({ release: r });
  console.log(`crunch-sh source ${src.slice(0, 12)}; selected=${sel.source}${sel.tag ? ` (${sel.tag})` : ''}`);
  if (r && r.tag) {
    console.log(`pinned ${r.repo} ${r.tag} (${String(r.source || '').slice(0, 12)}, ${r.source === src ? 'matches' : 'older source'})`);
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
    const files = {};
    for (const line of fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').split('\n')) {
      const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(crunch-sh-((?:win32|linux|darwin)-(?:x64|arm64))(?:\.exe)?)$/);
      if (m) files[m[3]] = { name: m[2], sha256: m[1] };
    }
    if (!Object.keys(files).length) throw new Error('no crunch-sh binaries found in SHA256SUMS');
    const cur = sourceHash();
    if (source !== cur) console.log(`::warning::${tag} was built from source ${source.slice(0, 12)}, checkout has ${cur.slice(0, 12)}`);
    fs.writeFileSync(RELEASE_FILE, `${JSON.stringify({ repo, tag, source, files }, null, 2)}\n`);
    console.log(`pinned ${tag} (${repo}): ${Object.keys(files).join(', ')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
} else if (cmd === 'verify') {
  const r = readRelease();
  if (!r || !r.tag || r.source !== sourceHash()) {
    console.log('::warning::shell/release.json is unpinned or for an older source; tag a sh-v* release and pin it (scripts/sh-release.mjs)');
  } else if (!r.files[PLATFORM]) {
    console.log(`::warning::pinned release has no ${PLATFORM} binary`);
  } else if (!fs.existsSync(LOCAL_BIN)) {
    console.error(`✗ local build missing: ${path.relative(ROOT, LOCAL_BIN)}`);
    process.exit(1);
  } else {
    const h = sha256(fs.readFileSync(LOCAL_BIN));
    if (h !== r.files[PLATFORM].sha256) {
      console.error(`✗ ${r.tag} ${r.files[PLATFORM].name} (${r.files[PLATFORM].sha256.slice(0, 12)}) != local build (${h.slice(0, 12)})`);
      process.exit(1);
    }
    console.log(`ok   ${r.tag} ${r.files[PLATFORM].name} matches local build (${h.slice(0, 12)})`);
  }
} else if (cmd === 'place') {
  const sel = resolveShBinary();
  if (sel.source === 'local' || sel.source === 'release') {
    console.log(`ok   crunch-sh ready (${sel.source}): ${sel.path}`);
  } else {
    const r = await fetchShBinary({ log: (m) => console.log(m) });
    if (!r.path) {
      console.log(`::warning::tests will run without prebuilt crunch-sh: ${r.why}`);
    } else {
      console.log(`ok   crunch-sh fetched at ${r.path}`);
    }
  }
} else {
  console.error('usage: sh-release.mjs status | fetch | pin <sh-v*> | verify | place');
  process.exit(2);
}
