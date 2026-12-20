// CRUNCH: a conversation made shorter before it outgrows the model's context window.
//
// Our own loop (server/agent.js, Cruncher) checks before every request of a turn. When what it sends is over CRUNCH_AT
// (75 %) of the model's context limit (contextLimit), or the endpoint refused a request as too long (once per step):
//   1. old turns → one summary. Every turn before the current one is summarized, except the last KEEP_TURNS (2), which
//      stay as they are while they fit under KEEP_SHARE (50 %) of the limit. A turn starts at a user message that is
//      not a reminder, so a tool call and its result are never apart. The latest reminder of each kind (AGENTS.md, the
//      prohibitions, date and branch, skills, equipment, GameMaster's rules) stays in front of the summary.
//   2. still over: the older tool results are shortened in what is sent (the last KEEP_STEPS steps stay whole). The
//      session keeps them whole; the next turn's CRUNCH summarizes them.
// /compact typed in a session of our own loop does the same at once, for every turn (sessions.js, crunchSession).
// The summary is written by the backstage model (server/backstage.js) when it is a model of our own loop on the same
// endpoint as the session's model (the conversation goes nowhere it did not go already), else by the session's model.
// A failure changes nothing: a warning line, and the turn goes on with the conversation as it was.
// The LOG keeps every turn (s.turns): only s.messages, what the model reads, gets shorter. The summarized messages are
// not kept anywhere else.
//
// Every CRUNCH is one 'context' event with a crunch field, the same shape for our loop and for the harnesses that
// compact their own conversation (Claude Code, Codex, Grok Build: server/harness/), so the LOG draws one line:
//   { type: 'context', crunch: { id, phase, by?, trigger?, before?, after?, limit?, turns?, tools?, chars?, ms?,
//     summary?, reason?, replace? } }
//   phase: 'start' (working) · 'progress' (chars of the summary so far) · 'done' · 'failed' · 'full' (over the limit
//   with nothing left to shorten) · 'none' (/compact with nothing to summarize)
//   by: the harness's name ('Claude Code', 'Codex', 'Grok Build'); absent for our own loop
//   replace: { n, messages } — our loop only: the first n messages of the session become these (sessions.js applies it
//   and drops it from the event)

import http from 'node:http';
import https from 'node:https';
import { isLoopbackBindHost } from './security.js';
import { envOf } from './env.js';
import { messageTokens, contentText } from './tokens.js';
import { reminder } from './prompt.js';

export const CRUNCH_AT = 0.75;
export const KEEP_SHARE = 0.5;
export const KEEP_TURNS = 2;
export const KEEP_STEPS = 2;
export const DEFAULT_LIMIT = 128000;
const SUMMARY_TOKENS = 1500; // room kept for the summary when choosing the turns to keep
const SUMMARY_MAX = 12000; // characters of a summary that go into the conversation
const SHOWN_MAX = 4000; // characters of it the LOG keeps
const SHORT_MIN = 800; // a tool result shorter than this is left as it is
const SHORT_HEAD = 300;
const SHORT_MARK = '[CRUNCH:';
const LOOKUP_MS = 3000;
const PROGRESS_MS = 1000;

const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};
const sum = (list) => list.reduce((a, m) => a + messageTokens(m), 0);

// ── the event ───────────────────────────────────────────────────────────
// a harness's CRUNCH (or ours): only the fields that are known
export function crunchEvent(fields) {
  const c = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (v == null || v === '') continue;
    if (['before', 'after', 'limit', 'turns', 'tools', 'chars', 'ms'].includes(k)) {
      const n = Math.round(Number(v));
      if (Number.isFinite(n) && n >= 0) c[k] = n;
    } else if (k === 'trigger') c[k] = v === 'manual' ? 'manual' : 'auto';
    else if (k === 'reason') c[k] = short(v, 200);
    else c[k] = v;
  }
  return { type: 'context', crunch: c };
}

// ── the context limit ───────────────────────────────────────────────────
// CRUNCH_CONTEXT_LIMIT (tokens) wins for every model of our own loop. Then the model's own "context" in the
// provider settings (config.json: providers.<id>.models[].context; server/settings.js cleanModel). Else, by endpoint:
//   Ollama (port 11434, or "ollama" in the host): GET /api/ps → context_length, the length the loaded model runs with
//     (Ollama cuts what is longer without a word; its OpenAI-compatible endpoint, which we use, cannot set num_ctx, so
//     the limit is what Ollama actually uses). Not loaded yet: POST /api/show → "num_ctx" in its parameters; neither:
//     unknown (null) until the next step, when the model is loaded. Kept 60 s.
//   ollama.com: POST /api/show → model_info "<arch>.context_length" (its key goes to its own host only)
//   OpenRouter: GET <base>/models (no key) → the model's context_length. Kept 6 h
//   DeepSeek: 128 000
//   anything else: DEFAULT_LIMIT, and a refusal as too long lowers it (learnLimit)
const limits = new Map(); // endpoint|model → { tokens, source, until }
let openRouter = null; // { until, map: id → tokens }

