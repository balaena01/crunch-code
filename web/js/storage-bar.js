// A low free space on the page (server/storage.js; docs/guide/storage.md):
//   state(s)  what the server says (GET /api/storage/status when the page opens, 'storage' events): a bar while a
//             drive that holds the data folder or the temp folder has less free space than the line of OPTIONS → DATA
// The bar: "C: has 3.2 GB free (less than 5 GB)" · [What can be deleted] (OPTIONS → DATA) · × (hides it on this page
// until another drive gets low). fmtBytes: the sizes as the storage rows of OPTIONS → DATA write them.
import { api } from './api.js';
import { t } from './i18n.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// 0 B · 512 KB · 87 MB · 2.4 GB (1024-based, like Explorer)
export function fmtBytes(n) {
  const b = Math.max(0, Number(n) || 0);
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

export class StorageBar {
  // onOpen(): OPTIONS → DATA (its STORAGE rows)
  constructor({ onOpen = () => {} } = {}) {
    this.onOpen = onOpen;
    this.hidden = ''; // the drives hidden with × on this page
    this.bar = el('div', 'dk-bar');
    this.bar.hidden = true;
    this.bar.setAttribute('role', 'status');
    this.bar.setAttribute('aria-live', 'polite');
    document.body.appendChild(this.bar);
    api('GET', '/api/storage/status')
      .then((s) => this.state(s))
      .catch(() => {});
  }

  state(s) {
    const low = (s && Array.isArray(s.low) && s.low) || [];
    const key = low.join(',');
    if (!low.length) this.hidden = '';
    if (!low.length || key === this.hidden) {
      this.bar.hidden = true;
      return;
    }
    const drives = (s.drives || []).filter((d) => low.includes(d.drive));
    const text = drives.map((d) => t('opt.storage.bar', { drive: d.drive, free: fmtBytes(d.free), limit: s.threshold })).join(' · ');
    const see = el('button', 'chip mini dk-btn', t('opt.storage.barSee'));
    see.type = 'button';
    see.addEventListener('click', () => this.onOpen());
    const x = el('button', 'chip mini dk-x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', t('opt.storage.barHide'));
    x.title = t('opt.storage.barHide');
    x.addEventListener('click', () => {
      this.hidden = key;
      this.bar.hidden = true;
    });
    this.bar.replaceChildren(el('span', 'dk-ic', '!'), el('span', 'dk-text', text), see, x);
    this.bar.hidden = false;
  }
}
