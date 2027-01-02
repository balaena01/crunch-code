//! Unified 3-dialect (POSIX / cmd / PowerShell) command parser with `deno_task_shell` POSIX AST check.
//! Mirrors `server/prohibit-match.js:parseCommand`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;

use crate::paths::{has_var_text, is_abs_str, place_word, resolve_path_str, NUL};
use crate::types::{Assign, AssignVal, Opaque, ParsedCommand, Redirect, Unit, Word};
use crate::write_cmds::{
    is_git_value_opt, is_null_device, is_write_unit, unit_write_targets, WriteTargetOpts,
};

const MAX_DEPTH: usize = 4;
const MAX_UNITS: usize = 400;

pub fn prog_name_of(word: &str) -> String {
    let norm = word.replace('\\', "/");
    let base = norm.rsplit('/').next().unwrap_or("");
    let lower = base.to_ascii_lowercase();
    for ext in [".exe", ".cmd", ".bat", ".com", ".ps1"] {
        if let Some(stripped) = lower.strip_suffix(ext) {
            return stripped.to_string();
        }
    }
    lower
}

pub fn is_opt_word(w: &str) -> bool {
    if w.starts_with('-') {
        return true;
    }
    let rest = if let Some(r) = w.strip_prefix("//") {
        r
    } else if let Some(r) = w.strip_prefix('/') {
        r
    } else {
        return false;
    };
    let mut chars = rest.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '?') {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '_' | '-'))
}

pub fn slash_opt(w: &str) -> String {
    if let Some(rest) = w.strip_prefix("//") {
        format!("/{rest}")
    } else {
        w.to_string()
    }
}

pub fn is_assign_word(w: &str) -> bool {
    let Some(eq) = w.find('=') else {
        return false;
    };
    if eq == 0 {
        return false;
    }
    let name = &w[..eq];
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

pub fn is_sh_name(name: &str) -> bool {
    matches!(
        name,
        "bash" | "sh" | "zsh" | "dash" | "ksh" | "fish" | "ash" | "mksh" | "su"
    )
}

pub fn is_runner_name(name: &str) -> bool {
    if matches!(
        name,
        "node"
            | "nodejs"
            | "deno"
            | "bun"
            | "py"
            | "pythonw"
            | "ruby"
            | "perl"
            | "php"
            | "bash"
            | "sh"
            | "zsh"
            | "dash"
            | "ksh"
            | "fish"
            | "pwsh"
            | "powershell"
            | "tsx"
            | "ts-node"
    ) {
        return true;
    }
    if let Some(rest) = name.strip_prefix("python") {
        return rest.chars().all(|c| c.is_ascii_digit() || c == '.');
    }
    false
}

pub fn is_cd(name: &str) -> bool {
    matches!(
        name,
        "cd" | "chdir" | "pushd" | "set-location" | "sl" | "push-location"
    )
}

pub fn is_popd(name: &str) -> bool {
    matches!(name, "popd" | "pop-location")
}

pub fn is_pushd(name: &str) -> bool {
    matches!(name, "pushd" | "push-location")
}

pub fn is_wrapper(name: &str) -> bool {
    matches!(
        name,
        "timeout"
            | "gtimeout"
            | "env"
            | "nice"
            | "ionice"
            | "nohup"
            | "setsid"
            | "unbuffer"
            | "builtin"
            | "command"
            | "time"
            | "exec"
            | "stdbuf"
            | "sudo"
            | "doas"
            | "start"
            | "start-process"
            | "saps"
            | "call"
            | "watch"
            | "wsl"
            | "npx"
            | "pnpx"
            | "bunx"
            | "uvx"
            | "xargs"
            | "parallel"
            | "nocorrect"
            | "noglob"
            | "chronic"
            | "caffeinate"
    )
}

pub fn is_wrapper2(two: &str) -> bool {
    matches!(
        two,
        "npm exec"
            | "npm x"
            | "pnpm exec"
            | "pnpm dlx"
            | "yarn exec"
            | "yarn dlx"
            | "bun x"
            | "uv run"
            | "poetry run"
            | "pipenv run"
            | "pdm run"
            | "conda run"
            | "bundle exec"
    )
}

pub fn is_not_a_program(prog: &str) -> bool {
    if prog.starts_with('-') || prog.contains('=') {
        return true;
    }
    static NUM_RE: OnceLock<Regex> = OnceLock::new();
    let re = NUM_RE.get_or_init(|| Regex::new(r"^[\d.]+[smhd]?$").expect("num_re"));
    re.is_match(prog)
}

pub fn is_pwsh_command_opt(w: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)^[-/](c|co|com|comm|comma|comman|command)$").expect("pwsh_cmd")
    });
    re.is_match(w)
}

pub fn is_pwsh_encoded_opt(w: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)^[-/](e|ec|en|enc|enco|encod|encode|encoded|encodedc\w*)$")
            .expect("pwsh_enc")
    });
    re.is_match(w)
}

fn code_opt_regex_for(name: &str) -> Option<&'static Regex> {
    static NODE_RE: OnceLock<Regex> = OnceLock::new();
    static PY_RE: OnceLock<Regex> = OnceLock::new();
    static PL_RE: OnceLock<Regex> = OnceLock::new();
    static PHP_RE: OnceLock<Regex> = OnceLock::new();
    static LUA_RE: OnceLock<Regex> = OnceLock::new();
    static SED_RE: OnceLock<Regex> = OnceLock::new();
    static AWK_RE: OnceLock<Regex> = OnceLock::new();

    if matches!(name, "node" | "nodejs" | "bun") {
        return Some(NODE_RE.get_or_init(|| Regex::new(r"^(-e|-p|-pe|-ep|--eval|--print)(=|$)").expect("node_re")));
    }
    if name == "py"
        || name == "pythonw"
        || name
            .strip_prefix("python")
            .is_some_and(|r| r.chars().all(|c| c.is_ascii_digit() || c == '.'))
    {
        return Some(PY_RE.get_or_init(|| Regex::new(r"^-[A-Za-z]*c$").expect("py_re")));
    }
    if matches!(name, "perl" | "ruby") {
        return Some(PL_RE.get_or_init(|| Regex::new(r"^-[A-Za-z]*[eE]$").expect("pl_re")));
    }
    if name == "php" {
        return Some(PHP_RE.get_or_init(|| Regex::new(r"^-[rR]$").expect("php_re")));
    }
    if matches!(name, "osascript" | "rscript" | "lua") {
        return Some(LUA_RE.get_or_init(|| Regex::new(r"^-e$").expect("lua_re")));
    }
    if matches!(name, "sed" | "gsed") {
        return Some(SED_RE.get_or_init(|| Regex::new(r"^(-e|--expression)(=|$)").expect("sed_re")));
    }
    if matches!(name, "awk" | "gawk" | "mawk" | "nawk") {
        return Some(AWK_RE.get_or_init(|| Regex::new(r"^(-e|--source)(=|$)").expect("awk_re")));
    }
    None
}

pub fn code_texts(name: &str, args: &[Word]) -> Vec<String> {
    if name == "deno" {
        if let Some(at) = args.iter().position(|w| w.alt == "eval") {
            return args[at + 1..].iter().map(|w| w.text.clone()).collect();
        }
        return Vec::new();
    }
    let Some(opt_re) = code_opt_regex_for(name) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut k = 0usize;
    while k < args.len() {
        let a = &args[k].alt;
        if opt_re.is_match(a) {
            if let Some(eq) = a.find('=') {
                if eq > 0 && a.starts_with("--") {
                    out.push(a[eq + 1..].to_string());
                    k += 1;
                    continue;
                }
            }
            if k + 1 < args.len() {
                k += 1;
                out.push(args[k].text.clone());
            }
        }
        k += 1;
    }
    if out.is_empty()
        && matches!(name, "sed" | "gsed" | "awk" | "gawk" | "mawk" | "nawk")
        && !args
            .iter()
            .any(|w| w.alt.starts_with("-f") || w.alt.starts_with("--file"))
    {
        let mut idx = 0usize;
        while idx < args.len() {
            let a = args[idx].alt.as_str();
            if matches!(a, "-F" | "-v" | "--assign" | "--field-separator" | "-l") {
                idx += 2;
                continue;
            }
            if !a.starts_with('-') {
                out.push(args[idx].text.clone());
                break;
            }
            idx += 1;
        }
    }
    out
}

pub fn code_word_indices(name: &str, args: &[Word]) -> HashSet<usize> {
    let mut out = HashSet::new();
    let Some(opt_re) = code_opt_regex_for(name) else {
        return out;
    };
    let mut k = 0usize;
    while k < args.len() {
        let a = &args[k].alt;
        if opt_re.is_match(a) {
            if let Some(eq) = a.find('=') {
                if eq > 0 && a.starts_with("--") {
                    out.insert(k);
                    k += 1;
                    continue;
                }
            }
            if k + 1 < args.len() {
                k += 1;
                out.insert(k);
            }
        }
        k += 1;
    }
    if out.is_empty()
        && matches!(name, "sed" | "gsed" | "awk" | "gawk" | "mawk" | "nawk")
        && !args
            .iter()
            .any(|w| w.alt.starts_with("-f") || w.alt.starts_with("--file"))
    {
        let mut idx = 0usize;
        while idx < args.len() {
            let a = args[idx].alt.as_str();
            if matches!(a, "-F" | "-v" | "--assign" | "--field-separator" | "-l") {
                idx += 2;
                continue;
            }
            if !a.starts_with('-') {
                out.insert(idx);
                break;
            }
            idx += 1;
        }
    }
    out
}

pub fn sub_shown(t: &str) -> String {
    t.replace(NUL, "$( )")
}

fn has_var_in(s: &str, dialect: &str) -> bool {
    if dialect == "cmd" {
        has_var_text(s)
    } else {
        s.contains('$')
    }
}

