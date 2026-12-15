// Scripted stdio only. Never execute a tool or echo a prompt, configuration or payload.
import readline from 'node:readline';

const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
let pending, configured = false;
async function replay(prompt) {
  if (!configured) throw new Error('Missing fixture MCP servers');
  const { calls, silent } = JSON.parse(prompt.at(-1).text);
  const choices = [];
  for (const frames of calls) {
    for (const frame of frames) {
      send(frame);
      if (frame.method !== 'session/request_permission') continue;
      const answer = await new Promise((resolve) => { pending = resolve; });
      if (answer.id !== frame.id) throw new Error('Unmatched fixture permission response');
      const optionId = answer.result.outcome.optionId;
      choices.push(optionId || 'cancelled');
      const ok = frame.params.options.some((o) => o.optionId === optionId && o.kind === 'allow_once');
      // Only a successful request can resume the observed progress and completion frames.
      if (ok && frame !== frames.at(-1)) continue;
      const { sessionId, toolCall } = frame.params;
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: ok ? 'completed' : 'failed',
        rawOutput: toolCall.toolCallId === 'sh' ? 'done' : 'hidden-output',
      } } });
      break;
    }
  }
  if (!silent) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fixture', update: {
    sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: choices.join(',') },
  } } });
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  if (!msg.method) return pending(msg);
  const result = (value) => send({ jsonrpc: '2.0', id: msg.id, result: value });
  if (msg.method === 'initialize') return result({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  if (msg.method === 'session/new' || msg.method === 'session/load') {
    const names = msg.params.mcpServers.map((s) => s.name);
    configured = ['crunch', 'crunch-sh', 'crunch-search'].every((name) => names.includes(name));
    return result({ sessionId: 'fixture' });
  }
  if (msg.method === 'session/prompt') {
    await replay(msg.params.prompt);
    return result({ stopReason: 'end_turn' });
  }
  if (msg.id != null) send({ id: msg.id, error: { code: -32601, message: 'Unknown fixture method' } });
});
