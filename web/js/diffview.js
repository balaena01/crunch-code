// The DIFF panel: the file change a tool row made (the row's "± 差分" button, transcript.js), as lines the server
// makes when the panel opens (GET /api/sessions/:id/diff, server/diffs.js).
//   - a computer: it takes the side column's place (ARENA and QUEST LOG) and slides in from the right (CSS only)
//   - a phone: the pages turn to the STATUS page and it takes that page's place; closing turns back to the page it
//     was opened from
// The same panel shows a text file (showFile, the FILE view): a reply's link to a .md / .txt / .json / source file
// (markdown.js makes it a button, transcript.js hands the press to main.js), a tool row's "開く" (the file as it is
// now), and Claude Code's plan (ExitPlanMode: the diff route answers with kind 'text'). The text comes from
// GET /api/sessions/:id/text (server/media.js resolveText, readText: the session's own folders, never a key file, a
// file that may hold a secret or a binary file; the first 512 KB). Its lines have their numbers; the lines a link
// points at (#L10-L20) are marked and scrolled to. COPY copies the text shown. A Markdown file opens as it reads
// (PREVIEW, markdown.js), HTML opens in a sandbox, and RAW shows the lines. A link to a line opens RAW.
// A link in the Markdown preview opens its file here,
// a relative one from the file's own folder.
// While it is open the ARENA draws nothing (arena.setCovered): it is not in view. The lines are drawn once, PAGE at
// a time ("続きを表示"), each page of a diff a block the browser does not lay out while it is off screen
// (content-visibility; a file's pages are laid out, so a line far down is scrolled to exactly).
// It closes with ✕, Esc, the phone's back (it has a history entry of its own), a BOSS that opens, or another session.
import { api } from './api.js';
import { t } from './i18n.js';
import { renderMarkdown, copyText } from './markdown.js';
import { htmlPreview } from './html-preview.js';
import { openLocalMedia } from './media.js';