const endpointOf = (u) => String(u || '').replace(/\/+$/, '').toLowerCase();
const keyOf = (c) => `${endpointOf(c.baseURL)}|${c.model}`;

function request(url, { method = 'GET', body = null, headers = {}, timeout = LOOKUP_MS } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (err) {
      reject(err);
      return;
    }
    const lib = u.protocol === 'http:' ? http : https;
    const data = body == null ? null : JSON.stringify(body);
    const req = lib.request(u, { method, headers: { Accept: 'application/json', ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers }, timeout }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        if (buf.length < 8e6) buf += c;
      });
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}`));
        try {
          resolve(JSON.parse(buf));
        } catch (err) {
          reject(err);
        }
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const ollamaName = (n) => (String(n || '').includes(':') ? String(n) : `${n}:latest`);
export function allowedOllamaUrl(url) {
  return url.protocol === 'https:' || (url.protocol === 'http:' &&
    (isLoopbackBindHost(url.hostname) || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname)));
}

async function ollamaLimit(c, root, cloud) {
  if (!allowedOllamaUrl(new URL(root))) return null;
  const auth = cloud && c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {};
  if (!cloud) {
    try {
      const ps = await request(`${root}/api/ps`);
      const m = (Array.isArray(ps && ps.models) ? ps.models : []).find((x) => x && (ollamaName(x.name) === ollamaName(c.model) || ollamaName(x.model) === ollamaName(c.model)));
      if (m && Number(m.context_length) > 0) return { tokens: Number(m.context_length), source: 'ollama', ttl: 60e3 };
    } catch {
      /* an older Ollama: /api/show below */
    }
  }
  const show = await request(`${root}/api/show`, { method: 'POST', body: { model: c.model }, headers: auth });
  const nc = /(^|\n)\s*num_ctx\s+(\d+)/.exec(String((show && show.parameters) || ''));
  if (nc && Number(nc[2]) > 0) return { tokens: Number(nc[2]), source: 'ollama-num_ctx', ttl: 60e3 };
  if (cloud) {
    const info = (show && show.model_info) || {};
    const k = Object.keys(info).find((x) => /\.context_length$/.test(x));
    if (k && Number(info[k]) > 0) return { tokens: Number(info[k]), source: 'ollama-cloud', ttl: 6 * 3600e3 };
    return null;
  }
  // not loaded, no num_ctx: Ollama picks the length when it loads the model
  return { tokens: null, source: 'ollama-unloaded', ttl: 0 };
}

async function openRouterLimit(c) {
  if (!openRouter || openRouter.until < Date.now()) {
    const j = await request(`${String(c.baseURL).replace(/\/+$/, '')}/models`, { timeout: 8000 });
    const map = new Map();
    for (const m of Array.isArray(j && j.data) ? j.data : []) {
      const n = Number((m && m.top_provider && m.top_provider.context_length) || (m && m.context_length));
      if (m && m.id && n > 0) map.set(String(m.id), n);
    }
    openRouter = { until: Date.now() + 6 * 3600e3, map };
  }
  const n = openRouter.map.get(String(c.model));
  return n ? { tokens: n, source: 'openrouter', ttl: 6 * 3600e3 } : null;
}

async function lookup(c) {
  let u;
  try {
    u = new URL(c.baseURL);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === 'api.deepseek.com') return { tokens: 128000, source: 'deepseek', ttl: Infinity };
  if (host === 'openrouter.ai') return openRouterLimit(c);
  const root = `${u.origin}${u.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
  if (host === 'ollama.com') return ollamaLimit(c, root, true);
  if (u.port === '11434' || /ollama/.test(host)) return ollamaLimit(c, root, false);
  return null;
}

export function envLimit() {
  const n = Number(envOf('CONTEXT_LIMIT'));
  return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : null;
}

