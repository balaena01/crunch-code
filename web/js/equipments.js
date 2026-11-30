// Equipment in the browser: the list of what is installed (and the card looks it brings), the 🎒 chip and
// menu under the input (what this session wears), and the GUILD → EQUIPMENTS tab (install after a
// confirmation, the values a server needs, CHECK, share file, remove). The servers themselves run on the
// server side, each as its own process (server/equipments/).
import { api } from './api.js';
import { t } from './i18n.js';
import { registerCard, fmt, toVar } from './theme.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';
import { equipGlyph } from './icons.js';

export class EquipStore {
  constructor() {
    this.list = [];
    this.running = [];
    this.max = 4;
    this.listeners = new Set();
  }

  async load() {
    try {
      const d = await api('GET', '/api/equipments');
      this.set(d);
    } catch {
      /* the server may be older: no equipment then */
    }
    return this.list;
  }

  set(d) {
    if (d.equipments) this.list = d.equipments;
    if (d.running) this.running = d.running;
    if (d.max) this.max = d.max;
    // the card looks each equipment brings for its tools (the arena and the log read them, theme.js)
    for (const e of this.list) {
      for (const tool of e.tools || []) {
        const look = (e.cards && (e.cards[tool.name] || e.cards['*'])) || null;
        if (look) registerCard(`${e.id}/${tool.name}`, look);
      }
    }
    for (const fn of this.listeners) fn(this.list);
  }

  byId(id) {
    return this.list.find((e) => e.id === id) || null;
  }

  onChange(fn) {
    this.listeners.add(fn);
  }
}

