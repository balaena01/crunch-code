// The LOG's Markdown (transcript.js): a small, safe subset. Everything is escaped first; only these come back as
// HTML: code blocks (```), headings (# … ####), lists (- * 1., nested, task boxes - [ ] / - [x]), tables (GFM: a row of cells, then a row of dashes),
// paragraphs, maths (LaTeX, below), and inline code, bold, italic and a picture's name. No links, no raw HTML (a <br>
// in a table cell is the one exception: tables cannot hold a line break otherwise).
// It is called again and again while the text streams in: a table shows once its row of dashes is complete, a
// formula once its closing delimiter has come.
import { ic } from './icons.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ── maths ──
// LaTeX becomes MathML, which the browser draws itself. The converter is Temml (web/vendor/temml/, MIT, fetched by
// scripts/fetch-temml.mjs); the page loads it the first time a message has a formula, so a LOG without maths loads
// nothing more. Until it has loaded, a formula shows as written.
//   display: "$$ … $$" and "\[ … \]" (inside a line, or over lines of their own: the opening line starts with the
//            delimiter, a later line ends with the closing one, with no blank line or ``` between them)
//   inline:  "\( … \)" and "$ … $"
// "$ … $" is strict, so a shell variable ($S, $HOME/$USER) or a price ($5) stays text: the opening "$" has no letter,
// digit or "\" just before it and no space just after it; the closing "$" is the first "$" after it, with no space
// just before it and no letter, digit, "{" or "$" just after it. "\$" is never a delimiter. Code (inline and
// blocks) is never maths. A formula Temml cannot read, or a formula still open while the text streams in, stays as
// it was written. Copying a selection gives the formulas as written (copyMath).
const VENDOR = '/vendor/temml/';
const MATH_MAX = 4000; // characters of one formula; a longer one stays text
let engine = null; // Temml, once loaded
let loading = false;
const mathCache = new Map(); // "D…" / "I…" + the formula → its MathML ('' when Temml could not read it)

// the tests (Node) hand Temml in here
export function useMathEngine(e) {
  engine = e || null;
  mathCache.clear();
}

const asWritten = (src) => esc(src).replace(/\n/g, '<br>');
// src: the formula as written, delimiters included; tex: what is inside them
function mathHtml(src, tex, display) {
  const cls = `md-math${display ? ' display' : ''}`;
  if (!engine) {
    loadMath();
    return `<span class="${cls} wait" data-src="${esc(src)}" data-tex="${esc(tex)}">${asWritten(src)}</span>`;
  }
  const key = (display ? 'D' : 'I') + tex;
  let html = mathCache.get(key);
  if (html == null) {
    html = '';
    if (tex.length <= MATH_MAX) {
      try {
        // trust: false keeps out what would fetch or link (\includegraphics, \href, \url, \html…)
        html = engine.renderToString(tex, { displayMode: display, annotate: true, throwOnError: true, trust: false, maxExpand: 300, maxSize: 30 });
      } catch {
        html = '';
      }
    }
    if (mathCache.size >= 500) mathCache.clear();
    mathCache.set(key, html);
  }
  return html ? `<span class="${cls}" data-src="${esc(src)}">${html}</span>` : asWritten(src);
}

// the first formula on the page: Temml's CSS and script from our own server, then the formulas waiting are drawn
function loadMath() {
  if (loading || typeof document === 'undefined') return;
  loading = true;
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = `${VENDOR}Temml-Local.css`;
  document.head.appendChild(css);
  const s = document.createElement('script');
  s.src = `${VENDOR}temml.min.js`;
  s.onload = () => {
    engine = window.temml || null;
    if (!engine) return;
    document.querySelectorAll('.md-math.wait').forEach((el) => {
      el.outerHTML = mathHtml(el.dataset.src, el.dataset.tex, el.classList.contains('display'));
    });
  };
  // no script: the formulas stay as written (and it is not asked for again)
  document.head.appendChild(s);
  document.addEventListener('copy', copyMath);
}

