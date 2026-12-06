// The idle ARENA's four modes: TAP (the arena as it is: every tap pays Cr), DOUBLE UP, HOLD'EM and SHIP IT (Cr games;
// server/casino.js deals the cards and moves the Cr; SHIP IT, the slot game, is drawn by slot.js). The mode buttons
// sit in the arena's top left corner while no AI works (the IDLE scene and no turn running), and while the AI has
// answered and only work it started runs in the background (STOP BACKGROUND; main.js isIdle). A game covers the arena.
// Typing in the input puts the arena back to TAP, and so does a turn starting (in background work: the AI's next
// event, the turn ending, STOP BACKGROUND). A game left halfway is kept by the server and is there again when its mode
// is opened (on this page or another one).
// The dealer (the CPU at HOLD'EM) is the mascot picked in GUILD → CHARACTERS: its face (kujira.js, the same faces as
// next to the input) reacts to the cards, and its cut-ins (cutin.js) come at the big moments.
import { t } from './i18n.js';
import { api } from './api.js';
import { fmt, fmtBig, stakeOf } from './theme.js';
import { Kujira } from './kujira.js';
import { SlotTable } from './slot.js';

const MODES = [
  ['tap', 'TAP'],
  ['double', 'DOUBLE UP'],
  ['holdem', "HOLD'EM"],
  ['slot', 'SHIP IT'],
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

// the amount chosen last on this device: HOLD'EM's BUY-IN, DOUBLE UP's and SHIP IT's bet
// (and the share of the Cr held it came from, 0 for an amount typed in or MAX)
const AMOUNT_KEYS = { holdem: 'crunch:holdem-buyin', double: 'crunch:double-bet', slot: 'crunch:slot-bet', holdemShare: 'crunch:holdem-share', doubleShare: 'crunch:double-share', slotShare: 'crunch:slot-share', debtSeen: 'crunch:debt-clear-seen' };
function loadAmount(game) {
  try {
    return Number(localStorage.getItem(AMOUNT_KEYS[game])) || 0;
  } catch {
    return 0;
  }
}
function saveAmount(game, n) {
  try {
    localStorage.setItem(AMOUNT_KEYS[game], String(n));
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
  // wrap: the arena's box (.arena-wrap). isIdle(): no AI works and the arena shows IDLE or a turn's RESULT, or only
  // background work runs (main.js). onPick(mode):
  // a mode button was pressed (also the one already on: from RESULT, TAP goes back to the IDLE arena). onMode(mode): the
  // mode changed (main.js puts the game's line under the arena). flyCoins / celebrate / toast: main.js
  // onTabs(shown): the mode buttons came or went (the arena moves its top line below them). mascot: the dealer's
  // character id. tier(): the screen's colour stage (the face is drawn in it). cutin(kind, text): cutin.js show
  // say(text): the dealer's words in the bubble next to くじら by the input (main.js).
  // The arena draws the table behind the cards (arena-idle.js drawCasino): scene(state | null) tells it where the table and
  // the dealer's place are and how many wins in a row there are; pose(name) moves the dealer's sprite; burst(x, y,
  // level) throws coins at a point of the page; hasSprite() says whether the mascot has a sprite (else its face shows)
  constructor({ wrap, econ, sfx, isIdle, onPick = () => {}, onMode = () => {}, onTabs = () => {}, flyCoins = () => {}, celebrate = () => {}, toast = () => {}, mascot = 'kujira', tier = () => 0, cutin = () => {}, say = () => {}, scene = () => {}, pose = () => {}, burst = () => {}, hasSprite = () => false }) {
    this.wrap = wrap;
    this.say = say;
    this.scene = scene;
    this.pose = pose;
    this.burst = burst;
    this.hasSprite = hasSprite;
    this.heat = 0;
    this.pickPaint = null;
    // the record changed: the open picker says it again (the debt, the most held), and a debt a finished turn
    // cleared is shown once (progress.js clearDebt: debtClear { at, debt, kept })
    this.debtSeen = Number(loadAmount('debtSeen')) || Date.now();
    econ.on('sync', (v) => {
      if (this.pickPaint && this.mode !== 'tap') this.pickPaint();
      const d = v && v.debtClear;
      if (d && d.at > this.debtSeen) {
        this.debtSeen = d.at;
        saveAmount('debtSeen', d.at);
        // it comes with the turn's own RESULT: the line at once (a toast always shows), the banner once RESULT's has gone
        const sub = t('casino.cleared', { debt: fmtBig(d.debt), kept: fmtBig(d.kept) });
        this.toast(`DEBT CLEARED · ${sub}`);
        setTimeout(() => {
          this.sfx.cashOut(2);
          this.celebrate(3, 'DEBT CLEARED', { kind: 'money', sub });
          this.say(t('casino.say.cleared'));
        }, 3200);
      }
    });
    this.econ = econ;
    this.sfx = sfx;
    this.isIdle = isIdle;
    this.onPick = onPick;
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
    this.last = { double: null, holdem: null, slot: null }; // what was drawn last, to tell what is new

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
        this.onPick(id);
        this.setMode(id);
      });
      this.tabBtns[id] = b;
      this.tabs.appendChild(b);
    }
    this.panel = el('div', 'cz-panel');
    this.panel.hidden = true;
    this.body = el('div', 'cz-body');
    this.panel.appendChild(this.body);
    this.slot = new SlotTable(this); // SHIP IT draws into this.body with this table's buttons and moves
    wrap.append(this.panel, this.tabs);
    this.paintTabs();
    // ?casino=slot (or double / holdem): that mode opens the first time the arena is idle (screenshots, npm run sweep)
    const want = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('casino') : null;
    this.wantMode = MODES.some(([id]) => id === want && id !== 'tap') ? want : null;
    this.sync();
    // the page changed size: the table and the dealer follow the cards
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.layoutScene()).observe(wrap);
  }

  // where the arena draws the table (round the cards) and the dealer (its place in the page), in the arena's pixels
  layoutScene() {
    if (this.mode === 'tap') return this.scene(null);
    const W = this.wrap.getBoundingClientRect();
    const rel = (node) => {
      const r = node && node.getBoundingClientRect();
      return r && r.width ? { x: r.left - W.left, y: r.top - W.top, w: r.width, h: r.height } : null;
    };
    const q = (sel) => this.body.querySelector(sel);
    let stand = rel(q('.cz-who.dealer .cz-stand'));
    const board = rel(q('.cz-board'));
    // HOLD'EM: the dealer stands from its seat down to the board, left of the cards
    if (stand && board && this.mode === 'holdem') stand = { ...stand, h: board.y + board.h - stand.y };
    // the table goes round the cards: DOUBLE UP's two cards, HOLD'EM's board (the lobby: its words)
    let table = board || rel(q('.cz-lobby'));
    if (this.mode === 'double') {
      const cards = [...this.body.querySelectorAll('.cz-dbl .cz-card')].map(rel).filter(Boolean);
      table = cards.length ? cards.reduce((a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x), h: Math.max(a.y + a.h, b.y + b.h) - Math.min(a.y, b.y) })) : rel(q('.cz-dbl'));
    }
    // SHIP IT: the table goes round the board (the shop: its patches); its bulbs grow with the PT toward the quota
    if (this.mode === 'slot') table = rel(q('.sl-board')) || rel(q('.sl-offers')) || table;
    const H = this.mode === 'holdem' && this.S && this.S.holdem;
    const heat = this.mode === 'double' ? this.heat : this.mode === 'slot' ? this.slot.heat() : 0;
    this.scene({ game: this.mode, stand, table, heat, waiting: !!(H && H.mine && !H.done) });
  }

  // the dealer reacts: its face (when the mascot has no sprite) and its sprite's move
  //   fail: you won this one (hit) · done: it won (win) · peak: ALL IN (cast) · deal: cards go out (attack) · down: TABLE CLEAR
  react(mood, secs = 2.2) {
    const pose = { fail: 'hit', done: 'win', peak: 'cast', deal: 'attack', down: 'down' }[mood];
    if (mood !== 'deal' && mood !== 'down') this.dealer.react(mood, secs);
    if (pose) this.pose(pose);
  }

  // ── the dealer ─────────────────────────────────────────────────────────
  // the mascot changed (GUILD → CHARACTERS): its face and its name at the table
  setMascot(id) {
    const mascot = id || 'kujira';
    if (mascot === this.mascot) return;
    const first = this.mascot === undefined;
    this.mascot = mascot;
    if (this.slot && this.mode === 'slot') this.slot.mascotChanged(); // (SHIP IT's lobby shows the dealer's favourite symbol)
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
      // the mascot's sprite has loaded: the arena draws it and the face steps aside
      const sprite = !!this.hasSprite();
      if (sprite !== this.panel.classList.contains('has-sprite')) this.panel.classList.toggle('has-sprite', sprite);
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  // the dealer's name arrived: written where the table shows it
  redraw() {
    this.body.querySelectorAll('.cz-dname').forEach((n) => (n.textContent = this.name));
  }

  // the dealer's place (the arena draws its sprite there; the face shows there when it has none) and its name
  // (a fresh copy of the name each time; the face is the one element)
  dealerTag() {
    const tag = el('div', 'cz-who dealer');
    const stand = el('div', 'cz-stand');
    stand.appendChild(this.face);
    tag.append(stand, el('span', 'cz-dname', this.name));
    return tag;
  }

  // ── which mode ─────────────────────────────────────────────────────────
  // called when the scene or the turn changes: the buttons only while nothing runs; anything else goes back to TAP
  sync() {
    const idle = !!this.isIdle();
    if (this.tabs.hidden === idle) this.onTabs(idle);
    this.tabs.hidden = !idle;
    if (!idle && this.mode !== 'tap') this.setMode('tap');
    if (idle && this.wantMode) {
      const mode = this.wantMode;
      this.wantMode = null;
      this.setMode(mode);
    }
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
    if (mode === 'tap') return this.scene(null); // the usual IDLE scene again
    this.sfx.tick();
    this.last[mode] = null; // drawn fresh: what is on the table just shows
    this.render();
    this.pose('idle');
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
      if (code === 'debt') this.toast(t('casino.err.debt'));
      else if (code === 'peak') this.toast(t('casino.err.peak'));
      else if (code === 'tickets') this.toast(t('casino.slot.err.tickets'));
      else if (code === 'full') this.toast(t('casino.slot.err.full'));
      else if (code === 'changed' || code === 'busy' || code === 'over') this.toast(t('casino.err.changed'));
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
    else if (this.mode === 'slot') return this.slot.render(); // (it lays the scene out itself, after its board is drawn)
    this.layoutScene();
    // again once the cards coming in have landed (they move while they come in)
    this.later(0.7, () => this.layoutScene());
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
    const live = !!D && !D.done;
    // this page pressed DOUBLE UP and the cards came back: they are turned one by one
    const flip = !!D && this.pressed === 'double:double' && D.dealer && (D.phase === 'won' || D.phase === 'draw' || D.phase === 'lost');
    const before = !D ? 0 : D.phase === 'won' ? D.round - 1 : D.round; // the wins in a row before this flip
    // the colour of the wins so far; a flip shows the new one when your card is turned (flipFx)
    this.setHeat(flip ? before : live ? D.round : 0);
    const wait = flip ? Math.min(1.6, 0.5 + before * 0.13) : 0; // the drumroll before your card: longer with every win
    const done = flip ? wait + 0.3 : 0;

    const head = el('div', 'cz-head');
    // (with no game open, the bet picker below writes BET here)
    if (live) head.append(el('span', 'cz-meta', D.round ? `×${fmtBig(2 ** D.round)} · ${t('casino.double.streak', { n: D.round })}` : `BET ${fmtBig(D.bet)} Cr`));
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

    // the pot, big: what COLLECT pays now (while a game is open)
    if (live) {
      const potBox = el('div', 'cz-potbig');
      potBox.append(el('small', '', 'POT'), el('b', '', fmtBig(D.pot)), el('small', '', 'Cr'));
      body.appendChild(flip ? late(potBox, done) : potBox);
    }

    // what happened
    const maxRounds = (D && D.max) || (S && S.maxRounds) || 40;
    const msg = el('div', D ? 'cz-msg' : 'cz-msg cz-rule');
    if (!D) msg.textContent = t('casino.double.rule');
    else if (D.phase === 'won') msg.append(el('b', 'win', 'WIN'), document.createTextNode(` ${D.round >= maxRounds ? t('casino.double.max', { n: D.round }) : t('casino.double.won', { n: D.round })}`));
    else if (D.phase === 'draw') msg.append(el('b', 'tie', 'DRAW'), document.createTextNode(` ${t('casino.double.tie')}`));
    else if (D.phase === 'lost') msg.append(el('b', 'lose', 'LOSE'), document.createTextNode(` ${t('casino.double.lost', { n: fmtBig(D.lostPot) })}`));
    else if (D.phase === 'collected') msg.append(el('b', 'win', `+${fmtBig(D.paid)} Cr`), document.createTextNode(` ${t('casino.double.collected')}`));
    body.appendChild(flip ? late(msg, done) : msg);

    if (live) {
      const acts = el('div', 'cz-acts');
      const collect = this.button(`COLLECT ${fmtBig(D.pot)} Cr`, () => this.send('double', 'collect'), 'main');
      const up = this.button(`DOUBLE UP → ${fmtBig(D.pot * 2)}`, () => this.send('double', 'double'), 'hot');
      up.disabled = D.round >= maxRounds;
      acts.append(collect, up);
      body.appendChild(flip ? late(acts, done) : acts);
    } else {
      const pick = this.amountPicker('double', 'DOUBLE UP', (bet) => this.send('double', 'double', { bet }), (v, ok) => {
        head.textContent = '';
        if (ok) head.appendChild(el('span', 'cz-meta', `BET ${fmtBig(v)} Cr`));
      });
      body.appendChild(flip ? late(pick, done) : pick);
    }

    this.yourCardEl = yourCard; // a win's coins come out of it (flipFx)
    if (flip) {
      this.lockUntil = performance.now() + done * 1000;
      this.later(0, () => this.sfx.cardDeal(0));
      this.later(0, () => this.react('deal')); // the dealer turns the cards
      // the drumroll grows with the wins in a row
      this.later(0.12, () => this.sfx.drumroll({ dur: Math.max(0.25, wait - 0.12), vol: Math.min(0.13, 0.05 + before * 0.01) }));
      this.later(wait, () => this.flipFx(D, before));
    }
    // the pot paid out: coins fly to the counter
    if (D && D.phase === 'collected' && this.pressed === 'double:collect') this.payFx(D.paid, D.paid / (D.bet || 1000));
  }

  // the wins in a row as the box's colour and glow (casino.css: --heat 0–10, data-band 1–5)
  setHeat(wins) {
    const h = Math.max(0, Math.min(10, wins || 0));
    this.body.dataset.band = String(h ? Math.ceil(h / 2) : 0);
    this.body.style.setProperty('--heat', String(h));
    if (h !== this.heat) {
      this.heat = h;
      if (this.mode === 'double') this.scene({ heat: h }); // the arena's table: its bulbs, beams and sunburst
    }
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
      const c = this.yourCardEl && this.yourCardEl.getBoundingClientRect();
      if (c && c.width) this.burst(c.left + c.width / 2, c.top + c.height / 2, Math.min(5, r));
      this.react('fail', 2.2); // the dealer lost this one
      if (r >= 2) this.celebrate(Math.min(5, r - 1), `DOUBLE UP ×${fmtBig(2 ** r)}`, { kind: 'money', rainbow: r >= 6, sub: `POT ${fmtBig(D.pot)} Cr` });
      if (r >= 4) this.later(0.25, () => this.cutin('peak', `×${fmtBig(2 ** r)}`));
      if (r >= 5) this.later(0.4, () => this.say(t('casino.say.hot')));
    } else if (D.phase === 'draw') this.sfx.cardReveal(0);
    else {
      this.sfx.fail();
      hit('cz-bust');
      this.react('done', 2.2);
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
      // the lobby (or a table that ended while this page was away); the dealer is up again after a TABLE CLEAR
      this.pose('idle');
      const msg = el('div', 'cz-msg');
      if (H && H.done) msg.appendChild(this.overLine(H));
      const rules = el('ul', 'cz-rules');
      for (const k of ['rule1', 'rule2', 'rule3']) rules.appendChild(el('li', '', t(`casino.holdem.${k}`, { name: this.name })));
      msg.appendChild(rules);
      // the dealer waits at the lobby too
      const lobby = el('div', 'cz-lobby');
      lobby.append(this.dealerTag(), msg);
      const pick = this.amountPicker('holdem', 'SIT DOWN', (buyIn) => this.send('holdem', 'start', { buyIn }), (v, ok) => {
        const [sb, bb] = blindsOf(v);
        head.textContent = '';
        if (ok) head.appendChild(el('span', 'cz-meta', `BLINDS ${fmtBig(sb)}/${fmtBig(bb)}`));
      });
      body.append(lobby, pick);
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
        this.later(at, () => this.react('deal')); // the dealer deals
        this.later(at, () => this.sfx.cardDeal(0));
        this.later(at + 0.12, () => this.sfx.cardDeal(1));
        at += 0.4;
        boardSeen = 0;
      } else if (e.act === 'deal') {
        this.later(at, () => this.react('deal'));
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
          this.later(at, () => this.react('peak', 1.8));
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
          this.sfx.jangle(10 + Math.min(20, Math.round((r.pot / H.buyIn) * 10)), 0.5, 0.05);
          this.react('fail', 2.4);
          // the pot's coins come out at your cards, more for a bigger pot
          const c = this.body.querySelector('.cz-seat.you .cz-hole');
          const b = c && c.getBoundingClientRect();
          if (b && b.width) this.burst(b.left + b.width / 2, b.top + b.height / 2, 1 + Math.min(4, Math.floor((r.pot / H.buyIn) * 2)));
          if (r.showdown && r.pot >= H.buyIn && H.why !== 'cpuOut') this.cutin('oops', 'BIG POT');
        } else if (r.winner === 'cpu') {
          this.sfx.fail();
          this.react('done', 2.4);
        }
      });
    }
    if (H.phase === 'over' && same && prev && H.paid > 0) {
      this.later(end + 0.2, () => this.payFx(H.paid, H.paid / H.buyIn));
      if (H.why === 'cpuOut') {
        this.later(end + 0.2, () => this.celebrate(3, 'TABLE CLEAR', { kind: 'money', sub: `+${fmtBig(H.paid)} Cr` }));
        this.later(end + 0.3, () => this.cutin('win', 'TABLE CLEAR'));
        this.later(end + 0.4, () => this.say(t('casino.say.clear')));
        this.later(end + 0.2, () => this.react('down')); // out of chips: the dealer goes down
      }
    } else if (H.phase === 'over' && H.why === 'youOut' && same) {
      this.later(end, () => this.sfx.fail());
      this.later(end + 0.3, () => this.say(t('casino.say.bust')));
      this.later(end + 0.1, () => this.react('done'));
    }
  }

  // the amount a new game starts with — HOLD'EM's BUY-IN, DOUBLE UP's bet: three shares of the Cr held now (10 / 25 /
  // 50 %, cut down to two digits: theme.js stakeOf), MAX (the most Cr ever held), or any amount typed in: 100 Cr up to
  // the most Cr ever held (records.peakCr; server/casino.js mayStake checks the same). A share whose amount is below
  // 100 Cr or above the most held can't be pressed. While the balance is below 0 no game starts (a turn that ends done
  // clears the debt). A share picked stays picked: when the balance moves (a sync) its amount is worked out again from
  // the Cr held then. The last amount, and the share it came from, are kept on this device. The buttons sit above the
  // field and start button, with any amount warning below them.
  amountPicker(game, caption, onStart, onPaint) {
    const S = this.S || {};
    const shares = Array.isArray(S.shares) && S.shares.length ? S.shares : [0.1, 0.25, 0.5];
    const min = S.minBuyIn || 100;
    const max = S.maxBuyIn || Number.MAX_SAFE_INTEGER;
    // the most Cr ever held (a server from before it was kept: no such limit)
    const peak = () => {
      const p = this.econ.records && this.econ.records.peakCr;
      return p == null ? max : Math.min(max, Math.floor(Number(p) || 0));
    };
    const inRange = (n) => Number.isInteger(n) && n >= min && n <= max;
    const valid = (n) => inRange(n) && n <= peak() && !(this.econ.dopa < 0);
    const label = game === 'holdem' ? 'BUY-IN' : 'BET';
    const amountOf = (sh) => stakeOf(this.econ.dopa, sh);
    // the share picked (0: an amount typed in, or MAX). Nothing kept yet: the first share that is 100 Cr or more
    let share = Number(loadAmount(`${game}Share`)) || 0;
    if (!shares.includes(share)) share = 0;
    let v = share ? amountOf(share) : loadAmount(game);
    if (!share && !inRange(v)) {
      share = shares.find((sh) => amountOf(sh) >= min) || 0;
      v = share ? amountOf(share) : min;
    }
    const choices = el('div', 'cz-buyin');
    choices.appendChild(el('span', 'cz-lbl2', label));
    const chips = shares.map((sh) => {
      const b = this.button('', () => pick(sh), 'chip');
      choices.appendChild(b);
      return [sh, b];
    });
    // MAX: the most Cr ever held
    const maxChip = this.button('MAX', () => set(peak()), 'chip');
    choices.appendChild(maxChip);
    const box = el('label', 'cz-amount');
    const input = el('input');
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.value = String(v);
    input.setAttribute('aria-label', t('casino.amount', { what: label }));
    box.append(input, el('small', '', 'Cr'));
    const start = this.button(caption, () => valid(v) && onStart(v), 'main');
    const row = el('div', 'cz-stake-row');
    row.append(box, start);
    const note = el('div', 'cz-note');
    const picker = el('div', 'cz-stake');
    picker.append(choices, row, note);
    const paint = () => {
      const top = peak();
      const dopa = this.econ.dopa;
      // a share picked: its amount from the Cr held now
      if (share) {
        const a = amountOf(share);
        if (a !== v) {
          v = a;
          input.value = String(v);
          if (inRange(v)) saveAmount(game, v);
        }
      }
      for (const [sh, b] of chips) {
        const a = amountOf(sh);
        b.textContent = `${Math.round(sh * 100)}% · ${fmtBig(a)}`;
        b.classList.toggle('on', sh === share);
        b.disabled = !(a >= min) || a > top || dopa < 0;
      }
      maxChip.classList.toggle('on', !share && v === top);
      maxChip.disabled = top < min;
      maxChip.title = t('casino.peak', { n: fmtBig(top) });
      const left = Math.floor(dopa - v);
      let why = '';
      if (dopa < 0) why = t('casino.inDebt', { n: fmtBig(-dopa) });
      else if (!inRange(v)) why = t('casino.range', { what: label, min: fmt(min), max: fmtBig(max) });
      else if (v > top) why = t('casino.overPeak', { what: label, n: fmtBig(top) });
      else if (left < 0) why = t('casino.debt', { n: fmtBig(left) });
      const ok = valid(v);
      start.textContent = ok ? `${caption} · ${fmtBig(v)} Cr` : caption;
      start.disabled = !ok;
      note.textContent = why;
      onPaint(v, ok);
    };
    this.pickPaint = paint; // the balance changed (a sync): the open picker says it again
    // an amount of its own (MAX): no share picked any more
    const set = (n) => {
      share = 0;
      saveAmount(`${game}Share`, 0);
      v = n;
      input.value = String(n);
      saveAmount(game, n);
      this.sfx.tick();
      paint();
    };
    const pick = (sh) => {
      share = sh;
      saveAmount(`${game}Share`, sh);
      v = amountOf(sh);
      input.value = String(v);
      if (inRange(v)) saveAmount(game, v);
      this.sfx.tick();
      paint();
    };
    input.addEventListener('input', () => {
      share = 0;
      saveAmount(`${game}Share`, 0);
      v = Math.floor(Number(input.value));
      if (inRange(v)) saveAmount(game, v);
      paint();
    });
    paint();
    return picker;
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
