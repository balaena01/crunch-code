// Checks for the trial ACP agents (server/harness/acp-list.js, acp-agents.js): Antigravity, OpenCode, Kilo Code,
// Mistral Vibe, GitHub Copilot, Command Code, Cline, Goose, Kimi Code, oh-my-pi, Qwen Code. Every one runs the fake
// ACP CLI (scripts/fixtures/fake-acp.mjs) through its CRUNCH_<binEnv>. Called from scripts/server-test.js:
//   acpAgentsUnitChecks    in-process: the model list and quota readers, the MCP tool names (Antigravity's
//                          "Run mcp_<server>_<tool>"), each agent's status (installed, signed in, not signed in), its
//                          model list, its kept login variables, what Antigravity can do (steer, equipment, /compact,
//                          the backstage model only when chosen), and askJson refusing a harness with helper: false
//   acpAgentsServerChecks  against the test server: each agent listed as a trial harness, its models in the model menu
//                          with the trial mark, a turn with the BOSS, the model chosen through session/set_config_option,
//                          its own mode pinned (Antigravity: default), GOOSE_MODE=approve, a second turn that loads
//                          the session, Antigravity's USAGE from `agy usage --json`, and Antigravity's steer, /compact
//                          CRUNCH line, equipment, the forge, and the backstage model (chosen: used; 'auto': never)
// No real model or CLI is called. Server modules are imported inside the functions: CRUNCH_DATA_DIR is set first.

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'fake-acp.mjs');
const J = (v) => JSON.stringify(v);

async function checkAgyEnv(check, ag) {
  const { runBin } = await import('../../server/harness/bin.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-env-'));
  const wrapper = path.join(dir, 'agy.mjs');
  const log = path.join(dir, 'calls');
  const overrides = { CRUNCH_ANTIGRAVITY_BIN: wrapper, AGY_CLI_DISABLE_AUTO_UPDATE: '1', FAKE_KEEP_SECRET: 'test', FAKE_DROP_SECRET: 'test' };
  const saved = Object.entries(overrides).map(([key]) => [key, process.env[key]]);
  try {
    fs.writeFileSync(wrapper, `
      import { appendFileSync } from 'node:fs';
      if (process.env.AGY_CLI_DISABLE_AUTO_UPDATE === 'true') appendFileSync(${J(log)}, process.argv[2] + ' ');
      await import(${J(pathToFileURL(FAKE).href)});
    `);
    Object.assign(process.env, overrides);
    const probe = await runBin({ command: process.execPath, prefix: [], keep: /^FAKE_KEEP_SECRET$/ }, ['-e', `
      const e = process.env;
      process.exit(e.FAKE_KEEP_SECRET === 'test' && !('FAKE_DROP_SECRET' in e) && e.AGY_CLI_DISABLE_AUTO_UPDATE === 'true' ? 0 : 1);
    `], { env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } });
    check(probe.code === 0, 'runBin merges overrides with the filtered environment and keeps only the allowed test secret');
    await ag.status();
    await ag.listModels();
    await ag.usage();
    await ag.runTurn({ workspace: os.tmpdir(), messages: [{ role: 'user', content: 'hello' }], emit: () => {}, approve: async () => false,
      signal: new AbortController().signal, skills: false, env: { FAKE_TURN: 'yes' } });
    check(fs.existsSync(log) && fs.readFileSync(log, 'utf8').trim() === '--version acp models usage acp',
      'agy receives AGY_CLI_DISABLE_AUTO_UPDATE=true for version, status ACP, models, usage and turn ACP');
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

