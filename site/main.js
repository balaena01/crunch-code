// Crunch Code site, v3: the page starts in black and white. A combo in the ARENA, or reading on, adds the colours.
import { JA, EN } from '/copy.js';
import { ICONS } from '/icons.js';
import { TILES, SKINS } from '/sprites.js';

// ── the trailer's YouTube video ids: set both IDs here (docs/website.md) ──
// en / ja: the id for each language of the page (the part after "v=" in a YouTube URL). One alone is used for both.
// Both empty: the trailer section and its button stay hidden. To try the section: ?trailer=<id>
const TRAILER = { en: 'B6iIaIlOc2I', ja: 'rmmU75nCOUE' };

// ── GitHub Sponsors: set the profile URL here (docs/website.md) ──
// Put the page's URL here once GitHub has approved it (https://github.com/sponsors/<name>).
// Empty: the SUPPORT section and the footer's "Support" link stay hidden. To try them: ?sponsor=1
const SPONSOR_URL = 'https://github.com/sponsors/balaena01';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const root = document.documentElement;
const params = new URLSearchParams(location.search);
const motion = matchMedia('(prefers-reduced-motion: reduce)');
let reduce = motion.matches;
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: no memory, still works */ } },
};
const put = (el, v) => { if (el && el.textContent !== String(v)) el.textContent = v; };
// restart a CSS animation that a class starts
const replay = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };

// ── pixel icons ───────────────────────────────────────────────────────
function iconSVG(name) {
  let rects = '';
  (ICONS[name] || []).forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch !== '#' && ch !== '+') continue;
      let w = 1;
      while (row[x + w] === ch) w++;
      rects += `<rect x="${x}" y="${y}" width="${w}" height="1"${ch === '+' ? ' opacity=".45"' : ''}/>`;
      x += w - 1;
    }
  });
  return `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">${rects}</svg>`;
}
const icon = (name) => {
  const i = document.createElement('i');
  i.className = 'px';
  i.innerHTML = iconSVG(name);
  return i;
};
$$('.px[data-icon]').forEach((el) => { el.innerHTML = iconSVG(el.dataset.icon); });

// ── words ─────────────────────────────────────────────────────────────
// game words stay English in the Japanese page too, as in the app's COMBO box
const STAGES = ['MONO', '4 COLORS', '16 COLORS', '256 COLORS', 'FULL COLOR', 'RAINBOW', 'RAINBOW MAX'];
const attrOf = (el) => {
  const i = el.dataset.i18nAttr.indexOf(':');
  return [el.dataset.i18nAttr.slice(0, i), el.dataset.i18nAttr.slice(i + 1)];
};
$$('[data-i18n]').forEach((el) => { EN[el.dataset.i18n] ??= el.textContent; });
$$('[data-i18n-attr]').forEach((el) => {
  const [attr, key] = attrOf(el);
  EN[key] ??= el.getAttribute(attr);
});
const onLang = [];
const wanted = params.get('lang') || store.get('lang');
let lang = ['ja', 'en'].includes(wanted) ? wanted : (navigator.language || '').toLowerCase().startsWith('ja') ? 'ja' : 'en';
const tr = (key) => (lang === 'ja' && JA[key]) || EN[key] || key;
const say = (el, key) => { el.dataset.i18n = key; put(el, tr(key)); };

function applyLang() {
  root.lang = lang;
  $$('[data-i18n]').forEach((el) => put(el, tr(el.dataset.i18n)));
  $$('[data-i18n-attr]').forEach((el) => {
    const [attr, key] = attrOf(el);
    el.setAttribute(attr, tr(key));
  });
  // app screens taken in both languages
  $$('[data-shot]').forEach((img) => {
    const src = `/assets/img/v3/${img.dataset.shot}-${lang}.webp`;
    if (img.getAttribute('src') !== src) img.src = src;
  });
  const ja = lang === 'ja';
  $('#lang').innerHTML = ja ? '<b>JA</b> / EN' : 'JA / <b>EN</b>';
  $('#lang').setAttribute('aria-label', ja ? 'Switch to English' : '日本語に切り替える');
  document.title = root.dataset.page === 'changelog' ? `${tr('cl.h')} — Crunch Code`
    : root.dataset.page === '404' ? '404 — Crunch Code'
      : ja ? `Crunch Code — ${tr('hero.tag1')}${tr('hero.tag2')}` : 'Crunch Code — Turn AI coding into play';
  onLang.forEach((fn) => fn());
}
$('#lang').addEventListener('click', () => {
  lang = lang === 'ja' ? 'en' : 'ja';
  store.set('lang', lang);
  // keep the same section (or date) in place when the line lengths change
  const mark = innerHeight / 3;
  const current = $$('main > section, .cl-day, .foot').find((el) => {
    const r = el.getBoundingClientRect();
    return r.top <= mark && r.bottom > mark;
  });
  const before = current?.getBoundingClientRect().top;
  applyLang();
  if (!current || !scrollY) return;
  const after = current.isConnected ? current : $$('.cl-day').find((el) => el.dataset.date === current.dataset.date);
  if (after) scrollBy({ top: after.getBoundingClientRect().top - before, behavior: 'instant' });
});

// ── header ────────────────────────────────────────────────────────────
{
  const bar = $('.bar');
  const menu = $('#menu');
  const setMenu = (open) => {
    bar.classList.toggle('open', open);
    menu.setAttribute('aria-expanded', String(open));
  };
  menu.addEventListener('click', () => {
    const open = !bar.classList.contains('open');
    setMenu(open);
    if (open) $('#nav a').focus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !bar.classList.contains('open')) return;
    setMenu(false);
    menu.focus();
  });
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) setMenu(false); });
  bar.addEventListener('focusout', (e) => { if (e.relatedTarget && !bar.contains(e.relatedTarget)) setMenu(false); });
  matchMedia('(max-width: 1320px)').addEventListener('change', () => setMenu(false));
}

// ── sound (synthesised, off until switched on) ────────────────────────
let ac = null;
let master = null;
let soundOn = store.get('sound') === 'on';
function audio() {
  if (!ac) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ac = new AC();
    master = ac.createGain();
    master.gain.value = 0.5;
    master.connect(ac.destination);
  }
  if (ac.state === 'suspended') ac.resume();
  return ac;
}
function tone({ f = 440, f2 = null, type = 'square', dur = 0.06, vol = 0.05, t = 0 }) {
  const a = audio();
  if (!a) return;
  const t0 = a.currentTime + t;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t0);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(master);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}
