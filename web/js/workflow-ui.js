// Pipeline workflow UI (Phase 1B + Phase 2B):
//   - parseWorkflowCommand(): parses "/workflow" and "/workflow <id> [objective]"
//   - renderDryRunPreview(): shared inline Dry Run preview (used in /workflow picker & GUILD -> WORKFLOWS)
//   - openWorkflowPicker(): modal to list, Dry Run preview, configure, and launch kind:'pipeline' workflows
//   - createWorkflowRunCard() / updateWorkflowRunCard(): live LOG progress card with review BLOCKER gate,
//     Fix with AI (manual resume only), fromStepId resume, sh_batch retry-failed-jobs-only,
//     truncated output full-fetch, cancel, and OPTIONS -> EXTENSIONS recovery for crunch-sh.
import { api } from './api.js';
import { t } from './i18n.js';

export const STEP_KINDS = {
  cmd: { key: 'wf.kind.cmd', color: 'var(--cyan)', icon: '>' },
  sh_batch: { key: 'wf.kind.sh_batch', color: 'var(--mint)', icon: '∥' },
  sh_probe: { key: 'wf.kind.sh_probe', color: 'var(--mint)', icon: '◎' },
  agent: { key: 'wf.kind.agent', color: 'var(--pink)', icon: '✦' },
  review: { key: 'wf.kind.review', color: 'var(--cyan)', icon: '◈' },
  lab: { key: 'wf.kind.lab', color: 'var(--mint)', icon: '◎' },
  gate: { key: 'wf.kind.gate', color: 'var(--lemon)', icon: '⏸' },
  wait: { key: 'wf.kind.wait', color: 'var(--orange)', icon: '⧗' },
};

const STEP_STATUS_ICON = {
  pending: '○',
  running: '', // CSS spinner
  waiting_gate: '⏸',
  waiting: '⧗',
  done: '✓',
  skipped: '⏭',
  failed: '✗',
  interrupted: '!',
  cancelled: '■',
};

const ACTIVE_STATUSES = new Set(['running', 'waiting_gate', 'waiting']);
const RESUMABLE_STATUSES = new Set(['failed', 'interrupted', 'cancelled']);
const FIXABLE_STATUSES = new Set(['failed', 'interrupted', 'waiting_gate']);
const STEP_DONE_LIKE = new Set(['done', 'failed', 'skipped', 'interrupted']);

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

export function isPipelineWorkflow(wf) {
  if (!wf || typeof wf !== 'object') return false;
  if (wf.kind === 'pipeline') return true;
  if (wf.kind === 'raid') return false;
  return Array.isArray(wf.steps) && !Array.isArray(wf.phases);
}

export function stepKindLabel(kind) {
  const meta = STEP_KINDS[kind];
  return meta ? t(meta.key) : String(kind || '').toUpperCase() || '?';
}

export function workflowRequiresSh(wf) {
  if (!wf || typeof wf !== 'object') return false;
  if (Array.isArray(wf.requires) && wf.requires.includes('crunch-sh')) return true;
  return Array.isArray(wf.steps) && wf.steps.some((s) => s && (s.kind === 'sh_batch' || s.kind === 'sh_probe'));
}

export function stepFlowLabel(step) {
  const label = stepKindLabel(step?.kind);
  if (step?.kind === 'lab') return `${label} · ${step.track || 'audit'}`;
  if (step?.kind === 'review' && step.onBlocker === 'fix') return `${label} ↔ ${stepKindLabel('agent')} ×${step.maxRounds || 3}`;
  return label;
}

export function pipelineFlowText(wf) {
  const steps = wf && Array.isArray(wf.steps) ? wf.steps : [];
  return steps.map(stepFlowLabel).join(' → ');
}

export function pipelineFlowStrip(wf) {
  const wrap = el('div', 'wfr-flow');
  const steps = wf && Array.isArray(wf.steps) ? wf.steps : [];
  steps.forEach((s, i) => {
    if (i) wrap.append(el('span', 'wfr-flow-arrow', '→'));
    const chip = el('span', `wfr-kind k-${s && s.kind ? s.kind : 'cmd'}`, stepFlowLabel(s));
    if (s && s.title) chip.title = s.title;
    wrap.append(chip);
  });
  return wrap;
}

export function parseWorkflowCommand(text) {
  const m = /^\s*\/workflow(?:\s+([^\s]+)(?:\s+([\s\S]*))?)?\s*$/i.exec(String(text || ''));
  if (!m) return null;
  return {
    workflowId: (m[1] || '').trim(),
    objective: (m[2] || '').trim(),
  };
}

function fmtDuration(ms) {
  const v = Math.max(0, Math.round(Number(ms) || 0));
  if (v < 1000) return `${v}ms`;
  const sec = Math.floor(v / 1000);
  if (sec < 60) return `${(v / 1000).toFixed(sec < 10 ? 1 : 0)}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${String(rem).padStart(2, '0')}s`;
}

function labContractText(c) {
  const ev = c.evaluator || {};
  return [
    `${t('wf.lab.track')} · ${c.track} · ${c.destructivePolicy}`,
    ...(c.adopt ? [t('wf.lab.adopt')] : []),
    ...(c.seedFrom ? [`${t('wf.lab.fromStep')} · ${c.seedFrom.stepId} · ${c.seedFrom.labRunId} · ${c.seedFrom.branchId} · ${c.seedFrom.files.join(', ')}`]
      : c.fromStep ? [`${t('wf.lab.fromStep')} · ${c.fromStep}`] : []),
    `${t('wf.lab.test')} · ${ev.test || '—'}`,
    `${t('wf.lab.bench')} · ${ev.bench || '—'} (${ev.better || 'lower'})`,
    `${t('wf.lab.paths')} · ${c.allowedPaths?.join(', ') || '—'}`,
    `${t('wf.lab.immutable')} · ${c.immutablePaths?.join(', ') || '—'}`,
    `${t('wf.lab.models')} · ${c.models?.join(', ') || t('wf.review.autoModel')}`,
    t('wf.lab.limits', {
      gen: c.maxGenerations, width: c.branchWidth, total: c.maxTotalBranches, stop: c.stagnationLimit,
      time: c.timeLimitMin > 0 ? t('orch.lab.minutes', { n: c.timeLimitMin }) : t('orch.lab.noLimit'),
    }),
    t('wf.lab.scoring', { runs: ev.runs ?? 3, sec: ev.timeoutSec ?? 120, gain: ev.minGain ?? 0.01 }),
    c.searchAllowed ? t('wf.lab.search') : t('wf.lab.noSearch'),
    `${t('wf.lab.goal')} · ${c.goal}`,
  ].join('\n');
}

