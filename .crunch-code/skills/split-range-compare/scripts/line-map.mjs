#!/usr/bin/env node
// Read-only: map the line ranges that were moved out of a big file to the lines of the new file(s).
// Every source line in the given ranges is matched to one target line (longest common runs first, then the lines next
// to a matched run, then lines that occur once on both sides). It prints, per source range, the target ranges
// (boss-ui.js:a-b <- c-d), marks the target lines that only gained a leading "export " (or are export lines that exist
// only in the target) as "export added", lists target lines that came from nowhere in the ranges, and stops with the
// line numbers of every source line that has no target line. It also prints the --pair arguments for range-compare.mjs.
// Nothing is written. git runs through execFile (no shell).
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const HELP = `node <skill>/scripts/line-map.mjs --src <file> [--rev <commit>] --range <from>-<to> [--range ...] --to <file>[:<from>-<to>] [--to ...] [options]

  --src            the file the lines came from (for example web/js/main.js)
  --rev            read --src from this commit (git show <rev>:<src>), usually HEAD when the
                   working tree has already lost the moved lines
  --range          one moved range of the source file, for example 4534-4852. Repeat for each range.
  --to             a file the lines went to (working tree), optionally only some of its lines
                   (web/js/boss-ui.js:30-336). Repeat for each file.
  --ignore-indent  compare lines without their leading spaces (code moved into a function).
                   Lines whose indentation changed are counted as "indent changed".
  --min-run N      shortest run matched in the first pass (default 3)
  --show N         how many lines to print per list (default 10)
  --root           folder the paths are relative to (default: the current folder)

A line counts as the same when it is equal after removing the CR and trailing spaces. A target line that only adds a
leading "export " (not "export default") to the source line is matched and marked "export added".
Blank source lines without a target line are listed but do not fail.

Exit code: 0 when every non-blank source line in the ranges has a target line, 1 when some do not,
2 on bad arguments.`;

function args(argv) {
  const o = { src: null, rev: null, ranges: [], to: [], ignoreIndent: false, minRun: 3, show: 10, root: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => { if (i + 1 >= argv.length) { console.error(`${a} needs a value`); process.exit(2); } return argv[++i]; };
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--src') o.src = take();
    else if (a === '--rev') o.rev = take();
    else if (a === '--ignore-indent') o.ignoreIndent = true;
    else if (a === '--min-run') o.minRun = Math.max(1, Number(take()) || 3);
    else if (a === '--show') {
      o.show = Number(take());
      if (!Number.isInteger(o.show) || o.show < 0) { console.error('--show must be a non-negative integer'); process.exit(2); }
    } else if (a === '--root') o.root = take();
    else if (a === '--range') {
      const s = take();
      const m = s.match(/^(\d+)-(\d+)$/);
      if (!m || +m[1] < 1 || +m[1] > +m[2]) { console.error(`bad --range "${s}": use <from>-<to> (1-based)`); process.exit(2); }
      o.ranges.push({ from: +m[1], to: +m[2] });
    } else if (a === '--to') {
      const s = take();
      const m = s.match(/^(.+):(\d+)-(\d+)$/);
      if (m && (+m[2] < 1 || +m[2] > +m[3])) { console.error(`bad --to range "${s}": use 1-based <from>-<to>`); process.exit(2); }
      o.to.push(m ? { file: m[1], from: +m[2], to: +m[3] } : { file: s, from: 1, to: Infinity });
    } else { console.error(`unknown argument: ${a}`); process.exit(2); }
  }
  return o;
}

const o = args(process.argv.slice(2));
if (o.help) { console.log(HELP); process.exit(0); }
if (!o.src || !o.ranges.length || !o.to.length) { console.error('need --src, at least one --range and one --to (see --help)'); process.exit(2); }

