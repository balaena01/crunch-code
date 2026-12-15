// The skill sessions' "install it?" (server/skills/smith.js): a session with a 🃏 made a draft from a candidate (or
// changed a skill) and waits. The screen shows the draft's card, where it can go, the checks (no model), the test
// commands with their last results, and the files; then install / ask for changes / cancel / run the tests.
//   SkillSmithUI.sync(meta)   the session on screen: its review opens when it waits (once per review; "close" leaves
//                             a button to open it again), and closes when the session works again or is left
//   .open(sessionId)          open it now
//   .installed(ev, focusId)   skill.installed from the server: NEW CARD when the page shows that session or its parent,
//                             and a QUEST LOG line that the skill session was deleted (ev.removed)
// Not a warning: no bands, no red screen. Styles: web/skills.css (sm-*). On a phone it fills the screen; only the
// middle scrolls, never sideways.

import { api } from './api.js';
import { t } from './i18n.js';
import { skillGlyph } from './icons.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const button = (cls, label, fn) => {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
};

// Keep the retro card in 2D. The tavern draws its own emblem, even if
// the mode changed while this review was waiting.
function markCard(node) {
  const label = node.textContent;
  if (label.startsWith('🃏 ')) node.replaceChildren(el('span', 'retro-mark', '🃏 '), label.slice('🃏 '.length));
  return node;
}

// the model a skill session will use, from the session it starts in (server/skills/smith.js open: the same model,
// effort medium when the model has it). '' for a session that has no model of its own (a character's)
export function makerLine(meta) {
  if (!meta || !meta.modelLabel || meta.kind === 'character') return '';
  const effort = Array.isArray(meta.efforts) && meta.efforts.includes('medium') ? 'medium' : meta.effort || '';
  return t('skills.smith.maker', { model: effort ? `${meta.modelLabel} · ${t('skills.smith.effort', { effort })}` : meta.modelLabel });
}
// the model a running skill session uses (its own meta)
export function makerNowLine(meta) {
  if (!meta || !meta.modelLabel) return '';
  return t('skills.smith.makerNow', { model: meta.effort ? `${meta.modelLabel} · ${t('skills.smith.effort', { effort: meta.effort })}` : meta.modelLabel });
}

