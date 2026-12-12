// Checks for the choice cards (server/questions.js; docs/internal/manager-v1.md section Q): an AI asks the user with
// choices, the LOG shows a card, the answer goes back in the shape that AI takes. Called from scripts/server-test.js:
//   questionUnitChecks   in-process: the one shape (cleanQuestions) and the answer check (checkAnswer), each
//                        harness's answer shape (Claude Code's updatedInput, Codex's answers, our loop's text), the
//                        waiting cards (askUser / answerQuestion, a secret answer kept out of the events, STOP), what
//                        each harness can do (CAPS.ask), and each one end to end with its fake: Claude Code's
//                        AskUserQuestion through can_use_tool (the fake checks the answer the way claude.exe 2.1.318
//                        does), Codex's request_user_input (only with the feature flag and experimentalApi), our own
//                        loop's ask_user (a fake chat-completions endpoint), the mock's "[ask]"
//   questionServerChecks against the test server: a card from the mock, Claude Code and Codex waits in its turn
//                        (meta: blocked, a 'question' pending; the card of another session cannot answer it), a
//                        wrong answer is refused and the card still waits, the answer reaches the AI, words from
//                        the input box (steer) answer it, STOP cancels it, a late page sees it in the replay, a
//                        secret answer is nowhere in the stream or the record
// No real model is called: the fake CLIs in scripts/fixtures and a fake chat-completions endpoint.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const J = (v) => JSON.stringify(v);

// how many checks ran and failed in this file (server-test.js prints it at the end)
export const questionStats = { checks: 0, failed: 0 };
const counted = (check) => (ok, msg) => {
  questionStats.checks++;
  if (!ok) questionStats.failed++;
  check(ok, msg);
};

// a check that throws is a failed check, and the rest go on
async function part(c, name, fn) {
  try {
    await fn();
  } catch (err) {
    c(false, `${name}: threw ${(err && err.stack) || err}`);
  }
}

