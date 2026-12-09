// SETUP: the first-run setup. Three steps a new person needs before the first session, without OPTIONS' many rows:
//   1. AI: the linked harnesses (GET /api/harnesses, the same as OPTIONS → MODELS): installed? signed in? An install
//      line or the sign-in buttons, and "check again". None ready: an API model works too (OPTIONS → MODELS)
//   2. Models: the default model of new sessions (PUT /api/settings) and the backstage model: auto, off or one model
//      (PUT /api/orchestrator/config, as GUILD → SETTINGS), with what it does and what it is sent
//   3. Screen effects: FX FULL / LITE / CALM and "reduce strong flashes" (this device's prefs, as OPTIONS → VISUAL),
//      applied at once, with a button that shows one hit effect
// Each change is saved when it is made, so Next skips a step as it is. The server keeps whether it is done
// (server/settings.js: pending → done | later), so a person with a computer and a phone is asked once. It opens by
// itself while pending (main.js boot), from OPTIONS (the SETUP chip) and with ?setup (development).
// Keys: Tab moves through the controls, Esc is "Later"; the keys never reach the page behind (stopPropagation).

import { api } from './api.js';
import { t, LANGS, lang, setLang } from './i18n.js';
import { stagesOff } from './look.js';
import { setupExtensionsStep } from './extensions.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
// text for a translation whose words hold markup (the trial agents' install line)
const htmlText = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const STEPS = ['hx', 'model', 'ext', 'fx'];
// One-click visual/audio presets for step 3 (this browser's prefs, synced with OPTIONS → VISUAL / SOUND)
const FX_PRESETS = [
  {
    id: 'default',
    prefs: { fx: 0, arenaOff: false, shake: true, lowFlash: false, cutin: true, muted: false, music: true, typingSound: true, colorFix: 'auto', colorOff: [], kujira: true },
  },
  {
    id: 'devPick',
    prefs: { fx: 2, arenaOff: false, shake: false, lowFlash: false, cutin: true, muted: false, music: true, typingSound: true, colorFix: 'auto', colorOff: [5, 6], kujira: true },
  },
  {
    id: 'focus',
    prefs: { fx: 2, arenaOff: true, shake: false, lowFlash: true, cutin: false, muted: false, music: false, typingSound: false, colorFix: 4, colorOff: [], kujira: false },
  },
];
const PREF_DEFAULT_TRUE = new Set(['shake', 'cutin', 'music', 'typingSound', 'kujira']);
const matchesPreset = (preset, prefs) =>
  Object.entries(preset.prefs).every(([k, v]) => {
    if (k === 'colorOff') {
      const cur = stagesOff(prefs);
      return cur.length === v.length && v.every((x, i) => cur[i] === x);
    }
    if (k === 'colorFix') return String(prefs.colorFix == null ? 'auto' : prefs.colorFix) === String(v);
    if (typeof v === 'boolean') return (PREF_DEFAULT_TRUE.has(k) ? prefs[k] !== false : !!prefs[k]) === v;
    return Number(prefs[k] || 0) === v;
  });
// a language switch reloads the page (i18n.js): the step to open again after it
const REOPEN_KEY = 'crunch:setup-reopen';

