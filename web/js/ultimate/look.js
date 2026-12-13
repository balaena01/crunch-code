// Use travel on the glass during a touch drag. The viewport can rescale
// intermediate pointermove coordinates on high-DPI phones. Hits and the
// final release still use client coordinates in the canvas's own space.
export function dragStart(e) {
  const screen=e.pointerType==='touch' && (e.screenX || e.screenY) && !(globalThis.visualViewport?.scale>1.01);
  return {id:e.pointerId,x:e.clientX,y:e.clientY,sx:screen?e.screenX:null,sy:screen?e.screenY:null};
}

export function dragDelta(start,e) {
  if (start.sx!=null && e.type==='pointermove') return {dx:e.screenX-start.sx,dy:e.screenY-start.sy};
  return {dx:e.clientX-start.x,dy:e.clientY-start.y};
}

// Drag the room, not the holograms. Capture on the first actual movement
// so a tap on the host, a cabinet or a poster still activates it.
export function lookAround(canvas, { ready, start, look, finish, turn, signal }) {
  let drag = null, blockClick = false;
  const interactive = el => el === canvas || el.closest('#ult-gm');
  const on = (name,fn) => document.addEventListener(name,fn,{capture:true,signal});
  const clear = () => {
    const active = drag?.active;
    const id = drag?.id;
    drag = null;
    if (!active) return;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    canvas.removeAttribute('data-panning');
    finish();
  };
  on('pointerdown',e => {
    clear();
    blockClick = false;
    if (!e.isPrimary || e.button || !interactive(e.target) || !ready() || window.visualViewport?.scale > 1.01) return;
    drag = dragStart(e);
  });
  on('pointermove',e => {
    if (!drag || drag.id !== e.pointerId) return;
    const {dx,dy} = dragDelta(drag,e);
    if (!drag.active) {
      if (Math.hypot(dx,dy)<8) return;
      if (!ready()) return clear();
      drag.active = true;
      blockClick = true;
      drag.from = start();
      canvas.setPointerCapture(e.pointerId);
      canvas.setAttribute('data-panning','');
    }
    const radians = Math.PI/Math.min(1370,Math.max(300,canvas.clientWidth));
    look(drag.from.yaw-dx*radians,drag.from.elevation+dy*1.32/canvas.clientHeight);
  });
  on('click',e => {
    if (!blockClick || !e.detail || !interactive(e.target)) return;
    blockClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  });
  for (const name of ['pointerup','pointercancel','lostpointercapture']) on(name,e => {
    if (drag?.id === e.pointerId && (name !== 'lostpointercapture' || e.target === canvas)) clear();
  });
  on('keydown',e => {
    if (e.repeat || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !ready()) return;
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    if (e.target.closest('input,textarea,select,[contenteditable],[role="textbox"]')) return;
    e.preventDefault();
    e.stopPropagation();
    turn(e.key === 'ArrowLeft' ? -1 : 1);
  });
  window.addEventListener('blur',clear,{signal});
  signal.addEventListener('abort',clear,{once:true});
}
