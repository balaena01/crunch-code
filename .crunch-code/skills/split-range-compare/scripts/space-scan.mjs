#!/usr/bin/env node
// Read-only: list the lines in moved ranges that hold special spaces (NBSP, U+2000..U+200B, U+202F, U+FEFF,
// U+180E, ...), with line numbers and character codes, and check that each such line is in the target file(s)
// with the same characters. Nothing is written. git runs through execFile (no shell).
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const HELP = `node <skill>/scripts/space-scan.mjs --src <file> [--rev <commit>] --range <a-b[,c-d...]> [--range ...] [--to <file>[:<a-b>]] [--to ...] [options]

  --src     the file the lines came from (for example web/js/main.js)
  --rev     read --src from this commit (git show <rev>:<src>); usually HEAD after the split
  --range   source line ranges, a-b or several as a-b,c-d (repeat --range as well)
  --to      a target file, or part of it as file:a-b. Repeat for several targets.
            Without --to, only the source ranges are listed.
  --whole   also list special spaces in the source file outside the ranges
  --root    folder the paths are relative to (default: the current folder)

Characters looked for: U+00A0 U+1680 U+180E U+2000-U+200B U+2028 U+2029 U+202F U+205F U+3000 U+FEFF.
A target line matches when it equals the source line after removing CR and trailing ASCII spaces.
When there is no exact match, a line that is equal after turning every special space into a plain
space is shown as "SPACES DIFFER" (the special spaces were lost or changed during the move).

Exit code: 0 when every source line with special spaces has an exact target line (or no --to),
1 when one is missing or changed, 2 on bad arguments.`;

// The class is built from code point numbers, so this file holds no invisible characters and no
// escape text that an editor or tool could turn into raw characters (U+2028 in a regex literal is a
// syntax error). The RegExp constructor accepts the raw characters.
const CODES = [0xA0, 0x1680, 0x180E, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF];
for (let c = 0x2000; c <= 0x200B; c++) CODES.push(c);
const SPECIAL = new RegExp('[' + CODES.map((c) => String.fromCodePoint(c)).join('') + ']', 'g');

function args(argv) {
  const o = { src: null, rev: null, ranges: [], to: [], whole: false, root: process.cwd() };
  const bad = (m) => { console.error(m); process.exit(2); };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => { if (i + 1 >= argv.length) bad(`${a} needs a value`); return argv[++i]; };
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--whole') o.whole = true;
    else if (a === '--src') o.src = take();
    else if (a === '--rev') o.rev = take();
    else if (a === '--root') o.root = take();
    else if (a === '--range') {
      for (const part of take().split(',')) {
        const m = part.trim().match(/^(\d+)-(\d+)$/);
        if (!m || +m[1] < 1 || +m[1] > +m[2]) bad(`bad --range part "${part}": use 1-based a-b or a-b,c-d`);
        o.ranges.push([+m[1], +m[2]]);
      }
    } else if (a === '--to') {
      const s = take();
      const m = s.match(/^(.+):(\d+)-(\d+)$/);
      if (m && (+m[2] < 1 || +m[2] > +m[3])) bad(`bad --to range "${s}": use 1-based a-b`);
      o.to.push(m ? { file: m[1], from: +m[2], to: +m[3] } : { file: s, from: 1, to: Infinity });
    } else bad(`unknown argument: ${a}`);
  }
  return o;
}

const o = args(process.argv.slice(2));
if (o.help) { console.log(HELP); process.exit(0); }
if (!o.src || !o.ranges.length) { console.error('need --src and --range (see --help)'); process.exit(2); }

