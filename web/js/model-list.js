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
import { t } from './i18n.js';

const KEY = 'adhd-herness:modelGroups'; // old app name kept on purpose, like the other keys
const ORDER = ['claude-code', 'codex', 'grok', 'antigravity', 'trial', 'gemini', 'other', 'api', 'test'];

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

export function groupKeyOf(m) {
  if (m.provider === 'mock') return 'test';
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
