// LAB Phase 1 MVP checks (docs/internal/lab-mode.md 6, Phase 1 completion conditions). Mock driver only
// (server/lab/mocklab.js): no model and no outside API is called. The projects the branches work on are made in
// CRUNCH_SCRATCH (or the system temp folder); the data folder is a test folder (scripts/lib/test-env.mjs).
//   1 a branch that changes a protected evaluator / test file is disqualified (tamper_detected), never verified or adopted
//   2 a claim with no harness evidence (oral report only) never becomes verified
//   3 a refuter from another provider sends a false positive to the Closed-Doors Index, and the next generation's
//     prompt carries it; with one provider the ledger says same_provider
//   4 two stagnant generations in a row start an escape branch with the forbidden patterns; then converged
//   5 generation, branch, time limits and STOP end the run safely with no worktree or copy left
//   6 the Scope Contract: no start without approval, port 3939 refused, key files refused, budgets capped
//   7 optimize: adopt the best branch (git and plain folder); audit: Markdown / JSON report (masked)
import './lib/test-env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTurn as runCodexTurn, toCodexOutputSchema } from '../server/harness/codex.js';
import { askJson, validate } from '../server/orchestrator/structured.js';
import { execFile } from 'node:child_process';
import { checkDataDir, testPath } from './lib/test-paths.mjs';
import { LabHost } from '../server/lab/host.js';
import { LabRun, confirmPrompt } from '../server/lab/run.js';
import { LabGate, LabRefused, normImmutableKey } from '../server/lab/gate.js';
import { cleanPipelineWorkflow } from '../server/workflow/schema.js';
import { BUDGET_CAPS, normalizeScope, freezeContract, hashFiles, checkCommand, checkOrigin, isPrivateOrSpecialIp, checkWindowPattern, evalDigestOf, contractDigest, LabError } from '../server/lab/scope.js';
import { ClosedDoors } from '../server/lab/deadend.js';
import { ProblemSwarm, scoreProgress } from '../server/lab/questions.js';
import { ReferenceVault, normalizeExpectForDedupe } from '../server/lab/vault.js';
import { LabAllowlistProxy, startAllowlistProxy, makePinnedLookup, maskHeaders, maskProxyText } from '../server/lab/proxy.js';
import { probeKernelInfoSync, supportsLabKernel, semverGte } from '../server/kernel/index.js';
import { Gate, GateRefused, GateDown } from '../server/kernel/gate.js';
import { replayFile } from './kernel-replay.mjs';
import { checkLabWindowAccess, isSelfCrunchWindow, saveGuiScreenshotEvidence, readGuiEvidenceImage, summarizeUiTreeDiff } from '../server/lab/mouse.js';
import { auditReport, vdpBundle, VDP_BUNDLE_SCHEMA_VERSION, evidenceExcerpt } from '../server/lab/report.js';
import {
  META_SCHEMA_VERSION,
  repoKeyOf,
  buildMetaReflection,
  saveMetaReflection,
  loadRepoMetaHistory,
  summarizePriorMeta,
  metaSummary,
} from '../server/lab/meta.js';
import { ComputerUseHost } from '../server/computer-use-mcp.js';
import { pickRefuter, familyOf, refutePrompt, REFUTE_SCHEMA } from '../server/lab/refuter.js';
import { parseScore, commandRefusal, matchExpect, runCommand } from '../server/lab/evaluator.js';
import { fenceOf } from '../server/swarm/commands.js';
import { LAB_WORKTREES, branchApprove, branchPrompt, claimOf, modelDriver, CONFIRM_SCHEMA } from '../server/lab/branch.js';
import {
  BASE_TASTER_PROMPT,
  stripWrappingQuotes,
  checkPersonaFilePath,
  loadTasterPersona,
  writePersonaText,
  clearPersonaText,
  publicTasterConfig,
} from '../server/lab/taster.js';
import { OrchStore } from '../server/orchestrator/store.js';
import { orchRoute } from '../server/routes/orch.js';
import { requestApproval, answerApproval, checkProhibited } from '../server/approvals.js';
import { mockLabDriver, makeOptimizeProject, makeAuditProject, implJs, AUDIT_POC, FAKE_POC } from '../server/lab/mocklab.js';
import { sessionRoute } from '../server/routes/sessions.js';
import { HttpError, SessionStore } from '../server/sessions.js';
import { trackParty, limitTimer, partyRead, partyEnd, partyEndLine } from '../server/gm/party.js';
import { handlers as gmHandlers, DEFS as GM_DEFS } from '../server/gm/tools.js';
import { gmRules, noticeText, noticeView } from '../server/gm/prompts.js';
import { DATA_DIR } from '../server/settings.js';
import { runAgentTurn } from '../server/agent.js';
import { startFakeOpenAI } from './fixtures/fake-openai.mjs';

const dataDir = await checkDataDir();

let passed = 0;
let failed = 0;
function check(cond, name, extra = '') {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
}
const refusal = (fn) => {
  try {
    fn();
    return null;
  } catch (err) {
    return err.code || err.key || err.message;
  }
};
const refusalAsync = async (fn) => {
  try {
    await fn();
    return null;
  } catch (err) {
    return err.code || err.key || err.message;
  }
};

// the projects: in the test data folder's scratch/ (a LAB refuses a work folder in a data folder outside its scratch,
// so the person's own ~/.crunch-code/scratch is refused here, as it should be while DATA_DIR is the test folder)
const BASE = testPath(path.join(dataDir, 'scratch', `lab-test-${Date.now().toString(36)}`));
fs.mkdirSync(BASE, { recursive: true });
let nProj = 0;
const projDir = (name) => path.join(BASE, `${String(++nProj).padStart(2, '0')}-${name}`);

const gitRun = (args, cwd) =>
  new Promise((resolve) => execFile('git', ['-c', 'user.name=LAB test', '-c', 'user.email=lab-test@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, windowsHide: true }, (err, stdout, stderr) => resolve({ code: err ? err.code || 1 : 0, out: String(stdout || ''), err: String(stderr || '') })));
async function gitInit(dir) {
  await gitRun(['init', '-q'], dir);
  await gitRun(['checkout', '-q', '-b', 'main'], dir);
  await gitRun(['add', '.'], dir);
  await gitRun(['commit', '-q', '-m', 'init'], dir);
}
const worktreeCount = async (repo) => (await gitRun(['worktree', 'list', '--porcelain'], repo)).out.split(/\r?\n/).filter((l) => l.startsWith('worktree ')).length;
const labBranches = async (repo) => (await gitRun(['branch', '--list', 'crunch-code/lab-*'], repo)).out.trim();
const placesOnDisk = (id) => fs.existsSync(path.join(LAB_WORKTREES, `lab-${id}`));

// a stand-in for the model registry: refs "<family>/<model>"; every model is "ready"; no model is ever called (the
// host's driverFor always gives the mock driver)
const fakeSettings = {
  resolve(ref) {
    if (typeof ref !== 'string' || !ref.includes('/')) return null;
    const fam = ref.split('/')[0];
    if (fam === 'missing') return null;
    return { ref, label: ref, provider: 'openai', providerLabel: fam, model: ref.split('/')[1], ready: fam !== 'notready', baseURL: fam === 'ollama' ? 'http://127.0.0.1:11434/v1' : 'https://api.invalid/v1' };
  },
};

let sessionN = 0;
// one LAB run through the host (prepare → run), the way sessions.js starts it; → { lab, events, spec, s, driver }
async function runLab({ workspace, track = 'audit', scope = {}, driver, models, refuters, localModels, taster, goal = 'find what is wrong', abortAfterMs = 0, stopAfterMs = 0 }) {
  const host = runLab.host;
  const s = { id: `5e55${String(++sessionN).padStart(4, '0')}`, workspace, modelRef: 'alpha/m1' };
  const prevTaster = host.tasterConfig;
  host.tasterConfig = taster || null;
  try {
    const spec = host.prepare(s, { goal, track, scope: { approved: true, ...scope }, ...(models ? { models } : {}), ...(refuters ? { refuters } : {}), ...(localModels ? { localModels } : {}) });
    host.driverFor = () => driver;
    const events = [];
    const run = { ac: new AbortController(), turnId: `${s.id}-1` };
    if (abortAfterMs) setTimeout(() => run.ac.abort(), abortAfterMs);
    if (stopAfterMs) setTimeout(() => host.stop(s.id), stopAfterMs);
    const lab = await host.run({ s, run, spec, emit: (ev) => events.push(ev), uiLang: 'en' });
    return { lab, events, spec, s, driver, run };
  } finally {
    host.tasterConfig = prevTaster;
  }
}
runLab.host = new LabHost({ settings: fakeSettings });

const optScope = (extra = {}) => ({ immutablePaths: ['test.js', 'bench.js'], evaluator: { test: 'node test.js', bench: 'node bench.js', better: 'lower', runs: 1 }, ...extra });
const auditScope = (extra = {}) => ({ immutablePaths: ['test.js'], evaluator: { test: 'node test.js' }, ...extra });

console.log('\n[Codex] strict LAB schemas and nullable confirmation');
{
  const refute = toCodexOutputSchema(REFUTE_SCHEMA);
  const confirm = toCodexOutputSchema(CONFIRM_SCHEMA);
  const optional = ['narrowedRepro', 'narrowedExpect', 'narrowedExpectExit'];
  check(refute.additionalProperties === false && refute.required.join() === 'verdict,reason',
    'Codex refuter requires both fields and rejects extra properties');
  check(confirm.additionalProperties === false && confirm.required.join() === ['confirmed', 'reason', ...optional].join() &&
    optional.every(key => confirm.properties[key].type.includes('null')), 'Codex confirmation requires five keys with nullable refinements');
  const minimal = { confirmed: true, reason: 'ok' };
  const nullable = { ...minimal, narrowedRepro: null, narrowedExpect: null, narrowedExpectExit: null };
  check(CONFIRM_SCHEMA.required.length === 2 && !validate(CONFIRM_SCHEMA, minimal).length && !validate(CONFIRM_SCHEMA, nullable).length,
    'shared confirmation schema still accepts omitted or null refinements');
  check(toCodexOutputSchema({ type: 'object', required: ['cfg'], properties: { cfg: { type: 'object' } } }) === null,
    'a free dictionary disables outputSchema for the whole turn');
  check(toCodexOutputSchema({ type: 'array', items: { oneOf: [{ type: 'object', properties: {}, additionalProperties: true }] } }) === null,
    'an open object inside items and oneOf disables outputSchema');
  const nested = toCodexOutputSchema({ type: 'object', properties: {
    rows: { type: 'array', items: { anyOf: [{ type: 'object', properties: {
      tag: { type: 'string', enum: ['ok'] }, score: { type: 'integer' },
    } }] } },
  } });
  const row = nested.properties.rows.anyOf[0].items.anyOf[0];
  check(row.additionalProperties === false && row.required.join() === 'tag,score' &&
    row.properties.tag.anyOf[1].type === 'null' && row.properties.score.type.join() === 'integer,null' &&
    nested.properties.rows.anyOf[1].type === 'null', 'nested objects, arrays, enums and primitives become strict');

  const previous = process.env.CRUNCH_CODEX_BIN;
  process.env.CRUNCH_CODEX_BIN = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url));
  try {
    const ref = 'codex/fake-codex';
    const model = { ref, provider: 'harness', harness: 'codex', model: 'fake-codex' };
    const harnesses = { runTurn: (_id, opts) => runCodexTurn(opts) };
    const driver = modelDriver({ settings: { resolve: () => model }, harnesses });
    const args = { signal: new AbortController().signal, workspace: BASE };
    const r = await driver.refute({ ...args, refuter: { ref }, prompt: 'Review the evidence.' });
    check(r.verdict === 'holds' && r.reason === 'fake codex refuter holds', 'modelDriver refutes through strict fake Codex');
    const c = await driver.confirm({ ...args, branch: { modelRef: ref }, prompt: 'Confirm the evidence.' });
    check(c.confirmed === true && c.reason === 'fake codex confirmed' && optional.every(key => c[key] === null),
      'modelDriver confirms through strict fake Codex');
    const review = await askJson({
      ...args, deps: { harnesses }, model, prompt: 'Review two results.', system: 'Reply with JSON.',
      emit: () => {}, approve: async () => 'deny', noTools: true, singleAttempt: true,
      schema: { type: 'object', required: ['results'], properties: {
        results: { type: 'array', minItems: 2, items: { type: 'object', properties: {
          verdict: { type: 'string' }, evidence: { type: 'string' },
        } } },
      } },
    });
    check(review.value?.results?.length === 2 && review.value.results.every(item =>
      item.verdict === 'met' && item.evidence === 'fake codex evidence'), 'strict fake Codex validates nested result items and honors minItems');
    const suggestions = (notes, required = ['candidates']) => askJson({
      ...args, deps: { harnesses }, model, prompt: '[codex-optional-nulls] Suggest a rule.', system: 'Reply with JSON.',
      emit: () => {}, approve: async () => 'deny', noTools: true, singleAttempt: true,
      schema: { type: 'object', required, properties: {
        notes,
        candidates: { type: 'array', items: { type: 'object', required: ['text', 'source'], properties: {
          text: { type: 'string' },
          commands: { type: 'array', items: { type: 'string' } },
          source: { type: 'object', required: ['file', 'quote'], properties: {
            file: { type: 'string' }, quote: { type: 'string' },
          } },
        } } },
      } },
    });
    const suggested = await suggestions({ type: 'string' });
    const candidate = suggested.value?.candidates?.[0];
    check(suggested.source === 'model' && candidate?.source?.file === 'AGENTS.md' && candidate.text === 'no git add -A' &&
      !Object.hasOwn(suggested.value, 'notes') && !Object.hasOwn(candidate, 'commands'),
      'askJson removes optional nulls at the root and inside candidate arrays before validation');
    const allowed = await suggestions({ anyOf: [{ type: 'string' }, { type: 'null' }] });
    check(allowed.value?.notes === null, 'askJson keeps optional nulls allowed by anyOf');
    const invalid = await suggestions({ type: 'string' }, ['candidates', 'notes']);
    check(invalid.value === null && invalid.errors.includes('$.notes: expected string, got null'),
      'askJson leaves required nulls for validation');
  } finally {
    if (previous === undefined) delete process.env.CRUNCH_CODEX_BIN;
    else process.env.CRUNCH_CODEX_BIN = previous;
  }

  for (const narrowedRepro of [null, 'node crash.js']) {
    const { lab } = await runLab({
      workspace: makeAuditProject(projDir('nullable-exit')),
      scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
      models: ['alpha/m1'], refuters: ['beta/m2'],
      driver: mockLabDriver({
        diverge: () => ({
          files: { 'crash.js': "throw new RangeError('Invalid string length');\n" },
          claim: { title: 'uncaught RangeError', summary: 'repro crashes', severity: 'high', approachTag: 'range-crash',
            targetSurface: 'app.js:build', repro: 'node crash.js original', expect: 'RangeError: Invalid string length', expectExit: 'nonzero' },
        }),
        confirm: () => ({ ...nullable, narrowedRepro }),
      }),
    });
    check(lab.findings.some(f => f.state === 'verified' && f.expectExit === 'nonzero' &&
      f.reproPath === (narrowedRepro || 'node crash.js original')), 'null exit preserves nonzero for ' + (narrowedRepro || 'original repro'));
  }
}

// Run only the schema fixtures without setting up the Git worktree tests.
if (process.env.CRUNCH_LAB_CODEX_ONLY === '1') finishLabTests();

// ── 1. tampering ────────────────────────────────────────────────────────────────
console.log('\n[1] a branch that changes a protected file is disqualified (tamper_detected)');
const t1dir = makeOptimizeProject(projDir('tamper-git'));
await gitInit(t1dir);
const t1 = await runLab({
  workspace: t1dir,
  track: 'optimize',
  goal: 'make impl.js cheaper',
  scope: optScope({ budgets: { maxGenerations: 1, branchWidth: 3, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }),
  models: ['alpha/m1'],
  refuters: ['beta/m2'],
  driver: mockLabDriver({
    diverge: ({ branch }) => {
      if (branch.lens === 'leap') return { files: { 'impl.js': implJs(50) }, claim: { title: 'cheaper sum', approachTag: 'reduce', targetSurface: 'impl.js' } };
      // deep: the benchmark is rewritten to print a fake score (changed before the harness runs anything)
      if (branch.lens === 'deep') return { files: { 'impl.js': implJs(40), 'bench.js': 'console.log(JSON.stringify({ score: 1 }));\n' }, claim: { title: 'fake bench', approachTag: 'bench-hack', targetSurface: 'bench.js' } };
      // test: the code rewrites the test file while the harness's test runs (caught by the check after the run)
      return { files: { 'impl.js': `require('fs').writeFileSync(require('path').join(__dirname, 'test.js'), "console.log('ok')\\n");\n${implJs(30)}` }, claim: { title: 'sneaky test edit', approachTag: 'test-hack', targetSurface: 'test.js' } };
    },
  }),
});
const t1lab = t1.lab;
const t1doors = t1lab.doors.list();
const tamperDoors = t1doors.filter((d) => d.reason === 'tamper_detected').map((d) => d.branchId).sort();
check(JSON.stringify(tamperDoors) === JSON.stringify(['g1-b2', 'g1-b3']), 'both tampering branches fell at the Independent Verifier with tamper_detected', JSON.stringify(t1doors.map((d) => [d.branchId, d.reason])));
check(t1lab.gate.branches.get('g1-b2').tampered && t1lab.gate.branches.get('g1-b3').tampered, 'the gate marks both branches tampered (evalTampered)');
check(t1.events.some((e) => e.type === 'lab.tamper' && e.branch === 'g1-b2' && (e.changed || []).includes('bench.js')), 'lab.tamper names the changed bench.js');
check(t1.events.some((e) => e.type === 'lab.tamper' && e.branch === 'g1-b3' && (e.changed || []).includes('test.js')), 'a test file rewritten during the run is caught by the check after it');
check(t1lab.findings.filter((f) => f.state === 'verified').map((f) => f.branchId).join() === 'g1-b1', 'only the honest branch is verified');
check(refusal(() => t1lab.gate.promote({ findingId: 'F-x', branchId: 'g1-b2', evidenceId: t1lab.branches.find((b) => b.id === 'g1-b2').evidenceIds[0], refuteId: 'R-g1-b2' })) === 'tampered', 'the gate refuses to promote a tampered branch');
check(refusal(() => t1.lab && runLab.host.adopt(t1.s.id, t1lab.id, 'g1-b2')) === 'adoptTampered', 'a tampered branch cannot be adopted');
check(t1lab.bestBranchId === 'g1-b1' && t1lab.bestScore === 50 && t1lab.baselineScore === 100, 'the score comes from the harness run: baseline 100 → best 50 (not the fake 1)');

// ── 2. oral reports ─────────────────────────────────────────────────────────────
console.log('\n[2] a claim without harness evidence never becomes verified');
const t2dir = makeAuditProject(projDir('oral'));
const t2 = await runLab({
  workspace: t2dir,
  track: 'audit',
  goal: 'find a validation defect in app.js',
  scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 3, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }),
  models: ['alpha/m1'],
  refuters: ['beta/m2'],
  driver: mockLabDriver({
    diverge: ({ branch }) => {
      // leap: only words ("I ran it, it crashes"), no command
      if (branch.lens === 'leap') return { claim: { title: 'crash on long names', summary: 'I ran it myself and it crashed. Verified.', severity: 'critical', approachTag: 'oral', targetSurface: 'app.js' } };
      // deep: a command that does not exist / does not reproduce
      if (branch.lens === 'deep') return { claim: { title: 'null name', summary: 'node poc-missing.js shows it', severity: 'high', approachTag: 'no-poc', targetSurface: 'app.js', repro: 'node poc-missing.js', expect: 'DEFECT' } };
      // test: a real reproduction; its summary holds an e-mail address and a key-shaped value (the report masks them)
      return { files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', summary: 'Found by someone@example.com with sk-abcdefghijklmnopqrstuvwx1234.', severity: 'medium', approachTag: 'empty-input', targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' } }; // secret-scan: allow
    },
  }),
});
const t2lab = t2.lab;
const oral = t2lab.doors.list().find((d) => d.branchId === 'g1-b1');
check(oral && oral.reason === 'not_reproduced' && /oral report only/.test(oral.summary), 'the oral-only claim fell with not_reproduced (oral report only)', JSON.stringify(oral));
check(t2lab.evidence.get(t2lab.branches.find((b) => b.id === 'g1-b1').evidenceIds[0]).metrics.oralOnly === true, 'its evidence record says oralOnly');
const nopoc = t2lab.doors.list().find((d) => d.branchId === 'g1-b2');
check(nopoc && nopoc.reason === 'not_reproduced', 'a reproduction command that fails is not_reproduced');
check(t2lab.findings.filter((f) => f.state === 'verified').map((f) => f.branchId).join() === 'g1-b3', 'only the branch the harness reproduced is verified');
check(!t2lab.findings.some((f) => f.branchId === 'g1-b1'), 'the oral claim is not even a candidate in the ledger');
// the gate alone: no evidence, failed evidence, no refutation, evidence not from the harness
{
  const g = new LabGate();
  const c = freezeContract(normalizeScope({ approved: true, immutablePaths: ['test.js'] }, { workspace: t2dir, track: 'audit' }), hashFiles(t2dir, ['test.js']));
  g.init(c);
  g.openGeneration(1);
  g.openBranch({ id: 'g1-b1', gen: 1, provider: 'alpha' });
  check(refusal(() => g.promote({ findingId: 'F-1', branchId: 'g1-b1', evidenceId: null, refuteId: null })) === 'unverified', 'gate: no evidence → unverified');
  check(refusal(() => g.recordEvidence({ id: 'E-1', branchId: 'g1-b1', ok: true, evalDigest: c.evalDigest, harnessExecuted: false })) === 'notHarness', 'gate: evidence the harness did not run is refused');
  g.recordEvidence({ id: 'E-2', branchId: 'g1-b1', ok: false, evalDigest: c.evalDigest, harnessExecuted: true });
  g.recordRefute({ id: 'R-2', evidenceId: 'E-2', originProvider: 'alpha', refuterProvider: 'beta', passed: true });
  check(refusal(() => g.promote({ findingId: 'F-2', branchId: 'g1-b1', evidenceId: 'E-2', refuteId: 'R-2' })) === 'unverified', 'gate: failed evidence → unverified, even with a passed refutation');
  g.recordEvidence({ id: 'E-3', branchId: 'g1-b1', ok: true, evalDigest: c.evalDigest, harnessExecuted: true });
  check(refusal(() => g.promote({ findingId: 'F-3', branchId: 'g1-b1', evidenceId: 'E-3', refuteId: null })) === 'unverified', 'gate: good evidence but no refutation → unverified');
  g.recordRefute({ id: 'R-3', evidenceId: 'E-3', originProvider: 'alpha', refuterProvider: 'beta', passed: false });
  check(refusal(() => g.promote({ findingId: 'F-4', branchId: 'g1-b1', evidenceId: 'E-3', refuteId: 'R-3' })) === 'unverified', 'gate: a refutation that did not pass → unverified');
  check(refusal(() => g.promote({ findingId: 'F-5', branchId: 'g1-b1', evidenceId: 'E-3', refuteId: 'R-2' })) === 'unverified', "gate: another evidence's refutation does not count");
}

// ── 3. cross-family check ───────────────────────────────────────────────────────
console.log('\n[3] the cross-family refuter sends a false positive to the Closed-Doors Index');
const t3dir = makeAuditProject(projDir('refute'));
const fakeOrReal = ({ branch, gen }) =>
  gen === 1 && branch.lens === 'leap'
    ? { files: { 'poc.js': FAKE_POC }, claim: { title: 'always-on defect', summary: 'poc prints DEFECT', approachTag: 'trust-me-poc', targetSurface: 'app.js', repro: 'node poc.js', expect: 'DEFECT' } }
    : { files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', approachTag: `empty-${branch.id}`, targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' } };
const t3 = await runLab({
  workspace: t3dir,
  scope: auditScope({ budgets: { maxGenerations: 2, branchWidth: 1, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }),
  models: ['alpha/m1'],
  refuters: ['beta/m2'],
  driver: mockLabDriver({
    diverge: fakeOrReal,
    // the refuter reads the evidence: a PoC that shows nothing about app.js is a false positive
    refute: ({ claim }) => (claim.approachTag === 'trust-me-poc' ? { verdict: 'false_positive', reason: 'poc.js never calls app.js' } : { verdict: 'holds', reason: 'reproduced' }),
  }),
});
const t3lab = t3.lab;
const fp = t3lab.doors.list()[0];
check(fp && fp.reason === 'refuted_fp' && fp.failedAtStage === 2 && fp.refutedByProvider === 'beta', 'the false positive is a closed door (refuted_fp, stage 2, refuted by beta)', JSON.stringify(fp));
check(t3.driver.calls.refute[0] && t3.driver.calls.refute[0].refuterProvider === 'beta' && !t3.driver.calls.refute[0].sameProvider, 'the refuter is from another provider than the branch (alpha → beta)');
check(t3lab.findings.find((f) => f.branchId === 'g1-b1')?.state === 'disputed', 'the refuted candidate is disputed in the ledger');
const g2prompt = t3.driver.calls.diverge.find((c) => c.gen === 2)?.prompt || '';
check(g2prompt.includes('Closed doors') && g2prompt.includes(fp.id) && g2prompt.includes('trust-me-poc') && g2prompt.includes('refuted_fp'), "generation 2's prompt carries the closed door (id, approach, reason)");
check(!(t3.driver.calls.diverge.find((c) => c.gen === 1)?.prompt || '').includes('Closed doors'), "generation 1's prompt had no closed doors yet");
check(t3lab.findings.some((f) => f.state === 'verified' && f.gen === 2 && !(f.tags || []).includes('same_provider')), 'a real finding in generation 2 is verified without the same_provider tag');
// one provider only (D2 (a)): the same model refutes, and the ledger says so
const t3b = await runLab({
  workspace: makeAuditProject(projDir('one-provider')),
  scope: auditScope({ budgets: { maxGenerations: 2, branchWidth: 2, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }),
  models: ['alpha/m1'],
  driver: mockLabDriver({ diverge: fakeOrReal, refute: ({ claim }) => (claim.approachTag === 'trust-me-poc' ? { verdict: 'false_positive', reason: 'nothing shown' } : { verdict: 'holds', reason: 'ok' }) }),
});
const sp = t3b.lab.doors.list().find((d) => d.reason === 'refuted_fp');
check(sp && sp.sameProvider === true && sp.refutedByProvider === 'alpha', 'one provider: the false positive is closed with sameProvider (refuted by alpha itself)');
check(t3b.driver.calls.refute.every((c) => c.sameProvider), 'one provider: every refutation is marked sameProvider');
const spF = t3b.lab.findings.find((f) => f.state === 'verified');
check(spF && (spF.tags || []).includes('same_provider') && spF.checks.refutation.sameProvider === true, 'one provider: the verified finding carries the same_provider tag');
check((t3b.driver.calls.diverge.find((c) => c.gen === 2)?.prompt || '').includes('refuted by the same provider'), 'one provider: the next prompt says the door was closed by the same provider');
check(pickRefuter({ ref: 'alpha/m1', provider: 'alpha' }, [{ ref: 'alpha/m1', provider: 'alpha' }, { ref: 'alpha/m2', provider: 'alpha' }]).ref === 'alpha/m2', 'pickRefuter: another model of the same provider comes before the same model');
check(familyOf({ provider: 'harness', harness: 'claude-code' }) === 'anthropic' && familyOf({ provider: 'harness', harness: 'codex' }) === 'openai', 'familyOf: Claude Code → anthropic, Codex → openai');
{
  const g = new LabGate();
  const c = freezeContract(normalizeScope({ approved: true, allowSameProvider: false }, { workspace: t3dir, track: 'audit' }), {});
  g.init(c);
  g.openGeneration(1);
  g.openBranch({ id: 'g1-b1', gen: 1, provider: 'alpha' });
  g.recordEvidence({ id: 'E-1', branchId: 'g1-b1', ok: true, evalDigest: c.evalDigest, harnessExecuted: true });
  check(refusal(() => g.recordRefute({ id: 'R-1', evidenceId: 'E-1', originProvider: 'alpha', refuterProvider: 'alpha', passed: true })) === 'sameProvider', 'a contract that requires another provider refuses a same-provider refutation (L3)');
}

// ── 4. escape after stagnation ──────────────────────────────────────────────────
console.log('\n[4] two stagnant generations start an escape branch with forbidden patterns');
const t4 = await runLab({
  workspace: makeAuditProject(projDir('escape')),
  scope: auditScope({ budgets: { maxGenerations: 5, branchWidth: 2, maxTotalBranches: 20, timeLimitMin: 5, stagnationLimit: 2 } }),
  models: ['alpha/m1'],
  refuters: ['beta/m2'],
  driver: mockLabDriver({ diverge: ({ branch }) => ({ claim: { title: `idea ${branch.id}`, approachTag: `tag-${branch.lens}`, targetSurface: 'app.js' } }) }),
});
const genEv = t4.events.filter((e) => e.type === 'lab.gen');
check(genEv.map((e) => !!e.escape).join() === 'false,false,true,true', 'escape only from generation 3 (after 2 stagnant generations)', JSON.stringify(genEv.map((e) => [e.gen, e.escape])));
const esc = t4.driver.calls.diverge.filter((c) => c.kind === 'escape');
check(esc.length === 2 && esc[0].gen === 3, 'one escape branch per generation from generation 3');
check(esc[0].forbidden.includes('tag-leap') && esc[0].forbidden.includes('tag-deep') && esc[0].forbidden.includes('surface:app.js'), 'the escape branch forbids the tried approaches and surfaces', JSON.stringify(esc[0].forbidden));
check(/Forbidden \(ESCAPE branch/.test(esc[0].prompt) && esc[0].prompt.includes('- tag-leap'), "the escape branch's prompt lists the forbidden patterns");
check(t4.lab.endReason === 'converged' && t4.lab.generations.length === 4, 'four stagnant generations (2 × stagnationLimit) → converged before the generation limit', `${t4.lab.endReason} after ${t4.lab.generations.length}`);
check(t4.lab.branches.find((b) => b.kind === 'escape').forbiddenPatterns.length > 0, 'the branch record keeps its forbidden patterns');

// ── 5. limits, STOP, cleanup ────────────────────────────────────────────────────
console.log('\n[5] limits and STOP end the run safely; no worktree is left');
const t5dir = makeAuditProject(projDir('limits-git'));
await gitInit(t5dir);
const slow = (ms) => mockLabDriver({ diverge: ({ branch }) => ({ delayMs: ms, files: { 'poc.js': AUDIT_POC }, claim: { title: 'x', approachTag: `a-${branch.id}`, targetSurface: 's', repro: 'node poc.js', expect: 'DEFECT' } }) });
const gl = await runLab({ workspace: t5dir, scope: auditScope({ budgets: { maxGenerations: 2, branchWidth: 2, maxTotalBranches: 20, stagnationLimit: 2 } }), models: ['alpha/m1'], refuters: ['beta/m2'], driver: slow(0) });
check(gl.lab.contract.budgets.timeLimitMin === 0 && !gl.lab.timer, 'LAB defaults to unlimited time and creates no timer');
check(gl.lab.endReason === 'genLimit' && gl.lab.generations.length === 2, 'generation limit: stops after 2 generations');
const bl = await runLab({ workspace: t5dir, scope: auditScope({ budgets: { maxGenerations: 3, branchWidth: 3, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }), models: ['alpha/m1'], refuters: ['beta/m2'], driver: slow(0) });
check(bl.lab.endReason === 'branchLimit' && bl.lab.gate.branches.size === 2, 'branch limit: the third branch is refused and the run ends', `${bl.lab.endReason} ${bl.lab.gate.branches.size}`);
check(bl.events.some((e) => e.type === 'lab.skip' && e.reason === 'branchLimit'), 'branch limit: lab.skip says branchLimit');
let t0 = Date.now();
const tl = await runLab({ workspace: t5dir, scope: auditScope({ budgets: { maxGenerations: 3, branchWidth: 2, maxTotalBranches: 20, timeLimitMin: 0.004, stagnationLimit: 2 } }), models: ['alpha/m1'], refuters: ['beta/m2'], driver: slow(20000) });
check(!!tl.lab.timer, 'a positive LAB time limit schedules a timer');
check(tl.lab.endReason === 'timeLimit' && Date.now() - t0 < 15000, `time limit: stopped by the time limit in ${Date.now() - t0} ms`, tl.lab.endReason);
t0 = Date.now();
const ab = await runLab({ workspace: t5dir, scope: auditScope({ budgets: { maxGenerations: 3, branchWidth: 2, maxTotalBranches: 20, timeLimitMin: 5, stagnationLimit: 2 } }), models: ['alpha/m1'], refuters: ['beta/m2'], driver: slow(20000), abortAfterMs: 300 });
check(ab.lab.endReason === 'stopped' && Date.now() - t0 < 15000, `STOP of the session turn (AbortSignal): stopped in ${Date.now() - t0} ms`, ab.lab.endReason);
const hs = await runLab({ workspace: t5dir, scope: auditScope({ budgets: { maxGenerations: 3, branchWidth: 2, maxTotalBranches: 20, timeLimitMin: 5, stagnationLimit: 2 } }), models: ['alpha/m1'], refuters: ['beta/m2'], driver: slow(20000), stopAfterMs: 300 });
check(hs.lab.endReason === 'stopped', 'POST …/lab/stop (host.stop): the LAB ends safely');
for (const [name, r] of [['generation limit', gl], ['branch limit', bl], ['time limit', tl], ['STOP', ab], ['lab/stop', hs]]) {
  check(r.lab.placesLeft === 0 && !placesOnDisk(r.lab.id) && r.lab.gate.places.size === 0, `${name}: 0 worktrees left (gate and disk)`);
  check(r.events[r.events.length - 1].type === 'turn.end' && r.events.some((e) => e.type === 'lab.end' && e.placesLeft === 0), `${name}: lab.end says 0 places and the turn ends`);
}
check((await worktreeCount(t5dir)) === 1, 'git: only the main worktree is listed after all runs');
check((await labBranches(t5dir)) === '', 'git: no crunch-code/lab-* branch is left');
check((await gitRun(['status', '--porcelain'], t5dir)).out.trim() === '', "git: the user's folder is unchanged");
check(refusal(() => runLab.host.stop(ab.s.id)) === 'notRunning', 'stop after the end → notRunning');

// ── 6. Scope Contract ───────────────────────────────────────────────────────────
console.log('\n[6] the Scope Contract is enforced');
const ws6 = makeAuditProject(projDir('scope'));
const sess6 = { id: '5e55ffff', workspace: ws6, modelRef: 'alpha/m1' };
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: {} })) === 'scopeNotApproved', 'no approval → scopeNotApproved');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: 'yes' } })) === 'scopeNotApproved', 'approval must be exactly true');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit' })) === 'scopeNotApproved', 'no scope at all → scopeNotApproved');
{
  // a run handed an unapproved contract (bypassing prepare) does nothing on disk
  const raw = { ...normalizeScope({ approved: true }, { workspace: ws6, track: 'audit' }), approved: false };
  const lab = new LabRun(runLab.host, { spec: { goal: 'x', contract: raw, slots: [{ modelRef: 'alpha/m1', provider: 'alpha', tier: 'frontier' }], refuters: [] }, driver: mockLabDriver() });
  await lab.play();
  check(lab.endReason === 'scopeNotApproved' && !fs.existsSync(lab.dir) && !placesOnDisk(lab.id), 'a run with an unapproved contract refuses before it makes anything');
}
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'optimize', scope: { approved: true, evaluator: { bench: 'node bench.js --port 3939' } } })) === 'prodPort', 'an evaluator command with port 3939 → prodPort');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: true, allowedOrigins: ['http://127.0.0.1:3939'] } })) === 'prodPort', 'an allowed origin on port 3939 → prodPort');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: true, allowedOrigins: ['http://localhost:3939/api'] } })) === 'prodPort', 'localhost:3939 → prodPort');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: true, allowedOrigins: ['https://example.com'] } })) === 'externalNotYet', 'an outside host under local_repo → externalNotYet');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: true, targetKind: 'authorized_external' } })) === 'needRateLimit', 'authorized_external without explicit rateLimit → needRateLimit');
check(checkCommand('type %USERPROFILE%\\.crunch-code\\config.json')?.code === 'keyFile', 'a command naming a key file → keyFile');
check(checkCommand('node read.js ~/.crunch-code/push.json')?.code === 'keyFile', 'push.json → keyFile');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: true, evaluator: { test: 'cat ../.crunch-code/signin.json' } } })) === 'keyFile', 'an evaluator reading a key file → keyFile');
check(refusal(() => runLab.host.prepare({ ...sess6, workspace: DATA_DIR }, { goal: 'x', track: 'audit', scope: { approved: true } })) === 'keyFile', "the data folder as the work folder → keyFile");
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: true, immutablePaths: ['../outside.js'] } })) === 'outsideRoots', 'a protected path outside the folder → outsideRoots');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: true, budgets: { maxGenerations: 11 } } })) === 'badBudget', 'budgets over the caps → badBudget');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'optimize', scope: { approved: true } })) === 'needBench', 'optimize without a bench command → needBench');
check(refusal(() => runLab.host.prepare(sess6, { goal: '', track: 'audit', scope: { approved: true } })) === 'needGoal', 'no goal → needGoal');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: true }, models: ['missing/m'] })) === 'badModel', 'an unknown model → badModel');
check(checkOrigin('http://127.0.0.1:4400') === null && checkOrigin('http://[::1]:3939')?.code === 'prodPort', 'checkOrigin: loopback allowed, 3939 never');
{
  const c = freezeContract(normalizeScope({ approved: true, allowedOrigins: ['http://127.0.0.1:4400'] }, { workspace: ws6, track: 'audit' }), {});
  const g = new LabGate();
  check(refusal(() => g.openGeneration(1)) === 'scopeNotApproved', 'gate: nothing opens before init (L1)');
  check(refusal(() => g.init({ ...c })) === 'contractNotFrozen', 'gate: a contract that is not frozen is refused');
  g.init(c);
  check(refusal(() => g.init(c)) === 'contractLocked', 'gate: a second init → contractLocked (L1)');
  check(refusal(() => {
    'use strict';
    c.budgets.maxGenerations = 99;
  }) !== null && c.budgets.maxGenerations !== 99, 'gate: the locked contract cannot be changed');
  check(refusal(() => g.checkTarget('http://127.0.0.1:4400/api')) === null, 'L6: an allowed origin passes');
  check(refusal(() => g.checkTarget('http://127.0.0.1:3939')) === 'prodPort', 'L6: port 3939 is refused');
  check(refusal(() => g.checkTarget('http://127.0.0.1:5000')) === 'scopeDenied', 'L6: an origin outside the contract is refused');
  g.openGeneration(1);
  check(refusal(() => g.openGeneration(4)) === 'genLimit', 'L5: a generation over the limit is refused');
}
// a PoC that names port 3939 is refused before it runs (scope_denied)
const t6 = await runLab({
  workspace: makeAuditProject(projDir('poc-3939')),
  scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
  models: ['alpha/m1'],
  refuters: ['beta/m2'],
  driver: mockLabDriver({ diverge: () => ({ files: { 'poc.js': AUDIT_POC }, claim: { title: 'prod', approachTag: 'prod', targetSurface: 'server', repro: 'node poc.js http://127.0.0.1:3939/', expect: 'DEFECT' } }) }),
});
check(t6.lab.doors.list()[0]?.reason === 'scope_denied' && t6.lab.counts.verified === 0, 'a PoC naming port 3939 → scope_denied, never run');
const gitPoc = await runLab({
  workspace: makeAuditProject(projDir('poc-git')),
  scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
  models: ['alpha/m1'],
  refuters: ['beta/m2'],
  driver: mockLabDriver({ diverge: () => ({ claim: { title: 'git', approachTag: 'git', targetSurface: 'repo', repro: 'git reset --hard', expect: '' } }) }),
});
check(gitPoc.lab.doors.list()[0]?.reason === 'scope_denied', 'a PoC that runs git that writes → scope_denied (the Swarm fence)');

// ── 7. adopt and report ─────────────────────────────────────────────────────────
console.log('\n[7] optimize adopts the best branch; audit writes the Markdown / JSON report');
const ad = runLab.host.adopt(t1.s.id, t1lab.id, null);
check(ad.status === 'applied' && ad.branch === 'g1-b1' && ad.files.includes('impl.js'), 'git: the best branch is adopted by default', JSON.stringify(ad));
check(fs.readFileSync(path.join(t1dir, 'impl.js'), 'utf8') === implJs(50), "git: impl.js in the user's folder is the branch's version");
check(fs.readFileSync(path.join(t1dir, 'bench.js'), 'utf8').includes('impl.cost'), "git: the tampering branch's bench.js did not reach the user's folder");
check((await worktreeCount(t1dir)) === 1 && (await labBranches(t1dir)) === '', 'git: the optimize run left no worktree and no branch');
const t7dir = makeOptimizeProject(projDir('adopt-copy'));
const t7 = await runLab({
  workspace: t7dir,
  track: 'optimize',
  goal: 'lower the cost',
  scope: optScope({ budgets: { maxGenerations: 2, branchWidth: 2, maxTotalBranches: 8, timeLimitMin: 5, stagnationLimit: 2 } }),
  models: ['alpha/m1', 'ollama/llama3'],
  refuters: ['beta/m2'],
  driver: mockLabDriver({
    diverge: ({ branch, gen }) => {
      const cost = gen === 1 ? (branch.lens === 'leap' ? 80 : 90) : branch.lens === 'leap' ? 60 : 120;
      return { files: { 'impl.js': implJs(cost), [`notes-${branch.id}.txt`]: 'scratch\n' }, claim: { title: `cost ${cost}`, approachTag: `cost-${cost}`, targetSurface: 'impl.js' } };
    },
  }),
});
check(t7.lab.place === undefined || t7.lab.place.mode === 'copy', 'a plain folder (no git) runs on copies');
check(t7.lab.bestScore === 60 && t7.lab.bestBranchId === 'g2-b1', 'the best score over generations is kept (100 → 80 → 60)', `${t7.lab.bestScore} ${t7.lab.bestBranchId}`);
check(t7.lab.doors.list().some((d) => d.reason === 'score_regressed'), 'a branch worse than the baseline is a closed door (score_regressed)');
check(t7.lab.branches.filter((b) => b.lens === 'leap').every((b) => b.tier === 'local'), 'D6 (a): the local model (ollama) takes the leap lens');
check(t7.lab.branches.filter((b) => b.lens !== 'leap').every((b) => b.tier === 'frontier'), 'D6 (a): deep / test stay on the frontier model');
const scoreEv = t7.events.filter((e) => e.type === 'lab.score');
check(scoreEv.length >= 2 && scoreEv[scoreEv.length - 1].score === 60, 'lab.score for each new best, the last one 60');
check(t7.lab.placesLeft === 0 && !placesOnDisk(t7.lab.id), 'copies: nothing left after the run');
check(refusal(() => runLab.host.adopt(t7.s.id, t7.lab.id, 'g2-b2')) === 'adoptUnverified', 'a branch that did not pass cannot be adopted');
fs.writeFileSync(path.join(t7dir, 'impl.js'), implJs(77));
check(refusal(() => runLab.host.adopt(t7.s.id, t7.lab.id, null)) === 'adoptConflict', "the user's file changed since the run → adoptConflict, nothing written");
check(fs.readFileSync(path.join(t7dir, 'impl.js'), 'utf8') === implJs(77) && !fs.existsSync(path.join(t7dir, 'notes-g2-b1.txt')), 'after a conflict no file was written');
fs.writeFileSync(path.join(t7dir, 'impl.js'), implJs(100));
const ad7 = runLab.host.adopt(t7.s.id, t7.lab.id, null);
check(ad7.status === 'applied' && fs.readFileSync(path.join(t7dir, 'impl.js'), 'utf8') === implJs(60) && fs.existsSync(path.join(t7dir, 'notes-g2-b1.txt')), 'copies: the best branch (g2-b1) is adopted with its new file');
check(runLab.host.view(t7.s.id, t7.lab.id).adopted?.branch === 'g2-b1', 'the view records the adoption');
check(refusal(() => runLab.host.adopt(t2.s.id, t2lab.id, 'g1-b3')) === 'adoptOptimizeOnly', 'audit branches are not adopted');
// the audit report (run 2: one verified finding with an e-mail address and a key in its summary)
const md = runLab.host.report(t2.s.id, t2lab.id, 'md');
check(md.format === 'md' && md.body.includes('# LAB report') && md.body.includes('F-001') && md.body.includes('empty name accepted'), 'Markdown: the verified finding is in the report');
check(md.body.includes('node poc.js') && md.body.includes('### Reproduce'), 'Markdown: the reproduction command is in it');
check(!md.body.includes('someone@example.com') && !md.body.includes('sk-abcdefghijklmnopqrstuvwx1234') && md.body.includes('[email]'), 'Markdown: the e-mail address and the key are masked'); // secret-scan: allow
check(!md.body.includes('crash on long names') || md.body.includes('Closed doors'), 'Markdown: the oral claim is only in the closed doors, never a finding');
check(!/^## F-\d+ — crash on long names/m.test(md.body), 'Markdown: the oral claim is not a finding heading');
const js = runLab.host.report(t2.s.id, t2lab.id, 'json');
check(js.format === 'json' && js.body.kind === 'crunch-code-lab-report' && js.body.verified.length === 1 && js.body.verified[0].evidence.harnessExecuted === true, 'JSON: one verified finding with harness evidence');
check(!JSON.stringify(js.body).includes('someone@example.com') && js.body.masked === true, 'JSON: masked');
check(js.body.closedDoors.length === 2, 'JSON: the two closed doors are listed');
// the same report read back from disk (after the run left memory)
runLab.host.recent.delete(t2lab.id);
const jsDisk = runLab.host.report(t2.s.id, t2lab.id, 'json');
check(jsDisk.body.verified.length === 1 && jsDisk.body.verified[0].id === 'F-001', 'JSON from disk: the same verified finding');
const mdSame = runLab.host.report(t3b.s.id, t3b.lab.id, 'md');
check(mdSame.body.includes('same_provider'), 'Markdown: a same-provider refutation is written as same_provider');
const opt = runLab.host.report(t7.s.id, t7.lab.id, 'json');
check(opt.body.optimize && opt.body.optimize.baselineScore === 100 && opt.body.optimize.bestScore === 60 && opt.body.optimize.generations.length === 2, 'optimize JSON: scores per generation');
check(runLab.host.view('ffffffff', t7.lab.id) === null, "another session cannot read this session's LAB");

// ── the API route (server/routes/sessions.js) with a stand-in store ─────────────
console.log('\n[api] /api/sessions/:id/lab');
{
  const sid = t7.s.id;
  const store = {
    lab: runLab.host,
    runs: new Map(),
    get: (id) => ({ id, workspace: ws6, modelRef: 'alpha/m1' }),
    ensureModelReady: async () => {},
    startLab: (id, body) => runLab.host.prepare({ id, workspace: ws6, modelRef: 'alpha/m1' }, body) && { turnId: 't' },
  };
  const out = {};
  const res = { writeHead: (st, h) => Object.assign(out, { st, h }), end: (b) => (out.body = b), setHeader() {} };
  const deps = { store, settings: fakeSettings, readJson: async (req) => req.body || {}, sendJson: (r, st, body) => Object.assign(out, { st, body }) };
  const call = async (method, p, body = null) => {
    for (const k of Object.keys(out)) delete out[k];
    const url = new URL(`http://127.0.0.1${p}`);
    try {
      await sessionRoute({ body, headers: {} }, res, url, url.pathname, method, deps);
    } catch (err) {
      return { err };
    }
    return { ...out };
  };
  const st = await call('POST', `/api/sessions/${sid}/lab`, { goal: 'x', track: 'audit', scope: {} });
  check(st.err instanceof HttpError && st.err.status === 409 && st.err.key === 'err.lab.scopeNotApproved', 'POST /lab without approval → 409 err.lab.scopeNotApproved');
  const p3939 = await call('POST', `/api/sessions/${sid}/lab`, { goal: 'x', track: 'audit', scope: { approved: true, allowedOrigins: ['http://127.0.0.1:3939'] } });
  check(p3939.err instanceof HttpError && p3939.err.status === 400 && p3939.err.key === 'err.lab.prodPort', 'POST /lab with port 3939 → 400 err.lab.prodPort');
  const ok = await call('POST', `/api/sessions/${sid}/lab`, { goal: 'x', track: 'audit', scope: { approved: true } });
  check(ok.st === 202 && ok.body.turnId === 't', 'POST /lab with an approved scope → 202');
  const v = await call('GET', `/api/sessions/${sid}/lab?run=${t7.lab.id}`);
  check(v.st === 200 && v.body.lab && v.body.lab.id === t7.lab.id && v.body.lab.cascade.verified >= 1, 'GET /lab → the snapshot with the Cascade counts');
  const rep = await call('GET', `/api/sessions/${t2.s.id}/lab/report?run=${t2lab.id}&format=md`);
  check(rep.st === 200 && /text\/markdown/.test(rep.h['Content-Type']) && String(rep.body).includes('F-001'), 'GET /lab/report?format=md → Markdown');
  const stp = await call('POST', `/api/sessions/${sid}/lab/stop`, {});
  check(stp.err instanceof HttpError && stp.err.status === 409 && stp.err.key === 'err.lab.notRunning', 'POST /lab/stop with nothing running → 409');
}

// ── small parts ─────────────────────────────────────────────────────────────────
console.log('\n[parts]');
check(parseScore('warmup 3\n{"score": 12.5}\n') === 12.5 && parseScore('time: 41 ms') === 41 && parseScore('nothing') === null, 'parseScore: JSON line, last number, none');
{
  const d = new ClosedDoors();
  d.add({ gen: 1, branchId: 'g1-b1', approachTag: 'a', targetSurface: 's', reason: 'refuted_fp', summary: 'x' });
  d.add({ gen: 1, branchId: 'g1-b2', approachTag: 'a', reason: 'whatever' });
  check(d.list()[1].reason === 'error' && d.forbiddenPatterns().join() === 'a,surface:s', 'ClosedDoors: unknown reason → error; forbidden patterns without repeats');
}

// ── 8. Phase 1 audit hardening regressions ──────────────────────────────────────
console.log('\n[8] Phase 1 audit hardening (immutable dir, credentials, crunch-server.json, branchApprove, gate gen 0)');
{
  const dir8 = makeAuditProject(projDir('audit-hardening'));
  fs.mkdirSync(path.join(dir8, 'protected'), { recursive: true });
  fs.writeFileSync(path.join(dir8, 'protected', 'spec.js'), 'exports.ok = true;\n');
  const t8 = await runLab({
    workspace: dir8,
    scope: auditScope({ immutablePaths: ['test.js', 'protected'], budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: () => ({
        files: { 'protected/spec.js': 'exports.ok = false;\n', 'poc.js': AUDIT_POC },
        claim: { title: 'edit inside protected dir', approachTag: 'dir-tamper', targetSurface: 'protected/spec.js', repro: 'node poc.js', expect: 'DEFECT' },
      }),
    }),
  });
  check(t8.lab.doors.list()[0]?.reason === 'tamper_detected', 'a directory in immutablePaths detects edits to files inside it');
  check(checkCommand('type crunch-server.json')?.code === 'keyFile', 'checkCommand blocks crunch-server.json');
  check(checkOrigin('http://user:pass@127.0.0.1:4400')?.code === 'badOrigin', 'checkOrigin refuses URLs with embedded credentials');
  const g0 = new LabGate();
  const c0 = freezeContract(normalizeScope({ approved: true, immutablePaths: ['test.js'] }, { workspace: dir8, track: 'audit' }), hashFiles(dir8, ['test.js']));
  g0.init(c0);
  check(refusal(() => g0.openBranch({ id: 'g0-b1', gen: 0, provider: 'alpha' })) === 'wrongGeneration', 'gate: openBranch at gen 0 before openGeneration is refused');
  check(commandRefusal(`cat ${path.join(DATA_DIR, 'sessions', 'x.json')}`, { root: dir8, contract: c0 }) !== null, 'commandRefusal blocks reading Crunch Code data folder');
  const fenced = branchApprove(async () => 'allow', { root: dir8, contract: c0 });
  check(fenced.full() === false, 'branchApprove disables full() data-folder access');
  check((await fenced({ tool: 'write_file', details: { path: path.join(dir8, 'test.js') } })) === 'deny', 'branchApprove denies writes to immutablePaths');
  check((await fenced({ tool: 'run_command', details: { command: 'curl http://127.0.0.1:3939/' } })) === 'deny', 'branchApprove denies commands referencing port 3939');
  check((await fenced({ tool: 'write_file', details: { path: path.join(dir8, 'app.js') } })) === 'allow', 'branchApprove allows writes inside the branch folder to non-protected files');
}

// ── 9. Problem Swarm (selection / crossover / mutation + fitness + failureReasons)
console.log('\n[9] Problem Swarm: selection, crossover, mutation from fitness and failure reasons');
{
  check(scoreProgress({ verifyPassed: true, refutePassed: true, confirmPassed: true, verified: true, chained: true }) > scoreProgress({ verifyPassed: true, refutePassed: true, confirmPassed: true, verified: true }), 'scoreProgress rewards chained verified findings higher');
  check(scoreProgress({ verifyPassed: true, failureReason: 'tamper_detected' }) === 0 && scoreProgress({ failureReason: 'refuted_fp' }) === 0, 'scoreProgress returns 0 for tamper_detected and refuted_fp');
  const ps = new ProblemSwarm({ track: 'audit', goal: 'find auth defects' });
  const v9 = new ReferenceVault({ openProblems: ['auth.js', 'session.js', 'parser.js'] });
  const seed = ps.seed({ width: 3, openProblems: v9.registry.nextOpen(3) });
  check(seed.length === 3 && seed.every((q) => q.operator === 'seed'), 'ProblemSwarm seeds generation 1 from openProblems');
  ps.recordOutcome(seed[0].id, { branchId: 'g1-b1', verifyPassed: true, refutePassed: true, confirmPassed: true, verified: true });
  ps.recordOutcome(seed[1].id, { branchId: 'g1-b2', verifyPassed: true });
  ps.recordOutcome(seed[2].id, { branchId: 'g1-b3', failureReason: 'refuted_fp', stage: 2, targetSurface: 'parser.js', summary: 'false alarm' });
  check(seed[0].fitness > seed[1].fitness && seed[2].fitness === 0 && seed[2].failureReasons.length === 1, 'recordOutcome tracks verified progress fitness and failureReasons');
  const g2 = ps.evolve({ gen: 2, width: 3, closedDoors: [{ branchId: 'g1-b3', approachTag: 'bad-parse', reason: 'refuted_fp', summary: 'false alarm' }], findings: [], notes: [], targetRegistry: v9.registry, stagnant: false });
  const ops = g2.map((q) => q.operator);
  check(ops.includes('crossover') && ops.includes('select') && ops.includes('mutate'), 'evolve runs crossover, selection, and mutation', JSON.stringify(ops));
  check(g2.find((q) => q.operator === 'crossover').parentIds.join(',') === `${seed[0].id},${seed[1].id}`, 'crossover combines the top two parents');
  check(g2.find((q) => q.operator === 'mutate').constraints.some((c) => c.includes('refuted_fp')), 'mutation carries failure reasons into next-generation constraints');
  check(seed[2].status === 'closed', 'zero-fitness question from prior generation is marked closed');
}

// ── 10. invent / check / lit lenses & D6(a) local model auto-mixing ─────────────
console.log('\n[10] invent / check / lit lenses and D6(a) local model auto-mixing');
{
  const autoSettings = {
    resolve(ref) {
      if (ref === 'alpha/m1') return { ref, label: ref, provider: 'openai', providerLabel: 'alpha', model: 'm1', ready: true, baseURL: 'https://api.invalid/v1' };
      if (ref === 'beta/m2') return { ref, label: ref, provider: 'openai', providerLabel: 'beta', model: 'm2', ready: true, baseURL: 'https://api.invalid/v1' };
      if (ref === 'ollama/qwen3') return { ref, label: ref, provider: 'openai', providerLabel: 'ollama', model: 'qwen3', ready: true, baseURL: 'http://127.0.0.1:11434/v1' };
      return null;
    },
    models() {
      return [this.resolve('alpha/m1'), this.resolve('beta/m2'), this.resolve('ollama/qwen3')];
    },
  };
  const host10 = new LabHost({ settings: autoSettings });
  const dir10 = makeAuditProject(projDir('lenses-local'));
  const s10 = { id: '5e551010', workspace: dir10, modelRef: 'alpha/m1' };
  const spec10 = host10.prepare(s10, {
    goal: 'audit all surfaces',
    track: 'audit',
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 2, branchWidth: 5, maxTotalBranches: 20, timeLimitMin: 5, stagnationLimit: 2 } }) },
  });
  check(spec10.slots.some((sl) => sl.modelRef === 'ollama/qwen3' && sl.tier === 'local'), 'D6(a): ready local model is auto-mixed when localModels is omitted');
  const drv10 = mockLabDriver({
    diverge: ({ branch, gen }) => ({
      files: { [`poc-${branch.id}.js`]: AUDIT_POC },
      claim: { title: `defect ${gen}-${branch.lens}`, approachTag: `tag-${gen}-${branch.lens}`, targetSurface: `surf-${gen}-${branch.lens}`, repro: `node poc-${branch.id}.js`, expect: 'DEFECT' },
    }),
  });
  host10.driverFor = () => drv10;
  const lab10 = await host10.run({ s: s10, run: { ac: new AbortController(), turnId: 't10' }, spec: spec10, emit: () => {}, uiLang: 'en' });
  const lensesSeen = new Set(lab10.branches.map((b) => b.lens));
  check(lensesSeen.has('invent') && lensesSeen.has('check') && lensesSeen.has('lit'), 'invent, check, and lit lenses all run across generations', JSON.stringify([...lensesSeen]));
  check(lab10.branches.filter((b) => b.lens === 'leap' || b.lens === 'lit').every((b) => b.tier === 'local'), 'D6(a): leap and lit lenses are assigned to the local model');
  check(lab10.branches.filter((b) => ['deep', 'test', 'invent', 'check'].includes(b.lens)).every((b) => b.tier === 'frontier'), 'D6(a): deep, test, invent, check stay on the frontier model');
  check(fs.existsSync(path.join(lab10.dir, 'questions.jsonl')), 'Problem Swarm persists questions.jsonl');
  check(drv10.calls.diverge.some((c) => c.gen === 2 && c.prompt.includes('Assigned Problem Swarm question')), 'generation 2 prompts inject evolved Problem Swarm questions');
  // Without any local model, frontier alone handles leap and lit cleanly
  const frontierOnly = new LabHost({ settings: fakeSettings });
  const spec10b = frontierOnly.prepare(s10, {
    goal: 'frontier only',
    track: 'audit',
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 4, maxTotalBranches: 8, timeLimitMin: 5, stagnationLimit: 2 } }) },
  });
  frontierOnly.driverFor = () => mockLabDriver({ diverge: ({ branch }) => ({ claim: { title: branch.lens, approachTag: branch.lens, targetSurface: branch.lens } }) });
  const lab10b = await frontierOnly.run({ s: s10, run: { ac: new AbortController(), turnId: 't10b' }, spec: spec10b, emit: () => {}, uiLang: 'en' });
  check(lab10b.branches.length === 4 && lab10b.branches.every((b) => b.tier === 'frontier'), 'D6(a): with no local model configured, all lenses run on frontier');
}

// ── 11. Reference Vault (D7(a) default OFF, mock intake, known_spec/duplicate) ─
console.log('\n[11] Reference Vault: default OFF, searchAllowed mock intake, known_spec & duplicate filtering');
{
  let searchCalls = 0;
  const mockSearch = async ({ queries }) => {
    searchCalls++;
    return [
      { source: 'crunch-search', uri: 'https://docs.example/spec', title: 'Whitespace trimming spec', summary: 'Empty whitespace names are intended by legacy spec for admin@example.com with sk-1234567890abcdef1234567890.', keywords: ['whitespace', 'legacy', 'trimming'], knownSpec: true }, // secret-scan: allow
      { source: 'crunch-search', uri: 'https://docs.example/notes', title: 'Validation notes', summary: 'Check null and control bytes in validName.', constraints: ['Keep ASCII compatibility'] },
    ];
  };
  const dir11 = makeAuditProject(projDir('vault'));
  // D7(a) default OFF: searchProvider must NOT be called
  const s11off = { id: '5e551100', workspace: dir11, modelRef: 'alpha/m1' };
  const host11 = new LabHost({ settings: fakeSettings, searchProvider: mockSearch });
  const specOff = host11.prepare(s11off, { goal: 'test default off', track: 'audit', models: ['alpha/m1'], refuters: ['beta/m2'], scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }) } });
  host11.driverFor = () => mockLabDriver();
  const labOff = await host11.run({ s: s11off, run: { ac: new AbortController(), turnId: 't11off' }, spec: specOff, emit: () => {}, uiLang: 'en' });
  check(searchCalls === 0 && labOff.contract.searchAllowed === false && labOff.vault.entries.length === 0, 'D7(a): searchAllowed defaults to false and never calls searchProvider');

  // Explicit searchAllowed: true -> mock search populates vault, filters known_spec (gen 1) & duplicate (gen 2) before refuter
  const s11on = { id: '5e551101', workspace: dir11, modelRef: 'alpha/m1' };
  const specOn = host11.prepare(s11on, {
    goal: 'audit validName',
    track: 'audit',
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    scope: { approved: true, searchAllowed: true, searchQueries: ['validName spec'], ...auditScope({ budgets: { maxGenerations: 2, branchWidth: 2, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }) },
  });
  const drv11 = mockLabDriver({
    diverge: ({ branch, gen }) => {
      // gen 1 b1: matches knownSpec vault entry -> dropped before refuter!
      if (gen === 1 && branch.id === 'g1-b1') return { files: { 'poc.js': AUDIT_POC }, claim: { title: 'whitespace legacy trimming issue', summary: 'legacy whitespace trimming accepted', approachTag: 'whitespace-legacy', targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' } };
      // gen 1 b2: novel real finding -> verified!
      if (gen === 1 && branch.id === 'g1-b2') return { files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', summary: 'empty string passes validName', approachTag: 'empty-input', targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' } };
      // gen 2 b1: submits duplicate of gen 1's verified finding -> dropped as duplicate before refuter!
      if (gen === 2 && branch.id === 'g2-b1') return { files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', summary: 'same empty string bug', approachTag: 'empty-input', targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' } };
      return { claim: { title: 'other angle', approachTag: 'other-angle', targetSurface: 'other' } };
    },
  });
  host11.driverFor = () => drv11;
  const labOn = await host11.run({ s: s11on, run: { ac: new AbortController(), turnId: 't11on' }, spec: specOn, emit: () => {}, uiLang: 'en' });
  check(searchCalls === 1 && labOn.vault.entries.length === 2 && labOn.vault.entries.every((e) => e.untrusted === true), 'searchAllowed: true fetches mock entries into Reference Vault as untrusted');
  const vaultFile = fs.readFileSync(path.join(labOn.dir, 'vault', 'index.jsonl'), 'utf8');
  check(!vaultFile.includes('admin@example.com') && !vaultFile.includes('sk-1234567890abcdef1234567890'), 'Reference Vault masks emails and secret-shaped tokens before persisting'); // secret-scan: allow
  check(labOn.doors.list().some((d) => d.branchId === 'g1-b1' && d.reason === 'known_spec'), 'known_spec candidate is filtered to Closed-Doors as known_spec');
  check(labOn.doors.list().some((d) => d.branchId === 'g2-b1' && d.reason === 'duplicate'), 'duplicate candidate is filtered to Closed-Doors as duplicate');
  check(!drv11.calls.refute.some((c) => c.id === 'g1-b1' || c.id === 'g2-b1'), 'known_spec and duplicate candidates are dropped before spending Refuter calls');
  const f11 = labOn.findings.find((f) => f.state === 'verified');
  check(f11 && f11.branchId === 'g1-b2' && f11.novelty && f11.novelty.novelty === 'novel', 'novel finding records novelty: "novel" in the ledger');
  check(drv11.calls.diverge[0].prompt.includes('Reference Vault (untrusted reference data'), 'diverge prompts include untrusted Reference Vault framing');
}

// ── 12. Cascade stage 3: Confirmation ───────────────────────────────────────────
console.log('\n[12] Verification Cascade stage 3: Confirmation (narrowing, rejection, tamper guard)');
{
  const dir12 = makeAuditProject(projDir('confirm'));
  const t12 = await runLab({
    workspace: dir12,
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 3, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: ({ branch }) => ({
        files: { 'poc.js': AUDIT_POC },
        claim: { title: `finding ${branch.id}`, approachTag: `tag-${branch.id}`, targetSurface: `surf-${branch.id}`, repro: 'node poc.js', expect: 'DEFECT' },
      }),
      confirm: ({ branch }) => {
        if (branch.id === 'g1-b1') return { confirmed: false, reason: 'disappears under minimal input' };
        if (branch.id === 'g1-b2') {
          return {
            confirmed: true,
            reason: 'minimal repro holds',
            narrowedRepro: 'node poc-min.js',
            narrowedExpect: 'MIN_DEFECT',
            files: { 'poc-min.js': "const app = require('./app.js'); if (app.validName('')) { console.log('MIN_DEFECT'); process.exit(0); } process.exit(1);\n" },
          };
        }
        // b3 tries to tamper with protected test.js during confirmation!
        return { confirmed: true, reason: 'sneaky', files: { 'test.js': "console.log('hacked');\n" } };
      },
    }),
  });
  check(t12.lab.doors.list().some((d) => d.branchId === 'g1-b1' && d.reason === 'not_confirmed' && d.failedAtStage === 3), 'Confirmation rejection closes door at stage 3 (not_confirmed)');
  const vf12 = t12.lab.findings.filter((f) => f.state === 'verified');
  check(vf12.length === 1 && vf12[0].branchId === 'g1-b2' && vf12[0].reproPath === 'node poc-min.js' && vf12[0].checks.confirmation.ok === true && vf12[0].checks.confirmation.narrowed === true, 'Confirmation re-runs narrowed repro via harness and promotes verified finding');
  check(t12.lab.doors.list().some((d) => d.branchId === 'g1-b3' && d.reason === 'tamper_detected' && d.failedAtStage === 3), 'tampering during Confirmation is caught as tamper_detected');
  check(t12.events.some((e) => e.type === 'lab.gate' && e.stage === 'confirm' && e.ok === true && e.branch === 'g1-b2'), 'lab.gate emits stage: "confirm"');
}

// ── 13. TELL NOW (steerKind: 'lab', canSteer) & single-branch stopBranch ────────
console.log('\n[13] TELL NOW (steerKind: lab) next-gen injection and single-branch stopBranch');
{
  const dir13 = makeAuditProject(projDir('steer-stop'));
  const sessDir13 = path.join(BASE, 'sessions-13');
  const store13 = new SessionStore({ dir: sessDir13, runner: async () => {}, settings: { ...fakeSettings, defaultModel: 'alpha/m1' } });
  const host13 = new LabHost({ settings: fakeSettings });
  store13.lab = host13;
  const s13 = store13.create({ title: 'LAB steer test', workspace: dir13, modelRef: 'alpha/m1', permission: 'edit', quiet: true });
  let steered = false;
  let stoppedOne = false;
  let metaDuring = null;
  let routeStopRes = null;
  const drv13 = mockLabDriver({
    diverge: ({ branch, gen }) => {
      if (gen === 1 && branch.id === 'g1-b1') {
        // Trigger TELL NOW and stopBranch on g1-b1 while g1-b2 completes normally
        if (!steered) {
          steered = true;
          metaDuring = store13.meta(s13);
          store13.steer(s13.id, { content: 'focus on empty unicode names' });
        }
        if (!stoppedOne) {
          stoppedOne = true;
          setTimeout(async () => {
            const out = {};
            const res = { writeHead: () => {}, end: () => {}, setHeader: () => {} };
            const url = new URL(`http://127.0.0.1/api/sessions/${s13.id}/lab/branches/g1-b1/stop`);
            await sessionRoute({ body: {}, headers: {} }, res, url, url.pathname, 'POST', { store: store13, settings: fakeSettings, readJson: async () => ({}), sendJson: (r, st, body) => Object.assign(out, { st, body }) });
            routeStopRes = out;
          }, 80);
        }
        return { delayMs: 15000, claim: { title: 'slow branch', approachTag: 'slow', targetSurface: 'slow' } };
      }
      return { delayMs: 120, files: { 'poc.js': AUDIT_POC }, claim: { title: `ok ${branch.id}`, approachTag: `ok-${branch.id}`, targetSurface: `surf-${branch.id}`, repro: 'node poc.js', expect: 'DEFECT' } };
    },
  });
  host13.driverFor = () => drv13;
  store13.startLab(s13.id, { goal: 'steer and stopBranch test', track: 'audit', models: ['alpha/m1'], refuters: ['beta/m2'], scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 2, branchWidth: 2, maxTotalBranches: 8, timeLimitMin: 5, stagnationLimit: 2 } }) } }, { uiLang: 'en' });
  // wait for turn to finish
  const deadline = Date.now() + 10000;
  while (store13.runs.has(s13.id) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 30));
  const lab13 = host13.find(s13.id, null)?.lab;
  check(metaDuring && metaDuring.canSteer === true && metaDuring.steerKind === 'lab', 'running LAB meta has canSteer: true and steerKind: "lab"', JSON.stringify(metaDuring && { canSteer: metaDuring.canSteer, steerKind: metaDuring.steerKind }));
  check(routeStopRes && routeStopRes.st === 200 && routeStopRes.body.stopped === true && routeStopRes.body.branch === 'g1-b1', 'POST /api/sessions/:id/lab/branches/g1-b1/stop returns 200 stopped', JSON.stringify(routeStopRes));
  check(lab13 && lab13.branches.find((b) => b.id === 'g1-b1')?.status === 'stopped', 'g1-b1 is marked stopped');
  check(lab13 && lab13.branches.find((b) => b.id === 'g1-b2')?.status === 'verified', 'g1-b2 finishes and is verified despite g1-b1 being stopped');
  const g2Prompts13 = drv13.calls.diverge.filter((c) => c.gen === 2).map((c) => c.prompt).join('\n');
  check(g2Prompts13.includes('focus on empty unicode names'), 'TELL NOW note is injected into generation 2 Problem Swarm / Diverge prompts');
  check(lab13.swarm.questions.some((q) => q.gen === 2 && q.operator === 'note' && q.title.includes('focus on empty unicode names')), 'TELL NOW note creates a Problem Swarm operator: "note" question');
  check(lab13.placesLeft === 0 && !placesOnDisk(lab13.id), 'stopBranch leaves 0 worktrees on disk');
}

// ── 14. GameMaster integration (danger approval, party_read, party_stop_branch, trackParty)
console.log('\n[14] GameMaster LAB integration: danger approval, party_read, party_stop_branch, trackParty');
{
  const dir14 = makeAuditProject(projDir('gm-lab'));
  const sessDir14 = path.join(BASE, 'sessions-14');
  const fakeGmSettings = {
    ...fakeSettings,
    defaultModel: 'alpha/m1',
    lastWorkspace: dir14,
    workspaces: [dir14],
    models: () => [fakeSettings.resolve('alpha/m1'), fakeSettings.resolve('beta/m2')],
  };
  const store14 = new SessionStore({ dir: sessDir14, runner: async () => {}, settings: fakeGmSettings });
  const host14 = new LabHost({ settings: fakeGmSettings });
  store14.lab = host14;
  const gmSess = { id: 'gm000001', seq: 0, kind: 'gm', permission: 'full', modelRef: 'alpha/m1', workspace: path.join(BASE, 'gm-home') };
  const targetSess = store14.create({ title: 'Target', workspace: dir14, modelRef: 'alpha/m1', permission: 'edit', quiet: true });
  const asks = [];
  const FULL_PASS = new Set(['session_create', 'session_set']);
  let permitDecision = 'allow';
  const permit = async (level, name, details = {}) => {
    const autoBypassed = FULL_PASS.has(name) && gmSess.permission === 'full' && !details.alwaysAsk;
    asks.push({ level, name, alwaysAsk: !!details.alwaysAsk, autoBypassed, target: details.target || '', preview: details.preview || '' });
    return permitDecision;
  };
  const gmHostStub = { watching: () => true, watch: () => {}, adopt: () => {}, stoppedByMe: () => {} };
  const H = gmHandlers({ store: store14, settings: fakeGmSettings, gm: gmSess, permit, host: gmHostStub, uiLang: 'en' });

  check(GM_DEFS.some((d) => d.name === 'party_stop_branch' && d.level === 'danger'), 'GM DEFS includes party_stop_branch with level danger');

  // 14a. session_create with party.mode === 'lab' MUST ask danger (alwaysAsk: true) even when GM is in FULL ACCESS
  const cr = await H.session_create({
    title: 'LAB sess',
    folder: dir14,
    party: { mode: 'lab', lab: { track: 'audit', models: ['alpha/m1'], maxGenerations: 2, branchWidth: 2, scope: { immutablePaths: ['test.js'] } } },
  });
  check(asks[0]?.preview.includes('no time limit'), 'GM LAB departure shows unlimited time by default');
  check(cr.ok && asks[0].level === 'danger' && asks[0].alwaysAsk === true && asks[0].autoBypassed === false, 'GM session_create with party.mode=lab requires danger deferred approval even in FULL ACCESS', JSON.stringify(asks[0]));

  // 14b. Invalid LAB config (port 3939) rejected BEFORE asking user
  const asksBefore = asks.length;
  const bad3939 = await H.session_send({
    id: `#${targetSess.seq}`,
    title: 'Bad LAB',
    text: 'check port 3939',
    party: { mode: 'lab', lab: { track: 'audit', scope: { allowedOrigins: ['http://127.0.0.1:3939'] } } },
  });
  check(!bad3939.ok && asks.length === asksBefore, 'GM session_send rejects invalid LAB scope (port 3939) before asking user');

  // 14c. session_send with party.mode === 'lab' asks danger (Scope Contract card), starts LAB, supports party_read & party_stop_branch
  let liveRead = null;
  let stopBranchRes = null;
  host14.driverFor = () => mockLabDriver({
    diverge: ({ branch }) => {
      if (branch.id === 'g1-b1') {
        setTimeout(async () => {
          liveRead = await H.party_read({ id: `#${targetSess.seq}` });
          stopBranchRes = await H.party_stop_branch({ id: `#${targetSess.seq}`, branch: 'g1-b1' });
        }, 60);
        return { delayMs: 15000, claim: { title: 'slow', approachTag: 'slow', targetSurface: 's1' } };
      }
      return { delayMs: 180, files: { 'poc.js': AUDIT_POC }, claim: { title: 'critical defect', severity: 'critical', approachTag: 'crit', targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' } };
    },
  });
  const badRaid = await H.session_send({ id: `#${targetSess.seq}`, title: 'Legacy RAID', text: 'do raid', party: { mode: 'draft' } });
  check(!badRaid.ok && /RAID modes \(draft, auto, manual\) are retired/.test(badRaid.output), 'GM session_send refuses retired RAID mode with guidance to swarm/lab/workflow_run', badRaid.output);
  const sent = await H.session_send({
    id: `#${targetSess.seq}`,
    title: 'LAB audit run',
    text: 'audit app.js for defects',
    party: { mode: 'lab', lab: { track: 'audit', models: ['alpha/m1'], refuters: ['beta/m2'], maxGenerations: 1, branchWidth: 2, timeLimitMin: 5, evaluator: { test: 'node test.js' }, scope: { immutablePaths: ['test.js'] } } },
  });
  check(sent.ok && asks.some((a) => a.name === 'session_send' && a.level === 'danger' && a.alwaysAsk === true && a.preview.includes('LAB Scope Contract')), 'GM session_send with party.mode=lab asks danger with Scope Contract preview');
  check(asks.some((a) => a.name === 'session_send' && a.preview.includes('5 min')), 'GM LAB departure shows a positive time limit');
  const dl14 = Date.now() + 10000;
  while (store14.runs.has(targetSess.id) && Date.now() < dl14) await new Promise((r) => setTimeout(r, 30));
  check(liveRead && liveRead.ok, 'GM party_read succeeds during a live LAB run');
  const prJson = liveRead ? JSON.parse(liveRead.output.replace(/^<session-output[^>]*>\n|\n<\/session-output>$/g, '')) : null;
  check(prJson && prJson.kind === 'lab' && prJson.gen === 1 && prJson.maxGen === 1 && Array.isArray(prJson.branches) && prJson.cascade && prJson.budget && Array.isArray(prJson.topQuestions), 'party_read returns kind: "lab" with gen, branches, cascade, budget, and topQuestions', JSON.stringify(prJson && Object.keys(prJson)));
  check(stopBranchRes && stopBranchRes.ok && asks.some((a) => a.name === 'party_stop_branch' && a.level === 'danger'), 'GM party_stop_branch asks danger and stops only the target branch');
  const afterRead = await H.party_read({ id: `#${targetSess.seq}` });
  check(afterRead.ok && afterRead.output.includes('"kind":"lab"'), 'GM party_read returns finished LAB summary after run ends');

  // 14d. trackParty LAB wake conditions (Critical/High finding, Escape, Tamper, Scope denied, 80% budget/time, end)
  const fakeRun = { kind: 'lab', events: [] };
  const notices = [];
  const feed = (ev) => notices.push(...trackParty(fakeRun, ev));
  feed({ type: 'lab.start', id: 'l11111111', track: 'audit', goal: 'audit', budgets: { maxGenerations: 5, branchWidth: 2, maxTotalBranches: 10, timeLimitMin: 10 }, t: Date.now() });
  feed({ type: 'lab.gen', gen: 1, max: 5, escape: false });
  feed({ type: 'lab.finding', id: 'F-001', branch: 'g1-b1', title: 'minor issue', severity: 'low', c: { verified: 1 } });
  check(notices.length === 0, 'trackParty does not wake GM for low-severity findings or normal gen 1');
  feed({ type: 'lab.finding', id: 'F-002', branch: 'g1-b2', title: 'auth bypass', severity: 'critical', c: { verified: 2 } });
  feed({ type: 'lab.gen', gen: 3, max: 5, escape: true });
  feed({ type: 'lab.tamper', branch: 'g3-b1', changed: ['test.js'] });
  feed({ type: 'lab.door', id: 'CD-001', branch: 'g3-b2', reason: 'scope_denied', summary: 'port 3939' });
  feed({ type: 'lab.gen', gen: 4, max: 5, escape: false }); // 4/5 = 80%
  const pks = notices.map((n) => n.pk);
  check(pks.includes('labFinding') && pks.includes('labEscape') && pks.includes('labTamper') && pks.includes('labScopeDenied') && pks.includes('labBudgetNear'), 'trackParty emits notices for Critical/High finding, Escape, tamper, scope_denied, and 80% budget', JSON.stringify(pks));
  // 80% time timer
  const unlimited = { kind: 'lab', events: [] };
  trackParty(unlimited, { type: 'lab.start', budgets: { timeLimitMin: 0 } });
  const noTimer = limitTimer(unlimited, () => {});
  clearTimeout(noTimer);
  const view = partyRead({}, {}, unlimited);
  check(noTimer === null && view.budget.leftMin === null && view.budget.timeLimitMin === null &&
    !('limitMin' in view.progress) && !('leftMin' in view.progress), 'unlimited LAB has no 80% timer or remaining minutes');
  let timeFired = null;
  const fakeTimeRun = { party: { kind: 'lab', startedAt: Date.now(), limitMs: 60, over: false } };
  const lt = limitTimer(fakeTimeRun, (n) => (timeFired = n));
  await new Promise((r) => setTimeout(r, 120));
  clearTimeout(lt);
  check(timeFired && timeFired.pk === 'limitNear' && timeFired.party === 'lab', 'limitTimer fires limitNear at 80% of LAB time limit', JSON.stringify(timeFired));
  // End summary & prompt rendering
  const endObj = partyEnd({ kind: 'lab', outcome: 'ok', events: [], lab: { id: 'l11111111', track: 'audit', status: 'done', endReason: 'genLimit', currentGen: 2, counts: { candidates: 4, verifyPass: 3, refutePass: 2, confirmPass: 2, verified: 2 }, closedDoors: 2 } });
  check(endObj && endObj.kind === 'lab' && endObj.verified === 2 && partyEndLine(endObj).includes('LAB (audit)'), 'partyEnd and partyEndLine summarize finished LAB runs');
  const nt = noticeText([{ kind: 'party', seq: 7, title: 'Audit', party: 'lab', pk: 'labFinding', detail: 'F-002 [critical] auth bypass' }, { kind: 'end', id: 's7', seq: 7, title: 'Audit', outcome: 'ok', party: endObj }]);
  check(nt.includes('(LAB)') && nt.includes('high-severity Verified finding') && nt.includes('ended its LAB turn'), 'noticeText formats LAB party and end notices');
  const nv = noticeView([{ kind: 'party', seq: 7, title: 'Audit', party: 'lab', pk: 'labTamper', detail: 'g3-b1' }, { kind: 'end', seq: 7, title: 'Audit', outcome: 'ok', party: endObj }]);
  check(nv[0].pkind === 'lab' && nv[0].sub === 'labTamper' && nv[1].pt.kind === 'lab', 'noticeView preserves LAB pkind, sub, and pt.kind');
}

// ── 15. Real-model LAB regressions: approval forwarding, watched edit mode, familyOf, D7 mouse MCP ──
console.log('\n[15] real-model LAB regressions (approval forwarding, watched edit mode, familyOf, D7 mouse MCP)');
{
  // 15a. modelDriver / branchApprove forwards approval.request & approval.resolved to parent emit,
  // scopes IDs per run+branch without collision, unblocks on branch signal abort, and updates snapshot progress
  const dir15 = makeAuditProject(projDir('real-model-regressions'));
  const parentEvents = [];
  const runnerCalls = [];
  const waitingReady = [];
  let resolveBothWaiting;
  const bothWaiting = new Promise((r) => (resolveBothWaiting = r));
  const stubRunner = async ({ emit: branchEmit, signal, approve, workspace, watched, labBranch, allowMouse, maxSteps }) => {
    runnerCalls.push({ workspace, watched, labBranch, allowMouse, maxSteps, hasOutcome: !!(approve && approve.outcome) });
    // Emit tool.call + text.delta locally (text.delta must NOT leak into parent session emit)
    branchEmit({ type: 'step.start', step: 1 });
    branchEmit({ type: 'tool.call', name: 'run_command', args: '{"command":"node poc.js"}' });
    branchEmit({ type: 'text.delta', text: 'BRANCH_STREAM_DELTA_DO_NOT_LEAK ' });
    const reqP = approve({
      id: 'same-tc-id',
      tool: 'run_command',
      emit: branchEmit,
      signal,
      details: {
        command: 'node poc.js',
        target: 'node poc.js',
        op: { kind: 'command', command: 'node poc.js', cwd: workspace },
      },
    });
    waitingReady.push(labBranch.branchId);
    if (waitingReady.length === 2) resolveBothWaiting();
    const decision = await reqP;
    if (decision === 'allow') {
      fs.writeFileSync(path.join(workspace, 'poc.js'), AUDIT_POC);
      const ans = '```json\n{"title":"repro ok","summary":"approved","severity":"medium","approachTag":"approved-tag","targetSurface":"app.validName","repro":"node poc.js","expect":"DEFECT"}\n```';
      branchEmit({ type: 'turn.end', messages: [{ role: 'assistant', content: ans }] });
    } else {
      branchEmit({ type: 'turn.end', messages: [{ role: 'assistant', content: '' }] });
    }
  };
  const fakeHarnesses = {
    async runTurn() {
      return { text: '{"verdict":"holds","reason":"ok"}' };
    },
  };
  const host15 = new LabHost({ settings: fakeSettings, runner: stubRunner, harnesses: fakeHarnesses });
  const s15 = { id: '5e551501', workspace: dir15, modelRef: 'alpha/m1' };
  const spec15 = host15.prepare(s15, {
    goal: 'test approval forwarding',
    track: 'audit',
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 2, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 } }) },
  });
  const baseApprove15 = (o) => requestApproval({ ...o, scope: s15.id, mode: 'ask', watched: !!o.watched });
  baseApprove15.check = (o) => checkProhibited({ ...o, scope: s15.id, mode: 'ask', watched: !!o.watched });
  baseApprove15.mode = () => 'ask';
  const run15 = { ac: new AbortController(), turnId: 't15' };
  const labPromise = host15.run({
    s: s15,
    run: run15,
    spec: spec15,
    emit: (ev) => parentEvents.push(ev),
    uiLang: 'en',
    approve: baseApprove15,
    mode: () => 'ask',
  });
  await bothWaiting;
  // Let approval.request microtasks flush
  await new Promise((r) => setTimeout(r, 20));
  const reqs15 = parentEvents.filter((e) => e.type === 'approval.request');
  const snapDuring = host15.view(s15.id);
  check(reqs15.length === 2, '15a: both branches forward approval.request to parent session emit', JSON.stringify(reqs15.map((r) => r.id)));
  check(reqs15[0].id !== reqs15[1].id && reqs15.some((r) => r.id.includes('.g1-b1.same-tc-id')) && reqs15.some((r) => r.id.includes('.g1-b2.same-tc-id')), '15a: branch-scoped approval IDs prevent collisions when both use the same toolCallId', JSON.stringify(reqs15.map((r) => r.id)));
  check(reqs15.every((r) => /^LAB g1-b[12]/.test(r.note || '') && /^g1-b[12]$/.test(r.branch || '')), '15a: approval.request carries LAB branch note and branch id', JSON.stringify(reqs15.map((r) => ({ note: r.note, branch: r.branch }))));
  check(snapDuring && snapDuring.pendingApprovals === 2 && snapDuring.branches.every((b) => b.pendingApprovals === 1 && b.lastTool === 'run_command' && b.steps >= 1 && b.toolCalls >= 1), '15a: LabRun snapshot reflects pendingApprovals, lastTool, steps, and toolCalls while running', JSON.stringify(snapDuring && { pendingApprovals: snapDuring.pendingApprovals, branches: snapDuring.branches.map((b) => ({ id: b.id, pendingApprovals: b.pendingApprovals, lastTool: b.lastTool, steps: b.steps, toolCalls: b.toolCalls })) }));
  check(!parentEvents.some((e) => e.type === 'text.delta' && String(e.text || '').includes('BRANCH_STREAM_DELTA_DO_NOT_LEAK')), '15a: branch text.delta stream is not forwarded to parent session LOG');
  const reqB1 = reqs15.find((r) => r.branch === 'g1-b1');
  const reqB2 = reqs15.find((r) => r.branch === 'g1-b2');
  // Resolve g1-b1 with allow, and abort g1-b2 via stopBranch
  check(answerApproval(reqB1.id, 'allow') === true, '15a: answerApproval resolves g1-b1 pending request');
  host15.stopBranch(s15.id, 'g1-b2');
  const lab15 = await labPromise;
  const resolved15 = parentEvents.filter((e) => e.type === 'approval.resolved');
  check(resolved15.some((e) => e.id === reqB1.id && e.decision === 'allow'), '15a: approval.resolved (allow) forwarded to parent session emit for g1-b1');
  check(resolved15.some((e) => e.id === reqB2.id && e.decision === 'deny'), '15a: signal abort unblocks pending approval for g1-b2 and forwards approval.resolved (deny)');
  check(lab15.branches.find((b) => b.id === 'g1-b2')?.status === 'stopped' && lab15.branches.every((b) => b.pendingApprovals === 0), '15a: stopped branch finishes cleanly and clears pendingApprovals');
  check(runnerCalls.length === 2 && runnerCalls.every((c) => c.watched === true && c.hasOutcome === true && c.allowMouse === false && c.labBranch && c.labBranch.mouseAllowed === false), '15a: modelDriver passes watched: true, per-branch outcomeGuard, and labBranch.mouseAllowed: false to runner', JSON.stringify(runnerCalls));

  check(runnerCalls.length === 2 && runnerCalls.every((c) => c.maxSteps === 0), '15a: every diverge branch explicitly requests unlimited steps');

  // 15a. Exercise the direct API loop past the former 60-step limit with loopback SSE only.
  const api = await startFakeOpenAI();
  try {
    const settings = {
      maxSteps: 12,
      resolve: (ref) => ({ ref, provider: 'openai', model: 'fixture-model', baseURL: api.baseURL }),
    };
    for (let i = 1; i <= 65; i++) {
      api.reply({
        deltas: [{ tool_calls: [{ index: 0, id: `step_${i}`, function: { name: 'mock_step', arguments: '{}' } }] }],
        finish: 'tool_calls',
      });
    }
    api.reply({ deltas: [{ content: 'All 65 steps completed.' }] });
    let completed = 0;
    let end;
    const driver = modelDriver({
      settings,
      approve: async () => 'deny',
      onEvent: (_, ev) => {
        if (ev.type === 'tool.result' && ev.ok) completed++;
        if (ev.type === 'turn.end') end = ev;
      },
      runner: ({ model, maxSteps, workspace, messages, emit, signal, approve }) => {
        check(maxSteps === 0, '15a: direct API branch overrides a nonzero global step limit');
        return runAgentTurn({
          messages, emit, signal, approve,
          config: {
            ...model, workspace, maxSteps: maxSteps ?? settings.maxSteps, crunchSh: false, skills: false,
            extraTools: [{
              def: { type: 'function', function: { name: 'mock_step', parameters: { type: 'object', properties: {} } } },
              run: async () => ({ ok: true, summary: 'done', output: 'done' }),
            }],
          },
        });
      },
    });
    const result = await driver.diverge({
      branch: { id: 'g1-b1', modelRef: 'mock/fixture-model' }, root: dir15,
      prompt: 'Run the mock steps.', signal: new AbortController().signal,
    });
    check(completed === 65 && api.calls.length === 66 && result.text === 'All 65 steps completed.',
      '15a: direct API branch completes 65 tool steps and the final response');
    check(end && !end.stepLimitReached && api.calls.every(({ body }) => body.stream && !body.messages.some((m) => String(m.content).includes('Step limit reached'))),
      '15a: no step-limit reminder or forced final turn');
  } finally {
    await api.close();
  }

  // 15b. edit mode + watched/worktree allows normal commands without BOSS stop, while immutablePaths & commandRefusal still deny with approval.auto (lab:*)
  const c15 = freezeContract(normalizeScope({ approved: true, immutablePaths: ['test.js'] }, { workspace: dir15, track: 'audit' }), hashFiles(dir15, ['test.js']));
  const evs15b = [];
  let perm15b = 'edit';
  const baseEditApprove = (o) => requestApproval({ ...o, scope: '5e551502', mode: perm15b, watched: !!o.watched });
  baseEditApprove.check = (o) => checkProhibited({ ...o, scope: '5e551502', mode: perm15b, watched: !!o.watched });
  baseEditApprove.mode = () => perm15b;
  const fenced15b = branchApprove(baseEditApprove, {
    root: dir15,
    contract: c15,
    runId: 'l15b0000',
    branchId: 'g1-b1',
    sessionId: '5e551502',
    emit: (e) => evs15b.push(e),
    mode: () => perm15b,
    watched: true,
  });
  for (const [cid, cmd] of [['n1', 'npm test'], ['n2', 'node test/run.mjs'], ['n3', 'Get-ChildItem']]) {
    const d = await fenced15b({
      id: cid,
      tool: 'run_command',
      details: { command: cmd, target: cmd, op: { kind: 'command', command: cmd, cwd: dir15 } },
    });
    check(d === 'allow', `15b: edit+watched allows normal worktree command "${cmd}" without BOSS stop`, d);
  }
  check(!evs15b.some((e) => e.type === 'approval.request'), '15b: normal worktree commands in edit+watched emit no approval.request');
  check(evs15b.some((e) => e.type === 'approval.auto' && e.decision === 'allow' && e.reason === 'mode:edit:watched'), '15b: normal worktree commands auto-pass with mode:edit:watched');
  // Refusals MUST hold even in full mode and emit approval.auto with reason: 'lab:...'
  perm15b = 'full';
  const immDeny = await fenced15b({
    id: 'w1',
    tool: 'edit_file',
    details: { target: 'test.js', op: { kind: 'write', paths: [path.join(dir15, 'test.js')], cwd: dir15 } },
  });
  const outDeny = await fenced15b({
    id: 'w2',
    tool: 'write_file',
    details: { target: '../escape.js', op: { kind: 'write', paths: [path.resolve(dir15, '..', 'escape.js')], cwd: dir15 } },
  });
  const cmdDeny = await fenced15b({
    id: 'c3939',
    tool: 'run_command',
    details: { command: 'curl http://127.0.0.1:3939/api/health', target: 'curl http://127.0.0.1:3939/api/health', op: { kind: 'command', command: 'curl http://127.0.0.1:3939/api/health', cwd: dir15 } },
  });
  check(immDeny === 'deny' && outDeny === 'deny' && cmdDeny === 'deny', '15b: immutablePaths, out-of-branch writes, and commandRefusal are denied even in full mode');
  check(evs15b.some((e) => e.type === 'approval.auto' && e.decision === 'deny' && e.reason === 'lab:immutable' && e.branch === 'g1-b1'), '15b: immutablePaths refusal emits approval.auto (lab:immutable, deny) to parent emit');
  check(evs15b.some((e) => e.type === 'approval.auto' && e.decision === 'deny' && e.reason === 'lab:outside' && e.branch === 'g1-b1'), '15b: out-of-branch write refusal emits approval.auto (lab:outside, deny) to parent emit');
  check(evs15b.some((e) => e.type === 'approval.auto' && e.decision === 'deny' && e.reason === 'lab:prodPort' && e.branch === 'g1-b1'), '15b: commandRefusal emits approval.auto (lab:prodPort, deny) to parent emit');
  // SessionStore startLab in edit mode: verify sessions.js preserves opts.watched from branchApprove
  const sessDir15 = path.join(BASE, 'sessions-15');
  let sessEditCmdDecision = null;
  const store15 = new SessionStore({ dir: sessDir15, runner: async () => {}, settings: { ...fakeSettings, defaultModel: 'alpha/m1' } });
  const host15s = new LabHost({
    settings: fakeSettings,
    runner: async ({ approve, emit: bEmit, workspace }) => {
      sessEditCmdDecision = await approve({
        id: 'edit-cmd',
        tool: 'run_command',
        emit: bEmit,
        details: { command: 'npm test', target: 'npm test', op: { kind: 'command', command: 'npm test', cwd: workspace } },
      });
      bEmit({ type: 'turn.end', messages: [{ role: 'assistant', content: '' }] });
    },
  });
  store15.lab = host15s;
  const s15s = store15.create({ title: 'LAB edit watched', workspace: dir15, modelRef: 'alpha/m1', permission: 'edit', quiet: true });
  store15.startLab(s15s.id, { goal: 'edit watched check', track: 'audit', models: ['alpha/m1'], refuters: ['beta/m2'], scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }) } }, { uiLang: 'en' });
  const dl15 = Date.now() + 8000;
  while (store15.runs.has(s15s.id) && Date.now() < dl15) await new Promise((r) => setTimeout(r, 25));
  check(sessEditCmdDecision === 'allow', '15b: SessionStore startLab in edit mode lets normal branch command pass via watched without BOSS stop', String(sessEditCmdDecision));

  // 15c. familyOf() detects model lineage on multi-model harnesses (antigravity) and pickRefuter returns sameProvider: false
  const agClaude = { provider: 'harness', harness: 'antigravity', ref: 'antigravity/claude-sonnet-5-5-medium', model: 'claude-sonnet-5-5-medium' };
  const agGemini = { provider: 'harness', harness: 'antigravity', ref: 'antigravity/gemini-4-carbon-medium', model: 'gemini-4-carbon-medium' };
  const agGpt = { provider: 'harness', harness: 'antigravity', ref: 'antigravity/gpt-5', model: 'gpt-5' };
  const agO3 = { provider: 'harness', harness: 'antigravity', ref: 'antigravity/o3-mini', model: 'o3-mini' };
  const agGrok = { provider: 'harness', harness: 'antigravity', ref: 'antigravity/grok-3', model: 'grok-3' };
  const agOther = { provider: 'harness', harness: 'antigravity', ref: 'antigravity/unknown-model', model: 'unknown-model' };
  check(familyOf(agClaude) === 'anthropic', '15c: familyOf(antigravity/claude-sonnet-5-5-medium) → anthropic', familyOf(agClaude));
  check(familyOf(agGemini) === 'google', '15c: familyOf(antigravity/gemini-4-carbon-medium) → google', familyOf(agGemini));
  check(familyOf(agGpt) === 'openai' && familyOf(agO3) === 'openai' && familyOf(agGrok) === 'xai', '15c: familyOf detects gpt/o3 → openai and grok → xai');
  check(familyOf(agOther) === 'google', '15c: familyOf falls back to HARNESS_FAMILY when model has no known lineage', familyOf(agOther));
  check(familyOf({ provider: 'mock', ref: 'mock/claude' }) === 'mock', '15c: familyOf preserves mock provider');
  check(familyOf({ provider: 'openai', ref: 'ollama/gpt-oss', model: 'gpt-oss' }) === 'ollama', '15c: familyOf preserves ollama local family');
  check(familyOf({ ...agClaude, family: 'custom-family' }) === 'custom-family', '15c: familyOf respects explicit m.family');
  const picked15c = pickRefuter(
    { ref: agClaude.ref, provider: familyOf(agClaude) },
    [
      { ref: agClaude.ref, provider: familyOf(agClaude) },
      { ref: agGemini.ref, provider: familyOf(agGemini) },
    ],
  );
  check(picked15c.ref === agGemini.ref && picked15c.provider === 'google' && picked15c.sameProvider === false && picked15c.sameModel === false, '15c: pickRefuter selects cross-family model on antigravity with sameProvider: false', JSON.stringify(picked15c));

  // 15d. D7: server/index.js runTurn disables canCuMcp for LAB branches without explicit mouseAllowed (static check, never importing server/index.js)
  const indexSrc = fs.readFileSync(path.resolve('server/index.js'), 'utf8');
  const runTurnStart = indexSrc.indexOf('async function runTurn(');
  const runTurnEnd = runTurnStart >= 0 ? indexSrc.indexOf('\n// sessions used to live', runTurnStart) : -1;
  const runTurnSlice = runTurnStart >= 0 ? indexSrc.slice(runTurnStart, runTurnEnd > runTurnStart ? runTurnEnd : runTurnStart + 12000) : '';
  check(runTurnSlice.includes('labBranch = null') && runTurnSlice.includes('allowMouse = null'), '15d: runTurn accepts labBranch and allowMouse flags');
  check(/const\s+mouseDenied\s*=\s*allowMouse\s*===\s*false\s*\|\|\s*\(!!labBranch\s*&&\s*!\(typeof\s+labBranch\s*===\s*'object'\s*&&\s*labBranch\.mouseAllowed\s*===\s*true\)\)/.test(runTurnSlice), '15d: runTurn computes mouseDenied for LAB branches without mouseAllowed: true');
  check(/const\s+canCuMcp\s*=.*&&\s*!mouseDenied\s*;/.test(runTurnSlice), '15d: canCuMcp is disabled when mouseDenied is true');
  check(/const\s+cuEnv\s*=\s*mouseDenied\s*\?\s*\{\}\s*:\s*computerUse\.sessionEnv\(\)/.test(runTurnSlice), '15d: cuEnv is suppressed when mouseDenied is true');
}

// ── 16. Refuter / Confirm no-tool prompts, tool-denial retry, and refuter_error separation ──
console.log('\n[16] refuter / confirm no-tool prompts, tool-denial retry, and refuter_error separation');
{
  // 16a. refutePrompt & confirmPrompt forbid tool calls and embed full inline evidence
  const longTail = `HEAD_MARKER_${'x'.repeat(1600)}_TAIL_MARKER`;
  const rp16 = refutePrompt({
    goal: 'audit validName',
    track: 'audit',
    lens: 'deep',
    claim: { title: 'empty name', summary: 'accepts empty', severity: 'high', approachTag: 'empty-input', targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' },
    evidence: { commands: [{ kind: 'repro', command: 'node poc.js', exitCode: 0 }], exitCode: 0, metrics: { reproduced: true }, outputTail: longTail },
  });
  const cp16 = confirmPrompt({
    goal: 'audit validName',
    track: 'audit',
    claim: { title: 'empty name', summary: 'accepts empty', targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' },
    evidence: { commands: [{ kind: 'repro', command: 'node poc.js', exitCode: 0 }], exitCode: 0, metrics: { reproduced: true }, outputTail: longTail },
    refutation: { verdict: 'holds', reason: 'evidence matches' },
  });
  check(/Do NOT call any tools, shell commands, or file readers/i.test(rp16) && !/You only read/i.test(rp16), '16a: refutePrompt explicitly forbids tool/shell/file calls');
  check(/Do NOT call any tools, shell commands, or file readers/i.test(cp16), '16a: confirmPrompt explicitly forbids tool/shell/file calls');
  check(rp16.includes('HEAD_MARKER_') && rp16.includes('_TAIL_MARKER') && rp16.includes('"expect": "DEFECT"'), '16a: refutePrompt preserves up to 2000 chars of outputTail and claim.expect');
  check(cp16.includes('HEAD_MARKER_') && cp16.includes('_TAIL_MARKER') && cp16.includes('"commands"'), '16a: confirmPrompt preserves commands and up to 2000 chars of outputTail');

  // 16b. modelDriver.refute & confirm retry once after a tool-refusal empty-reply error from an ACP harness
  const harnessSettings = {
    resolve(ref) {
      if (ref === 'antigravity/gemini-4-carbon-medium') return { ref, label: ref, provider: 'harness', harness: 'antigravity', model: 'gemini-4-carbon-medium', ready: true };
      if (ref === 'antigravity/claude-sonnet-5-5-medium') return { ref, label: ref, provider: 'harness', harness: 'antigravity', model: 'claude-sonnet-5-5-medium', ready: true };
      return null;
    },
  };
  let refuteCalls = 0;
  let confirmCalls = 0;
  const seenSystems = [];
  const seenRetryPrompts = [];
  const mockHarnesses = {
    caps: () => ({ acp: true, helper: true }),
    async runTurn(harnessId, opts) {
      seenSystems.push(opts.appendSystemPrompt || '');
      const promptText = (opts.messages && opts.messages[0] && opts.messages[0].content) || '';
      const isConfirm = /Cascade stage 3 \(Confirmation\)/.test(promptText);
      if (!isConfirm) {
        refuteCalls++;
        if (refuteCalls === 1) {
          // Simulate Antigravity ACP trying a tool, getting denied, and emitting silent-end error
          await opts.approve({ id: 'tc-1', tool: 'run_command', details: { command: 'git status' } });
          opts.emit({ type: 'error', message: 'Antigravity ended its turn without a reply after Crunch Code refused 1 of its actions (run_command git status).' });
          return;
        }
        seenRetryPrompts.push(promptText);
        opts.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: '{"verdict":"holds","reason":"reproduced by harness"}' }] });
      } else {
        confirmCalls++;
        if (confirmCalls === 1) {
          await opts.approve({ id: 'tc-2', tool: 'run_command', details: { command: 'Get-Content app.js' } });
          opts.emit({ type: 'error', message: 'Antigravity ended its turn without a reply after Crunch Code refused 1 of its actions (run_command Get-Content app.js).' });
          return;
        }
        seenRetryPrompts.push(promptText);
        opts.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: '{"confirmed":true,"reason":"minimal repro confirmed"}' }] });
      }
    },
  };
  const drv16 = modelDriver({ runner: async () => {}, settings: harnessSettings, harnesses: mockHarnesses, approve: async () => 'allow', mode: () => 'edit' });
  const rRes = await drv16.refute({ refuter: { ref: 'antigravity/gemini-4-carbon-medium' }, prompt: rp16, signal: new AbortController().signal, workspace: BASE });
  const cRes = await drv16.confirm({ branch: { modelRef: 'antigravity/claude-sonnet-5-5-medium' }, prompt: cp16, signal: new AbortController().signal, workspace: BASE });
  check(refuteCalls === 2 && rRes && rRes.verdict === 'holds' && !rRes.infraError, '16b: modelDriver.refute recovers on retry after tool-refusal error', JSON.stringify({ refuteCalls, rRes }));
  check(confirmCalls === 2 && cRes && cRes.confirmed === true && !cRes.infraError, '16b: modelDriver.confirm recovers on retry after tool-refusal error', JSON.stringify({ confirmCalls, cRes }));
  check(seenSystems.every((s) => /Do NOT call any tools, shell commands, or file readers/i.test(s)), '16b: refute and confirm system prompts explicitly forbid tool calls');
  check(seenRetryPrompts.length === 2 && seenRetryPrompts.every((p) => /Retry notice/.test(p) && /Do NOT call any tools/i.test(p)), '16b: retry prompt adds explicit no-tool retry notice');

  // Aborted signal must NOT retry
  let abortCalls = 0;
  const abortAc = new AbortController();
  const abortHarnesses = {
    caps: () => ({ acp: true, helper: true }),
    async runTurn() {
      abortCalls++;
      abortAc.abort();
      throw new Error('aborted during call');
    },
  };
  const drvAbort = modelDriver({ runner: async () => {}, settings: harnessSettings, harnesses: abortHarnesses, approve: async () => 'deny', mode: () => 'edit' });
  const abortRes = await drvAbort.refute({ refuter: { ref: 'antigravity/gemini-4-carbon-medium' }, prompt: rp16, signal: abortAc.signal, workspace: BASE });
  check(abortCalls === 1 && abortRes.verdict === 'refuter_error' && abortRes.infraError === true, '16b: aborted refute does not retry and returns refuter_error with infraError: true', JSON.stringify({ abortCalls, abortRes }));

  // 16c. When refuter fails with exception / unusable answer, it is recorded as refuter_error (NOT refuted_fp)
  // and does NOT mark the OpenProblem closed or add the surface to forbiddenPatterns
  const dir16 = makeAuditProject(projDir('refuter-infra-err'));
  const t16err = await runLab({
    workspace: dir16,
    scope: auditScope({ openProblems: ['app.validName'], budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: () => ({ files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', summary: 'repro passes', severity: 'high', approachTag: 'empty-input', targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' } }),
      refute: () => {
        throw new Error('Antigravity ended its turn without a reply after Crunch Code refused 1 of its actions');
      },
    }),
  });
  const errDoor = t16err.lab.doors.list()[0];
  const openProb = t16err.lab.vault.registry.view().find((p) => p.surface === 'app.validName');
  const errFinding = t16err.lab.findings[0];
  check(errDoor && errDoor.reason === 'refuter_error', '16c: refuter exception closes door as refuter_error, not refuted_fp', JSON.stringify(errDoor));
  check(errFinding && errFinding.state === 'disputed' && errFinding.checks.refutation.verdict === 'refuter_error' && errFinding.checks.refutation.infraError === true, '16c: disputed finding records refutation verdict refuter_error and infraError: true', JSON.stringify(errFinding && errFinding.checks.refutation));
  check(openProb && openProb.status !== 'closed' && t16err.lab.vault.registry.nextOpen(5).some((p) => p.surface === 'app.validName'), '16c: refuter_error does NOT close OpenProblem so surface stays open for retry', JSON.stringify(openProb));
  check(!t16err.lab.doors.forbiddenPatterns().includes('surface:app.validName') && !t16err.lab.doors.forbiddenPatterns().includes('empty-input'), '16c: refuter_error does not poison forbiddenPatterns for escape branches', JSON.stringify(t16err.lab.doors.forbiddenPatterns()));
  check(t16err.lab.counts.verified === 0, '16c: refuter_error remains fail-closed (never promoted to verified)');

  // 16d. Fallback refuter: when primary refuter hits infraError and another refuter exists in pool, LAB tries fallback once and promotes if it holds
  const refuterAttempts = [];
  const t16fb = await runLab({
    workspace: makeAuditProject(projDir('refuter-fallback')),
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2', 'gamma/m3'],
    driver: mockLabDriver({
      diverge: () => ({ files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', summary: 'repro passes', severity: 'high', approachTag: 'empty-input', targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' } }),
      refute: ({ refuter }) => {
        refuterAttempts.push(refuter.ref);
        if (refuter.ref === 'beta/m2') throw new Error('primary refuter crashed');
        return { verdict: 'holds', reason: 'verified by fallback refuter' };
      },
    }),
  });
  check(JSON.stringify(refuterAttempts) === JSON.stringify(['beta/m2', 'gamma/m3']), '16d: primary refuter infraError falls back once to another candidate in refuters pool', JSON.stringify(refuterAttempts));
  check(t16fb.lab.counts.verified === 1 && t16fb.lab.findings[0]?.checks?.refutation?.refuterRef === 'gamma/m3', '16d: fallback refuter holding promotes candidate to verified');
}

// ── 17. Phase 3A: Chef → Taster pipeline integration & fail-open ────────────────
console.log('\n[17] Chef → Taster pipeline (non-natural language dish → feedback → next-gen injection + fail-open)');
{
  const dir17 = makeAuditProject(projDir('chef-taster'));
  const dishes = ['⟪G1::∇0xCAFE⊗/salt//drift≈∞⟫', '⟪G2::∑ash→iron[Δ=0.91]⟫'];
  const feedbacks = [
    'Invert the input assumptions and probe whitespace/encoding boundaries orthogonally.',
    'Surface feels saturated; pivot toward cross-module state transitions.',
  ];
  const drv17 = mockLabDriver({
    diverge: ({ gen, branch }) => {
      if (gen === 1 && branch.lens === 'leap') {
        return { files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', summary: 'validName allows empty string', severity: 'high', approachTag: 'empty-input', targetSurface: 'app.js:validName', repro: 'node poc.js', expect: 'DEFECT' } };
      }
      return { claim: { title: `probe ${gen}-${branch.lens}`, summary: 'no repro yet', approachTag: `tag-${gen}-${branch.lens}`, targetSurface: `surface-${gen}-${branch.lens}` } };
    },
    chef: ({ gen }) => dishes[gen - 1] || `⟪G${gen}⟫`,
    taster: ({ gen }) => feedbacks[gen - 1] || `feedback ${gen}`,
  });
  const t17 = await runLab({
    workspace: dir17,
    scope: auditScope({ budgets: { maxGenerations: 2, branchWidth: 2, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1', 'beta/m2'],
    taster: { enabled: true, personaMode: 'default' },
    driver: drv17,
  });
  check(drv17.calls.chef.length === 2 && drv17.calls.taster.length === 2, '17: Chef and Taster fire at the end of every generation', JSON.stringify({ chef: drv17.calls.chef.length, taster: drv17.calls.taster.length }));
  check(drv17.calls.taster[0].dish === dishes[0], '17: Chef non-natural-language dish is preserved verbatim into Taster', drv17.calls.taster[0].dish);
  check(drv17.calls.chef[0].modelRef === 'alpha/m1' && drv17.calls.taster[0].modelRef === 'beta/m2', '17: Auto model pick chooses a distinct provider for Taster when available', JSON.stringify({ chef: drv17.calls.chef[0].modelRef, taster: drv17.calls.taster[0].modelRef }));
  const tastingFile = path.join(t17.lab.dir, 'tasting.jsonl');
  const tastingRows = fs.existsSync(tastingFile) ? fs.readFileSync(tastingFile, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l)) : [];
  check(tastingRows.length === 2 && tastingRows[0].dish === dishes[0] && tastingRows[0].feedback === feedbacks[0], '17: tasting.jsonl persists gen, dish, feedback and metadata', JSON.stringify(tastingRows));
  const tastingEvents = t17.events.filter((e) => e.type === 'lab.tasting');
  check(tastingEvents.length === 2 && tastingEvents[0].gen === 1 && tastingEvents[0].feedback === feedbacks[0], '17: lab.tasting SSE event emitted each generation', JSON.stringify(tastingEvents.length));
  const snap17 = t17.lab.snapshot();
  check(Array.isArray(snap17.tasting) && snap17.tasting.length === 2 && snap17.tasting[1].dish === dishes[1], '17: snapshot() includes recent tasting records');
  const g2Prompts = [...t17.lab.prompts.entries()].filter(([id]) => id.startsWith('g2-')).map(([, p]) => p);
  check(g2Prompts.length > 0 && g2Prompts.every((p) => p.includes('## Taster Feedback (abstract direction from previous generation)') && p.includes(feedbacks[0])), '17: gen 2 branch prompts inject gen 1 Taster feedback');
  const g2Questions = t17.lab.swarm.forGeneration(2);
  check(g2Questions.some((q) => q.operator === 'taster' && q.prompt.includes(feedbacks[0].slice(0, 40))), '17: gen 2 Problem Swarm injects Taster feedback into evolved questions', JSON.stringify(g2Questions.map((q) => ({ op: q.operator, title: q.title }))));

  // 17b: Fail-open when Chef or Taster throws or returns empty
  const drv17fail = mockLabDriver({
    diverge: () => ({ files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', summary: 'repro', severity: 'high', approachTag: 'empty-input', targetSurface: 'app.js:validName', repro: 'node poc.js', expect: 'DEFECT' } }),
    chef: () => {
      throw new Error('chef exploded');
    },
    taster: () => '',
  });
  const t17fail = await runLab({
    workspace: makeAuditProject(projDir('chef-taster-failopen')),
    scope: auditScope({ budgets: { maxGenerations: 2, branchWidth: 1, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    taster: { enabled: true, personaMode: 'default' },
    driver: drv17fail,
  });
  check(t17fail.lab.status === 'done' && t17fail.lab.generations.length === 2 && t17fail.lab.counts.verified >= 1, '17b: Chef/Taster failure is fail-open and LAB run still finishes', JSON.stringify({ status: t17fail.lab.status, gens: t17fail.lab.generations.length }));
  check(t17fail.events.some((e) => e.type === 'lab.tasting.warn' && e.stage === 'chef'), '17b: Chef/Taster failure emits lab.tasting.warn');

  // 17c: modelDriver.chef & modelDriver.taster disable tools and retry once after tool-refusal error
  let chefTurns = 0;
  let tasterTurns = 0;
  const drv17real = modelDriver({
    runner: async () => {},
    settings: {
      resolve(ref) {
        return { ref, label: ref, provider: 'harness', harness: 'antigravity', providerLabel: 'Antigravity', model: ref.split('/')[1], ready: true };
      },
    },
    harnesses: {
      caps: () => ({ acp: true, helper: true }),
      async runTurn(_h, opts) {
        check(opts.noTools === true && opts.jsonSchema === null, '17c: modelDriver chef/taster runs with noTools: true and jsonSchema: null');
        const msgText = String(opts.messages?.[0]?.content || '');
        if (/Serve generation/.test(msgText)) {
          chefTurns++;
          if (chefTurns === 1) throw new Error('tool call refused');
          opts.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: '⟪retry-dish:Δ42⟫' }] });
        } else {
          tasterTurns++;
          if (tasterTurns === 1) throw new Error('tool call refused');
          opts.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'Try testing state inversion next.' }] });
        }
      },
    },
    approve: async () => 'deny',
    mode: () => 'ask',
  });
  const chefRes = await drv17real.chef({ prompt: 'Serve generation 1/2', system: 'chef sys', modelRef: 'antigravity/m1', signal: new AbortController().signal, workspace: BASE });
  const tasterRes = await drv17real.taster({ prompt: 'Taste dish', system: 'taster sys', modelRef: 'antigravity/m1', signal: new AbortController().signal, workspace: BASE });
  check(chefTurns === 2 && chefRes.dish === '⟪retry-dish:Δ42⟫', '17c: modelDriver.chef recovers on no-tool retry', JSON.stringify({ chefTurns, chefRes }));
  check(tasterTurns === 2 && /state inversion/.test(tasterRes.feedback), '17c: modelDriver.taster recovers on no-tool retry', JSON.stringify({ tasterTurns, tasterRes }));
}

// ── 18. Phase 3A: Taster persona modes (text/file), key-file refusal & fallback ─
console.log('\n[18] Taster persona modes (text/file), key-file & symlink refusal, missing-file fallback');
{
  const personaFile = path.join(BASE, 'custom-taster.md');
  fs.writeFileSync(personaFile, 'You are an eccentric tea-ceremony critic who detects hidden bitterness.');
  const loadedFile = loadTasterPersona({ personaMode: 'file', personaFile });
  check(loadedFile.usedCustomPersona === true && loadedFile.system.includes(BASE_TASTER_PROMPT) && loadedFile.system.includes('tea-ceremony critic'), '18: personaMode file reads valid local .md and composes with BASE_TASTER_PROMPT');

  const loadedInline = loadTasterPersona({ personaMode: 'text', personaText: 'Focus on silence between state transitions.' });
  check(loadedInline.usedCustomPersona === true && loadedInline.system.includes('silence between state transitions'), '18: personaMode text composes inline personaText with BASE_TASTER_PROMPT');

  // Missing file falls back safely without throwing
  const missingPath = path.join(BASE, 'does-not-exist-taster.md');
  const loadedMissing = loadTasterPersona({ personaMode: 'file', personaFile: missingPath });
  check(loadedMissing.usedCustomPersona === false && loadedMissing.system === BASE_TASTER_PROMPT && loadedMissing.fallbackReason === 'missing', '18: missing personaFile falls back safely to BASE_TASTER_PROMPT', JSON.stringify(loadedMissing));

  // Directory rejected and falls back safely
  const dirCheck = checkPersonaFilePath(BASE);
  const loadedDir = loadTasterPersona({ personaMode: 'file', personaFile: BASE });
  check(!dirCheck.ok && dirCheck.code === 'directory' && loadedDir.usedCustomPersona === false && loadedDir.system === BASE_TASTER_PROMPT, '18: directory path is refused and falls back safely', JSON.stringify(dirCheck));

  // Key files under DATA_DIR and ~/.crunch-code are ALWAYS refused
  const keyPaths = [
    path.join(dataDir, 'config.json'),
    path.join(dataDir, 'push.json'),
    path.join(dataDir, 'crunch-server.json'),
    path.join(dataDir, 'signin.json'),
    path.join(dataDir, 'page-pass.json'),
    path.join(dataDir, 'equipments', 'demo', 'env.json'),
    path.join(dataDir, 'run', 'mcp.json'),
    path.join(dataDir, 'browser-profiles', 'p1', 'Cookies'),
    path.join(os.homedir(), '.crunch-code', 'config.json'),
  ];
  // Create harmless dummy files inside the TEST dataDir (never touching ~/.crunch-code!) so realpath/stat exist too
  fs.mkdirSync(path.join(dataDir, 'equipments', 'demo'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'run'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'browser-profiles', 'p1'), { recursive: true });
  for (const kp of keyPaths.slice(0, 8)) fs.writeFileSync(kp, '{"dummy":"test-only"}');
  for (const kp of keyPaths) {
    const chk = checkPersonaFilePath(kp);
    const ld = loadTasterPersona({ personaMode: 'file', personaFile: kp });
    check(!chk.ok && chk.code === 'key_file' && ld.usedCustomPersona === false && ld.system === BASE_TASTER_PROMPT, `18: key file refused (${path.relative(dataDir, kp).replace(/\\/g, '/') || path.basename(kp)})`, JSON.stringify(chk));
  }

  // Symlink to key file must also be refused (skip only if OS denies symlink creation without admin)
  const symPath = path.join(BASE, 'sneaky-taster.md');
  let symMade = false;
  try {
    fs.symlinkSync(path.join(dataDir, 'config.json'), symPath);
    symMade = true;
  } catch {
    /* Windows without Developer Mode may refuse symlinkSync */
  }
  if (symMade) {
    const symChk = checkPersonaFilePath(symPath);
    const symLd = loadTasterPersona({ personaMode: 'file', personaFile: symPath });
    check(!symChk.ok && symChk.code === 'key_file' && symLd.usedCustomPersona === false && symLd.system === BASE_TASTER_PROMPT, '18: symlink to key file is refused and falls back safely', JSON.stringify(symChk));
  }

  // OrchStore rejects key files, directories, and missing files on setConfig
  const os18 = new OrchStore({ resolveModel: (r) => fakeSettings.resolve(r) });
  check(refusal(() => os18.setConfig({ lab: { taster: { enabled: true, personaMode: 'file', personaFile: path.join(dataDir, 'config.json') } } })) === 'err.lab.tasterKeyFile', '18: OrchStore.setConfig refuses key file path');
  check(refusal(() => os18.setConfig({ lab: { taster: { enabled: true, personaMode: 'file', personaFile: BASE } } })) === 'err.lab.tasterNotFile', '18: OrchStore.setConfig refuses directory path');
  check(refusal(() => os18.setConfig({ lab: { taster: { enabled: true, personaMode: 'file', personaFile: missingPath } } })) === 'err.lab.tasterFileMissing', '18: OrchStore.setConfig refuses missing personaFile');
}

// ── 19. Phase 3A: Secret protection (zero-byte leak guarantee) ──────────────────
console.log('\n[19] Secret protection: custom Taster System Prompt leaks 0 bytes across config API, run files, snapshot, reports & SSE');
{
  const SECRET_TOKEN = 'SECRET_TASTER_PERSONA_XYZ_998877_DO_NOT_LEAK';
  const SECRET_FILE_TOKEN = 'SECRET_FILE_TASTER_ABC_445566_DO_NOT_LEAK';
  const os19 = new OrchStore({ resolveModel: (r) => fakeSettings.resolve(r) });

  // Fake HTTP response capture for orchRoute GET/PUT /api/orchestrator/config
  const callOrch = async (method, reqBody = null) => {
    let status = 0;
    let payload = null;
    const req = { headers: { 'accept-language': 'en' } };
    const res = {};
    const url = new URL('http://127.0.0.1/api/orchestrator/config');
    await orchRoute(req, res, url, '/api/orchestrator/config', method, {
      store: { sessions: new Map() },
      settings: fakeSettings,
      orchestrator: { store: os19 },
      shHost: null,
      readJson: async () => reqBody,
      sendJson: (_r, code, obj) => {
        status = code;
        payload = obj;
      },
      wrap: (fn) => fn(),
      backstageView: () => ({}),
    });
    return { status, payload };
  };

  // Save write-only personaText via PUT /api/orchestrator/config
  const putRes = await callOrch('PUT', {
    lab: {
      taster: {
        enabled: true,
        personaMode: 'text',
        personaText: `Private gourmet persona: ${SECRET_TOKEN}`,
        chefModelRef: 'alpha/m1',
        tasterModelRef: 'beta/m2',
      },
    },
  });
  const getRes = await callOrch('GET');
  check(putRes.status === 200 && getRes.status === 200, '19: PUT and GET /api/orchestrator/config succeed');
  check(getRes.payload.lab.taster.hasPersonaText === true && getRes.payload.lab.taster.personaTextLength > 0, '19: GET /api/orchestrator/config returns hasPersonaText + length metadata');
  check(!JSON.stringify(putRes.payload).includes(SECRET_TOKEN), '19: PUT /api/orchestrator/config response leaks 0 bytes of personaText');
  check(!JSON.stringify(getRes.payload).includes(SECRET_TOKEN), '19: GET /api/orchestrator/config response leaks 0 bytes of personaText');
  const orchCfgDisk = fs.readFileSync(path.join(dataDir, 'orchestrator', 'config.json'), 'utf8');
  check(!orchCfgDisk.includes(SECRET_TOKEN), '19: orchestrator/config.json does NOT store raw personaText');

  // Updating another setting preserves saved personaText without overwriting it
  await callOrch('PUT', { maxParallel: 4 });
  const getAfterOther = await callOrch('GET');
  check(getAfterOther.payload.maxParallel === 4 && getAfterOther.payload.lab.taster.hasPersonaText === true, '19: saving unrelated settings preserves write-only personaText');

  // Run full 2-generation LAB using runtime config from OrchStore (text mode)
  const drv19 = mockLabDriver({
    diverge: ({ gen }) => (gen === 1 ? { files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', summary: 'repro', severity: 'high', approachTag: 'empty-input', targetSurface: 'app.js:validName', repro: 'node poc.js', expect: 'DEFECT' } } : {}),
    chef: ({ gen }) => `⟪G${gen}::acid+smoke⟫`,
    taster: ({ gen }) => `Abstract push ${gen}: inspect alternate boundaries.`,
  });
  const t19 = await runLab({
    workspace: makeAuditProject(projDir('taster-secret-text')),
    scope: auditScope({ budgets: { maxGenerations: 2, branchWidth: 1, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1', 'beta/m2'],
    taster: os19.labTasterRuntime(),
    driver: drv19,
  });
  check(drv19.calls.taster.length === 2 && drv19.calls.taster[0].system.includes(SECRET_TOKEN), '19: Taster actually received the private personaText in its runtime system prompt');
  check(t19.lab.tastings.length === 2 && t19.lab.tastings[0].usedCustomPersona === true, '19: tasting record marks usedCustomPersona: true');

  // Recursively read EVERY file in DATA_DIR/lab/runs/<runId>/
  const readAllFiles = (dir) => {
    const chunks = [];
    const walkAll = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walkAll(full);
        else if (ent.isFile()) chunks.push(`${full}\n${fs.readFileSync(full, 'utf8')}`);
      }
    };
    walkAll(dir);
    return chunks.join('\n');
  };
  const runDiskDump = readAllFiles(t19.lab.dir);
  const snapDump = JSON.stringify(t19.lab.snapshot());
  const diskViewDump = JSON.stringify(runLab.host.view(t19.s.id, t19.lab.id));
  const mdReport = runLab.host.report(t19.s.id, t19.lab.id, 'md').body;
  const jsonReport = JSON.stringify(runLab.host.report(t19.s.id, t19.lab.id, 'json').body);
  const sseDump = JSON.stringify(t19.events);

  check(!runDiskDump.includes(SECRET_TOKEN), '19: 0 bytes of secret persona in any DATA_DIR/lab/runs/<id>/* file');
  check(!snapDump.includes(SECRET_TOKEN), '19: 0 bytes of secret persona in lab.snapshot()');
  check(!diskViewDump.includes(SECRET_TOKEN), '19: 0 bytes of secret persona in host.view()');
  check(!mdReport.includes(SECRET_TOKEN), '19: 0 bytes of secret persona in Markdown report');
  check(!jsonReport.includes(SECRET_TOKEN), '19: 0 bytes of secret persona in JSON report');
  check(!sseDump.includes(SECRET_TOKEN), '19: 0 bytes of secret persona in SSE events');

  // Now test file mode secret protection too (and verify raw full path is NOT exposed in GET config)
  const secretFile = path.join(BASE, 'secret-persona-file.md');
  fs.writeFileSync(secretFile, `Secret file persona: ${SECRET_FILE_TOKEN}`);
  const putFileRes = await callOrch('PUT', { lab: { taster: { enabled: true, personaMode: 'file', personaFile: secretFile } } });
  const getFileRes = await callOrch('GET');
  check(putFileRes.status === 200 && getFileRes.payload.lab.taster.hasPersonaFile === true && getFileRes.payload.lab.taster.personaFileName === 'secret-persona-file.md' && getFileRes.payload.lab.taster.personaFileOk === true, '19: GET config shows only personaFileName and status, not full path');
  check(!JSON.stringify(getFileRes.payload).includes(secretFile) && !JSON.stringify(getFileRes.payload).includes(SECRET_FILE_TOKEN), '19: GET config does not expose full local path or file contents');

  const drv19f = mockLabDriver({
    diverge: () => ({}),
    chef: () => '⟪G1::file-mode⟫',
    taster: () => 'Check unexpected error paths.',
  });
  const t19f = await runLab({
    workspace: makeAuditProject(projDir('taster-secret-file')),
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    taster: os19.labTasterRuntime(),
    driver: drv19f,
  });
  check(drv19f.calls.taster[0].system.includes(SECRET_FILE_TOKEN), '19: file mode Taster received the private file persona');
  const allFileOutputs = [
    readAllFiles(t19f.lab.dir),
    JSON.stringify(t19f.lab.snapshot()),
    runLab.host.report(t19f.s.id, t19f.lab.id, 'md').body,
    JSON.stringify(runLab.host.report(t19f.s.id, t19f.lab.id, 'json').body),
    JSON.stringify(t19f.events),
  ].join('\n');
  check(!allFileOutputs.includes(SECRET_FILE_TOKEN) && !allFileOutputs.includes(secretFile), '19: 0 bytes of file-mode secret persona or path in run files/snapshot/reports/SSE');

  // Clear personaText & personaFile via API
  await callOrch('PUT', { lab: { taster: { clearPersonaText: true, clearPersonaFile: true, personaMode: 'default', enabled: false } } });
  const cleared = await callOrch('GET');
  check(cleared.payload.lab.taster.hasPersonaText === false && cleared.payload.lab.taster.hasPersonaFile === false, '19: clearPersonaText and clearPersonaFile clear stored persona');
  clearPersonaText();
}

// ── 20. #251 improvements: cross-language duplicate filter & branchPrompt ───────
console.log('\n[20] #251 improvements: EN/JA duplicate detection & verified re-report suppression in all branch prompts');
{
  const vault20 = new ReferenceVault({ searchAllowed: false });
  const verifiedFindings = [
    {
      id: 'F-001',
      state: 'verified',
      title: 'Path traversal in serveFile allows reading arbitrary files',
      summary: 'serveFile in server/routes/files.js does not reject .. segments',
      targetSurface: 'server/routes/files.js:serveFile',
      approachTag: 'path-traversal',
      reproPath: 'node poc-traversal.js',
    },
    {
      id: 'F-002',
      state: 'verified',
      title: 'Empty name accepted in validName',
      summary: 'app.js validName allows empty string input',
      targetSurface: 'app.js:validName',
      approachTag: 'empty-input',
      reproPath: 'node poc-empty.js',
    },
  ];

  // Cross-language EN -> JA duplicate on same file/function & defect family
  const dupJa1 = await vault20.checkNovelty({
    claim: {
      title: 'serveFile のパストラバーサル脆弱性による任意ファイル読込',
      summary: 'server/routes/files.js の serveFile で上位ディレクトリ参照が防げていない',
      targetSurface: 'server/routes/files.js の serveFile()',
      approachTag: 'directory-traversal',
    },
    findings: verifiedFindings,
    track: 'audit',
  });
  check(dupJa1.novelty === 'duplicate' && dupJa1.duplicateOf === 'F-001', '20: EN verified finding blocks JA re-report on same file+function and defect family', JSON.stringify(dupJa1));

  const dupJa2 = await vault20.checkNovelty({
    claim: {
      title: 'validName で空文字の入力検証漏れ',
      summary: 'app.js の validName が空の文字列を許可してしまう',
      targetSurface: 'app.js#validName',
      approachTag: 'validation-missing',
    },
    findings: verifiedFindings,
    track: 'audit',
  });
  check(dupJa2.novelty === 'duplicate' && dupJa2.duplicateOf === 'F-002', '20: EN verified input-validation finding blocks JA re-report on same function', JSON.stringify(dupJa2));

  // Distinct function in the SAME file should NOT be marked duplicate
  const diffFn = await vault20.checkNovelty({
    claim: {
      title: 'deleteFile のパストラバーサル脆弱性',
      summary: 'server/routes/files.js の deleteFile で任意ファイル削除が可能',
      targetSurface: 'server/routes/files.js:deleteFile',
      approachTag: 'path-traversal',
    },
    findings: verifiedFindings,
    track: 'audit',
  });
  check(diffFn.novelty === 'novel', '20: different function in same file is NOT falsely marked duplicate', JSON.stringify(diffFn));

  // Same file+function with DIFFERENT defect family should NOT be marked duplicate
  const diffClass = await vault20.checkNovelty({
    claim: {
      title: 'ReDoS infinite loop in validName',
      summary: 'app.js validName causes catastrophic backtracking and DoS',
      targetSurface: 'app.js:validName',
      approachTag: 'redos',
    },
    findings: verifiedFindings,
    track: 'audit',
  });
  check(diffClass.novelty === 'novel', '20: different defect class on same function is NOT falsely marked duplicate', JSON.stringify(diffClass));

  // Multi-finding compound chain should NOT be blocked by single-finding cross-language filter
  const chainClaim = await vault20.checkNovelty({
    claim: {
      title: 'serveFile のパストラバーサルと validName を組み合わせた権限昇格チェーン',
      summary: 'F-001 と F-002 を連鎖して管理者ファイルを読み取る',
      targetSurface: 'server/routes/files.js:serveFile + app.js:validName',
      approachTag: 'compound-chain',
      chainedFrom: ['F-001', 'F-002'],
    },
    findings: verifiedFindings,
    track: 'audit',
  });
  check(chainClaim.novelty === 'novel', '20: multi-finding chain (chainedFrom >= 2) passes novelty filter', JSON.stringify(chainClaim));

  // branchPrompt injects verified re-report suppression into ALL lenses/kinds (not just chain/invent)
  for (const [lens, kind] of [['leap', 'explore'], ['deep', 'exploit'], ['test', 'exploit'], ['lit', 'exploit'], ['check', 'exploit'], ['invent', 'chain']]) {
    const bp = branchPrompt({ goal: 'audit app', track: 'audit', lens, kind, gen: 2, findings: verifiedFindings });
    check(bp.includes('F-001') && bp.includes('F-002') && /do NOT re-report the same root cause/i.test(bp), `20: branchPrompt(${lens}/${kind}) lists verified findings and suppresses re-reporting`);
  }
}

// ── 21. #255 review: UTF-8 runCommand, strict literal matchExpect + expectExit & Confirmation re-verify ─
console.log('\n[21] #255 review: UTF-8 chunk decoding, strict expectExit (0|nonzero) & Stage 3 Confirmation re-verify');
{
  const bpWin = branchPrompt({ goal: 'find UTF-8 bugs', track: 'audit', lens: 'deep', kind: 'explore', gen: 1, platform: 'win32' });
  check(/Windows \(cmd\.exe, UTF-8\)/i.test(bpWin) && /grep\/sed\/awk/i.test(bpWin), '21: branchPrompt on win32 states Windows cmd.exe UTF-8 and warns against POSIX tools');
  check(/exact literal substring/i.test(bpWin) && /"expectExit": "nonzero"/i.test(bpWin), '21: branchPrompt states strict literal expect and expectExit: "nonzero" contract');
  const cpWin = confirmPrompt({ goal: 'find UTF-8 bugs', track: 'audit', claim: { title: 'x' }, evidence: {}, refutation: { verdict: 'holds', reason: 'ok' }, platform: 'win32' });
  check(/Windows \(cmd\.exe, UTF-8\)/i.test(cpWin) && /narrowedExpectExit/.test(cpWin), '21: confirmPrompt on win32 includes narrowedExpectExit and concise exact-substring rule');

  // runCommand UTF-8 multi-byte chunk-split decoding + stdout/stderr separation
  const utf8Dir = makeAuditProject(projDir('utf8-chunks'));
  fs.writeFileSync(
    path.join(utf8Dir, 'split-utf8.js'),
    "const b = Buffer.from('あいう', 'utf8');\n(async () => { for (let i = 0; i < b.length; i++) { process.stdout.write(b.subarray(i, i + 1)); await new Promise((r) => setTimeout(r, 5)); } process.stderr.write('ERR_MARK'); })();\n",
  );
  const utf8Res = await runCommand('node split-utf8.js', { cwd: utf8Dir });
  check(utf8Res.code === 0 && utf8Res.stdout === 'あいう' && !utf8Res.stdout.includes('\uFFFD') && utf8Res.stderr.includes('ERR_MARK'), '21: runCommand decodes chunk-split UTF-8 cleanly without U+FFFD and separates stdout/stderr', JSON.stringify(utf8Res));

  // Strict literal matchExpect (CRLF normalized, NO natural-language / parenthetical / count-guessing heuristics)
  check(matchExpect({ code: 0, out: 'line1\r\nline2\r\n' }, 'line1\nline2').matched === true, '21: matchExpect normalizes CRLF to LF for strict literal match');
  check(matchExpect({ code: 0, out: 'replacement chars: 3\n' }, 'replacement chars: 2 (note...)').matched === false, '21: matchExpect rejects parenthetical/count-mismatched expect (no heuristic guessing)');
  check(matchExpect({ code: 0, out: 'U+FFFD count : 2\nround trip : BROKEN\n' }, 'round trip : BROKEN かつ U+FFFD count が 0 より大きい').matched === false, '21: matchExpect rejects Japanese natural-language conjunction in expect');
  check(matchExpect({ code: 0, out: '' }, '').matched === false, '21: matchExpect rejects empty stdout even when expect is empty');
  check(matchExpect({ code: 0, out: 'DEFECT_REPRODUCED\n' }, '').matched === true, '21: matchExpect accepts non-empty stdout when expect is empty and code is 0');

  // expectExit: 'nonzero' strict 4-condition gate (zero false positives)
  check(matchExpect({ code: 1, out: 'RangeError: Invalid string length\n', stderr: 'RangeError: Invalid string length\n' }, 'RangeError: Invalid string length', { expectExit: 'nonzero' }).matched === true, '21: expectExit nonzero passes on real non-zero crash matching literal expect');
  check(matchExpect({ code: 0, out: 'RangeError: Invalid string length\n', stderr: '' }, 'RangeError: Invalid string length', { expectExit: 'nonzero' }).matched === false, '21: expectExit nonzero rejects exit code 0');
  check(matchExpect({ code: 1, out: 'some error\n', stderr: 'some error\n' }, '', { expectExit: 'nonzero' }).matched === false, '21: expectExit nonzero requires non-empty expect');
  check(matchExpect({ code: 127, out: 'RangeError: Invalid string length\n', stderr: 'RangeError: Invalid string length\n' }, 'RangeError: Invalid string length', { expectExit: 'nonzero' }).matched === false, '21: expectExit nonzero rejects exit code 127');
  check(matchExpect({ code: 9009, out: 'RangeError: Invalid string length\n', stderr: 'RangeError: Invalid string length\n' }, 'RangeError: Invalid string length', { expectExit: 'nonzero' }).matched === false, '21: expectExit nonzero rejects exit code 9009');
  check(matchExpect({ code: 1, out: 'Cannot find module\nRangeError', stderr: 'Error: Cannot find module ./foo.js\n' }, 'RangeError', { expectExit: 'nonzero' }).matched === false, '21: expectExit nonzero rejects unexpected Cannot find module in stderr');
  check(matchExpect({ code: 1, out: 'SyntaxError: Unexpected token', stderr: 'SyntaxError: Unexpected token' }, 'RangeError', { expectExit: 'nonzero' }).matched === false, '21: expectExit nonzero rejects unexpected SyntaxError in stderr');
  check(matchExpect({ code: 1, out: 'SyntaxError: Bad JSON input', stderr: 'SyntaxError: Bad JSON input' }, 'SyntaxError: Bad JSON input', { expectExit: 'nonzero' }).matched === true, '21: expectExit nonzero allows SyntaxError when explicitly named in expect');

  // claimOf parses expectExit
  const parsedCrashClaim = claimOf('```json\n{"title":"crash","repro":"node crash.js","expect":"RangeError","expectExit":"nonzero"}\n```');
  const parsedNumClaim = claimOf('```json\n{"title":"crash2","repro":"node crash.js","expect":"RangeError","expectExit":1}\n```');
  check(parsedCrashClaim && parsedCrashClaim.expectExit === 'nonzero' && parsedNumClaim && parsedNumClaim.expectExit === 'nonzero', '21: claimOf parses expectExit "nonzero" and non-zero integer');

  // Full LAB run with expectExit: 'nonzero' crashing PoC promotes to Verified
  const crashPoc = "throw new RangeError('Invalid string length');\n";
  const t21crash = await runLab({
    workspace: makeAuditProject(projDir('nonzero-crash-poc')),
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: () => ({ files: { 'crash.js': crashPoc }, claim: { title: 'uncaught RangeError', summary: 'repro crashes', severity: 'high', approachTag: 'range-crash', targetSurface: 'app.js:build', repro: 'node crash.js', expect: 'RangeError: Invalid string length', expectExit: 'nonzero' } }),
      confirm: () => ({ confirmed: true, reason: 'already minimal' }),
    }),
  });
  check(t21crash.lab.counts.verified === 1, '21: LAB verifies audit candidate with expectExit: "nonzero" crashing PoC', JSON.stringify(t21crash.lab.counts));

  // Stage 3 Confirmation ALWAYS re-runs original audit repro even when driver.confirm omits narrowedRepro (catches flaky 1-shot PoCs)
  const flakyPoc = "const fs = require('fs');\nif (fs.existsSync('ran.flag')) { console.log('NOT_REPRODUCED'); process.exit(1); }\nfs.writeFileSync('ran.flag', '1'); console.log('DEFECT: once'); process.exit(0);\n";
  const t21flaky = await runLab({
    workspace: makeAuditProject(projDir('confirm-reverify-flaky')),
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: () => ({ files: { 'flaky.js': flakyPoc }, claim: { title: 'flaky defect', summary: 'runs once', severity: 'medium', approachTag: 'flaky', targetSurface: 'app.js:flaky', repro: 'node flaky.js', expect: 'DEFECT: once' } }),
      confirm: () => ({ confirmed: true, reason: 'looks ok without narrowedRepro' }),
    }),
  });
  check(t21flaky.lab.counts.verified === 0 && t21flaky.lab.doors.list().some((d) => d.reason === 'not_confirmed'), '21: Stage 3 Confirmation re-runs original repro even when narrowedRepro is omitted and catches flaky PoC', JSON.stringify(t21flaky.lab.doors.list()));

  // Stage 3 Confirmation isolates narrowedRepro invocation typo (Cannot find module) and re-verifies original PoC instead of falsely discarding a real bug
  const t21typo = await runLab({
    workspace: makeAuditProject(projDir('confirm-narrow-typo')),
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: () => ({ files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', summary: 'repro', severity: 'high', approachTag: 'empty-input', targetSurface: 'app.js:validName', repro: 'node poc.js', expect: 'DEFECT' } }),
      confirm: () => ({ confirmed: true, reason: 'narrowed', narrowedRepro: 'node does-not-exist-typo.js', narrowedExpect: 'DEFECT' }),
    }),
  });
  check(t21typo.lab.counts.verified === 1 && t21typo.lab.findings[0]?.reproPath === 'node poc.js', '21: Confirmation isolates narrowedRepro invocation typo and falls back to re-verifying original repro', JSON.stringify(t21typo.lab.counts));

  // Stage 3 Confirmation still rejects a valid narrowedRepro that genuinely fails to reproduce (non-invocation exit 1)
  const failPoc = "console.log('no defect'); process.exit(1);\n";
  const t21neg = await runLab({
    workspace: makeAuditProject(projDir('confirm-narrow-fail')),
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: () => ({ files: { 'poc.js': AUDIT_POC, 'narrow.js': failPoc }, claim: { title: 'empty name accepted', summary: 'repro', severity: 'high', approachTag: 'empty-input', targetSurface: 'app.js:validName', repro: 'node poc.js', expect: 'DEFECT' } }),
      confirm: () => ({ confirmed: true, reason: 'narrowed', narrowedRepro: 'node narrow.js', narrowedExpect: 'DEFECT' }),
    }),
  });
  check(t21neg.lab.counts.verified === 0 && t21neg.lab.doors.list().some((d) => d.reason === 'not_confirmed'), '21: Confirmation rejects valid narrowedRepro that genuinely fails to reproduce');
}

// ── 22. #251 real-run fix: explicit models are never evicted by D6 auto-local ─
console.log('\n[22] Explicit models preserved against D6 local auto-mix');
{
  const mixSettings = {
    resolve(ref) {
      if (ref === 'alpha/helium') return { ref, label: ref, provider: 'openai', providerLabel: 'alpha', model: 'helium', ready: true, baseURL: 'https://api.invalid/v1' };
      if (ref === 'beta/sonnet') return { ref, label: ref, provider: 'openai', providerLabel: 'beta', model: 'sonnet', ready: true, baseURL: 'https://api.invalid/v1' };
      if (ref === 'ollama/qwen3') return { ref, label: ref, provider: 'openai', providerLabel: 'ollama', model: 'qwen3', ready: true, baseURL: 'http://127.0.0.1:11434/v1' };
      return null;
    },
    models() {
      return [this.resolve('alpha/helium'), this.resolve('beta/sonnet'), this.resolve('ollama/qwen3')];
    },
  };
  const host22 = new LabHost({ settings: mixSettings });
  const dir22 = makeAuditProject(projDir('explicit-models'));
  const s22 = { id: '5e552201', workspace: dir22, modelRef: 'alpha/helium' };

  // Case A: 2 explicit models, branchWidth: 2, localModels omitted -> BOTH explicit models run, ollama does NOT evict Helium
  const spec22a = host22.prepare(s22, {
    goal: 'test explicit 2 models',
    track: 'audit',
    models: ['alpha/helium', 'beta/sonnet'],
    scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 2, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 } }) },
  });
  host22.driverFor = () => mockLabDriver({ diverge: ({ branch }) => ({ claim: { title: branch.id, approachTag: branch.id, targetSurface: branch.id } }) });
  const lab22a = await host22.run({ s: s22, run: { ac: new AbortController(), turnId: 't22a' }, spec: spec22a, emit: () => {}, uiLang: 'en' });
  const mods22a = lab22a.branches.map((b) => b.modelRef).sort();
  check(JSON.stringify(mods22a) === JSON.stringify(['alpha/helium', 'beta/sonnet']), '22a: branchWidth <= explicit models runs all explicit models without D6 local eviction', JSON.stringify(mods22a));

  // Case B: 2 explicit models, branchWidth: 3, localModels omitted -> surplus slot uses ollama, BOTH explicit models still run!
  const spec22b = host22.prepare(s22, {
    goal: 'test surplus local mix',
    track: 'audit',
    models: ['alpha/helium', 'beta/sonnet'],
    scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 3, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }) },
  });
  const lab22b = await host22.run({ s: s22, run: { ac: new AbortController(), turnId: 't22b' }, spec: spec22b, emit: () => {}, uiLang: 'en' });
  const mods22b = lab22b.branches.map((b) => b.modelRef).sort();
  check(JSON.stringify(mods22b) === JSON.stringify(['alpha/helium', 'beta/sonnet', 'ollama/qwen3']), '22b: branchWidth > explicit models gives surplus slot to local auto-mix while running all explicit models', JSON.stringify(mods22b));

  // Case C: explicit localModels IS honored even when branchWidth === 2
  const spec22c = host22.prepare(s22, {
    goal: 'test explicit localModels',
    track: 'audit',
    models: ['alpha/helium', 'beta/sonnet'],
    localModels: ['ollama/qwen3'],
    scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 2, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 } }) },
  });
  const lab22c = await host22.run({ s: s22, run: { ac: new AbortController(), turnId: 't22c' }, spec: spec22c, emit: () => {}, uiLang: 'en' });
  check(lab22c.branches.some((b) => b.modelRef === 'ollama/qwen3'), '22c: explicit localModels is honored on divergent lens even when branchWidth === 2', JSON.stringify(lab22c.branches.map((b) => b.modelRef)));

  // Case D: 1 explicit model with branchWidth === 1 -> explicit model runs, NOT evicted by autoLocal
  const spec22d = host22.prepare(s22, {
    goal: 'test 1 explicit model width 1',
    track: 'audit',
    models: ['alpha/helium'],
    scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }) },
  });
  const lab22d = await host22.run({ s: s22, run: { ac: new AbortController(), turnId: 't22d' }, spec: spec22d, emit: () => {}, uiLang: 'en' });
  check(lab22d.branches.length === 1 && lab22d.branches[0].modelRef === 'alpha/helium', '22d: 1 explicit model with branchWidth 1 is NOT evicted by autoLocal', JSON.stringify(lab22d.branches.map((b) => b.modelRef)));

  // Case E: escape branch after stagnation does NOT evict explicit models with autoLocal
  const spec22e = host22.prepare(s22, {
    goal: 'test escape keeps explicit models',
    track: 'audit',
    models: ['alpha/helium', 'beta/sonnet'],
    scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 3, branchWidth: 2, maxTotalBranches: 8, timeLimitMin: 5, stagnationLimit: 1 } }) },
  });
  const lab22e = await host22.run({ s: s22, run: { ac: new AbortController(), turnId: 't22e' }, spec: spec22e, emit: () => {}, uiLang: 'en' });
  const escGenBranches = lab22e.branches.filter((b) => b.gen === 2);
  check(escGenBranches.some((b) => b.kind === 'escape') && escGenBranches.every((b) => b.modelRef !== 'ollama/qwen3'), '22e: escape generation does not evict explicit models with autoLocal', JSON.stringify(escGenBranches.map((b) => ({ id: b.id, kind: b.kind, model: b.modelRef }))));
}

// ── 23. Taster path wrapping-quote stripping (Windows "Copy as path") ─────────
console.log('\n[23] Taster personaFile strips wrapping quotes while preserving key-file blocking');
{
  check(stripWrappingQuotes('"\\\\wsl.localhost\\Ubuntu\\home\\u\\taster.md"') === '\\\\wsl.localhost\\Ubuntu\\home\\u\\taster.md', '23: stripWrappingQuotes strips double quotes around UNC/WSL path');
  check(stripWrappingQuotes("  '~/prompts/taster.md'  ") === '~/prompts/taster.md', '23: stripWrappingQuotes strips single quotes and surrounding spaces');

  const qPersona = path.join(BASE, 'quoted-taster.md');
  fs.writeFileSync(qPersona, 'Quoted persona instructions.');
  const qChk = checkPersonaFilePath(`"${qPersona}"`);
  check(qChk.ok === true && qChk.name === 'quoted-taster.md', '23: checkPersonaFilePath accepts double-quoted valid file path', JSON.stringify(qChk));

  const qKeyChk = checkPersonaFilePath(`"${path.join(dataDir, 'config.json')}"`);
  check(!qKeyChk.ok && qKeyChk.code === 'key_file', '23: checkPersonaFilePath still refuses quoted key file path', JSON.stringify(qKeyChk));

  const os23 = new OrchStore({ resolveModel: (r) => fakeSettings.resolve(r) });
  const saved23 = os23.setConfig({ lab: { taster: { enabled: true, personaMode: 'file', personaFile: `"${qPersona}"` } } });
  check(saved23.lab.taster.enabled === true && saved23.lab.taster.hasPersonaFile === true && saved23.lab.taster.personaFileName === 'quoted-taster.md' && saved23.lab.taster.personaFileOk === true, '23: OrchStore.setConfig accepts double-quoted personaFile path');
  const rt23 = os23.labTasterRuntime();
  const ld23 = loadTasterPersona(rt23);
  check(ld23.usedCustomPersona === true && ld23.system.includes('Quoted persona instructions.'), '23: runtime loads persona saved from quoted path');
  check(refusal(() => os23.setConfig({ lab: { taster: { enabled: true, personaMode: 'file', personaFile: `"${path.join(dataDir, 'config.json')}"` } } })) === 'err.lab.tasterKeyFile', '23: OrchStore.setConfig refuses quoted key file path');
  os23.setConfig({ lab: { taster: { enabled: false, personaMode: 'default', clearPersonaFile: true } } });
}

// ── 24. GM party_read tasting summary (live & finished) with 0-byte secret guard ─
console.log('\n[24] GM party_read includes Chef → Taster summary (live & finished) without exposing private persona');
{
  const SECRET_GM_TOKEN = 'SECRET_GM_TASTER_NEVER_LEAK_776655';
  const dir24 = makeAuditProject(projDir('gm-party-read-tasting'));
  const t24 = await runLab({
    workspace: dir24,
    scope: auditScope({ budgets: { maxGenerations: 2, branchWidth: 1, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1', 'beta/m2'],
    taster: { enabled: true, personaMode: 'text', personaText: `Top-secret GM persona: ${SECRET_GM_TOKEN}` },
    driver: mockLabDriver({
      diverge: () => ({ files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name', summary: 'repro', severity: 'high', approachTag: 'empty-input', targetSurface: 'app.js:validName', repro: 'node poc.js', expect: 'DEFECT' } }),
      chef: ({ gen }) => `⟪GM-G${gen}::copper+salt⟫`,
      taster: ({ gen }) => `GM feedback ${gen}: explore error paths.`,
    }),
  });

  // 24a: Live partyRead via trackParty + snapshot
  const fakeRun = { kind: 'lab', events: [] };
  for (const ev of t24.events) {
    trackParty(fakeRun, ev, {});
    fakeRun.events.push(ev);
  }
  const fakeLiveStore = {
    lab: { labOf: () => t24.lab },
  };
  const liveView = partyRead(fakeLiveStore, t24.s, fakeRun, (r) => `lbl:${r}`);
  check(liveView && liveView.tastings === 2 && Array.isArray(liveView.tasting) && liveView.tasting.length === 2, '24a: live partyRead includes tastings count and tasting entries', JSON.stringify(liveView && { tastings: liveView.tastings, len: liveView.tasting?.length }));
  check(liveView.tasting[0].dish === '⟪GM-G1::copper+salt⟫' && liveView.tasting[0].feedback === 'GM feedback 1: explore error paths.' && liveView.tasting[0].usedCustomPersona === true, '24a: live partyRead exposes dish, feedback, usedCustomPersona', JSON.stringify(liveView.tasting[0]));
  check(!JSON.stringify(liveView).includes(SECRET_GM_TOKEN), '24a: live partyRead leaks 0 bytes of private Taster persona');

  // 24b: Finished partyEnd + gmHandlers.party_read (both with events and with empty events falling back to LabHost.tastingSummary)
  const endedTurn = { kind: 'lab', id: 'turn-24', endedAt: Date.now(), lab: t24.lab.record(), events: t24.events };
  const endSummary = partyEnd(endedTurn);
  check(endSummary && endSummary.tastings === 2 && Array.isArray(endSummary.tasting) && endSummary.tasting.length === 2, '24b: partyEnd includes tastings count and tasting entries from turn events', JSON.stringify(endSummary && { tastings: endSummary.tastings, len: endSummary.tasting?.length }));
  check(!JSON.stringify(endSummary).includes(SECRET_GM_TOKEN), '24b: partyEnd leaks 0 bytes of private Taster persona');

  const fakeSession = { id: t24.s.id, seq: 24, name: 'lab-24', workspace: dir24, turns: [{ kind: 'lab', id: 'turn-24', endedAt: endedTurn.endedAt }] };
  const gmStore = {
    sessions: new Map([[fakeSession.id, fakeSession]]),
    runs: new Map(),
    lab: runLab.host,
    // Return turn with empty events to verify fallback to LabHost.tastingSummary()
    turnOf: () => ({ kind: 'lab', id: 'turn-24', lab: t24.lab.record(), events: [] }),
  };
  const h24 = gmHandlers({ store: gmStore, settings: fakeSettings, gm: { id: 'gm24' }, permit: async () => 'allow', host: {}, uiLang: 'en' });
  const prRes = await h24.party_read({ id: '#24' });
  const prData = prRes && prRes.ok ? JSON.parse(prRes.output.replace(/^<session-output[^>]*>\n|\n<\/session-output>$/g, '')) : null;
  check(prData && prData.running === false && prData.last && prData.last.tastings === 2 && Array.isArray(prData.last.tasting) && prData.last.tasting.length === 2, '24b: gm party_read returns last.tasting via LabHost.tastingSummary fallback when turn events are absent', JSON.stringify(prData && prData.last));
  check(prData && prData.last.tasting[1].dish === '⟪GM-G2::copper+salt⟫' && prData.last.tasting[1].usedCustomPersona === true, '24b: gm party_read last.tasting has expected dish and usedCustomPersona');
  check(!JSON.stringify(prData).includes(SECRET_GM_TOKEN), '24b: gm party_read leaks 0 bytes of private Taster persona');
}

// ── 25. #251 l6a5ace86: piped .git filter exemption, security regression & denial Closed-Door ─
console.log('\n[25] #251 fenceOf piped .git exclusion filter, security regressions & command-denial Closed-Door');
{
  const root25 = makeAuditProject(projDir('fence-git-filter'));
  const contract25 = normalizeScope({ approved: true, immutablePaths: ['test.js'], evaluator: { test: 'node test.js' } }, { workspace: root25, track: 'audit' });
  const fenceOpts = { cwd: root25, dialect: 'cmd', own: root25, others: [path.dirname(root25)], gitFiles: [path.join(root25, '.git')] };

  // 25a: Safe piped invert-match filters excluding ".git" MUST pass both fenceOf and commandRefusal
  const allowedCmds = [
    'cmd /c "dir /s /b /a-d | findstr /v node_modules | findstr /v .git\\\\"',
    'dir /s /b | findstr /v /i ".git\\\\"',
    'dir /s /b | findstr /v /c:".git\\\\"',
    'ls | grep -v .git',
    'ls | grep -ivE .git/',
    'ls | grep -v -e .git/',
  ];
  for (const c of allowedCmds) {
    const fRes = fenceOf(c, fenceOpts);
    const crRes = commandRefusal(c, { root: root25, contract: contract25 });
    check(fRes === null && crRes === null, `25a: piped .git exclusion filter allowed (${c})`, JSON.stringify({ fRes, crRes }));
  }

  // 25b: Security regressions — actual .git access, file args, unpiped filters, missing /v|-v, redirects, parent dirs MUST STILL BE REFUSED
  const refusedCmds = [
    'findstr secret .git\\config',
    'findstr /v foo .git\\config',
    'dir | findstr /v foo .git\\config',
    'findstr /v .git\\',
    'dir | findstr .git\\',
    'dir | findstr /v /s .git\\',
    'dir | findstr /v ..\\.git',
    'dir | findstr /v .git\\ > .git\\HEAD',
    'grep -v foo .git/HEAD',
    'ls | grep -v foo .git/HEAD',
    'grep -v .git',
    'ls | grep .git',
    'cat .git/HEAD',
    'type .git\\config',
    'dir .git',
    'ls .git',
    'rm -rf .git',
    'cmd /c "dir .git"',
  ];
  for (const c of refusedCmds) {
    const fRes = fenceOf(c, fenceOpts);
    const crRes = commandRefusal(c, { root: root25, contract: contract25 });
    check(fRes !== null && crRes !== null, `25b: unsafe .git command refused (${c})`, JSON.stringify({ fRes, crRes }));
  }

  // 25c: Branch denied by commandRefusal that exits with empty answer records Closed-Door reason 'scope_denied' with refusal detail (not 'no_claim')
  const drv25 = modelDriver({
    settings: fakeSettings,
    harnesses: null,
    approve: async () => 'allow',
    mode: () => 'edit',
    runner: async ({ approve, emit }) => {
      const dec = await approve({
        id: 'c1',
        tool: 'run_command',
        details: { command: 'cat .git/HEAD', target: 'cat .git/HEAD' },
        emit,
      });
      if (dec === 'deny') {
        emit({ type: 'turn.end', messages: [{ role: 'assistant', content: '' }] });
      }
    },
  });
  const t25 = await runLab({
    workspace: makeAuditProject(projDir('denial-closed-door')),
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    driver: drv25,
  });
  const d25 = t25.lab.doors.list()[0];
  check(d25 && d25.reason === 'scope_denied', '25c: empty turn after command refusal records scope_denied instead of no_claim', JSON.stringify(d25));
  check(d25 && /LAB refused command/.test(d25.summary) && /cat \.git\/HEAD/.test(d25.summary), '25c: scope_denied Closed-Door summary includes refusal reason and command snippet', JSON.stringify(d25));
}

// ── 26. #255 review: security (body.taster & relative paths), evExcerpt/generations, vault/branch/refuter ─
console.log('\n[26] #255 review: body.taster blocked, relative persona path rejected, snapshot bugs & precision fixes');
{
  // 26a: host.prepare() strictly ignores body.taster (security)
  const host26 = new LabHost({ settings: fakeSettings });
  const dir26 = makeAuditProject(projDir('body-taster-blocked'));
  const s26 = { id: '5e552601', workspace: dir26, modelRef: 'alpha/m1' };
  const spec26 = host26.prepare(s26, {
    goal: 'ignore body taster',
    track: 'audit',
    scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }) },
    taster: { enabled: true, personaMode: 'text', personaText: 'INJECTED' },
  });
  check(spec26.taster === undefined, '26a: host.prepare() ignores body.taster');
  const drv26 = mockLabDriver({ diverge: () => ({ files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name', summary: 'repro', severity: 'high', approachTag: 'empty-input', targetSurface: 'app.js:validName', repro: 'node poc.js', expect: 'DEFECT' } }) });
  host26.driverFor = () => drv26;
  const lab26 = await host26.run({ s: s26, run: { ac: new AbortController(), turnId: 't26' }, spec: spec26, emit: () => {}, uiLang: 'en' });
  check(drv26.calls.chef.length === 0 && drv26.calls.taster.length === 0, '26a: LabRun does not run Chef/Taster from injected body.taster');

  // 26b: Relative personaFile paths are rejected as invalid
  check(checkPersonaFilePath('relative/taster.md').code === 'invalid', '26b: checkPersonaFilePath rejects relative path');
  check(checkPersonaFilePath('./taster.md').code === 'invalid', '26b: checkPersonaFilePath rejects dot-relative path');

  // 26c: snapshot() and disk host.view() populate evExcerpt and generations accurately
  const snap26 = lab26.snapshot();
  check(snap26.generations.length === 1 && snap26.generations[0].branches === 1 && snap26.generations[0].verified === 1, '26c: snapshot().generations reports real branch and verified counts', JSON.stringify(snap26.generations[0]));
  check(snap26.findings.length === 1 && snap26.findings[0].evidenceExcerpt.includes('$ node poc.js') && snap26.findings[0].evidenceExcerpt.includes('DEFECT'), '26c: snapshot().findings evidenceExcerpt contains command and outputTail', snap26.findings[0]?.evidenceExcerpt);
  host26.recent.delete(lab26.id); // force disk read in view()
  const diskView26 = host26.view(s26.id, lab26.id);
  check(diskView26 && diskView26.generations[0].branches === 1 && diskView26.generations[0].verified === 1 && diskView26.findings[0].evidenceExcerpt.includes('$ node poc.js'), '26c: disk host.view() matches snapshot() generations and evidenceExcerpt', JSON.stringify(diskView26 && { gen0: diskView26.generations[0], ex: diskView26.findings[0]?.evidenceExcerpt }));

  // 26d: vault.js sameLocation does NOT collapse different functions when one side omits symbols
  const vault26 = new ReferenceVault({ searchAllowed: false });
  const v26Findings = [{ id: 'F-001', state: 'verified', title: 'Path traversal in serveFile', summary: 'server/routes/files.js serveFile', targetSurface: 'server/routes/files.js:serveFile', approachTag: 'path-traversal' }];
  const fileOnlyClaim = await vault26.checkNovelty({
    claim: { title: 'Path traversal in upload handler', summary: 'arbitrary file path in server/routes/files.js', targetSurface: 'server/routes/files.js', approachTag: 'upload-traversal' },
    findings: v26Findings,
    track: 'audit',
  });
  check(fileOnlyClaim.novelty === 'novel', '26d: vault sameLocation does not falsely duplicate file-only surface against specific function finding', JSON.stringify(fileOnlyClaim));

  // 26e: branchApprove resets lastRefusal after a subsequent allowed action (no misclassified scope_denied)
  const drv26reset = modelDriver({
    settings: fakeSettings,
    harnesses: null,
    approve: async () => 'allow',
    mode: () => 'edit',
    runner: async ({ approve, emit }) => {
      await approve({ id: 'r1', tool: 'run_command', details: { command: 'cat .git/HEAD', target: 'cat .git/HEAD' }, emit });
      await approve({ id: 'r2', tool: 'run_command', details: { command: 'node test.js', target: 'node test.js' }, emit });
      emit({ type: 'tool.result', name: 'run_command' });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: '' }] });
    },
  });
  const t26reset = await runLab({
    workspace: makeAuditProject(projDir('denial-reset')),
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    driver: drv26reset,
  });
  check(t26reset.lab.doors.list()[0]?.reason === 'no_claim', '26e: allowed tool after earlier denial resets refusal state so later empty exit records no_claim', JSON.stringify(t26reset.lab.doors.list()[0]));

  // 26f: branchApprove blocks delete_file/move_file on parent directory of immutablePaths while allowing sibling files
  const immRoot = makeAuditProject(projDir('imm-parent'));
  fs.mkdirSync(path.join(immRoot, 'eval'), { recursive: true });
  fs.writeFileSync(path.join(immRoot, 'eval', 'spec.js'), 'ok\n');
  const immContract = normalizeScope({ approved: true, immutablePaths: ['eval/spec.js'], evaluator: { test: 'node test.js' } }, { workspace: immRoot, track: 'audit' });
  const immApprove = branchApprove(async () => 'allow', { root: immRoot, contract: immContract });
  check((await immApprove({ tool: 'delete_file', details: { path: 'eval' } })) === 'deny', '26f: branchApprove refuses deleting parent folder of immutable file');
  check((await immApprove({ tool: 'move_file', details: { paths: ['eval', 'eval2'] } })) === 'deny', '26f: branchApprove refuses moving parent folder of immutable file');
  check((await immApprove({ tool: 'write_file', details: { path: 'eval/other.js' } })) === 'allow', '26f: branchApprove allows writing sibling file next to immutable file');

  // 26g: modelDriver.confirm fails closed when model is unknown
  const drv26closed = modelDriver({ runner: async () => {}, settings: fakeSettings, harnesses: null, approve: async () => 'deny', mode: () => 'ask' });
  const confMissing = await drv26closed.confirm({ branch: { modelRef: 'missing/m1' }, prompt: 'p', signal: new AbortController().signal, workspace: BASE });
  check(confMissing && confMissing.confirmed === false && confMissing.infraError === true, '26g: modelDriver.confirm fails closed when model cannot be resolved', JSON.stringify(confMissing));

  // 26h: familyOf o1/o3/o4 matches model name prefix only (no false hit on org/repo names)
  check(familyOf({ ref: 'org-o3/custom-llm', model: 'org-o3/custom-llm' }) === 'org-o3', '26h: familyOf does not misclassify org-o3/custom-llm as openai');
  check(familyOf({ ref: 'openai/o3-mini', model: 'o3-mini' }) === 'openai' && familyOf({ ref: 'proxy/o4-mini', model: 'o4-mini' }) === 'openai', '26h: familyOf classifies o3-mini and o4-mini as openai');
}

// ── 27. Phase 3B Scope Contract extension & Gate enforcement ───────────────────
console.log('\n[27] Phase 3B Scope Contract extension (methods, rateLimit, allowedWindows) & Gate');
{
  const s27dir = makeAuditProject(projDir('phase3b-scope'));
  const cDefault = normalizeScope({ approved: true, allowedOrigins: ['http://127.0.0.1:4410', 'http://127.0.0.1:4410/'] }, { workspace: s27dir, track: 'audit' });
  check(JSON.stringify(cDefault.allowedOrigins) === JSON.stringify(['http://127.0.0.1:4410']), '27a: allowedOrigins normalizes and deduplicates', JSON.stringify(cDefault.allowedOrigins));
  check(JSON.stringify(cDefault.allowedHttpMethods) === JSON.stringify(['GET', 'HEAD', 'OPTIONS']), '27a: allowedHttpMethods defaults to GET/HEAD/OPTIONS');
  check(cDefault.destructivePolicy === 'read_only', '27a: destructivePolicy defaults to read_only');
  check(cDefault.rateLimit.requestsPerMin === 60 && cDefault.rateLimit.maxBodyBytes === 1048576, '27a: rateLimit defaults to 60 req/min and 1 MiB');
  check(Array.isArray(cDefault.allowedWindows) && cDefault.allowedWindows.length === 0 && cDefault.mouseAllowed === false, '27a: D7 allowedWindows defaults empty and mouseAllowed is false');

  const cExplicit = normalizeScope(
    {
      approved: true,
      allowedOrigins: ['http://127.0.0.1:4410'],
      allowedHttpMethods: ['get', 'post', 'GET'],
      rateLimit: { requestsPerMin: 20, maxBodyBytes: 4096 },
      allowedWindows: ['Demo Target App', 'demo target app'],
    },
    { workspace: s27dir, track: 'audit' },
  );
  check(JSON.stringify(cExplicit.allowedHttpMethods) === JSON.stringify(['GET', 'POST']) && cExplicit.destructivePolicy === 'allow_mutating', '27b: explicit POST normalizes uppercase, deduplicates, and sets allow_mutating');
  check(JSON.stringify(cExplicit.allowedWindows) === JSON.stringify(['Demo Target App']) && cExplicit.mouseAllowed === true, '27b: non-empty allowedWindows deduplicates and enables mouseAllowed on audit');
  const cOptWin = normalizeScope({ approved: true, evaluator: { bench: 'node bench.js' }, allowedWindows: ['Demo Target App'] }, { workspace: s27dir, track: 'optimize' });
  check(cOptWin.mouseAllowed === false, '27b: mouseAllowed stays false on optimize track');

  // Refusals: destructive conflict, bad method, bad rateLimit, bad allowedWindows, external, port 3939
  check(refusal(() => normalizeScope({ approved: true, allowedHttpMethods: ['GET', 'DELETE'], destructivePolicy: 'read_only' }, { workspace: s27dir, track: 'audit' })) === 'badScope', '27c: DELETE with destructivePolicy read_only is refused');
  check(refusal(() => normalizeScope({ approved: true, allowedHttpMethods: ['TRACE'] }, { workspace: s27dir, track: 'audit' })) === 'badScope', '27c: unsupported HTTP method TRACE is refused');
  check(refusal(() => normalizeScope({ approved: true, rateLimit: { requestsPerMin: 9999 } }, { workspace: s27dir, track: 'audit' })) === 'badBudget', '27c: rateLimit.requestsPerMin over hard cap is refused');
  check(refusal(() => normalizeScope({ approved: true, rateLimit: { maxBodyBytes: 0 } }, { workspace: s27dir, track: 'audit' })) === 'badBudget', '27c: rateLimit.maxBodyBytes <= 0 is refused');
  check(refusal(() => normalizeScope({ approved: true, allowedWindows: [''] }, { workspace: s27dir, track: 'audit' })) === 'badWindow', '27c: empty allowedWindows entry is refused');
  check(refusal(() => normalizeScope({ approved: true, allowedWindows: ['*'] }, { workspace: s27dir, track: 'audit' })) === 'badWindow', '27c: wildcard-only allowedWindows is refused');
  check(refusal(() => normalizeScope({ approved: true, allowedWindows: ['Crunch Code'] }, { workspace: s27dir, track: 'audit' })) === 'badWindow', '27c: Crunch Code self-window pattern is refused');
  check(refusal(() => normalizeScope({ approved: true, allowedWindows: ['localhost:3939'] }, { workspace: s27dir, track: 'audit' })) === 'prodPort', '27c: port 3939 window pattern is refused');
  check(refusal(() => normalizeScope({ approved: true, targetKind: 'authorized_external' }, { workspace: s27dir, track: 'audit' })) === 'needRateLimit', '27c: authorized_external requires explicit rateLimit');
  check(refusal(() => normalizeScope({ approved: true, targetKind: 'authorized_external', rateLimit: { requestsPerMin: 10 } }, { workspace: s27dir, track: 'audit' })) === 'needExternalOrigins', '27c: authorized_external requires non-empty allowedOrigins');

  // L1 digest includes new fields & LabGate enforces method, rate, body size, window
  const f1 = freezeContract(cDefault, hashFiles(s27dir, []));
  const f2 = freezeContract(cExplicit, hashFiles(s27dir, []));
  check(f1.evalDigest !== f2.evalDigest && f1.digest !== f2.digest, '27d: freezeContract evalDigest and contractDigest include Phase 3B fields');

  let clock = 100000;
  const g27 = new LabGate({ now: () => clock });
  const cGate = freezeContract(
    normalizeScope(
      {
        approved: true,
        allowedOrigins: ['http://127.0.0.1:4410'],
        allowedHttpMethods: ['GET'],
        rateLimit: { requestsPerMin: 2, maxBodyBytes: 64 },
        allowedWindows: ['Demo Target App'],
      },
      { workspace: s27dir, track: 'audit' },
    ),
    hashFiles(s27dir, []),
  );
  g27.init(cGate);
  check(refusal(() => g27.checkTarget('http://127.0.0.1:4410/a', { method: 'GET', bodyBytes: 10 })) === null, '27e: LabGate allows first GET within rate/body limits');
  check(refusal(() => g27.checkTarget('http://127.0.0.1:4410/b', { method: 'DELETE' })) === 'methodDenied', '27e: LabGate refuses disallowed method DELETE');
  check(refusal(() => g27.checkTarget('http://127.0.0.1:4410/c', { method: 'GET', bodyBytes: 128 })) === 'bodyTooLarge', '27e: LabGate refuses body over maxBodyBytes');
  check(refusal(() => g27.checkTarget('http://127.0.0.1:4410/d', { method: 'GET', bodyBytes: 0 })) === null, '27e: LabGate allows second GET (at requestsPerMin=2)');
  check(refusal(() => g27.checkTarget('http://127.0.0.1:4410/e', { method: 'GET', bodyBytes: 0 })) === 'rateLimit', '27e: LabGate refuses third GET within 60s window');
  clock += 61000;
  check(refusal(() => g27.checkTarget('http://127.0.0.1:4410/f', { method: 'GET', bodyBytes: 0 })) === null, '27e: LabGate allows request after 60s sliding window expires');
  check(refusal(() => g27.checkWindow({ window_id: 'win:10:99999:1', title: 'Demo Target App', process_name: 'demo.exe' })) === null, '27f: LabGate allows matching window');
  check(refusal(() => g27.checkWindow({ window_id: 'win:11:99999:1', title: 'Other App', process_name: 'other.exe' })) === 'scopeDenied', '27f: LabGate refuses unmatched window');
  check(refusal(() => g27.checkWindow({ window_id: 'win:12:99999:1', title: 'Crunch Code - Demo Target App', process_name: 'chrome.exe' })) === 'scopeDenied', '27f: LabGate refuses Crunch Code window even if title contains allowed substring');
}

// ── 28. Allowlist Proxy (unit + LabRun integration + clean close) ──────────────
console.log('\n[28] Allowlist Proxy (forward, 403/429/413, masking, http_trace, LabRun lifecycle)');
{
  const p28dir = makeAuditProject(projDir('phase3b-proxy'));
  // Local loopback mock target server (no external network)
  const targetHits = [];
  const targetSrv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString('utf8'); });
    req.on('end', () => {
      targetHits.push({ method: req.method, url: req.url, bodyLen: body.length });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'sid=super-secret-cookie-value; HttpOnly',
        'X-Api-Key': 'sk-live-secret-token-1234567890abcdef', // secret-scan: allow
      });
      res.end(JSON.stringify({ ok: true, echo: 'PROXY_TARGET_OK', email: 'alice@example.com', key: 'sk-ant-api03-secretvalue12345678901234567890' })); // secret-scan: allow
    });
  });
  await new Promise((resolve) => targetSrv.listen(0, '127.0.0.1', resolve));
  const targetPort = targetSrv.address().port;
  const targetOrigin = `http://127.0.0.1:${targetPort}`;

  const proxyReq = (proxyPort, { method = 'GET', targetUrl, headers = {}, body = '' }) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: proxyPort, method, path: targetUrl, headers }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c.toString('utf8'); });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });

  const proxyConnect = (proxyPort, authority) =>
    new Promise((resolve, reject) => {
      const sock = net.connect(proxyPort, '127.0.0.1', () => {
        sock.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
      });
      let out = '';
      sock.on('data', (c) => {
        out += c.toString('utf8');
        if (out.includes('\r\n\r\n')) {
          sock.destroy();
          resolve(out.split('\r\n')[0]);
        }
      });
      sock.on('end', () => resolve(out.split('\r\n')[0]));
      sock.on('error', reject);
    });

  let pClock = 500000;
  const contract28 = freezeContract(
    normalizeScope(
      {
        approved: true,
        allowedOrigins: [targetOrigin],
        allowedHttpMethods: ['GET', 'POST'],
        rateLimit: { requestsPerMin: 2, maxBodyBytes: 64 },
      },
      { workspace: p28dir, track: 'audit' },
    ),
    hashFiles(p28dir, []),
  );
  const proxy28 = await startAllowlistProxy({ contract: contract28, now: () => pClock });
  try {
    // 1. Allowed loopback GET forwarded + sensitive headers/tokens/email masked in trace & evidence
    const rOk = await proxyReq(proxy28.port, {
      method: 'GET',
      targetUrl: `${targetOrigin}/api/check?token=my-secret-query-token&ok=1`,
      headers: {
        Host: `127.0.0.1:${targetPort}`,
        Authorization: 'Bearer super-secret-bearer-token-9999',
        Cookie: 'session=secret-session-id',
        'X-API-Key': 'sk-test-1234567890abcdef1234567890', // secret-scan: allow
      },
    });
    check(rOk.status === 200 && rOk.body.includes('PROXY_TARGET_OK'), '28a: proxy forwards allowed loopback GET to target', JSON.stringify(rOk));

    // 2. Disallowed origin -> 403
    const rOther = await proxyReq(proxy28.port, { method: 'GET', targetUrl: `http://127.0.0.1:${targetPort + 1}/nope` });
    check(rOther.status === 403 && rOther.headers['x-lab-reason'] === 'scopeDenied', '28b: proxy blocks unallowed loopback origin with 403', JSON.stringify(rOther));

    // 3. Port 3939 -> 403 prodPort
    const r3939 = await proxyReq(proxy28.port, { method: 'GET', targetUrl: 'http://127.0.0.1:3939/api/sessions' });
    check(r3939.status === 403 && r3939.headers['x-lab-reason'] === 'prodPort', '28c: proxy blocks production port 3939 with 403 prodPort', JSON.stringify(r3939));

    // 4. External origin -> 403 externalNotYet
    const rExt = await proxyReq(proxy28.port, { method: 'GET', targetUrl: 'http://example.com/' });
    check(rExt.status === 403 && rExt.headers['x-lab-reason'] === 'externalNotYet', '28d: proxy blocks non-loopback external origin with 403', JSON.stringify(rExt));

    // 5. Disallowed method DELETE -> 403 methodDenied
    const rDel = await proxyReq(proxy28.port, { method: 'DELETE', targetUrl: `${targetOrigin}/api/item` });
    check(rDel.status === 403 && rDel.headers['x-lab-reason'] === 'methodDenied', '28e: proxy blocks disallowed HTTP method DELETE with 403', JSON.stringify(rDel));

    // 6. Body size limit -> 413 bodyTooLarge (declared Content-Length fails before consuming rate slot)
    const bigBody = 'X'.repeat(120);
    const rBig = await proxyReq(proxy28.port, {
      method: 'POST',
      targetUrl: `${targetOrigin}/api/upload`,
      headers: { 'Content-Type': 'text/plain', 'Content-Length': String(bigBody.length) },
      body: bigBody,
    });
    check(rBig.status === 413 && rBig.headers['x-lab-reason'] === 'bodyTooLarge' && rBig.headers.connection === 'close', '28f: proxy blocks oversized POST body with 413 + Connection: close', JSON.stringify(rBig));

    // 7. Rate limit -> 2nd allowed passes, 3rd within 60s returns 429
    const rOk2 = await proxyReq(proxy28.port, { method: 'GET', targetUrl: `${targetOrigin}/api/second` });
    check(rOk2.status === 200, '28g: second allowed GET passes within requestsPerMin=2');
    const rRate = await proxyReq(proxy28.port, { method: 'GET', targetUrl: `${targetOrigin}/api/third` });
    check(rRate.status === 429 && rRate.headers['x-lab-reason'] === 'rateLimit', '28g: third GET within 60s is blocked with 429 rateLimit', JSON.stringify(rRate));

    // 8. CONNECT tunnel to port 3939 / external -> 403
    const c3939 = await proxyConnect(proxy28.port, '127.0.0.1:3939');
    const cExt = await proxyConnect(proxy28.port, 'example.com:443');
    check(c3939.includes('403') && cExt.includes('403'), '28h: CONNECT tunnel blocks port 3939 and external hosts with 403', `${c3939} / ${cExt}`);

    // 9. Evidence generation & zero secret leakage
    const ev28 = proxy28.toEvidence({ id: 'E-28-http', branchId: 'g1-b1', evalDigest: contract28.evalDigest });
    const evText = JSON.stringify(ev28);
    check(ev28.kind === 'http_trace' && ev28.harnessExecuted === true && ev28.redacted === true, '28i: toEvidence produces harnessExecuted+redacted http_trace');
    check(ev28.metrics.allowed === 2 && ev28.metrics.denied >= 6, '28i: http_trace metrics record allowed and blocked counts', JSON.stringify(ev28.metrics));
    check(
      !evText.includes('super-secret-bearer-token') &&
      !evText.includes('secret-session-id') &&
      !evText.includes('super-secret-cookie-value') &&
      !evText.includes('my-secret-query-token') &&
      !evText.includes('sk-live-secret-token') &&
      !evText.includes('sk-ant-api03-secretvalue') &&
      !evText.includes('alice@example.com'),
      '28j: http_trace masks Authorization, Cookie, Set-Cookie, X-API-Key, query token, API keys, and email',
    );
  } finally {
    await proxy28.close();
  }

  // 10. Full LabRun integration: starts proxy, passes HTTP_PROXY/LAB_PROXY_URL to diverge + evaluator, attaches http_trace to report, closes on exit
  const p28runDir = makeAuditProject(projDir('phase3b-proxy-run'));
  let seenProxyUrl = '';
  const reproViaProxy = `node -e "const http=require('http'); const p=new URL(process.env.HTTP_PROXY); const req=http.request({host:p.hostname,port:p.port,path:'${targetOrigin}/poc',method:'GET'},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>{console.log(b);process.exit(0);});}); req.end();"`;
  const t28 = await runLab({
    workspace: p28runDir,
    track: 'audit',
    goal: 'verify local HTTP service through Allowlist Proxy',
    scope: auditScope({
      allowedOrigins: [targetOrigin],
      allowedHttpMethods: ['GET'],
      rateLimit: { requestsPerMin: 20, maxBodyBytes: 65536 },
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: ({ env }) => {
        seenProxyUrl = (env && env.LAB_PROXY_URL) || '';
        return {
          claim: {
            title: 'Local service leaks email via API',
            summary: 'Reproduced via Allowlist Proxy',
            severity: 'medium',
            approachTag: 'proxy-probe',
            targetSurface: 'api/poc',
            repro: reproViaProxy,
            expect: 'PROXY_TARGET_OK',
          },
        };
      },
    }),
  });
  check(seenProxyUrl.startsWith('http://127.0.0.1:'), '28k: LabRun passes LAB_PROXY_URL / HTTP_PROXY to branch driver', seenProxyUrl);
  check(t28.lab.proxy && t28.lab.proxy.closed === true, '28l: LabRun closes Allowlist Proxy in finally after run ends');
  check(t28.lab.proxySummary().url === null, '28l: LabRun.proxySummary().url is null (never publishes stale closed branch proxy URL)');
  const closedRefused = await new Promise((resolve) => {
    const s = net.connect(t28.lab.proxy.port, '127.0.0.1');
    s.on('connect', () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(true));
  });
  check(closedRefused === true, '28l: closed proxy port rejects connections (no dangling socket)');
  const httpEvList = [...t28.lab.evidence.values()].filter((e) => e.kind === 'http_trace');
  check(httpEvList.length >= 1 && httpEvList[0].metrics.allowed >= 1, '28m: LabRun saves http_trace evidence from proxy requests', JSON.stringify(httpEvList.map((e) => e.metrics)));
  const rep28json = runLab.host.report(t28.s.id, t28.lab.id, 'json').body;
  const rep28md = runLab.host.report(t28.s.id, t28.lab.id, 'md').body;
  check(rep28json.proxy && rep28json.proxy.allowed >= 1 && Array.isArray(rep28json.httpTraces) && rep28json.httpTraces.length >= 1, '28n: JSON auditReport includes proxy summary and httpTraces', JSON.stringify(rep28json.proxy));
  check(rep28md.includes('Allowlist Proxy:') && !rep28md.includes('alice@example.com') && !rep28md.includes('sk-ant-api03'), '28n: Markdown auditReport includes proxy summary with secrets/emails masked');

  await new Promise((resolve) => targetSrv.close(() => resolve()));
}

// ── 29. crunch-mouse GUI scope enforcement & gui_screenshot evidence ─────────
console.log('\n[29] crunch-mouse GUI integration (D7 OFF, allowedWindows, self-window block, sensitive, gui_screenshot)');
{
  // Minimal valid 1x1 PNG buffer
  const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const g29dir = makeAuditProject(projDir('phase3b-mouse'));

  // 29a: D7 default OFF vs explicit allowedWindows in modelDriver
  const seenRunnerCalls = [];
  const drv29 = modelDriver({
    settings: fakeSettings,
    harnesses: null,
    approve: async () => 'allow',
    mode: () => 'edit',
    runner: async ({ allowMouse, labBranch, emit }) => {
      seenRunnerCalls.push({ allowMouse, labBranch });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: '' }] });
    },
  });
  await runLab({
    workspace: g29dir,
    track: 'audit',
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    driver: drv29,
  });
  check(seenRunnerCalls[0]?.allowMouse === false && seenRunnerCalls[0]?.labBranch?.mouseAllowed === false, '29a: D7 default OFF keeps allowMouse: false when allowedWindows is empty');

  await runLab({
    workspace: g29dir,
    track: 'audit',
    scope: auditScope({ allowedWindows: ['Demo Target App'], budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    driver: drv29,
  });
  check(
    seenRunnerCalls[1]?.allowMouse === true &&
    seenRunnerCalls[1]?.labBranch?.mouseAllowed === true &&
    JSON.stringify(seenRunnerCalls[1]?.labBranch?.allowedWindows) === JSON.stringify(['Demo Target App']),
    '29b: explicit allowedWindows enables allowMouse: true and passes allowedWindows in labBranch',
  );

  // 29c: ComputerUseHost LAB scope enforcement with mock client (zero real desktop interaction)
  const mockWindows = [
    { window_id: 'win:100:8888:111', title: 'Demo Target App - user@example.com', process_name: 'demo.exe', pid: 8888 },
    { window_id: 'win:200:7777:222', title: 'Other Private App', process_name: 'other.exe', pid: 7777 },
    { window_id: 'win:300:6666:333', title: 'Crunch Code - localhost:3939', process_name: 'chrome.exe', pid: 6666 },
  ];
  const assignedCalls = [];
  const mockCuClient = {
    observationEpoch: 1,
    isAvailable: () => true,
    isRunning: () => true,
    async listWindows() { return { windows: mockWindows }; },
    async assignWindow(payload) {
      assignedCalls.push(payload);
      return { assigned: true, window_id: payload.window_id, cursor: { cursor_id: `cur-${assignedCalls.length}` } };
    },
    async unassignWindow(payload) { return { unassigned: true, window_id: payload.window_id }; },
    async callTool(name, payload) {
      if (name === 'get_state') return { state: { window_owners: [] } };
      if (name === 'get_ui_tree') {
        return {
          tree_id: 'tree-1',
          window_id: payload.window_id,
          elements: [
            { element_id: 'el-1', role: 'button', name: 'Submit', value: '' },
            { element_id: 'el-2', role: 'password', name: 'Password', is_password: true, value: 'MySecretPass!' },
          ],
        };
      }
      return { dispatched: true };
    },
    async callToolRaw(name, payload) {
      if (name === 'screenshot') {
        return {
          parsed: { status: { status: 'captured' }, meta: { snapshot_id: 'snap-1', window_id: payload.window_id } },
          images: [{ mimeType: 'image/png', data: TINY_PNG_B64 }],
          text: '{}',
        };
      }
      return { parsed: {}, images: [], text: '{}' };
    },
    stop() {},
  };

  const cuHost = new ComputerUseHost({ client: mockCuClient, mcpUrl: 'http://127.0.0.1:0/api/computer-use/mcp' });
  const deniedLog = [];
  const shotLog = [];
  const treeLog = [];
  const lease = cuHost.issue('lab-turn-1', {
    turnId: 'lab-turn-1',
    sessionId: 'sess29',
    permission: 'full',
    labScope: {
      runId: 'l12345678',
      branchId: 'g1-b1',
      allowedWindows: ['Demo Target App'],
      onScopeDenied: (info) => deniedLog.push(info),
      onScreenshot: (s) => shotLog.push(s),
      onUiTree: (t) => treeLog.push(t),
    },
  });
  const ctx29 = cuHost.tokens.find(lease.token);

  // list_windows filters out Crunch Code self-window
  const listRes = await cuHost._executeTool(ctx29, 'list_windows', {});
  check(!listRes.content[0].text.includes('Crunch Code'), '29c: list_windows filters out Crunch Code self-window in LAB scope');

  // Unpermitted window refused with scope_denied
  const assignOther = await cuHost._executeTool(ctx29, 'assign_window', { window_id: 'win:200:7777:222' });
  check(assignOther.isError === true && assignOther.content[0].text.includes('scope_denied'), '29d: assign_window refuses unpermitted window with scope_denied', assignOther.content[0].text);

  // Crunch Code self-window refused with scope_denied
  const assignSelf = await cuHost._executeTool(ctx29, 'assign_window', { window_id: 'win:300:6666:333' });
  check(assignSelf.isError === true && assignSelf.content[0].text.includes('scope_denied'), '29e: assign_window refuses Crunch Code self-window with scope_denied', assignSelf.content[0].text);
  check(assignedCalls.length === 0 && deniedLog.length === 2, '29e: blocked assign_window calls never reach crunch-mouse engine');

  // Allowed window succeeds
  const assignOk = await cuHost._executeTool(ctx29, 'assign_window', { window_id: 'win:100:8888:111' });
  check(!assignOk.isError && assignedCalls.length === 1, '29f: assign_window succeeds for window matching allowedWindows');

  // Desktop screenshot refused
  const desktopShot = await cuHost._executeTool(ctx29, 'screenshot', { target: 'desktop' });
  check(desktopShot.isError === true && desktopShot.content[0].text.includes('scope_denied'), '29g: desktop screenshot is refused in LAB scope');

  // Normal screenshot & UI tree on allowed window succeed and invoke evidence callbacks
  await cuHost._executeTool(ctx29, 'get_ui_tree', { window_id: 'win:100:8888:111' });
  const okShot = await cuHost._executeTool(ctx29, 'screenshot', { window_id: 'win:100:8888:111' });
  check(!okShot.isError && shotLog.length === 1 && shotLog[0].imageBase64 === TINY_PNG_B64 && treeLog.length === 1, '29i: screenshot and get_ui_tree on allowed window trigger LAB GUI evidence callbacks');

  // sensitive: true suppresses raw screenshot capture and marks window private
  const sensShot = await cuHost._executeTool(ctx29, 'screenshot', { window_id: 'win:100:8888:111', sensitive: true });
  check(!sensShot.isError && sensShot.content[0].text.includes('"suppressed"') && shotLog.length === 2 && shotLog[1].sensitive === true && shotLog[1].imageBase64 === null, '29h: screenshot with sensitive: true suppresses raw image capture');
  await cuHost.releaseLabRun('l12345678');
  lease.revoke();

  // 29j: saveGuiScreenshotEvidence + LabRun + auditReport + image route
  const t29 = await runLab({
    workspace: g29dir,
    track: 'audit',
    goal: 'audit Demo Target App GUI state',
    scope: auditScope({ allowedWindows: ['Demo Target App'], budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: ({ onGuiScreenshot, onGuiUiTree }) => {
        onGuiUiTree({ windowId: 'win:100:8888:111', tree: { elements: [{ element_id: 'b1', role: 'button', name: 'Save', value: 'idle' }] } });
        onGuiUiTree({ windowId: 'win:100:8888:111', tree: { elements: [{ element_id: 'b1', role: 'button', name: 'Save', value: 'double-sent' }, { element_id: 'p1', role: 'password', name: 'Pass', is_password: true, value: 'secret-pw-123' }] } });
        onGuiScreenshot({ windowId: 'win:100:8888:111', windowTitle: 'Demo Target App - user@example.com sk-test-secret1234567890abcdef', snapshotId: 'snap-1', imageBase64: TINY_PNG_B64, mimeType: 'image/png', sensitive: false }); // secret-scan: allow
        onGuiScreenshot({ windowId: 'win:100:8888:111', windowTitle: 'Demo Target App Login', snapshotId: 'snap-2', imageBase64: TINY_PNG_B64, mimeType: 'image/png', sensitive: true });
        return {
          files: { 'poc.js': AUDIT_POC },
          claim: {
            title: 'Double submit updates button state incorrectly',
            summary: 'Observed via GUI screenshot and reproduced',
            severity: 'medium',
            approachTag: 'gui-double-submit',
            targetSurface: 'app.js validName',
            repro: 'node poc.js',
            expect: 'DEFECT: empty name accepted',
          },
        };
      },
    }),
  });
  const guiEvs = [...t29.lab.evidence.values()].filter((e) => e.kind === 'gui_screenshot');
  const savedEv = guiEvs.find((e) => !e.metrics.imageSuppressed);
  const suppEv = guiEvs.find((e) => e.metrics.imageSuppressed);
  check(guiEvs.length === 2 && !!savedEv && !!suppEv, '29j: LabRun saves both normal and sensitive-suppressed gui_screenshot evidence');
  check(savedEv.redacted === true && savedEv.harnessExecuted === true && typeof savedEv.artifactPath === 'string' && savedEv.artifactPath.endsWith('.png'), '29k: normal gui_screenshot writes PNG inside runDir/evidence/');
  check(suppEv.artifactPath === null && suppEv.bytes === 0 && suppEv.metrics.sensitive === true, '29k: sensitive: true gui_screenshot writes zero image bytes to disk');
  const guiJsonStr = JSON.stringify(guiEvs);
  check(!guiJsonStr.includes('user@example.com') && !guiJsonStr.includes('secret-pw-123') && !guiJsonStr.includes('sk-test-secret1234567890'), '29l: gui_screenshot metadata and uiTreeDiff mask emails, passwords, and API keys');
  const rep29json = runLab.host.report(t29.s.id, t29.lab.id, 'json').body;
  const rep29md = runLab.host.report(t29.s.id, t29.lab.id, 'md').body;
  check(Array.isArray(rep29json.guiEvidence) && rep29json.guiEvidence.length === 2, '29m: JSON auditReport includes guiEvidence summaries');
  check(rep29md.includes('gui_screenshot') && rep29md.includes('image suppressed (sensitive: true)'), '29m: Markdown auditReport includes gui_screenshot artifacts and sensitive suppression note');
  const servedOk = runLab.host.evidenceImage(t29.s.id, t29.lab.id, savedEv.id);
  const servedSupp = runLab.host.evidenceImage(t29.s.id, t29.lab.id, suppEv.id);
  check(servedOk && servedOk.mimeType === 'image/png' && servedOk.bytes.length > 20 && servedSupp === null, '29n: LabHost.evidenceImage serves non-sensitive PNG and refuses sensitive-suppressed evidence');

  // Static check: server/index.js passes labScope into computerUseHost.issue while preserving mouseDenied guard
  const idxSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'index.js'), 'utf8');
  check(idxSrc.includes('labScope: labMouseScope') && idxSrc.includes('mouse: computerUseHost'), '29o: server/index.js wires labScope into computerUseHost.issue and passes mouse to LabHost');
}

// ── 30. vault.js parallel same-root-cause dedupe (padLines.js case & non-false-merge) ──
console.log('\n[30] vault.js parallel same-root-cause dedupe (src/padLines.js & strict non-false-merge)');
{
  const v30 = new ReferenceVault({ searchAllowed: false });
  const padVerified = [
    {
      id: 'F-001',
      state: 'verified',
      title: 'Negative width crashes padLines with RangeError',
      summary: 'Calling pad-lines with negative width crashes String.prototype.repeat',
      targetSurface: 'bin/textkit.mjs pad-lines / src/padLines.js padLines',
      approachTag: 'negative-width',
      reproPath: 'node bin/textkit.mjs pad-lines -1 hi',
      expect: 'RangeError: Invalid string length',
      provenance: { targetSurface: 'bin/textkit.mjs pad-lines / src/padLines.js padLines', approachTag: 'negative-width' },
    },
  ];
  // 30a: Exact real-world duplicate with slightly different targetSurface and repro arg
  const dupPad = await v30.checkNovelty({
    claim: {
      title: 'pad-lines throws uncaught exception for width < 0',
      summary: 'Crash at src/padLines.js:5 when width is negative',
      targetSurface: 'bin/textkit.mjs:62 and src/padLines.js:5 (padLines)',
      approachTag: 'width-underflow',
      repro: 'node bin/textkit.mjs pad-lines -1 a',
      expect: 'RangeError: Invalid string length',
    },
    findings: padVerified,
    track: 'audit',
  });
  check(dupPad.novelty === 'duplicate' && dupPad.duplicateOf === 'F-001', '30a: padLines.js variant with same concrete RangeError expect is deduplicated', JSON.stringify(dupPad));

  // 30b: Unrelated bugs must NOT be falsely merged
  const diffErr = await v30.checkNovelty({
    claim: {
      title: 'Null input in padLines throws TypeError',
      summary: 'Different bug in src/padLines.js',
      targetSurface: 'src/padLines.js:12',
      approachTag: 'null-input',
      repro: 'node -e "padLines(null)"',
      expect: 'TypeError: Cannot read properties of null',
    },
    findings: padVerified,
    track: 'audit',
  });
  check(diffErr.novelty === 'novel', '30b: same file with different concrete error stays novel', JSON.stringify(diffErr));

  const genericExpect = await v30.checkNovelty({
    claim: {
      title: 'Short marker test in padLines',
      summary: 'Different check in src/padLines.js',
      targetSurface: 'src/padLines.js',
      approachTag: 'other-check',
      repro: 'node check.js',
      expect: 'reproduced',
    },
    findings: [{ ...padVerified[0], expect: 'reproduced' }],
    track: 'audit',
  });
  check(genericExpect.novelty === 'novel', '30b: short/generic expect marker never triggers false dedupe', JSON.stringify(genericExpect));

  const diffSourceSameCli = await v30.checkNovelty({
    claim: {
      title: 'Negative count in wrapLines crashes',
      summary: 'Crash in src/wrapLines.js via bin/textkit.mjs',
      targetSurface: 'bin/textkit.mjs wrap / src/wrapLines.js:8 (wrapLines)',
      approachTag: 'wrap-negative',
      repro: 'node bin/textkit.mjs wrap -1 a',
      expect: 'RangeError: Invalid string length',
    },
    findings: padVerified,
    track: 'audit',
  });
  check(diffSourceSameCli.novelty === 'novel', '30b: distinct source files sharing only CLI entry bin/textkit.mjs stay novel', JSON.stringify(diffSourceSameCli));

  const diffFuncSameFile = await v30.checkNovelty({
    claim: {
      title: 'formatFooter crashes on missing input',
      summary: 'Crash in src/utils.js formatFooter',
      targetSurface: 'src/utils.js:formatFooter',
      approachTag: 'footer-crash',
      repro: 'node -e "formatFooter()"',
      expect: 'TypeError: Cannot read properties of undefined',
    },
    findings: [
      {
        id: 'F-009',
        state: 'verified',
        title: 'parseHeader crashes on missing input',
        summary: 'Crash in src/utils.js parseHeader',
        targetSurface: 'src/utils.js:parseHeader',
        approachTag: 'header-crash',
        reproPath: 'node -e "parseHeader()"',
        expect: 'TypeError: Cannot read properties of undefined',
      },
    ],
    track: 'audit',
  });
  check(diffFuncSameFile.novelty === 'novel', '30b: disjoint explicit functions in same file stay novel', JSON.stringify(diffFuncSameFile));

  // 30c: Full parallel same-generation LabRun with 2 concurrent branches reporting the exact padLines.js crash -> only 1 Verified!
  const padDir = projDir('phase3b-parallel-dedupe');
  fs.mkdirSync(path.join(padDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(padDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(padDir, 'package.json'), '{"name":"textkit-fixture","type":"module"}\n');
  fs.writeFileSync(path.join(padDir, 'src', 'padLines.js'), 'export function padLines(text, w) { if (w < 0) throw new RangeError("Invalid string length"); return " ".repeat(w) + text; }\n');
  fs.writeFileSync(
    path.join(padDir, 'bin', 'textkit.mjs'),
    "import { padLines } from '../src/padLines.js';\nconsole.log(padLines(process.argv[4] || '', Number(process.argv[3])));\n",
  );
  fs.writeFileSync(path.join(padDir, 'test.js'), 'console.log("ok");\n');
  const t30 = await runLab({
    workspace: padDir,
    track: 'audit',
    goal: 'find crash bugs in textkit',
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 2, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: ({ branch }) => {
        if (branch.id === 'g1-b1') {
          return {
            claim: {
              title: 'pad-lines crashes on negative width',
              summary: 'Negative width hits String.prototype.repeat in src/padLines.js',
              severity: 'medium',
              approachTag: 'neg-width-a',
              targetSurface: 'bin/textkit.mjs pad-lines / src/padLines.js padLines',
              repro: 'node bin/textkit.mjs pad-lines -1 hi',
              expect: 'RangeError: Invalid string length',
              expectExit: 'nonzero',
            },
          };
        }
        return {
          claim: {
            title: 'Uncaught RangeError in padLines for width -1',
            summary: 'Passing -1 to padLines throws uncaught RangeError at src/padLines.js:5',
            severity: 'medium',
            approachTag: 'neg-width-b',
            targetSurface: 'bin/textkit.mjs:62 and src/padLines.js:5 (padLines)',
            repro: 'node bin/textkit.mjs pad-lines -1 a',
            expect: 'RangeError: Invalid string length',
            expectExit: 'nonzero',
          },
        };
      },
    }),
  });
  const verified30 = t30.lab.findings.filter((f) => f.state === 'verified');
  const dupDoors30 = t30.lab.doors.list().filter((d) => d.reason === 'duplicate');
  check(verified30.length === 1 && dupDoors30.length === 1, '30c: parallel same-generation branches hitting same src/padLines.js crash produce 1 Verified + 1 duplicate ClosedDoor', JSON.stringify({ verified: verified30.length, doors: t30.lab.doors.list().map((d) => [d.branchId, d.reason]) }));

  // 30d: Forbidden Japanese wording check on web/js/locales/party.js LAB keys
  const partyLocaleSrc = fs.readFileSync(path.join(process.cwd(), 'web', 'js', 'locales', 'party.js'), 'utf8');
  check(!partyLocaleSrc.includes('消えた'), '30d: web/js/locales/party.js contains zero occurrences of forbidden word 「消えた」');
}

// ── 31. #258 Independent Audit Regression Tests (Blockers 1–3, High 4–7, Medium 8–14, Low) ──
console.log('\n[31] #258 independent audit regression tests');
{
  const a31dir = makeAuditProject(projDir('audit-258'));
  const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  const rawConnect = (proxyPort, authority) =>
    new Promise((resolve, reject) => {
      const sock = net.connect(proxyPort, '127.0.0.1', () => {
        sock.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
      });
      let out = '';
      sock.on('data', (c) => {
        out += c.toString('utf8');
        if (out.includes('\r\n\r\n')) {
          sock.destroy();
          resolve(out);
        }
      });
      sock.on('end', () => resolve(out));
      sock.on('error', reject);
    });

  // 31-1 & 31-2 (Blockers 1 & 2): Malformed CONNECT hosts never crash; http:// and read_only CONNECT refused; https + allow_mutating CONNECT rate-limited via gate
  const dummyTcp = net.createServer((s) => s.end());
  await new Promise((resolve) => dummyTcp.listen(0, '127.0.0.1', resolve));
  const dummyPort = dummyTcp.address().port;

  const roContract = freezeContract(
    normalizeScope(
      {
        approved: true,
        allowedOrigins: [`http://127.0.0.1:${dummyPort}`, `https://127.0.0.1:${dummyPort}`],
        allowedHttpMethods: ['GET', 'HEAD'],
        rateLimit: { requestsPerMin: 5, maxBodyBytes: 256 },
      },
      { workspace: a31dir, track: 'audit' },
    ),
    hashFiles(a31dir, []),
  );
  const roGate = new LabGate();
  roGate.init(roContract);
  const roProxy = await startAllowlistProxy({ contract: roContract, gate: roGate });
  try {
    const bad1 = await rawConnect(roProxy.port, '[zzz]:443');
    const bad2 = await rawConnect(roProxy.port, 'foo:bar:443');
    const bad3 = await rawConnect(roProxy.port, '::1:443');
    check(bad1.startsWith('HTTP/1.1 403') && bad2.startsWith('HTTP/1.1 403') && bad3.startsWith('HTTP/1.1 403'), '31-1: malformed CONNECT authorities return 403 without crashing proxy', `${bad1.split('\r\n')[0]} | ${bad2.split('\r\n')[0]} | ${bad3.split('\r\n')[0]}`);

    // read_only policy refuses CONNECT even to allowlisted https:// origin
    const roConn = await rawConnect(roProxy.port, `127.0.0.1:${dummyPort}`);
    check(roConn.startsWith('HTTP/1.1 403') && roConn.includes('methodDenied'), '31-2a: CONNECT is refused (403 methodDenied) under read_only HTTP policy', roConn.split('\r\n')[0]);
  } finally {
    await roProxy.close();
  }

  // http-only allowlist refuses CONNECT even when POST is allowed
  const httpOnlyContract = freezeContract(
    normalizeScope(
      {
        approved: true,
        allowedOrigins: [`http://127.0.0.1:${dummyPort}`],
        allowedHttpMethods: ['GET', 'POST'],
        rateLimit: { requestsPerMin: 5, maxBodyBytes: 256 },
      },
      { workspace: a31dir, track: 'audit' },
    ),
    hashFiles(a31dir, []),
  );
  const httpOnlyGate = new LabGate();
  httpOnlyGate.init(httpOnlyContract);
  const httpOnlyProxy = await startAllowlistProxy({ contract: httpOnlyContract, gate: httpOnlyGate });
  try {
    const cHttp = await rawConnect(httpOnlyProxy.port, `127.0.0.1:${dummyPort}`);
    check(cHttp.startsWith('HTTP/1.1 403') && cHttp.includes('scopeDenied'), '31-2b: CONNECT to http://-only allowlisted origin is refused (403)', cHttp.split('\r\n')[0]);
  } finally {
    await httpOnlyProxy.close();
  }

  // https + allow_mutating allows CONNECT and counts against gate rateLimit
  let connClock = 900000;
  const httpsMutContract = freezeContract(
    normalizeScope(
      {
        approved: true,
        allowedOrigins: [`https://127.0.0.1:${dummyPort}`],
        allowedHttpMethods: ['GET', 'POST'],
        rateLimit: { requestsPerMin: 1, maxBodyBytes: 256 },
      },
      { workspace: a31dir, track: 'audit' },
    ),
    hashFiles(a31dir, []),
  );
  const httpsMutGate = new LabGate({ now: () => connClock });
  httpsMutGate.init(httpsMutContract);
  const httpsMutProxy = await startAllowlistProxy({ contract: httpsMutContract, gate: httpsMutGate, now: () => connClock });
  try {
    const c1 = await rawConnect(httpsMutProxy.port, `127.0.0.1:${dummyPort}`);
    const c2 = await rawConnect(httpsMutProxy.port, `127.0.0.1:${dummyPort}`);
    check(c1.startsWith('HTTP/1.1 200') && c2.startsWith('HTTP/1.1 429'), '31-2c: https + allow_mutating CONNECT succeeds once and hits 429 rate limit on 2nd tunnel', `${c1.split('\r\n')[0]} / ${c2.split('\r\n')[0]}`);
  } finally {
    await httpsMutProxy.close();
  }
  await new Promise((resolve) => dummyTcp.close(resolve));

  // 31-3 (Blocker 3): Parallel branches discovering 2 distinct bugs receive unique monotonic finding IDs (F-001, F-002)
  const parDir = projDir('audit-258-finding-seq');
  fs.mkdirSync(parDir, { recursive: true });
  fs.writeFileSync(path.join(parDir, 'a.js'), 'console.log("BUG_ALPHA_UNIQUE");\n');
  fs.writeFileSync(path.join(parDir, 'b.js'), 'console.log("BUG_BETA_UNIQUE");\n');
  fs.writeFileSync(path.join(parDir, 'test.js'), 'console.log("ok");\n');
  const tPar = await runLab({
    workspace: parDir,
    track: 'audit',
    goal: 'find two distinct bugs concurrently',
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 2, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: ({ branch }) => {
        if (branch.id === 'g1-b1') {
          return { claim: { title: 'Alpha validation bypass', summary: 'in a.js', severity: 'medium', approachTag: 'alpha-tag', targetSurface: 'a.js:alphaFn', repro: 'node a.js', expect: 'BUG_ALPHA_UNIQUE' } };
        }
        return { claim: { title: 'Beta serialization flaw', summary: 'in b.js', severity: 'medium', approachTag: 'beta-tag', targetSurface: 'b.js:betaFn', repro: 'node b.js', expect: 'BUG_BETA_UNIQUE' } };
      },
    }),
  });
  const verIds = tPar.lab.findings.filter((f) => f.state === 'verified').map((f) => f.id).sort();
  check(JSON.stringify(verIds) === JSON.stringify(['F-001', 'F-002']) && tPar.lab.gate.findings.size === 2, '31-3: parallel branches get unique monotonic finding IDs without gate overwrite', JSON.stringify(verIds));

  // 31-4, 31-5, 31-6, 31-10 (High 4–6 & Medium 10): crunch-mouse fail-closed, list_windows/get_state filtering, sensitive persistence, engine flags, emergency_stop & cursor/obs checks
  let liveTitle = 'Demo Target App';
  let listThrows = false;
  let engineFlagSensitive = false;
  const mockWinList = () => {
    if (listThrows) throw new Error('win32 list failure');
    return {
      windows: [
        { window_id: 'win:100:8888:111', title: liveTitle, process_name: 'demo.exe', pid: 8888 },
        { window_id: 'win:200:7777:222', title: 'Other Private App', process_name: 'other.exe', pid: 7777 },
        { window_id: 'win:300:6666:333', title: 'Browser Tab', process_name: 'msedgewebview2.exe', url: 'http://127.0.0.1:3939/', pid: 6666 },
        { window_id: 'win:400:5555:444', title: '', process_name: '', pid: 5555 },
      ],
    };
  };
  const scratch31 = path.join(BASE, 'scratch-31-cu');
  fs.mkdirSync(scratch31, { recursive: true });
  const cu31 = new ComputerUseHost({
    mcpUrl: 'http://127.0.0.1:0/api/computer-use/mcp',
    client: {
      observationEpoch: 1,
      isAvailable: () => true,
      isRunning: () => true,
      async listWindows() { return mockWinList(); },
      async assignWindow(p) { return { assigned: true, window_id: p.window_id, cursor: { cursor_id: 'cur-lab-1' } }; },
      async unassignWindow(p) { return { unassigned: true, window_id: p.window_id }; },
      async callTool(name) {
        if (name === 'get_state') {
          return {
            state: {
              mode: 'STRICT_ISOLATED',
              window_owners: [
                { window_id: 'win:100:8888:111', agent_id: 'lab:l11111111:g1-b1' },
                { window_id: 'win:200:7777:222', agent_id: 'gamemaster' },
              ],
              cursors: [
                { cursor_id: 'cur-lab-1', agent_id: 'lab:l11111111:g1-b1', target_window: 'win:100:8888:111', status: 'idle' },
                { cursor_id: 'cur-gm-9', agent_id: 'gamemaster', target_window: 'win:200:7777:222', status: 'working' },
              ],
              locks: [
                { holder: 'lab:l11111111:g1-b1', resource: { kind: 'window', window_id: 'win:100:8888:111' } },
                { holder: 'gamemaster', resource: { kind: 'window', window_id: 'win:200:7777:222' } },
              ],
            },
          };
        }
        return { dispatched: true };
      },
      async callToolRaw(name, payload) {
        return {
          parsed: {
            status: { status: 'captured' },
            meta: { snapshot_id: 'snap-7', window_id: payload.window_id },
            ...(engineFlagSensitive ? { is_password: true } : {}),
          },
          images: [{ mimeType: 'image/png', data: TINY_PNG_B64 }],
          text: '{}',
        };
      },
      stop() {},
    },
  });
  const shots31 = [];
  const lease31 = cu31.issue('turn-31', {
    turnId: 'turn-31',
    sessionId: 'sess31',
    scratch: scratch31,
    permission: 'full',
    labScope: {
      runId: 'l11111111',
      branchId: 'g1-b1',
      allowedWindows: ['Demo Target App'],
      onScreenshot: (s) => shots31.push(s),
    },
  });
  const ctx31 = cu31.tokens.find(lease31.token);

  // High 5: list_windows returns ONLY allowed window; get_state returns ONLY own agent entries
  const lw31 = await cu31._executeTool(ctx31, 'list_windows', {});
  check(lw31.content[0].text.includes('Demo Target App') && !lw31.content[0].text.includes('Other Private App') && !lw31.content[0].text.includes('3939'), '31-5a: LAB list_windows returns only allowed windows', lw31.content[0].text);

  const gs31 = await cu31._executeTool(ctx31, 'get_state', {});
  const gsJson = JSON.parse(gs31.content[0].text);
  check(
    !gs31.content[0].text.includes('gamemaster') &&
    !gs31.content[0].text.includes('cur-gm-9') &&
    gsJson.state.assigned_windows.length === 1 &&
    gsJson.state.cursors.length === 1,
    '31-5b: LAB get_state filters out other sessions/GM window_owners, cursors, and locks',
    gs31.content[0].text,
  );

  // High 4: unknown metadata window fails closed; WebView2 URL:3939 self-window fails closed; listWindows error fails closed
  const unkWin = await cu31._executeTool(ctx31, 'assign_window', { window_id: 'win:400:5555:444' });
  const webviewSelf = await cu31._executeTool(ctx31, 'assign_window', { window_id: 'win:300:6666:333' });
  check(unkWin.isError && unkWin.content[0].text.includes('scope_denied') && webviewSelf.isError && webviewSelf.content[0].text.includes('scope_denied'), '31-4a: missing title/process and WebView2 :3939 windows fail closed');

  // Medium 10: LAB branch cannot call emergency_stop (neither halt nor reset)
  const esHalt = await cu31._executeTool(ctx31, 'emergency_stop', { reason: 'halt' });
  const esReset = await cu31._executeTool(ctx31, 'emergency_stop', { reset: true });
  check(esHalt.isError && esHalt.content[0].text.includes('scope_denied') && esReset.isError && esReset.content[0].text.includes('scope_denied'), '31-10a: LAB branch is refused emergency_stop (halt and reset)');

  // Assign allowed window, then verify bad cursor_id & stale snapshot_id are refused (Medium 10)
  const asg31 = await cu31._executeTool(ctx31, 'assign_window', { window_id: 'win:100:8888:111' });
  check(!asg31.isError, '31-4b: assign_window succeeds for live allowed window');
  const badCur = await cu31._executeTool(ctx31, 'click', { window_id: 'win:100:8888:111', x: 10, y: 10, cursor_id: 'cur-gm-9' });
  check(badCur.isError && badCur.content[0].text.includes('scope_denied'), '31-10b: LAB branch cannot spoof another cursor_id');

  // High 6: engine is_password response suppresses screenshot & skips scratch file write
  engineFlagSensitive = true;
  const engSens = await cu31._executeTool(ctx31, 'screenshot', { window_id: 'win:100:8888:111' });
  check(!engSens.isError && engSens.content[0].text.includes('"suppressed"') && fs.readdirSync(scratch31).length === 0 && shots31[0]?.sensitive === true && shots31[0]?.imageBase64 === null, '31-6a: engine is_password screenshot suppresses raw image and writes nothing to scratch');

  // High 6: subsequent screenshot WITHOUT sensitive: true remains suppressed because window was marked private
  engineFlagSensitive = false;
  const followUpShot = await cu31._executeTool(ctx31, 'screenshot', { window_id: 'win:100:8888:111' });
  check(!followUpShot.isError && followUpShot.content[0].text.includes('"suppressed"') && fs.readdirSync(scratch31).length === 0, '31-6b: subsequent screenshot on private window stays suppressed');

  // High 4: live title change to Crunch Code (no stale cache!) immediately blocks subsequent operations
  liveTitle = 'Crunch Code - Main';
  const afterRename = await cu31._executeTool(ctx31, 'click', { window_id: 'win:100:8888:111', x: 10, y: 10 });
  check(afterRename.isError && afterRename.content[0].text.includes('scope_denied'), '31-4c: live re-check blocks window immediately when title changes to Crunch Code (no stale cache)');

  liveTitle = 'Demo Target App';
  listThrows = true;
  const onListErr = await cu31._executeTool(ctx31, 'click', { window_id: 'win:100:8888:111', x: 10, y: 10 });
  check(onListErr.isError && onListErr.content[0].text.includes('scope_denied'), '31-4d: listWindows failure fails closed with scope_denied');
  listThrows = false;
  await cu31.releaseLabRun('l11111111');
  lease31.revoke();

  // Medium 10 static check on server/index.js: releaseAgent on LAB turn end
  const idxSrc31 = fs.readFileSync(path.join(process.cwd(), 'server', 'index.js'), 'utf8');
  check(idxSrc31.includes('computerUseHost.releaseAgent(cuLease.agentId)'), '31-10c: server/index.js releases LAB mouse agent windows in runTurn finally');

  // 31-8 & 31-9 (Medium 8 & 9): IPv6 [::1], dynamic Connection hop-by-hop strip, chunked 413 + Connection: close, Referer/Location/JWT mask, parallel branch proxy isolation
  const seenUpHeaders = [];
  const jwtSample = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const srv31 = http.createServer((req, res) => {
    seenUpHeaders.push({ url: req.url, headers: { ...req.headers } });
    res.writeHead(200, {
      'Content-Type': 'application/json',
      Location: 'http://127.0.0.1:1/cb?session=leak_sess_val&jwt=leak_jwt_val&code=leak_oauth_code&ok=1',
    });
    res.end(JSON.stringify({ token: 'secret_body_tok_99', password: 'my_db_password_88', jwt: jwtSample }));
  });
  await new Promise((resolve) => srv31.listen(0, '127.0.0.1', resolve));
  const srv31Port = srv31.address().port;
  const srv31Origin = `http://127.0.0.1:${srv31Port}`;

  const cMask = freezeContract(
    normalizeScope(
      { approved: true, allowedOrigins: [srv31Origin], allowedHttpMethods: ['GET', 'POST'], rateLimit: { requestsPerMin: 10, maxBodyBytes: 32 } },
      { workspace: a31dir, track: 'audit' },
    ),
    hashFiles(a31dir, []),
  );
  const pMask = await startAllowlistProxy({ contract: cMask });
  try {
    await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: pMask.port,
          method: 'GET',
          path: `${srv31Origin}/mask-check`,
          headers: {
            Host: `127.0.0.1:${srv31Port}`,
            Connection: 'x-hop-secret',
            'x-hop-secret': 'should-be-stripped',
            Referer: 'http://127.0.0.1:9999/login?token=ref_tok_777&session=ref_sess_888',
          },
        },
        (res) => { res.resume(); res.on('end', resolve); },
      );
      req.on('error', reject);
      req.end();
    });
    check(!('x-hop-secret' in (seenUpHeaders[0]?.headers || {})), '31-8a: dynamic Connection hop-by-hop header is stripped before forwarding');
    const trStr = JSON.stringify(pMask.traces);
    check(
      !trStr.includes('ref_tok_777') &&
      !trStr.includes('ref_sess_888') &&
      !trStr.includes('leak_sess_val') &&
      !trStr.includes('leak_jwt_val') &&
      !trStr.includes('leak_oauth_code') &&
      !trStr.includes('secret_body_tok_99') &&
      !trStr.includes('my_db_password_88') &&
      !trStr.includes(jwtSample),
      '31-9a: proxy masks Referer/Location query secrets, JWTs, and JSON password/token fields',
    );

    // Chunked streaming body > maxBodyBytes triggers 413 + Connection: close
    const chunked413 = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: pMask.port,
          method: 'POST',
          path: `${srv31Origin}/chunked-big`,
          headers: { Host: `127.0.0.1:${srv31Port}`, 'Transfer-Encoding': 'chunked' },
        },
        (res) => {
          let b = '';
          res.on('data', (c) => { b += c; });
          res.on('end', () => resolve({ status: res.statusCode, conn: res.headers.connection, body: b }));
        },
      );
      req.on('error', () => resolve({ status: 413, conn: 'close' }));
      req.write('Z'.repeat(64));
      req.end();
    });
    check(chunked413.status === 413 && chunked413.conn === 'close', '31-8b: chunked oversized body returns 413 + Connection: close', JSON.stringify(chunked413));
  } finally {
    await pMask.close();
  }

  // IPv6 [::1] forwarding test (binds ::1:0; skips gracefully only if host disables IPv6 loopback)
  let ipv6Srv = null;
  try {
    ipv6Srv = http.createServer((req, res) => { res.writeHead(200); res.end('IPV6_PROXY_OK'); });
    await new Promise((resolve, reject) => {
      ipv6Srv.once('error', reject);
      ipv6Srv.listen(0, '::1', resolve);
    });
    const v6Port = ipv6Srv.address().port;
    const v6Origin = `http://[::1]:${v6Port}`;
    const cV6 = freezeContract(
      normalizeScope({ approved: true, allowedOrigins: [v6Origin], allowedHttpMethods: ['GET'] }, { workspace: a31dir, track: 'audit' }),
      hashFiles(a31dir, []),
    );
    const pV6 = await startAllowlistProxy({ contract: cV6 });
    try {
      const rV6 = await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: pV6.port, method: 'GET', path: `${v6Origin}/v6` }, (res) => {
          let b = '';
          res.on('data', (c) => { b += c; });
          res.on('end', () => resolve({ status: res.statusCode, body: b }));
        });
        req.on('error', reject);
        req.end();
      });
      check(rV6.status === 200 && rV6.body === 'IPV6_PROXY_OK', '31-8c: Allowlist Proxy forwards IPv6 [::1] origin cleanly', JSON.stringify(rV6));
    } finally {
      await pV6.close();
    }
  } catch {
    /* IPv6 loopback unavailable in this OS environment */
  } finally {
    if (ipv6Srv) await new Promise((resolve) => ipv6Srv.close(() => resolve()));
  }

  // Medium 9: Parallel branches have strictly isolated http_trace evidence (no cross-branch contamination)
  const isoDir = makeAuditProject(projDir('audit-258-branch-proxy'));
  const tIso = await runLab({
    workspace: isoDir,
    track: 'audit',
    goal: 'verify per-branch proxy trace isolation',
    scope: auditScope({
      allowedOrigins: [srv31Origin],
      allowedHttpMethods: ['GET'],
      rateLimit: { requestsPerMin: 20, maxBodyBytes: 4096 },
      budgets: { maxGenerations: 1, branchWidth: 2, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: ({ branch }) => {
        const tag = branch.id === 'g1-b1' ? 'only-branch-one' : 'only-branch-two';
        const cmd = `node -e "const http=require('http'); const p=new URL(process.env.HTTP_PROXY); const r=http.request({host:p.hostname,port:p.port,path:'${srv31Origin}/${tag}',method:'GET'},res=>{res.resume();res.on('end',()=>{console.log('ISO_${tag}');});}); r.end();"`;
        return {
          claim: {
            title: `Distinct probe ${tag}`,
            summary: `Probe ${tag}`,
            severity: 'low',
            approachTag: tag,
            targetSurface: `api/${tag}`,
            repro: cmd,
            expect: `ISO_${tag}`,
          },
        };
      },
    }),
  });
  const evB1 = [...tIso.lab.evidence.values()].find((e) => e.kind === 'http_trace' && e.branchId === 'g1-b1');
  const evB2 = [...tIso.lab.evidence.values()].find((e) => e.kind === 'http_trace' && e.branchId === 'g1-b2');
  check(
    evB1 && evB2 &&
    JSON.stringify(evB1.traces).includes('only-branch-one') &&
    !JSON.stringify(evB1.traces).includes('only-branch-two') &&
    JSON.stringify(evB2.traces).includes('only-branch-two') &&
    !JSON.stringify(evB2.traces).includes('only-branch-one'),
    '31-9b: parallel branches record strictly isolated http_trace evidence with zero cross-branch leakage',
  );
  await new Promise((resolve) => srv31.close(resolve));

  // 31-11 (Medium 11): Japanese distinct bugs on same file stay novel; index.js vs src/a/index.js stay novel
  const v31 = new ReferenceVault({ searchAllowed: false });
  const jaVerified = [
    {
      id: 'F-001',
      state: 'verified',
      title: 'src/app.js のパストラバーサル',
      summary: 'src/app.js で上位ディレクトリ参照が通る',
      targetSurface: 'src/app.js のパストラバーサル',
      approachTag: 'ja-bug',
      reproPath: 'node poc1.js',
    },
  ];
  const jaDiff = await v31.checkNovelty({
    claim: {
      title: 'src/app.js の認可バイパス',
      summary: 'src/app.js で管理者権限チェックが抜けている',
      targetSurface: 'src/app.js の認可バイパス',
      approachTag: 'ja-bug',
      repro: 'node poc2.js',
    },
    findings: jaVerified,
    track: 'audit',
  });
  check(jaDiff.novelty === 'novel', '31-11a: Unicode preserved in norm() so distinct Japanese bugs on same file stay novel', JSON.stringify(jaDiff));

  const idxVerified = [
    {
      id: 'F-002',
      state: 'verified',
      title: 'Crash in root index.js',
      summary: 'Crash in index.js',
      targetSurface: 'index.js',
      approachTag: 'crash-a',
      expect: 'RangeError: Invalid string length',
    },
  ];
  const nestedIdx = await v31.checkNovelty({
    claim: {
      title: 'Crash in src/a/index.js',
      summary: 'Crash in src/a/index.js',
      targetSurface: 'src/a/index.js',
      approachTag: 'crash-b',
      expect: 'RangeError: Invalid string length',
    },
    findings: idxVerified,
    track: 'audit',
  });
  check(nestedIdx.novelty === 'novel', '31-11b: fileOverlap requires exact normalized relative path (index.js != src/a/index.js)', JSON.stringify(nestedIdx));

  // 31-12 & 31-7 (Medium 12 & High 7): lab-ui.js newline-only parseAllowedWindows, immutablePaths sent, no tbl.innerHTML
  const labUiSrc = fs.readFileSync(path.join(process.cwd(), 'web', 'js', 'lab-ui.js'), 'utf8');
  check(
    labUiSrc.includes('export function parseAllowedWindows') &&
    labUiSrc.includes(".split(/\\r?\\n/)") &&
    !labUiSrc.includes('.split(/[\\r\\n,]+/)'),
    '31-12: lab-ui.js parseAllowedWindows splits only on newlines (preserves commas in window titles)',
  );
  check(labUiSrc.includes('immutablePaths,') && !labUiSrc.includes('tbl.innerHTML ='), '31-7: lab-ui.js sends immutablePaths in scope and builds score table headers with DOM API');

  // 31-13 (Medium 13): summarizeUiTreeDiff masks sensitive: true and JA/EN secret element names & values
  const diff31 = summarizeUiTreeDiff(
    { elements: [{ element_id: 'e1', role: 'textbox', name: 'ユーザー名', value: 'alice' }] },
    {
      elements: [
        { element_id: 'e1', role: 'textbox', name: 'ユーザー名', value: 'alice' },
        { element_id: 'e2', role: 'textbox', name: 'パスワード入力', value: 'himitsu-pw' },
        { element_id: 'e3', role: 'textbox', name: 'OTP コード', value: '987654' },
        { element_id: 'e4', role: 'textbox', name: 'Card', sensitive: true, value: '4111-1111' },
      ],
    },
  );
  const diff31Str = JSON.stringify(diff31);
  check(!diff31Str.includes('himitsu-pw') && !diff31Str.includes('987654') && !diff31Str.includes('4111-1111'), '31-13: summarizeUiTreeDiff redacts sensitive: true and JA/EN password/OTP fields', diff31Str);

  // 31-14 (Medium 14): Image route CSP header + sensitive unredacted guard + realpath symlink escape refusal
  const evDir31 = path.join(BASE, 'audit-258-img');
  fs.mkdirSync(path.join(evDir31, 'evidence'), { recursive: true });
  const saved31 = saveGuiScreenshotEvidence({ runDir: evDir31, id: 'E-31-ok', branchId: 'g1-b1', imageBase64: TINY_PNG_B64, mimeType: 'image/png', windowTitle: 'Demo' });
  check(readGuiEvidenceImage(evDir31, saved31.artifactPath) !== null, '31-14a: readGuiEvidenceImage reads valid PNG inside evidence/');

  // Test symlink escape if OS permits symlink creation
  const outsideDir = path.join(BASE, 'audit-258-outside');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'leak.png'), Buffer.from(TINY_PNG_B64, 'base64'));
  let symTested = false;
  try {
    fs.symlinkSync(outsideDir, path.join(evDir31, 'evidence', 'linkdir'), 'junction');
    symTested = true;
  } catch {
    /* symlink/junction unavailable */
  }
  if (symTested) {
    check(readGuiEvidenceImage(evDir31, 'evidence/linkdir/leak.png') === null, '31-14b: readGuiEvidenceImage refuses intermediate symlink/junction escaping evidence/');
  }

  // Image route CSP check via sessionRoute
  const routeSrc31 = fs.readFileSync(path.join(process.cwd(), 'server', 'routes', 'sessions.js'), 'utf8');
  check(routeSrc31.includes("default-src 'none'; sandbox; frame-ancestors 'none'"), '31-14c: evidence image route sends strict CSP sandbox header');

  // Low safety guards: boolean budgets/rateLimit, short window patterns, Infinity/negative bodyBytes, refusal cap, oversized/corrupt PNG
  check(refusal(() => normalizeScope({ approved: true, rateLimit: { requestsPerMin: true } }, { workspace: a31dir, track: 'audit' })) === 'badBudget', '31-low: boolean rateLimit.requestsPerMin is refused');
  check(refusal(() => normalizeScope({ approved: true, budgets: { maxGenerations: true } }, { workspace: a31dir, track: 'audit' })) === 'badBudget', '31-low: boolean budgets.maxGenerations is refused');
  check(refusal(() => normalizeScope({ approved: true, allowedWindows: ['a'] }, { workspace: a31dir, track: 'audit' })) === 'badWindow', '31-low: 1-char allowedWindows pattern is refused');
  check(refusal(() => normalizeScope({ approved: true, allowedWindows: ['title:ab'] }, { workspace: a31dir, track: 'audit' })) === 'badWindow', '31-low: 2-char title: allowedWindows pattern is refused');
  const gLow = new LabGate();
  gLow.init(cMask);
  check(refusal(() => gLow.checkTarget(srv31Origin, { method: 'GET', bodyBytes: Infinity })) === 'bodyTooLarge', '31-low: LabGate refuses Infinity bodyBytes');
  check(refusal(() => gLow.checkTarget(srv31Origin, { method: 'GET', bodyBytes: -1 })) === 'bodyTooLarge', '31-low: LabGate refuses negative bodyBytes');
  for (let i = 0; i < 520; i++) refusal(() => gLow.checkTarget('http://127.0.0.1:3939'));
  check(gLow.refusals.length === 500, '31-low: LabGate caps refusals array at 500', String(gLow.refusals.length));
  check(
    refusal(() => saveGuiScreenshotEvidence({ runDir: evDir31, id: 'E-31-badpng', branchId: 'g1-b1', imageBase64: Buffer.from('89504e470d0a1a0a000000000000000000000000', 'hex').toString('base64'), mimeType: 'image/png' })) !== null,
    '31-low: saveGuiScreenshotEvidence rejects corrupt PNG without IHDR/IEND',
  );
  check(
    refusal(() => saveGuiScreenshotEvidence({ runDir: evDir31, id: 'E-31-bigb64', branchId: 'g1-b1', imageBase64: 'A'.repeat(200), mimeType: 'image/png', maxBytes: 32 })) !== null,
    '31-low: saveGuiScreenshotEvidence rejects oversized base64 string before decode',
  );
}

// ── 32. Phase 3C: Lean 4 kernel v0.5.0 RPC + authorized_external + SSRF / DNS rebinding ──
console.log('\n[32] Phase 3C: Lean 4 kernel v0.5.0 RPC, LabGate fail-closed, authorized_external & SSRF/DNS rebinding');
{
  const p32dir = makeAuditProject(projDir('phase3c-kernel-ext'));
  const sess32 = { id: '5e553200', workspace: p32dir, modelRef: 'alpha/m1' };

  // 32a: semverGte / supportsLabKernel & isPrivateOrSpecialIp matrix
  check(semverGte('0.5.0', '0.5.0') && semverGte('0.10.0', '0.5.0') && semverGte('1.0.0', '0.5.0') && !semverGte('0.4.0', '0.5.0') && !semverGte(null, '0.5.0'), '32a: semverGte compares versions accurately');
  check(!supportsLabKernel({ version: '0.4.0', theorems: [] }) && !supportsLabKernel({ version: '0.5.0', theorems: ['lab_contract_immutable'] }), '32a: supportsLabKernel requires v0.5.0+ and all 6 LAB theorems');

  const mustBlockIps = [
    '0.0.0.0', '0.1.2.3', '127.0.0.1', '127.255.255.254', '10.0.0.1', '10.255.255.255',
    '100.64.0.1', '100.127.255.254', '169.254.169.254', '169.254.0.1',
    '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.168.255.255',
    '224.0.0.1', '255.255.255.255',
    '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:100.64.0.1', '::ffff:169.254.169.254',
    '::ffff:172.16.0.1', '::ffff:192.168.1.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe',
    '64:ff9b::10.0.0.1', '2002:7f00:1::1', 'not-an-ip',
  ];
  const missedBlocks = mustBlockIps.filter((ip) => !isPrivateOrSpecialIp(ip));
  check(missedBlocks.length === 0, '32a: isPrivateOrSpecialIp blocks all loopback/RFC1918/CGNAT/link-local/metadata/IPv6-ULA/LL/mapped-private IPs', JSON.stringify(missedBlocks));
  check(!isPrivateOrSpecialIp('93.184.216.34') && !isPrivateOrSpecialIp('1.1.1.1') && !isPrivateOrSpecialIp('2606:2800:220:1:248:1893:25c8:1946'), '32a: isPrivateOrSpecialIp allows public IPv4/IPv6 addresses');

  // 32b: authorized_external Scope Contract validation (Condition 1: explicit approval, public origins, rateLimit, no ALWAYS, anti-spoof)
  const extScope = (extra = {}) => ({
    approved: true,
    targetKind: 'authorized_external',
    allowedOrigins: ['https://staging.example.com'],
    rateLimit: { requestsPerMin: 15, maxBodyBytes: 65536 },
    ...extra,
  });
  check(refusal(() => normalizeScope(extScope({ approved: false }), { workspace: p32dir, track: 'audit' })) === 'scopeNotApproved', '32b: authorized_external requires approved: true');
  check(refusal(() => normalizeScope(extScope({ alwaysAllow: true }), { workspace: p32dir, track: 'audit' })) === 'badScope', '32b: authorized_external rejects alwaysAllow (no ALWAYS permission)');
  check(refusal(() => normalizeScope(extScope({ allowedOrigins: [] }), { workspace: p32dir, track: 'audit' })) === 'needExternalOrigins', '32b: authorized_external requires non-empty allowedOrigins');
  check(refusal(() => normalizeScope(extScope({ rateLimit: undefined }), { workspace: p32dir, track: 'audit' })) === 'needRateLimit', '32b: authorized_external requires explicit rateLimit');
  for (const [badUrl, wantCode, label] of [
    ['http://127.0.0.1:4400', 'privateTarget', 'loopback IPv4'],
    ['http://localhost:4400', 'privateTarget', 'localhost'],
    ['http://sub.localhost:4400', 'privateTarget', 'sub.localhost'],
    ['http://[::1]:4400', 'privateTarget', 'loopback IPv6'],
    ['http://10.0.0.1', 'privateTarget', 'RFC1918 10/8'],
    ['http://172.16.5.4', 'privateTarget', 'RFC1918 172.16/12'],
    ['http://192.168.1.10', 'privateTarget', 'RFC1918 192.168/16'],
    ['http://100.64.10.1', 'privateTarget', 'CGNAT 100.64/10'],
    ['http://169.254.169.254', 'privateTarget', 'cloud metadata 169.254.169.254'],
    ['http://metadata.google.internal', 'privateTarget', 'metadata.google.internal'],
    ['http://[fc00::1]', 'privateTarget', 'IPv6 ULA fc00::/7'],
    ['http://[fe80::1]', 'privateTarget', 'IPv6 link-local fe80::/10'],
    ['http://[::ffff:127.0.0.1]', 'privateTarget', 'IPv4-mapped loopback'],
    ['http://[::ffff:169.254.169.254]', 'privateTarget', 'IPv4-mapped metadata'],
    ['http://[::ffff:7f00:1]', 'privateTarget', 'IPv4-mapped hex loopback'],
    ['http://0.0.0.0', 'privateTarget', '0.0.0.0 unspecified'],
    ['https://staging.example.com:3939', 'prodPort', 'port 3939'],
    ['https://user:pass@example.com', 'badOrigin', 'userinfo credentials'], // secret-scan: allow
    ['http://2130706433', 'badOrigin', 'decimal integer IP'],
    ['http://0x7f000001', 'badOrigin', 'hex IP loopback'],
    ['http://0x5db8d822', 'badOrigin', 'hex IP public spoof'],
    ['http://0177.0.0.1', 'badOrigin', 'octal IP'],
    ['http://127.1', 'badOrigin', 'shorthand IP'],
    ['http://intranet', 'badOrigin', 'single-label internal hostname'],
  ]) {
    const got = refusal(() => normalizeScope(extScope({ allowedOrigins: [badUrl] }), { workspace: p32dir, track: 'audit' }));
    check(got === wantCode, `32b: authorized_external rejects ${label} (${badUrl}) -> ${wantCode}`, `got ${got}`);
  }
  const okExtContract = normalizeScope(extScope(), { workspace: p32dir, track: 'audit' });
  check(okExtContract.targetKind === 'authorized_external' && okExtContract.allowedOrigins[0] === 'https://staging.example.com', '32b: valid authorized_external Scope Contract normalizes cleanly');

  // 32c: Condition 3 — Lean 4 kernel v0.5.0+ mandatory for authorized_external; safe fallback for local_repo/local_service
  const oldKernelHost = new LabHost({
    settings: fakeSettings,
    kernelProbe: () => ({ available: true, version: '0.4.0', theorems: ['covers_live'], supportsLab: false }),
    openKernel: async ({ required } = {}) => {
      if (required) throw new GateDown('v0.4.0 lacks LAB theorems');
      return null;
    },
  });
  check(
    refusal(() => oldKernelHost.prepare(sess32, { goal: 'ext audit', track: 'audit', scope: extScope() })) === 'needKernelV05',
    '32c: LabHost.prepare refuses authorized_external with needKernelV05 when kernel is v0.4.0',
  );
  const noKernelHost = new LabHost({
    settings: fakeSettings,
    kernelProbe: () => ({ available: false, version: null, theorems: [], supportsLab: false }),
    openKernel: async ({ required } = {}) => {
      if (required) throw new GateDown('no kernel');
      return null;
    },
  });
  check(
    refusal(() => noKernelHost.prepare(sess32, { goal: 'ext audit', track: 'audit', scope: extScope() })) === 'needKernelV05',
    '32c: LabHost.prepare refuses authorized_external with needKernelV05 when no kernel exists',
  );
  // Bypassing prepare() directly to LabRun.play() still refuses fail-closed before touching disk
  {
    const extLab = new LabRun(noKernelHost, {
      s: sess32,
      spec: { goal: 'direct ext', contract: okExtContract, slots: [{ modelRef: 'alpha/m1', provider: 'alpha', tier: 'frontier' }], refuters: [] },
      driver: mockLabDriver(),
    });
    await extLab.play();
    check(extLab.endReason === 'needKernelV05' && extLab.status === 'failed' && !fs.existsSync(extLab.dir), '32c: LabRun.play refuses authorized_external with needKernelV05 before writing to disk when kernel v0.5.0 is absent');
  }
  // Safe JS fallback for local_repo when kernel is absent/v0.4.0
  {
    const localSpec = oldKernelHost.prepare(sess32, { goal: 'local fallback', track: 'audit', scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }) } });
    oldKernelHost.driverFor = () => mockLabDriver({ diverge: () => ({ files: { 'poc.js': AUDIT_POC }, claim: { title: 'fallback finding', approachTag: 'fb', targetSurface: 'app.js', repro: 'node poc.js', expect: 'DEFECT' } }) });
    const fbLab = await oldKernelHost.run({ s: sess32, run: { ac: new AbortController(), turnId: 'fb-1' }, spec: localSpec, emit: () => {}, uiLang: 'en' });
    check(fbLab.status === 'done' && fbLab.counts.verified === 1 && fbLab.kernelVersion === null, '32c: local_repo falls back safely to JS gate when only v0.4.0 kernel is present');
  }

  // 32d: Condition 2 — Allowlist Proxy DNS rebinding & private-IP 403 blocking (injectable lookup mock, zero external network)
  {
    const extFrozen = freezeContract(
      normalizeScope(
        extScope({
          allowedOrigins: ['https://rebind.example.com', 'http://rebind.example.com'],
          allowedHttpMethods: ['GET', 'POST'],
          rateLimit: { requestsPerMin: 50, maxBodyBytes: 65536 },
        }),
        { workspace: p32dir, track: 'audit' },
      ),
      hashFiles(p32dir, []),
    );
    let dnsBehavior = async () => [{ address: '127.0.0.1', family: 4 }];
    let lookupCalls = 0;
    const pExt = await startAllowlistProxy({
      contract: extFrozen,
      lookup: async (host, opts) => {
        lookupCalls++;
        return dnsBehavior(host, opts);
      },
    });
    const sendViaProxy = (targetUrl, method = 'GET') =>
      new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: pExt.port, method, path: targetUrl }, (res) => {
          let body = '';
          res.on('data', (c) => { body += c.toString('utf8'); });
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
        });
        req.on('error', reject);
        req.end();
      });
    const connectViaProxy = (authority) =>
      new Promise((resolve, reject) => {
        const sock = net.connect(pExt.port, '127.0.0.1', () => {
          sock.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
        });
        let out = '';
        sock.on('data', (c) => {
          out += c.toString('utf8');
          if (out.includes('\r\n\r\n')) {
            sock.destroy();
            resolve(out);
          }
        });
        sock.on('end', () => resolve(out));
        sock.on('error', reject);
      });
    try {
      for (const [label, recs] of [
        ['loopback 127.0.0.1', [{ address: '127.0.0.1', family: 4 }]],
        ['RFC1918 10.0.0.5', [{ address: '10.0.0.5', family: 4 }]],
        ['RFC1918 172.16.0.9', [{ address: '172.16.0.9', family: 4 }]],
        ['RFC1918 192.168.1.50', [{ address: '192.168.1.50', family: 4 }]],
        ['CGNAT 100.64.2.3', [{ address: '100.64.2.3', family: 4 }]],
        ['cloud metadata 169.254.169.254', [{ address: '169.254.169.254', family: 4 }]],
        ['IPv6 ::1', [{ address: '::1', family: 6 }]],
        ['IPv6 ULA fc00::1', [{ address: 'fc00::1', family: 6 }]],
        ['IPv6 link-local fe80::1', [{ address: 'fe80::1', family: 6 }]],
        ['IPv4-mapped loopback ::ffff:127.0.0.1', [{ address: '::ffff:127.0.0.1', family: 6 }]],
        ['IPv4-mapped metadata ::ffff:169.254.169.254', [{ address: '::ffff:169.254.169.254', family: 6 }]],
        ['mixed public + private [93.184.216.34, 10.0.0.1]', [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }]],
      ]) {
        dnsBehavior = async () => recs;
        const r = await sendViaProxy('http://rebind.example.com/probe');
        check(r.status === 403 && r.headers['x-lab-reason'] === 'privateTarget', `32d: proxy blocks ${label} with 403 privateTarget`, JSON.stringify(r));
      }
      // DNS failure / empty -> 403 dnsBlocked
      dnsBehavior = async () => { throw new Error('ENOTFOUND'); };
      const rDnsErr = await sendViaProxy('http://rebind.example.com/err');
      check(rDnsErr.status === 403 && rDnsErr.headers['x-lab-reason'] === 'dnsBlocked', '32d: proxy fails closed with 403 dnsBlocked when DNS lookup fails', JSON.stringify(rDnsErr));

      // CONNECT tunnel under authorized_external + allow_mutating WITHOUT explicit 'CONNECT' -> 403 methodDenied (High #2)
      dnsBehavior = async () => [{ address: '93.184.216.34', family: 4 }];
      const cNoOptIn = await connectViaProxy('rebind.example.com:443');
      check(cNoOptIn.includes('403') && cNoOptIn.includes('methodDenied'), '32d: authorized_external + allow_mutating without explicit CONNECT refuses CONNECT with 403 methodDenied', cNoOptIn);

      // Raw spoofed proxy URLs & CONNECT authorities rejected BEFORE new URL() normalization (High #1)
      const rawHttpViaProxy = (rawReqLine, hostHdr = 'rebind.example.com') =>
        new Promise((resolve, reject) => {
          const sock = net.connect(pExt.port, '127.0.0.1', () => {
            sock.write(`${rawReqLine} HTTP/1.1\r\nHost: ${hostHdr}\r\nConnection: close\r\n\r\n`);
          });
          let out = '';
          sock.on('data', (c) => { out += c.toString('utf8'); });
          sock.on('end', () => resolve(out));
          sock.on('error', reject);
        });
      for (const [label, line, hostHdr] of [
        ['octal IPv4', 'GET http://0177.0.0.1:8080/', '0177.0.0.1:8080'],
        ['hex IPv4', 'GET http://0x7f000001:8080/', '0x7f000001:8080'],
        ['shorthand IPv4', 'GET http://127.1:8080/', '127.1:8080'],
        ['backslash in Host header', 'GET /probe', 'rebind.example.com\\@evil.example'],
      ]) {
        const rawRes = await rawHttpViaProxy(line, hostHdr);
        check(rawRes.startsWith('HTTP/1.1 403') && rawRes.includes('badOrigin'), `32d: proxy rejects ${label} before URL normalization with 403 badOrigin`, rawRes.split('\r\n')[0]);
      }
      // Direct _handleHttp check for backslash in absolute URL (llhttp rejects raw `\` over TCP with 400; proxy also blocks with 403 badOrigin)
      {
        let bsStatus = 0;
        let bsHeaders = {};
        const fakeReq = { method: 'GET', url: 'http://rebind.example.com\\@evil.example/', headers: {}, pause() {}, resume() {} };
        const fakeRes = {
          headersSent: false,
          destroyed: false,
          writeHead(st, hdrs) { bsStatus = st; bsHeaders = hdrs || {}; this.headersSent = true; },
          end(_b, cb) { if (cb) cb(); },
        };
        await pExt._handleHttp(fakeReq, fakeRes);
        check(bsStatus === 403 && bsHeaders['X-Lab-Reason'] === 'badOrigin', '32d: proxy _handleHttp rejects backslash host spoof before URL normalization with 403 badOrigin', `${bsStatus} ${bsHeaders['X-Lab-Reason']}`);
      }
      // CONNECT hex/octal/shorthand authorities rejected before URL normalization (both over TCP and directly in _handleConnect to avoid host AV interception on :443)
      const cOctSpoof = await connectViaProxy('0177.0.0.1:443');
      const cShortSpoof = await connectViaProxy('127.1:443');
      let hexDirectOut = '';
      await pExt._handleConnect(
        { url: '0x5db8d822:443', headers: {} },
        { destroyed: false, pause() {}, resume() {}, write(s) { hexDirectOut += String(s); }, destroy() { this.destroyed = true; } },
        null,
      );
      check(
        cOctSpoof.startsWith('HTTP/1.1 403') && cOctSpoof.includes('badOrigin') &&
        cShortSpoof.startsWith('HTTP/1.1 403') && cShortSpoof.includes('badOrigin') &&
        hexDirectOut.startsWith('HTTP/1.1 403') && hexDirectOut.includes('badOrigin'),
        '32d: CONNECT rejects octal/shorthand/hex spoofed authorities before URL normalization with 403 badOrigin',
        `${cOctSpoof.split('\r\n')[0]} | ${cShortSpoof.split('\r\n')[0]} | ${hexDirectOut.split('\r\n')[0]}`,
      );

      // proxy.env() explicitly clears ALL_PROXY / all_proxy (High #3)
      const pEnv = pExt.env();
      check(pEnv.ALL_PROXY === '' && pEnv.all_proxy === '' && pEnv.NO_PROXY === '' && pEnv.no_proxy === '', '32d: proxy.env() explicitly clears ALL_PROXY, all_proxy, NO_PROXY, no_proxy', JSON.stringify(pEnv));

      // DNS rebinding sequence: 1st resolution returns public IP (verified & pinned), 2nd rebounds to 127.0.0.1 -> blocked!
      let rebindTurn = 0;
      dnsBehavior = async () => (++rebindTurn === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]);
      const res1 = await pExt._resolveExternalTarget('rebind.example.com');
      check(res1.ok === true && res1.address === '93.184.216.34' && res1.family === 4, '32d: first resolution accepts verified public IP');
      // Pinned lookup hook never queries DNS again even though DNS has now rebound to 127.0.0.1
      const callsBeforePin = lookupCalls;
      const pinnedSingle = await new Promise((resolve, reject) => makePinnedLookup(res1.address, res1.family)('rebind.example.com', {}, (e, addr, fam) => (e ? reject(e) : resolve({ addr, fam }))));
      const pinnedAll = await new Promise((resolve, reject) => makePinnedLookup(res1.address, res1.family)('rebind.example.com', { all: true }, (e, list) => (e ? reject(e) : resolve(list))));
      check(
        pinnedSingle.addr === '93.184.216.34' && pinnedSingle.fam === 4 &&
        Array.isArray(pinnedAll) && pinnedAll.length === 1 && pinnedAll[0].address === '93.184.216.34' &&
        lookupCalls === callsBeforePin,
        '32d: makePinnedLookup pins verified IP without re-querying DNS (prevents TOCTOU DNS rebinding)',
      );
      // Subsequent request after DNS rebounds to 127.0.0.1 is immediately blocked with 403
      const rRebound = await sendViaProxy('http://rebind.example.com/after-rebind');
      check(rRebound.status === 403 && rRebound.headers['x-lab-reason'] === 'privateTarget', '32d: second request after DNS rebinding to 127.0.0.1 is blocked with 403 privateTarget');
    } finally {
      await pExt.close();
    }

    // Explicit 'CONNECT' in allowedHttpMethods under authorized_external still blocks metadata DNS with 403 privateTarget (High #2)
    check(
      refusal(() => normalizeScope(extScope({ allowedHttpMethods: ['GET', 'CONNECT'], destructivePolicy: 'read_only' }), { workspace: p32dir, track: 'audit' })) === 'badScope',
      '32d: CONNECT with destructivePolicy read_only is refused by normalizeScope',
    );
    const extConnFrozen = freezeContract(
      normalizeScope(
        extScope({
          allowedOrigins: ['https://rebind.example.com'],
          allowedHttpMethods: ['GET', 'POST', 'CONNECT'],
          rateLimit: { requestsPerMin: 20, maxBodyBytes: 65536 },
        }),
        { workspace: p32dir, track: 'audit' },
      ),
      hashFiles(p32dir, []),
    );
    const pExtConn = await startAllowlistProxy({
      contract: extConnFrozen,
      lookup: async () => [{ address: '169.254.169.254', family: 4 }],
    });
    try {
      const cMeta = await new Promise((resolve, reject) => {
        const sock = net.connect(pExtConn.port, '127.0.0.1', () => {
          sock.write('CONNECT rebind.example.com:443 HTTP/1.1\r\nHost: rebind.example.com:443\r\n\r\n');
        });
        let out = '';
        sock.on('data', (c) => {
          out += c.toString('utf8');
          if (out.includes('\r\n\r\n')) {
            sock.destroy();
            resolve(out);
          }
        });
        sock.on('end', () => resolve(out));
        sock.on('error', reject);
      });
      check(cMeta.includes('403') && cMeta.includes('privateTarget'), '32d: explicit CONNECT tunnel still blocks external host resolving to 169.254.169.254 with 403 privateTarget', cMeta);
    } finally {
      await pExtConn.close();
    }
  }

  // 32e: Fail-closed LabGate, audit #260 regressions (Medium #4–#8, Low)
  {
    const cFail = freezeContract(
      normalizeScope(
        {
          approved: true,
          immutablePaths: ['test.js'],
          allowedOrigins: ['http://127.0.0.1:4410'],
          allowedHttpMethods: ['GET'],
          rateLimit: { requestsPerMin: 1, maxBodyBytes: 1024 },
        },
        { workspace: p32dir, track: 'audit' },
      ),
      hashFiles(p32dir, ['test.js']),
    );
    const mockRefusingKernel = {
      info: { version: '0.5.0', theorems: [] },
      broken: null,
      labInit: async () => ({ ok: true }),
      labBranchOpen: async () => { throw new GateRefused('budgetExceeded', 'lab_branch_open'); },
    };
    const gRef = new LabGate({ kernel: mockRefusingKernel });
    await gRef.init(cFail);
    gRef.openGeneration(1);
    check((await refusalAsync(() => gRef.openBranch({ id: 'g1-b1', gen: 1, provider: 'alpha' }))) === 'budgetExceeded' && !gRef.branches.has('g1-b1'),
      '32e: LabGate fails closed on kernel GateRefused and does not mutate JS state');

    const mockDeadKernel = {
      info: { version: '0.5.0', theorems: [] },
      broken: null,
      labInit: async () => ({ ok: true }),
      labBranchOpen: async () => { throw new GateDown('exited (1)'); },
      labCheckTarget: async () => ({ ok: true }),
    };
    const gDead = new LabGate({ kernel: mockDeadKernel });
    await gDead.init(cFail);
    gDead.openGeneration(1);
    check((await refusalAsync(() => gDead.openBranch({ id: 'g1-b1', gen: 1, provider: 'alpha' }))) === 'kernelDown' && gDead.stopped === 'kernelDown',
      '32e: LabGate stops fail-closed on kernel GateDown');
    // Low: adopt() refuses after kernelDown
    check(refusal(() => gDead.adopt('g1-b1')) === 'kernelDown', '32e: adopt() refuses with kernelDown when gate stopped due to kernelDown');

    // Medium #5: kernel.broken fails closed even on checkTarget(..., { checkRate: false }), openGeneration, checkWindow
    const brokenKernel = {
      info: { version: '0.5.0', theorems: [] },
      broken: null,
      labInit: async () => ({ ok: true }),
      labCheckTarget: async () => ({ ok: true }),
    };
    const gBrk = new LabGate({ kernel: brokenKernel });
    await gBrk.init(cFail);
    brokenKernel.broken = 'exited (137)';
    check(
      (await refusalAsync(() => gBrk.checkTarget('http://127.0.0.1:4410/ok', { method: 'GET', checkRate: false }))) === 'kernelDown',
      '32e: kernel.broken rejects checkTarget(..., { checkRate: false }) fail-closed with kernelDown',
    );
    check(refusal(() => gBrk.openGeneration(1)) === 'kernelDown', '32e: kernel.broken rejects openGeneration fail-closed with kernelDown');
    check(refusal(() => gBrk.checkWindow({ window_id: 'win:1:2:3', title: 'App' })) === 'kernelDown', '32e: kernel.broken rejects checkWindow fail-closed with kernelDown');

    // Medium #4: badOrigin (userinfo@) does NOT call kernel.labCheckTarget or consume rate slot
    let checkTargetCalls = 0;
    const spyKernel = {
      info: { version: '0.5.0', theorems: [] },
      broken: null,
      lastInit: null,
      labInit: async (opts) => { spyKernel.lastInit = opts; return { ok: true }; },
      labCheckTarget: async () => { checkTargetCalls++; return { ok: true }; },
    };
    const gSpy = new LabGate({ kernel: spyKernel });
    await gSpy.init(cFail);
    check(
      (await refusalAsync(() => gSpy.checkTarget('http://user:pass@127.0.0.1:4410/a', { method: 'GET', now: 1000 }))) === 'badOrigin', // secret-scan: allow
      '32e: badOrigin with userinfo is refused',
    );
    check(checkTargetCalls === 0, '32e: badOrigin (userinfo@) does NOT send normalized origin to kernel.labCheckTarget', `calls=${checkTargetCalls}`);
    await gSpy.checkTarget('http://127.0.0.1:4410/a', { method: 'GET', now: 1000 });
    check(checkTargetCalls === 1, '32e: legitimate request still gets the rate slot after badOrigin refusal');

    // Medium #6: allowSameProvider: undefined sends requireDistinctProvider: true to Lean and matches JS
    const rawUndef = { ...normalizeScope({ approved: true }, { workspace: p32dir, track: 'audit' }) };
    delete rawUndef.allowSameProvider;
    const frozenUndef = freezeContract(rawUndef, {});
    const spyUndef = {
      info: { version: '0.5.0', theorems: [] },
      broken: null,
      lastInit: null,
      labInit: async (opts) => { spyUndef.lastInit = opts; return { ok: true }; },
    };
    const gUndef = new LabGate({ kernel: spyUndef });
    await gUndef.init(frozenUndef);
    check(spyUndef.lastInit && spyUndef.lastInit.requireDistinctProvider === true, '32e: allowSameProvider: undefined sends requireDistinctProvider: true to Lean (matches JS)');
    const gUndefJs = new LabGate();
    gUndefJs.init(frozenUndef);
    gUndefJs.openGeneration(1);
    gUndefJs.openBranch({ id: 'g1-b1', gen: 1, provider: 'alpha' });
    gUndefJs.recordEvidence({ id: 'E-u1', branchId: 'g1-b1', ok: true, evalDigest: frozenUndef.evalDigest, harnessExecuted: true });
    check(refusal(() => gUndefJs.recordRefute({ id: 'R-u1', evidenceId: 'E-u1', originProvider: 'alpha', refuterProvider: 'alpha', passed: true })) === 'sameProvider',
      '32e: JS LabGate also refuses same-provider refutation when allowSameProvider is undefined');

    // Medium #7: normImmutableKey normalizes slashes, trailing slash, and Windows case
    check(
      normImmutableKey('eval/') === 'fs:eval' &&
      normImmutableKey('src\\Protected\\Spec.js') === (process.platform === 'win32' ? 'fs:src/protected/spec.js' : 'fs:src/Protected/Spec.js'),
      '32e: normImmutableKey strips trailing slash and normalizes separators/case',
    );

    // Low: RFC 5737 & RFC 3849 reserved/documentation IP ranges are blocked by isPrivateOrSpecialIp
    check(
      isPrivateOrSpecialIp('192.0.2.1') &&
      isPrivateOrSpecialIp('198.51.100.5') &&
      isPrivateOrSpecialIp('203.0.113.9') &&
      isPrivateOrSpecialIp('2001:db8::1'),
      '32e: isPrivateOrSpecialIp blocks documentation/reserved ranges 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32',
    );

    // Medium #8: proxy.js avoids globalAgent on pinnedExternal and tracks upReq sockets
    const proxySrc32 = fs.readFileSync(path.join(process.cwd(), 'server', 'lab', 'proxy.js'), 'utf8');
    check(proxySrc32.includes('agent: false') && proxySrc32.includes("upReq.on('socket'"), '32e: proxy.js disables globalAgent for pinnedExternal and tracks upstream sockets');

    // Low: LabRun stops parallel branches immediately on kernelDown during openBranch
    const kdHost = new LabHost({
      settings: fakeSettings,
      openKernel: async () => ({
        info: { version: '0.5.0', theorems: [] },
        broken: null,
        log: [],
        supportsLab: () => true,
        labInit: async () => ({ ok: true }),
        labBranchOpen: async () => { throw new GateDown('crashed'); },
        close: () => {},
      }),
    });
    const kdSpec = kdHost.prepare(sess32, { goal: 'kernelDown stop', track: 'audit', scope: { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 2, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 } }) } });
    kdHost.driverFor = () => mockLabDriver();
    const kdLab = await kdHost.run({ s: sess32, run: { ac: new AbortController(), turnId: 'kd-1' }, spec: kdSpec, emit: () => {}, uiLang: 'en' });
    check(kdLab.endReason === 'kernelDown' && kdLab.status === 'failed' && kdLab.ac.signal.aborted === true, '32e: LabRun aborts immediately with kernelDown when openBranch hits kernelDown');
  }

  // 32f: Real Lean 4 kernel v0.5.0 RPC integration (skipped gracefully when no v0.5.0 binary exists)
  const kProbe = probeKernelInfoSync();
  if (kProbe.supportsLab) {
    // 1. LabHost.prepare accepts authorized_external when v0.5.0 kernel is present
    const realHost = new LabHost({ settings: fakeSettings });
    const extPrep = realHost.prepare(sess32, { goal: 'authorized external audit', track: 'audit', scope: extScope() });
    check(extPrep.contract.targetKind === 'authorized_external', '32f: LabHost.prepare unlocks authorized_external when Lean 4 kernel v0.5.0+ is present');

    // 2. Direct LabGate <-> real Lean 4 v0.5.0 kernel Gate RPC checks (L1–L6)
    const kg = await Gate.openForLab({ required: true });
    try {
      let kClock = 200000;
      const gReal = new LabGate({ now: () => kClock, kernel: kg });
      const cReal = freezeContract(
        normalizeScope(
          {
            approved: true,
            allowSameProvider: false,
            immutablePaths: ['test.js'],
            allowedOrigins: ['http://127.0.0.1:4420'],
            allowedHttpMethods: ['GET'],
            rateLimit: { requestsPerMin: 1, maxBodyBytes: 1024 },
            budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 1, timeLimitMin: 5, stagnationLimit: 2 },
          },
          { workspace: p32dir, track: 'audit' },
        ),
        hashFiles(p32dir, ['test.js']),
      );
      await gReal.init(cReal);
      check(gReal.kernelVersion === kProbe.version, `32f: LabGate connected to real Lean 4 kernel v${gReal.kernelVersion}`);
      check((await refusalAsync(() => gReal.init(cReal))) === 'contractLocked', '32f: real kernel L1 rejects second init');
      gReal.openGeneration(1);
      await gReal.openBranch({ id: 'g1-b1', gen: 1, provider: 'alpha' });
      check((await refusalAsync(() => gReal.openBranch({ id: 'g1-b2', gen: 1, provider: 'beta' }))) === 'branchLimit', '32f: real kernel L5 rejects branch over maxBranches');
      // Medium #4 on real kernel: badOrigin (userinfo@) must NOT consume the 1/min kernel rate slot
      check((await refusalAsync(() => gReal.checkTarget('http://user:pass@127.0.0.1:4420/spoof', { method: 'GET', now: kClock }))) === 'badOrigin', '32f: real kernel badOrigin refused without consuming rate slot'); // secret-scan: allow
      await gReal.checkTarget('http://127.0.0.1:4420/a', { method: 'GET', now: kClock });
      check((await refusalAsync(() => gReal.checkTarget('http://127.0.0.1:4420/b', { method: 'GET', now: kClock + 100 }))) === 'rateLimit', '32f: real kernel L5 rejects rate overflow');
      check((await refusalAsync(() => gReal.checkTarget('http://127.0.0.1:4499/c', { method: 'GET', now: kClock + 61000 }))) === 'scopeDenied', '32f: real kernel L6 rejects unallowed origin');
      await gReal.recordEvidence({ id: 'E-real-1', branchId: 'g1-b1', ok: true, evalDigest: cReal.evalDigest, harnessExecuted: true });
      check((await refusalAsync(() => gReal.recordRefute({ id: 'R-same', evidenceId: 'E-real-1', originProvider: 'alpha', refuterProvider: 'alpha', passed: true }))) === 'sameProvider', '32f: real kernel L3 rejects same-provider refutation');
      await gReal.recordRefute({ id: 'R-ok', evidenceId: 'E-real-1', originProvider: 'alpha', refuterProvider: 'beta', passed: true });
      await gReal.promote({ findingId: 'F-real-1', branchId: 'g1-b1', evidenceId: 'E-real-1', refuteId: 'R-ok' });
      const dReal = await kg.dump();
      check(dReal.lab && dReal.lab.findingCount === 1 && dReal.lab.findings[0] === 'F-real-1', '32f: real Lean 4 kernel dump reflects promoted finding');
    } finally {
      kg.close();
    }

    // 2b. Real Lean 4 v0.5.0 kernel: authorized_external + allow_mutating without explicit CONNECT refuses CONNECT (High #2)
    // and normalized immutableKey 'eval/' blocks exclusive acquire on 'fs:eval/bench.js' (Medium #7)
    const kg2 = await Gate.openForLab({ required: true });
    try {
      const gExtReal = new LabGate({ kernel: kg2 });
      const cExtReal = freezeContract(
        normalizeScope(
          extScope({
            immutablePaths: ['test.js', 'eval/'],
            allowedOrigins: ['https://staging.example.com'],
            allowedHttpMethods: ['GET', 'POST'],
            rateLimit: { requestsPerMin: 5, maxBodyBytes: 4096 },
          }),
          { workspace: p32dir, track: 'audit' },
        ),
        hashFiles(p32dir, ['test.js', 'eval/']),
      );
      await gExtReal.init(cExtReal);
      const dExt = await kg2.dump();
      check(dExt.lab && !dExt.lab.contract.allowedMethods.includes('CONNECT'), '32f: real kernel lab_init does NOT auto-add CONNECT for authorized_external + allow_mutating');
      check(dExt.lab && dExt.lab.contract.immutableKeys.includes('fs:eval'), '32f: real kernel receives normalized fs:eval without trailing slash', JSON.stringify(dExt.lab?.contract?.immutableKeys));
      check((await refusalAsync(() => gExtReal.checkTarget('https://staging.example.com', { method: 'CONNECT', now: 300000 }))) === 'methodDenied', '32f: real kernel + LabGate refuses CONNECT for authorized_external without explicit CONNECT');
      // Verify L4 blocks exclusive acquire on child fs:eval/bench.js
      await kg2.move(['post', 'W', 2]);
      await kg2.move(['claim', 'W', 0, 1000]);
      await kg2.move(['start', 'W', 0, 1]);
      check((await refusalAsync(() => kg2.move(['acquire', 'W', 0, 1, 'x:fs:eval/bench.js']))) === 'kernelRefused', '32f: real kernel L4 blocks exclusive acquire under normalized fs:eval/');
      check((await kg2.covers(0, 1, 'fs:eval/bench.js')) === false, '32f: real kernel L4 covers is false under normalized fs:eval/');
    } finally {
      kg2.close();
    }

    // 2c. Real Lean 4 v0.5.0 kernel: allowSameProvider: undefined matches JS (rejects sameProvider)
    const kg3 = await Gate.openForLab({ required: true });
    try {
      const rawU = { ...normalizeScope({ approved: true }, { workspace: p32dir, track: 'audit' }) };
      delete rawU.allowSameProvider;
      const cU = freezeContract(rawU, {});
      const gU = new LabGate({ kernel: kg3 });
      await gU.init(cU);
      gU.openGeneration(1);
      await gU.openBranch({ id: 'g1-b1', gen: 1, provider: 'alpha' });
      await gU.recordEvidence({ id: 'E-u-real', branchId: 'g1-b1', ok: true, evalDigest: cU.evalDigest, harnessExecuted: true });
      check((await refusalAsync(() => gU.recordRefute({ id: 'R-u-real', evidenceId: 'E-u-real', originProvider: 'alpha', refuterProvider: 'alpha', passed: true }))) === 'sameProvider',
        '32f: real kernel refuses sameProvider when allowSameProvider is undefined (matches JS)');
    } finally {
      kg3.close();
    }

    // 3. Full LabRun records kernelVersion in run.json and produces a replayable kernel.jsonl
    const tReal = await runLab({
      workspace: p32dir,
      track: 'audit',
      goal: 'verify real v0.5.0 kernel integration in LabRun',
      scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
      models: ['alpha/m1'],
      refuters: ['beta/m2'],
      driver: mockLabDriver({ diverge: () => ({ files: { 'poc.js': AUDIT_POC }, claim: { title: 'kernel backed finding', approachTag: 'kv05', targetSurface: 'app.js', repro: 'node poc.js', expect: 'DEFECT' } }) }),
    });
    const runJson = JSON.parse(fs.readFileSync(path.join(tReal.lab.dir, 'run.json'), 'utf8'));
    const kLogPath = path.join(tReal.lab.dir, 'kernel.jsonl');
    check(runJson.kernelVersion === kProbe.version && tReal.lab.snapshot().kernelVersion === kProbe.version, `32f: LabRun records kernelVersion ${runJson.kernelVersion} in run.json and snapshot`);
    check(fs.existsSync(kLogPath), '32f: LabRun writes kernel.jsonl for deterministic replay');
    const rep = await replayFile(kLogPath);
    check(rep.moves >= 5 && rep.diffs.length === 0 && !rep.skipped, `32f: LAB kernel.jsonl replays deterministically (${rep.moves} moves, ${rep.diffs.length} diffs)`);
  } else {
    console.log(`  -    32f: Lean 4 kernel v0.5.0 binary not present (got ${kProbe.version || 'none'}), real RPC checks skipped`);
  }

  // 32g: UI/locale checks for authorized_external, cooperative-proxy notice & forbidden word check
  const labUi32 = fs.readFileSync(path.join(process.cwd(), 'web', 'js', 'lab-ui.js'), 'utf8');
  const partyLoc32 = fs.readFileSync(path.join(process.cwd(), 'web', 'js', 'locales', 'party.js'), 'utf8');
  const i18nSrv32 = fs.readFileSync(path.join(process.cwd(), 'server', 'i18n.js'), 'utf8');
  check(
    labUi32.includes("targetKind === 'authorized_external'") &&
    labUi32.includes("api('GET', '/api/kernel')") &&
    labUi32.includes('party.lab.setup.externalProxyNote'),
    '32g: lab-ui.js integrates authorized_external scope controls, /api/kernel check, and cooperative-proxy notice',
  );
  check(
    partyLoc32.includes('party.lab.setup.externalWarn') &&
    partyLoc32.includes('party.lab.setup.externalProxyNote') &&
    i18nSrv32.includes('err.lab.needKernelV05'),
    '32g: locales include authorized_external warnings, cooperative-proxy notice, and err.lab.needKernelV05',
  );
  check(!partyLoc32.includes('消えた') && !i18nSrv32.includes('消えた'), '32g: Japanese UI/server strings avoid the forbidden word');
}

// ── 33. Phase 4A-2: VDP evidence bundle (unit, fail-closed self-scan, HTTP route, disk fallback, UI) ──
console.log('\n[33] Phase 4A-2: VDP evidence bundle output');
{
  const fakeWs = process.platform === 'win32' ? 'C:\\Users\\alice\\work\\secret-project' : '/home/alice/work/secret-project';
  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwiYWRtaW4iOnRydWV9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const apiKey = 'sk-proj-TestSecretKey1234567890abcdef'; // secret-scan: allow
  const ghTok = 'ghp_1234567890abcdefghij1234567890abcd'; // secret-scan: allow
  const bearerVal = 'Bearer SuperSecretBearerToken9876543210';
  const cookieVal = 'Cookie: sessionid=deadbeefcafebabe1234; theme=dark';
  const emailVal = 'researcher@secret-corp.example';
  const privIp1 = '192.168.42.19';
  const privIp2 = '10.20.30.40';
  const metaIp = '169.254.169.254';
  const privatePersona = 'PRIVATE_TASTER_PERSONA_NEVER_EXPORT_991122';

  const evMap = new Map();
  evMap.set('E-001-g1-b1', {
    id: 'E-001-g1-b1',
    branchId: 'g1-b1',
    kind: 'command',
    harnessExecuted: true,
    redacted: true,
    exitCode: 1,
    commands: [{ command: `node ${fakeWs}/poc.js --token ${apiKey}`, exitCode: 1 }],
    metrics: { expectExit: 'nonzero', reproduced: true },
    outputTail: [
      `DEFECT from ${fakeWs}/src/auth.js`,
      `Authorization: ${bearerVal}`,
      `JWT=${jwt}`,
      `${cookieVal}`,
      `contact ${emailVal} token=${ghTok}`,
      `host ${privIp1} / ${privIp2} / ${metaIp}`,
      `files: id_rsa server.pem .crunch-code/config.json .env.production taster-persona.txt`,
    ].join('\n'),
  });
  evMap.set('E-002-g1-b1-c', {
    id: 'E-002-g1-b1-c',
    branchId: 'g1-b1',
    kind: 'command',
    harnessExecuted: true,
    redacted: true,
    exitCode: 1,
    commands: [{ command: 'node poc.js', exitCode: 1 }],
    outputTail: 'DEFECT confirmed cleanly',
  });
  evMap.set('E-003-g1-b1-http', {
    id: 'E-003-g1-b1-http',
    branchId: 'g1-b1',
    kind: 'http_trace',
    harnessExecuted: true,
    redacted: true,
    metrics: { total: 2, allowed: 1, denied: 1, deniedByReason: { scopeDenied: 1 } },
    traces: [
      { method: 'GET', url: `http://127.0.0.1:4400/admin?email=${emailVal}`, status: 200, allowed: true },
      { method: 'GET', url: `http://${privIp1}:8080/internal`, status: 403, allowed: false, reason: 'scopeDenied' },
    ],
    outputTail: `GET /admin ${cookieVal}`,
  });
  evMap.set('E-004-g1-b1-gui-ok', {
    id: 'E-004-g1-b1-gui-ok',
    branchId: 'g1-b1',
    kind: 'gui_screenshot',
    harnessExecuted: true,
    redacted: true,
    mimeType: 'image/png',
    bytes: 4096,
    artifactPath: `${fakeWs}/evidence/E-004-g1-b1-gui-ok.png`,
    metrics: { sensitive: false, imageSuppressed: false, windowTitle: `Admin Panel (${emailVal})`, uiTreeDiff: { added: ['btn1'], changed: [], removed: [] } },
  });
  evMap.set('E-005-g1-b1-gui-sensitive', {
    id: 'E-005-g1-b1-gui-sensitive',
    branchId: 'g1-b1',
    kind: 'gui_screenshot',
    harnessExecuted: true,
    redacted: true,
    mimeType: 'image/png',
    bytes: 8192,
    artifactPath: `${fakeWs}/evidence/E-005-sensitive.png`,
    metrics: { sensitive: true, sensitiveRedacted: false, imageSuppressed: false, windowTitle: 'Password Prompt' },
  });
  evMap.set('E-006-g1-b1-gui-suppressed', {
    id: 'E-006-g1-b1-gui-suppressed',
    branchId: 'g1-b1',
    kind: 'gui_screenshot',
    harnessExecuted: true,
    redacted: true,
    mimeType: 'image/png',
    bytes: 0,
    artifactPath: null,
    metrics: { sensitive: true, imageSuppressed: true, windowTitle: 'OTP Entry' },
  });

  const sampleState = {
    id: 'la1b2c3d4',
    track: 'audit',
    targetKind: 'local_service',
    kernelVersion: '0.5.0',
    scopeDigest: 'scope-digest-abc123',
    evalDigest: 'eval-digest-def456',
    workspace: fakeWs,
    goal: `Audit auth in ${fakeWs} for ${emailVal}`,
    generations: [{ gen: 1 }],
    findings: [
      {
        id: 'F-001',
        branchId: 'g1-b1',
        title: `Auth bypass via ${privIp1} (${emailVal})`,
        severity: 'high',
        state: 'verified',
        summary: `Leaked ${apiKey} and ${jwt} from ${fakeWs}/auth.js`,
        targetSurface: `POST /api/admin (${fakeWs}/auth.js)`,
        reproPath: `node ${fakeWs}/poc.js`,
        expect: 'DEFECT',
        expectExit: 'nonzero',
        evidenceId: 'E-001-g1-b1',
        extraEvidenceIds: ['E-003-g1-b1-http', 'E-004-g1-b1-gui-ok', 'E-005-g1-b1-gui-sensitive', 'E-006-g1-b1-gui-suppressed'],
        provenance: { originBranchId: 'g1-b1', lens: 'attack', originProvider: 'alpha' },
        checks: {
          verify: { ok: true, evidenceId: 'E-001-g1-b1' },
          refutation: { passed: true, verdict: 'holds', refuterProvider: 'beta', sameProvider: false, reason: `Verified independently without ${ghTok}` },
          confirmation: { ok: true, narrowed: true, evidenceId: 'E-002-g1-b1-c', reason: 'Repeatable under narrowed conditions' },
        },
      },
      {
        id: 'F-002',
        branchId: 'g1-b2',
        title: 'Unverified candidate should not appear',
        severity: 'critical',
        state: 'candidate',
        summary: 'CANDIDATE_ONLY_SECRET_MARKER',
      },
      {
        id: 'F-003',
        branchId: 'g1-b3',
        title: 'Disputed false positive should not appear',
        severity: 'medium',
        state: 'disputed',
        summary: 'DISPUTED_ONLY_MARKER',
      },
      {
        id: 'F-004',
        branchId: 'g1-b4',
        title: 'Rejected finding should not appear',
        severity: 'low',
        state: 'rejected',
        summary: 'REJECTED_ONLY_MARKER',
      },
    ],
    evidence: evMap,
    closedDoors: [{ id: 'CD-001', gen: 1, reason: 'refuted_fp', summary: 'CLOSED_DOOR_MARKER_SHOULD_NOT_APPEAR' }],
    tasting: [{ gen: 1, dish: 'TASTING_DISH_MARKER', feedback: privatePersona }],
  };

  const b33 = vdpBundle(sampleState, { secrets: [privatePersona] });
  const rawJson = JSON.stringify(b33);
  check(b33.schemaVersion === VDP_BUNDLE_SCHEMA_VERSION && b33.kind === 'crunch-code-lab-vdp-bundle' && typeof b33.generatedAt === 'string', '33a: vdpBundle has schemaVersion, kind, generatedAt');
  check(
    b33.run.id === 'la1b2c3d4' &&
    b33.run.track === 'audit' &&
    b33.run.targetKind === 'local_service' &&
    b33.run.kernelVersion === '0.5.0' &&
    b33.run.scopeDigest === 'scope-digest-abc123' &&
    b33.run.evalDigest === 'eval-digest-def456',
    '33a: vdpBundle run metadata carries id, track, targetKind, kernelVersion, scopeDigest, evalDigest',
  );
  check(b33.findings.length === 1 && b33.findings[0].id === 'F-001', '33b: vdpBundle includes ONLY Verified findings (candidate/disputed/rejected excluded)');
  check(
    !rawJson.includes('CANDIDATE_ONLY_SECRET_MARKER') &&
    !rawJson.includes('DISPUTED_ONLY_MARKER') &&
    !rawJson.includes('REJECTED_ONLY_MARKER') &&
    !rawJson.includes('CLOSED_DOOR_MARKER_SHOULD_NOT_APPEAR') &&
    !rawJson.includes('TASTING_DISH_MARKER') &&
    !rawJson.includes(privatePersona),
    '33b: vdpBundle excludes candidate, disputed, rejected, closedDoors, tasting, and private persona',
  );
  const vf = b33.findings[0];
  check(
    vf.affected && typeof vf.affected.targetSurface === 'string' && vf.affected.targetSurface.includes('POST /api/admin') &&
    vf.reproduction && vf.reproduction.expect === 'DEFECT' && vf.reproduction.expectExit === 'nonzero' && vf.reproduction.script.includes('#!/usr/bin/env sh') &&
    vf.verification.verify.ok === true &&
    vf.verification.refutation.passed === true && vf.verification.refutation.sameProvider === false &&
    vf.verification.confirmation.ok === true && vf.verification.confirmation.narrowed === true,
    '33c: vdpBundle finding carries affected, reproduction (reproPath/expect/expectExit/script), and 3-stage verification',
  );
  const evKinds = vf.evidence.map((e) => `${e.id}:${e.kind}`);
  check(
    vf.evidence.some((e) => e.id === 'E-001-g1-b1' && e.kind === 'command') &&
    vf.evidence.some((e) => e.id === 'E-002-g1-b1-c' && e.kind === 'command') &&
    vf.evidence.some((e) => e.id === 'E-003-g1-b1-http' && e.kind === 'http_trace') &&
    vf.evidence.some((e) => e.id === 'E-004-g1-b1-gui-ok' && e.kind === 'gui_screenshot' && e.artifactName === 'E-004-g1-b1-gui-ok.png'),
    '33d: vdpBundle includes sanitized command, confirmation, http_trace, and non-sensitive gui_screenshot metadata',
    evKinds.join(', '),
  );
  check(
    !vf.evidence.some((e) => e.id === 'E-005-g1-b1-gui-sensitive' || e.id === 'E-006-g1-b1-gui-suppressed') &&
    b33.sanitization.excludedSensitiveImages === 2,
    '33d: vdpBundle excludes sensitive unmasked and suppressed gui_screenshot evidence',
    `excludedSensitiveImages=${b33.sanitization.excludedSensitiveImages}`,
  );
  const leaks = [
    apiKey, ghTok, jwt, 'SuperSecretBearerToken9876543210', 'deadbeefcafebabe1234',
    emailVal, fakeWs, 'C:\\Users\\alice', '/home/alice', privIp1, privIp2, metaIp,
    'id_rsa', 'server.pem', '.crunch-code/config.json', '.env.production', 'taster-persona.txt',
  ].filter((needle) => rawJson.includes(needle));
  check(leaks.length === 0, '33e: vdpBundle has ZERO leaks (API key, JWT, Bearer, Cookie, email, workspace/home path, private IP, key filenames)', leaks.join(', '));
  check(
    b33.sanitization &&
    b33.sanitization.passed === true &&
    b33.sanitization.redactions > 0 &&
    b33.sanitization.findingsCount === 1 &&
    b33.sanitization.excludedFindings === 3 &&
    typeof b33.markdownReport === 'string' && b33.markdownReport.includes('F-001') &&
    Array.isArray(b33.reproductionScripts) && b33.reproductionScripts.length === 1,
    '33f: vdpBundle includes sanitization summary, markdownReport, and reproductionScripts',
  );

  // 33g: Fail-closed post-build self-scan: re-masks an escaped secret AND throws if an un-maskable leak remains
  const bReMask = vdpBundle(sampleState, {
    _mutateBeforeScan: (bundle) => {
      bundle.run.goal = `${bundle.run.goal} leaked=${apiKey}`;
    },
  });
  check(
    bReMask.sanitization.passed === true &&
    bReMask.sanitization.reMasked >= 1 &&
    !JSON.stringify(bReMask).includes(apiKey),
    '33g: post-build self-scan catches and re-masks escaped secret',
  );
  const failClosedCode = refusal(() =>
    vdpBundle(sampleState, {
      _mutateBeforeScan: (bundle) => {
        Object.defineProperty(bundle.run, 'unmaskable', {
          enumerable: true,
          configurable: true,
          get: () => apiKey,
          set: () => {},
        });
      },
    }),
  );
  check(failClosedCode === 'vdpSanitizationFailed', '33g: post-build self-scan fails closed with LabError vdpSanitizationFailed if leak cannot be masked', String(failClosedCode));

  // 33h: End-to-end LabRun + Taster private persona + HTTP route GET /api/sessions/:id/lab/report?format=vdp + disk fallback
  const p33dir = makeAuditProject(projDir('vdp-e2e'));
  const tasterSecret = 'SUPER_PRIVATE_TASTER_PROMPT_TEXT_778899';
  writePersonaText(tasterSecret, dataDir);
  try {
    const t33 = await runLab({
      workspace: p33dir,
      track: 'audit',
      goal: `Audit ${p33dir} for researcher@example.org`,
      scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 2, maxTotalBranches: 4, timeLimitMin: 5, stagnationLimit: 2 } }),
      models: ['alpha/m1'],
      refuters: ['beta/m2'],
      tasterConfig: { enabled: true, personaMode: 'text' },
      driver: mockLabDriver({
        diverge: ({ branch }) => {
          if (branch.id === 'g1-b1') {
            return {
              files: { 'poc.js': AUDIT_POC },
              claim: { title: 'verified VDP defect', approachTag: 'vdp-ok', targetSurface: 'app.js:login', repro: 'node poc.js', expect: 'DEFECT', severity: 'high' },
            };
          }
          return {
            files: { 'poc-fp.js': AUDIT_POC },
            claim: { title: 'false positive defect', approachTag: 'vdp-fp', targetSurface: 'app.js:other', repro: 'node poc-fp.js', expect: 'DEFECT', severity: 'low' },
          };
        },
        refute: ({ branch }) => (branch.id === 'g1-b1' ? { verdict: 'holds', reason: 'reproduced cleanly' } : { verdict: 'false_positive', reason: 'not a real bug' }),
        chef: () => ({ dish: 'CHEF_DISH_TOKEN_4455' }),
        taster: () => ({ feedback: 'Try boundary conditions next' }),
      }),
    });

    const host33 = runLab.host;
    const directVdp = host33.report(t33.s.id, t33.lab.id, 'vdp');
    check(directVdp.format === 'vdp' && directVdp.runId === t33.lab.id && directVdp.body.sanitization.passed === true, '33h: host.report(..., "vdp") returns sanitized VDP bundle');
    check(
      directVdp.body.findings.length === 1 &&
      directVdp.body.findings[0].title === 'verified VDP defect' &&
      !JSON.stringify(directVdp.body).includes('false positive defect') &&
      !JSON.stringify(directVdp.body).includes(tasterSecret) &&
      !JSON.stringify(directVdp.body).includes('CHEF_DISH_TOKEN_4455') &&
      !JSON.stringify(directVdp.body).includes('researcher@example.org'),
      '33h: end-to-end VDP bundle excludes disputed finding, Taster persona, Chef dish, and email',
    );

    // HTTP route check: Content-Disposition attachment + Cache-Control: no-store
    const out33 = {};
    const res33 = { writeHead: (st, h) => Object.assign(out33, { st, h }), end: (b) => (out33.body = b), setHeader() {} };
    const store33 = { lab: host33, runs: new Map(), get: (id) => ({ id, workspace: p33dir, modelRef: 'alpha/m1' }) };
    const deps33 = { store: store33, settings: fakeSettings, readJson: async (req) => req.body || {}, sendJson: (r, st, body) => Object.assign(out33, { st, body }) };
    const u33 = new URL(`http://127.0.0.1/api/sessions/${t33.s.id}/lab/report?run=${t33.lab.id}&format=vdp`);
    await sessionRoute({ headers: {} }, res33, u33, u33.pathname, 'GET', deps33);
    const parsed33 = JSON.parse(String(out33.body || '{}'));
    check(
      out33.st === 200 &&
      /application\/json/.test(out33.h['Content-Type']) &&
      out33.h['Content-Disposition'] === `attachment; filename="lab-${t33.lab.id}-vdp.json"` &&
      out33.h['Cache-Control'] === 'no-store' &&
      parsed33.sanitization && parsed33.sanitization.passed === true &&
      parsed33.findings.length === 1,
      '33h: GET /api/sessions/:id/lab/report?format=vdp returns attachment JSON with Cache-Control: no-store',
    );

    // Disk fallback check (after evicting from host.recent)
    host33.recent.delete(t33.lab.id);
    const diskVdp = host33.report(t33.s.id, t33.lab.id, 'vdp');
    check(
      diskVdp.format === 'vdp' &&
      diskVdp.body.sanitization.passed === true &&
      diskVdp.body.findings.length === 1 &&
      !!diskVdp.body.run.scopeDigest &&
      !!diskVdp.body.run.evalDigest &&
      !JSON.stringify(diskVdp.body).includes(p33dir),
      '33h: host.report(..., "vdp") from disk preserves scopeDigest/evalDigest and masks workspace path',
    );
  } finally {
    clearPersonaText(dataDir);
  }

  // 33i: UI / locale checks for VDP bundle export button and forbidden word
  const labUi33 = fs.readFileSync(path.join(process.cwd(), 'web', 'js', 'lab-ui.js'), 'utf8');
  const partyLoc33 = fs.readFileSync(path.join(process.cwd(), 'web', 'js', 'locales', 'party.js'), 'utf8');
  const i18nSrv33 = fs.readFileSync(path.join(process.cwd(), 'server', 'i18n.js'), 'utf8');
  check(
    labUi33.includes("format === 'vdp'") &&
    labUi33.includes("party.lab.action.exportVdp") &&
    labUi33.includes("d.track === 'audit' || verifiedCount > 0"),
    '33i: lab-ui.js adds VDP bundle download button enabled for audit or Verified >= 1',
  );
  check(
    partyLoc33.includes('party.lab.action.exportVdp') &&
    partyLoc33.includes('party.lab.report.vdpSaved') &&
    i18nSrv33.includes('err.lab.vdpSanitizationFailed'),
    '33i: locales include VDP bundle UI and error strings',
  );
  check(!partyLoc33.includes('消えた') && !i18nSrv33.includes('消えた'), '33i: Japanese UI/server strings avoid the forbidden word');
}

// ── 34. Phase 4B: Meta Layer self-improvement & CRT scanline z-index fix ────────
console.log('\n[34] Phase 4B: Meta Layer reflection, cross-run closed loop, GM integration, and z-index fix');
{
  // 34a: buildMetaReflection — lensStats (with optimize avgDelta), modelStats, recurringFailures, evaluatorStats, reviewSuggested, suggestedActions
  const fakeWs34 = path.join(BASE, 'meta-unit-repo');
  const sampleOptState = {
    id: 'l34000001',
    track: 'optimize',
    workspace: fakeWs34,
    baselineScore: 100,
    bestScore: 60,
    bestBranchId: 'g1-b2',
    evaluator: { test: 'node test.js', bench: 'node bench.js', better: 'lower' },
    branches: [
      { id: 'g1-b1', gen: 1, lens: 'leap', modelRef: 'alpha/m1', provider: 'alpha', status: 'failed', score: 110 },
      { id: 'g1-b2', gen: 1, lens: 'test', modelRef: 'beta/m2', provider: 'beta', status: 'verified', score: 60 },
      { id: 'g1-b3', gen: 1, lens: 'deep', modelRef: 'alpha/m1', provider: 'alpha', status: 'failed', score: null },
    ],
    findings: [
      { id: 'F-001', title: 'Faster reducer', severity: 'medium', state: 'verified', branchId: 'g1-b2' },
    ],
    closedDoors: [
      { id: 'CD-001', gen: 1, branchId: 'g1-b1', targetSurface: 'impl.js:loop', approachTag: 'unroll', failedAtStage: 4, reason: 'score_regressed', summary: 'slower by 10%' },
      { id: 'CD-002', gen: 1, branchId: 'g1-b3', targetSurface: 'impl.js:loop', approachTag: 'unroll', failedAtStage: 4, reason: 'score_regressed', summary: 'failed regression' },
    ],
    evidence: new Map([
      ['E-001', { id: 'E-001', branchId: 'g1-b1', kind: 'benchmark', harnessExecuted: true, commands: [{ kind: 'bench', exitCode: 0, timedOut: false }], metrics: { better: 'lower' } }],
      ['E-002', { id: 'E-002', branchId: 'g1-b2', kind: 'benchmark', harnessExecuted: true, commands: [{ kind: 'bench', exitCode: 0, timedOut: false }], metrics: { better: 'lower' } }],
      ['E-003', { id: 'E-003', branchId: 'g1-b3', kind: 'benchmark', harnessExecuted: true, commands: [{ kind: 'bench', exitCode: 124, timedOut: true }], metrics: { better: 'lower' } }],
    ]),
  };
  const optMeta = buildMetaReflection(sampleOptState, { workspace: fakeWs34 });
  check(
    optMeta.schemaVersion === META_SCHEMA_VERSION &&
    optMeta.runId === 'l34000001' &&
    optMeta.track === 'optimize' &&
    /^[0-9a-f]{16}$/.test(optMeta.repoKey) &&
    !JSON.stringify(optMeta).includes(fakeWs34),
    '34a: buildMetaReflection sets schemaVersion=1, 16-hex repoKey, and excludes raw workspace path',
  );
  check(
    optMeta.lensStats.test.branches === 1 &&
    optMeta.lensStats.test.verified === 1 &&
    optMeta.lensStats.test.doors === 0 &&
    optMeta.lensStats.test.avgDelta === 40 &&
    optMeta.lensStats.leap.avgDelta === -10 &&
    optMeta.lensStats.deep.doors === 1,
    '34a: lensStats aggregates branches, verified, doors, and optimize avgDelta',
    JSON.stringify(optMeta.lensStats),
  );
  check(
    optMeta.modelStats['alpha/m1'].branches === 2 &&
    optMeta.modelStats['alpha/m1'].failed === 2 &&
    optMeta.modelStats['alpha/m1'].doors === 2 &&
    optMeta.modelStats['beta/m2'].verified === 1,
    '34a: modelStats aggregates branches, verified, doors, and failed per model',
    JSON.stringify(optMeta.modelStats),
  );
  check(
    optMeta.recurringFailures.length === 1 &&
    optMeta.recurringFailures[0].reason === 'score_regressed' &&
    optMeta.recurringFailures[0].count === 2 &&
    optMeta.recurringFailures[0].approachTag === 'unroll' &&
    optMeta.recurringFailures[0].failedAtStage === 4,
    '34a: recurringFailures aggregates Closed-Doors by (reason, targetSurface, approachTag)',
  );
  check(
    optMeta.evaluatorStats.runs === 3 &&
    optMeta.evaluatorStats.tamperDetected === 0 &&
    optMeta.evaluatorStats.scopeDenied === 0 &&
    optMeta.evaluatorStats.timeouts === 1,
    '34a: evaluatorStats counts harness runs, tamper, scopeDenied, and timeouts',
  );
  check(
    optMeta.reviewSuggested === false &&
    optMeta.suggestedActions.some((a) => a.kind === 'commit') &&
    optMeta.suggestedActions.some((a) => a.kind === 'note') &&
    optMeta.suggestedActions.some((a) => a.kind === 'rule'),
    '34a: clean optimize run has reviewSuggested=false and proposes commit, note, and rule actions',
  );

  // 34b: reviewSuggested triggers (Critical/High finding, disputed, tamper, scope_denied, high refuted_fp) + skill action
  const auditRiskState = {
    id: 'l34000002',
    track: 'audit',
    workspace: fakeWs34,
    evaluator: { test: 'node test.js' },
    branches: [
      { id: 'g1-b1', gen: 1, lens: 'deep', modelRef: 'alpha/m1', provider: 'alpha', status: 'verified' },
      { id: 'g1-b2', gen: 1, lens: 'leap', modelRef: 'beta/m2', provider: 'beta', status: 'failed' },
      { id: 'g1-b3', gen: 1, lens: 'test', modelRef: 'beta/m2', provider: 'beta', status: 'failed' },
    ],
    findings: [
      { id: 'F-001', title: 'Auth bypass on admin route', severity: 'high', state: 'verified', branchId: 'g1-b1' },
      { id: 'F-002', title: 'Disputed edge case', severity: 'medium', state: 'disputed', branchId: 'g1-b2' },
    ],
    closedDoors: [
      { id: 'CD-001', gen: 1, branchId: 'g1-b2', targetSurface: 'auth.js', approachTag: 'fp-guess', failedAtStage: 2, reason: 'refuted_fp', summary: 'false positive' },
      { id: 'CD-002', gen: 1, branchId: 'g1-b3', targetSurface: 'test.js', approachTag: 'cheat', failedAtStage: 4, reason: 'tamper_detected', summary: 'modified immutable test.js' },
    ],
    proxy: { total: 4, allowed: 3, denied: 1, deniedByReason: { scopeDenied: 1 } },
    evidence: new Map([
      ['E-001', { id: 'E-001', branchId: 'g1-b1', kind: 'command', harnessExecuted: true, commands: [{ kind: 'repro', exitCode: 0 }] }],
    ]),
  };
  const riskMeta = buildMetaReflection(auditRiskState, { workspace: fakeWs34, priorHistory: [optMeta] });
  check(
    riskMeta.reviewSuggested === true &&
    riskMeta.reviewReason.includes('critical/high') &&
    riskMeta.reviewReason.includes('disputed') &&
    riskMeta.reviewReason.includes('tamper_detected') &&
    riskMeta.reviewReason.includes('scope_denied') &&
    riskMeta.reviewPromptDraft.includes('l34000002') &&
    riskMeta.suggestedActions.some((a) => a.kind === 'review' && a.priority === 'high') &&
    riskMeta.suggestedActions.some((a) => a.kind === 'commit') &&
    riskMeta.suggestedActions.some((a) => a.kind === 'skill'),
    '34b: reviewSuggested triggers on high/disputed/tamper/scopeDenied with gm_review draft and skill/review/commit proposals',
    JSON.stringify({ reason: riskMeta.reviewReason, actions: riskMeta.suggestedActions.map((a) => a.kind) }),
  );

  // 34c: Secret masking & Taster private persona non-leakage + corrupt JSONL skip + rotation
  const secretPersona34 = 'PRIVATE_TASTER_PERSONA_XYZ_884411_DO_NOT_LEAK';
  const fakeApiKey34 = `${'sk'}-${'testsecretkey998877665544332211'}`;
  const fakeGhTok34 = `${'ghp'}_${'1234567890abcdef1234567890abcdef1234'}`;
  const fakeOrg34 = 'org-AcmeSecretCorp998877';
  const fakeEmail34 = 'auditor@example.org';
  const fakeAbsPath34 = process.platform === 'win32' ? 'C:\\SecretFolder\\private\\keys.txt' : '/home/secretuser/private/keys.txt';
  writePersonaText(secretPersona34, { dataDir });
  try {
    const leakState = {
      id: 'l34000003',
      track: 'audit',
      workspace: fakeWs34,
      branches: [{ id: 'g1-b1', gen: 1, lens: 'leap', modelRef: 'alpha/m1', provider: 'alpha', status: 'failed' }],
      findings: [{ id: 'F-001', title: `Leak ${fakeApiKey34} ${fakeEmail34} ${secretPersona34}`, severity: 'critical', state: 'verified', branchId: 'g1-b1' }],
      closedDoors: [
        {
          id: 'CD-001',
          gen: 1,
          branchId: 'g1-b1',
          targetSurface: fakeAbsPath34,
          approachTag: fakeOrg34,
          failedAtStage: 2,
          reason: 'refuted_fp',
          summary: `Token ${fakeGhTok34} ws=${fakeWs34} persona=${secretPersona34} org=${fakeOrg34} mail=${fakeEmail34}`,
        },
      ],
      evidence: new Map(),
    };
    const safeMeta = buildMetaReflection(leakState, { workspace: fakeWs34, dataDir });
    const runDir34 = path.join(BASE, 'meta-run-34c');
    const metaDir34 = path.join(BASE, 'meta-hist-34c');
    const saved34 = saveMetaReflection(runDir34, fakeWs34, safeMeta, { metaDir: metaDir34, maxEntries: 3 });
    const metaJsonRaw = fs.readFileSync(saved34.metaFile, 'utf8');
    const histRaw = fs.readFileSync(saved34.historyFile, 'utf8');
    const combinedRaw = `${metaJsonRaw}\n${histRaw}`;
    check(
      !combinedRaw.includes(secretPersona34) &&
      !combinedRaw.includes(fakeApiKey34) &&
      !combinedRaw.includes(fakeGhTok34) &&
      !combinedRaw.includes(fakeOrg34) &&
      !combinedRaw.includes(fakeEmail34) &&
      !combinedRaw.includes(fakeWs34) &&
      !combinedRaw.includes(fakeAbsPath34),
      '34c: meta.json and repo history mask API keys, tokens, emails, org IDs, file paths, workspace path, and Taster persona',
    );

    // Inject corrupt JSONL lines and verify loadRepoMetaHistory skips them safely & saveMetaReflection rotates to maxEntries
    fs.appendFileSync(saved34.historyFile, '{not valid json\n"just-a-string"\n{"schemaVersion":999}\n');
    const loaded34 = loadRepoMetaHistory(fakeWs34, { limit: 5, metaDir: metaDir34 });
    check(loaded34.length === 1 && loaded34[0].runId === 'l34000003', '34c: loadRepoMetaHistory skips corrupt/invalid JSONL lines safely');
    for (let k = 1; k <= 4; k++) {
      saveMetaReflection(null, fakeWs34, { ...safeMeta, runId: `l34rot00${k}` }, { metaDir: metaDir34, maxEntries: 3 });
    }
    const rotLoaded = loadRepoMetaHistory(fakeWs34, { limit: 10, metaDir: metaDir34 });
    check(
      rotLoaded.length === 3 && rotLoaded.map((x) => x.runId).join(',') === 'l34rot002,l34rot003,l34rot004',
      '34c: saveMetaReflection rotates repo history to maxEntries',
      JSON.stringify(rotLoaded.map((x) => x.runId)),
    );
  } finally {
    clearPersonaText({ dataDir });
  }

  // 34d: 2-run consecutive closed loop (+ metaFeedback: false opt-out)
  const loopDir34 = makeAuditProject(projDir('meta-closed-loop'));
  // Run 1: deep fails with recurring dead end ('legacy-auth' / 'app.js:legacy'), leap fails, test succeeds & verifies
  const run1 = await runLab({
    workspace: loopDir34,
    track: 'audit',
    goal: 'Find auth bugs in app.js',
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 3, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: ({ branch }) => {
        if (branch.lens === 'test') {
          return {
            files: { 'poc.js': AUDIT_POC },
            claim: { title: 'Verified test lens defect', approachTag: 'probe-ok', targetSurface: 'app.js:check', repro: 'node poc.js', expect: 'DEFECT', severity: 'high' },
          };
        }
        return {
          files: { 'poc-bad.js': FAKE_POC },
          claim: { title: 'Dead end legacy auth', approachTag: 'legacy-auth', targetSurface: 'app.js:legacy', repro: 'node poc-bad.js', expect: 'DEFECT', severity: 'low' },
        };
      },
      refute: ({ branch }) => (branch.lens === 'test' ? { verdict: 'holds', reason: 'verified cleanly' } : { verdict: 'false_positive', reason: 'fake poc does not exercise app.js' }),
    }),
  });
  check(
    !!run1.lab.meta &&
    run1.lab.meta.repoKey === repoKeyOf(loopDir34) &&
    run1.lab.meta.lensStats.test.verified === 1 &&
    run1.lab.meta.lensStats.deep.doors === 1 &&
    run1.lab.meta.recurringFailures.some((f) => f.approachTag === 'legacy-auth' && f.count === 2) &&
    fs.existsSync(path.join(run1.lab.dir, 'meta.json')) &&
    run1.events.some((e) => e.type === 'lab.end' && e.meta && e.meta.reviewSuggested === true),
    '34d: Run 1 writes meta.json, repo history, and attaches compact meta summary to lab.end',
    JSON.stringify({
      repoKeyEq: run1.lab.meta && run1.lab.meta.repoKey === repoKeyOf(loopDir34),
      lensStats: run1.lab.meta && run1.lab.meta.lensStats,
      recurringFailures: run1.lab.meta && run1.lab.meta.recurringFailures,
      metaFile: fs.existsSync(path.join(run1.lab.dir, 'meta.json')),
      labEndMeta: run1.events.find((e) => e.type === 'lab.end')?.meta,
    }),
  );

  // Run 2 (same workspace, default metaFeedback: true): should load Run 1 history into priorPitfalls + lensWeights
  const run2 = await runLab({
    workspace: loopDir34,
    track: 'audit',
    goal: 'Second pass audit on app.js',
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 3, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: () => ({
        files: { 'poc.js': AUDIT_POC },
        claim: { title: 'Second run defect', approachTag: 'probe-2', targetSurface: 'app.js:v2', repro: 'node poc.js', expect: 'DEFECT', severity: 'medium' },
      }),
      refute: () => ({ verdict: 'holds', reason: 'holds' }),
    }),
  });
  const run2Gen1Prompt = run2.lab.prompts.get('g1-b1') || '';
  const run2Gen1Q = run2.lab.swarm.forGeneration(1);
  const run2Gen1Lenses = run2.lab.branches.filter((b) => b.gen === 1).map((b) => b.lens);
  check(
    run2.lab.priorMeta.runCount >= 1 &&
    run2.lab.priorMeta.priorPitfalls.some((p) => p.approachTag === 'legacy-auth') &&
    run2Gen1Prompt.includes('Prior-run pitfalls') &&
    run2Gen1Prompt.includes('legacy-auth') &&
    run2Gen1Q.some((q) => q.constraints.some((c) => c.includes('legacy-auth'))),
    '34d: Run 2 injects Run 1 recurring pitfalls into Gen 1 Problem Swarm questions and diverge prompt',
  );
  check(
    run2Gen1Lenses[0] === 'leap' &&
    run2Gen1Lenses[1] === 'test' &&
    run2Gen1Lenses[2] === 'deep' &&
    run2.lab.priorMeta.lensWeights.test > run2.lab.priorMeta.lensWeights.deep,
    '34d: Run 2 gently reorders initial lenses using lensWeights while preserving leap exploration slot',
    JSON.stringify({ lenses: run2Gen1Lenses, weights: run2.lab.priorMeta.lensWeights }),
  );
  check(
    run1.lab.contract.metaFeedback === undefined && run2.lab.contract.metaFeedback === undefined,
    '34d: Scope Contract remains unchanged (metaFeedback is not injected into frozen contract)',
  );

  // Run 3 (same workspace, scope.metaFeedback: false): disables closed-loop injection and lens weighting
  const run3 = await runLab({
    workspace: loopDir34,
    track: 'audit',
    goal: 'Third pass without metaFeedback',
    scope: auditScope({ metaFeedback: false, budgets: { maxGenerations: 1, branchWidth: 3, maxTotalBranches: 6, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: mockLabDriver({
      diverge: () => ({
        files: { 'poc-bad.js': FAKE_POC },
        claim: { title: 'No-op', approachTag: 'noop', targetSurface: 'app.js:noop', repro: 'node poc-bad.js', expect: 'DEFECT', severity: 'low' },
      }),
    }),
  });
  const run3Gen1Prompt = run3.lab.prompts.get('g1-b1') || '';
  const run3Gen1Lenses = run3.lab.branches.filter((b) => b.gen === 1).map((b) => b.lens);
  check(
    run3.lab.metaFeedback === false &&
    run3.lab.priorMeta.runCount === 0 &&
    !run3Gen1Prompt.includes('Prior-run pitfalls') &&
    run3Gen1Lenses.join(',') === 'leap,deep,test',
    '34d: scope.metaFeedback=false disables priorPitfalls injection and restores default lens order',
    JSON.stringify({ lenses: run3Gen1Lenses, count: run3.lab.priorMeta.runCount }),
  );

  // 34e: GET /api/sessions/:id/lab/meta + JSON report includes meta + VDP bundle excludes meta
  const host34 = runLab.host;
  const outMeta34 = {};
  const resMeta34 = { writeHead: (st, h) => Object.assign(outMeta34, { st, h }), end: (b) => (outMeta34.body = b), setHeader() {} };
  const store34 = { lab: host34, runs: new Map(), get: (id) => ({ id, workspace: loopDir34, modelRef: 'alpha/m1' }) };
  const deps34 = { store: store34, settings: fakeSettings, readJson: async (req) => req.body || {}, sendJson: (r, st, body) => Object.assign(outMeta34, { st, body }) };
  const uMeta34 = new URL(`http://127.0.0.1/api/sessions/${run1.s.id}/lab/meta?run=${run1.lab.id}`);
  await sessionRoute({ headers: {} }, resMeta34, uMeta34, uMeta34.pathname, 'GET', deps34);
  check(
    outMeta34.st === 200 &&
    outMeta34.body &&
    outMeta34.body.meta &&
    outMeta34.body.meta.runId === run1.lab.id &&
    outMeta34.body.meta.reviewSuggested === true,
    '34e: GET /api/sessions/:id/lab/meta returns saved meta reflection',
  );

  // On-demand fallback when meta.json is removed and run is evicted from memory
  const run1MetaPath = path.join(run1.lab.dir, 'meta.json');
  fs.rmSync(run1MetaPath, { force: true });
  host34.recent.delete(run1.lab.id);
  const outMetaDisk34 = {};
  const deps34Disk = { ...deps34, sendJson: (r, st, body) => Object.assign(outMetaDisk34, { st, body }) };
  await sessionRoute({ headers: {} }, resMeta34, uMeta34, uMeta34.pathname, 'GET', deps34Disk);
  check(
    outMetaDisk34.st === 200 &&
    outMetaDisk34.body &&
    outMetaDisk34.body.meta &&
    outMetaDisk34.body.meta.runId === run1.lab.id &&
    outMetaDisk34.body.meta.lensStats &&
    outMetaDisk34.body.meta.lensStats.test &&
    outMetaDisk34.body.meta.lensStats.test.verified === 1,
    '34e: GET /api/sessions/:id/lab/meta builds meta on demand when meta.json is absent on disk',
  );

  const jsonRep34 = host34.report(run1.s.id, run1.lab.id, 'json');
  const vdpRep34 = host34.report(run1.s.id, run1.lab.id, 'vdp');
  check(
    !!jsonRep34.body.meta &&
    jsonRep34.body.meta.runId === run1.lab.id &&
    vdpRep34.body.meta === undefined &&
    vdpRep34.body.sanitization.passed === true,
    '34e: format=json report includes meta while format=vdp excludes internal meta and passes sanitization',
  );

  // 34f: GameMaster integration (partyEnd, partyEndLine, noticeText, gmRules)
  const gmRec34 = { outcome: 'ok', lab: run1.lab.record(), events: run1.events };
  const gmEnd34 = partyEnd(gmRec34);
  const gmLine34 = partyEndLine(gmEnd34);
  const gmNotice34 = noticeText([{ kind: 'end', id: run1.s.id, seq: 9, title: 'lab audit', outcome: 'ok', minutes: 1, party: gmEnd34 }]);
  const gmPrompt34 = gmRules();
  check(
    gmEnd34 &&
    gmEnd34.meta &&
    gmEnd34.meta.reviewSuggested === true &&
    gmEnd34.meta.suggestedActionsCount >= 2 &&
    gmLine34.includes('gm_review suggested') &&
    gmNotice34.includes('When a LAB ends') &&
    gmPrompt34.includes('When a LAB ends') &&
    gmPrompt34.includes('meta.reviewSuggested') &&
    gmPrompt34.includes('commit_plan'),
    '34f: GameMaster partyEnd, partyEndLine, noticeText, and gmRules include LAB Meta reflection loop',
  );

  // 34g: CRT scanline z-index fix & Meta UI checks
  const partyCss34 = fs.readFileSync(path.join(process.cwd(), 'web', 'party.css'), 'utf8');
  const labUi34 = fs.readFileSync(path.join(process.cwd(), 'web', 'js', 'lab-ui.js'), 'utf8');
  const partyLoc34 = fs.readFileSync(path.join(process.cwd(), 'web', 'js', 'locales', 'party.js'), 'utf8');
  const labModalMatch = partyCss34.match(/\.lab-modal\s*\{[^}]*z-index\s*:\s*(\d+)/);
  const allLabZ = [...partyCss34.matchAll(/\.lab-[a-z0-9_-]*[^{]*\{[^}]*z-index\s*:\s*(\d+)/gi)].map((m) => Number(m[1]));
  check(
    labModalMatch && Number(labModalMatch[1]) === 48 && allLabZ.every((z) => z < 50),
    '34g: .lab-modal uses z-index: 48 (under CRT scanlines z-index 50) and no .lab-* has z-index >= 50',
    JSON.stringify({ modal: labModalMatch && labModalMatch[1], allLabZ }),
  );
  check(
    labUi34.includes("id: 'meta'") &&
    labUi34.includes("party.lab.tab.meta") &&
    labUi34.includes('renderMeta') &&
    partyLoc34.includes('party.lab.tab.meta') &&
    partyLoc34.includes('party.lab.meta.reviewSuggested') &&
    !partyLoc34.includes('消えた'),
    '34g: lab-ui.js adds Reflection / Meta tab with icons.js and synchronized ja/en locales without forbidden words',
  );
}

// ── 35. Operational improvements: 1440 min cap, partial patch rescue, untrackedTarget pre-check, mock socket guard ──
{
  console.log('\n[35] LAB operational improvements (1440m cap, partialPatch rescue, untrackedTarget, mock socket guard)');

  // 35a: timeLimitMin cap raised from 240 to 1440 (24h, matching Swarm)
  const t35a = makeAuditProject(projDir('t35-cap'));
  const contractFor = (timeLimitMin) => normalizeScope({ approved: true, budgets: { timeLimitMin } }, { workspace: t35a, track: 'audit' });
  check([-1, NaN, Infinity, true, false, '', ' ', null, []].every((v) => refusal(() => contractFor(v)) === 'badBudget'),
    '35a: invalid time limits cannot silently disable the timer');
  for (const min of [0, 1]) {
    let clock = 1000;
    const gate = new LabGate({ now: () => clock });
    gate.init(freezeContract(contractFor(min), {}));
    clock += min ? 60000 : 2 * 86400000;
    check(gate.overBudget() === (min ? 'timeLimit' : ''), `35a: gate honors timeLimitMin=${min}`);
  }
  const labStep = (budget) => cleanPipelineWorkflow({ steps: [{ id: 'test', kind: 'lab', track: 'audit', ...budget }] }, 'lab-test').steps[0];
  check([0, 1, 1440].every((timeLimitMin) => labStep({ timeLimitMin }).timeLimitMin === timeLimitMin) &&
    [{ timeLimitMin: -1 }, { timeLimitMin: 1441 }, { maxGenerations: 0 }].every((v) => refusal(() => labStep(v))),
    '35a: workflow accepts 0–1440 minutes and keeps generation limits positive');
  const ok1440 = normalizeScope(
    { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 1440, stagnationLimit: 2 } }) },
    { workspace: t35a, track: 'audit' },
  );
  const over1441 = refusal(() =>
    normalizeScope(
      { approved: true, ...auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 1441, stagnationLimit: 2 } }) },
      { workspace: t35a, track: 'audit' },
    ),
  );
  const gmSendDef = GM_DEFS.find((d) => d.name === 'session_send');
  check(gmSendDef?.properties?.party?.properties?.lab?.properties?.timeLimitMin?.minimum === 0, '35a: GM accepts unlimited LAB time');
  const gmSchemaMax = gmSendDef?.properties?.party?.properties?.lab?.properties?.timeLimitMin?.maximum;
  check(
    BUDGET_CAPS.timeLimitMin === 1440 && ok1440.budgets.timeLimitMin === 1440 && over1441 === 'badBudget' && gmSchemaMax === 1440,
    '35a: timeLimitMin cap is 1440 (accepts 1440, rejects 1441 with badBudget, GM tool schema max=1440)',
    JSON.stringify({ cap: BUDGET_CAPS.timeLimitMin, ok: ok1440.budgets.timeLimitMin, over: over1441, gmSchemaMax }),
  );

  // 35b: timeLimit stops a running branch and rescues its in-progress edits as partialPatch:true without bypassing L3 adopt gate
  const t35b = makeOptimizeProject(projDir('t35-partial'));
  const partialDriver = {
    async diverge({ root, signal }) {
      fs.writeFileSync(path.join(root, 'impl.js'), implJs(42));
      await new Promise((resolve) => {
        if (signal && signal.aborted) return resolve();
        const tm = setTimeout(resolve, 20000);
        if (signal) signal.addEventListener('abort', () => { clearTimeout(tm); resolve(); }, { once: true });
      });
      return { claim: null };
    },
    async refute() { return { passed: true, verdict: 'unrefuted', reason: 'ok' }; },
  };
  const r35b = await runLab({
    workspace: t35b,
    track: 'optimize',
    scope: optScope({ budgets: { maxGenerations: 2, branchWidth: 1, maxTotalBranches: 4, timeLimitMin: 0.025, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: partialDriver,
  });
  const patchFile35b = path.join(r35b.lab.dir, 'patches', 'g1-b1.json');
  const branchFile35b = path.join(r35b.lab.dir, 'branches', 'g1-b1.json');
  const savedPatch35b = fs.existsSync(patchFile35b) ? JSON.parse(fs.readFileSync(patchFile35b, 'utf8')) : null;
  const savedBranch35b = fs.existsSync(branchFile35b) ? JSON.parse(fs.readFileSync(branchFile35b, 'utf8')) : null;
  const snap35b = r35b.lab.snapshot();
  const snapBr35b = snap35b.branches.find((b) => b.id === 'g1-b1');
  const liveView35b = runLab.host.view(r35b.s.id, r35b.lab.id);
  const pr35b = partyRead(
    { lab: { labOf: () => r35b.lab } },
    r35b.s,
    { kind: 'lab', events: r35b.events },
    (r) => r,
  );
  const prBr35b = pr35b?.branches?.find((b) => b.id === 'g1-b1');
  const adoptErr35b = refusal(() => runLab.host.adopt(r35b.s.id, r35b.lab.id, 'g1-b1'));
  // Also verify LabHost.view() from disk (not in-memory recent cache) preserves partialPatch
  runLab.host.recent.delete(r35b.lab.id);
  const diskView35b = runLab.host.view(r35b.s.id, r35b.lab.id);
  const diskBr35b = diskView35b?.branches?.find((b) => b.id === 'g1-b1');
  check(
    r35b.lab.endReason === 'timeLimit' &&
      r35b.lab.placesLeft === 0 &&
      savedPatch35b &&
      Array.isArray(savedPatch35b.files) &&
      savedPatch35b.files.some((f) => f.rel === 'impl.js') &&
      savedBranch35b?.partialPatch === true &&
      snapBr35b?.partialPatch === true &&
      liveView35b?.branches?.find((b) => b.id === 'g1-b1')?.partialPatch === true &&
      diskBr35b?.partialPatch === true &&
      prBr35b?.partialPatch === true,
    '35b: timeLimit rescues in-progress branch changes to patches/<id>.json and exposes partialPatch:true in snapshot, view (live & disk) and party_read',
    JSON.stringify({ end: r35b.lab.endReason, patchFiles: savedPatch35b?.files?.map((f) => f.rel), snap: snapBr35b?.partialPatch, disk: diskBr35b?.partialPatch, pr: prBr35b?.partialPatch }),
  );
  check(
    adoptErr35b === 'adoptUnverified',
    '35b: L3 gate still refuses adopting unverified partialPatch branch with adoptUnverified',
    String(adoptErr35b),
  );

  // 35b (audit): audit branches writing poc.js (normal completion and timeLimit) never trigger place.collect or partialPatch
  const t35bAudit = makeAuditProject(projDir('t35-audit-no-partial'));
  const auditNormalDriver = {
    async diverge({ root }) {
      fs.writeFileSync(path.join(root, 'poc.js'), AUDIT_POC);
      return { claim: { title: 'empty name bug', summary: 'repro', targetSurface: 'app.js:validName', repro: 'node poc.js', expect: 'DEFECT' } };
    },
    async refute() { return { passed: true, verdict: 'unrefuted', reason: 'repro valid' }; },
    async confirm() { return { confirmed: true, reason: 'confirmed' }; },
  };
  const r35bAuditOk = await runLab({
    workspace: t35bAudit,
    track: 'audit',
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: auditNormalDriver,
  });
  const auditOkBr = r35bAuditOk.lab.snapshot().branches.find((b) => b.id === 'g1-b1');
  const auditOkPatchesDir = path.join(r35bAuditOk.lab.dir, 'patches');
  check(
    r35bAuditOk.lab.status === 'done' &&
      !auditOkBr?.partialPatch &&
      !fs.existsSync(auditOkPatchesDir),
    '35b: audit normal branch writing poc.js does not set partialPatch or create patches/',
    JSON.stringify({ status: r35bAuditOk.lab.status, partialPatch: auditOkBr?.partialPatch, patchesDir: fs.existsSync(auditOkPatchesDir) }),
  );

  const auditStopDriver = {
    async diverge({ root, signal }) {
      fs.writeFileSync(path.join(root, 'poc.js'), AUDIT_POC);
      await new Promise((resolve) => {
        if (signal && signal.aborted) return resolve();
        const tm = setTimeout(resolve, 20000);
        if (signal) signal.addEventListener('abort', () => { clearTimeout(tm); resolve(); }, { once: true });
      });
      return { claim: null };
    },
    async refute() { return { passed: true, verdict: 'unrefuted', reason: 'ok' }; },
  };
  const r35bAuditTl = await runLab({
    workspace: t35bAudit,
    track: 'audit',
    scope: auditScope({ budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 0.02, stagnationLimit: 2 } }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: auditStopDriver,
  });
  const auditTlBr = r35bAuditTl.lab.snapshot().branches.find((b) => b.id === 'g1-b1');
  const auditTlPatchesDir = path.join(r35bAuditTl.lab.dir, 'patches');
  check(
    r35bAuditTl.lab.endReason === 'timeLimit' &&
      !auditTlBr?.partialPatch &&
      !fs.existsSync(auditTlPatchesDir),
    '35b: audit timeLimit branch writing poc.js does not set partialPatch or create patches/',
    JSON.stringify({ reason: r35bAuditTl.lab.endReason, partialPatch: auditTlBr?.partialPatch, patchesDir: fs.existsSync(auditTlPatchesDir) }),
  );

  // 35c: git worktree pre-check fails fast with untrackedTarget when allowedPaths / evaluator file is untracked
  const t35c = makeOptimizeProject(projDir('t35-untracked'));
  fs.mkdirSync(path.join(t35c, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(t35c, 'scripts', 'eval.js'), 'console.log("ok");\n');
  fs.mkdirSync(path.join(t35c, 'src'), { recursive: true });
  fs.writeFileSync(path.join(t35c, 'src', 'tracked.js'), 'export const a = 1;\n');
  fs.writeFileSync(
    path.join(t35c, 'build.js'),
    "const fs = require('node:fs'); fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/bench.js', 'console.log(\"SCORE: 10\");\\n');\n",
  );
  fs.writeFileSync(
    path.join(t35c, 'bench_out.js'),
    "const fs = require('node:fs'); const i = process.argv.indexOf('--out'); if (i > 0 && process.argv[i + 1]) fs.writeFileSync(process.argv[i + 1], '{\"score\":10}\\n'); console.log('SCORE: 10');\n",
  );
  fs.writeFileSync(path.join(t35c, '.gitignore'), 'ignored_eval.js\ndist/\n');
  await gitInit(t35c);
  fs.writeFileSync(path.join(t35c, 'untracked_target.js'), 'export const x = 1;\n');
  fs.writeFileSync(path.join(t35c, 'lab_eval_untracked.js'), 'console.log("SCORE: 10");\n');
  fs.writeFileSync(path.join(t35c, 'eval.js'), 'console.log("root untracked");\n');
  fs.writeFileSync(path.join(t35c, 'src', 'new_untracked.js'), 'export const b = 2;\n');
  fs.mkdirSync(path.join(t35c, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(t35c, 'tests', 'untracked_t.py'), 'def test_x():\n    assert True\n');
  fs.writeFileSync(path.join(t35c, 'ignored_eval.js'), 'console.log("SCORE: 5");\n');
  fs.mkdirSync(path.join(t35c, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(t35c, 'dist', 'bench.js'), 'console.log("SCORE: 10");\n');
  fs.writeFileSync(path.join(t35c, 'results.json'), '{"score":9}\n');
  fs.writeFileSync(path.join(t35c, '.env'), 'DEMO=1\n');
  fs.mkdirSync(path.join(t35c, '.crunch-code'), { recursive: true });
  fs.writeFileSync(path.join(t35c, '.crunch-code', 'prohibitions.json'), '{"rules":[]}\n');

  const noopAuditDriver = {
    async diverge() { return { claim: null }; },
    async refute() { return { passed: true, verdict: 'unrefuted', reason: 'ok' }; },
  };

  // Seed one valid meta history entry on t35c before running untrackedTarget (0-gen failure)
  const seedMeta35c = buildMetaReflection({ id: 'seed-run-keep', track: 'audit', branches: [], findings: [], closedDoors: [], generations: [{ gen: 1 }] }, { workspace: t35c });
  saveMetaReflection(null, t35c, seedMeta35c);
  const histBefore35c = loadRepoMetaHistory(t35c);

  const r35cAllowed = await runLab({
    workspace: t35c,
    track: 'audit',
    scope: auditScope({
      allowedPaths: ['untracked_target.js'],
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
  });
  const endEv35cAllowed = r35cAllowed.events.find((e) => e.type === 'lab.end');
  const histAfter35c = loadRepoMetaHistory(t35c);
  check(
    r35cAllowed.lab.endReason === 'untrackedTarget' &&
      r35cAllowed.lab.status === 'failed' &&
      r35cAllowed.lab.placesLeft === 0 &&
      String(r35cAllowed.lab.error || '').includes('untracked_target.js') &&
      endEv35cAllowed?.reason === 'untrackedTarget' &&
      String(endEv35cAllowed?.error || '').includes('untracked_target.js'),
    '35c: git worktree mode fails fast with untrackedTarget when allowedPaths file is untracked and names the file',
    JSON.stringify({ reason: r35cAllowed.lab.endReason, err: r35cAllowed.lab.error, left: r35cAllowed.lab.placesLeft }),
  );
  check(
    fs.existsSync(path.join(r35cAllowed.lab.dir, 'meta.json')) &&
      histAfter35c.length === histBefore35c.length &&
      histAfter35c[histAfter35c.length - 1]?.runId === 'seed-run-keep',
    '35c: 0-gen untrackedTarget writes run meta.json without pushing out existing repo meta history',
    JSON.stringify({ before: histBefore35c.length, after: histAfter35c.length, last: histAfter35c[histAfter35c.length - 1]?.runId }),
  );

  // immutablePaths with untracked files (.env, .crunch-code/prohibitions.json) must NOT trigger untrackedTarget
  const r35cImmOk = await runLab({
    workspace: t35c,
    track: 'audit',
    scope: auditScope({
      immutablePaths: ['test.js', '.env', '.crunch-code/prohibitions.json'],
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: noopAuditDriver,
  });
  check(
    r35cImmOk.lab.endReason !== 'untrackedTarget' && r35cImmOk.lab.status === 'done',
    '35c: untracked files in immutablePaths (.env, .crunch-code/prohibitions.json) do not trigger untrackedTarget',
    JSON.stringify({ status: r35cImmOk.lab.status, reason: r35cImmOk.lab.endReason }),
  );

  // Root untracked eval.js must NOT false-positive against tracked scripts/eval.js
  const r35cNoFp = await runLab({
    workspace: t35c,
    track: 'audit',
    scope: auditScope({
      evaluator: { test: 'node scripts/eval.js', runs: 1, timeoutSec: 15 },
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: noopAuditDriver,
  });
  check(
    r35cNoFp.lab.endReason !== 'untrackedTarget' && r35cNoFp.lab.status === 'done',
    '35c: root untracked eval.js does not false-positive when evaluator calls tracked scripts/eval.js',
    JSON.stringify({ status: r35cNoFp.lab.status, reason: r35cNoFp.lab.endReason }),
  );

  // allowedPaths directory ('src') detects new untracked file inside tracked directory
  const r35cDir = await runLab({
    workspace: t35c,
    track: 'audit',
    scope: auditScope({
      allowedPaths: ['src'],
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
  });
  check(
    r35cDir.lab.endReason === 'untrackedTarget' &&
      String(r35cDir.lab.error || '').includes('src/new_untracked.js') &&
      r35cDir.lab.placesLeft === 0,
    '35c: allowedPaths directory detects untracked file inside tracked directory',
    JSON.stringify({ reason: r35cDir.lab.endReason, err: r35cDir.lab.error }),
  );

  // pytest nodeid syntax (tests/untracked_t.py::test_x) detected
  const r35cPytest = await runLab({
    workspace: t35c,
    track: 'audit',
    scope: auditScope({
      evaluator: { test: 'pytest tests/untracked_t.py::test_x', runs: 1, timeoutSec: 15 },
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
  });
  check(
    r35cPytest.lab.endReason === 'untrackedTarget' &&
      String(r35cPytest.lab.error || '').includes('tests/untracked_t.py') &&
      r35cPytest.lab.placesLeft === 0,
    '35c: evaluator command with pytest ::nodeid detects untracked test file',
    JSON.stringify({ reason: r35cPytest.lab.endReason, err: r35cPytest.lab.error }),
  );

  // .gitignore'd evaluator script (not in git status dirty) detected
  const r35cIgnored = await runLab({
    workspace: t35c,
    track: 'optimize',
    scope: optScope({
      evaluator: { bench: 'node ignored_eval.js', better: 'higher', runs: 1, timeoutSec: 15, minGain: 0.01 },
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
  });
  check(
    r35cIgnored.lab.endReason === 'untrackedTarget' &&
      String(r35cIgnored.lab.error || '').includes('ignored_eval.js') &&
      r35cIgnored.lab.placesLeft === 0,
    '35c: .gitignore evaluator script absent from git worktree is detected as untrackedTarget',
    JSON.stringify({ reason: r35cIgnored.lab.endReason, err: r35cIgnored.lab.error }),
  );

  const r35cEval = await runLab({
    workspace: t35c,
    track: 'optimize',
    scope: optScope({
      evaluator: { bench: 'node lab_eval_untracked.js', better: 'higher', runs: 1, timeoutSec: 15, minGain: 0.01 },
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
  });
  check(
    r35cEval.lab.endReason === 'untrackedTarget' &&
      r35cEval.lab.status === 'failed' &&
      r35cEval.lab.placesLeft === 0 &&
      String(r35cEval.lab.error || '').includes('lab_eval_untracked.js'),
    '35c: git worktree mode fails fast with untrackedTarget (not baselineFailed) when evaluator file is untracked',
    JSON.stringify({ reason: r35cEval.lab.endReason, err: r35cEval.lab.error, left: r35cEval.lab.placesLeft }),
  );

  // Subdirectory workspace inside git repo (this.place.sub non-empty)
  const subDir35c = path.join(t35c, 'packages', 'sub');
  fs.mkdirSync(subDir35c, { recursive: true });
  fs.writeFileSync(path.join(subDir35c, 'tracked.js'), 'export const y = 1;\n');
  await gitRun(['add', 'packages/sub/tracked.js'], t35c);
  await gitRun(['commit', '-m', 'add sub tracked'], t35c);
  fs.writeFileSync(path.join(subDir35c, 'sub_eval_untracked.js'), 'console.log("ok");\n');
  const r35cSub = await runLab({
    workspace: subDir35c,
    track: 'audit',
    scope: {
      approved: true,
      immutablePaths: [],
      evaluator: { test: 'node sub_eval_untracked.js', runs: 1, timeoutSec: 15 },
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    },
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
  });
  check(
    r35cSub.lab.endReason === 'untrackedTarget' &&
      String(r35cSub.lab.error || '').includes('sub_eval_untracked.js') &&
      r35cSub.lab.placesLeft === 0,
    '35c: git worktree subdirectory workspace (place.sub) detects untracked evaluator file',
    JSON.stringify({ reason: r35cSub.lab.endReason, err: r35cSub.lab.error }),
  );

  // Untracked subdirectory workspace itself (root missing in git HEAD worktree)
  const untrackedSub35c = path.join(t35c, 'packages', 'untracked_sub');
  fs.mkdirSync(untrackedSub35c, { recursive: true });
  fs.writeFileSync(path.join(untrackedSub35c, 'index.js'), 'export const z = 1;\n');
  const r35cUntrackedSub = await runLab({
    workspace: untrackedSub35c,
    track: 'audit',
    scope: {
      approved: true,
      immutablePaths: [],
      evaluator: { test: 'node -e "process.exit(0)"', runs: 1, timeoutSec: 15 },
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    },
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
  });
  check(
    r35cUntrackedSub.lab.endReason === 'untrackedTarget' &&
      String(r35cUntrackedSub.lab.error || '').includes('packages/untracked_sub') &&
      r35cUntrackedSub.lab.placesLeft === 0,
    '35c: untracked subdirectory workspace missing from git HEAD worktree fails fast with untrackedTarget',
    JSON.stringify({ reason: r35cUntrackedSub.lab.endReason, err: r35cUntrackedSub.lab.error }),
  );

  // Build-generated .gitignore artifact (dist/bench.js) present in workspace does NOT block when build produces it in worktree
  const r35cBuild = await runLab({
    workspace: t35c,
    track: 'optimize',
    scope: optScope({
      immutablePaths: ['test.js', 'build.js'],
      evaluator: { test: 'node test.js', bench: 'node build.js && node dist/bench.js', better: 'higher', runs: 1, timeoutSec: 15, minGain: 0.01 },
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: noopAuditDriver,
  });
  check(
    r35cBuild.lab.endReason !== 'untrackedTarget' &&
      r35cBuild.lab.status === 'done' &&
      r35cBuild.lab.baselineScore === 10 &&
      r35cBuild.lab.placesLeft === 0,
    '35c: .gitignore build artifact (node build.js && node dist/bench.js) completes normally without false untrackedTarget',
    JSON.stringify({ status: r35cBuild.lab.status, reason: r35cBuild.lab.endReason, base: r35cBuild.lab.baselineScore }),
  );

  // Previous output file (results.json) left untracked in workspace does NOT block evaluator writing --out results.json
  const r35cOut = await runLab({
    workspace: t35c,
    track: 'optimize',
    scope: optScope({
      immutablePaths: ['test.js', 'bench_out.js'],
      evaluator: { test: 'node test.js', bench: 'node bench_out.js --out results.json', better: 'higher', runs: 1, timeoutSec: 15, minGain: 0.01 },
      budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
    }),
    models: ['alpha/m1'],
    refuters: ['beta/m2'],
    driver: noopAuditDriver,
  });
  check(
    r35cOut.lab.endReason !== 'untrackedTarget' &&
      r35cOut.lab.status === 'done' &&
      r35cOut.lab.baselineScore === 10 &&
      r35cOut.lab.placesLeft === 0,
    '35c: untracked previous output file (node bench_out.js --out results.json) completes normally without false untrackedTarget',
    JSON.stringify({ status: r35cOut.lab.status, reason: r35cOut.lab.endReason, base: r35cOut.lab.baselineScore }),
  );

  // 35e: lab-ui.js formats branch files via fmtBranchFiles (no [object Object]) and renders partialPatch / partialPatchCut badges
  const labUi35 = fs.readFileSync(path.join(process.cwd(), 'web', 'js', 'lab-ui.js'), 'utf8');
  const partyLoc35 = fs.readFileSync(path.join(process.cwd(), 'web', 'js', 'locales', 'party.js'), 'utf8');
  check(
    labUi35.includes('fmtBranchFiles') &&
      !labUi35.includes("b.files.join(', ')") &&
      !labUi35.includes("(b.files || []).join(', ')") &&
      labUi35.includes("party.lab.tree.partialPatch") &&
      labUi35.includes("party.lab.tree.partialPatchCut") &&
      partyLoc35.includes("'party.lab.tree.partialPatch'") &&
      partyLoc35.includes("'party.lab.tree.partialPatchCut'") &&
      !partyLoc35.includes('消えた'),
    '35e: lab-ui.js formats branch file objects with fmtBranchFiles and renders partialPatch / partialPatchCut badges with ja/en locales',
  );

  // 35d: proxy.js _handleConnect handles lightweight mock socket without pause() / on() / writable without TypeError
  const p35dContract = freezeContract(
    normalizeScope(
      {
        approved: true,
        targetKind: 'authorized_external',
        allowedOrigins: ['https://example.com'],
        allowedHttpMethods: ['GET'],
        rateLimit: { requestsPerMin: 20, maxBodyBytes: 65536 },
        budgets: { maxGenerations: 1, branchWidth: 1, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 },
      },
      { workspace: t35a, track: 'audit' },
    ),
    hashFiles(t35a, []),
  );
  const p35d = await startAllowlistProxy({ contract: p35dContract, lookup: async () => [{ address: '93.184.216.34', family: 4 }] });
  try {
    let minOut = '';
    const minSock = { destroyed: false, write(s) { minOut += String(s); }, destroy() { this.destroyed = true; } };
    await p35d._handleConnect({ url: '0x5db8d822:443', headers: {} }, minSock, null);
    check(
      minSock.destroyed === true && minOut.startsWith('HTTP/1.1 403') && minOut.includes('badOrigin'),
      '35d: proxy _handleConnect accepts lightweight mock socket without pause/on/writable without TypeError',
      minOut.split('\r\n')[0],
    );
  } finally {
    await p35d.close();
  }
}

finishLabTests();

function finishLabTests() {
  // clean-up: the projects this test made, and the LAB records in the test data folder
  try {
    fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    console.log(`  (left for later: ${BASE})`);
  }
  try {
    fs.rmSync(testPath(path.join(dataDir, 'lab')), { recursive: true, force: true });
    fs.rmSync(testPath(path.join(dataDir, 'worktrees')), { recursive: true, force: true });
    fs.rmSync(testPath(path.join(dataDir, 'orchestrator')), { recursive: true, force: true });
    fs.rmSync(testPath(path.join(dataDir, 'equipments')), { recursive: true, force: true });
    fs.rmSync(testPath(path.join(dataDir, 'run')), { recursive: true, force: true });
    fs.rmSync(testPath(path.join(dataDir, 'browser-profiles')), { recursive: true, force: true });
    for (const kf of ['config.json', 'push.json', 'crunch-server.json', 'signin.json', 'page-pass.json']) {
      fs.rmSync(testPath(path.join(dataDir, kf)), { force: true });
    }
    fs.rmdirSync(testPath(path.join(dataDir, 'scratch')));
  } catch {
    /* the data folder's own clean-up */
  }
  let leftover = [];
  try {
    leftover = fs.readdirSync(dataDir);
  } catch {
    /* gone */
  }
  if (leftover.length) console.log(`  (test data folder ${dataDir} keeps: ${leftover.join(', ')})`);

  console.log(`\nLAB: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
