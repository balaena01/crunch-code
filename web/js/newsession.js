// Starting a session: pick the working folder and the model.
//   FolderBrowser    server-side directory picker (a browser can't hand us absolute paths)
//   NewSessionDialog folder list + model list + optional title; Enter starts with what's selected,
//                    so Alt+N → Enter repeats the last setup in one keystroke
//   ModelMenu        the picker under the chat input; choosing also sets the default for new sessions
// Both model lists have a search field and groups that open and fold (model-list.js); the mock (for testing) is last.
// In both, pressing a model's row chooses it and opens its thinking levels right under it (one row at a time); the
// level chosen before is kept when it can be (model-list.js carryEffort). A level pressed is the choice: the menu
// closes (NEW SESSION: the levels' row closes and START has the focus). A model with no levels is chosen at once.

import { api } from './api.js';
import { t } from './i18n.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';
import { permSegment, permOf } from './permission.js';
import { orchSegment, orchLevel, orchPatch, authHelp, noParty } from './orch.js';
import { mountModelList, groupKeyOf, carryEffort, effortRow, intoEfforts } from './model-list.js';

// a group that holds several AIs or providers (the trial agents, the API models): each row says whose model it is
const whereOf = (m) => (groupKeyOf(m) === 'partner' ? `${m.status && m.status.connected ? t('opt.cs.modelHere') : t('opt.cs.modelAway')} · ` : ['trial', 'api'].includes(groupKeyOf(m)) && m.providerLabel ? `${m.providerLabel} · ` : '');
// GET /api/models without the CrunchServer partners (GameMaster's own model)
const withoutPartners = (data) => ({ ...data, models: data.models.filter((m) => groupKeyOf(m) !== 'partner') });
// the models a session may pick: GameMaster no partner; a partner's own session (meta.partner) that partner only
const modelsFor = (data, session, mode) => (mode === 'gm' || (session && session.kind === 'gm') ? withoutPartners(data) : session && session.partner ? { ...data, models: data.models.filter((m) => m.ref === session.modelRef) } : data);

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const isBroad = (p, home) => /^[A-Za-z]:\\?$/.test(p) || p === '/' || (home && p.replace(/[\\/]+$/, '') === home.replace(/[\\/]+$/, ''));

// a model's row: its rows in a list (the levels open under a row hold it with a DocumentFragment)
const withEfforts = (row, box) => {
  if (!box) return row;
  const f = document.createDocumentFragment();
  f.append(row, box);
  return f;
};
// the chosen row's level beside its badges ("◎ high"); nothing on the other rows
const showLevel = (row, level) => {
  const at = row.querySelector('.ns-badges');
  let now = at.querySelector('.ml-now');
  if (!level) {
    if (now) now.remove();
    return;
  }
  if (!now) at.prepend((now = el('i', 'mb ml-now')));
  now.textContent = `◎ ${level}`;
};

export function modelBadges(m) {
  const b = [];
  if (m.vision) b.push(`<i class="mb" title="${t('ns.badge.vision')}">🖼</i>`);
  if (m.efforts) b.push(`<i class="mb" title="${t('ns.badge.effort')}">◎</i>`);
  // a trial agent (server/harness/acp-list.js): not tried with its real CLI yet
  if (m.trial) b.push(`<i class="mb mb-trial" title="${t('ns.badge.trialHelp')}">${t('ns.badge.trial')}</i>`);
  return b.join('');
}

