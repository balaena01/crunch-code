// Checks for CRUNCH: a long conversation made shorter (server/crunch.js, server/agent.js, server/sessions.js), and the
// compaction notices of the harnesses shown as the same LOG line (server/harness/claude.js, codex.js, acp.js).
// Called from scripts/server-test.js:
//   crunchUnitChecks    in-process: the parts of a conversation (turns, the cut, the reminders kept, tool results
//                       shortened), /compact, and our own loop against a fake chat-completions endpoint: no CRUNCH
//                       under the limit; old turns → a summary over it; a summary that fails; older tool results
//                       shortened inside one long turn; an endpoint that refuses a request as too long
//   crunchServerChecks  against the test server: a session of our own loop CRUNCHes when its model's "context" is
//                       small (the LOG keeps every turn, the conversation goes on), /compact, a /compact whose summary
//                       fails, /compact with the mock, and the fake Claude Code / Codex / Grok Build compacting
// No real model is called. Server modules are imported inside the functions: CRUNCH_DATA_DIR is set first.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { readSession } from '../../server/session-files.js'; // (reads nothing when it loads)

const BIG =(tag, n) => `${tag} ${'lorem ipsum dolor sit amet '.repeat(Math.ceil(n / 27))}`.slice(0, n);
const rem = (kind, key, text) => ({ role: 'user', _kind: kind, _key: key, content: `<system-reminder>\n${text}\n</system-reminder>` });
const isSummaryReq = (body) => /You write the memory/.test(String((body.messages && body.messages[0] && body.messages[0].content) || ''));

// a fake chat-completions endpoint: answer(body, n) → { status, text } (an error) or { content, calls: [{ name, args }] }
async function fakeLLM(answer) {
  const reqs = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      reqs.push(body);
      const a = answer(body, reqs.length) || { content: 'ok' };
      if (a.status) {
        res.writeHead(a.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: a.text || 'error' } }));
        return;
      }
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (a.content) send({ choices: [{ index: 0, delta: { content: a.content } }] });
      (a.calls || []).forEach((c, i) => send({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: `c${reqs.length}_${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args || {}) } }] } }] }));
      send({ choices: [{ index: 0, delta: {}, finish_reason: a.calls && a.calls.length ? 'tool_calls' : 'stop' }] });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/v1`, reqs, close: () => srv.close() };
}

// every tool call has its result after it, and every result follows its call
function pairsOk(msgs) {
  const open = new Set();
  for (const m of msgs) {
    if (m.role === 'assistant') for (const tc of m.tool_calls || []) open.add(tc.id);
    if (m.role === 'tool') {
      if (!open.has(m.tool_call_id)) return false;
      open.delete(m.tool_call_id);
    }
  }
  return open.size === 0;
}
const crunches = (evs) => evs.filter((e) => e.type === 'context' && e.crunch).map((e) => e.crunch);
const textOf = (m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));