// ── against the test server ─────────────────────────────────────────────
// request(method, path, body, headers) → { status, json, body }; sse(method, path, body, onEvent) → { done, close }
export async function questionServerChecks({ check, request, sse, sleep, tmp }) {
  const c = counted(check);
  const made = [];
  // a session and one turn of it, its stream followed from the start
  const open = async (modelRef, text) => {
    const s = (await request('POST', '/api/sessions', { workspace: tmp, modelRef })).json;
    made.push(s.id);
    const start = await request('POST', `/api/sessions/${s.id}/turn`, { content: text, display: { text } });
    const evs = [];
    const st = sse('GET', `/api/sessions/${s.id}/stream?from=0`, undefined, (ev) => evs.push(ev));
    return { s, start, evs, st };
  };
  const waitFor = async (evs, pred, ms = 20000) => {
    for (let i = 0; i < ms / 50; i++) {
      const hit = evs.find(pred);
      if (hit) return hit;
      await sleep(50);
    }
    return null;
  };
  const meta = async (id) => (await request('GET', `/api/sessions/${id}`)).json.session;
  const text = (evs) => evs.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  const ans = (id, body, lang = 'en') => request('POST', `/api/sessions/${id}/question`, body, { 'X-Crunch-Lang': lang });

  await part(c, 'Claude Code through the server', async () => {
    const T = await open('claude-code/default', 'pick one [ask-user]');
    const q = await waitFor(T.evs, (e) => e.type === 'question.request');
    c(!!q && q.source === 'claude' && q.id.startsWith(`${T.s.id}:`) && q.questions[0].question === 'Which way?' && !T.evs.some((e) => e.type === 'approval.request'), `Claude Code: AskUserQuestion is a card (question.request), no BOSS (${JSON.stringify(q && { id: q.id, source: q.source })})`);
    if (!q) return;
    const m = await meta(T.s.id);
    const p = (m.pendings || []).find((x) => x.id === q.id);
    c(m.state === 'blocked' && m.pending && m.pending.kind === 'question' && p && p.target === 'Which way?' && m.pendingCount === 1, `Claude Code: the session waits for you (blocked, a 'question' pending) (${JSON.stringify(m.pending)})`);
    const card = await request('POST', '/api/approval', { id: q.id, decision: 'allow', from: 'card' });
    c(card.status === 404, `the card of another session cannot answer a choice card (${card.status})`);
    const bad = await ans(T.s.id, { id: q.id, answers: { q1: { picked: ['C'] } } });
    c(bad.status === 400 && /not one of the options/.test(bad.json && bad.json.error) && (await meta(T.s.id)).state === 'blocked', `a label that is not an option → 400 in the page's language, and the card still waits (${bad.status} ${bad.json && bad.json.error})`);
    const ja = await ans(T.s.id, { id: q.id, answers: { q1: { picked: ['A (Recommended)', 'B'] } } }, 'ja');
    c(ja.status === 400 && /1つだけ/.test(ja.json && ja.json.error), `two picks on a one-pick question → 400, in Japanese for a Japanese page (${ja.json && ja.json.error})`);
    const ok = await ans(T.s.id, { id: q.id, answers: { q1: { picked: ['B'], text: 'carefully' } }, notes: { q1: 'small steps' } });
    await T.st.done;
    const res = T.evs.find((e) => e.type === 'question.resolved');
    c(ok.status === 200 && ok.json.how === 'answered' && res && res.how === 'answered' && JSON.stringify(res.answers) === JSON.stringify({ q1: { picked: ['B'], text: 'carefully' } }), `Claude Code: the answer is taken and question.resolved says it (${ok.status} ${JSON.stringify(res)})`);
    c(/how=answered/.test(text(T.evs)) && text(T.evs).includes('The user answered: "Which way?"="B, carefully" notes: small steps'), `Claude Code: the model reads the answer, after the CLI's own check (${text(T.evs).slice(0, 260)})`);
    const again = await ans(T.s.id, { id: q.id, skip: true });
    const after = await meta(T.s.id);
    const rec = (await request('GET', `/api/sessions/${T.s.id}`)).json.turns.slice(-1)[0];
    c(again.status === 404 && after.state !== 'blocked' && rec && rec.events.some((e) => e.type === 'question.request') && rec.events.some((e) => e.type === 'question.resolved'), `answered: a second answer → 404, the session no longer waits, the turn's record keeps the card and its answer (${again.status}, ${after.state})`);
  });

  await part(c, 'Codex through the server', async () => {
    const T = await open('codex/fake-codex', 'tell me [ask-user]');
    const q = await waitFor(T.evs, (e) => e.type === 'question.request');
    c(!!q && q.source === 'codex' && q.questions.length === 2 && q.questions[1].secret === true, `Codex: request_user_input is a card, its secret question marked (${JSON.stringify(q && q.questions.map((x) => [x.id, x.secret]))})`);
    if (!q) return;
    // a page that joins late: the replay has the card
    const late = [];
    const st2 = sse('GET', `/api/sessions/${T.s.id}/stream?from=0`, undefined, (ev) => late.push(ev));
    const seen = await waitFor(late, (e) => e.type === 'stream.live', 5000);
    st2.close();
    c(!!seen && late.some((e) => e.type === 'question.request' && e.id === q.id), 'a page that joins while the card waits gets it in the replay');
    const ok = await ans(T.s.id, { id: q.id, answers: { way: { picked: ['A (Recommended)'] }, token: { text: 'TOP-SECRET-777' } } });
    await T.st.done;
    const whole = JSON.stringify((await request('GET', `/api/sessions/${T.s.id}`)).json);
    c(ok.status === 200 && text(T.evs).includes('"way":["A (Recommended)"]') && text(T.evs).includes('"token":"secret(len 14)"') && /flag=true \| experimental=true/.test(text(T.evs)), `Codex: the answers reach it by id, with the feature flag and experimentalApi (${text(T.evs).slice(0, 200)})`);
    c(!JSON.stringify(T.evs).includes('TOP-SECRET-777') && !whole.includes('TOP-SECRET-777') && whole.includes('(hidden)'), 'a secret answer is nowhere in the stream or the session (its record says "(hidden)")');
  });

  await part(c, 'the mock: the input box answers, STOP cancels', async () => {
    const T = await open('mock/mock-agent', 'pick [ask]');
    const q = await waitFor(T.evs, (e) => e.type === 'question.request');
    c(!!q && q.source === 'agent' && T.evs.some((e) => e.type === 'tool.call' && e.name === 'ask_user'), 'the mock: ask_user makes a card');
    if (!q) return;
    const told = await request('POST', `/api/sessions/${T.s.id}/steer`, { content: 'do it small', display: { text: 'do it small' } });
    await T.st.done;
    const res = T.evs.find((e) => e.type === 'question.resolved');
    c(told.status === 200 && told.json.mode === 'question' && told.json.how === 'chat' && res && res.how === 'chat' && res.text === 'do it small' && text(T.evs).includes('The user replied in the chat instead of picking an option: do it small'), `words sent from the input box while a card waits answer it (${JSON.stringify(told.json)})`);
    // STOP while it waits
    const S = await open('mock/mock-agent', 'again [ask]');
    const q2 = await waitFor(S.evs, (e) => e.type === 'question.request');
    if (!q2) return c(false, 'the mock: no second card');
    await request('POST', `/api/sessions/${S.s.id}/abort`, {});
    await S.st.done;
    const r2 = S.evs.find((e) => e.type === 'question.resolved');
    const m2 = await meta(S.s.id);
    const end = S.evs.find((e) => e.type === 'stream.end');
    c(r2 && r2.how === 'aborted' && end && end.outcome === 'aborted' && m2.state !== 'blocked' && (await ans(S.s.id, { id: q2.id, skip: true })).status === 404, `STOP while a card waits: the card ends as aborted, the turn as aborted, nothing waits (${r2 && r2.how}, ${end && end.outcome}, ${m2.state})`);
  });

  for (const id of made) await request('DELETE', `/api/sessions/${id}`);
}

