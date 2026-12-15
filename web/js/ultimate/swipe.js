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

// The canvas also handles clicks and long presses. Lock the axis once,
// and suppress the compatibility click even when the swipe was cancelled.
export function swipeBoard(canvas,{active,enabled,scroll,resume,signal}) {
  let drag=null,blockClick=false,frame=0;
  function cancel() {
    cancelAnimationFrame(frame);
    const d=drag;
    drag=null;
    if (d && canvas.hasPointerCapture(d.id)) canvas.releasePointerCapture(d.id);
  }
  canvas.addEventListener('pointerdown',e=>{
    cancel();
    blockClick=false;
    if (!active()) return;
    // Outside presses close a popover later in this same event. They
    // must not also select a slip or move the board underneath it.
    if (!e.isPrimary || !enabled() || window.visualViewport?.scale>1.01) {
      blockClick=true;
      return;
    }
    if (e.button) return;
    drag={...dragStart(e),last:0,at:e.timeStamp,touch:e.pointerType!=='mouse'};
  },{signal});
  canvas.addEventListener('pointermove',e=>{
    const d=drag;
    if (d?.id!==e.pointerId) return;
    const {dx,dy}=dragDelta(d,e);
    if (!d.axis) {
      if (Math.hypot(dx,dy)<10) return;
      blockClick=true;
      d.axis=d.touch && dx<0 && -dx>Math.abs(dy)*1.8 ? 'back' : 'scroll';
      canvas.setPointerCapture(d.id);
    }
    if (!enabled()) return cancel();
    if (d.axis==='back') {
      if (Math.abs(dy)>Math.max(22,-dx*.55)) cancel();
      return;
    }
    const delta=d.last-dy;
    d.speed=delta/Math.max(12,e.timeStamp-d.at);
    d.at=e.timeStamp;
    d.last=dy;
    scroll(delta);
  },{signal});
  canvas.addEventListener('pointerup',e=>{
    const d=drag;
    if (d?.id!==e.pointerId) return;
    cancel();
    const {dx,dy}=dragDelta(d,e);
    if (Math.hypot(dx,dy)>=10) blockClick=true;
    if (!enabled()) return;
    if (d.axis==='back' && -dx>=Math.min(110,canvas.clientWidth*.22) && -dx>Math.abs(dy)*1.8) resume();
    if (d.axis!=='scroll' || !d.touch || e.timeStamp-d.at>85 || Math.abs(d.speed)<.25) return;
    let speed=Math.max(-2,Math.min(2,d.speed)),at=performance.now();
    function coast(ms) {
      if (!enabled()) return;
      const dt=Math.max(0,Math.min(48,ms-at));
      at=ms;
      scroll(dt*speed);
      speed*=Math.exp(-dt/145);
      if (Math.abs(speed)>.045) frame=requestAnimationFrame(coast);
    }
    frame=requestAnimationFrame(coast);
  },{signal});
  canvas.addEventListener('wheel',e=>{
    if (e.ctrlKey || !enabled() || !e.deltaY) return;
    e.preventDefault();
    cancel();
    scroll(e.deltaY*(e.deltaMode===1?18:e.deltaMode===2?canvas.clientHeight*.7:1));
  },{signal,passive:false});
  canvas.addEventListener('click',e=>{
    if (!blockClick || !e.detail) return;
    blockClick=false;
    e.preventDefault();
    e.stopImmediatePropagation();
  },{capture:true,signal});
  for (const type of ['pointercancel','lostpointercapture']) {
    canvas.addEventListener(type,e=>{
      if (drag?.id!==e.pointerId) return;
      blockClick=true;
      cancel();
    },{signal});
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
