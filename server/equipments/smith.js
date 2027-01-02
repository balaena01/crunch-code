// The equipment forge, round 2: make a new MCP server from what the user wants to do.
//   design   the chosen model answers with JSON only (orchestrator/structured.js askJson): the equipment's
//            name, its tools (name, description, parameters as JSON schema, and the body of an async function
//            that does the work), the names of the values it needs (tokens…), and a few test calls. The model
//            writes no file and runs nothing (our loop gets no tools; a harness may only read).
//   assemble the app puts those function bodies into a fixed server skeleton (below): plain Node, no packages,
//            JSON-RPC 2.0 over stdio. The protocol part is ours; only the tools' work is the model's.
//   test     only when the user presses it: the file is written to DATA_DIR/forge/<id>/server.mjs, checked
//            with node --check, started without our secrets (values the user typed for this test only),
//            its tools listed and the test calls made, then stopped
//   fix      the failed results and the user's words go back to the model for a new design
//   install  the design becomes an equipment (command node, DATA_DIR/forge/<id>/server.mjs as its argument),
//            through the same parser as any other equipment; the design is kept next to it (spec.json). A test
//            writes its own file (forge/<id>/test/server.mjs), so testing a new design never changes the
//            installed equipment.
//   share    the equipment's share file carries the design (the tools' code), not this computer's path; on
//            import the app assembles the file again from it, and the confirmation shows the whole file
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { askJson } from '../orchestrator/structured.js';
import { DATA_DIR } from '../settings.js';
import { cleanEquipmentText, McpClient } from './mcp.js';
import { cleanManifest } from './index.js';

export const FORGE_DIR = path.join(DATA_DIR, 'forge');
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const TOOL = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
const MAX_CODE = 60 * 1024;

export const DESIGN_SCHEMA = {
  type: 'object',
  required: ['id', 'name', 'tools'],
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    description: { type: 'string' },
    env: { type: 'array', items: { type: 'string' } },
    tools: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      items: {
        type: 'object',
        required: ['name', 'description', 'inputSchema', 'code'],
        properties: { name: { type: 'string' }, description: { type: 'string' }, inputSchema: { type: 'object' }, readOnly: { type: 'boolean' }, code: { type: 'string' } },
      },
    },
    tests: { type: 'array', maxItems: 8, items: { type: 'object', required: ['tool'], properties: { tool: { type: 'string' }, args: { type: 'object' }, expect: { type: 'string' } } } },
    notes: { type: 'string' },
  },
};

const SYSTEM = [
  'You design a small MCP server (Model Context Protocol) for the user. You change no files and run no commands: you answer with one JSON object only.',
  '{"id": "kebab-case-id", "name": "Short name", "description": "one sentence", "env": ["TOKEN_NAME"], "tools": [{"name": "snake_case", "description": "what it does, for an AI that will call it", "inputSchema": {JSON schema of the arguments}, "readOnly": true, "code": "..."}], "tests": [{"tool": "name", "args": {...}, "expect": "text the answer contains"}], "notes": "..."}',
  'code is the BODY of `async (args, { env, request }) => { ... }` in plain modern JavaScript (Node 16+, ES modules). It must return a string, or an object (sent as JSON). Throw an Error to report a failure.',
  '- args: the tool arguments. env: an object with the values named in "env" (empty string when not set). request(method, url, { headers, body }) → Promise<{ status, headers, text, json }> makes a web request (body: an object is sent as JSON).',
  '- No import, no require, no packages, no child processes, no file system writes. Only plain JavaScript, args, env and request.',
  '- Every secret (a token, a key) is a name in "env" and read as env.NAME; never write a value into the code.',
  '- tests: one or two calls per tool with arguments that need no secret where possible; expect is a short piece of text the answer will contain (or leave it out).',
  '- Keep it small: up to 8 tools, short code. readOnly is true when the tool changes nothing.',
  '- description, notes: one or two short sentences, in the language the user wrote in. Names and code in English.',
].join('\n');