// around the server restart of scripts/server-test.js: a card waits when the server stops; after it starts again the
// turn is interrupted and the card in its record is closed as aborted (the LOG does not draw it as one to answer)
export async function questionRestartPrepare({ request, sleep, tmp }) {
  const s = (await request('POST', '/api/sessions', { workspace: tmp, modelRef: 'mock/mock-agent' })).json;
  await request('POST', `/api/sessions/${s.id}/turn`, { content: 'wait [ask]', display: { text: 'wait [ask]' } });
  let qid = null;
  for (let i = 0; i < 200 && !qid; i++) {
    const m = (await request('GET', `/api/sessions/${s.id}`)).json.session;
    if (m.pending && m.pending.kind === 'question') qid = m.pending.id;
    else await sleep(50);
  }
  return { id: s.id, qid };
}

export async function questionRestartChecks(mark, { check, request }) {
  const c = counted(check);
  if (!mark.qid) return c(false, 'restart: the card never waited before the server stopped');
  const d = (await request('GET', `/api/sessions/${mark.id}`)).json;
  const last = d.turns[d.turns.length - 1];
  const closed = last && last.events.find((e) => e.type === 'question.resolved' && e.id === mark.qid);
  const again = await request('POST', `/api/sessions/${mark.id}/question`, { id: mark.qid, skip: true });
  c(last && last.outcome === 'interrupted' && closed && closed.how === 'aborted' && d.session.state !== 'blocked' && again.status === 404, `a card that waited when the server stopped: the turn is interrupted and the card closed as aborted (${last && last.outcome}, ${closed && closed.how}, answer ${again.status})`);
  await request('DELETE', `/api/sessions/${mark.id}`);
}

// ── in-process ──────────────────────────────────────────────────────────
export async function questionUnitChecks({ check, tmp }) {
  const c = counted(check);
  await part(c, 'shapes', () => shapeUnit(c));
  await part(c, 'waiting cards', () => registryUnit(c));
  await part(c, 'CAPS', () => capsUnit(c));
  await part(c, 'Claude Code', () => claudeUnit(c, tmp));
  await part(c, 'Codex', () => codexUnit(c, tmp));
  await part(c, 'our own loop', () => loopUnit(c, tmp));
  await part(c, 'the mock', () => mockUnit(c));
}

