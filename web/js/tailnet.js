// On-demand Tailnet connection HUD button & modal (PC-only, local loopback only).
// Talks to GET /api/tailnet and POST /api/tailnet (server/routes/tailnet.js, server/tailnet-door.js).
import { api } from './api.js';
import { t } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// Build a clean inline <svg> element from server-generated qrToSvg() output without innerHTML.
function buildQrSvg(rawSvg, altText) {
  if (!rawSvg || typeof rawSvg !== 'string') return null;
  let doc;
  try {
    doc = new DOMParser().parseFromString(rawSvg, 'image/svg+xml');
  } catch {
    return null;
  }
  const src = doc && doc.documentElement;
  if (!src || src.tagName.toLowerCase() !== 'svg') return null;
  const vb = src.getAttribute('viewBox');
  if (!vb) return null;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', vb);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', altText);
  svg.setAttribute('class', 'tn-qr-svg');
  for (const child of src.children) {
    const tag = child.tagName.toLowerCase();
    if (tag === 'rect') {
      const r = document.createElementNS(SVG_NS, 'rect');
      for (const a of ['x', 'y', 'width', 'height', 'fill']) {
        const v = child.getAttribute(a);
        if (v != null) r.setAttribute(a, v);
      }
      svg.appendChild(r);
    } else if (tag === 'path') {
      const p = document.createElementNS(SVG_NS, 'path');
      const d = child.getAttribute('d');
      const fill = child.getAttribute('fill') || '#000';
      if (d) {
        p.setAttribute('d', d);
        p.setAttribute('fill', fill);
        svg.appendChild(p);
      }
    }
  }
  return svg;
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fallback below */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return !!ok;
  } catch {
    return false;
  }
}

function errorText(err) {
  if (!err) return '';
  const code = err.code || '';
  if (code === 'notFound') return t('tailnet.err.notFound');
  if (code === 'notRunning') return t('tailnet.err.notRunning');
  if (code === 'serveConflict') return t('tailnet.err.serveConflict', { dns: err.dns || '', proxy: err.proxy || '' });
  if (code === 'serveFailed') return t('tailnet.err.serveFailed', { detail: err.detail || '?' });
  if (code === 'noIp') return t('tailnet.err.noIp');
  if (code === 'listenFailed') return t('tailnet.err.listenFailed', { detail: err.detail || '?' });
  if (code === 'serveOffFailed') return t('tailnet.err.serveOffFailed', { detail: err.detail || '?' });
  return err.message || t('tailnet.err.generic', { detail: err.detail || '?' });
}

