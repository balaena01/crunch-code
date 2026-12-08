#!/usr/bin/env node
// Probe an ACP agent CLI (Grok Build, Gemini CLI) with JSON-RPC methods, using the repository's own AcpPeer.
// A new temp folder is the data folder (CRUNCH_DATA_DIR) and the agent's work folder; it is removed at the end.
// Without --prompt no model runs: only initialize, authenticate (cached login), session/new and the --call methods.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HELP = `probe.mjs: call JSON-RPC methods of an ACP agent CLI in a throwaway data folder.

  node <skill>/scripts/probe.mjs --repo <crunch-code repo> [options]

  --agent grok|gemini     which CLI (default grok). grok: "grok agent stdio", gemini: "gemini --experimental-acp"
  --fake                  use the repository's scripts/fixtures/fake-acp.mjs instead of the real CLI
  --call <method>[=<json>]  call one method (repeatable, in order). "$SESSION" in the JSON becomes the session id
  --session               make a session (session/new) before the calls
  --mcp-fixture           give session/new the test MCP server scripts/fixtures/fake-mcp.mjs (name: dice)
  --prompt <text>         send one session/prompt (a REAL model turn unless --fake; needs --real-turn)
  --real-turn             allow --prompt on the real CLI (it uses the user's plan)
  --steer <text>          send a second session/prompt while the first runs (after the first tool call, or 3 s)
  --meta <json>           _meta for the --steer prompt
  --allow-tools           answer permission requests "allow once" (default: cancel)
  --timeout <s>           stop after this many seconds (default 150)
  --lines <n>             print at most n lines (default 80)
  --keep                  keep the temp folder (its path is printed)
  --dry-run               print the plan and exit; nothing starts
  --help                  this text

E-mail addresses and values of keys named like token/key/secret/email/userId are replaced with "<hidden>".`;

const argv = process.argv.slice(2);
const o = { agent: 'grok', calls: [], lines: 80, timeout: 150 };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const val = () => {
    if (i + 1 >= argv.length) fail(`${a} needs a value`);
    return argv[++i];
  };
  if (a === '--help' || a === '-h') {
    console.log(HELP);
    process.exit(0);
  } else if (a === '--repo') o.repo = val();
  else if (a === '--agent') o.agent = val();
  else if (a === '--fake') o.fake = true;
  else if (a === '--call') o.calls.push(val());
  else if (a === '--session') o.session = true;
  else if (a === '--mcp-fixture') o.mcp = true;
  else if (a === '--prompt') o.prompt = val();
  else if (a === '--real-turn') o.realTurn = true;
  else if (a === '--steer') o.steer = val();
  else if (a === '--meta') o.meta = val();
  else if (a === '--allow-tools') o.allowTools = true;
  else if (a === '--timeout') {
    o.timeout = Number(val());
    if (!Number.isFinite(o.timeout) || o.timeout <= 0) fail('--timeout must be a positive number');
  } else if (a === '--lines') {
    o.lines = Number(val());
    if (!Number.isInteger(o.lines) || o.lines <= 0) fail('--lines must be a positive integer');
  } else if (a === '--keep') o.keep = true;
  else if (a === '--dry-run') o.dry = true;
  else fail(`unknown option ${a} (see --help)`);
}

function fail(msg) {
  console.error(`probe: ${msg}`);
  process.exit(2);
}

const AGENTS = {
  grok: { name: 'grok', env: 'GROK_BIN', args: ['agent', 'stdio'], label: 'Grok', authPrefer: ['cached_token', 'xai.api_key'] },
  gemini: { name: 'gemini', env: 'GEMINI_BIN', args: ['--experimental-acp'], label: 'Gemini', authPrefer: ['gemini-api-key', 'vertex-ai', 'oauth-personal'] },
};
const ag = AGENTS[o.agent];
if (!ag) fail(`--agent must be one of ${Object.keys(AGENTS).join(', ')}`);
if (!o.repo) fail('--repo is required (the Crunch Code repository)');
const repo = path.resolve(o.repo);
if (!fs.existsSync(path.join(repo, 'server', 'harness', 'acp.js'))) fail(`no server/harness/acp.js under ${repo}`);
if (o.prompt && !o.fake && !o.realTurn) fail('--prompt on the real CLI runs a model turn: add --real-turn only when the user asked for it');
if (o.steer && !o.prompt) fail('--steer needs --prompt');
let meta = null;
if (o.meta) {
  try { meta = JSON.parse(o.meta); } catch (e) { fail(`bad --meta JSON: ${e.message}`); }
}
const calls = o.calls.map((c) => {
  const k = c.indexOf('=');
  return k < 0 ? { method: c, json: '{}' } : { method: c.slice(0, k), json: c.slice(k + 1) };
});
for (const c of calls) {
  try { JSON.parse(c.json.replaceAll('$SESSION', 'x')); } catch (e) { fail(`bad --call JSON for ${c.method}: ${e.message}`); }
}
const needSession = o.session || !!o.prompt || calls.some((c) => c.json.includes('$SESSION'));

// ── output: hidden secrets, at most --lines lines ─────────────────────────
const SECRET_KEY = /token|secret|password|key|email|user.?id|org/i;
let tmpRaw = '';
let tmpShown = ''; // the temp folder as it appears in JSON (backslashes doubled); printed as <tmp>
const hide = (s) => {
  let out = String(s);
  if (tmpShown) out = out.split(tmpShown).join('<tmp>');
  if (tmpRaw) out = out.split(tmpRaw).join('<tmp>');
  return out
    .replace(/"([^"]+)":\s*"(?:\\.|[^"\\])*"/g, (m, k) => (SECRET_KEY.test(k) ? `"${k}":"<hidden>"` : m))
    .replace(/"([^"]+)":\s*\d+/g, (m, k) => (/user.?id|org.?id/i.test(k) ? `"${k}":"<hidden>"` : m))
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<hidden>');
};
let printed = 0;
let cut = 0;
const t0 = Date.now();
const log = (...a) => {
  if (printed >= o.lines) return void cut++;
  printed++;
  console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s`, hide(a.join(' ')));
};
const short = (v, n = 600) => JSON.stringify(v).slice(0, n);

