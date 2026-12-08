#!/usr/bin/env node
// Measure the before copy and the repository in one run (the repository's own perf script with --base), then
// print every number before → after (compare.mjs next to this file). Other options go to the perf script as they are.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HELP = `usage: node measure.mjs --before <folder> --out <results folder> [--repo .] [--dry-run] [perf options]

  --before   the copy made by make-before.mjs
  --out      where results.jsonl and the screenshots go (your scratch folder, not the repository)
  --repo     the repository (default: the current folder); its <repo>/scripts/perf.mjs is run
  --dry-run  print the command, run nothing
  perf options, passed on as they are: --port 3946 (never 3939) · --only join-desk,join-desk-net · --repeats 3
  · --window 8000 · --steps 250 · --past 3. Screens: idle (default), all, join, or names (see the perf script's head).

At the end: compare.mjs <out> (every number of every screen, before → after).`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(argv.length ? 0 : 2);
}
const take = (name) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return null;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) {
    console.error(`--${name} needs a value`);
    process.exit(2);
  }
  argv.splice(i, 2);
  return v;
};
const dry = argv.includes('--dry-run');
if (dry) argv.splice(argv.indexOf('--dry-run'), 1);
const before = take('before');
const out = take('out');
const repo = path.resolve(take('repo') || '.');
if (!before || !out) {
  console.error('missing --before or --out\n');
  console.error(HELP);
  process.exit(2);
}
const perf = path.join(repo, 'scripts', 'perf.mjs');
if (!fs.existsSync(perf)) {
  console.error(`no perf script at ${perf} (run this from the repository, or give --repo)`);
  process.exit(2);
}
if (!fs.existsSync(path.join(before, 'server', 'index.js'))) {
  console.error(`${before} has no server/index.js (make it with make-before.mjs)`);
  process.exit(2);
}
const pi = argv.indexOf('--port');
const spi = argv.indexOf('--slow-port');
const port = pi >= 0 ? Number(argv[pi + 1]) : null;
const slowPort = spi >= 0 ? Number(argv[spi + 1]) : null;
if (port === 3939 || slowPort === 3939 || (port === 3938 && slowPort === null)) {
  console.error('refused: port 3939 (or port 3938 whose slow-port defaults to 3939) is the server in daily use. Use --port 3946 or another free port.');
  process.exit(2);
}
const outDir = path.resolve(out);
const realOrResolve = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
const rel = path.relative(cmp(realOrResolve(repo)), cmp(realOrResolve(outDir)));
if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
  console.error(`refused: ${outDir} is inside the repository. Use your scratch folder.`);
  process.exit(2);
}
const args = [perf, '--base', path.resolve(before), '--out', outDir, ...argv];
console.log(`node ${args.join(' ')}`);
if (dry) {
  console.log('dry run: nothing started');
  process.exit(0);
}
const run = (a) =>
  new Promise((resolve) => spawn(process.execPath, a, { cwd: repo, stdio: 'inherit' }).on('close', resolve));
const code = await run(args);
if (code !== 0) {
  console.error(`perf script exit ${code}: no comparison`);
  process.exit(code || 1);
}
console.log('\n── every number, before → after ──');
process.exit(await run([path.join(HERE, 'compare.mjs'), outDir]));
