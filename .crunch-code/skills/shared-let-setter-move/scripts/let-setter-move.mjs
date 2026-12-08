#!/usr/bin/env node
// Move shared top-level `let`s from one JS module into a state module, give each one a setter, and rewrite the
// writes in the original file into setter calls (x = e → setX(e), x += e → setX(x + e), x++ → setX(x + 1)).
// Reads stay as they are. Adds (or extends) the import in the original file. Dry run unless --write or --out.
// Text-based: strings, comments, regex and template literals are masked first; names declared again inside a
// function (let/const/var, parameters, catch) are skipped inside that function. Not a full parser.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HELP = `let-setter-move: move shared top-level lets into a state module with setters

usage:
  node <skill>/scripts/let-setter-move.mjs <file> <name,name,...> --to <state module> [options]

options:
  --to <path>          the state module (created when missing, extended when present)
  --from <spec>        the import path written in <file> (default: relative path from <file> to --to, e.g. ./app-state.js)
  --setter a=setAState a different setter name for a name (repeatable or comma separated);
                       needed when setX already exists in <file> or the module (reported as CONFLICT)
  --out <dir>          write both results into <dir> (same base names); the repository is not changed
  --write              write <file> and --to in place
  --quiet              do not print each edit (plan and counts only)
  --help               this text

exit: 0 = counts match, 1 = a count does not match or the syntax check failed, 2 = usage error or CONFLICT
Without --write or --out nothing is written (dry run).`;

// ── args ──────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(argv.length ? 0 : 2);
}
const opt = { setter: {}, pos: [] };
const IDENT = /^[A-Za-z_$][\w$]*$/;
function takeVal(flag, i) {
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('-')) die(`missing value for ${flag}`);
  return v;
}
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--to') { opt.to = takeVal(a, i); i++; }
  else if (a === '--from') { opt.from = takeVal(a, i); i++; }
  else if (a === '--out') { opt.out = takeVal(a, i); i++; }
  else if (a === '--write') opt.write = true;
  else if (a === '--quiet') opt.quiet = true;
  else if (a === '--setter') {
    const raw = takeVal(a, i);
    i++;
    for (const pair of raw.split(',')) {
      const eq = pair.indexOf('=');
      if (eq < 1) die(`bad --setter entry: ${pair} (want name=setterName)`);
      const k = pair.slice(0, eq).trim();
      const v = pair.slice(eq + 1).trim();
      if (!IDENT.test(k) || !IDENT.test(v)) die(`invalid identifier in --setter: ${pair}`);
      opt.setter[k] = v;
    }
  } else if (a.startsWith('-')) die(`unknown option ${a}`);
  else opt.pos.push(a);
}
if (opt.pos.length !== 2 || !opt.to) die('need <file> <names> and --to <path> (see --help)');
const FILE = path.resolve(opt.pos[0]);
const TO = path.resolve(opt.to);
if (FILE === TO) die('--to must be a different file from <file>');
if (opt.out && path.basename(FILE).toLowerCase() === path.basename(TO).toLowerCase()) {
  die(`--out cannot write both files because they share the same basename: ${path.basename(FILE)}`);
}
const NAMES = opt.pos[1].split(',').map((s) => s.trim()).filter(Boolean);
if (!NAMES.length) die('need at least one variable name');
if (!fs.existsSync(FILE)) die(`no such file: ${opt.pos[0]}`);
for (const n of NAMES) if (!IDENT.test(n)) die(`not a name: ${n}`);
const setterOf = (n) => opt.setter[n] || 'set' + n[0].toUpperCase() + n.slice(1);
let spec = opt.from;
if (!spec) {
  spec = path.relative(path.dirname(FILE), TO).split(path.sep).join('/');
  if (!spec.startsWith('.')) spec = './' + spec;
}

function die(msg) {
  console.error('let-setter-move: ' + msg);
  process.exit(2);
}

// ── mask: same length, strings/comments/regex bodies → spaces, newlines kept ──
const KW_BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await', 'instanceof']);
function mask(src) {
  const out = src.split('');
  const n = src.length;
  const blank = (i) => {
    if (src[i] !== '\n' && src[i] !== '\r') out[i] = ' ';
  };
  const tpl = []; // brace depth at each open ${
  let depth = 0;
  let last = ''; // last significant char, or a word
  let i = 0;
  const tplBody = () => {
    // i is just after ` or after the } that closes ${ … }
    while (i < n) {
      if (src[i] === '\\') {
        blank(i);
        blank(i + 1);
        i += 2;
        continue;
      }
      if (src[i] === '`') {
        i++;
        last = 'a';
        return;
      }
      if (src[i] === '$' && src[i + 1] === '{') {
        tpl.push(depth);
        i += 2;
        last = '{';
        return;
      }
      blank(i);
      i++;
    }
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') blank(i++);
      continue;
    }
    if (c === '/' && d === '*') {
      blank(i);
      blank(i + 1);
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) blank(i++);
      if (i < n) {
        blank(i);
        blank(i + 1);
        i += 2;
      }
      continue;
    }
    if (c === "'" || c === '"') {
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\') blank(i++);
        blank(i++);
      }
      i++;
      last = 'a';
      continue;
    }
    if (c === '`') {
      i++;
      tplBody();
      continue;
    }
    if (c === '/') {
      const regexOk = last === '' || '(,=:[!&|?{};+-*%<>~^'.includes(last) || KW_BEFORE_REGEX.has(last);
      if (regexOk) {
        i++;
        let cls = false;
        while (i < n && src[i] !== '\n') {
          if (src[i] === '\\') {
            blank(i++);
            blank(i++);
            continue;
          }
          if (src[i] === '[') cls = true;
          else if (src[i] === ']') cls = false;
          else if (src[i] === '/' && !cls) break;
          blank(i++);
        }
        i++;
        while (i < n && /[a-z]/i.test(src[i])) i++;
        last = 'a';
        continue;
      }
    }
    if (c === '{') depth++;
    if (c === '}') {
      if (tpl.length && tpl[tpl.length - 1] === depth) {
        tpl.pop();
        i++;
        tplBody();
        continue;
      }
      depth--;
    }
    if (/[A-Za-z_$0-9]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(src[j])) j++;
      last = src.slice(i, j);
      if (/^\d/.test(last)) last = 'a';
      i = j;
      continue;
    }
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return out.join('');
}

