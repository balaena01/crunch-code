// Structured JSON from any model (planner, specify, reviewer, the backstage model):
//   openai       our chat loop without tools + response_format json_object (retried without it on 400/422)
//   Claude Code  --json-schema with the write tools disallowed; any approval it still asks for is
//                answered by mode 'read' (AUTO DODGE), so nothing is written
//   Codex        outputSchema on turn/start
//   mock         mockplay.js writes the JSON as text, so the tests go through the real parse path
// noTools (the backstage model, server/backstage.js): a harness gets no tools at all (Claude Code --tools "",
// Codex without its shell tool), not only no write tools.
// Then: extractJson → a small schema check → one repair round → null (the caller falls back).

import { runCompletion } from '../agent.js';
import { mockStructured } from './mockplay.js';

// Claude Code tools that change files or run commands: a planner / reviewer never needs them
export const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'];

// the first JSON object (or array) in a model's reply: plain JSON, a ```json fence, or JSON
// inside prose; strings are respected while matching braces. undefined when there is none.
export function extractJson(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    /* not plain JSON */
  }
  for (const m of s.matchAll(/```(?:json|JSON)?\s*\n?([\s\S]*?)```/g)) {
    try {
      return JSON.parse(m[1].trim());
    } catch {
      /* try the next fence */
    }
  }
  for (let start = 0; start < s.length; start++) {
    const c = s[start];
    if (c !== '{' && c !== '[') continue;
    const end = matchEnd(s, start);
    if (end < 0) continue;
    try {
      return JSON.parse(s.slice(start, end + 1));
    } catch {
      /* keep scanning */
    }
  }
  return undefined;
}

function matchEnd(s, start) {
  const stack = [];
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') {
      if (stack.pop() !== c) return -1;
      if (!stack.length) return i;
    }
  }
  return -1;
}