// the one shape, the answer check, and each harness's answer
async function shapeUnit(c) {
  const Q = await import('../../server/questions.js');
  const claude = Q.cleanQuestions(
    {
      title: 'Before I start',
      questions: [
        { question: 'Which way?', header: 'Way', multiSelect: false, options: [{ label: 'A (Recommended)', description: 'small' }, { label: 'B', description: 'big' }, { label: 'B', description: 'twice' }] },
        { question: 'Which tests?', header: 'Tests', multiSelect: true, options: [{ label: 'check' }, { label: 'i18n' }, { label: 'server' }] },
        { question: 'Only one option', options: [{ label: 'yes' }] },
        { question: '   ' },
        { question: 'Five', options: [{ label: '1' }, { label: '2' }] },
        { question: 'Six', options: [{ label: '1' }, { label: '2' }] },
      ],
    },
    'claude',
  );
  const qs = claude.questions;
  c(claude.title === 'Before I start' && qs.length === 4 && qs.map((q) => q.id).join() === 'q1,q2,q3,q5', `cleanQuestions (Claude Code): an empty question is dropped, four at most, ids q<n> (${J(qs.map((q) => q.id))})`);
  c(qs[0].options.length === 2 && qs[0].options[0].rec === true && !qs[0].options[1].rec && qs[0].key === 'Which way?', `the same label twice is shown once, "(Recommended)" is marked, the key is the question's text (${J(qs[0])})`);
  c(qs[1].multi === true && qs[2].kind === 'text' && qs[2].options.length === 0 && qs.every((q) => q.other === true && q.secret === false), `a multiSelect question takes several; a "choice" with one option becomes a box to write in; Claude Code always has "other" (${J(qs.map((q) => [q.kind, q.multi, q.other]))})`);
  const codex = Q.cleanQuestions({ questions: [{ id: 'way', header: 'Way', question: 'Which way?', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], isOther: false, isSecret: false }, { id: 'bad id!', header: 'Token', question: 'Token?', options: null, isOther: true, isSecret: true }] }, 'codex');
  c(codex.questions[0].id === 'way' && codex.questions[0].key === 'way' && codex.questions[0].other === false && codex.questions[1].id === 'q2' && codex.questions[1].key === 'bad id!' && codex.questions[1].secret === true && codex.questions[1].kind === 'text', `cleanQuestions (Codex): its id is the key; an id that is not a plain name gets q<n> but answers under the id; isOther and isSecret are kept (${J(codex.questions.map((q) => [q.id, q.key, q.other, q.secret, q.kind]))})`);
  c(Q.cleanQuestions({ questions: [] }, 'claude') === null && Q.cleanQuestions(null, 'agent') === null, 'nothing to ask: null');
  c(!J(Q.publicQuestions(qs)).includes('"key"'), 'what an event carries has no key');

  // the answer check
  const ok = (body) => Q.checkAnswer(qs, body);
  const a1 = ok({ answers: { q1: { picked: ['A (Recommended)'] }, q2: { picked: ['check', 'server'], text: 'and lint' } }, notes: { q1: 'keep it short' } });
  c(a1.answer && a1.answer.how === 'answered' && J(a1.answer.answers.q2) === J({ picked: ['check', 'server'], text: 'and lint' }) && a1.answer.notes.q1 === 'keep it short', `checkAnswer: picks, text and notes are taken (${J(a1)})`);
  c(ok({ answers: { nope: { picked: ['x'] } } }).error === 'err.question.unknown', 'checkAnswer: an unknown question → err.question.unknown');
  c(ok({ answers: { q1: { picked: ['C'] } } }).error === 'err.question.option', 'checkAnswer: a label that is not an option → err.question.option');
  c(ok({ answers: { q1: { picked: ['A (Recommended)', 'B'] } } }).error === 'err.question.one', 'checkAnswer: two picks on a one-pick question → err.question.one');
  c(Q.checkAnswer(codex.questions, { answers: { way: { text: 'neither' } } }).error === 'err.question.noOther', 'checkAnswer: text on a question without "other" → err.question.noOther');
  c(ok({ answers: { q1: { text: 'x'.repeat(4001) } } }).error === 'err.question.long', 'checkAnswer: text over 4000 characters → err.question.long');
  c(ok({ chat: '  just do B  ' }).answer.how === 'chat' && ok({ chat: '  just do B  ' }).answer.text === 'just do B' && ok({ chat: '   ' }).error === 'err.question.empty', 'checkAnswer: words from the input box are a chat answer; empty ones are refused');
  c(ok({ skip: true }).answer.how === 'skipped' && J(ok({}).answer) === J({ how: 'answered', answers: {} }), 'checkAnswer: skip closes the card; nothing picked is an empty answer');

  // Claude Code: only the fields it showed go back, and answers keyed by the question's text
  const input = { title: 'Before I start', questions: [{ question: 'Which way?', header: 'Way', multiSelect: false, options: [{ label: 'A (Recommended)', description: 'small' }, { label: 'B', description: 'big' }] }, { question: 'Which tests?', header: 'Tests', multiSelect: true, options: [{ label: 'check', description: '' }, { label: 'i18n', description: '' }, { label: 'server', description: '' }] }], extra: 'the model wrote this too' };
  const cq = Q.cleanQuestions(input, 'claude').questions;
  const up = Q.claudeInput(input, cq, { how: 'answered', answers: { q1: { picked: ['B'], text: 'carefully' }, q2: { picked: ['check', 'i18n'] } }, notes: { q2: 'fast ones first' } });
  c(J(Object.keys(up).sort()) === J(['annotations', 'answers', 'questions', 'title']) && up.answers['Which way?'] === 'B, carefully' && J(up.answers['Which tests?']) === J(['check', 'i18n']) && up.annotations['Which tests?'].notes === 'fast ones first' && up.questions === input.questions, `claudeInput: the shown fields as they came, answers by the question's text (a list for multiSelect), notes as annotations; nothing else (${J(up)})`);
  const chat = Q.claudeInput(input, cq, { how: 'chat', text: 'do it your way' });
  c(chat.response === 'do it your way' && J(chat.answers) === '{}' && Q.claudeInput(input, cq, { how: 'aborted' }) === null && J(Q.claudeInput(input, cq, { how: 'skipped' }).answers) === '{}', 'claudeInput: a chat answer is response; skipped is empty answers; aborted is null (the harness denies)');
  // Codex: answers by id
  const cx = Q.codexAnswers(codex.questions, { how: 'answered', answers: { way: { picked: ['A'] }, q2: { picked: [], text: 's3cret' } } });
  c(J(cx) === J({ answers: { way: { answers: ['A'] }, 'bad id!': { answers: ['s3cret'] } } }) && J(Q.codexAnswers(codex.questions, { how: 'chat', text: 'hm' })) === J({ answers: { way: { answers: ['hm'] } } }) && J(Q.codexAnswers(codex.questions, { how: 'skipped' })) === J({ answers: {} }), `codexAnswers: by the question's id; a chat answer goes to the first question; skipped is empty (${J(cx)})`);
  c(/^The user answered: "Which way\?" = "B, carefully"; "Which tests\?" = "check, i18n" \(notes: fast ones first\)$/.test(Q.answerText(cq, { how: 'answered', answers: { q1: { picked: ['B'], text: 'carefully' }, q2: { picked: ['check', 'i18n'] } }, notes: { q2: 'fast ones first' } })), 'answerText: our loop reads every question with its answer');
}

