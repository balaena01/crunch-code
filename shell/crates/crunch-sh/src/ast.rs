use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use deno_task_shell::parser::{
    self, BooleanListOperator, CommandInner, IoFile, PipelineInner, RedirectFd, RedirectOp,
    RedirectOpOutput, Sequence, SequentialList, Word, WordPart,
};
use serde::Serialize;

use crate::policy::{lexical_clean, resolve_arg_path};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BuiltinKind {
    Read,
    Meta,
    Write,
    External,
}

#[derive(Clone, Debug, Serialize)]
pub struct CommandUnit {
    pub program: String,
    pub is_builtin: bool,
    pub builtin_kind: BuiltinKind,
    pub args: Vec<String>,
    pub quoted_args: Vec<bool>,
    pub first_quoted: bool,
    pub has_dynamic_args: bool,
    pub cwd: Option<String>,
    pub redirects: Vec<RedirectInfo>,
    pub piped: bool,
    pub pipe_from: Vec<String>,
    pub src: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct RedirectInfo {
    pub kind: String,
    pub target: Option<String>,
    pub raw_target: Option<String>,
    pub fd: Option<u32>,
    pub is_null: bool,
    pub is_dynamic: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct InspectResult {
    pub normalized_cmd: String,
    pub units: Vec<CommandUnit>,
    pub redirects: Vec<RedirectInfo>,
    pub dynamic: bool,
    pub has_assigns: bool,
    pub has_subshell: bool,
    pub read_only: bool,
    pub heads: Vec<String>,
    pub paths: Vec<String>,
    #[serde(skip_serializing)]
    pub externals: Vec<String>,
    #[serde(skip_serializing)]
    pub builtin_aliases: HashSet<String>,
    #[serde(skip_serializing)]
    pub has_builtin: bool,
}

pub fn builtin_kind(name: &str) -> BuiltinKind {
    match name.to_ascii_lowercase().as_str() {
        "rg" | "grep" | "fd" | "find" | "ls" | "cat" | "head" | "tail" | "wc" | "stat" | "du"
        | "slice" | "sort" | "uniq" | "cut" | "tr" | "nl" | "diff" | "basename" | "dirname"
        | "realpath" | "which" | "sed" | "jq" | "awk" | "outline" | "smart_digest" | "probe" => {
            BuiltinKind::Read
        }
        "cd" | "pwd" | "echo" | "export" | "unset" | "true" | "false" | "test" | "[" | "exit"
        | "sleep" | ":" | "printf" | "env" | "xargs" => BuiltinKind::Meta,
        "mkdir" | "rm" | "cp" | "mv" | "touch" | "tee" => BuiltinKind::Write,
        _ => BuiltinKind::External,
    }
}

pub fn is_builtin_name(name: &str) -> bool {
    builtin_kind(name) != BuiltinKind::External
}

/// Refines a built-in's static classification using its parsed arguments
/// (e.g., `find -delete`, `sort -o`, `env cmd`, `xargs rm`).
fn effective_builtin_kind(prog_lower: &str, args: &[String], has_dynamic: bool) -> BuiltinKind {
    let base = builtin_kind(prog_lower);
    match prog_lower {
        "find" => {
            if args.iter().any(|a| {
                matches!(
                    a.as_str(),
                    "-exec" | "-execdir" | "-ok" | "-delete" | "-fprint" | "-fls"
                )
            }) {
                return BuiltinKind::Write;
            }
            BuiltinKind::Read
        }
        "sort" => {
            if args
                .iter()
                .any(|a| a == "-o" || a == "--output" || a.starts_with("--output="))
            {
                return BuiltinKind::Write;
            }
            BuiltinKind::Read
        }
        "sed" => {
            if args.iter().any(|a| {
                a == "-i"
                    || a.starts_with("-i")
                    || a == "--in-place"
                    || a.starts_with("--in-place=")
                    || (a.starts_with('-') && !a.starts_with("--") && a.contains('i'))
            }) {
                return BuiltinKind::Write;
            }
            BuiltinKind::Read
        }
        "awk" => {
            if args.iter().any(|a| {
                a.contains("system(") || a.contains("getline") || a.contains(">\"") || a.contains("> \"")
            }) {
                return BuiltinKind::Write;
            }
            BuiltinKind::Read
        }
        "env" => {
            let mut i = 0;
            while i < args.len() {
                if args[i] == "-u" {
                    i += 2;
                } else if args[i].starts_with('-') || args[i].contains('=') {
                    i += 1;
                } else {
                    if has_dynamic {
                        return BuiltinKind::External;
                    }
                    return effective_builtin_kind(
                        &args[i].to_ascii_lowercase(),
                        &args[i + 1..],
                        false,
                    );
                }
            }
            BuiltinKind::Meta
        }
        "xargs" => {
            let mut i = 0;
            while i < args.len() {
                let a = args[i].as_str();
                if matches!(a, "-n" | "-I" | "-P" | "-L" | "-s") {
                    i += 2;
                } else if a == "--" {
                    i += 1;
                    break;
                } else if a.starts_with('-') {
                    i += 1;
                } else {
                    break;
                }
            }
            match args.get(i) {
                None => BuiltinKind::Read, // default xargs command is `echo`
                Some(target) => {
                    let sub_lower = target.to_ascii_lowercase();
                    let sub_kind = effective_builtin_kind(&sub_lower, &args[i + 1..], has_dynamic);
                    match sub_kind {
                        BuiltinKind::Read | BuiltinKind::Meta if !has_dynamic => BuiltinKind::Read,
                        other => other,
                    }
                }
            }
        }
        _ => base,
    }
}

/// Inserts a space before unquoted shell redirection operators (`>`, `>>`, `<`, `<<`)
/// when attached directly to a non-fd word (e.g., `echo hi> stray.txt`, `cat<in.txt`),
/// because `deno_task_shell::parser::parse` rejects `word>` whereas POSIX sh and cmd.exe accept it.
/// Preserves fd redirects (`1>`, `2>&1`, `0<`), `&>`, quoted strings, backslash escapes,
/// `${...}` parameter expansions, and `#` comments.
pub fn normalize_unspaced_redirects(cmd: &str) -> String {
    let bytes = cmd.as_bytes();
    let mut out = String::with_capacity(cmd.len() + 8);
    let mut i = 0;
    let mut in_single_quote = false;
    let mut in_double_quote = false;
    let mut in_comment = false;
    let mut param_brace_depth: usize = 0;
    let mut token_len: usize = 0;
    let mut token_all_digits = true;

    while i < bytes.len() {
        let ch = cmd[i..].chars().next().unwrap();
        let ch_len = ch.len_utf8();

        if in_comment {
            out.push(ch);
            i += ch_len;
            if ch == '\n' {
                in_comment = false;
                token_len = 0;
                token_all_digits = true;
            }
            continue;
        }

        if in_single_quote {
            if ch == '\'' {
                in_single_quote = false;
            }
            out.push(ch);
            i += ch_len;
            continue;
        }

        if in_double_quote {
            if ch == '\\' && i + 1 < bytes.len() {
                let next = cmd[i + 1..].chars().next().unwrap();
                out.push('\\');
                out.push(next);
                i += 1 + next.len_utf8();
                continue;
            }
            if ch == '"' {
                in_double_quote = false;
            }
            out.push(ch);
            i += ch_len;
            continue;
        }

        if param_brace_depth > 0 {
            if ch == '\\' && i + 1 < bytes.len() {
                let next = cmd[i + 1..].chars().next().unwrap();
                out.push('\\');
                out.push(next);
                i += 1 + next.len_utf8();
                continue;
            }
            if ch == '\'' {
                in_single_quote = true;
            } else if ch == '"' {
                in_double_quote = true;
            } else if ch == '$' && i + 1 < bytes.len() && bytes[i + 1] == b'{' {
                param_brace_depth += 1;
                out.push_str("${");
                i += 2;
                continue;
            } else if ch == '}' {
                param_brace_depth -= 1;
            }
            out.push(ch);
            i += ch_len;
            continue;
        }

        // Unquoted, outside `${...}` and comments.
        if ch == '\\' && i + 1 < bytes.len() {
            let next = cmd[i + 1..].chars().next().unwrap();
            out.push('\\');
            out.push(next);
            i += 1 + next.len_utf8();
            token_len += 1;
            token_all_digits = false;
            continue;
        }

        if ch == '#' && token_len == 0 {
            in_comment = true;
            out.push(ch);
            i += ch_len;
            continue;
        }

        if ch == '\'' {
            in_single_quote = true;
            token_len += 1;
            token_all_digits = false;
            out.push(ch);
            i += ch_len;
            continue;
        }

        if ch == '"' {
            in_double_quote = true;
            token_len += 1;
            token_all_digits = false;
            out.push(ch);
            i += ch_len;
            continue;
        }

        if ch == '$' && i + 1 < bytes.len() && bytes[i + 1] == b'{' {
            param_brace_depth += 1;
            token_len += 1;
            token_all_digits = false;
            out.push_str("${");
            i += 2;
            continue;
        }

        if matches!(ch, '>' | '<') {
            if token_len > 0 && !token_all_digits {
                out.push(' ');
            }
            out.push(ch);
            i += ch_len;
            token_len = 0;
            token_all_digits = true;
            continue;
        }

        if matches!(ch, ' ' | '\t' | '\n' | '\r' | ';' | '|' | '&' | '(' | ')') {
            out.push(ch);
            i += ch_len;
            token_len = 0;
            token_all_digits = true;
            continue;
        }

        if !ch.is_ascii_digit() {
            token_all_digits = false;
        }
        token_len += 1;
        out.push(ch);
        i += ch_len;
    }

    out
}

/// Normalizes unspaced redirections (all platforms) and `/c/...`, `/dev/null`, `C:\...`
/// tokens on Windows before passing to `deno_task_shell::parser::parse`.
pub fn preprocess_command(cmd: &str) -> String {
    let redir_norm = normalize_unspaced_redirects(cmd);
    #[cfg(not(windows))]
    {
        redir_norm
    }
    #[cfg(windows)]
    {
        preprocess_windows_command(&redir_norm)
    }
}

#[cfg(any(windows, test))]
pub fn preprocess_windows_command(cmd: &str) -> String {
    let bytes = cmd.as_bytes();
    let mut out = String::with_capacity(cmd.len() + 8);
    let mut i = 0;
    let mut in_single_quote = false;
    let mut in_double_quote = false;

    while i < bytes.len() {
        let ch = cmd[i..].chars().next().unwrap();
        let ch_len = ch.len_utf8();

        if ch == '\'' && !in_double_quote {
            in_single_quote = !in_single_quote;
            out.push(ch);
            i += ch_len;
            continue;
        }

        if in_single_quote {
            out.push(ch);
            i += ch_len;
            continue;
        }

        let at_boundary = i == 0
            || matches!(
                bytes[i - 1],
                b' ' | b'\t' | b'\n' | b'\r' | b'=' | b'>' | b'<' | b'(' | b'"' | b';' | b',' | b'|' | b'&'
            );

        // Normalize Windows UNC paths (`\\wsl.localhost\...`, `\\wsl$\...`, `\\?\UNC\...`, `\\host\share\...`)
        // to `//host/share/...` BEFORE double-quote backslash handling so POSIX parsing never collapses `\\`.
        if at_boundary && ch == '\\' && i + 2 < bytes.len() && bytes[i + 1] == b'\\' {
            let mut body_start = i + 2;
            let mut is_unc = false;
            if bytes[i..].len() >= 8
                && cmd[i..i + 8].eq_ignore_ascii_case(r"\\?\UNC\")
            {
                body_start = i + 8;
                is_unc = true;
            } else if bytes[body_start].is_ascii_alphanumeric() {
                // Confirm there is a host segment followed by a `\` or `/` share separator.
                let mut scan = body_start;
                while scan < bytes.len()
                    && !matches!(
                        bytes[scan],
                        b'\\' | b'/' | b' ' | b'\t' | b'\n' | b'\r' | b'"' | b'\'' | b'|' | b'&' | b';' | b'>' | b'<' | b')'
                    )
                {
                    scan += 1;
                }
                if scan > body_start
                    && scan + 1 < bytes.len()
                    && matches!(bytes[scan], b'\\' | b'/')
                {
                    is_unc = true;
                }
            }

            if is_unc {
                out.push_str("//");
                i = body_start;
                while i < bytes.len() {
                    let next = cmd[i..].chars().next().unwrap();
                    let stop = if in_double_quote {
                        if next == '\\' && i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                            break;
                        }
                        matches!(next, '"' | '\n' | '\r')
                    } else {
                        matches!(
                            next,
                            ' ' | '\t' | '\n' | '\r' | '|' | '&' | ';' | '>' | '<' | ')' | '"' | '\''
                        )
                    };
                    if stop {
                        break;
                    }
                    if next == '\\' {
                        out.push('/');
                    } else {
                        out.push(next);
                    }
                    i += next.len_utf8();
                }
                continue;
            }
        }

        if in_double_quote
            && ch == '\\'
            && i + 1 < bytes.len()
            && matches!(bytes[i + 1], b'\\' | b'"')
        {
            out.push('\\');
            out.push(bytes[i + 1] as char);
            i += 2;
            continue;
        }

        if ch == '"' {
            in_double_quote = !in_double_quote;
            out.push(ch);
            i += ch_len;
            continue;
        }

        if at_boundary && !in_double_quote && bytes[i..].starts_with(b"/dev/null") {
            let after = bytes.get(i + 9).copied();
            if after.is_none()
                || matches!(
                    after,
                    Some(b' ' | b'\t' | b'\n' | b'\r' | b';' | b'|' | b'&' | b')' | b'>' | b'<')
                )
            {
                out.push_str("NUL");
                i += 9;
                continue;
            }
        }

        if at_boundary
            && !in_double_quote
            && ch == '/'
            && i + 2 < bytes.len()
            && bytes[i + 1].is_ascii_alphabetic()
            && bytes[i + 2] == b'/'
        {
            let drive = (bytes[i + 1] as char).to_ascii_uppercase();
            out.push(drive);
            out.push(':');
            out.push('/');
            i += 3;
            continue;
        }

        if at_boundary
            && ch.is_ascii_alphabetic()
            && i + 2 < bytes.len()
            && bytes[i + 1] == b':'
            && (bytes[i + 2] == b'\\' || bytes[i + 2] == b'/')
        {
            let drive = ch.to_ascii_uppercase();
            out.push(drive);
            out.push(':');
            out.push('/');
            i += 3;
            while i < bytes.len() {
                let next = cmd[i..].chars().next().unwrap();
                let stop = if in_double_quote {
                    if next == '\\' && i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                        break;
                    }
                    matches!(next, '"' | '\n' | '\r')
                } else {
                    matches!(
                        next,
                        ' ' | '\t' | '\n' | '\r' | '|' | '&' | ';' | '>' | '<' | ')' | '"' | '\''
                    )
                };
                if stop {
                    break;
                }
                if next == '\\' {
                    out.push('/');
                } else {
                    out.push(next);
                }
                i += next.len_utf8();
            }
            continue;
        }

        out.push(ch);
        i += ch_len;
    }

    out
}

pub fn literal_word_text(word: &Word, known_vars: Option<&HashMap<String, String>>) -> Option<String> {
    let mut s = String::new();
    for part in word.parts() {
        match part {
            WordPart::Text(t) => s.push_str(t),
            WordPart::Variable(name) => {
                let val = lookup_var(known_vars, name)?;
                s.push_str(val);
            }
            WordPart::Quoted(inner) => {
                for p in inner {
                    match p {
                        WordPart::Text(t) => s.push_str(t),
                        WordPart::Variable(name) => {
                            let val = lookup_var(known_vars, name)?;
                            s.push_str(val);
                        }
                        _ => return None,
                    }
                }
            }
            _ => return None,
        }
    }
    Some(s)
}

fn lookup_var<'a>(vars: Option<&'a HashMap<String, String>>, name: &str) -> Option<&'a str> {
    let map = vars?;
    if let Some(v) = map.get(name) {
        return Some(v.as_str());
    }
    #[cfg(windows)]
    {
        for (k, v) in map {
            if k.eq_ignore_ascii_case(name) {
                return Some(v.as_str());
            }
        }
    }
    None
}

