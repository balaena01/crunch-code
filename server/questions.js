// The choice cards: an AI asks the user with choices (docs/internal/manager-v1.md section Q). Each harness's own
// tool arrives in its own shape; it is made into one shape here, shown in the LOG as a card, and the user's answer
// goes back in the shape that harness takes:
//   Claude Code  AskUserQuestion, through can_use_tool → allow with updatedInput { …shown input, answers:
//                { "<question text>": "<label or text>" | [labels] }, annotations?, response? } (server/harness/claude.js)
//   Codex        request_user_input, the server request item/tool/requestUserInput → { answers: { "<id>": { answers:
//                [...] } } } (server/harness/codex.js; only with features.default_mode_request_user_input and
//                experimentalApi)
//   our loop     the tool ask_user (server/agent.js), answered as text
//   the mock     "[ask]" in the prompt (server/mock.js)
//   ACP elicitation  Antigravity's ask_question: its ACP server sends the client elicitation/create { sessionId,
//                toolCallId, message, requestedSchema: { type: 'object', properties: { <name>: … }, required } } when
//                the client said clientCapabilities.elicitation.form (server/harness/acp.js); the answer is { action:
//                'accept' | 'decline' | 'cancel', content: { <name>: value } } (elicitationQuestions, elicitationResult)
// Grok Build's _x.ai/ask_user_question comes later (its answer's shape is checked first); Gemini CLI has no such
// tool over ACP.
//
// A question (the one shape, what the LOG shows):
//   { id, header, question, kind: 'choice' | 'text' | 'number', options: [{ label, description, preview?, rec? }],
//     multi, other, secret, min?, max?, step?, unit?, placeholder? }
// An answer:
//   { how: 'answered', answers: { <id>: { picked: [label…], text? } }, notes?: { <id>: text } }
//   { how: 'chat', text }    the user wrote in the input box instead of picking
//   { how: 'skipped' }       the card was closed
//   { how: 'aborted' }       STOP, the turn ended, the server stopped
// Events (into the turn): question.request { id, source, model?, title?, questions }
//                         question.resolved { id, how, answers? }   (a secret answer's text is never in it)
// The waiting cards are kept here by "<session id>:<id>", like approvals.js keeps its requests.

export const LIMITS = { questions: 4, options: 4, title: 200, header: 40, question: 1000, label: 200, description: 600, preview: 4000, text: 4000, notes: 2000 };

const cut = (v, n) => String(v == null ? '' : v).slice(0, n);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
// "(Recommended)" (Codex asks the model to write it), "(recommended)", "（おすすめ）"
const REC = /[(（]\s*(recommended|おすすめ|推奨)\s*[)）]/i;
const ID_OK = /^[\w.-]{1,64}$/;

// one option as the model wrote it → { label, description, preview?, rec? } or null
function option(o) {
  if (!o || typeof o !== 'object') return null;
  const label = cut(o.label, LIMITS.label).trim();
  if (!label) return null;
  const out = { label, description: cut(o.description, LIMITS.description) };
  if (typeof o.preview === 'string' && o.preview) out.preview = cut(o.preview, LIMITS.preview);
  if (REC.test(label)) out.rec = true;
  return out;
}