// the model's "context" in the provider settings (needs crunchDeps), or null
function settingLimit(c) {
  if (!deps || !deps.settings || typeof deps.settings.providers !== 'function') return null;
  try {
    const p = deps.settings.providers().find((x) => x && x.baseURL && endpointOf(x.baseURL) === endpointOf(c.baseURL) && (x.models || []).some((m) => m.id === c.model));
    const m = p && p.models.find((x) => x.id === c.model);
    return m && m.context >= 1000 ? m.context : null;
  } catch {
    return null;
  }
}

// → { tokens (null: not known yet), source }
export async function contextLimit(c) {
  const env = envLimit();
  if (env) return { tokens: env, source: 'env' };
  const own = settingLimit(c);
  if (own) return { tokens: own, source: 'setting' };
  const key = keyOf(c);
  const hit = limits.get(key);
  if (hit && hit.until > Date.now()) return hit;
  let r = null;
  try {
    r = await lookup(c);
  } catch {
    r = null;
  }
  const v = r || { tokens: DEFAULT_LIMIT, source: 'default', ttl: 600e3 };
  const out = { tokens: v.tokens, source: v.source, until: Date.now() + (v.ttl || 0) };
  // a limit learned from a refusal stays below what a lookup says
  if (hit && hit.source === 'refused' && out.tokens && hit.tokens < out.tokens) out.tokens = hit.tokens;
  limits.set(key, out);
  return out;
}

// the endpoint refused `tokens` as too long: a lower limit for this model, for 6 hours
export function learnLimit(c, tokens) {
  const n = Math.floor(Number(tokens) || 0);
  if (n < 1000) return;
  limits.set(keyOf(c), { tokens: n, source: 'refused', until: Date.now() + 6 * 3600e3 });
}

// an endpoint's refusal of a request that is too long (HTTP 400 / 413 / 422 with words about the context)
export function tooLong(err) {
  const m = String((err && err.message) || err || '');
  return /HTTP (400|413|422)\b/.test(m) && /context|maximum|too long|too many tokens|token limit|exceed|reduce the length/i.test(m);
}

// tests: forget what was looked up
export function clearLimits() {
  limits.clear();
  openRouter = null;
}

// ── the parts of a conversation ─────────────────────────────────────────
// where each turn starts: a user message that is not a reminder (_kind), with the reminders right before it
export function turnStarts(messages) {
  const out = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!m || m.role !== 'user' || m._kind) continue;
    let j = i;
    while (j > 0 && messages[j - 1] && messages[j - 1]._kind) j--;
    if (out[out.length - 1] !== j) out.push(j);
  }
  return out;
}

// → { cut, turns, kept } — messages[0..cut) are summarized — or null when there is nothing to summarize.
// current: the last message is the prompt of the turn that runs (kept, with its reminders). budget: tokens the kept
// earlier turns may take (the newest first, up to keepTurns of them)
export function planCut(messages, { budget = Infinity, keepTurns = KEEP_TURNS, current = true, tok = messageTokens } = {}) {
  const starts = turnStarts(messages);
  let cut = current ? (starts.length ? starts[starts.length - 1] : messages.length) : messages.length;
  const earlier = current ? starts.slice(0, -1) : starts;
  let size = messages.slice(cut).reduce((a, m) => a + tok(m), 0);
  let kept = 0;
  for (let k = earlier.length - 1; k >= 0 && kept < keepTurns; k--) {
    const more = messages.slice(earlier[k], cut).reduce((a, m) => a + tok(m), 0);
    if (size + more > budget) break;
    size += more;
    cut = earlier[k];
    kept++;
  }
  const part = messages.slice(0, cut);
  if (!part.some((m) => m && !m._kind)) return null; // only reminders and an earlier summary
  return { cut, turns: part.filter((m) => m && m.role === 'user' && !m._kind).length, kept };
}

// the latest reminder of each kind in the summarized part, in their order (an earlier summary is summarized again)
export function keptReminders(part) {
  const last = new Map();
  part.forEach((m, i) => {
    if (m && m._kind && m._kind !== 'crunch') last.set(m._kind, i);
  });
  return [...last.values()].sort((a, b) => a - b).map((i) => part[i]);
}

const SUMMARY_HEAD = 'Crunch Code compacted the earlier part of this conversation (CRUNCH) so that it fits the model\'s context window. The summary below replaces';
export function summaryMessage(text, { turns = 0, id = '' } = {}) {
  return {
    role: 'user',
    _kind: 'crunch',
    _key: id || `c${Date.now().toString(36)}`,
    content: reminder(`${SUMMARY_HEAD} ${turns ? `${turns} earlier turn${turns === 1 ? '' : 's'}` : 'the earlier turns'}. The user still sees those turns in full on their screen. Continue the work from it; do not ask again for what it already says.\n\n<summary>\n${text}\n</summary>`),
  };
}

