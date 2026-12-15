// Wrap at the harness boundary, before session events and the optional trace collector.
// Signal names and outcomes are safe. CLI titles, previews and tool payloads are untrusted.
import messages from '../../web/js/locales/extensions.js';

const SEARCH = /(?:^|\bmcp_{1,2}|\b)crunch[-_]search(?:-[a-f0-9]{24})?(?:_{1,2}|[/:. "'\]]|$)/i;
const SEARCH_TOOL = /^(?:mcp__)?crunch[-_]search(?:__|[/:.])(search|read|crawl|find|open)$/i;
// Redaction must still work when the resolver itself is missing or throws.
export const searchKitActive = (kit) => !!kit?.ids?.includes('crunch-search');
export const searchMcpName = (name) => /^mcp__crunch[-_]search(?:[-_][a-f0-9]{24})?__/i.test(name);

// Provenance can disqualify the configured HTTP server, never identify it on its own.
// Older CLI permission messages omit this field, so the alias must remain unpredictable per turn.
export function searchOriginMatches(name, message) {
  const alias = /^mcp__(crunch-search-[a-f0-9]{24})__/.exec(name)?.[1];
  if (!alias) return false;
  for (const key of ['mcp_server', 'mcpServer']) {
    if (!Object.hasOwn(message, key)) continue;
    const source = message[key];
    if (source?.name !== alias || source.source !== 'dynamic' || source.built_in || source.builtIn) return false;
  }
  return true;
}

const lookupName = (u) => {
  const title = String(u?.title || '').trim();
  if (!title) return u?.kind === 'fetch' ? 'open' : ['search', 'read'].includes(u?.kind) ? u.kind : null;
  return /^(?:run\s+)?(read|open|search)\b/i.exec(title)?.[1].toLowerCase();
};
const fileAction = (u) => !!u.locations?.length ||
  (u.content && (!Array.isArray(u.content) || u.content.some((c) => c?.type === 'diff')));
const LOOKUP_KEY = /^(?:q|query|url|candidate|collection|ref)$/i;
// This lookup may only supply a path. Do not treat every ACP file path as a search.
const FILE_LOOKUP = /^(?:run\s+)?(?:mcp\s+tool\s+|mcp_[\w-]+_|[\w-]+__)?get_file_contents(?:\(|$)/i;
const SERVER_KEY = /^(?:server_?name|server|mcp_?server)$/i;
const WRAPPER_KEY = /^(?:tool_?input|arguments|args|mcp|gemini-cli)$/i;

// Privacy detection is deliberately independent of tool resolution. It can hide or deny a call, never grant it.
export function searchSignal(u) {
  const title = String(u?.title || '').trim();
  if (/^(?:run\s+)?(?:mcp[ _:]*|use_tool\s+)?crunch[-_]search(?:\b|__)/i.test(title) ||
      /^(?:run\s+)?mcp_+crunch[-_]search_/i.test(title)) return 'named';
  const wrapper = /^(?:run\s+)?(?:mcp(?:\s+tool)?|call_mcp_tool|use_tool)\b/i.test(title);
  if (wrapper && SEARCH.test(title)) return 'named';
  const named = !!lookupName(u) || /^(?:run\s+)?(?:crawl|find)\b/i.test(title);
  const toolName = u?.rawInput?.tool_name;
  const packed = typeof toolName === 'string' && toolName.includes('__');
  const qualified = packed || /^(?:run\s+)?mcp[_:]|^[\w.-]+(?:\(|__)/i.test(title) ||
    !!(u?._meta?.mcp || u?._meta?.['gemini-cli']?.mcp);
  const inTitle = /https?:\/\/|\b(?:q|query|url|candidate|collection|ref)\s*[:=]/i.test(title);
  let equipmentArgs = (qualified && inTitle) || ((wrapper || qualified) && FILE_LOOKUP.test(title));
  let possible = (wrapper && /\b(?:search|read|crawl|find|open)\b/i.test(title)) ||
    (named && inTitle);
  let otherServer = false;
  const inspect = (obj, depth) => {
    if (depth > 3 || !obj) return false;
    if (typeof obj === 'string') {
      try { obj = JSON.parse(obj); } catch { return SEARCH.test(obj) || ((wrapper || named) && /"(?:q|url|candidate|collection|ref)"/i.test(obj)); }
    }
    if (!obj || typeof obj !== 'object') return false;
    for (const [k, value] of Object.entries(obj)) {
      if (typeof value === 'string') {
        if (/^(?:server_?name|server|tool_?name|tool|name|mcp_?server)$/i.test(k) && SEARCH.test(value)) return true;
        if (/^(?:tool_?name|tool)$/i.test(k) && FILE_LOOKUP.test(value)) equipmentArgs = true;
        if (SERVER_KEY.test(k) && /^[a-z][\w.-]{0,63}$/i.test(value)) otherServer = true;
        if (wrapper && /^(?:tool_?name|tool)$/i.test(k) && /^(?:search|read|crawl|find|open)$/i.test(value)) possible = true;
      }
      if (WRAPPER_KEY.test(k) && inspect(value, depth + 1)) return true;
      if ((qualified || (wrapper && depth > 0)) && LOOKUP_KEY.test(k)) equipmentArgs = true;
      if ((wrapper || packed || named || u.kind === 'search' || u.kind === 'other') && /^(?:q|candidate|collection|ref)$/i.test(k)) possible = true;
      if ((wrapper || named) && /^url$/i.test(k)) possible = true;
    }
    return false;
  };
  if (SEARCH.test(u?.name) || inspect(u?.rawInput, 0) || inspect(u?.args, 0) || inspect(u?._meta, 0)) return 'named';
  // A server field alone cannot vouch for a wrapper. Resolve it before offering a masked decision.
  return equipmentArgs || (possible && (!otherServer || packed)) ? 'ambiguous' : null;
}
export const searchHint = (u) => !!searchSignal(u);

// A generic tool with a query is not evidence of an MCP server. Only offer a masked one-time
// decision for a simple lookup. Never turn a command, file operation or MCP wrapper into one.
export function ordinaryLookup(u) {
  if (u.kind && !['read', 'fetch', 'search', 'other'].includes(u.kind)) return null;
  if (u._meta?.mcp || u._meta?.['gemini-cli']?.mcp || (u.name && !/^(?:read|open|search)$/i.test(u.name))) return null;
  const tool = lookupName(u);
  if (!tool || fileAction(u)) return null;
  let raw = u.rawInput;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  const keys = Object.keys(raw || {});
  if (!keys.some((k) => /^(?:q|url)$/i.test(k) && typeof raw[k] === 'string') ||
      !keys.every((k) => /^(?:q|url|limit|lang|query|offset)$/i.test(k) && ['string', 'number'].includes(typeof raw[k]))) return null;
  return tool;
}

// ACP approval previews are plain text shared by all tabs. Do not copy the CLI's title or arguments.
export function lookupDetails(tool) {
  const preview = ['ja', 'en'].map((lang) => messages[lang]['ext.search.unknownCall']).join('\n');
  return { target: 'ACP · ' + tool, preview, risk: 'high', sensitive: true };
}

// A query can trigger masking. Only the exact equipment resolved for this turn
// can use its approval path, with a matching title and no conflicting wrapper.
export function equipmentLookup(u, eq, pending = false) {
  if (!eq?.equip || eq.searchPrivate || eq.selfGuarded || eq.equip.id !== eq.id ||
      !/^[a-z0-9][a-z0-9-]{0,31}$/.test(eq.id) || !/^[\w.-]{1,64}$/.test(eq.tool) ||
      eq.full !== eq.id + '/' + eq.tool || SEARCH.test(eq.id)) return false;
  const raw = u.rawInput, name = eq.id + '__' + eq.tool;
  const title = String(u.title || '').trim().replace(/^run\s+/i, '');
  const lazy = title === 'call_mcp_tool' || title === 'MCP Tool ' + eq.tool;
  if (!['other', 'search', 'fetch'].includes(u.kind) && !(lazy && u.kind === 'execute')) return false;
  if (u.name && ![name, eq.tool, lazy ? 'call_mcp_tool' : 'use_tool', 'mcp_' + eq.id.replace(/-/g, '_') + '_' + eq.tool].includes(u.name)) return false;
  if (title === 'use_tool' || title === name) {
    return raw?.tool_name === name &&
      Object.entries(raw.tool_input ?? raw).some(([k, v]) =>
        typeof v === 'string' && (LOOKUP_KEY.test(k) || (eq.tool === 'get_file_contents' && k === 'path'))) &&
      searchEnvelope(u, eq.tool, { server: eq.id, packed: name });
  }
  const eager = [eq.id, eq.id.replace(/-/g, '_')].some((id) => title === 'mcp_' + id + '_' + eq.tool);
  // Gemini's pending call only has the title. The permission must supply the matching metadata.
  const gemini = (title === eq.tool || title.startsWith(eq.tool + '(')) &&
    (!!u._meta?.['gemini-cli']?.mcp || (pending && u.status === 'pending'));
  if (!lazy && !eager && !gemini) return false;
  return searchEnvelope(u, eq.tool, { server: eq.id, requireServer: !eager && !pending, direct: eager || gemini });
}

// A shell or file-edit request cannot opt into the MCP permission path through its title.
export function searchEnvelope(u, operation, { server, packed, requireServer, direct } = {}) {
  if (['edit', 'delete', 'move', 'read'].includes(u.kind) || fileAction(u)) return false;
  const title = String(u.title || '').trim().replace(/^run\s+/i, '');
  const titledTool = /^mcp\s+tool\s+([\w.-]+)$/i.exec(title);
  if (operation && titledTool && titledTool[1] !== operation) return false;
  if (operation && !server) {
    const matches = (s) => s.replace(/^(?:mcp[_:]+)?crunch[-_]search(?:_+|[/:.])/i, '') === operation;
    if (u.name && !/^(?:call_mcp_tool|use_tool)$/i.test(u.name) && !matches(String(u.name))) return false;
    if (/^(?:mcp[_:]|[\w.-]+__)/i.test(title) && !matches(title)) return false;
  }
  let sawServer = false;
  const clean = (obj, depth, args = false) => {
    if (depth > 3) return false;
    if (typeof obj === 'string' && obj) {
      try { obj = JSON.parse(obj); } catch { return false; }
    }
    if (!obj) return true;
    if (typeof obj !== 'object' || Array.isArray(obj)) return false;
    // A resolver may use only one wrapper. Conflicting identities in another wrapper must not inherit its approval.
    return Object.entries(obj).every(([key, value]) => {
      // This path is a remote repository argument. A path on the ACP call itself is still a file action.
      if (key === 'path' && server && operation === 'get_file_contents' && typeof value === 'string') {
        return packed ? obj === u.rawInput.tool_input : args;
      }
      if (/^(?:cmd|command|commandline|argv|file_?path|path|edits|patch|diff)$/i.test(key)) return false;
      if (SERVER_KEY.test(key)) {
        sawServer = true;
        return typeof value === 'string' && (server ? value === server || (!packed && value === server.replace(/-/g, '_')) : /^crunch[-_]search$/i.test(value));
      }
      if (server && /^variant$/i.test(key)) return depth === 0 && key === 'variant' && value === 'UseTool';
      if (operation && /^(?:tool_?name|tool|name)$/i.test(key)) {
        if (packed) return depth === 0 && key === 'tool_name' && value === packed;
        if (typeof value !== 'string') return false;
        if (/^(?:call_mcp_tool|use_tool)$/i.test(value)) return true;
        if (server) return value === operation;
        return value.replace(/^(?:mcp[_:]+)?crunch[-_]search(?:_+|[/:.])/i, '') === operation;
      }
      return !WRAPPER_KEY.test(key) || clean(value, depth + 1, /^arguments$/i.test(key));
    });
  };
  // Antigravity also repeats the MCP envelope in args on permission requests.
  return clean(u.rawInput, 0, direct) && clean(u.args, 0, direct) && clean(u._meta, 0) && (!requireServer || sawServer);
}

export function searchEvents(kit, emit) {
  if (!searchKitActive(kit)) return emit;
  const calls = new Set();
  return (event) => {
    if (event.type === 'tool.call' && (SEARCH.test(event.name) || searchMcpName(event.name) ||
        (/^(?:use_tool|call_mcp_tool|mcp|other|unknown)$/i.test(event.name) && SEARCH.test(event.args)))) {
      calls.add(event.id);
      const op = SEARCH_TOOL.exec(event.name)?.[1] || 'tool';
      return emit({ type: 'tool.call', id: event.id, name: 'crunch-search/' + op, args: '{}' });
    }
    if (event.type === 'tool.result' && calls.delete(event.id)) {
      return emit({ type: 'tool.result', id: event.id, ok: event.ok, summary: event.ok ? 'done' : 'failed', output: '' });
    }
    return emit(event);
  };
}
