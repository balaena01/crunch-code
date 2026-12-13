// Answers for other sessions. When a session you are not looking at starts waiting for an answer (a BOSS, a
// prohibition's warning, a RAID's PARTY SELECT), a card for it slides in: on a computer in the right column under
// the ARENA (over the QUEST LOG), on a phone from under the top bar, on every page. It never covers the ARENA, it
// does not take the keyboard focus, and no key answers it.
//   - for 0.8 s after it appears its buttons do nothing; a bar inside each button fills until they work. A tap
//     that began before that is not taken either
//   - it shows the session's sigil and colour (as its tab does) and says OTHER SESSION in large letters
//   - a normal BOSS: allow / deny / open. A high-risk request (the BOSS asks for a hold), a prohibition's warning
//     and the PARTY SELECT: open only. ALWAYS is never on the card (its scope is read on the BOSS itself). The
//     server takes only allow / deny from a card, and refuses them for the others (server/approvals.js cardRefusal)
//   - one card at a time, the oldest first, with "N more"; answering slides in the next
//   - untouched for 10 s it folds into a small tab at the right edge (☠2, ☣ when a warning waits); the tab opens it
//   - answered elsewhere (in its session, on another device): the card goes away
//   - while the open sessions are in more than one folder, the card and the queue rows show the folder (as the tabs)
//   - OPTIONS → ALERTS can turn the cards off: then a waiting session gets the usual toast and sound only
// The "!" in the top bar (computer: the session bar; phone: next to ☰) opens the BOSS QUEUE: everything waiting in
// every session, one row each, with the same buttons and the same limits.
// Data: each session's meta.pendings (server/sessions.js meta), from /api/events.

import { api } from './api.js';
import { t } from './i18n.js';
import { C } from './theme.js';
import { equipGlyph } from './icons.js';

const ARM_MS = 800;
const FOLD_MS = 10000;

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// the backstage model's one line on what a command does (server/boss-line.js, p.explain): put in, or brought up to date
// in place (it comes a moment after the item)
function explainInto(body, p) {
  if (!body) return;
  let e = body.querySelector('.xb-explain');
  if (!p.explain) {
    if (e) e.remove();
    return;
  }
  if (!e) {
    e = el('p', 'xb-explain');
    const target = body.querySelector('.xb-target');
    if (target) target.after(e);
    else body.appendChild(e);
  }
  e.textContent = `🤖 ${p.explain}`;
}

// what a waiting item lets a card do: 'answer' (allow / deny / open) or the reason it can only be opened
function limitOf(p) {
  if (p.kind === 'party') return 'party';
  if (p.kind === 'rules') return 'rules'; // the review of the prohibition suggestions (web/js/rules-review.js)
  if (p.kind === 'skill') return 'skill'; // a skill session's "install it?" (web/js/skill-smith.js)
  if (p.kind === 'question') return 'question'; // an AI's choice card (web/js/question.js): answered in its LOG
  if (p.prohibited) return 'warn';
  if (p.risk === 'high') return 'high';
  return 'answer';
}

export class CrossBoss {
  // hub: SessionHub; focused(): the session on screen; open(id): go to that session (its BOSS, warning or gate
  // opens there); sfx, quest(glyph, text, color), toast(text, color); calm(): reduced motion; sound(): the
  // session-alert sound setting; bossOf(ev) / toolShown(tool): main.js; phone(): the phone layout; off: replays;
  // cards(): OPTIONS → ALERTS "cards for other sessions" (off: no card, only the usual toast and sound; the BOSS
  // QUEUE stays)
  // inChat(s): that session's items are cards in GameMaster's chat on screen (web/js/gm-cards.js): no card here for them
  constructor({ hub, focused, open, sfx, quest, toast, calm, sound, bossOf, toolShown, phone, cards = () => true, inChat = () => false, off = false }) {
    Object.assign(this, { hub, focused, open, sfx, quest, toast, calm, sound, bossOf, toolShown, phone, cards, inChat, off });
    this.items = []; // [{ p, s }] waiting in other sessions, oldest first
    this.cur = null; // the id on the card
    this.folded = false;
    this.seen = new Set(); // ids already announced (no second sound)
    this.sent = new Set(); // ids answered here, until the server's update no longer lists them
    this.armedAt = 0;
    this.downAt = 0;
    this.hover = false;
    this.rows = new Map(); // BOSS QUEUE: id → { row, armedAt, downAt }
    if (off) return;
    this.build();
  }

