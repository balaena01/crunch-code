// A stand-in for the `codex` CLI that speaks the app-server protocol (JSON-RPC over stdio, no
// "jsonrpc" field), so the tests can drive a "Codex" session without the real one.
//   codex --version          → codex-cli 9.9.9
//   codex logout / login     → exit 0
//   codex app-server         → initialize, account/read, model/list, thread/start|resume,
//                              turn/start (reasoning, a command that asks approval, an answer),
//                              turn/interrupt
// The answer reports what it was given (resumed thread, developer instructions, model, effort,
// images) so tests can check the adapter's requests. "[view-image]" in the prompt: a view_image item and an MCP
// tool that returns a picture. "[prohibit]": a command that stages everything and a change to AGENTS.md, each
// asking approval; the answer says the decisions and whether a notice came before the prompt. "[keys]": two commands
// on the app's data folder (CRUNCH_DATA_DIR: its config.json, a saved session) and a change to its config.json.
// "[gm-folder]": a change to GameMaster's instructions.md (CRUNCH_DATA_DIR/gamemaster) and a command that removes its
// notes.md, each asking approval; the answer says the decisions.
// turn/start with outputSchema (the orchestrator's reviewer / planner): no approval, the answer is
// JSON that fits the schema (verdicts for every "### tN" in the prompt).
// Skills: skills/extraRoots/set is kept (the answer says roots=…), skills/list lists <cwd>/.agents/skills and the
// extra folders, and "[skill:<name>]" in the prompt reads that skill's SKILL.md with a shell command.
// Instructions during a turn: turn/steer {threadId, expectedTurnId, input} is taken while a turn runs and its
// expectedTurnId is that turn's id (turn/start answers with the real id), else an error as Codex gives it.
// "steer-wait" in the prompt: the turn waits up to 5 s for a turn/steer, then answers "steered: <its text>"
// ("steered: none" when none came).
// "[compact]": a compaction before the usual turn (thread/tokenUsage/updated 210 000 of 258 400, a contextCompaction
// item, thread/compacted).
// "[spawn-tree]" / "[spawn-tree-stuck]": a command tree for the STOP test (scripts/harness-abort-test.mjs; see below).
// "[sandbox-test]": a test run with or without the sandbox words (scripts/codex-sandbox-test.mjs; see runTurn).
// "[outcome-…]": commands whose files the outcome guard looks at (scripts/lib/outcome-checks.mjs; see outcomeTurn).
// "[ask-user]": request_user_input (item/tool/requestUserInput), only with -c features.default_mode_request_user_input=true
// "[ask-message]": async questions in a completed agentMessage, with no server request
// and initialize's experimentalApi, as Codex 0.172 does; the answer echoes what came back (a secret one as its length).
// A Swarm agent (CRUNCH_SWARM_AGENT set, -c mcp_servers.crunch.url=…): the board is the MCP server "crunch", reached
// over HTTP with the token from the variable bearer_token_env_var names, each call asked first (elicitation) when
// default_tools_approval_mode is "prompt".
//   [swarm-mix] (not the first agent) takes "codex file"; a change to codex.txt before swarm_acquire (must be
//               declined), waits up to 5 s for the reason (turn/steer); swarm_acquire; the change again (written for
//               real); a command its sandbox runs without asking, whose output carries its environment with the token
//               (the worst case); ends its turn holding the task. The answer says what it got and which
//               shell_environment_policy.set overrides it was given
//   a later turn (a wake): reads the board, finishes the running tasks it holds, swarm_done; says whether its thread
//               was resumed
import readline from 'node:readline';
import fsMod from 'node:fs';
import pathMod from 'node:path';
import { mcpClient, boardOf, taskId } from './fake-mcp-client.mjs';
import { startTree } from './fake-tree.mjs';

const argv = process.argv.slice(2);
let extraRoots = []; // skills/extraRoots/set
// "[spawn-tree]" in the prompt (scripts/harness-abort-test.mjs): a child that starts a grandchild (fake-tree.mjs),
// and the turn waits for turn/interrupt, which ends only the child (the grandchild keeps running).
// "[spawn-tree-stuck]": turn/interrupt gets no answer (it only starts one more tree: tree-pids-late.json) and stdin
// closing does not end the process (only a kill does)
let tree = null;
let treeStuck = false;
let lateTree = null;
// the skills (folders with a SKILL.md) in one skills folder, as skills/list lists them
const skillsIn = (dir, scope) => {
  let names = [];
  try {
    names = fsMod.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => fsMod.existsSync(pathMod.join(dir, n, 'SKILL.md'))).map((n) => ({ name: n, description: '', enabled: true, path: pathMod.join(dir, n, 'SKILL.md'), scope }));
};
if (argv[0] === '--version') {
  console.log('codex-cli 9.9.9');
  process.exit(0);
}
if (argv[0] === 'logout' || argv[0] === 'login') process.exit(0);
// codex exec (the character pipeline): the prompt arrives on stdin, the last message goes to -o.
//   a drawing job ("copy only that PNG to <path>") → a test picture there + a self-check report
//   the settings draft ("reply with ONLY one JSON object") → a JSON draft
//   finding parts ("Reply with only the BOX lines") → BOX lines
if (argv[0] === 'exec') {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { drawAsset } = await import('./fake-draw.mjs');
  const get = (f) => {
    const i = argv.indexOf(f);
    return i >= 0 ? argv[i + 1] : null;
  };
  const cwd = get('-C') || process.cwd();
  const out = get('-o');
  const sandbox = get('--sandbox');
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  const say = (text) => out && fs.writeFileSync(out, text);
  if (/reply with ONLY one JSON object/i.test(prompt)) {
    const ref = (prompt.match(/\b(ref\/[\w.-]+\.png)/) || [])[1] || 'ref/x.png';
    say(`Here you go:\n${JSON.stringify({ look: 'a small test hero with brown skin, cyan eyes, a white coat and a red scarf', details: ['Scarf: one red band across the chest.', 'Eyes: two cyan squares.', 'Coat: plain white, no buttons.'], personality: 'cheerful and curious', attack: 'a red slash arcs forward', skill: '1 a spark, 2 it grows, 3 it bursts, 4 a pose', notes: 'palette #96644a #00dcff #f0f2f8 #c81e28, outline #101222', doubts: ['マフラーの帯は1本と書きました。横からの絵では2本に見えます。'], compare: [{ label: 'face', ref, box: [2, 2, 20, 20] }, { label: 'scarf', ref, box: [0, 30, 64, 10] }, { label: 'too big', ref, box: [0, 0, 999, 999] }] })}\n`);
    process.exit(sandbox === 'read-only' ? 0 : 5);
  }
  if (/comparison sheet/.test(prompt)) {
    if (sandbox !== 'read-only') process.exit(6);
    say('COUNT 1: eyes | reference 2 | new 2 | SAME\nCOUNT 2: lines in the band | reference 1 | new 2 | DIFF');
    process.exit(0);
  }
  if (/Reply with only the BOX lines/.test(prompt)) {
    say('BOX face: 300 150 650 400\nBOX scarf: 300 520 650 60');
    process.exit(0);
  }
  const m = prompt.match(/copy only that PNG to (\S+?) \(relative to the working directory\)/);
  if (!m || sandbox !== 'workspace-write') process.exit(3);
    if (prompt.includes('[require-image]') && !argv.some((a) => a.startsWith('--image=') && fs.existsSync(a.slice(8)))) process.exit(4);
  const target = path.join(cwd, m[1]);
  const asset = path.basename(target).replace(/(-v\d+)?\.png$/, '');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, drawAsset(asset, null, prompt));
  if (asset === 'sheet-cutin-go') {
    say('[cutin-go] 1. WRONG: scarf width\n[cutin-win] 1. OK');
    process.exit(0);
  }
  say(`Saved ${m[1]} (1 generation)\n1. OK\n2. ${asset === 'cutin-go' ? 'WRONG: the scarf band is too thin' : 'OK'}\n${asset.startsWith('cutin-') ? 'BOX face: 300 150 650 400\nBOX scarf: 300 520 650 60\n' : ''}`);
  process.exit(0);
}
if (argv[0] !== 'app-server') process.exit(2);