// ── Shared inline Dry Run preview widget ───────────────────────────────
export function renderDryRunPreview(preview, { onOpenExtensions = null, onClose = null } = {}) {
  const box = el('div', 'wfp-preview-box');
  if (!preview || typeof preview !== 'object') {
    box.append(el('div', 'sp-note', t('wf.preview.empty')));
    return box;
  }

  const head = el('div', 'wfp-prev-head');
  const left = el('div', 'wfp-prev-head-l');
  left.append(el('b', '', t('wf.preview.title')));
  if (preview.workflow && preview.workflow.draft) {
    left.append(el('span', 'wfp-prev-tag draft', t('wf.preview.draft')));
  }
  if (preview.permission) {
    left.append(el('span', 'wfp-prev-tag', t('wf.preview.perm', { perm: preview.permission })));
  }
  head.append(left);
  if (onClose) {
    const closeBtn = el('button', 'chip mini', t('wf.preview.hide'));
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', onClose);
    head.append(closeBtn);
  }
  box.append(head);

  const warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
  if (warnings.length) {
    const warnBox = el('div', 'wfp-prev-warns');
    warnBox.append(el('b', '', t('wf.preview.warnings')));
    for (const w of warnings) warnBox.append(el('div', 'wfp-prev-warn-line', `! ${w}`));
    const needsSh = preview.workflow && Array.isArray(preview.workflow.requires) && preview.workflow.requires.includes('crunch-sh');
    if (needsSh && preview.shAvailable === false && onOpenExtensions) {
      const extBtn = el('button', 'chip mini wfr-ext-btn', t('wf.act.installSh'));
      extBtn.type = 'button';
      extBtn.addEventListener('click', onOpenExtensions);
      warnBox.append(extBtn);
    }
    box.append(warnBox);
  }

  const steps = Array.isArray(preview.steps) ? preview.steps : [];
  if (!steps.length) {
    box.append(el('div', 'sp-note', t('wf.preview.empty')));
    return box;
  }

  const list = el('div', 'wfp-prev-steps');
  steps.forEach((st, idx) => {
    const row = el('div', `wfp-prev-step${st.blockedReason ? ' blocked' : ''}`);
    row.dataset.stepId = st.id || '';

    const line = el('div', 'wfp-prev-line');
    line.append(
      el('span', 'wfp-prev-n', `${idx + 1}.`),
      el('span', `wfr-kind k-${st.kind || 'cmd'}`, stepKindLabel(st.kind)),
      el('b', '', st.title || st.id),
      el('code', 'wfp-id', st.id || ''),
    );

    if (st.kind === 'sh_batch' && st.mode) {
      const mk = `wf.batch.mode.${st.mode}`;
      line.append(el('span', 'wfp-prev-tag', t(mk) === mk ? st.mode : t(mk)));
    }
    if (st.kind === 'agent') {
      if (st.modelRef) line.append(el('span', 'wfp-prev-tag', t('wf.review.model', { model: st.modelRef })));
      if (st.effectivePermission) line.append(el('span', 'wfp-prev-tag', t('wf.preview.perm', { perm: st.effectivePermission })));
    }
    if (st.kind === 'review') {
      const modelTxt = st.modelRef
        ? `${t('wf.review.model', { model: st.modelRef })}${st.autoModel ? ` (${t('wf.review.autoModel')})` : ''}`
        : `${t('wf.review.model', { model: t('wf.review.autoModel') })}`;
      line.append(el('span', 'wfp-prev-tag', modelTxt));
      if (st.sameProvider) line.append(el('span', 'wfp-prev-tag warn', t('wf.review.sameProvider')));
      if (st.onBlocker) line.append(el('span', 'wfp-prev-tag', t('wf.review.onBlocker', { mode: st.onBlocker })));
      if (st.onBlocker === 'fix') line.append(el('span', 'wfp-prev-tag', t('wf.review.limit', { max: st.maxRounds, fallback: st.onBlockerFallback })));
    }
    if (st.kind === 'lab') {
      if (st.always) line.append(el('span', 'wfp-prev-tag', t('wf.gate.always')));
      if (!st.blockedReason) line.append(el('span', 'wfp-prev-tag', st.willSkipInFull ? t('wf.lab.auto') : t('wf.lab.pause')));
    }
    if (st.kind === 'gate' && st.willSkipInFull) {
      line.append(el('span', 'wfp-prev-tag', t('wf.preview.fullSkip')));
    }
    if (st.blockedReason) {
      line.append(el('span', 'wfp-prev-tag err', t('wf.preview.blocked', { reason: st.blockedReason })));
    }
    row.append(line);

    if (st.kind === 'sh_batch' && Array.isArray(st.jobs) && st.jobs.length) {
      const jobsPre = st.jobs
        .map((j) => `${j.id ? `[${j.id}] ` : ''}${j.resolvedCmd || ''}${Array.isArray(j.after) && j.after.length ? `  (after: ${j.after.join(', ')})` : ''}`)
        .join('\n');
      row.append(el('pre', 'wfp-prev-code', jobsPre));
    } else if (st.kind === 'lab') {
      row.append(el('pre', 'wfp-prev-code', labContractText(st)));
    } else if (st.resolvedCmd) {
      row.append(el('pre', 'wfp-prev-code', st.resolvedCmd));
    } else if (st.resolvedPrompt) {
      row.append(el('pre', 'wfp-prev-code', st.resolvedPrompt));
      if (st.onBlocker === 'fix') {
        row.append(el('pre', 'wfp-prev-code', `${t('wf.review.fixPrompt')} · ${st.fixModelRef || t('wf.review.autoModel')} · ${st.fixPermission}\n${st.fixPrompt}`));
      }
    } else if (st.kind === 'wait') {
      const waitTxt =
        st.waitKind === 'timer'
          ? t('wf.note.timerWaiting', { sec: st.seconds || 0 })
          : `CI${st.ref ? ` · ref=${st.ref}` : ''}${st.workflow ? ` · workflow=${st.workflow}` : ''}`;
      row.append(el('div', 'wfp-prev-meta', waitTxt));
    }

    list.append(row);
  });

  box.append(list);
  return box;
}

// Single shared 1-second timer for active pipeline cards' elapsed clock
const LIVE_CARDS = new Set();
let liveTimer = 0;

function tickLiveCards() {
  const now = Date.now();
  for (const card of LIVE_CARDS) {
    const st = card._wfState;
    if (!card.isConnected || !st || !ACTIVE_STATUSES.has(st.status)) {
      LIVE_CARDS.delete(card);
      continue;
    }
    const durEl = card.querySelector('.wfr-dur');
    if (durEl && st.startedAt) durEl.textContent = fmtDuration(now - st.startedAt);
  }
  if (!LIVE_CARDS.size && liveTimer) {
    clearInterval(liveTimer);
    liveTimer = 0;
  }
}

function trackLiveCard(card) {
  const st = card._wfState;
  if (st && ACTIVE_STATUSES.has(st.status)) {
    LIVE_CARDS.add(card);
    if (!liveTimer) liveTimer = setInterval(tickLiveCards, 1000);
  } else {
    LIVE_CARDS.delete(card);
  }
}

