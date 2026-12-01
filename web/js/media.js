// Pictures in the LOG. When the agent writes, reads or generates an image file, or names one in its reply
// (![alt](path) or `path.png`), a thumbnail appears under it; a click opens it large. Files come from the
// server's /api/sessions/<id>/file route, which only hands out image files inside the session's own
// folders (server/media.js). A picture a tool handed to the agent (a Read of an image file, an MCP tool's
// picture, Codex's view_image) comes as the server's saved copy (server/tool-images.js), so a file outside the
// work folder shows too. Pictures on the internet are never loaded: a reply could use one to leak data.
import { t } from './i18n.js';
import { ic } from './icons.js';

export const IMAGE_PATH = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;
const DATA_URL = /^data:image\/(png|jpe?g|gif|webp|bmp|avif);base64,[a-z0-9+/=\s]+$/i;

const looksLikeImage = (s) => typeof s === 'string' && s.length < 1024 && !/[\n\r\0]/.test(s) && IMAGE_PATH.test(s.trim()) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s.trim());

export const isExternal = (s) => /^(https?:)?\/\//i.test(String(s).trim());

// image files named in a tool call's arguments (path, file_path, files: [...], …)
export function imagesInArgs(args) {
  let obj = args;
  if (typeof args === 'string') {
    try {
      obj = JSON.parse(args);
    } catch {
      return looksLikeImage(args) ? [args.trim()] : [];
    }
  }
  const out = [];
  const SKIP = new Set(['command', 'cmd', 'script', 'query', 'pattern', 'content', 'text', 'old_string', 'new_string', 'patch', 'diff', 'prompt']);
  const walk = (v, depth) => {
    if (depth > 3 || out.length >= 8) return;
    if (typeof v === 'string') {
      if (looksLikeImage(v)) out.push(v.trim());
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!SKIP.has(k)) walk(x, depth + 1);
  };
  walk(obj, 0);
  return [...new Set(out)];
}

