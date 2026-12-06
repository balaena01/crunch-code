// ── SHOP and its held buy button ─────────────────────────────────────
// The SHOP panel. Moved from main.js (Issue #8, stage M2). main.js gives the objects and functions it made (the
// economy, the sounds, the effects, the session hub …) with initShopPanel(), where the shop code was; the moved code
// uses them by the same names.
import { $ } from './dom.js';
import { C, fmt, fmtBig } from './theme.js';
import { t } from './i18n.js';
import { UPGRADES, showValue, upgradeLine, holdDelay } from './economy.js';
import { GROUPS, costOf } from './progress-core.js';
import { toast } from './toast.js';
import { lastScore } from './app-state.js';

// main.js's objects and functions (initShopPanel)
let econ = null;
let sfx = null;
let fx = null;
let hub = null;
let calmFx = null;
let params = null;
let focusInput = null;
// main.js calls this once, where the shop code was (after the session hub is made), before anything here runs
export function initShopPanel(deps) {
  ({ econ, sfx, fx, hub, calmFx, params, focusInput } = deps);
  DEV_ECON_MAX = params.get('econ') === 'max';
}

// ── shop ──────────────────────────────────────────────────────────────
// Every line says what the upgrade is for first: "now → after buying", or at MAX "now (MAX)" (economy.js
// upgradeLine). Four groups, each header with its effects together and how many can be bought now; a header opens and
// closes its group (kept on this device). The order never moves. Buying asks the server (economy.js buy): the button
// says … until it answers; bought on another device first, or not enough Cr, it says so and shows the SHOP again.
// dev: ?econ=max shows every upgrade at its top (display only: nothing is bought)
const SHOP_OPEN_KEY = 'crunch:shop-open';
let DEV_ECON_MAX = false; // (initShopPanel: ?econ=max)
let shopOpen = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(SHOP_OPEN_KEY) || 'null');
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
})();
let shopBusy = null; // the upgrade being bought now
let shopKey = '';
let shopHold = null; // a held buy button (shopHoldStart): { u, btn, row, n, spent, down, busy, release, timer }
let shopHoldEndAt = 0;
const shopLvl = (u) => (DEV_ECON_MAX ? (Number.isFinite(u.max) ? u.max : 30) : econ.lvl(u.id));
const shopCan = (u) => !DEV_ECON_MAX && shopLvl(u) < u.max && econ.dopa >= econ.cost(u.id);
// a group whose upgrades are all at MAX starts closed, with ALL MAX on its header. Opened while all at MAX, it is kept
// open as 'max' (a group opened before it was all at MAX still starts closed once it is)
function shopGroupOf(g) {
  const ups = UPGRADES.filter((u) => u.group === g);
  const allMax = ups.every((u) => shopLvl(u) >= u.max);
  const buyable = ups.filter(shopCan).length;
  const kept = shopOpen && g in shopOpen ? shopOpen[g] : undefined;
  const open = allMax ? kept === 'max' : kept !== undefined ? !!kept : buyable > 0 || !shopOpen;
  return { ups, allMax, buyable, open };
}
export function renderShop(force = false) {
  // a held button keeps its row: only the numbers change (a new row under the finger would end the hold)
  if (shopHold) return shopHoldPaint();
  const list = $('shop-list');
  const lineOpts = { lastScore, dividend: econ.effect('dividend') };
  const key = JSON.stringify([UPGRADES.map((u) => [shopLvl(u), shopCan(u)]), shopBusy, hub.online, shopOpen, lineOpts]);
  if (!force && key === shopKey) return;
  shopKey = key;
  list.innerHTML = '';
  for (const g of GROUPS) {
    const G = shopGroupOf(g);
    const head = document.createElement('button');
    head.type = 'button';
    head.className = `up-group${G.open ? ' open' : ''}${G.allMax ? ' all-max' : ''}`;
    head.dataset.group = g;
    head.setAttribute('aria-expanded', String(G.open));
    head.title = t('eco.group.title');
    head.innerHTML = `<span class="ug-arrow">${G.open ? '▾' : '▸'}</span><b class="ug-name"></b><small class="ug-sum"></small><i class="ug-buy"></i>`;
    head.querySelector('.ug-name').textContent = t(`eco.group.${g}`);
    fillShopHead(head, g, lineOpts);
    head.addEventListener('click', () => {
      shopOpen = { ...(shopOpen || Object.fromEntries(GROUPS.map((x) => [x, UPGRADES.some((u) => u.group === x && shopCan(u))]))), [g]: G.open ? false : G.allMax ? 'max' : true };
      try {
        localStorage.setItem(SHOP_OPEN_KEY, JSON.stringify(shopOpen));
      } catch {
        /* kept for this page only */
      }
      sfx.tick();
      renderShop(true);
    });
    list.appendChild(head);
    if (!G.open) continue;
    for (const u of G.ups) list.appendChild(shopRow(u, lineOpts));
  }
}

