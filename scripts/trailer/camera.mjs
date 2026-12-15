// The trailer's camera (edit.mjs): the recorded app is shown as boards floating over a dark stage, tilted in 3D,
// zoomed into the part that moves (the ARENA, the COMBO box …), kicked on the beats, shaken and split into colours on
// the hits, held for a few frames (hit stop) and slowed down before the drops. timeline.mjs says what, where and
// when; this file turns it into one draw list per frame (frameAt), and stageHtml() is the page that draws a list.
// The footage itself comes from edit.mjs's frame server: one JPEG per board per frame, cut and scaled by the page.
import * as DEFAULT_TL from './timeline.mjs';

const W = 1920;
const H = 1080;
const PERSPECTIVE = 1800;
const tlOf = (tl) => tl || DEFAULT_TL;
// the boxes of a desk scene recorded before record.mjs measured them (CSS px of 1920×1080)
const DESK_RECTS = { arena: [1074, 140, 829, 429], combo: [1445, 923, 320, 130], kujira: [1315, 923, 118, 130], cr: [180, 15, 170, 46], log: [17, 140, 1041, 761], quest: [1074, 627, 829, 274], input: [27, 923, 1276, 94], send: [1777, 923, 116, 130] };

const EASE = {
  linear: (x) => x,
  in: (x) => x * x * x,
  out: (x) => 1 - (1 - x) ** 3,
  inOut: (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2),
};
const lerp = (a, b, u) => a + (b - a) * u;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// a number from a frame and a channel: the same shake on every run
const noise = (f, i) => {
  let x = (f * 73856093) ^ (i * 19349663);
  x = (x ^ (x >>> 13)) * 1274126177;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296 - 0.5;
};

// speed at a beat offset: a number, or [[beat offset, speed], …] in between which it ramps
function speedAt(speed, b) {
  if (speed == null) return 1;
  if (typeof speed === 'number') return speed;
  if (b <= speed[0][0]) return speed[0][1];
  for (let i = 1; i < speed.length; i++) {
    const [b0, s0] = speed[i - 1];
    const [b1, s1] = speed[i];
    if (b <= b1) return lerp(s0, s1, (b - b0) / Math.max(1e-6, b1 - b0));
  }
  return speed[speed.length - 1][1];
}

// scenes: name → { marks, rects, css: { width, height }, video: { width, height }, fps }. wanted(i): whether shot i
// is drawn (edit.mjs --frames draws only the shots it needs; the others are left empty)
export function shotTimes(i, tl) {
  const T = tlOf(tl);
  return [T.at(T.SHOTS[i].beat), i + 1 < T.SHOTS.length ? T.at(T.SHOTS[i + 1].beat) : T.LENGTH];
}
export function makePlan(scenes, fps, wanted = () => true, tl) {
  const T = tlOf(tl);
  return T.SHOTS.map((s, i) => {
    const [t0, t1] = shotTimes(i, T);
    const n = Math.round((t1 - t0) * fps) + 1;
    const boards = (wanted(i) ? s.boards : []).map((b, j) => {
      const sc = scenes[b.src];
      if (!sc) throw new Error(`no footage for ${b.src}`);
      let from = b.from;
      if (Array.isArray(from)) {
        const m = sc.marks[from[0]];
        if (m == null) throw new Error(`${b.src} has no mark ${from[0]} (record.mjs writes the marks into ${b.src}.json)`);
        from = m + from[1];
      }
      // the scene's second at each frame of the shot (slow motion, ramps and hit stops)
      const times = new Float64Array(n);
      const stops = (b.stop || []).map(([o, fr]) => [Math.round(o * T.BEAT * fps), fr]);
      let st = Math.max(0, from);
      for (let f = 0; f < n; f++) {
        times[f] = st;
        if (stops.some(([sf, fr]) => f >= sf && f < sf + fr)) continue;
        st += speedAt(b.speed, f / fps / T.BEAT) / fps;
      }
      return { ...b, sc, times, id: `${i}-${j}` };
    });
    return { ...s, i, t0, t1, boards };
  });
}

// a region (a box name, [x, y, w, h] or 'full') → [x, y, w, h] of the scene's page, fitted to the board's aspect
function region(sc, look, pad, aspect) {
  const cw = sc.css.width;
  const ch = sc.css.height;
  let r = look === 'full' || !look ? [0, 0, cw, ch] : Array.isArray(look) ? look : sc.rects[look] || DESK_RECTS[look];
  if (!r) throw new Error(`no box "${look}" for ${sc.name} (scenes.mjs RECTS)`);
  let [x, y, w, h] = r;
  const cx = x + w / 2;
  const cy = y + h / 2;
  w *= pad || 1;
  h *= pad || 1;
  if (w / h > aspect) h = w / aspect;
  else w = h * aspect;
  return [cx, cy, w, h];
}