fn is_ps_assign_lhs(w: &str) -> bool {
    let Some(rest) = w.strip_prefix('$') else {
        return false;
    };
    let mut chars = rest.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

pub fn is_ps_assign_eq(s: &str) -> bool {
    let Some(rest) = s.strip_prefix('$') else {
        return false;
    };
    let Some(eq) = rest.find('=') else {
        return false;
    };
    if eq == 0 {
        return false;
    }
    let name = &rest[..eq];
    let after = rest.as_bytes().get(eq + 1).copied();
    if after == Some(b'=') || after == Some(b'~') {
        return false;
    }
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Zero-dependency Base64 + UTF-16LE decoder for PowerShell `-EncodedCommand`.
fn decode_base64_utf16le(b64: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(b64.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0u32;
    for b in b64.bytes() {
        let val = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b' ' | b'\t' | b'\r' | b'\n' => continue,
            _ => return None,
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push(((buf >> bits) & 0xff) as u8);
        }
    }
    if bytes.len() < 2 {
        return None;
    }
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.as_chunks::<2>().0 {
        units.push(u16::from_le_bytes(*chunk));
    }
    Some(String::from_utf16_lossy(&units))
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum CaseState {
    Word,
    In,
    Pat,
    Body,
}

struct CaseFrame {
    state: CaseState,
    entry_cwd: Option<String>,
    dirty_cwd: bool,
    fallthrough_dirty: bool,
    pat_started: bool,
}

enum CaseAction {
    Header,
    Invalid,
    End(CaseFrame),
}

fn sh_lead(s: &str) -> bool {
    matches!(s, "do" | "then" | "else" | "elif" | "if" | "while" | "until" | "!")
}

fn case_boundary(c: char) -> bool {
    " \t\r\n;|&()<>".contains(c)
}

fn before_paren(chars: &[char], mut k: usize) -> bool {
    while matches!(chars.get(k), Some(' ' | '\t')) {
        k += 1;
    }
    chars.get(k) == Some(&')')
}

// Keep the matching-parenthesis scan and the command parser on the same grammar.
fn case_word(
    stack: &mut Vec<CaseFrame>,
    token: &str,
    command: bool,
    follows_paren: bool,
    cwd: Option<&str>,
) -> Option<CaseAction> {
    use CaseState::*;
    if let Some(frame) = stack.last_mut() {
        match frame.state {
            Word => {
                frame.state = In;
                return None;
            }
            In => {
                if token != "in" {
                    stack.pop();
                    return Some(CaseAction::Invalid);
                }
                frame.state = Pat;
                return Some(CaseAction::Header);
            }
            Pat | Body => {
                let can_end = if frame.state == Pat { !frame.pat_started } else { command };
                if token == "esac" && !follows_paren && can_end {
                    return stack.pop().map(CaseAction::End);
                }
                if frame.state == Pat {
                    frame.pat_started = true;
                    return None;
                }
            }
        }
    }
    if command && token == "case" {
        stack.push(CaseFrame {
            state: Word,
            entry_cwd: cwd.map(str::to_owned),
            dirty_cwd: false,
            fallthrough_dirty: false,
            pat_started: false,
        });
    }
    None
}

fn close_of(chars: &[char], at: usize, open: char, close: char, dialect: &str) -> usize {
    let mut depth = 0usize;
    let posix = dialect == "posix" && open == '(' && close == ')';
    let mut scopes = Vec::new();
    let mut cases = Vec::new();
    let mut command = true;
    let mut start = None;
    let mut k = at;
    while k < chars.len() {
        let ch = chars[k];
        if posix {
            if case_boundary(ch) {
                let substitution = ch == '(' && k > 0 && chars[k - 1] == '$';
                if let Some(from) = start.take().filter(|_| !substitution) {
                    let token: String = chars[from..k].iter().collect();
                    // The ')' after esac can also close the outer command.
                    let paren = token == "esac" && before_paren(chars, k) && {
                        let mut next = k;
                        while chars[next] != ')' {
                            next += 1;
                        }
                        next += 1;
                        while matches!(chars.get(next), Some(' ' | '\t')) {
                            next += 1;
                        }
                        let separator = matches!(chars.get(next), None | Some(')' | '|' | '&'))
                            || (chars.get(next) == Some(&';') && !matches!(chars.get(next + 1), Some(';' | '&')));
                        !separator && chars[next..].windows(4).any(|w| w == ['e', 's', 'a', 'c'])
                    };
                    case_word(&mut cases, &token, command, paren, None);
                    command &= sh_lead(&token);
                }
                if let Some(frame) = cases.last_mut() {
                    if frame.state == CaseState::Pat && ch == ')' {
                        frame.state = CaseState::Body;
                        command = true;
                        k += 1;
                        continue;
                    }
                    if frame.state == CaseState::Pat && ((ch == '(' && !substitution && !frame.pat_started) || ch == '|') {
                        frame.pat_started = true;
                        k += 1;
                        continue;
                    }
                    if ch == ';' && frame.state == CaseState::Body && matches!(chars.get(k + 1), Some(';' | '&')) {
                        frame.state = CaseState::Pat;
                        frame.pat_started = false;
                    }
                }
                if ch == '(' {
                    scopes.push(std::mem::take(&mut cases));
                } else if ch == ')' {
                    cases = scopes.pop().unwrap_or_default();
                    start = Some(k);
                }
                if ";|&\r\n(".contains(ch) {
                    command = true;
                }
            } else {
                start.get_or_insert(k);
            }
            if ch == '\\' {
                k += 2;
                continue;
            }
            if ch == '`' {
                if let Some(end) = chars[k + 1..].iter().position(|c| *c == ch) {
                    k += end + 1;
                }
                k += 1;
                continue;
            }
        }
        if ch == '"' {
            k += 1;
            while k < chars.len() && chars[k] != '"' {
                k += if dialect != "cmd" && chars[k] == '\\' {
                    2
                } else {
                    1
                };
            }
        } else if ch == '\'' && dialect != "cmd" {
            k += 1;
            while k < chars.len() && chars[k] != '\'' {
                k += 1;
            }
        } else if ch == open {
            depth += 1;
        } else if ch == close {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return k;
            }
        }
        k += 1;
    }
    chars.len()
}

fn sep_at(chars: &[char], k: usize) -> &'static str {
    let Some(&c) = chars.get(k) else {
        return "end";
    };
    if c == '&' {
        return if chars.get(k + 1) == Some(&'&') {
            "&&"
        } else {
            "&"
        };
    }
    if c == '|' {
        return if chars.get(k + 1) == Some(&'|') {
            "||"
        } else {
            "|"
        };
    }
    if c == ';' {
        ";"
    } else {
        "\n"
    }
}

pub(crate) struct ParseEnv {
    depth: usize,
    cwd: Option<String>,
    via: Vec<String>,
    line: String,
    piped: bool,
    pipe_from: Vec<String>,
    sep: (&'static str, &'static str),
    call_op: bool,
}

struct Heredoc {
    delim: String,
    strip: bool,
    body: Option<String>,
    closed: bool,
}

struct CmdSpan {
    from: usize,
    to: usize,
    cwd: Option<String>,
    here: Vec<Heredoc>,
    piped: bool,
}

struct SubHere {
    body: String,
    sub: String,
    cwd: Option<String>,
    via: Vec<String>,
    depth: usize,
    line: String,
}

struct ParseOut {
    units: Vec<Unit>,
    opaque: Vec<Opaque>,
    assigns: Vec<Assign>,
    funcs: HashSet<String>,
    sub_here: Vec<SubHere>,
    follow_vars: bool,
    vars: HashMap<String, String>,
    env_assigned: bool,
    nest: usize,
    chain: usize,
    home_dir: String,
    is_win: bool,
}

fn plain_value_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"^[^\s"'`$%!*?\[\]{}()<>|&;^]+$"#).expect("plain_val"))
}

fn session_vars(vars: &HashMap<String, String>, is_win: bool) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for (k, v) in vars {
        if k != "CRUNCH_SCRATCH" {
            continue;
        }
        if v.is_empty() || v.contains(['\0', '\r', '\n']) || !is_abs_str(v) {
            continue;
        }
        let resolved = resolve_path_str(v, None, is_win).replace('\\', "/");
        out.insert(k.clone(), resolved);
    }
    out
}

fn is_stdin_data(p: &str) -> bool {
    matches!(
        p,
        "cat"
            | "tee"
            | "head"
            | "tail"
            | "grep"
            | "egrep"
            | "fgrep"
            | "rg"
            | "sort"
            | "uniq"
            | "wc"
            | "base64"
            | "jq"
            | "yq"
            | "tr"
            | "cut"
            | "nl"
            | "tac"
            | "column"
            | "fold"
            | "fmt"
            | "xxd"
            | "od"
            | "hexdump"
            | "md5sum"
            | "sha1sum"
            | "sha256sum"
            | "sha512sum"
            | "less"
            | "more"
            | "sed"
            | "gsed"
            | "awk"
            | "gawk"
            | "mawk"
            | "nawk"
            | "diff"
            | "cmp"
            | "iconv"
            | "dos2unix"
            | "unix2dos"
            | "gzip"
            | "gunzip"
            | "bzip2"
            | "xz"
            | "zstd"
            | "clip"
            | "pbcopy"
            | "xclip"
            | "xsel"
            | "set-clipboard"
            | "out-file"
            | "set-content"
            | "add-content"
            | "tee-object"
            | "write-output"
            | "echo"
            | "printf"
            | "true"
            | ":"
    )
}

