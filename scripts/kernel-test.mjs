// The kernel (kernel/, proved in Lean) from the outside: the wire format, a Swarm-style story played as
// kernel moves (agents posting, taking and handing over work, with the moves that must be refused), and a
// few thousand random moves after which every rule is checked again here, independently of Lean.
// Skipped when the kernel is not built (`npm run kernel`, needs Lean: https://lean-lang.org).
import { Kernel, kernelPath } from '../server/kernel/index.js';

if (!kernelPath()) {
  console.log('- kernel: not built, skipped (npm run kernel)');
  process.exit(0);
}

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
};

const k = await Kernel.open();
check(k && k.info.theorems.length === 6, `the kernel says hello with its six theorems (${k && k.info.theorems.join(', ')})`);
const send = (...f) => k.send(f);
const expect = async (f, error, what) => {
  const r = await k.send(f);
  check(error ? r.ok === false && r.error === error : r.ok === true, `${what}: ${f.join(' ')} → ${JSON.stringify(r)}`);
  return r;
};

// ── 1. the swarm story: "make this web app faster", nobody plans it all up front ──
// A looks around and starts investigating
await expect(['post', 'A', ''], null, 'A posts "find why it is slow"'); // t0
await expect(['claim', 'A', 0], null, 'A takes it');
await expect(['start', 'A', 0], null, 'A starts');
// A: "the DB queries look slow, can someone dig in?"
await expect(['post', 'A', ''], null, 'A asks for a DB analysis'); // t1
await expect(['claim', 'B', 1], null, 'B takes the DB analysis');
await expect(['claim', 'E', 1], 'badState', 'E cannot take it too: one holder');
await expect(['start', 'B', 1], null, 'B starts');
await expect(['finish', 'B', 1, 'ok'], null, 'B finds the missing index');
// C fixes it with B's finding: the fix waits for the analysis
await expect(['post', 'C', '1'], null, 'C posts the fix, waiting for the analysis'); // t2
await expect(['claim', 'C', 2], null, 'C takes the fix');
await expect(['lock', 'C', 'c:/app/db'], null, 'C writes in c:/app/db');
await expect(['start', 'C', 2], null, 'C starts (the analysis is done)');
// D's test waits for the fix
await expect(['post', 'D', '2'], null, 'D posts a test of the fix'); // t3
await expect(['claim', 'D', 3], null, 'D takes the test');
await expect(['start', 'D', 3], 'depsNotDone', 'D cannot start before the fix is done');
await expect(['lock', 'D', 'c:/app'], 'lockHeld', 'D cannot write in c:/app while C writes inside it');
await expect(['lock', 'D', 'c:/app/db/index.sql'], 'lockHeld', 'nor inside c:/app/db');
await expect(['lock', 'D', 'c:/app/dbx'], null, 'c:/app/dbx is a different folder');
await expect(['unlock', 'D', 'c:/app/dbx'], null, 'D lets it go');
await expect(['finish', 'C', 2, 'ok'], null, 'C finishes the fix');
await expect(['unlock', 'C', 'c:/app/db'], null, 'C stops writing');
await expect(['start', 'D', 3], null, 'now D can start');
// D: "the fix made another page slow" — a new task appears during the run
await expect(['post', 'D', '2'], null, 'D posts a follow-up nobody planned'); // t4
await expect(['finish', 'D', 3, 'ok'], null, 'D finishes the test');
await expect(['claim', 'E', 4], null, 'E is free and takes the follow-up');
await expect(['handoff', 'A', 4, 'B'], 'notOwner', 'A cannot hand over a task it does not hold');
await expect(['handoff', 'E', 4, 'B'], null, 'E hands it to B');
await expect(['start', 'E', 4], 'notOwner', 'E no longer holds it');
await expect(['start', 'B', 4], null, 'B starts the follow-up');
await expect(['finish', 'B', 4, 'fail'], null, 'B fails once');
await expect(['retry', 'E', 4], null, 'E puts it back on the board');
await expect(['claim', 'E', 4], null, 'E takes it');
await expect(['start', 'E', 4], null, 'E starts');
await expect(['finish', 'E', 4, 'ok'], null, 'E fixes it');
// A is done investigating and joins the review
await expect(['finish', 'A', 0, 'ok'], null, 'A finishes the investigation');
await expect(['post', 'A', '2,3,4'], null, 'A posts the review of everything'); // t5
await expect(['claim', 'A', 5], null, 'A takes the review');
await expect(['start', 'A', 5], null, 'A starts the review');
// moves that are never allowed
await expect(['finish', 'C', 2, 'ok'], 'badState', 'a finished task stays finished');
await expect(['cancel', 'B', 2], 'badState', 'a finished task cannot be cancelled');
await expect(['post', 'A', '9'], 'depUnknown', 'a task cannot wait for one that does not exist yet (no cycles)');
await expect(['claim', 'A', 42], 'noTask', 'no task 42');
await expect(['unlock', 'B', 'c:/app/db'], 'notHeld', 'B never held c:/app/db');
await expect(['claim', 'A', 'x'], 'parse', 'garbage is refused');
await expect(['fly', 'A'], 'parse', 'unknown moves are refused');
const story = await k.send('dump');
check(story.tasks.map((t) => t.status).join() === 'done,done,done,done,done,running' && story.locks.length === 0, `the story ends as told: ${story.tasks.map((t) => t.status).join()}`);

