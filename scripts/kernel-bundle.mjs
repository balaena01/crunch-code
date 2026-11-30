// The prebuilt kernels in kernel/bin/<platform>-<arch>/ (so nobody needs Lean to use the kernel).
//
//   node scripts/kernel-bundle.mjs status                 what is bundled, and whether it matches the source
//   node scripts/kernel-bundle.mjs local                  bundle this machine's build (kernel/.lake/build/bin/)
//   node scripts/kernel-bundle.mjs add <platform> <file>  bundle a kernel built elsewhere (CI's artifacts)
//   node scripts/kernel-bundle.mjs verify                 CI: this machine's build must be byte-identical
//                                                          to the bundled copy (when the bundle is for this source)
//
// kernel/bin/manifest.json records the fingerprint of the kernel source and each binary's hash. The app only
// runs a bundled kernel whose source fingerprint matches the source in the checkout (server/kernel/index.js).
// After a change to kernel/*.lean: push, let CI build every platform, then `add` its artifacts (or
// `gh run download` into a folder and add each file).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, EXE, PLATFORM, sha256, sourceHash, readManifest } from '../server/kernel/index.js';

const BIN = path.join(ROOT, 'kernel', 'bin');
const MANIFEST = path.join(BIN, 'manifest.json');
const [cmd, ...args] = process.argv.slice(2);
const exeFor = (platform) => (platform.startsWith('win32') ? 'crunch-kernel.exe' : 'crunch-kernel');

function add(platform, file) {
  if (!/^(win32|linux|darwin)-(x64|arm64)$/.test(platform)) throw new Error(`unknown platform ${platform}`);
  const source = sourceHash();
  let m = readManifest();
  if (!m || m.source !== source) {
    // a new kernel source: the old binaries no longer belong to it
    for (const rel of Object.keys((m && m.files) || {})) fs.rmSync(path.join(BIN, rel), { force: true });
    m = { source, files: {} };
  }
  const rel = `${platform}/${exeFor(platform)}`;
  fs.mkdirSync(path.join(BIN, platform), { recursive: true });
  fs.copyFileSync(file, path.join(BIN, rel));
  if (!platform.startsWith('win32')) fs.chmodSync(path.join(BIN, rel), 0o755);
  m.files[rel] = sha256(fs.readFileSync(path.join(BIN, rel)));
  m.files = Object.fromEntries(Object.entries(m.files).sort());
  fs.writeFileSync(MANIFEST, `${JSON.stringify(m, null, 2)}\n`);
  console.log(`bundled ${rel} ${m.files[rel].slice(0, 12)} (source ${source.slice(0, 12)})`);
}

if (cmd === 'add' && args.length === 2) add(args[0], path.resolve(args[1]));
else if (cmd === 'local') add(PLATFORM, path.join(ROOT, 'kernel', '.lake', 'build', 'bin', EXE));
else if (cmd === 'status' || cmd === 'verify') {
  const m = readManifest();
  const source = sourceHash();
  const fresh = !!m && m.source === source;
  if (cmd === 'status') {
    console.log(`kernel source ${source.slice(0, 12)}; bundle ${m ? m.source.slice(0, 12) : 'none'} (${fresh ? 'matches' : 'stale or missing'})`);
    for (const [rel, h] of Object.entries((m && m.files) || {})) {
      const ok = fs.existsSync(path.join(BIN, rel)) && sha256(fs.readFileSync(path.join(BIN, rel))) === h;
      console.log(`  ${rel} ${h.slice(0, 12)} ${ok ? 'ok' : 'MISSING OR CHANGED'}`);
    }
  } else {
    const rel = `${PLATFORM}/${EXE}`;
    const built = path.join(ROOT, 'kernel', '.lake', 'build', 'bin', EXE);
    if (!fresh) {
      console.log(`::warning::kernel/bin is for an older kernel source; bundle CI's new builds (scripts/kernel-bundle.mjs add)`);
    } else if (!m.files[rel]) {
      console.log(`::warning::kernel/bin has no ${rel} yet`);
    } else {
      const h = sha256(fs.readFileSync(built));
      if (h !== m.files[rel]) {
        console.error(`✗ kernel/bin/${rel} (${m.files[rel].slice(0, 12)}) is not what this source builds (${h.slice(0, 12)})`);
        process.exit(1);
      }
      console.log(`ok   kernel/bin/${rel} is byte-identical to the build from this source (${h.slice(0, 12)})`);
    }
  }
} else {
  console.error('usage: kernel-bundle.mjs status | local | add <platform> <file> | verify');
  process.exit(2);
}
