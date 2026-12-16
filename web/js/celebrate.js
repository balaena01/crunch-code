// ── HUD · celebrations · demo ────────────────────────────────────────────
// The HUD's Cr, LV and XP bar and where the coins fly to; every celebration (the banner, the full-screen styles, the
// payout finale); the demo (attract mode). Moved from main.js (Issue #8, stage M6). main.js gives the objects it made
// with initCelebrate() (where the HUD's code was: it finds the HUD's elements then) and initDemo() (where the demo's
// code was); the moved code uses them by the same names. The economy's events (sync, gain, levelup) stay in main.js.
import { $ } from './dom.js';
import { C, fmt, fmtBig, toVar } from './theme.js';
import { t } from './i18n.js';
import { encounter, decide } from './boss-ui.js';
import { lastCelebration, setLastCelebration, appShake, setAppShake, settings, busy, catchingUp, turn } from './app-state.js';

// main.js's objects (initCelebrate: the HUD and the celebrations; initDemo: the demo)
let econ = null;
let fx = null;
let sfx = null;
let root = null;
let arena = null;
let composer = null;
let params = null;
// made in initCelebrate
export let hud = null;
let hudBoxes = null;
let hudEls = null;
// main.js calls this once, where the HUD's code ran when it loaded (the economy and the effects are made by then)
export function initCelebrate(deps) {
  ({ econ, fx, sfx, root } = deps);
  hud = { shown: econ.dopa, val: $('dopa-val'), box: $('dopa'), copies: [...document.querySelectorAll('.m-cr-val')] };
  // the Cr counter in view: the HUD's, else on a phone its copy on the LOG bar or the STATUS page (the HUD is on the
  // MENU page there). The coins fly to it, and it bumps on a gain
  hudBoxes = [hud.box, $('m-cr'), $('cr-row')].filter(Boolean);
  // (the LV and the XP bar: hudFrame below)
  hudEls = { lv: $('lv'), fill: $('xp-fill'), xp: $('xp-text') };
}
// main.js calls this once, where the demo's code was (the arena and the composer are made by then)
export function initDemo(deps) {
  ({ arena, composer, params } = deps);
}

// ── HUD ───────────────────────────────────────────────────────────────
export const hudInView = () =>
  hudBoxes.find((b) => {
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight;
  }) || hud.box;
