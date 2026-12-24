import './lib/test-env.mjs';
import assert from 'node:assert/strict';
import { checkDataDir } from './lib/test-paths.mjs';
import { formatAcpToolOutput as format } from '../server/harness/acp.js';
import { crunchShRules } from '../server/prompt.js';
import { SH_MCP_TOOLS } from '../server/sh/mcp.js';

await checkDataDir();
const block = (text) => ({ type: 'text', text });
const content = (text) => [{ type: 'content', content: block(text) }];
const body = 'SyntaxError\n[exit 1]';
const error = 'Encountered error in tool execution: ' + body;
const wrapped = { content: [block(body)], isError: true };
assert.equal(format(content(body), body), body);
assert.equal(format(content(' ' + body), body + '\n'), ' ' + body);
assert.equal(format(content(body), wrapped), body);
assert.equal(format(content(body), error), error);
assert.equal(format(content(error), wrapped), error);
assert.equal(format(content('stdout'), 'stderr'), 'stdout\nstderr');
assert.equal(format(null, body), body);
assert.equal(format(content(body), null), body);
assert.equal(format([], { ...wrapped, _meta: {}, content: [
  block('a'), { type: 'image' }, { type: 'resource_link' }, { type: 'resource_link', uri: 'file:///a.txt' }, block('b'),
] }), 'a\nfile:///a.txt\nb');
const withLink = [block('a'), { type: 'resource_link', uri: 'file:///a.txt' }];
assert.equal(format(withLink.map((c) => ({ type: 'content', content: c })), { content: withLink }), 'a\nfile:///a.txt');
for (const raw of [{ ...wrapped, extra: 1 }, { content: [{ type: 'diff' }] }]) {
  assert.equal(format([], raw), JSON.stringify(raw, null, 1));
}
const long = 'x'.repeat(4001);
assert.equal(format(content(long), long), long.slice(0, 4000));
assert.equal(format(content('a'), long), 'a\n' + long.slice(0, 3998));

assert.deepEqual(SH_MCP_TOOLS.map((tool) => tool.name), ['run', 'run_batch', 'session']);
const tools = JSON.stringify(SH_MCP_TOOLS);
assert.doesNotMatch(tools, /"(anyOf|oneOf|\$ref)":/);
const rules = crunchShRules().join('\n');
for (const text of [rules, tools]) {
  for (const word of ['outline', 'slice', 'smart_digest', 'probe', '$OUT_<id>', '$FILE_<id>', 'detach_on_timeout', '120s']) {
    assert.ok(text.includes(word), word);
  }
}
for (const text of [rules, SH_MCP_TOOLS[0].description]) {
  assert.match(text, /Built-in .?grep.? uses Rust ERE/);
  assert.match(text, /exit 1.*0 matches/i);
  for (const word of ['\\(', 'rg -F', 'wsl -- bash -lc', "<< 'PY'", '$CRUNCH_SCRATCH', 'Python < 3.12']) {
    assert.ok(text.includes(word), word);
  }
}
console.log('ACP tool output and crunch-sh guidance passed');
