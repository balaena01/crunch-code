// A line-oriented Mermaid sequence subset. Parse the entire diagram before
// rendering so a missing branch, activation or message never looks successful.
import { t } from './i18n.js';
import { caption, measurer, requireValid, svg } from './diagram-svg.js';

function parse(source) {
  const lines = source.split('\n');
  requireValid(lines.shift().trim() === 'sequenceDiagram');
  const people = new Map(), rows = [], stack = [];
  let depth = 0, numbered = false, messages = 0;
  function person(id, label = id, actor = false) {
    requireValid(/^[\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*$/u.test(id) && id !== 'end');
    if (!people.has(id)) people.set(id, { index: people.size, label, actor });
    requireValid(people.size <= 12);
    return people.get(id);
  }
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^%%(?!\{)/.test(line)) continue;
    requireValid(line.length <= 1024 && !line.includes(';') && rows.length < 100);
    let m;
    if ((m = /^(participant|actor)\s+(\S+)(?:\s+as\s+(.+))?$/.exec(line))) {
      requireValid(!rows.length && !people.has(m[2]));
      person(m[2], m[3], m[1] === 'actor');
    } else if (line === 'autonumber') {
      requireValid(!rows.length && !numbered);
      numbered = true;
    } else if ((m = /^(loop|alt|opt)(?:\s+(.+))?$/.exec(line))) {
      const block = { kind: m[1], label: line, level: stack.length };
      stack.push(block);
      depth = Math.max(depth, stack.length);
      requireValid(depth <= 6);
      rows.push(block);
    } else if (line === 'end' || /^else(?:\s|$)/.test(line)) {
      const block = stack.at(-1);
      requireValid(block && rows.at(-1) !== block && rows.at(-1).kind !== 'else');
      if (line === 'end') {
        stack.pop();
        rows.push({ kind: 'end', block });
      } else {
        requireValid(block.kind === 'alt' && !block.hasElse);
        block.hasElse = true;
        rows.push({ kind: 'else', label: line, level: block.level });
      }
    } else if ((m = /^Note\s+(left of|right of|over)\s+([^,:\s]+)(?:\s*,\s*([^,:\s]+))?\s*:\s*(.+)$/i.exec(line))) {
      const side = m[1].toLowerCase();
      requireValid(!m[3] || side === 'over');
      rows.push({ kind: 'note', side, a: person(m[2]), b: person(m[3] || m[2]), label: m[4] });
    } else {
      m = /^([^\s:]+?)\s*(--?>>?)\s*([^\s:]+)\s*:\s*(.+)$/.exec(line);
      requireValid(m);
      messages++;
      rows.push({ kind: 'message', a: person(m[1]), b: person(m[3]), arrow: m[2],
        label: (numbered ? messages + '. ' : '') + m[4] });
    }
  }
  requireValid(!stack.length && messages);
  return { people: [...people.values()], rows, depth };
}

export function drawSequence(source) {
  const { people, rows, depth } = parse(source);
  const wrap = measurer();
  const gap = 164, inset = 16 + 7 * depth;
  const left = rows.some((r) => r.side === 'left of' && !r.a.index);
  const right = rows.some((r) => r.side === 'right of' && r.a.index === people.length - 1);
  const first = inset + (left ? gap : gap / 2);
  for (const p of people) {
    p.x = first + p.index * gap;
    p.name = wrap(p.label, gap - 38);
  }
  const width = people.at(-1).x + (right ? gap : gap / 2) + inset;
  const top = people.some((p) => p.actor) ? 43 : 12;
  const header = Math.max(...people.map((p) => p.name.height)) + 14;
  const start = top + header;
  let y = start + 12;
  const drawing = svg('g', { class: 'md-sequence' });
  function line(d, dashed = false, color = 'currentColor') {
    drawing.append(svg('path', { d, fill: 'none', stroke: color, 'stroke-width': 1.6, 'stroke-dasharray': dashed ? '5 4' : 'none' }));
  }
  function box(x, y, w, h, color) {
    drawing.append(svg('rect', { x, y, width: w, height: h, rx: 5, style: 'stroke:' + color }));
  }
  for (const p of people) {
    if (p.actor) {
      const x = p.x;
      drawing.append(svg('circle', { cx: x, cy: 11, r: 5, stroke: 'currentColor', fill: 'none', 'stroke-width': 1.6 }));
      line('M' + x + ' 16v12m-10 -7h20m-18 15l8 -8 8 8');
    } else box(p.x - gap / 2 + 10, top, gap - 20, header, 'currentColor');
    caption(drawing, p.name.lines, p.x, top + header / 2);
  }
  for (const r of rows) {
    if (r.kind === 'message') {
      const a = r.a.x, b = r.b.x;
      const label = wrap(r.label, (Math.abs(b - a) || gap) - 22);
      const message = svg('g', { class: 'md-sequence-message' });
      caption(message, label.lines, (a + b) / 2, y + label.height / 2);
      drawing.append(message);
      y += label.height + 6;
      const dashed = r.arrow.startsWith('--');
      const color = dashed ? 'var(--mint)' : 'currentColor';
      line('M' + a + ' ' + y + (a === b ? 'h38v19h-38' : 'H' + b), dashed, color);
      if (a === b) y += 19;
      if (r.arrow.endsWith('>>')) {
        const dx = b > a ? -9 : 9;
        drawing.append(svg('path', { d: 'M' + b + ' ' + y + 'l' + dx + ' -5v10Z', fill: color }));
      }
      y += 14;
    } else if (r.kind === 'note') {
      const x = (r.a.x + r.b.x) / 2 + (r.side === 'over' ? 0 : r.side === 'left of' ? -gap / 2 : gap / 2);
      const w = Math.abs(r.a.x - r.b.x) + gap - 22;
      const label = wrap(r.label, w - 16);
      box(x - w / 2, y, w, label.height + 12, 'var(--gold)');
      caption(drawing, label.lines, x, y + label.height / 2 + 6);
      y += label.height + 24;
    } else if (r.kind === 'end') {
      const { x, top } = r.block;
      drawing.append(svg('path', { d: 'M' + x + ' ' + top + 'H' + (width - x) + 'V' + y + 'H' + x + 'Z',
        fill: 'none', stroke: 'var(--ink2)', 'stroke-width': 1.2 }));
      y += 10;
    } else {
      const x = 8 + 7 * r.level;
      if (r.kind === 'else') line('M' + x + ' ' + y + 'H' + (width - x), true, 'var(--ink2)');
      else {
        r.x = x;
        r.top = y;
      }
      const label = wrap(r.label, width - 2 * x - 24);
      box(x + 1, y + 1, label.width + 18, label.height + 8, 'var(--ink2)');
      caption(drawing, label.lines, x + 10 + label.width / 2, y + 5 + label.height / 2);
      y += label.height + 18;
    }
  }
  requireValid(y <= 8000);
  const height = y + 8;
  const chart = svg('svg', { viewBox: '0 0 ' + width + ' ' + height, width, height, role: 'img', 'aria-label': t('tr.flow.sequence') });
  for (const p of people) chart.append(svg('path', { d: 'M' + p.x + ' ' + start + 'V' + y,
    stroke: 'var(--ink2)', opacity: 0.6, 'stroke-dasharray': '4 4' }));
  chart.append(drawing);
  return chart;
}
