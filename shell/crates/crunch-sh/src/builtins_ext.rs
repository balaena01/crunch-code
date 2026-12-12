use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::fs;
use std::path::Path;
use std::sync::atomic::Ordering;

use deno_task_shell::{ExecuteResult, ShellCommand, ShellCommandContext};
use futures::future::LocalBoxFuture;
use futures::FutureExt;
use ignore::overrides::OverrideBuilder;
use regex::{Regex, RegexBuilder};
use serde_json::{Map, Number, Value};

use crate::builtins::{arg_strings, read_pipe_all, write_pipes_async, ExecCtx};
use crate::policy::PathAccess;

/// Helper to fall back to an external binary (if present on PATH) when a complex
/// `sed` / `jq` / `awk` script uses features outside our built-in subset.
fn try_external_fallback(
    cmd_name: &str,
    context_args: &[std::ffi::OsString],
    cwd: &Path,
    env: &HashMap<std::ffi::OsString, std::ffi::OsString>,
    stdin_bytes: Vec<u8>,
    ctx: &ExecCtx,
    reason: &str,
) -> (i32, Vec<u8>, Vec<u8>) {
    let Ok(exe) = crunch_proc::resolve_executable(OsStr::new(cmd_name), cwd, env) else {
        return (
            2,
            Vec::new(),
            format!("{cmd_name}: unsupported built-in syntax ({reason}) and no external `{cmd_name}` found on PATH\n")
                .into_bytes(),
        );
    };
    ctx.stats.used_external.store(true, Ordering::Relaxed);
    match crunch_proc::run_external(
        &exe,
        context_args,
        cwd,
        env,
        Some(std::io::Cursor::new(stdin_bytes)),
        None,
        &ctx.abort,
    ) {
        Ok(ext) => (ext.exit_code, ext.stdout, ext.stderr),
        Err(msg) => (1, Vec::new(), format!("{cmd_name}: {msg}\n").into_bytes()),
    }
}

// ── sed ──────────────────────────────────────────────────────────────────────

pub struct SedCommand {
    pub ctx: ExecCtx,
}

#[derive(Clone)]
enum SedAddr {
    Line(usize),
    Last,
    Regex(Regex),
}

impl SedAddr {
    fn matches(&self, line_no: usize, is_last: bool, line: &str) -> bool {
        match self {
            SedAddr::Line(n) => line_no == *n,
            SedAddr::Last => is_last,
            SedAddr::Regex(re) => re.is_match(line),
        }
    }
}

#[derive(Clone)]
enum SedAction {
    Print,
    Delete,
    Quit,
    Subst {
        re: Regex,
        replacement: String,
        global: bool,
        print: bool,
    },
}

#[derive(Clone)]
struct SedOp {
    start: Option<SedAddr>,
    end: Option<SedAddr>,
    negated: bool,
    action: SedAction,
}

fn parse_sed_addr(s: &str) -> Result<(Option<SedAddr>, &str), String> {
    let s = s.trim_start();
    if let Some(rest) = s.strip_prefix('$') {
        return Ok((Some(SedAddr::Last), rest));
    }
    if s.starts_with('/') {
        let bytes = s.as_bytes();
        let mut i = 1;
        let mut pat = String::new();
        while i < bytes.len() {
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                if bytes[i + 1] == b'/' {
                    pat.push('/');
                } else {
                    pat.push('\\');
                    pat.push(bytes[i + 1] as char);
                }
                i += 2;
                continue;
            }
            if bytes[i] == b'/' {
                let re = Regex::new(&pat).map_err(|e| format!("bad regex /{pat}/: {e}"))?;
                return Ok((Some(SedAddr::Regex(re)), &s[i + 1..]));
            }
            let ch = s[i..].chars().next().unwrap();
            pat.push(ch);
            i += ch.len_utf8();
        }
        return Err("unterminated regex address".to_string());
    }
    let digits_len = s.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits_len > 0 {
        let n: usize = s[..digits_len]
            .parse()
            .map_err(|_| "invalid line number".to_string())?;
        return Ok((Some(SedAddr::Line(n)), &s[digits_len..]));
    }
    Ok((None, s))
}

fn parse_sed_subst(s: &str, extended: bool) -> Result<(SedAction, &str), String> {
    let mut chars = s.chars();
    let delim = chars.next().ok_or("missing delimiter after s")?;
    let mut i = delim.len_utf8();
    let mut pat = String::new();
    let mut rep = String::new();
    let mut stage = 0u8;

    while i < s.len() {
        let ch = s[i..].chars().next().unwrap();
        let clen = ch.len_utf8();
        if ch == '\\' && i + 1 < s.len() {
            let next = s[i + 1..].chars().next().unwrap();
            let nlen = next.len_utf8();
            if stage == 0 {
                if next == delim {
                    pat.push(delim);
                } else if !extended && matches!(next, '(' | ')' | '+' | '?' | '|' | '{' | '}') {
                    pat.push(next);
                } else {
                    pat.push('\\');
                    pat.push(next);
                }
            } else if next == delim {
                rep.push(delim);
            } else if next == 'n' {
                rep.push('\n');
            } else if next == 't' {
                rep.push('\t');
            } else if next.is_ascii_digit() {
                rep.push('$');
                rep.push(next);
            } else {
                rep.push(next);
            }
            i += 1 + nlen;
            continue;
        }
        if ch == delim {
            stage += 1;
            i += clen;
            if stage == 2 {
                break;
            }
            continue;
        }
        if stage == 0 {
            if !extended && matches!(ch, '(' | ')' | '+' | '?' | '{' | '}') {
                pat.push('\\');
            }
            pat.push(ch);
        } else {
            if ch == '&' {
                rep.push_str("${0}");
            } else if ch == '$' {
                rep.push_str("$$");
            } else {
                rep.push(ch);
            }
        }
        i += clen;
    }
    if stage < 2 {
        return Err("unterminated s command".to_string());
    }
    let rest = &s[i..];
    let mut global = false;
    let mut case_insensitive = false;
    let mut print = false;
    let mut consumed = 0;
    for ch in rest.chars() {
        match ch {
            'g' => {
                global = true;
                consumed += 1;
            }
            'i' | 'I' => {
                case_insensitive = true;
                consumed += 1;
            }
            'p' => {
                print = true;
                consumed += 1;
            }
            ';' | '\n' | ' ' | '\t' => break,
            other => return Err(format!("unsupported s flag '{other}'")),
        }
    }
    let re = RegexBuilder::new(&pat)
        .case_insensitive(case_insensitive)
        .build()
        .map_err(|e| format!("bad regex '{pat}': {e}"))?;
    Ok((
        SedAction::Subst {
            re,
            replacement: rep,
            global,
            print,
        },
        &rest[consumed..],
    ))
}

fn parse_sed_script(script: &str, extended: bool) -> Result<Vec<SedOp>, String> {
    let mut ops = Vec::new();
    let mut rest = script;
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == ';');
        if rest.is_empty() {
            break;
        }
        let (start, after_start) = parse_sed_addr(rest)?;
        let (end, mut after_addr) = if let Some(r) = after_start.trim_start().strip_prefix(',') {
            parse_sed_addr(r)?
        } else {
            (None, after_start)
        };
        after_addr = after_addr.trim_start();
        let negated = if let Some(r) = after_addr.strip_prefix('!') {
            after_addr = r.trim_start();
            true
        } else {
            false
        };
        let cmd = after_addr.chars().next().ok_or("missing sed command")?;
        let after_cmd = &after_addr[cmd.len_utf8()..];
        let (action, next_rest) = match cmd {
            'p' => (SedAction::Print, after_cmd),
            'd' => (SedAction::Delete, after_cmd),
            'q' => (SedAction::Quit, after_cmd),
            's' => parse_sed_subst(after_cmd, extended)?,
            other => return Err(format!("unsupported sed command '{other}'")),
        };
        ops.push(SedOp {
            start,
            end,
            negated,
            action,
        });
        rest = next_rest;
    }
    Ok(ops)
}

fn run_sed_ops(input: &str, ops: &[SedOp], quiet: bool) -> String {
    let lines: Vec<&str> = input.split_inclusive('\n').collect();
    let total = lines.len();
    let mut in_range = vec![false; ops.len()];
    let mut out = String::with_capacity(input.len());

    for (idx, raw_line) in lines.iter().enumerate() {
        let line_no = idx + 1;
        let is_last = line_no == total;
        let has_nl = raw_line.ends_with('\n');
        let mut line = raw_line.trim_end_matches('\n').to_string();
        let has_cr = line.ends_with('\r');
        if has_cr {
            line.pop();
        }
        let nl_ending = if has_cr && has_nl {
            "\r\n"
        } else if has_nl {
            "\n"
        } else {
            ""
        };

        let mut deleted = false;
        let mut quit_after = false;

        for (op_idx, op) in ops.iter().enumerate() {
            let active = match (&op.start, &op.end) {
                (None, None) => true,
                (Some(s), None) => s.matches(line_no, is_last, &line),
                (Some(s), Some(e)) => {
                    if in_range[op_idx] {
                        if e.matches(line_no, is_last, &line) {
                            in_range[op_idx] = false;
                        }
                        true
                    } else if s.matches(line_no, is_last, &line) {
                        if !e.matches(line_no, is_last, &line) {
                            in_range[op_idx] = true;
                        }
                        true
                    } else {
                        false
                    }
                }
                (None, Some(_)) => false,
            };
            let matched = if op.negated { !active } else { active };
            if !matched {
                continue;
            }
            match &op.action {
                SedAction::Print => {
                    out.push_str(&line);
                    out.push_str(nl_ending);
                }
                SedAction::Delete => {
                    deleted = true;
                    break;
                }
                SedAction::Quit => {
                    quit_after = true;
                    break;
                }
                SedAction::Subst {
                    re,
                    replacement,
                    global,
                    print,
                } => {
                    let changed = if *global {
                        let new_line = re.replace_all(&line, replacement.as_str());
                        let did = new_line != line;
                        if did {
                            line = new_line.into_owned();
                        }
                        did
                    } else {
                        let new_line = re.replace(&line, replacement.as_str());
                        let did = new_line != line;
                        if did {
                            line = new_line.into_owned();
                        }
                        did
                    };
                    if changed && *print {
                        out.push_str(&line);
                        out.push_str(nl_ending);
                    }
                }
            }
        }
        if !deleted && !quiet {
            out.push_str(&line);
            out.push_str(nl_ending);
        }
        if quit_after {
            break;
        }
    }
    out
}