// raw → { title, questions } in the one shape, each question with its key (what the harness wants the answer
// under: Claude Code the question's text as sent, Codex its id), or null when nothing can be asked
//   from: 'claude' | 'codex' | 'agent' | 'mock'
export function cleanQuestions(raw, from) {
  const list = raw && Array.isArray(raw.questions) ? raw.questions : [];
  const questions = [];
  const seen = new Set();
  for (let i = 0; i < list.length && questions.length < LIMITS.questions; i++) {
    const q = list[i];
    if (!q || typeof q !== 'object' || typeof q.question !== 'string' || !q.question.trim()) continue;
    const opts = (Array.isArray(q.options) ? q.options : []).map(option).filter(Boolean);
    const labels = new Set();
    const options = opts.filter((o) => !labels.has(o.label) && labels.add(o.label)).slice(0, LIMITS.options);
    let kind = q.kind === 'text' || q.kind === 'number' ? q.kind : 'choice';
    if (kind === 'choice' && options.length < 2) kind = 'text'; // nothing to pick from: a box to write in
    // (Codex and an ACP elicitation want the answer under the question's own id: its key)
    const byId = from === 'codex' || from === 'elicitation';
    let id = byId && typeof q.id === 'string' && ID_OK.test(q.id) ? q.id : `q${i + 1}`;
    while (seen.has(id)) id = `${id}_`;
    seen.add(id);
    const out = {
      id,
      key: byId ? (typeof q.id === 'string' && q.id ? q.id : id) : q.question,
      header: cut(q.header, LIMITS.header).trim(),
      question: cut(q.question, LIMITS.question).trim(),
      kind,
      options: kind === 'choice' ? options : [],
      multi: kind === 'choice' && (q.multiSelect === true || q.multi === true),
      // Claude Code and our loop always give the "other" box; Codex says so per question; an elicitation's choice takes
      // only its listed values
      other: from === 'codex' || from === 'elicitation' ? q.isOther === true || kind !== 'choice' : true,
      secret: from === 'codex' && q.isSecret === true,
    };
    if (kind === 'number') {
      for (const k of ['min', 'max', 'step']) if (num(q[k]) !== undefined) out[k] = q[k];
      if (num(q.defaultValue) !== undefined) out.value = q.defaultValue;
      if (typeof q.unit === 'string' && q.unit) out.unit = cut(q.unit, 20);
    }
    if (kind === 'text' && typeof q.placeholder === 'string' && q.placeholder) out.placeholder = cut(q.placeholder, 200);
    if (typeof q.description === 'string' && q.description) out.note = cut(q.description, LIMITS.description);
    questions.push(out);
  }
  if (!questions.length) return null;
  const title = raw && typeof raw.title === 'string' ? cut(raw.title, LIMITS.title).trim() : '';
  return { title, questions };
}

// what an event carries: the questions without their keys
export const publicQuestions = (questions) => questions.map(({ key, ...q }) => q); // eslint-disable-line no-unused-vars

// ── checking an answer from the page ────────────────────────────────────
// body: { answers?: { <id>: { picked?: [label], text? } }, notes?: { <id>: text }, chat?: text, skip?: true }
// → { answer } or { error: key, vars }
export function checkAnswer(questions, body = {}) {
  if (!body || typeof body !== 'object') return { error: 'err.question.body' };
  if (body.skip === true) return { answer: { how: 'skipped' } };
  if (typeof body.chat === 'string') {
    const text = body.chat.trim();
    if (!text) return { error: 'err.question.empty' };
    if (text.length > LIMITS.text) return { error: 'err.question.long', vars: { n: LIMITS.text } };
    return { answer: { how: 'chat', text } };
  }
  const byId = new Map(questions.map((q) => [q.id, q]));
  const answers = {};
  const given = body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) ? body.answers : {};
  for (const [id, a] of Object.entries(given)) {
    const q = byId.get(id);
    if (!q) return { error: 'err.question.unknown', vars: { id: cut(id, 64) } };
    if (!a || typeof a !== 'object') return { error: 'err.question.body' };
    const picked = a.picked == null ? [] : a.picked;
    if (!Array.isArray(picked) || picked.some((x) => typeof x !== 'string')) return { error: 'err.question.body' };
    const labels = new Set(q.options.map((o) => o.label));
    const pick = [...new Set(picked)];
    if (pick.some((x) => !labels.has(x))) return { error: 'err.question.option', vars: { q: q.question.slice(0, 80) } };
    if (!q.multi && pick.length > 1) return { error: 'err.question.one', vars: { q: q.question.slice(0, 80) } };
    let text = a.text == null ? '' : a.text;
    if (typeof text !== 'string') return { error: 'err.question.body' };
    text = text.trim();
    if (text.length > LIMITS.text) return { error: 'err.question.long', vars: { n: LIMITS.text } };
    if (text && q.kind === 'choice' && !q.other) return { error: 'err.question.noOther', vars: { q: q.question.slice(0, 80) } };
    if (text && q.kind === 'number') {
      const n = Number(text);
      if (!/^-?\d+(\.\d+)?$/.test(text) || (q.min !== undefined && n < q.min) || (q.max !== undefined && n > q.max)) return { error: 'err.question.number', vars: { q: q.question.slice(0, 80) } };
    }
    if (!pick.length && !text) continue;
    answers[id] = { picked: pick, ...(text ? { text } : {}) };
  }
  const notes = {};
  if (body.notes && typeof body.notes === 'object' && !Array.isArray(body.notes)) {
    for (const [id, n] of Object.entries(body.notes)) {
      if (!byId.has(id) || typeof n !== 'string' || !n.trim()) continue;
      notes[id] = n.trim().slice(0, LIMITS.notes);
    }
  }
  return { answer: { how: 'answered', answers, ...(Object.keys(notes).length ? { notes } : {}) } };
}

