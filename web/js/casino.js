// The idle ARENA's three modes: TAP (the arena as it is: every tap pays Cr), DOUBLE UP and HOLD'EM (Cr games;
// server/casino.js deals the cards and moves the Cr). The mode buttons sit in the arena's top left corner while no AI
// works (the IDLE scene and no turn running). A game covers the arena. Typing in the input puts the arena back to
// TAP, and so does a turn starting. A game left halfway is kept by the server and is there again when its mode is
// opened (on this page or another one).
// The dealer (the CPU at HOLD'EM) is the mascot picked in GUILD → CHARACTERS: its face (kujira.js, the same faces as
// next to the input) reacts to the cards, and its cut-ins (cutin.js) come at the big moments.
import { t } from './i18n.js';
import { api } from './api.js';
import { fmt, fmtBig } from './theme.js';
import { Kujira } from './kujira.js';

const MODES = [
  ['tap', 'TAP'],
  ['double', 'DOUBLE UP'],
  ['holdem', "HOLD'EM"],
];
// the suits as text, not as colour emoji (U+FE0E asks for the text form)
const SUIT = { S: '♠︎', H: '♥︎', D: '♦︎', C: '♣︎' };
const RED = new Set(['H', 'D']);

function el(tag, cls = '', text = null) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

// a card: name 'AS' / 'TD' (rank, suit), or null for a card face down. at: when it comes in (s), or null to just be there
function cardEl(name, { at = null, cls = '', tag = 'div' } = {}) {
  const c = el(tag, `cz-card${cls ? ` ${cls}` : ''}`);
  if (!name) c.classList.add('back');
  else {
    if (RED.has(name[1])) c.classList.add('red');
    c.append(el('b', '', name[0] === 'T' ? '10' : name[0]), el('i', '', SUIT[name[1]] || '?'));
  }
  if (at != null) {
    c.classList.add('cz-in');
    c.style.animationDelay = `${at.toFixed(2)}s`;
  }
  return c;
}

// a table's blinds: 1/100 and 1/50 of the BUY-IN (the same rule as server/casino.js blindsOf)
function blindsOf(buyIn) {
  const sb = Math.max(1, Math.round(buyIn / 100));
  return [sb, sb * 2];
}

// the BUY-IN chosen last on this device
const BUYIN_KEY = 'crunch:holdem-buyin';
function loadBuyIn() {
  try {
    return Number(localStorage.getItem(BUYIN_KEY)) || 0;
  } catch {
    return 0;
  }
}
function saveBuyIn(n) {
  try {
    localStorage.setItem(BUYIN_KEY, String(n));
  } catch {
    /* this page only */
  }
}

const late = (node, at) => {
  node.classList.add('cz-late');
  node.style.animationDelay = `${at.toFixed(2)}s`;
  return node;
};

