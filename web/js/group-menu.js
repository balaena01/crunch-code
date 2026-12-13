// Right-click / long-press menus for session tabs and group tabs (web/js/sessions.js).
// Mirrors GmUi's popover menu (web/js/gm.js) so phone long-press and desktop right-click feel the same.
import { api } from './api.js';
import { t } from './i18n.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';

// deterministic hue per group id so the tab bar and SESSION SELECT share the same colour
export function groupHue(id) {
  let h = 0;
  const s = String(id || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return (h * 137) % 360;
}

export class GroupMenu {
  // deps: { hub, onRenameSession, onCloseSession, onAfterChange, toast, colors: { red, mint }, tick }
  constructor(deps) {
    Object.assign(this, deps);
    this.root = document.createElement('div');
    this.root.className = 'model-menu perm-menu sgrp-menu';
    this.root.hidden = true;
    this.root.setAttribute('role', 'menu');
    document.body.appendChild(this.root);
    closeOnOutside(this);
  }

  get isOpen() {
    return !this.root.hidden;
  }

  close(refocus = false) {
    this.modeKey = null;
    hidePopover(this, refocus);
  }

  addItem(label, fn, { check = false, danger = false, keep = false } = {}) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `pm-row sgrp-mi${danger ? ' danger' : ''}`;
    b.innerHTML = `<span class="mm-check">${check ? '✓' : ''}</span><span class="pm-text"><b></b></span>`;
    b.querySelector('b').textContent = label;
    b.addEventListener('click', async () => {
      if (!keep) this.close();
      try {
        await fn();
      } catch (err) {
        this.toast(err.message, this.colors.red);
      }
    });
    this.root.appendChild(b);
    return b;
  }

  addHead(title, sub = '') {
    const head = document.createElement('div');
    head.className = 'mm-head';
    head.innerHTML = '<b></b><small></small>';
    head.querySelector('b').textContent = title;
    head.querySelector('small').textContent = sub;
    this.root.appendChild(head);
  }

  addSec(text) {
    const d = document.createElement('div');
    d.className = 'sgrp-menu-sec';
    d.textContent = text;
    this.root.appendChild(d);
  }

  addSep() {
    const d = document.createElement('div');
    d.className = 'sgrp-menu-sep';
    this.root.appendChild(d);
  }

  // menu for a normal session tab: put in group, create new group & add, remove from group, rename, close
  openSession(sessionId, anchor, tools = {}) {
    const s = this.hub.get(sessionId);
    if (!s || s.kind === 'gm' || (s.partner && !tools.pin)) return;
    const key = `session:${sessionId}`;
    if (this.isOpen && this.popAnchor === anchor && this.modeKey === key) return this.close();
    this.modeKey = key;
    this.root.setAttribute('aria-label', t('grp.menu.sessionAria'));
    this.root.innerHTML = '';
    this.addHead(`${s.sigil || '◆'} ${s.title}`, s.seq ? `#${s.seq}` : '');
    if (tools.pin) this.addItem(tools.pin.label, tools.pin.toggle);

    if (!s.partner) {
      const groups = this.hub.groupList();
      if (groups.length) {
        this.addSec(t('grp.menu.putIn'));
        for (const g of groups) {
          const on = s.group === g.id;
          this.addItem(g.name, async () => {
            if (on) return;
            const m = await api('PATCH', `/api/sessions/${s.id}`, { group: g.id });
            this.hub.upsert(m);
            this.toast(t('grp.toast.added', { name: g.name }), this.colors.mint);
            if (this.onAfterChange) this.onAfterChange();
          }, { check: on });
        }
      }
      this.addItem(t('grp.menu.newGroup'), () => this.askCreateGroup(s, anchor, tools), { keep: true });
      if (s.group) {
        this.addItem(t('grp.menu.removeFrom'), async () => {
          const m = await api('PATCH', `/api/sessions/${s.id}`, { group: null });
          this.hub.upsert(m);
          this.toast(t('grp.toast.removed'), this.colors.mint);
          if (this.onAfterChange) this.onAfterChange();
        });
      }
      this.addSep();
      if (!s.archived && (this.hub.gm() || s.gmWatched)) {
        const next = !s.gmWatched;
        this.addItem(t(next ? 'grp.menu.gmWatch' : 'grp.menu.gmUnwatch'), async () => {
          const m = await api('PATCH', `/api/sessions/${s.id}`, { gmWatched: next });
          this.hub.upsert(m);
          this.toast(t(next ? 'grp.toast.gmWatched' : 'grp.toast.gmUnwatched'), this.colors.mint);
          if (this.onAfterChange) this.onAfterChange();
        });
      }
      this.addItem(t('grp.menu.renameSession'), () => {
        if (tools.rename) return this.editSession(s.id, anchor, tools.rename);
        if (this.onRenameSession) this.onRenameSession(s.id);
      });
      if (s.state !== 'working' && s.state !== 'blocked') {
        this.addItem(t('grp.menu.archiveSession'), () => {
          if (this.onCloseSession) this.onCloseSession(s.id);
        });
      }
    }

    if (this.tick) this.tick();
    showPopover(this, anchor);
  }

  // Sessions in the room have no visible 2D tab for the inline editor.
  editSession(id, anchor, save) {
    const s = this.hub.get(id);
    if (!s || s.partner || s.kind === 'gm' || s.archived) return;
    const label = t('grp.menu.renameSession');
    this.modeKey = `rename:${id}`;
    this.root.setAttribute('aria-label', label);
    this.root.innerHTML = '';
    this.addHead(label, s.title);
    showPopover(this, anchor);
    this.renderNameForm({
      initial: s.title,
      placeholder: label,
      okLabel: t('grp.form.renameBtn'),
      onSubmit: name => save(id, name),
      onCancel: () => this.close(true),
    });
  }

  askCreateGroup(s, anchor, tools) {
    this.root.innerHTML = '';
    this.addHead(t('grp.menu.newGroup'), `${s.sigil || '◆'} ${s.title}`);
    this.renderNameForm({
      initial: '',
      okLabel: t('grp.form.createBtn'),
      onSubmit: async (name) => {
        const m = await api('PATCH', `/api/sessions/${s.id}`, { groupName: name });
        const list = await api('GET', '/api/groups');
        if (list && Array.isArray(list.groups)) this.hub.setGroups(list.groups);
        this.hub.upsert(m);
        this.toast(t('grp.toast.added', { name }), this.colors.mint);
        if (this.onAfterChange) this.onAfterChange();
      },
      onCancel: () => {
        this.close();
        this.openSession(s.id, anchor, tools);
      },
    });
  }

  // menu for a group tab: rename group, delete group (keeps sessions)
  openGroup(groupId, anchor) {
    const g = this.hub.group(groupId);
    if (!g) return;
    const key = `group:${groupId}`;
    if (this.isOpen && this.popAnchor === anchor && this.modeKey === key) return this.close();
    this.modeKey = key;
    this.root.setAttribute('aria-label', t('grp.menu.groupAria'));
    this.root.innerHTML = '';
    const count = this.hub.open().filter((s) => s.group === g.id).length;
    this.addHead(g.name, String(count));
    this.addItem(t('grp.menu.renameGroup'), () => this.askRenameGroup(g, anchor), { keep: true });
    this.addItem(t('grp.menu.deleteGroup'), () => this.askDeleteGroup(g, anchor), { danger: true, keep: true });
    if (this.tick) this.tick();
    showPopover(this, anchor);
  }

  askRenameGroup(g, anchor) {
    this.root.innerHTML = '';
    this.addHead(t('grp.menu.renameGroup'), g.name);
    this.renderNameForm({
      initial: g.name,
      okLabel: t('grp.form.renameBtn'),
      onSubmit: async (name) => {
        const r = await api('PATCH', `/api/groups/${g.id}`, { name });
        if (r && Array.isArray(r.groups)) this.hub.setGroups(r.groups);
        this.toast(t('grp.toast.renamed', { name: (r && r.group && r.group.name) || name }), this.colors.mint);
        if (this.onAfterChange) this.onAfterChange();
      },
      onCancel: () => {
        this.close();
        this.openGroup(g.id, anchor);
      },
    });
  }

  askDeleteGroup(g, anchor) {
    this.root.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'gmaster-ask';
    const p = document.createElement('p');
    p.className = 'gmaster-ask-text';
    p.textContent = t('grp.delete.ask', { name: g.name });
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'gmaster-ask-yes';
    yes.textContent = t('grp.delete.confirm');
    yes.addEventListener('click', async () => {
      this.close();
      try {
        const r = await api('DELETE', `/api/groups/${g.id}`);
        if (r && Array.isArray(r.groups)) this.hub.setGroups(r.groups);
        this.toast(t('grp.toast.deleted', { name: g.name }), this.colors.mint);
        if (this.onAfterChange) this.onAfterChange();
      } catch (err) {
        this.toast(err.message, this.colors.red);
      }
    });
    const no = document.createElement('button');
    no.type = 'button';
    no.className = 'gmaster-ask-no';
    no.textContent = t('grp.form.cancel');
    no.addEventListener('click', () => {
      this.close();
      this.openGroup(g.id, anchor);
    });
    const acts = document.createElement('div');
    acts.className = 'gmaster-ask-acts';
    acts.append(yes, no);
    box.append(p, acts);
    this.root.appendChild(box);
    no.focus();
  }

  renderNameForm({ initial, placeholder = t('grp.form.namePlaceholder'), okLabel, onSubmit, onCancel }) {
    const form = document.createElement('div');
    form.className = 'sgrp-form';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'sgrp-form-input';
    input.maxLength = 40;
    input.placeholder = placeholder;
    input.setAttribute('aria-label', placeholder);
    input.value = initial || '';
    const acts = document.createElement('div');
    acts.className = 'sgrp-form-acts';
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'sgrp-form-ok';
    okBtn.textContent = okLabel;
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = t('grp.form.cancel');

    const submit = async () => {
      const name = input.value.trim();
      if (!name) {
        input.focus();
        return;
      }
      this.close();
      try {
        await onSubmit(name);
      } catch (err) {
        this.toast(err.message, this.colors.red);
      }
    };
    okBtn.addEventListener('click', submit);
    cancelBtn.addEventListener('click', onCancel);
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close(true);
      }
    });
    acts.append(okBtn, cancelBtn);
    form.append(input, acts);
    this.root.appendChild(form);
    input.focus();
    input.select();
  }
}
