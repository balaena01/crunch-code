// SHIP IT, the idle ARENA's slot game (docs/internal/slot.md). The rules and the run are the server's (server/slot.js,
// server/casino.js game 'slot'): a spin, a buy, a release are decided there and kept in progress.json, so a reload or
// another page shows the same board. casino.js shows SHIP IT as its fourth mode and hands this class itself (host):
// the table's box (body), its buttons, its server moves (send), the BET picker, the dealer, the sounds.
//   lobby    no run, or one that ended while this page was away: the rules, the dealer, the BET picker
//   kickoff  three free COMMON patches; one is taken
//   spin     the quota, the board, the last spin's patterns and PT, SPIN and LEAVE, the patches held
//   shop     after a round: three patches for TICKET, REROLL, NEXT (after a release, its line first)
//   over     how far the run went and what the bet brought back; NEW RUN
// The show of a spin: each column's reel turns (a strip of symbols moved by CSS, no drawing every frame) and stops
// column by column with a bounce; when the last column will finish a pattern it turns a little longer (a reach: never
// shown for a pattern that does not come). Then luck turns a cell over, DEBUGGER stamps a BUG and walks it off the
// board, and the patterns light up one by one: their cells pop, a line runs through them, their PT floats up. A spin
// worth 15 % of the quota lights the total, 35 % brings the dealer's cut-in, 75 % the rainbow and the table's sunburst.
// The sounds are slot-sfx.js. FX: CALM and "reduce motion" keep the sounds and the lines and drop the motion.
import { t } from './i18n.js';
import { fmt, fmtBig } from './theme.js';
import { icEl } from './icons.js';
import { SlotSfx } from './slot-sfx.js';
import { TIMING, reachOf } from './slot-timing.js';

// the symbols, 16 × 16 like icons.js ('#' the colour, '+' a dimmer tone of it): STAR, CHIP, CROWN and ROCKET are the
// app's own icons; ;, {} and COFFEE are drawn here. Their colours are the screen's colour stage (slot.css)
const GLYPHS = {
  semi: [
    '................',
    '................',
    '................',
    '......####......',
    '......####......',
    '......####......',
    '................',
    '................',
    '......####......',
    '......####......',
    '......####......',
    '.......###......',
    '.......##.......',
    '......##........',
    '................',
    '................',
  ],
  brace: [
    '................',
    '...###....###...',
    '..##........##..',
    '..##........##..',
    '..##........##..',
    '..##........##..',
    '.##..........##.',
    '##............##',
    '.##..........##.',
    '..##........##..',
    '..##........##..',
    '..##........##..',
    '..##........##..',
    '...###....###...',
    '................',
    '................',
  ],
  coffee: [
    '................',
    '.....#...#......',
    '....#...#.......',
    '.....#...#......',
    '................',
    '.##########.....',
    '.#++++++++####..',
    '.#++++++++#..#..',
    '.#++++++++#..#..',
    '.#++++++++####..',
    '.#++++++++#.....',
    '..#++++++#......',
    '...######.......',
    '############....',
    '................',
    '................',
  ],
};
// a glyph as icons.js draws its own: one path for '#', one dimmer for '+'
function pathOf(rows, ch) {
  let d = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== ch) continue;
      let w = 1;
      while (row[x + w] === ch) w++;
      d += `M${x} ${y}h${w}v1h-${w}z`;
      x += w - 1;
    }
  });
  return d;
}
const GLYPH_SVG = Object.fromEntries(
  Object.entries(GLYPHS).map(([k, rows]) => {
    const dim = pathOf(rows, '+');
    return [k, `<svg class="ic" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="${pathOf(rows, '#')}"/>${dim ? `<path class="ic-dim" d="${dim}"/>` : ''}</svg>`];
  }),
);
const LOOK = {
  semi: { glyph: 'semi' },
  brace: { glyph: 'brace' },
  coffee: { glyph: 'coffee' },
  star: { icon: 'star' },
  chip: { icon: 'chip' },
  crown: { icon: 'crown' },
  rocket: { icon: 'rocket' },
};
// a symbol's picture (an <svg>)
function symEl(sym) {
  const look = LOOK[sym];
  if (look && look.icon) return icEl(look.icon);
  const tpl = document.createElement('template');
  tpl.innerHTML = (look && GLYPH_SVG[look.glyph]) || '';
  return tpl.content.firstElementChild || el('b', '', '?');
}
const SYM_NAME = { semi: ';', brace: '{}', coffee: 'COFFEE', star: 'STAR', chip: 'CHIP', crown: 'CROWN', rocket: 'ROCKET' };
const KIND_NAME = { line3: 'LINE 3', line4: 'LINE 4', line5: 'LINE 5', column: 'COLUMN', diag: 'DIAGONAL', block: 'BLOCK', v: 'V', lambda: 'Λ', zigzag: 'ZIGZAG', full: 'FULL BOARD' };
const PATCH_NAME = {
  linter: 'LINTER',
  espresso: 'ESPRESSO',
  stargazer: 'STARGAZER',
  tallMonitor: 'TALL MONITOR',
  italics: 'ITALICS',
  rubberDuck: 'RUBBER DUCK',
  debugger: 'DEBUGGER',
  testSuite: 'TEST SUITE',
  ultrawide: 'ULTRAWIDE',
  pixelArt: 'PIXEL ART',
  pairProgramming: 'PAIR PROGRAMMING',
  overtime: 'OVERTIME',
  ciPipeline: 'CI PIPELINE',
  scopeCut: 'SCOPE CUT',
  greenBuild: 'GREEN BUILD',
};
const SYMS = Object.keys(LOOK);

export { TIMING, reachOf, spinSeconds } from './slot-timing.js';
// A spin's PT against the quota: 0 below 15 %, 1 the total, 2 the cut-in (35 %), 3 the rainbow (75 %).
export const tierOf = (pt, quota) => (!quota || pt <= 0 ? 0 : pt >= quota * 0.75 ? 3 : pt >= quota * 0.35 ? 2 : pt >= quota * 0.15 ? 1 : 0);

function el(tag, cls = '', text = null) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
// the TICKET a release gave: its fixed ones and those for going over the quota
const releaseTickets = (S, R) => (R.tickets.release || 0) + (S.release.bonus || 0);
// a multiplier as written in a formula: 2, 1.25
const mul = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
export const patchName = (id) => PATCH_NAME[id] || id;
const PATCH_ICON = {
  linter: 'broom', tallMonitor: 'up', italics: 'bolt', rubberDuck: 'spark', debugger: 'bug',
  testSuite: 'shield', ultrawide: 'ruler', pixelArt: 'brush', pairProgramming: 'chain',
  overtime: 'timer', ciPipeline: 'branch', scopeCut: 'cut', greenBuild: 'check',
};
const patchIcon = (id) => PATCH_ICON[id] ? icEl(PATCH_ICON[id]) : symMark(id === 'espresso' ? 'coffee' : 'star');

