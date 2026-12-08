#!/usr/bin/env node
// Read-only: compare line ranges that were moved out of a big file with the same lines in the source file.
// For each range: how many lines differ, the first few differing lines (target line, source line, both texts),
// CR / LF counts on both sides, and the lines written with a \u escape (and the broken "//u" form).
// Nothing is written. git runs through execFile (no shell).
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const HELP = `node <skill>/scripts/range-compare.mjs --src <file> [--rev <commit>] --pair <target>:<from>-<to>@<srcStart> [--pair ...] [--show N] [--ignore-export] [--root <dir>]

  --src     the file the lines came from (for example web/js/arena.js)
  --rev     read --src from this commit (git show <rev>:<src>) instead of the working tree.
            Use it when the source file has already lost the moved lines (usually --rev HEAD).
  --pair    one moved range: lines <from>..<to> of <target> should equal the source lines
            starting at <srcStart>. Example: web/js/arena-idle.js:9-218@396
            Repeat --pair for each range.
            @auto: find <srcStart> as the source line where the first 3 lines of the range match
            (used only when there is exactly one such place; otherwise the candidates are listed).
  --show    how many differing lines to print per range (default 5)
  --ignore-export
            a line that differs only by a leading "export " (not "export default") counts as the same: a
            declaration moved to a shared file is exported there (let x → export let x). Such lines are counted
            and shown as "only by export"; everything else on the line must still be the same
  --root    folder the paths are relative to (default: the current folder)

Exit code: 0 when every range is the same, 1 when a range differs or is out of the file, 2 on bad arguments.`;

function args(argv) {
  const o = { src: null, rev: null, pairs: [], show: 5, root: process.cwd(), ignoreExport: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => { if (i + 1 >= argv.length) { console.error(`${a} needs a value`); process.exit(2); } return argv[++i]; };
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--ignore-export') o.ignoreExport = true;
    else if (a === '--src') o.src = take();
    else if (a === '--rev') o.rev = take();
    else if (a === '--show') {
      o.show = Number(take());
      if (!Number.isInteger(o.show) || o.show < 0) { console.error('--show must be a non-negative integer'); process.exit(2); }
    } else if (a === '--root') o.root = take();
    else if (a === '--pair') {
      const s = take();
      const m = s.match(/^(.+):(\d+)-(\d+)@(\d+|auto)$/);
      if (!m || +m[2] < 1 || +m[3] < +m[2] || (m[4] !== 'auto' && +m[4] < 1)) {
        console.error(`bad --pair "${s}": use <target>:<from>-<to>@<srcStart|auto> (1-based line numbers)`);
        process.exit(2);
      }
      o.pairs.push({ target: m[1], from: +m[2], to: +m[3], at: m[4] === 'auto' ? 'auto' : +m[4] });
    } else { console.error(`unknown argument: ${a}`); process.exit(2); }
  }
  return o;
}

