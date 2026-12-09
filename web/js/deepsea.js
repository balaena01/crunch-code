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
// the backdrop's still layer (DeepSea.layerFor) is painted again once something in it has moved this many CSS
// pixels: 2 CSS px matches the screen pass's 2 CSS px Bayer dither cells, cutting ~43 repaints/s down to ~5/s
const LAYER_STEP = 2;
const SNOW_ALPHA = [0.3, 0.5, 0.7, 0.85];
const SNOW_CSS = SNOW_ALPHA.map((a) => `rgba(225, 238, 255, ${a})`);

export class DeepSea {
  constructor() {
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const XS = 21;
    const ZS = 12;
    const vCount = XS * ZS;
    // Flat typed grid of seabed vertices so repainting projects 252 points instead of 1,320 triangle corners
    const vx = new Float32Array(vCount);
    const vy = new Float32Array(vCount);
    const vz = new Float32Array(vCount);
    for (let j = 0; j < ZS; j++) {
      const z = 2.6 + j * 1.25;
      const lift = Math.max(0, j - 7) * 0.16;
      for (let i = 0; i < XS; i++) {
        const idx = j * XS + i;
        vx[idx] = -10 + i;
        vy[idx] = -1.35 + rnd() * 0.75 + lift;
        vz[idx] = z;
      }
    }
    this._vx = vx;
    this._vy = vy;
    this._vz = vz;
    this._px = new Float32Array(vCount);
    this._py = new Float32Array(vCount);

    // Precompute seabed normals, flat-shaded colours, fog and back-to-front draw order once (seabed & light never move)
    const seaTris = [];
    const addSeaTri = (i0, i1, i2) => {
      const ax = vx[i0], ay = vy[i0], az = vz[i0];
      const bx = vx[i1], by = vy[i1], bz = vz[i1];
      const cx = vx[i2], cy = vy[i2], cz = vz[i2];
      const czm = (az + bz + cz) / 3;
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const lam = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
      const sh = 0.18 + 0.82 * lam;
      const fog = Math.min(0.92, Math.max(0, (czm - 3.5) / 11));
      const r = (38 * sh + (FOG[0] - 38 * sh) * fog) | 0;
      const g = (47 * sh + (FOG[1] - 47 * sh) * fog) | 0;
      const b = (68 * sh + (FOG[2] - 68 * sh) * fog) | 0;
      seaTris.push({ i0, i1, i2, z: czm, css: `rgb(${r},${g},${b})` });
    };
    for (let j = 0; j < ZS - 1; j++) {
      for (let i = 0; i < XS - 1; i++) {
        const a = j * XS + i, b = a + 1, c = a + XS, d = c + 1;
        addSeaTri(a, c, b);
        addSeaTri(b, c, d);
      }
    }
    seaTris.sort((p, q) => q.z - p.z);
    this._seaTris = seaTris;

    // Bucket marine snow into 4 fixed alpha levels so drawing uses 4 fillStyle changes instead of 80 per frame
    this.snow = [];
    this._snowBuckets = SNOW_ALPHA.map(() => []);
    for (let i = 0; i < 80; i++) {
      const a = 0.25 + Math.random() * 0.6;
      const b = Math.min(SNOW_ALPHA.length - 1, Math.floor(((a - 0.25) / 0.6) * SNOW_ALPHA.length));
      const s = { x: Math.random(), y: Math.random(), v: 0.01 + Math.random() * 0.025, a, b };
      this.snow.push(s);
      this._snowBuckets[b].push(s);
    }
    this.reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this._waterGradH = 0;
    this._waterGrad = null;
    this._paintBuf = [];
  }

