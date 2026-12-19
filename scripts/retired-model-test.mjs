// Synthetic legacy sessions and an isolated mock server. Never load the application entry point here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { featureWorld } from './lib/feature-world.mjs';
import { request, startServer } from './lib/testserver.mjs';

const { world, data, keep, cleanup } = featureWorld('retired-model');
const root = fileURLToPath(new URL('../', import.meta.url));
const workspace = path.join(world, 'project');
const old = 'crunchserver/fixture', current = 'mock/mock-agent';
const unknown = { key: 'err.modelUnknown' };
async function bind(exclude) {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const chosen = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return chosen === exclude || chosen === 3939 ? bind(exclude) : chosen;
}
try {
  fs.mkdirSync(workspace, { recursive: true });
  const { Settings } = await import('../server/settings.js');
  const { SessionStore } = await import('../server/sessions.js');
  const files = await import('../server/session-files.js');
  const { keyFixOf } = await import('../server/outcome.js');
  const { KEY_FILES } = await import('../server/keyfiles.js');
  const { Orchestrator } = await import('../server/orchestrator/index.js');
  const { assign } = await import('../server/orchestrator/policy.js');
  const settings = new Settings();
  const dir = path.join(data, 'sessions');
  const load = () => new SessionStore({ settings, dir, runner: () => assert.fail('unexpected turn') });
  const seed = load();
  settings.env.defaultModel = null;
  settings.file.defaultModel = old;
  assert.equal(settings.defaultModel, old);
  assert.equal(settings.resolve(old), null);
  assert.throws(() => settings.upsertProvider('crunchserver'), { key: 'err.idReserved' });
  assert.ok(!settings.models().some(m => m.ref === old));
  assert.throws(() => seed.create({ quiet: true }), unknown);
  settings.env.defaultModel = current;
  assert.throws(() => seed.create({ modelRef: old, quiet: true }), unknown);
  assert.throws(() => seed.create({ kind: 'gm', modelRef: old }), unknown);
  assert.ok(KEY_FILES.includes('crunch-server.json'));
  const fix = keyFixOf('crunch-server.json');
  assert.equal(fix.fix, 'crunchServer');
  assert.doesNotMatch(fix.en, /New token|OPTIONS/);
  console.log('PASS retired defaults, model list and legacy protection');

  const chat = seed.create({ title: 'Fixture', quiet: true });
  const id = chat.id;
  const folder = path.join(data, 'scratch', id, 'partner');
  fs.mkdirSync(folder, { recursive: true });
  const attachment = path.join(folder, 'fixture.txt');
  fs.writeFileSync(attachment, 'historical attachment');
  const pending = seed.queueItem({ content: 'held' });
  Object.assign(chat, { partner: 'fixture', modelRef: old, titleSource: 'partner', queue: [pending] });
  chat.messages.push({ role: 'assistant', content: 'history' });
  const historical = { id: 'old-turn', model: { ref: old }, display: { from: 'partner', text: 'archived prompt' },
    events: [{ type: 'partner', state: 'file', name: 'fixture.txt', path: attachment }], outcome: 'ok' };
  files.writeTurnFile(dir, id, historical);
  chat.turns.push(files.rowOf(historical));
  files.writeIndex(files.pathsOf(dir, id).index, chat.turns);
  seed.save(chat, true);
  const other = seed.create({ title: 'Other', quiet: true });
  fs.mkdirSync(path.join(data, 'scratch', other.id), { recursive: true });
  other.modelRef = old;
  seed.save(other, true);
  const store = load(), s = store.get(id);
  assert.ok(!s.partner && !store.meta(s).modelReady);
  assert.equal(s.messages[0].content, 'history');
  assert.throws(() => store.startTurn(id, { content: 'test' }, { modelRef: current }), unknown);
  assert.throws(() => store.startTurn(other.id, { content: 'test' }), unknown);
  assert.throws(() => store.sendQueued(id, pending.id), unknown);
  assert.equal(store.meta(s).queue[0].manualOnly, true);
  store.patch(id, { archived: true, title: 'Renamed' });
  assert.equal(s.title, 'Renamed');
  assert.ok(s.archived);
  store.patch(id, { archived: false, modelRef: current, quiet: true });
  assert.throws(() => store.patch(id, { modelRef: old }), unknown);
  assert.throws(() => store.patch(id, { orch: { swarm: { models: [old] } } }), unknown);
  assert.throws(() => store.startTurn(id, { content: 'test' }, { swarmResume: { record: { models: [current, old] } } }), unknown);
  assert.throws(() => store.startTurn(id, { content: 'test' }, { modelRef: old }), unknown);
  store.save(s, true);
  const resumed = load(), ready = resumed.get(id);
  assert.equal(ready.modelRef, current);
  const sent = [];
  resumed.startTurn = (_, body) => sent.push(body.content);
  for (const kind of [null, 'gm']) {
    ready.kind = kind;
    const fresh = ['one', 'two'].map(content => resumed.queueItem({ content }));
    if (kind) ready.queue.push(resumed.queueItem({ content: 'notice', display: { from: 'notice' } }));
    ready.queue.push(...fresh);
    assert.equal(resumed.meta(ready).queue.at(-1).manualOnly, undefined);
    for (let i = 0; i < 3; i++) resumed.sendNext(ready);
    assert.deepEqual(sent.splice(0), ['one', 'two']);
    assert.equal(ready.queue[0].id, pending.id);
    assert.equal(ready.queue.length, kind ? 2 : 1);
  }
  resumed.sendQueued(id, pending.id);
  assert.deepEqual(sent, ['held']);
  console.log('PASS history, explicit switch, queue persistence and mixed chat/GM queues');
  const orch = new Orchestrator({ settings, harnesses: {}, runner: () => assert.fail('unexpected RAID') });
  Object.defineProperty(orch.store, 'profiles', { value: { defaultWorker: 'base', profiles: [{ id: 'base', modelRef: old }] } });
  await assert.rejects(orch.run({ s, run: { ac: new AbortController() }, content: 'test', model: settings.resolve(current) }), { key: 'err.orch.raidRetired' });
  const ctx = {
    models: [settings.resolve(current)], resolve: ref => settings.resolve(ref), sessionModelRef: current,
    profiles: { defaultWorker: 'base', profiles: [{ id: 'base', name: 'Base' }, { id: 'old', modelRef: old }] },
    policy: { bench: [], pool: 'profiles', rules: { review: { strategy: 'fixed', prefer: ['old'] } } },
    stats: { bucket: () => ({ n: 0 }), totals: () => ({ ok: 0, n: 0 }) }, typeDef: () => ({}),
  };
  const task = { id: 'task', type: 'normal' };
  assert.equal(assign([task], ctx).slots[0].modelRef, current);
  assert.throws(() => assign([{ ...task, type: 'review' }], ctx), unknown);
  assert.throws(() => assign([{ ...task, profile: 'old' }], ctx), unknown);
  assert.throws(() => assign([task], ctx, { existing: [{ taskId: task.id, modelRef: old }] }), unknown);
  console.log('PASS RAID and Swarm reject unavailable selections');

  const port = await bind();
  const retiredPort = await bind(port);
  const srv = await startServer({ root, world, port, keep, env: { CRUNCH_SERVER_LISTEN: '127.0.0.1:' + retiredPort } });
  const probe = net.createServer();
  await new Promise((resolve, reject) => probe.once('error', reject).listen(retiredPort, '127.0.0.1', resolve));
  await new Promise(resolve => probe.close(resolve));
  const status = endpoint => new Promise((resolve, reject) => {
    http.get(srv.base + endpoint, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  for (const endpoint of ['/api/crunch-server', '/api/crunch-server/partners', '/v1/messages', '/mcp']) {
    assert.equal(await status(endpoint), 404);
  }
  assert.ok((await request(port, 'GET', '/api/models')).models.some(m => m.ref === current));
  assert.equal(await status('/api/tailnet'), 200);
  const sessions = (await request(port, 'GET', '/api/sessions')).sessions;
  assert.equal(sessions.length, 2);
  assert.ok(!sessions.some(x => x.partner));
  const file = '/partner-file?path=' + encodeURIComponent(attachment);
  const api = '/api/sessions/';
  const log = await request(port, 'GET', api + id);
  assert.equal(log.turns[0].model.ref, old);
  assert.equal(log.turns[0].display.from, 'partner');
  assert.deepEqual(log.turns[0].events, historical.events);
  assert.ok(log.session.queue[0].manualOnly);
  assert.equal(await request(port, 'GET', api + id + file), 'historical attachment');
  assert.equal(await status(api + other.id + file), 403);
  assert.ok((await request(port, 'POST', api + other.id + '/turn', { content: 'blocked' })).error);
  assert.equal((await request(port, 'PATCH', api + other.id, { modelRef: current })).modelRef, current);
  // A text-only mock answer completes without opening an approval card.
  assert.ok((await request(port, 'POST', api + other.id + '/turn', { content: '[code]' })).turnId);
  let result;
  for (let i = 0; i < 80; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    result = await request(port, 'GET', api + other.id);
    if (!result.run && result.turns?.length) break;
  }
  assert.equal(result.turns.length, 1);
  assert.equal(result.turns[0].outcome, 'ok');
  console.log('PASS no partner listener or routes, owner-only attachments and explicit mock turn');
} finally {
  await cleanup();
}
