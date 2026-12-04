// A new version of Crunch Code on the page (server/update.js; docs/guide/start.md):
//   state(v)  what the server says (GET /api/update, 'update' events): a bar at the top while v.show
//   open()    the screen with what changed and how to update (the bar's button, OPTIONS → DATA's "show")
// The bar: "New version vX.Y.Z is out" · [What changed · how to update] · [Don't tell me about this version] · ×
// ("don't tell me" is kept on the server, for every page, until a newer version comes; × hides it on this page).
// One instance for the page: updateUi(opts) makes it the first time (main.js), then returns it (settings.js).
import { api } from './api.js';
import { t, lang } from './i18n.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const button = (cls, text) => {
  const b = el('button', cls, text);
  b.type = 'button';
  return b;
};

export class UpdateUi {
  // onRestart(): the server's restart screen (web/js/restart.js); toast(text): a short message
  constructor({ onRestart = () => {}, toast = () => {} } = {}) {
    Object.assign(this, { onRestart, toast });
    this.v = null;
    this.hidden = ''; // the version hidden with × on this page
    this.watchers = new Set(); // OPTIONS → DATA's row, while it is open
    this.bar = el('div', 'up-bar');
    this.bar.hidden = true;
    this.bar.setAttribute('role', 'status');
    this.bar.setAttribute('aria-live', 'polite');
    // on a computer a row of the page right under the HUD (update.css gives #app a row for it), so it covers no
    // button; on a phone (the HUD is hidden there) the same element sits over the top of the page
    const hud = document.querySelector('#app > .hud');
    if (hud) hud.after(this.bar);
    else document.body.appendChild(this.bar);
    this.modal = el('div', 'modal up-modal');
    this.modal.hidden = true;
    this.modal.addEventListener('pointerdown', (e) => {
      if (e.target === this.modal) this.close();
    });
    this.modal.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });
    document.body.appendChild(this.modal);
  }

  get isOpen() {
    return !this.modal.hidden;
  }

  async init() {
    try {
      this.state(await api('GET', '/api/update'));
    } catch {
      /* an older server: nothing to show */
    }
  }

  state(v) {
    if (!v) return;
    this.v = v;
    this.drawBar();
    if (this.isOpen && v.latest) this.open();
    for (const fn of this.watchers) fn(v);
  }

  // fn(view) on every change while OPTIONS → DATA is open; returns the function that stops it
  watch(fn) {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  }

  async skip() {
    const v = this.v;
    if (!v || !v.latest) return;
    try {
      this.state(await api('PUT', '/api/update', { skip: v.latest.version }));
    } catch (err) {
      this.toast(err.message);
    }
  }

  drawBar() {
    const v = this.v;
    const on = !!(v && v.show && v.latest && v.latest.version !== this.hidden);
    this.bar.hidden = !on;
    if (!on) return;
    this.bar.textContent = '';
    const tag = el('b', 'up-tag', 'NEW');
    const text = el('span', 'up-text', t('update.bar', { version: v.latest.version }));
    const see = button('up-btn up-see', t('update.see'));
    see.addEventListener('click', () => this.open());
    const skip = button('up-btn', t('update.skip'));
    skip.addEventListener('click', () => this.skip());
    const x = button('up-x', '×');
    x.setAttribute('aria-label', t('update.hide'));
    x.title = t('update.hide');
    x.addEventListener('click', () => {
      this.hidden = v.latest.version;
      this.drawBar();
    });
    this.bar.append(tag, text, see, skip, x);
  }

  close() {
    this.modal.hidden = true;
  }

  open() {
    const v = this.v;
    if (!v || !v.latest) return;
    const L = v.latest;
    const card = el('div', 'modal-card up-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'up-title');
    const head = el('div', 'modal-head');
    const title = el('b', '', t('update.title', { version: L.version }));
    title.id = 'up-title';
    head.appendChild(title);
    card.append(head, el('p', 'up-versions', t('update.versions', { current: v.current, date: L.date })));
    // what changed: in the page's language, else the other one
    card.appendChild(el('p', 'up-h', t('update.changes')));
    const notes = (L.notes && (L.notes[lang] && L.notes[lang].length ? L.notes[lang] : L.notes[lang === 'ja' ? 'en' : 'ja'])) || [];
    if (notes.length) {
      const ul = el('ul', 'up-notes');
      for (const line of notes) ul.appendChild(el('li', '', line));
      card.appendChild(ul);
    } else card.appendChild(el('p', 'up-none', t('update.noNotes')));
    if (L.url) {
      const a = el('a', 'up-link', t('update.notes'));
      a.href = L.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      card.appendChild(a);
    }
    // how to update: git pull in the folder, then the server's restart
    card.appendChild(el('p', 'up-h', t('update.how')));
    const steps = el('ol', 'up-steps');
    const one = el('li', '', t('update.step1'));
    const cmd = v.root ? `git -C "${v.root}" pull` : 'git pull';
    const code = el('div', 'up-code');
    const pre = el('code', '', cmd);
    const copy = button('chip mini up-copy', t('update.copy'));
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(cmd);
        copy.textContent = t('update.copied');
      } catch {
        // no clipboard API (a page over plain http): the command is selected for Ctrl+C
        const r = document.createRange();
        r.selectNodeContents(pre);
        const s = getSelection();
        s.removeAllRanges();
        s.addRange(r);
      }
    });
    code.append(pre, copy);
    one.appendChild(code);
    const two = el('li', '', t('update.step2'));
    const rs = button('chip up-restart', t('update.restart'));
    rs.addEventListener('click', () => {
      this.close();
      this.onRestart();
    });
    two.appendChild(el('div', 'up-acts-in')).appendChild(rs);
    steps.append(one, two);
    card.append(steps, el('p', 'up-none', t('update.notGit')));
    const acts = el('div', 'up-acts');
    const skip = button('chip', t('update.skip'));
    skip.disabled = v.skipped === L.version || !v.newer;
    skip.addEventListener('click', async () => {
      await this.skip();
      this.close();
    });
    const close = button('chip up-close', t('update.close'));
    close.addEventListener('click', () => this.close());
    acts.append(skip, close);
    card.appendChild(acts);
    this.modal.textContent = '';
    this.modal.appendChild(card);
    this.modal.hidden = false;
    setTimeout(() => close.focus({ preventScroll: true }), 30);
  }
}

let one = null;
export function updateUi(opts) {
  if (!one) one = new UpdateUi(opts);
  return one;
}
