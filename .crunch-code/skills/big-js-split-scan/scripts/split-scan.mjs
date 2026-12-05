#!/usr/bin/env node
// Read-only scan of big JS files before splitting them.
// Prints, per file: top-level declarations and imports, sections (by header
// comments), cross-section dependencies, shared top-level `let`, and class
// method groups with module names and cross-group `this.x()` calls.
// Text-based (regex), not a parser: counts are close, not exact.
import { readFileSync } from 'node:fs';

const HELP = `usage: node split-scan.mjs <file.js> [more files] [options]

Reads each file (never writes) and prints:
  1. lines, imports, top-level declarations (function/class/const/let/var)
  2. sections split by header comments ("// ── name ──"), lines and names
  3. section dependencies: which section uses names declared in another
  4. shared top-level let: lets assigned from another section
  5. class methods grouped by in-class headers (or by --chunk lines),
     module names used per group, this.x() calls into other groups

options:
  --only <list>   parts to print, comma list of: decl,sections,deps,lets,class
                  (default: all)
  --top <n>       names shown per row (default 6)
  --chunk <n>     class group size in lines when the class has no headers
                  (default 400)
  --header <re>   regex for a header line (default: ^\\s*// ──)
  --json          print one JSON object per file instead of tables
  --help          this text

example: node split-scan.mjs web/js/main.js --only sections,deps,lets`;

const args = process.argv.slice(2);
if (!args.length || args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(args.length ? 0 : 1);
}
const opt = { only: null, top: 6, chunk: 400, header: /^\s*\/\/ ──/, json: false };
const files = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--only') opt.only = new Set(args[++i].split(','));
  else if (a === '--top') opt.top = Number(args[++i]) || 6;
  else if (a === '--chunk') opt.chunk = Number(args[++i]) || 400;
  else if (a === '--header') opt.header = new RegExp(args[++i]);
  else if (a === '--json') opt.json = true;
  else if (a.startsWith('--')) { console.error(`unknown option ${a}`); process.exit(1); }
  else files.push(a);
}
const want = (p) => !opt.only || opt.only.has(p);

const KEYWORDS = new Set(('if for while switch catch return function class const let var new typeof ' +
  'instanceof in of do else try finally throw await async yield import export default from this ' +
  'super null undefined true false void delete break continue case static get set with').split(' '));

// Blank out comments, string contents, template-literal text and regex literals
// so names inside them are not counted. Code inside ${...} is kept.
// A small lexer whose state carries across lines; line count stays the same.
function codeLines(text) {
  const out = [];
  let inBlock = false;
  const stack = []; // template nesting: each entry is the brace depth of its ${ }
  let inTpl = false; // inside template text
  let lastSig = ''; // last non-space code char, to tell regex from division
  for (const raw of text.split(/\r?\n/)) {
    let s = '';
    let i = 0;
    while (i < raw.length) {
      const c = raw[i];
      if (inBlock) {
        const e = raw.indexOf('*/', i);
        if (e < 0) { i = raw.length; break; }
        inBlock = false; i = e + 2; continue;
      }
      if (inTpl) {
        if (c === '\\') { i += 2; continue; }
        if (c === '`') { inTpl = false; s += '`'; lastSig = '`'; i++; continue; }
        if (c === '$' && raw[i + 1] === '{') { inTpl = false; stack.push(0); s += '${'; lastSig = '{'; i += 2; continue; }
        i++; continue;
      }
      if (c === '/' && raw[i + 1] === '*') { inBlock = true; i += 2; continue; }
      if (c === '/' && raw[i + 1] === '/') break;
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < raw.length && raw[j] !== c) j += raw[j] === '\\' ? 2 : 1;
        s += c + c; lastSig = c; i = j + 1; continue;
      }
      if (c === '`') { inTpl = true; s += '`'; i++; continue; }
      if (c === '/' && (lastSig === '' || '(,=:[!&|?{};+-*%<>~^'.includes(lastSig) || /\b(?:return|typeof|case|in|of|void)\s*$/.test(s))) {
        let j = i + 1; let cls = false;
        while (j < raw.length) {
          if (raw[j] === '\\') { j += 2; continue; }
          if (raw[j] === '[') cls = true; else if (raw[j] === ']') cls = false;
          else if (raw[j] === '/' && !cls) break;
          j++;
        }
        j++;
        while (j < raw.length && /[a-z]/.test(raw[j])) j++;
        s += '/./'; lastSig = '/'; i = j; continue;
      }
      if (stack.length) {
        if (c === '{') stack[stack.length - 1]++;
        else if (c === '}') {
          if (stack[stack.length - 1] === 0) { stack.pop(); inTpl = true; s += '}'; i++; continue; }
          stack[stack.length - 1]--;
        }
      }
      if (!/\s/.test(c)) lastSig = c;
      s += c; i++;
    }
    out.push(s);
  }
  return out;
}