const split = (text) => { const l = text.split('\n'); if (l[l.length - 1] === '') l.pop(); return l; };
const EXPORT = /^(\s*)export\s+(?!default\b)/;
const base = (s) => { let x = s.replace(/\r$/, '').replace(/\s+$/, ''); if (o.ignoreIndent) x = x.replace(/^\s+/, ''); return x; };
const noExport = (s) => base(s.replace(EXPORT, '$1'));
const indentOf = (s) => s.match(/^\s*/)[0];
const show = (s) => JSON.stringify((s = s.replace(/\r$/, '')).length > 100 ? s.slice(0, 100) + '…' : s);
// 4534,4535,4536,4540 -> "4534-4536,4540"
function spans(nums) {
  const out = [];
  for (const n of nums) { const l = out[out.length - 1]; if (l && n === l[1] + 1) l[1] = n; else out.push([n, n]); }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',');
}

let srcText;
try {
  srcText = o.rev
    ? execFileSync('git', ['show', `${o.rev}:${o.src.replace(/\\/g, '/')}`], { cwd: o.root, encoding: 'utf8', maxBuffer: 64 << 20 })
    : readFileSync(resolve(o.root, o.src), 'utf8');
} catch (e) { console.error(`cannot read ${o.rev ? o.rev + ':' : ''}${o.src}: ${String(e.message).split('\n')[0]}`); process.exit(2); }
const srcAll = split(srcText);

// S: the source lines of the ranges. T: the target lines, all files in one array.
const S = [];
o.ranges.forEach((r, ri) => {
  if (r.to > srcAll.length) { console.error(`--range ${r.from}-${r.to} is past the end of the source (${srcAll.length} lines)`); process.exit(2); }
  for (let n = r.from; n <= r.to; n++) S.push({ n, ri, raw: srcAll[n - 1], key: noExport(srcAll[n - 1]), t: -1 });
});
const T = [];
const inRange = new Set(S.map((s) => s.n));
for (const [fi, f] of o.to.entries()) {
  let ls;
  try { ls = split(readFileSync(resolve(o.root, f.file), 'utf8')); } catch (e) { console.error(`cannot read ${f.file}: ${e.code || e.message}`); process.exit(2); }
  const to = Math.min(f.to, ls.length);
  for (let n = f.from; n <= to; n++) T.push({ fi, file: f.file, n, raw: ls[n - 1], key: noExport(ls[n - 1]), s: -1 });
}

S.forEach((x, i) => { x.i = i; });
T.forEach((x, j) => { x.j = j; });
const byKey = new Map();
T.forEach((x, j) => { if (!byKey.has(x.key)) byKey.set(x.key, []); byKey.get(x.key).push(j); });
const nextS = (i) => i + 1 < S.length && S[i + 1].ri === S[i].ri && S[i + 1].n === S[i].n + 1;
const nextT = (j) => j + 1 < T.length && T[j + 1].fi === T[j].fi && T[j + 1].n === T[j].n + 1;
const link = (i, j) => { S[i].t = j; T[j].s = i; };

// pass 1: the longest common run of free lines, again and again, while it is at least --min-run long
for (;;) {
  let best = null;
  for (let i = 0; i < S.length; i++) {
    if (S[i].t >= 0) continue;
    for (const j of byKey.get(S[i].key) || []) {
      if (T[j].s >= 0) continue;
      let len = 1;
      for (let a = i, b = j; nextS(a) && nextT(b) && S[a + 1].t < 0 && T[b + 1].s < 0 && S[a + 1].key === T[b + 1].key; a++, b++) len++;
      if (!best || len > best.len) best = { i, j, len };
    }
  }
  if (!best || best.len < o.minRun) break;
  for (let k = 0; k < best.len; k++) link(best.i + k, best.j + k);
}
// pass 2: grow every matched run by the equal free lines next to it (short lines such as "}" and blank lines)
for (let changed = true; changed;) {
  changed = false;
  for (let i = 0; i < S.length; i++) {
    if (S[i].t < 0) continue;
    const j = S[i].t;
    if (nextS(i) && nextT(j) && S[i + 1].t < 0 && T[j + 1].s < 0 && S[i + 1].key === T[j + 1].key) { link(i + 1, j + 1); changed = true; }
    if (i > 0 && j > 0 && nextS(i - 1) && nextT(j - 1) && S[i - 1].t < 0 && T[j - 1].s < 0 && S[i - 1].key === T[j - 1].key) { link(i - 1, j - 1); changed = true; }
  }
}
// pass 3: a non-blank line that is free once on each side
const freeT = new Map();
T.forEach((x, j) => { if (x.s < 0 && x.key.trim()) freeT.set(x.key, freeT.has(x.key) ? -1 : j); });
const freeS = new Map();
S.forEach((x, i) => { if (x.t < 0 && x.key.trim()) freeS.set(x.key, freeS.has(x.key) ? -1 : i); });
for (const [k, i] of freeS) { const j = freeT.get(k); if (i >= 0 && j >= 0) link(i, j); }

