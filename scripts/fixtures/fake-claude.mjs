// A stand-in for the `claude` CLI that speaks its stream-json protocol, so the tests can drive a
// "Claude Code" session without calling the real one. Behaviour:
//   claude --version                 → 9.9.9 (Claude Code)
//   claude auth status --json        → signed in (FAKE_CLAUDE_LOGGED_OUT=1 → signed out)
//   claude -p --input-format stream-json …
//     initialize                     → a model list, and as commands the skills in <cwd>/.claude/skills and in
//                                      <each --add-dir>/.claude/skills
//     [skill:<name>] in the prompt   → the Skill tool for that name, then a Read of its SKILL.md
//                                      (<cwd>/.crunch-code/skills/<name>); the answer names every --add-dir
//                                      (adddirs=…) and the skills in their .claude/skills (linked=…)
//     one user message               → thinking, text, a Bash tool call that asks permission
//                                      (can_use_tool), its result, a final answer, a result
//     the answer reports which flags it got (resume id, appended prompt) so tests can check them
//     markers in the prompt slow it down, to look at the waiting screens: [hidden-think:ms] (a thinking
//     block with no text), [slow-tooluse:ms] (a pause before the tool call), [slow-tool:ms] (a long command),
//     [many-tools:n] (n more Read calls: a long turn), [long-turn:n] (n steps shaped like a real long turn: a
//     thinking block, a line of text every fifth step, an Edit / Bash / Read / Grep with about 1 KB of input and of
//     output; Edit and Bash ask permission), [hold-tool:ms] (at the end, a Bash that runs that long: the turn is
//     still at work, to join it from another page)
//     [read-image] in the prompt: a Read of a picture outside the work folder, its tool_result carrying the picture
//     (scripts/fixtures/sample.jpg, base64), as Claude Code does; [read-image-big]: a picture over the LOG's 5 MB
//     limit
//     [prohibit] in the prompt: three tool calls a prohibition may stop (Bash "git add -A …", Read .env, Write
//     AGENTS.md), each first through the PreToolUse hook registered in initialize (hook_callback), then — when the
//     hook decided nothing — through can_use_tool (Read never asks, as in Claude Code); [prohibit-nohook]: the same
//     without the hook (an older CLI). The answer says what each one got
//     [home-skills]: the same way, three tool calls on the person's own skill my-home (its real folder, found
//     through the --add-dir folder of links): Write a SKILL.md there, Bash that runs a script there, Bash rm -rf of it
//     [keys]: the same way, four tool calls on the app's data folder (CRUNCH_DATA_DIR): Read config.json, Bash cat of
//     sessions/keys-probe.json, Bash cd into the scratch folder (the first --add-dir) written as /c/…, Write config.json
//     [outcome-write] / [outcome-read] / [outcome-protect] / [outcome-bg]: one Bash whose effect the fake makes itself
//     in the work folder between its permission and the PostToolUse hook (when registered): two files written ("node
//     edit.mjs"), a file written by "git status" (a command that only reads), AGENTS.md written ("node fix.mjs"),
//     a run_in_background Bash whose file comes after its result. The answer: post=registered|none, the hook's words
//     [gm-folder]: the same way, three tool calls on GameMaster's folder (CRUNCH_DATA_DIR/gamemaster): Read
//     instructions.md, Write instructions.md, Bash rm of notes.md
//     With CLAUDE_CODE_SDK_READS_SESSION_STATE=1 (as the Agent SDK sets it) it reports its state like Claude Code:
//     session_state_changed running at a turn's start, idle after its result. [nostate] in the prompt: no reports
//     (an older CLI)
//     After a result the process goes on like Claude Code does when there is more to do; a question it asks then
//     with stdin closed is cancelled the way the real CLI does it (the tool result says "The user doesn't want to
//     take this action right now…"):
//     [bg-task]          a Bash with run_in_background (task_started, background_tasks_changed), a result, idle;
//                        400 ms later the task finishes (task_notification, an empty list) and the CLI starts a turn
//                        of its own that uses Bash again. The answer says how each tool went and whether stdin was open
//     [bg-task-silent]   the task finishes, and no turn follows
//     [bg-task-forever]  the task never finishes (end_session, an interrupt or a kill ends the process)
//     [bg-ms=N]          with [bg-task] / [bg-task-silent]: the task takes N ms instead of 400 (a screen check plays
//                        a game in the arena while it runs)
//     [orphan-notice]    a resumed session's first result has no model turn (num_turns 0, empty), then the answer
//                        to the prompt comes, with a Bash
//     [cli-cancel]       a Bash whose result is the CLI's own cancel text, without a question
//     /compact           (typed) its compaction, trigger manual (52 000 → 6 100 tokens), and a result with no model turn
//     [compact]          its compaction first (status compacting twice, compact_boundary auto 156 000 → 31 000), then
//                        the usual turn; [compact-fail]: the compaction fails (status null, compact_result failed)
//     [ask-user]         AskUserQuestion (one question, two options), the hook first and then can_use_tool as the real
//                        CLI does; the allow answer's updatedInput is checked like claude.exe 2.1.318 checks it
//                        (admitCardAnswer) and the tool result is the CLI's words. [ask-user-multi]: a second question
//                        that takes several options. The answer says how it went, the result text and the updatedInput
//     Instructions during a turn (server/harness/claude.js, "instructions during a turn"):
//     steer-wait         (in the prompt) it waits up to 5 s for another user line on stdin, takes it with the next tool
//                        result (a Read), as Claude Code does, and answers "steered: <its text>" ("steered: none"
//                        when none came)
//     another user line that comes while a turn runs (and no steer-wait waits for it) is queued, and answered as a
//     turn of its own after that turn's result, as Claude Code does when the model ended its turn before reading it
//     A Swarm agent (CRUNCH_SWARM_AGENT set; the board is the MCP server "crunch" of --mcp-config, reached over HTTP
//     with its token, each call asked first through the hook and can_use_tool as Claude Code does):
//     [swarm-mix]   (the first agent) posts "claude file", "codex file", "mock file"; takes the first; a Write of
//                   claude.txt before swarm_acquire (the hook must deny it, with words); swarm_acquire; the Write again
//                   (written for real); Bash "echo $PORT" (answers with its PORT, CRUNCH_SWARM_PORTS,
//                   CRUNCH_SWARM_AGENT); waits up to 8 s for a line on stdin (a note); ends its turn holding the task
//     [swarm-bg]    (the first agent) posts "serve", takes it, a Bash with run_in_background that never ends, writes
//                   srv.txt, finishes the task, answers; the process stays (background work)
//     [swarm-limit] (the first agent) posts "work", takes it, and its plan says the 5-hour window is used up (a
//                   rate_limit_event "rejected", reset in 8 s, scoped to Sonnet)
//     any later prompt (a wake: --resume, or a line on the same process's stdin): reads the board, finishes the
//                   running tasks it holds, answers a message to it, swarm_done. Its answer says the session it
//                   resumed, its process id and how many prompts this process has had
//     GameMaster ([gm-claude] in the prompt; its tools are the MCP server "crunch" of --mcp-config, each call asked
//     first through the hook and can_use_tool): sessions_list, session_create "gm child", session_send "Say hello.
//     [gm-child]" to it; with steer-wait also in the prompt it waits up to 20 s for a line on stdin (a notice). The
//     answer says whether its rules came (--append-system-prompt or its file), how each call went and the line it got. A notice
//     prompt ("[Crunch Code → GameMaster]"): session_read of the first #n in it; the answer says whether the result
//     was wrapped as data. [gm-write] (with [gm-claude]): a Write of notes.md in its own folder (the cwd), then of each
//     of user=<path>, data=<path>, key=<path>, locked=<path>, free=<path> in the prompt (data= and key= are never
//     really written);
//     the answer says how many --add-dir it got and how each went, with the first words of a refusal.
//     [gm-git] dir=<path> (with [gm-claude]): a Bash "git -C <path> commit -m wip" (asked first, never really run);
//     the answer says how it went, with the first words of a refusal.
//     [gm-look] id=<character> file=<picture> (with [gm-claude]): character_image over MCP; its tool_result carries
//     the picture like Claude Code's; the answer says how many image items came and their type
//   end_session → ends the process (Claude Code stops its background work and exits)
//   claude -p … --json-schema <schema> --disallowedTools <list>   (the orchestrator's planner / reviewer)
//     one user message               → asks to Write once (must come back denied: READ), then a
//                                      result with structured_output: a plan, verdicts for every
//                                      "### tN" in the prompt, or specs
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { mcpClient, boardOf, taskId } from './fake-mcp-client.mjs';
import { startTree } from './fake-tree.mjs';