// ── the answer in each harness's shape ──────────────────────────────────
const oneText = (q, a) => {
  const parts = [...(a.picked || []), ...(a.text ? [a.text] : [])];
  return q.multi ? parts : parts.join(', ');
};

// Claude Code: the updatedInput of the allow answer. Only the fields it showed (title, questions, metadata) go
// back as they came, plus answers / annotations / response (the CLI refuses anything else, and any change to what
// it showed). → null for an aborted card (the caller denies)
export function claudeInput(input, questions, answer) {
  if (!answer || answer.how === 'aborted') return null;
  const shown = {};
  for (const k of ['title', 'questions', 'metadata']) if (input && Object.hasOwn(input, k)) shown[k] = input[k];
  const answers = {};
  const annotations = {};
  if (answer.how === 'answered') {
    for (const q of questions) {
      const a = answer.answers && answer.answers[q.id];
      if (a) answers[q.key] = oneText(q, a);
      const n = answer.notes && answer.notes[q.id];
      if (n) annotations[q.key] = { notes: n };
    }
  }
  return {
    ...shown,
    answers,
    ...(Object.keys(annotations).length ? { annotations } : {}),
    ...(answer.how === 'chat' ? { response: answer.text } : {}),
  };
}

// Codex: the result of item/tool/requestUserInput
export function codexAnswers(questions, answer) {
  const out = {};
  if (answer && answer.how === 'answered') {
    for (const q of questions) {
      const a = answer.answers && answer.answers[q.id];
      if (a) out[q.key] = { answers: [...(a.picked || []), ...(a.text ? [a.text] : [])] };
    }
  } else if (answer && answer.how === 'chat' && questions.length) out[questions[0].key] = { answers: [answer.text] };
  return { answers: out };
}

// ── an ACP elicitation (elicitation/create: Antigravity's ask_question) ──
// params.requestedSchema.properties, in their order, become the questions (at most LIMITS.questions):
//   a choice   type string with oneOf [{ const, title }] or enum (+ enumNames); type array with items.anyOf / items.enum
//              (several may be picked; minItems / maxItems kept for the check); type boolean (Yes / No)
//   a number   type number / integer (minimum, maximum)
//   a text     type string with no choices
// A choice with more than LIMITS.options values is a text box that lists them (the typed text is matched to one).
// The question's words: its description, else its title; its title is the header when both are there.
// → { title, questions, kinds: Map(key → { type, values: Map(label → value), list?: [values] }) } or null
export function elicitationQuestions(params) {
  const p = params && typeof params === 'object' ? params : {};
  const schema = p.requestedSchema && typeof p.requestedSchema === 'object' ? p.requestedSchema : p.schema && typeof p.schema === 'object' ? p.schema : null;
  const props = schema && schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties) ? schema.properties : null;
  if (!props) return null;
  const raw = [];
  const kinds = new Map();
  const choicesOf = (prop) => {
    if (Array.isArray(prop.oneOf)) return prop.oneOf.filter((o) => o && o.const != null).map((o) => ({ value: o.const, label: String(o.title || o.const) }));
    if (Array.isArray(prop.enum)) return prop.enum.map((v, i) => ({ value: v, label: String((Array.isArray(prop.enumNames) && prop.enumNames[i]) || v) }));
    return null;
  };
  for (const [name, prop] of Object.entries(props)) {
    if (!prop || typeof prop !== 'object' || raw.length >= LIMITS.questions) continue;
    const words = String(prop.description || prop.title || name).trim();
    const header = prop.description && prop.title ? String(prop.title) : '';
    let choices = null;
    let multi = false;
    if (prop.type === 'array') {
      choices = choicesOf({ ...(prop.items || {}), oneOf: prop.items && prop.items.anyOf });
      multi = true;
    } else if (prop.type === 'boolean') choices = [{ value: true, label: 'Yes' }, { value: false, label: 'No' }];
    else choices = choicesOf(prop);
    const values = new Map((choices || []).map((c) => [c.label, c.value]));
    if (choices && choices.length >= 2 && choices.length <= LIMITS.options) {
      raw.push({ id: name, question: words, header, options: choices.map((c) => ({ label: c.label })), multiSelect: multi });
      kinds.set(name, { type: prop.type === 'array' ? 'array' : prop.type === 'boolean' ? 'boolean' : 'choice', values });
    } else if (choices && choices.length > LIMITS.options) {
      raw.push({ id: name, question: words, header, kind: 'text', description: `One of: ${choices.map((c) => c.label).join(', ')}${multi ? ' (several: separate them with commas)' : ''}`.slice(0, LIMITS.description) });
      kinds.set(name, { type: multi ? 'array' : 'choice', values, list: choices });
    } else if (prop.type === 'number' || prop.type === 'integer') {
      raw.push({ id: name, question: words, header, kind: 'number', ...(num(prop.minimum) !== undefined ? { min: prop.minimum } : {}), ...(num(prop.maximum) !== undefined ? { max: prop.maximum } : {}), ...(prop.type === 'integer' ? { step: 1 } : {}) });
      kinds.set(name, { type: prop.type, values });
    } else {
      raw.push({ id: name, question: words, header, kind: 'text' });
      kinds.set(name, { type: 'string', values });
    }
  }
  const cleaned = cleanQuestions({ title: typeof p.message === 'string' ? p.message : '', questions: raw }, 'elicitation');
  return cleaned ? { ...cleaned, kinds } : null;
}