const PAGE = 400;
const COPY_SHOWN = 1600; // ms COPY says "copied" (or that it could not)
const MD_FILE = /\.(md|markdown|mdx)$/i;
const HTML_FILE = /\.html?$/i;
export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// "+ x" added, "- x" removed, "── path" the next file, "@@ …" a hunk, "… 12 lines" unchanged lines left out
const kindOf = (l) => (l.startsWith('+ ') ? 'add' : l.startsWith('- ') ? 'del' : l.startsWith('──') ? 'file' : l.startsWith('@@') ? 'hunk' : l.startsWith('…') ? 'gap' : 'ctx');
// a size as the panel says it: 12 KB, 3.4 MB
const sizeOf = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round((Number(n) || 0) / 1024))} KB`);
// a path the page can join: "C:/a/b.md", "/a/b.md", "\\server\a.md" are whole; the rest is relative
const isWhole = (p) => /^(?:[A-Za-z]:[\\/]|[\\/])/.test(String(p || ''));
const folderOf = (p) => String(p || '').replace(/[\\/][^\\/]*$/, '');
// a request the server refused → the panel's words for it
function fileError(err) {
  if (err.body?.code === 'scratchMissing') return t('tr.view.scratchMissing');
  if (err.status === 404 || err.status === 400) return t('tr.view.notFound');
  if (err.status === 403) return t('tr.view.refused');
  if (err.status === 415) return t('tr.view.notText');
  return t('tr.view.failed', { error: err.message });
}

export class DiffView {
  // mobile: web/js/mobile.js (pages on a phone); arena: web/js/arena.js (setCovered)
  constructor({ mobile, arena }) {
    this.mobile = mobile;
    this.arena = arena;
    this.host = null;
    this.back = null; // the phone page it was opened from
    this.inHistory = false;
    this.req = 0;
    this.sid = null;
    this.mode = 'diff'; // 'diff' | 'text'
    this.lines = [];
    this.shown = 0;
    // The FILE view holds the source separately from either preview.
    this.file = null;
    this.copyTimer = 0;
    const el = document.createElement('section');
    el.className = 'panel diff-panel';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.innerHTML =
      '<div class="panel-title"><span class="diff-kind">DIFF</span><span class="diff-stat"></span></div>' +
      '<div class="diff-head"><div class="diff-file"></div><button type="button" class="chip icon diff-close"></button></div>' +
      '<div class="diff-tools" hidden><button type="button" class="chip mini tv-copy"></button><span class="tv-modes" role="group"><button type="button" class="chip mini tv-mode" data-view="preview"></button><button type="button" class="chip mini tv-mode" data-view="raw"></button></span></div>' +
      '<div class="diff-note"></div>' +
      '<div class="diff-body"><div class="diff-lines"></div><div class="md tv-md" hidden></div><button type="button" class="chip diff-more" hidden></button></div>';
    this.el = el;
    this.$ = (s) => el.querySelector(s);
    const x = this.$('.diff-close');
    x.textContent = '✕';
    x.setAttribute('aria-label', t('tr.diff.close'));
    x.title = t('tr.diff.close');
    x.addEventListener('click', () => this.close());
    this.$('.diff-more').addEventListener('click', () => this.more());
    this.$('.tv-copy').addEventListener('click', () => this.copy());
    this.$('.tv-modes').setAttribute('aria-label', t('tr.view.modes'));
    for (const b of el.querySelectorAll('.tv-mode')) {
      b.textContent = t(b.dataset.view === 'preview' ? 'tr.view.preview' : 'tr.view.raw');
      b.addEventListener('click', () => this.setView(b.dataset.view));
    }
    const md = this.$('.tv-md');
    // Keep the phone pager from turning at the edge of a table. Native scrolling and pinch zoom still work.
    for (const type of ['touchstart', 'wheel']) {
      this.$('.diff-body').addEventListener(type, (e) => {
        if (this.mobile?.on && !md.hidden) e.stopPropagation();
      }, { passive: true });
    }
    // a link in the preview to another text file: it opens here (a relative one from this file's folder)
    md.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('.md-file') : null;
      if (!b || !this.file) return;
      e.preventDefault();
      const p = b.dataset.path || '';
      const from = folderOf(this.file.path);
      this.showFile({ sid: this.sid, path: isWhole(p) || !from ? p : `${from}/${p}`, from: Number(b.dataset.from) || 0, to: Number(b.dataset.to) || 0 });
    });
    // Esc closes it, and nothing else
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || e.isComposing || el.hidden || document.querySelector('.lightbox')) return;
        e.stopImmediatePropagation();
        this.close();
      },
      true,
    );
    // the phone's back (or the browser's): its history entry is left
    window.addEventListener('popstate', () => {
      if (!this.inHistory) return;
      this.inHistory = false;
      this.close({ fromHistory: true });
    });
  }

  get open() {
    return !this.el.hidden;
  }

  // the panel in its place (the side column, a phone's STATUS page), empty, saying it loads. → false: no place
  openPanel(kind, head) {
    const phone = !!(this.mobile && this.mobile.on);
    const host = phone ? document.getElementById('m-side') : document.querySelector('.side');
    if (!host) return false;
    if (this.host && this.host !== host) this.host.classList.remove('diff-open');
    this.host = host;
    if (this.el.parentNode !== host) host.appendChild(this.el);
    host.classList.add('diff-open');
    this.el.classList.toggle('phone', phone);
    this.el.classList.toggle('is-file', kind !== 'DIFF');
    this.$('.diff-kind').textContent = kind;
    this.$('.diff-file').textContent = head;
    this.$('.diff-file').title = head;
    this.$('.diff-stat').textContent = t('tr.diff.loading');
    this.$('.diff-note').textContent = '';
    this.$('.diff-tools').hidden = true;
    this.clearBody();
    this.mode = 'diff';
    this.lines = [];
    this.shown = 0;
    this.file = null;
    const wasOpen = this.open;
    this.el.hidden = false;
    if (this.arena && this.arena.setCovered) this.arena.setCovered(true);
    if (!wasOpen) {
      this.el.classList.remove('in');
      requestAnimationFrame(() => requestAnimationFrame(() => this.el.classList.add('in')));
      // a phone's back gesture closes it (a computer has ✕ and Esc)
      if (phone && !this.inHistory) {
        history.pushState({ crunchDiff: true }, '', location.href);
        this.inHistory = true;
      }
    }
    if (phone && this.mobile.cur !== 2) {
      if (!wasOpen) this.back = this.mobile.cur;
      this.mobile.go(2);
    }
    return true;
  }

  clearBody() {
    this.$('.tv-html')?.remove();
    this.$('.diff-lines').textContent = '';
    this.$('.diff-lines').hidden = false;
    const md = this.$('.tv-md');
    md.textContent = '';
    md.hidden = true;
    this.$('.diff-more').hidden = true;
    this.$('.diff-body').scrollTo(0, 0);
  }

  // sid: the session; turnId, toolId: the tool call; name, label: the row's tool and its argument (shown at once)
  show({ sid, turnId, toolId, name = '', label = '' }) {
    if (!sid || !turnId || !toolId) return;
    const plan = name === 'ExitPlanMode';
    if (!this.openPanel(plan ? 'PLAN' : 'DIFF', [name, plan ? '' : label].filter(Boolean).join(' · '))) return;
    this.sid = sid;
    const my = ++this.req;
    api('GET', `/api/sessions/${encodeURIComponent(sid)}/diff?turn=${encodeURIComponent(turnId)}&tool=${encodeURIComponent(toolId)}`)
      .then((d) => {
        if (my !== this.req || !this.open) return;
        this.fill(d || {});
      })
      .catch((err) => {
        if (my !== this.req || !this.open) return;
        this.$('.diff-stat').textContent = '';
        this.$('.diff-note').textContent = err.status === 404 ? t('tr.diff.none') : t('tr.diff.failed', { error: err.message });
      });
  }

  fill(d) {
    // a text, not a change (Claude Code's plan: server/diffs.js)
    if (d.kind === 'text') {
      this.$('.diff-kind').textContent = 'PLAN';
      this.$('.diff-file').textContent = [d.tool, d.file].filter(Boolean).join(' · ');
      const notes = [t('tr.view.plan')];
      if (d.cutChars) notes.push(t('tr.view.cutChars', { n: d.cutChars }));
      this.fillText({ text: String(d.text || ''), path: d.file || 'plan.md', md: true, notes });
      return;
    }
    this.$('.diff-stat').textContent = `+${d.add || 0} −${d.del || 0}`;
    if (d.file) this.$('.diff-file').textContent = [d.tool, d.file].filter(Boolean).join(' · ');
    const notes = [];
    if (d.kind === 'write') notes.push(t('tr.diff.whole'));
    else if (d.kind === 'edit') notes.push(t('tr.diff.part'));
    if (d.cut) notes.push(t('tr.diff.cut', { n: d.cut }));
    this.$('.diff-note').textContent = notes.join(' · ');
    this.lines = Array.isArray(d.lines) ? d.lines : [];
    this.shown = 0;
    this.more();
  }

  // ── the FILE view ──
  // sid: the session; path: the file as the link or the tool named it (relative: from the session's work folder);
  // from, to: the lines to mark (0: none); now: opened from a tool row (the file as it is now, not as the tool left it)
  showFile({ sid, path, from = 0, to = 0, now = false }) {
    if (!sid || !path) return;
    if (openLocalMedia(sid, path)) return;
    if (!this.openPanel('FILE', String(path))) return;
    this.sid = sid;
    const my = ++this.req;
    api('GET', `/api/sessions/${encodeURIComponent(sid)}/text?path=${encodeURIComponent(path)}`)
      .then((d) => {
        if (my !== this.req || !this.open) return;
        d = d || {};
        this.$('.diff-file').textContent = d.shown || d.name || String(path);
        this.$('.diff-file').title = d.path || String(path);
        const notes = [];
        if (now) notes.push(t('tr.view.now'));
        if (d.cut) notes.push(t('tr.view.cut', { shown: sizeOf((d.size || 0) - d.cut), size: sizeOf(d.size || 0) }));
        if (d.lossy) notes.push(t('tr.view.lossy'));
        if (d.redacted) notes.push(t('tr.view.redacted'));
        const name = d.name || String(path);
        this.fillText({ text: String(d.text || ''), path: d.path || String(path), md: MD_FILE.test(name), html: HTML_FILE.test(name), from, to, notes, size: d.size });
      })
      .catch((err) => {
        if (my !== this.req || !this.open) return;
        this.$('.diff-stat').textContent = '';
        this.$('.diff-note').textContent = fileError(err);
      });
  }

  // text: the file's text; md or html: PREVIEW / RAW; from, to: the lines to mark; notes: the lines under the
  // head; size: the file's bytes
  fillText({ text, path, md = false, html = false, from = 0, to = 0, notes = [], size = null }) {
    this.mode = 'text';
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop(); // (the newline at the end is not a line)
    const n = text ? lines.length : 0;
    const last = Math.max(1, n);
    const a = from ? Math.min(Math.max(1, from), last) : 0;
    const b = a ? Math.min(Math.max(a, to || a), last) : 0;
    this.file = { src: text, md, html, view: (md || html) && !a ? 'preview' : 'raw', from: a, to: b, path, notes, drawn: false };
    this.lines = lines;
    this.shown = 0;
    this.$('.diff-stat').textContent = size != null ? t('tr.view.stat', { n, size: sizeOf(size) }) : t('tr.view.statLines', { n });
    if (!text) notes.push(t('tr.view.empty'));
    this.$('.diff-tools').hidden = false;
    this.$('.tv-modes').hidden = !md && !html;
    this.paintCopy('');
    // the gutter as wide as the longest line number
    this.$('.diff-lines').style.setProperty('--gw', `${String(last).length}ch`);
    this.paintView();
  }

  setView(view) {
    if (!this.file || !(this.file.md || this.file.html) || this.file.view === view) return;
    // The Markdown DOM is reused. Reset wide blocks before hiding them so the first column is visible on return.
    if (this.file.md && view === 'raw') {
      for (const block of this.$('.tv-md').querySelectorAll('.md-table, pre, .md-math, .md-flow-graph')) block.scrollLeft = 0;
    }
    this.file.view = view;
    this.$('.diff-body').scrollTo(0, 0);
    this.paintView();
  }

  // PREVIEW: Markdown or static HTML. RAW: the lines, pages up to the marked ones, scrolled to them.
  paintView() {
    const f = this.file;
    const preview = f.view === 'preview';
    const notes = [...f.notes];
    if (!preview && f.from) notes.push(f.from === f.to ? t('tr.view.line', { n: f.from }) : t('tr.view.lines', { from: f.from, to: f.to }));
    if (preview && f.html) notes.push(t('tr.view.htmlNote'));
    this.$('.diff-note').textContent = notes.join(' · ');
    for (const b of this.el.querySelectorAll('.tv-mode')) b.setAttribute('aria-pressed', String(b.dataset.view === f.view));
    const md = this.$('.tv-md');
    const box = this.$('.diff-lines');
    md.hidden = !preview || !f.md;
    box.hidden = preview;
    this.$('.tv-html')?.remove();
    if (preview) {
      this.$('.diff-more').hidden = true;
      if (f.html) {
        this.$('.diff-body').appendChild(htmlPreview(f.src, t('tr.view.htmlTitle')));
      } else if (!f.drawn) {
        md.innerHTML = renderMarkdown(f.src);
        f.drawn = true;
      }
      return;
    }
    if (!this.shown) this.more();
    while (f.to && this.shown < f.to && this.shown < this.lines.length) this.more();
    this.$('.diff-more').hidden = this.lines.length - this.shown <= 0;
    if (f.from) {
      const line = box.querySelector(`[data-n="${f.from}"]`);
      const body = this.$('.diff-body');
      // (after the panel is laid out: a quarter of the body above the first marked line)
      if (line) requestAnimationFrame(() => {
        if (this.file === f && f.view === 'raw') body.scrollTop += line.getBoundingClientRect().top - body.getBoundingClientRect().top - body.clientHeight / 4;
      });
    }
  }

  // the next PAGE lines, as one block (a diff's lines, or a file's with their numbers)
  more() {
    const part = this.lines.slice(this.shown, this.shown + PAGE);
    if (part.length) {
      const block = document.createElement('div');
      if (this.mode === 'text') {
        const f = this.file;
        const at = this.shown;
        block.className = 'diff-page tv-page';
        block.innerHTML = part.map((l, i) => {
          const n = at + i + 1;
          return `<span class="tl${f.from && n >= f.from && n <= f.to ? ' hl' : ''}" data-n="${n}">${esc(l)}</span>`;
        }).join('');
      } else {
        block.className = 'diff-page';
        block.innerHTML = part.map((l) => `<span class="${kindOf(l)}">${esc(l)}</span>`).join('');
      }
      this.$('.diff-lines').appendChild(block);
      this.shown += part.length;
    }
    const rest = this.lines.length - this.shown;
    const b = this.$('.diff-more');
    b.hidden = rest <= 0;
    if (rest > 0) b.textContent = t('tr.diff.more', { n: rest, k: Math.min(PAGE, rest) });
  }

  // COPY: the text shown (a file cut at 512 KB: that part). Nothing reached the clipboard: what is on screen is selected
  // instead, for Ctrl+C or the long-press menu
  async copy() {
    const f = this.file;
    if (!f) return;
    const ok = await copyText(f.src);
    if (f !== this.file) return;
    if (!ok) {
      if (f.html) this.setView('raw');
      const node = f.md && f.view === 'preview' ? this.$('.tv-md') : this.$('.diff-lines');
      const r = document.createRange();
      r.selectNodeContents(node);
      const sel = document.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    }
    this.paintCopy(ok ? 'ok' : 'fail');
    clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => this.paintCopy(''), COPY_SHOWN);
  }

  paintCopy(state) {
    const b = this.$('.tv-copy');
    b.classList.toggle('ok', state === 'ok');
    b.classList.toggle('fail', state === 'fail');
    b.textContent = t(state === 'ok' ? 'tr.view.copied' : state === 'fail' ? 'tr.code.copyFail' : 'tr.view.copy');
    b.title = state === 'fail' ? t('tr.view.copySelected') : t('tr.view.copyTitle');
  }

  // fromHistory: its history entry was already left (the back gesture). quiet: closed by something else (a BOSS,
  // another session): its history entry stays (going back to it changes nothing), so the session's own history
  // (main.js: the URL names the session) is not moved
  close({ fromHistory = false, quiet = false } = {}) {
    if (!this.open) return;
    this.req++;
    this.el.hidden = true;
    this.el.classList.remove('in');
    this.clearBody();
    this.lines = [];
    this.file = null;
    clearTimeout(this.copyTimer);
    if (this.host) this.host.classList.remove('diff-open');
    if (this.arena && this.arena.setCovered) this.arena.setCovered(false);
    const back = this.back;
    this.back = null;
    // closed by you: back to the page it was opened from (closed for a BOSS: the STATUS page is where it waits)
    if (!quiet && this.mobile && this.mobile.on && back != null && back !== 2 && this.mobile.cur === 2) this.mobile.go(back);
    const leave = this.inHistory && !fromHistory && !quiet;
    this.inHistory = false;
    if (leave) history.back();
  }
}