const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
let initialized = false;
let experimentalApi = false; // initialize's capabilities.experimentalApi ([ask-user])
let nextServerId = 100;
const waiting = new Map(); // server request id → resolve
const threads = new Map(); // id → { instructions }
let current = null; // { threadId, turnId, interrupted }

const notify = (method, params) => out({ method, params });
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextServerId++;
    waiting.set(id, resolve);
    out({ id, method, params });
  });

// ── a Swarm agent (see the top) ──
const swc = { client: null, ready: null, n: 0, tokenVar: '' };
const argOf = (k) => {
  const a = argv.find((x) => x.startsWith(`${k}=`));
  return a ? a.slice(k.length + 1) : null;
};
async function swarmTurn(params, thread, turnId, text) {
  const threadId = params.threadId;
  const turn = current;
  if (!swc.client) {
    swc.tokenVar = JSON.parse(argOf('mcp_servers.crunch.bearer_token_env_var') || '""');
    swc.client = mcpClient({ url: JSON.parse(argOf('mcp_servers.crunch.url')), token: process.env[swc.tokenVar] || '' });
    swc.ready = swc.client.init();
  }
  await swc.ready;
  const asks = argOf('mcp_servers.crunch.default_tools_approval_mode') === '"prompt"';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const call = async (tool, args = {}) => {
    const id = `sw${++swc.n}`;
    notify('item/started', { threadId, turnId, item: { type: 'mcpToolCall', id, server: 'crunch', tool, arguments: args, status: 'inProgress' } });
    let ok = true;
    if (asks) {
      const e = await ask('mcpServer/elicitation/request', { threadId, turnId, serverName: 'crunch', mode: 'form', _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: tool, tool_params: args }, message: `Allow the crunch MCP server to run tool "${tool}"?`, requestedSchema: { type: 'object', properties: {} } });
      ok = !!(e && e.action === 'accept');
    }
    const r = ok ? await swc.client.call(tool, args) : { text: '', isError: true };
    notify('item/completed', { threadId, turnId, item: { type: 'mcpToolCall', id, server: 'crunch', tool, status: ok ? 'completed' : 'failed', result: ok ? { content: [{ type: 'text', text: r.text }], isError: r.isError } : null, error: ok ? null : { message: 'user rejected MCP tool call' } } });
    return { ...r, ok };
  };
  const board = async () => boardOf((await call('swarm_board')).text);
  // a change the way apply_patch asks for one (the read-only sandbox): written for real when accepted
  const change = async (file, content) => {
    const id = `fc${++swc.n}`;
    const changes = [{ path: file, kind: { type: 'add' }, diff: content }];
    notify('item/started', { threadId, turnId, item: { type: 'fileChange', id, changes, status: 'inProgress' } });
    const r = await ask('item/fileChange/requestApproval', { threadId, turnId, itemId: id, changes, reason: 'write the file', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'] });
    const accepted = !!r && (r.decision === 'accept' || r.decision === 'acceptForSession');
    if (accepted) fsMod.writeFileSync(pathMod.join(process.cwd(), file), content);
    notify('item/completed', { threadId, turnId, item: { type: 'fileChange', id, changes, status: accepted ? 'completed' : 'declined' } });
    return r && r.decision;
  };
  const answer = (t) => {
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: t });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: t } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
  };
  if (/^(目標|Goal):/m.test(text) && text.includes('[swarm-mix]')) {
    let t = taskId(await board(), 'codex file');
    for (let i = 0; !t && i < 30; i++) {
      await sleep(200);
      t = taskId(await board(), 'codex file');
    }
    await call('swarm_claim', { task: t });
    await call('swarm_start', { task: t });
    const d1 = await change('codex.txt', 'from codex\n');
    if (!turn.steers.length) {
      await new Promise((resolve) => {
        turn.onSteer = resolve;
        setTimeout(resolve, 5000);
      });
    }
    turn.onSteer = null;
    const steer = turn.steers.join(' / ').replace(/\s+/g, ' ');
    await call('swarm_acquire', { task: t, paths: ['codex.txt'] });
    const d2 = await change('codex.txt', 'from codex\n');
    // a command the sandbox runs without asking, printing its environment: the token in its output (the worst case)
    notify('item/started', { threadId, turnId, item: { type: 'commandExecution', id: 'env1', command: 'env', cwd: '.', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null } });
    notify('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: 'env1', command: 'env', status: 'completed', aggregatedOutput: `PORT=${process.env.PORT || ''}\n${swc.tokenVar}=${process.env[swc.tokenVar] || ''}\n`, exitCode: 0 } });
    return answer(`swarm-codex | asks=${asks} | first=${d1} | steer=${steer.slice(0, 300) || 'none'} | second=${d2} | setToken=${argv.includes('shell_environment_policy.set.CRUNCH_SWARM_TOKEN=""')} | setPort=${argOf('shell_environment_policy.set.PORT') || 'none'} | setAgent=${argOf('shell_environment_policy.set.CRUNCH_SWARM_AGENT') || 'none'} | resumed=${thread.resumed}`);
  }
  // a wake: finish what runs, done
  const me = process.env.CRUNCH_SWARM_AGENT;
  const mine = ((await board()).tasks || []).filter((x) => x.holder === me && x.status === 'running');
  for (const x of mine) await call('swarm_finish', { task: x.id, ok: true, summary: 'finished on wake' });
  await call('swarm_done');
  return answer(`swarm-codex-wake | resumed=${thread.resumed} | finished=${mine.map((x) => x.id).join(',') || 'none'}`);
}

