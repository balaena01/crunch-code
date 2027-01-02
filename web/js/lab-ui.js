// LAB Mode UI (docs/internal/lab-mode.md Ch. 5):
//   openLabSetup(session, opts)    Scope Contract setup & confirmation card before POST /api/sessions/:id/lab
//   openLabDetail(opts)            4-tab live/completed LAB detail panel (Cascade map, Findings, Scores, Closed-Doors)
//   notifyLabEvent(ev)             live-refresh the open detail panel on lab.* SSE events
//   downloadLabReport(sid, runId, format, toast)  1-click Markdown / JSON / VDP bundle download
//   adoptLabBranch(sid, runId, branchId, opts)    1-click optimize branch adoption
import { api } from './api.js';
import { t } from './i18n.js';
import { C } from './theme.js';
import { icEl } from './icons.js';
import { LAB_PRESETS } from './orch.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const isLocalModel = (m) => {
  if (!m) return false;
  const hay = `${m.provider || ''} ${m.providerLabel || ''} ${m.ref || ''} ${m.label || ''}`.toLowerCase();
  return /\b(ollama|lmstudio|lm-studio|local|vllm|llama\.cpp|llamacpp)\b/.test(hay);
};

const DEFAULT_IMMUTABLE = ['AGENTS.md', 'CLAUDE.md', '.crunch-code/prohibitions.json', 'eval/'];

// Newline-only window pattern splitter so window titles containing commas (e.g. "My App, Dev Build") stay intact.
export function parseAllowedWindows(raw) {
  return String(raw || '')
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
}

const STAGE_KEYS = ['', 'lit', 'verify', 'refute', 'confirm', 'ledger', 'ledger'];

function stageName(stage) {
  const n = Number(stage) || 0;
  if (n <= 0) return t('party.lab.stage.0');
  if (n === 1) return t('party.lab.stage.1');
  if (n === 2) return t('party.lab.stage.2');
  if (n === 3) return t('party.lab.stage.3');
  if (n === 4) return t('party.lab.stage.4');
  return t('party.lab.stage.5');
}

function fmtScore(v) {
  if (v == null || !Number.isFinite(Number(v))) return '-';
  const n = Number(v);
  return Math.abs(n) >= 100 ? n.toFixed(1) : Number.isInteger(n) ? String(n) : n.toFixed(3);
}

const fmtBranchFiles = (files) => (Array.isArray(files) ? files.map((f) => (f && typeof f === 'object' ? f.rel : f)).filter(Boolean).join(', ') : '');

// ── 1-click report download ──────────────────────────────────────────────────
export async function downloadLabReport(sessionId, runId, format = 'md', toastFn = () => {}) {
  try {
    const fmt = format === 'vdp' ? 'vdp' : format === 'json' ? 'json' : 'md';
    const qs = new URLSearchParams({ format: fmt, ...(runId ? { run: runId } : {}) });
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/lab/report?${qs.toString()}`);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        if (j && j.error) msg = j.error;
      } catch {
        /* ignore */
      }
      throw new Error(msg);
    }
    const text = await res.text();
    const mime = fmt === 'md' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8';
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fmt === 'vdp' ? `lab-${runId || 'report'}-vdp.json` : `lab-${runId || 'report'}.${fmt}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toastFn(fmt === 'vdp' ? t('party.lab.report.vdpSaved') : t('party.lab.report.saved', { fmt: fmt.toUpperCase() }), C.mint);
    return text;
  } catch (err) {
    toastFn(err.message || String(err), C.red);
    return null;
  }
}

// ── 1-click optimize adopt ───────────────────────────────────────────────────
export async function adoptLabBranch(sessionId, runId, branchId = null, { toast = () => {}, sfx = null } = {}) {
  try {
    const r = await api('POST', `/api/sessions/${encodeURIComponent(sessionId)}/lab/adopt`, {
      ...(runId ? { run: runId } : {}),
      ...(branchId ? { branch: branchId } : {}),
    });
    sfx?.equip?.();
    toast(t('party.lab.adopt.ok', { branch: r.branch || branchId || '-', n: (r.files || []).length }), C.mint);
    return r;
  } catch (err) {
    sfx?.deny?.();
    toast(err.message || String(err), C.red);
    return null;
  }
}

// ── Scope Contract Setup & Confirmation Modal ────────────────────────────────
let setupModal = null;

