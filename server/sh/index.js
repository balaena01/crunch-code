// Host coordinator for crunch-sh: owns the shared resident CrunchShClient,
// per-session MCP bearer tokens, owned background sessions, and HTTP MCP route.
import { Tokens } from '../mcp-serve.js';
import { CrunchShClient, resolveBinary, isCrunchShAvailable, getSharedShClient, closeSharedShClient } from './client.js';
import { shMcpRoute, SH_MCP_TOOLS, RUN_BATCH_TOOL_DEF } from './mcp.js';
import { runGuarded, runBatchGuarded, sessionGuarded, formatRunOutput } from './gate.js';
import { inspectToParsed, canUseInspectDirectly, buildCommandDetails } from './adapter.js';
import { buildPolicy, buildCommandEnv } from './policy.js';
import { shKit, SH_MCP_SERVER, SH_MCP_CODEX_SERVER, SH_MCP_TOKEN_ENV, isShMcpServer, isShMcpTool } from './kit.js';
import { resolveShBinary, shBinaryStatus, sourceHash, readRelease, verifyFetched, fetchShBinary, sha256, PLATFORM, LOCAL_BIN } from './release.js';
import { ShMetrics, sharedShMetrics, getShMetrics, resetShMetrics } from './metrics.js';

export class ShHost {
  constructor({ client = null, mcpUrl = null, metrics = null, onPush = null } = {}) {
    this.client = client || getSharedShClient();
    this.mcpUrl = mcpUrl;
    this.tokens = new Tokens();
    this.ownedSessions = new Map();
    this.metrics = metrics || sharedShMetrics;
    this.onPush = typeof onPush === 'function' ? onPush : null;
  }

  getMetrics() {
    return this.metrics.snapshot({ activeSessions: this.ownedSessions.size });
  }

  isAvailable() {
    return this.client.isAvailable();
  }

  // Bind a live session/turn context to a 32-byte random Bearer token for POST /api/sh/mcp.
  issue(owner, ctx) {
    const token = this.tokens.issue(owner, ctx);
    return {
      token,
      url: this.mcpUrl,
      revoke: () => this.revokeToken(token, ctx && ctx.turnId),
    };
  }

  revokeToken(token, turnId = null) {
    this.tokens.revokeToken(token);
    if (turnId) this.cancelTurn(turnId);
  }

  revokeOwner(owner, turnId = null) {
    this.tokens.revoke(owner);
    if (turnId) this.cancelTurn(turnId);
  }

  cancelTurn(turnId) {
    if (!turnId) return;
    for (const [sid, info] of this.ownedSessions) {
      if (info.turnId === turnId) this.ownedSessions.delete(sid);
    }
    this.client.cancel({ turn_id: turnId }).catch(() => {});
  }

  route(req, res) {
    return shMcpRoute(req, res, {
      tokens: this.tokens,
      client: this.client,
      ownedSessions: this.ownedSessions,
      metrics: this.metrics,
      onPush: this.onPush,
    });
  }

  stop() {
    this.tokens.list.length = 0;
    this.ownedSessions.clear();
    this.client.close();
  }
}

export {
  CrunchShClient,
  resolveBinary,
  isCrunchShAvailable,
  getSharedShClient,
  closeSharedShClient,
  SH_MCP_TOOLS,
  RUN_BATCH_TOOL_DEF,
  runGuarded,
  runBatchGuarded,
  sessionGuarded,
  formatRunOutput,
  inspectToParsed,
  canUseInspectDirectly,
  buildCommandDetails,
  buildPolicy,
  buildCommandEnv,
  shKit,
  SH_MCP_SERVER,
  SH_MCP_CODEX_SERVER,
  SH_MCP_TOKEN_ENV,
  isShMcpServer,
  isShMcpTool,
  resolveShBinary,
  shBinaryStatus,
  sourceHash,
  readRelease,
  verifyFetched,
  fetchShBinary,
  sha256,
  PLATFORM,
  LOCAL_BIN,
  ShMetrics,
  sharedShMetrics,
  getShMetrics,
  resetShMetrics,
};
