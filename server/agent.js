import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { TOOL_DEFS, EQUIP_TOOL_DEFS, executeTool, needsApproval, describeForApproval, hideKeyArgs } from './tools.js';
import { rootOf, fileOf, proposeChange, saveFileText, lineDiff } from './prohibitions.js';
import { messageTokens, splitAttachments, estimateTokens } from './tokens.js';
import { requestApproval } from './approvals.js';
import { beginSteer, settleSteer } from './gm/notice-steer.js';
import { systemPrompt, splitTurn, apiMessages, reminder, RULE_TOOL_DEFS } from './prompt.js';
import { listing as skillListing, SKILL_TOOL_DEFS, useSkill } from './skills/index.js';
import { envOf } from './env.js';
import { askUserTool } from './questions.js';
import { Cruncher, tooLong, learnLimit } from './crunch.js';
import { relayCompletion, PARTNER_NOTE } from './crunch-server/relay.js';
import { isCrunchShAvailable, getSharedShClient, RUN_BATCH_TOOL_DEF, runGuarded, runBatchGuarded } from './sh/index.js';

// How long a model may stay silent (Issue #5): before its first byte, and between two pieces of the stream
// once it is talking. Keep-alive lines count as talking. CRUNCH_FIRST_BYTE_TIMEOUT / CRUNCH_STREAM_IDLE_TIMEOUT
// (seconds) change them, for slow local models.
const secs = (name, d) => Math.max(5, Number(envOf(name)) || d) * 1000;
const FIRST_BYTE_MS = secs('FIRST_BYTE_TIMEOUT', 180);
const IDLE_MS = secs('STREAM_IDLE_TIMEOUT', 90);
// a turn error with a key, worded in the reader's language by the session (sessions.js)
const keyed = (key, vars, text) => Object.assign(new Error(text), { key, vars });

// the rate-limit headers (x-ratelimit-*, retry-after) of the last answer from each endpoint: USAGE shows them
// for a provider that has no official usage API. Only these headers are kept (numbers and times).
const RATE_SEEN = new Map(); // endpoint → { at, headers }
const RATE_HEADER = /^(x-ratelimit-|ratelimit-|retry-after$)/i;
const endpointOf = (baseURL) => String(baseURL || '').replace(/\/+$/, '').toLowerCase();
function noteRate(baseURL, headers) {
  const kept = {};
  for (const [k, v] of Object.entries(headers || {})) if (RATE_HEADER.test(k) && typeof v === 'string' && v.length < 80) kept[k.toLowerCase()] = v;
  if (Object.keys(kept).length) RATE_SEEN.set(endpointOf(baseURL), { at: Date.now(), headers: kept });
}
export const lastRateHeaders = (baseURL) => RATE_SEEN.get(endpointOf(baseURL)) || null;

