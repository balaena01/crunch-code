// Before and after a split of one big JS file into several (Issue #8; the plan is docs/internal/split-plan.md): a moved
// function that lost an import only fails when it runs (ReferenceError), so this finds it first, from the text.
//
//   node scripts/split-check.mjs web/js/arena.js                 before = HEAD, after = the working folder
//   node scripts/split-check.mjs web/js/arena.js --moved         also: did lines only move (no line changed)?
//   node scripts/split-check.mjs web/js/arena.js --rev HEAD~1 --into web/js/mixin.js --verbose
//   node scripts/split-check.mjs web/js/arena.js --root <a copy of the repository> (after = that copy)
//   node scripts/split-check.mjs --free web/js/main.js           the names a file uses but neither declares nor imports
//
// The files after the split: the file itself, the new files named <name>-*.js beside it, the new files it imports
// (and the new files those import), and --into. "New" = not in the commit given by --rev.
// The parts that commit already had: the classes the file before adds with mixin(Target, ...Sources), read from the
// same commit. An earlier stage's parts count on both sides of 3 and 5, so each stage compares against HEAD.
// Checks (FAIL → exit 1, warn → exit 0):
//   1. every top-level name of the file before has a home after (declared at the top of one of the files)
//   2. no file after uses a name of the file before (its top-level names and its imports) without declaring or
//      importing it; every import from a local file names something that file exports
//   3. each class before has the same methods after, counting the classes added with mixin(Target, ...Sources),
//      before and after
//   4. the file exports, after, everything it exported before
//   5. --moved: the lines that left the file (and the parts the commit already had) are the lines that arrived
//      (indentation, "export ", comments, blank lines, import/export/mixin statements and the wrapper lines of a mixin
//      class do not count)
//   6. a file of a page (an index.html in a folder above it): the page's module depth, the number of imports the
//      browser follows one after another from the page's <script type="module"> before it has every module. A warn
//      when it grows (one more round trip on a slow line: HTTP/2 at 100 ms took 130 ms longer in stage A3)
//   7. no file after writes a name it imports (x = …, x += …, x++, --x, [x] = …, ({ x } = …), for (x of …)): an
//      imported name can be read but not written, and the write throws a TypeError only when that line runs. A shared
//      `let` moved to another file is written through a function there (web/js/app-state.js setFocusId). A name of the
//      same spelling declared inside a function (a parameter, a let) is another name and does not count
// The parse is a tokenizer with scopes, not a full parser: a name declared inside a function counts for that function
// and the blocks in it; `var` is taken as block-scoped. It errs on the side of reporting less, never more.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── tokens ────────────────────────────────────────────────────────────
const KW = new Set(['break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'return', 'super', 'switch', 'this', 'throw', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'await', 'null', 'true', 'false', 'undefined', 'NaN', 'Infinity', 'arguments']);
// words that are names unless the place makes them a keyword (for … of, get/set/static/async in a class, import … as)
const SOFT = new Set(['async', 'of', 'get', 'set', 'static', 'from', 'as']);
const REGEX_AFTER = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const PUNCT3 = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??='];
const PUNCT2 = ['=>', '?.', '==', '!=', '<=', '>=', '&&', '||', '??', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>'];
const NUM = /(?:0[xXbBoO][\da-fA-F_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?n?)/y;
const ID_START = /[A-Za-z_$#À-￿]/;
const ID_PART = /[\w$À-￿]/;

export function tokenize(src) {
  const T = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  const tpl = []; // the brace depth at which each open template ${ started
  let depth = 0;
  const push = (t, v, at = line) => T.push({ t, v, line: at });
  if (src.startsWith('#!')) while (i < n && src[i] !== '\n') i++;
  // a template's text, from just after ` or after the } that ends a ${ }: ends with a 'tpl' token, or a '(' for ${
  const readTemplate = () => {
    while (i < n) {
      const c = src[i];
      if (c === '\\') {
        if (src[i + 1] === '\n') line++;
        i += 2;
        continue;
      }
      if (c === '\n') line++;
      if (c === '`') {
        i++;
        push('tpl', '`');
        return;
      }
      if (c === '$' && src[i + 1] === '{') {
        i += 2;
        tpl.push(depth);
        push('p', '(');
        return;
      }
      i++;
    }
  };
  const regexOk = () => {
    const p = T[T.length - 1];
    if (!p) return true;
    if (p.t === 'num' || p.t === 'str' || p.t === 're' || p.t === 'tpl' || p.t === 'id') return false;
    if (p.t === 'kw') return REGEX_AFTER.has(p.v);
    return !(p.v === ')' || p.v === ']' || p.v === '}');
  };
  while (i < n) {
    const c = src[i];
    if (c === '\n') {
      line++;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === '﻿' || c === ' ' || c === ' ' || c === ' ') {
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      const end = e < 0 ? n : e + 2;
      for (let k = i; k < end; k++) if (src[k] === '\n') line++;
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      const at = line;
      let s = '';
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\') {
          if (src[i + 1] === '\n') line++;
          s += src[i + 1] || '';
          i += 2;
          continue;
        }
        s += src[i++];
      }
      i++;
      push('str', s, at);
      continue;
    }
    if (c === '`') {
      i++;
      readTemplate();
      continue;
    }
    if (c === '}' && tpl.length && tpl[tpl.length - 1] === depth) {
      tpl.pop();
      i++;
      push('p', ')');
      readTemplate();
      continue;
    }
    if (ID_START.test(c)) {
      let j = i + 1;
      while (j < n && ID_PART.test(src[j])) j++;
      const w = src.slice(i, j);
      push(KW.has(w) ? 'kw' : 'id', w);
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      NUM.lastIndex = i;
      const m = NUM.exec(src);
      const len = m && m[0].length ? m[0].length : 1;
      push('num', src.slice(i, i + len));
      i += len;
      continue;
    }
    if (c === '/' && regexOk()) {
      let j = i + 1;
      let cls = false;
      while (j < n && src[j] !== '\n') {
        const d = src[j];
        if (d === '\\') {
          j += 2;
          continue;
        }
        if (d === '[') cls = true;
        else if (d === ']') cls = false;
        else if (d === '/' && !cls) break;
        j++;
      }
      j++;
      while (j < n && /[a-z]/.test(src[j])) j++;
      push('re', src.slice(i, j));
      i = j;
      continue;
    }
    const p3 = PUNCT3.find((p) => src.startsWith(p, i));
    const p2 = p3 ? null : PUNCT2.find((p) => src.startsWith(p, i) && !(p === '?.' && /[0-9]/.test(src[i + 2] || '')));
    const p = p3 || p2 || c;
    if (p === '{') depth++;
    if (p === '}') depth--;
    push('p', p);
    i += p.length;
  }
  return T;
}

// ── scopes, declarations, uses ────────────────────────────────────────
// → { top: Map(name → line), imports: Map(local → {from, name, line}), exports: Map(exported → {local, from, line}),
//     stars: [from], uses: [{name, line, scope}], classes: Map(name → {line, methods: Map(name → line), end}),
//     mixins: [{target, sources, line, end}], glueLines: Set(line) (import/export-list/mixin statements),
//     writes: [{name, line, scope}] (the uses that write the name), unresolved(): Map(name → line),
//     importWrites(): the writes to a name the file imports }
export function analyze(src) {
  const T = tokenize(src);
  const match = new Array(T.length).fill(-1);
  {
    const st = [];
    T.forEach((x, k) => {
      if (x.t !== 'p') return;
      if (x.v === '(' || x.v === '[' || x.v === '{') st.push(k);
      else if (x.v === ')' || x.v === ']' || x.v === '}') {
        const o = st.pop();
        if (o != null) {
          match[o] = k;
          match[k] = o;
        }
      }
    });
  }
  const isP = (k, v) => !!T[k] && T[k].t === 'p' && T[k].v === v;
  const isName = (k) => !!T[k] && T[k].t === 'id';
  const propAt = (k) => isP(k - 1, '.') || isP(k - 1, '?.');

  // the binding names of a pattern or a parameter list (tokens a..b), and the tokens of its default values (uses)
  const pattern = (a, b) => {
    const binds = [];
    const st = [{ kind: '(', def: false, inh: false }];
    for (let j = a; j <= b; j++) {
      const x = T[j];
      const top = st[st.length - 1];
      if (x.t === 'p' && (x.v === '{' || x.v === '[' || x.v === '(')) {
        st.push({ kind: x.v, def: top.def, inh: top.def });
        continue;
      }
      if (x.t === 'p' && (x.v === '}' || x.v === ']' || x.v === ')')) {
        if (st.length > 1) st.pop();
        continue;
      }
      if (x.t === 'p' && x.v === '=') {
        top.def = true;
        continue;
      }
      if (x.t === 'p' && x.v === ',') {
        if (!top.inh) top.def = false;
        continue;
      }
      if (x.t !== 'id' || propAt(j) || top.def) continue;
      if (top.kind === '{' && isP(j + 1, ':')) continue; // a key: { a: b } binds b
      binds.push(j);
    }
    return binds;
  };

  // arrow functions: their parameters are bindings, not uses
  const arrowParams = new Map(); // index of => → [token indices]
  const bindTok = new Set();
  // a parameter list's ( → its names: inside the ( ), a default value sees the parameters before it
  const paramOpen = new Map();
  T.forEach((x, k) => {
    if (!(x.t === 'p' && x.v === '=>')) return;
    let ids = [];
    if (isP(k - 1, ')') && match[k - 1] >= 0) {
      ids = pattern(match[k - 1] + 1, k - 2);
      paramOpen.set(match[k - 1], ids.map((j) => T[j].v));
    } else if (isName(k - 1)) ids = [k - 1];
    ids.forEach((j) => bindTok.add(j));
    arrowParams.set(k, ids);
  });
  // the targets of a destructuring assignment: [a, b] = … and ({ a, k: b } = …) (no let/const/var before the bracket;
  // a parameter's pattern binds its names and never reaches the uses)
  const destrTok = new Set();
  T.forEach((x, k) => {
    if (!(x.t === 'p' && (x.v === ']' || x.v === '}') && isP(k + 1, '=') && match[k] >= 0)) return;
    const before = T[match[k] - 1];
    if (before && before.t === 'kw' && ['let', 'const', 'var'].includes(before.v)) return;
    pattern(match[k], k).forEach((j) => destrTok.add(j));
  });
  const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=']);
  // the name at token k is written: x = …, x op= …, x++, ++x, a destructuring target, for (x of / in …)
  const writesAt = (k) => {
    const nx = T[k + 1];
    const pv = T[k - 1];
    if (nx && nx.t === 'p' && (ASSIGN.has(nx.v) || nx.v === '++' || nx.v === '--')) return true;
    if (pv && pv.t === 'p' && (pv.v === '++' || pv.v === '--')) return true;
    if (destrTok.has(k)) return true;
    const forAt = isP(k - 1, '(') ? (T[k - 2] && T[k - 2].v === 'for' ? k - 2 : T[k - 2] && T[k - 2].v === 'await' && T[k - 3] && T[k - 3].v === 'for' ? k - 3 : -1) : -1;
    return forAt >= 0 && !!nx && (nx.v === 'of' || nx.v === 'in');
  };
  const writes = []; // { name, line, scope }
  const paramScopes = []; // { close, saved }
  // a function's, method's or catch's parameter list at the ( with index open: its names are bindings (not uses),
  // they are seen by the default values after them and by the body (the next block)
  let pendingParams = null;
  const params = (open) => {
    const ids = pattern(open + 1, match[open] - 1);
    ids.forEach((q) => bindTok.add(q));
    const names = ids.map((q) => T[q].v);
    paramOpen.set(open, names);
    pendingParams = names;
  };

  const mkScope = (parent) => ({ names: new Set(), parent });
  const topScope = mkScope(null);
  let cur = topScope;
  const top = new Map();
  const imports = new Map();
  const exports = new Map();
  const stars = [];
  const uses = [];
  const classes = new Map();
  const mixins = [];
  const glueLines = new Set();
  const braces = []; // { kind: 'block'|'object'|'class', scope, nest, cls }
  let parens = 0;
  const nest = () => parens + braces.length;
  let pendingClass = null;
  let declarator = null; // { nest, exported }
  const arrowScopes = [];
  const caseAt = [];
  const colonKind = new Map(); // index of ':' → 'case' | 'label'
  let exportNext = false; // the declaration that follows `export` is exported

  const declare = (name, k, exported) => {
    if (!name) return;
    cur.names.add(name);
    if (cur === topScope && !top.has(name)) top.set(name, T[k] ? T[k].line : 0);
    if (exported) exports.set(name, { local: name, from: null, line: T[k] ? T[k].line : 0 });
  };
  const declareAll = (idx, exported) => idx.forEach((j) => declare(T[j].v, j, exported));
  const lines = (a, b) => {
    for (let l = T[a].line; l <= T[Math.min(b, T.length - 1)].line; l++) glueLines.add(l);
  };
  // a statement's end: the ';' after k at the same nesting, or k itself
  const stmtEnd = (k) => (isP(k + 1, ';') ? k + 1 : k);

  for (let k = 0; k < T.length; k++) {
    const x = T[k];
    const prev = T[k - 1];
    const next = T[k + 1];
    // a concise arrow's parameters end with the expression: a , or ; at its level, or a closing bracket below it
    while (arrowScopes.length) {
      const a = arrowScopes[arrowScopes.length - 1];
      const closing = x.t === 'p' && (x.v === ')' || x.v === ']' || x.v === '}');
      if ((x.t === 'p' && (x.v === ',' || x.v === ';') && nest() === a.nest) || (closing && nest() <= a.nest)) {
        cur = a.saved;
        arrowScopes.pop();
      } else break;
    }
    const b = braces[braces.length - 1];
    const direct = !!b && nest() === b.nest;

    if (x.t === 'p') {
      if (x.v === '{') {
        let kind;
        if (pendingClass && nest() === pendingClass.nest) kind = 'class';
        else if (!prev) kind = 'block';
        else if (prev.t === 'p') {
          if ([';', '{', '}', ')', '=>'].includes(prev.v)) kind = 'block';
          else if (prev.v === ':' && colonKind.has(k - 1)) kind = 'block';
          else kind = 'object';
        } else if (prev.t === 'kw') kind = ['else', 'try', 'finally', 'do'].includes(prev.v) ? 'block' : 'object';
        else if (prev.t === 'tpl' || prev.t === 'str' || prev.t === 'num') kind = 'object';
        else kind = 'block';
        const entry = { kind, scope: null, nest: 0, cls: null };
        if (kind === 'block' || kind === 'class') {
          entry.scope = mkScope(cur);
          cur = entry.scope;
          if (kind === 'block' && pendingParams) pendingParams.forEach((nm) => cur.names.add(nm));
        }
        if (kind === 'class') {
          entry.cls = pendingClass.rec;
          pendingClass = null;
        }
        if (kind !== 'class' && kind !== 'block') {
          // an object literal: no scope
        }
        pendingParams = kind === 'block' ? null : pendingParams;
        braces.push(entry);
        entry.nest = nest();
        continue;
      }
      if (x.v === '}') {
        const e = braces.pop();
        if (e && e.scope) cur = e.scope.parent || topScope;
        if (e && e.cls) e.cls.end = x.line;
        if (declarator && nest() < declarator.nest) declarator = null;
        continue;
      }
      if (x.v === '(' || x.v === '[') {
        parens++;
        if (paramOpen.has(k) && match[k] > k) {
          const s = mkScope(cur);
          paramOpen.get(k).forEach((nm) => s.names.add(nm));
          paramScopes.push({ close: match[k], saved: cur });
          cur = s;
        }
        continue;
      }
      if (x.v === ')' || x.v === ']') {
        if (paramScopes.length && paramScopes[paramScopes.length - 1].close === k) cur = paramScopes.pop().saved;
        parens--;
        if (declarator && nest() < declarator.nest) declarator = null;
        continue;
      }
      if (x.v === ';') {
        if (declarator && nest() === declarator.nest) declarator = null;
        continue;
      }
      if (x.v === ',' && declarator && nest() === declarator.nest) {
        // the next declarator of const a = 1, b = 2
        if (isName(k + 1)) {
          declare(T[k + 1].v, k + 1, declarator.exported);
          k++;
        } else if ((isP(k + 1, '{') || isP(k + 1, '[')) && match[k + 1] > 0) {
          declareAll(pattern(k + 1, match[k + 1]), declarator.exported);
          for (let j = k + 1; j < match[k + 1]; j++) if (T[j].t === 'id' && !bindTok.has(j)) bindTok.add(j);
        }
        continue;
      }
      if (x.v === ':') {
        if (caseAt.length && caseAt[caseAt.length - 1] === nest()) {
          caseAt.pop();
          colonKind.set(k, 'case');
        }
        continue;
      }
      if (x.v === '=>') {
        const names = (arrowParams.get(k) || []).map((j) => T[j].v);
        if (isP(k + 1, '{')) pendingParams = names;
        else {
          const s = mkScope(cur);
          names.forEach((nm) => s.names.add(nm));
          arrowScopes.push({ saved: cur, nest: nest() });
          cur = s;
        }
        continue;
      }
      continue;
    }

    if (x.t === 'kw') {
      if (propAt(k)) continue;
      // a keyword as an object key ({ default: 1 }) or a method name (delete() { … }); in an object, a method name
      // comes first or after a comma ({ a: typeof (x) } is a value)
      const objLead = !!b && b.kind === 'object' && (isP(k - 1, '{') || isP(k - 1, ','));
      if (b && direct && ((b.kind === 'object' && (isP(k + 1, ':') || (objLead && isP(k + 1, '(')))) || (b.kind === 'class' && (isP(k + 1, ':') || isP(k + 1, '('))))) {
        if (isP(k + 1, '(') && match[k + 1] > 0) {
          if (b.kind === 'class' && b.cls) b.cls.methods.set(x.v, x.line);
          params(k + 1);
        }
        continue;
      }
      if (x.v === 'class') {
        const name = isName(k + 1) && !['extends'].includes(T[k + 1].v) ? T[k + 1].v : exportNext === 'default' ? 'default' : null;
        const rec = { line: x.line, methods: new Map(), end: x.line };
        if (name) {
          declare(name, k + 1, !!exportNext && exportNext !== 'default');
          classes.set(name, rec);
          if (isName(k + 1)) bindTok.add(k + 1);
        }
        exportNext = false;
        pendingClass = { nest: nest(), rec };
        continue;
      }
      if (x.v === 'function') {
        let j = k + 1;
        if (isP(j, '*')) j++;
        if (isName(j)) {
          declare(T[j].v, j, !!exportNext && exportNext !== 'default');
          bindTok.add(j);
          j++;
        }
        exportNext = false;
        if (isP(j, '(') && match[j] > 0) params(j);
        continue;
      }
      if (x.v === 'catch' && isP(k + 1, '(') && match[k + 1] > 0) {
        params(k + 1);
        continue;
      }
      if (x.v === 'const' || x.v === 'let' || x.v === 'var') {
        const exported = !!exportNext;
        exportNext = false;
        if (isName(k + 1)) {
          declare(T[k + 1].v, k + 1, exported);
          bindTok.add(k + 1);
        } else if ((isP(k + 1, '{') || isP(k + 1, '[')) && match[k + 1] > 0) {
          const ids = pattern(k + 1, match[k + 1]);
          declareAll(ids, exported);
          ids.forEach((j) => bindTok.add(j));
          // the pattern's keys are not uses either: skip the pattern (its default values are rare and left out)
          for (let j = k + 1; j < match[k + 1]; j++) if (T[j].t === 'id') bindTok.add(j);
        }
        declarator = { nest: nest(), exported };
        continue;
      }
      if (x.v === 'case' || (x.v === 'default' && isP(k + 1, ':'))) {
        caseAt.push(nest());
        continue;
      }
      if (x.v === 'import') {
        if (isP(k + 1, '(') || isP(k + 1, '.')) continue; // import(...) and import.meta
        let j = k + 1;
        const names = [];
        if (T[j] && T[j].t === 'id' && T[j].v !== 'from' ) {
          names.push({ name: 'default', local: T[j].v, j });
          j++;
          if (isP(j, ',')) j++;
        }
        if (isP(j, '*') && T[j + 1] && T[j + 1].v === 'as' && isName(j + 2)) {
          names.push({ name: '*', local: T[j + 2].v, j: j + 2 });
          j += 3;
        }
        if (isP(j, '{') && match[j] > 0) {
          for (let q = j + 1; q < match[j]; q++) {
            if (T[q].t !== 'id' && T[q].t !== 'kw' && T[q].t !== 'str') continue;
            const name = T[q].v;
            let local = name;
            let at = q;
            if (T[q + 1] && T[q + 1].v === 'as' && T[q + 2]) {
              local = T[q + 2].v;
              at = q + 2;
              q += 2;
            }
            names.push({ name, local, j: at });
          }
          j = match[j] + 1;
        }
        if (T[j] && T[j].v === 'from') j++;
        const from = T[j] && T[j].t === 'str' ? T[j].v : null;
        for (const nm of names) {
          imports.set(nm.local, { from, name: nm.name, line: T[nm.j].line });
          topScope.names.add(nm.local);
        }
        const end = stmtEnd(j);
        lines(k, end);
        k = end;
        continue;
      }
      if (x.v === 'export') {
        const nx = T[k + 1];
        if (!nx) continue;
        if (nx.t === 'kw' && nx.v === 'default') {
          exports.set('default', { local: null, from: null, line: x.line });
          // only a class or a function right after it takes the mark; an expression does not
          const after = T[k + 2];
          exportNext = after && (after.v === 'class' || after.v === 'function' || after.v === 'async') ? 'default' : false;
          k++;
          continue;
        }
        if (isP(k + 1, '{') && match[k + 1] > 0) {
          const close = match[k + 1];
          let from = null;
          if (T[close + 1] && T[close + 1].v === 'from' && T[close + 2] && T[close + 2].t === 'str') from = T[close + 2].v;
          for (let q = k + 2; q < close; q++) {
            if (T[q].t !== 'id' && T[q].t !== 'kw') continue;
            const local = T[q].v;
            let name = local;
            if (T[q + 1] && T[q + 1].v === 'as' && T[q + 2]) {
              name = T[q + 2].v;
              q += 2;
            }
            exports.set(name, { local: from ? null : local, from, line: T[q].line, imported: from ? local : null });
            if (!from && local !== 'default') uses.push({ name: local, line: T[q].line, scope: topScope });
          }
          const end = stmtEnd(from ? close + 2 : close);
          lines(k, end);
          k = end;
          continue;
        }
        if (isP(k + 1, '*')) {
          let j = k + 2;
          if (T[j] && T[j].v === 'as' && T[j + 1]) {
            const name = T[j + 1].v;
            j += 2;
            if (T[j] && T[j].v === 'from' && T[j + 1] && T[j + 1].t === 'str') exports.set(name, { local: null, from: T[j + 1].v, imported: '*', line: x.line });
          } else if (T[j] && T[j].v === 'from' && T[j + 1] && T[j + 1].t === 'str') stars.push(T[j + 1].v);
          const end = stmtEnd(j + 1);
          lines(k, end);
          k = end;
          continue;
        }
        exportNext = true; // const / let / var / function / class / async function
        continue;
      }
      continue;
    }

    if (x.t !== 'id') continue;
    if (x.v.startsWith('#') || propAt(k)) continue;
    if (bindTok.has(k)) continue;
    // in a class body: members
    if (b && direct && b.kind === 'class') {
      if (['static', 'get', 'set', 'async'].includes(x.v) && next && (next.t === 'id' || next.t === 'kw' || isP(k + 1, '*') || isP(k + 1, '['))) continue;
      if (isP(k + 1, '(') && match[k + 1] > 0) {
        const isStatic = prev && prev.v === 'static';
        if (b.cls) b.cls.methods.set(isStatic ? `static ${x.v}` : x.v, x.line);
        params(k + 1);
      }
      continue;
    }
    // in an object literal: keys and methods
    if (b && direct && b.kind === 'object') {
      if (isP(k + 1, ':')) continue;
      const lead = prev && (isP(k - 1, '{') || isP(k - 1, ',') || isP(k - 1, '*') || ['get', 'set', 'async'].includes(prev.v));
      if (['get', 'set', 'async'].includes(x.v) && lead && next && (next.t === 'id' || next.t === 'kw' || isP(k + 1, '[') || isP(k + 1, '*'))) continue;
      if (lead && isP(k + 1, '(') && match[k + 1] > 0 && isP(match[k + 1] + 1, '{')) {
        params(k + 1);
        continue;
      }
    }
    // a label (outer: for …), and break / continue to one
    if (isP(k + 1, ':') && (!prev || isP(k - 1, ';') || isP(k - 1, '{') || isP(k - 1, '}')) && (!b || b.kind === 'block')) {
      colonKind.set(k + 1, 'label');
      continue;
    }
    if (prev && prev.t === 'kw' && (prev.v === 'break' || prev.v === 'continue')) continue;
    // async before a function or an arrow
    if (x.v === 'async' && next && (next.v === 'function' || (next.t === 'id' && isP(k + 2, '=>')) || (isP(k + 1, '(') && isP(match[k + 1] + 1, '=>')))) continue;
    // mixin(Target, A, B): the classes added to Target
    if (x.v === 'mixin' && isP(k + 1, '(') && match[k + 1] > 0) {
      const ids = [];
      for (let q = k + 2; q < match[k + 1]; q++) if (T[q].t === 'id' && (isP(q - 1, '(') || isP(q - 1, ',')) && (isP(q + 1, ',') || isP(q + 1, ')'))) ids.push(T[q].v);
      if (ids.length >= 2) {
        mixins.push({ target: ids[0], sources: ids.slice(1), line: x.line });
        lines(k, stmtEnd(match[k + 1]));
      }
    }
    uses.push({ name: x.v, line: x.line, scope: cur });
    if (writesAt(k)) writes.push({ name: x.v, line: x.line, scope: cur });
  }

  // the writes to a name the file imports (not to a name of the same spelling declared inside a function)
  const importWrites = () =>
    writes.filter((w) => {
      if (!imports.has(w.name)) return false;
      let s = w.scope;
      while (s && !s.names.has(w.name)) s = s.parent;
      return s === topScope;
    });

  const unresolved = () => {
    const out = new Map();
    for (const u of uses) {
      let s = u.scope;
      let found = false;
      while (s) {
        if (s.names.has(u.name)) {
          found = true;
          break;
        }
        s = s.parent;
      }
      if (!found && !imports.has(u.name) && !SOFT.has(u.name) && !out.has(u.name)) out.set(u.name, u.line);
    }
    return out;
  };
  return { top, imports, exports, stars, uses, writes, classes, mixins, glueLines, unresolved, importWrites };
}

// the modules a module loads before it runs, as written: import … from 'x', import 'x' (no names), export … from 'x'.
// Not import('x'): that one is loaded later, when it runs
export function moduleSpecs(src) {
  const T = tokenize(src);
  const out = [];
  const str = (j) => (T[j] && T[j].t === 'str' ? T[j].v : null);
  const isP = (j, v) => !!T[j] && T[j].t === 'p' && T[j].v === v;
  for (let k = 0; k < T.length; k++) {
    const x = T[k];
    if (x.t !== 'kw' || (x.v !== 'import' && x.v !== 'export')) continue;
    if (isP(k - 1, '.') || isP(k - 1, '?.')) continue; // a property named import
    let j = k + 1;
    if (x.v === 'import') {
      if (isP(j, '(') || isP(j, '.')) continue; // import(...) and import.meta
      if (str(j) != null) {
        out.push(str(j));
        continue;
      }
    } else if (!isP(j, '{') && !isP(j, '*')) continue; // export const / function / class / default: loads nothing
    // the list up to `from 'x'`: names, commas, `as`, `*`, a { … } group
    for (let d = 0; j < T.length; j++) {
      const y = T[j];
      if (isP(j, '{')) d++;
      else if (isP(j, '}')) d--;
      else if (d > 0) continue;
      else if (y.t === 'id' && y.v === 'from' && str(j + 1) != null) {
        out.push(str(j + 1));
        break;
      } else if (!(y.t === 'id' || isP(j, ',') || isP(j, '*'))) break;
    }
  }
  return out;
}

// ── the check ─────────────────────────────────────────────────────────
function parseArgs(argv) {
  const o = { rev: 'HEAD', into: [], moved: false, verbose: false, root: REPO, file: null, free: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--rev') o.rev = argv[++i];
    else if (a === '--into') o.into.push(...String(argv[++i] || '').split(',').filter(Boolean));
    else if (a === '--moved') o.moved = true;
    else if (a === '--verbose') o.verbose = true;
    else if (a === '--root') o.root = path.resolve(argv[++i]);
    else if (a === '--free') o.free = argv[++i];
    else if (a === '--help' || a === '-h') o.help = true;
    else if (!a.startsWith('--') && !o.file) o.file = a;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

const posix = (p) => p.split(path.sep).join('/');
const HELP = `node scripts/split-check.mjs <file> [--rev <commit>] [--into a.js,b.js] [--moved] [--root <dir>] [--verbose]
node scripts/split-check.mjs --free <file>
See the comment at the top of scripts/split-check.mjs and docs/testing.md ("大きいファイルを分けるとき").`;

function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.log(`${err.message}\n${HELP}`);
    process.exit(2);
  }
  if (o.help) {
    console.log(HELP);
    process.exit(0);
  }
  if (o.free) {
    const src = fs.readFileSync(path.resolve(o.root, o.free), 'utf8');
    const a = analyze(src);
    const free = [...a.unresolved().entries()].sort((x, y) => x[0].localeCompare(y[0]));
    console.log(`${o.free}: ${a.top.size} top-level names, ${a.imports.size} imported, ${free.length} names it neither declares nor imports (globals of the page or of Node):`);
    console.log(`  ${free.map(([nm, l]) => `${nm}:${l}`).join(' ')}`);
    process.exit(0);
  }
  if (!o.file) {
    console.log(HELP);
    process.exit(2);
  }
  const rel = posix(path.normalize(o.file));
  const git = (args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  let beforeSrc;
  try {
    beforeSrc = git(['show', `${o.rev}:${rel}`]);
  } catch {
    console.log(`FAIL ${rel} is not in ${o.rev}`);
    process.exit(1);
  }
  // files of the commit, many at once (one git process): path → text, or null when the commit has no such file
  const revFiles = (paths) => {
    const out = new Map();
    if (!paths.length) return out;
    const buf = execFileSync('git', ['cat-file', '--batch'], { cwd: REPO, input: paths.map((p) => `${o.rev}:${p}\n`).join(''), stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
    let i = 0;
    for (const p of paths) {
      const nl = buf.indexOf(10, i);
      const head = buf.toString('utf8', i, nl < 0 ? buf.length : nl);
      i = nl + 1;
      const m = /^\S+ (\S+) (\d+)$/.exec(head); // "<sha> blob <size>", or "<name> missing"
      if (!m) {
        out.set(p, null);
        continue;
      }
      const size = Number(m[2]);
      out.set(p, m[1] === 'blob' ? buf.toString('utf8', i, i + size) : null);
      i += size + 1;
    }
    return out;
  };
  const known = new Map();
  const isNew = (r) => {
    if (!known.has(r)) {
      let inRev = true;
      try {
        git(['cat-file', '-e', `${o.rev}:${r}`]);
      } catch {
        inRev = false;
      }
      known.set(r, !inRev);
    }
    return known.get(r);
  };
  const readAfter = (r) => {
    const f = path.join(o.root, r);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  };
  const resolveSpec = (fromRel, spec) => (spec && spec.startsWith('.') ? posix(path.normalize(path.join(path.dirname(fromRel), spec))) : null);

  // the files after
  const after = new Set([rel]);
  for (const f of o.into) after.add(posix(path.normalize(f)));
  const dir = path.dirname(rel);
  const base = path.basename(rel).replace(/\.m?js$/, '');
  const dirAbs = path.join(o.root, dir);
  if (fs.existsSync(dirAbs)) {
    for (const nm of fs.readdirSync(dirAbs)) {
      const r = posix(path.join(dir, nm));
      if (nm.startsWith(`${base}-`) && /\.m?js$/.test(nm) && isNew(r)) after.add(r);
    }
  }
  const parsed = new Map();
  const parse = (r) => {
    if (!parsed.has(r)) {
      const src = readAfter(r);
      parsed.set(r, src == null ? null : { src, a: analyze(src) });
    }
    return parsed.get(r);
  };
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of [...after]) {
      const p = parse(r);
      if (!p) continue;
      for (const im of p.a.imports.values()) {
        const t = resolveSpec(r, im.from);
        if (t && !after.has(t) && isNew(t) && readAfter(t) != null) {
          after.add(t);
          grew = true;
        }
      }
      for (const spec of [...p.a.stars, ...[...p.a.exports.values()].map((e) => e.from).filter(Boolean)]) {
        const t = resolveSpec(r, spec);
        if (t && !after.has(t) && isNew(t) && readAfter(t) != null) {
          after.add(t);
          grew = true;
        }
      }
    }
  }
  const files = [...after].filter((r) => {
    if (parse(r)) return true;
    console.log(`FAIL ${r}: no such file in ${o.root}`);
    return false;
  });
  const before = analyze(beforeSrc);
  // the parts the commit already had: the classes the file before adds with mixin(), from a local file it imports
  const revParts = []; // { target, cls, file, src, a }
  {
    const want = [];
    for (const mx of before.mixins) {
      for (const s of mx.sources) {
        const im = before.imports.get(s);
        const file = im && !before.classes.has(s) ? resolveSpec(rel, im.from) : null;
        if (file) want.push({ target: mx.target, cls: im.name, file });
      }
    }
    const texts = revFiles([...new Set(want.map((w) => w.file))]);
    const analyzed = new Map();
    for (const w of want) {
      const src = texts.get(w.file);
      if (src == null) continue;
      if (!analyzed.has(w.file)) analyzed.set(w.file, analyze(src));
      const a = analyzed.get(w.file);
      if (a.classes.has(w.cls)) revParts.push({ ...w, src, a });
    }
  }
  let fails = 0;
  let warns = 0;
  const fail = (s) => {
    fails++;
    console.log(`FAIL ${s}`);
  };
  const warn = (s) => {
    warns++;
    console.log(`warn ${s}`);
  };
  console.log(`split-check: ${rel} (${o.rev}) → ${files.length} file(s) in ${o.root === REPO ? 'the working folder' : o.root}: ${files.join(', ')}`);

  // the exports of a file, after (its own, re-exports, export *): name → true
  const exportCache = new Map();
  const exportsOf = (r, seen = new Set()) => {
    if (exportCache.has(r)) return exportCache.get(r);
    if (seen.has(r)) return new Set();
    seen.add(r);
    const p = parse(r);
    const out = new Set();
    if (p) {
      for (const nm of p.a.exports.keys()) out.add(nm);
      for (const spec of p.a.stars) {
        const t = resolveSpec(r, spec);
        if (t) for (const nm of exportsOf(t, seen)) if (nm !== 'default') out.add(nm);
      }
    }
    exportCache.set(r, out);
    return out;
  };

  // 1. homes of the top-level names
  const homes = new Map();
  for (const r of files) for (const nm of parse(r).a.top.keys()) homes.set(nm, [...(homes.get(nm) || []), r]);
  let lost = 0;
  for (const nm of before.top.keys()) {
    const h = homes.get(nm) || [];
    if (!h.length) {
      lost++;
      fail(`${nm} (top-level in ${rel}, line ${before.top.get(nm)}) is declared at the top of none of the files after`);
    } else if (h.length > 1) warn(`${nm} is declared at the top of ${h.length} files: ${h.join(', ')} (a copy, not a move?)`);
  }
  if (!lost) console.log(`ok   1. every top-level name of ${rel} has a home after (${before.top.size} names)`);

  // 2. uses without a declaration or an import; imports of names a local file does not export
  const oldScope = new Map();
  for (const [nm, l] of before.top) oldScope.set(nm, { kind: 'top', line: l });
  for (const [nm, im] of before.imports) oldScope.set(nm, { kind: 'import', from: im.from, name: im.name });
  let missing = 0;
  for (const r of files) {
    const p = parse(r);
    const free = p.a.unresolved();
    for (const [nm, l] of free) {
      if (!oldScope.has(nm)) continue;
      missing++;
      const o0 = oldScope.get(nm);
      const where = o0.kind === 'import' ? `${rel} imported it from '${o0.from}'` : `now at the top of ${(homes.get(nm) || ['(nowhere)']).join(', ')}`;
      fail(`${r}:${l} uses ${nm} but neither declares nor imports it (${where})`);
    }
    for (const [local, im] of p.a.imports) {
      const t = resolveSpec(r, im.from);
      if (!t || im.name === '*') continue;
      if (!parse(t)) {
        missing++;
        fail(`${r}: imports ${im.name} from '${im.from}', which is not a file (${t})`);
        continue;
      }
      if (!exportsOf(t).has(im.name)) {
        missing++;
        fail(`${r}:${im.line} imports ${im.name}${local !== im.name ? ` as ${local}` : ''} from '${im.from}', which does not export it`);
      }
    }
    if (r !== rel && [...p.a.imports.values()].some((im) => resolveSpec(r, im.from) === rel)) warn(`${r} imports ${rel} (an import cycle: the parts should import a shared file, not the file they came from)`);
  }
  if (!missing) console.log(`ok   2. every name of ${rel} that the files after use is declared or imported there, and every local import is exported`);

  // 3. class methods, with mixins
  const classAfter = (nm) => files.filter((r) => parse(r).a.classes.has(nm));
  let methodFails = 0;
  for (const [cn, crec] of before.classes) {
    const at = classAfter(cn);
    if (at.length !== 1) {
      methodFails++;
      fail(`class ${cn}: ${at.length ? `declared in ${at.length} files (${at.join(', ')})` : 'not declared in any file after'}`);
      continue;
    }
    const have = new Map(); // method → [where]
    const add = (m, where) => have.set(m, [...(have.get(m) || []), where]);
    for (const m of parse(at[0]).a.classes.get(cn).methods.keys()) add(m, `${at[0]} ${cn}`);
    const sourcesUsed = [];
    for (const r of files) {
      const p = parse(r);
      for (const mx of p.a.mixins) {
        if (mx.target !== cn) continue;
        for (const s of mx.sources) {
          // the source class: in this file, or imported from a local file
          let srcFile = p.a.classes.has(s) ? r : null;
          let srcName = s;
          if (!srcFile && p.a.imports.has(s)) {
            const im = p.a.imports.get(s);
            srcFile = resolveSpec(r, im.from);
            srcName = im.name;
          }
          const sp = srcFile && parse(srcFile);
          const sc = sp && sp.a.classes.get(srcName);
          if (!sc) {
            methodFails++;
            fail(`${r}:${mx.line} mixin(${cn}, … ${s} …): ${s} is not a class of the files after`);
            continue;
          }
          sourcesUsed.push(`${srcName} (${srcFile})`);
          for (const m of sc.methods.keys()) if (m !== 'constructor') add(m, `${srcFile} ${srcName}`);
        }
      }
    }
    // before: the class's own methods and those of the parts the commit already had
    const wasAt = new Map(); // method → where it was
    for (const [m, l] of crec.methods) wasAt.set(m, `line ${l} of ${rel}`);
    const revSources = [];
    for (const part of revParts.filter((p) => p.target === cn)) {
      revSources.push(`${part.cls} (${part.file})`);
      for (const m of part.a.classes.get(part.cls).methods.keys()) if (m !== 'constructor' && !wasAt.has(m)) wasAt.set(m, `${part.file} ${part.cls}`);
    }
    const was = [...wasAt.keys()];
    const gone = was.filter((m) => !have.has(m));
    const extra = [...have.keys()].filter((m) => !wasAt.has(m));
    const twice = [...have.entries()].filter(([, w]) => w.length > 1);
    for (const m of gone) fail(`class ${cn}: method ${m} (${wasAt.get(m)} before) is in no class after`);
    for (const m of extra) fail(`class ${cn}: method ${m} is new (${have.get(m).join(', ')}): a split only moves methods`);
    for (const [m, w] of twice) fail(`class ${cn}: method ${m} is in ${w.length} places (${w.join(', ')}): mixin would refuse it`);
    methodFails += gone.length + extra.length + twice.length;
    if (!gone.length && !extra.length && !twice.length) console.log(`ok   3. class ${cn}: ${was.length} methods before${revSources.length ? ` (with ${revSources.length} part(s) ${o.rev} already had)` : ''}, the same ${have.size} after${sourcesUsed.length ? ` (with ${sourcesUsed.join(', ')})` : ''}`);
  }
  if (!before.classes.size) console.log(`ok   3. ${rel} has no class`);

  // 4. exports of the file itself
  const exAfter = exportsOf(rel);
  const exGone = [...before.exports.keys()].filter((nm) => !exAfter.has(nm));
  for (const nm of exGone) fail(`${rel} no longer exports ${nm} (exported before, line ${before.exports.get(nm).line}): files that import it break`);
  if (!exGone.length) console.log(`ok   4. ${rel} still exports all ${before.exports.size} names it exported before`);

  // 5. lines that only moved
  if (o.moved) {
    // the lines that count: code, without indentation and a leading "export " (moving a constant to a shared file
    // exports it), not import/export-list/mixin statements, not the first and last line of a class used in a mixin
    // text of a line → where it is (file:line); into: a map to add to
    const countLines = (src, a, wrappers, file, into = new Map()) => {
      src.split(/\r?\n/).forEach((l, i) => {
        const ln = i + 1;
        if (a.glueLines.has(ln) || wrappers.has(ln)) return;
        let s = l.trim();
        if (!s || s.startsWith('//') || s.startsWith('*') || s.startsWith('/*')) return;
        s = s.replace(/^export\s+(?!default\b)/, '');
        into.set(s, [...(into.get(s) || []), `${file}:${ln}`]);
      });
      return into;
    };
    const wrapperLines = (r, a) => {
      const set = new Set();
      const mixed = new Set(files.flatMap((f) => parse(f).a.mixins.flatMap((m) => m.sources.map((s) => {
        const im = parse(f).a.imports.get(s);
        return im ? `${resolveSpec(f, im.from)}#${im.name}` : `${f}#${s}`;
      }))));
      for (const [cn, c] of a.classes) if (mixed.has(`${r}#${cn}`)) {
        set.add(c.line);
        set.add(c.end);
      }
      return set;
    };
    const B = countLines(beforeSrc, before, new Set(), rel);
    // the parts the commit already had: before as in the commit, after as in the folder (a stage may move lines into
    // one, and must not change one otherwise)
    const partFiles = [...new Set(revParts.map((p) => p.file))].filter((f) => !files.includes(f));
    for (const f of partFiles) {
      const p = revParts.find((x) => x.file === f);
      const wraps = new Set();
      for (const x of revParts.filter((y) => y.file === f)) {
        const c = x.a.classes.get(x.cls);
        wraps.add(c.line);
        wraps.add(c.end);
      }
      countLines(p.src, p.a, wraps, f, B);
    }
    const afterFiles = [...files, ...partFiles.filter((f) => parse(f))];
    for (const f of partFiles) if (!parse(f)) console.log(`       ${f} (a part ${o.rev} had) is gone from the folder: its lines count as gone`);
    let sides = afterFiles.map((r) => ({ r, m: countLines(parse(r).src, parse(r).a, wrapperLines(r, parse(r).a), r) }));
    const total = (m) => [...m.values()].reduce((n, v) => n + v.length, 0);
    // a new file with no line of the file before is a new helper (mixin.js), not moved code: named, not counted
    // (only lines with a name in them compare: "}" and "return;" are in every file)
    const named = (s) => /[A-Za-z_$][\w$]{2,}/.test(s) && !/^(return|break|continue|else|try|default)\b[^\w$]*$/.test(s);
    const helpers = sides.filter(({ r, m }) => r !== rel && total(m) && ![...m.keys()].some((s) => named(s) && B.has(s)));
    for (const { r, m } of helpers) warn(`${r} is a new file with no line of ${rel} (${total(m)} lines of new code, not counted as moved): look at it yourself`);
    sides = sides.filter((s) => !helpers.includes(s));
    const A = new Map();
    for (const { m } of sides) for (const [s, at] of m) A.set(s, [...(A.get(s) || []), ...at]);
    const goneLines = [];
    const newLines = [];
    for (const [s, at] of B) {
      const k = (A.get(s) || []).length;
      if (at.length > k) goneLines.push(...at.slice(k).map((w) => `- ${w} ${s}`));
    }
    for (const [s, where] of A) {
      const k = (B.get(s) || []).length;
      if (where.length > k) newLines.push(...where.slice(k).map((w) => `+ ${w} ${s}`));
    }
    const changed = goneLines.length + newLines.length;
    if (!changed) console.log(`ok   5. lines only moved: ${total(B)} lines of code before, the same ${total(A)} after${partFiles.length ? ` (with ${partFiles.length} part file(s) ${o.rev} already had)` : ''} (import/export/mixin statements, "export ", comments and mixin class wrappers not counted)`);
    else {
      fail(`5. ${changed} line(s) changed, not moved (${goneLines.length} only before, ${newLines.length} only after):`);
      for (const s of [...goneLines, ...newLines].slice(0, 40)) console.log(`       ${s.slice(0, 160)}`);
      if (changed > 40) console.log(`       … and ${changed - 40} more`);
    }
  }

  // 6. the page's module depth (a file of a page only: an index.html in a folder above it)
  {
    let pageDir = null;
    for (let d = path.posix.dirname(rel); d && d !== '.'; ) {
      if (fs.existsSync(path.join(o.root, d, 'index.html'))) {
        pageDir = d;
        break;
      }
      const up = path.posix.dirname(d);
      if (up === d) break;
      d = up;
    }
    // a module path as the browser asks for it: /x is from the page's folder, ./x from the module's own
    const resolveModule = (fromRel, spec) => {
      const s = String(spec).replace(/[?#].*$/, '');
      if (s.startsWith('/')) return posix(path.posix.join(pageDir, s));
      return s.startsWith('.') ? posix(path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), s))) : null;
    };
    // the module scripts of the page's .html files
    const entriesOf = (read) => {
      const htmls = fs.existsSync(path.join(o.root, pageDir)) ? fs.readdirSync(path.join(o.root, pageDir)).filter((f) => f.endsWith('.html')).map((f) => `${pageDir}/${f}`) : [];
      const texts = read(htmls);
      const out = [];
      for (const h of htmls) {
        for (const m of String(texts.get(h) || '').matchAll(/<script\b([^>]*)>/gi)) {
          const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(m[1]);
          if (/\btype\s*=\s*["']?module\b/i.test(m[1]) && src && !/^[a-z]+:/i.test(src[1])) out.push(resolveModule(h, src[1]));
        }
      }
      return [...new Set(out)];
    };
    // breadth first from the entries: module → { depth, from } (from: the module that found it first)
    const graph = (entries, read) => {
      const info = new Map();
      let level = entries.map((r) => ({ r, from: null }));
      for (let depth = 1; level.length && depth < 100; depth++) {
        const fresh = level.filter((x, i) => !info.has(x.r) && level.findIndex((y) => y.r === x.r) === i);
        const texts = read(fresh.map((x) => x.r));
        const next = [];
        for (const { r, from } of fresh) {
          const src = texts.get(r);
          if (src == null) continue;
          info.set(r, { depth, from });
          for (const spec of moduleSpecs(src)) {
            const t = resolveModule(r, spec);
            if (t && !info.has(t)) next.push({ r: t, from: r });
          }
        }
        level = next;
      }
      return info;
    };
    const chain = (g, r) => {
      const out = [];
      for (let x = r; x && out.length < 100; x = g.get(x).from) out.unshift(x);
      return out.join(' → ');
    };
    const maxDepth = (g) => Math.max(0, ...[...g.values()].map((v) => v.depth));
    if (!pageDir) console.log(`ok   6. ${rel} is not a file of a page (no index.html in a folder above it): module depth not checked`);
    else {
      const readNow = (paths) => new Map(paths.map((r) => [r, readAfter(r)]));
      const eB = entriesOf(revFiles);
      const eA = entriesOf(readNow);
      const gB = graph(eB, revFiles);
      const gA = graph(eA, readNow);
      if (!gA.has(rel) && !gB.has(rel)) console.log(`ok   6. ${pageDir}/*.html does not load ${rel}: module depth not checked`);
      else {
        const dB = maxDepth(gB);
        const dA = maxDepth(gA);
        const later = [...gA].filter(([r, v]) => gB.has(r) && v.depth > gB.get(r).depth).map(([r, v]) => `${r} (${gB.get(r).depth} → ${v.depth})`);
        if (dA > dB) {
          warn(`6. the page's module depth grows from ${dB} to ${dA} (modules from ${eA.join(', ')}): the browser waits for one more file, one after another, before it has them all`);
          for (const [r, v] of gA) if (v.depth > dB) console.log(`       depth ${v.depth}: ${chain(gA, r)}${gB.has(r) ? ` (depth ${gB.get(r).depth} before: ${chain(gB, r)})` : ''}`);
          console.log(`       a module only the moved code imports: import it also from ${rel} without names (import './x.js';), so the browser finds it as early as before`);
        } else console.log(`ok   6. the page's module depth: ${dB} before, ${dA} after (${gB.size} → ${gA.size} modules from ${eA.join(', ')})${later.length ? `; found later than before: ${later.slice(0, 6).join(', ')}${later.length > 6 ? ` and ${later.length - 6} more` : ''}` : ''}`);
      }
    }
  }

  // 7. writes to an imported name
  {
    let n = 0;
    for (const r of files) {
      const p = parse(r);
      for (const w of p.a.importWrites()) {
        n++;
        fail(`7. ${r}:${w.line} writes ${w.name}, which it imports from '${p.a.imports.get(w.name).from}': an imported name can be read but not written (a TypeError when the line runs). Write it through a function of the file that declares it (web/js/app-state.js setFocusId)`);
      }
    }
    if (!n) console.log(`ok   7. no file after writes a name it imports (${files.length} file(s))`);
  }

  if (o.verbose) {
    for (const r of files) {
      const p = parse(r);
      const free = [...p.a.unresolved().keys()].sort();
      console.log(`  ${r}: ${p.a.top.size} top-level names, ${p.a.imports.size} imports, ${p.a.exports.size} exports, ${p.a.classes.size} classes, ${p.a.mixins.length} mixin calls; globals it uses: ${free.join(' ') || '-'}`);
    }
  }
  console.log(fails ? `\n✗ split-check: ${fails} problem(s)${warns ? `, ${warns} warning(s)` : ''}` : `\n✓ split-check: ${rel}${warns ? ` (${warns} warning(s))` : ''}`);
  process.exit(fails ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
