// The review of the prohibition suggestions from CLAUDE.md / AGENTS.md (server/rules-suggest.js), and the card that
// shows while the backstage model writes them.
//   scanCard(...)   the waiting card: what is read, by which model, the seconds (counted here), the characters that
//                   have come, a moving band (it does not stand for progress) and the stop button. The LOG
//                   (web/js/transcript.js) and the GRIMOIRE page use it
//   RulesReview     the review: per candidate its words, shapes, example operations checked by the real matcher
//                   (✓ as expected, ⚠ not), the source (file:line, the quote, the lines around), and three choices:
//                   add / edit and add (the shared editor, web/js/prohibit-form.js) / do not add. "All later" keeps
//                   nothing in the repository and is not asked again until a file changes.
// Not a warning: no bands, no red, no alarm, no long press (web/js/hazard.js is the warning). Styles:
// web/rules-review.css (rv-*). On a phone it fills the screen; only the list scrolls, never sideways.

import { api } from './api.js';
import { t } from './i18n.js';
import { prohibitionForm } from './prohibit-form.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const secs = (ms) => (Math.max(0, ms) / 1000).toFixed(1);
const fmtChars = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
export const fileNames = (files) => (files || []).map((f) => f.file).join(' · ') || 'CLAUDE.md · AGENTS.md';
const fileLines = (files) => (files || []).map((f) => t('rules.scan.fileLines', { file: f.file, n: f.lines })).join(' · ');

// where the files went, in one sentence (the backstage model's destination)
export function sentLine(model, files) {
  if (!model) return t('rules.rv.kept');
  const d = model.dest || {};
  const where = d.kind === 'mock' ? t('rules.rv.where.mock') : d.kind === 'local' ? t('rules.rv.where.local', { host: d.host || '' }) : d.kind === 'harness' ? t('rules.rv.where.harness', { company: d.company || '' }) : t('rules.rv.where.api', { company: d.company || '', host: d.host || '' });
  return t('rules.rv.sent', { files: fileNames(files), model: model.label || model.ref || '?', where });
}

// ── the waiting card ────────────────────────────────────────────────────
// { model, files, at (when it began, ms), onStop } → { el, progress(chars), end(text, cls), stop() }
export function scanCard({ model, files, at = Date.now(), onStop = null }) {
  const card = el('div', 'rv-scan');
  card.setAttribute('role', 'status');
  const head = el('div', 'rv-scan-head');
  head.appendChild(el('b', '', `📜 ${t('rules.scan.title')}`));
  const clock = el('span', 'rv-scan-sec', `${secs(Date.now() - at)} ${t('rules.scan.sec')}`);
  head.appendChild(clock);
  card.appendChild(head);
  card.appendChild(el('div', 'rv-scan-what', t('rules.scan.reading', { files: fileLines(files), model: (model && model.label) || '?' })));
  // one tick per line of the files (at most 40); a lit part moves along them all the time
  const band = el('div', 'rv-scan-band');
  const total = Math.max(4, Math.min(40, (files || []).reduce((a, f) => a + (f.lines || 0), 0)));
  for (let i = 0; i < total; i++) band.appendChild(el('i'));
  card.appendChild(band);
  const foot = el('div', 'rv-scan-foot');
  const who = el('span', 'rv-scan-model', `🤖 ${(model && model.label) || '?'}`);
  const chars = el('span', 'rv-scan-chars');
  foot.appendChild(who);
  foot.appendChild(chars);
  let stopBtn = null;
  if (onStop) {
    stopBtn = el('button', 'rv-scan-stop', t('rules.scan.stop'));
    stopBtn.type = 'button';
    stopBtn.addEventListener('click', () => {
      stopBtn.disabled = true;
      onStop();
    });
    foot.appendChild(stopBtn);
  }
  card.appendChild(foot);
  const timer = setInterval(() => {
    if (!card.isConnected && card.dataset.seen) {
      clearInterval(timer);
      return;
    }
    if (card.isConnected) card.dataset.seen = '1';
    clock.textContent = `${secs(Date.now() - at)} ${t('rules.scan.sec')}`;
  }, 100);
  const stop = () => clearInterval(timer);
  return {
    el: card,
    progress: (n) => {
      chars.textContent = t('rules.scan.chars', { n: fmtChars(n) });
    },
    // the one line it folds into when the scan is over
    end: (text, cls = '') => {
      stop();
      card.className = `rv-scan done ${cls}`.trim();
      card.textContent = text;
    },
    stop,
  };
}

