// node scripts/hero-activity-test.mjs — synthetic session index rows, no server or model.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heroWork } from '../server/hero-activity.js';
import { modelActivity } from '../web/js/hero-activity.js';

const one = 'mock/first', two = 'mock/second', base = 'mock/parent';
const chat = (seq = 1, turns = []) => ({ id: 's' + seq, seq, modelRef: base, turns });
const run = (ref = one) => ({ turnId: 'live', kind: 'turn', model: { ref }, startedAt: 300 });
const end = (id, endedAt, ref = one) => ({ id, endedAt, outcome: 'ok', model: { ref } });
const meta = (s, current, state, host) => ({ seq: s.seq, kind: s.kind || 'chat', phase: current?.phase,
  heroWork: heroWork(s, current, state, host) });
const agent = (id, ref, state = 'working') => ({ id, model: { ref }, state, lastWokeAt: 400 });
const swarm = (turn, ...agents) => ({ swarmOf: () => ({ turn, agents: new Map(agents.map((a) => [a.id, a])) }) });

test('active chat follows the actual turn, then its finish time even after a model switch', () => {
  const s = chat();
  const current = { ...run(), phase: 'write' };
  const group = modelActivity([meta(s, current, 'working')]).get(one);
  assert.equal(group.active[0].phase, 'write');
  assert.equal(group.active[0].at, 300);
  assert.deepEqual([group.working, group.waiting], [1, 0]);
  s.turns.push({ ...end('live', 400), stats: { tools: 2, tokOut: 12 } });
  s.modelRef = two;
  s.updatedAt = 900;
  const switched = modelActivity([meta(s, { ...run(two), turnId: 'next', startedAt: 1000 }, 'working')]);
  assert.equal(switched.get(two).working, 1);
  assert.equal(switched.get(one).working, 0);
  assert.deepEqual(heroWork(s), [{ ref: one, state: 'reply', at: 400, tools: 2 }]);
  assert(!switched.has(base));
});

test('a GM session and a watched chat are separate, approvals count once, deferred items do not block', () => {
  const gm = { ...chat(2), kind: 'gm', pendings: [{ deferred: true }] };
  const watched = { ...chat(), gmWatched: true, gmBy: {}, pendingCount: 3 };
  const a = meta(gm, run(), 'working'), b = meta(watched, run(), 'blocked');
  const group = modelActivity([a, b]).get(one);
  assert.deepEqual([group.working, group.waiting], [1, 1]);
  assert.deepEqual(group.active.map((x) => x.kind), ['chat', 'gm']);
  assert.equal(modelActivity([meta(gm)]).size, 0);
});

test('SWARM counts each working member under its resolved model, and waits only on the owner', () => {
  const s = { ...chat(), orch: { swarm: { models: [base, null] } } };
  const turn = { ...run(base), kind: 'swarm', phase: 'write' };
  const a = agent('A', one), b = { ...agent('B', one), pendingApprovals: 2 };
  const host = swarm(turn, a, b, agent('C', two), agent('D', two, 'held'), agent('E', null));
  const active = modelActivity([meta(s, turn, 'blocked', host)]);
  assert.deepEqual([...active.keys()], [one, two]);
  assert.deepEqual(active.get(one).active.map((x) => [x.agent, x.state, x.phase]), [['B', 'waiting', undefined], ['A', 'working', undefined]]);
  assert.equal(active.get(two).working, 1);
  b.pendingApprovals = 0;
  a.state = 'idle';
  a.lastEventAt = 420;
  const next = modelActivity([meta(s, turn, 'working', host)]).get(one);
  assert.deepEqual([next.working, next.waiting, next.recent[0].at], [1, 0, 420]);
  turn.party = { over: true };
  assert(!heroWork(s, turn, 'working', host));
});

test('never assign SWARM to a parent, stale run, label, missing agent or configured model', () => {
  const s = chat();
  const turn = { ...run(base), kind: 'swarm' };
  assert(!heroWork(s, turn, 'working'));
  assert(!heroWork(s, turn, 'working', swarm({ ...turn }, agent('A', one))));
  s.turns = [
    { ...end('a', 1), kind: 'swarm', swarm: null },
    { ...end('b', 2), swarm: { agents: [{ id: 'A', model: { label: one }, turns: 1 }] } },
    { ...end('c', 3), model: { label: one } },
  ];
  assert(!heroWork(s));
});

test('completed SWARM uses only members who participated, at the group end, once per member', () => {
  const a = { ...agent('A', one), turns: 3 };
  const agents = [a, a, { ...agent('B', one), turns: 1 }, { ...agent('C', two), turns: 0 }];
  const s = chat(1, [{ ...end('sw', 800, base), kind: 'swarm', swarm: { agents } }]);
  assert.deepEqual(heroWork(s), [
    { ref: one, agent: 'A', state: 'ended', at: 800, turns: 3, groupEnd: true },
    { ref: one, agent: 'B', state: 'ended', at: 800, turns: 1, groupEnd: true },
  ]);
});

