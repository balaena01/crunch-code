#!/usr/bin/env node
// Compare the website copy (site/) with the manual (docs/guide, README) and the commits since a base.
// Read-only: runs git with execFile and reads files. Prints four sections:
//   COMMITS     commits since the base that touch app code or the guide (what the site may need to say)
//   NOT-ON-SITE screen/feature words from those commit subjects that site/ never mentions
//   SITE-ONLY   upper-case screen words on site/ that the guide, README and web/js/locales never use
//   NUMBER      "<number> <counter> <noun>" on site/ where the guide/README uses another number for the same noun
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(`usage: node site-drift.mjs [--since <commit>] [--repo <dir>] [--section commits|missing|siteonly|numbers]

Compares site/ (index.html, main.js, changelog.json) with docs/guide/*.md, README.md, README.ja.md
and the git log since <commit>. Changes nothing.

  --since <commit>  base commit (default: the last commit that touched site/)
  --repo <dir>      repository folder (default: current folder)
  --section <name>  print only one section

Lines look like:  KIND  file:line  word  | context`);
  process.exit(0);
}
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
const repo = path.resolve(opt('--repo', '.'));
const only = opt('--section', null);
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const read = (rel) => { try { return fs.readFileSync(path.join(repo, rel), 'utf8'); } catch { return ''; } };
const listDir = (rel, ext) => { try { return fs.readdirSync(path.join(repo, rel)).filter((f) => f.endsWith(ext)).map((f) => `${rel}/${f}`); } catch { return []; } };

let since = opt('--since', null);
if (!since) since = git('log', '-1', '--format=%h', '--', 'site/');
if (!since) { console.error('no commit touched site/; pass --since <commit>'); process.exit(2); }
try { git('rev-parse', '--verify', `${since}^{commit}`); } catch { console.error(`unknown commit: ${since}`); process.exit(2); }

const SITE = ['site/index.html', 'site/main.js', 'site/changelog.json'];
const GUIDE = [...listDir('docs/guide', '.md'), 'README.md', 'README.ja.md'];
const REF = [...GUIDE, ...listDir('docs/en/guide', '.md'), ...listDir('web/js/locales', '.js')];
const lines = (files) => files.flatMap((f) => read(f).split(/\r?\n/).map((t, i) => ({ f, n: i + 1, t })));
const siteLines = lines(SITE).filter((l) => !/^\s*const ICONS\s*=/.test(l.t)); // skip the pixel icon data
const siteText = siteLines.map((l) => l.t).join('\n');
const refText = lines(REF).map((l) => l.t).join('\n');
const guideLines = lines(GUIDE);
const cut = (s, n = 90) => { s = s.trim().replace(/\s+/g, ' '); return s.length > n ? s.slice(0, n) + '…' : s; };
const has = (text, w) => new RegExp(`(^|[^A-Za-z0-9_])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_])`).test(text);
const section = (key, title) => { if (only && only !== key) return false; console.log(`\n== ${title}`); return true; };

// screen words: ALL-CAPS runs (BOSS QUEUE, TELL NOW) and CamelCase names (GameMaster, Temml)
const COMMON = new Set(['CI', 'OK', 'API', 'JSON', 'HTML', 'CSS', 'URL', 'UI', 'LOG', 'MCP', 'ACP', 'CLI', 'PC', 'EN', 'JA', 'ID', 'NOW', 'ON', 'OFF', 'README', 'TODO', 'SVG', 'PNG', 'HTTP', 'MIT', 'WSL', 'JS', 'SDK']);
const words = (s) => {
  const out = new Set();
  for (const m of s.matchAll(/\b[A-Z][A-Z0-9']+(?: [A-Z][A-Z0-9']+)*\b/g)) if (m[0].length >= 3 && !COMMON.has(m[0])) out.add(m[0]);
  for (const m of s.matchAll(/\b[A-Z][a-z]+[A-Z][A-Za-z]+\b/g)) out.add(m[0]);
  return out;
};

