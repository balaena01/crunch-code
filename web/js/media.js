// Pictures in the LOG. When the agent writes, reads or generates an image file, or names one in its reply
// (![alt](path), `path.png`, a path in its text, or a file:/// URL: Antigravity's [name](file:///C:/…)), a thumbnail
// appears under it; a click opens it large, with a
// SAVE · SHARE button (and a phone's own long-press menu on the picture). Files come from the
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

// the most pictures one reply shows (the paths it names after that are left as text)
export const MAX_REPLY_IMAGES = 8;
// a path written in the reply's text: a Windows path (C:\…, C:/…, \\server\…), an absolute or relative path, or a
// file name, ending in .png .jpg .jpeg .gif .webp. It starts after a space, a bracket, a quote or a colon and ends
// before a space, a closing bracket, a quote or the sentence's punctuation (a path with spaces only in `…`)
const BARE_IMAGE = /(?:^|[\s(（「『"'：:=])((?:[A-Za-z]:[\\/]|\\\\)?[^\s"'`<>|*?()（）「」『』、。，]+\.(?:png|jpe?g|gif|webp))(?=$|[\s)）」』"'、。，,.;:!?])/gi;

// a file:// URL of a picture on this computer → its path: file:///C:/My%20Pics/a.png → C:/My Pics/a.png,
// file:///home/me/a.png → /home/me/a.png (file://localhost/… the same). %-codes are decoded. Another computer
// (file://host/…), a broken %-code, or a file that is not a picture (by its extension) → null. The server still
// hands out only pictures in the session's own folders (server/media.js)
export function fileUrlPath(url) {
  const m = /^file:\/\/(?:localhost)?(\/[^?#]*)(?:[?#].*)?$/i.exec(String(url).trim());
  if (!m) return null;
  let p;
  try {
    p = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1); // Windows: /C:/… → C:/…
  return looksLikeImage(p) ? p : null;
}
// a file:// URL written in the text: it ends right after the picture's extension (before a bracket, a sentence's
// punctuation or Japanese written right after it)
const FILE_URL = /file:\/\/[^\s<>"'`]*?\.(?:png|jpe?g|gif|webp|bmp|avif)(?=$|[^\w%/.\-])/gi;
// a link to a picture on this computer: [name](file:///…) (not ![…](…), read above it)
const FILE_LINK = /(?:^|[^!])\[([^\]\n]*)\]\(\s*<?(file:\/\/[^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/gi;

// images a reply points at: ![alt](src), [name](file:///…), `some/file.png`, and a path or file:/// URL written in
// its text ("Made it: C:\…\shot.png"), in that order, each once, MAX_REPLY_IMAGES at most. A file:// URL counts as
// its path (fileUrlPath). Not in a ``` block, never a web URL (a picture on the internet is never loaded). A path the
// server does not hand out (outside the session's folders) shows nothing
export function imagesInMarkdown(src) {
  const text = String(src);
  const out = [];
  const asPath = (s) => (/^file:/i.test(s) ? fileUrlPath(s) : s);
  for (const m of text.matchAll(/!\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const p = asPath(m[2]);
    if (p) out.push({ src: p, alt: m[1] });
  }
  // the text without code blocks (they are not prose)
  const noCode = text.replace(/^```[^\n]*\n[\s\S]*?(?:^```[^\n]*$|(?![\s\S]))/gm, '\n');
  for (const m of noCode.matchAll(FILE_LINK)) {
    const p = fileUrlPath(m[2]);
    if (p) out.push({ src: p, alt: m[1].trim() });
  }
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const p = /^\s*file:\/\//i.test(m[1]) ? fileUrlPath(m[1]) : looksLikeImage(m[1]) ? m[1].trim() : null;
    if (p) out.push({ src: p, alt: '' });
  }
  // without inline code too: file:/// URLs written in the text, then (all URLs taken out) the paths
  const prose = noCode.replace(/`[^`\n]*`/g, ' ');
  for (const m of prose.matchAll(FILE_URL)) {
    const p = fileUrlPath(m[0]);
    if (p) out.push({ src: p, alt: '' });
  }
  for (const m of prose.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ').matchAll(BARE_IMAGE)) {
    // words written right before a drive ("作りました:C:\…") are not part of the path
    const drive = m[1].search(/[A-Za-z]:[\\/]/);
    const p = drive > 0 ? m[1].slice(drive) : m[1];
    if (looksLikeImage(p)) out.push({ src: p, alt: '' });
  }
  const seen = new Set();
  return out.filter((x) => (seen.has(x.src) ? false : seen.add(x.src))).slice(0, MAX_REPLY_IMAGES);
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
    if (row && row.seen.size >= MAX_REPLY_IMAGES) break; // a row of MAX_REPLY_IMAGES at most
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

// the file name a saved picture gets: the name shown, with the picture's own extension when the name has none
const SAVE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;
export function saveName(name, url) {
  const base = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 120) || 'image';
  if (SAVE_EXT.test(base)) return base;
  let ext = '';
  try {
    const u = new URL(url, 'http://x/');
    const m = (u.searchParams.get('path') || u.pathname).match(SAVE_EXT);
    if (m) ext = m[0];
  } catch {
    /* a data: URL: below */
  }
  const d = /^data:image\/(png|jpe?g|gif|webp|bmp|avif)/i.exec(String(url));
  if (!ext && d) ext = `.${d[1].toLowerCase() === 'jpeg' ? 'jpg' : d[1].toLowerCase()}`;
  return base + (ext || '.png');
}

// SAVE · SHARE in the viewer. A phone shares the file (Web Share with a file: iPhone's share sheet has "Save Image",
// Android's has its apps); where that is not there (a page over plain http on the LAN, an older browser) it opens the
// picture in a new tab, where a long press saves it. A computer downloads it. On a phone the file is fetched when
// the viewer opens, so the share starts inside the press: iPhone's Safari refuses a share that comes after a wait.
// The phone's own long-press menu on the picture works too (style.css lets it through).
function saveButton(url, name, touch) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'lb-save chip';
  b.innerHTML = `${ic('disk')} `;
  b.append(t('main.media.save'));
  b.title = t(touch ? 'main.media.saveTouch' : 'main.media.saveMouse');
  const fileName = saveName(name, url);
  let file = null;
  let blobUrl = '';
  if (touch) {
    fetch(url)
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (!blob) return;
        file = new File([blob], fileName, { type: blob.type || 'image/png' });
        if (String(url).startsWith('data:')) blobUrl = URL.createObjectURL(blob); // a new tab does not open data: URLs
      })
      .catch(() => {});
  }
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (touch) {
      if (file && typeof navigator.share === 'function' && navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: fileName }).catch(() => {}); // closed without choosing: nothing
        return;
      }
      window.open(blobUrl || url, '_blank', 'noopener');
      return;
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
  return b;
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
  const save = saveButton(url, name, touch);
  box.append(stage, save, shut, cap);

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
