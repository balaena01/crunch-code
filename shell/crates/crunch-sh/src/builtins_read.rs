use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::UNIX_EPOCH;

use deno_task_shell::{ExecuteResult, ShellCommand, ShellCommandContext};
use futures::future::LocalBoxFuture;
use futures::FutureExt;
use grep_matcher::Matcher;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkContext, SinkMatch};
use ignore::WalkBuilder;

use crate::builtins::{arg_strings, read_pipe_all, regex_escape, write_pipes_async, ExecCtx};
use crate::policy::PathAccess;

pub(crate) struct SearchFormat<'a> {
    pub display_name: Option<&'a str>,
    pub show_line_num: bool,
    pub count_only: bool,
    pub files_with_matches: bool,
    pub max_count: Option<u64>,
    pub emit_context_break: bool,
}

struct FormatSink<'a> {
    fmt: SearchFormat<'a>,
    out: &'a mut String,
    count: u64,
    emitted_any: bool,
}

impl Sink for FormatSink<'_> {
    type Error = std::io::Error;

    fn matched(&mut self, _searcher: &Searcher, mat: &SinkMatch<'_>) -> Result<bool, Self::Error> {
        self.count += 1;
        if self.fmt.files_with_matches {
            return Ok(false);
        }
        if !self.fmt.count_only {
            let line = String::from_utf8_lossy(mat.bytes());
            let lnum = mat.line_number().unwrap_or(0);
            match (self.fmt.display_name, self.fmt.show_line_num) {
                (Some(name), true) => self.out.push_str(&format!("{name}:{lnum}:{line}")),
                (Some(name), false) => self.out.push_str(&format!("{name}:{line}")),
                (None, true) => self.out.push_str(&format!("{lnum}:{line}")),
                (None, false) => self.out.push_str(&line),
            }
            if !line.ends_with('\n') {
                self.out.push('\n');
            }
            self.emitted_any = true;
        }
        Ok(self.fmt.max_count.is_none_or(|m| self.count < m))
    }

    fn context(
        &mut self,
        _searcher: &Searcher,
        ctx: &SinkContext<'_>,
    ) -> Result<bool, Self::Error> {
        if self.fmt.count_only || self.fmt.files_with_matches {
            return Ok(true);
        }
        let line = String::from_utf8_lossy(ctx.bytes());
        let lnum = ctx.line_number().unwrap_or(0);
        match (self.fmt.display_name, self.fmt.show_line_num) {
            (Some(name), true) => self.out.push_str(&format!("{name}-{lnum}-{line}")),
            (Some(name), false) => self.out.push_str(&format!("{name}-{line}")),
            (None, true) => self.out.push_str(&format!("{lnum}-{line}")),
            (None, false) => self.out.push_str(&line),
        }
        if !line.ends_with('\n') {
            self.out.push('\n');
        }
        self.emitted_any = true;
        Ok(true)
    }

    fn context_break(&mut self, _searcher: &Searcher) -> Result<bool, Self::Error> {
        if self.fmt.emit_context_break
            && self.emitted_any
            && !self.fmt.count_only
            && !self.fmt.files_with_matches
        {
            self.out.push_str("--\n");
        }
        Ok(true)
    }
}

pub(crate) fn search_bytes_with_context<M: Matcher>(
    searcher: &mut Searcher,
    matcher: &M,
    bytes: &[u8],
    fmt: SearchFormat<'_>,
    out: &mut String,
) -> u64 {
    let mut sink = FormatSink {
        fmt,
        out,
        count: 0,
        emitted_any: false,
    };
    let _ = searcher.search_slice(matcher, bytes, &mut sink);
    sink.count
}

pub(crate) fn parse_context_num(tool: &str, flag: &str, raw: Option<&str>) -> Result<usize, String> {
    let val = raw.ok_or_else(|| format!("{tool}: option '{flag}' requires a numeric argument"))?;
    val.parse::<usize>()
        .map_err(|_| format!("{tool}: invalid context length argument '{val}' for '{flag}'"))
}

// ── grep ─────────────────────────────────────────────────────────────────────

