// The model list of NEW SESSION and of the model menu under the input (newsession.js): a search field, then the
// models in groups, each under a heading that opens and folds it.
//   groups, in this order: Claude Code, Codex, Grok Build, Antigravity, the trial agents (OpenCode …), Gemini CLI,
//     the API models (DeepSeek, OpenRouter …), the mock for testing (last). The server sends the models in that order
//     (server/settings.js models()); a harness this list does not know comes after Gemini CLI
//   a heading: the group's name, how many models, and when none of them can run, why (not installed, not signed in)
//   open or folded: kept in this browser (localStorage) once the user opens or folds a group. A group never
//     opened or folded is open when it holds the chosen model (else the first group with a model that can run)
//   search: the models whose name, id or group has the words, from every group, all open while there are words
// rowOf(model) makes a row (each list keeps its own row: newsession.js).
// The thinking level: pressing a model's row chooses it and opens its levels in a row right under it (effortRow,
// one row open at a time); the level is kept across the change of model by carryEffort.
import { t } from './i18n.js';

const KEY = 'adhd-herness:modelGroups'; // old app name kept on purpose, like the other keys
// (partner: CrunchServer's outside AI partners, server/crunch-server/)
const ORDER = ['claude-code', 'codex', 'grok', 'antigravity', 'trial', 'gemini', 'other', 'api', 'partner', 'test'];

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

export function groupKeyOf(m) {
  if (m.provider === 'mock') return 'test';
  if (m.provider === 'crunchserver' || m.partner) return 'partner';
  if (!m.harness) return 'api';
  if (['claude-code', 'codex', 'grok', 'antigravity', 'gemini'].includes(m.provider)) return m.provider;
  return m.trial ? 'trial' : 'other';
}

// → [{ key, label, models, ready }] in ORDER, empty groups left out
export function groupModels(models) {
  const by = new Map();
  for (const m of models || []) {
    const k = groupKeyOf(m);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(m);
  }
  return ORDER.filter((k) => by.has(k)).map((k) => {
    const list = by.get(k);
    const label = k === 'trial' ? t('ns.group.trial') : k === 'api' ? t('ns.group.api') : k === 'test' ? t('ns.group.test') : list[0].providerLabel;
    return { key: k, label, models: list, ready: list.some((m) => m.ready) };
  });
}

const readOpen = () => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
};
const writeOpen = (v) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    /* private mode: only for this page */
  }
};

// the words of a model's name, id, ref and group; a search word matches the start of one of them ("mini" finds
// "Fake Codex Mini", not "Gemini")
const words = (m, g) => `${m.label} ${m.id} ${m.ref} ${m.providerLabel || ''} ${g.label}`.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const matches = (m, g, parts) => {
  const ws = words(m, g);
  return parts.every((p) => ws.some((w) => w.startsWith(p)));
};

// box: emptied and filled; cur: the chosen model's ref; prefix: the list's own class names ('ns' | 'mm');
// onEnter(): Enter in the search field (newsession.js picks the first model that can run)
export function mountModelList(box, { models, cur, rowOf, prefix, onEnter = null }) {
  box.textContent = '';
  const groups = groupModels(models);
  const search = el('input', `ml-search ${prefix}-search`);
  search.type = 'search';
  search.placeholder = t('ns.search');
  search.setAttribute('aria-label', t('ns.search'));
  search.spellcheck = false;
  search.autocomplete = 'off';
  const list = el('div', 'ml-groups');
  box.append(search, list);
  // the group open when the user has not opened or folded any: the chosen model's, else the first that can run
  const curGroup = (groups.find((g) => g.models.some((m) => m.ref === cur)) || groups.find((g) => g.ready) || groups[0] || {}).key;
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const parts = q.split(/\s+/).filter(Boolean);
    const open = readOpen();
    list.textContent = '';
    let shown = 0;
    for (const g of groups) {
      const items = parts.length ? g.models.filter((m) => matches(m, g, parts)) : g.models;
      if (!items.length) continue;
      const isOpen = parts.length ? true : typeof open[g.key] === 'boolean' ? open[g.key] : g.key === curGroup;
      const head = el('button', `ml-head ${prefix}-group`);
      head.type = 'button';
      head.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      head.dataset.group = g.key;
      head.append(el('span', 'ml-caret', isOpen ? '▾' : '▸'), el('span', 'ml-name', g.label), el('span', 'ml-count', `· ${parts.length ? `${items.length}/${g.models.length}` : g.models.length}`));
      // none of the group's models can run: why (the first one's reason: not installed, not signed in, no key)
      if (!g.ready) head.append(el('span', 'ml-why', g.models[0].reason || t('ns.group.notReady')));
      if (!parts.length)
        head.addEventListener('click', () => {
          const next = readOpen();
          next[g.key] = !isOpen;
          writeOpen(next);
          draw();
          const again = list.querySelector(`.ml-head[data-group="${g.key}"]`);
          if (again) again.focus({ preventScroll: true });
        });
      list.appendChild(head);
      if (isOpen) for (const m of items) list.appendChild(rowOf(m));
      shown += items.length;
    }
    if (!shown) list.appendChild(el('div', 'ml-none', t('ns.search.none')));
  };
  search.addEventListener('input', draw);
  search.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (onEnter) onEnter(list);
    } else if (e.key === 'Escape' && search.value) {
      e.preventDefault();
      e.stopPropagation();
      search.value = '';
      draw();
    }
  });
  draw();
  return { search, list, redraw: draw };
}

