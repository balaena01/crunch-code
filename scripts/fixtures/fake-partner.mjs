#!/usr/bin/env node
// A fake CrunchServer partner for the tests (docs/internal/crunch-server.md 9): it comes for jobs at a partner door
// and answers by the marks in the user's words. No model, no outside service.
//   FAKE_PARTNER_TOKEN=<token> node fake-partner.mjs --url http://127.0.0.1:<port> [--xff 100.64.0.7] [--mcp] [--forgetful]
//   (it keeps each conversation, as only the new messages come from the second request on; --forgetful keeps none
//   and asks for every conversation whole: GET /v1/jobs/:id/full, crunch_full_request)
//   (the token only from the environment, never on the command line; --xff: the tailnet address `tailscale serve`
//   would name, for a test door on 127.0.0.1)
// The marks (in the newest user words of the request):
//   [partner:text]                three pieces of text
//   [partner:tool <name> <path>]  a tool call (write_file / read_file); after its result: "Done: <result>"
//   [partner:once]                the whole answer at once (an OpenAI chat.completion)
//   [partner:slow <n>]            a line of thinking every second for n seconds, then the answer
//   [partner:drop]                one piece, then silence until the lease runs out; the job comes back and it goes on
//   [partner:image]               sends a small PNG (POST /files) and names its path in the answer
//   [partner:file]                sends a text file (its name tries to climb out of the folder: it must not)
//   [partner:fail]                it cannot answer
//   [partner:silent]              it keeps the job (heartbeats) and says nothing
//   anything else                 "You said: <the newest user words>"
import http from 'node:http';

const arg = (name, d = '') => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = new URL(arg('url'));
const XFF = arg('xff', '100.64.0.7');
const TOKEN = process.env.FAKE_PARTNER_TOKEN || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => console.log(`[fake-partner] ${s}`);
// a 2×2 red PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==';

function call(method, p, body = null, timeout = 40000) {
  return new Promise((resolve) => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: BASE.hostname, port: BASE.port, path: p, method, timeout, headers: { Authorization: `Bearer ${TOKEN}`, 'X-Forwarded-For': XFF, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        let json = null;
        try {
          json = b ? JSON.parse(b) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    req.end(data || undefined);
  });
}

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (p && p.type === 'text' ? p.text : '')).join('\n') : '');

// the conversations it keeps, as a real partner must: from a conversation's second request on, only the new messages
// come (new_from). One it does not have (or --forgetful: it keeps none) it asks for whole (whole() → the job JSON)
const FORGETFUL = process.argv.includes('--forgetful');
const convs = new Map();
async function conversationOf(job, whole) {
  const key = job.conversation || '';
  const got = (job.request && job.request.messages) || [];
  let msgs = got;
  if (!job.full && key) {
    const had = convs.get(key);
    if (had && had.length === job.new_from) msgs = [...had, ...got];
    else {
      const w = await whole();
      msgs = (w && w.request && w.request.messages) || got;
      log(`job ${job.job}: asked for the whole conversation (${msgs.length} messages)`);
    }
  }
  if (key && !FORGETFUL) convs.set(key, msgs);
  return msgs;
}