// Split on LF only and keep each line's CR, so CR differences show up as differences.
function lines(text) { const l = text.split('\n'); if (l[l.length - 1] === '') l.pop(); return l; }
const U_ESC = /\\u[0-9A-Fa-f{]/;     // a real \u escape
const U_BROKEN = /\/\/u[0-9A-Fa-f{]/; // the "//u" form: a \u that turned into a comment
function stats(ls) {
  let cr = 0, esc = [], broken = [];
  ls.forEach((x, i) => {
    if (x.endsWith('\r')) cr++;
    if (U_ESC.test(x)) esc.push(i);
    if (U_BROKEN.test(x)) broken.push(i);
  });
  return { lf: ls.length, cr, esc, broken };
}
const show = (s) => JSON.stringify(s.length > 110 ? s.slice(0, 110) + '…' : s);
const nums = (idx, base) => idx.length ? idx.slice(0, 8).map((i) => i + base).join(',') + (idx.length > 8 ? ',…' : '') : '-';

const o = args(process.argv.slice(2));
if (o.help) { console.log(HELP); process.exit(0); }
if (!o.src || !o.pairs.length) { console.error('need --src and at least one --pair (see --help)'); process.exit(2); }
// --ignore-export: the line without a leading "export " (its indentation and the rest kept)
const norm = (s) => (o.ignoreExport ? s.replace(/^(\s*)export\s+(?!default\b)/, '$1') : s);

let srcText;
try {
  if (o.rev) srcText = execFileSync('git', ['show', `${o.rev}:${o.src.replace(/\\/g, '/')}`], { cwd: o.root, encoding: 'utf8', maxBuffer: 64 << 20 });
  else srcText = readFileSync(resolve(o.root, o.src), 'utf8');
} catch (e) {
  console.error(`cannot read ${o.rev ? `${o.rev}:` : ''}${o.src}: ${String(e.message || e).split('\n')[0]}`);
  process.exit(2);
}
const src = lines(srcText);
const srcName = o.rev ? `${o.rev}:${o.src}` : o.src;
console.log(`source ${srcName}: ${src.length} lines`);

let bad = 0;
const rows = [];
for (const p of o.pairs) {
  let tText;
  try { tText = readFileSync(resolve(o.root, p.target), 'utf8'); }
  catch (e) { console.error(`cannot read ${p.target}: ${e.code || e.message}`); process.exit(2); }
  const t = lines(tText);
  const n = p.to - p.from + 1;
  if (p.at === 'auto') {
    const k = Math.min(3, n), head = t.slice(p.from - 1, p.from - 1 + k);
    const hits = [];
    for (let j = 0; j + k <= src.length; j++) if (head.every((x, q) => norm(x) === norm(src[j + q]))) hits.push(j + 1);
    if (hits.length !== 1) {
      bad++;
      console.log(`\nFAIL ${p.target}:${p.from}-${p.to} @auto: ${hits.length} places in the source match the first ${k} lines${hits.length ? ` (${hits.slice(0, 10).join(', ')})` : ''}; give @<srcStart>`);
      rows.push([`${p.target}:${p.from}-${p.to} <- auto`, n, 'NO START', ...(o.ignoreExport ? ['-'] : []), '-', '-', '-']);
      continue;
    }
    p.at = hits[0];
    console.log(`\n@auto: ${p.target}:${p.from} starts at source line ${p.at} (offset ${p.at - p.from})`);
  }
  const label = `${p.target}:${p.from}-${p.to} <- ${p.at}-${p.at + n - 1}`;
  if (n < 1 || p.to > t.length || p.at + n - 1 > src.length) {
    bad++;
    console.log(`\nFAIL ${label}: out of the file (target has ${t.length} lines, source ${src.length})`);
    rows.push([label, n, 'OUT', ...(o.ignoreExport ? ['-'] : []), '-', '-', '-']);
    continue;
  }
  const A = t.slice(p.from - 1, p.to), B = src.slice(p.at - 1, p.at - 1 + n);
  const diffs = [];
  const exportOnly = [];
  for (let i = 0; i < n; i++) {
    if (A[i] === B[i]) continue;
    if (norm(A[i]) === norm(B[i])) exportOnly.push(i);
    else diffs.push(i);
  }
  const sa = stats(A), sb = stats(B);
  const crOk = sa.cr === sb.cr && sa.lf === sb.lf;
  const escOk = sa.esc.length === sb.esc.length && sa.broken.length === sb.broken.length;
  const ok = !diffs.length && crOk && escOk;
  if (!ok) bad++;
  console.log(`\n${ok ? 'ok  ' : 'FAIL'} ${label}: ${n} lines, ${diffs.length} differ${o.ignoreExport ? `, ${exportOnly.length} only by a leading "export " (not counted)` : ''}`);
  if (exportOnly.length) console.log(`     only by export: target ${nums(exportOnly, p.from)}`);
  console.log(`     LF ${sa.lf} / ${sb.lf}   CR ${sa.cr} / ${sb.cr}   (target / source)${crOk ? '' : '   <- differs'}`);
  console.log(`     \\u lines  target ${nums(sa.esc, p.from)}  source ${nums(sb.esc, p.at)}${sa.esc.length === sb.esc.length ? '' : '   <- count differs'}`);
  console.log(`     //u lines target ${nums(sa.broken, p.from)}  source ${nums(sb.broken, p.at)}${sa.broken.length === sb.broken.length ? '' : '   <- count differs'}`);
  for (const i of diffs.slice(0, o.show)) {
    console.log(`     t:${p.from + i} ${show(A[i])}`);
    console.log(`     s:${p.at + i} ${show(B[i])}`);
  }
  if (diffs.length > o.show) console.log(`     … ${diffs.length - o.show} more`);
  rows.push([label, n, diffs.length, ...(o.ignoreExport ? [exportOnly.length] : []), `${sa.cr}/${sb.cr}`, `${sa.esc.length}/${sb.esc.length}`, `${sa.broken.length}/${sb.broken.length}`]);
}

console.log(`\n| range (target <- source) | lines | differ |${o.ignoreExport ? ' only export |' : ''} CR t/s | \\u t/s | //u t/s |`);
console.log(`|---|---|---|${o.ignoreExport ? '---|' : ''}---|---|---|`);
for (const r of rows) console.log(`| ${r.join(' | ')} |`);
console.log(bad ? `\nFAIL: ${bad} of ${o.pairs.length} range(s) differ. Report the line numbers; do not fix here.` : `\nok: all ${o.pairs.length} range(s) are the same as the source (move only).`);
process.exit(bad ? 1 : 0);
