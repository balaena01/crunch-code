// Pictures and videos in the LOG. When the agent writes, reads or generates an image or video file, or names one in
// its reply (![alt](path), `path.png`, a path in its text, or a file:/// URL: Antigravity's [name](file:///C:/…)), a
// thumbnail appears under it; a click opens it large (a video plays there), with a
// SAVE · SHARE button (and a phone's own long-press menu on a picture). Files come from the
// server's /api/sessions/<id>/file route, which only hands out image and video files inside the session's own
// folders (server/media.js). A picture a tool handed to the agent (a Read of an image file, an MCP tool's
// picture, Codex's view_image) comes as the server's saved copy (server/tool-images.js), so a file outside the
// work folder shows too. Pictures and videos on the internet are never loaded: a reply could use one to leak data.
import { t } from './i18n.js';
import { ic } from './icons.js';

export const IMAGE_PATH = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;
// videos the browser plays itself (server/media.js VIDEO_TYPES; nothing is converted): the LOG shows their first
// frame, the viewer plays them
export const VIDEO_PATH = /\.(mp4|webm|mov)$/i;
const MEDIA_PATH = /\.(png|jpe?g|gif|webp|bmp|avif|mp4|webm|mov)$/i;
const DATA_URL = /^data:image\/(png|jpe?g|gif|webp|bmp|avif);base64,[a-z0-9+/=\s]+$/i;

const looksLikeMedia = (s) => typeof s === 'string' && s.length <= 2048 && !/[\n\r\0]/.test(s) && MEDIA_PATH.test(s.trim()) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s.trim());

