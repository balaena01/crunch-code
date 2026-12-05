import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startFakeOpenAI } from '../fixtures/fake-openai.mjs';
import { DAILY_PORT, request } from './testserver.mjs';

const modelId = 'fixture-model';
const providerId = 'openai-fixture';
const route = `/api/settings/providers/${providerId}`;
const textReply = (content) => ({ deltas: [{ content }] });
const said = (events, type = 'text.delta') => events.filter((e) => e.type === type).map((e) => e.text).join('');
const chatCalls = (server) => server.calls.filter((call) => call.route === '/v1/chat/completions');

async function readResponse(url, read, body) {
  let req;
  const opened = new Promise((resolve, reject) => {
    const options = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' } } : {};
    req = http.request(url, options, resolve);
    req.on('error', reject);
    req.end(body);
  });
  const timer = setTimeout(() => req.destroy(new Error('The fixture HTTP request timed out')), 20000);
  try {
    const res = await opened;
    if (res.statusCode !== 200) throw new Error('The fixture HTTP response was not OK');
    return await read(res.setEncoding('utf8'));
  } finally {
    clearTimeout(timer);
    req?.destroy();
  }
}

async function follow(port, id, onEvent) {
  return readResponse(`http://127.0.0.1:${port}/api/sessions/${id}/stream?from=0`, async (res) => {
    const events = [];
    let buf = '';
    for await (const chunk of res) {
      buf += chunk;
      for (let end; (end = buf.indexOf('\n\n')) >= 0;) {
        const frame = buf.slice(0, end);
        buf = buf.slice(end + 2);
        const line = frame.split('\n').find((s) => s.startsWith('data:'));
        if (!line) continue;
        const ev = JSON.parse(line.slice(5));
        events.push(ev);
        if (onEvent) await onEvent(ev);
      }
    }
    return events;
  });
}

// The reply's tools can share one choice or be split across several SSE deltas.
function writes(...files) {
  const calls = files.map((file, index) => {
    const args = JSON.stringify({ path: file, content: `Fixture wrote ${file}\n` });
    const mid = Math.floor(args.length / 2);
    return { index, id: `call_${file}`, head: args.slice(0, mid), tail: args.slice(mid) };
  });
  return {
    finish: 'tool_calls',
    deltas: [
      { tool_calls: calls.map(({ index, id, head }) => ({ index, id, type: 'function', function: { name: 'write_file', arguments: head } })) },
      { tool_calls: calls.map(({ index, tail }) => ({ index, function: { arguments: tail } })) },
    ],
  };
}