impl ShellCommand for SedCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let raw_args = context.args.clone();
            let args = arg_strings(&raw_args);
            let cwd = context.state.cwd().clone();
            let env = context.state.env_vars().clone();
            let mut stdin = context.stdin;
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut quiet = false;
                let mut extended = false;
                let mut in_place: Option<String> = None;
                let mut scripts: Vec<String> = Vec::new();
                let mut files: Vec<String> = Vec::new();
                let mut i = 0;

                while i < args.len() {
                    let a = &args[i];
                    if a == "--" {
                        files.extend(args[i + 1..].iter().cloned());
                        break;
                    }
                    if a == "-n" || a == "--quiet" || a == "--silent" {
                        quiet = true;
                    } else if a == "-E" || a == "-r" || a == "--regexp-extended" {
                        extended = true;
                    } else if a == "-i" {
                        in_place = Some(String::new());
                    } else if let Some(suf) = a.strip_prefix("-i") {
                        in_place = Some(suf.to_string());
                    } else if a == "-e" || a == "--expression" {
                        i += 1;
                        if let Some(sc) = args.get(i) {
                            scripts.push(sc.clone());
                        }
                    } else if a == "-f" {
                        let buf = read_pipe_all(&mut stdin);
                        return try_external_fallback("sed", &raw_args, &cwd, &env, buf, &ctx, "-f script file");
                    } else if a.starts_with('-') && a.len() > 1 {
                        for ch in a[1..].chars() {
                            match ch {
                                'n' => quiet = true,
                                'E' | 'r' => extended = true,
                                'i' => in_place = Some(String::new()),
                                _ => {}
                            }
                        }
                    } else if scripts.is_empty() {
                        scripts.push(a.clone());
                    } else {
                        files.push(a.clone());
                    }
                    i += 1;
                }

                if scripts.is_empty() {
                    return (2, Vec::new(), b"sed: missing script\n".to_vec());
                }
                let combined = scripts.join("\n");
                let ops = match parse_sed_script(&combined, extended) {
                    Ok(o) => o,
                    Err(reason) => {
                        let buf = read_pipe_all(&mut stdin);
                        return try_external_fallback("sed", &raw_args, &cwd, &env, buf, &ctx, &reason);
                    }
                };

                if files.is_empty() {
                    let buf = read_pipe_all(&mut stdin);
                    let res = run_sed_ops(&String::from_utf8_lossy(&buf), &ops, quiet);
                    return (0, res.into_bytes(), Vec::new());
                }

                let mut out = String::new();
                let mut err = String::new();
                let mut code = 0;

                for f in files {
                    let access = if in_place.is_some() {
                        PathAccess::Write
                    } else {
                        PathAccess::Read
                    };
                    let resolved = match ctx.policy.check_path(&cwd, &f, access) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("sed: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let data = match ctx.cache.read_file(&resolved, &ctx.policy) {
                        Ok(b) => b,
                        Err(msg) => {
                            err.push_str(&format!("sed: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let rendered = run_sed_ops(&String::from_utf8_lossy(&data), &ops, quiet);
                    if let Some(ref bak) = in_place {
                        if !bak.is_empty() {
                            let bak_path = format!("{}{bak}", resolved.display());
                            let _ = fs::write(&bak_path, &*data);
                        }
                        if let Err(e) = fs::write(&resolved, rendered.as_bytes()) {
                            err.push_str(&format!("sed: {f}: {e}\n"));
                            code = 1;
                        } else {
                            ctx.cache.invalidate_path(&resolved);
                        }
                    } else {
                        out.push_str(&rendered);
                    }
                }
                (code, out.into_bytes(), err.into_bytes())
            })
            .await
            .unwrap_or((1, Vec::new(), b"sed: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── jq ───────────────────────────────────────────────────────────────────────

pub struct JqCommand {
    pub ctx: ExecCtx,
}

fn split_top_level(s: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut depth_paren = 0i32;
    let mut depth_brack = 0i32;
    let mut depth_brace = 0i32;
    let mut in_str = false;
    let mut escape = false;

    for ch in s.chars() {
        if in_str {
            cur.push(ch);
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_str = false;
            }
            continue;
        }
        match ch {
            '"' => {
                in_str = true;
                cur.push(ch);
            }
            '(' => {
                depth_paren += 1;
                cur.push(ch);
            }
            ')' => {
                depth_paren -= 1;
                cur.push(ch);
            }
            '[' => {
                depth_brack += 1;
                cur.push(ch);
            }
            ']' => {
                depth_brack -= 1;
                cur.push(ch);
            }
            '{' => {
                depth_brace += 1;
                cur.push(ch);
            }
            '}' => {
                depth_brace -= 1;
                cur.push(ch);
            }
            c if c == sep && depth_paren == 0 && depth_brack == 0 && depth_brace == 0 => {
                out.push(cur.trim().to_string());
                cur.clear();
            }
            _ => cur.push(ch),
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out
}

fn split_top_level_str<'a>(s: &'a str, needle: &str) -> Option<(&'a str, &'a str)> {
    let bytes = s.as_bytes();
    let nbytes = needle.as_bytes();
    let mut dp = 0i32;
    let mut db = 0i32;
    let mut dc = 0i32;
    let mut in_str = false;
    let mut esc = false;
    let mut i = 0;

    while i < bytes.len() {
        let b = bytes[i];
        if in_str {
            if esc {
                esc = false;
            } else if b == b'\\' {
                esc = true;
            } else if b == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        match b {
            b'"' => in_str = true,
            b'(' => dp += 1,
            b')' => dp -= 1,
            b'[' => db += 1,
            b']' => db -= 1,
            b'{' => dc += 1,
            b'}' => dc -= 1,
            _ => {
                if dp == 0 && db == 0 && dc == 0 && bytes[i..].starts_with(nbytes) {
                    return Some((s[..i].trim(), s[i + nbytes.len()..].trim()));
                }
            }
        }
        i += 1;
    }
    None
}

fn jq_truthy(v: &Value) -> bool {
    !matches!(v, Value::Null | Value::Bool(false))
}

fn jq_eval(expr: &str, input: &Value, vars: &HashMap<String, Value>) -> Result<Vec<Value>, String> {
    let expr = expr.trim();
    if expr.is_empty() || expr == "." {
        return Ok(vec![input.clone()]);
    }
    if expr.starts_with('(') && expr.ends_with(')') && split_top_level(expr, '|').len() == 1 {
        // Only strip outer parens if they wrap the whole expression.
        let mut depth = 0i32;
        let mut wraps_all = true;
        for (idx, ch) in expr.char_indices() {
            match ch {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 && idx + 1 < expr.len() {
                        wraps_all = false;
                        break;
                    }
                }
                _ => {}
            }
        }
        if wraps_all {
            return jq_eval(&expr[1..expr.len() - 1], input, vars);
        }
    }

    // Pipe `a | b`
    let pipes = split_top_level(expr, '|');
    if pipes.len() > 1 {
        let mut cur = vec![input.clone()];
        for stage in pipes {
            let mut next = Vec::new();
            for item in &cur {
                next.extend(jq_eval(&stage, item, vars)?);
            }
            cur = next;
        }
        return Ok(cur);
    }

    // Comma `a, b`
    let commas = split_top_level(expr, ',');
    if commas.len() > 1 {
        let mut out = Vec::new();
        for part in commas {
            out.extend(jq_eval(&part, input, vars)?);
        }
        return Ok(out);
    }

    // Alternative operator `a // b`
    if let Some((lhs, rhs)) = split_top_level_str(expr, "//") {
        let lv = jq_eval(lhs, input, vars)?;
        let good: Vec<Value> = lv.into_iter().filter(jq_truthy).collect();
        if !good.is_empty() {
            return Ok(good);
        }
        return jq_eval(rhs, input, vars);
    }

    // Logical `or` / `and`
    if let Some((lhs, rhs)) = split_top_level_str(expr, " or ") {
        let a = jq_eval(lhs, input, vars)?.into_iter().any(|v| jq_truthy(&v));
        let b = jq_eval(rhs, input, vars)?.into_iter().any(|v| jq_truthy(&v));
        return Ok(vec![Value::Bool(a || b)]);
    }
    if let Some((lhs, rhs)) = split_top_level_str(expr, " and ") {
        let a = jq_eval(lhs, input, vars)?.into_iter().any(|v| jq_truthy(&v));
        let b = jq_eval(rhs, input, vars)?.into_iter().any(|v| jq_truthy(&v));
        return Ok(vec![Value::Bool(a && b)]);
    }

    // Comparisons
    for op in ["==", "!=", "<=", ">=", "<", ">"] {
        if let Some((lhs, rhs)) = split_top_level_str(expr, op) {
            if !lhs.is_empty() && !rhs.is_empty() {
                let lv = jq_eval(lhs, input, vars)?.into_iter().next().unwrap_or(Value::Null);
                let rv = jq_eval(rhs, input, vars)?.into_iter().next().unwrap_or(Value::Null);
                let res = match op {
                    "==" => lv == rv,
                    "!=" => lv != rv,
                    "<" => jq_cmp(&lv, &rv) < 0,
                    "<=" => jq_cmp(&lv, &rv) <= 0,
                    ">" => jq_cmp(&lv, &rv) > 0,
                    ">=" => jq_cmp(&lv, &rv) >= 0,
                    _ => false,
                };
                return Ok(vec![Value::Bool(res)]);
            }
        }
    }

    // Array construction `[...]`
    if expr.starts_with('[') && expr.ends_with(']') {
        let inner = expr[1..expr.len() - 1].trim();
        if inner.is_empty() {
            return Ok(vec![Value::Array(Vec::new())]);
        }
        let items = jq_eval(inner, input, vars)?;
        return Ok(vec![Value::Array(items)]);
    }

    // Object construction `{a: .x, b}`
    if expr.starts_with('{') && expr.ends_with('}') {
        let inner = expr[1..expr.len() - 1].trim();
        let mut map = Map::new();
        if !inner.is_empty() {
            for field in split_top_level(inner, ',') {
                if let Some((k_raw, v_expr)) = split_top_level_str(&field, ":") {
                    let key = k_raw.trim_matches('"').trim_matches('\'').to_string();
                    let val = jq_eval(v_expr, input, vars)?
                        .into_iter()
                        .next()
                        .unwrap_or(Value::Null);
                    map.insert(key, val);
                } else {
                    let key = field.trim().trim_matches('"').to_string();
                    let val = input.get(&key).cloned().unwrap_or(Value::Null);
                    map.insert(key, val);
                }
            }
        }
        return Ok(vec![Value::Object(map)]);
    }

    // Variable `$name`
    if let Some(vname) = expr.strip_prefix('$') {
        if vname.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Ok(vec![vars.get(vname).cloned().unwrap_or(Value::Null)]);
        }
    }

    // Literals
    if expr == "null" {
        return Ok(vec![Value::Null]);
    }
    if expr == "true" {
        return Ok(vec![Value::Bool(true)]);
    }
    if expr == "false" {
        return Ok(vec![Value::Bool(false)]);
    }
    if let Ok(v) = serde_json::from_str::<Value>(expr) {
        return Ok(vec![v]);
    }

    // Built-in functions
    match expr {
        "empty" => return Ok(Vec::new()),
        "not" => return Ok(vec![Value::Bool(!jq_truthy(input))]),
        "type" => {
            let t = match input {
                Value::Null => "null",
                Value::Bool(_) => "boolean",
                Value::Number(_) => "number",
                Value::String(_) => "string",
                Value::Array(_) => "array",
                Value::Object(_) => "object",
            };
            return Ok(vec![Value::String(t.to_string())]);
        }
        "length" => {
            let n = match input {
                Value::Null => 0,
                Value::String(s) => s.chars().count(),
                Value::Array(a) => a.len(),
                Value::Object(m) => m.len(),
                Value::Number(num) => num.as_f64().unwrap_or(0.0).abs() as usize,
                _ => return Err("length: unsupported type".to_string()),
            };
            return Ok(vec![Value::Number(Number::from(n))]);
        }
        "keys" | "keys_unsorted" => {
            return match input {
                Value::Object(m) => {
                    let mut ks: Vec<String> = m.keys().cloned().collect();
                    if expr == "keys" {
                        ks.sort();
                    }
                    Ok(vec![Value::Array(ks.into_iter().map(Value::String).collect())])
                }
                Value::Array(a) => Ok(vec![Value::Array(
                    (0..a.len()).map(|i| Value::Number(Number::from(i))).collect(),
                )]),
                _ => Err("keys: expected object or array".to_string()),
            };
        }
        "values" => return Ok(if input.is_null() { Vec::new() } else { vec![input.clone()] }),
        "tostring" => {
            let s = match input {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            return Ok(vec![Value::String(s)]);
        }
        "tonumber" => {
            return match input {
                Value::Number(_) => Ok(vec![input.clone()]),
                Value::String(s) => serde_json::from_str::<Number>(s.trim())
                    .map(|n| vec![Value::Number(n)])
                    .map_err(|_| format!("cannot parse '{s}' as number")),
                _ => Err("tonumber: unsupported type".to_string()),
            };
        }
        "ascii_downcase" => {
            if let Value::String(s) = input {
                return Ok(vec![Value::String(s.to_ascii_lowercase())]);
            }
            return Err("ascii_downcase: expected string".to_string());
        }
        "ascii_upcase" => {
            if let Value::String(s) = input {
                return Ok(vec![Value::String(s.to_ascii_uppercase())]);
            }
            return Err("ascii_upcase: expected string".to_string());
        }
        "reverse" => {
            if let Value::Array(a) = input {
                let mut rev = a.clone();
                rev.reverse();
                return Ok(vec![Value::Array(rev)]);
            }
            return Err("reverse: expected array".to_string());
        }
        "sort" => {
            if let Value::Array(a) = input {
                let mut sorted = a.clone();
                sorted.sort_by(|x, y| jq_cmp(x, y).cmp(&0));
                return Ok(vec![Value::Array(sorted)]);
            }
            return Err("sort: expected array".to_string());
        }
        "unique" => {
            if let Value::Array(a) = input {
                let mut sorted = a.clone();
                sorted.sort_by(|x, y| jq_cmp(x, y).cmp(&0));
                sorted.dedup();
                return Ok(vec![Value::Array(sorted)]);
            }
            return Err("unique: expected array".to_string());
        }
        "first" => {
            if let Value::Array(a) = input {
                return Ok(vec![a.first().cloned().unwrap_or(Value::Null)]);
            }
            return Err("first: expected array".to_string());
        }
        "last" => {
            if let Value::Array(a) = input {
                return Ok(vec![a.last().cloned().unwrap_or(Value::Null)]);
            }
            return Err("last: expected array".to_string());
        }
        "add" => {
            if let Value::Array(a) = input {
                if a.is_empty() {
                    return Ok(vec![Value::Null]);
                }
                if a.iter().all(|v| v.is_number()) {
                    let sum: f64 = a.iter().filter_map(|v| v.as_f64()).sum();
                    return Ok(vec![if sum.fract() == 0.0 {
                        Value::Number(Number::from(sum as i64))
                    } else {
                        Number::from_f64(sum).map(Value::Number).unwrap_or(Value::Null)
                    }]);
                }
                if a.iter().all(|v| v.is_string()) {
                    let joined: String = a.iter().filter_map(|v| v.as_str()).collect();
                    return Ok(vec![Value::String(joined)]);
                }
                if a.iter().all(|v| v.is_array()) {
                    let flat: Vec<Value> = a
                        .iter()
                        .filter_map(|v| v.as_array())
                        .flatten()
                        .cloned()
                        .collect();
                    return Ok(vec![Value::Array(flat)]);
                }
            }
            return Err("add: unsupported input".to_string());
        }
        "to_entries" => {
            if let Value::Object(m) = input {
                let arr = m
                    .iter()
                    .map(|(k, v)| {
                        let mut o = Map::new();
                        o.insert("key".to_string(), Value::String(k.clone()));
                        o.insert("value".to_string(), v.clone());
                        Value::Object(o)
                    })
                    .collect();
                return Ok(vec![Value::Array(arr)]);
            }
            return Err("to_entries: expected object".to_string());
        }
        "from_entries" => {
            if let Value::Array(a) = input {
                let mut m = Map::new();
                for item in a {
                    let k = item
                        .get("key")
                        .or_else(|| item.get("name"))
                        .and_then(|v| v.as_str())
                        .ok_or("from_entries: missing key")?;
                    let v = item.get("value").cloned().unwrap_or(Value::Null);
                    m.insert(k.to_string(), v);
                }
                return Ok(vec![Value::Object(m)]);
            }
            return Err("from_entries: expected array".to_string());
        }
        _ => {}
    }

    // Parameterized functions: map(...), select(...), has(...), join(...), split(...), test(...), sort_by(...), del(...)
    if let Some(arg) = expr.strip_prefix("map(").and_then(|s| s.strip_suffix(')')) {
        let Value::Array(arr) = input else {
            return Err("map: expected array".to_string());
        };
        let mut out = Vec::new();
        for item in arr {
            out.extend(jq_eval(arg, item, vars)?);
        }
        return Ok(vec![Value::Array(out)]);
    }
    if let Some(arg) = expr.strip_prefix("select(").and_then(|s| s.strip_suffix(')')) {
        let cond = jq_eval(arg, input, vars)?.into_iter().any(|v| jq_truthy(&v));
        return Ok(if cond { vec![input.clone()] } else { Vec::new() });
    }
    if let Some(arg) = expr.strip_prefix("has(").and_then(|s| s.strip_suffix(')')) {
        let key = jq_eval(arg, input, vars)?
            .into_iter()
            .next()
            .unwrap_or(Value::Null);
        let ok = match (input, key) {
            (Value::Object(m), Value::String(k)) => m.contains_key(&k),
            (Value::Array(a), Value::Number(n)) => n.as_u64().is_some_and(|i| (i as usize) < a.len()),
            _ => false,
        };
        return Ok(vec![Value::Bool(ok)]);
    }
    if let Some(arg) = expr.strip_prefix("join(").and_then(|s| s.strip_suffix(')')) {
        let sep = jq_eval(arg, input, vars)?
            .into_iter()
            .next()
            .and_then(|v| v.as_str().map(String::from))
            .unwrap_or_default();
        let Value::Array(arr) = input else {
            return Err("join: expected array".to_string());
        };
        let parts: Vec<String> = arr
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                Value::String(s) => s.clone(),
                other => other.to_string(),
            })
            .collect();
        return Ok(vec![Value::String(parts.join(&sep))]);
    }
    if let Some(arg) = expr.strip_prefix("split(").and_then(|s| s.strip_suffix(')')) {
        let sep = jq_eval(arg, input, vars)?
            .into_iter()
            .next()
            .and_then(|v| v.as_str().map(String::from))
            .unwrap_or_default();
        let Value::String(s) = input else {
            return Err("split: expected string".to_string());
        };
        let parts = s.split(&sep).map(|p| Value::String(p.to_string())).collect();
        return Ok(vec![Value::Array(parts)]);
    }
    if let Some(arg) = expr.strip_prefix("test(").and_then(|s| s.strip_suffix(')')) {
        let pat = jq_eval(arg, input, vars)?
            .into_iter()
            .next()
            .and_then(|v| v.as_str().map(String::from))
            .ok_or("test: pattern must be string")?;
        let Value::String(s) = input else {
            return Ok(vec![Value::Bool(false)]);
        };
        let re = Regex::new(&pat).map_err(|e| format!("test: bad regex: {e}"))?;
        return Ok(vec![Value::Bool(re.is_match(s))]);
    }
    if let Some(arg) = expr.strip_prefix("sort_by(").and_then(|s| s.strip_suffix(')')) {
        let Value::Array(arr) = input else {
            return Err("sort_by: expected array".to_string());
        };
        let mut keyed: Vec<(Value, Value)> = Vec::with_capacity(arr.len());
        for item in arr {
            let k = jq_eval(arg, item, vars)?
                .into_iter()
                .next()
                .unwrap_or(Value::Null);
            keyed.push((k, item.clone()));
        }
        keyed.sort_by(|(a, _), (b, _)| jq_cmp(a, b).cmp(&0));
        return Ok(vec![Value::Array(keyed.into_iter().map(|(_, v)| v).collect())]);
    }
    if let Some(arg) = expr.strip_prefix("del(").and_then(|s| s.strip_suffix(')')) {
        let key = arg.trim().trim_start_matches('.').trim_matches('"');
        if let Value::Object(m) = input {
            let mut copy = m.clone();
            copy.remove(key);
            return Ok(vec![Value::Object(copy)]);
        }
        return Ok(vec![input.clone()]);
    }

    // Path traversal `.foo.bar[0].baz[]?`
    if expr.starts_with('.') {
        return jq_eval_path(expr, input);
    }

    Err(format!("unsupported jq expression: {expr}"))
}

fn jq_cmp(a: &Value, b: &Value) -> i32 {
    let rank = |v: &Value| match v {
        Value::Null => 0,
        Value::Bool(false) => 1,
        Value::Bool(true) => 2,
        Value::Number(_) => 3,
        Value::String(_) => 4,
        Value::Array(_) => 5,
        Value::Object(_) => 6,
    };
    let ra = rank(a);
    let rb = rank(b);
    if ra != rb {
        return if ra < rb { -1 } else { 1 };
    }
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let fx = x.as_f64().unwrap_or(0.0);
            let fy = y.as_f64().unwrap_or(0.0);
            if fx < fy {
                -1
            } else if fx > fy {
                1
            } else {
                0
            }
        }
        (Value::String(x), Value::String(y)) => match x.cmp(y) {
            std::cmp::Ordering::Less => -1,
            std::cmp::Ordering::Equal => 0,
            std::cmp::Ordering::Greater => 1,
        },
        _ => a.to_string().cmp(&b.to_string()) as i32,
    }
}