// Streams one chat-completions request. Calls onFirst at the first generated token
// (the end of prefill) and onDelta for reasoning/content chunks.
function streamCompletion({ config, body, signal, onFirst, onDelta, searchPrivate = false }) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${config.baseURL.replace(/\/+$/, '')}/chat/completions`);
    const lib = url.protocol === 'http:' ? http : https;
    const out = { content: '', reasoning: '', toolCalls: [], usage: null, finishReason: null };
    let first = true;
    let done = false; // [DONE] arrived
    let timer = null;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      reject(err);
    };
    // silence for too long ends the request: first while waiting for the model, then between chunks
    const quiet = (ms, key) => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(keyed(key, { s: Math.round(ms / 1000) }, `no answer from the model for ${Math.round(ms / 1000)} s`)), ms);
    };
    const req = lib.request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: `Bearer ${config.apiKey}`,
        },
      },
      (res) => {
        res.setEncoding('utf8');
        noteRate(config.baseURL, res.headers);
        quiet(IDLE_MS, 'err.model.silent');
        if (res.statusCode !== 200) {
          let errBody = '';
          res.on('data', (c) => (errBody += c));
          res.on('end', () => {
            const prefix = `HTTP ${res.statusCode}: `;
            const contextTooLong = tooLong(prefix + errBody.slice(0, 600));
            // An error can echo the tool response. Keep transient search data out of session errors.
            if (searchPrivate) return fail(Object.assign(new Error('HTTP ' + res.statusCode), { contextTooLong }));
            // A provider can echo the credential in its error, including inside a JSON string.
            if (config.apiKey) {
              const escaped = JSON.stringify(config.apiKey).slice(1, -1);
              errBody = errBody.replaceAll(escaped, '[key hidden]');
              if (escaped !== config.apiKey) errBody = errBody.replaceAll(config.apiKey, '[key hidden]');
            }
            fail(Object.assign(new Error(prefix + errBody.slice(0, 600)), { contextTooLong }));
          });
          return;
        }
        let buf = '';
        const handle = (json) => {
          if (json.usage) out.usage = json.usage;
          const choice = json.choices && json.choices[0];
          if (!choice) return;
          if (choice.finish_reason) out.finishReason = choice.finish_reason;
          const d = choice.delta || {};
          const hasWork = d.reasoning_content || d.content || (d.tool_calls && d.tool_calls.length);
          if (hasWork && first) {
            first = false;
            onFirst();
          }
          if (d.reasoning_content) {
            out.reasoning += d.reasoning_content;
            onDelta('thinking', d.reasoning_content);
          }
          if (d.content) {
            out.content += d.content;
            onDelta('text', d.content);
          }
          if (Array.isArray(d.tool_calls)) {
            for (const tc of d.tool_calls) {
              const i = tc.index ?? out.toolCalls.length;
              const slot = (out.toolCalls[i] = out.toolCalls[i] || { id: '', name: '', arguments: '' });
              if (tc.id) slot.id = tc.id;
              if (tc.function && tc.function.name) slot.name += tc.function.name;
              if (tc.function && tc.function.arguments) slot.arguments += tc.function.arguments;
            }
          }
        };
        res.on('data', (chunk) => {
          quiet(IDLE_MS, 'err.model.silent');
          buf += chunk;
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') done = true;
            if (!data || data === '[DONE]') continue;
            try {
              handle(JSON.parse(data));
            } catch {
              /* ignore malformed keep-alive lines */
            }
          }
        });
        res.on('end', () => {
          if (settled) return;
          // a stream that stops without [DONE] or a finish reason was cut off: not a finished reply
          if (!done && !out.finishReason) return fail(keyed('err.model.cutOff', {}, 'the reply was cut off before it finished'));
          settled = true;
          clearTimeout(timer);
          resolve(out);
        });
        res.on('error', fail);
      },
    );
    quiet(FIRST_BYTE_MS, 'err.model.noStart');
    const onAbort = () => fail(new Error('aborted'));
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', fail);
    req.write(JSON.stringify(body));
    req.end();
  });
}

// One completion without tools (the orchestrator's planner and reviewer). json=true asks for a
// JSON object with response_format; the caller retries without it when an endpoint refuses (400/422).
export async function runCompletion({ config, messages, signal, json = false, onDelta = () => {} }) {
  const body = {
    model: config.model,
    messages: apiMessages(messages, config.vision).messages,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (json) body.response_format = { type: 'json_object' };
  if (config.effort && config.effort !== 'off') body.reasoning_effort = config.effort;
  // a CrunchServer model (config.relay): the request waits in its partner's mailbox (server/crunch-server/relay.js)
  const r = config.relay ? await relayCompletion({ config, body, signal, onFirst: () => {}, onDelta, kind: 'complete' }) : await streamCompletion({ config, body, signal, onFirst: () => {}, onDelta });
  return { content: r.content || '', reasoning: r.reasoning || '', usage: r.usage };
}

// A model may get a tool's name a little wrong (one called "equipment" for equipment_tools five times in a row:
// the error never said what exists), or call an equipped tool by its own name ("github/get_me"). Those are
// routed to what was meant before the call goes into the history; anything else unknown is answered with
// the list of tools that do exist (runOne).
const LOOKUP_ALIASES = /^(equipments?|equipment_?tool|equipment_?list|list_?equipments?|find_?equipment|search_?equipments?|equipment_?search|get_?equipment(_?tools?)?|show_?equipment)$/i;
const USE_ALIASES = /^(use_?equipment_?tool|equipment_?use|run_?equipment|call_?equipment|equipment_?call|use_?equip)$/i;
function routeFor(kit, known) {
  return (tc) => {
    const name = tc.function.name;
    if (known.has(name) || !kit) return tc;
    const as = (n, args = tc.function.arguments) => ({ ...tc, function: { name: n, arguments: args } });
    if (LOOKUP_ALIASES.test(name)) return as('equipment_tools');
    if (USE_ALIASES.test(name)) return as('use_equipment');
    const full = kit.findTool(name);
    if (!full) return tc;
    let args = {};
    try {
      args = JSON.parse(tc.function.arguments || '{}') || {};
    } catch {
      args = {};
    }
    return as('use_equipment', JSON.stringify({ tool: full, arguments: args }));
  };
}

// the last sentence of what the AI said before its tool calls (the warning's "the AI's reason")
function lastSentence(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '';
  const parts = lines[lines.length - 1].split(/(?<=[.!?。！？])\s*/).filter((s) => s.trim());
  const s = (parts[parts.length - 1] || lines[lines.length - 1]).trim();
  return s.length > 300 ? `${s.slice(0, 299)}…` : s;
}
// a prohibitions error (server/prohibitions.js) in words for the AI
function ruleError(err) {
  const v = (err && err.vars) || {};
  const words = {
    'err.rules.notFound': 'there is no prohibition with that id',
    'err.rules.builtin': 'the built-in prohibitions cannot be changed',
    'err.rules.noText': 'the text is empty',
    'err.rules.tooLong': `the text is longer than ${v.n} characters`,
    'err.rules.badShape': `this command shape is not usable: ${v.shape}`,
    'err.rules.shapeTooLong': `a shape is longer than ${v.n} characters`,
    'err.rules.tooMany': `more than ${v.n} entries`,
    'err.rules.badAction': 'action must be add, change, disable, enable or remove',
    'err.rules.unreadable': 'the prohibitions file cannot be read; the user has to fix it first',
  };
  return words[err && err.key] || String((err && err.message) || err).slice(0, 200);
}
// a read tool's operation, for the prohibitions that stop reading a path: { target, op } or null. Our grep never reads
// the app's key files (tools.js), so a search of a folder that holds them is not one (skipsKeys)
function readOpOf(name, rawArgs, workspace) {
  if (name !== 'read_file' && name !== 'grep') return null;
  let a = {};
  try {
    a = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : rawArgs || {};
  } catch {
    return null;
  }
  const rel = name === 'read_file' ? a.path : a.path || '.';
  if (typeof rel !== 'string' || !rel) return null;
  return { target: rel, op: { kind: 'read', paths: [path.resolve(workspace, rel)], cwd: workspace, ...(name === 'grep' ? { skipsKeys: true } : {}) } };
}
// what a tool call shows in the LOG: a write to a key file without what it writes (tools.js hideKeyArgs)
function shownArgs(name, rawArgs, workspace) {
  if (name !== 'write_file' && name !== 'edit_file') return rawArgs;
  try {
    const a = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : rawArgs || {};
    const shown = hideKeyArgs(a && a.path, a, workspace);
    return shown === a ? rawArgs : JSON.stringify(shown);
  } catch {
    return rawArgs;
  }
}

// config.equipKit: the equipment the session wears (server/equipments/), or null
// config.extraTools: more tools for this turn, [{ def: { type: 'function', function: {name, description,
// parameters} }, run: async (args) => ({ ok, summary, output }) }] (the Swarm's coordination moves). They
// touch no files, so they run without an approval.
// A Swarm agent (server/swarm/run.js) also gives: config.commandDef (its run_command, with background),
// config.runCommand(args, signal) (runs it after the approval, instead of the usual one), and
// config.afterTool(name, args, res) → words added after a tool's result (the files a command changed outside its tasks)
// inbox: the user's instructions sent while this turn runs (sessions.js), or null. At the start of every step
// after the first, the unread ones go into the conversation as user messages (and into the turn's messages, so
// the session keeps them); the model sees them in that step. A step that answers without a tool call while
// instructions wait is followed by one more step, inside the step limit. Instructions still unread when the turn
// ends are left to sessions.js (they become the next turn).
// config.ask: the session's choice cards (sessions.js ask, server/questions.js): the tool ask_user waits for the
// user's answer there. Only a turn someone answers gets it (not a RAID worker, a Swarm agent or the desk)
export async function runAgentTurn({ config, messages, emit, signal, approve = requestApproval, inbox = null }) {
  const isDeepSeek = /deepseek/i.test(config.baseURL);
  const kit = config.equipKit || null;
  const extra = new Map([...(config.extraTools || []), ...(typeof config.ask === 'function' ? [askUserTool(config.ask)] : [])].map((x) => [x.def.function.name, x]));
  // the skills (server/skills/): use_skill opens one, when the work folder has any
  const skillDefs = config.workspace && config.skills !== false && skillListing(config.workspace) ? SKILL_TOOL_DEFS : [];
  const shOn = !config.runCommand && config.crunchSh !== false && isCrunchShAvailable();
  const baseDefs = config.commandDef ? TOOL_DEFS.map((d) => (d.function.name === 'run_command' ? config.commandDef : d)) : TOOL_DEFS;
  const defs = [...baseDefs, ...(shOn ? [RUN_BATCH_TOOL_DEF] : []), ...RULE_TOOL_DEFS, ...(kit ? EQUIP_TOOL_DEFS : []), ...skillDefs, ...[...extra.values()].map((x) => x.def)];
  const known = new Set(defs.map((d) => d.function.name));
  // the prohibitions alone (approvals.js checkProhibited), when the session gives it: read tools ask it first
  const check = typeof approve.check === 'function' ? approve.check : null;
  // enforced RAID: a file write first asks the kernel (through the gate) whether this worker still holds the
  // task and the path; the check and the write are one step, so a lease cannot run out in between
  // (the arguments arrive as the model's JSON text; a write whose path cannot be read is refused, not let through)
  const guarded = async (name, rawArgs, run) => {
    if (!config.guardWrite || (name !== 'write_file' && name !== 'edit_file')) return run();
    let target = null;
    try {
      const a = typeof rawArgs === 'string' ? JSON.parse(rawArgs || '{}') : rawArgs;
      target = a && typeof a.path === 'string' && a.path ? a.path : null;
    } catch {
      target = null;
    }
    if (!target) return { ok: false, summary: 'kernel refused', output: 'The kernel could not check this write: the path is missing. Do not retry; stop and report.' };
    const g = await config.guardWrite(path.resolve(config.workspace, target), run);
    if (g.refused) return { ok: false, summary: 'kernel refused', output: `The kernel refused this write: ${g.refused}. Do not retry; stop and report.` };
    return g.result;
  };
  const routeCall = routeFor(kit, known);
  // the same call failing again (one model retried a wrong tool name five times): the result says so
  const fails = new Map();
  const nudge = (tc, res) => {
    if (res.ok || /denied|prohibition|own version/.test(res.summary || '')) return res;
    const key = `${tc.function.name}|${tc.function.arguments || ''}`;
    const n = (fails.get(key) || 0) + 1;
    fails.set(key, n);
    if (n < 2) return res;
    return { ...res, output: `${res.output}\n\n(This exact call has now failed ${n} times. Do not repeat it: change the tool, its name or its arguments, or ask the user.)` };
  };
  // (a CrunchServer partner, config.relay: it may also use its own machine and tools, and sends what it makes as files)
  const sys = { role: 'system', content: systemPrompt({ workspace: config.workspace, replyLang: config.replyLang, permission: config.permission, scratch: config.scratch || null, watched: !!config.watched }) + (config.relay ? `\n\n${PARTNER_NOTE}` : '') };
  // the session's scratch folder counts as inside for the file tools (server/tools.js); in FULL (approve.full: the
  // session's mode now, read at each call) they reach the app's data folder too, except its key files
  // the folders the file tools may use besides the workspace: the scratch folder, and the folders the turn was given
  // (GameMaster: the user's folders, index.js runTurn)
  // (env: CRUNCH_SCRATCH, the session's scratch folder, for the commands it runs; scripts/lib/cdp.mjs keeps a test
  // browser's profile there)
  const toolOpts = { roots: [...(config.scratch ? [config.scratch] : []), ...(Array.isArray(config.folders) ? config.folders : [])], full: typeof approve.full === 'function' ? approve.full : false, ...(config.crunchSh === false ? { crunchSh: false } : {}), ...(config.scratch ? { env: { CRUNCH_SCRATCH: config.scratch } } : {}) };
  const convo = [sys, ...messages];
  // the equipped listing: a session keeps it in its history (prompt.js contextUpdate); a RAID worker's
  // fresh conversation gets it here, just before the task
  if (kit && !messages.some((m) => m._kind === 'equipments' && m._key === kit.key)) convo.splice(convo.length - 1, 0, { role: 'user', _kind: 'equipments', _key: kit.key, content: reminder(kit.listing) });
  // the skills listing the same way (a session has it in its history already)
  const skillList = skillDefs.length ? skillListing(config.workspace) : null;
  if (skillList && !messages.some((m) => m._kind === 'skills' && m._key === skillList.key)) convo.splice(convo.length - 1, 0, { role: 'user', _kind: 'skills', _key: skillList.key, content: reminder(skillList.text) });
  const committed = [];
  // Search replies belong to the requesting step. Keep only their status in
  // session history, summaries and events, including a cancelled parallel batch.
  const searchReplies = new Map();
  const sysTokens = messageTokens(sys);
  const toolTokens = Math.round(estimateTokens(JSON.stringify(defs)));
  // AGENTS.md / environment reminders added this turn are new to the cache; older ones are history
  const { prior, fresh } = splitTurn(messages);
  let priorTokens = prior.reduce((s, m) => s + messageTokens(m), 0);
  let ctxTokens = fresh.reduce((s, m) => s + messageTokens(m), 0);
  // the equipment's weight is its own wall in BREAKTHROUGH (taken out of the history / context it sits in)
  const equipMsg = kit ? [...convo].reverse().find((m) => m._kind === 'equipments' && m._key === kit.key) : null;
  const equipTokens = equipMsg ? messageTokens(equipMsg) : 0;
  const equipCached = !!equipMsg && prior.includes(equipMsg);
  if (equipMsg && equipCached) priorTokens -= equipTokens;
  else if (equipMsg && fresh.includes(equipMsg)) ctxTokens -= equipTokens;
  const lastSplit = splitAttachments(messages[messages.length - 1]);
  // CRUNCH (server/crunch.js): before each request, a conversation near the model's context limit gets shorter.
  // shift: how many messages the head of convo grew by (a summary replaced old turns); cold: the next request's
  // prefix is new to the provider's cache. A Swarm agent (its run_command comes from server/swarm/run.js) only gets its
  // older tool results shortened: the Swarm starts its conversation again by itself
  const cruncher = new Cruncher({ c: { baseURL: config.baseURL, apiKey: config.apiKey, model: config.model, contextLimit: config.contextLimit, ...(config.relay ? { relay: config.relay } : {}) }, emit, signal, prompt: messages[messages.length - 1], fixed: toolTokens, summaries: typeof config.runCommand !== 'function' });
  let shift = 0;
  let cold = false;
  const crunched = (cr) => {
    if (!cr) return;
    shift += cr.shift;
    cold = true;
    // the history is everything before the prompt now (the summary, the reminders, the turns kept)
    const at = convo.indexOf(messages[messages.length - 1]);
    priorTokens = convo.slice(1, Math.max(1, at)).filter((m) => m !== equipMsg).reduce((s, m) => s + messageTokens(m), 0);
    ctxTokens = 0;
  };

  // CrunchServer (config.relay, server/crunch-server/relay.js): the words the user sends while a step's request still
  // waits for the partner go into that request when the partner takes it (read then, as at the head of a step), and
  // the LOG hears where the request is (waiting, taken, back in the mailbox after the partner's connection ended)
  const takeWaiting = (body) => {
    if (!inbox) return null;
    const got = inbox.take({ userOnly: true });
    if (!got.length) return null;
    for (const it of got) {
      const msg = { role: 'user', content: it.content };
      convo.push(msg);
      committed.push(msg);
    }
    emit({ type: 'steer.read', ids: got.map((it) => it.id) });
    return { ...body, messages: apiMessages(convo, config.vision).messages };
  };
  const NOTE_TEXT = { wait: (v) => `Waiting for ${v.label} to pick this up`, picked: (v) => `${v.label} picked it up`, lost: (v) => `The connection to ${v.label} ended. Waiting for ${v.label} to come back`, file: (v) => `Received a file from ${v.label}: ${v.name} (${v.size})` };
  // (at: when it happened, for the LOG's waiting time; a file: its name in the session's scratch partner/ folder, which
  // GET /api/sessions/:id/partner-file serves)
  const partnerNote = (kind, vars) => {
    emit({ type: 'partner', state: kind, label: vars.label, at: Date.now(), ...(kind === 'file' ? { name: vars.name, path: vars.path, size: vars.size, kind: vars.kind || '' } : {}) });
    if (NOTE_TEXT[kind]) emit({ type: 'notice', level: kind === 'lost' ? 'warn' : 'info', key: `srv.notice.partner.${kind}`, vars: { label: vars.label, ...(kind === 'file' ? { name: vars.name, size: vars.size } : {}) }, message: NOTE_TEXT[kind](vars) });
  };

  emit({ type: 'turn.start' });
  if (!config.vision && lastSplit.images) {
    emit({ type: 'notice', level: 'warn', key: 'srv.notice.imagesDropped', vars: { n: lastSplit.images }, message: `images not sent: this model has no image input (${lastSplit.images})` });
  }

  // One step past the limit is reached only when the last allowed step still called tools. That
  // step sends no tools and asks for the answer, so the turn never ends on a bare tool result
  // (an orchestrator worker's report is its last text; without it the task had no summary).
  let stepLimitReached = false;
  let steerOnly = false;
  if (config.relay) inbox?.closeNotices?.();
  for (let step = 1; step <= config.maxSteps + 1; step++) {
    const last = step > config.maxSteps;
    if (last) stepLimitReached = true;
    // the instructions sent while the turn runs: the model reads them from this step on
    if (step > 1 && inbox) {
      const got = inbox.take({ userOnly: true });
      if (got.length) {
        steerOnly = false;
        for (const it of got) {
          const msg = { role: 'user', content: it.content };
          convo.push(msg);
          committed.push(msg);
        }
        emit({ type: 'steer.read', ids: got.map((it) => it.id) });
      }
    }
    if (last) {
      convo.push({ role: 'user', content: reminder(`Step limit reached (${config.maxSteps} steps). Tools are no longer available: do not call any tool. Write your final answer now from what you found so far, in the reply format you were given, and say what is left undone.`) });
    }
    // CRUNCH: what this request sends is near the model's context limit
    crunched(await cruncher.beforeRequest(convo));
    // Recheck after any wait for compression. No asynchronous work between
    // this check and the request. A withdrawn packet cannot buy another step.
    const notices = step > 1 && !config.relay && !signal?.aborted && inbox?.takeNotices ? inbox.takeNotices().filter(beginSteer) : [];
    const noticeOnly = steerOnly;
    if (noticeOnly && !notices.length) break;
    steerOnly = false;
    emit({ type: 'step.start', step });
    const freshTokens = convo.slice(1 + messages.length - 1 + shift).reduce((s, m) => s + messageTokens(m), 0);
    const warm = (step > 1 || prior.length > 0) && !cold;
    // Prefix caching means the stable head (system, tools, earlier history) is usually a cache hit.
    emit({
      type: 'prefill.start',
      segments: [
        { label: 'SYSTEM', tokens: sysTokens, cached: warm },
        ...(last ? [] : [{ label: 'TOOLS', tokens: toolTokens, cached: warm }]),
        ...(equipTokens ? [{ label: 'EQUIP', tokens: equipTokens, cached: (equipCached || step > 1) && !cold }] : []),
        { label: 'HISTORY', tokens: priorTokens, cached: !cold },
        ...(ctxTokens ? [{ label: 'CONTEXT', tokens: ctxTokens, cached: step > 1 && !cold }] : []),
        ...(step === 1 && lastSplit.attach ? [{ label: 'ATTACH', tokens: lastSplit.attach, cached: false }] : []),
        { label: step === 1 ? 'PROMPT' : 'RESULTS', tokens: step === 1 ? lastSplit.prompt : freshTokens, cached: false },
      ],
    });
    cold = false;

    let prefillDone = false;
    let thinkingOpen = false;
    let r;
    // an endpoint that refuses the request as too long: CRUNCH at once (with a lower limit for this model), and the
    // same request once more
    for (let attempt = 0; ; attempt++) {
      // A retry of a normal step must not repeat an uncertain delivery.
      const steers = attempt === 0 ? notices : [];
      const extra = steers.map((it) => ({ role: 'user', content: it.content }));
      const outgoing = extra.length ? [...convo, ...extra] : convo;
      const current = searchReplies.size ? outgoing.map((m) => searchReplies.has(m)
        ? { ...m, content: searchReplies.get(m).output } : m) : outgoing;
      searchReplies.clear();
      const body = {
        model: config.model,
        messages: apiMessages(current, config.vision).messages,
        ...(last ? {} : { tools: defs }),
        stream: true,
        stream_options: { include_usage: true },
      };
      // a model that declares reasoning levels gets the session's chosen effort ("off" sends nothing)
      if (config.effort && config.effort !== 'off') body.reasoning_effort = config.effort;
      try {
        r = await (config.relay ? relayCompletion : streamCompletion)({
          config,
          body,
          signal,
          searchPrivate: current !== outgoing,
          ...(config.relay ? { step, refresh: () => takeWaiting(body), onNote: partnerNote } : {}),
          onFirst: () => {
            prefillDone = true;
            emit({ type: 'prefill.end' });
          },
          onDelta: (kind, text) => {
            if (kind === 'thinking') {
              thinkingOpen = true;
              emit({ type: 'thinking.delta', text });
              return;
            }
            if (thinkingOpen) {
              thinkingOpen = false;
              emit({ type: 'thinking.end' });
            }
            emit({ type: 'text.delta', text });
          },
        });
        if (steers.length) {
          for (const it of steers) settleSteer(it, true);
          convo.push(...extra);
          committed.push(...extra);
          emit({ type: 'steer.read', ids: steers.map((it) => it.id) });
        }
        break;
      } catch (err) {
        for (const it of steers) settleSteer(it);
        if (noticeOnly || attempt > 0 || prefillDone || signal.aborted || !err?.contextTooLong) throw err;
        learnLimit(config, Math.round(cruncher.raw(convo) * cruncher.ratio * 0.9));
        const cr = await cruncher.beforeRequest(convo, { force: true });
        if (!cr) throw err;
        crunched(cr);
      }
    }
    if (!prefillDone) emit({ type: 'prefill.end' });
    if (thinkingOpen) emit({ type: 'thinking.end' });

    if (r.usage) {
      cruncher.noteUsage(r.usage.prompt_tokens);
      emit({
        type: 'usage',
        prompt: r.usage.prompt_tokens || 0,
        completion: r.usage.completion_tokens || 0,
        cacheHit: r.usage.prompt_cache_hit_tokens ?? (r.usage.prompt_tokens_details && r.usage.prompt_tokens_details.cached_tokens) ?? null,
        reasoning: (r.usage.completion_tokens_details && r.usage.completion_tokens_details.reasoning_tokens) || null,
      });
    }

    // past the limit a tool call is dropped: it would never get a result
    const toolCalls = last ? [] : r.toolCalls.filter((tc) => tc && tc.name);
    const assistant = { role: 'assistant', content: r.content || '' };
    const searchInputs = new WeakMap();
    if (toolCalls.length) {
      assistant.tool_calls = toolCalls.map((tc, i) => routeCall({
        id: tc.id || `call_${step}_${i}`,
        type: 'function',
        function: { name: tc.name, arguments: tc.arguments || '{}' },
      }));
      // Protect even calls cancelled before their turn in a serial batch.
      for (const tc of assistant.tool_calls) {
        if (!extra.get(tc.function.name)?.searchPrivate) continue;
        searchInputs.set(tc, tc.function.arguments);
        tc.function.arguments = '{}';
      }
    }
    // DeepSeek thinking mode wants reasoning echoed back inside the same tool loop, not across turns.
    convo.push(isDeepSeek && r.reasoning && toolCalls.length ? { ...assistant, reasoning_content: r.reasoning } : assistant);
    committed.push(assistant);

    if (!toolCalls.length) {
      emit({ type: 'step.end', step });
      // an instruction came while the model wrote this answer: one more step reads it (inside the step limit)
      if (inbox && inbox.size > 0 && step < config.maxSteps && !signal.aborted) {
        steerOnly = true;
        continue;
      }
      break;
    }

    // Mutating tools wait for approval and then run one at a time; read-only batches run in
    // parallel and are presented as a one-phase workflow.
    const gated = assistant.tool_calls.some((tc) => needsApproval(tc.function.name) || tc.function.name === 'run_batch' || tc.function.name === 'request_prohibition_change');
    // what the AI said before its tool calls: the warning shows its last sentence as the AI's reason
    const why = lastSentence(r.content);
    const wfId = !gated && toolCalls.length >= 2 ? `wf_${Date.now()}` : null;
    if (wfId) {
      emit({
        type: 'workflow.start',
        workflow: {
          id: wfId,
          title: 'Parallel Cast',
          phases: [{ id: 'p1', title: `STEP ${step}`, members: assistant.tool_calls.map((tc) => ({ id: tc.id, label: tc.function.name })) }],
        },
      });
      emit({ type: 'workflow.update', id: wfId, phaseId: 'p1', status: 'running' });
    }

    const runOne = async (tc) => {
      const name = tc.function.name;
      const searchPrivate = searchInputs.has(tc);
      const args = searchPrivate ? searchInputs.get(tc) : tc.function.arguments;
      if (name === 'equipment_tools' || name === 'use_equipment') return runEquip(tc);
      if (name === 'request_prohibition_change') return runRuleChange(tc);
      emit({ type: 'tool.call', id: tc.id, name, args: searchPrivate ? '{}' : shownArgs(name, args, config.workspace) });
      if (name === 'use_skill' && skillDefs.length) {
        // reads the skill's own files only (the home skills are outside the work folder)
        let a = null;
        try {
          a = JSON.parse(args || '{}');
        } catch {
          a = null;
        }
        const res = nudge(tc, a ? useSkill(config.workspace, a) : { ok: false, summary: 'bad args', output: 'invalid JSON arguments' });
        emit({ type: 'tool.result', id: tc.id, ok: res.ok, summary: res.summary, output: String(res.output).slice(0, 4000), ms: 0 });
        if (wfId) emit({ type: 'workflow.update', id: wfId, phaseId: 'p1', memberId: tc.id, status: res.ok ? 'done' : 'failed' });
        return { role: 'tool', tool_call_id: tc.id, content: String(res.output) };
      }
      if (extra.has(name)) {
        const started = Date.now();
        let res;
        try {
          res = await extra.get(name).run(JSON.parse(args || '{}'), { id: tc.id, signal });
        } catch (err) {
          res = { ok: false, summary: 'error', output: searchPrivate ? 'invalid_input' : String((err && err.message) || err) };
        }
        if (!searchPrivate) res = nudge(tc, res);
        // pictures (GameMaster's character_image: [{ path, name, mimeType, data }]): the LOG shows the file; the model
        // gets them after the tool results, as an image message, when it reads images
        const pics = Array.isArray(res.images) ? res.images.filter((p) => p && p.data) : [];
        emit({ type: 'tool.result', id: tc.id, ok: res.ok, summary: res.summary, output: searchPrivate ? res.summary : String(res.output).slice(0, 4000), ms: Date.now() - started, ...(pics.length ? { images: pics.map((p) => p.path).filter(Boolean) } : {}) });
        if (searchPrivate) {
          const message = { role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ status: res.summary, retained: false }) };
          searchReplies.set(message, res);
          return message;
        }
        const note = pics.length && !config.vision ? '\n(The picture is not sent: this model has no image input. The user sees it in the LOG.)' : '';
        return { role: 'tool', tool_call_id: tc.id, content: String(res.output) + note, ...(pics.length && config.vision ? { _images: pics } : {}) };
      }
      if (!known.has(name)) {
        // say what exists, so the model can correct itself instead of retrying the same call
        const output = nudge(tc, { ok: false, summary: 'unknown tool', output: `Unknown tool "${name}". The tools you have are exactly: ${[...known].join(', ')}.${kit ? ` Equipment tools are not called by name: use equipment_tools to look one up and use_equipment to run it.` : ''}` }).output;
        emit({ type: 'tool.result', id: tc.id, ok: false, summary: 'unknown tool', output, ms: 0 });
        if (wfId) emit({ type: 'workflow.update', id: wfId, phaseId: 'p1', memberId: tc.id, status: 'failed' });
        return { role: 'tool', tool_call_id: tc.id, content: output };
      }
      if (wfId) emit({ type: 'workflow.update', id: wfId, phaseId: 'p1', memberId: tc.id, status: 'running' });
      const started = Date.now();
      let res;
      if (shOn && (name === 'run_command' || name === 'run_batch')) {
        let parsedArgs = {};
        try {
          parsedArgs = args && args.trim() ? JSON.parse(args) : {};
        } catch (err) {
          res = { ok: false, output: `invalid JSON arguments: ${err.message}`, summary: 'bad args' };
          parsedArgs = null;
        }
        if (parsedArgs) {
          const shCtx = {
            client: config.shClient || getSharedShClient(),
            scope: config.sessionId || '',
            turnId: config.turnId || null,
            workspace: config.workspace,
            scratch: config.scratch || null,
            roots: toolOpts.roots,
            env: toolOpts.env || null,
            approve,
            emit,
            outcome: approve.outcome || null,
            signal,
            callId: tc.id,
            why,
          };
          res = name === 'run_batch' ? await runBatchGuarded(shCtx, parsedArgs) : await runGuarded(shCtx, parsedArgs);
          if (!res.blocked && config.afterTool) {
            try {
              const more = await config.afterTool(name, args, res);
              if (more) res = { ...res, output: `${res.output}${more}` };
            } catch {
              /* nothing added */
            }
          }
        }
      } else if (needsApproval(name)) {
        const details = await describeForApproval(name, args, config.workspace, { roots: toolOpts.roots, full: toolOpts.full });
        if (why) details.why = why;
        let reason = null; // a prohibition's words
        const decision = await approve({ id: tc.id, tool: name, emit, signal, details, onBlocked: (x) => (reason = x) });
        // the outcome guard (server/outcome.js, given by the session): a command's files before and after it runs. A
        // command that only reads gets no window (outcome.before → null)
        const outcome = decision !== 'deny' && name === 'run_command' && !config.runCommand && approve.outcome ? approve.outcome : null;
        let win = null;
        if (outcome) {
          try {
            win = await outcome.before(tc.id, { tool: name, details });
          } catch {
            win = null;
          }
        }
        // (allowed: a key file got its warning first, approvals.js builtin:keys — keys: the tool may use it)
        res = decision === 'deny'
          ? { ok: false, output: reason || 'The user denied this action. Do not retry it; ask the user or choose another approach.', summary: reason ? 'stopped by a prohibition' : 'denied by user' }
          : await guarded(name, args, () => (name === 'run_command' && config.runCommand ? config.runCommand(args, signal) : executeTool(name, args, config.workspace, signal, { ...toolOpts, keys: true })));
        if (win) {
          // the files it changed go into the record and the LOG; a protected one waits on the warning, and what was
          // decided is added to the result the model reads
          try {
            const more = await outcome.after(tc.id, { signal });
            if (more) res = { ...res, output: `${res.output}${more}` };
          } catch {
            /* the result as it is */
          }
        }
        if (decision !== 'deny' && config.afterTool) {
          try {
            const more = await config.afterTool(name, args, res);
            if (more) res = { ...res, output: `${res.output}${more}` };
          } catch {
            /* nothing added */
          }
        }
      } else {
        // a read: prohibitions that stop reading a path ask first
        const op = check ? readOpOf(name, args, config.workspace) : null;
        let reason = null;
        const decision = op ? await check({ id: tc.id, tool: name, emit, signal, details: { target: op.target, preview: op.target, risk: 'low', op: op.op, ...(why ? { why } : {}) }, onBlocked: (x) => (reason = x) }) : null;
        res = decision === 'deny' ? { ok: false, output: reason || 'Stopped by a prohibition.', summary: 'stopped by a prohibition' } : await executeTool(name, args, config.workspace, signal, { ...toolOpts, keys: !!op });
      }
      res = nudge(tc, res);
      emit({ type: 'tool.result', id: tc.id, ok: res.ok, summary: res.summary, output: res.output.slice(0, 4000), ms: Date.now() - started });
      if (wfId) emit({ type: 'workflow.update', id: wfId, phaseId: 'p1', memberId: tc.id, status: res.ok ? 'done' : 'failed' });
      return { role: 'tool', tool_call_id: tc.id, content: res.output };
    };
    // the equipment's two tools: looking a tool up (a bag search on stage), and running one. The card and
    // the BOSS show the equipment's own tool ("github/create_issue"), with its emblem; ALWAYS is per tool.
    const runEquip = async (tc) => {
      const name = tc.function.name;
      let a = {};
      try {
        a = JSON.parse(tc.function.arguments || '{}') || {};
      } catch {
        a = null;
      }
      const started = Date.now();
      const finish = (r0) => {
        const res = nudge(tc, r0);
        emit({ type: 'tool.result', id: tc.id, ok: res.ok, summary: res.summary, output: res.output.slice(0, 4000), ms: Date.now() - started, ...(Array.isArray(res.images) && res.images.length ? { images: res.images } : {}) });
        if (wfId) emit({ type: 'workflow.update', id: wfId, phaseId: 'p1', memberId: tc.id, status: res.ok ? 'done' : 'failed' });
        return { role: 'tool', tool_call_id: tc.id, content: res.output };
      };
      if (name === 'equipment_tools') {
        emit({ type: 'tool.call', id: tc.id, name, args: tc.function.arguments, card: { act: 'rummage', rarity: 1 } });
        if (wfId) emit({ type: 'workflow.update', id: wfId, phaseId: 'p1', memberId: tc.id, status: 'running' });
        if (!kit) return finish({ ok: false, output: 'No equipment is equipped.', summary: 'no equipment' });
        if (!a) return finish({ ok: false, output: 'invalid JSON arguments', summary: 'bad args' });
        return finish(await kit.find(a, signal));
      }
      const r = kit && a ? kit.resolve(a.tool) : null;
      if (!r) {
        emit({ type: 'tool.call', id: tc.id, name, args: tc.function.arguments });
        return finish({ ok: false, output: !a ? 'invalid JSON arguments' : `Unknown equipment tool "${String(a.tool || '')}". Call equipment_tools to see the tools.`, summary: 'unknown tool' });
      }
      const inner = a.arguments && typeof a.arguments === 'object' ? a.arguments : {};
      emit({ type: 'tool.call', id: tc.id, name: r.full, args: JSON.stringify(inner), equip: r.equip, card: r.card });
      const details = { target: r.full, preview: `${r.full}\n${JSON.stringify(inner, null, 2)}`.slice(0, 2000), risk: 'medium', equip: r.equip };
      const decision = await approve({ id: tc.id, tool: `use_equipment:${r.full}`, emit, signal, details });
      if (decision === 'deny') return finish({ ok: false, output: 'The user denied this action. Do not retry it; ask the user or choose another approach.', summary: 'denied by user' });
      return finish(await kit.call(r.full, inner, signal));
    };
    // request_prohibition_change: the change as the prohibitions file before and after. It is a write to that
    // file, so the built-in prohibition shows it on the warning with its diff; allowed once, it is saved (made again
    // from the file as it is then, so nothing written in between is lost)
    const runRuleChange = async (tc) => {
      const started = Date.now();
      emit({ type: 'tool.call', id: tc.id, name: tc.function.name, args: tc.function.arguments });
      const done = (r0) => {
        const res = nudge(tc, r0);
        emit({ type: 'tool.result', id: tc.id, ok: res.ok, summary: res.summary, output: res.output.slice(0, 4000), ms: Date.now() - started });
        return { role: 'tool', tool_call_id: tc.id, content: res.output };
      };
      let a = null;
      try {
        a = JSON.parse(tc.function.arguments || '{}') || {};
      } catch {
        return done({ ok: false, output: 'invalid JSON arguments', summary: 'bad args' });
      }
      const root = rootOf(config.workspace);
      let p;
      try {
        p = proposeChange(root, a);
      } catch (err) {
        return done({ ok: false, output: `The change can't be made: ${ruleError(err)}`, summary: 'bad request' });
      }
      const details = {
        target: '.crunch-code/prohibitions.json',
        note: String(a.reason || '').slice(0, 300),
        preview: lineDiff(p.before, p.after).slice(0, 4000),
        risk: 'medium',
        op: { kind: 'write', paths: [fileOf(root)], cwd: config.workspace, change: { type: 'proposal', before: p.before, after: p.after } },
        ...(a.reason || why ? { why: String(a.reason || why).slice(0, 600) } : {}),
      };
      let reason = null;
      const decision = await approve({ id: tc.id, tool: 'request_prohibition_change', emit, signal, details, onBlocked: (x) => (reason = x) });
      if (decision === 'deny') {
        const own = !!reason && /own version/.test(reason);
        return done({ ok: false, output: own ? reason : 'The user did not make this change to the prohibitions. Do not try another way to do it; ask the user if it matters.', summary: own ? 'user saved their own version' : 'denied by user' });
      }
      try {
        const fresh = proposeChange(root, a);
        saveFileText(root, fresh.after);
        return done({ ok: true, output: `The user accepted the change (${fresh.action}): ${fresh.item.id} — ${fresh.item.text}`, summary: `${fresh.action} ${fresh.item.id}` });
      } catch (err) {
        return done({ ok: false, output: `The change could not be saved: ${ruleError(err)}`, summary: 'not saved' });
      }
    };
    const results = [];
    if (gated) {
      for (const tc of assistant.tool_calls) {
        results.push(await runOne(tc));
        if (signal.aborted) break;
      }
    } else {
      results.push(...(await Promise.all(assistant.tool_calls.map(runOne))));
    }
    if (wfId) {
      emit({ type: 'workflow.update', id: wfId, phaseId: 'p1', status: 'done' });
      emit({ type: 'workflow.end', id: wfId, status: 'done' });
    }
    // the pictures a tool gave (_images) follow the results as one user message, for this turn only: the session
    // keeps the tool's words, not the pictures
    const pics = results.flatMap((m) => (m && Array.isArray(m._images) ? m._images : []));
    const plain = results.map((m) => {
      if (!m || !m._images) return m;
      const { _images, ...rest } = m; // eslint-disable-line no-unused-vars
      return rest;
    });
    convo.push(...plain);
    if (pics.length) convo.push({ role: 'user', content: [{ type: 'text', text: `The picture(s) your tool returned: ${pics.map((p) => p.name || 'picture').join(', ')}` }, ...pics.map((p) => ({ type: 'image_url', image_url: { url: `data:${p.mimeType || 'image/png'};base64,${p.data}` }, _name: p.name || 'picture' }))] });
    committed.push(...plain);
    emit({ type: 'step.end', step });
    if (signal.aborted) break;
  }

  emit({ type: 'turn.end', messages: committed, ...(stepLimitReached ? { stepLimitReached: true } : {}) });
}