// Run against the suite's temporary Crunch Code server. Its first-byte and idle timeouts are both 5 s.
export async function openAIProviderChecks({ check, port, workspace, serverLog }) {
  if (Number(port) === DAILY_PORT) throw new Error('OpenAI fixture checks require a test server');
  const markerTag = randomUUID();
  const marker = `${markerTag}\\fixture`;
  const alternate = randomUUID();
  const api = (method, endpoint, body) => request(port, method, endpoint, body);
  const sessions = [];
  const observed = [];
  const logStart = serverLog().length;
  let fake, other;
  const turn = async (label, onEvent) => {
    const session = await api('POST', '/api/sessions', { workspace, permission: 'ask', modelRef: `${providerId}/${modelId}` });
    if (!session?.id) throw new Error('Could not create an API fixture session');
    const url = `/api/sessions/${session.id}`;
    sessions.push(url);
    const start = await api('POST', `${url}/turn`, { content: label, display: { text: label } });
    if (!start?.turnId) throw new Error('Could not start an API fixture turn');
    const events = await follow(port, session.id, onEvent && ((ev) => onEvent(ev, url)));
    const detail = await api('GET', url);
    const record = detail?.turns?.find((t) => t.id === start.turnId);
    observed.push(events, detail);
    return { events, record, end: events.find((e) => e.type === 'stream.end') };
  };

  try {
    fs.mkdirSync(workspace, { recursive: true });
    fake = await startFakeOpenAI({ credential: marker });
    other = await startFakeOpenAI({ host: 'localhost', credential: alternate });
    // An absolute DNS name for loopback, classified as a custom provider for USAGE headers.
    const baseURL = fake.baseURL.replace('127.0.0.1:', '127.0.0.1.:');
    const settings = await api('PUT', route, { label: 'API fixture', baseURL, apiKey: marker, models: [{ id: modelId }] });
    observed.push(settings);
    if (!settings?.models?.some((m) => m.ref === `${providerId}/${modelId}` && m.ready)) throw new Error('The local API fixture model is not ready');

    const same = await api('POST', `${route}/discover`, {});
    const refused = await api('POST', `${route}/discover`, { baseURL: other.baseURL });
    check(same?.ids?.join() === modelId && fake.calls[0]?.auth === 'expected' && /URL を変えた|saved key is only sent/i.test(refused?.error || '') && other.calls.length === 0,
      'OpenAI models: the saved credential reaches its own endpoint; a different host is refused before any request');
    const typed = await api('POST', `${route}/discover`, { baseURL: other.baseURL, apiKey: alternate });
    check(typed?.ids?.join() === modelId && other.calls.length === 1 && other.calls[0].auth === 'expected',
      'OpenAI models: the different host is reachable with an explicitly supplied credential');
    observed.push(same, refused, typed);

    const usage = { prompt_tokens: 31, completion_tokens: 8, total_tokens: 39, prompt_tokens_details: { cached_tokens: 9 }, completion_tokens_details: { reasoning_tokens: 3 } };
    fake.reply({ ...textReply('Plain fixture response'), usage });
    const plain = await readResponse(`${fake.baseURL}/chat/completions`, async (res) => {
      let raw = '';
      for await (const chunk of res) raw += chunk;
      return JSON.parse(raw);
    }, JSON.stringify({ model: modelId, messages: [], stream: false }));
    check(plain.choices?.[0]?.message?.content === 'Plain fixture response' && plain.usage?.total_tokens === 39, 'OpenAI fixture supports non-streaming completions');

    let release;
    const beforeEnd = new Promise((resolve) => { release = resolve; });
    const streamedText = 'Fixture content 日本語';
    fake.reply({
      deltas: [{ reasoning_content: 'Fixture thinking' }, { content: 'Fixture content ' }, { content: '日本語' }],
      usage,
      headers: { 'x-ratelimit-limit-tokens': '1000', 'x-ratelimit-remaining-tokens': '961' },
      beforeEnd,
    });
    const text = await turn('Stream text from the fixture', (ev) => { if (ev.type === 'text.delta') release(); });
    const sent = chatCalls(fake).at(-1);
    check(text.end?.outcome === 'ok' && text.record?.outcome === 'ok' && said(text.events) === streamedText && said(text.record.events) === streamedText && sent?.auth === 'expected' && sent.body.model === modelId && sent.body.stream === true && sent.body.stream_options?.include_usage === true,
      'OpenAI streams text into the live and saved LOG, then finishes the turn');
    check(said(text.events, 'thinking.delta') === 'Fixture thinking' && text.events.some((e) => e.type === 'thinking.end'), 'OpenAI streams reasoning and closes the thinking section');
    const exactUsage = (e) => e.type === 'usage' && e.prompt === 31 && e.completion === 8 && e.cacheHit === 9 && e.reasoning === 3;
    const item = await api('GET', `/api/usage/item?key=p%3A${providerId}`);
    check(text.events.some(exactUsage) && text.record?.events.some(exactUsage) && item?.bars?.some((b) => b.label === 'tokens' && b.amount?.of === 1000 && b.amount.left === 961),
      'OpenAI token counts reach the live and saved turn, and the rate-limit token counts reach USAGE');
    observed.push(item);

    for (const decision of ['allow', 'deny']) {
      const files = decision === 'allow' ? ['openai-allow.txt', 'openai-next-a.txt', 'openai-next-b.txt'] : ['openai-deny.txt'];
      const before = chatCalls(fake).length;
      const approved = [];
      fake.reply(writes(files[0]), ...(files.length > 1 ? [writes(...files.slice(1))] : []), textReply(`Fixture continued after ${decision}`));
      const tool = await turn(`Go through a BOSS: ${decision}`, async (ev) => {
        if (ev.type !== 'approval.request') return;
        const answer = await api('POST', '/api/approval', { id: ev.id, decision });
        if (answer?.ok) approved.push(ev.target);
      });
      const calls = chatCalls(fake).slice(before);
      const results = tool.events.filter((e) => e.type === 'tool.result');
      const allowed = decision === 'allow';
      const returned = (call, file, result) => call?.body?.messages.some((m) => m.role === 'tool' && m.tool_call_id === `call_${file}` && m.content === result?.output);
      const handedBack = returned(calls[1], files[0], results[0]) && files.slice(1).every((f, i) => returned(calls[2], f, results[i + 1]));
      check(tool.end?.outcome === 'ok' && tool.record?.outcome === 'ok' && said(tool.events) === `Fixture continued after ${decision}` && approved.join() === files.join() && results.length === files.length && results.every((e) => e.ok === allowed) && handedBack && calls.length === (allowed ? 3 : 2) &&
        files.every((f) => allowed ? fs.existsSync(path.join(workspace, f)) && fs.readFileSync(path.join(workspace, f), 'utf8') === `Fixture wrote ${f}\n` : !fs.existsSync(path.join(workspace, f))),
      `OpenAI tool loop (${decision}): split arguments, BOSS answers, results returned to the API, and a follow-up answer`);
    }

    const failures = [
      ['HTTP 401', { status: 401, echoAuth: true }, /HTTP 401/],
      ['HTTP 429', { status: 429 }, /HTTP 429/],
      ['HTTP 500', { status: 500 }, /HTTP 500/],
      ['cut-off stream', { ...textReply('Unfinished answer'), cutOff: true }, /cut off|切れました/],
      ['first-byte timeout', { silent: true }, /not started answering|返事が始まりません/],
      ['idle timeout', { ...textReply('Answer paused'), idle: true }, /went quiet|途中で.*止まった/],
    ];
    for (const [label, reply, why] of failures) {
      const before = chatCalls(fake).length;
      fake.reply(reply);
      const failed = await turn(`Fixture failure: ${label}`);
      check(failed.record?.outcome === 'error' && (!failed.end || failed.end.outcome === 'error') && failed.record?.events.some((e) => e.type === 'error' && why.test(e.message)) && chatCalls(fake).length === before + 1,
        `OpenAI ${label}: the turn failed with its own error after one request`);
    }

    const beforeStop = chatCalls(fake).length;
    fake.reply({ ...textReply('Waiting for STOP'), idle: true });
    let aborted = false;
    const stopped = await turn('Stop the fixture mid-stream', async (ev, url) => {
      if (ev.type === 'text.delta') aborted = (await api('POST', `${url}/abort`, {}))?.aborted === true;
    });
    const pending = chatCalls(fake).at(-1);
    for (let i = 0; i < 100 && pending && !pending.closed; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    check(aborted && stopped.end?.outcome === 'aborted' && stopped.record?.outcome === 'aborted' && pending?.closed && chatCalls(fake).length === beforeStop + 1,
      'OpenAI STOP aborts the turn and closes the upstream HTTP response without retrying');

    const diagnostics = await api('GET', '/api/diagnostics');
    const surface = JSON.stringify([observed, diagnostics, serverLog().slice(logStart)]);
    check(!!diagnostics?.text && !surface.includes(markerTag) && !surface.includes(alternate),
      'OpenAI credentials are absent from public settings, the live and saved LOG, upstream error text, diagnostics, and server output');
  } finally {
    await Promise.allSettled(sessions.map((url) => api('DELETE', url)));
    try {
      await api('DELETE', route);
    } finally {
      await Promise.all([fake?.close(), other?.close()]);
    }
  }
}