// ── folder browser ─────────────────────────────────────────────────────
export class FolderBrowser {
  constructor({ onChoose, start }) {
    this.onChoose = onChoose;
    this.root = el('div', 'fb');
    this.root.innerHTML = `
      <div class="fb-bar"><button class="fb-up" title="${t('ns.fb.up')}">⬆</button><input class="fb-path" spellcheck="false" placeholder="${t('ns.fb.path')}"><button class="fb-go" title="${t('ns.fb.go')}">→</button></div>
      <div class="fb-roots"></div>
      <div class="fb-list"></div>
      <div class="fb-foot"><span class="fb-cur"></span><button class="chip fb-choose">${t('ns.fb.choose')}</button></div>
      <div class="fb-warn" hidden></div>`;
    this.input = this.root.querySelector('.fb-path');
    this.list = this.root.querySelector('.fb-list');
    this.root.querySelector('.fb-up').addEventListener('click', () => this.data && this.data.parent && this.go(this.data.parent));
    this.root.querySelector('.fb-go').addEventListener('click', () => this.go(this.input.value));
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        this.go(this.input.value);
      }
    });
    this.choose = this.root.querySelector('.fb-choose');
    this.choose.addEventListener('click', () => this.data && this.onChoose(this.data.path));
    this.input.addEventListener('input', () => {
      this.choose.disabled = !this.data || this.data.path !== this.input.value;
    });
    this.go(start || '');
  }

  async go(p) {
    // A late response or a failed navigation must not select the last folder.
    const request = this.pending = {};
    this.choose.disabled = true;
    this.data = null;
    this.root.querySelector('.fb-cur').textContent = '';
    let d;
    try {
      d = await api('GET', `/api/fs?path=${encodeURIComponent(p || '')}`);
    } catch (err) {
      if (this.pending !== request) return;
      this.list.innerHTML = '';
      this.list.appendChild(el('div', 'fb-err', err.message));
      return;
    }
    if (this.pending !== request) return;
    this.data = d;
    this.input.value = d.path;
    this.choose.disabled = false;
    const roots = this.root.querySelector('.fb-roots');
    roots.innerHTML = '';
    for (const r of [...d.roots, d.home]) {
      const b = el('button', 'fb-root', r === d.home ? t('ns.fb.home') : r);
      b.addEventListener('click', () => this.go(r));
      roots.appendChild(b);
    }
    this.list.innerHTML = '';
    if (!d.dirs.length) this.list.appendChild(el('div', 'fb-empty', t('ns.fb.empty')));
    for (const dir of d.dirs) {
      const row = el('button', 'fb-row');
      row.innerHTML = `<span>📁</span><span class="fb-name"></span>${dir.git ? '<i class="fb-git">git</i>' : ''}`;
      row.querySelector('.fb-name').textContent = dir.name;
      row.title = t('ns.fb.rowTip');
      row.addEventListener('click', () => this.go(dir.path));
      row.addEventListener('dblclick', (e) => {
        e.preventDefault();
        this.onChoose(dir.path);
      });
      this.list.appendChild(row);
    }
    this.root.querySelector('.fb-cur').textContent = `${d.path}${d.branch ? `  ⎇ ${d.branch}` : ''}`;
    const warn = this.root.querySelector('.fb-warn');
    warn.hidden = !isBroad(d.path, d.home);
    warn.textContent = t('ns.fb.broad');
  }
}