fn word_is_quoted(word: &Word) -> bool {
    word.parts().iter().any(|p| matches!(p, WordPart::Quoted(_)))
}

struct WalkCtx<'a> {
    sim_cwd: Option<PathBuf>,
    known_vars: Option<&'a HashMap<String, String>>,
    units: Vec<CommandUnit>,
    redirects: Vec<RedirectInfo>,
    externals: Vec<String>,
    builtin_aliases: HashSet<String>,
    paths: Vec<String>,
    dynamic: bool,
    has_assigns: bool,
    has_subshell: bool,
    has_builtin: bool,
}

fn is_null_target(s: &str) -> bool {
    s.eq_ignore_ascii_case("NUL") || s == "/dev/null"
}

fn record_redirect(redir: &Option<parser::Redirect>, ctx: &mut WalkCtx<'_>) -> Option<RedirectInfo> {
    let r = redir.as_ref()?;
    let kind = match r.op {
        RedirectOp::Input(_) => "read",
        RedirectOp::Output(RedirectOpOutput::Overwrite) => "write",
        RedirectOp::Output(RedirectOpOutput::Append) => "append",
    }
    .to_string();
    let fd = match r.maybe_fd {
        Some(RedirectFd::Fd(n)) => Some(n),
        _ => None,
    };

    match &r.io_file {
        IoFile::Fd(_) => None,
        IoFile::Word(w) => match literal_word_text(w, ctx.known_vars) {
            Some(raw) => {
                let is_null = is_null_target(&raw);
                let resolved = if is_null {
                    raw.clone()
                } else if let Some(ref cur) = ctx.sim_cwd {
                    lexical_clean(&resolve_arg_path(cur, &raw))
                        .to_string_lossy()
                        .into_owned()
                } else {
                    raw.clone()
                };
                if !is_null {
                    ctx.paths.push(resolved.clone());
                }
                let info = RedirectInfo {
                    kind,
                    target: Some(resolved),
                    raw_target: Some(raw),
                    fd,
                    is_null,
                    is_dynamic: false,
                };
                ctx.redirects.push(info.clone());
                Some(info)
            }
            None => {
                ctx.dynamic = true;
                let info = RedirectInfo {
                    kind,
                    target: None,
                    raw_target: None,
                    fd,
                    is_null: false,
                    is_dynamic: true,
                };
                ctx.redirects.push(info.clone());
                Some(info)
            }
        },
    }
}