let noiseBuf = null;
function noise({ dur = 0.03, vol = 0.06, f = 2400, q = 2, t = 0, sweep = null }) {
  const a = audio();
  if (!a) return;
  if (!noiseBuf) {
    noiseBuf = a.createBuffer(1, a.sampleRate * 0.5, a.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t0 = a.currentTime + t;
  const s = a.createBufferSource();
  s.buffer = noiseBuf;
  const bp = a.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(f, t0);
  if (sweep) bp.frequency.exponentialRampToValueAtTime(sweep, t0 + dur);
  bp.Q.value = q;
  const g = a.createGain();
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  s.connect(bp).connect(g).connect(master);
  s.start(t0);
  s.stop(t0 + dur + 0.02);
}
const SFX = {
  key(c) {
    noise({ dur: 0.028, vol: 0.09, f: 1600 + Math.random() * 900, q: 1.4 });
    tone({ f: 260 + Math.min(c, 80) * 9, f2: 200 + Math.min(c, 80) * 7, dur: 0.04, vol: 0.022 });
  },
  // money must jangle: a burst of bright pings, slightly detuned, overlapping
  coins(n = 6) {
    for (let i = 0; i < n; i++) {
      const f = 1900 + Math.random() * 1100;
      const t = i * 0.042 + Math.random() * 0.02;
      tone({ f, f2: f * 1.18, type: 'triangle', dur: 0.09, vol: 0.03, t });
      tone({ f: f * 2.71, type: 'sine', dur: 0.06, vol: 0.012, t });
    }
  },
  colorUp(t) {
    const base = 392 * Math.pow(2, t / 12);
    [0, 4, 7, 12, 16].forEach((s, i) => tone({ f: base * Math.pow(2, s / 12), dur: 0.16, vol: 0.035, t: i * 0.055 }));
    noise({ dur: 0.5, vol: 0.05, f: 600, sweep: 6000, q: 0.8 });
    SFX.coins(8);
  },
  boss() {
    tone({ f: 82, f2: 61, type: 'sawtooth', dur: 0.5, vol: 0.05 });
    noise({ dur: 0.35, vol: 0.04, f: 300, q: 1 });
  },
  parry() {
    noise({ dur: 0.12, vol: 0.14, f: 3200, q: 0.9 });
    tone({ f: 1400, f2: 300, dur: 0.14, vol: 0.05 });
    SFX.coins(5);
  },
  dodge() { noise({ dur: 0.28, vol: 0.07, f: 400, sweep: 3200, q: 1.2 }); },
  stamp() {
    tone({ f: 120, f2: 60, dur: 0.12, vol: 0.06 });
    noise({ dur: 0.08, vol: 0.1, f: 900, q: 1 });
  },
  chime() { [880, 1320].forEach((f, i) => tone({ f, type: 'triangle', dur: 0.12, vol: 0.04, t: i * 0.07 })); },
  // a TAP RUSH hit, as in the app: a click, a body (wood / metal / glass, never the same twice in a row), a low
  // thump, a note that climbs with the rush, then coins
  tap(n, s, crit, voice) {
    const W = 0.55 + s * 0.12 + (crit ? 0.4 : 0);
    const jit = (a) => 1 + (Math.random() - 0.5) * 2 * a;
    noise({ dur: 0.012, vol: 0.16 * W, f: 3600 + Math.random() * 1500, q: 0.7 });
    if (voice === 0) noise({ dur: 0.06 + 0.04 * W, vol: 0.22 * W, f: 900 + 200 * s, q: 1.4 });
    else if (voice === 1) [1, 2.76].forEach((m, i) => tone({ f: 420 * m * jit(0.02), type: 'sine', dur: 0.12 + 0.05 * W, vol: (0.05 - i * 0.02) * W }));
    else tone({ f: 1760 * jit(0.03), f2: 1320, type: 'sine', dur: 0.12, vol: 0.05 * W });
    tone({ f: 150, f2: 55, type: 'sine', dur: 0.09 + 0.03 * s, vol: 0.2 * W });
    if (s >= 2 || crit) tone({ f: 70, f2: 34, type: 'sine', dur: 0.22 + 0.05 * s, vol: 0.12 + 0.04 * s + (crit ? 0.1 : 0) });
    const step = (n - 1) % 15;
    const semi = 12 * Math.floor((7 + step) / 5) + [0, 2, 4, 7, 9][(7 + step) % 5] + 12;
    tone({ f: 261.63 * Math.pow(2, semi / 12), type: 'triangle', dur: 0.16, vol: 0.04, t: 0.005 });
    for (let i = 0; i < 1 + s + (crit ? 4 : 0); i++) {
      const f = 2100 + Math.random() * 1400 + step * 60;
      tone({ f, f2: f * 1.18, type: 'triangle', dur: 0.09, vol: 0.028, t: 0.008 + i * 0.022 + Math.random() * 0.01 });
    }
  },
};
const sfx = (name, ...args) => { if (soundOn) SFX[name](...args); };
const soundBtn = $('#sound');
if (soundBtn) {
  const show = () => {
    soundBtn.setAttribute('aria-pressed', String(soundOn));
    say($('span', soundBtn), soundOn ? 'sound.on' : 'sound.off');
    soundBtn.title = $('span', soundBtn).textContent;
  };
  onLang.push(show);
  soundBtn.addEventListener('click', () => {
    soundOn = !soundOn;
    store.set('sound', soundOn ? 'on' : 'off');
    show();
    if (master) master.gain.value = soundOn ? 0.5 : 0;
    sfx('chime');
  });
}

// ── colour stages ─────────────────────────────────────────────────────
const TH = [0, 8, 20, 36, 56, 80, 110];
const tierOf = (c) => TH.reduce((t, v, i) => (c >= v ? i : t), 0);
let combo = 0;
let tier = 0;
let lastHit = 0;
let pal = {};
function readPalette() {
  const cs = getComputedStyle(root);
  for (const n of ['ink', 'hot', 'sun', 'sky', 'leaf', 'pink', 'vio', 'org', 'go', 'stop']) pal[n] = cs.getPropertyValue(`--${n}`).trim() || '#0b0b0e';
}
// the changelog and the 404 page start with the colour already earned on the top page
if (root.hasAttribute('data-keep-tier')) {
  tier = Math.min(6, Math.max(0, parseInt(store.get('tier'), 10) || 0));
  root.dataset.tier = String(tier);
}
readPalette();

const hud = $('#hud');
const tip = $('#color-tip');
function showStage() {
  put($('#stagename'), STAGES[tier]);
  put($('#hud-stage'), STAGES[tier]);
  $$('#ladder li').forEach((li, i) => li.classList.toggle('on', i <= tier));
  $$('.wells i').forEach((w, i) => w.classList.toggle('on', i <= tier));
  if (tip) {
    say(tip, tier >= 6 ? 'play.max' : combo > 0 ? 'play.next' : 'play.start');
    put(tip, tr(tip.dataset.i18n).replace('{n}', Math.max(1, Math.ceil(TH[Math.min(6, tier + 1)] - combo))));
  }
}
onLang.push(showStage);

let talkTimer = 0;
function talk() {
  if (!hud) return;
  hud.classList.add('talk');
  clearTimeout(talkTimer);
  talkTimer = setTimeout(() => hud.classList.remove('talk'), 2400);
}

const cutin = $('#cutin');
let lastCut = -Infinity;
function showCut(img, text) {
  const now = performance.now();
  if (reduce || !cutin || now - lastCut < 1500) return;
  lastCut = now;
  $('.ci-face', cutin).src = `/assets/img/cutin-${img}.png`;
  $('.ci-text', cutin).textContent = text;
  replay(cutin, 'show');
  setTimeout(() => { if (performance.now() - lastCut > 1300) cutin.classList.remove('show'); }, 1360);
}
// The new colours spread over the page from the tap (View Transitions). Without that API they switch at once.
function paint(celebrate, at) {
  const apply = () => {
    root.dataset.tier = String(tier);
    readPalette();
    showStage();
  };
  if (!celebrate || reduce || !document.startViewTransition || document.hidden) return apply();
  const x = at?.x ?? innerWidth / 2;
  const y = at?.y ?? innerHeight / 2;
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const vt = document.startViewTransition(apply);
  vt.ready.then(() => {
    root.animate(
      { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 480, easing: 'cubic-bezier(.3, .1, .2, 1)', pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => { /* a newer transition took over; the colours are already applied */ });
}
// the colour only goes up: once earned, it stays
function raise(t, celebrate = true, at = null) {
  if (t <= tier) return;
  tier = Math.min(6, t);
  store.set('tier', String(tier));
  talk();
  paint(celebrate, at);
  if (!celebrate) {
    if (hud && !reduce) replay(hud, 'up');
    return;
  }
  sfx('colorUp', tier);
  showCut(tier === 6 ? 'win' : tier >= 4 ? 'peak' : 'go', `${STAGES[tier]}!`);
  setFace('win', 1300);
  setTimeout(() => confetti(30 + tier * 8), 140); // after the new palette is on the page
}

// ── particles: paper bits and coins ───────────────────────────────────
const fx = $('#fx');
const g = fx?.getContext('2d');
let parts = [];
let scheduled = false;
// the frame loop runs only while something on the screen moves
function wake() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(frame);
}
function sizeFx() {
  if (!fx) return;
  const d = Math.min(2, window.devicePixelRatio || 1);
  fx.width = innerWidth * d;
  fx.height = innerHeight * d;
  g.setTransform(d, 0, 0, d, 0, 0);
}
sizeFx();
addEventListener('resize', sizeFx);
const bright = () => [pal.sun, pal.sky, pal.leaf, pal.pink, pal.org];
function spawn(x, y, n, { colors = bright(), speed = 260, size = 7, life = 0.8 } = {}) {
  if (reduce || !g) return;
  for (let i = 0; i < n && parts.length < 320; i++) {
    const a = Math.random() * Math.PI * 2;
    const v = speed * (0.35 + Math.random() * 0.65);
    parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * 0.6, life, max: life, size: size * (0.7 + Math.random() * 0.7), c: colors[i % colors.length], spin: Math.random() * 6, grav: 900 });
  }
  wake();
}
function confetti(n) {
  if (reduce || !g) return;
  const colors = bright();
  for (let i = 0; i < n && parts.length < 320; i++) {
    parts.push({ x: Math.random() * innerWidth, y: -20 - Math.random() * 240, vx: (Math.random() - 0.5) * 90, vy: 160 + Math.random() * 200, life: 2.6, max: 2.6, size: 9 + Math.random() * 7, c: colors[i % colors.length], spin: Math.random() * 6, grav: 260 });
  }
  wake();
}
let dirty = false;
function drawParts(dt) {
  if (!g || (!parts.length && !dirty)) return;
  g.clearRect(0, 0, innerWidth, innerHeight);
  parts = parts.filter((p) => (p.life -= dt) > 0 && p.y < innerHeight + 40);
  dirty = parts.length > 0;
  g.strokeStyle = '#0b0b0e';
  g.lineWidth = 2;
  for (const p of parts) {
    p.vy += p.grav * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.spin += dt * 8;
    g.globalAlpha = Math.min(1, (p.life / p.max) * 2);
    g.fillStyle = p.c;
    // a slanted paper bit that turns
    const w = p.size * (0.25 + Math.abs(Math.cos(p.spin)) * 0.9);
    const h = p.size;
    g.beginPath();
    g.moveTo(p.x - w / 2 + h * 0.3, p.y - h / 2);
    g.lineTo(p.x + w / 2 + h * 0.3, p.y - h / 2);
    g.lineTo(p.x + w / 2 - h * 0.3, p.y + h / 2);
    g.lineTo(p.x - w / 2 - h * 0.3, p.y + h / 2);
    g.closePath();
    g.fill();
    g.stroke();
  }
  g.globalAlpha = 1;
}

// ── Yaseki Kujira: the small runner in the stage counter (the app's sprite sheet) ──
const kcv = $('#kujira');
const kg = kcv?.getContext('2d');
const sheet = new Image();
sheet.addEventListener('load', wake);
if (kcv) sheet.src = '/assets/img/arena.png';
const ROWS = { idle: [0, 4, 6], run: [1, 6, 12], win: [7, 4, 8] };
let runUntil = 0;
let lastSprite = -1;
function drawKujira(now) {
  if (!kg || !sheet.naturalWidth) return;
  const [row, frames, fps] = ROWS[reduce ? 'idle' : now < runUntil ? 'run' : 'idle'];
  const f = reduce ? 0 : Math.floor((now / 1000) * fps) % frames;
  if (lastSprite === row * 10 + f) return;
  lastSprite = row * 10 + f;
  kg.clearRect(0, 0, 88, 88);
  kg.drawImage(sheet, f * 88, row * 88, 88, 88, 0, 0, 88, 88);
}
if (kcv) addEventListener('scroll', () => { runUntil = performance.now() + 260; wake(); }, { passive: true });

// ── the ARENA ─────────────────────────────────────────────────────────
const hero = $('.hero');
const stage = $('#stage');
const pops = $('#pops');
const faces = $('#faces');
const box = $('#typebox');
let faceTimer = 0;
function setFace(name, ms) {
  if (!faces) return;
  // a colour-up pose is not cut short by the next tap
  if (faces.dataset.face === 'win' && name === 'peak') return;
  faces.dataset.face = name;
  clearTimeout(faceTimer);
  faceTimer = setTimeout(() => { faces.dataset.face = 'go'; }, ms);
}
function pop(host, text, cls = '', x = 50, y = 50, unit = '%') {
  if (reduce || !host) return null;
  const p = document.createElement('span');
  p.className = `pop ${cls}`;
  p.textContent = text;
  p.style.left = x + unit;
  p.style.top = y + unit;
  host.append(p);
  setTimeout(() => p.remove(), 950);
  return p;
}
const mult = () => 1 + combo / 25;
function hit(n, at) {
  combo += n;
  lastHit = performance.now();
  runUntil = lastHit + 420;
  $('#play')?.classList.add('played');
  talk();
  raise(tierOf(combo), true, at);
  wake();
}
let shown = '';
function showCombo() {
  const c = Math.round(combo);
  if (shown === `${c}|${tier}|${lang}`) return;
  shown = `${c}|${tier}|${lang}`;
  put($('#combo'), c);
  put($('#mult'), mult().toFixed(2));
  put($('#hud-combo'), c ? `${c} COMBO` : '');
  showStage();
}
function jolt(dx, dy, ms) {
  if (!reduce) faces.animate([{ transform: `translate(${dx}px, ${dy}px) scale(1.03)` }, { transform: 'none' }], { duration: ms, easing: 'cubic-bezier(.2, .9, .3, 1)' });
}

if (box) {
  let turn = 0;
  box.addEventListener('beforeinput', (e) => {
    if (!e.inputType?.startsWith('insert')) return;
    const r = stage.getBoundingClientRect();
    const spot = { x: r.left + r.width / 2, y: Math.max(80, r.top + r.height / 2) };
    if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
      e.preventDefault();
      box.value = '';
      pop(pops, 'CRUNCH!', 'big k5', 52, 40);
      sfx('stamp');
      setFace('peak', 600);
      hit(1, spot);
      return;
    }
    // the typed letter is stamped on the panel
    const letter = [...(e.data || '')].pop();
    turn++;
    if (letter?.trim()) {
      const p = pop(pops, letter, `key k${turn % 6}`, 22 + Math.random() * 62, 18 + Math.random() * 52);
      p?.style.setProperty('--r', `${Math.round(Math.random() * 30 - 15)}deg`);
    }
    sfx('key', combo);
    setFace('peak', 340);
    jolt(0, 7, 130);
    hit(1, spot);
    const c = Math.round(combo);
    if (c % 10 === 0) {
      pop(pops, `${c} COMBO!`, 'big k0', 52, 34);
      sfx('coins', 4);
    }
  });
  // a letter typed while the ARENA is on the screen goes to the input box
  addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
    if (e.target.closest?.('input, textarea, button, a, select, summary, [contenteditable]')) return;
    if (stage.getBoundingClientRect().bottom > 100) box.focus({ preventScroll: true });
  });
}