// ── new session / session setup ─────────────────────────────────────────
export class NewSessionDialog {
  constructor(root, { onManageModels, tick }) {
    this.root = root;
    this.onManageModels = onManageModels;
    this.tick = tick || (() => {});
    root.innerHTML = `
      <div class="ns-card" role="dialog" aria-label="NEW SESSION">
        <div class="ns-head"><b class="ns-title">◆ NEW SESSION</b><span class="ns-sub">${t('ns.sub')}</span><button class="chip icon ns-close" aria-label="${t('ns.close')}">✕</button></div>
        <div class="ns-body">
          <section class="ns-col ns-col-ws"><div class="ns-label">${t('ns.label.folder')}</div><div class="ns-ws"></div></section>
          <section class="ns-col"><div class="ns-label">${t('ns.label.model')}</div><div class="ns-models"></div></section>
        </div>
        <div class="ns-perm"></div>
        <div class="ns-orch"></div>
        <div class="ns-group"></div>
        <div class="ns-foot"><input class="ns-name" maxlength="40" placeholder="${t('ns.name')}" spellcheck="false"><span class="ns-hint">${t('ns.hint')}</span><button class="ns-start">START ▶</button></div>
      </div>`;
    this.wsBox = root.querySelector('.ns-ws');
    this.modelBox = root.querySelector('.ns-models');
    this.permBox = root.querySelector('.ns-perm');
    this.orchBox = root.querySelector('.ns-orch');
    this.groupBox = root.querySelector('.ns-group');
    root.querySelector('.ns-close').addEventListener('click', () => this.finish(null));
    root.querySelector('.ns-start').addEventListener('click', () => this.start());
    root.addEventListener('pointerdown', (e) => {
      if (e.target === root) this.finish(null);
    });
    root.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (this.browser) this.closeBrowser();
        else this.finish(null);
      } else if (e.key === 'Enter' && !e.target.closest('.fb, .ml-head, .ns-model, .ml-eff')) {
        // (Enter on a group's heading opens or folds it: model-list.js; on a model's row it chooses the model and
        // opens its levels, on a level it picks it)
        e.preventDefault();
        e.stopPropagation();
        this.start();
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !this.browser && !e.target.matches('input, select') && this.mode !== 'gm') {
        e.preventDefault();
        const list = this.ws.list.filter((w) => w.exists);
        const i = list.findIndex((w) => w.path === this.sel.workspace);
        const next = list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length];
        if (next) {
          this.sel.workspace = next.path;
          this.renderWs();
        }
      }
    });
  }

  get isOpen() {
    return !this.root.hidden;
  }

  // mode 'new' creates a session; 'setup' re-points the current (empty) session; 'gm' starts GameMaster (web/js/gm.js:
  // its model only: its folder is fixed (the folder column is hidden, gmaster.css); no title, no PARTY, it starts
  // with EDIT)
  async open({ mode = 'new', session = null, error = '', group = '' } = {}) {
    if (this.resolve) this.finish(null);
    this.mode = mode;
    this.root.dataset.mode = mode;
    this.root.querySelector('.ns-title').textContent = mode === 'setup' ? '◆ SESSION SETUP' : mode === 'gm' ? t('gmaster.ns.title') : '◆ NEW SESSION';
    this.root.querySelector('.ns-sub').textContent = mode === 'gm' ? t('gmaster.ns.sub') : t('ns.sub');
    this.root.querySelector('.ns-start').textContent = mode === 'setup' ? 'APPLY ▶' : 'START ▶';
    this.root.querySelector('.ns-name').value = '';
    this.root.querySelector('.ns-name').hidden = mode === 'setup' || mode === 'gm';
    this.permBox.hidden = mode === 'gm';
    this.orchBox.hidden = mode === 'gm' || noParty(session); // (a partner's own session has no PARTY either)
    this.groupBox.hidden = mode !== 'new';
    this.root.hidden = false;
    this.closeBrowser();
    this.wsBox.innerHTML = `<div class="ns-loading">${t('ns.loading')}</div>`;
    this.modelBox.innerHTML = '';
    const [ws, models, grpRes] = await Promise.all([
      api('GET', '/api/workspaces'),
      api('GET', '/api/models'),
      mode === 'new' ? api('GET', '/api/groups').catch(() => ({ groups: [] })) : Promise.resolve({ groups: [] }),
    ]);
    this.ws = ws;
    this.groups = Array.isArray(grpRes && grpRes.groups) ? grpRes.groups : [];
    // GameMaster: no CrunchServer partner among its models at first (the server refuses one too: err.gm.partnerModel);
    // a partner's own session: that partner only (err.partnerSession.model)
    this.models = modelsFor(models, session, mode);
    this.sel = {
      workspace: session && session.workspace && !session.wsMissing ? session.workspace : ws.last,
      modelRef: session ? session.modelRef : models.defaultModel,
      effort: session ? session.effort : models.defaultEffort,
      permission: (session && session.permission) || models.defaultPermission || 'ask',
      orch: session ? orchLevel(session, { authority: (session.orch && session.orch.authority) || 2 }) : 0, // 0 = off
    };
    if (!this.models.models.some((m) => m.ref === this.sel.modelRef && m.ready)) {
      // the first real model that can run; the mock (for testing) only when nothing else can
      const first = this.models.models.find((m) => m.ready && m.provider !== 'mock') || this.models.models.find((m) => m.ready);
      if (first) {
        this.sel.effort = carryEffort(this.sel.effort, this.models.models.find((m) => m.ref === this.sel.modelRef), first);
        this.sel.modelRef = first.ref;
      }
    }
    // a level the model does not have (saved for another model): its nearest one, or none
    const chosen = this.models.models.find((m) => m.ref === this.sel.modelRef);
    if (chosen) this.sel.effort = carryEffort(this.sel.effort, chosen, chosen);
    this.renderWs(error);
    this.renderModels();
    this.renderPerm();
    this.renderOrch();
    if (mode === 'new') this.renderGroup(group);
    this.root.querySelector('.ns-start').focus();
    return new Promise((r) => (this.resolve = r));
  }

  finish(value) {
    this.root.hidden = true;
    this.closeBrowser();
    const r = this.resolve;
    this.resolve = null;
    if (r) r(value);
  }

  start() {
    if (!this.sel || !this.sel.workspace) return;
    const m = this.models.models.find((x) => x.ref === this.sel.modelRef);
    if (!m || !m.ready) {
      this.modelBox.animate([{ transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'none' }], { duration: 180 });
      return;
    }
    const selVal = this.mode === 'new' && this.groupSel ? this.groupSel.value : '';
    const newGroup = selVal === '__new__' && this.groupInput ? this.groupInput.value.trim() : '';
    const groupFields = newGroup ? { groupName: newGroup } : selVal && selVal !== '__new__' ? { group: selVal } : {};
    this.finish({ workspace: this.sel.workspace, modelRef: this.sel.modelRef, effort: m.efforts ? this.sel.effort : null, permission: this.sel.permission, orch: orchPatch(this.sel.orch), title: this.root.querySelector('.ns-name').value.trim(), ...groupFields });
  }

  // optional session group: existing group, or create a new one inline
  renderGroup(group) {
    this.groupBox.innerHTML = '';
    this.groupBox.appendChild(el('span', 'ns-perm-label', t('grp.ns.label')));
    const sel = el('select', 'ns-group-sel');
    sel.setAttribute('aria-label', t('grp.ns.label'));
    const addOpt = (value, text) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = text;
      sel.appendChild(o);
    };
    addOpt('', t('grp.ns.none'));
    for (const g of this.groups || []) addOpt(g.id, g.name);
    addOpt('__new__', t('grp.ns.newOpt'));
    if (group && this.groups.some(g => g.id === group)) sel.value = group;
    const input = el('input', 'ns-group-new');
    input.type = 'text';
    input.maxLength = 40;
    input.placeholder = t('grp.ns.newPlaceholder');
    input.hidden = true;
    sel.addEventListener('change', () => {
      const isNew = sel.value === '__new__';
      input.hidden = !isNew;
      if (isNew) input.focus();
      else input.value = '';
      this.tick();
    });
    this.groupSel = sel;
    this.groupInput = input;
    this.groupBox.append(sel, input);
  }

  // how much the agent may do without asking
  renderPerm() {
    this.permBox.innerHTML = '';
    this.permBox.appendChild(el('span', 'ns-perm-label', t('common.perm.label')));
    const help = el('small', `ns-perm-help perm-${this.sel.permission}`, permOf(this.sel.permission).help);
    this.permBox.appendChild(
      permSegment(
        this.sel.permission,
        (id) => {
          this.sel.permission = id;
          this.renderPerm();
          this.tick();
        },
        // the lifted safety cover over FULL ACCESS: what the next press does, on the line under the buttons
        {
          onCover: (open, s) => {
            help.textContent = open ? t('common.perm.coverOpen', { s }) : permOf(this.sel.permission).help;
            help.classList.toggle('cover-open', open);
          },
        },
      ),
    );
    this.permBox.appendChild(help);
  }

  // orchestrator mode: off, or who forms the party (Ⅰ AUTO / Ⅱ DRAFT / Ⅲ MANUAL)
  renderOrch() {
    this.orchBox.innerHTML = '';
    this.orchBox.appendChild(el('span', 'ns-perm-label', t('party.ns.label')));
    this.orchBox.appendChild(
      orchSegment(this.sel.orch, (id) => {
        this.sel.orch = id;
        this.renderOrch();
        this.tick();
      }),
    );
    this.orchBox.appendChild(el('small', `ns-perm-help ns-orch-help a-${this.sel.orch}`, authHelp(this.sel.orch)));
  }

  renderWs(error = '') {
    this.wsBox.innerHTML = '';
    if (error) this.wsBox.appendChild(el('div', 'ns-error', error));
    for (const w of this.ws.list) {
      const row = el('button', `ns-ws-row${w.path === this.sel.workspace ? ' on' : ''}${w.exists ? '' : ' gone'}`);
      row.disabled = !w.exists;
      row.innerHTML = `<span class="ns-dot"></span><span class="ns-ws-main"><b></b><small></small></span><span class="ns-ws-meta"></span>`;
      row.querySelector('b').textContent = w.name;
      row.querySelector('small').textContent = w.exists ? w.path : t('ns.ws.missing', { path: w.path });
      row.querySelector('.ns-ws-meta').textContent = [w.branch ? `⎇ ${w.branch}` : '', w.sessions ? t('ns.ws.sessions', { n: w.sessions }) : '', w.isDefault ? t('ns.ws.default') : ''].filter(Boolean).join(' · ');
      row.addEventListener('click', () => {
        this.sel.workspace = w.path;
        this.tick();
        this.renderWs();
      });
      row.addEventListener('dblclick', () => this.start());
      this.wsBox.appendChild(row);
    }
    const add = el('button', 'ns-add', t('ns.ws.add'));
    add.addEventListener('click', () => this.openBrowser());
    this.wsBox.appendChild(add);
  }

  openBrowser() {
    this.wsBox.innerHTML = '';
    const back = el('button', 'ns-back', t('ns.ws.back'));
    back.addEventListener('click', () => this.closeBrowser(true));
    this.wsBox.appendChild(back);
    const cur = (this.sel && this.sel.workspace) || ''; // the dialog may still be loading its lists
    this.browser = new FolderBrowser({
      start: cur ? cur.replace(/[\\/][^\\/]+[\\/]?$/, '') || cur : '',
      onChoose: (p) => {
        this.sel.workspace = p;
        if (!this.ws.list.some((w) => w.path === p)) this.ws.list.unshift({ path: p, name: p.split(/[\\/]/).filter(Boolean).pop() || p, exists: true, branch: '', sessions: 0 });
        this.tick();
        this.closeBrowser(true);
      },
    });
    this.wsBox.appendChild(this.browser.root);
    setTimeout(() => this.browser.input.focus(), 30);
  }

  closeBrowser(render = false) {
    if (!this.browser) return;
    this.browser = null;
    if (render) this.renderWs();
  }

  // the models: a search field and the groups that open and fold (model-list.js), then "manage models". The chosen
  // model's levels are open under its row when the dialog opens
  renderModels() {
    this.modelBox.innerHTML = '';
    const cur = this.models.models.find((x) => x.ref === this.sel.modelRef);
    this.openRef = cur && cur.ready && cur.efforts ? cur.ref : null;
    const listBox = el('div', 'ns-model-list');
    this.modelBox.appendChild(listBox);
    this.modelList = mountModelList(listBox, {
      models: this.models.models,
      cur: this.sel.modelRef,
      prefix: 'ns',
      rowOf: (m) => this.modelRow(m),
      // Enter in the search field: the first model shown that can run is chosen, as a press on its row (its levels
      // open, ↓ goes to them; a model with no levels: START has the focus, the next Enter starts)
      onEnter: (list) => {
        const first = list.querySelector('.ns-model:not([disabled])');
        if (!first) return;
        first.focus();
        first.click();
      },
    });
    const manage = el('button', 'ns-add', t('ns.models.manage'));
    manage.addEventListener('click', () => {
      this.finish(null);
      this.onManageModels();
    });
    this.modelBox.appendChild(manage);
  }

  modelRow(m) {
    const row = el('button', `ns-model${m.ref === this.sel.modelRef ? ' on' : ''}`);
    row.dataset.ref = m.ref;
    row.disabled = !m.ready;
    row.innerHTML = `<span class="ns-dot"></span><span class="ns-ws-main"><b></b><small></small></span><span class="ns-badges">${modelBadges(m)}</span>`;
    row.querySelector('b').textContent = m.label;
    row.querySelector('small').textContent = `${whereOf(m)}${m.ready ? m.id : `${m.id} · ${m.reason}`}`;
    if (m.ref === this.sel.modelRef) showLevel(row, m.efforts ? this.sel.effort : null);
    row.addEventListener('click', () => this.chooseModel(m, row));
    row.addEventListener('keydown', (e) => intoEfforts(row, e));
    row.addEventListener('dblclick', () => this.start());
    return withEfforts(row, m.ref === this.openRef && m.ready && m.efforts ? this.levelsOf(m, row) : null);
  }

  // a press on a model's row: it is the model now, with the level kept from the model before (carryEffort); its
  // levels open under it, the other rows' close. The list (its search words, its open groups) stays as it is
  chooseModel(m, row) {
    if (m.ref !== this.sel.modelRef) {
      const from = this.models.models.find((x) => x.ref === this.sel.modelRef);
      this.sel.effort = carryEffort(this.sel.effort, from, m);
      this.sel.modelRef = m.ref;
    }
    this.tick();
    this.modelBox.querySelectorAll('.ns-model').forEach((r) => {
      const on = r.dataset.ref === this.sel.modelRef;
      r.classList.toggle('on', on);
      showLevel(r, on && m.efforts ? this.sel.effort : null);
    });
    this.modelBox.querySelectorAll('.ml-eff').forEach((x) => x.remove());
    if (m.efforts) {
      this.openRef = m.ref;
      row.after(this.levelsOf(m, row));
    } else {
      this.openRef = null;
      this.root.querySelector('.ns-start').focus();
    }
  }

  // the levels under a model's row: a level pressed is the level; its row closes and START has the focus
  levelsOf(m, row) {
    return effortRow({
      model: m,
      level: this.sel.effort,
      prefix: 'ns',
      row,
      onPick: (e) => {
        this.sel.effort = e;
        this.tick();
        showLevel(row, e);
        this.openRef = null;
        this.modelBox.querySelectorAll('.ml-eff').forEach((x) => x.remove());
        this.root.querySelector('.ns-start').focus();
      },
    });
  }
}

