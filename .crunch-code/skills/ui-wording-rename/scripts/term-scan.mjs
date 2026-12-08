#!/usr/bin/env node
// Lists every line where an old UI word still appears, across the screen words
// (web/js/locales, server/i18n.js) and the manual (docs/guide, docs/en/guide).
// Read-only: it never changes a file.
import fs from 'node:fs';
import path from 'node:path';

const HELP = `term-scan.mjs: find old UI words in locales, server/i18n.js and the guides (read-only)

Usage:
  node <skill>/scripts/term-scan.mjs --table <rename.json> [--root <repo>] [--check] [--max <n>]
  node <skill>/scripts/term-scan.mjs --term <word> [--term <word> ...] [--root <repo>]

  --table   rename table (JSON, see below)
  --term    quick search for one or more words without a table
  --root    repository folder (default: current folder)
  --check   exit 1 when a TEXT or WRONG hit is not covered by "keep" (after the rewrite)
  --strict  like --check, but KEY and COMMENT hits fail too
  --max     max rows printed per term (default 200)
  --extra   one more file or folder to scan (may repeat), e.g. README.md

Rename table:
  {
    "terms": [
      { "id": "defer",
        "old": { "ja": ["預ける", "預けて"], "en": ["deferred", "Deferred"] },
        "new": { "ja": "承認保留", "en": "held approval" } }
    ],
    "keep": [
      { "term": "defer", "file": "docs/guide/gamemaster.md", "line": "預けた荷物" },
      { "term": "*", "line": "パートナー（ほかの PC）" }
    ]
  }
  "keep" rows: "line" is a plain substring of the line; "file" (optional) is a
  path prefix; "term" is the term id or "*". Matching hits are marked KEEP.

Output columns: term, file:line, side (ja/en/-), kind, word, context.
  kind: TEXT = screen or guide text, KEY = only in the key name ('a.b.c':),
  COMMENT = a code comment in a locale file, WRONG = a ja word on the en side
  or an en word on the ja side, KEEP = matched a "keep" row.
Then a count per term and file, and a SUMMARY line.`;

const args = process.argv.slice(2);
if (!args.length || args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(0); }
const die = (msg) => { console.error('term-scan: ' + msg); process.exit(2); };
const opt = { root: process.cwd(), check: false, max: 200, terms: [], extra: [], table: null };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const take = (allowDash = false) => {
    const v = args[++i];
    if (v === undefined || (!allowDash && v.startsWith('-'))) die('missing value for ' + a);
    return v;
  };
  if (a === '--table') opt.table = take();
  else if (a === '--root') opt.root = path.resolve(take());
  else if (a === '--check') opt.check = true;
  else if (a === '--strict') { opt.check = true; opt.strict = true; }
  else if (a === '--max') {
    const n = Number(take());
    if (!Number.isInteger(n) || n < 1) die('--max wants a positive integer');
    opt.max = n;
  } else if (a === '--term') opt.terms.push(take(true));
  else if (a === '--extra') opt.extra.push(take());
  else die('unknown argument: ' + a + ' (see --help)');
}

let table = { terms: [], keep: [] };
if (opt.table) {
  try { table = JSON.parse(fs.readFileSync(opt.table, 'utf8').replace(/^﻿/, '')); }
  catch (e) { console.error('cannot read the table: ' + e.message); process.exit(2); }
  table.terms = table.terms || []; table.keep = table.keep || [];
}
opt.terms.forEach((w, n) => {
  const en = /^[\x00-\x7f]+$/.test(w);
  table.terms.push({ id: 'q' + (n + 1), old: en ? { en: [w] } : { ja: [w] }, new: {} });
});
if (!table.terms.length) { console.error('no terms: give --table or --term'); process.exit(2); }