// ── TAP RUSH: taps less than 1 s apart count up; each step multiplies what a tap is worth, as in the app ──
const RUSH = [
  { at: 0, mult: 1, name: '' }, { at: 8, mult: 1.5, name: 'RUSH' }, { at: 20, mult: 2, name: 'BARRAGE' },
  { at: 40, mult: 3, name: 'FEVER' }, { at: 70, mult: 4, name: 'OVERDRIVE' }, { at: 110, mult: 6, name: 'GOD HAND' },
];
const rushStep = (n) => RUSH.reduce((s, r, i) => (n >= r.at ? i : s), 0);
const rushEl = $('#rush');
const rush = { n: 0, at: 0, step: 0, voice: -1, hide: 0 };
function showRush() {
  const ja = lang === 'ja';
  const st = RUSH[rush.step];
  const next = RUSH[rush.step + 1];
  rushEl.hidden = false;
  put($('.rush-n', rushEl), ja ? `${rush.n} 連打` : `${rush.n} ${rush.n === 1 ? 'HIT' : 'HITS'}`);
  put($('.rush-m', rushEl), `×${st.mult}${st.name ? ` ${st.name}` : ''}`);
  put($('.rush-next', rushEl), !next ? 'MAX' : ja ? `${next.name} まで ${next.at - rush.n}` : `${next.at - rush.n} to ${next.name}`);
  const bar = $('.rush-bar i', rushEl);
  bar.style.animation = 'none';
  void bar.offsetWidth;
  bar.style.animation = '';
  clearTimeout(rush.hide);
  rush.hide = setTimeout(() => { rushEl.hidden = true; rush.step = 0; }, 1000);
}
function strike(ev) {
  if (ev.button > 0) return;
  const now = performance.now();
  rush.n = now - rush.at <= 1000 ? rush.n + 1 : 1;
  rush.at = now;
  const s = rushStep(rush.n);
  const up = s > rush.step;
  rush.step = s;
  const crit = Math.random() < 0.05;
  const gain = Math.max(1, Math.round(2 * RUSH[s].mult * (crit ? 5 : 1)));
  const r = stage.getBoundingClientRect();
  const x = ev.clientX - r.left;
  const y = ev.clientY - r.top;
  if (!reduce) {
    const b = document.createElement('i');
    b.className = 'burst';
    b.style.left = `${x}px`;
    b.style.top = `${y}px`;
    pops.append(b);
    setTimeout(() => b.remove(), 300);
    const p = pop(pops, crit ? `CRIT +${gain}` : `+${gain}`, crit ? 'crit k5' : `k${rush.n % 5}`, Math.min(Math.max(x, 60), r.width - 60), Math.max(40, y - 24), 'px');
    if (!crit) p.style.fontSize = `${(26 + s * 6) / 16}rem`;
    spawn(ev.clientX, ev.clientY, 5 + s * 3 + (crit ? 10 : 0), { speed: 240 + s * 50 });
    const k = crit ? 16 : 6 + s * 3;
    jolt(-((x / r.width) * 2 - 1) * k, -((y / r.height) * 2 - 1) * k, 120 + s * 25);
  }
  rush.voice = (rush.voice + 1 + Math.floor(Math.random() * 2)) % 3;
  sfx('tap', rush.n, s, crit, rush.voice);
  setFace('peak', 380);
  if (up) {
    pop(pops, `${RUSH[s].name}!`, 'big k0', 52, 36);
    sfx('coins', 4 + s * 2);
    if (s === 5) showCut('peak', 'GOD HAND!');
  }
  showRush();
  hit(1, { x: ev.clientX, y: ev.clientY });
}
if (stage) {
  // scrolling a phone cancels the pointer before release, so touches count on release
  const count = (e) => { if ((e.type === 'pointerup') === (e.pointerType === 'touch')) strike(e); };
  for (const type of ['pointerdown', 'pointerup']) {
    stage.addEventListener(type, count);
    // while the new colours spread (a view transition), the browser sends every press to <html>: pass it on
    addEventListener(type, (e) => {
      if (e.target !== root) return;
      const r = stage.getBoundingClientRect();
      if (e.clientX > r.left && e.clientX < r.right && e.clientY > Math.max(r.top, 64) && e.clientY < r.bottom) count(e);
    });
  }
  stage.addEventListener('click', (e) => {
    if (e.detail) return; // the keyboard only
    const r = stage.getBoundingClientRect();
    strike({ clientX: r.left + r.width / 2, clientY: r.top + r.height * 0.5 });
  });
  // iPhone: a quick second tap must not zoom
  let lastEnd = 0;
  stage.addEventListener('touchend', (e) => {
    if (!e.cancelable) { lastEnd = 0; return; }
    const now = performance.now();
    if (lastEnd && now - lastEnd < 350) e.preventDefault();
    lastEnd = now;
  }, { passive: false });
  new IntersectionObserver(([e]) => stage.classList.toggle('offscreen', !e.isIntersecting)).observe(stage);
}