fn walk_list(list: &SequentialList, ctx: &mut WalkCtx<'_>) {
    for item in &list.items {
        walk_sequence(&item.sequence, ctx);
    }
}

fn walk_sequence(seq: &Sequence, ctx: &mut WalkCtx<'_>) {
    match seq {
        Sequence::ShellVar(ev) => {
            ctx.has_builtin = true;
            ctx.has_assigns = true;
            walk_word_subcommands(&ev.value, ctx);
        }
        Sequence::Pipeline(p) => walk_pipeline(&p.inner, ctx, false, &mut Vec::new()),
        Sequence::BooleanList(b) => {
            let before = ctx.sim_cwd.clone();
            walk_sequence(&b.current, ctx);
            if b.op == BooleanListOperator::Or && ctx.sim_cwd != before {
                ctx.sim_cwd = None;
                ctx.dynamic = true;
            }
            walk_sequence(&b.next, ctx);
            if b.op == BooleanListOperator::Or && ctx.sim_cwd != before {
                ctx.sim_cwd = None;
            }
        }
    }
}

fn walk_pipeline(
    inner: &PipelineInner,
    ctx: &mut WalkCtx<'_>,
    piped: bool,
    pipe_from: &mut Vec<String>,
) {
    match inner {
        PipelineInner::Command(c) => {
            let redir = record_redirect(&c.redirect, ctx);
            walk_command(&c.inner, ctx, redir, piped, pipe_from);
        }
        PipelineInner::PipeSequence(ps) => {
            let before_len = ctx.units.len();
            let redir = record_redirect(&ps.current.redirect, ctx);
            walk_command(&ps.current.inner, ctx, redir, piped, pipe_from);
            for u in &ctx.units[before_len..] {
                pipe_from.push(u.src.clone());
            }
            walk_pipeline(&ps.next, ctx, true, pipe_from);
        }
    }
}

