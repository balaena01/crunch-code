// A bounded Mermaid flowchart subset for LOG messages. Unknown syntax stays source.
// No HTML, URLs, styles, or SVG markup are read from labels.
import { t } from './i18n.js';
import { caption, measurer, requireValid, svg } from './diagram-svg.js';
import { drawSequence } from './sequence-diagram.js';
import { drawIntervals } from './interval-diagram.js';

function parse(source) {
  const header = source.trim().match(/^(?:graph|flowchart)\s+(LR|RL|TD|TB|BT)\s*(?:;|\n|$)/i);
  requireValid(header);
  const nodes = new Map();
  const edges = [];
  let rest = source.trim().slice(header[0].length);
  const take = (re) => {
    const m = re.exec(rest);
    if (m) rest = rest.slice(m[0].length).trimStart();
    return m;
  };
  const node = () => {
    const id = take(/^([\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*)/u)?.[1];
    requireValid(id && !/^(?:end|subgraph|style|classDef|class|click|linkStyle|direction)$/.test(id));
    const n = nodes.get(id) || { label: id, rank: 0, incoming: 0, out: [] };
    nodes.set(id, n);
    requireValid(nodes.size <= 64);
    const open = take(/^(\(\(|\[|\(|\{)/)?.[1];
    if (open) {
      const close = { '[': ']', '(': ')', '((': '))', '{': '}' }[open];
      const quoted = take(/^"([^"]*)"/);
      const end = rest.indexOf(close);
      requireValid(quoted || end >= 0);
      const label = quoted ? quoted[1] : rest.slice(0, end).trim();
      requireValid(label && (quoted || !/[\n"()[\]{}]/.test(label)));
      requireValid(quoted || open !== '[' || !/^[/\\]|[/\\]$/.test(label));
      if (!quoted) rest = rest.slice(end);
      requireValid(rest.startsWith(close));
      rest = rest.slice(close.length).trimStart();
      n.label = label;
      n.shape = open;
    }
    return n;
  };
  const group = () => {
    const list = [node()];
    while (take(/^&/)) list.push(node());
    return list;
  };
  // Split only outside quoted labels. A statement must be consumed in full.
  const statements = rest.match(/"[^"]*"|[^";\n]+|[;"\n]/g) || [];
  let line = '';
  for (const part of [...statements, '\n']) {
    if (part !== ';' && part !== '\n') {
      line += part;
      continue;
    }
    rest = line.trim();
    line = '';
    if (!rest || /^%%(?!\{)/.test(rest)) continue;
    let from = group();
    while (rest) {
      const arrow = take(/^(<-->|-->|==>|-\.->|---)/);
      let label = '';
      if (arrow) label = take(/^\|([^|]+)\|/)?.[1] || '';
      else {
        requireValid(take(/^--\s+/));
        const end = rest.indexOf('-->');
        requireValid(end > 0);
        label = rest.slice(0, end);
        rest = rest.slice(end + 3).trimStart();
      }
      if (label) {
        label = label.trim();
        requireValid(label && (!label.includes('"') || /^"[^"]+"$/.test(label)));
        label = label.replace(/^"(.*)"$/, '$1');
      }
      const to = group();
      for (const a of from) for (const b of to) {
        requireValid(edges.length < 96);
        const edge = { a, b, label, arrow: arrow?.[1] || '-->' };
        a.out.push(edge);
        b.incoming++;
        edges.push(edge);
      }
      from = to;
    }
  }
  const ordered = [...nodes.values()];
  // Only edges to active ancestors close a cycle. Keep their direction for
  // drawing, but omit them from ranking. DFS depth is bounded by 64 nodes.
  const visit = (n) => {
    if (n.seen) return;
    n.seen = n.active = true;
    for (const edge of n.out) {
      if (edge.b.active) {
        edge.back = true;
        edge.b.incoming--;
      } else visit(edge.b);
    }
    n.active = false;
  };
  ordered.filter((n) => !n.incoming).forEach(visit);
  ordered.forEach(visit);
  const queue = ordered.filter((n) => !n.incoming);
  for (const n of queue) for (const { b, back } of n.out) {
    if (back) continue;
    b.rank = Math.max(b.rank, n.rank + 1);
    if (!--b.incoming) queue.push(b);
  }
  requireValid(edges.length && queue.length === nodes.size);
  return { direction: header[1].toUpperCase(), nodes: ordered, edges };
}

function measure(wrap, n) {
  const { lines, width: w } = wrap(n.label);
  n.lines = lines;
  n.w = Math.max(60, w + 28);
  n.h = 20 * lines.length + 22;
  if (n.shape === '{') {
    n.w = 2 * w + 44;
    n.h = 40 * lines.length + 32;
  }
  if (n.shape === '((') n.w = n.h = Math.ceil(Math.hypot(w, n.h - 22)) + 26;
}

// Alternate layers of nodes and connections. Reserve space for a long edge in
// every layer it skips, so it never runs through the nodes on a shorter branch.
function draw(source) {
  const { nodes, edges, direction } = parse(source);
  const lr = direction === 'LR' || direction === 'RL';
  const reverse = direction === 'RL' || direction === 'BT';
  const wrap = measurer();
  const along = lr ? 'w' : 'h';
  const across = lr ? 'h' : 'w';
  const distance = (e) => e.a.rank - e.b.rank;
  const returns = edges.filter((e) => e.back).sort((x, y) => distance(x) - distance(y));
  const layers = Array.from({ length: 1 + 2 * Math.max(...nodes.map((n) => n.rank)) }, () => []);
  for (const n of nodes) {
    measure(wrap, n);
    layers[2 * n.rank].push(n);
  }
  let slots = 0;
  for (const edge of edges) {
    const { a, b, label } = edge;
    if (edge.back) {
      edge.caption = label ? wrap(label) : null;
      continue;
    }
    edge.route = [a];
    for (let i = 2 * a.rank + 1; i < 2 * b.rank; i++) {
      requireValid(++slots <= 1024);
      const slot = { w: 0, h: 0 };
      if (label && i === 2 * a.rank + 1) {
        slot.label = label;
        measure(wrap, slot);
        slot.w -= 16;
        slot.h -= 14;
      }
      layers[i].push(slot);
      edge.route.push(slot);
    }
    edge.route.push(b);
  }
  // Each return has a separate outer lane and turns in the gaps before
  // and after node layers, clear of nodes and forward edge labels.
  // Prefer the exposed side of a node for returns. Reserve it once so
  // a self-loop cannot hide another arrowhead on the same node.
  const occupied = new Set();
  const reserve = (n) => {
    if (occupied.has(n) || layers[2 * n.rank].at(-1) !== n) return false;
    occupied.add(n);
    return true;
  };
  for (const e of returns) {
    e.sideIn = reserve(e.b);
    e.sideOut = e.a !== e.b && reserve(e.a);
  }
  const span = (layer) => layer.reduce((s, n) => s + n[across] + 22, -22);
  let breadth = Math.max(...layers.map(span)) + 30;
  let length = 0;
  for (const [i, layer] of layers.entries()) {
    const enter = returns.filter((e) => !e.sideIn && 2 * e.b.rank === i);
    const outgoing = returns.filter((e) => 2 * e.a.rank === i);
    const leave = outgoing.filter((e) => !e.sideOut);
    const size = Math.max(...layer.map((n) => n[along]), ...outgoing.map((e) => e.caption?.[lr ? 'width' : 'height'] || 0));
    let offset = (breadth - span(layer)) / 2;
    length += 18 + enter.length * 10;
    enter.forEach((e, j) => { e.end = length - 14 - j * 10; });
    for (const n of layer) {
      n.u = length + size / 2;
      n.v = offset + n[across] / 2;
      offset += n[across] + 22;
    }
    length += size;
    leave.forEach((e, j) => { e.start = length + 14 + j * 10; });
    length += leave.length * 10;
  }
  length += 18;
  for (const e of returns) {
    e.lane = breadth + 6;
    breadth += 22 + (e.caption?.[lr ? 'height' : 'width'] || 0);
  }
  requireValid(length <= 9000 && breadth <= 5000);
  const width = lr ? length : breadth;
  const height = lr ? breadth : length;
  const chart = svg('svg', { viewBox: '0 0 ' + width + ' ' + height, width, height, role: 'img', 'aria-label': t('tr.flow.title') });
  const point = (u, v) => {
    const x = reverse ? length - u : u;
    return lr ? [x, v] : [v, x];
  };
  const head = ([x, y], [px, py], color) => {
    const dx = Math.sign(x - px), dy = Math.sign(y - py);
    const base = (side) => [x - 9 * dx + side * dy, y - 9 * dy - side * dx];
    chart.append(svg('polygon', { fill: color, points: [[x, y], base(-5), base(5)].join(' ') }));
  };
  for (const { route, arrow, a, b, back, start, end, sideIn, sideOut, lane, caption: label } of edges) {
    const color = back ? 'var(--mint)' : 'currentColor';
    const style = { fill: 'none', stroke: color, 'stroke-width': arrow === '==>' ? 3 : 1.6, 'stroke-dasharray': arrow === '-.->' ? '4 3' : 'none' };
    if (back) {
      const exit = sideOut ? [point(a.u, a.v + a[across] / 2)] : [point(a.u + a[along] / 2, a.v), point(start, a.v)];
      const entry = sideIn ? [point(b.u, b.v + b[across] / 2)] : [point(end, b.v), point(b.u - b[along] / 2, b.v)];
      const u = start ?? a.u, v = end ?? b.u;
      const points = [...exit, point(u, lane), point(v, lane), ...entry];
      chart.append(svg('polyline', { ...style, points: points.join(' ') }));
      if (arrow !== '---') head(points.at(-1), points.at(-2), color);
      if (arrow === '<-->') head(points[0], points[1], color);
      if (label) {
        const offset = 6 + (lr ? label.height : label.width) / 2;
        caption(chart, label.lines, ...point(a === b ? a.u : (u + v) / 2, lane + offset));
      }
      continue;
    }
    for (let i = 1; i < route.length; i++) {
      const left = route[i - 1], right = route[i];
      const x = left.u + left[along] / 2, y = right.u - right[along] / 2;
      const mid = (x + y) / 2;
      const d = 'M' + point(x, left.v) + ' C' + point(mid, left.v) + ' ' + point(mid, right.v) + ' ' + point(y, right.v);
      chart.append(svg('path', { d, ...style }));
    }
    if (arrow !== '---') head(point(b.u - b[along] / 2, b.v), point(route.at(-2).u, b.v), color);
    if (arrow === '<-->') head(point(a.u + a[along] / 2, a.v), point(route[1].u, a.v), color);
  }
  for (const layer of layers) for (const n of layer) {
    if (!n.lines) continue;
    const [x, y] = point(n.u, n.v);
    const w = n.w / 2, h = n.h / 2;
    const g = svg('g', { transform: 'translate(' + x + ' ' + y + ')' });
    if (n.shape === '{') g.append(svg('polygon', { points: [[0, -h], [w, 0], [0, h], [-w, 0]].join(' ') }));
    else if (n.out) g.append(svg('rect', { x: -w, y: -h, width: n.w, height: n.h, rx: n.shape?.startsWith('(') ? h : 7 }));
    caption(g, n.lines, 0, 0);
    chart.append(g);
  }
  return chart;
}

export function enhanceDiagram(pre) {
  const box = pre.parentElement;
  const bar = box.querySelector('.md-code-bar');
  const intervals = pre.hasAttribute('data-interval-candidate');
  let chart;
  try {
    const raw = pre.textContent;
    requireValid(raw.length <= 16000);
    const input = raw.trim();
    if (intervals) chart = drawIntervals(input);
    else chart = /^sequenceDiagram\b/.test(input) ? drawSequence(input) : draw(input);
  } catch {
    // A text fence is ordinary code unless every interval group was recognized.
  }
  if (!chart && intervals) return;
  box.classList.add('md-flow');
  box.prepend(bar);
  if (!chart) {
    const note = document.createElement('span');
    note.className = 'md-flow-error';
    note.textContent = t('tr.flow.fallback');
    bar.prepend(note);
    return;
  }
  const panel = document.createElement('div');
  panel.className = 'md-flow-graph';
  if (!intervals) panel.tabIndex = 0;
  panel.append(chart);
  box.append(panel);
  const source = document.createElement('button');
  const fit = document.createElement('button');
  source.type = fit.type = 'button';
  source.className = 'md-flow-source';
  fit.className = 'md-flow-fit';
  const switchView = (code) => {
    pre.hidden = !code;
    fit.hidden = panel.hidden = code;
    source.textContent = t(code ? 'tr.flow.diagram' : 'tr.flow.source');
  };
  source.onclick = () => switchView(pre.hidden);
  fit.textContent = t('tr.flow.fit');
  fit.onclick = () => {
    const small = panel.classList.toggle('fit');
    fit.textContent = t(small ? 'tr.flow.actual' : 'tr.flow.fit');
  };
  const copy = bar.querySelector('.md-copy');
  if (!copy.classList.contains('ok') && !copy.classList.contains('fail')) copy.textContent = t('tr.flow.copy');
  copy.setAttribute('aria-label', t('tr.flow.copy'));
  bar.insertBefore(source, copy);
  bar.prepend(fit);
  switchView(false);
}