// reading on raises the colour too, one stage per chapter
if (hero) {
  new IntersectionObserver(([e]) => { root.classList.toggle('past-hero', !e.isIntersecting); wake(); }, { rootMargin: '-40% 0px 0px' }).observe(hero);
  const floors = $$('[data-floor]');
  const progress = () => {
    if (tier >= 6) return;
    const line = innerHeight * 0.6;
    let floor = 0;
    for (const s of floors) {
      if (s.getBoundingClientRect().top > line) break;
      floor = +s.dataset.floor;
    }
    raise(floor, false);
  };
  addEventListener('scroll', progress, { passive: true });
  addEventListener('resize', progress);
  progress();
}

// run a demo only while it is on the screen
const watch = (el, fn) => new IntersectionObserver(([e]) => fn(e.isIntersecting), { threshold: 0.25 }).observe(el);
// arrow keys inside a radio group or a tab list
function arrows(group, choose) {
  group.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = $$('button', group);
    const next = all[(all.indexOf(document.activeElement) + step + all.length) % all.length];
    next.focus();
    choose(next);
  });
  group.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) choose(b);
  });
}

// ── the boss fight ────────────────────────────────────────────────────
const BOSSES = [
  { name: 'SHELL DRAGON', tool: 'run_command', cmd: '$ npm test', risk: 'medium', shape: 'dragon', wait: true,
    line: { en: 'Runs the tests named by the test script in package.json.', ja: 'package.json の test スクリプトでテストを実行する。' } },
  { name: 'CODE GOLEM', tool: 'write_file', cmd: 'src/login.ts  +42 −3', risk: 'medium', shape: 'golem',
    line: { en: 'Adds a check for empty input to the login form.', ja: 'ログインフォームに空欄チェックを追加する。' } },
  { name: 'RELIC WARDEN', tool: 'github/search_repositories', cmd: '{ "query": "crunch code" }', risk: 'medium', shape: 'warden',
    line: { en: 'Searches public repositories on GitHub.', ja: 'GitHub の公開リポジトリを検索する。' } },
  { name: 'SHELL DRAGON', tool: 'run_command', cmd: '$ rm -rf node_modules && npm ci', risk: 'high', shape: 'dragon', wait: true,
    line: { en: 'Deletes node_modules, then installs the versions in package-lock.json again.', ja: 'node_modules を削除して、package-lock.json のバージョンで入れ直す。' } },
];
const bcv = $('#bosscv');
const bg = bcv?.getContext('2d');
let bi = 0;
let enc = { state: 'wait', at: 0 };
let bossSeen = false;
let writing = false;
let writeTimer = 0;
function showLine() {
  if (!bcv) return;
  const el = $('#boss-line');
  el.classList.toggle('pending', writing);
  put(el, writing ? tr('boss.writing') : BOSSES[bi].line[lang]);
}
onLang.push(showLine);
const cache = new Map();
function tile(name, skin) {
  const key = name + skin;
  if (cache.has(key)) return cache.get(key);
  const [d, s, m, p, a, e] = SKINS[skin];
  const inks = { d, s, m, p, a, e, '#': '#070b19', x: '#1b112c', w: '#fffbe3', y: '#ffe26d', g: '#ffa136' };
  const rows = TILES[name];
  const image = document.createElement('canvas');
  image.width = rows[0].length;
  image.height = rows.length;
  const ctx = image.getContext('2d');
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!inks[row[x]]) continue;
      ctx.fillStyle = inks[row[x]];
      ctx.fillRect(x, y, 1, 1);
    }
  });
  cache.set(key, image);
  return image;
}
let bossW = 0;
let bossH = 0;
function sizeBoss() {
  if (!bcv) return;
  const d = Math.min(2, window.devicePixelRatio || 1);
  bossW = bcv.clientWidth;
  bossH = bcv.clientHeight;
  bcv.width = Math.max(1, bossW * d);
  bcv.height = Math.max(1, bossH * d);
  bg.setTransform(d, 0, 0, d, 0, 0);
  wake();
}
sizeBoss();
addEventListener('resize', sizeBoss);
function drawEnemy(b, t) {
  const skin = b.risk === 'high' ? 'elder' : b.shape;
  const step = Math.max(1, Math.floor(Math.min(bossW / 60, (bossH - 20) / 31)));
  const bounce = Math.round(Math.sin(t * (skin === 'elder' ? 5 : 3)) * 1.5);
  const flap = Math.round(Math.sin(t * 4) * 2);
  const layer = (name, x, y) => {
    const img = tile(name, skin);
    bg.drawImage(img, x * step, (y + bounce) * step, img.width * step, img.height * step);
  };
  bg.imageSmoothingEnabled = false;
  for (let i = 0; i < 2; i++) {
    if (b.shape === 'dragon') layer('wing', -25, -7 + flap);
    if (b.shape === 'golem') layer('armor', -22, -7 - flap);
    layer(b.shape, -TILES[b.shape][0].length, -Math.floor(TILES[b.shape].length / 2));
    bg.scale(-1, 1);
  }
  if (b.shape === 'warden') {
    for (let i = 0; i < 6; i++) {
      const angle = t * 1.3 + (i * Math.PI) / 3;
      const px = Math.round(Math.cos(angle) * 21) * step;
      const py = Math.round(Math.sin(angle) * 12) * step;
      bg.fillStyle = '#070b19';
      bg.fillRect(px - 3, py - 3, step + 6, step + 6);
      bg.fillStyle = i % 2 ? '#b093ff' : '#68fff3';
      bg.fillRect(px, py, step, step);
    }
  }
}
function drawBoss(now) {
  if (!bossW) return;
  const b = BOSSES[bi];
  const t = reduce ? 0 : now / 1000;
  const since = (now - enc.at) / 1000;
  const cx = Math.round(bossW / 2);
  const cy = Math.round(bossH * 0.47);
  bg.clearRect(0, 0, bossW, bossH);
  const body = (dx, dy, k) => {
    bg.save();
    bg.translate(cx + dx, cy + dy);
    bg.scale(k, k);
    drawEnemy(b, t);
    bg.restore();
  };
  if (reduce) {
    bg.globalAlpha = enc.state === 'wait' ? 1 : 0.2;
    body(0, 0, 1);
  } else if (enc.state === 'parry') {
    // cut along a slant: the halves slide apart
    const go = Math.max(0, since - 0.12);
    bg.globalAlpha = Math.max(0, 1 - go / 0.8);
    for (const side of [-1, 1]) {
      bg.save();
      bg.translate(side * go * 130, side * go * 60);
      bg.beginPath();
      bg.moveTo(cx + bossH * 0.45, -bossH);
      bg.lineTo(cx - bossH * 0.45, bossH * 2);
      bg.lineTo(cx + side * bossW, bossH * 2);
      bg.lineTo(cx + side * bossW, -bossH);
      bg.closePath();
      bg.clip();
      body(0, 0, 1);
      bg.restore();
    }
    const cut = Math.max(0, 1 - since / 0.34);
    bg.globalAlpha = 1;
    if (cut > 0) {
      const w = 26 * cut;
      bg.fillStyle = '#fff';
      bg.strokeStyle = '#0b0b0e';
      bg.lineWidth = 4;
      bg.beginPath();
      bg.moveTo(cx + bossH * 0.4, -20);
      bg.lineTo(cx + w, bossH / 2 + w * 0.3);
      bg.lineTo(cx - bossH * 0.4, bossH + 20);
      bg.lineTo(cx - w, bossH / 2 - w * 0.3);
      bg.closePath();
      bg.fill();
      bg.stroke();
    }
  } else if (enc.state === 'dodge') {
    // it lunges past
    const k = Math.min(1, since / 0.5);
    bg.globalAlpha = 1 - k;
    body(-k * bossW * 0.5, k * 30, 1 + k * 0.9);
  } else {
    body(0, 0, Math.min(1, 0.2 + since / 0.22));
  }
  bg.globalAlpha = 1;
}
if (bcv) {
  const buttons = $('.appr-b');
  const decision = $('#decision');
  const showBoss = () => {
    const b = BOSSES[bi];
    delete decision.dataset.i18n;
    put(decision, '');
    put($('#boss-name'), b.name);
    put($('#boss-title'), b.tool);
    put($('#boss-cmd'), b.cmd);
    put($('#boss-risk'), `RISK ${b.risk.toUpperCase()}`);
    $('#boss-risk').classList.toggle('high', b.risk === 'high');
    enc = { state: 'wait', at: performance.now() };
    buttons.removeAttribute('aria-busy');
    // a command gets its description a moment after the boss appears, as in the app
    clearTimeout(writeTimer);
    writing = !!b.wait;
    if (writing) writeTimer = setTimeout(() => { writing = false; showLine(); }, 1500);
    showLine();
    wake();
  };
  buttons.addEventListener('click', (e) => {
    const btn = e.target.closest('.ab');
    if (!btn || enc.state !== 'wait') return;
    const d = btn.dataset.d;
    buttons.setAttribute('aria-busy', 'true');
    say(decision, d === 'deny' ? 'boss.denied' : d === 'always' ? 'boss.trusted' : 'boss.allowed');
    clearTimeout(writeTimer);
    enc = { state: d === 'deny' ? 'dodge' : 'parry', at: performance.now() };
    const r = bcv.getBoundingClientRect();
    const at = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    if (d === 'deny') {
      pop($('#bosspops'), 'DODGE!', 'big k1', 50, 40);
      sfx('dodge');
    } else {
      pop($('#bosspops'), 'PARRY!', 'big k0', 50, 40);
      sfx('parry');
      spawn(at.x, at.y, 34, { speed: 420, size: 9 });
      if (!reduce) $('.boss-koma').animate([{ transform: 'translate(-9px, 5px)' }, { transform: 'translate(8px, -4px)' }, { transform: 'none' }], { duration: 190 });
    }
    hit(6, at);
    setTimeout(() => {
      bi = (bi + 1) % BOSSES.length;
      showBoss();
      if (bossSeen) sfx('boss');
    }, 1300);
  });
  buttons.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && e.shiftKey)) {
      e.preventDefault();
      $(e.key === 'Escape' ? '.dodge' : '[data-d="always"]', buttons).click();
    }
  });
  new IntersectionObserver(([e]) => { bossSeen = e.isIntersecting; if (bossSeen) wake(); }).observe(bcv);
  showBoss();
}

