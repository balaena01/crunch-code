#!/usr/bin/env node
// Lists every place that names GameMaster's tools, with the count each place holds now and the count it should hold.
// Reads only. Run from the repository root (or pass --root).
import fs from 'node:fs';
import path from 'node:path';

const HELP = `usage: node <skill>/scripts/gm-tool-touchpoints.mjs [--like <tool>] [--tool <new_tool>] [--root <repo>] [--json]

Reads the tool definitions (server/gm/tools.js DEFS + server/gm/studio.js STUDIO_DEFS) and checks
that every other place agrees with them:
  handlers in tools.js/studio.js, scripts/lib/gm-checks.mjs (NAMES.size, MCP_TOOLS.length, "N tools",
  the reads list), web/js/gm.js (GM_TOOLS, DEFERRABLE), web/js/locales/gmaster.js (gmaster.tool.* ja/en,
  gmaster.ask.* ja/en), docs/guide/gamemaster.md and docs/en/guide/gamemaster.md (the count and the names),
  server/gm/mock.js and server/gm/prompts.js (named or not), docs/architecture.md (its count).

  --like <tool>   also list every line that names this existing tool (the lines to copy), e.g. party_read
  --tool <name>   also say, file by file, whether the new tool is named there yet
  --root <repo>   repository folder (default: the current folder)
  --json          print the rows as JSON

Exit code: 0 when no row is MISMATCH, 1 otherwise, 2 on usage error. Changes no file.`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(0); }
const die = (msg) => { console.error(`gm-tool-touchpoints: ${msg}`); process.exit(2); };
const opts = {};
let asJson = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--json') { asJson = true; continue; }
  if (a === '--root' || a === '--like' || a === '--tool') {
    const v = args[++i];
    if (v === undefined || v.startsWith('-')) die(`missing value for ${a}`);
    opts[a] = v;
    continue;
  }
  die(`unknown option or argument: ${a} (see --help)`);
}
const root = path.resolve(opts['--root'] || '.');
const like = opts['--like'] || null;
const tool = opts['--tool'] || null;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const read = (rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } };
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
const findLine = (text, re) => { const m = re.exec(text); return m ? { m, line: lineOf(text, m.index) } : null; };

const TOOLS = 'server/gm/tools.js', STUDIO = 'server/gm/studio.js';
const toolsJs = read(TOOLS), studioJs = read(STUDIO);
if (!toolsJs) { console.error(`not found: ${path.join(root, TOOLS)} (run from the repository root or pass --root)`); process.exit(2); }

