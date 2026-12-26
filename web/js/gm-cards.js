// What GameMaster's sessions wait for, as cards in GameMaster's chat (docs/guide/gamemaster.md): a BOSS, a
// prohibition's warning, an AI's choice card, a gate (PARTY SELECT, the review of the prohibition suggestions, a
// skill's "install?"). While GameMaster's LOG is on screen, each waiting item of a session it made or watches gets one
// card, put at the bottom of the LOG when it comes. The user answers on the card: the page sends the answer to the
// server itself (POST /api/approval with from: 'gm', POST /api/sessions/:id/question), never through GameMaster's model.
//   - it shows what the item's own screen shows: the whole target and preview, the prohibition's words and the part
//     that matched, why it asks, the backstage model's one line, and GameMaster's lines (its tool boss_note). A key
//     file's content and change are never on it (the server never sends them)
//   - the same holds as there: a normal BOSS allows / denies once its buttons are armed (0.8 s, as the cards of other
//     sessions); a high-risk BOSS is allowed by holding 0.9 s; a warning's "allow once" and "stop" are held 2 s. Never
//     ALWAYS, nor "fix the prohibition": OPEN goes to the session, where both are
//   - a choice card: the same card as in its own LOG, its answer sent to that session
//   - a gate: OPEN only
//   - answered here: what was chosen; answered elsewhere (its session, another device, the BOSS QUEUE): "settled"
//   - GameMaster's own deferred approval (server/gm/host.js defer: a tool of its that asks every time answered at once,
//     and its card waits with no turn): this card is its only screen. A high-risk BOSS (allow held 0.9 s, deny), with
//     when it expires; no OPEN. Allowed, the server runs the call once and GameMaster hears the result. Expired: "expired";
//     taken back by GameMaster (deferred_cancel): "taken back"
//   - LOOT: a turn of one of its sessions ended while nobody watched it: the Cr its loot pays, opened here (the same
//     PATCH seen as going to that session: paid once, whichever page asks first); "open all" when two or more wait.
//     Collected elsewhere: "collected elsewhere". GameMaster's model has no tool for it
// One line each, so the chat does not scroll away under many cards:
//   - an answered or settled card folds to one line: its result, the session, what it was ("✓ Allowed · #49 ✎
//     screen-check · run_command node scripts/…"). Pressing the line opens the card as it was; pressing it again folds
//     it. One-line cards in a row sit with no gap between them
//   - PACK_AT or more waiting cards of one kind (BOSS, warning, choice card, gate, "install?", candidate, LOOT): the
//     oldest stays a full card, the others are a line each ("Waiting: #45 … · run_command …  Expand"). A line takes no
//     answer: pressing it makes the card full (its buttons armed again 0.8 s later), with the same holds, the whole
//     target and the warning's details as a full card. When the full one is answered, the next oldest becomes full
// Data: each session's meta.pendings and meta.lootDue (server/sessions.js), an item in full from
// GET /api/sessions/:id/pending/:item.
import { api } from './api.js';
import { t } from './i18n.js';
import { questionCard } from './question.js';
import { ic } from './icons.js';
import { fmtBig } from './theme.js';
import { kindName, weekRows, rateBar, paintRate } from './gm-review.js';

const ARM_MS = 800;
const HOLD_HIGH = 900;
const HOLD_WARN = 2000;
const SETTLED_MS = 10 * 60 * 1000; // an answered card comes back with the LOG for this long…
const SETTLED_MAX = 12; // …and only the last ones
const PACK_AT = 3; // this many waiting cards of one kind: the oldest is a full card, the others one line each
// the answers that said no (their line starts with ✕; a settled one with —; the others with ✓)
const NEGATIVE = new Set(['denied', 'stopped', 'gmStopped', 'skipped', 'declined', 'cancelled']);
// ended with no answer from here: answered elsewhere; a deferred approval that expired or that GameMaster took back
const QUIET = new Set(['gone', 'expired', 'withdrawn']);
// a time as ms (a number, or an ISO string)
const msOf = (v) => (typeof v === 'number' ? v : Date.parse(v || '') || 0);
// a session as the lines name it: "#45 ✎ wsl-run-script"
const sesLine = (s) => (s ? `#${s.seq} ${s.sigil || '◆'} ${s.title || ''}`.trim() : '');
// a time of day ("14:05"; another day: "12/07 14:05")
const clockOf = (at) => {
  if (!at) return '';
  const d = new Date(at);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return new Date().toDateString() === d.toDateString() ? hm : `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${hm}`;
};

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const pendingsOf = (s) => (Array.isArray(s.pendings) ? s.pendings : s.pending ? [s.pending] : []);
// boss: a usual BOSS · high: a high-risk one · warn: a prohibition's warning · ask: a choice card · review: a skill
// session's "install it?" · gate: the rest
const kindOf = (p) => (p.kind === 'question' ? 'ask' : p.kind === 'skill' ? 'review' : p.kind === 'party' || p.kind === 'rules' ? 'gate' : p.prohibited ? 'warn' : p.risk === 'high' ? 'high' : 'boss');

export class GmCards {
  // hub: SessionHub; transcript: the LOG; focused(): the session on screen; ready(): its LOG is drawn (not loading);
  // open(id): go to that session; bossOf(ev) / toolShown(tool): main.js; ruleText(hit): a prohibition's words; sfx,
  // toast(text, colour?)
  constructor(deps) {
    Object.assign(this, deps);
    this.cards = new Map(); // item id → { id, sid, kind, x, root, body, acts, noteEl, explainEl, stateEl, state, armedAt, downAt }
    // the cards answered lately ({ x, how, at }): the LOG can be drawn again (a turn that ended while the page did not
    // follow it), and they come back with it, settled, for SETTLED_MS
    this.settled = new Map();
    // LOOT cards (a turn of its sessions ended unwatched, its loot not collected): turn id → card; opened lately
    // ({ x, how, amount, at }); the "open all" bar under them when two or more wait
    this.loots = new Map();
    this.lootSettled = new Map();
    this.allBar = null;
    // skill candidates of its sessions (GET /api/skills/gm): candidate id → card; answered lately; when the list was
    // read last (0: read it at the next sync)
    this.cands = new Map();
    this.candSettled = new Map();
    this.candsAt = 0;
    this.candTimer = null;
    // skill sessions installed from a card here: the NEW CARD celebration plays on this page (main.js onNote)
    this.installing = new Map(); // session id → until
    this.made = 0; // cards made: the order of cards that came at the same time
    // the weekly review of how it tells you (its session's gm.review.card: server/gm/host.js reviewTick): one card
    this.week = null;
    // a turn drawn to its end in the LOG (web/js/transcript.js finish): its "Useful" / "Noisy" buttons, if it is a turn
    // of GameMaster's woken by notices that told you something
    this.logViews = new WeakMap();
    if (this.transcript) this.transcript.onFinish = (view) => {
      this.logViews.set(view.root, view);
      this.rateOne(view.root);
    };
  }

  // Follow only the verified turn and tool. Stored LOG pages and older work
  // blocks are lazy, so wait for the existing renderer rather than copying text.
  async openObservation({ sessionId, turnId, toolId }, current) {
    this.open(sessionId);
    const tr = this.transcript;
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const until = performance.now() + 8000;
    let page = '';
    while (performance.now() < until) {
      await frame();
      if (!current() || this.focused() !== sessionId) break;
      if (!this.ready() || tr.sid !== sessionId) continue;
      const row = [...tr.root.querySelectorAll('.msg.ai[data-turn]')].find((n) => n.dataset.turn === turnId);
      if (!row) {
        const more = tr.el.querySelector(':scope > .history-more');
        if (!more) break;
        if (page !== more.textContent) {
          page = more.textContent;
          more.click();
        }
        continue;
      }
      // The initial load follows the newest message for one more frame.
      await frame();
      if (!current() || this.focused() !== sessionId || !row.isConnected) break;
      tr.follow = false;
      let target = row;
      if (toolId) {
        const view = this.logViews.get(row);
        const tool = view?.tools.get(toolId);
        if (!tool) break;
        const block = tool._bi ?? tool.index;
        const exact = () => [...view.blocks.children].find((n) => n._bi === block && n.matches('details.tool'));
        while (!exact() && view.folded.length && performance.now() < until) {
          view.reveal();
          await frame();
          if (!current() || this.focused() !== sessionId || !row.isConnected) return false;
        }
        target = exact();
        if (!target) break;
        if (view.workRow && !view.workOpen) view.toggleWork();
        if (!target.getClientRects().length) {
          let prev = target.previousElementSibling;
          while (prev && !prev.matches('.seg-work')) prev = prev.previousElementSibling;
          prev?.click();
        }
        target.open = true;
      }
      await frame();
      if (!current() || this.focused() !== sessionId || !target.getClientRects().length) break;
      target.scrollIntoView({ block: 'center', inline: 'nearest' });
      target.classList.add('gm-observed-log');
      setTimeout(() => target.classList.remove('gm-observed-log'), 2500);
      return true;
    }
    return false;
  }

  // a skill was installed from a card in this chat (lately): main.js celebrates it here
  installedHere(sessionId) {
    const until = this.installing.get(sessionId);
    return !!until && until > Date.now();
  }

