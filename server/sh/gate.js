// Guarded execution pipeline for crunch-sh:
// inspect -> AST adapter -> Crunch Code approval/prohibition/keys/fence -> outcome.before -> crunch-sh -> outcome.after.
// Shared by both POST /api/sh/mcp and Crunch Code's own API loop (server/agent.js).
import path from 'node:path';
import { keyHit, getFenceOf, prepareGuardRequest } from '../approvals.js';
import { inspectToParsed, evaluateGuardViaSh, buildCommandDetails } from './adapter.js';
import { buildPolicy, buildCommandEnv } from './policy.js';
import { sharedShMetrics } from './metrics.js';
import { matchPush, pushTargets } from '../gm/ci-push.js';

function recordMetric(ctx, entry) {
  const m = ctx && ctx.metrics && typeof ctx.metrics.record === 'function' ? ctx.metrics : sharedShMetrics;
  m.record(entry);
}

function notifyPush(ctx, cmd, cwd, result) {
  if (!ctx || typeof ctx.onPush !== 'function') return;
  try {
    const hit = matchPush(cmd, cwd);
    if (!hit) return;
    for (const push of [hit, ...(hit.more || [])]) {
      ctx.onPush({ scope: ctx.scope || '', ...push, targets: pushTargets(push, result) });
    }
  } catch {
    /* best effort */
  }
}

const MAX_BATCH_JOBS = 32;
const CLIP_LIMIT = 60000;

function clipText(s) {
  const str = String(s || '');
  if (str.length <= CLIP_LIMIT) return str;
  // Older engines may return unbounded text. Keep final diagnostics and whole code points.
  let head = Math.floor(CLIP_LIMIT * 0.6);
  let tail = str.length - (CLIP_LIMIT - head);
  if (/[\uDC00-\uDFFF]/.test(str[head])) head--;
  if (/[\uDC00-\uDFFF]/.test(str[tail])) tail++;
  return `${str.slice(0, head)}\n… [truncated ${tail - head} chars]\n${str.slice(tail)}`;
}

function outputLimit(ctx, bytes) {
  // Let the engine spill the full result before the UI would have clipped it.
  return bytes ? Math.max(256, Math.min(ctx.preview ? CLIP_LIMIT : 262144, Number(bytes))) : undefined;
}

export function formatRunOutput(res, timeoutMs = 60000, outcomeNote = '', aborted = false) {
  let body = typeof res.text === 'string' && res.text.length ? res.text : '';
  if (!body) {
    const parts = [];
    if (res.stdout) parts.push(res.stdout);
    if (res.stderr) parts.push(res.stderr);
    body = parts.join(parts.length > 1 && !parts[0].endsWith('\n') ? '\n' : '');
  }
  if (!body) body = '(no output)';
  body = clipText(body);
  const spillPath = res.spilled_path || res.spill_path || null;
  if (spillPath && !body.includes(spillPath)) {
    body += `\n… [output spilled to ${spillPath}]`;
  }
  const detachedId = res.detached_session_id || null;
  let killed = '';
  if (aborted || res.cancelled) killed = 'aborted';
  else if (detachedId) killed = `timed out after ${timeoutMs} ms; detached to session ${detachedId} (use session({ action: "read"|"write"|"signal"|"kill", session_id: "${detachedId}" }))`;
  else if (res.timed_out) killed = `killed after ${timeoutMs} ms`;
  if (killed) body += `\n… ${killed}`;
  const code = res.exit_code == null ? (res.timed_out ? 124 : aborted ? 130 : 1) : res.exit_code;
  const output = `${body}\n[exit ${code}]${outcomeNote || ''}`;
  const ok = code === 0 && !res.timed_out && !aborted && !res.cancelled;
  const summary = detachedId ? `detached ${detachedId}` : killed || `exit ${code}`;
  return {
    ok,
    output,
    summary,
    exit_code: code,
    spill_path: spillPath,
    ...(detachedId ? { detached_session_id: detachedId, detached_pid: res.detached_pid ?? null } : {}),
  };
}