const exportAdded = (j) => T[j].s >= 0 && EXPORT.test(T[j].raw) && !EXPORT.test(S[T[j].s].raw);
const indentChanged = (j) => o.ignoreIndent && T[j].s >= 0 && indentOf(T[j].raw.replace(EXPORT, '$1')) !== indentOf(S[T[j].s].raw.replace(EXPORT, '$1'));

console.log(`source ${o.rev ? o.rev + ':' : ''}${o.src}: ${srcAll.length} lines; ranges ${o.ranges.map((r) => `${r.from}-${r.to}`).join(', ')} (${S.length} lines)`);
console.log(`targets ${o.to.map((f) => f.file + (f.to === Infinity ? '' : `:${f.from}-${f.to}`)).join(', ')} (${T.length} lines)${o.ignoreIndent ? '; leading spaces ignored' : ''}`);

// blocks: source and target both continue line by line in the same file
const blocks = [];
for (let i = 0; i < S.length; i++) {
  const j = S[i].t;
  if (j < 0) continue;
  const b = blocks[blocks.length - 1];
  if (b && b.ri === S[i].ri && b.sTo === S[i].n - 1 && b.fi === T[j].fi && b.tTo === T[j].n - 1) { b.sTo = S[i].n; b.tTo = T[j].n; b.js.push(j); }
  else blocks.push({ ri: S[i].ri, fi: T[j].fi, file: T[j].file, sFrom: S[i].n, sTo: S[i].n, tFrom: T[j].n, tTo: T[j].n, js: [j] });
}

// for an unmatched source line: the free target line at the same place (after the target of the line before it, or
// before the target of the line after it). It is most likely the same line, changed during the move.
const near = new Map(); // source index -> target index
const nearOf = new Set();
S.forEach((s, i) => {
  if (s.t >= 0 || !s.key.trim()) return;
  let j = -1;
  if (i > 0 && nextS(i - 1) && S[i - 1].t >= 0 && nextT(S[i - 1].t)) j = S[i - 1].t + 1;
  if ((j < 0 || T[j].s >= 0) && nextS(i) && S[i + 1].t > 0 && T[S[i + 1].t - 1].fi === T[S[i + 1].t].fi) j = S[i + 1].t - 1;
  if (j >= 0 && T[j].s < 0 && T[j].key.trim() && !nearOf.has(j)) { near.set(i, j); nearOf.add(j); }
});

let failed = 0;
const pairs = [];
o.ranges.forEach((r, ri) => {
  const mine = S.filter((s) => s.ri === ri);
  const miss = mine.filter((s) => s.t < 0);
  const missHard = miss.filter((s) => s.key.trim());
  console.log(`\nrange ${r.from}-${r.to}: ${mine.length} lines, ${mine.length - miss.length} mapped, ${missHard.length} unmatched${miss.length > missHard.length ? `, ${miss.length - missHard.length} blank unmatched (not counted)` : ''}`);
  for (const b of blocks.filter((x) => x.ri === ri)) {
    const ex = b.js.filter(exportAdded).map((j) => T[j].n);
    const ind = b.js.filter(indentChanged).length;
    console.log(`  ${b.file}:${b.tFrom}-${b.tTo} <- ${b.sFrom}-${b.sTo}${ex.length ? `   export added: ${spans(ex)}` : ''}${ind ? `   indent changed: ${ind}` : ''}`);
    pairs.push({ arg: `--pair ${b.file}:${b.tFrom}-${b.tTo}@${b.sFrom}`, indent: ind > 0 });
  }
  if (missHard.length) {
    failed += missHard.length;
    console.log(`  UNMATCHED source lines: ${spans(missHard.map((s) => s.n))}`);
    for (const s of missHard.slice(0, o.show)) {
      console.log(`    s:${s.n} ${show(s.raw)}`);
      const j = near.get(s.i);
      if (j !== undefined) console.log(`      changed? ${T[j].file}:${T[j].n} ${show(T[j].raw)}`);
    }
    if (missHard.length > o.show) console.log(`    … ${missHard.length - o.show} more`);
  }
  if (miss.length > missHard.length) console.log(`  blank unmatched: ${spans(miss.filter((s) => !s.key.trim()).map((s) => s.n))}`);
});