// the waiting cards: events, the answer, a secret answer, STOP
async function registryUnit(c) {
  const Q = await import('../../server/questions.js');
  const evs = [];
  const qs = Q.cleanQuestions({ questions: [{ id: 'way', header: 'Way', question: 'Which way?', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], isOther: true }, { id: 'tok', header: 'Token', question: 'Token?', options: null, isOther: true, isSecret: true }] }, 'codex').questions;
  const p = Q.askUser({ scope: 'sess1', id: 'item9', source: 'codex', model: 'Fake Codex', questions: qs, emit: (e) => evs.push(e) });
  const req = evs.find((e) => e.type === 'question.request');
  c(req && req.id === 'sess1:item9' && req.source === 'codex' && req.model === 'Fake Codex' && req.questions.length === 2 && !J(req).includes('"key"'), `askUser: question.request with the scoped id, no keys (${J(req)})`);
  c(J(Q.pendingQuestions('sess1').map((x) => x.id)) === J(['sess1:item9']) && Q.pendingQuestions('other').length === 0, 'pendingQuestions: the session\'s waiting card, and none for another session');
  c(Q.answerQuestion('other', 'sess1:item9', { skip: true }).status === 404 && Q.answerQuestion('sess1', 'sess1:nope', { skip: true }).status === 404, 'answerQuestion: another session, or an unknown id → 404');
  c(Q.answerQuestion('sess1', 'sess1:item9', { answers: { way: { picked: ['C'] } } }).status === 400 && Q.pendingQuestions('sess1').length === 1, 'answerQuestion: a wrong answer → 400, and the card still waits');
  c(Q.answerQuestion('sess1', req.id, { answers: { way: { picked: [], text: ' ' } } }).status === 400 && evs.length === 1 && Q.pendingQuestions('sess1').length === 1, 'Codex: empty input keeps the card open');
  const r = Q.answerQuestion('sess1', 'sess1:item9', { answers: { way: { picked: ['A'] }, tok: { text: 'TOP-SECRET-123' } } });
  const answer = await p;
  const res = evs.find((e) => e.type === 'question.resolved');
  c(r.ok && answer.how === 'answered' && answer.answers.tok.text === 'TOP-SECRET-123', 'answerQuestion: the waiting AI gets the whole answer, the secret one too');
  c(res && res.how === 'answered' && res.answers.tok.text === '(hidden)' && !J(evs).includes('TOP-SECRET-123') && J(res.answers.way) === J({ picked: ['A'] }), `question.resolved: the secret answer is "(hidden)", nowhere in the events (${J(res)})`);
  c(Q.pendingQuestions('sess1').length === 0 && Q.answerQuestion('sess1', 'sess1:item9', { skip: true }).status === 404, 'answered once: the card is gone, a second answer → 404');
  // STOP while it waits
  const ac = new AbortController();
  const evs2 = [];
  const p2 = Q.askUser({ scope: 'sess2', id: 'a', source: 'agent', questions: qs, emit: (e) => evs2.push(e), signal: ac.signal });
  ac.abort();
  const a2 = await p2;
  c(a2.how === 'aborted' && evs2.some((e) => e.type === 'question.resolved' && e.how === 'aborted') && Q.pendingQuestions('sess2').length === 0, 'STOP while a card waits: aborted, and the card is gone');
  // the same id twice in one session: two cards
  const p3 = Q.askUser({ scope: 'sess3', id: 'x', source: 'agent', questions: qs, emit: () => {} });
  const p4 = Q.askUser({ scope: 'sess3', id: 'x', source: 'agent', questions: qs, emit: () => {} });
  const ids = Q.pendingQuestions('sess3').map((x) => x.id);
  c(ids.length === 2 && ids[0] !== ids[1], `the same id twice: two cards (${J(ids)})`);
  Q.forgetQuestions('sess3');
  c((await p3).how === 'aborted' && (await p4).how === 'aborted' && Q.pendingQuestions('sess3').length === 0, 'forgetQuestions: every card of the session ends as aborted');
}