fn jq_eval_path(expr: &str, input: &Value) -> Result<Vec<Value>, String> {
    let mut cur = vec![input.clone()];
    let bytes = expr.as_bytes();
    let mut i = 1; // skip leading '.'

    while i < bytes.len() {
        if bytes[i] == b'.' {
            i += 1;
            continue;
        }
        if bytes[i] == b'?' {
            i += 1;
            continue;
        }
        if bytes[i] == b'[' {
            let Some(close) = expr[i..].find(']') else {
                return Err("unterminated '[' in jq path".to_string());
            };
            let inside = expr[i + 1..i + close].trim();
            i += close + 1;
            let optional = bytes.get(i) == Some(&b'?');
            if optional {
                i += 1;
            }
            let mut next = Vec::new();
            for item in cur {
                if inside.is_empty() {
                    match item {
                        Value::Array(a) => next.extend(a),
                        Value::Object(m) => next.extend(m.into_values()),
                        _ if optional => {}
                        _ => return Err("cannot iterate over scalar".to_string()),
                    }
                } else if inside.starts_with('"') && inside.ends_with('"') {
                    let key = &inside[1..inside.len() - 1];
                    match item {
                        Value::Object(m) => next.push(m.get(key).cloned().unwrap_or(Value::Null)),
                        Value::Null => next.push(Value::Null),
                        _ if optional => {}
                        _ => return Err(format!("cannot index with \"{key}\"")),
                    }
                } else if let Some((a_s, b_s)) = inside.split_once(':') {
                    match item {
                        Value::Array(arr) => {
                            let len = arr.len() as isize;
                            let start = a_s.trim().parse::<isize>().unwrap_or(0);
                            let end = b_s.trim().parse::<isize>().unwrap_or(len);
                            let s = (if start < 0 { len + start } else { start }).clamp(0, len) as usize;
                            let e = (if end < 0 { len + end } else { end }).clamp(0, len) as usize;
                            next.push(Value::Array(if s <= e { arr[s..e].to_vec() } else { Vec::new() }));
                        }
                        _ if optional => {}
                        _ => return Err("slice requires array".to_string()),
                    }
                } else if let Ok(idx) = inside.parse::<isize>() {
                    match item {
                        Value::Array(arr) => {
                            let len = arr.len() as isize;
                            let pos = if idx < 0 { len + idx } else { idx };
                            let v = if pos >= 0 && pos < len {
                                arr[pos as usize].clone()
                            } else {
                                Value::Null
                            };
                            next.push(v);
                        }
                        Value::Null => next.push(Value::Null),
                        _ if optional => {}
                        _ => return Err("cannot index non-array with integer".to_string()),
                    }
                } else {
                    return Err(format!("unsupported bracket index [{inside}]"));
                }
            }
            cur = next;
            continue;
        }
        // Field name `.foo` or `."foo"`
        let field = if bytes[i] == b'"' {
            let start = i + 1;
            let Some(end_rel) = expr[start..].find('"') else {
                return Err("unterminated quoted field".to_string());
            };
            let f = expr[start..start + end_rel].to_string();
            i = start + end_rel + 1;
            f
        } else {
            let start = i;
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'-')
            {
                i += 1;
            }
            if i == start {
                return Err(format!("unexpected character in jq path: {}", &expr[i..]));
            }
            expr[start..i].to_string()
        };
        let optional = bytes.get(i) == Some(&b'?');
        if optional {
            i += 1;
        }
        let mut next = Vec::new();
        for item in cur {
            match item {
                Value::Object(m) => next.push(m.get(&field).cloned().unwrap_or(Value::Null)),
                Value::Null => next.push(Value::Null),
                _ if optional => {}
                _ => return Err(format!("cannot index non-object with .{field}")),
            }
        }
        cur = next;
    }
    Ok(cur)
}