// the dealer's favourite symbol (server/slot.js favoriteOf: its table for the built-in characters, else the same
// FNV-1a of the character's id). R: the rules the server sends (slotRules); none yet → no favourite shown
export function favoriteOf(mascot, R) {
  const id = typeof mascot === 'string' ? mascot : '';
  if (!R || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)) return null;
  const favs = R.favorites || {};
  if (Object.prototype.hasOwnProperty.call(favs, id)) return favs[id];
  const syms = R.symbols || [];
  if (!syms.length) return null;
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return syms[h % syms.length].id;
}
// a symbol's picture and name as text sees it (the favourite, RECORDS' release notes)
export function symMark(sym, cls = 'sl-symmark') {
  const s = el('span', cls);
  s.dataset.sym = sym;
  s.appendChild(symEl(sym));
  return s;
}
export const symName = (sym) => SYM_NAME[sym] || sym;

// one cell's symbol (a BUG on it stays)
function paintCell(cell, sym) {
  cell.dataset.sym = sym;
  const old = cell.querySelector('.sl-sym');
  const s = el('span', 'sl-sym');
  s.appendChild(symEl(sym));
  if (old) old.replaceWith(s);
  else cell.prepend(s);
  cell.title = SYM_NAME[sym] || sym;
}
function bugOn(cell) {
  if (cell.querySelector('.sl-bug')) return;
  cell.appendChild(icEl('bug', 'sl-bug'));
}
// a column's reel while it turns: a strip of four symbols, twice over (the CSS moves it by half its height, round and
// round; four is the fewest that fill a column of three, so a phone has fewer pictures to move)
function stripEl(col) {
  const strip = el('div', 'sl-strip');
  const order = [...SYMS.slice(col % SYMS.length), ...SYMS.slice(0, col % SYMS.length)].slice(0, 4);
  for (let k = 0; k < 2; k++) for (const sym of order) {
    const c = el('div', 'sl-scell');
    c.dataset.sym = sym;
    c.appendChild(symEl(sym));
    strip.appendChild(c);
  }
  return strip;
}

export class SlotTable {
  // host: the Casino (web/js/casino.js)
  constructor(host) {
    this.host = host;
    this.rollFrom = 0; // when this page pressed SPIN (the reels turn from then)
    this.rolling = false;
    this.dropFor = null; // the shop: the patch to buy once one held is chosen to be taken off
    this.snd = new SlotSfx(host.sfx);
    host.body.addEventListener('click', (e) => {
      if (host.mode === 'slot' && !e.target.closest('.sl-leave')) this.disarmLeave?.();
    }, true);
    host.body.addEventListener('keydown', (e) => {
      if (host.mode !== 'slot' || e.key !== 'Escape' || e.isComposing || host.pending) return;
      const close = host.body.querySelector('.sl-back, .sl-swap ~ .cz-acts .dim, .sl-patch[aria-expanded="true"], .sl-total[aria-expanded="true"]');
      if (!close && !host.body.querySelector('.sl-leave.hot')) return;
      e.preventDefault();
      e.stopPropagation();
      if (close) {
        close.focus();
        close.click();
      } else this.disarmLeave?.();
    });
  }

  get S() {
    return (this.host.S && this.host.S.slot) || null;
  }

  get R() {
    const r = this.host.S && this.host.S.slotRules;
    return r || { rounds: 3, sprints: 4, slots: 5, versions: ['v0.1', 'v0.2', 'v0.3', 'v1.0'], returns: [0, 0.5, 1, 2, 4], tickets: { reroll: 1, drop: 1 } };
  }

  // the arena's table: its bulbs grow faster as the PT come near the quota (0–10)
  heat() {
    const S = this.S;
    const turning = this.host.body.dataset.spin && this.quota;
    if (!S?.quota || (S.done && !turning)) return 0;
    const pt = turning ? this.quota.shown : S.pt;
    return Math.max(0, Math.min(10, Math.floor((pt / S.quota) * 10)));
  }

  // called by casino.js render(); `force` draws again even when the run has not moved
  render(force = false) {
    const H = this.host;
    const S = this.S;
    const prev = H.last.slot;
    H.last.slot = S ? { id: S.id, step: S.step } : null;
    const same = !!(prev && S && prev.id === S.id);
    if (!force && same && prev.step === S.step) return;
    H.clearTimers();
    const wasTurning = this.rolling && this.boardEl && this.boardEl.isConnected;
    this.rolling = false;
    delete H.body.dataset.spin; // (data-spin="on": a spin's show is running; tests wait for it to end)
    // this page pressed SPIN and the board came back: the spin is shown first, the next phase after it. The reels
    // turning since the press go on in the same board (nothing is drawn again: a phone keeps its frame rate)
    const spun = H.pressed === 'slot:spin' && same && S.last && prev.step !== S.step;
    if (spun) {
      let dur = 0;
      if (H.calm) {
        // Show the settled board in one frame, including the last spin before a shop.
        this.rollFrom = 0;
        this.drawRun(S, { animate: false });
        this.snd.reelStop(4);
        this.bigWin(S, S.last, this.payOrder(S.last));
      } else {
        dur = wasTurning ? this.animateSpin(S, S.last, { cells: this.cells, board: this.boardEl, quota: this.quota, spin: this.spinBtn, ptBefore: S.pt - S.last.total }) : this.drawRun(S, { animate: true });
      }
      if (S.phase !== 'spin') {
        H.lockUntil = performance.now() + (dur + TIMING.roundEnd) * 1000;
        H.body.inert = true;
        H.later(dur + TIMING.roundEnd, () => this.drawPhase(S, { fresh: true }));
      }
      return;
    }
    if (!force) this.dropFor = null;
    if (H.pressed === 'slot:buy' || H.pressed === 'slot:pick') this.snd.install();
    // (LEAVE pressed on this page: the end and its coins show here)
    this.drawPhase(S, { fresh: H.pressed === 'slot:leave', same });
  }

  // the view for the run's phase
  drawPhase(S, { fresh = false, same = true } = {}) {
    this.dropFor = this.dropFor && S && S.phase === 'shop' ? this.dropFor : null;
    if (!S || (S.done && !same && !fresh)) return this.drawLobby(S);
    if (S.done) return this.drawOver(S, fresh);
    if (S.phase === 'kickoff') return this.drawKickoff(S);
    if (S.phase === 'shop') return this.drawShop(S, fresh);
    return this.drawRun(S, { animate: false });
  }

