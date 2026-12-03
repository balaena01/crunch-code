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
// "[skill:<name>]": a read of that skill's SKILL.md at the path the "# Skills (Crunch Code)" words gave; the
// answer says how many skills those words listed (skills=n).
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
const acp = (argv[0] === 'agent' && argv[1] === 'stdio') || argv.includes('--experimental-acp');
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

let authed = process.env.FAKE_ACP_SIGNIN !== '1';
let cwd = process.cwd();
let model = argModel || 'grok-fake-1';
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

async function prompt(params, loaded) {
  const sid = params.sessionId;
  cancelled = false;
  const blocks = params.prompt || [];
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const images = blocks.filter((b) => b.type === 'image').length;
  if (process.env.CRUNCH_SWARM_AGENT && mcpGiven.some((x) => x.name === 'crunch')) return swarmPrompt(sid, text, loaded);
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
  // "[equip:<server>__<tool>]": an MCP tool through use_tool, asking first, as grok 1.0.100 does; the answer tells
  // which MCP servers session/new gave (name:program:the values it got)
  // (as Gemini CLI 0.72.0: a pending call titled "<tool>(a: 2, b: 3)", and only the permission request names the
  // server and the tool, in _meta["gemini-cli"].mcp; its option ids are its own)
  const eqm = /\[equip:([a-z0-9-]+)__([\w.-]+)\]/.exec(text);
  if (eqm) {
    const gemini = argv.includes('--experimental-acp');
    const name = `${eqm[1]}__${eqm[2]}`;
    const raw = { variant: 'UseTool', tool_name: name, tool_input: { a: 2, b: 3 } };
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
  const said = [`allowed=${allowed}`, `picked=${picked}`, `resumed=${loaded ? 'yes' : 'no'}`, `model=${model}`, `rules=${/<system-reminder>/.test(text) ? 'yes' : 'no'}`, `history=${/<earlier-conversation>/.test(text) ? 'yes' : 'no'}`, `images=${images}`, `art=${art ? 'yes' : 'no'}`, `skills=${skillWords}`].join(' ');
  for (const part of [said.slice(0, 40), said.slice(40)]) update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } });
  return { stopReason: 'end_turn' };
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
      return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } }, authMethods: [{ id: 'cached_token', name: 'Cached login' }, { id: 'oauth-personal', name: 'Google' }] });
    case 'authenticate':
      authed = true;
      return reply({});
    case 'session/new': {
      if (!authed) return fail(-32000, 'Authentication required');
      cwd = msg.params.cwd || cwd;
      mcpGiven = Array.isArray(msg.params.mcpServers) ? msg.params.mcpServers : [];
      const id = `fake-acp-${sessions.size + 1}`;
      sessions.add(id);
      return reply({ sessionId: id, models: { availableModels: [{ modelId: 'grok-fake-1', name: 'Fake 1' }, { modelId: 'grok-fake-mini', name: 'Fake mini' }], currentModelId: model } });
    }
    case 'session/load': {
      if (!authed) return fail(-32000, 'Authentication required');
      cwd = msg.params.cwd || cwd;
      mcpGiven = Array.isArray(msg.params.mcpServers) ? msg.params.mcpServers : [];
      // replay of the old conversation: the client must not show it again
      update(msg.params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD REPLAY' } });
      loadedSessions.add(msg.params.sessionId);
      return reply({});
    }
    case 'session/set_model':
      model = msg.params.modelId;
      return reply({});
    case 'session/prompt':
      return reply(await prompt(msg.params, loadedSessions.has(msg.params.sessionId)));
    case 'session/cancel':
      cancelled = true;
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