  // GameMaster's LOG is on screen
  onScreen() {
    const s = this.hub.get(this.focused());
    return !!s && s.kind === 'gm';
  }

  isKid(s) {
    return !!s && s.kind !== 'gm' && !!s.gmWatched;
  }

  // this session's waiting items are cards in the chat on screen now (main.js: no card of another session for them,
  // no louder alert)
  inChat(s) {
    return this.onScreen() && this.isKid(s);
  }

  live() {
    const out = new Map();
    for (const s of this.hub.all()) {
      // GameMaster's own deferred approvals: their card here is their only screen
      if (s.kind === 'gm') {
        for (const p of pendingsOf(s)) if (p && p.id && p.deferred) out.set(p.id, { p, s });
        continue;
      }
      if (!this.isKid(s)) continue;
      for (const p of pendingsOf(s)) if (p && p.id) out.set(p.id, { p, s });
    }
    return out;
  }

  // the sessions changed, or GameMaster's LOG was drawn. quiet: no sound (the LOG just opened)
  sync({ quiet = false } = {}) {
    if (!this.onScreen() || !this.ready()) {
      // (off screen the cards went with the LOG; drawn again when it comes back)
      if (!this.onScreen()) {
        this.cards.clear();
        this.loots.clear();
        this.allBar = null;
        this.cands.clear();
        this.candsAt = 0;
        this.week = null;
      }
      return;
    }
    const live = this.live();
    let redrawn = false;
    for (const [id, c] of [...this.cards]) {
      const x = live.get(id);
      if (!c.root.isConnected) {
        // the LOG was drawn again: its cards are made again below (one answered meanwhile: as settled)
        if (!x && (c.state === 'wait' || c.state === 'sending')) this.settled.set(id, { x: c.x, how: c.sentHere || 'gone', at: Date.now() });
        this.cards.delete(id);
        redrawn = true;
        continue;
      }
      if (!x) {
        if (c.state === 'wait' || c.state === 'sending') this.settle(c, 'gone');
        continue;
      }
      this.paintLive(c, x);
    }
    // the LOG drawn again: the cards answered lately first (settled, in their order), then the waiting ones
    if (redrawn || !this.cards.size) {
      const now = Date.now();
      for (const [id, h] of [...this.settled]) {
        if (now - h.at > SETTLED_MS) this.settled.delete(id);
        else if (!this.cards.has(id) && !live.has(id)) this.make(h.x, h.how);
      }
    }
    let fresh = 0;
    for (const [id, x] of live) {
      if (this.cards.has(id)) continue;
      this.make(x);
      fresh++;
    }
    if (fresh && !quiet && this.sfx && this.sfx.crossCard) this.sfx.crossCard();
    this.syncLoot({ quiet });
    this.syncWeek({ quiet });
    this.syncRates();
    // the candidates: read when the chat is drawn (first, or its LOG drawn again)
    if (!this.candsAt || redrawn || [...this.cands.values()].some((c) => !c.root.isConnected)) {
      this.candsAt = Date.now();
      this.syncCands({ quiet });
    }
  }

  // ── skill candidates found in its sessions' turns ──
  // a candidate found or changed somewhere (main.js onNote: skill.candidate, skill.candidate.state): the list is read
  // again a moment later
  skillEvent() {
    if (!this.onScreen()) return;
    clearTimeout(this.candTimer);
    this.candTimer = setTimeout(() => this.syncCands(), 250);
  }

  async syncCands({ quiet = false } = {}) {
    let items;
    try {
      items = (await api('GET', '/api/skills/gm')).items || [];
    } catch {
      return;
    }
    if (!this.onScreen() || !this.ready()) return;
    const live = new Map(items.filter((x) => x && x.candidate && x.session).map((x) => [x.candidate.id, x]));
    let redrawn = false;
    for (const [id, c] of [...this.cands]) {
      if (!c.root.isConnected) {
        if (!live.has(id) && (c.state === 'wait' || c.state === 'sending')) this.candSettled.set(id, { x: c.x, how: c.sentHere || 'gone', made: c.made, at: Date.now() });
        this.cands.delete(id);
        redrawn = true;
        continue;
      }
      // answered elsewhere (GUILD → SKILLS, the candidate's card in its session's LOG): "settled"
      if (!live.has(id) && c.state === 'wait') this.settleCand(c, 'gone');
    }
    if (redrawn || !this.cands.size) {
      const now = Date.now();
      for (const [id, h] of [...this.candSettled]) {
        if (now - h.at > SETTLED_MS) this.candSettled.delete(id);
        else if (!this.cands.has(id) && !live.has(id)) this.makeCand(h.x, h);
      }
    }
    let fresh = 0;
    for (const [id, x] of live) {
      if (this.cands.has(id)) continue;
      this.makeCand(x);
      fresh++;
    }
    if (fresh && !quiet && this.sfx && this.sfx.crossCard) this.sfx.crossCard();
    this.layout();
    if (fresh) this.transcript.scroll();
    this.paintAll(); // (the LOOT "open all" bar stays the last one)
    if (this.onCands) this.onCands(); // (its TODO lists them: web/js/gm-todo.js)
  }

  // one candidate: its session (pressing it goes there), its name, why it was found, its steps; "make it a skill"
  // (a skill session starts, as GUILD → SKILLS), "not needed", "later". settled: { how, made } of one answered before
  // the LOG was drawn again
  makeCand({ candidate: k, session: s }, settled = null) {
    const root = el('div', 'gmc gmc-cand');
    root.dataset.state = 'wait';
    root.style.setProperty('--hue', s.hue);
    root.setAttribute('role', 'group');
    const c = { id: k.id, sid: s.id, x: { candidate: k, session: s }, root, state: 'wait', sentHere: null, made: null };
    const head = el('div', 'gmc-head');
    const kind = el('b', 'gmc-kind');
    kind.innerHTML = `<i class="gmc-ic">${ic('card')}</i>`;
    kind.append(` ${t('gmaster.card.cand')}`);
    head.appendChild(kind);
    c.stateEl = el('span', 'gmc-state', t('gmaster.card.wait'));
    head.appendChild(c.stateEl);
    root.appendChild(head);
    root.setAttribute('aria-label', `${t('gmaster.card.cand')} · #${s.seq} ${s.title}`);
    const ses = el('button', 'gmc-ses');
    ses.type = 'button';
    ses.title = t('gmaster.card.openTitle');
    ses.append(el('span', 'stab-sigil', s.sigil || '◆'), el('b', 'gmc-title', `#${s.seq} ${s.title}`));
    ses.addEventListener('click', () => this.open(s.id));
    root.appendChild(ses);
    c.body = el('div', 'gmc-body');
    const title = el('p', 'gmc-cand-title');
    title.append(el('b', '', k.title || k.name || ''), ' ', el('code', 'gmc-cand-name', k.name || ''));
    c.body.appendChild(title);
    if (k.improves) c.body.appendChild(el('p', 'gmc-line', t('gmaster.cand.improves', { name: k.improves })));
    if (k.why) c.body.appendChild(el('p', 'gmc-line', k.why));
    const steps = Array.isArray(k.steps) ? k.steps.filter(Boolean) : [];
    if (steps.length) {
      const ol = el('ol', 'gmc-cand-steps');
      for (const st of steps.slice(0, 4)) ol.appendChild(el('li', '', st));
      if (steps.length > 4) ol.appendChild(el('li', 'gmc-only', t('gmaster.cand.more', { n: steps.length - 4 })));
      c.body.appendChild(ol);
    }
    root.appendChild(c.body);
    c.acts = el('div', 'gmc-acts');
    const btn = (cls, label, action) => {
      const b = el('button', `gmc-btn ${cls}`);
      b.type = 'button';
      b.appendChild(el('span', '', label));
      b.addEventListener('click', () => this.candAct(c, action));
      c.acts.appendChild(b);
    };
    btn('allow', t('gmaster.cand.make'), 'make');
    btn('deny', t('gmaster.cand.decline'), 'decline');
    btn('', t('gmaster.cand.later'), 'later');
    root.appendChild(c.acts);
    this.addFold(c, 'cand', 'cand', msOf(k.firstAt));
    this.cands.set(c.id, c);
    this.transcript.root.appendChild(root);
    if (settled) {
      c.made = settled.made || null;
      this.settleCand(c, settled.how, { again: true });
    }
    return c;
  }

  // the answer, as GUILD → SKILLS sends it (POST /api/skills/candidates/act): make → a skill session starts
  async candAct(c, action) {
    if (c.state !== 'wait') return;
    c.state = 'sending';
    c.root.dataset.state = 'sending';
    c.stateEl.textContent = t('gmaster.card.sending');
    c.sentHere = action === 'make' ? 'making' : action === 'decline' ? 'declined' : 'later';
    try {
      const r = await api('POST', '/api/skills/candidates/act', { session: c.sid, id: c.id, action });
      if (action === 'make') c.made = (r && r.session) || null;
      if (this.sfx && this.sfx.tick) this.sfx.tick();
      this.settleCand(c, c.sentHere);
    } catch (err) {
      c.sentHere = null;
      // (made or being made elsewhere meanwhile: "settled")
      if (err.status === 409 || err.status === 404) return this.settleCand(c, 'gone');
      c.state = 'wait';
      c.root.dataset.state = 'wait';
      c.stateEl.textContent = t('gmaster.card.wait');
      this.toast(t('gmaster.cand.failed', { error: err.message }));
    }
  }