enum StdinKind {
    Data,
    Shell { prog: String, dialect: &'static str },
    Code { prog: String },
    Other,
}

fn consumer_of(units: &[Unit], base: usize) -> Option<&Unit> {
    for u in units {
        if !u
            .via
            .iter()
            .skip(base)
            .all(|v| is_wrapper(v) || is_wrapper2(v))
        {
            continue;
        }
        if u.prog.is_empty() || is_not_a_program(&u.prog) {
            continue;
        }
        let two = u
            .args
            .first()
            .map(|a| format!("{} {}", u.prog, a.alt.to_ascii_lowercase()))
            .unwrap_or_default();
        if is_wrapper(&u.prog) || is_wrapper2(&two) {
            continue;
        }
        return Some(u);
    }
    None
}

fn stdin_kind(u: Option<&Unit>) -> StdinKind {
    let Some(u) = u else {
        return StdinKind::Data;
    };
    let p = u.prog.as_str();
    let plain_len = u.args.iter().filter(|w| !is_opt_word(&w.alt)).count();
    let dash = u.args.iter().any(|w| w.alt == "-");
    if is_sh_name(p) || p == "cmd" {
        static SH_C: OnceLock<Regex> = OnceLock::new();
        let sh_c = SH_C.get_or_init(|| Regex::new(r"^-[a-zA-Z]*c[a-zA-Z]*$").expect("sh_c"));
        let own = !u.args.iter().any(|w| sh_c.is_match(&w.alt))
            && (plain_len == 0 || dash || u.args.iter().any(|w| w.alt == "-s"));
        return if own {
            StdinKind::Shell {
                prog: p.to_string(),
                dialect: if p == "cmd" { "cmd" } else { "posix" },
            }
        } else {
            StdinKind::Other
        };
    }
    if p == "pwsh" || p == "powershell" {
        let c = u.args.iter().position(|w| is_pwsh_command_opt(&w.alt));
        static FILE_OPT: OnceLock<Regex> = OnceLock::new();
        let f_re = FILE_OPT.get_or_init(|| Regex::new(r"(?i)^[-/](f|file)$").expect("f_opt"));
        let own = if let Some(idx) = c {
            u.args.get(idx + 1).is_some_and(|w| w.alt == "-")
        } else {
            plain_len == 0 && !u.args.iter().any(|w| f_re.is_match(&w.alt))
        };
        return if own {
            StdinKind::Shell {
                prog: p.to_string(),
                dialect: "pwsh",
            }
        } else {
            StdinKind::Other
        };
    }
    if is_runner_name(p) {
        return if code_texts(p, &u.args).is_empty() && (plain_len == 0 || dash) {
            StdinKind::Code {
                prog: p.to_string(),
            }
        } else {
            StdinKind::Other
        };
    }
    if p == "git" {
        let sub = u
            .args
            .iter()
            .find(|w| !is_opt_word(&w.alt))
            .map(|w| w.alt.to_ascii_lowercase())
            .unwrap_or_default();
        return if matches!(sub.as_str(), "commit" | "tag" | "notes" | "hash-object") {
            StdinKind::Data
        } else {
            StdinKind::Other
        };
    }
    if is_stdin_data(p)
        || crate::matcher::group_of(p).is_some_and(is_stdin_data)
    {
        StdinKind::Data
    } else {
        StdinKind::Other
    }
}

fn push_unit(out: &mut ParseOut, unit: Unit) {
    if out.units.len() < MAX_UNITS
        && !unit.progs.is_empty()
        && !unit.progs.iter().all(|p| p.is_empty() || p.contains(NUL))
    {
        out.units.push(unit);
    }
}

pub(crate) fn make_unit(ws: &[Word], redirects: Vec<Redirect>, src: &str, env: &ParseEnv) -> Unit {
    let mut progs = Vec::new();
    let p_text = prog_name_of(&ws[0].text);
    let p_alt = prog_name_of(&ws[0].alt);
    if !p_text.is_empty() {
        progs.push(p_text.clone());
    }
    if !p_alt.is_empty() && !progs.contains(&p_alt) {
        progs.push(p_alt.clone());
    }
    let prog = if !p_alt.is_empty() { p_alt } else { p_text };
    Unit {
        progs,
        prog,
        first: ws[0].text.clone(),
        first_quoted: ws[0].quoted,
        args: ws[1..].to_vec(),
        redirects,
        src: src.to_string(),
        cwd: env.cwd.clone(),
        via: env.via.clone(),
        piped: env.piped,
        pipe_from: env.pipe_from.clone(),
        call_op: env.call_op,
        assign: false,
        func_decl: false,
        git_vals: BTreeMap::new(),
    }
}

fn assign_at(dialect: &str, env: &ParseEnv, out: &ParseOut) -> (String, bool, Option<usize>) {
    let (before, after) = env.sep;
    let before_ok = matches!(before, "start" | ";" | "\n" | "&" | "&&");
    let after_ok = if dialect == "cmd" {
        after != "|"
    } else {
        after != "|" && after != "&"
    };
    let sure = env.via.is_empty() && out.nest == 0 && before_ok && after_ok;
    let chain = if before == "&&" {
        Some(out.chain)
    } else {
        None
    };
    (dialect.to_string(), sure, chain)
}

fn assign_value(w: &Word) -> AssignVal {
    let t = w
        .text
        .find('=')
        .map(|i| &w.text[i + 1..])
        .unwrap_or("");
    let a = w
        .alt
        .find('=')
        .map(|i| &w.alt[i + 1..])
        .unwrap_or("");
    AssignVal {
        text: sub_shown(t),
        alt: sub_shown(a),
    }
}

fn word_value(w: &Word) -> AssignVal {
    AssignVal {
        text: sub_shown(&w.text),
        alt: sub_shown(&w.alt),
    }
}

fn is_subshell_via(v: &str) -> bool {
    matches!(v, "( )" | "{ }" | "$( )" | "` `")
}

fn runs_other_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(^|[;&|({\n]\s*|\b(then|do|else)\s+)(source|eval|\.)\s").expect("runs_other")
    })
}

fn count_ci_regex(pattern: &str, line: &str) -> usize {
    let Ok(re) = Regex::new(&format!("(?i){pattern}")) else {
        return 0;
    };
    re.find_iter(line).count()
}

fn count_ps_var_eq(name: &str, line: &str) -> usize {
    let esc = regex::escape(name);
    let Ok(re) = Regex::new(&format!(r"(?i)\${esc}\s*=")) else {
        return 0;
    };
    let mut n = 0usize;
    for m in re.find_iter(line) {
        let after = line.as_bytes().get(m.end()).copied();
        if after != Some(b'=') && after != Some(b'~') {
            n += 1;
        }
    }
    n
}

fn count_word_as_cmd_arg(name: &str, line: &str) -> usize {
    let esc = regex::escape(name);
    let Ok(re) = Regex::new(&format!(r"(?i)(?:^|[\s;&|({{]){esc}")) else {
        return 0;
    };
    let mut n = 0usize;
    for m in re.find_iter(line) {
        let after = line.as_bytes().get(m.end()).copied();
        if matches!(
            after,
            None | Some(b' ')
                | Some(b'\t')
                | Some(b'\r')
                | Some(b'\n')
                | Some(b';')
                | Some(b'&')
                | Some(b'|')
                | Some(b')')
                | Some(b'}')
        ) {
            n += 1;
        }
    }
    n
}

fn value_given(name: &str, line: &str, out: &ParseOut, depth: usize) -> Option<String> {
    let esc = regex::escape(name);
    let ps = count_ps_var_eq(name, line);
    let sets = count_ci_regex(
        &format!(r"(?:^|[\s;&|({{])(?:(?:export|set|local|declare|typeset|readonly)\s+)?{esc}="),
        line,
    ) + ps;
    let other = count_word_as_cmd_arg(name, line)
        + count_ci_regex(&format!(r"(?:^|[\s;&|({{]){esc}\+="), line)
        + count_ci_regex(&format!(r"\$\{{{esc}[^}}\w]"), line);
    if sets != 1 || other > 0 {
        return None;
    }
    let low = name.to_ascii_lowercase();
    let recs: Vec<&Assign> = out
        .assigns
        .iter()
        .filter(|a| {
            (a.dialect == "posix" || a.dialect == "pwsh")
                && a.names.iter().any(|x| x.to_ascii_lowercase() == low)
        })
        .collect();
    if recs.len() != 1 || !recs[0].sure || recs[0].chain.is_some_and(|c| c != out.chain) {
        return None;
    }
    let idx = recs[0]
        .names
        .iter()
        .position(|x| x.to_ascii_lowercase() == low)?;
    let v = recs[0].vals.get(idx).and_then(|x| x.as_ref())?;
    if v.text.is_empty()
        || (!recs[0].ps && v.text != v.alt)
        || v.text.contains(['%', '`', '*', '?', '[', ']', NUL])
    {
        return None;
    }
    if !v.text.contains('$') {
        return Some(v.text.clone());
    }
    if depth >= 3 {
        return None;
    }
    static VAR_REF: OnceLock<Regex> = OnceLock::new();
    let re = VAR_REF.get_or_init(|| {
        Regex::new(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)").expect("var_ref")
    });
    let mut known = true;
    let put = re.replace_all(&v.text, |caps: &regex::Captures| {
        let vn = caps
            .get(1)
            .or_else(|| caps.get(2))
            .map(|m| m.as_str())
            .unwrap_or("");
        match value_given(vn, line, out, depth + 1) {
            Some(val) => val,
            None => {
                known = false;
                String::new()
            }
        }
    });
    if known && !put.contains('$') {
        Some(put.into_owned())
    } else {
        None
    }
}