fn sort_json_keys(v: &Value) -> Value {
    match v {
        Value::Array(a) => Value::Array(a.iter().map(sort_json_keys).collect()),
        Value::Object(m) => {
            let mut btree = BTreeMap::new();
            for (k, val) in m {
                btree.insert(k.clone(), sort_json_keys(val));
            }
            let mut out = Map::new();
            for (k, val) in btree {
                out.insert(k, val);
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

impl ShellCommand for JqCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let raw_args = context.args.clone();
            let args = arg_strings(&raw_args);
            let cwd = context.state.cwd().clone();
            let env = context.state.env_vars().clone();
            let mut stdin = context.stdin;
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut raw_output = false;
                let mut compact = false;
                let mut exit_status = false;
                let mut slurp = false;
                let mut sort_keys = false;
                let mut vars: HashMap<String, Value> = HashMap::new();
                let mut filter: Option<String> = None;
                let mut files: Vec<String> = Vec::new();
                let mut i = 0;

                while i < args.len() {
                    let a = &args[i];
                    if a == "--" {
                        files.extend(args[i + 1..].iter().cloned());
                        break;
                    }
                    match a.as_str() {
                        "-r" | "--raw-output" => raw_output = true,
                        "-c" | "--compact-output" => compact = true,
                        "-e" | "--exit-status" => exit_status = true,
                        "-s" | "--slurp" => slurp = true,
                        "-S" | "--sort-keys" => sort_keys = true,
                        "--arg" => {
                            if let (Some(k), Some(v)) = (args.get(i + 1), args.get(i + 2)) {
                                vars.insert(k.clone(), Value::String(v.clone()));
                                i += 2;
                            }
                        }
                        "--argjson" => {
                            if let (Some(k), Some(v)) = (args.get(i + 1), args.get(i + 2)) {
                                if let Ok(parsed) = serde_json::from_str::<Value>(v) {
                                    vars.insert(k.clone(), parsed);
                                }
                                i += 2;
                            }
                        }
                        s if s.starts_with('-') && s.len() > 1 => {
                            for ch in s[1..].chars() {
                                match ch {
                                    'r' => raw_output = true,
                                    'c' => compact = true,
                                    'e' => exit_status = true,
                                    's' => slurp = true,
                                    'S' => sort_keys = true,
                                    _ => {}
                                }
                            }
                        }
                        _ => {
                            if filter.is_none() {
                                filter = Some(a.clone());
                            } else {
                                files.push(a.clone());
                            }
                        }
                    }
                    i += 1;
                }

                let expr = filter.unwrap_or_else(|| ".".to_string());
                let mut raw_inputs: Vec<String> = Vec::new();
                let mut stdin_buf = Vec::new();

                if files.is_empty() {
                    stdin_buf = read_pipe_all(&mut stdin);
                    raw_inputs.push(String::from_utf8_lossy(&stdin_buf).into_owned());
                } else {
                    for f in &files {
                        let resolved = match ctx.policy.check_path(&cwd, f, PathAccess::Read) {
                            Ok(p) => p,
                            Err(msg) => return (2, Vec::new(), format!("jq: {msg}\n").into_bytes()),
                        };
                        match ctx.cache.read_file(&resolved, &ctx.policy) {
                            Ok(b) => raw_inputs.push(String::from_utf8_lossy(&b).into_owned()),
                            Err(msg) => return (2, Vec::new(), format!("jq: {msg}\n").into_bytes()),
                        }
                    }
                }

                let mut parsed_docs: Vec<Value> = Vec::new();
                for text in &raw_inputs {
                    let stream = serde_json::Deserializer::from_str(text).into_iter::<Value>();
                    for item in stream {
                        match item {
                            Ok(v) => parsed_docs.push(v),
                            Err(e) => {
                                return (5, Vec::new(), format!("jq: parse error: {e}\n").into_bytes());
                            }
                        }
                    }
                }
                let inputs = if slurp {
                    vec![Value::Array(parsed_docs)]
                } else {
                    parsed_docs
                };

                let mut out = String::new();
                let mut last_val: Option<Value> = None;
                for doc in &inputs {
                    let results = match jq_eval(&expr, doc, &vars) {
                        Ok(r) => r,
                        Err(reason) => {
                            return try_external_fallback(
                                "jq",
                                &raw_args,
                                &cwd,
                                &env,
                                stdin_buf,
                                &ctx,
                                &reason,
                            );
                        }
                    };
                    for v in results {
                        let v = if sort_keys { sort_json_keys(&v) } else { v };
                        last_val = Some(v.clone());
                        if raw_output {
                            if let Value::String(s) = &v {
                                out.push_str(s);
                                out.push('\n');
                                continue;
                            }
                        }
                        let formatted = if compact {
                            serde_json::to_string(&v).unwrap_or_default()
                        } else {
                            serde_json::to_string_pretty(&v).unwrap_or_default()
                        };
                        out.push_str(&formatted);
                        out.push('\n');
                    }
                }
                let code = if exit_status {
                    match last_val {
                        Some(ref v) if jq_truthy(v) => 0,
                        Some(_) => 1,
                        None => 4,
                    }
                } else {
                    0
                };
                (code, out.into_bytes(), Vec::new())
            })
            .await
            .unwrap_or((1, Vec::new(), b"jq: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── awk ──────────────────────────────────────────────────────────────────────

pub struct AwkCommand {
    pub ctx: ExecCtx,
}

#[derive(Clone)]
enum AwkPat {
    Always,
    Begin,
    End,
    Regex(Regex),
    Expr(String),
}

#[derive(Clone)]
struct AwkRule {
    pat: AwkPat,
    body: String,
}

fn parse_awk_program(prog: &str) -> Result<Vec<AwkRule>, String> {
    if prog.contains("system(") || prog.contains("getline") || prog.contains("function ") {
        return Err("unsupported awk construct".to_string());
    }
    let mut rules = Vec::new();
    let bytes = prog.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b';') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let pat_start = i;
        let mut in_str = false;
        let mut in_re = false;
        while i < bytes.len() {
            let b = bytes[i];
            if in_str {
                if b == b'\\' && i + 1 < bytes.len() {
                    i += 2;
                    continue;
                }
                if b == b'"' {
                    in_str = false;
                }
                i += 1;
                continue;
            }
            if in_re {
                if b == b'\\' && i + 1 < bytes.len() {
                    i += 2;
                    continue;
                }
                if b == b'/' {
                    in_re = false;
                }
                i += 1;
                continue;
            }
            if b == b'"' {
                in_str = true;
                i += 1;
                continue;
            }
            if b == b'/' && prog[pat_start..i].trim().is_empty() {
                in_re = true;
                i += 1;
                continue;
            }
            if b == b'{' {
                break;
            }
            i += 1;
        }
        let pat_raw = prog[pat_start..i].trim();
        let pat = if pat_raw.is_empty() {
            AwkPat::Always
        } else if pat_raw == "BEGIN" {
            AwkPat::Begin
        } else if pat_raw == "END" {
            AwkPat::End
        } else if pat_raw.starts_with('/') && pat_raw.ends_with('/') && pat_raw.len() >= 2 {
            let re = Regex::new(&pat_raw[1..pat_raw.len() - 1])
                .map_err(|e| format!("bad regex {pat_raw}: {e}"))?;
            AwkPat::Regex(re)
        } else {
            AwkPat::Expr(pat_raw.to_string())
        };

        let body = if i < bytes.len() && bytes[i] == b'{' {
            i += 1;
            let body_start = i;
            let mut depth = 1i32;
            let mut in_s = false;
            while i < bytes.len() && depth > 0 {
                let b = bytes[i];
                if in_s {
                    if b == b'\\' && i + 1 < bytes.len() {
                        i += 2;
                        continue;
                    }
                    if b == b'"' {
                        in_s = false;
                    }
                } else if b == b'"' {
                    in_s = true;
                } else if b == b'{' {
                    depth += 1;
                } else if b == b'}' {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                i += 1;
            }
            if depth != 0 {
                return Err("unclosed '{' in awk program".to_string());
            }
            let b_str = prog[body_start..i].trim().to_string();
            i += 1;
            b_str
        } else {
            "print $0".to_string()
        };
        rules.push(AwkRule { pat, body });
    }
    Ok(rules)
}

fn awk_eval_val(
    expr: &str,
    line: &str,
    fields: &[&str],
    nr: usize,
    nf: usize,
    filename: &str,
    vars: &HashMap<String, String>,
) -> String {
    let e = expr.trim();
    if e.is_empty() {
        return String::new();
    }
    if e.starts_with('"') && e.ends_with('"') && e.len() >= 2 {
        return e[1..e.len() - 1]
            .replace("\\t", "\t")
            .replace("\\n", "\n")
            .replace("\\\"", "\"");
    }
    if e == "$0" {
        return line.to_string();
    }
    if e == "NR" {
        return nr.to_string();
    }
    if e == "NF" {
        return nf.to_string();
    }
    if e == "$NF" {
        return fields.last().copied().unwrap_or("").to_string();
    }
    if e == "FILENAME" {
        return filename.to_string();
    }
    if let Some(num) = e.strip_prefix('$') {
        if let Ok(idx) = num.parse::<usize>() {
            return if idx == 0 {
                line.to_string()
            } else {
                fields.get(idx - 1).copied().unwrap_or("").to_string()
            };
        }
    }
    if let Some(v) = vars.get(e) {
        return v.clone();
    }
    if e.parse::<f64>().is_ok() {
        return e.to_string();
    }
    // Concatenation of space-separated tokens (e.g., `$1 ":" $2`)
    let mut parts = Vec::new();
    let mut cur = String::new();
    let mut in_s = false;
    for ch in e.chars() {
        if ch == '"' {
            in_s = !in_s;
            cur.push(ch);
        } else if !in_s && ch.is_ascii_whitespace() {
            if !cur.is_empty() {
                parts.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        parts.push(cur);
    }
    if parts.len() > 1 {
        return parts
            .iter()
            .map(|p| awk_eval_val(p, line, fields, nr, nf, filename, vars))
            .collect();
    }
    String::new()
}

fn awk_eval_cond(
    expr: &str,
    line: &str,
    fields: &[&str],
    nr: usize,
    nf: usize,
    filename: &str,
    vars: &HashMap<String, String>,
) -> bool {
    let e = expr.trim();
    if let Some((a, b)) = split_top_level_str(e, "&&") {
        return awk_eval_cond(a, line, fields, nr, nf, filename, vars)
            && awk_eval_cond(b, line, fields, nr, nf, filename, vars);
    }
    if let Some((a, b)) = split_top_level_str(e, "||") {
        return awk_eval_cond(a, line, fields, nr, nf, filename, vars)
            || awk_eval_cond(b, line, fields, nr, nf, filename, vars);
    }
    for op in ["==", "!=", "<=", ">=", "<", ">"] {
        if let Some((a, b)) = split_top_level_str(e, op) {
            let va = awk_eval_val(a, line, fields, nr, nf, filename, vars);
            let vb = awk_eval_val(b, line, fields, nr, nf, filename, vars);
            if let (Ok(na), Ok(nb)) = (va.parse::<f64>(), vb.parse::<f64>()) {
                return match op {
                    "==" => (na - nb).abs() < f64::EPSILON,
                    "!=" => (na - nb).abs() >= f64::EPSILON,
                    "<=" => na <= nb,
                    ">=" => na >= nb,
                    "<" => na < nb,
                    ">" => na > nb,
                    _ => false,
                };
            }
            return match op {
                "==" => va == vb,
                "!=" => va != vb,
                "<=" => va <= vb,
                ">=" => va >= vb,
                "<" => va < vb,
                ">" => va > vb,
                _ => false,
            };
        }
    }
    let val = awk_eval_val(e, line, fields, nr, nf, filename, vars);
    if let Ok(n) = val.parse::<f64>() {
        n != 0.0
    } else {
        !val.is_empty()
    }
}

#[allow(clippy::too_many_arguments)]
fn awk_exec_body(
    body: &str,
    line: &str,
    fields: &[&str],
    nr: usize,
    nf: usize,
    filename: &str,
    vars: &mut HashMap<String, String>,
    out: &mut String,
) -> Result<(), String> {
    let ofs = vars.get("OFS").cloned().unwrap_or_else(|| " ".to_string());
    for stmt in split_top_level(body, ';') {
        let s = stmt.trim();
        if s.is_empty() {
            continue;
        }
        if s == "print" {
            out.push_str(line);
            out.push('\n');
            continue;
        }
        if let Some(rest) = s.strip_prefix("print ").or_else(|| s.strip_prefix("print\t")) {
            let items = split_top_level(rest, ',');
            let rendered: Vec<String> = items
                .iter()
                .map(|it| awk_eval_val(it, line, fields, nr, nf, filename, vars))
                .collect();
            out.push_str(&rendered.join(&ofs));
            out.push('\n');
            continue;
        }
        if let Some((lhs, rhs)) = s.split_once("+=") {
            let k = lhs.trim().to_string();
            let cur: f64 = vars.get(&k).and_then(|v| v.parse().ok()).unwrap_or(0.0);
            let add: f64 = awk_eval_val(rhs, line, fields, nr, nf, filename, vars)
                .parse()
                .unwrap_or(0.0);
            let sum = cur + add;
            vars.insert(
                k,
                if sum.fract() == 0.0 {
                    format!("{}", sum as i64)
                } else {
                    format!("{sum}")
                },
            );
            continue;
        }
        if let Some(name) = s.strip_suffix("++") {
            let k = name.trim().to_string();
            let cur: i64 = vars.get(&k).and_then(|v| v.parse().ok()).unwrap_or(0);
            vars.insert(k, (cur + 1).to_string());
            continue;
        }
        if let Some((lhs, rhs)) = s.split_once('=') {
            if !lhs.ends_with(['!', '<', '>', '=']) && !rhs.starts_with('=') {
                let k = lhs.trim().to_string();
                let v = awk_eval_val(rhs, line, fields, nr, nf, filename, vars);
                vars.insert(k, v);
                continue;
            }
        }
        return Err(format!("unsupported awk statement: {s}"));
    }
    Ok(())
}

impl ShellCommand for AwkCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let raw_args = context.args.clone();
            let args = arg_strings(&raw_args);
            let cwd = context.state.cwd().clone();
            let env = context.state.env_vars().clone();
            let mut stdin = context.stdin;
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut fs_sep: Option<String> = None;
                let mut vars: HashMap<String, String> = HashMap::new();
                let mut program: Option<String> = None;
                let mut files: Vec<String> = Vec::new();
                let mut i = 0;

                while i < args.len() {
                    let a = &args[i];
                    if a == "--" {
                        files.extend(args[i + 1..].iter().cloned());
                        break;
                    }
                    if a == "-F" {
                        i += 1;
                        if let Some(s) = args.get(i) {
                            fs_sep = Some(s.clone());
                        }
                    } else if let Some(s) = a.strip_prefix("-F") {
                        fs_sep = Some(s.to_string());
                    } else if a == "-v" {
                        i += 1;
                        if let Some(kv) = args.get(i) {
                            if let Some((k, v)) = kv.split_once('=') {
                                vars.insert(k.to_string(), v.to_string());
                            }
                        }
                    } else if program.is_none() && !a.starts_with('-') {
                        program = Some(a.clone());
                    } else if !a.starts_with('-') {
                        files.push(a.clone());
                    }
                    i += 1;
                }

                let Some(prog_text) = program else {
                    return (2, Vec::new(), b"awk: missing program\n".to_vec());
                };
                let rules = match parse_awk_program(&prog_text) {
                    Ok(r) => r,
                    Err(reason) => {
                        let buf = read_pipe_all(&mut stdin);
                        return try_external_fallback("awk", &raw_args, &cwd, &env, buf, &ctx, &reason);
                    }
                };

                let mut stdin_buf = Vec::new();
                let mut inputs: Vec<(String, String)> = Vec::new();
                if files.is_empty() {
                    stdin_buf = read_pipe_all(&mut stdin);
                    inputs.push((String::new(), String::from_utf8_lossy(&stdin_buf).into_owned()));
                } else {
                    for f in &files {
                        let resolved = match ctx.policy.check_path(&cwd, f, PathAccess::Read) {
                            Ok(p) => p,
                            Err(msg) => return (2, Vec::new(), format!("awk: {msg}\n").into_bytes()),
                        };
                        match ctx.cache.read_file(&resolved, &ctx.policy) {
                            Ok(b) => inputs.push((f.clone(), String::from_utf8_lossy(&b).into_owned())),
                            Err(msg) => return (2, Vec::new(), format!("awk: {msg}\n").into_bytes()),
                        }
                    }
                }

                let mut out = String::new();
                for r in &rules {
                    if matches!(r.pat, AwkPat::Begin) {
                        if let Err(reason) = awk_exec_body(&r.body, "", &[], 0, 0, "", &mut vars, &mut out) {
                            return try_external_fallback("awk", &raw_args, &cwd, &env, stdin_buf, &ctx, &reason);
                        }
                    }
                }

                let mut nr = 0usize;
                for (fname, text) in &inputs {
                    for raw_line in text.lines() {
                        nr += 1;
                        let line = raw_line.trim_end_matches('\r');
                        let fields: Vec<&str> = match &fs_sep {
                            Some(sep) if !sep.is_empty() => line.split(sep.as_str()).collect(),
                            _ => line.split_whitespace().collect(),
                        };
                        let nf = fields.len();
                        for r in &rules {
                            let matched = match &r.pat {
                                AwkPat::Begin | AwkPat::End => false,
                                AwkPat::Always => true,
                                AwkPat::Regex(re) => re.is_match(line),
                                AwkPat::Expr(e) => awk_eval_cond(e, line, &fields, nr, nf, fname, &vars),
                            };
                            if matched {
                                if let Err(reason) = awk_exec_body(&r.body, line, &fields, nr, nf, fname, &mut vars, &mut out) {
                                    return try_external_fallback("awk", &raw_args, &cwd, &env, stdin_buf, &ctx, &reason);
                                }
                            }
                        }
                    }
                }

                for r in &rules {
                    if matches!(r.pat, AwkPat::End) {
                        if let Err(reason) = awk_exec_body(&r.body, "", &[], nr, 0, "", &mut vars, &mut out) {
                            return try_external_fallback("awk", &raw_args, &cwd, &env, stdin_buf, &ctx, &reason);
                        }
                    }
                }

                (0, out.into_bytes(), Vec::new())
            })
            .await
            .unwrap_or((1, Vec::new(), b"awk: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── outline ──────────────────────────────────────────────────────────────────

pub struct OutlineCommand {
    pub ctx: ExecCtx,
}

const DEFAULT_OUTLINE_MAX_LINES: usize = 120;
const DEFAULT_OUTLINE_MAX_FILES: usize = 80;
const MAX_OUTLINE_LINES: usize = 2000;
const MAX_OUTLINE_FILES: usize = 1000;

const OUTLINE_EXCLUDED_DIRS: &[&str] = &[
    "node_modules",
    "target",
    ".git",
    "dist",
    "build",
    "__pycache__",
    ".venv",
    ".next",
];

const OUTLINE_BINARY_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "tiff", "wasm", "exe", "dll", "so",
    "dylib", "pdf", "zip", "tar", "gz", "bz2", "xz", "7z", "rar", "mp3", "mp4", "wav", "ogg",
    "webm", "mov", "ttf", "otf", "woff", "woff2", "eot", "bin", "o", "a", "rlib", "rmeta",
    "class", "jar", "pyc", "pyo", "pdb", "lib", "sqlite", "db",
];

fn clip_outline_line(line: &str) -> &str {
    let trimmed = line.trim();
    if trimmed.len() > 140 {
        &trimmed[..trimmed.floor_char_boundary(140)]
    } else {
        trimmed
    }
}

fn is_control_keyword(word: &str) -> bool {
    matches!(
        word,
        "if" | "else"
            | "for"
            | "while"
            | "switch"
            | "return"
            | "case"
            | "goto"
            | "sizeof"
            | "catch"
            | "throw"
            | "delete"
            | "new"
            | "typeof"
            | "using"
            | "lock"
            | "fixed"
            | "foreach"
            | "synchronized"
    )
}

fn push_hit(hits: &mut Vec<String>, max_lines: usize, truncated: &mut bool, line: String) -> bool {
    if hits.len() >= max_lines {
        *truncated = true;
        return false;
    }
    hits.push(line);
    true
}

fn outline_file_with_more(display_path: &str, text: &str, max_lines: usize) -> (Vec<String>, bool) {
    let ext = Path::new(display_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let mut hits = Vec::new();
    let mut truncated = false;

    if max_lines == 0 {
        return (hits, !text.trim().is_empty());
    }

    if ext == "json" {
        match serde_json::from_str::<Value>(text) {
            Ok(Value::Object(map)) => {
                for (k, v) in map.iter() {
                    let kind = match v {
                        Value::Array(a) => format!("array[{}]", a.len()),
                        Value::Object(m) => format!("object{{{}}}", m.len()),
                        Value::String(_) => "string".to_string(),
                        Value::Number(_) => "number".to_string(),
                        Value::Bool(_) => "bool".to_string(),
                        Value::Null => "null".to_string(),
                    };
                    if !push_hit(
                        &mut hits,
                        max_lines,
                        &mut truncated,
                        format!("{display_path}: key \"{k}\" ({kind})"),
                    ) {
                        break;
                    }
                }
                return (hits, truncated);
            }
            Ok(Value::Array(arr)) => {
                hits.push(format!("{display_path}: array[{}]", arr.len()));
                return (hits, false);
            }
            _ => {}
        }
    }

    // Markdown: track fenced code blocks so `# comment` inside ```bash isn't emitted as H1.
    if matches!(ext.as_str(), "md" | "markdown" | "mdx") {
        let Ok(re) = Regex::new(r"^#{1,6}\s+\S") else {
            return (hits, false);
        };
        let mut in_fence = false;
        let mut fence_ch = b'`';
        for (idx, raw) in text.lines().enumerate() {
            let line = raw.trim_end_matches('\r');
            let trimmed = line.trim_start();
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                let ch = trimmed.as_bytes()[0];
                if !in_fence {
                    in_fence = true;
                    fence_ch = ch;
                } else if ch == fence_ch {
                    in_fence = false;
                }
                continue;
            }
            if !in_fence && re.is_match(line) {
                let clipped = clip_outline_line(line);
                if !push_hit(
                    &mut hits,
                    max_lines,
                    &mut truncated,
                    format!("{display_path}:{}: {clipped}", idx + 1),
                ) {
                    break;
                }
            }
        }
        return (hits, truncated);
    }

    // CSS / SCSS / Sass / Less: skip /* ... */ block comments, emit top-level selectors & at-rules.
    if matches!(ext.as_str(), "css" | "scss" | "sass" | "less") {
        let Ok(at_re) = Regex::new(
            r"^\s*@(?:media|keyframes|layer|supports|mixin|function|font-face|container|page|property)\b",
        ) else {
            return (hits, false);
        };
        let mut in_comment = false;
        for (idx, raw) in text.lines().enumerate() {
            let line = raw.trim_end_matches('\r');
            let trimmed = line.trim();
            if in_comment {
                if trimmed.contains("*/") {
                    in_comment = false;
                }
                continue;
            }
            if trimmed.starts_with("/*") {
                if !trimmed.contains("*/") {
                    in_comment = true;
                }
                continue;
            }
            if trimmed.is_empty() || trimmed.starts_with("//") {
                continue;
            }
            let is_top_selector = !line.starts_with([' ', '\t'])
                && trimmed.ends_with('{')
                && !trimmed.starts_with('}')
                && !trimmed.starts_with('@');
            if at_re.is_match(line) || is_top_selector {
                let clipped = clip_outline_line(line);
                if !push_hit(
                    &mut hits,
                    max_lines,
                    &mut truncated,
                    format!("{display_path}:{}: {clipped}", idx + 1),
                ) {
                    break;
                }
            }
        }
        return (hits, truncated);
    }

    // C / C++: declarations, macros, and column-0 function definitions/prototypes.
    if matches!(
        ext.as_str(),
        "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx"
    ) {
        let Ok(decl_re) = Regex::new(
            r"^\s*(?:template\s*<[^>]*>\s*)?(?:(?:typedef|static|inline|extern|virtual|constexpr)\s+)*(?:struct|class|enum|union|namespace|typedef|using)\s+[A-Za-z_]",
        ) else {
            return (hits, false);
        };
        let Ok(macro_re) = Regex::new(r"^\s*#\s*define\s+[A-Za-z_]\w*") else {
            return (hits, false);
        };
        let Ok(fn_re) = Regex::new(
            r"^(?:[A-Za-z_][\w:*&<>\s]*?\s+)?([A-Za-z_~][\w:~]*)\s*\([^;]*\)\s*(?:const\s*)?(?:noexcept\s*)?(?:override\s*)?(?:final\s*)?(?:\{|;)?\s*$",
        ) else {
            return (hits, false);
        };
        for (idx, raw) in text.lines().enumerate() {
            let line = raw.trim_end_matches('\r');
            let trimmed = line.trim();
            if trimmed.is_empty()
                || trimmed.starts_with("//")
                || trimmed.starts_with("/*")
                || trimmed.starts_with('*')
            {
                continue;
            }
            let matched = decl_re.is_match(line)
                || macro_re.is_match(line)
                || (!line.starts_with([' ', '\t', '#'])
                    && fn_re.captures(line).is_some_and(|cap| {
                        let first = trimmed.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').next().unwrap_or("");
                        let name = cap.get(1).map(|m| m.as_str()).unwrap_or("");
                        !is_control_keyword(first) && !is_control_keyword(name)
                    }));
            if matched {
                let clipped = clip_outline_line(line);
                if !push_hit(
                    &mut hits,
                    max_lines,
                    &mut truncated,
                    format!("{display_path}:{}: {clipped}", idx + 1),
                ) {
                    break;
                }
            }
        }
        return (hits, truncated);
    }

    // Java / C#: types, namespaces, and modifier-prefixed methods/constructors.
    if matches!(ext.as_str(), "java" | "cs") {
        let Ok(type_re) = Regex::new(
            r"^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|readonly|unsafe|ref|file)\s+)*(?:class|interface|enum|record|struct|namespace)\s+[A-Za-z_]",
        ) else {
            return (hits, false);
        };
        let Ok(method_re) = Regex::new(
            r"^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|virtual|override|async|synchronized|extern|new)\s+)+(?:[\w.<>\[\],?\s]+\s+)?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(",
        ) else {
            return (hits, false);
        };
        for (idx, raw) in text.lines().enumerate() {
            let line = raw.trim_end_matches('\r');
            let trimmed = line.trim();
            if trimmed.is_empty()
                || trimmed.starts_with("//")
                || trimmed.starts_with("/*")
                || trimmed.starts_with('*')
            {
                continue;
            }
            let matched = type_re.is_match(line)
                || method_re.captures(line).is_some_and(|cap| {
                    let name = cap.get(1).map(|m| m.as_str()).unwrap_or("");
                    !is_control_keyword(name)
                });
            if matched {
                let clipped = clip_outline_line(line);
                if !push_hit(
                    &mut hits,
                    max_lines,
                    &mut truncated,
                    format!("{display_path}:{}: {clipped}", idx + 1),
                ) {
                    break;
                }
            }
        }
        return (hits, truncated);
    }

    let re = match ext.as_str() {
        "rs" => Regex::new(
            r"^\s*(?:(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern(?:\s+\x22[^\x22]*\x22)?\s+)?(?:fn|struct|enum|trait|impl|mod|type|const|static)\b|macro_rules!\s+[A-Za-z_])",
        )
        .ok(),
        "js" | "mjs" | "cjs" | "ts" | "tsx" | "jsx" => Regex::new(
            r"^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:(?:async\s+)?function(?:\s*\*)?\b|class\b|(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>|(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s+)?function\b|(?:interface|type|enum|namespace)\s+[A-Za-z_$])",
        )
        .ok(),
        "py" | "pyi" => Regex::new(r"^\s*(?:async\s+)?(?:def|class)\s+[A-Za-z_]").ok(),
        "go" => Regex::new(r"^\s*(?:func|type)\s+").ok(),
        "sh" | "bash" | "zsh" | "ksh" => Regex::new(
            r"^\s*(?:function\s+[A-Za-z_][\w-]*|[A-Za-z_][\w-]*\s*\(\s*\)\s*(?:\{|$))",
        )
        .ok(),
        "yaml" | "yml" => Regex::new(
            r#"^(?:[A-Za-z0-9_.\-/]+|"[^"]+"|'[^']+')\s*:"#,
        )
        .ok(),
        "toml" => Regex::new(
            r#"^(?:\s*\[\[?[^\]\r\n]+\]\]?|(?:[A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*=)"#,
        )
        .ok(),
        "html" | "htm" | "vue" | "svelte" => RegexBuilder::new(
            r#"^\s*<(?:(?:title|h[1-4]|header|nav|main|section|article|aside|footer|form|dialog|template|script|style)\b|[a-zA-Z][\w-]*\b[^>]*\bid\s*=)"#,
        )
        .case_insensitive(true)
        .build()
        .ok(),
        _ => Regex::new(
            r"^\s*(?:export\s+)?(?:pub\s+)?(?:async\s+)?(?:fn|func|function|def|class|struct|enum|trait|impl|interface|module|#{1,4}\s)\b",
        )
        .ok(),
    };

    let Some(re) = re else {
        return (hits, false);
    };
    for (idx, raw) in text.lines().enumerate() {
        let line = raw.trim_end_matches('\r');
        if re.is_match(line) {
            let clipped = clip_outline_line(line);
            if !push_hit(
                &mut hits,
                max_lines,
                &mut truncated,
                format!("{display_path}:{}: {clipped}", idx + 1),
            ) {
                break;
            }
        }
    }
    (hits, truncated)
}

fn outline_path_excluded(rel: &Path) -> bool {
    for comp in rel.components() {
        if let Some(name) = comp.as_os_str().to_str() {
            if OUTLINE_EXCLUDED_DIRS
                .iter()
                .any(|ex| ex.eq_ignore_ascii_case(name))
            {
                return true;
            }
        }
    }
    false
}

fn outline_is_binary_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| {
            let low = e.to_ascii_lowercase();
            OUTLINE_BINARY_EXTS.contains(&low.as_str())
        })
}

fn outline_bytes_look_binary(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(8192)];
    sample.contains(&0)
}

fn outline_matches_exts(path: &Path, exts: &[String]) -> bool {
    if exts.is_empty() {
        return true;
    }
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let low = ext.to_ascii_lowercase();
    exts.iter().any(|want| want == &low)
}

const OUTLINE_HELP: &str = "\
Usage: outline [options] <file|dir>...

Extract symbols/headings/keys from files or build a cross-directory symbol map.
Languages: JS/TS/JSX/TSX, Rust, Python, Go, C/C++, Java/C#, Shell, Markdown, CSS/SCSS, HTML/Vue/Svelte, JSON, YAML, TOML.
Directory mode respects .gitignore and skips node_modules, target, .git, dist, build, __pycache__, .venv, and binary files.

Options:
  -n, --max-lines <N>  Maximum symbol lines (default: 120, max: 2000)
  -d, --depth <N>      Max directory depth (1 = direct children; default: unlimited)
      --max-files <N>  Max files to outline in directory mode (default: 80, max: 1000)
  -e, --ext <EXT>      Filter by extension, repeatable or comma-separated (e.g. --ext rs,ts)
  -g, --glob <PAT>     Filter relative paths by glob, repeatable (supports !negation)
  -h, --help           Show this help
";

fn parse_ext_arg(val: &str, out: &mut Vec<String>) {
    for part in val.split(',') {
        let cleaned = part.trim().trim_start_matches('.').to_ascii_lowercase();
        if !cleaned.is_empty() && !out.contains(&cleaned) {
            out.push(cleaned);
        }
    }
}

impl ShellCommand for OutlineCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut max_lines = DEFAULT_OUTLINE_MAX_LINES;
                let mut max_files = DEFAULT_OUTLINE_MAX_FILES;
                let mut max_depth: Option<usize> = None;
                let mut exts: Vec<String> = Vec::new();
                let mut globs: Vec<String> = Vec::new();
                let mut paths = Vec::new();
                let mut i = 0;
                let mut after_dd = false;
                while i < args.len() {
                    let a = args[i].as_str();
                    if !after_dd && a == "--" {
                        after_dd = true;
                        i += 1;
                        continue;
                    }
                    if !after_dd && (a == "-h" || a == "--help") {
                        return (0, OUTLINE_HELP.as_bytes().to_vec(), Vec::new());
                    }
                    if !after_dd && (a == "--max-lines" || a == "-n") {
                        i += 1;
                        let Some(v) = args.get(i) else {
                            return (2, Vec::new(), b"outline: --max-lines requires a number\n".to_vec());
                        };
                        max_lines = v.parse().unwrap_or(DEFAULT_OUTLINE_MAX_LINES).clamp(1, MAX_OUTLINE_LINES);
                    } else if !after_dd && a.starts_with("--max-lines=") {
                        if let Some(v) = a.strip_prefix("--max-lines=") {
                            max_lines = v.parse().unwrap_or(DEFAULT_OUTLINE_MAX_LINES).clamp(1, MAX_OUTLINE_LINES);
                        }
                    } else if !after_dd && (a == "--depth" || a == "-d" || a == "--max-depth") {
                        i += 1;
                        let Some(v) = args.get(i) else {
                            return (2, Vec::new(), b"outline: --depth requires a number\n".to_vec());
                        };
                        match v.parse::<usize>() {
                            Ok(n) if n >= 1 => max_depth = Some(n),
                            _ => {
                                return (
                                    2,
                                    Vec::new(),
                                    format!("outline: invalid --depth '{v}' (must be >= 1)\n").into_bytes(),
                                );
                            }
                        }
                    } else if !after_dd && (a.starts_with("--depth=") || a.starts_with("--max-depth=")) {
                        let v = a.split_once('=').map(|(_, v)| v).unwrap_or("");
                        match v.parse::<usize>() {
                            Ok(n) if n >= 1 => max_depth = Some(n),
                            _ => {
                                return (
                                    2,
                                    Vec::new(),
                                    format!("outline: invalid --depth '{v}' (must be >= 1)\n").into_bytes(),
                                );
                            }
                        }
                    } else if !after_dd && a == "--max-files" {
                        i += 1;
                        let Some(v) = args.get(i) else {
                            return (2, Vec::new(), b"outline: --max-files requires a number\n".to_vec());
                        };
                        max_files = v.parse().unwrap_or(DEFAULT_OUTLINE_MAX_FILES).clamp(1, MAX_OUTLINE_FILES);
                    } else if !after_dd && a.starts_with("--max-files=") {
                        if let Some(v) = a.strip_prefix("--max-files=") {
                            max_files = v.parse().unwrap_or(DEFAULT_OUTLINE_MAX_FILES).clamp(1, MAX_OUTLINE_FILES);
                        }
                    } else if !after_dd && (a == "--ext" || a == "-e") {
                        i += 1;
                        let Some(v) = args.get(i) else {
                            return (2, Vec::new(), b"outline: --ext requires an extension\n".to_vec());
                        };
                        parse_ext_arg(v, &mut exts);
                    } else if !after_dd && a.starts_with("--ext=") {
                        if let Some(v) = a.strip_prefix("--ext=") {
                            parse_ext_arg(v, &mut exts);
                        }
                    } else if !after_dd && (a == "--glob" || a == "-g") {
                        i += 1;
                        let Some(v) = args.get(i) else {
                            return (2, Vec::new(), b"outline: --glob requires a pattern\n".to_vec());
                        };
                        globs.push(v.clone());
                    } else if !after_dd && a.starts_with("--glob=") {
                        if let Some(v) = a.strip_prefix("--glob=") {
                            globs.push(v.to_string());
                        }
                    } else if !after_dd && a.starts_with('-') {
                        return (
                            2,
                            Vec::new(),
                            format!("outline: unknown option '{a}' (try `outline --help`)\n").into_bytes(),
                        );
                    } else {
                        paths.push(args[i].clone());
                    }
                    i += 1;
                }
                if paths.is_empty() {
                    return (
                        2,
                        Vec::new(),
                        b"outline: missing file or directory path (try `outline --help`)\n".to_vec(),
                    );
                }

                let mut out_lines = Vec::new();
                let mut err = String::new();
                let mut code = 0;
                let mut had_dir = false;
                let mut total_eligible_files = 0usize;
                let mut files_inspected = 0usize;
                let mut hit_file_cap = false;
                let mut hit_line_cap = false;

                for raw in paths {
                    let resolved = match ctx.policy.check_path(&cwd, &raw, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("outline: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    if resolved.is_file() {
                        if out_lines.len() >= max_lines {
                            hit_line_cap = true;
                            continue;
                        }
                        match ctx.cache.read_file(&resolved, &ctx.policy) {
                            Ok(bytes) => {
                                if outline_bytes_look_binary(&bytes) {
                                    continue;
                                }
                                let disp = resolved
                                    .strip_prefix(&cwd)
                                    .unwrap_or(&resolved)
                                    .to_string_lossy()
                                    .replace('\\', "/");
                                let rem = max_lines.saturating_sub(out_lines.len());
                                let (hits, more) = outline_file_with_more(
                                    &disp,
                                    &String::from_utf8_lossy(&bytes),
                                    rem,
                                );
                                out_lines.extend(hits);
                                if more {
                                    hit_line_cap = true;
                                }
                            }
                            Err(msg) => {
                                err.push_str(&format!("outline: {msg}\n"));
                                code = 1;
                            }
                        }
                    } else if resolved.is_dir() {
                        had_dir = true;
                        let overrides = if !globs.is_empty() {
                            let mut ob = OverrideBuilder::new(&resolved);
                            for g in &globs {
                                if let Err(e) = ob.add(g) {
                                    return (
                                        2,
                                        Vec::new(),
                                        format!("outline: invalid glob '{g}': {e}\n").into_bytes(),
                                    );
                                }
                            }
                            match ob.build() {
                                Ok(ov) => Some(ov),
                                Err(e) => {
                                    return (
                                        2,
                                        Vec::new(),
                                        format!("outline: invalid glob pattern: {e}\n").into_bytes(),
                                    );
                                }
                            }
                        } else {
                            None
                        };
                        let options = crate::cache::TreeOptions {
                            respect_ignore: true,
                            max_depth,
                            ..Default::default()
                        };
                        let mut candidates = Vec::new();
                        let walk = ctx.cache.walk_tree(&resolved, &options, &ctx.policy, &ctx.abort, |ent| {
                            let path = &ent.abs_path;
                            if ent.is_file
                                && !outline_path_excluded(path.strip_prefix(&resolved).unwrap_or(path))
                                && !outline_is_binary_ext(path)
                                && outline_matches_exts(path, &exts)
                                && !overrides.as_ref().is_some_and(|ov| ov.matched(path, false).is_ignore())
                            {
                                let disp = path.strip_prefix(&cwd).unwrap_or(path)
                                    .to_string_lossy().replace('\\', "/");
                                candidates.push((disp, path.clone()));
                            }
                            true
                        });
                        match walk {
                            Ok(()) => {
                                candidates.sort_by(|a, b| a.0.cmp(&b.0));
                                total_eligible_files += candidates.len();

                                for (disp, abs_path) in candidates {
                                    if files_inspected >= max_files {
                                        hit_file_cap = true;
                                        break;
                                    }
                                    if out_lines.len() >= max_lines {
                                        hit_line_cap = true;
                                        break;
                                    }
                                    if let Ok(bytes) = ctx.cache.read_file(&abs_path, &ctx.policy) {
                                        if outline_bytes_look_binary(&bytes) {
                                            continue;
                                        }
                                        files_inspected += 1;
                                        let rem = max_lines.saturating_sub(out_lines.len());
                                        let (hits, more) = outline_file_with_more(
                                            &disp,
                                            &String::from_utf8_lossy(&bytes),
                                            rem,
                                        );
                                        out_lines.extend(hits);
                                        if more {
                                            hit_line_cap = true;
                                        }
                                    }
                                }
                            }
                            Err(msg) => {
                                err.push_str(&format!("outline: {msg}\n"));
                                code = 1;
                            }
                        }
                    } else {
                        err.push_str(&format!("outline: {}: No such file or directory\n", raw));
                        code = 1;
                    }
                }

                if hit_file_cap || hit_line_cap {
                    if had_dir {
                        let skipped = total_eligible_files.saturating_sub(files_inspected);
                        let reason = match (hit_file_cap, hit_line_cap) {
                            (true, true) => "max-files and max-lines reached",
                            (true, false) => "max-files reached",
                            (false, true) => "max-lines reached",
                            (false, false) => "",
                        };
                        out_lines.push(format!(
                            "[outline: {reason}; shown {} lines across {}/{} files ({skipped} skipped) — refine with --max-lines, --max-files, --depth, --ext, or --glob]",
                            out_lines.len(),
                            files_inspected,
                            total_eligible_files
                        ));
                    } else {
                        out_lines.push(format!(
                            "[outline: truncated at {} lines (more symbols omitted; use -n <N>)]",
                            out_lines.len()
                        ));
                    }
                }

                let out = if out_lines.is_empty() {
                    String::new()
                } else {
                    format!("{}\n", out_lines.join("\n"))
                };
                (code, out.into_bytes(), err.into_bytes())
            })
            .await
            .unwrap_or((1, Vec::new(), b"outline: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

// ── smart_digest ─────────────────────────────────────────────────────────────

pub struct SmartDigestCommand {
    pub ctx: ExecCtx,
}

fn json_skeleton(v: &Value, depth: usize) -> String {
    if depth == 0 {
        return match v {
            Value::Object(m) => format!("{{...{} keys}}", m.len()),
            Value::Array(a) => format!("[...{} items]", a.len()),
            Value::String(_) => "string".to_string(),
            Value::Number(_) => "number".to_string(),
            Value::Bool(_) => "bool".to_string(),
            Value::Null => "null".to_string(),
        };
    }
    match v {
        Value::Object(m) => {
            let parts: Vec<String> = m
                .iter()
                .take(12)
                .map(|(k, val)| format!("{k}: {}", json_skeleton(val, depth - 1)))
                .collect();
            let more = if m.len() > 12 {
                format!(", +{} more", m.len() - 12)
            } else {
                String::new()
            };
            format!("{{ {}{more} }}", parts.join(", "))
        }
        Value::Array(a) => {
            if let Some(first) = a.first() {
                format!("Array<{}>[{}]", json_skeleton(first, depth - 1), a.len())
            } else {
                "Array[0]".to_string()
            }
        }
        Value::String(_) => "string".to_string(),
        Value::Number(_) => "number".to_string(),
        Value::Bool(_) => "bool".to_string(),
        Value::Null => "null".to_string(),
    }
}

// Bound even a single unterminated log line. Keep an overlap for a split UTF-8
// character, a diagnostic word and both of its word boundaries.
#[derive(Default)]
struct LogLine {
    block: Vec<u8>,
    example: String,
    error: bool,
    warning: bool,
}

impl LogLine {
    fn read(&mut self, reader: &mut impl std::io::BufRead, ctx: &ExecCtx) -> std::io::Result<bool> {
        use std::io::{BufRead, Read};
        use std::sync::LazyLock;
        static ERR: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i)\b(error|failed|panic|exception|fatal|traceback)\b").unwrap()
        });
        static WARN: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?i)\b(warning|warn)\b").unwrap());
        const BLOCK: u64 = 16 * 1024;
        const OVERLAP: usize = 96;
        const LIMIT: usize = crate::output::DEFAULT_MAX_LINE_BYTES;
        self.error = false;
        self.warning = false;
        self.block.clear();
        self.example.clear();
        let mut bytes = 0usize;
        loop {
            if ctx.abort.is_aborted() {
                return Err(std::io::Error::other("cancelled"));
            }
            let n = reader
                .by_ref()
                .take(BLOCK)
                .read_until(b'\n', &mut self.block)?;
            if n == 0 && bytes == 0 {
                return Ok(false);
            }
            let first = bytes == 0;
            bytes += n;
            let done = n < BLOCK as usize || self.block.ends_with(b"\n");
            let len = if done {
                self.block.len()
            } else {
                crate::capture::complete_utf8_len(&self.block)
            };
            let raw = String::from_utf8_lossy(&self.block[..len]);
            let text = raw
                .strip_suffix("\r\n")
                .or_else(|| raw.strip_suffix('\n'))
                .unwrap_or(&raw);
            // An artificial chunk edge is not a word boundary. The previous block
            // has already checked words in the first half of the overlap.
            let find = |re: &Regex| {
                re.find_iter(text)
                    .find(|m| (first || m.start() >= OVERLAP / 2) && (done || m.end() < text.len()))
                    .map(|m| m.start())
            };
            let hit = if !self.error { find(&ERR) } else { None };
            if hit.is_some() {
                self.error = true;
            } else if !self.error && !self.warning && find(&WARN).is_some() {
                self.warning = true;
            }
            if first || hit.is_some() {
                let pos = hit.unwrap_or(0);
                let start = if pos > LIMIT - 128 {
                    text.floor_char_boundary(pos - 128)
                } else {
                    0
                };
                self.example.clear();
                if !first || start > 0 {
                    self.example.push_str("... ");
                }
                let sample = &text[start..];
                self.example
                    .push_str(&sample[..sample.floor_char_boundary(LIMIT)]);
            }
            if done {
                let body_bytes = bytes - (raw.len() - text.len());
                if body_bytes > LIMIT || self.example.len() > LIMIT {
                    let marker = format!(" ... [line truncated, {body_bytes} bytes]");
                    self.example
                        .truncate(self.example.floor_char_boundary(LIMIT - marker.len()));
                    self.example.push_str(&marker);
                }
                return Ok(true);
            }
            let at = self.block.len() - OVERLAP;
            self.block.copy_within(at.., 0);
            self.block.truncate(OVERLAP);
        }
    }
}