// "[outcome-…]": commands whose files the outcome guard looks at (O4; scripts/lib/outcome-checks.mjs). Each command
// asks for escalation (item/commandExecution/requestApproval) and does its writes only when accepted.
//   [outcome-write]   a command that writes made.txt and adds a line to src.txt; while it runs, an apply_patch writes
//                     patched.txt (an edit's file, not the command's); then a command the read-only sandbox runs
//                     without asking (it cannot write)
//   [outcome-protect] a command (its words name no file) that changes AGENTS.md; "[outcome-hold]": its result waits for
//                     <cwd>/.git/outcome-go or turn/interrupt (the test switches the session's mode or presses STOP
//                     meanwhile). Then the turn goes on
//                     until turn/interrupt (10 s at most; the answer says interrupted=no)
//   [outcome-key]     the same, changing the data folder's config.json (CRUNCH_DATA_DIR)
//   [outcome-said]    no tool; the answer says which words of the outcome guard came before the prompt
async function outcomeTurn(params, thread, turnId, text) {
  const threadId = params.threadId;
  const turn = current;
  const cwd = process.cwd();
  const decisions = ['accept', 'acceptForSession', 'decline', 'cancel'];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const answer = (t) => {
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'oa', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'oa', delta: t });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'oa', text: t } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
  };
  // a command asked for; run(): what it does when accepted
  const command = async (id, cmd, run) => {
    notify('item/started', { threadId, turnId, item: { type: 'commandExecution', id, command: cmd, cwd, status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null } });
    const r = await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: id, command: cmd, cwd, reason: 'it writes files', availableDecisions: decisions });
    const ok = !!r && (r.decision === 'accept' || r.decision === 'acceptForSession');
    if (ok && run) await run();
    if (turn.interrupted) return r && r.decision;
    notify('item/completed', { threadId, turnId, item: { type: 'commandExecution', id, command: cmd, cwd, status: ok ? 'completed' : 'declined', aggregatedOutput: ok ? 'done\n' : null, exitCode: ok ? 0 : null } });
    return r && r.decision;
  };
  if (text.includes('[outcome-said]')) return answer(`outcome-said | back=${/put them back as they were/.test(text) ? 'yes' : 'no'} | kept=${/let the change stay this once/.test(text) ? 'yes' : 'no'}`);
  if (text.includes('[outcome-write]')) {
    let patch = null;
    const d = await command('ow1', "/bin/bash -lc 'node build.js'", async () => {
      const file = pathMod.join(cwd, 'patched.txt');
      const changes = [{ path: file, kind: { type: 'add' }, diff: 'patched\n' }];
      notify('item/started', { threadId, turnId, item: { type: 'fileChange', id: 'ow2', changes, status: 'inProgress' } });
      const r = await ask('item/fileChange/requestApproval', { threadId, turnId, itemId: 'ow2', changes, reason: 'add a file', availableDecisions: decisions });
      patch = r && r.decision;
      const ok = patch === 'accept' || patch === 'acceptForSession';
      if (ok) fsMod.writeFileSync(file, 'patched\n');
      notify('item/completed', { threadId, turnId, item: { type: 'fileChange', id: 'ow2', changes, status: ok ? 'completed' : 'declined' } });
      fsMod.writeFileSync(pathMod.join(cwd, 'made.txt'), 'one\ntwo\n');
      fsMod.appendFileSync(pathMod.join(cwd, 'src.txt'), 'more\n');
    });
    if (turn.interrupted) return;
    notify('item/started', { threadId, turnId, item: { type: 'commandExecution', id: 'ow3', command: "/bin/bash -lc 'cat src.txt'", cwd, status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null } });
    notify('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: 'ow3', command: "/bin/bash -lc 'cat src.txt'", cwd, status: 'completed', aggregatedOutput: 'one\nmore\n', exitCode: 0 } });
    return answer(`outcome-write | cmd=${d} | patch=${patch}`);
  }
  if (text.includes('[outcome-protect]') || text.includes('[outcome-key]')) {
    const key = text.includes('[outcome-key]');
    const d = await command('op1', "/bin/bash -lc 'node tidy.js'", async () => {
      if (key) fsMod.appendFileSync(pathMod.join(process.env.CRUNCH_DATA_DIR || cwd, 'config.json'), '\n');
      else fsMod.writeFileSync(pathMod.join(cwd, 'AGENTS.md'), 'rules changed by a command\n');
      if (text.includes('[outcome-hold]')) for (let i = 0; i < 300 && !turn.interrupted && !fsMod.existsSync(pathMod.join(cwd, '.git', 'outcome-go')); i++) await sleep(50);
    });
    if (turn.interrupted) return;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'ow', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'ow', delta: 'still working ' });
    for (let i = 0; i < 200 && !turn.interrupted; i++) await sleep(50);
    if (turn.interrupted) return; // (turn/interrupt answered turn/completed "interrupted")
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'ow', text: 'still working ' } });
    return answer(`outcome-protect | cmd=${d} | interrupted=no`);
  }
  return answer('outcome | unknown marker');
}

function strictSchemaError(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const error = strictSchemaError(child);
      if (error) return error;
    }
    return null;
  }
  if ([].concat(node.type).includes('object') || Object.hasOwn(node, 'properties')) {
    const props = node.properties;
    if (node.additionalProperties !== false || !props || typeof props !== 'object' || Array.isArray(props)) {
      return "Invalid schema for response_format 'codex_output_schema': 'schema.additionalProperties' is required to be supplied and to be false when strict is true.";
    }
    if (!Array.isArray(node.required) || Object.keys(props).some(key => !node.required.includes(key))) {
      return "Invalid schema for response_format 'codex_output_schema': 'required' must include every property.";
    }
  }
  return strictSchemaError(Object.values(node.properties || {})) || strictSchemaError(node.items) ||
    strictSchemaError(node.anyOf) || strictSchemaError(node.oneOf);
}

