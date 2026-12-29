// Headless browser E2E verification for Workflow v2 Phase 1B + Phase 2B (UI):
//   node scripts/workflow-ui-test.mjs [--port 3957] [--out <scratch-dir>]
// Verifies against an isolated mock test server (never port 3939):
//   1. "/" slash menu shows /workflow; picker shows project:dev-ship + inline Dry Run preview.
//   2. Direct "/workflow <id> [objective]" launches a pipeline; confirm & choice gates complete;
//      reload restores exact card with zero duplicates; .wf-run-card stays visible when work-folded.
//   3. A10 outTruncated: >4000 char output is truncated on list restore and expands to full text on click.
//   4. Failed step shows fromStepId selector + Fix with AI (starts 1 normal turn, NO auto-resume) + Resume.
//   5. Real review step pauses on BLOCKER gate (verdictMissing) with findings, #seq, Fix with AI & Approve.
//   6. sh_batch failed run renders ok/bad/skipped job badges and "Retry failed jobs only" button
//      posting retryFailedJobsOnly:true to /resume.
//   7. crunch_sh_required failure opens OPTIONS -> EXTENSIONS.
//   8. GUILD -> WORKFLOWS Visual Pipeline Editor: step add/reorder/sh_batch/review editing,
//      A15 unsaved dirty run guard, Draft Dry Run preview, A16 JSON->Form parse-error protection & sync,
//      and zero regression on RAID workflows.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { keeper, request, portAnswers, startServer, DAILY_PORT } from './lib/testserver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LANG_KEY = 'adhd-herness:lang';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let port = 3957;
let outDir = '';
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--port' && process.argv[i + 1]) port = Number(process.argv[++i]);
  else if (a === '--out' && process.argv[i + 1]) outDir = path.resolve(process.argv[++i]);
}
if (port === DAILY_PORT) {
  console.error('Refusing port 3939');
  process.exit(2);
}

let passed = 0;
let failed = 0;
const check = (ok, label) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
};

const keep = keeper({ log: (...a) => console.error(...a) });
const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-wf-ui-'));
keep.dirs.add(world);
if (outDir) fs.mkdirSync(outDir, { recursive: true });

let browser = null;

async function shot(page, name) {
  if (!outDir) return;
  await page.shot(path.join(outDir, name));
}

async function waitUntil(page, expr, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await page.eval(expr);
    if (val) return val;
    await sleep(120);
  }
  return null;
}

