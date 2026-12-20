//! Key-file protection (`server/keyfiles.js`, `server/tools.js:touchesKeysFromParsed`,
//! and `server/approvals.js:readsNoFileContents` / `keyHit`).

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;

use crate::parser::prog_name_of;
use crate::paths::{
    glob_to_regex, is_abs_str, path_basename, place_word, real_or_lexical, real_through_parent, relative_fwd,
    resolve_path_str,
};
use crate::types::{KeyHit, Operation, ParsedCommand, Unit, Word};
use crate::write_cmds::{is_null_device, looks_like_powershell};

mod loop_paths;

pub const KEY_FILES: &[&str] = &[
    "config.json",
    "push.json",
    "equipments/*/env.json",
    "run/",
    "browser-profiles/",
    "signin.json",
    "page-pass.json",
    "crunch-server.json",
    "lab/taster-persona.txt",
];

const HOLDERS: &[&str] = &["", "equipments", "equipments/*", "lab"];
const KEY_DIRS: &[&str] = &["equipments", "browser-profiles"];

// As in server/data-root.js, the stem (including ~ and digits) fits in 8 characters.
fn is_short_name(name: &str) -> bool {
    static SHORT: OnceLock<Regex> = OnceLock::new();
    let short = SHORT.get_or_init(|| {
        Regex::new(r#"^[^.\\/:*?"<>| \x00-\x1f]{1,6}~[1-9][0-9]*(?:\.[^.\\/:*?"<>| \x00-\x1f]{1,3})?$"#).unwrap()
    });
    name.contains('~') && name.chars().take_while(|c| *c != '.').count() <= 8 && short.is_match(name)
}

// Only inspect direct directory entries under a trusted local root. Never look up
// a short file name or follow a junction to decide whether it is an alias.
fn key_dir_alias(root: &str, child: &str, is_win: bool) -> Option<&'static str> {
    if !cfg!(windows) || !is_win || child.contains('.') || !is_short_name(child) {
        return None;
    }
    let root = std::path::Path::new(root);
    if !matches!(root.components().next(), Some(std::path::Component::Prefix(p))
        if matches!(p.kind(), std::path::Prefix::Disk(_))) || !root.is_absolute() {
        return None;
    }
    let directory = |name: &str| {
        let entry = root.join(name);
        let meta = std::fs::symlink_metadata(&entry).ok()?;
        if !meta.is_dir() || meta.is_symlink() {
            return None;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 { // FILE_ATTRIBUTE_REPARSE_POINT
                return None;
            }
        }
        std::fs::canonicalize(entry).ok()
    };
    let alias = directory(child)?;
    KEY_DIRS.iter().copied().find(|name| directory(name).as_ref() == Some(&alias))
}

fn segs_of(p: &str) -> Vec<&str> {
    p.split(['/', '\\']).filter(|s| !s.is_empty()).collect()
}

fn seg_eq(pat: &str, seg: &str, is_win: bool) -> bool {
    if pat == "*" {
        return !seg.starts_with('.');
    }
    if is_win {
        pat.eq_ignore_ascii_case(seg)
    } else {
        pat == seg
    }
}

fn below(root: &str, abs: &str, is_win: bool) -> Option<Vec<String>> {
    let rel = relative_fwd(root, abs, is_win)?;
    if rel.is_empty() {
        return Some(Vec::new());
    }
    if rel == ".." || rel.starts_with("../") || is_abs_str(&rel) {
        return None;
    }
    let mut parts: Vec<_> = segs_of(&rel).into_iter().map(str::to_string).collect();
    if let Some(child) = parts.first_mut() {
        if let Some(dir) = key_dir_alias(root, child, is_win) {
            *child = dir.to_string();
        }
    }
    Some(parts)
}

// Mirror server/keyfiles.js without adding partial wildcards to KEY_FILES.
pub fn reaches_variant(leaf: &str, base: &str, is_win: bool, glob: bool) -> bool {
    let lower;
    let name = if is_win {
        lower = leaf.to_ascii_lowercase();
        lower.as_str()
    } else {
        leaf
    };
    let matches = |prefix: &str, suffix: &str| {
        if !glob {
            return name.starts_with(prefix) && name.ends_with(suffix);
        }
        if !name.contains('*') && name.chars().count() < prefix.len() + suffix.len() {
            return false;
        }
        let fits = |(c, p): (char, char)| p == '?' || c == p;
        prefix.chars().zip(name.chars().take_while(|c| *c != '*')).all(fits)
            && suffix.chars().rev().zip(name.chars().rev().take_while(|c| *c != '*')).all(fits)
    };
    if matches(base, ".tmp") || (base == "config.json" && matches("config.json.broken-", "")) {
        return true;
    }
    if !is_win {
        return false;
    }
    is_short_name(name)
        && (name.ends_with(".tmp")
            || name.ends_with(if base.ends_with(".txt") { ".txt" } else { ".jso" })
            || (base == "config.json" && name.ends_with(".bro")))
}

