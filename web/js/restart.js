// The server's own restart on the page (server/restart.js; docs/guide/start.md):
//   open()      the confirming screen (OPTIONS → DATA): the running sessions, "when every running session has ended"
//               (the default) or "now" (their turns stop and come back as interrupted)
//   state(v)    what the server says (server.restart events, GET /api/server): a bar at the top while it waits (with
//               "take back"), then while the new server starts; the "restarting" screen while it hands over; a red
//               bar with the reason and the end of the log when it failed (the server running now goes on)
// While it restarts the page asks GET /api/server until the boot id changes, then reloads itself.
import { api } from './api.js';
import { t } from './i18n.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

export class RestartUi {
  // toast(text, colour?)
  constructor({ toast = () => {} } = {}) {
    this.toast = toast;
    this.bootId = null;
    this.polling = false;
    this.modal = el('div', 'modal rs-modal');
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
    this.bar = el('div', 'rs-bar');
    this.bar.hidden = true;
    this.bar.setAttribute('role', 'status');
    this.bar.setAttribute('aria-live', 'polite');
    document.body.appendChild(this.bar);
    this.over = el('div', 'rs-over');
    this.over.hidden = true;
    this.over.setAttribute('role', 'alert');
    this.over.append(el('b', 'rs-over-title', t('restart.restarting')), el('p', 'rs-over-sub', t('restart.restartingSub')));
    document.body.appendChild(this.over);
  }

  get isOpen() {
    return !this.modal.hidden;
  }

  // the page's server (its boot id), and a restart that already waits
  async init() {
    try {
      const v = await api('GET', '/api/server');
      this.bootId = v.bootId;
      this.state(v);
    } catch {
      /* an older server: no restart */
    }
  }

  close() {
    this.modal.hidden = true;
  }

