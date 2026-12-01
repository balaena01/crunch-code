// Approval registry: mutating tools wait here until the browser answers.
// A request resolves with 'allow' | 'always' | 'deny'. Aborting the turn denies.
// Requests are scoped per session: ids are namespaced ("<session>:<tool call id>") because two
// sessions can produce the same tool-call id, and "always" only covers the session it was
// granted in. The session keeps its "always" list in its own file (sessions.js: onAlwaysChange, restoreAlways), so
// it stays across server restarts and goes with the session.
//
// Permission modes (per session), read when a request arrives:
//   read  everything that writes or runs is refused automatically (AUTO DODGE)
//   ask   every request waits for the user (BOSS ENCOUNTER) — the default
//   edit  file edits go through automatically; commands still ask
//   full  everything goes through automatically (AUTO PARRY)
//
// The orchestrator's merge (merge_worktree, the MERGE TITAN) follows the same modes: read refuses
// it, ask shows the BOSS, edit and full let it through. It never offers "always" (noAlways).
// A worker profile can narrow the mode (cap): applyMode then never widens past the cap.
//
// What "always" covers:
//   a command (run_command: our own tool, Claude Code's Bash / PowerShell, Codex and the ACP CLIs'
//   commands)  only commands with the same head (tools.js commandHeads: the program and its first
//   argument, a path cut after its last /; options, a program in front like timeout, and git's options are
//   followed further, see there). details.heads lists a command's heads, one per part of a
//   line joined with && || ; | &; it goes through by "always" only when every head is allowed. A command
//   without heads (details.headsWhy: $( ), a redirection into a file…) never rides on "always".
//   any other tool  the tool itself (write_file, use_equipment:github/create_issue…)

import { envOf } from './env.js';

export const PERMISSION_MODES = ['read', 'ask', 'edit', 'full'];
const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'merge_worktree']);
const COMMAND_TOOLS = new Set(['run_command']);
const ORDER = ['read', 'ask', 'edit', 'full'];

// the narrower of a session mode and a profile ceiling (inherit | read | ask | edit)
export function narrow(mode, cap) {
  if (!cap || cap === 'inherit' || !ORDER.includes(cap)) return mode;
  return ORDER.indexOf(cap) < ORDER.indexOf(mode) ? cap : mode;
}

const pending = new Map(); // key -> { resolve, tool, scope, cap }
// scope -> Map(entry key -> { key, tool, head? }); entry key = the tool, or "run_command:<head>" for a command
const always = new Map();
const autoApprove = envOf('AUTO_APPROVE') === '1'; // CRUNCH_AUTO_APPROVE
const headKey = (tool, head) => `${tool}:${head}`;
// told when a scope's "always" list changes (sessions.js saves it with the session)
let alwaysListener = null;
export function onAlwaysChange(fn) {
  alwaysListener = typeof fn === 'function' ? fn : null;
}
const alwaysChanged = (scope) => {
  try {
    if (alwaysListener) alwaysListener(scope);
  } catch {
    // saving is never worth a failed approval
  }
};
// a saved list back into memory (at start): each entry checked, its key rebuilt from the tool and the head
export function restoreAlways(scope, entries) {
  const map = new Map();
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e.tool !== 'string' || !e.tool || e.tool.length > 200) continue;
    const head = typeof e.head === 'string' && e.head && e.head.length <= 1000 ? e.head : null;
    if (COMMAND_TOOLS.has(e.tool) && !head) continue; // a command entry is always a head
    const entry = head ? { key: headKey(e.tool, head), tool: e.tool, head, ...(e.ro === true ? { ro: true } : {}) } : { key: e.tool, tool: e.tool };
    map.set(entry.key, entry);
  }
  if (map.size) always.set(scope, map);
  else always.delete(scope);
}
// what "always" would record for this request: entries, or null when it records nothing
function entriesFor(tool, details) {
  if (!COMMAND_TOOLS.has(tool)) return [{ key: tool, tool }];
  const heads = details && Array.isArray(details.heads) ? details.heads.filter((h) => typeof h === 'string' && h) : [];
  // ro: the head of a read-only command (shown as such; the head alone decides what matches)
  const ro = new Set(Array.isArray(details.headsReadOnly) ? details.headsReadOnly : []);
  return heads.length ? heads.map((head) => ({ key: headKey(tool, head), tool, head, ...(ro.has(head) ? { ro: true } : {}) })) : null;
}

