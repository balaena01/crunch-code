// Offline ACP replay with synthetic values. No server, real CLI or external calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eagerIssues, heldIssues, lazySearch, lazySh, observedIndex, packed, syntheticLookup } from './fixtures/search-mcp-calls.mjs';

const scratch = process.env.CRUNCH_SCRATCH;
if (!path.isAbsolute(scratch || '')) throw new Error('Use an absolute CRUNCH_SCRATCH');
const dir = fs.mkdtempSync(path.join(scratch, 'search-acp-'));
Object.assign(process.env, {
  CRUNCH_DATA_DIR: path.join(dir, 'data'), CRUNCH_WORKSPACE: dir, CRUNCH_PROVIDER: 'mock',
  CRUNCH_SCRATCH: dir, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, TMPDIR: dir, TMP: dir, TEMP: dir,
});
const { runAcpTurn, equipArgs } = await import('../server/harness/acp.js');
const { mcpTool: ag } = await import('../server/harness/acp-agents.js');
const { mcpTool: grok } = await import('../server/harness/grok.js');
const { mcpTool: gemini } = await import('../server/harness/gemini.js');
const { gmKit } = await import('../server/gm/host.js');
const { shKit } = await import('../server/sh/kit.js');
const { searchKit } = await import('../server/search/kit.js');
const { prepare } = await import('../server/search/tools.js');
const { discover } = await import('../server/search/catalog.js');
const noCards = process.argv.includes('--no-cards');
const { requestApproval, answerApproval } = noCards ? {} : await import('../server/approvals.js');
const peer = fileURLToPath(new URL('./fixtures/search-mcp-peer.mjs', import.meta.url));
const url = 'http://127.0.0.1:1/unused';
const equip = { id: 'fixture-docs', name: 'Fixture' };
const queries = {
  search: { q: 'hidden-search' },
  search_issues: { q: 'hidden-issue', perPage: 5 },
  get_file_contents: { owner: 'hidden-owner', repo: 'hidden-repo', path: 'hidden-path', ref: 'hidden-ref' },
  fetch: { url: 'https://example.invalid/hidden-url' },
  lookup: { collection: 'hidden-collection', candidate: 'hidden-candidate' },
};
const batch = () => Object.entries(queries).map(([tool, input]) => packed(tool, tool, { ...input }));
const opts = { url, token: 'fixture' };
const base = {
  ids: [equip.id],
  acpConfig: () => ({ ids: [equip.id], mcpServers: [{ name: equip.id, type: 'http', url, headers: [] }] }),
  resolve(full) {
    const [id, tool] = full.split('/');
    if (id !== equip.id || !Object.hasOwn(queries, tool)) return null;
    return { id, tool, full, equip, card: { rarity: 1 } };
  },
};
function kitFor(resolve = base.resolve) {
  const gm = gmKit({ ...opts, base: { ...base, resolve } });
  return shKit({ ...opts, base: searchKit(gm, url, 'fixture', dir) });
}

async function replay(calls, { mode = 'ask', answer = 'allow', silent = false, resolve, mcpTool = grok, holdPending = false } = {}) {
  const events = [], requests = [], ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  const emit = (ev) => {
    events.push(ev);
    if (!noCards && ev.type === 'approval.request') queueMicrotask(() => {
      if (answer === 'downgrade') mode = 'read';
      answerApproval(ev.id, answer === 'deny' ? 'deny' : 'allow');
    });
  };
  const approve = async (o) => {
    if (!noCards) return requestApproval({ ...o, scope: 'search-replay', mode });
    // Observe only the adapter callback. Do not create or answer app approval cards.
    requests.push({ id: o.id, tool: o.tool, noAlways: o.noAlways, ...o.details });
    if (answer === 'downgrade') mode = 'read';
    return answer === 'deny' ? 'deny' : 'allow';
  };
  approve.mode = () => mode;
  try {
    await runAcpTurn({
      id: 'fixture', label: 'Fixture', bin: () => ({ command: process.execPath, prefix: [peer] }),
      args: () => [], mcp: true, mcpTool, holdPending,
    }, {
      messages: [{ role: 'user', content: JSON.stringify({ calls, silent }) }],
      workspace: dir, scratch: dir, signal: ac.signal, skills: false, permission: mode, approve,
      equipKit: kitFor(resolve), emit, resume: holdPending ? 'fixture' : null,
    });
  } finally { clearTimeout(timer); }
  const of = (type) => events.filter((e) => e.type === type);
  assert.ok(!/hidden-|zipfile/.test(JSON.stringify([events, requests])), 'Private payload in ACP events');
  assert.ok(of('tool.call').every((e) => e.id === 'sh' || e.args === '{}'));
  assert.ok(of('tool.result').every((e) => e.id === 'sh' || e.output === ''));
  if (noCards) assert.ok(!events.some((e) => e.type.startsWith('approval.')), 'Unexpected app approval event');
  const cards = noCards ? requests : of('approval.request');
  const choices = of('text.delta').map((e) => e.text).join('').split(',');
  return { cards, choices, tools: of('tool.call'), results: of('tool.result'), errors: of('error').map((e) => e.message) };
}

