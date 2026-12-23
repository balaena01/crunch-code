import { C, TIERS, tierIndex, multTierIndex, fmt } from './theme.js';
import { t } from './i18n.js';
import { mountSearch } from './search.js';

// the colour stage each heat tier unlocks (style.css :root[data-tier]); named in the tier-up banner
const STAGE_TAG = ['', '4 COLOR', '16 COLOR', '256 COLOR', 'FULL COLOR', 'RAINBOW', 'RAINBOW MAX'];

// Combo engine for the prompt box.
//  - every keystroke: combo +1 (crit = +5), sparks at the caret, a pentatonic glint
//  - Enter: the line is confirmed → gain = combo × mult, then mult += combo × rate
//    (so the next line is scored with the multiplier this line built)
//  - idle longer than the chain window: the multiplier drains back toward x1
//  - Ctrl/Cmd+Enter: send. The draft's total score becomes drill POWER for the prefill, and POWER × MULT
//    with the colour stage it reached is carried into the battle (heat.js), so sending never turns the
//    screen back to black and white
// While the AI works (isBusy), the HUD belongs to the battle: you can write a draft, but it scores nothing and
// shows nothing (no combo, sparks, sounds, tier-ups, colour stage). SEND then hands the draft to onSendBusy as it
// is (queued for the next turn, or told to this turn with Ctrl+Shift+Enter): no drill, no POWER carried. When the
// turn ends the typing numbers come back from 0, even with a draft left in the box.

const MIRROR_PROPS = [
  'boxSizing', 'width', 'height', 'overflowX', 'overflowY', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth',
  'borderLeftWidth', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontStyle', 'fontVariant', 'fontWeight',
  'fontStretch', 'fontSize', 'lineHeight', 'fontFamily', 'textAlign', 'textTransform', 'textIndent', 'letterSpacing',
  'wordSpacing', 'tabSize', 'whiteSpace', 'wordWrap', 'wordBreak',
];

let mirror = null;
function caretXY(ta) {
  if (!mirror) {
    mirror = document.createElement('div');
    mirror.setAttribute('aria-hidden', 'true');
    document.body.appendChild(mirror);
  }
  const cs = getComputedStyle(ta);
  const s = mirror.style;
  MIRROR_PROPS.forEach((p) => (s[p] = cs[p]));
  s.position = 'absolute';
  s.visibility = 'hidden';
  s.top = '0';
  s.left = '-9999px';
  s.whiteSpace = 'pre-wrap';
  s.wordWrap = 'break-word';
  s.overflow = 'hidden';
  const pos = ta.selectionEnd ?? ta.value.length;
  mirror.textContent = ta.value.slice(0, pos);
  const span = document.createElement('span');
  span.textContent = ta.value.slice(pos) || '.';
  mirror.appendChild(span);
  const r = ta.getBoundingClientRect();
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  return {
    x: Math.min(r.right - 8, r.left + parseFloat(cs.borderLeftWidth) + span.offsetLeft - ta.scrollLeft),
    y: Math.max(r.top + 8, Math.min(r.bottom - 8, r.top + parseFloat(cs.borderTopWidth) + span.offsetTop - ta.scrollTop + lh / 2)),
  };
}

export class Composer {
  // onStage(stage): the colour stage the typing has reached (heat.js decides what the screen shows)
  // onLaunch(info): SEND, just before the composer empties: { power, mult, lines, stage }
  // steerOnEnter(): whether Ctrl+Enter also means TELL NOW in the focused session.
  constructor({ el, sfx, fx, econ, ui, hudTarget, onBeforeSend, onSend, onSendBusy, onKick, onLine, onTierUp, isBusy, hasAttachments, canSend, onStage, onLaunch, steerOnEnter }) {
    this.steerOnEnter = steerOnEnter;
    Object.assign(this, { el, sfx, fx, econ, ui, hudTarget, onBeforeSend: onBeforeSend || null, onSend, onSendBusy, onKick, onLine, onTierUp, isBusy, hasAttachments, canSend, onStage: onStage || (() => {}), onLaunch: onLaunch || (() => {}) });
    this.combo = 0;
    this.mult = 1;
    this.power = 0;
    this.lines = 0;
    this.lastKey = 0;
    this.draining = false;
    this.tier = 0; // combo tier
    this.multTier = 0; // chain-multiplier tier
    this.uiTier = -1;
    this.heat = 0;

    el.addEventListener('keydown', (e) => this.onKeyDown(e));
    el.addEventListener('paste', (e) => this.onPaste(e));
    mountSearch();
    this.render();
  }