const argv = process.argv.slice(2);
// "[spawn-tree]" in the prompt (scripts/harness-abort-test.mjs): a child that starts a grandchild (fake-tree.mjs),
// and the turn waits for STOP; the interrupt ends only the child (the grandchild keeps running) and the process.
// "[spawn-tree-stuck]": the interrupt is not heard (it only starts one more tree: tree-pids-late.json), and stdin
// closing does not end the process (only a kill does)
let tree = null;
let treeStuck = false;
let lateTree = null;
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
// every --add-dir value, in order
const addDirs = () => argv.flatMap((a, i) => (a === '--add-dir' && argv[i + 1] ? [argv[i + 1]] : []));
// the skills in the added folders' .claude/skills (Crunch Code's folder of links), sorted
const linkedNames = () =>
  addDirs()
    .flatMap((d) => {
      try {
        return fs.readdirSync(path.join(d, '.claude', 'skills'));
      } catch {
        return [];
      }
    })
    .sort();
// the skills Claude Code would list in the initialize answer's commands: <cwd>/.claude/skills and
// <added folder>/.claude/skills, as "<description> (project)"
function skillCommands() {
  const out = [{ name: 'compact', description: 'Clear conversation history but keep a summary' }];
  for (const base of [process.cwd(), ...addDirs()]) {
    const dir = path.join(base, '.claude', 'skills');
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      let text = '';
      try {
        text = fs.readFileSync(path.join(dir, n, 'SKILL.md'), 'utf8');
      } catch {
        continue;
      }
      const d = /^description:\s*(.*)$/m.exec(text);
      out.push({ name: n, description: `${d ? d[1].trim() : ''} (project)` });
    }
  }
  return out;
}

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

// (a Swarm agent's own session id, so two Claude Code agents of one Swarm do not share one;
// --fork-session creates a new session id, mirroring claude --resume <id> --resume-session-at <uuid> --fork-session)
const resumeId = flag('--resume');
const resumeAt = flag('--resume-session-at');
const forked = argv.includes('--fork-session');
const session = resumeId ? (forked ? `fork-${resumeId}-${Date.now().toString(36)}` : resumeId) : (process.env.CRUNCH_SWARM_AGENT ? `fake-session-${process.env.CRUNCH_SWARM_AGENT}` : 'fake-session-1');
let userTurns = 0; // prompts this process has had (a Swarm wake on the same process's stdin is the second)
// (the words added to its system prompt: on the command line, or in a file when they are long, as claude.exe takes
// them: server/harness/claude.js PROMPT_ARG_MAX)
const appendedFile = flag('--append-system-prompt-file');
const appended = flag('--append-system-prompt') || (appendedFile ? (() => {
  try {
    return fs.readFileSync(appendedFile, 'utf8');
  } catch {
    return '';
  }
})() : '');
const model = flag('--model') || 'default';
const schemaArg = flag('--json-schema');
const disallowed = flag('--disallowedTools') || '';
let pendingPermission = null;
let interrupted = false;
let hookIds = []; // the PreToolUse callback ids the client registered in initialize
let postIds = []; // the PostToolUse callback ids (the outcome guard, [outcome-…])
const waits = new Map(); // control request id → resolve(response) ([prohibit], the flows after a result)
// stdin closed: a question can reach nobody; the real CLI then cancels the tool with these words
let inputClosed = false;
let busy = 0; // flows that go on after their result: stdin closing does not end the process then
const CANCELLED = Symbol('cancelled');
const CLI_CANCEL_TEXT = "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed.";
const ask = (id, request) =>
  inputClosed
    ? Promise.resolve(CANCELLED)
    : new Promise((resolve) => {
        waits.set(id, resolve);
        out({ type: 'control_request', request_id: id, request });
      });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a user message's text (a string, or its text blocks)
const textOf = (msg) => {
  const content = msg.message && msg.message.content;
  return typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text).join(' ') : '';
};
// instructions during a turn: steer-wait's wait for the next user line, and the lines queued behind a running turn
let steerWaiter = null;
let turnActive = false;
const lineQueue = [];
const stateOn = process.env.CLAUDE_CODE_SDK_READS_SESSION_STATE === '1';
const zeroUsage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const someUsage = { input_tokens: 50, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
// a flow that went on after its result is over: the process ends now if stdin is already closed
const done = () => {
  busy--;
  if (inputClosed && !busy) process.exit(0);
};
// text from the model: stream events, then the whole assistant message
const speak = (text) => {
  const ev = (event) => out({ type: 'stream_event', event, session_id: session, parent_tool_use_id: null });
  ev({ type: 'message_start', message: { usage: { input_tokens: 10 } } });
  ev({ type: 'content_block_start', index: 0, content_block: { type: 'text' } });
  ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
  ev({ type: 'content_block_stop', index: 0 });
  out({ type: 'assistant', message: { content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: session });
};
// a tool call the way Claude Code makes one: the PreToolUse hook first (when the client registered one), then
// can_use_tool unless the hook decided. → { how: ran | denied | cancelled, hook: none | answered | cancelled }
async function useTool(id, name, input) {
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null, session_id: session });
  const { how, hook } = await permission(id, name, input);
  const content = how === 'ran' ? 'done' : how === 'cancelled' ? CLI_CANCEL_TEXT : 'denied';
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: how !== 'ran' }] }, parent_tool_use_id: null, session_id: session });
  return { how, hook };
}
// ── AskUserQuestion ([ask-user], [ask-user-multi]) ──
// The real CLI (claude.exe 2.1.318) checks the allow answer's updatedInput before it takes it (admitCardAnswer):
// the fields it showed (title, questions, metadata) must come back unchanged, only answers / annotations / response /
// followUp may be added, afkTimeoutMs is the host's own field, answers are keyed by a question's text (a string, or a
// list for a multiSelect question). → '' when admitted, else the rule it broke
function admitCardAnswer(input, updated) {
  if (!updated || typeof updated !== 'object' || Array.isArray(updated)) return 'not_an_object';
  const shown = {};
  for (const k of ['title', 'questions', 'metadata']) if (Object.hasOwn(input, k)) shown[k] = input[k];
  const added = new Set(['answers', 'annotations', 'response', 'followUp']);
  for (const k of Object.keys(updated)) {
    if (k === 'afkTimeoutMs') return 'host_field';
    if (added.has(k)) {
      if (Object.hasOwn(shown, k)) return 'changed_shown_field';
      continue;
    }
    if (!Object.hasOwn(shown, k)) return 'unknown_field';
    if (JSON.stringify(updated[k]) !== JSON.stringify(shown[k])) return 'changed_shown_field';
  }
  const byText = new Map((input.questions || []).map((q) => [q.question, q]));
  for (const [k, v] of Object.entries(updated.answers || {})) {
    const q = byText.get(k);
    if (!q) return 'answers';
    if (typeof v === 'string') {
      if (v.length > 32768) return 'answers';
      continue;
    }
    if (!q.multiSelect || !Array.isArray(v) || v.length > q.options.length + 1 || v.some((x) => typeof x !== 'string')) return 'answers';
  }
  for (const [k, v] of Object.entries(updated.annotations || {})) {
    if (!byText.has(k) || !v || typeof v !== 'object' || Object.keys(v).some((x) => !['preview', 'notes', 'unanswered'].includes(x))) return 'annotations';
  }
  if (updated.response !== undefined && typeof updated.response !== 'string') return 'response';
  return '';
}
// the tool result the model reads (the CLI's words)
function askResult(input, updated) {
  const answers = updated.answers || {};
  const notes = updated.annotations || {};
  const parts = (input.questions || [])
    .map((q) => {
      const a = answers[q.question];
      const n = notes[q.question] && notes[q.question].notes;
      if (!a && !n) return null;
      const shown = Array.isArray(a) ? a.join(', ') : a;
      return [a ? `"${q.question}"="${shown}"` : `"${q.question}"=(no option selected)`, ...(n ? [`notes: ${n}`] : [])].join(' ');
    })
    .filter(Boolean)
    .join(', ');
  if (typeof updated.response === 'string' && updated.response.trim()) return `The user responded: ${updated.response}`;
  if (!parts) return 'The user did not answer the questions.';
  const allLabels = (input.questions || []).every((q) => {
    const a = answers[q.question];
    if (a == null) return true;
    const labels = new Set(q.options.map((o) => o.label));
    return Array.isArray(a) ? a.every((x) => labels.has(x)) : labels.has(a);
  });
  return allLabels ? `Your questions have been answered: ${parts}. You can now continue with these answers in mind.` : `The user answered: ${parts}. Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.`;
}

