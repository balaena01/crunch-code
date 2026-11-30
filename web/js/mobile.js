// Phones: three pages side by side, swiped with the browser's own scroll snapping.
//   MENU (swipe right) ← LOG + input, where you start → STATUS (swipe left): arena, くじら + COMBO, quest log
// The desktop elements are moved into the pages and back again, so nothing is built twice.
// A top bar on the LOG page keeps the essentials in view: the session, its state, the combo,
// a "!" on ☰ when another session needs you, and くじら's face for a moment when something happens.
// The arena is a page away, so a sent prompt points at it ("ARENA ▶", tap or swipe) and a finished turn
// seen from the arena points back ("◀ 結果"). With settings.autoArena the pages turn by themselves.
import { t } from './i18n.js';

const $ = (id) => document.getElementById(id);

export class Mobile {
  constructor({ onLayout } = {}) {
    this.mq = window.matchMedia('(max-width: 760px)');
    this.pager = $('m-pager');
    this.panes = [$('m-menu'), $('m-main'), $('m-side')];
    this.homes = new Map();
    this.cur = 1;
    this.want = 1;
    this.onLayout = onLayout;
    this.popT = 0;
    this.reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!this.pager) return;
    this.hints = {
      arena: this.makeHint('to-arena', $('m-main'), () => this.go(2)),
      result: this.makeHint('to-result', $('m-side'), () => this.go(1)),
    };
    // under the arena: what the AI is doing or saying right now, in one line (tap: the LOG)
    this.tickerEl = document.createElement('button');
    this.tickerEl.type = 'button';
    this.tickerEl.className = 'm-ticker';
    this.tickerEl.hidden = true;
    this.tickerEl.innerHTML = '<i></i><span class="m-ticker-text"></span>';
    this.tickerEl.addEventListener('click', () => this.go(1));
    this.pager.addEventListener('scroll', () => this.onPage(), { passive: true });
    $('m-open-menu').addEventListener('click', () => this.go(0));
    $('m-open-side').addEventListener('click', () => this.go(2));
    $('m-scrim').addEventListener('click', () => this.go(1));
    // picking a session in the menu takes you back to its log
    $('m-menu').addEventListener('click', (e) => {
      if (e.target.closest('.stab:not(.stab-new)')) setTimeout(() => this.go(1), 60);
    });
    this.mq.addEventListener('change', () => this.layout());
    this.layout();
  }

  get on() {
    return document.documentElement.classList.contains('is-mobile');
  }

  park(el, target, before = null) {
    if (!el) return;
    if (!this.homes.has(el)) {
      const ph = document.createComment('home');
      el.parentNode.insertBefore(ph, el);
      this.homes.set(el, ph);
    }
    target.insertBefore(el, before);
  }

  layout() {
    const mobile = this.mq.matches;
    if (mobile === this.on) return;
    const root = document.documentElement;
    if (mobile) {
      root.classList.add('is-mobile');
      const [menu, main, side] = this.panes;
      const q = (s) => document.querySelector(s);
      for (const s of ['.brand', '.hud-dopa', '.hud-level']) this.park(q(s), menu);
      this.park($('sessions'), menu);
      const btns = $('m-menu-btns');
      menu.appendChild(btns);
      for (const id of ['btn-demo', 'btn-shop', 'btn-guild', 'btn-usage', 'btn-sound', 'btn-options']) this.park($(id), btns);
      this.park(q('.log-panel'), main, $('m-scrim'));
      this.park(q('.composer'), main, $('m-scrim'));
      // the composer's buttons get the whole width under the input and SEND (two rows at most, no sideways scroll)
      this.park(q('.input-tools'), q('.composer'));
      this.park(q('.arena-panel'), side, $('m-row'));
      if (this.tickerEl) side.insertBefore(this.tickerEl, $('m-row'));
      this.park($('kujira'), $('m-row'));
      this.park($('combo-box'), $('m-row'));
      this.park(q('.quest-panel'), side);
      this.cur = -1;
      requestAnimationFrame(() => {
        this.go(this.want, false);
        this.onPage();
        if (this.onLayout) this.onLayout();
      });
    } else {
      root.classList.remove('is-mobile');
      for (const [el, ph] of this.homes) {
        ph.parentNode.insertBefore(el, ph);
        ph.remove();
      }
      this.homes.clear();
      requestAnimationFrame(() => this.onLayout && this.onLayout());
    }
  }

  makeHint(cls, pane, onTap) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `m-hint ${cls}`;
    b.hidden = true;
    b.innerHTML = '<b></b><small></small>';
    b.addEventListener('click', () => {
      const running = this.running;
      this.hideHints();
      this.running = running;
      this.back = null; // you chose this page: a BOSS answered later does not take you away from it
      onTap();
    });
    pane.appendChild(b);
    return b;
  }

  showHint(kind) {
    const b = this.hints && this.hints[kind];
    if (!b) return;
    b.querySelector('b').textContent = t(kind === 'arena' ? 'main.m.toArena' : 'main.m.toResult');
    b.querySelector('small').textContent = t(kind === 'arena' ? 'main.m.toArenaSub' : 'main.m.toResultSub');
    b.classList.remove('calm');
    b.hidden = false;
    clearTimeout(b.calmT);
    b.calmT = setTimeout(() => b.classList.add('calm'), 6000); // stays, but quietly
  }

  hideHints() {
    this.running = false;
    if (!this.hints) return;
    for (const b of Object.values(this.hints)) b.hidden = true;
  }

  // you sent a prompt (or a studio action) in the session on screen
  turnStarted({ auto = false } = {}) {
    if (!this.on) return;
    this.autoMoved = false;
    this.running = true;
    if (this.hints) this.hints.result.hidden = true;
    if ((this.cur === -1 ? this.want : this.cur) !== 1) return;
    if (auto) {
      clearTimeout(this.autoT);
      this.autoT = setTimeout(() => {
        if (this.cur !== 1) return;
        this.autoMoved = true;
        this.back = null;
        this.go(2);
      }, 700); // a moment to see the prompt land in the LOG
    } else this.showHint('arena');
  }

  // it ended: from the arena, point back at the LOG (or go back, if the arena was reached by itself)
  turnEnded({ auto = false } = {}) {
    this.running = false;
    if (!this.on) return;
    if (this.hints) this.hints.arena.hidden = true;
    clearTimeout(this.autoT);
    if (this.cur !== 2) return;
    if (auto && this.autoMoved) {
      this.autoT = setTimeout(() => this.cur === 2 && this.go(1), 2200); // after the win (or the fall)
    } else this.showHint('result');
    this.autoMoved = false;
  }

  // icon + one line (`done`: the turn is over, shown quieter); null hides it
  ticker(icon, text, { done = false } = {}) {
    const el = this.tickerEl;
    if (!el) return;
    if (text == null) {
      el.hidden = true;
      return;
    }
    el.querySelector('i').textContent = icon;
    const span = el.querySelector('.m-ticker-text');
    if (span.textContent !== text) {
      span.textContent = text;
      span.scrollLeft = 0;
    }
    el.classList.toggle('done', done);
    el.hidden = false;
  }

  go(i, smooth = true) {
    if (!this.on) return;
    const p = this.panes[i];
    this.pager.scrollTo({ left: p.offsetLeft - this.pager.offsetLeft, behavior: smooth && !this.reduce ? 'smooth' : 'auto' });
  }

  onPage() {
    const x = this.pager.scrollLeft;
    const off = (p) => Math.abs(p.offsetLeft - this.pager.offsetLeft - x);
    let best = 0;
    this.panes.forEach((p, i) => {
      if (off(p) < off(this.panes[best])) best = i;
    });
    if (best === this.cur) return;
    this.cur = best;
    [...$('m-dots').children].forEach((d, i) => d.classList.toggle('on', i === best));
    $('m-main').classList.toggle('dim', best === 0);
    if (best === 2) this.hideFace();
    if (this.hints) {
      if (best === 2) this.hints.arena.hidden = true;
      if (best === 1) this.hints.result.hidden = true;
      if (best === 1 && this.reHint && this.running) this.showHint('arena');
      if (best === 1) this.reHint = false;
    }
  }

  // the bar on the LOG page, read from the session tabs the menu already shows
  sync({ combo = 0 } = {}) {
    if (!this.on) return;
    const active = document.querySelector('#sessions .stab.active');
    const title = active ? (active.querySelector('.stab-title') || {}).textContent || '' : '';
    const act = active ? (active.querySelector('.stab-act') || {}).textContent || '' : '';
    const need = !!(active && active.dataset.state === 'blocked');
    const t = $('m-title');
    if (t.textContent !== title) t.textContent = title;
    const st = $('m-st');
    const stText = need ? `! ${act}` : act;
    if (st.textContent !== stText) st.textContent = stText;
    st.classList.toggle('need', need);
    const others = document.querySelectorAll('#sessions .stab[data-state="blocked"]:not(.active)').length;
    const badge = $('m-badge');
    badge.hidden = !others;
    if (others) badge.textContent = others > 1 ? String(others) : '!';
    const c = combo ? `${combo} COMBO` : '';
    if ($('m-combo').textContent !== c) $('m-combo').textContent = c;
  }

  // a BOSS needs an answer: on a phone it waits on the STATUS page, so go there (and back afterwards)
  showStatus() {
    if (!this.on || this.cur === 2) return;
    this.back = this.cur;
    this.go(2);
  }

  restore() {
    const back = this.back;
    this.back = null;
    if (this.autoMoved && this.running) return; // the arena was where this turn was going anyway
    if (this.on && back != null && this.cur === 2) {
      this.go(back);
      if (back === 1 && this.running) this.reHint = true; // shown again once the LOG is back in view
    }
  }

  // くじら's face slides into the bar for a moment (not while the STATUS page, where she sits, is open)
  popFace() {
    if (!this.on || this.cur === 2) return;
    const el = $('m-face');
    el.classList.add('show');
    clearTimeout(this.popT);
    this.popT = setTimeout(() => el.classList.remove('show'), 2600);
  }

  hideFace() {
    clearTimeout(this.popT);
    $('m-face').classList.remove('show');
  }
}