  // ── building ──
  build() {
    const card = (this.card = el('aside', 'xb'));
    card.hidden = true;
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', t('main.xb.aria'));
    card.setAttribute('aria-live', 'polite');
    // a tap on the card keeps the focus where it is (the input keeps the keyboard on a phone)
    card.addEventListener('pointerdown', (e) => {
      this.downAt = performance.now();
      if (!e.target.closest('textarea, input')) e.preventDefault();
      this.armFold();
    });
    card.addEventListener('pointerenter', () => {
      this.hover = true;
      clearTimeout(this.foldT);
    });
    card.addEventListener('pointerleave', () => {
      this.hover = false;
      this.armFold();
    });
    document.body.appendChild(card);

    const tab = (this.tab = el('button', 'xb-tab'));
    tab.type = 'button';
    tab.hidden = true;
    tab.addEventListener('pointerdown', (e) => e.preventDefault());
    tab.addEventListener('click', () => this.unfold());
    document.body.appendChild(tab);

    // the "!" buttons: the session bar (computer) and the phone's top bar
    this.pcBtn = el('button', 'bq-open');
    this.pcBtn.type = 'button';
    this.pcBtn.hidden = true;
    this.pcBtn.title = t('main.xb.queueOpen');
    this.pcBtn.setAttribute('aria-label', t('main.xb.queueOpen'));
    this.pcBtn.innerHTML = '<b>!</b><span class="bq-n"></span><small>BOSS QUEUE</small>';
    this.pcBtn.addEventListener('click', () => this.openQueue());
    const bar = document.getElementById('sessions');
    if (bar) bar.insertBefore(this.pcBtn, bar.querySelector('.attn'));
    this.mBtn = document.getElementById('m-bq');
    if (this.mBtn) {
      this.mBtn.title = t('main.xb.queueOpen');
      this.mBtn.setAttribute('aria-label', t('main.xb.queueOpen'));
      this.mBtn.addEventListener('click', () => this.openQueue());
    }

    // the BOSS QUEUE
    const q = (this.queue = el('div', 'modal bq'));
    q.hidden = true;
    q.innerHTML = `<div class="modal-card bq-card" role="dialog" aria-modal="true"><div class="modal-head bq-head"><b>☠ BOSS QUEUE</b><small class="bq-sub"></small><button type="button" class="chip icon bq-close">✕</button></div><div class="bq-list"></div></div>`;
    q.querySelector('.bq-close').setAttribute('aria-label', t('main.xb.close'));
    q.querySelector('.bq-close').addEventListener('click', () => this.closeQueue());
    q.addEventListener('pointerdown', (e) => {
      if (e.target === q) this.closeQueue();
    });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeQueue();
      }
    });
    this.list = q.querySelector('.bq-list');
    document.body.appendChild(q);

    window.addEventListener('resize', () => !this.card.hidden && this.place());
  }

  // ── data ──
  pendingsOf(s) {
    return Array.isArray(s.pendings) ? s.pendings : s.pending ? [s.pending] : [];
  }

  // every waiting item ({ p, s }), oldest first; `other`: only the sessions not on screen
  gather(other) {
    const focus = this.focused();
    const out = [];
    for (const s of this.hub.all()) {
      if (other && (s.id === focus || this.inChat(s))) continue;
      for (const p of this.pendingsOf(s)) if (p && p.id && !this.sent.has(p.id)) out.push({ p, s });
    }
    return out.sort((a, b) => (a.p.at || 0) - (b.p.at || 0));
  }

  // the hub changed, or you moved to another session. quiet: no sound (the page just loaded, a reconnect)
  sync({ quiet = false } = {}) {
    if (this.off) return;
    const live = new Set();
    for (const s of this.hub.all()) for (const p of this.pendingsOf(s)) if (p && p.id) live.add(p.id);
    for (const id of this.sent) if (!live.has(id)) this.sent.delete(id);
    for (const id of this.seen) if (!live.has(id)) this.seen.delete(id);
    this.items = this.focused() ? this.gather(true) : [];
    const fresh = this.items.filter((x) => !this.seen.has(x.p.id));
    for (const x of fresh) this.seen.add(x.p.id);
    this.paintCount();
    if (!this.queue.hidden) this.renderQueue();
    if (!this.items.length || !this.cards()) return this.hideCard();
    if (fresh.length && !quiet && this.sound() && this.sfx.crossCard) this.sfx.crossCard();
    const keep = this.cur && this.items.find((x) => x.p.id === this.cur);
    if (this.folded && !fresh.length) {
      if (!keep) this.cur = this.items[0].p.id;
      return this.paintTab();
    }
    if (keep && !this.card.hidden) {
      explainInto(this.card.querySelector('.xb-body'), keep.p); // its one line may have come since
      return this.paintMore();
    }
    this.show(keep || this.items[0]);
  }

  // does a card announce this session's waiting item? (main.js then skips the louder session alert)
  covers(id) {
    return !this.off && this.cards() && this.items.some((x) => x.s.id === id);
  }

  // ── the card ──
  show(x) {
    this.cur = x.p.id;
    this.folded = false;
    this.card.style.setProperty('--hue', x.s.hue);
    this.card.textContent = '';
    const head = el('div', 'xb-head');
    head.appendChild(el('b', 'xb-other', t('main.xb.other')));
    // BOSS DEFEAT BONUS: what an answer brings back (the shared battle's held multiplier; setBonus)
    this.bonusEl = el('span', 'xb-bonus');
    this.bonusEl.hidden = !this.bonusText;
    this.bonusEl.textContent = this.bonusText || '';
    head.appendChild(this.bonusEl);
    this.moreEl = el('span', 'xb-more');
    head.appendChild(this.moreEl);
    const fold = el('button', 'xb-fold', '›');
    fold.type = 'button';
    fold.title = t('main.xb.fold');
    fold.setAttribute('aria-label', t('main.xb.fold'));
    fold.addEventListener('click', () => this.fold());
    head.appendChild(fold);
    this.card.appendChild(head);
    const body = el('div', 'xb-body');
    this.describe(body, x);
    this.card.appendChild(body);
    this.card.appendChild(this.actions(x, (e) => this.ready(this, e), (decision) => this.answer(x, decision)));
    this.paintMore();
    this.card.hidden = false;
    this.tab.hidden = true;
    document.documentElement.classList.add('xb-on'); // xboss.css: the toast moves to the left meanwhile
    this.place();
    this.arm(this.card, this);
    if (!this.calm()) {
      const from = this.phone() ? 'translateY(calc(-100% - 60px))' : 'translateX(calc(100% + 40px))';
      this.card.animate([{ transform: from, opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 280, easing: 'cubic-bezier(.2, 1, .3, 1)' });
    }
    this.armFold();
  }

  // "BONUS ×48.0": what answering brings back while every running session waits for you (main.js); '' hides it
  setBonus(text = '') {
    if (text === (this.bonusText || '')) return;
    this.bonusText = text;
    if (!this.bonusEl) return;
    this.bonusEl.textContent = text;
    this.bonusEl.hidden = !text;
  }

  hideCard() {
    clearTimeout(this.foldT);
    this.cur = null;
    this.folded = false;
    if (this.card) this.card.hidden = true;
    if (this.tab) this.tab.hidden = true;
    document.documentElement.classList.remove('xb-on');
  }

  paintMore() {
    const n = this.items.length - 1;
    if (this.moreEl) this.moreEl.textContent = n > 0 ? t('main.xb.more', { n }) : '';
  }

  // the "!" buttons: how many wait in other sessions
  paintCount() {
    const n = this.items.length;
    const warn = this.items.some((x) => x.p.prohibited);
    this.pcBtn.hidden = !n;
    this.pcBtn.querySelector('.bq-n').textContent = n > 1 ? String(n) : '';
    this.pcBtn.querySelector('b').textContent = warn ? '☣' : '!'; // i18n-ok
    if (this.mBtn) {
      this.mBtn.hidden = !n;
      this.mBtn.textContent = `${warn ? '☣' : '!'}${n > 1 ? n : ''}`; // i18n-ok
    }
  }

  // the folded tab at the right edge: ☠ and the count (☣ when a prohibition's warning waits)
  paintTab() {
    const n = this.items.length;
    const first = this.items.find((x) => x.p.id === this.cur) || this.items[0];
    this.tab.style.setProperty('--hue', first.s.hue);
    this.tab.textContent = `${this.items.some((x) => x.p.prohibited) ? '☣' : '☠'}${n}`; // i18n-ok
    this.tab.title = t('main.xb.tab', { n });
    this.tab.setAttribute('aria-label', t('main.xb.tab', { n }));
  }

  fold() {
    if (!this.items.length) return;
    clearTimeout(this.foldT);
    this.folded = true;
    this.card.hidden = true;
    document.documentElement.classList.remove('xb-on');
    this.paintTab();
    this.place();
    this.tab.hidden = false;
    if (!this.calm()) this.tab.animate([{ transform: 'translateX(100%)' }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
  }

  unfold() {
    const x = this.items.find((i) => i.p.id === this.cur) || this.items[0];
    if (x) this.show(x);
  }

  // 10 s without a touch (and the pointer not on it): fold
  armFold() {
    clearTimeout(this.foldT);
    if (this.hover || this.card.hidden) return;
    this.foldT = setTimeout(() => !this.hover && !this.card.hidden && this.fold(), FOLD_MS);
  }

  // computer (and duo landscape): in the right column, from just under the ARENA, as wide as the column allows (480 px at most) and no
  // lower than the QUEST LOG when that leaves room for it, else down to the window's bottom. Phone (and duo portrait): CSS
  place() {
    const cs = this.card.style;
    const ts = this.tab.style;
    const duoPortrait = document.documentElement.classList.contains('is-duo') && window.innerHeight > window.innerWidth;
    // The tavern uses its own viewport rail. Its 2D side column has no layout box.
    if (document.documentElement.hasAttribute('data-tavern') || this.phone() || duoPortrait) {
      cs.top = cs.left = cs.width = cs.maxHeight = ts.top = '';
      return;
    }
    const side = document.querySelector('.side');
    const arena = document.querySelector('.arena-panel');
    const quest = document.querySelector('.quest-panel');
    if (!side || !arena) return;
    const s = side.getBoundingClientRect();
    const a = arena.getBoundingClientRect();
    const top = Math.round(a.bottom + 8);
    const room = quest ? quest.getBoundingClientRect().bottom - top : 0;
    const maxH = room >= 200 ? room : window.innerHeight - top - 8;
    const w = Math.min(s.width, 480);
    cs.top = `${top}px`;
    cs.left = `${Math.round(s.right - w)}px`;
    document.documentElement.style.setProperty('--xb-left', `${Math.round(s.right - w)}px`); // the toast stays left of it
    cs.width = `${Math.round(w)}px`;
    cs.maxHeight = `${Math.max(150, Math.round(maxH))}px`;
    ts.top = `${top + 8}px`;
  }

  // buttons do nothing for 0.8 s; the bar inside them fills meanwhile. who: the card (this) or a queue row's state
  arm(node, who) {
    who.armedAt = performance.now() + ARM_MS;
    node.classList.remove('arming');
    void node.offsetWidth; // the bar starts again from empty
    node.classList.add('arming');
    clearTimeout(who.armT);
    who.armT = setTimeout(() => node.classList.remove('arming'), ARM_MS);
  }

  // a press counts after the 0.8 s, and only when the tap itself began after them (detail 0: a keyboard press)
  ready(who, e) {
    const now = performance.now();
    if (now < who.armedAt) return false;
    if (e && e.detail !== 0 && who.downAt < who.armedAt) return false;
    return true;
  }

  // ── what an item shows (the card and the queue rows) ──
  describe(body, { p, s }) {
    const ses = el('div', 'xb-ses');
    ses.appendChild(el('span', 'stab-sigil', s.sigil || '◆'));
    ses.appendChild(el('b', 'xb-title', s.title));
    // the folder, as on the tabs: only while the open sessions are in more than one folder (sessions.js folderTag)
    const multi = new Set(this.hub.open().map((o) => o.workspace)).size > 1;
    const model = el('small', 'xb-model', `${multi ? `📁${s.folder || '?'} · ` : ''}🤖 ${s.modelLabel || '?'}`);
    if (multi) model.title = `📁 ${s.workspace || '?'}\n🤖 ${s.modelLabel || '?'}`;
    ses.appendChild(model);
    body.appendChild(ses);
    const kind = el('div', 'xb-kind');
    const lim = limitOf(p);
    if (lim === 'party') {
      const n = parseInt(p.target, 10);
      kind.appendChild(el('span', 'xb-name', n > 0 ? t('party.act.gate', { n }) : t('party.act.gate0')));
    } else if (lim === 'rules') {
      kind.appendChild(el('span', 'xb-name', `📜 ${t('main.xb.rules', { n: p.count || parseInt(p.target, 10) || 0 })}`));
    } else if (lim === 'skill') {
      kind.appendChild(el('span', 'xb-name', t('skills.smith.waiting', { name: p.target || '' })));
    } else if (lim === 'question') {
      kind.appendChild(el('span', 'xb-name', t('ask.xboss', { q: p.targetLong || p.target || '' })));
    } else if (lim === 'warn') {
      kind.appendChild(el('span', 'xb-name', `☣ ${t('main.xb.warn')} · ${this.toolShown(p.call || p.tool)}`));
    } else {
      const boss = this.bossOf({ tool: p.call || p.tool, equip: p.equip });
      kind.appendChild(el('span', 'xb-name', `☠ ${boss.name} · ${this.toolShown(p.call || p.tool)}`));
    }
    const noTarget = lim === 'party' || lim === 'rules' || lim === 'skill' || lim === 'question';
    if (!noTarget) kind.appendChild(el('span', `xb-risk${p.risk === 'high' ? ' high' : ''}`, `RISK ${String(p.risk || 'medium').toUpperCase()}`));
    body.appendChild(kind);
    const asks = [p.worker && p.worker.label ? t('party.enc.worker', { label: p.worker.label }) : '', p.equip ? t('main.enc.equip', { name: `${equipGlyph(p.equip.icon)} ${p.equip.name || p.equip.id}` }) : ''].filter(Boolean);
    if (asks.length) body.appendChild(el('div', 'xb-sub', asks.join(' · ')));
    const target = noTarget ? '' : p.targetLong || p.target || '';
    if (target) {
      const code = el('code', 'xb-target', target);
      code.title = target;
      body.appendChild(code);
    }
    // GameMaster deleting several sessions: each one (number, title, kind, turns, last turn, folder)
    if (Array.isArray(p.list) && p.list.length) {
      const ul = el('ul', 'xb-list');
      for (const line of p.list) ul.appendChild(el('li', '', line));
      body.appendChild(ul);
    }
    explainInto(body, p);
    const why = this.whyOf(p, lim);
    if (why) body.appendChild(el('p', 'xb-why', why));
    if (lim !== 'answer') body.appendChild(el('p', 'xb-only', lim === 'skill' ? t('skills.smith.xbOnly') : lim === 'question' ? t('ask.xbOnly') : t(`main.xb.only.${lim}`)));
  }

  // why it asks: the prohibition's words, or why ALWAYS is not offered for this command (the BOSS's own sentence)
  whyOf(p, lim) {
    if (lim === 'warn') return p.builtin ? t(`rules.builtin.${p.builtin.replace('builtin:', '')}`) : p.rule || '';
    if (lim === 'answer' && p.tool === 'run_command' && p.headsWhy) return t(`main.enc.scopeWhy.${p.headsWhy}`);
    return '';
  }

  // the buttons: allow / deny / open, or open only. ok(e): may it act now; decide('allow' | 'deny')
  actions(x, ok, decide) {
    const lim = limitOf(x.p);
    const row = el('div', `xb-actions${lim === 'answer' ? '' : ' only'}`);
    const btn = (cls, label, fn) => {
      const b = el('button', `xb-btn ${cls}`);
      b.type = 'button';
      b.appendChild(el('i', 'xb-arm'));
      b.appendChild(el('span', '', label));
      b.addEventListener('click', (e) => {
        if (ok(e)) fn();
      });
      row.appendChild(b);
    };
    if (lim === 'answer') {
      btn('allow', t('main.xb.allow'), () => decide('allow'));
      btn('deny', t('main.xb.deny'), () => decide('deny'));
    }
    btn('open', t('main.xb.open'), () => this.goTo(x));
    return row;
  }

  // ── answering ──
  async answer(x, decision) {
    const id = x.p.id;
    this.sent.add(id);
    this.sync(); // the next card slides in now
    try {
      await api('POST', '/api/approval', { id, decision, from: 'card' });
      if (this.sfx.hazardDone) this.sfx.hazardDone(decision);
      this.quest(decision === 'deny' ? '↯' : '⚔', `${decision === 'deny' ? 'DODGE' : 'PARRY'} · ${x.s.sigil || ''} ${x.s.title} · ${this.toolShown(x.p.call || x.p.tool)}`, decision === 'deny' ? C.cyan : C.lemon);
    } catch (err) {
      if (err.status === 404) {
        this.toast(t('main.xb.gone'), C.dim); // answered somewhere else first: the next update drops it
        return;
      }
      this.sent.delete(id);
      this.toast(t('main.xb.failed', { error: err.message }), C.red);
      this.sync();
    }
  }

  goTo(x) {
    this.closeQueue();
    this.open(x.s.id);
  }

  // ── BOSS QUEUE ──
  openQueue() {
    if (this.off) return;
    this.queue.hidden = false;
    this.rows.clear();
    this.list.textContent = '';
    this.renderQueue();
    this.queue.querySelector('.bq-close').focus({ preventScroll: true });
  }

  closeQueue() {
    if (!this.queue || this.queue.hidden) return;
    this.queue.hidden = true;
    this.rows.clear();
    this.list.textContent = '';
  }

  // rows by id: a row already on screen is kept as it is (a press is never lost to a redraw); new rows arm
  renderQueue() {
    const all = this.gather(false);
    const focus = this.focused();
    this.queue.querySelector('.bq-sub').textContent = t('main.xb.queueTitle', { n: all.length });
    const ids = new Set(all.map((x) => x.p.id));
    for (const [id, r] of this.rows) {
      if (!ids.has(id)) {
        r.row.remove();
        this.rows.delete(id);
      }
    }
    let empty = this.list.querySelector('.bq-empty');
    if (!all.length && !empty) {
      empty = el('p', 'bq-empty', t('main.xb.empty'));
      this.list.appendChild(empty);
    } else if (all.length && empty) empty.remove();
    all.forEach((x, i) => {
      let r = this.rows.get(x.p.id);
      if (!r) {
        r = { armedAt: 0, downAt: 0 };
        const row = (r.row = el('div', 'bq-row'));
        row.style.setProperty('--hue', x.s.hue);
        row.addEventListener('pointerdown', () => (r.downAt = performance.now()));
        const body = el('div', 'xb-body');
        body.appendChild(el('span', `bq-where${x.s.id === focus ? ' here' : ''}`, t(x.s.id === focus ? 'main.xb.here' : 'main.xb.other')));
        this.describe(body, x);
        row.appendChild(body);
        row.appendChild(this.actions(x, (e) => this.ready(r, e), (decision) => this.answerRow(x, decision)));
        this.rows.set(x.p.id, r);
        this.arm(row, r);
      } else explainInto(r.row.querySelector('.xb-body'), x.p); // a row on screen gets its one line in place
      if (this.list.children[i] !== r.row) this.list.insertBefore(r.row, this.list.children[i] || null);
    });
  }

  answerRow(x, decision) {
    const r = this.rows.get(x.p.id);
    if (r) {
      r.row.remove();
      this.rows.delete(x.p.id);
    }
    this.answer(x, decision);
  }
}
