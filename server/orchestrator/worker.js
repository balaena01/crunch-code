// One worker dispatch: a child turn of the injected runner (runTurn in server/index.js) with its
// own model, folder (worktree), permission, emit and approve.
// Worker events never reach the session stream as they are. They are folded:
//   turn.start           → workflow.update running
//   tool.call            → a throttled note "✦ name arg"
//   thinking / text      → a token estimate, a throttled workflow.update {tokens}
//   usage                → added to the dispatch totals (one usage event with `worker` at the end)
//   notice               → forwarded, prefixed with the worker label
//   error                → a note + d.error, never forwarded
//   turn.end             → captured, never forwarded
//   workflow.* / step.* / prefill.*  → transcript only
//   approval.*           → through approveFor's emit (session stream, with `worker`)
// Every worker event goes to the dispatch transcript (d.events) and its SSE listeners.

import path from 'node:path';
import { requestApproval, checkProhibited, narrow } from '../approvals.js';
import { estimateTokens } from '../tokens.js';
import { reminder } from '../prompt.js';
import { writeSSE } from '../sessions.js';

const NOTE_MS = 500;
const TOKENS_MS = 1000;
const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};
const argLabel = (args) => {
  let a = args;
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a);
    } catch {
      return short(a, 40);
    }
  }
  if (!a || typeof a !== 'object') return '';
  const v = a.path ?? a.command ?? a.pattern ?? a.file_path ?? Object.values(a).find((x) => typeof x === 'string');
  return v == null ? '' : short(v, 40);
};

// "RESULT: done|partial|failed — reason" (the last one wins) → { status, reason } or null
export function parseResult(text) {
  const all = [...String(text || '').matchAll(/RESULT:\s*\**\s*(done|partial|failed)\b\**\s*(?:[—–:-]+\s*)?([^\n]*)/gi)];
  if (!all.length) return null;
  const m = all[all.length - 1];
  return { status: m[1].toLowerCase(), reason: short(m[2], 200) };
}

// the answer without its RESULT line, for later tasks and the reviewer
export const summaryOf = (text, n = 4000) => short(String(text || '').replace(/^.*RESULT:\s*(done|partial|failed).*$/gim, '').trim(), n);

// ── the prompt ──────────────────────────────────────────────────────────
// → { messages, system }: messages for our loop / the mock (a <system-reminder> + the task),
// system for a harness (its own --append-system-prompt / developerInstructions)
// savepoint: the user's folder is not a git repository and the worker's folder is a worktree of its SAVE POINT
// ({ folder, linked, big, left }: server/swarm/savepoint.js recordSavePoint)
export function workerPrompt({ task, def, profile, objective, cwd, branch, isolation, siblings = [], earlier = [], conflicts = [], savepoint = null }) {
  const role = [def && def.role, profile && profile.rolePrompt].filter(Boolean).join('\n');
  const rules = [
    `You are one worker in a Crunch Code RAID: several coding agents work on one objective at the same time. Your part is task ${task.id} (${task.type}).`,
    ...(role ? [`Your role: ${role}`] : []),
    `- Folder: ${cwd}${branch ? ` (a git worktree on branch ${branch}, used only by this task)` : isolation === 'serial' && task.writes ? " (the user's folder; other workers take turns in it)" : ''}`,
    ...(savepoint ? savePointRules(savepoint) : []),
    task.writes
      ? '- Do not run git commit, checkout, reset, push, rebase or merge. The harness commits your changes when you finish.'
      : "- This task is read-only: do not change any file. write_file / edit_file are refused. You may run commands to look around (list files, search, run tests); they follow the user's approval mode. Never run a command that changes files.",
    ...(siblings.length ? [`- Other tasks change these files at the same time. Leave them alone: ${siblings.map((s) => `${s.id} (${s.files.join(', ')})`).join('; ')}`] : []),
    ...(conflicts.length ? [`- Files with merge conflicts to resolve: ${conflicts.join(', ')}`] : []),
    '- Stay inside your task. Mention anything else you notice in one line at the end.',
    '- End your reply with exactly one line: RESULT: done|partial|failed — <one short reason>',
  ].join('\n');
  const body = [
    '## Objective',
    objective,
    '',
    `## Your task (${task.id} · ${task.type})`,
    task.title,
    ...(task.spec ? ['', task.spec] : []),
    ...(task.acceptance ? ['', `Done when: ${task.acceptance}`] : []),
    ...(task.files && task.files.length ? ['', `Expected files: ${task.files.join(', ')}`] : []),
    ...(earlier.length ? ['', '## Results from earlier tasks', ...earlier.map((e) => `### ${e.id} · ${e.type} — ${e.status}\n${e.summary || '(no summary)'}`)] : []),
  ].join('\n');
  return { messages: [{ role: 'user', _kind: 'orch', content: reminder(rules) }, { role: 'user', content: body }], system: rules };
}