async function capsUnit(c) {
  const { HarnessRegistry } = await import('../../server/harness/index.js');
  const reg = new HarnessRegistry();
  const ask = Object.fromEntries(['claude-code', 'codex', 'grok', 'gemini', 'nothing-like-it'].map((id) => [id, reg.caps(id).ask]));
  c(ask['claude-code'] === 'tool' && ask.codex === 'request' && ask.grok === false && ask.gemini === false && ask['nothing-like-it'] === false, `CAPS.ask: Claude Code 'tool', Codex 'request', the ACP agents and an unknown one false (${J(ask)})`);
}

// the answers a test hands back, one per call
function answerer(list) {
  const asked = [];
  const ask = async (q) => {
    asked.push(q);
    const a = list[Math.min(asked.length - 1, list.length - 1)];
    return typeof a === 'function' ? a(q) : a;
  };
  return { ask, asked };
}
const said = (evs) => evs.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');

// Claude Code: AskUserQuestion through can_use_tool, the fake checks the answer like claude.exe does
async function claudeUnit(c, tmp) {
  const prev = process.env.CRUNCH_CLAUDE_BIN;
  process.env.CRUNCH_CLAUDE_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-claude.mjs');
  try {
    const H = await import('../../server/harness/claude.js');
    const turn = async (prompt, ask) => {
      const evs = [];
      const approvals = [];
      const approve = async (o) => {
        approvals.push(o.tool);
        return 'allow';
      };
      approve.check = async () => null;
      await H.runTurn({ messages: [{ role: 'user', content: prompt }], emit: (e) => evs.push(e), signal: new AbortController().signal, approve, workspace: tmp, skills: false, ask: ask || null });
      return { evs, approvals, text: said(evs) };
    };
    const pick = answerer([(q) => ({ how: 'answered', answers: { [q.questions[0].id]: { picked: [q.questions[0].options[0].label] } } })]);
    const a = await turn('which way [ask-user]', pick.ask);
    const q = pick.asked[0];
    c(q && q.source === 'claude' && q.questions.length === 1 && q.questions[0].options.map((o) => o.label).join() === 'A (Recommended),B' && q.questions[0].options[0].rec === true, `Claude Code: AskUserQuestion reaches ask() in the one shape (${J(q && q.questions)})`);
    c(/how=answered/.test(a.text) && /refused=none|hook=/.test(a.text) && a.text.includes('Your questions have been answered: "Which way?"="A (Recommended)"'), `Claude Code: the answer passes the CLI's check, and the model reads "Your questions have been answered" (${a.text.slice(0, 300)})`);
    c(!a.approvals.includes('AskUserQuestion') && !a.evs.some((e) => e.type === 'approval.request'), `Claude Code: no BOSS for AskUserQuestion (approvals asked: ${J(a.approvals)})`);
    const multi = answerer([(qq) => ({ how: 'answered', answers: { q1: { picked: ['B'], text: 'carefully' }, q2: { picked: ['check', 'server'] } }, notes: { q2: 'fast first' } })]);
    const m = await turn('[ask-user-multi]', multi.ask);
    c(/how=answered/.test(m.text) && m.text.includes('"Which tests?"="check, server" notes: fast first') && m.text.includes('The user answered: "Which way?"="B, carefully"'), `Claude Code: several picks, text and notes pass the CLI's check (${m.text.slice(0, 400)})`);
    const chat = await turn('[ask-user]', answerer([{ how: 'chat', text: 'do B but small' }]).ask);
    c(/how=answered/.test(chat.text) && chat.text.includes('The user responded: do B but small'), `Claude Code: words from the input box come back as "The user responded" (${chat.text.slice(0, 200)})`);
    const skip = await turn('[ask-user]', answerer([{ how: 'skipped' }]).ask);
    c(/how=answered/.test(skip.text) && skip.text.includes('The user did not answer the questions.'), `Claude Code: a closed card reads "did not answer" (${skip.text.slice(0, 200)})`);
    const stop = await turn('[ask-user]', answerer([{ how: 'aborted' }]).ask);
    c(/how=denied/.test(stop.text) && stop.text.includes('cancelled'), `Claude Code: an aborted card is a deny with words (${stop.text.slice(0, 200)})`);
    const nobody = await turn('[ask-user]', null);
    c(/how=denied/.test(nobody.text) && nobody.text.includes('No one can answer questions in this turn') && !nobody.evs.some((e) => e.type === 'approval.request'), `Claude Code: without anyone to answer (a RAID worker), a deny with words, no BOSS (${nobody.text.slice(0, 200)})`);
  } finally {
    if (prev === undefined) delete process.env.CRUNCH_CLAUDE_BIN;
    else process.env.CRUNCH_CLAUDE_BIN = prev;
  }
}

