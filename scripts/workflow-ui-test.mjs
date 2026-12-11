// Headless browser E2E verification for Workflow Redefinition Phase 1B (UI):
//   node scripts/workflow-ui-test.mjs [--port 3957] [--out <scratch-dir>]
// Verifies against an isolated mock test server (never port 3939):
//   1. "/" slash menu shows /workflow; clicking it opens the pipeline picker modal showing
//      project:dev-ship with PIPELINE + crunch-sh badges and OPTIONS -> EXTENSIONS guidance.
//   2. Direct "/workflow <id> [objective]" launches a pipeline and renders one live .wf-run-card in LOG.
//   3. waiting_gate (confirm with note + choice option) posts /api/workflow-runs/:runId/gate and completes.
//   4. Collapsible output preview works; page reload restores the exact card with zero duplicates.
//   5. .wf-run-card stays visible when inside a .msg.ai.work-folded turn.
//   6. Failed step shows "Resume from this step" and recovers to completed when clicked.
//   7. crunch_sh_required failure shows "Install Crunch Sh (OPTIONS -> EXTENSIONS)" and opens OPTIONS -> EXTENSIONS.
//   8. GUILD -> WORKFLOWS displays both kind:'pipeline' (project:dev-ship) and RAID workflows cleanly.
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
  const dest = path.join(outDir, name);
  await page.shot(dest);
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
            jobs: [{ id: 'a', cmd: 'echo hi' }],
          },
        ],
      },
      null,
      2,
    ),
  );

  // Create a session with FULL ACCESS permission so cmd steps run without blocking on BOSS approval
  // while always:true gates still stop for inline gate approval.
  const ses = await request(port, 'POST', '/api/sessions', {
    title: 'Workflow UI E2E',
    workspace: server.ws,
    modelRef: 'mock/mock-agent',
    permission: 'full',
  });
  check(!!(ses && ses.id), `created test session (${ses && ses.id})`);

  // Verify API returns shAvailable: false and includes project:dev-ship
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

  // ── 1. "/" slash menu shows /workflow ─────────────────────────────────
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

  // ── 2. Clicking /workflow opens pipeline picker showing project:dev-ship ──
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
        flow: [...dev.querySelectorAll('.wfr-kind')].map((x) => x.textContent.trim()).join(' -> '),
      };
    })()`,
    6000,
  );
  check(
    !!(pickerInfo && pickerInfo.hasPipeBadge && pickerInfo.hasShBadge && pickerInfo.hasExtBtn && pickerInfo.flow.includes('SH BATCH') && pickerInfo.flow.includes('GATE')),
    `picker shows project:dev-ship with PIPELINE + crunch-sh badges, flow (${pickerInfo?.flow}), and Extensions CTA`,
  );
  await shot(page, '02-workflow-picker.png');

  // Close picker via Escape
  await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await sleep(150);

  // ── 3. Direct "/workflow ui-gates Ship UI" + confirm & choice gates ───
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
        step1Done: c.querySelector('[data-step-id="prep"]')?.classList.contains('st-done'),
      };
    })()`,
    10000,
  );
  check(
    !!(gate1 && gate1.runId && gate1.hasApprove && gate1.hasCancel && gate1.hasNote && gate1.step1Done && gate1.prompt.includes('Ship UI')),
    `direct /workflow launched run (${gate1?.runId}) and stopped at confirm gate with objective`,
  );
  await shot(page, '03-log-gate-confirm.png');

  // Fill optional note and click Approve & Continue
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
      return { choices, step2Done: c.querySelector('[data-step-id="confirm_go"]')?.classList.contains('st-done') };
    })()`,
    8000,
  );
  check(
    !!(gate2 && gate2.step2Done && gate2.choices.includes('Staging') && gate2.choices.includes('Production')),
    `confirm gate approved and advanced to choice gate (${gate2?.choices?.join(', ')})`,
  );
  await shot(page, '04-log-gate-choice.png');

  // Click Staging choice button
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
      if (!c || c.dataset.status !== 'completed') return null;
      const doneSteps = c.querySelectorAll('.wfr-step.st-done').length;
      return { doneSteps };
    })()`,
    10000,
  );
  check(!!(doneGateRun && doneGateRun.doneSteps === 4), `choice gate completed all 4 steps (${doneGateRun?.doneSteps})`);

  // Open output preview on step 4 and verify output text includes DEPLOYED:Staging
  await page.eval(`(() => {
    const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(gate1.runId)}]');
    const det = c.querySelector('[data-step-id="finish"] details.wfr-out');
    if (det) det.open = true;
    return !!det;
  })()`);
  const outText = await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(gate1.runId)}]');
      const pre = c?.querySelector('[data-step-id="finish"] .wfr-out-pre');
      return pre && pre.textContent.includes('DEPLOYED:Staging') ? pre.textContent.trim() : null;
    })()`,
    5000,
  );
  check(!!outText, `collapsible step output preview displays rendered result (${outText})`);

  // ── 4. Reload persistence + zero duplicate cards + fold exclusion ─────
  await page.go(`${base}/#${ses.id}`);
  const afterReload = await waitUntil(
    page,
    `(() => {
      const cards = document.querySelectorAll('.wf-run-card[data-run-id=${JSON.stringify(gate1.runId)}]');
      if (!cards.length) return null;
      return { count: cards.length, status: cards[0].dataset.status, steps: cards[0].querySelectorAll('.wfr-step.st-done').length };
    })()`,
    8000,
  );
  check(
    !!(afterReload && afterReload.count === 1 && afterReload.status === 'completed' && afterReload.steps === 4),
    `page reload restores exact card with zero duplicates (count=${afterReload?.count}, status=${afterReload?.status})`,
  );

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

  // ── 5. Failed step -> Resume from this step -> completed ──────────────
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
      return { runId: hit.dataset.runId, hasResume: !!hit.querySelector('.wfr-resume-btn') };
    })()`,
    10000,
  );
  check(!!(failRun && failRun.hasResume), `failed step renders Resume button (run=${failRun?.runId})`);
  await shot(page, '05-log-failed-resume.png');

  // Create marker file so step 2 succeeds on resume, then click Resume
  fs.writeFileSync(markerFile, 'ok\n');
  await page.eval(`(() => {
    const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(failRun.runId)}]');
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
  check(!!resumedOk, 'clicking Resume recovers failed pipeline run to completed');

  // ── 6. crunch_sh_required error card -> click Install Crunch Sh -> OPTIONS -> EXTENSIONS ──
  const shStart = await request(port, 'POST', `/api/sessions/${ses.id}/workflow-run`, { workflowId: 'project:ui-sh-need' });
  check(!!(shStart && shStart.run && shStart.run.id), `started crunch-sh test run (${shStart?.run?.id})`);
  const shCard = await waitUntil(
    page,
    `(() => {
      const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(shStart.run.id)}]');
      if (!c || c.dataset.status !== 'failed') return null;
      return { hasExtBtn: !!c.querySelector('.wfr-ext-btn'), hasResume: !!c.querySelector('.wfr-resume-btn') };
    })()`,
    8000,
  );
  check(!!(shCard && shCard.hasExtBtn), 'crunch_sh_required run renders Install Crunch Sh (OPTIONS -> EXTENSIONS) button');
  await shot(page, '06-log-crunch-sh-required.png');

  await page.eval(`(() => {
    const c = document.querySelector('.wf-run-card[data-run-id=${JSON.stringify(shStart.run.id)}]');
    c.querySelector('.wfr-ext-btn').click();
    return true;
  })()`);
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
  await shot(page, '07-options-extensions.png');

  // Close Options
  await page.eval(`document.querySelector('#options .opt-close')?.click(); true`);
  await sleep(200);

  // ── 7. GUILD -> WORKFLOWS shows both pipeline (project:dev-ship) and RAID workflows ──
  await page.eval(`document.getElementById('btn-guild').click(); true`);
  await waitUntil(page, `!document.getElementById('guild').hidden`, 4000);
  await page.eval(`document.querySelector('.gd-tab[data-id="workflows"]')?.click(); true`);
  const guildList = await waitUntil(
    page,
    `(() => {
      const items = [...document.querySelectorAll('.gd-list .gd-li')];
      if (!items.length) return null;
      const dev = items.find((x) => x.dataset.wfId === 'project:dev-ship');
      const raid = items.find((x) => !x.classList.contains('is-pipe'));
      if (!dev || !raid) return null;
      return {
        total: items.length,
        devHasPipe: !!dev.querySelector('.gd-tag.pipe'),
        devHasSh: !!dev.querySelector('.gd-tag.sh'),
        raidId: raid.dataset.wfId,
      };
    })()`,
    6000,
  );
  check(
    !!(guildList && guildList.devHasPipe && guildList.devHasSh && guildList.raidId),
    `GUILD -> WORKFLOWS lists both project:dev-ship (PIPELINE + crunch-sh) and RAID workflow (${guildList?.raidId})`,
  );

  // Click project:dev-ship and verify clean pipeline step list & Run button
  await page.eval(`document.querySelector('.gd-li[data-wf-id="project:dev-ship"]')?.click(); true`);
  const devView = await waitUntil(
    page,
    `(() => {
      const steps = document.querySelectorAll('.gd-pipe-step');
      if (steps.length !== 5) return null;
      return {
        stepCount: steps.length,
        hasRunBtn: !!document.querySelector('.gd-pipe-run'),
        hasShWarn: !!document.querySelector('.gd-pipe-shwarn .wfr-ext-btn'),
        hasFlowChips: document.querySelectorAll('.gd-flow .wfr-kind').length,
      };
    })()`,
    5000,
  );
  check(
    !!(devView && devView.stepCount === 5 && devView.hasRunBtn && devView.hasShWarn && devView.hasFlowChips === 5),
    `selecting project:dev-ship renders 5 steps, Run button, flow strip, and Extensions CTA without error`,
  );
  await shot(page, '08-guild-workflows-pipeline.png');

  // Click an existing RAID workflow to verify zero regression
  await page.eval(`document.querySelector('.gd-li:not(.is-pipe)')?.click(); true`);
  const raidView = await waitUntil(
    page,
    `(() => {
      return document.querySelectorAll('.gd-phase').length > 0 && !!document.querySelector('.gd-wfprev');
    })()`,
    5000,
  );
  check(!!raidView, 'selecting RAID workflow still renders phases editor and RAID preview cleanly');
  await sleep(400);
  await shot(page, '09-guild-workflows-raid.png');

  check(page.errors.length === 0, `zero uncaught page errors (${page.errors.length}${page.errors.length ? ': ' + page.errors[0] : ''})`);
  await page.close();
} finally {
  if (browser) await browser.close().catch(() => {});
  keep.stopAll();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