// the session is in READ now (its approve function tells the live mode: server/sessions.js approve.mode): the
// command runs with no write allowed at all (policy.js buildPolicy readOnly)
function readOnlyMode(ctx) {
  try {
    const m = typeof ctx.mode === 'function' ? ctx.mode() : ctx.approve && typeof ctx.approve.mode === 'function' ? ctx.approve.mode() : null;
    return m === 'read';
  } catch {
    return false;
  }
}

// the words for the AI when a command is refused with no prohibition behind it: in READ the mode refused it (not the
// user), and it hears what does run
function deniedWords(ctx, fallback) {
  if (!readOnlyMode(ctx)) return fallback;
  return 'Crunch Code refused this command: the session is in READ mode. Only commands that read inside the work folder or the scratch folder run (ls, find, grep, rg, cat, head, sed -n, git log / diff / show …, with paths inside those folders, no variables, no redirect into a file). Do not retry it. Say in your reply what you could not do, and go on with what you can read.';
}

function resolveWriteFence(ctx) {
  if (Array.isArray(ctx.writeFence) && ctx.writeFence.length) return ctx.writeFence;
  if (ctx.scope) {
    const f = getFenceOf(ctx.scope);
    if (f && Array.isArray(f.dirs) && f.dirs.length) return f.dirs;
  }
  return null;
}

