// Mock-only SWARM scale test: 2..100 agent ids, bounds, limits, and [scale] mock runs 5→10→20→50→100.
// Data folder: os.tmpdir() via test-env.mjs. Git repos: CRUNCH_SCRATCH. No real model, no server/index.js import.
import { TEST_DATA_DIR } from './lib/test-env.mjs';
import { checkDataDir, testPath } from './lib/test-paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SCRATCH = process.env.CRUNCH_SCRATCH;
if (!SCRATCH) {
  console.error('CRUNCH_SCRATCH is not set');
  process.exit(1);
}
process.env.CRUNCH_MOCK_SPEED = '1';
process.env.CRUNCH_TEST_HOOKS = '1';

// Own only this run's subdirectory, even when the caller supplied a shared test folder.
fs.mkdirSync(TEST_DATA_DIR, { recursive: true });
const DATA_DIR = fs.mkdtempSync(path.join(TEST_DATA_DIR, 'scale-'));
process.env.CRUNCH_DATA_DIR = DATA_DIR;
const goodRef = 'mock/mock-agent';
const model = { provider: 'mock', ref: goodRef, label: 'MOCK AGENT', ready: true, swarm: true };

let passed = 0;
let failed = 0;
const scaleRows = [];

function check(cond, name) {
  if (cond) { passed++; console.log(`  ok   ${name}`); }
  else { failed++; console.error(`  FAIL ${name}`); }
}

function git(cwd, args) { execFileSync('git', args, { cwd, stdio: 'pipe' }); }

function makeRepo(label) {
  const dir = fs.mkdtempSync(path.join(SCRATCH, `swarm-scale-${label}-`));
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n');
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.name', 'Scale']);
  git(dir, ['config', 'user.email', 'scale@local']);
  git(dir, ['add', 'base.txt']);
  git(dir, ['commit', '-q', '-m', 'base']);
  return dir;
}