// a group header's numbers: its effects together, and how many can be bought now (or ALL MAX)
function fillShopHead(head, g, lineOpts) {
  const G = shopGroupOf(g);
  const sum = G.ups.map((u) => {
    const lv = shopLvl(u);
    if (u.kind === 'pow') return t('eco.sum.payout', { p: u.value(lv).toFixed(2) });
    return `${t(`eco.what.${u.id}`)} ${showValue(u, u.value(lv), lineOpts)}`;
  });
  head.querySelector('.ug-sum').textContent = sum.join(' · ');
  const tag = head.querySelector('.ug-buy');
  tag.classList.toggle('ug-max', G.allMax);
  tag.textContent = G.allMax ? 'ALL MAX' : G.buyable ? `◆ ${G.buyable}` : '';
  tag.title = G.allMax ? t('eco.group.allMax') : G.buyable ? t('eco.buyable', { n: G.buyable }) : '';
}

function shopRow(u, lineOpts) {
  const row = document.createElement('div');
  row.className = 'up';
  row.dataset.id = u.id;
  row.innerHTML = `
      <div class="up-ico">${u.icon}</div>
      <div class="up-main"><div class="up-name">${u.name} <span class="up-lv"></span></div><div class="up-desc"></div></div>
      <button class="up-buy" type="button"></button>`;
  fillShopRow(row, u, lineOpts);
  bindShopHold(row.querySelector('.up-buy'), u);
  return row;
}

// a row's numbers. The held button is never disabled while held (a disabled button gets no "released" event)
function fillShopRow(row, u, lineOpts) {
  const lvl = shopLvl(u);
  const maxed = lvl >= u.max;
  const cost = DEV_ECON_MAX ? costOf({ [u.id]: lvl }, u.id) : econ.cost(u.id);
  const held = shopHold && shopHold.u === u;
  row.classList.toggle('can', shopCan(u));
  row.querySelector('.up-lv').textContent = `LV ${fmt(lvl)}${Number.isFinite(u.max) ? `/${u.max}` : ''}`;
  row.querySelector('.up-desc').textContent = upgradeLine(u, lvl, lineOpts);
  const btn = row.querySelector('.up-buy');
  btn.textContent = maxed ? 'MAX' : shopBusy === u.id && !held ? '…' : `◆ ${fmtBig(cost)}`;
  btn.disabled = !held && (DEV_ECON_MAX || maxed || (!!shopBusy && shopBusy !== u.id) || econ.dopa < cost || !hub.online);
  btn.title = !hub.online && !maxed ? t('main.shop.err.offline') : maxed ? '' : t('main.shop.holdHint');
}

// ── holding a buy button: one purchase at once, then more and more often while it is held ──
// The pace is economy.js holdDelay (0.42 s after the first, each gap 0.78 times the one before, down to 0.05 s), and a
// purchase is never sent before the server answered the last one: the server alone decides each one (economy.js buy).
// It stops on: release, the pointer leaving the button, not enough Cr, MAX, no connection, or another device buying the
// same upgrade first (changed). After it stops: "Tap Power +12 LV" once, with the reason when it was not a release.
const SHOP_STOPS = ['cr', 'max', 'offline', 'changed', 'leave'];
const SHOP_PENTA = [0, 2, 4, 7, 9];
const SHOP_KEYS = new Set([' ', 'Enter']);