fn given_here(word: &Word, dialect: &str, env: &ParseEnv, out: &ParseOut) -> Option<String> {
    let text = word.text.as_str();
    if !out.follow_vars
        || (dialect != "posix" && dialect != "pwsh")
        || !text.contains('$')
        || text.contains(NUL)
    {
        return None;
    }
    if text != word.alt {
        static VAR_NM: OnceLock<Regex> = OnceLock::new();
        let re = VAR_NM.get_or_init(|| Regex::new(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)").expect("var_nm"));
        let names: Vec<String> = re
            .captures_iter(text)
            .map(|c| c[1].to_ascii_lowercase())
            .collect();
        let all_ps = names.iter().all(|n| {
            out.assigns
                .iter()
                .any(|a| a.ps && a.names.iter().any(|x| x.to_ascii_lowercase() == *n))
        });
        if !all_ps {
            return None;
        }
    }
    if !env.via.iter().all(|v| is_subshell_via(v)) {
        return None;
    }
    if runs_other_re().is_match(&env.line) {
        return None;
    }
    static VAR_REF: OnceLock<Regex> = OnceLock::new();
    let re = VAR_REF.get_or_init(|| {
        Regex::new(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)").expect("var_ref")
    });
    let mut known = true;
    let put = re.replace_all(text, |caps: &regex::Captures| {
        let vn = caps
            .get(1)
            .or_else(|| caps.get(2))
            .map(|m| m.as_str())
            .unwrap_or("");
        match value_given(vn, &env.line, out, 0) {
            Some(v) => v,
            None => {
                known = false;
                String::new()
            }
        }
    });
    if known && !put.contains('$') {
        Some(put.into_owned())
    } else {
        None
    }
}

fn descend(unit: &Unit, env: &ParseEnv, out: &mut ParseOut) -> bool {
    if env.depth > MAX_DEPTH {
        return false;
    }
    let name = unit.prog.as_str();
    let args = &unit.args;
    let make_deeper = |via: &str| -> ParseEnv {
        let mut next_via = env.via.clone();
        next_via.push(via.to_string());
        ParseEnv {
            depth: env.depth + 1,
            cwd: env.cwd.clone(),
            via: next_via,
            line: env.line.clone(),
            piped: env.piped,
            pipe_from: env.pipe_from.clone(),
            sep: env.sep,
            call_op: env.call_op,
        }
    };
    let rest_text = |from: usize| -> String {
        args.iter()
            .skip(from)
            .map(|w| w.text.as_str())
            .collect::<Vec<_>>()
            .join(" ")
    };

    let from_each = |from: usize, via: &str, out: &mut ParseOut| {
        let mut n = 0usize;
        for k in from..args.len() {
            if n >= 6 {
                break;
            }
            if is_opt_word(&args[k].alt) {
                continue;
            }
            let deeper = make_deeper(via);
            let sub_u = make_unit(&args[k..], Vec::new(), &unit.src, &deeper);
            push_unit(out, sub_u.clone());
            descend(&sub_u, &deeper, out);
            n += 1;
        }
    };

    let two = args
        .first()
        .map(|a| format!("{name} {}", a.alt.to_ascii_lowercase()))
        .unwrap_or_default();
    if is_wrapper2(&two) {
        from_each(1, &two, out);
        return false;
    }
    if is_wrapper(name) {
        if name == "watch" {
            let deeper = make_deeper("watch");
            parse_inner(&rest_text(0), "posix", &deeper, out);
        }
        from_each(0, name, out);
        return false;
    }
    if name == "find" {
        if let Some(at) = args
            .iter()
            .position(|w| matches!(w.alt.as_str(), "-exec" | "-execdir" | "-ok" | "-okdir"))
        {
            from_each(at + 1, "find -exec", out);
        }
        return false;
    }
    if is_sh_name(name) {
        static SH_C: OnceLock<Regex> = OnceLock::new();
        let sh_c = SH_C.get_or_init(|| Regex::new(r"^-[a-zA-Z]*c[a-zA-Z]*$").expect("sh_c"));
        if let Some(c) = args.iter().position(|w| sh_c.is_match(&w.alt)) {
            if c + 1 < args.len() {
                let deeper = make_deeper(&format!("{name} -c"));
                parse_inner(&args[c + 1].text, "posix", &deeper, out);
                return true;
            }
        }
        return false;
    }
    if name == "cmd" {
        static CMD_C: OnceLock<Regex> = OnceLock::new();
        let cmd_c = CMD_C.get_or_init(|| Regex::new(r"(?i)^//?[ck]$").expect("cmd_c"));
        if let Some(c) = args.iter().position(|w| cmd_c.is_match(&w.alt)) {
            let deeper = make_deeper("cmd /c");
            parse_inner(&rest_text(c + 1), "cmd", &deeper, out);
            return true;
        }
        return false;
    }
    if name == "powershell" || name == "pwsh" {
        if let Some(e) = args.iter().position(|w| is_pwsh_encoded_opt(&w.alt)) {
            if e + 1 < args.len() {
                if let Some(code) = decode_base64_utf16le(&args[e + 1].alt) {
                    if !code.is_empty() {
                        let deeper = make_deeper(&format!("{name} -EncodedCommand"));
                        parse_inner(&code, "pwsh", &deeper, out);
                        return true;
                    }
                }
            }
            return false;
        }
        if let Some(c) = args.iter().position(|w| is_pwsh_command_opt(&w.alt)) {
            let deeper = make_deeper(&format!("{name} -Command"));
            parse_inner(&rest_text(c + 1), "pwsh", &deeper, out);
            return true;
        }
        if name == "powershell" {
            if let Some(plain) = args.iter().position(|w| !is_opt_word(&w.alt)) {
                let deeper = make_deeper(name);
                parse_inner(&rest_text(plain), "pwsh", &deeper, out);
                return true;
            }
        }
        return false;
    }
    if name == "eval" {
        let deeper = make_deeper("eval");
        parse_inner(&rest_text(0), "posix", &deeper, out);
        return true;
    }
    if name == "iex" || name == "invoke-expression" {
        let deeper = make_deeper(name);
        parse_inner(&rest_text(0), "pwsh", &deeper, out);
        return true;
    }
    if name == "runas" {
        if let Some(last) = args.iter().rfind(|w| !is_opt_word(&w.alt)) {
            let deeper = make_deeper("runas");
            parse_inner(&last.text, "cmd", &deeper, out);
            return true;
        }
        return false;
    }
    if name == "ssh" {
        if let Some(host) = args.iter().position(|w| !is_opt_word(&w.alt)) {
            if host + 1 < args.len() {
                let deeper = make_deeper("ssh");
                parse_inner(&rest_text(host + 1), "posix", &deeper, out);
                return true;
            }
        }
        return false;
    }
    for code in code_texts(name, args) {
        let mut via = env.via.clone();
        via.push(name.to_string());
        out.opaque.push(Opaque {
            text: code,
            via,
            line: false,
            code: true,
            heredoc: false,
            cwd: env.cwd.clone(),
            prog: Some(name.to_string()),
            unit: None,
        });
    }
    false
}

fn emit_command(
    words: Vec<Word>,
    redirects: Vec<Redirect>,
    src: &str,
    dialect: &str,
    env: &ParseEnv,
    dirs: &mut Vec<Option<String>>,
    out: &mut ParseOut,
) -> Option<String> {
    let mut ws = words;
    let top = (dialect == "posix" || dialect == "pwsh") && env.via.is_empty();
    while !ws.is_empty()
        && !ws[0].quoted
        && sh_lead(&ws[0].alt)
    {
        if top && matches!(ws[0].alt.as_str(), "if" | "while" | "until") {
            out.nest += 1;
        }
        ws.remove(0);
    }

    if !ws.is_empty() && !ws[0].quoted {
        let low = ws[0].text.to_ascii_lowercase();
        if low == "param" || low == "param\0" {
            let drop_n = if ws[0].text.len() == 5 && ws.get(1).is_some_and(|w| w.text == "\0") {
                2
            } else {
                1
            };
            ws.drain(0..drop_n.min(ws.len()));
        }
    }

    if ws.is_empty() {
        let has_redir_var = redirects
            .iter()
            .any(|r| r.mode == "write" && !is_null_device(&r.word.alt) && has_var_in(&r.word.text, dialect));
        let only = Unit {
            redirects,
            src: src.to_string(),
            cwd: env.cwd.clone(),
            via: env.via.clone(),
            ..Default::default()
        };
        if !only.redirects.is_empty() {
            out.units.push(only.clone());
        }
        if has_redir_var {
            out.opaque.push(Opaque {
                text: src.to_string(),
                via: env.via.clone(),
                line: true,
                unit: Some(only),
                ..Default::default()
            });
        }
        return env.cwd.clone();
    }

    let first = ws[0].alt.to_ascii_lowercase();
    if !ws[0].quoted
        && first == "foreach"
        && ws.get(1).is_some_and(|w| !w.subs.is_empty())
    {
        static FE_RE: OnceLock<Regex> = OnceLock::new();
        let re = FE_RE.get_or_init(|| {
            Regex::new(r"(?is)^\s*\$([A-Za-z_][A-Za-z0-9_]*)\s+in\s+(.+)$").expect("fe_re")
        });
        if let Some(caps) = re.captures(&ws[1].subs[0]) {
            let (d, sure, chain) = assign_at(dialect, env, out);
            out.assigns.push(Assign {
                names: vec![caps[1].to_string()],
                vals: vec![None],
                src: format!("foreach ({})", ws[1].subs[0]),
                dialect: d,
                sure,
                chain,
                ps: true,
                block: false,
            });
        }
        if !redirects.is_empty() {
            out.units.push(Unit {
                redirects,
                src: src.to_string(),
                cwd: env.cwd.clone(),
                via: env.via.clone(),
                ..Default::default()
            });
        }
        return env.cwd.clone();
    }

    let case_keyword = matches!(first.as_str(), "case" | "esac");
    if !ws[0].quoted
        && (!case_keyword || dialect != "posix" || ws[0].text == first)
        && matches!(first.as_str(), "done" | "fi" | "esac" | "for" | "select" | "case")
    {
        if (first == "for" || first == "select") && ws.len() >= 2 {
            let var_name = ws[1].alt.clone();
            let at = ws.iter().enumerate().skip(2).find(|(_, w)| w.alt == "in").map(|(i, _)| i);
            let list = at.map(|idx| &ws[idx + 1..]).unwrap_or(&[]);
            let (d, sure, chain) = assign_at(dialect, env, out);
            if !list.is_empty() {
                for w in list {
                    out.assigns.push(Assign {
                        names: vec![var_name.clone()],
                        vals: vec![Some(word_value(w))],
                        src: src.to_string(),
                        dialect: d.clone(),
                        sure,
                        chain,
                        ps: false,
                        block: false,
                    });
                }
            } else {
                out.assigns.push(Assign {
                    names: vec![var_name],
                    vals: vec![None],
                    src: src.to_string(),
                    dialect: d,
                    sure,
                    chain,
                    ps: false,
                    block: false,
                });
            }
        }
        if top {
            if matches!(first.as_str(), "done" | "fi" | "esac") {
                out.nest = out.nest.saturating_sub(1);
            } else {
                out.nest += 1;
            }
        }
        if !redirects.is_empty() {
            out.units.push(Unit {
                redirects,
                src: src.to_string(),
                cwd: env.cwd.clone(),
                via: env.via.clone(),
                ..Default::default()
            });
        }
        return env.cwd.clone();
    }

    if dialect == "cmd" && (first == "if" || first == "for") {
        out.opaque.push(Opaque {
            text: src.to_string(),
            via: env.via.clone(),
            ..Default::default()
        });
        for k in 1..ws.len().min(12) {
            if !is_opt_word(&ws[k].alt) {
                let mut next_env = ParseEnv {
                    depth: env.depth,
                    cwd: env.cwd.clone(),
                    via: env.via.clone(),
                    line: env.line.clone(),
                    piped: env.piped,
                    pipe_from: env.pipe_from.clone(),
                    sep: env.sep,
                    call_op: env.call_op,
                };
                next_env.via.push(first.clone());
                let u = make_unit(&ws[k..], redirects.clone(), src, &next_env);
                push_unit(out, u);
            }
        }
        return env.cwd.clone();
    }

    let mut k = 0usize;
    while k + 1 < ws.len() && is_assign_word(&ws[k].alt) {
        k += 1;
    }
    if is_assign_word(&ws[k].alt) && k == ws.len() - 1 {
        let (d, sure, chain) = assign_at(dialect, env, out);
        out.assigns.push(Assign {
            names: ws
                .iter()
                .map(|w| w.alt.split('=').next().unwrap_or("").to_string())
                .collect(),
            vals: ws.iter().map(|w| Some(assign_value(w))).collect(),
            src: src.to_string(),
            dialect: d,
            sure,
            chain,
            ps: false,
            block: false,
        });
        return env.cwd.clone();
    }
    if k > 0 {
        let (d, _, chain) = assign_at(dialect, env, out);
        out.assigns.push(Assign {
            names: ws[..k]
                .iter()
                .map(|w| w.alt.split('=').next().unwrap_or("").to_string())
                .collect(),
            vals: ws[..k].iter().map(|w| Some(assign_value(w))).collect(),
            src: src.to_string(),
            dialect: d,
            sure: false,
            chain,
            ps: false,
            block: false,
        });
        ws.drain(0..k);
    }

    let mut unit = make_unit(&ws, redirects.clone(), src, env);
    if !ws[0].quoted && unit.prog == "function" && ws.len() >= 2 {
        let raw_fn = ws[1]
            .alt
            .split(NUL)
            .next()
            .unwrap_or("")
            .split('(')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if !raw_fn.is_empty()
            && raw_fn
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            && raw_fn
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            out.funcs.insert(raw_fn);
        }
        unit.func_decl = true;
    }

    if matches!(
        unit.prog.as_str(),
        "export" | "declare" | "local" | "typeset" | "readonly" | "set"
    ) {
        let given: Vec<&Word> = unit.args.iter().filter(|w| is_assign_word(&w.alt)).collect();
        if !given.is_empty() {
            let (d, sure, chain) = assign_at(dialect, env, out);
            out.assigns.push(Assign {
                names: given
                    .iter()
                    .map(|w| w.alt.split('=').next().unwrap_or("").to_string())
                    .collect(),
                vals: given.iter().map(|w| Some(assign_value(w))).collect(),
                src: src.to_string(),
                dialect: d,
                sure,
                chain,
                ps: false,
                block: false,
            });
        }
    }

    if unit.prog == "read" {
        let mut names = Vec::new();
        let mut j = 0usize;
        while j < unit.args.len() {
            let a = unit.args[j].alt.as_str();
            if matches!(a, "-p" | "-d" | "-t" | "-u" | "-n" | "-N") {
                j += 2;
                continue;
            }
            if a == "-a" && j + 1 < unit.args.len() {
                j += 1;
                let nm = unit.args[j].alt.as_str();
                if is_ident(nm) {
                    names.push(nm.to_string());
                }
                j += 1;
                continue;
            }
            if a.starts_with('-') {
                j += 1;
                continue;
            }
            if is_ident(a) {
                names.push(a.to_string());
            }
            j += 1;
        }
        if !names.is_empty() {
            let mut parts = env.pipe_from.clone();
            parts.push(src.to_string());
            let (d, _, chain) = assign_at(dialect, env, out);
            let vals = vec![None; names.len()];
            out.assigns.push(Assign {
                names,
                vals,
                src: parts.join(" | "),
                dialect: d,
                sure: false,
                chain,
                ps: false,
                block: false,
            });
        }
    }

    if is_ps_assign_lhs(&ws[0].alt) && ws.get(1).is_some_and(|w| w.alt == "=") {
        unit.assign = true;
        let block = ws.len() == 3 && ws[2].text == "\0" && ws[2].blocks == 1;
        let (d, sure, chain) = assign_at(dialect, env, out);
        out.assigns.push(Assign {
            names: vec![ws[0].alt[1..].to_string()],
            vals: vec![if ws.len() == 3 {
                Some(word_value(&ws[2]))
            } else {
                None
            }],
            src: src.to_string(),
            dialect: d,
            sure,
            chain,
            ps: true,
            block,
        });
    } else if is_ps_assign_eq(src) && is_ps_assign_eq(&ws[0].alt) {
        unit.assign = true;
        let eq_alt = ws[0].alt.find('=').unwrap_or(1);
        let nm = ws[0].alt[1..eq_alt].to_string();
        let eq_text = ws[0].text.find('=').unwrap_or(0);
        let block = ws.len() == 1
            && ws[0].text.get(eq_text + 1..) == Some("\0")
            && ws[0].blocks == 1;
        let (d, sure, chain) = assign_at(dialect, env, out);
        out.assigns.push(Assign {
            names: vec![nm],
            vals: vec![if ws.len() == 1 {
                Some(assign_value(&ws[0]))
            } else {
                None
            }],
            src: src.to_string(),
            dialect: d,
            sure,
            chain,
            ps: true,
            block,
        });
    }

    if out.follow_vars && unit.prog == "git" {
        let mut j = 0usize;
        while j < unit.args.len() && is_opt_word(&unit.args[j].alt) {
            let w = unit.args[j].alt.clone();
            if w == "-C"
                || w == "--git-dir"
                || w.starts_with("--git-dir=")
                || w == "--work-tree"
                || w.starts_with("--work-tree=")
            {
                if let Some(eq) = w.find('=') {
                    if eq > 0 && w.starts_with("--") {
                        let text = unit.args[j]
                            .text
                            .find('=')
                            .map(|teq| unit.args[j].text[teq + 1..].to_string())
                            .unwrap_or_else(|| w[eq + 1..].to_string());
                        let val_word = Word {
                            text,
                            alt: w[eq + 1..].to_string(),
                            quoted: false,
                            subs: Vec::new(),
                            blocks: 0,
                        };
                        if let Some(resolved) = given_here(&val_word, dialect, env, out) {
                            unit.git_vals.insert(j, resolved);
                        }
                        j += 1;
                        continue;
                    }
                }
                if j + 1 < unit.args.len() {
                    if let Some(resolved) = given_here(&unit.args[j + 1], dialect, env, out) {
                        unit.git_vals.insert(j + 1, resolved);
                    }
                }
                j += 2;
            } else {
                j += if is_git_value_opt(&w) { 2 } else { 1 };
            }
        }
    }

    push_unit(out, unit.clone());
    let descended = descend(&unit, env, out);

    let rw = crate::matcher::right_of(&unit);
    let prog_var = has_var_in(&ws[0].text, dialect)
        && !unit.assign
        && !(dialect == "pwsh" && !unit.call_op && ws[0].text.starts_with('$'));
    let home = out.home_dir.clone();
    let is_win = out.is_win;
    let write_var = !descended
        && unit_write_targets(
            &rw,
            WriteTargetOpts {
                include_generic_out: true,
                ..Default::default()
            },
            |w, c| place_word(w, c, &home, is_win),
        )
        .targets
        .iter()
        .any(|t| has_var_in(&t.word.text, dialect));
    let redir_var = redirects
        .iter()
        .any(|r| r.mode == "write" && !is_null_device(&r.word.alt) && has_var_in(&r.word.text, dialect));
    if prog_var || write_var || redir_var {
        out.opaque.push(Opaque {
            text: src.to_string(),
            via: env.via.clone(),
            line: true,
            unit: Some(unit.clone()),
            ..Default::default()
        });
    }

    if is_popd(&unit.prog) {
        return dirs.pop().flatten();
    }
    if is_cd(&unit.prog) {
        if is_pushd(&unit.prog) {
            dirs.push(env.cwd.clone());
        }
        static CD_OPT: OnceLock<Regex> = OnceLock::new();
        let cd_opt = CD_OPT
            .get_or_init(|| Regex::new(r"(?i)^(/d|-L|-P|--|-Path|-LiteralPath)$").expect("cd_opt"));
        let rest: Vec<&Word> = unit
            .args
            .iter()
            .filter(|w| !cd_opt.is_match(&w.alt))
            .collect();
        if rest.is_empty() {
            return if is_pushd(&unit.prog) {
                None
            } else {
                Some(out.home_dir.clone())
            };
        }
        if rest.len() > 1 {
            return None;
        }
        let p = place_word(&rest[0].text, env.cwd.as_deref(), &out.home_dir, out.is_win).or_else(
            || {
                given_here(rest[0], dialect, env, out)
                    .and_then(|g| place_word(&g, env.cwd.as_deref(), &out.home_dir, out.is_win))
            },
        );
        return p;
    }
    env.cwd.clone()
}

