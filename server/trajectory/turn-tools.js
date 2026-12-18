// Agent Trace Recorder — the tool definitions a turn really had (OpenAI function format).
//  - our own loop: the standard tools + the ones that turn adds (server/agent.js runAgentTurn builds its list the same way)
//  - a harness (Claude Code, Codex, ACP CLIs): the Crunch Code MCP servers connected for that turn
//    (crunch = GameMaster or Swarm tools, crunch-sh, crunch-mouse, crunch-search), named like Claude Code shows them:
//    mcp__<server>__<tool>. The harness's own built-in tools (Bash, Read, …) are not ours and are not listed.
//    Equipment (user-installed MCP servers) is not listed either: its tools are only known by asking the server.
// Only static definitions are read (name, description, JSON Schema). No token, URL, header, environment variable or
// path of the user is read here; the masker still runs over the whole trace later (collector.js).
import { TOOL_DEFS, EQUIP_TOOL_DEFS } from '../tools.js';
import { RULE_TOOL_DEFS } from '../prompt.js';
import { SKILL_TOOL_DEFS, listing as skillListing } from '../skills/index.js';
import { RUN_BATCH_TOOL_DEF, SH_MCP_TOOLS, isCrunchShAvailable } from '../sh/index.js';
import { CU_MCP_TOOLS } from '../computer-use-mcp.js';
import { MCP_TOOLS as GM_MCP_TOOLS } from '../gm/tools.js';
import { MCP_TOOLS as SWARM_MCP_TOOLS } from '../swarm/mcp.js';
import { TOOLS as SEARCH_MCP_TOOLS } from '../search/tools.js';
import { askUserTool } from '../questions.js';

export const MAX_TRACE_TOOLS = 200;
export const MAX_SCHEMA_CHARS = 20000;

const EMPTY_SCHEMA = { type: 'object', properties: {} };

// one definition (OpenAI { type: 'function', function } or MCP { name, description, inputSchema }) → OpenAI function
export function toFunctionDef(def, namePrefix = '') {
  if (!def || typeof def !== 'object') return null;
  const fn = def.function && typeof def.function === 'object' ? def.function : def;
  const base = typeof fn.name === 'string' ? fn.name.trim() : '';
  if (!base) return null;
  let parameters = fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : fn.inputSchema && typeof fn.inputSchema === 'object' ? fn.inputSchema : EMPTY_SCHEMA;
  let json = '';
  try {
    json = JSON.stringify(parameters);
  } catch {
    json = '';
  }
  // a schema that cannot be written, or is huge, is replaced by an open object (the name and description stay)
  if (!json || json.length > MAX_SCHEMA_CHARS) parameters = EMPTY_SCHEMA;
  else parameters = JSON.parse(json);
  return {
    type: 'function',
    function: {
      name: namePrefix + base,
      description: typeof fn.description === 'string' ? fn.description : '',
      parameters,
    },
  };
}

// lists → one list, the first definition of a name wins, at most MAX_TRACE_TOOLS
export function mergeToolDefs(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const def of list) {
      if (out.length >= MAX_TRACE_TOOLS) return out;
      const d = def && def.type === 'function' && def.function && typeof def.function.name === 'string' && def.function.parameters ? def : toFunctionDef(def);
      if (!d || seen.has(d.function.name)) continue;
      seen.add(d.function.name);
      out.push(d);
    }
  }
  return out;
}

const mcp = (server, tools) => (Array.isArray(tools) ? tools : []).map((t) => toFunctionDef(t, `mcp__${server}__`)).filter(Boolean);

// extraTools: [{ def, run }] or defs; the list our loop gets from the session (GameMaster, search, Swarm, …)
const extraDefs = (extraTools) => (Array.isArray(extraTools) ? extraTools.map((x) => (x && x.def) || x).filter(Boolean) : []);

// What runAgentTurn (server/agent.js) gives the model, from the same pieces and the same conditions.
// config: { workspace, extraTools, ask, equipKit, swarmTools: { commandDef, runCommand } | null, crunchSh }
export function ownLoopToolDefs({ workspace = '', extraTools = null, ask = null, equipKit = null, swarmTools = null, crunchSh = true, skills = true } = {}) {
  try {
    const st = swarmTools && typeof swarmTools === 'object' ? swarmTools : {};
    let skillDefs = [];
    try {
      skillDefs = workspace && skills !== false && skillListing(workspace) ? SKILL_TOOL_DEFS : [];
    } catch {
      skillDefs = [];
    }
    const baseDefs = st.commandDef ? TOOL_DEFS.map((d) => (d.function.name === 'run_command' ? st.commandDef : d)) : TOOL_DEFS;
    const shOn = !st.runCommand && crunchSh !== false && isCrunchShAvailable();
    const asked = typeof ask === 'function' ? [askUserTool(ask).def] : [];
    return mergeToolDefs(
      baseDefs,
      shOn ? [RUN_BATCH_TOOL_DEF] : [],
      RULE_TOOL_DEFS,
      equipKit ? EQUIP_TOOL_DEFS : [],
      skillDefs,
      extraDefs(extraTools),
      asked,
    );
  } catch {
    return mergeToolDefs(extraDefs(extraTools));
  }
}

// The Crunch Code MCP tools of one harness turn, from the server ids of its final kit (kit.ids).
// swarm: the "crunch" server is a Swarm agent's (swarm_board …), otherwise GameMaster's.
export function harnessToolDefs({ ids = [], swarm = false } = {}) {
  try {
    const has = new Set((Array.isArray(ids) ? ids : []).map(String));
    return mergeToolDefs(
      has.has('crunch') ? mcp('crunch', swarm ? SWARM_MCP_TOOLS : GM_MCP_TOOLS) : [],
      has.has('crunch-sh') ? mcp('crunch-sh', SH_MCP_TOOLS) : [],
      has.has('crunch-mouse') ? mcp('crunch-mouse', CU_MCP_TOOLS) : [],
      has.has('crunch-search') ? mcp('crunch-search', SEARCH_MCP_TOOLS) : [],
    );
  } catch {
    return [];
  }
}
