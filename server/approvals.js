// Approval registry: mutating tools wait here until the browser answers.
// A request resolves with 'allow' | 'always' | 'deny'. Aborting the turn denies.
// Requests are scoped per session: ids are namespaced ("<session>:<tool call id>") because two
// sessions can produce the same tool-call id, and "always" only covers the session it was
// granted in (and only until the server restarts).
//
// Permission modes (per session, like dsh's Permissions selector), read when a request arrives:
//   read  everything that writes or runs is refused automatically (AUTO DODGE)
//   ask   every request waits for the user (BOSS ENCOUNTER) — the default
//   edit  file edits go through automatically; commands still ask
//   full  everything goes through automatically (AUTO PARRY)
//
// The orchestrator's merge (merge_worktree, the MERGE TITAN) follows the same modes: read refuses
// it, ask shows the BOSS, edit and full let it through. It never offers "always" (noAlways).
// A worker profile can narrow the mode (cap): applyMode then never widens past the cap.

import { envOf } from './env.js';

export const PERMISSION_MODES = ['read', 'ask', 'edit', 'full'];
const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'merge_worktree']);
const ORDER = ['read', 'ask', 'edit', 'full'];

// the narrower of a session mode and a profile ceiling (inherit | read | ask | edit)
export function narrow(mode, cap) {
  if (!cap || cap === 'inherit' || !ORDER.includes(cap)) return mode;
  return ORDER.indexOf(cap) < ORDER.indexOf(mode) ? cap : mode;
}

const pending = new Map(); // key -> { resolve, tool, scope, cap }
const always = new Map(); // scope -> Set(tool)
const autoApprove = envOf('AUTO_APPROVE') === '1'; // CRUNCH_AUTO_APPROVE (or the old ADHD_AUTO_APPROVE)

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
  if (details && details.risk === 'high') noAlways = true;
  const key = scope ? `${scope}:${id}` : String(id);
  const eff = narrow(mode, cap);
  // details.sensitive: it touches the app's own data folder (saved keys): READ refuses, every other mode asks
  const byMode = details && details.sensitive ? (eff === 'read' ? 'deny' : null) : modeDecision(eff, tool);
  if (byMode) {
    emit({ type: 'approval.auto', id: key, tool, reason: autoReason || `mode:${eff}`, mode: eff, decision: byMode, ...details });
    return Promise.resolve(byMode);
  }
  const trusted = always.get(scope);
  if ((autoApprove && details.risk !== 'high' && !details.sensitive) || (!noAlways && trusted && trusted.has(tool))) {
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
      if (!always.has(scope)) always.set(scope, new Set());
      always.get(scope).add(tool);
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

export function approvalState(scope = '') {
  let n = 0;
  for (const p of pending.values()) if (p.scope === scope) n++;
  return { pending: n, always: [...(always.get(scope) || [])], autoApprove };
}

export function revokeAlways(scope, tool) {
  const set = always.get(scope);
  return !!(set && set.delete(tool));
}

export function forgetScope(scope) {
  always.delete(scope);
}