// ── helpers on the mask ───────────────────────────────────────────────
const OPEN = '([{';
const CLOSE = ')]}';
const CONT_END = '=,+-*/?:&|([{<>!%^~';
const CONT_START = '.?:+-*/&|,=<>%^)]}';
// end of an expression or statement that starts at p: the first ; , or unmatched closer at depth 0, or a newline
// at depth 0 that does not continue. Returns the index just after the last char of the expression (trimmed).
function exprEnd(m, p, { stopComma = true } = {}) {
  let depth = 0;
  let i = p;
  for (; i < m.length; i++) {
    const c = m[i];
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c)) {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && (c === ';' || (stopComma && c === ','))) break;
    else if (depth === 0 && c === '\n') {
      const before = m.slice(p, i).trimEnd();
      const lastCh = before[before.length - 1] || '';
      const after = m.slice(i).trimStart();
      const nextCh = after[0] || '';
      if (before && !CONT_END.includes(lastCh) && !CONT_START.includes(nextCh)) break;
    }
  }
  let e = i;
  while (e > p && /\s/.test(m[e - 1])) e--;
  return e;
}
function matchClose(m, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < m.length; i++) {
    if (OPEN.includes(m[i])) depth++;
    else if (CLOSE.includes(m[i])) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return m.length - 1;
}
function matchOpen(m, closeIdx) {
  let depth = 0;
  for (let i = closeIdx; i >= 0; i--) {
    if (CLOSE.includes(m[i])) depth++;
    else if (OPEN.includes(m[i])) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return 0;
}
// the { that opens the block containing p (or -1 at top level)
function enclosingBrace(m, p) {
  let depth = 0;
  for (let i = p - 1; i >= 0; i--) {
    const c = m[i];
    if (CLOSE.includes(c)) depth++;
    else if (OPEN.includes(c)) {
      if (depth === 0) {
        if (c === '{') return i;
      } else depth--;
    }
  }
  return -1;
}
const lineOf = (s, p) => {
  let l = 1;
  for (let i = 0; i < p; i++) if (s.charCodeAt(i) === 10) l++;
  return l;
};
const lineStart = (s, p) => s.lastIndexOf('\n', p - 1) + 1;
const lineEndIdx = (s, p) => {
  const e = s.indexOf('\n', p);
  return e < 0 ? s.length : e;
};
const esc = (s) => s.replace(/[$]/g, '\\$');

// ranges where `name` means a local of that spelling (declared again in a block, a parameter, catch)
const PARAM_KW = new Set(['if', 'for', 'while', 'switch', 'with', 'return', 'typeof', 'await', 'catch']);
function shadowRanges(m, name) {
  const ranges = [];
  const re = new RegExp(`(^|[^\\w$.])(let|const|var)\\s+([\\[{][^=;]*?)?\\b${esc(name)}\\b`, 'gm');
  for (let r; (r = re.exec(m)); ) {
    const at = r.index + r[1].length;
    if (lineStart(m, at) === at && r[2] === 'let' && !r[3]) continue; // top-level let: the one we move
    const open = enclosingBrace(m, at);
    if (open < 0) {
      // a `for (let name …)` head at top level
      const p = m.lastIndexOf('(', at);
      if (p >= 0 && /\bfor\s*$/.test(m.slice(Math.max(0, p - 8), p))) ranges.push([p, bodyEnd(m, matchClose(m, p))]);
      continue;
    }
    // for (let name …) { … }: the head belongs to the loop
    const paren = m.lastIndexOf('(', at);
    if (paren > open && /\bfor\s*$/.test(m.slice(Math.max(0, paren - 8), paren)) && matchClose(m, paren) > at) {
      ranges.push([paren, bodyEnd(m, matchClose(m, paren))]);
      continue;
    }
    ranges.push([open, matchClose(m, open)]);
  }
  // parameters: ( … name … ) => / function f( … ) / method( … ) { / catch ( … )
  const nameRe = new RegExp(`(^|[^\\w$.])${esc(name)}\\b`, 'g');
  for (let r; (r = nameRe.exec(m)); ) {
    const at = r.index + r[1].length;
    const after = m.slice(at + name.length).match(/^\s*=>/);
    if (after) {
      ranges.push([at, bodyEnd(m, at + name.length - 1)]);
      continue;
    }
    // innermost ( that is still open at `at`
    let depth = 0;
    let open = -1;
    for (let i = at - 1; i >= 0; i--) {
      const c = m[i];
      if (CLOSE.includes(c)) depth++;
      else if (OPEN.includes(c)) {
        if (depth === 0) {
          open = c === '(' ? i : -1;
          break;
        }
        depth--;
      }
    }
    if (open < 0) continue;
    const close = matchClose(m, open);
    // skip default values: only the part before a top-level = in that parameter counts
    const seg = m.slice(open + 1, at);
    const lastComma = seg.lastIndexOf(',');
    if (seg.slice(lastComma + 1).includes('=')) continue;
    const before = m.slice(Math.max(0, open - 40), open);
    const tail = m.slice(close + 1).match(/^\s*(=>|\{)/);
    const isFn = /\bfunction\s*\*?\s*[\w$]*\s*$/.test(before);
    const isCatch = /\bcatch\s*$/.test(before);
    const methodWord = before.match(/([\w$]+)\s*$/);
    const isMethod = tail && tail[1] === '{' && methodWord && !PARAM_KW.has(methodWord[1]);
    if ((tail && tail[1] === '=>') || isFn || isCatch || isMethod) ranges.push([open, bodyEnd(m, close)]);
  }
  return ranges;
}
// end of a function body that follows index `close` (the ) of the parameters, or the name of a one-name arrow)
function bodyEnd(m, close) {
  let i = close + 1;
  while (i < m.length && /\s/.test(m[i])) i++;
  if (m.startsWith('=>', i)) {
    i += 2;
    while (i < m.length && /\s/.test(m[i])) i++;
  }
  if (m[i] === '{') return matchClose(m, i);
  return exprEnd(m, i);
}
const inRanges = (ranges, p) => ranges.some(([a, b]) => p >= a && p <= b);

// ── find: top-level declarations and writes ───────────────────────────
function findDecls(src, m, names) {
  const decls = {};
  const warns = [];
  for (const name of names) {
    const re = new RegExp(`^let\\s+${esc(name)}\\b`, 'gm');
    const hits = [];
    for (let r; (r = re.exec(m)); ) hits.push(r.index);
    if (hits.length !== 1) {
      warns.push(`${name}: ${hits.length} top-level "let ${name}" found (need exactly 1)`);
      continue;
    }
    const start = hits[0];
    const end = exprEnd(m, start, { stopComma: false });
    const stmtEnd = m[end] === ';' ? end + 1 : end;
    // a, b in one let
    const body = m.slice(start, stmtEnd);
    let depth = 0;
    let multi = false;
    for (const c of body) {
      if (OPEN.includes(c)) depth++;
      else if (CLOSE.includes(c)) depth--;
      else if (c === ',' && depth === 0) multi = true;
    }
    if (multi) {
      warns.push(`${name}: declared together with other names (let a, b) — split it by hand first`);
      continue;
    }
    const le = lineEndIdx(src, stmtEnd);
    const rest = m.slice(stmtEnd, le).trim();
    const cutEnd = rest ? stmtEnd : Math.min(src.length, le + 1);
    const text = src.slice(start, rest ? stmtEnd : le).replace(/\r$/, '');
    // a comment line directly above stays in the original file: say so
    const prevLineStart = lineStart(src, start - 1);
    const above = start > 0 ? src.slice(prevLineStart, start).trim() : '';
    if (/^\/\//.test(above) && !/^\/\/ ──/.test(above)) warns.push(`${name}: the comment line above (line ${lineOf(src, prevLineStart)}) stays in the original — move or edit it by hand`);
    if (rest) warns.push(`${name}: code after the declaration on line ${lineOf(src, start)} stays`);
    decls[name] = { start, cutEnd, text: 'export ' + text, line: lineOf(src, start), hasInit: /=/.test(body) };
  }
  return { decls, warns };
}

const COMPOUND = ['>>>=', '**=', '<<=', '>>=', '||=', '&&=', '??=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^='];
function findWrites(src, m, names, skip) {
  const edits = [];
  const warns = [];
  const reads = {};
  for (const name of names) {
    reads[name] = 0;
    const shadows = shadowRanges(m, name);
    const re = new RegExp(`(^|[^\\w$])${esc(name)}(?![\\w$])`, 'g');
    for (let r; (r = re.exec(m)); ) {
      const at = r.index + r[1].length;
      if (inRanges(skip, at) || inRanges(shadows, at)) continue;
      const pre = m.slice(0, at).trimEnd();
      if (pre.endsWith('.') && !pre.endsWith('...')) continue; // obj.name
      const post = m.slice(at + name.length);
      const postT = post.trimStart();
      const gap = post.length - postT.length;
      // { name: … } object key — a read of nothing, skip
      if (/^:/.test(postT) && !/[?]\s*$/.test(pre) && /[{,]\s*$/.test(pre)) continue;
      let kind = null;
      let opLen = 0;
      let op = '';
      let from = at;
      if (/^=(?![=>])/.test(postT)) {
        kind = 'set';
        opLen = 1;
      } else {
        const c = COMPOUND.find((o) => postT.startsWith(o));
        if (c) {
          kind = 'compound';
          op = c.slice(0, -1);
          opLen = c.length;
        } else if (/^(\+\+|--)/.test(postT)) {
          kind = 'step';
          op = postT[0];
          opLen = 2;
        } else if (/(\+\+|--)$/.test(pre) && !/[\w$)\]]\s*(\+\+|--)$/.test(pre)) {
          kind = 'step';
          op = pre[pre.length - 1];
          from = pre.length - 2;
          // trim back to the operator's position in m
          from = m.lastIndexOf(op + op, at);
        }
      }
      if (!kind) {
        reads[name]++;
        continue;
      }
      // destructuring targets and `for (x of …)` are not handled: warn
      const line = lineOf(src, at);
      let rhsStart;
      let rhsEnd;
      let replacement;
      const setter = setterOf(name);
      if (kind === 'step') {
        const end = from === at ? at + name.length + gap + 2 : at + name.length;
        replacement = `${setter}(${name} ${op} 1)`;
        rhsEnd = end;
        // the value of x++ used in an expression?
        const after = m.slice(end).replace(/^[ \t\r]+/, '')[0] || '';
        const beforeCh = m.slice(0, from).trimEnd().slice(-1);
        if (!(';}\n'.includes(after) || after === '') || !('{};)'.includes(beforeCh) || beforeCh === '')) warns.push(`line ${line}: ${name}${op}${op} may be used as a value — check by hand`);
      } else {
        rhsStart = at + name.length + gap + opLen;
        while (rhsStart < src.length && /[ \t]/.test(src[rhsStart])) rhsStart++;
        rhsEnd = exprEnd(m, rhsStart);
        const rhs = src.slice(rhsStart, rhsEnd);
        if (!rhs.trim()) {
          warns.push(`line ${line}: empty right side for ${name} — skipped`);
          continue;
        }
        if (kind === 'set') replacement = `${setter}(${rhs})`;
        else {
          // parentheses only when the right side has an operator outside brackets (a + b, c ? d : e)
          let depth = 0;
          let hasOp = false;
          const rm = m.slice(rhsStart, rhsEnd);
          for (let k = 0; k < rm.length; k++) {
            const ch = rm[k];
            if (OPEN.includes(ch)) depth++;
            else if (CLOSE.includes(ch)) depth--;
            else if (depth === 0 && ('+-*/%<>=&|^?:,'.includes(ch) || (/\s/.test(ch) && /^\s(in|instanceof)\s/.test(rm.slice(k))))) {
              if ((ch === '-' || ch === '+') && k === 0) continue; // a leading sign
              hasOp = true;
              break;
            }
          }
          const simple = !hasOp;
          replacement = `${setter}(${name} ${op} ${simple ? rhs : '(' + rhs + ')'})`;
          if (['||', '&&', '??'].includes(op)) warns.push(`line ${line}: ${name} ${op}= … now always calls the setter`);
        }
        const beforeCh = m.slice(0, at).trimEnd();
        const bc = beforeCh.slice(-1);
        if ('=,:?[!&|'.includes(bc) || /\breturn$/.test(beforeCh) || (bc === '(' && !/\b(if|while|for)\s*\($/.test(beforeCh) && !/=>\s*\($/.test(beforeCh)))
          warns.push(`line ${line}: the value of "${name} = …" may be used — the setter returns undefined; check by hand`);
      }
      // () => (x = e) → () => setX(e): the parentheses are not needed around a call
      let f = from;
      let t = rhsEnd;
      const pre2 = m.slice(0, from).trimEnd();
      const post2 = m.slice(rhsEnd).trimStart();
      if (/=>\s*\($/.test(pre2) && post2[0] === ')') {
        f = pre2.length - 1;
        t = m.indexOf(')', rhsEnd) + 1;
      }
      edits.push({ name, from: f, to: t, line, before: src.slice(f, t), after: replacement });
    }
  }
  // chained or nested writes overlap: keep the outer one, warn
  edits.sort((a, b) => a.from - b.from);
  const kept = [];
  for (const e of edits) {
    const prev = kept[kept.length - 1];
    if (prev && e.from < prev.to) {
      warns.push(`line ${e.line}: a write inside another write (${e.name}) — fix by hand after the run`);
      continue;
    }
    kept.push(e);
  }
  return { edits: kept, warns, reads };
}

// ── the import line ───────────────────────────────────────────────────
function importEdit(src, m, spec, wanted) {
  // top-level import statements (start at column 0; excludes import(...) and import.meta)
  const re = /^import(?:\s+[\w*{'"`]|\s*\{|\s*\*)/gm;
  let lastEnd = -1;
  let existing = null;
  for (let r; (r = re.exec(m)); ) {
    let end = r.index;
    let depth = 0;
    while (end < m.length) {
      const ch = m[end];
      if (ch === '{') depth++;
      else if (ch === '}') depth = Math.max(0, depth - 1);
      else if (depth === 0 && ch === ';') { end++; break; }
      else if (depth === 0 && ch === '\n') {
        const soFar = src.slice(r.index, end);
        if (/\bfrom\s*['"][^'"]*['"]\s*$|^import\s*['"][^'"]*['"]\s*$/.test(soFar)) break;
      }
      end++;
    }
    if (end > r.index && src[end - 1] === '\r') end--;
    const text = src.slice(r.index, end);
    lastEnd = end;
    const mm = text.match(/^import\s*\{([^}]*)\}\s*from\s*(['"])(.*?)\2/s);
    if (mm && mm[3] === spec) existing = { start: r.index, end, names: mm[1].split(',').map((s) => s.trim()).filter(Boolean) };
  }
  if (existing) {
    const add = wanted.filter((n) => !existing.names.includes(n));
    if (!add.length) return null;
    const all = existing.names.concat(add);
    return { from: existing.start, to: existing.end, before: src.slice(existing.start, existing.end), after: `import { ${all.join(', ')} } from '${spec}';`, added: add, merged: true };
  }
  const at = lastEnd < 0 ? 0 : lastEnd;
  const nl = src.includes('\r\n') ? '\r\n' : '\n';
  return { from: at, to: at, before: '', after: (lastEnd < 0 ? '' : nl) + `import { ${wanted.join(', ')} } from '${spec}';` + (lastEnd < 0 ? nl : ''), added: wanted, merged: false };
}

// ── the state module ──────────────────────────────────────────────────
function buildModule(oldText, decls, names, nl, relFile) {
  const setterText = (n) => `export function ${setterOf(n)}(v) {${nl}  ${n} = v;${nl}}`;
  const declLines = names.map((n) => decls[n].text).join(nl);
  const setters = names.map(setterText).join(nl);
  if (oldText == null) {
    return [`// Shared state moved from ${relFile}. An imported let can be read but not written: each one has a setter.`, '', declLines, '', setters, ''].join(nl);
  }
  const m = mask(oldText);
  const re = /^export\s+let\b/gm;
  let lastEnd = -1;
  for (let r; (r = re.exec(m)); ) {
    const e = exprEnd(m, r.index, { stopComma: false });
    lastEnd = lineEndIdx(oldText, e);
    if (lastEnd > 0 && oldText[lastEnd - 1] === '\r') lastEnd--;
  }
  let out = oldText;
  if (lastEnd >= 0) out = out.slice(0, lastEnd) + nl + declLines + out.slice(lastEnd);
  else out = declLines + nl + nl + out;
  out = out.replace(/[ \t\r\n]*$/, '') + nl + setters + nl;
  return out;
}

// ── checks after ──────────────────────────────────────────────────────
function countAfter(newSrc, newMod, names) {
  const m = mask(newSrc);
  const mm = mask(newMod);
  const rows = [];
  for (const n of names) {
    const declOrig = (m.match(new RegExp(`^let\\s+${esc(n)}\\b`, 'gm')) || []).length;
    const declMod = (mm.match(new RegExp(`^export\\s+let\\s+${esc(n)}\\b`, 'gm')) || []).length;
    const setDef = (mm.match(new RegExp(`^export\\s+function\\s+${esc(setterOf(n))}\\s*\\(`, 'gm')) || []).length;
    const left = findWrites(newSrc, m, [n], []).edits.length;
    const calls = (m.match(new RegExp(`(^|[^\\w$.])${esc(setterOf(n))}\\s*\\(`, 'g')) || []).length;
    rows.push({ n, declOrig, declMod, setDef, left, calls });
  }
  return rows;
}
function syntaxCheck(text, label) {
  try {
    execFileSync(process.execPath, ['--input-type=module', '--check'], { input: text, stdio: ['pipe', 'ignore', 'pipe'] });
    return null;
  } catch (e) {
    return `${label}: ${String(e.stderr || e.message).split('\n').filter((l) => /Error/.test(l))[0] || 'syntax error'}`;
  }
}

// ── main ──────────────────────────────────────────────────────────────
const src = fs.readFileSync(FILE, 'utf8');
const nl = (src.match(/\r\n/g) || []).length > (src.match(/\n/g) || []).length / 2 ? '\r\n' : '\n';
const m = mask(src);
const modOld = fs.existsSync(TO) ? fs.readFileSync(TO, 'utf8') : null;
const relFile = path.relative(path.dirname(TO), FILE).split(path.sep).join('/');

// conflicts: setter names already used, names already in the module
const conflicts = [];
const modMask = modOld == null ? '' : mask(modOld);
for (const n of NAMES) {
  const s = setterOf(n);
  if (new RegExp(`(^|[^\\w$.])${esc(s)}(?![\\w$])`).test(m)) conflicts.push(`${n}: "${s}" already appears in ${path.basename(FILE)} — pick another with --setter ${n}=<name>`);
  if (modOld != null && new RegExp(`(^|[^\\w$.])${esc(s)}(?![\\w$])`).test(modMask)) conflicts.push(`${n}: "${s}" already appears in ${path.basename(TO)}`);
  if (modOld != null && new RegExp(`^export\\s+let\\s+${esc(n)}\\b`, 'm').test(modMask)) conflicts.push(`${n}: already declared in ${path.basename(TO)}`);
}
const { decls, warns: declWarns } = findDecls(src, m, NAMES);
const found = NAMES.filter((n) => decls[n]);
const skip = found.map((n) => [decls[n].start, decls[n].cutEnd - 1]);
const { edits, warns: writeWarns, reads } = findWrites(src, m, found, skip);

const writesBy = Object.fromEntries(found.map((n) => [n, edits.filter((e) => e.name === n).length]));
const wanted = [];
for (const n of found) {
  if (reads[n] > 0 || writesBy[n] > 0) wanted.push(n);
  if (writesBy[n] > 0) wanted.push(setterOf(n));
}
const imp = wanted.length ? importEdit(src, m, spec, wanted) : null;

console.log(`file   ${path.relative(process.cwd(), FILE)} (${src.split('\n').length} lines, ${nl === '\r\n' ? 'CRLF' : 'LF'})`);
console.log(`module ${path.relative(process.cwd(), TO)} (${modOld == null ? 'new' : 'extend'}), import from '${spec}'`);
console.log('');
console.log('name               decl line  writes  reads  setter');
for (const n of NAMES) {
  const d = decls[n];
  console.log(`${n.padEnd(18)} ${String(d ? d.line : '-').padStart(9)}  ${String(d ? writesBy[n] : '-').padStart(6)}  ${String(d ? reads[n] : '-').padStart(5)}  ${setterOf(n)}`);
}
const allWarns = [...declWarns, ...writeWarns];
if (conflicts.length) {
  console.log('');
  for (const c of conflicts) console.log('CONFLICT ' + c);
}
if (allWarns.length) {
  console.log('');
  for (const w of allWarns) console.log('WARN ' + w);
}
if (!opt.quiet) {
  console.log('');
  console.log('edits in ' + path.basename(FILE) + ':');
  for (const n of found) console.log(`  - L${decls[n].line}: ${src.slice(decls[n].start, decls[n].cutEnd).trimEnd()}`);
  for (const e of edits) console.log(`  ~ L${e.line}: ${e.before.replace(/\s+/g, ' ')}  →  ${e.after.replace(/\s+/g, ' ')}`);
  if (imp) console.log(`  + import: ${imp.merged ? 'add ' + imp.added.join(', ') + ' to the existing line' : imp.after.trim()}`);
}
if (conflicts.length) process.exit(2);
if (!found.length) {
  console.log('\nnothing to move');
  process.exit(1);
}

// apply: every change as a [from, to, text] on the original, last first
const changes = [];
for (const n of found) changes.push({ from: decls[n].start, to: decls[n].cutEnd, text: '' });
for (const e of edits) changes.push({ from: e.from, to: e.to, text: e.after });
if (imp) changes.push({ from: imp.from, to: imp.to, text: imp.after });
changes.sort((a, b) => b.from - a.from);
let newSrc = src;
for (const c of changes) newSrc = newSrc.slice(0, c.from) + c.text + newSrc.slice(c.to);
const newMod = buildModule(modOld, decls, found, nl, relFile);

// counts before → after
const rows = countAfter(newSrc, newMod, found);
let bad = 0;
console.log('');
console.log('check after          let in file  let in module  setter def  writes left  setter calls (expected)');
for (const r of rows) {
  const exp = writesBy[r.n];
  const ok = r.declOrig === 0 && r.declMod === 1 && r.setDef === 1 && r.left === 0 && r.calls === exp;
  if (!ok) bad++;
  console.log(`${(ok ? 'OK   ' : 'FAIL ') + r.n.padEnd(15)} ${String(r.declOrig).padStart(11)}  ${String(r.declMod).padStart(13)}  ${String(r.setDef).padStart(10)}  ${String(r.left).padStart(11)}  ${String(r.calls).padStart(12)} (${exp})`);
}
const syn = [syntaxCheck(newSrc, path.basename(FILE)), syntaxCheck(newMod, path.basename(TO))].filter(Boolean);
for (const s of syn) console.log('FAIL syntax ' + s);
if (!syn.length) console.log('OK   syntax (node --check on both results)');
console.log(`\nlines: ${src.split('\n').length} → ${newSrc.split('\n').length} (file), ${modOld == null ? 0 : modOld.split('\n').length} → ${newMod.split('\n').length} (module); warnings ${allWarns.length}`);

if (opt.out) {
  fs.mkdirSync(opt.out, { recursive: true });
  fs.writeFileSync(path.join(opt.out, path.basename(FILE)), newSrc);
  fs.writeFileSync(path.join(opt.out, path.basename(TO)), newMod);
  console.log(`wrote ${path.join(opt.out, path.basename(FILE))} and ${path.basename(TO)}`);
} else if (opt.write) {
  if (bad || syn.length) {
    console.log('not written: a check failed (run without --write to see why)');
    process.exit(1);
  }
  fs.writeFileSync(FILE, newSrc);
  fs.writeFileSync(TO, newMod);
  console.log(`wrote ${path.relative(process.cwd(), FILE)} and ${path.relative(process.cwd(), TO)}`);
} else console.log('dry run: nothing written (use --out <dir> or --write)');
process.exit(bad || syn.length ? 1 : 0);
