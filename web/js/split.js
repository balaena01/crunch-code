// The splitter between the LOG and the right column (ARENA, QUEST LOG) on a computer (docs/guide/sessions.md).
//   drag:          a line follows the pointer; the new width applies when the button is let go, so the LOG and the
//                  ARENA are laid out and drawn again once, not on every move. Esc while dragging: no change
//   double-click:  back to the default width (style.css: 44 % on a wide computer, 42 % on a narrow one)
//   keyboard:      Tab to it; ← makes the right column wider, → narrower (24 px; with Shift 96 px); Enter: the default
// The width is kept in this browser (localStorage, px). It is never less than SIDE_MIN for the right column nor
// LOG_MIN for the LOG; when the window gets narrower, the width shown follows those limits and the kept width stays.
// A phone has no splitter (its right column is a page of its own: mobile.js).
import { t } from './i18n.js';

const KEY = 'adhd-herness:sideWidth'; // old app name kept on purpose, like the other keys
// px: the narrow computer layout's own minimum for the right column (style.css), the width where npm run sweep checks
// ARENA, the BOSS cards and the warnings
export const SIDE_MIN = 300;
export const LOG_MIN = 360;
const SIDE_SHARE_MAX = 0.6; // the right column takes at most this share of the row
const STEP = 24;

const readKept = () => {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
};
const writeKept = (v) => {
  try {
    if (v == null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(Math.round(v)));
  } catch {
    /* private mode: only for this page */
  }
};

export class Splitter {
  // grid: main.grid (the LOG and .side in two columns)
  constructor(grid) {
    this.grid = grid;
    this.side = grid && grid.querySelector('.side');
    if (!this.side) return;
    this.kept = readKept();
    const h = document.createElement('div');
    h.className = 'split';
    h.tabIndex = 0;
    h.setAttribute('role', 'separator');
    h.setAttribute('aria-orientation', 'vertical');
    h.setAttribute('aria-label', t('main.split.label'));
    h.title = t('main.split.title');
    this.side.appendChild(h);
    this.handle = h;
    this.ghost = null;
    h.addEventListener('pointerdown', (e) => this.down(e));
    h.addEventListener('dblclick', () => this.reset());
    h.addEventListener('keydown', (e) => this.key(e));
    // the row gets wider or narrower (the window, the narrow ↔ wide layout's padding, the phone ↔ computer switch): the
    // kept width within the limits again. The row's own size, not the window's resize event: the layout classes
    // (mobile.js) may change after that event. Setting the right column's width does not change the row's width
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.fit()).observe(grid);
    else window.addEventListener('resize', () => this.fit());
    this.fit();
  }

  get phone() {
    const cl = document.documentElement.classList;
    return cl.contains('is-mobile') || cl.contains('is-duo');
  }

  // the row's room and the limits for the right column, in px
  bounds() {
    const room = this.grid.clientWidth;
    const gap = parseFloat(getComputedStyle(this.grid).columnGap) || 0;
    const max = Math.max(SIDE_MIN, Math.min(room - gap - LOG_MIN, Math.round((room - gap) * SIDE_SHARE_MAX)));
    return { min: SIDE_MIN, max, gap };
  }

  width() {
    return this.side.getBoundingClientRect().width;
  }

  // show a width (clamped); keep it when asked. null: the default width of style.css
  apply(px, keep) {
    if (px == null) {
      this.grid.classList.remove('side-sized');
      this.grid.style.removeProperty('--side-w');
    } else {
      const b = this.bounds();
      const w = Math.round(Math.min(b.max, Math.max(b.min, px)));
      this.grid.style.setProperty('--side-w', `${w}px`);
      this.grid.classList.add('side-sized');
      if (keep) this.kept = w;
    }
    if (keep) writeKept(px == null ? null : this.kept);
    this.paintAria();
  }

  paintAria() {
    if (this.phone || !this.handle.isConnected) return;
    const b = this.bounds();
    this.handle.setAttribute('aria-valuemin', String(b.min));
    this.handle.setAttribute('aria-valuemax', String(b.max));
    this.handle.setAttribute('aria-valuenow', String(Math.round(this.width())));
  }

  fit() {
    if (this.phone) return;
    if (this.kept != null) this.apply(this.kept, false);
    else this.paintAria();
  }

  // a new width applied: the parts that size themselves on the window's resize event (the BOSS card's "more below"
  // fade) hear it once; the ARENA follows its own canvas size
  settled() {
    window.dispatchEvent(new Event('resize'));
  }

  reset() {
    this.kept = null;
    this.apply(null, true);
    this.settled();
  }

  key(e) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const step = (e.shiftKey ? 4 : 1) * STEP * (e.key === 'ArrowLeft' ? 1 : -1);
      this.apply(this.width() + step, true);
      this.settled();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this.reset();
    }
  }

  // ── dragging: a line where the edge will be, the width when the button is let go ──
  down(e) {
    if (e.button !== 0 || this.phone) return;
    e.preventDefault();
    this.handle.focus({ preventScroll: true });
    this.handle.setPointerCapture(e.pointerId);
    const g = this.grid.getBoundingClientRect();
    const b = this.bounds();
    const ghost = document.createElement('div');
    ghost.className = 'split-ghost';
    ghost.style.top = `${g.top}px`;
    ghost.style.height = `${g.height}px`;
    ghost.appendChild(document.createElement('span'));
    document.body.appendChild(ghost);
    document.body.classList.add('split-dragging');
    this.ghost = ghost;
    // the right column's width for a pointer at x: from the row's right edge to the middle of the gap
    const widthAt = (x) => Math.round(Math.min(b.max, Math.max(b.min, g.right - x - b.gap / 2)));
    let w = Math.round(this.width());
    const show = () => {
      ghost.style.left = `${g.right - w - b.gap / 2 - 1}px`;
      ghost.firstChild.textContent = `${w}px`;
    };
    show();
    let frame = 0;
    const move = (ev) => {
      w = widthAt(ev.clientX);
      if (!frame) frame = requestAnimationFrame(() => ((frame = 0), show()));
    };
    const end = (apply) => {
      this.handle.removeEventListener('pointermove', move);
      this.handle.removeEventListener('pointerup', up);
      this.handle.removeEventListener('pointercancel', cancel);
      this.handle.removeEventListener('keydown', esc);
      if (frame) cancelAnimationFrame(frame);
      ghost.remove();
      document.body.classList.remove('split-dragging');
      this.ghost = null;
      if (apply && Math.abs(w - this.width()) >= 1) {
        this.apply(w, true);
        this.settled();
      }
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const esc = (ev) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    this.handle.addEventListener('pointermove', move);
    this.handle.addEventListener('pointerup', up);
    this.handle.addEventListener('pointercancel', cancel);
    this.handle.addEventListener('keydown', esc);
  }
}