fn is_ident(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn known_var_at(
    chars: &[char],
    at: usize,
    quoted: bool,
    dialect: &str,
    psq: bool,
    cur: Option<&Word>,
    out: &ParseOut,
) -> Option<(usize, String)> {
    if out.vars.is_empty() {
        return None;
    }
    let slice_end = (at + 80).min(chars.len());
    let rest: String = chars[at..slice_end].iter().collect();
    let escaped = cur.is_some_and(|w| w.text.ends_with('`'));
    let find = |name: &str, ci: bool| -> Option<String> {
        out.vars
            .iter()
            .find(|(k, _)| {
                if ci {
                    k.eq_ignore_ascii_case(name)
                } else {
                    k.as_str() == name
                }
            })
            .map(|(_, v)| v.clone())
    };
    let take = |len: usize, name: &str, ci: bool, splits: bool| -> Option<(usize, String)> {
        let value = find(name, ci)?;
        if splits && !quoted && !plain_value_re().is_match(&value) {
            return None;
        }
        Some((len, value))
    };

    if chars[at] == '%' {
        if dialect != "cmd" {
            return None;
        }
        static CMD_VAR: OnceLock<Regex> = OnceLock::new();
        let re = CMD_VAR.get_or_init(|| Regex::new(r"^%([A-Za-z_][A-Za-z0-9_]*)%").expect("cmd_var"));
        let caps = re.captures(&rest)?;
        return take(caps[0].chars().count(), &caps[1], true, true);
    }
    if chars[at] != '$' || escaped {
        return None;
    }
    static PS_ENV_BR: OnceLock<Regex> = OnceLock::new();
    static PS_ENV: OnceLock<Regex> = OnceLock::new();
    if let Some(caps) = PS_ENV_BR
        .get_or_init(|| Regex::new(r"(?i)^\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}").expect("ps_env_br"))
        .captures(&rest)
    {
        if (dialect == "cmd" && psq) || out.env_assigned {
            return None;
        }
        return take(caps[0].chars().count(), &caps[1], true, false);
    }
    if let Some(caps) = PS_ENV
        .get_or_init(|| Regex::new(r"(?i)^\$env:([A-Za-z_][A-Za-z0-9_]*)").expect("ps_env"))
        .captures(&rest)
    {
        if (dialect == "cmd" && psq) || out.env_assigned {
            return None;
        }
        let len = caps[0].chars().count();
        let next = chars.get(at + len).copied();
        if next.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_') {
            return None;
        }
        return take(len, &caps[1], true, false);
    }
    if dialect != "posix" {
        return None;
    }
    static SH_BR: OnceLock<Regex> = OnceLock::new();
    static SH_VAR: OnceLock<Regex> = OnceLock::new();
    if let Some(caps) = SH_BR
        .get_or_init(|| Regex::new(r"^\$\{([A-Za-z_][A-Za-z0-9_]*)\}").expect("sh_br"))
        .captures(&rest)
    {
        return take(caps[0].chars().count(), &caps[1], false, true);
    }
    if let Some(caps) = SH_VAR
        .get_or_init(|| Regex::new(r"^\$([A-Za-z_][A-Za-z0-9_]*)").expect("sh_var"))
        .captures(&rest)
    {
        let len = caps[0].chars().count();
        let next = chars.get(at + len).copied();
        if next.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_') {
            return None;
        }
        return take(len, &caps[1], false, true);
    }
    None
}

