// A stand-in for the `claude` CLI that speaks its stream-json protocol, so the tests can drive a
// "Claude Code" session without calling the real one. Behaviour:
//   claude --version                 → 9.9.9 (Claude Code)
//   claude auth status --json        → signed in (FAKE_CLAUDE_LOGGED_OUT=1 → signed out)
//   claude -p --input-format stream-json …
//     initialize                     → a model list
//     one user message               → thinking, text, a Bash tool call that asks permission
//                                      (can_use_tool), its result, a final answer, a result
//     the answer reports which flags it got (resume id, appended prompt) so tests can check them
//     markers in the prompt slow it down, to look at the waiting screens: [hidden-think:ms] (a thinking
//     block with no text), [slow-tooluse:ms] (a pause before the tool call), [slow-tool:ms] (a long command),
//     [many-tools:n] (n more Read calls: a long turn)
//     [read-image] in the prompt: a Read of a picture outside the work folder, its tool_result carrying the picture
//     (scripts/fixtures/sample.jpg, base64), as Claude Code does; [read-image-big]: a picture over the LOG's 5 MB
//     limit
//     [prohibit] in the prompt: three tool calls a prohibition may stop (Bash "git add -A …", Read .env, Write
//     AGENTS.md), each first through the PreToolUse hook registered in initialize (hook_callback), then — when the
//     hook decided nothing — through can_use_tool (Read never asks, as in Claude Code); [prohibit-nohook]: the same
//     without the hook (an older CLI). The answer says what each one got
//   claude -p … --json-schema <schema> --disallowedTools <list>   (the orchestrator's planner / reviewer)
//     one user message               → asks to Write once (must come back denied: READ), then a
//                                      result with structured_output: a plan, verdicts for every
//                                      "### tN" in the prompt, or specs
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};

