// Streamable HTTP MCP endpoint for crunch-sh (`POST /api/sh/mcp`).
// Exposes strictly 3 tools (`run`, `run_batch`, `session`) with flat JSON schemas (0 anyOf/oneOf).
// Authenticated with a per-session 32-byte random Bearer token via server/mcp-serve.js.
import { serveMcp, rpcError } from '../mcp-serve.js';
import { runGuarded, runBatchGuarded, sessionGuarded } from './gate.js';

export const SH_MCP_TOOLS = [
  {
    name: 'run',
    description: 'Run one POSIX command through crunch-sh with Crunch Code guard checks, output cap, and scratch spill. Built-ins include rg, fd, grep, sed, jq, awk, and helpers: outline <file|dir> (multi-language symbol/heading/key map with --depth/--max-files/--ext/--glob), slice <file:start-end> (numbered line range), smart_digest [file|stdin] (JSON/MD/diff/log summary), and probe <localhost-url|host:port> (loopback-only HTTP/TCP check with --wait); pass --help for options. Built-in grep uses Rust ERE (escape group opener as \\( or use rg -F for literals), rg/grep exit 1 means 0 matches, and on Windows crunch-sh runs on the host, so use << \'PY\' or a script in $CRUNCH_SCRATCH with wsl -- bash -lc to avoid escaped quotes in f-strings (SyntaxError on Python < 3.12).',
    inputSchema: {
      type: 'object',
      properties: {
        cmd: { type: 'string', description: 'POSIX command line to execute.' },
        cwd: { type: 'string', description: 'Optional working directory (absolute or workspace-relative).' },
        timeout_ms: { type: 'integer', description: 'Timeout in milliseconds (1000..300000, default 60000).' },
        detach_on_timeout: { type: 'boolean', description: 'If true, promote a still-running external command to a background session on timeout instead of killing it, returning session_id and partial output.' },
        max_output_bytes: { type: 'integer', description: 'Preview bytes before spilling to CRUNCH_SCRATCH (256..60000, default 16384).' },
        compact: { type: 'boolean', description: 'Fold repeated lines and successful build/test progress in the preview.' },
      },
      required: ['cmd'],
    },
  },
  {
    name: 'run_batch',
    description: 'Run multiple POSIX commands in parallel or as a dependency DAG through crunch-sh after checking every command against Crunch Code guards. Set id and after/after_any to chain steps; downstream jobs receive $OUT_<id> (stdout, up to 32 KB) and $FILE_<id> (full stdout file path).',
    inputSchema: {
      type: 'object',
      properties: {
        jobs: {
          type: 'array',
          description: 'List of commands to run in parallel or DAG order (1..32 items).',
          items: {
            type: 'object',
            properties: {
              cmd: { type: 'string', description: 'POSIX command line to execute.' },
              id: { type: 'string', description: 'Optional DAG job ID ([A-Za-z0-9_-]+) exposing $OUT_<id> and $FILE_<id> to downstream jobs.' },
              after: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional job IDs that must succeed (exit 0) before this job runs.',
              },
              after_any: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional job IDs that must finish (any exit code) before this job runs.',
              },
              cwd: { type: 'string', description: 'Optional working directory for this command.' },
              timeout_ms: { type: 'integer', description: 'Optional per-job timeout in milliseconds.' },
              max_output_bytes: { type: 'integer', description: 'Optional per-job output cap in bytes (256..262144).' },
            },
            required: ['cmd'],
          },
        },
        cwd: { type: 'string', description: 'Default working directory for jobs that omit cwd.' },
        max_concurrency: { type: 'integer', description: 'Maximum parallel workers (1..8, default 4).' },
        fail_fast: { type: 'boolean', description: 'Cancel remaining jobs when any job exits non-zero.' },
        timeout_ms: { type: 'integer', description: 'Default per-job timeout in milliseconds (1000..300000, default 60000).' },
        batch_timeout_ms: { type: 'integer', description: 'Optional deadline for the entire batch including queued jobs (1000..900000 ms).' },
        max_output_bytes: { type: 'integer', description: 'Combined preview limit and default per-job limit in bytes (256..60000, default 8800).' },
        compact: { type: 'boolean', description: 'Fold repeated lines and passing tests. Dependency output is unchanged.' },
      },
      required: ['jobs'],
    },
  },
  {
    name: 'session',
    description: 'Manage persistent background process sessions (start, list, read, write, signal, kill) inside crunch-sh.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'list', 'read', 'write', 'signal', 'kill'], description: 'Session action.' },
        session_id: { type: 'string', description: 'Session ID returned by start or run(detach_on_timeout) (required for read, write, signal, kill).' },
        direct: { type: 'boolean', description: 'For start, require one executable with POSIX-quoted arguments and reject shell fallback.' },
        cmd: { type: 'string', description: 'Command to start (required for action="start").' },
        cwd: { type: 'string', description: 'Optional working directory for action="start".' },
        input: { type: 'string', description: 'Text to write to stdin for action="write".' },
        eof: { type: 'boolean', description: 'Optional: for action="write", close stdin after writing input to send EOF.' },
        signal: { type: 'string', enum: ['SIGINT', 'SIGTERM', 'SIGKILL'], description: 'Optional: signal to send for action="signal" (default "SIGINT").' },
        wait_for: { type: 'string', description: 'Optional regex or "port:<N>" readiness condition to wait for (default 30s, max 120s).' },
        timeout_ms: { type: 'integer', description: 'Wait timeout in milliseconds (default 30000 for wait_for, max 120000).' },
        tail_lines: { type: 'integer', description: 'Optional: for action="read", return only the last N lines.' },
        peek: { type: 'boolean', description: 'Read without consuming the log, including lines excluded by grep or tail_lines.' },
        cursor: { type: 'integer', description: 'Read non-destructively from a previous next_cursor. Unavailable bytes are reported.' },
        max_bytes: { type: 'integer', description: 'Read a page of 4..1048576 UTF-8 bytes before filtering, without consuming the log.' },
        grep: { type: 'string', description: 'Optional: for action="read", filter output lines matching this regex.' },
      },
      required: ['action'],
    },
  },
];

