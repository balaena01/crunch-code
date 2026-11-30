#!/usr/bin/env node
// A tiny MCP server for the tests (stdio, JSON-RPC 2.0, one message per line). Tools:
//   echo {text}        → the text back (read-only)
//   add {a, b}         → a + b
//   slow {ms}          → waits, then "done" (for timeouts, cancel and the pool cap)
//   env_check {}       → which variables it can see (our secrets must not be there)
//   roots {}           → asks the client for roots/list and returns what it got
//   fail {}            → an error result
//   picture {}         → a 1×1 PNG and a line of text
// FAKE_MCP_PAGES=1 splits tools/list over two pages. FAKE_MCP_LONG=1 adds a tool with a very long name first
// (layout checks). It writes its pid to FAKE_MCP_PID_DIR if set.
import fs from 'node:fs';
import path from 'node:path';

if (process.env.FAKE_MCP_PID_DIR) fs.writeFileSync(path.join(process.env.FAKE_MCP_PID_DIR, `${process.pid}.pid`), String(process.pid));
process.stderr.write('fake-mcp ready\n');

const TOOLS = [
  { name: 'echo', description: 'Say the text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, annotations: { readOnlyHint: true } },
  { name: 'add', description: 'Add two numbers.', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } },
  { name: 'slow', description: 'Wait a while.', inputSchema: { type: 'object', properties: { ms: { type: 'number' } } } },
  { name: 'env_check', description: 'Which variables can I see.', inputSchema: { type: 'object' } },
  { name: 'roots', description: 'Ask the client for its roots.', inputSchema: { type: 'object' } },
  { name: 'fail', description: 'Always fails.', inputSchema: { type: 'object' } },
  { name: 'picture', description: 'A tiny picture.', inputSchema: { type: 'object' } },
];
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

if (process.env.FAKE_MCP_LONG) TOOLS.unshift({ name: 'search_repositories_with_a_really_long_tool_name', description: 'A tool whose name does not fit a phone.', inputSchema: { type: 'object' } });

const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const waiting = new Map();
let nextId = 1000;
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    send({ id, method, params });
  });
const cancelled = new Set();

async function call(id, name, args = {}) {
  const text = (t) => send({ id, result: { content: [{ type: 'text', text: String(t) }] } });
  if (name === 'echo') return text(args.text);
  if (name === 'add') return text(Number(args.a) + Number(args.b));
  if (name === 'slow') {
    await new Promise((r) => setTimeout(r, Number(args.ms) || 1000));
    if (cancelled.has(id)) return;
    return text('done');
  }
  if (name === 'env_check') return text(JSON.stringify({ testKey: !!process.env.CRUNCH_TEST_SECRET_KEY, fakeToken: process.env.FAKE_TOKEN ? process.env.FAKE_TOKEN.length : 0, cwd: process.cwd() }));
  if (name === 'roots') return text(JSON.stringify(await ask('roots/list', {})));
  if (name === 'fail') return send({ id, result: { content: [{ type: 'text', text: 'it broke' }], isError: true } });
  if (name === 'picture') return send({ id, result: { content: [{ type: 'text', text: 'a dot' }, { type: 'image', mimeType: 'image/png', data: PNG_1PX }, { type: 'image', mimeType: 'image/svg+xml', data: 'PHN2Zy8+' }] } });
  send({ id, error: { code: -32602, message: `unknown tool ${name}` } });
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.id != null && !m.method && waiting.has(m.id)) {
      waiting.get(m.id)(m.result || m.error);
      waiting.delete(m.id);
      continue;
    }
    if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'fake-mcp', version: '1' } } });
    else if (m.method === 'tools/list') {
      if (process.env.FAKE_MCP_PAGES && !(m.params && m.params.cursor)) send({ id: m.id, result: { tools: TOOLS.slice(0, 3), nextCursor: 'p2' } });
      else send({ id: m.id, result: { tools: process.env.FAKE_MCP_PAGES ? TOOLS.slice(3) : TOOLS } });
    } else if (m.method === 'tools/call') call(m.id, m.params.name, m.params.arguments);
    else if (m.method === 'notifications/cancelled') cancelled.add(m.params.requestId);
    else if (m.method === 'ping') send({ id: m.id, result: {} });
    else if (m.id != null) send({ id: m.id, error: { code: -32601, message: 'no such method' } });
  }
});
process.stdin.on('end', () => process.exit(0));
