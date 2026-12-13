import { dragDelta, dragStart } from './look.js';

// Keep the browser's own horizontal scrolling. A separate key also moves to
// the first partially hidden control, including when the keyboard is up.
export function toolPages(app, phone, key, caption, signal) {
  const composer = app.querySelector('.composer');
  const row = composer.querySelector('.input-tools');
  const chips = row.querySelector('#chips');
  let lastTag;
  key.hidden = true;
  composer.append(key);
  const atEnd = () => row.scrollLeft + row.clientWidth >= row.scrollWidth - 2;
  function update() {
    const width = row.clientWidth + (key.hidden ? 0 : key.offsetWidth + 7);
    key.hidden = !phone.matches || !row.clientWidth || row.scrollWidth <= width + 1;
    // TODO tags come first on phones. Reveal the new one even if the user
    // had scrolled to the last tools before opening the list.
    const tag = chips.lastElementChild;
    if (phone.matches && tag !== lastTag && tag?.classList.contains('chip-todo')) {
      row.scrollLeft = Math.max(0,chips.offsetWidth - row.clientWidth);
    }
    lastTag = tag;
    if (key.hidden) return;
    const first = atEnd();
    key.classList.toggle('first', first);
    const name = caption(first ? 'toolsFirst' : 'toolsNext');
    key.title = name;
    key.setAttribute('aria-label', name);
  }
  const sizes = new ResizeObserver(update);
  sizes.observe(row);
  for (const child of row.children) sizes.observe(child);
  row.addEventListener('scroll',update,{signal,passive:true});
  phone.addEventListener('change',update,{signal});
  key.addEventListener('pointerdown', e => e.preventDefault(), {signal});
  key.addEventListener('click', () => {
    let left = 0;
    if (!atEnd()) {
      const r = row.getBoundingClientRect();
      const next = [...row.children].map(b => b.getBoundingClientRect()).find(b => b.right > r.right + 1);
      const delta = next ? next.left - r.left : r.width;
      left = row.scrollLeft + (delta > 2 ? delta : r.width);
    }
    row.scrollTo({left,behavior:'smooth'});
  }, {signal});
  signal.addEventListener('abort', () => {
    sizes.disconnect();
    key.remove();
    row.scrollLeft = 0;
  }, {once:true});
}