fn digest_log(reader: impl std::io::Read, ctx: &ExecCtx) -> std::io::Result<String> {
    use std::collections::VecDeque;
    let mut reader = std::io::BufReader::new(reader);
    let mut line = LogLine::default();
    let mut tail = VecDeque::with_capacity(10);
    let mut samples = String::new();
    let (mut lines, mut errors, mut warnings) = (0usize, 0usize, 0usize);
    while line.read(&mut reader, ctx)? {
        lines += 1;
        if line.error {
            errors += 1;
            if errors <= 25 {
                samples.push_str(&format!("L{lines}: {}\n", line.example.trim()));
            }
        } else {
            warnings += usize::from(line.warning);
            if errors == 0 {
                if tail.len() == 10 {
                    tail.pop_front();
                }
                tail.push_back(format!("L{lines}: {}\n", line.example));
            }
        }
    }
    let mut out =
        format!("[digest:log · {lines} lines · {errors} error lines · {warnings} warnings]\n");
    if errors == 0 {
        for line in tail {
            out.push_str(&line);
        }
    } else {
        out.push_str(&samples);
    }
    Ok(out)
}

fn digest_reader(
    mut reader: impl std::io::Read,
    hint: &str,
    ctx: &ExecCtx,
) -> std::io::Result<String> {
    use std::io::Read;
    if hint == "log" {
        return digest_log(reader, ctx);
    }
    let mut data = Vec::new();
    if hint == "auto" {
        // Probe the same lines used by auto detection. Keep ambiguous JSON on the parser path.
        const PROBE: u64 = 64 * 1024;
        reader.by_ref().take(PROBE).read_to_end(&mut data)?;
        let prefix = String::from_utf8_lossy(&data);
        let trimmed = prefix.trim_start();
        let json = trimmed.starts_with(['{', '['])
            && serde_json::from_str::<serde::de::IgnoredAny>(trimmed)
                .map_or_else(|e| e.is_eof(), |_| true);
        let diff = prefix
            .lines()
            .take(30)
            .any(|l| l.starts_with("diff --git ") || l.starts_with("@@ ") || l.starts_with("+++ "));
        let md = prefix
            .lines()
            .take(40)
            .filter(|l| l.starts_with('#'))
            .count()
            >= 2;
        let complete = data.len() < PROBE as usize || prefix.lines().nth(40).is_some();
        if complete && !trimmed.is_empty() && !json && !diff && !md {
            return digest_log(data.as_slice().chain(reader), ctx);
        }
    }
    reader.read_to_end(&mut data)?;
    digest_text(&String::from_utf8_lossy(&data), hint, ctx)
}