export class SetupGuide {
  // prefs: main.js's settings (fx, lowFlash); onPref(key): apply and save one; onDefaultModel(ref): the default model
  // changed (main.js gives it to the empty first session); onPreview(): one hit effect; toast(text, colour?)
  constructor(root, { prefs, onPref, onDefaultModel = () => {}, onPreview = () => {}, toast = () => {} }) {
    Object.assign(this, { root, prefs, onPref, onDefaultModel, onPreview, toast });
    this.step = 0;
    this.timer = null;
    root.innerHTML = '';
    this.card = el('div', 'su-card');
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-modal', 'true');
    this.card.setAttribute('aria-labelledby', 'su-step-title');
    root.appendChild(this.card);
    root.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.finish('later');
      } else if (e.key === 'Tab') this.trap(e);
      e.stopPropagation(); // the page behind (its shortcuts, Esc stopping a turn) never sees these keys
    });
    // a key while the focus is outside the card (a tap on the dark around it): kept from the page too; Tab comes back
    // into the card, Esc is "Later"
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.isOpen || this.root.contains(e.target) || e.isComposing) return;
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          this.finish('later');
        } else if (e.key === 'Tab') {
          e.preventDefault();
          const first = this.card.querySelector('#su-step-title');
          if (first) first.focus();
        }
      },
      true,
    );
  }

  get isOpen() {
    return !this.root.hidden;
  }

  // the step to open on a reload after the language switch (null: none)
  static reopenStep() {
    try {
      const v = sessionStorage.getItem(REOPEN_KEY);
      sessionStorage.removeItem(REOPEN_KEY);
      return v == null ? null : Math.max(0, Math.min(STEPS.length - 1, Number(v) || 0));
    } catch {
      return null;
    }
  }

  open({ step = 0 } = {}) {
    this.root.hidden = false;
    this.show(step);
  }

  close() {
    clearTimeout(this.timer);
    this.root.hidden = true;
  }

  // done (the last step) or later: the server stops opening it by itself
  async finish(state) {
    this.close();
    try {
      await api('PUT', '/api/settings', { setup: state });
    } catch (err) {
      this.toast(t('setup.failed', { error: err.message }));
      return;
    }
    this.toast(t(state === 'done' ? 'setup.doneToast' : 'setup.laterToast'));
  }

  // Tab stays inside the card
  trap(e) {
    const items = [...this.card.querySelectorAll('button, select, input, a[href], [tabindex="0"]')].filter((x) => !x.disabled && x.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  show(i) {
    clearTimeout(this.timer);
    this.step = Math.max(0, Math.min(STEPS.length - 1, i));
    const id = STEPS[this.step];
    const c = this.card;
    c.innerHTML = '';
    c.dataset.step = id;
    // head: SETUP, the steps (the one shown is marked), and on the first step the language
    const head = el('div', 'su-head');
    head.appendChild(el('b', 'su-brand', t('setup.title')));
    const dots = el('ol', 'su-steps');
    STEPS.forEach((s, n) => {
      const li = el('li', n === this.step ? 'on' : n < this.step ? 'past' : '', t(`setup.${s}.title`));
      if (n === this.step) li.setAttribute('aria-current', 'step');
      dots.appendChild(li);
    });
    head.appendChild(dots);
    head.appendChild(el('span', 'su-count', t('setup.step', { n: this.step + 1, all: STEPS.length })));
    c.appendChild(head);
    if (this.step === 0) c.appendChild(el('p', 'su-sub', t('setup.sub')));
    const title = el('h3', 'su-title', t(`setup.${id}.title`));
    title.id = 'su-step-title';
    title.tabIndex = -1;
    const body = el('div', 'su-body');
    body.appendChild(title);
    c.appendChild(body);
    if (id === 'hx') this.buildHarnesses(body);
    else if (id === 'model') this.buildModels(body);
    else if (id === 'ext') setupExtensionsStep(body, { toast: (m) => this.toast(m) });
    else this.buildFx(body);
    // foot: Later on the left; Back and Next (Start on the last step) on the right
    const foot = el('div', 'su-foot');
    const later = el('button', 'su-btn su-later', t('setup.later'));
    later.type = 'button';
    later.addEventListener('click', () => this.finish('later'));
    foot.appendChild(later);
    if (this.step === 0) foot.appendChild(this.langSwitch());
    foot.appendChild(el('span', 'su-gap'));
    if (this.step > 0) {
      const back = el('button', 'su-btn', t('setup.back'));
      back.type = 'button';
      back.addEventListener('click', () => this.show(this.step - 1));
      foot.appendChild(back);
    }
    const lastStep = this.step === STEPS.length - 1;
    const next = el('button', 'su-btn su-next', t(lastStep ? 'setup.finish' : 'setup.next'));
    next.type = 'button';
    next.addEventListener('click', () => (lastStep ? this.finish('done') : this.show(this.step + 1)));
    foot.appendChild(next);
    c.appendChild(foot);
    body.scrollTop = 0;
    // the step's title takes the focus (read first); Tab goes on to its controls, then Later / Back / Next
    setTimeout(() => title.focus({ preventScroll: true }), 30);
  }

  // the page's language: a small switch (it reloads the page; the setup opens again on this step)
  langSwitch() {
    const w = el('div', 'su-lang');
    w.setAttribute('role', 'group');
    w.setAttribute('aria-label', t('setup.lang'));
    for (const l of LANGS) {
      const b = el('button', `su-lang-btn${l.id === lang ? ' on' : ''}`, l.label);
      b.type = 'button';
      b.lang = l.id;
      b.setAttribute('aria-pressed', l.id === lang ? 'true' : 'false');
      b.addEventListener('click', () => {
        if (l.id === lang) return;
        try {
          sessionStorage.setItem(REOPEN_KEY, String(this.step));
        } catch {
          /* it opens again only if still pending */
        }
        setLang(l.id);
      });
      w.appendChild(b);
    }
    return w;
  }

  // ── 1. AI: the linked harnesses ─────────────────────────────────────
  buildHarnesses(body) {
    body.appendChild(el('p', 'su-help', t('setup.hx.help')));
    const list = el('div', 'su-hx');
    body.appendChild(list);
    const summary = el('p', 'su-note');
    body.appendChild(summary);
    const row = el('div', 'su-row');
    const again = el('button', 'su-btn', t('setup.hx.recheck'));
    again.type = 'button';
    row.appendChild(again);
    body.appendChild(row);
    const paint = (hx) => {
      const open = !!list.querySelector('.su-hx-more[open]');
      list.innerHTML = '';
      // the trial agents that are not on this PC fold under one line (server/harness/acp-list.js); the line
      // stands where its first agent is, so the server's order holds (Gemini CLI stays last)
      const folded = hx.filter((h) => h.trial && h.installed === false);
      let more = null;
      for (const h of hx) {
        if (!folded.includes(h)) list.appendChild(this.harnessCard(h, () => load(30)));
        else if (!more) {
          more = el('details', 'su-hx-more');
          more.open = open;
          more.appendChild(el('summary', '', t('setup.hx.trialMore', { n: folded.length, names: folded.map((x) => x.label).join(' · ') })));
          for (const x of folded) more.appendChild(this.harnessCard(x, () => load(30)));
          list.appendChild(more);
        }
      }
      const ready = hx.filter((h) => h.installed && h.loggedIn).length;
      const busy = hx.some((h) => h.checking || h.installed == null);
      summary.textContent = busy ? t('setup.hx.checking') : ready ? t('setup.hx.count', { n: ready }) : t('setup.hx.none');
      summary.classList.toggle('warn', !busy && !ready);
    };
    // read the list; keep reading while a check runs or a sign-in terminal may be open (poll: rounds left)
    const load = async (poll = 0) => {
      clearTimeout(this.timer);
      let r;
      try {
        r = await api('GET', '/api/harnesses');
      } catch (err) {
        summary.textContent = t('setup.hx.readFailed', { error: err.message });
        return;
      }
      if (!list.isConnected) return;
      paint(r.harnesses || []);
      const busy = (r.harnesses || []).some((h) => h.checking || h.installed == null);
      if (busy || poll > 0) this.timer = setTimeout(() => load(Math.max(0, poll - 1)), busy ? 1500 : 4000);
    };
    again.addEventListener('click', async () => {
      again.disabled = true;
      summary.textContent = t('setup.hx.checking');
      try {
        const r = await api('GET', '/api/harnesses');
        await Promise.all((r.harnesses || []).map((h) => api('POST', `/api/harnesses/${h.id}/refresh`, {}).catch(() => null)));
      } catch {
        /* the list below says it */
      }
      again.disabled = false;
      await load();
    });
    summary.textContent = t('setup.hx.checking');
    load();
  }

  harnessCard(h, onLogin) {
    const card = el('div', 'su-hx-card');
    const head = el('div', 'su-hx-head');
    head.appendChild(el('b', '', h.label));
    if (h.trial) head.appendChild(Object.assign(el('span', 'hx-trial', t('ns.badge.trial')), { title: t('ns.badge.trialHelp') }));
    const state = el('span', 'su-hx-state');
    let cls = 'wait';
    let text = t('setup.hx.checking');
    if (h.installed == null || h.checking) [cls, text] = ['wait', t('setup.hx.checking')];
    else if (!h.installed) [cls, text] = ['no', t('setup.hx.notInstalled')];
    else if (!h.loggedIn) [cls, text] = ['no', t('setup.hx.notLoggedIn')];
    else [cls, text] = ['ok', `✓ ${t('setup.hx.ready')}`];
    state.classList.add(cls);
    state.textContent = text;
    head.appendChild(state);
    card.classList.add(cls);
    card.appendChild(head);
    if (h.installed && h.loggedIn) {
      const plan = [h.account && h.account.method, h.account && h.account.plan].filter(Boolean).join(' · ');
      if (plan) card.appendChild(el('div', 'su-hx-line', t('setup.hx.plan', { plan })));
    } else if (h.installed === false) {
      const line = el('div', 'su-hx-line');
      line.innerHTML = h.trial ? t('setup.hx.trialInstall', { cmd: htmlText(h.installHint) }) : t(`setup.hx.install.${h.id}`);
      card.appendChild(line);
    } else if (h.installed && !h.loggedIn && !h.checking) {
      card.appendChild(el('div', 'su-hx-line', t('setup.hx.login')));
      const acts = el('div', 'su-hx-acts');
      for (const m of h.loginMethods || []) {
        const b = el('button', 'su-btn mini', h.trial ? t('opt.hx.trialLogin') : t(`opt.hx.login.${h.id}.${m}`));
        b.type = 'button';
        b.addEventListener('click', async () => {
          b.disabled = true;
          let opened = false;
          try {
            opened = !!(await api('POST', `/api/harnesses/${h.id}/login`, { method: m })).opened;
          } catch {
            opened = false;
          }
          b.disabled = false;
          card.appendChild(el('div', `su-hx-line ${opened ? '' : 'bad'}`, t(opened ? 'setup.hx.loginOpened' : 'setup.hx.loginFailed')));
          if (opened) onLogin();
        });
        acts.appendChild(b);
      }
      card.appendChild(acts);
    }
    // a trial agent on this PC: one line on what is not checked yet (OPTIONS → MODELS has the details)
    if (h.trial && h.installed) card.appendChild(el('div', 'su-hx-line', h.checked ? t('setup.hx.trialChecked', { version: h.checked }) : t('setup.hx.trialNote')));
    // Gemini CLI: which sign-in still works (the same words as OPTIONS → MODELS)
    if (h.id === 'gemini') card.appendChild(el('div', 'su-hx-line', t('opt.hx.note.gemini')));
    return card;
  }

  // ── 2. Models: the default model and the backstage model ────────────
  async buildModels(body) {
    const defBox = el('div', 'su-block');
    const bsBox = el('div', 'su-block');
    body.append(defBox, bsBox);
    defBox.appendChild(el('p', 'su-note', t('setup.hx.checking')));
    let s;
    let cfg;
    let bs;
    try {
      [s, cfg, bs] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/orchestrator/config'), api('GET', '/api/orchestrator/backstage').catch(() => null)]);
    } catch (err) {
      defBox.innerHTML = '';
      defBox.appendChild(el('p', 'su-note warn', t('setup.hx.readFailed', { error: err.message })));
      return;
    }
    if (!body.isConnected) return;
    this.buildDefaultModel(defBox, s);
    this.buildBackstage(bsBox, cfg, bs);
  }

  buildDefaultModel(box, s) {
    box.innerHTML = '';
    const id = 'su-default-model';
    const lab = el('label', 'su-label', t('setup.model.default'));
    lab.htmlFor = id;
    box.appendChild(lab);
    box.appendChild(el('p', 'su-help', t('setup.model.defaultHelp')));
    // the real models that can run; the mock (for testing) is no choice here, unless it is the default already (a
    // default fixed by CRUNCH_PROVIDER=mock: the select shows what is so)
    const usable = (s.models || []).filter((m) => m.ready);
    if (!usable.some((m) => m.provider !== 'mock')) box.appendChild(el('p', 'su-note warn', t('setup.model.none')));
    const ready = usable.filter((m) => m.provider !== 'mock' || m.ref === s.defaultModel);
    if (!ready.length) return;
    const sel = el('select', 'su-select');
    sel.id = id;
    for (const m of ready) {
      const o = el('option', '', `${m.label} — ${m.providerLabel}`);
      o.value = m.ref;
      sel.appendChild(o);
    }
    sel.value = s.defaultModel;
    const locked = s.locks && s.locks.defaultModel;
    sel.disabled = !!locked;
    box.appendChild(sel);
    const said = el('p', 'su-saved');
    said.setAttribute('aria-live', 'polite');
    if (locked) said.textContent = t('setup.model.locked', { name: locked });
    box.appendChild(said);
    sel.addEventListener('change', async () => {
      said.textContent = '';
      try {
        await api('PUT', '/api/settings', { defaultModel: sel.value });
        said.textContent = `✓ ${t('setup.model.saved')}`;
        this.onDefaultModel(sel.value);
      } catch (err) {
        said.textContent = t('setup.failed', { error: err.message });
      }
    });
  }

  // auto / off / one model. Saved as GUILD → SETTINGS does (the jobs' own choices stay as they are)
  buildBackstage(box, cfg, bs) {
    box.innerHTML = '';
    box.appendChild(el('h4', 'su-label', t('setup.bs.title')));
    box.appendChild(el('p', 'su-help', t('setup.bs.help')));
    box.appendChild(el('p', 'su-help su-data', t('setup.bs.data')));
    const cur = (cfg && cfg.backstage) || { model: 'auto', jobs: {} };
    const choices = (bs && bs.choices ? bs.choices : []).filter((m) => !m.mock);
    const autoRef = bs && bs.auto ? bs.auto.ref : null;
    const nameOf = (ref) => {
      const m = choices.find((x) => x.ref === ref);
      return m ? `${m.providerLabel} · ${m.label}` : ref;
    };
    const kind = cur.model === 'auto' || cur.model === 'off' ? cur.model : 'pick';
    const group = el('div', 'su-radios');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', t('setup.bs.title'));
    const said = el('p', 'su-saved');
    said.setAttribute('aria-live', 'polite');
    const sel = el('select', 'su-select');
    for (const m of choices) {
      const o = el('option', '', `${nameOf(m.ref)}${m.ready ? '' : ` (${m.reason || t('setup.bs.notReady')})`}`);
      o.value = m.ref;
      sel.appendChild(o);
    }
    if (kind === 'pick' && !choices.some((m) => m.ref === cur.model)) {
      const o = el('option', '', `⚠ ${cur.model}`);
      o.value = cur.model;
      sel.appendChild(o);
    }
    if (kind === 'pick') sel.value = cur.model;
    else {
      const first = choices.find((m) => m.ready) || choices[0];
      if (first) sel.value = first.ref;
    }
    const save = async (model) => {
      said.textContent = '';
      try {
        const out = await api('PUT', '/api/orchestrator/config', { backstage: { ...cur, model } });
        if (out && out.backstage) Object.assign(cur, out.backstage);
        said.textContent = `✓ ${t('setup.model.saved')}`;
      } catch (err) {
        said.textContent = t('setup.failed', { error: err.message });
      }
    };
    const radio = (value, label, help) => {
      const l = el('label', 'su-radio');
      const r = el('input');
      r.type = 'radio';
      r.name = 'su-bs';
      r.value = value;
      r.checked = kind === value;
      const text = el('span', 'su-radio-text');
      text.appendChild(el('b', '', label));
      if (help) text.appendChild(el('small', '', help));
      l.append(r, text);
      r.addEventListener('change', () => {
        if (!r.checked) return;
        sel.disabled = value !== 'pick';
        save(value === 'pick' ? sel.value : value);
      });
      group.appendChild(l);
      return l;
    };
    radio('auto', t('setup.bs.auto'), autoRef ? t('setup.bs.autoNow', { model: nameOf(autoRef) }) : t('setup.bs.autoNone'));
    radio('off', t('setup.bs.off'), t('setup.bs.offHelp'));
    const pick = radio('pick', t('setup.bs.pick'), t('setup.bs.pickHelp'));
    if (choices.length) pick.querySelector('.su-radio-text').appendChild(sel);
    else pick.querySelector('input').disabled = true;
    sel.disabled = kind !== 'pick';
    sel.addEventListener('change', () => save(sel.value));
    box.appendChild(group);
    box.appendChild(said);
    box.appendChild(el('p', 'su-note', t('setup.bs.more')));
  }

  // ── 3. Screen effects (this device) ─────────────────────────────────
  buildFx(body) {
    body.appendChild(el('p', 'su-help', t('setup.fx.help')));

    // 1) One-click presets (Default / Developer's pick / Focus mode)
    const presetSec = el('div', 'su-block');
    presetSec.appendChild(el('h4', 'su-label', t('setup.fx.presets')));
    const presetsWrap = el('div', 'su-presets');
    presetsWrap.setAttribute('role', 'group');
    presetsWrap.setAttribute('aria-label', t('setup.fx.presets'));
    const presetBtns = [];
    const saved = el('p', 'su-saved');
    saved.setAttribute('aria-live', 'polite');

    // 2) Individual fine-tuning controls (stay in sync with presets in both directions)
    const detailSec = el('div', 'su-block');
    detailSec.appendChild(el('h4', 'su-label', t('setup.fx.custom')));
    const group = el('div', 'su-radios su-fx');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', t('setup.fx.title'));
    const fxRadios = [];
    [
      [0, 'FULL', t('setup.fx.full')],
      [1, 'LITE', t('setup.fx.lite')],
      [2, 'CALM', t('setup.fx.calm')],
    ].forEach(([v, label, help]) => {
      const l = el('label', 'su-radio');
      const r = el('input');
      r.type = 'radio';
      r.name = 'su-fx';
      r.value = String(v);
      const text = el('span', 'su-radio-text');
      text.appendChild(el('b', '', label));
      text.appendChild(el('small', '', help));
      l.append(r, text);
      r.addEventListener('change', () => {
        if (!r.checked) return;
        this.prefs.fx = v;
        this.onPref('fx');
        syncUi();
      });
      group.appendChild(l);
      fxRadios.push([v, r]);
    });
    detailSec.appendChild(group);

    const checks = el('div', 'su-checks');
    const makeCheck = (key, labelKey, helpKey, { def = false } = {}) => {
      const lab = el('label', 'su-check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.dataset.pref = key;
      const text = el('span', 'su-radio-text');
      text.appendChild(el('b', '', t(labelKey)));
      text.appendChild(el('small', '', t(helpKey)));
      lab.append(cb, text);
      cb.addEventListener('change', () => {
        this.prefs[key] = cb.checked;
        this.onPref(key);
        syncUi();
      });
      checks.appendChild(lab);
      return { key, cb, def };
    };
    const checkList = [
      makeCheck('arenaOff', 'setup.fx.arenaOff', 'setup.fx.arenaOffHelp'),
      makeCheck('shake', 'setup.fx.shake', 'setup.fx.shakeHelp', { def: true }),
      makeCheck('lowFlash', 'setup.fx.lowFlash', 'setup.fx.lowFlashHelp'),
      makeCheck('cutin', 'setup.fx.cutin', 'setup.fx.cutinHelp', { def: true }),
      makeCheck('muted', 'setup.fx.muted', 'setup.fx.mutedHelp'),
    ];
    detailSec.appendChild(checks);

    const syncUi = () => {
      for (const [p, b] of presetBtns) {
        const on = matchesPreset(p, this.prefs);
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      const fxVal = Number(this.prefs.fx || 0);
      for (const [v, r] of fxRadios) r.checked = fxVal === v;
      for (const { key, cb, def } of checkList) cb.checked = def ? this.prefs[key] !== false : !!this.prefs[key];
    };

    for (const p of FX_PRESETS) {
      const b = el('button', 'su-preset');
      b.type = 'button';
      b.dataset.preset = p.id;
      const head = el('span', 'su-preset-head');
      head.appendChild(el('b', '', t(`setup.fx.preset.${p.id}`)));
      head.appendChild(el('span', 'su-preset-badge', t('setup.fx.preset.active')));
      b.append(head, el('small', '', t(`setup.fx.preset.${p.id}Help`)));
      b.addEventListener('click', () => {
        for (const [k, v] of Object.entries(p.prefs)) {
          this.prefs[k] = Array.isArray(v) ? [...v] : v;
          this.onPref(k);
        }
        syncUi();
        saved.textContent = `✓ ${t('setup.fx.presetApplied', { name: t(`setup.fx.preset.${p.id}`) })}`;
      });
      presetsWrap.appendChild(b);
      presetBtns.push([p, b]);
    }
    presetSec.append(presetsWrap, saved);
    body.append(presetSec, detailSec);
    syncUi();

    const row = el('div', 'su-row');
    const tryBtn = el('button', 'su-btn', t('setup.fx.try'));
    tryBtn.type = 'button';
    tryBtn.title = t('setup.fx.tryHelp');
    tryBtn.addEventListener('click', () => this.onPreview());
    row.appendChild(tryBtn);
    row.appendChild(el('small', 'su-help', t('setup.fx.tryHelp')));
    body.appendChild(row);
    body.appendChild(el('p', 'su-note', t('setup.fx.device')));
  }
}