// the summarized part as text for the summarizer: each kind of message cut to a length, the middle left out when the
// whole is longer than maxChars
export function transcriptOf(part, { maxChars = 200000 } = {}) {
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n)} [… ${s.length - n} characters left out]` : s);
  const lines = [];
  for (const m of part) {
    if (!m) continue;
    if (m._kind === 'crunch') {
      const inner = /<summary>\n?([\s\S]*?)\n?<\/summary>/.exec(contentText(m.content));
      lines.push(`[summary of the turns before]\n${cut(inner ? inner[1] : contentText(m.content), 16000)}`);
      continue;
    }
    if (m._kind) continue; // reminders stay in the conversation as they are
    const text = contentText(m.content).trim();
    const pics = Array.isArray(m.content) ? m.content.filter((p) => p && p.type === 'image_url').length : 0;
    if (m.role === 'user') lines.push(`[user]\n${cut(text, 6000)}${pics ? `\n[${pics} image(s)]` : ''}`);
    else if (m.role === 'assistant') {
      if (text) lines.push(`[assistant]\n${cut(text, 4000)}`);
      for (const tc of m.tool_calls || []) lines.push(`[assistant calls ${tc.function && tc.function.name}] ${cut(String((tc.function && tc.function.arguments) || ''), 600)}`);
    } else if (m.role === 'tool') lines.push(`[tool result]\n${cut(text, 1500)}`);
  }
  let all = lines.join('\n\n');
  if (all.length > maxChars) {
    const head = Math.floor(maxChars * 0.3);
    const tail = maxChars - head;
    all = `${all.slice(0, head)}\n\n[… ${all.length - maxChars} characters of the middle of the conversation left out …]\n\n${all.slice(all.length - tail)}`;
  }
  return all;
}

// the older tool results in what is sent, shortened (new objects: the session keeps its own). The last keepSteps
// assistant steps with tool calls keep theirs. → how many were shortened
export function shortenTools(convo, { keepSteps = KEEP_STEPS, minChars = SHORT_MIN } = {}) {
  const steps = [];
  convo.forEach((m, i) => {
    if (m && m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) steps.push(i);
  });
  const until = steps.length > keepSteps ? steps[steps.length - keepSteps] : 0;
  let n = 0;
  for (let i = 0; i < until; i++) {
    const m = convo[i];
    if (!m || m.role !== 'tool' || typeof m.content !== 'string' || m.content.length < minChars || m.content.includes(SHORT_MARK)) continue;
    convo[i] = { ...m, content: `${m.content.slice(0, SHORT_HEAD)}\n${SHORT_MARK} ${m.content.length - SHORT_HEAD} more characters of this tool result were left out to save room. Call the tool again if you need them.]` };
    n++;
  }
  return n;
}

// ── the summary ─────────────────────────────────────────────────────────
const SUMMARY_SYSTEM = [
  "You write the memory of a coding agent's conversation that has grown too long for the model's context window.",
  'The agent goes on with the work with only your summary and the most recent turns, so write what it needs to continue without asking the user again.',
  'Write plain text, no tool calls.',
].join(' ');
function summaryPrompt(text, focus) {
  return [
    '<conversation>',
    text,
    '</conversation>',
    '',
    'Write the summary of this conversation now, under these headings:',
    "## Goal — what the user wants, in one or two sentences",
    "## The user's instructions — every rule, preference and correction the user gave, quoted in the user's own words",
    '## Decisions — what was decided, and why when it matters',
    '## Files — the files created, changed or read that matter, with their paths and what changed',
    '## Commands and results — the commands that matter, and what they showed (errors in full)',
    '## State — what is done, what is half done, what failed',
    '## Next — what is left to do',
    'Be concrete: names, paths, numbers, error messages. No pleasantries. At most about 700 words. Write in English, but quote the user in their own language.',
    ...(focus ? ['', `The user asked to keep this in particular: ${focus}`] : []),
  ].join('\n');
}

// the mock model writes a fixed summary from the part itself (tests, screenshots: no model)
function mockSummary(part) {
  const users = part.filter((m) => m && m.role === 'user' && !m._kind).map((m) => short(contentText(m.content), 160));
  const tools = part.reduce((a, m) => a + ((m && m.tool_calls) || []).length, 0);
  return ['## Goal', users[0] || '(none)', '## Last request', users[users.length - 1] || '(none)', '## State', `${users.length} turn(s), ${tools} tool call(s) summarized by the mock.`].join('\n');
}

// the backstage setting (sessions.js gives it: { config, settings, harnesses })
let deps = null;
export function crunchDeps(d) {
  deps = d || null;
}

// the backstage model, when it is a model of our own loop on the same endpoint as the session's; else null
async function backstageFor(c) {
  if (!deps || !deps.settings || typeof deps.config !== 'function') return null;
  try {
    const { resolveJob } = await import('./backstage.js');
    const h = deps.harnesses;
    const j = resolveJob('crunch', { config: deps.config(), settings: deps.settings, capsOf: h && h.caps ? (id) => h.caps(id) : null, harnessIds: h && h.snapshot ? h.snapshot().map((x) => x.id) : [] });
    const m = j && j.model;
    if (!m || m.provider !== 'openai' || !m.ready || endpointOf(m.baseURL) !== endpointOf(c.baseURL) || m.model === c.model) return null;
    return { baseURL: m.baseURL, apiKey: m.apiKey, model: m.model, label: m.label };
  } catch {
    return null;
  }
}

// → the summary text. c: { baseURL, apiKey, model, mock }; onChars(n): the characters that came so far
export async function summarize({ c, part, focus = '', signal, onChars = null, maxChars = 200000 }) {
  if (c.mock) return mockSummary(part);
  const { runCompletion } = await import('./agent.js');
  const messages = [
    { role: 'system', content: SUMMARY_SYSTEM },
    { role: 'user', content: summaryPrompt(transcriptOf(part, { maxChars }), focus) },
  ];
  const one = async (m) => {
    let chars = 0;
    const r = await runCompletion({
      config: { baseURL: m.baseURL, apiKey: m.apiKey, model: m.model, vision: false, effort: null },
      messages,
      signal,
      onDelta: (_kind, t) => {
        chars += String(t || '').length;
        if (onChars) onChars(chars);
      },
    });
    return String(r.content || '').trim();
  };
  let text = '';
  const side = await backstageFor(c);
  if (side) {
    try {
      text = await one(side);
    } catch (err) {
      if (signal && signal.aborted) throw err;
      text = ''; // the session's own model tries next
    }
  }
  if (!text) text = await one(c);
  if (!text) throw new Error('the model wrote no summary');
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX)}\n[… cut]` : text;
}

