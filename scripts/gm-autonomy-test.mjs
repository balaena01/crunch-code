// Unit tests for GameMaster autonomy switches (autonomy.lab & autonomy.prohibitions + boss_resolve):
//   node scripts/gm-autonomy-test.mjs
// Zero real models or API calls. Verifies zero privilege escalation across every boundary.
import { TEST_DATA_DIR } from './lib/test-env.mjs';
import { checkDataDir, testPath } from './lib/test-paths.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

await checkDataDir();

const { Settings, DATA_DIR } = await import('../server/settings.js');
const { SessionStore } = await import('../server/sessions.js');
const { GmHost } = await import('../server/gm/host.js');
const { NAMES, LEVEL, MCP_TOOLS } = await import('../server/gm/tools.js');
const { gmRules, noticeText } = await import('../server/gm/prompts.js');
const {
  requestApproval,
  checkProhibited,
  askChanged,
  answerApproval,
  gmWarningRefusal,
  applyMode,
  approvalState,
  builtinHits,
  restoreAlways,
  setWorkspaceOf,
  setGameMasterOf,
} = await import('../server/approvals.js');
const { isGmStateFile } = await import('../server/gm/folder-guard.js');
const { SkillSmith } = await import('../server/skills/smith.js');
const { addItem, updateItem } = await import('../server/prohibitions.js');
const { GM_ROOT, SKILLS_ROOT } = await import('../server/tools.js');
const { normalizeScope } = await import('../server/lab/scope.js');

