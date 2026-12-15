// Optional extensions UI for OPTIONS → EXTENSIONS and SETUP's optional extensions step.
// Talks to GET /api/extensions, POST/DELETE /api/extensions/:id/install,
// PUT /api/settings, and POST /api/computer-use/emergency-stop.
import { api } from './api.js';
import { t } from './i18n.js';
import { searchSettings } from './search.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

function sourceLabel(src) {
  const map = {
    local: 'ext.source.local',
    sibling: 'ext.source.sibling',
    staged: 'ext.source.staged',
    release: 'ext.source.release',
    env: 'ext.source.env',
    path: 'ext.source.path',
  };
  return map[src] ? t(map[src]) : '';
}

function statusMeta(ext) {
  if (ext.id === 'crunch-sh' && ext.sourceMismatch) return { text: t('ext.sh.sourceMismatch'), cls: 'c-orange' };
  if (!ext.supported) return { text: t('ext.state.unsupported'), cls: 'opt-dim' };
  if (ext.source === 'disabled') return { text: t('ext.state.disabled'), cls: 'opt-dim' };
  if (ext.id === 'crunch-sh' && !ext.installed && ext.releaseReady === false) {
    return { text: t('ext.sh.noBuild'), cls: 'opt-dim' };
  }
  if (!ext.installed) return { text: t('ext.state.notInstalled'), cls: 'opt-dim' };
  if (ext.id === 'crunch-mouse' && ext.computerUse) {
    if (ext.computerUse.emergency_stopped) return { text: t('ext.state.stopped'), cls: 'c-red' };
    if (ext.computerUse.running) return { text: t('ext.state.running'), cls: 'c-mint' };
    return { text: t('ext.state.standby'), cls: 'c-mint' };
  }
  return { text: t('ext.state.installed'), cls: 'c-mint' };
}

function detailLine(ext) {
  const parts = [];
  const src = sourceLabel(ext.source);
  if (ext.installed && src) parts.push(src);
  if (ext.tag && (ext.source === 'release' || ext.downloaded)) parts.push(ext.tag);
  if (ext.id === 'crunch-mouse' && ext.installed && ext.computerUse) {
    const cu = ext.computerUse;
    const mode = cu.kernel_mode || cu.expected_kernel_mode || '-';
    const locks = Array.isArray(cu.assigned_windows) ? cu.assigned_windows.length : 0;
    parts.push(t('ext.kernel', { mode }));
    parts.push(t('ext.cursors', { n: cu.cursors_count || 0 }));
    parts.push(t('ext.windows', { n: locks }));
  }
  return parts.join(' · ');
}