// the fixed server around the model's tool bodies: JSON-RPC 2.0, one message per line on stdio
const SKELETON_HEAD = `#!/usr/bin/env node
// __NAME__: an MCP server made in the Crunch Code forge (equipment forge, "make new").
// Plain Node, no packages: JSON-RPC 2.0 over stdio, one message per line. The protocol part is the forge's
// fixed skeleton; the tools' work (HANDLERS) was written by an AI from the user's request.
import http from 'node:http';
import https from 'node:https';

const env = Object.fromEntries(__ENV__.map((n) => [n, process.env[n] || '']));

// a web request for the tools → { status, headers, text, json }
function request(method, url, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const data = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const h = { 'User-Agent': 'crunch-forge', ...(data && typeof body !== 'string' ? { 'Content-Type': 'application/json' } : {}), ...(data ? { 'Content-Length': data.length } : {}), ...headers };
    const req = lib.request(u, { method: String(method || 'GET').toUpperCase(), headers: h, timeout: 20000 }, (res) => {
      res.on('error', (err) => finish(reject, err));
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        if (settled) return;
        text += c;
        if (text.length > 4 * 1024 * 1024) {
          const err = new Error('the answer is larger than 4 MB');
          finish(reject, err);
          req.destroy(err);
        }
      });
      res.on('end', () => {
        if (settled) return;
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        finish(resolve, { status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('timeout', () => {
      const err = new Error('no answer within 20 s');
      finish(reject, err);
      req.destroy(err);
    });
    req.on('error', (err) => finish(reject, err));
    req.end(data || undefined);
  });
}

const TOOLS = __TOOLS__;
`;

const SKELETON_TAIL = `
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
async function handle(msg) {
  const { id, method, params } = msg;
  if (id == null) return; // a notification
  if (method === 'initialize') return send({ id, result: { protocolVersion: (params && params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: __NAME_JSON__, version: '1' } } });
  if (method === 'ping') return send({ id, result: {} });
  if (method === 'tools/list') return send({ id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    const fn = HANDLERS[params && params.name];
    if (!fn) return send({ id, error: { code: -32602, message: 'unknown tool ' + (params && params.name) } });
    try {
      const out = await fn((params && params.arguments) || {}, { env, request });
      const text = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
      return send({ id, result: { content: [{ type: 'text', text: String(text == null ? '' : text) }] } });
    } catch (err) {
      return send({ id, result: { content: [{ type: 'text', text: String((err && err.message) || err) }], isError: true } });
    }
  }
  send({ id, error: { code: -32601, message: method + ' is not supported' } });
}
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const slug = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '') || 'forged';

// a design from the model (or sent back by the page) → a clean one, or throws err.forge.*
export function cleanSpec(spec) {
  const s = spec && typeof spec === 'object' ? spec : {};
  const id = ID.test(String(s.id || '')) ? String(s.id) : slug(s.id || s.name);
  const tools = [];
  for (const t of Array.isArray(s.tools) ? s.tools.slice(0, 8) : []) {
    if (!t || !TOOL.test(String(t.name || '')) || tools.some((x) => x.name === t.name)) continue;
    const code = String(t.code || '');
    if (!code.trim() || code.length > MAX_CODE) continue;
    tools.push({
      name: String(t.name),
      description: String(t.description || '').replace(/[\r\n]+/g, ' ').slice(0, 400),
      inputSchema: t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema) ? t.inputSchema : { type: 'object' },
      readOnly: t.readOnly === true,
      code,
    });
  }
  if (!tools.length) throw Object.assign(new Error('no tools'), { key: 'err.forge.noTools' });
  if (tools.reduce((n, t) => n + t.code.length, 0) > MAX_CODE) throw Object.assign(new Error('too big'), { key: 'err.forge.tooBig' });
  const env = [...new Set((Array.isArray(s.env) ? s.env : []).map((n) => String(n)).filter((n) => NAME.test(n)))].slice(0, 10);
  const tests = (Array.isArray(s.tests) ? s.tests : [])
    .filter((x) => x && tools.some((t) => t.name === x.tool))
    .slice(0, 8)
    .map((x) => ({ tool: String(x.tool), args: x.args && typeof x.args === 'object' && !Array.isArray(x.args) ? x.args : {}, ...(x.expect ? { expect: String(x.expect).slice(0, 200) } : {}) }));
  return {
    id,
    name: String(s.name || id).replace(/[\r\n]+/g, ' ').trim().slice(0, 40) || id,
    description: String(s.description || '').replace(/[\r\n]+/g, ' ').slice(0, 300),
    env,
    tools,
    tests,
    notes: String(s.notes || '').slice(0, 400),
  };
}

// the server file for a clean design
export function assemble(spec) {
  const defs = spec.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, ...(t.readOnly ? { annotations: { readOnlyHint: true } } : {}) }));
  const handlers = spec.tools.map((t) => `  ${JSON.stringify(t.name)}: async (args, { env, request }) => {\n${t.code.replace(/^/gm, '    ')}\n  },`).join('\n');
  return (
    SKELETON_HEAD.replace('__NAME__', spec.name.replace(/[^\w .-]/g, '')).replace('__ENV__', JSON.stringify(spec.env)).replace('__TOOLS__', JSON.stringify(defs, null, 2)) +
    `\n// the tools' work, written by an AI from the user's request\nconst HANDLERS = {\n${handlers}\n};\n` +
    SKELETON_TAIL.replace('__NAME_JSON__', JSON.stringify(spec.name))
  );
}