// where a board is on the picture and how big (px): the whole picture, a split's cell, or a phone standing up
function placeOf(b) {
  const sc = b.sc;
  const portrait = sc.css.height > sc.css.width;
  let cell = !b.place || b.place === 'full' || b.place === 'phone' ? { x: 0, y: 0, w: W, h: H } : b.place;
  if (portrait && (b.place === 'phone' || (b.cam && [].concat(b.cam)[0].look === 'full'))) {
    const hh = cell.h * (b.place === 'phone' ? 0.94 : 1);
    const ww = Math.min(cell.w, (hh * sc.css.width) / sc.css.height);
    return { x: cell.x, y: cell.y, w: Math.round(ww), h: Math.round((ww * sc.css.height) / sc.css.width) };
  }
  return { x: cell.x, y: cell.y, w: Math.round(cell.w), h: Math.round(cell.h) };
}

// the hits near t: how much is left of each (1 right on it, 0 after len)
function hitAmount(t, list, len) {
  let a = 0;
  for (const h of list) {
    const k = (t - h.t) / len;
    if (k >= 0 && k < 1) a = Math.max(a, h.amp * (1 - k) ** 2);
  }
  return a;
}

// the draw list of frame f: [{ id, src, k (the scene's frame), crop [x, y, w, h] in the scene's CSS px, w, h (the
// board's px), transform, opacity, rgb, glow, dim }], and the stage: shake, rays, tint
export function frameAt(plan, f, fps, tl) {
  const T = tlOf(tl);
  const HIT_T = T.HITS.map((h) => ({ ...h, t: T.at(h.beat) }));
  const t = f / fps;
  const shot = plan.find((s) => t >= s.t0 - 1e-9 && t < s.t1 - 1e-9) || plan[plan.length - 1];
  const sf = Math.max(0, Math.round((t - shot.t0) * fps));
  const sb = (t - shot.t0) / T.BEAT; // beats into the shot
  const u = clamp((t - shot.t0) / (shot.t1 - shot.t0), 0, 1);
  // the cut: a small kick, colour split and shake at the shot's start; the hits on top
  const fx = shot.fx || {};
  const cutAge = t - shot.t0;
  const cut = cutAge < 0.14 ? (1 - cutAge / 0.14) ** 2 : 0;
  const hitRgb = hitAmount(t, HIT_T.map((h) => ({ t: h.t, amp: h.rgb })), 0.3);
  const hitShake = hitAmount(t, HIT_T.map((h) => ({ t: h.t, amp: h.shake })), 0.45);
  const rgb = Math.max(hitRgb, cut * (fx.rgb ?? 7));
  const shakeAmp = Math.max(hitShake, (cutAge < 0.3 ? (1 - cutAge / 0.3) ** 2 : 0) * (fx.shake ?? 4));
  const burst = hitAmount(t, HIT_T.map((h) => ({ t: h.t, amp: h.burst || 0 })), 0.6);
  const red = (fx.red || 0) * (cutAge < 0.5 ? (1 - cutAge / 0.5) ** 1.5 : 0);
  // the punch: the picture kicks in on these beats of the shot (default: every beat)
  const punches = shot.punch || Array.from({ length: Math.ceil((shot.t1 - shot.t0) / T.BEAT) }, (_, k) => k);
  let punch = 0;
  for (const p of punches) {
    const a = (sb - p) * T.BEAT;
    if (a >= 0 && a < 0.35) punch = Math.max(punch, Math.exp(-a * 11));
  }
  const boards = shot.boards.map((b) => {
    const cams = [].concat(b.cam || [{ look: 'full' }]);
    const c0 = cams[0];
    const c1 = cams[1] || cams[0];
    const e = (EASE[b.ease || shot.ease || 'inOut'] || EASE.inOut)(u);
    const v = (k, d = 0) => lerp(c0[k] ?? d, c1[k] ?? c0[k] ?? d, e);
    const pl = placeOf(b);
    const aspect = pl.w / pl.h;
    const r0 = region(b.sc, c0.look, c0.pad, aspect);
    const r1 = region(b.sc, c1.look ?? c0.look, c1.pad ?? c0.pad, aspect);
    let [cx, cy, cw, chh] = r0.map((x, i) => lerp(x, r1[i], e));
    const zoom = v('zoom', 1) * (1 + 0.065 * punch);
    cw /= zoom;
    chh /= zoom;
    // never closer than the footage allows (MAX_ZOOM of the whole page on a full board)
    const minW = (b.sc.css.width * (pl.w / W)) / T.MAX_ZOOM;
    if (cw < minW) {
      chh *= minW / cw;
      cw = minW;
    }
    // never wider or taller than the page (the shape stays the board's)
    const fit = Math.min(1, b.sc.css.width / cw, b.sc.css.height / chh);
    cw *= fit;
    chh *= fit;
    cx = clamp(cx, cw / 2, b.sc.css.width - cw / 2);
    cy = clamp(cy, chh / 2, b.sc.css.height - chh / 2);
    // the board coming in (a split's boards, one by one): it slams in from bigger
    let enter = 1;
    if (b.enter != null) {
      const ea = t - (shot.t0 + b.enter * T.BEAT);
      if (ea < 0) return null;
      enter = clamp(ea / 0.12, 0, 1);
    }
    const s = v('s', 1) * (1 + 0.018 * punch) * (1 + (1 - EASE.out(enter)) * 0.3);
    const sh = shakeAmp;
    const tx = pl.x + v('x') + noise(f, 1) * sh * 2;
    const ty = pl.y + v('y') + noise(f, 2) * sh * 1.4;
    const rz = v('rz') + noise(f, 3) * sh * 0.06;
    const transform = `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) perspective(${PERSPECTIVE}px) translate3d(0px, 0px, ${v('z').toFixed(1)}px) rotateX(${v('rx').toFixed(2)}deg) rotateY(${v('ry').toFixed(2)}deg) rotateZ(${rz.toFixed(2)}deg) scale(${s.toFixed(4)})`;
    const k = Math.round(b.times[Math.min(sf, b.times.length - 1)] * b.sc.fps);
    return { id: b.id, src: b.src, k: Math.min(k, b.sc.frames - 1), crop: [cx - cw / 2, cy - chh / 2, cw, chh].map((x) => +x.toFixed(2)), w: pl.w, h: pl.h, transform, opacity: EASE.out(enter), rgb: +rgb.toFixed(2), dim: b.dim || 0 };
  });
  const greyUntil = T.GREY_UNTIL ?? 12;
  return {
    t,
    boards: boards.filter(Boolean),
    shake: [noise(f, 4) * shakeAmp * 0.6, noise(f, 5) * shakeAmp * 0.4],
    rays: +Math.min(1, burst).toFixed(3),
    red: +red.toFixed(3),
    // the end card: the stage goes darker behind the logo
    end: t >= T.END_AT ? 1 : 0,
    // the stage's light: grey while the screen is black and white, the brand colours after
    hue: t < T.at(greyUntil) ? 'grey' : 'colour',
  };
}

