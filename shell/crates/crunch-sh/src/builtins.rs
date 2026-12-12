use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::Path;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Instant;

use crunch_proc::AbortHandle;
use deno_task_shell::{
    EnvChange, ExecuteResult, ShellCommand, ShellCommandContext, ShellPipeReader, ShellPipeWriter,
};
use futures::future::LocalBoxFuture;
use futures::FutureExt;
use grep_matcher::Matcher;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::overrides::OverrideBuilder;

use crate::ast::InspectResult;
use crate::builtins_ext::{AwkCommand, JqCommand, OutlineCommand, SedCommand, SmartDigestCommand};
use crate::builtins_fs::{
    GuardedCpCommand, GuardedMkdirCommand, GuardedMvCommand, GuardedRmCommand, GuardedTouchCommand,
};
use crate::builtins_probe::ProbeCommand;
use crate::builtins_read::{
    search_with_context, DuCommand, FindCommand, GrepCommand, HeadCommand,
    SearchFormat, SliceCommand, StatCommand, TailCommand,
};
use crate::builtins_text::{
    CutCommand, DiffCommand, EnvCommand, NlCommand, PathUtilCommand, PathUtilKind, PrintfCommand,
    SortCommand, TeeCommand, TrCommand, UniqCommand, WhichCommand, XargsCommand,
};
use crate::cache::{SearchInput, WorkspaceCache};
use crate::search_args::{FdArgs, RgArgs, SearchLimits, FD_HELP, RG_HELP};
use crate::policy::{AccessPolicy, PathAccess};

#[derive(Debug, Default)]
pub struct ExecStats {
    pub used_builtin: AtomicBool,
    pub used_external: AtomicBool,
    pub reaped_helpers: AtomicUsize,
    pub timed_out: AtomicBool,
}

#[derive(Clone)]
pub struct ExecCtx {
    pub stats: Arc<ExecStats>,
    pub policy: Arc<AccessPolicy>,
    pub abort: AbortHandle,
    pub cache: Arc<WorkspaceCache>,
    pub search_limits: SearchLimits,
}

pub(crate) fn arg_strings(args: &[OsString]) -> Vec<String> {
    args.iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

pub(crate) async fn write_pipes_async(
    mut stdout: ShellPipeWriter,
    mut stderr: ShellPipeWriter,
    out: Vec<u8>,
    err: Vec<u8>,
) {
    if out.is_empty() && err.is_empty() {
        return;
    }
    let _ = tokio::task::spawn_blocking(move || {
        if !out.is_empty() {
            let _ = stdout.write_all(&out);
        }
        if !err.is_empty() {
            let _ = stderr.write_all(&err);
        }
    })
    .await;
}

pub(crate) struct PipeReadAdapter(pub ShellPipeReader);

impl io::Read for PipeReadAdapter {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.0.read(buf)
    }
}

pub(crate) fn read_pipe_all(reader: &mut ShellPipeReader) -> Vec<u8> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    buf
}