  // answered here (what was chosen; "make": a button to its skill session) or elsewhere ("settled")
  settleCand(c, how, { again = false } = {}) {
    const shown = how === 'gone' && c.sentHere ? c.sentHere : how;
    if (!again) {
      this.candSettled.set(c.id, { x: c.x, how: shown, made: c.made, at: Date.now() });
      while (this.candSettled.size > SETTLED_MAX) this.candSettled.delete(this.candSettled.keys().next().value);
    }
    c.state = shown;
    c.root.dataset.state = shown === 'gone' ? 'gone' : 'done';
    c.stateEl.textContent = t(`gmaster.card.done.${shown}`);
    c.acts.textContent = '';
    if (this.onCands) this.onCands(); // (answered: it leaves the TODO)
    if (shown === 'making' && c.made) {
      const b = el('button', 'gmc-btn open');
      b.type = 'button';
      b.appendChild(el('span', '', t('main.xb.open')));
      b.title = t('gmaster.cand.openSmith');
      b.addEventListener('click', () => this.open(c.made));
      c.acts.appendChild(b);
    }
    this.fold(c);
  }

  // ── the weekly review of how it tells you (docs/internal/gm-always-on.md 6; server/gm/host.js reviewTick) ──
  // Its session's gm.review.card: the kinds that woke it in the last two weeks and that you rarely answered within 30
  // minutes, each with a tick. "Keep the ticked kinds for later" or "Leave it as it is" (PATCH /api/gm { review });
  // nothing changes without an answer. Answered elsewhere (another device), or replaced by a newer card: "settled"
  syncWeek({ quiet = false } = {}) {
    const g = this.hub.all().find((s) => s.kind === 'gm');
    const rv = g && g.gm && g.gm.review;
    const card = rv && rv.card;
    // (the LOG was drawn again: a waiting card is made again below)
    if (this.week && !this.week.root.isConnected) this.week = null;
    const w = this.week;
    if (w && (w.state === 'wait' || w.state === 'sending') && (!card || card.id !== w.id)) this.settleWeek(w, rv && rv.answered && rv.answered.id === w.id ? rv.answered : null);
    if (card && (!this.week || this.week.id !== card.id)) {
      this.week = this.makeWeek(card, rv);
      if (!quiet && this.sfx && this.sfx.crossCard) this.sfx.crossCard();
      this.transcript.scroll();
    }
  }

  makeWeek(card, rv) {
    const root = el('div', 'gmc gmc-week');
    root.dataset.state = 'wait';
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', t('gmaster.week.card'));
    const c = { id: card.id, root, state: 'wait', x: { card } };
    const head = el('div', 'gmc-head');
    const kind = el('b', 'gmc-kind');
    kind.innerHTML = `<i class="gmc-ic">${ic('gm')}</i>`;
    kind.append(` ${t('gmaster.week.card')}`);
    head.appendChild(kind);
    c.stateEl = el('span', 'gmc-state', t('gmaster.card.wait'));
    head.appendChild(c.stateEl);
    root.appendChild(head);
    c.body = el('div', 'gmc-body');
    c.body.appendChild(el('p', 'gmc-line', t('gmaster.week.cardLead', { days: (rv && rv.rule && rv.rule.days) || 14 })));
    c.body.appendChild(weekRows(card));
    c.body.appendChild(el('p', 'gmc-hint', t('gmaster.week.cardNote')));
    root.appendChild(c.body);
    c.acts = el('div', 'gmc-acts');
    const btn = (cls, label, keep) => {
      const b = el('button', `gmc-btn ${cls}`);
      b.type = 'button';
      b.appendChild(el('span', '', label));
      b.addEventListener('click', () => this.weekAct(c, keep));
      c.acts.appendChild(b);
    };
    btn('allow', t('gmaster.week.apply'), false);
    btn('', t('gmaster.week.keep'), true);
    root.appendChild(c.acts);
    this.addFold(c, 'week', 'week', card.at);
    this.transcript.root.appendChild(root);
    return c;
  }

  async weekAct(c, keep) {
    if (c.state !== 'wait') return;
    const kinds = keep ? [] : [...c.body.querySelectorAll('input[type="checkbox"]:checked')].map((b) => b.value);
    if (!keep && !kinds.length) return this.toast(t('gmaster.week.pickOne'));
    c.state = 'sending';
    c.root.dataset.state = 'sending';
    c.stateEl.textContent = t('gmaster.card.sending');
    try {
      await api('PATCH', '/api/gm', { review: keep ? { id: c.id, keep: true } : { id: c.id, kinds } });
      if (this.sfx && this.sfx.tick) this.sfx.tick();
      this.settleWeek(c, { how: keep ? 'kept' : 'applied', kinds });
    } catch (err) {
      // (answered elsewhere meanwhile, or a newer card took its place: "settled")
      if (err.status === 409) return this.settleWeek(c, null);
      c.state = 'wait';
      c.root.dataset.state = 'wait';
      c.stateEl.textContent = t('gmaster.card.wait');
      this.toast(t('gmaster.week.failed', { error: err.message }));
    }
  }

  // answered (here or elsewhere: answered is the server's record) or settled (gone); the card folds to its line
  settleWeek(c, answered) {
    const how = answered ? answered.how : 'gone';
    c.state = how === 'applied' ? 'applied' : how === 'kept' ? 'kept' : 'gone';
    c.root.dataset.state = c.state === 'gone' ? 'gone' : 'done';
    c.stateEl.textContent = how === 'applied' ? t('gmaster.week.done.applied', { kinds: (answered.kinds || []).map(kindName).join(' · ') }) : how === 'kept' ? t('gmaster.week.done.kept') : t('gmaster.week.done.gone');
    c.acts.textContent = '';
    this.fold(c);
  }

  // ── "Useful" / "Noisy" under its turns woken by notices (docs/internal/gm-always-on.md 6) ──
  // Its session's gm.review.rates (server/gm/notify.js rates): { turn id: useful | noisy | '' } of its newest woken turns
  // that told you something. Such a turn in the LOG (a .msg.ai with data-turn: web/js/transcript.js finish) gets the
  // buttons at its bottom right; the others (its answers to you, an older turn) get none. A press is sent as PATCH
  // /api/gm { rate: { turn, v } } and kept in its outbox; the weekly review reads it
  rates() {
    const g = this.hub.all().find((s) => s.kind === 'gm');
    const r = g && g.gm && g.gm.review && g.gm.review.rates;
    return r && typeof r === 'object' ? r : null;
  }

  syncRates() {
    const rates = this.rates();
    if (!rates || !this.transcript || !this.transcript.root) return;
    for (const m of this.transcript.root.querySelectorAll('.msg.ai[data-turn]')) this.rateOne(m, rates);
  }

  rateOne(root, rates = this.rates()) {
    if (!root || !rates || !this.onScreen()) return;
    const id = root.dataset.turn;
    if (!id || !Object.prototype.hasOwnProperty.call(rates, id)) return;
    let bar = root.querySelector(':scope > .gmaster-rate');
    if (!bar) {
      bar = rateBar(rates[id], (v) => this.rate(id, v));
      root.appendChild(bar);
      return;
    }
    // (the server's state, unless a press of this page is on its way)
    if (bar.dataset.busy !== '1') paintRate(bar, rates[id]);
  }

  async rate(turnId, v) {
    try {
      await api('PATCH', '/api/gm', { rate: { turn: turnId, v } });
      if (this.sfx && this.sfx.tick) this.sfx.tick();
    } catch (err) {
      this.toast(t('gmaster.rate.failed', { error: err.message }));
      throw err;
    }
  }

  // ── LOOT: a turn of one of its sessions ended while nobody watched it, its loot not collected yet ──
  // meta.lootDue (server/sessions.js, server/progress.js lootPreview): what opening it pays now. Opening is the same
  // way as going to that session (PATCH seen: the server pays it once, whichever page asks first), from here
  lootLive() {
    const out = new Map();
    for (const s of this.hub.all()) {
      const l = s.lootDue;
      if (this.isKid(s) && l && l.turnId && l.amount > 0) out.set(l.turnId, { s, loot: l });
    }
    return out;
  }

