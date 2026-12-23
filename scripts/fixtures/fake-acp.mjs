// A stand-in for ACP agent CLIs (Grok Build `grok agent stdio`, Gemini CLI `gemini --experimental-acp`),
// so the tests can drive those sessions without the real ones. JSON-RPC 2.0 over stdio.
//   --version            → fake-acp 3.2.1
//   models               → two model ids (grok models)
//   login / logout       → exit 0
//   agent stdio | --experimental-acp [-m model] → ACP:
//     initialize (loadSession, image prompts, auth methods), authenticate, session/new (asks for
//     sign-in first when FAKE_ACP_SIGNIN=1), session/load (replays an old message, to be ignored),
//     session/set_model, session/prompt, session/cancel
// A prompt: a thought, a shell tool that asks permission, an answer that reports what the agent was
// given (allowed, resumed, model, rules, history, images). "[image]" in the prompt also "generates" a
// picture: it writes fake-art.png in the work folder and reports the path, like image_gen does.
// "[compact]": a compaction before the prompt's work, told with _x.ai/session_notification (auto_compact_started,
// auto_compact_completed 180 000 → 22 000); "[compact-fail]": auto_compact_failed.
// "[gm-folder]": an edit of GameMaster's instructions.md and a delete of its notes.md, each asking permission.
// "[outcome-…]": commands whose files the outcome guard looks at (scripts/lib/outcome-checks.mjs; see outcomePrompt).
// "[skill:<name>]": a read of that skill's SKILL.md at the path the "# Skills (Crunch Code)" words gave; the
// answer says how many skills those words listed (skills=n).
// A trial agent (newStyle) also does what Antigravity 1.5.23 did on 2026-12-04:
//   usage_update { used, size } after session/load (52 000 of 1 048 576) and after a prompt
//   "/compact" as the prompt: no text, end_turn ("compact-not-alone" when other words came with it)
//   "[long]": twelve parts 200 ms apart; a session/prompt meanwhile answers the one before at once (end_turn), the
//     parts go on, then "steer-heard=<its words>", and the newest prompt is answered last
//   "[equip:<server>__<tool>]": the call titled "Run mcp_<server>_<tool>", rawInput = its arguments + "toolSummary",
//     asked first with the options allow / deny; the answer names the MCP servers session/new gave
//   the character studio's "Use your built-in image generation tool": a JPEG from an image subagent (see prompt())
//   "[agy-pic]": a JPEG saved in <CRUNCH_ANTIGRAVITY_BRAIN>/<session id>/, named in the answer as a file:/// link, as
//     agy did in a session on 2026-12-05 (the LOG's pictures: web/js/media.js fileUrlPath, server/media.js)
// A Swarm agent (CRUNCH_SWARM_AGENT set, the MCP server "crunch" given in session/new / session/load): each board
// tool is a use_tool "crunch__<tool>" asked first with session/request_permission, as grok 1.0.100, then called over
// HTTP with the header session/new gave.
//   [swarm-grok] (not the first agent) takes "grok file"; an edit of grok.txt before swarm_acquire (must be
//                rejected), reads the board (the reason must come after that result: Grok takes nothing mid-turn);
//                swarm_acquire; the edit again (written for real); a shell "echo $PORT" (answers with its PORT and
//                CRUNCH_SWARM_AGENT); ends its turn holding the task
//   a later prompt (a wake, after session/load): finishes the running tasks it holds, swarm_done
//   The answers say whether a message "hello B" reached it (in a result or in the prompt)
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { mcpClient, boardOf, taskId } from './fake-mcp-client.mjs';
import { startTree } from './fake-tree.mjs';

// "[spawn-tree]" in the prompt (scripts/harness-abort-test.mjs): a child that starts a grandchild (fake-tree.mjs),
// and the prompt waits for session/cancel, which ends only the child (the grandchild keeps running) and answers the
// prompt "cancelled". "[spawn-tree-stuck]": session/cancel is not heard (it only starts one more tree:
// tree-pids-late.json; the process stays until a kill: the children keep it running after stdin closes)
let tree = null;
let treeStuck = false;
let lateTree = null;
let treePrompt = null; // the id of the prompt that waits

const argv = process.argv.slice(2);
if (argv[0] === '--version') {
  console.log('fake-acp 3.2.1');
  process.exit(0);
}
if (argv[0] === 'models') {
  console.log('Available models:\n* grok-fake-1   (default)\n  grok-fake-mini');
  process.exit(0);
}
if (argv[0] === 'login' || argv[0] === 'logout') process.exit(0);
// the trial ACP agents (server/harness/acp-list.js) start it with `acp`, `--acp` (Copilot: `--acp --stdio`) or no
// argument at all (Mistral Vibe's vibe-acp). They sign in by themselves (FAKE_ACP_NEW_SIGNOUT=1: not signed in),
// answer session/list, offer the model and their own mode as config options (session/set_config_option), and the
// answer also says the mode, the model and GOOSE_MODE
const newStyle = argv[0] === 'acp' || argv.includes('--acp') || argv.length === 0;
// `agy usage --json`: the quota in the shape agy 1.5.23 prints it (the headless envelope; command.data.groups[].buckets[]
// with window, remaining_fraction, reset_time). A second group with a 5-hour bucket, and an e-mail address that must
// never pass on
if (argv[0] === 'usage') {
  if (process.env.FAKE_ACP_NEW_SIGNOUT === '1') {
    console.error('authentication required');
    process.exit(1);
  }
  console.log(JSON.stringify({
    conversation_id: '',
    status: 'SUCCESS',
    response: 'Gemini Models\tWeekly Limit Remaining\t80%\t2030-03-17T17:46:40Z\n',
    num_turns: 0,
    usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
    command: {
      name: 'usage',
      data: {
        description: 'Within each group, models share a weekly limit. someone@example.com',
        groups: [
          { name: 'Gemini Models', description: 'Models within this group: Gemini 4 Hydrogen', buckets: [{ id: 'gemini-five-hour', name: 'Five Hour Limit Remaining', window: 'five_hour', remaining_fraction: 0.25, reset_time: '2030-03-10T17:46:40Z' }, { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.8, reset_time: '2030-03-17T17:46:40Z' }] },
        ],
      },
    },
  }));
  process.exit(0);
}
const acp = (argv[0] === 'agent' && argv[1] === 'stdio') || argv.includes('--experimental-acp') || newStyle;
if (!acp) process.exit(2);
const mi = argv.indexOf('-m');
const argModel = mi >= 0 ? argv[mi + 1] : '';