// ── in-process ──────────────────────────────────────────────────────────
export async function acpAgentsUnitChecks({ check }) {
  const { ACP_AGENTS } = await import('../../server/harness/acp-list.js');
  const ax = await import('../../server/harness/acp-agents.js');
  const { askJson } = await import('../../server/orchestrator/structured.js');

  check(ACP_AGENTS.length === 11 && ACP_AGENTS.every((a) => /^[a-z][a-z-]{1,19}$/.test(a.id) && a.binEnv && Array.isArray(a.args) && a.install && a.install.win) && new Set(ACP_AGENTS.map((a) => a.id)).size === ACP_AGENTS.length,
    `the ACP agent list: 11 lines, each with an id the API takes, its command's variable, its ACP arguments and how to install it (${ACP_AGENTS.map((a) => a.id)})`);

  // the real `agy models` (1.5.23): a "Fetching…" line, then "<id>\t<label>" lines
  const lines = ax.modelLines('Fetching available models...\ngemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\nAvailable models:\n* grok-fake-1   (default)\n  grok-fake-mini\nanthropic/claude-sonnet-4\n...\nUsage: agy models');
  check(J(lines.map((m) => m.id)) === J(['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low', 'grok-fake-1', 'grok-fake-mini', 'anthropic/claude-sonnet-4']) && lines[0].label === 'Gemini 4 Hydrogen (High)' && lines[2].label === 'grok-fake-1',
    `the model list reader takes "<id>\\t<label>" (agy models) and "<id>  <label>" lines and skips the headers (${J(lines)})`);
  // the real `agy usage --json` (1.5.23): command.data.groups[].buckets[]
  const bars = ax.shapeQuota({ status: 'SUCCESS', response: 'Gemini Models\tWeekly…', command: { name: 'usage', data: { description: 'x someone@example.com', groups: [{ name: 'Gemini Models', description: 'Models within this group: Gemini 4 Hydrogen', buckets: [{ id: 'gemini-five-hour', name: 'Five Hour Limit Remaining', window: 'five_hour', remaining_fraction: 0.25, reset_time: '2030-03-10T17:46:40Z' }, { id: 'claude-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.8, reset_time: '2030-03-17T17:46:40Z' }] }] } } });
  check(bars.length === 2 && bars[0].usedPercent === 75 && bars[0].minutes === 300 && bars[0].scope === 'Gemini Models' && bars[0].resetsAt === Date.parse('2030-03-10T17:46:40Z') && bars[1].minutes === 10080 && bars[1].usedPercent === 20 && !J(bars).includes('example.com'),
    `the quota reader makes bars from agy's buckets: the window from "window", the group's name as the scope, nothing else passed on (${J(bars)})`);
  const flat = ax.shapeQuota({ quota: [{ model_group: 'Claude', window: 'weekly', remaining_fraction: 0.5, reset_in_seconds: 60 }] });
  check(flat.length === 1 && flat[0].scope === 'Claude' && flat[0].minutes === 10080 && flat[0].usedPercent === 50, `a bucket with no group uses its own name (${J(flat)})`);
  check(ax.shapeQuota({ nothing: 1 }).length === 0, 'an output with no quota in it makes no bar');
  const mt = [ax.mcpTool({ rawInput: { tool_name: 'crunch__gm_sessions' } }), ax.mcpTool({ title: 'mcp_crunch_gm_sessions' }), ax.mcpTool({ title: 'crunch/gm_sessions' }), ax.mcpTool({ title: 'echo hi' }), ax.mcpTool({ kind: 'execute' })];
  check(J(mt.slice(0, 3)) === J([{ server: 'crunch', tool: 'gm_sessions' }, { server: 'crunch', tool: 'gm_sessions' }, { server: 'crunch', tool: 'gm_sessions' }]) && mt[3] === null && mt[4] === null,
    `an MCP call's server and tool are read from the names ACP agents give it (GameMaster's tools reach a trial agent over MCP) (${J(mt)})`);
  // Antigravity 1.5.23: "Run mcp_<server>_<tool>"; with the servers' ids, an id with "-" is found written either way
  const ag2 = [ax.mcpTool({ title: 'Run mcp_crunch_gm_sessions' }, ['crunch']), ax.mcpTool({ title: 'Run mcp_fake_ag_add' }, ['fake-ag']), ax.mcpTool({ title: 'Run mcp_fake-ag_add' }, ['fake-ag']), ax.mcpTool({ title: 'Run mcp_crunch_gm_sessions' }), ax.mcpTool({ title: 'Run npm test' }, ['crunch'])];
  check(J(ag2.slice(0, 4)) === J([{ server: 'crunch', tool: 'gm_sessions' }, { server: 'fake-ag', tool: 'add' }, { server: 'fake-ag', tool: 'add' }, { server: 'crunch', tool: 'gm_sessions' }]) && ag2[4] === null,
    `Antigravity's "Run mcp_<server>_<tool>" is read as its server and tool (${J(ag2)})`);
  // Antigravity lazy-loaded `call_mcp_tool`: title "MCP Tool <tool>" + rawInput { ServerName, ToolName, Arguments }
  const { equipArgs } = await import('../../server/harness/acp.js');
  const agLazy = [
    ax.mcpTool({ kind: 'execute', title: 'MCP Tool run', rawInput: { ServerName: 'crunch-sh', ToolName: 'run', Arguments: { cmd: 'ls' } } }, ['crunch-sh', 'crunch-mouse']),
    ax.mcpTool({ kind: 'execute', title: 'MCP Tool run_batch', rawInput: { serverName: 'crunch_sh', toolName: 'run_batch', arguments: { jobs: [] } } }, ['crunch-sh']),
    ax.mcpTool({ kind: 'execute', title: 'MCP Tool run', rawInput: { ServerName: 'crunch-sh', Arguments: { cmd: 'rg a' } } }, ['crunch-sh']),
    ax.mcpTool({ title: 'Run call_mcp_tool', rawInput: { tool_input: { ServerName: 'crunch-sh', ToolName: 'session', Arguments: { action: 'list' } } } }, ['crunch-sh']),
    ax.mcpTool({ kind: 'execute', title: 'MCP Tool click', rawInput: { ServerName: 'crunch-mouse', ToolName: 'click', Arguments: { x: 1 } } }, ['crunch-sh', 'crunch-mouse']),
  ];
  const agLazyDenied = [
    ax.mcpTool({ kind: 'execute', title: 'MCP Tool run', rawInput: { command: 'rm -rf .', ServerName: 'crunch-sh', ToolName: 'run' } }, ['crunch-sh']),
    ax.mcpTool({ kind: 'execute', title: 'MCP Tool run', rawInput: { CommandLine: 'rm -rf .', ServerName: 'crunch-sh', ToolName: 'run' } }, ['crunch-sh']),
    ax.mcpTool({ kind: 'execute', title: 'MCP Tool run', rawInput: { cmd: 'ls' } }, ['crunch-sh']),
  ];
  const unwrapped = [
    equipArgs({ ServerName: 'crunch-sh', ToolName: 'run', Arguments: { cmd: 'ls -la' } }),
    equipArgs({ ServerName: 'crunch-sh', ToolName: 'run', Arguments: '{"cmd":"rg foo"}' }),
    equipArgs({ tool_input: { ServerName: 'crunch-sh', ToolName: 'run', Arguments: { cmd: 'pwd' } } }),
    equipArgs({ a: 2, toolSummary: 'sum' }),
  ];
  check(
    J(agLazy) === J([{ server: 'crunch-sh', tool: 'run' }, { server: 'crunch-sh', tool: 'run_batch' }, { server: 'crunch-sh', tool: 'run' }, { server: 'crunch-sh', tool: 'session' }, { server: 'crunch-mouse', tool: 'click' }]) &&
      agLazyDenied.every((x) => x === null) &&
      unwrapped[0].cmd === 'ls -la' &&
      unwrapped[1].cmd === 'rg foo' &&
      unwrapped[2].cmd === 'pwd' &&
      unwrapped[3].a === 2 &&
      !('toolSummary' in unwrapped[3]),
    `Antigravity lazy call_mcp_tool ("MCP Tool run" + ServerName/ToolName/Arguments) resolves server/tool and unwraps Arguments while rejecting shell-command spoofing (${J(agLazy)} / ${J(agLazyDenied)})`,
  );

  // the folder an agent's process starts in: Antigravity's moves to a local folder for a network work folder (agy
  // 1.5.25 started in \\wsl.localhost\… answers session/new "Authentication required"); every other agent's stays
  {
    const { isUncPath, processCwd } = await import('../../server/harness/acp.js');
    const os = await import('node:os');
    const local = path.dirname(FAKE); // a folder that exists
    const unc = '\\\\wsl.localhost\\Ubuntu\\home\\someone\\work';
    const uncs = [unc, '//wsl$/Ubuntu/home/x', '\\\\server\\share\\x'].every(isUncPath) && !['C:\\work', 'C:/work', '/home/x', '', null].some(isUncPath);
    const agy = ACP_AGENTS.find((a) => a.id === 'antigravity');
    const moved = processCwd({ localCwd: true }, unc, local) === local && processCwd({ localCwd: true }, unc, null) === os.tmpdir() && processCwd({ localCwd: true }, unc, '\\\\other\\scratch') === os.tmpdir();
    const kept = processCwd({ localCwd: true }, 'C:\\work', local) === 'C:\\work' && processCwd({}, unc, local) === unc && processCwd({ localCwd: false }, unc, local) === unc;
    check(uncs && moved && kept && agy.localCwd === true && ACP_AGENTS.filter((a) => a.localCwd).length === 1,
      'Antigravity\'s process starts in the session\'s scratch folder (else the OS temp folder) when the work folder is a network path; other work folders and other agents keep the work folder');
  }

  // each agent, through the fake ACP CLI: installed, signed in; FAKE_ACP_NEW_SIGNOUT=1: not signed in
  const saved = {};
  for (const a of ACP_AGENTS) {
    saved[a.binEnv] = process.env[`CRUNCH_${a.binEnv}`];
    process.env[`CRUNCH_${a.binEnv}`] = FAKE;
  }
  try {
    const st = await Promise.all(ax.ACP_HARNESSES.map((h) => h.status()));
    const bad = ax.ACP_HARNESSES.filter((h, i) => !(st[i].installed && st[i].loggedIn && !st[i].error));
    check(!bad.length, `every trial agent starts its ACP server, and session/list says it is signed in (${bad.map((h) => `${h.ID}: ${J(st[ax.ACP_HARNESSES.indexOf(h)])}`).join('; ') || 'all'})`);
    check(st[0].version === '3.2.1' && st[ax.ACP_HARNESSES.findIndex((h) => h.ID === 'mistral-vibe')].version === '', 'the version comes from --version; Mistral Vibe\'s ACP server is not asked (it has no safe one)');
    process.env.FAKE_ACP_NEW_SIGNOUT = '1';
    const out = await Promise.all(ax.ACP_HARNESSES.map((h) => h.status()));
    delete process.env.FAKE_ACP_NEW_SIGNOUT;
    check(out.every((s) => s.installed && !s.loggedIn), `an agent that answers -32000 to session/list is "not signed in" (${out.filter((s) => s.loggedIn).length} said signed in)`);
    const ag = ax.acpHarnessOf('antigravity');
    check(ACP_AGENTS.find((a) => a.id === 'antigravity').env?.AGY_CLI_DISABLE_AUTO_UPDATE === 'true', 'agy requires the literal string true to disable updates');
    await checkAgyEnv(check, ag);
    const models = await ag.listModels();
    check(J(models.map((m) => m.id)) === J(['default', 'grok-fake-1', 'grok-fake-mini']) && models[0].isDefault, `Antigravity's models: its own default first, then \`agy models\` (${J(models.map((m) => m.id))})`);
    const copilot = await ax.acpHarnessOf('copilot').listModels();
    check(copilot.length === 1 && copilot[0].id === 'default', 'an agent with no model list command has only its own default');
    const oc = ax.acpHarnessOf('opencode');
    check(ag.CAPS.helper !== false && ag.HELPER && !ax.ACP_HARNESSES.some((h) => h.CAPS.helper === false) && ag.CAPS.acp && ag.TRIAL === false && oc.TRIAL === true && ax.ACP_HARNESSES.filter((h) => h.TRIAL).length === 10 && J(ag.MISSING) === J(['crunchAuto']) && J(oc.MISSING) === J(['usage', 'steer', 'crunch', 'equip']),
      `Antigravity is promoted out of trial while the other 10 ACP agents stay trial; no ACP agent is kept out of Crunch Code's own jobs (${J(ag.MISSING)} / ${J(oc.MISSING)})`);
    check(ag.CAPS.steer === true && ag.CAPS.equip === true && ax.ACP_HARNESSES.filter((h) => h.CAPS.steer || h.CAPS.equip).length === 1,
      'Antigravity takes instructions during a turn and the session\'s equipment (tried with the real agy); no other trial agent does yet');
    const { canBackstage, autoOrder } = await import('../../server/backstage.js');
    const capsOf = (id) => (ax.acpHarnessOf(id) || {}).CAPS || null;
    const agAuto = (caps) => autoOrder((id) => (id === 'antigravity' ? caps : null), ['antigravity']).some((s) => s.id === 'antigravity');
    check(ax.BACKSTAGE_AUTO === false && ag.BACKSTAGE === 'chosen' && oc.BACKSTAGE === null && canBackstage({ provider: 'harness', harness: 'antigravity' }, capsOf) && !canBackstage({ provider: 'harness', harness: 'opencode' }, capsOf) && !agAuto(ag.CAPS) && agAuto({ ...ag.CAPS, backstage: { ...ag.CAPS.backstage, auto: true } }),
      'Antigravity may be the backstage model when chosen; "auto" never picks it (BACKSTAGE_AUTO false) and would with BACKSTAGE_AUTO true; another trial agent can be neither');
    const keep = (id) => ax.acpHarnessOf(id) && ACP_AGENTS.find((a) => a.id === id).keep;
    check(keep('copilot').test('GH_TOKEN') && keep('copilot').test('COPILOT_GITHUB_TOKEN') && !keep('copilot').test('OPENAI_API_KEY') && keep('antigravity').test('GEMINI_API_KEY') && !keep('antigravity').test('XAI_API_KEY') && keep('goose').test('GOOSE_PROVIDER__API_KEY') && !keep('qwen').test('ANTHROPIC_API_KEY'),
      'each agent keeps only its own login variables (Copilot: GitHub tokens; Antigravity: GEMINI_ / GOOGLE_ / AGY_)');
  } finally {
    for (const a of ACP_AGENTS) {
      if (saved[a.binEnv] === undefined) delete process.env[`CRUNCH_${a.binEnv}`];
      else process.env[`CRUNCH_${a.binEnv}`] = saved[a.binEnv];
    }
  }

  // a harness whose CAPS say helper: false is never asked for JSON (no agent says so now; the rule stays)
  let refused = null;
  try {
    await askJson({ deps: { harnesses: { caps: (id) => (id === 'some-agent' ? { helper: false } : {}) } }, model: { provider: 'harness', harness: 'some-agent', providerLabel: 'Some agent' }, prompt: 'x', schema: { type: 'object' }, signal: new AbortController().signal, emit: () => {} });
  } catch (err) {
    refused = err;
  }
  check(refused && refused.key === 'err.helperModel' && /own jobs/.test(refused.message), `askJson refuses a harness that may not do Crunch Code's own jobs (${refused && refused.message})`);
}

// ── against the test server ─────────────────────────────────────────────
export async function acpAgentsServerChecks({ check, request, sessionTurn, sleep, tmp }) {
  const { ACP_AGENTS } = await import('../../server/harness/acp-list.js');
  const ids = ACP_AGENTS.map((a) => a.id);
  // the server checks every harness when it starts: wait for the trial ones
  let hx = [];
  for (let i = 0; i < 120; i++) {
    hx = ((await request('GET', '/api/harnesses')).json || {}).harnesses || [];
    const mine = hx.filter((h) => ids.includes(h.id));
    if (mine.length === ids.length && mine.every((h) => h.installed != null && !h.checking && h.models.length)) break;
    await sleep(250);
  }
  const mine = hx.filter((h) => ids.includes(h.id));
  const agh = mine.find((h) => h.id === 'antigravity') || {};
  const trialMine = mine.filter((h) => h.id !== 'antigravity');
  check(mine.length === ids.length && mine.every((h) => h.installed && h.loggedIn && h.installHint) && !agh.trial && agh.backstage === 'chosen' && trialMine.length === 10 && trialMine.every((h) => h.trial && Array.isArray(h.missing) && h.missing.includes('steer') && h.helper === true && h.backstage === null),
    `Antigravity is listed as a regular harness (backstage chosen, no trial flag), and the other 10 ACP agents stay trial with what they miss (${J(mine.map((h) => [h.id, !!h.trial, h.installed, h.loggedIn, h.backstage]))})`);
  check(!hx.some((h) => ['claude-code', 'codex', 'grok', 'antigravity', 'gemini'].includes(h.id) && h.trial), 'Claude Code, Codex, Grok Build, Antigravity and Gemini CLI carry no trial mark');
  // the order of every harness list: Claude Code, Codex, Grok Build, Antigravity, the other trial agents, Gemini CLI last
  const order = hx.map((h) => h.id);
  check(J(order) === J(['claude-code', 'codex', 'grok', ...ids, 'gemini']) && ids[0] === 'antigravity', `the harness list runs Claude Code → Codex → Grok Build → Antigravity → the other trial agents → Gemini CLI (${order.join(' ')})`);
  const models = (await request('GET', '/api/models')).json.models || [];
  const groups = [...new Set(models.filter((m) => m.harness).map((m) => m.provider))];
  check(groups.indexOf('antigravity') > groups.indexOf('grok') && groups.indexOf('antigravity') < groups.indexOf('opencode') && (!groups.includes('gemini') || groups[groups.length - 1] === 'gemini'), `the model menu's harness groups keep that order (${groups.join(' ')})`);
  check(models.some((m) => m.ref === 'antigravity/grok-fake-mini' && !m.trial && m.ready && m.harness) && models.some((m) => m.ref === 'copilot/default' && m.trial) && !models.some((m) => m.provider === 'claude-code' && m.trial),
    `Antigravity models carry no trial mark while the other ACP agents' models keep it (${models.filter((m) => m.trial).length} trial models)`);

  // one turn each: the BOSS, the model, the mode, the arguments
  const said = (t) => t.evs.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  const results = {};
  const sessions = {};
  for (const a of ACP_AGENTS) {
    const ref = a.models ? `${a.id}/grok-fake-mini` : `${a.id}/default`;
    const S = (await request('POST', '/api/sessions', { workspace: tmp, modelRef: ref })).json;
    sessions[a.id] = S;
    const tr = await sessionTurn(S.id, `hello ${a.id}`, (ev) => (ev.tool === 'run_command' ? 'allow' : null));
    await tr.st.done;
    results[a.id] = { text: said(tr), boss: tr.evs.some((e) => e.type === 'approval.request' && e.tool === 'run_command' && e.target === 'echo hi'), tool: tr.evs.some((e) => e.type === 'tool.result' && e.ok), ok: tr.evs[tr.evs.length - 1] && tr.evs[tr.evs.length - 1].outcome === 'ok' };
  }
  const off = ACP_AGENTS.filter((a) => !(results[a.id].boss && results[a.id].tool && /allowed=true/.test(results[a.id].text) && results[a.id].ok));
  check(!off.length, `a turn of every trial agent: its shell call is a BOSS, allowed, and the turn ends ok (${off.map((a) => `${a.id}: ${results[a.id].text.slice(0, 120)}`).join(' / ') || 'all'})`);
  const withList = ACP_AGENTS.filter((a) => a.models);
  check(withList.every((a) => /model=grok-fake-mini/.test(results[a.id].text)) && ACP_AGENTS.filter((a) => !a.models).every((a) => /model=grok-fake-1/.test(results[a.id].text)),
    `the model chosen is set through session/set_config_option; "default" keeps the agent's own (${J(Object.fromEntries(ACP_AGENTS.map((a) => [a.id, (results[a.id].text.match(/model=\S+/) || [''])[0]])))})`);
  const pinned = ACP_AGENTS.filter((a) => a.mode);
  check(pinned.every((a) => /mode=default/.test(results[a.id].text)) && ACP_AGENTS.filter((a) => !a.mode).every((a) => /mode=auto/.test(results[a.id].text)),
    `an agent with a mode to pin gets it (Antigravity: default, not auto); the others keep their own (${J(Object.fromEntries(ACP_AGENTS.map((a) => [a.id, (results[a.id].text.match(/mode=\S+/) || [''])[0]])))})`);
  check(/goose=approve/.test(results.goose.text) && /goose=none/.test(results.antigravity.text), `Goose gets GOOSE_MODE=approve, the others do not (${(results.goose.text.match(/goose=\S+/) || [''])[0]})`);
  const argsOf = (id) => (results[id].text.match(/args=(\S+)/) || [])[1];
  check(argsOf('antigravity') === 'acp_--process-per-session' && argsOf('copilot') === '--acp_--stdio' && argsOf('mistral-vibe') === 'none' && argsOf('qwen') === '--acp' && argsOf('cline') === '--acp', `each agent starts with its own ACP arguments: agy acp --process-per-session, copilot --acp --stdio, vibe-acp, qwen --acp, cline --acp (${J(Object.fromEntries(ACP_AGENTS.map((a) => [a.id, argsOf(a.id)])))})`);

  // the next turn loads the agent's session (resume)
  const again = await sessionTurn(sessions.antigravity.id, 'and again', (ev) => (ev.tool === 'run_command' ? 'allow' : null));
  await again.st.done;
  check(/resumed=yes/.test(said(again)) && /mode=default/.test(said(again)) && !said(again).includes('OLD REPLAY'), `the next Antigravity turn loads its session (no replay shown) and pins the mode again (${said(again).slice(0, 160)})`);

  // USAGE: Antigravity's `agy usage --json`; another trial agent has none
  const u = await request('GET', '/api/usage/item?key=h%3Aantigravity');
  check(u.status === 200 && u.json.state === 'ok' && u.json.bars.length === 2 && u.json.bars[0].usedPercent === 75 && u.json.bars[0].minutes === 300 && u.json.bars[1].minutes === 10080 && !u.body.includes('example.com') && /agy usage --json/.test(u.json.source),
    `Antigravity's USAGE comes from \`agy usage --json\` (${u.body.slice(0, 200)})`);
  const u2 = await request('GET', '/api/usage/item?key=h%3Aopencode');
  check(u2.status === 200 && u2.json.state === 'none', `a trial agent with no usage command reads none (${u2.body.slice(0, 120)})`);

  // the forge asks Antigravity too (it may do Crunch Code's own jobs now); the fake answers no JSON, so nothing is found
  const f = await request('POST', '/api/equipments/find', { query: 'test server', modelRef: 'antigravity/default' }, { 'X-Crunch-Lang': 'en' });
  check(!/not used for Crunch Code's own jobs/.test(f.body), `finding equipment with Antigravity is not refused (${f.status} ${f.body.slice(0, 160)})`);

  // TELL NOW during an Antigravity turn: a second session/prompt; the turn ends with the newest prompt's answer
  {
    const S = sessions.antigravity;
    const meta = (await request('GET', `/api/sessions/${S.id}`)).json;
    const tr = await sessionTurn(S.id, '[long] write a long answer', () => null);
    for (let i = 0; i < 100 && !tr.evs.some((e) => e.type === 'text.delta'); i++) await sleep(50);
    const st = await request('POST', `/api/sessions/${S.id}/steer`, { content: 'turn left now', display: { text: 'turn left now' } });
    await tr.st.done;
    const text = said(tr);
    const end = tr.evs[tr.evs.length - 1];
    check(meta && meta.session && meta.session.canSteer === true && st.json && st.json.mode === 'steer' && tr.evs.some((e) => e.type === 'steer.read') && /part12/.test(text) && /steer-heard=turn left now/.test(text) && end && end.outcome === 'ok',
      `an instruction sent during an Antigravity turn goes into that turn (a second session/prompt), and the turn ends after its answer (${J(st.json)}; ${text.slice(-80)}; ${end && end.outcome})`);
  }

  // /compact: Antigravity's own command, sent alone; one CRUNCH line with the size the loaded session had
  {
    const S = sessions.antigravity;
    const tr = await sessionTurn(S.id, '/compact', () => null);
    await tr.st.done;
    const lines = tr.evs.filter((e) => e.type === 'context' && e.crunch).map((e) => e.crunch);
    const done = lines.find((c) => c.phase === 'done');
    const end = tr.evs[tr.evs.length - 1];
    check(lines.some((c) => c.phase === 'start') && done && done.by === 'Antigravity' && done.trigger === 'manual' && done.before === 52000 && done.limit === 1048576 && !said(tr).includes('compact-not-alone') && end && end.outcome === 'ok',
      `/compact in an Antigravity session goes alone as its own command and shows one CRUNCH line (${J(lines)}; ${said(tr).slice(0, 80)})`);
  }

  // equipment: Antigravity gets the session's equipment in session/new; its "Run mcp_<server>_<tool>" call shows and
  // asks as the equipment's tool
  {
    const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'fake-mcp.mjs');
    await request('POST', '/api/equipments', { text: JSON.stringify({ mcpServers: { 'fake-ag': { command: 'node', args: [fake] } } }), replace: true });
    const S = (await request('POST', '/api/sessions', { workspace: tmp, modelRef: 'antigravity/default' })).json;
    const worn = (await request('PATCH', `/api/sessions/${S.id}`, { equipments: ['fake-ag'], permission: 'ask' })).json;
    const tr = await sessionTurn(S.id, '[equip:fake-ag__add] use it', () => 'allow');
    await tr.st.done;
    const text = said(tr);
    const call = tr.evs.find((e) => e.type === 'tool.call' && e.name === 'fake-ag/add');
    const res = call && tr.evs.find((e) => e.type === 'tool.result' && e.id === call.id);
    const args = call ? JSON.parse(call.args) : {};
    check(worn && worn.equipWorks === true && /mcp=fake-ag:node/.test(text) && /picked=allow/.test(text) && call && call.equip && args.a === 2 && !('toolSummary' in args) && tr.evs.some((e) => e.type === 'approval.request' && e.tool === 'use_equipment:fake-ag/add') && res && res.ok,
      `equipment works with Antigravity: its MCP call shows and asks as the equipment's tool (${worn && worn.equipWorks}; ${call && call.name} ${call && call.args}; ${text.slice(0, 100)})`);
    await request('DELETE', `/api/sessions/${S.id}`);
    await request('DELETE', '/api/equipments/fake-ag');
  }

  // the backstage model: Antigravity is a choice and is used when chosen; "auto" never picks it
  {
    const was = ((await request('GET', '/api/orchestrator/config')).json || {}).backstage;
    const v1 = (await request('GET', '/api/orchestrator/backstage')).json;
    const put = await request('PUT', '/api/orchestrator/config', { backstage: { model: 'antigravity/default', jobs: { prohibitions: 'same', bossLine: 'off', skills: 'off' } } });
    const v2 = (await request('GET', '/api/orchestrator/backstage')).json;
    const inAuto = [v1.auto, ...Object.values(v1.autoJobs || {})].some((a) => (a.steps || []).some((s) => s.id === 'antigravity' || String(s.ref || '').startsWith('antigravity/')));
    check(v1.choices.some((c) => c.ref === 'antigravity/default') && !v1.choices.some((c) => c.ref.startsWith('opencode/')) && !inAuto && put.status === 200 && v2.jobs.prohibitions.model && v2.jobs.prohibitions.model.ref === 'antigravity/default' && v2.jobs.prohibitions.model.how === 'chosen',
      `Antigravity is a backstage choice, used when chosen; "auto" never picks it (${put.status}; ${J(v2.jobs && v2.jobs.prohibitions)})`);
    await request('PUT', '/api/orchestrator/config', { backstage: was });
  }

  for (const S of Object.values(sessions)) await request('DELETE', `/api/sessions/${S.id}`);
}

// ── a session the agent does not open ───────────────────────────────────
// -32000 is JSON-RPC's code for any server error: a trial agent (Crunch Code never signs it in) that refuses
// session/new says its own words on the screen; "not signed in" only when its session list asks for a sign-in too.
// Grok Build and Gemini CLI (they sign in silently, authPrefer) keep their way. The fake refuses by the work
// folder's name (scripts/fixtures/fake-acp.mjs session/new)
export async function acpOpenErrorChecks({ check, request, sessionTurn, tmp }) {
  const fs = await import('node:fs');
  const errorOf = async (modelRef, folder) => {
    const dir = path.join(tmp, folder);
    fs.mkdirSync(dir, { recursive: true });
    const S = (await request('POST', '/api/sessions', { workspace: dir, modelRef })).json;
    const tr = await sessionTurn(S.id, 'hello', () => null);
    await tr.st.done;
    await request('DELETE', `/api/sessions/${S.id}`);
    return tr.evs.filter((e) => e.type === 'error').map((e) => String(e.message || '')).join(' | ');
  };
  const other = await errorOf('antigravity/default', 'fake-open-error');
  check(/did not open the session/.test(other) && /"Model gemini-4-fake is not available for this account" \(code -32000\)/.test(other) && /but it is signed in/.test(other) && !/not signed in/.test(other),
    `a trial agent that refuses its session with -32000 and other words: those words on the screen, no "not signed in" (${other.slice(0, 200)})`);
  const signedIn = await errorOf('antigravity/default', 'fake-open-auth');
  check(/did not open the session/.test(signedIn) && /"Authentication required" \(code -32000\)/.test(signedIn) && /but it is signed in/.test(signedIn) && /Work folder: .*fake-open-auth/.test(signedIn) && !/not signed in \(sign in from/.test(signedIn),
    `"Authentication required" from a trial agent whose session list answers: it is signed in, so its words and the work folder, not the sign-in guidance (${signedIn.slice(0, 200)})`);
  const out = await errorOf('antigravity/default', 'fake-signed-out');
  check(/not signed in \(sign in from OPTIONS → MODELS\)/.test(out) && /It said "Authentication required" \(code -32000\)/.test(out),
    `a trial agent whose session list asks for a sign-in too: "not signed in" with the guidance, and its words (${out.slice(0, 200)})`);
  // Grok Build and Gemini CLI: they sign in by themselves and try once more; the second refusal comes as it was
  const grok = await errorOf('grok/grok-fake-1', 'fake-open-auth');
  const gemini = await errorOf('gemini/flash', 'fake-open-error');
  check(/Authentication required/.test(grok) && !/did not open the session|not signed in/.test(grok) && /not available for this account/.test(gemini) && !/did not open the session|not signed in/.test(gemini),
    `Grok Build and Gemini CLI keep their way: a silent sign-in, then the agent's refusal as it came (${grok.slice(0, 100)} / ${gemini.slice(0, 100)})`);
}