  syncLoot({ quiet = false } = {}) {
    const live = this.lootLive();
    let redrawn = false;
    for (const [id, c] of [...this.loots]) {
      if (!c.root.isConnected) {
        // the LOG was drawn again: made again below (one opened or collected meanwhile: as settled)
        if (!live.has(id) && (c.state === 'wait' || c.state === 'sending')) this.lootSettled.set(id, { x: c.x, how: c.sentHere || 'gone', amount: c.paid || 0, at: Date.now() });
        this.loots.delete(id);
        redrawn = true;
        continue;
      }
      const x = live.get(id);
      if (!x) {
        if (c.state === 'wait') this.settleLoot(c, 'gone');
      } else if (c.state === 'wait') this.paintLoot(c, x);
    }
    if (redrawn || !this.loots.size) {
      const now = Date.now();
      for (const [id, h] of [...this.lootSettled]) {
        if (now - h.at > SETTLED_MS) this.lootSettled.delete(id);
        else if (!this.loots.has(id) && !live.has(id)) this.makeLoot(h.x, h);
      }
    }
    let fresh = 0;
    for (const [id, x] of live) {
      if (this.loots.has(id)) continue;
      this.makeLoot(x);
      fresh++;
    }
    if (fresh && !quiet && this.sfx && this.sfx.crossCard) this.sfx.crossCard();
    this.paintAll();
    // (after the cards of every kind: sync() calls this one last)
    this.layout();
    if (fresh) this.transcript.scroll();
  }

