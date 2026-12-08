#!/usr/bin/env node
// Copy server/, web/, scripts/ and package.json of one commit into an empty folder, for
// `node scripts/perf.mjs --base <folder>`. Runs `git archive <rev> ... | tar -x -C <folder>` with execFile-style
// spawns (no shell). The repository itself is not changed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HELP = `usage: node make-before.mjs --out <empty folder> [--rev HEAD] [--repo .] [--dry-run]

  --out      the folder to fill (made when missing; refused when it is not empty)
  --rev      the commit to copy (default HEAD: the state before your uncommitted change)
  --repo     the repository (default: the current folder)
  --dry-run  print what would run, change nothing

Then: node scripts/perf.mjs --base <out> --port 3946 --out <results folder> --only join-desk,...`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const VALUED = new Set(['--out', '--rev', '--repo']);
const FLAGS = new Set(['--dry-run']);
const vals = new Map();
let dry = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (VALUED.has(a)) {
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) { console.error(`${a} needs a value`); process.exit(2); }
    vals.set(a, v);
  } else if (FLAGS.has(a)) {
    dry = true;
  } else {
    console.error(`unknown option: ${a}`); process.exit(2);
  }
}
const out = vals.get('--out') || null;
const rev = vals.get('--rev') || 'HEAD';
const repo = path.resolve(vals.get('--repo') || '.');
if (!out) {
  console.error('missing --out <folder>\n');
  console.error(HELP);
  process.exit(2);
}
const dest = path.resolve(out);
const parts = ['server', 'web', 'scripts', 'package.json'];

const realOrResolve = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
const rel = path.relative(cmp(realOrResolve(repo)), cmp(realOrResolve(dest)));
if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
  console.error(`refused: ${dest} is inside the repository. Use your scratch folder.`);
  process.exit(2);
}
if (fs.existsSync(dest) && fs.readdirSync(dest).length) {
  console.error(`refused: ${dest} is not empty`);
  process.exit(2);
}
console.log(`git -C ${repo} archive --format=tar ${rev} ${parts.join(' ')} | (cd ${dest} && tar -x -f -)`);
if (dry) {
  console.log('dry run: nothing changed');
  process.exit(0);
}
fs.mkdirSync(dest, { recursive: true });

const git = spawn('git', ['-C', repo, 'archive', '--format=tar', rev, ...parts], { stdio: ['ignore', 'pipe', 'inherit'] });
// tar runs inside the folder and gets no path: GNU tar from Git Bash reads "C:\..." as a remote host.
// "-f -" = read the archive from stdin (GNU tar and bsdtar alike).
const tar = spawn('tar', ['-x', '-f', '-'], { cwd: dest, stdio: ['pipe', 'inherit', 'inherit'] });
tar.stdin.on('error', () => {}); // tar failed early: its exit code is reported below
git.stdout.pipe(tar.stdin);
const done = (p, name, peer) =>
  new Promise((resolve) => {
    let settled = false;
    const finish = (code) => { if (!settled) { settled = true; resolve(code); } };
    p.on('error', (err) => {
      console.error(`${name}: ${err.code || err.message}`);
      try { peer.kill(); } catch {}
      finish(1);
    });
    p.on('close', (code) => finish(code ?? 1));
  });
const [g, t] = await Promise.all([done(git, 'git', tar), done(tar, 'tar', git)]);
if (g !== 0 || t !== 0) {
  console.error(`failed: git exit ${g}, tar exit ${t}`);
  process.exit(1);
}
for (const f of ['server/index.js', 'web/index.html', 'scripts/perf.mjs']) {
  if (!fs.existsSync(path.join(dest, f))) {
    console.error(`failed: ${f} is missing in ${dest}`);
    process.exit(1);
  }
}
console.log(`ok: ${rev} copied to ${dest}`);