export function openLabSetup(session, { initialGoal = '', onStarted = null, onSaveOrch = null, onDemo = null, busy = false, sfx = null, toast = () => {} } = {}) {
  if (!session) return;
  if (setupModal) setupModal.remove();

  const saved = (session.orch && session.orch.lab) || {};
  const state = {
    goal: String(initialGoal || '').trim(),
    track: saved.track === 'optimize' ? 'optimize' : 'audit',
    // Security: never persist authorized_external across runs (no ALWAYS external approval).
    targetKind: 'local_service',
    maxGenerations: Number(saved.maxGenerations || 5),
    branchWidth: Number(saved.branchWidth || 4),
    maxTotalBranches: Number(saved.maxTotalBranches || 24),
    timeLimitMin: Number(saved.timeLimitMin ?? 0),
    bench: String((saved.evaluator && saved.evaluator.bench) || ''),
    test: String((saved.evaluator && saved.evaluator.test) || ''),
    better: (saved.evaluator && saved.evaluator.better) === 'lower' ? 'lower' : 'higher',
    runs: Number((saved.evaluator && saved.evaluator.runs) || 3),
    origins: Array.isArray(saved.scope && saved.scope.allowedOrigins) ? saved.scope.allowedOrigins.join(', ') : '',
    httpMethods: Array.isArray(saved.scope && saved.scope.allowedHttpMethods) && saved.scope.allowedHttpMethods.length ? saved.scope.allowedHttpMethods.slice() : ['GET', 'HEAD', 'OPTIONS'],
    rateRequestsPerMin: Number((saved.scope && saved.scope.rateLimit && saved.scope.rateLimit.requestsPerMin) || 60),
    rateMaxBodyKb: saved.scope && saved.scope.rateLimit && saved.scope.rateLimit.maxBodyBytes ? Math.max(1, Math.round(Number(saved.scope.rateLimit.maxBodyBytes) / 1024)) : 1024,
    allowedWindows: Array.isArray(saved.scope && saved.scope.allowedWindows) ? saved.scope.allowedWindows.join('\n') : '',
    immutablePaths: Array.isArray(saved.scope && saved.scope.immutablePaths) && saved.scope.immutablePaths.length ? saved.scope.immutablePaths.slice() : DEFAULT_IMMUTABLE.slice(),
    searchAllowed: !!(saved.scope && saved.scope.searchAllowed === true),
    localAutoMix: saved.localAutoMix !== false,
    models: Array.isArray(saved.models) ? saved.models.slice() : [],
    localModels: Array.isArray(saved.localModels) ? saved.localModels.slice() : [],
    allModels: [],
    loadingModels: true,
    kernel: null,
    loadingKernel: true,
    busy: false,
    error: '',
  };

  const overlay = el('div', 'modal lab-modal');
  overlay.id = 'lab-setup-modal';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', t('party.lab.setup.title'));

  const close = () => {
    window.removeEventListener('keydown', onKey);
    overlay.remove();
    if (setupModal === overlay) setupModal = null;
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close();
  });

  const panel = el('div', 'modal-panel lab-panel lab-setup-panel');
  const head = el('div', 'lab-head');
  const titleWrap = el('div', 'lab-head-title');
  titleWrap.append(icEl('lab'), el('b', '', t('party.lab.setup.title')), el('small', '', t('party.lab.setup.sub')));
  const headActions = el('div', 'lab-head-actions');
  if (onDemo && !busy) {
    const demoBtn = el('button', 'chip mini om-lab-demo');
    demoBtn.type = 'button';
    demoBtn.append(icEl('play'), ' ', t('orch.lab.menu.demo'));
    demoBtn.title = t('orch.lab.menu.demoTitle');
    demoBtn.addEventListener('click', () => {
      const tr = state.track === 'optimize' ? 'optimize' : 'audit';
      close();
      onDemo(tr);
    });
    headActions.append(demoBtn);
  }
  const closeBtn = el('button', 'chip icon lab-close', '✕');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', t('orch.wl.close'));
  closeBtn.addEventListener('click', close);
  headActions.append(closeBtn);
  head.append(titleWrap, headActions);

  const body = el('div', 'lab-body');
  const errBox = el('div', 'lab-err');
  errBox.hidden = true;
  const formBox = el('div', 'lab-form');
  const contractBox = el('div', 'lab-contract');
  body.append(errBox, formBox, contractBox);

  const foot = el('div', 'lab-foot');
  const cancelBtn = el('button', 'chip', t('party.lab.setup.cancel'));
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', close);
  const startBtn = el('button', 'chip lab-start-btn', t('party.lab.setup.start'));
  startBtn.type = 'button';
  foot.append(cancelBtn, startBtn);

  panel.append(head, body, foot);
  overlay.append(panel);
  document.body.appendChild(overlay);
  setupModal = overlay;

  const parseOrigins = () =>
    state.origins
      .split(/[\s,]+/)
      .map((x) => x.trim())
      .filter(Boolean);

  const parseWindows = () => parseAllowedWindows(state.allowedWindows);

  const HTTP_METHOD_OPTIONS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'];
  const DESTRUCTIVE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

  const resolvedLocalModels = () => {
    if (!state.localAutoMix) return [];
    if (state.localModels.length) return state.localModels;
    return state.allModels.filter((m) => m.ready !== false && isLocalModel(m)).map((m) => m.ref);
  };

  const resolvedFrontierModels = () => {
    if (state.models.length) return state.models;
    const ready = state.allModels.filter((m) => m.ready !== false && !isLocalModel(m));
    if (ready.length) return [session.modelRef || ready[0].ref].filter(Boolean);
    return session.modelRef ? [session.modelRef] : [];
  };

  const kernelSupportsLab = () => {
    const k = state.kernel;
    if (!k || !k.available || !k.version) return false;
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(k.version));
    if (!m || (Number(m[1]) === 0 && Number(m[2]) < 5)) return false;
    const th = Array.isArray(k.theorems) ? k.theorems : [];
    return th.includes('lab_contract_immutable') && th.includes('lab_scope_target_allowed');
  };

  const effectiveTargetKind = () => {
    if (state.track !== 'audit') return 'local_repo';
    if (state.targetKind === 'authorized_external') return 'authorized_external';
    return parseOrigins().length ? 'local_service' : 'local_repo';
  };

  const setError = (msg) => {
    state.error = msg || '';
    errBox.textContent = state.error;
    errBox.hidden = !state.error;
  };

  const renderContract = () => {
    contractBox.innerHTML = '';
    contractBox.append(el('div', 'lab-sec-title', t('party.lab.contract.title')));
    const grid = el('dl', 'lab-contract-grid');
    const addRow = (k, v, cls = '') => {
      grid.append(el('dt', '', k), el('dd', cls, v));
    };
    addRow(t('party.lab.contract.folder'), session.workspace || '-');
    addRow(t('party.lab.contract.track'), t(`orch.lab.track.${state.track}`));
    const tKind = effectiveTargetKind();
    addRow(t('party.lab.contract.targetKind'), t(`party.lab.targetKind.${tKind}`), tKind === 'authorized_external' ? 'warn' : '');
    if (tKind === 'authorized_external') {
      addRow(t('party.lab.contract.proxyMode'), t('party.lab.setup.externalProxyNote'), 'warn');
    }
    const origins = parseOrigins();
    addRow(
      t('party.lab.contract.origins'),
      origins.length ? origins.join(', ') : tKind === 'authorized_external' ? t('party.lab.contract.externalOriginsRequired') : t('party.lab.contract.originsNone'),
      tKind === 'authorized_external' && !origins.length ? 'warn' : '',
    );
    if (state.track === 'audit') {
      const methods = state.httpMethods.length ? state.httpMethods : ['GET', 'HEAD', 'OPTIONS'];
      const hasMutating = methods.some((m) => DESTRUCTIVE_METHODS.has(m));
      addRow(
        t('party.lab.contract.methods'),
        `${methods.join(', ')}${hasMutating ? ` (${t('party.lab.contract.methodsMutating')})` : ''}`,
        hasMutating ? 'warn' : '',
      );
      const rpm = Math.max(1, Math.min(600, Math.round(Number(state.rateRequestsPerMin) || 60)));
      const kb = Math.max(1, Math.min(10240, Math.round(Number(state.rateMaxBodyKb) || 1024)));
      addRow(t('party.lab.contract.rateLimit'), t('party.lab.contract.rateLimitVal', { rpm, kb }));
      const wins = parseWindows();
      addRow(t('party.lab.contract.windows'), wins.length ? wins.join(', ') : t('party.lab.contract.windowsOff'));
    }
    const kOk = kernelSupportsLab();
    const kLabel = state.loadingKernel
      ? t('orch.wl.state.connecting')
      : kOk
        ? t('party.lab.contract.kernelV05', { v: state.kernel.version, n: (state.kernel.theorems || []).length })
        : state.kernel && state.kernel.available
          ? t('party.lab.contract.kernelOld', { v: state.kernel.version || '?' })
          : t('party.lab.contract.kernelFallback');
    addRow(t('party.lab.contract.kernel'), kLabel, tKind === 'authorized_external' && !state.loadingKernel && !kOk ? 'warn' : '');
    addRow(t('party.lab.contract.immutable'), state.immutablePaths.join(', '));
    addRow(
      t('party.lab.contract.budgets'),
      t('orch.lab.limits', {
        gens: state.maxGenerations,
        width: state.branchWidth,
        total: state.maxTotalBranches,
        time: state.timeLimitMin > 0 ? t('orch.lab.minutes', { n: state.timeLimitMin }) : t('orch.lab.noLimit'),
      }),
    );
    const front = resolvedFrontierModels();
    const loc = resolvedLocalModels();
    const modelLine = [
      front.join(', ') || '-',
      state.localAutoMix ? (loc.length ? `${t('party.lab.contract.localMix')}: ${loc.join(', ')}` : t('party.lab.contract.localNone')) : t('party.lab.contract.localOff'),
    ].join(' · ');
    addRow(t('party.lab.contract.models'), modelLine);
    if (state.track === 'optimize') {
      addRow(t('party.lab.contract.eval'), state.bench ? `${state.bench} (${t(`party.lab.eval.better.${state.better}`)})` : t('party.lab.contract.benchRequired'), state.bench ? '' : 'warn');
    } else if (state.test) {
      addRow(t('party.lab.contract.eval'), state.test);
    }
    addRow(t('party.lab.contract.search'), state.searchAllowed ? t('party.lab.contract.searchOn') : t('party.lab.contract.searchOff'));
    contractBox.append(grid);
  };

  const timeInput = el('input', 'lab-input');
  Object.assign(timeInput, { type: 'number', min: 0, max: 1440, step: 1, placeholder: t('orch.lab.noLimit') });
  timeInput.addEventListener('input', () => {
    state.timeLimitMin = Number(timeInput.value);
    renderContract();
  });

  const renderForm = () => {
    formBox.innerHTML = '';

    // 1. Goal
    const gField = el('label', 'lab-field');
    gField.append(el('span', 'lab-label', t('party.lab.setup.goal')));
    const gTa = document.createElement('textarea');
    gTa.className = 'lab-textarea';
    gTa.rows = 3;
    gTa.placeholder = t('party.lab.setup.goalPh');
    gTa.value = state.goal;
    gTa.addEventListener('input', () => {
      state.goal = gTa.value;
      setError('');
    });
    gField.append(gTa);
    formBox.append(gField);

    // 2. Track & Scale Preset
    const row1 = el('div', 'lab-row');
    const trBox = el('div', 'lab-field');
    trBox.append(el('span', 'lab-label', t('party.lab.setup.track')));
    const trSeg = el('div', 'lab-seg');
    for (const k of ['audit', 'optimize']) {
      const b = el('button', `chip${state.track === k ? ' on' : ''}`, t(`orch.lab.track.${k}`));
      b.type = 'button';
      b.addEventListener('click', () => {
        state.track = k;
        sfx?.tick?.();
        renderForm();
        renderContract();
      });
      trSeg.append(b);
    }
    trBox.append(trSeg);

    const prBox = el('div', 'lab-field');
    prBox.append(el('span', 'lab-label', t('party.lab.setup.scale')));
    const prSeg = el('div', 'lab-seg');
    for (const pr of LAB_PRESETS) {
      const active = state.maxGenerations === pr.maxGenerations && state.branchWidth === pr.branchWidth;
      const b = el('button', `chip${active ? ' on' : ''}`, t(`orch.lab.preset.${pr.id}`));
      b.type = 'button';
      b.addEventListener('click', () => {
        state.maxGenerations = pr.maxGenerations;
        state.branchWidth = pr.branchWidth;
        state.maxTotalBranches = pr.maxTotalBranches;
        state.timeLimitMin = pr.timeLimitMin;
        sfx?.tick?.();
        renderForm();
        renderContract();
      });
      prSeg.append(b);
    }
    prBox.append(prSeg);
    const timeField = el('label', 'lab-field lab-field-narrow');
    timeInput.value = state.timeLimitMin ? String(state.timeLimitMin) : '';
    timeField.append(el('span', 'lab-label', t('party.lab.setup.timeLimit')), timeInput);
    row1.append(trBox, prBox, timeField);
    formBox.append(row1);

    // 3. Evaluator (bench for optimize, test optional) & Origins (audit)
    const row2 = el('div', 'lab-row');
    if (state.track === 'optimize') {
      const bField = el('label', 'lab-field');
      bField.append(el('span', 'lab-label', t('party.lab.setup.bench')));
      const bIn = document.createElement('input');
      bIn.type = 'text';
      bIn.className = 'lab-input';
      bIn.placeholder = t('party.lab.setup.benchPh');
      bIn.value = state.bench;
      bIn.addEventListener('input', () => {
        state.bench = bIn.value;
        renderContract();
      });
      bField.append(bIn);
      row2.append(bField);

      const dirField = el('div', 'lab-field lab-field-narrow');
      dirField.append(el('span', 'lab-label', t('party.lab.setup.better')));
      const dirSeg = el('div', 'lab-seg');
      for (const k of ['higher', 'lower']) {
        const b = el('button', `chip${state.better === k ? ' on' : ''}`, t(`party.lab.eval.better.${k}`));
        b.type = 'button';
        b.addEventListener('click', () => {
          state.better = k;
          sfx?.tick?.();
          renderForm();
          renderContract();
        });
        dirSeg.append(b);
      }
      dirField.append(dirSeg);
      row2.append(dirField);
    } else {
      const tkField = el('div', 'lab-field');
      tkField.append(el('span', 'lab-label', t('party.lab.setup.targetKind')));
      const tkSeg = el('div', 'lab-seg');
      for (const k of ['local_service', 'authorized_external']) {
        const active = state.targetKind === k;
        const b = el('button', `chip${active ? ' on' : ''}`, t(`party.lab.targetKind.${k}`));
        b.type = 'button';
        b.addEventListener('click', () => {
          state.targetKind = k;
          setError('');
          sfx?.tick?.();
          renderForm();
          renderContract();
        });
        tkSeg.append(b);
      }
      tkField.append(tkSeg);
      if (state.targetKind === 'authorized_external') {
        tkField.append(
          el('small', 'lab-hint warn', t('party.lab.setup.externalWarn')),
          el('small', 'lab-hint warn', t('party.lab.setup.externalProxyNote')),
        );
        if (!state.loadingKernel && !kernelSupportsLab()) {
          tkField.append(el('small', 'lab-hint warn', t('party.lab.setup.externalNeedKernel')));
        }
      }
      formBox.append(tkField);

      const oField = el('label', 'lab-field');
      oField.append(el('span', 'lab-label', t('party.lab.setup.origins')));
      const oIn = document.createElement('input');
      oIn.type = 'text';
      oIn.className = 'lab-input';
      oIn.placeholder = state.targetKind === 'authorized_external' ? 'https://staging.example.com' : 'http://127.0.0.1:3945';
      oIn.value = state.origins;
      oIn.addEventListener('input', () => {
        state.origins = oIn.value;
        renderContract();
      });
      oField.append(
        oIn,
        el('small', 'lab-hint', state.targetKind === 'authorized_external' ? t('party.lab.setup.originsHintExternal') : t('party.lab.setup.originsHint')),
      );
      row2.append(oField);
    }
    const tField = el('label', 'lab-field');
    tField.append(el('span', 'lab-label', t('party.lab.setup.test')));
    const tIn = document.createElement('input');
    tIn.type = 'text';
    tIn.className = 'lab-input';
    tIn.placeholder = t('party.lab.setup.testPh');
    tIn.value = state.test;
    tIn.addEventListener('input', () => {
      state.test = tIn.value;
      renderContract();
    });
    tField.append(tIn);
    row2.append(tField);
    formBox.append(row2);

    // 3b. Audit-only Allowlist Proxy (HTTP methods, rate limit) & crunch-mouse allowedWindows (default OFF)
    if (state.track === 'audit') {
      const rowNet = el('div', 'lab-row');
      const methField = el('div', 'lab-field');
      methField.append(el('span', 'lab-label', t('party.lab.setup.methods')));
      const methSeg = el('div', 'lab-seg');
      for (const m of HTTP_METHOD_OPTIONS) {
        const on = state.httpMethods.includes(m);
        const isDest = DESTRUCTIVE_METHODS.has(m);
        const b = el('button', `chip mini${on ? ' on' : ''}${isDest ? ' lab-meth-mut' : ''}`, m);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(on));
        b.addEventListener('click', () => {
          const cur = new Set(state.httpMethods);
          if (cur.has(m)) {
            if (cur.size > 1) cur.delete(m);
          } else {
            cur.add(m);
          }
          state.httpMethods = HTTP_METHOD_OPTIONS.filter((x) => cur.has(x));
          sfx?.tick?.();
          renderForm();
          renderContract();
        });
        methSeg.append(b);
      }
      methField.append(methSeg, el('small', 'lab-hint', t('party.lab.setup.methodsHint')));
      rowNet.append(methField);

      const rateField = el('div', 'lab-field lab-field-narrow');
      rateField.append(el('span', 'lab-label', t('party.lab.setup.rateLimit')));
      const rateRow = el('div', 'lab-rate-inputs');
      const rpmIn = document.createElement('input');
      rpmIn.type = 'number';
      rpmIn.min = '1';
      rpmIn.max = '600';
      rpmIn.className = 'lab-input lab-num';
      rpmIn.value = String(state.rateRequestsPerMin);
      rpmIn.title = t('party.lab.setup.rpmLabel');
      rpmIn.addEventListener('input', () => {
        state.rateRequestsPerMin = Number(rpmIn.value) || 60;
        renderContract();
      });
      const bodyIn = document.createElement('input');
      bodyIn.type = 'number';
      bodyIn.min = '1';
      bodyIn.max = '10240';
      bodyIn.className = 'lab-input lab-num';
      bodyIn.value = String(state.rateMaxBodyKb);
      bodyIn.title = t('party.lab.setup.bodyKbLabel');
      bodyIn.addEventListener('input', () => {
        state.rateMaxBodyKb = Number(bodyIn.value) || 1024;
        renderContract();
      });
      rateRow.append(
        el('small', 'lab-hint', t('party.lab.setup.rpmLabel')),
        rpmIn,
        el('small', 'lab-hint', t('party.lab.setup.bodyKbLabel')),
        bodyIn,
      );
      rateField.append(rateRow);
      rowNet.append(rateField);
      formBox.append(rowNet);

      const winField = el('label', 'lab-field');
      winField.append(el('span', 'lab-label', t('party.lab.setup.windows')));
      const winIn = document.createElement('textarea');
      winIn.rows = 2;
      winIn.className = 'lab-textarea';
      winIn.placeholder = t('party.lab.setup.windowsPh');
      winIn.value = state.allowedWindows;
      winIn.addEventListener('input', () => {
        state.allowedWindows = winIn.value;
        renderContract();
      });
      winField.append(winIn, el('small', 'lab-hint', t('party.lab.setup.windowsHint')));
      formBox.append(winField);
    }

    // 4. Models (Frontier + D6 Local auto-mix)
    const mBox = el('div', 'lab-field');
    mBox.append(el('span', 'lab-label', t('party.lab.setup.models')));
    if (state.loadingModels) {
      mBox.append(el('small', 'lab-hint', t('orch.wl.state.connecting')));
    } else {
      const ready = state.allModels.filter((m) => m.ready !== false);
      const frontier = ready.filter((m) => !isLocalModel(m));
      const locals = ready.filter((m) => isLocalModel(m));
      const chips = el('div', 'lab-model-chips');
      const selected = new Set(resolvedFrontierModels());
      for (const m of frontier.slice(0, 14)) {
        const on = selected.has(m.ref);
        const b = el('button', `chip lab-mchip${on ? ' on' : ''}`, `${m.providerLabel ? `${m.providerLabel} · ` : ''}${m.label || m.ref}`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(on));
        b.addEventListener('click', () => {
          const cur = new Set(resolvedFrontierModels());
          if (cur.has(m.ref)) {
            if (cur.size > 1) cur.delete(m.ref);
          } else if (cur.size < 6) {
            cur.add(m.ref);
          }
          state.models = [...cur];
          sfx?.tick?.();
          renderForm();
          renderContract();
        });
        chips.append(b);
      }
      if (!frontier.length) chips.append(el('small', 'lab-hint', session.modelRef || '-'));
      mBox.append(chips);

      const locLabel = el('label', 'lab-check');
      const locCb = document.createElement('input');
      locCb.type = 'checkbox';
      locCb.checked = state.localAutoMix;
      locCb.addEventListener('change', () => {
        state.localAutoMix = locCb.checked;
        renderContract();
      });
      locLabel.append(locCb, el('span', '', locals.length ? t('party.lab.setup.localMix', { n: locals.length }) : t('party.lab.setup.localMixNone')));
      mBox.append(locLabel);
    }

    // 5. D7 Reference Vault (crunch-search) default OFF
    const sLabel = el('label', 'lab-check');
    const sCb = document.createElement('input');
    sCb.type = 'checkbox';
    sCb.checked = state.searchAllowed;
    sCb.addEventListener('change', () => {
      state.searchAllowed = sCb.checked;
      renderContract();
    });
    sLabel.append(sCb, el('span', '', t('party.lab.setup.search')));
    mBox.append(sLabel);
    formBox.append(mBox);
  };

  renderForm();
  renderContract();

  api('GET', '/api/models')
    .then((d) => {
      state.allModels = (d && d.models) || [];
      state.loadingModels = false;
      renderForm();
      renderContract();
    })
    .catch(() => {
      state.loadingModels = false;
      renderForm();
      renderContract();
    });

  api('GET', '/api/kernel')
    .then((k) => {
      state.kernel = k || null;
      state.loadingKernel = false;
      renderForm();
      renderContract();
    })
    .catch(() => {
      state.kernel = null;
      state.loadingKernel = false;
      renderForm();
      renderContract();
    });

  startBtn.addEventListener('click', async () => {
    if (state.busy) return;
    if (!timeInput.reportValidity()) return;
    const goal = state.goal.trim();
    if (!goal) {
      setError(t('party.lab.setup.errGoal'));
      sfx?.deny?.();
      return;
    }
    if (state.track === 'optimize' && !state.bench.trim()) {
      setError(t('party.lab.setup.errBench'));
      sfx?.deny?.();
      return;
    }
    const targetKind = effectiveTargetKind();
    const origins = parseOrigins();
    if (targetKind === 'authorized_external') {
      if (!origins.length) {
        setError(t('party.lab.setup.errExternalOrigins'));
        sfx?.deny?.();
        return;
      }
      if (!state.loadingKernel && !kernelSupportsLab()) {
        setError(t('party.lab.setup.externalNeedKernel'));
        sfx?.deny?.();
        return;
      }
    }
    state.busy = true;
    startBtn.disabled = true;
    startBtn.textContent = t('party.lab.setup.starting');
    setError('');

    const models = resolvedFrontierModels();
    const localModels = resolvedLocalModels();
    const evaluator = {
      ...(state.bench.trim() ? { bench: state.bench.trim(), better: state.better, runs: state.runs } : {}),
      ...(state.test.trim() ? { test: state.test.trim() } : {}),
    };
    const budgets = {
      maxGenerations: state.maxGenerations,
      branchWidth: state.branchWidth,
      maxTotalBranches: state.maxTotalBranches,
      timeLimitMin: state.timeLimitMin,
    };
    const rateLimit = {
      requestsPerMin: Math.max(1, Math.min(600, Math.round(Number(state.rateRequestsPerMin) || 60))),
      maxBodyBytes: Math.max(1024, Math.min(10 * 1024 * 1024, Math.round(Number(state.rateMaxBodyKb) || 1024) * 1024)),
    };
    const allowedWindows = state.track === 'audit' ? parseWindows() : [];
    const allowedHttpMethods = state.track === 'audit' && state.httpMethods.length ? state.httpMethods.slice() : ['GET', 'HEAD', 'OPTIONS'];
    const immutablePaths = state.immutablePaths.slice();
    const scope = {
      approved: true,
      targetKind,
      immutablePaths,
      allowedOrigins: origins,
      ...(state.track === 'audit' ? { allowedHttpMethods, rateLimit, allowedWindows } : {}),
      searchAllowed: state.searchAllowed,
      evaluator,
      budgets,
    };

    try {
      if (onSaveOrch) {
        await onSaveOrch({
          enabled: true,
          kind: 'lab',
          lab: {
            track: state.track,
            models,
            localModels,
            evaluator,
            scope: {
              immutablePaths,
              // Never save authorized_external origins as persistent defaults (no ALWAYS external approval).
              allowedOrigins: targetKind === 'authorized_external' ? [] : scope.allowedOrigins,
              ...(state.track === 'audit' ? { allowedHttpMethods, rateLimit, allowedWindows } : {}),
              searchAllowed: scope.searchAllowed,
            },
            maxGenerations: budgets.maxGenerations,
            branchWidth: budgets.branchWidth,
            timeLimitMin: budgets.timeLimitMin,
          },
        });
      }
      const res = await api('POST', `/api/sessions/${encodeURIComponent(session.id)}/lab`, {
        goal,
        track: state.track,
        models,
        localModels,
        evaluator,
        scope,
        budgets,
      });
      sfx?.equip?.();
      close();
      if (onStarted) onStarted(res, goal);
    } catch (err) {
      state.busy = false;
      startBtn.disabled = false;
      startBtn.textContent = t('party.lab.setup.start');
      setError(err.message || String(err));
      sfx?.deny?.();
    }
  });
}

