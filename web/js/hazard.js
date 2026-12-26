// The prohibition warning (server/approvals.js: an approval.request with `prohibited`). It is not a BOSS:
// a full-screen alarm with the biohazard sign, yellow-and-black bands and a red screen, no monster, no game
// words and no rewards. It shows the prohibition's words, what matched (where in the command, or which file),
// the AI's reason and, for a built-in prohibition, the change; for the app's key files (builtin:keys, prohibited.hidden)
// only that nothing of the file is shown. Three choices, each decided by holding it for
// two seconds (the bar fills while it is held): allow this once, fix the prohibition (an editor in place; after
// saving, the server checks the waiting operation again: it goes through when it no longer matches, or the
// warning comes back with the new match), stop. There is no ALWAYS.
// Reduced motion (the OS setting or FX: CALM): the bands, the red pulse and the sign stand still; the colours,
// the sound and the words stay. Rationale: docs/internal/sound-and-effects.md (警告の場面).

import { api } from './api.js';
import { t } from './i18n.js';
import { prohibitionForm } from './prohibit-form.js';

const HOLD_MS = 2000;
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// the biohazard sign: three crescents open to the outside, a broken ring, a hole in the middle (drawn, so it
// looks the same on every device; an emoji does not)
const SIGN = `<svg class="hz-sign" viewBox="0 0 100 100" aria-hidden="true"><defs><mask id="hz-bio-cut"><rect width="100" height="100" fill="#fff"/>
<circle cx="50" cy="25" r="14" fill="#000"/><circle cx="71.65" cy="62.5" r="14" fill="#000"/><circle cx="28.35" cy="62.5" r="14" fill="#000"/>
<circle cx="50" cy="50" r="6.5" fill="#000"/>
<line x1="50" y1="50" x2="50" y2="37" stroke="#000" stroke-width="2.4"/><line x1="50" y1="50" x2="61.3" y2="56.5" stroke="#000" stroke-width="2.4"/><line x1="50" y1="50" x2="38.7" y2="56.5" stroke="#000" stroke-width="2.4"/>
</mask></defs><g mask="url(#hz-bio-cut)" fill="currentColor"><circle cx="50" cy="32" r="20"/><circle cx="65.59" cy="59" r="20"/><circle cx="34.41" cy="59" r="20"/>
<circle cx="50" cy="50" r="17" fill="none" stroke="currentColor" stroke-width="4.5"/></g></svg>`;