async function main() {
  await checkDataDir();
  // ── 1. names ──
  const { swarmAgentId, SWARM_AGENT_RE, SWARM_MIN_AGENTS, SWARM_MAX_AGENTS } = await import('../server/swarm/names.js');
  console.log('\n[1] swarm agent ids');
  const ids = Array.from({ length: 100 }, (_, i) => swarmAgentId(i));
  check(ids[0] === 'A' && ids[25] === 'Z' && ids[26] === 'AA' && ids[99] === 'CV', 'swarmAgentId 0..99 = A..Z, AA..CV');
  check(new Set(ids).size === 100, '100 unique ids');
  check([1.5, -1, 100, null, undefined].every((i) => swarmAgentId(i) === null), 'out-of-range → null');
  check(['A', 'Z', 'AA', 'CV'].every((x) => SWARM_AGENT_RE.test(x)), 'RE accepts A, Z, AA, CV');
  check(['CW', 'ZZ', 'AAA', '1', 'a', ''].every((x) => !SWARM_AGENT_RE.test(x)), 'RE rejects CW, ZZ, AAA, 1, a, ""');
  check(SWARM_MIN_AGENTS === 2 && SWARM_MAX_AGENTS === 100, 'bounds 2..100');

  // ── 2. cleanSwarm + swarmLimits ──
  const { OrchStore } = await import('../server/orchestrator/store.js');
  const { swarmLimits, SWARM_LIMIT_DEFAULTS } = await import('../server/swarm/limits.js');
  console.log('\n[2] cleanSwarm + swarmLimits');
  const store = new OrchStore();
  const cleanOk = (n) => {
    try { const r = store.cleanSwarm({ agents: n, stepsPerTurn: 300, leaseSec: 180 }); return !!r && r.agents === n; }
    catch { return false; }
  };
  check(!cleanOk(1) && !cleanOk(101), 'cleanSwarm rejects 1 and 101');
  check([2, 9, 20, 50, 100].every(cleanOk), 'cleanSwarm accepts 2, 9, 20, 50, 100');
  const base = { timeLimitMin: 60, taskLimit: SWARM_LIMIT_DEFAULTS.taskLimit, turnLimit: 0 };
  check(swarmLimits(base, 3).tasks === 30, 'default 30 for 3');
  check(swarmLimits(base, 20).tasks === 60, 'default 60 for 20');
  check(swarmLimits(base, 50).tasks === 150, 'default 150 for 50');
  check(swarmLimits(base, 100).tasks === 300, 'default 300 for 100');
  check(swarmLimits({ ...base, taskLimit: 2 }, 100).tasks === 2, 'explicit taskLimit 2 kept');

  // ── 3. GM party.swarm validation ──
  console.log('\n[3] GM party.swarm validation');
  const { handlers } = await import('../server/gm/tools.js');
  const deps = {
    store: {
      sessions: new Map(),
      runs: new Map(),
      swarm: { config: () => ({ agents: 3 }) },
      create: (o) => ({ id: 's2', seq: 2, title: o.title, workspace: DATA_DIR, modelRef: goodRef, modelLabel: 'MOCK', permission: 'edit', orch: o.orch }),
      patch: () => {},
      meta: (s) => ({ ...s, seq: 2, modelLabel: 'MOCK', state: 'idle', pendingCount: 0, archived: false, kind: 'chat' }),
      groups: { nameOf: () => null },
    },
    settings: { lastWorkspace: DATA_DIR, workspaces: [DATA_DIR], models: () => [model], resolve: (ref) => (ref === goodRef ? model : null) },
    gm: { id: 'gm' },
    permit: () => 'allow',
    host: { watching: () => false, watch: () => {}, addChild: () => {}, adopt: () => {} },
    uiLang: 'en',
  };
  const H = handlers(deps);
  const sc = (party) => H.session_create({ title: 't', model: goodRef, party });
  const r1 = await sc({ mode: 'swarm', swarm: { agents: 1 } });
  const r101 = await sc({ mode: 'swarm', swarm: { agents: 101 } });
  const m27 = Array(27).fill(goodRef); m27[26] = 'bad/ref';
  const rAA = await sc({ mode: 'swarm', swarm: { agents: 27, models: m27 } });
  const r2 = await sc({ mode: 'swarm', swarm: { agents: 2, models: [goodRef, goodRef] } });
  check(!r1.ok, `GM rejects agents=1 (${r1.output})`);
  check(!r101.ok, `GM rejects agents=101 (${r101.output})`);
  check(!rAA.ok && String(rAA.output || '').includes('AI AA'), `GM index 26 says AI AA (${rAA.output})`);
  check(r2.ok === true, 'GM accepts agents=2');

  // ── 4. inspectResume n=20 ──
  console.log('\n[4] inspectResume n=20');
  const { inspectResume } = await import('../server/swarm/resume.js');
  const { writeSwarmRecord } = await import('../server/swarm/events.js');
  const resumeWs = makeRepo('resume');
  try {
    const runId = 's123abc';
    const agents20 = Array.from({ length: 20 }, (_, i) => ({ id: swarmAgentId(i) }));
    writeSwarmRecord(runId, {
      id: runId, sessionId: 'rs', turnId: 'rt', status: 'interrupted', finalizing: false,
      goal: 'scale', workspace: resumeWs, savepoint: null,
      journal: { count: 4, hash: 'x', failed: false },
      merger: { m: 'mg', epoch: 1 }, folderStamp: 'abc', sharedHead: 'a'.repeat(40),
      cfg: {}, criteria: [], tasks: [],
      limits: { timeLimitMin: 60, tasks: 60, turns: 0 },
      agents: agents20, leader: 'A', activeMs: 0, turns: 25, clock: 0, savedAt: Date.now(),
      models: Array(20).fill(goodRef),
    });
    const turn = { id: 'rt', kind: 'swarm', outcome: 'interrupted', events: [{ type: 'swarm.start', id: runId }] };
    const s = { id: 'rs', workspace: resumeWs, permission: 'edit' };
    const res = await inspectResume(s, turn, { resolve: () => model }, {});
    check(res.reason !== 'model', `inspectResume n=20 not rejected as model (reason: ${res.reason})`);
    check(res.reason !== 'limit', 'zero turn limit allows resume after 25 turns');
  } finally { fs.rmSync(resumeWs, { recursive: true, force: true }); }

  // ── 5. [scale] mock runs ──
  console.log('\n[5] [scale] mock runs 5, 10, 20, 50, 100');
  const { SwarmHost } = await import('../server/swarm/host.js');
  const { Swarm } = await import('../server/swarm/run.js');
  const defaults = new SwarmHost({ settings: {}, config: () => ({ swarm: { agents: 3 } }) });
  const models = Array.from({ length: 8 }, (_, i) => i < 5 ? goodRef : `mock/worker-${i + 1}`);
  const sw = new Swarm(defaults, {
    s: { id: 'override', workspace: DATA_DIR, orch: { swarm: { agents: 8, models } } },
    run: { ac: new AbortController() }, content: 'override', model, uiLang: 'en', emit: () => {}, mode: () => 'edit',
  });
  check(sw.cfg.agents === 3 && sw.n === 8, 'session overrides the three-agent default with eight agents');
  check(sw.modelRefs.length === 8 && models.every((ref, i) => sw.modelRefs[i] === ref), 'all eight model refs survive, including slots 6–8');
  for (const n of [5, 10, 20, 50, 100]) {
    const ws = makeRepo(`n${n}`);
    try {
      const events = [];
      const ac = new AbortController();
      const host = new SwarmHost({
        settings: { resolve: () => model },
        runner: null,
        config: () => ({ swarm: { agents: n, timeLimitMin: 60, taskLimit: Math.max(30, n * 3), turnLimit: 0, stepsPerTurn: 300, leaseSec: 3600 } }),
      });
      const s = { id: `sc${n}`, workspace: ws, orch: { swarm: { agents: n, models: [] } } };
      const run = { turnId: `sc${n}`, ac };
      const t0 = Date.now();
      const timer = setTimeout(() => ac.abort(), n >= 50 ? 180000 : 120000);
      let runErr = null;
      try {
        await host.run({ s, run, content: `[scale]`, model, uiLang: 'en', emit: (ev) => events.push(ev), mode: () => 'full' });
      } catch (e) { runErr = e; }
      finally { clearTimeout(timer); }
      const wallMs = Date.now() - t0;
      const mem = process.memoryUsage();
      const rssMB = Math.round(mem.rss / 1048576);
      const heapMB = Math.round(mem.heapUsed / 1048576);
      const id = events.find((e) => e.type === 'swarm.start')?.id;
      const endEv = events.find((e) => e.type === 'swarm.end') || {};
      const summary = host.recent.get(id)?.summary || {};
      const kf = id ? path.join(DATA_DIR, 'swarm', 'runs', id, 'kernel.jsonl') : '';
      let kernelOps = 0;
      if (kf && fs.existsSync(kf)) {
        kernelOps = fs.readFileSync(kf, 'utf8').trim().split('\n').filter((l) => {
          try { return JSON.parse(l).line !== undefined; } catch { return false; }
        }).length;
      }
      let filesOk = true;
      for (const aid of ids.slice(0, n)) {
        const f = path.join(ws, 'swarm-scale', `${aid}.txt`);
        if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8').trim() !== aid) { filesOk = false; break; }
      }
      const tasksOk = Array.isArray(summary.tasks) && summary.tasks.length === n && summary.tasks.every((x) => x === 'done');
      const mergedOk = (endEv.merge?.status || summary.merge?.status) === 'merged';
      const ok = !runErr && summary.status === 'done' && tasksOk && mergedOk && filesOk && kernelOps > 0;
      scaleRows.push({ n, wallMs, rssMB, heapMB, kernelOps, tasks: summary.tasks?.length || 0, merged: endEv.merge?.status || '-', filesOk });
      check(ok, `[scale] n=${n}: status=${summary.status || '-'} tasks=${summary.tasks?.length || 0}/${n} merged=${endEv.merge?.status || '-'} files=${filesOk} kernelOps=${kernelOps} ${wallMs}ms${runErr ? ' ERR:' + runErr.message : ''}`);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }

  // ── 6. table ──
  console.log('\n[6] scale table');
  console.log('n | wallMs | rssMB | heapMB | kernelOps | tasks | merged | files');
  for (const r of scaleRows) console.log(`${r.n} | ${r.wallMs} | ${r.rssMB} | ${r.heapMB} | ${r.kernelOps} | ${r.tasks} | ${r.merged} | ${r.filesOk}`);
}

try {
  await main();
} catch (e) {
  failed++;
  console.error(e);
} finally {
  fs.rmSync(testPath(DATA_DIR), { recursive: true, force: true });
}
console.log(`\nswarm-scale-test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
