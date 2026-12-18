// OPTIONS → TRACE (Agent Trace Recorder: settings, read-only provider policies, live stats,
// trace viewer, delete, separated Debug/Audit Export & Training Dataset Export).
import { api, getPass } from './api.js';
import { t, lang } from './i18n.js';
import { fmtBytes } from './storage-bar.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const TARGET_KEYS = [
  'systemPrompt',
  'userPrompt',
  'thinking',
  'assistantMessage',
  'toolDefinitions',
  'toolCalls',
  'toolResults',
  'gitDiff',
  'testResults',
  'errorRecovery',
  'gmDecisions',
  'interAgent',
];

const OUTCOME_KEYS = ['success', 'partial_success', 'failed', 'interrupted', 'unverified'];
const TRAINING_FORMAT_KEYS = ['full', 'openai_messages', 'assistant_turns', 'gm_only', 'worker_only'];
const LICENSE_KEYS = ['all', 'with_agreement', 'permissive_code'];
const CRITICAL_LIMIT = 20;
const validTraceId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(id);

function fmtNum(n) {
  return Number(n || 0).toLocaleString(lang === 'ja' ? 'ja-JP' : 'en-US');
}

// Only local labels may reach the UI, never a server-supplied kind or detail.
function criticalLabel(kind) {
  switch (kind) {
    case 'raw_user_path': return t('traj.finding.path');
    case 'email': return t('traj.finding.email');
    case 'invalid_json': return t('traj.finding.format');
    case 'private_key': case 'anthropic_key': case 'openai_key': case 'github_token':
    case 'xai_key': case 'google_key': case 'aws_key': case 'slack_token': case 'jwt':
      return t('traj.finding.credentials');
    default: return '';
  }
}

function warningLabel(kind) {
  switch (kind) {
    case 'ip_address': return t('traj.finding.ip');
    case 'external_url': return t('traj.finding.url');
    case 'high_entropy': return t('traj.finding.entropy');
    default: return t('traj.finding.warning');
  }
}

function hiddenReasons(audit, reviewLabel) {
  const labels = new Set();
  const generic = t('traj.finding.critical');
  if (Array.isArray(audit?.criticalWarnings)) {
    for (const w of audit.criticalWarnings) labels.add(criticalLabel(w?.kind) || generic);
  }
  if (!labels.size && Array.isArray(audit?.warnings)) {
    for (const w of audit.warnings) {
      const label = criticalLabel(w?.kind);
      if (label || w?.severity === 'critical') labels.add(label || generic);
    }
  }
  if (labels.size) return [...labels].join(' · ');
  return reviewLabel || (audit?.hasCritical || audit?.criticalCount > 0 ? generic : '');
}

function outcomeClass(st) {
  if (st === 'success') return 'ok';
  if (st === 'failed' || st === 'interrupted') return 'bad';
  if (st === 'partial_success') return 'warn';
  return '';
}

function policyBadgeInfo(item) {
  if (item.provenance_status === 'mixed_restricted') return { cls: 'bad', text: t('traj.badge.mixedRestricted') };
  if (item.training_allowed) return { cls: 'ok', text: t('traj.badge.trainAllowed') };
  if (item.training_status === 'restricted') return { cls: 'bad', text: t('traj.badge.trainRestricted') };
  return { cls: 'warn', text: t('traj.badge.trainUnverified') };
}

function stateBadge(allowed, status) {
  if (allowed) return { cls: 'ok', text: t('traj.policyState.allowed') };
  if (status === 'restricted') return { cls: 'bad', text: t('traj.policyState.restricted') };
  if (status === 'unverified') return { cls: 'warn', text: t('traj.policyState.unverified') };
  return { cls: 'bad', text: t('traj.policyState.denied') };
}