pub fn key_shape_in(roots: &[String], abs: &str, is_win: bool) -> Option<&'static str> {
    for r in roots {
        let Some(s) = below(r, abs, is_win) else {
            continue;
        };
        if s.is_empty() {
            continue;
        }
        for &shape in KEY_FILES {
            let folder = shape.ends_with('/');
            let ps = segs_of(shape);
            let length_ok = if folder { s.len() >= ps.len() } else { s.len() == ps.len() };
            let ok = length_ok && ps.iter().enumerate().all(|(i, p)| {
                seg_eq(p, &s[i], is_win)
                    || (!folder && i + 1 == ps.len() && reaches_variant(&s[i], p, is_win, false))
            });
            if ok {
                return Some(shape);
            }
        }
    }
    None
}

pub fn holds_keys_in(roots: &[String], abs: &str, is_win: bool) -> bool {
    for r in roots {
        let Some(s) = below(r, abs, is_win) else {
            continue;
        };
        for &h in HOLDERS {
            let ps = segs_of(h);
            if ps.len() == s.len()
                && ps.iter().enumerate().all(|(i, p)| seg_eq(p, &s[i], is_win))
            {
                return true;
            }
        }
    }
    false
}

pub fn glob_reaches_keys_in(roots: &[String], glob_abs: &str, is_win: bool) -> bool {
    let norm = glob_abs.replace('\\', "/");
    let original = segs_of(&norm);
    let meet = |gs: &str, ps: &str| -> bool {
        ps == "*" || glob_to_regex(gs, is_win).is_some_and(|re| re.is_match(ps))
    };
    for r in roots {
        let resolved = resolve_path_str(r, None, is_win).replace('\\', "/");
        let rs = segs_of(&resolved);
        let mut g = original.clone();
        if is_win && g.len() > rs.len() && rs.iter().zip(&g).all(|(a, b)| a.eq_ignore_ascii_case(b)) {
            if let Some(dir) = key_dir_alias(r, g[rs.len()], is_win) {
                g[rs.len()] = dir;
            }
        }
        for &k in KEY_FILES {
            let mut segs: Vec<&str> = rs.clone();
            segs.extend(segs_of(k));
            let folder = k.ends_with('/');
            if g.len() < segs.len() || (g.len() > segs.len() && !folder) {
                continue;
            }
            if segs.iter().enumerate().all(|(i, ps)| {
                meet(g[i], ps) || (!folder && i + 1 == segs.len() && reaches_variant(g[i], ps, is_win, true))
            }) {
                return true;
            }
        }
        for &h in HOLDERS {
            let mut segs: Vec<&str> = rs.clone();
            segs.extend(segs_of(h));
            if g.len() != segs.len() {
                continue;
            }
            if segs.iter().enumerate().all(|(i, ps)| meet(g[i], ps)) {
                return true;
            }
        }
    }
    false
}

