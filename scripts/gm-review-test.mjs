// Mock-only tests for GameMaster temporary Audit / Review sessions (kind: 'review', Part A):
//   1. pickReviewModel cross-provider selection, usage avoidance, partner exclusion, and single-provider fallback
//   2. gm_review(start) creates kind:'review', permission:'read', round:1, byYou & watched, prepends audit preamble
//   3. User POST /message, /turn, /steer, /queue return 409 (err.review.readOnly); POST /stop & /abort succeed (200)
//   4. PATCH /api/sessions/:id & GM session_set/session_send/session_tell cannot elevate permission or bypass gm_review; session_read works
//   5. gm_review(reply) increments round, stops at maxRounds with extend guidance
//   6. gm_review(extend) is ALWAYS deferred (level:'danger') even when GM is FULL ACCESS; approving adds +4 rounds and unblocks reply; capped at 24
//   7. gm_review(close) stops if running, stores verdict/summary/closedAt, auto-archives while preserving LOG
import { TEST_DATA_DIR } from './lib/test-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDataDir, testPath } from './lib/test-paths.mjs';

await checkDataDir();

const { SessionStore } = await import('../server/sessions.js');
const { sessionRoute } = await import('../server/routes/sessions.js');
const { listSessionRewinds } = await import('../server/rewind.js');
const { slashCommands } = await import('../server/skills/command.js');
const { GmHost } = await import('../server/gm/host.js');
const { answerApproval, requestApproval } = await import('../server/approvals.js');
const { pickReviewModel, buildReviewPrompt, buildWorkflowReviewPrompt, REVIEW_EXTEND_CAP } = await import('../server/gm/review-session.js');
const claudeHarness = await import('../server/harness/claude.js');
const gmTools = await import('../server/gm/tools.js');
const gmPrompts = await import('../server/gm/prompts.js');

let passed = 0;
let failed = 0;
function check(ok, msg) {
  if (ok) {
    passed++;
    console.log(`  PASS  ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL  ${msg}`);
  }
}

