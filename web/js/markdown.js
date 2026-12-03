// The LOG's Markdown (transcript.js): a small, safe subset. Everything is escaped first; only these come back as
// HTML: code blocks (```), headings (# … ####), lists (- * 1., nested, task boxes - [ ] / - [x]), tables (GFM: a row of cells, then a row of dashes),
// paragraphs, and inline code, bold, italic and a picture's name. No links, no raw HTML (a <br> in a table cell is
// the one exception: tables cannot hold a line break otherwise).
// It is called again and again while the text streams in: a table shows once its row of dashes is complete.
import { ic } from './icons.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const inline = (s) =>
  esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\s*\)/g, (_, alt, src) => `<span class="md-imgref">${ic('image')}${alt || src.split(/[\\/]/).pop()}</span>`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');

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
const itemHtml = (it) => {
  const box = it.task == null ? '' : `<i class="md-box" aria-hidden="true">${it.task ? ic('check') : ''}</i>`;
  const cls = it.task == null ? '' : ` class="md-task${it.task ? ' done' : ''}"`;
  return `<li${cls}>${box}${it.lines.map(inline).join('<br>')}${it.kids.join('')}</li>`;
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