// a small JSON-schema subset: type, properties, required, items, enum, minItems, maxItems
export function validate(schema, value, at = '$') {
  const errors = [];
  if (!schema) return errors;
  const typeOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : Number.isInteger(v) ? 'integer' : typeof v);
  const types = schema.type ? [].concat(schema.type) : null;
  if (types) {
    const t = typeOf(value);
    const ok = types.some((x) => x === t || (x === 'number' && t === 'integer'));
    if (!ok) return [`${at}: expected ${types.join('|')}, got ${t}`];
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: must be one of ${schema.enum.join(', ')}`);
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) errors.push(`${at}: needs at least ${schema.minItems} item(s)`);
    if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${at}: at most ${schema.maxItems} item(s)`);
    if (schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${at}[${i}]`)));
  } else if (value && typeof value === 'object') {
    for (const k of schema.required || []) if (value[k] === undefined) errors.push(`${at}.${k}: missing`);
    for (const [k, sub] of Object.entries(schema.properties || {})) if (value[k] !== undefined) errors.push(...validate(sub, value[k], `${at}.${k}`));
  }
  return errors.slice(0, 12);
}

function parse(text, schema) {
  const value = extractJson(text);
  if (value === undefined) return { value: null, errors: ['no JSON object found in the reply'] };
  const errors = validate(schema, value);
  return errors.length ? { value: null, errors } : { value, errors: [] };
}

function repairPrompt(prompt, bad, errors, schema) {
  return [
    prompt,
    '',
    '## Your previous answer could not be used',
    ...errors.map((e) => `- ${e}`),
    '',
    'Previous answer (start):',
    String(bad || '').slice(0, 1500),
    '',
    `Answer again with only one JSON object that matches this JSON schema. No prose, no code fences:\n${JSON.stringify(schema)}`,
  ].join('\n');
}

// one model call → the reply text. emit gets every event of the call (it is a transcript, never
// the session stream); approve answers whatever a harness asks.
// resume / onSession: a harness continues a conversation it has (the session's own agent planning a RAID) and
// tells its id afterwards; history: earlier messages of our own loop, put before the prompt (as text)
async function complete({ deps, model, effort, purpose, system, prompt, schema, signal, workspace, emit, approve, round, mockInput, replyLang, noTools = false, singleAttempt = false, resume = null, onSession = null, history = null }) {
  if (model.provider === 'mock') return mockStructured({ purpose, input: mockInput, round, signal, emit, replyLang });
  if (model.provider === 'harness') {
    let text = '';
    let failed = '';
    const collect = (ev) => {
      if (ev.type === 'turn.end') text = String((ev.messages && ev.messages[0] && ev.messages[0].content) || '');
      else if (ev.type === 'error') failed = ev.message;
      emit(ev);
    };
    await deps.harnesses.runTurn(model.harness, {
      messages: [{ role: 'user', content: prompt }],
      emit: collect,
      signal,
      approve,
      workspace,
      model: model.model,
      effort,
      appendSystemPrompt: system,
      // (a function: the newest id, so the repair round continues the conversation the first round left)
      resume: (typeof resume === 'function' ? resume() : resume) || null,
      onSession: typeof onSession === 'function' ? onSession : () => {},
      // the CLI stays in its asking mode; every question it asks is answered 'read' (refused)
      permission: 'ask',
      jsonSchema: schema,
      disallowedTools: WRITE_TOOLS,
      ...(noTools ? { noTools: true } : {}),
    });
    if (!text && failed) throw new Error(failed);
    return text;
  }
  // (a CrunchServer partner: its relay, server/crunch-server/host.js resolve)
  const config = { apiKey: model.apiKey, baseURL: model.baseURL, model: model.model, vision: false, effort, ...(model.relay ? { relay: model.relay } : {}) };
  const messages = [{ role: 'system', content: system }, ...(Array.isArray(history) ? history : []), { role: 'user', content: prompt }];
  const onDelta = (kind, t) => emit({ type: kind === 'thinking' ? 'thinking.delta' : 'text.delta', text: t });
  emit({ type: 'turn.start' });
  let r;
  try {
    r = await runCompletion({ config, messages, signal, json: !singleAttempt, onDelta });
  } catch (err) {
    // some OpenAI-compatible endpoints refuse response_format: ask again without it
    if (singleAttempt || !/HTTP (400|422)/.test(String(err && err.message))) throw err;
    r = await runCompletion({ config, messages, signal, json: false, onDelta });
  }
  if (r.usage) emit({ type: 'usage', prompt: r.usage.prompt_tokens || 0, completion: r.usage.completion_tokens || 0, cacheHit: null });
  emit({ type: 'turn.end', messages: [{ role: 'assistant', content: r.content }] });
  return r.content;
}

// → { value, source:'model'|'repair', errors } — value is null when both rounds failed
export async function askJson(opts) {
  const { schema, prompt } = opts;
  // a harness that may not do Crunch Code's own jobs (CAPS.helper false, server/harness/acp-agents.js; no agent says
  // so now — Antigravity was until 2026-12-04): never asked for JSON here (the backstage model, the forge, a RAID's
  // planner and reviewer)
  const m = opts.model || {};
  const caps = m.provider === 'harness' && opts.deps && opts.deps.harnesses && typeof opts.deps.harnesses.caps === 'function' ? opts.deps.harnesses.caps(m.harness) : null;
  if (caps && caps.helper === false) throw Object.assign(new Error(`${m.providerLabel || m.harness} is not used for Crunch Code's own jobs`), { key: 'err.helperModel', vars: { model: m.providerLabel || m.harness } });
  const first = await complete({ ...opts, round: 0 });
  let p = parse(first, schema);
  if (p.value) return { value: p.value, source: 'model', errors: [] };
  if (opts.singleAttempt || opts.signal?.aborted) return { value: null, source: 'fallback', errors: p.errors };
  const second = await complete({ ...opts, prompt: repairPrompt(prompt, first, p.errors, schema), round: 1 });
  p = parse(second, schema);
  if (p.value) return { value: p.value, source: 'repair', errors: [] };
  return { value: null, source: 'fallback', errors: p.errors };
}