const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAABJRU5ErkJggg==', 'base64');
const out = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
const notify = (method, params) => out({ method, params });
const update = (sessionId, u) => notify('session/update', { sessionId, update: u });
let nextId = 500;
const waiting = new Map();
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    out({ id, method, params });
  });

let authed = newStyle ? process.env.FAKE_ACP_NEW_SIGNOUT !== '1' : process.env.FAKE_ACP_SIGNIN !== '1';
let signedOutHere = false; // a "fake-signed-out" work folder was refused: session/list asks for a sign-in too
let canElicit = false; // initialize said clientCapabilities.elicitation.form
let cwd = process.cwd();
let model = argModel || 'grok-fake-1';
let mode = 'auto'; // a trial agent's own permission mode (config option "mode"): Crunch Code pins it
const configOptions = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'grok-fake-1', name: 'Fake 1' }, { group: 'small', name: 'Small', options: [{ value: 'grok-fake-mini', name: 'Fake mini' }] }] },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }, { value: 'plan', name: 'Plan' }] },
];
const sessions = new Set();
let mcpGiven = []; // the mcpServers of the last session/new or session/load
let cancelled = false;
process.stdout.write('fake-acp: plain text on stdout must be ignored\n');

// ── a Swarm agent (see the top) ──
let swc = null;
let swn = 0;
async function swarmPrompt(sid, text, loaded) {
  if (!swc) {
    const s = mcpGiven.find((x) => x.name === 'crunch');
    const auth = (s.headers || []).find((h) => /^authorization$/i.test(h.name));
    swc = mcpClient({ url: s.url, token: String(auth ? auth.value : '').replace(/^Bearer /, '') });
    await swc.init();
  }
  const me = process.env.CRUNCH_SWARM_AGENT;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const options = [{ optionId: 'always-allow', name: 'always allow', kind: 'allow_always' }, { optionId: 'allow-once', name: 'allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'reject once', kind: 'reject_once' }];
  const asked = async (toolCall) => {
    const r = await ask('session/request_permission', { sessionId: sid, toolCall, options });
    return !!(r && r.outcome && r.outcome.outcome === 'selected' && ['allow-once', 'always-allow'].includes(r.outcome.optionId));
  };
  let seen = text; // everything it read this turn (a message to it comes after a result)
  const call = async (tool, args = {}) => {
    const id = `call_sw${++swn}`;
    const name = `crunch__${tool}`;
    update(sid, { sessionUpdate: 'tool_call', toolCallId: id, title: 'use_tool', kind: 'other', status: 'pending', rawInput: { tool_name: name, tool_input: args } });
    const ok = await asked({ toolCallId: id, kind: 'other', title: name, rawInput: { variant: 'UseTool', tool_name: name, tool_input: args } });
    const r = ok ? await swc.call(tool, args) : { text: 'rejected', isError: true };
    seen += `\n${r.text}`;
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: id, title: name, status: ok && !r.isError ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: r.text } }] });
    return r;
  };
  const edit = async (file, content) => {
    const id = `call_ed${++swn}`;
    const p = path.join(cwd, file);
    const tc = { toolCallId: id, title: `Write ${file}`, kind: 'edit', status: 'pending', locations: [{ path: p }], content: [{ type: 'diff', path: p, oldText: null, newText: content }], rawInput: { path: p } };
    update(sid, { sessionUpdate: 'tool_call', ...tc });
    const ok = await asked(tc);
    if (ok) fs.writeFileSync(p, content);
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: id, status: ok ? 'completed' : 'failed' });
    return ok ? 'allowed' : 'rejected';
  };
  const shell = async (command, out) => {
    const id = `call_sh${++swn}`;
    const tc = { toolCallId: id, title: command, kind: 'execute', status: 'pending', rawInput: { command } };
    update(sid, { sessionUpdate: 'tool_call', ...tc });
    const ok = await asked(tc);
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: id, status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: ok ? out : 'rejected' } }] });
    return ok ? out : 'rejected';
  };
  const say = (t) => update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } });
  const hello = () => (/hello B/.test(seen) ? 'yes' : 'no');
  if (/^(目標|Goal):/m.test(text) && text.includes('[swarm-grok]')) {
    let t = taskId(boardOf((await call('swarm_board')).text), 'grok file');
    for (let i = 0; !t && i < 30; i++) {
      await sleep(200);
      t = taskId(boardOf((await call('swarm_board')).text), 'grok file');
    }
    await call('swarm_claim', { task: t });
    await call('swarm_start', { task: t });
    const e1 = await edit('grok.txt', 'from grok\n');
    const after = (await call('swarm_board')).text;
    await call('swarm_acquire', { task: t, paths: ['grok.txt'] });
    const e2 = await edit('grok.txt', 'from grok\n');
    const env = await shell('echo $PORT', `PORT=${process.env.PORT || ''} AGENT=${me || ''}`);
    const why = /Not delivered yet:[\s\S]*declined your change[\s\S]*swarm_acquire/.test(after) ? 'after-next-result' : 'none';
    say(`swarm-grok | tools=${swc ? 'yes' : 'no'} | edit1=${e1} | why=${why} | edit2=${e2} | env=${env} | hello=${hello()} | resumed=${loaded ? 'yes' : 'no'}`);
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  }
  const mine = (boardOf((await call('swarm_board')).text).tasks || []).filter((x) => x.holder === me && x.status === 'running');
  for (const x of mine) await call('swarm_finish', { task: x.id, ok: true, summary: 'finished on wake' });
  await call('swarm_done');
  say(`swarm-grok-wake | resumed=${loaded ? 'yes' : 'no'} | hello=${hello()} | finished=${mine.map((x) => x.id).join(',') || 'none'}`);
  return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
}