// ── the four permission modes ─────────────────────────────────────────
const modeEl = $('#mode');
if (modeEl) {
  // rows: edit a file, run a command, a risky command, your own prohibition
  const RULES = { read: ['no', 'no', 'no', 'no'], ask: ['boss', 'boss', 'boss', 'warn'], auto: ['go', 'go', 'boss', 'warn'], full: ['go', 'go', 'go', 'warn'] };
  const MARK = { no: 'cross', boss: 'skull', go: 'check', warn: 'lock' };
  let mode = 'ask';
  const show = () => {
    $$('button', modeEl).forEach((b) => {
      b.setAttribute('aria-checked', String(b.dataset.m === mode));
      b.tabIndex = b.dataset.m === mode ? 0 : -1;
    });
    $$('#matrix dd').forEach((dd, i) => {
      const r = RULES[mode][i];
      dd.dataset.r = r;
      const words = document.createElement('span');
      words.textContent = tr(`mode.${r}`);
      dd.replaceChildren(icon(MARK[r]), words);
    });
  };
  arrows(modeEl, (b) => { mode = b.dataset.m; show(); sfx('stamp'); });
  onLang.push(show);
}

// ── the PARTY lever ───────────────────────────────────────────────────
const lever = $('#lever');
let party = 'swarm';
const labPart = {};
if (lever) {
  const choose = (b, user = true) => {
    party = b.dataset.p;
    lever.dataset.at = party;
    for (const t of $$('button', lever)) {
      const on = t === b;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const pane = $(`#p-${t.dataset.p}`);
      pane.hidden = !on;
      if (on && user) replay(pane, 'in');
    }
    if (user) sfx('stamp');
    if (party === 'lab') labPart.start?.();
  };
  arrows(lever, choose);
  choose($(`[data-p="${party}"]`, lever), false);
}