// The Antigravity READ capture has four notifications and one request. Both
// argument fields are objects, including on the permission request itself.
function checkLookup(frames, server, tool, input) {
  const calls = frames.map(({ params }) => params.update ?? params.toolCall);
  assert.deepEqual(frames.map(({ method }, i) => [method, calls[i].sessionUpdate, calls[i].status]), [
    ['session/update', 'tool_call', 'in_progress'],
    ['session/update', 'tool_call_update', 'pending'],
    ['session/request_permission', 'tool_call', 'pending'],
    ['session/update', 'tool_call_update', 'in_progress'],
    ['session/update', 'tool_call_update', 'completed'],
  ]);
  assert.ok(frames.every((f) => f.jsonrpc === '2.0' && f.params.sessionId === 'fixture'));
  assert.ok(Number.isInteger(frames[2].id));
  assert.deepEqual(frames[2].params.options.map((o) => o.kind), ['allow_once', 'reject_once']);
  assert.equal(calls[4].rawOutput, 'hidden-output');
  assert.deepEqual(calls[4].content, [{ type: 'content', content: { type: 'text', text: 'hidden-content' } }]);
  for (const call of calls) {
    assert.equal(call.toolCallId, calls[0].toolCallId);
    assert.equal(call.name, 'call_mcp_tool');
    assert.equal(call.kind, 'execute');
    assert.equal(call.title, 'MCP Tool ' + tool);
    assert.deepEqual(call.args, { Arguments: input, ServerName: server, ToolName: tool });
    assert.deepEqual(call.rawInput, call.args);
    assert.deepEqual(ag(call, [server]), { server, tool });
    assert.deepEqual(equipArgs(call.rawInput, call.title), input);
  }
}

checkLookup(observedIndex, 'crunch-search', 'search', { q: 'zipfile', source: 'docs' });
const indexReplay = await replay([observedIndex], { mode: 'read', mcpTool: ag });
assert.deepEqual(indexReplay.choices, ['allow-once']);
assert.deepEqual(indexReplay.cards, []);
assert.deepEqual(indexReplay.errors, []);
assert.deepEqual(indexReplay.tools.map((e) => e.name), ['crunch-search/search']);
assert.deepEqual(indexReplay.results.map((e) => e.ok), [true]);

// Exercise the local plan and index with the synthetic permission input only.
const lookup = observedIndex[2].params.toolCall;
const plan = prepare(ag(lookup, ['crunch-search']).tool, equipArgs(lookup.rawInput, lookup.title));
assert.equal(plan.network, false);
const match = discover(plan.args);
assert.equal(match.sent_query, false);
assert.equal(match.status, 'ok');
assert.ok(match.items.some((item) => item.name === 'zipfile' && item.via === 'index' && !item.verified_body));
console.log('PASS observed Antigravity READ frame structure, synthetic input and offline index hit');