// ── in-process ──────────────────────────────────────────────────────────
export async function crunchUnitChecks({ check, tmp }) {
  const cr = await import('../../server/crunch.js');
  const { compactCommand } = await import('../../server/skills/command.js');
  const { runAgentTurn } = await import('../../server/agent.js');
  const { estimateTokens } = await import('../../server/tokens.js');
  const saved = process.env.CRUNCH_CONTEXT_LIMIT;
  delete process.env.CRUNCH_CONTEXT_LIMIT;

  // a history of n turns, each with a tool call and its result (about 2 × 6000 characters)
  const history = (n, size = 6000) => {
    const out = [rem('instructions', 'k1', 'AGENTS one'), rem('runtime', 'r1', 'date 1')];
    for (let i = 1; i <= n; i++) {
      if (i === n) out.push(rem('runtime', `r${i}`, `date ${i}`));
      out.push({ role: 'user', content: BIG(`QUESTION-${i}`, size) });
      out.push({ role: 'assistant', content: `looking ${i}`, tool_calls: [{ id: `t${i}`, type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] });
      out.push({ role: 'tool', tool_call_id: `t${i}`, content: BIG(`RESULT-${i}`, size) });
      out.push({ role: 'assistant', content: `ANSWER-${i}` });
    }
    return out;
  };

  // ── the parts ──
  const h = [...history(4), rem('runtime', 'now', 'date now'), { role: 'user', content: 'NOW-PROMPT' }];
  const starts = cr.turnStarts(h);
  check(starts.length === 5 && starts[0] === 0 && h[starts[3]]._key === 'r4' && h[starts[4]]._key === 'now', `a turn starts at its prompt, with the reminders right before it (${starts})`);
  const wide = cr.planCut(h, { budget: Infinity });
  check(wide && wide.cut === starts[2] && wide.turns === 2 && wide.kept === 2, `with room, the last two earlier turns stay as they are (${JSON.stringify(wide)})`);
  const tight = cr.planCut(h, { budget: 10 });
  check(tight && tight.cut === starts[4] && tight.turns === 4 && tight.kept === 0, `without room, every earlier turn is summarized; the turn that runs stays (${JSON.stringify(tight)})`);
  const kept = cr.keptReminders(h.slice(0, tight.cut));
  check(kept.map((m) => m._key).join() === 'k1,r4', `the latest reminder of each kind is kept, in order (${kept.map((m) => m._key)})`);
  const onlyOld = [cr.summaryMessage('old', { turns: 3 }), rem('runtime', 'r', 'd'), { role: 'user', content: 'P' }];
  check(cr.planCut(onlyOld, { budget: 10 }) === null, 'a conversation that is only an earlier summary and reminders has nothing to summarize');
  const tr = cr.transcriptOf(h.slice(0, tight.cut), { maxChars: 3000 });
  check(tr.length < 3200 && /QUESTION-1/.test(tr) && /ANSWER-4/.test(tr) && /left out/.test(tr) && !/AGENTS one/.test(tr), `the summarizer reads the turns, cut to a length, without the reminders (${tr.length} chars)`);
  {
    const convo = [{ role: 'system', content: 's' }, { role: 'user', content: 'p' }];
    for (let i = 1; i <= 4; i++) convo.push({ role: 'assistant', content: '', tool_calls: [{ id: `s${i}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] }, { role: 'tool', tool_call_id: `s${i}`, content: BIG(`OUT-${i}`, 3000) });
    const before = convo.slice();
    const n = cr.shortenTools(convo);
    const tools = convo.filter((m) => m.role === 'tool');
    check(n === 2 && /\[CRUNCH:/.test(tools[0].content) && /\[CRUNCH:/.test(tools[1].content) && tools[2].content.length === 3000 && tools[3].content.length === 3000 && before[3].content.length === 3000 && pairsOk(convo),
      `older tool results are shortened in what is sent, the last two steps stay whole, the session's own messages are not changed (${n})`);
    check(cr.shortenTools(convo) === 0, 'a result shortened once is not shortened again');
  }
  check(cr.tooLong(new Error("HTTP 400: {\"error\":{\"message\":\"This model's maximum context length is 8192 tokens\"}}")) && cr.tooLong(new Error('HTTP 413: prompt is too long')) && !cr.tooLong(new Error('HTTP 400: bad tool')) && !cr.tooLong(new Error('HTTP 500: context')), 'a refusal as too long is told from other errors');
  const ev = cr.crunchEvent({ id: 'x', phase: 'done', before: 'many', after: 12.4, by: 'Codex', trigger: 'weird', reason: '' });
  check(ev.type === 'context' && ev.crunch.after === 12 && !('before' in ev.crunch) && ev.crunch.trigger === 'auto' && !('reason' in ev.crunch), `a CRUNCH event keeps only the numbers it knows (${JSON.stringify(ev)})`);
  const cc = [compactCommand('/compact'), compactCommand('  /compact keep the API notes'), compactCommand('/compacted'), compactCommand('please /compact'), compactCommand([{ type: 'text', text: '/compact' }, { type: 'image_url', image_url: { url: 'data:' } }])];
  check(cc[0] && cc[0].focus === '' && cc[1] && cc[1].focus === 'keep the API notes' && !cc[2] && !cc[3] && !cc[4], `/compact is told apart, with its words (${JSON.stringify(cc)})`);

  // ── our own loop against a fake endpoint ──
  const sumText = 'SUMMARY-FROM-FAKE: the user asked questions 1 to 6.';
  const turnWith = async ({ messages, contextLimit, answer, maxSteps = 4 }) => {
    const llm = await fakeLLM(answer);
    const evs = [];
    let error = null;
    try {
      await runAgentTurn({
        config: { apiKey: 'x', baseURL: llm.url, model: 'fake-crunch', vision: false, workspace: tmp, maxSteps, effort: null, replyLang: null, permission: 'ask', contextLimit },
        messages,
        emit: (e) => evs.push(e),
        signal: new AbortController().signal,
        approve: async () => 'deny',
      });
    } catch (err) {
      error = err;
    } finally {
      llm.close();
    }
    const end = evs.find((e) => e.type === 'turn.end');
    return { reqs: llm.reqs, evs, error, crunch: crunches(evs), committed: end ? end.messages : null, main: llm.reqs.filter((b) => !isSummaryReq(b)), sums: llm.reqs.filter(isSummaryReq) };
  };
  // the size of what every request carries anyway (system prompt + tools)
  const probe = await turnWith({ messages: [{ role: 'user', content: 'hi' }], contextLimit: 1e7, answer: () => ({ content: 'hello' }) });
  const first = probe.main[0] || { messages: [], tools: [] };
  const fixed = estimateTokens(String(first.messages[0] && first.messages[0].content)) + estimateTokens(JSON.stringify(first.tools || []));
  check(probe.main.length === 1 && !probe.crunch.length && !probe.error && fixed > 500, `under the limit: no CRUNCH, one request (fixed part ${fixed} tok)`);

  // over the limit at the start of a turn: old turns → one summary
  const hist = [...history(6), rem('runtime', 'now', 'date now'), { role: 'user', content: 'NOW-PROMPT' }];
  const histTok = hist.reduce((a, m) => a + estimateTokens(textOf(m)), 0);
  const limit = Math.round(((fixed + histTok) / 0.75) * 0.85);
  const hit = await turnWith({ messages: hist, contextLimit: limit, answer: (b) => (isSummaryReq(b) ? { content: sumText } : { content: 'FINAL-AFTER-CRUNCH' }) });
  const done = hit.crunch.find((c) => c.phase === 'done');
  const sent = hit.main[0] ? hit.main[0].messages : [];
  const sentText = JSON.stringify(sent);
  check(!hit.error && hit.sums.length === 1 && hit.main.length === 1 && hit.crunch[0] && hit.crunch[0].phase === 'start' && done && done.turns >= 4 && done.before > done.after && done.limit === limit,
    `over ${Math.round(limit * 0.75)} tok: CRUNCH writes one summary, then the request goes on (${JSON.stringify(hit.crunch.map((c) => ({ ...c, replace: !!c.replace, summary: !!c.summary })))}${hit.error ? ` ${hit.error.message}` : ''})`);
  check(/SUMMARY-FROM-FAKE/.test(sentText) && /NOW-PROMPT/.test(sentText) && !/QUESTION-1 /.test(sentText) && /AGENTS one/.test(sentText) && /date now/.test(sentText) && pairsOk(sent),
    'the request after CRUNCH has the summary, the reminders, the prompt, not the oldest turn, and every tool call with its result');
  const sumReq = hit.sums[0] ? JSON.stringify(hit.sums[0].messages) : '';
  check(/QUESTION-1/.test(sumReq) && !hit.sums[0].tools, 'the summary request carries the old turns and no tools');
  const rep = done && done.replace;
  check(rep && rep.n > 0 && rep.n <= hist.length - 2 && rep.messages[rep.messages.length - 1]._kind === 'crunch' && rep.messages[0]._key === 'k1' && /SUMMARY-FROM-FAKE/.test(rep.messages[rep.messages.length - 1].content),
    `the CRUNCH event says how the session's messages change: the first ${rep && rep.n} become the reminders kept and the summary`);
  check(hit.committed && hit.committed.length === 1 && hit.committed[0].content === 'FINAL-AFTER-CRUNCH', 'the turn keeps only its own new messages (the CRUNCH goes through the event)');
  check(done && /SUMMARY-FROM-FAKE/.test(done.summary || ''), 'the LOG line carries the summary to show');

  // the summary fails: the turn goes on with the conversation as it was
  const bad = await turnWith({ messages: hist, contextLimit: limit, answer: (b) => (isSummaryReq(b) ? { status: 500, text: 'summary broke' } : { content: 'FINAL-ANYWAY' }) });
  const badSent = bad.main[0] ? JSON.stringify(bad.main[0].messages) : '';
  check(!bad.error && bad.crunch.some((c) => c.phase === 'failed' && /500/.test(c.reason || '')) && !bad.crunch.some((c) => c.replace) && /QUESTION-1 /.test(badSent) && bad.committed && bad.committed[0].content === 'FINAL-ANYWAY',
    `a summary that fails: a warning line, nothing replaced, the turn answers with the whole conversation (${JSON.stringify(bad.crunch.map((c) => c.phase))})`);

  // one long turn: the older tool results get shorter in what is sent; the session keeps them whole
  fs.writeFileSync(path.join(tmp, 'crunch-big.txt'), BIG('FILE', 12000));
  let reads = 0;
  const per = estimateTokens(BIG('FILE', 12000));
  const longLimit = Math.round(((fixed + 3 * per) / 0.75) * 0.97);
  const long = await turnWith({
    messages: [{ role: 'user', content: 'read it many times' }],
    contextLimit: longLimit,
    maxSteps: 8,
    answer: (b) => (b.tools && reads < 5 ? (reads++, { content: `read ${reads}`, calls: [{ name: 'read_file', args: { path: 'crunch-big.txt' } }] }) : { content: 'FINAL-LONG' }),
  });
  const lastMain = long.main[long.main.length - 1] || { messages: [] };
  const toolsSent = lastMain.messages.filter((m) => m.role === 'tool');
  const committedTools = (long.committed || []).filter((m) => m.role === 'tool');
  check(!long.error && long.crunch.some((c) => c.phase === 'done' && c.tools > 0 && !c.turns) && toolsSent.some((m) => /\[CRUNCH:/.test(m.content)) && !/\[CRUNCH:/.test(toolsSent[toolsSent.length - 1].content) && !/\[CRUNCH:/.test(toolsSent[toolsSent.length - 2].content) && pairsOk(lastMain.messages),
    `a long turn: older tool results are shortened, the last two whole, calls and results together (${JSON.stringify(long.crunch.map((c) => [c.phase, c.tools]))}${long.error ? ` ${long.error.message}` : ''})`);
  check(committedTools.length === 5 && committedTools.every((m) => !/\[CRUNCH:/.test(m.content)) && (long.committed || []).some((m) => m.content === 'FINAL-LONG'), 'the turn keeps its tool results whole for the session, and ends on its answer');

  // the endpoint refuses a request as too long: CRUNCH at once, the same request again
  let refused = 0;
  const reactive = await turnWith({
    messages: [...history(3), { role: 'user', content: 'NOW-PROMPT' }],
    contextLimit: 1e7,
    answer: (b) => {
      if (isSummaryReq(b)) return { content: sumText };
      if (/QUESTION-1 /.test(JSON.stringify(b.messages))) {
        refused++;
        return { status: 400, text: "This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens." };
      }
      return { content: 'FINAL-AFTER-REFUSAL' };
    },
  });
  check(!reactive.error && refused === 1 && reactive.sums.length === 1 && reactive.main.length === 2 && reactive.crunch.some((c) => c.phase === 'done' && c.turns >= 1) && reactive.committed && reactive.committed[0].content === 'FINAL-AFTER-REFUSAL',
    `a request refused as too long: one CRUNCH, then the same request once more (${reactive.reqs.length} requests, refused ${refused}${reactive.error ? `, ${reactive.error.message}` : ''})`);

  cr.clearLimits();
  if (saved !== undefined) process.env.CRUNCH_CONTEXT_LIMIT = saved;
}

// ── against the test server ─────────────────────────────────────────────
export async function crunchServerChecks({ check, request, sessionTurn, sleep, tmp, dataDir }) {
  const { estimateTokens } = await import('../../server/tokens.js');
  // the turn's events: from the stream, or what the turn kept when it ended before the stream opened
  const finished = async (id, t) => {
    await t.st.done;
    if (t.evs.some((e) => e.type === 'stream.live')) return t.evs;
    for (let i = 0; i < 50; i++) {
      const d = (await request('GET', `/api/sessions/${id}`)).json;
      if (d && d.turns && d.turns.length) return d.turns[d.turns.length - 1].events || [];
      await sleep(100);
    }
    return t.evs;
  };
  const messagesOf = (id) => {
    try {
      return readSession(path.join(dataDir, 'sessions'), id).messages || [];
    } catch {
      return [];
    }
  };

  // ── our own loop in a session ──
  let failSummary = false;
  let n = 0;
  const llm = await fakeLLM((b) => {
    if (isSummaryReq(b)) return failSummary ? { status: 500, text: 'the summarizer is down' } : { content: `SUMMARY-SERVER ${/keep the API notes/.test(JSON.stringify(b.messages)) ? 'FOCUS-SEEN' : ''}` };
    const last = b.messages[b.messages.length - 1] || {};
    if (last.role === 'tool') return { content: `ANSWER-${++n}` };
    return { content: 'looking', calls: [{ name: 'list_dir', args: { path: '.' } }] };
  });
  await request('PUT', '/api/settings/providers/crunchllm', { label: 'Crunch LLM', baseURL: llm.url, apiKey: 'test-key', models: [{ id: 'm' }] });
  const S = (await request('POST', '/api/sessions', { workspace: tmp, modelRef: 'crunchllm/m' })).json;
  const turn = async (text) => finished(S.id, await sessionTurn(S.id, text, () => 'allow'));
  await turn('hello');
  const firstReq = llm.reqs.find((b) => !isSummaryReq(b)) || { messages: [], tools: [] };
  // what every request carries besides the conversation: the system prompt and the tools
  const fixed = estimateTokens(String((firstReq.messages[0] && firstReq.messages[0].content) || '')) + estimateTokens(JSON.stringify(firstReq.tools || []));
  for (let i = 2; i <= 4; i++) await turn(BIG(`BIG-${i}`, 8000));
  // the model's own context limit (provider settings): the next turn is over 75 % of it
  const histTok = messagesOf(S.id).reduce((a, m) => a + estimateTokens(textOf(m)), 0);
  const limit = Math.round(((fixed + histTok + 2000) / 0.75) * 0.9);
  await request('PUT', '/api/settings/providers/crunchllm', { models: [{ id: 'm', context: limit }] });
  const before = messagesOf(S.id);
  const ev5 = await turn(BIG('BIG-5', 8000));
  const c5 = crunches(ev5);
  const done5 = c5.find((c) => c.phase === 'done');
  const after = messagesOf(S.id);
  check(done5 && done5.turns >= 2 && done5.before > done5.after && !('replace' in done5) && ev5.some((e) => e.type === 'text.delta' && /ANSWER-/.test(e.text)),
    `a session of our own loop CRUNCHes when its model's context (${limit}) is near, and the turn still answers (${JSON.stringify(c5.map((c) => [c.phase, c.turns, c.before, c.after]))})`);
  check(after.length < before.length && after.some((m) => m._kind === 'crunch' && /SUMMARY-SERVER/.test(textOf(m))) && !after.some((m) => /BIG-2 /.test(textOf(m))) && after.some((m) => /BIG-5 /.test(textOf(m))) && pairsOk(after) && after[after.length - 1].role === 'assistant',
    `the session's conversation is shorter: the summary in, the oldest turn out, this turn in, calls with their results (${before.length} → ${after.length} messages)`);
  const view = (await request('GET', `/api/sessions/${S.id}`)).json;
  check(view.turns.length === 5 && view.turns.some((t) => t.events.some((e) => e.type === 'text.delta' && /ANSWER-1/.test(e.text))) && !view.turns.some((t) => t.events.some((e) => e.crunch && e.crunch.phase === 'progress')),
    `the LOG keeps every turn (${view.turns.length}), without the CRUNCH's progress events`);
  const reqs6 = llm.reqs.length;
  const ev6 = await turn('and now?');
  const sent6 = llm.reqs.slice(reqs6).find((b) => !isSummaryReq(b));
  check(sent6 && /SUMMARY-SERVER/.test(JSON.stringify(sent6.messages)) && ev6.some((e) => e.type === 'text.delta' && /ANSWER-/.test(e.text)), 'the next turn goes on from the summary');

  // /compact: every earlier turn into one summary, at once; no model turn
  await request('PUT', '/api/settings/providers/crunchllm', { models: [{ id: 'm' }] });
  const reqs7 = llm.reqs.length;
  const ev7 = await turn('/compact keep the API notes');
  const c7 = crunches(ev7);
  const new7 = llm.reqs.slice(reqs7);
  const m7 = messagesOf(S.id);
  check(c7.some((c) => c.phase === 'done' && c.trigger === 'manual' && c.turns >= 1) && new7.length === 1 && isSummaryReq(new7[0]) && /FOCUS-SEEN/.test(textOf(m7[m7.length - 1])) && m7[m7.length - 1]._kind === 'crunch' && !m7.some((m) => /\/compact/.test(textOf(m)) && !m._kind),
    `/compact: one summary request with the words after it, the conversation ends on the summary, /compact itself is not in it (${JSON.stringify(c7.map((c) => c.phase))}, ${new7.length} request(s))`);
  // /compact whose summary fails: a warning line, the conversation as it was
  failSummary = true;
  await turn('one more');
  const before8 = messagesOf(S.id).length;
  const ev8 = await turn('/compact');
  check(crunches(ev8).some((c) => c.phase === 'failed' && /500/.test(c.reason || '')) && messagesOf(S.id).length === before8, `/compact whose summary fails changes nothing (${JSON.stringify(crunches(ev8))})`);
  failSummary = false;
  await request('DELETE', `/api/sessions/${S.id}`);
  await request('DELETE', '/api/settings/providers/crunchllm');
  llm.close();

  // /compact with the mock (no model): its fixed summary; /compact with nothing before it
  const M = (await request('POST', '/api/sessions', { workspace: tmp, modelRef: 'mock/mock-agent' })).json;
  const evEmpty = await finished(M.id, await sessionTurn(M.id, '/compact', () => 'allow'));
  check(crunches(evEmpty).some((c) => c.phase === 'none'), `/compact on an empty conversation says there is nothing to summarize (${JSON.stringify(crunches(evEmpty))})`);
  await finished(M.id, await sessionTurn(M.id, 'こんにちは', () => 'allow'));
  const evMock = await finished(M.id, await sessionTurn(M.id, '/compact', () => 'allow'));
  const mm = messagesOf(M.id);
  check(crunches(evMock).some((c) => c.phase === 'done' && c.trigger === 'manual' && /summarized by the mock/.test(c.summary || '')) && mm.length >= 1 && mm[mm.length - 1]._kind === 'crunch',
    `/compact with the mock: its fixed summary replaces the conversation (${JSON.stringify(crunches(evMock).map((c) => c.phase))})`);
  await request('DELETE', `/api/sessions/${M.id}`);

  // ── the harnesses' own compaction, as one CRUNCH line (the fake CLIs) ──
  const harnessTurn = async (modelRef, text) => {
    const H = (await request('POST', '/api/sessions', { workspace: tmp, modelRef })).json;
    const evs = await finished(H.id, await sessionTurn(H.id, text, () => 'allow'));
    await request('DELETE', `/api/sessions/${H.id}`);
    return crunches(evs);
  };
  const ccAuto = await harnessTurn('claude-code/default', '[compact] hi');
  const ccDone = ccAuto.find((c) => c.phase === 'done');
  check(ccAuto[0] && ccAuto[0].phase === 'start' && ccAuto[0].by === 'Claude Code' && ccDone && ccDone.by === 'Claude Code' && ccDone.trigger === 'auto' && ccDone.before === 156000 && ccDone.after === 31000 && ccDone.ms === 4200 && ccAuto.filter((c) => c.phase === 'done').length === 1,
    `Claude Code's compaction (status compacting, compact_boundary) is one CRUNCH line: auto, 156000 → 31000 (${JSON.stringify(ccAuto)})`);
  const ccManual = await harnessTurn('claude-code/default', '/compact');
  check(ccManual.some((c) => c.phase === 'done' && c.trigger === 'manual' && c.before === 52000 && c.after === 6100), `/compact goes to Claude Code as typed, and its compaction is a manual CRUNCH line (${JSON.stringify(ccManual)})`);
  const ccFail = await harnessTurn('claude-code/default', '[compact-fail] hi');
  check(ccFail.some((c) => c.phase === 'failed' && c.by === 'Claude Code' && /summary request failed/.test(c.reason || '')) && !ccFail.some((c) => c.phase === 'done'), `Claude Code's failed compaction is a warning line (${JSON.stringify(ccFail)})`);
  const cx = await harnessTurn('codex/fake-codex', '[compact] hi');
  check(cx[0] && cx[0].phase === 'start' && cx[0].by === 'Codex' && cx[0].before === 210000 && cx[0].limit === 258400 && cx.filter((c) => c.phase === 'done').length === 1 && cx.find((c) => c.phase === 'done').trigger === 'auto',
    `Codex's compaction (contextCompaction item, thread/compacted) is one CRUNCH line with the size before it (${JSON.stringify(cx)})`);
  const gk = await harnessTurn('grok/grok-fake-1', '[compact] hi');
  check(gk[0] && gk[0].phase === 'start' && gk[0].before === 180000 && gk[0].limit === 256000 && gk.some((c) => c.phase === 'done' && c.before === 180000 && c.after === 22000 && c.ms === 3100 && c.by === gk[0].by) && gk[0].by,
    `Grok Build's compaction (_x.ai/session_notification) is one CRUNCH line, 180000 → 22000 (${JSON.stringify(gk)})`);
  const gkFail = await harnessTurn('grok/grok-fake-1', '[compact-fail] hi');
  check(gkFail.some((c) => c.phase === 'failed' && /summary too long/.test(c.reason || '')), `Grok Build's failed compaction is a warning line (${JSON.stringify(gkFail)})`);
}
