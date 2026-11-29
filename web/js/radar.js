import { iconPaths } from './icons.js';
import { toVar } from './theme.js';

// Ability radar: an n-gon chart of success rate per task type (the "hero stats" of a model).
//   radarSVG({ axes:[{id, label, icon}], values:{id: 0..1 | null}, size, color, showLabels, rings })
//   rankOf(n, ok) → { rate, rank }   (S ≥ .85 with n ≥ 5, A ≥ .70, B ≥ .55, C ≥ .40, D, ? untried)
// null = untried: drawn as a hollow dashed point at the centre.

const NS = 'http://www.w3.org/2000/svg';

export const RANK_COLORS = { S: '#ffe14f', A: '#ff4fa3', B: '#4fd8ff', C: '#4fffb0', D: '#8f84b8', '?': '#5a4f86' };

export function rankOf(n = 0, ok = 0) {
  if (!n) return { rate: null, rank: '?' };
  const rate = (ok + 1) / (n + 2);
  const rank = rate >= 0.85 && n >= 5 ? 'S' : rate >= 0.7 ? 'A' : rate >= 0.55 ? 'B' : rate >= 0.4 ? 'C' : 'D';
  return { rate, rank };
}

const mk = (tag, attrs = {}) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

export function radarSVG({ axes = [], values = {}, size = 120, color = 'var(--cyan)', showLabels = true, rings = 4 } = {}) {
  const pad = showLabels ? 18 : 4;
  const full = size + pad * 2;
  const c = full / 2;
  const R = size / 2;
  const svg = mk('svg', { viewBox: `0 0 ${full} ${full}`, width: full, height: full, class: 'radar', role: 'img' });
  const n = Math.max(3, axes.length);
  const pt = (i, r) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return [c + Math.cos(a) * r, c + Math.sin(a) * r];
  };
  // grid rings + spokes
  for (let k = 1; k <= rings; k++) {
    const r = (R * k) / rings;
    svg.appendChild(mk('polygon', { points: Array.from({ length: n }, (_, i) => pt(i, r).join(',')).join(' '), class: 'radar-ring', fill: 'none', stroke: 'currentColor', 'stroke-opacity': k === rings ? 0.35 : 0.14, 'stroke-width': 1 }));
  }
  for (let i = 0; i < n; i++) {
    const [x, y] = pt(i, R);
    svg.appendChild(mk('line', { x1: c, y1: c, x2: x, y2: y, stroke: 'currentColor', 'stroke-opacity': 0.12, 'stroke-width': 1 }));
  }
  // the shape (untried axes count as 0 but are marked)
  const shape = axes.map((ax, i) => pt(i, R * Math.max(0, Math.min(1, values[ax.id] == null ? 0 : values[ax.id]))));
  if (axes.length >= 3) {
    svg.appendChild(mk('polygon', { points: shape.map((p) => p.join(',')).join(' '), style: `fill: ${toVar(color)}; stroke: ${toVar(color)}`, 'fill-opacity': 0.28, 'stroke-width': 2, 'stroke-linejoin': 'round', class: 'radar-shape' }));
  }
  axes.forEach((ax, i) => {
    const [x, y] = shape[i] || [c, c];
    const untried = values[ax.id] == null;
    svg.appendChild(mk('circle', untried ? { cx: x, cy: y, r: 2.2, fill: 'none', stroke: 'currentColor', 'stroke-opacity': 0.5, 'stroke-dasharray': '1.5 1.5' } : { cx: x, cy: y, r: 2.6, style: `fill: ${toVar(color)}` }));
    if (showLabels) {
      const [lx, ly] = pt(i, R + pad * 0.62);
      const tx = mk('text', { x: lx, y: ly, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 10, fill: 'currentColor', 'fill-opacity': untried ? 0.45 : 0.85 });
      const title = mk('title');
      title.textContent = `${ax.label || ax.id}: ${untried ? '—' : `${Math.round(values[ax.id] * 100)}%`}`;
      const paths = iconPaths(ax.icon);
      if (paths) {
        // the axis label is one of our pixel icons (a nested 16-unit SVG), not an emoji
        const s = 16;
        const ico = mk('svg', { x: lx - s / 2, y: ly - s / 2, width: s, height: s, viewBox: '0 0 16 16', fill: 'currentColor', 'fill-opacity': untried ? 0.45 : 0.85, 'shape-rendering': 'crispEdges' });
        ico.appendChild(mk('path', { d: paths.d }));
        if (paths.dim) ico.appendChild(mk('path', { d: paths.dim, 'fill-opacity': 0.45 }));
        ico.appendChild(title);
        svg.appendChild(ico);
      } else {
        tx.textContent = ax.icon || ax.label || ax.id;
        tx.appendChild(title);
        svg.appendChild(tx);
      }
    }
  });
  return svg;
}
