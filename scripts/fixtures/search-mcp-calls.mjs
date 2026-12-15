// Observed structure from one isolated Antigravity READ request. IDs, option
// labels, argument values and outputs are synthetic. Each wire object is separate.
function antigravityLookup(id, server, tool, input) {
  const envelope = () => ({ Arguments: { ...input }, ServerName: server, ToolName: tool });
  const call = (sessionUpdate, status) => ({
    sessionUpdate, toolCallId: 'fixture-' + id, name: 'call_mcp_tool', args: envelope(), status, kind: 'execute',
    title: 'MCP Tool ' + tool, rawInput: envelope(),
  });
  const notify = (update) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fixture', update } });
  return [
    notify(call('tool_call', 'in_progress')),
    notify(call('tool_call_update', 'pending')),
    { jsonrpc: '2.0', id, method: 'session/request_permission', params: {
      sessionId: 'fixture', toolCall: call('tool_call', 'pending'),
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject once', kind: 'reject_once' },
      ],
    } },
    notify(call('tool_call_update', 'in_progress')),
    notify({ ...call('tool_call_update', 'completed'), rawOutput: 'hidden-output',
      content: [{ type: 'content', content: { type: 'text', text: 'hidden-content' } }] }),
  ];
}

export const observedIndex = antigravityLookup(905, 'crunch-search', 'search', { q: 'zipfile', source: 'docs' });

// Only the five-frame layout was observed. All other equipment calls are synthetic.
export function syntheticLookup(id, tool, input) {
  return antigravityLookup(id, 'fixture-docs', tool, input);
}

// The remaining cases are synthetic. Some peers give less input at permission time.

// Reconstruct the eager call described in server/harness/acp-list.js (agy 1.5.23).
// The update order and option IDs follow scripts/fixtures/fake-acp.mjs.
// The equipment name, underscore mapping, lookup and summary values are synthetic.
const eager = {
  toolCallId: 'eager', title: 'Run mcp_fixture_docs_search_issues', kind: 'other',
  rawInput: { q: 'hidden-issue', toolSummary: 'hidden-summary' },
};
export const eagerIssues = [
  { jsonrpc: '2.0', method: 'session/update', params: {
    sessionId: 'fixture', update: { sessionUpdate: 'tool_call', ...eager, status: 'in_progress' },
  } },
  { jsonrpc: '2.0', method: 'session/update', params: {
    sessionId: 'fixture', update: { sessionUpdate: 'tool_call_update', ...eager, status: 'pending' },
  } },
  { jsonrpc: '2.0', id: 903, method: 'session/request_permission', params: {
    sessionId: 'fixture', toolCall: eager,
    options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
  } },
];

// Gemini CLI 0.72.0 as described in server/harness/gemini.js and the scripted peer.
// It names the MCP server in the permission metadata. There is no rawInput.
const held = { toolCallId: 'title-only', status: 'pending', title: 'search_issues(q: hidden-query)', kind: 'other' };
export const heldIssues = [
  { jsonrpc: '2.0', method: 'session/update', params: {
    sessionId: 'fixture', update: { sessionUpdate: 'tool_call', ...held },
  } },
  { jsonrpc: '2.0', id: 904, method: 'session/request_permission', params: {
    sessionId: 'fixture', toolCall: { ...held, _meta: {
      'gemini-cli': { mcp: { server_name: 'fixture-docs', tool_name: 'search_issues' } },
    } },
    options: [
      { optionId: 'proceed_always_server', name: 'Always allow this server', kind: 'allow_always' },
      { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
    ],
  } },
];

export const lazySh = [
  // Reconstructed from scripts/lib/acp-checks.mjs, including the empty input.
  { jsonrpc: '2.0', method: 'session/update', params: {
    sessionId: 'fixture', update: {
      sessionUpdate: 'tool_call', toolCallId: 'sh', kind: 'execute', title: 'MCP Tool run', status: 'pending',
      rawInput: { ServerName: 'crunch-sh', ToolName: 'run', Arguments: { cmd: 'ls -la' } },
    },
  } },
  { jsonrpc: '2.0', id: 901, method: 'session/request_permission', params: {
    sessionId: 'fixture', toolCall: { toolCallId: 'sh', title: 'MCP Tool run', kind: 'execute', rawInput: {} },
    options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
  } },
];

export const lazySearch = [
  // Synthetic call_mcp_tool variant of the nested shape in scripts/lib/acp-agents-checks.mjs.
  { jsonrpc: '2.0', method: 'session/update', params: {
    sessionId: 'fixture', update: {
      sessionUpdate: 'tool_call', toolCallId: 'lazy', title: 'Run call_mcp_tool', kind: 'execute', status: 'pending',
      rawInput: { tool_name: 'call_mcp_tool', tool_input: {
        ServerName: 'crunch_search', ToolName: 'search', Arguments: '{"q":"hidden-term"}',
      } },
    },
  } },
  { jsonrpc: '2.0', id: 902, method: 'session/request_permission', params: {
    sessionId: 'fixture', toolCall: { toolCallId: 'lazy', title: 'MCP Tool search', kind: 'execute', rawInput: {} },
    options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
  } },
];

// Grok's two titles and permission-only variant field follow scripts/fixtures/fake-acp.mjs.
export function packed(id, tool, args, server = 'fixture-docs') {
  const rawInput = { tool_name: server + '__' + tool, tool_input: args };
  const call = { toolCallId: id, kind: 'other' };
  return [
    { jsonrpc: '2.0', method: 'session/update', params: {
      sessionId: 'fixture', update: { sessionUpdate: 'tool_call', ...call, status: 'pending', title: 'use_tool', rawInput },
    } },
    { jsonrpc: '2.0', id: 'perm-' + id, method: 'session/request_permission', params: {
      sessionId: 'fixture', toolCall: { ...call, title: rawInput.tool_name, rawInput: { variant: 'UseTool', ...rawInput, tool_input: { ...args } } },
      options: [
        { optionId: 'always-allow', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject once', kind: 'reject_once' },
      ],
    } },
  ];
}