// Identifiers on a line, skipping property names after a dot (obj.name).
function idents(line) {
  const res = [];
  const re = /[A-Za-z_$][\w$]*/g;
  let m;
  while ((m = re.exec(line))) {
    const prev = line[m.index - 1];
    if (prev === '.' && line[m.index - 2] !== '.') continue;
    if (/[\w$#]/.test(prev || '')) continue;
    res.push(m[0]);
  }
  return res;
}

function namesInPattern(p) {
  return (p.match(/[A-Za-z_$][\w$]*/g) || []).filter((n, i, all) => {
    // `{ a: b }` binds b, not a
    return !KEYWORDS.has(n) && !new RegExp(`\\b${n.replace(/\$/g, '\\$')}\\s*:`).test(p) || all.length === 1;
  });
}

function scan(file) {
  const text = readFileSync(file, 'utf8');
  const raw = text.split(/\r?\n/);
  const code = codeLines(text);
  const n = raw.length;

  // classes: top-level `class X` up to the next line that is exactly `}`
  const classes = [];
  for (let i = 0; i < n; i++) {
    const m = /^(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(raw[i]);
    if (!m) continue;
    let end = i;
    for (let j = i + 1; j < n; j++) if (/^}/.test(code[j])) { end = j; break; }
    classes.push({ name: m[1], start: i + 1, end: end + 1 });
  }
  const inClass = (ln) => classes.find((c) => ln > c.start && ln < c.end);

  // imports (multi-line aware)
  const imports = [];
  for (let i = 0; i < n; i++) {
    if (!/^import\b/.test(raw[i])) continue;
    let buf = raw[i];
    let j = i;
    while (!/from\s+['"]|^import\s+['"]/.test(buf) && j < n - 1) buf += ' ' + raw[++j];
    const mod = (/['"]([^'"]+)['"]/.exec(buf) || [])[1] || '?';
    const head = buf.replace(/from\s+['"][^'"]+['"].*$/, '').replace(/^import\s*/, '');
    const names = [];
    for (const part of head.replace(/\{([^}]*)\}/, (_, inner) => {
      for (const p of inner.split(',')) {
        const nm = p.trim().split(/\s+as\s+/).pop().trim();
        if (nm) names.push(nm);
      }
      return '';
    }).split(',')) {
      const t = part.trim();
      if (!t) continue;
      const nm = t.split(/\s+as\s+/).pop().trim();
      if (/^[A-Za-z_$][\w$]*$/.test(nm)) names.push(nm);
    }
    imports.push({ line: i + 1, module: mod, names });
    i = j;
  }
  const importOf = new Map();
  for (const im of imports) for (const nm of im.names) importOf.set(nm, im.module);

  // top-level declarations (column 0 only)
  const decls = [];
  for (let i = 0; i < n; i++) {
    const m = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(function\*?|class|const|let|var)\s*(.*)$/.exec(code[i]);
    if (!m) continue;
    const kind = m[1].replace('*', '');
    const rest = m[2];
    let names = [];
    if (kind === 'function' || kind === 'class') {
      const nm = /^\s*([A-Za-z_$][\w$]*)/.exec(rest);
      if (nm) names = [nm[1]];
    } else if (/^[{[]/.test(rest.trim())) {
      const close = rest.trim()[0] === '{' ? '}' : ']';
      const body = rest.slice(rest.indexOf(rest.trim()[0]) + 1, rest.indexOf(close) > 0 ? rest.indexOf(close) : undefined);
      names = namesInPattern(body);
    } else {
      // `let a = 1, b = 2;` or `let a, b;` — top-level commas only
      let depth = 0; let cur = ''; const parts = [];
      for (const ch of rest) {
        if ('([{'.includes(ch)) depth++;
        else if (')]}'.includes(ch)) depth--;
        if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
      }
      parts.push(cur);
      for (const p of parts) {
        const nm = /^\s*([A-Za-z_$][\w$]*)\s*(=|;|$)/.exec(p);
        if (nm) names.push(nm[1]);
        if (parts.length > 1 && !nm) break;
      }
      if (!names.length) { const nm = /^\s*([A-Za-z_$][\w$]*)/.exec(rest); if (nm) names = [nm[1]]; }
    }
    for (const nm of names) decls.push({ line: i + 1, kind, name: nm });
  }

  // sections: header lines outside class bodies
  const heads = [];
  for (let i = 0; i < n; i++) {
    if (!opt.header.test(raw[i]) || inClass(i + 1)) continue;
    heads.push({ line: i + 1, title: raw[i].trim().replace(/^\/\/\s*─+\s*/, '').replace(/\s*─+\s*$/, '') || '(untitled)' });
  }
  const sections = [];
  if (!heads.length || heads[0].line > 1) sections.push({ title: '(top)', start: 1 });
  for (const h of heads) sections.push({ title: h.title, start: h.line });
  sections.forEach((s, k) => { s.end = k + 1 < sections.length ? sections[k + 1].start - 1 : n; s.id = `S${k + 1}`; });
  const secOf = (ln) => sections.find((s) => ln >= s.start && ln <= s.end);

  for (const d of decls) d.section = secOf(d.line).id;
  for (const s of sections) {
    s.lines = s.end - s.start + 1;
    s.names = decls.filter((d) => d.section === s.id).map((d) => d.name);
  }

  // name -> declaring section; identifier counts per section
  const declSec = new Map();
  for (const d of decls) if (!declSec.has(d.name)) declSec.set(d.name, d.section);
  const declLine = new Set(decls.map((d) => d.line));
  const useCount = new Map(); // `${sec}\t${name}` -> count
  for (let i = 0; i < n; i++) {
    const sid = secOf(i + 1).id;
    for (const id of idents(code[i])) {
      if (!declSec.has(id)) continue;
      if (declLine.has(i + 1) && declSec.get(id) === sid && new RegExp(`^(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function\\*?|class|const|let|var)\\b[^=(]*\\b${id.replace(/\$/g, '\\$')}\\b`).test(code[i])) continue;
      const k = `${sid}\t${id}`;
      useCount.set(k, (useCount.get(k) || 0) + 1);
    }
  }
  const deps = []; // { from, to, count, names: [[name,count]] }
  for (const s of sections) {
    const byTo = new Map();
    for (const [k, c] of useCount) {
      const [sid, name] = k.split('\t');
      if (sid !== s.id) continue;
      const to = declSec.get(name);
      if (to === s.id) continue;
      if (!byTo.has(to)) byTo.set(to, []);
      byTo.get(to).push([name, c]);
    }
    for (const [to, list] of byTo) {
      list.sort((a, b) => b[1] - a[1]);
      deps.push({ from: s.id, to, count: list.reduce((a, b) => a + b[1], 0), names: list });
    }
  }

  // shared top-level let: assignments per section
  const lets = [];
  for (const d of decls.filter((x) => x.kind === 'let')) {
    const nm = d.name.replace(/\$/g, '\\$');
    const re = new RegExp(`(?:^|[^.\\w$])(?:${nm}\\s*(?:[-+*/%&|^]|\\*\\*|<<|>>>?|\\?\\?|&&|\\|\\|)?=(?!=)|${nm}\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*${nm}\\b)`);
    const reId = new RegExp(`(?:^|[^.\\w$])${nm}(?![\\w$])`);
    const writes = new Map(); const reads = new Map();
    for (let i = 0; i < n; i++) {
      if (i + 1 === d.line) continue;
      if (!reId.test(code[i])) continue;
      const sid = secOf(i + 1).id;
      if (re.test(code[i])) writes.set(sid, (writes.get(sid) || 0) + 1);
      else reads.set(sid, (reads.get(sid) || 0) + 1);
    }
    const otherWriters = [...writes.keys()].filter((s) => s !== d.section);
    const otherReaders = [...reads.keys()].filter((s) => s !== d.section);
    lets.push({ name: d.name, line: d.line, section: d.section, writes: Object.fromEntries(writes), reads: Object.fromEntries(reads), shared: otherWriters.length > 0, otherReaders: otherReaders.length });
  }

  // classes: method groups
  const methodRe = /^ {2}(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?\*?(#?[A-Za-z_$][\w$]*)\s*\(/;
  for (const c of classes) {
    const inner = [];
    for (let ln = c.start + 1; ln < c.end; ln++) if (opt.header.test(raw[ln - 1]) && /^ {2}\S/.test(raw[ln - 1])) inner.push({ line: ln, title: raw[ln - 1].trim().replace(/^\/\/\s*─+\s*/, '').replace(/\s*─+\s*$/, '') });
    const groups = [];
    if (inner.length) {
      if (inner[0].line > c.start + 1) groups.push({ title: '(class top)', start: c.start + 1 });
      for (const h of inner) groups.push({ title: h.title, start: h.line });
    } else {
      for (let ln = c.start + 1; ln < c.end; ln += opt.chunk) groups.push({ title: `(lines ${ln}-)`, start: ln });
    }
    groups.forEach((g, k) => { g.end = k + 1 < groups.length ? groups[k + 1].start - 1 : c.end - 1; g.id = `G${k + 1}`; g.methods = []; });
    const groupOf = (ln) => groups.find((g) => ln >= g.start && ln <= g.end);
    const methodGroup = new Map();
    for (let ln = c.start + 1; ln < c.end; ln++) {
      const m = methodRe.exec(code[ln - 1]);
      if (!m || KEYWORDS.has(m[1])) continue;
      if (!/[{]\s*$|,\s*$|\(\s*$/.test(code[ln - 1]) && !/\)\s*{/.test(code[ln - 1])) continue;
      const g = groupOf(ln);
      g.methods.push(m[1]);
      if (!methodGroup.has(m[1])) methodGroup.set(m[1], g.id);
    }
    const fieldWriters = new Map(); // field -> Set(group)
    for (const g of groups) {
      const mods = new Map(); const tops = new Map(); const calls = new Map();
      for (let ln = g.start; ln <= g.end; ln++) {
        const line = code[ln - 1];
        for (const id of idents(line)) {
          if (importOf.has(id)) { const mod = importOf.get(id); mods.set(mod, (mods.get(mod) || 0) + 1); }
          else if (declSec.has(id) && id !== c.name) tops.set(id, (tops.get(id) || 0) + 1);
        }
        for (const m of line.matchAll(/this\.(#?[A-Za-z_$][\w$]*)\s*\(/g)) {
          const to = methodGroup.get(m[1]);
          if (to && to !== g.id) { const k = `${to}\t${m[1]}`; calls.set(k, (calls.get(k) || 0) + 1); }
        }
        for (const m of line.matchAll(/this\.(#?[A-Za-z_$][\w$]*)\s*(?:[-+*/%&|^]|\?\?|&&|\|\|)?=(?!=)/g)) {
          if (!fieldWriters.has(m[1])) fieldWriters.set(m[1], new Set());
          fieldWriters.get(m[1]).add(g.id);
        }
      }
      g.lines = g.end - g.start + 1;
      g.modules = [...mods].sort((a, b) => b[1] - a[1]);
      g.topNames = [...tops].sort((a, b) => b[1] - a[1]);
      const byGroup = new Map();
      for (const [k, cnt] of calls) {
        const [to, name] = k.split('\t');
        if (!byGroup.has(to)) byGroup.set(to, []);
        byGroup.get(to).push([name, cnt]);
      }
      g.callsOut = [...byGroup].map(([to, list]) => ({ to, count: list.reduce((a, b) => a + b[1], 0), names: list.sort((a, b) => b[1] - a[1]) }));
    }
    c.groups = groups;
    c.methodCount = methodGroup.size;
    c.sharedFields = [...fieldWriters].filter(([, s]) => s.size > 1).map(([f, s]) => [f, [...s]]).sort((a, b) => b[1].length - a[1].length);
  }

  return { file, lines: n, imports, decls, sections, deps, lets, classes };
}

const pad = (s, w) => { s = String(s); return s.length >= w ? s : s + ' '.repeat(w - s.length); };
const lpad = (s, w) => { s = String(s); return s.length >= w ? s : ' '.repeat(w - s.length) + s; };
const short = (s, w) => (s.length > w ? s.slice(0, w - 1) + '…' : s);
const top = (list) => list.slice(0, opt.top).map(([nm, c]) => `${nm}×${c}`).join(' ') + (list.length > opt.top ? ` +${list.length - opt.top}` : '');

function print(r) {
  console.log(`\n=== ${r.file}  (${r.lines} lines, ${r.imports.length} imports, ${r.decls.length} top-level names, ${r.sections.length} sections, ${r.classes.length} classes)`);
  if (want('decl')) {
    console.log('\n-- imports');
    for (const im of r.imports) console.log(`${lpad(im.line, 6)}  ${pad(im.module, 28)} ${im.names.join(', ')}`);
    console.log('\n-- top-level declarations');
    for (const d of r.decls) console.log(`${lpad(d.line, 6)}  ${pad(d.kind, 8)} ${d.name}`);
  }
  const title = new Map(r.sections.map((s) => [s.id, s.title]));
  if (want('sections')) {
    console.log('\n-- sections  (id  lines  start-end  names  title)');
    for (const s of r.sections) {
      console.log(`${pad(s.id, 4)} ${lpad(s.lines, 5)}  ${lpad(s.start, 5)}-${pad(s.end, 5)} ${lpad(s.names.length, 4)}  ${short(s.title, 70)}`);
      if (s.names.length) console.log(`${' '.repeat(28)}${short(s.names.join(', '), 110)}`);
    }
  }
  if (want('deps')) {
    console.log('\n-- section dependencies  (from -> to  uses  names; "to" declares the names)');
    for (const d of [...r.deps].sort((a, b) => a.from.localeCompare(b.from, 'en', { numeric: true }) || b.count - a.count)) {
      console.log(`${pad(d.from, 4)} -> ${pad(d.to, 4)} ${lpad(d.count, 5)}  ${top(d.names)}`);
    }
    console.log('\n-- per section  (uses other sections / used by other sections, counted in names)');
    for (const s of r.sections) {
      const uses = new Set(r.deps.filter((d) => d.from === s.id).map((d) => d.to));
      const by = new Set(r.deps.filter((d) => d.to === s.id).map((d) => d.from));
      console.log(`${pad(s.id, 4)} uses ${lpad(uses.size, 3)}  used-by ${lpad(by.size, 3)}  ${short(title.get(s.id), 60)}${by.size === 0 && uses.size > 0 ? '   <- leaf (nothing uses it)' : ''}`);
    }
  }
  if (want('lets')) {
    const shared = r.lets.filter((l) => l.shared);
    console.log(`\n-- top-level let: ${r.lets.length}, assigned from another section: ${shared.length}`);
    for (const l of r.lets) {
      const w = Object.entries(l.writes).map(([s, c]) => `${s}×${c}`).join(' ') || '-';
      console.log(`${l.shared ? 'SHARED' : '      '} ${lpad(l.line, 6)}  ${pad(l.name, 24)} decl ${pad(l.section, 4)} writes ${pad(w, 30)} read-in-other-sections ${l.otherReaders}`);
    }
  }
  if (want('class')) {
    for (const c of r.classes) {
      console.log(`\n-- class ${c.name}  lines ${c.start}-${c.end}, ${c.methodCount} methods, ${c.groups.length} groups`);
      for (const g of c.groups) {
        console.log(`${pad(g.id, 4)} ${lpad(g.lines, 5)}  ${lpad(g.start, 5)}-${pad(g.end, 5)} ${lpad(g.methods.length, 3)} methods  ${short(g.title, 60)}`);
        if (g.modules.length) console.log(`       modules: ${top(g.modules)}`);
        if (g.topNames.length) console.log(`       file names: ${top(g.topNames)}`);
        if (g.callsOut.length) {
          const outs = [...g.callsOut].sort((a, b) => b.count - a.count);
          const total = outs.reduce((a, o) => a + o.count, 0);
          console.log(`       this-calls to other groups: ${total} -> ${outs.map((o) => `${o.to}(${top(o.names.slice(0, 2))})`).join(' ')}`);
        }
      }
      if (c.sharedFields.length) {
        console.log(`   this.fields written in 2+ groups: ${c.sharedFields.length}`);
        console.log(`       ${short(c.sharedFields.slice(0, 30).map(([f, g]) => `${f}(${g.join(',')})`).join(' '), 400)}`);
      }
    }
  }
}

let failed = false;
for (const f of files) {
  let r;
  try { r = scan(f); } catch (e) { console.error(`${f}: ${e.message}`); failed = true; continue; }
  if (opt.json) console.log(JSON.stringify(r));
  else print(r);
}
process.exit(failed ? 1 : 0);
