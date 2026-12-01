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
// "[skill:<name>]": a read of that skill's SKILL.md at the path the "# Skills (Crunch Code)" words gave; the
// answer says how many skills those words listed (skills=n).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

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
let cancelled = false;
process.stdout.write('fake-acp: plain text on stdout must be ignored\n');

async function prompt(params, loaded) {
  const sid = params.sessionId;
  cancelled = false;
  const blocks = params.prompt || [];
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const images = blocks.filter((b) => b.type === 'image').length;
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
      const id = `fake-acp-${sessions.size + 1}`;
      sessions.add(id);
      return reply({ sessionId: id, models: { availableModels: [{ modelId: 'grok-fake-1', name: 'Fake 1' }, { modelId: 'grok-fake-mini', name: 'Fake mini' }], currentModelId: model } });
    }
    case 'session/load': {
      if (!authed) return fail(-32000, 'Authentication required');
      cwd = msg.params.cwd || cwd;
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
    default:
      if (msg.id != null) return fail(-32601, `unknown method ${msg.method}`);
      return undefined;
  }
});
