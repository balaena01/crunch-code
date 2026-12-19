// The kernel (kernel/, proved in Lean) from the outside: the wire format, a Swarm story played as kernel
// moves (agents asking for help, taking work, waiting for an artifact or for a newer task, merging,
// leases running out), the moves that must be refused, and thousands of random moves after which every
// rule is checked again here, independently of Lean.
// Skipped when there is no kernel (`npm run kernel` builds it; kernel/bin/ holds prebuilt copies).
// FIRST: the test's own data folder (CRUNCH_DATA_DIR) is set before the server modules below load (docs/testing.md)
import './lib/test-env.mjs';
import { checkDataDir } from './lib/test-paths.mjs';
import fs from 'node:fs';
import { Kernel, kernelPath } from '../server/kernel/index.js';
import { Witness } from '../server/kernel/witness.js';

await checkDataDir(); // a test folder, or the run stops here

if (!kernelPath()) {
  console.log('- kernel: none for this machine, skipped (npm run kernel)');
  process.exit(0);
}

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
};

const k = await Kernel.open();
const audit = fs.readFileSync(new URL('../kernel/Kernel/Audit.lean', import.meta.url), 'utf8');
const audited = [...audit.matchAll(/^#guard_msgs in #print axioms Kernel\.(\w+)$/gm)].map((m) => m[1]);
check(k && k.info.version === '0.5.0' && audited.length === 37 && k.info.theorems.join() === audited.join(),
  `hello lists the same 37 theorems as Audit (${k?.info.version}, ${k?.info.theorems.length})`);
const expect = async (f, want, what) => {
  const r = await k.send(f);
  const ok = typeof want === 'string' ? r.ok === false && r.error === want : r.ok === true && Object.entries(want || {}).every(([key, v]) => r[key] === v);
  check(ok, `${what}: ${f.join(' ')} → ${JSON.stringify(r)}`);
  return r;
};
const dump = () => k.send('dump');

// ── 1. the swarm story: "make this web app faster", nobody plans it all up front ──
await expect(['post', 'A', 3], { id: 0 }, 'A posts "find why it is slow"');
await expect(['claim', 'A', 0, 1000], { epoch: 1 }, 'A takes it');
await expect(['start', 'A', 0, 1], null, 'A starts');
await expect(['post', 'A', 3], { id: 1 }, 'A asks: can someone analyse the DB?');
await expect(['claim', 'B', 1, 1000], { epoch: 1 }, 'B takes the DB analysis');
await expect(['claim', 'E', 1, 1000], 'badState', 'E cannot take it too: one holder');
await expect(['start', 'B', 1, 1], null, 'B starts');
await expect(['publish', 'B', 1, 1, 'index-report'], null, 'B publishes its finding while still working');
// C needs only B's finding, not the whole analysis: it starts while B is still running
await expect(['post', 'C', 3, 'art:1:index-report'], { id: 2 }, 'C posts the fix, waiting for the finding only');
await expect(['claim', 'C', 2, 1000], { epoch: 1 }, 'C takes the fix');
await expect(['start', 'C', 2, 1], null, 'C starts while B is still running (artifact, not the whole task)');
await expect(['finish', 'B', 1, 1, 'ok'], null, 'B finishes');
// two worktrees, the same file: both may write
await expect(['acquire', 'C', 2, 1, 'x:fs:/data/wt/t2/src/db.js'], { granted: true }, 'C writes src/db.js in its worktree');
await expect(['covers', 2, 1, 'fs:/data/wt/t2/src/db.js'], { covers: true }, 'C may write the file it holds');
await expect(['covers', 2, 0, 'fs:/data/wt/t2/src/db.js'], { covers: false }, 'not with an old epoch');
await expect(['covers', 2, 1, 'fs:/data/wt/t2/src/other.js'], { covers: false }, 'not a file it does not hold');
await expect(['covers', 1, 1, 'fs:/data/wt/t2/src/db.js'], { covers: false }, 'and no other task may');
await expect(['post', 'D', 3, 'hard:2'], { id: 3 }, 'D posts a test of the fix');
await expect(['claim', 'D', 3, 1000], { epoch: 1 }, 'D takes the test');
await expect(['start', 'D', 3, 1], 'depsNotMet', 'D cannot start before the fix is done');
// the old investigation waits for a newer task: allowed, it is no circle
await expect(['post', 'A', 3], { id: 4 }, 'A posts a benchmark it wants to see first');
await expect(['await', 'A', 0, 1, 'hard:4'], null, 'A pauses its (older) task to wait for the newer one');
await expect(['claim', 'E', 4, 1000], { epoch: 1 }, 'E is free and takes the benchmark');
await expect(['start', 'E', 4, 1], null, 'E starts');
await expect(['acquire', 'E', 4, 1, 'x:fs:/data/wt/t4/src/db.js'], { granted: true }, 'E writes the same file in another worktree');
await expect(['resume', 'A', 0, 1], 'depsNotMet', 'A cannot go on before the benchmark is done');
await expect(['finish', 'E', 4, 1, 'ok'], null, 'E finishes (and gives its file back)');
await expect(['resume', 'A', 0, 1], null, 'A goes on');
// circles are refused, only circles
await expect(['await', 'C', 2, 1, 'hard:3'], 'wouldCycle', 'the fix cannot wait for the test that waits for it');
await expect(['adddep', 'D', 3, 'soft:0'], null, 'a soft dependency is only noted, it never makes anyone wait');
// resources: all at once, shared reading, one writer
await expect(['acquire', 'C', 2, 1, 'x:fs:/data/wt/t2/x'], 'holdsLocks', 'C takes resources all at once, not one more while holding');
await expect(['acquire', 'A', 0, 1, 's:fs:/repo/README.md'], { granted: true }, 'A reads README.md');
await expect(['post', 'F', 3], { id: 5 }, 'F posts a docs check');
await expect(['claim', 'F', 5, 1000], { epoch: 1 }, 'F takes it');
await expect(['start', 'F', 5, 1], null, 'F starts');
await expect(['acquire', 'F', 5, 1, 's:fs:/repo/README.md'], { granted: true }, 'F reads README.md at the same time');
await expect(['post', 'G', 3], { id: 6 }, 'G posts a docs rewrite');
await expect(['claim', 'G', 6, 1000], { epoch: 1 }, 'G takes it');
await expect(['start', 'G', 6, 1], null, 'G starts');
await expect(['acquire', 'G', 6, 1, 'x:fs:/repo'], { granted: false }, 'G cannot write /repo while others read inside it: it waits');
let d = await dump();
check(d.tasks[6].wants.length === 1, `G's wish is on record (a wait the kernel knows about): ${JSON.stringify(d.tasks[6].wants)}`);
await expect(['finish', 'C', 2, 1, 'ok'], null, 'C finishes the fix');
await expect(['start', 'D', 3, 1], null, 'now D can start');
// merging: one merger at a time, and a merge dependency waits only for the merge
await expect(['post', 'M', 3], { id: 7 }, 'M posts the integration');
await expect(['claim', 'M', 7, 1000], { epoch: 1 }, 'M takes it');
await expect(['start', 'M', 7, 1], null, 'M starts');
await expect(['acquire', 'M', 7, 1, 'x:merge:/repo'], { granted: true }, 'M holds the merge');
await expect(['merge', 'D', 3, 1, 'merge:/repo', 2], 'notMerger', 'D does not hold the merge');
await expect(['post', 'R', 3, 'merge:2'], { id: 8 }, 'R posts a release waiting for the fix to be merged');
await expect(['claim', 'R', 8, 1000], { epoch: 1 }, 'R takes it');
await expect(['start', 'R', 8, 1], 'depsNotMet', 'not merged yet');
await expect(['merge', 'M', 7, 1, 'merge:/repo', 2], null, 'M merges the fix');
await expect(['start', 'R', 8, 1], null, 'R starts once it is merged');
// leases and late results
await expect(['post', 'H', 3], { id: 9 }, 'H posts something');
await expect(['claim', 'H', 9, 10], { epoch: 1 }, 'H takes it with a short lease');
await expect(['start', 'H', 9, 1], null, 'H starts, then goes silent');
await expect(['acquire', 'H', 9, 1, 'x:fs:src', 's:fs:docs'], { granted: true }, 'H holds a write folder and a read folder');
const live = await expect(['held', 9, 1], null, 'read the live resources');
check(JSON.stringify(live.held) === JSON.stringify([{ key: 'fs:src', mode: 'x' }, { key: 'fs:docs', mode: 's' }]), 'held lists both modes');
const staleHeld = await expect(['held', 9, 0], null, 'read with an old epoch');
check(staleHeld.held?.length === 0, 'held returns no resources for an old epoch');
await expect(['covers', 9, 1, 'fs:docs/README.md'], { covers: false }, 'a shared folder does not cover a write');
await expect(['expire', 'X', 9], 'notExpired', 'the lease has not run out yet');
await expect(['tick', 10], null, 'advance to the exact lease boundary');
await expect(['covers', 9, 1, 'fs:src/app.js'], { covers: true }, 'an exclusive folder covers a write at the lease boundary');
await expect(['renew', 'H', 9, 1, 10], null, 'renew at the lease boundary');
await expect(['tick', 50], null, 'time passes');
const beforeExpiry = await dump();
await expect(['covers', 9, 1, 'fs:src/app.js'], { covers: false }, 'an expired lease immediately stops covering writes');
const expiredHeld = await expect(['held', 9, 1], null, 'query the expired lease');
check(expiredHeld.held?.length === 0, 'held returns no resources after the lease expires');
await expect(['renew', 'H', 9, 1, 1000], 'expired', 'a late heartbeat cannot renew an expired lease');
await expect(['renew', 'H', 9, 0, 1000], 'stale', 'a stale epoch is still refused');
check(JSON.stringify(await dump()) === JSON.stringify(beforeExpiry), 'queries and refused renewals leave the state unchanged');
await expect(['expire', 'X', 9], null, 'anyone may take back a task whose lease ran out');
await expect(['claim', 'H', 9, 1000], { epoch: 2 }, 'H comes back and takes it again: a new epoch');
await expect(['start', 'H', 9, 1], 'stale', 'its old epoch is refused');
await expect(['start', 'H', 9, 2], null, 'with the new epoch it may start');
await expect(['handoff', 'H', 9, 2, 'I'], { epoch: 3 }, 'H hands it to I (the epoch goes up again)');
await expect(['finish', 'H', 9, 2, 'ok'], 'notOwner', "H's late result cannot land");
// moves that are never allowed
await expect(['finish', 'C', 2, 1, 'ok'], 'badState', 'a finished task stays finished');
await expect(['post', 'A', 3, 'hard:99'], 'depUnknown', 'a task cannot wait for one that does not exist');
await expect(['post', 'Z', 1], { id: 10 }, 'Z posts something it may try once');
await expect(['claim', 'Z', 10, 1000], { epoch: 1 }, 'Z takes it');
await expect(['release', 'Z', 10, 1], null, 'Z gives it back');
await expect(['claim', 'Z', 10, 1000], 'capReached', 'only once: no task is worked on forever');
await expect(['claim', 'A', 'x', 1], 'parse', 'garbage is refused');
await expect(['fly', 'A'], 'parse', 'unknown moves are refused');
d = await dump();
check(d.tasks[2].merged && d.tasks[0].status === 'running' && d.tasks[4].status === 'done', `the story ends as told: ${d.tasks.map((t) => t.status).join()}`);

// An enforced RAID must also advance the clock on a write or heartbeat between periodic ticks.
const expiries = [];
const w = await Witness.open({ mode: 'enforced', leaseMs: 100, onExpire: (...args) => expiries.push(args) });
try {
  clearInterval(w.timer);
  let now = 10;
  w.now = () => now;
  await w.post([{ id: 't0', level: 0, dependsOn: [] }]);
  const task = await w.dispatched('t0', 'worker', '/work');
  check(task.ok, 'RAID dispatch obtains its lease and folder lock');
  w.heartbeat('t0', 'worker');
  await w.gate.locks.get(0);
  w.renewed.clear();
  now = 111;
  const write = await w.guardFor('t0', 'worker')('/work/late.txt', () => 'wrote');
  check(write.refused && !write.result, 'RAID write guard refuses a late write before periodic expiry');
  w.heartbeat('t0', 'worker');
  await w.gate.locks.get(0);
  const result = await w.dispatchEnd('t0', 'worker', 'completed');
  check(w.gate.rejects.some((r) => r.error === 'expired') && expiries.length === 1 && expiries[0].join() === 't0,worker' && result.error === 'stale',
    'a refused RAID renewal expires the dispatch once and fences its late result');
} finally {
  await w.finish([]);
}

// ── 2. random moves: every rule still holds, checked here without Lean ──
const k2 = await Kernel.open();
const agents = ['A', 'B', 'C', 'D'];
const keys = ['fs:/w', 'fs:/w/src', 'fs:/w/src/a.js', 'fs:/w/docs', 'fs:/x', 'fs:/w2', 'merge:/repo'];
let seed = 20261130;
const rnd = (n) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed % n;
};
const overlaps = (a, b) => a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);
const clashRes = (a, b) => overlaps(a.key, b.key) && (a.mode === 'x' || b.mode === 'x');
const blocking = (dp) => dp.kind !== 'soft';
const met = (s, dp) => {
  const u = s.tasks[dp.on];
  if (!u) return false;
  if (dp.kind === 'hard') return u.status === 'done';
  if (dp.kind === 'art') return u.artifacts.includes(dp.name);
  if (dp.kind === 'merge') return u.merged;
  return true;
};
const held = (st) => st === 'claimed' || st === 'running' || st === 'blocked';
const EDGES = new Set(['todo>claimed', 'claimed>todo', 'running>todo', 'blocked>todo', 'claimed>running', 'blocked>running',
  'running>blocked', 'running>done', 'running>failed', 'failed>todo', 'todo>cancelled', 'claimed>cancelled',
  'running>cancelled', 'blocked>cancelled', 'failed>cancelled', 'todo>todo', 'claimed>claimed', 'blocked>blocked']);
