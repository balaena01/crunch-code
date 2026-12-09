// Minimal local-only crunch-mouse status & Emergency Stop block inside OPTIONS -> SAFETY.
// Talks to GET /api/computer-use/status and POST /api/computer-use/emergency-stop.
import { api } from './api.js';
import { t } from './i18n.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

export function computerUseSection(parent, { tick = () => {}, flash = () => {} } = {}) {
  parent.appendChild(el('div', 'opt-sub', t('cu.heading')));

  const row = el('div', 'opt-row');
  const lab = el('div', 'opt-label');
  lab.appendChild(el('b', '', t('cu.statusLabel')));
  lab.appendChild(el('small', '', t('cu.statusHelp')));

  const meta = el('small', 'opt-dim', t('cu.loading'));
  lab.appendChild(meta);

  const ctl = el('div', 'opt-chips');
  const badge = el('b', 'opt-dim', t('cu.loading'));
  const refreshBtn = el('button', 'chip mini', t('cu.refresh'));
  refreshBtn.type = 'button';
  const stopBtn = el('button', 'chip mini', t('cu.stopBtn'));
  stopBtn.type = 'button';
  stopBtn.hidden = true;

  ctl.append(badge, refreshBtn, stopBtn);
  row.append(lab, ctl);
  parent.appendChild(row);

  let state = null;
  let busy = false;

  const paint = () => {
    if (!state) return;
    if (state.localOnly) {
      badge.className = 'opt-dim';
      badge.textContent = t('cu.localOnly');
      meta.textContent = '';
      refreshBtn.hidden = true;
      stopBtn.hidden = true;
      return;
    }
    if (!state.available) {
      badge.className = 'opt-dim';
      badge.textContent = t('cu.unavailable');
      meta.textContent = state.reason || '';
      stopBtn.hidden = true;
      return;
    }
    const stopped = !!state.emergency_stopped;
    const running = !!state.running;
    badge.className = stopped ? 'c-red' : running ? 'c-mint' : 'opt-dim';
    badge.textContent = stopped ? t('cu.stopped') : running ? t('cu.running') : t('cu.standby');

    const mode = state.kernel_mode || state.expected_kernel_mode || '-';
    const cursors = Array.isArray(state.cursors) ? state.cursors.length : 0;
    const assigned = Array.isArray(state.assigned_windows) ? state.assigned_windows.length : 0;
    meta.textContent = `${t('cu.kernel', { mode })} · ${t('cu.cursors', { n: cursors })} · ${t('cu.windows', { n: assigned })}`;

    stopBtn.hidden = false;
    stopBtn.className = stopped ? 'chip mini' : 'chip mini c-red';
    stopBtn.textContent = stopped ? t('cu.resetBtn') : t('cu.stopBtn');
    stopBtn.disabled = busy;
    refreshBtn.disabled = busy;
  };

  const load = async ({ live = false } = {}) => {
    busy = true;
    refreshBtn.disabled = true;
    stopBtn.disabled = true;
    try {
      state = await api('GET', live ? '/api/computer-use/status?live=1' : '/api/computer-use/status');
    } catch (err) {
      if (err && err.status === 403) {
        state = { localOnly: true };
      } else {
        badge.className = 'c-red';
        badge.textContent = t('cu.err', { detail: (err && err.message) || '?' });
        meta.textContent = '';
      }
    } finally {
      busy = false;
      refreshBtn.disabled = false;
      stopBtn.disabled = false;
      paint();
    }
  };

  refreshBtn.addEventListener('click', () => load({ live: false }));
  stopBtn.addEventListener('click', async () => {
    if (busy || !state || !state.available) return;
    const reset = !!state.emergency_stopped;
    busy = true;
    paint();
    try {
      await api('POST', '/api/computer-use/emergency-stop', {
        reason: reset ? 'UI reset' : 'UI emergency stop',
        reset,
      });
      tick();
      flash(reset ? t('cu.resetDone') : t('cu.stopDone'));
      await load({ live: false });
    } catch (err) {
      flash((err && err.message) || t('cu.err', { detail: '?' }));
    } finally {
      busy = false;
      paint();
    }
  });

  load({ live: false });
}