export function trajectorySection(menu, container) {
  const wrap = el('div', 'tj-wrap');
  container.appendChild(wrap);

  const state = { settingsView: null, stats: null, list: null };

  const flash = (msg, bad = false) => {
    if (menu && typeof menu.flash === 'function') menu.flash(msg);
    else if (bad) console.error(msg);
  };

  async function loadAll() {
    try {
      let settingsView;
      let stats;
      let list;
      try {
        const ov = await api('GET', '/api/trajectory/overview?limit=30');
        settingsView = ov?.settingsView;
        stats = ov?.stats;
        list = ov?.list;
      } catch (err) {
        if (err && err.status === 404) {
          [settingsView, stats, list] = await Promise.all([
            api('GET', '/api/trajectory/settings'),
            api('GET', '/api/trajectory/stats'),
            api('GET', '/api/trajectory/list?limit=30'),
          ]);
        } else {
          throw err;
        }
      }
      if (!wrap.isConnected) return;
      state.settingsView = settingsView;
      state.stats = stats;
      state.list = list;
      render();
    } catch (err) {
      if (!wrap.isConnected) return;
      wrap.replaceChildren(el('div', 'tj-status bad', `${t('traj.loadError')}: ${err && err.message ? err.message : err}`));
    }
  }

  async function savePatch(patch, statusEl = null) {
    try {
      state.settingsView = await api('PUT', '/api/trajectory/settings', patch);
      state.stats = await api('GET', '/api/trajectory/stats');
      if (menu && typeof menu.tick === 'function') menu.tick();
      render();
      if (statusEl) statusEl.textContent = t('traj.saved');
    } catch (err) {
      flash(err.message, true);
    }
  }

  async function downloadJsonl(opts, selection, current) {
    const doExport = async (fresh = false) =>
      fetch('/api/trajectory/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Crunch-Lang': lang, 'X-Crunch-Pass': (await getPass(fresh)) || '' },
        credentials: 'same-origin',
        body: JSON.stringify(opts),
      });
    let res = await doExport(false);
    if (res.status === 403) {
      let maybePass = null;
      try {
        maybePass = await res.clone().json();
      } catch {
        maybePass = null;
      }
      if (maybePass && maybePass.pass === 'needed') res = await doExport(true);
    }
    if (res.status === 403) return { denied: true };
    if (res.status === 422) {
      // The export response contains findings, not a review or a preview.
      const body = await res.json();
      if (body?.code === 'WORKER_REVIEW_CHANGED') return { stale: true };
      const warnings = body?.criticalWarnings;
      if (body?.code !== 'AUDIT_FAILED' || !Array.isArray(warnings) || !warnings.length) return null;
      const rows = warnings.slice(0, CRITICAL_LIMIT)
        .filter((w) => validTraceId(w?.trajectory_id) && typeof w.kind === 'string' && w.kind &&
          (w.severity === undefined || w.severity === 'critical'))
        .map(({ trajectory_id, kind }) => ({ trajectory_id, kind }));
      return rows.length ? { rows, total: warnings.length, workerPathReview: body.workerPathReview } : null;
    }
    if (res.status !== 200 || !/^application\/x-ndjson(?:;|$)/i.test(res.headers.get('Content-Type') || '')) return null;
    const lines = Number(res.headers.get('X-Trajectory-Lines')) || 0;
    // A server that does not recognize the reviewed selection must not cause a download.
    if (selection && (!current() || res.headers.get('X-Export-Mode') !== 'training' ||
        res.headers.get('X-Worker-Path-Excluded') !== String(selection.excludedCount) ||
        res.headers.get('X-Trajectory-Count') !== String(selection.remainingCount) ||
        lines !== selection.remainingCount)) {
      await res.body?.cancel();
      return { stale: true };
    }
    const text = await res.text();
    if (selection && (!text || !current())) return { stale: true };
    const cd = res.headers.get('Content-Disposition') || '';
    const fnMatch = cd.match(/filename="([^"]+)"/);
    const filename = fnMatch ? fnMatch[1] : `crunch-traces-${opts.format || 'export'}.jsonl`;
    const blob = new Blob([text], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { lines };
  }

  // Open only on an explicit click. Keep the form, review page and scroll position intact.
  async function showDetails(id, reviewLabel = '') {
    const dialog = el('dialog', 'tj-detail-dialog');
    dialog.setAttribute('aria-label', t('traj.viewerTitle'));
    const viewer = el('div', 'tj-viewer');
    const head = el('div', 'tj-card-head');
    const close = el('button', 'chip mini', t('traj.closeView'));
    close.type = 'button';
    close.onclick = () => dialog.close();
    head.append(el('h4', '', t('traj.viewerTitle')), close);
    const status = el('div', 'tj-status', t('traj.detailLoading'));
    status.setAttribute('role', 'status');
    viewer.append(head, status);
    dialog.appendChild(viewer);
    dialog.onclose = () => dialog.remove();
    wrap.appendChild(dialog);
    dialog.showModal();
    try {
      const item = await api('GET', `/api/trajectory/items/${encodeURIComponent(id)}`);
      if (!dialog.isConnected || !dialog.open) return;
      // Older servers may send the entire record even after a failed audit.
      // Validate the verdict before reading any body or policy fields into the DOM.
      const audit = item?.audit;
      if (audit?.hasCritical !== false || (audit.criticalCount ?? 0) !== 0 || !Array.isArray(audit.warnings) ||
          audit.clean !== (audit.warnings.length === 0) || audit.warnings.some((w) => w?.severity !== 'warning' || criticalLabel(w.kind)) ||
          (audit.criticalWarnings !== undefined && (!Array.isArray(audit.criticalWarnings) || audit.criticalWarnings.length)) ||
          item.trajectory?.trajectory_id !== id) {
        status.className = 'tj-status bad';
        status.textContent = t('traj.detailHidden');
        const reasons = hiddenReasons(audit, reviewLabel);
        if (reasons) status.prepend(el('strong', 'tj-finding-label', reasons));
        return;
      }
      status.className = audit.clean ? 'tj-status' : 'tj-status warn';
      status.textContent = audit.clean ? t('traj.viewerAuditClean') : t('traj.viewerAuditWarn', { n: audit.warnings.length });
      const pe = item.policyEvaluation;
      if (pe?.policy) {
        viewer.appendChild(el('small', 'tj-help', t('traj.viewerPolicyLine', {
          status: pe.policy.training_status || 'unverified',
          provenance: pe.provenance ? pe.provenance.status : 'unverified',
          basis: pe.policy.policy_basis || '',
        })));
      }
      viewer.appendChild(el('pre', 'tj-pre', JSON.stringify(item.trajectory, null, 2)));
    } catch {
      status.className = 'tj-status bad';
      status.textContent = t('traj.detailFailed');
    }
  }

  function paintFindings(box, findings, total, critical) {
    // Counts refer to findings, not unique IDs.
    const rows = Array.isArray(findings) ? findings.slice(0, critical ? CRITICAL_LIMIT : 25) : [];
    if (rows.length < total) {
      box.appendChild(el('div', 'tj-help', t('traj.reviewLimited', { available: fmtNum(rows.length), total: fmtNum(total) })));
    }
    if (!rows.length) return;
    const list = el('ul', critical ? 'tj-warn-list bad' : 'tj-warn-list');
    const pageSize = 10;
    const show = (start) => {
      list.replaceChildren();
      for (const w of rows.slice(start, start + pageSize)) {
        const id = w?.trajectory_id;
        const validId = validTraceId(id);
        const row = el('li');
        if (critical) {
          const label = criticalLabel(w?.kind) || t('traj.finding.critical');
          const info = el('div', 'tj-finding');
          info.append(el('strong', 'tj-finding-label', label), el('span', 'tj-item-id', validId ? id : t('traj.detailFailed')));
          row.appendChild(info);
          if (validId) {
            const details = el('button', 'chip mini', t('traj.detailBtn'));
            details.type = 'button';
            details.setAttribute('aria-haspopup', 'dialog');
            details.onclick = () => showDetails(id, label);
            row.appendChild(details);
          }
        } else row.textContent = [validId && id, warningLabel(w?.kind)].filter(Boolean).join(' · ');
        list.appendChild(row);
      }
    };
    if (rows.length > pageSize) {
      const controls = el('div', 'tj-actions');
      const status = el('span', 'tj-help');
      status.setAttribute('aria-live', 'polite');
      const range = (start) => {
        const first = start + 1, last = Math.min(start + pageSize, rows.length);
        return first === last ? fmtNum(first) : t('traj.reviewRange', { first, last });
      };
      const page = (start) => {
        status.textContent = t('traj.reviewShowing', { range: range(start), total: fmtNum(total) });
        controls.replaceChildren(status);
        for (const next of [start - pageSize, start + pageSize]) {
          if (next < 0 || next >= rows.length) continue;
          const button = el('button', 'chip', t('traj.reviewShow', { range: range(next) }));
          button.type = 'button';
          button.onclick = () => page(next);
          controls.appendChild(button);
        }
        show(start);
      };
      box.appendChild(controls);
      page(0);
    } else show(0);
    box.appendChild(list);
  }

  function paintReviewInto(box, rev) {
    box.innerHTML = '';
    if (!rev) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const critical = rev.hasCritical || rev.criticalCount > 0 || rev.criticalWarnings?.length > 0;
    if (!critical && rev.blocked) {
      box.appendChild(el('div', 'tj-status bad', t('traj.reviewFailed')));
      return;
    }
    if (rev.matchedCount === 0) {
      box.appendChild(el('p', 'tj-help', t('traj.reviewEmpty', { excluded: fmtNum(rev.excludedByPolicyCount || 0) })));
      if (rev.excludedByPolicyCount > 0) {
        box.appendChild(el('div', 'tj-status warn', t('traj.reviewPolicyExcluded', { n: fmtNum(rev.excludedByPolicyCount) })));
      }
      return;
    }
    box.appendChild(el('b', '', t('traj.reviewSummary', {
      matched: fmtNum(rev.matchedCount),
      total: fmtNum(rev.totalScanned),
      lines: fmtNum(rev.estimatedLines),
      excluded: fmtNum(rev.excludedByPolicyCount || 0),
    })));
    if (rev.excludedByPolicyCount > 0) {
      box.appendChild(el('div', 'tj-status warn', t('traj.reviewPolicyExcluded', { n: fmtNum(rev.excludedByPolicyCount) })));
    }
    if (critical) {
      box.appendChild(el('div', 'tj-status bad', t('traj.reviewCritical', { n: fmtNum(rev.criticalCount) })));
      paintFindings(box, rev.criticalWarnings, rev.criticalCount, true);
    } else if (rev.clean) {
      box.appendChild(el('div', 'tj-status', t('traj.reviewClean')));
    } else {
      box.appendChild(el('div', 'tj-status warn', t('traj.reviewWarn', { n: rev.warningCount })));
      paintFindings(box, rev.warnings, rev.warningCount, false);
    }
    if (!critical && Array.isArray(rev.samples) && rev.samples.length) {
      box.appendChild(el('small', 'tj-help', t('traj.reviewSampleTitle')));
      const sampleText = rev.samples.map((s) => JSON.stringify(s, null, 2)).join('\n---\n');
      box.appendChild(el('pre', 'tj-pre', sampleText));
    }
  }

  function bindExportActions(review, download, status, box, readOpts, form) {
    // Results belong to this form and its current filters only.
    let revision = 0;
    let selection = null;
    let watcher = null;
    const reviewUrl = '/api/trajectory/export/review';
    const cancel = choice => {
      if (typeof choice?.ticket === 'string') {
        api('DELETE', reviewUrl, { workerPathTicket: choice.ticket }).catch(() => {});
      }
    };
    const clear = () => {
      revision++;
      cancel(selection);
      selection = null;
      watcher?.disconnect();
      watcher = null;
      window.removeEventListener('pagehide', clear);
      review.disabled = download.disabled = false;
      status.textContent = '';
      paintReviewInto(box, null);
    };
    const watchWorker = () => {
      // Settings can hide the panel without removing it, or rebuild the section.
      watcher = new MutationObserver(() => {
        if (!box.isConnected || menu?.root?.hidden) clear();
      });
      if (menu?.root) watcher.observe(menu.root, { attributes: true, attributeFilter: ['hidden'] });
      watcher.observe(container, { childList: true });
      watcher.observe(wrap, { childList: true });
      window.addEventListener('pagehide', clear);
    };
    const showWorkerChoice = (choice, formKey) => {
      const ready = choice.step === 'save';
      selection = { ...choice, formKey };
      const selected = selection;
      const panel = el('div', 'tj-worker-review' + (ready ? ' ready' : ''));
      panel.dataset.testid = 'traj-worker-selection';
      const counts = { excluded: fmtNum(choice.excludedCount), remaining: fmtNum(choice.remainingCount) };
      const summary = el('b', '', t(ready ? 'traj.workerReviewed' : 'traj.workerOffer', counts));
      summary.setAttribute('role', 'status');
      summary.tabIndex = -1;
      const actions = el('div', 'tj-actions');
      const next = el('button', ready ? 'chip primary' : 'chip', t(ready ? 'traj.workerSave' : 'traj.workerRecheck', counts));
      next.type = 'button';
      next.dataset.testid = ready ? 'traj-worker-save' : 'traj-worker-recheck';
      next.onclick = event => {
        if (event.detail <= 1 && selection === selected) run(!ready, selected);
      };
      if (ready) {
        const reset = el('button', 'chip', t('traj.workerReset'));
        reset.type = 'button';
        reset.dataset.testid = 'traj-worker-reset';
        reset.onclick = clear;
        actions.appendChild(reset);
      }
      actions.appendChild(next);
      panel.append(summary, el('p', 'tj-help', t(ready ? 'traj.workerSaveHelp' : 'traj.workerOfferHelp')), actions);
      box.prepend(panel);
      // Announce the result without putting keyboard focus on Save.
      summary.focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'nearest' });
    };
    const validChoice = (choice, step) => choice?.step === step &&
      typeof choice.ticket === 'string' && /^[A-Za-z0-9_-]{32}$/.test(choice.ticket) &&
      Number.isSafeInteger(choice.excludedCount) && choice.excludedCount > 0 &&
      Number.isSafeInteger(choice.remainingCount) && choice.remainingCount > 0;
    clear();
    form?.addEventListener('input', clear);
    form?.addEventListener('change', clear);
    status.setAttribute('role', 'status');
    const run = async (checking, selected = null) => {
      const opts = readOpts();
      const formKey = JSON.stringify(opts);
      const worker = opts.exportMode === 'training' && opts.format === 'worker_only';
      if (selected && (!worker || selected !== selection || selected.formKey !== formKey)) {
        clear();
        return;
      }
      if (selected) {
        opts.workerPathTicket = selected.ticket;
        selection = null; // Consumed by this request; never retry or fall back to the full set.
      }
      clear();
      const version = revision;
      const current = () => version === revision && box.isConnected &&
        (!worker || (!menu?.root?.hidden && JSON.stringify(readOpts()) === formKey));
      if (!current()) return;
      if (worker) watchWorker();
      review.disabled = download.disabled = true;
      if (selected) {
        status.className = 'tj-status';
        status.textContent = t(checking ? 'traj.workerChecking' : 'traj.workerSaving');
      }
      const failed = selected ? t('traj.workerStale') :
        checking ? t('traj.reviewFailed') : t('traj.exportFailed', { check: review.textContent });
      try {
        const result = checking ? await api('POST', reviewUrl, opts) : await downloadJsonl(opts, selected, current);
        const choice = result?.workerPathReview;
        if (!current()) {
          cancel(choice);
          return;
        }
        status.textContent = '';
        if (checking && selected) {
          if (!validChoice(choice, 'save') || choice.ticket === selected.ticket ||
              choice.excludedCount !== selected.excludedCount || choice.remainingCount !== selected.remainingCount ||
              result.format !== 'worker_only' || result.exportMode !== 'training' ||
              result.ok !== true || result.blocked !== false || result.hasCritical !== false ||
              result.criticalCount !== 0 || result.criticalWarnings?.length !== 0 ||
              result.excludedByPathCount !== choice.excludedCount || result.matchedCount !== choice.remainingCount ||
              result.estimatedLines !== choice.remainingCount) {
            cancel(choice);
            status.className = 'tj-status bad';
            status.textContent = failed;
            return;
          }
          paintReviewInto(box, { ...result, samples: [] });
          showWorkerChoice(choice, formKey);
        } else if (checking && result) {
          paintReviewInto(box, result);
        } else if (result?.lines !== undefined) {
          status.className = 'tj-status';
          status.textContent = selected
            ? t('traj.workerSaved', { lines: fmtNum(result.lines), excluded: fmtNum(selected.excludedCount) })
            : t('traj.exported', { lines: fmtNum(result.lines) });
        } else if (result?.rows) {
          status.className = 'tj-status bad';
          status.textContent = t('traj.exportBlocked', { n: fmtNum(result.total) });
          box.hidden = false;
          box.appendChild(el('div', 'tj-help', t('traj.exportInspect')));
          paintFindings(box, result.rows, result.total, true);
        } else {
          status.className = 'tj-status bad';
          status.textContent = result?.denied ? t('traj.exportDenied') : failed;
        }
        const findings = checking ? result?.criticalWarnings : result?.rows;
        if (worker && !selected && validChoice(choice, 'review') &&
            (!checking || (result.blocked && result.code === 'AUDIT_FAILED' &&
              result.matchedCount === choice.excludedCount + choice.remainingCount)) &&
            findings?.length && findings.every(w => w?.kind === 'raw_user_path')) {
          showWorkerChoice(choice, formKey);
        }
      } catch (err) {
        if (!current()) return;
        paintReviewInto(box, null);
        status.className = 'tj-status bad';
        status.textContent = selected && err?.status === 403 ? t('traj.exportDenied') : failed;
      } finally {
        if (version === revision) {
          review.disabled = false;
          download.disabled = !!selection;
        }
      }
    };
    review.onclick = () => run(true);
    download.onclick = () => { if (!selection) run(false); };
  }

  function makeOutcomeFilter(testidPrefix) {
    const box = el('div', 'tj-field tj-field-wide tj-outcome-field');
    box.dataset.testid = `${testidPrefix}-group`;
    const head = el('div', 'tj-outcome-head');
    head.appendChild(el('label', '', t('traj.filter.outcome')));
    const meta = el('div', 'tj-outcome-meta');
    const summary = el('span', 'tj-help', t('traj.filter.outcomeAll'));
    summary.dataset.testid = `${testidPrefix}-status`;
    const clearBtn = el('button', 'chip mini', t('traj.filter.outcomeClear'));
    clearBtn.type = 'button';
    clearBtn.dataset.testid = `${testidPrefix}-clear`;
    clearBtn.hidden = true;
    meta.append(summary, clearBtn);
    head.appendChild(meta);

    const group = el('div', 'tj-outcome-checks');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', t('traj.filter.outcome'));
    const checks = [];
    const sync = () => {
      const n = checks.filter((c) => c.checked).length;
      summary.textContent = n ? t('traj.filter.outcomeSelected', { n: fmtNum(n) }) : t('traj.filter.outcomeAll');
      clearBtn.hidden = n === 0;
    };
    for (const k of OUTCOME_KEYS) {
      const lab = el('label', 'tj-chk tj-outcome-chk');
      const inp = document.createElement('input');
      inp.type = 'checkbox';
      inp.value = k;
      inp.dataset.testid = `${testidPrefix}-${k}`;
      inp.addEventListener('change', sync);
      checks.push(inp);
      lab.append(inp, el('span', '', t(`traj.outcome.${k}`)));
      group.appendChild(lab);
    }
    clearBtn.addEventListener('click', () => {
      let changed = false;
      for (const c of checks) {
        if (c.checked) {
          c.checked = false;
          changed = true;
        }
      }
      sync();
      if (changed) group.dispatchEvent(new Event('change', { bubbles: true }));
    });
    box.append(head, group, el('small', 'tj-help', t('traj.filter.outcomeHelp')));
    return {
      el: box,
      getValue: () => checks.filter((c) => c.checked).map((c) => c.value).join(','),
    };
  }

  function render() {
    if (!wrap.isConnected || !state.settingsView) return;
    const { config, workspaces, policies } = state.settingsView;
    const stats = state.stats || {};
    const listData = state.list || { items: [], total: 0 };

    wrap.innerHTML = '';

    // 1. Honest OSS Agent Trace Recorder privacy & governance banner
    const banner = el('div', 'tj-banner');
    banner.append(el('b', '', t('traj.privacyTitle')), el('p', '', t('traj.privacyBody')));
    wrap.appendChild(banner);

    // 2. Main controls card: ON/OFF + Path Mask Mode
    const mainCard = el('div', 'tj-card');
    const enableRow = el('div', 'tj-row');
    const enableLab = el('div', 'tj-row-label');
    enableLab.append(el('b', '', t('traj.enable')), el('small', '', t('traj.enableHelp')));
    const sw = el('button', 'switch');
    sw.type = 'button';
    sw.dataset.testid = 'traj-enable-switch';
    sw.setAttribute('aria-pressed', config.enabled ? 'true' : 'false');
    sw.innerHTML = `<i></i><span>${config.enabled ? 'ON' : 'OFF'}</span>`;
    sw.addEventListener('click', () => savePatch({ enabled: !config.enabled }));
    const swWrap = el('div', 'tj-actions');
    swWrap.append(el('span', `tj-status ${config.enabled ? '' : 'warn'}`, config.enabled ? t('traj.enableOn') : t('traj.enableOff')), sw);
    enableRow.append(enableLab, swWrap);
    mainCard.appendChild(enableRow);

    const modeRow = el('div', 'tj-row');
    const modeLab = el('div', 'tj-row-label');
    modeLab.append(el('b', '', t('traj.maskMode')), el('small', '', t('traj.maskModeHelp')));
    const modeSel = el('select', 'opt-select');
    modeSel.dataset.testid = 'traj-mask-mode';
    for (const m of ['randomized', 'normalized', 'relative']) {
      const o = el('option', '', t(`traj.mode.${m}`));
      o.value = m;
      if (config.pathMaskMode === m) o.selected = true;
      modeSel.appendChild(o);
    }
    modeSel.addEventListener('change', () => savePatch({ pathMaskMode: modeSel.value }));
    modeRow.append(modeLab, modeSel);
    mainCard.appendChild(modeRow);
    wrap.appendChild(mainCard);

    // 3. Per-project settings card
    const projCard = el('div', 'tj-card');
    const pHead = el('div', 'tj-card-head');
    pHead.appendChild(el('h4', '', t('traj.projectsTitle')));
    projCard.append(pHead, el('p', 'tj-help', t('traj.projectsHelp')));
    if (!workspaces || !workspaces.length) {
      projCard.appendChild(el('p', 'tj-help', t('traj.projectsEmpty')));
    } else {
      const pList = el('div', 'tj-proj-list');
      for (const w of workspaces) {
        const item = el('div', 'tj-proj-item');
        const info = el('div', 'tj-proj-info');
        info.append(el('span', 'tj-proj-name', w.name), el('span', 'tj-proj-path', w.path));
        const btn = el('button', 'chip mini', w.excluded ? t('traj.projExclude') : t('traj.projInclude'));
        btn.type = 'button';
        btn.setAttribute('aria-pressed', w.excluded ? 'false' : 'true');
        btn.addEventListener('click', () => {
          const nextModes = { ...(config.projectModes || {}), [w.path]: w.excluded ? 'include' : 'exclude' };
          savePatch({ projectModes: nextModes });
        });
        item.append(info, btn);
        pList.appendChild(item);
      }
      projCard.appendChild(pList);
    }
    wrap.appendChild(projCard);

    // 4. Collection target toggles card
    const targCard = el('div', 'tj-card');
    const targHead = el('div', 'tj-card-head');
    targHead.appendChild(el('h4', '', t('traj.targetsTitle')));
    targCard.append(targHead, el('p', 'tj-help', t('traj.targetsHelp')));
    const tGrid = el('div', 'tj-targets');
    for (const key of TARGET_KEYS) {
      const lab = el('label', 'tj-chk');
      const inp = document.createElement('input');
      inp.type = 'checkbox';
      inp.checked = config.targets ? config.targets[key] !== false : true;
      inp.addEventListener('change', () => savePatch({ targets: { [key]: inp.checked } }));
      lab.append(inp, el('span', '', t(`traj.target.${key}`)));
      tGrid.appendChild(lab);
    }
    targCard.appendChild(tGrid);
    wrap.appendChild(targCard);

    // 5. Storage & retention settings card
    const storCard = el('div', 'tj-card');
    const storHead = el('div', 'tj-card-head');
    storHead.appendChild(el('h4', '', t('traj.storageTitle')));
    storCard.appendChild(storHead);
    const sGrid = el('div', 'tj-form-grid');

    const dirField = el('div', 'tj-field tj-field-wide');
    const dirInp = document.createElement('input');
    dirInp.type = 'text';
    dirInp.value = config.storageDir || '';
    dirInp.placeholder = t('traj.storageDirDefault', { path: config.defaultStorageDir || '' });
    dirField.append(el('label', '', t('traj.storageDir')), dirInp);

    const sizeField = el('div', 'tj-field');
    const sizeInp = document.createElement('input');
    sizeInp.type = 'number';
    sizeInp.min = '10';
    sizeInp.max = '50000';
    sizeInp.value = String(config.maxSizeMb ?? 500);
    sizeField.append(el('label', '', t('traj.maxSizeMb')), sizeInp);

    const daysField = el('div', 'tj-field');
    const daysInp = document.createElement('input');
    daysInp.type = 'number';
    daysInp.min = '0';
    daysInp.max = '3650';
    daysInp.value = String(config.retentionDays ?? 90);
    daysField.append(el('label', '', t('traj.retentionDays')), daysInp);

    sGrid.append(dirField, sizeField, daysField);
    const sAct = el('div', 'tj-actions');
    const saveStor = el('button', 'chip', t('traj.saveStorage'));
    saveStor.type = 'button';
    const storMsg = el('span', 'tj-status', '');
    saveStor.addEventListener('click', () => {
      savePatch({
        storageDir: dirInp.value.trim(),
        maxSizeMb: Number(sizeInp.value),
        retentionDays: Number(daysInp.value),
      }, storMsg);
    });
    sAct.append(saveStor, storMsg);
    storCard.append(sGrid, sAct);
    wrap.appendChild(storCard);

    // 6. Live statistics card (distinguishing recorded / model-generated / training-eligible tokens)
    const statsCard = el('div', 'tj-card');
    const stHead = el('div', 'tj-card-head');
    stHead.appendChild(el('h4', '', t('traj.statsTitle')));
    const refBtn = el('button', 'chip mini', t('traj.refresh'));
    refBtn.type = 'button';
    refBtn.addEventListener('click', () => loadAll());
    stHead.appendChild(refBtn);
    statsCard.appendChild(stHead);

    const blockedTrainCount = (Number(stats.trainingRestrictedCount) || 0) + (Number(stats.trainingUnverifiedCount) || 0);
    const statCards = [
      {
        k: t('traj.stat.trajectories'),
        v: fmtNum(stats.trajectoryCount),
        sub: t('traj.stat.completeSub', {
          complete: fmtNum(stats.completeCount),
          incomplete: fmtNum(stats.incompleteCount),
          skipped: fmtNum(stats.policySkippedCount || 0),
        }),
      },
      { k: t('traj.stat.recordedTokens'), v: fmtNum(stats.recordedTokens ?? stats.totalTokens ?? 0), testid: 'traj-stat-recorded-tokens' },
      { k: t('traj.stat.modelTokens'), v: fmtNum(stats.modelGeneratedTokens ?? 0), testid: 'traj-stat-model-tokens' },
      {
        k: t('traj.stat.trainingTokens'),
        v: fmtNum(stats.trainingEligibleTokens ?? 0),
        sub: t('traj.stat.trainingSub', { eligible: fmtNum(stats.trainingEligibleCount || 0), blocked: fmtNum(blockedTrainCount) }),
        testid: 'traj-stat-training-tokens',
      },
      { k: t('traj.stat.turns'), v: fmtNum(stats.assistantTurnCount) },
      { k: t('traj.stat.toolCalls'), v: fmtNum(stats.toolCallCount) },
      { k: t('traj.stat.successRate'), v: `${stats.successRate ?? 0}% / ${stats.verifiedRate ?? 0}%` },
      { k: t('traj.stat.thinkingRate'), v: `${stats.thinkingCaptureRate ?? 0}%` },
      { k: t('traj.stat.dropped'), v: fmtNum(stats.maskedDroppedCount) },
      { k: t('traj.stat.storage'), v: fmtBytes(stats.storageBytes || 0) },
    ];
    const stGrid = el('div', 'tj-stats-grid');
    for (const c of statCards) {
      const box = el('div', 'tj-stat');
      if (c.testid) box.dataset.testid = c.testid;
      box.append(el('span', 'tj-stat-k', c.k), el('span', 'tj-stat-v', c.v));
      if (c.sub) box.appendChild(el('span', 'tj-stat-sub', c.sub));
      stGrid.appendChild(box);
    }
    statsCard.appendChild(stGrid);

    statsCard.appendChild(el('h4', '', t('traj.byAgentTitle')));
    const agentEntries = Object.entries(stats.byAgent || {});
    if (!agentEntries.length) {
      statsCard.appendChild(el('p', 'tj-help', t('traj.byAgentEmpty')));
    } else {
      const agBox = el('div', 'tj-agents');
      for (const [ag, info] of agentEntries) {
        const row = el('div', 'tj-agent-row');
        row.append(
          el('span', 'tj-agent-name', ag),
          el('span', '', t('traj.byAgentRow', {
            count: fmtNum(info.count),
            recorded: fmtNum(info.recordedTokens ?? 0),
            generated: fmtNum(info.modelGeneratedTokens ?? 0),
            eligible: fmtNum(info.trainingEligibleTokens ?? 0),
          })),
        );
        agBox.appendChild(row);
      }
      statsCard.appendChild(agBox);
    }
    wrap.appendChild(statsCard);

    // 7. Read-Only Provider Policies & Rationale card (no UI bypass toggle)
    if (policies && Array.isArray(policies.providers)) {
      const polCard = el('div', 'tj-card');
      polCard.dataset.testid = 'traj-policy-card';
      const polHead = el('div', 'tj-card-head');
      polHead.appendChild(el('h4', '', t('traj.policyTitle')));
      polCard.append(polHead, el('p', 'tj-help', t('traj.policyHelp')));

      const polMeta = el('div', 'tj-policy-meta');
      polMeta.appendChild(el('span', '', t('traj.policyVersion', { version: policies.policy_version || '' })));
      if (policies.overrides_error) {
        polMeta.appendChild(el('span', 'tj-status bad', t('traj.policyOverrideError', { error: policies.overrides_error })));
      } else if (policies.overrides_loaded) {
        polMeta.appendChild(el('span', 'tj-status', t('traj.policyOverrideLoaded', { count: policies.overrides_count, path: policies.overrides_file })));
      } else {
        polMeta.appendChild(el('span', '', t('traj.policyOverrideNone', { path: policies.overrides_file || 'DATA_DIR/trace-policy-overrides.json' })));
      }
      polCard.appendChild(polMeta);

      const pList = el('div', 'tj-policy-list');
      for (const pr of policies.providers) {
        const row = el('div', 'tj-policy-row');
        const top = el('div', 'tj-policy-top');
        top.appendChild(el('span', 'tj-policy-name', pr.label || pr.id));
        const badges = el('div', 'tj-badges');
        const colB = stateBadge(pr.collection_allowed, pr.collection_allowed ? 'allowed' : 'restricted');
        const thB = stateBadge(pr.thinking_collection_allowed, pr.thinking_collection_allowed ? 'allowed' : 'restricted');
        const trB = stateBadge(pr.training_allowed, pr.training_status);
        const reB = stateBadge(pr.redistribution_allowed, pr.redistribution_status);
        badges.append(
          el('span', `tj-badge ${colB.cls}`, `${t('traj.policyCol.collection')}: ${colB.text}`),
          el('span', `tj-badge ${thB.cls}`, `${t('traj.policyCol.thinking')}: ${thB.text}`),
          el('span', `tj-badge ${trB.cls}`, `${t('traj.policyCol.training')}: ${trB.text}`),
          el('span', `tj-badge ${reB.cls}`, `${t('traj.policyCol.redistribution')}: ${reB.text}`),
        );
        top.appendChild(badges);
        row.append(top, el('div', 'tj-policy-basis', pr.policy_basis || ''));
        pList.appendChild(row);
      }
      polCard.appendChild(pList);
      wrap.appendChild(polCard);
    }

    // 8. Collected trace list + viewer + delete
    const listCard = el('div', 'tj-card');
    const lHead = el('div', 'tj-card-head');
    lHead.appendChild(el('h4', '', `${t('traj.listTitle')} (${fmtNum(listData.total)})`));
    if (listData.total > 0) {
      const delAll = el('button', 'chip mini danger', t('traj.deleteAll'));
      delAll.type = 'button';
      delAll.addEventListener('click', async () => {
        if (!window.confirm(t('traj.deleteAllConfirm'))) return;
        try {
          const r = await api('DELETE', '/api/trajectory/items');
          await loadAll();
          flash(t('traj.deletedAll', { n: r.deletedCount || 0 }));
        } catch (err) {
          flash(err.message, true);
        }
      });
      lHead.appendChild(delAll);
    }
    listCard.appendChild(lHead);

    if (!listData.items || !listData.items.length) {
      listCard.appendChild(el('p', 'tj-help', t('traj.listEmpty')));
    } else {
      const ul = el('div', 'tj-list');
      for (const it of listData.items) {
        const card = el('div', 'tj-item');
        const top = el('div', 'tj-item-top');
        top.appendChild(el('span', 'tj-item-id', it.trajectory_id));
        const badges = el('div', 'tj-badges');
        badges.appendChild(el('span', 'tj-badge', it.agent_role));
        badges.appendChild(el('span', `tj-badge ${outcomeClass(it.outcome)}`, t(`traj.outcome.${it.outcome}`)));
        badges.appendChild(el('span', `tj-badge ${it.completion_state === 'incomplete' ? 'bad' : ''}`, t(`traj.badge.${it.completion_state}`)));
        const pb = policyBadgeInfo(it);
        badges.appendChild(el('span', `tj-badge ${pb.cls}`, pb.text));
        if (it.verified) badges.appendChild(el('span', 'tj-badge ok', t('traj.badge.verified')));
        if (it.has_thinking) badges.appendChild(el('span', 'tj-badge warn', t('traj.badge.thinking')));
        top.appendChild(badges);

        const meta = el('div', 'tj-item-meta');
        meta.append(
          el('span', '', `${it.source_agent} · ${it.source_model}`),
          el('span', '', `${it.assistant_turns} turns · ${it.tool_calls} tools · rec ${fmtNum(it.recorded_tokens ?? it.total_tokens)} tok · gen ${fmtNum(it.model_generated_tokens ?? 0)} tok`),
          el('span', '', it.created_at ? new Date(it.created_at).toLocaleString(lang) : ''),
        );

        const act = el('div', 'tj-item-act');
        const viewBtn = el('button', 'chip mini', t('traj.view'));
        viewBtn.type = 'button';
        viewBtn.addEventListener('click', () => showDetails(it.trajectory_id));
        const delBtn = el('button', 'chip mini danger', t('traj.delete'));
        delBtn.type = 'button';
        delBtn.addEventListener('click', async () => {
          if (!window.confirm(t('traj.deleteConfirm'))) return;
          try {
            await api('DELETE', `/api/trajectory/items/${encodeURIComponent(it.trajectory_id)}`);
            await loadAll();
            flash(t('traj.deletedOne'));
          } catch (err) {
            flash(err.message, true);
          }
        });
        act.append(viewBtn, delBtn);
        card.append(top, meta, act);
        ul.appendChild(card);
      }
      listCard.appendChild(ul);
    }

    wrap.appendChild(listCard);

    // 9. Separated Export Card A: Debug / Audit Trace Export (always available, strips training fields)
    const debugCard = el('div', 'tj-card');
    debugCard.dataset.testid = 'traj-debug-export-card';
    const dHead = el('div', 'tj-card-head');
    dHead.appendChild(el('h4', '', t('traj.debugExportTitle')));
    debugCard.append(dHead, el('p', 'tj-help', t('traj.debugExportHelp')));

    const dbgControls = el('div', 'tj-train-controls');
    const dbgOutcome = makeOutcomeFilter('traj-debug-outcome');
    dbgControls.appendChild(dbgOutcome.el);

    const dbgAct = el('div', 'tj-actions');
    const dbgReviewBtn = el('button', 'chip', t('traj.debugReviewBtn'));
    dbgReviewBtn.type = 'button';
    dbgReviewBtn.dataset.testid = 'traj-debug-review-btn';
    const dbgExportBtn = el('button', 'chip primary', t('traj.debugExportBtn'));
    dbgExportBtn.type = 'button';
    dbgExportBtn.dataset.testid = 'traj-debug-export-btn';
    const dbgStatus = el('span', 'tj-status', '');
    dbgAct.append(dbgReviewBtn, dbgExportBtn, dbgStatus);
    dbgControls.appendChild(dbgAct);

    const dbgReviewBox = el('div', 'tj-review');
    dbgReviewBox.dataset.testid = 'traj-debug-review-box';
    bindExportActions(dbgReviewBtn, dbgExportBtn, dbgStatus, dbgReviewBox,
      () => ({ exportMode: 'debug', format: 'debug_trace', outcome: dbgOutcome.getValue() }),
      dbgControls);

    dbgControls.appendChild(dbgReviewBox);
    debugCard.appendChild(dbgControls);
    wrap.appendChild(debugCard);

    // 10. Separated Export Card B: Training Dataset Export (independent setting, default OFF!)
    const trainCard = el('div', 'tj-card');
    trainCard.dataset.testid = 'traj-training-export-card';
    const trHead = el('div', 'tj-card-head');
    trHead.appendChild(el('h4', '', t('traj.trainingExportTitle')));
    trainCard.appendChild(trHead);

    const trRow = el('div', 'tj-row');
    const trLab = el('div', 'tj-row-label');
    trLab.append(el('b', '', t('traj.trainingExportToggle')), el('small', '', t('traj.trainingExportHelp')));
    const trSw = el('button', 'switch');
    trSw.type = 'button';
    trSw.dataset.testid = 'traj-training-export-switch';
    trSw.setAttribute('aria-pressed', config.trainingExportEnabled ? 'true' : 'false');
    trSw.innerHTML = `<i></i><span>${config.trainingExportEnabled ? 'ON' : 'OFF'}</span>`;
    trSw.addEventListener('click', () => savePatch({ trainingExportEnabled: !config.trainingExportEnabled }));
    trRow.append(trLab, trSw);
    trainCard.appendChild(trRow);

    if (!config.trainingExportEnabled) {
      trainCard.appendChild(el('div', 'tj-off-box', t('traj.trainingExportOffNotice')));
    } else {
      const trControls = el('div', 'tj-train-controls');
      const fGrid = el('div', 'tj-form-grid');
      const makeField = (labelText, control, wide = false) => {
        const box = el('div', wide ? 'tj-field tj-field-wide' : 'tj-field');
        box.append(el('label', '', labelText), control);
        fGrid.appendChild(box);
        return control;
      };

      const fmtSel = document.createElement('select');
      fmtSel.dataset.testid = 'traj-export-format';
      for (const k of TRAINING_FORMAT_KEYS) {
        const o = el('option', '', t(`traj.fmt.${k}`));
        o.value = k;
        fmtSel.appendChild(o);
      }
      makeField(t('traj.exportFormat'), fmtSel, true);

      const agentInp = document.createElement('input');
      agentInp.type = 'text';
      agentInp.placeholder = 'ollama, local...';
      makeField(t('traj.filter.agent'), agentInp);

      const modelInp = document.createElement('input');
      modelInp.type = 'text';
      modelInp.placeholder = 'qwen, llama...';
      makeField(t('traj.filter.model'), modelInp);

      const trainOutcome = makeOutcomeFilter('traj-train-outcome');
      fGrid.appendChild(trainOutcome.el);

      const thinkSel = document.createElement('select');
      for (const [val, lbl] of [['any', 'traj.filter.any'], ['yes', 'traj.filter.thinkingYes'], ['no', 'traj.filter.thinkingNo'], ['complete', 'traj.filter.thinkingComplete']]) {
        const o = el('option', '', t(lbl));
        o.value = val;
        thinkSel.appendChild(o);
      }
      makeField(t('traj.filter.thinking'), thinkSel);

      const toolInp = document.createElement('input');
      toolInp.type = 'text';
      toolInp.placeholder = 'run_command, edit_file...';
      makeField(t('traj.filter.tool'), toolInp);

      const langInp = document.createElement('input');
      langInp.type = 'text';
      langInp.placeholder = 'javascript, python...';
      makeField(t('traj.filter.language'), langInp);

      const minTokInp = document.createElement('input');
      minTokInp.type = 'number';
      minTokInp.min = '0';
      makeField(t('traj.filter.minTokens'), minTokInp);

      const maxTokInp = document.createElement('input');
      maxTokInp.type = 'number';
      maxTokInp.min = '0';
      makeField(t('traj.filter.maxTokens'), maxTokInp);

      const fromInp = document.createElement('input');
      fromInp.type = 'date';
      makeField(t('traj.filter.fromDate'), fromInp);

      const toInp = document.createElement('input');
      toInp.type = 'date';
      makeField(t('traj.filter.toDate'), toInp);

      const licSel = document.createElement('select');
      for (const k of LICENSE_KEYS) {
        const o = el('option', '', t(`traj.lic.${k}`));
        o.value = k;
        licSel.appendChild(o);
      }
      makeField(t('traj.filter.license'), licSel);

      trControls.appendChild(fGrid);

      const verLab = el('label', 'tj-chk');
      const verChk = document.createElement('input');
      verChk.type = 'checkbox';
      verLab.append(verChk, el('span', '', t('traj.filter.verifiedOnly')));
      trControls.appendChild(verLab);

      const readTrainingOpts = () => ({
        exportMode: 'training',
        format: fmtSel.value,
        agent: agentInp.value.trim(),
        model: modelInp.value.trim(),
        outcome: trainOutcome.getValue(),
        verifiedOnly: verChk.checked,
        hasThinking: thinkSel.value,
        tool: toolInp.value.trim(),
        language: langInp.value.trim(),
        minTokens: minTokInp.value ? Number(minTokInp.value) : null,
        maxTokens: maxTokInp.value ? Number(maxTokInp.value) : null,
        fromDate: fromInp.value || '',
        toDate: toInp.value || '',
        licenseFilter: licSel.value,
      });

      const expAct = el('div', 'tj-actions');
      const reviewBtn = el('button', 'chip', t('traj.reviewBtn'));
      reviewBtn.type = 'button';
      reviewBtn.dataset.testid = 'traj-review-btn';
      const exportBtn = el('button', 'chip primary', t('traj.exportBtn'));
      exportBtn.type = 'button';
      exportBtn.dataset.testid = 'traj-export-btn';
      const expStatus = el('span', 'tj-status', '');
      expAct.append(reviewBtn, exportBtn, expStatus);
      trControls.appendChild(expAct);

      const reviewBox = el('div', 'tj-review');
      reviewBox.dataset.testid = 'traj-training-review-box';
      bindExportActions(reviewBtn, exportBtn, expStatus, reviewBox, readTrainingOpts, trControls);

      trControls.appendChild(reviewBox);
      trainCard.appendChild(trControls);
    }

    wrap.appendChild(trainCard);
  }

  loadAll();
}