// SWARM: ten operations on one board. The kernel refuses one of them (t2 waits for t1).
const swarm = $('#swarm');
if (swarm) {
  const FILES = { t1: 'read', t2: 'src/login.ts', t3: 'test/login.test.ts', t4: 'README.md' };
  const STEPS = [
    { who: 'A', post: true }, { who: 'A', t: 't1', to: 'doing' }, { who: 'B', t: 't4', to: 'doing' }, { who: 'C', t: 't2', no: true },
    { who: 'A', t: 't1', to: 'done' }, { who: 'C', t: 't2', to: 'doing' }, { who: 'B', t: 't4', to: 'done' }, { who: 'C', t: 't2', to: 'done' },
    { who: 'B', t: 't3', to: 'doing' }, { who: 'B', t: 't3', to: 'done' },
  ];
  const verdict = $('#verdict');
  let step = -1;
  let tasks = {};
  let timer = 0;
  const draw = (fresh = true) => {
    const s = STEPS[step];
    for (const lane of $$('[data-lane]', swarm)) {
      lane.replaceChildren(...Object.entries(tasks).filter(([, v]) => v.lane === lane.dataset.lane).map(([id, v]) => {
        const li = document.createElement('li');
        li.className = `card${fresh && s.t === id ? (s.no ? ' nope' : ' fresh') : ''}`;
        const name = document.createElement('span');
        name.textContent = `${id} ${tr(`swarm.${id}`)}`;
        const file = document.createElement('small');
        file.textContent = FILES[id];
        li.append(name, file);
        if (v.who) {
          const who = document.createElement('b');
          who.className = 'who';
          who.textContent = v.who;
          li.dataset.a = v.who;
          li.append(who);
        }
        return li;
      }));
    }
    $$('.crew span', swarm).forEach((c) => c.classList.toggle('act', c.dataset.a === s.who));
    put($('span', verdict), tr(`sw.${step}`));
    put($('em', verdict), tr(s.no ? 'sw.no' : 'sw.ok'));
    verdict.classList.toggle('no', !!s.no);
  };
  const next = () => {
    step = (step + 1) % STEPS.length;
    const s = STEPS[step];
    if (s.post) tasks = { t1: { lane: 'open' }, t2: { lane: 'open' }, t3: { lane: 'open' }, t4: { lane: 'open' } };
    else if (!s.no) tasks[s.t] = { lane: s.to, who: s.who };
  };
  const run = () => {
    next();
    draw();
    timer = setTimeout(run, step === STEPS.length - 1 ? 4200 : STEPS[step].no ? 2600 : 1500);
  };
  const last = () => { do next(); while (step < STEPS.length - 1); draw(false); };
  next();
  onLang.push(() => draw(false));
  watch(swarm, (seen) => {
    clearTimeout(timer);
    if (!seen) return;
    if (reduce) last();
    else timer = setTimeout(run, 900);
  });
}

