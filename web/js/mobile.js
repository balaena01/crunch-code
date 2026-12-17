// Phones: three pages side by side, turned by a swipe (below: "turning the pages"; moved with transforms, not scrolled).
//   MENU (swipe right) ← LOG + input, where you start → STATUS (swipe left): くじら + COMBO, quest log, and the
//   arena at the bottom, where the thumb reaches (side by side when the phone is held sideways, style.css)
// The desktop elements are moved into the pages and back again, so nothing is built twice.
// Which layout:
//   DUO:    a touch foldable / small tablet (pointer: coarse, 600–1100px wide, 500px+ tall) → two panes (LOG + ARENA)
//           with the session MENU as an overlay drawer swiped from either edge (html.is-duo).
//   PHONE:  under 700px wide, or under 500px tall on a touch screen (a phone held sideways) → 3 swipe pages (html.is-mobile).
//   NARROW: a non-touch computer under 1100px wide → tighter computer layout (html.is-narrow).
//   WIDE:   otherwise the full computer layout.
// A top bar on the LOG page keeps the essentials in view: the session, its state, the combo,
// a "!" next to ☰ when another session waits for an answer (xboss.js: it opens the BOSS QUEUE), and くじら's face
// for a moment when something happens.
// The arena is a page away, so a sent prompt points at it ("ARENA ▶", tap or swipe) and a finished turn
// seen from the arena points back ("◀ 結果"). With settings.autoArena the pages turn by themselves.
// The pages go round: a swipe left on STATUS brings the MENU in from the right, a swipe right on the MENU brings
// STATUS in from the left. The Cr is on the LOG bar and the STATUS page too (celebrate.js hudFrame).
import { t } from './i18n.js';

const $ = (id) => document.getElementById(id);
const TURN_MS = 280; // a page turn from one page to the next (a shorter way takes less)
const FLICK = 0.15; // px per ms: a swipe this fast turns the page however short it was (from FLICK_MIN px on)
const FLICK_MIN = 16;
const DRAG = 8; // px the finger moves before the swipe counts (sideways: the pages; up or down: the page's scroll)
const DUO_DRAG = 12; // px before a duo edge/pane swipe grabs the drawer (keeps taps and vertical scroll clean)
const DUO_ARENA_HOLD_MS = 250; // after holding on ARENA this long, sideways motion stays hold-repeat instead of opening MENU