function runIdOf(data) {
  return String((data && (data.id || data.runId)) || '');
}

function normalizeState(prev, patch) {
  const p = patch || {};
  const base = prev || {
    id: runIdOf(p),
    workflowId: '',
    workflowTitle: '',
    status: 'running',
    currentStepId: null,
    startedAt: p.startedAt || p.t || Date.now(),
    endedAt: null,
    durationMs: null,
    error: null,
    errorCode: null,
    requiredExtension: null,
    pendingGate: null,
    steps: [],
  };

  const mergeStep = (old, s) => {
    const hasOut = Object.prototype.hasOwnProperty.call(s, 'out');
    const nextStatus = s.status || old.status || 'pending';
    // Clear stale output/result fields when a step is reset to pending or restarted into running (e.g. resumed from another tab).
    if (nextStatus === 'pending' || (nextStatus === 'running' && old.status !== 'running')) {
      return {
        ...(old.id !== undefined ? { id: old.id } : {}),
        ...(old.title !== undefined ? { title: old.title } : {}),
        ...(old.kind !== undefined ? { kind: old.kind } : {}),
        ...s,
        status: nextStatus,
        out: hasOut ? s.out : '',
        outTruncated: hasOut ? !!s.outTruncated : false,
        outLoaded: false,
      };
    }
    const isTrunc = hasOut ? !!s.outTruncated : !!old.outTruncated;
    const loadedNow = hasOut && STEP_DONE_LIKE.has(nextStatus) && !s.outTruncated;
    const keepLoaded = !hasOut && old.outLoaded && old.status === nextStatus;
    return {
      ...old,
      ...s,
      ...(hasOut ? { out: s.out, outTruncated: isTrunc } : old.out !== undefined ? { out: old.out, outTruncated: !!old.outTruncated } : {}),
      outLoaded: loadedNow || !!keepLoaded,
    };
  };

  const prevStepsById = new Map((base.steps || []).map((s) => [s.id, s]));
  let nextSteps = base.steps || [];

  if (Array.isArray(p.steps) && p.steps.length) {
    nextSteps = p.steps.map((s) => mergeStep(prevStepsById.get(s.id) || {}, s));
  } else if (p.step && p.step.id) {
    const idx = nextSteps.findIndex((s) => s.id === p.step.id);
    if (idx >= 0) {
      nextSteps = nextSteps.slice();
      nextSteps[idx] = mergeStep(nextSteps[idx], p.step);
    } else {
      nextSteps = [...nextSteps, mergeStep({}, p.step)];
    }
  }

  const nextStatus = p.status || base.status || 'running';
  const isTerminal = !ACTIVE_STATUSES.has(nextStatus);
  const endedAt = p.endedAt != null ? p.endedAt : isTerminal ? base.endedAt || p.t || Date.now() : null;
  const startedAt = p.startedAt || base.startedAt || Date.now();
  const durationMs = p.durationMs != null ? p.durationMs : endedAt ? Math.max(0, endedAt - startedAt) : base.durationMs;

  const pendingGate =
    nextStatus === 'waiting_gate'
      ? p.pendingGate !== undefined
        ? p.pendingGate
        : base.pendingGate
      : null;

  return {
    ...base,
    id: runIdOf(p) || base.id,
    workflowId: p.workflowId || base.workflowId,
    workflowTitle: p.workflowTitle || base.workflowTitle || p.workflowId || base.workflowId || 'Workflow',
    status: nextStatus,
    currentStepId: p.currentStepId !== undefined ? p.currentStepId : base.currentStepId,
    startedAt,
    endedAt,
    durationMs,
    error: p.error !== undefined ? p.error : isTerminal ? base.error : null,
    errorCode: p.errorCode !== undefined ? p.errorCode : isTerminal ? base.errorCode : null,
    requiredExtension: p.requiredExtension !== undefined ? p.requiredExtension : isTerminal ? base.requiredExtension : null,
    pendingGate,
    steps: nextSteps,
  };
}

function stepNoteText(step) {
  if (!step) return '';
  if (step.status === 'skipped' && (step.note === 'FULL ACCESS' || /FULL ACCESS/i.test(step.summary || ''))) {
    return t('wf.note.fullAccess');
  }
  if (step.status === 'waiting' && step.wait) {
    if (step.wait.waitKind === 'timer') {
      return t('wf.note.timerWaiting', { sec: step.wait.seconds || 0 });
    }
    const runs = Array.isArray(step.wait.runs) ? step.wait.runs : [];
    if (runs.length) {
      const done = runs.filter((r) => r.status === 'completed').length;
      return t('wf.note.ciRuns', { done, total: runs.length });
    }
    return t('wf.note.ciWaiting');
  }
  if (step.kind === 'gate' && step.status === 'done') {
    if (step.summary && step.summary.startsWith('chosen: ')) {
      return t('wf.note.chosen', { choice: step.summary.slice('chosen: '.length) });
    }
    if (step.note && step.note !== 'approved') return step.note;
    return t('wf.note.approved');
  }
  if (step.status === 'failed' && step.errorCode === 'crunch_sh_required') return t('wf.err.shRequired');
  if (step.status === 'failed' && step.error) return step.error;
  if (step.summary && step.summary !== 'ok' && step.summary !== 'done') return step.summary;
  if (step.note) return step.note;
  return '';
}

function runNeedsCrunchSh(st) {
  if (!st) return false;
  if (st.errorCode === 'crunch_sh_required' || st.requiredExtension === 'crunch-sh') return true;
  return (st.steps || []).some((s) => s && (s.errorCode === 'crunch_sh_required' || s.requiredExtension === 'crunch-sh'));
}

function defaultResumeStepId(st) {
  const steps = st.steps || [];
  const stopped = steps.find((s) => (s.status === 'failed' && s.continueOnFail !== true) || s.status === 'interrupted' || s.status === 'cancelled');
  if (stopped) return stopped.id;
  if (st.currentStepId && steps.some((s) => s.id === st.currentStepId)) return st.currentStepId;
  return steps[0] ? steps[0].id : '';
}

function batchCanRetryFailedOnly(step) {
  if (!step || step.kind !== 'sh_batch' || !Array.isArray(step.jobs) || !step.jobs.length) return false;
  const hasOk = step.jobs.some((j) => j && j.ok === true);
  const hasBad = step.jobs.some((j) => j && j.ok !== true);
  return hasOk && hasBad;
}

