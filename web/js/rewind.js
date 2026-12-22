// Turn-boundary /rewind UI (Phase 2): confirmation modal (turn picker + 3 modes + 2-tier file list with external
// edit opt-in) and LOG rewind banner with 1-click Undo. Mirrors web/js/savepoint.js modal patterns.
import { api } from './api.js';
import { t } from './i18n.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const STATUS_MARK = { A: '−', M: '~', D: '+' }; // A in diff (created after beforeSnap) → moved to trash (−); D → restored (+)

function reasonText(code) {
  const key = `tr.rewind.reason.${code || 'off'}`;
  const got = t(key);
  return got === key ? String(code || '') : got;
}

function conflictText(conflict) {
  if (!conflict) return '';
  if (conflict.code === 'selfRunning') return t('tr.rewind.conflictSelf');
  const list = (conflict.sessions || []).map((s) => `#${s.seq} ${s.title}`).join(', ');
  return t('tr.rewind.conflictOther', { list });
}

// LOG banner for a completed (or undone) rewind; survives page reload because session.rewinds is stored on head.
export function rewindBanner(entry) {
  const div = el('div', `rw-banner${entry.undone ? ' undone' : ''}`);
  div.dataset.rewindId = entry.id;
  const icon = el('span', 'rw-banner-ico', '↺');
  const text = el('span', 'rw-banner-text');
  if (entry.undone) {
    text.textContent = t('tr.rewind.banner.undone');
  } else {
    const k = `tr.rewind.banner.${entry.mode || 'both'}`;
    text.textContent = t(k, { turns: entry.turnsDropped || 0, files: entry.filesRestored || 0 });
  }
  div.append(icon, text);
  if (entry.at) div.append(el('small', 'rw-banner-at', when(entry.undone && entry.undoneAt ? entry.undoneAt : entry.at)));
  if (!entry.undone && entry.undoable !== false) {
    const btn = el('button', 'chip mini rw-undo-btn', t('tr.rewind.undo'));
    btn.type = 'button';
    btn.dataset.rewindUndo = entry.id;
    div.append(btn);
  }
  return div;
}

export function syncRewindBanners(container, rewinds) {
  if (!Array.isArray(rewinds) || !rewinds.length) return;
  for (const banner of container.querySelectorAll('.rw-banner[data-rewind-id]')) {
    const entry = rewinds.find(r => r.id === banner.dataset.rewindId);
    if (!entry) continue;
    if (entry.undone && !banner.classList.contains('undone')) {
      banner.replaceWith(rewindBanner(entry));
    } else if (entry.undone || entry.undoable === false) {
      banner.querySelector('.rw-undo-btn')?.remove();
    } else if (!banner.querySelector('.rw-undo-btn')) {
      banner.replaceWith(rewindBanner(entry));
    }
  }
}

// Click delegation on the LOG container → true when handled
export function onRewindClick(e, { sessionId, onDone } = {}) {
  const turnBtn = e.target.closest('[data-rewind-turn]');
  if (turnBtn && sessionId) {
    openRewindModal({ sessionId, turnId: turnBtn.dataset.rewindTurn, onDone });
    return true;
  }
  const undoBtn = e.target.closest('[data-rewind-undo]');
  if (undoBtn && !undoBtn.disabled && sessionId) {
    const rewindId = undoBtn.dataset.rewindUndo;
    undoBtn.disabled = true;
    undoBtn.textContent = t('tr.rewind.undoing');
    api('POST', `/api/sessions/${encodeURIComponent(sessionId)}/rewind/undo`, { rewindId })
      .then((res) => {
        if (onDone) onDone(res);
      })
      .catch((err) => {
        undoBtn.disabled = false;
        undoBtn.textContent = t('tr.rewind.undo');
        const row = undoBtn.closest('.rw-banner');
        if (row) {
          let errEl = row.querySelector('.rw-banner-err');
          if (!errEl) {
            errEl = el('div', 'rw-banner-err');
            row.append(errEl);
          }
          errEl.textContent = String((err && err.message) || err);
        }
      });
    return true;
  }
  return false;
}