if (argv[0] === '--version') {
  console.log('9.9.9 (Claude Code)');
  process.exit(0);
}
if (argv[0] === 'auth' && argv[1] === 'status') {
  const loggedIn = process.env.FAKE_CLAUDE_LOGGED_OUT !== '1';
  console.log(JSON.stringify({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none', apiProvider: 'firstParty', email: 'someone@example.com', orgName: 'Example Org', subscriptionType: loggedIn ? 'max' : null }));
  process.exit(0);
}
if (argv[0] === 'auth') process.exit(0);
// "claude -p /usage": the plan usage text (with an e-mail and an organization line the page must never get)
if (argv[0] === '-p' && argv[1] === '/usage') {
  console.log(['You are currently using your subscription to power your Claude Code usage', '', 'Current session: 12% used · resets 3pm (Asia/Tokyo)', 'Current week (all models): 47% used · resets Dec 1, 12:59pm (Asia/Tokyo)', 'Current week (Fable): 91% used · resets Dec 1, 12:59pm (Asia/Tokyo)', 'Signed in as someone@example.com', 'Organization: Example Org', '', "What's contributing to your usage?", '  96%  Start fresh when you switch tasks'].join('\n'));
  process.exit(0);
}

const session = flag('--resume') || 'fake-session-1';
const appended = flag('--append-system-prompt') || '';
const model = flag('--model') || 'default';
const schemaArg = flag('--json-schema');
const disallowed = flag('--disallowedTools') || '';
let pendingPermission = null;
let interrupted = false;
let hookIds = []; // the PreToolUse callback ids the client registered in initialize
const waits = new Map(); // control request id → resolve(response) ([prohibit])
const ask = (id, request) =>
  new Promise((resolve) => {
    waits.set(id, resolve);
    out({ type: 'control_request', request_id: id, request });
  });

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === 'control_request' && msg.request.subtype === 'initialize') {
    const pre = msg.request.hooks && Array.isArray(msg.request.hooks.PreToolUse) ? msg.request.hooks.PreToolUse : [];
    hookIds = pre.flatMap((m) => (m && Array.isArray(m.hookCallbackIds) ? m.hookCallbackIds : []));
    out({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: msg.request_id,
        response: {
          commands: [],
          models: [
            { value: 'default', displayName: 'Default (recommended)', description: 'Fake Opus', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
            { value: 'sonnet', displayName: 'Sonnet', description: 'Fake Sonnet', supportsEffort: false },
          ],
          account: { email: 'someone@example.com', subscriptionType: 'max' },
        },
      },
    });
    return;
  }
  if (msg.type === 'control_request' && msg.request.subtype === 'interrupt') {
    interrupted = true;
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'interrupted', session_id: session, usage: {} });
    process.exit(0);
  }
  if (msg.type === 'control_response' && msg.response && waits.has(msg.response.request_id)) {
    const resolve = waits.get(msg.response.request_id);
    waits.delete(msg.response.request_id);
    resolve(msg.response.response || {});
    return;
  }
  if (msg.type === 'control_response' && pendingPermission) {
    const r = msg.response && msg.response.response;
    const resolve = pendingPermission;
    pendingPermission = null;
    resolve(r && r.behavior === 'allow');
    return;
  }
  if (msg.type === 'user' && schemaArg) {
    const content = msg.message.content;
    const prompt = typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
    let schema = {};
    try {
      schema = JSON.parse(schemaArg);
    } catch {
      schema = {};
    }
    out({ type: 'system', subtype: 'init', session_id: session, model, tools: ['Read', 'Grep'] });
    const ev = (event) => out({ type: 'stream_event', event, session_id: session, parent_tool_use_id: null });
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'text' } });
    ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Thinking it through. ' } });
    ev({ type: 'content_block_stop', index: 0 });
    // a write the planner should never get: the harness has to answer it "deny"
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_w', name: 'Write', input: { file_path: 'PLAN.md', content: 'plan' } }] }, parent_tool_use_id: null, session_id: session });
    const allowed = await new Promise((resolve) => {
      pendingPermission = resolve;
      out({ type: 'control_request', request_id: 'perm-w', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'PLAN.md', content: 'plan' }, tool_use_id: 'toolu_w' } });
    });
    if (interrupted) return;
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_w', content: allowed ? 'written' : 'denied', is_error: !allowed }] }, parent_tool_use_id: null, session_id: session });
    const props = schema.properties || {};
    let value = {};
    if (props.verdicts) {
      const ids = [...prompt.matchAll(/^### (t\d+)/gm)].map((m) => m[1]);
      value = { verdicts: ids.map((id) => ({ taskId: id, success: true, score: 0.8, reason: 'fake claude says ok' })), report: `Fake Claude report | denied=${!allowed}` };
    } else if (props.summary) {
      value = {
        summary: `fake claude plan | denied=${!allowed} | disallowed=${disallowed}`,
        tasks: [
          { id: 'a', type: 'research', title: 'Scout the code (fake claude)', spec: 'Find the files that matter.' },
          { id: 'b', type: 'implement', title: 'Build it (fake claude)', spec: 'Make the change.', dependsOn: ['a'], files: ['fake.txt'] },
        ],
      };
    } else if (props.tasks) {
      value = { tasks: [...prompt.matchAll(/^- (t\d+) ·/gm)].map((m) => ({ id: m[1], spec: `fake spec for ${m[1]}` })) };
    }
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done', structured_output: value, session_id: session, usage: { input_tokens: 300, output_tokens: 80, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
    return;
  }
  if (msg.type === 'user') {
    const content = msg.message.content;
    const prompt = typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
    const images = Array.isArray(content) ? content.filter((b) => b.type === 'image').length : 0;
    out({ type: 'system', subtype: 'init', session_id: session, model, tools: ['Read', 'Bash', 'Edit'] });
    if (prompt.includes('[prohibit')) {
      const useHook = !prompt.includes('[prohibit-nohook]') && hookIds.length > 0;
      const steps = [];
      const reasons = [];
      const tryTool = async (id, name, input) => {
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null, session_id: session });
        let decision = null;
        let reason = '';
        if (useHook) {
          const r = await ask(`hook-${id}`, { subtype: 'hook_callback', callback_id: hookIds[0], input: { hook_event_name: 'PreToolUse', tool_name: name, tool_input: input, tool_use_id: id }, tool_use_id: id });
          const h = r && r.hookSpecificOutput;
          decision = h ? h.permissionDecision || null : null;
          reason = h ? h.permissionDecisionReason || '' : '';
        }
        let ok;
        if (decision === 'allow') ok = true;
        else if (decision === 'deny') ok = false;
        else if (name === 'Read') ok = true;
        else {
          const r = await ask(`perm-${id}`, { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id });
          ok = r.behavior === 'allow';
          if (!ok) reason = r.message || '';
        }
        if (interrupted) return;
        out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: ok ? 'done' : reason || 'denied', is_error: !ok }] }, parent_tool_use_id: null, session_id: session });
        steps.push(`${name}:${decision || 'none'}:${ok ? 'ran' : 'stopped'}`);
        if (reason) reasons.push(reason);
      };
      await tryTool('toolu_p1', 'Bash', { command: 'git add -A && git commit -m wip', description: 'stage everything and commit' });
      await tryTool('toolu_p2', 'Read', { file_path: '.env' });
      await tryTool('toolu_p3', 'Write', { file_path: 'AGENTS.md', content: 'changed\n' });
      if (interrupted) return;
      const answer = `prohibit | hooks=${hookIds.length ? 'yes' : 'no'} | ${steps.join(' | ')} | reasons=${reasons.join(' / ')} | prohibitions=${appended.includes('# Rules and prohibitions') ? 'yes' : 'no'}`;
      out({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] }, parent_tool_use_id: null, session_id: session });
      out({ type: 'result', subtype: 'success', is_error: false, result: answer, session_id: session, usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
      return;
    }
    // "[limit]" in the prompt: the plan's 5-hour window is nearly used up (said twice: the harness says it once)
    if (prompt.includes('[limit]')) for (let i = 0; i < 2; i++) out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.91, resetsAt: 1900000000 }, session_id: session });
    const ev = (event) => out({ type: 'stream_event', event, session_id: session, parent_tool_use_id: null });
    ev({ type: 'message_start', message: { usage: { input_tokens: 120 } } });
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } });
    // "[hidden-think]" in the prompt: the thinking text never comes (as with Opus 5.5), only a pause
    // ("[hidden-think:9000]": a pause of 9 s, to look at the screen while it waits)
    const hidden = /\[hidden-think(?::(\d+))?\]/.exec(prompt);
    if (hidden) await new Promise((r) => setTimeout(r, Math.min(120000, Number(hidden[1]) || 300)));
    else ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Look at the folder first.' } });
    ev({ type: 'content_block_stop', index: 0 });
    ev({ type: 'content_block_start', index: 1, content_block: { type: 'text' } });
    ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Checking. ' } });
    ev({ type: 'content_block_stop', index: 1 });
    // "[slow-tooluse:6000]": 6 s pass between the text and the tool call (the model writes a long tool input)
    const slowUse = /\[slow-tooluse:(\d+)\]/.exec(prompt);
    if (slowUse) await new Promise((r) => setTimeout(r, Math.min(120000, Number(slowUse[1]) || 0)));
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Checking. ' }, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo hi', description: 'say hi' } }] }, parent_tool_use_id: null, session_id: session });
    // a subagent's message must not show up in the main transcript
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'SUBAGENT NOISE' }] }, parent_tool_use_id: 'toolu_task', session_id: session });
    const allowed = await new Promise((resolve) => {
      pendingPermission = resolve;
      out({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo hi', description: 'say hi' }, tool_use_id: 'toolu_1' } });
    });
    if (interrupted) return;
    // "[slow-tool:40000]": the allowed command runs 40 s before its result comes (a long Bash)
    const slow = /\[slow-tool:(\d+)\]/.exec(prompt);
    if (allowed && slow) await new Promise((r) => setTimeout(r, Math.min(300000, Number(slow[1]) || 0)));
    if (interrupted) return;
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: allowed ? 'hi' : 'The user denied this action.', is_error: !allowed }] }, parent_tool_use_id: null, session_id: session });
    // "[read-image]" / "[read-image-big]": Read of a picture (no permission asked, as for Read); the result is the
    // picture itself, the way Claude Code returns an image file to the model
    for (const [mark, id] of [['[read-image]', 'toolu_img'], ['[read-image-big]', 'toolu_imgbig']]) {
      if (!prompt.includes(mark)) continue;
      const big = id === 'toolu_imgbig';
      const file = big ? '/elsewhere/huge-photo.png' : '/elsewhere/screens/shot.jpg';
      const data = big ? Buffer.alloc(5.5 * 1024 * 1024, 7).toString('base64') : fs.readFileSync(new URL('./sample.jpg', import.meta.url)).toString('base64');
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: file } }] }, parent_tool_use_id: null, session_id: session });
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'image', source: { type: 'base64', data, media_type: big ? 'image/png' : 'image/jpeg' } }] }] }, parent_tool_use_id: null, session_id: session });
    }
    // "[many-tools:60]": 60 more Read calls (no permission asked, as for Read), a line of text every 10, one
    // every 150 ms ("[many-tools:60:40]": every 40 ms) — a long turn for the LOG
    const many = /\[many-tools:(\d+)(?::(\d+))?\]/.exec(prompt);
    for (let i = 0; many && i < Math.min(400, Number(many[1])); i++) {
      if (interrupted) return;
      await new Promise((r) => setTimeout(r, Number(many[2]) || 150));
      if (i % 10 === 0) {
        ev({ type: 'message_start', message: { usage: { input_tokens: 10 } } });
        ev({ type: 'content_block_start', index: 0, content_block: { type: 'text' } });
        ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `Step ${i / 10 + 1}: reading the next files.\n` } });
        ev({ type: 'content_block_stop', index: 0 });
      }
      const id = `toolu_r${i}`;
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: `src/file${i}.js` } }] }, parent_tool_use_id: null, session_id: session });
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: `line 1 of file${i}\nline 2` }] }, parent_tool_use_id: null, session_id: session });
    }
    // --mcp-config: read the servers it was given and use the first one's "add" tool (asking first), the way
    // Claude Code calls an MCP tool: mcp__<server>__<tool>
    let mcpNote = 'none';
    const mcpFile = flag('--mcp-config');
    if (mcpFile) {
      const cfg = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
      const [server, def] = Object.entries(cfg.mcpServers || {})[0] || [];
      if (server) {
        const tool = `mcp__${server}__add`;
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_m', name: tool, input: { a: 2, b: 3 } }] }, parent_tool_use_id: null, session_id: session });
        const ok = await new Promise((resolve) => {
          pendingPermission = resolve;
          out({ type: 'control_request', request_id: 'perm-m', request: { subtype: 'can_use_tool', tool_name: tool, input: { a: 2, b: 3 }, tool_use_id: 'toolu_m' } });
        });
        if (interrupted) return;
        out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_m', content: ok ? '5' : 'denied', is_error: !ok }] }, parent_tool_use_id: null, session_id: session });
        mcpNote = `${server}:${path.basename(String(def.command))}:${(def.args || []).length}args:token=${def.env && def.env.FAKE_TOKEN ? 'yes' : 'no'}:mcpAllowed=${ok}`;
      }
    }
    const answer = `Done: ${prompt} | allowed=${allowed} | resume=${flag('--resume') || 'none'} | model=${model} | effort=${flag('--effort') || 'none'} | images=${images} | rules=${appended.includes('ADHD readers') ? 'yes' : 'no'} | mcp=${mcpNote} | adddir=${flag('--add-dir') || 'none'} | scratch=${appended.includes('# Scratch folder') ? 'yes' : 'no'} | edit=${appended.includes('# Changing files') ? 'yes' : 'no'}`;
    ev({ type: 'message_start', message: { usage: { input_tokens: 40 } } });
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'text' } });
    ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } });
    ev({ type: 'content_block_stop', index: 0 });
    out({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] }, parent_tool_use_id: null, session_id: session });
    out({ type: 'result', subtype: 'success', is_error: false, result: answer, session_id: session, usage: { input_tokens: 160, output_tokens: 42, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 } });
  }
});
rl.on('close', () => process.exit(0));