function renderWorkflowRunCard(card) {
  const st = card._wfState;
  const opts = card._wfOpts || {};
  const ui = card._wfUi;

  // Preserve in-progress user input inside gate note before redrawing
  const prevNote = card.querySelector('.wfr-gate-note');
  if (prevNote) ui.gateNote = prevNote.value;
  const hadFocusOnNote = prevNote && document.activeElement === prevNote;
  const selStart = hadFocusOnNote ? prevNote.selectionStart : null;
  const selEnd = hadFocusOnNote ? prevNote.selectionEnd : null;

  card.dataset.runId = st.id;
  card.dataset.status = st.status;
  card.className = `wf-run-card st-${st.status}`;

  // ── Header ──
  const head = el('div', 'wfr-head');
  const headLeft = el('div', 'wfr-head-left');
  headLeft.append(
    el('span', 'wfr-badge-pipe', t('wf.badge.pipeline')),
    el('b', 'wfr-title', st.workflowTitle || st.workflowId || 'Workflow'),
  );
  const headRight = el('div', 'wfr-head-right');
  const statusKey = `wf.status.${st.status}`;
  const statusBadge = el('span', `wfr-status st-${st.status}`, t(statusKey) === statusKey ? st.status : t(statusKey));
  const durMs = ACTIVE_STATUSES.has(st.status) ? Math.max(0, Date.now() - (st.startedAt || Date.now())) : st.durationMs || 0;
  const durEl = el('span', 'wfr-dur', fmtDuration(durMs));
  headRight.append(statusBadge, durEl);
  head.append(headLeft, headRight);

  // Helper to invoke Fix with AI (starts ONE normal turn, NEVER auto-resumes)
  const triggerFixWithAi = async (stepId, noteText, btnEl) => {
    if (ui.busy) return;
    ui.busy = true;
    ui.actionErr = '';
    ui.fixNotice = '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = t('wf.act.fixing');
    }
    try {
      await api('POST', `/api/workflow-runs/${encodeURIComponent(st.id)}/fix-with-ai`, {
        ...(stepId ? { stepId } : {}),
        ...(noteText ? { note: noteText } : {}),
      });
      ui.busy = false;
      ui.fixNotice = t('wf.act.fixStarted');
      renderWorkflowRunCard(card);
      if (opts.sfx && opts.sfx.tick) opts.sfx.tick();
    } catch (err) {
      ui.busy = false;
      ui.actionErr = String((err && err.message) || err);
      renderWorkflowRunCard(card);
      if (opts.sfx && opts.sfx.deny) opts.sfx.deny();
    }
  };

  // ── Steps ──
  const stepsWrap = el('div', 'wfr-steps');
  let activeGateStep = null;
  for (const step of st.steps || []) {
    if (step.status === 'waiting_gate' && step.gate) activeGateStep = step;
    const row = el('div', `wfr-step st-${step.status || 'pending'}`);
    row.dataset.stepId = step.id;

    const line = el('div', 'wfr-step-line');
    const ico = el('span', 'wfr-step-ico');
    if (step.status === 'running') {
      ico.append(el('i', 'spin'));
    } else {
      ico.textContent = STEP_STATUS_ICON[step.status] || '○';
    }
    const kindChip = el('span', `wfr-kind k-${step.kind || 'cmd'}`, stepKindLabel(step.kind));
    const titleEl = el('span', 'wfr-step-title', step.title || step.id);
    line.append(ico, kindChip, titleEl);

    // Review verdict, model, and review session #seq chips
    if (step.verdict) {
      const vk = String(step.verdict).toLowerCase();
      const vKey = `wf.verdict.${vk}`;
      line.append(el('span', `wfr-verdict v-${vk}`, t(vKey) === vKey ? vk.toUpperCase() : t(vKey)));
    }
    if (step.roundsUsed) line.append(el('span', 'wfr-meta-chip', t('wf.review.round', { n: step.roundsUsed })));
    if (step.reviewModelRef) {
      line.append(el('span', 'wfr-meta-chip', step.reviewModelRef));
    }
    if (step.reviewSessionSeq != null) {
      line.append(el('span', 'wfr-meta-chip seq', t('wf.review.session', { seq: step.reviewSessionSeq })));
    }

    if (step.durationMs != null && !ACTIVE_STATUSES.has(step.status)) {
      line.append(el('span', 'wfr-step-dur', fmtDuration(step.durationMs)));
    }
    row.append(line);

    const note = stepNoteText(step);
    if (note) {
      const noteEl = el('div', `wfr-step-note${step.status === 'failed' ? ' err-txt' : ''}`, note);
      row.append(noteEl);
    }

    // sh_batch sub-jobs summary chips (ok / failed / skipped / reused)
    if (Array.isArray(step.jobs) && step.jobs.length) {
      const jobsEl = el('div', 'wfr-jobs');
      for (const j of step.jobs) {
        const cls = j.reused ? 'reused' : j.skipped ? 'skipped' : j.ok ? 'ok' : 'bad';
        const badge = j.reused
          ? t('wf.batch.job.reused')
          : j.skipped
            ? t('wf.batch.job.skipped')
            : j.ok
              ? t('wf.batch.job.ok')
              : `${t('wf.batch.job.fail')}${j.exitCode != null ? ` (${j.exitCode})` : ''}`;
        const jEl = el('span', `wfr-job ${cls}`, `${j.id || 'job'} · ${badge}`);
        if (j.out) jEl.title = String(j.out).slice(0, 400);
        jobsEl.append(jEl);
      }
      row.append(jobsEl);
    }

    // CI wait runs list
    if (step.wait && step.wait.waitKind === 'ci' && Array.isArray(step.wait.runs) && step.wait.runs.length) {
      const ciEl = el('div', 'wfr-jobs');
      for (const r of step.wait.runs) {
        const cls = r.status !== 'completed' ? 'run' : r.conclusion === 'success' ? 'ok' : 'bad';
        ciEl.append(el('span', `wfr-job ${cls}`, `${r.name || 'CI'}: ${r.conclusion || r.status || 'pending'}`));
      }
      row.append(ciEl);
    }

    // Collapsible output preview (available when output exists or step finished non-gate)
    const hasOutStr = typeof step.out === 'string' && step.out.trim().length > 0;
    const canFetchOut = !step.outLoaded && step.kind !== 'gate' && step.errorCode !== 'crunch_sh_required' && ['done', 'failed', 'interrupted'].includes(step.status);
    if (hasOutStr || canFetchOut) {
      const det = document.createElement('details');
      det.className = 'wfr-out';
      if (ui.openOutputs.has(step.id)) det.open = true;
      det.append(el('summary', '', t('wf.out.toggle')));
      const pre = el('pre', 'wfr-out-pre', hasOutStr ? step.out : t('wf.out.loading'));
      det.append(pre);

      if (step.outTruncated) {
        const truncBar = el('div', 'wfr-out-trunc');
        truncBar.append(el('span', '', t('wf.out.truncated')));
        const fullBtn = el('button', 'chip mini wfr-out-full-btn', t('wf.out.showFull'));
        fullBtn.type = 'button';
        fullBtn.addEventListener('click', async () => {
          fullBtn.disabled = true;
          fullBtn.textContent = t('wf.out.loadingFull');
          ui.openOutputs.add(step.id);
          try {
            const res = await api('GET', `/api/workflow-runs/${encodeURIComponent(st.id)}`);
            if (res && res.run) updateWorkflowRunCard(card, res.run);
          } catch {
            fullBtn.disabled = false;
            fullBtn.textContent = t('wf.out.showFull');
          }
        });
        truncBar.append(fullBtn);
        det.append(truncBar);
      }

      det.addEventListener('toggle', async () => {
        if (det.open) ui.openOutputs.add(step.id);
        else ui.openOutputs.delete(step.id);
        if (det.open && !step.outLoaded && !hasOutStr && st.id) {
          try {
            const res = await api('GET', `/api/workflow-runs/${encodeURIComponent(st.id)}`);
            if (res && res.run) {
              updateWorkflowRunCard(card, res.run);
            }
          } catch {
            pre.textContent = step.out || t('wf.out.empty');
          }
        }
      });
      row.append(det);
    }

    stepsWrap.append(row);
  }

  const children = [head, stepsWrap];

  // ── Inline Gate UI (status === 'waiting_gate', supports normal gate & review BLOCKER gate) ──
  const gate = st.status === 'waiting_gate' ? st.pendingGate || (activeGateStep && activeGateStep.gate) || null : null;
  if (gate) {
    const isReviewGate = gate.kind === 'review';
    const gateStepId = gate.stepId || (activeGateStep && activeGateStep.id) || st.currentStepId || null;
    const gateBox = el('div', `wfr-gate${isReviewGate ? ' is-review' : ''}`);
    const gHead = el('div', 'wfr-gate-head');
    const gateTitle = gate.kind === 'lab' ? t('wf.lab.contract') : t(isReviewGate ? 'wf.gate.reviewTitle' : 'wf.gate.title');
    gHead.append(el('b', '', `⏸ ${gateTitle}`));
    if (isReviewGate) {
      gHead.append(el('span', 'wfr-verdict v-blocker', t('wf.verdict.blocker')));
      if (gate.reviewSessionSeq != null) {
        gHead.append(el('span', 'wfr-meta-chip seq', t('wf.review.session', { seq: gate.reviewSessionSeq })));
      }
    } else if (gate.always) {
      gHead.append(el('span', 'wfr-tag-warn', t('wf.gate.always')));
    }
    gateBox.append(gHead);

    if (isReviewGate && gate.verdictMissing) {
      gateBox.append(el('div', 'wfr-gate-warn', t('wf.verdict.missingNote')));
    }

    if (gate.kind === 'lab' && gate.contract) {
      gateBox.append(el('pre', 'wfr-gate-findings', labContractText(gate.contract)));
    } else if (isReviewGate && gate.findings) {
      gateBox.append(el('pre', 'wfr-gate-findings', gate.findings));
    } else if (gate.prompt) {
      gateBox.append(el('div', 'wfr-gate-prompt', gate.prompt));
    }

    const noteIn = el('input', 'wfr-gate-note');
    noteIn.type = 'text';
    noteIn.placeholder = t('wf.gate.notePh');
    noteIn.value = ui.gateNote || '';
    noteIn.addEventListener('input', () => {
      ui.gateNote = noteIn.value;
    });
    gateBox.append(noteIn);

    const errLine = el('div', 'wfr-action-err');
    errLine.hidden = !ui.actionErr;
    errLine.textContent = ui.actionErr || '';

    const acts = el('div', 'wfr-gate-acts');
    const sendGate = async (payload) => {
      if (ui.busy) return;
      ui.busy = true;
      ui.actionErr = '';
      ui.fixNotice = '';
      for (const b of acts.querySelectorAll('button')) b.disabled = true;
      try {
        const res = await api('POST', `/api/workflow-runs/${encodeURIComponent(st.id)}/gate`, payload);
        ui.gateNote = '';
        ui.busy = false;
        if (res && res.run) updateWorkflowRunCard(card, res.run);
        if (opts.sfx && opts.sfx.tick) opts.sfx.tick();
      } catch (err) {
        ui.busy = false;
        ui.actionErr = String((err && err.message) || err);
        renderWorkflowRunCard(card);
        if (opts.sfx && opts.sfx.deny) opts.sfx.deny();
      }
    };

    if (gate.mode === 'choice' && Array.isArray(gate.options) && gate.options.length) {
      for (const opt of gate.options) {
        const b = el('button', 'chip wfr-gate-btn wfr-gate-choice', opt);
        b.type = 'button';
        b.dataset.choice = opt;
        b.disabled = ui.busy;
        b.addEventListener('click', () => sendGate({ decision: 'approve', choice: opt, note: noteIn.value.trim() }));
        acts.append(b);
      }
    } else {
      const okBtn = el('button', 'chip wfr-gate-btn wfr-gate-approve', ui.busy ? t('wf.gate.sending') : t('wf.gate.approve'));
      okBtn.type = 'button';
      okBtn.disabled = ui.busy;
      okBtn.addEventListener('click', () => sendGate({ decision: 'approve', note: noteIn.value.trim() }));
      acts.append(okBtn);
    }

    if (isReviewGate) {
      const fixBtn = el('button', 'chip wfr-fix-btn', t('wf.act.fixWithAi'));
      fixBtn.type = 'button';
      fixBtn.disabled = ui.busy;
      fixBtn.addEventListener('click', () => triggerFixWithAi(gateStepId, noteIn.value.trim(), fixBtn));
      acts.append(fixBtn);
    }

    const cancelBtn = el('button', 'chip wfr-gate-btn wfr-gate-cancel', t('wf.gate.cancel'));
    cancelBtn.type = 'button';
    cancelBtn.disabled = ui.busy;
    cancelBtn.addEventListener('click', () => sendGate({ decision: 'cancel', note: noteIn.value.trim() }));
    acts.append(cancelBtn);

    gateBox.append(acts, errLine);
    if (ui.fixNotice) gateBox.append(el('div', 'wfr-fix-notice', ui.fixNotice));
    children.push(gateBox);
  }

  // ── Footer controls & error banners ──
  const foot = el('div', 'wfr-foot');
  const needsSh = runNeedsCrunchSh(st);

  if (st.error && !(st.steps || []).some((s) => s.error === st.error)) {
    children.push(el('div', 'wfr-run-err', st.error));
  }

  if (needsSh && RESUMABLE_STATUSES.has(st.status)) {
    const shBtn = el('button', 'chip wfr-ext-btn', t('wf.act.installSh'));
    shBtn.type = 'button';
    shBtn.addEventListener('click', () => {
      if (opts.onOpenExtensions) opts.onOpenExtensions();
    });
    foot.append(shBtn);
  }

  if (RESUMABLE_STATUSES.has(st.status)) {
    const allSteps = st.steps || [];
    // Mirror server resume guard: only allow resuming from passed steps up to the first unfinished step (maxIdx).
    const isStepPassed = (s) => s.status === 'done' || s.status === 'skipped' || (s.status === 'failed' && s.continueOnFail === true);
    const firstNotDone = allSteps.findIndex((s) => !isStepPassed(s));
    const maxIdx = firstNotDone >= 0 ? firstNotDone : Math.max(0, allSteps.length - 1);
    const resumableSteps = allSteps.slice(0, maxIdx + 1);
    const defId = defaultResumeStepId(st);
    const fallbackId = (resumableSteps.find((s) => s.id === defId) || resumableSteps[resumableSteps.length - 1] || {}).id || '';
    if (!ui.resumeFromId || !resumableSteps.some((s) => s.id === ui.resumeFromId)) {
      ui.resumeFromId = fallbackId;
    }

    const runResume = async (fromStepId, retryFailedJobsOnly, btnEl) => {
      if (ui.busy) return;
      ui.busy = true;
      ui.actionErr = '';
      ui.fixNotice = '';
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = t('wf.act.resuming');
      }
      try {
        const res = await api('POST', `/api/workflow-runs/${encodeURIComponent(st.id)}/resume`, {
          ...(fromStepId ? { fromStepId } : {}),
          ...(retryFailedJobsOnly ? { retryFailedJobsOnly: true } : {}),
        });
        ui.busy = false;
        if (res && res.run) updateWorkflowRunCard(card, res.run);
        if (opts.sfx && opts.sfx.tick) opts.sfx.tick();
      } catch (err) {
        ui.busy = false;
        ui.actionErr = String((err && err.message) || err);
        renderWorkflowRunCard(card);
        if (opts.sfx && opts.sfx.deny) opts.sfx.deny();
      }
    };

    const resumeRow = el('div', 'wfr-resume-row');
    if (resumableSteps.length > 1) {
      const sel = el('select', 'wfr-resume-select');
      sel.setAttribute('aria-label', t('wf.act.resumeFrom'));
      resumableSteps.forEach((s, i) => {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = `${i + 1}. ${s.title || s.id}`;
        if (s.id === ui.resumeFromId) opt.selected = true;
        sel.append(opt);
      });
      sel.addEventListener('change', () => {
        ui.resumeFromId = sel.value;
        renderWorkflowRunCard(card);
      });
      resumeRow.append(sel);
    }

    const selectedStep = resumableSteps.find((s) => s.id === ui.resumeFromId) || resumableSteps.find((s) => s.id === fallbackId);
    const resumeLabel = selectedStep && selectedStep.title ? t('wf.act.resumeStep', { step: selectedStep.title }) : t('wf.act.resume');
    const resumeBtn = el('button', 'chip wfr-resume-btn', ui.busy ? t('wf.act.resuming') : `↻ ${resumeLabel}`);
    resumeBtn.type = 'button';
    resumeBtn.disabled = ui.busy;
    resumeBtn.addEventListener('click', () => runResume(ui.resumeFromId || fallbackId, false, resumeBtn));
    resumeRow.append(resumeBtn);

    if (batchCanRetryFailedOnly(selectedStep)) {
      const retryBtn = el('button', 'chip wfr-retry-jobs-btn', `↻ ${t('wf.act.retryFailedJobs')}`);
      retryBtn.type = 'button';
      retryBtn.disabled = ui.busy;
      retryBtn.addEventListener('click', () => runResume(selectedStep.id, true, retryBtn));
      resumeRow.append(retryBtn);
    }

    if (FIXABLE_STATUSES.has(st.status) && !gate) {
      const fixBtn = el('button', 'chip wfr-fix-btn', t('wf.act.fixWithAi'));
      fixBtn.type = 'button';
      fixBtn.disabled = ui.busy;
      fixBtn.addEventListener('click', () => triggerFixWithAi(selectedStep ? selectedStep.id : null, '', fixBtn));
      resumeRow.append(fixBtn);
    }

    foot.append(resumeRow);
  }

  if (st.status === 'running' || st.status === 'waiting') {
    const cancelBtn = el('button', 'chip mini wfr-cancel-btn', ui.busy ? t('wf.act.cancelling') : `■ ${t('wf.act.cancel')}`);
    cancelBtn.type = 'button';
    cancelBtn.disabled = ui.busy;
    cancelBtn.addEventListener('click', async () => {
      if (ui.busy) return;
      ui.busy = true;
      ui.actionErr = '';
      cancelBtn.disabled = true;
      cancelBtn.textContent = t('wf.act.cancelling');
      try {
        const res = await api('POST', `/api/workflow-runs/${encodeURIComponent(st.id)}/cancel`, {});
        ui.busy = false;
        if (res && res.run) updateWorkflowRunCard(card, res.run);
        if (opts.sfx && opts.sfx.tick) opts.sfx.tick();
      } catch (err) {
        ui.busy = false;
        ui.actionErr = String((err && err.message) || err);
        renderWorkflowRunCard(card);
      }
    });
    foot.append(cancelBtn);
  }

  if (ui.fixNotice && !gate) {
    foot.append(el('div', 'wfr-fix-notice', ui.fixNotice));
  }
  if (ui.actionErr && !gate) {
    foot.append(el('div', 'wfr-action-err', ui.actionErr));
  }

  if (foot.childNodes.length) children.push(foot);

  card.replaceChildren(...children);
  trackLiveCard(card);

  // Restore focus on gate note input if user was typing when an update arrived
  if (hadFocusOnNote) {
    const nextNote = card.querySelector('.wfr-gate-note');
    if (nextNote) {
      nextNote.focus();
      if (selStart != null) nextNote.setSelectionRange(selStart, selEnd);
    }
  }
}

