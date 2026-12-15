// Real HTTP, session persistence, startTurn, dequeue and turn/steer with a fake CLI.
// Run with CRUNCH_SCRATCH set. Neither an external service nor a real model is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { DAILY_PORT, keeper, request, startServer } from './lib/testserver.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.argv[2] || 26483);
assert(Number.isInteger(port) && port > 0 && port <= 65535 && port !== DAILY_PORT);
const scratch = process.env.CRUNCH_SCRATCH;
assert(scratch && path.isAbsolute(scratch), 'Set CRUNCH_SCRATCH to an absolute test folder');
const keep = keeper({ log: null });
const dir = fs.mkdtempSync(path.join(scratch, 'gm-observation-'));
keep.dirs.add(dir);
const home = path.join(dir, 'home');
const world = path.join(dir, 'world');
fs.mkdirSync(home, { recursive: true });
Object.assign(process.env, {
  TEMP: dir, TMP: dir, TMPDIR: dir, HOME: home, USERPROFILE: home,
  CRUNCH_BROWSER_PROFILES: path.join(dir, 'profiles'),
  CRUNCH_KERNEL_FETCH: 'off', CRUNCH_UPDATE_CHECK: 'off', CRUNCH_TEST_GOALS: 'off',
});
const start = () => startServer({
  root, world, port, keep,
  env: { CRUNCH_MOCK_SPEED: '30', CRUNCH_TEST_GM_BATCH_MS: '60', CRUNCH_USAGE_AUTO: 'off' },
});
const api = (method, url, body) => request(port, method, url, body);
const until = async (read, ok, name) => {
  const end = Date.now() + 14000;
  do {
    const value = await read();
    if (ok(value)) return value;
    await delay(45);
  } while (Date.now() < end);
  throw new Error('Timed out: ' + name);
};
const send = (id, action, content) => api('POST', '/api/sessions/' + id + '/' + action, { content, display: { text: content } });
const detail = (id) => api('GET', '/api/sessions/' + id);
const stop = (id) => api('POST', '/api/sessions/' + id + '/stop', {});

try {
  const { ws, pid } = await start();
  const modelRef = 'codex/fake-codex';
  const g = (await api('POST', '/api/gm/start', { modelRef })).session;
  assert(g?.id && g.modelRef === modelRef, 'Expected the fake Codex harness');
  const gm = () => detail(g.id);
  const state = async () => (await api('GET', '/api/gm')).gm;
  await api('PATCH', '/api/gm', { wake: { on: true }, notify: { level: 'quiet' } });
  const a = await api('POST', '/api/sessions', { workspace: ws, modelRef: 'mock/mock-agent', permission: 'read', title: 'Watched chat' });
  assert(a.id && a.modelRef === 'mock/mock-agent');
  await api('PATCH', '/api/sessions/' + a.id, { gmWatched: true });

  const interrupted = await send(g.id, 'turn', 'steer-wait before STOP');
  assert(interrupted.turnId);
  const queued = await send(g.id, 'queue', 'steer-wait queued');
  assert.equal(queued.mode, 'queued');
  // Join the live stream before STOP. Its end follows the asynchronous save
  // attempt. The restart below checks the persisted state independently.
  const stream = await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/sessions/' + g.id + '/stream' }, resolve);
    req.on('error', reject);
    req.setTimeout(14000, () => req.destroy(new Error('Timed out waiting for STOP')));
  });
  assert.equal(stream.statusCode, 200);
  const [stopped] = await Promise.all([stop(g.id), finished(stream.resume())]);
  assert(stopped.aborted);
  const before = await gm();
  assert(!before.run && before.turns.at(-1)?.id === interrupted.turnId);
  assert.equal(before.turns.at(-1).outcome, 'aborted');
  assert(before.session.gm.noticePaused);
  assert.equal(before.session.queue[0].id, queued.item.id);
  await keep.stopAndWait(pid);
  await start();
  const restored = await gm();
  assert(!restored.run && restored.session.gm.noticePaused);
  assert.equal(restored.turns.at(-1)?.id, interrupted.turnId);
  assert.equal(restored.session.queue[0].id, queued.item.id);
  assert.equal(restored.session.gm.noticeQueue, 'queued');
  console.log('ok  STOP and a user queue survive an isolated server restart');

  const first = await send(g.id, 'turn', 'steer-wait fresh message');
  assert(first.turnId);
  assert.equal((await state()).noticePaused, false);
  assert((await send(a.id, 'turn', '[ask]')).turnId);
  const child = await until(() => detail(a.id), (v) => v.session?.pendings?.length === 1, 'child choice');
  const item = child.session.pendings[0].id;
  await until(state, (v) => v.notices === 1, 'unread BOSS');
  await delay(120);
  assert.equal((await state()).notices, 1);
  assert.equal((await send(g.id, 'steer', 'finish the first turn')).mode, 'steer');
  const after = await until(gm, (v) => !v.run && v.turns.length >= before.turns.length + 2, 'queued turn');
  const [direct, next] = after.turns.slice(-2);
  assert.equal(direct.id, first.turnId);
  assert.equal(next.display.text, 'steer-wait queued');
  assert.equal(next.outcome, 'ok');
  assert.equal(after.session.queue.length, 0);
  const injected = (row) => row.events.filter((ev) => ev.type === 'steer' && ev.from === 'notice');
  assert.equal(injected(direct).length, 0);
  const packets = injected(next);
  assert.equal(packets.length, 1);
  assert.equal(packets[0].notices.filter((n) => n.k === 'boss').length, 1);
  assert(packets[0].text.includes('item ' + item));
  assert.equal(next.events.filter((ev) => ev.type === 'steer.read' && ev.ids.includes(packets[0].id)).length, 1);
  assert(next.events.some((ev) => ev.type === 'text.delta' && ev.text.includes('steered:') && ev.text.includes(item)));
  await delay(170);
  const last = await gm();
  assert.equal(last.turns.length, before.turns.length + 2);
  assert(!last.run && !last.session.gm.noticePaused);
  assert.equal(last.session.gm.notices, 0);
  assert.equal(last.session.gm.noticeUnknown, 0);
  assert.equal((await stop(g.id)).aborted, false);
  assert.equal((await state()).noticePaused, false);
  await stop(a.id);
  await until(() => detail(a.id), (v) => !v.run, 'child stop');
  console.log('ok  new input resumes, first turn stays separate, queued fake Codex receives one BOSS, idle STOP ignored');
} finally {
  for (const pid of keep.live.keys()) await keep.stopAndWait(pid);
  await keep.removeDir(dir);
  assert(!fs.existsSync(dir), 'The isolated test directory is still in use');
}