export class Mobile {
  constructor({ onLayout, onSwipeStart } = {}) {
    this.mqDuo = window.matchMedia('(pointer: coarse) and (min-width: 600px) and (max-width: 1100px) and (min-height: 500px)');
    this.mq = window.matchMedia('(max-width: 699px), (max-height: 499px) and (pointer: coarse)');
    this.mqNarrow = window.matchMedia('(max-width: 1100px)');
    this.mode = 'wide';
    this.pager = $('m-pager');
    this.dScrim = $('d-scrim');
    this.panes = [$('m-menu'), $('m-main'), $('m-side')];
    this.homes = new Map();
    this.cur = 1;
    this.want = 1;
    this.onLayout = onLayout;
    this.onSwipeStart = onSwipeStart;
    this.popT = 0;
    this.pendingLayout = false;
    this.duoMenu = null; // null | 'left' | 'right'
    this.duoSide = 'left';
    this.duoX = 0; // 0 (closed) .. 1 (open)
    this.duoAnim = 0;
    this.duoDrag = null;
    this.reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!this.pager) return;
    // a page off screen gets .m-off: its endless animations (the session list's scan light, the spinners) wait
    // until it shows again (style.css). The scan light moves a background, which the browser works out on the main
    // thread on every frame, seen or not: while an AI worked, that alone had the phone make 60 frames a second
    // (the screen taken 1 px narrower on each side: a page resting next to the screen touches its edge, and touching
    // counts as intersecting)
    if (typeof IntersectionObserver === 'function') {
      const seen = new IntersectionObserver(
        (list) => {
          for (const e of list) e.target.classList.toggle('m-off', !e.isIntersecting);
        },
        { rootMargin: '0px -1px 0px -1px' },
      );
      for (const p of this.panes) if (p) seen.observe(p);
    }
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
    // turning the pages (see below): the finger, and a trackpad's sideways swipe on a narrow computer window
    this.x = 0;
    this.W = 0;
    this.w = [0, 0, 0];
    this.menuEnd = false;
    this.anim = 0;
    this.drag = null;
    this._phoneTouchBound = false;
    this._phoneTS = (e) => this.touchStart(e);
    this._phoneTM = (e) => this.touchMove(e);
    this._phoneTE = (e) => this.touchEnd(e);
    this._phoneTC = (e) => this.touchEnd(e, true);
    this._duoTouchBound = false;
    this._duoTS = (e) => this.duoTouchStart(e);
    this._duoTM = (e) => this.duoTouchMove(e);
    this._duoTE = (e) => this.duoTouchEnd(e);
    this._duoTC = (e) => this.duoTouchEnd(e, true);
    this.pager.addEventListener('wheel', (e) => this.wheel(e), { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.duo || !this.duoMenu) return;
      if (document.querySelector('.modal:not([hidden]), .lightbox')) return;
      e.preventDefault();
      e.stopPropagation();
      this.closeDuoMenu();
    });
    window.addEventListener('resize', () => {
      this.keepTopSoon();
      if (this.duo && !this.duoDrag) {
        this.stopDuoAnim();
        this.placeDuo();
      }
      if (!this.on || this.drag) return;
      this.stop();
      this.measure();
      this.x = this.restX(this.cur);
      this.place();
    });
    // the document back at its top (keepTop): after the phone is turned, after the keyboard has gone, and whenever
    // Safari has moved it. iOS gives a turned screen its final size late, so it is looked at again a moment after
    window.addEventListener('orientationchange', () => this.keepTopSoon());
    if (window.screen && screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', () => this.keepTopSoon());
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => this.keepTopSoon());
    window.addEventListener('scroll', () => this.keepTopSoon(), { passive: true });
    // (only after a moment: during focusout the next field, if any, has no focus yet)
    document.addEventListener('focusout', () => {
      this.keepTopSoon(false);
      if (this.pendingLayout) {
        clearTimeout(this.pendingLayoutT);
        this.pendingLayoutT = setTimeout(() => {
          if (!this.isEditing() && this.pendingLayout) {
            this.pendingLayout = false;
            this.layout();
          }
        }, 120);
      }
    });
    // for the scripts that look at each page (scripts/sweep.mjs, readme-shots.mjs): this page, at once
    this.pager.goPage = (i) => this.go(i, false);
    this.pager.openDuoMenu = (side = 'left', smooth = false) => this.openDuoMenu(side, smooth);
    this.pager.closeDuoMenu = (smooth = false) => this.closeDuoMenu(smooth);
    $('m-open-menu').addEventListener('click', () => (this.duo ? this.openDuoMenu('left') : this.go(0)));
    if ($('d-open-menu-r')) $('d-open-menu-r').addEventListener('click', () => this.duo && this.openDuoMenu('right'));
    if ($('d-open-menu-top-r')) $('d-open-menu-top-r').addEventListener('click', () => this.duo && this.openDuoMenu('right'));
    if (this.dScrim) this.dScrim.addEventListener('click', () => this.duo && this.closeDuoMenu());
    $('m-open-side').addEventListener('click', () => this.go(2));
    $('m-scrim').addEventListener('click', () => this.go(1));
    // the MENU came in from the right: STATUS peeks on its left, dimmed; a tap there goes back to it
    const scrim = $('m-scrim').cloneNode(false);
    scrim.removeAttribute('id');
    scrim.setAttribute('aria-label', t('html.m.closeMenu'));
    scrim.addEventListener('click', () => this.go(2));
    $('m-side').appendChild(scrim);
    // picking a session in the menu takes you back to its log; GameMaster's own tab too, once it exists (before, it
    // opens its start screen and stays, as "+" does; a long press opens its menu: sessions.js stops that click)
    $('m-menu').addEventListener('click', (e) => {
      if (e.target.closest('.stab:not(.stab-new), .gmaster-tab:not(.none)')) {
        // a page turn asked for in these 60 ms (go, openDuoMenu, closeDuoMenu) cancels this one
        this.clearMenuReturn();
        this.menuReturn = setTimeout(() => {
          this.menuReturn = 0;
          if (this.duo) this.closeDuoMenu();
          else this.go(1);
        }, 60);
      } else if (this.duo && e.target.closest('#m-menu-btns button:not(#btn-sound)')) {
        this.closeDuoMenu(false);
      }
    });
    this.mqDuo.addEventListener('change', () => this.layout());
    this.mq.addEventListener('change', () => this.layout());
    this.mqNarrow.addEventListener('change', () => this.layout());
    this.layout();
  }

  get on() {
    return document.documentElement.classList.contains('is-mobile');
  }

  get duo() {
    return document.documentElement.classList.contains('is-duo');
  }

  get touch() {
    return this.on || this.duo;
  }

  clearMenuReturn() {
    clearTimeout(this.menuReturn);
    this.menuReturn = 0;
  }

  isEditing() {
    const a = document.activeElement;
    return !!(a && (a.isContentEditable || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/i.test(a.type))));
  }

  // On a phone or open foldable the document itself never scrolls (html and body: overflow hidden; the pages and their lists do).
  // iPhone Safari can still leave it scrolled: turned to landscape and back, the screen stays moved up by some px,
  // and overflow hidden gives no way to scroll it back by hand. So it is put back at the top: now, and again after
  // the sizes have settled. Not while a text field is focused (Safari scrolls the document to keep the field above
  // the keyboard; the focusout after typing puts it back) and not while the page is pinch-zoomed
  keepTop() {
    if (!this.touch) return;
    if (this.isEditing()) return;
    if (window.visualViewport && window.visualViewport.scale > 1.01) return;
    const root = document.scrollingElement || document.documentElement;
    if (window.scrollY || root.scrollTop || document.body.scrollTop || window.scrollX) window.scrollTo(0, 0);
    if (document.body.scrollTop) document.body.scrollTop = 0;
    // the pager is overflow: clip; a Safari without clip (before 16) takes the overflow: hidden under it, which a
    // script can scroll
    if (this.pager.scrollTop) this.pager.scrollTop = 0;
  }

  keepTopSoon(now = true) {
    if (!this.touch) return;
    if (now) this.keepTop();
    clearTimeout(this.topT);
    this.topT = setTimeout(() => {
      this.keepTop();
      this.topT = setTimeout(() => this.keepTop(), 500);
    }, 150);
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

  syncPhoneTouch(on) {
    const want = !!on && !!this.pager;
    if (want === this._phoneTouchBound) return;
    this._phoneTouchBound = want;
    if (want) {
      this.pager.addEventListener('touchstart', this._phoneTS, { passive: true });
      // not passive: a sideways swipe takes the touch (preventDefault), so the page under it does not scroll too
      this.pager.addEventListener('touchmove', this._phoneTM, { passive: false });
      this.pager.addEventListener('touchend', this._phoneTE, { passive: true });
      this.pager.addEventListener('touchcancel', this._phoneTC, { passive: true });
    } else if (this.pager) {
      this.pager.removeEventListener('touchstart', this._phoneTS);
      this.pager.removeEventListener('touchmove', this._phoneTM);
      this.pager.removeEventListener('touchend', this._phoneTE);
      this.pager.removeEventListener('touchcancel', this._phoneTC);
    }
  }

  syncDuoTouch(on) {
    const want = !!on;
    if (want === this._duoTouchBound) return;
    this._duoTouchBound = want;
    if (want) {
      // duo mode: swipe from left pane rightward → MENU from left, from right pane leftward → MENU from right
      document.addEventListener('touchstart', this._duoTS, { passive: true });
      document.addEventListener('touchmove', this._duoTM, { passive: false });
      document.addEventListener('touchend', this._duoTE, { passive: true });
      document.addEventListener('touchcancel', this._duoTC, { passive: true });
    } else {
      document.removeEventListener('touchstart', this._duoTS);
      document.removeEventListener('touchmove', this._duoTM);
      document.removeEventListener('touchend', this._duoTE);
      document.removeEventListener('touchcancel', this._duoTC);
    }
  }

  layout() {
    const mode = this.mqDuo.matches ? 'duo' : this.mq.matches ? 'phone' : this.mqNarrow.matches ? 'narrow' : 'wide';
    if (mode === this.mode) {
      this.pendingLayout = false;
      return;
    }
    // do not flip between duo and phone while the soft keyboard shrinks the viewport during text entry
    if (((this.mode === 'duo' && mode === 'phone') || (this.mode === 'phone' && mode === 'duo')) && this.isEditing()) {
      this.pendingLayout = true;
      return;
    }
    this.pendingLayout = false;
    const root = document.documentElement;
    // back to the computer layout first, then into the new one
    root.classList.remove('is-mobile', 'is-duo', 'is-narrow');
    // the pages where CSS puts them (turning moves them with transforms)
    this.stop();
    this.stopDuoAnim();
    this.duoMenu = null;
    this.duoX = 0;
    this.duoDrag = null;
    this.pager.classList.remove('duo-open', 'duo-right');
    if (this.dScrim) {
      this.dScrim.style.opacity = '';
      this.dScrim.style.pointerEvents = '';
    }
    for (const p of this.panes) {
      p.style.transform = '';
      p.classList.remove('m-off');
    }
    for (const [el, ph] of this.homes) {
      ph.parentNode.insertBefore(el, ph);
      ph.remove();
    }
    this.homes.clear();
    this.mode = mode;
    this.syncPhoneTouch(mode === 'phone');
    this.syncDuoTouch(mode === 'duo');
    const q = (s) => document.querySelector(s);
    if (mode === 'phone') {
      root.classList.add('is-mobile');
      const [menu, main, side] = this.panes;
      for (const s of ['.brand', '.hud-dopa', '.hud-level']) this.park(q(s), menu);
      this.park($('sessions'), menu);
      const btns = $('m-menu-btns');
      menu.appendChild(btns);
      for (const id of ['btn-shop', 'btn-records', 'btn-guild', 'btn-usage', 'btn-sound', 'hud-options']) this.park($(id), btns);
      this.park(q('.log-panel'), main, $('m-scrim'));
      this.park(q('.composer'), main, $('m-scrim'));
      // the composer's buttons get the whole width under the input and SEND (two rows at most, no sideways scroll)
      this.park(q('.input-tools'), q('.composer'));
      // STATUS, top to bottom: くじら + COMBO, the quest log, the one-line ticker, the arena (nearest the thumb)
      this.park($('kujira'), $('m-row'));
      this.park($('combo-box'), $('m-row'));
      this.park(q('.quest-panel'), side);
      if (this.tickerEl) side.appendChild(this.tickerEl);
      this.park(q('.arena-panel'), side);
      this.cur = -1;
      requestAnimationFrame(() => {
        this.go(this.want, false);
        if (this.onLayout) this.onLayout();
      });
    } else if (mode === 'duo') {
      root.classList.add('is-duo');
      const menu = this.panes[0];
      for (const s of ['.brand', '.hud-dopa', '.hud-level']) this.park(q(s), menu);
      this.park($('sessions'), menu);
      const btns = $('m-menu-btns');
      menu.appendChild(btns);
      for (const id of ['btn-shop', 'btn-records', 'btn-guild', 'btn-usage', 'btn-sound', 'hud-options']) this.park($(id), btns);
      const duoLog = $('duo-log');
      this.park(q('.m-top'), duoLog);
      this.park(q('.log-panel'), duoLog);
      this.park(q('.composer'), duoLog);
      this.park(q('.input-tools'), q('.composer'));
      this.park($('kujira'), $('side-row'));
      this.park($('combo-box'), $('side-row'));
      this.placeDuo();
      requestAnimationFrame(() => this.onLayout && this.onLayout());
    } else {
      if (mode === 'narrow') {
        root.classList.add('is-narrow');
        this.park($('kujira'), $('side-row'));
        this.park($('combo-box'), $('side-row'));
        // the composer's buttons get their own row under the input and SEND, the full width (style.css)
        this.park(q('.input-tools'), q('.composer'));
      }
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
      // The user can open a game during the turn or during the result.
      this.autoT = setTimeout(() => {
        if (!this.on || this.cur !== 2) return;
        if (this.panes[2].querySelector('.cz-panel:not([hidden])')) this.showHint('result');
        else this.go(1);
      }, 2200);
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
    // (no scrollLeft reset: a long line slides by transform (marquee.js), and setting scrollLeft laid the page out)
    if (span.textContent !== text) span.textContent = text;
    el.classList.toggle('done', done);
    el.hidden = false;
  }

  // ── turning the pages ──
  // The three pages are boxes moved with transforms, not a strip the browser scrolls and snaps (its snapping fought
  // the pages going round: a short quick swipe across the MENU could spring back). The page in view (cur) has its
  // left edge at this.x on the screen; the page before it sits right on its left, the page after it right on its
  // right: MENU → LOG → STATUS → MENU … A finger moves them; when it lifts, its speed and its way pick the page:
  // faster than FLICK turns the page however short the swipe, else a quarter of the screen does. That page becomes
  // the page in view at once and slides to its place (TURN_MS at most, less for a shorter way), so a next swipe,
  // however soon, finds a page on both sides and goes on from where the pages are (nothing jumps). Up and down
  // swipes stay the browser's (the LOG's scroll); a sideways swipe on something that scrolls sideways (a code block)
  // scrolls it while it can. Every move tells main.js (a 'scroll' event on the pager: arena.checkSeen)
  go(i, smooth = true) {
    this.clearMenuReturn();
    if (!this.on) return;
    if (this.cur < 0) {
      this.measure();
      this.setCur(i);
      this.x = this.restX(i);
      this.place();
      return;
    }
    this.turn(i, smooth);
  }

  next(i) {
    return (i + 1) % 3;
  }

  prev(i) {
    return (i + 2) % 3;
  }

  measure() {
    this.W = this.pager.clientWidth || window.innerWidth;
    this.w = this.panes.map((p) => p.offsetWidth || this.W);
  }

  // where page i rests in view: its left edge at 0. The MENU (86% of the screen): at 0 when it came in from the left
  // (the LOG peeks on its right), with its right edge at the screen's when it came in from the right (STATUS peeks)
  restX(i) {
    return i === 0 && this.menuEnd ? this.W - this.w[0] : 0;
  }

  // the pages where this.x says. recenter (a drag): the page over the middle of the screen becomes the page in view,
  // so a long drag goes on through the pages
  place({ recenter = false } = {}) {
    for (let k = 0; recenter && k < 3; k++) {
      const c = this.cur;
      if (this.x + this.w[c] < this.W / 2) {
        this.x += this.w[c];
        this.setCur(this.next(c), 'next');
      } else if (this.x > this.W / 2) {
        this.x -= this.w[this.prev(c)];
        this.setCur(this.prev(c), 'prev');
      } else break;
    }
    const c = this.cur;
    const left = [0, 0, 0];
    left[c] = this.x;
    left[this.next(c)] = this.x + this.w[c];
    left[this.prev(c)] = this.x - this.w[this.prev(c)];
    for (let i = 0; i < 3; i++) {
      // at rest at 0: no transform (a transform would make the page the box that position: fixed menus in it use)
      const tf = Math.abs(left[i]) < 0.5 ? '' : `translate3d(${Math.round(left[i] * 10) / 10}px, 0, 0)`;
      if (this.panes[i].style.transform !== tf) this.panes[i].style.transform = tf;
    }
    this.shade(left[0]);
    this.pager.dispatchEvent(new Event('scroll'));
  }

  // to page `to` (in a ring of three every page is next to the page in view) from where the pages are now
  turn(to, smooth = true) {
    this.stop();
    if (!this.W) this.measure();
    const c = this.cur;
    if (to !== c) {
      if (to === this.next(c)) {
        this.x += this.w[c];
        this.setCur(to, 'next');
      } else {
        this.x -= this.w[to];
        this.setCur(to, 'prev');
      }
    }
    const goal = this.restX(to);
    if (!smooth || this.reduce || Math.abs(goal - this.x) < 0.5) {
      this.x = goal;
      this.place();
      return;
    }
    const from = this.x;
    const ms = Math.max(120, Math.min(TURN_MS, (Math.abs(goal - from) / this.W) * TURN_MS * 1.2));
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      this.x = from + (goal - from) * (1 - Math.pow(1 - k, 3));
      this.place();
      this.anim = k < 1 ? requestAnimationFrame(step) : 0;
    };
    this.anim = requestAnimationFrame(step);
  }

  stop() {
    if (this.anim) cancelAnimationFrame(this.anim);
    this.anim = 0;
  }

  touchStart(e) {
    if (document.documentElement.hasAttribute('data-tavern')) return;
    this.drag = null;
    if (!this.on || e.touches.length !== 1) return;
    const p = e.touches[0];
    // pts: where the finger was, and when (from the touch on: a short quick swipe may bring only one or two moves,
    // a busy page gets them merged)
    // (one clock for all of them: performance.now; an event's timeStamp may come from another one)
    this.drag = { x0: p.clientX, y0: p.clientY, lastX: p.clientX, mode: null, start: this.cur, pts: [[p.clientX, performance.now()]], target: e.target };
  }

  touchMove(e) {
    const d = this.drag;
    if (!d || e.touches.length !== 1) return;
    const p = e.touches[0];
    if (!d.mode) {
      const dx = p.clientX - d.x0;
      const dy = p.clientY - d.y0;
      if (Math.abs(dx) < DRAG && Math.abs(dy) < DRAG) return;
      d.mode = Math.abs(dx) > Math.abs(dy) && !this.innerTakes(d.target, dx) ? 'side' : 'other';
      if (d.mode !== 'side') {
        this.drag = null;
        return;
      }
      // the pages may still be sliding from the last swipe: they stop where they are, and follow the finger from there
      this.stop();
      this.measure();
      d.start = this.cur;
      d.lastX = p.clientX;
    }
    if (d.mode !== 'side') return;
    if (e.cancelable) e.preventDefault();
    const dx = p.clientX - d.lastX;
    d.lastX = p.clientX;
    d.pts.push([p.clientX, performance.now()]);
    if (d.pts.length > 12) d.pts.shift();
    this.x += dx;
    this.place({ recenter: true });
  }

  touchEnd(e, cancelled = false) {
    const d = this.drag;
    this.drag = null;
    if (!d || d.mode !== 'side') return;
    const last = d.pts[d.pts.length - 1];
    const total = last[0] - d.x0; // the whole way the finger went (< 0: to the left, the page after comes in)
    // its speed (px per ms) over its last 100 ms, or over the whole swipe when that is all there is
    let first = d.pts.find((q) => last[1] - q[1] <= 100);
    if (!first || last[1] - first[1] < 8) first = d.pts[0];
    const v = last[1] > first[1] ? (last[0] - first[0]) / (last[1] - first[1]) : 0;
    let way = 0; // -1: the page after (swiped left), 1: the page before
    if (!cancelled) {
      if (Math.abs(v) > FLICK && Math.abs(total) >= FLICK_MIN && Math.sign(v) === Math.sign(total)) way = v < 0 ? -1 : 1;
      else if (Math.abs(total) > this.W / 4) way = total < 0 ? -1 : 1;
    }
    // from the page the swipe began on; a drag over more than a page ends on the page over the middle
    let to = way < 0 ? this.next(d.start) : way > 0 ? this.prev(d.start) : d.start;
    if (Math.abs(total) > this.W * 0.9) to = way < 0 && this.x < this.restX(this.cur) ? this.next(this.cur) : way > 0 && this.x > this.restX(this.cur) ? this.prev(this.cur) : this.cur;
    this.turn(to);
  }

  // does something under the finger scroll sideways that way (a code block, a long command)? It takes the swipe
  innerTakes(el, dx) {
    for (let n = el; n && n !== this.pager; n = n.parentElement) {
      if (n.nodeType !== 1 || n.scrollWidth <= n.clientWidth + 1) continue;
      const ox = getComputedStyle(n).overflowX;
      if (ox !== 'auto' && ox !== 'scroll') continue;
      if (dx < 0 && n.scrollLeft < n.scrollWidth - n.clientWidth - 1) return true;
      if (dx > 0 && n.scrollLeft > 0) return true;
    }
    return false;
  }

  // a trackpad's sideways swipe (a narrow computer window in the phone layout): one page per swipe
  wheel(e) {
    if (document.documentElement.hasAttribute('data-tavern')) return;
    if (!this.on || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    const now = performance.now();
    if (now - (this.wheelAt || 0) > 300) this.wheelSum = 0;
    this.wheelAt = now;
    if (now < (this.wheelHold || 0)) return;
    this.wheelSum = (this.wheelSum || 0) + e.deltaX;
    if (Math.abs(this.wheelSum) < 40) return;
    this.turn(this.wheelSum > 0 ? this.next(this.cur) : this.prev(this.cur));
    this.wheelSum = 0;
    this.wheelHold = now + 450;
  }

  // the shade over the page that peeks next to the MENU: as dark as the MENU's share of the screen (full while the
  // MENU is open, none once it has left), so a page that comes in from behind the MENU is never dark
  shade(menuLeft) {
    const w = this.w[0] || 1;
    const seen = Math.max(0, Math.min(menuLeft + w, this.W) - Math.max(menuLeft, 0));
    const f = Math.min(1, seen / w);
    const v = f < 0.01 ? '0' : f.toFixed(2);
    if (v === this.shadeV) return;
    this.shadeV = v;
    for (const p of [this.panes[1], this.panes[2]]) p.style.setProperty('--menu', v);
  }

  // the page in view is page i now (how: 'next' / 'prev', the way it came in: the MENU from the right rests by its
  // right edge)
  setCur(i, how = null) {
    if (i === 0 && how) this.menuEnd = how === 'next';
    if (i === this.cur) return;
    const best = i;
    this.cur = best;
    [...$('m-dots').children].forEach((d, i) => d.classList.toggle('on', i === best));
    // the MENU open: the page that peeks next to it takes a tap (back to it); how dark it is: shade()
    $('m-main').classList.toggle('dim', best === 0);
    $('m-side').classList.toggle('dim', best === 0);
    if (best === 2) this.hideFace();
    if (this.hints) {
      if (best === 2) this.hints.arena.hidden = true;
      if (best === 1) this.hints.result.hidden = true;
      if (best === 1 && this.reHint && this.running) this.showHint('arena');
      if (best === 1) this.reHint = false;
    }
  }

  // ── duo mode (html.is-duo): MENU overlay drawer swiped from either side ──
  duoMenuWidth() {
    const m = this.panes[0];
    return (m && m.offsetWidth) || Math.min(360, Math.round(window.innerWidth * 0.46));
  }

  stopDuoAnim() {
    if (this.duoAnim) cancelAnimationFrame(this.duoAnim);
    this.duoAnim = 0;
  }

  placeDuo() {
    if (!this.duo) return;
    const m = this.panes[0];
    const p = Math.max(0, Math.min(1, this.duoX));
    const right = this.duoSide === 'right';
    const active = p > 0.001 || !!this.duoDrag || !!this.duoAnim;
    this.pager.classList.toggle('duo-open', active);
    this.pager.classList.toggle('duo-right', right);
    if (m) {
      const mw = this.duoMenuWidth();
      const tx = right ? (1 - p) * mw : (p - 1) * mw;
      m.style.transform = Math.abs(tx) < 0.5 ? '' : `translate3d(${Math.round(tx * 10) / 10}px, 0, 0)`;
    }
    if (this.dScrim) {
      this.dScrim.style.opacity = p < 0.005 ? '0' : p.toFixed(2);
      this.dScrim.style.pointerEvents = p > 0.02 ? 'auto' : 'none';
    }
  }

  animateDuo(goal, smooth = true) {
    this.stopDuoAnim();
    const from = this.duoX;
    if (!smooth || this.reduce || Math.abs(goal - from) < 0.005) {
      this.duoX = goal;
      this.duoMenu = goal >= 0.5 ? this.duoSide : null;
      this.placeDuo();
      return;
    }
    const ms = Math.max(110, Math.min(TURN_MS, Math.abs(goal - from) * TURN_MS * 1.1));
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      this.duoX = from + (goal - from) * (1 - Math.pow(1 - k, 3));
      this.placeDuo();
      if (k < 1) this.duoAnim = requestAnimationFrame(step);
      else {
        this.duoAnim = 0;
        this.duoMenu = goal >= 0.5 ? this.duoSide : null;
        this.placeDuo();
      }
    };
    this.duoAnim = requestAnimationFrame(step);
  }

  openDuoMenu(side = 'left', smooth = true) {
    this.clearMenuReturn();
    if (!this.duo) return;
    const next = side === 'right' ? 'right' : 'left';
    if (this.duoSide !== next && this.duoX < 0.01) this.duoSide = next;
    else if (this.duoSide !== next) {
      this.stopDuoAnim();
      this.duoX = 0;
      this.duoSide = next;
    }
    this.duoMenu = this.duoSide;
    this.pager.classList.add('duo-open');
    this.pager.classList.toggle('duo-right', this.duoSide === 'right');
    this.animateDuo(1, smooth);
  }

  closeDuoMenu(smooth = true) {
    this.clearMenuReturn();
    if (!this.duo) return;
    this.duoMenu = null;
    this.animateDuo(0, smooth);
  }

  duoBlockedOverlay() {
    return !!document.querySelector('.modal:not([hidden]), .hz-card, .lightbox, .diff-panel:not([hidden]), .model-menu:not([hidden]), #worker-log:not([hidden])');
  }

  duoTouchStart(e) {
    if (document.documentElement.hasAttribute('data-tavern')) return;
    this.duoDrag = null;
    if (!this.duo || e.touches.length !== 1) return;
    const open = !!this.duoMenu;
    if (!open && this.duoBlockedOverlay()) return;
    const target = e.target;
    if (!open && target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const p = e.touches[0];
    const now = performance.now();
    this.duoDrag = {
      x0: p.clientX,
      y0: p.clientY,
      lastX: p.clientX,
      t0: now,
      mode: null,
      side: open ? this.duoMenu : null,
      startOpen: open,
      mw: 0,
      target,
      pts: [[p.clientX, now]],
    };
  }

  duoTouchMove(e) {
    const d = this.duoDrag;
    if (!d || !this.duo || e.touches.length !== 1) return;
    const p = e.touches[0];
    if (!d.mode) {
      const dx = p.clientX - d.x0;
      const dy = p.clientY - d.y0;
      if (Math.abs(dx) < DUO_DRAG && Math.abs(dy) < DUO_DRAG) return;
      if (Math.abs(dx) <= Math.abs(dy) * 1.25) {
        this.duoDrag = null;
        return;
      }
      if (this.innerTakes(d.target, dx)) {
        this.duoDrag = null;
        return;
      }
      if (!d.startOpen && d.target && d.target.closest && d.target.closest('.arena-panel') && performance.now() - d.t0 > DUO_ARENA_HOLD_MS) {
        this.duoDrag = null;
        return;
      }
      if (d.startOpen) {
        // close only when swiping back toward the edge the drawer came from
        const closing = (d.side === 'left' && dx < 0) || (d.side === 'right' && dx > 0);
        if (!closing) {
          this.duoDrag = null;
          return;
        }
      } else {
        const W = window.innerWidth || 1;
        // accept swipes starting inside the pane (not just 0..24px) so iOS Safari back/forward edge gestures do not steal them
        if (dx > 0 && d.x0 <= W * 0.65) d.side = 'left';
        else if (dx < 0 && d.x0 >= W * 0.35) d.side = 'right';
        else {
          this.duoDrag = null;
          return;
        }
      }
      d.mode = 'duo';
      this.stopDuoAnim();
      if (this.onSwipeStart) this.onSwipeStart();
      this.duoSide = d.side;
      this.pager.classList.add('duo-open');
      this.pager.classList.toggle('duo-right', d.side === 'right');
      d.mw = this.duoMenuWidth();
      d.lastX = p.clientX;
    }
    if (d.mode !== 'duo') return;
    if (e.cancelable) e.preventDefault();
    const step = p.clientX - d.lastX;
    d.lastX = p.clientX;
    const now = performance.now();
    d.pts.push([p.clientX, now]);
    if (d.pts.length > 12) d.pts.shift();
    const dir = d.side === 'left' ? 1 : -1;
    this.duoX = Math.max(0, Math.min(1, this.duoX + (dir * step) / (d.mw || 320)));
    this.placeDuo();
  }

  duoTouchEnd(e, cancelled = false) {
    const d = this.duoDrag;
    this.duoDrag = null;
    if (!d || d.mode !== 'duo') return;
    if (cancelled) {
      // Safari edge navigation or system gesture took over: snap cleanly back to prior state
      this.animateDuo(d.startOpen ? 1 : 0, false);
      return;
    }
    const last = d.pts[d.pts.length - 1];
    const total = last[0] - d.x0;
    let first = d.pts.find((q) => last[1] - q[1] <= 100);
    if (!first || last[1] - first[1] < 8) first = d.pts[0];
    const v = last[1] > first[1] ? (last[0] - first[0]) / (last[1] - first[1]) : 0;
    const dir = d.side === 'left' ? 1 : -1;
    const vDir = v * dir;
    const tDir = total * dir;
    let open = this.duoX >= 0.32;
    if (vDir > FLICK && tDir >= FLICK_MIN) open = true;
    else if (vDir < -FLICK && tDir <= -FLICK_MIN) open = false;
    this.animateDuo(open ? 1 : 0, true);
  }

  // the bar on the LOG page, read from the session tabs the menu already shows
  sync({ combo = 0 } = {}) {
    if (!this.touch) return;
    // (GameMaster's own tab is not a .stab: sessions.js renderGm)
    const active = document.querySelector('#sessions .stab.active') || document.querySelector('#sessions .gmaster-tab.active');
    const title = active ? (active.querySelector('.stab-title, .gmaster-body b') || {}).textContent || '' : '';
    const act = active ? (active.querySelector('.stab-act, .gmaster-act') || {}).textContent || '' : '';
    const need = !!(active && active.dataset.state === 'blocked');
    const t = $('m-title');
    if (t.textContent !== title) t.textContent = title;
    const st = $('m-st');
    const stText = need ? `! ${act}` : act;
    if (st.textContent !== stText) st.textContent = stText;
    st.classList.toggle('need', need);
    // (the "!" for other sessions is its own button next to ☰: xboss.js, the BOSS QUEUE)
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