export function createWorkflowRunCard(initialData, opts = {}) {
  const card = el('div', 'wf-run-card');
  card._wfState = normalizeState(null, initialData);
  card._wfOpts = opts;
  card._wfUi = { gateNote: '', openOutputs: new Set(), busy: false, actionErr: '', fixNotice: '', resumeFromId: '' };
  renderWorkflowRunCard(card);
  return card;
}

export function updateWorkflowRunCard(card, patch) {
  if (!card || !card._wfState) return;
  card._wfState = normalizeState(card._wfState, patch);
  renderWorkflowRunCard(card);
}

// ── /workflow picker & launch modal ────────────────────────────────────
function findPipelineById(list, queryId) {
  const q = String(queryId || '').trim().toLowerCase();
  if (!q) return null;
  return (
    list.find((w) => String(w.id || '').toLowerCase() === q) ||
    list.find((w) => String(w.id || '').toLowerCase() === `project:${q}`) ||
    list.find((w) => String(w.id || '').replace(/^project:/i, '').toLowerCase() === q) ||
    null
  );
}

function defaultInputsOf(wf) {
  const defaults = {};
  for (const inp of (wf && wf.inputs) || []) {
    if (inp.default != null && inp.default !== '') defaults[inp.key] = String(inp.default);
  }
  return defaults;
}