// Opens the /rewind confirmation modal. When turnId is omitted (called from /rewind command), shows a turn picker first.
export async function openRewindModal({ sessionId, turnId = null, onDone = null } = {}) {
  if (!sessionId) return;
  const ov = el('div', 'sp-modal rw-modal');
  const box = el('div', 'sp-box rw-box');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  const head = el('div', 'sp-box-head');
  head.append(el('b', '', '↺ REWIND'), el('span', '', t('tr.rewind.title')));
  const body = el('div', 'sp-box-body', t('tr.rewind.loading'));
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

  const closeBtn = (label = t('tr.rewind.close')) => {
    const b = el('button', 'chip', label);
    b.type = 'button';
    b.addEventListener('click', close);
    acts.replaceChildren(b);
    b.focus();
  };

  let openedFromPicker = !turnId;

  const showPicker = async () => {
    body.replaceChildren(el('p', 'sp-note', t('tr.rewind.loading')));
    closeBtn(t('tr.rewind.cancel'));
    let data;
    try {
      data = await api('GET', `/api/sessions/${encodeURIComponent(sessionId)}/rewind`);
    } catch (err) {
      body.replaceChildren(el('p', 'sp-err', String((err && err.message) || err)));
      return closeBtn();
    }
    const turns = Array.isArray(data && data.turns) ? data.turns : [];
    if (!turns.length) {
      body.replaceChildren(el('p', 'sp-note', t('tr.rewind.empty')));
      return closeBtn();
    }
    body.replaceChildren(el('p', '', t('tr.rewind.pickTitle')));
    const list = el('div', 'rw-turn-list');
    // Newest first so recent turns are easiest to pick
    for (const tr of turns.slice().reverse()) {
      const btn = el('button', 'rw-turn-row');
      btn.type = 'button';
      const top = el('div', 'rw-turn-top');
      top.append(el('b', '', `#${tr.index + 1}`), el('span', 'rw-turn-text', tr.text || '(empty)'));
      const meta = el('div', 'rw-turn-meta');
      const bits = [when(tr.startedAt)];
      if (tr.hasCheckpoint) bits.push(t('tr.rewind.changed', { n: tr.changed || 0 }));
      else bits.push(t('tr.rewind.noFileCp'));
      meta.textContent = bits.join(' · ');
      btn.append(top, meta);
      btn.addEventListener('click', () => showPlan(tr.id));
      list.append(btn);
    }
    body.append(list);
    closeBtn(t('tr.rewind.cancel'));
  };

  const showPlan = async (targetTurnId) => {
    body.replaceChildren(el('p', 'sp-note', t('tr.rewind.loading')));
    acts.replaceChildren();
    let plan;
    try {
      plan = await api('POST', `/api/sessions/${encodeURIComponent(sessionId)}/rewind/plan`, { turnId: targetTurnId });
    } catch (err) {
      body.replaceChildren(el('p', 'sp-err', String((err && err.message) || err)));
      return closeBtn();
    }

    body.replaceChildren();
    if (openedFromPicker) {
      const back = el('button', 'chip mini rw-back', t('tr.rewind.back'));
      back.type = 'button';
      back.addEventListener('click', showPicker);
      body.append(back);
    }
    body.append(el('p', 'rw-target', t('tr.rewind.target', { text: plan.turn.text || `#${plan.turn.index + 1}`, n: plan.turn.turnsDropped })));

    if (plan.conflict) {
      body.append(el('p', 'sp-err', conflictText(plan.conflict)));
    }
    if (plan.filesOffReason && !plan.conflict) {
      body.append(el('p', 'sp-note', t('tr.rewind.filesDisabled', { reason: reasonText(plan.filesOffReason) })));
    }

    // 3 mode options
    const modesWrap = el('div', 'rw-modes');
    const modeDefs = [
      { id: 'both', ok: !!plan.can.both },
      { id: 'files', ok: !!plan.can.files },
      { id: 'conversation', ok: !!plan.can.conversation },
    ];
    let selectedMode = plan.can.both ? 'both' : plan.can.conversation ? 'conversation' : plan.can.files ? 'files' : '';
    const radios = new Map();
    for (const m of modeDefs) {
      const lab = el('label', `rw-mode${m.ok ? '' : ' off'}`);
      const inp = document.createElement('input');
      inp.type = 'radio';
      inp.name = 'rw-mode';
      inp.value = m.id;
      inp.disabled = !m.ok;
      inp.checked = m.id === selectedMode;
      inp.addEventListener('change', () => {
        selectedMode = m.id;
        syncFilesSection();
      });
      lab.append(inp, el('span', '', t(`tr.rewind.mode.${m.id}`)));
      modesWrap.append(lab);
      radios.set(m.id, inp);
    }
    body.append(modesWrap);

    // File preview section (restore, external opt-in checkboxes, skipped)
    const filesBox = el('div', 'rw-files-wrap');
    const extBoxes = [];
    if (plan.ok) {
      if (plan.restore.length) {
        const wrap = el('div', 'sp-files back');
        wrap.append(el('b', '', t('tr.rewind.files.restore', { n: plan.restore.length })));
        const ul = el('ul');
        for (const f of plan.restore.slice(0, 150)) ul.append(el('li', '', `${STATUS_MARK[f.status] || '·'} ${f.rel}`));
        if (plan.restore.length > 150) ul.append(el('li', 'more', t('tr.rewind.files.more', { n: plan.restore.length - 150 })));
        wrap.append(ul);
        filesBox.append(wrap);
      }
      if (plan.external.length) {
        const wrap = el('div', 'sp-files keep');
        wrap.append(el('b', '', t('tr.rewind.files.external', { n: plan.external.length })));
        const list = el('div', 'rw-ext-list');
        for (const f of plan.external.slice(0, 100)) {
          const row = el('label', 'rw-ext-row');
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.value = f.rel;
          extBoxes.push(cb);
          row.append(cb, el('span', '', `${STATUS_MARK[f.status] || '·'} ${f.rel}`));
          list.append(row);
        }
        wrap.append(list);
        filesBox.append(wrap);
      }
      if (plan.skipped.length) {
        const wrap = el('div', 'sp-files keep');
        wrap.append(el('b', '', t('tr.rewind.files.skipped', { n: plan.skipped.length })));
        const ul = el('ul');
        for (const f of plan.skipped.slice(0, 100)) {
          const whyKey = `tr.rewind.skipReason.${f.reason || 'big'}`;
          const why = t(whyKey);
          ul.append(el('li', '', `${f.rel} (${why === whyKey ? f.reason : why})`));
        }
        wrap.append(ul);
        filesBox.append(wrap);
      }
      if (!plan.restore.length && !plan.external.length && !plan.skipped.length) {
        filesBox.append(el('p', 'sp-note', t('tr.rewind.files.none')));
      }
    }
    body.append(filesBox);

    const errLine = el('p', 'sp-err');
    errLine.hidden = true;
    body.append(errLine);

    const syncFilesSection = () => {
      filesBox.hidden = selectedMode === 'conversation' || !plan.ok;
    };
    syncFilesSection();

    const go = el('button', 'chip sp-go', t('tr.rewind.go'));
    go.type = 'button';
    go.disabled = !selectedMode;
    const cancel = el('button', 'chip', t('tr.rewind.cancel'));
    cancel.type = 'button';
    cancel.addEventListener('click', close);

    go.addEventListener('click', async () => {
      if (!selectedMode) return;
      go.disabled = true;
      cancel.disabled = true;
      go.textContent = t('tr.rewind.running');
      errLine.hidden = true;
      const allowExternal = extBoxes.filter((cb) => cb.checked).map((cb) => cb.value);
      try {
        const res = await api('POST', `/api/sessions/${encodeURIComponent(sessionId)}/rewind`, {
          turnId: targetTurnId,
          mode: selectedMode,
          allowExternal,
        });
        close();
        if (onDone) onDone(res);
      } catch (err) {
        errLine.textContent = String((err && err.message) || err);
        errLine.hidden = false;
        go.disabled = false;
        cancel.disabled = false;
        go.textContent = t('tr.rewind.go');
      }
    });

    acts.replaceChildren(go, cancel);
    (go.disabled ? cancel : go).focus();
  };

  if (turnId) await showPlan(turnId);
  else await showPicker();
}