const plan = [
  `agent ${ag.label} (${o.fake ? 'fake-acp fixture' : `real CLI: ${ag.name} ${ag.args.join(' ')}`})`,
  'initialize, authenticate (cached login only)',
  needSession ? `session/new${o.mcp ? ' with MCP "dice" (fake-mcp.mjs)' : ''}` : null,
  ...calls.map((c) => `call ${c.method} ${c.json}`),
  o.prompt ? `prompt: ${o.prompt}${o.fake ? '' : '  ← REAL model turn'}` : null,
  o.steer ? `steer: ${o.steer}${meta ? ` _meta ${o.meta}` : ''}` : null,
  `permissions: ${o.allowTools ? 'allow once' : 'cancel'}`,
].filter(Boolean);
if (o.dry) {
  console.log('dry run, nothing started:');
  for (const p of plan) console.log(`  - ${p}`);
  process.exit(0);
}

// ── the throwaway folder: set before the repository's modules load ────────
const tmpBase = process.env.CRUNCH_SCRATCH ? path.resolve(process.env.CRUNCH_SCRATCH) : os.tmpdir();
fs.mkdirSync(tmpBase, { recursive: true });
const tmp = fs.mkdtempSync(path.join(tmpBase, 'crunch-probe-'));
tmpRaw = tmp;
tmpShown = JSON.stringify(tmp).slice(1, -1);
const work = path.join(tmp, 'work');
fs.mkdirSync(work);
process.env.CRUNCH_DATA_DIR = path.join(tmp, 'data');
if (o.fake) process.env[`CRUNCH_${ag.env}`] = path.join(repo, 'scripts', 'fixtures', 'fake-acp.mjs');
const cleanup = () => {
  if (o.keep) console.log(`kept: ${tmp}`);
  else {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    catch { /* Windows file lock: left for scratch cleanup */ }
  }
};

const imp = (f) => import(pathToFileURL(path.join(repo, 'server', 'harness', f)).href);
const { AcpPeer, authenticate } = await imp('acp.js');
const { resolveBin } = await imp('bin.js');
const bin = resolveBin(ag.name, ag.env);
if (!bin) {
  cleanup();
  fail(`${ag.name} not found (PATH or CRUNCH_${ag.env})`);
}

