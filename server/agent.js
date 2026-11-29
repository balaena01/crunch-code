import http from 'node:http';
import https from 'node:https';
import { TOOL_DEFS, executeTool, needsApproval, describeForApproval } from './tools.js';
import { messageTokens, splitAttachments } from './tokens.js';
import { requestApproval } from './approvals.js';
import { systemPrompt, splitTurn, toolsTokens, apiMessages, reminder } from './prompt.js';
import { envOf } from './env.js';

// How long a model may stay silent (Issue #5): before its first byte, and between two pieces of the stream
// once it is talking. Keep-alive lines count as talking. CRUNCH_FIRST_BYTE_TIMEOUT / CRUNCH_STREAM_IDLE_TIMEOUT
// (seconds) change them, for slow local models.
const secs = (name, d) => Math.max(5, Number(envOf(name)) || d) * 1000;
const FIRST_BYTE_MS = secs('FIRST_BYTE_TIMEOUT', 180);
const IDLE_MS = secs('STREAM_IDLE_TIMEOUT', 90);
// a turn error with a key, worded in the reader's language by the session (sessions.js)
const keyed = (key, vars, text) => Object.assign(new Error(text), { key, vars });

// Streams one chat-completions request. Calls onFirst at the first generated token
// (the end of prefill) and onDelta for reasoning/content chunks.
function streamCompletion({ config, body, signal, onFirst, onDelta }) {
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
        quiet(IDLE_MS, 'err.model.silent');
        if (res.statusCode !== 200) {
          let errBody = '';
          res.on('data', (c) => (errBody += c));
          res.on('end', () => fail(new Error(`HTTP ${res.statusCode}: ${errBody.slice(0, 600)}`)));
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
  const r = await streamCompletion({ config, body, signal, onFirst: () => {}, onDelta });
  return { content: r.content || '', reasoning: r.reasoning || '', usage: r.usage };
}

export async function runAgentTurn({ config, messages, emit, signal, approve = requestApproval }) {
  const isDeepSeek = /deepseek/i.test(config.baseURL);
  const sys = { role: 'system', content: systemPrompt({ workspace: config.workspace, replyLang: config.replyLang, permission: config.permission }) };
  const convo = [sys, ...messages];
  const committed = [];
  const sysTokens = messageTokens(sys);
  const toolTokens = toolsTokens();
  // AGENTS.md / environment reminders added this turn are new to the cache; older ones are history
  const { prior, fresh } = splitTurn(messages);
  const priorTokens = prior.reduce((s, m) => s + messageTokens(m), 0);
  const ctxTokens = fresh.reduce((s, m) => s + messageTokens(m), 0);
  const lastSplit = splitAttachments(messages[messages.length - 1]);

  emit({ type: 'turn.start' });
  if (!config.vision && lastSplit.images) {
    emit({ type: 'notice', level: 'warn', key: 'srv.notice.imagesDropped', vars: { n: lastSplit.images }, message: `images not sent: this model has no image input (${lastSplit.images})` });
  }

  // One step past the limit is reached only when the last allowed step still called tools. That
  // step sends no tools and asks for the answer, so the turn never ends on a bare tool result
  // (an orchestrator worker's report is its last text; without it the task had no summary).
  for (let step = 1; step <= config.maxSteps + 1; step++) {
    const last = step > config.maxSteps;
    if (last) {
      convo.push({ role: 'user', content: reminder(`Step limit reached (${config.maxSteps} steps). Tools are no longer available: do not call any tool. Write your final answer now from what you found so far, in the reply format you were given, and say what is left undone.`) });
    }
    emit({ type: 'step.start', step });
    const freshTokens = convo.slice(1 + messages.length - 1).reduce((s, m) => s + messageTokens(m), 0);
    const warm = step > 1 || prior.length > 0;
    // Prefix caching means the stable head (system, tools, earlier history) is usually a cache hit.
    emit({
      type: 'prefill.start',
      segments: [
        { label: 'SYSTEM', tokens: sysTokens, cached: warm },
        ...(last ? [] : [{ label: 'TOOLS', tokens: toolTokens, cached: warm }]),
        { label: 'HISTORY', tokens: priorTokens, cached: true },
        ...(ctxTokens ? [{ label: 'CONTEXT', tokens: ctxTokens, cached: step > 1 }] : []),
        ...(step === 1 && lastSplit.attach ? [{ label: 'ATTACH', tokens: lastSplit.attach, cached: false }] : []),
        { label: step === 1 ? 'PROMPT' : 'RESULTS', tokens: step === 1 ? lastSplit.prompt : freshTokens, cached: false },
      ],
    });

    const body = {
      model: config.model,
      messages: apiMessages(convo, config.vision).messages,
      ...(last ? {} : { tools: TOOL_DEFS }),
      stream: true,
      stream_options: { include_usage: true },
    };
    // a model that declares reasoning levels gets the session's chosen effort ("off" sends nothing)
    if (config.effort && config.effort !== 'off') body.reasoning_effort = config.effort;
    let prefillDone = false;
    let thinkingOpen = false;
    const r = await streamCompletion({
      config,
      body,
      signal,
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
    if (!prefillDone) emit({ type: 'prefill.end' });
    if (thinkingOpen) emit({ type: 'thinking.end' });

    if (r.usage) {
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
    if (toolCalls.length) {
      assistant.tool_calls = toolCalls.map((tc, i) => ({
        id: tc.id || `call_${step}_${i}`,
        type: 'function',
        function: { name: tc.name, arguments: tc.arguments || '{}' },
      }));
    }
    // DeepSeek thinking mode wants reasoning echoed back inside the same tool loop, not across turns.
    convo.push(isDeepSeek && r.reasoning && toolCalls.length ? { ...assistant, reasoning_content: r.reasoning } : assistant);
    committed.push(assistant);

    if (!toolCalls.length) {
      emit({ type: 'step.end', step });
      break;
    }

    // Mutating tools wait for approval and then run one at a time; read-only batches run in
    // parallel and are presented as a one-phase workflow.
    const gated = assistant.tool_calls.some((tc) => needsApproval(tc.function.name));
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
      const args = tc.function.arguments;
      emit({ type: 'tool.call', id: tc.id, name, args });
      if (wfId) emit({ type: 'workflow.update', id: wfId, phaseId: 'p1', memberId: tc.id, status: 'running' });
      const started = Date.now();
      let res;
      if (needsApproval(name)) {
        const details = await describeForApproval(name, args, config.workspace);
        const decision = await approve({ id: tc.id, tool: name, emit, signal, details });
        res = decision === 'deny'
          ? { ok: false, output: 'The user denied this action. Do not retry it; ask the user or choose another approach.', summary: 'denied by user' }
          : await executeTool(name, args, config.workspace, signal);
      } else {
        res = await executeTool(name, args, config.workspace, signal);
      }
      emit({ type: 'tool.result', id: tc.id, ok: res.ok, summary: res.summary, output: res.output.slice(0, 4000), ms: Date.now() - started });
      if (wfId) emit({ type: 'workflow.update', id: wfId, phaseId: 'p1', memberId: tc.id, status: res.ok ? 'done' : 'failed' });
      return { role: 'tool', tool_call_id: tc.id, content: res.output };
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
    convo.push(...results);
    committed.push(...results);
    emit({ type: 'step.end', step });
    if (signal.aborted) break;
  }

  emit({ type: 'turn.end', messages: committed });
}
