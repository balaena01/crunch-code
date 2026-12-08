// STOP stops the whole process tree a harness turn started (server/harness/proc-tree.js; TODO t4dbfe8).
//   node scripts/harness-abort-test.mjs
// No model is called. The fake CLIs (scripts/fixtures/fake-claude.mjs, fake-codex.mjs, fake-acp.mjs as Grok Build)
// start a child that starts a grandchild for "[spawn-tree]" (scripts/fixtures/fake-tree.mjs) and write their process
// ids. On the interrupt / cancel they end only that child, as a CLI that kills its shell and leaves the command under
// it running. "[spawn-tree-stuck]": the CLI does not hear the interrupt at all (only a kill ends it).
// The checks: when the turn has ended after the abort, the CLI, the child and the grandchild are all gone, and a
// process the test started outside the turn still runs. Only process ids this test started (directly or through the
// fake CLIs) are ever stopped by the test itself, and only when their start time still matches.
// A throwaway data folder (CRUNCH_DATA_DIR) and work folder in CRUNCH_SCRATCH or the OS temp folder, removed at the end.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(ROOT, 'scripts', 'fixtures');
const tmp = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'crunch-abort-'));
process.env.CRUNCH_DATA_DIR = path.join(tmp, 'data');
process.env.CRUNCH_CLAUDE_BIN = path.join(FIX, 'fake-claude.mjs');
process.env.CRUNCH_CODEX_BIN = path.join(FIX, 'fake-codex.mjs');
process.env.CRUNCH_GROK_BIN = path.join(FIX, 'fake-acp.mjs');
fs.mkdirSync(process.env.CRUNCH_DATA_DIR, { recursive: true });
const work = path.join(tmp, 'work');
fs.mkdirSync(work, { recursive: true });

const { listProcs, treeUnder } = await import('../server/harness/proc-tree.js');
const { startTree, pidsFile } = await import('./fixtures/fake-tree.mjs');
const claude = await import('../server/harness/claude.js');
const codex = await import('../server/harness/codex.js');
const grok = await import('../server/harness/grok.js');

let failed = 0;
let passed = 0;
function check(ok, label) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};
async function waitFor(fn, ms, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(step);
  }
}
const readPids = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// every process this test started (pid → start time from the listing), for the clean-up at the end
const mine = new Map();
async function remember(pids) {
  const table = await listProcs().catch(() => null);
  for (const pid of pids) {
    const p = table && table.get(pid);
    if (p) mine.set(pid, p.born);
  }
}

// ── 1. the listing and the tree walk ──
{
  const table = await listProcs();
  const me = table.get(process.pid);
  check(!!me && me.ppid === process.ppid, `listProcs finds this process with its parent (${table.size} processes)`);
  const t = new Map([
    [10, { pid: 10, ppid: 1, born: '100' }],
    [11, { pid: 11, ppid: 10, born: '200' }],
    [12, { pid: 12, ppid: 11, born: '300' }],
    [13, { pid: 13, ppid: 10, born: '50' }], // its parent id was given to 10 later (Windows keeps the old id)
    [14, { pid: 14, ppid: 99, born: '400' }],
  ]);
  const got = treeUnder(t, 10).map((p) => p.pid).sort((a, b) => a - b).join(',');
  const want = process.platform === 'win32' ? '11,12' : '11,12,13';
  check(got === want, `treeUnder walks parent ids (and, on Windows, skips a process older than its "parent"): ${got}`);
  check(treeUnder(t, 77).length === 0, 'treeUnder of a process not in the listing is empty');
}

// ── 2. what the STOP has to handle: a kill of the child alone leaves the grandchild ──
{
  const dir = path.join(tmp, 'baseline');
  fs.mkdirSync(dir, { recursive: true });
  const t = startTree(dir);
  const pids = await waitFor(() => readPids(pidsFile(dir)), 10000);
  if (pids) await remember([pids.child, pids.grandchild]);
  t.dropChild();
  await waitFor(() => !alive(pids && pids.child), 5000);
  await sleep(500);
  check(!!pids && !alive(pids.child) && alive(pids.grandchild), 'baseline: child.kill() alone leaves the grandchild running (the case STOP must cover)');
  if (pids && alive(pids.grandchild)) process.kill(pids.grandchild);
}

