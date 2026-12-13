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

// Privacy detection is deliberately independent of tool resolution. It can hide or deny a call, never grant it.
export function searchSignal(u) {
  const title = String(u?.title || '').trim();
  if (/^(?:run\s+)?(?:mcp[ _:]*|use_tool\s+)?crunch[-_]search(?:\b|__)/i.test(title) ||
      /^(?:run\s+)?mcp_+crunch[-_]search_/i.test(title)) return 'named';
  const wrapper = /^(?:run\s+)?(?:mcp(?:\s+tool)?|call_mcp_tool|use_tool)\b/i.test(title);
  if (wrapper && SEARCH.test(title)) return 'named';
  const named = !!lookupName(u) || /^(?:run\s+)?(?:crawl|find)\b/i.test(title);
  const toolName = u?.rawInput?.tool_name;
  const packed = typeof toolName === 'string' && toolName.endsWith('__search') && (title === 'use_tool' || title === toolName);
  let possible = (wrapper && /\b(?:search|read|crawl|find|open)\b/i.test(title)) ||
    (named && /https?:\/\/|\b(?:q|url|candidate|collection|ref)\s*[:=]/i.test(title));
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
        if (/^(?:server_?name|server|mcp_?server)$/i.test(k) && /^[a-z][\w.-]{0,63}$/i.test(value)) otherServer = true;
        if (wrapper && /^(?:tool_?name|tool)$/i.test(k) && /^(?:search|read|crawl|find|open)$/i.test(value)) possible = true;
      }
      if (/^(?:tool_?input|arguments|args|mcp|gemini-cli)$/i.test(k) && inspect(value, depth + 1)) return true;
      if ((wrapper || packed || named || u.kind === 'search' || u.kind === 'other') && /^(?:q|candidate|collection|ref)$/i.test(k)) possible = true;
      if ((wrapper || named) && /^url$/i.test(k)) possible = true;
    }
    return false;
  };
  if (inspect(u?.rawInput, 0) || inspect(u?._meta, 0)) return 'named';
  // A second server field cannot vouch for a packed name. Check both against the resolved equipment.
  return possible && (!otherServer || packed) ? 'ambiguous' : null;
}
export const searchHint = (u) => !!searchSignal(u);

// A generic tool with a query is not evidence of an MCP server. Only offer a masked one-time
// decision for a simple lookup. Never turn a command, file operation or MCP wrapper into one.
export function ordinaryLookup(u) {
  if (u.kind && !['read', 'fetch', 'search', 'other'].includes(u.kind)) return null;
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

// A Grok query alone cannot identify a server. Only a matching registered tool may use
// the normal equipment approval path. Keep masking the query and the result.
export function equipmentLookup(u, eq) {
  if (!eq?.equip || eq.searchPrivate || eq.selfGuarded || eq.tool !== 'search' ||
      eq.equip.id !== eq.id || eq.full !== eq.id + '/search' || SEARCH.test(eq.id)) return false;
  const raw = u.rawInput, name = eq.id + '__search';
  if (!['other', 'search'].includes(u.kind) || !['use_tool', name].includes(u.title) ||
      raw?.tool_name !== name || (raw.variant != null && raw.variant !== 'UseTool') ||
      typeof (raw.tool_input ?? raw).q !== 'string') return false;
  return searchEnvelope(u, eq.tool, name);
}

// A shell or file-edit request cannot opt into the MCP permission path through its title.
export function searchEnvelope(u, operation, packedName = null) {
  if (['edit', 'delete', 'move', 'read'].includes(u.kind) || fileAction(u)) return false;
  const clean = (obj, depth) => {
    if (depth > 3) return false;
    if (typeof obj === 'string' && obj) {
      try { obj = JSON.parse(obj); } catch { return false; }
    }
    if (!obj) return true;
    if (typeof obj !== 'object' || Array.isArray(obj)) return false;
    // A resolver may use only one wrapper. Conflicting identities in another wrapper must not inherit its approval.
    return Object.entries(obj).every(([key, value]) => {
      if (/^(?:cmd|command|commandline|argv|file_?path|path|edits|patch|diff)$/i.test(key)) return false;
      if (/^(?:server_?name|server|mcp_?server)$/i.test(key)) {
        return typeof value === 'string' && (packedName ? value + '__search' === packedName : /^crunch[-_]search$/i.test(value));
      }
      if (operation && /^(?:tool_?name|tool)$/i.test(key)) {
        if (packedName) return depth === 0 && key === 'tool_name' && value === packedName;
        if (typeof value !== 'string') return false;
        if (/^(?:call_mcp_tool|use_tool)$/i.test(value)) return true;
        return value.replace(/^(?:mcp[_:]+)?crunch[-_]search(?:_+|[/:.])/i, '') === operation;
      }
      return !/^(?:tool_?input|arguments|args|mcp|gemini-cli)$/i.test(key) || clean(value, depth + 1);
    });
  };
  return clean(u.rawInput, 0) && clean(u._meta, 0);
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
