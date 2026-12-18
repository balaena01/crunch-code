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
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { checkDataDir, testPath } from './lib/test-paths.mjs';
import { LabHost } from '../server/lab/host.js';
import { LabRun } from '../server/lab/run.js';
import { LabGate, LabRefused } from '../server/lab/gate.js';
import { normalizeScope, freezeContract, hashFiles, checkCommand, checkOrigin, LabError } from '../server/lab/scope.js';
import { ClosedDoors } from '../server/lab/deadend.js';
import { pickRefuter, familyOf } from '../server/lab/refuter.js';
import { parseScore } from '../server/lab/evaluator.js';
import { LAB_WORKTREES } from '../server/lab/branch.js';
import { mockLabDriver, makeOptimizeProject, makeAuditProject, implJs, AUDIT_POC, FAKE_POC } from '../server/lab/mocklab.js';
import { sessionRoute } from '../server/routes/sessions.js';
import { HttpError } from '../server/sessions.js';
import { DATA_DIR } from '../server/settings.js';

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
async function runLab({ workspace, track = 'audit', scope = {}, driver, models, refuters, localModels, goal = 'find what is wrong', abortAfterMs = 0, stopAfterMs = 0 }) {
  const host = runLab.host;
  const s = { id: `5e55${String(++sessionN).padStart(4, '0')}`, workspace, modelRef: 'alpha/m1' };
  const spec = host.prepare(s, { goal, track, scope: { approved: true, ...scope }, ...(models ? { models } : {}), ...(refuters ? { refuters } : {}), ...(localModels ? { localModels } : {}) });
  host.driverFor = () => driver;
  const events = [];
  const run = { ac: new AbortController(), turnId: `${s.id}-1` };
  if (abortAfterMs) setTimeout(() => run.ac.abort(), abortAfterMs);
  if (stopAfterMs) setTimeout(() => host.stop(s.id), stopAfterMs);
  const lab = await host.run({ s, run, spec, emit: (ev) => events.push(ev), uiLang: 'en' });
  return { lab, events, spec, s, driver, run };
}
runLab.host = new LabHost({ settings: fakeSettings });

const optScope = (extra = {}) => ({ immutablePaths: ['test.js', 'bench.js'], evaluator: { test: 'node test.js', bench: 'node bench.js', better: 'lower', runs: 1 }, ...extra });
const auditScope = (extra = {}) => ({ immutablePaths: ['test.js'], evaluator: { test: 'node test.js' }, ...extra });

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
      return { files: { 'poc.js': AUDIT_POC }, claim: { title: 'empty name accepted', summary: 'Found by someone@example.com with sk-abcdefghijklmnopqrstuvwx1234.', severity: 'medium', approachTag: 'empty-input', targetSurface: 'app.validName', repro: 'node poc.js', expect: 'DEFECT' } };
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
const gl = await runLab({ workspace: t5dir, scope: auditScope({ budgets: { maxGenerations: 2, branchWidth: 2, maxTotalBranches: 20, timeLimitMin: 5, stagnationLimit: 2 } }), models: ['alpha/m1'], refuters: ['beta/m2'], driver: slow(0) });
check(gl.lab.endReason === 'genLimit' && gl.lab.generations.length === 2, 'generation limit: stops after 2 generations');
const bl = await runLab({ workspace: t5dir, scope: auditScope({ budgets: { maxGenerations: 3, branchWidth: 3, maxTotalBranches: 2, timeLimitMin: 5, stagnationLimit: 2 } }), models: ['alpha/m1'], refuters: ['beta/m2'], driver: slow(0) });
check(bl.lab.endReason === 'branchLimit' && bl.lab.gate.branches.size === 2, 'branch limit: the third branch is refused and the run ends', `${bl.lab.endReason} ${bl.lab.gate.branches.size}`);
check(bl.events.some((e) => e.type === 'lab.skip' && e.reason === 'branchLimit'), 'branch limit: lab.skip says branchLimit');
let t0 = Date.now();
const tl = await runLab({ workspace: t5dir, scope: auditScope({ budgets: { maxGenerations: 3, branchWidth: 2, maxTotalBranches: 20, timeLimitMin: 0.004, stagnationLimit: 2 } }), models: ['alpha/m1'], refuters: ['beta/m2'], driver: slow(20000) });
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
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: true, allowedOrigins: ['https://example.com'] } })) === 'externalNotYet', 'an outside host → externalNotYet (Phase 1 is local only)');
check(refusal(() => runLab.host.prepare(sess6, { goal: 'x', track: 'audit', scope: { approved: true, targetKind: 'authorized_external' } })) === 'externalNotYet', 'authorized_external waits for Phase 3');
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
check(!md.body.includes('someone@example.com') && !md.body.includes('sk-abcdefghijklmnopqrstuvwx1234') && md.body.includes('[email]'), 'Markdown: the e-mail address and the key are masked');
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

// clean-up: the projects this test made, and the LAB records in the test data folder
try {
  fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
} catch {
  console.log(`  (left for later: ${BASE})`);
}
try {
  fs.rmSync(testPath(path.join(dataDir, 'lab')), { recursive: true, force: true });
  fs.rmSync(testPath(path.join(dataDir, 'worktrees')), { recursive: true, force: true });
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