pub fn key_names_match(text: &str) -> bool {
    static FILE_RE: OnceLock<Regex> = OnceLock::new();
    static EXAMPLE_RE: OnceLock<Regex> = OnceLock::new();
    static RUN_RE: OnceLock<Regex> = OnceLock::new();
    let f_re = FILE_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[^\w.-])(config\.json|push\.json|env\.json|browser-profiles|signin\.json|page-pass\.json|crunch-server\.json|taster-persona\.txt)").expect("key_file_re")
    });
    let example = EXAMPLE_RE.get_or_init(|| {
        Regex::new(r"(?i)^\.(?:example|sample|template|dist)(?:$|[^\w.-])").unwrap()
    });
    for m in f_re.find_iter(text) {
        if example.is_match(&text[m.end()..]) {
            continue;
        }
        let after = text.as_bytes().get(m.end()).copied();
        let word_or_dash = after.is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if !word_or_dash {
            return true;
        }
    }
    let r_re = RUN_RE.get_or_init(|| Regex::new(r#"(?i)\.crunch[\w-]*["'`\s,+/\\]+run"#).expect("key_run_re"));
    for m in r_re.find_iter(text) {
        let after = text.as_bytes().get(m.end()).copied();
        let word_dot_dash =
            after.is_some_and(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'));
        if !word_dot_dash {
            return true;
        }
    }
    false
}

#[test]
fn key_names_and_short_stems() {
    for suffix in ["example", "sample", "template", "dist"] {
        assert!(!key_names_match(&format!("cat config.json.{suffix} env.json.{suffix}")));
        assert!(key_names_match(&format!("config.json.{suffix}.tmp")));
    }
    assert!(key_names_match("config.json.example config.json.broken-1"));
    for name in ["EQUIPM~1", "BROWSE~1", "CONFIG~1.BRO", "X~123456.TMP"] {
        assert!(is_short_name(name));
    }
    for name in ["EQUIPM~12", "X~0", "X~1.JSON", "X~1234567.TMP", "A ~1.TXT"] {
        assert!(!is_short_name(name));
    }
}

#[test]
fn protected_copies_and_aliases() {
    let roots = vec!["C:/data".to_string()];
    for leaf in ["config.json.broken-1", "push.json.42.tmp", "lab/taster-persona.txt",
        "lab/TASTER~1.TXT", "equipments/x/ENV~1.TMP", "CONFIG~1.BRO", "PAGE-P~1.JSO"] {
        assert!(key_shape_in(&roots, &format!("C:/data/{leaf}"), true).is_some(), "{leaf}");
    }
    for glob in ["config.json.broken-*", "*.tmp", "lab/taster*.tmp", "equipments/*/env.json.*.tmp"] {
        assert!(glob_reaches_keys_in(&roots, &format!("C:/data/{glob}"), true));
    }
    assert!(!glob_reaches_keys_in(&roots, "C:/data/notes*.tmp", true));
    assert!(holds_keys_in(&roots, "C:/data/lab", true));
}

// ── readsNoFileContents (server/approvals.js) ───────────────────────────────

fn is_list_prog(p: &str) -> bool {
    matches!(
        p,
        "ls" | "dir"
            | "get-childitem"
            | "gci"
            | "tree"
            | "du"
            | "df"
            | "stat"
            | "cd"
            | "chdir"
            | "pushd"
            | "popd"
            | "set-location"
            | "sl"
            | "pwd"
            | "test-path"
            | "get-item"
            | "gi"
            | "get-psdrive"
            | "get-date"
            | "basename"
            | "dirname"
            | "realpath"
            | "resolve-path"
            | "join-path"
            | "split-path"
            | "echo"
            | "printf"
            | "write-output"
            | "write-host"
            | "true"
            | ":"
    )
}

fn is_pipe_filter(p: &str) -> bool {
    matches!(
        p,
        "where-object"
            | "where"
            | "?"
            | "select-object"
            | "select"
            | "sort-object"
            | "measure-object"
            | "measure"
            | "group-object"
            | "group"
            | "format-table"
            | "ft"
            | "format-list"
            | "fl"
            | "format-wide"
            | "fw"
            | "format-custom"
            | "fc"
            | "out-string"
            | "out-null"
            | "foreach-object"
            | "%"
    )
}

fn is_stdin_only_filter(p: &str) -> bool {
    matches!(
        p,
        "grep" | "egrep" | "fgrep" | "sort" | "uniq" | "head" | "tail" | "wc" | "cut" | "tr"
    )
}

fn stdin_filter_has_no_files(u: &Unit) -> bool {
    let p = u.prog.as_str();
    let args = &u.args;
    if p == "tr" {
        return true;
    }
    if matches!(p, "grep" | "egrep" | "fgrep") {
        static UNSAFE: OnceLock<Regex> = OnceLock::new();
        static VAL_OPT: OnceLock<Regex> = OnceLock::new();
        let unsafe_re = UNSAFE
            .get_or_init(|| Regex::new(r"^(-[a-zA-Z]*[frR]|--(file|exclude-from|recursive)(=|$))").expect("grep_u"));
        let val_re = VAL_OPT.get_or_init(|| {
            Regex::new(r"^(-[mABC]|--(max-count|after-context|before-context|context|label|color))$")
                .expect("grep_v")
        });
        let mut has_pat = false;
        let mut k = 0usize;
        while k < args.len() {
            let a = args[k].alt.as_str();
            if unsafe_re.is_match(a) {
                return false;
            }
            if a == "-e" || a == "--regexp" {
                has_pat = true;
                k += 2;
                continue;
            }
            if a.starts_with("--regexp=") {
                has_pat = true;
                k += 1;
                continue;
            }
            if val_re.is_match(a) {
                k += 2;
                continue;
            }
            if a.starts_with('-') {
                k += 1;
                continue;
            }
            if !has_pat {
                has_pat = true;
                k += 1;
                continue;
            }
            return false;
        }
        return true;
    }
    if p == "head" || p == "tail" {
        let mut k = 0usize;
        while k < args.len() {
            let a = args[k].alt.as_str();
            if matches!(a, "-n" | "-c" | "--lines" | "--bytes") {
                k += 2;
                continue;
            }
            if a.starts_with('-') {
                k += 1;
                continue;
            }
            return false;
        }
        return true;
    }
    if p == "sort" {
        static SORT_U: OnceLock<Regex> = OnceLock::new();
        let su = SORT_U.get_or_init(|| Regex::new(r"^(-[a-zA-Z]*o|--(output|files0-from)(=|$))").expect("sort_u"));
        let mut k = 0usize;
        while k < args.len() {
            let a = args[k].alt.as_str();
            if su.is_match(a) {
                return false;
            }
            if matches!(
                a,
                "-k" | "-t" | "-T" | "-S" | "--key" | "--field-separator" | "--temporary-directory" | "--buffer-size"
            ) {
                k += 2;
                continue;
            }
            if a.starts_with('-') {
                k += 1;
                continue;
            }
            return false;
        }
        return true;
    }
    if p == "uniq" {
        let mut k = 0usize;
        while k < args.len() {
            let a = args[k].alt.as_str();
            if matches!(a, "-f" | "-s" | "-w" | "--skip-fields" | "--skip-chars" | "--check-chars") {
                k += 2;
                continue;
            }
            if a.starts_with('-') {
                k += 1;
                continue;
            }
            return false;
        }
        return true;
    }
    if p == "wc" {
        for w in args {
            if w.alt == "--files0-from" || w.alt.starts_with("--files0-from=") {
                return false;
            }
            if !w.alt.starts_with('-') {
                return false;
            }
        }
        return true;
    }
    if p == "cut" {
        let mut k = 0usize;
        while k < args.len() {
            let a = args[k].alt.as_str();
            if matches!(
                a,
                "-b" | "-c" | "-f" | "-d" | "--bytes" | "--characters" | "--fields" | "--delimiter" | "--output-delimiter"
            ) {
                k += 2;
                continue;
            }
            if a.starts_with('-') {
                k += 1;
                continue;
            }
            return false;
        }
        return true;
    }
    false
}

fn unit_reads_no_files(u: &Unit, funcs: &HashSet<String>, is_ps: bool) -> bool {
    for r in &u.redirects {
        if r.mode == "read" {
            return false;
        }
        if r.mode == "write" && !is_null_device(&r.word.alt) {
            return false;
        }
    }
    if u.func_decl {
        return true;
    }
    if u.assign {
        let right: Vec<Word> = if u.args.first().is_some_and(|w| w.alt == "=") {
            u.args[1..].to_vec()
        } else if crate::parser::is_ps_assign_eq(&u.first) {
            let eq = u.first.find('=').unwrap_or(0);
            let head = u.first[eq + 1..].to_string();
            let mut v = vec![Word {
                text: head.clone(),
                alt: head,
                quoted: false,
                subs: Vec::new(),
                blocks: 0,
            }];
            v.extend(u.args.iter().cloned());
            v
        } else {
            Vec::new()
        };
        if right.is_empty() {
            return true;
        }
        let w0 = &right[0];
        if w0.quoted
            || w0.text.starts_with('$')
            || w0.text.starts_with('@')
            || w0.text.starts_with('\0')
        {
            return true;
        }
        let is_plain_cmd = w0
            .alt
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic())
            && w0
                .alt
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'));
        if right.len() == 1 && !is_plain_cmd {
            return true;
        }
        let rhs_prog = {
            let pa = prog_name_of(&w0.alt);
            if !pa.is_empty() {
                pa
            } else {
                prog_name_of(&w0.text)
            }
        };
        let sub = Unit {
            prog: rhs_prog,
            first: w0.text.clone(),
            first_quoted: w0.quoted,
            args: right[1..].to_vec(),
            src: u.src.clone(),
            ..Default::default()
        };
        return unit_reads_no_files(&sub, funcs, is_ps);
    }

    let p = u.prog.as_str();
    if p.is_empty() {
        return true;
    }
    if is_list_prog(p) || is_pipe_filter(p) {
        return true;
    }
    if p == "find" {
        static FIND_UNSAFE: OnceLock<Regex> = OnceLock::new();
        let re = FIND_UNSAFE
            .get_or_init(|| Regex::new(r"(?i)^-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$").expect("find_u"));
        return !u.args.iter().any(|w| re.is_match(&w.alt));
    }
    if p == "read" {
        return u.piped || !u.pipe_from.is_empty();
    }
    if is_stdin_only_filter(p) {
        return (u.piped || !u.pipe_from.is_empty()) && stdin_filter_has_no_files(u);
    }
    if funcs.contains(p) {
        return true;
    }
    if is_ps && !u.call_op {
        static PS_READ_CALL: OnceLock<Regex> = OnceLock::new();
        let prc = PS_READ_CALL
            .get_or_init(|| Regex::new(r"(?i)::|(\b(ReadAll|OpenRead|StreamReader|Get-Content)\b)").expect("prc"));
        if u.first.starts_with('$') && !prc.is_match(&u.src) {
            return true;
        }
        if u.first_quoted && (u.args.is_empty() || u.args[0].alt == "-f") {
            return true;
        }
    }
    false
}

pub fn reads_no_file_contents(parsed: &ParsedCommand, dialect: &str, command: &str) -> bool {
    if parsed.units.is_empty() {
        return false;
    }
    let funcs = parsed.funcs_set();
    let is_ps = dialect == "pwsh" || looks_like_powershell(command);
    for o in &parsed.opaque {
        if o.code || o.heredoc || !o.line {
            return false;
        }
        if let Some(ref u) = o.unit {
            if !unit_reads_no_files(u, &funcs, is_ps) {
                return false;
            }
        }
    }
    parsed.units.iter().all(|u| unit_reads_no_files(u, &funcs, is_ps))
}

// ── touchesKeysFromParsed (server/tools.js) ─────────────────────────────────

fn expand_word(w: &str, home_dir: &str, is_win: bool) -> String {
    let mut s = w.replace('\\', "/");
    if is_win {
        let b = s.as_bytes();
        if b.len() >= 2
            && b[0] == b'/'
            && b[1].is_ascii_alphabetic()
            && (b.len() == 2 || b[2] == b'/')
        {
            let drv = b[1] as char;
            s = format!("{drv}:{}", &s[2..]);
        }
    }
    let hb = home_dir.replace('\\', "/");
    static HOME_PREFIX_RE: OnceLock<Regex> = OnceLock::new();
    let re = HOME_PREFIX_RE.get_or_init(|| {
        Regex::new(r"(?i)^(~|\$\{?HOME\}?|\$env:(USERPROFILE|HOME)|%USERPROFILE%|%HOME%)([/\\]|$)").expect("hp_re")
    });
    if let Some(m) = re.find(&s) {
        let rest = &s[m.end()..];
        let trailing_sep = m.as_str().ends_with('/') || m.as_str().ends_with('\\');
        if rest.is_empty() && !trailing_sep {
            return hb;
        }
        if hb.ends_with('/') {
            return format!("{hb}{rest}");
        }
        return format!("{hb}/{rest}");
    }
    s
}

fn is_plain_word(w: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^[\w./:~\\-]+$").expect("plain_word"));
    re.is_match(w)
}

fn except_only(s: &str, names: &[String], except_names: &[String]) -> bool {
    let norm = s.replace('\\', "/").to_ascii_lowercase();
    // The parser may pass an entire inline program. Array spreads such as
    // [...inputs] are not parent paths. Keep rejecting traversal anywhere.
    static SPREAD: OnceLock<Regex> = OnceLock::new();
    let spread = SPREAD.get_or_init(|| Regex::new(r"[\[,({]\s*\.\.\.[a-z_$]").unwrap());
    if norm.contains("..") && spread.replace_all(&norm, "").contains("..") {
        return false;
    }
    let mut saw = false;
    for nm in names {
        let pat = format!(r"(^|[^\w.-]){}(/|$|[^\w.-])", regex::escape(nm));
        let Ok(re) = Regex::new(&pat) else {
            continue;
        };
        for m in re.find_iter(&norm) {
            saw = true;
            let matched = m.as_str();
            let after_start = if matched.ends_with('/') {
                m.end()
            } else {
                return false;
            };
            // Quoted PowerShell passed through another shell can double separators.
            let after = norm[after_start..].trim_start_matches('/');
            let seg = after
                .split(|c: char| c.is_whitespace() || matches!(c, '/' | '"' | '\'' | '\x60' | ';' | ')' | ',' | '|' | '&' | '>' | '}' | ']'))
                .next()
                .unwrap_or("");
            if seg.is_empty() || !except_names.iter().any(|e| e == seg) {
                return false;
            }
        }
    }
    saw
}

fn name_word_match(s: &str, names: &[String]) -> bool {
    let low = s.to_ascii_lowercase();
    names.iter().any(|nm| {
        let pat = format!(r"(?:^|[^\w.-]){}(?:$|[^\w.-])", regex::escape(nm));
        Regex::new(&pat).is_ok_and(|re| re.is_match(&low))
    })
}

fn home_words_match(s: &str) -> bool {
    static CI: OnceLock<Regex> = OnceLock::new();
    static CS: OnceLock<Regex> = OnceLock::new();
    let ci = CI.get_or_init(|| {
        Regex::new(r"(?i)(^|[\s\x22'=(:;|&,])~([\\/\x22'\s;|&),]|$)|\$env:(HOME|USERPROFILE|HOMEDRIVE|HOMEPATH)\b|%(USERPROFILE|HOMEPATH|HOMEDRIVE|HOME)%|homedir|expanduser|Path\.home|GetFolderPath").expect("hw_ci")
    });
    let cs = CS.get_or_init(|| Regex::new(r"\$\{?(HOME|USERPROFILE)\b").expect("hw_cs"));
    ci.is_match(s) || cs.is_match(s)
}

fn command_words(text: &str) -> Vec<String> {
    let mut words = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    while i < n {
        while i < n && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= n {
            break;
        }
        let mut w = String::new();
        while i < n && !chars[i].is_whitespace() {
            let c = chars[i];
            if c == '"' || c == '\'' {
                let q = c;
                i += 1;
                while i < n && chars[i] != q {
                    if q == '"' && chars[i] == '\\' && i + 1 < n {
                        w.push(chars[i + 1]);
                        i += 2;
                    } else {
                        w.push(chars[i]);
                        i += 1;
                    }
                }
                if i < n {
                    i += 1;
                }
            } else {
                w.push(c);
                i += 1;
            }
        }
        if !w.is_empty() {
            words.push(w);
        }
    }
    words
}

// A literal PowerShell script passed to WSL can refer to a session link
// through a mounted drive, a shell variable or a relative path after cd.
// Reuse the POSIX parser and physical-path checks. Only add hits here.
fn mounted_script_hit(
    parsed: &ParsedCommand,
    scratch: &str,
    roots: &[String],
    exceptions: &[String],
    home: &str,
) -> Option<KeyHit> {
    use crate::paths::{dir_within, norm_key, path_dirname};
    let parent = norm_key(&path_dirname(scratch, true), true);
    if !is_abs_str(scratch)
        || !roots.iter().any(|root| parent == norm_key(&format!("{root}/scratch"), true))
    {
        return None;
    }
    static MOUNT: OnceLock<Regex> = OnceLock::new();
    static VARIABLE: OnceLock<Regex> = OnceLock::new();
    let mount = MOUNT.get_or_init(|| Regex::new(r#"(?m)(^|[\s"'=])/mnt/([a-zA-Z])/"#).unwrap());
    let variable = VARIABLE.get_or_init(|| Regex::new(r"\$\{?([a-zA-Z_][a-zA-Z0-9_]*)").unwrap());
    let inputs: HashSet<_> = parsed.units.iter().filter(|u| u.prog == "wsl")
        .flat_map(|u| variable.captures_iter(&u.src))
        .map(|m| m[1].to_ascii_lowercase())
        .collect();
    for a in &parsed.assigns {
        let ([name], [Some(value)]) = (a.names.as_slice(), a.vals.as_slice()) else { continue };
        if !a.ps || !inputs.contains(&name.to_ascii_lowercase())
            || !a.src.contains("@'") || !value.text.contains("/mnt/")
        {
            continue;
        }
        // No inherited vars: checking this inner script cannot recurse.
        let inner = Operation {
            kind: "command".into(),
            command: Some(mount.replace_all(&value.text, "$1$2:/").into_owned()),
            dialect: Some("posix".into()),
            ..Default::default()
        };
        let shell = crate::parser::parse_command(
            inner.command.as_deref()?, "posix", None, true, &inner.vars, home, true,
        );
        if shell.assigns.iter().flat_map(|b| b.vals.iter().flatten())
            .any(|v| is_abs_str(&v.text) && dir_within(&v.text, scratch, true))
        {
            if let Some(hit) = check_keys(&inner, Some(&shell), roots, exceptions, home, true) {
                // Do not expose the embedded operand or its physical target.
                return Some(KeyHit {
                    word: format!("${name}"),
                    path: None,
                    holder: hit.holder,
                });
            }
        }
    }
    None
}

pub fn check_keys(
    op: &Operation,
    parsed: Option<&ParsedCommand>,
    off_limits: &[String],
    off_limits_except: &[String],
    home_dir: &str,
    is_win: bool,
) -> Option<KeyHit> {
    if off_limits.is_empty() {
        return None;
    }

    if op.kind == "write" || op.kind == "read" {
        let base = op.cwd.as_deref().unwrap_or(".");
        for raw in &op.paths {
            let abs = resolve_path_str(raw, Some(base), is_win);
            let real = real_or_lexical(&abs, is_win);
            for p in [abs.as_str(), real.as_str()] {
                if let Some(shape) = key_shape_in(off_limits, p, is_win) {
                    return Some(KeyHit {
                        word: shape.to_string(),
                        path: Some(abs.clone()),
                        holder: false,
                    });
                }
                if (op.kind == "write" || !op.skips_keys) && holds_keys_in(off_limits, p, is_win) {
                    return Some(KeyHit {
                        word: abs.clone(),
                        path: Some(abs.clone()),
                        holder: true,
                    });
                }
            }
        }
        return None;
    }

    if op.kind != "command" {
        return None;
    }
    let src = op.command.as_deref().unwrap_or("");
    if src.is_empty() {
        return None;
    }
    let dialect = op.dialect.as_deref().unwrap_or("both");
    let owned_parsed;
    let p = match parsed {
        Some(existing) => existing,
        None => {
            owned_parsed = crate::parser::parse_command(
                src,
                dialect,
                op.cwd.as_deref(),
                true,
                &op.vars,
                home_dir,
                is_win,
            );
            &owned_parsed
        }
    };

    let mounted = || {
        if !is_win || !src.contains("/mnt/") {
            return None;
        }
        mounted_script_hit(p, op.vars.get("CRUNCH_SCRATCH")?, off_limits, off_limits_except, home_dir)
    };
    if reads_no_file_contents(p, dialect, src) {
        return mounted();
    }

    let names: Vec<String> = off_limits
        .iter()
        .map(|d| path_basename(d).to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let except_names: Vec<String> = off_limits_except
        .iter()
        .map(|d| path_basename(d).to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let name_said = name_word_match(src, &names);
    let home_said = home_words_match(src);

    let real_roots = OnceLock::<Vec<String>>::new();
    let classify = |roots: &[String], abs: &str, allow_holder: bool| -> Option<bool> {
        if key_shape_in(roots, abs, is_win).is_some() {
            return Some(false);
        }
        if allow_holder && holds_keys_in(roots, abs, is_win) {
            return Some(true);
        }
        None
    };

    let check_place = |abs: &str, allow_holder: bool| -> Option<bool> {
        if let Some(hit) = classify(off_limits, abs, allow_holder) {
            return Some(hit);
        }
        // An exception is lexical. Follow links under it, including the existing
        // parent of a new output, before treating the path as harmless.
        if off_limits_except.iter().any(|root| below(root, abs, is_win).is_some()) {
            let resolved = real_through_parent(abs, is_win)?;
            let roots = real_roots.get_or_init(|| off_limits.iter().map(|r| real_or_lexical(r, is_win)).collect());
            return classify(roots, &resolved, allow_holder);
        }
        None
    };

    let check_word = |raw: &str, base_cwd: Option<&str>, allow_holder: bool| -> Option<bool> {
        let s = raw.trim();
        if s.is_empty() {
            return None;
        }
        let w = expand_word(s, home_dir, is_win);
        if w.contains('*') || w.contains('?') {
            let p_glob = if is_abs_str(&w) {
                Some(w.clone())
            } else {
                base_cwd.map(|c| {
                    let cb = c.replace('\\', "/");
                    if cb.ends_with('/') {
                        format!("{cb}{w}")
                    } else {
                        format!("{cb}/{w}")
                    }
                })
            };
            if let Some(pg) = p_glob {
                if glob_reaches_keys_in(off_limits, &pg, is_win) {
                    return Some(false);
                }
            }
        }
        if let Some(placed) = place_word(s, base_cwd, home_dir, is_win) {
            if let Some(h) = check_place(&placed, allow_holder) {
                return Some(h);
            }
        }
        if !w.contains('*') && !w.contains('?') && is_abs_str(&w) {
            let resolved = resolve_path_str(&w, None, is_win);
            if let Some(h) = check_place(&resolved, allow_holder) {
                return Some(h);
            }
        }
        if crate::paths::has_var_text(&w)
            && names.iter().any(|n| {
                let lw = w.to_ascii_lowercase();
                lw.contains(&format!("/{n}")) || lw.ends_with(n.as_str())
            })
            && !except_only(&w, &names, &except_names)
            && (key_names_match(src) || allow_holder)
        {
            return Some(false);
        }
        if name_said
            && name_word_match(&w, &names)
            && !except_only(&w, &names, &except_names)
            && key_names_match(src)
        {
            if !is_plain_word(&w) {
                return Some(false);
            }
            let bare = match w.find('=') {
                Some(eq)
                    if w[..eq]
                        .chars()
                        .all(|c| c.is_alphanumeric() || c == '_' || c == '-') =>
                {
                    &w[eq + 1..]
                }
                _ => w.as_str(),
            };
            let bare_low = bare.to_ascii_lowercase();
            if bare_low.starts_with("/.crunch")
                || (bare.starts_with('~') && !bare.starts_with("~/"))
                || (home_said && !is_abs_str(bare))
            {
                return Some(false);
            }
        }
        None
    };

    let mut var_map: HashMap<String, Vec<String>> = HashMap::new();
    let mut data_vars: HashSet<String> = HashSet::new();
    for a in &p.assigns {
        for (k, n) in a.names.iter().enumerate() {
            let low = n.to_ascii_lowercase();
            if let Some(Some(v)) = a.vals.get(k) {
                if !v.text.is_empty() {
                    var_map.entry(low.clone()).or_default().push(v.text.clone());
                }
            }
            if name_word_match(&a.src, &names) && !except_only(&a.src, &names, &except_names) {
                data_vars.insert(low);
            }
        }
    }

    static KEY_VAR_RE: OnceLock<Regex> = OnceLock::new();
    let kv_re = KEY_VAR_RE.get_or_init(|| {
        Regex::new(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?|%([A-Za-z_][A-Za-z0-9_]*)%").expect("kv_re")
    });
    let fallback_base = op.cwd.as_deref().map(|c| resolve_path_str(c, None, is_win));
    let loops = if name_said
        && op.cwd.as_deref().is_some_and(is_abs_str)
        && matches!(dialect, "posix" | "both")
    {
        loop_paths::bindings(src, p)
    } else {
        None
    };
    let mut safe_words = HashSet::<&str>::new();
    let scratch_parent = loops.as_ref().and_then(|_| {
        if !p.units.iter().any(|u| u.prog == "test")
            || !p.units.iter().all(|u| {
                u.redirects.is_empty()
                    && (u.prog == "echo"
                        || (u.prog == "test" && u.args.len() == 2 && u.args[0].text == "-f"))
            })
        {
            return None;
        }
        loop_paths::scratch_parent(
            op.cwd.as_deref()?,
            op.vars.get("CRUNCH_SCRATCH")?,
            off_limits_except,
            is_win,
        )
    });

    for u in &p.units {
        if u.func_decl {
            continue;
        }
        let is_cd = matches!(
            u.prog.as_str(),
            "cd" | "chdir" | "pushd" | "popd" | "set-location" | "sl"
        );
        let base_cwd = u.cwd.as_deref().or(fallback_base.as_deref());
        let mut assign_cmd = false;
        let arg_words: Vec<&Word> = if is_cd {
            Vec::new()
        } else if u.assign {
            let right: &[Word] = if u.args.first().is_some_and(|w| w.alt == "=") {
                &u.args[1..]
            } else {
                &u.args[..]
            };
            assign_cmd = right.len() > 1
                && !right[0].quoted
                && !right[0].text.starts_with(['$', '@', '\0']);
            if assign_cmd {
                right[1..].iter().collect()
            } else {
                Vec::new()
            }
        } else {
            u.args.iter().collect()
        };
        let allow_holder = !is_cd && (!u.assign || assign_cmd);

        let mut words: Vec<&Word> = arg_words;
        for r in &u.redirects {
            words.push(&r.word);
        }

        for w in words {
            // Substituting one loop variable at a time can turn a known
            // relative path into an apparent reference to an unknown root.
            if let (Some(vars), Some(base)) = (&loops, u.cwd.as_deref()) {
                if Some(base) == fallback_base.as_deref()
                    && w.text == w.alt
                    && w.text.contains('$')
                    && w.subs.is_empty()
                    && w.blocks == 0
                    && !u.src.contains(['\'', '\\'])
                {
                    let word = w.text.as_str();
                    if safe_words.contains(word) {
                        continue;
                    }
                    let roots = real_roots.get_or_init(|| {
                        off_limits
                            .iter()
                            .map(|r| real_or_lexical(r, is_win))
                            .collect()
                    });
                    if loop_paths::safe(
                        word,
                        vars,
                        base,
                        (off_limits, roots),
                        scratch_parent.as_deref(),
                        &names,
                        is_win,
                    ) {
                        safe_words.insert(word);
                        continue;
                    }
                }
            }
            // A grouped PowerShell argument leaves a placeholder in the outer
            // word. Its receiver becomes the inner command head, so argument
            // checks there miss the binding. Check it like a direct argument.
            let receivers = w.subs.iter().filter_map(|sub| {
                if !matches!(dialect, "pwsh" | "both") {
                    return None;
                }
                let expr = sub.trim_start();
                let var = kv_re.find(expr)?;
                let tail = expr[var.end()..].trim_start();
                // Match the infix operator on this receiver, not arbitrary flags.
                let replace = tail.strip_prefix('-').is_some_and(|rest| {
                    let end = rest
                        .find(|c: char| !c.is_alphanumeric() && c != '_')
                        .unwrap_or(rest.len());
                    ["replace", "ireplace", "creplace"]
                        .iter()
                        .any(|name| rest[..end].eq_ignore_ascii_case(name))
                });
                (var.start() == 0
                    && expr.starts_with('$')
                    && (tail.is_empty() || tail.starts_with(['.', '+', '[']) || replace))
                .then_some(var.as_str())
            });
            for form in [w.text.as_str(), w.alt.as_str()].into_iter().chain(receivers) {
                if form.is_empty() {
                    continue;
                }
                if let Some(holder) = check_word(form, base_cwd, allow_holder) {
                    return Some(KeyHit {
                        word: form.to_string(),
                        path: None,
                        holder,
                    });
                }
                if let Some(eq) = form.find('=') {
                    if eq > 0 && eq + 1 < form.len() {
                        if let Some(holder) = check_word(&form[eq + 1..], base_cwd, allow_holder) {
                            return Some(KeyHit {
                                word: form.to_string(),
                                path: None,
                                holder,
                            });
                        }
                    }
                }
                if form.contains('$') || form.contains('%') {
                    for caps in kv_re.captures_iter(form) {
                        let vn = caps
                            .get(1)
                            .or_else(|| caps.get(2))
                            .map(|m| m.as_str().to_ascii_lowercase())
                            .unwrap_or_default();
                        if data_vars.contains(&vn) && (allow_holder || key_names_match(form)) {
                            return Some(KeyHit {
                                word: form.to_string(),
                                path: None,
                                holder: true,
                            });
                        }
                        if let Some(vals) = var_map.get(&vn) {
                            let full_m = caps.get(0).map(|m| m.as_str()).unwrap_or("");
                            for val in vals {
                                let expanded = form.replacen(full_m, val, 1);
                                if let Some(holder) = check_word(&expanded, base_cwd, allow_holder) {
                                    return Some(KeyHit {
                                        word: form.to_string(),
                                        path: None,
                                        holder,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    for o in &p.opaque {
        let base_cwd = o.cwd.as_deref().or(fallback_base.as_deref());
        for word in command_words(&o.text) {
            if let Some(holder) = check_word(&word, base_cwd, true) {
                return Some(KeyHit {
                    word,
                    path: None,
                    holder,
                });
            }
            let parts: Vec<&str> = word.split_whitespace().collect();
            for part in parts {
                if part != word {
                    if let Some(holder) = check_word(part, base_cwd, true) {
                        return Some(KeyHit {
                            word: part.to_string(),
                            path: None,
                            holder,
                        });
                    }
                }
                if is_plain_word(part) {
                    continue;
                }
                for piece in part.split(|c: char| {
                    c.is_whitespace()
                        || matches!(
                            c,
                            '"' | '\'' | '`' | ';' | '&' | '|' | '(' | ')' | '<' | '>' | ',' | '+' | '=' | '[' | ']'
                        )
                }) {
                    if !piece.is_empty() && piece != part {
                        if let Some(holder) = check_word(piece, base_cwd, true) {
                            return Some(KeyHit {
                                word: piece.to_string(),
                                path: None,
                                holder,
                            });
                        }
                    }
                }
            }
        }
    }

    mounted()
}
