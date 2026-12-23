// Structured JSON from any model (backstage jobs, equipment forge/smith, Swarm verification, LAB refuter):
//   openai       our chat loop without tools + response_format json_object (retried without it on 400/422)
//   Claude Code  --json-schema with the write tools disallowed; any approval it still asks for is
//                answered by mode 'read' (AUTO DODGE), so nothing is written
//   Codex        outputSchema on turn/start
//   mock         in-process mockStructured writes the JSON as text, so the tests go through the real parse path
// noTools (the backstage model, server/backstage.js): a harness gets no tools at all (Claude Code --tools "",
// Codex without its shell tool), not only no write tools.
// Then: extractJson → a small schema check → one repair round → null (the caller falls back).

import { runCompletion } from '../agent.js';
import { envOf } from '../env.js';
import { estimateTokens } from '../tokens.js';

const MOCK_SPEED = Math.max(0.1, Number(envOf('MOCK_SPEED')) || 1);

function mockSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('aborted'));
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms / MOCK_SPEED);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

// the backstage model's prohibition suggestions (server/rules-suggest.js): fixed ones whose quotes the tests write
// into AGENTS.md. Marks in the files' text: [suggest:badjson] broken JSON both rounds, [suggest:slow] a long wait
// (the "stop" button), [suggest:new] a fourth one, [suggest:none] none at all
export const MOCK_SUGGESTIONS = [
  { text: 'git add -A を使わない。ファイルを1つずつ指定する', commands: ['git add -A', 'git commit -a'], paths: [], reads: false, hits: ['$ git add --all'], misses: ['$ git add src/a.js'], source: { file: 'AGENTS.md', quote: 'git add -A を使わない。ファイルを1つずつ指定する。' } },
  { text: '.env を書き換えない', commands: [], paths: ['.env'], reads: false, hits: ['.env', 'config/.env'], misses: ['.envrc'], source: { file: 'AGENTS.md', quote: '.env を書き換えない。' } },
  { text: 'コミットとプッシュは、頼まれたときだけ', commands: [], paths: [], reads: false, hits: [], misses: [], source: { file: 'AGENTS.md', quote: 'コミットとプッシュは、頼まれたときだけ。' } },
];
export const MOCK_SUGGESTION_NEW = { text: 'dist を rm -rf で消さない', commands: ['rm -rf dist'], paths: [], reads: false, hits: ['$ rm -rf dist'], misses: ['$ rm dist/a.js'], source: { file: 'AGENTS.md', quote: 'dist を rm -rf で消さない。' } };

