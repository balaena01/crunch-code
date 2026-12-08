#!/usr/bin/env node
// Find emoji in Crunch Code's UI code and compare them with the emoji -> pixel icon table in web/js/icons.js.
// Read-only: it never writes a file. Run from the repository root (or pass --root).
import fs from 'node:fs';
import path from 'node:path';

const HELP = `usage: node <skill>/scripts/emoji-audit.mjs [mode] [--root <repo>] [--all] [--strict]

modes:
  web      (default) web/js (not locales), web/*.html, web/*.css: emoji with no icon in icons.js
  server   server/: the same check for text the server sends to the screen
  canvas   web/js: lines that call fillText / strokeText with an emoji in the line
           (the page's icon swap does not reach a canvas: use glyph() / glyphText() in arena-common.js)
  locales  web/js/locales: emoji in the strings with no icon, with the string's key
           (decide by hand: LOG content may keep emoji, buttons and labels may not)

options:
  --root <dir>  repository root (default: current folder)
  --all         web / server / locales: list mapped emoji too (default: only the ones with no icon)
  --strict      exit with code 1 when anything is listed
  --help        this text

Lines that are only a comment (// or *) are skipped. web/js/icons.js itself is skipped.
The last line is always "TOTAL <n>".`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const die = (msg) => {
  console.error(`emoji-audit: ${msg}`);
  process.exit(2);
};
let rootArg = null;
let ALL = false;
let STRICT = false;
let mode = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--root') {
    const v = argv[++i];
    if (v === undefined || v.startsWith('-')) die('missing value for --root');
    rootArg = v;
  } else if (a === '--all') ALL = true;
  else if (a === '--strict') STRICT = true;
  else if (a.startsWith('-')) die(`unknown option: ${a} (see --help)`);
  else if (!mode) mode = a;
  else die(`unexpected argument: ${a} (see --help)`);
}
mode = mode || 'web';
const ROOT = path.resolve(rootArg || process.cwd());
if (!['web', 'server', 'canvas', 'locales'].includes(mode)) die(`unknown mode: ${mode} (see --help)`);

const ICONS_JS = path.join(ROOT, 'web', 'js', 'icons.js');
if (!fs.existsSync(ICONS_JS)) {
  console.error(`web/js/icons.js not found under ${ROOT}: run from the repository root or pass --root`);
  process.exit(2);
}

// the EMOJI and MARKS tables of icons.js: 'emoji': 'iconName'
function table(src, name) {
  const start = src.indexOf(`const ${name} = {`);
  if (start < 0) return {};
  const body = src.slice(start, src.indexOf('};', start));
  const out = {};
  for (const m of body.matchAll(/'([^']+)'\s*:\s*'([\w-]+)'/g)) out[m[1]] = m[2];
  return out;
}
const iconsSrc = fs.readFileSync(ICONS_JS, 'utf8');
const MAP = { ...table(iconsSrc, 'EMOJI'), ...table(iconsSrc, 'MARKS') };

const EMOJI_RE = /\p{Extended_Pictographic}️?/gu;
const norm = (e) => e.replace(/️/g, '');

function walk(dir, exts, skipDirs = []) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || skipDirs.includes(ent.name)) continue;
      out.push(...walk(p, exts, skipDirs));
    } else if (exts.includes(path.extname(ent.name))) out.push(p);
  }
  return out;
}

function files() {
  const web = path.join(ROOT, 'web');
  if (mode === 'web') {
    const top = fs.existsSync(web)
      ? fs.readdirSync(web).filter((f) => /\.(html|css)$/.test(f)).map((f) => path.join(web, f))
      : [];
    return [...walk(path.join(web, 'js'), ['.js', '.mjs'], ['locales']), ...top];
  }
  if (mode === 'server') return walk(path.join(ROOT, 'server'), ['.js', '.mjs']);
  if (mode === 'canvas') return walk(path.join(web, 'js'), ['.js', '.mjs'], ['locales']);
  return walk(path.join(web, 'js', 'locales'), ['.js']);
}

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const snip = (s) => (s.trim().length > 110 ? `${s.trim().slice(0, 107)}...` : s.trim());
let total = 0;
const distinct = new Map();

for (const file of files()) {
  if (path.resolve(file) === path.resolve(ICONS_JS)) continue;
  const isHtml = path.extname(file).toLowerCase() === '.html';
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  let inBlock = false;
  let inHtml = false;
  lines.forEach((line, i) => {
    let code = line;
    if (isHtml) {
      if (inHtml) {
        const end = code.indexOf('-->');
        if (end < 0) return;
        code = code.slice(end + 3);
        inHtml = false;
      }
      code = code.replace(/<!--[\s\S]*?-->/g, '');
      const open = code.indexOf('<!--');
      if (open >= 0) {
        code = code.slice(0, open);
        inHtml = true;
      }
    } else {
      if (inBlock) {
        const end = code.indexOf('*/');
        if (end < 0) return;
        code = code.slice(end + 2);
        inBlock = false;
      }
      code = code.replace(/\/\*[\s\S]*?\*\//g, '');
      const open = code.indexOf('/*');
      if (open >= 0) {
        code = code.slice(0, open);
        inBlock = true;
      }
      const t = code.trim();
      if (t.startsWith('//')) return;
      code = code.replace(/\s\/\/\s.*$/, ''); // a comment after the code
    }
    const found = [...new Set((code.match(EMOJI_RE) || []).map(norm))];
    if (!found.length) return;
    let hits;
    if (mode === 'canvas') {
      if (!/\b(fillText|strokeText)\s*\(/.test(code)) return;
      hits = found;
    } else if (ALL) hits = found;
    else hits = found.filter((e) => !MAP[e]);
    if (!hits.length) return;
    const tags = hits.map((e) => `${e} ${MAP[e] ? `-> ${MAP[e]}` : 'NO-ICON'}`).join(', ');
    let where = `${rel(file)}:${i + 1}`;
    if (mode === 'locales') {
      const key = /^\s*'([^']+)'\s*:/.exec(line);
      if (key) where += ` [${key[1]}]`;
    }
    console.log(`${where}  ${tags}  | ${snip(line)}`);
    total += hits.length;
    for (const e of hits) distinct.set(e, (distinct.get(e) || 0) + 1);
  });
}

if (distinct.size) {
  const list = [...distinct.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([e, n]) => `${e}${MAP[e] ? '' : '(NO-ICON)'} x${n}`);
  console.log(`DISTINCT ${list.join('  ')}`);
}
console.log(`TOTAL ${total}`);
process.exit(STRICT && total > 0 ? 1 : 0);