fn digest_text(text: &str, format_hint: &str, ctx: &ExecCtx) -> std::io::Result<String> {
    let lines: Vec<&str> = text.lines().collect();
    let trimmed = text.trim_start();
    let kind = match format_hint {
        "json" | "md" | "diff" | "log" => format_hint,
        _ => {
            if (trimmed.starts_with('{') || trimmed.starts_with('['))
                && serde_json::from_str::<Value>(trimmed).is_ok()
            {
                "json"
            } else if lines.iter().take(30).any(|l| {
                l.starts_with("diff --git ") || l.starts_with("@@ ") || l.starts_with("+++ ")
            }) {
                "diff"
            } else if lines.iter().take(40).filter(|l| l.starts_with('#')).count() >= 2 {
                "md"
            } else {
                "log"
            }
        }
    };

    Ok(match kind {
        "json" => match serde_json::from_str::<Value>(trimmed) {
            Ok(v) => format!(
                "[digest:json · {} lines · {} bytes]\n{}\n",
                lines.len(),
                text.len(),
                json_skeleton(&v, 3)
            ),
            Err(e) => format!("[digest:json parse error: {e}]\n"),
        },
        "md" => {
            let mut headings = Vec::new();
            let mut code_blocks = 0usize;
            for (idx, l) in lines.iter().enumerate() {
                if l.starts_with("```") {
                    code_blocks += 1;
                } else if l.starts_with('#') {
                    headings.push(format!("L{}: {}", idx + 1, l.trim()));
                }
            }
            format!(
                "[digest:md · {} lines · {} headings · {} code fences]\n{}\n",
                lines.len(),
                headings.len(),
                code_blocks / 2,
                headings.into_iter().take(40).collect::<Vec<_>>().join("\n")
            )
        }
        "diff" => {
            let mut files: Vec<(String, usize, usize)> = Vec::new();
            let mut cur_file = String::from("(patch)");
            let mut add = 0usize;
            let mut del = 0usize;
            for l in &lines {
                if let Some(rest) = l.strip_prefix("+++ ") {
                    if add > 0 || del > 0 || !files.is_empty() {
                        files.push((cur_file.clone(), add, del));
                    }
                    cur_file = rest.trim_start_matches("b/").to_string();
                    add = 0;
                    del = 0;
                } else if l.starts_with('+') && !l.starts_with("+++") {
                    add += 1;
                } else if l.starts_with('-') && !l.starts_with("---") {
                    del += 1;
                }
            }
            if add > 0 || del > 0 {
                files.push((cur_file, add, del));
            }
            let summary: Vec<String> = files
                .iter()
                .take(40)
                .map(|(f, a, d)| format!("  {f}: +{a} -{d}"))
                .collect();
            format!(
                "[digest:diff · {} files · {} lines]\n{}\n",
                files.len(),
                lines.len(),
                summary.join("\n")
            )
        }
        _ => return digest_log(text.as_bytes(), ctx),
    })
}