  // one LOOT card: the session (pressing it goes there), how its turn ended, the Cr it pays, what that is made of,
  // and "open". settled: { how, amount } of one opened or collected before the LOG was drawn again
  makeLoot({ s, loot }, settled = null) {
    const root = el('div', 'gmc gmc-loot');
    root.dataset.state = 'wait';
    root.style.setProperty('--hue', s.hue);
    root.setAttribute('role', 'group');
    const c = { id: loot.turnId, sid: s.id, x: { s, loot }, root, state: 'wait', paid: 0, sentHere: null };
    const head = el('div', 'gmc-head');
    const kind = el('b', 'gmc-kind');
    kind.innerHTML = `<i class="gmc-ic">${ic('chest')}</i>`;
    kind.append(' LOOT');
    head.appendChild(kind);
    c.stateEl = el('span', 'gmc-state', t('gmaster.loot.wait'));
    head.appendChild(c.stateEl);
    root.appendChild(head);
    root.setAttribute('aria-label', `LOOT · #${s.seq} ${s.title}`);
    const ses = el('button', 'gmc-ses');
    ses.type = 'button';
    ses.title = t('gmaster.card.openTitle');
    const end = s.lastTurn && s.lastTurn.endedAt ? new Date(s.lastTurn.endedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    ses.append(el('span', 'stab-sigil', s.sigil || '◆'), el('b', 'gmc-title', `#${s.seq} ${s.title}`), el('small', 'gmc-model', t('gmaster.loot.ended', { time: end })));
    ses.addEventListener('click', () => this.open(s.id));
    root.appendChild(ses);
    c.body = el('div', 'gmc-body');
    c.amountEl = el('p', 'gmc-loot-amount');
    c.howEl = el('p', 'gmc-loot-how');
    c.body.append(c.amountEl, c.howEl);
    root.appendChild(c.body);
    c.acts = el('div', 'gmc-acts');
    const open = el('button', 'gmc-btn allow gmc-loot-open');
    open.type = 'button';
    open.appendChild(el('span', '', t('gmaster.loot.open')));
    open.addEventListener('click', () => this.openLoot(c));
    c.acts.appendChild(open);
    root.appendChild(c.acts);
    this.addFold(c, 'loot', 'loot', msOf(s.lastTurn && s.lastTurn.endedAt));
    this.paintLoot(c, { s, loot });
    this.loots.set(c.id, c);
    this.transcript.root.appendChild(root);
    if (settled) {
      c.paid = settled.amount || 0;
      this.settleLoot(c, settled.how, { again: true });
    }
    return c;
  }

  paintLoot(c, { s, loot }) {
    c.x = { s, loot };
    c.amountEl.textContent = t('gmaster.loot.amount', { amount: fmtBig(loot.amount) });
    const stage = loot.stage > 0 ? ` · ${t('gmaster.loot.stage', { stage: loot.stage, pct: Math.round((loot.bonus || 0) * 100) })}` : '';
    c.howEl.textContent = `${t('gmaster.loot.how', { base: fmtBig(loot.base != null ? loot.base : loot.amount) })}${stage}`;
  }

  // "open": the same request as going to that session (PATCH seen); the server pays once, whichever page asks
  // first. Nothing paid (opened elsewhere meanwhile): "collected elsewhere"
  async openLoot(c, { fx = true } = {}) {
    if (c.state !== 'wait') return 0;
    c.state = 'sending';
    c.root.dataset.state = 'sending';
    c.stateEl.textContent = t('gmaster.loot.sending');
    let m = null;
    try {
      m = await api('PATCH', `/api/sessions/${c.sid}`, { seen: true });
    } catch (err) {
      c.state = 'wait';
      c.root.dataset.state = 'wait';
      c.stateEl.textContent = t('gmaster.loot.wait');
      this.toast(t('gmaster.loot.failed', { error: err.message }));
      return 0;
    }
    const loot = m && m.loot;
    if (m) delete m.loot;
    const paid = loot && loot.amount > 0 ? loot.amount : 0;
    // (known before the session's update reaches the hub: the sync it starts keeps "opened")
    c.sentHere = paid ? 'opened' : null;
    c.paid = paid;
    if (m) this.hub.upsert(m);
    this.settleLoot(c, paid ? 'opened' : 'gone');
    if (paid && fx && this.lootFx) this.lootFx([{ meta: c.x.s, loot }], c.root.getBoundingClientRect());
    return paid ? { meta: c.x.s, loot } : null;
  }

  // "open all": each waiting LOOT in turn, then one celebration with the total
  async openAll() {
    const waiting = [...this.loots.values()].filter((c) => c.state === 'wait');
    if (!waiting.length) return;
    if (this.allBar) this.allBar.btn.disabled = true;
    const from = this.allBar ? this.allBar.root.getBoundingClientRect() : null;
    const got = [];
    for (const c of waiting) {
      const r = await this.openLoot(c, { fx: false });
      if (r) got.push(r);
    }
    if (got.length && this.lootFx) this.lootFx(got, from);
    this.paintAll();
  }

  // the "open all" bar: under the LOG's last card, while two or more LOOT cards wait (the total they pay)
  paintAll() {
    const waiting = [...this.loots.values()].filter((c) => c.state === 'wait');
    if (waiting.length < 2) {
      if (this.allBar) this.allBar.root.remove();
      this.allBar = null;
      return;
    }
    if (!this.allBar || !this.allBar.root.isConnected) {
      const root = el('div', 'gmc gmc-loot gmc-loot-all');
      const btn = el('button', 'gmc-btn allow gmc-loot-allbtn');
      btn.type = 'button';
      btn.addEventListener('click', () => this.openAll());
      root.appendChild(btn);
      this.allBar = { root, btn };
    }
    const total = waiting.reduce((k, c) => k + (c.x.loot.amount || 0), 0);
    this.allBar.btn.disabled = false;
    this.allBar.btn.textContent = '';
    this.allBar.btn.appendChild(el('span', '', t('gmaster.loot.openAll', { amount: fmtBig(total), n: waiting.length })));
    this.transcript.root.appendChild(this.allBar.root); // (always the last one)
  }

  // opened here (+Cr) or collected elsewhere (its session opened, another device): the card stays as a line
  settleLoot(c, how, { again = false } = {}) {
    const shown = how === 'gone' && c.sentHere ? c.sentHere : how;
    if (!again) {
      this.lootSettled.set(c.id, { x: c.x, how: shown, amount: c.paid || 0, at: Date.now() });
      while (this.lootSettled.size > SETTLED_MAX) this.lootSettled.delete(this.lootSettled.keys().next().value);
    }
    c.state = shown;
    c.root.dataset.state = shown === 'gone' ? 'gone' : 'done';
    c.stateEl.textContent = shown === 'opened' ? t('gmaster.loot.done.opened', { amount: fmtBig(c.paid || 0) }) : t('gmaster.loot.done.gone');
    c.acts.textContent = '';
    if (!again) this.paintAll();
    this.fold(c);
  }

  // ── one line per card ──
  // the line on top of each card (hidden while it is full): type 'item' (a waiting item), 'loot' or 'cand'; group: the
  // kind that is packed together; at: when it came (the oldest of a group stays full)
  addFold(c, type, group, at) {
    c.type = type;
    c.group = group;
    c.at = at || Date.now();
    c.n = ++this.made;
    c.foldKey = '';
    const f = el('button', 'gmc-fold');
    f.type = 'button';
    f.append(el('span', 'gmc-fold-txt'), el('span', 'gmc-fold-go'));
    f.addEventListener('click', () => this.foldClick(c));
    c.foldEl = f;
    c.root.prepend(f);
  }

  // show one card from elsewhere (the TODO tab, web/js/gm-todo.js): a waiting line made full (and kept full), a folded
  // one opened; scrolled to and marked for a moment. type: 'item' | 'loot' | 'cand'. → false when it is not in the chat
  reveal(type, id) {
    const c = type === 'loot' ? this.loots.get(id) : type === 'cand' ? this.cands.get(id) : this.cards.get(id);
    if (!c || !c.root.isConnected) return false;
    const cls = c.root.classList;
    if (cls.contains('compact')) {
      c.pinned = true;
      this.grow(c);
    } else if (cls.contains('folded') && !cls.contains('open')) {
      cls.add('open');
      this.paintFold(c);
    }
    c.root.scrollIntoView({ block: 'center', behavior: 'smooth' });
    cls.remove('flash');
    void c.root.offsetWidth; // (the mark starts again)
    cls.add('flash');
    return true;
  }

  // a line pressed: a waiting one becomes a full card (and stays full); an answered one opens or folds
  foldClick(c) {
    const cls = c.root.classList;
    if (cls.contains('compact')) {
      c.pinned = true;
      this.grow(c);
      c.root.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (!cls.contains('folded')) return;
    cls.toggle('open');
    this.paintFold(c);
  }

  // answered or settled: one line (closed)
  fold(c) {
    if (!c.foldEl) return;
    clearTimeout(c.wakeTimer);
    c.root.classList.remove('compact', 'waking', 'arming', 'open');
    c.root.classList.add('folded');
    this.paintFold(c);
    this.layout();
  }

  // a waiting line becomes a full card: its buttons take no press for ARM_MS (a second tap on the line must not answer
  // it; a usual BOSS fills its bar again, as when it came)
  grow(c) {
    c.root.classList.remove('compact');
    c.armedAt = performance.now() + ARM_MS;
    c.root.classList.add('waking');
    if (c.kind === 'boss') c.root.classList.add('arming');
    clearTimeout(c.wakeTimer);
    c.wakeTimer = setTimeout(() => c.root.classList.remove('waking', 'arming'), ARM_MS);
  }

  // the cards waiting now, packed: per group, PACK_AT or more → the oldest full, the others one line. Kept full: one
  // pressed open, one being sent or answered (a hold running, the focus in it). Answered ones: their lines painted
  // again (a skill session made from a candidate gets its number once the hub knows it)
  layout() {
    const groups = new Map();
    for (const c of [...this.cards.values(), ...this.loots.values(), ...this.cands.values()]) {
      if (!c.foldEl || !c.root.isConnected) continue;
      if (c.root.classList.contains('folded')) {
        this.paintFold(c);
        continue;
      }
      if (c.state !== 'wait' && c.state !== 'sending') continue;
      if (!groups.has(c.group)) groups.set(c.group, []);
      groups.get(c.group).push(c);
    }
    let grew = false;
    for (const list of groups.values()) {
      list.sort((a, b) => a.at - b.at || a.n - b.n);
      const pack = list.length >= PACK_AT;
      list.forEach((c, i) => {
        const full = !pack || i === 0 || c.pinned || c.state === 'sending' || c.busy || this.inUse(c);
        const line = c.root.classList.contains('compact');
        if (full && line) {
          this.grow(c);
          grew = true;
        } else if (!full && !line) c.root.classList.add('compact');
        if (!full) this.paintFold(c);
      });
    }
    // (the LOG follows its bottom: a card that grew above it must not push the bottom out of sight)
    if (grew) this.transcript.scroll();
  }

  // the user is on this card now: a hold running, or the focus in it (a choice, the words of "ask for changes")
  inUse(c) {
    const a = document.activeElement;
    return !!c.root.querySelector('.holding') || (!!a && a !== c.foldEl && c.root.contains(a));
  }

  // the line: waiting → "Waiting: who · what   Expand"; answered → "✓ result · who · what   ▸" (▾ when open)
  paintFold(c) {
    const f = c.foldEl;
    if (!f) return;
    const cls = c.root.classList;
    const done = cls.contains('folded');
    const open = done && cls.contains('open');
    const mark = !done ? '' : QUIET.has(c.state) ? '—' : NEGATIVE.has(c.state) ? '✕' : '✓';
    const state = !done ? t('gmaster.fold.wait') : c.state === 'installed' ? t('gmaster.card.done.installed') : c.stateEl.textContent;
    const rest = this.foldParts(c, done).filter(Boolean).join(' · ');
    const key = [done, open, mark, state, rest].join('\n');
    if (key === c.foldKey) return;
    c.foldKey = key;
    const txt = f.firstChild;
    txt.textContent = '';
    if (mark) txt.append(el('span', `gmc-fold-mark ${QUIET.has(c.state) ? 'gone' : NEGATIVE.has(c.state) ? 'no' : 'yes'}`, mark), ' ');
    txt.appendChild(el('b', 'gmc-fold-state', state));
    // ("Waiting: #45 …"; "✓ Allowed · #45 …")
    if (rest) txt.append(done ? ` · ${rest}` : ` ${rest}`);
    f.lastChild.textContent = !done ? t('gmaster.fold.expand') : open ? '▾' : '▸';
    f.title = !done ? t('gmaster.fold.expandTitle') : t(open ? 'gmaster.fold.closeTitle' : 'gmaster.fold.openTitle');
    f.setAttribute('aria-expanded', String(open));
  }

  // who and what, for the line
  foldParts(c, done) {
    if (c.type === 'week') return [t('gmaster.week.card')];
    if (c.type === 'loot') return [sesLine(c.x.s), done ? '' : t('gmaster.loot.amount', { amount: fmtBig(c.x.loot.amount || 0) })];
    if (c.type === 'cand') {
      const k = c.x.candidate;
      const made = done && c.state === 'making' && c.made ? this.hub.get(c.made) : null;
      // (a skill session is named after its skill: the name once)
      if (made) return [sesLine(made), String(made.title || '').includes(k.name || '') ? '' : k.name];
      return [sesLine(c.x.session), k.name || k.title || ''];
    }
    const { p, s } = c.x;
    if (c.kind === 'review') {
      // installed: the skill session is gone
      if (done && c.state === 'installed') return [t('gmaster.fold.installed', { name: c.installedName || p.target || '' })];
      return [sesLine(s), p.target && !String(s.title || '').includes(p.target) ? p.target : ''];
    }
    if (c.kind === 'ask') return [sesLine(s), p.target || ''];
    if (c.kind === 'gate') return [sesLine(s), this.kindLabel(p, c.kind).replace(/^[^\p{L}\p{N}]+/u, '')];
    return [sesLine(s), `${this.toolShown(p.call || p.tool)} ${p.targetLong || p.target || ''}`.trim()];
  }

  // ── one card ── (settledAs: a card answered before the LOG was drawn again: made settled, nothing to load)
  make({ p, s }, settledAs = null) {
    const kind = kindOf(p);
    const root = el('div', `gmc gmc-${kind}`);
    root.dataset.state = 'wait';
    root.style.setProperty('--hue', s.hue);
    root.setAttribute('role', 'group');
    const c = { id: p.id, sid: s.id, kind, x: { p, s }, root, state: 'wait', armedAt: performance.now() + ARM_MS, downAt: 0 };
    root.addEventListener('pointerdown', () => (c.downAt = performance.now()));
    const head = el('div', 'gmc-head');
    head.appendChild(el('b', 'gmc-kind', this.kindLabel(p, kind)));
    if (kind !== 'ask' && kind !== 'gate') head.appendChild(el('span', `gmc-risk${p.risk === 'high' ? ' high' : ''}`, `RISK ${String(p.risk || 'medium').toUpperCase()}`));
    c.stateEl = el('span', 'gmc-state', t('gmaster.card.wait'));
    head.appendChild(c.stateEl);
    root.appendChild(head);
    root.setAttribute('aria-label', `${this.kindLabel(p, kind)} · #${s.seq} ${s.title}`);
    if (p.deferred) {
      // GameMaster's own deferred approval: what it is and until when it waits (no session to go to: it is this one)
      root.classList.add('gmc-deferred');
      const until = el('p', 'gmc-deferred-line');
      until.append(el('b', '', t('gmaster.card.deferred')), ` ${t('gmaster.card.deferredUntil', { time: clockOf(p.expiresAt) })}`);
      root.appendChild(until);
    } else {
      // the session: pressing it goes there
      const ses = el('button', 'gmc-ses');
      ses.type = 'button';
      ses.title = t('gmaster.card.openTitle');
      ses.append(el('span', 'stab-sigil', s.sigil || '◆'), el('b', 'gmc-title', `#${s.seq} ${s.title}`), el('small', 'gmc-model', `🤖 ${s.modelLabel || '?'}`));
      ses.addEventListener('click', () => this.open(s.id));
      root.appendChild(ses);
    }
    c.body = el('div', 'gmc-body');
    root.appendChild(c.body);
    this.fillShort(c, p);
    c.explainEl = el('p', 'gmc-explain');
    c.explainEl.hidden = true;
    root.appendChild(c.explainEl);
    c.noteEl = el('div', 'gmc-note');
    c.noteEl.hidden = true;
    root.appendChild(c.noteEl);
    c.acts = el('div', 'gmc-acts');
    root.appendChild(c.acts);
    this.buttons(c, { p, s });
    this.paintLive(c, { p, s });
    // (a high-risk BOSS is packed with the usual ones)
    this.addFold(c, 'item', kind === 'high' ? 'boss' : kind, msOf(p.at));
    this.cards.set(p.id, c);
    this.transcript.root.appendChild(root);
    if (settledAs) {
      for (const n of c.body.querySelectorAll('.gmc-loading')) n.remove();
      this.settle(c, settledAs, { again: true });
      return;
    }
    if (kind === 'boss') {
      root.classList.add('arming');
      setTimeout(() => root.classList.remove('arming'), ARM_MS);
    }
    this.transcript.scroll();
    if (kind === 'review') this.loadReview(c, s);
    else if (kind !== 'gate') this.loadFull(c, s, p);
  }

  kindLabel(p, kind) {
    if (kind === 'warn') return `☣ ${t('main.xb.warn')} · ${this.toolShown(p.call || p.tool)}`;
    if (kind === 'ask') return `? ${t('gmaster.card.ask')}`;
    if (kind === 'review') return t('gmaster.card.review');
    if (kind === 'gate') return p.kind === 'party' ? t('gmaster.card.party') : p.kind === 'rules' ? t('gmaster.card.rules') : t('gmaster.card.skill');
    const boss = this.bossOf({ tool: p.call || p.tool, equip: p.equip });
    return `☠ ${boss.name} · ${this.toolShown(p.call || p.tool)}`;
  }

  // what meta.pendings says (until the item comes in full)
  fillShort(c, p) {
    const b = c.body;
    b.textContent = '';
    if (c.kind === 'review') {
      b.appendChild(el('p', 'gmc-line', t('skills.smith.waiting', { name: p.target || '' })));
      b.appendChild(el('p', 'gmc-loading', t('gmaster.card.loading')));
      return;
    }
    if (c.kind === 'gate') {
      if (p.kind === 'party') {
        const n = parseInt(p.target, 10);
        b.appendChild(el('p', 'gmc-line', n > 0 ? t('party.act.gate', { n }) : t('party.act.gate0')));
      } else if (p.kind === 'skill') b.appendChild(el('p', 'gmc-line', t('skills.smith.waiting', { name: p.target || '' })));
      else b.appendChild(el('p', 'gmc-line', t('main.xb.rules', { n: p.count || parseInt(p.target, 10) || 0 })));
      b.appendChild(el('p', 'gmc-only', p.kind === 'skill' ? t('skills.smith.xbOnly') : t(`main.xb.only.${p.kind === 'party' ? 'party' : 'rules'}`)));
      return;
    }
    const target = p.targetLong || p.target || '';
    if (target) b.appendChild(el('pre', 'gmc-target', target));
    if (c.kind === 'warn') b.appendChild(el('p', 'gmc-rule', p.builtin ? t(`rules.builtin.${String(p.builtin).replace('builtin:', '')}`) : p.rule || ''));
    b.appendChild(el('p', 'gmc-loading', t('gmaster.card.loading')));
  }

  // the item in full: the request its own screen got
  async loadFull(c, s, p) {
    let d;
    try {
      d = await api('GET', `/api/sessions/${s.id}/pending/${encodeURIComponent(p.id)}`);
    } catch (err) {
      // (404: it was answered meanwhile; the sessions' next update settles the card)
      const l = c.body.querySelector('.gmc-loading');
      if (l && err.status === 404) l.remove();
      else if (l) l.textContent = t('gmaster.card.loadFailed', { error: err.message });
      return;
    }
    if (c.state !== 'wait' || !c.root.isConnected) return;
    const ev = d && d.request;
    if (!ev) {
      const l = c.body.querySelector('.gmc-loading');
      if (l) l.remove();
      return;
    }
    c.body.textContent = '';
    if (ev.type === 'question.request') {
      // the same card as in its own LOG; the answer goes to that session
      const card = questionCard(ev, {
        onSend: async (body) => {
          // The pending item can disappear before the POST returns, including on expiry.
          const result = await api('POST', `/api/sessions/${s.id}/question`, { ...body, from: 'gm' });
          if (result?.ok && (result.how === 'answered' || result.how === 'skipped')) {
            c.sentHere = result.how;
            this.settle(c, result.how);
          }
        },
      });
      c.body.appendChild(card);
      return;
    }
    if (c.kind === 'warn') this.fillWarning(c.body, ev, ev.prohibited || {});
    else this.fillBoss(c.body, ev);
    this.transcript.scroll();
  }

  // ── a skill session's "install it?" (server/skills/smith.js): answered here as on its own screen ──
  // GET /api/skills/review: the draft's name and description, its files, the checks, the tests, where it can go
  async loadReview(c, s) {
    let d;
    try {
      d = await api('GET', `/api/skills/review?session=${encodeURIComponent(s.id)}`);
    } catch (err) {
      const l = c.body.querySelector('.gmc-loading');
      if (l && err.status === 404) l.remove();
      else if (l) l.textContent = t('gmaster.card.loadFailed', { error: err.message });
      return;
    }
    if (c.state !== 'wait' || !c.root.isConnected) return;
    c.review = d;
    c.ui = { place: d.place === 'home' ? 'home' : 'repo', replace: d.mode === 'fix', confirm: false, form: null, askText: '', error: '', testing: false };
    this.fillReview(c);
    this.transcript.scroll();
  }

  // the card's body and its answers: install (where; "replace" when a skill of that name is there; "read the
  // prohibitions" when that place matches some), ask for changes, cancel (the candidate back or not needed), run the
  // tests, open the session (everything in full)
  fillReview(c) {
    const d = c.review;
    const ui = c.ui;
    const b = c.body;
    b.textContent = '';
    const top = el('p', 'gmc-cand-title');
    top.append(el('b', '', d.mode === 'fix' ? t('skills.smith.title.fix') : t('skills.smith.title.make')), ' ', el('code', 'gmc-cand-name', d.name));
    b.appendChild(top);
    if (d.skill && d.skill.description) b.appendChild(el('p', 'gmc-line', d.skill.description));
    if (d.candidate) b.appendChild(el('small', 'gmc-meta', t('skills.smith.from', { title: d.candidate.title || d.candidate.name })));
    // the files it made
    b.appendChild(el('h5', 'gmc-h', t('gmaster.review.files', { n: (d.files || []).length })));
    const files = el('div', 'gmc-paths');
    for (const f of d.files || []) files.appendChild(el('code', '', f.lines ? `${f.path} · ${t('skills.smith.lines', { n: f.lines })}` : `${f.path} · ${f.size} B`));
    b.appendChild(files);
    // problems: install waits until they are gone (ask for changes)
    const problems = d.problems || [];
    if (problems.length) {
      b.appendChild(el('p', 'gmc-why warn', t('skills.smith.blocked')));
      for (const p of problems.slice(0, 4)) b.appendChild(el('p', 'gmc-line', `⚠ ${t(p.key, p.vars || {})}`));
    }
    // the tests and their last results
    const tests = d.tests || [];
    const results = (d.testRun && d.testRun.results) || [];
    b.appendChild(el('h5', 'gmc-h', t('skills.smith.tests')));
    if (!tests.length) b.appendChild(el('p', 'gmc-only', t('gmaster.review.noTests')));
    else if (!results.length) b.appendChild(el('p', 'gmc-line', t('gmaster.review.testsNotRun', { n: tests.length })));
    else {
      const ok = results.filter((r) => r && r.ok).length;
      b.appendChild(el('p', `gmc-line${ok === tests.length ? '' : ' gmc-warnline'}`, t('gmaster.review.testsRun', { ok, n: tests.length })));
      for (const r of results.filter((x) => x && !x.ok).slice(0, 3)) b.appendChild(el('code', 'gmc-test-bad', `$ ${r.command}`));
    }
    // where it goes
    b.appendChild(el('h5', 'gmc-h', t('skills.smith.place')));
    const place = el('div', 'gmc-place');
    for (const k of ['repo', 'home']) {
      const p = d.places[k] || {};
      const row = el('label', `gmc-radio${ui.place === k ? ' on' : ''}`);
      const r = el('input');
      r.type = 'radio';
      r.name = `gmc-place-${c.id}`;
      r.checked = ui.place === k;
      r.addEventListener('change', () => {
        ui.place = k;
        ui.confirm = false;
        this.fillReview(c);
      });
      row.appendChild(r);
      const txt = el('span', 'gmc-radio-txt');
      txt.append(el('b', '', t(`skills.smith.place.${k}`)), ' ', el('code', '', p.rel || ''));
      if (p.exists) txt.appendChild(el('small', 'gmc-warnline', ` ⚠ ${t('skills.smith.exists')}`));
      row.appendChild(txt);
      place.appendChild(row);
    }
    const here = d.places[ui.place] || {};
    const check = (label, on, fn) => {
      const lab = el('label', 'gmc-check');
      const x = el('input');
      x.type = 'checkbox';
      x.checked = !!on;
      x.addEventListener('change', () => fn(x.checked));
      lab.append(x, el('span', '', label));
      place.appendChild(lab);
    };
    if (here.exists) check(t('skills.smith.replace'), ui.replace, (v) => ((ui.replace = v), this.fillReview(c)));
    if (ui.place === 'repo' && (here.prohibited || []).length) {
      place.appendChild(el('p', 'gmc-why warn', `☣ ${t('skills.smith.prohibited')}`));
      for (const h of here.prohibited) place.appendChild(el('p', 'gmc-line', `· ${h.text}`));
      check(t('skills.smith.prohibitedGo'), ui.confirm, (v) => ((ui.confirm = v), this.fillReview(c)));
    }
    b.appendChild(place);
    // the forms: what to change, and how to cancel
    if (ui.form === 'ask') {
      const ta = el('textarea', 'gmc-ask-text');
      ta.rows = 3;
      ta.placeholder = t('skills.smith.askPlaceholder');
      ta.value = ui.askText;
      ta.addEventListener('input', () => (ui.askText = ta.value));
      b.appendChild(ta);
      setTimeout(() => ta.focus({ preventScroll: true }), 30);
    }
    if (ui.form === 'cancel') b.appendChild(el('p', 'gmc-line', d.candidate ? t('skills.smith.cancelQ') : t('skills.smith.cancel.fixQ')));
    if (ui.error) b.appendChild(el('p', 'gmc-why warn', ui.error));
    // the answers (the session's own button "open" stays the last one)
    const open = c.acts.querySelector('.gmc-btn.open');
    for (const n of [...c.acts.children]) if (n !== open) n.remove();
    const btn = (cls, label, fn, disabled = false) => {
      const x = el('button', `gmc-btn ${cls}`);
      x.type = 'button';
      x.appendChild(el('span', '', label));
      x.disabled = !!disabled;
      x.addEventListener('click', fn);
      c.acts.insertBefore(x, open || null);
      return x;
    };
    if (ui.form === 'ask') {
      btn('allow', t('skills.smith.askSend'), () => this.reviewAct(c, { action: 'ask', text: ui.askText }), !ui.askText.trim());
      btn('', t('skills.smith.back'), () => ((ui.form = null), this.fillReview(c)));
      return;
    }
    if (ui.form === 'cancel') {
      if (d.candidate) {
        btn('', t('skills.smith.cancel.new'), () => this.reviewAct(c, { action: 'cancel', candidate: 'new' }));
        btn('deny', t('skills.smith.cancel.declined'), () => this.reviewAct(c, { action: 'cancel', candidate: 'declined' }));
      } else btn('deny', t('skills.smith.cancel.go'), () => this.reviewAct(c, { action: 'cancel', candidate: 'new' }));
      btn('', t('skills.smith.back'), () => ((ui.form = null), this.fillReview(c)));
      return;
    }
    const blocked = problems.length > 0 || (ui.place === 'repo' && (here.prohibited || []).length && !ui.confirm) || (here.exists && !ui.replace);
    btn('allow gmc-install', t('skills.smith.install'), () => this.reviewAct(c, { action: 'install', place: ui.place, replace: !!ui.replace, confirm: !!ui.confirm }), blocked);
    btn('', t('skills.smith.ask'), () => ((ui.form = 'ask'), (ui.error = ''), this.fillReview(c)));
    btn('deny', t('skills.smith.cancel'), () => ((ui.form = 'cancel'), (ui.error = ''), this.fillReview(c)));
    if (tests.length) btn('', ui.testing ? t('skills.smith.test.running') : t(results.length ? 'skills.smith.test.again' : 'skills.smith.test.run'), () => this.reviewAct(c, { action: 'test' }), ui.testing);
  }

  // an answer (POST /api/skills/review, as the session's own screen sends it). install: the skill goes in, the skill
  // session is deleted (the card says "installed"; NEW CARD plays here: main.js onNote); ask / cancel: the review
  // closes (the card says what was sent); test: the results come back on the card
  async reviewAct(c, body) {
    if (c.state !== 'wait' || c.busy) return;
    const d = c.review;
    c.busy = true;
    c.ui.error = '';
    const settles = body.action === 'install' ? 'installed' : body.action === 'ask' ? 'asked' : body.action === 'cancel' ? 'cancelled' : null;
    if (body.action === 'test') {
      c.ui.testing = true;
      this.fillReview(c);
    } else {
      c.state = 'sending';
      c.root.dataset.state = 'sending';
      c.stateEl.textContent = t('gmaster.card.sending');
    }
    // its LOOT still to open (its turn ended unwatched): opened first, as going to the session for its review did. An
    // installed skill session is deleted, a cancelled one is seen, and an asked one starts a new turn: its loot would go
    if (settles) {
      const lc = [...this.loots.values()].find((x) => x.sid === c.sid && x.state === 'wait');
      if (lc) await this.openLoot(lc);
    }
    // (known before the session's update reaches the hub: the sync it starts keeps what was sent)
    c.sentHere = settles;
    if (body.action === 'install') this.installing.set(c.sid, Date.now() + 15000);
    try {
      const r = await api('POST', '/api/skills/review', { session: c.sid, ...body });
      if (body.action === 'test') {
        d.testRun = r;
        c.ui.testing = false;
        c.busy = false;
        this.fillReview(c);
        return;
      }
      if (r && r.needConfirm) {
        // the place matches prohibitions: shown on the card, "read the prohibitions" to go on
        d.places.repo.prohibited = r.prohibited || d.places.repo.prohibited;
        c.sentHere = null;
        c.state = 'wait';
        c.root.dataset.state = 'wait';
        c.stateEl.textContent = t('gmaster.card.wait');
        c.ui.error = t('skills.smith.prohibited');
        c.busy = false;
        this.fillReview(c);
        return;
      }
      c.busy = false;
      if (body.action === 'install' && r && r.installed) c.installedName = r.installed.name || d.name;
      this.settle(c, settles);
      if (c.installedName) c.stateEl.textContent = t('gmaster.review.installed', { name: c.installedName });
    } catch (err) {
      c.busy = false;
      c.sentHere = null;
      this.installing.delete(c.sid);
      c.ui.testing = false;
      if (err.status === 404) return this.settle(c, 'gone');
      c.state = 'wait';
      c.root.dataset.state = 'wait';
      c.stateEl.textContent = t('gmaster.card.wait');
      c.ui.error = t('gmaster.review.failed', { error: err.message });
      this.fillReview(c);
    }
  }

  // a BOSS: who asks, the target with its note, the preview (a diff or the command), why ALWAYS is not offered
  fillBoss(b, ev) {
    const asks = [ev.worker && ev.worker.label ? t('party.enc.worker', { label: ev.worker.label }) : ''].filter(Boolean);
    if (asks.length) b.appendChild(el('p', 'gmc-line', asks.join(' · ')));
    const target = [ev.target, ev.note].filter(Boolean).join(' — ');
    if (target) b.appendChild(el('pre', 'gmc-target', target));
    if (ev.preview) b.appendChild(this.pre(ev.preview));
    if (ev.risk === 'high') b.appendChild(el('p', 'gmc-why warn', t('gmaster.card.high')));
    else if (ev.tool === 'run_command' && ev.headsWhy) b.appendChild(el('p', 'gmc-why', t(`main.enc.scopeWhy.${ev.headsWhy}`)));
  }

  // a prohibition's warning: as the warning screen (web/js/hazard.js) — each prohibition's words and where it comes
  // from, what matched, the AI's reason, a built-in one's change (never a key file's)
  fillWarning(b, ev, w) {
    const hits = Array.isArray(w.hits) ? w.hits : [];
    for (const h of hits) {
      const r = el('div', `gmc-hit${h.builtin ? ' builtin' : ''}`);
      r.appendChild(el('p', 'gmc-rule', this.ruleText(h)));
      const meta = [];
      if (h.builtin) meta.push(t('rules.hz.builtin'));
      const item = (w.items || []).find((i) => i.id === h.id);
      if (item && item.source && item.source.file) meta.push(t('rules.hz.source', { source: `${item.source.file}${item.source.line ? `:${item.source.line}` : ''}` }));
      meta.push(t(h.kind === 'path' ? 'rules.hz.byPath' : 'rules.hz.byCommand', { shape: h.pattern }));
      r.appendChild(el('small', 'gmc-meta', meta.join(' · ')));
      b.appendChild(r);
    }
    b.appendChild(el('h5', 'gmc-h', t('rules.hz.part')));
    const command = ev.tool === 'run_command' || w.kind === 'command' ? String(ev.target || '') : '';
    if (command) {
      const pre = el('pre', 'gmc-target');
      const marks = hits.map((h) => (h.unit && h.unit.text ? h.unit.text : h.pattern)).filter(Boolean);
      mark(pre, `$ ${command}`, marks);
      b.appendChild(pre);
    } else {
      const list = el('div', 'gmc-paths');
      for (const h of hits) if (h.path) list.appendChild(el('code', '', h.path));
      if (!list.children.length) list.appendChild(el('code', '', String(ev.target || '')));
      b.appendChild(list);
    }
    b.appendChild(el('h5', 'gmc-h', t('rules.hz.why')));
    b.appendChild(el('p', `gmc-why${w.why ? '' : ' none'}`, w.why || t('rules.hz.noWhy')));
    if (w.hidden) b.appendChild(el('p', 'gmc-hidden', t('rules.hz.hidden')));
    else if (w.builtin && !command && (w.diff || ev.preview)) {
      b.appendChild(el('h5', 'gmc-h', t('rules.hz.diff')));
      b.appendChild(this.pre(w.diff || ev.preview));
    }
    if (w.error) b.appendChild(el('p', 'gmc-why warn', t('rules.hz.error', { error: w.error })));
  }

  // lines of a diff or a command: "+" added, "-" removed, "$" a command
  pre(text) {
    const pre = el('pre', 'gmc-pre');
    for (const line of String(text || '').split('\n')) pre.appendChild(el('span', /^\+/.test(line) ? 'add' : /^-/.test(line) ? 'del' : /^\$/.test(line) ? 'cmd' : /^…/.test(line) ? 'gap' : '', `${line}\n`));
    return pre;
  }

  // what may change while it waits: the backstage model's one line, GameMaster's lines
  paintLive(c, { p }) {
    if (c.explainEl) {
      c.explainEl.hidden = !p.explain;
      c.explainEl.textContent = p.explain ? `🤖 ${p.explain}` : '';
    }
    if (c.noteEl) {
      const note = p.gmNote || '';
      if (c.noteEl.dataset.note === note) return;
      c.noteEl.dataset.note = note;
      c.noteEl.textContent = '';
      c.noteEl.hidden = !note;
      if (note) {
        c.noteEl.appendChild(el('b', 'gmc-note-who', t('gmaster.card.note')));
        for (const line of note.split('\n')) c.noteEl.appendChild(el('p', '', line));
        this.transcript.scroll();
      }
    }
  }

  // ── the buttons ──
  buttons(c, x) {
    const a = c.acts;
    const btn = (cls, label, fn) => {
      const b = el('button', `gmc-btn ${cls}`);
      b.type = 'button';
      b.appendChild(el('i', 'gmc-arm'));
      b.appendChild(el('span', '', label));
      b.addEventListener('click', (e) => {
        if (c.state !== 'wait') return;
        // armed: 0.8 s after the card came, and only a tap that began after that (detail 0: a key)
        const now = performance.now();
        if (now < c.armedAt || (e.detail !== 0 && c.downAt < c.armedAt)) return;
        fn();
      });
      a.appendChild(b);
      return b;
    };
    if (c.kind === 'boss') {
      btn('allow', t('main.xb.allow'), () => this.answer(c, 'allow'));
      btn('deny', t('main.xb.deny'), () => this.answer(c, 'deny'));
    } else if (c.kind === 'high') {
      a.appendChild(this.holdBtn(c, 'allow', t('main.xb.allow'), HOLD_HIGH, () => this.answer(c, 'allow')));
      btn('deny', t('main.xb.deny'), () => this.answer(c, 'deny'));
    } else if (c.kind === 'warn') {
      a.appendChild(this.holdBtn(c, 'allow', t('rules.hz.allow'), HOLD_WARN, () => this.answer(c, 'allow')));
      a.appendChild(this.holdBtn(c, 'deny', t('rules.hz.stop'), HOLD_WARN, () => this.answer(c, 'deny')));
    }
    // (GameMaster's own deferred approval: this card is its screen, nothing to open)
    if (!x.p.deferred) {
      const open = el('button', 'gmc-btn open');
      open.type = 'button';
      open.appendChild(el('span', '', t('main.xb.open')));
      open.title = c.kind === 'warn' ? t('gmaster.card.openWarn') : t('gmaster.card.openTitle');
      open.addEventListener('click', () => this.open(x.s.id));
      a.appendChild(open);
    }
    if (c.kind === 'high' || c.kind === 'warn') c.root.appendChild(el('p', 'gmc-hint', t(c.kind === 'warn' ? 'gmaster.card.holdWarn' : x.p.deferred ? 'gmaster.card.holdDeferred' : 'gmaster.card.holdHigh')));
  }

  // a button that acts once it has been held for ms (pointer, or Enter / Space held); its bar fills meanwhile
  holdBtn(c, cls, label, ms, done) {
    const b = el('button', `gmc-btn gmc-hold ${cls}`);
    b.type = 'button';
    const fill = el('i', 'gmc-fill');
    b.append(fill, el('span', '', label));
    let raf = 0;
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      fill.style.transform = 'scaleX(0)';
      b.classList.remove('holding');
    };
    const go = () => {
      if (raf || c.state !== 'wait') return;
      const start = performance.now();
      b.classList.add('holding');
      const tick = () => {
        const k = Math.min(1, (performance.now() - start) / ms);
        fill.style.transform = `scaleX(${k})`;
        if (k >= 1) {
          stop();
          done();
          return;
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      go();
    });
    for (const n of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(n, stop);
    b.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
        e.preventDefault();
        go();
      }
    });
    b.addEventListener('keyup', (e) => {
      if (e.key === 'Enter' || e.key === ' ') stop();
    });
    b.addEventListener('click', (e) => e.preventDefault());
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    return b;
  }