function formatBytes(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(2)} MB`;
}

function makeSwitch(on, disabled, onClick) {
  const b = el('button', 'switch');
  b.type = 'button';
  b.disabled = !!disabled;
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.append(el('i'), el('span', '', on ? 'ON' : 'OFF'));
  b.addEventListener('click', onClick);
  return b;
}

// ── OPTIONS → EXTENSIONS ────────────────────────────────────────────────────
export function extensionsSection(parent, { tick = () => {}, flash = () => {} } = {}) {
  searchSettings(parent);
  parent.appendChild(el('p', 'opt-note', t('ext.help')));
  const box = el('div', 'ext-list');
  box.appendChild(el('div', 'opt-dim', t('ext.loading')));
  parent.appendChild(box);

  let data = null;
  const busyMap = new Map();

  const load = async ({ live = false } = {}) => {
    try {
      data = await api('GET', live ? '/api/extensions?live=1' : '/api/extensions');
      render();
    } catch (err) {
      box.textContent = '';
      if (err && err.status === 403) {
        box.appendChild(el('div', 'opt-note', t('ext.localOnly')));
      } else {
        box.appendChild(el('div', 'opt-note c-red', t('ext.err', { detail: (err && err.message) || '?' })));
      }
    }
  };

  const runAction = async (key, fn) => {
    if (busyMap.get(key)) return;
    busyMap.set(key, true);
    render();
    try {
      await fn();
    } catch (err) {
      flash((err && err.message) || t('ext.err', { detail: '?' }));
    } finally {
      busyMap.delete(key);
      await load();
    }
  };

  const renderCard = (ext) => {
    const card = el('div', 'pv');
    card.dataset.extId = ext.id;
    const st = statusMeta(ext);
    const installing = !!busyMap.get(`install:${ext.id}`) || !!ext.installing;
    const uninstalling = !!busyMap.get(`uninstall:${ext.id}`);
    const stopping = !!busyMap.get(`stop:${ext.id}`);
    const toggling = !!busyMap.get(`toggle:${ext.id}`);

    // Header row: name, badge, status
    const head = el('div', 'opt-row');
    const lab = el('div', 'opt-label');
    const titleLine = el('b', '', ext.name);
    if (ext.recommended) {
      const tag = el('span', 'opt-dim', ` · ${t('ext.recommended')}`);
      tag.style.fontWeight = 'normal';
      titleLine.appendChild(tag);
    }
    if (!ext.supported) {
      const tag = el('span', 'opt-dim', ` · ${t('ext.unsupportedOs')}`);
      tag.style.fontWeight = 'normal';
      titleLine.appendChild(tag);
    }
    lab.appendChild(titleLine);
    lab.appendChild(el('small', '', t(ext.id === 'crunch-sh' ? 'ext.sh.desc' : 'ext.mouse.desc')));
    const meta = detailLine(ext);
    if (meta) lab.appendChild(el('small', 'opt-dim', meta));

    const actions = el('div', 'opt-inline ext-actions');
    actions.appendChild(el('b', `ext-status ${st.cls}`, st.text));

    if (ext.supported && !ext.installed && ext.source !== 'disabled' && !(ext.id === 'crunch-sh' && ext.releaseReady === false)) {
      const btn = el('button', 'chip mini', installing ? t('ext.installing') : t('ext.install'));
      btn.type = 'button';
      btn.dataset.extInstall = ext.id;
      btn.disabled = installing || uninstalling;
      btn.addEventListener('click', () =>
        runAction(`install:${ext.id}`, async () => {
          await api('POST', `/api/extensions/${ext.id}/install`, {});
          tick();
          flash(t('ext.installedToast', { name: ext.name }));
        }),
      );
      actions.appendChild(btn);
    }

    if (ext.canUninstall) {
      const rmBtn = el('button', 'chip mini', uninstalling ? t('ext.uninstalling') : t('ext.uninstall'));
      rmBtn.type = 'button';
      rmBtn.dataset.extUninstall = ext.id;
      rmBtn.disabled = installing || uninstalling;
      rmBtn.addEventListener('click', () =>
        runAction(`uninstall:${ext.id}`, async () => {
          await api('DELETE', `/api/extensions/${ext.id}/install`);
          tick();
          flash(t('ext.uninstalledToast', { name: ext.name }));
        }),
      );
      actions.appendChild(rmBtn);
    }

    head.append(lab, actions);
    card.appendChild(head);

    // Enable / disable toggle row (for supported platforms)
    if (ext.supported) {
      const tRow = el('div', 'opt-row');
      const tLab = el('div', 'opt-label');
      const isSh = ext.id === 'crunch-sh';
      tLab.appendChild(el('b', '', t(isSh ? 'ext.sh.toggle' : 'ext.mouse.toggle')));
      tLab.appendChild(el('small', '', ext.locked ? t('ext.locked', { name: ext.locked }) : t(isSh ? 'ext.sh.toggleHelp' : 'ext.mouse.toggleHelp')));
      const sw = makeSwitch(!!ext.enabled, toggling || !!ext.locked, () =>
        runAction(`toggle:${ext.id}`, async () => {
          const next = !ext.enabled;
          const payload = isSh ? { crunchSh: next } : { computerUseMcp: next };
          await api('PUT', '/api/settings', payload);
          tick();
          flash(t(next ? 'ext.toggleOnToast' : 'ext.toggleOffToast', { name: ext.name }));
        }),
      );
      sw.dataset.extSwitch = ext.id;
      if (!isSh) sw.dataset.cuMcpSwitch = '1';
      tRow.append(tLab, sw);
      card.appendChild(tRow);
    }

    // Crunch Sh runtime metrics (since server start)
    if (ext.id === 'crunch-sh' && ext.metrics) {
      const m = ext.metrics;
      const calls = m.calls || { total: 0, run: 0, run_batch: 0, session: 0 };
      const mRow = el('div', 'opt-row');
      mRow.dataset.extMetrics = 'crunch-sh';
      const mLab = el('div', 'opt-label');
      mLab.appendChild(el('b', '', t('ext.sh.metricsTitle')));
      if (!calls.total) {
        mLab.appendChild(el('small', 'opt-dim', t('ext.sh.metricsEmpty')));
      } else {
        const chips = el('div', 'ext-metrics');
        chips.appendChild(
          el(
            'span',
            'ext-metric',
            t('ext.sh.metricsCalls', {
              total: calls.total,
              run: calls.run || 0,
              batch: calls.run_batch || 0,
              session: calls.session || 0,
            }),
          ),
        );
        chips.appendChild(
          el(
            'span',
            'ext-metric',
            m.rawBytes > 0
              ? t('ext.sh.metricsSaved', {
                  saved: formatBytes(m.savedBytes || 0),
                  pct: m.savedPct || 0,
                  raw: formatBytes(m.rawBytes || 0),
                })
              : t('ext.sh.metricsSavedZero'),
          ),
        );
        chips.appendChild(el('span', 'ext-metric', t('ext.sh.metricsSessions', { n: m.activeSessions || 0 })));
        chips.appendChild(el('span', m.errors > 0 ? 'ext-metric c-orange' : 'ext-metric', t('ext.sh.metricsErrors', { n: m.errors || 0 })));
        mLab.appendChild(chips);
      }
      const mActs = el('div', 'opt-inline ext-actions');
      const refBtn = el('button', 'chip mini', t('ext.refresh'));
      refBtn.type = 'button';
      refBtn.addEventListener('click', () => load({ live: false }));
      mActs.appendChild(refBtn);
      mRow.append(mLab, mActs);
      card.appendChild(mRow);
    }

    // Crunch Mouse live controls: Refresh, Emergency Stop, Locked Windows list
    if (ext.id === 'crunch-mouse' && ext.supported && ext.installed) {
      const cu = ext.computerUse || {};
      const stopped = !!cu.emergency_stopped;
      const cRow = el('div', 'opt-row');
      const cLab = el('div', 'opt-label');
      cLab.appendChild(el('b', '', t('ext.locksTitle')));
      const locks = Array.isArray(cu.assigned_windows) ? cu.assigned_windows : [];
      if (!locks.length) {
        cLab.appendChild(el('small', 'opt-dim', t('ext.locksNone')));
      } else {
        const listWrap = el('div', 'opt-chips');
        for (const item of locks) {
          listWrap.appendChild(el('span', 'opt-chip', `${item.window_id} · ${item.agent_id}`));
        }
        cLab.appendChild(listWrap);
      }
      const cActs = el('div', 'opt-inline ext-actions');
      const refBtn = el('button', 'chip mini', t('ext.refresh'));
      refBtn.type = 'button';
      refBtn.disabled = stopping;
      refBtn.addEventListener('click', () => load({ live: false }));

      const stopBtn = el('button', stopped ? 'chip mini' : 'chip mini c-red', stopped ? t('ext.resetStop') : t('ext.stop'));
      stopBtn.type = 'button';
      stopBtn.dataset.extStop = 'crunch-mouse';
      stopBtn.disabled = stopping;
      stopBtn.addEventListener('click', () =>
        runAction(`stop:${ext.id}`, async () => {
          await api('POST', '/api/computer-use/emergency-stop', {
            reason: stopped ? 'UI reset' : 'UI emergency stop',
            reset: stopped,
          });
          tick();
          flash(t(stopped ? 'ext.resetStopToast' : 'ext.stopToast'));
        }),
      );
      cActs.append(refBtn, stopBtn);
      cRow.append(cLab, cActs);
      card.appendChild(cRow);
    }

    return card;
  };

  const render = () => {
    if (!data || !Array.isArray(data.extensions)) return;
    box.textContent = '';
    for (const ext of data.extensions) {
      box.appendChild(renderCard(ext));
    }
  };

  load();
}

// ── SETUP wizard optional Extensions step ───────────────────────────────────
export function setupExtensionsStep(body, { toast = () => {} } = {}) {
  body.appendChild(el('p', 'su-help', t('ext.setup.help')));
  const list = el('div', 'su-hx');
  list.appendChild(el('div', 'opt-dim', t('ext.loading')));
  body.appendChild(list);
  body.appendChild(el('p', 'su-note', t('ext.setup.note')));

  let data = null;
  const busy = new Set();

  const load = async () => {
    try {
      data = await api('GET', '/api/extensions');
      render();
    } catch (err) {
      list.textContent = '';
      if (err && err.status === 403) {
        list.appendChild(el('p', 'su-note', t('ext.localOnly')));
      } else {
        list.appendChild(el('p', 'su-note warn', t('ext.err', { detail: (err && err.message) || '?' })));
      }
    }
  };

  const render = () => {
    if (!data || !Array.isArray(data.extensions)) return;
    list.textContent = '';
    for (const ext of data.extensions) {
      const card = el('div', 'su-hx-card');
      card.dataset.setupExt = ext.id;
      const head = el('div', 'su-hx-head');
      const nameEl = el('b', '', ext.name);
      if (ext.recommended) {
        const tag = el('span', 'opt-dim', ` · ${t('ext.recommended')}`);
        tag.style.fontWeight = 'normal';
        nameEl.appendChild(tag);
      }
      const st = statusMeta(ext);
      const badge = el('span', `su-hx-state ${ext.installed ? 'ok' : ''}`, st.text);
      head.append(nameEl, badge);
      card.appendChild(head);
      card.appendChild(el('p', 'su-help', t(ext.id === 'crunch-sh' ? 'ext.sh.desc' : 'ext.mouse.desc')));

      const meta = detailLine(ext);
      if (meta) card.appendChild(el('small', 'opt-dim', meta));

      if (ext.supported && !ext.installed && ext.source !== 'disabled' && !(ext.id === 'crunch-sh' && ext.releaseReady === false)) {
        const isBusy = busy.has(ext.id);
        const btn = el('button', 'su-btn', isBusy ? t('ext.installing') : t('ext.install'));
        btn.type = 'button';
        btn.dataset.setupExtInstall = ext.id;
        btn.disabled = isBusy;
        btn.addEventListener('click', async () => {
          if (busy.has(ext.id)) return;
          busy.add(ext.id);
          render();
          try {
            await api('POST', `/api/extensions/${ext.id}/install`, {});
            toast(t('ext.installedToast', { name: ext.name }));
          } catch (err) {
            toast((err && err.message) || t('ext.err', { detail: '?' }));
          } finally {
            busy.delete(ext.id);
            await load();
          }
        });
        const row = el('div', 'su-row');
        row.appendChild(btn);
        card.appendChild(row);
      }

      list.appendChild(card);
    }
  };

  load();
}
