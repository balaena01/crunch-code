// A new version of Crunch Code on the page (server/update.js; docs/guide/start.md):
//   state(v)  what the server says (GET /api/update, 'update' events): a bar at the top while v.show
//   open()    the screen with what changed and how to update (the bar's button, OPTIONS → DATA's "show")
// The bar: "New version vX.Y.Z is out" · [What changed · how to update] · [Don't tell me about this version] · ×
// ("don't tell me" is kept on the server, for every page, until a newer version comes; × hides it on this page).
// One instance for the page: updateUi(opts) makes it the first time (main.js), then returns it (settings.js).
import { api } from './api.js';
import { t, lang } from './i18n.js';

const RELEASES_FALLBACK_URL = 'https://github.com/balaena01/crunch-code/releases';
const ACTIVE_PHASES = new Set(['downloading', 'verifying', 'waiting', 'launching']);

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
    this.local = false;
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
    if (typeof v.local === 'boolean') this.local = v.local;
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

  async startInstall(when = 'idle') {
    const v = this.v;
    if (!v || !v.latest) return;
    try {
      this.state(await api('POST', '/api/update/install', { when }));
      if (!this.isOpen) this.open();
    } catch (err) {
      this.toast(err.message);
    }
  }

  async cancelInstall() {
    try {
      this.state(await api('DELETE', '/api/update/install'));
    } catch (err) {
      this.toast(err.message);
    }
  }

  installErrorText(inst) {
    if (!inst) return '';
    if (inst.whyKey === 'hashMismatch') return t('update.errHash');
    if (inst.whyKey === 'download') return t('update.errDownload', { why: inst.why || '' });
    if (inst.whyKey === 'write') return t('update.errWrite', { why: inst.why || '' });
    return t('update.errOther', { why: inst.why || '' });
  }

  drawBar() {
    const v = this.v;
    const inst = v && v.install && ACTIVE_PHASES.has(v.install.phase) ? v.install : null;
    const on = !!inst || !!(v && v.show && v.latest && v.latest.version !== this.hidden);
    this.bar.hidden = !on;
    if (!on) return;
    this.bar.textContent = '';
    if (inst) {
      const tag = el('b', 'up-tag', 'UPD');
      let label = t('update.barDownloading', { version: inst.version });
      if (inst.phase === 'verifying') label = t('update.barVerifying');
      else if (inst.phase === 'waiting') label = t('update.barWaiting', { count: inst.runningCount || 0 });
      else if (inst.phase === 'launching') label = t('update.barLaunching');
      const text = el('span', 'up-text', label);
      const see = button('up-btn up-see', t('update.see'));
      see.addEventListener('click', () => this.open());
      this.bar.append(tag, text, see);
      if (this.local && inst.phase !== 'launching') {
        const cancel = button('up-btn', t('update.installCancel'));
        cancel.addEventListener('click', () => this.cancelInstall());
        this.bar.appendChild(cancel);
      }
      return;
    }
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
    if (v.mode === 'desktop' && v.canInstall && this.local) {
      const install = button('up-btn up-install', t('update.installBtn'));
      install.addEventListener('click', () => this.startInstall('idle'));
      this.bar.append(tag, text, install, see, skip, x);
    } else {
      this.bar.append(tag, text, see, skip, x);
    }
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
    const wasOpen = this.isOpen;
    // how to update: desktop (.exe) in-app verified installer OR git pull + server restart
    card.appendChild(el('p', 'up-h', t('update.how')));
    if (v.mode === 'desktop') {
      const releaseHref = L.url || RELEASES_FALLBACK_URL;
      const makeReleaseLink = () => {
        const a = el('a', 'up-link', t('update.desktopOpenRelease'));
        a.href = releaseHref;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        return a;
      };
      if (!this.local) {
        card.appendChild(el('p', 'up-none', t('update.desktopLocalOnly')));
        card.appendChild(makeReleaseLink());
      } else if (!v.canInstall) {
        card.appendChild(el('p', 'up-none', t('update.desktopFallback')));
        card.appendChild(makeReleaseLink());
      } else {
        card.appendChild(el('p', 'up-none', t('update.desktopHow')));
        const inst = v.install;
        if (inst && ACTIVE_PHASES.has(inst.phase)) {
          let msg = t('update.phaseDownloading', { version: inst.version });
          if (inst.phase === 'verifying') msg = t('update.phaseVerifying');
          else if (inst.phase === 'waiting') msg = t('update.phaseWaiting', { count: inst.runningCount || 0 });
          else if (inst.phase === 'launching') msg = t('update.phaseLaunching');
          card.appendChild(el('p', 'up-status', msg));
          if (inst.phase !== 'launching') {
            const row = el('div', 'up-acts-in up-desk-acts');
            if (inst.phase === 'waiting') {
              const force = button('chip up-install-primary', t('update.installForce'));
              force.addEventListener('click', () => this.startInstall('now'));
              row.appendChild(force);
            }
            const cancel = button('chip', t('update.installCancel'));
            cancel.addEventListener('click', () => this.cancelInstall());
            row.appendChild(cancel);
            card.appendChild(row);
          }
        } else {
          if (inst && inst.phase === 'failed') {
            const errBox = el('div', 'up-err');
            errBox.appendChild(el('p', '', this.installErrorText(inst)));
            errBox.appendChild(makeReleaseLink());
            card.appendChild(errBox);
          }
          const row = el('div', 'up-acts-in up-desk-acts');
          const go = button(
            'chip up-install-primary',
            inst && inst.phase === 'failed' ? t('update.installRetry') : t('update.installNow', { version: L.version }),
          );
          go.addEventListener('click', () => this.startInstall('idle'));
          row.appendChild(go);
          card.appendChild(row);
          card.appendChild(el('p', 'up-none', t('update.desktopWaitNote')));
        }
      }
    } else {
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
    }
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
    if (!wasOpen) setTimeout(() => close.focus({ preventScroll: true }), 30);
  }
}

let one = null;
export function updateUi(opts) {
  if (!one) one = new UpdateUi(opts);
  return one;
}
