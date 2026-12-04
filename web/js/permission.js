// Permission modes: how much the agent may do without asking.
//   read  👁 READ ONLY    writes and commands are refused by themselves (AUTO DODGE)
//   ask   🛡 ASK          every write and command waits for you (BOSS ENCOUNTER), the default
//   edit  ✎ AUTO EDIT    file edits and read-only commands go through by themselves; other commands still ask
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

// The safety cover over FULL ACCESS: the first press (click, tap, Enter or Space) lifts it, the second one picks full
// access. While it is lifted the button says so in words: what the next press does and in how many seconds the cover
// closes again (a countdown, and a red bar along its bottom edge that runs out), and its frame pulses (still with
// less motion: the OS setting or FX: CALM). After COVER_MS without a second press it closes and says what it said
// before. The button keeps the focus, so a second Enter picks it.
export const COVER_MS = 6000;
// opts: { short: the words on a small button (NEW SESSION) instead of the sentence, on(open, seconds): told each
// second while it is lifted and once when it closes }
function liftCover(btn, textEl, restore, opts = {}) {
  const end = Date.now() + COVER_MS;
  const secs = () => Math.max(1, Math.ceil((end - Date.now()) / 1000));
  btn.classList.add('cover-open');
  let bar = btn.querySelector('.perm-cover-bar');
  if (!bar) {
    bar = el('i', 'perm-cover-bar');
    bar.setAttribute('aria-hidden', 'true');
    btn.appendChild(bar);
  }
  bar.style.animationDuration = `${COVER_MS}ms`;
  bar.classList.remove('run');
  void bar.offsetWidth; // the bar starts again from full
  bar.classList.add('run');
  btn.setAttribute('aria-label', t('common.perm.coverOpen', { s: Math.round(COVER_MS / 1000) }));
  let shown = 0;
  const say = () => {
    const s = secs();
    if (s === shown || !btn.isConnected) return;
    shown = s;
    if (textEl) textEl.textContent = opts.short || t('common.perm.coverOpen', { s });
    if (opts.on) opts.on(true, s);
  };
  say();
  clearInterval(btn._coverTick);
  btn._coverTick = setInterval(say, 200);
  clearTimeout(btn._cover);
  btn._cover = setTimeout(() => {
    clearInterval(btn._coverTick);
    btn.classList.remove('cover-open');
    bar.classList.remove('run');
    btn.removeAttribute('aria-label');
    if (!btn.isConnected) return;
    if (textEl) textEl.textContent = restore;
    if (opts.on) opts.on(false, 0);
  }, COVER_MS);
}
const coverDone = (btn) => {
  clearInterval(btn._coverTick);
  clearTimeout(btn._cover);
};

// the four steps as one row of buttons (NEW SESSION); onPick(id). onCover(open, seconds): the lifted cover's words
// for a line under the row (the button itself is too small for them)
export function permSegment(current, onPick, { onCover = null } = {}) {
  const w = el('div', 'perm-seg');
  for (const p of PERMS) {
    const b = el('button', `perm-${p.id}${p.id === current ? ' on' : ''}`);
    b.type = 'button';
    b.innerHTML = '<i></i><span></span>';
    b.querySelector('i').textContent = p.icon;
    b.querySelector('span').textContent = p.label;
    b.title = p.id === 'full' && p.id !== current ? `${p.help} · ${t('common.perm.cover')}` : p.help;
    b.addEventListener('click', () => {
      // full access sits behind a safety cover: the first press lifts it, the second one picks it
      if (p.id === 'full' && p.id !== current && !b.classList.contains('cover-open')) return liftCover(b, b.querySelector('span'), p.label, { short: t('common.perm.coverShort'), on: onCover });
      coverDone(b);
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
      if (p.id === 'full' && p.id !== cur) {
        const badge = el('em', 'pm-cover', t('common.perm.cover'));
        row.querySelector('b').append(' ', badge);
      }
      row.addEventListener('click', () => {
        if (p.id === 'full' && p.id !== cur && !row.classList.contains('cover-open')) {
          const badge = row.querySelector('.pm-cover');
          return liftCover(row, row.querySelector('small'), p.help, { on: (open) => badge && (badge.textContent = t(open ? 'common.perm.coverLifted' : 'common.perm.cover')) });
        }
        coverDone(row);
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
