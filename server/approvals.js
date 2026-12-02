// Approval registry: mutating tools wait here until the browser answers.
// A request resolves with 'allow' | 'always' | 'deny'. Aborting the turn denies.
// Requests are scoped per session: ids are namespaced ("<session>:<tool call id>") because two
// sessions can produce the same tool-call id, and "always" only covers the session it was
// granted in. The session keeps its "always" list in its own file (sessions.js: onAlwaysChange, restoreAlways), so
// it stays across server restarts and goes with the session.
//
// Prohibitions come first (server/prohibitions.js, server/prohibit-match.js). A request whose operation
// (details.op) matches one waits for the user on the warning (web/js/hazard.js), whatever the permission mode,
// an ALWAYS or CRUNCH_AUTO_APPROVE says; an ALWAYS answer counts once and is never recorded. Only READ decides
// by itself: it refuses writes and commands anyway, so it refuses them without the warning. The warning's
// answers: 'allow' (this once), 'deny' (stop; the AI is told which prohibition), or the prohibition edited
// (recheckProhibited: an operation that no longer matches goes through, one that still does is shown again).
// check (checkProhibited) runs the prohibitions alone: our own loop's read tools and Claude Code's PreToolUse
// hook ask it before a tool that would not otherwise ask.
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
//   without heads (details.headsWhy: $( ), a redirection into a file, a variable, a process stop…) never
//   rides on "always".
//   any other tool  the tool itself (write_file, use_equipment:github/create_issue…)
// An ALWAYS answer also lets through the requests of the same session that were already waiting and that the
// list now covers (passCovered); high-risk ones, the data folder and prohibitions still wait one by one.

import path from 'node:path';
import { envOf } from './env.js';
import { reviseSavedHead } from './tools.js';
import { checkOperation, changeTexts, lineDiff, LIMITS } from './prohibitions.js';
import { skillsHomeWrite, markSkillsHome } from './skills/guard.js';

export const PERMISSION_MODES = ['read', 'ask', 'edit', 'full'];
const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'merge_worktree']);
const COMMAND_TOOLS = new Set(['run_command']);
const ORDER = ['read', 'ask', 'edit', 'full'];

// the narrower of a session mode and a profile ceiling (inherit | read | ask | edit)
export function narrow(mode, cap) {
  if (!cap || cap === 'inherit' || !ORDER.includes(cap)) return mode;
  return ORDER.indexOf(cap) < ORDER.indexOf(mode) ? cap : mode;
}

const pending = new Map(); // key -> { resolve, tool, scope, cap, risk?, warning? }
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
// a saved list back into memory (at start): each entry checked, its key rebuilt from the tool and the head.
// A command's head is read again with today's rules (tools.js reviseSavedHead): heads that today's rules would
// not give are dropped (for d, do ls, mkdir -p $S/, taskkill //…), a value left out today is left out
// (timeout 300 node x.js → timeout node x.js). → true when the list changed (the caller saves it)
export function restoreAlways(scope, entries) {
  const map = new Map();
  let changed = false;
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e.tool !== 'string' || !e.tool || e.tool.length > 200) continue;
    let head = typeof e.head === 'string' && e.head && e.head.length <= 1000 ? e.head : null;
    if (COMMAND_TOOLS.has(e.tool)) {
      if (!head) continue; // a command entry is always a head
      const revised = reviseSavedHead(head);
      if (revised !== head) changed = true;
      if (!revised) continue;
      head = revised;
    }
    const entry = head ? { key: headKey(e.tool, head), tool: e.tool, head, ...(e.ro === true ? { ro: true } : {}) } : { key: e.tool, tool: e.tool };
    if (map.has(entry.key)) changed = true;
    map.set(entry.key, entry);
  }
  if (map.size) always.set(scope, map);
  else always.delete(scope);
  return changed;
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

// ── prohibitions ────────────────────────────────────────────────────────
// the session's work folder for a scope (sessions.js sets it): its repository keeps the prohibitions
let workspaceOf = () => null;
export function setWorkspaceOf(fn) {
  workspaceOf = typeof fn === 'function' ? fn : () => null;
}

