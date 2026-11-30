// The grep tool's search, on its own thread (Issue #10): the AI writes the regular expression, and a
// pattern like (a+)+$ on a long line can backtrack for minutes. Here it can only stall this worker, which
// tools.js stops after its time limit; the server keeps answering everyone else.
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs/promises';
import path from 'node:path';

const { pattern, root, workspace, max, skipDirs, offLimits, except } = workerData;
const SKIP = new Set(skipDirs);
const MAX_LINE = 4000; // longer lines (minified files, data) are cut before matching
const re = new RegExp(pattern, 'i');
const hits = [];
let scanned = 0;

const inside = (p, dir) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

async function walk(dir) {
  if (hits.length >= max || scanned > 3000) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (hits.length >= max || scanned > 3000) return;
    const abs = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (offLimits.some((d) => inside(abs, d)) && !except.some((d) => inside(abs, d))) continue; // the app's own data folder (settings, keys), not its worktrees
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) await walk(abs);
      continue;
    }
    scanned++;
    let text;
    try {
      const st = await fs.stat(abs);
      if (st.size > 1024 * 1024) continue;
      text = await fs.readFile(abs, 'utf8');
    } catch {
      continue;
    }
    if (text.includes('\u0000')) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && hits.length < max; i++) {
      const line = lines[i].length > MAX_LINE ? lines[i].slice(0, MAX_LINE) : lines[i];
      // a search in the scratch folder (outside the workspace) shows absolute paths
      if (re.test(line)) hits.push(`${workspace ? path.relative(workspace, abs) : abs}:${i + 1}: ${line.trim().slice(0, 200)}`);
    }
  }
}

await walk(root);
parentPort.postMessage({ hits, scanned });