const depStr = (n) => {
  const on = rnd(n + 1);
  const r = rnd(10);
  return r < 5 ? `hard:${on}` : r < 7 ? `art:${on}:a${rnd(3)}` : r < 9 ? `merge:${on}` : `soft:${on}`;
};
const hasCycle = (nodes, edges) => {
  const state = new Map();
  const visit = (v) => {
    if (state.get(v) === 1) return true;
    if (state.get(v) === 2) return false;
    state.set(v, 1);
    for (const w of edges.get(v) || []) if (visit(w)) return true;
    state.set(v, 2);
    return false;
  };
  return nodes.some((v) => visit(v));
};

let s = await k2.send('dump');
let accepted = 0;
const kinds = new Map();
const MOVES = 4000;
const queue = []; // planned moves: now and then a merger shows up, and a paused task tries to go on
for (let n = 0; n < MOVES; n++) {
  const a = agents[rnd(agents.length)];
  const N = s.tasks.length;
  const id = rnd(N + 1);
  const t = s.tasks[id];
  const e = t && rnd(5) ? t.epoch : rnd(4);
  if (n % 200 === 199) {
    const done = s.tasks.filter((u) => u.status === 'done' && !u.merged);
    if (done.length) queue.push(['post', 'M', 1], ['claim', 'M', N, 99], ['start', 'M', N, 1], ['acquire', 'M', N, 1, 'x:merge:/repo'], ['merge', 'M', N, 1, 'merge:/repo', done[rnd(done.length)].id]);
    const paused = s.tasks.find((u) => u.status === 'blocked' && u.deps.every((dp) => met(s, dp)));
    if (paused) queue.push(['resume', paused.owner, paused.id, paused.epoch]);
  }
  const r = rnd(100);
  let f;
  if (queue.length) f = queue.shift();
  else if (r < 9) f = ['post', a, 1 + rnd(3), ...Array.from({ length: rnd(3) }, () => depStr(N))];
  else if (r < 13) f = ['adddep', a, id, depStr(N)];
  else if (r < 24) f = ['claim', a, id, rnd(40)];
  else if (r < 33) f = ['start', t && t.owner && rnd(4) ? t.owner : a, id, e];
  else if (r < 38) f = ['await', t && t.owner ? t.owner : a, id, e, depStr(N)];
  else if (r < 42) f = ['resume', t && t.owner ? t.owner : a, id, e];
  else if (r < 46) f = ['publish', t && t.owner ? t.owner : a, id, e, `a${rnd(3)}`];
  else if (r < 55) f = ['finish', t && t.owner && rnd(4) ? t.owner : a, id, e, rnd(3) ? 'ok' : 'fail'];
  else if (r < 58) f = ['release', t && t.owner ? t.owner : a, id, e];
  else if (r < 60) f = ['handoff', t && t.owner ? t.owner : a, id, e, agents[rnd(agents.length)]];
  else if (r < 62) f = ['renew', t && t.owner ? t.owner : a, id, e, rnd(40)];
  else if (r < 65) f = ['retry', a, id];
  else if (r < 68) f = ['cancel', t && t.owner ? t.owner : a, id];
  else if (r < 71) f = ['expire', a, id];
  else if (r < 84) f = ['acquire', t && t.owner ? t.owner : a, id, e, ...Array.from({ length: 1 + rnd(2) }, () => `${rnd(2) ? 'x' : 's'}:${keys[rnd(keys.length)]}`)];
  else if (r < 89) f = ['unlock', t && t.owner ? t.owner : a, id, e, keys[rnd(keys.length)]];
  else if (r < 93) {
    // aim at whoever holds the merge (if anyone) and at a done task
    const ml = s.locks.find((l) => l.key === 'merge:/repo' && l.mode === 'x');
    const m = ml && rnd(4) ? s.tasks[ml.task] : t;
    const done = s.tasks.filter((u) => u.status === 'done' && !u.merged);
    const target = done.length && rnd(4) ? done[rnd(done.length)].id : rnd(N + 1);
    f = ['merge', m && m.owner ? m.owner : a, m ? m.id : id, m && rnd(5) ? m.epoch : e, 'merge:/repo', target];
  }
  else f = ['tick', s.now + rnd(20)];
  const res = await k2.send(f);
  const s2 = await k2.send('dump');
  if (res.ok) {
    accepted++;
    kinds.set(f[0], (kinds.get(f[0]) || 0) + 1);
  } else if (JSON.stringify(s2) !== JSON.stringify(s)) failures.push(`refused move ${f.join(' ')} changed the state`);
  // one move: statuses only along the arrows; counters only up; finished stays finished
  for (const u of s.tasks) {
    const v = s2.tasks[u.id];
    if (!v) { failures.push(`task ${u.id} vanished`); continue; }
    if (u.status !== v.status && !EDGES.has(`${u.status}>${v.status}`)) failures.push(`${f.join(' ')} took t${u.id} ${u.status} → ${v.status}`);
    if (v.epoch < u.epoch || v.attempts < u.attempts || v.cap !== u.cap) failures.push(`${f.join(' ')}: counters of t${u.id} went down`);
    if (u.status === 'done' && v.status !== 'done') failures.push(`${f.join(' ')}: done t${u.id} changed`);
    if (u.artifacts.some((x) => !v.artifacts.includes(x)) || (u.merged && !v.merged)) failures.push(`${f.join(' ')}: t${u.id} lost what others wait for`);
  }
  if (s2.now < s.now) failures.push(`${f.join(' ')}: the clock went back`);
  s = s2;
  if (n % 25 !== 24 && n !== MOVES - 1) continue;
  // the whole invariant, and both graphs free of circles
  const holds = (i) => s.locks.some((l) => l.task === i);
  const depEdges = new Map();
  const waitEdges = new Map();
  for (const u of s.tasks) {
    for (const dp of u.deps) {
      if (dp.on >= s.tasks.length) failures.push(`t${u.id} waits for a task that does not exist`);
      else if (blocking(dp)) {
        if (!(s.tasks[dp.on].rank < u.rank)) failures.push(`rank does not go down t${u.id} → t${dp.on}`);
        depEdges.set(u.id, [...(depEdges.get(u.id) || []), dp.on]);
        const tgt = s.tasks[dp.on];
        if (u.status !== 'done' && u.status !== 'cancelled' && !met(s, dp) && tgt.status !== 'done' && tgt.status !== 'cancelled') waitEdges.set(u.id, [...(waitEdges.get(u.id) || []), dp.on]);
      }
    }
    if ((u.owner !== null) !== held(u.status)) failures.push(`t${u.id} ${u.status} with holder ${u.owner}`);
    if ((u.status === 'running' || u.status === 'done') && !u.deps.every((dp) => met(s, dp))) failures.push(`t${u.id} ${u.status} without what it waits for`);
    if (u.merged && u.status !== 'done') failures.push(`t${u.id} merged but ${u.status}`);
    if (u.attempts > u.cap) failures.push(`t${u.id} claimed ${u.attempts} > ${u.cap}`);
    if (u.wants.length && (u.status !== 'running' || holds(u.id))) failures.push(`t${u.id} wants while ${u.status}/holding`);
    if (u.wants.length) for (const w of u.wants) for (const l of s.locks) if (l.task !== u.id && clashRes(w, l)) waitEdges.set(u.id, [...(waitEdges.get(u.id) || []), l.task]);
  }
  for (const l of s.locks) if (!s.tasks[l.task] || s.tasks[l.task].status !== 'running') failures.push(`lock ${l.key} held by a task that is not running`);
  for (let x = 0; x < s.locks.length; x++)
    for (let y = x + 1; y < s.locks.length; y++) {
      const p = s.locks[x];
      const q = s.locks[y];
      if (p.task !== q.task && clashRes(p, q)) failures.push(`locks clash: ${p.key}/${p.mode} t${p.task} · ${q.key}/${q.mode} t${q.task}`);
    }
  const ids = s.tasks.map((u) => u.id);
  if (hasCycle(ids, depEdges)) failures.push('the task graph has a circle');
  if (hasCycle(ids, waitEdges)) failures.push('the wait-for graph has a circle');
  if (failures.length > 10) break;
}
const kindsSeen = ['post', 'adddep', 'claim', 'start', 'await', 'publish', 'finish', 'acquire', 'merge', 'expire'].filter((x) => !kinds.get(x));
check(accepted > 1000 && !kindsSeen.length, `the random moves did something (${accepted} accepted; never accepted: ${kindsSeen.join(', ') || 'none'})`);