// where the coins land: the ◆ of that counter (on a computer it is at the HUD's left end; the phone's STATUS row has
// "Cr" on its left and ◆ with the number on its right), else the counter's left end
export const hudTarget = () => {
  const box = hudInView();
  const gem = box.querySelector('.gem');
  const g = gem ? gem.getBoundingClientRect() : null;
  if (g && g.width > 0 && g.height > 0) return { x: g.left + g.width / 2, y: g.top + g.height / 2 };
  const r = box.getBoundingClientRect();
  return { x: r.left + Math.min(22, r.width / 2), y: r.top + r.height / 2 };
};
export const arenaCenter = () => {
  const el = $('arena');
  const r = el ? el.getBoundingClientRect() : null;
  if (!r || r.width <= 0 || r.height <= 0) return { x: window.innerWidth * 0.5, y: window.innerHeight * 0.5 };
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

export function flyCoins(n, from, color = C.lemon) {
  if (settings.fx === 2 && settings.cutin === false) return;
  const to = hudTarget();
  for (let i = 0; i < n; i++) {
    fx.coin(from.x + (Math.random() - 0.5) * 60, from.y + (Math.random() - 0.5) * 40, to.x, to.y, { color, delay: i * 0.04, onArrive: () => sfx.coin() });
  }
}

// ── celebrations ───────────────────────────────────────────────────────
// One entry point for every "stage up" moment: slot-style sound (5 tiers), a BIG WIN banner,
// full-screen sunburst / flash / confetti / coin shower, and a screen shake.
// A smaller moment never stomps on a bigger one that is still playing.
let finaleUntil = 0;

// Receipts belong to the tab, not to a particular WebGL room. Never use the
// amount alone as an identity: different turns can earn exactly the same prize.
const receiptKey = 'adhd-herness:tavern-receipts:v1';
let receipts;
export function claimTavernReceipt(key) {
  if (!key) return true;
  if (!receipts) {
    receipts = new Set();
    try {
      const saved = JSON.parse(sessionStorage.getItem(receiptKey));
      if (Array.isArray(saved)) receipts = new Set(saved);
    } catch { /* Storage may be unavailable. */ }
  }
  if (receipts.has(key)) return false;
  receipts.add(key);
  if (receipts.size > 256) receipts.delete(receipts.values().next().value);
  try { sessionStorage.setItem(receiptKey, JSON.stringify([...receipts])); } catch { /* Keep the in-memory guard. */ }
  return true;
}

// Unknown kinds still get a plate, but only confirmed milestones earn a glass.
function achievement(kind, title, sub, level, rainbow, award, hold) {
  const track = kind === 'money' ? 'prize' : kind === 'raid' || kind === 'special' ? 'victory' : 'milestone';
  const stage = Math.max(1, Math.min(6, Math.round(level) + (rainbow ? 1 : 0)));
  return { track, stage, look: stage, title, sub, hold, award: true, noticeOnly: !award };
}

// Each kind of moment has its own visual vocabulary; combo/chain tiers get a fixed,
// escalating look per tier (so "spiral" comes to mean GREAT), other kinds rotate without
// repeating back to back. Level 4+ adds the slot-cabinet marquee, level 5 adds fireworks.
const STYLE_SETS = {
  combo: [['starfall'], ['spiral'], ['sunburst', 'lightning'], ['fireworks', 'marquee'], ['sunburst', 'spiral', 'starfall', 'marquee'], ['fireworks', 'spiral', 'lightning', 'marquee', 'starfall']],
  chain: [['ripple'], ['ripple', 'spiral'], ['ripple', 'lightning'], ['ripple', 'sunburst', 'marquee'], ['ripple', 'spiral', 'starfall', 'marquee'], ['ripple', 'fireworks', 'lightning', 'marquee']],
  level: [['spiral', 'starfall'], ['spiral', 'fireworks'], ['starfall', 'sunburst']],
  money: [['fountain', 'sunburst'], ['fountain', 'marquee'], ['fountain', 'fireworks']],
  raid: [['lightning', 'sunburst'], ['lightning', 'fireworks'], ['ripple', 'lightning']],
  card: [['sunburst'], ['spiral', 'starfall'], ['ripple', 'sunburst']],
  rank: [['fireworks', 'starfall'], ['fireworks', 'marquee']],
  special: [['lightning'], ['sunburst', 'lightning'], ['fireworks', 'lightning']],
  think: [['spiral'], ['starfall', 'spiral'], ['ripple', 'starfall']],
};
const ENTRANCE = { combo: 'slam', chain: 'spin', level: 'letters', money: 'drop', raid: 'slam', card: 'spin', rank: 'letters', special: 'slam', finale: 'letters', think: 'spin' };
const lastStyle = {};
export function pickStyles(kind, level, tier) {
  const sets = STYLE_SETS[kind] || STYLE_SETS.level;
  let set;
  if ((kind === 'combo' || kind === 'chain') && tier) set = sets[Math.min(sets.length - 1, tier - 1)];
  else {
    let i = Math.floor(Math.random() * sets.length);
    if (sets.length > 1 && i === lastStyle[kind]) i = (i + 1) % sets.length;
    lastStyle[kind] = i;
    set = sets[i];
  }
  const out = [...set];
  if (level >= 4 && !out.includes('marquee')) out.push('marquee');
  if (level >= 5 && !out.includes('fireworks')) out.push('fireworks');
  return out;
}

// ── celebrations ───────────────────────────────────────────────────────
// One entry point for every "stage up" moment: a kind-specific sound cue (5 tiers), a BIG WIN
// banner with a kind-specific entrance, full-screen styles, and a screen shake.
// A smaller moment never stomps on a bigger one that is still playing, and nothing interrupts
// the payout finale.
export function celebrate(level, title, { color = C.lemon, rainbow = false, sub = '', x, y, kind = '', tier, entrance, drink, award, turnId, receipt, table } = {}) {
  if (catchingUp) return; // what happened while the connection was lost is replayed without banners
  // Serve the actual achievement before applying the five sound levels.
  if (arena?.tavernServe) {
    if (document.hidden) return;
    if (!drink) {
      // Loot can be collected for another session during the focused turn.
      const id = turnId || (award !== 'loot' && turn?.turnId);
      const key = receipt || (id && award + ':' + id);
      if (demoBot.on) award = undefined;
      if (award && !claimTavernReceipt(key)) {
        // Repeatable attacks can grow stronger in one turn. Keep the label,
        // but cap the rack at one glass per kind for that turn.
        if (!['jackpot', 'cashout', 'grand', 'restore'].includes(award)) return;
        award = undefined;
      }
      drink = achievement(kind, title, sub, level, rainbow, award);
      drink.table = table;
    } else if (!drink.track) drink = { ...drink, title, sub };
  }
  const served = drink && arena?.tavernServe?.(drink);
  level = Math.max(1, Math.min(5, Math.round(level)));
  const now = performance.now();
  const stillPlaying = now - lastCelebration.at < 450 + lastCelebration.level * 280;
  if (now < finaleUntil || (stillPlaying && level < lastCelebration.level)) {
    if (x != null) fx.burst(x, y, { count: 20 * level, colors: [color, '#fff'], speed: 420, life: 0.7 });
    return;
  }
  setLastCelebration({ at: now, level });
  const hit = sfx.celebrate(level, kind, { tier });
  if (!served) showBanner(title, { level, color, rainbow, sub, kind, entrance: entrance || ENTRANCE[kind] || 'slam' });
  if (arena?.tavernFx) {
    arena.tavernFx(level, kind, pickStyles(kind, level, tier), tier, hit);
    return;
  }
  if (settings.fx === 2) return; // CALM: sound + banner only
  fx.celebrate({ x: x ?? window.innerWidth / 2, y: y ?? window.innerHeight * 0.32, level, color, rainbow, styles: pickStyles(kind, level, tier) });
  setAppShake(Math.max(appShake, [0, 3, 6, 10, 14, 20][level]));
}

const BANNER_IN = {
  slam: [
    { opacity: 0, transform: 'translate(-50%, -10px) scale(3.2) rotate(-12deg)', filter: 'blur(8px)' },
    { opacity: 1, transform: 'translate(-50%, 0) scale(0.9) rotate(-3deg)', filter: 'blur(0px)' },
  ],
  drop: [
    { opacity: 0, transform: 'translate(-50%, -280px) scale(1) rotate(-3deg)' },
    { opacity: 1, transform: 'translate(-50%, 16px) scale(1.06, 0.88) rotate(-3deg)' },
  ],
  spin: [
    { opacity: 0, transform: 'translate(-50%, 0) perspective(700px) rotateY(-540deg) scale(0.4) rotate(-3deg)' },
    { opacity: 1, transform: 'translate(-50%, 0) perspective(700px) rotateY(12deg) scale(1.08) rotate(-3deg)' },
  ],
  letters: [
    { opacity: 1, transform: 'translate(-50%, 0) scale(1) rotate(-2deg)' },
    { opacity: 1, transform: 'translate(-50%, 0) scale(1) rotate(-3deg)' },
  ],
};

export function showBanner(title, { level = 2, color = C.pink, rainbow = false, sub = '', kind = '', entrance = 'slam', hold } = {}) {
  if (arena?.tavernServe) {
    if (!catchingUp) arena.tavernServe(achievement(kind, title, sub, level, rainbow, false, hold));
    return;
  }
  if (settings.cutin === false) return;
  const el = $('banner');
  const titleEl = el.querySelector('.b-title');
  el.getAnimations({ subtree: true }).forEach((a) => a.cancel());
  el.className = `banner lv-${level}${rainbow ? ' rainbow' : ''}${kind ? ` k-${kind}` : ''}${entrance === 'letters' ? ' letters' : ''}`;
  el.style.setProperty('--c', toVar(color));

  titleEl.textContent = '';
  if (entrance === 'letters') {
    Array.from(title).forEach((ch, i) => {
      const sp = document.createElement('span');
      sp.textContent = ch === ' ' ? ' ' : ch;
      titleEl.appendChild(sp);
      sp.animate(
        [{ transform: 'translateY(-80px) scale(0)', opacity: 0 }, { transform: 'translateY(10px) scale(1.4)', opacity: 1, offset: 0.6 }, { transform: 'translateY(0) scale(1)', opacity: 1 }],
        { duration: 440, delay: i * 45, easing: 'cubic-bezier(.2,1.4,.4,1)', fill: 'backwards' },
      );
    });
  } else titleEl.textContent = title;
  el.querySelector('.b-sub').textContent = sub;
  hold = hold ?? 650 + level * 330;
  const total = hold + 650;
  let [from, land] = BANNER_IN[entrance] || BANNER_IN.slam;
  // phones and open foldables: no filter in the motion either (Safari renders a filtered layer at low resolution: blurry words)
  const phone = root.classList.contains('is-mobile') || root.classList.contains('is-duo');
  const noBlur = (k) => {
    if (!phone) return k;
    const { filter, ...rest } = k; // eslint-disable-line no-unused-vars
    return rest;
  };
  [from, land] = [noBlur(from), noBlur(land)];
  el.animate(
    [
      from,
      { ...land, offset: 140 / total },
      { opacity: 1, transform: 'translate(-50%, 0) scale(1) rotate(-3deg)', offset: 260 / total },
      { opacity: 1, transform: 'translate(-50%, 0) scale(1) rotate(-3deg)', offset: Math.min(0.97, (260 + hold) / total) },
      noBlur({ opacity: 0, transform: 'translate(-50%, -34px) scale(1.35) rotate(-3deg)', filter: 'blur(5px)' }),
    ],
    { duration: total, easing: 'cubic-bezier(.2,1,.3,1)' },
  );
  if (level >= 4) titleEl.animate([{ transform: 'translate(-4px, 1px)' }, { transform: 'translate(4px, -1px)' }], { duration: 55, iterations: Math.round(hold / 55), direction: 'alternate' });
}

// The turn's payout climax, slot-machine style: the cabinet marquee chases, "TOTAL WIN" drops
// in and the counter rolls up under a siren and riser, then the tier name lands with a huge hit,
// fireworks, a coin fountain and a long fanfare over a victory beat.
export function payoutFinale(total, tier, rank, turnId, preview = false) {
  if (!arena?.tavernFx && settings.fx === 2 && settings.cutin === false) return;
  const serve = arena?.tavernServe;
  const demo = preview || demoBot.on;
  const id = turnId || (rank ? arena?.res?.at : turn?.turnId || arena?.res?.at);
  if (serve && (catchingUp || document.hidden || (!demo && !claimTavernReceipt(id && 'result:' + id)))) return;
  const NAMES = ['', 'BIG WIN!', 'MEGA WIN!!', 'GRAND JACKPOT!!!'];
  const COLORS = ['', '#ffd23f', '#ff3b5c', '#ffd23f'];
  const hit = sfx.jackpotFinale(tier);
  const now = performance.now();
  finaleUntil = now + (hit + 2.4) * 1000;
  setLastCelebration({ at: now + hit * 1000, level: 6 });
  const calm = settings.fx === 2;
  if (arena?.tavernFx) arena.tavernFx(3, 'payout', ['starfall', 'marquee'], tier, 0, hit);
  else if (!calm) {
    fx.marqueeFor(hit + 2.8, tier >= 3 ? [C.pink, C.lemon, C.cyan, C.mint, C.grape] : null);
    fx.celebrate({ level: 2, styles: ['starfall'], color: '#ffd23f' });
    setAppShake(Math.max(appShake, 4));
  }
  const prize = { track: 'payout', stage: tier, look: tier * 2, award: true };
  const counter = () => {
    const k = Math.min(1, (performance.now() - now) / (hit * 1000));
    return `${fmt(total * k * k)} ◆`;
  };
  let frame;
  if (!serve) {
    showBanner('TOTAL WIN', { level: 3, kind: 'money', color: '#ffd23f', sub: '0 ◆', entrance: 'drop', hold: hit * 1000 - 200 });
    const subEl = $('banner').querySelector('.b-sub');
    const roll = () => {
      subEl.textContent = counter();
      if (performance.now() < now + hit * 1000) frame = requestAnimationFrame(roll);
    };
    frame = requestAnimationFrame(roll);
  } else {
    serve({ ...prize, title: 'TOTAL WIN', sub: '0 ◆', counter, noticeOnly: true, hold: hit * 1000 + 500 });
  }
  setTimeout(() => {
    cancelAnimationFrame(frame);
    const sub = `+${fmt(total)} ◆${rank ? `  ·  RANK ${rank}` : ''}`;
    const hold = 2200 + tier * 400;
    if (serve) {
      if (serve !== arena.tavernServe || document.hidden || catchingUp) return;
      serve({ ...prize, title: NAMES[tier], sub, hold, noticeOnly: demo });
    } else showBanner(NAMES[tier], { level: 3 + tier, kind: 'finale', rainbow: tier >= 3, color: COLORS[tier], sub, entrance: 'letters', hold });
    const styles = ['fireworks', 'fountain', 'sunburst'];
    if (tier >= 2) styles.push('starfall', 'ripple');
    if (tier >= 3) styles.push('lightning', 'spiral');
    if (arena?.tavernFx) return arena.tavernFx(5, 'finale', styles, tier);
    if (calm) return;
    fx.celebrate({ level: 5, color: COLORS[tier], rainbow: tier >= 3, styles });
    setAppShake(Math.max(appShake, 14 + tier * 4));
  }, hit * 1000);
}

// The HUD (Cr, LV, the XP bar) is written only when a value changes: writing the same text again still makes the
// browser lay the page out again.
const hudLast = { cr: NaN, lv: NaN, into: NaN, need: NaN };
export function hudFrame(dt) {
  const target = econ.dopa;
  if (hud.shown < target) hud.shown = Math.min(target, hud.shown + Math.max(1, (target - hud.shown) * Math.min(1, dt * 6)));
  else hud.shown = target;
  const cr = Math.floor(hud.shown);
  if (cr !== hudLast.cr) {
    // below 0 (a debt from the idle ARENA's games, casino.js): the number with its minus, and DEBT next to it
    if ((cr < 0) !== (hudLast.cr < 0)) document.body.classList.toggle('in-debt', cr < 0);
    hudLast.cr = cr;
    hud.val.textContent = fmtBig(cr);
    for (const el of hud.copies) el.textContent = fmtBig(cr); // a phone's copies (index.html .m-cr-val)
  }
  if (econ.level !== hudLast.lv) {
    hudLast.lv = econ.level;
    hudEls.lv.textContent = `LV ${econ.level}`;
  }
  const need = econ.xpFor(econ.level);
  const into = Math.max(0, econ.xpInto);
  if (into !== hudLast.into || need !== hudLast.need) {
    hudLast.into = into;
    hudLast.need = need;
    hudEls.fill.style.transform = `scaleX(${Math.min(1, into / need)})`;
    hudEls.xp.textContent = `${fmtBig(into)} / ${fmtBig(need)} XP`;
  }
}

// ── demo / attract mode ───────────────────────────────────────────────
const DEMO_TEXT = t('main.demo.text');
let demoRunning = false;

// during a demo turn a bot plays the raid: rush, throw glyphs, LINE BREAKER, rockets
export const demoBot = {
  on: false,
  t: 0,
  acc: 0,
  n: 0,
  beamAt: -1,
  step(dt) {
    if (!this.on) return;
    if (encounter.active && !params.has('hold') && performance.now() > encounter.armedAt + 1100) {
      decide('allow', true);
      return;
    }
    // SKILL CAST: hit the gold zone (mostly perfect, sometimes just good)
    const cast = arena.scene === 'tool' && arena.focusCast();
    if (cast && arena.t >= cast.lockUntil) {
      const d = Math.abs(((((cast.needle - cast.zone.a) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      if (d <= cast.zone.core * (Math.random() < 0.75 ? 0.35 : 1.4)) {
        const r = $('arena').getBoundingClientRect();
        arena.click({ clientX: r.left + cast.px, clientY: r.top + cast.py }, true);
      }
    }
    if (!arena.raidAlive()) return;
    this.t += dt;
    this.acc += dt;
    const bp = arena.bossPos();
    const c = this.t % 6.5;
    const jx = () => bp.x + (Math.random() - 0.5) * bp.R;
    const jy = () => bp.y + (Math.random() - 0.5) * bp.R;
    if (c < 2.4) {
      if (this.acc >= 0.085) {
        this.acc = 0;
        if (this.n++ % 12 === 0) arena.playerSmash(jx(), jy(), Math.random() < 0.15);
        else arena.playerFlurry(jx(), jy());
      }
    } else if (c < 3.8) {
      if (this.acc >= 0.1) {
        this.acc = 0;
        arena.typeAttack(DEMO_TEXT[this.n++ % DEMO_TEXT.length], Math.random() < 0.08);
      }
    } else if (c < 4.4) {
      const cycle = Math.floor(this.t / 6.5);
      if (this.beamAt !== cycle) {
        this.beamAt = cycle;
        arena.lineAttack(28);
      }
    } else if (c < 5.4 && this.acc >= 0.05) {
      this.acc = 0;
      arena.wheelAttack(110 + Math.random() * (arena.h - 160));
    }
  },
};
export async function runDemo() {
  if (busy || demoRunning) return;
  demoRunning = true;
  const el = $('input');
  el.focus();
  el.value = '';
  for (const ch of Array.from(DEMO_TEXT)) {
    composer.simulate(ch);
    await new Promise((r) => setTimeout(r, ch === '\n' ? 420 : 45 + Math.random() * 70));
  }
  await new Promise((r) => setTimeout(r, 500));
  demoRunning = false;
  demoBot.on = true;
  demoBot.t = 0;
  composer.send();
}
