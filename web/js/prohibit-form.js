// The editor of one prohibition: its text, command shapes, path shapes, "reading too", and (optional) enabled and
// example operations. As you type, the server checks the draft (POST /prohibitions/test): whether it still matches
// the waiting operation (the warning, web/js/hazard.js) or which of its examples match (the review of the
// suggestions, web/js/rules-review.js), and which other shapes it also matches. Styles: web/hazard.css (hz-*).

import { api } from './api.js';
import { t } from './i18n.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
export const lines = (v) => String(v || '').split('\n').map((x) => x.trim()).filter(Boolean);

// item: the prohibition to start from; sessionId: whose rules API; approvalId: the waiting operation to test against
// (the warning); show: { enabled, examples, skipGm ("not for GameMaster") }. → { el, draft(), focus(), fail(message) }
export function prohibitionForm({ item, sessionId, approvalId = null, show = { enabled: true, examples: false, skipGm: false } }) {
  const it = item || {};
  const form = el('form', 'hz-form');
  form.addEventListener('submit', (e) => e.preventDefault());
  const field = (label, node, help) => {
    const row = el('label', 'hz-field');
    row.appendChild(el('span', '', label));
    row.appendChild(node);
    if (help) row.appendChild(el('small', '', help));
    form.appendChild(row);
    return node;
  };
  const area = (value, rows) => {
    const a = el('textarea');
    a.rows = rows;
    a.value = value;
    a.spellcheck = false;
    return a;
  };
  const text = field(t('rules.ed.text'), area(it.text || '', 2));
  const commands = field(t('rules.ed.commands'), area((it.commands || []).join('\n'), 3), t('rules.ed.commandsHelp'));
  const paths = field(t('rules.ed.paths'), area((it.paths || []).join('\n'), 2), t('rules.ed.pathsHelp'));
  const examples = show.examples ? field(t('rules.ed.examples'), area((it.examples || []).join('\n'), 2), t('rules.ed.examplesHelp')) : null;
  const checks = el('div', 'hz-checks');
  const box = (label, on, title) => {
    const l = el('label', 'hz-check');
    const c = el('input');
    c.type = 'checkbox';
    c.checked = !!on;
    l.appendChild(c);
    l.appendChild(el('span', '', label));
    if (title) l.title = title;
    checks.appendChild(l);
    return c;
  };
  const reads = box(t('rules.ed.reads'), it.reads);
  const skipGm = show.skipGm ? box(t('rules.ed.skipGm'), it.skipGameMaster, t('rules.ed.skipGmHelp')) : null;
  const enabled = show.enabled ? box(t('rules.ed.enabled'), it.enabled !== false) : null;
  form.appendChild(checks);
  const status = el('p', 'hz-test');
  const exList = el('ul', 'hz-examples');
  const same = el('p', 'hz-same');
  form.appendChild(status);
  form.appendChild(exList);
  form.appendChild(same);

  const draft = () => ({
    text: text.value.trim(),
    commands: lines(commands.value),
    paths: lines(paths.value),
    reads: reads.checked,
    ...(skipGm ? { skipGameMaster: skipGm.checked } : {}),
    ...(enabled ? { enabled: enabled.checked } : {}),
    ...(examples ? { examples: lines(examples.value) } : {}),
  });
  const fail = (message) => {
    status.textContent = t('rules.ed.failed', { error: message });
    status.className = 'hz-test hit';
  };
  // the server's check of the draft, asked as you type
  let timer = null;
  const test = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const d = draft();
      if (enabled && !d.enabled) {
        status.textContent = t('rules.ed.noMatch');
        status.className = 'hz-test pass';
        exList.textContent = '';
        return;
      }
      try {
        const r = await api('POST', `/api/sessions/${sessionId}/prohibitions/test`, { item: d, ...(approvalId ? { approvalId } : {}) });
        if (approvalId) {
          status.textContent = t(r.matches ? 'rules.ed.matches' : 'rules.ed.noMatch');
          status.className = `hz-test ${r.matches ? 'hit' : 'pass'}`;
        } else {
          status.textContent = d.commands.length + d.paths.length ? '' : t('rules.ed.instructionOnly');
          status.className = 'hz-test';
        }
        exList.textContent = '';
        (d.examples || []).forEach((ex, i) => {
          const ok = !!(r.examples || [])[i];
          const li = el('li', ok ? 'pass' : 'hit', `${ok ? '✓' : '✗'} ${ex}`);
          li.title = t(ok ? 'rules.ed.exHit' : 'rules.ed.exMiss');
          exList.appendChild(li);
        });
        const alts = Object.values(r.sameAs || {}).flat();
        same.textContent = alts.length ? t('rules.ed.sameAs', { list: alts.slice(0, 6).join(' / ') }) : '';
      } catch (err) {
        fail(err.message);
      }
    }, 250);
  };
  for (const n of [text, commands, paths, examples].filter(Boolean)) n.addEventListener('input', test);
  for (const n of [reads, skipGm, enabled].filter(Boolean)) n.addEventListener('change', test);
  test();
  return { el: form, draft, fail, focus: () => text.focus({ preventScroll: true }) };
}