// ── our own loop ────────────────────────────────────────────────────────
// One per turn (server/agent.js). beforeRequest(convo) is called before each request; it shortens convo in place and
// says what it did. convo = [system, ...the session's messages (the prompt last), ...this turn's steps]
export class Cruncher {
  // c: { baseURL, apiKey, model, contextLimit? }; prompt: the turn's prompt (an object in convo); fixed: the tokens of
  // the tool list sent with each request; summaries: false → only shorten tool results (a Swarm agent, whose
  // conversation the Swarm itself starts again)
  constructor({ c, emit, signal, prompt, fixed = 0, summaries = true }) {
    this.c = c;
    this.emit = emit;
    this.signal = signal;
    this.prompt = prompt;
    this.fixed = fixed;
    this.summaries = summaries;
    this.ratio = 1; // real prompt tokens / our estimate, from the last answer's usage
    this.lastRaw = 0;
    this.failed = false; // a summary failed this turn: not asked again
    this.warned = false;
    this.n = 0;
  }

  raw(convo) {
    return sum(convo) + this.fixed;
  }

  // the usage of the answer to the request beforeRequest last measured
  noteUsage(promptTokens) {
    const p = Number(promptTokens) || 0;
    if (p > 0 && this.lastRaw > 0) this.ratio = Math.min(3, Math.max(0.5, p / this.lastRaw));
  }

  async limit() {
    if (Number(this.c.contextLimit) >= 1000) return Math.floor(this.c.contextLimit);
    const r = await contextLimit(this.c);
    return r.tokens || null;
  }

