// Syntax-checks every JS file (server + browser modules, including subfolders) with node --check.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const roots = ['server', 'web/js', 'scripts'];
const SKIP = new Set(['node_modules', 'fixtures']);
let failed = 0;

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) walk(p);
      continue;
    }
    if (!/\.(m?js)$/.test(e.name)) continue;
    try {
      execFileSync(process.execPath, ['--check', p], { stdio: 'pipe' });
      console.log(`ok   ${p}`);
    } catch (err) {
      failed++;
      console.log(`FAIL ${p}\n${err.stderr}`);
    }
  }
}

for (const r of roots) walk(r);

// CSS: a custom property defined from itself (--gold: var(--gold)) is invalid, and everything inside that
// rule which uses it silently loses its colour or border
for (const f of fs.readdirSync('web').filter((n) => n.endsWith('.css'))) {
  const css = fs.readFileSync(path.join('web', f), 'utf8');
  for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:\s*var\(\s*\1\s*[,)]/gi)) {
    failed++;
    console.log(`FAIL web/${f}: ${m[1]} is defined from itself (line ${css.slice(0, m.index).split('\n').length})`);
  }
}
process.exit(failed ? 1 : 0);