// the card's answer → elicitation/create's result. accept: each answered question's value under its name; a text
// typed for a long list is matched to a value (title or value, case does not count; unmatched: the text as it is).
// chat (the user wrote in the input box): the first text question takes it, else decline (server/harness/acp.js then
// tells the running turn the words, when the agent takes words mid-turn). skipped: decline. aborted: cancel
export function elicitationResult(asked, answer) {
  if (!answer || answer.how === 'aborted') return { action: 'cancel' };
  if (answer.how === 'skipped') return { action: 'decline' };
  const { questions, kinds } = asked;
  if (answer.how === 'chat') {
    const textQ = questions.find((q) => q.kind === 'text' && !(kinds.get(q.key) || {}).list);
    return textQ ? { action: 'accept', content: { [textQ.key]: answer.text } } : { action: 'decline' };
  }
  const content = {};
  const match = (k, text) => {
    const t = String(text).trim().toLowerCase();
    const hit = (k.list || []).find((c) => c.label.toLowerCase() === t || String(c.value).toLowerCase() === t);
    return hit ? hit.value : String(text).trim();
  };
  for (const q of questions) {
    const a = answer.answers && answer.answers[q.id];
    if (!a) continue;
    const k = kinds.get(q.key) || { type: 'string', values: new Map() };
    const picked = (a.picked || []).map((l) => (k.values.has(l) ? k.values.get(l) : l));
    if (k.type === 'array') content[q.key] = k.list ? String(a.text || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => match(k, s)) : picked;
    else if (k.type === 'boolean') content[q.key] = picked[0] === true;
    else if (k.type === 'number' || k.type === 'integer') {
      const n = Number(a.text);
      if (Number.isFinite(n)) content[q.key] = n;
    } else if (k.type === 'choice') content[q.key] = k.list ? match(k, a.text || '') : picked[0];
    else if (a.text) content[q.key] = a.text;
  }
  return { action: 'accept', content };
}

// our loop's ask_user: the tool result's text
export function answerText(questions, answer) {
  if (!answer || answer.how === 'aborted') return 'The questions were cancelled (the turn was stopped).';
  if (answer.how === 'skipped') return 'The user closed the questions without answering. Decide yourself, or ask in your reply.';
  if (answer.how === 'chat') return `The user replied in the chat instead of picking an option: ${answer.text}`;
  const lines = questions.map((q) => {
    const a = answer.answers && answer.answers[q.id];
    const n = answer.notes && answer.notes[q.id];
    const t = a ? [...(a.picked || []), ...(a.text ? [a.text] : [])].join(', ') : '';
    return `"${q.question}" = ${t ? `"${t}"` : '(no answer)'}${n ? ` (notes: ${n})` : ''}`;
  });
  return `The user answered: ${lines.join('; ')}`;
}