// copying a selection with formulas in it puts them on the clipboard as written ($…$, \[…\]), not as the symbols
// drawn; a selection inside one formula copies that whole formula
function copyMath(e) {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !e.clipboardData) return;
  const range = sel.getRangeAt(0);
  const anc = range.commonAncestorContainer;
  const host = anc.nodeType === 1 ? anc : anc.parentElement;
  const one = host && host.closest('.md-math[data-src]');
  if (one) {
    e.clipboardData.setData('text/plain', one.dataset.src);
    e.preventDefault();
    return;
  }
  const frag = range.cloneContents();
  const maths = frag.querySelectorAll('.md-math[data-src]');
  if (!maths.length) return;
  maths.forEach((m) => m.replaceWith(document.createTextNode(m.dataset.src)));
  // innerText needs a box on the page: it gives the line breaks between paragraphs and items as the page shows them
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-99999px;top:0;white-space:pre-wrap';
  box.appendChild(frag);
  document.body.appendChild(box);
  const text = box.innerText;
  box.remove();
  e.clipboardData.setData('text/plain', text);
  e.preventDefault();
}

const NOT_BEFORE_OPEN = /[A-Za-z0-9\\]/;
const NOT_AFTER_CLOSE = /[A-Za-z0-9{$]/;
const HELD = /[]/;
// the formulas in one line of text (code spans already held): each becomes a placeholder from hold()
function findMath(t, hold) {
  let out = '';
  let i = 0;
  while (i < t.length) {
    const c = t[i];
    const d = t[i + 1];
    if (c === '\\' && (d === '(' || d === '[')) {
      const close = d === '(' ? '\\)' : '\\]';
      const j = t.indexOf(close, i + 2);
      const tex = j > 0 ? t.slice(i + 2, j) : '';
      if (tex.trim() && !HELD.test(tex)) {
        out += hold(mathHtml(t.slice(i, j + 2), tex.trim(), d === '['));
        i = j + 2;
        continue;
      }
      out += c + d;
      i += 2;
      continue;
    }
    if (c === '\\' && d === '$') {
      out += '\\$';
      i += 2;
      continue;
    }
    if (c === '$' && !NOT_BEFORE_OPEN.test(t[i - 1] || '')) {
      const wide = d === '$';
      const from = i + (wide ? 2 : 1);
      // "$$ … $$" may have spaces inside; "$ … $" may not, just inside either "$"
      const j = wide ? t.indexOf('$$', from) : t.indexOf('$', from);
      const tex = j > 0 ? t.slice(from, j) : '';
      const end = j + (wide ? 2 : 1);
      const ok = j > 0 && tex.trim() && !HELD.test(tex) && !NOT_AFTER_CLOSE.test(t[end] || '') && t[j - 1] !== '\\' && (wide || (!/\s/.test(tex[0]) && !/\s/.test(tex[tex.length - 1])));
      if (ok) {
        out += hold(mathHtml(t.slice(i, end), tex.trim(), wide));
        i = end;
        continue;
      }
      out += wide ? '$$' : '$';
      i = from;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// inline Markdown of one line. Code spans and formulas are held out of the escaping and the bold / italic rules
// (a formula has "<", "&" and "*" of its own) and put back at the end
const inline = (s) => {
  const held = [];
  const hold = (html) => `${held.push(html) - 1}`;
  let t = String(s).replace(/[]/g, '');
  t = t.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${esc(code)}</code>`));
  t = findMath(t, hold);
  return esc(t)
    .replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\s*\)/g, (_, alt, src) => `<span class="md-imgref">${ic('image')}${alt || src.split(/[\\/]/).pop()}</span>`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/(\d+)/g, (_, k) => held[k]);
};

// a display formula over lines of their own, from line i: { html, next } (next: the line after it), or null.
// While the closing line has not come, it is not one yet (its lines show as text)
const DISPLAY_OPEN = /^(\s*)(\$\$|\\\[)(.*)$/;
function displayAt(lines, i) {
  const m = lines[i].match(DISPLAY_OPEN);
  if (!m) return null;
  const close = m[2] === '$$' ? '$$' : '\\]';
  // a closing delimiter on the opening line: an inline one (findMath), not lines of their own
  if (m[3].includes(close)) return null;
  const body = [m[3]];
  for (let j = i + 1; j < lines.length; j++) {
    const line = lines[j];
    if (!line.trim() || /^\s*```/.test(line)) return null;
    const end = line.trimEnd();
    if (end.endsWith(close) && !end.endsWith(`\\${close}`)) {
      body.push(end.slice(0, -close.length));
      const tex = body.join('\n').trim();
      if (!tex) return null;
      const src = [lines[i].trim(), ...lines.slice(i + 1, j).map((l) => l.trim()), end.trim()].join('\n');
      return { html: `<div class="md-eq">${mathHtml(src, tex, true)}</div>`, indent: indentOf(m[1]), next: j + 1 };
    }
    body.push(line);
  }
  return null;
}

// ── tables ──
// "| a | b \| c |" → ['a', 'b | c']: the outer pipes are optional, "\|" is a pipe inside a cell
function cellsOf(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '|') {
      out.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  out.push(cur.trim());
  return out;
}
// the row of dashes under the head: "|---|:--:|--:|" (it has a pipe, so a plain "---" is not one)
const DASHES = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const alignOf = (c) => (/^:-+:$/.test(c) ? 'center' : /^-+:$/.test(c) ? 'right' : '');
// a cell's text: inline Markdown, and <br> as a line break
const cellHtml = (s) => inline(s).replace(/&lt;br\s*\/?&gt;/gi, '<br>');
// a table starts at line i: the head row and the row of dashes under it, with as many cells
function tableAt(lines, i) {
  const line = lines[i];
  const next = lines[i + 1];
  if (!line.includes('|') || next == null || !next.includes('|') || !DASHES.test(next)) return null;
  const head = cellsOf(line);
  const aligns = cellsOf(next).map(alignOf);
  return head.length === aligns.length ? { head, aligns } : null;
}
function tableHtml(head, aligns, rows) {
  const td = (tag, text, k) => `<${tag}${aligns[k] ? ` style="text-align:${aligns[k]}"` : ''}>${cellHtml(text)}</${tag}>`;
  // a row has the head's number of cells: missing ones are empty, extra ones are left out (as GitHub does)
  const row = (cells, tag) => `<tr>${head.map((_, k) => td(tag, cells[k] || '', k)).join('')}</tr>`;
  return `<div class="md-table"><table><thead>${row(head, 'th')}</thead>${rows.length ? `<tbody>${rows.map((r) => row(r, 'td')).join('')}</tbody>` : ''}</table></div>`;
}

// ── lists ──
// A list item: "- a", "* a", "3. a" after any indent (a tab counts 4). Lists nest by the indent: a deeper item opens
// a list inside the item above it. A numbered list starts at the number written first ("3." → <ol start="3">), so
// the numbers stay right when something else came between its items. Inside a list, a blank line does not end it
// when an item comes next, and a line indented under an item continues that item's text.
const LIST_ITEM = /^(\s*)(?:([-*])|(\d+)\.)\s+(.*)$/;
// a task item (GFM): "- [ ] to do", "- [x] done" — a box instead of the bullet, our pixel check in it when done
const TASK = /^\[([ xX])\]\s+/;
const indentOf = (s) => s.replace(/\t/g, '    ').length;
// an item's lines: text, or { html } for a display formula under it (a block: no <br> next to it)
const itemBody = (lines) => lines.map((l, k) => (typeof l === 'string' ? (k && typeof lines[k - 1] === 'string' ? '<br>' : '') + inline(l) : l.html)).join('');
const itemHtml = (it) => {
  const box = it.task == null ? '' : `<i class="md-box" aria-hidden="true">${it.task ? ic('check') : ''}</i>`;
  const cls = it.task == null ? '' : ` class="md-task${it.task ? ' done' : ''}"`;
  return `<li${cls}>${box}${itemBody(it.lines)}${it.kids.join('')}</li>`;
};
const listHtml = (L) => `<${L.tag}${L.tag === 'ol' && L.start !== 1 ? ` start="${L.start}"` : ''}>${L.items.map(itemHtml).join('')}</${L.tag}>`;

export function renderMarkdown(src) {
  const out = [];
  let para = [];
  // the open lists, outermost first: { tag, indent, start, items: [{ lines, kids }] }
  const stack = [];
  let code = null;
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  // close the innermost list: into the item it hangs from, or into the page
  const closeList = () => {
    const L = stack.pop();
    const html = listHtml(L);
    if (stack.length) {
      const parent = stack[stack.length - 1];
      parent.items[parent.items.length - 1].kids.push(html);
    } else out.push(html);
  };
  const flushList = () => {
    while (stack.length) closeList();
  };
  const addItem = (indent, tag, num, text) => {
    while (stack.length && indent < stack[stack.length - 1].indent) closeList();
    let top = stack[stack.length - 1];
    if (top && indent === top.indent && top.tag !== tag) {
      closeList();
      top = stack[stack.length - 1];
    }
    if (!top || indent > top.indent || top.tag !== tag) {
      // a list inside the last item needs an item to hang from; without one it starts at this level
      if (top && !top.items.length) closeList();
      stack.push({ tag, indent, start: num == null ? 1 : Number(num), items: [] });
    }
    const task = text.match(TASK);
    stack[stack.length - 1].items.push({ lines: [task ? text.slice(task[0].length) : text], kids: [], task: task ? task[1] !== ' ' : null });
  };
  const lines = String(src == null ? '' : src).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (code) {
      if (/^```/.test(line)) {
        out.push(`<pre data-lang="${esc(code.lang)}"><code>${esc(code.lines.join('\n'))}</code></pre>`);
        code = null;
      } else code.lines.push(line);
      continue;
    }
    const fence = line.match(/^```(\w*)/);
    if (fence) {
      flushPara();
      flushList();
      code = { lang: fence[1] || '', lines: [] };
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) {
      flushPara();
      flushList();
      out.push(`<h${h[1].length + 2}>${inline(h[2])}</h${h[1].length + 2}>`);
      continue;
    }
    const eq = displayAt(lines, i);
    if (eq) {
      flushPara();
      const top = stack[stack.length - 1];
      // indented under an open list's item: the formula is part of that item, after its text so far
      if (top && top.items.length && eq.indent > top.indent) top.items[top.items.length - 1].lines.push({ html: eq.html });
      else {
        flushList();
        out.push(eq.html);
      }
      i = eq.next - 1;
      continue;
    }
    const table = tableAt(lines, i);
    if (table) {
      flushPara();
      flushList();
      // the body: the rows after the dashes, up to a blank line or a line without a pipe
      const rows = [];
      let j = i + 2;
      for (; j < lines.length && lines[j].trim() && lines[j].includes('|'); j++) rows.push(cellsOf(lines[j]));
      out.push(tableHtml(table.head, table.aligns, rows));
      i = j - 1;
      continue;
    }
    const li = line.match(LIST_ITEM);
    if (li) {
      flushPara();
      addItem(indentOf(li[1]), li[2] ? 'ul' : 'ol', li[3], li[4]);
      continue;
    }
    if (!line.trim()) {
      // inside a list a blank line does not end it: it ends when a line that is neither an item nor indented comes
      flushPara();
      continue;
    }
    // a line indented under the open list's item: more of that item's text
    if (stack.length && indentOf(line.match(/^\s*/)[0]) > stack[stack.length - 1].indent) {
      const items = stack[stack.length - 1].items;
      items[items.length - 1].lines.push(line.trim());
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  if (code) out.push(`<pre data-lang="${esc(code.lang)}" class="open"><code>${esc(code.lines.join('\n'))}</code></pre>`);
  return out.join('');
}