// Files to scan, with a fixed side for the guides.
const files = [];
const missingPaths = [];
function walk(rel, side) {
  const abs = path.join(opt.root, rel);
  if (!fs.existsSync(abs)) {
    missingPaths.push(rel);
    console.error('missing: ' + rel);
    return;
  }
  const st = fs.statSync(abs);
  if (st.isFile()) { files.push({ rel: rel.split(path.sep).join('/'), side }); return; }
  for (const name of fs.readdirSync(abs).sort()) {
    const r = path.join(rel, name);
    const s = fs.statSync(path.join(opt.root, r));
    if (s.isDirectory()) walk(r, side);
    else if (/\.(js|mjs|md)$/.test(name)) files.push({ rel: r.split(path.sep).join('/'), side });
  }
}
walk('web/js/locales', 'section');
walk('server/i18n.js', 'section');
walk('docs/guide', 'ja');
walk('docs/en/guide', 'en');
for (const x of opt.extra) {
  const nx = x.replace(/\\/g, '/');
  walk(x, /\.ja\.|(^|\/)guide\//.test(nx) && !/(^|\/)en\//.test(nx) ? 'ja' : (/^docs\/en\/|(^|\/)README\.md$/.test(nx) ? 'en' : '-'));
}
if (missingPaths.length) die(`missing scan path(s) under ${opt.root}: ${missingPaths.join(', ')}`);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rows = [];
for (const f of files) {
  const lines = fs.readFileSync(path.join(opt.root, f.rel), 'utf8').split(/\r?\n/);
  let side = f.side === 'section' ? '-' : f.side;
  lines.forEach((text, i) => {
    if (f.side === 'section') {
      const m = text.match(/^\s*(ja|en)\s*:\s*\{/);
      if (m) side = m[1];
    }
    for (const t of table.terms) {
      for (const lang of ['ja', 'en']) {
        for (const word of (t.old && t.old[lang]) || []) {
          // English words: whole-word match, case as written.
          const re = new RegExp(lang === 'en' ? '(?<![A-Za-z])' + esc(word) + '(?![A-Za-z])' : esc(word), 'g');
          let m;
          while ((m = re.exec(text))) {
            let kind = 'TEXT';
            const head = text.match(/^\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/);
            if (f.side === 'section' && /^\s*(\/\/|\/?\*)/.test(text)) kind = 'COMMENT';
            else if (head && m.index < head[0].length) kind = 'KEY';
            else if (side !== '-' && side !== lang) kind = 'WRONG';
            const keep = table.keep.some((k) => (k.term === '*' || k.term === t.id)
              && (!k.file || f.rel.startsWith(k.file)) && (!k.line || text.includes(k.line)));
            const a = Math.max(0, m.index - 40), b = Math.min(text.length, m.index + word.length + 40);
            rows.push({ term: t.id, file: f.rel, line: i + 1, side, kind: keep ? 'KEEP' : kind, word,
              ctx: (a ? '…' : '') + text.slice(a, b).trim() + (b < text.length ? '…' : '') });
          }
        }
      }
    }
  });
}
// One hit per line and word (a word found twice on a line counts once in the list).
const seen = new Set();
const uniq = rows.filter((r) => { const k = [r.term, r.file, r.line, r.word].join('|'); if (seen.has(k)) return false; seen.add(k); return true; });

const cell = (s) => String(s).replace(/\|/g, '\\|');
for (const t of table.terms) {
  const mine = uniq.filter((r) => r.term === t.id);
  const to = t.new ? `ja → ${t.new.ja ?? '?'} / en → ${t.new.en ?? '?'}` : '';
  console.log(`\n## ${t.id}  (${mine.length} hits)  ${to}`);
  if (!mine.length) continue;
  console.log('| file:line | side | kind | word | context |\n|---|---|---|---|---|');
  for (const r of mine.slice(0, opt.max)) console.log(`| ${r.file}:${r.line} | ${r.side} | ${r.kind} | ${cell(r.word)} | ${cell(r.ctx)} |`);
  if (mine.length > opt.max) console.log(`| … ${mine.length - opt.max} more (raise --max) | | | | |`);
}

console.log('\n## count per term and file (KEEP not counted)');
const count = {};
for (const r of uniq) if (r.kind !== 'KEEP') { const k = r.term + '  ' + r.file; count[k] = (count[k] || 0) + 1; }
const groups = Object.keys(count).sort();
if (!groups.length) console.log('(none)');
for (const g of groups) console.log(`${String(count[g]).padStart(4)}  ${g}`);
const open = uniq.filter((r) => r.kind !== 'KEEP');
const by = (k) => open.filter((r) => r.kind === k).length;
console.log(`\nSUMMARY files=${files.length} hits=${uniq.length} open=${open.length} kept ${uniq.length - open.length} text=${by('TEXT')} wrong=${by('WRONG')} names ${by('KEY')} comment=${by('COMMENT')}`);
if (opt.check) {
  const fail = open.filter((r) => opt.strict || r.kind === 'TEXT' || r.kind === 'WRONG');
  console.log(fail.length
    ? `CHECK: FAIL ${fail.length} (old words remain${opt.strict ? '' : ' in TEXT/WRONG'}; fix them or add a "keep" row)`
    : 'CHECK: OK');
  process.exit(fail.length ? 1 : 0);
}