export const isExternal = (s) => /^(https?:)?\/\//i.test(String(s).trim());
// a path (or a URL whose path= or own path is one) of a video
export const isVideo = (s) => {
  const raw = String(s || '');
  let p = raw.split(/[?#]/)[0];
  if (/[?&]path=/.test(raw)) {
    try {
      p = new URL(raw, 'http://x/').searchParams.get('path') || p;
    } catch {
      /* not a URL: the path itself */
    }
  }
  return VIDEO_PATH.test(p);
};

// image and video files named in a tool call's arguments (path, file_path, files: [...], …)
export function imagesInArgs(args) {
  let obj = args;
  if (typeof args === 'string') {
    try {
      obj = JSON.parse(args);
    } catch {
      const p = fileUrlPath(args) || (looksLikeMedia(args) && args.trim());
      return p ? [p] : [];
    }
  }
  const out = [];
  const SKIP = new Set(['command', 'cmd', 'script', 'query', 'pattern', 'content', 'text', 'old_string', 'new_string', 'patch', 'diff', 'prompt']);
  const walk = (v, depth) => {
    if (depth > 3 || out.length >= 8) return;
    if (typeof v === 'string') {
      const p = fileUrlPath(v) || (looksLikeMedia(v) && v.trim());
      if (p) out.push(p);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!SKIP.has(k)) walk(x, depth + 1);
  };
  walk(obj, 0);
  return [...new Set(out)];
}

// the most pictures and videos one reply shows (the paths it names after that are left as text)
export const MAX_REPLY_IMAGES = 8;
// a path written in the reply's text: a Windows path (C:\…, C:/…, \\server\…), an absolute or relative path, or a
// file name, ending in .png .jpg .jpeg .gif .webp, or a video's .mp4 .webm .mov. It starts after a space, a bracket, a
// quote or a colon and ends before a space, a closing bracket, a quote or the sentence's punctuation (a path with
// spaces only in `…`)
const BARE_IMAGE = /(?:^|[\s(（「『"'：:=])((?:[A-Za-z]:[\\/]|\\\\)?[^\s"'`<>|*?()（）「」『』、。，]+\.(?:png|jpe?g|gif|webp|mp4|webm|mov))(?=$|[\s)）」』"'、。，,.;:!?])/gi;

// a file:// URL of a picture or a video on this computer → its path: file:///C:/My%20Pics/a.png → C:/My Pics/a.png,
// file:///home/me/a.png → /home/me/a.png (file://localhost/… the same). %-codes are decoded. Another computer
// (file://host/…), a broken %-code, or a file that is neither (by its extension) → null. The server still hands out
// only pictures and videos in the session's own folders (server/media.js)
export function fileUrlPath(url) {
  return /^\s*file:/i.test(url) ? mediaLinkOf(url)?.path || null : null;
}
// ── links to text files (the LOG's file view: diffview.js showFile; server/media.js resolveText) ──
// The extensions the server reads as text (server/media.js TEXT_EXTS, TEXT_NAMES): Markdown, plain text, data files,
// logs and source code. Never .env, .pem, .key or a file without an extension outside those names
export const TEXT_PATH =
  /(?:\.(?:md|markdown|mdx|txt|text|rst|adoc|json|jsonc|jsonl|ndjson|ya?ml|toml|csv|tsv|log|xml|html?|css|scss|sass|less|[mc]?js|jsx|[mc]?ts|tsx|py|pyi|rb|go|rs|java|kts?|swift|c|h|cc|cpp|cxx|hpp|hh|cs|fs|php|sh|bash|zsh|fish|ps1|psm1|bat|cmd|sql|lua|r|dart|vue|svelte|scala|pl|exs?|erl|hs|ml|clj|zig|nim|gradle|tf|hcl|proto|graphql|gql|diff|patch|tex|lean)|(?:^|[\\/])(?:Dockerfile|Makefile|LICENSE|\.gitignore|\.gitattributes|\.editorconfig))$/i;
// "#L10", "#L10-L20", "#L10-20", "#L10C3-L20C5" (a column is not used) → { from, to } (lines, from 1), else null
export function linesOf(hash) {
  const m = /^#?L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(String(hash || '').trim());
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] ? Number(m[2]) : a;
  if (!a || !b) return null;
  return { from: Math.min(a, b), to: Math.max(a, b) };
}
// A local text or media link → { path, from, to } (from/to: the lines it points at, or
// 0), else null:
//   file:///C:/x/notes.md#L10-L20 → C:/x/notes.md (decoded; file://localhost/ the same; another computer: null)
//   C:\x\a.js, /home/me/a.py, src/a.js#L5, ./README.md: a path without a scheme
// A web URL (http:, https:) or any other scheme (javascript:, data:, mailto:) is never one. The server still shows only
// text files in the session's own folders, and never a key file or a file that may hold a secret
function localLink(target, pattern) {
  const raw = String(target || '').trim();
  if (!raw || raw.length > 2048 || /[\n\r\0<>"\ue000\ue001]/.test(raw)) return null;
  const hashAt = raw.indexOf('#');
  const hash = hashAt >= 0 ? raw.slice(hashAt) : '';
  let p;
  if (/^file:/i.test(raw)) {
    const m = /^file:\/\/(?:localhost)?(\/[^?#]*)/i.exec(raw);
    if (!m) return null;
    try {
      p = decodeURIComponent(m[1]);
    } catch {
      return null;
    }
    if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1); // Windows: /C:/… → C:/…
  } else {
    // any scheme but a Windows drive ("C:") is not a file on this computer
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[A-Za-z]:[\\/]/.test(raw)) return null;
    if (/^\/\//.test(raw)) return null; // //host/…: a web address without its scheme
    p = hashAt >= 0 ? raw.slice(0, hashAt) : raw;
    p = p.split('?')[0];
    if (/%[0-9a-f]{2}/i.test(p)) {
      try {
        p = decodeURIComponent(p);
      } catch {
        return null;
      }
    }
  }
  if (!p || /[\n\r\0\ue000\ue001]/.test(p) || /^[\\/]{2}/.test(p) || !pattern.test(p)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(p) && !/^[A-Za-z]:[\\/]/.test(p)) return null;
  const lines = linesOf(hash);
  return { path: p, from: lines ? lines.from : 0, to: lines ? lines.to : 0 };
}
export const textLinkOf = (target) => localLink(target, TEXT_PATH);
export const mediaLinkOf = (target) => localLink(target, MEDIA_PATH);

// a file:// URL written in the text: it ends right after the picture's or video's extension (before a bracket, a
// sentence's punctuation or Japanese written right after it)
const FILE_URL = /file:\/\/[^\s<>"'`]*?\.(?:png|jpe?g|gif|webp|bmp|avif|mp4|webm|mov)(?=$|[^\w%/.\-])/gi;
// A pair of parentheses can be part of the filename, for example "photo(2).png".
export const MARKDOWN_IMAGE = /!\[([^\]\n]*)\]\(\s*<?((?:[^\s()<>]|\([^\s()<>]*\))+)>?(?:\s+"[^"\n]*")?\s*\)/g;
// a link to a picture or a video on this computer: [name](file:///…) (not ![…](…), read above it)
const FILE_LINK = /(?:^|[^!])\[([^\]\n]*)\]\(\s*<?(file:\/\/[^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/gi;

// images and videos a reply points at: ![alt](src), [name](file:///…), `some/file.png`, and a path or file:/// URL
// written in its text ("Made it: C:\…\shot.png", "out/clip.mp4"), in that order, each once, MAX_REPLY_IMAGES at most.
// A file:// URL counts as its path (fileUrlPath). Not in a ``` block, never a web URL (a picture or a video on the
// internet is never loaded). A path the server does not hand out (outside the session's folders) shows nothing
export function imagesInMarkdown(src) {
  const text = String(src);
  const out = [];
  const asPath = (s) => isExternal(s) || DATA_URL.test(s) ? s : mediaLinkOf(s)?.path;
  for (const m of text.matchAll(MARKDOWN_IMAGE)) {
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
    const p = /^\s*file:\/\//i.test(m[1]) ? fileUrlPath(m[1]) : looksLikeMedia(m[1]) ? m[1].trim() : null;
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
    if (looksLikeMedia(p)) out.push({ src: p, alt: '' });
  }
  const seen = new Set();
  return out.filter((x) => (seen.has(x.src) ? false : seen.add(x.src))).slice(0, MAX_REPLY_IMAGES);
}

const fileUrl = (sid, p, v) => `/api/sessions/${encodeURIComponent(sid)}/file?path=${encodeURIComponent(p)}${v ? `&v=${v}` : ''}`;

// Explicit links use the same session endpoint as thumbnails, including links in a Markdown file.
export function openLocalMedia(sid, path) {
  if (!sid || !looksLikeMedia(path) || isExternal(path)) return false;
  lightbox(fileUrl(sid, path), path.split(/[\\/]/).pop());
  return true;
}

// a video's length as the player shows it: 0:07, 12:34, 1:02:03 ('' when the player does not know it)
export function clockOf(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '';
  const s = Math.round(sec);
  const two = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

// one byte of a file (Range): → { ok, status, size (the whole file's, from Content-Range), maxBytes (a 413: the
// server's size limit) }. A video's thumbnail asks this first: a <video> that cannot load says nothing of why
async function probe(url) {
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-0' } });
    const total = /\/(\d+)\s*$/.exec(r.headers.get('content-range') || '');
    const error = r.ok ? null : await r.json().catch(() => null);
    if (r.ok) r.body?.cancel?.().catch(() => {});
    return { ok: r.ok, status: r.status, size: total ? Number(total[1]) : Number(r.headers.get('content-length')) || 0, maxBytes: Number(error?.maxBytes) || 0, code: error?.code };
  } catch {
    return { ok: false, status: 0, size: 0, maxBytes: 0 };
  }
}

async function mediaError(url, cap, save) {
  save.hidden = true;
  cap.textContent = t('tr.view.mediaFailed');
  if (!url.startsWith('/api/sessions/')) return;
  const r = await probe(url);
  if (r.code === 'scratchMissing') cap.textContent = t('tr.view.scratchMissing');
  else if (r.status === 404) cap.textContent = t('tr.view.notFound');
  else if (r.status === 403) cap.textContent = t('tr.view.refused');
  else if (r.status === 413) cap.textContent = t('tr.view.tooLarge', { mb: Math.round(r.maxBytes / 1024 / 1024) });
}

// a video's thumbnail: its first frame (preload="metadata": the player reads only the start of the file; "#t=0.1"
// makes Safari draw that frame) with ▶ on it, and its size and length. It never plays here: a click plays it in the
// viewer. Like a picture it stays hidden until it has loaded and goes away when it cannot be loaded; a video over the
// server's size limit (413) leaves one line that says so instead
function videoThumb(url, name, { announce }) {
  const a = document.createElement('button');
  a.type = 'button';
  a.className = 'log-img log-vid';
  a.hidden = true;
  a.title = `${name} · ${t('main.media.play')}`;
  const frame = document.createElement('span');
  frame.className = 'vid-frame';
  const cap = document.createElement('span');
  cap.className = 'cap';
  cap.textContent = name;
  a.append(frame, cap);
  a.addEventListener('click', () => lightbox(url, name));
  probe(url).then((r) => {
    if (r.status === 413) {
      const note = document.createElement('span');
      note.className = 'log-img-ext log-vid-big';
      note.innerHTML = `${ic('play')} `;
      note.append(t('main.media.videoTooBig', { name, mb: Math.round(r.maxBytes / 1024 / 1024) }));
      note.title = name;
      a.replaceWith(note);
      return;
    }
    if (!r.ok) {
      a.remove();
      return;
    }
    const v = document.createElement('video');
    v.muted = true;
    v.defaultMuted = true;
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.preload = 'metadata';
    v.disablePictureInPicture = true;
    v.tabIndex = -1;
    v.onloadedmetadata = () => {
      if (announce && a.hidden) window.dispatchEvent(new CustomEvent('crunch:log-image', { detail: { url, name, video: true } }));
      a.hidden = false;
      a.dataset.size = `${v.videoWidth}×${v.videoHeight}`;
      cap.textContent = [name, v.videoWidth ? a.dataset.size : '', clockOf(v.duration)].filter(Boolean).join(' · ');
    };
    v.onerror = () => a.remove();
    v.src = `${url}#t=0.1`;
    const mark = document.createElement('span');
    mark.className = 'vid-play';
    mark.innerHTML = ic('play');
    frame.append(v, mark);
  });
  return a;
}

// one thumbnail. It stays hidden until the picture has loaded, and goes away if it cannot be loaded
// (a file that is gone, outside the folder, not an image), so a wrong guess never leaves a broken box. A video's path
// gets a video's thumbnail (videoThumb)
export function thumb(sid, src, { alt = '', bust = false, announce = false } = {}) {
  const s = String(src || '').trim();
  let url = '';
  if (DATA_URL.test(s)) url = s.replace(/\s+/g, '');
  else if (!isExternal(s) && sid && MEDIA_PATH.test(s.split(/[?#]/)[0])) url = fileUrl(sid, s, bust ? Date.now() : 0);
  if (!url) return null;
  const name = alt || s.split(/[\\/]/).pop();
  if (isVideo(s)) return videoThumb(url, name, { announce });
  const a = document.createElement('button');
  a.type = 'button';
  a.className = 'log-img';
  a.hidden = true;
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

// the file name a saved picture or video gets: the name shown, with the file's own extension when the name has none
const SAVE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|mp4|webm|mov)$/i;
export function saveName(name, url) {
  const base = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 120);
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
  return (base || (VIDEO_PATH.test(ext) ? 'video' : 'image')) + (ext || '.png');
}

// a phone gets a video ready to share only up to this size (it is held in the phone's memory until the viewer
// closes); a larger one opens in a new tab instead, where the browser's own menu saves it
const SHARE_VIDEO_MAX = 100 * 1024 * 1024;

// SAVE · SHARE in the viewer. A phone shares the file (Web Share with a file: iPhone's share sheet has "Save Image" /
// "Save Video", Android's has its apps); where that is not there (a page over plain http on the LAN, an older browser,
// a video over SHARE_VIDEO_MAX) it opens the picture or the video in a new tab, where a long press or the browser's
// menu saves it. A computer downloads it. On a phone the file is fetched when the viewer opens, so the share starts
// inside the press: iPhone's Safari refuses a share that comes after a wait.
// The phone's own long-press menu on the picture works too (style.css lets it through).
function saveButton(url, name, touch, video = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'lb-save chip';
  b.innerHTML = `${ic('disk')} `;
  b.append(t('main.media.save'));
  b.title = t(touch ? (video ? 'main.media.saveTouchVideo' : 'main.media.saveTouch') : video ? 'main.media.saveMouseVideo' : 'main.media.saveMouse', { mb: SHARE_VIDEO_MAX / 1024 / 1024 });
  const fileName = saveName(name, url);
  let file = null;
  let blobUrl = '';
  if (touch) {
    // (a video: its size first, from one byte of it)
    (video ? probe(url).then((r) => r.ok && r.size <= SHARE_VIDEO_MAX) : Promise.resolve(true))
      .then((small) => (small ? fetch(url) : null))
      .then((r) => (r && r.ok ? r.blob() : null))
      .then((blob) => {
        if (!blob) return;
        file = new File([blob], fileName, { type: blob.type || (video ? 'video/mp4' : 'image/png') });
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

// a video, large, over everything: it plays at once (it was opened with a press) with the browser's own controls (on a
// phone inline: playsinline). A tap or click outside the video, ✕ or Esc closes it; closing stops it and its download
function videoBox(url, name) {
  const box = document.createElement('div');
  box.className = 'lightbox is-video';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', name);
  const stage = document.createElement('div');
  stage.className = 'lb-stage';
  const v = document.createElement('video');
  v.controls = true;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.preload = 'metadata';
  v.src = url;
  stage.appendChild(v);
  const shut = document.createElement('button');
  shut.type = 'button';
  shut.className = 'lb-close chip';
  shut.textContent = '✕';
  shut.setAttribute('aria-label', t('main.media.closeBtn'));
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const cap = document.createElement('div');
  cap.className = 'lb-cap';
  const hint = t(touch ? 'main.media.videoTouch' : 'main.media.videoMouse');
  cap.textContent = `${name} · ${hint}`;
  v.onloadedmetadata = () => (cap.textContent = [name, v.videoWidth ? `${v.videoWidth}×${v.videoHeight}` : '', clockOf(v.duration), hint].filter(Boolean).join(' · '));
  const save = saveButton(url, name, touch, true);
  v.onerror = () => mediaError(url, cap, save);
  box.append(stage, save, shut, cap);
  const close = () => {
    v.onerror = null;
    v.pause();
    v.removeAttribute('src');
    v.load(); // (stops the download too)
    box.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    e.preventDefault();
    close();
  };
  stage.addEventListener('click', (e) => e.target === stage && close());
  shut.addEventListener('click', close);
  cap.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(box);
  v.focus({ preventScroll: true });
  v.play().catch(() => {}); // (a browser that does not start it leaves the ▶ of its controls)
}

// the picture, large, over everything, with its own zoom (the page itself never needs to be zoomed):
//   touch: pinch, double-tap (2.5× there / back), drag when zoomed; a tap outside the picture or ✕ closes
//   mouse: click the picture (2.5× there / back), wheel, drag when zoomed; a click outside, ✕ or Esc closes
// Pixel art stays sharp: once one source pixel covers 2+ screen pixels it is drawn without smoothing.
// A video's URL (its path= or its own path ends in .mp4 .webm .mov) opens in videoBox instead.
const MAX_ZOOM = 8;
export function lightbox(url, name) {
  if (isVideo(url)) return videoBox(url, name);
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
  img.onerror = () => mediaError(url, cap, save);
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
