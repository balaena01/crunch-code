// ── toast ─────────────────────────────────────────────────────────────
// The short message at the bottom right (#toast). Moved from main.js as it was (Issue #8, stage M1)
import { $ } from './dom.js';
import { C, toVar } from './theme.js';
import { t } from './i18n.js';

export function toast(msg, color = C.lemon, onClick = null) {
  const el = $('toast');
  el.getAnimations().forEach((a) => a.cancel());
  el.textContent = msg;
  el.style.borderColor = toVar(color);
  const tavern = document.documentElement.hasAttribute('data-tavern');
  if (tavern) {
    el.style.setProperty('--signal',toVar(color));
    el.dataset.notice=t('ult.notice');
    el.dataset.open=t('ult.openNotice');
    el.setAttribute('role',onClick?'button':'status');
    el.toggleAttribute('data-live',true);
  }
  if (onClick && tavern) el.tabIndex = 0;
  else el.removeAttribute('tabindex');
  function hide() {
    el.classList.remove('clickable');
    el.removeAttribute('data-live');
    el.removeAttribute('tabindex');
    if (el.getAttribute('role')==='button') el.setAttribute('role','status');
    el.onclick=null;
  }
  el.classList.toggle('clickable', !!onClick);
  el.onclick = onClick
    ? () => {
        el.getAnimations().forEach((a) => a.cancel());
        hide();
        onClick();
      }
    : null;
  const anim = el.animate([{ opacity: 0, transform: tavern?'translateX(20px)':'translateY(10px)' }, { opacity: 1, transform: 'translateY(0)', offset: 0.08 }, { opacity: 1, offset: 0.9 }, { opacity: 0 }], { duration: onClick ? 5200 : 3200 });
  anim.onfinish = hide;
}
