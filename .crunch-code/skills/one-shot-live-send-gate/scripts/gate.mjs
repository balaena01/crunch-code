import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const [mode = '--help', ...args] = process.argv.slice(2);
const cases = ['lazy', 'conflict', 'idle', 'eager', 'decline', 'direct'];
const usage = 'gate.mjs --help | check | ' + cases.join(' | ') +
  ' | report | live-read-once --approved-one-read-turn <session-id> antigravity/default\n' +
  'Only live-read-once can submit. Requires an authorized isolated READ session on 127.0.0.1:3944.';
const live = mode === 'live-read-once';
const origin = 'http://127.0.0.1:3944';
const model = 'antigravity/default';
const prompt = 'Read-only verification. Do not use tools or access files or the network. Reply only READ_OK.';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const present = file => !!fs.lstatSync(file, { throwIfNoEntry: false });

function reserve(lock, spent) {
  assert(!present(spent));
  fs.writeFileSync(lock, 'reserved\n', { flag: 'wx' });
  assert(!present(spent));
}

async function offline(root, selected) {
  const source = path.resolve('server/search/events.js');
  const { searchEnvelope, searchSignal, ordinaryLookup, searchKitActive } = await import(pathToFileURL(source));
  const lazy = { title: 'MCP Tool search', kind: 'execute',
    rawInput: { ServerName: 'crunch_search', ToolName: 'search', Arguments: '{"q":"sample"}' } };
  const valid = u => searchEnvelope(u, 'search', { requireServer: true });
  const checks = {
    lazy: () => searchSignal(lazy) === 'named' && valid(lazy),
    conflict: () => !valid({ ...lazy, _meta: { mcp: { serverName: 'other' } } }),
    idle: () => !searchSignal({}) && !searchKitActive({ ids: [] }),
    eager: () => searchSignal({ title: 'mcp_crunch_search_search' }) === 'named',
    decline: () => !valid({ ...lazy, kind: 'edit' }),
    direct: () => ordinaryLookup({ title: 'Search', kind: 'search', rawInput: { q: 'sample' } }) === 'search',
  };
  assert(searchKitActive({ ids: ['crunch-search'] }));
  const fake = path.resolve('scripts/fixtures/fake-acp.mjs');
  const r = spawnSync(process.execPath, [fake, 'agent', 'stdio'], {
    cwd: root, timeout: 8000, encoding: 'utf8', windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot || '', CRUNCH_DATA_DIR: root, PORT: '3944' },
    input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n',
  });
  assert.equal(r.status, 0);
  const reply = JSON.parse(r.stdout.split(/\r?\n/).find(line => line.startsWith('{')));
  assert(reply.id === 1 && reply.result.protocolVersion === 1);
  for (const name of selected) {
    assert(checks[name]());
    const dir = fs.mkdtempSync(path.join(root, 'synthetic-' + name + '-'));
    if (name === 'idle') {
      const lock = path.join(dir, 'dummy-lock'), spent = path.join(dir, 'dummy-spent');
      reserve(lock, spent);
      assert.throws(() => reserve(lock, spent), { code: 'EEXIST' });
      assert.throws(() => reserve(spent, lock), { code: 'ERR_ASSERTION' });
    }
  }
  console.log('fake-acp OK | synthetic OK ' + selected.length);
}

async function request(route, body) {
  const r = await fetch(origin + route, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(r.ok);
  return r;
}

async function main() {
  if (mode === '--help') return console.log(usage);
  const id = args[1];
  if (live) {
    assert(args.length === 3 && args[0] === '--approved-one-read-turn' &&
      /^[a-f0-9]{12}$/.test(id) && args[2] === model, 'approval required');
  } else assert(!args.length && [...cases, 'check', 'report'].includes(mode));
  const scratch = process.env.CRUNCH_SCRATCH;
  assert(scratch && path.isAbsolute(scratch));
  const root = path.join(fs.realpathSync(scratch), 'read-probe');
  if (!present(root) && !live && mode !== 'report') fs.mkdirSync(root);
  if (present(root)) assert(fs.lstatSync(root).isDirectory());
  const spent = path.join(root, 'real-send-spent');
  const lock = path.join(root, 'real-send-reserved');
  if (mode === 'report') {
    const n = present(root) ? fs.readdirSync(root, { withFileTypes: true })
      .filter(x => x.isDirectory() && x.name.startsWith('synthetic-')).length : 0;
    return console.log('| synthetic-* | reserved | real-send-spent |\n|---:|---|---|\n| ' +
      n + ' | ' + present(lock) + ' | ' + present(spent) + ' |');
  }
  if (!live) return offline(root, cases.includes(mode) ? [mode] : cases);
  assert(!present(lock) && !present(spent));
  const data = path.join(root, 'data'), work = path.join(root, 'work');
  for (const dir of [data, work, path.join(data, 'sessions')]) assert(fs.lstatSync(dir).isDirectory());
  assert.equal(fs.readdirSync(work).length, 0);
  const server = read(path.join(data, 'server.lock'));
  assert(server.host === '127.0.0.1' && server.port === 3944);
  const check = s => assert(s.id === id && s.workspace === work && s.modelRef === model && s.permission === 'read');
  const disk = read(path.join(data, 'sessions', id + '.json'));
  check(disk);
  assert(!disk.running && disk.turns.length === 0);
  await offline(root, cases);
  const route = '/api/sessions/' + id;
  const status = await (await request('/api/extensions/search', { session: id, action: 'status' })).json();
  assert(status.status === 'ok' && status.readOnly === true && status.enabled === true);
  const detail = await (await request(route)).json();
  check(detail.session);
  assert(detail.session.modelReady && !detail.run && detail.turnsTotal === 0);
  // Keep the exclusive reservation even if the process dies before recording the outcome.
  reserve(lock, spent);
  let result = 'unknown';
  try {
    const r = await request(route + '/turn', { content: prompt, display: { text: prompt } });
    assert.equal(r.status, 202);
    result = 'accepted';
  } finally {
    fs.writeFileSync(spent, result + '\n', { flag: 'wx' });
  }
  console.log('accepted | real-send-spent');
}
main().catch(e => {
  if (!live) console.error('Check location', /gate\.mjs:(\d+)/.exec(e.stack)?.[1]);
  console.error(e.message === 'approval required' ? 'STOP approval required' : 'STOP check failed. Do not retry a live send. Run report.');
  process.exitCode = 1;
});
