// The trailer's words as a page (edit.mjs draws it frame by frame on a transparent background): render(t) puts
// every element where it is at second t, so a frame needs nothing from the frames before it. The app's own fonts
// (web/fonts: DotGothic16, M PLUS 1 Code) and the brand's colours (docs/brand-guidelines.md); the brand logo
// (web/assets/branding/logo/crunch-logo.png).
//   big    one or two lines on a dark band: they drop in large and snap to size, bounce a little on each beat, shake
//          in red and cyan when they come and go
//   punch  one word of the montage, a beat long, in a colour of its own
//   logo   the brand logo slammed in (at the first hit, and at the end over the dimmed app)
//   tag    the end card's line under the logo
//   small  the site's address under the end logo
// A drop (timeline.mjs DROPS) adds one short white flash, at most 0.8 opacity and gone within 0.2 s.
export function titlesHtml({ fontCss, logo, words, titles, drops, grid0, beat, length, endAt }) {
  const data = JSON.stringify({ words, titles, drops, grid0, beat, length, endAt });
  return `<!doctype html>
<html><head><meta charset="utf-8">
<link rel="stylesheet" href="${fontCss}">
<style>
  html, body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: transparent; }
  #stage { position: fixed; inset: 0; }
  .el { position: absolute; left: 960px; top: 470px; transform-origin: 50% 50%; display: none; white-space: nowrap; text-align: center; }
  .band { position: absolute; left: 50%; top: 50%; width: 2300px; transform: translate(-50%, -50%) skewY(-2.5deg);
    background: linear-gradient(90deg, rgba(16,16,21,0) 0%, rgba(16,16,21,0.82) 14%, rgba(16,16,21,0.82) 86%, rgba(16,16,21,0) 100%);
    border-top: 5px solid #00E5FF; border-bottom: 5px solid #FF3948; }
  .lines { position: relative; }
  .line { font: 400 112px "DotGothic16", "M PLUS 1 Code", sans-serif; line-height: 1.22; color: #FFFFFF; letter-spacing: 0.04em; }
  .cap .line { font-size: 74px; line-height: 1.24; letter-spacing: 0.03em; }
  .cap .band { transform: translate(-50%, -50%) skewY(-1.2deg); background: linear-gradient(90deg, rgba(10,12,20,0) 0%, rgba(10,12,20,0.88) 12%, rgba(10,12,20,0.88) 88%, rgba(10,12,20,0) 100%); border-top: 4px solid #00E5FF; border-bottom: 4px solid #FF3948; }
  .sub .line { font-size: 62px; line-height: 1.2; color: #00E5FF; letter-spacing: 0.08em; }
  .sub .band { transform: translate(-50%, -50%) skewY(-1deg); background: linear-gradient(90deg, rgba(10,12,20,0) 0%, rgba(10,12,20,0.84) 18%, rgba(10,12,20,0.84) 82%, rgba(10,12,20,0) 100%); border-top: 3px solid #00E5FF; border-bottom: 3px solid #FFE34D; }
  .punch .line { font-size: 150px; }
  .small .line { font: 700 64px "M PLUS 1 Code", sans-serif; letter-spacing: 0.2em; }
  .tag .line { font-size: 76px; display: inline-block; margin: 0 0.3em; }
  .tag .lines { white-space: nowrap; }
  .logo img { width: 1150px; display: block; }
  #dim { position: fixed; inset: 0; background: #101015; opacity: 0; }
  #flash { position: fixed; inset: 0; background: #FFFFFF; opacity: 0; }
</style></head>
<body><div id="stage"><div id="dim"></div></div><div id="flash"></div>
<script>
const D = ${data};
const stage = document.getElementById('stage');
const COLORS = { phone: '#00E5FF', zero: '#FFE34D', free: '#36D66B', url: '#00E5FF' };
// a number from the frame and an index: the same jitter on every run
const rnd = (f, i) => { let x = (f * 73856093) ^ (i * 19349663); x = (x ^ (x >>> 13)) * 1274126177; return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
const els = D.titles.map((it, i) => {
  const e = document.createElement('div');
  e.className = 'el ' + it.kind;
  if (it.kind === 'logo') {
    e.innerHTML = '<img src="${logo}" alt="">';
  } else {
    const lines = D.words[it.key] || [it.key];
    const hasBand = it.kind === 'big' || it.kind === 'cap' || it.kind === 'sub';
    e.innerHTML = (hasBand ? '<div class="band"></div>' : '') + '<div class="lines">' + lines.map((l) => '<div class="line"></div>').join('') + '</div>';
    e.querySelectorAll('.line').forEach((n, k) => { n.textContent = lines[k]; const c = (it.colors && it.colors[k]) || COLORS[it.key]; if (c) n.style.color = c; });
    const band = e.querySelector('.band');
    if (band) band.style.height = (it.kind === 'cap' ? lines.length * 94 + 34 : it.kind === 'sub' ? lines.length * 80 + 28 : lines.length * 137 + 50) + 'px';
  }
  stage.appendChild(e);
  return e;
});
const backOut = (x) => { const c = 1.9; x -= 1; return 1 + (c + 1) * x * x * x + c * x * x; };
window.ready = async () => {
  const all = Object.values(D.words).flat().join('');
  await Promise.all([document.fonts.load('112px "DotGothic16"', all), document.fonts.load('700 64px "M PLUS 1 Code"', all), ...[...document.images].map((im) => im.decode().catch(() => {}))]);
  await document.fonts.ready;
  return true;
};
window.render = (t) => {
  const f = Math.round(t * 60);
  // the beat: a small bounce right after each beat
  const ph = (((t - D.grid0) % D.beat) + D.beat) % D.beat / D.beat;
  const pulse = Math.exp(-ph * 7) * 0.05;
  D.titles.forEach((it, i) => {
    const e = els[i];
    if (t < it.from || t >= it.to) { e.style.display = 'none'; return; }
    e.style.display = 'block';
    const u = t - it.from;
    const r = it.to - t;
    // slammed in: from twice the size down to its own (a little past it and back) in a sixth of a second
    const enter = Math.min(1, u / (it.kind === 'punch' ? 0.12 : it.kind === 'cap' || it.kind === 'sub' ? 0.15 : 0.17));
    const from = it.kind === 'logo' ? 1.6 : it.kind === 'small' ? 1.5 : it.kind === 'cap' || it.kind === 'sub' ? 1.45 : 2.1;
    let s = from - (from - 1) * backOut(enter);
    let x = 0;
    let y = 0;
    // (the logo is there from its first frame: the trailer's first frame is its thumbnail)
    let op = it.kind === 'logo' ? 1 : Math.min(1, u / 0.06);
    let rot = it.kind === 'punch' ? (i % 2 ? -3 : 3) : 0;
    const shaking = u < 0.14 || r < 0.1 || (u % 1.6 < 0.05 && it.kind !== 'logo' && it.kind !== 'cap' && it.kind !== 'sub');
    const jScale = it.kind === 'cap' || it.kind === 'sub' ? 0.45 : 1;
    if (shaking) { x = (rnd(f, i) - 0.5) * 26 * jScale; y = (rnd(f, i + 7) - 0.5) * 10 * jScale; }
    if (r < 0.1) { op = Math.max(0, r / 0.1); s *= 1 + (0.1 - r) * 0.8; }
    if (it.kind !== 'logo') s *= 1 + pulse * (it.kind === 'cap' || it.kind === 'sub' ? 0.55 : 1);
    let top = 470;
    if (it.kind === 'logo') top = it.end ? 400 : 470;
    if (it.kind === 'small') top = it.row ? 880 : 770;
    if (it.kind === 'tag') top = 760;
    if (it.kind === 'sub') top = 740;
    if (it.kind === 'cap') top = 925;
    if (it.y) top = it.y;
    e.style.top = top + 'px';
    e.style.opacity = op;
    e.style.transform = 'translate(-50%, -50%) translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) rotate(' + rot + 'deg) scale(' + s.toFixed(4) + ')';
    // the red / cyan split: wide while it comes and goes, thin after (thinner on the small words)
    const sp = (shaking ? 9 : 4) * (it.kind === 'small' || it.kind === 'tag' || it.kind === 'sub' ? 0.4 : it.kind === 'cap' ? 0.55 : 1);
    e.querySelectorAll('.line').forEach((n, k) => {
      n.style.textShadow = sp + 'px 0 0 rgba(255,57,72,0.9), ' + (-sp) + 'px 0 0 rgba(0,229,255,0.9), 0 7px 0 #101015, 0 0 28px rgba(0,229,255,0.45)';
      // a later line: hidden until it comes, then it pops in on its own
      const lf = it.lineFrom ? (it.lineFrom[k] || 0) : k * 0.2;
      if (u < lf) { n.style.visibility = 'hidden'; return; }
      n.style.visibility = 'visible';
      const lu = u - lf;
      n.style.transform = lf > 0 && lu < 0.16 ? 'scale(' + (1.35 - 0.35 * backOut(lu / 0.16)).toFixed(4) + ')' : 'none';
    });
    const img = e.querySelector('img');
    if (img) img.style.filter = shaking ? 'drop-shadow(' + sp + 'px 0 0 rgba(255,57,72,0.8)) drop-shadow(' + (-sp) + 'px 0 0 rgba(0,229,255,0.8))' : 'drop-shadow(0 0 30px rgba(0,229,255,0.35))';
  });
  // the end card: the app behind the logo is dimmed
  document.getElementById('dim').style.opacity = t >= D.endAt ? Math.min(0.6, ((t - D.endAt) / 0.15) * 0.6).toFixed(3) : '0';
  // a drop: one short white flash
  let fl = 0;
  for (const d of D.drops) { const k = (t - d.t) / d.len; if (k >= 0 && k < 1) fl = Math.max(fl, d.peak * (1 - k) * (1 - k)); }
  if (f === 0) fl = 0; // the first frame (the thumbnail) has no flash
  document.getElementById('flash').style.opacity = fl.toFixed(3);
  return true;
};
</script></body></html>`;
}
