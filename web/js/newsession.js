// Starting a session: pick the working folder and the model.
//   FolderBrowser    server-side directory picker (a browser can't hand us absolute paths)
//   NewSessionDialog folder list + model list + optional title; Enter starts with what's selected,
//                    so Alt+N → Enter repeats the last setup in one keystroke
//   ModelMenu        the picker under the chat input; choosing also sets the default for new sessions
// Both model lists have a search field and groups that open and fold (model-list.js); the mock (for testing) is last.

import { api } from './api.js';
import { t } from './i18n.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';
import { permSegment, permOf } from './permission.js';
import { orchSegment, orchLevel, orchPatch, authHelp } from './orch.js';
import { mountModelList, groupKeyOf } from './model-list.js';

// a group that holds several AIs or providers (the trial agents, the API models): each row says whose model it is
const whereOf = (m) => (['trial', 'api'].includes(groupKeyOf(m)) && m.providerLabel ? `${m.providerLabel} · ` : '');

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const isBroad = (p, home) => /^[A-Za-z]:\\?$/.test(p) || p === '/' || (home && p.replace(/[\\/]+$/, '') === home.replace(/[\\/]+$/, ''));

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
    this.root.querySelector('.fb-choose').addEventListener('click', () => this.data && this.onChoose(this.data.path));
    this.go(start || '');
  }

  async go(p) {
    let d;
    try {
      d = await api('GET', `/api/fs?path=${encodeURIComponent(p || '')}`);
    } catch (err) {
      this.list.innerHTML = '';
      this.list.appendChild(el('div', 'fb-err', err.message));
      return;
    }
    this.data = d;
    this.input.value = d.path;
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
          <section class="ns-col"><div class="ns-label">${t('ns.label.model')}</div><div class="ns-models"></div><div class="ns-effort" hidden></div></section>
        </div>
        <div class="ns-perm"></div>
        <div class="ns-orch"></div>
        <div class="ns-foot"><input class="ns-name" maxlength="40" placeholder="${t('ns.name')}" spellcheck="false"><span class="ns-hint">${t('ns.hint')}</span><button class="ns-start">START ▶</button></div>
      </div>`;
    this.wsBox = root.querySelector('.ns-ws');
    this.modelBox = root.querySelector('.ns-models');
    this.effortBox = root.querySelector('.ns-effort');
    this.permBox = root.querySelector('.ns-perm');
    this.orchBox = root.querySelector('.ns-orch');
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
      } else if (e.key === 'Enter' && !e.target.closest('.fb') && !e.target.closest('.ml-head')) {
        // (Enter on a group's heading opens or folds it: model-list.js)
        e.preventDefault();
        e.stopPropagation();
        this.start();
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !this.browser && !e.target.matches('input') && this.mode !== 'gm') {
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
  async open({ mode = 'new', session = null, error = '' } = {}) {
    if (this.resolve) this.finish(null);
    this.mode = mode;
    this.root.dataset.mode = mode;
    this.root.querySelector('.ns-title').textContent = mode === 'setup' ? '◆ SESSION SETUP' : mode === 'gm' ? t('gmaster.ns.title') : '◆ NEW SESSION';
    this.root.querySelector('.ns-sub').textContent = mode === 'gm' ? t('gmaster.ns.sub') : t('ns.sub');
    this.root.querySelector('.ns-start').textContent = mode === 'setup' ? 'APPLY ▶' : 'START ▶';
    this.root.querySelector('.ns-name').value = '';
    this.root.querySelector('.ns-name').hidden = mode === 'setup' || mode === 'gm';
    this.permBox.hidden = mode === 'gm';
    this.orchBox.hidden = mode === 'gm';
    this.root.hidden = false;
    this.closeBrowser();
    this.wsBox.innerHTML = `<div class="ns-loading">${t('ns.loading')}</div>`;
    this.modelBox.innerHTML = '';
    const [ws, models] = await Promise.all([api('GET', '/api/workspaces'), api('GET', '/api/models')]);
    this.ws = ws;
    this.models = models;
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
      this.sel.modelRef = first ? first.ref : this.sel.modelRef;
    }
    this.renderWs(error);
    this.renderModels();
    this.renderPerm();
    this.renderOrch();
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
    this.finish({ workspace: this.sel.workspace, modelRef: this.sel.modelRef, effort: m.efforts ? this.sel.effort : null, permission: this.sel.permission, orch: orchPatch(this.sel.orch), title: this.root.querySelector('.ns-name').value.trim() });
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

  // the models: a search field and the groups that open and fold (model-list.js), then "manage models"
  renderModels() {
    this.modelBox.innerHTML = '';
    const listBox = el('div', 'ns-model-list');
    this.modelBox.appendChild(listBox);
    this.modelList = mountModelList(listBox, {
      models: this.models.models,
      cur: this.sel.modelRef,
      prefix: 'ns',
      rowOf: (m) => this.modelRow(m),
      // Enter in the search field: the first model shown that can run is chosen (START is the next Enter)
      onEnter: (list) => {
        const first = list.querySelector('.ns-model:not([disabled])');
        if (first) first.click();
      },
    });
    const manage = el('button', 'ns-add', t('ns.models.manage'));
    manage.addEventListener('click', () => {
      this.finish(null);
      this.onManageModels();
    });
    this.modelBox.appendChild(manage);
    this.renderEffort();
  }

  modelRow(m) {
    const row = el('button', `ns-model${m.ref === this.sel.modelRef ? ' on' : ''}`);
    row.dataset.ref = m.ref;
    row.disabled = !m.ready;
    row.innerHTML = `<span class="ns-dot"></span><span class="ns-ws-main"><b></b><small></small></span><span class="ns-badges">${modelBadges(m)}</span>`;
    row.querySelector('b').textContent = m.label;
    row.querySelector('small').textContent = `${whereOf(m)}${m.ready ? m.id : `${m.id} · ${m.reason}`}`;
    row.addEventListener('click', () => {
      this.sel.modelRef = m.ref;
      if (!m.efforts || !m.efforts.includes(this.sel.effort)) this.sel.effort = null;
      this.tick();
      // the mark moves; the list (its search words, its open groups) stays as it is
      this.modelBox.querySelectorAll('.ns-model').forEach((r) => r.classList.toggle('on', r.dataset.ref === this.sel.modelRef));
      this.renderEffort();
    });
    row.addEventListener('dblclick', () => this.start());
    return row;
  }

  renderEffort() {
    const m = this.models.models.find((x) => x.ref === this.sel.modelRef);
    this.effortBox.hidden = !(m && m.efforts);
    if (!(m && m.efforts)) return;
    this.effortBox.innerHTML = `<span>${t('ns.effort')}</span>`;
    const seg = el('div', 'seg');
    for (const e of m.efforts) {
      const b = el('button', (this.sel.effort || m.efforts[0]) === e ? 'on' : '', e);
      b.addEventListener('click', () => {
        this.sel.effort = e;
        this.renderEffort();
      });
      seg.appendChild(b);
    }
    this.effortBox.appendChild(seg);
  }
}

// ── the model picker under the chat input ───────────────────────────────
export class ModelMenu {
  constructor(root, { anchor, onPick, onManage }) {
    Object.assign(this, { root, anchor, onPick, onManage });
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

  render(data, session) {
    const cur = session ? session.modelRef : data.defaultModel;
    this.root.innerHTML = '';
    const head = el('div', 'mm-head');
    head.innerHTML = `<b>🤖 MODEL</b><small>${t('ns.mm.sub')}</small>`;
    this.root.appendChild(head);
    // the same list as NEW SESSION: a search field and the groups that open and fold (model-list.js)
    const listBox = el('div', 'mm-list');
    this.root.appendChild(listBox);
    const rowOf = (m) => {
      const row = el('button', `mm-row${m.ref === cur ? ' on' : ''}`);
      row.disabled = !m.ready;
      row.innerHTML = `<span class="mm-check">${m.ref === cur ? '✓' : ''}</span><span class="mm-name"></span><small></small><span class="ns-badges">${modelBadges(m)}</span>`;
      row.querySelector('.mm-name').textContent = m.label;
      row.querySelector('small').textContent = m.ready ? `${whereOf(m)}${m.id}` : m.reason;
      row.addEventListener('click', () => {
        this.close();
        if (m.ref !== cur) this.onPick(m.ref, null);
      });
      return row;
    };
    const ml = mountModelList(listBox, {
      models: data.models,
      cur,
      prefix: 'mm',
      rowOf,
      // Enter in the search field: the first model shown that can run
      onEnter: (list) => {
        const first = list.querySelector('.mm-row:not([disabled])');
        if (first) first.click();
      },
    });
    const m = data.models.find((x) => x.ref === cur);
    if (m && m.efforts) {
      const eff = el('div', 'mm-effort');
      eff.appendChild(el('span', '', t('ns.effort')));
      const seg = el('div', 'seg');
      for (const e of m.efforts) {
        const b = el('button', ((session && session.effort) || m.efforts[0]) === e ? 'on' : '', e);
        b.addEventListener('click', () => {
          this.close();
          this.onPick(m.ref, e);
        });
        seg.appendChild(b);
      }
      eff.appendChild(seg);
      this.root.appendChild(eff);
    }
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

  close(refocus = false) {
    hidePopover(this, refocus);
  }

  toggle(session, opts) {
    if (this.isOpen) this.close();
    else this.open(session, opts);
  }
}
