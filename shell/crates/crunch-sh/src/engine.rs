use std::collections::HashMap;
use std::ffi::OsString;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crunch_proc::AbortHandle;
use deno_task_shell::{
    execute_with_pipes, pipe, KillSignal, ShellPipeReader, ShellState, SignalKind,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{Notify, Semaphore};

use crate::ast;
use crate::builtins::{build_custom_commands, ExecCtx, ExecStats};
use crate::cache::WorkspaceCache;
use crate::capture::{Captured, Completed, Config, OutputMode};
use crate::output;
use crate::policy::{AccessPolicy, PathAccess};
use crate::session::SessionManager;

#[derive(Clone, Debug, Default, Deserialize)]
pub struct RunParams {
    pub cmd: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub policy: Option<AccessPolicy>,
    #[serde(default)]
    pub compact: Option<bool>,
    #[serde(default)]
    pub max_output_bytes: Option<usize>,
    #[serde(default)]
    pub spill_dir: Option<PathBuf>,
    #[serde(default)]
    pub turn_id: Option<String>,
    #[serde(default)]
    pub detach_on_timeout: Option<bool>,
    #[serde(default)]
    pub search_limits: crate::search_args::SearchLimits,
    #[serde(default)]
    pub output_mode: OutputMode,
    #[serde(skip)]
    pub dag_dir: Option<PathBuf>,
}

#[derive(Clone, Debug, Serialize)]
pub struct RunOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub text: String,
    pub raw_bytes: usize,
    pub elapsed_ms: u128,
    pub used_builtin: bool,
    pub used_external: bool,
    pub reaped_helpers: usize,
    pub timed_out: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spilled_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detached_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detached_pid: Option<u32>,
    #[serde(skip)]
    pub dag_path: Option<PathBuf>,
}

fn quick_error(start: Instant, msg: &str, exit_code: i32) -> RunOutput {
    let stderr = if msg.ends_with('\n') {
        msg.to_string()
    } else {
        format!("{msg}\n")
    };
    let raw_bytes = stderr.len();
    RunOutput {
        exit_code,
        stdout: String::new(),
        stderr: stderr.clone(),
        text: stderr,
        raw_bytes,
        elapsed_ms: start.elapsed().as_millis(),
        used_builtin: true,
        used_external: false,
        reaped_helpers: 0,
        timed_out: false,
        spilled_path: None,
        detached_session_id: None,
        detached_pid: None,
        dag_path: None,
    }
}

pub fn resolve_cwd(raw: Option<&str>) -> Result<PathBuf, String> {
    let base = std::env::current_dir().map_err(|e| format!("current_dir failed: {e}"))?;
    match raw {
        None => Ok(base),
        Some(s) if s.trim().is_empty() => Ok(base),
        Some(s) => Ok(crate::policy::lexical_clean(&crate::policy::resolve_arg_path(
            &base, s,
        ))),
    }
}

pub async fn run_command(
    params: RunParams,
    abort: AbortHandle,
    cancel_notify: Arc<Notify>,
) -> RunOutput {
    run_command_with_cache(params, abort, cancel_notify, WorkspaceCache::new()).await
}