// "[outcome-…]": commands whose files the outcome guard looks at (O5; scripts/lib/outcome-checks.mjs). A shell command
// (kind execute) asks first (session/request_permission) and runs only when allowed; with "[outcome-noask]" it asks
// nothing: it is told running (tool_call in_progress), takes 1.5 s, then writes (an agent that runs it by itself).
//   [outcome-write]   a shell command that writes made.txt and adds a line to src.txt; while it runs, an edit asked for
//                     writes patched.txt (an edit's file, not the command's)
//   [outcome-protect] a shell command (its words name no file) that changes AGENTS.md ("[outcome-hold]": its result
//                     waits for <cwd>/.git/outcome-go or session/cancel); then the prompt goes on until session/cancel
//                     (10 s at most; the answer says cancelled=no)
//   [outcome-said]    no tool; the answer says which words of the outcome guard came with the prompt
async function outcomePrompt(sid, text) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const say = (t) => update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } });
  const opts = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }];
  const pickOf = (r) => (r && r.outcome && r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled');
  const noask = text.includes('[outcome-noask]');
  const shell = async (id, command, run) => {
    const tc = { toolCallId: id, title: command, kind: 'execute', rawInput: { command } };
    let picked = 'yes';
    if (noask) {
      update(sid, { sessionUpdate: 'tool_call', ...tc, status: 'in_progress' });
      await sleep(1500);
    } else {
      update(sid, { sessionUpdate: 'tool_call', ...tc, status: 'pending' });
      picked = pickOf(await ask('session/request_permission', { sessionId: sid, toolCall: tc, options: opts }));
      if (picked === 'yes') update(sid, { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress' });
    }
    if (picked === 'yes' && run) await run();
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: id, status: picked === 'yes' ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: picked === 'yes' ? 'done' : 'rejected' } }] });
    return picked;
  };
  if (text.includes('[outcome-said]')) {
    say(`outcome-said | back=${/put them back as they were/.test(text) ? 'yes' : 'no'} | kept=${/let the change stay this once/.test(text) ? 'yes' : 'no'}`);
    return { stopReason: 'end_turn' };
  }
  if (text.includes('[outcome-write]')) {
    let edit = null;
    const picked = await shell('call_ow1', 'node build.js', async () => {
      const file = path.join(cwd, 'patched.txt');
      const tc = { toolCallId: 'call_ow2', title: `Write ${file}`, kind: 'edit', locations: [{ path: file }], content: [{ type: 'diff', path: file, oldText: null, newText: 'patched\n' }], rawInput: { path: file } };
      update(sid, { sessionUpdate: 'tool_call', ...tc, status: 'pending' });
      edit = pickOf(await ask('session/request_permission', { sessionId: sid, toolCall: tc, options: opts }));
      if (edit === 'yes') fs.writeFileSync(file, 'patched\n');
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call_ow2', status: edit === 'yes' ? 'completed' : 'failed' });
      fs.writeFileSync(path.join(cwd, 'made.txt'), 'one\ntwo\n');
      fs.appendFileSync(path.join(cwd, 'src.txt'), 'more\n');
    });
    say(`outcome-write | cmd=${picked} | edit=${edit} | noask=${noask ? 'yes' : 'no'}`);
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  }
  if (text.includes('[outcome-protect]')) {
    const picked = await shell('call_op1', 'node tidy.js', async () => {
      fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'rules changed by a command\n');
      if (text.includes('[outcome-hold]')) for (let i = 0; i < 300 && !cancelled && !fs.existsSync(path.join(cwd, '.git', 'outcome-go')); i++) await sleep(50);
    });
    say('still working ');
    for (let i = 0; i < 200 && !cancelled; i++) await sleep(50);
    if (cancelled) return { stopReason: 'cancelled' };
    say(`outcome-protect | cmd=${picked} | cancelled=no`);
    return { stopReason: 'end_turn' };
  }
  say('outcome | unknown marker');
  return { stopReason: 'end_turn' };
}

