use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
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
    parse_context_num, search_bytes_with_context, DuCommand, FindCommand, GrepCommand, HeadCommand,
    SearchFormat, SliceCommand, StatCommand, TailCommand,
};
use crate::builtins_text::{
    CutCommand, DiffCommand, EnvCommand, NlCommand, PathUtilCommand, PathUtilKind, PrintfCommand,
    SortCommand, TeeCommand, TrCommand, UniqCommand, WhichCommand, XargsCommand,
};
use crate::cache::WorkspaceCache;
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

struct PipeReadAdapter(ShellPipeReader);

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
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let mut stdin = context.stdin;
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut number_lines = false;
                let mut files = Vec::new();
                let mut after_dd = false;
                for a in args {
                    if !after_dd && a == "--" {
                        after_dd = true;
                        continue;
                    }
                    if !after_dd && a == "-n" {
                        number_lines = true;
                        continue;
                    }
                    files.push(a);
                }

                let mut out = Vec::new();
                let mut err = Vec::new();
                let mut code = 0;
                let mut line_no = 1usize;

                let write_data = |data: &[u8], out: &mut Vec<u8>, line_no: &mut usize| {
                    if !number_lines {
                        out.extend_from_slice(data);
                        return;
                    }
                    let text = String::from_utf8_lossy(data);
                    for line in text.split_inclusive('\n') {
                        out.extend_from_slice(format!("{:>6}\t{}", *line_no, line).as_bytes());
                        *line_no += 1;
                    }
                };

                if files.is_empty() {
                    let buf = read_pipe_all(&mut stdin);
                    write_data(&buf, &mut out, &mut line_no);
                    return (0, out, err);
                }

                for f in files {
                    if f == "-" {
                        let buf = read_pipe_all(&mut stdin);
                        write_data(&buf, &mut out, &mut line_no);
                        continue;
                    }
                    let resolved = match ctx.policy.check_path(&cwd, &f, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.extend_from_slice(format!("cat: {msg}\n").as_bytes());
                            code = 1;
                            continue;
                        }
                    };
                    match ctx.cache.read_file(&resolved, &ctx.policy) {
                        Ok(data) => write_data(&data, &mut out, &mut line_no),
                        Err(e) => {
                            err.extend_from_slice(format!("cat: {f}: {e}\n").as_bytes());
                            code = 1;
                        }
                    }
                }
                (code, out, err)
            })
            .await
            .unwrap_or((1, Vec::new(), b"cat: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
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
                let mut hidden = false;
                let mut no_ignore = false;
                let mut max_depth: Option<usize> = None;
                let mut want_file = false;
                let mut want_dir = false;
                let mut exts: Vec<String> = Vec::new();
                let mut positional: Vec<String> = Vec::new();
                let mut i = 0;

                while i < args.len() {
                    let a = &args[i];
                    match a.as_str() {
                        "-H" | "--hidden" => hidden = true,
                        "-I" | "--no-ignore" => no_ignore = true,
                        "-t" | "--type" => {
                            i += 1;
                            if let Some(t) = args.get(i) {
                                match t.as_str() {
                                    "f" | "file" => want_file = true,
                                    "d" | "directory" => want_dir = true,
                                    _ => {}
                                }
                            }
                        }
                        "-e" | "--extension" => {
                            i += 1;
                            if let Some(e) = args.get(i) {
                                exts.push(e.trim_start_matches('.').to_ascii_lowercase());
                            }
                        }
                        "-d" | "--max-depth" => {
                            i += 1;
                            if let Some(d) = args.get(i) {
                                max_depth = d.parse().ok();
                            }
                        }
                        "--" => {
                            positional.extend(args[i + 1..].iter().cloned());
                            break;
                        }
                        s if s.starts_with('-') => {}
                        _ => positional.push(a.clone()),
                    }
                    i += 1;
                }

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
                    Some(p) if !p.is_empty() && p != "." => match RegexMatcherBuilder::new()
                        .case_smart(true)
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
                    },
                    _ => None,
                };

                let mut results = Vec::new();
                let mut err = String::new();
                let mut code = 0;

                for raw in search_paths {
                    let root = match ctx.policy.check_path(&cwd, &raw, PathAccess::List) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("fd: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let tree = match ctx.cache.walk_tree(&root, hidden, !no_ignore, &ctx.policy) {
                        Ok(t) => t,
                        Err(msg) => {
                            err.push_str(&format!("fd: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    for ent in tree.iter() {
                        if ctx.abort.is_aborted() {
                            break;
                        }
                        if max_depth.is_some_and(|d| ent.depth > d) {
                            continue;
                        }
                        if (want_file || want_dir)
                            && !((want_file && ent.is_file) || (want_dir && ent.is_dir))
                        {
                            continue;
                        }
                        if !exts.is_empty() {
                            let ext = ent
                                .abs_path
                                .extension()
                                .and_then(|e| e.to_str())
                                .map(|e| e.to_ascii_lowercase())
                                .unwrap_or_default();
                            if !exts.contains(&ext) {
                                continue;
                            }
                        }
                        let rel = ent
                            .abs_path
                            .strip_prefix(&cwd)
                            .unwrap_or(&ent.abs_path)
                            .to_string_lossy()
                            .replace('\\', "/");
                        if let Some(ref m) = matcher {
                            if !m.is_match(rel.as_bytes()).unwrap_or(false) {
                                continue;
                            }
                        }
                        results.push(rel);
                    }
                }
                results.sort();
                let out = if results.is_empty() {
                    String::new()
                } else {
                    format!("{}\n", results.join("\n"))
                };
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
            let mut stdin = context.stdin;
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut ignore_case = false;
                let mut fixed_strings = false;
                let mut show_line_num = true;
                let mut files_with_matches = false;
                let mut count_only = false;
                let mut invert_match = false;
                let mut word_regexp = false;
                let mut hidden = false;
                let mut no_ignore = false;
                let mut max_count: Option<u64> = None;
                let mut before_ctx: usize = 0;
                let mut after_ctx: usize = 0;
                let mut globs: Vec<String> = Vec::new();
                let mut patterns: Vec<String> = Vec::new();
                let mut paths: Vec<String> = Vec::new();

                let mut i = 0;
                while i < args.len() {
                    let a = &args[i];
                    match a.as_str() {
                        "-i" | "--ignore-case" => ignore_case = true,
                        "-F" | "--fixed-strings" => fixed_strings = true,
                        "-n" | "--line-number" => show_line_num = true,
                        "-N" | "--no-line-number" => show_line_num = false,
                        "-l" | "--files-with-matches" => files_with_matches = true,
                        "-c" | "--count" => count_only = true,
                        "-v" | "--invert-match" => invert_match = true,
                        "-w" | "--word-regexp" => word_regexp = true,
                        "--hidden" => hidden = true,
                        "--no-ignore" => no_ignore = true,
                        "-e" | "--regexp" => {
                            i += 1;
                            let Some(p) = args.get(i) else {
                                return (2, Vec::new(), b"rg: option '-e' requires an argument\n".to_vec());
                            };
                            patterns.push(p.clone());
                        }
                        "-g" | "--glob" => {
                            i += 1;
                            if let Some(g) = args.get(i) {
                                globs.push(g.clone());
                            }
                        }
                        "-m" | "--max-count" => {
                            i += 1;
                            if let Some(v) = args.get(i) {
                                max_count = v.parse().ok();
                            }
                        }
                        "-A" | "--after-context" => {
                            i += 1;
                            match parse_context_num("rg", a, args.get(i).map(String::as_str)) {
                                Ok(n) => after_ctx = n,
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        "-B" | "--before-context" => {
                            i += 1;
                            match parse_context_num("rg", a, args.get(i).map(String::as_str)) {
                                Ok(n) => before_ctx = n,
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        "-C" | "--context" => {
                            i += 1;
                            match parse_context_num("rg", a, args.get(i).map(String::as_str)) {
                                Ok(n) => {
                                    before_ctx = n;
                                    after_ctx = n;
                                }
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        s if s.starts_with("--after-context=") => {
                            let val = s.strip_prefix("--after-context=");
                            match parse_context_num("rg", "--after-context", val) {
                                Ok(n) => after_ctx = n,
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        s if s.starts_with("--before-context=") => {
                            let val = s.strip_prefix("--before-context=");
                            match parse_context_num("rg", "--before-context", val) {
                                Ok(n) => before_ctx = n,
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        s if s.starts_with("--context=") => {
                            let val = s.strip_prefix("--context=");
                            match parse_context_num("rg", "--context", val) {
                                Ok(n) => {
                                    before_ctx = n;
                                    after_ctx = n;
                                }
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        s if s.starts_with("--max-count=") => {
                            if let Some(v) = s.strip_prefix("--max-count=") {
                                max_count = v.parse().ok();
                            }
                        }
                        s if s.starts_with("--regexp=") => {
                            if let Some(p) = s.strip_prefix("--regexp=") {
                                patterns.push(p.to_string());
                            }
                        }
                        s if s.starts_with("--glob=") => {
                            if let Some(g) = s.strip_prefix("--glob=") {
                                globs.push(g.to_string());
                            }
                        }
                        "--" => {
                            for rest in &args[i + 1..] {
                                if patterns.is_empty() {
                                    patterns.push(rest.clone());
                                } else {
                                    paths.push(rest.clone());
                                }
                            }
                            break;
                        }
                        s if s.starts_with('-') && !s.starts_with("--") && s.len() > 1 => {
                            let flags = &s[1..];
                            for (idx, ch) in flags.char_indices() {
                                let tail = &flags[idx + ch.len_utf8()..];
                                match ch {
                                    'i' => ignore_case = true,
                                    'F' => fixed_strings = true,
                                    'n' => show_line_num = true,
                                    'N' => show_line_num = false,
                                    'l' => files_with_matches = true,
                                    'c' => count_only = true,
                                    'v' => invert_match = true,
                                    'w' => word_regexp = true,
                                    'e' => {
                                        if !tail.is_empty() {
                                            patterns.push(tail.to_string());
                                        } else {
                                            i += 1;
                                            let Some(p) = args.get(i) else {
                                                return (2, Vec::new(), b"rg: option '-e' requires an argument\n".to_vec());
                                            };
                                            patterns.push(p.clone());
                                        }
                                        break;
                                    }
                                    'g' => {
                                        if !tail.is_empty() {
                                            globs.push(tail.to_string());
                                        } else {
                                            i += 1;
                                            if let Some(g) = args.get(i) {
                                                globs.push(g.clone());
                                            }
                                        }
                                        break;
                                    }
                                    'm' => {
                                        let v = if !tail.is_empty() {
                                            Some(tail)
                                        } else {
                                            i += 1;
                                            args.get(i).map(String::as_str)
                                        };
                                        if let Some(raw) = v {
                                            max_count = raw.parse().ok();
                                        }
                                        break;
                                    }
                                    'A' | 'B' | 'C' => {
                                        let v = if !tail.is_empty() {
                                            Some(tail)
                                        } else {
                                            i += 1;
                                            args.get(i).map(String::as_str)
                                        };
                                        match parse_context_num("rg", &format!("-{ch}"), v) {
                                            Ok(n) => match ch {
                                                'A' => after_ctx = n,
                                                'B' => before_ctx = n,
                                                _ => {
                                                    before_ctx = n;
                                                    after_ctx = n;
                                                }
                                            },
                                            Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                                        }
                                        break;
                                    }
                                    _ => {}
                                }
                            }
                        }
                        s if s.starts_with("--") => {}
                        _ => {
                            if patterns.is_empty() {
                                patterns.push(a.clone());
                            } else {
                                paths.push(a.clone());
                            }
                        }
                    }
                    i += 1;
                }

                if patterns.is_empty() {
                    return (
                        2,
                        Vec::new(),
                        b"rg: missing search pattern\n".to_vec(),
                    );
                }

                let combined_pat = if patterns.len() == 1 {
                    patterns[0].clone()
                } else if fixed_strings {
                    patterns
                        .iter()
                        .map(|p| regex_escape(p))
                        .collect::<Vec<_>>()
                        .join("|")
                } else {
                    patterns
                        .iter()
                        .map(|p| format!("(?:{p})"))
                        .collect::<Vec<_>>()
                        .join("|")
                };

                let mut mb = RegexMatcherBuilder::new();
                mb.case_insensitive(ignore_case)
                    .fixed_strings(fixed_strings && patterns.len() == 1)
                    .word(word_regexp);
                let matcher = match mb.build(&combined_pat) {
                    Ok(m) => m,
                    Err(e) => {
                        return (
                            2,
                            Vec::new(),
                            format!("rg: invalid pattern: {e}\n").into_bytes(),
                        );
                    }
                };

                let use_ctx = !count_only && !files_with_matches;
                let mut sb = SearcherBuilder::new();
                sb.binary_detection(BinaryDetection::quit(b'\x00'))
                    .invert_match(invert_match)
                    .line_number(true)
                    .before_context(if use_ctx { before_ctx } else { 0 })
                    .after_context(if use_ctx { after_ctx } else { 0 });
                let mut searcher = sb.build();

                let mut out = String::new();
                let mut err = String::new();
                let mut any_match = false;
                let mut had_error = false;
                let emit_break = use_ctx && (before_ctx > 0 || after_ctx > 0);

                // Search stdin if explicitly "-" or if no paths were given and stdin received piped data.
                let stdin_buf = if paths.len() == 1 && paths[0] == "-" {
                    Some(read_pipe_all(&mut stdin))
                } else if paths.is_empty() {
                    let buf = read_pipe_all(&mut stdin);
                    if !buf.is_empty() {
                        Some(buf)
                    } else {
                        None
                    }
                } else {
                    None
                };
                if let Some(buf) = stdin_buf {
                    let count = search_bytes_with_context(
                        &mut searcher,
                        &matcher,
                        &buf,
                        SearchFormat {
                            display_name: None,
                            show_line_num,
                            count_only,
                            files_with_matches,
                            max_count,
                            emit_context_break: emit_break,
                        },
                        &mut out,
                    );
                    any_match = count > 0;
                    if count_only {
                        out.push_str(&format!("{count}\n"));
                    }
                    return (
                        if any_match { 0 } else { 1 },
                        out.into_bytes(),
                        err.into_bytes(),
                    );
                }

                if paths.is_empty() {
                    paths.push(".".to_string());
                }

                let mut files_to_search: Vec<PathBuf> = Vec::new();
                for raw in paths {
                    let resolved = match ctx.policy.check_path(&cwd, &raw, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("rg: {msg}\n"));
                            had_error = true;
                            continue;
                        }
                    };
                    if resolved.is_file() {
                        files_to_search.push(resolved);
                        continue;
                    }
                    let overrides = if !globs.is_empty() {
                        let mut ob = OverrideBuilder::new(&resolved);
                        for g in &globs {
                            let _ = ob.add(g);
                        }
                        ob.build().ok()
                    } else {
                        None
                    };
                    let tree = match ctx.cache.walk_tree(&resolved, hidden, !no_ignore, &ctx.policy) {
                        Ok(t) => t,
                        Err(msg) => {
                            err.push_str(&format!("rg: {msg}\n"));
                            had_error = true;
                            continue;
                        }
                    };
                    for ent in tree.iter() {
                        if ctx.abort.is_aborted() {
                            break;
                        }
                        if !ent.is_file {
                            continue;
                        }
                        if let Some(ref ov) = overrides {
                            if !ov.matched(&ent.abs_path, false).is_whitelist() {
                                continue;
                            }
                        }
                        files_to_search.push(ent.abs_path.clone());
                    }
                }
                files_to_search.sort();

                for file_path in files_to_search {
                    if ctx.abort.is_aborted() {
                        break;
                    }
                    let Ok(bytes) = ctx.cache.read_file(&file_path, &ctx.policy) else {
                        continue;
                    };
                    let display_path = file_path
                        .strip_prefix(&cwd)
                        .unwrap_or(&file_path)
                        .to_string_lossy()
                        .replace('\\', "/");
                    let count = search_bytes_with_context(
                        &mut searcher,
                        &matcher,
                        &bytes,
                        SearchFormat {
                            display_name: Some(&display_path),
                            show_line_num,
                            count_only,
                            files_with_matches,
                            max_count,
                            emit_context_break: emit_break,
                        },
                        &mut out,
                    );
                    if count > 0 {
                        any_match = true;
                        if files_with_matches {
                            out.push_str(&format!("{display_path}\n"));
                        } else if count_only {
                            out.push_str(&format!("{display_path}:{count}\n"));
                        }
                    }
                }

                let code = if had_error {
                    2
                } else if any_match {
                    0
                } else {
                    1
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
