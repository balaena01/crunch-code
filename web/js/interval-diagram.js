// Recognize complete groups only. Column order comes from the delimiters,
// never from pixel offsets or from the meaning of any label.
import { t } from './i18n.js';

const TITLE = /^\[(?!\s*\])[^\[\]]{1,128}\]$/;
const VALUE = /^\((?:[\p{L}_][\p{L}\p{N}_.-]*=)?[+-]?(?:\d+(?:\.\d+)?|\.\d+)\)$/u;

function parse(source) {
  const lines = source.split('\n').map((line) => line.trim());
  const groups = [];
  for (let i = 0; i < lines.length;) {
    const [title, row, details, numbers] = lines.slice(i, i + 4);
    if (!TITLE.test(title) || !row?.startsWith('|<-') || !details || !numbers || groups.length >= 8) return;
    const spans = row.slice(1).split('|');
    const tail = spans.pop();
    if (spans.length < 2 || spans.length > 16 || (tail && !TITLE.test(tail))) return;
    const names = [];
    for (const span of spans) {
      if (span.length > 256) return;
      const label = /^<-+ +(\S(?:.*\S)?) +-+>$/.exec(span)?.[1];
      if (!label || label.includes('->') || label.includes('<-')) return;
      names.push(label);
    }
    if (tail) names.push(tail);
    // A single space can occur within a description, or between two values.
    const descriptions = details.split(/ {2,}|\t+/);
    const values = numbers.split(/[ \t]+/);
    if (names.length > 16 || descriptions.length !== names.length || values.length !== names.length) return;
    if (!values.every((v) => v.length <= 128 && VALUE.test(v))) return;
    if (details.includes('|') || names.some((n) => n.length > 128) || descriptions.some((d) => !d.trim() || d.length > 128)) return;
    groups.push({ title, cells: names.map((name, j) => [name, descriptions[j], values[j]]) });
    i += 4;
    while (lines[i] === '') i++;
  }
  return groups;
}

function element(tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

export function drawIntervals(source) {
  const groups = parse(source);
  if (!groups?.length) return;
  const chart = element('div', 'md-intervals');
  chart.setAttribute('role', 'group');
  chart.setAttribute('aria-label', t('tr.flow.intervals'));
  if (groups.some((g) => g.cells.length > 2)) {
    chart.append(element('div', 'md-interval-hint', t('tr.flow.scroll')));
  }
  for (const { title, cells } of groups) {
    const row = element('div', 'md-interval-row');
    row.tabIndex = 0;
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', title);
    for (const [name, description, value] of cells) {
      const cell = element('div', 'md-interval-cell');
      cell.append(element('span', 'md-interval-name', name), element('span', 'md-interval-detail', description),
        element('span', 'md-interval-value', value));
      row.append(cell);
    }
    chart.append(element('div', 'md-interval-title', title), row);
  }
  return chart;
}