fn walk_word_subcommands(word: &Word, ctx: &mut WalkCtx<'_>) {
    for part in word.parts() {
        match part {
            WordPart::Command(sub) => {
                ctx.dynamic = true;
                ctx.has_subshell = true;
                walk_list(sub, ctx);
            }
            WordPart::Quoted(inner) => {
                for p in inner {
                    if let WordPart::Command(sub) = p {
                        ctx.dynamic = true;
                        ctx.has_subshell = true;
                        walk_list(sub, ctx);
                    }
                }
            }
            WordPart::Brace(words) => {
                for w in words {
                    walk_word_subcommands(w, ctx);
                }
            }
            _ => {}
        }
    }
}

fn collect_builtin_path_candidates(
    prog_lower: &str,
    args: &[String],
    cwd: Option<&Path>,
    out: &mut Vec<String>,
) {
    let Some(cur) = cwd else {
        return;
    };
    let mut skip_next = false;
    let mut after_dashdash = false;
    let mut positional_idx = 0usize;
    let mut has_explicit_e = false;

    if prog_lower == "rg" {
        if let Ok(parsed) = crate::search_args::RgArgs::parse(args) {
            for raw in parsed.paths {
                if raw != "-" {
                    out.push(
                        lexical_clean(&resolve_arg_path(cur, &raw))
                            .to_string_lossy()
                            .into_owned(),
                    );
                }
            }
            return;
        }
    } else if prog_lower == "fd" {
        if let Ok(parsed) = crate::search_args::FdArgs::parse(args) {
            for (index, raw) in parsed.positional.iter().enumerate() {
                let path = resolve_arg_path(cur, raw);
                if index > 0 || (parsed.positional.len() == 1 && path.is_dir()) {
                    out.push(lexical_clean(&path).to_string_lossy().into_owned());
                }
            }
            return;
        }
    } else if prog_lower == "grep" {
        has_explicit_e = args.iter().any(|a| a == "-e" || a == "--regexp");
    }

    for a in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        if !after_dashdash && a == "--" {
            after_dashdash = true;
            continue;
        }
        if !after_dashdash && a.starts_with('-') && a.len() > 1 {
            if matches!(
                (prog_lower, a.as_str()),
                (
                    "rg" | "grep",
                    "-e" | "--regexp"
                        | "-g"
                        | "--glob"
                        | "-m"
                        | "--max-count"
                        | "-A"
                        | "-B"
                        | "-C"
                        | "--after-context"
                        | "--before-context"
                        | "--context"
                )
                    | ("fd", "-t" | "--type" | "-e" | "--extension" | "-d" | "--max-depth")
                    | ("find", "-name" | "-iname" | "-type" | "-maxdepth" | "-mindepth")
                    | ("head" | "tail", "-n" | "--lines" | "-c" | "--bytes")
                    | ("cat" | "head" | "tail" | "slice", "--encoding")
                    | ("du", "-d" | "--max-depth")
                    | (
                        "outline",
                        "-n" | "--max-lines"
                            | "-d"
                            | "--depth"
                            | "--max-depth"
                            | "--max-files"
                            | "-e"
                            | "--ext"
                            | "-g"
                            | "--glob"
                    )
                    | ("smart_digest", "-f" | "--format")
                    | ("sort", "-t" | "-k")
                    | ("cut", "-d" | "-f" | "-c" | "-b")
                    | ("nl", "-b" | "-w" | "-s" | "-v")
                    | ("diff", "-U")
            ) {
                skip_next = true;
            }
            if prog_lower == "sort" && (a == "-o" || a == "--output") {
                // Next arg is an output path; let it fall through by NOT skipping.
                continue;
            }
            continue;
        }
        if matches!(prog_lower, "rg" | "grep") && !has_explicit_e && positional_idx == 0 {
            positional_idx += 1;
            continue;
        }
        if prog_lower == "fd" && positional_idx == 0 {
            positional_idx += 1;
            let cand = resolve_arg_path(cur, a);
            if cand.exists() {
                out.push(lexical_clean(&cand).to_string_lossy().into_owned());
            }
            continue;
        }
        if prog_lower == "slice" && positional_idx == 0 {
            positional_idx += 1;
            let file_part = a.rfind(':').map(|i| &a[..i]).unwrap_or(a.as_str());
            let cand = lexical_clean(&resolve_arg_path(cur, file_part));
            out.push(cand.to_string_lossy().into_owned());
            continue;
        }
        if prog_lower == "slice" {
            positional_idx += 1;
            continue;
        }
        positional_idx += 1;
        if matches!(
            prog_lower,
            "rg" | "grep"
                | "fd"
                | "find"
                | "cat"
                | "ls"
                | "wc"
                | "head"
                | "tail"
                | "stat"
                | "du"
                | "sort"
                | "uniq"
                | "cut"
                | "nl"
                | "diff"
                | "tee"
                | "realpath"
                | "sed"
                | "jq"
                | "awk"
                | "outline"
                | "smart_digest"
                | "mkdir"
                | "rm"
                | "cp"
                | "mv"
                | "touch"
                | "cd"
        ) {
            let cand = lexical_clean(&resolve_arg_path(cur, a));
            out.push(cand.to_string_lossy().into_owned());
        }
    }
}