const SMART_DIGEST_HELP: &str = "\
Usage: smart_digest [-f|--format auto|json|md|diff|log] [file...]

Summarize large JSON, Markdown, unified diff, or build/test logs (reads stdin if no file is given).

Options:
  -f, --format <kind>  Force format: auto, json, md, diff, or log (default: auto)
  -h, --help           Show this help
";

impl ShellCommand for SmartDigestCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let cwd = context.state.cwd().clone();
            let stdin = context.stdin;
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut format_hint = "auto".to_string();
                let mut files = Vec::new();
                let mut i = 0;
                let mut after_dd = false;
                while i < args.len() {
                    if !after_dd && args[i] == "--" {
                        after_dd = true;
                        i += 1;
                        continue;
                    }
                    if !after_dd && (args[i] == "-h" || args[i] == "--help") {
                        return (0, SMART_DIGEST_HELP.as_bytes().to_vec(), Vec::new());
                    }
                    if !after_dd && (args[i] == "--format" || args[i] == "-f") {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            format_hint = v.to_ascii_lowercase();
                        }
                    } else if !after_dd && args[i].starts_with("--format=") {
                        if let Some(v) = args[i].strip_prefix("--format=") {
                            format_hint = v.to_ascii_lowercase();
                        }
                    } else if after_dd || !args[i].starts_with('-') {
                        files.push(args[i].clone());
                    }
                    i += 1;
                }

                if !matches!(
                    format_hint.as_str(),
                    "auto" | "json" | "md" | "diff" | "log"
                ) {
                    return (2, Vec::new(), b"smart_digest: unknown format\n".to_vec());
                }
                if files.is_empty() {
                    return match digest_reader(
                        crate::builtins::PipeReadAdapter(stdin),
                        &format_hint,
                        &ctx,
                    ) {
                        Ok(res) => (0, res.into_bytes(), Vec::new()),
                        Err(err) => (1, Vec::new(), format!("smart_digest: {err}\n").into_bytes()),
                    };
                }

                let mut out = String::new();
                let mut err = String::new();
                let mut code = 0;
                for f in files {
                    let resolved = match ctx.policy.check_path(&cwd, &f, PathAccess::Read) {
                        Ok(p) => p,
                        Err(msg) => {
                            err.push_str(&format!("smart_digest: {msg}\n"));
                            code = 1;
                            continue;
                        }
                    };
                    let result = fs::File::open(&resolved)
                        .and_then(|file| digest_reader(file, &format_hint, &ctx));
                    match result {
                        Ok(summary) => {
                            out.push_str(&format!("== {f} ==\n"));
                            out.push_str(&summary);
                        }
                        Err(msg) => {
                            err.push_str(&format!("smart_digest: {msg}\n"));
                            code = 1;
                        }
                    }
                }
                (code, out.into_bytes(), err.into_bytes())
            })
            .await
            .unwrap_or((1, Vec::new(), b"smart_digest: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outline_extracts_extended_languages() {
        let (c_hits, _) = outline_file_with_more(
            "demo.cpp",
            "#define MAX_N 10\nstruct Node {\n  int x;\n};\nint compute(int a, int b) {\n  if (a > 0) {\n    return a + b;\n  }\n  return 0;\n}\n",
            50,
        );
        let c_joined = c_hits.join("\n");
        assert!(c_joined.contains("#define MAX_N 10"), "{c_joined}");
        assert!(c_joined.contains("struct Node"), "{c_joined}");
        assert!(c_joined.contains("int compute(int a, int b)"), "{c_joined}");
        assert!(!c_joined.contains("if (a > 0)"), "{c_joined}");

        let (java_hits, _) = outline_file_with_more(
            "App.java",
            "public class App {\n  public static void main(String[] args) {\n    if (true) {\n    }\n  }\n}\n",
            50,
        );
        let java_joined = java_hits.join("\n");
        assert!(java_joined.contains("public class App"), "{java_joined}");
        assert!(
            java_joined.contains("public static void main"),
            "{java_joined}"
        );

        let (cs_hits, _) = outline_file_with_more(
            "Svc.cs",
            "namespace Demo.Core;\npublic sealed record Item(int Id);\npublic async Task RunAsync() {\n}\n",
            50,
        );
        let cs_joined = cs_hits.join("\n");
        assert!(cs_joined.contains("namespace Demo.Core"), "{cs_joined}");
        assert!(
            cs_joined.contains("public sealed record Item"),
            "{cs_joined}"
        );
        assert!(
            cs_joined.contains("public async Task RunAsync"),
            "{cs_joined}"
        );

        let (sh_hits, _) = outline_file_with_more(
            "deploy.sh",
            "#!/usr/bin/env bash\nfunction setup_env {\n  echo ok\n}\nrun_tests() {\n  echo run\n}\n",
            50,
        );
        let sh_joined = sh_hits.join("\n");
        assert!(sh_joined.contains("function setup_env"), "{sh_joined}");
        assert!(sh_joined.contains("run_tests()"), "{sh_joined}");

        let (md_hits, _) = outline_file_with_more(
            "doc.md",
            "# Title\n```bash\n# not a heading\n```\n## Section Two\n",
            50,
        );
        let md_joined = md_hits.join("\n");
        assert!(md_joined.contains("# Title"), "{md_joined}");
        assert!(md_joined.contains("## Section Two"), "{md_joined}");
        assert!(!md_joined.contains("not a heading"), "{md_joined}");

        let (css_hits, _) = outline_file_with_more(
            "app.css",
            "/* .ignored { */\n.card {\n  color: red;\n}\n@media (max-width: 600px) {\n  .card { color: blue; }\n}\n",
            50,
        );
        let css_joined = css_hits.join("\n");
        assert!(css_joined.contains(".card {"), "{css_joined}");
        assert!(
            css_joined.contains("@media (max-width: 600px)"),
            "{css_joined}"
        );
        assert!(!css_joined.contains("ignored"), "{css_joined}");

        let (html_hits, _) = outline_file_with_more(
            "index.html",
            "<html><head><title>App</title></head>\n<body>\n<main id=\"root\">\n<div id=\"panel\">hi</div>\n<span>plain</span>\n</main>\n</body></html>\n",
            50,
        );
        let html_joined = html_hits.join("\n");
        assert!(html_joined.contains("<main id=\"root\">"), "{html_joined}");
        assert!(html_joined.contains("<div id=\"panel\">"), "{html_joined}");
        assert!(!html_joined.contains("<span>plain</span>"), "{html_joined}");

        let (yaml_hits, _) =
            outline_file_with_more("ci.yml", "name: CI\non:\n  push:\njobs:\n  test:\n", 50);
        let yaml_joined = yaml_hits.join("\n");
        assert!(yaml_joined.contains("name: CI"), "{yaml_joined}");
        assert!(yaml_joined.contains("jobs:"), "{yaml_joined}");
        assert!(!yaml_joined.contains("push:"), "{yaml_joined}");

        let (toml_hits, _) = outline_file_with_more(
            "Cargo.toml",
            "[package]\nname = \"demo\"\n[dependencies]\nserde = \"1\"\n",
            50,
        );
        let toml_joined = toml_hits.join("\n");
        assert!(toml_joined.contains("[package]"), "{toml_joined}");
        assert!(toml_joined.contains("[dependencies]"), "{toml_joined}");
        assert!(toml_joined.contains("name = \"demo\""), "{toml_joined}");
    }

    #[test]
    fn outline_reports_truncation_flag_and_excludes_dirs() {
        let (hits, more) =
            outline_file_with_more("lib.rs", "pub fn a() {}\npub fn b() {}\npub fn c() {}\n", 2);
        assert_eq!(hits.len(), 2);
        assert!(more);
        assert!(outline_path_excluded(Path::new(
            "node_modules/pkg/index.js"
        )));
        assert!(outline_path_excluded(Path::new("sub/target/debug/x.rs")));
        assert!(outline_path_excluded(Path::new("dist/bundle.js")));
        assert!(!outline_path_excluded(Path::new("src/main.rs")));
    }
}