// No external equipment was observed. Reuse the same wire layout with fixture identities and inputs.
const substitutions = ['search_issues', 'get_file_contents', 'fetch'];
const targets = substitutions.map((tool) => equip.id + '/' + tool);
const variants = substitutions.map((tool, i) => {
  const frames = syntheticLookup(906 + i, tool, queries[tool]);
  checkLookup(frames, equip.id, tool, queries[tool]);
  return frames;
});
for (const [mode, answer] of [['ask', 'allow'], ['ask', 'deny'], ['read', 'allow']]) {
  const allow = mode === 'ask' && answer === 'allow';
  const opts = { mode, answer, mcpTool: ag };
  const run = await replay(variants, opts);
  assert.deepEqual(run.errors, []);
  assert.deepEqual(run.tools.map((e) => e.name), targets);
  assert.deepEqual(run.cards.map((e) => e.target), mode === 'ask' ? targets : []);
  for (const request of run.cards) {
    assert.equal(request.tool, 'use_equipment:' + request.target);
    assert.equal(request.risk, 'medium');
    assert.equal(request.equip.id, equip.id);
    assert.equal(request.preview, request.target + '\n"…"');
  }
  assert.deepEqual(run.choices, targets.map(() => allow ? 'allow-once' : 'reject-once'));
  assert.deepEqual(run.results.map((e) => e.ok), targets.map(() => allow));
  if (allow) continue;
  const silent = await replay(variants, { ...opts, silent: true });
  const list = targets.map((target) => 'use_equipment ' + target).join('; ');
  assert.deepEqual(silent.cards.map((e) => e.target), mode === 'ask' ? targets : []);
  assert.deepEqual(silent.results.map((e) => e.ok), [false, false, false]);
  assert.equal(silent.errors.length, 1);
  assert.ok(silent.errors[0].includes('refused 3 of its actions (' + list + ')'));
  assert.equal(silent.errors[0].includes('READ'), mode === 'read');
}
console.log('PASS synthetic Antigravity equipment requests, masked values, ASK, READ and both refusal lists');

// The extra args envelope was present on the captured request. Conflicting
// servers, operations or executable fields in that copy are synthetic.
const conflictingArgs = [
  syntheticLookup(920, 'search_issues', queries.search_issues),
  syntheticLookup(921, 'get_file_contents', queries.get_file_contents),
  JSON.parse(JSON.stringify(observedIndex)),
];
conflictingArgs[0][2].params.toolCall.args.ServerName = 'crunch-search';
conflictingArgs[1][2].params.toolCall.args.ToolName = 'fetch';
conflictingArgs[2][2].params.toolCall.args.Arguments.command = 'hidden-command';
const blocked = await replay(conflictingArgs, { mcpTool: ag });
assert.deepEqual(blocked.choices, conflictingArgs.map(() => 'reject-once'));
assert.equal(blocked.cards.length, 0);
console.log('PASS synthetic conflicts in the repeated permission envelope are refused');

const names = Object.keys(queries).map((tool) => equip.id + '/' + tool);
const allowed = names.map(() => 'allow-once'), rejected = names.map(() => 'reject-once');
for (const answer of ['allow', 'deny', 'read', 'downgrade']) {
  const { cards, choices, tools } = await replay(batch(), { answer, mode: answer === 'read' ? 'read' : 'ask' });
  assert.deepEqual(choices, answer === 'allow' ? allowed : rejected);
  assert.deepEqual(tools.map((e) => e.name), names);
  assert.ok(tools.every((e) => e.equip?.id === equip.id && e.card?.rarity === 1));
  assert.deepEqual(cards.map((e) => e.target), names.slice(0, answer === 'read' ? 0 : answer === 'downgrade' ? 1 : names.length));
  assert.ok(cards.every((e) => e.tool === 'use_equipment:' + e.target && e.risk === 'medium' && e.equip?.id === equip.id));
}
console.log('PASS registered equipment, masked calls / approvals / results, READ and live mode change');

// A repository ref is optional. The file path is private even on the default branch.
const remotePath = { path: 'hidden-default-branch' };
const remoteFile = packed('remote-file', 'get_file_contents', remotePath);
const localFile = packed('local-file', 'get_file_contents', remotePath);
localFile[1].params.toolCall.rawInput.path = 'hidden-local-file';
const fileCalls = await replay([remoteFile, localFile]);
assert.deepEqual(fileCalls.choices, ['allow-once', 'reject-once']);
assert.deepEqual(fileCalls.cards.map((c) => c.target), [equip.id + '/get_file_contents']);

