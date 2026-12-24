// Headless browser verification for mid-turn steer & choice-card (.ask-card) transcript folding:
//   node scripts/steer-transcript-test.mjs [--port 3953] [--out <scratch-dir>]
// Verifies in a real Chrome/Edge page against an isolated mock test server (never port 3939):
//   1. Normal turn (no steer / no ask-card): stays expanded while live (and stays folded if manually closed),
//      folds only on completed finish(); clicking expanded outer row does nothing, only .tw-close closes;
//      aborted/failed/interrupted turns stay expanded without live wording.
//   2. Live streaming turn with 4 steers + intermediate replies + tools + narration + final answer:
//      stays expanded across steers/tools/narration while live, then after completed finish() each steer's
//      reply stays visible in chronological order while narration folds into inline segment bars.
//   3. Pre-steer text arriving after steer but before steer.read stays folded after finish; only post-read reply shows.
//   4. Choice card (.ask-card): stays expanded while waiting; after completed finish(), pre-card explanation and
//      answered card stay visible while work before/after folds into separate inline segments; mixed choice cards
//      + steer preserve exact chronological order live and on reload (including > TURN_SHOW blocks).
//   5. Reload / drawStored (including > TURN_SHOW blocks) produces the exact same chronological timeline,
//      keeps live backlog (without finish) expanded, and preserves manual open/close choices per session+turn.
//   6. foldWork = false (Worker log) renders every block unfolded with zero .turn-work bars.
//   7. Long optimize LAB turn (> TURN_SHOW lines): one .lab-card, right above the answer, live, on reload and after
//      every older line is shown; its footer offers the best branch.
//   8. Real server E2E with mock/mock-agent ("steer-wait" + POST /api/sessions/:id/steer) persists across reload.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { keeper, request, portAnswers, startServer, DAILY_PORT } from './lib/testserver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LANG_KEY = 'adhd-herness:lang';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let port = 3953;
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
const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-steer-ui-'));
keep.dirs.add(world);
if (outDir) fs.mkdirSync(outDir, { recursive: true });

let browser = null;

