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

// Distance from the node center to its outline at an offset from the axis.
function boundary(n, along, across, shift) {
  const half = n[along] / 2;
  let inset = 0;
  if (n.shape === '{') inset = half * Math.abs(shift) / (n[across] / 2);
  else if (n.shape?.startsWith('(')) {
    const rx = Math.min(n.w, n.h) / 2, ry = n.h / 2;
    const r = along === 'w' ? rx : ry, s = along === 'w' ? ry : rx;
    const k = Math.max(0, Math.abs(shift) - n[across] / 2 + s) / s;
    inset = r * (1 - Math.sqrt(1 - k * k));
  }
  return half - inset;
}

// Keep a straight approach on center if that leaves room for the other tips.
function spread(edges, size, aligned, place) {
  if (!edges.length) return;
  const room = size / 2 - 9;
  const last = edges.length - 1;
  const center = aligned >= 0 && Math.max(aligned, last - aligned) * 12 <= room ? aligned : last / 2;
  const pitch = Math.min(18, room / Math.max(1, center, last - center));
  edges.forEach((edge, i) => place(edge, (i - center) * pitch));
}

// Adjacent edges use the gap between their ranks. Edges skipping ranks and
// returns use a single straight lane outside all nodes and in-line labels.
function draw(source) {
  const { nodes, edges, direction } = parse(source);
  const lr = direction === 'LR' || direction === 'RL';
  const reverse = direction === 'RL' || direction === 'BT';
  const wrap = measurer();
  const along = lr ? 'w' : 'h';
  const across = lr ? 'h' : 'w';
  const distance = (e) => Math.abs(e.b.rank - e.a.rank);
  const outer = edges.filter((e) => e.back || distance(e) > 1);
  const targets = new Set(edges.map((e) => e.b));
  // A source feeding only a distant rank can sit directly on its lane.
  // Keep it out of the centering calculation for the main chain.
  const detached = new Set(outer.filter((e) => e.a.out.length === 1 && !targets.has(e.a)).map((e) => e.a));
  // Turns from the first rank must finish before the lanes containing boxes.
  outer.sort((x, y) => Number(detached.has(x.a)) - Number(detached.has(y.a)) || distance(x) - distance(y));
  const layers = Array.from({ length: 1 + 2 * Math.max(...nodes.map((n) => n.rank)) }, () => []);
  for (const n of nodes) {
    measure(wrap, n);
    layers[2 * n.rank].push(n);
  }
  let slots = 0;
  for (const edge of edges) {
    const { a, label } = edge;
    // Retain the limit on the total number of layers crossed.
    if (!edge.back) slots += 2 * distance(edge) - 1;
    requireValid(slots <= 1024);
    if (edge.back || distance(edge) > 1) {
      edge.caption = label ? wrap(label) : null;
      continue;
    }
    const slot = { w: 0, h: 0 };
    if (label) {
      slot.label = label;
      measure(wrap, slot);
      slot.w -= 16;
      slot.h -= 14;
    }
    layers[2 * a.rank + 1].push(slot);
    edge.slot = slot;
  }
  // Forward lanes can share an exposed side with distinct, ordered tips.
  // Keep returns and exits exclusive so they cannot cover an arrowhead.
  const occupied = new Set();
  const shared = new Set();
  const reserve = (n) => {
    if (occupied.has(n) || layers[2 * n.rank].at(-1) !== n) return false;
    occupied.add(n);
    return true;
  };
  for (const e of outer) {
    e.sideIn = (!e.back && shared.has(e.b)) || reserve(e.b);
    if (e.sideIn && !e.back) shared.add(e.b);
    e.sideOut = !detached.has(e.a) && e.a !== e.b && reserve(e.a);
  }
  const span = (layer) => layer.reduce((s, n) => detached.has(n) ? s : s + n[across] + 22, -22);
  let breadth = Math.max(...layers.map(span)) + 30;
  let length = 0;
  for (const [i, layer] of layers.entries()) {
    const enter = outer.filter((e) => !e.sideIn && 2 * e.b.rank === i);
    const outgoing = outer.filter((e) => 2 * e.a.rank === i);
    const leave = outgoing.filter((e) => !e.sideOut && !detached.has(e.a));
    // Center a bypass label in a skipped rank, away from both endpoints.
    const labels = outer.filter((e) => e.caption && 2 * (e.a.rank + (e.back ? 0 : 1)) === i);
    const size = Math.max(...layer.map((n) => n[along]), ...labels.map((e) => lr ? e.caption.width : e.caption.height));
    let offset = (breadth - span(layer)) / 2;
    length += (i ? 18 : 12) + enter.length * 10;
    for (const e of labels) e.labelU = length + size / 2;
    enter.forEach((e, j) => { e.end = length - 14 - j * 10; });
    for (const n of layer) {
      n.u = length + size / 2;
      if (detached.has(n)) continue;
      n.v = offset + n[across] / 2;
      offset += n[across] + 22;
    }
    length += size;
    leave.forEach((e, j) => { e.start = length + 14 + j * 10; });
    length += leave.length * 10;
  }
  length += 12;
  // An empty gap is not a waypoint. Only labels or parallel edges between
  // the same pair need separate tracks. Order those tracks by their endpoints.
  for (let i = 1; i < layers.length; i += 2) {
    const group = edges.filter((e) => e.slot && 2 * e.a.rank + 1 === i);
    const middle = (e) => (e.a.v + e.b.v) / 2;
    group.sort((a, b) => middle(a) - middle(b));
    const tracks = group.some((e) => e.label || group.some((f) => e !== f && e.a === f.a && e.b === f.b));
    let low = 15, free = breadth - 30 - span(layers[i]);
    for (const e of group) {
      const half = e.slot[across] / 2;
      const shift = Math.max(0, Math.min(free, middle(e) - low - half));
      e.slot.v = low + shift + half;
      e.direct = !tracks;
      low = e.slot.v + half + 22;
      free -= shift;
    }
  }
  for (const e of outer) {
    // A bottom-row exit can continue straight to the turn if it clears
    // every intervening box, label and the receiving side.
    const { a, b } = e;
    const clear = (n) => n.v + n[across] / 2 + 12 <= a.v;
    if (!e.back && e.sideIn && e.sideOut && !e.label && a.out.length === 1 && clear(b)
        && layers.slice(2 * a.rank + 1, 2 * b.rank).every((layer) => layer.every(clear))) {
      e.flat = true;
      e.lane = a.v;
      continue;
    }
    const half = detached.has(e.a) ? e.a[across] / 2 : 0;
    e.flat = detached.has(a);
    e.lane = breadth + Math.max(6, half);
    if (half) e.a.v = e.lane;
    breadth = e.lane + Math.max(half, e.caption?.[lr ? 'height' : 'width'] || 0) + 16;
  }
  requireValid(length <= 9000 && breadth <= 5000);
  for (const n of nodes) {
    const incoming = edges.filter((e) => e.b === n && !e.sideIn);
    const approach = (e) => e.direct ? e.a.v : e.lane ?? e.slot.v;
    incoming.sort((x, y) => approach(x) - approach(y));
    spread(incoming, n[across], incoming.findIndex((e) => approach(e) === n.v), (e, shift) => {
      e.tip = { u: n.u - boundary(n, along, across, shift), v: n.v + shift, w: 0, h: 0 };
    });
    const side = outer.filter((e) => e.b === n && e.sideIn).sort((x, y) => x.lane - y.lane);
    spread(side, n[along], -1, (e, shift) => {
      e.tip = { u: n.u + shift, v: n.v + boundary(n, across, along, shift) };
    });
  }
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
  for (const { slot, direct, flat, arrow, a, b, back, start, end, sideIn, sideOut, lane, caption: label, labelU, tip } of edges) {
    const color = back ? 'var(--mint)' : 'currentColor';
    const style = { fill: 'none', stroke: color, 'stroke-width': arrow === '==>' ? 3 : 1.6, 'stroke-dasharray': arrow === '-.->' ? '4 3' : 'none' };
    if (lane != null) {
      const exit = sideOut && !flat ? [point(a.u, a.v + a[across] / 2)] : [point(a.u + a[along] / 2, a.v)];
      if (start != null) exit.push(point(start, a.v));
      const entry = sideIn ? [point(tip.u, tip.v)] : [point(end, tip.v), point(tip.u, tip.v)];
      const u = start ?? a.u, v = end ?? tip.u;
      if (!flat) exit.push(point(u, lane));
      const points = [...exit, point(v, lane), ...entry];
      chart.append(svg('polyline', { ...style, points: points.join(' ') }));
      if (arrow !== '---') head(points.at(-1), points.at(-2), color);
      if (arrow === '<-->') head(points[0], points[1], color);
      if (label) {
        const offset = 6 + (lr ? label.height : label.width) / 2;
        caption(chart, label.lines, ...point(back && a !== b ? (u + v) / 2 : labelU, lane + offset));
      }
      continue;
    }
    const route = direct ? [a, tip] : [a, slot, tip];
    for (let i = 1; i < route.length; i++) {
      const left = route[i - 1], right = route[i];
      const x = left.u + left[along] / 2, y = right.u - right[along] / 2;
      const mid = direct ? slot.u : (x + y) / 2;
      let d = 'M' + point(x, left.v);
      if (left.v !== right.v) {
        // Bend only inside the gap, leaving the last stretch for the arrow.
        const startBend = direct ? mid - 10 : x;
        const endBend = direct ? mid + 8 : y;
        d += ' L' + point(startBend, left.v) + ' C' + point(mid, left.v) + ' ' + point(mid, right.v) + ' ' + point(endBend, right.v);
      }
      d += ' L' + point(y, right.v);
      chart.append(svg('path', { d, ...style }));
    }
    if (arrow !== '---') head(point(tip.u, tip.v), point(slot.u, tip.v), color);
    if (arrow === '<-->') head(point(a.u + a[along] / 2, a.v), point(slot.u, a.v), color);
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
