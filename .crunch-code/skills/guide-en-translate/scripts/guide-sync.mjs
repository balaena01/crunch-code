#!/usr/bin/env node
// Helpers for keeping docs/en/guide in step with docs/guide (Japanese).
// Run from the repository root. Reads files only; writes only the --save file you name.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const HELP = `guide-sync.mjs — docs/guide (ja) -> docs/en/guide (en) helpers. Run from the repo root.

  status                     Each docs/guide file: lines, body hash, English file present?,
                             and whether the Japanese file changed in git after the English one.
  hash [--save F] [--check F] [files...]
                             Body hash (first language-link line removed) of docs/guide files.
                             --save F writes "name hash" lines; --check F compares with them
                             and prints CHANGED / SAME / NEW. Default: every docs/guide/*.md.
  terms <ja words...> | terms --file F
                             Find Japanese screen words in web/js/locales/*.js and print
                             key, ja, en. Exact matches first, then up to 5 that contain it.
                             Also prints matching rows of docs/en/glossary.md.
  keys <key prefixes...>     Print ja and en for every locale key starting with a prefix.
  links [files...]           Check relative links and #anchors in Markdown files.
                             Default: docs/guide/*.md and docs/en/guide/*.md. Exit 1 if broken.
  --help                     This text.`;

const GUIDE = 'docs/guide', EN = 'docs/en/guide', LOCALES = 'web/js/locales';
const args = process.argv.slice(2);
const cmd = args.shift();
if (!cmd || cmd === '--help' || cmd === '-h') { console.log(HELP); process.exit(0); }
if (!existsSync(GUIDE)) { console.error(`run from the repository root (${GUIDE} not found)`); process.exit(2); }

const mdIn = (dir) => existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')).sort() : [];
const body = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n').replace(/^\[(English|日本語)\]\([^)]*\)\n+/, '');
const hash = (p) => createHash('sha256').update(body(p)).digest('hex').slice(0, 12);
function gitTime(p) {
  try {
    const dirty = execFileSync('git', ['status', '--porcelain', '--', p], { encoding: 'utf8' }).trim();
    if (dirty) return { t: Infinity, label: 'uncommitted' };
    const t = Number(execFileSync('git', ['log', '-1', '--format=%ct', '--', p], { encoding: 'utf8' }).trim());
    return t ? { t, label: new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') } : { t: 0, label: 'untracked' };
  } catch { return { t: 0, label: 'git?' }; }
}

function opt(name) {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) { console.error(`${name} needs a value`); process.exit(2); }
  args.splice(i, 2);
  return v;
}
function stripFences(text) {
  return text.replace(/\r\n/g, '\n').replace(/^[ \t]*(?:```+|~~~+)[^\n]*\n[\s\S]*?^[ \t]*(?:```+|~~~+)[ \t]*$/gm, '');
}

if (cmd === 'status') {
  console.log('file              lines  ja-hash       en     ja-commit         en-commit         note');
  for (const f of mdIn(GUIDE)) {
    const ja = join(GUIDE, f), en = join(EN, f);
    const lines = readFileSync(ja, 'utf8').split('\n').length;
    const has = existsSync(en);
    const jt = gitTime(ja), et = has ? gitTime(en) : { t: 0, label: '-' };
    let note = '';
    if (!has) note = 'NO ENGLISH FILE';
    else if (jt.label === 'uncommitted' || et.label === 'uncommitted') note = 'uncommitted: compare with hash --check';
    else if (jt.t > et.t) note = 'JA NEWER: check the English file';
    console.log(`${f.padEnd(18)}${String(lines).padStart(5)}  ${hash(ja)}  ${has ? 'yes' : 'no '}    ${jt.label.padEnd(17)} ${et.label.padEnd(17)} ${note}`);
  }
  for (const f of mdIn(EN)) if (!existsSync(join(GUIDE, f))) console.log(`${f.padEnd(18)} English file without a Japanese file`);
} else if (cmd === 'hash') {
  const save = opt('--save'), check = opt('--check');
  const files = (args.length ? args : mdIn(GUIDE).map((f) => join(GUIDE, f)));
  const now = files.map((p) => [p.replace(/\\/g, '/').split('/').pop().replace(/\.md$/, ''), hash(p)]);
  if (check) {
    const old = Object.fromEntries(readFileSync(check, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => l.split(' ')));
    let changed = 0;
    const seen = new Set();
    for (const [n, h] of now) {
      seen.add(n);
      const s = !(n in old) ? 'NEW' : old[n] === h ? 'SAME' : 'CHANGED';
      if (s !== 'SAME') changed++;
      console.log(`${s.padEnd(8)} ${n} ${old[n] || '-'} -> ${h}`);
    }
    for (const n of Object.keys(old)) {
      if (!seen.has(n)) {
        changed++;
        console.log(`${'REMOVED'.padEnd(8)} ${n} ${old[n]} -> -`);
      }
    }
    console.log(changed ? `${changed} file(s) changed since ${check} was saved` : 'all files unchanged');
    if (changed) process.exitCode = 1;
  } else {
    for (const [n, h] of now) console.log(`${n} ${h}`);
  }
  if (save) {
    mkdirSync(dirname(resolve(save)), { recursive: true });
    writeFileSync(save, now.map(([n, h]) => `${n} ${h}`).join('\n') + '\n');
    console.log(`saved ${now.length} hashes to ${save}`);
  }
} else if (cmd === 'terms' || cmd === 'keys') {
  const all = [];
  for (const f of readdirSync(LOCALES).filter((x) => x.endsWith('.js')).sort()) {
    const mod = (await import(pathToFileURL(resolve(LOCALES, f)).href)).default || {};
    for (const k of Object.keys(mod.ja || {})) all.push({ file: f, key: k, ja: show(mod.ja[k]), en: show((mod.en || {})[k]) });
  }
  const GLOSS = 'docs/en/glossary.md';
  const glossary = existsSync(GLOSS) ? readFileSync(GLOSS, 'utf8').split(/\r?\n/).filter((l) => l.startsWith('|') && !l.startsWith('|---')) : [];
  const file = opt('--file');
  const words = file ? readFileSync(file, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')) : args;
  if (!words.length) { console.error(`give ${cmd === 'terms' ? 'Japanese words' : 'key prefixes'} (see --help)`); process.exit(2); }
  for (const w of words) {
    let hits;
    if (cmd === 'keys') hits = all.filter((e) => e.key.startsWith(w));
    else {
      const exact = all.filter((e) => e.ja === w);
      hits = exact.concat(all.filter((e) => e.ja !== w && e.ja.includes(w)).slice(0, 5));
    }
    const cut = (s) => s.length > 200 ? s.slice(0, 200) + '…' : s;
    const gloss = cmd === 'terms' ? glossary.filter((l) => l.split('|')[1]?.includes(w)) : [];
    console.log(`== ${w}${hits.length || gloss.length ? '' : '  (not found)'}`);
    for (const l of gloss) console.log(`  glossary: ${l.trim()}`);
    for (const e of hits) console.log(`  ${e.key}  [${e.file}]\n    ja: ${cut(e.ja)}\n    en: ${cut(e.en)}`);
  }
} else if (cmd === 'links') {
  const files = args.length ? args : [...mdIn(GUIDE).map((f) => join(GUIDE, f)), ...mdIn(EN).map((f) => join(EN, f))];
  const anchorCache = new Map();
  let bad = 0, count = 0;
  for (const p of files) {
    const text = stripFences(readFileSync(p, 'utf8')).replace(/`[^`\n]*`/g, '');
    for (const m of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const href = m[1];
      if (/^(https?:|mailto:)/.test(href)) continue;
      count++;
      const [path, anchor] = href.split('#');
      const target = path ? resolve(dirname(p), decodeURIComponent(path)) : resolve(p);
      if (!existsSync(target)) { bad++; console.log(`MISSING FILE  ${p}: ${href}`); continue; }
      if (anchor && target.endsWith('.md')) {
        if (!anchorCache.has(target)) anchorCache.set(target, anchors(target));
        if (!anchorCache.get(target).has(decodeURIComponent(anchor).toLowerCase())) { bad++; console.log(`MISSING ANCHOR ${p}: ${href}`); }
      }
    }
  }
  console.log(`${count} links checked in ${files.length} files, ${bad} broken`);
  process.exit(bad ? 1 : 0);
} else { console.error(`unknown command: ${cmd} (see --help)`); process.exit(2); }

function show(v) { return v == null ? '(none)' : typeof v === 'function' ? 'fn ' + String(v).replace(/\s+/g, ' ').slice(0, 160) : String(v); }
// GitHub-style heading anchors: lower case, punctuation removed, spaces -> '-', duplicates get -1, -2 ...
function anchors(p) {
  const set = new Set(), seen = new Map();
  const text = stripFences(readFileSync(p, 'utf8'));
  for (const m of text.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').trim().replace(/\s/g, '-');
    const n = seen.get(base) || 0; seen.set(base, n + 1);
    set.add(n ? `${base}-${n}` : base);
  }
  for (const m of text.matchAll(/<a\s+(?:name|id)="([^"]+)"/g)) set.add(m[1].toLowerCase());
  return set;
}