  start() {
    const H = this.host;
    H.body.textContent = '';
    H.body.classList.remove('cz-hit', 'cz-bust');
    H.setHeat(0);
    const head = el('div', 'cz-head');
    H.body.appendChild(head);
    return head;
  }

  done(ready = true) {
    this.host.layoutScene();
    this.host.later(0.7, () => this.host.layoutScene());
    if (ready) this.host.ready();
  }

  // A patch can still raise a symbol's value while that symbol is off the reels.
  removed(sym) {
    return !!sym && this.S?.patches.some(({ id }) => this.R.patches?.find((p) => p.id === id)?.fx.remove === sym);
  }

  // Use this run's rules, including old saves. Compare the total effect at each level, not just one copy.
  patchFx(id, lv = 1, upgrade = false) {
    const fx = this.R.patches?.find((p) => p.id === id)?.fx;
    if (!fx) return patchName(id);
    const effect = (at) => upgrade ? `${at(lv)} → ${at(lv + 1)}` : at(lv);
    const add = (n, unit = '') => effect((k) => `+${mul(k * n)}${unit}`);
    const values = {
      linter: () => add(fx.symAdd.semi),
      espresso: () => add(fx.symMul.coffee),
      stargazer: () => add(fx.symMul.star),
      tallMonitor: () => add(fx.patMul.column),
      italics: () => add(fx.patMul.diag),
      rubberDuck: () => add(fx.luck, '%'),
      debugger: () => effect((k) => k * fx.debug),
      testSuite: () => effect((k) => `÷${mul(1 / (1 - fx.bugCut) ** k)}`),
      ultrawide: () => add(fx.patMul.line3),
      pixelArt: () => add(fx.patMul.block),
      pairProgramming: () => add(fx.luck, '%'),
      overtime: () => add(fx.spins),
      ciPipeline: () => add(fx.ci / 4),
      scopeCut: () => add(fx.luck, '%'),
      greenBuild: () => add(fx.allMul),
    };
    let desc = t(`casino.slot.patch.${id}`, { n: values[id]?.(), more: fx.patMul?.line4 && add(fx.patMul.line4) });
    if (id === 'debugger' && fx.symAdd?.brace) desc += t('casino.slot.value', { sym: '{}', n: add(fx.symAdd.brace) });
    if (fx.symAdd?.brace && this.removed('brace')) return desc + ' · ' + t('casino.slot.removed', { sym: '{}' });
    if (id === 'testSuite' && fx.symAdd?.semi) return desc + t('casino.slot.value', { sym: ';', n: add(fx.symAdd.semi) });
    return desc;
  }

  offerEffect(o) {
    const S = this.S;
    const last = S.sprint === this.R.sprints && S.round === this.R.rounds - 1;
    if (last && o.id === 'ciPipeline') return t('casino.slot.noGrowth');
    return this.patchFx(o.id, o.lv || 1, !!o.lv);
  }

  // The release is earned at the deadline, even when the PT crossed the line earlier.
  track(S) {
    const row = el('div', 'sl-track');
    this.R.versions.forEach((v, i) => {
      const done = i < S.released;
      const next = !S.done && i === S.released;
      const node = el('span', done ? 'shipped' : next ? 'target' : '');
      if (next) node.setAttribute('aria-current', 'step');
      node.append(icEl(done ? 'check' : next ? 'rocket' : 'flag'), document.createTextNode(v));
      row.appendChild(node);
    });
    return row;
  }

  // ── lobby ──────────────────────────────────────────────────────────────
  drawLobby(S) {
    const H = this.host;
    const head = this.start();
    H.pose('idle');
    const msg = el('div', 'cz-msg');
    if (S && S.done) msg.appendChild(this.resultLine(S));
    msg.appendChild(this.favLine());
    const rules = el('ul', 'cz-rules');
    for (const k of ['rule1', 'rule2', 'rule3']) rules.appendChild(el('li', '', t(`casino.slot.${k}`)));
    msg.appendChild(rules);
    const lobby = el('div', 'cz-lobby');
    lobby.append(H.dealerTag(), msg);
    // (the dealer at START is the run's: its favourite stays for the whole run)
    const pick = H.amountPicker('slot', 'SHIP IT', (bet) => H.send('slot', 'start', { bet, mascot: H.mascot }), (v, ok) => {
      head.textContent = '';
      if (ok) head.appendChild(el('span', 'cz-meta', `BET ${fmtBig(v)} Cr`));
    });
    H.body.append(lobby, pick);
    this.done();
  }

  // the lobby's line for the dealer's favourite symbol (empty when there is none to show)
  favLine() {
    const line = el('div', 'sl-favline');
    const fav = favoriteOf(this.host.mascot, this.R);
    if (!fav) return line;
    line.append(symMark(fav), document.createTextNode(t('casino.slot.fav', { sym: symName(fav), n: this.R.favoriteBonus || 1 })));
    return line;
  }

  // the mascot changed (GUILD → CHARACTERS): the lobby's favourite line follows it. A run keeps the favourite it
  // started with
  mascotChanged() {
    this.host.body.querySelectorAll('.sl-favline').forEach((n) => n.replaceWith(this.favLine()));
  }

  // ── kickoff ────────────────────────────────────────────────────────────
  drawKickoff(S) {
    const H = this.host;
    const head = this.start();
    head.textContent = `BET ${fmtBig(S.bet)} Cr`;
    H.body.append(this.track(S), el('div', 'cz-msg', t('casino.slot.kickoff', { q: fmtBig(S.quota) })));
    const offers = el('div', 'sl-offers');
    for (const o of S.offers || []) {
      const card = this.offerCard(o, { label: 'FREE', onClick: () => H.send('slot', 'pick', { id: o.id }) });
      offers.appendChild(card);
    }
    H.body.appendChild(offers);
    const acts = el('div', 'cz-acts');
    acts.appendChild(this.leaveButton(S));
    H.body.appendChild(acts);
    this.done();
  }

