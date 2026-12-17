// Comprehensive test suite for Swarm multi-window Crunch Mouse isolation and selective turn-wait.
// Uses ONLY isolated CRUNCH_DATA_DIR in CRUNCH_SCRATCH, synthetic git repos, mock-crunch-mouse-swarm.mjs,
// and loopback HTTP MCP. Never touches port 3939, real Mouse binaries, real windows, or real AI APIs.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRATCH_BASE = process.env.CRUNCH_SCRATCH || os.tmpdir();
const RUN_TMP = path.join(SCRATCH_BASE, `swarm-mouse-test-${Date.now().toString(36)}-${process.pid}`);
const ISOLATED_DATA = path.join(RUN_TMP, 'data');
const REPO_DIR = path.join(RUN_TMP, 'repo');
fs.mkdirSync(ISOLATED_DATA, { recursive: true });
fs.mkdirSync(REPO_DIR, { recursive: true });

// Must be set before importing server/settings.js (which reads CRUNCH_DATA_DIR at module load).
process.env.CRUNCH_DATA_DIR = ISOLATED_DATA;
process.env.CRUNCH_TEST_HOOKS = '1';
process.env.CRUNCH_TEST_SWARM_WATCH_POLL_MS = '35';
process.env.CRUNCH_TEST_SWARM_WATCH_MAX_POLL_MS = '120';
process.env.CRUNCH_TEST_SWARM_WATCH_PAUSED_MS = '140';
process.env.CRUNCH_TEST_SWARM_WATCH_NUDGE_MS = '25';
process.env.CRUNCH_TEST_SWARM_WATCH_GAP_MS = '20';

const MOCK_SWARM_MOUSE = path.join(ROOT, 'scripts', 'fixtures', 'mock-crunch-mouse-swarm.mjs');
const WIN_A = 'win:28b0bc6:42920:134412141438256530';
const WIN_B = 'win:28b0bc7:42920:134412141438256530';
const WIN_C = 'win:28b0bc8:42920:134412141438256530';
const WIN_PARENT = 'win:28b0bc9:5151:1700000001';

const {
  cursorSessionLabel,
  normalizePixelDigest,
  normalizeSwarmMouseIdentity,
  parseToolJson,
  swarmMouseAgentId,
  ComputerUseClient,
} = await import('../server/computer-use.js');
const {
  ComputerUseHost,
  computerUseKit,
} = await import('../server/computer-use-mcp.js');
const { computerUseMcpRules } = await import('../server/prompt.js');
const { SwarmHost } = await import('../server/swarm/host.js');
const { mcpRoute } = await import('../server/swarm/mcp.js');
const { normalizeUiTree, evaluateWatch } = await import('../server/swarm/watch.js');
const { mcpClient } = await import('./fixtures/fake-mcp-client.mjs');

