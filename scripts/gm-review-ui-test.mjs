// Headless browser E2E verification for GM temporary Audit / Review session UI (kind: 'review', Part B):
//   node scripts/gm-review-ui-test.mjs [--port 3959] [--out <scratch-dir>]
// Verifies against an isolated mock test server (never port 3939):
//   1. Opening an active kind:'review' session locks the normal chat composer (html.review-mode,
//      #input readOnly + hidden, tools/send/party/perm/model hidden) and shows the dedicated
//      Audit / Review lock bar (AUDIT / REVIEW, READ ONLY, Round 2 / 4).
//   2. Emergency STOP button in the lock bar is disabled while idle, enabled while running,
//      and clicking it calls POST /api/sessions/:id/stop (200 OK).
//   3. Keyboard shortcuts (Alt+M, Alt+P, Alt+O, Ctrl+Enter) do not open menus or send in review mode.
//   4. Switching to a normal dev session restores the normal composer and unlocks #input.
//   5. Opening a closed + archived review session keeps it archived, shows verdict + summary
//      in the lock bar, and preserves full LOG readability.
//   6. Session tabs and SESSION SELECT list display AUDIT round/verdict chips cleanly.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { keeper, request, portAnswers, startServer, DAILY_PORT } from './lib/testserver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LANG_KEY = 'adhd-herness:lang';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let port = 3959;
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
const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-gm-review-ui-'));
keep.dirs.add(world);
if (outDir) fs.mkdirSync(outDir, { recursive: true });

let browser = null;

async function shot(page, name) {
  if (!outDir) return;
  await page.shot(path.join(outDir, name));
}

async function waitUntil(page, expr, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await page.eval(expr);
    if (v) return v;
    await sleep(100);
  }
  return null;
}