export async function openWorkflowPicker({
  sessionId,
  workspace = '',
  workflowId = '',
  objective = '',
  forceModal = false,
  onOpenExtensions = null,
  onStarted = null,
  toast = null,
  sfx = null,
} = {}) {
  if (!sessionId) {
    if (toast) toast(t('wf.err.noSession'));
    return;
  }

  const wsQuery = workspace ? `?workspace=${encodeURIComponent(workspace)}` : '';

  // Fast path: `/workflow <id> [objective]` launches directly when all required inputs are satisfied
  // and crunch-sh is available (or not required).
  if (workflowId && !forceModal) {
    let data;
    try {
      data = await api('GET', `/api/orchestrator/workflows${wsQuery}`);
    } catch (err) {
      if (toast) toast(t('wf.err.startFailed', { error: err.message }));
      return;
    }
    const pipelines = ((data && data.workflows) || []).filter(isPipelineWorkflow);
    const shAvailable = data ? data.shAvailable !== false : true;
    const hit = findPipelineById(pipelines, workflowId);
    if (!hit) {
      if (toast) toast(t('wf.err.notFound', { id: workflowId }));
      return openWorkflowPicker({ sessionId, workspace, workflowId: '', objective, forceModal: true, onOpenExtensions, onStarted, toast, sfx });
    }
    const missingReq = (hit.inputs || []).some((inp) => inp.required && !(inp.default != null && String(inp.default).trim()));
    const shBlocked = workflowRequiresSh(hit) && !shAvailable;
    if (!missingReq && !shBlocked) {
      try {
        const res = await api('POST', `/api/sessions/${encodeURIComponent(sessionId)}/workflow-run`, {
          workflowId: hit.id,
          objective,
          inputs: defaultInputsOf(hit),
        });
        if (sfx && sfx.tick) sfx.tick();
        if (onStarted && res && res.run) onStarted(res.run);
        return;
      } catch (err) {
        if (toast) toast(t('wf.err.startFailed', { error: err.message }));
        return;
      }
    }
    return renderPickerModal({
      sessionId,
      workspace,
      initialData: { workflows: pipelines, shAvailable },
      selectedWorkflow: hit,
      objective,
      onOpenExtensions,
      onStarted,
      sfx,
    });
  }

  return renderPickerModal({
    sessionId,
    workspace,
    initialData: null,
    selectedWorkflowId: workflowId,
    objective,
    onOpenExtensions,
    onStarted,
    sfx,
  });
}