// ── our loop's tool ─────────────────────────────────────────────────────
export const ASK_USER_DEF = {
  type: 'function',
  function: {
    name: 'ask_user',
    description:
      'Ask the user 1–4 short questions with 2–4 choices each, shown as a card they answer by tapping. Use it when the user has to decide between real options (which approach, which file, go or stop). Put the option you recommend first and add "(Recommended)" to its label. Do not add an "Other" option: the card always has a box to write something else. The tool waits for the answer.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Optional one-line heading above the questions.' },
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: 'The whole question, ending with a question mark.' },
              header: { type: 'string', description: 'A very short label for the question (12 characters or fewer).' },
              options: {
                type: 'array',
                minItems: 2,
                maxItems: 4,
                items: { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } }, required: ['label'] },
              },
              multiSelect: { type: 'boolean', description: 'True when more than one option may be picked.' },
            },
            required: ['question', 'options'],
          },
        },
      },
      required: ['questions'],
    },
  },
};

// config.ask → the extra tool of our loop (server/agent.js): it runs without an approval, like the Swarm's moves
export function askUserTool(ask) {
  return {
    def: ASK_USER_DEF,
    run: async (args, ctx = {}) => {
      const q = cleanQuestions(args, 'agent');
      if (!q) return { ok: false, summary: 'no question', output: 'ask_user needs at least one question with a text.' };
      const answer = await ask({ id: ctx.id || `ask-${Date.now().toString(36)}`, source: 'agent', title: q.title, questions: q.questions, signal: ctx.signal || null });
      const ok = !!answer && answer.how !== 'aborted';
      return { ok, summary: ok ? answer.how : 'cancelled', output: answerText(q.questions, answer) };
    },
  };
}

// ── the waiting cards ───────────────────────────────────────────────────
const pending = new Map(); // "<scope>:<id>" → { scope, id, questions, resolve, at }

// a secret answer's text never leaves here: the event and the record get this instead
const HIDDEN = '(hidden)';
function publicAnswers(questions, answer) {
  if (!answer || answer.how !== 'answered') return undefined;
  const out = {};
  const secret = new Set(questions.filter((q) => q.secret).map((q) => q.id));
  for (const [id, a] of Object.entries(answer.answers || {})) out[id] = { picked: a.picked || [], ...(a.text ? { text: secret.has(id) ? HIDDEN : a.text.slice(0, LIMITS.text) } : {}) };
  return out;
}

// → the answer (never rejects). emit: the turn's events; signal: the turn's (an abort answers 'aborted')
export function askUser({ scope, id, source, model = null, title = '', questions, isBlocking, emit, signal = null }) {
  let key = `${scope}:${id}`;
  while (pending.has(key)) key = `${key}_`;
  return new Promise((resolve) => {
    let over = false;
    const finish = (answer) => {
      if (over) return;
      over = true;
      pending.delete(key);
      if (signal) signal.removeEventListener('abort', onAbort);
      const pub = publicAnswers(questions, answer);
      emit({ type: 'question.resolved', id: key, how: answer.how, ...(pub ? { answers: pub } : {}), ...(answer.how === 'chat' ? { text: answer.text.slice(0, LIMITS.text) } : {}) });
      resolve(answer);
    };
    const onAbort = () => finish({ how: 'aborted' });
    pending.set(key, { scope, id: key, source, questions, finish, at: Date.now(), first: questions[0].question });
    emit({ type: 'question.request', id: key, source, ...(isBlocking === false ? { isBlocking: false } : {}), ...(model ? { model } : {}), ...(title ? { title } : {}), questions: publicQuestions(questions) });
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

// POST /api/sessions/:id/question → { ok: true } or { status, error, vars }
export function answerQuestion(scope, key, body) {
  const p = pending.get(String(key || ''));
  if (!p || p.scope !== scope) return { status: 404, error: 'err.question.gone' };
  const r = checkAnswer(p.questions, body);
  if (r.error) return { status: 400, error: r.error, vars: r.vars || {} };
  if (p.source === 'codex' && r.answer.how === 'answered' && !Object.keys(r.answer.answers).length) return { status: 400, error: 'err.question.empty' };
  p.finish(r.answer);
  return { ok: true, how: r.answer.how };
}

// the cards a session waits on, oldest first: { id, target, at }
export function pendingQuestions(scope) {
  return [...pending.values()].filter((p) => p.scope === scope).sort((a, b) => a.at - b.at).map((p) => ({ id: p.id, target: p.first, at: p.at }));
}

// the session is gone: its cards end as aborted
export function forgetQuestions(scope) {
  for (const p of [...pending.values()]) if (p.scope === scope) p.finish({ how: 'aborted' });
}
