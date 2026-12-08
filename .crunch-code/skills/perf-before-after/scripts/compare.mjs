#!/usr/bin/env node
// Compare every number of the "before" and "after" rows of one results.jsonl (the repository's perf.mjs --base).
// perf.mjs prints only a few columns; this prints all of them, including sessionKB, liveKB and wireKB.
import fs from 'node:fs';
import path from 'node:path';

const HELP = `usage: node compare.mjs <results.jsonl | results folder> [--only name1,name2] [--all]

  Reads the rows that the repository's perf.mjs --base wrote (version "before" and "after"), and prints one line per
  screen and number: before → after, the change, and the change in %.
  --only  only these screens (for example join-desk,join-desk-net)
  --all   also print the numbers that did not change`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(argv.length ? 0 : 2);
}
let target = null;
let only = null;
let all = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--only') {
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) { console.error('--only needs a value'); process.exit(2); }
    only = new Set(v.split(',').map((s) => s.trim()).filter(Boolean));
  } else if (a === '--all') all = true;
  else if (a.startsWith('--')) { console.error(`unknown option: ${a}`); process.exit(2); }
  else if (!target) target = a;
  else { console.error(`unexpected extra argument: ${a}`); process.exit(2); }
}
if (!target) { console.error('missing <results.jsonl | results folder>'); process.exit(2); }
let file = path.resolve(target);
if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'results.jsonl');
if (!fs.existsSync(file)) {
  console.error(`no such file: ${file}`);
  process.exit(2);
}

const rows = fs
  .readFileSync(file, 'utf8')
  .split(/\r?\n/)
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));
const pick = (v) => {
  const map = new Map();
  let dupes = 0;
  for (const r of rows) {
    if (r.version !== v) continue;
    if (map.has(r.name)) dupes++;
    map.set(r.name, r);
  }
  return { map, dupes };
};
const bRes = pick('before');
const aRes = pick('after');
const before = bRes.map;
const after = aRes.map;
if (bRes.dupes || aRes.dupes) {
  console.log(`WARNING: results.jsonl has repeated runs (before dupes: ${bRes.dupes}, after dupes: ${aRes.dupes}); comparing the last row of each name`);
}
if (!before.size || !after.size) {
  console.error(`no before/after rows in ${file} (was it run with --base?). versions: ${[...new Set(rows.map((r) => r.version))].join(', ')}`);
  process.exit(1);
}

const fmt = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
let shown = 0;
for (const [name, a] of after) {
  if (only && !only.has(name)) continue;
  const b = before.get(name);
  if (!b) {
    console.log(`${name}: no "before" row`);
    continue;
  }
  const lines = [];
  for (const k of Object.keys(a)) {
    const x = b[k];
    const y = a[k];
    if (typeof x !== 'number' || typeof y !== 'number') continue;
    if (x === y && !all) continue;
    const d = y - x;
    const pct = x ? `${d > 0 ? '+' : ''}${Math.round((d / x) * 100)}%` : '';
    lines.push(`  ${k.padEnd(14)} ${fmt(x).padStart(9)} → ${fmt(y).padEnd(9)} ${(d > 0 ? '+' : '') + fmt(d)} ${pct}`);
  }
  console.log(`${name}${lines.length ? '' : ': no number changed'}`);
  for (const l of lines) console.log(l);
  if (a.check != null || b.check != null) {
    console.log(`  check          ${JSON.stringify(b.check)} → ${JSON.stringify(a.check)}`);
    if (b.check?.newestRow === true && a.check?.newestRow === false) process.exitCode = 1;
  }
  shown++;
}
if (!shown) console.log('no screen matched');