/// Runs a command with optional promotion to a background `session` when `detach_on_timeout` is set.
/// Built-in and redirected commands stay inside the policy-enforced engine with partial output retention.
pub async fn run_command_with_detach(
    params: RunParams,
    abort: AbortHandle,
    cancel_notify: Arc<Notify>,
    cache: Arc<WorkspaceCache>,
    sessions: Arc<SessionManager>,
) -> RunOutput {
    if !params.detach_on_timeout.unwrap_or(false) {
        return run_command_with_cache(params, abort, cancel_notify, cache).await;
    }
    let Some(timeout_ms) = params.timeout_ms else {
        return run_command_with_cache(params, abort, cancel_notify, cache).await;
    };

    let start = Instant::now();
    let policy = Arc::new(params.policy.clone().unwrap_or_default());
    let resolved_cwd = match resolve_cwd(params.cwd.as_deref()) {
        Ok(p) => p,
        Err(e) => return quick_error(start, &e, 1),
    };
    let resolved_cwd = match policy.check_abs_path(&resolved_cwd, PathAccess::List) {
        Ok(p) => p,
        Err(msg) => return quick_error(start, &msg, 1),
    };
    if !resolved_cwd.is_dir() {
        return quick_error(
            start,
            &format!("cwd is not an existing directory: {}", resolved_cwd.display()),
            1,
        );
    }

    let (_, info) = match ast::inspect_command(&params.cmd, &resolved_cwd, params.env.as_ref()) {
        Ok(pair) => pair,
        Err(e) => return quick_error(start, &e, 2),
    };

    // Commands using built-ins or shell redirections remain in the guarded shell engine.
    if info.has_builtin || !info.redirects.is_empty() {
        return run_command_with_cache(params, abort, cancel_notify, cache).await;
    }

    let spill_dir = params.spill_dir.clone().or_else(|| {
        params
            .env
            .as_ref()
            .and_then(|e| e.get("CRUNCH_SCRATCH"))
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("CRUNCH_SCRATCH").map(PathBuf::from))
    });
    let cmd = params.cmd.clone();
    let cwd_for_run = resolved_cwd.clone();
    let env_for_run = params.env.clone();
    let turn_id = params.turn_id.clone();
    let abort_run = abort.clone();
    let sessions_run = sessions.clone();

    let res = tokio::task::spawn_blocking(move || {
        sessions_run.run_or_detach(
            &cmd,
            &cwd_for_run,
            env_for_run.as_ref(),
            turn_id,
            Duration::from_millis(timeout_ms),
            &abort_run,
        )
    })
    .await;

    let outcome = match res {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => return quick_error(start, &e, 1),
        Err(e) => return quick_error(start, &format!("detach task error: {e}"), 1),
    };
    let (raw_text, exit_code, timed_out, detached) = (
        outcome.text,
        outcome.exit_code,
        outcome.timed_out,
        outcome.detached,
    );

    let raw_bytes = raw_text.len();
    let mut clean_out = output::strip_ansi(&raw_text);
    if params.compact.unwrap_or(false) {
        clean_out = output::fold_compact(&clean_out);
    }
    let cap = params
        .max_output_bytes
        .unwrap_or(output::DEFAULT_RUN_MAX_OUTPUT_BYTES);
    let capped = output::cap_output(clean_out.clone(), cap, spill_dir.as_deref());

    if !info.read_only {
        cache.invalidate_under(&resolved_cwd);
        if let Some(ref ws) = policy.workspace {
            cache.invalidate_under(ws);
        }
    }

    let (detached_session_id, detached_pid) = match detached {
        Some((sid, pid)) => (Some(sid), Some(pid)),
        None => (None, None),
    };

    RunOutput {
        exit_code,
        stdout: if params.output_mode == OutputMode::Preview { String::new() } else { clean_out },
        stderr: String::new(),
        text: capped.text,
        raw_bytes,
        elapsed_ms: start.elapsed().as_millis(),
        used_builtin: false,
        used_external: true,
        reaped_helpers: 0,
        timed_out,
        spilled_path: capped
            .spilled_path
            .map(|p| p.to_string_lossy().into_owned()),
        detached_session_id,
        detached_pid,
        dag_path: None,
    }
}