fn walk_command(
    inner: &CommandInner,
    ctx: &mut WalkCtx<'_>,
    redir: Option<RedirectInfo>,
    piped: bool,
    pipe_from: &[String],
) {
    match inner {
        CommandInner::Simple(simple) => {
            if !simple.env_vars.is_empty() {
                ctx.has_assigns = true;
            }
            for ev in &simple.env_vars {
                walk_word_subcommands(&ev.value, ctx);
            }
            for w in &simple.args {
                walk_word_subcommands(w, ctx);
            }
            let Some(first) = simple.args.first() else {
                return;
            };
            let first_quoted = word_is_quoted(first);
            let Some(prog) = literal_word_text(first, ctx.known_vars) else {
                ctx.dynamic = true;
                ctx.sim_cwd = None;
                return;
            };

            let static_kind = builtin_kind(&prog);
            let is_builtin = static_kind != BuiltinKind::External;
            let lower = prog.to_ascii_lowercase();
            if lower == "export" || lower == "unset" {
                ctx.has_assigns = true;
            }
            if is_builtin {
                ctx.has_builtin = true;
                if prog != lower {
                    ctx.builtin_aliases.insert(prog.clone());
                }
            } else if !ctx.externals.contains(&prog) {
                ctx.externals.push(prog.clone());
            }

            let mut args = Vec::with_capacity(simple.args.len().saturating_sub(1));
            let mut quoted_args = Vec::with_capacity(simple.args.len().saturating_sub(1));
            let mut has_dynamic_args = false;
            for w in simple.args.iter().skip(1) {
                quoted_args.push(word_is_quoted(w));
                if let Some(txt) = literal_word_text(w, ctx.known_vars) {
                    args.push(txt);
                } else {
                    has_dynamic_args = true;
                    ctx.dynamic = true;
                    args.push("<dynamic>".to_string());
                }
            }

            let kind = if is_builtin {
                effective_builtin_kind(&lower, &args, has_dynamic_args)
            } else {
                BuiltinKind::External
            };

            let unit_cwd = ctx
                .sim_cwd
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned());

            collect_builtin_path_candidates(&lower, &args, ctx.sim_cwd.as_deref(), &mut ctx.paths);

            if lower == "cd" {
                if args.len() == 1 && !has_dynamic_args && args[0] != "-" {
                    if let Some(ref cur) = ctx.sim_cwd {
                        ctx.sim_cwd = Some(lexical_clean(&resolve_arg_path(cur, &args[0])));
                    }
                } else {
                    ctx.sim_cwd = None;
                    ctx.dynamic = true;
                }
            }

            let mut src_parts = Vec::with_capacity(1 + args.len());
            src_parts.push(prog.clone());
            src_parts.extend(args.iter().cloned());
            let mut src = src_parts.join(" ");
            let unit_redirects = match redir {
                Some(r) => {
                    if let Some(ref tgt) = r.raw_target {
                        let op = match r.kind.as_str() {
                            "read" => "<",
                            "append" => ">>",
                            _ => ">",
                        };
                        src.push_str(&format!(" {op} {tgt}"));
                    }
                    vec![r]
                }
                None => Vec::new(),
            };

            ctx.units.push(CommandUnit {
                program: prog,
                is_builtin,
                builtin_kind: kind,
                args,
                quoted_args,
                first_quoted,
                has_dynamic_args,
                cwd: unit_cwd,
                redirects: unit_redirects,
                piped,
                pipe_from: pipe_from.to_vec(),
                src,
            });
        }
        CommandInner::Subshell(sub) => {
            ctx.has_subshell = true;
            let saved = ctx.sim_cwd.clone();
            walk_list(sub, ctx);
            ctx.sim_cwd = saved;
        }
    }
}