// a worktree of a SAVE POINT (docs/internal/swarm-v3.md E-7): where the user's files are, what is linked, what is not
// recorded
function savePointRules({ folder, linked = [], big = [], left = [] }) {
  const paths = [...big, ...left];
  return [
    `- The user's folder (${folder}) is not a git repository. Crunch Code recorded it in a SAVE POINT (a git folder in its data folder), and your folder is a worktree of that record. When the RAID ends, Crunch Code writes the changed files back into the user's folder. Change files only in your folder.`,
    ...(linked.length ? [`- ${linked.join(', ')} ${linked.length === 1 ? 'is' : 'are'} linked to the user's folder: do not run commands that install dependencies again (npm install, pip install…); they would change the user's folder.`] : []),
    ...(paths.length ? [`- Not recorded, so not in your folder (read them there; do not change them): ${paths.slice(0, 20).join(', ')}${paths.length > 20 ? ` and ${paths.length - 20} more` : ''}.`] : []),
  ];
}

// ── the dispatch ────────────────────────────────────────────────────────
export function newDispatch({ id, task, attempt, slot, profile, model, label, cwd, branch, base }) {
  return {
    id,
    taskId: task.id,
    task,
    attempt,
    slot,
    profile,
    model,
    modelRef: slot.modelRef,
    effort: model.efforts && model.efforts.includes(slot.effort) ? slot.effort : null,
    label,
    worker: { taskId: task.id, dispatchId: id, type: task.type, attempt, modelRef: slot.modelRef, label },
    cwd,
    branch,
    base,
    scratch: null, // the worker's scratch folder, set when it starts (Raid.workerScratch)
    events: [],
    listeners: new Set(),
    ac: new AbortController(),
    blocked: 0,
    usage: { prompt: 0, completion: 0, cacheHit: 0 },
    tokEst: 0,
    tools: 0,
    answer: '',
    afterTool: false,
    error: null,
    turnEnd: null,
    denied: [],
    cmds: [],
    calls: new Map(),
    outcome: null,
    result: null,
    lastNote: 0,
    lastTok: 0,
    timer: null,
    left: null,
    since: 0,
    timedOut: false,
    cancelled: false,
    startedAt: Date.now(),
    endedAt: null,
  };
}

function record(d, ev) {
  ev.seq = d.events.length;
  d.events.push(ev);
  for (const res of d.listeners) writeSSE(res, ev);
}

// the timeout counts active time only: it pauses while a BOSS waits for the user
function resume(d) {
  if (d.left == null || d.timer || d.blocked > 0 || d.endedAt) return;
  d.since = Date.now();
  d.timer = setTimeout(() => {
    d.timer = null;
    d.timedOut = true;
    d.ac.abort();
  }, Math.max(0, d.left));
}
function pause(d) {
  if (!d.timer) return;
  clearTimeout(d.timer);
  d.timer = null;
  d.left -= Date.now() - d.since;
}
function block(d, delta) {
  d.blocked = Math.max(0, d.blocked + delta);
  if (d.blocked > 0) pause(d);
  else resume(d);
}