// How far (CSS px) the pointer may go outside the held button's box before the hold stops. The held button moves 2 px
// (.up-buy.holding), so a press at its edge is never "outside" because of that.
const SHOP_LEAVE_PX = 12;
function bindShopHold(btn, u) {
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || btn.disabled) return;
    e.preventDefault(); // no text selection, no focus jump
    // The button keeps the pointer until it is released (mouse and touch alike), and leaving is measured from the
    // pointer's own moves (pointermove below). The browser's boundary events were not enough: the held button moves
    // 2 px, so a press at its top-left edge was "outside" at once, and a page shown at an emulated pixel ratio sent a
    // pointerleave at a wrong place after a screenshot (the trailer's 4K recording)
    try {
      btn.setPointerCapture(e.pointerId);
    } catch {
      /* no capture: pointerleave below stops it */
    }
    shopHoldStart(u, btn);
  });
  btn.addEventListener('pointermove', (e) => {
    if (!shopHold || shopHold.btn !== btn || !shopHold.down) return;
    const r = btn.getBoundingClientRect();
    const out = Math.max(r.left - e.clientX, e.clientX - r.right, r.top - e.clientY, e.clientY - r.bottom);
    if (out > SHOP_LEAVE_PX) shopHoldRelease('leave');
  });
  btn.addEventListener('pointerup', () => shopHoldRelease('release'));
  // only when the pointer is not captured (a captured one gets its pointerleave after the release)
  btn.addEventListener('pointerleave', (e) => {
    if (!btn.hasPointerCapture(e.pointerId)) shopHoldRelease('leave');
  });
  btn.addEventListener('lostpointercapture', () => shopHoldRelease('leave'));
  btn.addEventListener('pointercancel', () => shopHoldRelease('leave'));
  btn.addEventListener('contextmenu', (e) => e.preventDefault()); // a long press opens no menu
  btn.addEventListener('keydown', (e) => {
    if (!SHOP_KEYS.has(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat && !btn.disabled) shopHoldStart(u, btn);
  });
  btn.addEventListener('keyup', (e) => {
    if (!SHOP_KEYS.has(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    shopHoldRelease('release');
  });
  btn.addEventListener('blur', () => shopHoldRelease('leave'));
  // a click with no press before it (an assistive tool): one purchase
  btn.addEventListener('click', () => {
    if (shopHold || btn.disabled || performance.now() - shopHoldEndAt < 600) return;
    shopHoldStart(u, btn);
    shopHoldRelease('release');
  });
}

function shopHoldStart(u, btn) {
  if (shopHold || DEV_ECON_MAX) return;
  shopHold = { u, btn, row: btn.closest('.up'), n: 0, spent: 0, down: true, busy: false, release: null, timer: 0 };
  btn.classList.add('holding');
  shopHoldStep();
}

function shopHoldRelease(why) {
  const H = shopHold;
  if (!H || !H.down) return;
  H.down = false;
  H.release = why;
  if (!H.busy) shopHoldEnd(why);
}

async function shopHoldStep() {
  const H = shopHold;
  if (!H) return;
  H.timer = 0;
  if (!H.down) return shopHoldEnd(H.release || 'release');
  const u = H.u;
  const stop = !hub.online ? 'offline' : econ.maxed(u.id) ? 'max' : econ.dopa < econ.cost(u.id) ? 'cr' : null;
  if (stop) return shopHoldEnd(stop);
  const cost = econ.cost(u.id);
  const sent = performance.now();
  H.busy = true;
  shopBusy = u.id;
  const res = await econ.buy(u.id);
  H.busy = false;
  if (shopHold !== H) return;
  if (!res.ok) return shopHoldEnd(['cr', 'max', 'offline'].includes(res.error) ? res.error : 'changed');
  H.n++;
  H.spent += cost;
  shopBoughtFx(H);
  shopHoldPaint();
  refreshShopBadge();
  if (!H.down) return shopHoldEnd(H.release || 'release');
  H.timer = setTimeout(shopHoldStep, Math.max(0, holdDelay(H.n) - (performance.now() - sent)));
}

// one purchase of a hold: a note that climbs a pentatonic step with every purchase, on a Shepard ladder (sfx.shepard,
// like the typing sound): it seems to rise forever but never gets shrill. A 5th joins at the 10th purchase, a 3rd at
// the 25th. A burst and the count so far ("+1 LV", "+2 LV" …) at the button. CALM / reduced motion: the note and the
// row's flash only
function shopBoughtFx(H) {
  const step = Math.min(24, H.n - 1); // the size of the burst and the count
  const k = H.n - 1;
  const semi = Math.floor(k / 5) * 12 + SHOP_PENTA[k % 5] + 10; // + 10: starts on G, as the first purchase
  if (H.n === 1) sfx.purchase();
  else {
    const harmony = H.n >= 25 ? 2 : H.n >= 10 ? 1 : 0;
    sfx.shepard({ step: semi, type: 'triangle', dur: 0.09, vol: 0.035, harmony });
    sfx.shepard({ step: semi, t: 0.03, dur: 0.14, vol: 0.016 });
  }
  if (H.row) {
    H.row.classList.remove('bought');
    void H.row.offsetWidth;
    H.row.classList.add('bought');
  }
  if (calmFx() || !H.btn.isConnected) return;
  const r = H.btn.getBoundingClientRect();
  const x = r.left + r.width / 2;
  fx.burst(x, r.top + r.height / 2, { count: 12 + Math.min(28, H.n * 2), colors: [C.lemon, C.mint, C.pink], speed: 240 + step * 12, life: 0.55 });
  fx.text(x, r.top - 6, `+${fmt(H.n)} LV`, { color: C.mint, size: 13 + Math.min(9, step * 0.5) });
}

// the held row and its group header, written again in place
function shopHoldPaint() {
  const H = shopHold;
  if (!H || !H.row || !H.row.isConnected) return;
  const lineOpts = { lastScore, dividend: econ.effect('dividend') };
  fillShopRow(H.row, H.u, lineOpts);
  const head = $('shop-list').querySelector(`.up-group[data-group="${H.u.group}"]`);
  if (head) fillShopHead(head, H.u.group, lineOpts);
}

function shopHoldEnd(why) {
  const H = shopHold;
  if (!H) return;
  clearTimeout(H.timer);
  shopHold = null;
  shopBusy = null;
  shopHoldEndAt = performance.now();
  H.btn.classList.remove('holding');
  const name = H.u.name;
  const stopped = SHOP_STOPS.includes(why) ? why : null; // null: released
  if (!H.n) {
    // nothing bought: what stopped it, as before
    if (stopped && stopped !== 'leave') {
      sfx.deny();
      toast(t(`main.shop.err.${stopped}`), stopped === 'changed' ? C.cyan : C.red);
    }
  } else {
    const r = H.btn.isConnected ? H.btn.getBoundingClientRect() : null;
    if (H.n === 1 && !stopped) {
      if (r && !calmFx()) fx.text(r.left + r.width / 2, r.top - 8, `${name} UP!`, { color: C.mint, size: 18 });
    } else {
      const sum = t('main.shop.held', { name, n: fmt(H.n), cr: fmtBig(H.spent) });
      if (r && !calmFx()) {
        fx.burst(r.left + r.width / 2, r.top + r.height / 2, { count: 40 + Math.min(60, H.n * 3), colors: [C.lemon, C.mint, C.pink, '#fff'], speed: 380, life: 0.8 });
        fx.text(r.left + r.width / 2, r.top - 22, `${name} +${fmt(H.n)} LV`, { color: C.lemon, size: 20 });
      }
      if (H.n > 1) {
        sfx.tone({ f: 1046, type: 'triangle', dur: 0.12, vol: 0.06, wet: 0.3 });
        sfx.tone({ t: 0.09, f: 1568, type: 'triangle', dur: 0.3, vol: 0.06, wet: 0.45 });
      }
      toast(stopped ? `${sum} · ${t(`main.shop.stop.${stopped}`)}` : sum, stopped === 'changed' ? C.cyan : stopped && stopped !== 'leave' ? C.lemon : C.mint);
    }
  }
  renderShop(true);
  refreshShopBadge();
}

export function refreshShopBadge() {
  const affordable = UPGRADES.some((u) => !econ.maxed(u.id) && econ.dopa >= econ.cost(u.id));
  $('btn-shop').classList.toggle('has-deal', affordable);
}

export function openShop(open) {
  const m = $('shop');
  m.hidden = !open;
  if (open) {
    renderShop(true);
    sfx.tick();
  } else focusInput();
}