// ── the review ──────────────────────────────────────────────────────────
export class RulesReview {
  // sfx: scroll(kind); quest(glyph, text, color): a LOG line; toast(text, color)
  constructor({ sfx, quest, toast }) {
    Object.assign(this, { sfx, quest, toast });
    this.root = el('div', 'rv');
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', t('rules.rv.title'));
    document.body.appendChild(this.root);
    this.gate = null; // the open review (public part from the server)
    this.sessionId = null;
    this.standalone = false;
    this.choice = new Map(); // cid → 'add' | 'edit' | 'decline'
    this.forms = new Map(); // cid → the editor (choice 'edit')
    this.onDone = null;
    this.busy = false;
    this.root.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        // closing without an answer would leave the session waiting: say how to answer instead
        e.preventDefault();
        e.stopPropagation();
        if (this.toast) this.toast(t('rules.rv.escHint'), '#e3c27a');
        return;
      }
      const card = e.target.closest && e.target.closest('.rv-item');
      if (!card || /^(TEXTAREA|INPUT)$/.test(e.target.tagName)) return;
      const k = { 1: 'add', 2: 'edit', 3: 'decline' }[e.key];
      if (k) {
        e.preventDefault();
        this.pick(card.dataset.cid, k);
      }
    });
  }

  get isOpen() {
    return !this.root.hidden;
  }

  // the gate of a session's first prompt (the turn waits): what the WAITING check and the arena read
  get pendingGate() {
    return this.isOpen && !this.standalone ? this.gate : null;
  }

  // gate: the public part of a review; sessionId: whose; standalone: opened by the GRIMOIRE page (no turn waits)
  open(gate, { sessionId, standalone = false, onDone = null } = {}) {
    if (!gate || !gate.gateId) return;
    if (this.gate && this.gate.gateId === gate.gateId && this.isOpen) return;
    this.gate = gate;
    this.sessionId = sessionId;
    this.standalone = !!standalone;
    this.onDone = onDone;
    this.choice = new Map((gate.candidates || []).map((c) => [c.cid, 'add']));
    this.forms = new Map();
    this.error = '';
    this.render();
    this.root.hidden = false;
    if (this.sfx && this.sfx.scroll) this.sfx.scroll('equip');
    setTimeout(() => {
      const first = this.root.querySelector('.rv-choice button.on');
      if (first) first.focus({ preventScroll: true });
    }, 60);
  }

  // the server closed it (answered elsewhere, or the turn stopped)
  resolved(gateId) {
    if (this.gate && this.gate.gateId === gateId) this.close();
  }

  close() {
    this.root.hidden = true;
    this.root.textContent = '';
    this.gate = null;
    this.forms = new Map();
  }

  pick(cid, k) {
    if (!this.choice.has(cid)) return;
    this.choice.set(cid, k);
    const card = this.root.querySelector(`.rv-item[data-cid="${CSS.escape(cid)}"]`);
    if (card) this.renderItem(card, this.gate.candidates.find((c) => c.cid === cid));
    this.renderTally();
  }

  render() {
    const g = this.gate;
    const R = this.root;
    R.textContent = '';
    const card = el('div', 'rv-card');
    const head = el('div', 'rv-head');
    const title = el('h2', 'rv-title');
    title.append(el('span', 'retro-mark', '📜 '), t('rules.rv.title'));
    head.appendChild(title);
    head.appendChild(el('span', 'rv-count', t('rules.rv.from', { files: fileNames(g.files), n: (g.candidates || []).length })));
    card.appendChild(head);
    const sub = el('div', 'rv-sub');
    sub.appendChild(el('span', 'rv-sent', sentLine(g.model, g.files)));
    const bits = [];
    if (g.model && g.ms) bits.push(t('rules.rv.ms', { s: secs(g.ms) }));
    if (g.dropped && g.dropped.known) bits.push(t('rules.rv.dropped', { n: g.dropped.known }));
    if (g.dropped && g.dropped.bad) bits.push(t('rules.rv.bad', { n: g.dropped.bad }));
    if (bits.length) sub.appendChild(el('span', 'rv-bits', bits.join(' · ')));
    card.appendChild(sub);
    const list = el('div', 'rv-list');
    (g.candidates || []).forEach((c, i) => {
      const item = el('section', 'rv-item');
      item.dataset.cid = c.cid;
      item.dataset.n = String(i + 1);
      this.renderItem(item, c);
      list.appendChild(item);
    });
    card.appendChild(list);
    const foot = el('div', 'rv-foot');
    this.tally = el('span', 'rv-tally');
    this.errLine = el('span', 'rv-err');
    foot.appendChild(this.tally);
    foot.appendChild(this.errLine);
    const later = el('button', 'rv-btn later', this.standalone ? t('rules.rv.laterOnly') : t('rules.rv.later'));
    later.type = 'button';
    later.title = t('rules.rv.laterHelp');
    later.addEventListener('click', () => this.send('later'));
    const save = el('button', 'rv-btn save', this.standalone ? t('rules.rv.saveOnly') : t('rules.rv.save'));
    save.type = 'button';
    save.addEventListener('click', () => this.send('save'));
    const btns = el('div', 'rv-btns');
    btns.appendChild(later);
    btns.appendChild(save);
    foot.appendChild(btns);
    card.appendChild(foot);
    R.appendChild(card);
    this.renderTally();
  }

  renderTally() {
    if (!this.tally) return;
    const n = { add: 0, edit: 0, decline: 0 };
    for (const v of this.choice.values()) n[v]++;
    this.tally.textContent = t('rules.rv.tally', n);
  }

  renderItem(item, c) {
    item.textContent = '';
    const choice = this.choice.get(c.cid);
    item.className = `rv-item ${c.kind} ch-${choice}`;
    const top = el('div', 'rv-top');
    top.appendChild(el('span', 'rv-num', item.dataset.n || ''));
    const kind = c.kind === 'instruction' ? 'instruction' : c.commands.length ? 'command' : 'path';
    top.appendChild(el('span', `rv-kind ${kind}`, t(`rules.rv.kind.${kind}`)));
    item.appendChild(top);
    item.appendChild(el('p', 'rv-text', c.text));
    const row = (label, node) => {
      const r = el('div', 'rv-row');
      r.appendChild(el('span', 'rv-label', label));
      r.appendChild(node);
      item.appendChild(r);
    };
    if (c.commands.length || c.paths.length) {
      const shapes = el('div', 'rv-shapes');
      for (const s of c.commands) shapes.appendChild(el('code', 'rv-shape cmd', `$ ${s}`));
      for (const s of c.paths) shapes.appendChild(el('code', 'rv-shape path', s));
      if (c.reads) shapes.appendChild(el('span', 'rv-reads', t('rules.rv.reads')));
      row(t('rules.rv.shapes'), shapes);
    }
    if (c.examples.length) {
      const ex = el('ul', 'rv-examples');
      for (const e of c.examples) {
        const ok = e.got === e.want;
        const li = el('li', ok ? 'ok' : 'bad');
        li.appendChild(el('i', '', ok ? '✓' : '⚠'));
        li.appendChild(el('code', '', e.op));
        li.appendChild(el('small', '', t('rules.rv.exNote', { s: t(ok ? (e.want ? 'rules.rv.exHit' : 'rules.rv.exMiss') : e.want ? 'rules.rv.exWrongHit' : 'rules.rv.exWrongMiss') })));
        ex.appendChild(li);
      }
      row(t('rules.rv.examples'), ex);
    }
    const src = el('div', 'rv-source');
    src.appendChild(el('code', 'rv-at', c.source.line ? `${c.source.file}:${c.source.line}` : c.source.file));
    if (c.source.quote) {
      // on a phone the quote shows two lines; a tap shows all of it
      const q = el('span', 'rv-quote', t('rules.rv.quote', { q: c.source.quote }));
      q.addEventListener('click', () => q.classList.toggle('open'));
      src.appendChild(q);
    }
    if (c.around) {
      const btn = el('button', 'rv-around-btn', `▸ ${t('rules.rv.around')}`);
      btn.type = 'button';
      const pre = el('pre', 'rv-around');
      pre.hidden = true;
      c.around.lines.forEach((l, i) => {
        const n = c.around.from + i;
        const line = el('span', n === c.source.line ? 'hl' : '', `${String(n).padStart(4)}  ${l}\n`);
        pre.appendChild(line);
      });
      btn.addEventListener('click', () => {
        pre.hidden = !pre.hidden;
        btn.textContent = `${pre.hidden ? '▸' : '▾'} ${t(pre.hidden ? 'rules.rv.around' : 'rules.rv.aroundHide')}`;
      });
      src.appendChild(btn);
      row(t('rules.rv.source'), src);
      item.appendChild(pre);
    } else row(t('rules.rv.source'), src);
    for (const w of c.warn || []) item.appendChild(el('p', 'rv-warn', `⚠ ${t(`rules.rv.warn.${w}`)}`));
    // the three choices
    const group = el('div', 'rv-choice');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', c.text);
    ['add', 'edit', 'decline'].forEach((k, i) => {
      const b = el('button', `${k}${choice === k ? ' on' : ''}`);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', choice === k ? 'true' : 'false');
      b.appendChild(el('kbd', '', String(i + 1)));
      b.appendChild(el('span', '', t(`rules.rv.${k}`)));
      b.addEventListener('click', () => this.pick(c.cid, k));
      group.appendChild(b);
    });
    item.appendChild(group);
    if (choice === 'edit') {
      // the editor, filled with the candidate (its example operations that should match)
      let f = this.forms.get(c.cid);
      if (!f) {
        f = prohibitionForm({ item: { text: c.text, commands: c.commands, paths: c.paths, reads: c.reads, examples: c.examples.filter((e) => e.want).map((e) => e.op) }, sessionId: this.sessionId, show: { enabled: false, examples: true } });
        this.forms.set(c.cid, f);
        setTimeout(() => f.focus(), 40);
      }
      const box = el('div', 'rv-edit');
      box.appendChild(f.el);
      item.appendChild(box);
    }
  }

  async send(action) {
    if (this.busy || !this.gate) return;
    const g = this.gate;
    const decisions = [];
    for (const c of g.candidates || []) {
      const k = this.choice.get(c.cid);
      const d = { cid: c.cid, choice: k };
      if (k === 'edit' && this.forms.get(c.cid)) d.item = this.forms.get(c.cid).draft();
      decisions.push(d);
    }
    this.busy = true;
    this.root.classList.add('busy');
    this.errLine.textContent = '';
    try {
      const r = await api('POST', `/api/sessions/${this.sessionId}/rules/review`, { gateId: g.gateId, action, ...(action === 'save' ? { decisions } : {}) });
      if (this.quest) {
        if (action === 'later') this.quest('📜', t('rules.rv.laterLog'), '#8b949e');
        else this.quest('📜', t('rules.rv.saved', { a: (r.added || 0) + (r.edited || 0), d: r.declined || 0 }), '#e3c27a');
      }
      const done = this.onDone;
      this.close();
      if (done) done(r);
    } catch (err) {
      this.errLine.textContent = t('rules.rv.failed', { error: err.message });
    } finally {
      this.busy = false;
      this.root.classList.remove('busy');
    }
  }
}
