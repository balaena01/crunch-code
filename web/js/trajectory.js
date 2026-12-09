// OPTIONS → TRAJECTORY (Masked Trajectory Logging settings, live stats, viewer, delete, pre-export review & JSONL export).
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
const FORMAT_KEYS = ['full', 'openai_messages', 'assistant_turns', 'gm_only', 'worker_only'];
const LICENSE_KEYS = ['all', 'open_weights', 'permissive_code', 'exclude_restricted'];

function fmtNum(n) {
  return Number(n || 0).toLocaleString(lang === 'ja' ? 'ja-JP' : 'en-US');
}

function outcomeClass(st) {
  if (st === 'success') return 'ok';
  if (st === 'failed' || st === 'interrupted') return 'bad';
  if (st === 'partial_success') return 'warn';
  return '';
}

export function trajectorySection(menu, container) {
  const wrap = el('div', 'tj-wrap');
  container.appendChild(wrap);

  let state = { settingsView: null, stats: null, list: null, openItem: null, review: null };

  const flash = (msg, bad = false) => {
    if (menu && typeof menu.flash === 'function') menu.flash(msg);
    else if (bad) console.error(msg);
  };

  async function loadAll() {
    try {
      const [settingsView, stats, list] = await Promise.all([
        api('GET', '/api/trajectory/settings'),
        api('GET', '/api/trajectory/stats'),
        api('GET', '/api/trajectory/list?limit=30'),
      ]);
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

  function render() {
    if (!wrap.isConnected || !state.settingsView) return;
    const { config, workspaces } = state.settingsView;
    const stats = state.stats || {};
    const listData = state.list || { items: [], total: 0 };

    wrap.innerHTML = '';

    // 1. Privacy notice banner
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
    projCard.append(el('div', 'tj-card-head'), el('p', 'tj-help', t('traj.projectsHelp')));
    projCard.firstChild.appendChild(el('h4', '', t('traj.projectsTitle')));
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

    // 6. Live statistics card
    const statsCard = el('div', 'tj-card');
    const stHead = el('div', 'tj-card-head');
    stHead.appendChild(el('h4', '', t('traj.statsTitle')));
    const refBtn = el('button', 'chip mini', t('traj.refresh'));
    refBtn.type = 'button';
    refBtn.addEventListener('click', () => loadAll());
    stHead.appendChild(refBtn);
    statsCard.appendChild(stHead);

    const statCards = [
      { k: t('traj.stat.trajectories'), v: fmtNum(stats.trajectoryCount), sub: t('traj.stat.completeSub', { complete: fmtNum(stats.completeCount), incomplete: fmtNum(stats.incompleteCount) }) },
      { k: t('traj.stat.turns'), v: fmtNum(stats.assistantTurnCount) },
      { k: t('traj.stat.tokens'), v: fmtNum(stats.estimatedTrainableTokens) },
      { k: t('traj.stat.successRate'), v: `${stats.successRate ?? 0}% / ${stats.verifiedRate ?? 0}%` },
      { k: t('traj.stat.thinkingRate'), v: `${stats.thinkingCaptureRate ?? 0}%` },
      { k: t('traj.stat.toolCalls'), v: fmtNum(stats.toolCallCount) },
      { k: t('traj.stat.dropped'), v: fmtNum(stats.maskedDroppedCount) },
      { k: t('traj.stat.storage'), v: fmtBytes(stats.storageBytes || 0) },
    ];
    const stGrid = el('div', 'tj-stats-grid');
    for (const c of statCards) {
      const box = el('div', 'tj-stat');
      box.append(el('span', 'tj-stat-k', c.k), el('span', 'tj-stat-v', c.v));
      if (c.sub) box.appendChild(el('span', 'tj-stat-sub', c.sub));
      stGrid.appendChild(box);
    }
    statsCard.appendChild(stGrid);

    const byAgentHead = el('h4', '', t('traj.byAgentTitle'));
    statsCard.appendChild(byAgentHead);
    const agentEntries = Object.entries(stats.byAgent || {});
    if (!agentEntries.length) {
      statsCard.appendChild(el('p', 'tj-help', t('traj.byAgentEmpty')));
    } else {
      const agBox = el('div', 'tj-agents');
      for (const [ag, info] of agentEntries) {
        const row = el('div', 'tj-agent-row');
        row.append(
          el('span', 'tj-agent-name', ag),
          el('span', '', t('traj.byAgentRow', { count: fmtNum(info.count), turns: fmtNum(info.assistantTurns), tokens: fmtNum(info.trainableTokens) })),
        );
        agBox.appendChild(row);
      }
      statsCard.appendChild(agBox);
    }
    wrap.appendChild(statsCard);

    // 7. Collected trajectory list + viewer + delete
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
          state.openItem = null;
          state.review = null;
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
        if (it.verified) badges.appendChild(el('span', 'tj-badge ok', t('traj.badge.verified')));
        if (it.has_thinking) badges.appendChild(el('span', 'tj-badge warn', t('traj.badge.thinking')));
        top.appendChild(badges);

        const meta = el('div', 'tj-item-meta');
        meta.append(
          el('span', '', `${it.source_agent} · ${it.source_model}`),
          el('span', '', `${it.assistant_turns} turns · ${it.tool_calls} tools · ~${fmtNum(it.trainable_tokens)} tok`),
          el('span', '', it.created_at ? new Date(it.created_at).toLocaleString(lang) : ''),
        );

        const act = el('div', 'tj-item-act');
        const viewBtn = el('button', 'chip mini', t('traj.view'));
        viewBtn.type = 'button';
        viewBtn.addEventListener('click', async () => {
          try {
            state.openItem = await api('GET', `/api/trajectory/items/${encodeURIComponent(it.trajectory_id)}`);
            render();
          } catch (err) {
            flash(err.message, true);
          }
        });
        const delBtn = el('button', 'chip mini danger', t('traj.delete'));
        delBtn.type = 'button';
        delBtn.addEventListener('click', async () => {
          if (!window.confirm(t('traj.deleteConfirm'))) return;
          try {
            await api('DELETE', `/api/trajectory/items/${encodeURIComponent(it.trajectory_id)}`);
            if (state.openItem && state.openItem.trajectory && state.openItem.trajectory.trajectory_id === it.trajectory_id) {
              state.openItem = null;
            }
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

    if (state.openItem && state.openItem.trajectory) {
      const vBox = el('div', 'tj-viewer');
      const vHead = el('div', 'tj-card-head');
      vHead.appendChild(el('h4', '', `${t('traj.viewerTitle')}: ${state.openItem.trajectory.trajectory_id}`));
      const closeV = el('button', 'chip mini', t('traj.closeView'));
      closeV.type = 'button';
      closeV.addEventListener('click', () => {
        state.openItem = null;
        render();
      });
      vHead.appendChild(closeV);
      const audit = state.openItem.audit || { clean: true, warnings: [] };
      const auditLine = el(
        'div',
        `tj-status ${audit.clean ? '' : 'warn'}`,
        audit.clean ? t('traj.viewerAuditClean') : t('traj.viewerAuditWarn', { n: audit.warnings.length }),
      );
      const pre = el('pre', 'tj-pre', JSON.stringify(state.openItem.trajectory, null, 2));
      vBox.append(vHead, auditLine, pre);
      listCard.appendChild(vBox);
    }
    wrap.appendChild(listCard);

    // 8. Export & Pre-Export Review card
    const expCard = el('div', 'tj-card');
    const expHead = el('div', 'tj-card-head');
    expHead.appendChild(el('h4', '', t('traj.exportTitle')));
    expCard.append(expHead, el('p', 'tj-help', t('traj.exportHelp')));

    const fGrid = el('div', 'tj-form-grid');
    const makeField = (labelText, control, wide = false) => {
      const box = el('div', wide ? 'tj-field tj-field-wide' : 'tj-field');
      box.append(el('label', '', labelText), control);
      fGrid.appendChild(box);
      return control;
    };

    const fmtSel = document.createElement('select');
    fmtSel.dataset.testid = 'traj-export-format';
    for (const k of FORMAT_KEYS) {
      const o = el('option', '', t(`traj.fmt.${k}`));
      o.value = k;
      fmtSel.appendChild(o);
    }
    makeField(t('traj.exportFormat'), fmtSel, true);

    const agentInp = document.createElement('input');
    agentInp.type = 'text';
    agentInp.placeholder = 'claude-code, codex...';
    makeField(t('traj.filter.agent'), agentInp);

    const modelInp = document.createElement('input');
    modelInp.type = 'text';
    modelInp.placeholder = 'claude, gpt, mock...';
    makeField(t('traj.filter.model'), modelInp);

    const outcomeSel = document.createElement('select');
    outcomeSel.appendChild(el('option', '', t('traj.filter.any'))).value = '';
    for (const k of OUTCOME_KEYS) {
      const o = el('option', '', t(`traj.outcome.${k}`));
      o.value = k;
      outcomeSel.appendChild(o);
    }
    makeField(t('traj.filter.outcome'), outcomeSel);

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

    expCard.appendChild(fGrid);

    const verLab = el('label', 'tj-chk');
    const verChk = document.createElement('input');
    verChk.type = 'checkbox';
    verLab.append(verChk, el('span', '', t('traj.filter.verifiedOnly')));
    expCard.appendChild(verLab);

    const readExportOpts = () => ({
      format: fmtSel.value,
      agent: agentInp.value.trim(),
      model: modelInp.value.trim(),
      outcome: outcomeSel.value,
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
    expCard.appendChild(expAct);

    const reviewBox = el('div', 'tj-review');
    reviewBox.hidden = !state.review;

    const paintReview = (rev) => {
      reviewBox.innerHTML = '';
      if (!rev) {
        reviewBox.hidden = true;
        return;
      }
      reviewBox.hidden = false;
      if (rev.matchedCount === 0) {
        reviewBox.appendChild(el('p', 'tj-help', t('traj.reviewEmpty')));
        return;
      }
      reviewBox.appendChild(el('b', '', t('traj.reviewSummary', {
        matched: fmtNum(rev.matchedCount),
        total: fmtNum(rev.totalScanned),
        lines: fmtNum(rev.estimatedLines),
        tokens: fmtNum(rev.estimatedTrainableTokens),
      })));
      reviewBox.appendChild(el(
        'div',
        `tj-status ${rev.clean ? '' : 'warn'}`,
        rev.clean ? t('traj.reviewClean') : t('traj.reviewWarn', { n: rev.warningCount }),
      ));
      if (Array.isArray(rev.warnings) && rev.warnings.length) {
        const ul = el('ul', 'tj-warn-list');
        for (const w of rev.warnings.slice(0, 10)) {
          ul.appendChild(el('li', '', `${w.trajectory_id}: ${w.detail}`));
        }
        reviewBox.appendChild(ul);
      }
      if (Array.isArray(rev.samples) && rev.samples.length) {
        reviewBox.appendChild(el('small', 'tj-help', t('traj.reviewSampleTitle')));
        const sampleText = rev.samples.map((s) => JSON.stringify(s, null, 2)).join('\n---\n');
        reviewBox.appendChild(el('pre', 'tj-pre', sampleText));
      }
    };
    if (state.review) paintReview(state.review);

    reviewBtn.addEventListener('click', async () => {
      reviewBtn.disabled = true;
      try {
        state.review = await api('POST', '/api/trajectory/export/review', readExportOpts());
        paintReview(state.review);
      } catch (err) {
        flash(err.message, true);
      }
      reviewBtn.disabled = false;
    });

    exportBtn.addEventListener('click', async () => {
      exportBtn.disabled = true;
      try {
        const opts = readExportOpts();
        const doExport = async (fresh = false) =>
          fetch('/api/trajectory/export', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Crunch-Lang': lang, 'X-Crunch-Pass': (await getPass(fresh)) || '' },
            credentials: 'same-origin',
            body: JSON.stringify(opts),
          });
        let res = await doExport(false);
        if (res.status === 403) res = await doExport(true);
        if (!res.ok) {
          let errMsg = `HTTP ${res.status}`;
          try {
            const j = await res.json();
            if (j && j.error) errMsg = j.error;
          } catch {
            /* ignore */
          }
          throw new Error(errMsg);
        }
        const text = await res.text();
        const lines = Number(res.headers.get('X-Trajectory-Lines')) || 0;
        const cd = res.headers.get('Content-Disposition') || '';
        const fnMatch = cd.match(/filename="([^"]+)"/);
        const filename = fnMatch ? fnMatch[1] : `crunch-trajectories-${opts.format}.jsonl`;
        const blob = new Blob([text], { type: 'application/x-ndjson;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        expStatus.textContent = t('traj.exported', { lines: fmtNum(lines) });
      } catch (err) {
        flash(err.message, true);
      }
      exportBtn.disabled = false;
    });

    expCard.appendChild(reviewBox);
    wrap.appendChild(expCard);
  }

  loadAll();
}