export class Hazard {
  // sfx: hazard() / hazardStop(); quest(glyph, text, color): a LOG line; calm(): reduced motion;
  // sessionId(): the session the warning belongs to (its rules API)
  constructor({ sfx, quest, calm, sessionId, toast }) {
    Object.assign(this, { sfx, quest, calm, sessionId, toast });
    this.root = el('div', 'hazard');
    this.root.hidden = true;
    this.root.setAttribute('role', 'alertdialog');
    this.root.setAttribute('aria-modal', 'true');
    document.body.appendChild(this.root);
    this.active = null;
    this.queue = [];
    this.mode = 'warn';
    this.hold = null;
    this.alarm = null;
    // a held key decides like a held button; Esc only says how to choose
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.isOpen || e.isComposing || document.querySelector('dialog[open]')) return;
        const b = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.hz-btn') : null;
        if ((e.key === 'Enter' || e.key === ' ') && b && this.root.contains(b)) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) this.startHold(b);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (this.mode !== 'warn') this.render();
          else this.flashHint();
        } else if (e.key === 'Enter' && this.mode === 'warn') {
          e.preventDefault();
          e.stopPropagation();
          this.flashHint();
        }
      },
      true,
    );
    window.addEventListener(
      'keyup',
      (e) => {
        if (this.isOpen && (e.key === 'Enter' || e.key === ' ')) this.cancelHold();
      },
      true,
    );
  }

  get isOpen() {
    return !this.root.hidden;
  }

  // the session the open warning belongs to: its id is "<session>:<tool call>"
  sid() {
    const m = this.active && /^([a-f0-9]{6,32}):/.exec(String(this.active.id));
    return m ? m[1] : this.sessionId && this.sessionId();
  }

  // a warning (or the same one again with new matches: ev.again)
  open(ev) {
    if (this.active && this.active.id === ev.id) {
      this.active = ev;
      this.mode = 'warn';
      this.render();
      return;
    }
    if (this.active) {
      if (!this.queue.some((q) => q.id === ev.id)) this.queue.push(ev);
      else this.queue = this.queue.map((q) => (q.id === ev.id ? ev : q));
      this.updateQueue();
      return;
    }
    this.active = ev;
    this.mode = 'warn';
    this.root.hidden = false;
    this.root.classList.toggle('hz-still', !!(this.calm && this.calm()));
    this.render();
    this.startAlarm();
    if (this.quest) this.quest('☣', `${t('rules.hz.title')} · ${this.firstText(ev)}`, '#ffd400');
  }

  // the server says it is over (answered here, elsewhere, by the turn's end, or let through after a fix)
  resolved(ev) {
    this.queue = this.queue.filter((q) => q.id !== ev.id);
    if (!this.active || this.active.id !== ev.id) return this.updateQueue();
    const how = ev.prohibited;
    if (how === 'fixed' && this.toast) this.toast(t('rules.hz.passed'), '#7ee787');
    if (how === 'userApplied' && this.toast) this.toast(t('rules.hz.userApplied'), '#7ee787');
    if (how === 'gmOnce' && this.toast) this.toast(t('rules.hz.gmOnce'), '#ffd400');
    if (how === 'gmStopped' && this.toast) this.toast(t('rules.hz.gmStopped'), '#7fd8ff');
    if (this.quest && (how === 'gmOnce' || how === 'gmStopped')) {
      this.quest('☣', t(how === 'gmOnce' ? 'rules.hz.gmOnceLog' : 'rules.hz.gmStoppedLog', { what: this.firstText(this.active) }), how === 'gmOnce' ? '#ffd400' : '#7fd8ff');
    }
    this.next();
  }

  // you switched to another session: the warning keeps waiting there
  hide() {
    this.stopAlarm();
    this.cancelHold();
    this.active = null;
    this.queue = [];
    this.root.hidden = true;
  }

  closeAll() {
    this.hide();
  }

  next() {
    this.stopAlarm();
    this.cancelHold();
    this.active = null;
    this.root.hidden = true;
    const n = this.queue.shift();
    if (n) setTimeout(() => !this.active && this.open(n), 250);
  }

  firstText(ev) {
    const h = ev.prohibited && ev.prohibited.hits && ev.prohibited.hits[0];
    return h ? this.ruleText(h) : '';
  }
  ruleText(h) {
    return h.builtin ? t(`rules.builtin.${h.id.replace('builtin:', '')}`) : h.text;
  }

  // ── the alarm: the 3 + 2 pulses, again every 5 s, quieter after two rounds, silent after 30 s ──
  startAlarm() {
    this.stopAlarm();
    let round = 0;
    const ring = () => {
      if (!this.isOpen) return;
      if (this.sfx && this.sfx.hazard) this.sfx.hazard(round);
      round++;
      if (round * 5000 < 30000) this.alarm = setTimeout(ring, 5000);
    };
    ring();
  }
  stopAlarm() {
    clearTimeout(this.alarm);
    this.alarm = null;
  }

  // ── drawing ──
  render() {
    const ev = this.active;
    if (!ev) return;
    const w = ev.prohibited || {};
    this.root.innerHTML = '';
    this.root.appendChild(el('div', 'hz-red'));
    const card = el('div', 'hz-card');
    card.appendChild(el('div', 'hz-band'));
    const head = el('div', 'hz-head');
    head.insertAdjacentHTML('beforeend', SIGN);
    const title = el('div', 'hz-titles');
    title.appendChild(el('b', 'hz-title', t('rules.hz.title')));
    title.appendChild(el('span', 'hz-sub', this.mode === 'warn' ? t(w.outcome ? 'rules.hz.outcomeSub' : 'rules.hz.sub') : this.mode === 'edit' ? t('rules.ed.title') : t('rules.ed.proposalTitle')));
    head.appendChild(title);
    this.queueEl = el('span', 'hz-queue');
    head.appendChild(this.queueEl);
    card.appendChild(head);
    const body = el('div', 'hz-body');
    card.appendChild(body);
    card.appendChild(el('div', 'hz-band'));
    const actions = el('div', 'hz-actions');
    card.appendChild(actions);
    this.root.appendChild(card);
    if (this.mode === 'edit') this.renderEditor(body, actions, w);
    else if (this.mode === 'proposal') this.renderProposal(body, actions, w);
    else this.renderWarning(body, actions, ev, w);
    this.updateQueue();
    body.scrollTop = 0;
  }

  updateQueue() {
    if (this.queueEl) this.queueEl.textContent = this.queue.length ? t('rules.hz.more', { n: this.queue.length }) : '';
  }

  renderWarning(body, actions, ev, w) {
    const hits = Array.isArray(w.hits) ? w.hits : [];
    for (const h of hits) {
      const r = el('div', `hz-rule${h.builtin ? ' builtin' : ''}`);
      r.appendChild(el('p', 'hz-text', this.ruleText(h)));
      const meta = [];
      if (h.builtin) meta.push(t('rules.hz.builtin'));
      const item = (w.items || []).find((i) => i.id === h.id);
      if (item && item.source && item.source.file) meta.push(t('rules.hz.source', { source: `${item.source.file}${item.source.line ? `:${item.source.line}` : ''}` }));
      meta.push(t(h.kind === 'path' ? 'rules.hz.byPath' : 'rules.hz.byCommand', { shape: h.pattern }));
      r.appendChild(el('small', 'hz-meta', meta.join(' · ')));
      body.appendChild(r);
    }
    // a change a command already made (server/outcome.js): the protected files it changed, the command, the diff; the
    // answers put the files back or keep them this once
    if (w.outcome) {
      this.renderOutcome(body, actions, ev, w, hits);
      return;
    }
    // what matched
    body.appendChild(el('h4', 'hz-h', t('rules.hz.part')));
    const command = ev.tool === 'run_command' || w.kind === 'command' ? String(ev.target || '') : '';
    if (command) {
      const pre = el('pre', 'hz-cmd');
      const marks = hits.map((h) => (h.unit && h.unit.text ? h.unit.text : h.pattern)).filter(Boolean);
      this.highlight(pre, `$ ${command}`, marks);
      body.appendChild(pre);
    } else {
      const list = el('div', 'hz-paths');
      for (const h of hits) if (h.path) list.appendChild(el('code', '', h.path));
      if (!list.children.length) list.appendChild(el('code', '', String(ev.target || '')));
      body.appendChild(list);
    }
    for (const h of hits) {
      if (!h.unit) continue;
      const via = h.unit.via ? t('rules.hz.via', { via: h.unit.via }) : '';
      const note = h.opaque ? t('rules.hz.opaque', { via: h.unit.via || '—' }) : via;
      if (note) body.appendChild(el('small', 'hz-via', note));
    }
    // the AI's reason
    body.appendChild(el('h4', 'hz-h', t('rules.hz.why')));
    body.appendChild(el('p', `hz-why${w.why ? '' : ' none'}`, w.why || t('rules.hz.noWhy')));
    // a built-in prohibition: the change (a key file: never its text, the server sends none)
    if (w.hidden) {
      if (command) {
        body.appendChild(el('h4', 'hz-h', t('rules.hz.cmdFull')));
        const pre = el('pre', 'hz-diff');
        pre.textContent = `$ ${command}`;
        body.appendChild(pre);
      }
      body.appendChild(el('p', 'hz-hidden', t('rules.hz.hidden')));
    } else if (w.builtin) {
      body.appendChild(el('h4', 'hz-h', command ? t('rules.hz.cmdFull') : t('rules.hz.diff')));
      const pre = el('pre', 'hz-diff');
      for (const line of String(command ? `$ ${command}` : w.diff || ev.preview || '').split('\n')) {
        const s = el('span', /^\+/.test(line) ? 'add' : /^-/.test(line) ? 'del' : /^…/.test(line) ? 'gap' : '', `${line}\n`);
        pre.appendChild(s);
      }
      body.appendChild(pre);
    }
    const who = [ev.worker && ev.worker.label ? ev.worker.label : '', ev.note && !w.why ? ev.note : ''].filter(Boolean).join(' · ');
    if (who) body.appendChild(el('small', 'hz-who', t('rules.hz.who', { who })));
    if (w.error) body.appendChild(el('p', 'hz-error', t('rules.hz.error', { error: w.error })));
    // built-in items the user turned off in this repository (GRIMOIRE → RULES): said plainly, every time
    if (Array.isArray(w.builtinsOff) && w.builtinsOff.length) body.appendChild(el('p', 'hz-builtin-off', t('rules.hz.builtinsOff', { list: w.builtinsOff.map((id) => t(`rules.builtin.${id.replace('builtin:', '')}`)).join(' / ') })));
    this.hint = el('p', 'hz-hint', t('rules.hz.holdHint'));
    body.appendChild(this.hint);
    // the three choices
    const userHit = hits.find((h) => !h.builtin && (w.items || []).some((i) => i.id === h.id));
    const fixKind = userHit ? 'edit' : w.proposal ? 'proposal' : null;
    actions.appendChild(this.holdButton('allow', t('rules.hz.allow'), () => this.answer('allow')));
    actions.appendChild(this.holdButton('fix', fixKind === 'proposal' ? t('rules.hz.fixProposal') : t('rules.hz.fix'), () => this.openEditor(fixKind, userHit), fixKind ? null : t('rules.hz.fixNo')));
    actions.appendChild(this.holdButton('stop', t('rules.hz.stop'), () => this.answer('deny')));
    setTimeout(() => {
      const stop = actions.querySelector('.hz-btn.hz-stop');
      if (stop && this.isOpen) stop.focus({ preventScroll: true });
    }, 60);
  }

  renderOutcome(body, actions, ev, w, hits) {
    const o = w.outcome || {};
    body.appendChild(el('h4', 'hz-h', t('rules.hz.outcomeFiles')));
    const list = el('div', 'hz-paths');
    for (const f of Array.isArray(o.files) ? o.files : []) list.appendChild(el('code', '', f));
    body.appendChild(list);
    if (o.command) {
      body.appendChild(el('h4', 'hz-h', t('rules.hz.outcomeCmd')));
      const pre = el('pre', 'hz-cmd');
      pre.textContent = `$ ${o.command}`;
      body.appendChild(pre);
    }
    if (w.hidden) body.appendChild(el('p', 'hz-hidden', t('rules.hz.hidden')));
    else if (w.diff) {
      body.appendChild(el('h4', 'hz-h', t('rules.hz.diff')));
      const pre = el('pre', 'hz-diff');
      for (const line of String(w.diff).split('\n')) pre.appendChild(el('span', /^\+/.test(line) ? 'add' : /^-/.test(line) ? 'del' : /^(…|──)/.test(line) ? 'gap' : '', `${line}\n`));
      body.appendChild(pre);
    }
    if (w.error) body.appendChild(el('p', 'hz-error', t('rules.hz.error', { error: w.error })));
    this.hint = el('p', 'hz-hint', t('rules.hz.holdHint'));
    body.appendChild(this.hint);
    const userHit = hits.find((h) => !h.builtin && (w.items || []).some((i) => i.id === h.id));
    actions.appendChild(this.holdButton('allow', t('rules.hz.outcomeKeep'), () => this.answer('allow')));
    actions.appendChild(this.holdButton('fix', t('rules.hz.fix'), () => this.openEditor('edit', userHit), userHit ? null : t('rules.hz.fixNo')));
    actions.appendChild(this.holdButton('stop', t('rules.hz.outcomeRestore'), () => this.answer('deny')));
    setTimeout(() => {
      const stop = actions.querySelector('.hz-btn.hz-stop');
      if (stop && this.isOpen) stop.focus({ preventScroll: true });
    }, 60);
  }

  // the command with the matched parts marked (each part's first appearance)
  highlight(pre, text, marks) {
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

  holdButton(kind, label, done, disabled = null) {
    const b = el('button', `hz-btn hz-${kind}`); // (hz- prefix: the app's own .stop is the STOP button)
    b.type = 'button';
    b.appendChild(el('i', 'hz-fill'));
    b.appendChild(el('b', '', label));
    b.appendChild(el('small', '', disabled || t('rules.hz.hold')));
    if (disabled) {
      b.disabled = true;
      b.setAttribute('aria-disabled', 'true');
      return b;
    }
    b._done = done;
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.startHold(b);
    });
    for (const n of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(n, () => this.cancelHold());
    b.addEventListener('click', (e) => e.preventDefault());
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    return b;
  }

  startHold(b) {
    if (!b || b.disabled || this.hold) return;
    const fill = b.querySelector('.hz-fill');
    const start = performance.now();
    b.classList.add('holding');
    let lastTick = -1;
    const tick = () => {
      if (!this.hold || this.hold.b !== b) return;
      const k = Math.min(1, (performance.now() - start) / HOLD_MS);
      fill.style.transform = `scaleX(${k})`;
      const step = Math.floor(k * 8);
      if (step !== lastTick) {
        lastTick = step;
        if (this.sfx && this.sfx.tick && step > 0) this.sfx.tick();
      }
      if (k >= 1) {
        this.hold = null;
        b.classList.remove('holding');
        b._done();
        return;
      }
      this.hold.raf = requestAnimationFrame(tick);
    };
    this.hold = { b, raf: requestAnimationFrame(tick) };
  }

  cancelHold() {
    if (!this.hold) return;
    cancelAnimationFrame(this.hold.raf);
    const { b } = this.hold;
    this.hold = null;
    b.classList.remove('holding');
    const fill = b.querySelector('.hz-fill');
    if (fill) fill.style.transform = 'scaleX(0)';
  }

  flashHint() {
    if (!this.hint) return;
    this.hint.classList.remove('flash');
    void this.hint.offsetWidth;
    this.hint.classList.add('flash');
  }

  async answer(decision) {
    const ev = this.active;
    if (!ev) return;
    api('POST', '/api/approval', { id: ev.id, decision }).catch(() => {});
    // a change a command already made (server/outcome.js): "deny" puts the files back, "allow" keeps them this once
    const done = ev.prohibited && ev.prohibited.outcome ? (decision === 'deny' ? 'rules.hz.restoredLog' : 'rules.hz.keptLog') : decision === 'deny' ? 'rules.hz.stopped' : 'rules.hz.allowed';
    if (this.quest) this.quest('☣', t(done, { what: this.firstText(ev) }), decision === 'deny' ? '#7fd8ff' : '#ffd400');
    if (this.sfx && this.sfx.hazardDone) this.sfx.hazardDone(decision);
    this.next();
  }

  // ── fixing the prohibition in place ──
  openEditor(kind, hit) {
    if (kind === 'proposal') {
      this.mode = 'proposal';
      this.render();
      return;
    }
    const w = this.active.prohibited || {};
    this.editing = (w.items || []).find((i) => i.id === (hit && hit.id)) || null;
    if (!this.editing) return;
    this.mode = 'edit';
    this.render();
  }

  renderEditor(body, actions, w) {
    const it = this.editing;
    // the shared editor (web/js/prohibit-form.js): does the draft still match the waiting operation?
    const form = prohibitionForm({ item: it, sessionId: this.sid(), approvalId: this.active && this.active.id, show: { enabled: true, examples: false, gm: true } });
    body.appendChild(form.el);
    const draft = form.draft;
    const save = async (patch) => {
      try {
        // (approvalId: the server edits the list of the folder this warning came from; GameMaster's is a user folder)
        await api('PUT', `/api/sessions/${this.sid()}/prohibitions/${encodeURIComponent(it.id)}`, { item: { ...draft(), ...patch }, approvalId: this.active && this.active.id });
        if (this.quest) this.quest('☣', t('rules.hz.fixedLog', { what: draft().text || it.text }), '#7ee787');
        // the server checks the waiting operation again: approval.resolved (it went through) or the warning again
      } catch (err) {
        form.fail(err.message);
      }
    };
    const plainBtn = (cls, label, fn) => {
      const b = el('button', `hz-plain ${cls}`, label);
      b.type = 'button';
      b.addEventListener('click', fn);
      actions.appendChild(b);
    };
    plainBtn('save', t('rules.ed.save'), () => save({}));
    plainBtn('disable', t('rules.ed.disable'), () => save({ enabled: false }));
    plainBtn('remove', t('rules.ed.remove'), async () => {
      if (!confirm(t('rules.ed.removeConfirm', { text: it.text }))) return;
      try {
        await api('DELETE', `/api/sessions/${this.sid()}/prohibitions/${encodeURIComponent(it.id)}${this.active ? `?approval=${encodeURIComponent(this.active.id)}` : ''}`);
      } catch (err) {
        form.fail(err.message);
      }
    });
    plainBtn('back', t('rules.ed.back'), () => {
      this.mode = 'warn';
      this.render();
    });
    actions.classList.add('plain');
    setTimeout(() => form.focus(), 60);
  }

  // the AI's change to the prohibitions file, edited by you and saved as yours (the AI's own write is not made)
  renderProposal(body, actions, w) {
    body.appendChild(el('p', 'hz-help', t('rules.ed.proposalHelp')));
    const a = el('textarea', 'hz-json');
    a.rows = 14;
    a.spellcheck = false;
    a.value = w.proposal || '';
    body.appendChild(a);
    const status = el('p', 'hz-test');
    body.appendChild(status);
    const btn = (cls, label, fn) => {
      const b = el('button', `hz-plain ${cls}`, label);
      b.type = 'button';
      b.addEventListener('click', fn);
      actions.appendChild(b);
    };
    btn('save', t('rules.ed.saveMine'), async () => {
      try {
        await api('PUT', `/api/sessions/${this.sid()}/prohibitions/file`, { text: a.value, approvalId: this.active && this.active.id });
      } catch (err) {
        status.textContent = t('rules.ed.failed', { error: err.message });
        status.className = 'hz-test hit';
      }
    });
    btn('back', t('rules.ed.back'), () => {
      this.mode = 'warn';
      this.render();
    });
    actions.classList.add('plain');
  }
}
