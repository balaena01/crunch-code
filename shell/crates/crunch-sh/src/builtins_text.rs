use std::cmp::Ordering as CmpOrdering;
use std::ffi::{OsStr, OsString};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use deno_task_shell::{ExecuteResult, ShellCommand, ShellCommandContext};
use futures::future::LocalBoxFuture;
use futures::FutureExt;

use crate::builtins::{arg_strings, read_pipe_all, write_pipes_async, ExecCtx};
use crate::engine::{self, RunParams};
use crate::policy::{canonicalize_best_effort, PathAccess};

// ── sort ─────────────────────────────────────────────────────────────────────

pub struct SortCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for SortCommand {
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
                let mut reverse = false;
                let mut numeric = false;
                let mut unique = false;
                let mut ignore_case = false;
                let mut sep: Option<char> = None;
                let mut key_col: Option<usize> = None;
                let mut out_file: Option<String> = None;
                let mut files: Vec<String> = Vec::new();
                let mut i = 0;

                while i < args.len() {
                    let a = &args[i];
                    if a == "--" {
                        files.extend(args[i + 1..].iter().cloned());
                        break;
                    }
                    if a == "-t" {
                        i += 1;
                        sep = args.get(i).and_then(|s| s.chars().next());
                    } else if a == "-k" {
                        i += 1;
                        key_col = args
                            .get(i)
                            .and_then(|s| s.split([',', '.']).next())
                            .and_then(|n| n.parse::<usize>().ok());
                    } else if a == "-o" || a == "--output" {
                        i += 1;
                        out_file = args.get(i).cloned();
                    } else if a.starts_with('-') && a.len() > 1 {
                        for ch in a[1..].chars() {
                            match ch {
                                'r' => reverse = true,
                                'n' => numeric = true,
                                'u' => unique = true,
                                'f' => ignore_case = true,
                                _ => {}
                            }
                        }
                    } else {
                        files.push(a.clone());
                    }
                    i += 1;
                }

                let mut text = String::new();
                if files.is_empty() {
                    text = String::from_utf8_lossy(&read_pipe_all(&mut stdin)).into_owned();
                } else {
                    for f in &files {
                        let resolved = match ctx.policy.check_path(&cwd, f, PathAccess::Read) {
                            Ok(p) => p,
                            Err(msg) => {
                                return (1, Vec::new(), format!("sort: {msg}\n").into_bytes());
                            }
                        };
                        match fs::read_to_string(&resolved) {
                            Ok(t) => {
                                text.push_str(&t);
                                if !t.ends_with('\n') && !t.is_empty() {
                                    text.push('\n');
                                }
                            }
                            Err(e) => {
                                return (1, Vec::new(), format!("sort: {f}: {e}\n").into_bytes());
                            }
                        }
                    }
                }

                let extract_key = |line: &str| -> String {
                    let raw = if let Some(col) = key_col {
                        let idx = col.saturating_sub(1);
                        if let Some(d) = sep {
                            line.split(d).nth(idx).unwrap_or("").to_string()
                        } else {
                            line.split_whitespace().nth(idx).unwrap_or("").to_string()
                        }
                    } else {
                        line.to_string()
                    };
                    if ignore_case {
                        raw.to_ascii_lowercase()
                    } else {
                        raw
                    }
                };

                let mut lines: Vec<&str> = text.lines().collect();
                lines.sort_by(|a, b| {
                    let ka = extract_key(a);
                    let kb = extract_key(b);
                    let ord = if numeric {
                        let na = parse_leading_number(&ka);
                        let nb = parse_leading_number(&kb);
                        na.partial_cmp(&nb)
                            .unwrap_or(CmpOrdering::Equal)
                            .then_with(|| ka.cmp(&kb))
                    } else {
                        ka.cmp(&kb)
                    };
                    if reverse { ord.reverse() } else { ord }
                });
                if unique {
                    lines.dedup_by(|a, b| {
                        let ka = extract_key(a);
                        let kb = extract_key(b);
                        if numeric {
                            parse_leading_number(&ka) == parse_leading_number(&kb) && ka == kb
                        } else {
                            ka == kb
                        }
                    });
                }

                let result = if lines.is_empty() {
                    String::new()
                } else {
                    format!("{}\n", lines.join("\n"))
                };

                if let Some(out_path_raw) = out_file {
                    let dst = match ctx.policy.check_path(&cwd, &out_path_raw, PathAccess::Write) {
                        Ok(p) => p,
                        Err(msg) => return (1, Vec::new(), format!("sort: {msg}\n").into_bytes()),
                    };
                    if let Err(e) = fs::write(&dst, result.as_bytes()) {
                        return (1, Vec::new(), format!("sort: {out_path_raw}: {e}\n").into_bytes());
                    }
                    ctx.cache.invalidate_path(&dst);
                    return (0, Vec::new(), Vec::new());
                }

