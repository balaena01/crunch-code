// GameMaster's settings screen (its tab's right-click or long press → "Settings…", web/js/gm.js). One screen that
// stays open, in four parts; each item has its name, a line saying what it does, and its switch:
//   how it wakes        wake on each session's end (wake.on) · wake whatever the usage limit (wake.overUsage)
//   how it tells you    how often it reports (notify.level: quiet / normal / all, the chosen one explained under it) ·
//                       no phone notices in these hours (notify.quiet: none, or from–to at any time) · what it told
//                       you in 7 days (its page opens in this screen: web/js/gm-review.js weekPanel)
//   work at set times   the daily report (morning: off, or its time) · the summary work (dream: off, or its time)
//   watching            CI after a push (ci.on; gh is asked first, its reason shows when it is missing)
// A change goes to the server at once (PATCH /api/gm) and "Saved" shows for a moment; the screen stays open. Esc or ×
// closes it (a click beside it does not). The server's answer paints the screen again (paint).
import { api } from './api.js';
import { t } from './i18n.js';
import { menuLine, weekPanel, kindName } from './gm-review.js';

const LEVELS = ['quiet', 'normal', 'all'];
const WAKE_MAX_CHOICES = [0, 10, 25, 50];
const QUIET_FIRST = { from: '23:00', to: '07:00' }; // the hours offered when the switch is turned on the first time
const SAVED_MS = 1600;

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class GmSettings {
  // deps: { hub, upsert(r), toast(text, colour?), colors: { red, mint }, tick() }
  constructor(deps) {
    Object.assign(this, deps);
    this.modal = el('div', 'modal gms-modal');
    this.modal.hidden = true;
    // Esc closes it wherever the focus is (a click beside the card leaves it on the page), and goes no further: not
    // to the page's own Esc (main.js)
    this.onKey = (e) => {
      if (e.key !== 'Escape' || this.modal.hidden) return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    };
    document.body.appendChild(this.modal);
    this.savedTimer = null;
    this.back = null; // the element that had the focus before it opened
  }

  get isOpen() {
    return !this.modal.hidden;
  }

  view() {
    const g = this.hub.gm();
    return g && g.gm ? g.gm : null;
  }

  open() {
    if (!this.view()) return;
    this.back = document.activeElement;
    this.build();
    this.modal.hidden = false;
    document.addEventListener('keydown', this.onKey, true);
    this.paint();
    this.closeBtn.focus();
  }

  close() {
    if (this.modal.hidden) return;
    this.modal.hidden = true;
    document.removeEventListener('keydown', this.onKey, true);
    clearTimeout(this.savedTimer);
    if (this.back && this.back.isConnected && this.back.focus) this.back.focus();
  }

  // ── the screen ──
  build() {
    this.modal.textContent = '';
    const card = el('div', 'modal-card gms-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'gms-title');
    const head = el('div', 'modal-head gms-head');
    const title = el('b', '', t('gmaster.set.title'));
    title.id = 'gms-title';
    this.savedEl = el('span', 'gms-saved');
    this.savedEl.setAttribute('role', 'status');
    this.savedEl.setAttribute('aria-live', 'polite');
    this.closeBtn = el('button', 'gms-close', '×');
    this.closeBtn.type = 'button';
    this.closeBtn.title = t('gmaster.set.close');
    this.closeBtn.setAttribute('aria-label', t('gmaster.set.close'));
    this.closeBtn.addEventListener('click', () => this.close());
    head.append(title, this.savedEl, this.closeBtn);
    card.appendChild(head);
    this.body = el('div', 'gms-body');
    card.appendChild(this.body);
    this.modal.appendChild(card);
    this.card = card;
    this.c = {}; // the controls, painted from the server's view
    this.buildBody();
  }

  buildBody() {
    const b = this.body;
    b.textContent = '';
    // 1. how it wakes
    this.part('wake');
    this.c.wake = this.switchRow('wake', (on) => this.send({ wake: { on } }));
    this.c.over = this.switchRow('over', (on) => this.send({ wake: { overUsage: on } }));
    // consecutive auto-wake cap (0 = unlimited, or 10 / 25 / 50; preserves other 1..50 values in gm.json)
    const wm = this.row('wakeMax', { wide: true });
    const wmSeg = el('div', 'seg gms-seg');
    wmSeg.setAttribute('role', 'radiogroup');
    wmSeg.setAttribute('aria-labelledby', wm.nameId);
    const wmBtns = WAKE_MAX_CHOICES.map((n) => {
      const label = n === 0 ? t('gmaster.set.wakeMax.unlimited') : t('gmaster.set.wakeMax.count', { n });
      const x = el('button', '', label);
      x.type = 'button';
      x.dataset.wakeMax = String(n);
      x.setAttribute('role', 'radio');
      x.addEventListener('click', () => {
        if (x.classList.contains('on')) return;
        this.paintWakeMax(n);
        this.send({ wake: { max: n } });
      });
      wmSeg.appendChild(x);
      return x;
    });
    const wmCustom = el('button', '', '');
    wmCustom.type = 'button';
    wmCustom.setAttribute('role', 'radio');
    wmCustom.hidden = true;
    wmSeg.appendChild(wmCustom);
    wm.ctl.appendChild(wmSeg);
    const wmHelp = el('p', 'gms-help');
    wm.root.appendChild(wmHelp);
    this.c.wakeMax = { btns: wmBtns, custom: wmCustom, help: wmHelp };
    // 2. how it tells you
    this.part('tell');
    const lv = this.row('level', { wide: true });
    const seg = el('div', 'seg gms-seg');
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-labelledby', lv.nameId);
    const btns = LEVELS.map((level) => {
      const x = el('button', '', t(`gmaster.level.${level}`));
      x.type = 'button';
      x.dataset.level = level;
      x.setAttribute('role', 'radio');
      x.addEventListener('click', () => {
        if (x.classList.contains('on')) return;
        this.paintLevel(level);
        this.send({ notify: { level } });
      });
      seg.appendChild(x);
      return x;
    });
    lv.ctl.appendChild(seg);
    const lvHelp = el('p', 'gms-help');
    lv.root.appendChild(lvHelp);
    this.c.level = { btns, help: lvHelp };
    // no phone notices in these hours: a switch (off: none) and the two times
    const q = this.row('quiet', { wide: true });
    const qSw = this.switchEl(q.nameId, (on) => {
      if (on) this.sendQuiet();
      else this.send({ notify: { quiet: null } });
    });
    q.ctl.appendChild(qSw);
    const times = el('div', 'gms-times');
    const from = this.timeEl(t('gmaster.set.quiet.from'), () => this.sendQuiet());
    const to = this.timeEl(t('gmaster.set.quiet.to'), () => this.sendQuiet());
    times.append(from.wrap, el('span', 'gms-dash', '〜'), to.wrap);
    q.root.appendChild(times);
    const qNote = el('p', 'gms-help');
    q.root.appendChild(qNote);
    this.c.quiet = { sw: qSw, from: from.input, to: to.input, note: qNote };
    // what it told you in 7 days: its page opens in this screen
    const rv = this.row('week');
    const go = el('button', 'gms-btn', t('gmaster.set.week.open'));
    go.type = 'button';
    go.addEventListener('click', () => this.week());
    rv.ctl.appendChild(go);
    this.c.week = rv;
    // 3. work at set times: off, or on at its time
    this.part('timed');
    this.c.morning = this.timedRow('morning');
    this.c.dream = this.timedRow('dream');
    // 4. watching
    this.part('watch');
    this.c.ci = this.switchRow('ci', (on) => this.setCi(on));
    // 5. autonomy (both OFF by default)
    this.part('autonomy');
    this.c.autonomyLab = this.switchRow('autonomyLab', (on) => this.send({ autonomy: { lab: on } }));
    this.c.autonomyProhibitions = this.switchRow('autonomyProhibitions', (on) => this.send({ autonomy: { prohibitions: on } }));
  }

  // a part's heading
  part(key) {
    const h = el('h3', 'gms-part', t(`gmaster.set.part.${key}`));
    this.body.appendChild(h);
  }

  // one item: its name, its line, and a place for its switch (wide: the switch goes under the words)
  row(key, { wide = false } = {}) {
    const root = el('div', `gms-row${wide ? ' wide' : ''}`);
    root.dataset.key = key;
    const txt = el('div', 'gms-txt');
    const name = el('b', 'gms-name', t(`gmaster.set.${key}.name`));
    name.id = `gms-n-${key}`;
    txt.append(name, el('small', 'gms-desc', t(`gmaster.set.${key}.desc`)));
    const ctl = el('div', 'gms-ctl');
    root.append(txt, ctl);
    this.body.appendChild(root);
    return { root, ctl, txt, nameId: name.id };
  }

  switchEl(labelledBy, onChange) {
    const sw = el('button', 'switch gms-switch');
    sw.type = 'button';
    sw.setAttribute('aria-labelledby', labelledBy);
    sw.addEventListener('click', () => {
      const on = sw.getAttribute('aria-pressed') !== 'true';
      paintSwitch(sw, on);
      onChange(on);
    });
    return sw;
  }

  switchRow(key, onChange) {
    const r = this.row(key);
    const sw = this.switchEl(r.nameId, onChange);
    r.ctl.appendChild(sw);
    const note = el('p', 'gms-help');
    note.hidden = true;
    r.root.appendChild(note);
    return { ...r, sw, note };
  }

  timeEl(label, onChange) {
    const wrap = el('label', 'gms-time');
    const input = el('input');
    input.type = 'time';
    input.step = 60;
    input.required = true;
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => onChange(input.value));
    wrap.append(el('span', 'gms-time-l', label), input);
    return { wrap, input };
  }

  // the daily report, the summary work: a switch and its time (the time can be set while it is off: it is kept)
  timedRow(key) {
    const r = this.row(key, { wide: true });
    const sw = this.switchEl(r.nameId, (on) => this.send({ [key]: { on } }));
    r.ctl.appendChild(sw);
    const time = this.timeEl(t('gmaster.set.at'), (v) => {
      if (!HM.test(v)) return this.paint();
      this.send({ [key]: { at: v } });
    });
    const times = el('div', 'gms-times');
    times.appendChild(time.wrap);
    r.root.appendChild(times);
    const note = el('p', 'gms-help');
    note.hidden = true;
    r.root.appendChild(note);
    return { ...r, sw, at: time.input, note };
  }

  // ── its state, from the server's view ──
  paint(v = this.view()) {
    if (!v || !this.c || !this.isOpen) return;
    const c = this.c;
    if (!c.wake) return; // (the week page is open: painted when it comes back)
    paintSwitch(c.wake.sw, v.wake ? v.wake.on !== false : true);
    paintSwitch(c.over.sw, !!(v.wake && v.wake.overUsage));
    const maxVal = v.wake && Number.isInteger(v.wake.max) ? v.wake.max : 0;
    this.paintWakeMax(maxVal);
    const nv = v.notify || { level: 'normal', quiet: null };
    this.paintLevel(LEVELS.includes(nv.level) ? nv.level : 'normal');
    const q = nv.quiet;
    paintSwitch(c.quiet.sw, !!q);
    for (const [input, value] of [
      [c.quiet.from, q ? q.from : this.lastQuiet ? this.lastQuiet.from : QUIET_FIRST.from],
      [c.quiet.to, q ? q.to : this.lastQuiet ? this.lastQuiet.to : QUIET_FIRST.to],
    ]) {
      if (document.activeElement !== input) input.value = value;
      input.disabled = !q;
    }
    if (q) this.lastQuiet = { ...q };
    c.quiet.note.textContent = q ? t(nv.quietNow ? 'gmaster.set.quiet.now' : 'gmaster.set.quiet.on', { from: q.from, to: q.to }) : t('gmaster.set.quiet.off');
    // what it told you in 7 days (the same words as the menu had)
    const rv = v.review;
    c.week.root.hidden = !rv;
    if (rv) c.week.txt.querySelector('.gms-desc').textContent = menuLine(rv);
    for (const key of ['morning', 'dream']) {
      const x = v[key] || { on: false, at: key === 'morning' ? '08:00' : '03:00' };
      paintSwitch(c[key].sw, !!x.on);
      if (document.activeElement !== c[key].at) c[key].at.value = x.at || '';
      const rested = key === 'dream' && x.last && x.last.ran === false && Number.isFinite(x.last.pct);
      c[key].note.hidden = !x.on && !rested;
      c[key].note.textContent = rested ? t('gmaster.set.dream.rested', { pct: x.last.pct }) : x.on ? t(`gmaster.set.${key}.on`, { at: x.at }) : '';
    }
    const ci = v.ci || { on: false };
    paintSwitch(c.ci.sw, !!ci.on);
    c.ci.note.hidden = ci.on || !ci.reason;
    c.ci.note.textContent = !ci.on && ci.reason ? t(`gmaster.set.ci.why.${ci.reason === 'notLoggedIn' ? 'notLoggedIn' : 'notInstalled'}`) : '';
    const au = v.autonomy || { lab: false, prohibitions: false };
    paintSwitch(c.autonomyLab.sw, !!au.lab);
    paintSwitch(c.autonomyProhibitions.sw, !!au.prohibitions);
  }

  paintWakeMax(n) {
    const val = Number.isInteger(n) && n >= 0 ? n : 0;
    const isPreset = WAKE_MAX_CHOICES.includes(val);
    for (const x of this.c.wakeMax.btns) {
      const on = Number(x.dataset.wakeMax) === val;
      x.classList.toggle('on', on);
      x.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    const custom = this.c.wakeMax.custom;
    custom.hidden = isPreset;
    if (!isPreset) {
      custom.textContent = t('gmaster.set.wakeMax.count', { n: val });
      custom.dataset.wakeMax = String(val);
      custom.classList.add('on');
      custom.setAttribute('aria-checked', 'true');
    } else {
      custom.classList.remove('on');
      custom.setAttribute('aria-checked', 'false');
    }
    this.c.wakeMax.help.textContent = val === 0 ? t('gmaster.set.wakeMax.helpUnlimited') : t('gmaster.set.wakeMax.helpLimit', { n: val });
  }

  paintLevel(level) {
    for (const x of this.c.level.btns) {
      const on = x.dataset.level === level;
      x.classList.toggle('on', on);
      x.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    this.c.level.help.textContent = t(`gmaster.set.level.${level}`);
  }

  // ── sending ──
  async send(body) {
    try {
      const r = await api('PATCH', '/api/gm', body);
      this.upsert(r);
      this.saved();
      this.paint(r.gm);
      return r;
    } catch (err) {
      this.toast(err.message, this.colors.red);
      this.paint();
      return null;
    }
  }

  // the hours with no phone notices: both times, different ones
  sendQuiet() {
    const c = this.c.quiet;
    const from = c.from.value || QUIET_FIRST.from;
    const to = c.to.value || QUIET_FIRST.to;
    if (!HM.test(from) || !HM.test(to) || from === to) {
      c.note.textContent = t('gmaster.set.quiet.same');
      return null;
    }
    return this.send({ notify: { quiet: { from, to } } });
  }

  // CI after a push: turning it on asks gh first; without it, its reason shows under the switch
  async setCi(on) {
    const r = await this.send({ ci: { on } });
    if (!r && on) {
      try {
        const g = await api('GET', '/api/gm');
        this.upsert(g);
        this.paint(g.gm);
      } catch {
        /* the next update brings it */
      }
    }
  }

  saved() {
    if (this.tick) this.tick();
    this.savedEl.textContent = t('gmaster.set.saved');
    this.savedEl.classList.add('on');
    clearTimeout(this.savedTimer);
    this.savedTimer = setTimeout(() => {
      this.savedEl.classList.remove('on');
      this.savedEl.textContent = '';
    }, SAVED_MS);
  }

  // what it told you in 7 days: its page in this screen; "Back" shows the settings again
  week(review = null) {
    const rv = review || (this.view() || {}).review;
    if (!rv) return;
    this.c = {};
    weekPanel(this.body, rv, {
      onBack: () => {
        this.c = {};
        this.buildBody();
        this.paint();
        const b = this.body.querySelector('[data-key="week"] .gms-btn');
        if (b) b.focus();
      },
      onPutBack: async (group) => {
        const r = await this.send({ notify: { digest: (rv.digest || []).filter((x) => x !== group) } });
        if (!r) return;
        this.toast(t('gmaster.week.putBackDone', { kind: kindName(group) }), this.colors.mint);
        if (this.isOpen && !this.c.wake) this.week(r.gm && r.gm.review);
      },
    });
    const back = this.body.querySelector('.gmaster-week-back');
    if (back) back.focus();
  }
}

function paintSwitch(sw, on) {
  sw.setAttribute('aria-pressed', on ? 'true' : 'false');
  sw.innerHTML = `<i></i><span>${on ? 'ON' : 'OFF'}</span>`;
}