// Codex: request_user_input only with the feature flag and experimentalApi, which only a turn with ask() gets
async function codexUnit(c, tmp) {
  const prev = process.env.CRUNCH_CODEX_BIN;
  process.env.CRUNCH_CODEX_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-codex.mjs');
  try {
    const H = await import('../../server/harness/codex.js');
    const turn = async (prompt, ask, more = {}) => {
      const evs = [];
      await H.runTurn({ messages: [{ role: 'user', content: prompt }], emit: (e) => evs.push(e), signal: new AbortController().signal, approve: async () => 'allow', workspace: tmp, skills: false, ask: ask || null, ...more });
      return { evs, text: said(evs) };
    };
    const got = answerer([(q) => ({ how: 'answered', answers: { way: { picked: ['A (Recommended)'], text: 'small' }, token: { picked: [], text: 'TOKEN-XYZ' } } })]);
    const a = await turn('[ask-user]', got.ask);
    const q = got.asked[0];
    c(/flag=true \| experimental=true/.test(a.text) && a.text.includes('"way":["A (Recommended)","small"]') && a.text.includes('"token":"secret(len 9)"'), `Codex: with ask(), the feature flag and experimentalApi are on and the answers come back by id (${a.text.slice(0, 300)})`);
    c(q && q.source === 'codex' && q.questions[1].secret === true && q.questions[0].other === true && q.questions[0].options[0].rec === true, `Codex: request_user_input reaches ask() in the one shape, the secret question marked (${J(q && q.questions.map((x) => [x.id, x.secret]))})`);
    const none = await turn('[ask-user]', null);
    c(/flag=false \| experimental=false \| request_user_input is unavailable/.test(none.text), `Codex: without ask() (a RAID worker), neither: the tool is not offered (${none.text.slice(0, 200)})`);
    const planner = await turn('[ask-user]', got.ask, { jsonSchema: { type: 'object', properties: {} } });
    c(!/flag=true/.test(planner.text), 'Codex: a turn with an output schema (the planner) does not get the flag either');
    const Q = await import('../../server/questions.js');
    const { SessionStore, leanEvents } = await import('../../server/sessions.js');
    const { compactEvents } = await import('../../server/session-files.js');
    for (const streamed of [false, true]) {
      const message = await turn(streamed ? '[ask-message] [with-delta]' : '[ask-message]', got.ask);
      const cards = leanEvents(compactEvents(message.evs)).filter((e) => e.type === 'question.display');
      const card = cards[0];
      c(cards.length === 1 && card.questions[0].question === 'Which plan?' && card.questions[0].options.map((o) => o.label).join() === 'One,Two' && card.questions[1].question === 'Any notes?' && !card.questions[1].options.length, 'Codex: async questions and options survive LOG replay once');
      c(got.asked.length === 1 && message.text + (card?.title || '') === 'Proposed groups' && !message.evs.some((e) => e.type === 'question.request' || e.type === 'question.resolved'), 'Codex: message context appears once, with no pending request or implied answer');
    }
    const gm = { id: 'fakegm', kind: 'gm' };
    const run = { ac: new AbortController(), events: [] };
    const store = { runs: new Map([[gm.id, run]]), onEvent: (_, r, e) => r.events.push(e) };
    try {
      const early = await turn('[ask-user] [ask-end]', (q) => SessionStore.prototype.ask.call(store, gm, run, q), { signal: run.ac.signal });
      c(early.evs.some((e) => e.type === 'turn.end') && run.events[0]?.isBlocking === false, 'Codex: a non-blocking question reaches the GM even when the turn ends without a reply');
      c(run.events[1]?.how === 'aborted' && !Q.pendingQuestions(gm.id).length, 'Codex: turn/completed closes the question before session cleanup');
    } finally {
      Q.forgetQuestions(gm.id);
    }
    const [req, closed] = leanEvents(compactEvents(run.events));
    c(req?.type === 'question.request' && req.questions[0].options.length === 2 && closed?.type === 'question.resolved' && closed.how === 'aborted' && !closed.answers, 'GM replay keeps choices and records no answer on expiry');
    c(!Q.pendingQuestions(gm.id).length && Q.answerQuestion(gm.id, req?.id, { answers: { way: { picked: ['B'] } } }).status === 404, 'Codex: a choice after expiry is refused');
  } finally {
    if (prev === undefined) delete process.env.CRUNCH_CODEX_BIN;
    else process.env.CRUNCH_CODEX_BIN = prev;
  }
}