pub fn build_custom_commands(
    ctx: &ExecCtx,
    info: &InspectResult,
    deadline: Option<Instant>,
) -> HashMap<String, Rc<dyn ShellCommand>> {
    let mut map: HashMap<String, Rc<dyn ShellCommand>> = HashMap::new();
    // Read / search built-ins
    map.insert("rg".to_string(), Rc::new(RgCommand { ctx: ctx.clone() }));
    map.insert("grep".to_string(), Rc::new(GrepCommand { ctx: ctx.clone() }));
    map.insert("fd".to_string(), Rc::new(FdCommand { ctx: ctx.clone() }));
    map.insert("find".to_string(), Rc::new(FindCommand { ctx: ctx.clone() }));
    map.insert("cat".to_string(), Rc::new(CatCommand { ctx: ctx.clone() }));
    map.insert("ls".to_string(), Rc::new(LsCommand { ctx: ctx.clone() }));
    map.insert("wc".to_string(), Rc::new(WcCommand { ctx: ctx.clone() }));
    map.insert("head".to_string(), Rc::new(HeadCommand { ctx: ctx.clone() }));
    map.insert("tail".to_string(), Rc::new(TailCommand { ctx: ctx.clone() }));
    map.insert("stat".to_string(), Rc::new(StatCommand { ctx: ctx.clone() }));
    map.insert("du".to_string(), Rc::new(DuCommand { ctx: ctx.clone() }));
    map.insert("slice".to_string(), Rc::new(SliceCommand { ctx: ctx.clone() }));
    map.insert("outline".to_string(), Rc::new(OutlineCommand { ctx: ctx.clone() }));
    map.insert("smart_digest".to_string(), Rc::new(SmartDigestCommand { ctx: ctx.clone() }));
    map.insert("probe".to_string(), Rc::new(ProbeCommand { ctx: ctx.clone() }));
    // Pipe / text / helper built-ins
    map.insert("sed".to_string(), Rc::new(SedCommand { ctx: ctx.clone() }));
    map.insert("jq".to_string(), Rc::new(JqCommand { ctx: ctx.clone() }));
    map.insert("awk".to_string(), Rc::new(AwkCommand { ctx: ctx.clone() }));
    map.insert("sort".to_string(), Rc::new(SortCommand { ctx: ctx.clone() }));
    map.insert("uniq".to_string(), Rc::new(UniqCommand { ctx: ctx.clone() }));
    map.insert("cut".to_string(), Rc::new(CutCommand { ctx: ctx.clone() }));
    map.insert(
        "tr".to_string(),
        Rc::new(TrCommand {
            stats: ctx.stats.clone(),
        }),
    );
    map.insert("nl".to_string(), Rc::new(NlCommand { ctx: ctx.clone() }));
    map.insert("diff".to_string(), Rc::new(DiffCommand { ctx: ctx.clone() }));
    map.insert("xargs".to_string(), Rc::new(XargsCommand { ctx: ctx.clone() }));
    map.insert("tee".to_string(), Rc::new(TeeCommand { ctx: ctx.clone() }));
    map.insert(
        "printf".to_string(),
        Rc::new(PrintfCommand {
            stats: ctx.stats.clone(),
        }),
    );
    map.insert(
        "which".to_string(),
        Rc::new(WhichCommand {
            stats: ctx.stats.clone(),
        }),
    );
    map.insert("env".to_string(), Rc::new(EnvCommand { ctx: ctx.clone() }));
    map.insert(
        "basename".to_string(),
        Rc::new(PathUtilCommand {
            ctx: ctx.clone(),
            kind: PathUtilKind::Basename,
        }),
    );
    map.insert(
        "dirname".to_string(),
        Rc::new(PathUtilCommand {
            ctx: ctx.clone(),
            kind: PathUtilKind::Dirname,
        }),
    );
    map.insert(
        "realpath".to_string(),
        Rc::new(PathUtilCommand {
            ctx: ctx.clone(),
            kind: PathUtilKind::Realpath,
        }),
    );
    // Guarded file mutation built-ins
    map.insert("mkdir".to_string(), Rc::new(GuardedMkdirCommand { ctx: ctx.clone() }));
    map.insert("rm".to_string(), Rc::new(GuardedRmCommand { ctx: ctx.clone() }));
    map.insert("cp".to_string(), Rc::new(GuardedCpCommand { ctx: ctx.clone() }));
    map.insert("mv".to_string(), Rc::new(GuardedMvCommand { ctx: ctx.clone() }));
    map.insert("touch".to_string(), Rc::new(GuardedTouchCommand { ctx: ctx.clone() }));
    // Core shell overrides
    map.insert(
        "[".to_string(),
        Rc::new(BracketTestCommand {
            stats: ctx.stats.clone(),
        }),
    );
    map.insert(
        "cd".to_string(),
        Rc::new(GuardedCdCommand { ctx: ctx.clone() }),
    );
    map.insert(
        "unset".to_string(),
        Rc::new(CaseAwareUnsetCommand {
            stats: ctx.stats.clone(),
        }),
    );

    for alias in &info.builtin_aliases {
        let lower = alias.to_ascii_lowercase();
        if let Some(target) = map.get(&lower).cloned() {
            map.insert(alias.clone(), target);
        }
    }

    for ext_name in &info.externals {
        if !map.contains_key(ext_name) {
            map.insert(
                ext_name.clone(),
                Rc::new(ExternalCommand {
                    command_name: ext_name.clone(),
                    ctx: ctx.clone(),
                    deadline,
                }),
            );
        }
    }

    map
}

// ── ExternalCommand ──────────────────────────────────────────────────────────