pub struct GrepCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for GrepCommand {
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
                let mut show_line_num = false;
                let mut files_with_matches = false;
                let mut count_only = false;
                let mut invert_match = false;
                let mut word_regexp = false;
                let mut recursive = false;
                let mut force_filename = false;
                let mut no_filename = false;
                let mut max_count: Option<u64> = None;
                let mut before_ctx: usize = 0;
                let mut after_ctx: usize = 0;
                let mut patterns: Vec<String> = Vec::new();
                let mut paths: Vec<String> = Vec::new();

                let mut i = 0;
                while i < args.len() {
                    let a = &args[i];
                    match a.as_str() {
                        "-i" | "--ignore-case" => ignore_case = true,
                        "-F" | "--fixed-strings" => fixed_strings = true,
                        "-E" | "--extended-regexp" => {}
                        "-n" | "--line-number" => show_line_num = true,
                        "-l" | "--files-with-matches" => files_with_matches = true,
                        "-c" | "--count" => count_only = true,
                        "-v" | "--invert-match" => invert_match = true,
                        "-w" | "--word-regexp" => word_regexp = true,
                        "-r" | "-R" | "--recursive" => recursive = true,
                        "-H" | "--with-filename" => force_filename = true,
                        "-h" | "--no-filename" => no_filename = true,
                        "-e" | "--regexp" => {
                            i += 1;
                            let Some(p) = args.get(i) else {
                                return (2, Vec::new(), b"grep: option '-e' requires an argument\n".to_vec());
                            };
                            patterns.push(p.clone());
                        }
                        "-m" | "--max-count" => {
                            i += 1;
                            if let Some(v) = args.get(i) {
                                max_count = v.parse().ok();
                            }
                        }
                        "-A" | "--after-context" => {
                            i += 1;
                            match parse_context_num("grep", a, args.get(i).map(String::as_str)) {
                                Ok(n) => after_ctx = n,
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        "-B" | "--before-context" => {
                            i += 1;
                            match parse_context_num("grep", a, args.get(i).map(String::as_str)) {
                                Ok(n) => before_ctx = n,
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        "-C" | "--context" => {
                            i += 1;
                            match parse_context_num("grep", a, args.get(i).map(String::as_str)) {
                                Ok(n) => {
                                    before_ctx = n;
                                    after_ctx = n;
                                }
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        s if s.starts_with("--after-context=") => {
                            let val = s.strip_prefix("--after-context=");
                            match parse_context_num("grep", "--after-context", val) {
                                Ok(n) => after_ctx = n,
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        s if s.starts_with("--before-context=") => {
                            let val = s.strip_prefix("--before-context=");
                            match parse_context_num("grep", "--before-context", val) {
                                Ok(n) => before_ctx = n,
                                Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                            }
                        }
                        s if s.starts_with("--context=") => {
                            let val = s.strip_prefix("--context=");
                            match parse_context_num("grep", "--context", val) {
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
                                    'E' => {}
                                    'n' => show_line_num = true,
                                    'l' => files_with_matches = true,
                                    'c' => count_only = true,
                                    'v' => invert_match = true,
                                    'w' => word_regexp = true,
                                    'r' | 'R' => recursive = true,
                                    'H' => force_filename = true,
                                    'h' => no_filename = true,
                                    'e' => {
                                        if !tail.is_empty() {
                                            patterns.push(tail.to_string());
                                        } else {
                                            i += 1;
                                            let Some(p) = args.get(i) else {
                                                return (2, Vec::new(), b"grep: option '-e' requires an argument\n".to_vec());
                                            };
                                            patterns.push(p.clone());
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
                                        match parse_context_num("grep", &format!("-{ch}"), v) {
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
                    return (2, Vec::new(), b"grep: missing pattern\n".to_vec());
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
                            format!("grep: invalid pattern: {e}\n").into_bytes(),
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

                if paths.is_empty() || (paths.len() == 1 && paths[0] == "-") {
                    if !recursive {
                        let buf = read_pipe_all(&mut stdin);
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
                    paths.push(".".to_string());
                }

                let mut files: Vec<(PathBuf, String)> = Vec::new();
                for raw in &paths {
                    let resolved = match ctx.policy.check_path(&cwd, raw, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("grep: {msg}\n"));
                            had_error = true;
                            continue;
                        }
                    };
                    if resolved.is_file() {
                        files.push((resolved, raw.clone()));
                    } else if resolved.is_dir() {
                        if !recursive {
                            err.push_str(&format!("grep: {raw}: is a directory\n"));
                            had_error = true;
                            continue;
                        }
                        let mut wb = WalkBuilder::new(&resolved);
                        wb.hidden(false)
                            .git_ignore(false)
                            .git_global(false)
                            .git_exclude(false)
                            .ignore(false);
                        for ent in wb.build().flatten() {
                            if ctx.abort.is_aborted() {
                                break;
                            }
                            if ent.file_type().is_some_and(|ft| ft.is_file()) {
                                let p = ent.into_path();
                                if !ctx.policy.is_key_path(&p) {
                                    let disp = p
                                        .strip_prefix(&cwd)
                                        .unwrap_or(&p)
                                        .to_string_lossy()
                                        .replace('\\', "/");
                                    files.push((p, disp));
                                }
                            }
                        }
                    } else {
                        err.push_str(&format!("grep: {raw}: No such file or directory\n"));
                        had_error = true;
                    }
                }

                let show_name = if no_filename {
                    false
                } else {
                    force_filename || recursive || files.len() > 1
                };

                for (fp, disp) in files {
                    if ctx.abort.is_aborted() {
                        break;
                    }
                    let Ok(bytes) = ctx.cache.read_file(&fp, &ctx.policy) else {
                        continue;
                    };
                    let count = search_bytes_with_context(
                        &mut searcher,
                        &matcher,
                        &bytes,
                        SearchFormat {
                            display_name: if show_name { Some(&disp) } else { None },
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
                    }
                    if files_with_matches && count > 0 {
                        out.push_str(&format!("{disp}\n"));
                    } else if count_only {
                        if show_name {
                            out.push_str(&format!("{disp}:{count}\n"));
                        } else {
                            out.push_str(&format!("{count}\n"));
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
            .unwrap_or((2, Vec::new(), b"grep: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── find ─────────────────────────────────────────────────────────────────────

pub struct FindCommand {
    pub ctx: ExecCtx,
}

fn glob_match_simple(pat: &str, text: &str, case_insensitive: bool) -> bool {
    let p: Vec<char> = if case_insensitive {
        pat.to_ascii_lowercase().chars().collect()
    } else {
        pat.chars().collect()
    };
    let t: Vec<char> = if case_insensitive {
        text.to_ascii_lowercase().chars().collect()
    } else {
        text.chars().collect()
    };
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            pi += 1;
            star_t = ti;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

impl ShellCommand for FindCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut roots: Vec<String> = Vec::new();
                let mut name_pat: Option<(String, bool)> = None;
                let mut type_filter: Option<char> = None;
                let mut max_depth: Option<usize> = None;
                let mut min_depth: usize = 0;

                let mut i = 0;
                while i < args.len() {
                    let a = &args[i];
                    if !a.starts_with('-') && a != "(" && a != ")" && a != "!" {
                        roots.push(a.clone());
                        i += 1;
                    } else {
                        break;
                    }
                }
                if roots.is_empty() {
                    roots.push(".".to_string());
                }

                while i < args.len() {
                    match args[i].as_str() {
                        "-name" => {
                            i += 1;
                            if let Some(p) = args.get(i) {
                                name_pat = Some((p.clone(), false));
                            }
                        }
                        "-iname" => {
                            i += 1;
                            if let Some(p) = args.get(i) {
                                name_pat = Some((p.clone(), true));
                            }
                        }
                        "-type" => {
                            i += 1;
                            if let Some(t) = args.get(i) {
                                type_filter = t.chars().next();
                            }
                        }
                        "-maxdepth" => {
                            i += 1;
                            if let Some(d) = args.get(i) {
                                max_depth = d.parse().ok();
                            }
                        }
                        "-mindepth" => {
                            i += 1;
                            if let Some(d) = args.get(i) {
                                min_depth = d.parse().unwrap_or(0);
                            }
                        }
                        "-print" => {}
                        "-exec" | "-execdir" | "-ok" | "-delete" => {
                            return (
                                2,
                                Vec::new(),
                                format!(
                                    "find: '{}' is not supported in read-only built-in find (use pipe to xargs or guarded rm)\n",
                                    args[i]
                                )
                                .into_bytes(),
                            );
                        }
                        _ => {}
                    }
                    i += 1;
                }

                let mut results = Vec::new();
                let mut err = String::new();
                let mut code = 0;

                for raw in roots {
                    let root = match ctx.policy.check_path(&cwd, &raw, PathAccess::List) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("find: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let mut wb = WalkBuilder::new(&root);
                    wb.hidden(false)
                        .git_ignore(false)
                        .git_global(false)
                        .git_exclude(false)
                        .ignore(false)
                        .max_depth(max_depth);

                    for ent in wb.build().flatten() {
                        if ctx.abort.is_aborted() {
                            break;
                        }
                        if ent.depth() < min_depth {
                            continue;
                        }
                        let path = ent.path();
                        if ctx.policy.is_key_path(path) {
                            continue;
                        }
                        let ft = ent.file_type();
                        if let Some(tf) = type_filter {
                            let ok = match tf {
                                'f' => ft.as_ref().is_some_and(|t| t.is_file()),
                                'd' => ft.as_ref().is_some_and(|t| t.is_dir()),
                                'l' => ft.as_ref().is_some_and(|t| t.is_symlink()),
                                _ => true,
                            };
                            if !ok {
                                continue;
                            }
                        }
                        if let Some((ref pat, ci)) = name_pat {
                            let fname = path
                                .file_name()
                                .map(|n| n.to_string_lossy().into_owned())
                                .unwrap_or_default();
                            if !glob_match_simple(pat, &fname, ci) {
                                continue;
                            }
                        }
                        let rel = if path == root {
                            raw.replace('\\', "/")
                        } else {
                            let tail = path
                                .strip_prefix(&root)
                                .unwrap_or(path)
                                .to_string_lossy()
                                .replace('\\', "/");
                            let base = raw.trim_end_matches(['/', '\\']).replace('\\', "/");
                            if base.is_empty() || base == "." {
                                format!("./{tail}")
                            } else {
                                format!("{base}/{tail}")
                            }
                        };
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
            .unwrap_or((1, Vec::new(), b"find: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── head ─────────────────────────────────────────────────────────────────────

pub struct HeadCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for HeadCommand {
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
                let mut lines_limit: usize = 10;
                let mut bytes_limit: Option<usize> = None;
                let mut quiet = false;
                let mut files: Vec<String> = Vec::new();
                let mut i = 0;
                while i < args.len() {
                    let a = &args[i];
                    if a == "--" {
                        files.extend(args[i + 1..].iter().cloned());
                        break;
                    }
                    if a == "-q" || a == "--quiet" {
                        quiet = true;
                    } else if a == "-n" || a == "--lines" {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            lines_limit = v.parse().unwrap_or(10);
                        }
                    } else if let Some(rest) = a.strip_prefix("-n") {
                        lines_limit = rest.parse().unwrap_or(10);
                    } else if a == "-c" || a == "--bytes" {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            bytes_limit = v.parse().ok();
                        }
                    } else if let Some(rest) = a.strip_prefix('-') {
                        if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
                            lines_limit = rest.parse().unwrap_or(10);
                        }
                    } else {
                        files.push(a.clone());
                    }
                    i += 1;
                }

                let take_head = |data: &[u8]| -> Vec<u8> {
                    if let Some(b) = bytes_limit {
                        return data[..data.len().min(b)].to_vec();
                    }
                    let mut count = 0usize;
                    for (idx, &byte) in data.iter().enumerate() {
                        if byte == b'\n' {
                            count += 1;
                            if count >= lines_limit {
                                return data[..=idx].to_vec();
                            }
                        }
                    }
                    if lines_limit == 0 {
                        Vec::new()
                    } else {
                        data.to_vec()
                    }
                };

                let mut out = Vec::new();
                let mut err = Vec::new();
                let mut code = 0;

                if files.is_empty() {
                    let buf = read_pipe_all(&mut stdin);
                    out.extend_from_slice(&take_head(&buf));
                    return (0, out, err);
                }

                let multi = files.len() > 1 && !quiet;
                for (idx, f) in files.iter().enumerate() {
                    if f == "-" {
                        let buf = read_pipe_all(&mut stdin);
                        out.extend_from_slice(&take_head(&buf));
                        continue;
                    }
                    let resolved = match ctx.policy.check_path(&cwd, f, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.extend_from_slice(format!("head: {msg}\n").as_bytes());
                            code = 1;
                            continue;
                        }
                    };
                    match ctx.cache.read_file(&resolved, &ctx.policy) {
                        Ok(data) => {
                            if multi {
                                if idx > 0 {
                                    out.push(b'\n');
                                }
                                out.extend_from_slice(format!("==> {f} <==\n").as_bytes());
                            }
                            out.extend_from_slice(&take_head(&data));
                        }
                        Err(e) => {
                            err.extend_from_slice(format!("head: {f}: {e}\n").as_bytes());
                            code = 1;
                        }
                    }
                }
                (code, out, err)
            })
            .await
            .unwrap_or((1, Vec::new(), b"head: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── tail ─────────────────────────────────────────────────────────────────────

pub struct TailCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for TailCommand {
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
                let mut lines_spec = "10".to_string();
                let mut bytes_limit: Option<usize> = None;
                let mut quiet = false;
                let mut files: Vec<String> = Vec::new();
                let mut i = 0;
                while i < args.len() {
                    let a = &args[i];
                    if a == "--" {
                        files.extend(args[i + 1..].iter().cloned());
                        break;
                    }
                    if a == "-q" || a == "--quiet" {
                        quiet = true;
                    } else if a == "-n" || a == "--lines" {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            lines_spec = v.clone();
                        }
                    } else if let Some(rest) = a.strip_prefix("-n") {
                        lines_spec = rest.to_string();
                    } else if a == "-c" || a == "--bytes" {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            bytes_limit = v.parse().ok();
                        }
                    } else if let Some(rest) = a.strip_prefix('-') {
                        if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
                            lines_spec = rest.to_string();
                        }
                    } else {
                        files.push(a.clone());
                    }
                    i += 1;
                }

                let take_tail = |data: &[u8]| -> Vec<u8> {
                    if let Some(b) = bytes_limit {
                        let start = data.len().saturating_sub(b);
                        return data[start..].to_vec();
                    }
                    let text = String::from_utf8_lossy(data);
                    let all: Vec<&str> = text.split_inclusive('\n').collect();
                    if let Some(plus) = lines_spec.strip_prefix('+') {
                        let start = plus.parse::<usize>().unwrap_or(1).saturating_sub(1);
                        return all
                            .get(start..)
                            .unwrap_or(&[])
                            .concat()
                            .into_bytes();
                    }
                    let n = lines_spec.parse::<usize>().unwrap_or(10);
                    let start = all.len().saturating_sub(n);
                    all[start..].concat().into_bytes()
                };

                let mut out = Vec::new();
                let mut err = Vec::new();
                let mut code = 0;

                if files.is_empty() {
                    let buf = read_pipe_all(&mut stdin);
                    out.extend_from_slice(&take_tail(&buf));
                    return (0, out, err);
                }

                let multi = files.len() > 1 && !quiet;
                for (idx, f) in files.iter().enumerate() {
                    if f == "-" {
                        let buf = read_pipe_all(&mut stdin);
                        out.extend_from_slice(&take_tail(&buf));
                        continue;
                    }
                    let resolved = match ctx.policy.check_path(&cwd, f, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.extend_from_slice(format!("tail: {msg}\n").as_bytes());
                            code = 1;
                            continue;
                        }
                    };
                    match ctx.cache.read_file(&resolved, &ctx.policy) {
                        Ok(data) => {
                            if multi {
                                if idx > 0 {
                                    out.push(b'\n');
                                }
                                out.extend_from_slice(format!("==> {f} <==\n").as_bytes());
                            }
                            out.extend_from_slice(&take_tail(&data));
                        }
                        Err(e) => {
                            err.extend_from_slice(format!("tail: {f}: {e}\n").as_bytes());
                            code = 1;
                        }
                    }
                }
                (code, out, err)
            })
            .await
            .unwrap_or((1, Vec::new(), b"tail: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── stat ─────────────────────────────────────────────────────────────────────

pub struct StatCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for StatCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let paths: Vec<String> = args
                    .into_iter()
                    .filter(|a| !a.starts_with('-'))
                    .collect();
                if paths.is_empty() {
                    return (1, Vec::new(), b"stat: missing operand\n".to_vec());
                }
                let mut out = String::new();
                let mut err = String::new();
                let mut code = 0;

                for raw in paths {
                    let resolved = match ctx.policy.check_path(&cwd, &raw, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("stat: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    match fs::metadata(&resolved) {
                        Ok(meta) => {
                            let kind = if meta.is_dir() {
                                "directory"
                            } else if meta.is_symlink() {
                                "symlink"
                            } else {
                                "regular file"
                            };
                            let mtime = meta
                                .modified()
                                .ok()
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_secs())
                                .unwrap_or(0);
                            out.push_str(&format!(
                                "File: {}\nType: {}\nSize: {}\nModified: {}\nReadonly: {}\n",
                                resolved.display(),
                                kind,
                                meta.len(),
                                mtime,
                                meta.permissions().readonly()
                            ));
                        }
                        Err(e) => {
                            err.push_str(&format!("stat: {raw}: {e}\n"));
                            code = 1;
                        }
                    }
                }
                (code, out.into_bytes(), err.into_bytes())
            })
            .await
            .unwrap_or((1, Vec::new(), b"stat: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── du ───────────────────────────────────────────────────────────────────────

pub struct DuCommand {
    pub ctx: ExecCtx,
}

fn format_human_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "K", "M", "G", "T"];
    let mut val = bytes as f64;
    let mut idx = 0;
    while val >= 1024.0 && idx + 1 < UNITS.len() {
        val /= 1024.0;
        idx += 1;
    }
    if idx == 0 {
        format!("{bytes}B")
    } else {
        format!("{val:.1}{}", UNITS[idx])
    }
}

impl ShellCommand for DuCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut summarize = false;
                let mut human = false;
                let mut bytes_mode = false;
                let mut max_depth: Option<usize> = None;
                let mut paths: Vec<String> = Vec::new();
                let mut i = 0;
                while i < args.len() {
                    let a = &args[i];
                    if a == "-d" || a == "--max-depth" {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            max_depth = v.parse().ok();
                        }
                    } else if let Some(rest) = a.strip_prefix("--max-depth=") {
                        max_depth = rest.parse().ok();
                    } else if a.starts_with('-') && a.len() > 1 {
                        for ch in a[1..].chars() {
                            match ch {
                                's' => summarize = true,
                                'h' => human = true,
                                'b' => bytes_mode = true,
                                'k' => bytes_mode = false,
                                _ => {}
                            }
                        }
                    } else {
                        paths.push(a.clone());
                    }
                    i += 1;
                }
                if paths.is_empty() {
                    paths.push(".".to_string());
                }
                if summarize {
                    max_depth = Some(0);
                }

                let fmt_sz = |b: u64| {
                    if human {
                        format_human_bytes(b)
                    } else if bytes_mode {
                        b.to_string()
                    } else {
                        b.div_ceil(1024).to_string()
                    }
                };

                let mut out = String::new();
                let mut err = String::new();
                let mut code = 0;

                for raw in paths {
                    let root = match ctx.policy.check_path(&cwd, &raw, PathAccess::List) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("du: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    if root.is_file() {
                        let sz = fs::metadata(&root).map(|m| m.len()).unwrap_or(0);
                        out.push_str(&format!("{}\t{raw}\n", fmt_sz(sz)));
                        continue;
                    }
                    let mut dir_totals: BTreeMap<PathBuf, u64> = BTreeMap::new();
                    dir_totals.insert(root.clone(), 0);

                    let mut wb = WalkBuilder::new(&root);
                    wb.hidden(false)
                        .git_ignore(false)
                        .git_global(false)
                        .git_exclude(false)
                        .ignore(false);

                    for ent in wb.build().flatten() {
                        if ctx.abort.is_aborted() {
                            break;
                        }
                        let p = ent.path();
                        if ctx.policy.is_key_path(p) {
                            continue;
                        }
                        if ent.file_type().is_some_and(|ft| ft.is_dir()) {
                            dir_totals.entry(p.to_path_buf()).or_insert(0);
                        } else if let Ok(meta) = ent.metadata() {
                            let sz = meta.len();
                            let mut cur: Option<&Path> = p.parent();
                            while let Some(anc) = cur {
                                if let Some(total) = dir_totals.get_mut(anc) {
                                    *total += sz;
                                }
                                if anc == root {
                                    break;
                                }
                                cur = anc.parent();
                            }
                        }
                    }

                    for (dir_p, total) in dir_totals {
                        let depth = dir_p
                            .strip_prefix(&root)
                            .map(|r| r.components().count())
                            .unwrap_or(0);
                        if max_depth.is_some_and(|md| depth > md) {
                            continue;
                        }
                        let disp = if dir_p == root {
                            raw.replace('\\', "/")
                        } else {
                            let rel = dir_p
                                .strip_prefix(&root)
                                .unwrap_or(&dir_p)
                                .to_string_lossy()
                                .replace('\\', "/");
                            format!("{}/{rel}", raw.trim_end_matches(['/', '\\']).replace('\\', "/"))
                        };
                        out.push_str(&format!("{}\t{disp}\n", fmt_sz(total)));
                    }
                }
                (code, out.into_bytes(), err.into_bytes())
            })
            .await
            .unwrap_or((1, Vec::new(), b"du: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── slice (file:A-B) ─────────────────────────────────────────────────────────

pub struct SliceCommand {
    pub ctx: ExecCtx,
}

fn parse_slice_spec(args: &[String]) -> Result<(String, usize, usize), String> {
    if args.is_empty() {
        return Err("usage: slice <file>:<start>-<end> | slice <file> <start> <end>".to_string());
    }
    if args.len() == 1 {
        let spec = &args[0];
        // Handle Windows drive letter C:/foo/bar.rs:10-20 by splitting on the LAST ':'.
        let colon = spec
            .rfind(':')
            .ok_or_else(|| "slice: expected <file>:<start>-<end>".to_string())?;
        let file = spec[..colon].to_string();
        let range = &spec[colon + 1..];
        let (s, e) = if let Some((a, b)) = range.split_once('-') {
            let start = a.parse::<usize>().unwrap_or(1).max(1);
            let end = if b.is_empty() {
                usize::MAX
            } else {
                b.parse::<usize>().unwrap_or(start)
            };
            (start, end)
        } else {
            let line = range
                .parse::<usize>()
                .map_err(|_| format!("slice: invalid line spec '{range}'"))?
                .max(1);
            (line, line)
        };
        return Ok((file, s, e));
    }
    let file = args[0].clone();
    let start = args[1]
        .parse::<usize>()
        .map_err(|_| format!("slice: invalid start line '{}'", args[1]))?
        .max(1);
    let end = args
        .get(2)
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(start);
    Ok((file, start, end))
}

const SLICE_HELP: &str = "\
Usage: slice <file>:<start>-<end>
       slice <file> <start> [end]

Print a numbered 1-based line range from a file (omitting <end> in colon form prints to EOF).

Examples:
  slice src/main.rs:10-40
  slice src/main.rs 10 40

Options:
  -h, --help  Show this help
";

impl ShellCommand for SliceCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut positional = Vec::new();
                let mut after_dd = false;
                for a in &args {
                    if !after_dd && a == "--" {
                        after_dd = true;
                        continue;
                    }
                    if !after_dd && (a == "-h" || a == "--help") {
                        return (0, SLICE_HELP.as_bytes().to_vec(), Vec::new());
                    }
                    positional.push(a.clone());
                }
                let (file, start, end) = match parse_slice_spec(&positional) {
                    Ok(v) => v,
                    Err(e) => return (2, Vec::new(), format!("{e}\n").into_bytes()),
                };
                let resolved = match ctx.policy.check_path(&cwd, &file, PathAccess::Read) {
                    Ok(p) => p,
                    Err(msg) => return (1, Vec::new(), format!("slice: {msg}\n").into_bytes()),
                };
                let bytes = match ctx.cache.read_file(&resolved, &ctx.policy) {
                    Ok(b) => b,
                    Err(e) => return (1, Vec::new(), format!("slice: {file}: {e}\n").into_bytes()),
                };
                let text = String::from_utf8_lossy(&bytes);
                let mut out = String::new();
                for (idx, line) in text.lines().enumerate() {
                    let lnum = idx + 1;
                    if lnum < start {
                        continue;
                    }
                    if lnum > end {
                        break;
                    }
                    out.push_str(&format!("{lnum:>5}: {line}\n"));
                }
                (0, out.into_bytes(), Vec::new())
            })
            .await
            .unwrap_or((1, Vec::new(), b"slice: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}