fn head_of_unit(u: &CommandUnit) -> Option<String> {
    if u.has_dynamic_args {
        return None;
    }
    let prog = u.program.as_str();
    let lower = prog.to_ascii_lowercase();
    if matches!(lower.as_str(), "git" | "npm" | "cargo" | "docker" | "gh") {
        let mut i = 0;
        while i < u.args.len() {
            let a = &u.args[i];
            if lower == "git" && matches!(a.as_str(), "-C" | "-c" | "--git-dir" | "--work-tree") {
                i += 2;
                continue;
            }
            if !a.starts_with('-') {
                return Some(format!("{lower} {a}"));
            }
            i += 1;
        }
    }
    Some(lower)
}

/// Parses `cmd` with `deno_task_shell` and returns structured AST metadata
/// for Crunch Code's prohibition, approval, and outcome guards.
pub fn inspect_command(
    cmd: &str,
    cwd: &Path,
    known_vars: Option<&HashMap<String, String>>,
) -> Result<(SequentialList, InspectResult), String> {
    let normalized = preprocess_command(cmd);
    let list = parser::parse(&normalized).map_err(|e| format!("shell parse error: {e}"))?;

    let mut ctx = WalkCtx {
        sim_cwd: Some(lexical_clean(cwd)),
        known_vars,
        units: Vec::new(),
        redirects: Vec::new(),
        externals: Vec::new(),
        builtin_aliases: HashSet::new(),
        paths: Vec::new(),
        dynamic: false,
        has_assigns: false,
        has_subshell: false,
        has_builtin: false,
    };

    walk_list(&list, &mut ctx);

    let has_write_redirect = ctx
        .redirects
        .iter()
        .any(|r| (r.kind == "write" || r.kind == "append") && !r.is_null);
    let all_read_or_meta = !ctx.units.is_empty()
        && ctx
            .units
            .iter()
            .all(|u| matches!(u.builtin_kind, BuiltinKind::Read | BuiltinKind::Meta));
    let read_only = all_read_or_meta && !has_write_redirect && !ctx.dynamic;

    let mut heads = Vec::new();
    if !has_write_redirect && !ctx.dynamic {
        for u in &ctx.units {
            if let Some(h) = head_of_unit(u) {
                if !heads.contains(&h) {
                    heads.push(h);
                }
            }
        }
    }

    let info = InspectResult {
        normalized_cmd: normalized,
        units: ctx.units,
        redirects: ctx.redirects,
        dynamic: ctx.dynamic,
        has_assigns: ctx.has_assigns,
        has_subshell: ctx.has_subshell,
        read_only,
        heads,
        paths: ctx.paths,
        externals: ctx.externals,
        builtin_aliases: ctx.builtin_aliases,
        has_builtin: ctx.has_builtin,
    };
    Ok((list, info))
}