// ── the thinking level ──
// the levels, weakest first: "the nearest level" when the new model does not have the one chosen
const LEVELS = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

// the thinking level to keep when the model changes from `from` to `to` (models: { provider, efforts })
//   `to` has no levels → null. No level chosen (null: the AI's own default) → null
//   `to` has the same level by name → that level (the same AI or another one)
//   the same AI (provider) → the nearest level in `to`'s list, by LEVELS (a tie → the stronger one); a level LEVELS
//     does not know goes by its place in `from`'s list
//   another AI without that level → null (its own default)
export function carryEffort(effort, from, to) {
  const list = to && Array.isArray(to.efforts) ? to.efforts : null;
  if (!list || !list.length || !effort) return null;
  if (list.includes(effort)) return effort;
  if (!from || from.provider !== to.provider) return null;
  const rank = LEVELS.indexOf(effort);
  const known = list.filter((e) => LEVELS.includes(e));
  if (rank >= 0 && known.length) {
    let best = null;
    for (const e of known) {
      const r = LEVELS.indexOf(e);
      const d = Math.abs(r - rank);
      if (!best || d < best.d || (d === best.d && r > best.r)) best = { e, d, r };
    }
    return best.e;
  }
  const own = Array.isArray(from.efforts) ? from.efforts : [];
  const i = own.indexOf(effort);
  if (i < 0) return null;
  const share = own.length > 1 ? i / (own.length - 1) : 1;
  return list[Math.round(share * (list.length - 1))];
}

// a model's levels in a row right under its row. level: the one chosen now (null: none chosen); row: the model's row
// (↑ goes back to it); onPick(level). Keys: ← → move between the levels, ↑ back to the model's row, ↓ on to the row
// after, Enter or Space picks the level under the focus
export function effortRow({ model, level, prefix, row, onPick }) {
  const box = el('div', `ml-eff ${prefix}-eff`);
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', t('ns.effort.of', { model: model.label }));
  box.appendChild(el('span', 'ml-eff-label', t('ns.effort')));
  const seg = el('div', 'seg ml-eff-seg');
  const buttons = model.efforts.map((e) => {
    const b = el('button', e === level ? 'on' : '', e);
    b.type = 'button';
    b.dataset.effort = e;
    b.setAttribute('aria-pressed', e === level ? 'true' : 'false');
    b.addEventListener('click', () => onPick(e));
    seg.appendChild(b);
    return b;
  });
  box.appendChild(seg);
  if (!level) box.appendChild(el('small', 'ml-eff-unset', t('ns.effort.unset')));
  box.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const i = buttons.indexOf(document.activeElement);
    let to = null;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') to = buttons[Math.max(0, Math.min(buttons.length - 1, (i < 0 ? 0 : i) + (e.key === 'ArrowRight' ? 1 : -1)))];
    else if (e.key === 'Home') to = buttons[0];
    else if (e.key === 'End') to = buttons[buttons.length - 1];
    else if (e.key === 'ArrowUp') to = row;
    else if (e.key === 'ArrowDown') {
      let n = box.nextElementSibling;
      while (n && !(n.matches('button') && !n.disabled)) n = n.nextElementSibling;
      to = n || null;
    } else return;
    e.preventDefault();
    e.stopPropagation();
    if (to) to.focus();
  });
  return box;
}

// a model's row that has its levels open under it: ↓ goes to the level chosen (else the first one)
export function intoEfforts(row, e) {
  if (e.key !== 'ArrowDown' || e.isComposing) return false;
  const box = row.nextElementSibling;
  if (!box || !box.classList.contains('ml-eff')) return false;
  e.preventDefault();
  e.stopPropagation();
  (box.querySelector('button.on') || box.querySelector('button')).focus();
  return true;
}
