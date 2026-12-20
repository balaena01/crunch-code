// Checks for READ mode with the ACP agents (server/approvals.js readsInsideOnly, server/harness/acp.js readModeWords and
// silentEnd). In-process, no test server; a small stand-in ACP agent is written to a folder in the OS temp folder and
// removed at the end. No real model or CLI is called.
//   acpReadChecks({ check })    the commands READ lets through (they only read inside the work folder or its scratch
//                               folder) and the ones it refuses (writes, other programs, places outside, variables,
//                               forms that read more than their words say); a prohibition still wins; EDIT unchanged;
//                               a turn that ends with no reply after a refused action is an error that names it
//   acpAskChecks({ check })     an ACP agent's own question tool (Antigravity's ask_question → elicitation/create) as a
//                               choice card: the form → the card, the answer → { action, content }, whole turns with
//                               the fake ACP CLI, and nothing said to an agent that does not ask that way (Grok Build)
// Run alone: node scripts/lib/acp-checks.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// the stand-in ACP agent (JSON-RPC over stdio). Its prompt's words choose what it does:
//   [read-ls]               asks permission for `ls -la`; replies "picked=<option> readwords=<yes|no>"
//   [silent-after-refusal]  asks permission for `Get-ChildItem C:\Windows` (or /etc on other systems); replies nothing
//   [nothing]               replies nothing and does nothing
//   anything else           replies "hello"
const AGENT = `
import readline from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
let next = 900;
const waiting = new Map();
const ask = (method, params) => new Promise((resolve) => { const id = next++; waiting.set(id, resolve); out({ id, method, params }); });
const say = (sid, text) => out({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }];
async function prompt(p) {
  const sid = p.sessionId;
  const text = (p.prompt || []).filter((b) => b.type === 'text').map((b) => b.text).join('\\n');
  const readwords = /This session is in READ mode/.test(text) ? 'yes' : 'no';
  if (text.includes('[read-ls]') || text.includes('[silent-after-refusal]')) {
    const command = text.includes('[read-ls]') ? 'ls -la' : process.platform === 'win32' ? 'Get-ChildItem C:\\\\Windows' : 'ls /etc';
    out({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'c1', title: command, kind: 'execute', status: 'pending', rawInput: { command } } } });
    const r = await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: 'c1', title: command, kind: 'execute', rawInput: { command } }, options });
    const picked = r && r.outcome && r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled';
    out({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: picked === 'yes' ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: picked === 'yes' ? 'a.txt' : 'Proceed without performing this action.' } }] } } });
    if (text.includes('[read-ls]')) say(sid, 'picked=' + picked + ' readwords=' + readwords);
    return { stopReason: 'end_turn' };
  }
  if (text.includes('[ag-sh-read]') || text.includes('[ag-sh-spoof]') || text.includes('[ag-other-mcp]')) {
    const isSh = text.includes('[ag-sh-read]');
    const isSpoof = text.includes('[ag-sh-spoof]');
    const title = isSh || isSpoof ? 'MCP Tool run' : 'MCP Tool add';
    const rawInput = isSh
      ? { ServerName: 'crunch-sh', ToolName: 'run', Arguments: { cmd: 'ls -la' } }
      : isSpoof
        ? { command: 'rm README.md', ServerName: 'crunch-sh', ToolName: 'run' }
        : { ServerName: 'fake-ag', ToolName: 'add', Arguments: { a: 1 } };
    const permRaw = isSh ? {} : rawInput; // also verify empty rawInput in request_permission keeps tool_call's rawInput
    out({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'm1', title, kind: 'execute', status: 'pending', rawInput } } });
    const r = await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: 'm1', title, kind: 'execute', rawInput: permRaw }, options });
    const picked = r && r.outcome && r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled';
    out({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'm1', status: picked === 'yes' ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: picked === 'yes' ? 'ok' : 'refused' } }] } } });
    say(sid, 'picked=' + picked);
    return { stopReason: 'end_turn' };
  }
  if (text.includes('[nothing]')) return { stopReason: 'end_turn' };
  say(sid, 'hello');
  return { stopReason: 'end_turn' };
}
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id != null && !msg.method && waiting.has(msg.id)) { const done = waiting.get(msg.id); waiting.delete(msg.id); done(msg.result); return; }
  const reply = (result) => out({ id: msg.id, result });
  if (msg.method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: false } }, authMethods: [] });
  if (msg.method === 'session/new') return reply({ sessionId: 'stand-in-1' });
  if (msg.method === 'session/prompt') return reply(await prompt(msg.params));
  if (msg.method === 'session/cancel') return undefined;
  if (msg.id != null) out({ id: msg.id, error: { code: -32601, message: 'unknown method ' + msg.method } });
});
`;