  // ── the run: quota, board, patterns, SPIN ──────────────────────────────
  // animate: this page pressed SPIN (the reels turn and stop, then luck, DEBUGGER, the patterns). → seconds it takes
  drawRun(S, { animate }) {
    const H = this.host;
    const R = this.R;
    const head = this.start();
    head.textContent = `SPRINT ${S.sprint}/${R.sprints} · ROUND ${S.round}/${R.rounds}`;
    const L = S.last;
    // the board of a round not begun yet is the last round's: shown dim, with no patterns
    const fresh = S.phase === 'spin' && S.spin === 0;
    const ptBefore = animate && L ? S.pt - L.total : S.pt;

    const run = el('div', 'sl-run');
    // the board: five columns of three cells (cell = row * 5 + column), the patterns' lines over them
    const board = el('div', `sl-board${fresh || !L ? ' idle' : ''}`);
    const cells = new Array(15);
    const cols = [];
    for (let c = 0; c < 5; c++) {
      const col = el('div', 'sl-col');
      for (let r = 0; r < 3; r++) {
        const cell = el('div', 'sl-cell');
        const i = r * 5 + c;
        if (L) paintCell(cell, animate ? L.rolled[i] : L.grid[i]); // (no spin yet in this run: empty cells)
        cells[i] = cell;
        col.appendChild(cell);
      }
      cols.push(col);
      board.appendChild(col);
    }
    const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    lines.setAttribute('class', 'sl-lines');
    lines.setAttribute('aria-hidden', 'true');
    board.appendChild(lines);
    this.boardEl = board;
    this.cols = cols;
    this.lines = lines;
    if (L && !animate && !fresh) {
      const fixed = new Set(L.fixed);
      for (const i of L.bugs) if (!fixed.has(i)) bugOn(cells[i]);
      for (const p of L.pays) for (const i of p.cells) cells[i].classList.add(p.bug ? 'bugged' : 'hit');
      // the lines once the board has its size (a reload, the page opened again)
      requestAnimationFrame(() => {
        if (board.isConnected && !this.rolling && !H.body.dataset.spin) this.payOrder(L).forEach((p) => this.drawLine(p, { now: true }));
      });
    }
    const side = el('div', 'sl-side');
    const quota = this.quotaBox(S, ptBefore);
    // The total stays visible even on a small phone. Expand it for the individual patterns.
    const pays = el('div', 'sl-pays');
    const summary = H.button('', () => {
      const open = run.classList.toggle('details');
      summary.setAttribute('aria-expanded', String(open));
      pays.tabIndex = open && pays.scrollHeight > pays.clientHeight ? 0 : -1;
      pays.scrollTop = 0;
    }, 'sl-total');
    summary.setAttribute('aria-expanded', 'false');
    summary.setAttribute('aria-controls', 'sl-breakdown');
    pays.id = 'sl-breakdown';
    pays.setAttribute('role', 'region');
    pays.setAttribute('aria-label', t('casino.slot.details'));
    this.summary = summary;
    this.pays = pays;
    if (L && !animate && !fresh) this.fillPays(pays, L);
    this.showTotal(fresh || animate ? null : L, S);
    side.append(quota.box, summary, pays);
    run.append(H.dealerTag(), board, side);
    H.body.append(this.track(S), run);

    const acts = el('div', 'cz-acts');
    const spin = H.button(`SPIN ${Math.min(S.spin + 1, S.spins)}/${S.spins}`, () => this.pressSpin(), 'main sl-spin');
    spin.disabled = S.phase !== 'spin' || animate;
    acts.append(spin, this.leaveButton(S));
    H.body.append(acts, this.patchRow(S));
    this.cells = cells;
    this.spinBtn = spin;
    this.quota = quota;
    this.done(!animate && S.phase === 'spin');
    if (!animate || !L) return 0;
    return this.animateSpin(S, L, { cells, board, quota, spin, ptBefore });
  }

  showTotal(L, S) {
    const summary = this.summary;
    const hits = L?.pays.filter((p) => p.pt > 0).length || 0;
    const blocked = (L?.pays.length || 0) - hits;
    const more = !!(L && (L.pays.length || L.fixed.length || L.luck.length));
    summary.disabled = !more;
    summary.classList.toggle('paid', hits > 0);
    const text = !L ? t('casino.slot.roundStart', { r: S.round })
      : hits ? t('casino.slot.patterns', { n: hits }) : blocked ? t('casino.slot.blocked') : t('casino.slot.noPattern');
    summary.replaceChildren(el('span', '', text));
    if (L) summary.appendChild(el('b', '', `+${fmtBig(L.total)} PT`));
    if (more) summary.appendChild(el('small', '', t('casino.slot.details')));
  }

  // the quota box: the version aimed at, PT / QUOTA with a bar, how much and how many spins are left; TICKET, LUCK, BUG
  quotaBox(S, pt) {
    const R = this.R;
    const box = el('div', 'sl-quota');
    const top = el('div', 'sl-qline');
    const ptEl = el('b', 'sl-pt', fmtBig(pt));
    top.append(el('span', 'sl-ver', S.version), ptEl, el('span', 'sl-of', ` / ${fmtBig(S.quota)} PT`));
    // the run's dealer's favourite symbol: FAV, its picture, +1 (the line stays on a phone and in a low window)
    if (S.fav) {
      const n = R.favoriteBonus || 1;
      const fav = el('span', 'sl-fav', 'FAV');
      const off = this.removed(S.fav);
      fav.title = off ? t('casino.slot.removed', { sym: symName(S.fav) }) : t('casino.slot.favTitle', { sym: symName(S.fav), n });
      fav.append(symMark(S.fav), document.createTextNode(off ? 'OFF' : `+${n}`));
      top.appendChild(fav);
    }
    const bar = el('div', 'sl-bar');
    const fill = el('i');
    bar.appendChild(fill);
    const left = el('div', 'sl-left');
    // (the round also shows here on a phone, where the line over the board steps aside for the four mode buttons)
    const info = el('div', 'sl-info');
    // Match the server's one-in-a-million draw. A small remaining chance must not read as zero.
    const bugPercent = Math.round(S.bugRate * 1e6) / 1e4;
    info.append(el('span', 'sl-round', `ROUND ${S.round}/${R.rounds} · `), document.createTextNode(`TICKET ${fmt(S.tickets)} · LUCK ${fmt(S.luck)}% · BUG ${bugPercent}%`));
    const sub = el('div', 'sl-qsub');
    sub.append(left, info);
    const spinsLeft = (R.rounds - S.round) * S.spins + (S.spins - S.spin);
    let shown = pt;
    const set = (v) => {
      shown = v;
      ptEl.textContent = fmtBig(v);
      fill.style.transform = `scaleX(${Math.min(1, v / S.quota).toFixed(4)})`; // (a transform: no layout each frame)
      bar.classList.toggle('full', v >= S.quota);
      const bonus = Math.floor((v - S.quota) * 4 / S.quota);
      if (!spinsLeft) left.textContent = v >= S.quota ? t('casino.slot.met') : t('casino.slot.shortPT', { n: fmtBig(S.quota - v) });
      else if (v < S.quota) left.textContent = t('casino.slot.toGo', { n: fmtBig(S.quota - v), s: spinsLeft });
      else if (bonus < R.tickets.overMax && S.sprint < R.sprints) {
        const gap = Math.ceil(S.quota * (1 + (bonus + 1) / 4)) - v;
        left.textContent = t('casino.slot.bonus', { n: fmtBig(gap), s: spinsLeft });
      } else left.textContent = t('casino.slot.reached', { s: spinsLeft });
    };
    set(pt);
    box.append(top, bar, sub);
    return { box, set, get shown() { return shown; } };
  }