// the mock structured answer as text, streamed like a small turn (for non-RAID features: Swarm goal check,
// backstage jobs, equipment forge/find)
async function mockStructured({ purpose, input = {}, round = 0, signal, emit = () => {} }) {
  emit({ type: 'turn.start' });
  emit({ type: 'thinking.delta', text: purpose === 'prohibit-suggest' ? 'Read the instruction files for things not to do.' : 'Answer with JSON.' });
  await mockSleep(300, signal);
  let value = {};
  if (purpose === 'swarmGoal') {
    const ja = input.lang === 'ja';
    const partial = /\[goal-partial\]/.test(input.goal);
    const evidence = ja
      ? ['共有ブランチの差分に goal-result.txt がある。', 'goal-result.txt に complete の記録がある。', partial ? '検査結果を独立して確認できる出力がない。' : 'goal-result.txt に output checked の記録がある。']
      : ['The shared diff adds goal-result.txt.', 'goal-result.txt contains “complete”.', partial ? 'There is no independent check output.' : 'goal-result.txt records “output checked”.'];
    value = /\[goal-unchecked\]/.test(input.goal) ? {} : { results: input.criteria.map((_, i) => ({ verdict: partial ? ['met', 'unknown', 'unmet'][i] : 'met', evidence: evidence[i] })) };
  } else if (purpose === 'prohibit-suggest') {
    const files = String(input.text || '');
    if (/\[suggest:slow\]/.test(files)) await mockSleep(8000, signal);
    if (/\[suggest:badjson\]/.test(files)) {
      const bad = round === 0 ? 'Here are the candidates: {"candidates": [ {"text": "git add -A", ' : 'Sorry, I could not finish.';
      emit({ type: 'text.delta', text: bad });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: bad }] });
      return bad;
    }
    value = { candidates: /\[suggest:none\]/.test(files) ? [] : [...MOCK_SUGGESTIONS, ...(/\[suggest:new\]/.test(files) ? [MOCK_SUGGESTION_NEW] : [])], notes: 'mock' };
  } else if (purpose === 'skill-suggest') {
    const text = String(input.text || '');
    if (/\[skill-suggest:badjson\]/.test(text)) {
      const bad = round === 0 ? '{"candidates": [ {"name": ' : 'no idea';
      emit({ type: 'text.delta', text: bad });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: bad }] });
      return bad;
    }
    const en = input.lang === 'en';
    const out = [];
    const script = /^script <scratch>\/([^\s]+) \(run by ([c\d, ]+);/m.exec(text);
    const repeat = /^repeat: "([^"]+)" ×(\d+)/m.exec(text);
    if (script) {
      const base = script[1];
      const w = new RegExp(`^(w\\d+) \\w+  <scratch>/${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm').exec(text);
      const name = base.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'scratch-script';
      out.push({ name, title: en ? `(mock) Run ${base} as a fixed tool` : `（モック）${base} を決まった道具にする`, why: en ? 'A script was written in the scratch folder and run.' : 'スクラッチにスクリプトを書いて動かしていた', steps: en ? ['Write the script once in the skill', 'Run it with the same options'] : ['スクリプトをスキルに1回だけ書く', '同じオプションで動かす'], script: `node ${base}`, evidence: [...(w ? [w[1]] : []), ...script[2].split(',').map((x) => x.trim())], place: 'repo', improves: '' });
    } else if (repeat) {
      const line = text.split('\n').find((l) => /^c\d+ /.test(l) && l.includes(`$ ${repeat[1]}`));
      const id = line ? line.split(' ')[0] : 'c1';
      const name = repeat[1].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'repeated-command';
      out.push({ name, title: en ? `(mock) Run ${repeat[1]} the same way each time` : `（モック）${repeat[1]} を毎回同じ形で動かす`, why: en ? `It ran ${repeat[2]} times in this turn.` : `このターンで ${repeat[2]} 回動かしていた`, steps: en ? ['Run it', 'Read the result'] : ['動かす', '結果を読む'], script: '', evidence: [id], place: 'repo', improves: '' });
    }
    if (out.length && /\[skill-suggest:two\]/.test(text)) out.push({ ...out[0], name: `${out[0].name}-again` });
    value = { candidates: /\[skill-suggest:none\]/.test(text) ? [] : out, notes: 'mock' };
  } else if (purpose === 'boss-line') {
    const cmd = String(input.command || '');
    if (/\[bossline:slow\]/.test(cmd)) await mockSleep(8000, signal);
    if (/\[bossline:bad\]/.test(cmd)) {
      const bad = round === 0 ? '{"line": ' : 'no idea';
      emit({ type: 'text.delta', text: bad });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: bad }] });
      return bad;
    }
    const head = cmd.trim().split(/\s+/)[0] || '?';
    value = { line: input.lang === 'en' ? `(mock) Runs ${head}; it changes nothing outside the work folder.` : `（モック）${head} を動かします。作業フォルダの外は変えません。` };
  } else if (purpose === 'equip-forge') {
    const broken = /\[broken\]/.test(String(input.want || '')) && !input.fix;
    value = {
      id: 'dice',
      name: 'Dice',
      description: 'Roll dice (mock).',
      env: ['DICE_TOKEN'],
      tools: [
        { name: 'roll', description: 'Roll a die with the given number of sides.', inputSchema: { type: 'object', properties: { sides: { type: 'integer' } } }, readOnly: true, code: broken ? 'return (;' : "const n = Math.max(2, Math.min(100, Number(args.sides) || 6));\nreturn 'rolled ' + (1 + Math.floor(Math.random() * n)) + ' of ' + n;" },
        { name: 'token_state', description: 'Say whether DICE_TOKEN is set.', inputSchema: { type: 'object' }, readOnly: true, code: "return env.DICE_TOKEN ? 'token set' : 'no token';" },
      ],
      tests: [
        { tool: 'roll', args: { sides: 6 }, expect: 'of 6' },
        { tool: 'token_state', args: {} },
      ],
      notes: 'mock',
    };
  } else if (purpose === 'equip-find') {
    value = {
      servers: [
        { name: 'Everything', description: 'The MCP test server with every kind of tool (mock).', config: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-everything'], env: { EXAMPLE_TOKEN: 'mock-value-that-must-go' } }, source: 'https://github.com/modelcontextprotocol/servers', notes: 'mock' },
        { name: 'Hosted', description: 'A hosted server (mock).', config: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer mock-token-that-must-go' } }, source: 'https://mcp.example.com/docs', notes: '' },
        { name: 'Plain', description: 'A server over plain http on another machine (mock).', config: { type: 'http', url: 'http://mcp.example.com/mcp' }, source: 'javascript:alert(1)', notes: '' },
      ],
      notes: `mock answer for "${String(input.query || '').slice(0, 60)}"`,
    };
  }
  // prose around a fenced block: extractJson has to find it
  const text = `Here you go.\n\n\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\`\n`;
  emit({ type: 'text.delta', text });
  emit({ type: 'usage', prompt: 900, completion: estimateTokens(text), cacheHit: 0 });
  emit({ type: 'turn.end', messages: [{ role: 'assistant', content: text }] });
  return text;
}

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

// Strict output schemas can encode omitted optional fields as null.
function stripOptionalNulls(schema, value) {
  if (!value || typeof value !== 'object' || !schema) return;
  if (Array.isArray(value)) {
    if (schema.items && typeof schema.items === 'object') {
      for (const item of value) stripOptionalNulls(schema.items, item);
    }
    return;
  }
  if (!schema.properties || typeof schema.properties !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
  const req = new Set(schema.required || []);
  for (const [k, sub] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(value, k)) continue;
    if (value[k] === null) {
      const allowsNull = [].concat(sub?.type || []).includes('null') ||
        (Array.isArray(sub?.anyOf) && sub.anyOf.some(x => x && [].concat(x.type || []).includes('null')));
      if (!req.has(k) && !allowsNull) delete value[k];
    } else if (value[k] !== undefined) {
      stripOptionalNulls(sub, value[k]);
    }
  }
}

function parse(text, schema) {
  const value = extractJson(text);
  if (value === undefined) return { value: null, errors: ['no JSON object found in the reply'] };
  stripOptionalNulls(schema, value);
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
  const config = { apiKey: model.apiKey, baseURL: model.baseURL, model: model.model, vision: false, effort };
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