  view(W, H, t) {
    const f = H * 1.05;
    const cam = this.reduce ? [0, 0.15, 0] : [Math.sin(t * 0.15) * 0.25, 0.15 + Math.sin(t * 0.21) * 0.06, 0];
    const proj = (p) => {
      const z = p[2] - cam[2];
      return [W / 2 + (f * (p[0] - cam[0])) / z, H * 0.4 - (f * (p[1] - cam[1])) / z];
    };
    return { f, cam, proj, W, H };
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

  // flat-shade and paint a list of triangles, far to near (scalar math avoids per-triangle array allocations)
  paint(g, tris, view) {
    const { f, cam } = view;
    const camX = cam[0], camY = cam[1], camZ = cam[2];
    const halfW = view.W * 0.5;
    const baseH = view.H * 0.4;
    const items = this._paintBuf;
    items.length = 0;
    for (let idx = 0; idx < tris.length; idx++) {
      const tr = tris[idx];
      const a = tr.p[0], b = tr.p[1], c = tr.p[2];
      const cx = (a[0] + b[0] + c[0]) / 3;
      const cy = (a[1] + b[1] + c[1]) / 3;
      const cz = (a[2] + b[2] + c[2]) / 3;
      if (cz - camZ < 0.6) continue;
      const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
      const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const vx = cx - camX, vy = cy - camY, vz = cz - camZ;
      if (tr.floor) {
        if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
      } else if (tr.two) {
        if (nx * vx + ny * vy + nz * vz > 0) { nx = -nx; ny = -ny; nz = -nz; }
      } else {
        const tc = tr.center;
        if (nx * (cx - tc[0]) + ny * (cy - tc[1]) + nz * (cz - tc[2]) < 0) { nx = -nx; ny = -ny; nz = -nz; }
        if (nx * vx + ny * vy + nz * vz > 0) continue;
      }
      const lam = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
      const sh = tr.emi ? 0.55 + 0.45 * lam : 0.18 + 0.82 * lam;
      const fog = Math.min(0.92, Math.max(0, (cz - 3.5) / 11));
      const r0 = tr.col[0] * sh, g0 = tr.col[1] * sh, b0 = tr.col[2] * sh;
      const r = (r0 + (FOG[0] - r0) * fog) | 0;
      const gg = (g0 + (FOG[1] - g0) * fog) | 0;
      const bb = (b0 + (FOG[2] - b0) * fog) | 0;
      const za = a[2] - camZ, zb = b[2] - camZ, zc = c[2] - camZ;
      items.push({
        z: cz,
        ax: halfW + (f * (a[0] - camX)) / za,
        ay: baseH - (f * (a[1] - camY)) / za,
        bx: halfW + (f * (b[0] - camX)) / zb,
        by: baseH - (f * (b[1] - camY)) / zb,
        cx: halfW + (f * (c[0] - camX)) / zc,
        cy: baseH - (f * (c[1] - camY)) / zc,
        css: `rgb(${r},${gg},${bb})`,
      });
    }
    items.sort((p, q) => q.z - p.z);
    g.lineWidth = 0.8;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      g.fillStyle = it.css;
      g.strokeStyle = it.css;
      g.beginPath();
      g.moveTo(it.ax, it.ay);
      g.lineTo(it.bx, it.by);
      g.lineTo(it.cx, it.cy);
      g.closePath();
      g.fill();
      g.stroke();
    }
  }