pub async fn run_command_with_cache(
    params: RunParams,
    abort: AbortHandle,
    cancel_notify: Arc<Notify>,
    cache: Arc<WorkspaceCache>,
) -> RunOutput {
    let start = Instant::now();
    let policy = Arc::new(params.policy.unwrap_or_default());

    let resolved_cwd = match resolve_cwd(params.cwd.as_deref()) {
        Ok(p) => p,
        Err(e) => return quick_error(start, &e, 1),
    };
    let resolved_cwd = match policy.check_abs_path(&resolved_cwd, PathAccess::List) {
        Ok(p) => p,
        Err(msg) => return quick_error(start, &msg, 1),
    };
    if !resolved_cwd.is_dir() {
        return quick_error(
            start,
            &format!("cwd is not an existing directory: {}", resolved_cwd.display()),
            1,
        );
    }

    let (list, info) = match ast::inspect_command(&params.cmd, &resolved_cwd, params.env.as_ref()) {
        Ok(pair) => pair,
        Err(e) => return quick_error(start, &e, 2),
    };

    // Enforce policy on shell redirections before executing.
    for redir in &info.redirects {
        if redir.is_null {
            continue;
        }
        let access = if redir.kind == "read" {
            PathAccess::Read
        } else {
            PathAccess::Write
        };
        if redir.is_dynamic {
            if matches!(access, PathAccess::Write) && policy.write_fence.is_some() {
                return quick_error(
                    start,
                    "[blocked by write_fence: dynamic redirection is not allowed under write_fence]",
                    1,
                );
            }
            continue;
        }
        if let Some(ref target) = redir.target {
            if let Err(msg) = policy.check_abs_path(Path::new(target), access) {
                return quick_error(start, &msg, 1);
            }
        }
    }

    #[cfg(windows)]
    let mut list = list;
    #[cfg(windows)]
    ast::uppercase_var_names(&mut list);

    let stats = Arc::new(ExecStats::default());
    if info.has_builtin {
        stats.used_builtin.store(true, Ordering::Relaxed);
    }
    if !info.externals.is_empty() {
        stats.used_external.store(true, Ordering::Relaxed);
    }

    let mut env_vars = crunch_proc::cached_process_env();
    if let Some(ref extra) = params.env {
        for (k, v) in extra {
            #[cfg(windows)]
            {
                let stale = env_vars
                    .keys()
                    .find(|existing| existing.to_string_lossy().eq_ignore_ascii_case(k))
                    .cloned();
                if let Some(sk) = stale {
                    env_vars.remove(&sk);
                }
            }
            env_vars.insert(OsString::from(k), OsString::from(v));
        }
    }

    let spill_dir = params.spill_dir.or_else(|| {
        params
            .env
            .as_ref()
            .and_then(|e| e.get("CRUNCH_SCRATCH"))
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("CRUNCH_SCRATCH").map(PathBuf::from))
    });

    let deadline = params
        .timeout_ms
        .map(|ms| Instant::now() + Duration::from_millis(ms));
    let handle = tokio::runtime::Handle::current();
    let stats_run = stats.clone();
    let abort_run = abort.clone();
    let policy_run = policy.clone();
    let cache_run = cache.clone();
    let timeout_ms = params.timeout_ms;

    let write_redirect_targets: Vec<PathBuf> = info
        .redirects
        .iter()
        .filter(|r| !r.is_null && (r.kind == "write" || r.kind == "append"))
        .filter_map(|r| r.target.as_ref().map(PathBuf::from))
        .collect();
    let cmd_read_only = info.read_only;
    let cwd_for_inval = resolved_cwd.clone();

    let capture = Config {
        mode: params.output_mode,
        limit: params
            .max_output_bytes
            .unwrap_or(output::DEFAULT_RUN_MAX_OUTPUT_BYTES),
        compact: params.compact.unwrap_or(false),
        scratch: spill_dir,
    };
    let exec_res = tokio::task::spawn_blocking(move || -> Result<(i32, Completed), String> {
        let local = tokio::task::LocalSet::new();
        handle.block_on(local.run_until(async move {
            let ctx = ExecCtx {
                stats: stats_run.clone(),
                policy: policy_run,
                abort: abort_run.clone(),
                cache: cache_run,
                search_limits: params.search_limits,
            };
            let custom_commands = build_custom_commands(&ctx, &info, deadline);
            let kill_signal = KillSignal::default();
            let state =
                ShellState::new(env_vars, resolved_cwd, custom_commands, kill_signal.clone());

            let stdin = open_null_stdin();
            let (stdout_r, stdout_w) = pipe();
            let (stderr_r, stderr_w) = pipe();
            let drain = |pipe, config: Config| {
                tokio::task::spawn_blocking(move || {
                    Captured::read(crate::builtins::PipeReadAdapter(pipe), config)
                })
            };
            let mut stdout_config = capture.clone();
            if stdout_config.scratch.is_none() {
                // A DAG still needs the complete stdout even without a preview spill directory.
                stdout_config.scratch = params.dag_dir.clone();
            }
            let stdout_handle = drain(stdout_r, stdout_config);
            let stderr_handle = drain(stderr_r, capture.clone());

            // Cancel watcher: wakes on explicit cancel notification.
            let ks_cancel = kill_signal.clone();
            let ab_cancel = abort_run.clone();
            let st_cancel = stats_run.clone();
            let notify_clone = cancel_notify.clone();
            let cancel_task = tokio::task::spawn_local(async move {
                let notified = notify_clone.notified();
                if !ab_cancel.is_aborted() {
                    notified.await;
                }
                st_cancel.timed_out.store(true, Ordering::Relaxed);
                ab_cancel.trigger();
                ks_cancel.send(SignalKind::SIGKILL);
            });

            // Timeout watcher: trigger abort first so streaming external commands finish flushing
            // partial stdout/stderr into pipes before SIGKILL cancels shell builtins.
            let timer_task = timeout_ms.map(|ms| {
                let ks = kill_signal.clone();
                let ab = abort_run.clone();
                let st = stats_run.clone();
                tokio::task::spawn_local(async move {
                    tokio::time::sleep(Duration::from_millis(ms)).await;
                    st.timed_out.store(true, Ordering::Relaxed);
                    ab.trigger();
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    ks.send(SignalKind::SIGKILL);
                })
            });

            let exec_fut = execute_with_pipes(list, state, stdin, stdout_w, stderr_w);
            let code = if let Some(ms) = timeout_ms {
                match tokio::time::timeout(Duration::from_millis(ms.saturating_add(1000)), exec_fut)
                    .await
                {
                    Ok(c) => {
                        if stats_run.timed_out.load(Ordering::Relaxed) || abort_run.is_aborted() {
                            124
                        } else {
                            c
                        }
                    }
                    Err(_) => {
                        stats_run.timed_out.store(true, Ordering::Relaxed);
                        abort_run.trigger();
                        kill_signal.send(SignalKind::SIGKILL);
                        124
                    }
                }
            } else {
                let c = exec_fut.await;
                if abort_run.is_aborted() {
                    124
                } else {
                    c
                }
            };

            cancel_task.abort();
            if let Some(t) = timer_task {
                t.abort();
            }

            let (stdout, stderr) = tokio::join!(stdout_handle, stderr_handle);
            let stdout = stdout
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            let stderr = stderr
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            Ok((
                code,
                stdout.finish(stderr, &capture, params.dag_dir.as_deref()),
            ))
        }))
    })
    .await;

    let (
        exit_code,
        Completed {
            bytes: raw_bytes,
            stdout: clean_out,
            stderr: clean_err,
            capped,
            dag_path,
        },
    ) = match exec_res {
        Ok(Ok(pair)) => pair,
        Ok(Err(e)) => return quick_error(start, &e, 1),
        Err(e) => return quick_error(start, &format!("execution join error: {e}"), 1),
    };

    let used_external = stats.used_external.load(Ordering::Relaxed);
    for t in &write_redirect_targets {
        cache.invalidate_path(t);
    }
    if used_external && !cmd_read_only {
        cache.invalidate_under(&cwd_for_inval);
        if let Some(ref ws) = policy.workspace {
            cache.invalidate_under(ws);
        }
    }

    RunOutput {
        exit_code,
        stdout: clean_out,
        stderr: clean_err,
        text: capped.text,
        raw_bytes,
        elapsed_ms: start.elapsed().as_millis(),
        used_builtin: stats.used_builtin.load(Ordering::Relaxed),
        used_external,
        reaped_helpers: stats.reaped_helpers.load(Ordering::Relaxed),
        timed_out: stats.timed_out.load(Ordering::Relaxed),
        spilled_path: capped
            .spilled_path
            .map(|p| p.to_string_lossy().into_owned()),
        detached_session_id: None,
        detached_pid: None,
        dag_path,
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct BatchJobParam {
    pub cmd: String,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub after: Option<Vec<String>>,
    #[serde(default)]
    pub after_any: Option<Vec<String>>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub max_output_bytes: Option<usize>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct BatchParams {
    #[serde(default)]
    pub cmds: Option<Vec<String>>,
    #[serde(default)]
    pub jobs: Option<Vec<BatchJobParam>>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub batch_timeout_ms: Option<u64>,
    #[serde(default)]
    pub output_mode: OutputMode,
    #[serde(default)]
    pub max_concurrency: Option<usize>,
    #[serde(default)]
    pub fail_fast: Option<bool>,
    #[serde(default)]
    pub max_output_bytes: Option<usize>,
    #[serde(default)]
    pub compact: Option<bool>,
    #[serde(default)]
    pub policy: Option<AccessPolicy>,
    #[serde(default)]
    pub spill_dir: Option<PathBuf>,
    #[serde(default)]
    pub turn_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BatchOutput {
    pub results: Vec<RunOutput>,
    pub text: String,
    pub raw_bytes: usize,
    pub total_elapsed_ms: u128,
    pub failed_count: usize,
    pub timed_out: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spilled_path: Option<String>,
}

const MAX_DAG_OUT_VAR_BYTES: usize = 32 * 1024;

fn sanitize_dag_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(format!("invalid job id '{raw}': use [A-Za-z0-9_-]+"));
    }
    Ok(trimmed.to_string())
}

fn env_var_suffix(id: &str) -> String {
    id.replace('-', "_")
}

#[allow(dead_code)]
pub async fn run_batch(
    params: BatchParams,
    abort: AbortHandle,
    cancel_notify: Arc<Notify>,
) -> Result<BatchOutput, String> {
    run_batch_with_cache(params, abort, cancel_notify, WorkspaceCache::new()).await
}

pub async fn run_batch_with_cache(
    params: BatchParams,
    abort: AbortHandle,
    cancel_notify: Arc<Notify>,
    cache: Arc<WorkspaceCache>,
) -> Result<BatchOutput, String> {
    let limit = params.batch_timeout_ms;
    let batch = execute_batch(params, abort.clone(), cancel_notify.clone(), cache);
    let Some(limit) = limit else {
        return batch.await;
    };
    tokio::pin!(batch);
    match tokio::time::timeout(Duration::from_millis(limit), &mut batch).await {
        Ok(result) => result,
        Err(_) => {
            // Let workers flush partial output and reap their own children before replying.
            abort.trigger();
            cancel_notify.notify_waiters();
            let mut result = batch.await?;
            result.timed_out = true;
            Ok(result)
        }
    }
}
// Cancellation flows from the batch to each job. A job timer must never set the parent flag.
async fn run_batch_job(
    params: RunParams,
    parent: AbortHandle,
    cancel_notify: Arc<Notify>,
    cache: Arc<WorkspaceCache>,
) -> RunOutput {
    let cancelled = cancel_notify.notified();
    if parent.is_aborted() {
        return quick_error(Instant::now(), "batch cancelled", 125);
    }
    let abort = AbortHandle::new();
    let notify = Arc::new(Notify::new());
    let job = run_command_with_cache(params, abort.clone(), notify.clone(), cache);
    tokio::pin!(job);
    tokio::select! {
        biased;
        _ = cancelled => {
            abort.trigger();
            notify.notify_waiters();
            job.await
        }
        output = &mut job => output,
    }
}

async fn execute_batch(
    params: BatchParams,
    abort: AbortHandle,
    cancel_notify: Arc<Notify>,
    cache: Arc<WorkspaceCache>,
) -> Result<BatchOutput, String> {
    let start = Instant::now();
    let mut job_list: Vec<BatchJobParam> = Vec::new();
    if let Some(cmds) = params.cmds {
        for cmd in cmds {
            job_list.push(BatchJobParam {
                cmd,
                id: None,
                after: None,
                after_any: None,
                cwd: params.cwd.clone(),
                timeout_ms: params.timeout_ms,
                max_output_bytes: None,
            });
        }
    }
    if let Some(jobs) = params.jobs {
        for j in jobs {
            job_list.push(BatchJobParam {
                cmd: j.cmd,
                id: j.id,
                after: j.after,
                after_any: j.after_any,
                cwd: j.cwd.or_else(|| params.cwd.clone()),
                timeout_ms: j.timeout_ms.or(params.timeout_ms),
                max_output_bytes: j.max_output_bytes,
            });
        }
    }
    if job_list.is_empty() {
        return Err("run_batch requires non-empty `cmds` or `jobs`".to_string());
    }

    let has_dag = job_list.iter().any(|j| {
        j.id.is_some()
            || j.after.as_ref().is_some_and(|v| !v.is_empty())
            || j.after_any.as_ref().is_some_and(|v| !v.is_empty())
    });

    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let concurrency = params.max_concurrency.unwrap_or(cpus).clamp(1, 32);
    let sem = Arc::new(Semaphore::new(concurrency));
    let fail_fast = params.fail_fast.unwrap_or(false);
    let failed_flag = Arc::new(AtomicBool::new(false));
    let compact = params.compact.unwrap_or(false);
    let mode = params.output_mode;
    let budget = params
        .max_output_bytes
        .unwrap_or(output::DEFAULT_BATCH_MAX_OUTPUT_BYTES);
    let job_budget = if mode == OutputMode::Preview {
        budget
    } else {
        0
    };
    let shared_env = params.env;
    let shared_policy = params.policy;
    let spill_dir = params.spill_dir.or_else(|| {
        shared_env
            .as_ref()
            .and_then(|e| e.get("CRUNCH_SCRATCH"))
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("CRUNCH_SCRATCH").map(PathBuf::from))
    });

    let mut results: Vec<RunOutput> = if has_dag {
        run_dag_jobs(
            &job_list,
            concurrency,
            fail_fast,
            failed_flag,
            compact,
            mode,
            job_budget,
            shared_env,
            shared_policy,
            spill_dir.clone(),
            abort,
            cancel_notify,
            cache,
        )
        .await?
    } else {
        let mut handles = Vec::with_capacity(job_list.len());
        for job in &job_list {
            let abort_c = abort.clone();
            let notify_c = cancel_notify.clone();
            let failed_c = failed_flag.clone();
            let job_cmd = job.cmd.clone();
            let job_cwd = job.cwd.clone();
            let job_timeout = job.timeout_ms;
            let cap = job.max_output_bytes.unwrap_or(job_budget);
            let dir = spill_dir.clone();
            let env_c = shared_env.clone();
            let policy_c = shared_policy.clone();
            let cache_c = cache.clone();

            let permit = match sem.clone().acquire_owned().await {
                Ok(p) => p,
                Err(_) => {
                    handles.push(tokio::spawn(async {
                        quick_error(Instant::now(), "batch cancelled", 125)
                    }));
                    continue;
                }
            };

            if abort_c.is_aborted() || (fail_fast && failed_c.load(Ordering::Acquire)) {
                drop(permit);
                handles.push(tokio::spawn(async {
                    quick_error(Instant::now(), "batch cancelled", 125)
                }));
                continue;
            }

            handles.push(tokio::spawn(async move {
                let _permit = permit;
                let res = run_batch_job(
                    RunParams {
                        cmd: job_cmd,
                        cwd: job_cwd,
                        env: env_c,
                        timeout_ms: job_timeout,
                        policy: policy_c,
                        compact: Some(compact),
                        max_output_bytes: Some(cap),
                        spill_dir: dir,
                        output_mode: mode,
                        ..Default::default()
                    },
                    abort_c.clone(),
                    notify_c.clone(),
                    cache_c,
                )
                .await;
                if fail_fast && (res.exit_code != 0 || res.timed_out) {
                    failed_c.store(true, Ordering::Release);
                    abort_c.trigger();
                    notify_c.notify_waiters();
                }
                res
            }));
        }

        let mut out_vec = Vec::with_capacity(handles.len());
        for h in handles {
            let out = h.await.unwrap_or_else(|e| {
                quick_error(Instant::now(), &format!("batch task error: {e}"), 1)
            });
            out_vec.push(out);
        }
        out_vec
    };

    let total_elapsed_ms = start.elapsed().as_millis();
    let failed_count = results
        .iter()
        .filter(|r| r.exit_code != 0 || r.timed_out)
        .count();

    let footer = format!(
        "\n[batch: {} jobs · {} failed · {}ms]\n",
        results.len(),
        failed_count,
        total_elapsed_ms
    );
    let mut combined = String::new();
    let mut body_ranges = Vec::with_capacity(results.len());
    for (idx, (job, res)) in job_list.iter().zip(&results).enumerate() {
        if idx > 0 {
            combined.push('\n');
        }
        let label = match &job.id {
            Some(id) => format!("[{}:{id}]", idx + 1),
            None => format!("[{}]", idx + 1),
        };
        combined.push_str(&format!("=== {label} {} ===\n", job.cmd));
        let start = combined.len();
        combined.push_str(&res.text);
        body_ranges.push(start..combined.len());
        if !combined.ends_with('\n') {
            combined.push('\n');
        }
        combined.push_str(&format!(
            "[exit {} · {}ms]\n",
            res.exit_code, res.elapsed_ms
        ));
    }
    combined.push_str(&footer);
    let text_children_len: usize = results.iter().map(|r| r.text.len()).sum();
    let raw_children_len: usize = results.iter().map(|r| r.raw_bytes).sum();
    let overhead = combined.len().saturating_sub(text_children_len);
    let raw_bytes = raw_children_len.saturating_add(overhead);
    let has_spills = results.iter().any(|r| r.spilled_path.is_some());
    let overflow = budget != 0 && combined.len() > budget;
    let mut capped = if has_spills {
        let saved = spill_dir
            .as_deref()
            .and_then(|dir| save_batch_report(dir, &combined, &body_ranges, &results).ok());
        if budget == 0 {
            output::CappedText {
                text: combined,
                spilled_path: saved,
            }
        } else {
            output::cap_preview(combined, budget, raw_bytes, saved)
        }
    } else {
        output::cap_output(combined, budget, spill_dir.as_deref())
    };
    if mode == OutputMode::Preview {
        if overflow {
            // Keep every exit code visible and surface failed jobs before verbose successes.
            let codes = results
                .iter()
                .map(|r| r.exit_code.to_string())
                .collect::<Vec<_>>()
                .join(",");
            let mut preview = format!("{}[exit codes: {codes}]\n", footer.trim_start());
            let mut order: Vec<_> = (0..results.len()).collect();
            order.sort_by_key(|&i| results[i].exit_code == 0 && !results[i].timed_out);
            for i in order {
                let r = &results[i];
                let title = format!("[{}] {} [exit {}]\n", i + 1, job_list[i].cmd, r.exit_code);
                let remaining = budget.saturating_sub(preview.len());
                if remaining < 24 {
                    break;
                }
                let title = output::truncate_utf8_fence_safe(&title, (remaining / 3).max(24));
                let body = output::cap_output(
                    r.text.clone(),
                    remaining.saturating_sub(title.len()).max(1),
                    None,
                );
                preview.push_str(&title);
                preview.push_str(&body.text);
                if !preview.ends_with('\n') {
                    preview.push('\n');
                }
            }
            capped.text = output::truncate_utf8_fence_safe(&preview, budget);
        }
        for result in &mut results {
            result.stdout = String::new();
            result.stderr = String::new();
            result.text = String::new();
        }
    }

    Ok(BatchOutput {
        results,
        text: capped.text,
        raw_bytes,
        total_elapsed_ms,
        failed_count,
        timed_out: false,
        spilled_path: capped
            .spilled_path
            .map(|p| p.to_string_lossy().into_owned()),
    })
}