// LAB: 5 generations of 4 candidates go through the 7 gates. Most stop on the way.
const labcv = $('#labcv');
let labSeen = false;
let drawLab = () => {};
if (labcv) {
  const lg = labcv.getContext('2d');
  // the gate that stops each candidate; 8 means it passes all seven
  const FATE = [[1, 3, 2, 4], [2, 8, 1, 4], [4, 1, 8, 2], [3, 8, 2, 8], [8, 4, 8, 1]];
  const GEN = 4.4;
  let t0 = 0;
  let W = 0;
  let H = 0;
  const size = () => {
    const d = Math.min(2, window.devicePixelRatio || 1);
    // drawn in units of 1/16 rem: the marks and numbers grow with the page on a wide window
    const k = parseFloat(getComputedStyle(root).fontSize) / 16;
    W = labcv.clientWidth / k;
    H = labcv.clientHeight / k;
    if (!W) return;
    labcv.width = W * k * d;
    labcv.height = H * k * d;
    lg.setTransform(d * k, 0, 0, d * k, 0, 0);
  };
  labPart.start = () => { size(); t0 = performance.now(); wake(); };
  addEventListener('resize', () => { size(); wake(); });
  new IntersectionObserver(([e]) => { labSeen = e.isIntersecting; if (labSeen) { if (!W) labPart.start(); wake(); } }).observe(labcv);
  drawLab = (now) => {
    if (!W) return;
    const total = GEN * FATE.length;
    let t = reduce ? total : (now - t0) / 1000;
    if (t > total + 4) { t0 = now; t = 0; }
    const gen = Math.min(FATE.length - 1, Math.floor(t / GEN));
    const left = 26;
    const gx = (i) => left + ((W - left - 60) * i) / 7.6;
    lg.clearRect(0, 0, W, H);
    let ok = 0;
    let no = 0;
    const live = [];
    FATE.forEach((row, gi) => row.forEach((fate, i) => {
      const p = (t - gi * GEN - i * 0.22) / 0.42;
      if (p < 0) return;
      const stopped = p >= fate;
      if (fate === 8 && p >= 7.4) ok++;
      if (fate < 8 && stopped) no++;
      if (gi === gen) live.push({ i, fate, p, stopped });
    }));
    // the gates
    for (let k = 1; k <= 7; k++) {
      const hot = live.some((c) => Math.abs(c.p - k) < 0.3);
      lg.fillStyle = hot ? '#fff' : '#55555e';
      lg.fillRect(gx(k) - 2, 14, 4, H - 44);
      lg.font = '400 14px "Dela Gothic One", sans-serif';
      lg.textAlign = 'center';
      lg.fillStyle = hot ? pal.sun : '#c9c9d0';
      lg.fillText(String(k), gx(k), H - 10);
    }
    const lane = (H - 58) / 4;
    const colors = [pal.org, pal.leaf, pal.vio, pal.pink];
    for (const c of live) {
      const y = 14 + lane * (c.i + 0.5);
      const at = c.stopped ? c.fate : Math.min(c.p, 7.6);
      const x = gx(at) - (c.stopped ? 14 : 0);
      lg.fillStyle = colors[c.i];
      lg.globalAlpha = 0.9;
      lg.fillRect(left - 10, y - 2, Math.max(0, x - left + 10), 4);
      lg.globalAlpha = 1;
      if (c.stopped) {
        // it breaks into four pieces and falls
        const fall = reduce ? 0.4 : Math.min(1, (c.p - c.fate) * 0.5);
        lg.fillStyle = '#8f8f99';
        for (let q = 0; q < 4; q++) lg.fillRect(x - 11 + (q % 2) * 12 - fall * (6 + q * 4), y - 11 + (q >> 1) * 12 + fall * (6 + q * 3), 9 - fall * 3, 9 - fall * 3);
        lg.strokeStyle = pal.stop;
        lg.lineWidth = 4;
        lg.beginPath();
        lg.moveTo(gx(c.fate) - 7, y - 7); lg.lineTo(gx(c.fate) + 7, y + 7);
        lg.moveTo(gx(c.fate) + 7, y - 7); lg.lineTo(gx(c.fate) - 7, y + 7);
        lg.stroke();
      } else {
        const done = c.p >= 7.4;
        const r = done ? 15 : 11;
        lg.fillStyle = done ? '#fff' : colors[c.i];
        lg.save();
        lg.translate(x, y);
        lg.rotate(done || reduce ? Math.PI / 4 : c.p * 1.6);
        lg.fillRect(-r, -r, r * 2, r * 2);
        lg.restore();
        if (done) {
          lg.strokeStyle = '#0b0b0e';
          lg.lineWidth = 5;
          lg.beginPath();
          lg.moveTo(x - 8, y); lg.lineTo(x - 2, y + 6); lg.lineTo(x + 8, y - 6);
          lg.stroke();
        }
      }
    }
    put($('#lab-gen'), `${gen + 1}/${FATE.length}`);
    put($('#lab-ok'), ok);
    put($('#lab-no'), no);
  };
}

// ── a pipeline workflow that stops at a gate ──────────────────────────
const pipe = $('#pipe');
if (pipe) {
  let timer = 0;
  const to = (n) => {
    clearTimeout(timer);
    pipe.dataset.step = String(n);
    if (n === 1) timer = setTimeout(() => to(2), 1900);
    if (n === 2) timer = setTimeout(() => to(3), 1700);
  };
  $('#gate').addEventListener('click', () => { sfx('stamp'); to(4); $('#again').focus({ preventScroll: true }); });
  $('#again').addEventListener('click', () => { to(0); timer = setTimeout(() => to(1), 60); });
  watch(pipe, (seen) => { if (seen && pipe.dataset.step === '0') to(reduce ? 3 : 1); });
}

// ── GameMaster's chat: a card answered there, as in the app ───────────
const gmc = $('#gmc');
if (gmc) {
  const st = $('#gmc-st');
  const log = $('#gm-log');
  const opener = $('[data-d="open"]', gmc);
  let timer = 0;
  const setState = (state, key) => {
    gmc.dataset.state = state;
    for (const b of $$('.ab', gmc)) b.setAttribute('aria-disabled', String(state === 'allow' || state === 'deny'));
    say(st, key);
  };
  const openLog = (on) => {
    log.hidden = !on;
    say(opener, on ? 'gm.close' : 'gm.open');
    opener.setAttribute('aria-expanded', String(on));
  };
  gmc.addEventListener('click', (e) => {
    const b = e.target.closest('.ab');
    if (!b || !['open', 'wait'].includes(gmc.dataset.state)) return;
    const d = b.dataset.d;
    if (d === 'open') {
      openLog(log.hidden);
      setState(log.hidden ? 'wait' : 'open', log.hidden ? 'gm.wait' : 'gm.opened');
      return;
    }
    openLog(false);
    setState(d, d === 'allow' ? 'gm.allowed' : 'gm.denied');
    const r = b.getBoundingClientRect();
    const at = { x: r.left + r.width / 2, y: r.top };
    if (d === 'allow') { sfx('parry'); spawn(at.x, at.y, 22, { speed: 320 }); } else sfx('dodge');
    hit(4, at);
    clearTimeout(timer);
    timer = setTimeout(() => setState('wait', 'gm.wait'), 3000);
  });
}

// ── Crunch Search follows the permission mode ─────────────────────────
const smode = $('#smode');
if (smode) {
  let mode = 'ask';
  const show = () => {
    $$('button', smode).forEach((b) => {
      b.setAttribute('aria-checked', String(b.dataset.m === mode));
      b.tabIndex = b.dataset.m === mode ? 0 : -1;
    });
    $$('#sout li').forEach((li, i) => put(li, tr(`search.${mode}${i + 1}`)));
  };
  arrows(smode, (b) => { mode = b.dataset.m; show(); sfx('stamp'); });
  onLang.push(show);
}

// links to #term open the kernel's rules
const proof = $('#term');
if (proof) {
  const open = () => { if (location.hash === '#term') proof.open = true; };
  open();
  addEventListener('hashchange', open);
}

// ── copy buttons: success is shown only when the browser confirms the write ──
function copier(btn, source, idle) {
  if (!btn) return;
  let timer = 0;
  btn.addEventListener('click', async () => {
    const status = $('#copy-status');
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(source.textContent);
      say(btn, 'get.copied');
      say(status, 'get.copyOk');
      sfx('coins', 4);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      say(status, 'get.copyFail');
    }
    timer = setTimeout(() => { say(btn, idle); delete status.dataset.i18n; put(status, ''); }, 2800);
  });
}
copier($('#copy'), $('#install'), 'get.copy');
copier($('#sha-copy'), $('#sha-v'), 'get.shacopy');