function fold(raid, d, ev) {
  if (raid.witness) raid.witness.heartbeat(d.taskId, d.id); // enforced: a talking worker keeps its lease
  const e = { t: Date.now(), ...ev };
  if (e.type === 'turn.end') {
    d.turnEnd = Array.isArray(e.messages) ? e.messages : [];
    record(d, { t: e.t, type: 'turn.end' });
    return;
  }
  record(d, e);
  const now = Date.now();
  const upd = (extra) => raid.emit({ type: 'workflow.update', id: raid.id, phaseId: raid.phaseOf(d.task), memberId: d.member || d.taskId, status: 'running', ...extra });
  switch (e.type) {
    case 'turn.start':
      upd({ note: d.attempt > 1 ? `↻ ${d.label}` : '' });
      break;
    case 'tool.call':
      d.tools++;
      d.afterTool = true;
      d.calls.set(e.id, `${e.name} ${argLabel(e.args)}`.trim());
      if (now - d.lastNote > NOTE_MS) {
        d.lastNote = now;
        upd({ note: `✦ ${d.calls.get(e.id)}` });
      }
      break;
    case 'tool.result': {
      // the reviewer sees the last commands and every failed tool
      const call = d.calls.get(e.id) || '';
      if (e.ok === false || /^(run_command|Bash|shell)\b/.test(call)) d.cmds = [...d.cmds, { call: short(call, 80), ok: e.ok !== false, summary: short(e.summary, 120) }].slice(-6);
      break;
    }
    case 'thinking.delta':
    case 'text.delta':
      d.tokEst += estimateTokens(e.text);
      if (e.type === 'text.delta') {
        // the answer is the last text block, not the narration before tool calls
        if (d.afterTool) {
          d.answer = '';
          d.afterTool = false;
        }
        if (d.answer.length < 20000) d.answer += e.text;
      }
      if (now - d.lastTok > TOKENS_MS) {
        d.lastTok = now;
        upd({ tokens: Math.round(d.tokEst) });
      }
      break;
    case 'usage':
      d.usage.prompt += Number(e.prompt) || 0;
      d.usage.completion += Number(e.completion) || 0;
      d.usage.cacheHit += Number(e.cacheHit) || 0;
      break;
    case 'notice':
      raid.emit({ type: 'notice', level: e.level || 'info', message: `${d.label}: ${e.message || e.key || ''}`, worker: d.worker });
      break;
    case 'error':
      d.error = short(e.message, 300);
      upd({ note: `✗ ${short(e.message, 60)}` });
      break;
    default:
      break; // workflow.* / step.* / prefill.* / tool.result: transcript only
  }
}

// file-writing tools; a read-only task type is never allowed these, whatever the mode
const WRITE_TOOLS = new Set(['write_file', 'edit_file']);

// the permission a dispatch runs under: the session mode narrowed by the profile. A read-only
// task type keeps commands (they follow that mode) but runs as 'inspect' so the model is told
// that file writes are refused; when the narrowed mode is READ it stays READ.
export function dispatchPermission(raid, d) {
  const mode = narrow(raid.mode(), d.profile.permission);
  if (d.task.writes || mode === 'read') return mode;
  return 'inspect';
}

// approvals scoped to the session, mode read when each request arrives, narrowed by the profile.
// A read-only task type refuses file writes (AUTO-DODGE, reason 'task:read'); its commands and
// other tools follow the session's mode like any other worker's.
export function approveFor(raid, d) {
  const args = (o) => {
    const lockWrite = !d.task.writes && WRITE_TOOLS.has(o.tool);
    return {
      ...o,
      id: `${d.id}.${o.id}`,
      scope: raid.sessionId,
      mode: lockWrite ? 'read' : narrow(raid.mode(), d.profile.permission),
      cap: lockWrite ? 'read' : d.profile.permission,
      autoReason: lockWrite ? 'task:read' : null,
      signal: o.signal || d.ac.signal,
      details: { ...(o.details || {}), worker: d.worker, note: [d.label, o.details && o.details.note].filter(Boolean).join(' · ') },
      emit: (ev) => {
        const e = { t: Date.now(), ...ev, worker: d.worker };
        record(d, e);
        if (e.type === 'approval.request' && !e.again) block(d, 1);
        else if (e.type === 'approval.resolved') {
          block(d, -1);
          if (e.decision === 'deny') d.denied.push(e.tool);
        } else if (e.type === 'approval.auto' && e.decision === 'deny') d.denied.push(e.tool);
        raid.emit(e);
      },
    };
  };
  const approve = (o) => requestApproval(args(o));
  // the prohibitions alone (a worker's read tools, Claude Code's PreToolUse hook), like a session's
  approve.check = (o) => checkProhibited(args(o));
  return approve;
}