// ── 4-Tab Live & Completed LAB Detail Panel ──────────────────────────────────
let activeDetail = null;

export function notifyLabEvent(ev) {
  if (!activeDetail || !ev) return;
  if (ev.run && activeDetail.runId && ev.run !== activeDetail.runId) return;
  activeDetail.scheduleRefresh();
}

export function openLabDetail({ sessionId, runId = null, onFixFinding = null, sfx = null, toast = () => {} } = {}) {
  if (!sessionId) return;
  if (activeDetail) activeDetail.close();

  const overlay = el('div', 'modal lab-modal');
  overlay.id = 'lab-detail-modal';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', t('party.lab.detail.title'));

  const panel = el('div', 'modal-panel lab-panel lab-detail-panel');
  const head = el('div', 'lab-head');
  const headLeft = el('div', 'lab-head-title');
  const headActions = el('div', 'lab-head-actions');
  head.append(headLeft, headActions);

  const cascadeBar = el('div', 'lab-cascade-bar');
  const tabsBar = el('div', 'lab-tabs');
  tabsBar.setAttribute('role', 'tablist');
  const content = el('div', 'lab-body lab-tab-body');

  panel.append(head, cascadeBar, tabsBar, content);
  overlay.append(panel);
  document.body.appendChild(overlay);

  let data = null;
  let activeTab = null; // 'tree' | 'findings' | 'scores' | 'doors'
  let findingFilter = 'all'; // 'all' | 'verified' | 'disputed'
  let refreshTimer = null;
  let destroyed = false;

  const close = () => {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(refreshTimer);
    window.removeEventListener('keydown', onKey);
    overlay.remove();
    if (activeDetail && activeDetail.overlay === overlay) activeDetail = null;
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onKey);
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close();
  });

  const refresh = async () => {
    if (destroyed) return;
    try {
      const qs = runId ? `?run=${encodeURIComponent(runId)}` : '';
      const r = await api('GET', `/api/sessions/${encodeURIComponent(sessionId)}/lab${qs}`);
      if (destroyed) return;
      data = r && r.lab ? r.lab : null;
      if (data && !runId) runId = data.id;
      if (data && data.over && !data.meta) {
        try {
          const mqs = data.id ? `?run=${encodeURIComponent(data.id)}` : '';
          const mr = await api('GET', `/api/sessions/${encodeURIComponent(sessionId)}/lab/meta${mqs}`);
          if (!destroyed && mr && mr.meta) data.meta = mr.meta;
        } catch {
          /* meta is optional */
        }
      }
      if (!activeTab && data) {
        activeTab = data.track === 'optimize' ? 'scores' : 'findings';
      }
      if (activeTab === 'meta' && (!data || !data.meta)) {
        activeTab = data && data.track === 'optimize' ? 'scores' : 'findings';
      }
      render();
    } catch (err) {
      if (destroyed) return;
      content.innerHTML = '';
      content.append(el('div', 'lab-empty', err.message || t('party.lab.detail.loadErr')));
    }
  };

  const scheduleRefresh = () => {
    if (destroyed || refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      refresh();
    }, 350);
  };

  const renderCascade = (d) => {
    cascadeBar.innerHTML = '';
    const c = d.cascade || {};
    const steps = [
      { k: 'candidates', n: c.candidates || 0 },
      { k: 'verify', n: c.verifyPass || 0 },
      { k: 'refute', n: c.refutePass || 0 },
      { k: 'confirm', n: c.confirmPass || 0 },
      { k: 'verified', n: c.verified || 0, cls: 'ok' },
      { k: 'doors', n: c.doors || 0, cls: 'door' },
    ];
    for (const s of steps) {
      const pill = el('span', `lab-cpill${s.cls ? ` ${s.cls}` : ''}`);
      pill.append(el('small', '', t(`party.lab.cascade.${s.k}`)), el('b', '', String(s.n)));
      cascadeBar.append(pill);
    }
    if (d.proxy && typeof d.proxy === 'object') {
      const pPill = el('span', 'lab-cpill proxy');
      pPill.append(
        el('small', '', t('party.lab.evidence.proxy')),
        el('b', '', t('party.lab.evidence.proxyCounts', { ok: Number(d.proxy.allowed) || 0, blocked: Number(d.proxy.denied) || 0 })),
      );
      cascadeBar.append(pPill);
    }
  };

  const renderEvidenceItems = (items, currentRunId) => {
    if (!Array.isArray(items) || !items.length) return null;
    const wrap = el('div', 'lab-ev-list');
    for (const ev of items) {
      if (!ev || typeof ev !== 'object') continue;
      const box = el('div', `lab-ev-item kind-${ev.kind || 'command'}`);
      const head = el('div', 'lab-ev-head');
      head.append(
        el('span', 'lab-badge', ev.kind === 'http_trace' ? t('party.lab.evidence.httpTrace') : ev.kind === 'gui_screenshot' ? t('party.lab.evidence.guiShot') : String(ev.kind || 'evidence')),
        el('small', '', ev.id || ''),
      );
      if (ev.kind === 'http_trace') {
        head.append(el('span', 'lab-badge', t('party.lab.evidence.proxyCounts', { ok: Number(ev.allowed) || 0, blocked: Number(ev.denied) || 0 })));
      } else if (ev.kind === 'gui_screenshot') {
        if (ev.windowTitle || ev.windowId) head.append(el('small', '', ev.windowTitle || ev.windowId));
        if (ev.imageSuppressed) head.append(el('span', 'lab-badge warn', t('party.lab.evidence.sensitiveSuppressed')));
        if (ev.uiTreeDiff) {
          head.append(el('span', 'lab-badge', `UI +${ev.uiTreeDiff.added || 0}/~${ev.uiTreeDiff.changed || 0}/-${ev.uiTreeDiff.removed || 0}`));
        }
      }
      box.append(head);
      if (ev.excerpt) box.append(el('pre', 'lab-pre', ev.excerpt));
      if (ev.kind === 'gui_screenshot' && ev.hasImage && ev.id) {
        const qs = currentRunId ? `?run=${encodeURIComponent(currentRunId)}` : '';
        const imgUrl = `/api/sessions/${encodeURIComponent(sessionId)}/lab/evidence/${encodeURIComponent(ev.id)}/image${qs}`;
        const link = document.createElement('a');
        link.href = imgUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.className = 'lab-ev-img-link';
        const img = document.createElement('img');
        img.src = imgUrl;
        img.loading = 'lazy';
        img.className = 'lab-ev-img';
        img.alt = ev.windowTitle || ev.id || 'GUI evidence';
        link.append(img);
        box.append(link);
      }
      wrap.append(box);
    }
    return wrap.childNodes.length ? wrap : null;
  };

  const renderHead = (d) => {
    headLeft.innerHTML = '';
    headLeft.append(
      icEl('lab'),
      el('b', '', 'LAB'),
      el('span', 'lab-badge warn', t('party.lab.badge.preview')),
      el('span', `lab-badge track-${d.track === 'optimize' ? 'optimize' : 'audit'}`, d.track === 'optimize' ? 'OPTIMIZE' : 'AUDIT'),
      el('span', 'lab-badge', `Gen ${d.gen || 0}/${d.maxGen || 0}`),
      el('span', `lab-badge st-${d.over ? 'done' : 'run'}`, d.over ? t('party.lab.state.over') : t('party.lab.state.running')),
    );
    if (d.targetKind === 'authorized_external') {
      headLeft.append(el('span', 'lab-badge warn', 'EXTERNAL'));
    }
    if (d.kernelVersion) {
      headLeft.append(el('span', 'lab-badge ok', `Kernel v${d.kernelVersion}`));
    }

    headActions.innerHTML = '';
    if (!d.over) {
      const stopBtn = el('button', 'chip lab-danger', t('party.lab.action.stopRun'));
      stopBtn.type = 'button';
      stopBtn.addEventListener('click', async () => {
        stopBtn.disabled = true;
        try {
          await api('POST', `/api/sessions/${encodeURIComponent(sessionId)}/lab/stop`);
          toast(t('party.lab.action.stopSent'), C.cyan);
          scheduleRefresh();
        } catch (err) {
          stopBtn.disabled = false;
          toast(err.message || String(err), C.red);
        }
      });
      headActions.append(stopBtn);
    } else {
      if (d.track === 'optimize' && d.bestBranchId && !d.stored) {
        const adopted = !!d.adopted;
        const adoptBtn = el('button', `chip${adopted ? '' : ' lab-primary'}`, adopted ? t('party.lab.adopt.done', { branch: d.adopted.branch }) : t('party.lab.action.adoptBest'));
        adoptBtn.type = 'button';
        adoptBtn.disabled = adopted;
        adoptBtn.addEventListener('click', async () => {
          adoptBtn.disabled = true;
          const res = await adoptLabBranch(sessionId, d.id, d.bestBranchId, { toast, sfx });
          if (res) refresh();
          else adoptBtn.disabled = false;
        });
        headActions.append(adoptBtn);
      }
      const mdBtn = el('button', 'chip', 'Markdown');
      mdBtn.type = 'button';
      mdBtn.addEventListener('click', () => downloadLabReport(sessionId, d.id, 'md', toast));
      const jsBtn = el('button', 'chip', 'JSON');
      jsBtn.type = 'button';
      jsBtn.addEventListener('click', () => downloadLabReport(sessionId, d.id, 'json', toast));
      const verifiedCount = Number(d.cascade && d.cascade.verified) || (d.findings || []).filter((f) => f.state === 'verified').length;
      const vdpBtn = el('button', 'chip', t('party.lab.action.exportVdp'));
      vdpBtn.type = 'button';
      vdpBtn.title = t('party.lab.action.exportVdpTitle');
      vdpBtn.disabled = !(d.track === 'audit' || verifiedCount > 0);
      vdpBtn.addEventListener('click', () => downloadLabReport(sessionId, d.id, 'vdp', toast));
      headActions.append(mdBtn, jsBtn, vdpBtn);
    }
    const closeBtn = el('button', 'chip icon lab-close', '✕');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', t('orch.wl.close'));
    closeBtn.addEventListener('click', close);
    headActions.append(closeBtn);
  };

  const renderTabs = (d) => {
    tabsBar.innerHTML = '';
    const defs = [
      { id: 'tree', label: t('party.lab.tab.tree'), count: (d.branches || []).length },
      { id: 'findings', label: t('party.lab.tab.findings'), count: (d.findings || []).length },
      { id: 'scores', label: t('party.lab.tab.scores'), count: (d.generations || []).length },
      { id: 'doors', label: t('party.lab.tab.doors'), count: (d.closedDoors || []).length },
    ];
    if (d.meta && typeof d.meta === 'object') {
      defs.push({
        id: 'meta',
        label: t('party.lab.tab.meta'),
        count: Array.isArray(d.meta.suggestedActions) ? d.meta.suggestedActions.length : 0,
        icon: 'chart',
      });
    }
    for (const def of defs) {
      const b = el('button', `lab-tab${activeTab === def.id ? ' on' : ''}`);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(activeTab === def.id));
      if (def.icon) b.append(icEl(def.icon));
      b.append(el('span', '', def.label), el('em', 'lab-tab-n', String(def.count)));
      b.addEventListener('click', () => {
        activeTab = def.id;
        sfx?.tick?.();
        render();
      });
      tabsBar.append(b);
    }
  };

  // Tab 1: Generation tree / Cascade map
  const renderTree = (d) => {
    if (Array.isArray(d.questions) && d.questions.length) {
      const qBox = el('div', 'lab-q-strip');
      qBox.append(el('div', 'lab-sec-title', t('party.lab.tree.questions')));
      const qList = el('div', 'lab-q-list');
      for (const q of d.questions) {
        const chip = el('div', 'lab-q-card');
        chip.append(
          el('b', '', `${q.id} (fit ${fmtScore(q.fitness)})`),
          el('span', '', q.text || ''),
        );
        if (q.failureReasons && q.failureReasons.length) {
          chip.append(el('small', 'lab-q-fail', q.failureReasons.slice(-2).join(', ')));
        }
        qList.append(chip);
      }
      qBox.append(qList);
      content.append(qBox);
    }

    const branches = d.branches || [];
    if (!branches.length) {
      content.append(el('div', 'lab-empty', t('party.lab.tree.empty')));
      return;
    }
    const byGen = new Map();
    for (const b of branches) {
      const g = Number(b.gen || 1);
      if (!byGen.has(g)) byGen.set(g, []);
      byGen.get(g).push(b);
    }
    for (const [gen, list] of [...byGen.entries()].sort((a, b) => a[0] - b[0])) {
      const sec = el('div', 'lab-gen-group');
      sec.append(el('div', 'lab-gen-head', `Gen ${gen} · ${list.length} ${t('party.lab.tree.branches')}`));
      const grid = el('div', 'lab-branch-grid');
      for (const b of list) {
        const card = el('div', `lab-branch st-${b.status || 'running'}`);
        const top = el('div', 'lab-branch-top');
        top.append(
          el('b', 'lab-branch-id', b.id),
          el('span', 'lab-badge lens', b.lens || b.kind || '-'),
          el('span', `lab-badge tier-${b.tier === 'local' ? 'local' : 'frontier'}`, b.tier === 'local' ? 'local' : 'frontier'),
          el('span', `lab-badge st-${b.status || 'running'}`, b.status || '-'),
        );
        if (b.partialPatch) top.append(el('span', 'lab-badge warn', t(b.partialPatchCut ? 'party.lab.tree.partialPatchCut' : 'party.lab.tree.partialPatch')));
        if (b.status === 'running' && !d.over) {
          const stopB = el('button', 'chip mini lab-danger', t('party.lab.action.stopBranch'));
          stopB.type = 'button';
          stopB.addEventListener('click', async () => {
            stopB.disabled = true;
            try {
              await api('POST', `/api/sessions/${encodeURIComponent(sessionId)}/lab/branches/${encodeURIComponent(b.id)}/stop`);
              toast(t('party.lab.action.branchStopped', { branch: b.id }), C.cyan);
              scheduleRefresh();
            } catch (err) {
              stopB.disabled = false;
              toast(err.message || String(err), C.red);
            }
          });
          top.append(stopB);
        }
        card.append(top);
        const meta = el('div', 'lab-branch-meta');
        meta.textContent = [b.model || '-', `${t('party.lab.tree.gate')}: ${stageName(b.stage)}`, b.score != null ? `score ${fmtScore(b.score)}` : ''].filter(Boolean).join(' · ');
        card.append(meta);
        if (b.title) card.append(el('div', 'lab-branch-title', b.title));
        if (b.summary || b.evidenceExcerpt || (b.files && b.files.length) || (b.evidenceItems && b.evidenceItems.length)) {
          const det = document.createElement('details');
          det.className = 'lab-branch-det';
          det.append(el('summary', '', t('party.lab.tree.log')));
          if (b.summary) det.append(el('p', '', b.summary));
          const filesText = fmtBranchFiles(b.files);
          if (filesText) det.append(el('div', 'lab-files', filesText));
          if (b.evidenceExcerpt) det.append(el('pre', 'lab-pre', b.evidenceExcerpt));
          const evNode = renderEvidenceItems(b.evidenceItems, d.id);
          if (evNode) det.append(evNode);
          card.append(det);
        }
        grid.append(card);
      }
      sec.append(grid);
      content.append(sec);
    }
  };

  // Tab 2: Claims / Findings ledger
  const renderFindings = (d) => {
    const all = d.findings || [];
    const bar = el('div', 'lab-filter-bar');
    for (const f of ['all', 'verified', 'disputed']) {
      const n = f === 'all' ? all.length : all.filter((x) => x.state === f).length;
      const b = el('button', `chip mini${findingFilter === f ? ' on' : ''}`, `${t(`party.lab.findings.filter.${f}`)} (${n})`);
      b.type = 'button';
      b.addEventListener('click', () => {
        findingFilter = f;
        render();
      });
      bar.append(b);
    }
    content.append(bar);
    const list = findingFilter === 'all' ? all : all.filter((x) => x.state === findingFilter);
    if (!list.length) {
      content.append(el('div', 'lab-empty', t('party.lab.findings.empty')));
      return;
    }
    for (const f of list) {
      const card = el('div', `lab-finding st-${f.state || 'candidate'}`);
      const top = el('div', 'lab-finding-top');
      top.append(
        el('b', '', f.id || '-'),
        el('span', `lab-badge sev-${String(f.severity || 'medium').toLowerCase()}`, String(f.severity || '-').toUpperCase()),
        el('span', `lab-badge st-${f.state || 'candidate'}`, f.state || 'candidate'),
        el('span', `lab-badge nov-${f.novelty || 'novel'}`, t(`party.lab.novelty.${f.novelty || 'novel'}`)),
      );
      if (f.sameProvider) top.append(el('span', 'lab-badge warn', 'same_provider'));
      card.append(top);
      card.append(el('div', 'lab-finding-title', f.title || '-'));
      if (f.summary) card.append(el('div', 'lab-finding-sum', f.summary));

      const prov = f.provenance || {};
      const provText = [
        prov.originBranchId || f.branch ? `branch ${prov.originBranchId || f.branch}` : '',
        prov.lens ? `lens ${prov.lens}` : '',
        prov.originRef ? prov.originRef : '',
        prov.tier ? prov.tier : '',
      ].filter(Boolean).join(' · ');
      if (provText) card.append(el('div', 'lab-finding-meta', `${t('party.lab.findings.provenance')}: ${provText}`));

      const chk = f.checks || {};
      const badges = el('div', 'lab-finding-checks');
      for (const [k, ok] of [
        ['verify', chk.verify],
        ['refute', chk.refute],
        ['confirm', chk.confirm],
        ['ledger', f.state === 'verified'],
      ]) {
        badges.append(el('span', `lab-cbadge${ok ? ' ok' : ''}`, `${ok ? '✓' : '·'} ${t(`party.lab.cascade.${k === 'ledger' ? 'verified' : k}`)}`));
      }
      card.append(badges);

      if (f.evidenceExcerpt || f.reproPath) {
        const pre = el('pre', 'lab-pre', [f.reproPath ? `repro: ${f.reproPath}` : '', f.evidenceExcerpt].filter(Boolean).join('\n'));
        card.append(pre);
      }
      const evNode = renderEvidenceItems(f.evidenceItems, d.id);
      if (evNode) card.append(evNode);

      if (onFixFinding && d.track === 'audit' && f.state === 'verified') {
        const act = el('div', 'lab-finding-act');
        const fixBtn = el('button', 'chip mini lab-primary', t('party.lab.action.sendToFix'));
        fixBtn.type = 'button';
        fixBtn.addEventListener('click', () => {
          close();
          onFixFinding(f, d);
        });
        act.append(fixBtn);
        card.append(act);
      }
      content.append(card);
    }
  };

  // Tab 3: Score progression (optimize)
  const renderScores = (d) => {
    const kpi = el('div', 'lab-kpi');
    kpi.append(
      el('div', 'lab-kpi-cell', `${t('party.lab.scores.baseline')}: ${fmtScore(d.baselineScore)}`),
      el('div', 'lab-kpi-cell ok', `${t('party.lab.scores.best')}: ${fmtScore(d.bestScore)}`),
      el('div', 'lab-kpi-cell', `${t('party.lab.scores.bestBranch')}: ${d.bestBranchId || '-'}`),
    );
    content.append(kpi);

    const gens = d.generations || [];
    if (gens.length) {
      const wrap = el('div', 'lab-table-wrap');
      const tbl = document.createElement('table');
      tbl.className = 'lab-table';
      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      for (const h of ['Gen', t('party.lab.scores.baseline'), t('party.lab.scores.genBest'), 'Verified', t('party.lab.cascade.doors'), 'Escape']) {
        headRow.append(el('th', '', h));
      }
      thead.append(headRow);
      const tb = document.createElement('tbody');
      tbl.append(thead, tb);
      for (const g of gens) {
        const tr = document.createElement('tr');
        for (const cell of [
          `G${g.gen}`,
          fmtScore(d.baselineScore),
          fmtScore(g.bestScore),
          String(g.verified || 0),
          String(g.doors || 0),
          g.escape ? 'ESCAPE' : '-',
        ]) {
          tr.append(el('td', '', cell));
        }
        tb.append(tr);
      }
      wrap.append(tbl);
      content.append(wrap);
    } else {
      content.append(el('div', 'lab-empty', t('party.lab.scores.empty')));
    }

    const winners = (d.branches || []).filter((b) => b.status === 'verified');
    if (winners.length) {
      content.append(el('div', 'lab-sec-title', t('party.lab.scores.branches')));
      for (const b of winners) {
        const row = el('div', 'lab-win-row');
        const info = el('div', 'lab-win-info');
        info.append(
          el('b', '', `${b.id} (${b.lens || '-'} · ${b.model || '-'})`),
          el('span', 'lab-badge ok', `score ${fmtScore(b.score)}`),
          el('small', '', fmtBranchFiles(b.files) || b.title || '-'),
        );
        row.append(info);
        if (d.over && d.track === 'optimize' && !d.stored) {
          const isAdopted = d.adopted && d.adopted.branch === b.id;
          const btn = el('button', `chip mini${isAdopted ? '' : ' lab-primary'}`, isAdopted ? t('party.lab.adopt.doneShort') : t('party.lab.action.adopt'));
          btn.type = 'button';
          btn.disabled = !!d.adopted;
          btn.addEventListener('click', async () => {
            btn.disabled = true;
            const res = await adoptLabBranch(sessionId, d.id, b.id, { toast, sfx });
            if (res) refresh();
            else btn.disabled = false;
          });
          row.append(btn);
        }
        content.append(row);
      }
    }
  };

  // Tab 4: Closed-Doors log
  const renderDoors = (d) => {
    const list = d.closedDoors || [];
    if (!list.length) {
      content.append(el('div', 'lab-empty', t('party.lab.doors.empty')));
      return;
    }
    for (const c of list) {
      const row = el('div', 'lab-door-row');
      const top = el('div', 'lab-door-top');
      top.append(
        el('b', '', c.id || '-'),
        el('span', 'lab-badge', `G${c.gen || 0} · ${c.branch || '-'}`),
        el('span', 'lab-badge', stageName(c.stage)),
        el('span', 'lab-badge door', c.reason || '-'),
      );
      row.append(top);
      if (c.summary) row.append(el('div', 'lab-door-sum', c.summary));
      content.append(row);
    }
  };

  // Tab 5: Meta Layer reflection (available when completed / meta exists)
  const ACTION_ICONS = {
    review: 'eye',
    commit: 'merge',
    note: 'note',
    rule: 'shield',
    skill: 'spark',
  };

  const renderMeta = (d) => {
    const m = d.meta;
    if (!m || typeof m !== 'object') {
      content.append(el('div', 'lab-empty', t('party.lab.meta.empty')));
      return;
    }

    if (m.reviewSuggested) {
      const ban = el('div', 'lab-meta-banner');
      const bh = el('div', 'lab-meta-banner-head');
      bh.append(icEl('warn'), el('span', '', t('party.lab.meta.reviewSuggested')));
      ban.append(bh);
      if (m.reviewReason) ban.append(el('div', 'lab-meta-banner-reason', m.reviewReason));
      if (m.reviewPromptDraft) {
        const det = document.createElement('details');
        det.className = 'lab-branch-det';
        det.append(el('summary', '', t('party.lab.meta.reviewDraft')), el('pre', 'lab-pre', m.reviewPromptDraft));
        ban.append(det);
      }
      content.append(ban);
    }

    // Suggested next actions (proposals only)
    const actions = Array.isArray(m.suggestedActions) ? m.suggestedActions : [];
    const actSec = el('div', 'lab-meta-sec');
    const actHead = el('div', 'lab-meta-sec-head');
    actHead.append(icEl('spark'), el('span', '', t('party.lab.meta.actions')));
    actSec.append(actHead, el('small', 'lab-hint', t('party.lab.meta.proposalNote')));
    if (actions.length) {
      const list = el('div', 'lab-meta-actions');
      for (const a of actions) {
        const kind = ACTION_ICONS[a.kind] ? a.kind : 'note';
        const prio = ['high', 'medium', 'low'].includes(a.priority) ? a.priority : 'low';
        const card = el('div', `lab-meta-action prio-${prio}`);
        const top = el('div', 'lab-meta-action-top');
        top.append(
          icEl(ACTION_ICONS[kind]),
          el('span', `lab-badge kind-${kind}`, t(`party.lab.meta.kind.${kind}`)),
          el('span', `lab-badge prio-${prio}`, t(`party.lab.meta.prio.${prio}`)),
          el('b', '', a.title || '-'),
        );
        card.append(top);
        if (a.detail) card.append(el('div', 'lab-meta-action-detail', a.detail));
        list.append(card);
      }
      actSec.append(list);
    } else {
      actSec.append(el('div', 'lab-empty', t('party.lab.meta.noActions')));
    }
    content.append(actSec);

    // Evaluator & safety KPI strip
    const evSt = m.evaluatorStats || {};
    const kpi = el('div', 'lab-kpi');
    kpi.append(
      el('div', 'lab-kpi-cell', `${t('party.lab.meta.evalRuns')}: ${Number(evSt.runs) || 0}`),
      el('div', `lab-kpi-cell${evSt.tamperDetected ? ' door' : ''}`, `${t('party.lab.meta.evalTamper')}: ${Number(evSt.tamperDetected) || 0}`),
      el('div', `lab-kpi-cell${evSt.scopeDenied ? ' door' : ''}`, `${t('party.lab.meta.evalScope')}: ${Number(evSt.scopeDenied) || 0}`),
      el('div', 'lab-kpi-cell', `${t('party.lab.meta.evalTimeout')}: ${Number(evSt.timeouts) || 0}`),
    );
    content.append(kpi);

    // Lens performance table
    const lensEntries = Object.entries(m.lensStats || {});
    if (lensEntries.length) {
      const sec = el('div', 'lab-meta-sec');
      const sh = el('div', 'lab-meta-sec-head');
      sh.append(icEl('chart'), el('span', '', t('party.lab.meta.lensStats')));
      sec.append(sh);
      const wrap = el('div', 'lab-table-wrap');
      const tbl = document.createElement('table');
      tbl.className = 'lab-table';
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      const cols = [
        t('party.lab.meta.colLens'),
        t('party.lab.meta.colBranches'),
        'Verified',
        t('party.lab.cascade.doors'),
        ...(d.track === 'optimize' ? [t('party.lab.meta.colAvgDelta')] : []),
      ];
      for (const c of cols) hr.append(el('th', '', c));
      thead.append(hr);
      const tb = document.createElement('tbody');
      for (const [lens, st] of lensEntries) {
        const tr = document.createElement('tr');
        const cells = [
          lens,
          String(st.branches || 0),
          String(st.verified || 0),
          String(st.doors || 0),
          ...(d.track === 'optimize' ? [fmtScore(st.avgDelta)] : []),
        ];
        for (const v of cells) tr.append(el('td', '', v));
        tb.append(tr);
      }
      tbl.append(thead, tb);
      wrap.append(tbl);
      sec.append(wrap);
      content.append(sec);
    }

    // Model / provider table
    const modelEntries = Object.entries(m.modelStats || {});
    if (modelEntries.length) {
      const sec = el('div', 'lab-meta-sec');
      const sh = el('div', 'lab-meta-sec-head');
      sh.append(icEl('chip'), el('span', '', t('party.lab.meta.modelStats')));
      sec.append(sh);
      const wrap = el('div', 'lab-table-wrap');
      const tbl = document.createElement('table');
      tbl.className = 'lab-table';
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const c of [
        t('party.lab.meta.colModel'),
        t('party.lab.meta.colProvider'),
        t('party.lab.meta.colBranches'),
        'Verified',
        t('party.lab.cascade.doors'),
        t('party.lab.meta.colFailed'),
      ]) {
        hr.append(el('th', '', c));
      }
      thead.append(hr);
      const tb = document.createElement('tbody');
      for (const [model, st] of modelEntries) {
        const tr = document.createElement('tr');
        for (const v of [model, st.provider || '-', String(st.branches || 0), String(st.verified || 0), String(st.doors || 0), String(st.failed || 0)]) {
          tr.append(el('td', '', v));
        }
        tb.append(tr);
      }
      tbl.append(thead, tb);
      wrap.append(tbl);
      sec.append(wrap);
      content.append(sec);
    }

    // Recurring failures
    const fails = Array.isArray(m.recurringFailures) ? m.recurringFailures : [];
    const fSec = el('div', 'lab-meta-sec');
    const fh = el('div', 'lab-meta-sec-head');
    fh.append(icEl('hazard'), el('span', '', t('party.lab.meta.recurringFailures')));
    fSec.append(fh);
    if (fails.length) {
      for (const f of fails) {
        const row = el('div', 'lab-door-row');
        const top = el('div', 'lab-door-top');
        top.append(
          el('b', '', `x${Number(f.count) || 1}`),
          el('span', 'lab-badge door', f.reason || 'error'),
          el('span', 'lab-badge', stageName(f.failedAtStage)),
        );
        if (f.approachTag) top.append(el('span', 'lab-badge', f.approachTag));
        if (f.targetSurface) top.append(el('small', '', f.targetSurface));
        row.append(top);
        if (f.sampleSummary) row.append(el('div', 'lab-door-sum', f.sampleSummary));
        fSec.append(row);
      }
    } else {
      fSec.append(el('div', 'lab-empty', t('party.lab.meta.noFailures')));
    }
    content.append(fSec);
  };

  const render = () => {
    if (!data) {
      content.innerHTML = '';
      content.append(el('div', 'lab-empty', t('party.lab.detail.none')));
      return;
    }
    renderHead(data);
    renderCascade(data);
    renderTabs(data);
    content.innerHTML = '';
    if (activeTab === 'tree') renderTree(data);
    else if (activeTab === 'findings') renderFindings(data);
    else if (activeTab === 'scores') renderScores(data);
    else if (activeTab === 'meta') renderMeta(data);
    else renderDoors(data);
  };

  content.append(el('div', 'lab-empty', t('orch.wl.state.connecting')));
  activeDetail = { overlay, sessionId, get runId() { return runId; }, close, scheduleRefresh };
  refresh();
}
