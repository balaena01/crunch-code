// The arena's world: the deep sea of a sunken Earth, where Yaseki Kujira lives.
// A low-poly seabed, a slow low-poly whale, shafts of light from far above and marine snow,
// flat-shaded in plain colours. The screen pass (screen.js) then dithers it to the current colour stage.
//   backdrop(g, W, H, t, { intensity })   every scene stands on this
//   crystal(g, W, H, t, { power, kick })  the POWER crystal of the idle screen → { x, y, r } on screen

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const neg = (a) => [-a[0], -a[1], -a[2]];
const LIGHT = norm([-0.35, 0.85, -0.4]);
const FOG = [3, 8, 16];
// the whale's body: [position along it 0..1 from the head, radius]
const PROF = [[0, 0.12], [0.06, 0.4], [0.17, 0.54], [0.32, 0.57], [0.48, 0.5], [0.63, 0.37], [0.77, 0.23], [0.89, 0.12], [1, 0.06]];
const SIDES = 6;
// the backdrop's still layer (DeepSea.layerFor) is painted again once something in it has moved this many canvas
// pixels: half a pixel, below what the screen pass shows (a phone's pass draws 2-pixel cells)
const LAYER_STEP = 0.5;

export class DeepSea {
  constructor() {
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const XS = 21;
    const ZS = 12;
    const hgt = [];
    for (let j = 0; j < ZS; j++) {
      const row = [];
      for (let i = 0; i < XS; i++) row.push(-1.35 + rnd() * 0.75 + Math.max(0, j - 7) * 0.16);
      hgt.push(row);
    }
    const P = (i, j) => [-10 + i, hgt[j][i], 2.6 + j * 1.25];
    this.sea = [];
    for (let j = 0; j < ZS - 1; j++) {
      for (let i = 0; i < XS - 1; i++) {
        const a = P(i, j), b = P(i + 1, j), c = P(i, j + 1), d = P(i + 1, j + 1);
        this.sea.push({ p: [a, c, b], col: [38, 47, 68], floor: true }, { p: [b, c, d], col: [38, 47, 68], floor: true });
      }
    }
    this.snow = [];
    for (let i = 0; i < 80; i++) this.snow.push({ x: Math.random(), y: Math.random(), v: 0.01 + Math.random() * 0.025, a: 0.25 + Math.random() * 0.6 });
    this.reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  view(W, H, t) {
    const f = H * 1.05;
    const cam = this.reduce ? [0, 0.15, 0] : [Math.sin(t * 0.15) * 0.25, 0.15 + Math.sin(t * 0.21) * 0.06, 0];
    const proj = (p) => {
      const z = p[2] - cam[2];
      return [W / 2 + (f * (p[0] - cam[0])) / z, H * 0.4 - (f * (p[1] - cam[1])) / z];
    };
    return { f, cam, proj };
  }

  whale(t, out) {
    t += 30; // already in view when the arena opens
    const L = 4.4;
    const wx = 8 - ((t * (this.reduce ? 0.15 : 0.32)) % 16);
    const wy = 0.95 + Math.sin(t * 0.4) * 0.15;
    const wz = 6.6 + Math.sin(t * 0.13) * 0.6;
    const yaw = 0.34 + Math.sin(t * 0.2) * 0.08;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const xf = (p) => [p[0] * cy - p[2] * sy + wx, p[1] + wy, p[0] * sy + p[2] * cy + wz];
    const rings = PROF.map(([u, r]) => {
      const lx = -L / 2 + u * L;
      const ly = Math.sin(t * 1.6 - u * 3.2) * 0.22 * u * u;
      const pts = [];
      for (let k = 0; k < SIDES; k++) {
        const a = (k / SIDES) * Math.PI * 2 + Math.PI / SIDES;
        pts.push([lx, ly + Math.cos(a) * r * 0.95, Math.sin(a) * r]);
      }
      return { c: [lx, ly, 0], pts };
    });
    const center = xf([0, 0, 0]);
    const back = [110, 150, 210];
    const belly = [214, 226, 240];
    for (let i = 0; i < rings.length - 1; i++) {
      for (let k = 0; k < SIDES; k++) {
        const a = rings[i].pts[k], b = rings[i].pts[(k + 1) % SIDES], c = rings[i + 1].pts[(k + 1) % SIDES], d = rings[i + 1].pts[k];
        const mid = ((k + 0.5) / SIDES) * Math.PI * 2 + Math.PI / SIDES;
        const col = Math.cos(mid) < -0.6 ? belly : back;
        out.push({ p: [xf(a), xf(b), xf(c)], col, center }, { p: [xf(a), xf(c), xf(d)], col, center });
      }
    }
    const head = xf([-L / 2 - 0.12, rings[0].c[1], 0]);
    for (let k = 0; k < SIDES; k++) out.push({ p: [head, xf(rings[0].pts[k]), xf(rings[0].pts[(k + 1) % SIDES])], col: back, center });
    const last = rings[rings.length - 1];
    const tail = xf(last.c);
    for (let k = 0; k < SIDES; k++) out.push({ p: [tail, xf(last.pts[k]), xf(last.pts[(k + 1) % SIDES])], col: back, center });
    const root = rings[7].c;
    const ye = last.c[1];
    const lift = Math.sin(t * 1.6 - 3.2) * 0.12;
    for (const s of [1, -1]) out.push({ p: [xf(root), xf([L / 2 + 0.44, ye + lift, 0.62 * s]), xf([L / 2 + 0.2, ye, 0])], col: back, two: true });
    for (const k of [2, 3]) {
      const p = rings[3].pts[k];
      const s = k === 2 ? 1 : -1;
      out.push({ p: [xf(p), xf([p[0] + 0.32, p[1], p[2]]), xf([p[0] + 0.18, p[1] - 0.34, p[2] + 0.42 * s])], col: belly, two: true });
    }
  }

  // flat-shade and paint a list of triangles, far to near
  paint(g, tris, view) {
    const { cam, proj } = view;
    const items = [];
    for (const tr of tris) {
      const [a, b, c] = tr.p;
      const cen = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      if (cen[2] - cam[2] < 0.6) continue;
      let n = norm(cross(sub(b, a), sub(c, a)));
      const v = sub(cen, cam);
      if (tr.floor) {
        if (n[1] < 0) n = neg(n);
      } else if (tr.two) {
        if (dot(n, v) > 0) n = neg(n);
      } else {
        if (dot(n, sub(cen, tr.center)) < 0) n = neg(n);
        if (dot(n, v) > 0) continue;
      }
      const lam = Math.max(0, dot(n, LIGHT));
      const sh = tr.emi ? 0.55 + 0.45 * lam : 0.18 + 0.82 * lam;
      const fog = Math.min(0.92, Math.max(0, (cen[2] - 3.5) / 11));
      const col = [0, 1, 2].map((i) => {
        const x = tr.col[i] * sh;
        return x + (FOG[i] - x) * fog;
      });
      items.push({ z: cen[2], a: proj(a), b: proj(b), c: proj(c), col });
    }
    items.sort((p, q) => q.z - p.z);
    g.lineWidth = 0.8;
    for (const it of items) {
      const css = `rgb(${it.col[0] | 0},${it.col[1] | 0},${it.col[2] | 0})`;
      g.fillStyle = css;
      g.strokeStyle = css;
      g.beginPath();
      g.moveTo(it.a[0], it.a[1]);
      g.lineTo(it.b[0], it.b[1]);
      g.lineTo(it.c[0], it.c[1]);
      g.closePath();
      g.fill();
      g.stroke();
    }
  }

  // the water, the light shafts from the surface and the sea floor: everything of the backdrop that moves only with
  // the camera's slow sway and the shafts' slow drift (shafts: their x positions)
  water(g, W, H, view, shafts, intensity) {
    g.save();
    g.fillStyle = '#010203';
    g.fillRect(0, 0, W, H);
    g.globalAlpha = intensity;
    const grd = g.createLinearGradient(0, 0, 0, H);
    grd.addColorStop(0, '#0d2a48');
    grd.addColorStop(0.22, '#040c16');
    grd.addColorStop(1, '#010203');
    g.fillStyle = grd;
    g.fillRect(0, 0, W, H);
    // shafts of light from the surface, far above
    g.globalCompositeOperation = 'lighter';
    for (const x0 of shafts) {
      g.fillStyle = 'rgba(150, 205, 255, 0.06)';
      g.beginPath();
      g.moveTo(x0 - 0.02 * W, 0);
      g.lineTo(x0 + 0.04 * W, 0);
      g.lineTo(x0 + 0.21 * W, H * 0.92);
      g.lineTo(x0 + 0.07 * W, H * 0.92);
      g.closePath();
      g.fill();
    }
    g.globalCompositeOperation = 'source-over';
    this.paint(g, this.sea, view);
    g.restore();
  }

  // The water, the shafts and the floor (water()) are painted into a layer of their own, the size of the arena's
  // canvas, and copied onto the arena on every frame: about 960 fills and strokes of small triangles a frame become one
  // copy (the SKILL CAST and every scene that moves fast draw the backdrop 60 times a second). The layer is painted
  // again when the sway or the drift has moved something by LAYER_STEP canvas pixels or more since it was painted (at
  // the nearest row of the floor, which moves the most), or the size or the intensity changed. The whale and the marine
  // snow are drawn on every frame as before, after the floor: the part of the floor nearer than the whale is always
  // well below it on the screen, so drawing the whole floor first gives the same picture. Without a document (the
  // tests in Node) everything is painted straight onto the arena, as before.
  layerFor(g, W, H, view, shafts, intensity) {
    if (typeof document === 'undefined' || !g.getTransform || !g.canvas) return false;
    const m = g.getTransform();
    const sx = m.a;
    const sy = m.d;
    const cw = g.canvas.width;
    const ch = g.canvas.height;
    let L = this.layer;
    if (!L) {
      const c = document.createElement('canvas');
      const lg = c.getContext('2d', { alpha: false });
      if (!lg) return false;
      L = this.layer = { c, g: lg, key: '', cam: null, shafts: null };
    }
    const key = `${cw}x${ch}|${W}x${H}|${sx},${sy}|${intensity}`;
    let stale = L.key !== key;
    if (!stale) {
      // how far the nearest floor row (z 2.6) and the shafts have moved on the canvas since the layer was painted
      const near = (view.f / 2.6) * Math.hypot(view.cam[0] - L.cam[0], view.cam[1] - L.cam[1]);
      let drift = 0;
      for (let i = 0; i < shafts.length; i++) drift = Math.max(drift, Math.abs(shafts[i] - L.shafts[i]));
      stale = Math.max(near, drift) * Math.max(sx, sy) >= LAYER_STEP;
    }
    if (stale) {
      if (L.c.width !== cw || L.c.height !== ch) {
        L.c.width = cw;
        L.c.height = ch;
      }
      L.g.setTransform(sx, 0, 0, sy, 0, 0);
      this.water(L.g, W, H, view, shafts, intensity);
      L.key = key;
      L.cam = view.cam.slice();
      L.shafts = shafts.slice();
    }
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(L.c, 0, 0);
    g.restore();
    return true;
  }

  backdrop(g, W, H, t, { intensity = 1, dt = 1 / 60 } = {}) {
    const view = this.view(W, H, t);
    const shafts = [0, 1, 2].map((i) => W * (0.18 + i * 0.3) + Math.sin(t * 0.3 + i * 2) * W * 0.04);
    if (!this.layerFor(g, W, H, view, shafts, intensity)) this.water(g, W, H, view, shafts, intensity);
    g.save();
    g.globalAlpha = intensity;
    const tris = [];
    this.whale(t, tris);
    this.paint(g, tris, view);
    // marine snow (the sideways drift is per second, as at 60 frames a second, so a calm arena drawn less often
    // drifts the same)
    for (const s of this.snow) {
      s.y += s.v * dt * 2;
      s.x += Math.sin(t * 0.7 + s.y * 9) * 0.0004 * dt * 60;
      if (s.y > 1) {
        s.y = 0;
        s.x = Math.random();
      }
      g.fillStyle = `rgba(225, 238, 255, ${s.a})`;
      g.fillRect(Math.round(s.x * W), Math.round(s.y * H), 2, 2);
    }
    g.restore();
  }

  crystal(g, W, H, t, { power = 0, kick = 0, spin = t } = {}) {
    const view = this.view(W, H, t);
    const { f, cam, proj } = view;
    const p = Math.min(1, Math.log10(1 + power) / 4);
    const s = 0.8 + p * 0.5 + kick * 0.08;
    const c = [0, -0.2 + Math.sin(t * 1.3) * 0.06, 4.4];
    const h = 0.6 * s;
    const r = 0.33 * s;
    const top = [c[0], c[1] + h, c[2]];
    const bot = [c[0], c[1] - h, c[2]];
    const eq = [];
    for (let k = 0; k < 4; k++) {
      const a = spin + (k * Math.PI) / 2;
      eq.push([c[0] + Math.cos(a) * r, c[1], c[2] + Math.sin(a) * r]);
    }
    const tris = [];
    const col = [40, 230, 255];
    for (let k = 0; k < 4; k++) {
      tris.push({ p: [top, eq[k], eq[(k + 1) % 4]], col, center: c, emi: true });
      tris.push({ p: [bot, eq[(k + 1) % 4], eq[k]], col, center: c, emi: true });
    }
    // its shadow on the sea floor, then the glow, then the crystal
    const sp = proj([c[0], -1.12, c[2]]);
    g.save();
    g.fillStyle = 'rgba(0, 0, 0, 0.45)';
    g.beginPath();
    g.ellipse(sp[0], sp[1], W * 0.06 * (0.7 + p * 0.6), H * 0.018, 0, 0, Math.PI * 2);
    g.fill();
    const cp = proj(c);
    const gr = (f * (0.55 + p * 0.9 + kick * 0.3)) / (c[2] - cam[2]);
    const glow = g.createRadialGradient(cp[0], cp[1], 0, cp[0], cp[1], gr);
    glow.addColorStop(0, `rgba(0, 229, 255, ${0.22 + p * 0.3 + kick * 0.2})`);
    glow.addColorStop(1, 'rgba(0, 229, 255, 0)');
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = glow;
    g.fillRect(cp[0] - gr, cp[1] - gr, gr * 2, gr * 2);
    g.globalCompositeOperation = 'source-over';
    this.paint(g, tris, view);
    g.restore();
    return { x: cp[0], y: cp[1], r: (f * h) / (c[2] - cam[2]) };
  }
}