  // the last spin's lines: luck, DEBUGGER, each pattern with its formula, the total
  fillPays(box, L, upTo = Infinity) {
    box.textContent = '';
    for (const l of L.luck) box.appendChild(el('div', 'sl-pay luck', `LUCK · ${SYM_NAME[l.from]} → ${SYM_NAME[l.to]}`));
    if (L.fixed.length) box.appendChild(el('div', 'sl-pay fix', t('casino.slot.fixed', { n: L.fixed.length })));
    const order = this.payOrder(L);
    order.slice(0, upTo).forEach((p) => box.appendChild(this.payLine(p)));
    box.scrollTop = box.scrollHeight;
  }

  // a line added to the patterns' list: the list shows its end (on a phone, one line: the newest)
  addPay(node) {
    if (!this.pays) return;
    this.pays.appendChild(node);
    this.pays.scrollTop = this.pays.scrollHeight;
  }

  // the patterns in the order they light up: the smaller first, a BUG's at the end of its size
  payOrder(L) {
    return L.pays.slice().sort((a, b) => (a.f ? a.f[2] : 0) - (b.f ? b.f[2] : 0) || a.pt - b.pt);
  }

  payLine(p) {
    const line = el('div', `sl-pay${p.bug ? ' bug' : ''}`);
    const f = p.f || [0, 1, 0, 1, 1];
    const sym = `${SYM_NAME[p.sym] || p.sym} ${mul(f[0])} × ${mul(f[1])}`;
    const kind = `${KIND_NAME[p.kind] || p.kind} ${mul(f[2])} × ${mul(f[3])}`;
    const all = f[4] !== 1 ? ` × ${mul(f[4])}` : '';
    line.textContent = p.bug ? `${KIND_NAME[p.kind] || p.kind} · ${SYM_NAME[p.sym] || p.sym} · BUG = 0` : `${kind} · ${sym}${all} = ${fmtBig(p.pt)}`;
    return line;
  }

  // the reels of these columns start turning (a strip each; CALM: the cells only dim)
  turn(cols) {
    const still = this.host.calm;
    for (const col of cols) {
      if (col.classList.contains('rolling')) continue;
      col.classList.add('rolling');
      if (!still) col.appendChild(stripEl(this.cols.indexOf(col)));
    }
  }

  // a column stops on its three cells (a bounce)
  land(col) {
    col.classList.remove('rolling', 'reach');
    const strip = col.querySelector('.sl-strip');
    if (strip) strip.remove();
    if (this.host.calm) return;
    col.classList.remove('landed');
    void col.offsetWidth;
    col.classList.add('landed');
  }

  // a pattern's line over the board: through its cells' centres (a BLOCK and FULL BOARD: a frame round them); a BUG's
  // red and dashed. now: drawn at once (no stroke running along it)
  drawLine(p, { now = false } = {}) {
    const board = this.boardEl;
    const svg = this.lines;
    if (!board || !svg || !board.isConnected) return;
    const B = board.getBoundingClientRect();
    if (!B.width) return;
    svg.setAttribute('viewBox', `0 0 ${Math.round(B.width)} ${Math.round(B.height)}`);
    const centre = (i) => {
      const r = this.cells[i].getBoundingClientRect();
      return [r.left - B.left + r.width / 2, r.top - B.top + r.height / 2, r.width];
    };
    let pts;
    if (p.kind === 'block' || p.kind === 'full') {
      const cs = p.cells.map(centre);
      const half = cs[0][2] * 0.46;
      const x0 = Math.min(...cs.map((c) => c[0])) - half;
      const x1 = Math.max(...cs.map((c) => c[0])) + half;
      const y0 = Math.min(...cs.map((c) => c[1])) - half;
      const y1 = Math.max(...cs.map((c) => c[1])) + half;
      pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
    } else pts = p.cells.map(centre);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    line.setAttribute('points', pts.map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(' '));
    line.setAttribute('class', `sl-line${p.bug ? ' bug' : ''}`);
    svg.appendChild(line);
    if (now || this.host.calm) return;
    let len = 0;
    for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    line.style.strokeDasharray = p.bug ? '' : `${len}`;
    line.style.strokeDashoffset = p.bug ? '' : `${len}`;
    void line.getBoundingClientRect();
    line.classList.add('run');
    line.style.strokeDashoffset = '0';
  }

  // a pattern's PT floats up from its last cell
  pop(p) {
    const board = this.boardEl;
    if (!board || this.host.calm) return;
    const B = board.getBoundingClientRect();
    const r = this.cells[p.cells[p.cells.length - 1]].getBoundingClientRect();
    const n = el('span', `sl-pop${p.bug ? ' bug' : ''}`, p.bug ? 'BUG' : `+${fmtBig(p.pt)}`);
    n.style.left = `${r.left - B.left + r.width / 2}px`;
    n.style.top = `${r.top - B.top + r.height * 0.2}px`;
    board.appendChild(n);
    n.addEventListener('animationend', () => n.remove());
    n.addEventListener('animationcancel', () => n.remove());
  }