// ── 3. LAB v0.5.0 commands and invariants L1–L6 (normal + refusal paths) ──
const kLab = await Kernel.open();
const labExpect = async (f, want, what) => {
  const r = await kLab.send(f);
  const ok = typeof want === 'string' ? r.ok === false && r.error === want : r.ok === true && Object.entries(want || {}).every(([key, v]) => r[key] === v);
  check(ok, `LAB ${what}: ${f.join(' ')} → ${JSON.stringify(r)}`);
  return r;
};
check(kLab.supportsLab() === true, 'v0.5.0 kernel reports supportsLab() === true');
const preLabDump = await kLab.send('dump');
check(preLabDump.lab === undefined, 'dump omits lab field before lab_init (v0.4.0 backward compatibility)');
// Refused before lab_init
await labExpect(['lab_branch_open', 1, 'g1-b1', 'alpha', 0], 'noContract', 'branch open before lab_init');
await labExpect(['lab_check_target', 'http://127.0.0.1:4410', 'GET', 1000], 'noContract', 'target check before lab_init');
await labExpect(['lab_record_evidence', 'E-1', 'g1-b1', 'true', 'dig1'], 'noContract', 'evidence before lab_init');
await labExpect(['lab_record_refute', 'R-1', 'E-1', 'alpha', 'beta', 'true'], 'noContract', 'refute before lab_init');
await labExpect(['lab_promote_finding', 'F-1', 'E-1', 'R-1'], 'noContract', 'promote before lab_init');
// Pre-existing exclusive lock overlapping immutableKeys blocks lab_init (L4)
await labExpect(['post', 'W', 3], { id: 0 }, 'post task 0');
await labExpect(['claim', 'W', 0, 1000], { epoch: 1 }, 'claim task 0');
await labExpect(['start', 'W', 0, 1], null, 'start task 0');
await labExpect(['acquire', 'W', 0, 1, 'x:fs:eval/bench.js'], { granted: true }, 'acquire eval/bench.js before lab_init');
await labExpect(['lab_init', 2, 2, 100, 2, 'true', 'digest-v1', 'imm:fs:eval', 'imm:fs:repo/test.js', 'allow:http://127.0.0.1:4410', 'allow:https://staging.example.com', 'deny:http://127.0.0.1:3939', 'meth:GET', 'meth:HEAD'],
  'immutablePath', 'L4: lab_init refused while exclusive lock overlaps immutableKeys');
