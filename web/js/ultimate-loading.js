// Also called by OPTIONS while the optional room code is still in flight.
// This module must not import Three.js or any tavern assets.
import { t } from './i18n.js';

let current;
export function openTavernLoading(prefs,exit) {
  if (current) return current;
  const gate=document.getElementById('ult-arrival');
  if (!gate?.showModal) return {close(){},reveal(){}};
  const label=gate.querySelector('[role=status]');
  const count=gate.querySelector('.ult-arrival-count');
  const back=gate.querySelector('button');
  let fading;
  const slow=setTimeout(()=>{back.hidden=false;},2800);
  // A failed dynamic import resets the preference before mountTavern runs.
  const waiting=setInterval(()=>{if (!prefs.ultimate) close();},250);
  function close() {
    if (current!==handle) return;
    current=null;
    clearTimeout(slow);
    clearInterval(waiting);
    fading?.cancel();
    gate.close();
    delete gate.dataset.stage;
    gate.style.removeProperty('--progress');
    back.hidden=true;
    back.onclick=null;
    gate.oncancel=null;
  }
  function update(stage,done,total) {
    if (current!==handle) return;
    clearInterval(waiting);
    if (gate.dataset.stage!==stage) {
      gate.dataset.stage=stage;
      label.textContent=stage==='assets'?t('ult.load.assets'):t('ult.load.lighting');
    }
    count.textContent=total ? done+' / '+total : '';
    gate.style.setProperty('--progress',total ? done/total : 1);
  }
  function reveal() {
    if (current!==handle) return;
    clearTimeout(slow);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !gate.animate) return close();
    fading=gate.animate([{opacity:1},{opacity:0}],{duration:180,easing:'ease-out',fill:'forwards'});
    fading.finished.then(close,close);
  }
  const handle={update,close,reveal};
  current=handle;
  label.textContent=t('ult.loading');
  count.textContent='';
  back.onclick=()=>{close();exit();};
  gate.oncancel=e=>e.preventDefault();
  if (!gate.open) gate.showModal();
  return handle;
}