  // the spin's show, in the order of TIMING; the buttons wait until it ends. → seconds
  animateSpin(S, L, { cells, board, quota, spin, ptBefore }) {
    const H = this.host;
    const T = TIMING;
    const snd = this.snd;
    const since = this.rollFrom ? (performance.now() - this.rollFrom) / 1000 : T.reels;
    const fromPress = !!this.rollFrom;
    this.rollFrom = 0;
    const first = Math.max(0.15, T.reels - since);
    const reach = reachOf(L);
    H.body.dataset.spin = 'on';
    // the reels turn (they were turning since the press: a fresh board turns them on again)
    this.turn(this.cols);
    if (!fromPress) snd.reelSpin(first + 4 * T.stopGap);
    for (let c = 0; c < 5; c++) {
      const stopAt = first + c * T.stopGap + (c === 4 && reach ? T.reach : 0);
      H.later(stopAt, () => {
        for (let r = 0; r < 3; r++) {
          const i = r * 5 + c;
          paintCell(cells[i], L.rolled[i]);
          if (L.bugs.includes(i)) bugOn(cells[i]);
        }
        this.land(this.cols[c]);
        snd.reelStop(c);
      });
    }
    // a reach: the last column turns on while the others have stopped, under a drumroll
    if (reach) {
      H.later(first + 3 * T.stopGap, () => {
        this.cols[4].classList.add('reach');
        snd.reach(T.reach + T.stopGap);
      });
    }
    let at = first + 4 * T.stopGap + T.settle + (reach ? T.reach : 0);
    // luck: a cell turns over to its neighbour's symbol
    for (const l of L.luck) {
      H.later(at, () => {
        const c = cells[l.cell];
        paintCell(c, l.to);
        c.classList.remove('lucky');
        void c.offsetWidth;
        c.classList.add('lucky');
        this.addPay(el('div', 'sl-pay luck', `LUCK · ${SYM_NAME[l.from]} → ${SYM_NAME[l.to]}`));
        snd.luck();
      });
      at += T.luck;
    }
    // DEBUGGER: a check stamped on the BUG, and the BUG walks off the board
    for (const i of L.fixed) {
      H.later(at, () => {
        const b = cells[i].querySelector('.sl-bug');
        if (b) b.classList.add('fixed');
        const ok = icEl('check', 'sl-check');
        cells[i].appendChild(ok);
        snd.fix();
      });
      at += T.fix;
    }
    if (L.fixed.length) H.later(at - T.fix, () => this.addPay(el('div', 'sl-pay fix', t('casino.slot.fixed', { n: L.fixed.length }))));
    // the patterns, one by one: the cells pop, the line runs through them, the PT floats up
    const order = this.payOrder(L);
    const each = order.length ? Math.min(T.payEach, T.payMax / order.length) : 0;
    let pt = ptBefore;
    order.forEach((p, k) => {
      H.later(at, () => {
        for (const i of p.cells) {
          const c = cells[i];
          c.classList.remove('hit', 'bugged');
          void c.offsetWidth;
          c.classList.add(p.bug ? 'bugged' : 'hit');
        }
        this.drawLine(p);
        this.pop(p);
        this.addPay(this.payLine(p));
        pt += p.pt;
        quota.set(pt);
        if (p.bug) snd.bug();
        else snd.pattern(k, p.cells.length);
      });
      at += each;
    });
    const end = at + T.tail;
    H.body.inert = true;
    H.lockUntil = performance.now() + end * 1000;
    H.later(end, () => {
      this.showTotal(L, S);
      // Also update the last board before the shop. No spin or bonus target remains after the deadline.
      const q = this.quotaBox(S, S.pt);
      if (quota.box.isConnected) quota.box.replaceWith(q.box);
      this.quota = q;
      if (S.phase === 'spin') {
        spin.textContent = `SPIN ${Math.min(S.spin + 1, S.spins)}/${S.spins}`;
        spin.disabled = false;
        H.layoutScene();
        H.ready();
      }
      board.classList.remove('idle');
      delete H.body.dataset.spin;
      this.bigWin(S, L, order);
    });
    return end;
  }

  // Keep ordinary bonuses at the board. Let the deadline or a release have its own ending.
  bigWin(S, L, order) {
    const H = this.host;
    if (!(L.total > 0)) return;
    const tier = tierOf(L.total, S.quota);
    this.snd.payout(tier, order.length);
    if (tier && S.phase === 'spin') H.tableReward?.({ game: 'slot', kind: 'points', amount: L.total, tier });
    if (!tier || H.calm || S.phase !== 'spin') return;
    this.summary.classList.add('bonus');
    const now = performance.now();
    if (tier < 2 || (this.bigAt && now - this.bigAt < 6000)) return;
    this.bigAt = now;
    const title = `+${fmtBig(L.total)} PT`;
    H.react('fail', 2.2);
    this.shake(tier === 3 ? 8 : 5);
    if (tier === 2) H.later(0.15, () => H.cutin('peak', `BIG SPIN ${title}`));
    if (tier === 3) {
      const best = order.filter((p) => !p.bug).sort((a, b) => b.pt - a.pt)[0];
      const sub = best ? `${KIND_NAME[best.kind] || best.kind} · ${SYM_NAME[best.sym] || best.sym}` : '';
      H.celebrate(5, `MEGA SPIN ${title}`, { kind: 'money', rainbow: true, sub });
      // the table's sunburst (from heat 5; 6 is what DOUBLE UP's 6th win shows: the same weight on a phone)
      H.later(0.4, () => H.say(t('casino.slot.say.huge')));
      H.scene({ heat: 6 });
      H.later(2.6, () => H.layoutScene());
    }
  }

  // the panel shakes (casino.css cz-hit; --heat sets how hard)
  shake(heat) {
    if (this.host.calm) return;
    const body = this.host.body;
    body.style.setProperty('--heat', String(heat));
    body.classList.remove('cz-hit');
    void body.offsetWidth;
    body.classList.add('cz-hit');
  }

  // SPIN: the reels start turning at once (the answer of the server stops them)
  async pressSpin() {
    const H = this.host;
    if (H.pending || performance.now() < H.lockUntil || !this.cells) return;
    this.rollFrom = performance.now();
    this.rolling = true;
    H.body.dataset.spin = 'on';
    if (this.spinBtn) this.spinBtn.disabled = true;
    if (this.boardEl) this.boardEl.classList.remove('idle');
    // the last spin's marks go: its lines, lights, BUGs and checks, its patterns' list
    if (this.lines) this.lines.textContent = '';
    for (const c of this.cells) {
      c.classList.remove('hit', 'bugged', 'lucky');
      c.querySelectorAll('.sl-bug, .sl-check').forEach((n) => n.remove());
    }
    if (this.pays) {
      this.pays.textContent = '';
      this.pays.tabIndex = -1;
      this.pays.closest('.sl-run').classList.remove('details');
      this.summary.setAttribute('aria-expanded', 'false');
      this.summary.disabled = true;
      this.summary.classList.remove('paid', 'bonus');
      this.summary.textContent = t('casino.slot.spinning');
    }
    this.turn(this.cols || []);
    if (!H.calm) this.snd.reelSpin(TIMING.reels + 4 * TIMING.stopGap);
    await H.send('slot', 'spin');
    // no new board (the server refused, or could not be reached): the board as it was
    if (this.rolling && H.mode === 'slot') {
      this.rolling = false;
      this.rollFrom = 0;
      this.render(true);
    }
  }