async function handle(job) {
  const msgs = await conversationOf(job, async () => (await call('GET', `/v1/jobs/${job.job}/full`)).json);
  const last = msgs[msgs.length - 1] || {};
  const users = msgs.filter((m) => m.role === 'user');
  const words = textOf((users[users.length - 1] || {}).content);
  const mark = (/\[partner:([a-z]+)([^\]]*)\]/.exec(words) || [])[0] || '';
  let seq = job.resume ? job.resume.accepted_seq : 0;
  const send = (events) => call('POST', `/v1/jobs/${job.job}/events`, { seq: ++seq, events });
  const done = (finish_reason) => call('POST', `/v1/jobs/${job.job}/done`, { finish_reason, usage: { prompt_tokens: 100, completion_tokens: 10 } });
  log(`job ${job.job} step ${job.step} ${job.full ? 'full' : `new_from ${job.new_from}`} ${mark || '(plain)'}${job.resume ? ' (resume)' : ''}`);
  // a tool's result came back: say what it was
  if (last.role === 'tool') {
    await send([{ type: 'text', text: `Done: ${textOf(last.content).slice(0, 120)}` }]);
    return done('stop');
  }
  if (mark.startsWith('[partner:text')) {
    for (const piece of ['One, ', 'two, ', 'three.']) {
      await send([{ type: 'text', text: piece }]);
      await sleep(50);
    }
    return done('stop');
  }
  if (mark.startsWith('[partner:tool')) {
    const [, name = 'write_file', file = 'a.txt'] = /\[partner:tool\s+(\S+)\s+(\S+)\]/.exec(mark) || [];
    const args = name === 'write_file' ? { path: file, content: 'written by the partner\n' } : { path: file };
    await send([{ type: 'text', text: `Calling ${name}. ` }, { type: 'tool_call', id: `call_${job.job}`, name, arguments: JSON.stringify(args) }]);
    return done('tool_calls');
  }
  if (mark.startsWith('[partner:once')) {
    return call('POST', `/v1/jobs/${job.job}/completion`, { choices: [{ message: { role: 'assistant', content: 'All at once.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 3 } });
  }
  if (mark.startsWith('[partner:slow')) {
    const n = Number((/\[partner:slow\s+(\d+)\]/.exec(mark) || [])[1]) || 3;
    for (let i = 0; i < n; i++) {
      await send([{ type: 'thinking', text: `thinking ${i + 1}. ` }]);
      await sleep(1000);
    }
    await send([{ type: 'text', text: 'Slow but here.' }]);
    return done('stop');
  }
  if (mark.startsWith('[partner:drop')) {
    if (!job.resume) {
      await send([{ type: 'text', text: 'Before the drop. ' }]);
      return; // silence: the lease runs out and the job comes back
    }
    await send([{ type: 'text', text: 'After the drop.' }]);
    return done('stop');
  }
  if (mark.startsWith('[partner:image')) {
    const r = await call('POST', `/v1/jobs/${job.job}/files`, { name: 'chart.png', mime: 'image/png', data: PNG });
    await send([{ type: 'text', text: r.status === 201 ? `Here is the picture: ${r.json.path}` : `upload failed: ${r.status}` }]);
    return done('stop');
  }
  if (mark.startsWith('[partner:file')) {
    const r = await call('POST', `/v1/jobs/${job.job}/files`, { name: '../notes.txt', mime: 'text/plain', data: Buffer.from('notes from the partner\n').toString('base64') });
    await send([{ type: 'text', text: r.status === 201 ? `Sent ${r.json.name}` : `upload failed: ${r.status}` }]);
    return done('stop');
  }
  if (mark.startsWith('[partner:fail')) return call('POST', `/v1/jobs/${job.job}/fail`, { message: 'the fake partner cannot do this' });
  if (mark.startsWith('[partner:silent')) {
    for (let i = 0; i < 120; i++) {
      const r = await send([{ type: 'heartbeat' }]);
      if (r.status !== 200) return log(`silent job ${job.job} ended: ${r.status} ${r.json && r.json.error && r.json.error.code}`);
      await sleep(1000);
    }
    return;
  }
  await send([{ type: 'text', text: `You said: ${words.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim().slice(0, 2000)}` }]);
  return done('stop');
}

// --mcp: the same partner through the MCP tools (POST /mcp): text, a tool call, a picture, the plain answer
let rpcId = 0;
const tool = async (name, args) => {
  const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } });
  return r.json && r.json.result;
};
const jsonOf = (r) => {
  try {
    return JSON.parse((r && r.content && r.content[0] && r.content[0].text) || 'null');
  } catch {
    return null;
  }
};
async function handleMcp(job) {
  const msgs = await conversationOf(job, async () => jsonOf(await tool('crunch_full_request', { job: job.job })));
  const last = msgs[msgs.length - 1] || {};
  const users = msgs.filter((m) => m.role === 'user');
  const words = textOf((users[users.length - 1] || {}).content);
  const mark = (/\[partner:([a-z]+)([^\]]*)\]/.exec(words) || [])[0] || '';
  log(`mcp job ${job.job} ${mark || '(plain)'}`);
  if (last.role === 'tool') return tool('crunch_finish', { job: job.job, text: `Done over MCP: ${textOf(last.content).slice(0, 120)}` });
  if (mark.startsWith('[partner:text')) {
    for (const piece of ['Uno, ', 'dos, ']) await tool('crunch_send_text', { job: job.job, text: piece });
    return tool('crunch_finish', { job: job.job, text: 'tres.' });
  }
  if (mark.startsWith('[partner:tool')) {
    const [, name = 'write_file', file = 'm.txt'] = /\[partner:tool\s+(\S+)\s+(\S+)\]/.exec(mark) || [];
    return tool('crunch_call_tools', { job: job.job, text: `MCP calls ${name}. `, calls: [{ name, arguments: name === 'write_file' ? { path: file, content: 'written over MCP\n' } : { path: file } }] });
  }
  if (mark.startsWith('[partner:image')) {
    const r = await tool('crunch_send_file', { job: job.job, name: 'mcp.png', mime: 'image/png', data_base64: PNG });
    const p = (jsonOf(r) || {}).path || '?';
    return tool('crunch_finish', { job: job.job, text: `Picture over MCP: ${p}` });
  }
  const pics = job.request.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p) => p && p.type === 'text' && /^\[picture \d+:/.test(p.text)).length;
  return tool('crunch_finish', { job: job.job, text: `You said over MCP: ${words.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim().slice(0, 500)}${pics ? ` (+${pics} picture)` : ''}` });
}
if (process.argv.includes('--mcp')) {
  log(`coming for jobs over MCP at ${BASE.origin}/mcp`);
  await call('POST', '/mcp', { jsonrpc: '2.0', id: ++rpcId, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-partner', version: '1' } } });
  for (;;) {
    // (one JSON object: the job, or job null when none came; its words are in note)
    const r = await tool('crunch_next_request', { wait_seconds: 10 });
    const j = jsonOf(r);
    if (j && j.job) handleMcp(j).catch((e) => log(`mcp error: ${e.message}`));
    else if (!r) await sleep(1000);
  }
}

log(`coming for jobs at ${BASE.origin}`);
for (;;) {
  const r = await call('GET', '/v1/jobs/next?wait=10');
  if (r.status === 200 && r.json && r.json.job) handle(r.json).catch((e) => log(`error: ${e.message}`));
  else if (r.status === 204) continue;
  else {
    log(`next: ${r.status} ${r.json && r.json.error ? r.json.error.code : r.error || ''}`);
    await sleep(1000);
  }
}