function stripWinVerbatim(p) {
  const s = String(p || '');
  if (process.platform !== 'win32') return s;
  if (/^\\\\\?\\unc\\/i.test(s)) return `\\\\${s.slice(8)}`;
  if (/^\/\/\?\/unc\//i.test(s)) return `//${s.slice(8)}`;
  if (s.startsWith('\\\\?\\')) return s.slice(4);
  if (s.startsWith('//?/')) return s.slice(4);
  return s;
}

function resolveCwd(workspace, sub) {
  const base = path.resolve(stripWinVerbatim(workspace || '.'));
  if (!sub) return base;
  return path.resolve(base, stripWinVerbatim(sub));
}

async function safeInspect(client, cmd, cwd, env, signal) {
  try {
    return await client.inspect(cmd, { cwd, env, signal });
  } catch {
    return null;
  }
}

async function safeEvaluateGuard(ctx, cmd, cwd, vars) {
  try {
    const op = { kind: 'command', command: cmd, dialect: 'posix', cwd, ...(vars ? { vars } : {}) };
    const { payload, meta } = prepareGuardRequest(ctx.scope, op, { fenceDirs: resolveWriteFence(ctx), includeParsed: true });
    const res = await evaluateGuardViaSh(ctx.client, payload, { signal: ctx.signal });
    return res ? { res, meta } : null;
  } catch {
    return null;
  }
}

export async function runGuarded(ctx, args = {}) {
  const cmd = String(args.cmd ?? args.command ?? '').trim();
  if (!cmd) return { ok: false, output: 'error: empty command', summary: 'empty command' };
  const cwd = resolveCwd(ctx.workspace, args.cwd);
  const timeout = Math.max(1000, Math.min(300000, Number(args.timeout_ms) || 60000));
  const maxOutputBytes = outputLimit(ctx, args.max_output_bytes);
  const env = buildCommandEnv({ scratch: ctx.scratch, extraEnv: ctx.env });
  const vars = ctx.scratch ? { CRUNCH_SCRATCH: path.resolve(String(ctx.scratch)) } : null;
  const callId = ctx.callId || `sh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  const [inspect, guardEval] = await Promise.all([
    safeInspect(ctx.client, cmd, cwd, env, ctx.signal),
    safeEvaluateGuard(ctx, cmd, cwd, vars),
  ]);
  const parsed = guardEval?.res?.parsedJs || inspectToParsed(inspect, cmd, cwd, { dialect: 'posix', vars });
  const details = await buildCommandDetails(cmd, cwd, {
    inspect,
    parsed,
    guardResult: guardEval ? guardEval.res : null,
    guardMeta: guardEval ? guardEval.meta : null,
    roots: ctx.roots,
    scratch: ctx.scratch,
    why: ctx.why,
  });

  let reason = null;
  const decision = await ctx.approve({
    id: callId,
    tool: 'run_command',
    emit: ctx.emit,
    signal: ctx.signal,
    details,
    onBlocked: (r) => (reason = r),
  });
  if (decision === 'deny') {
    return {
      ok: false,
      blocked: true,
      output: reason || deniedWords(ctx, 'The user denied this action. Do not retry it; ask the user or choose another approach.'),
      summary: reason ? 'stopped by a prohibition' : readOnlyMode(ctx) ? 'refused in READ mode' : 'denied by user',
    };
  }

  const allowKeys = !!(details.op && keyHit(details.op));
  const writeFence = resolveWriteFence(ctx);
  const policy = buildPolicy({
    workspace: ctx.workspace,
    scratch: ctx.scratch,
    roots: ctx.roots,
    writeFence,
    allowKeys,
    readOnly: readOnlyMode(ctx),
  });

  const outcome = ctx.outcome || (ctx.approve && ctx.approve.outcome) || null;
  let win = null;
  if (outcome) {
    try {
      win = await outcome.before(callId, { tool: 'run_command', details });
    } catch {
      win = null;
    }
  }

  const detachOnTimeout = !!args.detach_on_timeout;
  let res;
  try {
    res = await ctx.client.run(
      {
        cmd,
        cwd,
        env,
        policy,
        timeout_ms: timeout,
        ...(ctx.preview ? { output_mode: 'preview' } : {}),
        ...(args.compact === true ? { compact: true } : {}),
        ...(detachOnTimeout ? { detach_on_timeout: true } : {}),
        ...(maxOutputBytes ? { max_output_bytes: maxOutputBytes } : {}),
        ...(ctx.scratch ? { spill_dir: path.resolve(String(ctx.scratch)) } : {}),
        ...(ctx.turnId ? { turn_id: ctx.turnId } : {}),
      },
      { signal: ctx.signal },
    );
  } catch (err) {
    if (win) {
      try {
        await outcome.after(callId, { signal: ctx.signal });
      } catch {
        /* ignore */
      }
    }
    const aborted = (ctx.signal && ctx.signal.aborted) || (err && err.code === 'ABORT_ERR');
    recordMetric(ctx, { kind: 'run', ok: false });
    if (aborted) return { ok: false, output: '(no output)\n… aborted\n[exit 130]', summary: 'aborted' };
    return { ok: false, output: `error: ${(err && err.message) || err}`, summary: String((err && err.message) || err).slice(0, 80) };
  }

  if (res && res.detached_session_id && ctx.ownedSessions) {
    ctx.ownedSessions.set(res.detached_session_id, { scope: ctx.scope || '', turnId: ctx.turnId || null });
  }

  let outcomeNote = '';
  if (win) {
    try {
      outcomeNote = (await outcome.after(callId, { signal: ctx.signal })) || '';
    } catch {
      outcomeNote = '';
    }
  }

  const aborted = !!(ctx.signal && ctx.signal.aborted);
  const formatted = formatRunOutput(res, timeout, outcomeNote, aborted);
  const rawBytes =
    typeof res.raw_bytes === 'number'
      ? res.raw_bytes
      : Buffer.byteLength(`${res.stdout || ''}${res.stderr || ''}`, 'utf8');
  const returnedBytes = Buffer.byteLength(formatted.output, 'utf8');
  recordMetric(ctx, { kind: 'run', ok: formatted.ok, rawBytes, returnedBytes });
  if (formatted.ok && formatted.exit_code === 0) {
    notifyPush(ctx, cmd, cwd, res);
  }
  return {
    ...formatted,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    truncated: !!formatted.spill_path,
    duration_ms: res.elapsed_ms || 0,
    outcome_note: outcomeNote,
  };
}

export async function runBatchGuarded(ctx, args = {}) {
  const rawJobs = Array.isArray(args.jobs) ? args.jobs : Array.isArray(args.cmds) ? args.cmds : [];
  if (!rawJobs.length) return { ok: false, output: 'error: run_batch requires at least one job', summary: 'empty batch' };
  if (rawJobs.length > MAX_BATCH_JOBS) {
    return { ok: false, output: `error: run_batch accepts at most ${MAX_BATCH_JOBS} jobs (got ${rawJobs.length})`, summary: 'batch too large' };
  }

  const batchCwd = resolveCwd(ctx.workspace, args.cwd);
  const timeout = Math.max(1000, Math.min(300000, Number(args.timeout_ms) || 60000));
  const maxConcurrency = Math.max(1, Math.min(8, Number(args.max_concurrency) || 4));
  const batchTimeout = args.batch_timeout_ms ? Math.max(1000, Math.min(900000, Number(args.batch_timeout_ms))) : undefined;
  const failFast = !!args.fail_fast;
  const maxOutputBytes = outputLimit(ctx, args.max_output_bytes);
  const env = buildCommandEnv({ scratch: ctx.scratch, extraEnv: ctx.env });
  const vars = ctx.scratch ? { CRUNCH_SCRATCH: path.resolve(String(ctx.scratch)) } : null;
  const callId = ctx.callId || `shb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  // Phase A: inspect and build approval details for EVERY job before running any of them.
  const prepared = await Promise.all(
    rawJobs.map(async (raw, index) => {
      const obj = typeof raw === 'string' ? { cmd: raw } : raw && typeof raw === 'object' ? raw : {};
      const cmd = String(obj.cmd ?? obj.command ?? '').trim();
      const cwd = obj.cwd ? resolveCwd(ctx.workspace, obj.cwd) : batchCwd;
      const [inspect, guardEval] = cmd
        ? await Promise.all([safeInspect(ctx.client, cmd, cwd, env, ctx.signal), safeEvaluateGuard(ctx, cmd, cwd, vars)])
        : [null, null];
      const parsed = cmd ? guardEval?.res?.parsedJs || inspectToParsed(inspect, cmd, cwd, { dialect: 'posix', vars }) : null;
      const details = cmd
        ? await buildCommandDetails(cmd, cwd, {
            inspect,
            parsed,
            guardResult: guardEval ? guardEval.res : null,
            guardMeta: guardEval ? guardEval.meta : null,
            roots: ctx.roots,
            scratch: ctx.scratch,
            why: ctx.why,
          })
        : null;
      return {
        index,
        cmd,
        id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : undefined,
        after: Array.isArray(obj.after) ? obj.after.map((s) => String(s)) : undefined,
        after_any: Array.isArray(obj.after_any) ? obj.after_any.map((s) => String(s)) : undefined,
        cwd,
        timeout_ms: obj.timeout_ms ? Math.max(1000, Math.min(300000, Number(obj.timeout_ms))) : undefined,
        max_output_bytes: obj.max_output_bytes ? Math.max(256, Math.min(262144, Number(obj.max_output_bytes))) : undefined,
        inspect,
        details,
      };
    }),
  );

  for (const job of prepared) {
    if (!job.cmd) {
      return { ok: false, output: `error: job #${job.index + 1} has an empty command`, summary: 'empty command' };
    }
  }

  // Phase B: gate EVERY job individually under `tool: 'run_command'` (NEVER `'run_batch'`).
  // Any ALWAYS answer records only `run_command:<head>`. Any block/deny stops the whole batch before execution.
  let anyKeysAllowed = false;
  for (const job of prepared) {
    let reason = null;
    const decision = await ctx.approve({
      id: `${callId}:${job.index}`,
      tool: 'run_command',
      emit: ctx.emit,
      signal: ctx.signal,
      details: job.details,
      onBlocked: (r) => (reason = r),
    });
    if (decision === 'deny') {
      return {
        ok: false,
        blocked: true,
        failed_index: job.index,
        results: [],
        output: reason || (readOnlyMode(ctx) ? `Job #${job.index + 1} (${job.cmd}): ${deniedWords(ctx, '')} Batch cancelled before execution.` : `Job #${job.index + 1} (${job.cmd}) was denied by the user. Batch cancelled before execution.`),
        summary: reason ? 'stopped by a prohibition' : readOnlyMode(ctx) ? 'refused in READ mode' : 'denied by user',
      };
    }
    if (job.details && job.details.op && keyHit(job.details.op)) anyKeysAllowed = true;
  }

  // Phase C: open a synchronous outcome window if any job may write, execute in parallel, then await outcome.after.
  const allReadOnly = prepared.every((j) => j.details && (j.details.shReadOnly || j.details.readsOnly));
  const outcome = ctx.outcome || (ctx.approve && ctx.approve.outcome) || null;
  let win = null;
  if (outcome && !allReadOnly) {
    try {
      const combinedCmd = prepared.map((j) => j.cmd).join(' && ');
      win = await outcome.before(callId, {
        tool: 'run_command',
        details: {
          target: combinedCmd.slice(0, 500),
          risk: 'medium',
          op: { kind: 'command', command: combinedCmd, dialect: 'posix', cwd: batchCwd },
        },
      });
    } catch {
      win = null;
    }
  }

  const writeFence = resolveWriteFence(ctx);
  const policy = buildPolicy({
    workspace: ctx.workspace,
    scratch: ctx.scratch,
    roots: ctx.roots,
    writeFence,
    allowKeys: anyKeysAllowed,
    readOnly: readOnlyMode(ctx),
  });

  let res;
  try {
    res = await ctx.client.runBatch(
      {
        jobs: prepared.map((j) => ({
          cmd: j.cmd,
          ...(j.id ? { id: j.id } : {}),
          ...(j.after ? { after: j.after } : {}),
          ...(j.after_any ? { after_any: j.after_any } : {}),
          cwd: j.cwd,
          ...(j.timeout_ms ? { timeout_ms: j.timeout_ms } : {}),
          ...(j.max_output_bytes ? { max_output_bytes: j.max_output_bytes } : {}),
        })),
        cwd: batchCwd,
        env,
        policy,
        max_concurrency: maxConcurrency,
        fail_fast: failFast,
        ...(ctx.preview ? { output_mode: 'preview' } : {}),
        ...(args.compact === true ? { compact: true } : {}),
        timeout_ms: timeout,
        ...(batchTimeout ? { batch_timeout_ms: batchTimeout } : {}),
        ...(maxOutputBytes ? { max_output_bytes: maxOutputBytes } : {}),
        ...(ctx.scratch ? { spill_dir: path.resolve(String(ctx.scratch)) } : {}),
        ...(ctx.turnId ? { turn_id: ctx.turnId } : {}),
      },
      { signal: ctx.signal },
    );
  } catch (err) {
    if (win) {
      try {
        await outcome.after(callId, { signal: ctx.signal });
      } catch {
        /* ignore */
      }
    }
    recordMetric(ctx, { kind: 'run_batch', ok: false });
    return { ok: false, output: `error: ${(err && err.message) || err}`, summary: String((err && err.message) || err).slice(0, 80), results: [] };
  }

  let outcomeNote = '';
  if (win) {
    try {
      outcomeNote = (await outcome.after(callId, { signal: ctx.signal })) || '';
    } catch {
      outcomeNote = '';
    }
  }

  const results = Array.isArray(res.results) ? res.results : [];
  const failedCount = typeof res.failed_count === 'number' ? res.failed_count : results.filter((r) => r.exit_code !== 0 || r.timed_out).length;
  const allOk = !res.timed_out && failedCount === 0 && results.length === prepared.length;
  let output = res.text ? clipText(res.text) : '';
  if (!output) {
    const lines = results.map((r, idx) => {
      const job = prepared[idx] || { cmd: '' };
      const f = formatRunOutput(r, job.timeout_ms || timeout, '');
      return `=== [${idx + 1}/${prepared.length}] ${job.cmd} ===\n${f.output}`;
    });
    output = clipText(lines.join('\n\n'));
  }
  if (res.spilled_path && !output.includes(res.spilled_path)) {
    output += `\n… [output spilled to ${res.spilled_path}]`;
  }
  if (res.timed_out) output += `\n… [batch timed out after ${batchTimeout} ms]`;
  output += outcomeNote;
  const rawBytes =
    typeof res.raw_bytes === 'number'
      ? res.raw_bytes
      : results.reduce(
          (sum, r) =>
            sum +
            (typeof r.raw_bytes === 'number'
              ? r.raw_bytes
              : Buffer.byteLength(`${r.stdout || ''}${r.stderr || ''}`, 'utf8')),
          0,
        );
  const returnedBytes = Buffer.byteLength(output, 'utf8');
  recordMetric(ctx, { kind: 'run_batch', ok: allOk, rawBytes, returnedBytes });
  for (let i = 0; i < prepared.length; i++) {
    const r = results[i];
    if (r && r.exit_code === 0 && !r.timed_out && !r.cancelled && !ctx.signal?.aborted) {
      notifyPush(ctx, prepared[i].cmd, prepared[i].cwd, r);
    }
  }
  const passed = results.length - failedCount;
  return {
    ok: allOk,
    all_ok: allOk,
    timed_out: !!res.timed_out,
    duration_ms: res.total_elapsed_ms || 0,
    spill_path: res.spilled_path || null,
    results,
    output,
    summary: `${passed}/${prepared.length} ok`,
    outcome_note: outcomeNote,
  };
}

function sessionNotes(res, peek = false) {
  const notes = [];
  if (res.matched != null) {
    notes.push(res.matched ? 'condition matched' : res.exited ? 'exited without a match' : 'wait timed out');
  }
  if (res.dropped_bytes) notes.push(`${res.dropped_bytes} earlier bytes unavailable`);
  if (peek && res.next_cursor != null) {
    notes.push(`next_cursor=${res.next_cursor}`, res.has_more ? 'more available' : 'caught up');
  }
  return notes.length ? `\n[${notes.join(', ')}]` : '';
}

export async function sessionGuarded(ctx, args = {}) {
  const action = String(args.action || '').trim().toLowerCase();
  if (!['start', 'list', 'read', 'write', 'signal', 'kill'].includes(action)) {
    return { ok: false, output: 'error: session action must be one of start, list, read, write, signal, kill', summary: 'bad action' };
  }
  const owned = ctx.ownedSessions || null;
  const scope = ctx.scope || '';
  const clampWaitTimeout = (v) => Math.max(100, Math.min(120000, Number(v)));

  if (action === 'list') {
    let allowedIds = null;
    if (owned) {
      allowedIds = [];
      for (const [sid, owner] of owned.entries()) {
        if (owner && owner.scope === scope) allowedIds.push(sid);
      }
      if (!allowedIds.length) {
        const output = 'no active sessions';
        recordMetric(ctx, { kind: 'session', ok: true, returnedBytes: Buffer.byteLength(output) });
        return {
          ok: true,
          sessions: [],
          output,
          summary: '0 sessions',
          raw: { sessions: [] },
        };
      }
    }
    let res;
    try {
      res = await ctx.client.session(
        {
          action: 'list',
          ...(allowedIds ? { ids: allowedIds } : {}),
          ...(args.timeout_ms ? { timeout_ms: Number(args.timeout_ms) } : {}),
        },
        { signal: ctx.signal },
      );
    } catch (err) {
      recordMetric(ctx, { kind: 'session', ok: false });
      return { ok: false, output: `error: ${(err && err.message) || err}`, summary: 'session list error' };
    }
    const rawList = Array.isArray(res && res.sessions) ? res.sessions : [];
    const allowedSet = allowedIds ? new Set(allowedIds) : null;
    const sessions = allowedSet ? rawList.filter((s) => s && allowedSet.has(s.id)) : rawList;
    const lines = sessions.map((s) => {
      const state = s.exited ? `exit ${s.exit_code ?? 0}` : 'running';
      return `${s.id} pid=${s.pid} (${state}) buf=${s.buf_bytes}B cwd=${s.cwd} cmd=${s.cmd}`;
    });
    const output = lines.length ? lines.join('\n') : 'no active sessions';
    recordMetric(ctx, { kind: 'session', ok: true, returnedBytes: Buffer.byteLength(output) });
    return {
      ok: true,
      sessions,
      output,
      summary: `${sessions.length} session${sessions.length === 1 ? '' : 's'}`,
      raw: { ...res, sessions },
    };
  }

  if (action === 'start') {
    const cmd = String(args.cmd ?? args.command ?? '').trim();
    if (!cmd) return { ok: false, output: 'error: session start requires cmd', summary: 'empty command' };
    const cwd = resolveCwd(ctx.workspace, args.cwd);
    const env = buildCommandEnv({ scratch: ctx.scratch, extraEnv: ctx.env });
    const vars = ctx.scratch ? { CRUNCH_SCRATCH: path.resolve(String(ctx.scratch)) } : null;
    const callId = ctx.callId || `shs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

    const [inspect, guardEval] = await Promise.all([
      safeInspect(ctx.client, cmd, cwd, env, ctx.signal),
      safeEvaluateGuard(ctx, cmd, cwd, vars),
    ]);
    const parsed = guardEval?.res?.parsedJs || inspectToParsed(inspect, cmd, cwd, { dialect: 'posix', vars });
    const details = await buildCommandDetails(cmd, cwd, {
      inspect,
      parsed,
      guardResult: guardEval ? guardEval.res : null,
      guardMeta: guardEval ? guardEval.meta : null,
      roots: ctx.roots,
      scratch: ctx.scratch,
      why: ctx.why,
    });

    let reason = null;
    const decision = await ctx.approve({
      id: callId,
      tool: 'run_command',
      emit: ctx.emit,
      signal: ctx.signal,
      details,
      onBlocked: (r) => (reason = r),
    });
    if (decision === 'deny') {
      return {
        ok: false,
        blocked: true,
        output: reason || deniedWords(ctx, 'The user denied starting this session.'),
        summary: reason ? 'stopped by a prohibition' : readOnlyMode(ctx) ? 'refused in READ mode' : 'denied by user',
      };
    }

    const allowKeys = !!(details.op && keyHit(details.op));
    const writeFence = resolveWriteFence(ctx);
    const policy = buildPolicy({ workspace: ctx.workspace, scratch: ctx.scratch, roots: ctx.roots, writeFence, allowKeys, readOnly: readOnlyMode(ctx) });
    const outcome = ctx.outcome || (ctx.approve && ctx.approve.outcome) || null;
    let win = null;
    if (outcome) {
      try {
        win = await outcome.before(callId, { tool: 'run_command', details, background: true });
      } catch {
        win = null;
      }
    }

    let res;
    try {
      res = await ctx.client.session(
        {
          action: 'start',
          cmd,
          cwd,
          env,
          policy,
          ...(args.direct === true ? { direct: true } : {}),
          ...(args.wait_for ? { wait_for: String(args.wait_for) } : {}),
          ...(args.timeout_ms ? { timeout_ms: clampWaitTimeout(args.timeout_ms) } : {}),
          ...(ctx.turnId ? { turn_id: ctx.turnId } : {}),
        },
        { signal: ctx.signal },
      );
    } catch (err) {
      recordMetric(ctx, { kind: 'session', ok: false });
      if (win) {
        try {
          await outcome.after(callId, { signal: ctx.signal });
        } catch {
          /* preserve the launch error */
        }
      }
      return { ok: false, output: `error: ${err?.message || err}`, summary: 'session did not start' };
    }

    const sid = res && res.id ? res.id : null;
    if (owned && sid && !res.exited) owned.set(sid, { scope, turnId: ctx.turnId || null });

    let outcomeNote = '';
    if (win) {
      try {
        outcomeNote = (await outcome.after(callId, { signal: ctx.signal })) || '';
      } catch {
        outcomeNote = '';
      }
    }

    const running = !res.exited;
    const body = `${res.text || ''}${outcomeNote}`;
    const output = `session ${sid} (${running ? 'running' : `exit ${res.exit_code}`})${sessionNotes(res)}${body ? `\n${body}` : ''}`;
    recordMetric(ctx, { kind: 'session', ok: true, rawBytes: res.read_bytes, returnedBytes: Buffer.byteLength(output) });
    return {
      ok: true,
      session_id: sid,
      running,
      matched: !!res.matched,
      exit_code: res.exit_code ?? null,
      output,
      summary: `session ${sid}`,
      raw: res,
    };
  }

  const sessionId = String(args.session_id || args.id || '').trim();
  if (!sessionId) return { ok: false, output: `error: session ${action} requires session_id`, summary: 'missing session_id' };
  if (owned) {
    const owner = owned.get(sessionId);
    if (!owner || owner.scope !== scope) {
      return { ok: false, output: `error: unknown session_id "${sessionId}"`, summary: 'unknown session' };
    }
  }

  let tailLines;
  const peek = action === 'read' && (args.peek === true || args.cursor != null || args.max_bytes != null);
  if (peek && args.cursor != null && (!Number.isSafeInteger(args.cursor) || args.cursor < 0)) {
    return { ok: false, output: 'error: cursor must be a non-negative integer', summary: 'bad cursor' };
  }
  if (peek && args.max_bytes != null && (!Number.isInteger(args.max_bytes) || args.max_bytes < 4 || args.max_bytes > 1048576)) {
    return { ok: false, output: 'error: max_bytes must be an integer from 4 to 1048576', summary: 'bad max_bytes' };
  }
  if (action === 'read' && args.tail_lines !== undefined && args.tail_lines !== null) {
    const n = Number(args.tail_lines);
    if (!Number.isInteger(n) || n < 0) {
      return { ok: false, output: 'error: tail_lines must be a non-negative integer', summary: 'bad tail_lines' };
    }
    tailLines = n;
  }
  const grepPattern =
    action === 'read' && args.grep !== undefined && args.grep !== null && String(args.grep) !== ''
      ? String(args.grep)
      : undefined;

  let sigName;
  if (action === 'signal') {
    sigName = args.signal != null && String(args.signal).trim() ? String(args.signal).trim().toUpperCase() : 'SIGINT';
    if (!['SIGINT', 'SIGTERM', 'SIGKILL'].includes(sigName)) {
      return { ok: false, output: 'error: signal must be one of SIGINT, SIGTERM, SIGKILL', summary: 'bad signal' };
    }
  }

  let res;
  try {
    res = await ctx.client.session(
      {
        action,
        id: sessionId,
        ...(peek ? { peek: true } : {}),
        ...(peek && args.cursor != null ? { cursor: args.cursor } : {}),
        ...(peek && args.max_bytes != null ? { max_bytes: args.max_bytes } : {}),
        ...(args.input != null ? { input: String(args.input) } : {}),
        ...(action === 'write' && args.eof ? { eof: true } : {}),
        ...(sigName ? { signal: sigName } : {}),
        ...(args.wait_for ? { wait_for: String(args.wait_for) } : {}),
        ...(args.timeout_ms ? { timeout_ms: clampWaitTimeout(args.timeout_ms) } : {}),
        ...(tailLines !== undefined ? { tail_lines: tailLines } : {}),
        ...(grepPattern !== undefined ? { grep: grepPattern } : {}),
      },
      { signal: ctx.signal },
    );
  } catch (err) {
    recordMetric(ctx, { kind: 'session', ok: false });
    return { ok: false, output: `error: ${(err && err.message) || err}`, summary: `session ${action} error` };
  }
  const running = !res.exited;
  if (owned && (action === 'kill' || (!running && !peek))) owned.delete(sessionId);

  const state = running ? 'running' : `exit ${res.exit_code ?? 0}`;
  const noteLine = res.signal_note ? `\n[${res.signal_note}]` : '';
  const output = `session ${res.id || sessionId} (${state})${sessionNotes(res, peek)}${noteLine}${res.text ? `\n${res.text}` : ''}`;
  recordMetric(ctx, { kind: 'session', ok: true, rawBytes: res.read_bytes, returnedBytes: Buffer.byteLength(output) });
  return {
    ok: true,
    session_id: res.id || sessionId,
    running,
    matched: !!res.matched,
    exit_code: res.exit_code ?? null,
    output,
    summary: `session ${action}`,
    raw: res,
  };
}
