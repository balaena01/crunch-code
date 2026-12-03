// Permission modes: how much the agent may do without asking.
//   read  👁 READ ONLY    writes and commands are refused by themselves (AUTO DODGE)
//   ask   🛡 ASK          every write and command waits for you (BOSS ENCOUNTER), the default
//   edit  ✎ AUTO EDIT    file edits go through by themselves; commands still ask
//   full  ⚡ FULL ACCESS  everything goes through by itself (AUTO PARRY), except what a prohibition stops (the warning)
// The chip under the chat input opens PermissionMenu; NEW SESSION shows permSegment.

import { t } from './i18n.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';

export const PERMS = [
  { id: 'read', icon: '👁', label: t('common.perm.read'), help: t('common.perm.read.help') },
  { id: 'ask', icon: '🛡', label: t('common.perm.ask'), help: t('common.perm.ask.help') },
  { id: 'edit', icon: '✎', label: t('common.perm.edit'), help: t('common.perm.edit.help') },
  { id: 'full', icon: '⚡', label: t('common.perm.full'), help: t('common.perm.full.help') },
];

export const permOf = (id) => PERMS.find((p) => p.id === id) || PERMS[1];

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// lift the safety cover over FULL ACCESS: it stays open for a few seconds, then closes again
function liftCover(btn, textEl, restore, text = t('common.perm.coverOpen')) {
  btn.classList.add('cover-open');
  if (textEl) textEl.textContent = text;
  clearTimeout(btn._cover);
  btn._cover = setTimeout(() => {
    btn.classList.remove('cover-open');
    if (textEl) textEl.textContent = restore;
  }, 4000);
}

// the four steps as one row of buttons (NEW SESSION); onPick(id)
export function permSegment(current, onPick) {
  const w = el('div', 'perm-seg');
  for (const p of PERMS) {
    const b = el('button', `perm-${p.id}${p.id === current ? ' on' : ''}`);
    b.type = 'button';
    b.innerHTML = '<i></i><span></span>';
    b.querySelector('i').textContent = p.icon;
    b.querySelector('span').textContent = p.label;
    b.title = p.help;
    b.addEventListener('click', () => {
      // full access sits behind a safety cover: the first press lifts it, the second one picks it
      if (p.id === 'full' && p.id !== current && !b.classList.contains('cover-open')) return liftCover(b, b.querySelector('span'), p.label, t('common.perm.coverShort'));
      onPick(p.id);
    });
    w.appendChild(b);
  }
  return w;
}

// the menu under the chat input; onPick(id)
export class PermissionMenu {
  constructor(root, { anchor, onPick }) {
    Object.assign(this, { root, anchor, onPick });
    closeOnOutside(this);
  }

  get isOpen() {
    return !this.root.hidden;
  }

  // opts.anchor: the button it opens from (default: the chip under the chat input)
  open(session, opts = {}) {
    const cur = (session && session.permission) || 'ask';
    this.root.innerHTML = '';
    const head = el('div', 'mm-head');
    head.innerHTML = `<b>🛡 PERMISSIONS</b><small></small>`;
    head.querySelector('small').textContent = t('common.perm.menuSub');
    this.root.appendChild(head);
    for (const p of PERMS) {
      const row = el('button', `pm-row perm-${p.id}${p.id === cur ? ' on' : ''}`);
      row.type = 'button';
      row.innerHTML = '<span class="mm-check"></span><i class="pm-icon"></i><span class="pm-text"><b></b><small></small></span>';
      row.querySelector('.mm-check').textContent = p.id === cur ? '✓' : '';
      row.querySelector('.pm-icon').textContent = p.icon;
      row.querySelector('b').textContent = p.label;
      row.querySelector('small').textContent = p.help;
      if (p.id === 'full' && p.id !== cur) row.querySelector('b').insertAdjacentHTML('beforeend', ` <em class="pm-cover">${t('common.perm.cover')}</em>`);
      row.addEventListener('click', () => {
        if (p.id === 'full' && p.id !== cur && !row.classList.contains('cover-open')) return liftCover(row, row.querySelector('small'), p.help);
        this.close();
        if (p.id !== cur) this.onPick(p.id);
      });
      this.root.appendChild(row);
    }
    this.root.appendChild(el('div', 'pm-note', t('common.perm.menuNote')));
    showPopover(this, opts.anchor || this.anchor);
    const first = this.root.querySelector('.pm-row.on') || this.root.querySelector('.pm-row');
    if (first) first.focus();
  }

  // refocus: back to the button (Esc); after a pick the caller decides where focus goes
  close(refocus = false) {
    hidePopover(this, refocus);
  }

  toggle(session, opts) {
    if (this.isOpen) this.close();
    else this.open(session, opts);
  }
}