const peer = new AcpPeer(bin, ag.args, { cwd: work, label: ag.label });
const notes = new Map();
let text = '';
let sid = '';
let sentSteer = null;
const sendSteer = () => {
  if (sentSteer || !o.steer) return;
  log('→ steer prompt', meta ? `_meta ${o.meta}` : '');
  sentSteer = peer
    .request('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: o.steer }], ...(meta ? { _meta: meta } : {}) }, 0)
    .then((r) => log('← steer answered', short(r, 300)), (e) => log('← steer error', e.code, String(e.message).slice(0, 300)));
};
peer.onNotify = (m) => {
  notes.set(m.method, (notes.get(m.method) || 0) + 1);
  if (m.method !== 'session/update') return;
  const u = (m.params && m.params.update) || {};
  if (u.sessionUpdate === 'agent_message_chunk') text += (u.content && u.content.text) || '';
  else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
    log(u.sessionUpdate, short({ id: u.toolCallId, title: u.title, kind: u.kind, status: u.status, rawInput: u.rawInput, meta: u._meta }, 400));
    if (u.sessionUpdate === 'tool_call') setTimeout(sendSteer, 1500);
  }
};
peer.onRequest = (msg) => {
  if (msg.method === 'session/request_permission') {
    const opts = (msg.params && msg.params.options) || [];
    const allow = o.allowTools && opts.find((x) => x.kind === 'allow_once');
    log('PERMISSION', short(msg.params, 500), '→', allow ? allow.optionId : 'cancelled');
    peer.respond(msg.id, allow ? { outcome: { outcome: 'selected', optionId: allow.optionId } } : { outcome: { outcome: 'cancelled' } });
  } else {
    log('agent asked', msg.method, '→ not supported');
    peer.respondError(msg.id, -32601, 'not supported');
  }
};
const ask = async (method, params) => {
  try {
    const r = await peer.request(method, params, 15000);
    log(`${method} ${short(params, 200)} → ok ${short(r)}`);
    return r;
  } catch (e) {
    log(`${method} ${short(params, 200)} → error ${e.code} ${String(e.message).slice(0, 400)}${e.data ? ` data ${short(e.data, 300)}` : ''}`);
    return null;
  }
};

let code = 0;
const limit = setTimeout(async () => {
  log('time limit');
  peer.close();
  await Promise.race([peer.exited, new Promise((r) => setTimeout(r, 2000))]);
  cleanup();
  process.exit(1);
}, o.timeout * 1000);
try {
  const init = await peer.initialize();
  log('initialize agentCapabilities', short(init.agentCapabilities || {}, 800));
  if (init._meta) log('initialize _meta', short(init._meta, 1500));
  const methods = init.authMethods || [];
  log('authMethods', short(methods.map((m) => m.id)));
  if (methods.length) await authenticate(peer, methods, ag.authPrefer);
  if (needSession) {
    const mcpServers = o.mcp ? [{ name: 'dice', command: process.execPath, args: [path.join(repo, 'scripts', 'fixtures', 'fake-mcp.mjs')], env: [] }] : [];
    const s = await ask('session/new', { cwd: work, mcpServers });
    sid = (s && s.sessionId) || '';
    if (!sid) throw new Error('session/new returned no sessionId');
  }
  for (const c of calls) await ask(c.method, JSON.parse(c.json.replaceAll('$SESSION', sid)));
  if (o.prompt) {
    if (!sid) throw new Error('no session');
    if (o.steer) setTimeout(sendSteer, 3000);
    log('→ prompt');
    const r = await peer.request('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: o.prompt }] }, 0);
    log('← prompt answered', short(r, 300));
    if (sentSteer) await Promise.race([sentSteer, new Promise((r2) => setTimeout(r2, 60000))]);
    log('text:', JSON.stringify(text.slice(-600)));
  }
} catch (e) {
  code = 1;
  log('error', e.code ?? '', String(e.message).slice(0, 300));
} finally {
  clearTimeout(limit);
  log('notifications:', [...notes].map(([k, n]) => `${k}×${n}`).join(', ') || 'none');
  peer.close();
  await Promise.race([peer.exited, new Promise((r) => setTimeout(r, 3000))]);
  cleanup();
  if (cut) console.log(`(${cut} more lines not shown; raise --lines)`);
}
process.exit(code);
