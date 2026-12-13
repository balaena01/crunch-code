// The LOG's Markdown (transcript.js): a small, safe subset. Everything is escaped first; only these come back as
// HTML: code blocks (```), headings (# … ####), lists (- * 1., nested, task boxes - [ ] / - [x]), tables (GFM: a row of cells, then a row of dashes),
// quotes (lines starting with ">", below), paragraphs, maths (LaTeX, below), and inline code, bold, italic,
// http(s) links (below), links to text files on this computer (a button: below) and a picture's name. No raw HTML
// (a <br> in a table cell is the one exception: tables cannot hold a line break otherwise).
// It is called again and again while the text streams in: a table shows once its row of dashes is complete, a
// formula once its closing delimiter has come. A code block and a quote have a COPY button (below).
import { ic } from './icons.js';
import { t } from './i18n.js';
import { isVideo, textLinkOf, mediaLinkOf, MARKDOWN_IMAGE } from './media.js';
import { enhanceDiagram } from './flowchart.js';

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
// a placeholder (inline, below) is H0 <its number> H1: two characters of Unicode's private use area, taken out of
// the text first
const H0 = String.fromCharCode(0xe000);
const H1 = String.fromCharCode(0xe001);
const HELD = new RegExp(`[${H0}${H1}]`);
const HELD_ALL = new RegExp(`[${H0}${H1}]`, 'g');
const HELD_REF = new RegExp(`${H0}(\\d+)${H1}`, 'g');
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