// the 🎒 chip under the input: how many the session wears and how heavy they are
export function paintEquipChip(btn, session, store, harness = false) {
  const ids = (session && session.equipments) || [];
  const worn = ids.map((id) => store.byId(id)).filter(Boolean);
  btn.hidden = !store.list.length && !worn.length;
  btn.classList.toggle('has', worn.length > 0);
  btn.classList.toggle('off', harness && worn.length > 0);
  const w = (session && session.equipWeight) || 0;
  btn.innerHTML = worn.length ? `🎒 <span>×${worn.length}</span> <small>${t('guild.eq.weight', { w: fmt(w) })}</small>` : `🎒 <span>${t('guild.eq.chip.none')}</span>`;
  btn.title = [t('guild.eq.chip.title'), ...worn.map((e) => `${e.name} · ${t('guild.eq.weight', { w: fmt(e.weight) })}`), harness && worn.length ? t('guild.eq.menu.harness') : ''].filter(Boolean).join('\n');
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// the menu the chip opens: tick what this session wears (from its next turn)
export class EquipMenu {
  constructor(root, { anchor, store, onPick, onManage }) {
    Object.assign(this, { root, anchor, store, onPick, onManage });
    closeOnOutside(this);
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open(session, { harness = false } = {}) {
    const worn = new Set((session && session.equipments) || []);
    this.root.innerHTML = '';
    const head = el('div', 'mm-head');
    head.append(el('b', '', t('guild.eq.menu.title')), el('small', '', t('guild.eq.menu.sub')));
    this.root.append(head);
    if (!this.store.list.length) this.root.append(el('div', 'pm-note', t('guild.eq.menu.none')));
    for (const e of this.store.list) {
      const on = worn.has(e.id);
      const row = el('button', `pm-row eq-row${on ? ' on' : ''}`);
      row.type = 'button';
      row.style.setProperty('--eq', toVar(e.color));
      const text = el('span', 'pm-text');
      text.append(el('b', '', e.name), el('small', '', `${t('guild.eq.weight', { w: fmt(e.weight) })} · ${e.tools ? t('guild.eq.tools', { n: e.tools.length }) : t('guild.eq.toolsUnreadShort')}`));
      // the same three columns as the other menus: tick, the equipment's emblem, the words
      row.append(el('span', 'mm-check', on ? '✓' : ''), el('i', 'pm-icon', equipGlyph(e.icon)), text);
      row.addEventListener('click', () => {
        if (worn.has(e.id)) worn.delete(e.id);
        else worn.add(e.id);
        row.classList.toggle('on', worn.has(e.id));
        row.querySelector('.mm-check').textContent = worn.has(e.id) ? '✓' : '';
        this.onPick([...worn], { id: e.id, on: worn.has(e.id) });
      });
      this.root.append(row);
    }
    if (harness) this.root.append(el('div', 'pm-note', t('guild.eq.menu.harness')));
    const manage = el('button', 'pm-row eq-manage', t('guild.eq.menu.manage'));
    manage.type = 'button';
    manage.addEventListener('click', () => {
      this.close();
      this.onManage();
    });
    this.root.append(manage);
    showPopover(this, this.anchor);
    const first = this.root.querySelector('.pm-row');
    if (first) first.focus();
  }

  close(refocus = false) {
    hidePopover(this, refocus);
  }

  toggle(session, opts) {
    if (this.isOpen) this.close();
    else this.open(session, opts);
  }
}

// GUILD → EQUIPMENTS. h: guild.js's element helper; guild: for toast / rerender / the cache
// the kind of model behind a model ref ("<provider>/<model>"): what the forge's model can read depends on it
const modelKind = (ref) => {
  const provider = String(ref || '').split('/')[0];
  if (provider === 'claude-code') return 'claude';
  if (provider === 'codex') return 'codex';
  if (provider === 'grok' || provider === 'gemini') return 'acp';
  if (provider === 'mock') return 'mock';
  return 'own';
};

export function renderEquipTab({ h, guild, store }) {
  const data = guild.cache.equipments || { equipments: [], running: [], max: 4 };
  store.set(data);
  const reload = async () => {
    guild.cache.equipments = await api('GET', '/api/equipments');
    store.set(guild.cache.equipments);
    guild.rerender();
  };
  const fail = (err) => guild.toast(err.message || String(err));
  const body = guild.body;

  const list = h('div.eq-list');
  if (!data.equipments.length) list.append(h('p.eq-empty', t('guild.eq.empty')));
  for (const e of data.equipments) {
    const busy = (data.running || []).filter((r) => r.equipId === e.id);
    const state = busy.length ? (busy.some((r) => r.starting) ? t('guild.eq.starting') : t('guild.eq.running')) : t('guild.eq.stopped');
    const note = h('small.eq-note');
    const envRows = e.env.map((v) => {
      const input = h('input.gd-input', { type: 'password', placeholder: v.set ? v.hint : t('guild.eq.envPlaceholder'), autocomplete: 'off', spellcheck: false });
      return h(
        'div.eq-env',
        h('code', v.name),
        h('span', { class: v.set ? 'ok' : 'miss' }, v.set ? t('guild.eq.envSet') : t('guild.eq.envUnset')),
        input,
        h(
          'button.chip.mini',
          {
            type: 'button',
            on: {
              click: async () => {
                try {
                  await api('PUT', `/api/equipments/${e.id}/env`, { values: { [v.name]: input.value } });
                  await reload();
                } catch (err) {
                  fail(err);
                }
              },
            },
          },
          t('guild.eq.envSave'),
        ),
      );
    });
    const check = h('button.chip', { type: 'button' }, t('guild.eq.check'));
    check.addEventListener('click', async () => {
      check.disabled = true;
      note.textContent = t('guild.eq.checking');
      try {
        const r = await api('POST', `/api/equipments/${e.id}/check`, {});
        guild.toast(t('guild.eq.checked', { n: (r.equipment.tools || []).length }));
        await reload();
      } catch (err) {
        check.disabled = false;
        note.textContent = err.message;
      }
    });
    const dflt = h('input', { type: 'checkbox', checked: !!e.isDefault });
    dflt.addEventListener('change', () => api('PUT', `/api/equipments/${e.id}/default`, { on: dflt.checked }).then(reload, fail));
    const remove = h('button.chip.danger', { type: 'button' }, t('guild.eq.remove'));
    remove.addEventListener('click', async () => {
      if (!window.confirm(t('guild.eq.removeConfirm', { name: e.name }))) return;
      try {
        await api('DELETE', `/api/equipments/${e.id}`);
        await reload();
      } catch (err) {
        fail(err);
      }
    });
    list.append(
      h(
        'div.eq-card',
        { style: { '--eq': e.color } },
        h(
          'div.eq-head',
          h('span.eq-emblem', equipGlyph(e.icon)),
          h('b.eq-name', e.name),
          h('small.eq-scope', e.transport === 'http' ? 'HTTP' : t(e.scope === 'folder' ? 'guild.eq.scope.folder' : 'guild.eq.scope.shared')),
          h('span.eq-state', { class: busy.length ? 'on' : null }, state),
        ),
        e.description ? h('p.eq-desc', e.description) : null,
        h('div.eq-weight', h('span', t('guild.eq.weight', { w: fmt(e.weight) })), h('i', h('b', { style: { width: `${Math.min(100, (e.weight / 400) * 100)}%` } })), e.full != null ? h('small', t('guild.eq.full', { w: fmt(e.full) })) : null),
        h('code.eq-cmd', e.command),
        envRows.length ? h('div.eq-envs', h('small', t('guild.eq.env')), envRows) : null,
        h('div.eq-tools', e.tools ? [h('small', t('guild.eq.tools', { n: e.tools.length })), ' ', e.tools.map((x) => h('span.eq-tool', { title: x.description }, x.name))] : h('small', t('guild.eq.toolsUnread'))),
        e.error ? h('p.eq-error', e.error) : null,
        h(
          'div.eq-acts',
          check,
          h('label.eq-default', dflt, h('span', t('guild.eq.default'))),
          h('a.chip', { href: `/api/equipments/${e.id}/export`, download: `${e.id}.crunch-equipment.json` }, t('guild.eq.export')),
          remove,
          note,
        ),
      ),
    );
  }

  // install: paste (or pick a file) → the confirmation (what it will run) → install
  const text = h('textarea.gd-input.eq-paste', { rows: 5, spellcheck: false, placeholder: t('guild.eq.install.placeholder') });
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  file.addEventListener('change', async () => {
    const f = file.files && file.files[0];
    if (f) text.value = await f.text();
    file.value = '';
  });
  const confirmBox = h('div.eq-confirm', { hidden: true });
  // the forge: name a server; the session's model looks it up and proposes its config. A proposal fills the box
  // below and opens the same confirmation (nothing is installed before that)
  const ses = (guild.getSession && guild.getSession()) || {};
  // the model that looks: chosen here (like the character studio's drawing AI), the session's model at first;
  // choosing one here does not change the session's model. The choice is remembered in this browser.
  const models = ((guild.cache.models && guild.cache.models.models) || []).filter((m) => m && m.ref);
  let pick = null;
  try {
    pick = localStorage.getItem('crunch.forge.model');
  } catch {
    pick = null;
  }
  if (!models.some((m) => m.ref === pick && m.ready)) pick = ses.modelRef || (guild.cache.models && guild.cache.models.defaultModel) || '';
  const labelOf = (ref) => (models.find((m) => m.ref === ref) || {}).label || ses.modelLabel || ref || '—';
  const reads = h('small', t(`guild.eq.find.reads.${modelKind(pick)}`));
  const modelSel = models.length
    ? h(
        'select.gd-select.eq-model',
        { 'aria-label': t('guild.eq.find.model') },
        models.map((m) => h('option', { value: m.ref, selected: m.ref === pick, disabled: !m.ready }, `${m.label}${m.providerLabel ? ` · ${m.providerLabel}` : ''}${m.ready ? '' : ` — ${t('guild.eq.find.notReady')}`}`)),
      )
    : null;
  if (modelSel)
    modelSel.addEventListener('change', () => {
      pick = modelSel.value;
      reads.textContent = t(`guild.eq.find.reads.${modelKind(pick)}`);
      try {
        localStorage.setItem('crunch.forge.model', pick);
      } catch {
        /* remembered for this page only */
      }
    });
  const findIn = h('input.gd-input', { type: 'text', placeholder: t('guild.eq.find.placeholder'), maxlength: 200, spellcheck: false });
  const findBtn = h('button.chip.go', { type: 'button' }, t('guild.eq.find.go'));
  const findOut = h('div.eq-find-out', { hidden: true });
  const find = async () => {
    const q = findIn.value.trim();
    if (!q) return findIn.focus();
    findBtn.disabled = true;
    const t0 = Date.now();
    findOut.hidden = false;
    const tick = () => findOut.replaceChildren(h('p.eq-finding', h('i.eq-spin'), t('guild.eq.find.working', { s: Math.round((Date.now() - t0) / 1000), model: labelOf(pick) })));
    tick();
    const timer = setInterval(tick, 1000);
    try {
      const r = await api('POST', '/api/equipments/find', { query: q, sessionId: ses.id, ...(pick ? { modelRef: pick } : {}) });
      const cards = r.proposals.map((p) =>
        h(
          'div.eq-pv',
          h('div.eq-head', h('b.eq-name', p.name)),
          p.description ? h('p.eq-desc', p.description) : null,
          p.source ? h('a.eq-src', { href: p.source, target: '_blank', rel: 'noopener noreferrer' }, p.source) : h('small', t('guild.eq.find.noSource')),
          p.notes ? h('small.eq-note', p.notes) : null,
          p.error
            ? h('p.eq-error', p.error)
            : h(
                'div.eq-acts',
                h('button.chip.go', { type: 'button', on: { click: () => ((text.value = p.text), preview(), confirmBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' })) } }, t('guild.eq.find.use')),
              ),
        ),
      );
      findOut.replaceChildren(...[h('p.eq-warn', '⚠ ', t('guild.eq.find.warn')), ...cards, r.notes ? h('small.eq-note', r.notes) : null].filter(Boolean));
    } catch (err) {
      findOut.replaceChildren(h('p.eq-error', String((err && err.message) || err)));
    } finally {
      clearInterval(timer);
      findBtn.disabled = false;
    }
  };
  findBtn.addEventListener('click', find);
  findIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) find();
  });
  // the forge, "make new": the chosen model designs a small MCP server (the app's fixed skeleton around the
  // tools' code); the user reads the code, tests it on this PC when they press test, has it fixed, installs it
  const wantIn = h('textarea.gd-input.eq-want', { rows: 3, maxlength: 1000, spellcheck: false, placeholder: t('guild.eq.make.placeholder') });
  const makeBtn = h('button.chip.go', { type: 'button' }, t('guild.eq.make.go'));
  const makeOut = h('div.eq-find-out', { hidden: true });
  let design = null; // { spec, code }
  let lastTest = null;
  const values = {};
  const working = (label) => {
    const t0 = Date.now();
    const tick = () => makeOut.replaceChildren(h('p.eq-finding', h('i.eq-spin'), t(label, { s: Math.round((Date.now() - t0) / 1000), model: labelOf(pick) })));
    tick();
    return setInterval(tick, 1000);
  };
  const askDesign = async (extra = {}) => {
    makeBtn.disabled = true;
    makeOut.hidden = false;
    const timer = working('guild.eq.make.working');
    try {
      const r = await api('POST', '/api/equipments/forge/design', { want: wantIn.value.trim(), sessionId: ses.id, ...(pick ? { modelRef: pick } : {}), ...extra });
      design = { spec: r.spec, code: r.code };
      lastTest = null;
      showDesign();
    } catch (err) {
      makeOut.replaceChildren(h('p.eq-error', String((err && err.message) || err)));
    } finally {
      clearInterval(timer);
      makeBtn.disabled = false;
    }
  };
  const showDesign = () => {
    const { spec, code } = design;
    const lines = code.split('\n').length;
    const exists = ((data && data.equipments) || []).some((e) => e.id === spec.id);
    const replace = h('input', { type: 'checkbox' });
    const testBtn = h('button.chip.go', { type: 'button' }, t('guild.eq.make.test'));
    const fixBtn = h('button.chip', { type: 'button' }, t('guild.eq.make.fix'));
    const installBtn = h('button.chip.go', { type: 'button', disabled: !(lastTest && lastTest.ok) }, t('guild.eq.make.install'));
    const fixIn = h('textarea.gd-input.eq-want', { rows: 2, maxlength: 1000, spellcheck: false, placeholder: t('guild.eq.make.fixPlaceholder') });
    const fixGo = h('button.chip.go', { type: 'button' }, t('guild.eq.make.fixGo'));
    const fixBox = h('div.eq-fix', { hidden: true }, fixIn, h('div.eq-acts', fixGo));
    const resultBox = h('div.eq-results');
    const envRows = spec.env.map((n) => {
      const input = h('input.gd-input', { type: 'password', autocomplete: 'off', spellcheck: false, placeholder: n, value: values[n] || '' });
      input.addEventListener('input', () => (values[n] = input.value));
      return h('label.eq-envrow', h('code', n), input);
    });
    const showResults = (r) => {
      const rows = [];
      if (r.error) rows.push(h('p.eq-error', t(`guild.eq.make.stage.${r.stage}`)), h('pre.eq-code', r.error));
      if (r.missing && r.missing.length) rows.push(h('p.eq-error', t('guild.eq.make.missing', { names: r.missing.join(', ') })));
      for (const x of r.results || []) rows.push(h('div.eq-res', { class: x.ok ? 'ok' : 'bad' }, h('b', `${x.ok ? '✓' : '✗'} ${x.tool}(${JSON.stringify(x.args)})`), x.expect ? h('small', t('guild.eq.make.expect', { text: x.expect })) : null, h('pre.eq-code', x.output)));
      if (r.stage === 'run' && !(r.results || []).length) rows.push(h('small', t('guild.eq.make.noTests')));
      rows.unshift(h('p', { class: r.ok ? 'eq-ok' : 'eq-error' }, r.ok ? t('guild.eq.make.passed', { n: (r.tools || []).length }) : t('guild.eq.make.failed')));
      resultBox.replaceChildren(...rows.filter(Boolean));
    };
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      resultBox.replaceChildren(h('p.eq-finding', h('i.eq-spin'), t('guild.eq.make.testing')));
      try {
        lastTest = await api('POST', '/api/equipments/forge/test', { spec, values });
        showResults(lastTest);
        installBtn.disabled = !lastTest.ok;
      } catch (err) {
        resultBox.replaceChildren(h('p.eq-error', String((err && err.message) || err)));
      } finally {
        testBtn.disabled = false;
      }
    });
    fixBtn.addEventListener('click', () => {
      fixBox.hidden = !fixBox.hidden;
      if (!fixBox.hidden) fixIn.focus();
    });
    fixGo.addEventListener('click', () => askDesign({ previous: spec, fix: fixIn.value.trim(), results: lastTest ? { ok: lastTest.ok, stage: lastTest.stage, error: lastTest.error, missing: lastTest.missing, results: lastTest.results } : null }));
    installBtn.addEventListener('click', async () => {
      installBtn.disabled = true;
      try {
        const done = await api('POST', '/api/equipments/forge/install', { spec, values, replace: replace.checked });
        guild.toast(t('guild.eq.installed', { ids: done.ids.join(', ') }));
        guild.cache.equipments = { equipments: done.equipments, running: data.running, max: data.max };
        store.set(guild.cache.equipments);
        guild.rerender();
      } catch (err) {
        installBtn.disabled = false;
        fail(err);
      }
    });
    makeOut.replaceChildren(
      ...[
        h('p.eq-warn', '⚠ ', t('guild.eq.make.warn')),
        h(
          'div.eq-pv',
          h('div.eq-head', h('span.eq-emblem', equipGlyph('🔨')), h('b.eq-name', spec.name), h('small.eq-scope', spec.id)),
          spec.description ? h('p.eq-desc', spec.description) : null,
          h('small', t('guild.eq.make.tools', { n: spec.tools.length })),
          ...spec.tools.map((x) => h('div.eq-tooldef', h('code', x.name), x.readOnly ? h('small.eq-scope', t('guild.eq.make.readOnly')) : null, h('small', x.description))),
          spec.env.length ? h('small', t('guild.eq.make.env')) : null,
          ...envRows,
          spec.notes ? h('small.eq-note', spec.notes) : null,
          h('details.eq-codebox', h('summary', t('guild.eq.make.code', { n: lines })), h('pre.eq-code', code)),
          exists ? h('label.eq-default', replace, h('span', t('guild.eq.confirm.replace'))) : null,
          h('div.eq-acts', testBtn, fixBtn, installBtn),
          fixBox,
          resultBox,
        ),
      ].filter(Boolean),
    );
  };
  makeBtn.addEventListener('click', () => (wantIn.value.trim() ? askDesign() : wantIn.focus()));
  const preview = async () => {
    try {
      const r = await api('POST', '/api/equipments/preview', { text: text.value });
      const replace = h('input', { type: 'checkbox' });
      const items = r.items.map((it) =>
        h(
          'div.eq-pv',
          { style: { '--eq': it.color } },
          h('div.eq-head', h('span.eq-emblem', equipGlyph(it.icon)), h('b.eq-name', it.name), h('small.eq-scope', t(it.scope === 'folder' ? 'guild.eq.scope.folder' : 'guild.eq.scope.shared'))),
          h('small', t(it.transport === 'http' ? 'guild.eq.confirm.url' : 'guild.eq.confirm.command')),
          h('code.eq-cmd', it.command),
          it.env.length ? h('div', h('small', t('guild.eq.confirm.env')), ' ', it.env.map((v) => h('span.eq-tool', `${v.name} · ${v.given ? t('guild.eq.confirm.given') : t('guild.eq.confirm.missing')}`))) : null,
          it.cards || it.art ? h('small', t('guild.eq.confirm.cards', { n: it.cards, a: it.art })) : null,
          // a forged equipment: its tools and the whole file it will run, open, to read before installing
          ...(it.forged
            ? [
                h('p.eq-warn', '⚠ ', t('guild.eq.confirm.forged')),
                ...(it.tools || []).map((x) => h('div.eq-tooldef', h('code', x.name), x.readOnly ? h('small.eq-scope', t('guild.eq.make.readOnly')) : null, h('small', x.description))),
                h('details.eq-codebox', { open: true }, h('summary', t('guild.eq.make.code', { n: String(it.code || '').split('\n').length })), h('pre.eq-code', it.code || '')),
              ]
            : []),
        ),
      );
      const exists = r.items.some((it) => it.exists);
      const go = h('button.chip.go', { type: 'button' }, t('guild.eq.confirm.install'));
      go.addEventListener('click', async () => {
        go.disabled = true;
        try {
          const done = await api('POST', '/api/equipments', { text: text.value, replace: replace.checked });
          guild.toast(t('guild.eq.installed', { ids: done.ids.join(', ') }));
          text.value = '';
          guild.cache.equipments = { equipments: done.equipments, running: data.running, max: data.max };
          store.set(guild.cache.equipments);
          guild.rerender();
        } catch (err) {
          go.disabled = false;
          fail(err);
        }
      });
      const cancel = h('button.chip', { type: 'button', on: { click: () => (confirmBox.hidden = true) } }, t('guild.eq.confirm.cancel'));
      // (replaceChildren takes nodes one by one: no arrays, no nulls)
      confirmBox.replaceChildren(...[h('p.eq-warn', '⚠ ', t('guild.eq.confirm.warn')), ...items, exists ? h('label.eq-default', replace, h('span', t('guild.eq.confirm.replace'))) : null, h('div.eq-acts', go, cancel)].filter(Boolean));
      confirmBox.hidden = false;
    } catch (err) {
      fail(err);
    }
  };
  body.append(
    list,
    h(
      'div.eq-install',
      h('b', t('guild.eq.find.title')),
      h('small', t('guild.eq.find.help')),
      modelSel ? h('div.eq-find', h('span.eq-find-l', t('guild.eq.find.model')), modelSel) : null,
      // what the model can read while it looks depends on what kind of model it is
      reads,
      h('div.eq-find', findIn, findBtn),
      findOut,
      h('b', t('guild.eq.make.title')),
      h('small', t('guild.eq.make.help')),
      wantIn,
      h('div.eq-acts', makeBtn),
      makeOut,
      h('b', t('guild.eq.install.title')),
      text,
      file,
      h('div.eq-acts', h('button.chip', { type: 'button', on: { click: () => file.click() } }, t('guild.eq.install.file')), h('button.chip.go', { type: 'button', on: { click: preview } }, t('guild.eq.install.preview'))),
      confirmBox,
    ),
  );
  guild.foot.append(h('small.eq-pool', t('guild.eq.pool', { n: (data.running || []).length, max: data.max })));
}