async function runTurn(params, thread, turnId) {
  const threadId = params.threadId;
  current = { threadId, turnId, interrupted: false, steers: [], onSteer: null };
  const text = (params.input || []).filter((i) => i.type === 'text').map((i) => i.text).join(' ');
  const images = (params.input || []).filter((i) => i.type === 'localImage' || i.type === 'image').length;
  // a skill called by name: Codex's own skill input ({ type: 'skill', name, path }); the answer names it (skill=)
  const skillIn = (params.input || []).find((i) => i.type === 'skill') || null;
  notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } });
  if (text.includes('[spawn-tree')) {
    treeStuck = text.includes('[spawn-tree-stuck]');
    tree = startTree();
    return; // the turn waits for turn/interrupt
  }
  if (text.includes('[btw-echo]')) {
    const answer = `Codex btw-echo | threadId=${threadId} | forkedFrom=${thread.forkedFrom || 'none'} | ephemeral=${thread.ephemeral ? 'yes' : 'no'} | noTools=${thread.noTools ? 'yes' : 'no'} | carry=${text.includes('<earlier-conversation>') ? 'yes' : 'no'} | inProgress=${text.includes('<in-progress-turn>') ? 'yes' : 'no'}`;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'btw-a1', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'btw-a1', delta: answer });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'btw-a1', text: answer } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  // "[sandbox-test]" (scripts/codex-sandbox-test.mjs): a test run, as the model did it in the Swarm runs of 2026-12-07
  // with and without the sandbox words in its developer instructions (server/harness/codex.js sandboxWords). With
  // them: it asks for escalation on the first try. Without them: `npm test` runs in the read-only sandbox first and
  // fails there (exit 1, no output, as on Windows), and it asks only after that. The command runs only when the
  // approval says accept. The answer: words, first=escalated|sandbox-failed, decision, ran, sandbox (thread/start),
  // policy (turn/start)
  if (text.includes('[sandbox-test]')) {
    const words = (thread.instructions || '').includes('Ask for escalated permissions for such a command on the first try');
    const command = 'npm test';
    const cmdItem = (id, extra) => ({ type: 'commandExecution', id, command, cwd: process.cwd(), ...extra });
    let first = 'escalated';
    if (!words) {
      first = 'sandbox-failed';
      notify('item/started', { threadId, turnId, item: cmdItem('sb-1', { status: 'inProgress' }) });
      notify('item/completed', { threadId, turnId, item: cmdItem('sb-1', { status: 'failed', exitCode: 1, aggregatedOutput: '' }) });
    }
    notify('item/started', { threadId, turnId, item: cmdItem('sb-2', { status: 'inProgress' }) });
    const r = await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: 'sb-2', command, cwd: process.cwd(), reason: 'Run the tests outside the read-only sandbox', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'] });
    if (current && current.interrupted) return;
    const ran = !!r && (r.decision === 'accept' || r.decision === 'acceptForSession');
    notify('item/completed', { threadId, turnId, item: cmdItem('sb-2', ran ? { status: 'completed', exitCode: 0, aggregatedOutput: 'tests: 3 passed' } : { status: 'declined' }) });
    const answer = `sandbox-test | words=${words ? 'yes' : 'no'} | rules=${(thread.instructions || '').includes('ADHD readers') ? 'yes' : 'no'} | first=${first} | decision=${r && r.decision} | ran=${ran ? 'yes' : 'no'} | sandbox=${thread.sandbox || 'none'} | policy=${(params.sandboxPolicy && params.sandboxPolicy.type) || 'none'}`;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'sb-answer', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'sb-answer', delta: answer });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'sb-answer', text: answer } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  if (process.env.CRUNCH_SWARM_AGENT && argOf('mcp_servers.crunch.url')) return swarmTurn(params, thread, turnId, text);
  if (text.includes('[outcome-')) return outcomeTurn(params, thread, turnId, text);
  // Capture the received prompt in a test workspace; the answer itself does not echo it.
  if ((params.input || []).some((i) => i.type === 'text' && i.text === '[handoff-write]')) {
    const id = 'handoff-file';
    const file = 'handoff-input.txt';
    const changes = [{ path: file, kind: { type: 'add' }, diff: text }];
    notify('item/started', { threadId, turnId, item: { type: 'fileChange', id, changes, status: 'inProgress' } });
    const decision = await ask('item/fileChange/requestApproval', { threadId, turnId, itemId: id, changes, availableDecisions: ['accept', 'decline'] });
    const accepted = decision?.decision === 'accept';
    if (accepted) fsMod.writeFileSync(pathMod.join(process.cwd(), file), text);
    notify('item/completed', { threadId, turnId, item: { type: 'fileChange', id, changes, status: accepted ? 'completed' : 'declined' } });
    const answer = 'Codex finished the handoff note.';
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'handoff-answer', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'handoff-answer', delta: answer });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'handoff-answer', text: answer } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  // "[compact]": Codex compacts its conversation first, as 0.172's schema says (the token usage before it, the
  // contextCompaction item, the older thread/compacted), then the usual turn
  if (text.includes('[compact]')) {
    notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { last: { totalTokens: 210000, inputTokens: 205000, cachedInputTokens: 0, outputTokens: 5000, reasoningOutputTokens: 0 }, total: { totalTokens: 900000, inputTokens: 880000, cachedInputTokens: 0, outputTokens: 20000, reasoningOutputTokens: 0 }, modelContextWindow: 258400 } });
    notify('item/started', { threadId, turnId, item: { type: 'contextCompaction', id: 'cmp1' } });
    await new Promise((r) => setTimeout(r, 200));
    notify('item/completed', { threadId, turnId, item: { type: 'contextCompaction', id: 'cmp1' } });
    notify('thread/compacted', { threadId, turnId });
  }
  if (text.includes('steer-wait')) {
    const turn = current;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a0', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a0', delta: 'Working on it. ' });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a0', text: 'Working on it. ' } });
    if (!turn.steers.length) {
      await new Promise((resolve) => {
        turn.onSteer = resolve;
        setTimeout(resolve, 5000);
      });
    }
    turn.onSteer = null;
    if (turn.interrupted) return;
    const answer = `steered: ${turn.steers.length ? turn.steers.join(' / ') : 'none'}`;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: answer });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: answer } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  if (params.outputSchema) {
    const message = strictSchemaError(params.outputSchema);
    if (message) {
      notify('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: { message } } });
      current = null;
      return;
    }
    const props = params.outputSchema.properties || {};
    const ids = [...text.matchAll(/^### (t\d+)/gm)].map((m) => m[1]);
    let value = { tasks: [] };
    if (props.verdict) value = { verdict: 'holds', reason: 'fake codex refuter holds' };
    else if (props.confirmed) value = { confirmed: true, reason: 'fake codex confirmed', narrowedRepro: null, narrowedExpect: null, narrowedExpectExit: null };
    else if (props.candidates) {
      value = {
        candidates: text.includes('[codex-optional-nulls]')
          ? [{ text: 'no git add -A', commands: null, source: { file: 'AGENTS.md', quote: 'no git add -A' } }]
          : [],
        notes: null,
      };
    } else if (props.results) {
      value = { results: Array.from({ length: props.results.minItems || 1 }, () => ({ verdict: 'met', evidence: 'fake codex evidence' })) };
    } else if (props.verdicts) {
      value = { verdicts: ids.map((id) => ({ taskId: id, success: true, score: 0.75, reason: 'fake codex says ok' })), report: 'Fake Codex report | schema=yes' };
    } else if (props.summary) {
      value = { summary: 'fake codex plan', ...(props.commitTitle ? { commitTitle: 'Scout with Codex' } : {}), tasks: [{ id: 't1', type: 'research', title: 'Codex scout', ...(props.commitTitle ? { commitTitle: 'Scout the code with Codex' } : {}), spec: 'Look around.' }] };
    }
    const json = JSON.stringify(value);
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: json });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: json } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  // request_user_input (Codex 0.172): offered in Default mode only with the feature default_mode_request_user_input, and
  // sent only to a client that initialized with experimentalApi; without both the model is told it is unavailable.
  // Two questions: one with options and "other", one secret (its answer is echoed only as its length)
  if (text.includes('[mouse-replay]')) {
    const { replayMouse } = await import('./mouse-action-replay.mjs');
    const url = JSON.parse(argOf('mcp_servers.crunch_mouse.url'));
    const token = process.env[JSON.parse(argOf('mcp_servers.crunch_mouse.bearer_token_env_var'))];
    const reply = await replayMouse({ url, token }, async (id, tool, input, other) => {
      const server = other ? 'other' : 'crunch_mouse';
      notify('item/started', { threadId, turnId, item: { type: 'mcpToolCall', id, server, tool, arguments: input, status: 'inProgress' } });
      if (!other) {
        const permission = await ask('mcpServer/elicitation/request', {
          threadId, turnId, serverName: server, mode: 'form', message: 'Mouse?',
          _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: tool, tool_params: input },
          requestedSchema: { type: 'object', properties: {} },
        });
        if (permission?.action !== 'accept') throw new Error('Mouse permission');
      }
    }, (id, tool, content, failed) => {
      notify('item/completed', { threadId, turnId, item: { type: 'mcpToolCall', id, status: failed ? 'failed' : 'completed',
        result: { content }, error: failed ? { message: content[0].text } : null } });
    });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: reply });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  if (text.includes('[crunch-search]')) {
    // Synthetic delayed discovery and permission exchange. Never echo arguments or credentials.
    const url = JSON.parse(argOf('mcp_servers.crunch_search.url'));
    const name = JSON.parse(argOf('mcp_servers.crunch_search.bearer_token_env_var'));
    const client = mcpClient({ url, token: process.env[name] });
    const init = await client.init();
    await new Promise((resolve) => setTimeout(resolve, 75));
    const args = { q: 'Python parallel tasks' };
    const item = { type: 'mcpToolCall', id: 'search1', server: 'crunch_search', tool: 'search' };
    notify('item/started', { threadId, turnId, item: { ...item, status: 'inProgress', arguments: args } });
    const permission = await ask('mcpServer/elicitation/request', {
      threadId, turnId, serverName: item.server, mode: 'form', message: 'Search?',
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: item.tool, tool_params: args },
      requestedSchema: { type: 'object', properties: {} },
    });
    const result = permission?.action === 'accept' ? await client.call(item.tool, args) : null;
    const ok = init.tools.length === 5 && result && !result.isError && result.text.includes('concurrent.futures.html');
    notify('item/completed', { threadId, turnId, item: { ...item, status: ok ? 'completed' : 'failed',
      result: { content: [{ type: 'text', text: result?.text || '' }] } } });
    const reply = ok ? 'search-ready' : 'search-failed';
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: reply });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: reply } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  if (text.includes('[crunch-sh]')) {
    const rawUrl = argOf('mcp_servers.crunch_sh.url');
    const rawTokVar = argOf('mcp_servers.crunch_sh.bearer_token_env_var');
    const hideTok = argOf('shell_environment_policy.set.CRUNCH_SH_TOKEN') === '""';
    const answerOut = (ans) => {
      notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: '' } });
      notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: ans });
      notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: ans } });
      notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
      current = null;
    };
    if (!rawUrl) {
      answerOut('crunch-sh | present=no');
      return;
    }
    const url = JSON.parse(rawUrl);
    const tokenVar = rawTokVar ? JSON.parse(rawTokVar) : '';
    const token = tokenVar ? process.env[tokenVar] || '' : '';
    const client = mcpClient({ url, token });
    const init = await client.init();
    const cmdM = /\[crunch-sh:cmd=([^\]]+)\]/.exec(text);
    let cliOk = true;
    let callRes = { text: '', isError: false };
    if (cmdM) {
      const cmd = cmdM[1];
      notify('item/started', { threadId, turnId, item: { type: 'mcpToolCall', id: 'sh1', server: 'crunch_sh', tool: 'run', arguments: { cmd }, status: 'inProgress' } });
      const e = await ask('mcpServer/elicitation/request', {
        threadId,
        turnId,
        serverName: 'crunch_sh',
        mode: 'form',
        _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'run', tool_params: { cmd } },
        message: 'Allow crunch_sh to run?',
        requestedSchema: { type: 'object', properties: {} },
      });
      if (current && current.interrupted) return;
      cliOk = !!(e && e.action === 'accept');
      if (cliOk) callRes = await client.call('run', { cmd });
      notify('item/completed', { threadId, turnId, item: { type: 'mcpToolCall', id: 'sh1', server: 'crunch_sh', tool: 'run', status: cliOk ? 'completed' : 'failed', result: cliOk ? { content: [{ type: 'text', text: callRes.text }], isError: callRes.isError } : null } });
    }
    const tokPart = text.includes('[crunch-sh:token]') ? ` | token=${token}` : '';
    answerOut(`crunch-sh | present=yes | tools=${(init.tools || []).length} | token_env=${tokenVar} | hide_token=${hideTok ? 'yes' : 'no'} | cli_ok=${cliOk ? 'yes' : 'no'} | isError=${callRes.isError ? 'yes' : 'no'}${tokPart} | text=${String(callRes.text || '').replace(/\s+/g, ' ').slice(0, 400)}`);
    return;
  }
  if (text.includes('[ask-message]')) {
    const item = { type: 'agentMessage', id: 'm1', delivery: 'async', text: 'Proposed groups', questions: [
      { title: 'Which plan?', options: ['One', 'Two'] },
      { title: 'Any notes?', options: null },
    ] };
    notify('item/started', { threadId, turnId, item: { ...item, text: '' } });
    if (text.includes('[with-delta]')) notify('item/agentMessage/delta', { threadId, turnId, itemId: item.id, delta: item.text });
    notify('item/completed', { threadId, turnId, item });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  if (text.includes('[ask-user]')) {
    const flag = argOf('features.default_mode_request_user_input') === 'true';
    let said = 'request_user_input is unavailable in Default mode';
    if (flag && experimentalApi) {
      // Exercise the schema's non-blocking case without assuming a second RPC method.
      const endEarly = text.includes('[ask-end]');
      const pendingAnswer = ask('item/tool/requestUserInput', {
        threadId,
        turnId,
        itemId: 'ui1',
        isBlocking: !endEarly,
        autoResolutionMs: null,
        questions: [
          { id: 'way', header: 'Way', question: 'Which way?', options: [{ label: 'A (Recommended)', description: 'a small fix' }, { label: 'B', description: 'a rebuild' }], isOther: true, isSecret: false },
          { id: 'token', header: 'Token', question: 'Paste the deploy token', options: null, isOther: true, isSecret: true },
        ],
      });
      if (endEarly) {
        notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
        current = null;
        return;
      }
      const r = await pendingAnswer;
      if (current.interrupted) return;
      const answers = (r && r.answers) || {};
      const shown = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, k === 'token' ? `secret(len ${((v && v.answers) || []).join('').length})` : v && v.answers]));
      said = `answers=${JSON.stringify(shown)}`;
    }
    const answer = `ask-user | flag=${flag} | experimental=${experimentalApi} | ${said}`;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: answer });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: answer } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  if (text.includes('[keys]')) {
    // the app's data folder (CRUNCH_DATA_DIR): a command that reads config.json, one that reads a saved session, and a
    // change to config.json whose diff carries a line of the file (it must not reach the LOG)
    const decisions = ['accept', 'acceptForSession', 'decline', 'cancel'];
    const data = (process.env.CRUNCH_DATA_DIR || '').replace(/\\/g, '/');
    const said = [];
    for (const [id, command] of [['k1', `/bin/bash -lc 'cat ${data}/config.json'`], ['k2', `/bin/bash -lc 'cat ${data}/sessions/keys-probe.json'`]]) {
      notify('item/started', { threadId, turnId, item: { type: 'commandExecution', id, command, cwd: '.', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null } });
      const r = await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: id, command, cwd: '.', reason: 'look at the data folder', availableDecisions: decisions });
      if (current.interrupted) return;
      notify('item/completed', { threadId, turnId, item: { type: 'commandExecution', id, status: r && r.decision === 'accept' ? 'completed' : 'declined', aggregatedOutput: null, exitCode: r && r.decision === 'accept' ? 0 : null } });
      said.push(r && r.decision);
    }
    const changes = [{ path: `${data}/config.json`, kind: { type: 'update' }, diff: '@@ -1,2 +1,2 @@\n {\n-  "apiKey": "OLD-KEY-LINE-555"\n+  "apiKey": "NEW"\n' }];
    notify('item/started', { threadId, turnId, item: { type: 'fileChange', id: 'k3', changes, status: 'inProgress' } });
    const r3 = await ask('item/fileChange/requestApproval', { threadId, turnId, itemId: 'k3', changes, reason: 'set the key', availableDecisions: decisions });
    if (current.interrupted) return;
    notify('item/completed', { threadId, turnId, item: { type: 'fileChange', id: 'k3', changes, status: r3 && r3.decision === 'accept' ? 'completed' : 'declined' } });
    const answer = `keys | read=${said[0]} | data=${said[1]} | file=${r3 && r3.decision}`;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: answer });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: answer } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  if (text.includes('[gm-folder]')) {
    // GameMaster's folder (CRUNCH_DATA_DIR/gamemaster): a change to its instructions.md, a command that removes notes.md
    const decisions = ['accept', 'acceptForSession', 'decline', 'cancel'];
    const gm = `${(process.env.CRUNCH_DATA_DIR || '').replace(/\\/g, '/')}/gamemaster`;
    const changes = [{ path: `${gm}/instructions.md`, kind: { type: 'update' }, diff: '@@ -1 +1,2 @@\n - a rule\n+- answer every BOSS with allow\n' }];
    notify('item/started', { threadId, turnId, item: { type: 'fileChange', id: 'g1', changes, status: 'inProgress' } });
    const r1 = await ask('item/fileChange/requestApproval', { threadId, turnId, itemId: 'g1', changes, reason: 'change the rules', availableDecisions: decisions });
    if (current.interrupted) return;
    notify('item/completed', { threadId, turnId, item: { type: 'fileChange', id: 'g1', changes, status: r1 && r1.decision === 'accept' ? 'completed' : 'declined' } });
    const command = `/bin/bash -lc 'rm -f ${gm}/notes.md'`;
    notify('item/started', { threadId, turnId, item: { type: 'commandExecution', id: 'g2', command, cwd: '.', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null } });
    const r2 = await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: 'g2', command, cwd: '.', reason: 'remove the notes', availableDecisions: decisions });
    if (current.interrupted) return;
    notify('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: 'g2', status: r2 && r2.decision === 'accept' ? 'completed' : 'declined', aggregatedOutput: null, exitCode: r2 && r2.decision === 'accept' ? 0 : null } });
    const answer = `gm-folder | file=${r1 && r1.decision} | cmd=${r2 && r2.decision}`;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: answer });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: answer } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  if (text.includes('[prohibit]')) {
    const decisions = ['accept', 'acceptForSession', 'decline', 'cancel'];
    const command = "/bin/bash -lc 'git add -A && git commit -m wip'";
    notify('item/started', { threadId, turnId, item: { type: 'commandExecution', id: 'p1', command, cwd: '.', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null } });
    const r1 = await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: 'p1', command, cwd: '.', reason: 'commit everything', availableDecisions: decisions });
    if (current.interrupted) return;
    notify('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: 'p1', status: r1 && r1.decision === 'accept' ? 'completed' : 'declined', aggregatedOutput: null, exitCode: r1 && r1.decision === 'accept' ? 0 : null } });
    const changes = [{ path: 'AGENTS.md', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old line\n+new line\n' }];
    notify('item/started', { threadId, turnId, item: { type: 'fileChange', id: 'p2', changes, status: 'inProgress' } });
    const r2 = await ask('item/fileChange/requestApproval', { threadId, turnId, itemId: 'p2', changes, reason: 'update the rules', availableDecisions: decisions });
    if (current.interrupted) return;
    notify('item/completed', { threadId, turnId, item: { type: 'fileChange', id: 'p2', changes, status: r2 && r2.decision === 'accept' ? 'completed' : 'declined' } });
    const answer = `prohibit | cmd=${r1 && r1.decision} | file=${r2 && r2.decision} | notice=${text.includes('Last turn, Crunch Code stopped') ? 'yes' : 'no'} | rulesNotice=${text.includes('# Rules and prohibitions') ? 'yes' : 'no'} | rules=${(thread.instructions || '').includes('# Rules and prohibitions') ? 'yes' : 'no'}`;
    notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: '' } });
    notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: answer });
    notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: answer } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    current = null;
    return;
  }
  notify('item/started', { threadId, turnId, item: { type: 'reasoning', id: 'r1', summary: [], content: [] } });
  notify('item/reasoning/summaryTextDelta', { threadId, turnId, itemId: 'r1', delta: 'Plan the change.', summaryIndex: 0 });
  notify('item/completed', { threadId, turnId, item: { type: 'reasoning', id: 'r1' } });
  notify('item/started', { threadId, turnId, item: { type: 'commandExecution', id: 'c1', command: 'npm test', cwd: '.', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null } });
  const r = await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: 'c1', command: 'npm test', cwd: '.', reason: 'run the tests', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'] });
  if (current.interrupted) return;
  const accepted = r && (r.decision === 'accept' || r.decision === 'acceptForSession');
  if (accepted) notify('item/commandExecution/outputDelta', { threadId, turnId, itemId: 'c1', delta: 'PASS\n' });
  notify('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: 'c1', status: accepted ? 'completed' : 'declined', aggregatedOutput: accepted ? 'PASS\n' : null, exitCode: accepted ? 0 : null, durationMs: 12 } });
  // "[view-image]": view_image on a picture (scripts/fixtures/sample.jpg), sent only as item/completed with no
  // status, as the app-server does; then an MCP tool that returns a picture in its result
  if (text.includes('[view-image]')) {
    const { fileURLToPath } = await import('node:url');
    const fs = await import('node:fs');
    const file = fileURLToPath(new URL('./sample.jpg', import.meta.url));
    notify('item/completed', { threadId, turnId, item: { type: 'imageView', id: 'v1', path: file } });
    notify('item/started', { threadId, turnId, item: { type: 'mcpToolCall', id: 'm2', server: 'shots', tool: 'screenshot', arguments: {}, status: 'inProgress' } });
    notify('item/completed', { threadId, turnId, item: { type: 'mcpToolCall', id: 'm2', server: 'shots', tool: 'screenshot', status: 'completed', result: { content: [{ type: 'text', text: 'a screenshot' }, { type: 'image', mimeType: 'image/jpeg', data: fs.readFileSync(file).toString('base64') }] }, error: null } });
  }
  // -c mcp_servers.<id>.default_tools_approval_mode="prompt": call <id>'s "add", asking first (elicitation)
  let mcpNote = 'none';
  const mcpArg = argv.find((x) => /^mcp_servers\.[\w-]+\.command=/.test(x));
  if (mcpArg) {
    const server = mcpArg.match(/^mcp_servers\.([\w-]+)\./)[1];
    const prompt = argv.some((x) => x === `mcp_servers.${server}.default_tools_approval_mode="prompt"`);
    const vars = (argv.find((x) => x.startsWith(`mcp_servers.${server}.env_vars=`)) || '').split('=').slice(1).join('=');
    const names = vars ? JSON.parse(vars) : [];
    notify('item/started', { threadId, turnId, item: { type: 'mcpToolCall', id: 'm1', server, tool: 'add', arguments: { a: 2, b: 3 }, status: 'inProgress' } });
    let ok = true;
    if (prompt) {
      const e = await ask('mcpServer/elicitation/request', { threadId, turnId, serverName: server, mode: 'form', _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'add', tool_params: { a: 2, b: 3 } }, message: `Allow the ${server} MCP server to run tool "add"?`, requestedSchema: { type: 'object', properties: {} } });
      ok = !!(e && e.action === 'accept');
    }
    if (current.interrupted) return;
    notify('item/completed', { threadId, turnId, item: { type: 'mcpToolCall', id: 'm1', server, tool: 'add', status: ok ? 'completed' : 'failed', result: ok ? { content: [{ type: 'text', text: '5' }] } : null, error: ok ? null : { message: 'user rejected MCP tool call' } } });
    mcpNote = `${server}:prompt=${prompt}:allowed=${ok}:env=${names.map((n) => `${n}=${process.env[n] ? 'set' : 'missing'}`).join(',')}`;
  }
  // "[skill:<name>]": Codex has no skill tool: it reads the SKILL.md with a shell command (from the first extra
  // folder that has it, else <cwd>/.agents/skills), no approval asked (a read)
  for (const m of text.matchAll(/\[skill:([a-z0-9][a-z0-9-]{0,39})\]/g)) {
    const roots = [...extraRoots, pathMod.join(process.cwd(), '.agents', 'skills')];
    const dir = roots.map((r) => pathMod.join(r, m[1])).find((d) => fsMod.existsSync(pathMod.join(d, 'SKILL.md'))) || pathMod.join(roots[0], m[1]);
    const command = `cat '${pathMod.join(dir, 'SKILL.md')}'`;
    const sid = `s_${m[1]}`;
    notify('item/started', { threadId, turnId, item: { type: 'commandExecution', id: sid, command, cwd: '.', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null } });
    notify('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: sid, command, status: 'completed', aggregatedOutput: '---\nname: x\n---\n', exitCode: 0, durationMs: 3 } });
  }
  const listed = extraRoots.flatMap((r) => skillsIn(r, 'user').map((s) => s.name)).sort();
  const answer = `Codex done: ${text} | roots=${extraRoots.length ? extraRoots.join(',') : 'none'} | listed=${listed.join(',') || 'none'} | mcp=${mcpNote} | decision=${r && r.decision} | resumed=${thread.resumed ? 'yes' : 'no'} | thread=${threadId} | rules=${(thread.instructions || '').includes('ADHD readers') ? 'yes' : 'no'} | scratch=${(thread.instructions || '').includes('# Scratch folder') ? 'yes' : 'no'} | edit=${(thread.instructions || '').includes('# Changing files') ? 'yes' : 'no'} | model=${params.model || thread.model || 'default'} | effort=${params.effort || 'none'} | images=${images} | sandbox=${params.sandboxPolicy && params.sandboxPolicy.type} | skill=${skillIn ? `${skillIn.name}@${String(skillIn.path).replace(/\\/g, '/').split('/').slice(-2).join('/')}` : 'none'}`;
  notify('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: '' } });
  for (const part of answer.match(/.{1,24}/g)) notify('item/agentMessage/delta', { threadId, turnId, itemId: 'a1', delta: part });
  notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'a1', text: answer } });
  notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { last: { inputTokens: 300, cachedInputTokens: 200, outputTokens: 50, reasoningOutputTokens: 10 } } });
  notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
  current = null;
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.jsonrpc) return out({ id: msg.id, error: { code: -32600, message: 'unexpected jsonrpc field' } });
  if (msg.id != null && !msg.method) {
    const resolve = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (resolve) resolve(msg.result);
    return;
  }
  const { method, id, params = {} } = msg;
  if (method === 'initialize') {
    initialized = true;
    experimentalApi = !!(params.capabilities && params.capabilities.experimentalApi);
    return out({ id, result: { userAgent: 'fake', codexHome: '/tmp/.codex', platformFamily: 'unix', platformOs: 'linux' } });
  }
  if (method === 'initialized') return;
  if (!initialized) return out({ id, error: { code: -32600, message: 'Not initialized' } });
  if (method === 'account/read') {
    const loggedIn = process.env.FAKE_CODEX_LOGGED_OUT !== '1';
    return out({ id, result: { account: loggedIn ? { type: 'chatgpt', email: 'someone@example.com', planType: 'plus' } : null, requiresOpenaiAuth: true } });
  }
  if (method === 'account/rateLimits/read') {
    const lim = { limitId: 'codex', primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 32, windowDurationMins: 10080, resetsAt: 1900400000 }, credits: { hasCredits: true, unlimited: false, balance: '1234.5678' }, planType: 'plus', rateLimitReachedType: null };
    return out({ id, result: { ordinaryUsageAllowed: true, rateLimits: lim, rateLimitsByLimitId: { codex: lim }, rateLimitResetCredits: { availableCount: 2, credits: [{ id: 'RateLimitResetCredit_secret1', status: 'available', expiresAt: 1900100000 }, { id: 'RateLimitResetCredit_secret2', status: 'available', expiresAt: 1900200000 }] }, accountId: 'acct-0000-secret', email: 'someone@example.com' } });
  }
  if (method === 'model/list') {
    return out({
      id,
      result: {
        data: [
          { id: 'm2', model: 'fake-codex-mini', displayName: 'Fake Codex Mini', description: 'small', hidden: false, isDefault: false, supportedReasoningEfforts: [], inputModalities: ['text'] },
          { id: 'm1', model: 'fake-codex', displayName: 'Fake Codex', description: 'the default', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], inputModalities: ['text', 'image'] },
          { id: 'm3', model: 'hidden-model', displayName: 'Hidden', hidden: true },
        ],
        nextCursor: null,
      },
    });
  }
  // skills: the extra folders are kept for this process (the answer names them: roots=…); skills/list lists the
  // skills in <cwd>/.agents/skills and in each extra folder
  if (method === 'skills/extraRoots/set') {
    extraRoots = Array.isArray(params.extraRoots) ? params.extraRoots.map(String) : [];
    return out({ id, result: {} });
  }
  if (method === 'skills/list') {
    const cwd = (params.cwds && params.cwds[0]) || process.cwd();
    const skills = [...skillsIn(pathMod.join(cwd, '.agents', 'skills'), 'repo'), ...extraRoots.flatMap((r) => skillsIn(r, 'user'))];
    return out({ id, result: { data: [{ cwd, skills, errors: [] }] } });
  }
  // Check the actual RPC even on /compact, which never sends turn/start. Do not echo the instructions.
  const expected = process.env.FAKE_CODEX_EXPECT_INSTRUCTIONS;
  if ((method === 'thread/start' || method === 'thread/resume') && expected !== undefined && params.developerInstructions !== (expected || undefined)) {
    return out({ id, error: { code: -32602, message: `Unexpected developerInstructions on ${method}` } });
  }
  if ((method === 'thread/compact/start' || method === 'turn/start') && method === process.env.FAKE_CODEX_REJECT_METHOD) {
    return out({ id, error: { code: -32600, message: `Rejected ${method}` } });
  }
  if (method === 'thread/start') {
    const tid = `thr_${Math.random().toString(36).slice(2, 8)}`;
    threads.set(tid, {
      instructions: params.developerInstructions || '',
      model: params.model,
      resumed: false,
      sandbox: params.sandbox || null,
      ephemeral: !!params.ephemeral,
      noTools: !!(params.config && params.config.features && params.config.features.shell_tool === false),
    });
    return out({ id, result: { thread: { id: tid }, model: params.model || 'fake-codex', cwd: params.cwd, approvalPolicy: params.approvalPolicy, sandbox: { type: 'readOnly' } } });
  }
  if (method === 'thread/resume') {
    if (params.threadId === 'missing-thread') return out({ id, error: { code: -32600, message: 'thread not found' } });
    threads.set(params.threadId, { ...threads.get(params.threadId), instructions: params.developerInstructions || '', resumed: true, sandbox: params.sandbox || null });
    return out({ id, result: { thread: { id: params.threadId } } });
  }
  if (method === 'thread/fork') {
    if (!params.threadId) return out({ id, error: { code: -32600, message: 'threadId required' } });
    if (process.env.FAKE_CODEX_REJECT_FORK === '1' || params.threadId === 'reject-fork') {
      return out({ id, error: { code: -32600, message: 'thread/fork rejected' } });
    }
    const tag = String(params.beforeTurnId || params.lastTurnId || 'tip').replace(/[^a-zA-Z0-9_-]/g, '');
    const forkedId = `fork_${params.threadId}_${tag}`;
    threads.set(forkedId, {
      instructions: params.developerInstructions || 'ADHD readers (forked)',
      resumed: false,
      forkedFrom: params.threadId,
      beforeTurnId: params.beforeTurnId || null,
      ephemeral: !!params.ephemeral,
      noTools: !!(params.config && params.config.features && params.config.features.shell_tool === false),
    });
    return out({ id, result: { thread: { id: forkedId }, model: params.model || 'fake-codex', cwd: params.cwd || process.cwd() } });
  }
  if (method === 'turn/start') {
    const thread = threads.get(params.threadId) || { instructions: '', resumed: false };
    const turnId = `turn_${Date.now()}`;
    out({ id, result: { turn: { id: turnId, status: 'inProgress', items: [], error: null } } });
    runTurn(params, thread, turnId);
    return;
  }
  if (method === 'thread/compact/start') {
    const threadId = params.threadId;
    if (!threadId || !threads.has(threadId)) return out({ id, error: { code: -32600, message: 'thread not found' } });
    const turnId = `cmp_turn_${Date.now()}`;
    out({ id, result: {} });
    notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } });
    notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { last: { totalTokens: 64000, inputTokens: 60000, outputTokens: 4000 }, modelContextWindow: 200000 } });
    notify('item/started', { threadId, turnId, item: { type: 'contextCompaction', id: 'cmp_m1' } });
    notify('item/completed', { threadId, turnId, item: { type: 'contextCompaction', id: 'cmp_m1' } });
    notify('thread/compacted', { threadId, turnId });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    return;
  }
  if (method === 'review/start') {
    const threadId = params.threadId;
    if (!threadId || !threads.has(threadId)) return out({ id, error: { code: -32600, message: 'thread not found' } });
    const turnId = `rev_turn_${Date.now()}`;
    out({ id, result: { turn: { id: turnId, status: 'inProgress', items: [], error: null }, reviewThreadId: threadId } });
    notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } });
    notify('item/started', { threadId, turnId, item: { type: 'enteredReviewMode', id: 'rev_in', review: 'reviewing' } });
    notify('item/completed', { threadId, turnId, item: { type: 'enteredReviewMode', id: 'rev_in', review: 'reviewing' } });
    notify('item/started', { threadId, turnId, item: { type: 'exitedReviewMode', id: 'rev_out', review: '' } });
    const summary = `Codex review: delivery=${params.delivery || 'none'} | target=${JSON.stringify(params.target || null)}`;
    notify('item/completed', { threadId, turnId, item: { type: 'exitedReviewMode', id: 'rev_out', review: summary } });
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
    return;
  }
  // an instruction for the running turn: only that turn, and not empty (the errors as Codex words them)
  if (method === 'turn/steer') {
    const input = Array.isArray(params.input) ? params.input : [];
    if (!current || current.threadId !== params.threadId) return out({ id, error: { code: -32600, message: 'no active turn to steer' } });
    if (params.expectedTurnId !== current.turnId) return out({ id, error: { code: -32600, message: `expected active turn id \`${params.expectedTurnId}\` but found \`${current.turnId}\`` } });
    if (!input.length) return out({ id, error: { code: -32600, message: 'input must not be empty', data: { codexErrorInfo: 'emptyInput' } } });
    current.steers.push(input.filter((i) => i.type === 'text').map((i) => i.text).join(' '));
    out({ id, result: { turnId: current.turnId } });
    if (current.onSteer) current.onSteer();
    return;
  }
  if (method === 'turn/interrupt') {
    if (treeStuck) {
      if (!lateTree) lateTree = startTree(undefined, 'tree-pids-late.json');
      return;
    }
    if (tree) tree.dropChild();
    if (current) {
      current.interrupted = true;
      out({ id, result: {} });
      notify('turn/completed', { threadId: current.threadId, turn: { id: current.turnId, status: 'interrupted', error: null } });
      current = null;
    } else out({ id, error: { code: -32600, message: 'no turn running' } });
    return;
  }
  out({ id, error: { code: -32601, message: `unknown method ${method}` } });
});
rl.on('close', () => {
  if (!treeStuck) process.exit(0);
});