try {
  // Pick a free port starting from `port` (never 3939)
  while (port === DAILY_PORT || (await portAnswers(port))) port++;
  const server = await startServer({ root: ROOT, world, port, keep });
  const base = `http://127.0.0.1:${port}`;

  // Create a session for real E2E steer test
  const ses = await request(port, 'POST', '/api/sessions', { title: 'Steer E2E', workspace: server.ws, modelRef: 'mock/mock-agent' });
  check(!!(ses && ses.id), `created test session (${ses && ses.id})`);

  browser = await launchBrowser({ group: true });
  if (!browser) throw new Error('No Chrome/Edge/Chromium found');
  keep.track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');

  const page = await browser.page({ width: 1280, height: 900 });
  await page.go(`${base}/api/config`);
  await sleep(250);
  await page.eval(`localStorage.setItem(${JSON.stringify(LANG_KEY)}, 'ja'); true`);
  await page.go(`${base}/#${ses.id}`);
  await sleep(700);

  // Run browser-side Transcript / AssistantView tests with real computed CSS inside the loaded app
  const suiteRes = await page.eval(`(async () => {
    const { Transcript, isUserReplyText } = await import('/js/transcript.js');
    const { questionCard } = await import('/js/question.js');
    const question = 'Push both changes? ' + 'long-file-name.rs '.repeat(16);
    const options = [{ label: 'Push both' }, { label: 'Keep local' }];
    const display = { type: 'question.display', source: 'codex', id: 'display', questions: [{ question, options }] };
    const sample = questionCard({ ...display, title: question + '\\n- Push both\\n- Keep local' });
    if (sample.querySelectorAll('details').length !== 1 || sample.querySelector('details').open ||
        sample.querySelectorAll('li').length !== 2 || sample.querySelector('button, input, textarea') ||
        !sample.querySelector('.ask-reply') || !sample.textContent.includes('long-file-name.rs') ||
        sample.querySelector('.ask-q > .ask-text').textContent !== 'Push both changes?') throw new Error('Read-only question layout');
    const distinct = questionCard({ ...display, title: 'Keep this extra context' });
    if (!distinct.textContent.includes('Keep this extra context')) throw new Error('Missing question context');
    const { Attachments } = await import('/js/attachments.js');
    const { syncReplyButtons } = await import('/js/question.js');
    let sends = 0;
    const draft = new Attachments({ onChange: (items) => syncReplyButtons(picker, items) });
    const picker = questionCard({ ...display, questions: [...display.questions, { question: 'When?', options: [{ label: 'Later' }] }] }, {
      draft: { items: draft.items, pick: (...args) => draft.toggleReply(...args) },
      onSend: () => sends++,
    });
    const [a, b, later] = picker.querySelectorAll('.ask-pick');
    a.click();
    if (a.getAttribute('aria-pressed') !== 'true' || !draft.promptWithReplies('').text.includes('Push both')) throw new Error('Reply-only draft');
    b.click();
    later.click();
    const withNote = draft.promptWithReplies('extra note');
    if (sends || draft.count !== 2 || draft.files.length || draft.todoTags().length || withNote.sent.length ||
        a.getAttribute('aria-pressed') !== 'false' || !withNote.text.includes('Keep local') ||
        !withNote.text.includes('Later') || !withNote.text.endsWith('extra note')) throw new Error('Reply draft replacement');
    b.click();
    draft.remove(0);
    if (draft.count || picker.querySelector('[aria-pressed="true"]')) throw new Error('Reply draft removal');
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const waitMd = () => new Promise((r) => setTimeout(r, 120));

    // Mount a visible test log container matching .transcript so real style.css rules apply
    const host = document.createElement('div');
    host.id = 'steer-test-host';
    host.className = 'transcript';
    host.style.cssText = 'position:fixed;inset:48px 16px 16px 16px;z-index:9999;background:var(--bg);border:1px solid var(--line);overflow:auto;padding:16px;';
    document.body.appendChild(host);

    const visibleChildren = (msgEl) => {
      const blocks = msgEl.querySelector('.blocks');
      return [...blocks.children]
        .filter((el) => getComputedStyle(el).display !== 'none')
        .map((el) => ({
          cls: el.className,
          text: el.textContent.replace(/\\s+/g, ' ').trim(),
        }));
    };

    const applyEv = (v, ev) => {
      switch (ev.type) {
        case 'thinking.start': v.thinkingStart(ev.t); break;
        case 'thinking.delta': v.thinking(ev.text, ev.t); break;
        case 'thinking.end': v.thinkingEnd(ev.t); break;
        case 'text.delta': v.text(ev.text, ev.t, ev.tEnd); break;
        case 'tool.call': v.tool(ev); break;
        case 'tool.result': v.toolResult(ev); break;
        case 'steer': v.steer(ev); break;
        case 'steer.read': v.steerRead(ev.ids); break;
        case 'steer.queued': v.steerQueued(ev.ids); break;
        case 'question.request': v.question(ev); break;
        case 'question.resolved': v.questionDone(ev); break;
        default: if (ev.type.startsWith('lab.')) v.lab(ev);
      }
    };

    const stats = { time: 4.2, tokIn: 120, tokOut: 80, tools: 8, rank: 'S' };
    const results = {};

    // ── 1. Normal turn (no steer): expanded while live, folds on completed finish(), distinct close pill ──
    {
      host.innerHTML = '';
      const tr = new Transcript(host);
      tr.sid = 'test-ses-1';
      tr.addUser('通常の指示', { power: 0, mult: 1, lines: 1 });
      const v = tr.startAssistant('Mock');
      v.turnId = 'turn-normal-1';
      applyEv(v, { type: 'thinking.start', t: 1 });
      applyEv(v, { type: 'thinking.delta', text: 'thinking...' });
      applyEv(v, { type: 'thinking.end', t: 2 });
      applyEv(v, { type: 'tool.call', id: 't1', name: 'read_file', args: { path: 'a.js' } });
      applyEv(v, { type: 'tool.result', id: 't1', ok: true, output: 'ok' });
      applyEv(v, { type: 'text.delta', text: '途中のつぶやき（畳まれるべき）' });
      await waitMd();
      await raf();
      const visWhileLive = visibleChildren(v.root);
      const liveTopRow = v.root.querySelector(':scope > .turn-work');
      const liveExpanded = !!liveTopRow && liveTopRow.tagName === 'DIV' && liveTopRow.classList.contains('open') && !v.root.classList.contains('work-folded');
      // Clicking the outer expanded divider row must NOT close the work
      liveTopRow.click();
      await raf();
      const stillOpenAfterRowClick = !v.root.classList.contains('work-folded');
      applyEv(v, { type: 'tool.call', id: 't2', name: 'edit_file', args: { path: 'a.js' } });
      applyEv(v, { type: 'tool.result', id: 't2', ok: true, output: 'ok' });
      applyEv(v, { type: 'text.delta', text: '最終の返事です。' });
      v.finish(stats);
      await waitMd();
      await raf();
      const topBar = v.root.querySelector(':scope > .turn-work');
      const segBars = v.root.querySelectorAll('.blocks > .turn-work');
      const visFolded = visibleChildren(v.root);
      const bottomBeforeOpen = v.root.querySelectorAll('.turn-work-bottom').length;
      const collapsedIsBtn = !!topBar && topBar.tagName === 'BUTTON' && topBar.getAttribute('aria-expanded') === 'false';
      const collapsedNoLiveText = !!topBar && !topBar.textContent.includes('いま:') && !topBar.textContent.includes('作業中') && !topBar.textContent.includes('回答を書いています');
      topBar.focus();
      topBar.click();
      await raf();
      const topOpened = v.root.querySelector(':scope > .turn-work');
      const expandedTopIsDiv = !!topOpened && topOpened.tagName === 'DIV' && topOpened.classList.contains('open');
      const topCloseBtn = topOpened && topOpened.querySelector('button.tw-close');
      const focusMovedToClose = !!topCloseBtn && document.activeElement === topCloseBtn && topCloseBtn.getAttribute('aria-expanded') === 'true';
      const visOpened = visibleChildren(v.root);
      const bottomWhileOpen = v.root.querySelectorAll('.turn-work-bottom').length;
      const bottomEl = v.root.querySelector('.turn-work-bottom');
      const bottomIsDivWithBtn = !!bottomEl && bottomEl.tagName === 'DIV' && !!bottomEl.querySelector('button.tw-close');
      const bottomBeforeFinal = !!bottomEl && !!bottomEl.nextElementSibling && bottomEl.nextElementSibling.classList.contains('final');
      // Clicking outer expanded row does nothing; clicking .tw-close closes and restores focus to collapsed <button>
      topOpened.click();
      await raf();
      const openAfterOuterClick = !v.root.classList.contains('work-folded');
      topCloseBtn.click();
      await raf();
      const topAfterClose = v.root.querySelector(':scope > .turn-work');
      const focusReturnedToOpen = !!topAfterClose && topAfterClose.tagName === 'BUTTON' && document.activeElement === topAfterClose;
      const visRefolded = visibleChildren(v.root);
      const bottomAfterClose = v.root.querySelectorAll('.turn-work-bottom').length;

      // Manual fold while live stays folded across new events; aborted/failed/interrupted turns stay expanded
      const vMan = tr.startAssistant('Mock');
      vMan.turnId = 'turn-manual-live';
      applyEv(vMan, { type: 'tool.call', id: 'm1', name: 'read_file', args: { path: 'm.js' } });
      applyEv(vMan, { type: 'tool.result', id: 'm1', ok: true, output: 'ok' });
      await raf();
      vMan.root.querySelector(':scope > .turn-work .tw-close').click();
      await raf();
      applyEv(vMan, { type: 'tool.call', id: 'm2', name: 'edit_file', args: { path: 'm.js' } });
      applyEv(vMan, { type: 'tool.result', id: 'm2', ok: true, output: 'ok' });
      await raf();
      const manualFoldKeptLive = vMan.root.classList.contains('work-folded');
      const manualLivePreview = (vMan.root.querySelector(':scope > .turn-work')?.textContent || '').includes('いま:');

      // Same-frame steer + new tool right after manual single-bar close:
      // pre-steer segment keeps manual close; brand-new post-steer segment stays expanded (both live and after session switch!)
      const vSplit = tr.startAssistant('Mock');
      vSplit.turnId = 'turn-sameframe-split';
      const splitEvs = [
        { type: 'tool.call', id: 'sp1', name: 'read_file', args: { path: 'pre.js' } },
        { type: 'tool.result', id: 'sp1', ok: true, output: 'ok' },
      ];
      for (const ev of splitEvs) applyEv(vSplit, ev);
      await raf();
      vSplit.root.querySelector(':scope > .turn-work .tw-close').click();
      // Same frame: steer + post-steer tool arrive BEFORE the next paintWork frame
      const postSplitEvs = [
        { type: 'steer', id: 'sps1', text: '追加の確認お願いします' },
        { type: 'steer.read', ids: ['sps1'] },
        { type: 'tool.call', id: 'sp2', name: 'edit_file', args: { path: 'post.js' } },
        { type: 'tool.result', id: 'sp2', ok: true, output: 'ok' },
      ];
      for (const ev of postSplitEvs) applyEv(vSplit, ev);
      await raf();
      const splitSegTops = [...vSplit.root.querySelectorAll('.blocks > .turn-work.seg-work:not(.turn-work-bottom)')];
      const splitSeg0Closed = splitSegTops.length === 2 && splitSegTops[0].tagName === 'BUTTON' && splitSegTops[0].getAttribute('aria-expanded') === 'false';
      const splitSeg1Open = splitSegTops.length === 2 && splitSegTops[1].tagName === 'DIV' && splitSegTops[1].classList.contains('open');

      // Re-render the same session+turn (simulating session switch back while still running)
      const vSplitBack = tr.startAssistant('Mock');
      vSplitBack.turnId = 'turn-sameframe-split';
      vSplitBack.drawStored([...splitEvs, ...postSplitEvs], applyEv);
      await raf();
      const backSegTops = [...vSplitBack.root.querySelectorAll('.blocks > .turn-work.seg-work:not(.turn-work-bottom)')];
      const backSeg0Closed = backSegTops.length === 2 && backSegTops[0].tagName === 'BUTTON';
      const backSeg1Open = backSegTops.length === 2 && backSegTops[1].tagName === 'DIV' && backSegTops[1].classList.contains('open');

      // Short 1-tool expanded turn shows top close bar ONLY (no bottom close bar);
      // opening its <details> reveals the bottom close bar, and closing <details> removes it again.
      const vShort = tr.startAssistant('Mock');
      applyEv(vShort, { type: 'tool.call', id: 'sh1', name: 'read_file', args: { path: 'short.js' } });
      applyEv(vShort, { type: 'tool.result', id: 'sh1', ok: true, output: 'line 1\\nline 2\\nline 3' });
      await raf();
      const shortBottomClosedDetails = vShort.root.querySelectorAll('.turn-work-bottom').length;
      const shortDetail = vShort.root.querySelector('details.tool');
      shortDetail.open = true;
      shortDetail.dispatchEvent(new Event('toggle'));
      await raf();
      const shortBottomOpenDetails = vShort.root.querySelectorAll('.turn-work-bottom').length;
      shortDetail.open = false;
      shortDetail.dispatchEvent(new Event('toggle'));
      await raf();
      const shortBottomReclosedDetails = vShort.root.querySelectorAll('.turn-work-bottom').length;

      const vAbort = tr.startAssistant('Mock');
      applyEv(vAbort, { type: 'tool.call', id: 'ab1', name: 'read_file', args: { path: 'ab.js' } });
      applyEv(vAbort, { type: 'tool.result', id: 'ab1', ok: true, output: 'ok' });
      applyEv(vAbort, { type: 'text.delta', text: '途中で止まりました' });
      vAbort.finish({ ...stats, aborted: true });
      await raf();
      const abortedStaysOpen = !vAbort.root.classList.contains('work-folded');
      const abortedHasNoLiveLabel = !vAbort.root.querySelector(':scope > .turn-work .tw-live');

      const vFail = tr.startAssistant('Mock');
      applyEv(vFail, { type: 'tool.call', id: 'f1', name: 'read_file', args: { path: 'f.js' } });
      applyEv(vFail, { type: 'tool.result', id: 'f1', ok: false, output: 'err' });
      vFail.finish({ ...stats, failed: true, outcome: 'interrupted' });
      await raf();
      const failedStaysOpen = !vFail.root.classList.contains('work-folded');

      // Reopen a completed turn and confirm manual preference survives re-rendering the same session+turn
      topAfterClose.click();
      await raf();
      const vReopen = tr.startAssistant('Mock');
      vReopen.turnId = 'turn-normal-1';
      vReopen.stored = true;
      vReopen.drawStored([
        { type: 'tool.call', id: 't1', name: 'read_file', args: { path: 'a.js' } },
        { type: 'tool.result', id: 't1', ok: true, output: 'ok' },
        { type: 'text.delta', text: '最終の返事です。' },
      ], applyEv);
      vReopen.finish({ ...stats, outcome: 'ok' });
      await raf();
      const prefKeptAcrossSwitch = !vReopen.root.classList.contains('work-folded');

      results.normal = {
        liveExpanded,
        liveHasMid: visWhileLive.some((x) => x.text.includes('途中のつぶやき')),
        stillOpenAfterRowClick,
        hasTopBar: !!topBar,
        collapsedIsBtn,
        collapsedNoLiveText,
        expandedTopIsDiv,
        focusMovedToClose,
        openAfterOuterClick,
        focusReturnedToOpen,
        bottomIsDivWithBtn,
        segBarCount: segBars.length,
        visFolded,
        visOpenedCount: visOpened.length,
        visOpenedHasMid: visOpened.some((x) => x.text.includes('途中のつぶやき')),
        visRefoldedCount: visRefolded.length,
        bottomBeforeOpen,
        bottomWhileOpen,
        bottomBeforeFinal,
        bottomAfterClose,
        manualFoldKeptLive,
        manualLivePreview,
        splitSeg0Closed,
        splitSeg1Open,
        backSeg0Closed,
        backSeg1Open,
        shortBottomClosedDetails,
        shortBottomOpenDetails,
        shortBottomReclosedDetails,
        abortedStaysOpen,
        abortedHasNoLiveLabel,
        failedStaysOpen,
        prefKeptAcrossSwitch,
      };
    }

    // Build a realistic 4-steer event timeline (mirrors user screenshot scenario)
    const steerEvents = [
      { type: 'thinking.start', t: 1 },
      { type: 'thinking.delta', text: 'plan step 1' },
      { type: 'thinking.end', t: 2 },
      { type: 'tool.call', id: 't1', name: 'read_file', args: { path: 'set1.js' } },
      { type: 'tool.result', id: 't1', ok: true, output: 'ok' },
      { type: 'text.delta', text: '最初の途中つぶやき（畳まれるべき）' },
      { type: 'tool.call', id: 't2', name: 'edit_file', args: { path: 'set1.js' } },
      { type: 'tool.result', id: 't2', ok: true, output: 'ok' },

      { type: 'steer', id: 's1', text: 'わくわくだ〜今はどう？' },
      { type: 'steer.read', ids: ['s1'] },
      { type: 'thinking.start', t: 3 },
      { type: 'thinking.delta', text: 'reply to steer 1' },
      { type: 'thinking.end', t: 4 },
      { type: 'text.delta', text: 'AI返事1: 今 set1 の半分です！続けますね。' },
      { type: 'tool.call', id: 't3', name: 'run_command', args: { command: 'npm test' } },
      { type: 'tool.result', id: 't3', ok: true, output: 'ok' },
      { type: 'text.delta', text: 'ツール間の途中つぶやき（畳まれるべき）' },
      { type: 'tool.call', id: 't4', name: 'edit_file', args: { path: 'set1-b.js' } },
      { type: 'tool.result', id: 't4', ok: true, output: 'ok' },

      { type: 'steer', id: 's2', text: '経過教えてね〜' },
      { type: 'steer.read', ids: ['s2'] },
      { type: 'tool.call', id: 't5', name: 'read_file', args: { path: 'status.txt' } },
      { type: 'tool.result', id: 't5', ok: true, output: 'ok' },
      { type: 'text.delta', text: 'AI返事2: 確認しました！あと少しで終わります。' },
      { type: 'tool.call', id: 't6', name: 'edit_file', args: { path: 'set1-c.js' } },
      { type: 'tool.result', id: 't6', ok: true, output: 'ok' },

      { type: 'steer', id: 's3', text: '進捗確認の時間ですー' },
      { type: 'steer.read', ids: ['s3'] },
      { type: 'text.delta', text: 'AI返事3: set1 の最終テスト中です！' },
      { type: 'tool.call', id: 't7', name: 'run_command', args: { command: 'node test.js' } },
      { type: 'tool.result', id: 't7', ok: true, output: 'ok' },

      { type: 'steer', id: 's4', text: '一旦 set1 終わったら止めてくれ〜' },
      { type: 'steer.read', ids: ['s4'] },
      { type: 'text.delta', text: 'AI返事4: 了解です！set1 が終わったら止めますね。' },
      { type: 'tool.call', id: 't8', name: 'edit_file', args: { path: 'done.txt' } },
      { type: 'tool.result', id: 't8', ok: true, output: 'ok' },
      { type: 'thinking.start', t: 5 },
      { type: 'thinking.delta', text: 'wrap up' },
      { type: 'thinking.end', t: 6 },
      { type: 'text.delta', text: '最終返答: set1 が完了したのでここで止めました！' },
    ];

    // ── 2. Live streaming 4-steer turn ──
    {
      host.innerHTML = '';
      const tr = new Transcript(host);
      tr.addUser('set1〜set3 を進めてください', { power: 0, mult: 1, lines: 1 });
      const v = tr.startAssistant('Mock');
      let midLiveCheck = null;
      for (let i = 0; i < steerEvents.length; i++) {
        applyEv(v, steerEvents[i]);
        // Right after t4 starts (mid-turn, before steer 2), verify AI返事1 stays visible live!
        if (steerEvents[i].type === 'tool.call' && steerEvents[i].id === 't4') {
          await waitMd();
          await raf();
          midLiveCheck = visibleChildren(v.root);
        }
      }
      v.finish(stats);
      await waitMd();
      await raf();
      const topBar = v.root.querySelector(':scope > .turn-work');
      const segBars = [...v.root.querySelectorAll('.blocks > .turn-work')];
      const visAfterFinish = visibleChildren(v.root);
      // Save view reference for screenshot outside this eval
      window.__steerLiveRoot = v.root;
      window.__steerSegBars = segBars;
      results.live4 = {
        midLiveCheck,
        hasTopBar: !!topBar,
        segBarCount: segBars.length,
        visAfterFinish,
      };
    }

    // ── 3. Race condition: pre-steer text after steer, before steer.read ──
    {
      const raceBox = document.createElement('div');
      raceBox.className = 'transcript';
      raceBox.style.cssText = 'position:fixed;left:-9999px;width:800px;height:600px;';
      document.body.appendChild(raceBox);
      const tr = new Transcript(raceBox);
      const v = tr.startAssistant('Mock');
      const raceEvs = [
        { type: 'tool.call', id: 'r1', name: 'read_file', args: { path: 'x.js' } },
        { type: 'tool.result', id: 'r1', ok: true, output: 'ok' },
        { type: 'steer', id: 'rs1', text: '今はどう？' },
        { type: 'text.delta', text: 'steer前に書きかけていた途中テキスト' },
        { type: 'tool.call', id: 'r2', name: 'edit_file', args: { path: 'x.js' } },
        { type: 'tool.result', id: 'r2', ok: true, output: 'ok' },
        { type: 'steer.read', ids: ['rs1'] },
        { type: 'text.delta', text: 'steerへの本当の返事です！' },
        { type: 'tool.call', id: 'r3', name: 'run_command', args: { command: 'test' } },
        { type: 'tool.result', id: 'r3', ok: true, output: 'ok' },
        { type: 'text.delta', text: '最終完了です。' },
      ];
      for (const ev of raceEvs) applyEv(v, ev);
      v.finish(stats);
      await waitMd();
      await raf();
      results.race = visibleChildren(v.root);
      raceBox.remove();
    }

    // ── 4. drawStored (reload / backlog) + > TURN_SHOW blocks (50 blocks with early steer) ──
    {
      const storeBox = document.createElement('div');
      storeBox.className = 'transcript';
      storeBox.style.cssText = 'position:fixed;left:-9999px;width:800px;height:600px;';
      document.body.appendChild(storeBox);
      const tr = new Transcript(storeBox);
      const v = tr.startAssistant('Mock');
      v.drawStored(steerEvents, applyEv);
      await waitMd();
      await raf();
      const liveBacklogVis = visibleChildren(v.root);
      v.finish(stats);
      await waitMd();
      await raf();
      const visStored = visibleChildren(v.root);

      // Long turn (> 40 blocks) with early steer at block 5 and 45 tools after it
      const longEvs = [];
      for (let k = 0; k < 5; k++) {
        longEvs.push({ type: 'tool.call', id: 'pre' + k, name: 'read_file', args: { path: 'p' + k } });
        longEvs.push({ type: 'tool.result', id: 'pre' + k, ok: true, output: 'ok' });
      }
      longEvs.push({ type: 'steer', id: 'ls1', text: '序盤のsteer' });
      longEvs.push({ type: 'steer.read', ids: ['ls1'] });
      longEvs.push({ type: 'text.delta', text: '序盤steerへの返事' });
      for (let k = 0; k < 45; k++) {
        longEvs.push({ type: 'tool.call', id: 'post' + k, name: 'read_file', args: { path: 'q' + k } });
        longEvs.push({ type: 'tool.result', id: 'post' + k, ok: true, output: 'ok' });
      }
      longEvs.push({ type: 'text.delta', text: '長大ターンの最終返答' });

      const vLong = tr.startAssistant('Mock');
      vLong.drawStored(longEvs, applyEv);
      vLong.finish(stats);
      await waitMd();
      await raf();
      const visLong = visibleChildren(vLong.root);

      // foldWork = false (Worker log)
      const trOff = new Transcript(storeBox);
      trOff.foldWork = false;
      const vOff = trOff.startAssistant('Worker');
      for (const ev of steerEvents) applyEv(vOff, ev);
      vOff.finish(stats);
      await waitMd();
      await raf();
      const offBars = vOff.root.querySelectorAll('.turn-work').length;
      const offVisCount = visibleChildren(vOff.root).length;

      results.stored = { liveBacklogVis, visStored, visLong, offBars, offVisCount };
      storeBox.remove();
    }

    // ── 5. Choice card (.ask-card): work -> explanation -> card (wait -> answered) -> work -> final ──
    {
      const askBox = document.createElement('div');
      askBox.id = 'ask-test-host';
      askBox.className = 'transcript';
      askBox.style.cssText = 'position:fixed;inset:48px 16px 16px 16px;z-index:9998;background:var(--bg);border:1px solid var(--line);overflow:auto;padding:16px;';
      askBox.hidden = true;
      document.body.appendChild(askBox);
      const tr = new Transcript(askBox);
      tr.addUser('原因を調べて方針を提案してください', { power: 0, mult: 1, lines: 1 });
      const v = tr.startAssistant('Mock');
      const askEvsBefore = [
        { type: 'tool.call', id: 'at1', name: 'read_file', args: { path: 'bug.js' } },
        { type: 'tool.result', id: 'at1', ok: true, output: 'ok' },
        { type: 'text.delta', text: '調査中の途中つぶやき（畳まれるべき）' },
        { type: 'tool.call', id: 'at2', name: 'read_file', args: { path: 'cause.js' } },
        { type: 'tool.result', id: 'at2', ok: true, output: 'ok' },
        { type: 'thinking.start', t: 10 },
        { type: 'thinking.delta', text: 'summarize options' },
        { type: 'thinking.end', t: 11 },
        { type: 'text.delta', text: '原因は cause.js の 42 行目です。案A（安全）と案B（高速）のどちらで直しますか？' },
        {
          type: 'question.request',
          id: 'ses:q1',
          source: 'agent',
          model: 'Mock',
          questions: [
            {
              id: 'plan',
              header: '修正方針',
              kind: 'choice',
              question: 'どちらの方針で進めますか？',
              options: [{ label: '案A（安全）' }, { label: '案B（高速）' }],
            },
          ],
        },
      ];
      const askEvsAfter = [
        { type: 'question.resolved', id: 'ses:q1', how: 'answered', answers: { plan: { picked: ['案A（安全）'] } } },
        { type: 'text.delta', text: '了解しました、まず cause.js を編集します（カード後ツール前つぶやき・畳まれるべき）' },
        { type: 'tool.call', id: 'at3', name: 'edit_file', args: { path: 'cause.js' } },
        { type: 'tool.result', id: 'at3', ok: true, output: 'ok' },
        { type: 'tool.call', id: 'at4', name: 'run_command', args: { command: 'npm test' } },
        { type: 'tool.result', id: 'at4', ok: true, output: 'ok' },
        { type: 'text.delta', text: '最終回答: 案A で修正してテストも通りました！' },
      ];
      for (const ev of askEvsBefore) applyEv(v, ev);
      await waitMd();
      await raf();
      askBox.hidden = false;
      const visWhileWaiting = visibleChildren(v.root);
      for (const ev of askEvsAfter) applyEv(v, ev);
      v.finish(stats);
      await waitMd();
      await raf();
      const visAfterAnswer = visibleChildren(v.root);
      const askTopBar = !!v.root.querySelector(':scope > .turn-work');
      const askSegBars = v.root.querySelectorAll('.blocks > .turn-work').length;
      askBox.hidden = true;

      // Mixed turn: 2 choice cards (answered + skipped) + steer + reload (drawStored) + long turn (> 40 blocks)
      const mixedEvs = [
        { type: 'tool.call', id: 'mt1', name: 'read_file', args: { path: 'a.js' } },
        { type: 'tool.result', id: 'mt1', ok: true, output: 'ok' },
        { type: 'text.delta', text: '説明1: まず対象ファイルを選びます。' },
        {
          type: 'question.request',
          id: 'ses:mq1',
          source: 'agent',
          model: 'Mock',
          questions: [{ id: 'target', header: '対象', kind: 'choice', question: '対象は？', options: [{ label: 'web/' }] }],
        },
        { type: 'question.resolved', id: 'ses:mq1', how: 'answered', answers: { target: { picked: ['web/'] } } },
        { type: 'tool.call', id: 'mt2', name: 'read_file', args: { path: 'web/b.js' } },
        { type: 'tool.result', id: 'mt2', ok: true, output: 'ok' },
        { type: 'text.delta', text: '中間のツール間つぶやき（畳まれるべき）' },
        { type: 'tool.call', id: 'mt3', name: 'read_file', args: { path: 'web/c.js' } },
        { type: 'tool.result', id: 'mt3', ok: true, output: 'ok' },
        { type: 'text.delta', text: '説明2: 追加オプションを確認します。' },
        {
          type: 'question.request',
          id: 'ses:mq2',
          source: 'agent',
          model: 'Mock',
          questions: [{ id: 'opt', header: 'オプション', kind: 'choice', question: 'ログも出す？', options: [{ label: 'はい' }] }],
        },
        { type: 'question.resolved', id: 'ses:mq2', how: 'skipped' },
        { type: 'tool.call', id: 'mt4', name: 'edit_file', args: { path: 'web/b.js' } },
        { type: 'tool.result', id: 'mt4', ok: true, output: 'ok' },
        { type: 'steer', id: 'ms1', text: '途中経過どう？' },
        { type: 'steer.read', ids: ['ms1'] },
        { type: 'text.delta', text: 'steer返事: いま最後の確認中です！' },
        { type: 'tool.call', id: 'mt5', name: 'run_command', args: { command: 'node scripts/check.js' } },
        { type: 'tool.result', id: 'mt5', ok: true, output: 'ok' },
        { type: 'text.delta', text: '混在ターンの最終回答です。' },
      ];

      const mixBox = document.createElement('div');
      mixBox.id = 'mixed-test-host';
      mixBox.className = 'transcript';
      mixBox.style.cssText = 'position:fixed;inset:48px 16px 16px 16px;z-index:9997;background:var(--bg);border:1px solid var(--line);overflow:auto;padding:16px;';
      mixBox.hidden = true;
      document.body.appendChild(mixBox);
      const trMix = new Transcript(mixBox);
      trMix.addUser('選択肢2回＋途中指示の混在テスト', { power: 0, mult: 1, lines: 1 });
      const vMixLive = trMix.startAssistant('Mock');
      for (const ev of mixedEvs) applyEv(vMixLive, ev);
      vMixLive.finish(stats);
      await waitMd();
      await raf();
      mixBox.hidden = false;
      const visMixedLive = visibleChildren(vMixLive.root);
      mixBox.hidden = true;

      // Reload (drawStored) of mixedEvs + long turn (> 40 blocks after early choice card)
      const tmpBox = document.createElement('div');
      tmpBox.className = 'transcript';
      tmpBox.style.cssText = 'position:fixed;left:-9999px;width:800px;height:600px;';
      document.body.appendChild(tmpBox);
      const trTmp = new Transcript(tmpBox);
      const vMixStored = trTmp.startAssistant('Mock');
      vMixStored.drawStored(mixedEvs, applyEv);
      vMixStored.finish(stats);
      await waitMd();
      await raf();
      const visMixedStored = visibleChildren(vMixStored.root);

      const longAskEvs = [];
      for (let k = 0; k < 5; k++) {
        longAskEvs.push({ type: 'tool.call', id: 'la-pre' + k, name: 'read_file', args: { path: 'a' + k } });
        longAskEvs.push({ type: 'tool.result', id: 'la-pre' + k, ok: true, output: 'ok' });
      }
      longAskEvs.push({ type: 'text.delta', text: '序盤の選択肢前説明' });
      longAskEvs.push({
        type: 'question.request',
        id: 'ses:lq1',
        source: 'agent',
        model: 'Mock',
        questions: [{ id: 'p', header: '方針', kind: 'choice', question: '進める？', options: [{ label: '進める' }] }],
      });
      longAskEvs.push({ type: 'question.resolved', id: 'ses:lq1', how: 'answered', answers: { p: { picked: ['進める'] } } });
      for (let k = 0; k < 45; k++) {
        longAskEvs.push({ type: 'tool.call', id: 'la-post' + k, name: 'read_file', args: { path: 'b' + k } });
        longAskEvs.push({ type: 'tool.result', id: 'la-post' + k, ok: true, output: 'ok' });
      }
      longAskEvs.push({ type: 'text.delta', text: '長大選択肢ターンの最終回答' });
      const vLongAsk = trTmp.startAssistant('Mock');
      vLongAsk.drawStored(longAskEvs, applyEv);
      vLongAsk.finish(stats);
      await waitMd();
      await raf();
      const visLongAsk = visibleChildren(vLongAsk.root);
      tmpBox.remove();

      results.ask = {
        visWhileWaiting,
        visAfterAnswer,
        askTopBar,
        askSegBars,
        visMixedLive,
        visMixedStored,
        visLongAsk,
      };
    }

    // ── 6. Mid-turn user-facing replies (structured markdown & reactive-wakeup time gap) + bottom close bars ──
    {
      // Unit checks on isUserReplyText
      const unitReply = {
        short1: isUserReplyText('確認します。'),
        short2: isUserReplyText('\`transcript.js\` を読んでみます。'),
        shortTwoBullets: isUserReplyText('方針:\\n- Aを確認\\n- Bを修正'),
        heading: isUserReplyText('### X 投稿文案\\n確認してください。'),
        quote: isUserReplyText('> 引用テキストです'),
        hr: isUserReplyText('前段\\n---\\n後段'),
        table: isUserReplyText('| 項目 | 状態 |\\n|---|---|\\n| テスト | OK |'),
        threeBullets: isUserReplyText('見出し案:\\n- 案1\\n- 案2\\n- 案3'),
        longMultiPara: isUserReplyText('あ'.repeat(140) + '\\n\\n' + 'い'.repeat(140)),
      };

      // 6a. Structured mid-turn reply (e.g. subagent launch -> X post draft -> wakeup -> tools -> final)
      const midEvs = [
        { type: 'tool.call', id: 'm1', name: 'invoke_subagent', args: { role: 'image-generator' }, t: 1000 },
        { type: 'tool.result', id: 'm1', ok: true, output: 'started', t: 1200 },
        { type: 'text.delta', text: '### X 投稿文案\\n\\n> Crunch Code の新機能紹介です。\\n\\n- 案1: 爆速\\n- 案2: 並列\\n- 案3: 安心', t: 1300, tEnd: 1800 },
        { type: 'tool.call', id: 'm2', name: 'read_file', args: { path: 'out.png' }, t: 2000 },
        { type: 'tool.result', id: 'm2', ok: true, output: 'ok', t: 2100 },
        { type: 'text.delta', text: '確認します。', t: 2200, tEnd: 2300 },
        { type: 'tool.call', id: 'm3', name: 'edit_file', args: { path: 'post.md' }, t: 2400 },
        { type: 'tool.result', id: 'm3', ok: true, output: 'ok', t: 2500 },
        { type: 'text.delta', text: '画像も完成しました！', t: 2600, tEnd: 2700 },
      ];
      const midBox = document.createElement('div');
      midBox.id = 'mid-reply-host';
      midBox.className = 'transcript';
      midBox.style.cssText = 'position:fixed;inset:48px 16px 16px 16px;z-index:9996;background:var(--bg);border:1px solid var(--line);overflow:auto;padding:16px;';
      midBox.style.display = 'none';
      document.body.appendChild(midBox);
      const trMid = new Transcript(midBox);
      trMid.addUser('X 投稿文と画像を作ってください', { power: 0, mult: 1, lines: 1 });
      const vMidLive = trMid.startAssistant('Antigravity');
      for (const ev of midEvs) applyEv(vMidLive, ev);
      vMidLive.finish(stats);
      await waitMd();
      await raf();
      midBox.style.display = '';
      const visMidLive = visibleChildren(vMidLive.root);
      const midHasTopBar = !!vMidLive.root.querySelector(':scope > .turn-work');
      const midSegBars = vMidLive.root.querySelectorAll('.blocks > .turn-work').length;
      midBox.style.display = 'none';

      // drawStored of midEvs + long > 40 block turn with early structured mid-reply
      const tmp2 = document.createElement('div');
      tmp2.className = 'transcript';
      tmp2.style.cssText = 'position:fixed;left:-9999px;width:800px;height:600px;';
      document.body.appendChild(tmp2);
      const trTmp2 = new Transcript(tmp2);
      const vMidStored = trTmp2.startAssistant('Antigravity');
      vMidStored.drawStored(midEvs, applyEv);
      vMidStored.finish(stats);
      await waitMd();
      await raf();
      const visMidStored = visibleChildren(vMidStored.root);

      // 6b. Reactive-wakeup time-gap (>= 15s) keeps short intermediate reply, folds fast narration
      const gapEvs = [
        { type: 'tool.call', id: 'g1', name: 'invoke_subagent', args: { role: 'worker' }, t: 1000 },
        { type: 'tool.result', id: 'g1', ok: true, output: 'ok', t: 1200 },
        { type: 'text.delta', text: '画像生成を開始しました！出来上がったらお知らせします。', t: 2000, tEnd: 2500 },
        { type: 'thinking.start', t: 25000 },
        { type: 'thinking.delta', text: 'subagent done', t: 25050 },
        { type: 'thinking.end', t: 25100 },
        { type: 'tool.call', id: 'g2', name: 'read_file', args: { path: 'img.png' }, t: 25200 },
        { type: 'tool.result', id: 'g2', ok: true, output: 'ok', t: 25300 },
        { type: 'text.delta', text: 'すぐ確認します。', t: 25400, tEnd: 25500 },
        { type: 'tool.call', id: 'g3', name: 'edit_file', args: { path: 'done.md' }, t: 25700 },
        { type: 'tool.result', id: 'g3', ok: true, output: 'ok', t: 25800 },
        { type: 'text.delta', text: '完了報告です！', t: 26000, tEnd: 26100 },
      ];
      const vGapLive = trTmp2.startAssistant('Antigravity');
      for (const ev of gapEvs) applyEv(vGapLive, ev);
      vGapLive.finish(stats);
      await waitMd();
      await raf();
      const visGapLive = visibleChildren(vGapLive.root);

      const vGapStored = trTmp2.startAssistant('Antigravity');
      vGapStored.drawStored(gapEvs, applyEv);
      vGapStored.finish(stats);
      await waitMd();
      await raf();
      const visGapStored = visibleChildren(vGapStored.root);

      // Long > 40 block turn with early mid-reply at block 5
      const longMidEvs = [];
      for (let k = 0; k < 5; k++) {
        longMidEvs.push({ type: 'tool.call', id: 'lm-pre' + k, name: 'read_file', args: { path: 'a' + k }, t: 1000 + k * 10 });
        longMidEvs.push({ type: 'tool.result', id: 'lm-pre' + k, ok: true, output: 'ok', t: 1005 + k * 10 });
      }
      longMidEvs.push({ type: 'text.delta', text: '### 序盤の中間報告\\n確認お願いします。', t: 2000, tEnd: 2100 });
      for (let k = 0; k < 45; k++) {
        longMidEvs.push({ type: 'tool.call', id: 'lm-post' + k, name: 'read_file', args: { path: 'b' + k }, t: 3000 + k * 10 });
        longMidEvs.push({ type: 'tool.result', id: 'lm-post' + k, ok: true, output: 'ok', t: 3005 + k * 10 });
      }
      longMidEvs.push({ type: 'text.delta', text: '長大中間返答ターンの最終回答', t: 5000, tEnd: 5100 });
      const vLongMid = trTmp2.startAssistant('Antigravity');
      vLongMid.drawStored(longMidEvs, applyEv);
      vLongMid.finish(stats);
      await waitMd();
      await raf();
      const visLongMid = visibleChildren(vLongMid.root);
      tmp2.remove();

      // 6c. Bottom close bar & scroll stability in BOTH single-bar and segmented-bar modes
      const scrollHost = document.createElement('div');
      scrollHost.id = 'bottom-bar-host';
      scrollHost.className = 'transcript';
      scrollHost.style.cssText = 'position:fixed;left:16px;top:48px;width:900px;height:360px;z-index:9995;background:var(--bg);border:1px solid var(--line);overflow:auto;padding:16px;';
      document.body.appendChild(scrollHost);
      const trSc = new Transcript(scrollHost);
      // Add an older spacer message above so scrollTop > 0 is exercisable
      trSc.addUser('前の質問', { power: 0, mult: 1, lines: 1 });
      const vPrev = trSc.startAssistant('Mock');
      applyEv(vPrev, { type: 'text.delta', text: '前の返答\\n\\n' + '行\\n\\n'.repeat(12) });
      vPrev.finish(stats);

      // Single-bar long turn (16 tools)
      trSc.addUser('長い作業をしてください', { power: 0, mult: 1, lines: 1 });
      const vSingle = trSc.startAssistant('Mock');
      for (let k = 0; k < 16; k++) {
        applyEv(vSingle, { type: 'tool.call', id: 'sb' + k, name: 'read_file', args: { path: 'file-' + k + '.js' } });
        applyEv(vSingle, { type: 'tool.result', id: 'sb' + k, ok: true, output: 'ok' });
      }
      applyEv(vSingle, { type: 'text.delta', text: '単一バーの最終回答です。' });
      vSingle.finish(stats);
      await waitMd();
      await raf();
      const singleTop = vSingle.root.querySelector(':scope > .turn-work');
      singleTop.click();
      await raf();
      const singleTopOpen = vSingle.root.querySelector(':scope > .turn-work');
      const singleBottom = vSingle.root.querySelector('.turn-work-bottom');
      // Scroll so bottom close bar is visible near the middle of the scroll viewport (top bar is above viewport)
      const rootRect = scrollHost.getBoundingClientRect();
      scrollHost.scrollTop += singleBottom.getBoundingClientRect().top - (rootRect.top + 200);
      await raf();
      const singleTopAboveBefore = singleTopOpen.getBoundingClientRect().top < rootRect.top;
      const singleBottomBtn = singleBottom.querySelector('button.tw-close');
      const singleTopBtn = singleTopOpen.querySelector('button.tw-close');
      const singleBottomTextMatches = !!singleBottomBtn && !!singleTopBtn && singleBottomBtn.textContent === singleTopBtn.textContent;
      singleBottomBtn.focus();
      singleBottomBtn.click();
      await raf();
      await raf();
      const singleBottomGone = !vSingle.root.querySelector('.turn-work-bottom');
      const singleClosed = vSingle.root.classList.contains('work-folded');
      const singleTopClosed = vSingle.root.querySelector(':scope > .turn-work');
      const singleBottomFocusReturned = document.activeElement === singleTopClosed;
      const singleTopTopAfter = singleTopClosed.getBoundingClientRect().top;
      const singleTopInView = singleTopTopAfter >= rootRect.top - 2 && singleTopTopAfter <= rootRect.bottom - 20;

      // Segmented-bar long turn (mid-reply + 16 tools in seg 1)
      trSc.addUser('区間別バーの長い作業', { power: 0, mult: 1, lines: 1 });
      const vSeg = trSc.startAssistant('Mock');
      applyEv(vSeg, { type: 'tool.call', id: 'sg-a', name: 'read_file', args: { path: 'a.js' } });
      applyEv(vSeg, { type: 'tool.result', id: 'sg-a', ok: true, output: 'ok' });
      applyEv(vSeg, { type: 'text.delta', text: '### 中間確認\\nこの案で進めます。' });
      for (let k = 0; k < 16; k++) {
        applyEv(vSeg, { type: 'tool.call', id: 'sg-b' + k, name: 'edit_file', args: { path: 'seg-' + k + '.js' } });
        applyEv(vSeg, { type: 'tool.result', id: 'sg-b' + k, ok: true, output: 'ok' });
      }
      applyEv(vSeg, { type: 'text.delta', text: '区間別バーの最終回答です。' });
      vSeg.finish(stats);
      await waitMd();
      await raf();
      const segTops = [...vSeg.root.querySelectorAll('.blocks > .turn-work.seg-work:not(.turn-work-bottom)')];
      const segBottomsBefore = vSeg.root.querySelectorAll('.turn-work-bottom').length;
      const seg2Top = segTops[1];
      seg2Top.click();
      await raf();
      const segTopsOpen = [...vSeg.root.querySelectorAll('.blocks > .turn-work.seg-work:not(.turn-work-bottom)')];
      const seg2TopOpen = segTopsOpen[1];
      const segBottomsOpen = vSeg.root.querySelectorAll('.turn-work-bottom').length;
      const seg2Bottom = vSeg.root.querySelector('.turn-work-bottom');
      const seg2BottomBtn = seg2Bottom && seg2Bottom.querySelector('button.tw-close');
      const seg2TopBtn = seg2TopOpen && seg2TopOpen.querySelector('button.tw-close');
      const seg2BottomMatches = !!seg2BottomBtn && !!seg2TopBtn && seg2BottomBtn.textContent === seg2TopBtn.textContent;
      scrollHost.scrollTop += seg2Bottom.getBoundingClientRect().top - (rootRect.top + 200);
      await raf();
      const seg2TopAboveBefore = seg2TopOpen.getBoundingClientRect().top < rootRect.top;
      // Leave scrollHost open for screenshot right before closing seg2Bottom, then close in next eval
      window.__seg2BottomBtn = seg2BottomBtn;
      window.__vSegRoot = vSeg.root;
      window.__scrollHost = scrollHost;

      results.midAndBottom = {
        unitReply,
        visMidLive,
        visMidStored,
        midHasTopBar,
        midSegBars,
        visGapLive,
        visGapStored,
        visLongMid,
        single: { singleTopAboveBefore, singleBottomTextMatches, singleBottomGone, singleClosed, singleTopInView, singleBottomFocusReturned },
        segOpenState: { segBottomsBefore, segBottomsOpen, seg2BottomMatches, seg2TopAboveBefore },
      };
    }

    // ── 7. Long optimize LAB turn (> TURN_SHOW lines): the card stays on the page, right above the answer ──
    {
      const labBox = document.createElement('div');
      labBox.id = 'lab-test-host';
      labBox.className = 'transcript';
      labBox.style.cssText = 'position:fixed;inset:48px 16px 16px 16px;z-index:10000;background:var(--bg);border:1px solid var(--line);overflow:auto;padding:16px;';
      document.body.appendChild(labBox);
      const trLab = new Transcript(labBox);
      const c = (k) => ({ gen: k, maxGen: 53, candidates: k, verifyPass: k, refutePass: k, confirmPass: k, verified: k, doors: 0 });
      const labEvs = [{ type: 'lab.start', run: 'lab-run-1', track: 'optimize', goal: 'Lower the cost', budgets: {}, models: [], immutable: 1, c: c(0) }];
      for (let k = 1; k <= 53; k++) {
        labEvs.push(k % 2 ? { type: 'lab.gen', gen: k, max: 53, branches: 1, c: c(k) } : { type: 'lab.score', score: 100 - k, baseline: 100, branch: 'g1-b1', c: c(k) });
      }
      labEvs.push({ type: 'lab.end', status: 'done', reason: 'genLimit', verified: 53, doors: 0, bestBranch: 'g1-b1', placesLeft: 0, c: c(53) });
      const answer = { type: 'text.delta', text: 'LABの最終報告です。' };
      const look = (v) => {
        const blocks = v.root.querySelector('.blocks');
        const kids = [...blocks.children];
        const cards = blocks.querySelectorAll('.lab-card');
        const card = cards[0];
        const at = kids.indexOf(card);
        const bottom = kids.findIndex((el) => el.classList.contains('turn-work-bottom'));
        const lines = kids.map((el, i) => (el.classList.contains('sw-line') ? i : -1)).filter((i) => i >= 0);
        const foot = card && card.querySelector('.lab-card-foot');
        return {
          cards: cards.length,
          inFolded: v.folded.some((n) => n === card || (card && n.ghost && n.index === card._bi)),
          shown: !!card && getComputedStyle(card).display !== 'none',
          workFolded: v.root.classList.contains('work-folded'),
          lines: lines.length,
          foldedCount: v.folded.length,
          belowLines: at > Math.max(-1, ...lines),
          bottom,
          bottomBetween: bottom > Math.max(-1, ...lines) && bottom < at,
          beforeFinal: at >= 0 && !!kids[at + 1] && kids[at + 1].classList.contains('final'),
          acts: foot && !foot.hidden ? [...foot.querySelectorAll('[data-lab-act]')].map((b) => b.dataset.labAct).join(',') : '',
          branch: foot ? (foot.querySelector('[data-lab-act="adopt"]') || { dataset: {} }).dataset.labBranch || '' : '',
          pills: card ? [...card.querySelectorAll('.lab-cpill b')].map((b) => b.textContent).join(',') : '',
        };
      };

      trLab.addUser('LAB', { power: 0, mult: 1, lines: 1 });
      const vLab = trLab.startAssistant('Mock');
      vLab.turnId = 'turn-lab-live';
      for (const ev of labEvs.slice(0, -1)) applyEv(vLab, ev);
      await raf();
      const running = look(vLab);
      // folded by hand while it runs: the line says the newest step, not the card's head
      vLab.root.querySelector(':scope > .turn-work .tw-close').click();
      await raf();
      const nowLine = vLab.root.querySelector(':scope > .turn-work .tw-now').textContent;
      const newestLine = [...vLab.root.querySelectorAll('.sw-line .sw-text')].pop().textContent;
      const runningFolded = look(vLab);
      vLab.root.querySelector(':scope > .turn-work').click();
      await raf();
      applyEv(vLab, labEvs[labEvs.length - 1]);
      applyEv(vLab, answer);
      vLab.finish({ ...stats, outcome: 'ok' });
      await waitMd();
      await raf();
      const liveOpen = look(vLab);
      vLab.root.querySelector(':scope > .turn-work .tw-close').click();
      await raf();
      const liveFolded = look(vLab);

      const vLabStored = trLab.startAssistant('Mock');
      vLabStored.turnId = 'turn-lab-stored';
      vLabStored.stored = true;
      vLabStored.drawStored([...labEvs, answer], applyEv);
      vLabStored.finish({ ...stats, outcome: 'ok' });
      await waitMd();
      await raf();
      const storedFolded = look(vLabStored);
      vLabStored.root.querySelector(':scope > .turn-work').click();
      await raf();
      const storedOpen = look(vLabStored);
      let presses = 0;
      while (vLabStored.folded.length && presses++ < 10) {
        vLabStored.root.querySelector('.turn-fold').click();
        await raf();
      }
      const storedRevealed = look(vLabStored);

      // a notice after the answer is folded work too, but the bottom close bar stays above the answer
      const vNote = trLab.startAssistant('Mock');
      for (let k = 0; k < 4; k++) applyEv(vNote, { type: 'tool.call', id: 'nt' + k, name: 'read_file', args: { path: 'n' + k } });
      applyEv(vNote, { type: 'text.delta', text: 'お知らせの前の回答' });
      const note = document.createElement('div');
      note.className = 'notice';
      note.textContent = 'notice';
      vNote.push(note, 'notice');
      await waitMd();
      await raf();
      const noteBottom = vNote.root.querySelector('.turn-work-bottom');
      const noticeBarAboveAnswer = !!noteBottom && noteBottom.nextElementSibling.classList.contains('final');

      results.lab = { running, runningFolded, nowLine, newestLine, liveOpen, liveFolded, storedFolded, storedOpen, storedRevealed, noticeBarAboveAnswer };
    }

    return results;
  })()`);

  // Assertions for Test 7: long LAB turn. Checked first: its host covers the page and has to go before the screenshots
  const lab = suiteRes.lab;
  if (outDir) await page.shot(path.join(outDir, 'lab-card-long.png'));
  await page.eval(`document.getElementById('lab-test-host').remove(); true`);
  const cardKept = (x) => x.cards === 1 && !x.inFolded && x.shown && x.belowLines;
  const labFooter = (x) => x.acts === 'open,adopt,md,json' && x.branch === 'g1-b1' && x.pills === '53,53,53,53,53,0';
  check(cardKept(lab.running) && lab.running.foldedCount > 0 && lab.running.bottomBetween, `Long LAB turn keeps its card under the newest line while it runs (${JSON.stringify(lab.running)})`);
  check(cardKept(lab.runningFolded) && lab.runningFolded.workFolded && !!lab.newestLine && lab.nowLine.includes(lab.newestLine), `Folded LAB turn names its newest line while it runs (${JSON.stringify([lab.nowLine, lab.newestLine])})`);
  check(cardKept(lab.liveOpen) && !lab.liveOpen.workFolded && lab.liveOpen.bottomBetween && lab.liveOpen.beforeFinal, `Unfolded LAB turn: lines, bottom close bar, card, answer (${JSON.stringify(lab.liveOpen)})`);
  check(cardKept(lab.liveFolded) && lab.liveFolded.workFolded && lab.liveFolded.bottom === -1 && lab.liveFolded.beforeFinal, `Folded LAB turn still shows its card right above the answer (${JSON.stringify(lab.liveFolded)})`);
  check(labFooter(lab.liveOpen), `LAB card footer offers the best branch g1-b1 (${lab.liveOpen.acts} / ${lab.liveOpen.branch})`);
  check(cardKept(lab.storedFolded) && lab.storedFolded.workFolded && lab.storedFolded.foldedCount > 0 && lab.storedFolded.beforeFinal && labFooter(lab.storedFolded), `Reloaded LAB turn shows card, Cascade bar and footer at once (${JSON.stringify(lab.storedFolded)})`);
  check(cardKept(lab.storedOpen) && lab.storedOpen.bottomBetween && lab.storedOpen.beforeFinal, `Reloaded LAB turn unfolded: card under the lines and the bottom close bar (${JSON.stringify(lab.storedOpen)})`);
  check(
    cardKept(lab.storedRevealed) && lab.storedRevealed.foldedCount === 0 && lab.storedRevealed.lines === 54 && lab.storedRevealed.bottomBetween && lab.storedRevealed.beforeFinal && labFooter(lab.storedRevealed),
    `Showing every older line of a reloaded LAB turn adds no second card (${JSON.stringify(lab.storedRevealed)})`,
  );
  check(lab.noticeBarAboveAnswer, 'A notice after the answer leaves the bottom close bar above the answer');

  // Assertions for Test 1: Normal turn
  const n = suiteRes.normal;
  check(n.liveExpanded && n.liveHasMid && n.stillOpenAfterRowClick, 'Live turn starts expanded and outer close row click does not fold it');
  check(n.hasTopBar && n.segBarCount === 0 && n.collapsedIsBtn && n.collapsedNoLiveText, 'Completed turn folds to 1 top <button class="turn-work"> without live wording');
  check(n.visFolded.length === 1 && n.visFolded[0].text.includes('最終の返事です'), `Normal turn folded shows only final answer (${JSON.stringify(n.visFolded.map((x) => x.text))})`);
  check(n.expandedTopIsDiv && n.focusMovedToClose && n.openAfterOuterClick && n.focusReturnedToOpen, 'Expanded bar is a non-clickable <div> with .tw-close pill and preserves keyboard focus');
  check(n.visOpenedHasMid && n.visOpenedCount >= 5, `Normal turn expanded reveals intermediate text & tools (count=${n.visOpenedCount})`);
  check(n.bottomBeforeOpen === 0 && n.bottomWhileOpen === 1 && n.bottomIsDivWithBtn && n.bottomBeforeFinal && n.bottomAfterClose === 0, 'Normal turn shows 1 bottom close pill right before final answer only while expanded');
  check(n.visRefoldedCount === 1, 'Normal turn re-folds cleanly');
  check(n.manualFoldKeptLive && n.manualLivePreview, 'Manual fold while live stays folded across new tools and keeps 1-line live preview');
  check(n.splitSeg0Closed && n.splitSeg1Open && n.backSeg0Closed && n.backSeg1Open, 'Same-frame steer+tool keeps pre-steer manual fold and leaves new post-steer segment open (live and after session switch)');
  check(n.shortBottomClosedDetails === 0 && n.shortBottomOpenDetails === 1 && n.shortBottomReclosedDetails === 0, 'Short 1-tool work omits bottom close bar until its <details> is opened');
  check(n.abortedStaysOpen && n.abortedHasNoLiveLabel && n.failedStaysOpen, 'Aborted/failed/interrupted turns stay expanded without live indicator');
  check(n.prefKeptAcrossSwitch, 'Manual open preference is preserved across session/turn re-render');

  // Assertions for Test 2: Live 4-steer turn
  const l = suiteRes.live4;
  check(!l.hasTopBar && l.segBarCount === 7, `4-steer turn uses inline segment bars only (topBar=${l.hasTopBar}, segBars=${l.segBarCount})`);
  check(
    l.midLiveCheck.some((x) => x.text.includes('わくわくだ〜今はどう？')) &&
      l.midLiveCheck.some((x) => x.text.includes('AI返事1')) &&
      l.midLiveCheck.some((x) => x.text.includes('最初の途中つぶやき')) &&
      l.midLiveCheck.some((x) => x.text.includes('ツール間の途中つぶやき')),
    `Mid-turn live streaming keeps earlier segments and current work expanded (${JSON.stringify(l.midLiveCheck.map((x) => x.text))})`,
  );

  // Verify exact chronological order of all 4 steers + 4 replies + final answer
  const texts = l.visAfterFinish.map((x) => x.text);
  const expectedOrder = [
    'わくわくだ〜今はどう？',
    'AI返事1',
    '経過教えてね〜',
    'AI返事2',
    '進捗確認の時間ですー',
    'AI返事3',
    '一旦 set1 終わったら止めてくれ〜',
    'AI返事4',
    '最終返答',
  ];
  const indices = expectedOrder.map((needle) => texts.findIndex((t) => t.includes(needle)));
  const strictlyIncreasing = indices.every((idx, i) => idx >= 0 && (i === 0 || idx > indices[i - 1]));
  check(strictlyIncreasing, `4-steer turn keeps all 4 steers, 4 replies, and final answer in chronological order (indices=${JSON.stringify(indices)})`);
  check(
    !texts.some((t) => t.includes('最初の途中つぶやき')) && !texts.some((t) => t.includes('ツール間の途中つぶやき')),
    'Intermediate narration blocks stay folded in 4-steer turn',
  );

  // Screenshot 1: 4-steer turn folded
  if (outDir) await page.shot(path.join(outDir, 'steer-live-folded.png'));

  // Toggle ONLY the 3rd segment bar (the one between AI返事1 and steer 2 containing t3, narration, t4)
  const segToggle = await page.eval(`(async () => {
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const vis = () => [...window.__steerLiveRoot.querySelector('.blocks').children]
      .filter((el) => getComputedStyle(el).display !== 'none')
      .map((el) => el.textContent.replace(/\\s+/g, ' ').trim());
    const btn = window.__steerSegBars[2]; // segment between AI返事1 and steer 2
    btn.click();
    await raf();
    const afterOpen = vis();
    return { afterOpen };
  })()`);
  check(
    segToggle.afterOpen.some((t) => t.includes('ツール間の途中つぶやき')) && !segToggle.afterOpen.some((t) => t.includes('最初の途中つぶやき')),
    'Clicking one inline segment bar expands ONLY that segment',
  );
  if (outDir) await page.shot(path.join(outDir, 'steer-seg-opened.png'));

  // Close that segment bar again via its .tw-close pill (outer row click must NOT close) and remove the overlay host
  const segClosed = await page.eval(`(async () => {
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const segRows = [...window.__steerLiveRoot.querySelectorAll('.blocks > .turn-work.seg-work:not(.turn-work-bottom)')];
    const openRow = segRows[2];
    openRow.click();
    await raf();
    const stayedOpenOnRowClick = openRow.classList.contains('open');
    openRow.querySelector('button.tw-close').click();
    await raf();
    const hasNarr = [...window.__steerLiveRoot.querySelector('.blocks').children]
      .filter((el) => getComputedStyle(el).display !== 'none')
      .some((el) => el.textContent.includes('ツール間の途中つぶやき'));
    document.getElementById('steer-test-host')?.remove();
    return { stayedOpenOnRowClick, hasNarr };
  })()`);
  check(segClosed.stayedOpenOnRowClick && !segClosed.hasNarr, 'Expanded segment outer click does nothing; clicking .tw-close folds that segment back');

  // Assertions for Test 3: Race condition
  const raceTexts = suiteRes.race.map((x) => x.text);
  check(
    !raceTexts.some((t) => t.includes('steer前に書きかけていた途中テキスト')) &&
      raceTexts.some((t) => t.includes('steerへの本当の返事です！')) &&
      raceTexts.some((t) => t.includes('最終完了です。')),
    `Pre-steer text before steer.read stays folded; post-read reply & final answer show (${JSON.stringify(raceTexts)})`,
  );

  // Assertions for Test 4: drawStored, long turn (> TURN_SHOW), and foldWork=false
  const liveBacklogTexts = suiteRes.stored.liveBacklogVis.map((x) => x.text);
  check(
    liveBacklogTexts.some((t) => t.includes('最初の途中つぶやき')) &&
      liveBacklogTexts.some((t) => t.includes('ツール間の途中つぶやき')),
    'drawStored without finish() (live reconnect / backlog) keeps all segments expanded',
  );
  const storedTexts = suiteRes.stored.visStored.map((x) => x.text);
  check(
    JSON.stringify(storedTexts) === JSON.stringify(texts),
    'drawStored (reload/backlog) produces identical visible timeline to live streaming',
  );
  const longTexts = suiteRes.stored.visLong.map((x) => x.text);
  check(
    longTexts.some((t) => t.includes('序盤のsteer')) &&
      longTexts.some((t) => t.includes('序盤steerへの返事')) &&
      longTexts.some((t) => t.includes('長大ターンの最終返答')),
    `Long steered turn (> 40 blocks) preserves early steer + reply + final answer on reload (${JSON.stringify(longTexts)})`,
  );
  check(
    suiteRes.stored.offBars === 0 && suiteRes.stored.offVisCount >= 20,
    `foldWork = false renders all blocks with 0 .turn-work bars (bars=${suiteRes.stored.offBars}, vis=${suiteRes.stored.offVisCount})`,
  );

  // Assertions for Test 5: Choice card (.ask-card) folding & mixed steer + ask-card + reload
  const ak = suiteRes.ask;
  const waitTexts = ak.visWhileWaiting.map((x) => x.text);
  check(
    waitTexts.some((t) => t.includes('原因は cause.js の 42 行目です')) &&
      waitTexts.some((t) => t.includes('どちらの方針で進めますか？')) &&
      waitTexts.some((t) => t.includes('調査中の途中つぶやき')),
    `While choice card waits (live turn), work stays expanded alongside pre-card explanation & card (${JSON.stringify(waitTexts)})`,
  );

  const ansTexts = ak.visAfterAnswer.map((x) => x.text);
  const askOrder = ['原因は cause.js の 42 行目です', '修正方針→案A（安全）', '最終回答: 案A で修正してテストも通りました！'];
  const askIdx = askOrder.map((needle) => ansTexts.findIndex((t) => t.includes(needle)));
  check(
    !ak.askTopBar &&
      ak.askSegBars === 2 &&
      askIdx[0] >= 0 &&
      askIdx[1] > askIdx[0] &&
      askIdx[2] > askIdx[1] &&
      !ansTexts.some((t) => t.includes('調査中の途中つぶやき')) &&
      !ansTexts.some((t) => t.includes('カード後ツール前つぶやき')),
    `Answered choice card keeps explanation + answered card + final answer in order with 2 inline work segments (${JSON.stringify(ansTexts)})`,
  );

  const mixLiveTexts = ak.visMixedLive.map((x) => x.text);
  const mixExpected = ['説明1:', '対象→web/', '説明2:', '答えずに閉じた', '途中経過どう？', 'steer返事:', '混在ターンの最終回答です。'];
  const mixIdx = mixExpected.map((needle) => mixLiveTexts.findIndex((t) => t.includes(needle)));
  const mixOrdered = mixIdx.every((idx, i) => idx >= 0 && (i === 0 || idx > mixIdx[i - 1]));
  check(
    mixOrdered && !mixLiveTexts.some((t) => t.includes('中間のツール間つぶやき')),
    `2 choice cards (answered + skipped) + steer stay visible in chronological order (indices=${JSON.stringify(mixIdx)})`,
  );
  check(
    JSON.stringify(ak.visMixedStored.map((x) => x.text)) === JSON.stringify(mixLiveTexts),
    'drawStored (reload/history restore) of mixed choice-card + steer turn matches live timeline',
  );
  const longAskTexts = ak.visLongAsk.map((x) => x.text);
  check(
    longAskTexts.some((t) => t.includes('序盤の選択肢前説明')) &&
      longAskTexts.some((t) => t.includes('方針')) &&
      longAskTexts.some((t) => t.includes('長大選択肢ターンの最終回答')),
    `Long choice-card turn (> 40 blocks) preserves early explanation + card + final answer on reload (${JSON.stringify(longAskTexts)})`,
  );

  // Screenshots for choice-card cases
  if (outDir) {
    await page.eval(`document.getElementById('ask-test-host').hidden = false; true`);
    await sleep(100);
    await page.shot(path.join(outDir, 'ask-card-folded.png'));
    await page.eval(`document.getElementById('ask-test-host').remove(); document.getElementById('mixed-test-host').hidden = false; true`);
    await sleep(100);
    await page.shot(path.join(outDir, 'ask-steer-mixed.png'));
    await page.eval(`document.getElementById('mixed-test-host').remove(); true`);
  } else {
    await page.eval(`document.getElementById('ask-test-host')?.remove(); document.getElementById('mixed-test-host')?.remove(); true`);
  }

  // Assertions for Test 6: Mid-turn user replies + bottom close bars
  const mb = suiteRes.midAndBottom;
  const ur = mb.unitReply;
  check(
    !ur.short1 && !ur.short2 && !ur.shortTwoBullets && ur.heading && ur.quote && ur.hr && ur.table && ur.threeBullets && ur.longMultiPara,
    `isUserReplyText distinguishes short narration from structured/substantial replies (${JSON.stringify(ur)})`,
  );

  const midLiveTexts = mb.visMidLive.map((x) => x.text);
  check(
    !mb.midHasTopBar &&
      mb.midSegBars === 2 &&
      midLiveTexts.some((t) => t.includes('X 投稿文案')) &&
      midLiveTexts.some((t) => t.includes('画像も完成しました！')) &&
      !midLiveTexts.some((t) => t.includes('確認します。')),
    `Structured mid-turn reply stays visible with 2 segment bars while short narration stays folded (${JSON.stringify(midLiveTexts)})`,
  );
  check(
    JSON.stringify(mb.visMidStored.map((x) => x.text)) === JSON.stringify(midLiveTexts),
    'drawStored (reload) of structured mid-turn reply matches live timeline',
  );

  const gapLiveTexts = mb.visGapLive.map((x) => x.text);
  check(
    gapLiveTexts.some((t) => t.includes('画像生成を開始しました！')) &&
      gapLiveTexts.some((t) => t.includes('完了報告です！')) &&
      !gapLiveTexts.some((t) => t.includes('すぐ確認します。')),
    `Time-gapped (>= 15s) short mid-turn reply stays visible while fast narration stays folded (${JSON.stringify(gapLiveTexts)})`,
  );
  check(
    JSON.stringify(mb.visGapStored.map((x) => x.text)) === JSON.stringify(gapLiveTexts),
    'drawStored (reload) of time-gapped mid-turn reply matches live timeline',
  );

  const longMidTexts = mb.visLongMid.map((x) => x.text);
  check(
    longMidTexts.some((t) => t.includes('序盤の中間報告')) && longMidTexts.some((t) => t.includes('長大中間返答ターンの最終回答')),
    `Long turn (> 40 blocks) preserves early structured mid-turn reply on reload (${JSON.stringify(longMidTexts)})`,
  );

  const sg = mb.single;
  check(
    sg.singleTopAboveBefore && sg.singleBottomTextMatches && sg.singleBottomGone && sg.singleClosed && sg.singleTopInView && sg.singleBottomFocusReturned,
    `Single-bar bottom close button closes work, aligns top bar inside viewport, and restores focus (${JSON.stringify(sg)})`,
  );

  const so = mb.segOpenState;
  check(
    so.segBottomsBefore === 0 && so.segBottomsOpen === 1 && so.seg2BottomMatches && so.seg2TopAboveBefore,
    `Segmented-bar mode shows bottom close bar only on expanded segment (${JSON.stringify(so)})`,
  );

  if (outDir) {
    await page.shot(path.join(outDir, 'bottom-close-bar-open.png'));
  }

  // Click seg2Bottom .tw-close and verify it closes cleanly, brings seg2Top into viewport, and restores focus
  const segCloseRes = await page.eval(`(async () => {
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const rootRect = window.__scrollHost.getBoundingClientRect();
    window.__seg2BottomBtn.focus();
    window.__seg2BottomBtn.click();
    await raf();
    await raf();
    const bottomGone = !window.__vSegRoot.querySelector('.turn-work-bottom');
    const seg2TopClosed = window.__vSegRoot.querySelectorAll('.blocks > .turn-work.seg-work:not(.turn-work-bottom)')[1];
    const focusReturned = document.activeElement === seg2TopClosed;
    const topY = seg2TopClosed.getBoundingClientRect().top;
    const topInView = topY >= rootRect.top - 2 && topY <= rootRect.bottom - 20;
    window.__scrollHost.remove();
    return { bottomGone, topInView, focusReturned };
  })()`);
  check(segCloseRes.bottomGone && segCloseRes.topInView && segCloseRes.focusReturned, `Segmented-bar bottom close button closes segment, keeps top bar in viewport, and restores focus (${JSON.stringify(segCloseRes)})`);

  if (outDir) {
    await page.eval(`document.getElementById('mid-reply-host').style.display = ''; true`);
    await sleep(100);
    await page.shot(path.join(outDir, 'mid-reply-folded.png'));
    await page.eval(`document.getElementById('mid-reply-host').remove(); true`);
  } else {
    await page.eval(`document.getElementById('mid-reply-host')?.remove(); true`);
  }

  // ── 6. Real server E2E with mock/mock-agent ("steer-wait" + POST /steer + reload) ──
  await request(port, 'POST', `/api/sessions/${ses.id}/turn`, {
    content: 'steer-wait please work',
    display: { text: 'steer-wait please work' },
  });
  await sleep(600);
  const steerRes = await request(port, 'POST', `/api/sessions/${ses.id}/steer`, {
    content: '途中経過を教えて！',
    display: { text: '途中経過を教えて！' },
  });
  check(steerRes && steerRes.mode === 'steer', `POST /steer accepted live (${JSON.stringify(steerRes)})`);

  // Wait for turn to finish
  const deadline = Date.now() + 15000;
  let state = 'working';
  while (Date.now() < deadline) {
    await sleep(300);
    const d = await request(port, 'GET', `/api/sessions/${ses.id}`);
    state = d && d.session && d.session.state;
    if (state !== 'working') break;
  }
  check(state === 'done' || state === 'idle', `E2E steer-wait turn finished (${state})`);

  // Reload page to verify real persisted turn rendering
  await page.go(`${base}/#${ses.id}`);
  await sleep(900);
  const e2eVis = await page.eval(`(() => {
    const ai = document.querySelector('#transcript .msg.ai:last-of-type');
    if (!ai) return null;
    return [...ai.querySelector('.blocks').children]
      .filter((el) => getComputedStyle(el).display !== 'none')
      .map((el) => el.textContent.replace(/\\s+/g, ' ').trim());
  })()`);
  check(
    Array.isArray(e2eVis) &&
      e2eVis.some((t) => t.includes('途中経過を教えて！')) &&
      e2eVis.some((t) => t.includes('steered: 途中経過を教えて！')),
    `Reloaded real E2E turn shows steer line and reply in order (${JSON.stringify(e2eVis)})`,
  );
  if (outDir) await page.shot(path.join(outDir, 'steer-reloaded.png'));

  check(page.errors.length === 0, `No browser page errors (${JSON.stringify(page.errors)})`);
  await page.close();
} finally {
  if (browser) await browser.close().catch(() => {});
  keep.stopAll();
}

console.log(`\nsteer-transcript-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
