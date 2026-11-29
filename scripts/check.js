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
process.exit(failed ? 1 : 0);
