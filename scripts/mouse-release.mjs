// Manage prebuilt Crunch Mouse release binaries pinned in mouse/release.json.
// Symmetric with scripts/sh-release.mjs; downloads SHA256SUMS via `gh` (execFileSync, no shell).
//
//   node scripts/mouse-release.mjs status      show current pinned release and binary resolution
//   node scripts/mouse-release.mjs fetch       download and verify this platform's binary into DATA_DIR/extensions/crunch-mouse/
//   node scripts/mouse-release.mjs pin <tag>   download SHA256SUMS from balaena01/crunch-mouse <tag> and write mouse/release.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ROOT,
  MOUSE_RELEASE_FILE,
  DEFAULT_MOUSE_REPO,
  readMouseRelease,
  fetchMouseBinary,
} from '../server/mouse-release.js';
import { discoverCrunchMouse } from '../server/computer-use.js';

const MOUSE_ASSET_RE = /^([0-9a-f]{64})\s+\*?(crunch-mouse-(win32-(?:x64|arm64)\.exe|(?:linux|darwin)-(?:x64|arm64)))$/i;

export function parseMouseSha256Sums(text) {
  const files = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(MOUSE_ASSET_RE);
    if (!m) continue;
    const name = m[2];
    const platformKey = m[3].replace(/\.exe$/i, '').toLowerCase();
    files[platformKey] = { name, sha256: m[1].toLowerCase() };
  }
  return files;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);

  if (cmd === 'status') {
    const r = readMouseRelease();
    const d = discoverCrunchMouse({ release: r });
    console.log(`crunch-mouse selected=${d.source}${d.tag ? ` (${d.tag})` : ''} available=${d.available}`);
    if (r && r.tag && Object.keys(r.files || {}).length) {
      console.log(`pinned ${r.repo} ${r.tag}`);
      for (const [p, f] of Object.entries(r.files || {})) {
        console.log(`  ${p} ${f.name} ${String(f.sha256 || '').slice(0, 12)}`);
      }
    } else {
      console.log(`pinned: none (${r && r.repo ? r.repo : DEFAULT_MOUSE_REPO}, pending release)`);
    }
  } else if (cmd === 'fetch') {
    const r = await fetchMouseBinary({ log: (m) => console.log(m) });
    console.log(r.path ? `ok   crunch-mouse at ${r.path}` : `✗ ${r.why}`);
    process.exit(r.path ? 0 : 1);
  } else if (cmd === 'pin' && args.length === 1) {
    const tag = args[0];
    if (!/^(?:mouse-)?v?\d+\.\d+/.test(tag)) {
      console.error(`✗ tag must be a version tag like mouse-v0.1.0 or v0.1.0 (got ${tag})`);
      process.exit(2);
    }
    const repo = readMouseRelease()?.repo || DEFAULT_MOUSE_REPO;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-mouse-pin-'));
    try {
      execFileSync('gh', ['release', 'download', tag, '--repo', repo, '--pattern', 'SHA256SUMS', '--dir', dir], {
        cwd: ROOT,
        stdio: 'inherit',
        windowsHide: true,
      });
      const files = parseMouseSha256Sums(fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8'));
      if (!Object.keys(files).length) {
        throw new Error('no crunch-mouse binaries found in SHA256SUMS');
      }
      fs.writeFileSync(MOUSE_RELEASE_FILE, `${JSON.stringify({ repo, tag, files }, null, 2)}\n`);
      console.log(`pinned ${tag} (${repo}): ${Object.keys(files).join(', ')}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } else {
    console.error('usage: mouse-release.mjs status | fetch | pin <tag>');
    process.exit(2);
  }
}