  // LEAVE: two presses (the run ends here and the bet comes back for the releases so far)
  leaveButton(S) {
    const H = this.host;
    const x = this.R.returns[S.released] || 0;
    let armed = 0;
    let timer;
    this.disarmLeave = () => {
      if (!armed) return;
      armed = 0;
      clearTimeout(timer);
      b.textContent = `LEAVE · ×${mul(x)}`;
      b.classList.remove('hot');
    };
    const b = H.button(`LEAVE · ×${mul(x)}`, () => {
      if (armed && Date.now() - armed < 3000) {
        this.disarmLeave();
        H.send('slot', 'leave');
        return;
      }
      armed = Date.now();
      b.textContent = `LEAVE? · ${fmtBig(S.owedNow)} Cr`;
      b.classList.add('hot');
      timer = setTimeout(this.disarmLeave, 3000);
      H.timers.push(timer);
    }, 'dim sl-leave');
    b.title = t('casino.slot.leaveTitle', { x: mul(x), n: fmtBig(S.owedNow) });
    return b;
  }

  // the patches held, in their slots (empty slots dashed). pick(id): the shop asks which one to take off
  patchRow(S, pick = null) {
    const row = el('div', `sl-patches${pick ? ' picking' : ''}`);
    const tip = el('div', 'sl-tip');
    for (let i = 0; i < this.R.slots; i++) {
      const p = S.patches[i];
      if (!p) {
        row.appendChild(el('span', 'sl-patch empty', '·'));
        continue;
      }
      const b = el('button', `sl-patch r-${p.rarity}`);
      b.type = 'button';
      b.append(patchIcon(p.id), el('span', 'sl-name', patchName(p.id)));
      if (p.lv > 1) b.append(el('i', '', `Lv${p.lv}`));
      b.title = this.patchFx(p.id, p.lv);
      if (pick) b.appendChild(el('span', 'sl-fx', b.title));
      else b.setAttribute('aria-expanded', 'false');
      b.addEventListener('click', () => {
        if (pick) return pick(p.id);
        const open = b.getAttribute('aria-expanded') !== 'true';
        row.querySelectorAll('button').forEach((other) => other.setAttribute('aria-expanded', String(open && other === b)));
        tip.textContent = open ? `${patchName(p.id)}${p.lv > 1 ? ` Lv${p.lv}` : ''} · ${b.title}` : '';
      });
      row.appendChild(b);
    }
    const wrap = el('div', 'sl-patchbox');
    wrap.append(row, tip);
    return wrap;
  }

  // a patch offered: its rarity, name, level if held, what it does, and what it costs
  offerCard(o, { label, onClick, disabled = false }) {
    const S = this.S;
    const R = this.R;
    const card = el('button', `sl-offer r-${o.rarity}`);
    card.type = 'button';
    const top = el('div', 'sl-otop');
    top.append(patchIcon(o.id), el('b', '', patchName(o.id)), el('span', 'sl-rar', o.rarity.toUpperCase()));
    if (o.lv) top.append(el('i', 'sl-lv', `Lv${o.lv} → ${o.lv + 1}`));
    const fx = R.patches?.find((p) => p.id === o.id)?.fx;
    if ((fx?.symMul?.[S.fav] || fx?.symAdd?.[S.fav]) && !this.removed(S.fav)) top.appendChild(el('i', 'sl-lv', 'FAV'));
    card.append(top, el('span', 'sl-fx', this.offerEffect(o)), el('span', 'sl-price', label));
    card.disabled = disabled;
    card.addEventListener('click', onClick);
    return card;
  }

  // ── the shop ───────────────────────────────────────────────────────────
  drawShop(S, fresh) {
    const H = this.host;
    const R = this.R;
    const head = this.start();
    head.textContent = `SPRINT ${S.sprint}/${R.sprints} · ROUND ${S.round}/${R.rounds}`;
    const chosen = this.dropFor && S.offers.find((o) => o.id === this.dropFor);
    if (chosen) return this.drawSwap(S, chosen);
    const shop = el('div', 'sl-shop');
    shop.appendChild(this.track(S));
    // a release first (and its moment, once, on the page that played it)
    if (S.release) {
      const line = el('div', 'cz-msg');
      line.append(el('b', 'win', `${S.release.version} RELEASED`), document.createTextNode(` ${t('casino.slot.released', { pt: fmtBig(S.release.pt), q: fmtBig(S.release.quota), n: releaseTickets(S, R) })}`), el('span', 'sl-wide', ` ${t('casino.slot.nextZero')}`));
      shop.appendChild(line);
      // the release, once, on the page that played it: a rocket lifts off the panel, the banner, the fanfare
      if (fresh) {
        this.snd.release();
        H.react('fail');
        H.say(t('casino.slot.say.release', { v: S.release.version }));
        H.celebrate(3, `${S.release.version} RELEASED`, { kind: 'money', sub: `${fmtBig(S.release.pt)} / ${fmtBig(S.release.quota)} PT` });
        this.launch();
      }
    }
    const nextSprint = !!S.release;
    const info = el('div', 'sl-info sl-shopinfo');
    const versions = R.versions;
    const held = `PATCH ${S.patches.length}/${R.slots}`;
    const inspect = el('button', 'sl-inspect', held);
    inspect.type = 'button';
    inspect.title = t('casino.slot.inventory');
    inspect.setAttribute('aria-label', `${inspect.title} ${S.patches.length}/${R.slots}`);
    inspect.addEventListener('click', () => this.drawInventory(S));
    info.append(el('b', '', `TICKET ${fmt(S.tickets)}`), inspect, el('span', '', nextSprint
      ? `NEXT ${versions[S.sprint] || ''} · ${fmtBig((R.quotas || [])[S.sprint] || 0)} PT`
      : `${S.version} · ${fmtBig(S.pt)} / ${fmtBig(S.quota)} PT`));
    shop.appendChild(info);
    const full = S.patches.length >= R.slots;
    const msg = el('div', full ? 'cz-msg' : 'cz-msg sl-hint', full ? t('casino.slot.shopFull') : t('casino.slot.shop'));
    shop.appendChild(msg);
    const offers = el('div', 'sl-offers');
    for (const o of S.offers || []) {
      const held = !!o.lv;
      const poor = S.tickets + (full && !held ? R.tickets.drop : 0) < o.price;
      const card = this.offerCard(o, {
        label: poor ? t('casino.slot.short', { n: o.price, gap: o.price - S.tickets - (full && !held ? R.tickets.drop : 0) }) : `${o.price} TICKET`,
        disabled: poor,
        onClick: () => {
          if (full && !held) {
            this.dropFor = o.id;
            return this.render(true);
          }
          H.send('slot', 'buy', { id: o.id });
        },
      });
      if (poor) card.title = t('casino.slot.err.tickets');
      offers.appendChild(card);
    }
    if (!(S.offers || []).length) offers.appendChild(el('div', 'cz-note', t('casino.slot.soldOut')));
    shop.appendChild(offers);
    H.body.appendChild(shop);
    const acts = el('div', 'cz-acts');
    const reroll = H.button(`REROLL · ${R.tickets.reroll} TICKET`, () => H.send('slot', 'reroll'));
    reroll.disabled = S.tickets < R.tickets.reroll;
    acts.append(reroll, H.button(nextSprint ? 'NEXT SPRINT' : 'NEXT ROUND', () => H.send('slot', 'next'), 'main'), this.leaveButton(S));
    H.body.appendChild(acts);
    const row = this.patchRow(S);
    row.classList.add('sl-inshop');
    H.body.appendChild(row);
    this.done();
  }