  // the AI works: typing is a quiet draft (see the top of this file)
  quiet() {
    return !!(this.isBusy && this.isBusy());
  }

  // a turn began: the typing numbers go back to 0 without touching the HUD (the battle has it now)
  hold() {
    this.combo = 0;
    this.mult = 1;
    this.power = 0;
    this.lines = 0;
    this.tier = 0;
    this.multTier = 0;
    this.draining = false;
    if (this.uiTier > 0) {
      // the typing's colour stage is let go: the screen follows the battle (heat.js)
      this.uiTier = 0;
      this.onStage(0);
    }
  }

  // the box is read only (the character studio, studio.js): no typing counts, nothing is pasted or sent
  locked() {
    return !!this.el.readOnly;
  }

  onKeyDown(e) {
    this.sfx.init();
    if (this.locked()) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.preventDefault(); // Ctrl+Enter sends nothing
      return; // no COMBO, no sparks, no key sound
    }
    const ime = e.isComposing || e.keyCode === 229;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !ime) {
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (e.repeat || this.el.disabled) return;
      this.send({ steer: e.shiftKey || (e.ctrlKey && !e.altKey && this.steerOnEnter?.()) });
      return;
    }
    if (this.quiet()) return; // a draft while the AI works: the keys only type
    if (e.key === 'Enter' && !ime) {
      this.confirmLine();
      return;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      if (this.combo > 0) this.combo--;
      this.lastKey = performance.now();
      this.sfx.backspace();
      this.render();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const printable = e.key.length === 1 || e.key === 'Process' || ime;
    if (!printable) return;
    if (e.repeat) {
      // held keys type, but don't farm combo
      this.sfx.key('key', 0, false);
      return;
    }
    this.hit(e.key === ' ' ? 'space' : 'key', e.key);
  }

  hit(kind = 'key', key = '') {
    const now = performance.now();
    const crit = Math.random() < this.econ.effect('crit');
    this.combo += crit ? 5 : 1;
    this.lastKey = now;
    this.draining = false;
    this.econ.stat('keys', 1);
    if (crit) this.econ.stat('crits', 1);

    const p = caretXY(this.el);
    const ti = tierIndex(this.combo);
    const tierColor = TIERS[ti].color;
    this.sfx.key(kind, this.combo, crit);
    this.fx.burst(p.x, p.y, {
      count: 3 + ti * 2 + (crit ? 18 : 0),
      colors: crit ? [C.lemon, '#fff', C.orange] : [tierColor, C.pink, C.cyan],
      speed: 140 + ti * 40 + (crit ? 220 : 0),
      life: 0.45,
      size: 2 + ti * 0.3,
    });
    if (crit) {
      this.fx.text(p.x, p.y - 18, 'CRIT ×5', { color: C.lemon, size: 18 });
      this.fx.ring(p.x, p.y, { color: C.lemon, radius: 46 });
    }
    if (ti > this.tier) this.tierUp(ti, TIERS[ti].label, `COMBO ${this.combo}`, 'combo');
    this.tier = ti;
    this.ui.combo.animate([{ transform: 'scale(1.35) rotate(-4deg)' }, { transform: 'scale(1)' }], { duration: 140, easing: 'cubic-bezier(.2,1.6,.4,1)' });
    if (this.onKick) this.onKick(Math.min(1, this.combo / 150), crit, key);
    this.render();
  }

  // a heat tier was reached: the combo box erupts and main stages a celebration
  tierUp(level, label, sub, kind = 'combo') {
    const t = TIERS[level];
    const r = this.ui.box.getBoundingClientRect();
    this.ui.box.animate(
      [{ transform: 'scale(1.55) rotate(-3deg)', filter: 'brightness(2.2)' }, { transform: 'scale(0.94) rotate(1deg)', offset: 0.45 }, { transform: 'scale(1)', filter: 'brightness(1)' }],
      { duration: 520, easing: 'cubic-bezier(.2,1.5,.4,1)' },
    );
    // a tier above the current colour stage unlocks a new one: say so under the banner
    if (level > this.uiTier && STAGE_TAG[level]) sub = `${sub} · ${STAGE_TAG[level]}`;
    if (this.onTierUp) this.onTierUp({ level, label, sub, kind, color: t.color, rainbow: !!t.rainbow, x: r.left + r.width / 2, y: r.top + r.height / 2 });
  }

  confirmLine() {
    if (this.combo <= 0) {
      this.sfx.enterEmpty();
      return;
    }
    const combo = this.combo;
    const gain = Math.round(combo * this.mult);
    const before = this.mult;
    this.mult = Math.round((this.mult + combo * this.econ.effect('rate')) * 100) / 100;
    this.power += gain;
    this.lines++;
    this.econ.add(gain, 'combo');
    this.econ.stat('lines', 1);
    this.econ.stat('bestCombo', combo, 'max');
    this.econ.stat('bestMult', this.mult, 'max');
    this.sfx.confirm(combo, this.mult);
    if (this.onLine) this.onLine(combo, gain);
    const mt = multTierIndex(this.mult);
    if (mt > this.multTier) {
      this.multTier = mt;
      this.tierUp(mt, `CHAIN ×${TIERS[mt].mult}`, TIERS[mt].label, 'chain');
    }

    const p = caretXY(this.el);
    this.fx.text(p.x + 30, p.y - 6, `+${fmt(gain)}`, { color: C.lemon, size: 26, life: 1.1 });
    this.fx.text(p.x + 30, p.y + 20, `${combo} × ${before.toFixed(2)}`, { color: C.dim, size: 13, life: 0.9, vy: -30 });
    this.fx.ring(p.x, p.y, { color: C.mint, radius: 70 });
    this.fx.burst(p.x, p.y, { count: 18 + Math.min(40, combo / 2), colors: [C.mint, C.lemon, C.pink], speed: 380, life: 0.7 });
    const box = this.ui.box.getBoundingClientRect();
    const target = this.hudTarget();
    const coins = Math.min(14, 3 + Math.floor(Math.log2(gain + 1)));
    for (let i = 0; i < coins; i++) {
      this.fx.coin(box.left + box.width / 2, box.top + 20, target.x, target.y, { delay: i * 0.035, onArrive: () => this.sfx.coin() });
    }
    this.ui.mult.animate([{ transform: 'scale(1.5)', color: C.lemon }, { transform: 'scale(1)' }], { duration: 380, easing: 'cubic-bezier(.2,1.6,.4,1)' });
    this.combo = 0;
    this.tier = 0;
    this.lastKey = performance.now();
    this.render();
  }

  onPaste(e) {
    if (this.locked()) {
      e.preventDefault();
      return;
    }
    const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if (!text || this.quiet()) return;
    const bonus = Math.min(120, Math.round(Math.sqrt(text.length) * 2));
    this.combo += bonus;
    this.lastKey = performance.now();
    this.sfx.init();
    this.sfx.pasteBomb();
    const r = this.el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    this.fx.text(x, y - 10, `PASTE BOMB +${bonus}`, { color: C.orange, size: 28, life: 1.2 });
    this.fx.ring(x, y, { color: C.orange, radius: 220, width: 8 });
    this.fx.burst(x, y, { count: 80, colors: [C.orange, C.lemon, C.red], speed: 620, life: 0.9, size: 3 });
    if (this.onKick) this.onKick(1, true);
    this.render();
  }

  // steer: tell the running turn now (B) instead of queueing for the next one (A); only while the AI works
  async send({ steer = false } = {}) {
    if (this.locked() || this.checkingSend) return;
    let text = this.el.value.trim();
    let hasAtt = this.hasAttachments && this.hasAttachments();
    if (!text && !hasAtt) {
      this.sfx.deny();
      this.el.animate([{ transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 180 });
      return;
    }
    if (this.onBeforeSend && this.onBeforeSend(text, { steer, hasAtt })) return;
    if (this.quiet()) {
      // the AI works: the draft is handed over as it is. No drill, no POWER carried, the battle keeps the HUD
      if (!this.onSendBusy) return;
      this.el.value = '';
      this.onSendBusy(text, { steer });
      return;
    }
    if (this.canSend) {
      const verdict = this.canSend();
      let ok;
      if (verdict && typeof verdict.then === 'function') {
        this.checkingSend = true;
        try {
          ok = await verdict;
        } finally {
          this.checkingSend = false;
        }
        if (this.locked() || this.quiet()) return;
        text = this.el.value.trim();
        hasAtt = this.hasAttachments && this.hasAttachments();
        if (!text && !hasAtt) return;
      } else {
        ok = verdict;
      }
      if (!ok) return; // e.g. the session's folder or model isn't usable: keep the draft
    }
    if (this.combo > 0) this.confirmLine();
    const info = { power: this.power, mult: this.mult, lines: this.lines, stage: Math.max(0, this.uiTier) };
    this.onLaunch(info); // the battle takes the score and the colour over before the box empties
    this.el.value = '';
    this.combo = 0;
    this.mult = 1;
    this.power = 0;
    this.lines = 0;
    this.tier = 0;
    this.multTier = 0;
    this.render();
    this.onSend(text, info);
  }

  // a spoken phrase arrives as one line: its characters feed the combo, then it is confirmed
  voiceLine(text) {
    const t = String(text || '').trim();
    if (!t || this.locked()) return;
    const el = this.el;
    const pre = el.value && !el.value.endsWith('\n') ? '\n' : '';
    el.value += pre + t;
    el.selectionStart = el.selectionEnd = el.value.length;
    el.scrollTop = el.scrollHeight;
    if (this.quiet()) {
      // a draft while the AI works: the words are written, nothing is scored
      el.value += '\n';
      el.selectionStart = el.selectionEnd = el.value.length;
      return;
    }
    this.combo += Math.min(80, Array.from(t).length);
    this.lastKey = performance.now();
    this.draining = false;
    const ti = tierIndex(this.combo);
    if (ti > this.tier) this.tierUp(ti, TIERS[ti].label, `VOICE ${this.combo}`, 'combo');
    this.tier = ti;
    this.confirmLine();
    el.value += '\n';
    el.selectionStart = el.selectionEnd = el.value.length;
  }

  // used by demo/attract mode
  simulate(ch) {
    const el = this.el;
    if (ch === '\n') {
      this.confirmLine();
    } else {
      this.hit(ch === ' ' ? 'space' : 'key', ch);
    }
    const s = el.selectionStart;
    el.value = el.value.slice(0, s) + ch + el.value.slice(el.selectionEnd);
    el.selectionStart = el.selectionEnd = s + ch.length;
    el.scrollTop = el.scrollHeight;
  }

  tick(dt) {
    const idle = (performance.now() - this.lastKey) / 1000;
    const win = this.econ.effect('chain');
    const active = this.combo > 0 || this.mult > 1;
    const fill = active ? Math.max(0, 1 - idle / win) : 0;
    if (active && idle > win && this.mult > 1) {
      if (!this.draining) {
        this.draining = true;
        this.sfx.drain();
      }
      this.mult = Math.max(1, this.mult - dt * Math.max(0.25, this.mult * 0.22));
      this.multTier = Math.min(this.multTier, multTierIndex(this.mult));
      this.render();
    }
    // written only when it changes (the same value again still costs the browser a style pass)
    const chain = `scaleX(${fill})`;
    if (chain !== this.chainShown) {
      this.chainShown = chain;
      this.ui.chain.style.transform = chain;
    }
    this.ui.box.classList.toggle('draining', this.draining && this.mult > 1);
    const targetHeat = Math.min(1, this.combo / 160 + (this.mult - 1) / 25) * Math.min(1, fill + 0.2);
    this.heat += (targetHeat - this.heat) * Math.min(1, dt * 4);
    return this.heat;
  }

  render() {
    if (this.quiet()) return; // the HUD shows the battle while the AI works (main.js battleBox)
    const ti = tierIndex(this.combo);
    const ui = Math.max(ti, multTierIndex(this.mult));
    this.ui.combo.textContent = fmt(this.combo);
    this.ui.tier.textContent = TIERS[ti].label || (ui > 0 ? `CHAIN ${TIERS[ui].label}` : 'COMBO');
    this.ui.box.style.setProperty('--tier', ui > 0 ? 'var(--acc)' : 'var(--ink)');
    if (ui !== this.uiTier) {
      // the typing's colour stage; heat.js turns it (with the battle's) into the screen's data-tier
      this.uiTier = ui;
      this.onStage(ui);
    }
    this.ui.mult.textContent = `x${this.mult.toFixed(2)}`;
    this.ui.power.textContent = fmt(this.power + Math.round(this.combo * this.mult));
  }
}
