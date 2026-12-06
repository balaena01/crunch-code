// ── toast ─────────────────────────────────────────────────────────────
// The short message at the bottom right (#toast). Moved from main.js as it was (Issue #8, stage M1)
import { $ } from './dom.js';
import { C, toVar } from './theme.js';

export function toast(msg, color = C.lemon, onClick = null) {
  const el = $('toast');
  el.textContent = msg;
  el.style.borderColor = toVar(color);
  el.classList.toggle('clickable', !!onClick);
  el.onclick = onClick
    ? () => {
        el.getAnimations().forEach((a) => a.cancel());
        el.classList.remove('clickable');
        onClick();
      }
    : null;
  el.getAnimations().forEach((a) => a.cancel());
  const anim = el.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'translateY(0)', offset: 0.08 }, { opacity: 1, offset: 0.9 }, { opacity: 0 }], { duration: onClick ? 5200 : 3200 });
  anim.onfinish = () => el.classList.remove('clickable');
}