export const liveFile = (id) => path.join(FORGE_DIR, id, 'server.mjs');
const testFile = (id) => path.join(FORGE_DIR, id, 'test', 'server.mjs');
const specFile = (id) => path.join(FORGE_DIR, id, 'spec.json');

function writeServer(spec, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, assemble(spec));
  return file;
}

// the installed equipment's file and its design
export function writeForged(spec) {
  writeServer(spec, liveFile(spec.id));
  fs.writeFileSync(specFile(spec.id), JSON.stringify(spec, null, 2));
}

// a share file (Equipments.exportShare) of a forged equipment: the design goes in, this computer's path out
export function shareForged(share) {
  const m = share && share.mcp;
  if (!m || m.transport !== 'stdio' || m.command !== 'node' || m.args.length !== 1 || path.resolve(m.args[0]) !== path.resolve(liveFile(share.id))) return share;
  let spec;
  try {
    spec = cleanSpec({ ...JSON.parse(fs.readFileSync(specFile(share.id), 'utf8')), id: share.id });
  } catch {
    return share; // no design kept (made before designs were kept): shared as it is
  }
  return { ...share, mcp: { ...m, args: ['server.mjs'] }, forge: spec };
}

// an import that carries a design → { text: the manifest with this computer's file, spec, code } (or null when
// it carries none); a design that is not usable throws err.forge.*
export function unpackForged(text) {
  let j;
  try {
    j = JSON.parse(String(text || ''));
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || j.format !== 'crunch-equipment' || !j.forge || typeof j.forge !== 'object') return null;
  if (!ID.test(String(j.id || ''))) return null; // the manifest check reports the id
  let spec;
  try {
    spec = cleanSpec({ ...j.forge, id: j.id });
  } catch (e) {
    throw Object.assign(new Error(e.message), { status: 400, key: e.key || 'err.forge.noTools' });
  }
  const { forge, ...rest } = j;
  return { text: JSON.stringify({ ...rest, mcp: { command: 'node', args: [liveFile(spec.id)], env: spec.env } }), spec, code: assemble(spec) };
}

// node --check: does the file parse? → '' or the error
function syntaxCheck(file) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['--check', file], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (c) => (err += c));
    p.on('close', (code) => resolve(code === 0 ? '' : err.trim().split('\n').slice(0, 6).join('\n').replace(file, 'server.mjs')));
    p.on('error', (e) => resolve(String(e.message || e)));
  });
}

