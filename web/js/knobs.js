// ── the permission knob and the PARTY lever ──────────────────────────────
// Choosing the permission mode (pickPermission), the knob that turns it a notch at a time, the PARTY lever beside it,
// and the dial both use (a click turns one notch, right-click or a long press opens the menu). Moved from main.js
// (Issue #8, stage M5). main.js keeps what runs when it loads (the permission menu made, the dial put on the knob and
// on the lever) and gives this file the objects it uses with initKnobs(), once the session hub is made; the moved
// code uses them by the same names.
import { $ } from './dom.js';
import { C } from './theme.js';
import { t } from './i18n.js';
import { api } from './api.js';
import { quest } from './quest-log.js';
import { toast } from './toast.js';
import { permOf } from './permission.js';
import { orchLevel, orchPatch, noParty } from './orch.js';
import { updateOrchChip, pickOrch } from './party-ui.js';
import { focusId, orchConfig, leverTurn, setLeverTurn } from './app-state.js';

// main.js's objects (initKnobs)
let sfx = null;
let fx = null;
let hub = null;
// main.js calls this once, after the session hub is made: before, these functions run from no event (dial only puts
// its listeners on a button)
export function initKnobs(deps) {
  ({ sfx, fx, hub } = deps);
}

// ── permissions ──────────────────────────────────────────────────────────
export async function pickPermission(mode) {
  const id = focusId;
  if (!id) return;
  try {
    const meta = await api('PATCH', `/api/sessions/${id}`, { permission: mode });
    hub.upsert(meta);
    const p = permOf(meta.permission);
    const r = $('btn-perm').getBoundingClientRect();
    if (mode === 'full') {
      // a deliberate power-up: red flash, louder equip
      sfx.equip();
      sfx.encounterStart('medium');
      fx.burst(r.left + r.width / 2, r.top, { count: 60, colors: [C.red, C.lemon, '#fff'], speed: 520, life: 0.8 });
      fx.ring(r.left + r.width / 2, r.top + r.height / 2, { color: C.red, radius: 220, width: 6, life: 0.5 });
    } else {
      sfx.equip();
      fx.burst(r.left + r.width / 2, r.top, { count: 24, colors: [C.mint, C.cyan, '#fff'], speed: 300, life: 0.6 });
    }
    toast(t('common.perm.changed', { mode: `${p.icon} ${p.label}` }), mode === 'full' ? C.red : C.mint);
    quest(p.icon, t('common.perm.changed', { mode: p.label }), mode === 'full' ? C.red : C.mint);
  } catch (err) {
    toast(err.message, C.red);
  }
}

