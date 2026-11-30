// The equipment forge, round 1: install an existing MCP server by naming it. The model of the session that
// asks (or the default model) looks up the official server and writes its MCP config as JSON
// (orchestrator/structured.js askJson, so it works with our loop, Claude Code, Codex and the mock).
// The answer is only a proposal:
//   - every value the model wrote (env values, header values) is dropped: only the names stay, as ${NAME}
//     in headers and empty env values the user fills in on the equipment card
//   - each proposal must pass the same parser as a pasted config (index.js parseImport)
//   - it then goes through the same preview (the command it runs, the URL it connects to) and is installed
//     only when the user confirms
// What the model can read depends on its kind: our own loop gets no tools here (it writes from what it
// remembers); a harness may read (Claude Code: WebSearch, WebFetch, Read, Grep, Glob) and every other approval
// it asks for is refused, so it writes nothing and runs nothing.
import { askJson } from '../orchestrator/structured.js';
import { parseImport } from './index.js';

export const FIND_SCHEMA = {
  type: 'object',
  required: ['servers'],
  properties: {
    servers: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        required: ['name', 'config', 'source'],
        properties: { name: { type: 'string' }, description: { type: 'string' }, config: { type: 'object' }, source: { type: 'string' }, notes: { type: 'string' } },
      },
    },
    notes: { type: 'string' },
  },
};

const SYSTEM = [
  'You find MCP servers (Model Context Protocol) for the user and write their config. You change no files and run no commands.',
  'Answer with one JSON object only: {"servers": [{"name", "description", "config", "source", "notes"}], "notes"}.',
  '- config is one server in the "mcpServers" format: {"command": "...", "args": [...], "env": {"NAME": ""}} for a server that runs on this computer, or {"type": "http", "url": "https://...", "headers": {"Authorization": "Bearer ${TOKEN_NAME}"}} for a hosted one.',
  '- Prefer the official server from the vendor of the service, or from the modelcontextprotocol organisation. Up to 3 servers, the best first.',
  '- Never make up a package name, a command or a URL. If you are not sure one exists, leave it out and say so in notes.',
  '- Write no secret values: every env value is "", every header value names a variable as ${NAME}.',
  '- When the server has a read-only mode (a flag or a URL), use it and say so in notes.',
  '- source is the URL of the page that documents this config (the README or the vendor docs).',
  '- description and notes: one or two short sentences each, in the language the user wrote in.',
].join('\n');

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

// only the parts of a config we install, with every value the model wrote taken out
export function cleanProposal(config) {
  const c = config && typeof config === 'object' ? config : {};
  if (c.url || c.type === 'http' || c.type === 'streamable-http' || c.type === 'sse') {
    const headers = {};
    for (const [k, v] of Object.entries(c.headers && typeof c.headers === 'object' ? c.headers : {})) {
      if (typeof v !== 'string') continue;
      // keep the shape ("Bearer ${X}"); a value written out becomes a variable to fill in
      const named = v.match(/\$\{[A-Za-z_][A-Za-z0-9_]*\}/);
      headers[k] = named ? v : /^authorization$/i.test(k) ? 'Bearer ${TOKEN}' : `\${HEADER_${String(k).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}}`;
    }
    return { type: c.type === 'sse' ? 'sse' : 'http', url: String(c.url || ''), ...(Object.keys(headers).length ? { headers } : {}) };
  }
  const env = {};
  for (const k of Object.keys(c.env && typeof c.env === 'object' ? c.env : {})) if (NAME_RE.test(k)) env[k] = '';
  return { command: String(c.command || ''), args: Array.isArray(c.args) ? c.args.filter((a) => typeof a === 'string') : [], ...(Object.keys(env).length ? { env } : {}) };
}

const safeLink = (u) => {
  try {
    const x = new URL(String(u || ''));
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : '';
  } catch {
    return '';
  }
};

// query: what the user named; model: a resolved model; → { proposals: [{ name, description, source, notes,
// text } | { name, error, vars }], notes } or { error }
export async function findEquipment({ query, model, harnesses, workspace, signal, lang = 'ja' }) {
  const q = String(query || '').trim().slice(0, 200);
  if (!q) return { error: 'err.forge.query' };
  const prompt = [
    `The user wants an MCP server for: ${q}`,
    `Write description and notes in ${lang === 'en' ? 'English' : 'Japanese'}.`,
    'Answer with the JSON object only.',
  ].join('\n');
  // reading is all it may do: a harness asking for anything else is refused
  const approve = async ({ tool } = {}) => (/^(WebSearch|WebFetch|Read|Grep|Glob|web_search)$/.test(String(tool || '')) ? 'allow' : 'deny');
  const r = await askJson({ deps: { harnesses }, model, effort: null, purpose: 'equip-find', system: SYSTEM, prompt, schema: FIND_SCHEMA, signal, workspace, emit: () => {}, approve, mockInput: { query: q }, replyLang: null });
  if (!r.value) return { error: 'err.forge.noAnswer', vars: { why: (r.errors || []).slice(0, 2).join('; ') || '?' } };
  const proposals = r.value.servers.slice(0, 3).map((s) => {
    const name = String(s.name || 'mcp').replace(/[\r\n]/g, ' ').trim().slice(0, 40) || 'mcp';
    const text = JSON.stringify({ mcpServers: { [name]: cleanProposal(s.config) } }, null, 2);
    const base = { name, description: String(s.description || '').slice(0, 300), source: safeLink(s.source), notes: String(s.notes || '').slice(0, 400) };
    try {
      parseImport(text);
      return { ...base, text };
    } catch (e) {
      return { ...base, error: e.key || String(e.message || e).slice(0, 200), vars: e.vars || {} };
    }
  });
  return { proposals, notes: String(r.value.notes || '').slice(0, 400), model: model.label || model.ref || '' };
}