// ── the model picker under the chat input ───────────────────────────────
export class ModelMenu {
  // onClose: called on every close (Esc, a press outside, the chip, a pick)
  constructor(root, { anchor, onPick, onManage, onClose }) {
    Object.assign(this, { root, anchor, onPick, onManage, onClose });
    closeOnOutside(this); // keys, placement and focus: popover.js
  }

  get isOpen() {
    return !this.root.hidden;
  }

  // opts.anchor: the button it opens from (default: the chip under the chat input)
  async open(session, opts = {}) {
    this.root.innerHTML = '<div class="ns-loading">…</div>';
    showPopover(this, opts.anchor || this.anchor);
    let data;
    try {
      data = await api('GET', '/api/models');
      if (this.root.hidden) return; // closed while loading
    } catch (err) {
      this.root.innerHTML = '';
      this.root.appendChild(el('div', 'ns-error', err.message));
      return;
    }
    this.render(data, session);
  }

  render(all, session) {
    // GameMaster's own model: no CrunchServer partner at first; a partner's own session: that partner only
    // (NewSession.open does the same)
    const data = modelsFor(all, session, null);
    this.data = data;
    this.sel = { ref: session ? session.modelRef : data.defaultModel, effort: session ? session.effort : data.defaultEffort };
    const curModel = data.models.find((x) => x.ref === this.sel.ref);
    if (curModel) this.sel.effort = carryEffort(this.sel.effort, curModel, curModel);
    // the chosen model's levels are open under its row when the menu opens
    this.openRef = curModel && curModel.ready && curModel.efforts ? curModel.ref : null;
    this.root.innerHTML = '';
    const head = el('div', 'mm-head');
    head.innerHTML = `<b>🤖 MODEL</b><small>${t('ns.mm.sub')}</small>`;
    this.root.appendChild(head);
    // the same list as NEW SESSION: a search field and the groups that open and fold (model-list.js)
    const listBox = el('div', 'mm-list');
    this.root.appendChild(listBox);
    const rowOf = (m) => {
      const on = m.ref === this.sel.ref;
      const row = el('button', `mm-row${on ? ' on' : ''}`);
      row.dataset.ref = m.ref;
      row.disabled = !m.ready;
      row.innerHTML = `<span class="mm-check">${on ? '✓' : ''}</span><span class="mm-name"></span><small></small><span class="ns-badges">${modelBadges(m)}</span>`;
      row.querySelector('.mm-name').textContent = m.label;
      row.querySelector('small').textContent = m.ready ? `${whereOf(m)}${m.id}` : m.reason;
      if (on) showLevel(row, m.efforts ? this.sel.effort : null);
      row.addEventListener('click', () => this.choose(m, row));
      row.addEventListener('keydown', (e) => intoEfforts(row, e));
      return withEfforts(row, m.ref === this.openRef && m.ready && m.efforts ? this.levelsOf(m, row) : null);
    };
    const ml = mountModelList(listBox, {
      models: data.models,
      cur: this.sel.ref,
      prefix: 'mm',
      rowOf,
      // Enter in the search field: the first model shown that can run, as a press on its row (its levels open,
      // ↓ goes to them; a model with no levels is chosen and the menu closes)
      onEnter: (list) => {
        const first = list.querySelector('.mm-row:not([disabled])');
        if (!first) return;
        first.focus();
        first.click();
      },
    });
    const manage = el('button', 'mm-manage', t('ns.models.manage'));
    manage.addEventListener('click', () => {
      this.close();
      this.onManage();
    });
    this.root.appendChild(manage);
    // the chosen model's row when its group is open, else the search field
    const first = this.root.querySelector('.mm-row.on') || ml.search;
    if (first) first.focus();
  }