test('SWARM suspension, limit holds and idle agents cannot leave active counts behind', () => {
  const turn = { ...run(base), kind: 'swarm' };
  const held = { ...agent('A', one, 'held'), turnN: 4, lastEventAt: 530 };
  const a = { ...agent('B', one), turnN: 3 };
  const host = swarm(turn, held, a);
  const group = modelActivity([meta(chat(), turn, 'working', host)]).get(one);
  assert.deepEqual([group.working, group.active[0].turns], [1, 3]);
  assert.deepEqual([group.recent[0].state, group.recent[0].at], ['held', 530]);
  assert(!heroWork(chat(), turn, 'working', { swarmOf: () => ({ ...host.swarmOf(), suspended: true }) }));
  assert(!heroWork(chat(), turn, 'blocked', {}));
});

test('the current snapshot replaces replays, archives and removals without double counting', () => {
  const row = end('same', 210);
  const s = chat(4, [row, row, end('live', 230)]);
  const hub = new Map();
  for (let i = 0; i < 12; i++) hub.set(s.id, meta(s, run(), 'working'));
  const current = modelActivity(hub.values()).get(one);
  assert.deepEqual([current.working, current.recent.length], [1, 1]);
  hub.set(s.id, meta({ ...s, archived: true }));
  assert.equal(modelActivity(hub.values()).size, 0);
  hub.set(s.id, meta(s));
  assert.equal(modelActivity(hub.values()).get(one).recent.length, 2);
  hub.clear();
  assert.equal(modelActivity(hub.values()).size, 0);
});

test('match by full provider and model reference, even when labels are identical', () => {
  const refs = new Map([[one, { name: 'First' }], ['other/first', { name: 'First' }]]);
  const sessions = [meta(chat(1), run(one), 'working'), meta(chat(2), run('other/first'), 'blocked'),
    meta(chat(3), run('removed/first'), 'working')];
  const groups = modelActivity(sessions, refs);
  assert.deepEqual([...groups.values()].map((g) => [g.working, g.waiting]), [[1, 0], [0, 1]]);
  assert.deepEqual([...modelActivity(sessions, new Set([one])).keys()], [one]);
});

test('no activity for a new session, non-chat sessions or RAID, no changes to its scores', () => {
  const s = chat();
  assert(!heroWork(s));
  const stats = Object.freeze({ raid: { done: 2, total: 2 } });
  s.turns = [{ ...end('raid', 30), kind: 'orch' }, { ...end('old', 40), stats }];
  assert(!heroWork(s, { ...run(), kind: 'orch' }, 'working'));
  assert(!heroWork(s, { ...run(), raid: stats.raid }, 'working'));
  for (const kind of ['character', 'review', 'skill']) assert(!heroWork({ ...s, kind }, run(), 'blocked'));
  assert.deepEqual(stats, { raid: { done: 2, total: 2 } });
});

test('ambiguous restart records, invalid timestamps and non-model references stay out of recent activity', () => {
  const s = chat(3, [{ ...end('restart', 310), outcome: 'interrupted' }, end('missing', null), end('future', Infinity)]);
  assert(!heroWork(s));
  for (const ref of ['mock/*', 'model', 'mock/../bad', 'mock//bad', 'mock/bad name', 'mock/' + 'x'.repeat(201)]) {
    assert(!heroWork(s, run(ref), 'working'));
  }
  const current = { ...run('mock/family/model:1'), startedAt: null };
  assert.deepEqual(heroWork(s, current, 'working'), [{ ref: current.model.ref, state: 'working', at: null }]);
});

test('recent activity is limited, ordered by real end times and never scored', () => {
  const group = modelActivity([
    meta(chat(1, [end('a', 100), { ...end('b', 610), outcome: 'aborted' }])),
    meta(chat(2, [{ ...end('c', 750), outcome: 'error' }, end('d', 640), end('invalid', -1)])),
  ]).get(one);
  assert.deepEqual(group.recent.map((x) => [x.seq, x.at, x.state]), [[2, 750, 'error'], [2, 640, 'ended'], [1, 610, 'stopped']]);
  assert.equal(group.working + group.waiting, 0);
});

test('read at most three index rows and no raw content, paths, events or titles', () => {
  const trap = () => { throw Error('unexpected field read'); };
  const turns = Array.from({ length: 4 }, (_, i) => end(String(i), i + 1));
  Object.defineProperty(turns, '0', { get: trap });
  for (const field of ['display', 'events', 'messages']) Object.defineProperty(turns[3], field, { get: trap });
  const s = chat(7, turns);
  for (const field of ['workspace', 'preview', 'title', 'activity', 'modelRef']) Object.defineProperty(s, field, { get: trap });
  const work = heroWork(s);
  assert.equal(work.length, 3);
  assert.deepEqual(Object.keys(work[0]).sort(), ['at', 'ref', 'state']);
});