  async open() {
    let v;
    try {
      v = await api('GET', '/api/server');
    } catch (err) {
      this.toast(t('restart.failedSend', { error: err.message }));
      return;
    }
    if (!this.bootId) this.bootId = v.bootId;
    const card = el('div', 'modal-card rs-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'rs-title');
    const head = el('div', 'modal-head');
    const title = el('b', '', t('restart.title'));
    title.id = 'rs-title';
    head.appendChild(title);
    card.appendChild(head);
    card.appendChild(el('p', 'rs-about', t('restart.about')));
    const running = Array.isArray(v.running) ? v.running : [];
    if (running.length) {
      card.appendChild(el('p', 'rs-h', t('restart.running', { n: running.length })));
      const list = el('ul', 'rs-list');
      for (const x of running) list.appendChild(el('li', '', `#${x.seq} ${x.title}`));
      card.appendChild(list);
    } else card.appendChild(el('p', 'rs-h', t('restart.none')));
    const group = el('div', 'rs-radios');
    group.setAttribute('role', 'radiogroup');
    const radio = (value, label, help, on) => {
      const l = el('label', 'rs-radio');
      const r = el('input');
      r.type = 'radio';
      r.name = 'rs-when';
      r.value = value;
      r.checked = on;
      const text = el('span', 'rs-radio-text');
      text.append(el('b', '', label), el('small', '', help));
      l.append(r, text);
      group.appendChild(l);
      return r;
    };
    radio('idle', t('restart.idle'), t('restart.idleHelp'), true);
    radio('now', t('restart.now'), t('restart.nowHelp'), false);
    card.appendChild(group);
    const err = el('p', 'rs-err');
    err.hidden = true;
    card.appendChild(err);
    const acts = el('div', 'rs-acts');
    const cancel = el('button', 'chip', t('restart.cancel'));
    cancel.type = 'button';
    cancel.addEventListener('click', () => this.close());
    const go = el('button', 'chip rs-go', t('restart.go'));
    go.type = 'button';
    go.addEventListener('click', async () => {
      const when = (group.querySelector('input:checked') || {}).value || 'idle';
      go.disabled = true;
      try {
        const r = await api('POST', '/api/server/restart', { when });
        this.close();
        this.state(r);
      } catch (e) {
        err.hidden = false;
        err.textContent = t('restart.failedSend', { error: e.message });
        go.disabled = false;
      }
    });
    acts.append(cancel, go);
    card.appendChild(acts);
    this.modal.textContent = '';
    this.modal.appendChild(card);
    this.modal.hidden = false;
    setTimeout(() => go.focus({ preventScroll: true }), 30);
  }

  // what the server says: { bootId, restart: { phase, when, by, after?, why?, log? } | null, running }
  state(v) {
    if (!v) return;
    if (v.bootId && this.bootId && v.bootId !== this.bootId) return this.reload(); // a new server already
    const r = v.restart;
    const n = Array.isArray(v.running) ? v.running.length : 0;
    if (!r) {
      this.bar.hidden = true;
      this.over.hidden = true;
      return;
    }
    this.bar.className = `rs-bar ${r.phase}`;
    this.bar.textContent = '';
    if (r.phase === 'waiting') {
      this.over.hidden = true;
      const gmOnly = r.by === 'gm' && (n === 0 || (n === 1 && v.running[0].kind === 'gm')); // the one running turn is GameMaster's own, not another session's
      const text = r.when === 'now' ? (r.by === 'gm' ? t('restart.waitGm') : t('restart.waitNow')) : gmOnly ? t('restart.waitGm') : t('restart.wait', { n });
      this.bar.append(el('span', 'rs-ic', '⟳'), el('span', 'rs-text', `${text}${r.by === 'gm' ? ` ${t('restart.byGm')}` : ''}`));
      const undo = el('button', 'rs-btn', t('restart.undo'));
      undo.type = 'button';
      undo.addEventListener('click', () => this.cancel());
      this.bar.appendChild(undo);
      this.bar.hidden = false;
      return;
    }
    if (r.phase === 'failed') {
      this.over.hidden = true;
      this.polling = false;
      const why = ['ended', 'noAsk', 'noAnswer', 'spawn'].includes(r.whyKey) ? t(`restart.why.${r.whyKey}`, { detail: r.detail || '' }) : r.why || '?';
      this.bar.append(el('span', 'rs-ic', '✕'), el('span', 'rs-text', t('restart.failed', { why })));
      if (r.log) {
        const more = el('details', 'rs-log');
        more.append(el('summary', '', t('restart.log')), el('pre', '', r.log));
        this.bar.appendChild(more);
      }
      const close = el('button', 'rs-btn', t('restart.close'));
      close.type = 'button';
      close.addEventListener('click', () => this.cancel());
      this.bar.appendChild(close);
      this.bar.hidden = false;
      return;
    }
    // starting: the new server loads (the page still works); handing / waitNew: the old one lets go of the port
    if (r.phase === 'starting') {
      this.bar.append(el('span', 'rs-ic', '⟳'), el('span', 'rs-text', t('restart.starting')));
      this.bar.hidden = false;
    } else {
      this.bar.hidden = true;
      this.over.hidden = false;
    }
    this.poll();
  }

  async cancel() {
    try {
      this.state(await api('DELETE', '/api/server/restart'));
    } catch (e) {
      this.toast(t('restart.failedSend', { error: e.message }));
    }
  }

  // until the boot id changes (then reload) or the restart failed (then its bar); the server may not answer for a
  // moment in between
  async poll() {
    if (this.polling) return;
    this.polling = true;
    while (this.polling) {
      await new Promise((r) => setTimeout(r, 700));
      let v = null;
      try {
        v = await api('GET', '/api/server');
      } catch {
        v = null;
      }
      if (!v) {
        this.bar.hidden = true;
        this.over.hidden = false; // (the old server let go of the port: the new one is coming)
        continue;
      }
      if (v.bootId !== this.bootId) return this.reload();
      if (!v.restart || v.restart.phase === 'failed' || v.restart.phase === 'waiting') {
        this.polling = false;
        this.state(v);
        return;
      }
    }
  }

  reload() {
    this.polling = false;
    this.over.hidden = false;
    location.reload();
  }
}