#[cfg(windows)]
pub fn uppercase_var_names(list: &mut SequentialList) {
    for item in &mut list.items {
        uppercase_sequence(&mut item.sequence);
    }
}

#[cfg(windows)]
fn uppercase_sequence(seq: &mut Sequence) {
    match seq {
        Sequence::ShellVar(ev) => ev.name.make_ascii_uppercase(),
        Sequence::Pipeline(p) => uppercase_pipeline(&mut p.inner),
        Sequence::BooleanList(b) => {
            uppercase_sequence(&mut b.current);
            uppercase_sequence(&mut b.next);
        }
    }
}

#[cfg(windows)]
fn uppercase_pipeline(inner: &mut PipelineInner) {
    match inner {
        PipelineInner::Command(c) => {
            if let CommandInner::Subshell(sub) = &mut c.inner {
                uppercase_var_names(sub);
            }
        }
        PipelineInner::PipeSequence(ps) => {
            if let CommandInner::Subshell(sub) = &mut ps.current.inner {
                uppercase_var_names(sub);
            }
            uppercase_pipeline(&mut ps.next);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_path_preprocessing_normalizes_msys_and_backslashes() {
        let out = preprocess_windows_command(r#"cat /c/Users/test/a.txt && ls C:\work\src 2>/dev/null"#);
        assert_eq!(out, "cat C:/Users/test/a.txt && ls C:/work/src 2>NUL");
    }

    #[test]
    fn windows_path_preprocessing_preserves_single_quotes() {
        let out = preprocess_windows_command(r#"rg 'C:\foo\bar' src"#);
        assert_eq!(out, r#"rg 'C:\foo\bar' src"#);
    }

    #[test]
    fn windows_path_preprocessing_handles_wsl_unc_paths() {
        assert_eq!(
            preprocess_windows_command(r#"ls \\wsl.localhost\Ubuntu\home\user"#),
            "ls //wsl.localhost/Ubuntu/home/user"
        );
        assert_eq!(
            preprocess_windows_command(r#"cat "\\wsl.localhost\Ubuntu\my dir\a.txt""#),
            r#"cat "//wsl.localhost/Ubuntu/my dir/a.txt""#
        );
        assert_eq!(
            preprocess_windows_command(r#"rg foo \\wsl$\Ubuntu-22.04\workspace"#),
            "rg foo //wsl$/Ubuntu-22.04/workspace"
        );
        assert_eq!(
            preprocess_windows_command("ls //wsl.localhost/Ubuntu/home/user"),
            "ls //wsl.localhost/Ubuntu/home/user"
        );
        assert_eq!(
            preprocess_windows_command(r#"cat "\\?\UNC\wsl.localhost\Ubuntu\etc\hosts""#),
            r#"cat "//wsl.localhost/Ubuntu/etc/hosts""#
        );
        assert_eq!(
            preprocess_windows_command(r#"echo '\\wsl.localhost\Ubuntu\keep'"#),
            r#"echo '\\wsl.localhost\Ubuntu\keep'"#
        );
    }

    #[test]
    fn inspect_distinguishes_rg_pattern_from_dangerous_command() {
        let cwd = Path::new(if cfg!(windows) { r"C:\repo" } else { "/repo" });
        let (_, info) = inspect_command(r#"rg "git push --force" src"#, cwd, None).unwrap();
        assert!(info.read_only);
        assert_eq!(info.units.len(), 1);
        assert_eq!(info.units[0].program, "rg");
        assert_eq!(info.units[0].builtin_kind, BuiltinKind::Read);
        assert_eq!(info.units[0].args, vec!["git push --force", "src"]);
        assert_eq!(info.heads, vec!["rg"]);
    }

    #[test]
    fn inspect_marks_write_redirect_and_external_as_not_read_only() {
        let cwd = Path::new(if cfg!(windows) { r"C:\repo" } else { "/repo" });
        let (_, redir) = inspect_command("echo hi > out.txt", cwd, None).unwrap();
        assert!(!redir.read_only);
        assert_eq!(redir.redirects.len(), 1);
        assert_eq!(redir.redirects[0].kind, "write");

        let (_, ext) = inspect_command("git status", cwd, None).unwrap();
        assert!(!ext.read_only);
        assert_eq!(ext.heads, vec!["git status"]);
    }

    #[test]
    fn unspaced_redirects_are_normalized_without_breaking_fds_or_quotes() {
        assert_eq!(normalize_unspaced_redirects("echo hi> stray.txt"), "echo hi > stray.txt");
        assert_eq!(normalize_unspaced_redirects("echo hi>stray.txt"), "echo hi >stray.txt");
        assert_eq!(normalize_unspaced_redirects("echo hi>>stray.txt"), "echo hi >>stray.txt");
        assert_eq!(normalize_unspaced_redirects("cat<foo.txt"), "cat <foo.txt");
        assert_eq!(normalize_unspaced_redirects("echo \"hi\">out.txt"), "echo \"hi\" >out.txt");
        assert_eq!(normalize_unspaced_redirects("echo 'hi'>out.txt"), "echo 'hi' >out.txt");
        assert_eq!(normalize_unspaced_redirects("echo hi2>&1"), "echo hi2 >&1");
        assert_eq!(normalize_unspaced_redirects("echo ${FOO:-a>b}>out.txt"), "echo ${FOO:-a>b} >out.txt");
        // Preserved untouched:
        assert_eq!(normalize_unspaced_redirects("echo 1>out.txt"), "echo 1>out.txt");
        assert_eq!(normalize_unspaced_redirects("echo hi 2>&1"), "echo hi 2>&1");
        assert_eq!(normalize_unspaced_redirects("echo hi &>out.txt"), "echo hi &>out.txt");
        assert_eq!(normalize_unspaced_redirects("echo hi&>out.txt"), "echo hi&>out.txt");
        assert_eq!(normalize_unspaced_redirects("echo \"a>b\" 'c<d'"), "echo \"a>b\" 'c<d'");
        assert_eq!(normalize_unspaced_redirects(r"echo hi\>x"), r"echo hi\>x");
        assert_eq!(normalize_unspaced_redirects("echo hi # a>b"), "echo hi # a>b");

        let cwd = Path::new(if cfg!(windows) { r"C:\repo" } else { "/repo" });
        let (_, info) = inspect_command("echo hi> stray.txt", cwd, None).unwrap();
        assert!(!info.read_only);
        assert_eq!(info.redirects.len(), 1);
        assert_eq!(info.redirects[0].kind, "write");
        assert_eq!(info.redirects[0].raw_target.as_deref(), Some("stray.txt"));

        let (_, nul) = inspect_command("echo hi>/dev/null", cwd, None).unwrap();
        assert_eq!(nul.redirects.len(), 1);
        assert!(nul.redirects[0].is_null);
    }
}