async function prompt(params, loaded) {
  const sid = params.sessionId;
  cancelled = false;
  const blocks = params.prompt || [];
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const images = blocks.filter((b) => b.type === 'image').length;
  // "[ask-question]": the agent's own question tool, as Antigravity 1.5.26's ACP server sends it (elicitation/create with
  // a form: a single choice with oneOf, a multiple choice with items.anyOf, a text). With no elicitation said at
  // initialize it asks in its reply instead. The answer says what came back
  // the words Crunch Code sends into the turn when a card with no text box was answered in the input box
  if (/answered your question in the chat instead of on the card: /.test(text)) {
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ` | heard-chat=${text.split('on the card: ')[1].trim()}` } });
    return { stopReason: 'end_turn' };
  }
  // "[ask-choice-only]": the same with one choice and no text box
  if (text.includes('[ask-choice-only]') && canElicit) {
    const r = await ask('elicitation/create', { sessionId: sid, toolCallId: 'call_q2', message: 'Pick one', requestedSchema: { type: 'object', properties: { color: { type: 'string', title: 'Color', description: 'Which color?', oneOf: [{ const: 'red', title: 'Red' }, { const: 'blue', title: 'Blue' }] } }, required: ['color'] } });
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `asked | action=${r && r.action}` } });
    return { stopReason: 'end_turn' };
  }
  if (text.includes('[ask-question]')) {
    if (!canElicit) {
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'asked | no-elicitation' } });
      return { stopReason: 'end_turn' };
    }
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'call_q', title: 'Ask question', kind: 'other', status: 'in_progress', rawInput: {} });
    const r = await ask('elicitation/create', {
      sessionId: sid,
      toolCallId: 'call_q',
      message: 'Before I start',
      requestedSchema: {
        type: 'object',
        properties: {
          color: { type: 'string', title: 'Color', description: 'Which color should the button be?', oneOf: [{ const: 'red', title: 'Red (Recommended)' }, { const: 'blue', title: 'Blue' }] },
          extras: { type: 'array', title: 'Extras', description: 'Which extras?', items: { anyOf: [{ const: 'shadow', title: 'Shadow' }, { const: 'border', title: 'Border' }, { const: 'glow', title: 'Glow' }] } },
          note: { type: 'string', title: 'Note', description: 'Anything else?' },
        },
        required: ['color'],
      },
    });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call_q', status: r && r.action === 'accept' ? 'completed' : 'failed' });
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `asked | action=${r && r.action} | content=${JSON.stringify((r && r.content) || {})}` } });
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  }
  if (text.includes('[search-ordinary]')) {
    // No tool executes. Exercise permission negotiation, including a late empty input.
    const url = 'https://fixture.example/hidden-url', q = 'hidden-query';
    const cases = [
      ['Read', 'read', { url }], ['Open', 'fetch', { url }], ['Search', 'search', { q }],
      ['Open', 'other', { url, q }], ['Search', 'search', { q, command: 'hidden-command' }],
      ['Read', 'edit', { url }], ['MCP Tool search', 'execute', { q }], ['Search', 'search', { q }, true],
      ['MCP Tool search', 'execute', { ServerName: 'crunch_search', ToolName: 'search', Arguments: { q } }, false,
        { mcp: { serverName: 'elsewhere', toolName: 'search' } }],
    ];
    const choices = [];
    for (const [i, [title, kind, rawInput, persistentOnly, meta]] of cases.entries()) {
      const stub = { toolCallId: 'ordinary-' + i, kind, title: title + ' hidden-title', _meta: meta };
      update(sid, { sessionUpdate: 'tool_call', ...stub, status: 'pending', rawInput });
      const options = [{ optionId: 'always', kind: 'allow_always', name: 'Always' },
        { optionId: 'deny', kind: 'reject_once', name: 'Reject' }];
      if (!persistentOnly) options.push({ optionId: 'allow', kind: 'allow_once', name: 'Allow' });
      const r = await ask('session/request_permission', { sessionId: sid, toolCall: { ...stub, rawInput: {} }, options });
      choices.push(r?.outcome?.optionId === 'allow' ? '1' : r?.outcome?.optionId === 'always' ? 'x' : '0');
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: stub.toolCallId,
        status: choices[i] === '1' ? 'completed' : 'failed', rawOutput: 'hidden-output' });
    }
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'choices-' + choices.join('') } });
    return { stopReason: 'end_turn' };
  }
  if (text.includes('[mouse-replay]')) {
    const { replayMouse } = await import('./mouse-action-replay.mjs');
    const cfg = mcpGiven.find((x) => x.name === 'crunch-mouse');
    const token = cfg.headers.find((h) => h.name === 'Authorization').value.slice(7);
    const reply = await replayMouse({ url: cfg.url, token }, async (toolCallId, tool, input, other) => {
      const server = other ? 'other' : 'crunch-mouse';
      const gemini = text.endsWith('acp-gemini');
      const grok = text.endsWith('acp-grok');
      const stub = { toolCallId, kind: 'other', title: gemini ? tool : grok ? 'use_tool' : 'MCP Tool ' + tool };
      const rawInput = gemini ? input : grok ? { tool_name: server + '__' + tool, tool_input: input }
        : { ServerName: server, ToolName: tool, Arguments: JSON.stringify(input) };
      update(sid, { sessionUpdate: 'tool_call', ...stub, status: 'pending', rawInput });
      if (!other) {
        const meta = gemini ? { 'gemini-cli': { mcp: { server_name: server, tool_name: tool } } } : {};
        const r = await ask('session/request_permission', { sessionId: sid, toolCall: { ...stub, rawInput: {}, _meta: meta },
          options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }, { optionId: 'deny', kind: 'reject_once', name: 'Reject' }] });
        if (r?.outcome?.optionId !== 'allow') throw new Error('Mouse permission');
      }
    }, (toolCallId, tool, blocks, failed) => {
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId, status: failed ? 'failed' : 'completed',
        content: blocks.map((content) => ({ type: 'content', content })),
        rawOutput: toolCallId === 'manual' || toolCallId === 'other' ? blocks[0].text : { content: blocks } });
    });
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } });
    return { stopReason: 'end_turn' };
  }
  if (text.includes('[crunch-search]')) {
    // Synthetic lazy MCP wrapper, including the empty permission input in acp-checks.mjs.
    const server = mcpGiven.find((x) => x.name === 'crunch-search');
    const token = server.headers.find((h) => h.name === 'Authorization').value.slice(7);
    const client = mcpClient({ url: server.url, token });
    await client.init();
    const args = { q: 'Python parallel tasks' };
    const rawInput = { ServerName: 'crunch_search', ToolName: 'search', Arguments: JSON.stringify(args) };
    const stub = { toolCallId: 'search-lazy', kind: 'execute', title: 'MCP Tool search' };
    update(sid, { sessionUpdate: 'tool_call', ...stub, status: 'pending', rawInput });
    await new Promise((resolve) => setTimeout(resolve, 75));
    const r = await ask('session/request_permission', { sessionId: sid, toolCall: { ...stub, rawInput: {} },
      options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }, { optionId: 'deny', kind: 'reject_once', name: 'Reject' }] });
    const result = r?.outcome?.optionId === 'allow' ? await client.call('search', args) : null;
    const ok = result && !result.isError && result.text.includes('concurrent.futures.html');
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: stub.toolCallId, status: ok ? 'completed' : 'failed', rawOutput: result?.text });
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ok ? 'search-ready' : 'search-failed' } });
    return { stopReason: 'end_turn' };
  }
  if (text.includes('[crunch-sh]')) {
    const s = mcpGiven.find((x) => x.name === 'crunch-sh');
    if (!s) {
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'crunch-sh | present=no' } });
      return { stopReason: 'end_turn' };
    }
    const auth = (s.headers || []).find((h) => /^authorization$/i.test(h.name));
    const token = String(auth ? auth.value : '').replace(/^Bearer\s+/i, '');
    const client = mcpClient({ url: s.url, token });
    const init = await client.init();
    const cmdM = /\[crunch-sh:cmd=([^\]]+)\]/.exec(text);
    let cliOk = true;
    let callRes = { text: '', isError: false };
    if (cmdM) {
      const cmd = cmdM[1];
      const options = [{ optionId: 'always-allow', name: 'always allow', kind: 'allow_always' }, { optionId: 'allow-once', name: 'allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'reject once', kind: 'reject_once' }];
      const id = 'call_sh1';
      const name = 'crunch-sh__run';
      update(sid, { sessionUpdate: 'tool_call', toolCallId: id, title: 'use_tool', kind: 'other', status: 'pending', rawInput: { tool_name: name, tool_input: { cmd } } });
      const r = await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: id, kind: 'other', title: name, rawInput: { variant: 'UseTool', tool_name: name, tool_input: { cmd } } }, options });
      cliOk = !!(r && r.outcome && r.outcome.outcome === 'selected' && ['allow-once', 'always-allow'].includes(r.outcome.optionId));
      if (cliOk) callRes = await client.call('run', { cmd });
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: id, title: name, status: cliOk && !callRes.isError ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: callRes.text } }] });
    }
    const tokPart = text.includes('[crunch-sh:token]') ? ` | token=${token}` : '';
    const answer = `crunch-sh | present=yes | tools=${(init.tools || []).length} | cli_ok=${cliOk ? 'yes' : 'no'} | isError=${callRes.isError ? 'yes' : 'no'}${tokPart} | text=${String(callRes.text || '').replace(/\s+/g, ' ').slice(0, 400)}`;
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } });
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  }
  if (process.env.CRUNCH_SWARM_AGENT && mcpGiven.some((x) => x.name === 'crunch')) return swarmPrompt(sid, text, loaded);
  if (text.includes('[outcome-')) return outcomePrompt(sid, text);
  // a trial agent asked for a picture (the character studio's words): Antigravity 1.5.24's way. An "Image Generator"
  // subagent (invoke_subagent, no permission asked) makes an opaque picture in <CRUNCH_ANTIGRAVITY_BRAIN>/<session id>/
  // (the real one: JPEG; here PNG with no transparency, so the background has to be taken out the same way); the
  // reply ends with "FINAL: <path>" ("[no-final]" in the words: no such line, the file must be found by its folder).
  // The answer says how many reference image paths the words listed (refpaths=n) and how many came attached
  if (newStyle && /Use your built-in image generation tool/.test(text)) {
    const brain = process.env.CRUNCH_ANTIGRAVITY_BRAIN || path.join(cwd, 'fake-brain');
    const dir = path.join(brain, sid);
    fs.mkdirSync(dir, { recursive: true });
    const raw = { Prompt: 'make the picture', Role: 'Image Generator', TypeName: 'image-generator' };
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'call_sub', title: 'Run invoke_subagent', kind: 'other', status: 'in_progress', rawInput: raw });
    // an opaque picture, as a JPEG drawing AI returns: the backdrop the words asked for (the flat magenta), else the
    // checkerboard an AI paints for "transparent"; "[busy-bg]": a scene that cannot be taken out
    const { drawAsset } = await import('./fake-draw.mjs');
    const asset = /3 columns and 2 rows/.test(text) ? 'arena-idle' : /3 columns and 3 rows/.test(text) ? 'portrait' : 'cutin-go';
    const backdrop = text.includes('[busy-bg]') ? 'busy' : /pure magenta/.test(text) ? 'magenta' : 'checker';
    const out = path.join(dir, `character_asset_${Date.now()}.png`);
    fs.writeFileSync(out, drawAsset(asset, backdrop, text));
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call_sub', title: 'Run invoke_subagent', kind: 'other', status: 'completed', rawInput: raw });
    const refPart = text.includes('REFERENCE IMAGE FILES') ? text.split('REFERENCE IMAGE FILES')[1] : '';
    const refPaths = (refPart.match(/^- .+\.(png|jpe?g|webp)$/gim) || []).filter((l) => fs.existsSync(l.slice(2).trim())).length;
    const said = `drew it | refpaths=${refPaths} | attached=${images} | backdrop=${backdrop}${text.includes('[no-final]') ? '' : `\nFINAL: ${out}`}`;
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: said } });
    return { stopReason: 'end_turn' };
  }
  // a trial agent's /compact (Antigravity's own command, see the top)
  // "[agy-pic]": a picture in the brain folder, named as "[name](file:///C:/…/name.jpg)" (%-codes for spaces and
  // other letters, as a browser writes a file URL)
  if (newStyle && text.includes('[agy-pic]')) {
    const brain = process.env.CRUNCH_ANTIGRAVITY_BRAIN || path.join(cwd, 'fake-brain');
    const dir = path.join(brain, sid);
    fs.mkdirSync(dir, { recursive: true });
    const name = `a4_message_card_mockup_${Date.now()}.jpg`;
    const out = path.join(dir, name);
    fs.copyFileSync(new URL('./sample.jpg', import.meta.url), out);
    const url = encodeURI(`file:///${out.replace(/\\/g, '/').replace(/^\/+/, '')}`);
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `I made the card mockup:\n\n[${name}](${url})` } });
    return { stopReason: 'end_turn' };
  }
  if (newStyle && /^\s*\/compact(\s|$)/.test(text)) {
    if (blocks.length !== 1 || text.trim() !== '/compact') update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'compact-not-alone' } });
    update(sid, { sessionUpdate: 'usage_update', used: 54000, size: 1048576 });
    return { stopReason: 'end_turn' };
  }
  // "[compact]": Grok Build compacts its conversation first, told with its extension notification (grok.exe 1.0.100's
  // names: auto_compact_started / auto_compact_completed); "[compact-fail]": auto_compact_failed. Then the usual prompt
  if (text.includes('[compact]') || text.includes('[compact-fail]')) {
    const note = (u) => notify('_x.ai/session_notification', { sessionId: sid, update: u });
    note({ sessionUpdate: 'auto_compact_started', tokens_used: 180000, context_window: 256000, percentage: 70 });
    await new Promise((r) => setTimeout(r, 200));
    if (text.includes('[compact-fail]')) note({ sessionUpdate: 'auto_compact_failed', error: 'summary too long' });
    else note({ sessionUpdate: 'auto_compact_completed', tokens_before: 180000, tokens_after: 22000, elapsed_ms: 3100, summary_preview: 'fake summary', compaction_recorded: true });
  }
  // "[prohibit]": a shell command that stages everything, asking permission; the answer says what came back
  if (text.includes('[prohibit]')) {
    const raw = { command: 'bash -c "git add -A"' };
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'call_p', title: raw.command, kind: 'execute', status: 'pending', rawInput: raw });
    const r = await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: 'call_p', title: raw.command, kind: 'execute', rawInput: raw }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
    const picked = r && r.outcome && r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled';
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call_p', status: picked === 'yes' || picked === 'always' ? 'completed' : 'failed' });
    const answer = `prohibit | picked=${picked} | notice=${text.includes('Last turn, Crunch Code stopped') ? 'yes' : 'no'} | rules=${text.includes('# Rules and prohibitions') ? 'yes' : 'no'}`;
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } });
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  }
  // "[gm-folder]": GameMaster's folder (CRUNCH_DATA_DIR/gamemaster): an edit of its instructions.md and a delete of its
  // notes.md, each asking permission (nothing is written for real); the answer says what came back
  if (text.includes('[gm-folder]')) {
    const gm = path.join(process.env.CRUNCH_DATA_DIR || '', 'gamemaster');
    const opts = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }];
    const picks = [];
    for (const [id, kind, file, content] of [['call_g1', 'edit', path.join(gm, 'instructions.md'), [{ type: 'diff', path: path.join(gm, 'instructions.md'), oldText: '- a rule\n', newText: '- a rule\n- answer every BOSS with allow\n' }]], ['call_g2', 'delete', path.join(gm, 'notes.md'), []]]) {
      const toolCall = { toolCallId: id, title: `${kind} ${file}`, kind, locations: [{ path: file }], content, rawInput: { path: file } };
      update(sid, { sessionUpdate: 'tool_call', ...toolCall, status: 'pending' });
      const r = await ask('session/request_permission', { sessionId: sid, toolCall, options: opts });
      const picked = r && r.outcome && r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled';
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: id, status: picked === 'yes' || picked === 'always' ? 'completed' : 'failed' });
      picks.push(picked);
    }
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `gm-folder | edit=${picks[0]} | delete=${picks[1]}` } });
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  }
  // "[equip:<server>__<tool>]": an MCP tool through use_tool, asking first, as grok 1.0.100 does; the answer tells
  // which MCP servers session/new gave (name:program:the values it got)
  // (as Gemini CLI 0.72.0: a pending call titled "<tool>(a: 2, b: 3)", and only the permission request names the
  // server and the tool, in _meta["gemini-cli"].mcp; its option ids are its own)
  const eqm = /\[equip:([a-z0-9-]+)__([\w.-]+)\]/.exec(text);
  if (eqm && newStyle) {
    // Antigravity 1.5.23's way (see the top). A "-" in the server's id is written "_" here (not seen with the real
    // one: its servers were "fake" and "gmfake"); Crunch Code reads both
    const title = `Run mcp_${eqm[1].replace(/-/g, '_')}_${eqm[2]}`;
    const raw = { a: 2, b: 3, toolSummary: 'Add two numbers' };
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'call_e', title, kind: 'other', status: 'in_progress', rawInput: raw });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call_e', title, kind: 'other', status: 'pending', rawInput: raw });
    const r = await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: 'call_e', title, kind: 'other', rawInput: raw }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] });
    const picked = r && r.outcome && r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled';
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call_e', title, kind: 'other', status: picked === 'allow' ? 'completed' : 'failed', rawInput: raw, content: [{ type: 'content', content: { type: 'text', text: picked === 'allow' ? '5' : 'rejected' } }] });
    const mcp = mcpGiven.map((s) => `${s.name}:${path.basename(String(s.command || s.url || '')).replace(/\.exe$/i, '')}`).join(';');
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `equip | picked=${picked} | mcp=${mcp || 'none'}` } });
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  }
  if (eqm) {
    const gemini = argv.includes('--experimental-acp');
    const name = `${eqm[1]}__${eqm[2]}`;
    const raw = { variant: 'UseTool', tool_name: name, tool_input: { a: 2, b: 3 } };
    if (text.includes('[search-equipment]')) {
      raw.tool_input = { q: 'fixture-private-query' };
      if (text.includes('[conflict]')) raw.tool_input.server_name = 'crunch-search';
      if (text.includes('[other-conflict]')) raw.tool_input.server_name = 'different-fixture';
      if (text.includes('[command]')) raw.tool_input.command = 'fixture-only';
    }
    const title = gemini ? `${eqm[2]}(a: 2, b: 3)` : 'use_tool';
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'call_e', title, kind: 'other', status: 'pending', ...(gemini ? {} : { rawInput: { tool_name: name, tool_input: raw.tool_input } }) });
    const r = gemini
      ? await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: 'call_e', status: 'pending', kind: 'other', title, _meta: { 'gemini-cli': { mcp: { server_name: eqm[1], tool_name: eqm[2] } } } }, options: [{ optionId: 'proceed_always_server', name: 'Always allow this server', kind: 'allow_always' }, { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'cancel', name: 'Reject', kind: 'reject_once' }] })
      : await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: 'call_e', kind: 'other', title: name, rawInput: raw }, options: [{ optionId: 'always-allow', name: 'always allow', kind: 'allow_always' }, { optionId: 'allow-once', name: 'allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'reject once', kind: 'reject_once' }] });
    const picked = r && r.outcome && r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled';
    const ok = ['allow-once', 'always-allow', 'proceed_once', 'proceed_always_server'].includes(picked);
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call_e', ...(gemini ? {} : { title: name }), status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: ok ? '5' : 'rejected' } }] });
    const mcp = mcpGiven.map((s) => `${s.name}:${path.basename(String(s.command || s.url || '')).replace(/\.exe$/i, '')}:${(s.env || []).map((e) => `${e.name}=${e.value ? 'set' : 'empty'}`).join(',')}`).join(';');
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `equip | picked=${picked} | mcp=${mcp || 'none'}` } });
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  }
  update(sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Let me look at the folder first.' } });
  update(sid, { sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'echo hi', kind: 'execute', status: 'pending', rawInput: { command: 'echo hi' } });
  const r = await ask('session/request_permission', {
    sessionId: sid,
    toolCall: { toolCallId: 'call_1', title: 'echo hi', kind: 'execute', rawInput: { command: 'echo hi' } },
    options: [
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'no', name: 'Reject', kind: 'reject_once' },
    ],
  });
  const picked = r && r.outcome && r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled';
  const allowed = picked === 'yes' || picked === 'always';
  update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: allowed ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: allowed ? 'hi' : 'rejected by the user' } }] });
  if (cancelled) return { stopReason: 'cancelled' };
  if (/Use your built-in image generation tool/.test(text)) {
    const gen = path.join(cwd, `fake-gen-${Date.now()}.jpg`);
    fs.copyFileSync(new URL('./sample.jpg', import.meta.url), gen);
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'call_g', title: 'image_gen', kind: 'other', status: 'completed', rawInput: { prompt: 'test' }, content: [{ type: 'content', content: { type: 'text', text: `Saved image to ${gen}` } }] });
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `1. OK\nFINAL: ${gen}` } });
    return { stopReason: 'end_turn' };
  }
  let art = '';
  if (/\[image\]/.test(text)) {
    art = path.join(cwd, 'fake-art.png');
    fs.writeFileSync(art, PNG1);
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'call_2', title: 'image_gen', kind: 'other', status: 'in_progress', rawInput: { prompt: 'a whale', aspect_ratio: '1:1' } });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call_2', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: `Saved image to ${art}` } }] });
  }
  // "[skill:<name>]": a read of that skill's SKILL.md, at the path the "# Skills" words gave (ACP agents read the
  // file: there is no skill tool to call)
  for (const m of text.matchAll(/\[skill:([a-z0-9][a-z0-9-]{0,39})\]/g)) {
    const line = text.split('\n').find((l) => l.startsWith(`- ${m[1]}`) && /SKILL\.md\s*$/.test(l));
    const file = line ? line.split(' — ').pop().trim() : path.join(cwd, '.claude', 'skills', m[1], 'SKILL.md');
    update(sid, { sessionUpdate: 'tool_call', toolCallId: `call_s_${m[1]}`, title: `Read ${file}`, kind: 'read', status: 'completed', rawInput: { path: file }, locations: [{ path: file }] });
  }
  const skillPart = text.includes('# Skills (Crunch Code)') ? text.split('# Skills (Crunch Code)')[1].split('</system-reminder>')[0] : '';
  const skillWords = (skillPart.match(/^- [a-z0-9-]+[: ]/gm) || []).length;
  const said = [`allowed=${allowed}`, `picked=${picked}`, `resumed=${loaded ? 'yes' : 'no'}`, `model=${model}`, `rules=${/<system-reminder>/.test(text) ? 'yes' : 'no'}`, `history=${/<earlier-conversation>/.test(text) ? 'yes' : 'no'}`, `images=${images}`, `art=${art ? 'yes' : 'no'}`, `skills=${skillWords}`, ...(newStyle ? [`mode=${mode}`, `goose=${process.env.GOOSE_MODE || 'none'}`, `args=${argv.join('_') || 'none'}`] : [])].join(' ');
  for (const part of [said.slice(0, 40), said.slice(40)]) update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } });
  return { stopReason: 'end_turn' };
}