  // Review all held effects even when the shop is too small for a row of patches. No move is sent.
  drawInventory(S) {
    const H = this.host;
    this.start().textContent = `TICKET ${fmt(S.tickets)}`;
    const heading = el('div', 'cz-msg', `${t('casino.slot.inventory')} · ${S.patches.length}/${this.R.slots}`);
    if (S.ciBonus) heading.append(' · ', t('casino.slot.growth', { n: mul(S.ciBonus) }));
    const list = el('ul', 'sl-owned');
    for (const p of S.patches) {
      const item = el('li', `r-${p.rarity}`);
      item.append(patchIcon(p.id), el('b', '', patchName(p.id)), el('span', 'sl-lv', `Lv${p.lv}`), el('span', 'sl-fx', this.patchFx(p.id, p.lv)));
      list.appendChild(item);
    }
    const acts = el('div', 'cz-acts');
    acts.appendChild(H.button(t('casino.slot.back'), () => {
      this.render(true);
      H.body.querySelector('.sl-inspect')?.focus({ preventScroll: true });
    }, 'main sl-back'));
    H.body.append(heading, list, acts);
    if (list.scrollHeight > list.clientHeight) list.tabIndex = 0;
    this.done();
  }

  // Compare what comes in with all five effects that could be removed. The server applies the refund.
  drawSwap(S, chosen) {
    const H = this.host;
    const shop = el('div', 'sl-shop sl-swap');
    const preview = el('div', 'sl-info sl-shopinfo');
    const left = S.tickets + this.R.tickets.drop - chosen.price;
    preview.append(patchIcon(chosen.id), el('b', '', patchName(chosen.id)), el('span', '', `TICKET ${S.tickets} → ${left}`));
    const incoming = el('div', 'sl-incoming', this.offerEffect(chosen));
    const msg = el('div', 'cz-msg', t('casino.slot.dropPick', { n: this.R.tickets.drop, price: chosen.price }));
    shop.append(preview, incoming, msg, this.patchRow(S, (drop) => H.send('slot', 'buy', { id: chosen.id, drop })));
    const acts = el('div', 'cz-acts');
    acts.appendChild(H.button('CANCEL', () => {
      this.dropFor = null;
      this.render(true);
    }, 'dim'));
    H.body.append(shop, acts);
    this.done();
  }

  // ── the end ────────────────────────────────────────────────────────────
  resultLine(S) {
    const line = el('div', 'cz-over');
    const R = this.R;
    const x = R.returns[S.released] || 0;
    if (S.why === 'shipped') line.append(el('b', 'win', 'v1.0 SHIPPED'));
    else if (S.why === 'missed') line.append(el('b', 'lose', 'DEADLINE MISSED'));
    else line.append(el('b', '', 'LEAVE'));
    const sub = S.released ? t('casino.slot.paid', { v: S.shipped, x: mul(x), n: fmtBig(S.paid) }) : t('casino.slot.paidNone');
    line.append(document.createTextNode(` ${sub}`));
    return line;
  }

  drawOver(S, fresh) {
    const H = this.host;
    const head = this.start();
    head.textContent = `BET ${fmtBig(S.bet)} Cr`;
    const over = el('div', 'sl-over');
    const msg = el('div', 'cz-msg');
    if (S.why === 'missed' && S.release) msg.appendChild(el('div', '', t('casino.slot.missed', { q: fmtBig(S.release.quota), pt: fmtBig(S.release.pt), v: S.release.version })));
    if (S.why === 'shipped') msg.appendChild(el('div', '', t('casino.slot.shippedLine')));
    msg.appendChild(this.resultLine(S));
    msg.appendChild(el('div', 'sl-best', `BEST SPIN ${fmtBig(S.best)} PT`));
    over.append(H.dealerTag(), msg);
    H.body.append(this.track(S), over);
    const acts = el('div', 'cz-acts');
    acts.appendChild(
      H.button('NEW RUN', () => {
        H.last.slot = null;
        this.drawLobby(null);
      }, 'main'),
    );
    H.body.appendChild(acts);
    this.done();
    if (!fresh) return;
    // the moment the run ended, on the page that played it
    if (S.why === 'missed') {
      // the deadline passed with the quota short: the panel flashes red and shakes, the dealer's cut-in
      this.snd.missed();
      H.react('done');
      H.say(t('casino.slot.say.missed'));
      H.later(0.1, () => H.cutin('oops', 'DEADLINE MISSED'));
      over.classList.add('missed');
      if (!H.calm) {
        H.body.classList.remove('cz-bust');
        void H.body.offsetWidth;
        H.body.classList.add('cz-bust');
      }
    } else if (S.why === 'shipped') {
      // v1.0: the rocket, the rainbow banner, the dealer goes down
      this.snd.release();
      H.react('down');
      H.say(t('casino.slot.say.shipped'));
      H.celebrate(5, 'v1.0 SHIPPED', { kind: 'money', rainbow: true, sub: t('casino.slot.paid', { v: S.shipped, x: mul(S.returnNow), n: fmtBig(S.paid) }) });
      H.later(0.3, () => H.cutin('win', 'v1.0 SHIPPED'));
      H.scene({ heat: 6 });
      this.launch();
    }
    if (S.paid > 0) H.later(0.3, () => H.payFx(S.paid, S.paid / (S.bet || 1)));
  }

  // a rocket lifts off from the bottom of the panel (a release; CALM: none)
  launch() {
    if (this.host.calm) return;
    const r = el('span', 'sl-launch');
    r.appendChild(icEl('rocket'));
    this.host.body.appendChild(r);
    r.addEventListener('animationend', () => r.remove());
    r.addEventListener('animationcancel', () => r.remove());
  }
}