// The sheets and the space between them share one canvas. Only a tap may
// select a sheet. In particular, a swipe at either end must not open one.
export function swipePages(canvas, { enabled, preview, turn, signal }) {
  let drag = null, blockClick = false;
  function cancel() {
    const d = drag;
    drag = null;
    if (!d?.active) return;
    if (canvas.hasPointerCapture(d.id)) canvas.releasePointerCapture(d.id);
    preview(0);
  }
  canvas.addEventListener('pointerdown', e => {
    cancel();
    if (!e.isPrimary) return;
    blockClick = false;
    if (e.button || e.pointerType === 'mouse' || !enabled() || window.visualViewport?.scale > 1.01) return;
    drag = { ...dragStart(e), start:e.timeStamp };
  }, {signal});
  canvas.addEventListener('pointermove', e => {
    const d = drag;
    if (d?.id !== e.pointerId) return;
    const {dx,dy} = dragDelta(d,e);
    if (!d.active) {
      if (Math.hypot(dx,dy) < 10) return;
      blockClick = true;
      if (Math.abs(dx) < Math.abs(dy)*1.4 || !enabled()) return cancel();
      d.active = true;
      canvas.setPointerCapture(d.id);
    }
    preview(dx/canvas.clientWidth);
  }, {signal});
  canvas.addEventListener('pointerup', e => {
    const d = drag;
    if (d?.id !== e.pointerId) return;
    const {dx,dy} = dragDelta(d,e);
    const distance = Math.abs(dx);
    const flick = distance > 36 && distance/Math.max(1,e.timeStamp-d.start) > .5;
    if (Math.hypot(dx,dy) >= 10) blockClick = true;
    cancel();
    if (distance >= Math.abs(dy)*1.4 && (flick || distance >= Math.min(110,canvas.clientWidth*.22)) && enabled()) {
      turn(dx<0 ? 1 : -1);
    }
  }, {signal});
  canvas.addEventListener('click', e => {
    if (!blockClick || !e.detail) return;
    blockClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, {capture:true,signal});
  for (const type of ['pointercancel','lostpointercapture']) {
    canvas.addEventListener(type, e => { if (drag?.id === e.pointerId) cancel(); }, {signal});
  }
  window.addEventListener('resize',cancel,{signal});
  window.addEventListener('blur',cancel,{signal});
  signal.addEventListener('abort',cancel,{once:true});
  return cancel;
}

// Board <-> chat <-> shared TODO -> counter. Lock the direction once
// movement starts so dragging back cancels instead of changing routes.
export function swipeLog(panel, { todoPanel, enabled, preview, showTodo, restoreTodo, go, signal }) {
  const skip = 'button, a, input, textarea, select, summary, [contenteditable], [role="button"], pre, .md-code, .md-flow, .md-math.display, .md-table, .tout, .log-media, video';
  const app = document.getElementById('app');
  let drag = null, blockClick = false;

  function reset(accepted = false) {
    const d = drag;
    drag = null;
    if (!d?.active) return;
    app.removeAttribute('data-swiping');
    app.style.removeProperty('--u-drag');
    if (d.panel.hasPointerCapture(d.id)) d.panel.releasePointerCapture(d.id);
    if (d.target === 'todo' && accepted !== true) restoreTodo();
    if (d.scene) preview(0,d.target);
  }

  function down(e) {
    reset();
    blockClick = false;
    const page = e.currentTarget === panel ? 'log' : 'todo';
    if (!enabled(page) || !e.isPrimary || e.pointerType === 'mouse' || e.button !== 0) return;
    const control = e.target.closest(skip);
    if ((control && !control.matches('.ult-current,button.todo-row,.todo-text')) ||
        window.getSelection()?.isCollapsed === false || window.visualViewport?.scale > 1.01) return;
    for (let el = e.target; el && el !== e.currentTarget; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth+1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return;
    }
    drag = { ...dragStart(e), panel:e.currentTarget, page, start:e.timeStamp, active:false };
  }

  function move(e) {
    const d = drag;
    if (!d || d.id !== e.pointerId) return;
    const {dx,dy} = dragDelta(d,e);
    if (!d.active) {
      if (Math.max(Math.abs(dx),Math.abs(dy)) < 10) return;
      if (Math.abs(dx) < Math.abs(dy)*1.4 || !enabled(d.page) || window.getSelection()?.isCollapsed === false) return reset();
      d.direction = Math.sign(dx);
      d.target = d.page === 'todo' ? (dx > 0 ? 'log' : 'desk') : (dx > 0 ? 'board' : 'todo');
      d.scene = d.target === 'desk' || d.target === 'board';
      d.active = blockClick = true;
      d.panel.setPointerCapture(d.id);
      if (d.target === 'todo') showTodo();
      app.dataset.swiping = d.target;
    }
    const travel = Math.max(0,dx*d.direction);
    app.style.setProperty('--u-drag',travel*d.direction+'px');
    if (d.scene) preview(Math.min(1,travel/(innerWidth*.72)),d.target);
  }

  function up(e) {
    const d = drag;
    if (!d || d.id !== e.pointerId) return;
    const {dx,dy} = dragDelta(d,e);
    const travel = dx*d.direction;
    const flick = travel > 36 && travel / Math.max(1,e.timeStamp-d.start) > .5;
    const done = d.active && enabled(d.page) && travel >= Math.abs(dy)*1.4 && (travel >= Math.min(110,innerWidth*.22) || flick);
    reset(done);
    if (done) go(d.target);
  }

  for (const el of [panel,todoPanel]) {
    el.addEventListener('pointerdown',down,{signal});
    el.addEventListener('pointermove',move,{signal});
    el.addEventListener('pointerup',up,{signal});
    el.addEventListener('pointercancel',reset,{signal});
    el.addEventListener('lostpointercapture',e => {
      if (e.target === el && drag?.id === e.pointerId) reset();
    },{signal});
    el.addEventListener('click',e => {
      if (!blockClick || !e.detail) return;
      e.preventDefault();
      e.stopPropagation();
    },{capture:true,signal});
  }
  window.addEventListener('blur',reset,{signal});
  window.addEventListener('resize',reset,{signal});
  signal.addEventListener('abort',reset,{once:true});
  return reset;
}