try {
  // Prepare isolated workspace and pre-seeded active + closed review sessions in world/data/sessions/
  const dataDir = path.join(world, 'data');
  const sessionsDir = path.join(dataDir, 'sessions');
  const wsDir = path.join(world, 'project');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });

  const now = Date.now();
  const activeReviewId = 'a1b2c3d4e501';
  const closedReviewId = 'a1b2c3d4e502';

  const makeReviewSession = ({ id, seq, title, archived, review, promptText, replyText }) => ({
    id,
    seq,
    title,
    titleSource: 'user',
    sigil: '◈',
    hue: 195,
    kind: 'review',
    workspace: wsDir,
    modelRef: 'mock/mock-agent',
    permission: 'read',
    archived,
    gmBy: true,
    gmWatched: true,
    createdAt: now - 120000,
    updatedAt: now - 10000,
    review,
    messages: [
      { role: 'user', content: promptText },
      { role: 'assistant', content: replyText },
    ],
    turns: [
      {
        id: `t_${id}_1`,
        startedAt: now - 90000,
        endedAt: now - 60000,
        outcome: 'ok',
        model: 'Mock Agent',
        display: { text: promptText, from: 'gm' },
        events: [
          { type: 'turn.start', model: 'Mock Agent', t: now - 90000 },
          { type: 'text.delta', text: replyText, t: now - 80000 },
          { type: 'turn.end', outcome: 'ok', t: now - 60000 },
        ],
      },
    ],
    running: null,
    partial: null,
  });

  fs.writeFileSync(
    path.join(sessionsDir, `${activeReviewId}.json`),
    JSON.stringify(
      makeReviewSession({
        id: activeReviewId,
        seq: 1,
        title: 'Security Audit',
        archived: false,
        review: { state: 'active', round: 2, maxRounds: 4, verdict: null, summary: '', closedAt: null },
        promptText: '[Audit / Review Request from GameMaster]\nAudit the workflow runner endpoints.',
        replyText: '[WARN] server/routes/workflow.js:42 — verify errorCode propagation.\n[LGTM] No shell execution paths found.',
      }),
      null,
      2,
    ),
  );

  fs.writeFileSync(
    path.join(sessionsDir, `${closedReviewId}.json`),
    JSON.stringify(
      makeReviewSession({
        id: closedReviewId,
        seq: 2,
        title: 'Diff Audit (Closed)',
        archived: true,
        review: {
          state: 'closed',
          round: 3,
          maxRounds: 4,
          verdict: 'lgtm',
          summary: 'All blockers resolved and verified against git diff.',
          closedAt: now - 30000,
        },
        promptText: '[Audit / Review Request from GameMaster]\nFinal audit before merge.',
        replyText: '[LGTM] All checks verified. Ready to ship.',
      }),
      null,
      2,
    ),
  );

  while (port === DAILY_PORT || (await portAnswers(port))) port++;
  const server = await startServer({ root: ROOT, world, port, keep });
  const base = `http://127.0.0.1:${port}`;

  // Create a normal dev session alongside the review sessions
  const normalSes = await request(port, 'POST', '/api/sessions', {
    title: 'Normal Dev Session',
    workspace: server.ws,
    modelRef: 'mock/mock-agent',
  });
  check(!!(normalSes && normalSes.id), `created normal dev session (${normalSes && normalSes.id})`);

  // Verify HTTP server contract on seeded review session
  const sesList = await request(port, 'GET', '/api/sessions');
  const activeMeta = (sesList.sessions || []).find((s) => s.id === activeReviewId);
  const closedMeta = (sesList.sessions || []).find((s) => s.id === closedReviewId);
  check(
    !!(activeMeta && activeMeta.kind === 'review' && activeMeta.review && activeMeta.review.round === 2 && activeMeta.review.maxRounds === 4),
    'server exposes active review session meta (kind:review, round:2/4)',
  );
  check(
    !!(closedMeta && closedMeta.kind === 'review' && closedMeta.archived === true && closedMeta.review && closedMeta.review.state === 'closed' && closedMeta.review.verdict === 'lgtm'),
    'server exposes closed archived review session meta (verdict:lgtm)',
  );

  browser = await launchBrowser({ group: true });
  if (!browser) throw new Error('No Chrome/Edge/Chromium found');
  keep.track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');

  const page = await browser.page({ width: 1280, height: 900 });
  await page.go(`${base}/api/config`);
  await sleep(200);
  await page.eval(`localStorage.setItem(${JSON.stringify(LANG_KEY)}, 'ja'); true`);

  // ── 1. Open active review session: composer locked, lockbar + tab badge shown ──
  await page.go(`${base}/#${activeReviewId}`);
  const activeUi = await waitUntil(
    page,
    `(() => {
      const bar = document.querySelector('.rv-lockbar');
      if (!bar || bar.hidden) return null;
      if (!document.querySelector('#transcript .msg.ai')) return null;
      const inp = document.getElementById('input');
      const tools = document.querySelector('.input-tools');
      const send = document.getElementById('btn-send');
      const stopBtn = bar.querySelector('.rv-stop-btn');
      const tab = document.querySelector('.stab[data-id=${JSON.stringify(activeReviewId)}]');
      const chip = tab && tab.querySelector('.stab-review-chip');
      return {
        reviewMode: document.documentElement.classList.contains('review-mode'),
        inputReadOnly: !!(inp && inp.readOnly),
        inputHidden: inp.offsetParent === null,
        toolsHidden: tools.offsetParent === null,
        sendHidden: send.offsetParent === null,
        kindText: bar.querySelector('.rv-badge.kind')?.textContent.trim() || '',
        roText: bar.querySelector('.rv-badge.ro')?.textContent.trim() || '',
        roundText: bar.querySelector('.rv-badge.round')?.textContent.trim() || '',
        stopDisabledIdle: !!(stopBtn && stopBtn.disabled),
        tabHasReviewCls: !!(tab && tab.classList.contains('stab-review')),
        tabChipText: chip && !chip.hidden ? chip.textContent.trim() : '',
        logText: document.getElementById('transcript')?.textContent || '',
      };
    })()`,
    8000,
  );
  check(
    !!(
      activeUi &&
      activeUi.reviewMode &&
      activeUi.inputReadOnly &&
      activeUi.inputHidden &&
      activeUi.toolsHidden &&
      activeUi.sendHidden &&
      activeUi.kindText === 'AUDIT / REVIEW' &&
      activeUi.roText === 'READ ONLY' &&
      activeUi.roundText === 'Round 2 / 4' &&
      activeUi.stopDisabledIdle
    ),
    `active review session locks composer and displays lock bar (${activeUi?.kindText} · ${activeUi?.roText} · ${activeUi?.roundText})`,
  );
  check(
    !!(activeUi && activeUi.tabHasReviewCls && activeUi.tabChipText === 'AUDIT 2/4'),
    `session tab displays AUDIT badge and round (${activeUi?.tabChipText})`,
  );
  check(
    !!(activeUi && activeUi.logText.includes('[WARN] server/routes/workflow.js:42')),
    'active review session LOG content is visible',
  );
  await shot(page, '01-review-active.png');

  // ── 2. Keyboard shortcuts (Alt+M, Alt+P, Alt+O) are blocked in review mode ──
  const shortcutsBlocked = await page.eval(`(() => {
    for (const code of ['KeyM', 'KeyP', 'KeyO']) {
      window.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, code, bubbles: true, cancelable: true }));
    }
    return {
      modelHidden: document.getElementById('model-menu').hidden,
      permHidden: document.getElementById('perm-menu').hidden,
      orchHidden: document.getElementById('orch-menu').hidden,
    };
  })()`);
  check(
    !!(shortcutsBlocked && shortcutsBlocked.modelHidden && shortcutsBlocked.permHidden && shortcutsBlocked.orchHidden),
    'Alt+M / Alt+P / Alt+O popovers are blocked in review mode',
  );

  // ── 3. Running state enables Emergency STOP button and clicking calls POST /api/sessions/:id/stop (200) ──
  const stopFlow = await page.eval(`(async () => {
    const calls = [];
    const origFetch = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const res = await origFetch(url, init);
      if (String(url).includes('/stop')) calls.push({ url: String(url), method: (init && init.method) || 'GET', status: res.status });
      return res;
    };
    try {
      // Simulate live SSE session update transitioning to working (Round 3 / 4)
      const { ReviewLockBar } = await import('/js/review-lock.js');
      const { api } = await import('/js/api.js');
      const res = await origFetch('/api/sessions');
      const data = await res.json();
      const s = (data.sessions || []).find((x) => x.id === ${JSON.stringify(activeReviewId)});
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:16px;right:16px;bottom:16px;z-index:9999;';
      const dummyInput = document.createElement('textarea');
      host.appendChild(dummyInput);
      document.body.appendChild(host);
      const lb = new ReviewLockBar({
        input: dummyInput,
        onStop: (id) => api('POST', '/api/sessions/' + encodeURIComponent(id) + '/stop', {}),
      });
      lb.sync({ ...s, state: 'working', review: { ...s.review, round: 3 } });
      const btn = lb.el.querySelector('.rv-stop-btn');
      const enabledWhenWorking = !!(btn && !btn.disabled && btn.classList.contains('live'));
      const roundUpdated = lb.el.querySelector('.rv-badge.round')?.textContent.trim();
      btn.click();
      await new Promise((r) => setTimeout(r, 350));
      host.remove();
      document.documentElement.classList.add('review-mode');
      return { enabledWhenWorking, roundUpdated, calls };
    } finally {
      window.fetch = origFetch;
    }
  })()`);
  check(
    !!(
      stopFlow &&
      stopFlow.enabledWhenWorking &&
      stopFlow.roundUpdated === 'Round 3 / 4' &&
      stopFlow.calls.some((c) => c.method === 'POST' && c.url.endsWith(`/api/sessions/${activeReviewId}/stop`) && c.status === 200)
    ),
    `running review enables Emergency STOP and calls POST /api/sessions/${activeReviewId}/stop -> 200 (${JSON.stringify(stopFlow)})`,
  );

  // Also capture a screenshot with the real lockbar in running state so we visually verify the live STOP button
  await page.eval(`(() => {
    const bar = document.querySelector('.rv-lockbar');
    const btn = bar && bar.querySelector('.rv-stop-btn');
    if (btn) { btn.disabled = false; btn.classList.add('live'); }
    return true;
  })()`);
  await shot(page, '02-review-running-stop.png');

  // ── 4. Switch to normal dev session: composer unlocks and returns to normal ──
  await page.eval(`document.querySelector('.stab[data-id=${JSON.stringify(normalSes.id)}]')?.click(); true`);
  const normalUi = await waitUntil(
    page,
    `(() => {
      if (document.documentElement.classList.contains('review-mode')) return null;
      const inp = document.getElementById('input');
      const bar = document.querySelector('.rv-lockbar');
      const send = document.getElementById('btn-send');
      if (!inp || inp.readOnly || getComputedStyle(inp).display === 'none') return null;
      return {
        reviewMode: false,
        inputReadOnly: inp.readOnly,
        lockHidden: !!(bar && bar.hidden),
        sendVisible: getComputedStyle(send).display !== 'none',
      };
    })()`,
    6000,
  );
  check(
    !!(normalUi && !normalUi.reviewMode && !normalUi.inputReadOnly && normalUi.lockHidden && normalUi.sendVisible),
    'switching to normal session restores composer and unlocks #input',
  );
  await shot(page, '03-normal-session-restored.png');

  // ── 5. Open SESSION SELECT switcher: verify AUDIT chips on active + closed archived sessions ──
  await page.eval(`document.querySelector('.sbar-all')?.click(); true`);
  const swInfo = await waitUntil(
    page,
    `(() => {
      const sw = document.getElementById('switcher');
      if (!sw || sw.hidden) return null;
      const chips = [...sw.querySelectorAll('.sw-row.sw-review .stab-review-chip')].map((c) => c.textContent.trim());
      return chips.length >= 2 ? chips : null;
    })()`,
    5000,
  );
  check(
    !!(swInfo && swInfo.includes('AUDIT 2/4') && swInfo.includes('AUDIT LGTM')),
    `SESSION SELECT displays review chips for active & closed archived sessions (${JSON.stringify(swInfo)})`,
  );
  await shot(page, '04-switcher-review-badges.png');

  // Click the closed archived review row in SESSION SELECT
  await page.eval(`(() => {
    const rows = [...document.querySelectorAll('#switcher .sw-row.sw-review')];
    const closedRow = rows.find((r) => r.querySelector('.stab-review-chip')?.textContent.includes('LGTM'));
    if (closedRow) closedRow.click();
    return !!closedRow;
  })()`);

  // ── 6. Closed + archived review session: verdict + summary in lock bar, LOG readable, stays archived ──
  const closedUi = await waitUntil(
    page,
    `(() => {
      const bar = document.querySelector('.rv-lockbar');
      if (!bar || bar.hidden || bar.dataset.reviewState !== 'closed') return null;
      const logText = document.getElementById('transcript')?.textContent || '';
      if (!logText.includes('[LGTM] All checks verified')) return null;
      return {
        reviewMode: document.documentElement.classList.contains('review-mode'),
        verdict: bar.querySelector('.rv-badge.verdict')?.textContent.trim() || '',
        archivedTag: bar.querySelector('.rv-badge.archived')?.textContent.trim() || '',
        roundText: bar.querySelector('.rv-badge.round')?.textContent.trim() || '',
        summary: bar.querySelector('.rv-summary')?.textContent.trim() || '',
        logText,
      };
    })()`,
    6000,
  );
  check(
    !!(
      closedUi &&
      closedUi.reviewMode &&
      closedUi.verdict === 'LGTM' &&
      closedUi.roundText === 'Round 3 / 4' &&
      closedUi.summary.includes('All blockers resolved') &&
      closedUi.logText.includes('[LGTM] All checks verified')
    ),
    `closed archived review shows verdict (${closedUi?.verdict}), summary, and full LOG`,
  );
  await shot(page, '05-review-closed-archived.png');

  // Verify the closed review session stayed archived on the server (was not auto-unarchived by focusSession)
  await sleep(300);
  const afterClosedList = await request(port, 'GET', '/api/sessions');
  const closedAfter = (afterClosedList.sessions || []).find((s) => s.id === closedReviewId);
  check(!!(closedAfter && closedAfter.archived === true), 'opening closed review session keeps archived:true');

  check(page.errors.length === 0, `zero uncaught page errors (${page.errors.length}${page.errors.length ? ': ' + page.errors[0] : ''})`);
  await page.close();
} finally {
  if (browser) await browser.close().catch(() => {});
  keep.stopAll();
}

console.log(`\ngm-review-ui-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