// ── 2. random moves: every rule still holds, checked here without Lean ──
const k2 = await Kernel.open();
const agents = ['A', 'B', 'C', 'D'];
const paths = ['c:/w', 'c:/w/src', 'c:/w/src/a.js', 'c:/w/docs', 'c:/x', 'c:/w2'];
let seed = 20261130;
const rnd = (n) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed % n;
};
const overlaps = (a, b) => a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);
const EDGES = new Set(['todo>claimed', 'claimed>claimed', 'claimed>todo', 'running>todo', 'claimed>running', 'running>done', 'running>failed', 'failed>todo', 'todo>cancelled', 'claimed>cancelled', 'running>cancelled', 'failed>cancelled']);
let accepted = 0;
let tasks = 0;
let prev = [];
const MOVES = 4000;
for (let n = 0; n < MOVES; n++) {
  const a = agents[rnd(agents.length)];
  const id = rnd(tasks + 2);
  const r = rnd(100);
  let f;
  if (r < 12) f = ['post', a, [...new Set(Array.from({ length: rnd(3) }, () => rnd(tasks + 2)))].join(',')];
  else if (r < 30) f = ['claim', a, id];
  else if (r < 45) f = ['start', a, id];
  else if (r < 60) f = ['finish', a, id, rnd(3) ? 'ok' : 'fail'];
  else if (r < 66) f = ['release', a, id];
  else if (r < 71) f = ['handoff', a, id, agents[rnd(agents.length)]];
  else if (r < 76) f = ['retry', a, id];
  else if (r < 81) f = ['cancel', a, id];
  else if (r < 92) f = ['lock', a, paths[rnd(paths.length)]];
  else f = ['unlock', a, paths[rnd(paths.length)]];
  const res = await k2.send(f);
  if (res.ok) accepted++;
  if (res.ok && f[0] === 'post') tasks++;
  // a move changes at most one task, along an arrow
  const d = await k2.send('dump');
  const changed = d.tasks.filter((t, i) => prev[i] && prev[i] !== t.status);
  for (const t of changed) if (!EDGES.has(`${prev[t.id]}>${t.status}`)) failures.push(`move ${f.join(' ')} took t${t.id} ${prev[t.id]} → ${t.status}`);
  if (changed.length > 1) failures.push(`move ${f.join(' ')} changed ${changed.length} tasks`);
  if (!res.ok && (changed.length || d.tasks.length !== prev.length)) failures.push(`refused move ${f.join(' ')} changed something`);
  prev = d.tasks.map((t) => t.status);
  if (n % 50 !== 49 && n !== MOVES - 1) continue;
  for (const t of d.tasks) {
    if (t.deps.some((x) => x >= t.id)) failures.push(`t${t.id} waits for a later task ${t.deps}`);
    if ((t.owner !== null) !== (t.status === 'claimed' || t.status === 'running')) failures.push(`t${t.id} ${t.status} with holder ${t.owner}`);
    if ((t.status === 'running' || t.status === 'done') && t.deps.some((x) => d.tasks[x].status !== 'done')) failures.push(`t${t.id} ${t.status} before its deps are done`);
  }
  for (let i = 0; i < d.locks.length; i++) for (let j = i + 1; j < d.locks.length; j++) if (overlaps(d.locks[i].path, d.locks[j].path)) failures.push(`locks clash: ${d.locks[i].path} / ${d.locks[j].path}`);
  if (failures.length > 10) break;
}
check(accepted > 600 && tasks > 50, `the random moves did something (${accepted} accepted, ${tasks} tasks)`);
k.close();
k2.close();

if (failures.length) {
  console.error(`✗ kernel: ${failures.length} problem(s):\n- ${failures.slice(0, 12).join('\n- ')}`);
  process.exit(1);
}
console.log(`ok   kernel: the swarm story, ${MOVES} random moves (${accepted} accepted, ${tasks} tasks), every rule held`);