// These variants are synthetic too. Some adapters send the server only at permission time.
function exchange(id, first, permission) {
  const frames = packed(id, 'search', {});
  frames[0].params.update = { ...first, toolCallId: id, sessionUpdate: 'tool_call', status: 'pending' };
  frames[1].params.toolCall = { toolCallId: id, ...permission };
  return frames;
}
const explicit = [
  exchange('lazy-equip', { kind: 'execute', title: 'MCP Tool fetch',
    rawInput: { ServerName: equip.id, ToolName: 'fetch', Arguments: JSON.stringify(queries.fetch) } },
    { title: 'Run call_mcp_tool', rawInput: {} }),
  exchange('lazy-file', { kind: 'execute', title: 'Run call_mcp_tool', rawInput: { arguments: {
    serverName: equip.id, toolName: 'get_file_contents', arguments: queries.get_file_contents,
  } } }, { rawInput: null }),
  exchange('lazy-empty', { kind: 'execute', title: 'Run call_mcp_tool',
    rawInput: JSON.stringify({ ServerName: equip.id, ToolName: 'search_issues', Arguments: queries.search_issues }) },
    { rawInput: '{ }' }),
  eagerIssues,
  exchange('eager-file', { kind: 'other', title: 'Run mcp_fixture_docs_get_file_contents', rawInput: remotePath }, {}),
];
const held = [
  exchange('held', { kind: 'other', title: 'fetch(url: hidden-site)', rawInput: queries.fetch },
    { _meta: { 'gemini-cli': { mcp: { server_name: equip.id, tool_name: 'fetch' } } } }),
  heldIssues,
  exchange('gemini-file', { kind: 'other', title: 'get_file_contents(path: hidden-path)', rawInput: remotePath },
    { _meta: { 'gemini-cli': { mcp: { server_name: equip.id, tool_name: 'get_file_contents' } } } }),
];
for (const [calls, mcpTool, holdPending] of [[explicit, ag, false], [held, gemini, true]]) {
  const optionIds = (kind) => calls.map((frames) => frames.at(-1).params.options.find((o) => o.kind === kind).optionId);
  const { cards, choices } = await replay(calls, { mcpTool, holdPending });
  assert.deepEqual(choices, optionIds('allow_once'));
  assert.equal(cards.length, calls.length);
  assert.ok(cards.every((e) => e.equip?.id === equip.id && e.tool === 'use_equipment:' + e.target));
  const read = await replay(calls, { mode: 'read', mcpTool, holdPending });
  assert.deepEqual(read.choices, optionIds('reject_once'));
  assert.equal(read.cards.length, 0);
}
console.log('PASS explicit lazy, eager and permission-only equipment identities');

function changed(id, edit) {
  const pair = packed(id, 'search_issues', { q: 'hidden-value' });
  edit(pair[1].params.toolCall, pair[0].params.update, pair[1].params);
  return pair;
}
const conflicts = [
  changed('title', (tc) => { tc.title = 'other__search_issues'; }),
  changed('name', (tc) => { tc.name = 'other__search_issues'; }),
  changed('old', (_, prev) => { prev.rawInput.tool_name = 'fixture-docs__search'; }),
  changed('server', (tc) => { tc.rawInput.tool_input.server_name = 'different'; }),
  changed('meta', (tc) => { tc._meta = { mcp: { server_name: 'crunch-search', tool_name: 'search' } }; }),
  changed('action', (tc) => { tc.rawInput.tool_input.toolName = 'fetch'; }),
  changed('variant', (tc) => { tc.rawInput.variant = 'Shell'; }),
  changed('exec', (tc) => { tc.kind = 'execute'; }),
  changed('cmd', (tc) => { tc.rawInput.tool_input.cmd = 'hidden-command'; }),
  changed('path', (tc) => { tc.rawInput.tool_input.path = 'hidden-path'; }),
  changed('edit', (tc) => { tc.locations = [{ path: 'hidden-path' }]; }),
  changed('file', (tc) => { tc.rawInput.tool_input.args = '{"file_path":"hidden-path"}'; }),
  changed('diff', (tc) => { tc.content = [{ type: 'diff', path: 'hidden-path' }]; }),
  changed('unknown', (tc) => { tc.rawInput.tool_name = tc.title = 'fixture-docs__missing'; }),
  changed('persistent', (_, __, p) => { p.options = p.options.filter((o) => o.kind !== 'allow_once'); }),
  packed('missing', 'search', { q: 'hidden-value' }, 'absent'),
];
const swapped = changed('swapped', (_, prev) => { prev.rawInput.tool_name = 'fixture-docs__search'; });
swapped.splice(1, 0, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fixture',
  update: { ...swapped[1].params.toolCall, sessionUpdate: 'tool_call_update', status: 'pending' } } });