async function renderPickerModal({
  sessionId,
  workspace,
  initialData = null,
  selectedWorkflow = null,
  selectedWorkflowId = '',
  objective = '',
  onOpenExtensions = null,
  onStarted = null,
  sfx = null,
}) {
  document.querySelectorAll('.wf-picker-modal').forEach((n) => n.remove());

  const ov = el('div', 'sp-modal wf-picker-modal');
  const box = el('div', 'sp-box wf-picker-box');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', t('wf.picker.title'));

  const head = el('div', 'sp-box-head');
  head.append(el('b', '', 'WORKFLOW'), el('span', '', t('wf.picker.title')));
  const body = el('div', 'sp-box-body');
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

  const openExt = () => {
    close();
    if (onOpenExtensions) onOpenExtensions();
  };

  const setCloseOnly = (label = t('wf.picker.close')) => {
    const b = el('button', 'chip', label);
    b.type = 'button';
    b.addEventListener('click', close);
    acts.replaceChildren(b);
  };

  let pipelines = [];
  let shAvailable = true;

  if (initialData) {
    pipelines = initialData.workflows;
    shAvailable = initialData.shAvailable;
  } else {
    body.replaceChildren(el('p', 'sp-note', t('wf.picker.loading')));
    setCloseOnly(t('wf.picker.cancel'));
    try {
      const wsQuery = workspace ? `?workspace=${encodeURIComponent(workspace)}` : '';
      const data = await api('GET', `/api/orchestrator/workflows${wsQuery}`);
      pipelines = ((data && data.workflows) || []).filter(isPipelineWorkflow);
      shAvailable = data ? data.shAvailable !== false : true;
    } catch (err) {
      body.replaceChildren(el('p', 'sp-err', String((err && err.message) || err)));
      setCloseOnly();
      return;
    }
  }

  const startRun = async (wf, objText, inputValues, errEl, btnEl) => {
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = '';
    }
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = t('wf.picker.running');
    }
    try {
      const res = await api('POST', `/api/sessions/${encodeURIComponent(sessionId)}/workflow-run`, {
        workflowId: wf.id,
        objective: objText,
        inputs: inputValues,
      });
      if (sfx && sfx.tick) sfx.tick();
      close();
      if (onStarted && res && res.run) onStarted(res.run);
    } catch (err) {
      if (sfx && sfx.deny) sfx.deny();
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = `▶ ${t('wf.picker.run')}`;
      }
      if (errEl) {
        errEl.textContent = String((err && err.message) || err);
        errEl.hidden = false;
      }
    }
  };

  const runDryPreview = async (wf, objText, inputValues, slotEl, errEl, btnEl) => {
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = '';
    }
    if (btnEl) btnEl.disabled = true;
    slotEl.hidden = false;
    slotEl.replaceChildren(el('p', 'sp-note', t('wf.preview.loading')));
    try {
      const res = await api('POST', `/api/sessions/${encodeURIComponent(sessionId)}/workflow-run`, {
        dryRun: true,
        workflowId: wf.id,
        objective: objText,
        inputs: inputValues,
      });
      slotEl.replaceChildren(
        renderDryRunPreview(res && res.preview, {
          onOpenExtensions: openExt,
          onClose: () => {
            slotEl.hidden = true;
            slotEl.replaceChildren();
          },
        }),
      );
      if (sfx && sfx.tick) sfx.tick();
    } catch (err) {
      slotEl.hidden = true;
      slotEl.replaceChildren();
      if (errEl) {
        errEl.textContent = String((err && err.message) || err);
        errEl.hidden = false;
      }
    } finally {
      if (btnEl) btnEl.disabled = false;
    }
  };

  const showForm = (wf, allowBack) => {
    body.replaceChildren();
    if (allowBack && pipelines.length > 1) {
      const back = el('button', 'chip mini rw-back', t('wf.picker.back'));
      back.type = 'button';
      back.addEventListener('click', showList);
      body.append(back);
    }

    const titleRow = el('div', 'wfp-detail-head');
    titleRow.append(
      el('b', 'wfp-detail-title', wf.title || wf.id),
      el('code', 'wfp-id', wf.id),
      el('span', 'wfr-badge-pipe', t('wf.badge.pipeline')),
    );
    const needsSh = workflowRequiresSh(wf);
    if (needsSh) titleRow.append(el('span', `wfr-badge-sh${shAvailable ? '' : ' missing'}`, t('wf.badge.sh')));
    body.append(titleRow);

    if (wf.description) body.append(el('p', 'wfp-desc', wf.description));
    body.append(pipelineFlowStrip(wf));

    if (needsSh && !shAvailable) {
      const warn = el('div', 'wfp-sh-warn');
      warn.append(el('span', '', t('wf.err.shRequired')));
      const extBtn = el('button', 'chip mini wfr-ext-btn', t('wf.act.installSh'));
      extBtn.type = 'button';
      extBtn.addEventListener('click', openExt);
      warn.append(extBtn);
      body.append(warn);
    }

    const inputEls = new Map();
    if (Array.isArray(wf.inputs) && wf.inputs.length) {
      const sec = el('div', 'wfp-sec');
      sec.append(el('div', 'wfp-sec-title', t('wf.picker.inputs')));
      for (const def of wf.inputs) {
        const field = el('label', 'wfp-field');
        const lab = el('span', 'wfp-label');
        lab.append(document.createTextNode(def.label || def.key));
        if (def.required) lab.append(el('em', 'wfp-req', t('wf.picker.required')));
        const inp = el('input', 'wfp-input');
        inp.type = 'text';
        inp.name = def.key;
        inp.value = def.default != null ? String(def.default) : '';
        inp.placeholder = def.key;
        field.append(lab, inp);
        sec.append(field);
        inputEls.set(def.key, { def, inp });
      }
      body.append(sec);
    }

    const objField = el('label', 'wfp-field');
    objField.append(el('span', 'wfp-label', t('wf.picker.objective')));
    const objInp = el('input', 'wfp-input');
    objInp.type = 'text';
    objInp.value = objective || '';
    objInp.placeholder = t('wf.picker.objectivePh');
    objField.append(objInp);
    body.append(objField);

    const previewSlot = el('div', 'wfp-preview-slot');
    previewSlot.hidden = true;
    body.append(previewSlot);

    const errEl = el('p', 'sp-err');
    errEl.hidden = true;
    body.append(errEl);

    const collectValues = () => {
      const vals = {};
      for (const [k, { inp }] of inputEls) vals[k] = inp.value;
      return vals;
    };

    const prevBtn = el('button', 'chip wfp-dryrun-btn', t('wf.preview.btn'));
    prevBtn.type = 'button';
    prevBtn.addEventListener('click', () => runDryPreview(wf, objInp.value.trim(), collectValues(), previewSlot, errEl, prevBtn));

    const runBtn = el('button', 'chip sp-go wfp-run-go', `▶ ${t('wf.picker.run')}`);
    runBtn.type = 'button';
    const cancelBtn = el('button', 'chip', t('wf.picker.cancel'));
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', close);

    runBtn.addEventListener('click', () => {
      const vals = {};
      for (const [k, { def, inp }] of inputEls) {
        const v = inp.value.trim();
        if (def.required && !v) {
          errEl.textContent = t('wf.picker.missingRequired', { key: def.label || k });
          errEl.hidden = false;
          inp.focus();
          return;
        }
        vals[k] = inp.value;
      }
      startRun(wf, objInp.value.trim(), vals, errEl, runBtn);
    });

    acts.replaceChildren(prevBtn, runBtn, cancelBtn);
    runBtn.focus();
  };

  const showList = () => {
    body.replaceChildren();
    if (!pipelines.length) {
      body.append(el('p', 'sp-note', t('wf.picker.empty')));
      setCloseOnly();
      return;
    }

    const anyNeedsSh = pipelines.some(workflowRequiresSh);
    if (anyNeedsSh && !shAvailable) {
      const warn = el('div', 'wfp-sh-warn');
      warn.append(el('span', '', t('wf.picker.shMissingBanner')));
      const extBtn = el('button', 'chip mini wfr-ext-btn', t('wf.act.installSh'));
      extBtn.type = 'button';
      extBtn.addEventListener('click', openExt);
      warn.append(extBtn);
      body.append(warn);
    }

    const errEl = el('p', 'sp-err');
    errEl.hidden = true;
    body.append(errEl);

    const list = el('div', 'wfp-list');
    for (const wf of pipelines) {
      const card = el('div', 'wfp-item');
      card.dataset.workflowId = wf.id;

      const top = el('div', 'wfp-item-top');
      top.append(
        el('b', 'wfp-item-title', wf.title || wf.id),
        el('code', 'wfp-id', wf.id),
        el('span', 'wfr-badge-pipe', t('wf.badge.pipeline')),
      );
      const needsSh = workflowRequiresSh(wf);
      if (needsSh) {
        top.append(el('span', `wfr-badge-sh${shAvailable ? '' : ' missing'}`, t('wf.badge.sh')));
      }
      top.append(el('span', 'wfp-src', wf.source === 'project' ? t('wf.picker.sourceProject') : t('wf.picker.sourceGlobal')));
      card.append(top);

      if (wf.description) card.append(el('div', 'wfp-desc', wf.description));
      card.append(pipelineFlowStrip(wf));

      const previewSlot = el('div', 'wfp-preview-slot');
      previewSlot.hidden = true;

      const rowActs = el('div', 'wfp-item-acts');
      const hasInputs = Array.isArray(wf.inputs) && wf.inputs.length > 0;
      const runBtn = el('button', 'chip mini sp-go wfp-item-run', hasInputs ? t('wf.picker.configure') : `▶ ${t('wf.picker.run')}`);
      runBtn.type = 'button';
      runBtn.addEventListener('click', () => {
        if (hasInputs || (needsSh && !shAvailable)) {
          showForm(wf, true);
        } else {
          startRun(wf, objective, {}, errEl, runBtn);
        }
      });
      rowActs.append(runBtn);

      if (hasInputs) {
        const quickDisabled = (wf.inputs || []).some((x) => x.required && !(x.default != null && String(x.default).trim()));
        if (!quickDisabled) {
          const quickBtn = el('button', 'chip mini wfp-item-quick', `▶ ${t('wf.picker.run')}`);
          quickBtn.type = 'button';
          quickBtn.addEventListener('click', () => {
            startRun(wf, objective, defaultInputsOf(wf), errEl, quickBtn);
          });
          rowActs.append(quickBtn);
        }
      }

      const prevBtn = el('button', 'chip mini wfp-dryrun-btn', t('wf.preview.btn'));
      prevBtn.type = 'button';
      prevBtn.addEventListener('click', () => {
        runDryPreview(wf, objective, defaultInputsOf(wf), previewSlot, errEl, prevBtn);
      });
      rowActs.append(prevBtn);

      card.append(rowActs, previewSlot);
      list.append(card);
    }
    body.append(list);
    setCloseOnly(t('wf.picker.cancel'));
  };

  const target = selectedWorkflow || (selectedWorkflowId ? findPipelineById(pipelines, selectedWorkflowId) : null);
  if (target) showForm(target, true);
  else showList();
}
