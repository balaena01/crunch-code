import { C, FONT_DISPLAY, FONT_MONO, cardLook } from './theme.js';
import { fitText } from './arena-common.js';

// SPELL THEATER — what a tool call looks like on the SKILL CAST stage.
// Each act has two halves:
//   work    while the tool runs: a looping, rhythmic "process" animation with a beat
//           (sonar sweep, page flips, lens scan, terminal activity, anvil strikes...)
//   payoff  when the result arrives: the REAL output is revealed item by item with
//           accelerating, pitch-climbing ticks (Balatro-style tally) until everything
//           snaps into order, then a completion stamp lands ("just right" moment).
// Failures glitch out and get a FIZZLE stamp instead.

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const back = (t) => {
  t = clamp(t, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

// (arena-common.js: found by halving and kept per font, width and text, so a line drawn on every frame is measured once)
const fit = fitText;

function lines(output) {
  return String(output || '')
    .split(/\r?\n/)
    .map((s) => s.replace(/\s+$/, ''))
    .filter((s) => s.trim());
}

export function actKind(name = '') {
  const look = cardLook(name);
  if (look && look.act) return look.act;
  if (name === 'equipment_tools') return 'rummage'; // looking up an equipment's tools: the bag
  const n = String(name).toLowerCase().replace(/^[a-z0-9-]+\//, ''); // an equipment tool: its own name
  if (/workflow|subagent|agent|team|task/.test(n)) return 'summon';
  if (/bash|shell|exec|run|terminal|command|test/.test(n)) return 'exec';
  if (/write|edit|patch|apply|create|delete|move/.test(n)) return 'forge';
  if (/grep|search|find|glob|query/.test(n)) return 'search';
  if (/list|ls|dir|tree/.test(n)) return 'scan';
  if (/read|cat|view|open|fetch/.test(n)) return 'read';
  return 'generic';
}

class Act {
  constructor(card, env) {
    this.card = card;
    this.env = env;
    this.t = 0;
    this.state = 'work';
    this.beatT = 0.05;
    this.beats = 0;
    this.items = [];
    this.shownAt = [];
    this.shown = 0;
    this.pt = 0;
    this.next = 0;
    this.interval = 0.1;
    this.doneAt = null;
    this.box = { x: 0, y: 0, w: 100, h: 100, cx: 50, cy: 50 };
    this.color = card.r.color;
  }

  get beatEvery() {
    return 0.35;
  }

  get cap() {
    return 24;
  }

  get finished() {
    return this.doneAt != null && this.pt - this.doneAt > 0.65;
  }

  update(dt, box) {
    this.box = box;
    this.t += dt;
    if (this.state === 'work') {
      this.beatT -= dt;
      if (this.beatT <= 0) {
        this.beatT = this.beatEvery;
        this.beats++;
        this.onBeat();
        this.env.sfx.theaterBeat(this.kind, this.beats);
        this.env.beat(0.6);
      }
      this.updateWork(dt);
      return;
    }
    this.pt += dt;
    while (this.shown < this.items.length && this.pt >= this.next) {
      const i = this.shown++;
      this.shownAt[i] = this.pt;
      this.onItem(i);
      this.next += this.interval;
      this.interval = Math.max(0.032, this.interval * 0.9); // accelerate the tally
    }
    if (this.doneAt == null && this.shown >= this.items.length && this.pt >= this.next) {
      this.doneAt = this.pt;
      this.onComplete();
    }
  }

  startPayoff(result) {
    this.result = result;
    this.state = 'payoff';
    this.ok = result.ok;
    const all = this.ok ? this.parse(result) : lines(result.output || result.summary).slice(0, 3).map((s) => ({ text: s }));
    this.total = all.length;
    this.items = all.slice(0, this.ok ? this.cap : 3);
    this.extra = Math.max(0, this.total - this.items.length);
    this.pt = 0;
    this.next = 0.08;
    this.interval = clamp(0.9 / Math.max(1, this.items.length), 0.04, 0.12);
    if (!this.ok) this.env.sfx.glitch();
  }

  parse(result) {
    return lines(result.output).map((s) => ({ text: s }));
  }

  age(i) {
    return this.shownAt[i] == null ? -1 : this.pt - this.shownAt[i];
  }

  onBeat() {}

  updateWork() {}

  onItem(i) {
    this.env.sfx.theaterTick(this.ok ? this.kind : 'bad', i);
    this.env.beat(0.35);
  }

  onComplete() {
    this.env.sfx.stamp(this.ok);
    this.env.complete(this.ok);
    if (this.extra > 0) this.env.pop(this.box.cx, this.box.y + 34, `+${this.extra} MORE`, C.lemon, 16);
  }

  stampText() {
    return 'DONE';
  }

  draw(g) {
    if (this.state === 'work') this.drawWork(g);
    else if (this.ok) this.drawPayoff(g);
    else this.drawFail(g);
    this.drawStamp(g);
  }

  drawWork() {}

  drawPayoff() {}

  header(g, text, sub) {
    const b = this.box;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `12px ${FONT_DISPLAY}`;
    g.fillStyle = this.color;
    g.fillText(text, b.x + 4, b.y + 14);
    if (sub) {
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.dim;
      g.fillText(sub, b.x + 4, b.y + 27);
    }
  }

  drawStamp(g) {
    if (this.doneAt == null) return;
    const a = this.pt - this.doneAt;
    const k = back(a / 0.22);
    const s = 1 + (1 - ease(a / 0.18)) * 1.6;
    const b = this.box;
    const text = this.ok ? this.stampText() : 'FIZZLE';
    const col = this.ok ? C.lemon : C.red;
    g.save();
    g.translate(b.x + b.w - 72, b.y + b.h - 30);
    g.rotate(-0.18);
    g.scale(s * k, s * k);
    g.globalAlpha = clamp(a / 0.06, 0, 1);
    g.font = `16px ${FONT_DISPLAY}`;
    const tw = g.measureText(text).width + 22;
    g.strokeStyle = col;
    g.lineWidth = 3;
    g.strokeRect(-tw / 2, -15, tw, 30);
    g.lineWidth = 1;
    g.strokeRect(-tw / 2 + 4, -11, tw - 8, 22);
    g.fillStyle = col;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 0, 1);
    g.restore();
  }

  drawFail(g) {
    const b = this.box;
    const glitch = this.pt < 0.6;
    const x = b.x + 10;
    const y = b.y + 20;
    const w = b.w - 20;
    const h = Math.min(b.h - 40, 30 + this.items.length * 18);
    g.fillStyle = 'rgba(255,79,94,0.08)';
    g.fillRect(x, y, w, h);
    g.strokeStyle = C.red;
    g.lineWidth = 1.5;
    g.strokeRect(x, y, w, h);
    g.font = `10px ${FONT_MONO}`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    this.items.forEach((it, i) => {
      if (this.age(i) < 0) return;
      const n = Math.floor(clamp(this.age(i) / 0.25, 0, 1) * it.text.length);
      g.fillStyle = C.red;
      g.fillText(fit(g, `✗ ${it.text.slice(0, n)}`, w - 16), x + 8, y + 18 + i * 18);
    });
    if (glitch) {
      // horizontal slice offsets: the spell tears
      for (let i = 0; i < 6; i++) {
        const sy = y + Math.random() * h;
        g.fillStyle = Math.random() < 0.5 ? 'rgba(255,79,94,0.35)' : 'rgba(79,216,255,0.25)';
        g.fillRect(x + (Math.random() - 0.5) * 30, sy, w * (0.3 + Math.random() * 0.7), 2 + Math.random() * 5);
      }
    }
  }
}

// ── list_dir: sonar sweep → entries snap into a neat grid ─────────────
class ScanAct extends Act {
  constructor(card, env) {
    super(card, env);
    this.kind = 'scan';
    this.blips = [];
  }

  get beatEvery() {
    return 0.45;
  }

  onBeat() {
    for (let i = 0; i < 3; i++) this.blips.push({ a: Math.random() * TAU, r: 0.25 + Math.random() * 0.7, at: this.t });
    if (this.blips.length > 24) this.blips.splice(0, this.blips.length - 24);
  }

  parse(result) {
    return lines(result.output).map((s) => ({ name: s.replace(/\/$/, ''), dir: /\/$/.test(s) }));
  }

  stampText() {
    return `${this.total} ENTRIES`;
  }

  drawWork(g) {
    const b = this.box;
    const r = Math.min(b.w, b.h) * 0.4;
    const sweep = this.t * 2.6;
    g.save();
    g.translate(b.cx, b.cy);
    g.strokeStyle = 'rgba(79,216,255,0.25)';
    g.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      g.beginPath();
      g.arc(0, 0, (r * i) / 3, 0, TAU);
      g.stroke();
    }
    g.beginPath();
    g.moveTo(-r, 0);
    g.lineTo(r, 0);
    g.moveTo(0, -r);
    g.lineTo(0, r);
    g.stroke();
    for (let i = 0; i < 18; i++) {
      g.fillStyle = `rgba(79,255,176,${0.22 * (1 - i / 18)})`;
      g.beginPath();
      g.moveTo(0, 0);
      g.arc(0, 0, r, sweep - (i + 1) * 0.05, sweep - i * 0.05);
      g.closePath();
      g.fill();
    }
    for (const bl of this.blips) {
      const a = 1 - (this.t - bl.at) / 1.4;
      if (a <= 0) continue;
      g.fillStyle = `rgba(79,255,176,${a})`;
      g.beginPath();
      g.arc(Math.cos(bl.a) * bl.r * r, Math.sin(bl.a) * bl.r * r, 3, 0, TAU);
      g.fill();
    }
    g.restore();
    this.header(g, 'SCANNING', String(this.card.label || '.'));
  }

  drawPayoff(g) {
    const b = this.box;
    const n = this.items.length;
    const cols = clamp(Math.ceil(Math.sqrt(n * 1.8)), 2, 6);
    const cw = (b.w - 10) / cols;
    const ch = 40;
    const top = b.y + 40;
    this.header(g, `ENTRIES ${Math.min(this.shown, n)}/${this.total}`, String(this.card.label || '.'));
    this.items.forEach((it, i) => {
      const age = this.age(i);
      if (age < 0) return;
      const tx = b.x + 5 + (i % cols) * cw + cw / 2;
      const ty = top + Math.floor(i / cols) * ch + 14;
      if (ty > b.y + b.h - 10) return;
      const k = ease(age / 0.18);
      const x = b.cx + (tx - b.cx) * k;
      const y = b.cy + (ty - b.cy) * k;
      const s = back(age / 0.22);
      g.save();
      g.translate(x, y);
      g.scale(s, s);
      if (it.dir) {
        g.fillStyle = '#e8a93a';
        g.fillRect(-11, -9, 9, 4);
        g.fillStyle = C.lemon;
        g.fillRect(-11, -6, 22, 14);
      } else {
        g.fillStyle = '#e9e3ff';
        g.beginPath();
        g.moveTo(-8, -10);
        g.lineTo(4, -10);
        g.lineTo(8, -6);
        g.lineTo(8, 10);
        g.lineTo(-8, 10);
        g.closePath();
        g.fill();
        const ext = (it.name.split('.').pop() || '').toLowerCase();
        g.fillStyle = { js: C.lemon, json: C.orange, md: C.cyan, css: C.pink, html: C.orange }[ext] || C.grape;
        g.fillRect(-8, 3, 16, 4);
      }
      if (age < 0.15) {
        g.strokeStyle = `rgba(255,255,255,${1 - age / 0.15})`;
        g.lineWidth = 2;
        g.strokeRect(-14, -13, 28, 26);
      }
      g.restore();
      g.font = `9px ${FONT_MONO}`;
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.fillStyle = it.dir ? C.lemon : C.ink;
      g.globalAlpha = k;
      g.fillText(fit(g, it.name, cw - 6), x, y + 22);
      g.globalAlpha = 1;
    });
    if (this.doneAt != null) {
      const a = this.pt - this.doneAt;
      const rows = Math.ceil(n / cols);
      g.strokeStyle = `rgba(79,255,176,${Math.max(0, 1 - a * 1.5)})`;
      g.lineWidth = 2;
      g.strokeRect(b.x + 2, top - 6, b.w - 4, Math.min(rows * ch + 8, b.h - 44));
    }
  }
}

// ── read_file: pages flip → the real lines print onto a scroll ─────────
class ReadAct extends Act {
  constructor(card, env) {
    super(card, env);
    this.kind = 'read';
  }

  get beatEvery() {
    return 0.28;
  }

  parse(result) {
    return lines(result.output).map((s) => {
      const m = s.match(/^\s*(\d+)\s{2}(.*)$/);
      return m ? { n: m[1], text: m[2] } : { n: '', text: s };
    });
  }

  stampText() {
    return 'READ ✓';
  }

  drawWork(g) {
    const b = this.box;
    const pw = Math.min(b.w * 0.34, 140);
    const ph = Math.min(b.h * 0.62, 150);
    const x = b.cx;
    const y = b.cy - ph / 2 + 6;
    g.fillStyle = '#2a1d4f';
    g.fillRect(x - pw - 6, y - 4, pw * 2 + 12, ph + 10);
    for (const side of [-1, 1]) {
      g.fillStyle = '#ece4ff';
      g.fillRect(side < 0 ? x - pw : x, y, pw, ph);
      g.fillStyle = 'rgba(42,26,77,0.25)';
      for (let i = 0; i < 9; i++) g.fillRect((side < 0 ? x - pw : x) + 10, y + 14 + i * (ph / 11), pw * (0.5 + ((i * 37) % 40) / 100), 2);
    }
    // the turning page
    const p = clamp((this.beatEvery - this.beatT) / this.beatEvery, 0, 1);
    const sx = Math.cos(p * Math.PI);
    g.fillStyle = sx > 0 ? '#ffffff' : '#d9cff5';
    g.fillRect(sx > 0 ? x : x + pw * sx, y, pw * Math.abs(sx), ph);
    g.strokeStyle = 'rgba(42,26,77,0.35)';
    g.strokeRect(sx > 0 ? x : x + pw * sx, y, pw * Math.abs(sx), ph);
    this.header(g, 'READING', String(this.card.label || ''));
  }

  drawPayoff(g) {
    const b = this.box;
    const pw = Math.min(b.w - 16, 380);
    const x = b.cx - pw / 2;
    const top = b.y + 36;
    const rowH = 13;
    const maxRows = Math.max(3, Math.floor((b.h - 50) / rowH));
    const shown = Math.min(this.shown, this.items.length);
    const first = Math.max(0, shown - maxRows);
    const rows = Math.min(shown, maxRows);
    const ph = 14 + rows * rowH;
    this.header(g, `LINES ${shown}/${this.total}`, this.result.summary);
    g.fillStyle = '#f1eaff';
    g.fillRect(x, top, pw, ph);
    g.fillStyle = '#b9a8e8';
    g.fillRect(x - 4, top - 5, pw + 8, 6);
    g.fillRect(x - 4, top + ph - 1, pw + 8, 6);
    g.font = `10px ${FONT_MONO}`;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    for (let i = first; i < shown; i++) {
      const it = this.items[i];
      const yy = top + 12 + (i - first) * rowH;
      const age = this.age(i);
      if (age < 0.2) {
        g.fillStyle = `rgba(255,225,79,${0.6 * (1 - age / 0.2)})`;
        g.fillRect(x + 2, yy - 10, pw - 4, rowH);
      }
      g.fillStyle = '#9b8fc0';
      g.fillText(it.n.padStart(3), x + 6, yy);
      g.fillStyle = '#2a1a4d';
      g.fillText(fit(g, it.text, pw - 44), x + 34, yy);
    }
    if (this.doneAt != null) {
      const a = this.pt - this.doneAt;
      const k = back(a / 0.25);
      g.save();
      g.translate(x + pw - 26, top + ph - 10);
      g.rotate(-0.3);
      g.scale(k * (1 + (1 - ease(a / 0.2))), k * (1 + (1 - ease(a / 0.2))));
      g.fillStyle = 'rgba(255,79,94,0.85)';
      g.beginPath();
      g.arc(0, 0, 16, 0, TAU);
      g.fill();
      g.fillStyle = '#fff';
      g.font = `8px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('READ', 0, 1);
      g.restore();
    }
  }
}

// ── grep: a lens scans the file grid → hits slide in, matches highlighted ─
class SearchAct extends Act {
  constructor(card, env) {
    super(card, env);
    this.kind = 'search';
    this.scanned = new Map();
    let re = null;
    try {
      const p = card.args && card.args.pattern;
      if (p) re = new RegExp(String(p), 'ig');
    } catch {
      re = null;
    }
    this.re = re;
  }

  get beatEvery() {
    return 0.16;
  }

  lens() {
    const b = this.box;
    return { x: b.cx + Math.sin(this.t * 1.3) * b.w * 0.36, y: b.cy + 8 + Math.sin(this.t * 2.1 + 1) * b.h * 0.26, r: Math.min(b.w, b.h) * 0.13 };
  }

  grid() {
    const b = this.box;
    const cols = 16;
    const rows = 7;
    const cw = (b.w - 20) / cols;
    const chh = (b.h - 60) / rows;
    return { cols, rows, cw, ch: chh, x: b.x + 10, y: b.y + 40 };
  }

  updateWork() {
    const L = this.lens();
    const G = this.grid();
    for (let r = 0; r < G.rows; r++) {
      for (let c = 0; c < G.cols; c++) {
        const cx = G.x + c * G.cw + G.cw / 2;
        const cy = G.y + r * G.ch + G.ch / 2;
        const key = r * G.cols + c;
        if (!this.scanned.has(key) && (cx - L.x) ** 2 + (cy - L.y) ** 2 < L.r * L.r) this.scanned.set(key, this.t);
      }
    }
  }

  parse(result) {
    return lines(result.output)
      .filter((s) => s !== '(no matches)')
      .map((s) => {
        const m = s.match(/^(.*?):(\d+):\s?(.*)$/);
        return m ? { path: m[1], line: m[2], text: m[3] } : { path: '', line: '', text: s };
      });
  }

  stampText() {
    return this.total ? `${this.total} HITS` : 'NO HITS';
  }

  drawCells(g, dim) {
    const G = this.grid();
    const cw = G.cw - 4;
    const ch = G.ch - 4;
    g.fillStyle = 'rgba(143,132,184,0.15)';
    for (let r = 0; r < G.rows; r++) {
      const y = G.y + r * G.ch + 2;
      for (let c = 0; c < G.cols; c++) {
        if (this.scanned.has(r * G.cols + c)) continue;
        g.fillRect(G.x + c * G.cw + 2, y, cw, ch);
      }
    }
    for (const [key, at] of this.scanned) {
      const r = Math.floor(key / G.cols);
      const c = key - r * G.cols;
      if (r >= G.rows) continue;
      const fresh = clamp(1 - (this.t - at) / 0.5, 0, 1);
      g.fillStyle = `rgba(79,216,255,${((0.25 + fresh * 0.6) * dim).toFixed(2)})`;
      g.fillRect(G.x + c * G.cw + 2, G.y + r * G.ch + 2, cw, ch);
    }
  }

  drawWork(g) {
    this.drawCells(g, 1);
    const L = this.lens();
    g.strokeStyle = C.ink;
    g.lineWidth = 3;
    g.beginPath();
    g.arc(L.x, L.y, L.r, 0, TAU);
    g.stroke();
    g.beginPath();
    g.moveTo(L.x + L.r * 0.7, L.y + L.r * 0.7);
    g.lineTo(L.x + L.r * 1.4, L.y + L.r * 1.4);
    g.lineWidth = 5;
    g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.beginPath();
    g.arc(L.x, L.y, L.r, 0, TAU);
    g.fill();
    const p = this.card.args && this.card.args.pattern;
    this.header(g, `SCANNED ${this.scanned.size}`, p ? `/${p}/` : '');
  }

  drawPayoff(g) {
    const b = this.box;
    this.drawCells(g, 0.4);
    g.fillStyle = 'rgba(14,10,28,0.7)';
    g.fillRect(b.x + 4, b.y + 34, b.w - 8, b.h - 40);
    this.header(g, `HITS ${Math.min(this.shown, this.items.length)}/${this.total}`, this.result.summary);
    const rowH = 30;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    this.items.forEach((it, i) => {
      const age = this.age(i);
      if (age < 0) return;
      const y = b.y + 52 + i * rowH;
      if (y > b.y + b.h - 8) return;
      const x = b.x + 10 - (1 - ease(age / 0.16)) * 40;
      g.globalAlpha = ease(age / 0.12);
      if (age < 0.25) {
        g.fillStyle = `rgba(255,225,79,${0.35 * (1 - age / 0.25)})`;
        g.fillRect(b.x + 6, y - 13, b.w - 12, rowH - 4);
      }
      g.fillStyle = C.lemon;
      g.font = `10px ${FONT_DISPLAY}`;
      g.fillText('◉', x, y);
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.cyan;
      g.fillText(fit(g, `${it.path}${it.line ? `:${it.line}` : ''}`, b.w - 40), x + 14, y);
      // snippet with the pattern highlighted
      g.font = `10px ${FONT_MONO}`;
      let cx = x + 14;
      const max = b.x + b.w - 12;
      const text = fit(g, it.text, b.w - 40);
      const parts = [];
      if (this.re) {
        let last = 0;
        this.re.lastIndex = 0;
        let m;
        while ((m = this.re.exec(text)) && m[0]) {
          parts.push({ s: text.slice(last, m.index), hl: false }, { s: m[0], hl: true });
          last = m.index + m[0].length;
        }
        parts.push({ s: text.slice(last), hl: false });
      } else parts.push({ s: text, hl: false });
      for (const part of parts) {
        if (!part.s) continue;
        const w = g.measureText(part.s).width;
        if (part.hl) {
          g.fillStyle = 'rgba(255,225,79,0.3)';
          g.fillRect(cx - 1, y + 3, w + 2, 12);
        }
        g.fillStyle = part.hl ? C.lemon : C.ink;
        g.fillText(part.s, cx, y + 13);
        cx += w;
        if (cx > max) break;
      }
      g.globalAlpha = 1;
    });
  }
}

// ── bash: terminal + activity scope → output prints, checks stamp in ────
class ExecAct extends Act {
  constructor(card, env) {
    super(card, env);
    this.kind = 'exec';
  }

  get beatEvery() {
    return 0.18;
  }

  stampText() {
    return 'EXIT 0';
  }

  term(g) {
    const b = this.box;
    const x = b.x + 6;
    const y = b.y + 4;
    const w = b.w - 12;
    const h = b.h - 10;
    g.fillStyle = '#07050f';
    g.fillRect(x, y, w, h);
    g.fillStyle = '#1d1538';
    g.fillRect(x, y, w, 16);
    g.fillStyle = C.red;
    g.beginPath();
    g.arc(x + 10, y + 8, 3.5, 0, TAU);
    g.fill();
    g.fillStyle = C.lemon;
    g.beginPath();
    g.arc(x + 22, y + 8, 3.5, 0, TAU);
    g.fill();
    g.fillStyle = C.mint;
    g.beginPath();
    g.arc(x + 34, y + 8, 3.5, 0, TAU);
    g.fill();
    g.font = `9px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(this.card.name, x + w / 2, y + 8);
    g.strokeStyle = this.doneAt != null && this.ok ? C.mint : '#2c2156';
    g.lineWidth = 1.5;
    g.strokeRect(x, y, w, h);
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.lemon;
    const rawCmd = `$ ${(this.card.args && this.card.args.command) || this.card.label}`;
    const cmdMax = w - 16;
    if (this._cmdRaw !== rawCmd || this._cmdMax !== cmdMax) {
      this._cmdRaw = rawCmd;
      this._cmdMax = cmdMax;
      this._cmdFit = fit(g, rawCmd, cmdMax);
    }
    g.fillText(this._cmdFit, x + 8, y + 32);
    return { x, y, w, h };
  }

  drawWork(g) {
    const T = this.term(g);
    const spin = '|/-\\'[Math.floor(this.t * 12) % 4];
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.ink;
    g.fillText(`${spin} running  ${this.t.toFixed(1)}s`, T.x + 8, T.y + 50);
    // activity scope: honest motion, no fake log lines
    const sy = T.y + T.h * 0.62;
    g.strokeStyle = C.mint;
    g.lineWidth = 1.5;
    g.beginPath();
    for (let i = 0; i <= 60; i++) {
      const x = T.x + 10 + ((T.w - 20) * i) / 60;
      const v = Math.sin(i * 0.5 + this.t * 9) * 0.5 + Math.sin(i * 1.7 - this.t * 5) * 0.3 + Math.sin(i * 0.2 + this.t * 2) * 0.2;
      const y = sy + v * 16 * (0.6 + 0.4 * Math.sin(this.t * 3));
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.stroke();
    for (let i = 0; i < 12; i++) {
      const hgt = (0.3 + 0.7 * Math.abs(Math.sin(this.t * (3 + i * 0.7) + i))) * 22;
      g.fillStyle = i % 3 ? 'rgba(79,255,176,0.5)' : 'rgba(255,225,79,0.6)';
      g.fillRect(T.x + 10 + i * 9, T.y + T.h - 10 - hgt, 6, hgt);
    }
    const heat = clamp(this.t / 5, 0, 1);
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(T.x + T.w - 110, T.y + T.h - 14, 100, 5);
    g.fillStyle = heat > 0.6 ? C.orange : C.lemon;
    g.fillRect(T.x + T.w - 110, T.y + T.h - 14, 100 * heat, 5);
  }

  drawPayoff(g) {
    const T = this.term(g);
    const rowH = 13;
    const maxRows = Math.max(2, Math.floor((T.h - 64) / rowH));
    const shown = Math.min(this.shown, this.items.length);
    const first = Math.max(0, shown - maxRows);
    g.font = `10px ${FONT_MONO}`;
    for (let i = first; i < shown; i++) {
      const it = this.items[i];
      const y = T.y + 48 + (i - first) * rowH;
      const good = /✓|\bpass(ed)?\b|\bok\b/i.test(it.text);
      const bad = /✗|\bfail(ed)?\b|error/i.test(it.text) && !/\b0 failed\b/i.test(it.text);
      const age = this.age(i);
      if ((good || bad) && age < 0.25) {
        const s = 1 + (1 - ease(age / 0.25)) * 1.5;
        g.save();
        g.translate(T.x + 14, y - 4);
        g.scale(s, s);
        g.fillStyle = good ? C.mint : C.red;
        g.font = `11px ${FONT_DISPLAY}`;
        g.textAlign = 'center';
        g.fillText(good ? '✓' : '✗', 0, 4);
        g.restore();
        g.font = `10px ${FONT_MONO}`;
        g.textAlign = 'left';
      }
      g.fillStyle = good ? C.mint : bad ? C.red : C.ink;
      g.fillText(fit(g, it.text, T.w - 36), T.x + 26, y);
    }
    if (this.doneAt != null) {
      const a = this.pt - this.doneAt;
      g.globalAlpha = clamp(a / 0.15, 0, 1);
      g.font = `15px ${FONT_DISPLAY}`;
      g.fillStyle = C.lemon;
      g.fillText(fit(g, this.result.summary, T.w - 120), T.x + 10, T.y + T.h - 12);
      g.globalAlpha = 1;
    }
  }

  onItem(i) {
    const t = this.items[i].text;
    const bad = /✗|\bfail(ed)?\b|error/i.test(t) && !/\b0 failed\b/i.test(t);
    this.env.sfx.theaterTick(bad ? 'bad' : /✓|\bpass(ed)?\b|\bok\b/i.test(t) ? 'check' : 'exec', i);
    this.env.beat(0.35);
  }
}

// ── write/edit: anvil strikes → lines get hammered into place ───────────
class ForgeAct extends Act {
  constructor(card, env) {
    super(card, env);
    this.kind = 'forge';
  }

  get beatEvery() {
    return 0.42;
  }

  // the beat is the moment the hammer lands: sparks fly up from the anvil's face
  onBeat() {
    const b = this.box;
    this.env.spawn(b.cx + 6, b.cy + 20, 14, { colors: [C.orange, C.lemon, '#fff'], speed: 260, g: 600, life: 0.5, angle: -Math.PI / 2, spread: Math.PI * 0.9 });
  }

  stampText() {
    return 'FORGED';
  }

  // the hammer's angle around its grip over one beat (p 0 → 1). 0 = the head flat on the anvil, positive =
  // raised above it. It lands at p = 0 (the beat), bounces a little, rises slowly, then slams down.
  static swing(p) {
    if (p < 0.12) return 0.16 * Math.sin((p / 0.12) * Math.PI);
    if (p < 0.8) return 1.2 * ease((p - 0.12) / 0.68);
    const k = (p - 0.8) / 0.2;
    return 1.2 * (1 - k * k);
  }

  drawWork(g) {
    const b = this.box;
    const ax = b.cx;
    const ay = b.cy + 30;
    g.fillStyle = '#3a3456';
    g.beginPath();
    g.moveTo(ax - 60, ay);
    g.lineTo(ax + 60, ay);
    g.lineTo(ax + 40, ay + 14);
    g.lineTo(ax + 26, ay + 40);
    g.lineTo(ax - 26, ay + 40);
    g.lineTo(ax - 40, ay + 14);
    g.closePath();
    g.fill();
    const glow = g.createLinearGradient(ax - 40, 0, ax + 40, 0);
    glow.addColorStop(0, '#ff4f5e');
    glow.addColorStop(0.5, '#ffe14f');
    glow.addColorStop(1, '#ff8a3d');
    g.fillStyle = glow;
    g.fillRect(ax - 36, ay - 10, 72, 9);
    // the grip is to the right of the anvil; the handle points left from it, the head at its far end. A positive
    // angle turns the head up (a clockwise turn on screen moves a left-pointing handle upward), so it comes
    // down onto the anvil from above
    const p = clamp((this.beatEvery - this.beatT) / this.beatEvery, 0, 1);
    const ang = ForgeAct.swing(p);
    g.save();
    g.translate(ax + 70, ay - 24); // at angle 0 the head's lower edge (y + 14) rests on the anvil's face (ay - 10)
    g.rotate(ang);
    g.fillStyle = '#8a5a2b';
    g.fillRect(-60, -3, 60, 6);
    g.fillStyle = '#c9c3e6';
    g.fillRect(-72, -14, 16, 28);
    g.restore();
    this.header(g, 'FORGING', String(this.card.label || ''));
  }

  drawPayoff(g) {
    const b = this.box;
    this.header(g, `LINES ${Math.min(this.shown, this.items.length)}/${this.total}`, this.result.summary);
    g.font = `10px ${FONT_MONO}`;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    this.items.forEach((it, i) => {
      const age = this.age(i);
      if (age < 0) return;
      const y = b.y + 48 + i * 14;
      if (y > b.y + b.h - 8) return;
      const add = /^\+/.test(it.text);
      const del = /^-/.test(it.text);
      if (age < 0.2) {
        g.fillStyle = `rgba(255,138,61,${0.5 * (1 - age / 0.2)})`;
        g.fillRect(b.x + 6, y - 10, b.w - 12, 13);
      }
      g.fillStyle = add ? C.mint : del ? C.red : C.ink;
      g.fillText(fit(g, it.text, b.w - 20), b.x + 10 + (1 - ease(age / 0.1)) * 20, y);
    });
  }
}

// ── workflow: summoning circle → the party's sigils light up ────────────
class SummonAct extends Act {
  constructor(card, env) {
    super(card, env);
    this.kind = 'summon';
  }

  get beatEvery() {
    return 0.5;
  }

  parse(result) {
    const m = String(result.summary || '').match(/(\d+)\s*\/\s*(\d+)/);
    const n = m ? Math.min(12, Number(m[1])) : 6;
    this.of = m ? Number(m[2]) : n;
    return Array.from({ length: Math.max(1, n) }, (_, i) => ({ i }));
  }

  stampText() {
    return `PARTY ${this.total}/${this.of || this.total}`;
  }

  circle(g, glow) {
    const b = this.box;
    const r = Math.min(b.w, b.h) * 0.38;
    g.save();
    g.translate(b.cx, b.cy + 6);
    g.strokeStyle = C.pink;
    g.globalAlpha = 0.5 + glow * 0.5;
    g.lineWidth = 1.5;
    g.rotate(this.t * 0.8);
    g.beginPath();
    g.arc(0, 0, r, 0, TAU);
    g.stroke();
    g.beginPath();
    g.arc(0, 0, r * 0.86, 0, TAU);
    g.stroke();
    g.rotate(-this.t * 1.6);
    for (let tri = 0; tri < 2; tri++) {
      g.beginPath();
      for (let i = 0; i <= 3; i++) {
        const a = tri * (Math.PI / 3) + (i / 3) * TAU - Math.PI / 2;
        if (i) g.lineTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
        else g.moveTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
      }
      g.stroke();
    }
    g.restore();
    return r;
  }

  drawWork(g) {
    this.circle(g, 0.5 + 0.5 * Math.sin(this.t * 4));
    this.header(g, 'SUMMONING', String(this.card.label || ''));
  }

  drawPayoff(g) {
    const b = this.box;
    const r = this.circle(g, 1);
    this.header(g, `PARTY ${Math.min(this.shown, this.items.length)}/${this.of || this.total}`, this.result.summary);
    const n = this.items.length;
    this.items.forEach((it, i) => {
      const age = this.age(i);
      if (age < 0) return;
      const a = (i / n) * TAU - Math.PI / 2;
      let rr = r * 0.93;
      if (this.doneAt != null) rr *= 1 - ease((this.pt - this.doneAt) / 0.3);
      const x = b.cx + Math.cos(a) * rr;
      const y = b.cy + 6 + Math.sin(a) * rr;
      const s = back(age / 0.25);
      g.save();
      g.translate(x, y);
      g.scale(s, s);
      g.fillStyle = C.lemon;
      g.globalAlpha = 0.28;
      g.beginPath();
      g.arc(0, 0, 11, 0, TAU);
      g.fill();
      g.globalAlpha = 1;
      g.font = `16px ${FONT_DISPLAY}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('✦', 0, 0);
      g.restore();
    });
  }

  onItem(i) {
    this.env.sfx.theaterTick('summon', i);
    this.env.beat(0.4);
  }
}

// ── anything else: an orb charges → output blocks stack up ─────────────
class GenericAct extends Act {
  constructor(card, env) {
    super(card, env);
    this.kind = 'generic';
  }

  drawWork(g) {
    const b = this.box;
    const p = 1 + 0.12 * Math.sin(this.t * 6);
    g.fillStyle = this.color;
    g.globalAlpha = 0.35;
    g.beginPath();
    g.arc(b.cx, b.cy, 30 * p, 0, TAU);
    g.fill();
    g.globalAlpha = 1;
    for (let i = 0; i < 6; i++) {
      const a = this.t * 2 + (i * TAU) / 6;
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(b.cx + Math.cos(a) * 48, b.cy + Math.sin(a) * 20, 2.5, 0, TAU);
      g.fill();
    }
    this.header(g, 'CASTING', String(this.card.label || ''));
  }

  drawPayoff(g) {
    const b = this.box;
    this.header(g, `OUTPUT ${Math.min(this.shown, this.items.length)}/${this.total}`, this.result.summary);
    g.font = `10px ${FONT_MONO}`;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    this.items.forEach((it, i) => {
      const age = this.age(i);
      if (age < 0) return;
      const y = b.y + 48 + i * 15;
      if (y > b.y + b.h - 8) return;
      g.globalAlpha = ease(age / 0.12);
      g.fillStyle = 'rgba(255,255,255,0.06)';
      g.fillRect(b.x + 6, y - 11 - (1 - ease(age / 0.15)) * 12, b.w - 12, 14);
      g.fillStyle = C.ink;
      g.fillText(fit(g, it.text, b.w - 20), b.x + 10, y - (1 - ease(age / 0.15)) * 12);
      g.globalAlpha = 1;
    });
  }
}

// ── equipment_tools: rummaging in the bag. Fast and crunchy: the bag shakes (squash and stretch, a rustle on
// every beat), rips open, and the tools it found fly out in arcs one after another (each a pop that climbs,
// a thud and a crack under it, faster and faster), then the flap slams shut under the stamp
class RummageAct extends Act {
  constructor(card, env) {
    super(card, env);
    this.kind = 'rummage';
    this.color = (card.equip && card.equip.color) || C.orange;
    this.kick = 0;
  }

  get beatEvery() {
    return 0.11;
  }

  get cap() {
    return 16;
  }

  onBeat() {
    this.kick = 1;
  }

  updateWork(dt) {
    this.kick = Math.max(0, this.kick - dt * 9);
  }

  startPayoff(result) {
    super.startPayoff(result);
    if (!this.ok) return;
    this.next = 0.14; // the rip comes first, then the tools
    this.interval = clamp(0.7 / Math.max(1, this.items.length), 0.035, 0.09);
    this.env.sfx.rummageOpen();
    this.env.beat(1);
  }

  // equipment_tools prints one JSON object per tool ({"tool":"github/list_issues",…}); the mock prints names
  parse(result) {
    return lines(result.output)
      .map((s) => {
        try {
          const j = JSON.parse(s);
          return j && j.tool ? { name: String(j.tool).replace(/^[^/]*\//, '') } : null;
        } catch {
          return /^[\w.-]+\/[\w.-]+$/.test(s) ? { name: s.replace(/^[^/]*\//, '') } : null;
        }
      })
      .filter(Boolean);
  }

  stampText() {
    return this.total ? `${this.total} TOOLS` : 'EMPTY';
  }

  // the bag: a pixel backpack; squash = how hard it is being shaken, open = how far the flap is up
  drawBag(g, x, y, s, squash, open) {
    const col = this.color;
    g.save();
    g.translate(x, y);
    g.scale(s * (1 + squash * 0.12), s * (1 - squash * 0.1));
    g.fillStyle = '#05030b';
    g.fillRect(-25, -18, 50, 44); // outline
    g.fillStyle = col;
    g.fillRect(-23, -16, 46, 40); // body
    g.fillStyle = 'rgba(0,0,0,0.28)';
    g.fillRect(-23, 14, 46, 10); // shade
    g.fillRect(-12, 2, 24, 12); // pocket
    g.fillStyle = '#05030b';
    g.fillRect(-4, 6, 8, 3); // pocket buckle
    g.fillRect(-14, -26, 28, 4); // handle
    g.fillRect(-14, -26, 4, 10);
    g.fillRect(10, -26, 4, 10);
    // the flap, hinged at the back edge
    g.save();
    g.translate(0, -16);
    g.rotate(-open * 1.9);
    g.fillStyle = '#05030b';
    g.fillRect(-26, -3, 52, 16);
    g.fillStyle = col;
    g.fillRect(-24, -1, 48, 12);
    g.fillStyle = 'rgba(255,255,255,0.35)';
    g.fillRect(-24, -1, 48, 3);
    g.restore();
    g.restore();
  }

  drawWork(g) {
    const b = this.box;
    const shake = this.kick;
    const x = b.cx + Math.sin(this.t * 61) * 4 * shake;
    const y = b.cy + 6 - shake * 5;
    this.drawBag(g, x, y, 1.5, shake, 0.12 + shake * 0.25);
    // dust and question marks puffing out of the gap
    g.font = `11px ${FONT_DISPLAY}`;
    g.textAlign = 'center';
    for (let i = 0; i < 4; i++) {
      const a = (this.t * 1.7 + i / 4) % 1;
      g.globalAlpha = 1 - a;
      g.fillStyle = i % 2 ? C.lemon : this.color;
      g.fillText(i % 2 ? '?' : '·', x + Math.sin(i * 2.4 + this.t * 3) * 26, y - 32 - a * 30);
    }
    g.globalAlpha = 1;
    this.header(g, 'RUMMAGING', String(this.card.label || ''));
  }

  drawPayoff(g) {
    const b = this.box;
    const n = this.items.length;
    const cols = clamp(Math.ceil(Math.sqrt(n * 2.2)), 2, 5);
    const cw = (b.w - 16) / cols;
    const top = b.y + 42;
    const bagX = b.cx;
    const bagY = b.y + b.h - 40;
    const closing = this.doneAt != null ? clamp((this.pt - this.doneAt) / 0.12, 0, 1) : 0;
    const open = this.pt < 0.14 ? back(this.pt / 0.14) : 1 - closing;
    const recoil = this.shown && this.age(this.shown - 1) >= 0 ? Math.max(0, 1 - this.age(this.shown - 1) / 0.08) : 0;
    this.drawBag(g, bagX, bagY, 1.2, recoil * 0.6 + closing * 0.8, open);
    this.header(g, `FOUND ${Math.min(this.shown, n)}/${this.total}`, String(this.card.label || ''));
    g.font = `12px ${FONT_MONO}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    this.items.forEach((it, i) => {
      const age = this.age(i);
      if (age < 0) return;
      const tx = b.x + 8 + (i % cols) * cw + cw / 2;
      const ty = top + Math.floor(i / cols) * 26;
      if (ty > bagY - 30) return;
      // a ballistic arc out of the bag, a little overshoot, then it sits
      const k = clamp(age / 0.2, 0, 1);
      const x = bagX + (tx - bagX) * ease(k);
      const y = bagY - 20 + (ty - bagY + 20) * k - Math.sin(k * Math.PI) * 46;
      const s = k < 1 ? 0.6 + k * 0.5 : 1 + Math.max(0, 0.15 - (age - 0.2)) ;
      g.save();
      g.translate(x, y);
      g.rotate((1 - k) * (i % 2 ? 0.5 : -0.5));
      g.scale(s, s);
      const w = Math.min(cw - 6, g.measureText(it.name).width + 14);
      g.fillStyle = '#05030b';
      g.fillRect(-w / 2 - 2, -12, w + 4, 24);
      g.fillStyle = k < 1 ? '#ffffff' : this.color;
      g.fillRect(-w / 2, -10, w, 20);
      g.fillStyle = '#05030b';
      g.fillText(fit(g, it.name, w - 6), 0, 1);
      g.restore();
    });
  }

  onItem(i) {
    this.env.sfx.theaterTick('rummage', i);
    this.env.beat(0.5);
  }
}

const ACTS = { scan: ScanAct, read: ReadAct, search: SearchAct, exec: ExecAct, forge: ForgeAct, summon: SummonAct, rummage: RummageAct, generic: GenericAct };

export function createAct(card, env) {
  const Cls = ACTS[card.kind] || GenericAct;
  return new Cls(card, env);
}