function waitUntil(pred, timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (pred()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('timeout waiting for condition'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-gm-review-'));
const repoDir = path.join(tmpDir, 'repo');
fs.mkdirSync(repoDir, { recursive: true });
const sessionsDir = path.join(TEST_DATA_DIR, 'sessions');

try {
  // ── 1. pickReviewModel ────────────────────────────────────────────────
  console.log('\n[1] pickReviewModel cross-provider selection & fallback');
  const models = [
    { ref: 'claude-code/opus', provider: 'harness', harness: 'claude-code', label: 'Opus', ready: true },
    { ref: 'codex/gpt-5', provider: 'harness', harness: 'codex', label: 'Codex', ready: true },
    { ref: 'crunchserver/partner-1', provider: 'crunchserver', label: 'Partner', ready: true },
    { ref: 'openai/gpt-4o', provider: 'openai', label: 'GPT-4o', ready: true },
    { ref: 'deepseek/r1', provider: 'deepseek', label: 'R1', ready: false },
    { ref: 'mock/mock-agent', provider: 'mock', label: 'Mock', ready: true },
  ];

  const p1 = pickReviewModel({
    models,
    gmModelRef: 'claude-code/opus',
    usage: (ref) => (ref === 'codex/gpt-5' ? { usedMax: 95, near: true } : { usedMax: 20, near: false }),
  });
  check(
    !p1.error && p1.model.ref === 'openai/gpt-4o' && p1.sameProvider === false,
    `picks different-provider non-near-limit real model over near-limit and partner (${p1.model && p1.model.ref})`,
  );

  const pFallback = pickReviewModel({
    models: [{ ref: 'mock/mock-agent', provider: 'mock', label: 'Mock', ready: true }],
    gmModelRef: 'mock/mock-agent',
  });
  check(
    !pFallback.error && pFallback.model.ref === 'mock/mock-agent' && pFallback.sameProvider === true,
    'falls back to same-provider ready model with sameProvider:true when no other provider exists',
  );

  const pPartner = pickReviewModel({ models, gmModelRef: 'claude-code/opus', requestedRef: 'crunchserver/partner-1' });
  const pNotReady = pickReviewModel({ models, gmModelRef: 'claude-code/opus', requestedRef: 'deepseek/r1' });
  check(pPartner.error === 'partner' && pNotReady.error === 'notReady', 'explicit model rejects partner and not-ready models');

  const pre = buildReviewPrompt('Check server/rewind.js for bugs');
  check(
    pre.includes('READ ONLY') && pre.includes('[BLOCKER]') && pre.includes('[WARN]') && pre.includes('[NIT]') && pre.includes('[LGTM]'),
    'buildReviewPrompt prepends READ ONLY instruction and severity tags',
  );

  // ── 2. Full SessionStore + GmHost review session lifecycle ────────────
  console.log('\n[2] gm_review start / guards / reply / extend (deferred) / close');
  const fakeModels = [
    { ref: 'claude-code/opus', provider: 'harness', harness: 'claude-code', label: 'Opus', providerLabel: 'Claude Code', ready: true, vision: true },
    { ref: 'openai/audit-gpt', provider: 'openai', model: 'audit-gpt', label: 'Audit GPT', providerLabel: 'OpenAI', ready: true, vision: false },
  ];
  const fakeSettings = {
    defaultModel: 'claude-code/opus',
    defaultPermission: 'edit',
    replyLang: 'en',
    workspaces: [repoDir],
    lastWorkspace: repoDir,
    addWorkspace: (w) => path.resolve(w),
    setDefaultModel: () => {},
    setDefaultPermission: () => {},
    models: () => fakeModels,
    resolve: (ref) => fakeModels.find((m) => m.ref === ref) || null,
  };

  const seenPrompts = [];
  const seenRunnerOpts = [];
  let holdTurnRelease = null;
  const store = new SessionStore({
    dir: sessionsDir,
    settings: fakeSettings,
    runner: async (opts) => {
      const prompt = String(opts.messages[opts.messages.length - 1].content || '');
      seenPrompts.push(prompt);
      seenRunnerOpts.push({ permission: opts.permission, noPlan: !!opts.noPlan, approveNoPlan: !!(opts.approve && opts.approve.noPlan) });
      opts.emit({ type: 'turn.start' });
      if (prompt.includes('[HOLD]')) {
        await new Promise((resolve) => {
          holdTurnRelease = resolve;
          opts.signal.addEventListener('abort', () => resolve(), { once: true });
        });
      }
      opts.emit({ type: 'text.delta', text: '[LGTM] looks clean' });
      opts.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: '[LGTM] looks clean' }] });
    },
  });

  const gmHost = new GmHost({ store, settings: fakeSettings, mcpUrl: 'http://127.0.0.1:0/api/gm/mcp' });
  store.gm = gmHost;
  // Create GM session in FULL ACCESS to prove extend STILL defers to the user!
  const gmSession = store.create({ title: 'GameMaster', workspace: gmHost.dir, modelRef: 'claude-code/opus', permission: 'full', kind: 'gm', register: false, quiet: true });
  gmHost.data.sessionId = gmSession.id;

  // Build GM tools using GmHost's real handlersFor() so deferred approvals run through the real deferred flow!
  const fakeGmRun = { ac: new AbortController(), events: [] };
  const tools = gmHost.handlersFor(gmSession, fakeGmRun, 'en');

  // Start review (model omitted -> should auto-pick openai/audit-gpt, different from claude-code/opus!)
  const startRes = await tools.gm_review({
    action: 'start',
    folder: repoDir,
    title: 'Security Audit',
    prompt: 'Audit recent changes carefully',
    maxRounds: 2,
  });
  const startOut = JSON.parse(startRes.output);
  check(
    startRes.ok &&
      startOut.model === 'openai/audit-gpt' &&
      startOut.provider === 'openai' &&
      startOut.sameProvider === false &&
      startOut.round === 1 &&
      startOut.maxRounds === 2 &&
      startOut.state === 'active',
    `gm_review(start) auto-picks cross-provider model and starts Round 1 (${startRes.output})`,
  );

  const revSession = store.get(startOut.id);
  const revMeta = store.meta(revSession);
  check(
    revSession.kind === 'review' &&
      revSession.permission === 'read' &&
      !!revSession.gmBy &&
      gmHost.watching(revSession.id) &&
      revMeta.review &&
      revMeta.review.state === 'active' &&
      revMeta.review.round === 1 &&
      revMeta.review.maxRounds === 2 &&
      revMeta.canSteer === false,
    'review session enforces kind:"review", permission:"read", byYou, watched, canSteer:false, and exposes meta.review',
  );
  await waitUntil(() => !store.runs.has(revSession.id));
  check(seenPrompts[0] && seenPrompts[0].includes('[Audit / Review Request from GameMaster]') && seenPrompts[0].includes('Audit recent changes carefully'), 'Round 1 prepends audit preamble');
  check(
    seenRunnerOpts[0] && seenRunnerOpts[0].permission === 'read' && seenRunnerOpts[0].noPlan === true && seenRunnerOpts[0].approveNoPlan === true,
    'kind:"review" passes noPlan:true (and approve.noPlan:true) with permission:"read" to runner',
  );

  // ── 3. User HTTP write blockade (409) & emergency stop (200) ──────────
  console.log('\n[3] HTTP user write blockade (409) & emergency stop (200)');
  const callRoute = async (method, urlPath, bodyObj = {}) => {
    let status = 0;
    let body = null;
    try {
      await sessionRoute(
        { headers: {} },
        {},
        new URL(`http://localhost${urlPath}`),
        urlPath,
        method,
        {
          store,
          settings: fakeSettings,
          gm: gmHost,
          studio: { root: tmpDir },
          readJson: async () => bodyObj,
          sendJson: (_res, code, data) => {
            status = code;
            body = data;
          },
          rulesFolder: (s) => s.workspace,
          rulesView: () => ({}),
        },
      );
    } catch (err) {
      status = err.status || 500;
      body = { error: err.message, key: err.key || null };
    }
    return { status, body };
  };

  const rMsg = await callRoute('POST', `/api/sessions/${revSession.id}/message`, { content: 'hi' });
  const rTurn = await callRoute('POST', `/api/sessions/${revSession.id}/turn`, { content: 'hi' });
  const rSteer = await callRoute('POST', `/api/sessions/${revSession.id}/steer`, { content: 'hi' });
  const rQueue = await callRoute('POST', `/api/sessions/${revSession.id}/queue`, { content: 'hi' });
  const rStop = await callRoute('POST', `/api/sessions/${revSession.id}/stop`);
  const rAbort = await callRoute('POST', `/api/sessions/${revSession.id}/abort`);

  check(
    rMsg.status === 409 && rMsg.body.key === 'err.review.readOnly' &&
      rTurn.status === 409 && rTurn.body.key === 'err.review.readOnly' &&
      rSteer.status === 409 && rSteer.body.key === 'err.review.readOnly' &&
      rQueue.status === 409 && rQueue.body.key === 'err.review.readOnly',
    'POST /message, /turn, /steer, and /queue all return 409 (err.review.readOnly)',
  );
  check(rStop.status === 200 && rAbort.status === 200, 'POST /stop and /abort are allowed for emergency stop (200)');

  // Rewind & slash commands exclude kind:'review'
  let rewindRefused = false;
  try {
    listSessionRewinds(store, revSession.id);
  } catch (err) {
    rewindRefused = err.status === 400;
  }
  check(rewindRefused && slashCommands({ kind: 'review', provider: 'openai' }).length === 0, 'rewind and slash commands exclude kind:"review"');

  // ── 4. Permission lock & GM tool guards ───────────────────────────────
  console.log('\n[4] Permission lock & GM tool guards');
  const rPatchEdit = await callRoute('PATCH', `/api/sessions/${revSession.id}`, { permission: 'edit' });
  const rPatchFull = await callRoute('PATCH', `/api/sessions/${revSession.id}`, { permission: 'full' });
  const gmSetRes = await tools.session_set({ id: revSession.id, permission: 'edit' });
  const gmSendRes = await tools.session_send({ id: revSession.id, title: 'x', text: 'bypass' });
  const gmTellRes = await tools.session_tell({ id: revSession.id, text: 'bypass' });
  const gmReadRes = await tools.session_read({ id: revSession.id });

  check(
    rPatchEdit.status === 409 && rPatchFull.status === 409 && revSession.permission === 'read',
    'PATCH /api/sessions/:id cannot elevate review session permission above read',
  );
  check(
    !gmSetRes.ok && gmSetRes.output.includes('gm_review') &&
      !gmSendRes.ok && gmSendRes.output.includes('gm_review') &&
      !gmTellRes.ok && gmTellRes.output.includes('gm_review') &&
      gmReadRes.ok,
    'GM session_set/session_send/session_tell guide to gm_review while session_read stays allowed',
  );

  // ── 5. gm_review(reply) & maxRounds limit ─────────────────────────────
  console.log('\n[5] gm_review(reply) & maxRounds limit + extend (deferred)');
  const rep2 = await tools.gm_review({ action: 'reply', id: `#${revSession.seq}`, text: 'Please verify line 42 as well.' });
  const rep2Out = JSON.parse(rep2.output);
  check(rep2.ok && rep2Out.round === 2 && rep2Out.maxRounds === 2, 'gm_review(reply) advances round to 2/2');
  await waitUntil(() => !store.runs.has(revSession.id));

  // Round 2/2 reached -> reply must fail and mention action: "extend"
  const rep3Blocked = await tools.gm_review({ action: 'reply', id: revSession.id, text: 'One more check' });
  check(
    !rep3Blocked.ok && rep3Blocked.output.includes('maxRounds') && rep3Blocked.output.includes('extend'),
    `gm_review(reply) at maxRounds is refused and guides to action:"extend" (${rep3Blocked.output})`,
  );

  // ── 6. gm_review(extend): ALWAYS deferred even in FULL ACCESS ─────────
  const extRes = await tools.gm_review({ action: 'extend', id: revSession.id, reason: 'One blocker still needs re-check' });
  check(
    extRes.ok && extRes.summary === 'deferred' && !!extRes.deferred && revSession.review.maxRounds === 2,
    `gm_review(extend) is deferred to user even when GM is FULL ACCESS (deferred=${extRes.deferred}, maxRounds still 2)`,
  );

  // User approves the deferred card -> maxRounds increases by +4 (2 -> 6)
  const answered = answerApproval(`${gmSession.id}:${extRes.deferred}`, 'allow');
  check(answered === true, 'user approves deferred extend card');
  await waitUntil(() => revSession.review.maxRounds === 6);
  check(revSession.review.maxRounds === 6 && store.meta(revSession).review.maxRounds === 6, 'approved extend raises maxRounds from 2 to 6 (+4)');

  // Now reply succeeds for Round 3/6!
  const rep3Ok = await tools.gm_review({ action: 'reply', id: revSession.id, text: '[HOLD] Re-check after fix' });
  const rep3Out = JSON.parse(rep3Ok.output);
  check(rep3Ok.ok && rep3Out.round === 3 && rep3Out.maxRounds === 6, 'gm_review(reply) succeeds after extend (round 3/6)');
  await waitUntil(() => store.runs.has(revSession.id));

  // Hard cap check at 24
  revSession.review.maxRounds = REVIEW_EXTEND_CAP;
  const extCap = await tools.gm_review({ action: 'extend', id: revSession.id, reason: 'too many' });
  check(!extCap.ok && extCap.output.includes(String(REVIEW_EXTEND_CAP)), `gm_review(extend) refuses at hard cap (${REVIEW_EXTEND_CAP})`);
  revSession.review.maxRounds = 6;

  // ── 7. gm_review(close): stops running turn, saves verdict/summary, auto-archives ──
  console.log('\n[7] gm_review(close) stops running turn & auto-archives keeping LOG');
  const closeRes = await tools.gm_review({
    action: 'close',
    id: revSession.id,
    verdict: 'fixed',
    summary: 'All blockers fixed and verified.',
  });
  const closeOut = JSON.parse(closeRes.output);
  if (holdTurnRelease) holdTurnRelease();
  await waitUntil(() => !store.runs.has(revSession.id));

  const closedMeta = store.meta(revSession);
  check(
    closeRes.ok &&
      closeOut.state === 'closed' &&
      closeOut.verdict === 'fixed' &&
      closeOut.archived === true &&
      revSession.archived === true &&
      closedMeta.review.state === 'closed' &&
      closedMeta.review.verdict === 'fixed' &&
      closedMeta.review.summary === 'All blockers fixed and verified.' &&
      !!closedMeta.review.closedAt &&
      revSession.turns.length >= 2,
    'gm_review(close) stops active run, saves verdict/summary/closedAt, auto-archives, and preserves LOG turns',
  );

  const repClosed = await tools.gm_review({ action: 'reply', id: revSession.id, text: 'after close' });
  const extClosed = await tools.gm_review({ action: 'extend', id: revSession.id, reason: 'after close' });
  check(!repClosed.ok && !extClosed.ok, 'closed review session rejects further reply and extend');

  // Tool schema & prompt checks
  const fancy = gmTools.MCP_TOOLS.filter((x) => /"(anyOf|oneOf|allOf|\$ref)"/.test(JSON.stringify(x.inputSchema))).map((x) => x.name);
  const rulesText = gmPrompts.gmRules({ tools: 'mcp' });
  check(
    gmTools.NAMES.size === 55 &&
      gmTools.NAMES.has('gm_review') &&
      gmTools.LEVEL.gm_review === 'normal' &&
      fancy.length === 0 &&
      rulesText.includes('gm_review') &&
      rulesText.includes('action: "extend"'),
    'gm_review is registered cleanly (55 tools, plain MCP schema, documented in gmRules)',
  );

  // ── 8. Claude Code noPlan READ ONLY mode & workflow review prompt ─────
  console.log('\n[8] Claude Code review noPlan mode (no ExitPlanMode, strict READ ONLY)');
  const wfPrompt = buildWorkflowReviewPrompt('Check git diff');
  check(
    wfPrompt.includes('ExitPlanMode') && wfPrompt.includes('VERDICT: LGTM') && wfPrompt.includes('VERDICT: BLOCKER'),
    'buildWorkflowReviewPrompt forbids ExitPlanMode/plan files and requires final VERDICT line',
  );

  const cfgNormalRead = claudeHarness.resolvePermissionConfig({ permission: 'read' });
  const cfgReviewNoPlan = claudeHarness.resolvePermissionConfig({ permission: 'read', noPlan: true });
  const cfgMerged = claudeHarness.resolvePermissionConfig({
    permission: 'read',
    approve: { noPlan: true },
    disallowedTools: ['Write', 'WebFetch'],
  });
  check(
    cfgNormalRead.permissionMode === 'plan' && cfgNormalRead.disallowedTools.length === 0,
    'regular READ ONLY session keeps --permission-mode plan',
  );
  check(
    cfgReviewNoPlan.permissionMode === 'default' &&
      ['Edit', 'Write', 'NotebookEdit', 'EnterPlanMode', 'ExitPlanMode'].every((t) => cfgReviewNoPlan.disallowedTools.includes(t)),
    'READ ONLY with noPlan uses --permission-mode default and disallows Edit/Write/NotebookEdit/EnterPlanMode/ExitPlanMode',
  );
  check(
    cfgMerged.permissionMode === 'default' &&
      cfgMerged.disallowedTools.includes('WebFetch') &&
      cfgMerged.disallowedTools.filter((t) => t === 'Write').length === 1 &&
      cfgMerged.disallowedTools.length === 6,
    'approve.noPlan merges and deduplicates with existing disallowedTools',
  );

  // End-to-end spawn check against a minimal fake claude CLI (verifies argv + READ ONLY denial on can_use_tool)
  const fakeCli = path.join(tmpDir, 'fake-claude-review.mjs');
  const probeFile = path.join(tmpDir, 'claude-probe.json');
  fs.writeFileSync(
    fakeCli,
    `import fs from 'node:fs';
import readline from 'node:readline';
const probe = ${JSON.stringify(probeFile)};
const rl = readline.createInterface({ input: process.stdin });
const results = { argv: process.argv.slice(2), decisions: {} };
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let pending = 0;
function finish() {
  fs.writeFileSync(probe, JSON.stringify(results));
  send({ type: 'assistant', message: { content: [{ type: 'text', text: '[LGTM] audited\\nVERDICT: LGTM' }] } });
  send({ type: 'result', subtype: 'success', is_error: false, result: '[LGTM] audited\\nVERDICT: LGTM', num_turns: 1, session_id: 'rev-s1' });
  setTimeout(() => process.exit(0), 20);
}
rl.on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { models: [], commands: [] } } });
  } else if (m.type === 'user') {
    pending = 2;
    send({ type: 'control_request', request_id: 'r-bash', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-bash', input: { command: 'rm -rf oops.txt' } } });
    send({ type: 'control_request', request_id: 'r-write', request: { subtype: 'can_use_tool', tool_name: 'Write', tool_use_id: 'tu-write', input: { file_path: 'oops.txt', content: 'x' } } });
  } else if (m.type === 'control_response') {
    results.decisions[m.response.request_id] = m.response.response?.behavior || 'unknown';
    pending--;
    if (pending <= 0) finish();
  }
});
`,
  );
  const prevClaudeBin = process.env.CRUNCH_CLAUDE_BIN;
  process.env.CRUNCH_CLAUDE_BIN = fakeCli;
  try {
    const readApprove = (opts) => requestApproval({ ...opts, scope: 'rev-noplan-test', mode: 'read' });
    readApprove.noPlan = true;
    const evs = [];
    await claudeHarness.runTurn({
      messages: [{ role: 'user', content: 'Review this repo' }],
      emit: (e) => evs.push(e),
      signal: new AbortController().signal,
      approve: readApprove,
      workspace: repoDir,
      permission: 'read',
      disallowedTools: ['WebFetch'],
      skills: false,
    });
    const probe = JSON.parse(fs.readFileSync(probeFile, 'utf8'));
    const pmIdx = probe.argv.indexOf('--permission-mode');
    const dtIdx = probe.argv.indexOf('--disallowedTools');
    const dtList = dtIdx >= 0 ? String(probe.argv[dtIdx + 1] || '').split(',') : [];
    check(
      pmIdx >= 0 && probe.argv[pmIdx + 1] === 'default' && !probe.argv.includes('plan'),
      `Claude CLI launched with --permission-mode default (not plan) for review noPlan turn`,
    );
    check(
      ['WebFetch', 'Edit', 'Write', 'NotebookEdit', 'EnterPlanMode', 'ExitPlanMode'].every((t) => dtList.includes(t)),
      `Claude CLI received merged --disallowedTools (${dtList.join(',')})`,
    );
    check(
      probe.decisions['r-bash'] === 'deny' && probe.decisions['r-write'] === 'deny',
      `can_use_tool strictly denies mutating Bash and Write in READ ONLY mode (${JSON.stringify(probe.decisions)})`,
    );
  } finally {
    if (prevClaudeBin === undefined) delete process.env.CRUNCH_CLAUDE_BIN;
    else process.env.CRUNCH_CLAUDE_BIN = prevClaudeBin;
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(testPath(TEST_DATA_DIR), { recursive: true, force: true });
}

console.log(`\ngm-review-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