// target lines that no source line in the ranges maps to
const srcOutside = new Map();
srcAll.forEach((l, k) => { if (!inRange.has(k + 1)) { const key = noExport(l); if (key.trim().length > 3 && !srcOutside.has(key)) srcOutside.set(key, k + 1); } });
const kind = (x) => {
  const s = x.raw.trim();
  if (!s) return 'blank';
  if (nearOf.has(x.j)) return 'changed?';
  if (/^import\b/.test(s)) return 'import';
  if (/^export\b/.test(s)) return 'export added';
  if (/^(\/\/|\/\*|\*)/.test(s)) return 'comment';
  return 'other';
};
const extra = T.filter((x) => x.s < 0);
console.log(`\ntarget lines not from the ranges: ${extra.length}`);
for (const [fi, f] of o.to.entries()) {
  const mine = extra.filter((x) => x.fi === fi);
  if (!mine.length) continue;
  const counts = {};
  for (const x of mine) counts[kind(x)] = (counts[kind(x)] || 0) + 1;
  console.log(`  ${f.file}: ${spans(mine.map((x) => x.n))}  (${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  const ex = mine.filter((x) => kind(x) === 'export added');
  if (ex.length) console.log(`    export added (line only in the target): ${spans(ex.map((x) => x.n))}`);
  const outside = mine.filter((x) => kind(x) !== 'blank' && kind(x) !== 'comment' && srcOutside.has(x.key));
  if (outside.length) {
    console.log(`    ${outside.length} of them are in the source outside the ranges (check the ranges):`);
    for (const x of outside.slice(0, o.show)) console.log(`      t:${x.n} = s:${srcOutside.get(x.key)} ${show(x.raw)}`);
    if (outside.length > o.show) console.log(`      … ${outside.length - o.show} more`);
  }
  const other = mine.filter((x) => kind(x) === 'other' && !srcOutside.has(x.key));
  for (const x of other.slice(0, o.show)) console.log(`    t:${x.n} ${show(x.raw)}`);
  if (other.length > o.show) console.log(`    … ${other.length - o.show} more "other" lines`);
}

const allEx = T.map((_, j) => j).filter(exportAdded);
console.log(`\nexport added on moved lines: ${allEx.length}${allEx.length ? ' (' + o.to.map((f) => { const n = allEx.filter((j) => T[j].file === f.file).map((j) => T[j].n); return n.length ? `${f.file} ${spans(n)}` : ''; }).filter(Boolean).join('; ') + ')' : ''}`);
const same = pairs.filter((p) => !p.indent), moved = pairs.filter((p) => p.indent);
console.log(`\nfor range-compare.mjs (add --ignore-export when export was added):\n  ${same.map((p) => p.arg).join(' ') || '-'}`);
if (moved.length) console.log(`  not for range-compare.mjs (indentation changed, every line would differ): ${moved.length} range(s)`);
console.log(failed
  ? `\nFAIL: ${failed} non-blank source line(s) have no target line (listed above as UNMATCHED). Report them; do not fix here.`
  : `\nok: every non-blank source line in the ranges has a target line.`);
process.exit(failed ? 1 : 0);
