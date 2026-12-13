// Reuse the same move operation as the 2D strip. Track only the primary
// mouse button, leaving file drops, touch scrolling and long presses alone.
import { t } from '../i18n.js';

export function sessionDrag(switcher,hub,setSessionGroup,signal) {
  const header=switcher.querySelector('.sw-head');
  const list=switcher.querySelector('.sw-list');
  let drag,over,frame;
  function clear() {
    if (!drag) return;
    const {row,pointer}=drag;
    drag=null;
    cancelAnimationFrame(frame);
    row.classList.remove('ult-dragged');
    over?.classList.remove('ult-drop');
    over=null;
    delete header.dataset.removeGroup;
    if (switcher.hasPointerCapture(pointer)) switcher.releasePointerCapture(pointer);
  }
  function movable(row) {
    const s=hub.get(row?.dataset.sessionId);
    return s && !s.archived && !s.partner && s.kind!=='gm' ? s : null;
  }
  function destination(x,y) {
    const s=movable(drag.row);
    if (!s || !drag.row.isConnected) return;
    const el=document.elementFromPoint(x,y)?.closest('.sw-group.g-user,.sw-group.g-ungrouped,.sw-head,.sw-row[data-session-id]');
    if (!el || !switcher.contains(el) || el===drag.row) return;
    const member=hub.get(el.dataset.sessionId);
    if (member?.archived) return;
    const id=el.dataset.groupId || member?.group || null;
    if ((id && !hub.group(id)) || id===(s.group || null)) return;
    return {el,id};
  }
  function highlight() {
    cancelAnimationFrame(frame);
    if (!drag?.active) return;
    const {x,y}=drag;
    const target=destination(x,y)?.el;
    if (target!==over) {
      over?.classList.remove('ult-drop');
      over=target;
      over?.classList.add('ult-drop');
    }
    const rect=list.getBoundingClientRect();
    if (x<rect.left || x>rect.right || y<rect.top || y>rect.bottom) return;
    const before=list.scrollTop;
    if (y<rect.top+21) list.scrollTop-=8;
    else if (y>rect.bottom-21) list.scrollTop+=8;
    if (before!==list.scrollTop) frame=requestAnimationFrame(highlight);
  }
  list.addEventListener('pointerdown',e=>{
    clear();
    if (e.pointerType!=='mouse' || e.button!==0 || e.target.closest('input,button')) return;
    const row=e.target.closest('.sw-row');
    if (row && movable(row) && hub.groupList().length) {
      drag={row,pointer:e.pointerId,x:e.clientX,y:e.clientY};
    }
  },{signal});
  switcher.addEventListener('pointermove',e=>{
    if (e.pointerId!==drag?.pointer) return;
    if (!(e.buttons&1) || !drag.row.isConnected) return clear();
    if (!drag.active) {
      if (Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<7) return;
      switcher.setPointerCapture(drag.pointer);
      drag.active=true;
      drag.row.classList.add('ult-dragged');
      if (movable(drag.row)?.group) header.dataset.removeGroup=t('grp.drop.ungroup');
    }
    drag.x=e.clientX;
    drag.y=e.clientY;
    highlight();
  },{signal});
  window.addEventListener('pointerup',e=>{
    if (e.pointerId!==drag?.pointer) return;
    const target=drag.active && destination(e.clientX,e.clientY);
    const s=movable(drag.row);
    clear();
    if (target && s) setSessionGroup(s.id,target.id);
  },{signal});
  switcher.addEventListener('lostpointercapture',clear,{signal});
  for (const type of ['blur','pointercancel']) window.addEventListener(type,clear,{signal});
  signal.addEventListener('abort',clear,{once:true});
}
