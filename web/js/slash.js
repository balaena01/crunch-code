// The input's slash menu (docs/skills.md "スラッシュで呼ぶ"): "/" at the start of the input lists the skills this
// session can call by name, as Claude Code and Codex list theirs. It reads GUILD → SKILLS' list (GET /api/skills): one
// skill per name in its order (this repository, only me, Claude Code's place, Codex's place, then the CLIs' own folders),
// not one that says user-invocable: false or can't be read. What follows the "/" narrows it (the name first, then
// the description).
//   ↑ ↓ choose · Tab or Enter puts "/<name> " in the input · Esc closes · a click or tap on a row does the same
// Sending "/<name> words" starts that skill whatever the AI: the server writes what each one needs
// (server/skills/command.js). The emoji of a skill's icon is drawn as our pixel icon (icons.js startIconizer).
import { t } from './i18n.js';
import { api } from './api.js';
import { skillGlyph } from './icons.js';

const KEEP_MS = 20000; // the list is asked again after this long (a skill made or changed meanwhile)
const TOKEN = /^\/([a-z0-9-]{0,40})$/; // the text before the caret: "/" and the name typed so far, nothing after it

export class SlashMenu {
  // input: the textarea. host: the box it sits in (the menu goes above it). session(): the session on screen (its
  // work folder decides the skills), or null. touch(): a phone (the hint says "tap")
  constructor({ input, host, session, touch = () => false }) {
    this.input = input;
    this.host = host;
    this.session = session;
    this.touch = touch;
    this.cache = new Map(); // session id → { at, skills }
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
    const v = this.input.value;
    const caret = this.input.selectionStart == null ? v.length : this.input.selectionStart;
    const m = TOKEN.exec(v.slice(0, caret));
    if (!m) return null;
    // the caret must be at the end of the first word (not in the middle of "/name words")
    if (/^[^\s]/.test(v.slice(caret))) return null;
    return m[1];
  }

  async skills() {
    const id = this.session();
    if (!id) return [];
    const c = this.cache.get(id);
    if (c && Date.now() - c.at < KEEP_MS) return c.skills;
    let deck = null;
    try {
      deck = await api('GET', `/api/skills?session=${encodeURIComponent(id)}`);
    } catch {
      return c ? c.skills : [];
    }
    const seen = new Set();
    const skills = [];
    for (const s of (deck && deck.skills) || []) {
      if (s.standIn || s.userInvocable === false || seen.has(s.name)) continue;
      if ((s.problems || []).some((p) => p === 'unreadable' || p === 'noFrontmatter')) continue;
      seen.add(s.name);
      skills.push(s);
    }
    this.cache.set(id, { at: Date.now(), skills });
    return skills;
  }

  async update() {
    const q = this.query();
    if (q == null) return this.close();
    const all = await this.skills();
    if (this.query() !== q) return; // typed on while the list came
    const lc = q.toLowerCase();
    const rank = (s) => (s.name.startsWith(lc) ? 0 : s.name.includes(lc) ? 1 : String(s.description || '').toLowerCase().includes(lc) ? 2 : 3);
    this.items = all
      .map((s, i) => ({ s, r: rank(s), i }))
      .filter((x) => x.r < 3)
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.s);
    this.sel = Math.min(this.sel, Math.max(0, this.items.length - 1));
    this.render(all.length);
  }

  render(total) {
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
    this.items.forEach((s, i) => {
      const row = document.createElement('div');
      row.className = `sl-row${i === this.sel ? ' on' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === this.sel ? 'true' : 'false');
      const icon = document.createElement('i');
      icon.className = 'sl-icon';
      icon.textContent = skillGlyph(s.look && s.look.icon);
      const name = document.createElement('b');
      name.textContent = `/${s.name}`;
      const desc = document.createElement('span');
      desc.className = 'sl-desc';
      desc.textContent = String(s.description || '').split('\n')[0];
      const place = document.createElement('small');
      place.textContent = s.place === 'cli' ? t('skills.place.cli', { where: t(`skills.where.${s.where}`) }) : t(`skills.place.${s.place}`);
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
    if (e.key === 'Escape') {
      stop();
      this.close();
    } else if (e.key === 'ArrowDown' && n) {
      stop();
      this.sel = (this.sel + 1) % n;
      this.render(n);
    } else if (e.key === 'ArrowUp' && n) {
      stop();
      this.sel = (this.sel - 1 + n) % n;
      this.render(n);
    } else if ((e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey)) && n) {
      stop();
      this.pick(this.sel);
    }
  }

  // "/<name> " in place of what was typed, the caret after it; the rest of the input stays
  pick(i) {
    const s = this.items[i];
    if (!s) return;
    const v = this.input.value;
    const caret = this.input.selectionStart == null ? v.length : this.input.selectionStart;
    const after = v.slice(caret).replace(/^\s+/, '');
    const head = `/${s.name} `;
    this.input.value = head + after;
    this.input.focus();
    this.input.setSelectionRange(head.length, head.length);
    this.close();
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