// ── links ──
// "[text](https://…)", "<https://…>" and a bare http(s) URL become a link that opens in a new tab, with
// rel="noopener noreferrer". Only http and https: any other scheme (javascript:, data:, file:) stays text (a file: link
// to a text file is the file view's button instead: "links to text files" below). Code is
// never a link, and a URL inside a formula stays part of the formula. A bare URL ends at a space, a quote, "<",
// ">", "`", a full-width punctuation mark or bracket, or hiragana (Japanese written right after it); its host name
// ends at the first character a host name cannot have. A sentence's punctuation at its end (. , ; : ! ? * _ ~ ' ")
// is not part of it, nor is a ")" or "]" with no opening one in it.
const LINK_ATTRS = 'class="md-link" target="_blank" rel="noopener noreferrer"';
const linkHtml = (url, textHtml) => `<a ${LINK_ATTRS} href="${esc(url)}">${textHtml}</a>`;
const BARE_URL = /https?:\/\/[^\s<>"'`\u{3000}-\u{309f}\u{e000}\u{e001}\u{ff01}-\u{ff0f}\u{ff1a}-\u{ff20}\u{ff3b}-\u{ff40}\u{ff5b}-\u{ff65}]+/giu;
const MD_LINK = /\[([^\]\n]+)\]\(\s*<?(https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)>?(?:\s+"[^"\n]*")?\s*\)/gi;
const ANGLE_LINK = /<(https?:\/\/[^\s<>]+)>/gi;
const HOST_CHAR = /[^A-Za-z0-9._%\-:@[\]]/;
// the host name (after any "user@"): letters, digits and . _ % - : [ ]
const hostOk = (u) => {
  const m = u.match(/^https?:\/\/(?:[^/?#@]*@)?([^/?#]+)/i);
  return !!m && !HOST_CHAR.test(m[1]) && /[A-Za-z0-9]/.test(m[1]);
};
const count = (s, c) => s.split(c).length - 1;
// a bare URL as matched → the URL: cut where its host name ends, then the sentence's punctuation off its end
function cleanUrl(u) {
  const from = u.indexOf('//') + 2;
  const rest = u.slice(from);
  const hostEnd = rest.search(/[/?#]/);
  const bad = (hostEnd < 0 ? rest : rest.slice(0, hostEnd)).search(HOST_CHAR);
  if (bad >= 0) u = u.slice(0, from + bad);
  for (;;) {
    const last = u[u.length - 1];
    if (/[.,;:!?*_~'"]/.test(last) || (last === ')' && count(u, '(') < count(u, ')')) || (last === ']' && count(u, '[') < count(u, ']'))) u = u.slice(0, -1);
    else return u;
  }
}

// ── links to local files ──
// "[x-post.md](file:///C:/…/x-post.md)", "[a.js:10](src/a.js#L10)" and a bare "file:///…/notes.md#L3-L9" whose
// target is a text file (media.js textLinkOf: Markdown, plain text, data files, logs, source code) become a button
// that opens the file in the side panel (diffview.js showFile; transcript.js hands the press to main.js). The path and
// the lines it points at are in data-path / data-from / data-to; nothing is fetched until it is pressed. A link to any
// other file, a web page or another scheme (javascript:, data:) is left as it was
const FILE_MD_LINK = /\[([^\]\n]+)\]\(\s*<?((?:[^\s()<>]|\([^\s()<>]*\))+)>?(?:\s+"[^"\n]*")?\s*\)/g;
const FILE_BARE = /file:\/\/[^\s<>"'`\u{3000}-\u{303f}\u{e000}\u{e001}\u{ff01}-\u{ff0f}\u{ff1a}-\u{ff20}\u{ff3b}-\u{ff40}\u{ff5b}-\u{ff65}]+/giu;
const fileLink = (target) => textLinkOf(target) || mediaLinkOf(target);
const fileHtml = (link, textHtml, icon = 'file') => {
  const lines = link.from ? (link.to > link.from ? `#L${link.from}-L${link.to}` : `#L${link.from}`) : '';
  return `<button type="button" class="md-file" data-path="${esc(link.path)}"${link.from ? ` data-from="${link.from}" data-to="${link.to}"` : ''} title="${esc(t('tr.view.linkTitle', { path: link.path + lines }))}">${ic(icon)}<span>${textHtml}</span></button>`;
};

const emphasis = (h) => h.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
// inline Markdown of one line. Code spans, a picture's name, links and formulas are held out of the escaping and
// the bold / italic rules (a formula has "<", "&" and "*" of its own, a URL has "_" and "*") and put back at the end
const inline = (s) => {
  const held = [];
  const hold = (html) => `${H0}${held.push(html) - 1}${H1}`;
  let t = String(s).replace(HELD_ALL, '');
  t = t.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${esc(code)}</code>`));
  // formulas before links: a URL inside a formula stays part of it
  t = findMath(t, hold);
  // (a picture's or a video's name in the text, with its mark; the thumbnail is under the reply: media.js)
  t = t.replace(MARKDOWN_IMAGE, (_, alt, src) => {
    const link = mediaLinkOf(src);
    const icon = isVideo(src) ? 'play' : 'image';
    const label = esc(alt || src.split(/[\\/]/).pop());
    return hold(link ? fileHtml(link, label, icon) : `<span class="md-imgref">${ic(icon)}${label}</span>`);
  });
  // a local file: the side panel or media viewer
  t = t.replace(FILE_MD_LINK, (m, text, target) => {
    const link = fileLink(target);
    return link ? hold(fileHtml(link, emphasis(esc(text)))) : m;
  });
  t = t.replace(MD_LINK, (m, text, url) => (hostOk(url) ? hold(linkHtml(url, emphasis(esc(text)))) : m));
  t = t.replace(ANGLE_LINK, (m, url) => (hostOk(url) ? hold(linkHtml(url, esc(url))) : m));
  t = t.replace(BARE_URL, (m) => {
    const u = cleanUrl(m);
    return hostOk(u) ? hold(linkHtml(u, esc(u))) + m.slice(u.length) : m;
  });
  t = t.replace(FILE_BARE, (m) => {
    // the sentence's punctuation and a ")" or "]" with no opening one in it are not part of it
    let u = m;
    for (;;) {
      const last = u[u.length - 1];
      if (/[.,;:!?*_~'"]/.test(last) || (last === ')' && count(u, '(') < count(u, ')')) || (last === ']' && count(u, '[') < count(u, ']'))) u = u.slice(0, -1);
      else break;
    }
    // Keep hiragana in the filename, but leave a trailing Japanese sentence outside the button.
    u = u.replace(/(\.[a-z0-9]{1,16}(?:#L\d+(?:-L?\d+)?)?)[\u3040-\u309f][^./\\]*$/i, '$1');
    const link = fileLink(u);
    return link ? hold(fileHtml(link, esc(u))) + m.slice(u.length) : m;
  });
  let html = emphasis(esc(t));
  // a held piece may hold another (a code span in a link's text)
  for (let n = 0; n < 3 && HELD.test(html); n++) html = html.replace(HELD_REF, (_, k) => held[k]);
  return html;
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

// opts.inQuote: the text inside a quote (quoteHtml): a quote in it has no COPY button of its own
export function renderMarkdown(src, opts = {}) {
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
        out.push(codeHtml(code.lang, code.lines, false, code.plainText && /^```\s*$/.test(line)));
        code = null;
      } else code.lines.push(line);
      continue;
    }
    const fence = line.match(/^```(\w*)/);
    if (fence) {
      flushPara();
      flushList();
      code = { lang: fence[1] || '', lines: [], plainText: /^```text\s*$/i.test(line) };
      continue;
    }
    const q = line.match(QUOTE);
    if (q) {
      flushPara();
      // the quote: this line and the lines right after it that start with ">" too (a blank line ends it)
      let j = i;
      while (j < lines.length && QUOTE.test(lines[j])) j++;
      const html = quoteHtml(lines.slice(i, j), !!opts.inQuote);
      const top = stack[stack.length - 1];
      // indented under an open list's item: the quote is part of that item, after its text so far
      if (top && top.items.length && indentOf(q[1]) > top.indent) top.items[top.items.length - 1].lines.push({ html });
      else {
        flushList();
        out.push(html);
      }
      i = j - 1;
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
  if (code) out.push(codeHtml(code.lang, code.lines, true));
  return out.join('');
}

// ── quotes ──
// Lines that start with ">" (after any indent), one after another, are one quote; a blank line ends it. The ">" and
// one space after it are taken off and the rest is Markdown again (paragraphs, lists, code, links, maths). A line
// that is only ">" is a blank line inside the quote: it starts a new paragraph. ">>" is a quote inside the quote.
// A ">" inside a code block is code, not a quote. A quote has a COPY button like a code block's (below); a quote
// inside it has none of its own.
const QUOTE = /^(\s*)>/;
const unquote = (line) => line.replace(/^\s*> ?/, '');

function quoteHtml(lines, inner) {
  const body = renderMarkdown(lines.map(unquote).join('\n'), { inQuote: true });
  if (inner) return `<blockquote>${body}</blockquote>`;
  listenCopy();
  const text = quoteCopyText(lines);
  return `<div class="md-quote" data-copy="${esc(text)}"><blockquote>${body}</blockquote><div class="md-code-bar">${copyButton(text, 'tr.quote.copyAria')}</div></div>`;
}

// What COPY on a quote puts on the clipboard: its words ready to paste as they are (an X post, a mail). No ">" at
// the start of any line (at every depth). Bold, italic and inline code lose their marks (** * `), a heading its
// "#", a picture's name is its alt text, "[text](url)" is "text (url)" (the URL alone when the text is the URL).
// A list keeps its numbers and bullets ("* a" becomes "- a"). The ``` lines of a code block are left out and its
// lines stay as they are. Paragraphs, and a quote inside the quote, are one blank line apart; there is no blank
// line at the start or the end.
// lines: the quote's lines as written, ">" included
export function quoteCopyText(lines) {
  const out = [];
  for (const line of copyLines(lines.map(unquote))) {
    if (line) out.push(line);
    else if (out.length && out[out.length - 1]) out.push('');
  }
  while (out.length && !out[out.length - 1]) out.pop();
  return out.join('\n');
}
// lines with one ">" already taken off → the lines to copy ('' between paragraphs)
function copyLines(lines) {
  const out = [];
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inCode) {
      if (/^```/.test(line)) inCode = false;
      else out.push(line.trimEnd());
      continue;
    }
    if (/^```/.test(line)) {
      inCode = true;
      continue;
    }
    if (QUOTE.test(line)) {
      let j = i;
      while (j < lines.length && QUOTE.test(lines[j])) j++;
      out.push('', ...copyLines(lines.slice(i, j).map(unquote)), '');
      i = j - 1;
      continue;
    }
    out.push(plainLine(line));
  }
  return out;
}
function plainLine(line) {
  if (!line.trim()) return '';
  const h = line.match(/^(#{1,4})\s+(.*)/);
  if (h) return plainInline(h[2]).trim();
  const li = line.match(LIST_ITEM);
  if (li) return `${li[1]}${li[2] ? '-' : `${li[3]}.`} ${plainInline(li[4])}`.trimEnd();
  return plainInline(line).trim();
}
const plainEmphasis = (s) => s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1$2');
// one line without its inline marks: what inline() would show, as text. Code spans, links and URLs are held out of
// the bold / italic rule (a URL may have "*" and "_" of its own), as in inline()
function plainInline(s) {
  const held = [];
  const hold = (text) => `${H0}${held.push(text) - 1}${H1}`;
  let t = String(s).replace(HELD_ALL, '');
  t = t.replace(/`([^`]+)`/g, (_, code) => hold(code));
  t = t.replace(MARKDOWN_IMAGE, (_, alt, src) => hold(alt || src.split(/[\\/]/).pop()));
  t = t.replace(MD_LINK, (m, text, url) => {
    if (!hostOk(url)) return m;
    const words = plainEmphasis(text).trim();
    return hold(!words || words === url ? url : `${words} (${url})`);
  });
  t = t.replace(ANGLE_LINK, (m, url) => (hostOk(url) ? hold(url) : m));
  t = t.replace(BARE_URL, (m) => {
    const u = cleanUrl(m);
    return hostOk(u) ? hold(u) + m.slice(u.length) : m;
  });
  t = plainEmphasis(t);
  // a held piece may hold another (a code span in a link's text)
  for (let n = 0; n < 3 && HELD.test(t); n++) t = t.replace(HELD_REF, (_, k) => held[k]);
  return t;
}

// Streaming rebuilds the Markdown on each draw. Reuse completed diagrams so
// panning and the user's choice of diagram or source survive later deltas.
export function renderLogMarkdown(el, src) {
  const html = renderMarkdown(src);
  const selector = '.md-code:not(.open) > pre:is([data-lang="mermaid" i], [data-interval-candidate])';
  const previous = /data-lang="mermaid"|data-interval-candidate/i.test(html) ? el.querySelectorAll(selector) : null;
  // Detaching a scroller can reset its offsets even when the node is reused.
  const panned = [];
  if (previous?.length) {
    for (const node of el.querySelectorAll('.md-flow-graph, .md-interval-row')) {
      const { scrollLeft, scrollTop } = node;
      if (scrollLeft || scrollTop) panned.push({ node, scrollLeft, scrollTop });
    }
  }
  el.innerHTML = html;
  if (!previous) return;
  el.querySelectorAll(selector).forEach((pre, i) => {
    const old = previous[i];
    if (old && old.dataset.lang === pre.dataset.lang && old.textContent === pre.textContent) pre.parentElement.replaceWith(old.parentElement);
    else enhanceDiagram(pre);
  });
  for (const { node, scrollLeft, scrollTop } of panned) {
    if (el.contains(node)) node.scrollTo(scrollLeft, scrollTop);
  }
}

// ── code blocks: the COPY button ──
// Every code block gets its language and a COPY button over its top right corner, in a band of its own above the
// first line (style.css), outside the <pre> so they stay put when the code scrolls sideways. The button copies the
// code exactly as it came (spaces at the start of lines, blank lines, no change). A block still open while the text
// streams in (its closing ``` has not come) has the button too: it copies what has come so far, and the block does
// not move when it closes. The LOG draws a message again on every piece of text, so "copied" is kept here
// (lastCopy) and drawn again on the new button until it ends. Inline code has no button. One click listener on the
// page handles every button (listenCopy).
const COPY_SHOWN = 1600; // ms the button says "copied" (or "could not copy")
let lastCopy = null; // { text, state: 'ok' | 'fail', until }
let listening = false;

const copyLabel = (state) => t(state === 'ok' ? 'tr.code.copied' : state === 'fail' ? 'tr.code.copyFail' : 'tr.code.copy');
// the COPY button of a code block or a quote (quoteHtml); text: what it copies
function copyButton(text, ariaKey) {
  const state = lastCopy && lastCopy.text === text && Date.now() < lastCopy.until ? lastCopy.state : '';
  return `<button type="button" class="md-copy${state ? ` ${state}` : ''}" aria-label="${esc(t(ariaKey))}">${esc(copyLabel(state))}</button>`;
}
function codeHtml(lang, lines, open, plainText = false) {
  listenCopy();
  const text = lines.join('\n');
  const bar = `<div class="md-code-bar">${lang ? `<span class="md-code-lang">${esc(lang)}</span>` : ''}${copyButton(text, 'tr.code.copyAria')}</div>`;
  const candidate = plainText && text.length <= 16000 && /^\s*\[/.test(text) && text.includes('|<-');
  return `<div class="md-code${open ? ' open' : ''}"><pre data-lang="${esc(lang)}"${candidate ? ' data-interval-candidate' : ''}${open ? ' class="open"' : ''}><code>${esc(text)}</code></pre>${bar}</div>`;
}

function listenCopy() {
  if (listening || typeof document === 'undefined') return;
  listening = true;
  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('.md-copy') : null;
    if (btn) copyCode(btn);
  });
}

const paintCopy = (btn, state) => {
  btn.classList.remove('ok', 'fail');
  if (state) btn.classList.add(state);
  btn.textContent = !state && btn.closest('.md-flow') ? t('tr.flow.copy') : copyLabel(state);
  const quote = !btn.closest('.md-code') && btn.closest('.md-quote');
  btn.title = state === 'fail' ? t(quote ? 'tr.quote.copySelected' : 'tr.code.copySelected') : '';
};

// a code block's button copies its code as it came; a quote's copies quoteCopyText (kept in data-copy)
async function copyCode(btn) {
  const box = btn.closest('.md-code, .md-quote');
  if (!box) return;
  const quote = box.classList.contains('md-quote');
  const node = box.querySelector(quote ? 'blockquote' : 'pre > code');
  if (!node) return;
  const text = quote ? box.dataset.copy || '' : node.textContent;
  const ok = await copyText(text);
  // nothing reached the clipboard: the code (the quote) is selected instead, for Ctrl+C or the long-press menu
  if (!ok) {
    if (node.parentElement.hidden) box.querySelector('.md-flow-source')?.click();
    const r = document.createRange();
    r.selectNodeContents(node);
    const sel = document.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
  const state = ok ? 'ok' : 'fail';
  lastCopy = { text, state, until: Date.now() + COPY_SHOWN };
  if (btn.isConnected) paintCopy(btn, state);
  setTimeout(() => {
    if (lastCopy && Date.now() < lastCopy.until) return;
    document.querySelectorAll('.md-copy.ok, .md-copy.fail').forEach((b) => paintCopy(b, ''));
  }, COPY_SHOWN + 50);
}

// the clipboard API where the page may use it (https, or this computer); else (a phone over plain http, e.g. through
// Tailscale without https) the old way: a hidden text box, selected, and the browser's copy command. (The file view's
// COPY uses it too: diffview.js)
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* refused: the old way below */
  }
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', ''); // no keyboard on a phone
  box.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px';
  document.body.appendChild(box);
  const before = document.activeElement; // the button: the keyboard stays where it was
  box.focus({ preventScroll: true });
  box.select();
  box.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  box.remove();
  if (before && before.isConnected && before.focus) before.focus({ preventScroll: true });
  return ok;
}