// a process the test starts outside every turn: a STOP must leave it alone
const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
await remember([bystander.pid]);

// ── 3. each harness: abort with a child and a grandchild running ──
async function stopCase(name, runTurn, { stuck = false } = {}) {
  const scratch = path.join(tmp, `scratch-${name.replace(/\W+/g, '-')}`);
  fs.mkdirSync(scratch, { recursive: true });
  const ctl = new AbortController();
  const events = [];
  const turn = runTurn({
    messages: [{ role: 'user', content: `${stuck ? '[spawn-tree-stuck]' : '[spawn-tree]'} run the long command` }],
    emit: (e) => events.push(e),
    signal: ctl.signal,
    approve: async () => 'allow',
    workspace: work,
    scratch,
    model: 'default',
    skills: false,
  });
  const settled = Promise.resolve(turn).then(
    () => 'resolved',
    (err) => String((err && err.message) || err),
  );
  const pids = await waitFor(() => readPids(pidsFile(scratch)), 20000);
  if (!pids) {
    check(false, `${name}: the fake CLI started a child and a grandchild`);
    ctl.abort();
    await Promise.race([settled, sleep(20000)]);
    return;
  }
  await remember([pids.cli, pids.child, pids.grandchild]);
  check(alive(pids.cli) && alive(pids.child) && alive(pids.grandchild), `${name}: CLI ${pids.cli}, child ${pids.child} and grandchild ${pids.grandchild} run before STOP`);
  const t0 = Date.now();
  ctl.abort();
  // a stuck CLI starts one more tree when the interrupt comes (after the STOP listed the tree)
  const late = stuck ? waitFor(() => readPids(pidsFile(scratch, 'tree-pids-late.json')), 10000).then(async (p) => (p && (await remember([p.child, p.grandchild])), p)) : null;
  const how = await Promise.race([settled, sleep(30000).then(() => 'still running after 30 s')]);
  const ms = Date.now() - t0;
  check(how === 'aborted', `${name}: the turn ends as aborted (${how}, ${ms} ms)`);
  const left = [['CLI', pids.cli], ['child', pids.child], ['grandchild', pids.grandchild]].filter(([, pid]) => alive(pid));
  check(!left.length, `${name}: when the turn has ended, the CLI, the child and the grandchild are gone${left.length ? ` (still running: ${left.map(([k, pid]) => `${k} ${pid}`).join(', ')})` : ''}`);
  if (late) {
    const p = await late;
    const lateLeft = p ? [['child', p.child], ['grandchild', p.grandchild]].filter(([, pid]) => alive(pid)) : [];
    check(!!p && !lateLeft.length, `${name}: the tree the CLI started after the STOP is gone too${!p ? ' (it never started)' : lateLeft.length ? ` (still running: ${lateLeft.map(([k, pid]) => `${k} ${pid}`).join(', ')})` : ''}`);
  }
}

await stopCase('Claude Code', claude.runTurn);
await stopCase('Claude Code (stuck CLI)', claude.runTurn, { stuck: true });
await stopCase('Codex', codex.runTurn);
await stopCase('Codex (stuck app-server)', codex.runTurn, { stuck: true });
await stopCase('Grok Build (ACP)', grok.runTurn);
await stopCase('Grok Build (ACP, stuck agent)', grok.runTurn, { stuck: true });

check(alive(bystander.pid), 'a process started outside the turns still runs (only the turn\'s own tree is stopped)');

// ── clean-up: only this test's own processes that still run as the same process ──
try {
  const table = await listProcs().catch(() => null);
  for (const [pid, born] of mine) {
    const now = table && table.get(pid);
    if (now && now.born === born) {
      try {
        process.kill(pid);
      } catch {
        /* gone */
      }
    }
  }
} finally {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    console.log(`(left: ${tmp})`);
  }
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