// Function-calling definition for Crunch Code's own API loop (server/agent.js) for parallel run_batch.
export const RUN_BATCH_TOOL_DEF = {
  type: 'function',
  function: {
    name: 'run_batch',
    description: 'Run multiple POSIX shell commands in parallel or as a dependency DAG (id, after, after_any, $OUT_<id>, $FILE_<id>) through crunch-sh. Each command is checked individually against prohibitions and approvals before any command executes.',
    parameters: SH_MCP_TOOLS[1].inputSchema,
  },
};

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });

export function shMcpRoute(req, res, { tokens, client, ownedSessions, metrics, onPush }) {
  return serveMcp(req, res, {
    find: (t) => tokens.find(t),
    answer: async (msg, ctx) => {
      if (!msg || typeof msg !== 'object') return rpcError(null, -32600, 'invalid request');
      const notify = msg.id === undefined;
      if (msg.method === 'notifications/initialized' || (notify && String(msg.method || '').startsWith('notifications/'))) return null;
      if (msg.method === 'initialize') {
        return ok(msg.id, {
          protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'crunch-sh', version: '0.1.0' },
        });
      }
      if (msg.method === 'ping') return ok(msg.id, {});
      if (msg.method === 'tools/list') return ok(msg.id, { tools: SH_MCP_TOOLS });
      if (msg.method === 'tools/call') {
        const name = msg.params && msg.params.name;
        const args = (msg.params && msg.params.arguments) || {};
        const execCtx = { ...ctx, client, ownedSessions, metrics, preview: true, onPush: ctx.onPush || onPush || null };
        let r;
        if (name === 'run') r = await runGuarded(execCtx, args);
        else if (name === 'run_batch') r = await runBatchGuarded(execCtx, args);
        else if (name === 'session') r = await sessionGuarded(execCtx, args);
        else return rpcError(msg.id, -32602, `unknown tool: ${name}`);

        return ok(msg.id, {
          content: [{ type: 'text', text: String(r.output || '') }],
          isError: !r.ok,
        });
      }
      return rpcError(msg.id, -32601, `unknown method: ${msg.method}`);
    },
  });
}