// what a mode decides on its own for this tool, or null when the user has to answer
export function modeDecision(mode, tool) {
  if (mode === 'read') return 'deny';
  if (mode === 'full') return 'allow';
  if (mode === 'edit' && EDIT_TOOLS.has(tool)) return 'allow';
  return null;
}

// autoReason: what an automatic decision is shown as (default `mode:<mode>`), e.g. 'task:read'
// A high-risk request (details.risk === 'high': rm -rf, git push --force, a path outside the
// folder…) never rides on an earlier "always" and never records one: it asks every time,
// unless the session's mode decides it (FULL lets it through, READ refuses it).
export function requestApproval({ id, tool, emit, signal, details = {}, scope = '', mode = 'ask', noAlways = false, cap = null, autoReason = null }) {
  details = details || {};
  if (details.risk === 'high') noAlways = true;
  const entries = entriesFor(tool, details);
  if (!entries) noAlways = true; // a command whose heads are unknown: asked every time
  const key = scope ? `${scope}:${id}` : String(id);
  const eff = narrow(mode, cap);
  // details.sensitive: it touches the app's own data folder (saved keys): READ refuses, every other mode asks
  const byMode = details && details.sensitive ? (eff === 'read' ? 'deny' : null) : modeDecision(eff, tool);
  if (byMode) {
    emit({ type: 'approval.auto', id: key, tool, reason: autoReason || `mode:${eff}`, mode: eff, decision: byMode, ...details });
    return Promise.resolve(byMode);
  }
  const trusted = always.get(scope);
  const covered = !noAlways && !!trusted && entries.every((e) => trusted.has(e.key));
  if ((autoApprove && details.risk !== 'high' && !details.sensitive) || covered) {
    const decision = noAlways ? 'allow' : 'always';
    emit({ type: 'approval.auto', id: key, tool, reason: autoApprove ? 'CRUNCH_AUTO_APPROVE' : 'always', decision, ...details });
    return Promise.resolve(decision);
  }
  return new Promise((resolve) => {
    pending.set(key, { resolve, tool, scope, cap });
    emit({ type: 'approval.request', id: key, tool, ...(noAlways ? { noAlways: true } : {}), ...details });
    const onAbort = () => {
      if (pending.delete(key)) resolve('deny');
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  }).then((answer) => {
    const decision = noAlways && answer === 'always' ? 'allow' : answer;
    if (decision === 'always') {
      if (!always.has(scope)) always.set(scope, new Map());
      for (const e of entries) always.get(scope).set(e.key, e);
      alwaysChanged(scope);
    }
    emit({ type: 'approval.resolved', id: key, tool, decision });
    return decision;
  });
}

export function answerApproval(id, decision) {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  p.resolve(['allow', 'always', 'deny'].includes(decision) ? decision : 'deny');
  return true;
}

// the session's mode changed: requests that the new mode decides by itself are answered now
// (switching to FULL while a boss waits lets it through; READ turns it away)
export function applyMode(scope, mode) {
  let n = 0;
  for (const [key, p] of pending) {
    if (p.scope !== scope) continue;
    const d = modeDecision(narrow(mode, p.cap), p.tool);
    if (!d) continue;
    pending.delete(key);
    p.resolve(d);
    n++;
  }
  return n;
}

// always: [{ key, tool, head? }] — a command's entry carries its head; revokeAlways takes the key
export function approvalState(scope = '') {
  let n = 0;
  for (const p of pending.values()) if (p.scope === scope) n++;
  return { pending: n, always: [...(always.get(scope) || new Map()).values()].map((e) => ({ ...e })), autoApprove };
}

export function revokeAlways(scope, key) {
  const set = always.get(scope);
  const gone = !!(set && set.delete(key));
  if (gone) alwaysChanged(scope);
  return gone;
}

export function forgetScope(scope) {
  always.delete(scope);
}