struct ExternalCommand {
    command_name: String,
    ctx: ExecCtx,
    deadline: Option<Instant>,
}

impl ShellCommand for ExternalCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_external.store(true, Ordering::Relaxed);
        let command_name = self.command_name.clone();
        let ctx = self.ctx.clone();
        let deadline = self.deadline;

        async move {
            if let Some(code) = context.state.kill_signal().aborted_code() {
                return ExecuteResult::from_exit_code(code);
            }
            let cwd = context.state.cwd().clone();
            let env = context.state.env_vars().clone();
            let args = context.args;
            let stdin_opt = Some(PipeReadAdapter(context.stdin));
            let mut stdout = context.stdout;
            let mut stderr = context.stderr;
            let stats = ctx.stats.clone();
            let abort = ctx.abort.clone();

            let code = tokio::task::spawn_blocking(move || {
                let exe = match crunch_proc::resolve_executable(OsStr::new(&command_name), &cwd, &env) {
                    Ok(p) => p,
                    Err(msg) => {
                        let _ = stderr.write_line(&msg);
                        return if msg.contains("command not found") { 127 } else { 1 };
                    }
                };
                let stderr_shared = Arc::new(std::sync::Mutex::new(stderr));
                let stderr_stream = stderr_shared.clone();
                match crunch_proc::run_external_streaming(
                    &exe,
                    &args,
                    &cwd,
                    &env,
                    stdin_opt,
                    deadline,
                    &abort,
                    move |chunk| {
                        let _ = stdout.write_all(chunk);
                    },
                    move |chunk| {
                        if let Ok(mut w) = stderr_stream.lock() {
                            let _ = w.write_all(chunk);
                        }
                    },
                ) {
                    Ok(ext) => {
                        if ext.reaped_helpers > 0 {
                            stats
                                .reaped_helpers
                                .fetch_add(ext.reaped_helpers, Ordering::Relaxed);
                        }
                        if ext.timed_out {
                            stats.timed_out.store(true, Ordering::Relaxed);
                        }
                        ext.exit_code
                    }
                    Err(msg) => {
                        if let Ok(mut w) = stderr_shared.lock() {
                            let _ = w.write_line(&msg);
                        }
                        1
                    }
                }
            })
            .await
            .unwrap_or(1);

            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── cd & unset ───────────────────────────────────────────────────────────────

struct GuardedCdCommand {
    ctx: ExecCtx,
}

impl ShellCommand for GuardedCdCommand {
    fn execute(&self, mut context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let args = arg_strings(&context.args);
        let cwd = context.state.cwd().clone();
        let target_raw = if args.is_empty() {
            if let Some(ref ws) = self.ctx.policy.workspace {
                ws.to_string_lossy().into_owned()
            } else {
                cwd.to_string_lossy().into_owned()
            }
        } else {
            args[0].clone()
        };

        let resolved = match self.ctx.policy.check_path(&cwd, &target_raw, PathAccess::List) {
            Ok(p) => p,
            Err(msg) => {
                let _ = context.stderr.write_line(&msg);
                return Box::pin(futures::future::ready(ExecuteResult::from_exit_code(1)));
            }
        };
        if !resolved.is_dir() {
            let _ = context
                .stderr
                .write_line(&format!("cd: not a directory: {}", resolved.display()));
            return Box::pin(futures::future::ready(ExecuteResult::from_exit_code(1)));
        }
        Box::pin(futures::future::ready(ExecuteResult::Continue(
            0,
            vec![EnvChange::Cd(resolved)],
            Vec::new(),
        )))
    }
}

struct CaseAwareUnsetCommand {
    stats: Arc<ExecStats>,
}

impl ShellCommand for CaseAwareUnsetCommand {
    fn execute(&self, mut context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.stats.used_builtin.store(true, Ordering::Relaxed);
        let mut after_dashdash = false;
        let mut names = Vec::new();
        for arg in arg_strings(&context.args) {
            if !after_dashdash && arg == "--" {
                after_dashdash = true;
                continue;
            }
            if !after_dashdash && arg.starts_with('-') && arg.len() > 1 {
                for ch in arg[1..].chars() {
                    if ch != 'v' {
                        let _ = context
                            .stderr
                            .write_line(&format!("unset: unsupported flag: -{ch}"));
                        return Box::pin(futures::future::ready(ExecuteResult::from_exit_code(1)));
                    }
                }
                continue;
            }
            names.push(arg);
        }
        let mut changes = Vec::new();
        for name in names {
            #[cfg(windows)]
            {
                let upper = name.to_ascii_uppercase();
                changes.push(EnvChange::UnsetVar(OsString::from(&upper)));
                if upper != name {
                    changes.push(EnvChange::UnsetVar(OsString::from(&name)));
                }
            }
            #[cfg(not(windows))]
            {
                changes.push(EnvChange::UnsetVar(OsString::from(&name)));
            }
        }
        Box::pin(futures::future::ready(ExecuteResult::Continue(
            0,
            changes,
            Vec::new(),
        )))
    }
}

// ── [ (bracket test) ─────────────────────────────────────────────────────────

struct BracketTestCommand {
    stats: Arc<ExecStats>,
}

impl ShellCommand for BracketTestCommand {
    fn execute(&self, mut context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.stats.used_builtin.store(true, Ordering::Relaxed);
        let mut args = arg_strings(&context.args);
        if args.last().map(String::as_str) != Some("]") {
            let _ = context.stderr.write_line("[: missing ']'");
            return Box::pin(futures::future::ready(ExecuteResult::from_exit_code(2)));
        }
        args.pop();
        let cwd = context.state.cwd().clone();
        let ok = eval_test_expr(&args, &cwd);
        Box::pin(futures::future::ready(ExecuteResult::from_exit_code(
            if ok { 0 } else { 1 },
        )))
    }
}

fn eval_test_expr(args: &[String], cwd: &Path) -> bool {
    if args.is_empty() {
        return false;
    }
    if args[0] == "!" {
        return !eval_test_expr(&args[1..], cwd);
    }
    match args.len() {
        1 => !args[0].is_empty(),
        2 => {
            let v = &args[1];
            match args[0].as_str() {
                "-z" => v.is_empty(),
                "-n" => !v.is_empty(),
                "-e" => crate::policy::resolve_arg_path(cwd, v).exists(),
                "-f" => crate::policy::resolve_arg_path(cwd, v).is_file(),
                "-d" => crate::policy::resolve_arg_path(cwd, v).is_dir(),
                "-s" => fs::metadata(crate::policy::resolve_arg_path(cwd, v))
                    .map(|m| m.len() > 0)
                    .unwrap_or(false),
                _ => false,
            }
        }
        3 => {
            let (a, op, b) = (args[0].as_str(), args[1].as_str(), args[2].as_str());
            match op {
                "=" | "==" => a == b,
                "!=" => a != b,
                "-eq" => a.parse::<i64>().ok() == b.parse::<i64>().ok(),
                "-ne" => a.parse::<i64>().ok() != b.parse::<i64>().ok(),
                "-lt" => a
                    .parse::<i64>()
                    .ok()
                    .zip(b.parse::<i64>().ok())
                    .is_some_and(|(x, y)| x < y),
                "-le" => a
                    .parse::<i64>()
                    .ok()
                    .zip(b.parse::<i64>().ok())
                    .is_some_and(|(x, y)| x <= y),
                "-gt" => a
                    .parse::<i64>()
                    .ok()
                    .zip(b.parse::<i64>().ok())
                    .is_some_and(|(x, y)| x > y),
                "-ge" => a
                    .parse::<i64>()
                    .ok()
                    .zip(b.parse::<i64>().ok())
                    .is_some_and(|(x, y)| x >= y),
                _ => false,
            }
        }
        _ => false,
    }
}

// ── cat ──────────────────────────────────────────────────────────────────────

struct CatCommand {
    ctx: ExecCtx,
}

impl ShellCommand for CatCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        crate::read_stream::execute("cat", self.ctx.clone(), context)
    }
}