  // → null (nothing done) or { shift } (how many messages the head of convo grew by: a summary replaced turns)
  async beforeRequest(convo, { force = false } = {}) {
    this.lastRaw = this.raw(convo);
    const limit = await this.limit();
    if (!limit) return null;
    const est = Math.round(this.lastRaw * this.ratio);
    if (!force && est <= limit * CRUNCH_AT) return null;
    const id = `c${++this.n}-${Date.now().toString(36)}`;
    const t0 = Date.now();
    let shift = 0;
    let turns = 0;
    let summary = '';
    let replaced = null;
    const at = convo.indexOf(this.prompt);
    // 1. old turns → a summary
    if (this.summaries && !this.failed && at > 0) {
      const base = convo.slice(1, at + 1);
      const after = sum(convo.slice(at + 1)) + messageTokens(convo[0]) + this.fixed + SUMMARY_TOKENS;
      const plan = planCut(base, { budget: (limit * KEEP_SHARE) / this.ratio - after });
      if (plan) {
        const part = base.slice(0, plan.cut);
        this.emit(crunchEvent({ id, phase: 'start', trigger: 'auto', before: est, limit }));
        let last = 0;
        try {
          summary = await summarize({
            c: this.c,
            part,
            signal: this.signal,
            maxChars: Math.max(20000, Math.floor((limit / this.ratio) * 0.6 * 4)),
            onChars: (chars) => {
              if (Date.now() - last < PROGRESS_MS) return;
              last = Date.now();
              this.emit(crunchEvent({ id, phase: 'progress', chars }));
            },
          });
          const prefix = [...keptReminders(part), summaryMessage(summary, { turns: plan.turns, id })];
          convo.splice(1, plan.cut, ...prefix);
          shift = prefix.length - plan.cut;
          turns = plan.turns;
          replaced = { n: plan.cut, messages: prefix };
        } catch (err) {
          if (this.signal && this.signal.aborted) throw err;
          this.failed = true;
          this.emit(crunchEvent({ id, phase: 'failed', reason: String((err && err.message) || err) }));
        }
      }
    }
    // 2. still over: the older tool results, shorter
    let tools = 0;
    if (force || Math.round(this.raw(convo) * this.ratio) > limit * CRUNCH_AT) tools = shortenTools(convo);
    if (!replaced && !tools) {
      if (!this.warned && !force) {
        this.warned = true;
        this.emit(crunchEvent({ id, phase: 'full', before: est, limit }));
      }
      return null;
    }
    this.lastRaw = this.raw(convo);
    this.warned = false;
    this.emit(crunchEvent({ id, phase: 'done', trigger: 'auto', before: est, after: Math.round(this.lastRaw * this.ratio), limit, turns, tools, ms: Date.now() - t0, summary: summary ? summary.slice(0, SHOWN_MAX) : '', replace: replaced }));
    return { shift };
  }
}

// ── /compact ────────────────────────────────────────────────────────────
// Every turn of the session → one summary, at once (sessions.js: a turn of its own, no model answer).
// c: { baseURL, apiKey, model, mock }; messages: the session's (not changed here: the event's replace does it)
// → the done event's crunch, or null
export async function crunchSession({ c, messages, emit, signal, focus = '' }) {
  const id = `m-${Date.now().toString(36)}`;
  const plan = planCut(messages, { current: false, keepTurns: 0 });
  if (!plan) {
    emit(crunchEvent({ id, phase: 'none', trigger: 'manual' }));
    return null;
  }
  const t0 = Date.now();
  const before = sum(messages);
  const part = messages.slice(0, plan.cut);
  const limit = envLimit() || (c.mock ? null : (await contextLimit(c)).tokens);
  emit(crunchEvent({ id, phase: 'start', trigger: 'manual', before, limit }));
  let last = 0;
  let summary;
  try {
    summary = await summarize({
      c,
      part,
      focus: short(focus, 500),
      signal,
      maxChars: limit ? Math.max(20000, Math.floor(limit * 0.6 * 4)) : 200000,
      onChars: (chars) => {
        if (Date.now() - last < PROGRESS_MS) return;
        last = Date.now();
        emit(crunchEvent({ id, phase: 'progress', chars }));
      },
    });
  } catch (err) {
    if (signal && signal.aborted) throw err;
    emit(crunchEvent({ id, phase: 'failed', trigger: 'manual', reason: String((err && err.message) || err) }));
    return null;
  }
  const prefix = [...keptReminders(part), summaryMessage(summary, { turns: plan.turns, id })];
  const done = { id, phase: 'done', trigger: 'manual', before, after: sum([...prefix, ...messages.slice(plan.cut)]), limit, turns: plan.turns, ms: Date.now() - t0, summary: summary.slice(0, SHOWN_MAX) };
  emit(crunchEvent({ ...done, replace: { n: plan.cut, messages: prefix } }));
  return done;
}