function readSrc() {
  if (!o.rev) return readFileSync(resolve(o.root, o.src), 'utf8');
  const p = o.src.replace(/\\/g, '/');
  return execFileSync('git', ['show', `${o.rev}:${p}`], { cwd: o.root, encoding: 'utf8', maxBuffer: 256 << 20 });
}
const splitLines = (t) => { const l = t.split('\n'); if (l[l.length - 1] === '') l.pop(); return l; };
const norm = (s) => s.replace(/\r$/, '').replace(/ +$/, '');
const plain = (s) => norm(s).replace(SPECIAL, ' ').replace(/ +$/, '');
const hex = (c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
function found(line) {
  const out = [];
  for (const m of line.matchAll(SPECIAL)) out.push({ code: hex(m[0]), col: m.index + 1 });
  return out;
}
const codesOf = (f) => f.map((x) => x.code).join(' ');
function countBy(list, into) { for (const x of list) into[x.code] = (into[x.code] || 0) + 1; return into; }

let src;
try { src = splitLines(readSrc()); }
catch (e) { console.error(`cannot read ${o.rev ? `${o.rev}:` : ''}${o.src}: ${String(e.message || e).split('\n')[0]}`); process.exit(2); }
for (const [a, b] of o.ranges) {
  if (b > src.length) { console.error(`range ${a}-${b} is past the end of ${o.src} (${src.length} lines)`); process.exit(2); }
}

const targets = o.to.map((t) => {
  let ls;
  try { ls = splitLines(readFileSync(resolve(o.root, t.file), 'utf8')); }
  catch (e) { console.error(`cannot read ${t.file}: ${e.code || e.message}`); process.exit(2); }
  const to = Math.min(t.to, ls.length);
  const rows = [];
  for (let i = t.from; i <= to; i++) rows.push({ n: i, text: ls[i - 1] });
  return { ...t, to, rows, label: t.to === Infinity ? t.file : `${t.file}:${t.from}-${to}` };
});

console.log(`source ${o.src}${o.rev ? ` at ${o.rev}` : ''} (${src.length} lines)`);
let missing = 0, changed = 0, total = 0;
const srcCount = {};
const used = new Set();
for (const [a, b] of o.ranges) {
  const hits = [];
  for (let n = a; n <= b; n++) {
    const f = found(src[n - 1]);
    if (f.length) hits.push({ n, f });
  }
  console.log(`\nrange ${a}-${b}: ${hits.length} line(s) with special spaces`);
  for (const h of hits) {
    total++;
    countBy(h.f, srcCount);
    const cols = h.f.map((x) => [x.code, x.col].join('@')).join(' ');
    let res = '';
    if (targets.length) {
      const want = norm(src[h.n - 1]);
      let exact = null, loose = null;
      for (const t of targets) for (const r of t.rows) {
        const rowId = t.file + ':' + r.n;
        if (!exact && !used.has(rowId) && norm(r.text) === want) exact = { t, r, rowId };
        if (!loose && !used.has(rowId) && plain(r.text) === plain(src[h.n - 1])) loose = { t, r };
      }
      if (exact) { used.add(exact.rowId); res = `  -> ${exact.t.file}:${exact.r.n} same`; }
      else if (loose) {
        changed++;
        const tf = found(loose.r.text);
        res = `  -> ${loose.t.file}:${loose.r.n} SPACES DIFFER (target: ${tf.length ? codesOf(tf) : 'none'})`;
      } else { missing++; res = '  -> MISSING in the targets'; }
    }
    console.log(`  s:${h.n}  ${cols}${res}`);
  }
}

console.log('\n== count by character');
const tCount = {};
for (const t of targets) for (const r of t.rows) countBy(found(r.text), tCount);
const codes = [...new Set([...Object.keys(srcCount), ...Object.keys(tCount)])].sort();
if (!codes.length) console.log('  (none)');
for (const c of codes) {
  const s = srcCount[c] || 0, t = tCount[c] || 0;
  const mark = targets.length && s !== t ? '  <- differs' : '';
  console.log(`  ${c}  ranges ${s}${targets.length ? `  targets ${t}` : ''}${mark}`);
}
if (targets.length) console.log(`  targets: ${targets.map((t) => t.label).join(', ')}`);
if (targets.length && codes.some((c) => (tCount[c] || 0) > (srcCount[c] || 0))) {
  console.log('  (a target count above the ranges can come from lines that were not moved; narrow the --to range)');
}

if (o.whole) {
  const inRange = (n) => o.ranges.some(([a, b]) => n >= a && n <= b);
  const outside = [];
  src.forEach((l, i) => { if (!inRange(i + 1)) { const f = found(l); if (f.length) outside.push(`${i + 1}(${codesOf(f)})`); } });
  console.log(`\n== outside the ranges in ${o.src}: ${outside.length} line(s)`);
  if (outside.length) console.log('  ' + outside.slice(0, 40).join(' ') + (outside.length > 40 ? ' ...' : ''));
}

if (!targets.length) { console.log(`\nlisted: ${total} line(s) with special spaces (no --to, nothing compared)`); process.exit(0); }
if (missing || changed) { console.log(`\nFAIL: ${missing} missing, ${changed} with different spaces, of ${total} line(s)`); process.exit(1); }
console.log(`\nok: ${total} line(s) with special spaces, all found unchanged in the targets`);
