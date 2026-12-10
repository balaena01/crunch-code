// Headless browser verification for mid-turn steer transcript folding:
//   node scripts/steer-transcript-test.mjs [--port 3953] [--out <scratch-dir>]
// Verifies in a real Chrome/Edge page against an isolated mock test server (never port 3939):
//   1. Normal turn (no steer): intermediate text & tools stay folded under one top .turn-work bar;
//      only the final answer is visible; toggling opens and re-folds all work.
//   2. Live streaming turn with 4 steers + intermediate replies + tools + narration + final answer:
//      each steer's reply stays visible in chronological order (both while streaming and after finish()),
//      intermediate pre-tool narration stays folded inside inline segment .turn-work bars, and toggling
//      one segment bar expands only that segment.
//   3. Pre-steer text arriving after steer but before steer.read stays folded; only the post-read reply shows.
//   4. Reload / drawStored (including > TURN_SHOW blocks) produces the exact same chronological timeline.
//   5. foldWork = false (Worker log) renders every block unfolded with zero .turn-work bars.
//   6. Real server E2E with mock/mock-agent ("steer-wait" + POST /api/sessions/:id/steer) persists across reload.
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
    const { Transcript } = await import('/js/transcript.js');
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
        case 'thinking.delta': v.thinking(ev.text); break;
        case 'thinking.end': v.thinkingEnd(ev.t); break;
        case 'text.delta': v.text(ev.text); break;
        case 'tool.call': v.tool(ev); break;
        case 'tool.result': v.toolResult(ev); break;
        case 'steer': v.steer(ev); break;
        case 'steer.read': v.steerRead(ev.ids); break;
        case 'steer.queued': v.steerQueued(ev.ids); break;
      }
    };

    const stats = { time: 4.2, tokIn: 120, tokOut: 80, tools: 8, rank: 'S' };
    const results = {};

    // ── 1. Normal turn (no steer) ──
    {
      host.innerHTML = '';
      const tr = new Transcript(host);
      tr.addUser('通常の指示', { power: 0, mult: 1, lines: 1 });
      const v = tr.startAssistant('Mock');
      applyEv(v, { type: 'thinking.start', t: 1 });
      applyEv(v, { type: 'thinking.delta', text: 'thinking...' });
      applyEv(v, { type: 'thinking.end', t: 2 });
      applyEv(v, { type: 'tool.call', id: 't1', name: 'read_file', args: { path: 'a.js' } });
      applyEv(v, { type: 'tool.result', id: 't1', ok: true, output: 'ok' });
      applyEv(v, { type: 'text.delta', text: '途中のつぶやき（畳まれるべき）' });
      applyEv(v, { type: 'tool.call', id: 't2', name: 'edit_file', args: { path: 'a.js' } });
      applyEv(v, { type: 'tool.result', id: 't2', ok: true, output: 'ok' });
      applyEv(v, { type: 'text.delta', text: '最終の返事です。' });
      v.finish(stats);
      await waitMd();
      await raf();
      const topBar = v.root.querySelector(':scope > .turn-work');
      const segBars = v.root.querySelectorAll('.blocks > .turn-work');
      const visFolded = visibleChildren(v.root);
      topBar.click();
      await raf();
      const visOpened = visibleChildren(v.root);
      topBar.click();
      await raf();
      const visRefolded = visibleChildren(v.root);
      results.normal = {
        hasTopBar: !!topBar,
        segBarCount: segBars.length,
        visFolded,
        visOpenedCount: visOpened.length,
        visOpenedHasMid: visOpened.some((x) => x.text.includes('途中のつぶやき')),
        visRefoldedCount: visRefolded.length,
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

      results.stored = { visStored, visLong, offBars, offVisCount };
      storeBox.remove();
    }

    return results;
  })()`);

  // Assertions for Test 1: Normal turn
  const n = suiteRes.normal;
  check(n.hasTopBar && n.segBarCount === 0, 'Normal turn has 1 top .turn-work bar and 0 inline bars');
  check(n.visFolded.length === 1 && n.visFolded[0].text.includes('最終の返事です'), `Normal turn folded shows only final answer (${JSON.stringify(n.visFolded.map((x) => x.text))})`);
  check(n.visOpenedHasMid && n.visOpenedCount >= 5, `Normal turn expanded reveals intermediate text & tools (count=${n.visOpenedCount})`);
  check(n.visRefoldedCount === 1, 'Normal turn re-folds cleanly');

  // Assertions for Test 2: Live 4-steer turn
  const l = suiteRes.live4;
  check(!l.hasTopBar && l.segBarCount === 7, `4-steer turn uses inline segment bars only (topBar=${l.hasTopBar}, segBars=${l.segBarCount})`);
  check(
    l.midLiveCheck.some((x) => x.text.includes('わくわくだ〜今はどう？')) &&
      l.midLiveCheck.some((x) => x.text.includes('AI返事1')) &&
      !l.midLiveCheck.some((x) => x.text.includes('最初の途中つぶやき')) &&
      !l.midLiveCheck.some((x) => x.text.includes('ツール間の途中つぶやき')),
    `Mid-turn live streaming keeps steer 1 + AI reply 1 visible while hiding narration (${JSON.stringify(l.midLiveCheck.map((x) => x.text))})`,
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

  // Close that segment bar again and remove the overlay host
  const segClosed = await page.eval(`(async () => {
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    window.__steerSegBars[2].click();
    await raf();
    const hasNarr = [...window.__steerLiveRoot.querySelector('.blocks').children]
      .filter((el) => getComputedStyle(el).display !== 'none')
      .some((el) => el.textContent.includes('ツール間の途中つぶやき'));
    document.getElementById('steer-test-host')?.remove();
    return { hasNarr };
  })()`);
  check(!segClosed.hasNarr, 'Clicking the segment bar again folds that segment back');

  // Assertions for Test 3: Race condition
  const raceTexts = suiteRes.race.map((x) => x.text);
  check(
    !raceTexts.some((t) => t.includes('steer前に書きかけていた途中テキスト')) &&
      raceTexts.some((t) => t.includes('steerへの本当の返事です！')) &&
      raceTexts.some((t) => t.includes('最終完了です。')),
    `Pre-steer text before steer.read stays folded; post-read reply & final answer show (${JSON.stringify(raceTexts)})`,
  );

  // Assertions for Test 4: drawStored, long turn (> TURN_SHOW), and foldWork=false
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