conflicts.push(swapped);
for (const holdPending of [false, true]) {
  const { cards, choices } = await replay(conflicts, { holdPending });
  assert.deepEqual(choices, conflicts.map(() => 'reject-once'));
  assert.equal(cards.length, 0);
}
for (const resolve of [() => null, () => { throw new Error('hidden-failure'); },
  (full) => ({ ...base.resolve(full), selfGuarded: true }), (full) => ({ ...base.resolve(full), id: 'other' })]) {
  const { cards, choices } = await replay(batch(), { resolve });
  assert.deepEqual(choices, rejected);
  assert.equal(cards.length, 0);
}
console.log('PASS mismatched identities, unsafe shapes, missing tools, resolver failure and persistent-only permission');

const generic = exchange('generic', { title: 'Search', kind: 'search', rawInput: { q: 'hidden-query' } }, { rawInput: {} });
const ordinary = await replay([generic]);
assert.deepEqual(ordinary.choices, ['allow-once']);
assert.ok(ordinary.cards[0].noAlways && ordinary.cards[0].risk === 'high' && ordinary.cards[0].tool === 'search');
const unregistered = exchange('unregistered', generic[0].params.update,
  { _meta: { 'gemini-cli': { mcp: { server_name: 'absent', tool_name: 'search' } } } });
const unknown = await replay([unregistered], { mcpTool: gemini, holdPending: true });
assert.deepEqual(unknown.choices, ['reject-once']);
assert.equal(unknown.cards.length, 0);
console.log('PASS generic lookup asks once, unregistered MCP cannot use generic approval');

for (const holdPending of [false, true]) {
  const { choices, tools, cards } = await replay([lazySh, lazySearch], { mode: 'read', mcpTool: ag, holdPending });
  assert.deepEqual(choices, ['yes', 'allow']); // Delegated to the local guards. No tool executes in this peer.
  assert.deepEqual(tools.map((e) => e.name), ['crunch-sh/run', 'crunch-search/search']);
  assert.equal(JSON.parse(tools[0].args).cmd, 'ls -la');
  assert.equal(cards.length, 0);
}
const sh = lazySh[0].params.update;
assert.equal(ag({ ...sh, rawInput: { ...sh.rawInput, CommandLine: 'fixture' } }, ['crunch-sh']), null);
const wrapped = { tool_name: 'call_mcp_tool', arguments: JSON.stringify(sh.rawInput) };
assert.deepEqual(ag({ kind: 'execute', title: 'Run call_mcp_tool', rawInput: wrapped }, ['crunch-sh']), { server: 'crunch-sh', tool: 'run' });
assert.deepEqual(equipArgs(wrapped), { cmd: 'ls -la' });
assert.deepEqual(equipArgs({ arguments: wrapped.arguments }, 'Run call_mcp_tool'), { cmd: 'ls -la' });
assert.deepEqual(equipArgs({ tool_name: 'call_mcp_tool', ...sh.rawInput }), { cmd: 'ls -la' });
const silent = await replay([batch()[1], conflicts[2], conflicts[3]], { mode: 'read', silent: true });
assert.equal(silent.errors.length, 1);
assert.match(silent.errors[0], /refused 3 .*fixture-docs\/search_issues.*READ/);
const declined = await replay([batch()[3]], { answer: 'deny', silent: true });
assert.match(declined.errors[0], /refused 1 .*fixture-docs\/fetch/);
console.log('PASS synthetic lazy MCP, empty permission inputs and redacted refusal list on silent turns');