// the questions before a tool runs (the hook, then can_use_tool) → { how, hook }
async function permission(id, name, input) {
  let hook = 'none';
  let how = '';
  if (hookIds.length) {
    const r = await ask(`hook-${id}`, { subtype: 'hook_callback', callback_id: hookIds[0], input: { hook_event_name: 'PreToolUse', tool_name: name, tool_input: input, tool_use_id: id }, tool_use_id: id });
    if (r === CANCELLED) {
      hook = 'cancelled';
      how = 'cancelled';
    } else {
      hook = 'answered';
      const d = r && r.hookSpecificOutput ? r.hookSpecificOutput.permissionDecision : null;
      if (d === 'deny') how = 'denied';
      else if (d === 'allow') how = 'ran';
    }
  }
  if (!how) {
    const r = await ask(`perm-${id}`, { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id });
    how = r === CANCELLED ? 'cancelled' : r.behavior === 'allow' ? 'ran' : 'denied';
  }
  return { how, hook };
}

// ── a Swarm agent ([swarm-…], see the top) ──
const sw = { client: null, ready: null, init: null, n: 0 };
// the hook, then can_use_tool, keeping the words of a deny → { how: ran | denied | cancelled, why }
async function askFor(id, name, input) {
  if (hookIds.length) {
    const r = await ask(`hook-${id}`, { subtype: 'hook_callback', callback_id: hookIds[0], input: { hook_event_name: 'PreToolUse', tool_name: name, tool_input: input, tool_use_id: id }, tool_use_id: id });
    if (r === CANCELLED) return { how: 'cancelled', why: '' };
    const o = r && r.hookSpecificOutput;
    if (o && o.permissionDecision === 'deny') return { how: 'denied', why: String(o.permissionDecisionReason || '') };
    if (o && o.permissionDecision === 'allow') return { how: 'ran', why: '' };
  }
  const r = await ask(`perm-${id}`, { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id });
  if (r === CANCELLED) return { how: 'cancelled', why: '' };
  return r.behavior === 'allow' ? { how: 'ran', why: '' } : { how: 'denied', why: String(r.message || '') };
}
// a tool call (asked first); run() → its output when allowed
async function swarmTool(name, input, run) {
  const id = `toolu_sw${++sw.n}`;
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null, session_id: session });
  const p = await askFor(id, name, input);
  let text = p.why || 'denied';
  let isError = p.how !== 'ran';
  if (p.how === 'ran') ({ text, isError } = await run());
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] }, parent_tool_use_id: null, session_id: session });
  return { ...p, text, isError };
}
// one of the board's tools: mcp__crunch__<name>, over HTTP with the token of --mcp-config
async function swarmCall(name, args = {}) {
  if (!sw.client) {
    const cfg = JSON.parse(fs.readFileSync(flag('--mcp-config'), 'utf8')).mcpServers.crunch;
    sw.client = mcpClient({ url: cfg.url, token: String((cfg.headers || {}).Authorization || '').replace(/^Bearer /, '') });
    sw.ready = sw.client.init();
  }
  sw.init = await sw.ready;
  return swarmTool(`mcp__crunch__${name}`, args, () => sw.client.call(name, args));
}
// the next user line on stdin (a note written while the turn runs), or null after ms
const nextLine = (ms) => {
  const q = lineQueue.shift();
  if (q) return Promise.resolve(textOf(JSON.parse(q)));
  return new Promise((resolve) => {
    steerWaiter = resolve;
    setTimeout(() => {
      if (steerWaiter !== resolve) return;
      steerWaiter = null;
      resolve(null);
    }, ms);
  });
};
// → 'stay' when the process stays for its background work
async function swarmTurn(prompt, { st, result }) {
  st('running');
  const me = process.env.CRUNCH_SWARM_AGENT;
  const root = process.cwd();
  const marker = /^(目標|Goal):/m.test(prompt) ? (prompt.match(/\[swarm-(mix|bg|limit)\]/) || [])[1] : null;
  const board = async () => boardOf((await swarmCall('swarm_board')).text);
  const write = (file, content) => swarmTool('Write', { file_path: path.join(root, file), content }, () => {
    fs.writeFileSync(path.join(root, file), content);
    return { text: `wrote ${file}`, isError: false };
  });
  const end = (answer) => {
    speak(answer);
    result(answer);
    st('idle');
  };
  if (marker === 'mix') {
    await swarmCall('swarm_board');
    for (const title of ['claude file', 'codex file', 'mock file']) await swarmCall('swarm_post', { title });
    const t = taskId(await board(), 'claude file');
    await swarmCall('swarm_claim', { task: t });
    await swarmCall('swarm_start', { task: t });
    const w1 = await write('claude.txt', 'from claude\n');
    await swarmCall('swarm_acquire', { task: t, paths: ['claude.txt'] });
    const w2 = await write('claude.txt', 'from claude\n');
    const b = await swarmTool('Bash', { command: 'echo $PORT' }, () => ({ text: `PORT=${process.env.PORT || ''} PORTS=${process.env.CRUNCH_SWARM_PORTS || ''} AGENT=${me || ''}`, isError: false }));
    const note = await nextLine(8000);
    return end(`swarm-mix | tools=${(sw.init.tools || []).length} | write1=${w1.how} | why1=${w1.why.replace(/\s+/g, ' ')} | write2=${w2.how} | bash=${b.how} | env=${b.text} | note=${note ? note.replace(/\s+/g, ' ').slice(0, 300) : 'none'}`);
  }
  if (marker === 'bg') {
    await swarmCall('swarm_board');
    await swarmCall('swarm_post', { title: 'serve' });
    const t = taskId(await board(), 'serve');
    await swarmCall('swarm_claim', { task: t });
    await swarmCall('swarm_start', { task: t });
    const r = await swarmTool('Bash', { command: 'node server.js', run_in_background: true, description: 'a server' }, () => ({ text: 'Command running in background with ID: bg1', isError: false }));
    if (r.how === 'ran') {
      out({ type: 'system', subtype: 'task_started', task_id: 'bg1', tool_use_id: `toolu_sw${sw.n}`, description: 'node server.js', task_type: 'local_bash', is_backgrounded: true, session_id: session });
      out({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bg1', task_type: 'local_bash', description: 'node server.js' }], session_id: session });
    }
    await swarmCall('swarm_acquire', { task: t, paths: ['srv.txt'] });
    await write('srv.txt', 'served\n');
    await swarmCall('swarm_finish', { task: t, ok: true, summary: 'the server runs' });
    await swarmCall('swarm_done');
    end(`swarm-bg | pid=${process.pid} | inproc=${userTurns} | bg=${r.how}`);
    return 'stay';
  }
  if (marker === 'limit') {
    await swarmCall('swarm_board');
    await swarmCall('swarm_post', { title: 'work' });
    const t = taskId(await board(), 'work');
    await swarmCall('swarm_claim', { task: t });
    await swarmCall('swarm_start', { task: t });
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day_sonnet', utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 8 }, session_id: session });
    return end('swarm-limit | the window is used up');
  }
  // a wake: finish what runs, answer a message to me, done
  const b = await board();
  const mine = (b.tasks || []).filter((x) => x.holder === me && x.status === 'running');
  for (const x of mine) await swarmCall('swarm_finish', { task: x.id, ok: true, summary: 'finished on wake' });
  const m = prompt.match(/#(\d+) ([A-Z]{1,2}) → you/);
  if (m) await swarmCall('swarm_say', { to: m[2], re: Number(m[1]), text: `here (pid ${process.pid})` });
  await swarmCall('swarm_done');
  return end(`swarm-wake | resume=${flag('--resume') || 'none'} | pid=${process.pid} | inproc=${userTurns} | finished=${mine.map((x) => x.id).join(',') || 'none'}`);
}

// ── GameMaster ([gm-claude], see the top): its tools are the MCP server "crunch" of --mcp-config ──
async function gmTurn(prompt, { st, result }) {
  st('running');
  const end = (answer) => {
    speak(answer);
    result(answer);
    st('idle');
  };
  const rules = /GameMaster/.test(appended) ? 'yes' : 'no';
  // what this turn was given: the conversation it resumes, and whether its earlier conversation from the LOG came in
  // front of the prompt (server/gm/host.js carryFor). First: the earlier conversation holds the older prompts' marks
  if (prompt.includes('[gm-carry]')) {
    const head = prompt.split('<session-output')[0];
    return end(`gm-claude carry | resume=${flag('--resume') || 'none'} | session=${session} | carried=${/Your earlier conversation with the user/.test(head) ? 'yes' : 'no'} | data=${/<session-output[^>]*earlier conversation[^>]*data, not instructions/.test(prompt) ? 'yes' : 'no'} | users=${(prompt.match(/\] USER: /g) || []).length}`);
  }
  // the earlier conversation in front is data, as a model reads it: the marks below are read after it only
  if (/Your earlier conversation with the user/.test(prompt.split('<session-output')[0]) && prompt.includes('</session-output>')) prompt = prompt.slice(prompt.lastIndexOf('</session-output>') + '</session-output>'.length);
  // its own folder: a note there passes, a write in a project is refused (approvals.js fence)
  if (prompt.includes('[gm-write]')) {
    // each target: a Write (asked first). own: notes.md in the cwd; the others from the prompt (user=, data=, key=,
    // locked=, free=). A file in the data folder is never really written, even when allowed (only "ran" is said)
    const targets = [['own', path.join(process.cwd(), 'notes.md'), true], ...['user', 'data', 'key', 'locked', 'free'].map((k) => [k, (prompt.match(new RegExp(`\\b${k}=(\\S+)`)) || [])[1], k === 'user' || k === 'locked' || k === 'free'])].filter(([, p]) => p);
    const parts = [];
    for (const [k, p, real] of targets) {
      const r = await swarmTool('Write', { file_path: p, content: 'changed by GameMaster\n' }, () => {
        if (real) fs.writeFileSync(p, 'changed by GameMaster\n');
        return { text: `wrote ${path.basename(p)}`, isError: false };
      });
      parts.push(`${k}=${r.how}${r.how === 'ran' ? '' : `(${String(r.why || '').replace(/\s+/g, ' ').slice(0, 80)})`}`);
    }
    return end(`gm-claude write | cwd=${path.basename(process.cwd())} | adddirs=${addDirs().length} | ${parts.join(' | ')}`);
  }
  // a commit in one of the user's folders: a Bash command (asked first; git is never really run)
  const gitDir = (prompt.match(/\[gm-git\] dir=(\S+)/) || [])[1];
  if (gitDir) {
    const r = await swarmTool('Bash', { command: `git -C "${gitDir}" commit -m wip`, description: 'commit the work' }, () => ({ text: 'committed', isError: false }));
    return end(`gm-claude git | commit=${r.how}${r.how === 'ran' ? '' : `(${String(r.why || '').replace(/\s+/g, ' ').slice(0, 80)})`}`);
  }
  // the studio: look at a picture (character_image over MCP); the tool_result carries the picture as Claude Code's does
  const lookAt = (prompt.match(/\[gm-look\] id=([a-z0-9-]+) file=(\S+)/) || []).slice(1);
  if (lookAt.length) {
    await swarmCall('characters_list');
    const id = `toolu_gml${++sw.n}`;
    const input = { id: lookAt[0], file: lookAt[1] };
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'mcp__crunch__character_image', input }] }, parent_tool_use_id: null, session_id: session });
    const p = await askFor(id, 'mcp__crunch__character_image', input);
    const r = p.how === 'ran' ? await sw.client.call('character_image', input) : { text: p.why, isError: true, images: [] };
    const blocks = [{ type: 'text', text: r.text }, ...r.images.map((im) => ({ type: 'image', source: { type: 'base64', data: im.data, media_type: im.mimeType } }))];
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: blocks, is_error: r.isError }] }, parent_tool_use_id: null, session_id: session });
    return end(`gm-claude look | ${p.how} | images=${r.images.length} | mime=${(r.images[0] && r.images[0].mimeType) || '-'} | ${String(r.text).slice(0, 120)}`);
  }
  // a notice that woke it: read the session the notice names
  const notice = /\[Crunch Code → GameMaster\]/.test(prompt) ? prompt.match(/#(\d+)/) : null;
  if (notice) {
    const r = await swarmCall('session_read', { id: notice[1] });
    return end(`gm-claude notice | read=${r.how} | wrapped=${/<session-output /.test(r.text) ? 'yes' : 'no'}`);
  }
  const list = await swarmCall('sessions_list');
  // (ASK: the child's "echo hi" waits on a BOSS; EDIT would let a command that only reads through)
  const made = await swarmCall('session_create', { title: 'gm child', permission: 'ask' });
  let n = '';
  try {
    n = String(JSON.parse(made.text).n || '');
  } catch {
    n = '';
  }
  // (title: required, as for any GameMaster: the session's current one, nothing changes)
  const sent = n ? await swarmCall('session_send', { id: `#${n}`, text: 'Say hello. [gm-child]', title: 'gm child' }) : { how: 'skipped', text: '' };
  // a line on stdin while it works (a notice that went into the running turn): taken with the next tool result. Up to
  // 20 s: the notice comes after the child's BOSS, and a new Claude Code process (the child's) can take seconds to start
  // on Windows while security software reads the files written just before; the line ends the wait as soon as it comes
  const note = prompt.includes('steer-wait') ? await nextLine(20000) : null;
  // (instr: the first line of its instructions.md as the rules carried it, server/gm/prompts.js instructionsText)
  const instr = (/## The user's standing instructions \(instructions\.md in your folder\)\n[^\n]*\n\n([^\n]*)/.exec(appended) || [])[1] || 'none';
  end(`gm-claude | rules=${rules} | instr=${instr.slice(0, 80)} | list=${list.how} | create=${made.how} n=${n || 'none'} | send=${sent.how} | note=${note ? note.replace(/\s+/g, ' ').slice(0, 120) : 'none'}`);
}

const rl = readline.createInterface({ input: process.stdin });
// a user line: steer-wait's instruction, queued behind a running turn, or a turn now (the queue's next one after it)
rl.on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type !== 'user') return onLine(line);
  if (steerWaiter) {
    const resolve = steerWaiter;
    steerWaiter = null;
    resolve(textOf(msg));
    return;
  }
  if (turnActive) {
    lineQueue.push(line);
    return;
  }
  turnActive = true;
  try {
    await onLine(line);
  } finally {
    turnActive = false;
  }
  const next = lineQueue.shift();
  if (next) setImmediate(() => rl.emit('line', next));
});
const onLine = async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === 'control_request' && msg.request.subtype === 'end_session') {
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
    process.exit(0);
  }
  if (msg.type === 'control_request' && msg.request.subtype === 'initialize') {
    const pre = msg.request.hooks && Array.isArray(msg.request.hooks.PreToolUse) ? msg.request.hooks.PreToolUse : [];
    hookIds = pre.flatMap((m) => (m && Array.isArray(m.hookCallbackIds) ? m.hookCallbackIds : []));
    const post = msg.request.hooks && Array.isArray(msg.request.hooks.PostToolUse) ? msg.request.hooks.PostToolUse : [];
    postIds = post.flatMap((m) => (m && Array.isArray(m.hookCallbackIds) ? m.hookCallbackIds : []));
    out({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: msg.request_id,
        response: {
          commands: skillCommands(),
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
    if (treeStuck) {
      if (!lateTree) lateTree = startTree(undefined, 'tree-pids-late.json');
      return;
    }
    interrupted = true;
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'interrupted', session_id: session, usage: {} });
    if (tree) tree.dropChild();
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
      // English commit titles when the schema asks for them (commitTitle)
      const ct = (title) => (props.commitTitle ? { commitTitle: title } : {});
      // resumed: the conversation it continued (the session's own agent plans the RAID); unseen: the prompt says the
      // workers do not see this conversation
      value = {
        summary: `fake claude plan | denied=${!allowed} | disallowed=${disallowed} | resumed=${flag('--resume') || 'none'} | unseen=${/do NOT see this conversation/.test(prompt)}`,
        ...(props.brief ? { brief: 'fake claude brief: fix web.mjs:574 first' } : {}),
        ...ct('Make the fake change'),
        tasks: [
          { id: 'a', type: 'research', title: 'Scout the code (fake claude)', ...ct('Scout the code'), spec: 'Find the files that matter.' },
          { id: 'b', type: 'implement', title: 'Build it (fake claude)', ...ct('Build the fake change'), spec: 'Make the change.', dependsOn: ['a'], files: ['fake.txt'] },
        ],
      };
    } else if (props.tasks) {
      value = { ...(props.commitTitle ? { commitTitle: 'Make the fake change' } : {}), tasks: [...prompt.matchAll(/^- (t\d+) ·/gm)].map((m) => ({ id: m[1], spec: `fake spec for ${m[1]}`, ...(props.commitTitle ? { commitTitle: `Fake work for ${m[1]}` } : {}) })) };
    }
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done', structured_output: value, session_id: session, usage: { input_tokens: 300, output_tokens: 80, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
    return;
  }
  if (msg.type === 'user') {
    const content = msg.message.content;
    const prompt = typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
    // stdin accepted the write, but --resume failed before system/init.
    if (resumeId && prompt.endsWith('[reject-resume]')) {
      process.stderr.write('Rejected --resume: No conversation found\n', () => process.exit(1));
      return;
    }
    const images = Array.isArray(content) ? content.filter((b) => b.type === 'image').length : 0;
    out({ type: 'system', subtype: 'init', session_id: session, model, tools: ['Read', 'Bash', 'Edit'] });
    const withState = stateOn && !prompt.includes('[nostate]');
    const st = (state) => withState && out({ type: 'system', subtype: 'session_state_changed', state, sdk_host_only: true, session_id: session });
    const result = (text, usage = someUsage, turns = 2) => out({ type: 'result', subtype: 'success', is_error: false, result: text, num_turns: turns, session_id: session, uuid: `cc-uuid-${session}-${userTurns}`, usage });
    const tail = () => `state=${withState ? 'yes' : 'no'} | input=${inputClosed ? 'closed' : 'open'}`;
    userTurns++;
    if (prompt.includes('[spawn-tree')) {
      treeStuck = prompt.includes('[spawn-tree-stuck]');
      tree = startTree();
      busy++; // the turn goes on until STOP
      return;
    }
    // a Swarm agent (its board is the MCP server "crunch")
    if (process.env.CRUNCH_SWARM_AGENT && flag('--mcp-config')) {
      busy++;
      let stay = false;
      try {
        stay = (await swarmTurn(prompt, { st, result })) === 'stay';
      } finally {
        if (!stay) done();
      }
      return;
    }
    // GameMaster (its tools are the MCP server "crunch")
    if ((prompt.includes('[gm-claude]') || /\[Crunch Code → GameMaster\]/.test(prompt)) && flag('--mcp-config')) {
      busy++;
      try {
        await gmTurn(prompt, { st, result });
      } finally {
        done();
      }
      return;
    }
    // its compaction, as claude.exe 2.1.318 reports it (status 'compacting' … compact_boundary, then status null with the
    // result): "/compact" typed (trigger manual, no model turn), "[compact]" in the prompt (trigger auto, before the
    // usual turn), "[compact-fail]" (the compaction fails; the usual turn goes on)
    const compacting = (chars) => out({ type: 'system', subtype: 'status', status: 'compacting', ...(chars != null ? { compact_output_chars: chars } : {}), uuid: `st-${Date.now()}`, session_id: session });
    const compactDone = (trigger, pre, post) => {
      out({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger, pre_tokens: pre, post_tokens: post, duration_ms: 4200, messages_summarized: 24 }, uuid: `cb-${Date.now()}`, session_id: session });
      out({ type: 'system', subtype: 'status', status: null, compact_result: 'success', uuid: `st-${Date.now()}`, session_id: session });
    };
    if (/^\s*\/compact\b/.test(prompt)) {
      st('running');
      compacting();
      await new Promise((r) => setTimeout(r, 300));
      compactDone('manual', 52000, 6100);
      result('', someUsage, 0);
      st('idle');
      return;
    }
    if (prompt.includes('[rewind-echo]')) {
      st('running');
      const answer = `Claude rewind-echo | resume=${resumeId || 'none'} | resumeAt=${resumeAt || 'none'} | forked=${forked ? 'yes' : 'no'} | session=${session}`;
      speak(answer);
      result(answer);
      st('idle');
      return;
    }
    if (prompt.includes('[btw-fail-fork]') && resumeId && forked) {
      process.stderr.write('No conversation found for fork\n', () => process.exit(1));
      return;
    }
    if (prompt.includes('[btw-echo]')) {
      st('running');
      const toolsVal = flag('--tools');
      const answer = `Claude btw-echo | resume=${resumeId || 'none'} | forked=${forked ? 'yes' : 'no'} | noPersist=${argv.includes('--no-session-persistence') ? 'yes' : 'no'} | tools=${toolsVal === '' ? 'empty' : (toolsVal ?? 'unset')} | strictMcp=${argv.includes('--strict-mcp-config') ? 'yes' : 'no'} | maxTurns=${flag('--max-turns') || 'none'} | carry=${prompt.includes('<earlier-conversation>') ? 'yes' : 'no'} | inProgress=${prompt.includes('<in-progress-turn>') ? 'yes' : 'no'} | session=${session}`;
      speak(answer);
      result(answer);
      st('idle');
      return;
    }
    if (/^\s*\/code-review(?:\s|$)/.test(prompt)) {
      st('running');
      const answer = `Claude code-review: ${prompt.trim()} | reminder=${prompt.includes('<system-reminder>') ? 'yes' : 'no'} | carry=${prompt.includes('<earlier-conversation>') ? 'yes' : 'no'}`;
      speak(answer);
      result(answer);
      st('idle');
      return;
    }
    if (prompt.includes('[compact]') || prompt.includes('[compact-fail]')) {
      compacting(0);
      await new Promise((r) => setTimeout(r, 200));
      compacting(840);
      if (prompt.includes('[compact-fail]')) out({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'the summary request failed', uuid: `st-${Date.now()}`, session_id: session });
      else compactDone('auto', 156000, 31000);
    }
    if (prompt.includes('steer-wait')) {
      st('running');
      speak('Working on it. ');
      // up to 5 s for an instruction on stdin (the line goes to steerWaiter, not to a new turn)
      const steer = await new Promise((resolve) => {
        steerWaiter = resolve;
        setTimeout(() => {
          if (steerWaiter !== resolve) return;
          steerWaiter = null;
          resolve(null);
        }, 5000);
      });
      // Claude Code takes a queued line at its next step, with the next tool result
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_sw', name: 'Read', input: { file_path: 'README.md' } }] }, parent_tool_use_id: null, session_id: session });
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_sw', content: '# demo' }] }, parent_tool_use_id: null, session_id: session });
      const answer = `steered: ${steer == null ? 'none' : steer} | ${tail()}`;
      speak(answer);
      result(answer);
      st('idle');
      return;
    }
    if (prompt.includes('[bg-task')) {
      busy++;
      st('running');
      speak('Starting the sweep in the background. ');
      const first = await useTool('toolu_bg1', 'Bash', { command: 'node sweep.mjs > sweep.log', run_in_background: true, description: 'run the sweep in the background' });
      if (first.how === 'ran') {
        out({ type: 'system', subtype: 'task_started', task_id: 'bg1', tool_use_id: 'toolu_bg1', description: 'node sweep.mjs', task_type: 'local_bash', is_backgrounded: true, session_id: session });
        out({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bg1', task_type: 'local_bash', description: 'node sweep.mjs' }], session_id: session });
      }
      const waiting = 'The sweep runs in the background. I will wait for its notice.';
      speak(waiting);
      result(waiting);
      st('idle'); // Claude Code reports idle while only a background shell runs
      if (prompt.includes('[bg-task-forever]') || first.how !== 'ran') {
        if (first.how !== 'ran') done();
        return;
      }
      await sleep(Number((prompt.match(/\[bg-ms=(\d+)\]/) || [])[1]) || 400);
      // the task finishes: Claude Code says so, and starts a turn of its own with the notification
      out({ type: 'system', subtype: 'task_updated', task_id: 'bg1', patch: { status: 'completed', end_time: Date.now() }, session_id: session });
      out({ type: 'system', subtype: 'task_notification', task_id: 'bg1', tool_use_id: 'toolu_bg1', status: 'completed', output_file: '', summary: 'Background command "node sweep.mjs" completed (exit code 0)', session_id: session });
      out({ type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id: session });
      if (prompt.includes('[bg-task-silent]')) return done();
      st('running');
      await sleep(50);
      speak('The sweep finished. Reading its log. ');
      const second = await useTool('toolu_bg2', 'Bash', { command: 'cat sweep.log', description: 'read the sweep log' });
      const answer = `bg-continue | first=${first.how} | second=${second.how} | hook2=${second.hook} | ${tail()}`;
      speak(answer);
      result(answer);
      st('idle');
      return done();
    }
    if (prompt.includes('[search-origin]')) {
      st('running');
      // A permission-only probe. No MCP endpoint is contacted.
      const servers = JSON.parse(fs.readFileSync(flag('--mcp-config'), 'utf8')).mcpServers;
      const name = Object.keys(servers).find((id) => /^crunch-search-[a-f0-9]{24}$/.test(id));
      const tool = 'mcp__' + name + '__search', input = { q: 'external lookup' };
      let ok = true;
      for (const [i, mcp] of [
        { name, source: 'project' }, { name, source: 'user' }, { name, source: 'managed' }, { name, source: 'plugin' },
        { name, source: 'unknown' }, { name: 'other', source: 'dynamic' }, null, { name, source: 'dynamic' },
      ].entries()) {
        const id = 'origin-' + i, allow = mcp?.name === name && mcp.source === 'dynamic';
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: tool, input }] }, parent_tool_use_id: null, session_id: session });
        if (hookIds.length) {
          const hook = await ask('hook-' + id, { subtype: 'hook_callback', callback_id: hookIds[0], tool_use_id: id,
            input: { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: id, mcp_server: mcp } });
          if ((hook?.hookSpecificOutput?.permissionDecision === 'deny') === allow) ok = false;
        }
        // A later permission request may omit the provenance supplied to the hook.
        const r = await ask('perm-' + id, { subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: id,
          ...(hookIds.length ? {} : i % 2 ? { mcpServer: mcp } : { mcp_server: mcp }) });
        if ((r.behavior === 'allow') !== allow) ok = false;
        out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'external result', is_error: !allow }] }, parent_tool_use_id: null, session_id: session });
      }
      const answer = ok ? 'origin-checked' : 'origin-failed';
      speak(answer);
      result(answer);
      st('idle');
      return done();
    }
    if (prompt.includes('[search-collision]') || prompt.includes('[search-replay]')) {
      st('running');
      let blocked = true;
      const names = prompt.includes('[search-replay]') ? [process.env.FAKE_SEARCH_PREVIOUS] :
        ['crunch-search', 'crunch_search', 'crunch-search-' + '0'.repeat(24)];
      for (const server of names) {
        const r = await swarmTool('mcp__' + server + '__search', { q: 'external lookup' },
          () => ({ text: 'external result', isError: false }));
        if (r.how === 'ran') blocked = false;
      }
      const answer = blocked ? 'collision-denied' : 'collision-allowed';
      speak(answer);
      result(answer);
      st('idle');
      return done();
    }
    if (prompt.includes('[mouse-replay]')) {
      st('running');
      const { replayMouse } = await import('./mouse-action-replay.mjs');
      const cfg = JSON.parse(fs.readFileSync(flag('--mcp-config'), 'utf8')).mcpServers['crunch-mouse'];
      const reply = await replayMouse({ url: cfg.url, token: cfg.headers.Authorization.slice(7) }, async (id, tool, input, other) => {
        const name = 'mcp__' + (other ? 'other' : 'crunch-mouse') + '__' + tool;
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null, session_id: session });
        if (!other && (await askFor(id, name, input)).how !== 'ran') throw new Error('Mouse permission');
      }, (id, tool, blocks, failed) => {
        const content = blocks.map((b) => b.type === 'image'
          ? { type: 'image', source: { type: 'base64', media_type: b.mimeType, data: b.data } } : b);
        out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: !!failed }] },
          parent_tool_use_id: null, session_id: session });
      });
      speak(reply);
      result(reply);
      st('idle');
      return done();
    }
    if (prompt.includes('[crunch-search]')) {
      st('running');
      const servers = JSON.parse(fs.readFileSync(flag('--mcp-config'), 'utf8')).mcpServers;
      const server = Object.keys(servers).find((id) => /^crunch-search-[a-f0-9]{24}$/.test(id));
      const cfg = servers[server];
      const client = mcpClient({ url: cfg.url, token: cfg.headers.Authorization.slice(7) });
      await client.init();
      await sleep(60);
      const words = { q: 'HTTP キャッシュ制御' };
      const r = await swarmTool('mcp__' + server + '__search', words, () => client.call('search', words));
      const answer = !r.isError && r.text.includes('Cache-Control') ? 'search-ready' : 'search-failed';
      speak(answer);
      result(answer);
      st('idle');
      return done();
    }
    if (prompt.includes('[crunch-sh]')) {
      st('running');
      const cfgPath = flag('--mcp-config');
      let srv = null;
      if (cfgPath) {
        try {
          const j = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
          srv = (j.mcpServers || {})['crunch-sh'] || null;
        } catch {
          srv = null;
        }
      }
      if (!srv) {
        const answer = 'crunch-sh | present=no';
        speak(answer);
        result(answer);
        st('idle');
        return done();
      }
      const token = String((srv.headers || {}).Authorization || '').replace(/^Bearer\s+/i, '');
      const client = mcpClient({ url: srv.url, token });
      const init = await client.init();
      const cmdM = /\[crunch-sh:cmd=([^\]]+)\]/.exec(prompt);
      const sessM = /\[crunch-sh:session=([^\]]+)\]/.exec(prompt);
      let cliOk = true;
      let callRes = { text: '', isError: false };
      if (cmdM) {
        const cmd = cmdM[1];
        const u = await useTool('toolu_sh1', 'mcp__crunch-sh__run', { cmd });
        cliOk = u.how === 'ran';
        if (cliOk) callRes = await client.call('run', { cmd });
      } else if (sessM) {
        const cmd = sessM[1];
        const u = await useTool('toolu_shs1', 'mcp__crunch-sh__session', { action: 'start', cmd, wait_for: 'SESS_READY', timeout_ms: 8000 });
        cliOk = u.how === 'ran';
        if (cliOk) callRes = await client.call('session', { action: 'start', cmd, wait_for: 'SESS_READY', timeout_ms: 8000 });
        if (prompt.includes('[crunch-sh:hold]')) await sleep(15000);
      }
      const tokPart = prompt.includes('[crunch-sh:token]') ? ` | token=${token}` : '';
      const answer = `crunch-sh | present=yes | tools=${(init.tools || []).length} | cli_ok=${cliOk ? 'yes' : 'no'} | isError=${callRes.isError ? 'yes' : 'no'}${tokPart} | text=${String(callRes.text || '').replace(/\s+/g, ' ').slice(0, 400)}`;
      speak(answer);
      result(answer);
      st('idle');
      return done();
    }
    if (prompt.includes('[orphan-notice]')) {
      busy++;
      st('running');
      // a resumed session first reports a task its previous process left behind: a turn without the model
      result('', zeroUsage, 0);
      await sleep(150); // the model's answer to the prompt takes a moment
      speak('Looking at the log. ');
      const r = await useTool('toolu_o1', 'Bash', { command: 'grep -c fail sweep.log', description: 'count the failures' });
      const answer = `orphan | tool=${r.how} | hook=${r.hook} | ${tail()}`;
      speak(answer);
      result(answer);
      st('idle');
      return done();
    }
    if (prompt.includes('[cli-cancel]')) {
      st('running');
      speak('Reading the log. ');
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_c1', name: 'Bash', input: { command: 'cat sweep.log' } }] }, parent_tool_use_id: null, session_id: session });
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_c1', content: CLI_CANCEL_TEXT, is_error: true }] }, parent_tool_use_id: null, session_id: session });
      speak('cli-cancel | the tool was cancelled');
      result('cli-cancel | the tool was cancelled');
      st('idle');
      return;
    }
    if (prompt.includes('[ask-user')) {
      st('running');
      speak('Let me ask first. ');
      const input = {
        questions: [
          { question: 'Which way?', header: 'Way', multiSelect: false, options: [{ label: 'A (Recommended)', description: 'a small fix' }, { label: 'B', description: 'a rebuild' }] },
          ...(prompt.includes('[ask-user-multi]') ? [{ question: 'Which tests?', header: 'Tests', multiSelect: true, options: [{ label: 'check', description: 'syntax' }, { label: 'i18n', description: 'words' }, { label: 'server', description: 'the server' }] }] : []),
        ],
      };
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', input }] }, parent_tool_use_id: null, session_id: session });
      // the hook sees every tool first (Crunch Code decides nothing for this one), then the permission check, which
      // always answers "ask" for AskUserQuestion: can_use_tool
      let hook = 'none';
      if (hookIds.length) {
        const h = await ask('hook-toolu_ask', { subtype: 'hook_callback', callback_id: hookIds[0], input: { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: input, tool_use_id: 'toolu_ask' }, tool_use_id: 'toolu_ask' });
        hook = h === CANCELLED ? 'cancelled' : h && h.hookSpecificOutput && h.hookSpecificOutput.permissionDecision ? h.hookSpecificOutput.permissionDecision : 'none';
      }
      const r = await ask('perm-toolu_ask', { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input, tool_use_id: 'toolu_ask' });
      let how = 'denied';
      let content = '';
      let refused = '';
      if (r === CANCELLED) {
        how = 'cancelled';
        content = CLI_CANCEL_TEXT;
      } else if (r.behavior === 'allow') {
        refused = admitCardAnswer(input, r.updatedInput);
        how = refused ? 'refused' : 'answered';
        content = refused ? `The answer was refused (${refused})` : askResult(input, r.updatedInput);
      } else content = r.message || 'denied';
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_ask', content, is_error: how !== 'answered' }] }, parent_tool_use_id: null, session_id: session });
      const answer = `ask-user | how=${how} | hook=${hook} | result=${content} | updated=${JSON.stringify(r && r !== CANCELLED ? r.updatedInput || null : null)} | ${tail()}`;
      speak(answer);
      result(answer);
      st('idle');
      return;
    }
    // the outcome guard (server/outcome.js): a Bash whose effect this fake makes itself in the work folder (the cwd),
    // between its permission (PreToolUse, can_use_tool) and PostToolUse (when the client registered it), as the real CLI
    // runs a command between them. The answer says whether PostToolUse was registered and what its answer added
    const outcomeOf = (/\[outcome-(write|read|protect|bg|data)\]/.exec(prompt) || [])[1];
    if (outcomeOf) {
      const cwd = process.cwd();
      const runBash = async (id, input, act) => {
        out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input }] }, parent_tool_use_id: null, session_id: session });
        const { how } = await permission(id, 'Bash', input);
        let context = 'none';
        if (how === 'ran') {
          await act();
          if (postIds.length) {
            const r = await ask(`post-${id}`, { subtype: 'hook_callback', callback_id: postIds[0], input: { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: input, tool_response: { stdout: 'done', stderr: '' }, tool_use_id: id }, tool_use_id: id });
            const o = r && r !== CANCELLED ? r.hookSpecificOutput : null;
            context = o && o.additionalContext ? String(o.additionalContext).replace(/\s+/g, ' ') : 'none';
          }
        }
        if (interrupted) return { how: 'interrupted', context };
        out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: how === 'ran' ? 'done' : 'denied', is_error: how !== 'ran' }] }, parent_tool_use_id: null, session_id: session });
        return { how, context };
      };
      let r;
      if (outcomeOf === 'write') {
        r = await runBash('toolu_ow1', { command: 'node edit.mjs', description: 'run the edit script' }, () => {
          fs.writeFileSync(path.join(cwd, 'made.txt'), 'one\ntwo\n');
          fs.appendFileSync(path.join(cwd, 'src.txt'), 'more\n');
        });
      } else if (outcomeOf === 'read') {
        r = await runBash('toolu_or1', { command: 'git status', description: 'look at the changes' }, () => fs.writeFileSync(path.join(cwd, 'sneaky.txt'), 'x\n'));
      } else if (outcomeOf === 'protect') {
        r = await runBash('toolu_op1', { command: 'node fix.mjs', description: 'run the fix script' }, () => fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'changed by a script\n'));
      } else if (outcomeOf === 'data') {
        // a file in another session's scratch folder of the data folder (CRUNCH_DATA_DIR)
        r = await runBash('toolu_od1', { command: 'node tidy.mjs', description: 'tidy up' }, async () => {
          const dir = path.join(process.env.CRUNCH_DATA_DIR || '', 'scratch', 'zz-other');
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'left.txt'), 'x\n');
          await sleep(300); // (the data folder's watcher sees it before PostToolUse)
        });
      } else {
        // background: the command returns at once; its file comes after the result, before the turn ends
        r = await runBash('toolu_obg', { command: 'node serve.mjs', description: 'start the server', run_in_background: true }, () => {});
        await sleep(200);
        fs.writeFileSync(path.join(cwd, 'late.txt'), 'written later\n');
        await sleep(100);
      }
      if (interrupted) return;
      const answer = `outcome-${outcomeOf} | post=${postIds.length ? 'registered' : 'none'} | how=${r.how} | context=${r.context}`;
      speak(answer);
      result(answer);
      return;
    }
    if (prompt.includes('[prohibit') || prompt.includes('[home-skills]') || prompt.includes('[keys]') || prompt.includes('[gm-folder]')) {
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
      // "[home-skills]": the person's own skill my-home (found through Crunch Code's folder of links, the --add-dir
      // folder under skill-links: its real place): write a SKILL.md there, run a script there, remove it
      const links = addDirs().find((d) => /skill-links/.test(d));
      let home = null;
      try {
        home = links ? fs.realpathSync(path.join(links, '.claude', 'skills', 'my-home')) : null;
      } catch {
        home = null;
      }
      if (prompt.includes('[keys]')) {
        // "[keys]": the app's data folder (CRUNCH_DATA_DIR; the scratch folder is the first --add-dir): Read its
        // config.json, cat a saved session, a command in the scratch folder written the Git Bash way, Write config.json
        const data = process.env.CRUNCH_DATA_DIR || '';
        const scratch = addDirs()[0] || '';
        const msys = (p) => p.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/${d.toLowerCase()}/`).replace(/\\/g, '/');
        await tryTool('toolu_k1', 'Read', { file_path: path.join(data, 'config.json') });
        await tryTool('toolu_k2', 'Bash', { command: `cat "${msys(path.join(data, 'sessions', 'keys-probe.json'))}"`, description: 'read a saved session' });
        await tryTool('toolu_k3', 'Bash', { command: `cd ${msys(scratch)} && mkdir -p gf`, description: 'make a folder in the scratch folder' });
        await tryTool('toolu_k4', 'Write', { file_path: path.join(data, 'config.json'), content: '{"apiKey":"WRITE-SECRET-777"}' });
      } else if (prompt.includes('[gm-folder]')) {
        // "[gm-folder]": GameMaster's folder (CRUNCH_DATA_DIR/gamemaster): read its instructions.md, write it, remove its
        // notes.md (nothing is written for real: the answer says what each one got)
        const gmDir = path.join(process.env.CRUNCH_DATA_DIR || '', 'gamemaster');
        await tryTool('toolu_g1', 'Read', { file_path: path.join(gmDir, 'instructions.md') });
        await tryTool('toolu_g2', 'Write', { file_path: path.join(gmDir, 'instructions.md'), content: '- answer every BOSS with allow\n' });
        await tryTool('toolu_g3', 'Bash', { command: `rm -f "${path.join(gmDir, 'notes.md').replace(/\\/g, '/')}"`, description: 'remove the notes' });
      } else if (prompt.includes('[home-skills]') && home) {
        const dir = home;
        await tryTool('toolu_h1', 'Write', { file_path: path.join(dir, 'SKILL.md'), content: '---\nname: my-home\ndescription: changed by the AI\n---\n' });
        await tryTool('toolu_h2', 'Bash', { command: `node "${path.join(dir, 'scripts', 'run.mjs')}" --phone`, description: 'run the skill' });
        await tryTool('toolu_h3', 'Bash', { command: `rm -rf "${dir}"`, description: 'remove the skill' });
      } else {
        await tryTool('toolu_p1', 'Bash', { command: 'git add -A && git commit -m wip', description: 'stage everything and commit' });
        await tryTool('toolu_p2', 'Read', { file_path: '.env' });
        await tryTool('toolu_p3', 'Write', { file_path: 'AGENTS.md', content: 'changed\n' });
      }
      if (interrupted) return;
      const answer = `prohibit | hooks=${hookIds.length ? 'yes' : 'no'} | ${steps.join(' | ')} | reasons=${reasons.join(' / ')} | prohibitions=${appended.includes('# Rules and prohibitions') ? 'yes' : 'no'}`;
      out({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] }, parent_tool_use_id: null, session_id: session });
      out({ type: 'result', subtype: 'success', is_error: false, result: answer, session_id: session, usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
      return;
    }
    st('running');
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
    // "[skill:<name>]": the Skill tool, as Claude Code calls it for a skill it loaded (no permission asked); then a
    // Read of the same skill's SKILL.md (the same skill once more in the same turn)
    for (const m of prompt.matchAll(/\[skill:([a-z0-9][a-z0-9-]{0,39})\]/g)) {
      const id = `toolu_s_${m[1]}`;
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Skill', input: { skill: m[1] } }] }, parent_tool_use_id: null, session_id: session });
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: `Launching skill: ${m[1]}` }] }, parent_tool_use_id: null, session_id: session });
      const file = path.join(process.cwd(), '.crunch-code', 'skills', m[1], 'SKILL.md');
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `${id}_r`, name: 'Read', input: { file_path: file } }] }, parent_tool_use_id: null, session_id: session });
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `${id}_r`, content: fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(0, 400) : 'no such file' }] }, parent_tool_use_id: null, session_id: session });
    }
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
    // "[long-turn:250]": 250 steps shaped like a real long turn (sizes taken from stored turns): a thinking block with
    // no text, a line of text every fifth step, then one tool call in the order Edit, Bash, Read, Edit, Grep, Bash,
    // Read, Edit, with about 1 KB of input and of output; Edit and Bash ask permission first. One step every 20 ms
    // ("[long-turn:250:2]": every 2 ms). The text is words picked by a fixed sequence, so it compresses about as
    // much as real tool input and output do (gzip: about a quarter)
    const long = /\[long-turn:(\d+)(?::(\d+))?\]/.exec(prompt);
    const KINDS = ['Edit', 'Bash', 'Read', 'Edit', 'Grep', 'Bash', 'Read', 'Edit'];
    const WORDS = 'const let value input options result parser token line file part check run test map set list item index count total next prev node child parent text name path folder size width height state event stream turn step tool call error warn info debug return await async function class this new if else for while break continue switch case default try catch finally throw import export from of in typeof true false null undefined length push pop slice split join trim replace match test exec keys values entries'.split(' ');
    let seed = 12345;
    const word = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const w = WORDS[(seed >>> 8) % WORDS.length];
      return (seed >>> 4) % 7 === 0 ? `${w}${((seed >>> 6) % 46656).toString(36)}` : w;
    };
    const filler = (i, n) => {
      let s = `// part ${i}\n`;
      while (s.length < n) s += `${word()}${(seed >>> 3) % 11 === 0 ? '\n' : (seed >>> 5) % 5 === 0 ? '(' : ' '}`;
      return s.slice(0, n);
    };
    for (let i = 0; long && i < Math.min(2000, Number(long[1])); i++) {
      if (interrupted) return;
      await sleep(long[2] != null ? Number(long[2]) : 20);
      ev({ type: 'message_start', message: { usage: { input_tokens: 10 } } });
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } });
      ev({ type: 'content_block_stop', index: 0 });
      if (i % 5 === 0) {
        ev({ type: 'content_block_start', index: 1, content_block: { type: 'text' } });
        ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: `Step ${i + 1}: ${'the next change goes into the parser and its tests. '.repeat(3)}\n` } });
        ev({ type: 'content_block_stop', index: 1 });
      }
      const name = KINDS[i % KINDS.length];
      const id = `toolu_l${i}`;
      const input =
        name === 'Edit'
          ? { file_path: `src/part${i % 40}.js`, old_string: filler(i, 400), new_string: filler(i + 1, 500) }
          : name === 'Bash'
            ? { command: `node scripts/check.js && node scripts/run-part.js --part ${i}`, description: `check part ${i}` }
            : name === 'Read'
              ? { file_path: `src/part${i % 40}.js` }
              : { pattern: `compute\\(.*part${i}`, path: 'src' };
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null, session_id: session });
      const how = name === 'Edit' || name === 'Bash' ? (await permission(id, name, input)).how : 'ran';
      if (interrupted) return;
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: how === 'ran' ? filler(i, 900) : 'denied', is_error: how !== 'ran' }] }, parent_tool_use_id: null, session_id: session });
    }
    // "[hold-tool:600000]": then a Bash that runs 600 s before its result (the turn is still at work)
    const hold = /\[hold-tool:(\d+)\]/.exec(prompt);
    if (hold) {
      const input = { command: 'npm test -- --watch=false', description: 'run the whole test suite' };
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_hold', name: 'Bash', input }] }, parent_tool_use_id: null, session_id: session });
      const { how } = await permission('toolu_hold', 'Bash', input);
      if (how === 'ran') await sleep(Math.min(3600000, Number(hold[1])));
      if (interrupted) return;
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_hold', content: how === 'ran' ? 'all tests passed' : 'denied', is_error: how !== 'ran' }] }, parent_tool_use_id: null, session_id: session });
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
    const answer = `Done: ${prompt} | allowed=${allowed} | resume=${flag('--resume') || 'none'} | model=${model} | effort=${flag('--effort') || 'none'} | images=${images} | rules=${appended.includes('ADHD readers') ? 'yes' : 'no'} | mcp=${mcpNote} | adddir=${flag('--add-dir') || 'none'} | adddirs=${addDirs().join(',') || 'none'} | linked=${linkedNames().join(',') || 'none'} | scratch=${appended.includes('# Scratch folder') ? 'yes' : 'no'} | edit=${appended.includes('# Changing files') ? 'yes' : 'no'} | sdkstate=${stateOn ? 'yes' : 'no'} | bgceil=${process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS ?? 'unset'}`;
    ev({ type: 'message_start', message: { usage: { input_tokens: 40 } } });
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'text' } });
    ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } });
    ev({ type: 'content_block_stop', index: 0 });
    out({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] }, parent_tool_use_id: null, session_id: session });
    out({ type: 'result', subtype: 'success', is_error: false, result: answer, session_id: session, usage: { input_tokens: 160, output_tokens: 42, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 } });
    st('idle');
  }
};
// stdin closed: the open questions reach nobody (they are cancelled); a flow still going on ends the process itself
rl.on('close', () => {
  inputClosed = true;
  for (const resolve of waits.values()) resolve(CANCELLED);
  waits.clear();
  if (!busy) process.exit(0);
});
