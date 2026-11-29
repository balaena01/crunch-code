// Menus that open from a button (⚔ PARTY, 🛡 permissions, 🤖 model, 📁 folder…).
//   - placed right next to the button that opened them: above it when the button sits low (the
//     chips under the chat input), below it otherwise; lined up with the button's edge and kept
//     on screen. They grow out of the button and follow it if the window changes size.
//   - one open at a time: opening a menu closes the one that was open
//   - the button looks pressed while its menu is open (aria-expanded too)
//   - keys: ↑ ↓ Home End move between the rows, Esc closes and goes back to the button,
//     Tab out of the menu closes it
// Menus live in <body> while open, so no panel's filter or transform can shift them.

const GAP = 8;
const EDGE = 8;
let current = null; // the menu object that is open: { root, close(), ... }

// where a box w×h goes next to the rect `a`, inside `b` (both {left, top, right, bottom}).
// → { left, top (when below) | bottom (distance from b.bottom, when above), maxHeight, above, originX }
export function placeNear(a, w, h, b, { gap = GAP, edge = EDGE } = {}) {
  const roomAbove = a.top - b.top - gap - edge;
  const roomBelow = b.bottom - a.bottom - gap - edge;
  const above = h > roomBelow && roomAbove > roomBelow;
  const maxHeight = Math.max(120, Math.floor(above ? roomAbove : roomBelow));
  // start at the button's left edge; if that runs off the right side, end at its right edge
  let left = a.left;
  if (left + w > b.right - edge) left = a.right - w;
  left = Math.max(b.left + edge, Math.min(b.right - edge - w, left));
  const originX = Math.round(Math.max(0, Math.min(w, a.left + (a.right - a.left) / 2 - left)));
  return above ? { left, bottom: b.bottom - a.top + gap, maxHeight, above, originX } : { left, top: a.bottom + gap, maxHeight, above, originX };
}

function place(menu) {
  const { root, popAnchor: anchor } = menu;
  if (!anchor || !anchor.isConnected || root.hidden) return;
  const a = anchor.getBoundingClientRect();
  root.style.maxHeight = '';
  const w = root.offsetWidth;
  const h = root.scrollHeight;
  const p = placeNear(a, w, h, { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });
  Object.assign(root.style, {
    left: `${Math.round(p.left)}px`,
    top: p.above ? 'auto' : `${Math.round(p.top)}px`,
    bottom: p.above ? `${Math.round(p.bottom)}px` : 'auto',
    right: 'auto',
    maxHeight: `${p.maxHeight}px`,
    transformOrigin: `${p.originX}px ${p.above ? '100%' : '0'}`,
  });
  root.classList.toggle('pop-above', p.above);
}

function rows(root) {
  return [...root.querySelectorAll('button:not([disabled]), [role="menuitem"]:not([aria-disabled="true"])')].filter((n) => n.offsetParent !== null);
}

function wire(menu) {
  if (menu.popWired) return;
  menu.popWired = true;
  const { root } = menu;
  root.classList.add('pop');
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      menu.close(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    if (e.target.closest && e.target.closest('select, input, textarea')) return; // they use the arrows themselves
    const list = rows(root);
    if (!list.length) return;
    e.preventDefault();
    const i = list.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
    list[i < 0 && e.key === 'ArrowUp' ? list.length - 1 : next].focus();
  });
  // Tab (or a click) that moves focus somewhere else closes the menu
  root.addEventListener('focusout', (e) => {
    const to = e.relatedTarget;
    if (!to || root.contains(to) || (menu.popAnchor && menu.popAnchor.contains(to))) return;
    menu.close(false);
  });
  menu.popResize = new ResizeObserver(() => place(menu));
}

// call at the end of a menu's open(): anchor = the button it opens from
export function showPopover(menu, anchor) {
  wire(menu);
  if (current && current !== menu) current.close(false);
  if (menu.popAnchor && menu.popAnchor !== anchor) setPressed(menu.popAnchor, false);
  current = menu;
  menu.popAnchor = anchor;
  const { root } = menu;
  if (root.parentElement !== document.body) document.body.appendChild(root);
  root.hidden = false;
  setPressed(anchor, true);
  place(menu);
  menu.popResize.observe(root);
  if (!menu.popOnResize) {
    menu.popOnResize = () => place(menu);
    window.addEventListener('resize', menu.popOnResize);
  }
}

// call from a menu's close(): refocus = go back to the button (Esc), otherwise focus is left to
// the caller (after a pick, main.js puts it back in the chat input)
export function hidePopover(menu, refocus = false) {
  const { root } = menu;
  const wasOpen = !root.hidden;
  root.hidden = true;
  if (menu.popResize) menu.popResize.disconnect();
  if (menu.popOnResize) {
    window.removeEventListener('resize', menu.popOnResize);
    menu.popOnResize = null;
  }
  if (current === menu) current = null;
  const anchor = menu.popAnchor;
  if (anchor) setPressed(anchor, false);
  if (wasOpen && refocus && anchor && anchor.isConnected) anchor.focus();
}

// a click outside the menu and its button closes it (menus call this once in their constructor)
export function closeOnOutside(menu) {
  document.addEventListener('pointerdown', (e) => {
    if (menu.root.hidden || menu.root.contains(e.target)) return;
    if (menu.popAnchor && menu.popAnchor.contains(e.target)) return;
    menu.close(false);
  });
}

function setPressed(btn, on) {
  btn.classList.toggle('pop-open', on);
  btn.setAttribute('aria-expanded', on ? 'true' : 'false');
  if (!btn.hasAttribute('aria-haspopup')) btn.setAttribute('aria-haspopup', 'menu');
}

export const openPopover = () => current;