// ── the trailer (TRAILER at the top): a poster and a play button until it is pressed ──
// Nothing of YouTube (no iframe, no picture, no script) loads before the press; then the poster becomes a
// youtube-nocookie.com iframe that plays at once. No id: the section and its button stay hidden.
const trailerSec = $('#trailer');
if (trailerSec) {
  const idOk = (id) => /^[A-Za-z0-9_-]{6,20}$/.test(id || '');
  const tried = params.get('trailer');
  const trailerId = () => {
    if (idOk(tried)) return tried;
    const id = TRAILER[lang] || TRAILER.en || TRAILER.ja;
    return idOk(id) ? id : '';
  };
  const holder = $('#tv-frame');
  const poster = $('#tv-play');
  onLang.push(() => {
    const id = trailerId();
    trailerSec.hidden = !id;
    $('#cta-trailer').hidden = !id;
    // the language changed while one plays, and the other language has its own video: back to the poster
    if (trailerSec.dataset.playing && trailerSec.dataset.playing !== id) {
      delete trailerSec.dataset.playing;
      holder.replaceChildren(poster);
    }
  });
  poster.addEventListener('click', () => {
    const id = trailerId();
    if (!id) return;
    const f = document.createElement('iframe');
    f.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0&playsinline=1&hl=${lang}`;
    f.title = tr('trailer.title');
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true;
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    trailerSec.dataset.playing = id;
    holder.replaceChildren(f);
    f.focus();
  });
}

// ── GitHub Sponsors (SPONSOR_URL at the top): the SUPPORT section and the "Support" links ──
// A plain link to GitHub: nothing of GitHub (no button iframe, no picture, no script) loads on this page.
// No URL: they stay hidden. ?sponsor=1 shows them with the expected URL, to try the layout before approval.
{
  const urlOk = (u) => /^https:\/\/github\.com\/sponsors\/[A-Za-z0-9-]+\/?$/.test(u || '');
  const tried = !urlOk(SPONSOR_URL) && params.get('sponsor') === '1';
  const url = urlOk(SPONSOR_URL) ? SPONSOR_URL : tried ? 'https://github.com/sponsors/balaena01' : '';
  if (url) {
    const sec = $('#support');
    if (sec) {
      $('#sponsor-btn').href = url;
      sec.hidden = false;
    }
    $$('.foot-sup').forEach((s) => {
      // on the changelog page, keep the trial flag so the link lands on a visible section
      if (tried) $('a', s).href = '/?sponsor=1#support';
      s.hidden = false;
    });
  }
}

// ── the release feeds. Only the release number can affect a download destination ──
const repo = 'https://github.com/balaena01/crunch-code';
const tagOK = (s) => /^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(s);
async function readFeed(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Release data unavailable');
  return res.json();
}
const download = $('#download');
const cl = $('#changelog');
const latest = download || cl ? readFeed('/latest.json').catch(() => null) : null;
if (download) latest.then((info) => {
  const tag = `v${info?.version}`;
  if (!tagOK(tag)) return;
  $$('b[data-version]').forEach((el) => put(el, tag));
  const exe = info.desktop?.win32_x64;
  const path = `${repo}/releases/download/${tag}/CrunchCode_${info.version}_x64-setup.exe`;
  if (exe?.url !== path) return;
  download.href = path;
  say($('span', download), 'get.download');
  put($('#package'), `${tag} · .exe${Number.isFinite(exe.size) ? ` · ${(exe.size / 1000000).toFixed(1)} MB` : ''}`);
  if (/^[0-9a-f]{64}$/i.test(exe.sha256 || '')) {
    put($('#sha-v'), exe.sha256);
    $('#sha').hidden = false;
  }
});

if (cl) {
  const TYPES = { swarm: 'flow', kernel: 'shield', boss: 'skull', equip: 'chest', skill: 'card', raid: 'sword', gm: 'crown', game: 'trophy', phone: 'bell', ui: 'spark', fix: 'check', speed: 'bolt', start: 'star' };
  const search = $('#search');
  const status = $('#cl-status');
  const node = (tag, cls = '', value = '') => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    el.textContent = value;
    return el;
  };
  let days;
  let release;
  const renderLog = () => {
    const q = search.value.trim().toLowerCase();
    const match = (v) => String(v || '').toLowerCase().includes(q);
    const closed = $('.newest details:not([open])', cl);
    cl.replaceChildren();
    if (!days) {
      put(status, tr(days === null ? 'cl.error' : 'cl.loading'));
      return;
    }
    for (const d of days) {
      const newest = release && d.items.some((it) => it.release === `v${release.version}`);
      const tags = [...new Set([...d.items.map((it) => it.release), d.tag].filter(Boolean))];
      const byDay = match(d.date) || (tags.length === 1 && match(d.tag));
      const entries = d.items.filter((it) => byDay || match(it[lang]) || match(it.release));
      const notes = (newest ? release.notes?.[lang] || [] : []).filter((note) => byDay || match(note));
      if (!entries.length && !notes.length) continue;
      const day = node('section', newest ? 'cl-day newest' : 'cl-day');
      day.id = `day-${d.date}`;
      day.dataset.date = d.date;
      const h = node('h2');
      const time = node('time', '', d.date);
      time.dateTime = d.date;
      h.append(time);
      for (const tag of tags) if (byDay || tags.length === 1 || match(tag)) h.append(node('span', 'version', tag));
      day.append(h);
      const list = node('ul');
      for (const it of entries) {
        const li = node('li');
        const text = it[lang] || it.en;
        let words = node('span', '', text);
        if (tagOK(it.release)) {
          words = node('a', '', `${text} ↗`);
          words.href = `${repo}/releases/tag/${it.release}`;
        }
        li.append(icon(TYPES[it.type] || 'star'), words);
        list.append(li);
      }
      if (entries.length) day.append(list);
      if (notes.length) {
        const more = node('details');
        more.open = !closed || !!q;
        const ul = node('ul');
        for (const note of notes) {
          const li = node('li');
          li.append(icon('spark'), node('span', '', note));
          ul.append(li);
        }
        more.append(node('summary', '', tr('cl.notes')), ul);
        day.append(more);
      }
      cl.append(day);
    }
    const n = cl.childElementCount;
    put(status, !q ? '' : n ? tr(n === 1 ? 'cl.single' : 'cl.matches').replace('{n}', n) : tr('cl.empty'));
  };
  search.addEventListener('input', renderLog);
  onLang.push(renderLog);
  Promise.all([readFeed('/changelog.json'), latest])
    .then(([log, last]) => {
      if (!Array.isArray(log) || !log.length) throw new Error('Missing release log');
      days = log;
      release = last;
    })
    .catch(() => { days = null; })
    .finally(() => { renderLog(); cl.setAttribute('aria-busy', 'false'); });
}

// ── the loop ──────────────────────────────────────────────────────────
motion.addEventListener('change', (e) => {
  reduce = e.matches;
  if (reduce) parts = [];
  wake();
});
let prev = performance.now();
let peak = 0;
function frame(now) {
  scheduled = false;
  if (now - prev < 1000 / 40) return wake();
  const dt = Math.min(0.12, (now - prev) / 1000);
  prev = now;
  peak = Math.max(peak, combo);
  if (combo > 0 && now - lastHit > 2200) {
    combo = Math.max(0, combo - dt * 9);
    if (!combo) {
      if (peak >= 12) {
        setFace('oops', 1400);
        pop(pops, 'COMBO BREAK', 'big', 52, 40);
      }
      peak = 0;
    }
  }
  if (stage) showCombo();
  const past = root.classList.contains('past-hero');
  if (past) drawKujira(now);
  if (bossSeen) drawBoss(now);
  const lab = labSeen && party === 'lab';
  if (lab) drawLab(now);
  drawParts(dt);
  if (parts.length || dirty || combo > 0 || (!reduce && (past || bossSeen || lab))) wake();
}

for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => root.classList.add('smooth'), { once: true });
applyLang();
wake();