export class Casino {
  // wrap: the arena's box (.arena-wrap). isIdle(): no AI works and the arena shows IDLE. onMode(mode): the mode
  // changed (main.js puts the game's line under the arena). flyCoins / celebrate / toast: main.js
  // onTabs(shown): the mode buttons came or went (the arena moves its top line below them). mascot: the dealer's
  // character id. tier(): the screen's colour stage (the face is drawn in it). cutin(kind, text): cutin.js show
  // say(text): the dealer's words in the bubble next to くじら by the input (main.js)
  constructor({ wrap, econ, sfx, isIdle, onMode = () => {}, onTabs = () => {}, flyCoins = () => {}, celebrate = () => {}, toast = () => {}, mascot = 'kujira', tier = () => 0, cutin = () => {}, say = () => {} }) {
    this.wrap = wrap;
    this.say = say;
    this.econ = econ;
    this.sfx = sfx;
    this.isIdle = isIdle;
    this.onMode = onMode;
    this.onTabs = onTabs;
    this.tier = tier;
    this.cutin = cutin;
    // the dealer's face: one element, moved into each table as it is drawn
    this.face = el('div', 'cz-face');
    const cv = el('canvas');
    cv.width = cv.height = 32;
    this.face.appendChild(cv);
    this.dealer = new Kujira(this.face);
    this.dealerName = '';
    this.raf = 0;
    this.setMascot(mascot);
    this.flyCoins = flyCoins;
    this.celebrate = celebrate;
    this.toast = toast;
    this.mode = 'tap';
    this.S = null; // the tables as the server last said (server/casino.js view)
    this.pending = false;
    this.lockUntil = 0; // the cards are still coming in: buttons wait
    this.timers = [];
    this.last = { double: null, holdem: null }; // what was drawn last, to tell what is new

    this.tabs = el('div', 'cz-tabs');
    this.tabs.hidden = true; // sync() below shows them (and tells onTabs)
    this.tabs.setAttribute('role', 'tablist');
    this.tabs.setAttribute('aria-label', t('casino.tabs.aria'));
    this.tabBtns = {};
    for (const [id, label] of MODES) {
      const b = el('button', 'cz-tab', label);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.title = t(`casino.tab.${id}`);
      b.addEventListener('click', () => {
        this.sfx.init();
        this.setMode(id);
      });
      this.tabBtns[id] = b;
      this.tabs.appendChild(b);
    }
    this.panel = el('div', 'cz-panel');
    this.panel.hidden = true;
    this.body = el('div', 'cz-body');
    this.panel.appendChild(this.body);
    wrap.append(this.panel, this.tabs);
    this.paintTabs();
    this.sync();
  }

