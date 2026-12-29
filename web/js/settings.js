// OPTIONS: one place for every setting, laid out like a game's pause menu.
// Client preferences (sound, visuals, alerts, voice) apply instantly and live in localStorage.
// MODELS and FOLDERS live on the server (~/.crunch-code/config.json); each provider card saves
// on its own. A value fixed by an environment variable is shown but locked.
// LANGUAGE is the exception: it is read once at page load (i18n.js), so changing it reloads.

import { api } from './api.js';
import { FolderBrowser } from './newsession.js';
import { t, LANGS, lang, langPref, setLang } from './i18n.js';
import { openTavernLoading } from './ultimate-loading.js';
import { PERMS } from './permission.js';
import { pushState, enablePush, disablePush } from './push.js';
import { savePointList } from './savepoint.js';
import { updateUi } from './update.js';
import { loadSponsors, SPONSORS_URL } from './sponsors.js';
import { fmtBytes } from './storage-bar.js';
import { trajectorySection } from './trajectory.js';
import { extensionsSection } from './extensions.js';

export const KEYMAP = [
  [t('opt.keys.group.input'), [['Enter', t('opt.keys.enter')], ['Ctrl+Enter', t('opt.keys.ctrlEnter')], ['Esc', t('opt.keys.esc')], ['Ctrl+Shift+.', t('opt.keys.stop')], ['Alt+V', t('opt.keys.altV')]]],
  [t('opt.keys.group.session'), [[t('opt.keys.altNumKey'), t('opt.keys.altNum')], ['Alt+J', t('opt.keys.altJ')], ['Alt+[  /  Alt+]', t('opt.keys.altBrackets')], ['Alt+N', t('opt.keys.altN')], ['Alt+W', t('opt.keys.altW')], ['Ctrl+K', t('opt.keys.ctrlK')], [t('opt.keys.renameKey'), t('opt.keys.rename')]]],
  [t('opt.keys.group.approval'), [['Enter', t('opt.keys.parry')], ['Shift+Enter', t('opt.keys.always')], ['DODGE → Enter', t('opt.keys.dodge')], [t('opt.keys.holdKey'), t('opt.keys.hold')]]],
  [t('opt.keys.group.other'), [['Alt+M', t('opt.keys.altM')], ['Alt+P', t('opt.keys.altP')], ['Alt+O', t('opt.keys.altO')], ['Alt+G', t('opt.keys.altG')], ['Alt+I', t('opt.keys.altI')], ['Ctrl+,', 'OPTIONS'], [t('opt.keys.arenaKey'), t('opt.keys.arena')]]],
];

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
// text for a translation whose words hold markup (the trial agents' install line, error notes)
export const htmlText = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export class OptionsMenu {
  // onSetup(): the SETUP chip in the head opens the first-run setup again (web/js/setup.js); onRestart(): DATA's
  // "restart the server" (web/js/restart.js)
  constructor(root, { prefs, sfx, onPref, getSession, onRevoke, onExport, onTestAlert, onRequestOS, onModelsChanged, onInstructionsChanged, tick, onSetup, onRestart }) {
    Object.assign(this, { root, prefs, sfx, onPref, getSession, onRevoke, onExport, onTestAlert, onRequestOS, onModelsChanged: onModelsChanged || (() => {}), onInstructionsChanged: onInstructionsChanged || (() => {}), tick: tick || (() => {}), onSetup: onSetup || (() => {}), onRestart: onRestart || (() => {}) });
    root.innerHTML = `
      <div class="opt-card" role="dialog" aria-label="OPTIONS">
        <div class="opt-head"><b>◆ OPTIONS</b><span class="opt-hint">${t('opt.hint')}</span><button class="chip opt-setup" title="${t('setup.openTitle')}">${t('setup.open')}</button><button class="chip icon opt-close" aria-label="${t('opt.close')}">✕</button></div>
        <div class="opt-main"><nav class="opt-nav"></nav><div class="opt-body"></div></div>
      </div>`;
    this.nav = root.querySelector('.opt-nav');
    this.body = root.querySelector('.opt-body');
    root.querySelector('.opt-close').addEventListener('click', () => this.close());
    root.querySelector('.opt-setup').addEventListener('click', () => this.onSetup());
    root.addEventListener('pointerdown', (e) => {
      if (e.target === root) this.close();
    });
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      }
    });
    this.sections = [
      { id: 'language', icon: '🌐', label: 'LANGUAGE', build: () => this.buildLanguage() },
      { id: 'sound', icon: '🔊', label: 'SOUND', build: () => this.buildSound() },
      { id: 'visual', icon: '✨', label: 'VISUAL', build: () => this.buildVisual() },
      { id: 'alerts', icon: '🔔', label: 'ALERTS', build: () => this.buildAlerts() },
      { id: 'models', icon: '🤖', label: 'MODELS', build: () => this.buildModels() },
      { id: 'instructions', icon: '📜', label: 'AGENTS.md', build: () => this.buildInstructions() },
      { id: 'folders', icon: '📁', label: 'FOLDERS', build: () => this.buildFolders() },
      { id: 'safety', icon: '🛡', label: 'SAFETY', build: () => this.buildSafety() },
      { id: 'extensions', icon: '📦', label: 'EXTENSIONS', build: () => this.buildExtensions() },
      { id: 'input', icon: '🎙', label: 'INPUT', build: () => this.buildInput() },
      { id: 'keys', icon: '⌨', label: 'KEYS', build: () => this.buildKeys() },
      { id: 'data', icon: '💾', label: 'DATA', build: () => this.buildData() },
      { id: 'trajectory', icon: '📊', label: 'TRACE', build: () => this.buildTrajectory() },
      { id: 'credits', icon: '⭐', label: 'CREDITS', build: () => this.buildCredits() },
    ];
    for (const s of this.sections) {
      const b = el('button', 'opt-tab');
      b.innerHTML = `<i>${s.icon}</i><span>${s.label}</span>`;
      b.dataset.id = s.id;
      b.addEventListener('click', () => this.show(s.id));
      this.nav.appendChild(b);
    }
    this.current = 'sound';
    const shortcut = document.getElementById('btn-ultimate');
    const query = new URLSearchParams(location.search);
    this.canEnterTavern = !query.has('replay') && !query.has('raid');
    if (shortcut && this.canEnterTavern) {
      shortcut.hidden = false;
      shortcut.addEventListener('click', () => {
        if (prefs.ultimate) return;
        sfx.init();
        this.set('ultimate', true);
      });
    }
    // Attach the early exit while session restoration is still pending.
    if (prefs.ultimate && document.getElementById('ult-arrival')?.open) this.loadTavern();
  }

  loadTavern() {
    if (this.canEnterTavern) {
      openTavernLoading(this.prefs, () => this.set('ultimate', false));
    }
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open(section) {
    this.root.hidden = false;
    this.show(section || this.current);
  }

  close() {
    this.clearQr?.();
    this.root.hidden = true;
  }

  show(id) {
    this.clearQr?.();
    this.clearQr = null;
    this.current = id;
    for (const b of this.nav.children) b.classList.toggle('on', b.dataset.id === id);
    const s = this.sections.find((x) => x.id === id);
    this.body.innerHTML = '';
    const h = el('div', 'opt-title');
    h.innerHTML = `<i>${s.icon}</i>${s.label}`;
    this.body.appendChild(h);
    s.build();
    this.body.scrollTop = 0;
  }

  // ── controls ───────────────────────────────────────────────────────
  row(label, help, control) {
    const r = el('div', 'opt-row');
    const lab = el('div', 'opt-label');
    lab.appendChild(el('b', '', label));
    if (help) lab.appendChild(el('small', '', help));
    r.appendChild(lab);
    if (control) r.appendChild(control);
    this.body.appendChild(r);
    return r;
  }

  note(html, cls = '') {
    const n = el('div', `opt-note ${cls}`);
    n.innerHTML = html;
    this.body.appendChild(n);
    return n;
  }

  set(key, value) {
    this.prefs[key] = value;
    this.onPref(key, value);
    this.tick();
    if (key === 'ultimate') {
      this.close();
      if (value) this.loadTavern();
    }
  }

  toggle(key, { invert = false, onChange } = {}) {
    const b = el('button', 'switch');
    const sync = () => {
      const on = invert ? !this.prefs[key] : !!this.prefs[key];
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.innerHTML = `<i></i><span>${on ? 'ON' : 'OFF'}</span>`;
    };
    b.addEventListener('click', () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      this.set(key, invert ? !on : on);
      sync();
      if (onChange) onChange(on);
    });
    sync();
    return b;
  }

  slider(key, min, max, step, fmt = (v) => `${Math.round(v * 100)}%`) {
    const w = el('div', 'opt-slider');
    const input = el('input');
    Object.assign(input, { type: 'range', min, max, step, value: this.prefs[key] });
    const out = el('output', '', fmt(Number(this.prefs[key])));
    input.addEventListener('input', () => {
      this.prefs[key] = Number(input.value);
      this.onPref(key, Number(input.value));
      out.textContent = fmt(Number(input.value));
    });
    input.addEventListener('change', () => this.tick());
    w.append(input, out);
    return w;
  }

  segmented(key, options) {
    const w = el('div', 'seg');
    const sync = () => [...w.children].forEach((b) => b.classList.toggle('on', String(this.prefs[key]) === b.dataset.v));
    for (const o of options) {
      const b = el('button', '', o.label);
      b.dataset.v = String(o.value);
      if (o.title) b.title = o.title;
      b.addEventListener('click', () => {
        this.set(key, o.value);
        sync();
      });
      w.appendChild(b);
    }
    sync();
    return w;
  }

  // ── sections ───────────────────────────────────────────────────────
  // LANGUAGE: not a pref — saved by i18n.js and applied by reloading the page
  buildLanguage() {
    const w = el('div', 'seg lang-seg');
    const current = LANGS.some((l) => l.id === langPref) ? langPref : 'auto';
    for (const o of [{ id: 'auto', label: t('opt.lang.auto'), title: t('opt.lang.autoTitle') }, ...LANGS]) {
      const b = el('button', o.id === current ? 'on' : '', o.label);
      b.dataset.v = o.id;
      if (o.id !== 'auto') b.lang = o.id; // each language's own name, in a font that has its letters
      if (o.title) b.title = o.title;
      b.addEventListener('click', () => {
        if (o.id !== current) setLang(o.id);
      });
      w.appendChild(b);
    }
    this.row(t('opt.lang.label'), t('opt.lang.help'), w);
    this.note(t('opt.lang.note'));
    this.buildReplyLang();
  }

  // the language the AI writes its replies in: saved on the server and written into the
  // system prompt (default: the same as the UI language)
  async buildReplyLang() {
    let s;
    try {
      s = await api('GET', '/api/settings');
    } catch (err) {
      this.note(t('opt.readFailed', { error: htmlText(err.message) }));
      return;
    }
    if (this.current !== 'language') return;
    const uiName = (LANGS.find((l) => l.id === lang) || LANGS[0]).label;
    const sel = el('select', 'opt-select lang-select');
    const add = (value, label) => {
      const o = el('option', '', label);
      o.value = value;
      sel.appendChild(o);
    };
    add('ui', t('opt.lang.replyUi', { lang: uiName }));
    add('match', t('opt.lang.replyMatch'));
    for (const l of s.replyLangs || []) add(l.id, l.native === l.name ? l.native : `${l.native} — ${l.name}`);
    sel.value = s.replyLang || 'ui';
    sel.addEventListener('change', async () => {
      try {
        await api('PUT', '/api/settings', { replyLang: sel.value });
        this.tick();
        saved.textContent = t('opt.lang.replySaved');
      } catch (err) {
        this.flash(err.message);
      }
    });
    this.row(t('opt.lang.reply'), t('opt.lang.replyHelp'), sel);
    const saved = this.note(t('opt.lang.replyNote'));
  }

  buildSound() {
    this.row(t('opt.sound.volume'), t('opt.sound.volumeHelp'), this.slider('volume', 0, 1, 0.01));
    this.row(t('opt.sound.mute'), t('opt.sound.muteHelp'), this.toggle('muted'));
    this.row(t('opt.sound.music'), t('opt.sound.musicHelp'), this.toggle('music'));
    this.row(t('opt.sound.typing'), t('opt.sound.typingHelp'), this.toggle('typingSound'));
    this.soundCheck();
  }

  // "no sound on the iPhone": the app's own state (the AudioContext, mute, volume) next to a test sound, so the
  // app stopping its sound can be told apart from the phone being silent (iOS silent mode mutes web audio).
  // The state is read again every second while this section is open.
  soundCheck() {
    if (!this.sfx) return;
    const GLYPH = { running: '▶', interrupted: '⏸', suspended: '■', closed: '✕', none: '○' };
    const badge = el('b', 'opt-sound-st');
    this.row(t('opt.sound.state'), t('opt.sound.stateHelp'), badge);
    const btn = el('button', 'chip mini', t('opt.sound.testBtn'));
    this.row(t('opt.sound.test'), t('opt.sound.testHelp'), btn);
    const why = this.note('', 'opt-sound-why');
    const said = el('div', 'opt-status');
    this.body.appendChild(said);
    const keyOf = (s) => (GLYPH[s.state] ? s.state : 'none');
    const name = (s) => t(`opt.sound.st.${keyOf(s)}`);
    let timer = null;
    const paint = () => {
      if (!badge.isConnected) return clearInterval(timer);
      if (!this.isOpen) return;
      const s = this.sfx.soundState();
      const k = keyOf(s);
      badge.className = `opt-sound-st ${k}`;
      badge.textContent = `${GLYPH[k]} ${name(s)}`;
      why.textContent = [t(`opt.sound.why.${k}`), s.muted ? t('opt.sound.mutedNote') : !(s.volume > 0) ? t('opt.sound.volumeZero') : ''].filter(Boolean).join(' ');
    };
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const s = await this.sfx.testSound();
      if (s.muted) [said.textContent, said.className] = [t('opt.sound.testMuted'), 'opt-status bad'];
      else if (s.state !== 'running') [said.textContent, said.className] = [t('opt.sound.testBlocked', { state: name(s) }), 'opt-status bad'];
      else if (!(s.volume > 0)) [said.textContent, said.className] = [t('opt.sound.testZero'), 'opt-status bad'];
      else [said.textContent, said.className] = [t('opt.sound.testPlayed', { state: name(s) }), 'opt-status ok'];
      paint();
      btn.disabled = false;
    });
    paint();
    timer = setInterval(paint, 1000);
  }

  buildVisual() {
    const ultimate = this.toggle('ultimate');
    ultimate.id = 'opt-ultimate';
    ultimate.setAttribute('aria-label', t('ult.name'));
    this.row(t('ult.name'), t('ult.help'), ultimate);
    this.row(t('opt.visual.fx'), t('opt.visual.fxHelp'), this.segmented('fx', [{ value: 0, label: 'FULL' }, { value: 1, label: 'LITE' }, { value: 2, label: 'CALM' }]));
    this.row(t('opt.visual.arenaOff'), t('opt.visual.arenaOffHelp'), this.toggle('arenaOff'));
    this.row(t('opt.visual.shake'), t('opt.visual.shakeHelp'), this.toggle('shake'));
    this.row(t('opt.visual.lowFlash'), t('opt.visual.lowFlashHelp'), this.toggle('lowFlash'));
    this.row(t('opt.visual.cutin'), t('opt.visual.cutinHelp'), this.toggle('cutin'));
    // how the colour stages look (web/js/look.js): one stage fixed (AUTO: the battle's), and which stages the screen
    // shows. Only the look: the battle's stage, the COMBO box's words and the score stay
    const color = el('select', 'opt-select');
    for (const [v, label] of [['auto', t('opt.visual.colorAuto')], ...[0, 1, 2, 3, 4, 5, 6].map((i) => [String(i), t(`main.stage.${i}`)])]) {
      const o = el('option', '', label);
      o.value = v;
      color.appendChild(o);
    }
    color.value = this.prefs.colorFix == null ? 'auto' : String(this.prefs.colorFix);
    color.addEventListener('change', () => this.set('colorFix', color.value === 'auto' ? 'auto' : Number(color.value)));
    this.row(t('opt.visual.color'), t('opt.visual.colorHelp'), color);
    // one check per stage from 4 COLORS to RAINBOW MAX (MONO is always shown); unchecked = colorOff
    const stages = el('div', 'opt-inline opt-stages');
    const off = new Set(this.prefs.colorOff || []);
    for (let i = 1; i <= 6; i++) {
      const lab = el('label', 'opt-check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = !off.has(i);
      cb.dataset.stage = String(i);
      cb.addEventListener('change', () => {
        const now = [...stages.querySelectorAll('input')].filter((x) => !x.checked).map((x) => Number(x.dataset.stage));
        this.set('colorOff', now);
      });
      lab.append(cb, el('span', '', t(`main.stage.${i}`)));
      stages.appendChild(lab);
    }
    this.row(t('opt.visual.stages'), t('opt.visual.stagesHelp'), stages);
    this.row(t('opt.visual.kujira'), t('opt.visual.kujiraHelp'), this.toggle('kujira'));
    this.row(t('opt.visual.autoArena'), t('opt.visual.autoArenaHelp'), this.toggle('autoArena'));
  }

  buildAlerts() {
    this.note(t('opt.alerts.note'));
    this.row(t('opt.alerts.toast'), t('opt.alerts.toastHelp'), this.toggle('alertToast'));
    const snd = this.toggle('alertSound');
    const test = el('div', 'opt-inline');
    test.appendChild(snd);
    for (const [k, label] of [['blocked', '☠'], ['done', '🎁'], ['error', '⚠']]) {
      const b = el('button', 'chip mini', t('opt.alerts.test', { icon: label }));
      b.addEventListener('click', () => this.onTestAlert(k));
      test.appendChild(b);
    }
    this.row(t('opt.alerts.sound'), t('opt.alerts.soundHelp'), test);
    this.row(t('opt.alerts.crossCard'), t('opt.alerts.crossCardHelp'), this.toggle('crossCard'));
    const os = this.toggle('alertOS', {
      onChange: async (on) => {
        if (on && !(await this.onRequestOS())) {
          this.set('alertOS', false);
          this.show('alerts');
        }
      },
    });
    this.row(t('opt.alerts.os'), t('opt.alerts.osHelp'), os);
    this.row(t('opt.alerts.title'), t('opt.alerts.titleHelp'), this.toggle('titleBadge'));
    this.pushBlock();
  }

  // phone notifications (push.js / server/push.js): this device on or off, which moments, every device
  pushBlock() {
    const box = el('div', 'opt-push');
    this.body.appendChild(box);
    const row = (label, help, control) => {
      const r = el('div', 'opt-row');
      const lab = el('div', 'opt-label');
      lab.appendChild(el('b', '', label));
      if (help) lab.appendChild(el('small', '', help));
      r.appendChild(lab);
      if (control) r.appendChild(control);
      box.appendChild(r);
    };
    const render = async () => {
      const st = await pushState();
      if (!box.isConnected) return;
      box.replaceChildren();
      const ctl = el('div', 'opt-inline opt-push-ctl');
      const say = (key, cls = '') => ctl.appendChild(el('small', `opt-push-state ${cls}`, t(key)));
      if (!st.available) say('opt.push.noServer');
      else if (!st.secure) say('opt.push.needHttps');
      else if (st.ios && !st.standalone) say('opt.push.needHome');
      else if (!st.supported) say('opt.push.unsupported');
      else if (st.permission === 'denied') say('opt.push.denied', 'bad');
      else if (st.id) {
        say('opt.push.on', 'ok');
        const test = el('button', 'chip mini', t('opt.push.test'));
        test.addEventListener('click', async () => {
          test.disabled = true;
          try {
            const r = await api('POST', '/api/push/test', { id: st.id });
            test.textContent = t(r.results.some((x) => x.status >= 200 && x.status < 300) ? 'opt.push.testSent' : 'opt.push.testFailed');
          } catch (err) {
            test.textContent = err.message;
          }
        });
        const off = el('button', 'chip mini', t('opt.push.off'));
        off.addEventListener('click', async () => {
          off.disabled = true;
          await disablePush();
          this.tick();
          render();
        });
        ctl.append(test, off);
      } else {
        const on = el('button', 'chip', t('opt.push.enable'));
        on.addEventListener('click', async () => {
          on.disabled = true;
          try {
            await enablePush({});
            this.tick();
          } catch (err) {
            if (!err.permission) ctl.appendChild(el('small', 'opt-push-state bad', err.message));
          }
          render();
        });
        ctl.appendChild(on);
      }
      row(t('opt.push.title'), t('opt.push.help'), ctl);
      const mine = st.devices.find((d) => d.id === st.id);
      if (mine) {
        const evs = el('div', 'opt-inline');
        // (gm: a message GameMaster chose to send, its tool notify_user)
        for (const k of ['boss', 'party', 'done', 'fail', 'gm']) {
          const lab = el('label', 'opt-check');
          const cb = el('input');
          cb.type = 'checkbox';
          cb.checked = mine.events[k] !== false;
          cb.addEventListener('change', () => api('PATCH', `/api/push/${mine.id}`, { events: { [k]: cb.checked } }).catch(() => (cb.checked = !cb.checked)));
          lab.append(cb, el('span', '', t(`opt.push.ev.${k}`)));
          evs.appendChild(lab);
        }
        row(t('opt.push.events'), t('opt.push.eventsHelp'), evs);
      }
      if (st.devices.length) {
        const list = el('div', 'opt-push-devs');
        for (const d of st.devices) {
          const line = el('div', 'opt-push-dev');
          line.appendChild(el('span', '', `${d.label}${d.id === st.id ? ` · ${t('opt.push.thisDevice')}` : ''}`));
          line.appendChild(el('small', '', `${d.service} · ${new Date(d.createdAt).toLocaleDateString()}`));
          const x = el('button', 'chip mini', '✕');
          x.title = t('opt.push.remove');
          x.addEventListener('click', async () => {
            x.disabled = true;
            if (d.id === st.id) await disablePush();
            else await api('DELETE', `/api/push/${d.id}`).catch(() => {});
            render();
          });
          line.appendChild(x);
          list.appendChild(line);
        }
        row(t('opt.push.devices'), t('opt.push.devicesHelp'), list);
      }
    };
    render();
  }

  buildInput() {
    const sel = el('select', 'opt-select');
    for (const [v, label] of [['auto', t('opt.input.voiceAuto')], ['ja-JP', t('opt.input.voiceJa')], ['en-US', 'English (US)']]) {
      const o = el('option', '', label);
      o.value = v;
      sel.appendChild(o);
    }
    sel.value = this.prefs.voiceLang || 'auto';
    sel.addEventListener('change', () => this.set('voiceLang', sel.value));
    this.row(t('opt.input.voiceLang'), t('opt.input.voiceLangHelp'), sel);
    this.note(t('opt.input.voiceNote'));
  }

  buildKeys() {
    for (const [group, keys] of KEYMAP) {
      this.body.appendChild(el('div', 'opt-sub', group));
      const grid = el('div', 'opt-keys');
      for (const [k, d] of keys) {
        const r = el('div', 'opt-key');
        r.appendChild(el('kbd', '', k));
        r.appendChild(el('span', '', d));
        grid.appendChild(r);
      }
      this.body.appendChild(grid);
    }
  }

  // ── MODELS: providers as cards ─────────────────────────────────────
  async buildModels() {
    const box = el('div', 'opt-loading', t('opt.models.loading'));
    this.body.appendChild(box);
    let s;
    try {
      s = await api('GET', '/api/settings');
    } catch (err) {
      box.textContent = t('opt.models.loadFailed', { error: err.message });
      return;
    }
    if (this.current !== 'models') return;
    box.remove();
    this.renderModelsPage(s);
  }

  clearBelowTitle() {
    while (this.body.children.length > 1) this.body.lastChild.remove();
  }

  renderModelsPage(s, editing = null) {
    this.clearBelowTitle();
    // the default model: the models that can run, not the mock (for testing) unless it is the default already
    const ready = s.models.filter((m) => m.ready && (m.provider !== 'mock' || m.ref === s.defaultModel));
    const sel = el('select', 'opt-select');
    for (const m of ready) {
      const o = el('option', '', `${m.label} — ${m.providerLabel}`);
      o.value = m.ref;
      sel.appendChild(o);
    }
    sel.value = s.defaultModel;
    sel.disabled = !!s.locks.defaultModel;
    sel.addEventListener('change', async () => {
      try {
        this.renderModelsPage(await api('PUT', '/api/settings', { defaultModel: sel.value }));
        this.onModelsChanged();
        this.tick();
      } catch (err) {
        this.flash(err.message);
      }
    });
    this.row(t('opt.models.default'), s.locks.defaultModel ? t('opt.models.lockedEnv', { name: s.locks.defaultModel }) : t('opt.models.defaultHelp'), sel);
    const steps = el('input', 'opt-text short');
    Object.assign(steps, { type: 'number', min: 1, max: 1000, placeholder: t('opt.models.maxStepsNone'), value: s.maxSteps > 0 ? String(s.maxSteps) : '' });
    steps.disabled = !!s.locks.maxSteps;
    steps.addEventListener('change', async () => {
      try {
        await api('PUT', '/api/settings', { maxSteps: steps.value === '' ? 0 : Number(steps.value) });
        this.tick();
      } catch (err) {
        this.flash(err.message);
      }
    });
    this.row(t('opt.models.maxSteps'), s.locks.maxSteps ? t('opt.models.lockedEnv', { name: s.locks.maxSteps }) : t('opt.models.maxStepsHelp'), steps);
    // how long an agent's background work may go on after its answer (server/harness/claude.js): none by default
    const bgSel = el('select', 'opt-select');
    for (const m of s.bgLimits || [0, 60, 180, 600]) {
      const o = el('option', '', m ? t('opt.models.bgLimitHours', { n: m / 60 }) : t('opt.models.bgLimitNone'));
      o.value = String(m);
      bgSel.appendChild(o);
    }
    bgSel.value = String(s.bgLimitMin || 0);
    bgSel.disabled = !!(s.locks && s.locks.bgLimitMin);
    bgSel.addEventListener('change', async () => {
      try {
        await api('PUT', '/api/settings', { bgLimitMin: Number(bgSel.value) });
        this.tick();
      } catch (err) {
        this.flash(err.message);
      }
    });
    this.row(t('opt.models.bgLimit'), s.locks && s.locks.bgLimitMin ? t('opt.models.lockedEnv', { name: s.locks.bgLimitMin }) : t('opt.models.bgLimitHelp'), bgSel);
    this.body.appendChild(el('div', 'opt-sub', t('opt.hx.title')));
    this.note(t('opt.hx.about'));
    const hx = el('div', 'hx-list');
    this.body.appendChild(hx);
    this.loadHarnesses(hx);
    this.body.appendChild(el('div', 'opt-sub', t('opt.models.providers')));
    for (const p of s.providers) this.body.appendChild(this.providerCard(s, p, editing && editing.id === p.id ? editing : null));
    if (editing && editing.isNew) this.body.appendChild(this.providerCard(s, editing.draft, editing));
    const add = el('div', 'pv-add');
    add.appendChild(el('span', '', t('opt.models.addProvider')));
    for (const pr of s.presets.filter((x) => !s.providers.some((p) => p.id === x.id))) {
      const b = el('button', 'chip mini', pr.label);
      b.addEventListener('click', () => this.renderModelsPage(s, { id: pr.id, isNew: true, draft: { id: pr.id, label: pr.label, baseURL: pr.baseURL, models: [], noKey: !!pr.noKey, keySource: '', hasKey: false } }));
      add.appendChild(b);
    }
    const custom = el('button', 'chip mini', t('opt.models.custom'));
    custom.addEventListener('click', () => this.renderModelsPage(s, { id: '', isNew: true, custom: true, draft: { id: '', label: '', baseURL: 'https://', models: [], keySource: '', hasKey: false } }));
    add.appendChild(custom);
    this.body.appendChild(add);
    this.note(t('opt.models.keyNote', { dir: htmlText(s.dataDir) }));
    if (editing) {
      const card = this.body.querySelector('.pv.editing');
      if (card) card.scrollIntoView({ block: 'nearest' });
    }
  }

  // ── external harnesses: Claude Code / Codex run their own agent loop; we drive them ──
  async loadHarnesses(box, { poll = 0 } = {}) {
    let r;
    try {
      r = await api('GET', '/api/harnesses');
    } catch (err) {
      box.textContent = t('opt.readFailed', { error: err.message });
      return;
    }
    if (this.current !== 'models' || !box.isConnected) return;
    const open = !!box.querySelector('.hx-more[open]');
    box.innerHTML = '';
    // the trial agents that are not on this PC fold under one line (server/harness/acp-list.js); the rest show.
    // The folded line stands where its first agent is, so the server's order holds (Gemini CLI stays last).
    const folded = r.harnesses.filter((h) => h.trial && h.installed === false);
    let more = null;
    for (const h of r.harnesses) {
      if (!folded.includes(h)) box.appendChild(this.harnessCard(box, h));
      else if (!more) {
        more = el('details', 'hx-more');
        more.open = open;
        more.appendChild(el('summary', '', t('opt.hx.trialMore', { n: folded.length, names: folded.map((x) => x.label).join(' · ') })));
        for (const x of folded) more.appendChild(this.harnessCard(box, x));
        box.appendChild(more);
      }
    }
    // keep checking while a status is still loading or a login terminal is open
    const busy = r.harnesses.some((h) => h.checking || h.installed == null);
    if (busy || poll > 0) {
      clearTimeout(this.hxTimer);
      this.hxTimer = setTimeout(() => this.loadHarnesses(box, { poll: Math.max(0, poll - 1) }), busy ? 1500 : 4000);
    }
  }

  harnessCard(box, h) {
    const card = el('div', `pv hx${h.loggedIn ? ' ok' : ''}`);
    const head = el('div', 'pv-head');
    head.innerHTML = '<b></b><code></code><span class="pv-url"></span><span class="pv-key"></span><span class="pv-actions"></span>';
    head.querySelector('b').textContent = h.label;
    head.querySelector('code').textContent = h.id;
    // a trial agent (server/harness/acp-list.js): the mark after its name
    if (h.trial) head.querySelector('code').after(Object.assign(el('span', 'hx-trial', t('ns.badge.trial')), { title: t('ns.badge.trialHelp') }));
    head.querySelector('.pv-url').textContent = h.version ? `v${h.version}` : '';
    const state = head.querySelector('.pv-key');
    if (h.installed == null || h.checking) [state.className, state.textContent] = ['pv-key', t('opt.hx.checking')];
    else if (!h.installed) [state.className, state.textContent] = ['pv-key warn', t('opt.hx.notInstalled')];
    else if (!h.loggedIn) [state.className, state.textContent] = ['pv-key warn', t('opt.hx.notLoggedIn')];
    else [state.className, state.textContent] = ['pv-key ok', t('opt.hx.loggedIn', { plan: [h.account && h.account.method, h.account && h.account.plan].filter(Boolean).join(' · ') || '—' })];
    const actions = head.querySelector('.pv-actions');
    const act = (label, fn, cls = 'chip mini') => {
      const b = el('button', cls, label);
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          await fn();
        } catch (err) {
          this.flash(err.message);
        }
        b.disabled = false;
      });
      actions.appendChild(b);
      return b;
    };
    if (h.installed && !h.loggedIn) {
      for (const m of h.loginMethods || []) {
        act(h.trial ? t('opt.hx.trialLogin') : t(`opt.hx.login.${h.id}.${m}`), async () => {
          const r = await api('POST', `/api/harnesses/${h.id}/login`, { method: m });
          this.tick();
          card.appendChild(el('div', 'hx-msg', r.opened ? t('opt.hx.loginOpened') : t('opt.hx.loginFailed')));
          this.loadHarnesses(box, { poll: 30 });
        }, 'chip mini hx-login');
      }
    }
    if (h.installed && h.loggedIn) {
      act(t('opt.hx.logout'), async () => {
        await api('POST', `/api/harnesses/${h.id}/logout`, {});
        this.loadHarnesses(box);
        this.onModelsChanged();
      });
    }
    act(t('opt.hx.refresh'), async () => {
      await api('POST', `/api/harnesses/${h.id}/refresh`, {});
      await this.loadHarnesses(box);
      this.onModelsChanged();
      this.tick();
    });
    card.appendChild(head);
    if (h.installed === false) {
      const n = el('div', 'hx-msg');
      n.innerHTML = h.trial ? t('opt.hx.trialInstall', { label: htmlText(h.label), cmd: htmlText(h.installHint) }) : t(`opt.hx.install.${h.id}`);
      card.appendChild(n);
    }
    // Gemini CLI: which sign-in still works (shown whether or not it is installed)
    if (h.id === 'gemini') card.appendChild(el('div', 'hx-msg hx-trial-note', t('opt.hx.note.gemini')));
    // a trial agent: what is not checked, what does not work yet, and what it is not used for
    if (h.trial) {
      const names = (h.missing || []).map((k) => t(`opt.hx.missing.${k}`));
      // (checked: the real CLI's version a turn was tried with, server/harness/acp-list.js)
      card.appendChild(el('div', 'hx-msg hx-trial-note', h.checked ? t('opt.hx.trialChecked', { version: h.checked, missing: names.join(' · ') || '—' }) : t('opt.hx.trialNote', { missing: names.join(' · ') || '—' })));
      if (h.helper === false) card.appendChild(el('div', 'hx-msg hx-trial-note', t('opt.hx.noHelper', { label: h.label })));
    }
    // may be the backstage model: only when chosen (Antigravity), or 'auto' too (server/harness/acp-agents.js BACKSTAGE_AUTO)
    if (h.helper !== false && (h.backstage === 'chosen' || h.backstage === 'auto')) {
      card.appendChild(el('div', h.trial ? 'hx-msg hx-trial-note' : 'hx-msg', t(h.backstage === 'auto' ? 'opt.hx.backstageAuto' : 'opt.hx.backstageChosen', { label: h.label })));
    }
    if (h.models && h.models.length) {
      const list = el('div', 'hx-models');
      list.appendChild(el('span', 'hx-models-label', t('opt.hx.models', { n: h.models.length })));
      for (const m of h.models) {
        const c = el('span', 'hx-model', m.label);
        c.title = [m.id, m.description, m.efforts ? `◎ ${m.efforts.join(' / ')}` : ''].filter(Boolean).join('\n');
        list.appendChild(c);
      }
      card.appendChild(list);
    } else if (h.installed && h.loggedIn && !h.checking) {
      card.appendChild(el('div', 'hx-msg', t('opt.hx.noModels')));
    }
    if (h.error) card.appendChild(el('div', 'hx-msg bad', h.error));
    // how USAGE reads this harness (server/usage.js harnessItem)
    if (h.installed) card.appendChild(el('div', 'pv-usage', h.trial ? t((h.missing || []).includes('usage') ? 'opt.hx.usage.trialNone' : 'opt.hx.usage.trialRead') : t(`opt.hx.usage.${h.id}`)));
    return card;
  }

  keyStatus(p) {
    if (p.kind === 'mock') return ['ok', t('opt.key.demo')];
    if (p.keySource === 'saved') return ['ok', t('opt.key.saved', { hint: p.keyHint })];
    if (p.keySource && p.keySource.startsWith('env:')) return ['ok', t('opt.key.envNamed', { name: p.keySource.slice(4) })];
    if (p.keySource === 'env') return ['ok', t('opt.key.env')];
    if (p.noKey) return ['ok', t('opt.key.local')];
    return ['warn', t('opt.key.missing')];
  }

  providerCard(s, p, editing) {
    const card = el('div', `pv${editing ? ' editing' : ''}`);
    const head = el('div', 'pv-head');
    const [kc, kt] = this.keyStatus(p);
    head.innerHTML = `<b></b><code></code><span class="pv-url"></span><span class="pv-key ${kc}"></span><span class="pv-actions"></span>`;
    head.querySelector('b').textContent = p.label || t('opt.pv.newProvider');
    head.querySelector('code').textContent = p.id || t('opt.pv.noId');
    head.querySelector('.pv-url').textContent = p.baseURL || '';
    head.querySelector('.pv-key').textContent = editing && editing.isNew ? '' : kt;
    const actions = head.querySelector('.pv-actions');
    card.appendChild(head);
    if (!editing) {
      if (p.kind !== 'mock' && !p.locked) {
        const edit = el('button', 'chip mini', t('opt.pv.edit'));
        edit.addEventListener('click', () => this.renderModelsPage(s, { id: p.id }));
        actions.appendChild(edit);
        if (!p.builtin || p.customModels || p.keySource === 'saved') {
          const del = el('button', 'chip mini danger', p.builtin ? t('opt.pv.reset') : t('opt.pv.delete'));
          del.title = p.builtin ? t('opt.pv.resetTitle') : t('opt.pv.deleteTitle');
          del.addEventListener('click', async () => {
            if (!del.classList.contains('armed')) {
              del.classList.add('armed');
              del.textContent = p.builtin ? t('opt.pv.resetConfirm') : t('opt.pv.deleteConfirm');
              setTimeout(() => {
                del.classList.remove('armed');
                del.textContent = p.builtin ? t('opt.pv.reset') : t('opt.pv.delete');
              }, 3000);
              return;
            }
            try {
              this.renderModelsPage(await api('DELETE', `/api/settings/providers/${p.id}`));
              this.onModelsChanged();
            } catch (err) {
              this.flash(err.message);
            }
          });
          actions.appendChild(del);
        }
      } else if (p.locked) actions.appendChild(el('span', 'opt-dim', t('opt.pv.locked')));
      const chips = el('div', 'pv-models');
      for (const m of p.models) {
        const c = el('span', 'pv-model');
        c.innerHTML = `<b></b><small></small>${m.vision ? '<i class="mb">🖼</i>' : ''}${m.efforts ? '<i class="mb">◎</i>' : ''}`;
        c.querySelector('b').textContent = m.label;
        c.querySelector('small').textContent = m.label !== m.id ? m.id : '';
        chips.appendChild(c);
      }
      if (!p.models.length) chips.appendChild(el('span', 'opt-dim', t('opt.pv.noModels')));
      card.appendChild(chips);
      // how USAGE reads this provider (server/usage-way.js: by the host of its base URL, not by its name)
      if (p.usageWay) card.appendChild(el('div', 'pv-usage', t(`opt.pv.usage.${p.usageWay}`)));
      return card;
    }
    // ── edit form ──
    const form = el('div', 'pv-form');
    const field = (label, input, help = '') => {
      const r = el('label', 'pv-field');
      r.appendChild(el('span', '', label));
      r.appendChild(input);
      if (help) r.appendChild(el('small', '', help));
      form.appendChild(r);
      return input;
    };
    const inp = (value, placeholder = '', type = 'text') => {
      const i = el('input', 'opt-text');
      Object.assign(i, { value: value || '', placeholder, type, spellcheck: false, autocomplete: 'off' });
      return i;
    };
    const idIn = editing.custom ? field('Provider ID', inp('', 'my-gateway'), t('opt.pv.idHelp')) : null;
    const labelIn = field(t('opt.pv.label'), inp(p.label, 'My Gateway'));
    const urlIn = field('Base URL', inp(p.baseURL, 'https://…/v1'), t('opt.pv.urlHelp'));
    const keyIn = field(t('opt.pv.apiKey'), inp('', p.hasKey ? t('opt.pv.keyChange', { hint: p.keyHint || t('opt.pv.keySaved') }) : p.noKey ? t('opt.pv.keyNotNeeded') : 'sk-…', 'password'), p.keySource && p.keySource.startsWith('env:') ? t('opt.pv.keyEnvFallback', { name: p.keySource.slice(4) }) : '');
    let clearKey = false;
    if (p.keySource === 'saved') {
      const clr = el('button', 'chip mini danger', t('opt.pv.clearKey'));
      clr.addEventListener('click', () => {
        clearKey = !clearKey;
        clr.classList.toggle('armed', clearKey);
        clr.textContent = clearKey ? t('opt.pv.clearKeyArmed') : t('opt.pv.clearKey');
      });
      form.appendChild(clr);
    }
    form.appendChild(el('div', 'opt-sub', t('opt.pv.models')));
    const rows = el('div', 'pv-rows');
    const addRow = (m = {}) => {
      const r = el('div', 'pv-row');
      r.innerHTML = `<input class="opt-text mid" placeholder="${t('opt.pv.modelIdPlaceholder')}"><input class="opt-text mid" placeholder="${t('opt.pv.modelLabelPlaceholder')}"><label class="pv-chk" title="${t('opt.pv.visionTitle')}"><input type="checkbox"> ${t('opt.pv.vision')}</label><label class="pv-chk" title="${t('opt.pv.effortTitle')}"><input type="checkbox"> ${t('opt.pv.effort')}</label><button class="chip mini danger" title="${t('opt.pv.removeRow')}">×</button>`;
      const [id, label] = r.querySelectorAll('input.opt-text');
      const [vis, eff] = r.querySelectorAll('input[type=checkbox]');
      id.value = m.id || '';
      label.value = m.label && m.label !== m.id ? m.label : '';
      vis.checked = !!m.vision;
      eff.checked = !!m.efforts;
      r.querySelector('button').addEventListener('click', () => r.remove());
      rows.appendChild(r);
      return r;
    };
    p.models.forEach((m) => addRow(m));
    if (!p.models.length) addRow();
    form.appendChild(rows);
    const tools = el('div', 'pv-tools');
    const plus = el('button', 'chip mini', t('opt.pv.addRow'));
    plus.addEventListener('click', () => addRow().querySelector('input').focus());
    const disc = el('button', 'chip mini', t('opt.pv.discover'));
    const found = el('div', 'pv-found');
    disc.addEventListener('click', async () => {
      found.textContent = t('opt.pv.discovering');
      try {
        const id = (idIn && idIn.value.trim()) || p.id || 'custom';
        const r = await api('POST', `/api/settings/providers/${encodeURIComponent(id)}/discover`, { baseURL: urlIn.value.trim(), apiKey: keyIn.value.trim() });
        found.innerHTML = '';
        if (!r.ids.length) found.textContent = t('opt.pv.discoverNone');
        const have = () => [...rows.querySelectorAll('.pv-row')].map((x) => x.querySelector('input').value.trim());
        for (const mid of r.ids) {
          const c = el('button', `pv-pick${have().includes(mid) ? ' on' : ''}`, mid);
          c.addEventListener('click', () => {
            const existing = [...rows.querySelectorAll('.pv-row')].find((x) => x.querySelector('input').value.trim() === mid);
            if (existing) existing.remove();
            else {
              const blank = [...rows.querySelectorAll('.pv-row')].find((x) => !x.querySelector('input').value.trim());
              if (blank) blank.querySelector('input').value = mid;
              else addRow({ id: mid });
            }
            c.classList.toggle('on', have().includes(mid));
          });
          found.appendChild(c);
        }
      } catch (err) {
        found.textContent = t('opt.pv.discoverFailed', { error: err.message });
      }
    });
    tools.append(plus, disc);
    form.appendChild(tools);
    form.appendChild(found);
    const bar = el('div', 'opt-save');
    const save = el('button', 'chip save', t('opt.pv.save'));
    const cancel = el('button', 'chip', t('opt.pv.cancel'));
    const status = el('span', 'opt-status', '');
    cancel.addEventListener('click', () => this.renderModelsPage(s));
    save.addEventListener('click', async () => {
      const id = idIn ? idIn.value.trim() : p.id;
      const models = [...rows.querySelectorAll('.pv-row')]
        .map((r) => {
          const [mid, label] = r.querySelectorAll('input.opt-text');
          const [vis, eff] = r.querySelectorAll('input[type=checkbox]');
          return { id: mid.value.trim(), label: label.value.trim(), vision: vis.checked, efforts: eff.checked ? ['off', 'low', 'medium', 'high'] : null };
        })
        .filter((m) => m.id);
      const body = { label: labelIn.value.trim(), baseURL: urlIn.value.trim(), models };
      if (keyIn.value.trim()) body.apiKey = keyIn.value.trim();
      if (clearKey) body.clearKey = true;
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id || '')) {
        status.textContent = t('opt.pv.badId');
        status.className = 'opt-status bad';
        return;
      }
      save.disabled = true;
      try {
        const next = await api('PUT', `/api/settings/providers/${id}`, body);
        this.onModelsChanged();
        this.tick();
        this.renderModelsPage(next);
      } catch (err) {
        status.textContent = `✗ ${err.message}`;
        status.className = 'opt-status bad';
        save.disabled = false;
      }
    });
    bar.append(save, cancel, status);
    form.appendChild(bar);
    card.appendChild(form);
    setTimeout(() => (idIn || keyIn).focus(), 30);
    return card;
  }

  flash(msg) {
    const n = this.note(`✗ ${htmlText(msg)}`, 'bad');
    setTimeout(() => n.remove(), 4000);
  }

  // ── INSTRUCTIONS: the user-global AGENTS.md ─────────────────────────
  async buildInstructions() {
    let d;
    try {
      d = await api('GET', '/api/instructions');
    } catch (err) {
      this.note(t('opt.readFailed', { error: htmlText(err.message) }));
      return;
    }
    if (this.current !== 'instructions') return;
    this.note(t('opt.ins.note'));
    const box = el('div', 'ins-editor');
    const head = el('div', 'ins-head');
    head.appendChild(el('code', 'opt-path', d.path));
    const count = el('span', 'ins-count');
    head.appendChild(count);
    const ta = el('textarea', 'ins-text');
    ta.value = d.text;
    ta.spellcheck = false;
    ta.placeholder = [t('opt.ins.exampleHead'), t('opt.ins.example1'), t('opt.ins.example2'), t('opt.ins.example3'), t('opt.ins.example4')].join('\n');
    const foot = el('div', 'ins-foot');
    const state = el('span', 'ins-state');
    const revert = el('button', 'chip mini', t('opt.ins.revert'));
    const save = el('button', 'chip', t('opt.ins.save'));
    let saved = d.text;
    const sync = () => {
      const bytes = new TextEncoder().encode(ta.value).length;
      const dirty = ta.value !== saved;
      count.textContent = `${(bytes / 1024).toFixed(1)} / ${d.max / 1024} KB`;
      count.classList.toggle('over', bytes > d.max);
      save.disabled = !dirty || bytes > d.max;
      revert.disabled = !dirty;
      state.textContent = dirty ? t('opt.ins.dirty') : saved.trim() ? t('opt.ins.saved') : t('opt.ins.empty');
      state.className = `ins-state ${dirty ? 'dirty' : 'ok'}`;
    };
    ta.addEventListener('input', sync);
    ta.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if (!save.disabled) save.click();
      } else if (e.key === 'Escape' && ta.value !== saved) {
        // don't lose an unsaved edit to Esc: the first one only steps out of the box
        e.stopPropagation();
        ta.blur();
        state.textContent = t('opt.ins.dirtyEsc');
      }
    });
    revert.addEventListener('click', () => {
      ta.value = saved;
      sync();
    });
    save.addEventListener('click', async () => {
      try {
        const r = await api('PUT', '/api/instructions', { text: ta.value });
        saved = r.text;
        ta.value = r.text;
        sync();
        this.tick();
        this.onInstructionsChanged();
        state.textContent = r.exists ? t('opt.ins.savedNext') : t('opt.ins.cleared');
      } catch (err) {
        this.flash(err.message);
      }
    });
    foot.append(state, revert, save);
    box.append(head, ta, foot);
    this.body.appendChild(box);
    sync();
    this.note(t('opt.ins.folderNote'));
  }

  // ── FOLDERS: the registered project folders ─────────────────────────
  async buildFolders() {
    let w;
    try {
      w = await api('GET', '/api/workspaces');
    } catch (err) {
      this.note(t('opt.readFailed', { error: htmlText(err.message) }));
      return;
    }
    if (this.current !== 'folders') return;
    this.renderFolders(w);
  }

  renderFolders(w) {
    this.clearBelowTitle();
    this.note(t('opt.folders.note'));
    for (const f of w.list) {
      const r = el('div', 'opt-row');
      const lab = el('div', 'opt-label');
      lab.appendChild(el('b', '', t(f.isDefault ? 'opt.folders.nameDefault' : 'opt.folders.name', { name: f.name })));
      lab.appendChild(el('small', '', `${f.path}${f.branch ? `  ⎇ ${f.branch}` : ''}${f.sessions ? ` · ${t('opt.folders.sessions', { n: f.sessions })}` : ''}${f.exists ? '' : ` · ${t('opt.folders.missing')}`}`));
      r.appendChild(lab);
      if (!f.isDefault) {
        const rm = el('button', 'chip mini', t('opt.folders.remove'));
        rm.title = t('opt.folders.removeTitle');
        rm.addEventListener('click', async () => this.renderFolders(await api('DELETE', `/api/workspaces?path=${encodeURIComponent(f.path)}`)));
        r.appendChild(rm);
      }
      this.body.appendChild(r);
    }
    const add = el('button', 'chip', t('opt.folders.add'));
    add.addEventListener('click', () => {
      add.remove();
      const fb = new FolderBrowser({
        start: w.last,
        onChoose: async (p) => {
          try {
            this.renderFolders(await api('POST', '/api/workspaces', { path: p }));
            this.tick();
          } catch (err) {
            this.flash(err.message);
          }
        },
      });
      this.body.appendChild(fb.root);
    });
    this.body.appendChild(add);
  }

  async buildSafety() {
    const sess = this.getSession();
    // the permission mode new sessions start with (never FULL: that one is chosen per session)
    const sel = el('select', 'opt-select');
    for (const p of PERMS.filter((x) => x.id !== 'full')) {
      const o = el('option', '', `${p.icon} ${p.label}`);
      o.value = p.id;
      sel.appendChild(o);
    }
    sel.disabled = true;
    api('GET', '/api/settings')
      .then((s) => {
        sel.value = s.defaultPermission || 'ask';
        sel.disabled = false;
      })
      .catch(() => {});
    sel.addEventListener('change', async () => {
      try {
        await api('PUT', '/api/settings', { defaultPermission: sel.value });
        this.tick();
      } catch (err) {
        this.flash(err.message);
      }
    });
    this.row(t('opt.safety.defaultPerm'), t('opt.safety.defaultPermHelp'), sel);
    this.note(t('opt.safety.permNote'));
    this.body.appendChild(el('div', 'opt-sub', t('opt.safety.always')));
    const list = el('div', 'opt-chips');
    // entries: { key, tool, head? } — a command is allowed by its head ("node scripts/"), any other tool as a whole
    const always = (sess && sess.always) || [];
    if (!always.length) list.appendChild(el('span', 'opt-dim', t('opt.safety.alwaysNone')));
    for (const entry of always) {
      const e = typeof entry === 'string' ? { key: entry, tool: entry } : entry;
      const c = el('span', 'opt-chip');
      if (e.head) {
        const [before, after = ''] = t(e.ro ? 'opt.safety.alwaysCmdRo' : 'opt.safety.alwaysCmd', { head: '\u0000' }).split('\u0000');
        const label = el('span', '');
        label.append(before, el('code', '', e.head), after);
        c.appendChild(label);
      } else {
        c.appendChild(el('code', '', String(e.tool || e.key).replace(/^(use_equipment|mcp):/, '')));
      }
      const x = el('button', 'chip mini', t('opt.safety.revoke'));
      x.addEventListener('click', async () => {
        await this.onRevoke(sess.id, e.key);
        c.remove();
      });
      c.appendChild(x);
      list.appendChild(c);
    }
    this.body.appendChild(list);
    this.note(t('opt.safety.alwaysNote'));
    this.body.appendChild(el('div', 'opt-sub', t('opt.safety.gated')));
    const grid = el('div', 'opt-keys');
    for (const [k, d] of [['write_file', t('opt.safety.writeFile')], ['edit_file', t('opt.safety.editFile')], ['run_command', t('opt.safety.runCommand')]]) {
      const r = el('div', 'opt-key');
      r.appendChild(el('kbd', '', k));
      r.appendChild(el('span', '', d));
      grid.appendChild(r);
    }
    this.body.appendChild(grid);
    this.note(t('opt.safety.dangerNote'));
    let auto = false;
    try {
      auto = (await api('GET', '/api/settings')).autoApprove;
    } catch {
      auto = false;
    }
    if (this.current !== 'safety') return;
    this.row(t('opt.safety.auto'), auto ? t('opt.safety.autoOn') : t('opt.safety.autoOff'), el('b', auto ? 'c-red' : 'c-mint', auto ? 'ON' : 'OFF'));
  }

  buildExtensions() {
    extensionsSection(this.body, { tick: () => this.tick(), flash: (m) => this.flash(m) });
  }

  async buildData() {
    let s = null;
    try {
      s = await api('GET', '/api/settings');
    } catch {
      s = null;
    }
    if (this.current !== 'data') return;
    // the server's own restart (web/js/restart.js: its confirming screen)
    const rs = el('button', 'chip', t('restart.optBtn'));
    rs.addEventListener('click', () => this.onRestart());
    this.row(t('restart.optLabel'), t('restart.optHelp'), rs);
    if (s) this.row(t('opt.data.dir'), t('opt.data.dirHelp'), el('code', 'opt-path', s.sessionsDir));
    if (s) this.storageRows(s);
    this.signinRow();
    const exp = el('button', 'chip', t('opt.data.exportBtn'));
    exp.addEventListener('click', () => this.onExport());
    this.row(t('opt.data.export'), t('opt.data.exportHelp'), exp);
    this.note(t('opt.data.archiveNote'));
    if (s) this.usageAutoRow(s);
    if (s) this.crunchShRow(s);
    this.updateRow();
    this.kernelRow();
    this.diagnosticsRow();
    this.savePointsRow();
  }

  kernelRow() {
    const box = el('div', 'opt-kernel-state', t('opt.kernel.loading'));
    box.setAttribute('aria-live', 'polite');
    this.row(t('opt.kernel.label'), t('opt.kernel.help'), null);
    this.body.appendChild(box);
    // line 1: what is used ("v0.4.0 を使用中"); then plain sentences: where it came from and whether it fits this app
    const show = (k) => {
      const lines = [];
      if (k.available) {
        lines.push([t('opt.kernel.using', { v: k.version }), k.matches ? '' : t('opt.kernel.mismatch')].filter(Boolean).join(' · '));
        const from = { local: t('opt.kernel.fromLocal'), release: t('opt.kernel.fromRelease'), env: t('opt.kernel.fromEnv') }[k.source] || '';
        const fit = k.matches ? t('opt.kernel.fits') : k.expectedVersion ? t('opt.kernel.needs', { v: k.expectedVersion }) : '';
        lines.push(t('opt.kernel.detail', { from, fit }).trim());
      } else if (k.disabled) lines.push(t('opt.kernel.off'));
      else lines.push(k.expectedVersion ? t('opt.kernel.missing', { v: k.expectedVersion }) : t('opt.kernel.missingAny'));
      if (k.staleLocal) lines.push(k.staleLocal.version ? t('opt.kernel.ignored', { v: k.staleLocal.version }) : t('opt.kernel.ignoredUnknown'));
      if (k.disabled) lines.push(t('opt.kernel.enable'));
      else if (k.available && k.source === 'env' && !k.matches) lines.push(t('opt.kernel.changeOverride'));
      else if (!k.available) lines.push(t(k.staleLocal ? 'opt.kernel.download' : 'opt.kernel.install'));
      box.replaceChildren(...lines.filter(Boolean).map((text, i) => el(i ? 'small' : 'b', '', text)));
    };
    api('GET', '/api/kernel').then(show).catch(() => { box.textContent = t('opt.kernel.error'); });
  }

  // the LAN sign-in (server/signin.js): whether the server is open past this PC, the token (hidden until "show"), a new
  // token (every browser signed in with the old one has to sign in again), and a QR code for a phone (hidden until
  // "show": its URL carries the token after #). Only on this PC (127.0.0.1); elsewhere the row says so
  signinRow() {
    this.row(t('opt.signin.label'), t('opt.signin.help'), null);
    const box = el('div', 'opt-signin');
    this.body.appendChild(box);
    const chip = (text) => {
      const b = el('button', 'chip', text);
      b.type = 'button';
      return b;
    };
    (async () => {
      let st = null;
      try {
        st = await api('GET', '/api/signin');
      } catch {
        st = null;
      }
      if (this.current !== 'data' || !box.isConnected) return;
      if (!st || !st.local) {
        box.appendChild(el('p', 'opt-signin-note', t('opt.signin.notHere')));
        return;
      }
      const lan = st.lan || { open: false, host: '', urls: [] };
      box.appendChild(el('p', `opt-signin-state ${lan.open ? 'open' : 'closed'}`, lan.open ? t('opt.signin.open', { host: lan.host }) : t('opt.signin.closed')));
      // the token: hidden until "show"
      let token = '';
      const HIDDEN = '•'.repeat(24);
      const code = el('code', 'opt-signin-token', HIDDEN);
      const show = chip(t('opt.signin.show'));
      const copy = chip(t('opt.signin.copy'));
      const rot = chip(t('opt.signin.rotate'));
      const said = el('small', 'opt-signin-said', '');
      copy.hidden = true;
      const tokRow = el('div', 'opt-signin-row');
      tokRow.append(code, show, copy, rot);
      box.append(el('b', 'opt-signin-h', t('opt.signin.token')), tokRow, said);
      const paint = (shown) => {
        code.textContent = shown ? token : HIDDEN;
        code.classList.toggle('shown', shown);
        show.textContent = shown ? t('opt.signin.hide') : t('opt.signin.show');
        copy.hidden = !shown;
      };
      show.addEventListener('click', async () => {
        if (code.classList.contains('shown')) return paint(false);
        try {
          token = (await api('POST', '/api/signin/show', {})).token || '';
          paint(true);
        } catch (err) {
          this.flash(err.message);
        }
      });
      copy.addEventListener('click', async () => {
        let ok = false;
        try {
          await navigator.clipboard.writeText(token);
          ok = true;
        } catch {
          ok = false;
        }
        said.textContent = ok ? t('opt.signin.copied') : t('opt.signin.copyFail');
      });
      rot.addEventListener('click', async () => {
        if (!confirm(t('opt.signin.rotateConfirm'))) return;
        resetQr();
        try {
          token = (await api('POST', '/api/signin/rotate', {})).token || '';
          paint(code.classList.contains('shown'));
          said.textContent = t('opt.signin.rotated');
          if (qrRequested && box.isConnected && !this.root.hidden) drawQr();
        } catch (err) {
          clearQr();
          this.flash(err.message);
        }
      });
      // the QR code: for an address the request guard lets in (CRUNCH_ALLOWED_HOSTS)
      const allowed = lan.urls.filter((u) => u.allowed);
      box.appendChild(el('b', 'opt-signin-h', t('opt.signin.qr')));
      let qrImg = null;
      let qrBtn = null;
      let qrRequested = false;
      let pick = null;
      let generation = 0;
      let objectUrl = null;
      // Also release the Blob if the dialog is removed outside close() or show().
      const detached = new MutationObserver(() => {
        if (!qrImg.isConnected || this.root.hidden || qrImg.hidden) clearQr();
      });
      const resetQr = () => {
        generation++;
        detached.disconnect();
        if (qrImg) qrImg.hidden = true;
        qrImg?.removeAttribute('src');
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = null;
        cap.textContent = '';
      };
      const clearQr = () => {
        resetQr();
        qrRequested = false;
        if (qrBtn) qrBtn.textContent = t('opt.signin.qrShow');
      };
      this.clearQr = clearQr;
      const drawQr = async () => {
        resetQr();
        const current = generation;
        qrRequested = true;
        qrBtn.textContent = t('opt.signin.qrHide');
        try {
          const { svg, url } = await api('POST', '/api/signin/qr', { url: pick.value });
          if (current !== generation || !box.isConnected || this.root.hidden) return;
          const blob = new Blob([svg], { type: 'image/svg+xml' });
          objectUrl = URL.createObjectURL(blob);
          qrImg.src = objectUrl;
          qrImg.hidden = false;
          for (let node = qrImg.parentNode; node; node = node.parentNode) detached.observe(node, { childList: true });
          detached.observe(this.root, { childList: true, attributes: true, attributeFilter: ['hidden'] });
          detached.observe(qrImg, { attributes: true, attributeFilter: ['hidden'] });
          cap.textContent = url;
        } catch (err) {
          if (current !== generation) return;
          clearQr();
          if (box.isConnected) cap.textContent = err.message;
        }
      };
      const cap = el('small', 'opt-signin-cap', '');
      if (!allowed.length) {
        const others = lan.urls.map((u) => u.url.replace(/^http:\/\//, '')).join(', ');
        box.appendChild(el('p', 'opt-signin-note', t('opt.signin.noUrl', { hosts: others || '—' })));
      } else {
        pick = el('select', 'opt-signin-url');
        for (const u of allowed) pick.appendChild(Object.assign(el('option', '', u.url), { value: u.url }));
        qrBtn = chip(t('opt.signin.qrShow'));
        const qrRow = el('div', 'opt-signin-row');
        qrRow.append(pick, qrBtn);
        qrImg = el('img', 'opt-signin-qrimg');
        qrImg.alt = t('opt.signin.qrAlt');
        qrImg.hidden = true;
        qrBtn.addEventListener('click', () => qrRequested ? clearQr() : drawQr());
        pick.addEventListener('change', () => qrRequested && drawQr());
        box.append(qrRow, qrImg, cap);
      }
      box.appendChild(el('small', 'opt-signin-note', t('opt.signin.note')));
    })();
  }

  // ── STORAGE (server/storage.js): the sizes and the free space, the deleting by itself (days), the free space that is
  // told, and "clean now": what would be deleted is shown first, by group, and goes only after "Delete" ──
  storageRows(s) {
    this.body.appendChild(el('div', 'opt-sub', t('opt.storage.title')));
    this.row(t('opt.storage.sizes'), t('opt.storage.sizesHelp'), null);
    const box = el('div', 'st-box', t('opt.storage.loading'));
    box.setAttribute('aria-live', 'polite');
    this.body.appendChild(box);
    const load = async (fresh = false) => {
      box.replaceChildren(el('small', '', t('opt.storage.loading')));
      try {
        const r = await api('GET', `/api/storage${fresh ? '?fresh=1' : ''}`);
        if (this.current !== 'data' || !box.isConnected) return;
        this.paintStorage(box, r, () => load(true));
      } catch (err) {
        if (box.isConnected) box.replaceChildren(el('small', 'st-bad', t('opt.storage.error', { error: err.message })));
      }
    };
    load();
    const select = (choices, value, label) => {
      const sel = el('select', 'opt-select');
      for (const v of choices) {
        const o = el('option', '', label(v));
        o.value = String(v);
        sel.appendChild(o);
      }
      sel.value = String(value);
      return sel;
    };
    const save = (sel, key) =>
      sel.addEventListener('change', async () => {
        try {
          await api('PUT', '/api/settings', { [key]: Number(sel.value) });
          this.tick();
        } catch (err) {
          this.flash(err.message);
        }
      });
    // the deleting by itself
    const auto = select(s.cleanupChoices || [0, 1, 3, 7, 14, 30], s.cleanupDays != null ? s.cleanupDays : 7, (d) => (d ? t('opt.storage.days', { n: d }) : t('opt.storage.off')));
    save(auto, 'cleanupDays');
    this.row(t('opt.storage.auto'), t('opt.storage.autoHelp'), auto);
    // the free space that is told (the bar on the page, GameMaster's inbox)
    const low = select(s.lowDiskChoices || [0, 2, 5, 10, 20], s.lowDiskGb != null ? s.lowDiskGb : 5, (g) => (g ? t('opt.storage.gb', { n: g }) : t('opt.storage.off')));
    save(low, 'lowDiskGb');
    this.row(t('opt.storage.low'), t('opt.storage.lowHelp'), low);
    // clean now: the days, then what would go
    const days = select([1, 3, 7, 14, 30], s.cleanupDays || 7, (d) => t('opt.storage.notUsed', { n: d }));
    const look = el('button', 'chip', t('opt.storage.look'));
    const ctl = el('div', 'st-ctl');
    ctl.append(days, look);
    this.row(t('opt.storage.now'), t('opt.storage.nowHelp'), ctl);
    const pv = el('div', 'st-preview');
    pv.hidden = true;
    this.body.appendChild(pv);
    look.addEventListener('click', () => this.storagePreview(pv, Number(days.value), () => load(true)));
  }

  // the sizes: each drive's free space, the four places, the biggest scratch folders, the last delete
  paintStorage(box, r, again) {
    const hours = (at) => Math.max(0, (Date.now() - at) / 3600000);
    const ago = (at) => (!at ? '' : hours(at) < 24 ? t('opt.storage.hoursAgo', { n: Math.round(hours(at)) }) : t('opt.storage.daysAgo', { n: Math.floor(hours(at) / 24) }));
    const when = (at) => {
      const d = new Date(at);
      const two = (n) => String(n).padStart(2, '0');
      return `${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`;
    };
    const line = (cls, label, value) => {
      const p = el('div', cls);
      p.append(el('span', 'st-k', label), el('span', 'st-v', value));
      return p;
    };
    const rows = [];
    for (const d of (r.disk && r.disk.drives) || []) {
      const lowNow = ((r.disk && r.disk.low) || []).includes(d.drive);
      rows.push(line(lowNow ? 'st-line st-low' : 'st-line', t('opt.storage.drive', { drive: d.drive }), t('opt.storage.free', { free: fmtBytes(d.free), total: fmtBytes(d.total) })));
    }
    rows.push(line('st-line', t('opt.storage.g.scratch'), t('opt.storage.scratchSize', { size: fmtBytes(r.scratch.bytes), n: r.scratch.count })));
    rows.push(line('st-line', t('opt.storage.g.claude'), t('opt.storage.claudeSize', { size: fmtBytes(r.claude.bytes), mine: fmtBytes(r.claude.mine), n: r.claude.count })));
    rows.push(line('st-line', t('opt.storage.g.leftovers'), t('opt.storage.countSize', { size: fmtBytes(r.leftovers.bytes), n: r.leftovers.count })));
    rows.push(line('st-line', t('opt.storage.g.wsl'), t('opt.storage.countSize', { size: fmtBytes(r.wsl.bytes), n: r.wsl.count })));
    // the sessions' old copies (made when they were moved to the new form) and the folders of deleted sessions: only
    // when there are some
    if (r.v1 && r.v1.bytes) rows.push(line('st-line', t('opt.storage.g.v1'), t('opt.storage.countSize', { size: fmtBytes(r.v1.bytes), n: r.v1.count })));
    if (r.trash && r.trash.bytes) rows.push(line('st-line', t('opt.storage.g.trash'), t('opt.storage.countSize', { size: fmtBytes(r.trash.bytes), n: r.trash.count })));
    if (r.browsers)rows.push(line('st-line', t('opt.storage.browsers'), t('opt.storage.countSize', { size: fmtBytes(r.browsers.bytes), n: r.browsers.count })));
    const items = (r.scratch.items || []).filter((x) => x.bytes > 0).slice(0, 12);
    if (items.length) {
      rows.push(el('b', 'st-h', t('opt.storage.bySession')));
      const list = el('ul', 'st-list');
      for (const x of items) {
        const li = el('li');
        const name = x.orphan ? t('opt.storage.deletedSession', { id: x.id }) : `#${x.seq || '?'} ${x.title || x.id}`;
        li.append(el('span', 'st-name', name), el('span', 'st-size', fmtBytes(x.bytes)), el('small', 'st-when', [ago(x.lastUsed), x.keep ? t(`opt.storage.keep.${x.keep}`) : ''].filter(Boolean).join(' · ')));
        list.appendChild(li);
      }
      rows.push(list);
    }
    const h = (r.history || [])[0];
    rows.push(el('small', 'st-last', h ? t('opt.storage.last', { when: when(h.at), by: t(h.by === 'auto' ? 'opt.storage.byAuto' : 'opt.storage.byUser'), size: fmtBytes(h.bytes), n: h.count }) : t('opt.storage.lastNone')));
    const measure = el('button', 'chip mini', t('opt.storage.measure'));
    measure.addEventListener('click', () => again());
    rows.push(measure);
    box.replaceChildren(...rows);
  }

  // "clean now": what would be deleted for these days, by group (each can be left out), then [Delete] / [Cancel]. The
  // server asks again what goes from the days and the groups (a session that started meanwhile is left)
  async storagePreview(pv, days, reload) {
    pv.hidden = false;
    pv.replaceChildren(el('small', '', t('opt.storage.looking')));
    const GROUPS = ['scratch', 'claude', 'leftovers', 'wsl', 'v1', 'trash'];
    // (the sessions' old copies and the folders of deleted sessions: deleted only when ticked here)
    const ASK_FIRST = new Set(['v1', 'trash']);
    let plan;
    try {
      plan = await api('POST', '/api/storage/plan', { days, groups: GROUPS });
    } catch (err) {
      pv.replaceChildren(el('small', 'st-bad', err.message));
      return;
    }
    if (!pv.isConnected) return;
    const itemName = (x) => {
      const ses = x.session ? `#${x.session.seq || '?'} ${x.session.title || x.session.id}` : '';
      if (x.group === 'scratch') return ses || t('opt.storage.deletedSession', { id: x.name });
      if (x.group === 'claude') return `${ses ? t('opt.storage.claudeOf', { name: ses }) : x.gone ? t('opt.storage.claudeGone') : t('opt.storage.claudeUnknown')} · ${x.name.slice(0, 8)}`;
      return x.name;
    };
    const checks = {};
    const parts = [el('b', 'st-h', plan.count ? t('opt.storage.planHead', { size: fmtBytes(plan.bytes), n: plan.count, days }) : t('opt.storage.planNone', { days }))];
    for (const g of GROUPS) {
      const items = plan.items.filter((x) => x.group === g);
      if (!items.length) continue;
      const sum = items.reduce((a, x) => a + x.bytes, 0);
      const lab = el('label', 'st-group');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = !ASK_FIRST.has(g);
      checks[g] = cb;
      lab.append(cb, el('span', 'st-gname', t(`opt.storage.g.${g}`)), el('span', 'st-size', t('opt.storage.countSize', { size: fmtBytes(sum), n: items.length })));
      parts.push(lab);
      const ul = el('ul', 'st-list st-plan');
      for (const x of items.slice(0, 8)) {
        const li = el('li');
        li.append(el('span', 'st-name', itemName(x)), el('span', 'st-size', fmtBytes(x.bytes)));
        ul.appendChild(li);
      }
      if (items.length > 8) ul.appendChild(el('li', 'st-more', t('opt.storage.more', { n: items.length - 8 })));
      parts.push(ul);
    }
    const cancel = el('button', 'chip', t(plan.count ? 'opt.storage.cancel' : 'opt.storage.closePlan'));
    cancel.addEventListener('click', () => {
      pv.hidden = true;
      pv.replaceChildren();
    });
    const act = el('div', 'st-act');
    if (plan.count) {
      const go = el('button', 'chip danger', t('opt.storage.delete'));
      act.append(go);
      parts.push(el('small', 'st-note', t('opt.storage.planNote')));
      go.addEventListener('click', async () => {
        const chosen = Object.keys(checks).filter((g) => checks[g].checked);
        if (!chosen.length) return;
        go.disabled = true;
        cancel.disabled = true;
        go.textContent = t('opt.storage.deleting');
        try {
          const r = await api('POST', '/api/storage/clean', { days, groups: chosen });
          const out = [el('b', 'st-done', t('opt.storage.done', { size: fmtBytes(r.bytes), n: r.count }))];
          if (r.failedCount) out.push(el('small', 'st-bad', t('opt.storage.failed', { n: r.failedCount, size: fmtBytes((r.failed || []).reduce((a, x) => a + (x.left || 0), 0)) })));
          const ok = el('button', 'chip', t('opt.storage.closePlan'));
          ok.addEventListener('click', () => {
            pv.hidden = true;
            pv.replaceChildren();
          });
          const row = el('div', 'st-act');
          row.append(ok);
          pv.replaceChildren(...out, row);
          this.tick();
          reload();
        } catch (err) {
          pv.replaceChildren(el('small', 'st-bad', err.message));
        }
      });
    }
    act.append(cancel);
    parts.push(act);
    pv.replaceChildren(...parts);
  }

  // the Swarm's SAVE POINTs (a folder that is not a git repository): each with [Undo] and [Remove] (savepoint.js)
  savePointsRow() {
    this.row(t('opt.data.sp'), t('opt.data.spHelp'), null);
    const box = el('div', 'sp-list');
    this.body.appendChild(box);
    savePointList(box);
  }

  // the diagnostics (server/diagnostics.js): made when pressed and shown whole; only the second button copies it.
  // Nothing is sent anywhere: the person pastes it where they want (an issue)
  diagnosticsRow() {
    const make = el('button', 'chip', t('opt.data.diagBtn'));
    this.row(t('opt.data.diag'), t('opt.data.diagHelp'), make);
    const box = el('div', 'opt-diag');
    box.hidden = true;
    this.body.appendChild(box);
    make.addEventListener('click', async () => {
      make.disabled = true;
      try {
        const r = await api('GET', '/api/diagnostics');
        if (this.current !== 'data') return;
        // the browser is the page's to tell: after the server's "- node:" line
        const lines = String(r.text || '').split('\n');
        const at = lines.findIndex((l) => l.startsWith('- node:'));
        lines.splice(at < 0 ? lines.length : at + 1, 0, `- browser: ${navigator.userAgent}`, `- screen language: ${lang}`);
        const text = lines.join('\n');
        const area = el('textarea', 'opt-diag-text');
        area.readOnly = true;
        area.spellcheck = false;
        area.value = text;
        area.rows = Math.min(22, lines.length + 1);
        area.setAttribute('aria-label', t('opt.data.diag'));
        const copy = el('button', 'chip', t('opt.data.diagCopy'));
        const said = el('small', 'opt-diag-said', '');
        copy.addEventListener('click', async () => {
          let ok = false;
          try {
            await navigator.clipboard.writeText(text);
            ok = true;
          } catch {
            // no clipboard API (a page over plain http): the old way, from the text box
            try {
              area.focus();
              area.select();
              ok = document.execCommand('copy');
            } catch {
              ok = false;
            }
          }
          said.textContent = ok ? t('opt.data.diagCopied') : t('opt.data.diagCopyFail');
        });
        const actions = el('div', 'opt-diag-actions');
        actions.append(copy, said);
        box.replaceChildren(el('small', 'opt-diag-note', t('opt.data.diagNote')), area, actions);
        box.hidden = false;
      } catch (err) {
        this.flash(err.message);
      }
      make.disabled = false;
    });
  }

  // USAGE: whether the server reads every agent's usage every 30 minutes by itself (server/usage.js
  // startAutoRecord). Saved on the server; CRUNCH_USAGE_AUTO locks it.
  usageAutoRow(s) {
    const locked = s.locks && s.locks.usageAuto;
    const b = el('button', 'switch');
    const paint = (on) => {
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.innerHTML = `<i></i><span>${on ? 'ON' : 'OFF'}</span>`;
    };
    paint(!!s.usageAuto);
    b.disabled = !!locked;
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        const r = await api('PUT', '/api/settings', { usageAuto: b.getAttribute('aria-pressed') !== 'true' });
        paint(!!r.usageAuto);
        this.tick();
      } catch (err) {
        this.flash(err.message);
      }
      b.disabled = false;
    });
    this.row(t('opt.data.usageAuto'), locked ? t('opt.models.lockedEnv', { name: locked }) : t('opt.data.usageAutoHelp'), b);
    this.note(t('opt.data.usageAutoNote'));
  }

  // Dedicated Rust shell (server/sh/): ON by default. Saved on the server; CRUNCH_SH locks it.
  crunchShRow(s) {
    const locked = s.locks && s.locks.crunchSh;
    const b = el('button', 'switch');
    const paint = (on) => {
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.innerHTML = `<i></i><span>${on ? 'ON' : 'OFF'}</span>`;
    };
    paint(!!s.crunchSh);
    b.disabled = !!locked;
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        const r = await api('PUT', '/api/settings', { crunchSh: b.getAttribute('aria-pressed') !== 'true' });
        paint(!!r.crunchSh);
        this.tick();
      } catch (err) {
        this.flash(err.message);
      }
      b.disabled = false;
    });
    this.row(t('opt.data.crunchSh'), locked ? t('opt.models.lockedEnv', { name: locked }) : t('opt.data.crunchShHelp'), b);
    const st = s.crunchShStatus || null;
    const stateText = st
      ? {
          local: t('opt.data.crunchShStateLocal'),
          release: t('opt.data.crunchShStateRelease', { tag: htmlText(st.tag || '') }),
          env: t('opt.data.crunchShStateEnv'),
          disabled: t('opt.data.crunchShStateDisabled'),
          missing: t('opt.data.crunchShStateMissing'),
        }[st.source] || ''
      : '';
    this.note(stateText ? `${stateText} — ${t('opt.data.crunchShNote')}` : t('opt.data.crunchShNote'));
  }

  // a new version of Crunch Code (server/update.js): the daily check's switch, "check now", and what the last check
  // found under them; "show" opens the bar's screen (web/js/update.js). CRUNCH_UPDATE_CHECK locks the switch
  updateRow() {
    const ui = updateUi();
    const sw = el('button', 'switch');
    const now = el('button', 'chip', t('update.optNow'));
    const see = el('button', 'chip', t('update.optSee'));
    const box = el('div', 'up-opt');
    box.append(sw, now, see);
    const row = this.row(t('update.optLabel'), t('update.optHelp'), box);
    const help = row.querySelector('small');
    const state = this.note('', 'up-opt-state');
    const paint = (v) => {
      sw.setAttribute('aria-pressed', v.on ? 'true' : 'false');
      sw.innerHTML = `<i></i><span>${v.on ? 'ON' : 'OFF'}</span>`;
      sw.disabled = !!v.locked;
      if (v.locked && help) help.textContent = t('opt.models.lockedEnv', { name: v.locked });
      now.disabled = !v.on;
      const L = v.latest;
      see.hidden = !(v.newer && L);
      const lines = [];
      if (!v.on) lines.push(t('update.stateOff', { current: v.current }));
      else if (v.newer) lines.push(t('update.stateNewer', { version: L.version, current: v.current }));
      else if (v.checkedAt) lines.push(t('update.stateSame', { current: v.current }));
      else lines.push(t('update.stateNever', { current: v.current }));
      if (v.newer && v.skipped === L.version) lines.push(t('update.stateSkipped', { version: L.version }));
      if (v.failed) lines.push(t('update.stateFailed', { why: v.failed.why }));
      if (v.checkedAt) lines.push(t('update.stateAt', { at: new Date(v.checkedAt).toLocaleString(lang) }));
      state.textContent = lines.join(' ');
    };
    sw.disabled = true;
    now.disabled = true;
    see.hidden = true;
    sw.addEventListener('click', async () => {
      sw.disabled = true;
      try {
        ui.state(await api('PUT', '/api/update', { on: sw.getAttribute('aria-pressed') !== 'true' }));
        this.tick();
      } catch (err) {
        this.flash(err.message);
        sw.disabled = false;
      }
    });
    now.addEventListener('click', async () => {
      now.disabled = true;
      try {
        ui.state(await api('POST', '/api/update/check', {}));
      } catch (err) {
        this.flash(err.message);
        now.disabled = false;
      }
    });
    see.addEventListener('click', () => {
      this.close();
      ui.open();
    });
    // while this row is on screen it follows every change (another page, the daily check)
    const stop = ui.watch((v) => (box.isConnected ? paint(v) : stop()));
    api('GET', '/api/update')
      .then((v) => box.isConnected && ui.state(v))
      .catch(() => {
        row.remove();
        state.remove();
      });
  }

  buildTrajectory() {
    trajectorySection(this, this.body);
  }

  // ── CREDITS: who made it, what it uses, the sponsors ────────────────
  // The sponsors are GitHub Sponsors of Guild Member ($10 a month) and up, from web/sponsors.json, which ships with
  // the app (sponsors.js): nothing is asked of GitHub. Every name is set as text. The link opens only when pressed
  buildCredits() {
    const box = el('div', 'opt-credits');
    box.appendChild(el('div', 'opt-sub', t('opt.credits.madeBy')));
    box.appendChild(el('p', 'opt-credits-by', 'balaena01'));
    box.appendChild(el('div', 'opt-sub', t('opt.credits.uses')));
    const uses = el('ul', 'opt-credits-uses');
    // web/vendor (scripts/fetch-temml.mjs), web/fonts (scripts/fetch-fonts.mjs) and the kernel (kernel/, Lean 4)
    for (const u of [
      { name: 'Temml', what: t('opt.credits.temml'), licence: 'MIT License', href: '/vendor/temml/LICENSE' },
      { name: 'DotGothic16', what: t('opt.credits.fontDisplay'), licence: 'SIL Open Font License 1.1', href: '/fonts/dotgothic16/OFL.txt' },
      { name: 'M PLUS 1 Code', what: t('opt.credits.fontBody'), licence: 'SIL Open Font License 1.1', href: '/fonts/mplus1code/OFL.txt' },
      { name: 'Lean 4', what: t('opt.credits.lean'), licence: 'Apache License 2.0', href: null },
    ]) {
      const li = el('li');
      li.appendChild(el('b', '', u.name));
      li.appendChild(el('span', 'opt-credits-what', u.what));
      if (u.href) {
        const a = el('a', 'opt-credits-licence', u.licence);
        Object.assign(a, { href: u.href, target: '_blank', rel: 'noopener noreferrer' });
        li.appendChild(a);
      } else li.appendChild(el('span', 'opt-credits-licence', u.licence));
      uses.appendChild(li);
    }
    box.appendChild(uses);
    box.appendChild(el('div', 'opt-sub', t('opt.credits.sponsors')));
    box.appendChild(el('p', 'opt-credits-help', t('opt.credits.sponsorsHelp')));
    const names = el('ul', 'opt-credits-names');
    box.appendChild(names);
    const link = el('a', 'opt-credits-link', 'GitHub Sponsors');
    Object.assign(link, { href: SPONSORS_URL, target: '_blank', rel: 'noopener noreferrer' });
    box.appendChild(link);
    box.appendChild(el('p', 'opt-credits-help', t('opt.credits.arenaNote')));
    this.body.appendChild(box);
    loadSponsors().then(({ credits }) => {
      if (!names.isConnected) return;
      if (!credits.length) names.replaceWith(el('p', 'opt-credits-none', t('opt.credits.none')));
      else for (const n of credits) names.appendChild(el('li', '', n));
    });
  }
}