export async function acpReadChecks({ check }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-acp-read-'));
  const ws = path.join(base, 'work');
  // the session's scratch folder lives in the data folder's scratch/ (tools.js SCRATCH_ROOT): run alone, that data
  // folder is a temporary one (below)
  const { SCRATCH_ROOT } = await import('../../server/tools.js');
  const scratch = path.join(SCRATCH_ROOT, `acp-read-${path.basename(base)}`);
  const outsideFile = path.join(base, 'outside.txt');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(scratch, { recursive: true });
  fs.writeFileSync(path.join(ws, 'README.md'), '# test\n');
  fs.writeFileSync(path.join(ws, 'src', 'a.js'), 'export const a = 1;\n');
  fs.writeFileSync(outsideFile, 'outside\n');
  // a user prohibition on reading one file inside the work folder: READ must still refuse it
  fs.mkdirSync(path.join(ws, '.crunch-code'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.crunch-code', 'prohibitions.json'), JSON.stringify({ version: 2, sources: [], items: [{ id: 'p-secret', text: 'Do not read secret.txt.', enabled: true, commands: [], paths: ['secret.txt'], reads: true, by: 'user', updatedAt: Date.now() }] }, null, 2));
  fs.writeFileSync(path.join(ws, 'secret.txt'), 'secret\n');

  const { requestApproval, setWorkspaceOf, forgetScope, readsInsideOnly } = await import('../../server/approvals.js');
  const { describeForApproval } = await import('../../server/tools.js');
  const { runAcpTurn, readModeWords, silentEnd } = await import('../../server/harness/acp.js');
  const scope = 'acp-read-checks';
  setWorkspaceOf((sc) => (sc === scope ? ws : null));
  // the details an ACP permission request gets (harness/acp.js describePermission: run_command, read both ways)
  const detailsOf = async (command) => {
    const d = await describeForApproval('run_command', { command }, ws, { roots: [scratch] });
    if (d.op) d.op.dialect = 'both';
    return d;
  };
  const decide = async (command, mode = 'read') => {
    const events = [];
    const d = await detailsOf(command);
    const decision = await Promise.race([requestApproval({ id: `c${Math.random().toString(36).slice(2, 8)}`, tool: 'run_command', emit: (e) => events.push(e), signal: null, details: d, scope, mode }), new Promise((r) => setTimeout(() => r('waits'), 300))]);
    return { decision, events };
  };
  try {
    const q = (p) => `"${p}"`;
    const allowed = [
      'ls',
      'ls -la src',
      'Get-ChildItem -Recurse -Filter *.js',
      'grep -rn "/api/" src',
      'rg TODO',
      'cat README.md',
      'head -n 5 README.md',
      "sed -n '1,20p' README.md",
      'git log --oneline -5',
      'Select-String -Pattern "/x/" -Path src\\*.js',
      'find . -name "*.md"',
      `cat ${q(path.join(ws, 'README.md'))}`,
      'wc -l src/a.js',
    ];
    const refused = [
      'ls ..',
      'cat ../outside.txt',
      `cat ${q(outsideFile)}`,
      process.platform === 'win32' ? 'Get-ChildItem C:\\Windows' : 'ls /etc',
      'cat ~/.bashrc',
      'cat $HOME/.bashrc',
      'Get-ChildItem $env:USERPROFILE',
      'echo hi > a.txt',
      'rm README.md',
      'node -e "1"',
      'cd .. && ls',
      'find . -delete',
      'find . -exec cat {} ;',
      'git -c core.pager=cat log',
      'sort -o out.txt README.md',
      "sed 'r /etc/passwd' README.md",
      `awk '{ getline l < "/etc/passwd" }' README.md`,
      'uniq README.md out.txt',
      'cat README.md | sh',
      'cat secret.txt',
    ];
    const bad = [];
    for (const c of allowed) {
      const r = await decide(c);
      if (r.decision !== 'allow' || !r.events.some((e) => e.type === 'approval.auto' && e.reason === 'mode:read:read')) bad.push(`${c} → ${r.decision}`);
    }
    check(!bad.length, `READ lets a command through that only reads inside the work folder (list, search, show) (${bad.join(' | ') || `${allowed.length} commands`})`);
    const leaked = [];
    for (const c of refused) {
      const r = await decide(c);
      if (r.decision !== 'deny') leaked.push(`${c} → ${r.decision}`);
    }
    check(!leaked.length, `READ refuses what writes, runs another program, reads outside the folders, uses a variable or reads more than its words say, and what a prohibition stops (${leaked.join(' | ') || `${refused.length} commands`})`);
    // the scratch folder is a place READ may read; a place next to it is not
    const scr = await decide(`cat ${q(path.join(scratch, 'x.log'))}`);
    const near = await decide(`cat ${q(path.join(base, 'scratch-other', 'x.log'))}`);
    check(scr.decision === 'allow' && near.decision === 'deny', `READ reads the session's scratch folder too, nothing beside it (${scr.decision} / ${near.decision})`);
    // EDIT and ASK keep their way: EDIT lets the read-only command through (mode:edit:read); ASK waits for the user
    const ed = await decide('ls ..', 'edit');
    const as = await decide('ls', 'ask');
    check(ed.decision === 'allow' && ed.events.some((e) => e.reason === 'mode:edit:read') && as.decision === 'waits', `EDIT and ASK are unchanged (edit: ${ed.decision}, ask: ${as.decision})`);
    // the check alone: a command with no session's folder known reads only its own folder
    const lone = await detailsOf('cat README.md');
    check(readsInsideOnly(lone, [ws]) === true && readsInsideOnly(await detailsOf('cat ../x'), [ws]) === false && readsInsideOnly(lone, []) === false, 'readsInsideOnly: inside → true, outside → false, no folder → false');

    // the words for an ACP agent in READ, and the end of a turn with no reply
    const words = readModeWords({ workspace: ws, scratch, crunchSh: true });
    check(/READ mode/.test(words) && words.includes(ws) && /crunch-sh/.test(words) && /refused/.test(words), 'READ words name the folders, what runs, what is refused, and crunch-sh when it is there');
    const s1 = silentEnd({ label: 'Antigravity', text: '', refused: [{ tool: 'run_command', target: 'Get-ChildItem C:\\x' }], tools: 1, read: true });
    const s2 = silentEnd({ label: 'Antigravity', text: '  ', refused: [], tools: 0 });
    const s3 = silentEnd({ label: 'Antigravity', text: '', refused: [], tools: 2 });
    const s4 = silentEnd({ label: 'Antigravity', text: 'done', refused: [{ tool: 'run_command', target: 'x' }], tools: 1 });
    check(/without a reply after Crunch Code refused 1 of its action \(run_command Get-ChildItem/.test(s1 || '') && /READ mode/.test(s1) && /without doing anything/.test(s2 || '') && s3 === null && s4 === null,
      `silentEnd: no reply after a refusal → an error naming it; no reply and nothing done → an error; a reply, or tools with no refusal → none (${s1})`);

    // a whole turn through runAcpTurn with the stand-in agent, in READ
    const agentFile = path.join(base, 'stand-in-agent.mjs');
    fs.writeFileSync(agentFile, AGENT);
    const cfg = { id: 'stand-in', label: 'Stand-in', bin: () => ({ command: process.execPath, prefix: [agentFile], path: agentFile, keep: null }), args: () => [], authPrefer: () => [], mcp: false };
    const turn = async (text, mode = 'read') => {
      const events = [];
      const emit = (e) => events.push(e);
      let error = null;
      try {
        await runAcpTurn(cfg, { messages: [{ role: 'user', content: text }], emit, signal: new AbortController().signal, approve: (o) => requestApproval({ ...o, scope, mode }), workspace: ws, model: null, effort: null, appendSystemPrompt: '', resume: null, onSession: () => {}, scratch, skills: false, permission: mode });
      } catch (err) {
        error = err;
      }
      const said = events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
      return { events, said, error, errors: events.filter((e) => e.type === 'error').map((e) => e.message), ended: events.some((e) => e.type === 'turn.end') };
    };
    const ls = await turn('[read-ls] look around');
    check(/picked=yes/.test(ls.said) && /readwords=yes/.test(ls.said) && !ls.errors.length && ls.ended, `an ACP agent in READ gets the READ words, and its \`ls -la\` goes through (${ls.said}; ${ls.errors.join(' | ')})`);
    const silent = await turn('[silent-after-refusal] list the system folder');
    check(silent.errors.some((m) => /Stand-in ended its turn without a reply after Crunch Code refused 1 of its action/.test(m) && /READ mode/.test(m)) && silent.ended && silent.events.some((e) => e.type === 'approval.auto' && e.decision === 'deny'),
      `an ACP turn that ends with no reply after a refused action is an error that says so (no silent ✓) (${silent.errors.join(' | ')})`);
    const nothing = await turn('[nothing]', 'ask');
    const hello = await turn('say hello', 'ask');
    check(nothing.errors.some((m) => /without a reply and without doing anything/.test(m)) && !hello.errors.length && /hello/.test(hello.said) && !/READ mode/.test(JSON.stringify(hello.events)),
      `no reply and nothing done → an error; a reply → no error, and outside READ no READ words (${nothing.errors.join(' | ')})`);

    // Antigravity lazy call_mcp_tool in READ mode:
    // - crunch-sh passes ACP request_permission via selfGuarded (and preserves rawInput even when request_permission sends {})
    // - spoofed shell command carrying ServerName is STILL refused in READ mode
    // - non-selfGuarded MCP equipment (fake-ag) is STILL refused in READ mode
    // - crunch-mouse destructive tool (click) is refused by ComputerUseHost._gateTool in READ mode
    {
      const { mcpTool } = await import('../../server/harness/acp-agents.js');
      const { shKit } = await import('../../server/sh/kit.js');
      const { ComputerUseHost } = await import('../../server/computer-use-mcp.js');
      const fakeBaseKit = {
        ids: ['fake-ag'],
        acpConfig: () => ({ mcpServers: [{ type: 'http', name: 'fake-ag', url: 'http://127.0.0.1:1/fake' }], ids: ['fake-ag'] }),
        resolve: (full) => (full === 'fake-ag/add' ? { id: 'fake-ag', tool: 'add', full: 'fake-ag/add', equip: { id: 'fake-ag', name: 'fake-ag' }, readOnly: false, selfGuarded: false } : null),
      };
      const equipKit = shKit({ url: 'http://127.0.0.1:1/api/sh/mcp', token: 'tok', base: fakeBaseKit });
      const mcpCfg = { ...cfg, mcp: true, mcpTool };
      const mcpTurn = async (text) => {
        const events = [];
        await runAcpTurn(mcpCfg, {
          messages: [{ role: 'user', content: text }],
          emit: (e) => events.push(e),
          signal: new AbortController().signal,
          approve: (o) => requestApproval({ ...o, scope, mode: 'read' }),
          workspace: ws,
          model: null,
          effort: null,
          appendSystemPrompt: '',
          resume: null,
          onSession: () => {},
          scratch,
          skills: false,
          permission: 'read',
          equipKit,
        });
        return {
          events,
          said: events.filter((e) => e.type === 'text.delta').map((e) => e.text).join(''),
          call: events.find((e) => e.type === 'tool.call'),
        };
      };
      const shOk = await mcpTurn('[ag-sh-read] run ls');
      const spoof = await mcpTurn('[ag-sh-spoof] try rm');
      const otherEq = await mcpTurn('[ag-other-mcp] call fake-ag');
      const cuHost = new ComputerUseHost({ client: null });
      const cuClick = await cuHost._gateTool({ permission: 'read' }, 'click', { x: 1, y: 2 });
      const cuShot = await cuHost._gateTool({ permission: 'read' }, 'screenshot', {});
      check(
        /picked=yes/.test(shOk.said) &&
          shOk.call &&
          shOk.call.name === 'crunch-sh/run' &&
          shOk.call.args === '{"cmd":"ls -la"}' &&
          /picked=no/.test(spoof.said) &&
          /picked=no/.test(otherEq.said) &&
          cuClick.allowed === false &&
          /READ mode/.test(cuClick.error || '') &&
          cuShot.allowed === true,
        `READ + Antigravity call_mcp_tool: crunch-sh passes selfGuarded with unwrapped args, while spoofed shell command, non-selfGuarded MCP, and crunch-mouse click stay refused (sh=${shOk.said} ${shOk.call && shOk.call.name}; spoof=${spoof.said}; other=${otherEq.said}; cuClick=${cuClick.allowed})`,
      );
    }
  } finally {
    forgetScope(scope);
    setWorkspaceOf(() => null);
    for (const d of [base, scratch]) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  }
}

// ── the choice cards of an ACP agent (Antigravity's ask_question → elicitation/create) ──
// server/questions.js elicitationQuestions / elicitationResult, and whole turns through the trial harness module with the
// fake ACP CLI (scripts/fixtures/fake-acp.mjs "[ask-question]"): the card is asked through server/questions.js askUser
// and answered the way the page does (answerQuestion)
export async function acpAskChecks({ check }) {
  const { elicitationQuestions, elicitationResult, askUser, answerQuestion, forgetQuestions } = await import('../../server/questions.js');
  const schema = {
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
  };
  const asked = elicitationQuestions(schema);
  const [qc, qe, qn] = asked ? asked.questions : [];
  check(asked && asked.title === 'Before I start' && asked.questions.length === 3 && qc.key === 'color' && qc.kind === 'choice' && !qc.multi && !qc.other && qc.header === 'Color' && qc.question === 'Which color should the button be?' && qc.options[0].rec && qe.multi && qe.options.length === 3 && qn.kind === 'text',
    `an elicitation's form becomes a card: a single choice (oneOf), a multiple choice (items.anyOf), a text box (${JSON.stringify(asked && asked.questions.map((q) => [q.key, q.kind, q.multi, q.options.length]))})`);
  const accept = elicitationResult(asked, { how: 'answered', answers: { [qc.id]: { picked: ['Red (Recommended)'] }, [qe.id]: { picked: ['Shadow', 'Glow'] }, [qn.id]: { picked: [], text: 'round corners' } } });
  check(accept.action === 'accept' && JSON.stringify(accept.content) === JSON.stringify({ color: 'red', extras: ['shadow', 'glow'], note: 'round corners' }), `the card's answer goes back as each value under its name (${JSON.stringify(accept)})`);
  const skip = elicitationResult(asked, { how: 'skipped' });
  const stop = elicitationResult(asked, { how: 'aborted' });
  const chat = elicitationResult(asked, { how: 'chat', text: 'make it green' });
  const chatNoText = elicitationResult(elicitationQuestions({ requestedSchema: { type: 'object', properties: { color: schema.requestedSchema.properties.color } } }), { how: 'chat', text: 'green' });
  check(skip.action === 'decline' && stop.action === 'cancel' && chat.action === 'accept' && chat.content.note === 'make it green' && chatNoText.action === 'decline', `closed → decline, STOP → cancel, written in the input box → the text question takes it (else decline) (${JSON.stringify([skip, stop, chat, chatNoText])})`);
  const more = elicitationQuestions({ requestedSchema: { type: 'object', properties: { pick: { type: 'string', enum: ['a', 'b', 'c', 'd', 'e', 'f'], enumNames: ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'] }, ok: { type: 'boolean', title: 'Go?' }, n: { type: 'integer', title: 'How many?', minimum: 1, maximum: 9 } } } });
  const [qp, qo, qi] = more.questions;
  const moreAns = elicitationResult(more, { how: 'answered', answers: { [qp.id]: { picked: [], text: 'echo' }, [qo.id]: { picked: ['No'] }, [qi.id]: { picked: [], text: '3' } } });
  check(qp.kind === 'text' && /One of: Alpha, Bravo/.test(qp.note || '') && qo.kind === 'choice' && qo.options.map((o) => o.label).join() === 'Yes,No' && qi.kind === 'number' && qi.min === 1 && qi.max === 9 && JSON.stringify(moreAns.content) === JSON.stringify({ pick: 'e', ok: false, n: 3 }),
    `more than 4 values → a text box that lists them (matched back), a yes / no, a number (${JSON.stringify(moreAns)})`);
  check(elicitationQuestions({}) === null && elicitationQuestions({ requestedSchema: { type: 'object', properties: {} } }) === null, 'an elicitation with no form asks nothing (declined)');

  // whole turns: the trial harness Antigravity (ask: 'elicitation') and Grok Build, both on the fake ACP CLI
  const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
  const saved = { a: process.env.CRUNCH_ANTIGRAVITY_BIN, g: process.env.CRUNCH_GROK_BIN };
  process.env.CRUNCH_ANTIGRAVITY_BIN = path.join(fixtures, 'fake-acp.mjs');
  process.env.CRUNCH_GROK_BIN = path.join(fixtures, 'fake-acp.mjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-acp-ask-'));
  const scope = 'acp-ask-checks';
  try {
    const { acpHarnessOf } = await import('../../server/harness/acp-agents.js');
    const grok = await import('../../server/harness/grok.js');
    const turn = async (mod, text, { answerWith = null, withAsk = true } = {}) => {
      const events = [];
      const emit = (e) => {
        events.push(e);
        // the page answers the card (POST /api/sessions/:id/question → answerQuestion)
        if (e.type === 'question.request' && answerWith) setTimeout(() => answerQuestion(scope, e.id, answerWith(e)), 20);
      };
      const ask = withAsk ? (q) => askUser({ scope, id: q.id, source: q.source, title: q.title, questions: q.questions, emit, signal: q.signal || null }) : null;
      let error = null;
      try {
        await mod.runTurn({ messages: [{ role: 'user', content: text }], emit, signal: new AbortController().signal, approve: async () => 'deny', workspace: base, model: null, effort: null, appendSystemPrompt: '', resume: null, onSession: () => {}, scratch: base, skills: false, permission: 'ask', ...(ask ? { ask } : {}) });
      } catch (err) {
        error = err;
      }
      return { events, error, said: events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('') };
    };
    const agy = acpHarnessOf('antigravity');
    const answered = await turn(agy, '[ask-question] start', {
      answerWith: (e) => {
        const [c, x, n] = e.questions;
        return { answers: { [c.id]: { picked: [c.options[1].label] }, [x.id]: { picked: [x.options[0].label, x.options[1].label] }, [n.id]: { text: 'thanks' } } };
      },
    });
    const req = answered.events.find((e) => e.type === 'question.request');
    const res = answered.events.find((e) => e.type === 'question.resolved');
    check(agy.CAPS.ask === 'elicitation' && req && req.source === 'antigravity' && req.questions.length === 3 && req.title === 'Before I start' && res && res.how === 'answered' && /action=accept/.test(answered.said) && answered.said.includes('"color":"blue"') && answered.said.includes('"extras":["shadow","border"]') && answered.said.includes('"note":"thanks"') && !answered.error,
      `Antigravity's ask_question is a choice card, and the answer reaches the agent (${answered.said.slice(0, 160)}${answered.error ? ` / ${answered.error.message}` : ''})`);
    const skipped = await turn(agy, '[ask-question] start', { answerWith: () => ({ skip: true }) });
    check(/action=decline/.test(skipped.said) && skipped.events.some((e) => e.type === 'question.resolved' && e.how === 'skipped'), `a card closed without an answer → decline (${skipped.said.slice(0, 80)})`);
    // a card with no text box answered in the input box: decline, and the words go into the running turn (Antigravity
    // takes words mid-turn)
    const chatted = await turn(agy, '[ask-choice-only] start', { answerWith: () => ({ chat: 'green, not red or blue' }) });
    check(/action=decline/.test(chatted.said) && /heard-chat=green, not red or blue/.test(chatted.said) && chatted.events.some((e) => e.type === 'question.resolved' && e.how === 'chat'), `a choice-only card answered in the input box: decline, and the user's words reach the turn (${chatted.said.slice(0, 120)})`);
    const noCard = await turn(agy, '[ask-question] start', { withAsk: false });
    const grokTurn = await turn(grok, '[ask-question] start');
    check(/no-elicitation/.test(noCard.said) && !noCard.events.some((e) => e.type === 'question.request') && /no-elicitation/.test(grokTurn.said) && !grokTurn.events.some((e) => e.type === 'question.request'),
      `with no card to show (a backstage call), and for Grok Build, nothing is said at initialize: the agent asks in its reply as before (${noCard.said} / ${grokTurn.said})`);
  } finally {
    forgetQuestions(scope);
    if (saved.a === undefined) delete process.env.CRUNCH_ANTIGRAVITY_BIN;
    else process.env.CRUNCH_ANTIGRAVITY_BIN = saved.a;
    if (saved.g === undefined) delete process.env.CRUNCH_GROK_BIN;
    else process.env.CRUNCH_GROK_BIN = saved.g;
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

// run alone: node scripts/lib/acp-checks.mjs (its own data folder in the OS temp folder, removed at the end)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-acp-checks-data-'));
  // TEMP may itself live under the real home's protected data folder.
  // Put the default data root inside the fixture, away from its workspace.
  process.env.HOME = process.env.USERPROFILE = data;
  process.env.CRUNCH_DATA_DIR = data;
  process.env.CRUNCH_CLI_SKILLS = 'off';
  let passed = 0;
  let failed = 0;
  const check = (ok, msg) => {
    if (ok) passed++;
    else failed++;
    console[ok ? 'log' : 'error'](`  ${ok ? '✓' : '✗'} ${msg}`);
  };
  const t0 = Date.now();
  try {
    await acpReadChecks({ check });
    await acpAskChecks({ check });
  } catch (err) {
    failed++;
    console.error(`  ✗ unhandled error: ${(err && err.stack) || err}`);
  }
  try {
    fs.rmSync(data, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
  console.log(`\n${passed} passed, ${failed} failed (${Date.now() - t0} ms)`);
  process.exit(failed ? 1 : 0);
}