// ── ls ───────────────────────────────────────────────────────────────────────

struct LsCommand {
    ctx: ExecCtx,
}

impl ShellCommand for LsCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut show_all = false;
                let mut long_fmt = false;
                let mut paths = Vec::new();
                let mut after_dd = false;

                for a in args {
                    if !after_dd && a == "--" {
                        after_dd = true;
                        continue;
                    }
                    if !after_dd && a.starts_with('-') && a.len() > 1 {
                        for ch in a[1..].chars() {
                            match ch {
                                'a' | 'A' => show_all = true,
                                'l' => long_fmt = true,
                                '1' | 'F' | 'h' => {}
                                _ => {}
                            }
                        }
                        continue;
                    }
                    paths.push(a);
                }
                if paths.is_empty() {
                    paths.push(".".to_string());
                }

                let mut out = String::new();
                let mut err = String::new();
                let mut code = 0;
                let multi = paths.len() > 1;

                for (idx, raw) in paths.iter().enumerate() {
                    let resolved = match ctx.policy.check_path(&cwd, raw, PathAccess::List) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("ls: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    if resolved.is_file() {
                        if let Ok(meta) = fs::metadata(&resolved) {
                            if long_fmt {
                                out.push_str(&format!("- {:>10} {}\n", meta.len(), raw));
                            } else {
                                out.push_str(&format!("{raw}\n"));
                            }
                        }
                        continue;
                    }
                    let rd = match fs::read_dir(&resolved) {
                        Ok(r) => r,
                        Err(e) => {
                            err.push_str(&format!("ls: {raw}: {e}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    if multi {
                        if idx > 0 {
                            out.push('\n');
                        }
                        out.push_str(&format!("{raw}:\n"));
                    }
                    let mut entries: Vec<(String, bool, u64)> = Vec::new();
                    for ent in rd.flatten() {
                        let name = ent.file_name().to_string_lossy().into_owned();
                        if !show_all && name.starts_with('.') {
                            continue;
                        }
                        let meta = ent.metadata().ok();
                        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
                        let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                        entries.push((name, is_dir, len));
                    }
                    entries.sort_by_key(|a| a.0.to_ascii_lowercase());
                    for (name, is_dir, len) in entries {
                        if long_fmt {
                            let kind = if is_dir { 'd' } else { '-' };
                            let suffix = if is_dir { "/" } else { "" };
                            out.push_str(&format!("{kind} {len:>10} {name}{suffix}\n"));
                        } else if is_dir {
                            out.push_str(&format!("{name}/\n"));
                        } else {
                            out.push_str(&format!("{name}\n"));
                        }
                    }
                }
                (code, out.into_bytes(), err.into_bytes())
            })
            .await
            .unwrap_or((1, Vec::new(), b"ls: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── wc ───────────────────────────────────────────────────────────────────────

struct WcCommand {
    ctx: ExecCtx,
}

fn count_wc(data: &[u8]) -> (usize, usize, usize, usize) {
    let lines = data.iter().filter(|&&b| b == b'\n').count();
    let mut words = 0usize;
    let mut in_word = false;
    for &b in data {
        if b.is_ascii_whitespace() {
            in_word = false;
        } else if !in_word {
            in_word = true;
            words += 1;
        }
    }
    let bytes = data.len();
    let chars = String::from_utf8_lossy(data).chars().count();
    (lines, words, bytes, chars)
}

impl ShellCommand for WcCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let mut stdin = context.stdin;
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut show_l = false;
                let mut show_w = false;
                let mut show_c = false;
                let mut show_m = false;
                let mut files = Vec::new();
                let mut after_dd = false;

                for a in args {
                    if !after_dd && a == "--" {
                        after_dd = true;
                        continue;
                    }
                    if !after_dd && a.starts_with('-') && a.len() > 1 {
                        for ch in a[1..].chars() {
                            match ch {
                                'l' => show_l = true,
                                'w' => show_w = true,
                                'c' => show_c = true,
                                'm' => show_m = true,
                                _ => {}
                            }
                        }
                        continue;
                    }
                    files.push(a);
                }
                if !(show_l || show_w || show_c || show_m) {
                    show_l = true;
                    show_w = true;
                    show_c = true;
                }

                let fmt_row = |l: usize, w: usize, b: usize, m: usize, label: Option<&str>| {
                    let mut parts = Vec::new();
                    if show_l {
                        parts.push(format!("{l}"));
                    }
                    if show_w {
                        parts.push(format!("{w}"));
                    }
                    if show_c {
                        parts.push(format!("{b}"));
                    }
                    if show_m {
                        parts.push(format!("{m}"));
                    }
                    match label {
                        Some(name) => format!("{} {name}\n", parts.join(" ")),
                        None => format!("{}\n", parts.join(" ")),
                    }
                };

                let mut out = String::new();
                let mut err = String::new();
                let mut code = 0;

                if files.is_empty() {
                    let buf = read_pipe_all(&mut stdin);
                    let (l, w, b, m) = count_wc(&buf);
                    out.push_str(&fmt_row(l, w, b, m, None));
                    return (0, out.into_bytes(), err.into_bytes());
                }

                let mut tot = (0usize, 0usize, 0usize, 0usize);
                for f in &files {
                    let resolved = match ctx.policy.check_path(&cwd, f, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("wc: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    match ctx.cache.read_file(&resolved, &ctx.policy) {
                        Ok(data) => {
                            let (l, w, b, m) = count_wc(&data);
                            tot.0 += l;
                            tot.1 += w;
                            tot.2 += b;
                            tot.3 += m;
                            out.push_str(&fmt_row(l, w, b, m, Some(f)));
                        }
                        Err(e) => {
                            err.push_str(&format!("wc: {f}: {e}\n"));
                            code = 1;
                        }
                    }
                }
                if files.len() > 1 {
                    out.push_str(&fmt_row(tot.0, tot.1, tot.2, tot.3, Some("total")));
                }
                (code, out.into_bytes(), err.into_bytes())
            })
            .await
            .unwrap_or((1, Vec::new(), b"wc: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── fd ───────────────────────────────────────────────────────────────────────

struct FdCommand {
    ctx: ExecCtx,
}

impl ShellCommand for FdCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let opts = match FdArgs::parse(&args) {
                    Ok(opts) => opts,
                    Err(e) => return (2, Vec::new(), format!("fd: {e}\n").into_bytes()),
                };
                if opts.help {
                    return (0, FD_HELP.as_bytes().to_vec(), Vec::new());
                }
                let positional = opts.positional;

                let (pattern, search_paths): (Option<String>, Vec<String>) =
                    if positional.is_empty() {
                        (None, vec![".".to_string()])
                    } else if positional.len() == 1 {
                        let cand = crate::policy::resolve_arg_path(&cwd, &positional[0]);
                        if cand.is_dir() {
                            (None, vec![positional[0].clone()])
                        } else {
                            (Some(positional[0].clone()), vec![".".to_string()])
                        }
                    } else {
                        (Some(positional[0].clone()), positional[1..].to_vec())
                    };

                let matcher = match pattern.as_deref() {
                    Some(p) if !p.is_empty() && (opts.fixed || p != ".") => {
                        match RegexMatcherBuilder::new()
                            .fixed_strings(opts.fixed)
                            .case_smart(opts.ignore_case.is_none())
                            .case_insensitive(opts.ignore_case.unwrap_or(false))
                            .build(p)
                        {
                            Ok(m) => Some(m),
                            Err(e) => {
                                return (
                                    2,
                                    Vec::new(),
                                    format!("fd: invalid pattern '{p}': {e}\n").into_bytes(),
                                );
                            }
                        }
                    }
                    _ => None,
                };

                let mut results = Vec::new();
                let mut err = String::new();
                let mut code = 0;

                let limit = opts.max_results.unwrap_or(usize::MAX);
                for raw in search_paths {
                    if results.len() >= limit {
                        break;
                    }
                    let root = match ctx.policy.check_path(&cwd, &raw, PathAccess::List) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("fd: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let walk =
                        ctx.cache
                            .walk_tree(&root, &opts.tree, &ctx.policy, &ctx.abort, |ent| {
                                if (opts.files || opts.dirs)
                                    && !((opts.files && ent.is_file) || (opts.dirs && ent.is_dir))
                                {
                                    return true;
                                }
                                if !opts.extensions.is_empty() {
                                    let ext = ent
                                        .abs_path
                                        .extension()
                                        .and_then(|e| e.to_str())
                                        .map(str::to_ascii_lowercase)
                                        .unwrap_or_default();
                                    if !opts.extensions.contains(&ext) {
                                        return true;
                                    }
                                }
                                let path = if opts.absolute {
                                    &ent.abs_path
                                } else {
                                    ent.abs_path.strip_prefix(&cwd).unwrap_or(&ent.abs_path)
                                };
                                let rel = display_search_path(path);
                                if matcher
                                    .as_ref()
                                    .is_none_or(|m| m.is_match(rel.as_bytes()).unwrap_or(false))
                                {
                                    results.push(rel);
                                }
                                results.len() < limit
                            });
                    if let Err(msg) = walk {
                        err.push_str(&format!("fd: {msg}\n"));
                        code = 1;
                    }
                }
                results.sort();
                let mut out = String::new();
                for name in results {
                    out.push_str(&name);
                    out.push(if opts.null { '\0' } else { '\n' });
                }
                (code, out.into_bytes(), err.into_bytes())
            })
            .await
            .unwrap_or((1, Vec::new(), b"fd: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── rg ───────────────────────────────────────────────────────────────────────

fn display_search_path(path: &Path) -> String {
    #[cfg(windows)]
    {
        path.to_string_lossy().replace('\\', "/")
    }
    #[cfg(not(windows))]
    {
        path.to_string_lossy().into_owned()
    }
}

struct RgCommand {
    ctx: ExecCtx,
}

impl ShellCommand for RgCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdin = context.stdin;
            let stdout = context.stdout;
            let mut stream = stdout.clone();
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut opts = match RgArgs::parse(&args) {
                    Ok(opts) => opts,
                    Err(e) => return (2, Vec::new(), format!("rg: {e}\n").into_bytes()),
                };
                if opts.help {
                    return (0, RG_HELP.as_bytes().to_vec(), Vec::new());
                }
                opts.tree.skip_dirs = ctx.search_limits.skip_dirs.clone();
                opts.preview_chars = ctx.search_limits.preview_chars;
                let mut remaining = ctx.search_limits.max_results.unwrap_or(u64::MAX);
                let mut paths = std::mem::take(&mut opts.paths);
                let matcher = match RegexMatcherBuilder::new()
                    .case_insensitive(opts.ignore_case)
                    .case_smart(opts.smart_case)
                    .fixed_strings(opts.fixed)
                    .word(opts.word)
                    .build_many(&opts.patterns)
                {
                    Ok(m) => m,
                    Err(e) => {
                        return (
                            2,
                            Vec::new(),
                            format!("rg: invalid pattern: {e}\n").into_bytes(),
                        )
                    }
                };
                let context_lines = !opts.count && !opts.names_only && !opts.only_matching;
                let mut sb = SearcherBuilder::new();
                sb.invert_match(opts.invert)
                    .max_matches(opts.max_count)
                    .line_number(true)
                    .encoding(opts.encoding.clone())
                    .before_context(if context_lines { opts.before } else { 0 })
                    .after_context(if context_lines { opts.after } else { 0 });
                if !opts.text {
                    sb.binary_detection(BinaryDetection::quit(b'\x00'));
                }
                let mut searcher = sb.build();
                let mut out = String::new();
                let mut err = String::new();
                let mut any_match = false;
                let mut read_errors = 0;
                let mut search = |source: SearchInput,
                                  name: Option<&str>,
                                  out: &mut String,
                                  remaining: &mut u64,
                                  stream: &mut ShellPipeWriter| {
                    let count = search_with_context(
                        &mut searcher,
                        &matcher,
                        source,
                        &ctx,
                        SearchFormat {
                            writer: stream,
                            rg: Some(&opts),
                            display_name: if opts.no_filename && !opts.json {
                                None
                            } else {
                                name
                            },
                            show_line_num: opts.line_numbers,
                            count_only: opts.count,
                            files_with_matches: opts.names_only,
                            result_limit: ctx.search_limits.max_results.map(|_| *remaining),
                            emit_context_break: !opts.json
                                && context_lines
                                && (opts.before > 0 || opts.after > 0),
                        },
                        out,
                    )?;
                    *remaining = remaining.saturating_sub(count);
                    if count > 0 && opts.names_only {
                        out.push_str(name.unwrap_or("<stdin>"));
                        out.push(if opts.null { '\0' } else { '\n' });
                    } else if opts.count && (count > 0 || name.is_none()) {
                        if let Some(path) = name.filter(|_| !opts.no_filename) {
                            out.push_str(path);
                            out.push(':');
                        }
                        out.push_str(&format!("{count}\n"));
                    }
                    Ok::<_, io::Error>(count > 0)
                };

                // An empty pipe is still input. The engine's default stdin is a null device.
                let piped = match &stdin {
                    ShellPipeReader::OsPipe(_) => true,
                    ShellPipeReader::StdFile(f) => f.metadata().is_ok_and(|m| m.is_file()),
                };
                if !opts.files && ((paths.is_empty() && piped) || paths == ["-"]) {
                    return match search(
                        SearchInput::Stream(Box::new(PipeReadAdapter(stdin))),
                        None,
                        &mut out,
                        &mut remaining,
                        &mut stream,
                    ) {
                        Ok(found) => (i32::from(!found), out.into_bytes(), Vec::new()),
                        Err(e) => (2, Vec::new(), format!("rg: {e}\n").into_bytes()),
                    };
                }
                if paths.is_empty() {
                    paths.push(".".to_string());
                }
                // A sorted single-root walk feeds the matcher directly. Multiple roots
                // still require a global sort to keep the existing ordering.
                let literal = opts.literal_index.then(|| opts.patterns[0].as_str());
                let mut open_input = ctx.cache.search_files(&ctx.policy, literal);
                let mut process = |file: &Path| {
                    if ctx.abort.is_aborted() || remaining == 0 {
                        return false;
                    }
                    let name = display_search_path(file.strip_prefix(&cwd).unwrap_or(file));
                    if opts.files {
                        out.push_str(&name);
                        out.push(if opts.null { '\0' } else { '\n' });
                        any_match = true;
                        remaining -= 1;
                    } else {
                        match open_input(file) {
                            Ok(source) => match search(
                                source,
                                Some(&name),
                                &mut out,
                                &mut remaining,
                                &mut stream,
                            ) {
                                Ok(found) => any_match |= found,
                                Err(_) => read_errors += 1,
                            },
                            Err(_) => read_errors += 1,
                        }
                    }
                    if out.len() >= 16 * 1024 {
                        if stream.write_all(out.as_bytes()).is_err() {
                            return false;
                        }
                        out.clear();
                    }
                    remaining != 0
                };
                let multiple = paths.len() > 1;
                let mut files_to_search = Vec::new();
                let mut visit = |file: &Path| {
                    if multiple {
                        files_to_search.push(file.to_path_buf());
                        true
                    } else {
                        process(file)
                    }
                };
                for raw in paths {
                    let resolved = match ctx.policy.check_path(&cwd, &raw, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("rg: {msg}\n"));
                            continue;
                        }
                    };
                    let mut ob = OverrideBuilder::new(&resolved);
                    for g in &opts.globs {
                        if let Err(e) = ob.add(g) {
                            return (
                                2,
                                Vec::new(),
                                format!("rg: invalid glob: {e}\n").into_bytes(),
                            );
                        }
                    }
                    let ov = match ob.build() {
                        Ok(ov) => ov,
                        Err(e) => {
                            return (
                                2,
                                Vec::new(),
                                format!("rg: invalid glob: {e}\n").into_bytes(),
                            )
                        }
                    };
                    if resolved.is_file() {
                        visit(&resolved);
                        continue;
                    }
                    let walk = ctx.cache.walk_tree(
                        &resolved,
                        &opts.tree,
                        &ctx.policy,
                        &ctx.abort,
                        |ent| {
                            if ent.is_file
                                && !ov.matched(&ent.abs_path, false).is_ignore()
                                && !opts
                                    .types
                                    .as_ref()
                                    .is_some_and(|t| t.matched(&ent.abs_path, false).is_ignore())
                            {
                                return visit(&ent.abs_path);
                            }
                            true
                        },
                    );
                    if let Err(msg) = walk {
                        err.push_str(&format!("rg: {msg}\n"));
                    }
                }
                files_to_search.sort();
                for file in files_to_search {
                    if !process(&file) {
                        break;
                    }
                }
                if read_errors > 0 {
                    err.push_str(&format!(
                        "rg: incomplete search: could not read {read_errors} files\n"
                    ));
                }
                let code = if !err.is_empty() {
                    2
                } else {
                    i32::from(!any_match)
                };
                (code, out.into_bytes(), err.into_bytes())
            })
            .await
            .unwrap_or((2, Vec::new(), b"rg: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

pub(crate) fn regex_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        if matches!(
            ch,
            '\\' | '.' | '+' | '*' | '?' | '(' | ')' | '|' | '[' | ']' | '{' | '}' | '^' | '$'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}