export class TailnetPanel {
  constructor(root, { btn, sfx = null, toast = () => {}, colors = {} } = {}) {
    Object.assign(this, { root, btn, sfx, toast, colors });
    this.isLocal = false;
    this.state = null;
    this.loading = false;
    this.busy = false;
    this.busyDir = null; // 'on' | 'off' | null
    this.error = null;
    this.copyTimer = 0;

    if (this.root) {
      this.root.addEventListener('pointerdown', (e) => {
        if (e.target === this.root) this.close();
      });
      this.root.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.close();
        }
      });
    }
  }

  get isOpen() {
    return !!(this.root && !this.root.hidden);
  }

  setLocal(local) {
    this.isLocal = !!local;
    if (!this.btn) return;
    if (!this.isLocal) {
      this.btn.hidden = true;
      this.close();
      return;
    }
    this.btn.hidden = false;
    this.paintButton();
    this.refresh({ quiet: true });
  }

  paintButton() {
    if (!this.btn) return;
    const open = !!(this.state && this.state.open);
    this.btn.classList.toggle('on', open);
    this.btn.classList.toggle('busy', this.busy);
    this.btn.setAttribute('aria-pressed', open ? 'true' : 'false');
  }

  async open() {
    if (!this.isLocal || !this.root) return;
    this.error = null;
    this.root.hidden = false;
    this.render();
    const card = this.root.querySelector('.tn-card');
    if (card) card.focus({ preventScroll: true });
    await this.refresh({ quiet: false });
  }

  close() {
    if (!this.root) return;
    clearTimeout(this.copyTimer);
    this.root.hidden = true;
  }

  onFeed(ev) {
    if (!this.isLocal) return;
    if (ev && typeof ev.open === 'boolean' && this.btn) {
      this.btn.classList.toggle('on', ev.open);
      this.btn.setAttribute('aria-pressed', ev.open ? 'true' : 'false');
    }
    this.refresh({ quiet: true });
  }

  async refresh({ quiet = false } = {}) {
    if (!this.isLocal) return;
    if (!quiet) {
      this.loading = true;
      this.render();
    }
    try {
      const data = await api('GET', '/api/tailnet');
      this.state = data;
      this.error = null;
      this.paintButton();
    } catch (err) {
      if (err && err.status === 403) {
        this.setLocal(false);
        return;
      }
      if (!quiet) {
        this.error = { code: '', detail: err ? err.message : '', message: err ? err.message : '' };
      }
    } finally {
      this.loading = false;
      if (this.isOpen) this.render();
    }
  }

  async toggle(want) {
    if (!this.isLocal || this.busy) return;
    this.busy = true;
    this.busyDir = want ? 'on' : 'off';
    this.error = null;
    this.paintButton();
    this.render();
    try {
      const data = await api('POST', '/api/tailnet', { enabled: !!want });
      this.state = data;
      this.error = null;
      if (this.sfx && this.sfx.tick) this.sfx.tick();
      this.toast(want ? t('tailnet.toast.on') : t('tailnet.toast.off'), this.colors.mint);
    } catch (err) {
      const body = (err && err.body) || {};
      if (typeof body.open === 'boolean') this.state = body;
      this.error = {
        code: body.errorCode || '',
        dns: body.dns || '',
        proxy: body.conflictProxy || '',
        detail: body.errorDetail || (err ? err.message : ''),
        message: err ? err.message : '',
      };
    } finally {
      this.busy = false;
      this.busyDir = null;
      this.paintButton();
      if (this.isOpen) this.render();
    }
  }

  render() {
    if (!this.root || this.root.hidden) return;
    const st = this.state;
    const open = !!(st && st.open);
    const external = !!(st && st.external);
    const ts = (st && st.tailscale) || null;

    const card = el('div', 'modal-card tn-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'tn-title');
    card.tabIndex = -1;

    // Header
    const head = el('div', 'modal-head tn-head');
    const titleWrap = el('div', 'tn-title-wrap');
    const title = el('b', '', t('tailnet.title'));
    title.id = 'tn-title';
    const badge = el('span', `tn-badge ${open ? 'on' : 'off'}`, open ? t('tailnet.state.on') : t('tailnet.state.off'));
    titleWrap.append(title, badge);
    const closeBtn = el('button', 'chip icon tn-close', '✕');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', t('tailnet.close'));
    closeBtn.addEventListener('click', () => this.close());
    head.append(titleWrap, closeBtn);
    card.appendChild(head);

    // 1-line explanation
    card.appendChild(el('p', 'tn-desc', t('tailnet.desc')));

    // Toggle / control row
    const ctl = el('div', 'tn-ctl');
    if (this.loading && !st) {
      ctl.appendChild(el('span', 'tn-loading', t('tailnet.loading')));
    } else if (!external) {
      const toggleBtn = el('button', `chip tn-toggle ${open ? 'on' : ''}`);
      toggleBtn.type = 'button';
      toggleBtn.disabled = this.busy;
      if (this.busy) {
        const spin = el('span', 'tn-spin', '◌');
        spin.setAttribute('aria-hidden', 'true');
        toggleBtn.append(spin, el('span', '', this.busyDir === 'on' ? t('tailnet.btn.busyOn') : t('tailnet.btn.busyOff')));
      } else {
        toggleBtn.textContent = open ? t('tailnet.btn.off') : t('tailnet.btn.on');
      }
      toggleBtn.addEventListener('click', () => this.toggle(!open));
      ctl.appendChild(toggleBtn);

      if (!open) {
        const refBtn = el('button', 'chip mini tn-refresh', t('tailnet.btn.refresh'));
        refBtn.type = 'button';
        refBtn.disabled = this.busy || this.loading;
        refBtn.addEventListener('click', () => this.refresh({ quiet: false }));
        ctl.appendChild(refBtn);
      }
    }
    if (ctl.childNodes.length) card.appendChild(ctl);

    // Error / actionable status messages
    let shownErr = this.error;
    if (!shownErr && st && !open && !this.loading) {
      if (ts && ts.found === false) shownErr = { code: 'notFound' };
      else if (ts && ts.running === false) shownErr = { code: 'notRunning' };
      else if (st.conflictProxy) shownErr = { code: 'serveConflict', dns: st.dns || '', proxy: st.conflictProxy };
    }
    if (shownErr) {
      const errBox = el('div', 'tn-err', errorText(shownErr));
      errBox.setAttribute('role', 'alert');
      card.appendChild(errBox);
    }

    // Active connection details (URL + Copy + Mode badge + QR SVG)
    if (open && st.url) {
      const active = el('div', 'tn-active');

      const urlRow = el('div', 'tn-url-row');
      const modeBadge = el('span', `tn-mode ${st.mode === 'https' ? 'https' : 'ip'}`, st.mode === 'https' ? t('tailnet.mode.https') : t('tailnet.mode.ip'));
      const link = el('a', 'tn-url', st.url);
      link.href = st.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const copyBtn = el('button', 'chip mini tn-copy', t('tailnet.btn.copy'));
      copyBtn.type = 'button';
      const copyMsg = el('small', 'tn-copy-msg', '');
      copyMsg.setAttribute('role', 'status');
      copyMsg.setAttribute('aria-live', 'polite');
      copyBtn.addEventListener('click', async () => {
        const ok = await copyText(st.url);
        copyMsg.textContent = ok ? t('tailnet.copied') : t('tailnet.copyFail');
        copyMsg.classList.toggle('fail', !ok);
        if (ok) {
          if (this.sfx && this.sfx.tick) this.sfx.tick();
          this.toast(t('tailnet.copied'), this.colors.mint);
        }
        clearTimeout(this.copyTimer);
        this.copyTimer = setTimeout(() => {
          if (copyMsg.isConnected) copyMsg.textContent = '';
        }, 2500);
      });
      urlRow.append(modeBadge, link, copyBtn);
      active.append(urlRow, copyMsg);

      const qrSvg = buildQrSvg(st.qrSvg, t('tailnet.qrAlt'));
      if (qrSvg) {
        const qrWrap = el('div', 'tn-qr-wrap');
        const plate = el('div', 'tn-qr-plate');
        plate.appendChild(qrSvg);
        qrWrap.append(plate, el('small', 'tn-qr-cap', t('tailnet.qrCaption')));
        active.appendChild(qrWrap);
      }

      if (st.httpsHint) {
        active.appendChild(el('p', 'tn-hint', t('tailnet.httpsHint')));
      }
      if (external) {
        active.appendChild(el('p', 'tn-note', t('tailnet.externalNote')));
      }

      card.appendChild(active);
    }

    this.root.textContent = '';
    this.root.appendChild(card);
  }
}