// Replace per-job previews with their complete output without loading those files into RAM.
fn save_batch_report(
    dir: &Path,
    combined: &str,
    ranges: &[std::ops::Range<usize>],
    results: &[RunOutput],
) -> std::io::Result<PathBuf> {
    use std::io::Write;
    output::write_spill(dir, |file| {
        let mut at = 0;
        for (range, res) in ranges.iter().zip(results) {
            if let Some(saved) = &res.spilled_path {
                file.write_all(&combined.as_bytes()[at..range.start])?;
                std::io::copy(&mut File::open(saved)?, file)?;
                at = range.end;
            }
        }
        file.write_all(&combined.as_bytes()[at..])
    })
}

#[allow(clippy::too_many_arguments)]
async fn run_dag_jobs(
    job_list: &[BatchJobParam],
    concurrency: usize,
    fail_fast: bool,
    failed_flag: Arc<AtomicBool>,
    compact: bool,
    mode: OutputMode,
    job_budget: usize,
    shared_env: Option<HashMap<String, String>>,
    shared_policy: Option<AccessPolicy>,
    spill_dir: Option<PathBuf>,
    abort: AbortHandle,
    cancel_notify: Arc<Notify>,
    cache: Arc<WorkspaceCache>,
) -> Result<Vec<RunOutput>, String> {
    let n = job_list.len();
    let mut ids: Vec<String> = Vec::with_capacity(n);
    let mut id_to_idx: HashMap<String, usize> = HashMap::new();
    let mut variable_names = std::collections::HashSet::new();
    for (i, j) in job_list.iter().enumerate() {
        let id = match &j.id {
            Some(raw) => sanitize_dag_id(raw)?,
            None => format!("j{}", i + 1),
        };
        if id_to_idx.insert(id.clone(), i).is_some() {
            return Err(format!("duplicate job id '{id}' in run_batch DAG"));
        }
        let suffix = env_var_suffix(&id);
        #[cfg(windows)]
        let suffix = suffix.to_ascii_uppercase();
        if !variable_names.insert(suffix) {
            return Err(format!(
                "job id '{id}' would overwrite another job's output variables"
            ));
        }
        ids.push(id);
    }

    // Build dependency lists and check for unknown IDs or cycles (Kahn's algorithm).
    let mut deps_ok: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut deps_any: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut in_deg: Vec<usize> = vec![0; n];
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];

    for (i, j) in job_list.iter().enumerate() {
        if let Some(ref list) = j.after {
            for dep_id in list {
                let Some(&dep_idx) = id_to_idx.get(dep_id) else {
                    return Err(format!("job '{}' depends on unknown id '{dep_id}'", ids[i]));
                };
                if dep_idx == i {
                    return Err(format!("job '{}' cannot depend on itself", ids[i]));
                }
                deps_ok[i].push(dep_idx);
                adj[dep_idx].push(i);
                in_deg[i] += 1;
            }
        }
        if let Some(ref list) = j.after_any {
            for dep_id in list {
                let Some(&dep_idx) = id_to_idx.get(dep_id) else {
                    return Err(format!("job '{}' depends on unknown id '{dep_id}'", ids[i]));
                };
                if dep_idx == i {
                    return Err(format!("job '{}' cannot depend on itself", ids[i]));
                }
                deps_any[i].push(dep_idx);
                adj[dep_idx].push(i);
                in_deg[i] += 1;
            }
        }
    }

    let mut q: std::collections::VecDeque<usize> = in_deg
        .iter()
        .enumerate()
        .filter(|(_, &d)| d == 0)
        .map(|(i, _)| i)
        .collect();
    let mut deg_check = in_deg.clone();
    let mut visited = 0usize;
    while let Some(u) = q.pop_front() {
        visited += 1;
        for &v in &adj[u] {
            deg_check[v] -= 1;
            if deg_check[v] == 0 {
                q.push_back(v);
            }
        }
    }
    if visited != n {
        return Err("run_batch DAG contains a dependency cycle".to_string());
    }

    let dag_file_dir = spill_dir.clone().unwrap_or_else(std::env::temp_dir);
    let mut done_results: Vec<Option<RunOutput>> = vec![None; n];
    let mut out_vars: HashMap<String, String> = HashMap::new();
    let mut started: Vec<bool> = vec![false; n];
    let mut finished_count = 0usize;
    let mut running = 0usize;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(usize, RunOutput)>();

    while finished_count < n {
        let mut launched = false;
        for i in 0..n {
            // Reserve a slot in input order before spawning. Workers must not race to
            // start a later job while a failure or cancellation is still being handled.
            if running >= concurrency {
                break;
            }
            if started[i] {
                continue;
            }
            let ready = deps_ok[i].iter().all(|&d| done_results[d].is_some())
                && deps_any[i].iter().all(|&d| done_results[d].is_some());
            if !ready {
                continue;
            }
            started[i] = true;
            running += 1;
            launched = true;

            // Check if any `after` dependency failed.
            let failed_dep = deps_ok[i].iter().find(|&&d| {
                done_results[d]
                    .as_ref()
                    .is_some_and(|r| r.exit_code != 0 || r.timed_out)
            });
            if let Some(&d) = failed_dep {
                let msg = format!("skipped: upstream job '{}' failed", ids[d]);
                let _ = tx.send((i, quick_error(Instant::now(), &msg, 125)));
                continue;
            }
            if abort.is_aborted() || (fail_fast && failed_flag.load(Ordering::Acquire)) {
                let _ = tx.send((i, quick_error(Instant::now(), "cancelled", 125)));
                continue;
            }

            let mut job_env = shared_env.clone().unwrap_or_default();
            for (k, v) in &out_vars {
                job_env.insert(k.clone(), v.clone());
            }
            let job = job_list[i].clone();
            let dag_dir = (!adj[i].is_empty()).then(|| dag_file_dir.clone());
            let dir = spill_dir.clone();
            let abort_c = abort.clone();
            let notify_c = cancel_notify.clone();
            let failed_c = failed_flag.clone();
            let policy_c = shared_policy.clone();
            let cache_c = cache.clone();
            let tx_c = tx.clone();

            tokio::spawn(async move {
                let needs_file = dag_dir.is_some();
                let mut res = run_batch_job(
                    RunParams {
                        cmd: job.cmd,
                        cwd: job.cwd,
                        env: Some(job_env),
                        timeout_ms: job.timeout_ms,
                        policy: policy_c,
                        compact: Some(compact),
                        max_output_bytes: Some(job.max_output_bytes.unwrap_or(job_budget)),
                        spill_dir: dir,
                        output_mode: mode,
                        dag_dir,
                        ..Default::default()
                    },
                    abort_c.clone(),
                    notify_c.clone(),
                    cache_c,
                )
                .await;
                if needs_file && res.exit_code == 0 && res.dag_path.is_none() {
                    res.exit_code = 1;
                    let msg = "run_batch: failed to save stdout for dependent jobs\n";
                    res.text.insert_str(0, msg);
                    if mode == OutputMode::Full {
                        res.stderr.push_str(msg);
                    }
                }
                if fail_fast && (res.exit_code != 0 || res.timed_out) {
                    failed_c.store(true, Ordering::Release);
                    abort_c.trigger();
                    notify_c.notify_waiters();
                }
                let _ = tx_c.send((i, res));
            });
        }

        if let Some((idx, mut res)) = rx.recv().await {
            running -= 1;
            let suffix = env_var_suffix(&ids[idx]);
            let trimmed_out = res.stdout.trim_end_matches(['\r', '\n']);
            let capped_var = if trimmed_out.len() > MAX_DAG_OUT_VAR_BYTES {
                &trimmed_out[..trimmed_out.floor_char_boundary(MAX_DAG_OUT_VAR_BYTES)]
            } else {
                trimmed_out
            };
            out_vars.insert(format!("OUT_{suffix}"), capped_var.to_string());
            if let Some(out_file) = res.dag_path.take() {
                out_vars.insert(
                    format!("FILE_{suffix}"),
                    out_file.to_string_lossy().replace('\\', "/"),
                );
            }
            if mode == OutputMode::Preview {
                res.stdout = String::new();
            }
            done_results[idx] = Some(res);
            finished_count += 1;
        } else if !launched {
            break;
        }
    }

    Ok(done_results
        .into_iter()
        .map(|o| o.unwrap_or_else(|| quick_error(Instant::now(), "job did not run", 1)))
        .collect())
}

fn open_null_stdin() -> ShellPipeReader {
    let null_path = if cfg!(windows) { "NUL" } else { "/dev/null" };
    match File::open(null_path) {
        Ok(f) => ShellPipeReader::from_std(f),
        Err(_) => {
            let (r, w) = pipe();
            drop(w);
            r
        }
    }
}
