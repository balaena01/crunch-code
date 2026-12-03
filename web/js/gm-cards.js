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
// Data: each session's meta.pendings (server/sessions.js), an item in full from GET /api/sessions/:id/pending/:item.
import { api } from './api.js';
import { t } from './i18n.js';
import { questionCard } from './question.js';

const ARM_MS = 800;
const HOLD_HIGH = 900;
const HOLD_WARN = 2000;
const SETTLED_MS = 10 * 60 * 1000; // an answered card comes back with the LOG for this long…
const SETTLED_MAX = 12; // …and only the last ones

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const pendingsOf = (s) => (Array.isArray(s.pendings) ? s.pendings : s.pending ? [s.pending] : []);
// boss: a usual BOSS · high: a high-risk one · warn: a prohibition's warning · ask: a choice card · gate: the rest
const kindOf = (p) => (p.kind === 'question' ? 'ask' : p.kind === 'party' || p.kind === 'rules' || p.kind === 'skill' ? 'gate' : p.prohibited ? 'warn' : p.risk === 'high' ? 'high' : 'boss');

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
  }

  // GameMaster's LOG is on screen
  onScreen() {
    const s = this.hub.get(this.focused());
    return !!s && s.kind === 'gm';
  }

  isKid(s) {
    return !!s && s.kind !== 'gm' && !!(s.gmBy || s.gmWatched);
  }

  // this session's waiting items are cards in the chat on screen now (main.js: no card of another session for them,
  // no louder alert)
  inChat(s) {
    return this.onScreen() && this.isKid(s);
  }

  live() {
    const out = new Map();
    for (const s of this.hub.all()) {
      if (!this.isKid(s)) continue;
      for (const p of pendingsOf(s)) if (p && p.id) out.set(p.id, { p, s });
    }
    return out;
  }

  // the sessions changed, or GameMaster's LOG was drawn. quiet: no sound (the LOG just opened)
  sync({ quiet = false } = {}) {
    if (!this.onScreen() || !this.ready()) {
      // (off screen the cards went with the LOG; drawn again when it comes back)
      if (!this.onScreen()) this.cards.clear();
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
    // the session: pressing it goes there
    const ses = el('button', 'gmc-ses');
    ses.type = 'button';
    ses.title = t('gmaster.card.openTitle');
    ses.append(el('span', 'stab-sigil', s.sigil || '◆'), el('b', 'gmc-title', `#${s.seq} ${s.title}`), el('small', 'gmc-model', `🤖 ${s.modelLabel || '?'}`));
    ses.addEventListener('click', () => this.open(s.id));
    root.appendChild(ses);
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
    if (kind !== 'gate') this.loadFull(c, s, p);
  }

  kindLabel(p, kind) {
    if (kind === 'warn') return `☣ ${t('main.xb.warn')} · ${this.toolShown(p.call || p.tool)}`;
    if (kind === 'ask') return `? ${t('gmaster.card.ask')}`;
    if (kind === 'gate') return p.kind === 'party' ? t('gmaster.card.party') : p.kind === 'rules' ? t('gmaster.card.rules') : t('gmaster.card.skill');
    const boss = this.bossOf({ tool: p.call || p.tool, equip: p.equip });
    return `☠ ${boss.name} · ${this.toolShown(p.call || p.tool)}`;
  }

  // what meta.pendings says (until the item comes in full)
  fillShort(c, p) {
    const b = c.body;
    b.textContent = '';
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
          c.sentHere = body && body.skip ? 'skipped' : 'answered';
          try {
            await api('POST', `/api/sessions/${s.id}/question`, body);
          } catch (err) {
            c.sentHere = null;
            throw err;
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
    const open = el('button', 'gmc-btn open');
    open.type = 'button';
    open.appendChild(el('span', '', t('main.xb.open')));
    open.title = c.kind === 'warn' ? t('gmaster.card.openWarn') : t('gmaster.card.openTitle');
    open.addEventListener('click', () => this.open(x.s.id));
    a.appendChild(open);
    if (c.kind === 'high' || c.kind === 'warn') c.root.appendChild(el('p', 'gmc-hint', t(c.kind === 'warn' ? 'gmaster.card.holdWarn' : 'gmaster.card.holdHigh')));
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

  // answered: here (what was chosen) or elsewhere ("settled"); the card stays as a line of the chat (and is kept for
  // a while, to come back if the LOG is drawn again)
  settle(c, how, { again = false } = {}) {
    const here = c.sentHere;
    const shown = how === 'gone' && here ? here : how;
    if (!again) {
      this.settled.set(c.id, { x: c.x, how: shown, at: Date.now() });
      while (this.settled.size > SETTLED_MAX) this.settled.delete(this.settled.keys().next().value);
    }
    c.state = shown;
    c.root.dataset.state = shown === 'gone' ? 'gone' : 'done';
    c.stateEl.textContent = t(`gmaster.card.done.${shown}`);
    c.acts.textContent = '';
    for (const n of c.root.querySelectorAll('.gmc-hint, .gmc-loading, .ask-acts')) n.remove();
    // a choice card keeps its questions to read, but takes no more answers
    for (const n of c.root.querySelectorAll('.ask-card button, .ask-card input, .ask-card textarea')) n.disabled = true;
    const ask = c.root.querySelector('.ask-card');
    if (ask) {
      ask.dataset.state = 'answered';
      const st = ask.querySelector('.ask-state');
      if (st) st.textContent = t(`gmaster.card.done.${shown}`);
    }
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