// the page that draws one frame list: window.render(list) → true once it is drawn
export function stageHtml() {
  return `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  html, body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: #08080c; }
  #bg { position: fixed; inset: 0;
    background:
      radial-gradient(ellipse at 50% 55%, rgba(0,229,255,0.10), rgba(0,0,0,0) 60%),
      radial-gradient(circle, rgba(255,255,255,0.10) 1.2px, rgba(0,0,0,0) 1.6px) 0 0 / 22px 22px,
      linear-gradient(180deg, #0c0c14, #050508); }
  #bg.grey { background:
      radial-gradient(ellipse at 50% 55%, rgba(200,200,210,0.07), rgba(0,0,0,0) 60%),
      radial-gradient(circle, rgba(255,255,255,0.08) 1.2px, rgba(0,0,0,0) 1.6px) 0 0 / 22px 22px,
      linear-gradient(180deg, #0c0c0e, #050506); }
  #rays { position: fixed; left: 50%; top: 50%; width: 3000px; height: 3000px; margin: -1500px 0 0 -1500px; opacity: 0;
    background: repeating-conic-gradient(from 0deg, rgba(255,227,77,0.55) 0deg 5deg, rgba(0,0,0,0) 5deg 15deg, rgba(0,229,255,0.45) 15deg 20deg, rgba(0,0,0,0) 20deg 30deg);
    -webkit-mask-image: radial-gradient(circle, rgba(0,0,0,1) 8%, rgba(0,0,0,0) 46%); mask-image: radial-gradient(circle, rgba(0,0,0,1) 8%, rgba(0,0,0,0) 46%); }
  #stage { position: fixed; inset: 0; }
  .board { position: absolute; left: ${W / 2}px; top: ${H / 2}px; transform-origin: 0 0; display: none; }
  .board canvas { position: absolute; display: block; transform: translate(-50%, -50%);
    box-shadow: 0 0 0 2px rgba(0,229,255,0.55), 0 0 46px rgba(0,229,255,0.28), 0 30px 80px rgba(0,0,0,0.85); }
  #tint { position: fixed; inset: 0; opacity: 0; background: radial-gradient(ellipse at 50% 50%, rgba(255,57,72,0) 35%, rgba(255,57,72,0.85) 100%); }
  #scan { position: fixed; inset: 0; pointer-events: none;
    background: repeating-linear-gradient(180deg, rgba(0,0,0,0.0) 0px, rgba(0,0,0,0.0) 2px, rgba(0,0,0,0.16) 3px, rgba(0,0,0,0.0) 4px);
    box-shadow: inset 0 0 220px rgba(0,0,0,0.75); }
  #endDim { position: fixed; inset: 0; background: #08080c; opacity: 0; }
</style></head>
<body><div id="bg"></div><div id="rays"></div><div id="stage"></div><div id="tint"></div><div id="endDim"></div><div id="scan"></div>
<script>
const stage = document.getElementById('stage');
const pool = [];
function board(i) {
  if (!pool[i]) {
    const el = document.createElement('div');
    el.className = 'board';
    const cv = document.createElement('canvas');
    el.appendChild(cv);
    stage.appendChild(el);
    pool[i] = { el, cv, ctx: cv.getContext('2d'), tmp: document.createElement('canvas') };
  }
  return pool[i];
}
// the red / green / blue of the picture moved apart by d px (the hits)
function split(B, bmp, w, h, d) {
  const t = B.tmp;
  if (t.width !== w || t.height !== h) { t.width = w; t.height = h; }
  const tc = t.getContext('2d');
  const c = B.ctx;
  c.globalCompositeOperation = 'copy';
  c.fillStyle = '#000';
  c.fillRect(0, 0, w, h);
  for (const [col, dx, dy] of [['#ff0000', -d, 0], ['#00ff00', 0, 0], ['#0000ff', d, d * 0.25]]) {
    tc.globalCompositeOperation = 'copy';
    tc.drawImage(bmp, 0, 0);
    tc.globalCompositeOperation = 'multiply';
    tc.fillStyle = col;
    tc.fillRect(0, 0, w, h);
    c.globalCompositeOperation = 'lighter';
    c.drawImage(t, dx, dy);
  }
  c.globalCompositeOperation = 'source-over';
}
window.render = async (L) => {
  await Promise.all(L.boards.map(async (b, i) => {
    const B = board(i);
    if (B.cv.width !== b.w || B.cv.height !== b.h) { B.cv.width = b.w; B.cv.height = b.h; }
    const blob = await (await fetch(b.url)).blob();
    const [x, y, w, h] = b.cropPx;
    const bmp = await createImageBitmap(blob, Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)), { resizeWidth: b.w, resizeHeight: b.h, resizeQuality: 'high' });
    if (b.rgb >= 1) split(B, bmp, b.w, b.h, b.rgb);
    else { B.ctx.globalCompositeOperation = 'copy'; B.ctx.drawImage(bmp, 0, 0); }
    bmp.close();
    B.el.style.display = 'block';
    B.el.style.transform = b.transform;
    B.el.style.opacity = b.opacity;
    B.cv.style.filter = b.dim ? 'brightness(' + (1 - b.dim).toFixed(2) + ') saturate(1.2)' : '';
  }));
  for (let i = L.boards.length; i < pool.length; i++) pool[i].el.style.display = 'none';
  stage.style.transform = 'translate(' + L.shake[0].toFixed(1) + 'px,' + L.shake[1].toFixed(1) + 'px)';
  const rays = document.getElementById('rays');
  rays.style.opacity = L.rays;
  rays.style.transform = 'rotate(' + (L.t * 40).toFixed(2) + 'deg) scale(' + (1 + L.rays * 0.4).toFixed(3) + ')';
  document.getElementById('tint').style.opacity = L.red;
  document.getElementById('bg').className = L.hue === 'grey' ? 'grey' : '';
  return true;
};
</script></body></html>`;
}