// enforced: each write first asks the kernel whether this worker still holds the task and the path. A write into
// the worker's own scratch folder is not part of the task's files: no other task can hold it, so it is not asked
function guardOf(raid, d) {
  if (!raid.witness || d.member === '@merge') return null;
  const guard = raid.witness.guardFor(d.taskId, d.id);
  if (!guard || !d.scratch) return guard;
  return async (abs, run) => (inside(d.scratch, abs) ? { result: await run() } : guard(abs, run));
}
const inside = (dir, p) => {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
};

// run the dispatch to its end → outcome: completed | failed | timeout | aborted | cancelled
export async function runDispatch(raid, d, { messages, system, worker }) {
  const onRunAbort = () => d.ac.abort();
  if (raid.signal.aborted) d.ac.abort();
  else raid.signal.addEventListener('abort', onRunAbort, { once: true });
  const timeoutMs = d.profile.timeoutMs || raid.config.taskTimeoutMs;
  if (timeoutMs) {
    d.left = timeoutMs;
    resume(d);
  }
  d.startedAt = Date.now();
  try {
    await raid.runner({
      messages,
      emit: (ev) => fold(raid, d, ev),
      signal: d.ac.signal,
      approve: approveFor(raid, d),
      workspace: d.cwd,
      model: d.model,
      effort: d.effort,
      replyLang: raid.replyLang,
      harnessSession: null,
      onHarnessSession: () => {},
      permission: dispatchPermission(raid, d),
      maxSteps: d.profile.maxSteps || null,
      system,
      worker: worker ? { ...worker, parentTaskId: raid.id || raid.sessionId || null, dependsOn: Array.isArray(d.task && d.task.dependsOn) ? d.task.dependsOn : [] } : worker,
      sessionId: raid.sessionId || null,
      parentTaskId: raid.id || raid.sessionId || null,
      participants: [
        ...(raid.model ? [{ role: 'orchestrator', model: raid.model }] : []),
        ...(raid.dispatches && typeof raid.dispatches.values === 'function'
          ? [...raid.dispatches.values()].filter((x) => x && x.model).map((x) => ({ role: 'worker', model: x.model }))
          : []),
      ],
      // the profile's own equipment, or the session's; shared servers serve every worker, folder ones run per
      // worktree (pool.js)
      equipKit: raid.equipFor(d.cwd, d.profile && d.profile.equipments),
      guardWrite: guardOf(raid, d),
      // the worker's own scratch folder (Raid.workerScratch), given like a session turn's
      scratch: d.scratch || null,
    });
  } catch (err) {
    if (!d.ac.signal.aborted) d.error = d.error || short((err && err.message) || err, 300);
  } finally {
    if (d.timer) clearTimeout(d.timer);
    d.timer = null;
    raid.signal.removeEventListener('abort', onRunAbort);
  }
  d.endedAt = Date.now();
  d.result = parseResult(d.answer);
  if (d.timedOut) d.outcome = 'timeout';
  else if (d.cancelled) d.outcome = 'cancelled';
  else if (raid.signal.aborted) d.outcome = 'aborted';
  else if (d.error || !d.turnEnd) d.outcome = 'failed';
  else d.outcome = d.result && d.result.status === 'failed' ? 'failed' : 'completed';
  return d.outcome;
}

// close the dispatch's live streams
export function endDispatchStreams(d) {
  const end = { type: 'stream.end', t: Date.now(), outcome: d.outcome, dispatchId: d.id };
  for (const res of d.listeners) {
    writeSSE(res, end);
    res.end();
  }
  d.listeners.clear();
}