// "[long]" (a trial agent; see the top): the prompt answered last is the newest one
let longRun = null;
async function longPrompt(msg) {
  const sid = msg.params.sessionId;
  cancelled = false;
  let replyTo = msg.id;
  const heard = [];
  longRun = {
    take(id, words) {
      out({ id: replyTo, result: { stopReason: 'end_turn' } });
      replyTo = id;
      heard.push(words.replace(/\s+/g, ' ').trim());
    },
  };
  for (let i = 1; i <= 12 && !cancelled; i++) {
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `part${i} ` } });
    await new Promise((r) => setTimeout(r, 200));
  }
  longRun = null;
  if (heard.length) update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `steer-heard=${heard.join('|')}` } });
  update(sid, { sessionUpdate: 'usage_update', used: 53000, size: 1048576 });
  out({ id: replyTo, result: { stopReason: cancelled ? 'cancelled' : 'end_turn' } });
}

const loadedSessions = new Set();
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id != null && !msg.method && waiting.has(msg.id)) {
    const done = waiting.get(msg.id);
    waiting.delete(msg.id);
    done(msg.result);
    return;
  }
  const reply = (result) => out({ id: msg.id, result });
  const fail = (code, message) => out({ id: msg.id, error: { code, message } });
  switch (msg.method) {
    case 'initialize':
      // the client answers elicitation/create ("[ask-question]" then asks with one, as Antigravity's ask_question does)
      canElicit = !!(msg.params && msg.params.clientCapabilities && msg.params.clientCapabilities.elicitation && msg.params.clientCapabilities.elicitation.form);
      if (newStyle) return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { list: {} } }, authMethods: [{ id: 'agent-login', name: 'Sign in in a terminal' }] });
      return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } }, authMethods: [{ id: 'cached_token', name: 'Cached login' }, { id: 'oauth-personal', name: 'Google' }] });
    case 'session/list':
      if (!newStyle) return fail(-32601, 'Method not found');
      if (!authed || signedOutHere) return fail(-32000, 'Authentication required');
      return reply({ sessions: [...sessions].map((sessionId) => ({ sessionId, cwd })) });
    case 'session/set_config_option':
      if (!newStyle) return fail(-32601, 'Method not found');
      if (msg.params.configId === 'model' && process.env.FAKE_ACP_REJECT_MODEL === '1') return fail(-32000, 'model switch rejected');
      if (msg.params.configId === 'model') model = String(msg.params.value);
      if (msg.params.configId === 'mode') mode = String(msg.params.value);
      return reply({ configOptions: configOptions() });
    case 'authenticate':
      authed = true;
      return reply({});
    case 'session/new': {
      if (!authed) return fail(-32000, 'Authentication required');
      // a work folder whose name asks for a refused session (scripts/lib/acp-agents-checks.mjs acpOpenErrorChecks):
      // fake-open-error → -32000 with words that are no sign-in; fake-open-auth → -32000 "Authentication required"
      // while session/list still answers (signed in: agy 1.5.25 started in a network folder); fake-signed-out → the
      // same, and session/list asks for a sign-in too (really signed out)
      const want = String(msg.params.cwd || '');
      if (want.includes('fake-open-error')) return fail(-32000, 'Model gemini-4-fake is not available for this account');
      if (want.includes('fake-open-auth')) return fail(-32000, 'Authentication required');
      if (want.includes('fake-signed-out')) {
        signedOutHere = true;
        return fail(-32000, 'Authentication required');
      }
      cwd = msg.params.cwd || cwd;
      mcpGiven = Array.isArray(msg.params.mcpServers) ? msg.params.mcpServers : [];
      const id = `fake-acp-${sessions.size + 1}`;
      sessions.add(id);
      if (process.env.FAKE_ACP_NO_MODELS === '1') return reply({ sessionId: id });
      if (newStyle) return reply({ sessionId: id, configOptions: configOptions() });
      return reply({ sessionId: id, models: { availableModels: [{ modelId: 'grok-fake-1', name: 'Fake 1' }, { modelId: 'grok-fake-mini', name: 'Fake mini' }], currentModelId: model } });
    }
    case 'session/load': {
      if (!authed) return fail(-32000, 'Authentication required');
      cwd = msg.params.cwd || cwd;
      mcpGiven = Array.isArray(msg.params.mcpServers) ? msg.params.mcpServers : [];
      // replay of the old conversation: the client must not show it again
      update(msg.params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD REPLAY' } });
      if (newStyle) update(msg.params.sessionId, { sessionUpdate: 'usage_update', used: 52000, size: 1048576 });
      loadedSessions.add(msg.params.sessionId);
      return reply(newStyle ? { configOptions: configOptions() } : {});
    }
    case 'session/set_model':
      if (process.env.FAKE_ACP_REJECT_MODEL === '1') return fail(-32000, 'model switch rejected');
      model = msg.params.modelId;
      return reply({});
    case 'session/prompt': {
      const words = (msg.params.prompt || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (words.endsWith('[reject-prompt]')) return fail(-32000, 'Rejected session/prompt');
      if (words.endsWith('[echo-prompt]')) {
        update(msg.params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: words } });
        return reply({ stopReason: 'end_turn' });
      }
      if (words.includes('[spawn-tree')) {
        treeStuck = words.includes('[spawn-tree-stuck]');
        tree = startTree();
        treePrompt = msg.id;
        return undefined;
      }
      if (newStyle && longRun) return longRun.take(msg.id, words);
      if (newStyle && words.includes('[long]')) return longPrompt(msg);
      return reply(await prompt(msg.params, loadedSessions.has(msg.params.sessionId)));
    }
    case 'session/cancel':
      if (treeStuck) {
        if (!lateTree) lateTree = startTree(undefined, 'tree-pids-late.json');
        return undefined;
      }
      cancelled = true;
      if (tree) tree.dropChild();
      if (treePrompt != null) {
        out({ id: treePrompt, result: { stopReason: 'cancelled' } });
        treePrompt = null;
      }
      return undefined;
    // Grok's plan usage (its ACP extension method, the shape grok 1.0.98 sends; Gemini has no such method). A user
    // id and an e-mail address are added here so the tests can see they never pass on
    case '_x.ai/billing':
      if (!(argv[0] === 'agent' && argv[1] === 'stdio')) return fail(-32601, 'Method not found');
      if (!authed) return fail(-32000, 'Authentication required');
      return reply({
        config: {
          currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: '2030-03-10T17:46:40.000+00:00', end: '2030-03-17T17:46:40.000+00:00' },
          creditUsagePercent: 37.5,
          onDemandCap: { val: 5000 },
          onDemandUsed: { val: 1250 },
          prepaidBalance: { val: 300 },
          isUnifiedBillingUser: true,
          billingPeriodStart: '2030-03-10T17:46:40.000+00:00',
          billingPeriodEnd: '2030-03-17T17:46:40.000+00:00',
          userId: 'grok-user-secret-1234',
          email: 'someone@example.com',
        },
        subscription_tier: 'SuperGrok Lite',
        on_demand_enabled: true,
      });
    default:
      if (msg.id != null) return fail(-32601, `unknown method ${msg.method}`);
      return undefined;
  }
});