// ── the permission knob and the PARTY lever ──────────────────────────────
// A click turns them one notch (with a click sound); right-click, a long press or the shortcut opens the
// full menu. The new position is sent once you stop turning, so passing a notch on the way never applies it.
// FULL ACCESS is not on the knob's way round: it sits behind the safety cover in the menu.
const KNOB = [
  { id: 'read', a: -120 },
  { id: 'ask', a: -40 },
  { id: 'edit', a: 40 },
  { id: 'full', a: 120 },
];
let knobTurn = null; // { id: session, mode } while being turned
export function paintKnob(s) {
  const pb = $('btn-perm');
  if (knobTurn && knobTurn.id !== s.id) knobTurn = null;
  const perm = permOf(knobTurn ? knobTurn.mode : s.permission);
  if (!pb.querySelector('.knob-ptr')) {
    const ticks = KNOB.map((k, i) => {
      const r = ((k.a - 90) * Math.PI) / 180;
      const [x1, y1, x2, y2] = [Math.cos(r) * 8.5, Math.sin(r) * 8.5, Math.cos(r) * 11, Math.sin(r) * 11].map((v) => v.toFixed(1));
      const guard = i === 3 ? `<rect class="knob-guard" x="${(x2 - 2.6).toFixed(1)}" y="${(y2 - 2.6).toFixed(1)}" width="5.2" height="5.2"></rect>` : '';
      return `<line class="knob-tick" data-i="${i}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"></line>${guard}`;
    }).join('');
    pb.innerHTML = `<svg class="knob-svg" viewBox="-13 -13 26 26" aria-hidden="true">${ticks}<polygon class="knob-body" points="2.9,-7 7,-2.9 7,2.9 2.9,7 -2.9,7 -7,2.9 -7,-2.9 -2.9,-7"></polygon><line class="knob-ptr" x1="0" y1="-1" x2="0" y2="-6"></line></svg><span class="dial-text"><small></small><b></b></span>`;
  }
  const k = KNOB.find((x) => x.id === perm.id) || KNOB[1];
  pb.querySelector('.knob-ptr').style.transform = `rotate(${k.a}deg)`;
  pb.querySelectorAll('.knob-tick').forEach((tk) => tk.classList.toggle('cur', Number(tk.dataset.i) === KNOB.indexOf(k)));
  pb.querySelector('.dial-text small').textContent = t('main.perm.caption');
  pb.querySelector('.dial-text b').textContent = perm.label;
  pb.className = `tool-btn perm-btn knob perm-${perm.id}`;
  pb.title = `${perm.help}\n${t('main.perm.knobHint')}`;
  pb.setAttribute('aria-label', `${t('main.perm.caption')}: ${perm.label}`);
}
export function turnKnob(dir) {
  const s = hub.get(focusId);
  if (!s) return;
  const cur = knobTurn ? knobTurn.mode : s.permission || 'ask';
  // (GameMaster works with EDIT or FULL only: the knob stays on EDIT; FULL is behind the menu's safety cover)
  const steps = s.kind === 'gm' ? ['edit'] : ['read', 'ask', 'edit'];
  const i = steps.indexOf(cur);
  const mode = steps[i < 0 ? (dir > 0 ? 0 : 2) : (i + dir + steps.length) % steps.length];
  knobTurn = { id: s.id, mode };
  paintKnob(s);
  sfx.tick();
  clearTimeout(turnKnob.timer);
  turnKnob.timer = setTimeout(async () => {
    const turn = knobTurn;
    if (!turn || turn.id !== focusId) return;
    if (turn.mode !== (hub.get(turn.id) || {}).permission) await pickPermission(turn.mode);
    if (knobTurn === turn) knobTurn = null;
    const now = hub.get(focusId);
    if (now) paintKnob(now);
  }, 650);
}
export function turnLever(dir) {
  const s = hub.get(focusId);
  if (!s || noParty(s)) return; // (GameMaster and a partner's own session have no lever: orch.js noParty)
  const cur = leverTurn ? leverTurn.level : orchLevel(s, orchConfig);
  // five notches: OFF · Ⅰ · Ⅱ · Ⅲ · SWARM
  const level = (cur + dir + 5) % 5;
  setLeverTurn({ id: s.id, level });
  updateOrchChip(s);
  sfx.tick();
  clearTimeout(turnLever.timer);
  turnLever.timer = setTimeout(async () => {
    const turn = leverTurn;
    if (!turn || turn.id !== focusId) return;
    if (turn.level !== orchLevel(hub.get(turn.id), orchConfig)) await pickOrch(orchPatch(turn.level));
    if (leverTurn === turn) setLeverTurn(null);
    const now = hub.get(focusId);
    if (now) updateOrchChip(now);
  }, 650);
}
// click = one notch; right-click / long press (touch) = the menu; arrow keys turn it too
export function dial(btn, turn, openMenu) {
  let press = 0;
  let long = false;
  btn.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    long = false;
    press = setTimeout(() => {
      long = true;
      sfx.init();
      openMenu();
    }, 450);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(ev, () => clearTimeout(press));
  btn.addEventListener('click', () => {
    sfx.init();
    if (long) {
      long = false;
      return;
    }
    turn(1);
  });
  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    sfx.init();
    openMenu();
  });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') turn(1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') turn(-1);
    else return;
    e.preventDefault();
  });
}