export class SkillSmithUI {
  // openSession(id): show that session; celebrate(level, title, opts), quest(glyph, text, color), toast(text, color),
  // sfx: the page's; off: a replay (nothing opens)
  constructor({ openSession, celebrate, quest, toast, sfx, off = false }) {
    Object.assign(this, { openSession, celebrate, quest, toast, sfx, off });
    this.root = el('div', 'sm');
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', t('skills.smith.question'));
    document.body.appendChild(this.root);
    // the way back after "close": a button at the bottom of the screen while the session waits
    this.reopenBtn = button('sm-reopen', `🃏 ${t('skills.smith.reopen')}`, () => this.sessionId && this.open(this.sessionId));
    markCard(this.reopenBtn);
    this.reopenBtn.hidden = true;
    document.body.appendChild(this.reopenBtn);
    this.sessionId = null; // the session the screen is for
    this.shown = new Set(); // review ids already opened by themselves
    this.data = null;
    this.ui = {};
    this.busy = false;
    this.root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        this.close();
      }
    });
  }

  get isOpen() {
    return !this.root.hidden;
  }

  // the session on screen changed (main.js onSessionChange)
  sync(meta) {
    const waiting = meta && meta.kind === 'skill' && meta.skill && meta.skill.state === 'review' && meta.skill.reviewId;
    if (!waiting) {
      if (this.sessionId && (!meta || meta.id !== this.sessionId || meta.kind !== 'skill' || (meta.skill && meta.skill.state !== 'review'))) this.close(true);
      return;
    }
    // (coming back to the session opens it again; while you stay, "close" keeps it closed)
    const fresh = this.sessionId !== meta.id;
    this.sessionId = meta.id;
    this.reopenBtn.hidden = this.isOpen;
    if (this.off || (!fresh && this.shown.has(meta.skill.reviewId))) return;
    this.shown.add(meta.skill.reviewId);
    this.open(meta.id);
  }

  async open(sessionId) {
    this.sessionId = sessionId;
    this.ui = { place: null, replace: null, confirm: false, asking: false, askText: '', cancelling: false, error: '' };
    this.data = null;
    this.root.hidden = false;
    this.reopenBtn.hidden = true;
    this.render();
    if (this.sfx && this.sfx.scroll) this.sfx.scroll('equip');
    await this.load();
  }

  async load() {
    const id = this.sessionId;
    try {
      const d = await api('GET', `/api/skills/review?session=${encodeURIComponent(id)}`);
      if (id !== this.sessionId) return;
      this.data = d;
      if (this.ui.place == null) this.ui.place = d.place === 'home' ? 'home' : 'repo';
      if (this.ui.replace == null) this.ui.replace = d.mode === 'fix';
    } catch (err) {
      this.data = { error: err.message };
    }
    this.render();
  }

  // gone: the session is not waiting any more (it works again, or the page left it)
  close(gone = false) {
    this.root.hidden = true;
    this.root.textContent = '';
    this.data = null;
    if (gone) {
      this.sessionId = null;
      this.reopenBtn.hidden = true;
    } else this.reopenBtn.hidden = !this.sessionId;
  }

  // skill.installed (every page hears it): the card joins the deck
  installed(ev, focusId) {
    if (ev?.sessionId && ev.sessionId === this.sessionId) this.close(true);
    if (!ev || (focusId !== ev.sessionId && focusId !== ev.parent)) return;
    const plus = ev.mode === 'fix' && ev.plus > 0;
    const kind = document.documentElement.hasAttribute('data-tavern') ? 'card' : 'level';
    if (this.celebrate) this.celebrate(3, plus ? `+${ev.plus} UPGRADE!` : 'NEW CARD!', { kind, color: '#ffe14f', sub: plus ? t('skills.smith.plusCard', { name: ev.name, plus: ev.plus }) : t('skills.smith.newCard', { name: ev.name }) });
    if (this.quest) this.quest(skillGlyph(ev.look && ev.look.icon), plus ? t('skills.smith.plusCard', { name: ev.name, plus: ev.plus }) : t('skills.smith.newCard', { name: ev.name }), '#ffe14f');
    // the skill session is deleted right after (server/skills/smith.js install): a page on it goes to its parent now,
    // before session.removed would send it to the first session in the list
    if (ev.removed && this.quest) this.quest('×', t('skills.smith.removed', { name: ev.name }), '#8b949e');
    if (ev.removed && !this.off && focusId === ev.sessionId && ev.parent && this.openSession) this.openSession(ev.parent);
  }

  // ── answers ──
  async send(body) {
    if (this.busy) return null;
    this.busy = true;
    this.ui.error = '';
    this.root.classList.add('busy');
    try {
      return await api('POST', '/api/skills/review', { session: this.sessionId, ...body });
    } catch (err) {
      this.ui.error = err.message;
      this.render();
      return null;
    } finally {
      this.busy = false;
      this.root.classList.remove('busy');
    }
  }

  async install() {
    const d = this.data;
    const r = await this.send({ action: 'install', place: this.ui.place, replace: !!this.ui.replace, confirm: !!this.ui.confirm });
    if (!r) return;
    if (r.needConfirm) {
      d.places.repo.prohibited = r.prohibited || d.places.repo.prohibited;
      this.ui.error = t('skills.smith.prohibited');
      this.render();
      return;
    }
    const parent = d.parent;
    if (this.toast) this.toast(t('skills.smith.installed', { name: d.name }), '#ffe14f');
    this.close(true);
    if (parent && this.openSession) this.openSession(parent);
  }

  async test() {
    this.ui.testing = true;
    this.render();
    const r = await this.send({ action: 'test' });
    this.ui.testing = false;
    if (r && this.data) this.data.testRun = r;
    this.render();
  }

  async ask() {
    const text = String(this.ui.askText || '').trim();
    if (!text) return;
    const r = await this.send({ action: 'ask', text });
    if (r) this.close(true); // the session works again; the review comes back after its turn
  }

  async cancel(candidate) {
    const r = await this.send({ action: 'cancel', candidate });
    if (!r) return;
    const parent = this.data && this.data.parent;
    if (this.toast) this.toast(t('skills.smith.cancelled'), '#8b949e');
    this.close(true);
    if (parent && this.openSession) this.openSession(parent);
  }

  // ── drawing ──
  render() {
    const root = this.root;
    root.textContent = '';
    const card = el('div', 'sm-card');
    root.appendChild(card);
    const d = this.data;
    const head = el('div', 'sm-head');
    head.appendChild(markCard(el('b', 'sm-title', d && d.mode === 'fix' ? t('skills.smith.title.fix') : t('skills.smith.title.make'))));
    head.appendChild(el('span', 'sm-q', t('skills.smith.question')));
    head.appendChild(button('sm-x', '×', () => this.close()));
    head.lastChild.title = t('skills.smith.close');
    head.lastChild.setAttribute('aria-label', t('skills.smith.close'));
    card.appendChild(head);
    const body = el('div', 'sm-body');
    card.appendChild(body);
    if (!d) {
      body.appendChild(el('p', 'sm-note', t('skills.smith.loading')));
      return;
    }
    if (d.error) {
      body.appendChild(el('p', 'sm-err', d.error));
      return;
    }
    if (d.running) {
      body.appendChild(el('p', 'sm-note', t('skills.smith.running')));
      return;
    }
    // the card
    const look = (d.skill && d.skill.look) || { icon: '🃏', color: '#ffe14f' };
    const top = el('div', 'sm-top');
    top.style.setProperty('--sk', look.color || '#ffe14f');
    top.appendChild(el('i', 'sm-icon', skillGlyph(look.icon)));
    const who = el('div', 'sm-who');
    who.appendChild(el('b', 'sm-name', d.name));
    if (d.skill && d.skill.description) who.appendChild(el('p', 'sm-desc', d.skill.description));
    if (d.candidate) who.appendChild(el('small', 'sm-from', t('skills.smith.from', { title: d.candidate.title || d.candidate.name })));
    top.appendChild(who);
    body.appendChild(top);
    // problems
    if ((d.problems || []).length) {
      const box = el('div', 'sm-problems');
      box.appendChild(el('p', 'sm-bad', t('skills.smith.blocked')));
      const ul = el('ul');
      for (const p of d.problems) ul.appendChild(el('li', '', `⚠ ${t(p.key, p.vars || {})}`));
      box.appendChild(ul);
      body.appendChild(box);
    }
    // where it goes
    const place = el('fieldset', 'sm-place');
    place.appendChild(el('legend', '', t('skills.smith.place')));
    for (const k of ['repo', 'home']) {
      const p = d.places[k];
      const row = el('label', `sm-radio${this.ui.place === k ? ' on' : ''}`);
      const r = el('input');
      r.type = 'radio';
      r.name = 'sm-place';
      r.checked = this.ui.place === k;
      r.addEventListener('change', () => {
        this.ui.place = k;
        this.ui.confirm = false;
        this.render();
      });
      row.appendChild(r);
      const txt = el('span', 'sm-radio-txt');
      txt.appendChild(el('b', '', t(`skills.smith.place.${k}`)));
      txt.appendChild(el('code', '', p.rel));
      if (p.exists) txt.appendChild(el('small', 'sm-warn', `⚠ ${t('skills.smith.exists')}`));
      row.appendChild(txt);
      place.appendChild(row);
    }
    const here = d.places[this.ui.place] || {};
    if (here.exists) {
      const lab = el('label', 'sm-check');
      const c = el('input');
      c.type = 'checkbox';
      c.checked = !!this.ui.replace;
      c.addEventListener('change', () => (this.ui.replace = c.checked));
      lab.appendChild(c);
      lab.appendChild(el('span', '', t('skills.smith.replace')));
      place.appendChild(lab);
    }
    if (this.ui.place === 'repo' && (here.prohibited || []).length) {
      const box = el('div', 'sm-prohibited');
      box.appendChild(el('p', '', `☣ ${t('skills.smith.prohibited')}`));
      const ul = el('ul');
      for (const h of here.prohibited) ul.appendChild(el('li', '', h.text));
      box.appendChild(ul);
      const lab = el('label', 'sm-check');
      const c = el('input');
      c.type = 'checkbox';
      c.checked = !!this.ui.confirm;
      c.addEventListener('change', () => {
        this.ui.confirm = c.checked;
        this.render();
      });
      lab.appendChild(c);
      lab.appendChild(el('span', '', t('skills.smith.prohibitedGo')));
      box.appendChild(lab);
      place.appendChild(box);
    }
    body.appendChild(place);
    // the checks
    const checks = el('div', 'sm-checks');
    checks.appendChild(el('small', 'sm-label', t('skills.smith.checks')));
    const row = el('div', 'sm-check-row');
    for (const c of d.checks || []) row.appendChild(el('span', `sm-chk ${c.ok ? 'ok' : 'bad'}`, `${c.ok ? '✓' : '✗'} ${t(`skills.smith.check.${c.id}`)}`));
    checks.appendChild(row);
    for (const n of d.notes || []) checks.appendChild(el('small', 'sm-note', `· ${t(n)}`));
    body.appendChild(checks);
    // the tests
    if ((d.tests || []).length) {
      const box = el('div', 'sm-tests');
      box.appendChild(el('small', 'sm-label', t('skills.smith.tests')));
      const results = (d.testRun && d.testRun.results) || [];
      d.tests.forEach((tst, i) => {
        const r = results[i] && results[i].command === tst.command ? results[i] : null;
        const item = el('div', `sm-test${r ? (r.ok ? ' ok' : ' bad') : ''}`);
        item.appendChild(el('code', 'sm-cmd', `$ ${tst.command}`));
        let line = t('skills.smith.test.none');
        if (r && r.skipped) line = t(`skills.smith.test.skipped.${r.skipped}`, { rule: r.rule || '' });
        else if (r) line = `${r.found ? t('skills.smith.test.found', { expect: tst.expect || '—' }) : t('skills.smith.test.notFound', { expect: tst.expect || '—' })}${r.ok || r.exit === '0' ? '' : ` · ${t('skills.smith.test.failed', { exit: r.exit ?? '?' })}`} · ${t('skills.smith.test.time', { s: ((r.ms || 0) / 1000).toFixed(1) })}`;
        item.appendChild(el('small', 'sm-res', line));
        if (r && r.output) {
          const det = el('details', 'sm-out');
          det.appendChild(el('summary', '', t('skills.smith.output')));
          det.appendChild(el('pre', '', r.output));
          item.appendChild(det);
        }
        box.appendChild(item);
      });
      box.appendChild(button('chip mini sm-test-btn', this.ui.testing ? t('skills.smith.test.running') : t(results.length ? 'skills.smith.test.again' : 'skills.smith.test.run'), () => this.test()));
      if (this.ui.testing) box.lastChild.disabled = true;
      body.appendChild(box);
    }
    // the files
    const files = el('div', 'sm-files');
    files.appendChild(el('small', 'sm-label', t('skills.smith.files')));
    const md = el('details', 'sm-file');
    md.open = true;
    md.appendChild(el('summary', '', `SKILL.md · ${t('skills.smith.lines', { n: (d.text || '').split('\n').length })}`));
    md.appendChild(el('pre', 'sm-pre', d.text || ''));
    files.appendChild(md);
    for (const f of d.files || []) {
      if (f.path === 'SKILL.md') continue;
      const det = el('details', 'sm-file');
      det.appendChild(el('summary', '', `${f.path} · ${f.lines ? t('skills.smith.lines', { n: f.lines }) : `${f.size} B`}`));
      if (f.text) det.appendChild(el('pre', 'sm-pre', f.text));
      files.appendChild(det);
    }
    body.appendChild(files);
    // ask for changes / cancel: their own small panels
    if (this.ui.asking) {
      const box = el('div', 'sm-ask');
      const ta = el('textarea', 'sm-ask-text');
      ta.rows = 3;
      ta.placeholder = t('skills.smith.askPlaceholder');
      ta.value = this.ui.askText || '';
      ta.addEventListener('input', () => (this.ui.askText = ta.value));
      box.appendChild(ta);
      const acts = el('div', 'sm-acts');
      acts.appendChild(button('chip go', t('skills.smith.askSend'), () => this.ask()));
      acts.appendChild(button('chip', t('skills.smith.back'), () => ((this.ui.asking = false), this.render())));
      box.appendChild(acts);
      body.appendChild(box);
      setTimeout(() => ta.focus({ preventScroll: false }), 30);
    }
    if (this.ui.cancelling) {
      const box = el('div', 'sm-cancel');
      box.appendChild(el('p', '', d.candidate ? t('skills.smith.cancelQ') : t('skills.smith.cancel.fixQ')));
      const acts = el('div', 'sm-acts');
      if (d.candidate) {
        acts.appendChild(button('chip', t('skills.smith.cancel.new'), () => this.cancel('new')));
        acts.appendChild(button('chip danger', t('skills.smith.cancel.declined'), () => this.cancel('declined')));
      } else acts.appendChild(button('chip danger', t('skills.smith.cancel.go'), () => this.cancel('new')));
      acts.appendChild(button('chip', t('skills.smith.back'), () => ((this.ui.cancelling = false), this.render())));
      box.appendChild(acts);
      body.appendChild(box);
    }
    if (this.ui.error) body.appendChild(el('p', 'sm-err', this.ui.error));
    // the answers
    const foot = el('div', 'sm-foot');
    const blocked = (d.problems || []).length > 0 || (this.ui.place === 'repo' && (here.prohibited || []).length && !this.ui.confirm) || (here.exists && !this.ui.replace);
    const go = button('chip go sm-install', `🃏 ${t('skills.smith.install')}`, () => this.install());
    markCard(go);
    go.disabled = !!blocked;
    foot.appendChild(go);
    foot.appendChild(button(`chip${this.ui.asking ? ' on' : ''}`, t('skills.smith.ask'), () => ((this.ui.asking = !this.ui.asking), (this.ui.cancelling = false), this.render())));
    foot.appendChild(button(`chip${this.ui.cancelling ? ' on' : ''}`, t('skills.smith.cancel'), () => ((this.ui.cancelling = !this.ui.cancelling), (this.ui.asking = false), this.render())));
    card.appendChild(foot);
  }
}
