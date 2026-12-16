// Custom HTML provider configuration is abolished; verify host rejects it and never touches custom origins.
import assert from 'node:assert/strict';
import { searchHost } from '../server/search/host.js';
import { defaultWebProvider } from '../server/search/web.js';

const origin = 'https://search.example.org';
const s = { id: 'test', workspace: 'fixture', permission: 'edit', modelRef: 'fixture/agent', searchWebOff: true, searchEnabled: false };
const store = { settings: { crunchSearch: false }, sessions: new Map([[s.id, s]]), runs: new Map(), dir: 'fixture' };
const host = searchHost(store);
let called = 0;
host.resources.transport = async () => { called++; throw new Error('No outbound request expected'); };

const status = await host.page(s, { action: 'status' });
assert.equal(status.status, 'ok');
assert.equal('enabled' in status, false);
assert.deepEqual(status.webProvider, defaultWebProvider());

for (const body of [
  { action: 'webProvider', provider: 'html', origin, permitted: true },
  { action: 'webProvider', provider: 'searxng', origin, engine: 'docs', permitted: true },
  { action: 'webProvider', provider: 'wiby' },
  { action: 'webProvider', provider: 'off' },
  { action: 'tools', enabled: false },
  { action: 'clear' },
  { action: 'invoke', tool: 'search', args: { source: 'web', q: 'test' } },
  { action: 'invoke', tool: 'read', args: { url: 'https://docs.python.org/3/library/pathlib.html' } },
]) {
  assert.equal((await host.page(s, body)).status, 'invalid_input');
}
assert.deepEqual((await host.page(s, { action: 'status' })).webProvider, defaultWebProvider());
assert.equal(called, 0);
console.log('PASS custom provider and toggle actions rejected; built-in meta stays fixed');