  async answer(c, decision) {
    if (c.state !== 'wait') return;
    c.state = 'sending';
    c.root.dataset.state = 'sending';
    c.stateEl.textContent = t('gmaster.card.sending');
    try {
      await api('POST', '/api/approval', { id: c.id, decision, from: 'gm' });
      if (this.sfx && this.sfx.hazardDone) this.sfx.hazardDone(decision);
      this.settle(c, c.kind === 'warn' ? (decision === 'allow' ? 'once' : 'stopped') : decision === 'allow' ? 'allowed' : 'denied');
    } catch (err) {
      if (err.status === 404) return this.settle(c, 'gone');
      c.state = 'wait';
      c.root.dataset.state = 'wait';
      c.stateEl.textContent = t('gmaster.card.wait');
      this.toast(t('main.xb.failed', { error: err.message }));
    }
  }

  // a deferred approval's card that went without an answer from here: how it ended (GameMaster's meta.gm.deferred:
  // expired, taken back), or null (answered elsewhere: "settled")
  deferredEnd(c) {
    const p = c.x && c.x.p;
    if (!p || !p.deferred) return null;
    const g = this.hub.get(c.sid);
    const rec = g && g.gm && Array.isArray(g.gm.deferred) ? g.gm.deferred.find((d) => d.id === p.deferred) : null;
    if (rec && rec.state === 'expired') return 'expired';
    if (rec && rec.state === 'cancelled') return 'withdrawn';
    return !rec && p.expiresAt && p.expiresAt <= Date.now() ? 'expired' : null;
  }