  // Fast path for the static seabed: project the 252 shared grid vertices and paint pre-shaded, pre-sorted triangles
  paintSea(g, W, H, view) {
    const { f, cam } = view;
    const camX = cam[0], camY = cam[1];
    const halfW = W * 0.5;
    const baseH = H * 0.4;
    const vx = this._vx, vy = this._vy, vz = this._vz;
    const px = this._px, py = this._py;
    for (let i = 0; i < vx.length; i++) {
      const invZ = f / vz[i];
      px[i] = halfW + (vx[i] - camX) * invZ;
      py[i] = baseH - (vy[i] - camY) * invZ;
    }
    const tris = this._seaTris;
    g.lineWidth = 0.8;
    for (let i = 0; i < tris.length; i++) {
      const tr = tris[i];
      g.fillStyle = tr.css;
      g.strokeStyle = tr.css;
      g.beginPath();
      g.moveTo(px[tr.i0], py[tr.i0]);
      g.lineTo(px[tr.i1], py[tr.i1]);
      g.lineTo(px[tr.i2], py[tr.i2]);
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
    // shafts of light from the surface, far above (batched into one path)
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = 'rgba(150, 205, 255, 0.06)';
    g.beginPath();
    for (let i = 0; i < shafts.length; i++) {
      const x0 = shafts[i];
      g.moveTo(x0 - 0.02 * W, 0);
      g.lineTo(x0 + 0.04 * W, 0);
      g.lineTo(x0 + 0.21 * W, H * 0.92);
      g.lineTo(x0 + 0.07 * W, H * 0.92);
      g.closePath();
    }
    g.fill();
    g.globalCompositeOperation = 'source-over';
    this.paintSea(g, W, H, view);
    g.restore();
  }

  // The water, the shafts and the floor (water()) are painted into an offscreen layer at 1x CSS resolution (the
  // low-poly backdrop passes through the 2 CSS px Bayer screen pass anyway, so 1x cuts raster + blit pixels by up to
  // 4x on high-DPR PCs). The layer is repainted only when the sway or shaft drift exceeds LAYER_STEP CSS pixels
  // (~5 times/s instead of ~43 times/s), or when size/intensity changes.
  layerFor(g, W, H, view, shafts, intensity) {
    if (typeof document === 'undefined' || !g.canvas) return false;
    const lw = Math.max(1, Math.round(W));
    const lh = Math.max(1, Math.round(H));
    let L = this.layer;
    if (!L) {
      const c = document.createElement('canvas');
      const lg = c.getContext('2d', { alpha: false });
      if (!lg) return false;
      L = this.layer = { c, g: lg, key: '', cam: null, shafts: null };
    }
    const key = `${lw}x${lh}|${intensity}`;
    let stale = L.key !== key;
    if (!stale) {
      // how far the nearest floor row (z 2.6) and the shafts have moved in CSS pixels since the layer was painted
      const near = (view.f / 2.6) * Math.hypot(view.cam[0] - L.cam[0], view.cam[1] - L.cam[1]);
      let drift = 0;
      for (let i = 0; i < shafts.length; i++) drift = Math.max(drift, Math.abs(shafts[i] - L.shafts[i]));
      stale = Math.max(near, drift) >= LAYER_STEP;
    }
    if (stale) {
      if (L.c.width !== lw || L.c.height !== lh) {
        L.c.width = lw;
        L.c.height = lh;
      }
      L.g.setTransform(1, 0, 0, 1, 0, 0);
      this.water(L.g, lw, lh, view, shafts, intensity);
      L.key = key;
      L.cam = view.cam.slice();
      L.shafts = shafts.slice();
    }
    g.drawImage(L.c, 0, 0, W, H);
    return true;
  }

  backdrop(g, W, H, t, { intensity = 1, dt = 1 / 60 } = {}) {
    const view = this.view(W, H, t);
    const shafts = [
      W * 0.18 + Math.sin(t * 0.3) * W * 0.04,
      W * 0.48 + Math.sin(t * 0.3 + 2) * W * 0.04,
      W * 0.78 + Math.sin(t * 0.3 + 4) * W * 0.04,
    ];
    if (!this.layerFor(g, W, H, view, shafts, intensity)) this.water(g, W, H, view, shafts, intensity);
    g.save();
    g.globalAlpha = intensity;
    const tris = [];
    this.whale(t, tris);
    this.paint(g, tris, view);
    // marine snow: advance all particles, then paint in 4 alpha buckets (4 fillStyle switches instead of 80)
    const driftScale = 0.0004 * dt * 60;
    const stepY = dt * 2;
    for (let b = 0; b < this._snowBuckets.length; b++) {
      const list = this._snowBuckets[b];
      g.fillStyle = SNOW_CSS[b];
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        s.y += s.v * stepY;
        s.x += Math.sin(t * 0.7 + s.y * 9) * driftScale;
        if (s.y > 1) {
          s.y = 0;
          s.x = Math.random();
        }
        g.fillRect(Math.round(s.x * W), Math.round(s.y * H), 2, 2);
      }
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
