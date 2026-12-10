// Policy and environment builders for crunch-sh requests.
// Keeps Crunch Code's off-limits, key files, write fences, and secret stripping aligned with server/tools.js.
import path from 'node:path';
import { OFF_LIMITS, OFF_LIMITS_EXCEPT, safeEnv } from '../tools.js';
import { KEY_FILES } from '../keyfiles.js';

const TOKEN_KEY = /^CRUNCH_.*_TOKEN$/i;

function resolvePathClean(p) {
  let s = String(p || '');
  if (process.platform === 'win32') {
    if (/^\\\\\?\\unc\\/i.test(s)) s = `\\\\${s.slice(8)}`;
    else if (/^\/\/\?\/unc\//i.test(s)) s = `//${s.slice(8)}`;
    else if (s.startsWith('\\\\?\\') || s.startsWith('//?/')) s = s.slice(4);
  }
  return path.resolve(s);
}

// readOnly: the session is in READ (server/approvals.js lets only commands that read inside its folders through): the
// binary gets an empty write fence, which refuses every write and removal (shell/crates/crunch-sh/src/policy.rs
// is_within_write_fence: Some([]) → false), so a command misjudged as reading still writes nothing
export function buildPolicy({ workspace, scratch = null, roots = [], writeFence = null, allowKeys = false, readOnly = false } = {}) {
  const ws = resolvePathClean(workspace || '.');
  const extraRoots = [...new Set([scratch, ...(Array.isArray(roots) ? roots : [])].filter(Boolean).map((p) => resolvePathClean(p)))];
  const fence = readOnly ? [] : Array.isArray(writeFence) && writeFence.length ? writeFence.map((p) => resolvePathClean(p)) : null;
  return {
    workspace: ws,
    extra_roots: extraRoots,
    off_limits: OFF_LIMITS.map((p) => resolvePathClean(p)),
    off_limits_except: OFF_LIMITS_EXCEPT.map((p) => resolvePathClean(p)),
    key_files: KEY_FILES.slice(),
    write_fence: fence,
    allow_keys: readOnly ? false : !!allowKeys,
  };
}

// Build a clean environment map for commands executed inside crunch-sh.
// Never exposes API keys, bearer tokens, or CRUNCH_SH_TOKEN to child commands.
export function buildCommandEnv({ scratch = null, extraEnv = null } = {}) {
  const env = safeEnv();
  if (extraEnv && typeof extraEnv === 'object') {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v == null || TOKEN_KEY.test(k)) continue;
      env[k] = String(v);
    }
  }
  if (scratch) env.CRUNCH_SCRATCH = path.resolve(String(scratch));
  for (const k of Object.keys(env)) {
    if (TOKEN_KEY.test(k)) delete env[k];
  }
  return env;
}
