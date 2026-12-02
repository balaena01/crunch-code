// The DIFF panel: the file change a tool row made (the row's "± 差分" button, transcript.js), as lines the server
// makes when the panel opens (GET /api/sessions/:id/diff, server/diffs.js).
//   - a computer: it takes the side column's place (ARENA and QUEST LOG) and slides in from the right (CSS only)
//   - a phone: the pages turn to the STATUS page and it takes that page's place; closing turns back to the page it
//     was opened from
// While it is open the ARENA draws nothing (arena.setCovered): it is not in view. The lines are drawn once, PAGE at
// a time ("続きを表示"), each page a block the browser does not lay out while it is off screen (content-visibility).
// It closes with ✕, Esc, the phone's back (it has a history entry of its own), a BOSS that opens, or another session.
import { api } from './api.js';
import { t } from './i18n.js';

const PAGE = 400;
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
// "+ x" added, "- x" removed, "── path" the next file, "@@ …" a hunk, "… 12 lines" unchanged lines left out
const kindOf = (l) => (l.startsWith('+ ') ? 'add' : l.startsWith('- ') ? 'del' : l.startsWith('──') ? 'file' : l.startsWith('@@') ? 'hunk' : l.startsWith('…') ? 'gap' : 'ctx');

export class DiffView {
  // mobile: web/js/mobile.js (pages on a phone); arena: web/js/arena.js (setCovered)
  constructor({ mobile, arena }) {
    this.mobile = mobile;
    this.arena = arena;
    this.host = null;
    this.back = null; // the phone page it was opened from
    this.inHistory = false;
    this.req = 0;
    this.lines = [];
    this.shown = 0;
    const el = document.createElement('section');
    el.className = 'panel diff-panel';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.innerHTML = '<div class="panel-title"><span>DIFF</span><span class="diff-stat"></span></div><div class="diff-head"><div class="diff-file"></div><button type="button" class="chip icon diff-close"></button></div><div class="diff-note"></div><div class="diff-body"><div class="diff-lines"></div><button type="button" class="chip diff-more" hidden></button></div>';
    this.el = el;
    this.$ = (s) => el.querySelector(s);
    const x = this.$('.diff-close');
    x.textContent = '✕';
    x.setAttribute('aria-label', t('tr.diff.close'));
    x.title = t('tr.diff.close');
    x.addEventListener('click', () => this.close());
    this.$('.diff-more').addEventListener('click', () => this.more());
    // Esc closes it, and nothing else
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || e.isComposing || el.hidden) return;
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

  // sid: the session; turnId, toolId: the tool call; name, label: the row's tool and its argument (shown at once)
  show({ sid, turnId, toolId, name = '', label = '' }) {
    const phone = !!(this.mobile && this.mobile.on);
    const host = phone ? document.getElementById('m-side') : document.querySelector('.side');
    if (!host || !sid || !turnId || !toolId) return;
    if (this.host && this.host !== host) this.host.classList.remove('diff-open');
    this.host = host;
    if (this.el.parentNode !== host) host.appendChild(this.el);
    host.classList.add('diff-open');
    this.el.classList.toggle('phone', phone);
    this.$('.diff-file').textContent = [name, label].filter(Boolean).join(' · ');
    this.$('.diff-stat').textContent = t('tr.diff.loading');
    this.$('.diff-note').textContent = '';
    this.$('.diff-lines').textContent = '';
    this.$('.diff-more').hidden = true;
    this.lines = [];
    this.shown = 0;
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

  // the next PAGE lines, as one block
  more() {
    const part = this.lines.slice(this.shown, this.shown + PAGE);
    if (part.length) {
      const block = document.createElement('div');
      block.className = 'diff-page';
      block.innerHTML = part.map((l) => `<span class="${kindOf(l)}">${esc(l)}</span>`).join('');
      this.$('.diff-lines').appendChild(block);
      this.shown += part.length;
    }
    const rest = this.lines.length - this.shown;
    const b = this.$('.diff-more');
    b.hidden = rest <= 0;
    if (rest > 0) b.textContent = t('tr.diff.more', { n: rest, k: Math.min(PAGE, rest) });
  }

  // fromHistory: its history entry was already left (the back gesture). quiet: closed by something else (a BOSS,
  // another session): its history entry stays (going back to it changes nothing), so the session's own history
  // (main.js: the URL names the session) is not moved
  close({ fromHistory = false, quiet = false } = {}) {
    if (!this.open) return;
    this.req++;
    this.el.hidden = true;
    this.el.classList.remove('in');
    this.$('.diff-lines').textContent = '';
    this.lines = [];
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