  // a press on a model's row: the session uses it at once, with the level kept from the model before (carryEffort),
  // and its levels open under its row (the other rows' close); the menu stays open for them. A model with no levels
  // is chosen and the menu closes
  choose(m, row) {
    const changed = m.ref !== this.sel.ref;
    if (changed) {
      const from = this.data.models.find((x) => x.ref === this.sel.ref);
      this.sel = { ref: m.ref, effort: carryEffort(this.sel.effort, from, m) };
    }
    // the pick goes first, then the close: onClose then finds nothing left to tell (main.js settleEquip)
    if (!m.efforts) {
      this.openRef = null;
      this.onPick(m.ref, null, { same: !changed });
      this.close();
      return;
    }
    if (changed) {
      this.onPick(m.ref, this.sel.effort, { stay: true });
      this.root.querySelectorAll('.mm-row').forEach((r) => {
        const on = r.dataset.ref === this.sel.ref;
        r.classList.toggle('on', on);
        r.querySelector('.mm-check').textContent = on ? '✓' : '';
        showLevel(r, on ? this.sel.effort : null);
      });
    }
    this.root.querySelectorAll('.ml-eff').forEach((x) => x.remove());
    this.openRef = m.ref;
    row.after(this.levelsOf(m, row));
  }

  // the levels under a model's row: a level pressed is the choice, and the menu closes
  levelsOf(m, row) {
    return effortRow({
      model: m,
      level: this.sel.effort,
      prefix: 'mm',
      row,
      onPick: (e) => {
        const same = e === this.sel.effort;
        this.sel.effort = e;
        this.onPick(m.ref, e, { same });
        this.close();
      },
    });
  }

  close(refocus = false) {
    hidePopover(this, refocus);
    if (this.onClose) this.onClose();
  }

  toggle(session, opts) {
    if (this.isOpen) this.close();
    else this.open(session, opts);
  }
}