// images a Markdown reply points at: ![alt](src) and `some/file.png`
export function imagesInMarkdown(src) {
  const out = [];
  for (const m of String(src).matchAll(/!\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) out.push({ src: m[2], alt: m[1] });
  for (const m of String(src).matchAll(/`([^`\n]+)`/g)) if (looksLikeImage(m[1])) out.push({ src: m[1].trim(), alt: '' });
  const seen = new Set();
  return out.filter((x) => (seen.has(x.src) ? false : seen.add(x.src)));
}

const fileUrl = (sid, p, v) => `/api/sessions/${encodeURIComponent(sid)}/file?path=${encodeURIComponent(p)}${v ? `&v=${v}` : ''}`;

// one thumbnail. It stays hidden until the picture has loaded, and goes away if it cannot be loaded
// (a file that is gone, outside the folder, not an image), so a wrong guess never leaves a broken box.
export function thumb(sid, src, { alt = '', bust = false, announce = false } = {}) {
  const s = String(src || '').trim();
  let url = '';
  if (DATA_URL.test(s)) url = s.replace(/\s+/g, '');
  else if (!isExternal(s) && sid && IMAGE_PATH.test(s.split(/[?#]/)[0])) url = fileUrl(sid, s, bust ? Date.now() : 0);
  if (!url) return null;
  const a = document.createElement('button');
  a.type = 'button';
  a.className = 'log-img';
  a.hidden = true;
  const name = alt || s.split(/[\\/]/).pop();
  a.title = `${name} · ${t('main.media.open')}`;
  const img = document.createElement('img');
  img.alt = name;
  img.decoding = 'async';
  img.onload = () => {
    if (announce && a.hidden) window.dispatchEvent(new CustomEvent('crunch:log-image', { detail: { url, name } }));
    a.hidden = false;
    a.dataset.size = `${img.naturalWidth}×${img.naturalHeight}`;
    const cap = a.querySelector('.cap');
    if (cap) cap.textContent = `${name} · ${a.dataset.size}`;
  };
  img.onerror = () => a.remove();
  img.src = url;
  const cap = document.createElement('span');
  cap.className = 'cap';
  cap.textContent = name;
  a.append(img, cap);
  a.addEventListener('click', () => lightbox(url, name));
  return a;
}

// a row of thumbnails right after `after` (created once, then reused); srcs already shown are skipped
export function addThumbs(after, sid, items, opts = {}) {
  if (!after || !items.length) return null;
  let row = after.nextElementSibling && after.nextElementSibling.classList.contains('log-media') && after.nextElementSibling.forEl === after ? after.nextElementSibling : null;
  for (const it of items) {
    const src = typeof it === 'string' ? it : it.src;
    if (opts.seen) {
      if (opts.seen.has(src)) continue; // one picture once per reply (a tool wrote it, then the reply names it)
      opts.seen.add(src);
    }
    if (!row) {
      row = document.createElement('div');
      row.className = 'log-media';
      row.forEl = after;
      row.seen = new Set();
      after.after(row);
    }
    if (row.seen.has(src)) continue;
    row.seen.add(src);
    if (isExternal(src)) {
      const note = document.createElement('span');
      note.className = 'log-img-ext';
      note.innerHTML = `${ic('image')} `;
      note.append(t('main.media.external'));
      note.title = src;
      row.appendChild(note);
      continue;
    }
    const th = thumb(sid, src, { alt: typeof it === 'string' ? '' : it.alt, bust: opts.bust, announce: opts.announce });
    if (th) row.appendChild(th);
  }
  return row;
}

// the picture, large, over everything, with its own zoom (the page itself never needs to be zoomed):
//   touch: pinch, double-tap (2.5× there / back), drag when zoomed; a tap outside the picture or ✕ closes
//   mouse: click the picture (2.5× there / back), wheel, drag when zoomed; a click outside, ✕ or Esc closes
// Pixel art stays sharp: once one source pixel covers 2+ screen pixels it is drawn without smoothing.
const MAX_ZOOM = 8;
export function lightbox(url, name) {
  const box = document.createElement('div');
  box.className = 'lightbox';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', name);
  const stage = document.createElement('div');
  stage.className = 'lb-stage';
  const img = document.createElement('img');
  img.src = url;
  img.alt = name;
  img.draggable = false;
  stage.appendChild(img);
  const shut = document.createElement('button');
  shut.type = 'button';
  shut.className = 'lb-close chip';
  shut.textContent = '✕';
  shut.setAttribute('aria-label', t('main.media.closeBtn'));
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const cap = document.createElement('div');
  cap.className = 'lb-cap';
  const hint = t(touch ? 'main.media.zoomTouch' : 'main.media.zoomMouse');
  cap.textContent = `${name} · ${hint}`;
  img.onload = () => (cap.textContent = `${name} · ${img.naturalWidth}×${img.naturalHeight} · ${hint}`);
  box.append(stage, shut, cap);

  // the view: scale k around the picture's centre, then moved by (x, y)
  let k = 1;
  let x = 0;
  let y = 0;
  const clampView = () => {
    k = Math.min(MAX_ZOOM, Math.max(1, k));
    if (k === 1) x = y = 0;
    const w = img.clientWidth * k;
    const h = img.clientHeight * k;
    const mx = Math.max(0, (w - stage.clientWidth) / 2 + 40);
    const my = Math.max(0, (h - stage.clientHeight) / 2 + 40);
    x = Math.min(mx, Math.max(-mx, x));
    y = Math.min(my, Math.max(-my, y));
  };
  const apply = () => {
    clampView();
    img.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    const perPixel = img.naturalWidth ? (img.clientWidth * k) / img.naturalWidth : 1;
    img.classList.toggle('px', perPixel >= 2);
    box.classList.toggle('zoomed', k > 1);
  };
  // zoom to k2 keeping the screen point (cx, cy) on the same spot of the picture
  const zoomAt = (k2, cx, cy) => {
    const r = stage.getBoundingClientRect();
    const ox = cx - (r.left + r.width / 2);
    const oy = cy - (r.top + r.height / 2);
    const next = Math.min(MAX_ZOOM, Math.max(1, k2));
    x = ox - ((ox - x) * next) / k;
    y = oy - ((oy - y) * next) / k;
    k = next;
    apply();
  };
  const toggleAt = (cx, cy) => zoomAt(k > 1.01 ? 1 : 2.5, cx, cy);

  // pointers: one drags (when zoomed), two pinch; a short tap is a tap
  const pts = new Map();
  let pinch = null;
  let drag = null;
  let lastTap = { t: 0, x: 0, y: 0 };
  let moved = false;
  let onPicture = false; // where the press began (after capture every event names the stage)
  stage.addEventListener('pointerdown', (e) => {
    if (pts.size === 0) onPicture = e.target === img;
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved = false;
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, k, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, x, y };
      drag = null;
    } else if (pts.size === 1) drag = { sx: e.clientX, sy: e.clientY, x, y };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      // scale around the pinch's starting midpoint, then follow the midpoint as it moves
      x = pinch.x;
      y = pinch.y;
      k = pinch.k;
      const r = stage.getBoundingClientRect();
      const ox = pinch.mx - (r.left + r.width / 2);
      const oy = pinch.my - (r.top + r.height / 2);
      const next = Math.min(MAX_ZOOM, Math.max(1, (pinch.k * d) / pinch.d));
      x = ox - ((ox - x) * next) / k + (mx - pinch.mx);
      y = oy - ((oy - y) * next) / k + (my - pinch.my);
      k = next;
      moved = true;
      apply();
    } else if (drag) {
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (Math.hypot(dx, dy) > 6) moved = true;
      if (k > 1) {
        x = drag.x + dx;
        y = drag.y + dy;
        apply();
      }
    }
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size === 1) {
      const [p] = [...pts.values()];
      drag = { sx: p.x, sy: p.y, x, y };
      return;
    }
    drag = null;
    if (moved || e.type === 'pointercancel') return;
    // a tap: on the picture it zooms (a double tap on touch), outside it closes
    if (!onPicture) return close();
    if (!touch) return toggleAt(e.clientX, e.clientY);
    const now = performance.now();
    if (now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
      lastTap.t = 0;
      toggleAt(e.clientX, e.clientY);
    } else lastTap = { t: now, x: e.clientX, y: e.clientY };
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomAt(k * Math.exp(-e.deltaY * 0.0022), e.clientX, e.clientY);
  }, { passive: false });
  window.addEventListener('resize', apply);

  const close = () => {
    box.remove();
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', apply);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      close();
    } else if (e.key === '+' || e.key === '=' || e.key === '-') {
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoomAt(e.key === '-' ? k / 1.5 : k * 1.5, r.left + r.width / 2, r.top + r.height / 2);
    } else if (e.key === '0') zoomAt(1, 0, 0);
  };
  shut.addEventListener('click', close);
  cap.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(box);
  shut.focus({ preventScroll: true });
}