// want: what the user wants; previous + fix + results: a design to change. → { spec, code, notes } or { error }
export async function designEquipment({ want, previous = null, fix = '', results = null, model, harnesses, workspace, signal, lang = 'ja' }) {
  const w = String(want || '').trim().slice(0, 1000);
  if (!w && !previous) return { error: 'err.forge.want' };
  const prompt = [
    `What the user wants the equipment to do: ${w || '(see the current design)'}`,
    `Write description and notes in ${lang === 'en' ? 'English' : 'Japanese'}.`,
    ...(previous
      ? [
          '',
          'The current design (change it; keep what works):',
          JSON.stringify(previous).slice(0, 30000),
          ...(results ? ['', 'What happened when it was tested:', JSON.stringify(results).slice(0, 8000)] : []),
          ...(fix ? ['', `What the user wants changed: ${String(fix).slice(0, 1000)}`] : []),
        ]
      : []),
    '',
    'Answer with the JSON object only.',
  ].join('\n');
  const approve = async ({ tool } = {}) => (/^(WebSearch|WebFetch|Read|Grep|Glob|web_search)$/.test(String(tool || '')) ? 'allow' : 'deny');
  const r = await askJson({ deps: { harnesses }, model, effort: null, purpose: 'equip-forge', system: SYSTEM, prompt, schema: DESIGN_SCHEMA, signal, workspace, emit: () => {}, approve, mockInput: { want: w, fix }, replyLang: null });
  if (!r.value) return { error: 'err.forge.noAnswer', vars: { why: (r.errors || []).slice(0, 2).join('; ') || '?' } };
  let spec;
  try {
    spec = cleanSpec(r.value);
  } catch (e) {
    return { error: e.key || 'err.forge.noTools' };
  }
  return { spec, code: assemble(spec), model: model.label || model.ref || '' };
}

// write, check, start (no secrets: only the values typed for this test), list, call each test, stop
export async function testEquipment({ spec: raw, values = {} }) {
  const clean = (text) => cleanEquipmentText(text, values).slice(0, 2000);
  const spec = cleanSpec(raw);
  const file = writeServer(spec, testFile(spec.id));
  const syntax = await syntaxCheck(file);
  if (syntax) return { ok: false, stage: 'syntax', error: clean(syntax), results: [] };
  const env = {};
  for (const n of spec.env) if (typeof values[n] === 'string' && values[n]) env[n] = values[n].slice(0, 4096);
  const client = new McpClient({ command: 'node', args: [file], env, cwd: path.dirname(file), label: `forge-${spec.id}` });
  const results = [];
  try {
    await client.start({ timeout: 15000 });
    const tools = await client.listTools({ timeout: 15000 });
    const missing = spec.tools.filter((t) => !tools.some((x) => x.name === t.name)).map((t) => t.name);
    for (const tc of spec.tests) {
      let r;
      try {
        r = await client.callTool(tc.tool, tc.args, { timeout: 25000 });
      } catch (e) {
        r = { ok: false, output: String(e.message || e) };
      }
      const met = !tc.expect || String(r.output).toLowerCase().includes(tc.expect.toLowerCase());
      const args = JSON.parse(JSON.stringify(tc.args, (_, v) => typeof v === 'string' ? clean(v) : v));
      results.push({ tool: tc.tool, args, ok: r.ok && met, output: clean(r.output), ...(tc.expect ? { expect: clean(tc.expect), met } : {}) });
    }
    return { ok: !missing.length && results.every((x) => x.ok), stage: 'run', tools: tools.map((t) => t.name), missing, results };
  } catch (e) {
    return { ok: false, stage: 'start', error: clean([e.message || e, client.stderr].filter(Boolean).join('\n')), results };
  } finally {
    client.stop();
  }
}

// the design → an installed equipment (command node, the forge's file as its argument). The equipment is
// installed first, so an id that is taken (409) leaves the installed one's file as it was.
export function installEquipment({ spec: raw, equipments, replace = false }) {
  const spec = cleanSpec(raw);
  const manifest = cleanManifest({ id: spec.id, name: spec.name, icon: '🔨', color: '#ffb347', description: spec.description, mcp: { command: 'node', args: [liveFile(spec.id)], env: spec.env } });
  const ids = equipments.install(JSON.stringify({ ...manifest, files: {} }), { replace });
  writeForged(spec);
  return ids;
}
