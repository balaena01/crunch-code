// The input's slash menu (docs/skills.md "スラッシュで呼ぶ"): "/" at the start of the input lists built-in commands
// (Crunch Code common commands first, then commands for the session's current harness) and the skills this session
// can call by name. It reads GET /api/skills?session=<id>: commands + one skill per name in its order (this
// repository, only me, Claude Code's place, Codex's place, then the CLIs' own folders), skipping skills with
// user-invocable: false or read errors. What follows the "/" narrows it (name first, then description).
//   ↑ ↓ choose · Tab or Enter puts "/<name> " in the input · Esc closes · a click or tap on a row does the same
// Sending "/<name> words" runs the command or starts the skill according to the AI harness
// (server/skills/command.js, server/harness/*.js). The emoji icon is drawn as our pixel icon (icons.js startIconizer).
import { t } from './i18n.js';
import { api } from './api.js';
import { skillGlyph } from './icons.js';

const KEEP_MS = 20000; // the list is asked again after this long (a skill made or changed meanwhile)
const TOKEN = /^\/([a-z0-9-]{0,40})$/; // the text before the caret: "/" and the name typed so far, nothing after it

export class SlashMenu {
  // input: the textarea. host: the box it sits in (the menu goes above it). session(): the session on screen (its
  // work folder and model decide commands and skills), or null. model(): the session's current model ref (invalidates
  // the cache when switched). touch(): a phone (the hint says "tap")
  constructor({ input, host, session, model = () => '', touch = () => false, canWorkflow = () => false, onAction = null }) {
    this.input = input;
    this.host = host;
    this.session = session;
    this.model = model;
    this.touch = touch;
    this.canWorkflow = canWorkflow;
    this.onAction = onAction;
    this.cache = new Map(); // "<session id>|<model ref>" → { at, items }
    this.items = [];
    this.sel = 0;
    this.open = false;
    this.el = document.createElement('div');
    this.el.className = 'slash-menu';
    this.el.hidden = true;
    this.el.setAttribute('role', 'listbox');
    this.el.setAttribute('aria-label', t('skills.slash.title'));
    host.appendChild(this.el);
    const look = () => this.update();
    input.addEventListener('input', look);
    input.addEventListener('click', look);
    input.addEventListener('keyup', (e) => {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) look();
    });
    input.addEventListener('blur', () => setTimeout(() => this.close(), 150));
    // before the input's own keys (composer.js): while the menu is open, ↑ ↓ Tab Enter Esc are the menu's
    host.addEventListener('keydown', (e) => this.key(e), true);
  }

  // the name typed so far, when the caret is in "/<name>" at the very start of the input; else null
  query() {
    if (this.input.readOnly) return null;
    const v = this.input.value;
    const caret = this.input.selectionStart == null ? v.length : this.input.selectionStart;
    const m = TOKEN.exec(v.slice(0, caret));
    if (!m) return null;
    // the caret must be at the end of the first word (not in the middle of "/name words")
    if (/^[^\s]/.test(v.slice(caret))) return null;
    return m[1];
  }

  async entries() {
    const id = this.session();
    if (!id) return [];
    const key = `${id}|${this.model() || ''}`;
    const c = this.cache.get(key);
    if (c && Date.now() - c.at < KEEP_MS) return c.items;
    let deck = null;
    try {
      deck = await api('GET', `/api/skills?session=${encodeURIComponent(id)}`);
    } catch {
      return c ? c.items : [];
    }
    const seen = new Set();
    const items = [];
    for (const cmd of (deck && deck.commands) || []) {
      if (!cmd || !cmd.name || seen.has(cmd.name)) continue;
      seen.add(cmd.name);
      const kind = cmd.scope === 'harness' ? 'harness' : 'common';
      items.push({
        kind,
        group: kind === 'common' ? 0 : 1,
        name: cmd.name,
        icon: cmd.icon || '⚡',
        descKey: cmd.descKey || '',
        hintKey: cmd.hintKey || '',
        harnessLabel: cmd.harnessLabel || '',
      });
    }
    if (!seen.has('workflow') && this.canWorkflow()) {
      seen.add('workflow');
      items.push({
        kind: 'common',
        group: 0,
        name: 'workflow',
        icon: '⚡',
        descKey: 'skills.slash.cmd.workflow',
        hintKey: 'skills.slash.hint.workflow',
        harnessLabel: '',
      });
    }
    for (const s of (deck && deck.skills) || []) {
      if (s.standIn || s.userInvocable === false || seen.has(s.name)) continue;
      if ((s.problems || []).some((p) => p === 'unreadable' || p === 'noFrontmatter')) continue;
      seen.add(s.name);
      items.push({
        kind: 'skill',
        group: 2,
        name: s.name,
        icon: s.look && s.look.icon,
        description: s.description || '',
        place: s.place,
        where: s.where,
      });
    }
    this.cache.set(key, { at: Date.now(), items });
    return items;
  }

  descOf(item) {
    if (item.descKey) return t(item.descKey);
    return String(item.description || '').split('\n')[0];
  }

  async update() {
    const q = this.query();
    if (q == null) return this.close();
    const all = await this.entries();
    if (this.query() !== q) return; // typed on while the list came
    const lc = q.toLowerCase();
    const rank = (item) => (item.name.startsWith(lc) ? 0 : item.name.includes(lc) ? 1 : this.descOf(item).toLowerCase().includes(lc) ? 2 : 3);
    this.items = all
      .map((item, i) => ({ item, r: rank(item), i }))
      .filter((x) => x.r < 3)
      .sort((a, b) => a.r - b.r || a.item.group - b.item.group || a.i - b.i)
      .map((x) => x.item);
    this.sel = Math.min(this.sel, Math.max(0, this.items.length - 1));
    this.render(all.length, !q);
  }

  render(total, grouped = false) {
    const el = this.el;
    el.textContent = '';
    const head = document.createElement('div');
    head.className = 'sl-head';
    head.textContent = t('skills.slash.title');
    el.appendChild(head);
    if (!this.items.length) {
      const none = document.createElement('div');
      none.className = 'sl-none';
      none.textContent = total ? t('skills.slash.noMatch') : t('skills.slash.none');
      el.appendChild(none);
    }
    const multiGroup = grouped && new Set(this.items.map((x) => x.kind)).size > 1;
    let prevKind = null;
    this.items.forEach((item, i) => {
      if (multiGroup && item.kind !== prevKind) {
        prevKind = item.kind;
        const sec = document.createElement('div');
        sec.className = 'sl-sec';
        sec.textContent = item.kind === 'common' ? t('skills.slash.sec.common') : item.kind === 'harness' ? t('skills.slash.sec.harness', { harness: item.harnessLabel || '' }) : t('skills.slash.sec.skills');
        el.appendChild(sec);
      }
      const row = document.createElement('div');
      row.className = `sl-row${i === this.sel ? ' on' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === this.sel ? 'true' : 'false');
      const icon = document.createElement('i');
      icon.className = 'sl-icon';
      icon.textContent = skillGlyph(item.icon);
      const name = document.createElement('b');
      name.textContent = `/${item.name}`;
      const desc = document.createElement('span');
      desc.className = 'sl-desc';
      const baseDesc = this.descOf(item);
      const hintArg = item.hintKey ? t(item.hintKey) : '';
      desc.textContent = hintArg ? `${baseDesc} · ${hintArg}` : baseDesc;
      const place = document.createElement('small');
      place.textContent = item.kind === 'common' ? t('skills.slash.tag.common') : item.kind === 'harness' ? item.harnessLabel : item.place === 'cli' ? t('skills.place.cli', { where: t(`skills.where.${item.where}`) }) : t(`skills.place.${item.place}`);
      row.append(icon, name, desc, place);
      // the input keeps the focus: the pick happens on the press, before the input would lose it
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.pick(i);
      });
      el.appendChild(row);
    });
    const hint = document.createElement('div');
    hint.className = 'sl-hint';
    hint.textContent = this.touch() ? t('skills.slash.tap') : t('skills.slash.keys');
    el.appendChild(hint);
    el.hidden = false;
    this.open = true;
    const on = el.querySelector('.sl-row.on');
    if (on) on.scrollIntoView({ block: 'nearest' });
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.el.hidden = true;
  }

  key(e) {
    if (!this.open || e.isComposing || e.keyCode === 229) return;
    const n = this.items.length;
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const grouped = this.query() === '';
    if (e.key === 'Escape') {
      stop();
      this.close();
    } else if (e.key === 'ArrowDown' && n) {
      stop();
      this.sel = (this.sel + 1) % n;
      this.render(n, grouped);
    } else if (e.key === 'ArrowUp' && n) {
      stop();
      this.sel = (this.sel - 1 + n) % n;
      this.render(n, grouped);
    } else if ((e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey)) && n) {
      stop();
      this.pick(this.sel, e.key === 'Tab' ? 'tab' : 'enter');
    }
  }

  // "/<name> " in place of what was typed, the caret after it; the rest of the input stays
  pick(i, trigger = 'click') {
    const s = this.items[i];
    if (!s) return;
    const v = this.input.value;
    const caret = this.input.selectionStart == null ? v.length : this.input.selectionStart;
    const after = v.slice(caret).replace(/^\s+/, '');
    if (s.name === 'rewind' && this.onAction && this.onAction('rewind')) {
      this.input.value = after;
      this.close();
      this.input.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (s.name === 'workflow' && !after && trigger !== 'tab' && this.onAction && this.onAction('workflow')) {
      this.input.value = '';
      this.close();
      this.input.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const head = `/${s.name} `;
    this.input.value = head + after;
    this.input.focus();
    this.input.setSelectionRange(head.length, head.length);
    this.close();
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