try {
  while (port === DAILY_PORT || (await portAnswers(port))) port++;
  const server = await startServer({
    root: ROOT,
    world,
    port,
    keep,
    env: {
      CRUNCH_KERNEL_FETCH: 'off',
      CRUNCH_USAGE_AUTO: 'off',
      CRUNCH_UPDATE_CHECK: 'off',
    },
  });
  const base = `http://127.0.0.1:${port}`;

  // Disable crunch-sh via settings so shAvailable === false and sh_batch deterministically yields crunch_sh_required
  await request(port, 'PUT', '/api/settings', { crunchSh: false });

  // Populate project workflows inside the isolated workspace
  const wfDir = path.join(server.ws, '.crunch-code', 'workflows');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, '.crunch-code', 'workflows', 'dev-ship.json'), path.join(wfDir, 'dev-ship.json'));

  const markerFile = path.join(server.ws, '.resume-ok.flag');

  fs.writeFileSync(
    path.join(wfDir, 'ui-gates.json'),
    JSON.stringify(
      {
        v: 1,
        kind: 'pipeline',
        id: 'ui-gates',
        title: 'UI Gate Flow',
        description: 'Verify confirm gate, choice gate, and output preview.',
        steps: [
          { id: 'prep', title: 'Prepare payload', kind: 'cmd', cmd: 'node -e "console.log(\'prep-ready\')"' },
          { id: 'confirm_go', title: 'Confirm release', kind: 'gate', mode: 'confirm', always: true, prompt: 'Proceed with {{objective}}?' },
          { id: 'pick_env', title: 'Choose environment', kind: 'gate', mode: 'choice', always: true, prompt: 'Select target environment', options: ['Staging', 'Production'] },
          { id: 'finish', title: 'Print selection', kind: 'cmd', cmd: 'node -e "console.log(\'DEPLOYED:\' + process.argv[1])" {{steps.pick_env.out}}' },
        ],
      },
      null,
      2,
    ),
  );

  fs.writeFileSync(
    path.join(wfDir, 'ui-big-out.json'),
    JSON.stringify(
      {
        v: 1,
        kind: 'pipeline',
        id: 'ui-big-out',
        title: 'Big Output Check',
        description: 'Outputs > 4500 chars to verify A10 truncation and full expansion.',
        steps: [
          {
            id: 'big',
            title: 'Emit >5000 chars',
            kind: 'cmd',
            cmd: 'node -e "for(let i=0;i<90;i++)console.log(\'line-\'+String(i).padStart(2,\'0\')+\':\'+\'x\'.repeat(55));console.log(\'__FULL_TAIL_OK__\')"',
          },
        ],
      },
      null,
      2,
    ),
  );

  fs.writeFileSync(
    path.join(wfDir, 'ui-fail-resume.json'),
    JSON.stringify(
      {
        v: 1,
        kind: 'pipeline',
        id: 'ui-fail-resume',
        title: 'Fail & Resume Check',
        description: 'Fails on step 2 until marker exists, then succeeds on resume.',
        steps: [
          { id: 'first', title: 'Initial check', kind: 'cmd', cmd: 'node -e "console.log(\'step-1-ok\')"' },
          {
            id: 'flaky',
            title: 'Verify marker',
            kind: 'cmd',
            cmd: 'node -e "const fs=require(\'fs\'); if(!fs.existsSync(\'.resume-ok.flag\')){console.error(\'marker missing\'); process.exit(1);} console.log(\'marker-ok\');"',
          },
          { id: 'done', title: 'Wrap up', kind: 'cmd', cmd: 'node -e "console.log(\'resumed-done\')"' },
        ],
      },
      null,
      2,
    ),
  );

  fs.writeFileSync(
    path.join(wfDir, 'ui-review-gate.json'),
    JSON.stringify(
      {
        v: 1,
        kind: 'pipeline',
        id: 'ui-review-gate',
        title: 'Audit Review Pipeline',
        description: 'Runs an independent review step that pauses at BLOCKER gate when VERDICT is missing.',
        steps: [
          { id: 'audit', title: 'Audit diff', kind: 'review', prompt: 'Inspect recent changes and report findings.', onBlocker: 'gate', timeoutSec: 60 },
          { id: 'after', title: 'Finish release', kind: 'cmd', cmd: 'node -e "console.log(\'post-review-ok\')"' },
        ],
      },
      null,
      2,
    ),
  );

  fs.writeFileSync(
    path.join(wfDir, 'ui-sh-need.json'),
    JSON.stringify(
      {
        v: 1,
        kind: 'pipeline',
        id: 'ui-sh-need',
        title: 'Crunch Sh Check',
        description: 'Requires crunch-sh via sh_batch.',
        steps: [
          {
            id: 'batch',
            title: 'Parallel check',
            kind: 'sh_batch',
            mode: 'allSettled',
            jobs: [{ id: 'a', cmd: 'echo hi' }],
          },
        ],
      },
      null,
      2,
    ),
  );

  fs.writeFileSync(path.join(wfDir, 'ui-lab.json'), JSON.stringify({
    kind: 'pipeline', title: 'Local LAB',
    steps: [{ id: 'experiment', kind: 'lab', always: true, goal: 'Check baseline', track: 'optimize',
      evaluator: { bench: 'node score.js' }, scope: { allowedPaths: ['src'] }, timeLimitMin: 19 }],
  }));
  const ses = await request(port, 'POST', '/api/sessions', {
    title: 'Workflow UI E2E',
    workspace: server.ws,
    modelRef: 'mock/mock-agent',
    permission: 'full',
  });
  check(!!(ses && ses.id), `created test session (${ses && ses.id})`);

  const wfApi = await request(port, 'GET', `/api/orchestrator/workflows?workspace=${encodeURIComponent(server.ws)}`);
  check(
    wfApi && wfApi.shAvailable === false && Array.isArray(wfApi.workflows) && wfApi.workflows.some((w) => w.id === 'project:dev-ship' && w.kind === 'pipeline'),
    'GET /api/orchestrator/workflows returns shAvailable:false and project:dev-ship (kind:pipeline)',
  );

  browser = await launchBrowser({ group: true });
  if (!browser) throw new Error('No Chrome/Edge/Chromium found');
  keep.track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');

  const page = await browser.page({ width: 1280, height: 900 });

  await page.go(`${base}/api/config`);
  await sleep(200);
  await page.eval(`localStorage.setItem(${JSON.stringify(LANG_KEY)}, 'ja'); true`);
  await page.go(`${base}/#${ses.id}`);
  await waitUntil(page, `!!document.querySelector('#sessions .stab.on') && !!document.querySelector('.msg.sys.empty-hint')`, 8000);
  await sleep(200);

  // ── 1. "/" slash menu shows /workflow + picker Dry Run preview ────────
  await page.eval(`(() => {
    const inp = document.getElementById('input');
    inp.focus();
    inp.value = '/';
    inp.setSelectionRange(1, 1);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const slashHasWf = await waitUntil(
    page,
    `(() => {
      const m = document.querySelector('.slash-menu');
      if (!m || m.hidden) return false;
      return [...m.querySelectorAll('.sl-row b')].some((b) => b.textContent.trim() === '/workflow');
    })()`,
    5000,
  );
  check(!!slashHasWf, 'typing "/" shows /workflow in .slash-menu');
  await shot(page, '01-slash-menu.png');

  await page.eval(`(() => {
    const rows = [...document.querySelectorAll('.slash-menu .sl-row')];
    const wfRow = rows.find((r) => r.querySelector('b')?.textContent.trim() === '/workflow');
    if (wfRow) wfRow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return !!wfRow;
  })()`);
  const pickerInfo = await waitUntil(
    page,
    `(() => {
      const modal = document.querySelector('.wf-picker-modal');
      if (!modal) return null;
      const dev = modal.querySelector('[data-workflow-id="project:dev-ship"]');
      if (!dev) return null;
      return {
        hasPipeBadge: !!dev.querySelector('.wfr-badge-pipe'),
        hasShBadge: !!dev.querySelector('.wfr-badge-sh'),
        hasExtBtn: !!modal.querySelector('.wfr-ext-btn'),
        hasDryRunBtn: !!dev.querySelector('.wfp-dryrun-btn'),
        flow: [...dev.querySelectorAll('.wfr-kind')].map((x) => x.textContent.trim()).join(' -> '),
      };
    })()`,
    6000,
  );
  check(
    !!(pickerInfo && pickerInfo.hasPipeBadge && pickerInfo.hasShBadge && pickerInfo.hasExtBtn && pickerInfo.hasDryRunBtn && pickerInfo.flow.includes('SH BATCH')),
    `picker shows project:dev-ship with PIPELINE + crunch-sh badges, Dry Run button, and Extensions CTA`,
  );

  // Trigger inline Dry Run preview inside /workflow picker
  await page.eval(`document.querySelector('.wf-picker-modal [data-workflow-id="project:dev-ship"] .wfp-dryrun-btn')?.click(); true`);
  const pickerDry = await waitUntil(
    page,
    `(() => {
      const box = document.querySelector('.wf-picker-modal [data-workflow-id="project:dev-ship"] .wfp-preview-box');
      if (!box) return null;
      return {
        steps: box.querySelectorAll('.wfp-prev-step').length,
        hasWarns: box.querySelectorAll('.wfp-prev-warn-line').length > 0,
        text: box.textContent || '',
      };
    })()`,
    6000,
  );
  check(
    !!(pickerDry && pickerDry.steps === 5 && pickerDry.hasWarns && pickerDry.text.includes('allSettled')),
    `picker Dry Run preview expands 5 steps with sh_batch mode and warnings`,
  );
  await shot(page, '02-picker-dryrun.png');

  await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await sleep(150);

  // ── 2. Direct "/workflow ui-gates Ship UI" + confirm & choice gates ───
  await page.eval(`(() => {
    const inp = document.getElementById('input');
    inp.value = '/workflow ui-gates Ship UI';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btn-send').click();
    return true;
  })()`);

  const gate1 = await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-status="waiting_gate"]');
      if (!c) return null;
      return {
        runId: c.dataset.runId,
        prompt: c.querySelector('.wfr-gate-prompt')?.textContent || '',
        hasApprove: !!c.querySelector('.wfr-gate-approve'),
        hasCancel: !!c.querySelector('.wfr-gate-cancel'),
        hasNote: !!c.querySelector('.wfr-gate-note'),
        hasFixBtn: !!c.querySelector('.wfr-gate .wfr-fix-btn'),
        step1Done: c.querySelector('[data-step-id="prep"]')?.classList.contains('st-done'),
      };
    })()`,
    10000,
  );
  check(
    !!(gate1 && gate1.runId && gate1.hasApprove && gate1.hasCancel && gate1.hasNote && !gate1.hasFixBtn && gate1.step1Done && gate1.prompt.includes('Ship UI')),
    `direct /workflow launched run (${gate1?.runId}) and stopped at confirm gate with objective (no Fix-with-AI button)`,
  );
  await shot(page, '03-log-gate-confirm.png');

  await page.eval(`(() => {
    const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(gate1.runId)}]');
    const note = c.querySelector('.wfr-gate-note');
    note.value = 'LGTM from UI';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    c.querySelector('.wfr-gate-approve').click();
    return true;
  })()`);

  const gate2 = await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(gate1.runId)}]');
      if (!c || c.dataset.status !== 'waiting_gate') return null;
      const choices = [...c.querySelectorAll('.wfr-gate-choice')].map((b) => b.dataset.choice);
      if (choices.length < 2) return null;
      return {
        choices,
        hasFixBtn: !!c.querySelector('.wfr-gate .wfr-fix-btn'),
        step2Done: c.querySelector('[data-step-id="confirm_go"]')?.classList.contains('st-done'),
      };
    })()`,
    8000,
  );
  check(
    !!(gate2 && gate2.step2Done && !gate2.hasFixBtn && gate2.choices.includes('Staging') && gate2.choices.includes('Production')),
    `confirm gate approved and advanced to choice gate (${gate2?.choices?.join(', ')}) without Fix-with-AI button`,
  );

  await page.eval(`(() => {
    const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(gate1.runId)}]');
    const btn = [...c.querySelectorAll('.wfr-gate-choice')].find((b) => b.dataset.choice === 'Staging');
    if (btn) btn.click();
    return !!btn;
  })()`);

  const doneGateRun = await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(gate1.runId)}]');
      return c && c.dataset.status === 'completed' ? c.querySelectorAll('.wfr-step.st-done').length : null;
    })()`,
    10000,
  );
  check(doneGateRun === 4, `choice gate completed all 4 steps (${doneGateRun})`);

  // ── 3. A10 outTruncated: >4000 char output expands via "Show full output" ──
  const bigStart = await request(port, 'POST', `/api/sessions/${ses.id}/workflow-run`, { workflowId: 'project:ui-big-out' });
  await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(bigStart.run.id)}]');
      return c && c.dataset.status === 'completed';
    })()`,
    10000,
  );

  // Reload page (via about:blank so Chrome performs a real full document reload) so GET /api/workflow-runs?sessionId=... restores both runs with outTruncated:true
  await page.go('about:blank');
  await page.go(`${base}/#${ses.id}`);
  const afterReload = await waitUntil(
    page,
    `(() => {
      const gCards = document.querySelectorAll('.wf-run-card[data-run-id=${JSON.stringify(gate1.runId)}]');
      const bCard = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(bigStart.run.id)}]');
      if (!gCards.length || !bCard) return null;
      return {
        gateCount: gCards.length,
        gateStatus: gCards[0].dataset.status,
        hasFullBtn: !!bCard.querySelector('.wfr-out-full-btn'),
        preLenBefore: (bCard.querySelector('.wfr-out-pre')?.textContent || '').length,
        preHasTailBefore: (bCard.querySelector('.wfr-out-pre')?.textContent || '').includes('__FULL_TAIL_OK__'),
      };
    })()`,
    10000,
  );
  check(
    !!(afterReload && afterReload.gateCount === 1 && afterReload.gateStatus === 'completed'),
    `page reload restores exact card with zero duplicates (count=${afterReload?.gateCount})`,
  );
  check(
    !!(afterReload && afterReload.hasFullBtn && !afterReload.preHasTailBefore),
    `A10: restored >4000-char step shows truncated output (len=${afterReload?.preLenBefore}) + "Show full output" button`,
  );

  // Open details and click "Show full output"
  await page.eval(`(() => {
    const bCard = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(bigStart.run.id)}]');
    const det = bCard.querySelector('details.wfr-out');
    if (det) det.open = true;
    bCard.querySelector('.wfr-out-full-btn')?.click();
    return true;
  })()`);
  const fullExpanded = await waitUntil(
    page,
    `(() => {
      const bCard = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(bigStart.run.id)}]');
      const pre = bCard?.querySelector('.wfr-out-pre')?.textContent || '';
      return pre.includes('__FULL_TAIL_OK__') && !bCard.querySelector('.wfr-out-full-btn');
    })()`,
    6000,
  );
  check(!!fullExpanded, 'A10: clicking "Show full output" fetches full untruncated text from GET /api/workflow-runs/:runId');
  await page.eval(`document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(bigStart.run.id)}]')?.scrollIntoView({ block: 'end' }); true`);
  await sleep(100);
  await shot(page, '04-log-full-output.png');

  // Verify fold exclusion CSS rule in real computed styles
  const foldStayVisible = await page.eval(`(() => {
    const wrap = document.createElement('div');
    wrap.className = 'msg ai work-folded';
    wrap.innerHTML = '<div class="blocks"><div class="tool">hidden</div><div class="wf-run-card" data-run-id="fold-test">visible</div></div>';
    document.body.appendChild(wrap);
    const toolDisp = getComputedStyle(wrap.querySelector('.tool')).display;
    const cardDisp = getComputedStyle(wrap.querySelector('.wf-run-card')).display;
    wrap.remove();
    return { toolDisp, cardDisp };
  })()`);
  check(
    foldStayVisible.toolDisp === 'none' && foldStayVisible.cardDisp !== 'none',
    `work-folded hides .tool (${foldStayVisible.toolDisp}) while keeping .wf-run-card visible (${foldStayVisible.cardDisp})`,
  );

  // ── 4. Failed step -> Fix with AI (no auto-resume!) -> fromStepId select + Resume ──
  await page.eval(`(() => {
    const inp = document.getElementById('input');
    inp.value = '/workflow ui-fail-resume';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btn-send').click();
    return true;
  })()`);
  const failRun = await waitUntil(
    page,
    `(() => {
      const cards = [...document.querySelectorAll('.wf-run-card[data-status="failed"]')];
      const hit = cards.find((c) => c.querySelector('[data-step-id="flaky"].st-failed'));
      if (!hit) return null;
      const sel = hit.querySelector('.wfr-resume-select');
      return {
        runId: hit.dataset.runId,
        hasResume: !!hit.querySelector('.wfr-resume-btn'),
        hasFixBtn: !!hit.querySelector('.wfr-fix-btn'),
        selVal: sel ? sel.value : '',
        selCount: sel ? sel.options.length : 0,
        selVals: sel ? [...sel.options].map((o) => o.value) : [],
      };
    })()`,
    10000,
  );
  check(
    !!(
      failRun &&
      failRun.hasResume &&
      failRun.hasFixBtn &&
      failRun.selVal === 'flaky' &&
      failRun.selCount === 2 &&
      failRun.selVals.join(',') === 'first,flaky'
    ),
    `failed step caps fromStepId select at first unfinished step (default=${failRun?.selVal}, opts=${failRun?.selVals?.join(',')}) with Resume and Fix with AI`,
  );

  // Click Fix with AI: starts ONE normal chat turn and does NOT auto-resume the workflow
  await page.eval(`(() => {
    const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(failRun.runId)}]');
    c.querySelector('.wfr-fix-btn').click();
    return true;
  })()`);
  const fixNoticeOk = await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(failRun.runId)}]');
      return !!(c && c.querySelector('.wfr-fix-notice'));
    })()`,
    6000,
  );
  check(!!fixNoticeOk, 'clicking "Fix with AI" starts one normal turn and displays no-auto-resume notice');

  // Verify normal chat turn started (live run or completed turn) and workflow stayed "failed" (NO auto-resume)
  let sesAfterFix = null;
  const fixDeadline = Date.now() + 5000;
  while (Date.now() < fixDeadline) {
    sesAfterFix = await request(port, 'GET', `/api/sessions/${ses.id}`);
    if (sesAfterFix && (sesAfterFix.run || (sesAfterFix.turns || []).length >= 1)) break;
    await sleep(150);
  }
  await sleep(400);
  const runAfterFix = await request(port, 'GET', `/api/workflow-runs/${failRun.runId}`);
  const turnStarted = !!(sesAfterFix && (sesAfterFix.run || (sesAfterFix.turns || []).length >= 1));
  check(
    !!(runAfterFix && runAfterFix.run && runAfterFix.run.status === 'failed' && turnStarted),
    `Fix with AI started normal turn (live=${!!sesAfterFix?.run}, turns=${sesAfterFix?.turns?.length || 0}) without auto-resuming workflow (status=${runAfterFix?.run?.status})`,
  );
  await page.eval(`document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(failRun.runId)}]')?.scrollIntoView({ block: 'start' }); true`);
  await sleep(150);
  await shot(page, '05-log-fix-with-ai.png');
  // Stop mock turn cleanly so mock-agent's scripted celebration does not overlay subsequent screenshots
  if (sesAfterFix && sesAfterFix.run) {
    await request(port, 'POST', `/api/sessions/${ses.id}/abort`, {});
    const stopDeadline = Date.now() + 5000;
    while (Date.now() < stopDeadline) {
      const sNow = await request(port, 'GET', `/api/sessions/${ses.id}`);
      if (!sNow || !sNow.run) break;
      await sleep(150);
    }
  }

  // Select step 1 ("first") in fromStepId dropdown, create marker, and click Resume
  fs.writeFileSync(markerFile, 'ok\n');
  await waitUntil(
    page,
    `!!document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(failRun.runId)}] .wfr-resume-select')`,
    6000,
  );
  await page.eval(`(() => {
    const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(failRun.runId)}]');
    const sel = c.querySelector('.wfr-resume-select');
    sel.value = 'first';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    c.querySelector('.wfr-resume-btn').click();
    return true;
  })()`);
  const resumedOk = await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(failRun.runId)}]');
      return c && c.dataset.status === 'completed' && c.querySelectorAll('.wfr-step.st-done').length === 3;
    })()`,
    10000,
  );
  check(!!resumedOk, 'selecting fromStepId and clicking Resume recovers failed pipeline run to completed');

  // ── 5. Real review step BLOCKER gate (verdictMissing) + approve ───────
  const revStart = await request(port, 'POST', `/api/sessions/${ses.id}/workflow-run`, { workflowId: 'project:ui-review-gate' });
  const revGate = await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(revStart.run.id)}]');
      if (!c || c.dataset.status !== 'waiting_gate') return null;
      return {
        hasReviewChip: !!c.querySelector('.wfr-kind.k-review'),
        hasBlockerBadge: !!c.querySelector('.wfr-verdict.v-blocker'),
        hasSeqChip: !!c.querySelector('.wfr-meta-chip.seq'),
        hasFindings: !!c.querySelector('.wfr-gate-findings'),
        hasMissingWarn: !!c.querySelector('.wfr-gate-warn'),
        hasFixBtn: !!c.querySelector('.wfr-gate .wfr-fix-btn'),
        hasApproveBtn: !!c.querySelector('.wfr-gate .wfr-gate-approve'),
      };
    })()`,
    12000,
  );
  check(
    !!(
      revGate &&
      revGate.hasReviewChip &&
      revGate.hasBlockerBadge &&
      revGate.hasSeqChip &&
      revGate.hasFindings &&
      revGate.hasMissingWarn &&
      revGate.hasFixBtn &&
      revGate.hasApproveBtn
    ),
    `review step BLOCKER gate renders REVIEW chip, BLOCKER verdict, #seq, findings, missing-verdict notice, and Fix/Approve controls`,
  );
  await sleep(300);
  await page.eval(`document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(revStart.run.id)}]')?.scrollIntoView({ block: 'start' }); true`);
  await sleep(150);
  await shot(page, '06-log-review-blocker-gate.png');

  // Approve the review gate and confirm pipeline completes
  await page.eval(`(() => {
    const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(revStart.run.id)}]');
    c.querySelector('.wfr-gate-approve').click();
    return true;
  })()`);
  const revDone = await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(revStart.run.id)}]');
      return c && c.dataset.status === 'completed';
    })()`,
    10000,
  );
  check(!!revDone, 'approving review BLOCKER gate completes remaining steps');

  const labStart = await request(port, 'POST', `/api/sessions/${ses.id}/workflow-run`, { workflowId: 'project:ui-lab' });
  const labSelector = `.wf-run-card[data-run-id="${labStart.run.id}"]`;
  const labGate = await waitUntil(page, `(() => {
    const c = document.querySelector('${labSelector}');
    const gate = c?.querySelector('.wfr-gate');
    return !!(gate && c.querySelector('.wfr-kind.k-lab') && gate.querySelector('.wfr-gate-approve') &&
      ['Scope Contract', 'Check baseline', 'optimize', 'node score.js', 'src', 'read_only', '19'].every(x => gate.textContent.includes(x)));
  })()`, 12000);
  if (!labGate) {
    const view = await request(port, 'GET', `/api/workflow-runs/${labStart.run.id}`);
    const card = await page.eval(`(() => {
      const c = document.querySelector('${labSelector}');
      const gate = c?.querySelector('.wfr-gate');
      return { status: c?.dataset.status, visible: !!gate, missing: ['Scope Contract', 'Check baseline', 'optimize', 'node score.js', 'src', 'read_only', '19'].filter(x => !gate?.textContent.includes(x)) };
    })()`);
    console.error('LAB gate state', view.run?.status, view.run?.errorCode, JSON.stringify(card));
  }
  check(!!labGate, 'LAB contract card shows scope, goal, evaluator and time limit before starting');
  await request(port, 'POST', `/api/workflow-runs/${labStart.run.id}/gate`, { decision: 'cancel' });

  // ── 6. sh_batch job badges (ok/bad/skipped/reused) & Retry failed jobs only ──
  const batchCardCheck = await page.eval(`(async () => {
    const { createWorkflowRunCard } = await import('/js/workflow-ui.js');
    const calls = [];
    const origFetch = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (String(url).includes('/api/workflow-runs/wr-batch-ui-1/resume')) {
        calls.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null });
        return new Response(
          JSON.stringify({
            run: {
              id: 'wr-batch-ui-1',
              workflowId: 'project:dev-ship',
              workflowTitle: 'Batch Retry UI Check',
              status: 'completed',
              startedAt: Date.now() - 2000,
              endedAt: Date.now(),
              steps: [
                {
                  id: 'checks',
                  title: 'Parallel static checks',
                  kind: 'sh_batch',
                  status: 'done',
                  jobs: [
                    { id: 'syntax', ok: true, exitCode: 0, reused: true },
                    { id: 'i18n', ok: true, exitCode: 0 },
                    { id: 'secrets', ok: true, exitCode: 0 },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return origFetch(url, init);
    };
    try {
      const card = createWorkflowRunCard({
        id: 'wr-batch-ui-1',
        workflowId: 'project:dev-ship',
        workflowTitle: 'Batch Retry UI Check',
        status: 'failed',
        currentStepId: 'checks',
        startedAt: Date.now() - 3000,
        endedAt: Date.now() - 1000,
        steps: [
          {
            id: 'checks',
            title: 'Parallel static checks',
            kind: 'sh_batch',
            status: 'failed',
            error: 'i18n exited 1',
            jobs: [
              { id: 'syntax', ok: true, exitCode: 0 },
              { id: 'i18n', ok: false, exitCode: 1 },
              { id: 'secrets', ok: false, skipped: true },
            ],
          },
        ],
      });
      document.getElementById('transcript').appendChild(card);
      card.scrollIntoView({ block: 'end' });
      const before = {
        hasOk: !!card.querySelector('.wfr-job.ok'),
        hasBad: !!card.querySelector('.wfr-job.bad'),
        hasSkipped: !!card.querySelector('.wfr-job.skipped'),
        hasRetryBtn: !!card.querySelector('.wfr-retry-jobs-btn'),
      };
      return { before, calls };
    } finally {
      window.fetch = origFetch;
    }
  })()`);
  check(
    !!(batchCardCheck && batchCardCheck.before.hasOk && batchCardCheck.before.hasBad && batchCardCheck.before.hasSkipped && batchCardCheck.before.hasRetryBtn),
    'sh_batch failed card renders ok/bad/skipped job badges and "Retry failed jobs only" button',
  );
  await shot(page, '07-log-batch-retry-jobs.png');

  // Click Retry failed jobs only and verify payload + reused badge update
  const retryResult = await page.eval(`(async () => {
    const calls = [];
    const origFetch = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (String(url).includes('/api/workflow-runs/wr-batch-ui-1/resume')) {
        calls.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null });
        return new Response(
          JSON.stringify({
            run: {
              id: 'wr-batch-ui-1',
              workflowId: 'project:dev-ship',
              workflowTitle: 'Batch Retry UI Check',
              status: 'completed',
              startedAt: Date.now() - 2000,
              endedAt: Date.now(),
              steps: [
                {
                  id: 'checks',
                  title: 'Parallel static checks',
                  kind: 'sh_batch',
                  status: 'done',
                  jobs: [
                    { id: 'syntax', ok: true, exitCode: 0, reused: true },
                    { id: 'i18n', ok: true, exitCode: 0 },
                    { id: 'secrets', ok: true, exitCode: 0 },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return origFetch(url, init);
    };
    try {
      const card = document.querySelector('.wf-run-card[data-run-id="wr-batch-ui-1"]');
      card.querySelector('.wfr-retry-jobs-btn').click();
      await new Promise((r) => setTimeout(r, 200));
      const hasReused = !!card.querySelector('.wfr-job.reused');
      const status = card.dataset.status;
      // NIT 2: simulate another tab resuming (step resets to pending without out field) -> stale output/jobs must clear
      const { updateWorkflowRunCard } = await import('/js/workflow-ui.js');
      updateWorkflowRunCard(card, {
        id: 'wr-batch-ui-1',
        status: 'failed',
        steps: [{ id: 'checks', title: 'Parallel static checks', kind: 'sh_batch', status: 'failed', out: 'STALE_OUTPUT_LINE', error: 'old error' }],
      });
      const hadStaleBefore = (card.querySelector('.wfr-out-pre')?.textContent || '').includes('STALE_OUTPUT_LINE');
      updateWorkflowRunCard(card, {
        id: 'wr-batch-ui-1',
        status: 'running',
        currentStepId: 'checks',
        steps: [{ id: 'checks', title: 'Parallel static checks', kind: 'sh_batch', status: 'pending' }],
      });
      const staleClearedAfterReset =
        !card.querySelector('.wfr-out') &&
        !card.querySelector('.wfr-step-err') &&
        !card.querySelector('.wfr-job') &&
        !(card._wfState.steps[0].out || '');
      card.remove();
      return { calls, hasReused, status, hadStaleBefore, staleClearedAfterReset };
    } finally {
      window.fetch = origFetch;
    }
  })()`);
  check(
    !!(
      retryResult &&
      retryResult.calls.length === 1 &&
      retryResult.calls[0].body &&
      retryResult.calls[0].body.fromStepId === 'checks' &&
      retryResult.calls[0].body.retryFailedJobsOnly === true &&
      retryResult.hasReused &&
      retryResult.status === 'completed'
    ),
    'clicking "Retry failed jobs only" sends retryFailedJobsOnly:true and displays REUSED job badge',
  );
  check(
    !!(retryResult && retryResult.hadStaleBefore && retryResult.staleClearedAfterReset),
    'NIT 2: step reset to pending/running (other-tab resume) clears stale step output, error, and job badges',
  );

  // ── 7. crunch_sh_required error card -> OPTIONS -> EXTENSIONS ─────────
  const shStart = await request(port, 'POST', `/api/sessions/${ses.id}/workflow-run`, { workflowId: 'project:ui-sh-need' });
  const shCard = await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(shStart.run.id)}]');
      if (!c || c.dataset.status !== 'failed') return null;
      return { hasExtBtn: !!c.querySelector('.wfr-ext-btn') };
    })()`,
    8000,
  );
  check(!!(shCard && shCard.hasExtBtn), 'crunch_sh_required run renders Install Crunch Sh button');

  await page.eval(`document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(shStart.run.id)}] .wfr-ext-btn').click(); true`);
  const extOpened = await waitUntil(
    page,
    `(() => {
      const opt = document.getElementById('options');
      if (!opt || opt.hidden) return false;
      const tab = opt.querySelector('.opt-tab.on');
      return tab && /EXTENSIONS/i.test(tab.textContent || '');
    })()`,
    5000,
  );
  check(!!extOpened, 'clicking Install Crunch Sh opens OPTIONS -> EXTENSIONS');
  await page.eval(`document.querySelector('#options .opt-close')?.click(); true`);
  await sleep(200);

  // ── 8. GUILD -> WORKFLOWS Visual Pipeline Editor + A15 + A16 + Draft Dry Run ──
  await page.eval(`document.getElementById('btn-guild').click(); true`);
  await waitUntil(page, `!document.getElementById('guild').hidden`, 4000);
  await page.eval(`document.querySelector('.gd-tab[data-id="workflows"]')?.click(); true`);
  await waitUntil(page, `!!document.querySelector('.gd-li[data-wf-id="project:dev-ship"]')`, 6000);

  await page.eval(`document.querySelector('.gd-li[data-wf-id="project:dev-ship"]')?.click(); true`);
  const editorReady = await waitUntil(
    page,
    `(() => {
      const steps = document.querySelectorAll('.gd-pipe-step-ed');
      if (steps.length !== 5) return null;
      return {
        steps: steps.length,
        hasAddStep: !!document.querySelector('.gd-pipe-add-step'),
        hasAddInput: !!document.querySelector('.gd-pipe-add-inp'),
        hasDryRun: !!document.querySelector('.gd-pipe-dryrun-btn'),
        dirtyHidden: !!document.querySelector('.gd-pipe-dirty')?.hidden,
      };
    })()`,
    5000,
  );
  check(
    !!(editorReady && editorReady.steps === 5 && editorReady.hasAddStep && editorReady.hasAddInput && editorReady.hasDryRun && editorReady.dirtyHidden),
    'GUILD -> WORKFLOWS opens Visual Pipeline Editor with 5 editable steps, inputs editor, and Dry Run button',
  );

  // Add a review step, change sh_batch mode to failFast, and reorder the last step up
  await page.eval(`(() => {
    const kindSel = document.querySelector('.gd-pipe-add-kind');
    kindSel.value = 'review';
    kindSel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('.gd-pipe-add-step').click();
    return true;
  })()`);
  const afterAdd = await waitUntil(
    page,
    `(() => {
      const steps = document.querySelectorAll('.gd-pipe-step-ed');
      if (steps.length !== 6) return null;
      const dirty = document.querySelector('.gd-pipe-dirty');
      const runBtn = document.querySelector('.gd-pipe-run');
      return {
        steps: steps.length,
        dirtyVisible: !!(dirty && !dirty.hidden),
        isSaveAndRun: !!(runBtn && runBtn.classList.contains('gd-pipe-save-run')),
      };
    })()`,
    5000,
  );
  check(
    !!(afterAdd && afterAdd.steps === 6 && afterAdd.dirtyVisible && afterAdd.isSaveAndRun),
    'A15: adding review step marks draft dirty, shows unsaved banner, and guards Run as "Save & Run"',
  );

  // Reorder step 6 up by 1 and set step 1 (sh_batch) mode to failFast
  await page.eval(`(() => {
    const step0 = document.querySelector('.gd-pipe-step-ed[data-step-idx="0"]');
    const modeSel = [...step0.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'failFast'));
    if (modeSel) {
      modeSel.value = 'failFast';
      modeSel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const step5 = document.querySelector('.gd-pipe-step-ed[data-step-idx="5"]');
    const upBtn = step5 && step5.querySelector('.gd-phase-tools button');
    if (upBtn) upBtn.click();
    return true;
  })()`);
  await sleep(150);
  const reorderedKind = await page.eval(`document.querySelector('.gd-pipe-step-ed[data-step-idx="4"] .gd-pipe-kind-sel')?.value || ''`);
  check(reorderedKind === 'review', `step reordering moved new review step to index 4 (got ${reorderedKind})`);

  // Run Draft Dry Run preview (unsaved draft!) via POST /api/workflow-runs/preview
  await page.eval(`document.querySelector('.gd-pipe-dryrun-btn')?.click(); true`);
  const draftDry = await waitUntil(
    page,
    `(() => {
      const box = document.querySelector('.gd-pipe-dryrun-out .wfp-preview-box');
      if (!box) return null;
      const txt = box.textContent || '';
      return {
        steps: box.querySelectorAll('.wfp-prev-step').length,
        hasDraftTag: !!box.querySelector('.wfp-prev-tag.draft'),
        hasFailFast: txt.includes('failFast'),
        hasReviewOnBlocker: txt.includes('gate'),
      };
    })()`,
    6000,
  );
  check(
    !!(draftDry && draftDry.steps === 6 && draftDry.hasDraftTag && draftDry.hasFailFast && draftDry.hasReviewOnBlocker),
    'Draft Dry Run preview sends unsaved 6-step draft and renders failFast + review onBlocker + DRAFT tag',
  );
  await shot(page, '08a-guild-visual-editor.png');
  await page.eval(`document.querySelector('.gd-pipe-dryrun')?.scrollIntoView({ block: 'start' }); true`);
  await sleep(150);
  await shot(page, '08b-guild-draft-dryrun.png');

  // A16: Switch to JSON tab, enter broken JSON, try switching back to Form -> must BLOCK and keep edits
  await page.eval(`(() => {
    const segBtns = [...document.querySelectorAll('.gd-ed-head .gd-seg button')];
    const jsonBtn = segBtns.find((b) => b.textContent.includes('JSON'));
    if (jsonBtn) jsonBtn.click();
    return !!jsonBtn;
  })()`);
  await waitUntil(page, `!!document.querySelector('textarea.gd-json')`, 4000);
  await page.eval(`(() => {
    const ta = document.querySelector('textarea.gd-json');
    ta.value = '{ "broken": true,';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const segBtns = [...document.querySelectorAll('.gd-ed-head .gd-seg button')];
    segBtns[0].click();
    return true;
  })()`);
  const a16Blocked = await waitUntil(
    page,
    `(() => {
      const ta = document.querySelector('textarea.gd-json');
      const err = document.querySelector('.gd-pipe-sync-err');
      if (!ta || !err) return null;
      return { keptText: ta.value, errText: err.textContent || '' };
    })()`,
    4000,
  );
  check(
    !!(a16Blocked && a16Blocked.keptText === '{ "broken": true,' && a16Blocked.errText.length > 0),
    'A16: broken JSON blocks switch to Form, shows alert, and preserves textarea edits without data loss',
  );
  await shot(page, '09-guild-json-a16-guard.png');

  // W4: non-object element inside steps[] (e.g. {"steps":[null]}) must also block JSON -> Form without TypeError & keep edits
  await page.eval(`(() => {
    const ta = document.querySelector('textarea.gd-json');
    ta.value = '{"steps":[null]}';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const segBtns = [...document.querySelectorAll('.gd-ed-head .gd-seg button')];
    segBtns[0].click();
    return true;
  })()`);
  const w4Blocked = await waitUntil(
    page,
    `(() => {
      const ta = document.querySelector('textarea.gd-json');
      const err = document.querySelector('.gd-pipe-sync-err');
      if (!ta || !err) return null;
      return { keptText: ta.value, errText: err.textContent || '' };
    })()`,
    4000,
  );
  check(
    !!(w4Blocked && w4Blocked.keptText === '{"steps":[null]}' && w4Blocked.errText.length > 0),
    'W4: {"steps":[null]} blocks JSON -> Form switch cleanly without TypeError and preserves textarea edits',
  );

  // Now put valid JSON with updated title, switch to Form -> must sync to Form!
  await page.eval(`(() => {
    const ta = document.querySelector('textarea.gd-json');
    const valid = {
      v: 1,
      kind: 'pipeline',
      id: 'dev-ship',
      title: 'Dev check & ship v2',
      description: 'Synced from JSON',
      inputs: [{ key: 'branch', label: 'Target branch', default: 'dev' }],
      steps: [
        { id: 'checks', title: 'Parallel checks', kind: 'sh_batch', mode: 'failFast', jobs: [{ id: 'syntax', cmd: 'node scripts/check.js' }] },
        { id: 'audit', title: 'Review diff', kind: 'review', prompt: 'Inspect diff', onBlocker: 'gate', timeoutSec: 300 },
      ],
    };
    ta.value = JSON.stringify(valid, null, 2);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const segBtns = [...document.querySelectorAll('.gd-ed-head .gd-seg button')];
    segBtns[0].click();
    return true;
  })()`);
  const a16Synced = await waitUntil(
    page,
    `(() => {
      const titleIn = document.querySelector('[data-fid="wf:project:dev-ship.title"]');
      const steps = document.querySelectorAll('.gd-pipe-step-ed');
      if (!titleIn || steps.length !== 2) return null;
      return { title: titleIn.value, steps: steps.length };
    })()`,
    4000,
  );
  check(
    !!(a16Synced && a16Synced.title === 'Dev check & ship v2' && a16Synced.steps === 2),
    `A16: valid JSON syncs cleanly into Form editor (title="${a16Synced?.title}", steps=${a16Synced?.steps})`,
  );

  // Edit a review loop and LAB in the form. Preview and save the same draft.
  await page.eval(`(() => {
    const add = document.querySelector('.gd-pipe-add-kind');
    add.value = 'lab';
    add.dispatchEvent(new Event('change'));
    document.querySelector('.gd-pipe-add-step').click();
    return true;
  })()`);
  await waitUntil(page, `!!document.querySelector('[data-fid$=".st2.track"]')`);
  await page.eval(`(() => {
    const picker = document.querySelector('[data-step-idx="1"] option[value="fix"]').parentElement;
    picker.value = 'fix';
    picker.dispatchEvent(new Event('change'));
    return true;
  })()`);
  await waitUntil(page, `!!document.querySelector('[data-fid$=".st1.maxRounds"]')`);
  await page.eval(`(() => {
    const put = (key, value) => {
      const control = document.querySelector('[data-fid$=".' + key + '"]');
      control.value = value;
      control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    };
    put('st1.maxRounds', '4');
    put('st1.fixPrompt', 'Repair {{input.branch}}');
    put('st1.onBlockerFallback', 'fail');
    put('st2.track', 'optimize');
    put('st2.goal', 'Measure {{input.branch}}');
    put('st2.test', 'node test.js');
    put('st2.bench', 'node score.js');
    put('st2.better', 'higher');
    put('st2.allowedPaths', 'src\\ntests');
    put('st2.destructivePolicy', 'workspace_write');
    put('st2.maxGenerations', '5');
    put('st2.branchWidth', '2');
    put('st2.timeLimitMin', '17');
    document.querySelectorAll('[data-step-idx="2"] .gd-pipe-step-body input[type="checkbox"]')[1].click();
    document.querySelectorAll('[data-step-idx="2"] .gd-pipe-step-body input[type="checkbox"]')[2].click();
    const add = document.querySelector('.gd-pipe-add-kind');
    add.value = 'lab';
    add.dispatchEvent(new Event('change'));
    document.querySelector('.gd-pipe-add-step').click();
    return true;
  })()`);
  await waitUntil(page, `!!document.querySelector('[data-fid$=".st3.fromStep"]')`);
  await page.eval(`(() => {
    const source = document.querySelector('[data-fid$=".st3.fromStep"]');
    source.value = document.querySelector('[data-fid$=".st2.id"]').value;
    source.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.gd-pipe-dryrun-btn').click();
    return true;
  })()`);
  const labDry = await waitUntil(page, `(() => {
    const box = document.querySelector('.gd-pipe-dryrun-out .wfp-preview-box');
    if (!box?.querySelector('.k-lab')) return null;
    return ['Repair dev', 'fail', '4', 'Measure dev', 'optimize', 'node score.js', 'higher', 'src, tests', 'workspace_write', '17'].every(x => box.textContent.includes(x));
  })()`, 6000);
  check(!!labDry, 'draft preview renders LAB and bounded review fix fields with resolved inputs');

  // Save the edited pipeline and verify dirty banner clears
  await page.eval(`document.querySelector('.gd-save')?.click(); true`);
  const savedClean = await waitUntil(
    page,
    `(() => {
      const dirty = document.querySelector('.gd-pipe-dirty');
      const runBtn = document.querySelector('.gd-pipe-run');
      return dirty && dirty.hidden && runBtn && !runBtn.classList.contains('gd-pipe-save-run');
    })()`,
    6000,
  );
  check(!!savedClean, 'saving pipeline clears dirty banner and restores plain Run button');
  const [, savedReview, savedLab, savedAudit] = JSON.parse(fs.readFileSync(path.join(wfDir, 'dev-ship.json'), 'utf8')).steps;
  check(savedAudit?.track === 'audit' && savedAudit.fromStep === savedLab?.id, 'audit retains its winner source after saving');
  check(savedReview?.onBlocker === 'fix' && savedReview.maxRounds === 4 && savedReview.onBlockerFallback === 'fail' &&
    savedReview.fixPrompt === 'Repair {{input.branch}}' && savedLab?.track === 'optimize' && savedLab.always && savedLab.adopt &&
    savedLab.evaluator.test === 'node test.js' && savedLab.evaluator.bench === 'node score.js' && savedLab.evaluator.better === 'higher' &&
    savedLab.scope.allowedPaths.join() === 'src,tests' && savedLab.scope.destructivePolicy === 'workspace_write' &&
    savedLab.maxGenerations === 5 && savedLab.branchWidth === 2 && savedLab.timeLimitMin === 17,
    'form to API conversion persists LAB and review fix settings');

  // Verify existing RAID workflow still works without regression
  await page.eval(`document.querySelector('.gd-li:not(.is-pipe)')?.click(); true`);
  const raidView = await waitUntil(
    page,
    `document.querySelectorAll('.gd-phase').length > 0 && !!document.querySelector('.gd-wfprev')`,
    5000,
  );
  check(!!raidView, 'selecting RAID workflow still renders phases editor and RAID preview cleanly');
  await sleep(400);
  await shot(page, '10-guild-workflows-raid.png');

  // ── 9. GUILD -> WORKFLOWS folder switcher + GameMaster tab default folder resolution ──
  const ws2 = path.join(path.dirname(server.ws), 'project-two');
  const ws2WfDir = path.join(ws2, '.crunch-code', 'workflows');
  fs.mkdirSync(ws2WfDir, { recursive: true });
  fs.writeFileSync(
    path.join(ws2WfDir, 'ws2-only.json'),
    JSON.stringify(
      {
        v: 1,
        kind: 'pipeline',
        id: 'ws2-only',
        title: 'Project Two Pipeline',
        description: 'Only exists in project-two workspace.',
        steps: [{ id: 'ping', title: 'Ping project two', kind: 'cmd', cmd: 'node -e "console.log(2)"' }],
      },
      null,
      2,
    ),
  );
  await request(port, 'POST', '/api/workspaces', { path: ws2 });

  // Close and reopen GUILD -> WORKFLOWS so fresh workspace list is loaded
  await page.eval(`document.querySelector('#guild .gd-close')?.click(); true`);
  await sleep(150);
  await page.eval(`document.getElementById('btn-guild').click(); true`);
  await waitUntil(page, `!document.getElementById('guild').hidden`, 4000);
  await page.eval(`document.querySelector('.gd-tab[data-id="workflows"]')?.click(); true`);
  const folderSelReady = await waitUntil(
    page,
    `(() => {
      const sel = document.querySelector('.gd-wf-folder-sel');
      if (!sel || sel.options.length < 2) return null;
      return {
        value: sel.value,
        options: [...sel.options].map((o) => o.value),
        hasDevShip: !!document.querySelector('.gd-li[data-wf-id="project:dev-ship"]'),
      };
    })()`,
    6000,
  );
  check(
    !!(folderSelReady && folderSelReady.options.length >= 2 && folderSelReady.hasDevShip),
    `GUILD -> WORKFLOWS renders folder switcher (${folderSelReady?.options?.length || 0} folders) defaulting to session workspace`,
  );

  // Switch folder dropdown to project-two -> project:ws2-only appears and project:dev-ship disappears
  await page.eval(`(() => {
    const sel = document.querySelector('.gd-wf-folder-sel');
    sel.value = ${JSON.stringify(ws2)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const switchedToWs2 = await waitUntil(
    page,
    `(() => {
      const hasWs2 = !!document.querySelector('.gd-li[data-wf-id="project:ws2-only"]');
      const hasDevShip = !!document.querySelector('.gd-li[data-wf-id="project:dev-ship"]');
      return hasWs2 && !hasDevShip;
    })()`,
    6000,
  );
  check(!!switchedToWs2, 'switching folder dropdown loads project:ws2-only from project-two');

  // Switch to GameMaster tab and open GUILD -> WORKFLOWS: must NOT pick ~/.crunch-code/gamemaster; must show project workflows
  const gmRes = await request(port, 'POST', '/api/gm/start', { modelRef: 'mock/mock-agent', permission: 'edit' });
  const gmSessionId = gmRes && (gmRes.session?.id || gmRes.id);
  check(!!gmSessionId, `started GameMaster session (${gmSessionId})`);
  await page.eval(`document.querySelector('#guild .gd-close')?.click(); true`);
  await page.go('about:blank');
  await page.go(`${base}/#${gmSessionId}`);
  const gmFocused = await waitUntil(
    page,
    `!!document.querySelector('#guild .gd-tab[data-id="workflows"]') && (document.getElementById('input')?.placeholder || '').includes('GameMaster')`,
    10000,
  );
  check(!!gmFocused, 'switched browser tab to GameMaster session');
  await page.eval(`document.getElementById('btn-guild').click(); true`);
  await waitUntil(page, `!document.getElementById('guild').hidden`, 4000);
  await page.eval(`document.querySelector('.gd-tab[data-id="workflows"]')?.click(); true`);
  const gmWfView = await waitUntil(
    page,
    `(() => {
      const sel = document.querySelector('.gd-wf-folder-sel');
      const items = [...document.querySelectorAll('.gd-li[data-wf-id^="project:"]')].map((x) => x.dataset.wfId);
      if (!sel || !items.length) return null;
      return { folder: sel.value, items };
    })()`,
    8000,
  );
  check(
    !!(gmWfView && gmWfView.folder && !/gamemaster/i.test(gmWfView.folder) && gmWfView.items.length >= 1),
    `from GameMaster tab, GUILD -> WORKFLOWS resolves non-GM folder (${path.basename(gmWfView?.folder || '')}) and shows project pipelines (${gmWfView?.items?.join(', ')})`,
  );

  // Switch folder from GM tab to server.ws and verify project:dev-ship appears
  await page.eval(`(() => {
    const sel = document.querySelector('.gd-wf-folder-sel');
    sel.value = ${JSON.stringify(server.ws)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const gmSwitched = await waitUntil(page, `!!document.querySelector('.gd-li[data-wf-id="project:dev-ship"]')`, 6000);
  check(!!gmSwitched, 'from GameMaster tab, switching folder dropdown to primary repo loads project:dev-ship');
  await shot(page, '11-guild-workflows-gm-folder.png');

  // ── 10. GM new tool labels (workflow_run, workflow_run_status, gm_review) ──
  const gmLabels = await page.eval(`(async () => {
    const { gmToolLabel } = await import('/js/gm.js');
    return {
      run: gmToolLabel('workflow_run', { workflowId: 'project:dev-ship' }),
      dry: gmToolLabel('workflow_run', { workflowId: 'project:dev-ship', dryRun: true }),
      status: gmToolLabel('workflow_run_status', { runId: 'wr-abc123' }),
      reviewStart: gmToolLabel('gm_review', { action: 'start', title: 'Audit Phase 2' }),
      reviewExtendDeferred: gmToolLabel('gm_review', { action: 'extend', id: '#12' }, { deferred: true }),
    };
  })()`);
  check(
    !!(
      gmLabels &&
      gmLabels.run?.includes('project:dev-ship') &&
      gmLabels.dry?.includes('DRY RUN') &&
      gmLabels.status?.includes('wr-abc123') &&
      gmLabels.reviewStart?.includes('START') &&
      gmLabels.reviewStart?.includes('Audit Phase 2') &&
      gmLabels.reviewExtendDeferred?.includes('EXTEND') &&
      gmLabels.reviewExtendDeferred?.includes('#12')
    ),
    `gmToolLabel formats workflow_run, workflow_run_status, and gm_review (including deferred extend)`,
  );

  check(page.errors.length === 0, `zero uncaught page errors (${page.errors.length}${page.errors.length ? ': ' + page.errors[0] : ''})`);
  await page.close();
} finally {
  if (browser) await browser.close().catch(() => {});
  keep.stopAll();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
