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
let file = path.resolve(argv[0]);
if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'results.jsonl');
if (!fs.existsSync(file)) {
  console.error(`no such file: ${file}`);
  process.exit(2);
}
const oi = argv.indexOf('--only');
const only = oi >= 0 && argv[oi + 1] ? new Set(argv[oi + 1].split(',')) : null;
const all = argv.includes('--all');

const rows = fs
  .readFileSync(file, 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));
const pick = (v) => new Map(rows.filter((r) => r.version === v).map((r) => [r.name, r]));
const before = pick('before');
const after = pick('after');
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
  if (a.check != null || b.check != null) console.log(`  check          ${JSON.stringify(b.check)} → ${JSON.stringify(a.check)}`);
  shown++;
}
if (!shown) console.log('no screen matched');
