// Only constant tag names and renderer-owned attributes reach the SVG DOM.
export function requireValid(ok) {
  if (!ok) throw new Error('Unsupported diagram');
}

export function svg(tag, attrs, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  if (text != null) el.textContent = text;
  return el;
}

const FONT = '14px system-ui, sans-serif';
export function measurer() {
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = FONT;
  // Match the SVG font, including wide Japanese glyphs. Bound even zero-width runs.
  return (label, maxWidth = 158) => {
    requireValid(label.length <= 512);
    const lines = [];
    for (const line of label.split(/\\n|\r?\n|<br\s*\/?>/i)) {
      let row = '';
      for (const ch of line) {
        if (row && ctx.measureText(row + ch).width > maxWidth) {
          lines.push(row);
          row = '';
        }
        row += ch;
      }
      lines.push(row);
    }
    requireValid(lines.length <= 18);
    const width = Math.ceil(Math.max(...lines.map((s) => ctx.measureText(s).width)));
    return { lines, width, height: 20 * lines.length };
  };
}

export function caption(parent, lines, x, y) {
  lines.forEach((line, i) => {
    const text = svg('text', { 'text-anchor': 'middle', x, y: y + (i - (lines.length - 1) / 2) * 20 + 5 }, line);
    text.style.font = FONT;
    parent.append(text);
  });
}
