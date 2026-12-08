use std::fs::{self, OpenOptions};
use std::path::Path;
use std::sync::atomic::Ordering;

use deno_task_shell::{ExecuteResult, ShellCommand, ShellCommandContext};
use futures::future::LocalBoxFuture;
use futures::FutureExt;

use crate::builtins::{arg_strings, write_pipes_async, ExecCtx};
use crate::policy::{AccessPolicy, PathAccess};

// ── mkdir ────────────────────────────────────────────────────────────────────

pub struct GuardedMkdirCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for GuardedMkdirCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, err) = tokio::task::spawn_blocking(move || {
                let mut parents = false;
                let mut dirs = Vec::new();
                for a in args {
                    if a == "-p" || a == "--parents" {
                        parents = true;
                    } else if !a.starts_with('-') {
                        dirs.push(a);
                    }
                }
                if dirs.is_empty() {
                    return (1, b"mkdir: missing operand\n".to_vec());
                }
                let mut err = String::new();
                let mut code = 0;
                for d in dirs {
                    let target = match ctx.policy.check_path(&cwd, &d, PathAccess::Write) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("mkdir: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let res = if parents {
                        fs::create_dir_all(&target)
                    } else {
                        fs::create_dir(&target)
                    };
                    if let Err(e) = res {
                        err.push_str(&format!("mkdir: {d}: {e}\n"));
                        code = 1;
                    } else {
                        ctx.cache.invalidate_path(&target);
                    }
                }
                (code, err.into_bytes())
            })
            .await
            .unwrap_or((1, b"mkdir: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, Vec::new(), err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── rm ───────────────────────────────────────────────────────────────────────

pub struct GuardedRmCommand {
    pub ctx: ExecCtx,
}

/// Recursively deletes a directory while validating EVERY entry against `policy`
/// and never traversing into symlinks or NTFS junctions.
fn remove_dir_guarded(dir: &Path, policy: &AccessPolicy) -> Result<(), String> {
    policy.check_abs_path(dir, PathAccess::Unlink)?;
    let rd = fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    for ent in rd {
        let ent = ent.map_err(|e| format!("{}: {e}", dir.display()))?;
        let p = ent.path();
        policy.check_abs_path(&p, PathAccess::Unlink)?;
        let meta = fs::symlink_metadata(&p).map_err(|e| format!("{}: {e}", p.display()))?;
        if meta.file_type().is_symlink() {
            // Remove the link itself without following into its target.
            if fs::remove_file(&p).is_err() {
                fs::remove_dir(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            }
        } else if meta.is_dir() {
            remove_dir_guarded(&p, policy)?;
        } else {
            fs::remove_file(&p).map_err(|e| format!("{}: {e}", p.display()))?;
        }
    }
    fs::remove_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))
}

impl ShellCommand for GuardedRmCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, err) = tokio::task::spawn_blocking(move || {
                let mut recursive = false;
                let mut force = false;
                let mut remove_empty_dir = false;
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
                                'r' | 'R' => recursive = true,
                                'f' => force = true,
                                'd' => remove_empty_dir = true,
                                _ => {}
                            }
                        }
                        continue;
                    }
                    paths.push(a);
                }
                if paths.is_empty() {
                    if force {
                        return (0, Vec::new());
                    }
                    return (1, b"rm: missing operand\n".to_vec());
                }

                let mut err = String::new();
                let mut code = 0;

                for raw in paths {
                    let target = match ctx.policy.check_path(&cwd, &raw, PathAccess::Unlink) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("rm: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let meta = match fs::symlink_metadata(&target) {
                        Ok(m) => m,
                        Err(e) => {
                            if !force {
                                err.push_str(&format!("rm: {raw}: {e}\n"));
                                code = 1;
                            }
                            continue;
                        }
                    };
                    let res = if meta.file_type().is_symlink() {
                        fs::remove_file(&target)
                            .or_else(|_| fs::remove_dir(&target))
                            .map_err(|e| format!("{raw}: {e}"))
                    } else if meta.is_dir() {
                        if recursive {
                            remove_dir_guarded(&target, &ctx.policy)
                        } else if remove_empty_dir {
                            fs::remove_dir(&target).map_err(|e| format!("{raw}: {e}"))
                        } else {
                            Err(format!("{raw}: is a directory"))
                        }
                    } else {
                        fs::remove_file(&target).map_err(|e| format!("{raw}: {e}"))
                    };
                    if let Err(e) = res {
                        err.push_str(&format!("rm: {e}\n"));
                        code = 1;
                    } else {
                        ctx.cache.invalidate_path(&target);
                    }
                }
                (code, err.into_bytes())
            })
            .await
            .unwrap_or((1, b"rm: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, Vec::new(), err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── cp ───────────────────────────────────────────────────────────────────────

pub struct GuardedCpCommand {
    pub ctx: ExecCtx,
}

fn copy_dir_guarded(src: &Path, dst: &Path, policy: &AccessPolicy) -> Result<(), String> {
    policy.check_abs_path(src, PathAccess::Read)?;
    policy.check_abs_path(dst, PathAccess::Write)?;
    fs::create_dir_all(dst).map_err(|e| format!("{}: {e}", dst.display()))?;
    for ent in fs::read_dir(src).map_err(|e| format!("{}: {e}", src.display()))? {
        let ent = ent.map_err(|e| format!("{}: {e}", src.display()))?;
        let sp = ent.path();
        if policy.is_key_path(&sp) {
            return Err(format!(
                "[blocked by policy: cannot copy protected key path '{}']",
                sp.display()
            ));
        }
        let dp = dst.join(ent.file_name());
        policy.check_abs_path(&sp, PathAccess::Read)?;
        policy.check_abs_path(&dp, PathAccess::Write)?;
        if sp.is_dir() {
            copy_dir_guarded(&sp, &dp, policy)?;
        } else {
            fs::copy(&sp, &dp).map_err(|e| format!("{}: {e}", dp.display()))?;
        }
    }
    Ok(())
}

impl ShellCommand for GuardedCpCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, err) = tokio::task::spawn_blocking(move || {
                let mut recursive = false;
                let mut items = Vec::new();
                for a in args {
                    if a.starts_with('-') && a.len() > 1 {
                        for ch in a[1..].chars() {
                            if ch == 'r' || ch == 'R' {
                                recursive = true;
                            }
                        }
                    } else {
                        items.push(a);
                    }
                }
                if items.len() < 2 {
                    return (1, b"cp: missing file operand\n".to_vec());
                }
                let dst_raw = items.pop().unwrap();
                let dst_root = match ctx.policy.check_path(&cwd, &dst_raw, PathAccess::Write) {
                    Ok(p) => p,
                    Err(msg) => return (1, format!("cp: {msg}\n").into_bytes()),
                };
                let dst_is_dir = dst_root.is_dir();
                if items.len() > 1 && !dst_is_dir {
                    return (
                        1,
                        format!("cp: target '{dst_raw}' is not a directory\n").into_bytes(),
                    );
                }

                let mut err = String::new();
                let mut code = 0;
                for src_raw in items {
                    let src = match ctx.policy.check_path(&cwd, &src_raw, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("cp: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let dst = if dst_is_dir {
                        let Some(name) = src.file_name() else {
                            err.push_str(&format!("cp: invalid source '{src_raw}'\n"));
                            code = 1;
                            continue;
                        };
                        match ctx
                            .policy
                            .check_abs_path(&dst_root.join(name), PathAccess::Write)
                        {
                            Ok(p) => p,
                            Err(msg) => {
                                err.push_str(&format!("cp: {msg}\n"));
                                code = 1;
                                continue;
                            }
                        }
                    } else {
                        dst_root.clone()
                    };

                    let res = if src.is_dir() {
                        if !recursive {
                            Err(format!("{src_raw}: omitting directory (use -r)"))
                        } else {
                            copy_dir_guarded(&src, &dst, &ctx.policy)
                        }
                    } else {
                        fs::copy(&src, &dst)
                            .map(|_| ())
                            .map_err(|e| format!("{src_raw}: {e}"))
                    };
                    if let Err(e) = res {
                        err.push_str(&format!("cp: {e}\n"));
                        code = 1;
                    } else {
                        ctx.cache.invalidate_path(&dst);
                    }
                }
                (code, err.into_bytes())
            })
            .await
            .unwrap_or((1, b"cp: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, Vec::new(), err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── mv ───────────────────────────────────────────────────────────────────────

pub struct GuardedMvCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for GuardedMvCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, err) = tokio::task::spawn_blocking(move || {
                let mut items: Vec<String> = args
                    .into_iter()
                    .filter(|a| !a.starts_with('-'))
                    .collect();
                if items.len() < 2 {
                    return (1, b"mv: missing file operand\n".to_vec());
                }
                let dst_raw = items.pop().unwrap();
                let dst_root = match ctx.policy.check_path(&cwd, &dst_raw, PathAccess::Write) {
                    Ok(p) => p,
                    Err(msg) => return (1, format!("mv: {msg}\n").into_bytes()),
                };
                let dst_is_dir = dst_root.is_dir();
                if items.len() > 1 && !dst_is_dir {
                    return (
                        1,
                        format!("mv: target '{dst_raw}' is not a directory\n").into_bytes(),
                    );
                }

                let mut err = String::new();
                let mut code = 0;
                for src_raw in items {
                    let src = match ctx.policy.check_path(&cwd, &src_raw, PathAccess::Unlink) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("mv: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let dst = if dst_is_dir {
                        let Some(name) = src.file_name() else {
                            err.push_str(&format!("mv: invalid source '{src_raw}'\n"));
                            code = 1;
                            continue;
                        };
                        match ctx
                            .policy
                            .check_abs_path(&dst_root.join(name), PathAccess::Write)
                        {
                            Ok(p) => p,
                            Err(msg) => {
                                err.push_str(&format!("mv: {msg}\n"));
                                code = 1;
                                continue;
                            }
                        }
                    } else {
                        dst_root.clone()
                    };

                    if let Err(e) = fs::rename(&src, &dst) {
                        // Cross-device fallback for regular files.
                        if src.is_file() {
                            if let Err(e2) = fs::copy(&src, &dst).and_then(|_| fs::remove_file(&src)) {
                                err.push_str(&format!("mv: {src_raw}: {e2}\n"));
                                code = 1;
                            }
                        } else {
                            err.push_str(&format!("mv: {src_raw}: {e}\n"));
                            code = 1;
                        }
                    }
                    ctx.cache.invalidate_path(&src);
                    ctx.cache.invalidate_path(&dst);
                }
                (code, err.into_bytes())
            })
            .await
            .unwrap_or((1, b"mv: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, Vec::new(), err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── touch ────────────────────────────────────────────────────────────────────

pub struct GuardedTouchCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for GuardedTouchCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, err) = tokio::task::spawn_blocking(move || {
                let mut no_create = false;
                let mut files = Vec::new();
                for a in args {
                    if a == "-c" || a == "--no-create" {
                        no_create = true;
                    } else if !a.starts_with('-') {
                        files.push(a);
                    }
                }
                if files.is_empty() {
                    return (1, b"touch: missing file operand\n".to_vec());
                }
                let mut err = String::new();
                let mut code = 0;
                for raw in files {
                    let target = match ctx.policy.check_path(&cwd, &raw, PathAccess::Write) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("touch: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    if !target.exists() {
                        if no_create {
                            continue;
                        }
                        if let Err(e) = OpenOptions::new()
                            .create(true)
                            .write(true)
                            .truncate(false)
                            .open(&target)
                        {
                            err.push_str(&format!("touch: {raw}: {e}\n"));
                            code = 1;
                        }
                    } else if let Ok(f) = OpenOptions::new().write(true).open(&target) {
                        let _ = f.set_modified(std::time::SystemTime::now());
                    }
                    ctx.cache.invalidate_path(&target);
                }
                (code, err.into_bytes())
            })
            .await
            .unwrap_or((1, b"touch: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, Vec::new(), err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}
