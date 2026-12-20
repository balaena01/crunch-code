// Bounded Mermaid flowcharts and state diagrams for LOG messages.
// No HTML, URLs, styles, or SVG markup are read from labels.
import { t } from './i18n.js';
import { caption, measurer, requireValid, svg } from './diagram-svg.js';
import { drawSequence } from './sequence-diagram.js';
import { drawIntervals } from './interval-diagram.js';

const closes = new Map([
  ['[', ']'], ['(', ')'], ['((', '))'], ['{', '}'], ['([', '])'], ['[[', ']]'],
  ['[(', ')]'], ['{{', '}}'], ['(((', ')))'], ['[/', '/]'], ['>', ']'],
]);

function groupTitle(text) {
  const bracket = /^[\p{L}\p{N}_-]+\s*\[([\s\S]*)\]$/u.exec(text);
  const value = bracket ? bracket[1].trim() : text;
  const quoted = /^"([^"]+)"$/.exec(value);
  requireValid(quoted || !/["\[\]]/.test(value));
  const label = (quoted ? quoted[1] : value).trim();
  requireValid(label && label.length <= 512);
  return label;
}

function parse(source) {
  const state = /^stateDiagram(?:-v2)?\s*(?:;|\n|$)/.exec(source);
  const header = state || /^(?:graph|flowchart)\s+(LR|RL|TD|TB|BT)\s*(?:;|\n|$)/i.exec(source);
  requireValid(header);
  const nodes = new Map();
  const edges = [];
  const root = { depth: 0, direction: header[1]?.toUpperCase() || 'TD', children: [], nodes: [], edges: [], ports: [] };
  let scope = root, groups = 0;
  const getNode = (id) => {
    requireValid(id && !/^(?:end|subgraph|style|classDef|class|linkStyle|direction)$/.test(id) && !/^click$/i.test(id));
    if (!nodes.has(id)) nodes.set(id, { label: id, rank: 0, incoming: 0, out: [], scope });
    requireValid(nodes.size <= 64);
    const n = nodes.get(id);
    // A link before the declaration can introduce a node outside its group.
    if (n.scope === root) n.scope = scope;
    return n;
  };
  function connect(a, b, label, arrow = '-->') {
    requireValid(edges.length < 96);
    edges.push({ a, b, label, arrow });
  }
  const endpoint = (id, kind) => {
    if (id !== '[*]') {
      requireValid(/^[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*$/u.test(id));
      return getNode(id);
    }
    const n = getNode('*' + kind);
    n.shape = kind;
    return n;
  };
  let rest = source.slice(header[0].length);
  const take = (re) => {
    const m = re.exec(rest);
    if (m) rest = rest.slice(m[0].length).trimStart();
    return m;
  };
  const node = () => {
    let id = take(/^([\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*)/u)?.[1];
    // In Ao--oB and Ax--xB the first marker touches the identifier.
    if (id?.length > 1 && /[ox]$/.test(id) && rest.startsWith('--' + id.at(-1))) {
      rest = id.at(-1) + rest;
      id = id.slice(0, -1);
    }
    const n = getNode(id);
    const open = take(/^(\(\[|\({1,3}|\[[\[(/]?|\{{1,2}|>)/)?.[1];
    if (open) {
      const close = closes.get(open);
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
    take(/^:::[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*/u);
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
    if (!rest) continue;
    if (/^%%(?!\{)/.test(rest) || (!state && /^(?:classDef|class|style|linkStyle)\s+\S/i.test(rest))) {
      requireValid(!rest.includes('\n'));
      continue;
    }
    if (state) {
      const alias = /^state\s+"([^"]+)"\s+as\s+(\S+)$/.exec(rest);
      if (alias) {
        requireValid(alias[2] !== '[*]');
        endpoint(alias[2]).label = alias[1];
      } else {
        const transition = /^(\S+?)\s*-->\s*([^\s:]+)(?:\s*:\s*(.+))?$/.exec(rest);
        requireValid(transition);
        connect(endpoint(transition[1], 'initial'), endpoint(transition[2], 'final'), transition[3] || '');
      }
      continue;
    }
    if (rest === 'end') {
      requireValid(scope.parent);
      scope = scope.parent;
      continue;
    }
    if (take(/^subgraph\s+/)) {
      requireValid(scope.depth < 3 && ++groups <= 64);
      const child = { parent: scope, label: groupTitle(rest), depth: scope.depth + 1, children: [], nodes: [], edges: [], ports: [] };
      scope.children.push(child);
      scope = child;
      continue;
    }
    const direction = /^direction\s+(LR|RL|TD|TB|BT)$/i.exec(rest);
    if (direction && scope.parent) {
      scope.direction = direction[1].toUpperCase();
      continue;
    }
    let from = group();
    while (rest) {
      let arrow = take(/^(<-->|-->|==>|-\.->|---|o--o|x--x|~~~)/)?.[1];
      let label = '';
      if (arrow) label = arrow === '~~~' ? '' : take(/^\|([^|]+)\|/)?.[1] || '';
      else {
        const start = take(/^(--|-\.|==)\s+/)?.[1];
        requireValid(start);
        const m = take(start === '--' ? /^("[^"]+"\s*|[^"]+?)(-->|---)/ :
          start === '==' ? /^("[^"]+"\s*|[^"]+?)(==>)/ : /^("[^"]+"\s*|[^"]+?)(\.->)/);
        requireValid(m);
        label = m[1];
        arrow = start === '-.' ? '-.->' : m[2];
      }
      if (label) {
        label = label.trim();
        requireValid(label && (!label.includes('"') || /^"[^"]+"$/.test(label)));
        label = label.replace(/^"(.*)"$/, '$1');
      }
      const to = group();
      for (const a of from) for (const b of to) connect(a, b, label, arrow);
      from = to;
    }
  }
  requireValid(scope === root && nodes.size && (!state || edges.length));
  for (const n of nodes.values()) n.scope.nodes.push(n);
  const links = [];
  for (const e of edges) {
    const { a, b } = e;
    if (a.scope !== b.scope) {
      if (e.arrow !== '~~~') {
        links.push(e);
        a.scope.ports.push({ edge: e, node: a, exit: true });
        b.scope.ports.push({ edge: e, node: b, exit: false });
      }
    } else {
      a.scope.edges.push(e);
      a.out.push(e);
      b.incoming++;
    }
  }
  return { root, links };
}

function rank(ordered) {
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
  requireValid(queue.length === ordered.length);
}

function measure(wrap, n, maxWidth) {
  if (n.shape === 'initial' || n.shape === 'final') {
    n.w = n.h = 24;
    n.lines = [];
    return;
  }
  const { lines, width: w } = wrap(n.label, maxWidth);
  n.lines = lines;
  n.w = Math.max(60, w + 28);
  n.h = 20 * lines.length + 22;
  if (n.shape === '{') {
    n.w = 2 * w + 44;
    n.h = 40 * lines.length + 32;
  }
  if (n.shape === '((' || n.shape === '(((') n.w = n.h = Math.ceil(Math.hypot(w, n.h - 22)) + 26;
  if (n.shape === '([') n.w += n.h - 20;
  if (n.shape === '[(') n.h += 24;
  if (['{{', '[/', '>'].includes(n.shape)) n.w += 32;
}

function outline(g, n) {
  const w = n.w / 2, h = n.h / 2;
  const stroke = { stroke: 'currentColor', 'stroke-width': 1.6, fill: 'none' };
  const polygon = (points) => g.append(svg('polygon', { points: points.join(' ') }));
  if (n.shape === '{') polygon([[0, -h], [w, 0], [0, h], [-w, 0]]);
  else if (n.shape === '{{') polygon([[16 - w, -h], [w - 16, -h], [w, 0], [w - 16, h], [16 - w, h], [-w, 0]]);
  else if (n.shape === '[/') polygon([[16 - w, -h], [w, -h], [w - 16, h], [-w, h]]);
  else if (n.shape === '>') polygon([[-w, -h], [w, -h], [w, h], [-w, h], [16 - w, 0]]);
  else if (n.shape === '[(') {
    const arc = 'a' + w + ' 8 0 0 1 ';
    g.append(svg('path', { ...stroke, d: 'M' + -w + ' ' + (8 - h) + arc + n.w + ' 0v' + (n.h - 16) + arc + -n.w + ' 0Z' }));
    g.append(svg('path', { ...stroke, d: 'M' + w + ' ' + (8 - h) + arc + -n.w + ' 0' }));
  } else if (n.shape === 'initial' || n.shape === 'final') {
    g.append(svg('circle', { r: n.shape === 'initial' ? w : w - 4, fill: 'currentColor' }));
    if (n.shape === 'final') g.append(svg('circle', { ...stroke, r: w }));
  } else {
    const round = n.shape?.startsWith('(');
    g.append(svg('rect', { x: -w, y: -h, width: n.w, height: n.h, rx: round ? h : 7 }));
    if (n.shape === '(((') g.append(svg('circle', { ...stroke, r: w - 5 }));
    if (n.shape === '[[') for (const x of [8 - w, w - 8]) {
      g.append(svg('path', { ...stroke, d: 'M' + x + ' ' + -h + 'v' + n.h }));
    }
  }
}

// Distance from the node center to its outline at an offset from the axis.
function boundary(n, along, across, shift, sign) {
  const half = n[along] / 2;
  const ratio = shift / (n[across] / 2);
  let inset = 0;
  if (n.shape === '{') inset = half * Math.abs(shift) / (n[across] / 2);
  else if (along === 'w' && n.shape === '{{') inset = 16 * Math.abs(ratio);
  else if (along === 'w' && n.shape === '[/') inset = 8 * (1 + sign * ratio);
  else if (along === 'w' && n.shape === '>' && sign < 0) inset = 16 * (1 - Math.abs(ratio));
  else if (along === 'h' && n.shape === '[(') inset = 8 * (1 - Math.sqrt(1 - ratio * ratio));
  else if (n.shape?.startsWith('(') || n.shape === 'initial' || n.shape === 'final') {
    const rx = Math.min(n.w, n.h) / 2, ry = n.h / 2;
    const r = along === 'w' ? rx : ry, s = along === 'w' ? ry : rx;
    const k = Math.max(0, Math.abs(shift) - n[across] / 2 + s) / s;
    inset = r * (1 - Math.sqrt(1 - k * k));
  }
  return half - inset;
}

function markers(chart, arrow, color, first, next, last, prev) {
  const head = ([x, y], [px, py]) => {
    const dx = Math.sign(x - px), dy = Math.sign(y - py);
    if (arrow === 'o--o' || arrow === 'x--x') {
      const cx = x - dx * 4, cy = y - dy * 4;
      if (arrow === 'o--o') chart.append(svg('circle', { cx, cy, r: 4, fill: color }));
      else chart.append(svg('path', { stroke: color, 'stroke-width': 2, d: 'M' + (cx - 4) + ' ' + (cy - 4) + 'l8 8m0 -8l-8 8' }));
      return;
    }
    const base = (side) => [x - 9 * dx + side * dy, y - 9 * dy - side * dx];
    chart.append(svg('polygon', { fill: color, points: [[x, y], base(-5), base(5)].join(' ') }));
  };
  if (arrow !== '---') head(last, prev);
  if (['<-->', 'o--o', 'x--x'].includes(arrow)) head(first, next);
}

function edgeStyle(arrow, stroke) {
  return { fill: 'none', stroke, 'stroke-width': arrow === '==>' ? 3 : 1.6, 'stroke-dasharray': arrow === '-.->' ? '4 3' : 'none' };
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
function layout({ nodes, edges, direction, ports, depth }, wrap, budget) {
  rank(nodes);
  const lr = direction === 'LR' || direction === 'RL';
  const reverse = direction === 'RL' || direction === 'BT';
  const sign = reverse ? -1 : 1;
  const along = lr ? 'w' : 'h';
  const across = lr ? 'h' : 'w';
  const distance = (e) => Math.abs(e.b.rank - e.a.rank);
  const outer = edges.filter((e) => e.back || distance(e) > 1);
  const targets = new Set(edges.map((e) => e.b));
  // A source feeding only a distant rank can sit directly on its lane.
  // Keep it out of the centering calculation for the main chain.
  const detached = new Set(outer.filter((e) => e.a.out.length === 1 && !targets.has(e.a)).map((e) => e.a));
  for (const p of ports) detached.delete(p.node);
  // Turns from the first rank must finish before the lanes containing boxes.
  outer.sort((x, y) => Number(detached.has(x.a)) - Number(detached.has(y.a)) || distance(x) - distance(y));
  const layers = Array.from({ length: 1 + 2 * Math.max(...nodes.map((n) => n.rank)) }, () => []);
  for (const n of nodes) {
    measure(wrap, n, depth && lr ? 240 : 158);
    layers[2 * n.rank].push(n);
  }
  // Align independent pairs even when one label wraps to more lines.
  if (layers.length === 3 && !outer.length && edges.length === layers[0].length &&
      edges.length === layers[2].length && edges.every(({ a, b }, i) => a === layers[0][i] && b === layers[2][i])) {
    for (const { a, b } of edges) a.row = b.row = Math.max(a[across], b[across]);
    if (depth && lr) for (const column of [layers[0], layers[2]]) {
      const boxes = column.filter((n) => !n.shape || n.shape === '[');
      const width = Math.max(0, ...boxes.map((n) => n.w));
      for (const n of boxes) n.w = width;
    }
  }
  for (const edge of edges) {
    const { a, label } = edge;
    // Retain the limit on the total number of layers crossed.
    if (!edge.back) budget.slots += 2 * distance(edge) - 1;
    requireValid(budget.slots <= 1024);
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
  const row = (n) => n.row ?? n[across];
  const span = (layer) => layer.reduce((s, n) => detached.has(n) ? s : s + row(n) + 22, -22);
  let breadth = Math.max(...layers.map(span)) + 30;
  let length = 0;
  for (const [i, layer] of layers.entries()) {
    const enter = outer.filter((e) => !e.sideIn && 2 * e.b.rank === i);
    const outgoing = outer.filter((e) => 2 * e.a.rank === i);
    const leave = outgoing.filter((e) => !e.sideOut && !detached.has(e.a));
    const external = ports.filter((p) => 2 * p.node.rank === i);
    const before = external.filter((p) => !p.exit), after = external.filter((p) => p.exit);
    // Center a bypass label in a skipped rank, away from both endpoints.
    const labels = outer.filter((e) => e.caption && 2 * (e.a.rank + (e.back ? 0 : 1)) === i);
    const size = Math.max(...layer.map((n) => n[along]), ...labels.map((e) => lr ? e.caption.width : e.caption.height));
    let offset = (breadth - span(layer)) / 2;
    length += (i ? 18 : 12) + (enter.length + before.length) * 10;
    for (const e of labels) e.labelU = length + size / 2;
    enter.forEach((e, j) => { e.end = length - 14 - j * 10; });
    before.forEach((p, j) => { p.turn = length - 14 - (enter.length + j) * 10; });
    for (const n of layer) {
      n.u = length + size / 2;
      if (detached.has(n)) continue;
      n.v = offset + row(n) / 2;
      offset += row(n) + 22;
    }
    length += size;
    leave.forEach((e, j) => { e.start = length + 14 + j * 10; });
    after.forEach((p, j) => { p.turn = length + 14 + (leave.length + j) * 10; });
    length += (leave.length + after.length) * 10;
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
    const inbound = ports.filter((p) => p.node === n && !p.exit);
    const tips = lr ? [...inbound, ...incoming] : [...incoming, ...inbound];
    const aligned = incoming.find((e) => approach(e) === n.v);
    spread(tips, n[across], tips.indexOf(aligned), (e, shift) => {
      e.tip = { u: n.u - boundary(n, along, across, shift, -sign), v: n.v + shift, w: 0, h: 0 };
    });
    const exits = ports.filter((p) => p.node === n && p.exit);
    spread(exits, n[across], -1, (p, shift) => {
      p.tip = { u: n.u + boundary(n, along, across, shift, sign), v: n.v + shift };
    });
    const side = outer.filter((e) => e.b === n && e.sideIn).sort((x, y) => x.lane - y.lane);
    spread(side, n[along], -1, (e, shift) => {
      e.tip = { u: n.u + shift, v: n.v + boundary(n, across, along, sign * shift, 1) };
    });
  }
  const width = lr ? length : breadth;
  const top = lr ? 10 * ports.length : 0;
  const height = (lr ? breadth : length) + top;
  const chart = svg('g', {});
  const point = (u, v) => {
    const x = reverse ? length - u : u;
    return lr ? [x, v + top] : [v, x];
  };
  // Each external endpoint has a turn in a rank gap. Horizontal layouts
  // also need a clear strip above the nodes to reach the right margin.
  ports.forEach(({ edge, exit, tip, turn }, i) => {
    const path = [point(tip.u, tip.v), point(turn, tip.v)];
    if (lr) path.push(point(turn, -5 - 10 * i));
    if (exit) edge.from = path;
    else edge.to = path;
  });
  for (const { slot, direct, flat, arrow, a, b, back, start, end, sideIn, sideOut, lane, caption: label, labelU, tip } of edges) {
    if (arrow === '~~~') continue;
    const color = back ? 'var(--mint)' : 'currentColor';
    const style = edgeStyle(arrow, color);
    const startU = a.u + boundary(a, along, across, 0, sign);
    if (lane != null) {
      const exit = sideOut && !flat ? [point(a.u, a.v + boundary(a, across, along, 0, 1))] : [point(startU, a.v)];
      if (start != null) exit.push(point(start, a.v));
      const entry = sideIn ? [point(tip.u, tip.v)] : [point(end, tip.v), point(tip.u, tip.v)];
      const u = start ?? a.u, v = end ?? tip.u;
      if (!flat) exit.push(point(u, lane));
      const points = [...exit, point(v, lane), ...entry];
      chart.append(svg('polyline', { ...style, points: points.join(' ') }));
      markers(chart, arrow, color, points[0], points[1], points.at(-1), points.at(-2));
      if (label) {
        const offset = 6 + (lr ? label.height : label.width) / 2;
        caption(chart, label.lines, ...point(back && a !== b ? (u + v) / 2 : labelU, lane + offset));
      }
      continue;
    }
    const route = direct ? [a, tip] : [a, slot, tip];
    for (let i = 1; i < route.length; i++) {
      const left = route[i - 1], right = route[i];
      const x = left === a ? startU : left.u + left[along] / 2, y = right.u - right[along] / 2;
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
    markers(chart, arrow, color, point(startU, a.v), point(slot.u, a.v), point(tip.u, tip.v), point(slot.u, tip.v));
  }
  for (const layer of layers) for (const n of layer) {
    if (!n.lines) continue;
    const [x, y] = point(n.u, n.v);
    const g = svg('g', { transform: 'translate(' + x + ' ' + y + ')' });
    if (n.out) outline(g, n);
    caption(g, n.lines, 0, 0);
    chart.append(g);
  }
  return { chart, width, height };
}

function draw(source) {
  const { root, links } = parse(source);
  const wrap = measurer(), budget = { slots: 0 };
  const blocks = [], frames = [];
  let width = 0, height = 0;
  // Stack sibling frames. Reserve the heading before placing any content,
  // and finish all descendants before closing the parent frame.
  function place(scope, inset) {
    requireValid(scope.nodes.length || scope.children.length);
    const y = height;
    let title;
    if (scope.parent) {
      scope.direction ||= scope.parent.direction;
      title = wrap(scope.label, 360);
      width = Math.max(width, 2 * inset + title.width + 32);
      height += title.height + 16;
    }
    if (scope.nodes.length) {
      const block = layout(scope, wrap, budget);
      width = Math.max(width, 2 * inset + block.width);
      blocks.push({ ...block, y: height, ports: scope.ports });
      height += block.height;
    }
    for (const child of scope.children) {
      height += 12;
      place(child, inset + 12);
    }
    if (title) {
      if (scope.children.length) height += 12;
      frames.push({ inset, y, title, h: height - y });
    }
  }
  place(root, 0);
  if (frames.length) height += 12;
  const center = width / 2;
  const chart = svg('svg', { role: 'img', 'aria-label': t('tr.flow.title') });
  for (const { inset, y, title, h } of frames.reverse()) {
    chart.append(svg('rect', { x: inset, y, width: width - 2 * inset, height: h, rx: 10,
      fill: 'var(--mint)', 'fill-opacity': 0.04, stroke: 'var(--mint)', 'stroke-opacity': 0.65,
      'stroke-dasharray': '6 4', 'stroke-width': 1.4 }));
    caption(chart, title.lines, center, y + 10 + title.height / 2);
  }
  for (const block of blocks) {
    const x = center - block.width / 2;
    if (!frames.length) chart.append(...block.chart.childNodes);
    else {
      block.chart.setAttribute('transform', 'translate(' + x + ' ' + block.y + ')');
      chart.append(block.chart);
      for (const { edge, exit } of block.ports) {
        for (const p of exit ? edge.from : edge.to) {
          p[0] += x;
          p[1] += block.y;
        }
      }
    }
  }
  for (const { from, to, label, arrow } of links) {
    const lane = width + 10, a = from.at(-1)[1], b = to.at(-1)[1];
    const points = [...from, [lane, a], [lane, b], ...to.reverse()];
    chart.append(svg('polyline', { ...edgeStyle(arrow, 'currentColor'), points: points.join(' ') }));
    markers(chart, arrow, 'currentColor', points[0], points[1], points.at(-1), points.at(-2));
    width = lane + 10;
    if (label) {
      const note = wrap(label);
      const y = Math.max(note.height / 2 + 6, Math.min(height - note.height / 2 - 6, (a + b) / 2));
      caption(chart, note.lines, width + note.width / 2, y);
      width += note.width + 6;
      height = Math.max(height, y + note.height / 2 + 6);
    }
  }
  const lr = ['LR', 'RL'].includes(root.direction);
  requireValid(width <= (lr ? 9000 : 5000) && height <= (lr ? 5000 : 9000));
  chart.setAttribute('width', width);
  chart.setAttribute('height', height);
  chart.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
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