                (0, result.into_bytes(), Vec::new())
            })
            .await
            .unwrap_or((1, Vec::new(), b"sort: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

fn parse_leading_number(s: &str) -> f64 {
    let trimmed = s.trim_start();
    let end = trimmed
        .char_indices()
        .take_while(|&(idx, ch)| {
            ch.is_ascii_digit() || ch == '.' || (idx == 0 && (ch == '-' || ch == '+'))
        })
        .last()
        .map(|(idx, ch)| idx + ch.len_utf8())
        .unwrap_or(0);
    trimmed[..end].parse::<f64>().unwrap_or(0.0)
}

// ── uniq ─────────────────────────────────────────────────────────────────────

pub struct UniqCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for UniqCommand {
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
                let mut count = false;
                let mut repeated = false;
                let mut unique_only = false;
                let mut ignore_case = false;
                let mut files: Vec<String> = Vec::new();
                for a in args {
                    if a.starts_with('-') && a.len() > 1 {
                        for ch in a[1..].chars() {
                            match ch {
                                'c' => count = true,
                                'd' => repeated = true,
                                'u' => unique_only = true,
                                'i' => ignore_case = true,
                                _ => {}
                            }
                        }
                    } else {
                        files.push(a);
                    }
                }

                let text = if let Some(f) = files.first() {
                    let resolved = match ctx.policy.check_path(&cwd, f, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => return (1, Vec::new(), format!("uniq: {msg}\n").into_bytes()),
                    };
                    match fs::read_to_string(&resolved) {
                        Ok(t) => t,
                        Err(e) => return (1, Vec::new(), format!("uniq: {f}: {e}\n").into_bytes()),
                    }
                } else {
                    String::from_utf8_lossy(&read_pipe_all(&mut stdin)).into_owned()
                };

                let lines: Vec<&str> = text.lines().collect();
                let mut groups: Vec<(&str, usize)> = Vec::new();
                for line in lines {
                    if let Some(last) = groups.last_mut() {
                        let eq = if ignore_case {
                            last.0.eq_ignore_ascii_case(line)
                        } else {
                            last.0 == line
                        };
                        if eq {
                            last.1 += 1;
                            continue;
                        }
                    }
                    groups.push((line, 1));
                }

                let mut out = String::new();
                for (line, n) in groups {
                    if repeated && n < 2 {
                        continue;
                    }
                    if unique_only && n != 1 {
                        continue;
                    }
                    if count {
                        out.push_str(&format!("{n:>7} {line}\n"));
                    } else {
                        out.push_str(&format!("{line}\n"));
                    }
                }
                (0, out.into_bytes(), Vec::new())
            })
            .await
            .unwrap_or((1, Vec::new(), b"uniq: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── cut ──────────────────────────────────────────────────────────────────────

pub struct CutCommand {
    pub ctx: ExecCtx,
}

fn parse_ranges(spec: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    for part in spec.split(',') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        if let Some((a, b)) = p.split_once('-') {
            let start = if a.is_empty() {
                1
            } else {
                a.parse::<usize>().unwrap_or(1).max(1)
            };
            let end = if b.is_empty() {
                usize::MAX
            } else {
                b.parse::<usize>().unwrap_or(start)
            };
            out.push((start, end));
        } else if let Ok(n) = p.parse::<usize>() {
            let m = n.max(1);
            out.push((m, m));
        }
    }
    out
}

fn in_ranges(idx1: usize, ranges: &[(usize, usize)]) -> bool {
    ranges.iter().any(|&(s, e)| idx1 >= s && idx1 <= e)
}

impl ShellCommand for CutCommand {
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
                let mut delim = '\t';
                let mut fields: Option<Vec<(usize, usize)>> = None;
                let mut chars: Option<Vec<(usize, usize)>> = None;
                let mut only_delimited = false;
                let mut files: Vec<String> = Vec::new();

                let mut i = 0;
                while i < args.len() {
                    let a = &args[i];
                    if a == "-d" {
                        i += 1;
                        if let Some(d) = args.get(i).and_then(|s| s.chars().next()) {
                            delim = d;
                        }
                    } else if let Some(d) = a.strip_prefix("-d") {
                        if let Some(ch) = d.chars().next() {
                            delim = ch;
                        }
                    } else if a == "-f" {
                        i += 1;
                        if let Some(spec) = args.get(i) {
                            fields = Some(parse_ranges(spec));
                        }
                    } else if let Some(spec) = a.strip_prefix("-f") {
                        fields = Some(parse_ranges(spec));
                    } else if a == "-c" || a == "-b" {
                        i += 1;
                        if let Some(spec) = args.get(i) {
                            chars = Some(parse_ranges(spec));
                        }
                    } else if let Some(spec) = a.strip_prefix("-c").or_else(|| a.strip_prefix("-b"))
                    {
                        chars = Some(parse_ranges(spec));
                    } else if a == "-s" {
                        only_delimited = true;
                    } else if !a.starts_with('-') {
                        files.push(a.clone());
                    }
                    i += 1;
                }

                let text = if files.is_empty() {
                    String::from_utf8_lossy(&read_pipe_all(&mut stdin)).into_owned()
                } else {
                    let mut buf = String::new();
                    for f in &files {
                        let resolved = match ctx.policy.check_path(&cwd, f, PathAccess::Read) {
                            Ok(p) => p,
                            Err(msg) => return (1, Vec::new(), format!("cut: {msg}\n").into_bytes()),
                        };
                        match fs::read_to_string(&resolved) {
                            Ok(t) => buf.push_str(&t),
                            Err(e) => return (1, Vec::new(), format!("cut: {f}: {e}\n").into_bytes()),
                        }
                    }
                    buf
                };

                let mut out = String::new();
                for line in text.lines() {
                    if let Some(ref rng) = fields {
                        if !line.contains(delim) {
                            if !only_delimited {
                                out.push_str(line);
                                out.push('\n');
                            }
                            continue;
                        }
                        let selected: Vec<&str> = line
                            .split(delim)
                            .enumerate()
                            .filter(|(idx, _)| in_ranges(idx + 1, rng))
                            .map(|(_, s)| s)
                            .collect();
                        out.push_str(&selected.join(&delim.to_string()));
                        out.push('\n');
                    } else if let Some(ref rng) = chars {
                        let selected: String = line
                            .chars()
                            .enumerate()
                            .filter(|(idx, _)| in_ranges(idx + 1, rng))
                            .map(|(_, c)| c)
                            .collect();
                        out.push_str(&selected);
                        out.push('\n');
                    } else {
                        out.push_str(line);
                        out.push('\n');
                    }
                }
                (0, out.into_bytes(), Vec::new())
            })
            .await
            .unwrap_or((1, Vec::new(), b"cut: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── tr ───────────────────────────────────────────────────────────────────────

pub struct TrCommand {
    pub stats: Arc<crate::builtins::ExecStats>,
}

fn expand_tr_set(spec: &str) -> Vec<char> {
    let mut out = Vec::new();
    let chars: Vec<char> = spec.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '[' && i + 2 < chars.len() && chars[i + 1] == ':' {
            let rest: String = chars[i..].iter().collect();
            if let Some(end) = rest.find(":]") {
                let class = &rest[2..end];
                match class {
                    "lower" => out.extend('a'..='z'),
                    "upper" => out.extend('A'..='Z'),
                    "digit" => out.extend('0'..='9'),
                    "space" => out.extend([' ', '\t', '\n', '\r', '\x0b', '\x0c']),
                    "alnum" => {
                        out.extend('0'..='9');
                        out.extend('A'..='Z');
                        out.extend('a'..='z');
                    }
                    _ => {}
                }
                i += end + 2;
                continue;
            }
        }
        let ch = if chars[i] == '\\' && i + 1 < chars.len() {
            i += 1;
            match chars[i] {
                'n' => '\n',
                'r' => '\r',
                't' => '\t',
                '\\' => '\\',
                other => other,
            }
        } else {
            chars[i]
        };
        if i + 2 < chars.len() && chars[i + 1] == '-' {
            let end_ch = chars[i + 2];
            if ch <= end_ch {
                out.extend(ch..=end_ch);
            }
            i += 3;
            continue;
        }
        out.push(ch);
        i += 1;
    }
    out
}

impl ShellCommand for TrCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.stats.used_builtin.store(true, Ordering::Relaxed);
        async move {
            let args = arg_strings(&context.args);
            let mut stdin = context.stdin;
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut delete = false;
                let mut squeeze = false;
                let mut complement = false;
                let mut sets: Vec<String> = Vec::new();
                for a in args {
                    if sets.is_empty() && a.starts_with('-') && a.len() > 1 {
                        for ch in a[1..].chars() {
                            match ch {
                                'd' => delete = true,
                                's' => squeeze = true,
                                'c' | 'C' => complement = true,
                                _ => {}
                            }
                        }
                    } else {
                        sets.push(a);
                    }
                }
                if sets.is_empty() {
                    return (1, Vec::new(), b"tr: missing operand\n".to_vec());
                }
                let set1 = expand_tr_set(&sets[0]);
                let set2 = sets.get(1).map(|s| expand_tr_set(s)).unwrap_or_default();
                let input = String::from_utf8_lossy(&read_pipe_all(&mut stdin)).into_owned();
                let mut out = String::with_capacity(input.len());
                let mut prev_squeezed: Option<char> = None;

                for ch in input.chars() {
                    let in_set1 = set1.contains(&ch);
                    let matches = if complement { !in_set1 } else { in_set1 };
                    if delete {
                        if matches {
                            continue;
                        }
                        if squeeze && !set2.is_empty() && set2.contains(&ch) {
                            if prev_squeezed == Some(ch) {
                                continue;
                            }
                            prev_squeezed = Some(ch);
                        } else {
                            prev_squeezed = None;
                        }
                        out.push(ch);
                    } else if !set2.is_empty() {
                        let mapped = if matches {
                            if let Some(pos) = set1.iter().position(|&c| c == ch) {
                                set2[pos.min(set2.len() - 1)]
                            } else {
                                *set2.last().unwrap()
                            }
                        } else {
                            ch
                        };
                        if squeeze && set2.contains(&mapped) {
                            if prev_squeezed == Some(mapped) {
                                continue;
                            }
                            prev_squeezed = Some(mapped);
                        } else {
                            prev_squeezed = None;
                        }
                        out.push(mapped);
                    } else if squeeze {
                        if matches {
                            if prev_squeezed == Some(ch) {
                                continue;
                            }
                            prev_squeezed = Some(ch);
                        } else {
                            prev_squeezed = None;
                        }
                        out.push(ch);
                    } else {
                        out.push(ch);
                    }
                }
                (0, out.into_bytes(), Vec::new())
            })
            .await
            .unwrap_or((1, Vec::new(), b"tr: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── nl ───────────────────────────────────────────────────────────────────────

pub struct NlCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for NlCommand {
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
                let mut number_all = false;
                let mut width = 6usize;
                let mut sep = "\t".to_string();
                let mut start_num = 1usize;
                let mut files: Vec<String> = Vec::new();

                let mut i = 0;
                while i < args.len() {
                    let a = &args[i];
                    if a == "-ba" {
                        number_all = true;
                    } else if a == "-bt" {
                        number_all = false;
                    } else if a == "-b" {
                        i += 1;
                        if args.get(i).map(String::as_str) == Some("a") {
                            number_all = true;
                        }
                    } else if a == "-w" {
                        i += 1;
                        width = args.get(i).and_then(|s| s.parse().ok()).unwrap_or(6);
                    } else if a == "-s" {
                        i += 1;
                        if let Some(s) = args.get(i) {
                            sep = s.clone();
                        }
                    } else if a == "-v" {
                        i += 1;
                        start_num = args.get(i).and_then(|s| s.parse().ok()).unwrap_or(1);
                    } else if !a.starts_with('-') {
                        files.push(a.clone());
                    }
                    i += 1;
                }

                let text = if files.is_empty() {
                    String::from_utf8_lossy(&read_pipe_all(&mut stdin)).into_owned()
                } else {
                    let mut buf = String::new();
                    for f in &files {
                        let resolved = match ctx.policy.check_path(&cwd, f, PathAccess::Read) {
                            Ok(p) => p,
                            Err(msg) => return (1, Vec::new(), format!("nl: {msg}\n").into_bytes()),
                        };
                        match fs::read_to_string(&resolved) {
                            Ok(t) => buf.push_str(&t),
                            Err(e) => return (1, Vec::new(), format!("nl: {f}: {e}\n").into_bytes()),
                        }
                    }
                    buf
                };

                let mut out = String::new();
                let mut num = start_num;
                for line in text.lines() {
                    if number_all || !line.is_empty() {
                        out.push_str(&format!("{num:>width$}{sep}{line}\n"));
                        num += 1;
                    } else {
                        out.push_str(&format!("{:>width$}{sep}\n", ""));
                    }
                }
                (0, out.into_bytes(), Vec::new())
            })
            .await
            .unwrap_or((1, Vec::new(), b"nl: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── diff ─────────────────────────────────────────────────────────────────────

pub struct DiffCommand {
    pub ctx: ExecCtx,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DiffOp {
    Equal(usize, usize),
    Delete(usize),
    Insert(usize),
}

fn lcs_diff(a: &[String], b: &[String]) -> Vec<DiffOp> {
    let n = a.len();
    let m = b.len();
    // Cap DP table for very large files; fall back to simple prefix/suffix diff.
    if n.saturating_mul(m) > 4_000_000 {
        let mut ops = Vec::new();
        let mut prefix = 0;
        while prefix < n && prefix < m && a[prefix] == b[prefix] {
            ops.push(DiffOp::Equal(prefix, prefix));
            prefix += 1;
        }
        let mut suffix = 0;
        while suffix < (n - prefix) && suffix < (m - prefix) && a[n - 1 - suffix] == b[m - 1 - suffix]
        {
            suffix += 1;
        }
        for i in prefix..(n - suffix) {
            ops.push(DiffOp::Delete(i));
        }
        for j in prefix..(m - suffix) {
            ops.push(DiffOp::Insert(j));
        }
        for k in 0..suffix {
            ops.push(DiffOp::Equal(n - suffix + k, m - suffix + k));
        }
        return ops;
    }

    let mut dp = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i][j] = if a[i] == b[j] {
                dp[i + 1][j + 1] + 1
            } else {
                dp[i + 1][j].max(dp[i][j + 1])
            };
        }
    }
    let mut ops = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if a[i] == b[j] {
            ops.push(DiffOp::Equal(i, j));
            i += 1;
            j += 1;
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            ops.push(DiffOp::Delete(i));
            i += 1;
        } else {
            ops.push(DiffOp::Insert(j));
            j += 1;
        }
    }
    while i < n {
        ops.push(DiffOp::Delete(i));
        i += 1;
    }
    while j < m {
        ops.push(DiffOp::Insert(j));
        j += 1;
    }
    ops
}

fn format_unified_diff(
    label_a: &str,
    label_b: &str,
    orig_a: &[&str],
    orig_b: &[&str],
    ops: &[DiffOp],
    context: usize,
) -> String {
    let mut change_indices = Vec::new();
    for (idx, op) in ops.iter().enumerate() {
        if !matches!(op, DiffOp::Equal(_, _)) {
            change_indices.push(idx);
        }
    }
    if change_indices.is_empty() {
        return String::new();
    }

    let mut hunks: Vec<(usize, usize)> = Vec::new();
    for idx in change_indices {
        let start = idx.saturating_sub(context);
        let end = (idx + context + 1).min(ops.len());
        if let Some(last) = hunks.last_mut() {
            if start <= last.1 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        hunks.push((start, end));
    }

    let mut out = format!("--- {label_a}\n+++ {label_b}\n");
    for (start, end) in hunks {
        let slice = &ops[start..end];
        let a_start = slice
            .iter()
            .find_map(|op| match *op {
                DiffOp::Equal(i, _) | DiffOp::Delete(i) => Some(i + 1),
                DiffOp::Insert(_) => None,
            })
            .unwrap_or(1);
        let b_start = slice
            .iter()
            .find_map(|op| match *op {
                DiffOp::Equal(_, j) | DiffOp::Insert(j) => Some(j + 1),
                DiffOp::Delete(_) => None,
            })
            .unwrap_or(1);
        let a_count = slice
            .iter()
            .filter(|op| matches!(op, DiffOp::Equal(_, _) | DiffOp::Delete(_)))
            .count();
        let b_count = slice
            .iter()
            .filter(|op| matches!(op, DiffOp::Equal(_, _) | DiffOp::Insert(_)))
            .count();

        out.push_str(&format!("@@ -{a_start},{a_count} +{b_start},{b_count} @@\n"));
        for op in slice {
            match *op {
                DiffOp::Equal(i, _) => out.push_str(&format!(" {}\n", orig_a[i])),
                DiffOp::Delete(i) => out.push_str(&format!("-{}\n", orig_a[i])),
                DiffOp::Insert(j) => out.push_str(&format!("+{}\n", orig_b[j])),
            }
        }
    }
    out
}

impl ShellCommand for DiffCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut brief = false;
                let mut ignore_case = false;
                let mut ignore_ws = false;
                let mut ctx_lines = 3usize;
                let mut files: Vec<String> = Vec::new();
                let mut i = 0;

                while i < args.len() {
                    let a = &args[i];
                    if a == "-U" {
                        i += 1;
                        ctx_lines = args.get(i).and_then(|s| s.parse().ok()).unwrap_or(3);
                    } else if a.starts_with('-') && a.len() > 1 {
                        for ch in a[1..].chars() {
                            match ch {
                                'q' => brief = true,
                                'i' => ignore_case = true,
                                'w' | 'b' => ignore_ws = true,
                                'u' => {}
                                _ => {}
                            }
                        }
                    } else {
                        files.push(a.clone());
                    }
                    i += 1;
                }
                if files.len() < 2 {
                    return (2, Vec::new(), b"diff: missing file operands\n".to_vec());
                }

                let p1 = match ctx.policy.check_path(&cwd, &files[0], PathAccess::Read) {
                    Ok(p) => p,
                    Err(msg) => return (2, Vec::new(), format!("diff: {msg}\n").into_bytes()),
                };
                let p2 = match ctx.policy.check_path(&cwd, &files[1], PathAccess::Read) {
                    Ok(p) => p,
                    Err(msg) => return (2, Vec::new(), format!("diff: {msg}\n").into_bytes()),
                };
                let t1 = match fs::read_to_string(&p1) {
                    Ok(t) => t,
                    Err(e) => return (2, Vec::new(), format!("diff: {}: {e}\n", files[0]).into_bytes()),
                };
                let t2 = match fs::read_to_string(&p2) {
                    Ok(t) => t,
                    Err(e) => return (2, Vec::new(), format!("diff: {}: {e}\n", files[1]).into_bytes()),
                };

                let norm = |l: &str| -> String {
                    let mut s = if ignore_ws {
                        l.split_whitespace().collect::<Vec<_>>().join(" ")
                    } else {
                        l.to_string()
                    };
                    if ignore_case {
                        s.make_ascii_lowercase();
                    }
                    s
                };

                let orig_a: Vec<&str> = t1.lines().collect();
                let orig_b: Vec<&str> = t2.lines().collect();
                let cmp_a: Vec<String> = orig_a.iter().map(|l| norm(l)).collect();
                let cmp_b: Vec<String> = orig_b.iter().map(|l| norm(l)).collect();

                let ops = lcs_diff(&cmp_a, &cmp_b);
                let has_diff = ops.iter().any(|op| !matches!(op, DiffOp::Equal(_, _)));
                if !has_diff {
                    return (0, Vec::new(), Vec::new());
                }
                if brief {
                    let msg = format!("Files {} and {} differ\n", files[0], files[1]);
                    return (1, msg.into_bytes(), Vec::new());
                }
                let out = format_unified_diff(&files[0], &files[1], &orig_a, &orig_b, &ops, ctx_lines);
                (1, out.into_bytes(), Vec::new())
            })
            .await
            .unwrap_or((2, Vec::new(), b"diff: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── tee ──────────────────────────────────────────────────────────────────────

pub struct TeeCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for TeeCommand {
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
                let mut append = false;
                let mut files = Vec::new();
                for a in args {
                    if a == "-a" || a == "--append" {
                        append = true;
                    } else if !a.starts_with('-') {
                        files.push(a);
                    }
                }
                let data = read_pipe_all(&mut stdin);
                let mut err = String::new();
                let mut code = 0;

                for f in files {
                    let dst = match ctx.policy.check_path(&cwd, &f, PathAccess::Write) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("tee: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let res = OpenOptions::new()
                        .create(true)
                        .write(true)
                        .append(append)
                        .truncate(!append)
                        .open(&dst)
                        .and_then(|mut file| file.write_all(&data));
                    if let Err(e) = res {
                        err.push_str(&format!("tee: {f}: {e}\n"));
                        code = 1;
                    } else {
                        ctx.cache.invalidate_path(&dst);
                    }
                }
                (code, data, err.into_bytes())
            })
            .await
            .unwrap_or((1, Vec::new(), b"tee: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── printf ───────────────────────────────────────────────────────────────────

pub struct PrintfCommand {
    pub stats: Arc<crate::builtins::ExecStats>,
}

fn format_printf_once(fmt: &str, vals: &[String], idx: &mut usize) -> String {
    let mut out = String::new();
    let chars: Vec<char> = fmt.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\\' && i + 1 < chars.len() {
            i += 1;
            match chars[i] {
                'n' => out.push('\n'),
                'r' => out.push('\r'),
                't' => out.push('\t'),
                '\\' => out.push('\\'),
                '"' => out.push('"'),
                other => {
                    out.push('\\');
                    out.push(other);
                }
            }
            i += 1;
            continue;
        }
        if chars[i] == '%' && i + 1 < chars.len() {
            if chars[i + 1] == '%' {
                out.push('%');
                i += 2;
                continue;
            }
            let mut j = i + 1;
            while j < chars.len()
                && matches!(chars[j], '-' | '+' | ' ' | '0'..='9' | '.')
            {
                j += 1;
            }
            if j < chars.len() {
                let spec = chars[j];
                let val = vals.get(*idx).map(String::as_str).unwrap_or("");
                *idx += 1;
                match spec {
                    's' => out.push_str(val),
                    'd' | 'i' => out.push_str(&val.parse::<i64>().unwrap_or(0).to_string()),
                    'u' => out.push_str(&val.parse::<u64>().unwrap_or(0).to_string()),
                    'x' => out.push_str(&format!("{:x}", val.parse::<u64>().unwrap_or(0))),
                    'X' => out.push_str(&format!("{:X}", val.parse::<u64>().unwrap_or(0))),
                    'f' => out.push_str(&format!("{:.6}", val.parse::<f64>().unwrap_or(0.0))),
                    _ => out.push_str(val),
                }
                i = j + 1;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

impl ShellCommand for PrintfCommand {
    fn execute(&self, mut context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.stats.used_builtin.store(true, Ordering::Relaxed);
        let args = arg_strings(&context.args);
        if args.is_empty() {
            let _ = context.stderr.write_line("printf: missing format");
            return Box::pin(futures::future::ready(ExecuteResult::from_exit_code(1)));
        }
        let fmt = &args[0];
        let vals = &args[1..];
        let mut out = String::new();
        let mut idx = 0;
        loop {
            let before = idx;
            out.push_str(&format_printf_once(fmt, vals, &mut idx));
            if idx >= vals.len() || idx == before {
                break;
            }
        }
        let _ = context.stdout.write_all(out.as_bytes());
        Box::pin(futures::future::ready(ExecuteResult::from_exit_code(0)))
    }
}

// ── which ────────────────────────────────────────────────────────────────────

pub struct WhichCommand {
    pub stats: Arc<crate::builtins::ExecStats>,
}

impl ShellCommand for WhichCommand {
    fn execute(&self, mut context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.stats.used_builtin.store(true, Ordering::Relaxed);
        let args = arg_strings(&context.args);
        let cwd = context.state.cwd().clone();
        let env = context.state.env_vars().clone();
        let mut code = 0;
        for a in args {
            if a.starts_with('-') {
                continue;
            }
            if crate::ast::is_builtin_name(&a) {
                let _ = context.stdout.write_line(&format!("{a}: crunch-sh built-in"));
                continue;
            }
            match crunch_proc::resolve_executable(OsStr::new(&a), &cwd, &env) {
                Ok(p) => {
                    let _ = context.stdout.write_line(&p.to_string_lossy());
                }
                Err(_) => {
                    code = 1;
                }
            }
        }
        Box::pin(futures::future::ready(ExecuteResult::from_exit_code(code)))
    }
}

// ── env ──────────────────────────────────────────────────────────────────────

pub struct EnvCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for EnvCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let mut env = context.state.env_vars().clone();
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let mut idx = 0;
            while idx < args.len() {
                if args[idx] == "-u" {
                    idx += 1;
                    if let Some(name) = args.get(idx) {
                        env.remove(OsStr::new(name));
                    }
                    idx += 1;
                } else if let Some((k, v)) = args[idx].split_once('=') {
                    env.insert(OsString::from(k), OsString::from(v));
                    idx += 1;
                } else {
                    break;
                }
            }

            if idx >= args.len() {
                let mut pairs: Vec<(String, String)> = env
                    .iter()
                    .map(|(k, v)| {
                        (
                            k.to_string_lossy().into_owned(),
                            v.to_string_lossy().into_owned(),
                        )
                    })
                    .collect();
                pairs.sort_by_key(|(k, _)| k.to_ascii_lowercase());
                let out: String = pairs
                    .into_iter()
                    .map(|(k, v)| format!("{k}={v}\n"))
                    .collect();
                write_pipes_async(stdout, stderr, out.into_bytes(), Vec::new()).await;
                return ExecuteResult::from_exit_code(0);
            }

            // Execute subcommand via engine so policies still apply.
            let sub_cmd = args[idx..]
                .iter()
                .map(|a| shell_quote_single(a))
                .collect::<Vec<_>>()
                .join(" ");
            let env_map = env
                .into_iter()
                .map(|(k, v)| {
                    (
                        k.to_string_lossy().into_owned(),
                        v.to_string_lossy().into_owned(),
                    )
                })
                .collect();
            let res = engine::run_command(
                RunParams {
                    cmd: sub_cmd,
                    cwd: Some(cwd.to_string_lossy().into_owned()),
                    env: Some(env_map),
                    policy: Some((*ctx.policy).clone()),
                    max_output_bytes: Some(0),
                    ..Default::default()
                },
                ctx.abort.clone(),
                Arc::new(tokio::sync::Notify::new()),
            )
            .await;
            write_pipes_async(
                stdout,
                stderr,
                res.stdout.into_bytes(),
                res.stderr.into_bytes(),
            )
            .await;
            ExecuteResult::from_exit_code(res.exit_code)
        }
        .boxed_local()
    }
}

// ── basename / dirname / realpath ────────────────────────────────────────────

#[derive(Clone, Copy)]
pub enum PathUtilKind {
    Basename,
    Dirname,
    Realpath,
}

pub struct PathUtilCommand {
    pub ctx: ExecCtx,
    pub kind: PathUtilKind,
}

impl ShellCommand for PathUtilCommand {
    fn execute(&self, mut context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let args = arg_strings(&context.args);
        let cwd = context.state.cwd().clone();
        if args.is_empty() {
            let _ = context.stderr.write_line("missing path operand");
            return Box::pin(futures::future::ready(ExecuteResult::from_exit_code(1)));
        }

        match self.kind {
            PathUtilKind::Basename => {
                let raw = args[0].trim_end_matches(['/', '\\']);
                let base = Path::new(raw)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| raw.to_string());
                let stripped = if let Some(suf) = args.get(1) {
                    base.strip_suffix(suf.as_str()).unwrap_or(&base).to_string()
                } else {
                    base
                };
                let _ = context.stdout.write_line(&stripped);
            }
            PathUtilKind::Dirname => {
                for a in &args {
                    let trimmed = a.trim_end_matches(['/', '\\']);
                    let parent = Path::new(trimmed)
                        .parent()
                        .map(|p| {
                            let s = p.to_string_lossy();
                            if s.is_empty() {
                                ".".to_string()
                            } else {
                                s.replace('\\', "/")
                            }
                        })
                        .unwrap_or_else(|| ".".to_string());
                    let _ = context.stdout.write_line(&parent);
                }
            }
            PathUtilKind::Realpath => {
                let mut code = 0;
                for a in &args {
                    if a.starts_with('-') {
                        continue;
                    }
                    match self.ctx.policy.check_path(&cwd, a, PathAccess::List) {
                        Ok(p) => {
                            let canon = canonicalize_best_effort(&p);
                            let _ = context
                                .stdout
                                .write_line(&canon.to_string_lossy().replace('\\', "/"));
                        }
                        Err(msg) => {
                            let _ = context.stderr.write_line(&format!("realpath: {msg}"));
                            code = 1;
                        }
                    }
                }
                return Box::pin(futures::future::ready(ExecuteResult::from_exit_code(code)));
            }
        }
        Box::pin(futures::future::ready(ExecuteResult::from_exit_code(0)))
    }
}

// ── xargs ────────────────────────────────────────────────────────────────────

pub struct XargsCommand {
    pub ctx: ExecCtx,
}

fn shell_quote_single(s: &str) -> String {
    if !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '/' | ':' | '='))
    {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', "'\\''"))
}

impl ShellCommand for XargsCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let env_vars = context.state.env_vars().clone();
            let mut stdin = context.stdin;
            let stdout = context.stdout;
            let stderr = context.stderr;

            let mut max_args: Option<usize> = None;
            let mut replace_str: Option<String> = None;
            let mut nul_delim = false;
            let mut no_run_if_empty = false;
            let mut cmd_parts: Vec<String> = Vec::new();

            let mut i = 0;
            while i < args.len() {
                if !cmd_parts.is_empty() {
                    cmd_parts.push(args[i].clone());
                    i += 1;
                    continue;
                }
                match args[i].as_str() {
                    "-0" | "--null" => nul_delim = true,
                    "-r" | "--no-run-if-empty" => no_run_if_empty = true,
                    "-n" => {
                        i += 1;
                        max_args = args.get(i).and_then(|s| s.parse().ok());
                    }
                    "-I" => {
                        i += 1;
                        replace_str = args.get(i).cloned();
                    }
                    "-P" => {
                        i += 1; // parsed for compatibility
                    }
                    s if s.starts_with("-I") && s.len() > 2 => {
                        replace_str = Some(s[2..].to_string());
                    }
                    "--" => {
                        cmd_parts.extend(args[i + 1..].iter().cloned());
                        break;
                    }
                    s if s.starts_with('-') => {}
                    _ => cmd_parts.push(args[i].clone()),
                }
                i += 1;
            }
            if cmd_parts.is_empty() {
                cmd_parts.push("echo".to_string());
            }

            let raw_in = tokio::task::spawn_blocking(move || read_pipe_all(&mut stdin))
                .await
                .unwrap_or_default();
            let text = String::from_utf8_lossy(&raw_in);
            let items: Vec<String> = if nul_delim {
                text.split('\0')
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .collect()
            } else if replace_str.is_some() {
                text.lines()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .collect()
            } else {
                text.split_whitespace().map(|s| s.to_string()).collect()
            };

            if items.is_empty() && no_run_if_empty {
                return ExecuteResult::from_exit_code(0);
            }

            let env_map: std::collections::HashMap<String, String> = env_vars
                .into_iter()
                .map(|(k, v)| {
                    (
                        k.to_string_lossy().into_owned(),
                        v.to_string_lossy().into_owned(),
                    )
                })
                .collect();

            let mut all_out = Vec::new();
            let mut all_err = Vec::new();
            let mut exit_code = 0;

            let invocations: Vec<String> = if let Some(ref repl) = replace_str {
                items
                    .iter()
                    .map(|item| {
                        cmd_parts
                            .iter()
                            .map(|p| shell_quote_single(&p.replace(repl, item)))
                            .collect::<Vec<_>>()
                            .join(" ")
                    })
                    .collect()
            } else if items.is_empty() {
                vec![cmd_parts
                    .iter()
                    .map(|p| shell_quote_single(p))
                    .collect::<Vec<_>>()
                    .join(" ")]
            } else {
                let chunk_sz = max_args.unwrap_or(512).max(1);
                items
                    .chunks(chunk_sz)
                    .map(|chunk| {
                        let mut parts: Vec<String> =
                            cmd_parts.iter().map(|p| shell_quote_single(p)).collect();
                        parts.extend(chunk.iter().map(|c| shell_quote_single(c)));
                        parts.join(" ")
                    })
                    .collect()
            };

            for cmd_line in invocations {
                if ctx.abort.is_aborted() {
                    exit_code = 124;
                    break;
                }
                let res = engine::run_command(
                    RunParams {
                        cmd: cmd_line,
                        cwd: Some(cwd.to_string_lossy().into_owned()),
                        env: Some(env_map.clone()),
                        policy: Some((*ctx.policy).clone()),
                        max_output_bytes: Some(0),
                        ..Default::default()
                    },
                    ctx.abort.clone(),
                    Arc::new(tokio::sync::Notify::new()),
                )
                .await;
                all_out.extend_from_slice(res.stdout.as_bytes());
                all_err.extend_from_slice(res.stderr.as_bytes());
                if res.exit_code != 0 && exit_code == 0 {
                    exit_code = res.exit_code;
                }
            }

            write_pipes_async(stdout, stderr, all_out, all_err).await;
            ExecuteResult::from_exit_code(exit_code)
        }
        .boxed_local()
    }
}