fn parse_inner(text: &str, dialect: &str, env: &ParseEnv, out: &mut ParseOut) {
    if dialect == "both" {
        parse_inner(text, "posix", env, out);
        parse_inner(text, "cmd", env, out);
        return;
    }
    if env.depth > MAX_DEPTH || out.units.len() > MAX_UNITS {
        out.opaque.push(Opaque {
            text: text.to_string(),
            via: env.via.clone(),
            ..Default::default()
        });
        return;
    }

    let is_ps = dialect == "pwsh";
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    let mut words: Vec<Word> = Vec::new();
    let mut cur: Option<Word> = None;
    let mut start: Option<usize> = None;
    let mut redirects: Vec<Redirect> = Vec::new();
    let mut pending: Option<&'static str> = None;
    let mut pending_fd: Option<String> = None;
    let mut cwd = env.cwd.clone();
    let mut call_op = false;
    let mut cmds: Vec<CmdSpan> = Vec::new();
    let mut here: Vec<Heredoc> = Vec::new();
    let mut waiting: Vec<(usize, usize)> = Vec::new(); // (cmd_idx, here_idx)
    let mut piped = env.piped;
    let mut pipe_from = env.pipe_from.clone();
    let mut before: &'static str = "start";
    let mut dirs: Vec<Option<String>> = Vec::new();
    let mut psq = false;

    let add_both = |cur: &mut Option<Word>, t: &str, a: &str| {
        let w = cur.get_or_insert_with(Word::default);
        w.text.push_str(t);
        w.alt.push_str(a);
    };
    let add_char = |cur: &mut Option<Word>, c: char| {
        let w = cur.get_or_insert_with(Word::default);
        w.text.push(c);
        w.alt.push(c);
    };
    let add_sub = |cur: &mut Option<Word>, inner: String| {
        let w = cur.get_or_insert_with(Word::default);
        w.text.push(NUL);
        w.alt.push(NUL);
        w.subs.push(inner);
    };
    let flush = |cur: &mut Option<Word>,
                 words: &mut Vec<Word>,
                 redirects: &mut Vec<Redirect>,
                 pending: &mut Option<&'static str>,
                 pending_fd: &mut Option<String>| {
        if let Some(w) = cur.take() {
            if let Some(mode) = pending.take() {
                redirects.push(Redirect {
                    word: w,
                    mode: mode.to_string(),
                    fd: pending_fd.take(),
                });
            } else {
                words.push(w);
            }
        }
    };

    macro_rules! do_finish {
        ($end:expr, $pipe_next:expr) => {{
            #[allow(unused_assignments)]
            {
                flush(
                    &mut cur,
                    &mut words,
                    &mut redirects,
                    &mut pending,
                    &mut pending_fd,
                );
                let after = sep_at(&chars, $end);
                let src_start = start.unwrap_or(0);
                let src: String = chars[src_start..$end.min(n)]
                    .iter()
                    .collect::<String>()
                    .trim()
                    .to_string();
                if !words.is_empty() || !redirects.is_empty() || !here.is_empty() {
                    let from = out.units.len();
                    let at = cwd.clone();
                    if !words.is_empty() || !redirects.is_empty() {
                        let cmd_env = ParseEnv {
                            depth: env.depth,
                            cwd: cwd.clone(),
                            via: env.via.clone(),
                            line: env.line.clone(),
                            piped,
                            pipe_from: pipe_from.clone(),
                            sep: (before, after),
                            call_op,
                        };
                        cwd = emit_command(
                            std::mem::take(&mut words),
                            std::mem::take(&mut redirects),
                            &src,
                            dialect,
                            &cmd_env,
                            &mut dirs,
                            out,
                        );
                    }
                    let cmd_idx = cmds.len();
                    let here_taken = std::mem::take(&mut here);
                    for (h_idx, h) in here_taken.iter().enumerate() {
                        if !h.delim.is_empty() {
                            waiting.push((cmd_idx, h_idx));
                        }
                    }
                    cmds.push(CmdSpan {
                        from,
                        to: out.units.len(),
                        cwd: at,
                        here: here_taken,
                        piped,
                    });
                }
                if env.via.is_empty() && after != "&&" && after != "|" {
                    out.chain += 1;
                }
                before = after;
                if $pipe_next {
                    if !src.is_empty() {
                        pipe_from.push(src);
                    }
                } else {
                    pipe_from = env.pipe_from.clone();
                }
                piped = $pipe_next;
                call_op = false;
                words.clear();
                redirects.clear();
                start = None;
                pending = None;
                pending_fd = None;
            }
        }};
    }

    let run_sub = |inner: &str,
                   via_tag: &str,
                   d: &str,
                   cwd_now: &Option<String>,
                   pf: &[String],
                   out: &mut ParseOut| {
        let mut next_via = env.via.clone();
        next_via.push(via_tag.to_string());
        let sub_env = ParseEnv {
            depth: env.depth + 1,
            cwd: cwd_now.clone(),
            via: next_via,
            line: env.line.clone(),
            piped: false,
            pipe_from: if via_tag == "{ }" {
                pf.to_vec()
            } else {
                Vec::new()
            },
            sep: ("start", "end"),
            call_op: false,
        };
        parse_inner(inner, d, &sub_env, out);
    };

    let mut case_stack = Vec::new();
    while i <= n {
        let c = chars.get(i).copied().unwrap_or_default();
        if dialect == "posix" && (i == n || case_boundary(c)) {
            if let Some(w) = cur.as_ref().filter(|_| pending.is_none()) {
                let token = if w.quoted { "" } else { w.text.as_str() };
                let command = matches!(token, "case" | "esac")
                    && words.iter().all(|v| !v.quoted && sh_lead(&v.text));
                let paren = token == "esac" && before_paren(&chars, i);
                match case_word(&mut case_stack, token, command, paren, cwd.as_deref()) {
                    Some(CaseAction::Header) => {
                        cur = None;
                        if !words.is_empty() {
                            do_finish!(i, false);
                        }
                        start = None;
                    }
                    Some(CaseAction::Invalid) => {
                        if !words.is_empty() {
                            let next = cur.take();
                            do_finish!(i, false);
                            cur = next;
                        }
                        if env.via.is_empty() {
                            out.nest = out.nest.saturating_sub(1);
                        }
                    }
                    Some(CaseAction::End(mut frame)) => {
                        frame.dirty_cwd |= frame.state == CaseState::Body && cwd != frame.entry_cwd;
                        cwd = if frame.dirty_cwd { None } else { frame.entry_cwd };
                    }
                    _ => {}
                }
            }
            if let Some(top) = case_stack.last_mut() {
                match top.state {
                    CaseState::In if c == ';' => {
                        case_stack.pop();
                        if !words.is_empty() {
                            do_finish!(i, false);
                        }
                        if env.via.is_empty() {
                            out.nest = out.nest.saturating_sub(1);
                        }
                    }
                    CaseState::Pat if c == ')' => {
                        cur = None;
                        pending = None;
                        pending_fd = None;
                        words.clear();
                        redirects.clear();
                        start = None;
                        cwd = if top.fallthrough_dirty { None } else { top.entry_cwd.clone() };
                        before = ";";
                        piped = false;
                        top.state = CaseState::Body;
                        i += 1;
                        continue;
                    }
                    CaseState::Pat if (c == '(' && !top.pat_started)
                        || (c == '|' && chars.get(i + 1) != Some(&'|')) || matches!(c, '\n' | '\r') => {
                        flush(&mut cur, &mut words, &mut redirects, &mut pending, &mut pending_fd);
                        top.pat_started |= matches!(c, '(' | '|');
                        i += 1;
                        continue;
                    }
                    CaseState::Body if c == ';' && matches!(chars.get(i + 1), Some(';' | '&')) => {
                        let triple = chars[i + 1] == ';' && chars.get(i + 2) == Some(&'&');
                        do_finish!(i, false);
                        top.dirty_cwd |= cwd != top.entry_cwd;
                        top.fallthrough_dirty = (chars[i + 1] == '&' || triple) && cwd != top.entry_cwd;
                        top.state = CaseState::Pat;
                        top.pat_started = false;
                        i += if triple { 3 } else { 2 };
                        continue;
                    }
                    _ => {}
                }
            }
        }
        if i == n {
            break;
        }
        if c == ' ' || c == '\t' {
            flush(
                &mut cur,
                &mut words,
                &mut redirects,
                &mut pending,
                &mut pending_fd,
            );
            i += 1;
            continue;
        }
        if start.is_none() {
            start = Some(i);
        }
        if c == '\n' || c == '\r' || c == ';' {
            do_finish!(i, false);
            if c != ';' && !waiting.is_empty() {
                let mut at = if c == '\r' && chars.get(i + 1) == Some(&'\n') {
                    i + 2
                } else {
                    i + 1
                };
                for (ci, hi) in waiting.drain(..) {
                    let h = &mut cmds[ci].here[hi];
                    let mut body_lines = Vec::new();
                    while at < n {
                        let mut e = at;
                        while e < n && chars[e] != '\n' {
                            e += 1;
                        }
                        let mut line_s: String = chars[at..e].iter().collect();
                        if line_s.ends_with('\r') {
                            line_s.pop();
                        }
                        at = (e + 1).min(n);
                        let cmp = if h.strip {
                            line_s.trim_start_matches('\t')
                        } else {
                            line_s.as_str()
                        };
                        if cmp == h.delim {
                            h.closed = true;
                            break;
                        }
                        body_lines.push(line_s);
                    }
                    h.body = Some(body_lines.join("\n"));
                }
                i = at;
                continue;
            }
            i += 1;
            continue;
        }
        if c == '&' {
            if chars.get(i + 1) == Some(&'>') {
                flush(
                    &mut cur,
                    &mut words,
                    &mut redirects,
                    &mut pending,
                    &mut pending_fd,
                );
                pending = Some("write");
                pending_fd = Some("&".to_string());
                i += if chars.get(i + 2) == Some(&'>') { 3 } else { 2 };
                continue;
            }
            if is_ps && words.is_empty() && cur.is_none() && chars.get(i + 1) != Some(&'&') {
                call_op = true;
                i += 1;
                continue;
            }
            do_finish!(i, false);
            i += if chars.get(i + 1) == Some(&'&') { 2 } else { 1 };
            continue;
        }
        if c == '|' {
            let is_or = chars.get(i + 1) == Some(&'|');
            do_finish!(i, !is_or);
            i += if is_or || chars.get(i + 1) == Some(&'&') {
                2
            } else {
                1
            };
            continue;
        }
        if c == '>' || c == '<' {
            let mut fd = None;
            if let Some(ref w) = cur {
                if !w.quoted
                    && w.text.len() == 1
                    && w.text
                        .chars()
                        .next()
                        .is_some_and(|ch| ch.is_ascii_digit() || ch == '*')
                {
                    fd = Some(w.text.clone());
                    cur = None;
                }
            }
            flush(
                &mut cur,
                &mut words,
                &mut redirects,
                &mut pending,
                &mut pending_fd,
            );
            i += 1;
            if c == '<' && chars.get(i) == Some(&'<') {
                i += 1;
                if chars.get(i) == Some(&'<') {
                    out.opaque.push(Opaque {
                        text: text.to_string(),
                        via: env.via.clone(),
                        heredoc: true,
                        ..Default::default()
                    });
                    i += 1;
                    continue;
                }
                let strip = chars.get(i) == Some(&'-');
                if strip {
                    i += 1;
                }
                while chars.get(i).is_some_and(|&ch| ch == ' ' || ch == '\t') {
                    i += 1;
                }
                let delim = if chars.get(i) == Some(&'\'') || chars.get(i) == Some(&'"') {
                    let q = chars[i];
                    i += 1;
                    let s0 = i;
                    while i < n && chars[i] != q {
                        i += 1;
                    }
                    let d: String = chars[s0..i].iter().collect();
                    if i < n {
                        i += 1;
                    }
                    d
                } else {
                    let s0 = i;
                    while i < n
                        && !matches!(
                            chars[i],
                            ' ' | '\t' | '\r' | '\n' | ';' | '|' | '&' | '<' | '>' | '(' | ')'
                        )
                    {
                        i += 1;
                    }
                    chars[s0..i]
                        .iter()
                        .filter(|&&ch| !matches!(ch, '\\' | '"' | '\''))
                        .collect()
                };
                here.push(Heredoc {
                    delim,
                    strip,
                    body: None,
                    closed: false,
                });
                continue;
            }
            if chars.get(i) == Some(&'>') {
                i += 1;
            }
            if chars.get(i) == Some(&'&') {
                i += 1;
                while chars.get(i).is_some_and(|&ch| ch.is_ascii_digit() || ch == '-') {
                    i += 1;
                }
                continue;
            }
            if chars.get(i) == Some(&'|') {
                i += 1;
            }
            pending = Some(if c == '>' { "write" } else { "read" });
            pending_fd = fd;
            continue;
        }
        if c == '$' && chars.get(i + 1) == Some(&'(') {
            let end = close_of(&chars, i + 1, '(', ')', dialect);
            if end >= n {
                out.opaque.push(Opaque {
                    text: text.to_string(),
                    via: env.via.clone(),
                    ..Default::default()
                });
            }
            let inner: String = chars[(i + 2).min(n)..end.min(n)].iter().collect();
            run_sub(&inner, "$( )", dialect, &cwd, &pipe_from, out);
            add_sub(&mut cur, inner);
            i = (end + 1).min(n);
            continue;
        }
        if c == '`' && dialect == "posix" {
            if let Some(pos) = chars[i + 1..].iter().position(|&ch| ch == '`') {
                let end = i + 1 + pos;
                let inner: String = chars[i + 1..end].iter().collect();
                run_sub(&inner, "` `", dialect, &cwd, &pipe_from, out);
                add_sub(&mut cur, inner);
                i = end + 1;
            } else {
                add_both(&mut cur, "`", "");
                i += 1;
            }
            continue;
        }
        if c == '(' {
            let end = close_of(&chars, i, '(', ')', dialect);
            if end >= n {
                out.opaque.push(Opaque {
                    text: text.to_string(),
                    via: env.via.clone(),
                    ..Default::default()
                });
            }
            let inner: String = chars[(i + 1).min(n)..end.min(n)].iter().collect();
            run_sub(&inner, "( )", dialect, &cwd, &pipe_from, out);
            add_sub(&mut cur, inner);
            i = (end + 1).min(n);
            continue;
        }
        if c == '{' {
            if cur.as_ref().is_some_and(|w| w.text.ends_with('$')) {
                let end = chars[i..]
                    .iter()
                    .position(|&ch| ch == '}')
                    .map(|p| i + p + 1)
                    .unwrap_or(n);
                let seg: String = chars[i..end].iter().collect();
                add_both(&mut cur, &seg, &seg);
                i = end;
                continue;
            }
            if chars.get(i + 1) == Some(&'}') {
                add_both(&mut cur, "{}", "{}");
                i += 2;
                continue;
            }
            let end = close_of(&chars, i, '{', '}', dialect);
            if end >= n {
                out.opaque.push(Opaque {
                    text: text.to_string(),
                    via: env.via.clone(),
                    ..Default::default()
                });
            }
            let inner: String = chars[(i + 1).min(n)..end.min(n)].iter().collect();
            run_sub(&inner, "{ }", dialect, &cwd, &pipe_from, out);
            add_sub(&mut cur, inner);
            if let Some(ref mut w) = cur {
                w.blocks += 1;
            }
            i = (end + 1).min(n);
            continue;
        }
        if c == ')' || c == '}' {
            flush(
                &mut cur,
                &mut words,
                &mut redirects,
                &mut pending,
                &mut pending_fd,
            );
            i += 1;
            continue;
        }
        if c == '@' && matches!(chars.get(i + 1), Some('\'') | Some('"')) {
            let q = chars[i + 1];
            let mut j = i + 2;
            while j < n && matches!(chars[j], ' ' | '\t') {
                j += 1;
            }
            let nl_len = if chars.get(j) == Some(&'\r') && chars.get(j + 1) == Some(&'\n') {
                2
            } else if chars.get(j) == Some(&'\n') {
                1
            } else {
                0
            };
            if nl_len > 0 {
                let w = cur.get_or_insert_with(Word::default);
                w.quoted = true;
                let body_start = j + nl_len;
                let tail: String = chars[body_start..].iter().collect();
                let close_pat = format!(r"(?:^|\r?\n){q}@");
                let close_re = Regex::new(&close_pat).expect("close_re");
                let mut found_match: Option<(usize, usize)> = None;
                for m in close_re.find_iter(&tail) {
                    let after = tail[m.end()..].chars().next();
                    if after.is_none()
                        || after.is_some_and(|ch| {
                            ch.is_whitespace() || matches!(ch, ';' | '|' | '&' | ')' | '<' | '>')
                        })
                    {
                        found_match = Some((m.start(), m.end()));
                        break;
                    }
                }
                if let Some((m_start, m_end)) = found_match {
                    let body = &tail[..m_start];
                    if q == '"' {
                        let bchars: Vec<char> = body.chars().collect();
                        let mut bk = 0usize;
                        while bk < bchars.len() {
                            if bchars[bk] == '$' && bchars.get(bk + 1) == Some(&'(') {
                                let end = close_of(&bchars, bk + 1, '(', ')', dialect);
                                if end >= bchars.len() {
                                    out.opaque.push(Opaque {
                                        text: text.to_string(),
                                        via: env.via.clone(),
                                        ..Default::default()
                                    });
                                }
                                let inner: String =
                                    bchars[(bk + 2).min(bchars.len())..end.min(bchars.len())]
                                        .iter()
                                        .collect();
                                run_sub(&inner, "$( )", dialect, &cwd, &pipe_from, out);
                                bk = end;
                            }
                            bk += 1;
                        }
                    }
                    add_both(&mut cur, body, body);
                    let consumed_chars = tail[..m_end].chars().count();
                    i = (body_start + consumed_chars).min(n);
                } else {
                    out.opaque.push(Opaque {
                        text: text.to_string(),
                        via: env.via.clone(),
                        ..Default::default()
                    });
                    add_both(&mut cur, &tail, &tail);
                    i = n;
                }
                continue;
            }
        }
        if c == '"' {
            cur.get_or_insert_with(Word::default).quoted = true;
            i += 1;
            while i < n {
                let ch = chars[i];
                if ch == '"' {
                    if is_ps && chars.get(i + 1) == Some(&'"') {
                        add_both(&mut cur, "\"\"", "\"");
                        i += 2;
                        continue;
                    }
                    break;
                }
                if ((dialect == "posix" && ch == '\\') || (is_ps && ch == '`')) && i + 1 < n {
                    let next_c = chars[i + 1];
                    let mut t = String::with_capacity(2);
                    t.push(ch);
                    t.push(next_c);
                    let mut a = String::with_capacity(1);
                    a.push(next_c);
                    add_both(&mut cur, &t, &a);
                    i += 2;
                } else if (dialect == "posix" || is_ps)
                    && ch == '$'
                    && chars.get(i + 1) == Some(&'(')
                {
                    let end = close_of(&chars, i + 1, '(', ')', dialect);
                    let inner: String = chars[(i + 2).min(n)..end.min(n)].iter().collect();
                    run_sub(&inner, "$( )", dialect, &cwd, &pipe_from, out);
                    add_sub(&mut cur, inner);
                    i = (end + 1).min(n);
                } else if dialect == "posix" && ch == '`' {
                    if let Some(pos) = chars[i + 1..].iter().position(|&x| x == '`') {
                        let end = i + 1 + pos;
                        let inner: String = chars[i + 1..end].iter().collect();
                        run_sub(&inner, "` `", dialect, &cwd, &pipe_from, out);
                        add_sub(&mut cur, inner);
                        i = end + 1;
                    } else {
                        add_both(&mut cur, "`", "");
                        i += 1;
                    }
                } else {
                    if (ch == '$' || ch == '%')
                        && known_var_at(&chars, i, true, dialect, psq, cur.as_ref(), out).is_some()
                    {
                        if let Some((len, val)) =
                            known_var_at(&chars, i, true, dialect, psq, cur.as_ref(), out)
                        {
                            add_both(&mut cur, &val, &val);
                            i += len;
                            continue;
                        }
                    }
                    if ch == '`' {
                        add_both(&mut cur, "`", "");
                    } else {
                        add_char(&mut cur, ch);
                    }
                    i += 1;
                }
            }
            if i >= n {
                out.opaque.push(Opaque {
                    text: text.to_string(),
                    via: env.via.clone(),
                    ..Default::default()
                });
            }
            i = (i + 1).min(n);
            continue;
        }
        if c == '\'' && (dialect == "posix" || is_ps) {
            cur.get_or_insert_with(Word::default).quoted = true;
            if is_ps {
                i += 1;
                while i < n {
                    if chars[i] == '\'' {
                        if chars.get(i + 1) == Some(&'\'') {
                            add_char(&mut cur, '\'');
                            i += 2;
                            continue;
                        }
                        break;
                    }
                    add_char(&mut cur, chars[i]);
                    i += 1;
                }
                if i >= n {
                    out.opaque.push(Opaque {
                        text: text.to_string(),
                        via: env.via.clone(),
                        ..Default::default()
                    });
                }
                i = (i + 1).min(n);
            } else {
                let s0 = i + 1;
                if let Some(pos) = chars[s0..].iter().position(|&ch| ch == '\'') {
                    let seg: String = chars[s0..s0 + pos].iter().collect();
                    add_both(&mut cur, &seg, &seg);
                    i = s0 + pos + 1;
                } else {
                    out.opaque.push(Opaque {
                        text: text.to_string(),
                        via: env.via.clone(),
                        ..Default::default()
                    });
                    let seg: String = chars[s0..].iter().collect();
                    add_both(&mut cur, &seg, &seg);
                    i = n;
                }
            }
            continue;
        }
        if c == '\\' && dialect == "posix" && i + 1 < n {
            let next_c = chars[i + 1];
            let mut t = String::with_capacity(2);
            t.push(c);
            t.push(next_c);
            let mut a = String::with_capacity(1);
            a.push(next_c);
            add_both(&mut cur, &t, &a);
            i += 2;
            continue;
        }
        if c == '^' && dialect == "cmd" && i + 1 < n {
            add_char(&mut cur, chars[i + 1]);
            i += 2;
            continue;
        }
        if c == '`' && is_ps && i + 1 < n {
            let next_c = chars[i + 1];
            let mut t = String::with_capacity(2);
            t.push(c);
            t.push(next_c);
            let mut a = String::with_capacity(1);
            a.push(next_c);
            add_both(&mut cur, &t, &a);
            i += 2;
            continue;
        }
        if c == '`' && dialect == "cmd" {
            add_both(&mut cur, "`", "");
            i += 1;
            continue;
        }
        if (c == '$' || c == '%')
            && known_var_at(&chars, i, false, dialect, psq, cur.as_ref(), out).is_some()
        {
            if let Some((len, val)) =
                known_var_at(&chars, i, false, dialect, psq, cur.as_ref(), out)
            {
                add_both(&mut cur, &val, &val);
                i += len;
                continue;
            }
        }
        if c == '\'' && dialect == "cmd" {
            psq = !psq;
        }
        add_char(&mut cur, c);
        i += 1;
    }

    do_finish!(n, false);

    // Process heredocs now that all commands in this block are parsed.
    for (ci, hi) in waiting.drain(..) {
        cmds[ci].here[hi].closed = false;
    }
    for k in 0..cmds.len() {
        let at = cmds[k].cwd.clone();
        let here_list = std::mem::take(&mut cmds[k].here);
        for h in here_list {
            let make_deeper = |via_tag: &str| -> ParseEnv {
                let mut next_via = env.via.clone();
                next_via.push(via_tag.to_string());
                ParseEnv {
                    depth: env.depth + 1,
                    cwd: at.clone(),
                    via: next_via,
                    line: env.line.clone(),
                    piped: false,
                    pipe_from: Vec::new(),
                    sep: ("start", "end"),
                    call_op: false,
                }
            };
            if !h.closed {
                out.opaque.push(Opaque {
                    text: h.body.clone().unwrap_or_else(|| text.to_string()),
                    via: env.via.clone(),
                    heredoc: true,
                    ..Default::default()
                });
                if let Some(ref b) = h.body {
                    let deeper = make_deeper("<<");
                    parse_inner(b, "posix", &deeper, out);
                }
                continue;
            }
            let body = h.body.unwrap_or_default();
            let mut reader: Option<StdinKind> = None;
            let mut j = k;
            while j < cmds.len() && (j == k || cmds[j].piped) {
                let slice = &out.units[cmds[j].from.min(out.units.len())..cmds[j].to.min(out.units.len())];
                let kind = stdin_kind(consumer_of(slice, env.via.len()));
                if !matches!(kind, StdinKind::Data) {
                    reader = Some(kind);
                    break;
                }
                j += 1;
            }
            if reader.is_none() && env.via.is_empty() {
                continue;
            }
            if reader.is_none()
                && env
                    .via
                    .last()
                    .is_some_and(|v| v == "$( )" || v == "` `")
            {
                let mut next_via = env.via.clone();
                next_via.push("<<".to_string());
                out.sub_here.push(SubHere {
                    body,
                    sub: text.to_string(),
                    cwd: at.clone(),
                    via: next_via,
                    depth: env.depth + 1,
                    line: env.line.clone(),
                });
                continue;
            }
            match reader {
                Some(StdinKind::Shell { prog, dialect: sd }) => {
                    let deeper = make_deeper(&format!("{prog} <<"));
                    parse_inner(&body, sd, &deeper, out);
                }
                Some(StdinKind::Code { prog }) => {
                    let mut via = env.via.clone();
                    via.push(prog.clone());
                    out.opaque.push(Opaque {
                        text: body,
                        via,
                        code: true,
                        cwd: at.clone(),
                        prog: Some(prog),
                        ..Default::default()
                    });
                }
                _ => {
                    out.opaque.push(Opaque {
                        text: body.clone(),
                        via: env.via.clone(),
                        heredoc: true,
                        ..Default::default()
                    });
                    let deeper = make_deeper("<<");
                    parse_inner(&body, "posix", &deeper, out);
                }
            }
        }
    }
}

