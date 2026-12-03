// The SAVE POINT on the page (server/swarm/savepoint.js; docs/guide/party.md): a Swarm or a RAID in a folder that is
// not a git repository records the folder in the data folder, writes the files it changed back at its end, and can
// put them back as they were.
//   onLogClick(e, { sessionId })  the LOG's buttons: the SAVE POINT check (leave folders out and start, or stop) and
//                                 "Undo the write-back"
//   openRestore(id, { onDone })   the confirmation before an undo: what is put back, what is not (it changed after the
//                                 write-back); the user's own action, so no BOSS: the button is pressed once more
//   savePointList(box)            OPTIONS → DATA: every SAVE POINT, with [Undo] and [Remove]
import { api } from './api.js';
import { t } from './i18n.js';

// bytes as the screens say them
export function sizeText(n) {
  const b = Number(n) || 0;
  if (b >= 1073741824) return `${(b / 1073741824).toFixed(1)} GB`;
  if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');

// → true when the click was one of the SAVE POINT's buttons
export function onLogClick(e, { sessionId }) {
  const b = e.target.closest('[data-sp-act]');
  if (!b || b.disabled) return false;
  const act = b.dataset.spAct;
  if (act === 'restore') {
    openRestore(b.dataset.sp, {
      onDone: (r) => {
        b.disabled = true;
        b.textContent = t('orch.sw.spUndone', { n: r.restored.length });
      },
    });
    return true;
  }
  const card = b.closest('.sp-gate');
  if (!card || !sessionId) return true;
  const boxes = [...card.querySelectorAll('input[type="checkbox"]')];
  const on = new Set(boxes.filter((x) => x.checked).map((x) => x.value));
  // a folder under a left-out one is not named again
  const exclude = act === 'gate-start' ? boxes.filter((x) => x.checked && !(x.dataset.parent && on.has(x.dataset.parent))).map((x) => x.value) : [];
  for (const x of card.querySelectorAll('button')) x.disabled = true;
  const state = card.querySelector('.sp-gate-state');
  state.textContent = t('orch.sw.spGateSending');
  api('POST', `/api/sessions/${sessionId}/savepoint/gate`, { gateId: card.dataset.gate, action: act === 'gate-start' ? 'start' : 'cancel', exclude }).catch((err) => {
    for (const x of card.querySelectorAll('button')) x.disabled = false;
    state.textContent = String((err && err.message) || err);
  });
  return true;
}

// the confirmation screen of an undo
export async function openRestore(id, { onDone } = {}) {
  const ov = el('div', 'sp-modal');
  const box = el('div', 'sp-box');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  const head = el('div', 'sp-box-head');
  head.append(el('b', '', '💾 SAVE POINT'), el('span', '', t('opt.sp.undo.title')));
  const body = el('div', 'sp-box-body', t('opt.sp.loading'));
  const acts = el('div', 'sp-box-acts');
  box.append(head, body, acts);
  ov.append(box);
  const close = () => {
    ov.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  ov.addEventListener('click', (e) => e.target === ov && close());
  document.body.append(ov);
  const closeBtn = (label = t('opt.sp.close')) => {
    const b = el('button', 'chip', label);
    b.type = 'button';
    b.addEventListener('click', close);
    acts.replaceChildren(b);
    b.focus();
  };
  const fileList = (title, files, cls) => {
    const wrap = el('div', `sp-files ${cls}`);
    wrap.append(el('b', '', title));
    const ul = el('ul');
    for (const f of files.slice(0, 200)) ul.append(el('li', '', f));
    if (files.length > 200) ul.append(el('li', 'more', t('opt.sp.more', { n: files.length - 200 })));
    wrap.append(ul);
    return wrap;
  };
  let sp;
  try {
    sp = (await api('GET', `/api/savepoints/${id}?plan=1`)).savepoint;
  } catch (err) {
    body.textContent = String((err && err.message) || err);
    return closeBtn();
  }
  if (sp.status !== 'written' || !sp.plan) {
    body.textContent = sp.status === 'restored' ? t('opt.sp.undo.already', { n: sp.restored ? sp.restored.files : 0 }) : t('opt.sp.undo.nothing');
    return closeBtn();
  }
  body.replaceChildren(el('p', '', t('opt.sp.undo.ask', { folder: sp.folder })));
  if (sp.plan.restore.length) body.append(fileList(t('opt.sp.undo.back', { n: sp.plan.restore.length }), sp.plan.restore, 'back'));
  if (sp.plan.skipped.length) body.append(fileList(t('opt.sp.undo.keep', { n: sp.plan.skipped.length }), sp.plan.skipped, 'keep'));
  if (!sp.plan.restore.length) {
    body.append(el('p', 'sp-note', t('opt.sp.undo.none')));
    return closeBtn();
  }
  const go = el('button', 'chip sp-go', t('opt.sp.undo.go', { n: sp.plan.restore.length }));
  go.type = 'button';
  const no = el('button', 'chip', t('opt.sp.cancel'));
  no.type = 'button';
  no.addEventListener('click', close);
  go.addEventListener('click', async () => {
    go.disabled = true;
    no.disabled = true;
    try {
      const r = await api('POST', `/api/savepoints/${id}/restore`, {});
      body.replaceChildren(el('p', '', t('opt.sp.undo.done', { n: r.restored.length })));
      if (r.skipped.length) body.append(fileList(t('opt.sp.undo.keep', { n: r.skipped.length }), r.skipped, 'keep'));
      if (onDone) onDone(r);
      closeBtn();
    } catch (err) {
      body.append(el('p', 'sp-err', String((err && err.message) || err)));
      go.disabled = false;
      no.disabled = false;
    }
  });
  acts.replaceChildren(go, no);
  go.focus();
}

const STATUS = { running: 'opt.sp.st.running', written: 'opt.sp.st.written', kept: 'opt.sp.st.kept', restored: 'opt.sp.st.restored' };

// OPTIONS → DATA: one row per SAVE POINT (newest action first)
export async function savePointList(box) {
  box.replaceChildren(el('small', 'sp-note', t('opt.sp.loading')));
  let list = [];
  try {
    list = (await api('GET', '/api/savepoints')).savepoints || [];
  } catch (err) {
    box.replaceChildren(el('small', 'sp-err', String((err && err.message) || err)));
    return;
  }
  if (!list.length) {
    box.replaceChildren(el('small', 'sp-note', t('opt.sp.list.empty')));
    return;
  }
  const rows = list.map((sp) => {
    const row = el('div', `sp-row st-${sp.status}`);
    const name = el('div', 'sp-row-name');
    const folder = el('b', '', base(sp.folder));
    folder.title = sp.folder;
    name.append(folder, el('small', '', sp.folder));
    // which run made it: a Swarm or a RAID (game words stay in English)
    const facts = [sp.kind === 'raid' ? 'RAID' : 'SWARM', t(STATUS[sp.status] || 'opt.sp.st.kept'), when(sp.lastActionAt), sp.written.length ? t('opt.sp.list.written', { n: sp.written.length }) : '', sizeText(sp.size)].filter(Boolean);
    const info = el('div', 'sp-row-info', facts.join(' · '));
    const acts = el('div', 'sp-row-acts');
    if (sp.status === 'written') {
      const u = el('button', 'chip', t('opt.sp.list.undo'));
      u.type = 'button';
      u.addEventListener('click', () => openRestore(sp.id, { onDone: () => savePointList(box) }));
      acts.append(u);
    }
    if (sp.status !== 'running') {
      const d = el('button', 'chip', t('opt.sp.list.remove'));
      d.type = 'button';
      d.addEventListener('click', async () => {
        if (!window.confirm(t('opt.sp.list.removeConfirm', { folder: base(sp.folder), when: when(sp.lastActionAt) }))) return;
        d.disabled = true;
        try {
          await api('DELETE', `/api/savepoints/${sp.id}`);
        } catch (err) {
          info.textContent = String((err && err.message) || err);
          return;
        }
        savePointList(box);
      });
      acts.append(d);
    }
    row.append(name, info, acts);
    const files = filesFold(sp);
    if (files) row.append(files);
    return row;
  });
  box.replaceChildren(...rows);
}

// a row's files, folded: what the Swarm wrote back (+ added, ~ changed, − removed), what it left (changed while it
// ran), and what an undo put back or left
function filesFold(sp) {
  const written = sp.written || [];
  const skipped = sp.skipped || [];
  const r = sp.restored;
  if (!written.length && !skipped.length) return null;
  const fold = el('details', 'sp-row-files');
  fold.append(el('summary', '', t('opt.sp.list.files', { n: written.length + skipped.length })));
  const mark = { A: '+', M: '~', D: '−' };
  const list = (title, items, cls) => {
    const wrap = el('div', `sp-files ${cls}`);
    wrap.append(el('b', '', title));
    const ul = el('ul');
    for (const x of items.slice(0, 300)) ul.append(el('li', '', x));
    if (items.length > 300) ul.append(el('li', 'more', t('opt.sp.more', { n: items.length - 300 })));
    wrap.append(ul);
    return wrap;
  };
  if (written.length) fold.append(list(t('opt.sp.list.wrote', { n: written.length }), written.map((w) => `${mark[w.kind] || '·'} ${w.path}`), 'back'));
  if (skipped.length) fold.append(list(t('opt.sp.list.left', { n: skipped.length }), skipped, 'keep'));
  if (r && (r.list || []).length) fold.append(list(t('opt.sp.list.undid', { n: r.list.length, when: when(r.at) }), r.list, 'back'));
  if (r && (r.skipped || []).length) fold.append(list(t('opt.sp.list.notUndone', { n: r.skipped.length }), r.skipped, 'keep'));
  return fold;
}