const defsOf = (text) => [...(text || '').matchAll(/^\s*\{ name: '([a-z_]+)', level: '([a-z]+)'/gm)].map((m) => ({ name: m[1], level: m[2], line: lineOf(text, m.index) }));
const mainDefs = defsOf(toolsJs), studioDefs = defsOf(studioJs);
const defs = [...mainDefs, ...studioDefs];
const names = defs.map((d) => d.name);
const N = names.length;
const reads = defs.filter((d) => d.level === 'read').map((d) => d.name);

const rows = [];
const row = (check, where, now, want, ok) => rows.push({ check, where, now: String(now), want: String(want), state: ok === null ? 'INFO' : ok ? 'OK' : 'MISMATCH' });
const missing = (list, have) => list.filter((n) => !have.has(n));
const fmtMissing = (ms) => (ms.length ? `missing: ${ms.join(', ')}` : 'all');

row('definitions (DEFS + STUDIO_DEFS)', `${TOOLS} / ${STUDIO}`, `${mainDefs.length} + ${studioDefs.length} = ${N}`, N, null);
const dup = names.filter((n, i) => names.indexOf(n) !== i);
if (dup.length) row('duplicate names', TOOLS, dup.join(', '), 'none', false);

// handlers: "    name: async" in tools.js and studio.js
const handlers = new Set([...`${toolsJs}\n${studioJs || ''}`.matchAll(/^\s{4}([a-z_]+): async/gm)].map((m) => m[1]));
row('handlers (name: async)', `${TOOLS} / ${STUDIO}`, `${names.filter((n) => handlers.has(n)).length}/${N}`, `${N}/${N}`, missing(names, handlers).length === 0);
if (missing(names, handlers).length) rows[rows.length - 1].now += ` (${fmtMissing(missing(names, handlers))})`;

// scripts/lib/gm-checks.mjs
const CHK = 'scripts/lib/gm-checks.mjs', chk = read(CHK);
if (chk) {
  for (const [label, re] of [['T.NAMES.size === N', /T\.NAMES\.size === (\d+)/], ['T.MCP_TOOLS.length === N', /T\.MCP_TOOLS\.length === (\d+)/], ['`N tools` (message)', /`(\d+) tools;/]]) {
    const f = findLine(chk, re);
    row(label, f ? `${CHK}:${f.line}` : CHK, f ? f.m[1] : 'not found', N, f ? Number(f.m[1]) === N : false);
  }
  const f = findLine(chk, /const reads = \[([^\]]*)\]/);
  if (f) {
    const listed = new Set([...f.m[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
    const ms = missing(reads, listed);
    const extra = [...listed].filter((n) => !reads.includes(n));
    row('reads list (level read)', `${CHK}:${f.line}`, `${listed.size}${ms.length ? ` (${fmtMissing(ms)})` : ''}${extra.length ? ` (not read: ${extra.join(', ')})` : ''}`, reads.length, ms.length === 0 && extra.length === 0);
  } else row('reads list (level read)', CHK, 'not found', reads.length, false);
}

// web/js/gm.js GM_TOOLS and DEFERRABLE
const GMJS = 'web/js/gm.js', gmjs = read(GMJS);
const dangers = defs.filter((d) => d.level === 'danger').map((d) => d.name);
const deferrable = new Set();
if (gmjs) {
  const f = findLine(gmjs, /GM_TOOLS = new Set\(\[([^\]]*)\]/);
  const set = new Set(f ? [...f.m[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]) : []);
  const ms = missing(names, set);
  const extra = [...set].filter((n) => !names.includes(n));
  row('GM_TOOLS (screen)', f ? `${GMJS}:${f.line}` : GMJS, `${set.size}${ms.length ? ` (${fmtMissing(ms)})` : ''}${extra.length ? ` (extra: ${extra.join(', ')})` : ''}`, N, f ? ms.length === 0 && extra.length === 0 : false);
  const df = findLine(gmjs, /DEFERRABLE = new Set\(\[([^\]]*)\]/);
  if (df) {
    for (const m of df.m[1].matchAll(/'([a-z_]+)'/g)) deferrable.add(m[1]);
    const msD = missing(dangers, deferrable);
    const extraD = [...deferrable].filter((n) => !names.includes(n));
    row('DEFERRABLE (danger tools)', `${GMJS}:${df.line}`, `${deferrable.size}${msD.length ? ` (${fmtMissing(msD)})` : ''}${extraD.length ? ` (extra: ${extraD.join(', ')})` : ''}`, `includes all ${dangers.length} danger`, msD.length === 0 && extraD.length === 0);
  } else row('DEFERRABLE (danger tools)', GMJS, 'not found', `includes all ${dangers.length} danger`, false);
}

// web/js/locales/gmaster.js: ja block, then en block
const LOC = 'web/js/locales/gmaster.js', loc = read(LOC);
if (loc) {
  const enAt = loc.search(/^ {2}en: \{/m);
  const blocks = { ja: enAt > 0 ? loc.slice(0, enAt) : loc, en: enAt > 0 ? loc.slice(enAt) : '' };
  const keyLine = (lang, key) => { const i = blocks[lang].indexOf(`'${key}'`); return i < 0 ? null : lineOf(loc, (lang === 'en' ? enAt : 0) + i); };
  for (const lang of ['ja', 'en']) {
    const have = new Set([...blocks[lang].matchAll(/'gmaster\.tool\.([a-z_]+)'/g)].map((m) => m[1]));
    const ms = missing(names, have);
    const extra = [...have].filter((n) => n !== 'deferred' && !names.includes(n));
    row(`gmaster.tool.* (${lang})`, LOC, `${names.length - ms.length}/${N}${ms.length ? ` (${fmtMissing(ms)})` : ''}${extra.length ? ` (extra: ${extra.join(', ')})` : ''}`, `${N}/${N}`, ms.length === 0 && extra.length === 0);
  }
  const askJa = new Set([...blocks.ja.matchAll(/'gmaster\.ask\.([a-z_]+)'/g)].map((m) => m[1]));
  const askEn = new Set([...blocks.en.matchAll(/'gmaster\.ask\.([a-z_]+)'/g)].map((m) => m[1]));
  const onlyOne = [...new Set([...askJa, ...askEn])].filter((n) => names.includes(n) && askJa.has(n) !== askEn.has(n));
  const missAskJa = [...deferrable].filter((n) => !askJa.has(n));
  const missAskEn = [...deferrable].filter((n) => !askEn.has(n));
  const askNotes = [
    onlyOne.length ? `only one language: ${onlyOne.join(', ')}` : '',
    missAskJa.length ? `missing ja for DEFERRABLE: ${missAskJa.join(', ')}` : '',
    missAskEn.length ? `missing en for DEFERRABLE: ${missAskEn.join(', ')}` : '',
  ].filter(Boolean);
  row('gmaster.ask.* (DEFERRABLE ja/en)', LOC, `ja ${askJa.size} · en ${askEn.size}${askNotes.length ? ` (${askNotes.join('; ')})` : ''}`, `ja = en & all ${deferrable.size} DEFERRABLE`, onlyOne.length === 0 && missAskJa.length === 0 && missAskEn.length === 0);
  if (like) {
    const k = keyLine('ja', `gmaster.ask.${like}`);
    row(`gmaster.ask.${like} exists`, k ? `${LOC}:${k}` : LOC, k ? 'yes' : 'no', '(copy it when the new tool has one too)', null);
  }
}

// the guide, ja and en
for (const [GUIDE, re] of [['docs/guide/gamemaster.md', /次の (\d+) 個/], ['docs/en/guide/gamemaster.md', /has the (\d+) tools/]]) {
  const g = read(GUIDE);
  if (!g) { row('guide count', GUIDE, 'file not found', N, false); continue; }
  const f = findLine(g, re);
  row('guide count', f ? `${GUIDE}:${f.line}` : GUIDE, f ? f.m[1] : 'not found', N, f ? Number(f.m[1]) === N : false);
  const ms = names.filter((n) => !new RegExp('`' + escRe(n) + '(?:`|\\b)').test(g));
  row('guide names (`name`)', GUIDE, `${N - ms.length}/${N}${ms.length ? ` (${fmtMissing(ms)})` : ''}`, `${N}/${N}`, ms.length === 0);
}

// named or not (not every tool needs these; INFO only)
for (const F of ['server/gm/mock.js', 'server/gm/prompts.js']) {
  const t = read(F);
  if (!t) continue;
  const ms = names.filter((n) => !new RegExp(`\\b${n}\\b`).test(t));
  row('named (info)', F, `${N - ms.length}/${N}`, ms.length ? `not named: ${ms.join(', ')}` : 'all', null);
}
const arch = read('docs/architecture.md');
if (arch) {
  const f = findLine(arch, /tools\.js（道具 (\d+) 個/);
  if (f) row('architecture count (info)', `docs/architecture.md:${f.line}`, f.m[1], `${mainDefs.length} (tools.js only) or ${N}`, null);
}

// --tool: where the new tool is named yet
const FILES = [TOOLS, STUDIO, 'server/gm/mock.js', 'server/gm/prompts.js', CHK, GMJS, LOC, 'docs/guide/gamemaster.md', 'docs/en/guide/gamemaster.md'];
const grepLines = (name) => {
  const out = [];
  for (const F of FILES) {
    const t = read(F);
    if (!t) continue;
    t.split('\n').forEach((l, i) => { if (new RegExp(`\\b${escRe(name)}\\b`).test(l)) out.push({ where: `${F}:${i + 1}`, text: l.trim().slice(0, 110) }); });
  }
  return out;
};

if (asJson) {
  console.log(JSON.stringify({ count: N, rows, like: like ? grepLines(like) : undefined, tool: tool ? FILES.map((F) => ({ file: F, named: grepLines(tool).some((x) => x.where.startsWith(F + ':')) })) : undefined }, null, 2));
} else {
  console.log(`GameMaster tools: ${N} (tools.js ${mainDefs.length} + studio.js ${studioDefs.length}), read level ${reads.length}\n`);
  for (const r of rows) console.log(`${r.state.padEnd(9)} ${r.check.padEnd(30)} ${r.where.padEnd(40)} now ${r.now} · want ${r.want}`);
  if (like) {
    console.log(`\nlines that name ${like} (the places to copy):`);
    const ls = grepLines(like);
    for (const x of ls) console.log(`  ${x.where.padEnd(42)} ${x.text}`);
    if (!ls.length) console.log('  (none: is the name right?)');
  }
  if (tool) {
    console.log(`\nnew tool ${tool}, named in:`);
    const ls = grepLines(tool);
    for (const F of FILES) if (read(F) !== null) console.log(`  ${ls.some((x) => x.where.startsWith(F + ':')) ? 'yes' : 'NO '}  ${F}`);
  }
}
process.exit(rows.some((r) => r.state === 'MISMATCH') ? 1 : 0);