// ── fences ──────────────────────────────────────────────────────────────
// a scope whose file writes may land only in some folders (a skill session: its scratch folder, where its draft
// is; server/skills/smith.js). fenceOf(scope) → { dirs: [absolute folders], why: 'skill' } or null; sessions.js sets
// it. A file write anywhere else is refused whatever the mode, an ALWAYS or CRUNCH_AUTO_APPROVE says, and the AI is
// told where it may write. Commands are not fenced: they ask as the mode says.
let fenceOf = () => null;
export function setFenceOf(fn) {
  fenceOf = typeof fn === 'function' ? fn : () => null;
}
const inDir = (dir, p) => {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
// → { reason, paths } when a write leaves the fence, else null
export function fenceRefusal(scope, details) {
  const op = details && details.op;
  if (!op || op.kind !== 'write') return null;
  let fence = null;
  try {
    fence = fenceOf(scope);
  } catch {
    fence = null;
  }
  if (!fence || !Array.isArray(fence.dirs) || !fence.dirs.length) return null;
  const out = (op.paths || []).map((p) => path.resolve(op.cwd || '.', String(p))).filter((p) => !fence.dirs.some((d) => inDir(d, p)));
  if (!out.length) return null;
  const where = fence.dirs.map((d) => `"${d}"`).join(', ');
  return { paths: out, reason: `Crunch Code refused this write: this session makes a skill, and it may write files only in ${where} (the draft is there). Nothing is written in the repository before the user installs the skill. Write the draft there instead.` };
}
function refuseFenced({ id, tool, emit, details, scope, onBlocked, fenced }) {
  const key = scope ? `${scope}:${id}` : String(id);
  if (onBlocked) onBlocked(fenced.reason, { tool, target: details.target || fenced.paths[0] });
  emit({ type: 'approval.auto', id: key, tool, reason: 'fence:skill', decision: 'deny', ...publicOf(details) });
  return Promise.resolve('deny');
}

// details without the operation (it can hold a whole file) and the AI's reason: what an event carries
const publicOf = (details) => {
  const { op, why, ...rest } = details || {}; // eslint-disable-line no-unused-vars
  return rest;
};

function guardOf(scope, details) {
  const op = details && details.op;
  if (!op) return null;
  const ws = workspaceOf(scope);
  if (!ws) return null;
  try {
    return checkOperation(ws, op);
  } catch (err) {
    console.warn(`  ! prohibitions: could not check an operation: ${String((err && err.message) || err).slice(0, 200)}`);
    return null;
  }
}

// what the AI is told when a prohibition stopped its action
export function blockedReason(hits) {
  const list = (hits || []).map((h) => `"${String(h.text).replace(/\s*\n\s*/g, ' ')}"`).join(', ');
  return `Crunch Code stopped this action: it matches the prohibition ${list} (.crunch-code/prohibitions.json). Do not try another way to do the same thing. Tell the user what you wanted to do and why.`;
}

// what the warning shows (approval.request's prohibited)
function warningOf(guard, details, scope) {
  const op = details.op || {};
  const builtin = guard.hits.some((h) => h.builtin);
  let diff = null;
  let proposal = null;
  if (builtin && op.kind === 'write') {
    const t = changeTexts(op);
    if (t && t.after != null) diff = lineDiff(t.before, t.after);
    else if (t && t.edits) diff = t.edits.map((e) => [...String(e.old ?? '').split('\n').map((l) => `- ${l}`), ...String(e.new ?? '').split('\n').map((l) => `+ ${l}`)].join('\n')).join('\n…\n');
    else if (op.change && op.change.type === 'diff') diff = String(op.change.text || '');
    // a change to the prohibitions file whose new text can be read: the user may edit it and save their version
    if (guard.hits.some((h) => h.id === 'builtin:prohibitions') && t && t.after != null && t.after.length <= LIMITS.file) {
      try {
        JSON.parse(t.after);
        proposal = t.after;
      } catch {
        proposal = null;
      }
    }
  }
  return {
    hits: guard.hits.map(({ item, ...h }) => h), // eslint-disable-line no-unused-vars
    items: guard.hits.filter((h) => !h.builtin && h.item).map((h) => h.item),
    builtin,
    kind: op.kind || null,
    diff: diff ? diff.slice(0, 16000) : null,
    proposal,
    why: details.why ? String(details.why).slice(0, 600) : null,
    error: guard.error || null,
    scope,
  };
}

// wait for the warning → 'allow' | 'deny'
function waitWarning({ key, id, tool, emit, signal, details, guard, scope, cap, onBlocked }) {
  return new Promise((resolve) => {
    const entry = { resolve, tool, scope, cap, warning: true, details, emit, hits: guard.hits, root: guard.root, how: null, reason: null };
    pending.set(key, entry);
    emit({ type: 'approval.request', id: key, tool, noAlways: true, ...publicOf(details), prohibited: warningOf(guard, details, scope) });
    const onAbort = () => {
      if (pending.delete(key)) resolve('deny');
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  }).then((answer) => {
    const entry = { how: null, reason: null, hits: guard.hits, ...(lastWarning.get(key) || {}) };
    lastWarning.delete(key);
    const decision = answer === 'deny' ? 'deny' : 'allow';
    if (decision === 'deny' && onBlocked) onBlocked(entry.reason || blockedReason(entry.hits), { tool, target: details.target || '' });
    emit({ type: 'approval.resolved', id: key, tool, decision, prohibited: entry.how || (decision === 'deny' ? 'stopped' : 'once') });
    return decision;
  });
}
// how a warning ended (fixed, userApplied) and the words for the AI, kept until its promise settles
const lastWarning = new Map();

// the prohibitions alone → null (nothing matches) | 'allow' | 'deny'
export function checkProhibited({ id, tool, emit, signal, details = {}, scope = '', mode = 'ask', cap = null, autoReason = null, onBlocked = null }) {
  details = details || {};
  const fenced = fenceRefusal(scope, details);
  if (fenced) return refuseFenced({ id, tool, emit, details, scope, onBlocked, fenced });
  const guard = guardOf(scope, details);
  if (!guard || !guard.hits.length) {
    // the home skills: a tool that would not otherwise ask (Claude Code's hook sees a command its settings allow)
    // still asks, on the usual BOSS (server/skills/guard.js); 'always' counts as this once
    const home = details.sensitive ? null : skillsHomeWrite(details.op);
    if (!home) return Promise.resolve(null);
    return requestApproval({ id, tool, emit, signal, details: markSkillsHome(details, home), scope, mode, noAlways: true, cap, autoReason, onBlocked }).then((d) => (d === 'deny' ? 'deny' : 'allow'));
  }
  const key = scope ? `${scope}:${id}` : String(id);
  const eff = narrow(mode, cap);
  if (eff === 'read' && details.op.kind !== 'read') {
    if (onBlocked) onBlocked(blockedReason(guard.hits), { tool, target: details.target || '' });
    emit({ type: 'approval.auto', id: key, tool, reason: autoReason || `mode:${eff}`, mode: eff, decision: 'deny', ...publicOf(details), prohibited: { hits: guard.hits.map(({ item, ...h }) => h) } }); // eslint-disable-line no-unused-vars
    return Promise.resolve('deny');
  }
  return waitWarning({ key, id, tool, emit, signal, details, guard, scope, cap, onBlocked });
}

// autoReason: what an automatic decision is shown as (default `mode:<mode>`), e.g. 'task:read'
// A high-risk request (details.risk === 'high': rm -rf, git push --force, a path outside the
// folder…) never rides on an earlier "always" and never records one: it asks every time,
// unless the session's mode decides it (FULL lets it through, READ refuses it).
// onBlocked(reason): told the words for the AI when a prohibition stopped the request
export function requestApproval({ id, tool, emit, signal, details = {}, scope = '', mode = 'ask', noAlways = false, cap = null, autoReason = null, onBlocked = null }) {
  details = details || {};
  const fenced = fenceRefusal(scope, details);
  if (fenced) return refuseFenced({ id, tool, emit, details, scope, onBlocked, fenced });
  const guard = guardOf(scope, details);
  if (guard && guard.hits.length) return checkProhibited({ id, tool, emit, signal, details, scope, mode, cap, autoReason, onBlocked });
  // a write, a removal or a rename in the home skills (server/skills/guard.js): asked whatever the mode, no ALWAYS
  const home = details.sensitive ? null : skillsHomeWrite(details.op);
  if (home) details = markSkillsHome(details, home);
  if (details.risk === 'high') noAlways = true;
  const entries = entriesFor(tool, details);
  if (!entries) noAlways = true; // a command whose heads are unknown: asked every time
  const key = scope ? `${scope}:${id}` : String(id);
  const eff = narrow(mode, cap);
  const pub = publicOf(details);
  // details.sensitive: it touches the app's own data folder (saved keys): READ refuses, every other mode asks
  const byMode = details && details.sensitive ? (eff === 'read' ? 'deny' : null) : modeDecision(eff, tool);
  if (byMode) {
    emit({ type: 'approval.auto', id: key, tool, reason: autoReason || `mode:${eff}`, mode: eff, decision: byMode, ...pub });
    return Promise.resolve(byMode);
  }
  const trusted = always.get(scope);
  const covered = !noAlways && !!trusted && entries.every((e) => trusted.has(e.key));
  if ((autoApprove && details.risk !== 'high' && !details.sensitive) || covered) {
    const decision = noAlways ? 'allow' : 'always';
    emit({ type: 'approval.auto', id: key, tool, reason: autoApprove ? 'CRUNCH_AUTO_APPROVE' : 'always', decision, ...pub });
    return Promise.resolve(decision);
  }
  // waiting.entries: what would let it through by "always" later (null: it never rides on "always")
  let waiting = null;
  return new Promise((resolve) => {
    waiting = { resolve, tool, scope, cap, risk: details.risk || 'medium', entries: noAlways ? null : entries, passedBy: null };
    pending.set(key, waiting);
    emit({ type: 'approval.request', id: key, tool, ...(noAlways ? { noAlways: true } : {}), ...pub });
    const onAbort = () => {
      if (pending.delete(key)) resolve('deny');
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  }).then((answer) => {
    const decision = noAlways && answer === 'always' ? 'allow' : answer;
    if (decision === 'always' && !waiting.passedBy) {
      if (!always.has(scope)) always.set(scope, new Map());
      for (const e of entries) always.get(scope).set(e.key, e);
      alwaysChanged(scope);
      passCovered(scope, key);
    }
    emit({ type: 'approval.resolved', id: key, tool, decision, ...(waiting.passedBy ? { passedBy: waiting.passedBy } : {}) });
    return decision;
  });
}

// An ALWAYS answer (on the request `by`) also lets through the requests of the same session that were already
// waiting and that the session's list now covers. A high-risk request, one that touches the data folder, and a
// prohibition's warning never ride on "always" (their entries are null, or they are warnings): each still waits
// for its own answer. → how many went through
function passCovered(scope, by) {
  const trusted = always.get(scope);
  if (!trusted) return 0;
  let n = 0;
  for (const [key, p] of [...pending]) {
    if (key === by || p.scope !== scope || p.warning || !p.entries || p.risk === 'high') continue;
    if (!p.entries.every((e) => trusted.has(e.key))) continue;
    pending.delete(key);
    p.passedBy = by;
    p.resolve('always');
    n++;
  }
  return n;
}

// extra (a warning only): { how: 'userApplied', reason } — how it ended and the words for the AI
export function answerApproval(id, decision, extra = null) {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  if (p.warning) {
    // a warning takes this once or stop: never "always"
    const d = decision === 'deny' ? 'deny' : decision === 'allow' || decision === 'always' ? 'allow' : 'deny';
    if (extra) lastWarning.set(id, { how: extra.how || null, reason: extra.reason || null, hits: p.hits });
    p.resolve(d);
    return true;
  }
  p.resolve(['allow', 'always', 'deny'].includes(decision) ? decision : 'deny');
  return true;
}

// An answer from the card of another session or from the BOSS QUEUE (web/js/xboss.js; POST /api/approval with
// from: 'card'). The card offers allow and deny only: never ALWAYS (its scope is read on the BOSS itself). A
// high-risk request (the BOSS asks for a hold there) and a prohibition's warning (its words, its hold) are
// answered on their own screen, so a card's answer to them is refused. → null when the answer may be taken,
// else { status, error }
export function cardRefusal(id, decision) {
  const p = pending.get(id);
  if (!p) return { status: 404, error: 'no pending approval with that id' };
  if (decision !== 'allow' && decision !== 'deny') return { status: 400, error: 'a card answers allow or deny only' };
  if (p.warning) return { status: 403, error: 'a prohibition warning is answered on its own screen' };
  if (p.risk === 'high') return { status: 403, error: 'a high-risk request is answered on its own screen' };
  return null;
}

// a waiting warning (for the edit-and-save of the AI's proposal): { scope, tool } or null
export function warningOfPending(id) {
  const p = pending.get(id);
  return p && p.warning ? { scope: p.scope, tool: p.tool, root: p.root, op: p.details.op || null } : null;
}

// the prohibitions changed (root: the repository whose list changed; null = every one): each waiting warning
// is checked again. One that no longer matches goes through (the user saw it whole and held the button); one
// that still matches is shown again with its new matches. → { passed, again }
export function recheckProhibited(root = null) {
  let passed = 0;
  let again = 0;
  for (const [key, p] of [...pending]) {
    if (!p.warning || (root && p.root !== root)) continue;
    const guard = guardOf(p.scope, p.details);
    if (!guard || !guard.hits.length) {
      pending.delete(key);
      lastWarning.set(key, { how: 'fixed', reason: null, hits: p.hits });
      p.resolve('allow');
      passed++;
      continue;
    }
    p.hits = guard.hits;
    p.root = guard.root;
    p.emit({ type: 'approval.request', id: key, tool: p.tool, noAlways: true, again: true, ...publicOf(p.details), prohibited: warningOf(guard, p.details, p.scope) });
    again++;
  }
  return { passed, again };
}

// the session's mode changed: requests that the new mode decides by itself are answered now
// (switching to FULL while a boss waits lets it through; READ turns it away). A warning waits for the user
// whatever the mode; only READ turns away its writes and commands.
export function applyMode(scope, mode) {
  let n = 0;
  for (const [key, p] of pending) {
    if (p.scope !== scope) continue;
    if (p.warning) {
      if (narrow(mode, p.cap) !== 'read' || !p.details.op || p.details.op.kind === 'read') continue;
      pending.delete(key);
      p.resolve('deny');
      n++;
      continue;
    }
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