pub fn parse_command(
    command: &str,
    dialect: &str,
    cwd: Option<&str>,
    follow_vars: bool,
    vars: &HashMap<String, String>,
    home_dir: &str,
    is_win: bool,
) -> ParsedCommand {
    static ENV_ASSIGNED: OnceLock<Regex> = OnceLock::new();
    let env_assigned = ENV_ASSIGNED
        .get_or_init(|| Regex::new(r"(?i)(^|[^\w$-])env\s*=|\$env\s*=").expect("env_assigned"))
        .is_match(command);

    // Run deno_task_shell POSIX AST check for POSIX/auto dialects to surface AST validity.
    let deno_ast_valid = (dialect == "posix" || dialect == "both")
        && deno_task_shell::parser::parse(command).is_ok();

    let mut out = ParseOut {
        units: Vec::new(),
        opaque: Vec::new(),
        assigns: Vec::new(),
        funcs: HashSet::new(),
        sub_here: Vec::new(),
        follow_vars,
        vars: session_vars(vars, is_win),
        env_assigned,
        nest: 0,
        chain: 0,
        home_dir: home_dir.to_string(),
        is_win,
    };

    let d = match dialect {
        "posix" | "cmd" | "pwsh" => dialect,
        _ => "both",
    };
    let resolved_cwd = cwd.map(|c| resolve_path_str(c, None, is_win));
    let root_env = ParseEnv {
        depth: 0,
        cwd: resolved_cwd,
        via: Vec::new(),
        line: command.to_string(),
        piped: false,
        pipe_from: Vec::new(),
        sep: ("start", "end"),
        call_op: false,
    };

    parse_inner(command, d, &root_env, &mut out);

    // Handle subshell heredocs (`$(cat <<EOF ...)`).
    let sub_heres = std::mem::take(&mut out.sub_here);
    for sh in sub_heres {
        let holders: Vec<&Unit> = out
            .units
            .iter()
            .filter(|u| u.args.iter().any(|w| w.subs.contains(&sh.sub)))
            .collect();
        let all_non_exec = !holders.is_empty()
            && holders.iter().all(|u| {
                let writes = is_write_unit(
                    u,
                    WriteTargetOpts {
                        include_generic_out: true,
                        ..Default::default()
                    },
                    |w, c| place_word(w, c, &out.home_dir, out.is_win),
                );
                !(writes
                    || is_sh_name(&u.prog)
                    || is_runner_name(&u.prog)
                    || matches!(u.prog.as_str(), "eval" | "iex" | "invoke-expression"))
            });
        if all_non_exec {
            continue;
        }
        out.opaque.push(Opaque {
            text: sh.body.clone(),
            via: sh.via.clone(),
            heredoc: true,
            ..Default::default()
        });
        let sub_env = ParseEnv {
            depth: sh.depth,
            cwd: sh.cwd,
            via: sh.via,
            line: sh.line,
            piped: false,
            pipe_from: Vec::new(),
            sep: ("start", "end"),
            call_op: false,
        };
        parse_inner(&sh.body, "posix", &sub_env, &mut out);
    }

    // Enrich line-level opaque blocks with the assignments of variables they reference.
    static VAR_NAMES_RE: OnceLock<Regex> = OnceLock::new();
    let var_re = VAR_NAMES_RE.get_or_init(|| {
        Regex::new(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%").expect("var_names")
    });
    for o in &mut out.opaque {
        if !o.line {
            continue;
        }
        let names: HashSet<String> = var_re
            .captures_iter(&o.text)
            .filter_map(|c| c.get(1).or_else(|| c.get(2)).map(|m| m.as_str().to_string()))
            .collect();
        let mut combined = vec![o.text.clone()];
        let mut seen = HashSet::new();
        seen.insert(o.text.clone());
        for a in &out.assigns {
            if a.names.iter().any(|nm| names.contains(nm)) && seen.insert(a.src.clone()) {
                combined.push(a.src.clone());
            }
        }
        o.text = combined.join("\n");
    }

    let mut funcs: Vec<String> = out.funcs.into_iter().collect();
    funcs.sort();

    ParsedCommand {
        units: out.units,
        opaque: out.opaque,
        assigns: out.assigns,
        funcs,
        deno_ast_valid,
    }
}

#[cfg(test)]
mod case_tests {
    use super::*;

    fn parse(line: &str) -> ParsedCommand {
        parse_command(line, "posix", Some("/repo"), false, &HashMap::new(), "/home", false)
    }

    #[test]
    fn patterns_and_subshells() {
        let outer = parse("echo $(case x in *) echo ok ;; esac); echo after");
        assert!(outer.opaque.is_empty());
        assert!(outer.units.iter().any(|u| u.src == "echo after" && u.via.is_empty()));
        for line in [
            "case x in git) echo ok ;& (a|b) git add -A ;; esac",
            "echo $(case x in *) git add -A ;; esac)",
            "(case x in esac ) git add -A ;; esac)",
            "case x in *) case y in foo|esac) git add -A; esac ;; esac",
            "echo $(case $(echo x) in a\\)) git add -A ;; esac)",
            "case x in $(git add -A)) esac",
        ] {
            let parsed = parse(line);
            assert_eq!(parsed.units.iter().filter(|u| u.prog == "git").count(), 1, "{line}");
        }
        assert!(parse("case x in git) echo ok ;; esac").units.iter().all(|u| u.prog == "echo"));
    }

    #[test]
    fn conditional_assignments_and_directories() {
        for gap in [" ", "\n"] {
            let parsed = parse(&format!("case x{gap}in\n a) A=1 ;; b) B=2\nesac; C=3"));
            assert_eq!(parsed.assigns.iter().map(|a| a.sure).collect::<Vec<_>>(), [false, false, true]);
        }
        for term in [";;", ";&", ";;&"] {
            let parsed = parse(&format!("case x in a) cd sub {term} b) echo next ;; esac; echo after"));
            let dirs: Vec<_> = parsed.units.iter().filter(|u| u.prog == "echo").map(|u| u.cwd.as_deref()).collect();
            assert_eq!(dirs, [(term == ";;").then_some("/repo"), None]);
        }
    }
}