  // ── the dealer ─────────────────────────────────────────────────────────
  // the mascot changed (GUILD → CHARACTERS): its face and its name at the table
  setMascot(id) {
    const mascot = id || 'kujira';
    if (mascot === this.mascot) return;
    const first = this.mascot === undefined;
    this.mascot = mascot;
    if (!first || mascot !== 'kujira') this.dealer.loadPortrait(mascot); // a new face object loads くじら's by itself
    this.dealerName = '';
    fetch(`/assets/characters/${encodeURIComponent(mascot)}/character.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => {
        if (this.mascot !== mascot) return;
        this.dealerName = (m && typeof m.name === 'string' && m.name.trim().slice(0, 24)) || '';
        this.redraw();
      })
      .catch(() => {});
  }

  get name() {
    return this.dealerName || 'DEALER';
  }

  // the face runs only while a table is open: it reacts (react), thinks while the cards come in, and looks at you
  // when it is your move
  faceLoop() {
    if (this.raf) return;
    let last = performance.now();
    const step = (now) => {
      if (this.mode === 'tap') {
        this.raf = 0;
        return;
      }
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const busy = now < this.lockUntil;
      const H = this.mode === 'holdem' && this.S && this.S.holdem;
      this.dealer.frame(dt, { tier: this.tier(), needYou: !busy && !!(H && H.mine && !H.done), scene: busy ? 'think' : 'idle' });
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  // the dealer's name arrived: written where the table shows it
  redraw() {
    this.body.querySelectorAll('.cz-dname').forEach((n) => (n.textContent = this.name));
  }

  // the dealer's name with its face (a fresh copy of the name each time; the face is the one element)
  dealerTag(cls = '') {
    const tag = el('div', `cz-who${cls ? ` ${cls}` : ''}`);
    tag.append(this.face, el('span', 'cz-dname', this.name));
    return tag;
  }

  // ── which mode ─────────────────────────────────────────────────────────
  // called when the scene or the turn changes: the buttons only while nothing runs; anything else goes back to TAP
  sync() {
    const idle = !!this.isIdle();
    if (this.tabs.hidden === idle) this.onTabs(idle);
    this.tabs.hidden = !idle;
    if (!idle && this.mode !== 'tap') this.setMode('tap');
  }

  // typing started: the usual arena again
  toTap() {
    if (this.mode !== 'tap') this.setMode('tap');
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.clearTimers();
    this.paintTabs();
    this.panel.hidden = mode === 'tap';
    this.panel.dataset.game = mode;
    this.onMode(mode);
    if (mode === 'tap') return;
    this.sfx.tick();
    this.last[mode] = null; // drawn fresh: what is on the table just shows
    this.render();
    this.refresh();
    this.faceLoop();
  }

  paintTabs() {
    for (const [id, b] of Object.entries(this.tabBtns)) {
      const on = id === this.mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      const T = this.S && this.S[id];
      b.classList.toggle('live', !!(T && !T.done)); // a game left halfway
    }
  }

  clearTimers() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
    this.lockUntil = 0;
  }

  later(at, fn) {
    this.timers.push(setTimeout(fn, at * 1000));
  }

  // ── talking to the server ──────────────────────────────────────────────
  async refresh() {
    try {
      const r = await api('GET', '/api/casino');
      this.take(r);
    } catch {
      /* the lobby stays as it is; a move says when the server cannot be reached */
    }
  }

  take(r) {
    if (r && r.progress) this.econ.apply(r.progress);
    if (r && r.casino) {
      this.S = r.casino;
      this.paintTabs();
      if (this.mode !== 'tap') this.render();
    }
  }

  // a move on the open game: { action, pick }. The Cr this page just earned go first (they may pay the bet)
  async send(game, action, extra = {}) {
    if (this.pending || performance.now() < this.lockUntil) return;
    this.pending = true;
    this.body.classList.add('cz-busy');
    if (action === 'start') this.started = game; // the table this page opens gets the dealer's cut-in
    this.pressed = `${game}:${action}`; // what this page pressed: its answer is played (the flip, the payout)
    const T = this.S && this.S[game];
    try {
      await this.econ.flush();
      const r = await api('POST', '/api/casino', { game, action, step: T && !T.done ? T.step : undefined, ...extra });
      this.take(r);
    } catch (err) {
      const body = err && err.body;
      if (body && body.casino) this.take(body);
      const code = body && body.error;
      if (code === 'changed' || code === 'busy' || code === 'over') this.toast(t('casino.err.changed'));
      else if (err && err.status === 400) this.toast(t('casino.err.amount'));
      else this.toast(t('casino.err.offline'));
    } finally {
      this.pressed = null;
      this.pending = false;
      this.body.classList.remove('cz-busy');
    }
  }

  render() {
    if (this.mode === 'double') this.renderDouble();
    else if (this.mode === 'holdem') this.renderHoldem();
  }

  // under a button that takes a bet: when the Cr are not there, the bet makes a debt (the balance it leaves)
  debtNote(cost) {
    const n = el('div', 'cz-note');
    const left = Math.floor(this.econ.dopa - cost);
    n.textContent = left < 0 ? t('casino.debt', { n: fmtBig(left) }) : '';
    return n;
  }

  button(label, onClick, cls = '') {
    const b = el('button', `cz-btn${cls ? ` ${cls}` : ''}`, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  // ── DOUBLE UP ──────────────────────────────────────────────────────────
  // Two buttons, COLLECT and DOUBLE UP. Each DOUBLE UP turns the dealer's card, then yours. Every win in a row makes
  // the show bigger (heat = the wins in a row, data-heat on the box): a longer drumroll before your card, the box
  // shakes and glows harder, the banner from the 2nd win (its level goes up with the wins), the dealer's cut-in from
  // the 4th, the rainbow from the 6th
  renderDouble() {
    const S = this.S;
    const D = S && S.double;
    const prev = this.last.double;
    this.last.double = D ? { id: D.id, step: D.step, phase: D.phase } : null;
    if (prev && D && prev.id === D.id && prev.step === D.step) return; // nothing new
    this.clearTimers();
    const body = this.body;
    body.textContent = '';
    body.classList.remove('cz-hit', 'cz-bust');
    const bet = (S && S.bet) || 1000;
    const live = !!D && !D.done;
    // this page pressed DOUBLE UP and the cards came back: they are turned one by one
    const flip = !!D && this.pressed === 'double:double' && D.dealer && (D.phase === 'won' || D.phase === 'draw' || D.phase === 'lost');
    const before = !D ? 0 : D.phase === 'won' ? D.round - 1 : D.round; // the wins in a row before this flip
    // the colour of the wins so far; a flip shows the new one when your card is turned (flipFx)
    this.setHeat(flip ? before : live ? D.round : 0);
    const wait = flip ? Math.min(1.6, 0.5 + before * 0.13) : 0; // the drumroll before your card: longer with every win
    const done = flip ? wait + 0.3 : 0;

    const head = el('div', 'cz-head');
    head.append(el('span', 'cz-meta', live && D.round ? `×${fmtBig(2 ** D.round)} · ${t('casino.double.streak', { n: D.round })}` : `BET ${fmt(bet)} Cr`));
    body.appendChild(flip ? late(head, done) : head); // the new count only once your card is turned

    // the dealer's card VS yours
    const stage = el('div', 'cz-dbl');
    const dealerBox = el('div', 'cz-dealer');
    const dealerCard = cardEl(D ? D.dealer : null, { at: flip ? 0 : null, cls: `big${flip ? ' flip' : ''}` });
    dealerBox.append(this.dealerTag(), dealerCard);
    const youBox = el('div', 'cz-dealer you');
    const yourCard = cardEl(D ? D.card : null, { at: flip ? wait : null, cls: `big${flip ? ' flip' : ''}` });
    const mark = !D || !D.card ? '' : D.phase === 'lost' ? 'lose' : D.phase === 'draw' ? 'tie' : 'win';
    if (mark) yourCard.classList.add(mark);
    const youTag = el('div', 'cz-who');
    youTag.appendChild(el('span', 'cz-yname', 'YOU'));
    youBox.append(yourCard, youTag);
    stage.append(dealerBox, el('span', 'cz-vs', 'VS'), youBox);
    body.appendChild(stage);

    // the pot, big: what COLLECT pays now
    const potBox = el('div', 'cz-potbig');
    potBox.append(el('small', '', live ? 'POT' : 'BET'), el('b', '', `${fmtBig(live ? D.pot : bet)}`), el('small', '', 'Cr'));
    body.appendChild(flip ? late(potBox, done) : potBox);

    // what happened
    const msg = el('div', 'cz-msg');
    if (!D) {
      const rules = el('ul', 'cz-rules');
      for (const k of ['rule1', 'rule2', 'rule3']) rules.appendChild(el('li', '', t(`casino.double.${k}`)));
      msg.appendChild(rules);
    } else if (D.phase === 'won') msg.append(el('b', 'win', 'WIN'), document.createTextNode(` ${D.round >= ((S && S.maxRounds) || 40) ? t('casino.double.max', { n: D.round }) : t('casino.double.won', { n: D.round })}`));
    else if (D.phase === 'draw') msg.append(el('b', 'tie', 'DRAW'), document.createTextNode(` ${t('casino.double.tie')}`));
    else if (D.phase === 'lost') msg.append(el('b', 'lose', 'LOSE'), document.createTextNode(` ${t('casino.double.lost', { n: fmtBig(D.lostPot) })}`));
    else if (D.phase === 'collected') msg.append(el('b', 'win', `+${fmtBig(D.paid)} Cr`), document.createTextNode(` ${t('casino.double.collected')}`));
    body.appendChild(flip ? late(msg, done) : msg);

    // the two buttons
    const acts = el('div', 'cz-acts');
    const maxed = live && D.round >= ((S && S.maxRounds) || 40);
    const collect = this.button(live ? `COLLECT ${fmtBig(D.pot)} Cr` : 'COLLECT', () => this.send('double', 'collect'), live ? 'main' : 'dim');
    collect.disabled = !live;
    const up = this.button(live ? `DOUBLE UP → ${fmtBig(D.pot * 2)}` : `DOUBLE UP · ${fmt(bet)} Cr`, () => this.send('double', 'double'), live ? 'hot' : 'main');
    up.disabled = maxed;
    acts.append(collect, up);
    body.appendChild(flip ? late(acts, done) : acts);
    if (!live) body.appendChild(this.debtNote(bet));

    if (flip) {
      this.lockUntil = performance.now() + done * 1000;
      this.later(0, () => this.sfx.cardDeal(0));
      // the drumroll grows with the wins in a row
      this.later(0.12, () => this.sfx.drumroll({ dur: Math.max(0.25, wait - 0.12), vol: Math.min(0.13, 0.05 + before * 0.01) }));
      this.later(wait, () => this.flipFx(D, before));
    }
    // the pot paid out: coins fly to the counter
    if (D && D.phase === 'collected' && this.pressed === 'double:collect') this.payFx(D.paid, D.paid / bet);
  }

  // the wins in a row as the box's colour and glow (casino.css: --heat 0–10, data-band 1–5)
  setHeat(wins) {
    const h = Math.max(0, Math.min(10, wins || 0));
    this.body.dataset.band = String(h ? Math.ceil(h / 2) : 0);
    this.body.style.setProperty('--heat', String(h));
  }

  // your card is turned: the show for a win grows with the wins in a row (r); a loss after a long run is a BUST
  flipFx(D, before) {
    const body = this.body;
    this.setHeat(D.done ? 0 : D.round);
    const hit = (cls) => {
      body.classList.remove(cls);
      void body.offsetWidth; // the animation starts again
      body.classList.add(cls);
    };
    if (D.phase === 'won') {
      const r = D.round;
      this.sfx.cardReveal(Math.min(4, r - 1));
      this.sfx.jangle(8 + Math.min(10, r) * 4, 0.4 + Math.min(10, r) * 0.08, 0.05);
      if (r === 1) this.sfx.lucky();
      hit('cz-hit');
      this.dealer.react('fail', 2.2); // the dealer lost this one
      if (r >= 2) this.celebrate(Math.min(5, r - 1), `DOUBLE UP ×${fmtBig(2 ** r)}`, { kind: 'money', rainbow: r >= 6, sub: `POT ${fmtBig(D.pot)} Cr` });
      if (r >= 4) this.later(0.25, () => this.cutin('peak', `×${fmtBig(2 ** r)}`));
      if (r >= 5) this.later(0.4, () => this.say(t('casino.say.hot')));
    } else if (D.phase === 'draw') this.sfx.cardReveal(0);
    else {
      this.sfx.fail();
      hit('cz-bust');
      this.dealer.react('done', 2.2);
      if (before >= 3) this.later(0.2, () => this.cutin('oops', 'BUST'));
    }
  }

  // Cr paid back: the coins fly from the arena to the Cr counter, louder for more
  payFx(amount, times) {
    if (!(amount > 0)) return;
    const r = this.wrap.getBoundingClientRect();
    const size = Math.max(0, Math.log2(Math.max(1, times)));
    this.sfx.cashOut(Math.min(4, size));
    this.flyCoins(Math.min(14, 4 + Math.round(size * 2)), { x: r.left + r.width / 2, y: r.top + r.height / 2 });
    if (times >= 8) this.celebrate(Math.min(5, Math.round(size) - 1), `+${fmtBig(amount)} Cr`, { kind: 'money' });
  }

  // ── HOLD'EM ────────────────────────────────────────────────────────────
  renderHoldem() {
    const S = this.S;
    const H = S && S.holdem;
    const prev = this.last.holdem;
    this.last.holdem = H ? { id: H.id, step: H.step, hand: H.hand, board: H.board.length } : null;
    const same = prev && H && prev.id === H.id;
    if (same && prev.step === H.step) return;
    this.clearTimers();
    const body = this.body;
    body.textContent = '';
    body.classList.remove('cz-hit', 'cz-bust');
    this.setHeat(0);
    const head = el('div', 'cz-head');
    body.appendChild(head);

    if (!H || (H.done && !same)) {
      // the lobby (or a table that ended while this page was away)
      const msg = el('div', 'cz-msg');
      if (H && H.done) msg.appendChild(this.overLine(H));
      const rules = el('ul', 'cz-rules');
      for (const k of ['rule1', 'rule2', 'rule3']) rules.appendChild(el('li', '', t(`casino.holdem.${k}`, { name: this.name })));
      msg.appendChild(rules);
      // the dealer waits at the lobby too
      const lobby = el('div', 'cz-lobby');
      lobby.append(this.dealerTag(), msg);
      body.append(lobby, ...this.buyInPicker(head));
      return;
    }
    head.append(el('span', 'cz-meta', `HAND ${H.hand} · BLINDS ${fmtBig(H.blinds[0])}/${fmtBig(H.blinds[1])}`));
    // a table this page just opened: the dealer's cut-in
    if (!same && this.started === 'holdem' && H.hand === 1) this.later(0.1, () => this.cutin('go', "HOLD'EM"));
    this.started = null;

    // when each new thing comes in, in the order the server played it (events)
    const fresh = !same || prev.hand !== H.hand;
    let at = 0;
    const holeAt = [null, null];
    const boardAt = [null, null, null, null, null];
    let boardSeen = fresh ? 0 : prev.board;
    let cpuSay = null;
    let cpuSayAt = 0;
    let showAt = null;
    for (const e of H.events || []) {
      if (e.act === 'hand') {
        holeAt[0] = at;
        holeAt[1] = at + 0.12;
        this.later(at, () => this.sfx.cardDeal(0));
        this.later(at + 0.12, () => this.sfx.cardDeal(1));
        at += 0.4;
        boardSeen = 0;
      } else if (e.act === 'deal') {
        for (let k = 0; k < e.cards.length; k++) {
          const i = boardSeen + k;
          boardAt[i] = at;
          this.later(at, () => this.sfx.cardDeal(i));
          at += 0.16;
        }
        boardSeen += e.cards.length;
        at += 0.25;
      } else if (e.who === 'cpu') {
        cpuSay = e;
        cpuSayAt = at;
        this.later(at, () => this.sayFx(e));
        // the dealer pushes every chip in: its cut-in, and it says so in the bubble next to くじら
        if (e.act === 'allin') {
          this.later(at, () => this.dealer.react('peak', 1.8));
          this.later(at, () => this.say(t('casino.say.allin')));
          this.later(at + 0.1, () => this.cutin('go', 'ALL IN'));
        }
        at += 0.55;
      } else if (e.act === 'result') {
        if (H.result && H.result.showdown) {
          showAt = at;
          this.later(at, () => this.sfx.cardReveal(1));
          at += 0.5;
        }
      }
    }
    const end = at;
    this.lockUntil = performance.now() + end * 1000;

    const seat = (who) => {
      const s = el('div', `cz-seat ${who}`);
      const name = who === 'you' ? el('div', 'cz-who') : this.dealerTag();
      if (who === 'you') name.appendChild(el('span', 'cz-yname', 'YOU'));
      if (H.button === who) name.appendChild(el('i', 'cz-dealer-btn', 'D'));
      const cards = el('div', 'cz-hole');
      const names = who === 'you' ? H.you : H.cpu || [null, null];
      names.forEach((n, i) => {
        let a = holeAt[i];
        if (who === 'cpu' && showAt != null) a = showAt + i * 0.08;
        else if (who === 'cpu' && a != null) a += 0.06;
        const c = cardEl(n, { at: a });
        if (who === 'cpu' && showAt != null) c.classList.add('flip');
        cards.appendChild(c);
      });
      const chips = el('div', 'cz-chips');
      chips.append(el('span', 'cz-stack', fmtBig(H.stacks[who])));
      if (H.bets[who] > 0) chips.append(el('span', 'cz-bet', `BET ${fmtBig(H.bets[who])}`));
      s.append(name, cards, chips);
      if (who === 'cpu' && cpuSay) {
        const say = el('span', `cz-say ${cpuSay.act}`, sayText(cpuSay));
        say.style.animationDelay = `${cpuSayAt.toFixed(2)}s`;
        s.appendChild(say);
      }
      return s;
    };

    const board = el('div', 'cz-board');
    const slots = el('div', 'cz-slots');
    for (let i = 0; i < 5; i++) {
      if (H.board[i]) slots.appendChild(cardEl(H.board[i], { at: boardAt[i] }));
      else slots.appendChild(el('div', 'cz-card slot'));
    }
    board.appendChild(slots);
    if (!H.result) board.appendChild(el('span', 'cz-pot', `POT ${fmtBig(H.pot)}`)); // after the hand the stacks hold it
    body.append(seat('cpu'), board, seat('you'));

    const msg = el('div', 'cz-msg');
    const acts = el('div', 'cz-acts');
    if (H.result && (H.phase === 'between' || H.phase === 'over')) msg.appendChild(this.resultLine(H.result));
    if (H.phase === 'act' && H.mine) {
      if (!H.result) msg.textContent = t('casino.holdem.yourTurn');
      const fold = this.button('FOLD', () => this.send('holdem', 'fold'), 'dim');
      fold.disabled = H.toCall <= 0;
      acts.append(fold, this.button(H.toCall > 0 ? `CALL ${fmtBig(H.toCall)}` : 'CHECK', () => this.send('holdem', 'call')));
      if (H.raiseTo) acts.appendChild(this.button(`${H.bets.cpu > 0 ? 'RAISE' : 'BET'} ${fmtBig(H.raiseTo)}`, () => this.send('holdem', 'raise')));
      if (H.allinTo) acts.appendChild(this.button('ALL IN', () => this.send('holdem', 'allin'), 'hot'));
    } else if (H.phase === 'between') {
      acts.append(this.button('NEXT HAND', () => this.send('holdem', 'next'), 'main'), this.button(`LEAVE · +${fmtBig(H.stacks.you)} Cr`, () => this.send('holdem', 'leave')));
    } else if (H.phase === 'over') {
      msg.appendChild(this.overLine(H));
      // a new table: the lobby again (the BUY-IN is chosen there)
      acts.appendChild(
        this.button('NEW TABLE', () => {
          this.last.holdem = null;
          this.renderHoldem();
        }, 'main'),
      );
    }
    body.append(late(msg, end), late(acts, end));

    // how the hand ended: sounds and coins after the cards are in
    if (H.result && (H.events || []).some((e) => e.act === 'result')) {
      const r = H.result;
      this.later(end, () => {
        // the chips stay at the table (the Cr counter is paid on LEAVE): a jangle, no coins to the counter.
        // The dealer's face: sorry when you take the pot, pleased when it does
        if (r.winner === 'you') {
          this.sfx.jangle(10 + Math.min(20, Math.round(r.pot / 100)), 0.5, 0.05);
          this.dealer.react('fail', 2.4);
          if (r.showdown && r.pot >= H.buyIn && H.why !== 'cpuOut') this.cutin('oops', 'BIG POT');
        } else if (r.winner === 'cpu') {
          this.sfx.fail();
          this.dealer.react('done', 2.4);
        }
      });
    }
    if (H.phase === 'over' && same && prev && H.paid > 0) {
      this.later(end + 0.2, () => this.payFx(H.paid, H.paid / H.buyIn));
      if (H.why === 'cpuOut') {
        this.later(end + 0.2, () => this.celebrate(3, 'TABLE CLEAR', { kind: 'money', sub: `+${fmtBig(H.paid)} Cr` }));
        this.later(end + 0.3, () => this.cutin('win', 'TABLE CLEAR'));
        this.later(end + 0.4, () => this.say(t('casino.say.clear')));
      }
    } else if (H.phase === 'over' && H.why === 'youOut' && same) {
      this.later(end, () => this.sfx.fail());
      this.later(end + 0.3, () => this.say(t('casino.say.bust')));
    }
  }

  // the lobby's BUY-IN: three amounts to pick, or any amount typed in; the blinds follow it. → [the amounts, the
  // SIT DOWN button, the line under it]. The last amount is kept on this device
  buyInPicker(head) {
    const S = this.S || {};
    const presets = S.presets || [1000, 10000, 100000];
    const min = S.minBuyIn || 100;
    const max = S.maxBuyIn || 1e12;
    const valid = (n) => Number.isInteger(n) && n >= min && n <= max;
    let v = loadBuyIn();
    if (!valid(v)) v = presets[0];
    const row = el('div', 'cz-buyin');
    row.appendChild(el('span', 'cz-lbl2', 'BUY-IN'));
    const chips = presets.map((p) => {
      const b = this.button(fmtBig(p), () => set(p), 'chip');
      row.appendChild(b);
      return [p, b];
    });
    const box = el('label', 'cz-amount');
    const input = el('input');
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.value = String(v);
    input.setAttribute('aria-label', t('casino.holdem.amount'));
    box.append(input, el('small', '', 'Cr'));
    row.appendChild(box);
    const acts = el('div', 'cz-acts');
    const sit = this.button('SIT DOWN', () => valid(v) && this.send('holdem', 'start', { buyIn: v }), 'main');
    acts.appendChild(sit);
    const note = el('div', 'cz-note');
    const paint = () => {
      const ok = valid(v);
      const [sb, bb] = blindsOf(ok ? v : min);
      head.textContent = '';
      if (ok) head.appendChild(el('span', 'cz-meta', `BLINDS ${fmtBig(sb)}/${fmtBig(bb)}`));
      sit.textContent = ok ? `SIT DOWN · ${fmtBig(v)} Cr` : 'SIT DOWN';
      sit.disabled = !ok;
      for (const [p, b] of chips) b.classList.toggle('on', p === v);
      const left = Math.floor(this.econ.dopa - v);
      note.textContent = !ok ? t('casino.holdem.range', { min: fmt(min), max: fmtBig(max) }) : left < 0 ? t('casino.debt', { n: fmtBig(left) }) : '';
    };
    const set = (n) => {
      v = n;
      input.value = String(n);
      saveBuyIn(n);
      this.sfx.tick();
      paint();
    };
    input.addEventListener('input', () => {
      v = Math.floor(Number(input.value));
      if (valid(v)) saveBuyIn(v);
      paint();
    });
    paint();
    return [row, acts, note];
  }

  // the CPU's move as a sound
  sayFx(e) {
    if (e.act === 'fold') this.sfx.tick();
    else if (e.act === 'check') this.sfx.tick();
    else if (e.act === 'allin') this.sfx.drumroll({ dur: 0.45, vol: 0.07 });
    else this.sfx.coin();
  }

  resultLine(r) {
    const line = el('span', 'cz-result');
    if (r.winner === 'split') line.append(el('b', 'tie', 'SPLIT'));
    else if (r.winner === 'you') line.append(el('b', 'win', `WIN +${fmtBig(r.net)}`));
    else line.append(el('b', 'lose', `LOSE ${fmtBig(r.net)}`));
    let how = '';
    if (r.showdown) how = `${r.you} vs ${r.cpu}`;
    else if (r.folded) how = r.folded === 'cpu' ? `${this.name} FOLDS` : 'YOU FOLD';
    if (how) line.append(document.createTextNode(` ${how}`));
    return line;
  }

  overLine(H) {
    const line = el('div', 'cz-over');
    if (H.why === 'cpuOut') line.append(el('b', 'win', 'TABLE CLEAR'), document.createTextNode(` ${t('casino.holdem.cpuOut', { n: fmtBig(H.paid) })}`));
    else if (H.why === 'youOut') line.append(el('b', 'lose', 'BUST'), document.createTextNode(` ${t('casino.holdem.youOut')}`));
    else line.append(el('b', '', 'LEAVE'), document.createTextNode(` ${t('casino.holdem.left', { n: fmtBig(H.paid) })}`));
    return line;
  }
}

function sayText(e) {
  if (e.act === 'fold') return 'FOLD';
  if (e.act === 'check') return 'CHECK';
  if (e.act === 'call') return e.allin ? 'CALL · ALL IN' : `CALL ${fmtBig(e.amount)}`;
  if (e.act === 'allin') return 'ALL IN';
  return `${e.act === 'bet' ? 'BET' : 'RAISE'} ${fmtBig(e.to)}`;
}