// our own loop: ask_user is offered only with config.ask, and its result is the answer's text
async function loopUnit(c, tmp) {
  const { runAgentTurn } = await import('../../server/agent.js');
  const dir = fs.mkdtempSync(path.join(tmp, 'crunch-question-loop-'));
  const run = async (ask, script) => {
    const reqs = [];
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        reqs.push(body);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const delta = script(reqs.length, body);
        res.write(`data: ${J({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
        res.write(`data: ${J({ choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })}\n\n`);
        res.end(`data: ${J({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const evs = [];
    try {
      await runAgentTurn({ config: { apiKey: 'x', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'fake', vision: false, workspace: dir, maxSteps: 4, permission: 'ask', ask }, messages: [{ role: 'user', content: 'decide with me' }], emit: (e) => evs.push(e), signal: new AbortController().signal, approve: async () => 'deny' });
    } finally {
      srv.close();
    }
    return { reqs, evs };
  };
  const args = { questions: [{ question: 'Which way?', header: 'Way', options: [{ label: 'A (Recommended)' }, { label: 'B' }] }] };
  const got = answerer([(q) => ({ how: 'answered', answers: { q1: { picked: ['B'] } } })]);
  const r = await run(got.ask, (n) => (n === 1 ? { tool_calls: [{ index: 0, id: 'call_ask', type: 'function', function: { name: 'ask_user', arguments: J(args) } }] } : { content: 'OK' }));
  const tools = (r.reqs[0].tools || []).map((t) => t.function.name);
  const toolMsg = r.reqs[1] && r.reqs[1].messages.find((m) => m.role === 'tool');
  c(tools.includes('ask_user'), `our loop: ask_user is offered when someone answers (${tools.length} tools)`);
  c(got.asked[0] && got.asked[0].id === 'call_ask' && got.asked[0].source === 'agent' && toolMsg && toolMsg.content === 'The user answered: "Which way?" = "B"', `our loop: the call reaches ask() with its tool call id, and the model reads the answer (${toolMsg && toolMsg.content})`);
  c(!r.evs.some((e) => e.type === 'approval.request'), 'our loop: ask_user needs no approval');
  const none = await run(undefined, () => ({ content: 'OK' }));
  c(!(none.reqs[0].tools || []).some((t) => t.function.name === 'ask_user'), 'our loop: no ask_user without anyone to answer (a RAID worker, a Swarm agent)');
}

// the mock: "[ask]" asks through ask_user and says what came back
async function mockUnit(c) {
  const { runMockTurn } = await import('../../server/mock.js');
  const evs = [];
  const got = answerer([(q) => ({ how: 'answered', answers: { q1: { picked: [q.questions[0].options[1].label] } } })]);
  await runMockTurn({ messages: [{ role: 'user', content: 'go [ask]' }], emit: (e) => evs.push(e), signal: new AbortController().signal, approve: async () => 'allow', replyLang: null, ask: got.ask });
  c(got.asked.length === 1 && /answered: The user answered: "Which way should I take\?" = "B: rebuild it"/.test(said(evs)), `the mock [ask]: one card, and the answer in its reply (${said(evs).slice(-160)})`);
  const evs2 = [];
  const many = answerer([{ how: 'skipped' }]);
  await runMockTurn({ messages: [{ role: 'user', content: 'go [ask-multi]' }], emit: (e) => evs2.push(e), signal: new AbortController().signal, approve: async () => 'allow', replyLang: null, ask: many.ask });
  const shape = many.asked[0] ? many.asked[0].questions.map((q) => `${q.kind}${q.multi ? '+multi' : ''}`).join() : '';
  c(shape === 'choice,choice+multi,text' && many.asked[0].title === 'Before I start' && /closed the questions/.test(said(evs2)), `the mock [ask-multi]: a choice, a multi choice and a box, with a title (${shape})`);
}