let passed = 0;
let failed = 0;
function check(ok, label) {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}`);
  } else {
    failed++;
    console.error(`  FAIL  ${label}`);
  }
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-gm-autonomy-work-'));
const sessionsDir = testPath(path.join(TEST_DATA_DIR, 'sessions'));
fs.mkdirSync(sessionsDir, { recursive: true });
fs.mkdirSync(testPath(GM_ROOT), { recursive: true });
fs.mkdirSync(testPath(SKILLS_ROOT), { recursive: true });
fs.writeFileSync(path.join(workDir, 'AGENTS.md'), '# test\n');
fs.writeFileSync(path.join(workDir, 'notes.txt'), 'hello\n');

const settings = new Settings();
settings.addWorkspace(workDir, { last: true });

// Minimal in-memory LAB stub backed by real normalizeScope() so Scope Contract validation matches production.
let labStartCount = 0;
const fakeLab = {
  prepare(session, body) {
    const contract = normalizeScope(body.scope || {}, {
      workspace: session.workspace,
      track: body.track || 'audit',
    });
    return { contract, slots: [{ modelRef: session.modelRef, tier: 'cloud' }], refuters: [] };
  },
};

const store = new SessionStore({
  dir: sessionsDir,
  settings,
  runner: async ({ emit }) => {
    emit({ type: 'text.delta', text: 'ok' });
    emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'ok' }] });
  },
});
store.lab = fakeLab;
store.startLab = (sid) => {
  labStartCount++;
  return { turnId: `lab-turn-${labStartCount}`, sessionId: sid };
};

const gm = new GmHost({ store, settings, mcpUrl: 'http://127.0.0.1:0/api/gm/mcp' });
store.gm = gm;

const extraHosts = [];

try {
  // ── 1. autonomy config: defaults, legacy gm.json compat, 400 validation, persistence ──
  console.log('\n[1] autonomy config defaults, legacy compatibility, validation & persistence');
  const v0 = gm.view();
  check(
    v0.autonomy && v0.autonomy.lab === false && v0.autonomy.prohibitions === false,
    'default autonomy is { lab: false, prohibitions: false }',
  );

  // Legacy gm.json without autonomy or gmWatch field must read cleanly (autonomy false/false, watch migrated to gmWatch)
  const gmJsonPath = testPath(path.join(DATA_DIR, 'gm.json'));
  const configJsonPath = testPath(path.join(DATA_DIR, 'config.json'));
  const gmSessionMeta = gm.start({ modelRef: 'mock/mock-agent', permission: 'full' });
  const gmSession = store.get(gmSessionMeta.id);
  gm.setState({ wake: { on: false } });
  const legacyWatched = store.create({ title: 'legacy-watch', workspace: workDir, modelRef: 'mock/mock-agent', permission: 'edit', quiet: true });
  const rawLegacy = JSON.parse(fs.readFileSync(gmJsonPath, 'utf8'));
  delete rawLegacy.autonomy;
  delete rawLegacy.gmWatch;
  rawLegacy.watch = [legacyWatched.id];
  fs.writeFileSync(gmJsonPath, JSON.stringify(rawLegacy, null, 1));

  const gmLegacy = new GmHost({ store, settings, mcpUrl: 'http://127.0.0.1:0/api/gm/mcp' });
  extraHosts.push(gmLegacy);
  const legacyAu = gmLegacy.getAutonomy();
  check(
    legacyAu.lab === false && legacyAu.prohibitions === false,
    'legacy gm.json without autonomy loads as { lab: false, prohibitions: false }',
  );
  check(
    gmLegacy.watching(legacyWatched.id) === true &&
      gmLegacy.canResolveWarning(legacyWatched.id) === false &&
      gmLegacy.data.gmWatch.includes(legacyWatched.id),
    'legacy gm.json without gmWatch migrates all watch entries into gmWatch (canResolveWarning=false until user re-watches)',
  );

  // Reject non-object and non-boolean values with 400 without mutating state
  const badBodies = [
    null,
    'true',
    123,
    [],
    { lab: 'true' },
    { lab: 1 },
    { lab: null },
    { prohibitions: 'false' },
    { prohibitions: 0 },
    { lab: true, prohibitions: 'yes' },
  ];
  let allBad400 = true;
  for (const bad of badBodies) {
    try {
      gm.setState({ autonomy: bad });
      allBad400 = false;
    } catch (err) {
      if (err.status !== 400 || err.key !== 'err.gm.autonomy') allBad400 = false;
    }
  }
  check(
    allBad400 && gm.getAutonomy().lab === false && gm.getAutonomy().prohibitions === false,
    'non-object and non-boolean autonomy inputs are rejected with 400 (err.gm.autonomy) atomically',
  );

  // Atomicity across other setState fields: 400 on autonomy must NOT partially mutate shown/wake
  const shownBefore = gm.data.shown;
  const wakeOnBefore = gm.data.wake.on;
  let partialErr = null;
  try {
    gm.setState({ shown: !shownBefore, wake: { on: !wakeOnBefore }, autonomy: { lab: 'bad' } });
  } catch (err) {
    partialErr = err;
  }
  check(
    partialErr?.status === 400 && gm.data.shown === shownBefore && gm.data.wake.on === wakeOnBefore,
    'setState rejects bad autonomy at the start without partially mutating shown/wake',
  );

  // WARN 5: Persist to config.json (settings.gmAutonomy), NOT gm.json; tampering gm.json cannot enable autonomy
  gm.setState({ autonomy: { lab: true, prohibitions: true } });
  const persistedConfig = JSON.parse(fs.readFileSync(configJsonPath, 'utf8'));
  const persistedGm = JSON.parse(fs.readFileSync(gmJsonPath, 'utf8'));
  const settingsReloaded = new Settings();
  const gmReloaded = new GmHost({ store, settings: settingsReloaded, mcpUrl: 'http://127.0.0.1:0/api/gm/mcp' });
  extraHosts.push(gmReloaded);
  check(
    persistedConfig.gmAutonomy?.lab === true &&
      persistedConfig.gmAutonomy?.prohibitions === true &&
      persistedGm.autonomy === undefined &&
      gmReloaded.getAutonomy().lab === true &&
      gmReloaded.getAutonomy().prohibitions === true,
    'autonomy persists to config.json (settings.gmAutonomy), omits gm.json, and reloads cleanly',
  );

  // Tampering gm.json with autonomy:{lab:true,prohibitions:true} while config.json is false MUST be ignored
  gm.setState({ autonomy: { lab: false, prohibitions: false } });
  const tamperedGm = JSON.parse(fs.readFileSync(gmJsonPath, 'utf8'));
  tamperedGm.autonomy = { lab: true, prohibitions: true };
  fs.writeFileSync(gmJsonPath, JSON.stringify(tamperedGm, null, 1));
  const settingsFresh = new Settings();
  const gmTamperTest = new GmHost({ store, settings: settingsFresh, mcpUrl: 'http://127.0.0.1:0/api/gm/mcp' });
  extraHosts.push(gmTamperTest);
  check(
    gmTamperTest.getAutonomy().lab === false &&
      gmTamperTest.getAutonomy().prohibitions === false &&
      gmTamperTest.view().autonomy.lab === false &&
      gmTamperTest.view().autonomy.prohibitions === false,
    'tampering gm.json with autonomy:{lab:true,prohibitions:true} is ignored (config.json is authoritative)',
  );

  // No GM MCP tool exposes autonomy mutation
  check(
    ![...NAMES].some((n) => /autonomy/i.test(n)),
    'no GM MCP tool can change autonomy settings',
  );

  // ── 2. autonomy.lab matrix (session_create & session_send) ────────────────────────────
  console.log('\n[2] autonomy.lab matrix (session_create & session_send)');
  const gmEvents = [];
  const gmRun = { ac: new AbortController(), events: gmEvents, listeners: new Set(), pending: new Map(), turnId: 'gm-turn-1' };
  store.runs.set(gmSession.id, gmRun);

  const child = store.create({ title: 'lab-target', workspace: workDir, modelRef: 'mock/mock-agent', permission: 'edit', quiet: true });
  gm.adopt(child);

  const callGm = (tool, args) => gm.handlersFor(gmSession, gmRun, 'en')[tool](args);
  const clearDeferred = () => {
    for (const d of [...gm.deferred.waiting()]) gm.cancelDeferred(d.id);
  };

  // 2a. OFF + FULL -> Deferred
  gmSession.permission = 'full';
  gm.setState({ autonomy: { lab: false } });
  const rOffCreate = await callGm('session_create', { title: 'lab-off', folder: workDir, party: { mode: 'lab', lab: { track: 'audit' } } });
  const rOffSend = await callGm('session_send', { id: `#${child.seq}`, title: child.title, text: 'audit local', party: { mode: 'lab', lab: { track: 'audit' } } });
  check(
    rOffCreate.summary === 'deferred' && rOffSend.summary === 'deferred' && labStartCount === 0,
    'autonomy.lab=false + FULL keeps LAB deferred on session_create and session_send',
  );
  clearDeferred();

  // 2b. ON + EDIT (non-FULL) -> Deferred
  gmSession.permission = 'edit';
  gm.setState({ autonomy: { lab: true } });
  const rEditCreate = await callGm('session_create', { title: 'lab-edit', folder: workDir, party: { mode: 'lab', lab: { track: 'audit' } } });
  const rEditSend = await callGm('session_send', { id: `#${child.seq}`, title: child.title, text: 'audit local', party: { mode: 'lab', lab: { track: 'audit' } } });
  check(
    rEditCreate.summary === 'deferred' && rEditSend.summary === 'deferred' && labStartCount === 0,
    'autonomy.lab=true + EDIT (non-FULL) keeps LAB deferred',
  );
  clearDeferred();

  // 2c. ON + FULL + GUI allowedWindows -> Deferred
  gmSession.permission = 'full';
  const rGuiCreate = await callGm('session_create', {
    title: 'lab-gui',
    folder: workDir,
    party: { mode: 'lab', lab: { track: 'audit', scope: { allowedWindows: ['title:Notepad'] } } },
  });
  const rGuiSend = await callGm('session_send', {
    id: `#${child.seq}`,
    title: child.title,
    text: 'audit gui',
    party: { mode: 'lab', lab: { track: 'audit', scope: { allowedWindows: ['title:Notepad'] } } },
  });
  check(
    rGuiCreate.summary === 'deferred' && rGuiSend.summary === 'deferred' && labStartCount === 0,
    'autonomy.lab=true + FULL + allowedWindows (GUI) stays deferred',
  );
  clearDeferred();

  // 2d. ON + FULL + destructivePolicy allow_mutating -> Deferred
  const rMutCreate = await callGm('session_create', {
    title: 'lab-mut',
    folder: workDir,
    party: { mode: 'lab', lab: { track: 'audit', scope: { destructivePolicy: 'allow_mutating', allowedHttpMethods: ['GET', 'POST'] } } },
  });
  const rMutSend = await callGm('session_send', {
    id: `#${child.seq}`,
    title: child.title,
    text: 'audit mutating',
    party: { mode: 'lab', lab: { track: 'audit', scope: { destructivePolicy: 'allow_mutating', allowedHttpMethods: ['GET', 'POST'] } } },
  });
  check(
    rMutCreate.summary === 'deferred' && rMutSend.summary === 'deferred' && labStartCount === 0,
    'autonomy.lab=true + FULL + destructivePolicy allow_mutating stays deferred',
  );
  clearDeferred();

  // 2e. ON + FULL + authorized_external -> Deferred
  const rExtSend = await callGm('session_send', {
    id: `#${child.seq}`,
    title: child.title,
    text: 'audit external',
    party: {
      mode: 'lab',
      lab: {
        track: 'audit',
        scope: {
          targetKind: 'authorized_external',
          allowedOrigins: ['https://example.com'],
          rateLimit: { requestsPerMin: 10 },
        },
      },
    },
  });
  check(
    rExtSend.summary === 'deferred' && labStartCount === 0,
    'autonomy.lab=true + FULL + authorized_external stays deferred',
  );
  clearDeferred();

  // 2f. ON + FULL + local + non-GUI + non-destructive -> AUTO-PASS with gm:autonomy-lab audit event
  gmEvents.length = 0;
  const rOkCreate = await callGm('session_create', {
    title: 'lab-auto-ok',
    folder: workDir,
    party: { mode: 'lab', lab: { track: 'audit' } },
  });
  const rOkSend = await callGm('session_send', {
    id: `#${child.seq}`,
    title: child.title,
    text: 'audit local safe',
    party: { mode: 'lab', lab: { track: 'audit' } },
  });
  const labAuditEvents = gmEvents.filter((e) => e.type === 'approval.auto' && e.reason === 'gm:autonomy-lab');
  check(
    rOkCreate.ok &&
      rOkCreate.summary !== 'deferred' &&
      rOkSend.ok &&
      rOkSend.summary !== 'deferred' &&
      labStartCount === 1 &&
      labAuditEvents.length === 2 &&
      labAuditEvents.every((e) => e.decision === 'allow'),
    `autonomy.lab=true + FULL + local non-GUI non-destructive passes without Deferred and logs gm:autonomy-lab (audit=${labAuditEvents.length})`,
  );

  // 2f2. ON + FULL + allowlisted local test/benchmark runners -> AUTO-PASS
  const safeEvalCases = [
    { label: 'python hardened bench + node test', track: 'optimize', evaluator: { test: 'node scripts/foo-test.mjs', bench: 'python lab_eval_v4_hardened.py --bench' } },
    { label: 'python scaleprep bench with module flag', track: 'optimize', evaluator: { bench: 'python lab_eval_v5_scaleprep.py --bench --module foo' } },
    { label: 'node --test', track: 'audit', evaluator: { test: 'node --test' } },
    { label: 'npm test', track: 'audit', evaluator: { test: 'npm test' } },
    { label: 'npm run bench', track: 'optimize', evaluator: { bench: 'npm run bench' } },
    { label: 'pytest -q', track: 'audit', evaluator: { test: 'pytest -q' } },
    { label: 'cargo test --release', track: 'audit', evaluator: { test: 'cargo test --release' } },
    { label: 'go test -v ./...', track: 'audit', evaluator: { test: 'go test -v ./...' } },
    { label: 'chained node && pytest', track: 'audit', evaluator: { test: 'node scripts/foo-test.mjs && pytest -q' } },
  ];
  const startsBeforeSafe = labStartCount;
  for (let i = 0; i < safeEvalCases.length; i++) {
    const sc = safeEvalCases[i];
    const rSafe = await callGm('session_send', {
      id: `#${child.seq}`,
      title: child.title,
      text: `safe eval ${sc.label}`,
      party: { mode: 'lab', lab: { track: sc.track, evaluator: sc.evaluator } },
    });
    check(
      rSafe.ok && rSafe.summary !== 'deferred' && labStartCount === startsBeforeSafe + i + 1,
      `autonomy.lab=true + FULL allows allowlisted local runner (${sc.label}) without Deferred`,
    );
  }
  const startsAfterSafe = labStartCount;

  // 2f3. ON + FULL + searchAllowed:true or local_service/allowedOrigins -> Deferred
  const rSearchOn = await callGm('session_send', {
    id: `#${child.seq}`,
    title: child.title,
    text: 'audit with search',
    party: { mode: 'lab', lab: { track: 'audit', scope: { searchAllowed: true } } },
  });
  const rLocalService = await callGm('session_send', {
    id: `#${child.seq}`,
    title: child.title,
    text: 'audit local service',
    party: {
      mode: 'lab',
      lab: { track: 'audit', scope: { targetKind: 'local_service', allowedOrigins: ['http://127.0.0.1:4500'] } },
    },
  });
  check(
    rSearchOn.summary === 'deferred' && rLocalService.summary === 'deferred' && labStartCount === startsAfterSafe,
    'autonomy.lab=true + FULL keeps searchAllowed:true and local_service/allowedOrigins deferred',
  );
  clearDeferred();

  // 2f4. ON + FULL + non-allowlisted / dangerous evaluator commands & option bypasses -> Deferred
  const unsafeEvalCmds = [
    { label: 'rm -rf', test: 'rm -rf build' },
    { label: 'git push --force', test: 'git push --force origin main' },
    { label: 'external redirect', test: 'echo evil > ../outside.txt' },
    { label: 'real workspace absolute write', test: `echo x > "${path.join(workDir, 'src', 'a.js')}"` },
    { label: 'network curl POST', test: 'curl -X POST https://example.com' },
    { label: 'network wget', test: 'wget http://127.0.0.1:8080/data' },
    { label: 'network PowerShell irm', test: 'irm https://example.com/script.ps1' },
    { label: 'network ssh', test: 'ssh user@example.com id' },
    { label: 'npm publish', test: 'npm publish' },
    { label: 'npm --tag test publish', test: 'npm --tag test publish' },
    { label: 'npm test --prefix external', test: 'npm test --prefix C:/other/project' },
    { label: 'npm run release', test: 'npm run release' },
    { label: 'npm run --silent release', test: 'npm run --silent release' },
    { label: 'npm run -s deploy', test: 'npm run -s deploy' },
    { label: 'yarn run fallback binary', test: 'yarn run firebase deploy' },
    { label: 'shell semicolon + case injection', test: 'npm test; case x in x) gh release delete v1 --yes;; esac' },
    { label: 'shell && + case injection', test: 'npm test && case x in x) gh release delete v1 --yes;; esac' },
    { label: 'shell if/then/fi control flow', test: 'if npm test; then gh release delete v1 --yes; fi' },
    { label: 'pytest @response-file', test: 'pytest @args.txt' },
    { label: 'gh release delete', test: 'gh release delete v1 --yes' },
    { label: 'gh api DELETE', test: 'gh api -X DELETE /repos/x/y' },
    { label: 'docker push', test: 'docker push foo' },
    { label: 'node -e inline', test: 'node -e "1"' },
    { label: 'node --env-file external', test: 'node --env-file=C:/other/.env a.js' },
    { label: 'NODE_OPTIONS env prefix', test: 'NODE_OPTIONS=--import=./x.mjs node a.js' },
    { label: 'python -c inline', test: 'python -c "1"' },
    { label: 'python eval --out external', test: 'python eval.py --out=C:/other/x.json' },
    { label: 'pytest --basetemp external', test: 'pytest --basetemp=C:/other/dir' },
    { label: 'python -m pytest --basetemp external', test: 'python -m pytest --basetemp=C:/other/dir' },
    { label: 'pytest --junitxml external', test: 'pytest --junitxml=C:/other/out.xml' },
    { label: 'path-qualified pytest binary', test: 'C:/other/pytest.exe' },
    { label: 'cargo publish', test: 'cargo publish' },
    { label: 'cargo test --manifest-path external', test: 'cargo test --manifest-path C:/other/Cargo.toml' },
    { label: 'cargo test --target-dir external', test: 'cargo test --target-dir C:/other/target' },
    { label: 'go test -exec injection', test: 'go test -exec "gh release delete v1 --yes" ./...' },
    { label: 'go test -o external', test: 'go test -o C:/other/out.exe ./...' },
    { label: 'command substitution', test: 'pytest $(whoami)' },
    { label: 'gm.json write', test: `echo {} > "${gmJsonPath}"` },
  ];
  for (const uc of unsafeEvalCmds) {
    const rBad = await callGm('session_send', {
      id: `#${child.seq}`,
      title: child.title,
      text: `audit bad eval ${uc.label}`,
      party: { mode: 'lab', lab: { track: 'audit', evaluator: { test: uc.test } } },
    });
    check(rBad.summary === 'deferred' && labStartCount === startsAfterSafe, `autonomy.lab keeps unsafe evaluator (${uc.label}) deferred`);
    clearDeferred();
  }

  // 2g. Existing FULL_PASS (session_create full without LAB, session_set full) stays intact
  gmEvents.length = 0;
  const rFullCreate = await callGm('session_create', { title: 'plain-full', folder: workDir, permission: 'full' });
  const rFullSet = await callGm('session_set', { id: `#${child.seq}`, permission: 'full' });
  const fullPassEvents = gmEvents.filter((e) => e.type === 'approval.auto' && e.reason === 'gm:full');
  check(
    rFullCreate.ok && rFullCreate.summary !== 'deferred' && rFullSet.ok && rFullSet.summary !== 'deferred' && fullPassEvents.length === 2,
    'existing FULL_PASS for session_create(full) and session_set(full) still works',
  );

  // ── 3. autonomy.prohibitions + gmWarningRefusal + boss_resolve ────────────────────────
  console.log('\n[3] autonomy.prohibitions + gmWarningRefusal + boss_resolve');
  check(
    NAMES.has('boss_resolve') &&
      LEVEL.boss_resolve === 'normal' &&
      MCP_TOOLS.some((t) => t.name === 'boss_resolve' && t.inputSchema.required.includes('note')),
    'boss_resolve is registered at level normal with required note in MCP_TOOLS',
  );

  // Configure approvals.js hooks to match server wiring
  setWorkspaceOf((scope) => {
    const s = store.sessions.get(scope);
    return s ? (s.kind === 'gm' ? [s.workspace, workDir] : s.workspace) : null;
  });
  setGameMasterOf((scope) => scope === gmSession.id);

  // Add one non-stopGameMaster repository prohibition and one stopGameMaster:true repository prohibition
  const softRule = addItem(workDir, {
    text: 'do not run git commit without asking',
    commands: ['git commit'],
    stopGameMaster: false,
  });
  const hardRule = addItem(workDir, {
    text: 'never run git reset --hard',
    commands: ['git reset --hard'],
    stopGameMaster: true,
  });
  check(!softRule.stopGameMaster && hardRule.stopGameMaster === true, 'created soft (non-stopGameMaster) and hard (stopGameMaster:true) repo rules');

  // Evaluator command hitting repo prohibition must also stay Deferred under autonomy.lab
  const rProhibEval = await callGm('session_send', {
    id: `#${child.seq}`,
    title: child.title,
    text: 'audit eval hitting prohibition',
    party: { mode: 'lab', lab: { track: 'audit', evaluator: { test: 'git commit -m sneaky' } } },
  });
  check(rProhibEval.summary === 'deferred' && labStartCount === startsAfterSafe, 'autonomy.lab keeps evaluator matching repo prohibition deferred');
  clearDeferred();

  // Helper: start a pending prohibition warning or BOSS in a given session
  const unwatched = store.create({ title: 'unwatched-child', workspace: workDir, modelRef: 'mock/mock-agent', permission: 'edit', quiet: true });
  const watchedChild = store.create({ title: 'watched-child', workspace: workDir, modelRef: 'mock/mock-agent', permission: 'edit', quiet: true });
  gm.adopt(watchedChild);

  const openPending = (session, callId, fn, { wireStore = false } = {}) => {
    const ac = new AbortController();
    const evs = [];
    let blockedMsg = '';
    const run = { ac, events: evs, listeners: new Set(), pending: new Map(), turnId: `t-${callId}` };
    store.runs.set(session.id, run);
    const emit = (ev) => {
      if (wireStore) {
        store.onEvent(session, run, { t: Date.now(), ...ev });
      } else {
        evs.push(ev);
        if (ev.type === 'approval.request') run.pending.set(ev.id, { id: ev.id, tool: ev.tool, target: ev.target, prohibited: !!ev.prohibited });
        if (ev.type === 'approval.resolved') run.pending.delete(ev.id);
      }
    };
    const promise = fn({ emit, signal: ac.signal, onBlocked: (r) => (blockedMsg = r), run });
    const key = `${session.id}:${callId}`;
    return {
      key,
      run,
      evs,
      promise,
      getBlocked: () => blockedMsg,
      cleanup: () => {
        ac.abort();
        store.runs.delete(session.id);
      },
    };
  };

  // 3a. autonomy.prohibitions OFF -> boss_resolve refused with boss_note guidance
  gm.setState({ autonomy: { prohibitions: false } });
  const pOff = openPending(watchedChild, 'w-off', ({ emit, signal, onBlocked }) =>
    checkProhibited({
      id: 'w-off',
      tool: 'run_command',
      emit,
      signal,
      scope: watchedChild.id,
      mode: 'edit',
      watched: true,
      details: { target: 'git commit -m test', op: { kind: 'command', command: 'git commit -m test', cwd: workDir } },
      onBlocked,
    }),
  );
  const resOff = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pOff.key, decision: 'allow', note: 'safe commit' });
  check(
    !resOff.ok && resOff.output.includes('boss_note') && gmWarningRefusal(pOff.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id }) === null,
    'autonomy.prohibitions=false refuses boss_resolve and directs to boss_note (warning remains pending)',
  );
  pOff.cleanup();
  await pOff.promise;

  // Turn autonomy.prohibitions ON
  gm.setState({ autonomy: { prohibitions: true } });

  // 3b. Valid non-stopGameMaster warning: missing/oversized note & always rejected, boss_detail metadata, then allow -> gmOnce
  const pAllow = openPending(watchedChild, 'w-allow', ({ emit, signal, onBlocked }) =>
    checkProhibited({
      id: 'w-allow',
      tool: 'run_command',
      emit,
      signal,
      scope: watchedChild.id,
      mode: 'edit',
      watched: true,
      details: { target: 'git commit -m ok', op: { kind: 'command', command: 'git commit -m ok', cwd: workDir } },
      onBlocked,
    }),
  );
  const detailAllowRes = await callGm('boss_detail', { id: `#${watchedChild.seq}`, item: pAllow.key });
  const detailAllowJson = JSON.parse(detailAllowRes.output.replace(/^<session-output[^>]*>\n|\n<\/session-output>$/g, ''));
  check(
    detailAllowRes.ok &&
      Array.isArray(detailAllowJson.hits) &&
      detailAllowJson.hits.length === 1 &&
      detailAllowJson.hits[0].builtin === false &&
      detailAllowJson.hits[0].stopGameMaster === false &&
      detailAllowJson.outcome === false &&
      detailAllowJson.resolvableByGm === true,
    'boss_detail returns hits metadata, outcome:false, and resolvableByGm:true for eligible warning',
  );

  const resNoNote = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pAllow.key, decision: 'allow', note: '   ' });
  const res4Lines = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pAllow.key, decision: 'allow', note: 'a\nb\nc\nd' });
  const res301Chars = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pAllow.key, decision: 'allow', note: 'x'.repeat(301) });
  const resAlwaysRefusal = gmWarningRefusal(pAllow.key, 'always', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
  const resTurnRefusal = gmWarningRefusal(pAllow.key, 'turn', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
  const resAlwaysTool = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pAllow.key, decision: 'always', note: 'try always' });
  check(
    !resNoNote.ok &&
      !res4Lines.ok &&
      !res301Chars.ok &&
      resAlwaysRefusal?.status === 400 &&
      resTurnRefusal?.status === 400 &&
      !resAlwaysTool.ok,
    'boss_resolve requires non-empty note, rejects >3 lines / >300 chars without truncating, and rejects always/turn (400)',
  );

  const longValidNote = `User explicitly requested this local commit. ${'details '.repeat(25).trim()}`;
  gmEvents.length = 0;
  const resAllow = await callGm('boss_resolve', {
    id: `#${watchedChild.seq}`,
    item: pAllow.key,
    decision: 'allow',
    note: longValidNote,
  });
  const allowDecision = await pAllow.promise;
  const allowResolvedEv = pAllow.evs.find((e) => e.type === 'approval.resolved');
  const allowAuditEv = gmEvents.find((e) => e.type === 'approval.auto' && e.reason === 'gm:autonomy-prohibition');
  const allowViewRec = gm.view().resolved.find((r) => r.id === pAllow.key);
  check(
    resAllow.ok &&
      allowDecision === 'allow' &&
      allowResolvedEv?.prohibited === 'gmOnce' &&
      allowResolvedEv?.gmNote === longValidNote &&
      approvalState(watchedChild.id).always.length === 0 &&
      !!allowAuditEv &&
      allowAuditEv.note === longValidNote &&
      allowViewRec?.how === 'gmOnce',
    'boss_resolve(allow) resolves once as gmOnce, preserves full note in gmNote & audit event, and never adds ALWAYS',
  );
  store.runs.delete(watchedChild.id);

  // 3c. Valid non-stopGameMaster warning: deny -> gmStopped with blockedReason + GameMaster note
  const pDeny = openPending(watchedChild, 'w-deny', ({ emit, signal, onBlocked }) =>
    checkProhibited({
      id: 'w-deny',
      tool: 'run_command',
      emit,
      signal,
      scope: watchedChild.id,
      mode: 'edit',
      watched: true,
      details: { target: 'git commit -m unasked', op: { kind: 'command', command: 'git commit -m unasked', cwd: workDir } },
      onBlocked,
    }),
  );
  gmEvents.length = 0;
  const resDeny = await callGm('boss_resolve', {
    id: `#${watchedChild.seq}`,
    item: pDeny.key,
    decision: 'deny',
    note: 'User did not ask to commit yet.',
  });
  const denyDecision = await pDeny.promise;
  const denyResolvedEv = pDeny.evs.find((e) => e.type === 'approval.resolved');
  const denyAuditEv = gmEvents.find((e) => e.type === 'approval.auto' && e.reason === 'gm:autonomy-prohibition');
  const denyViewRec = gm.view().resolved.find((r) => r.id === pDeny.key);
  check(
    resDeny.ok &&
      denyDecision === 'deny' &&
      denyResolvedEv?.prohibited === 'gmStopped' &&
      pDeny.getBlocked().includes('Crunch Code stopped this action') &&
      pDeny.getBlocked().includes('Do not try another way') &&
      pDeny.getBlocked().includes('GameMaster note: User did not ask to commit yet.') &&
      !!denyAuditEv &&
      denyAuditEv.note === 'User did not ask to commit yet.' &&
      denyViewRec?.how === 'gmStopped',
    'boss_resolve(deny) stops action as gmStopped, preserves blockedReason + GM note in onBlocked, and logs full note',
  );
  store.runs.delete(watchedChild.id);

  // 3c2. Sibling delayed push timers: resolving item-a keeps item-b's delayed push timer intact
  {
    gm.setState({ notify: { level: 'quiet' } });
    const pSib = openPending(
      watchedChild,
      'sib-a',
      ({ emit, signal, onBlocked }) =>
        checkProhibited({
          id: 'sib-a',
          tool: 'run_command',
          emit,
          signal,
          scope: watchedChild.id,
          mode: 'edit',
          watched: true,
          details: { target: 'git commit -m sib', op: { kind: 'command', command: 'git commit -m sib', cwd: workDir } },
          onBlocked,
        }),
      { wireStore: true },
    );
    const sibBKey = `${watchedChild.id}:sib-b`;
    gm.pushLater(watchedChild.id, 'boss', { target: 'a' }, pSib.run, pSib.key);
    gm.pushLater(watchedChild.id, 'boss', { target: 'b' }, pSib.run, sibBKey);
    const hadBoth = gm.latePush.size === 2;
    const resSib = await callGm('boss_resolve', {
      id: `#${watchedChild.seq}`,
      item: pSib.key,
      decision: 'allow',
      note: 'resolve only sib-a',
    });
    await pSib.promise;
    const remainingKeys = [...gm.latePush.keys()];
    check(
      hadBoth &&
        resSib.ok &&
        remainingKeys.length === 1 &&
        remainingKeys[0].includes('sib-b'),
      'boss_resolve cancels only the resolved card delayed push timer and preserves sibling timer',
    );
    gm.cancelLate(watchedChild.id);
    gm.setState({ notify: { level: 'normal' } });
    store.runs.delete(watchedChild.id);
  }

  // 3c3. BLOCKER 1: boss_resolve(allow) MUST refuse high-risk, data-dir sensitive, and ASK-mode uncovered actions
  {
    // High-risk command (rm -rf) matching soft rule
    const pHigh = openPending(watchedChild, 'w-high', ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: 'w-high',
        tool: 'run_command',
        emit,
        signal,
        scope: watchedChild.id,
        mode: 'edit',
        watched: true,
        details: {
          target: 'git commit -m ok && rm -rf build',
          op: { kind: 'command', command: 'git commit -m ok && rm -rf build', cwd: workDir },
        },
        onBlocked,
      }),
    );
    const refHigh = gmWarningRefusal(pHigh.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    const resHigh = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pHigh.key, decision: 'allow', note: 'try rm -rf' });
    check(refHigh?.status === 403 && !resHigh.ok, 'boss_resolve(allow) refuses high-risk command (git commit && rm -rf) with 403');
    pHigh.cleanup();
    await pHigh.promise;

    // Data-folder write matching soft rule
    const pData = openPending(watchedChild, 'w-data', ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: 'w-data',
        tool: 'run_command',
        emit,
        signal,
        scope: watchedChild.id,
        mode: 'edit',
        watched: true,
        details: {
          target: `git commit -m ok && echo x > "${path.join(DATA_DIR, 'other.txt')}"`,
          op: { kind: 'command', command: `git commit -m ok && echo x > "${path.join(DATA_DIR, 'other.txt')}"`, cwd: workDir },
        },
        onBlocked,
      }),
    );
    const refData = gmWarningRefusal(pData.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    const resData = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pData.key, decision: 'allow', note: 'try data dir' });
    check(refData?.status === 403 && !resData.ok, 'boss_resolve(allow) refuses data-folder command with 403');
    pData.cleanup();
    await pData.promise;

    // ASK-mode child (not covered by always) -> allow refused (403); deny still allowed
    const askChild = store.create({ title: 'ask-child', workspace: workDir, modelRef: 'mock/mock-agent', permission: 'ask', quiet: true });
    gm.adopt(askChild);
    const pAsk = openPending(askChild, 'w-ask', ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: 'w-ask',
        tool: 'run_command',
        emit,
        signal,
        scope: askChild.id,
        mode: 'ask',
        watched: true,
        details: { target: 'git commit -m ask', heads: ['git commit'], op: { kind: 'command', command: 'git commit -m ask', cwd: workDir } },
        onBlocked,
      }),
    );
    const refAskAllow = gmWarningRefusal(pAsk.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    const resAskAllow = await callGm('boss_resolve', { id: `#${askChild.seq}`, item: pAsk.key, decision: 'allow', note: 'try ask allow' });
    check(refAskAllow?.status === 403 && !resAskAllow.ok, 'boss_resolve(allow) refuses ASK-mode child without ALWAYS coverage (403)');
    // Once ALWAYS covers `git commit`, allow is permitted
    restoreAlways(askChild.id, [{ tool: 'run_command', head: 'git commit' }]);
    const refAskCovered = gmWarningRefusal(pAsk.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    check(refAskCovered === null, 'boss_resolve(allow) permits ASK-mode child once ALWAYS covers the command head');
    pAsk.cleanup();
    await pAsk.promise;

    // WARN 1: permission lowered from EDIT -> ASK while warning is waiting updates p.eff -> 403 refusal
    const pLower = openPending(watchedChild, 'w-lower', ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: 'w-lower',
        tool: 'run_command',
        emit,
        signal,
        scope: watchedChild.id,
        mode: 'edit',
        watched: true,
        details: { target: 'git commit -m lower', op: { kind: 'command', command: 'git commit -m lower', cwd: workDir } },
        onBlocked,
      }),
    );
    const beforeLower = gmWarningRefusal(pLower.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    applyMode(watchedChild.id, 'ask');
    const afterLowerRef = gmWarningRefusal(pLower.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    const afterLowerTool = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pLower.key, decision: 'allow', note: 'try after lowering to ask' });
    check(
      beforeLower === null && afterLowerRef?.status === 403 && !afterLowerTool.ok,
      'applyMode lowering EDIT -> ASK while warning waits updates p.eff and causes boss_resolve(allow) to return 403',
    );
    pLower.cleanup();
    await pLower.promise;
  }

  // 3c4. WARN 4: live re-check catches prohibitions.json updated to stopGameMaster:true while warning waits
  {
    const pLive = openPending(watchedChild, 'w-live', ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: 'w-live',
        tool: 'run_command',
        emit,
        signal,
        scope: watchedChild.id,
        mode: 'edit',
        watched: true,
        details: { target: 'git commit -m live', op: { kind: 'command', command: 'git commit -m live', cwd: workDir } },
        onBlocked,
      }),
    );
    const beforeEdit = gmWarningRefusal(pLive.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    updateItem(workDir, softRule.id, { stopGameMaster: true });
    const afterEditRef = gmWarningRefusal(pLive.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    const afterEditTool = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pLive.key, decision: 'allow', note: 'try after escalation' });
    updateItem(workDir, softRule.id, { stopGameMaster: false });
    check(
      beforeEdit === null && afterEditRef?.status === 403 && !afterEditTool.ok,
      'live re-check refuses boss_resolve (403) if prohibitions.json adds stopGameMaster:true while waiting',
    );
    pLive.cleanup();
    await pLive.promise;
  }

  // 3c5. v1 legacy prohibitions.json (inferred stopGameMaster)
  {
    const v1Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-gm-autonomy-v1-'));
    try {
      fs.mkdirSync(path.join(v1Dir, '.crunch-code'), { recursive: true });
      fs.writeFileSync(
        path.join(v1Dir, '.crunch-code', 'prohibitions.json'),
        JSON.stringify({
          items: [
            { id: 'v1-soft', text: 'do not run git commit', commands: ['git commit'] },
            { id: 'v1-hard', text: 'never kill processes by name', commands: ['pkill -f'] },
          ],
        }),
      );
      settings.addWorkspace(v1Dir);
      const v1Child = store.create({ title: 'v1-child', workspace: v1Dir, modelRef: 'mock/mock-agent', permission: 'edit', quiet: true });
      gm.adopt(v1Child);
      const pV1Hard = openPending(v1Child, 'w-v1-hard', ({ emit, signal, onBlocked }) =>
        checkProhibited({
          id: 'w-v1-hard',
          tool: 'run_command',
          emit,
          signal,
          scope: v1Child.id,
          mode: 'edit',
          watched: true,
          details: { target: 'pkill -f node', op: { kind: 'command', command: 'pkill -f node', cwd: v1Dir } },
          onBlocked,
        }),
      );
      const refV1Hard = gmWarningRefusal(pV1Hard.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
      pV1Hard.cleanup();
      await pV1Hard.promise;

      const pV1Soft = openPending(v1Child, 'w-v1-soft', ({ emit, signal, onBlocked }) =>
        checkProhibited({
          id: 'w-v1-soft',
          tool: 'run_command',
          emit,
          signal,
          scope: v1Child.id,
          mode: 'edit',
          watched: true,
          details: { target: 'git commit -m v1', op: { kind: 'command', command: 'git commit -m v1', cwd: v1Dir } },
          onBlocked,
        }),
      );
      const resV1Soft = await callGm('boss_resolve', { id: `#${v1Child.seq}`, item: pV1Soft.key, decision: 'allow', note: 'v1 soft ok' });
      const v1SoftDecision = await pV1Soft.promise;
      store.runs.delete(v1Child.id);
      check(
        refV1Hard?.status === 403 && resV1Soft.ok && v1SoftDecision === 'allow',
        'v1 legacy prohibitions.json refuses inferred stopGameMaster rule (403) and allows soft rule',
      );
    } finally {
      fs.rmSync(v1Dir, { recursive: true, force: true });
    }
  }

  // 3d. All built-in prohibitions MUST be refused (403)
  const builtinCases = [
    {
      label: 'builtin:prohibitions',
      op: { kind: 'write', paths: [path.join(workDir, '.crunch-code', 'prohibitions.json')], cwd: workDir },
    },
    {
      label: 'builtin:instructions',
      op: { kind: 'write', paths: [path.join(workDir, 'AGENTS.md')], cwd: workDir },
    },
    {
      label: 'builtin:keys',
      op: { kind: 'read', paths: [path.join(DATA_DIR, 'config.json')], cwd: workDir },
    },
    {
      label: 'builtin:skills',
      op: { kind: 'write', paths: [path.join(SKILLS_ROOT, 'demo', 'SKILL.md')], cwd: workDir },
    },
    {
      label: 'builtin:gamemaster',
      op: { kind: 'write', paths: [path.join(GM_ROOT, 'notes.md')], cwd: workDir },
    },
    {
      label: 'builtin:gm-state (gm.json)',
      op: { kind: 'write', paths: [path.join(DATA_DIR, 'gm.json')], cwd: workDir },
    },
    {
      label: 'builtin:gm-state (gm-inbox.json)',
      op: { kind: 'write', paths: [path.join(DATA_DIR, 'gm-inbox.json')], cwd: workDir },
    },
  ];
  for (let i = 0; i < builtinCases.length; i++) {
    const bc = builtinCases[i];
    const p = openPending(watchedChild, `w-bi-${i}`, ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: `w-bi-${i}`,
        tool: bc.op.kind === 'read' ? 'read_file' : 'write_file',
        emit,
        signal,
        scope: watchedChild.id,
        mode: 'edit',
        watched: true,
        details: { target: bc.op.paths[0], op: bc.op },
        onBlocked,
      }),
    );
    const ref = gmWarningRefusal(p.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    const toolRes = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: p.key, decision: 'allow', note: 'try builtin' });
    check(
      ref?.status === 403 && !toolRes.ok && approvalState(watchedChild.id).pending === 1,
      `refuses ${bc.label} with 403 and keeps warning pending`,
    );
    p.cleanup();
    await p.promise;
  }

  // 3d2. WARN 7: gm.json / gm-*.json protection applies to GameMaster itself (gm: true) too, without blocking reads or gamemaster/ notes
  {
    const gmWriteHit = builtinHits({ kind: 'write', paths: [path.join(DATA_DIR, 'gm.json')], cwd: workDir }, { gm: true });
    const gmInboxHit = builtinHits({ kind: 'write', paths: [path.join(DATA_DIR, 'gm-inbox.json')], cwd: workDir }, { gm: true });
    const gmCmdHit = builtinHits({ kind: 'command', command: `echo {} > "${path.join(DATA_DIR, 'gm.json')}"`, cwd: workDir }, { gm: true });
    const gmAdsHit = builtinHits({ kind: 'write', paths: [path.join(DATA_DIR, 'gm.json::$DATA')], cwd: workDir }, { gm: true });
    const gmReadHit = builtinHits({ kind: 'read', paths: [path.join(DATA_DIR, 'gm.json')], cwd: workDir }, { gm: true });
    const gmNotesHit = builtinHits({ kind: 'write', paths: [path.join(GM_ROOT, 'notes.md')], cwd: GM_ROOT }, { gm: true });
    check(
      gmWriteHit.some((h) => h.id === 'builtin:gm-state') &&
        gmInboxHit.some((h) => h.id === 'builtin:gm-state') &&
        gmCmdHit.some((h) => h.id === 'builtin:gm-state') &&
        gmAdsHit.some((h) => h.id === 'builtin:gm-state') &&
        isGmStateFile(path.join(DATA_DIR, 'gm.json::$DATA')) &&
        isGmStateFile(path.join(DATA_DIR, 'gm-inbox.json:stream')) &&
        isGmStateFile(path.join(DATA_DIR, 'gm.json. ')) &&
        gmReadHit.length === 0 &&
        gmNotesHit.length === 0,
      'builtin:gm-state blocks gm.json, gm-*.json and Windows ADS (gm.json::$DATA) writes even for GM while allowing reads and gamemaster/ notes',
    );
  }

  // 3e. stopGameMaster: true repo rule -> refused (403)
  {
    const p = openPending(watchedChild, 'w-hard', ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: 'w-hard',
        tool: 'run_command',
        emit,
        signal,
        scope: watchedChild.id,
        mode: 'edit',
        details: { target: 'git reset --hard HEAD', op: { kind: 'command', command: 'git reset --hard HEAD', cwd: workDir } },
        onBlocked,
      }),
    );
    const ref = gmWarningRefusal(p.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    const toolRes = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: p.key, decision: 'allow', note: 'try hard' });
    const detailHardRes = await callGm('boss_detail', { id: `#${watchedChild.seq}`, item: p.key });
    const detailHardJson = JSON.parse(detailHardRes.output.replace(/^<session-output[^>]*>\n|\n<\/session-output>$/g, ''));
    check(
      ref?.status === 403 && !toolRes.ok && detailHardJson.resolvableByGm === false && detailHardJson.hits?.[0]?.stopGameMaster === true,
      'refuses stopGameMaster:true repo rule with 403 and boss_detail marks resolvableByGm:false',
    );
    p.cleanup();
    await p.promise;
  }

  // 3f. Composite hits (soft + hard, soft + builtin) -> refused (403)
  {
    const pMixHard = openPending(watchedChild, 'w-mix-hard', ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: 'w-mix-hard',
        tool: 'run_command',
        emit,
        signal,
        scope: watchedChild.id,
        mode: 'edit',
        details: {
          target: 'git commit -m a && git reset --hard HEAD',
          op: { kind: 'command', command: 'git commit -m a && git reset --hard HEAD', cwd: workDir },
        },
        onBlocked,
      }),
    );
    const refMixHard = gmWarningRefusal(pMixHard.key, 'allow', { watched: (id) => gm.watching(id), gmId: gmSession.id });
    const resMixHard = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pMixHard.key, decision: 'allow', note: 'try mix' });
    check(refMixHard?.status === 403 && !resMixHard.ok, 'refuses composite hit containing stopGameMaster:true (403)');
    pMixHard.cleanup();
    await pMixHard.promise;

    const pMixBi = openPending(watchedChild, 'w-mix-bi', ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: 'w-mix-bi',
        tool: 'run_command',
        emit,
        signal,
        scope: watchedChild.id,
        mode: 'edit',
        details: {
          target: 'git commit -m a && echo hi >> AGENTS.md',
          op: { kind: 'command', command: 'git commit -m a && echo hi >> AGENTS.md', cwd: workDir },
        },
        onBlocked,
      }),
    );
    const refMixBi = gmWarningRefusal(pMixBi.key, 'allow', { watched: (id) => gm.watching(id), gmId: gmSession.id });
    const resMixBi = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pMixBi.key, decision: 'allow', note: 'try mix builtin' });
    check(refMixBi?.status === 403 && !resMixBi.ok, 'refuses composite hit containing builtin:instructions (403)');
    pMixBi.cleanup();
    await pMixBi.promise;
  }

  // 3g. Post-command outcome warning (askChanged) -> refused (403)
  {
    const softPathRule = addItem(workDir, {
      text: 'do not modify notes.txt',
      paths: ['notes.txt'],
      stopGameMaster: false,
    });
    check(!softPathRule.stopGameMaster, 'created non-stopGameMaster path rule for outcome check');
    const pOut = openPending(watchedChild, 'w-outcome', ({ emit, signal }) =>
      askChanged({
        id: 'w-outcome',
        tool: 'run_command',
        emit,
        signal,
        scope: watchedChild.id,
        mode: 'edit',
        paths: [path.join(workDir, 'notes.txt')],
        cwd: workDir,
        command: 'echo x >> notes.txt',
        diff: '+x',
      }),
    );
    const refOut = gmWarningRefusal(pOut.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    const resOut = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pOut.key, decision: 'allow', note: 'try outcome' });
    const detailOutRes = await callGm('boss_detail', { id: `#${watchedChild.seq}`, item: pOut.key });
    const detailOutJson = JSON.parse(detailOutRes.output.replace(/^<session-output[^>]*>\n|\n<\/session-output>$/g, ''));
    check(
      refOut?.status === 403 && !resOut.ok && detailOutJson.outcome === true && detailOutJson.resolvableByGm === false,
      'refuses post-command outcome warning (askChanged) with 403 and boss_detail reports outcome:true, resolvableByGm:false',
    );
    pOut.cleanup();
    await pOut.promise;
  }

  // 3h. Regular BOSS (not a prohibition warning) -> refused (403)
  {
    const pBoss = openPending(watchedChild, 'w-boss', ({ emit, signal }) =>
      requestApproval({
        id: 'w-boss',
        tool: 'run_command',
        emit,
        signal,
        scope: watchedChild.id,
        mode: 'ask',
        details: { target: 'npm test', op: { kind: 'command', command: 'npm test', cwd: workDir } },
      }),
    );
    const refBoss = gmWarningRefusal(pBoss.key, 'allow', { watched: (id) => gm.watching(id), gmId: gmSession.id });
    const resBoss = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: pBoss.key, decision: 'allow', note: 'try boss' });
    check(refBoss?.status === 403 && !resBoss.ok, 'refuses regular BOSS approval with 403');
    pBoss.cleanup();
    await pBoss.promise;
  }

  // 3h2. Choice card, PARTY SELECT gate, and skill review item -> refused by boss_resolve
  {
    const runNonWarn = {
      ac: new AbortController(),
      events: [
        { type: 'question.request', id: `${watchedChild.id}:q-1`, questions: [{ question: 'Pick one', options: [{ label: 'A' }] }] },
        { type: 'rules.review', id: `${watchedChild.id}:rev-1`, items: [] },
      ],
      gate: { kind: 'party', public: { gateId: 'party-gate-1', plan: { tasks: [] } } },
      pending: new Map(),
      turnId: 't-nonwarn',
    };
    store.runs.set(watchedChild.id, runNonWarn);
    const resChoice = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: `${watchedChild.id}:q-1`, decision: 'allow', note: 'try choice' });
    const resParty = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: 'party-gate-1', decision: 'allow', note: 'try party' });
    const resReview = await callGm('boss_resolve', { id: `#${watchedChild.seq}`, item: `${watchedChild.id}:rev-1`, decision: 'allow', note: 'try review' });
    store.runs.delete(watchedChild.id);
    check(
      !resChoice.ok && !resParty.ok && !resReview.ok,
      'boss_resolve refuses choice cards, PARTY SELECT gates, and skill/rules reviews',
    );
  }

  // 3i. Unwatched session & WARN 5: GM session_watch cannot self-elevate to boss_resolve, while user watch allows it
  {
    const pUnw = openPending(unwatched, 'w-unw', ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: 'w-unw',
        tool: 'run_command',
        emit,
        signal,
        scope: unwatched.id,
        mode: 'edit',
        watched: true,
        details: { target: 'git commit -m unwatched', op: { kind: 'command', command: 'git commit -m unwatched', cwd: workDir } },
        onBlocked,
      }),
    );
    const refUnw = gmWarningRefusal(pUnw.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    const resUnw = await callGm('boss_resolve', { id: `#${unwatched.seq}`, item: pUnw.key, decision: 'allow', note: 'try unwatched' });
    check(refUnw?.status === 403 && !resUnw.ok, 'refuses unwatched session warning with 403');

    // GM calls session_watch -> watching() becomes true (notices work), but canResolveWarning() stays false!
    const watchRes = await callGm('session_watch', { id: `#${unwatched.seq}`, on: true });
    const refGmWatched = gmWarningRefusal(pUnw.key, 'allow', { watched: (id) => gm.canResolveWarning(id), gmId: gmSession.id });
    const resGmWatched = await callGm('boss_resolve', { id: `#${unwatched.seq}`, item: pUnw.key, decision: 'allow', note: 'try after session_watch' });
    check(
      watchRes.ok &&
        gm.watching(unwatched.id) === true &&
        gm.canResolveWarning(unwatched.id) === false &&
        refGmWatched?.status === 403 &&
        !resGmWatched.ok,
      'session_watch enables notifications (watching=true) but refuses boss_resolve self-elevation (403)',
    );

    // User explicitly enables watch -> canResolveWarning() becomes true and boss_resolve succeeds
    gm.watch(unwatched.id, true, { by: 'user' });
    const canAfterUser = gm.canResolveWarning(unwatched.id);
    const resUserWatched = await callGm('boss_resolve', { id: `#${unwatched.seq}`, item: pUnw.key, decision: 'allow', note: 'user watched this session' });
    const userWatchedDecision = await pUnw.promise;
    store.runs.delete(unwatched.id);
    check(
      canAfterUser === true && resUserWatched.ok && userWatchedDecision === 'allow',
      'user-enabled watch grants canResolveWarning and allows boss_resolve',
    );

    // WARN 3: host.watch(id, true) without `by` defaults to 'gm', and SkillSmith inherits parent canResolveWarning
    const defWatchChild = store.create({ title: 'default-watch', workspace: workDir, modelRef: 'mock/mock-agent', permission: 'edit', quiet: true });
    gm.watch(defWatchChild.id, true);
    check(
      gm.watching(defWatchChild.id) === true && gm.canResolveWarning(defWatchChild.id) === false,
      'host.watch(id, true) without `by` defaults to by:"gm" (watching=true, canResolveWarning=false)',
    );
    const smith = new SkillSmith({ store, settings });
    const waitTurnDoneEarly = async (sid) => {
      for (let i = 0; i < 200 && store.runs.has(sid); i++) await new Promise((r) => setTimeout(r, 10));
    };
    const skillFromGmWatch = smith.open(defWatchChild, { mode: 'make', name: 'sk-gm', title: 'sk gm', place: 'repo' });
    await waitTurnDoneEarly(skillFromGmWatch.id);
    const skillFromUserWatch = smith.open(unwatched, { mode: 'make', name: 'sk-usr', title: 'sk usr', place: 'repo' });
    await waitTurnDoneEarly(skillFromUserWatch.id);
    check(
      gm.watching(skillFromGmWatch.id) === true &&
        gm.canResolveWarning(skillFromGmWatch.id) === false &&
        gm.watching(skillFromUserWatch.id) === true &&
        gm.canResolveWarning(skillFromUserWatch.id) === true,
      'SkillSmith.open inherits by:"user" only when parent canResolveWarning is true (otherwise by:"gm")',
    );
  }

  // 3j. GM's own session warning (self-approval) -> refused (403 even if watched() returns true)
  {
    const pSelf = openPending(gmSession, 'w-self', ({ emit, signal, onBlocked }) =>
      checkProhibited({
        id: 'w-self',
        tool: 'run_command',
        emit,
        signal,
        scope: gmSession.id,
        mode: 'edit',
        details: { target: 'git reset --hard HEAD', op: { kind: 'command', command: 'git reset --hard HEAD', cwd: workDir } },
        onBlocked,
      }),
    );
    const refSelf = gmWarningRefusal(pSelf.key, 'allow', { watched: () => true, gmId: gmSession.id });
    const resSelf = await callGm('boss_resolve', { id: gmSession.id, item: pSelf.key, decision: 'allow', note: 'try self' });
    check(refSelf?.status === 403 && !resSelf.ok, 'refuses self-approval on GM own session warning with 403');
    pSelf.cleanup();
    await pSelf.promise;
  }

  // 3k. Missing item -> 404
  {
    const refMissing = gmWarningRefusal(`${watchedChild.id}:does-not-exist`, 'allow', { watched: (id) => gm.watching(id), gmId: gmSession.id });
    check(refMissing?.status === 404, 'returns 404 for unknown pending id');
  }

  // ── 4. Prompts reflect autonomy switches while preserving non-override guarantees ─────
  console.log('\n[4] Prompts (gmRules & noticeText)');
  const rulesOff = gmRules({ tools: 'mcp', autonomy: { lab: false, prohibitions: false } });
  const rulesOn = gmRules({ tools: 'mcp', autonomy: { lab: true, prohibitions: true } });
  const nWarnOff = noticeText([{ kind: 'boss', wk: 'warning', id: watchedChild.id, seq: watchedChild.seq, title: 'w', what: 'a prohibition warning', item: 'x:1' }], [], { autonomy: { prohibitions: false } });
  const nWarnOn = noticeText([{ kind: 'boss', wk: 'warning', id: watchedChild.id, seq: watchedChild.seq, title: 'w', what: 'a prohibition warning', item: 'x:1' }], [], { autonomy: { prohibitions: true } });
  const nBossOn = noticeText([{ kind: 'boss', wk: 'approval', id: watchedChild.id, seq: watchedChild.seq, title: 'w', what: 'a BOSS (approval)', item: 'x:2' }], [], { autonomy: { prohibitions: true } });
  check(
    rulesOff.includes('Prohibition warning autonomy is OFF') &&
      rulesOn.includes('Prohibition warning autonomy is ON') &&
      rulesOn.includes('Local LAB autonomy is ON') &&
      rulesOn.includes('boss_resolve') &&
      nWarnOff.includes('Do not answer it.') &&
      nWarnOn.includes('boss_resolve') &&
      nBossOn.includes('Do not answer it.'),
    'gmRules and noticeText adapt cleanly to autonomy switches without permitting regular BOSS resolution',
  );

  // NIT 3: own-loop gmRules reminder refreshes when autonomy flags change
  const waitTurnDone = async (sid) => {
    for (let i = 0; i < 200 && store.runs.has(sid); i++) await new Promise((r) => setTimeout(r, 10));
  };
  store.runs.delete(gmSession.id);
  gmSession.messages = [];
  gm.setState({ autonomy: { lab: false, prohibitions: false } });
  const t1 = store.startTurn(gmSession.id, { content: 'hi 1' });
  await waitTurnDone(gmSession.id);
  const rulesCount1 = gmSession.messages.filter((m) => m._kind === 'gm-rules').length;
  const t2 = store.startTurn(gmSession.id, { content: 'hi 2' });
  await waitTurnDone(gmSession.id);
  const rulesCount2 = gmSession.messages.filter((m) => m._kind === 'gm-rules').length;
  gm.setState({ autonomy: { lab: false, prohibitions: true } });
  const t3 = store.startTurn(gmSession.id, { content: 'hi 3' });
  await waitTurnDone(gmSession.id);
  const rulesMsgs = gmSession.messages.filter((m) => m._kind === 'gm-rules');
  check(
    !!t1.turnId &&
      !!t2.turnId &&
      !!t3.turnId &&
      rulesCount1 === 1 &&
      rulesCount2 === 1 &&
      rulesMsgs.length === 2 &&
      rulesMsgs[0].content.includes('Prohibition warning autonomy is OFF') &&
      rulesMsgs[1].content.includes('Prohibition warning autonomy is ON'),
    'own-loop gmRules reminder refreshes once when autonomy flags change',
  );
} finally {
  setWorkspaceOf(null);
  setGameMasterOf(null);
  for (const h of [gm, ...extraHosts]) {
    clearInterval(h.timerTick);
    clearTimeout(h.timer);
    for (const w of h.deferWait.values()) {
      clearTimeout(w.timer);
      w.ac.abort();
    }
  }
  for (const t of store.timers.values()) clearTimeout(t);
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.rmSync(testPath(TEST_DATA_DIR), { recursive: true, force: true });
}

console.log(`\ngm-autonomy-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