await labExpect(['unlock', 'W', 0, 1, 'fs:eval/bench.js'], null, 'unlock eval/bench.js');
// L1: lab_init locks the contract once; second lab_init is refused (contractLocked)
await labExpect(['lab_init', 2, 2, 100, 2, 'true', 'digest-v1', 'imm:fs:eval', 'imm:fs:repo/test.js', 'allow:http://127.0.0.1:4410', 'allow:https://staging.example.com', 'deny:http://127.0.0.1:3939', 'meth:GET', 'meth:HEAD'],
  null, 'L1: lab_init locks contract');
const afterInit = await kLab.send('dump');
check(afterInit.lab && afterInit.lab.contract.evalDigest === 'digest-v1' && afterInit.lab.contract.maxBranches === 2, 'dump exposes locked lab contract');
await labExpect(['lab_init', 99, 99, 999, 99, 'false', 'digest-hack'], 'contractLocked', 'L1: second lab_init refused');
check(JSON.stringify(await kLab.send('dump')) === JSON.stringify(afterInit), 'L1: refused second lab_init leaves contract unchanged');
// L4: exclusive acquire overlapping immutableKeys is always refused; covers is always false; shared read is allowed
await labExpect(['acquire', 'W', 0, 1, 'x:fs:eval'], 'immutablePath', 'L4: exact immutable key exclusive acquire refused');
await labExpect(['acquire', 'W', 0, 1, 'x:fs:eval/bench.js'], 'immutablePath', 'L4: child of immutable folder exclusive acquire refused');
await labExpect(['acquire', 'W', 0, 1, 'x:fs:repo'], 'immutablePath', 'L4: parent overlapping immutable file exclusive acquire refused');
await labExpect(['acquire', 'W', 0, 1, 's:fs:eval/bench.js'], { granted: true }, 'L4: shared read on immutable key is allowed');
await labExpect(['covers', 0, 1, 'fs:eval/bench.js'], { covers: false }, 'L4: covers is false on immutable key');
await labExpect(['covers', 0, 1, 'fs:repo/test.js'], { covers: false }, 'L4: covers is false on immutable file');
await labExpect(['unlock', 'W', 0, 1, 'fs:eval/bench.js'], null, 'unlock shared read');
await labExpect(['acquire', 'W', 0, 1, 'x:fs:src/app.js'], { granted: true }, 'L4: non-immutable exclusive acquire succeeds');
await labExpect(['covers', 0, 1, 'fs:src/app.js'], { covers: true }, 'L4: covers is true on non-immutable exclusive lock');
// L5: generation, branch count, and cost budgets
await labExpect(['lab_branch_open', 0, 'g0-b1', 'alpha', 0], 'badRequest', 'L5: gen 0 refused');
await labExpect(['lab_branch_open', 3, 'g3-b1', 'alpha', 0], 'genLimit', 'L5: gen > maxGen refused');
await labExpect(['lab_branch_open', 1, 'g1-b1', 'alpha', 60], null, 'L5: open branch 1 (cost 60/100)');
await labExpect(['lab_branch_open', 1, 'g1-b1', 'alpha', 0], 'duplicateId', 'duplicate branch id refused');
await labExpect(['lab_branch_open', 1, 'g1-b2', 'beta', 50], 'budgetExceeded', 'L5: cost 60+50 > 100 refused');
await labExpect(['lab_branch_open', 2, 'g2-b1', 'beta', 40], null, 'L5: open branch 2 (cost 100/100, count 2/2)');
await labExpect(['lab_branch_open', 2, 'g2-b2', 'gamma', 0], 'budgetExceeded', 'L5: branch count > maxBranches refused');
// L6 + L5 rate limit: target allowlist, denied list, method allowlist, sliding 60s window
await labExpect(['lab_check_target', 'http://127.0.0.1:3939', 'GET', 100000], 'scopeDenied', 'L6: denied target refused');
await labExpect(['lab_check_target', 'http://127.0.0.1:5000', 'GET', 100000], 'scopeDenied', 'L6: unallowed target refused');
await labExpect(['lab_check_target', 'http://127.0.0.1:4410', 'DELETE', 100000], 'scopeDenied', 'L6: disallowed method refused');
await labExpect(['lab_check_target', 'http://127.0.0.1:4410', 'GET', 100000], null, 'L6: allowed origin + GET accepted (1/2)');
await labExpect(['lab_check_target', 'https://staging.example.com', 'HEAD', 100500], null, 'L6: allowed external origin + HEAD accepted (2/2)');
await labExpect(['lab_check_target', 'http://127.0.0.1:4410', 'GET', 101000], 'rateLimit', 'L5: 3rd request within 60s refused');
await labExpect(['lab_check_target', 'http://127.0.0.1:4410', 'GET', 5000], 'rateLimit', 'L5: rewinding now does not bypass rate limit');
await labExpect(['lab_check_target', 'http://127.0.0.1:4410', 'GET', 160000], null, 'L5: request accepted after 60s window slides');
// L2 + L3: evidence digest integrity, distinct-provider refutation, finding promotion
await labExpect(['lab_record_evidence', 'E-bad-br', 'missing', 'true', 'digest-v1'], 'unknownBranch', 'evidence for unknown branch refused');
await labExpect(['lab_record_evidence', 'E-tamp', 'g1-b1', 'true', 'digest-tampered'], 'evalTampered', 'L2/L4: mismatched evalDigest refused');
await labExpect(['lab_record_evidence', 'E-fail', 'g1-b1', 'false', 'digest-v1'], null, 'failing evidence recorded');
await labExpect(['lab_record_evidence', 'E-ok', 'g1-b1', 'true', 'digest-v1'], null, 'passing evidence recorded');
await labExpect(['lab_record_evidence', 'E-ok', 'g1-b1', 'true', 'digest-v1'], 'duplicateId', 'duplicate evidence id refused');
await labExpect(['lab_record_refute', 'R-same', 'E-ok', 'alpha', 'alpha', 'true'], 'sameProvider', 'L3: same-provider refutation refused');
await labExpect(['lab_record_refute', 'R-spoof', 'E-ok', 'gamma', 'beta', 'true'], 'badRequest', 'L3: spoofed originProvider refused');
await labExpect(['lab_record_refute', 'R-fail', 'E-ok', 'alpha', 'beta', 'false'], null, 'failed refutation recorded');
await labExpect(['lab_record_refute', 'R-on-fail', 'E-fail', 'alpha', 'beta', 'true'], null, 'passed refutation on failing evidence recorded');
await labExpect(['lab_record_refute', 'R-ok', 'E-ok', 'alpha', 'beta', 'true'], null, 'L3: distinct-provider passing refutation recorded');
await labExpect(['lab_promote_finding', 'F-noev', 'E-missing', 'R-ok'], 'unverified', 'L2: missing evidence refused');
await labExpect(['lab_promote_finding', 'F-failev', 'E-fail', 'R-on-fail'], 'unverified', 'L2: ok=false evidence refused');
await labExpect(['lab_promote_finding', 'F-failref', 'E-ok', 'R-fail'], 'unverified', 'L2: passed=false refutation refused');
await labExpect(['lab_promote_finding', 'F-mismatch', 'E-ok', 'R-on-fail'], 'unverified', 'L2: refutation for another evidence refused');
await labExpect(['lab_promote_finding', 'F-001', 'E-ok', 'R-ok'], null, 'L2/L3: valid finding promoted');
await labExpect(['lab_promote_finding', 'F-001', 'E-ok', 'R-ok'], 'duplicateId', 'duplicate finding id refused');
const labFinal = await kLab.send('dump');
check(labFinal.lab.findingCount === 1 && labFinal.lab.findings.join() === 'F-001' && labFinal.lab.spentCost === 100 && labFinal.lab.branchCount === 2,
  `LAB final dump matches expected state: ${JSON.stringify(labFinal.lab)}`);
kLab.close();
k.close();
k2.close();

if (failures.length) {
  console.error(`✗ kernel: ${failures.length} problem(s):\n- ${failures.slice(0, 12).join('\n- ')}`);
  process.exit(1);
}
console.log(`ok   kernel: the swarm story, ${MOVES} random moves (${accepted} accepted), every rule held`);
