// Syntax-checks every JS file (server + browser modules, including subfolders) with node --check,
// using a bounded parallel pool so large repositories stay fast without changing the output order.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const roots = ['server', 'web/js', 'scripts'];
const SKIP = new Set(['node_modules', 'fixtures']);
let failed = 0;

const files = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) walk(p);
      continue;
    }
    if (!/\.(m?js)$/.test(e.name)) continue;
    files.push(p);
  }
}

for (const r of roots) walk(r);

const checkOne = (p) => new Promise((resolve) => {
  execFile(process.execPath, ['--check', p], { windowsHide: true }, (err, _stdout, stderr) => {
    resolve(err ? { p, ok: false, stderr: stderr || err.message } : { p, ok: true, stderr: '' });
  });
});

const cpuCount = typeof os.availableParallelism === 'function' ? os.availableParallelism() : (os.cpus().length || 4);
const rawJobs = Number(process.env.CHECK_JOBS);
const jobs = Math.max(1, Math.min(files.length || 1, Number.isFinite(rawJobs) && rawJobs > 0 ? Math.floor(rawJobs) : Math.min(cpuCount, 8)));
const results = new Array(files.length);
let next = 0;
await Promise.all(Array.from({ length: jobs }, async () => {
  while (next < files.length) {
    const idx = next++;
    results[idx] = await checkOne(files[idx]);
  }
}));
for (const r of results) {
  if (r.ok) {
    console.log(`ok   ${r.p}`);
  } else {
    failed++;
    console.log(`FAIL ${r.p}\n${r.stderr}`);
  }
}

// CSS: a custom property defined from itself (--gold: var(--gold)) is invalid, and everything inside that
// rule which uses it silently loses its colour or border
for (const f of fs.readdirSync('web').filter((n) => n.endsWith('.css'))) {
  const css = fs.readFileSync(path.join('web', f), 'utf8');
  for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:\s*var\(\s*\1\s*[,)]/gi)) {
    failed++;
    console.log(`FAIL web/${f}: ${m[1]} is defined from itself (line ${css.slice(0, m.index).split('\n').length})`);
  }
}

// sizes (Issue #8): a code file over 2000 lines in server/ or web/js/ gets a warning, not a failure. The word tables
// (web/js/locales/) and the icon table (web/js/icons.js) do not count; neither do scripts/ (tests and tools)
const BIG = 2000;
const NOT_CODE = [/^web\/js\/locales\//, /^web\/js\/icons\.js$/];
const big = [];
function sizes(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const rel = p.split(path.sep).join('/');
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) sizes(p);
      continue;
    }
    if (!/\.(m?js)$/.test(e.name) || NOT_CODE.some((re) => re.test(rel))) continue;
    const src = fs.readFileSync(p, 'utf8');
    const lines = src.split('\n').length - (src.endsWith('\n') ? 1 : 0);
    if (lines > BIG) big.push([rel, lines]);
  }
}
for (const r of ['server', 'web/js']) sizes(r);
if (big.length) {
  big.sort((a, b) => b[1] - a[1]);
  console.log(`\nwarn ${big.length} file(s) over ${BIG} lines (a warning, not a failure; splitting them: docs/testing.md "大きいファイルを分けるとき"):`);
  for (const [rel, lines] of big) console.log(`       ${rel}  ${lines}`);
}
process.exit(failed ? 1 : 0);