let passed = 0;
let failed = 0;
function check(ok, label, detail = '') {
  if (ok) {
    passed++;
    console.log(`ok   ${label}`);
  } else {
    failed++;
    console.error(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function initTempGitRepo(dir) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), 'test repo\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

function parseJsonLine(text) {
  const first = String(text || '').split('\n')[0];
  return JSON.parse(first);
}

try {
  // ── 1. Unit tests: Swarm identity, cursor labels, prompt rules, UI tree matching ──
  {
    check(cursorSessionLabel({ seq: 170 }) === 'No.170', 'cursorSessionLabel preserves normal session No.170');
    check(cursorSessionLabel({ kind: 'gm' }) === 'GM', 'cursorSessionLabel preserves GM');
    check(cursorSessionLabel({}) === 'AI', 'cursorSessionLabel preserves AI fallback');
    check(cursorSessionLabel({ seq: 170 }, { agentId: 'A' }) === 'A No.170', 'cursorSessionLabel formats Swarm worker A No.170');
    check(cursorSessionLabel({ seq: 170 }, { agentId: 'b' }) === 'B No.170', 'cursorSessionLabel uppercases Swarm worker B No.170');
    check(cursorSessionLabel({}, { agentId: 'C' }) === 'C AI', 'cursorSessionLabel formats Swarm worker without seq as C AI');
    check(cursorSessionLabel({ seq: 170 }, { agentId: 'Z' }) === 'No.170', 'cursorSessionLabel ignores invalid worker letter Z');
    check(cursorSessionLabel({ seq: 170 }, { agentId: 'A#1' }) === 'No.170', 'cursorSessionLabel rejects spoofed worker label with #');

    const idA1 = swarmMouseAgentId({ sessionId: 'sess170', runId: 's111111', agentId: 'A' });
    const idB1 = swarmMouseAgentId({ sessionId: 'sess170', runId: 's111111', agentId: 'B' });
    const idA2 = swarmMouseAgentId({ sessionId: 'sess170', runId: 's222222', agentId: 'A' });
    check(idA1 === 'swarm:sess170:s111111:A', 'swarmMouseAgentId builds scoped Swarm agent_id');
    check(idA1 !== idB1 && idA1 !== idA2, 'swarmMouseAgentId separates workers and runs under same parent session');
    check(normalizeSwarmMouseIdentity({ runId: 'bad', agentId: 'A' }) === null, 'normalizeSwarmMouseIdentity rejects invalid runId');
    check(normalizeSwarmMouseIdentity({ runId: 's111111', agentId: 'F' }) === null, 'normalizeSwarmMouseIdentity rejects invalid worker id');

    const soloRules = computerUseMcpRules();
    const soloText = soloRules.join('\n');
    const swarmRules = computerUseMcpRules({ swarm: { agentId: 'B', runId: 's111111' } });
    check(!soloRules.some((l) => l.includes('swarm_wait_window')), 'normal session prompt rules do not mention swarm_wait_window');
    check(
      !soloText.includes('observe_only') &&
      !soloText.includes('verify_then_finish_or_take_new_step') &&
      !soloText.includes('after two observations'),
      'prompt rules omit deprecated observe_only / verify_then_finish_or_take_new_step / two-observation wording',
    );
    check(
      soloText.includes('never force focus') &&
      soloText.includes('changed_foreground_window: true') &&
      soloText.includes('batch_actions') &&
      soloText.includes('crop_rect') &&
      soloText.includes('inherit the same `grid` and `crop_rect`') &&
      soloText.includes('changed_regions') &&
      soloText.includes('DeliveryUncertain') &&
      soloText.includes('duplicate suppression') &&
      soloText.includes('get_state') &&
      soloText.includes('explicit user instruction'),
      'prompt rules keep focus side-effect continuation, batch_actions, grid/crop_rect inheritance, changed_regions, and core safety guards',
    );
    check(swarmRules.some((l) => l.includes('Swarm worker B') && l.includes('stale')), 'Swarm prompt rules explain worker B isolation');
    check(swarmRules.some((l) => l.includes('swarm_wait_window') && l.includes('never resumes')), 'Swarm prompt rules distinguish turn wait from human pause');

    // Issue 1 unit tests: u64 pixel_digest precision & rejection
    {
      const p0 = parseToolJson('{"pixel_digest":0,"note":"\\"pixel_digest\\":18446744073709551615"}');
      const pLo = parseToolJson('{"pixel_digest":9007199254740992}');
      const pHi = parseToolJson('{"pixel_digest":9007199254740993}');
      const pMax1 = parseToolJson('{"pixel_digest":18446744073709551614}');
      const pMax = parseToolJson('{"pixel_digest":18446744073709551615}');
      const pOver = parseToolJson('{"pixel_digest":18446744073709551616}');
      const pNull = parseToolJson('{"pixel_digest":null}');
      const pNeg = parseToolJson('{"pixel_digest":-1}');
      const pFloat = parseToolJson('{"pixel_digest":1.5}');
      const pSci = parseToolJson('{"pixel_digest":1e20}');
      check(p0.note === '"pixel_digest":18446744073709551615', 'parseToolJson leaves string literal contents untouched');
      check(normalizePixelDigest(p0.pixel_digest) === 'u64:0', 'normalizePixelDigest accepts u64 zero (0)');
      check(normalizePixelDigest(pLo.pixel_digest) === 'u64:9007199254740992' &&
        normalizePixelDigest(pHi.pixel_digest) === 'u64:9007199254740993' &&
        normalizePixelDigest(pLo.pixel_digest) !== normalizePixelDigest(pHi.pixel_digest),
        'parseToolJson + normalizePixelDigest distinguish 2^53 and 2^53+1');
      check(normalizePixelDigest(pMax1.pixel_digest) !== normalizePixelDigest(pMax.pixel_digest) &&
        normalizePixelDigest(pMax.pixel_digest) === 'u64:18446744073709551615',
        'parseToolJson + normalizePixelDigest preserve u64::MAX precision');
      check(normalizePixelDigest(pOver.pixel_digest) === null, 'normalizePixelDigest rejects u64 overflow (2^64)');
      check(normalizePixelDigest(pNull.pixel_digest) === null && normalizePixelDigest(undefined) === null, 'normalizePixelDigest rejects null and missing');
      check(normalizePixelDigest(pNeg.pixel_digest) === null && normalizePixelDigest(pFloat.pixel_digest) === null &&
        normalizePixelDigest(pSci.pixel_digest) === null && normalizePixelDigest('not-a-u64') === null &&
        normalizePixelDigest('') === null && normalizePixelDigest(true) === null &&
        normalizePixelDigest(9007199254740992) === null,
        'normalizePixelDigest rejects negative, float, scientific, arbitrary string, boolean, and unsafe JS number');
    }

    // Issue 2 unit tests: Rust compact=true (no enabled/offscreen) vs compact=false (root/children)
    const compactTree = {
      compact: true,
      elements: [
        { element_id: 'el-status', control_type: 'Text', name: 'Round 1 Turn 2 Your Turn', rect: [20, 20, 400, 50] },
        { element_id: 'el-play', control_type: 'Button', name: 'Play', patterns: ['Invoke'], rect: [20, 260, 160, 310] },
      ],
    };
    const fullTreeDisabled = {
      root: {
        element_id: 'el-root', control_type: 'Window', name: '', automation_id: '', value: null, supported_patterns: [],
        bounding_rect: { left: 0, top: 0, right: 640, bottom: 360 }, enabled: true, offscreen: false,
        children: [
          { element_id: 'el-status', control_type: 'Text', name: 'Round 1 Turn 2 Your Turn', automation_id: '', value: null, supported_patterns: [], bounding_rect: { left: 20, top: 20, right: 400, bottom: 50 }, enabled: true, offscreen: false, children: [] },
          { element_id: 'el-play', control_type: 'Button', name: 'Play', automation_id: '', value: null, supported_patterns: ['Invoke'], bounding_rect: { left: 20, top: 260, right: 160, bottom: 310 }, enabled: false, offscreen: false, children: [] },
        ],
      },
    };
    const fullTreeOffscreen = JSON.parse(JSON.stringify(fullTreeDisabled));
    fullTreeOffscreen.root.children[1].enabled = true;
    fullTreeOffscreen.root.children[1].offscreen = true;
    const fullTreeEmptyRect = JSON.parse(JSON.stringify(fullTreeDisabled));
    fullTreeEmptyRect.root.children[1].enabled = true;
    fullTreeEmptyRect.root.children[1].bounding_rect = { left: 0, top: 0, right: 0, bottom: 0 };
    const fullTreeEnabled = JSON.parse(JSON.stringify(fullTreeDisabled));
    fullTreeEnabled.root.children[1].enabled = true;

    const normCompact = normalizeUiTree(compactTree);
    const normFullDis = normalizeUiTree(fullTreeDisabled);
    const normFullOff = normalizeUiTree(fullTreeOffscreen);
    const normFullEmpty = normalizeUiTree(fullTreeEmptyRect);
    const normFullEn = normalizeUiTree(fullTreeEnabled);
    const normFullEnNoisy = normalizeUiTree({ ...fullTreeEnabled, tree_id: 'tree-999', captured_at_ms: 9999999 });

    check(normCompact.compactDigest === normFullDis.compactDigest && normCompact.compactDigest === normFullEn.compactDigest,
      'compactDigest matches across compact=true and compact=false for identical visible content');
    check(normFullEn.fullDigest === normFullEnNoisy.fullDigest, 'fullDigest ignores volatile tree_id and timestamps');
    check(normFullDis.fullDigest !== normFullEn.fullDigest, 'fullDigest detects enabled=false -> enabled=true with identical text');

    const wEnSpec = { observe: 'ui_tree', matchAll: ['Round 1', 'Your Turn'], matchAny: [], excludeText: ['Game Over'], enabledElement: 'Play', requireChange: false };
    check(!evaluateWatch(wEnSpec, normCompact).matched, 'enabled_element NEVER matches Rust compact=true tree with unknown enabled/offscreen');
    check(!evaluateWatch(wEnSpec, normFullDis).matched, 'enabled_element NEVER matches disabled button (enabled=false)');
    check(!evaluateWatch(wEnSpec, normFullOff).matched, 'enabled_element NEVER matches offscreen button (offscreen=true)');
    check(!evaluateWatch(wEnSpec, normFullEmpty).matched, 'enabled_element NEVER matches empty-rect button');
    const mHit = evaluateWatch({ ...wEnSpec, requireChange: true, baselineFullDigest: normFullDis.fullDigest }, normFullEn);
    check(mHit.matched && mHit.matchedElementId === 'el-play', 'enabled_element matches explicit enabled=true + offscreen=false + non-empty rect after change');
  }

  // ── 2. ComputerUseHost Swarm worker isolation over loopback HTTP MCP ──
  const client = new ComputerUseClient({
    binary: MOCK_SWARM_MOUSE,
    noOverlay: true,
    noHotkey: true,
    noHumanMonitor: true,
  });
  const host = new ComputerUseHost({ client });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/computer-use/mcp') return host.route(req, res);
    res.writeHead(404).end();
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  host.mcpUrl = `http://127.0.0.1:${port}/api/computer-use/mcp`;

  try {
    const parentSess = { id: 'sess170', seq: 170, character: 'kujira' };
    const gmSess = { id: 'gm-1', kind: 'gm', character: 'kujira' };

    // Parent session owns WIN_PARENT; Swarm Run 1 workers A, B, C own 3 same-process windows.
    const parentLease = host.issue('turn-parent', { sessionId: 'sess170', session: parentSess, agentId: 'sess170', permission: 'full' });
    const gmLease = host.issue('turn-gm', { sessionId: 'gm-1', session: gmSess, agentId: 'gamemaster', permission: 'full' });

    const emittedA = [];
    const emitA = (ev) => emittedA.push(ev);
    const leaseA = host.issue('turn-r1-A', {
      sessionId: 'sess170',
      session: parentSess,
      swarm: { sessionId: 'sess170', runId: 's111111', agentId: 'A' },
      permission: 'full',
      emit: emitA,
    });
    const leaseB = host.issue('turn-r1-B', {
      sessionId: 'sess170',
      session: parentSess,
      swarm: { sessionId: 'sess170', runId: 's111111', agentId: 'B' },
      permission: 'full',
    });
    const leaseC = host.issue('turn-r1-C', {
      sessionId: 'sess170',
      session: parentSess,
      swarm: { sessionId: 'sess170', runId: 's111111', agentId: 'C' },
      permission: 'full',
    });

    // Install mouseHistory on emitA to verify after_image stays out of logs/events while reaching AI.
    const kitA = computerUseKit({ url: leaseA.url, token: leaseA.token });
    const histA = kitA.mouseHistory(emitA);

    const cParent = mcpClient({ url: parentLease.url, token: parentLease.token });
    const cA = mcpClient({ url: leaseA.url, token: leaseA.token });
    const cB = mcpClient({ url: leaseB.url, token: leaseB.token });
    const cC = mcpClient({ url: leaseC.url, token: leaseC.token });
    await Promise.all([cParent.init(), cA.init(), cB.init(), cC.init()]);

    // Assign parent window + 3 same-process windows (including spoofed agent_id / character_name args).
    const rParent = await cParent.call('assign_window', { window_id: WIN_PARENT });
    const rA = await cA.call('assign_window', { window_id: WIN_A, agent_id: 'sess170', character_name: 'Fake No.999' });
    const rB = await cB.call('assign_window', { window_id: WIN_B, agent_id: 'gamemaster', character_name: 'GM' });
    const rC = await cC.call('assign_window', { window_id: WIN_C });

    const pParent = parseJsonLine(rParent.text);
    const pA = parseJsonLine(rA.text);
    const pB = parseJsonLine(rB.text);
    const pC = parseJsonLine(rC.text);

    check(!rParent.isError && pParent.cursor.character.character_name === 'No.170', 'Parent session cursor label stays No.170');
    check(!rA.isError && pA.agent_id === 'swarm:sess170:s111111:A' && pA.cursor.character.character_name === 'A No.170', 'Worker A gets scoped agent_id and cursor label A No.170 (spoof ignored)');
    check(!rB.isError && pB.agent_id === 'swarm:sess170:s111111:B' && pB.cursor.character.character_name === 'B No.170', 'Worker B gets scoped agent_id and cursor label B No.170 (spoof ignored)');
    check(!rC.isError && pC.agent_id === 'swarm:sess170:s111111:C' && pC.cursor.character.character_name === 'C No.170', 'Worker C gets scoped agent_id and cursor label C No.170');
    check(new Set([pA.cursor.cursor_id, pB.cursor.cursor_id, pC.cursor.cursor_id, pParent.cursor.cursor_id]).size === 4, 'All 4 cursors have distinct cursor_ids');

    // Cross-worker spoofing & permission checks on same-process windows
    const bClickA = await cB.call('click', { window_id: WIN_A, x: 50, y: 50 });
    check(bClickA.isError && parseJsonLine(bClickA.text).retry_automatically === false, 'Worker B cannot click Worker A same-process window');
    const bSpoofCur = await cB.call('click', { window_id: WIN_B, x: 50, y: 50, cursor_id: pA.cursor.cursor_id });
    check(bSpoofCur.isError && parseJsonLine(bSpoofCur.text).retry_automatically === false, 'Worker B cannot spoof Worker A cursor_id');
    const bPeekShot = await cB.call('screenshot', { window_id: WIN_A });
    check(bPeekShot.isError, 'Worker B cannot screenshot Worker A window');
    const bDesktopShot = await cB.call('screenshot', { window_id: WIN_B, target: 'desktop' });
    check(bDesktopShot.isError, 'Worker B cannot escalate screenshot target to desktop');
    const bPeekTree = await cB.call('get_ui_tree', { window_id: WIN_A });
    check(bPeekTree.isError, 'Worker B cannot read Worker A UI tree');
    const bUnassignA = await cB.call('unassign_window', { window_id: WIN_A });
    check(bUnassignA.isError, 'Worker B cannot unassign Worker A window');
    const bUnassignParent = await cB.call('unassign_window', { window_id: WIN_PARENT });
    check(bUnassignParent.isError, 'Worker B cannot unassign Parent session window');

    // Cross-worker observation ID isolation + after_image non-persistence
    const aTree = await cA.call('get_ui_tree', { window_id: WIN_A });
    const aTreeId = JSON.parse(aTree.text.split('\n')[1]).tree_id;
    const bCrossTree = await cB.call('invoke_element', { window_id: WIN_B, element_id: 'el-play', tree_id: aTreeId });
    check(bCrossTree.isError && parseJsonLine(bCrossTree.text).retry_automatically === false, 'Worker B cannot use Worker A tree_id on Window B');

    histA.note('call-a-1', kitA.resolve('crunch-mouse/click'), WIN_A);
    const aClick = await cA.call('click', { window_id: WIN_A, x: 50, y: 50 });
    const aClickJson = parseJsonLine(aClick.text);
    const filteredEv = histA.result('call-a-1', !aClick.isError, aClick.text, false);
    if (filteredEv) histA.emit(filteredEv);
    check(!aClick.isError && aClick.images.length === 1 && !!aClickJson.after_image?.snapshot_id, 'Swarm worker A receives after_image in single MCP response');
    const emittedJson = JSON.stringify(emittedA);
    check(!emittedJson.includes('iVBORw0KGgo') && !emittedJson.includes('after_image'), 'Swarm worker after_image never leaks into emitted LOG/AGENT LOG');

    // Stale snapshot_id from Run 1 rejected in Run 2 under same parent session!
    const run1SnapId = aClickJson.after_image.snapshot_id;
    const run1CursorId = pA.cursor.cursor_id;

    // Ask-mode approval check for Swarm worker
    let askCalled = 0;
    const askLease = host.issue('turn-r1-ask', {
      sessionId: 'sess170',
      session: parentSess,
      swarm: { sessionId: 'sess170', runId: 's111111', agentId: 'A' },
      permission: 'ask',
      approve: async (req) => {
        askCalled++;
        return req.tool === 'use_equipment:crunch-mouse/click' ? 'deny' : 'allow';
      },
    });
    const cAsk = mcpClient({ url: askLease.url, token: askLease.token });
    await cAsk.init();
    const deniedClick = await cAsk.call('click', { window_id: WIN_A, x: 50, y: 50 });
    check(askCalled === 1 && deniedClick.isError, 'Swarm worker Mouse action still goes through existing BOSS approval gate');
    askLease.revoke();

    // Scoped cleanup: releaseAgent(A) frees ONLY WIN_A; B, C, Parent remain owned.
    await host.releaseAgent(leaseA.agentId);
    const stAfterA = await client.callTool('mock_control', { op: 'stats' });
    check(!stAfterA.owners[WIN_A] && stAfterA.owners[WIN_B] === leaseB.agentId && stAfterA.owners[WIN_C] === leaseC.agentId && stAfterA.owners[WIN_PARENT] === 'sess170',
      'releaseAgent(A) releases only Worker A window without affecting B, C, or Parent');

    // Run 2 under SAME parent session #170: assign WIN_A and verify stale Run 1 cursor_id & snapshot_id are rejected.
    const leaseR2A = host.issue('turn-r2-A', {
      sessionId: 'sess170',
      session: parentSess,
      swarm: { sessionId: 'sess170', runId: 's222222', agentId: 'A' },
      permission: 'full',
    });
    const cR2A = mcpClient({ url: leaseR2A.url, token: leaseR2A.token });
    await cR2A.init();
    const r2Assign = await cR2A.call('assign_window', { window_id: WIN_A });
    check(!r2Assign.isError && parseJsonLine(r2Assign.text).agent_id === 'swarm:sess170:s222222:A', 'Same parent session Run 2 gets distinct agent_id');
    const r2StaleCur = await cR2A.call('click', { window_id: WIN_A, x: 50, y: 50, cursor_id: run1CursorId });
    check(r2StaleCur.isError, 'Run 2 rejects stale cursor_id from Run 1');
    const r2StaleSnap = await cR2A.call('click', { window_id: WIN_A, x: 50, y: 50, snapshot_id: run1SnapId });
    check(r2StaleSnap.isError, 'Run 2 rejects stale snapshot_id from Run 1');

    // releaseSwarmRun('s111111') frees B and C, leaving Run 2 (WIN_A) and Parent (WIN_PARENT) untouched!
    await host.releaseSwarmRun('s111111', 'sess170');
    const stAfterR1 = await client.callTool('mock_control', { op: 'stats' });
    check(!stAfterR1.owners[WIN_B] && !stAfterR1.owners[WIN_C] && stAfterR1.owners[WIN_A] === leaseR2A.agentId && stAfterR1.owners[WIN_PARENT] === 'sess170',
      'releaseSwarmRun(Run 1) releases only Run 1 windows, keeping Run 2 and Parent intact');

    await host.releaseSwarmRun('s222222', 'sess170');
    leaseA.revoke();
    leaseB.revoke();
    leaseC.revoke();
    leaseR2A.revoke();
    gmLease.revoke();
    parentLease.revoke();

    // ── 3. End-to-end Live Swarm + Daifugo 3-window simulation via real /api/swarm/mcp + /api/computer-use/mcp ──
    initTempGitRepo(REPO_DIR);

    // Build a SwarmHost wired to our real ComputerUseHost and loopback HTTP MCP server.
    const swarmEvents = [];
    let currentSwarmRef = null;
    const settingsStub = {
      crunchSh: false,
      models: () => [],
      resolve: (ref) => ({ ref, provider: 'harness', harness: 'codex', label: `Sim ${ref}`, ready: true }),
    };

    // Mount /api/swarm/mcp on a dedicated test server alongside /api/computer-use/mcp.
    let swarms;
    const mcpSrv = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/api/computer-use/mcp') return host.route(req, res);
      if (url.pathname === '/api/swarm/mcp') return mcpRoute(req, res, swarms.tokens);
      res.writeHead(404).end();
    });
    await new Promise((resolve) => mcpSrv.listen(0, '127.0.0.1', resolve));
    const mcpPort = mcpSrv.address().port;
    const swarmMcpUrl = `http://127.0.0.1:${mcpPort}/api/swarm/mcp`;
    host.mcpUrl = `http://127.0.0.1:${mcpPort}/api/computer-use/mcp`;

    // Helper: create a simulated harness runner that calls the REAL /api/swarm/mcp and /api/computer-use/mcp endpoints.
    function makeHarnessRunner(scenarioBehavior) {
      return async ({ messages, emit, signal, approve, equipKit, sessionId, swarmAgent, scratch }) => {
        const live = swarms.swarmOf(sessionId);
        const verifiedSwarm = live && !live.over && swarmAgent && live.id === swarmAgent.runId && live.agents.has(swarmAgent.agentId)
          ? { sessionId, runId: live.id, agentId: swarmAgent.agentId }
          : null;
        if (!verifiedSwarm) throw new Error('Swarm worker authentication failed');

        const cuTurnId = `cu-${verifiedSwarm.runId}-${verifiedSwarm.agentId}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 6)}`;
        const cuLease = host.issue(cuTurnId, {
          turnId: cuTurnId,
          sessionId,
          session: parentSess,
          swarm: verifiedSwarm,
          scratch,
          permission: 'full',
          approve,
          emit,
          signal,
        });
        const kit = computerUseKit({ url: cuLease.url, token: cuLease.token, base: equipKit });
        const mouseHist = kit.mouseHistory(emit);
        const onAbort = () => { host.cancelTurn(cuTurnId).catch(() => {}); };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });

        // Extract Swarm MCP token from equipKit.acpConfig()
        const swarmCfg = equipKit.acpConfig().mcpServers.find((s) => s.name === 'crunch');
        const swarmToken = swarmCfg.headers[0].value.replace(/^Bearer\s+/i, '');
        const swarmClient = mcpClient({ url: swarmCfg.url, token: swarmToken });
        const mouseClient = mcpClient({ url: cuLease.url, token: cuLease.token });
        await Promise.all([swarmClient.init(), mouseClient.init()]);

        try {
          const prompt = messages[0]?.content || '';
          await scenarioBehavior({
            worker: verifiedSwarm.agentId,
            runId: verifiedSwarm.runId,
            prompt,
            swarmClient,
            mouseClient,
            kit,
            mouseHist,
            emit,
            signal,
          });
          emit({ type: 'turn.end' });
        } finally {
          if (signal) signal.removeEventListener('abort', onAbort);
          cuLease.revoke();
        }
      };
    }

    // ── Scenario 3A: 3-player Daifugo game (8-cut consecutive turn + delay + pass + pass + turn back to A + Game Over) ──
    await client.callTool('mock_control', {
      op: 'reset_table',
      round: 1,
      turnSeq: 1,
      activeSeat: 'A',
      transitionDelayMs: 65,
      hands: { A: ['8-cut', 'Jack', 'Ace'], B: ['Pass-only'], C: ['Pass-only'] },
    });

    const seatWindows = { A: WIN_A, B: WIN_B, C: WIN_C };
    const assignedSeat = new Set();
    const turnHistory = [];
    const wakeNotes = [];
    let taskIdFor = {};

    swarms = new SwarmHost({
      settings: settingsStub,
      runner: makeHarnessRunner(async ({ worker, prompt, swarmClient, mouseClient, kit, mouseHist }) => {
        turnHistory.push(worker);
        if (prompt.includes('Your assigned window matched')) wakeNotes.push({ worker, prompt });
        const winId = seatWindows[worker];

        // 1. First turn: coordinate on board and assign own window.
        if (!assignedSeat.has(worker)) {
          if (worker === 'A') {
            await swarmClient.call('swarm_set_criteria', {
              criteria: ['All players take their turns on their own windows', 'No duplicate moves or cross-window clicks', 'Round completes cleanly'],
              title: 'Play multi-window card round',
            });
            for (const s of ['A', 'B', 'C']) {
              const p = await swarmClient.call('swarm_post', { title: `Operate seat ${s} window` });
              const m = /Posted task (\d+)/.exec(p.text);
              if (m) taskIdFor[s] = Number(m[1]);
            }
          }
          const tid = taskIdFor[worker];
          if (tid) {
            await swarmClient.call('swarm_claim', { task: tid });
            await swarmClient.call('swarm_start', { task: tid });
          }
          const ar = await mouseClient.call('assign_window', { window_id: winId, task_id: `seat-${worker}` });
          if (ar.isError) throw new Error(`assign failed for ${worker}: ${ar.text}`);
          assignedSeat.add(worker);
          // On initial setup, wait briefly so B and C can also assign before A finishes the whole game.
          if (worker === 'A') {
            await swarmClient.call('swarm_wait_window', {
              window_id: winId,
              match_all: ['Round 1', 'Your Turn'],
              exclude_text: ['Game Over'],
              enabled_element: 'Play',
              context: 'round-1',
            });
            // Wait: because it's already A's turn right now with require_change=false, swarm_wait_window reports "already matched"!
            // Let's also allow B & C to start (leader already called claim/start so othersGo=true).
          }
        }

        // 2. Inspect own window UI tree (compact: false for real Rust enabled/offscreen flags); act or arm watch.
        for (let step = 0; step < 4; step++) {
          const tr = await mouseClient.call('get_ui_tree', { window_id: winId, compact: false });
          const treeBody = JSON.parse(tr.text.split('\n')[1]);
          const els = treeBody.root?.children || [];
          const statusEl = els.find((e) => e.element_id === 'el-status');
          const playEl = els.find((e) => e.element_id === 'el-play');
          const passEl = els.find((e) => e.element_id === 'el-pass');

          if (statusEl && statusEl.name.includes('Game Over')) {
            if (taskIdFor[worker]) await swarmClient.call('swarm_finish', { task: taskIdFor[worker], ok: true, summary: `Seat ${worker} finished round` });
            await mouseClient.call('unassign_window', { window_id: winId });
            await swarmClient.call('swarm_done', {});
            return;
          }

          if (statusEl && statusEl.name.includes('Your Turn')) {
            const preTreeId = treeBody.tree_id;
            if (playEl && playEl.enabled === true && playEl.offscreen === false) {
              const callId = `clk-${worker}-${Date.now()}`;
              mouseHist.note(callId, kit.resolve('crunch-mouse/click'), winId);
              const ck = await mouseClient.call('click', { window_id: winId, x: 100, y: 100 });
              const ev = mouseHist.result(callId, !ck.isError, ck.text, false);
              if (ev) mouseHist.emit(ev);
            } else if (passEl && passEl.enabled === true) {
              await mouseClient.call('invoke_element', { window_id: winId, element_id: 'el-pass', tree_id: preTreeId, action: 'invoke' });
            }
            // Wait for our next turn or Game Over strictly AFTER preTreeId (handles both fast and delayed redraws).
            const wr = await swarmClient.call('swarm_wait_window', {
              window_id: winId,
              match_any: ['Your Turn', 'Game Over'],
              after_tree_id: preTreeId,
              context: 'round-1',
              timeout_ms: 4000,
            });
            if (wr.text.includes('already matched')) continue;
            await swarmClient.call('swarm_done', {});
            return;
          }

          // Not our turn -> arm window watch and end turn without burning AI turns.
          const wr = await swarmClient.call('swarm_wait_window', {
            window_id: winId,
            match_any: ['Your Turn', 'Game Over'],
            context: 'round-1',
            timeout_ms: 4000,
          });
          if (wr.text.includes('already matched')) continue;
          await swarmClient.call('swarm_done', {});
          return;
        }
        await swarmClient.call('swarm_done', {});
      }),
      config: () => ({ swarm: { agents: 3, timeLimitMin: 1, turnLimit: 40 } }),
      mcpUrl: swarmMcpUrl,
      mouse: host,
    });

    const runObj = { ac: new AbortController(), turnId: 't-daifugo-1', phase: 'swarm', activity: '' };
    const sessObj = { id: 'sess170', seq: 170, workspace: REPO_DIR, permission: 'full', orch: { swarm: { agents: 3, models: ['sim-a', 'sim-b', 'sim-c'] } } };
    await swarms.run({
      s: sessObj,
      run: runObj,
      content: 'Play one simulated multi-window card round across 3 windows',
      display: { text: 'Play one simulated multi-window card round across 3 windows' },
      model: settingsStub.resolve('sim-a'),
      uiLang: 'en',
      replyLang: { mode: 'fixed', lang: { id: 'en' } },
      emit: (ev) => swarmEvents.push(ev),
      mode: () => 'full',
    });

    const stats1 = await client.callTool('mock_control', { op: 'stats' });
    const moves = stats1.actionLog.filter((x) => x.tool === 'click' || x.tool === 'invoke_element');
    const gameMoves = moves.filter((x) => String(x.agent_id).startsWith('swarm:sess170:') && x.round === 1 && x.agent_id !== leaseA.agentId);
    const seqSeats = gameMoves.map((m) => `${m.seat}:${m.act}`);
    check(stats1.table.gameOver === true, 'Daifugo round completed end-to-end without human relay', JSON.stringify(stats1.table));
    check(seqSeats.join(',') === 'A:play,A:play,B:pass,C:pass,A:play',
      'Exact Daifugo sequence executed (8-cut consecutive turn -> delay -> B pass -> C pass -> return to A -> win)',
      seqSeats.join(','));
    check(gameMoves.every((m) => m.activeSeatAtCall === m.seat), 'Zero out-of-turn or duplicate inputs across all 5 moves');
    check(stats1.resumeCalls.length === 0 && stats1.emergencyResetCalls === 0, 'Zero automatic resume() or emergency_stop reset calls');
    check(!stats1.owners[WIN_A] && !stats1.owners[WIN_B] && !stats1.owners[WIN_C] && stats1.owners[WIN_PARENT] === 'sess170',
      'After Swarm ends, all 3 Swarm windows are released while Parent window stays owned');
    check(wakeNotes.every((w) => w.prompt.includes('context=round-1')), 'Wake notes carry round context and fresh observation refs');
    const rawEventsStr = JSON.stringify(swarmEvents);
    check(!rawEventsStr.includes('iVBORw0KGgo'), 'Zero base64 image leaks in Swarm event stream');

    // Verify selective waking: B and C took at most 3 turns each (1 setup/watch, 1 pass, 1 game-over finish)
    const countOf = (w) => turnHistory.filter((x) => x === w).length;
    check(countOf('B') <= 3 && countOf('C') <= 3, `Selective wakes avoided idle turn burn (turns: A=${countOf('A')}, B=${countOf('B')}, C=${countOf('C')})`);

    // ── Scenario 3B: Uncertain foreground (observe_only), Human Pause vs Wait Wake, Sibling independence, Emergency Stop ──
    await client.callTool('mock_control', {
      op: 'reset_table',
      round: 2,
      turnSeq: 1,
      activeSeat: 'A',
      transitionDelayMs: 0,
      hands: { A: ['Card1', 'Card2'], B: ['Card1'], C: ['Card1'] },
    });
    const prevActionLen = (await client.callTool('mock_control', { op: 'stats' })).actionLog.length;

    const assignedB2 = new Set();
    let bWokeCount = 0;
    let cWokeCount = 0;
    let run2SwarmId = null;
    let bMouseId = null;

    swarms = new SwarmHost({
      settings: settingsStub,
      runner: makeHarnessRunner(async ({ worker, runId, swarmClient, mouseClient }) => {
        run2SwarmId = runId;
        const winId = seatWindows[worker];
        if (!assignedB2.has(worker)) {
          if (worker === 'A') {
            await swarmClient.call('swarm_set_criteria', {
              criteria: ['Verify pause separation', 'Verify foreground observe_only', 'Verify sibling independence'],
              title: 'Verify pause and focus watch behavior',
            });
            await swarmClient.call('swarm_post', { title: 'Watch test' });
            await swarmClient.call('swarm_claim', { task: 1 });
            await swarmClient.call('swarm_start', { task: 1 });
          }
          const ar = await mouseClient.call('assign_window', { window_id: winId });
          if (worker === 'B') bMouseId = parseJsonLine(ar.text).agent_id;
          assignedB2.add(worker);
          if (worker === 'B' || worker === 'C') {
            await swarmClient.call('swarm_wait_window', {
              window_id: winId,
              match_all: ['Round 2', 'Your Turn'],
              context: 'round-2',
              timeout_ms: 5000,
            });
            await swarmClient.call('swarm_done', {});
            return;
          }
          // Worker A waits for orchestrator steps below then finishes
          await swarmClient.call('swarm_wait_window', {
            window_id: winId,
            match_all: ['Game Over'],
            context: 'round-2',
            timeout_ms: 5000,
          });
          await swarmClient.call('swarm_done', {});
          return;
        }
        if (worker === 'B') {
          bWokeCount++;
          await swarmClient.call('swarm_done', {});
        } else if (worker === 'C') {
          cWokeCount++;
          await swarmClient.call('swarm_done', {});
        } else {
          await swarmClient.call('swarm_finish', { task: 1, ok: true, summary: 'done' });
          await swarmClient.call('swarm_done', {});
        }
      }),
      config: () => ({ swarm: { agents: 3, timeLimitMin: 1, turnLimit: 30 } }),
      mcpUrl: swarmMcpUrl,
      mouse: host,
    });

    const run2Events = [];
    const runObj2 = { ac: new AbortController(), turnId: 't-pause-2', phase: 'swarm', activity: '' };
    const run2Promise = swarms.run({
      s: sessObj,
      run: runObj2,
      content: 'Test foreground observe_only and human pause separation',
      display: { text: 'Test foreground observe_only and human pause separation' },
      model: settingsStub.resolve('sim-a'),
      uiLang: 'en',
      replyLang: { mode: 'fixed', lang: { id: 'en' } },
      emit: (ev) => run2Events.push(ev),
      mode: () => 'full',
    });

    // Wait until all 3 workers have assigned and B/C are watching.
    for (let i = 0; i < 60 && (!bMouseId || assignedB2.size < 3); i++) await sleep(25);
    await sleep(60);

    // 1. Put WIN_B in foreground (observe_only) and switch turn to B -> B MUST NOT wake!
    await client.callTool('mock_control', { op: 'set_foreground', window_id: WIN_B, foreground: true });
    await client.callTool('mock_control', { op: 'reset_table', round: 2, turnSeq: 2, activeSeat: 'B' });
    await sleep(180);
    check(bWokeCount === 0, 'Foreground observe_only window prevents B from waking even when Your Turn is shown');

    // 2. Human-pause B, remove foreground -> B STILL MUST NOT wake, and resume() must NOT be called!
    await client.callTool('mock_control', { op: 'human_pause', agent_id: bMouseId, paused: true });
    await client.callTool('mock_control', { op: 'set_foreground', window_id: WIN_B, foreground: false });
    await sleep(180);
    const stPaused = await client.callTool('mock_control', { op: 'stats' });
    check(bWokeCount === 0, 'Human-paused worker B does NOT wake even when window is background and Your Turn');
    check(stPaused.resumeCalls.length === 0, 'Window watcher NEVER calls Mouse resume() on human-paused worker');
    check(run2Events.some((e) => e.type === 'swarm.watch' && e.agent === 'B' && e.state === 'blocked' && e.reason === 'human_paused'),
      'Emits swarm.watch blocked event with reason human_paused');

    // 3. Switch turn to C while B is human-paused -> C wakes independently!
    await client.callTool('mock_control', { op: 'reset_table', round: 2, turnSeq: 3, activeSeat: 'C' });
    for (let i = 0; i < 40 && cWokeCount === 0; i++) await sleep(25);
    check(cWokeCount === 1 && bWokeCount === 0, 'Sibling worker C wakes independently while B remains human-paused');

    // 4. Switch turn back to B and externally clear human pause -> ONLY NOW does B wake!
    await client.callTool('mock_control', { op: 'reset_table', round: 2, turnSeq: 4, activeSeat: 'B' });
    await client.callTool('mock_control', { op: 'human_pause', agent_id: bMouseId, paused: false });
    for (let i = 0; i < 40 && bWokeCount === 0; i++) await sleep(25);
    check(bWokeCount === 1, 'Worker B wakes cleanly after external human unpause on fresh observation');

    // 5. Trigger global emergency_stop while A is still watching Game Over, then stop the Swarm mid-run!
    await client.emergencyStop({ reason: 'test global stop', reset: false });
    await client.callTool('mock_control', { op: 'reset_table', round: 2, turnSeq: 5, activeSeat: 'A', gameOver: true });
    await sleep(180);
    const stEstop = await client.callTool('mock_control', { op: 'stats' });
    check(stEstop.emergencyResetCalls === 0 && stEstop.resumeCalls.length === 0, 'Global emergency_stop is never reset or bypassed by watcher');
    check(run2Events.some((e) => e.type === 'swarm.watch' && e.agent === 'A' && e.state === 'blocked' && e.reason === 'emergency_stop'),
      'Emits swarm.watch blocked event on global emergency_stop');

    // Abort (mid-run STOP) and verify Run 2 windows are cleaned up while Parent window survives!
    runObj2.ac.abort();
    await run2Promise;
    await client.emergencyStop({ reason: 'test reset', reset: true });
    const stAfterStop = await client.callTool('mock_control', { op: 'stats' });
    check(!stAfterStop.owners[WIN_A] && !stAfterStop.owners[WIN_B] && !stAfterStop.owners[WIN_C] && stAfterStop.owners[WIN_PARENT] === 'sess170',
      'Mid-run STOP cleans up all Swarm windows without affecting Parent window');
    check(stAfterStop.actionLog.length >= prevActionLen, 'Action log recorded cleanly');

    // ── Scenario 3C: Separate rounds isolation (Round 1 watch ignores Round 2) + Idle timeout & backoff (0 wasted AI turns) ──
    await client.callTool('mock_control', {
      op: 'reset_table',
      round: 2,
      turnSeq: 1,
      activeSeat: 'A',
      hands: { A: ['Card1'], B: ['Card1'], C: ['Card1'] },
    });
    const pollsBeforeIdle = (await client.callTool('mock_control', { op: 'stats' })).pollCounts[WIN_A] || 0;
    const idleTurns = [];
    const idleEvents = [];

    swarms = new SwarmHost({
      settings: settingsStub,
      runner: makeHarnessRunner(async ({ worker, swarmClient, mouseClient }) => {
        idleTurns.push(worker);
        if (worker === 'A') {
          await swarmClient.call('swarm_set_criteria', {
            criteria: ['Round 1 watch ignores Round 2', 'Idle watch times out cleanly', 'No extra turns burned on timeout'],
            title: 'Verify round isolation and timeout',
          });
          await mouseClient.call('assign_window', { window_id: WIN_A });
          // Arm a watch specifically for Round 1 while the table is in Round 2!
          await swarmClient.call('swarm_wait_window', {
            window_id: WIN_A,
            match_all: ['Round 1', 'Your Turn'],
            context: 'round-1',
            timeout_ms: 260,
          });
          await swarmClient.call('swarm_done', {});
        } else {
          await swarmClient.call('swarm_done', {});
        }
      }),
      config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
      mcpUrl: swarmMcpUrl,
      mouse: host,
    });

    const runObj3 = { ac: new AbortController(), turnId: 't-idle-3', phase: 'swarm', activity: '' };
    const sess2 = { ...sessObj, orch: { swarm: { agents: 2, models: ['sim-a', 'sim-b'] } } };
    await swarms.run({
      s: sess2,
      run: runObj3,
      content: 'Test separate round isolation and idle timeout',
      display: { text: 'Test separate round isolation and idle timeout' },
      model: settingsStub.resolve('sim-a'),
      uiLang: 'en',
      replyLang: { mode: 'fixed', lang: { id: 'en' } },
      emit: (ev) => idleEvents.push(ev),
      mode: () => 'full',
    });

    const pollsAfterIdle = (await client.callTool('mock_control', { op: 'stats' })).pollCounts[WIN_A] || 0;
    const idlePolls = pollsAfterIdle - pollsBeforeIdle;
    check(idleTurns.filter((x) => x === 'A').length === 1, `Round 1 watch ignored Round 2 and burned 0 extra AI turns on timeout (A turns=${idleTurns.filter((x) => x === 'A').length})`);
    check(idleEvents.some((e) => e.type === 'swarm.watch' && e.agent === 'A' && e.state === 'timeout'), 'Emits swarm.watch timeout event on idle expiry');
    check(idlePolls >= 1 && idlePolls <= 12, `Idle watch used bounded backed-off polling (${idlePolls} polls over 260ms)`);

    // ── Scenario 3D: Worker error cleans up ONLY errored worker's window, leaving sibling intact ──
    let errCountA = 0;
    let bAliveAfterAError = false;
    const errAssigned = new Set();
    swarms = new SwarmHost({
      settings: settingsStub,
      runner: makeHarnessRunner(async ({ worker, swarmClient, mouseClient }) => {
        const winId = seatWindows[worker];
        if (!errAssigned.has(worker)) {
          if (worker === 'A') {
            await swarmClient.call('swarm_set_criteria', {
              criteria: ['Worker A error releases only A window', 'Worker B keeps own window', 'Clean end'],
              title: 'Verify isolated worker error cleanup',
            });
            await swarmClient.call('swarm_post', { title: 'Task B' });
            await swarmClient.call('swarm_done', {});
          } else {
            await swarmClient.call('swarm_claim', { task: 1 });
            await swarmClient.call('swarm_start', { task: 1 });
          }
          await mouseClient.call('assign_window', { window_id: winId });
          errAssigned.add(worker);
        }
        if (worker === 'A') {
          errCountA++;
          if (errCountA <= 2) throw new Error('simulated worker A crash');
        } else {
          // Wake A a second time so A hits 2 consecutive failures -> state='error' -> Mouse release.
          for (let i = 0; i < 40 && errCountA < 1; i++) await sleep(20);
          await sleep(40);
          await swarmClient.call('swarm_say', { to: 'A', text: 'please retry' });
          for (let i = 0; i < 40 && errCountA < 2; i++) await sleep(20);
          await sleep(80);
          const stNow = await client.callTool('mock_control', { op: 'stats' });
          bAliveAfterAError = !stNow.owners[WIN_A] && !!stNow.owners[WIN_B] && stNow.owners[WIN_PARENT] === 'sess170';
          await swarmClient.call('swarm_finish', { task: 1, ok: true, summary: 'B survived' });
          await swarmClient.call('swarm_done', {});
        }
      }),
      config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
      mcpUrl: swarmMcpUrl,
      mouse: host,
    });

    const runObj4 = { ac: new AbortController(), turnId: 't-err-4', phase: 'swarm', activity: '' };
    await swarms.run({
      s: sess2,
      run: runObj4,
      content: 'Test isolated worker error cleanup',
      display: { text: 'Test isolated worker error cleanup' },
      model: settingsStub.resolve('sim-a'),
      uiLang: 'en',
      replyLang: { mode: 'fixed', lang: { id: 'en' } },
      emit: () => {},
      mode: () => 'full',
    });
    check(bAliveAfterAError === true, 'Worker A error releases only Worker A window while B and Parent stay owned');

    // ── Scenario 3E: Pixel-digest watch mode (no images saved) ──
    await client.callTool('mock_control', {
      op: 'reset_table',
      round: 3,
      turnSeq: 1,
      activeSeat: 'B',
      hands: { A: ['Card1'], B: ['Card1'], C: ['Card1'] },
    });
    let pixelWokeA = false;
    const pixelAssigned = new Set();
    swarms = new SwarmHost({
      settings: settingsStub,
      runner: makeHarnessRunner(async ({ worker, swarmClient, mouseClient }) => {
        const winId = seatWindows[worker];
        if (!pixelAssigned.has(worker)) {
          if (worker === 'A') {
            await swarmClient.call('swarm_set_criteria', {
              criteria: ['Pixel digest watch wakes on visual change', 'No images saved to scratch', 'Clean finish'],
              title: 'Verify pixel_digest watch mode',
            });
            await swarmClient.call('swarm_post', { title: 'Pixel watch' });
            await swarmClient.call('swarm_claim', { task: 1 });
            await swarmClient.call('swarm_start', { task: 1 });
            await mouseClient.call('assign_window', { window_id: winId });
            pixelAssigned.add(worker);
            await swarmClient.call('swarm_wait_window', {
              window_id: winId,
              observe: 'pixel',
              context: 'round-3',
              timeout_ms: 4000,
            });
            await swarmClient.call('swarm_done', {});
            return;
          }
          pixelAssigned.add(worker);
          await swarmClient.call('swarm_done', {});
          return;
        }
        if (worker === 'A') {
          pixelWokeA = true;
          await swarmClient.call('swarm_finish', { task: 1, ok: true, summary: 'pixel woke' });
          await swarmClient.call('swarm_done', {});
        }
      }),
      config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
      mcpUrl: swarmMcpUrl,
      mouse: host,
    });

    const p5Events = [];
    const runObj5 = { ac: new AbortController(), turnId: 't-pixel-5', phase: 'swarm', activity: '' };
    const p5 = swarms.run({
      s: sess2,
      run: runObj5,
      content: 'Test pixel digest watch',
      display: { text: 'Test pixel digest watch' },
      model: settingsStub.resolve('sim-a'),
      uiLang: 'en',
      replyLang: { mode: 'fixed', lang: { id: 'en' } },
      emit: (ev) => p5Events.push(ev),
      mode: () => 'full',
    });
    for (let i = 0; i < 80; i++) {
      const armed = p5Events.some((e) => e.type === 'swarm.watch' && e.agent === 'A' && e.state === 'armed');
      const idleA = p5Events.some((e) => e.type === 'swarm.agent' && e.agent === 'A' && e.state === 'idle');
      if (armed && idleA) break;
      await sleep(25);
    }
    await sleep(40);
    // Change table state so WIN_A pixel_digest changes -> A wakes without saving any image to scratch!
    await client.callTool('mock_control', { op: 'reset_table', round: 3, turnSeq: 2, activeSeat: 'A' });
    await p5;
    check(pixelWokeA === true, 'Pixel-digest watch wakes worker A on visual change without saving images');
    const scratchFiles = fs.readdirSync(ISOLATED_DATA, { recursive: true }).map(String).filter((f) => /cu-snap-.*\.(png|jpg)$/i.test(f));
    check(scratchFiles.length === 0, 'Zero automatic watch screenshots saved to scratch');

    // ── Scenario 3F: Restart suspend releases Mouse windows; resumed run gets new runId and rejects old IDs ──
    let suspRunId = null;
    let suspCursorA = null;
    let suspTreeA = null;
    const suspAssigned = new Set();
    swarms = new SwarmHost({
      settings: settingsStub,
      runner: makeHarnessRunner(async ({ worker, runId, swarmClient, mouseClient }) => {
        suspRunId = runId;
        const winId = seatWindows[worker];
        if (!suspAssigned.has(worker)) {
          if (worker === 'A') {
            await swarmClient.call('swarm_set_criteria', {
              criteria: ['Suspend releases windows', 'Resume gets fresh runId', 'Old IDs rejected'],
              title: 'Verify suspend and resume Mouse isolation',
            });
            await swarmClient.call('swarm_post', { title: 'Suspend task' });
            await swarmClient.call('swarm_claim', { task: 1 });
            await swarmClient.call('swarm_start', { task: 1 });
          }
          const ar = await mouseClient.call('assign_window', { window_id: winId });
          if (worker === 'A') {
            suspCursorA = parseJsonLine(ar.text).cursor.cursor_id;
            const tr = await mouseClient.call('get_ui_tree', { window_id: winId });
            suspTreeA = JSON.parse(tr.text.split('\n')[1]).tree_id;
          }
          suspAssigned.add(worker);
          await swarmClient.call('swarm_wait_window', {
            window_id: winId,
            match_all: ['Never Matches'],
            context: 'pre-restart',
            timeout_ms: 5000,
          });
          await swarmClient.call('swarm_done', {});
        }
      }),
      config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
      mcpUrl: swarmMcpUrl,
      mouse: host,
    });

    const runObj6 = { ac: new AbortController(), turnId: 't-susp-6', phase: 'swarm', activity: '', abortReason: null };
    const p6 = swarms.run({
      s: sess2,
      run: runObj6,
      content: 'Test restart suspend Mouse cleanup',
      display: { text: 'Test restart suspend Mouse cleanup' },
      model: settingsStub.resolve('sim-a'),
      uiLang: 'en',
      replyLang: { mode: 'fixed', lang: { id: 'en' } },
      emit: () => {},
      mode: () => 'full',
    });
    for (let i = 0; i < 60 && suspAssigned.size < 2; i++) await sleep(25);
    await sleep(40);
    // Simulate server restart handover abort
    runObj6.abortReason = 'restart';
    runObj6.ac.abort();
    await p6;
    const stAfterSusp = await client.callTool('mock_control', { op: 'stats' });
    check(!stAfterSusp.owners[WIN_A] && !stAfterSusp.owners[WIN_B] && stAfterSusp.owners[WIN_PARENT] === 'sess170',
      'Restart suspend releases all suspended Swarm windows while preserving Parent window');

    // Simulated resumed Swarm gets a new runId and rejects old cursor_id & tree_id from the suspended run!
    let resumedRunId = null;
    let rejectedOldCursor = false;
    let rejectedOldTree = false;
    swarms = new SwarmHost({
      settings: settingsStub,
      runner: makeHarnessRunner(async ({ worker, runId, swarmClient, mouseClient }) => {
        resumedRunId = runId;
        if (worker === 'A') {
          await swarmClient.call('swarm_set_criteria', {
            criteria: ['Fresh runId on resume', 'Old cursor rejected', 'Old tree rejected'],
            title: 'Verify resumed run rejects stale IDs',
          });
          await mouseClient.call('assign_window', { window_id: WIN_A });
          const badCur = await mouseClient.call('click', { window_id: WIN_A, x: 50, y: 50, cursor_id: suspCursorA });
          rejectedOldCursor = badCur.isError === true;
          const badTree = await mouseClient.call('invoke_element', { window_id: WIN_A, element_id: 'el-play', tree_id: suspTreeA });
          rejectedOldTree = badTree.isError === true;
          await mouseClient.call('unassign_window', { window_id: WIN_A });
        }
        await swarmClient.call('swarm_done', {});
      }),
      config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
      mcpUrl: swarmMcpUrl,
      mouse: host,
    });
    const runObj7 = { ac: new AbortController(), turnId: 't-resume-7', phase: 'swarm', activity: '' };
    await swarms.run({
      s: sess2,
      run: runObj7,
      content: 'Test post-restart fresh run rejects old IDs',
      display: { text: 'Test post-restart fresh run rejects old IDs' },
      model: settingsStub.resolve('sim-a'),
      uiLang: 'en',
      replyLang: { mode: 'fixed', lang: { id: 'en' } },
      emit: () => {},
      mode: () => 'full',
    });
    check(!!suspRunId && !!resumedRunId && resumedRunId !== suspRunId, `Post-restart run got new runId (${suspRunId} -> ${resumedRunId})`);
    check(rejectedOldCursor && rejectedOldTree, 'Post-restart run rejected stale cursor_id and tree_id from suspended run');

    // ── Scenario 3G: Rust u64 pixel_digest edge cases (0, 2^53 vs 2^53+1, null, omitted, invalid) ──
    {
      await client.callTool('mock_control', { op: 'reset_table', round: 4, turnSeq: 1, activeSeat: 'A' });
      const badResults = {};
      let zeroWoke = false;
      let u64StepWoke = false;
      let phaseG = 'zero';

      swarms = new SwarmHost({
        settings: settingsStub,
        runner: makeHarnessRunner(async ({ worker, swarmClient, mouseClient }) => {
          if (worker !== 'A') {
            await swarmClient.call('swarm_done', {});
            return;
          }
          if (phaseG === 'zero') {
            await swarmClient.call('swarm_set_criteria', {
              criteria: ['Reject null/missing/invalid pixel_digest', 'Accept u64 0', 'Detect 2^53 vs 2^53+1 change'],
              title: 'Verify u64 pixel_digest handling',
            });
            await mouseClient.call('assign_window', { window_id: WIN_A });
            for (const [label, val] of [['null', null], ['omit', '__omit__'], ['overflow', '18446744073709551616'], ['neg', -1], ['str', 'not-u64']]) {
              await client.callTool('mock_control', { op: 'set_pixel_digest', window_id: WIN_A, value: val });
              const r = await swarmClient.call('swarm_wait_window', { window_id: WIN_A, observe: 'pixel', timeout_ms: 500 });
              badResults[label] = r.isError === true && r.text.includes('pixel_digest');
            }
            // Arm with u64 == 0
            await client.callTool('mock_control', { op: 'set_pixel_digest', window_id: WIN_A, value: '0' });
            const armZero = await swarmClient.call('swarm_wait_window', { window_id: WIN_A, observe: 'pixel', context: 'u64-zero', timeout_ms: 3000 });
            badResults.zeroArmed = !armZero.isError && armZero.text.includes('watch armed');
            phaseG = 'wait-zero';
            await swarmClient.call('swarm_done', {});
            return;
          }
          if (phaseG === 'wait-zero') {
            zeroWoke = true;
            // Arm with 2^53 (9007199254740992)
            await client.callTool('mock_control', { op: 'set_pixel_digest', window_id: WIN_A, value: '9007199254740992' });
            const armBig = await swarmClient.call('swarm_wait_window', { window_id: WIN_A, observe: 'pixel', context: 'u64-big', timeout_ms: 3000 });
            badResults.bigArmed = !armBig.isError && armBig.text.includes('watch armed');
            phaseG = 'wait-big';
            await swarmClient.call('swarm_done', {});
            return;
          }
          if (phaseG === 'wait-big') {
            u64StepWoke = true;
            await mouseClient.call('unassign_window', { window_id: WIN_A });
            await swarmClient.call('swarm_done', {});
          }
        }),
        config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
        mcpUrl: swarmMcpUrl,
        mouse: host,
      });

      const gEvents = [];
      const runObjG = { ac: new AbortController(), turnId: 't-u64-g', phase: 'swarm', activity: '' };
      const pG = swarms.run({
        s: sess2,
        run: runObjG,
        content: 'Test Rust u64 pixel_digest precision',
        display: { text: 'Test Rust u64 pixel_digest precision' },
        model: settingsStub.resolve('sim-a'),
        uiLang: 'en',
        replyLang: { mode: 'fixed', lang: { id: 'en' } },
        emit: (ev) => gEvents.push(ev),
        mode: () => 'full',
      });

      // Wait for zero watch to be idle & watching; verify staying at 0 does NOT wake, then 0 -> 1 wakes.
      for (let i = 0; i < 60 && !gEvents.some((e) => e.type === 'swarm.watch' && e.context === 'u64-zero' && e.state === 'armed'); i++) await sleep(20);
      await sleep(110);
      check(!zeroWoke, 'pixel_digest staying at 0 does not falsely wake');
      await client.callTool('mock_control', { op: 'set_pixel_digest', window_id: WIN_A, value: '1' });

      // Wait for 2^53 watch to be idle & watching; verify staying at 2^53 does NOT wake, then +1 (2^53+1) wakes!
      for (let i = 0; i < 60 && !gEvents.some((e) => e.type === 'swarm.watch' && e.context === 'u64-big' && e.state === 'armed'); i++) await sleep(20);
      await sleep(110);
      check(!u64StepWoke, 'pixel_digest staying at 2^53 does not falsely wake');
      await client.callTool('mock_control', { op: 'set_pixel_digest', window_id: WIN_A, value: '9007199254740993' });
      await pG;

      check(badResults.null && badResults.omit && badResults.overflow && badResults.neg && badResults.str,
        'pixel watch rejects null, omitted, u64 overflow, negative, and non-u64 string pixel_digest', JSON.stringify(badResults));
      check(badResults.zeroArmed && zeroWoke, 'pixel watch accepts u64 0 and wakes on 0 -> 1');
      check(badResults.bigArmed && u64StepWoke, 'pixel watch distinguishes 2^53 (9007199254740992) -> 2^53+1 (9007199254740993)');
    }

    // ── Scenario 3H: enabled_element (compact=false) + after_tree_id from compact=true (same screen vs disabled->enabled) ──
    {
      await client.callTool('mock_control', {
        op: 'reset_table', round: 5, turnSeq: 1, activeSeat: 'A', hands: { A: ['King'], B: ['Pass-only'], C: ['Pass-only'] },
      });
      // First: same screen with button ALREADY enabled, after_tree_id from compact=true -> MUST NOT wake!
      let sameScreenWoke = false;
      let sameScreenArmText = '';
      let compactTreeHasNoEnabled = false;
      swarms = new SwarmHost({
        settings: settingsStub,
        runner: makeHarnessRunner(async ({ worker, swarmClient, mouseClient }) => {
          if (worker !== 'A') { await swarmClient.call('swarm_done', {}); return; }
          if (!sameScreenArmText) {
            await swarmClient.call('swarm_set_criteria', {
              criteria: ['Compact tree has no enabled field', 'Format change is not a screen change', 'No wake on identical screen'],
              title: 'Verify compact after_tree_id same screen',
            });
            await mouseClient.call('assign_window', { window_id: WIN_A });
            const cTree = await mouseClient.call('get_ui_tree', { window_id: WIN_A, compact: true });
            const cBody = JSON.parse(cTree.text.split('\n')[1]);
            const playCompact = (cBody.elements || []).find((e) => e.element_id === 'el-play');
            compactTreeHasNoEnabled = !!playCompact && !('enabled' in playCompact) && !('offscreen' in playCompact);
            const arm = await swarmClient.call('swarm_wait_window', {
              window_id: WIN_A,
              enabled_element: 'Play',
              after_tree_id: cBody.tree_id,
              context: 'same-screen',
              timeout_ms: 220,
            });
            sameScreenArmText = arm.text;
            await swarmClient.call('swarm_done', {});
            return;
          }
          sameScreenWoke = true;
          await swarmClient.call('swarm_done', {});
        }),
        config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
        mcpUrl: swarmMcpUrl,
        mouse: host,
      });
      await swarms.run({
        s: sess2,
        run: { ac: new AbortController(), turnId: 't-same-h1', phase: 'swarm', activity: '' },
        content: 'Verify compact after_tree_id on identical screen',
        display: { text: 'Verify compact after_tree_id on identical screen' },
        model: settingsStub.resolve('sim-a'),
        uiLang: 'en',
        replyLang: { mode: 'fixed', lang: { id: 'en' } },
        emit: () => {},
        mode: () => 'full',
      });
      check(compactTreeHasNoEnabled, 'Mock compact=true omits enabled and offscreen matching real Rust collect_compact_ui_elements');
      check(sameScreenArmText.includes('watch armed') && !sameScreenArmText.includes('already matched') && !sameScreenWoke,
        'after_tree_id from compact=true does NOT mistake compact->full format switch for a screen change');

      // Second: disabled -> offscreen -> emptyRect -> enabled (with IDENTICAL text) using compact=true after_tree_id!
      await client.callTool('mock_control', {
        op: 'reset_table', round: 5, turnSeq: 2, activeSeat: 'A', hands: { A: ['King'], B: ['Pass-only'], C: ['Pass-only'] },
      });
      await client.callTool('mock_control', { op: 'set_button_state', seat: 'A', enabled: false, offscreen: false });
      let enabledWokeCount = 0;
      let sawFullModeCall = false;
      const h2Events = [];
      swarms = new SwarmHost({
        settings: settingsStub,
        runner: makeHarnessRunner(async ({ worker, swarmClient, mouseClient }) => {
          if (worker !== 'A') { await swarmClient.call('swarm_done', {}); return; }
          if (enabledWokeCount === 0 && !h2Events.some((e) => e.type === 'swarm.watch' && e.state === 'armed')) {
            await swarmClient.call('swarm_set_criteria', {
              criteria: ['Disabled/offscreen/empty-rect do not wake', 'Disabled->enabled wakes with identical text', 'Uses compact=false'],
              title: 'Verify enabled_element transitions',
            });
            await mouseClient.call('assign_window', { window_id: WIN_A });
            const cTree = await mouseClient.call('get_ui_tree', { window_id: WIN_A, compact: true });
            const cBody = JSON.parse(cTree.text.split('\n')[1]);
            await swarmClient.call('swarm_wait_window', {
              window_id: WIN_A,
              enabled_element: 'Play',
              after_tree_id: cBody.tree_id,
              context: 'dis-to-en',
              timeout_ms: 4000,
            });
            await swarmClient.call('swarm_done', {});
            return;
          }
          enabledWokeCount++;
          await mouseClient.call('unassign_window', { window_id: WIN_A });
          await swarmClient.call('swarm_done', {});
        }),
        config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
        mcpUrl: swarmMcpUrl,
        mouse: host,
      });
      const pH2 = swarms.run({
        s: sess2,
        run: { ac: new AbortController(), turnId: 't-en-h2', phase: 'swarm', activity: '' },
        content: 'Verify disabled->enabled watch transition',
        display: { text: 'Verify disabled->enabled watch transition' },
        model: settingsStub.resolve('sim-a'),
        uiLang: 'en',
        replyLang: { mode: 'fixed', lang: { id: 'en' } },
        emit: (ev) => h2Events.push(ev),
        mode: () => 'full',
      });
      for (let i = 0; i < 60 && !h2Events.some((e) => e.type === 'swarm.watch' && e.state === 'armed'); i++) await sleep(20);
      await sleep(90);
      check(enabledWokeCount === 0, 'Disabled button (enabled=false) does NOT wake enabled_element watch');
      await client.callTool('mock_control', { op: 'set_button_state', seat: 'A', enabled: true, offscreen: true });
      await sleep(90);
      check(enabledWokeCount === 0, 'Offscreen button (offscreen=true) does NOT wake enabled_element watch');
      await client.callTool('mock_control', { op: 'set_button_state', seat: 'A', enabled: true, offscreen: false, emptyRect: true });
      await sleep(90);
      check(enabledWokeCount === 0, 'Empty-rect button does NOT wake enabled_element watch');
      // Now enable visibly with IDENTICAL text!
      await client.callTool('mock_control', { op: 'set_button_state', seat: 'A', enabled: true, offscreen: false, emptyRect: false });
      await pH2;
      const stH2 = await client.callTool('mock_control', { op: 'stats' });
      sawFullModeCall = stH2.treeModes.some((m) => m.window_id === WIN_A && m.compact === false);
      check(sawFullModeCall && enabledWokeCount === 1, 'enabled_element uses compact=false and wakes on disabled->enabled with identical text');
    }

    // ── Scenario 3I: _poll post-await deadline expiry, mid-wait reassignment, cancel, and stale in-flight arm() ──
    {
      // 3I-1: _poll IPC completes AFTER deadline even though condition matches -> expires with 0 wakes!
      await client.callTool('mock_control', { op: 'reset_table', round: 6, turnSeq: 1, activeSeat: 'B' });
      let lateDeadlineWoke = false;
      const dEvents = [];
      swarms = new SwarmHost({
        settings: settingsStub,
        runner: makeHarnessRunner(async ({ worker, swarmClient, mouseClient }) => {
          if (worker !== 'A') { await swarmClient.call('swarm_done', {}); return; }
          if (!dEvents.some((e) => e.type === 'swarm.watch' && e.state === 'armed')) {
            await swarmClient.call('swarm_set_criteria', {
              criteria: ['Post-await deadline never wakes', 'Timeout emitted', 'Clean exit'],
              title: 'Verify post-await deadline guard',
            });
            await mouseClient.call('assign_window', { window_id: WIN_A });
            await swarmClient.call('swarm_wait_window', {
              window_id: WIN_A,
              match_all: ['Round 6', 'Your Turn'],
              context: 'deadline-race',
              timeout_ms: 150,
            });
            await swarmClient.call('swarm_done', {});
            return;
          }
          lateDeadlineWoke = true;
          await swarmClient.call('swarm_done', {});
        }),
        config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
        mcpUrl: swarmMcpUrl,
        mouse: host,
      });
      const pD = swarms.run({
        s: sess2,
        run: { ac: new AbortController(), turnId: 't-dl-i1', phase: 'swarm', activity: '' },
        content: 'Verify post-await deadline expiry',
        display: { text: 'Verify post-await deadline expiry' },
        model: settingsStub.resolve('sim-a'),
        uiLang: 'en',
        replyLang: { mode: 'fixed', lang: { id: 'en' } },
        emit: (ev) => dEvents.push(ev),
        mode: () => 'full',
      });
      const waitForWatching = async (evs, agent = 'A', ctx = null) => {
        for (let i = 0; i < 200; i++) {
          const armed = evs.some((e) => e.type === 'swarm.watch' && e.agent === agent && e.state === 'armed' && (!ctx || e.context === ctx));
          const idle = evs.some((e) => e.type === 'swarm.agent' && e.agent === agent && e.state === 'idle');
          if (armed && idle) return true;
          await sleep(25);
        }
        return false;
      };

      const armedD = await waitForWatching(dEvents, 'A', 'deadline-race');
      // Delay observe IPC longer than remaining deadline AND flip condition to matching while IPC is in flight!
      await client.callTool('mock_control', { op: 'set_observe_delay', ms: 180 });
      await client.callTool('mock_control', { op: 'reset_table', round: 6, turnSeq: 2, activeSeat: 'A', clearOverrides: false });
      await pD;
      await client.callTool('mock_control', { op: 'set_observe_delay', ms: 0 });
      check(armedD && !lateDeadlineWoke && dEvents.some((e) => e.type === 'swarm.watch' && e.state === 'timeout'),
        'Post-await deadline expiry prevents wake even when slow IPC returns a matching screen');

      // 3I-2: Silent reassignment while waiting -> cancels watch with 0 wakes even when condition matches!
      await client.callTool('mock_control', { op: 'reset_table', round: 7, turnSeq: 1, activeSeat: 'B' });
      let reassignWoke = false;
      let aMouseIdReassign = null;
      const rEvents = [];
      swarms = new SwarmHost({
        settings: settingsStub,
        runner: makeHarnessRunner(async ({ worker, swarmClient, mouseClient }) => {
          if (worker !== 'A') { await swarmClient.call('swarm_done', {}); return; }
          if (!aMouseIdReassign) {
            await swarmClient.call('swarm_set_criteria', {
              criteria: ['Reassignment cancels watch', 'Zero wakes after reassignment', 'Clean exit'],
              title: 'Verify reassignment cancels watch',
            });
            const ar = await mouseClient.call('assign_window', { window_id: WIN_A });
            aMouseIdReassign = parseJsonLine(ar.text).agent_id;
            await swarmClient.call('swarm_wait_window', {
              window_id: WIN_A,
              match_all: ['Round 7', 'Your Turn'],
              context: 'reassign-race',
              timeout_ms: 3000,
            });
            await swarmClient.call('swarm_done', {});
            return;
          }
          reassignWoke = true;
          await swarmClient.call('swarm_done', {});
        }),
        config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
        mcpUrl: swarmMcpUrl,
        mouse: host,
      });
      const pR = swarms.run({
        s: sess2,
        run: { ac: new AbortController(), turnId: 't-reas-i2', phase: 'swarm', activity: '' },
        content: 'Verify reassignment during watch cancels without waking',
        display: { text: 'Verify reassignment during watch cancels without waking' },
        model: settingsStub.resolve('sim-a'),
        uiLang: 'en',
        replyLang: { mode: 'fixed', lang: { id: 'en' } },
        emit: (ev) => rEvents.push(ev),
        mode: () => 'full',
      });
      const armedR = await waitForWatching(rEvents, 'A', 'reassign-race');
      // Force reassignment (even back to the same agent_id with a new lock epoch/cursor!) AND make screen match.
      if (aMouseIdReassign) {
        await client.callTool('mock_control', { op: 'force_reassign', window_id: WIN_A, agent_id: aMouseIdReassign });
      }
      await client.callTool('mock_control', { op: 'reset_table', round: 7, turnSeq: 2, activeSeat: 'A', clearOverrides: false });
      await pR;
      check(armedR && !reassignWoke && rEvents.some((e) => e.type === 'swarm.watch' && e.state === 'cancelled' && e.reason === 'reassigned'),
        'Reassignment during wait cancels watch without waking even when screen matches',
        JSON.stringify({ armedR, reassignWoke, watches: rEvents.filter((e) => e.type === 'swarm.watch') }));

      // 3I-3: Stale in-flight arm() cannot overwrite a newer arm() or cancel()!
      await client.callTool('mock_control', { op: 'reset_table', round: 8, turnSeq: 1, activeSeat: 'B' });
      let staleArmRes = null;
      let cancelRes = null;
      let finalWatchView = 'unset';
      let staleOverwriteRes = null;
      let newerArmRes = null;
      let winnerWatchView = null;
      swarms = new SwarmHost({
        settings: settingsStub,
        runner: makeHarnessRunner(async ({ worker, swarmClient, mouseClient }) => {
          if (worker !== 'A') { await swarmClient.call('swarm_done', {}); return; }
          await swarmClient.call('swarm_set_criteria', {
            criteria: ['Stale in-flight arm rejected', 'Cancel and newer arm win over stale arm', 'Clean exit'],
            title: 'Verify stale arm does not overwrite newer state',
          });
          await mouseClient.call('assign_window', { window_id: WIN_A });
          await client.callTool('mock_control', { op: 'set_observe_delay', ms: 160 });
          const slowArmP = swarmClient.call('swarm_wait_window', {
            window_id: WIN_A,
            match_all: ['Round 8', 'Your Turn'],
            context: 'stale-arm',
            timeout_ms: 3000,
          });
          await sleep(30);
          cancelRes = await swarmClient.call('swarm_wait_window', { cancel: true });
          staleArmRes = await slowArmP;
          const bd = await swarmClient.call('swarm_board', {});
          finalWatchView = JSON.parse(bd.text).your_watch || null;

          // Also verify stale in-flight arm1 cannot overwrite a newer arm2 with a different round/context!
          const arm1P = swarmClient.call('swarm_wait_window', {
            window_id: WIN_A,
            match_all: ['Round 8', 'Your Turn'],
            context: 'old-turn',
            timeout_ms: 3000,
          });
          await sleep(25);
          await client.callTool('mock_control', { op: 'set_observe_delay', ms: 0 });
          newerArmRes = await swarmClient.call('swarm_wait_window', {
            window_id: WIN_A,
            match_all: ['Round 9', 'Your Turn'],
            context: 'new-turn',
            timeout_ms: 200,
          });
          staleOverwriteRes = await arm1P;
          const bd2 = await swarmClient.call('swarm_board', {});
          winnerWatchView = JSON.parse(bd2.text).your_watch || null;
          await swarmClient.call('swarm_wait_window', { cancel: true });
          await swarmClient.call('swarm_done', {});
        }),
        config: () => ({ swarm: { agents: 2, timeLimitMin: 1, turnLimit: 20 } }),
        mcpUrl: swarmMcpUrl,
        mouse: host,
      });
      await swarms.run({
        s: sess2,
        run: { ac: new AbortController(), turnId: 't-arm-i3', phase: 'swarm', activity: '' },
        content: 'Verify stale in-flight arm cannot overwrite cancel or newer arm',
        display: { text: 'Verify stale in-flight arm cannot overwrite cancel or newer arm' },
        model: settingsStub.resolve('sim-a'),
        uiLang: 'en',
        replyLang: { mode: 'fixed', lang: { id: 'en' } },
        emit: () => {},
        mode: () => 'full',
      });
      check(!cancelRes?.isError && staleArmRes?.isError && staleArmRes.text.includes('superseded') && finalWatchView === null,
        'Stale in-flight arm() is rejected as superseded and cannot resurrect a cancelled watch',
        JSON.stringify({ cancelRes, staleArmRes, finalWatchView }));
      check(!newerArmRes?.isError && staleOverwriteRes?.isError && staleOverwriteRes.text.includes('superseded') && winnerWatchView?.context === 'new-turn',
        'Stale in-flight arm() cannot overwrite a newer arm() for another turn/round',
        JSON.stringify({ newerArmRes, staleOverwriteRes, winnerWatchView }));
    }

    // Final cleanup check: Parent window STILL owned after all Swarm runs!
    const stFinal = await client.callTool('mock_control', { op: 'stats' });
    check(stFinal.owners[WIN_PARENT] === 'sess170' && !stFinal.owners[WIN_A] && !stFinal.owners[WIN_B] && !stFinal.owners[WIN_C],
      'Parent session window remained untouched across all Swarm runs');

    await new Promise((resolve) => mcpSrv.close(resolve));
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    await client.close();
  }
} finally {
  try {
    fs.rmSync(RUN_TMP, { recursive: true, force: true });
  } catch {
    /* best effort scratch cleanup */
  }
}

console.log(`\nswarm-mouse-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