// 1. commits
const log = git('log', `${since}..HEAD`, '--no-merges', '--format=%h\t%ad\t%s', '--date=short');
const commits = [];
for (const row of log ? log.split('\n') : []) {
  const [h, d, s] = row.split('\t');
  const files = git('show', '--name-only', '--format=', h).split('\n').filter(Boolean);
  const app = files.filter((f) => /^(web|server|docs\/guide)\//.test(f) || f === 'README.md');
  if (!app.length) continue;
  commits.push({ h, d, s, guide: files.some((f) => f.startsWith('docs/guide/')) });
}
if (section('commits', `COMMITS since ${since} that touch web/ server/ docs/guide/ README.md (${commits.length})`)) {
  for (const c of commits) console.log(`COMMIT  ${c.h} ${c.d} ${c.guide ? '[guide]' : '       '} ${cut(c.s, 100)}`);
}

// 2. words from those commits that site/ never uses
if (section('missing', 'NOT-ON-SITE: words in commit subjects that site/ does not mention')) {
  const seen = new Map();
  for (const c of commits) for (const w of words(c.s)) if (!has(siteText, w) && !seen.has(w)) seen.set(w, c);
  for (const [w, c] of seen) console.log(`NOT-ON-SITE  ${w}  | ${c.h} ${cut(c.s, 80)}`);
  if (!seen.size) console.log('(none)');
}

// 3. upper-case words on site/ that the app's own docs and locales never use
if (section('siteonly', 'SITE-ONLY: screen words on site/ missing from docs/guide, README, docs/en/guide, web/js/locales')) {
  const done = new Set();
  const refLower = refText.toLowerCase();
  for (const l of siteLines) {
    if (/^\s*(\/\/|\*)/.test(l.t)) continue;
    // in main.js only the text inside quotes is copy; names like const ROWS are code
    const text = l.f.endsWith('.js') ? [...l.t.matchAll(/'([^'\\]*)'|`([^`]*)`|"([^"\\]*)"/g)].map((m) => m[1] ?? m[2] ?? m[3]).join(' ') : l.t.replace(/<[^>]+>/g, ' ');
    for (const w of words(text)) {
      if (done.has(w) || has(refLower, w.toLowerCase())) continue;
      done.add(w);
      console.log(`SITE-ONLY  ${l.f}:${l.n}  ${w}  | ${cut(l.t)}`);
    }
  }
  if (!done.size) console.log('(none)');
}

// 4. numbers: "<n> <counter> <noun>" on site/ vs the same noun with another number in the guide
if (section('numbers', 'NUMBER: counts on site/ that differ from docs/guide or README')) {
  // key = a word near the number (before it, or the noun right after it) + the counter.
  // "試用の 11 個" and "試用（ACP）の 10 個" share the key 試用|個, so they are compared.
  const NUM = /(\d[\d,]*)\s*(個|種類|つ|本|件|回|人|agents?|harness(?:es)?|skills?|items?|tools?|languages?|steps?|stages?|colou?rs?)(?![a-z])/gi;
  const TOK = /[A-Za-z]{3,}|[゠-ヿ]{2,}|[一-鿿]{2,}/g;
  const keys = (t, m) => {
    const before = t.slice(Math.max(0, m.index - 10), m.index);
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 10);
    const toks = [...before.matchAll(TOK)].map((x) => x[0]).slice(-2);
    const next = after.match(/^\s*の?\s*([A-Za-z]{3,}|[゠-ヿ]{2,}|[一-鿿]{2,})/);
    if (next) toks.push(next[1]);
    const unit = m[2].toLowerCase().replace(/(es|s)$/, '');
    return toks.filter((x) => !/^(the|and|for|with|more|than|from|ほか|この|その)$/i.test(x)).map((x) => `${x.toLowerCase()}|${unit}`);
  };
  const index = new Map(); // key -> [{val, f, n, t}]
  for (const l of guideLines) for (const m of l.t.matchAll(NUM)) if (Number(m[1].replace(/,/g, '')) >= 3) for (const k of keys(l.t, m)) {
    if (!index.has(k)) index.set(k, []);
    index.get(k).push({ val: m[1].replace(/,/g, ''), ...l });
  }
  let count = 0;
  const shown = new Set();
  // changelog.json is history: an old day's count was true on that day, so it is not compared.
  // 1 and 2 are too common ("1つの目標") to say anything.
  for (const l of siteLines) for (const m of l.t.matchAll(NUM)) {
    if (l.f.endsWith('changelog.json')) continue;
    const val = m[1].replace(/,/g, '');
    if (Number(val) < 3) continue;
    for (const k of keys(l.t, m)) {
      const all = index.get(k) || [];
      if (!all.length || all.some((g) => g.val === val)) continue;
      const g = all[0];
      const id = `${l.f}:${l.n}:${val}:${g.val}`;
      if (shown.has(id)) continue;
      shown.add(id); count++;
      console.log(`NUMBER  ${l.f}:${l.n}  "${m[0]}" (${k.split('|')[0]})  vs ${g.f}:${g.n} ${g.val}  | ${cut(l.t, 60)}  || ${cut(g.t, 60)}`);
    }
  }
  if (!count) console.log('(none)');
}
