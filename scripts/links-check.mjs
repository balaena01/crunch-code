#!/usr/bin/env node
// npm run links: checks relative links in the Markdown files (README.md, README.ja.md, SECURITY.md and every .md under
// docs/): the target file exists, and a "#..." part matches a heading (or an <a id/name>) of the target file.
// Anchors are made the way GitHub does (github-slugger). Only node:fs, node:path and node:url. Reads files, writes
// nothing. Exit code 1 when a link is broken (test.yml runs it on every push).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `Usage: node scripts/links-check.mjs [repo] [--dir <folder>]... [--file <file.md>]... [--quiet]

Checks every relative link ([text](path#anchor), ![img](path), href="...", src="...")
outside code blocks and inline code.
  - the target file must exist
  - "#anchor" must match a heading of the target .md file, made the GitHub way:
    lower case, every character that is not a letter, mark, number, "_", "-" or space removed,
    spaces -> "-", a repeated anchor gets "-1", "-2" ... <a id="..."> / <a name="..."> also count.

repo       the repository folder (default: the folder above scripts/)
--dir      a folder under repo to scan for .md files (repeatable; default: docs)
--file     one Markdown file under repo (repeatable; default: README.md, README.ja.md, SECURITY.md)
--quiet    print only the broken links and the summary line

Output: "path:line: link -> reason" for each broken link, then
"files: N, relative links checked: N, broken: N". Exit code 1 when a link is broken.`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
let repoArg = null;
const dirs = [];
const fileArgs = [];
let quiet = false;
const die = (msg) => {
  console.error(`links-check: ${msg}`);
  process.exit(2);
};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const take = () => {
    const v = argv[++i];
    if (v === undefined || v.startsWith('-')) die(`missing value for ${a}`);
    return v;
  };
  if (a === '--dir') dirs.push(take());
  else if (a === '--file') fileArgs.push(take());
  else if (a === '--quiet') quiet = true;
  else if (a.startsWith('-')) die(`unknown option: ${a} (see --help)`);
  else if (!repoArg) repoArg = a;
  else die(`unexpected argument: ${a} (see --help)`);
}
const repo = repoArg ? path.resolve(repoArg) : ROOT;
if (!fs.existsSync(repo)) {
  console.error(`no folder: ${repo}`);
  process.exit(2);
}

const files = [];
for (const f of fileArgs.length ? fileArgs : ['README.md', 'README.ja.md', 'SECURITY.md']) {
  const p = path.resolve(repo, f);
  if (fs.existsSync(p)) files.push(p);
  else if (fileArgs.length) {
    console.error(`no file: ${f}`);
    process.exit(2);
  }
}
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.md$/i.test(e.name)) files.push(p);
  }
};
for (const d of dirs.length ? dirs : fileArgs.length ? [] : ['docs']) {
  const p = path.resolve(repo, d);
  if (fs.existsSync(p)) walk(p);
  else if (dirs.length) {
    console.error(`no folder: ${d}`);
    process.exit(2);
  }
}
const rel = (f) => path.relative(repo, f).replace(/\\/g, '/');

// Lines outside fenced code blocks, with their line numbers.
function prose(text) {
  const out = [];
  let fence = null;
  text.split(/\r?\n/).forEach((line, i) => {
    const m = /^\s*(```+|~~~+)/.exec(line);
    if (m) {
      if (!fence) fence = m[1];
      else if (m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      return;
    }
    if (!fence) out.push([i + 1, line]);
  });
  return out;
}
const stripCode = (line) => line.replace(/(`+)[\s\S]*?\1/g, '');

// github-slugger: lower case, keep letters, marks, numbers, connector punctuation, "-" and space; space -> "-".
function slug(heading) {
  const text = heading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/`/g, '')
    .replace(/\*\*|__/g, '')
    .trim();
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-');
}
const anchorCache = new Map();
function anchors(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const seen = new Map();
  const set = new Set();
  for (const [, line] of prose(fs.readFileSync(file, 'utf8'))) {
    const h = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      const base = slug(h[1]);
      const n = seen.get(base) || 0;
      seen.set(base, n + 1);
      set.add(n ? `${base}-${n}` : base);
    }
    for (const m of stripCode(line).matchAll(/<a\s+[^>]*?\b(?:id|name)=(?:"([^"]+)"|'([^']+)')/g)) set.add(m[1] ?? m[2]);
  }
  anchorCache.set(file, set);
  return set;
}

let checked = 0;
const bad = [];
for (const file of files) {
  for (const [n, raw] of prose(fs.readFileSync(file, 'utf8'))) {
    const line = stripCode(raw);
    const targets = [];
    // both [text](url) / ![alt](img) and an image inside a link: [![alt](img)](url)
    for (const m of line.matchAll(/!?\[(?:!\[[^\]]*\]\([^)]*\)|[^\]])*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) targets.push(m[1]);
    for (const m of line.matchAll(/!\[[^\]]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
      if (!targets.includes(m[1])) targets.push(m[1]);
    }
    for (const m of line.matchAll(/\b(?:href|src)="([^"]+)"/g)) targets.push(m[1]);
    for (const t of targets) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('//')) continue; // https:, mailto: ...
      checked++;
      const hashAt = t.indexOf('#');
      const p = hashAt < 0 ? t : t.slice(0, hashAt);
      const hash = hashAt < 0 ? '' : t.slice(hashAt + 1);
      let target;
      try {
        target = p ? path.resolve(path.dirname(file), decodeURI(p.split('?')[0])) : file;
      } catch {
        bad.push(`${rel(file)}:${n}: ${t} -> bad %-encoding`);
        continue;
      }
      if (!fs.existsSync(target)) {
        bad.push(`${rel(file)}:${n}: ${t} -> no file`);
        continue;
      }
      const st = fs.statSync(target);
      if (!hash) continue;
      if (!st.isFile() || !/\.md$/i.test(target)) {
        bad.push(`${rel(file)}:${n}: ${t} -> "#" on a file that is not Markdown`);
        continue;
      }
      let a;
      try {
        a = decodeURIComponent(hash);
      } catch {
        bad.push(`${rel(file)}:${n}: ${t} -> bad %-encoding`);
        continue;
      }
      const set = anchors(target);
      if (set.has(a)) continue;
      const near = set.has(a.toLowerCase()) ? ` (lower case "#${a.toLowerCase()}" exists)` : '';
      bad.push(`${rel(file)}:${n}: ${t} -> no heading "#${a}" in ${rel(target)}${near}`);
    }
  }
}
if (!quiet) for (const f of files) console.log(`scan ${rel(f)}`);
for (const b of bad) console.log(b);
console.log(`files: ${files.length}, relative links checked: ${checked}, broken: ${bad.length}`);
process.exit(bad.length ? 1 : 0);
