// The prebuilt kernels live in GitHub Releases, not in the repository. kernel/release.json pins one release:
// its repository and tag, the kernel source fingerprint, and each file's SHA-256. The app fetches
// the file for this machine on first need, checks the hash, and runs it only when the fingerprint matches
// the source in the checkout (server/kernel/index.js).
//
//   node scripts/kernel-release.mjs status        what is pinned, and whether it matches the source
//   node scripts/kernel-release.mjs fetch         download this machine's kernel now (also done on first need)
//   node scripts/kernel-release.mjs pin <tag>     pin a release that CI built (kernel-release.yml) after a
//                                                 kernel change: reads its SHA256SUMS and SOURCE, and adds
//                                                 the release line to site/changelog.json
//   node scripts/kernel-release.mjs verify        CI: this machine's build must be byte-identical to the
//                                                 pinned file (when the pin is for this source)
//   node scripts/kernel-release.mjs place         CI (test.yml): the pinned kernel for this machine, put where
//                                                 a build would be (kernel/.lake/build/bin), so the tests run
//                                                 with the kernel without Lean. Only when the pin is for this
//                                                 source and the SHA-256 matches; otherwise a warning, exit 0
//                                                 (the tests then run without a kernel; kernel.yml builds and
//                                                 tests a changed kernel)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, EXE, PLATFORM, LEGACY_RELEASE_REPO, sha256, sourceHash, readRelease, fetchKernel, selectKernel, expectedKernelVersion } from '../server/kernel/index.js';

const RELEASE = path.join(ROOT, 'kernel', 'release.json');
const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'status') {
  const r = readRelease();
  const source = sourceHash();
  console.log(`kernel source ${source.slice(0, 12)}; pinned ${r ? `${r.repo} ${r.tag} (${r.source.slice(0, 12)}, ${r.source === source ? 'matches' : 'older source'})` : 'nothing'}`);
  for (const [p, f] of Object.entries((r && r.files) || {})) console.log(`  ${p} ${f.name} ${f.sha256.slice(0, 12)}`);
} else if (cmd === 'fetch') {
  const r = await fetchKernel({ log: (m) => console.log(m) });
  console.log(r.path ? `ok   kernel at ${r.path}` : `✗ ${r.why}`);
  process.exit(r.path ? 0 : 1);
} else if (cmd === 'pin' && args.length === 1) {
  const tag = args[0];
  const repo = readRelease()?.repo ?? LEGACY_RELEASE_REPO;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kernel-pin-'));
  execFileSync('gh', ['release', 'download', tag, '--repo', repo, '--pattern', 'SHA256SUMS', '--pattern', 'SOURCE', '--dir', dir], { cwd: ROOT, stdio: 'inherit' });
  const source = fs.readFileSync(path.join(dir, 'SOURCE'), 'utf8').trim();
  const files = {};
  for (const line of fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').split('\n')) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(crunch-kernel-((?:win32|linux|darwin)-(?:x64|arm64))(?:\.exe)?)$/);
    if (m) files[m[3]] = { name: m[2], sha256: m[1] };
  }
  fs.rmSync(dir, { recursive: true, force: true });
  if (!Object.keys(files).length) throw new Error('no kernels in SHA256SUMS');
  if (source !== sourceHash()) console.log(`::warning::${tag} was built from source ${source.slice(0, 12)}, the checkout has ${sourceHash().slice(0, 12)}`);
  fs.writeFileSync(RELEASE, `${JSON.stringify({ tag, repo, source, files }, null, 2)}\n`);
  console.log(`pinned ${tag}: ${Object.keys(files).join(', ')}`);
  // the website's changelog gets the release line (both languages) on the tag's date
  const { addRelease } = await import('./site-changelog.mjs');
  const added = addRelease(tag);
  console.log(`site/changelog.json ${added.date}: ${added.item.en}`);
} else if (cmd === 'verify') {
  const r = readRelease();
  const built = path.join(ROOT, 'kernel', '.lake', 'build', 'bin', EXE);
  if (!r || r.source !== sourceHash()) {
    console.log('::warning::kernel/release.json is for an older kernel source; tag a kernel release and pin it (scripts/kernel-release.mjs)');
  } else if (!r.files[PLATFORM]) {
    console.log(`::warning::the pinned release has no ${PLATFORM} kernel`);
  } else {
    const h = sha256(fs.readFileSync(built));
    if (h !== r.files[PLATFORM].sha256) {
      console.error(`✗ ${r.tag} ${r.files[PLATFORM].name} (${r.files[PLATFORM].sha256.slice(0, 12)}) is not what this source builds (${h.slice(0, 12)})`);
      process.exit(1);
    }
    console.log(`ok   ${r.tag} ${r.files[PLATFORM].name} is byte-identical to the build from this source (${h.slice(0, 12)})`);
  }
} else if (cmd === 'place') {
  const built = path.join(ROOT, 'kernel', '.lake', 'build', 'bin', EXE);
  const release = readRelease();
  if (selectKernel(built, expectedKernelVersion(), release).source === 'local') {
    console.log(`ok   a matching local kernel is there already: ${path.relative(ROOT, built)}`);
  } else {
    // fetchKernel: only the pin for this source, only with the pinned SHA-256 (server/kernel/index.js)
    const r = await fetchKernel({ release, log: (m) => console.log(m) });
    if (!r.path) {
      console.log(`::warning::the tests run without a kernel: ${r.why}`);
    } else if (fs.existsSync(built)) {
      console.log('ok   using the pinned kernel in the cache; the local build is incompatible');
    } else {
      fs.mkdirSync(path.dirname(built), { recursive: true });
      fs.copyFileSync(r.path, built);
      fs.chmodSync(built, 0o755);
      console.log(`ok   the pinned kernel is at ${path.relative(ROOT, built)}`);
    }
  }
} else {
  console.error('usage: kernel-release.mjs status | fetch | pin <tag> | verify | place');
  process.exit(2);
}
