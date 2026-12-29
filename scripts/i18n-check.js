// UI language checks:
//   - every locale namespace has the same keys in ja and en, with no empty values
//   - no key is defined in two namespaces, and keys carry their namespace's prefix
//   - every t('key') / data-i18n="key" used in web/ exists
//   - no Japanese text is left in browser code outside the locale files (comments are fine;
//     a line marked "i18n-ok" holds decoration glyphs, not text)
//   - no key is written twice in one language (JavaScript keeps the last one and says nothing): the locale files,
//     server/i18n.js and the server's other ja / en tables, read from their source (keysTwice)
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES = path.join(ROOT, 'web', 'js', 'locales');
// namespace file → allowed key prefixes
const PREFIX = {
  'settings.js': ['opt.'],
  'main.js': ['main.'],
  'html.js': ['html.'],
  'sessions.js': ['ses.'],
  'newsession.js': ['ns.'],
  'grimoire.js': ['gm.'],
  'misc.js': ['tr.', 'eco.', 'att.', 'arena.', 'common.'],
  'server.js': ['srv.'],
  'party.js': ['party.', 'orch.'],
  'guild.js': ['guild.'],
  'studio.js': ['studio.'],
  'usage.js': ['usage.'],
  'rules.js': ['rules.'],
  'skills.js': ['skills.', 'guild.tab.skills'],
  'casino.js': ['casino.'],
  'question.js': ['ask.'],
  'gmaster.js': ['gmaster.'],
  'setup.js': ['setup.'],
  'restart.js': ['restart.'],
  'update.js': ['update.'],
  'groups.js': ['grp.'],
  'tailnet.js': ['tailnet.'],
  'trajectory.js': ['traj.'],
  'computer-use.js': ['cu.'],
  'extensions.js': ['ext.'],
  'bookmarks.js': ['bm.'],
};
const JA = /[぀-ヿ一-鿿]/;
const problems = [];
const all = new Map();

// The keys written twice in one language: each object literal that is the value of a key ja or en, read from the
// source (an import keeps only the last of two). A small reader of JavaScript: strings, template literals (with
// ${ }), comments and regular expressions are stepped over; { [ ( and ${ are nested. → [{ lang, key, lines }]
function keysTwice(src) {
  const out = [];
  const stack = []; // { type, owner, keys: Map(key → [lines]) }
  let line = 1;
  let prev = ''; // the last token
  let prev2 = '';
  let i = 0;
  const n = src.length;
  const tok = (t) => {
    prev2 = prev;
    prev = t;
  };
  const skipSpace = (j) => {
    for (;;) {
      while (j < n && /\s/.test(src[j])) j++;
      if (src[j] === '/' && src[j + 1] === '/') while (j < n && src[j] !== '\n') j++;
      else if (src[j] === '/' && src[j + 1] === '*') {
        j += 2;
        while (j < n && !(src[j] === '*' && src[j + 1] === '/')) j++;
        j += 2;
      } else return j;
    }
  };
  const count = (from, to) => {
    for (let k = from; k < to && k < n; k++) if (src[k] === '\n') line++;
  };
  // the end of a string that starts at j (quote q): its text, and the index after it
  const readString = (j, q) => {
    let s = '';
    j++;
    while (j < n && src[j] !== q) {
      if (src[j] === '\\') {
        s += src[j + 1];
        j += 2;
      } else s += src[j++];
    }
    return [s, j + 1];
  };
  // the index after a template literal that starts at j, ${ … } included (strings and templates inside it too)
  const skipTemplate = (j) => {
    j++;
    while (j < n && src[j] !== '`') {
      if (src[j] === '\\') j += 2;
      else if (src[j] === '$' && src[j + 1] === '{') {
        j += 2;
        let depth = 1;
        while (j < n && depth) {
          const c = src[j];
          if (c === '"' || c === "'") j = readString(j, c)[1];
          else if (c === '`') j = skipTemplate(j);
          else {
            if (c === '{') depth++;
            else if (c === '}') depth--;
            j++;
          }
        }
      } else j++;
    }
    return j + 1;
  };
  const regexCan = () => !prev || /^[(,=:[!&|?{};+\-*%<>~^]$/.test(prev) || /^(return|typeof|case|in|of|delete|void|new|throw)$/.test(prev);
  const skipRegex = (j) => {
    j++;
    let cls = false;
    while (j < n && src[j] !== '\n') {
      const c = src[j];
      if (c === '\\') j += 2;
      else {
        if (c === '[') cls = true;
        else if (c === ']') cls = false;
        else if (c === '/' && !cls) break;
        j++;
      }
    }
    j++;
    while (j < n && /[a-z]/i.test(src[j])) j++;
    return j;
  };
  // a key of the object on top: a word or a string after { or , and before :
  const maybeKey = (text, at, end) => {
    const top = stack[stack.length - 1];
    if (!top || top.type !== '{' || (prev !== '{' && prev !== ',')) return;
    if (src[skipSpace(end)] !== ':') return;
    if (top.owner !== 'ja' && top.owner !== 'en') return;
    if (!top.keys.has(text)) top.keys.set(text, []);
    top.keys.get(text).push(at);
  };
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c) || (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*'))) {
      const j = skipSpace(i);
      count(i, j);
      i = j;
    } else if (c === '"' || c === "'") {
      const [s, j] = readString(i, c);
      const at = line;
      count(i, j);
      maybeKey(s, at, j);
      tok(`"${s}`);
      i = j;
    } else if (c === '`') {
      const j = skipTemplate(i);
      count(i, j);
      tok('`');
      i = j;
    } else if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(src[j])) j++;
      const w = src.slice(i, j);
      maybeKey(w, line, j);
      tok(w);
      i = j;
    } else if (c === '/' && regexCan()) {
      const j = skipRegex(i);
      count(i, j);
      tok('/re/');
      i = j;
    } else if (c === '{' || c === '[' || c === '(') {
      // the owner of an object: the key just before its ":" (ja: {, 'en': {)
      const owner = c === '{' && prev === ':' ? prev2.replace(/^"/, '') : null;
      stack.push({ type: c, owner, keys: new Map() });
      tok(c);
      i++;
    } else if (c === '}' || c === ']' || c === ')') {
      const f = stack.pop();
      if (f && (f.owner === 'ja' || f.owner === 'en')) for (const [key, lines] of f.keys) if (lines.length > 1) out.push({ lang: f.owner, key, lines });
      tok(c);
      i++;
    } else {
      tok(c);
      i++;
    }
  }
  return out;
}