  // a prohibition warning resolved by GameMaster's boss_resolve (gm.resolved): { how: 'gmOnce'|'gmStopped', note } or null
  resolvedEnd(c) {
    if (c.kind !== 'warn') return null;
    const g = this.hub.all().find((s) => s.kind === 'gm');
    const list = g && g.gm && Array.isArray(g.gm.resolved) ? g.gm.resolved : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i];
      if (r && r.id === c.id && (r.how === 'gmOnce' || r.how === 'gmStopped')) return r;
    }
    return null;
  }

  // answered: here (what was chosen) or elsewhere ("settled"); the card stays as a line of the chat (and is kept for
  // a while, to come back if the LOG is drawn again)
  settle(c, how, { again = false } = {}) {
    const here = c.sentHere;
    const gmRes = how === 'gone' && !here ? this.resolvedEnd(c) : null;
    const shown = how === 'gone' && here ? here : gmRes ? gmRes.how : how === 'gone' ? this.deferredEnd(c) || how : how;
    if (gmRes && gmRes.note && c.noteEl && c.noteEl.dataset.note !== gmRes.note) {
      c.noteEl.dataset.note = gmRes.note;
      c.noteEl.textContent = '';
      c.noteEl.hidden = false;
      c.noteEl.appendChild(el('b', 'gmc-note-who', t('gmaster.card.note')));
      for (const line of gmRes.note.split('\n')) c.noteEl.appendChild(el('p', '', line));
    }
    if (!again) {
      this.settled.set(c.id, { x: c.x, how: shown, at: Date.now() });
      while (this.settled.size > SETTLED_MAX) this.settled.delete(this.settled.keys().next().value);
    }
    c.state = shown;
    c.root.dataset.state = QUIET.has(shown) ? 'gone' : 'done';
    c.stateEl.textContent = c.kind === 'ask' && shown === 'gone' ? t('ask.done.closed') : t(`gmaster.card.done.${shown}`);
    c.acts.textContent = '';
    for (const n of c.root.querySelectorAll('.gmc-hint, .gmc-loading, .ask-acts, .ask-card > .ask-note, .ask-other')) n.remove();
    // a choice card keeps its questions to read, but takes no more answers (nor an "install it?" card's place and words)
    for (const n of c.root.querySelectorAll('.ask-card button, .ask-card input, .ask-card textarea, .gmc-place input, .gmc-ask-text')) n.disabled = true;
    const ask = c.root.querySelector('.ask-card');
    if (ask) {
      ask.dataset.state = shown;
      const st = ask.querySelector('.ask-state');
      if (st) st.textContent = c.stateEl.textContent;
    }
    this.fold(c);
  }
}

// the command with the matched parts marked (each part's first appearance), as the warning screen does
function mark(pre, text, marks) {
  const spans = [];
  for (const m of marks) {
    const at = text.indexOf(m);
    if (m && at >= 0) spans.push([at, at + m.length]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let pos = 0;
  for (const [a, b] of spans) {
    if (a < pos) continue;
    pre.append(text.slice(pos, a));
    pre.appendChild(el('mark', '', text.slice(a, b)));
    pos = b;
  }
  pre.append(text.slice(pos));
}