// the files with ja / en tables: the locale files, and the server's files that write "ja: {"
const tableFiles = () => {
  const found = fs.readdirSync(LOCALES).filter((x) => x.endsWith('.js')).map((x) => path.join(LOCALES, x));
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js') && /^\s*(ja|en)\s*:\s*\{/m.test(fs.readFileSync(p, 'utf8'))) found.push(p);
    }
  };
  walk(path.join(ROOT, 'server'));
  return found;
};
for (const f of tableFiles()) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  for (const d of keysTwice(fs.readFileSync(f, 'utf8'))) problems.push(`${rel}:${d.lines.join(',')} "${d.key}" is written ${d.lines.length} times in ${d.lang} (JavaScript keeps the last one)`);
}

for (const f of fs.readdirSync(LOCALES).filter((x) => x.endsWith('.js'))) {
  const mod = (await import(pathToFileURL(path.join(LOCALES, f)).href)).default || {};
  const ja = mod.ja || {};
  const en = mod.en || {};
  for (const k of Object.keys(ja)) if (!(k in en)) problems.push(`${f}: "${k}" has no English`);
  for (const k of Object.keys(en)) if (!(k in ja)) problems.push(`${f}: "${k}" has no Japanese`);
  for (const [id, d] of [['ja', ja], ['en', en]]) {
    for (const [k, v] of Object.entries(d)) {
      if (v === '' || v == null) problems.push(`${f}: "${k}" is empty in ${id}`);
      if (id === 'en' && typeof v === 'string' && JA.test(v.replace(/日本語/g, ''))) problems.push(`${f}: "${k}" English text contains Japanese`);
    }
  }
  const allowed = PREFIX[f];
  for (const k of Object.keys(ja)) {
    if (allowed && !allowed.some((p) => k.startsWith(p))) problems.push(`${f}: "${k}" should start with ${allowed.join(' or ')}`);
    if (all.has(k)) problems.push(`"${k}" is defined in both ${all.get(k)} and ${f}`);
    all.set(k, f);
  }
}

const used = [];
const webJs = path.join(ROOT, 'web', 'js');
for (const f of fs.readdirSync(webJs).filter((x) => x.endsWith('.js'))) {
  if (f === 'i18n.js') continue; // its comments show example keys
  const src = fs.readFileSync(path.join(webJs, f), 'utf8');
  for (const m of src.matchAll(/\bt\(\s*(['"`])([a-z]+\.[\w.-]+)\1/g)) used.push([f, m[2]]);
  // (\r\n too: a checkout with core.autocrlf=true, such as a RAID worktree or a merged file, has CRLF line ends,
  // and "//.*$" would not reach past the \r)
  src.split(/\r?\n/).forEach((line, i) => {
    if (line.includes('i18n-ok')) return; // decoration glyphs, not text
    const code = line.replace(/\/\/.*$/, '').trim();
    if (!code || code.startsWith('*') || code.startsWith('/*')) return;
    if (JA.test(code)) problems.push(`web/js/${f}:${i + 1} still has Japanese text: ${code.slice(0, 90)}`);
  });
}
// CSS can print text too (content: "…"); that has to come from the page, e.g. attr(data-x)
fs.readFileSync(path.join(ROOT, 'web', 'style.css'), 'utf8').split(/\r?\n/).forEach((line, i) => {
  const m = line.match(/content:\s*([^;}]*)/);
  if (m && JA.test(m[1])) problems.push(`web/style.css:${i + 1} prints Japanese text: ${m[1].trim().slice(0, 60)}`);
});
const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
for (const m of html.matchAll(/data-i18n(?:-html|-title|-placeholder|-aria-label)?="([^"]+)"/g)) used.push(['index.html', m[1]]);
for (const [f, k] of used) if (!all.has(k)) problems.push(`${f}: t('${k}') is not in any locale file`);

if (problems.length) {
  console.log(`FAIL i18n (${problems.length})\n  ${problems.slice(0, 80).join('\n  ')}${problems.length > 80 ? `\n  … ${problems.length - 80} more` : ''}`);
  process.exit(1);
}
console.log(`ok   i18n: ${all.size} keys × 2 languages, ${used.length} uses`);
