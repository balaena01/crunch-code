//! Cross-platform path resolution, glob pattern matching, and git repository identity checks.

use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;

pub const NUL: char = '\0';

pub fn slashes(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_bs = false;
    for ch in s.chars() {
        if ch == '\\' {
            if !prev_bs {
                out.push('/');
            }
            prev_bs = true;
        } else {
            prev_bs = false;
            out.push(ch);
        }
    }
    out
}

pub fn default_home_dir() -> String {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string())
}

pub fn is_win_platform(platform: Option<&str>) -> bool {
    match platform {
        Some(p) => p.eq_ignore_ascii_case("win32") || p.eq_ignore_ascii_case("windows"),
        None => cfg!(windows),
    }
}

pub fn has_var_text(s: &str) -> bool {
    if s.contains('$') {
        return true;
    }
    static PCT_RE: OnceLock<Regex> = OnceLock::new();
    let re = PCT_RE.get_or_init(|| Regex::new(r"%[^%\s]+%").expect("pct re"));
    re.is_match(s)
}

pub fn is_abs_str(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    if bytes[0] == b'/' || bytes[0] == b'\\' {
        return true;
    }
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\')
}

/// Lexically resolves a path using forward slashes, mirroring Node's `path.resolve` semantics
/// for both Windows (`C:/...`, UNC `//host/share/...`) and POSIX (`/...`) paths.
pub fn resolve_path_str(raw: &str, base: Option<&str>, is_win: bool) -> String {
    let norm_raw = raw.replace('\\', "/");
    let combined = if is_abs_str(&norm_raw) {
        if is_win && norm_raw.starts_with('/') && !norm_raw.starts_with("//") {
            // Root-relative path on Windows (`/foo`): inherit drive from base or cwd.
            let drive = base
                .and_then(|b| drive_prefix(&b.replace('\\', "/")))
                .or_else(|| {
                    std::env::current_dir()
                        .ok()
                        .and_then(|d| drive_prefix(&d.to_string_lossy().replace('\\', "/")))
                })
                .unwrap_or_else(|| "C:".to_string());
            format!("{drive}{norm_raw}")
        } else {
            norm_raw
        }
    } else if let Some(b) = base {
        let nb = b.replace('\\', "/");
        if nb.ends_with('/') {
            format!("{nb}{norm_raw}")
        } else {
            format!("{nb}/{norm_raw}")
        }
    } else {
        let cwd = std::env::current_dir()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| ".".to_string());
        if cwd.ends_with('/') {
            format!("{cwd}{norm_raw}")
        } else {
            format!("{cwd}/{norm_raw}")
        }
    };

    lexical_normalize(&combined, is_win)
}

fn drive_prefix(s: &str) -> Option<String> {
    let b = s.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        Some(format!("{}:", (b[0] as char).to_ascii_uppercase()))
    } else {
        None
    }
}

pub fn lexical_normalize(s: &str, is_win: bool) -> String {
    let norm = s.replace('\\', "/");
    let (prefix, rest) = if let Some(unc) = norm.strip_prefix("//") {
        let mut parts = unc.splitn(3, '/');
        let host = parts.next().unwrap_or("");
        let share = parts.next().unwrap_or("");
        let tail = parts.next().unwrap_or("");
        if !host.is_empty() && !share.is_empty() {
            (format!("//{host}/{share}/"), tail)
        } else {
            ("/".to_string(), unc)
        }
    } else if let Some(drv) = drive_prefix(&norm) {
        let after = norm[2..].trim_start_matches('/');
        (format!("{drv}/"), after)
    } else if let Some(after) = norm.strip_prefix('/') {
        ("/".to_string(), after)
    } else {
        (String::new(), norm.as_str())
    };

    let mut stack: Vec<&str> = Vec::new();
    for seg in rest.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            if let Some(&top) = stack.last() {
                if top != ".." {
                    stack.pop();
                    continue;
                }
            }
            if prefix.is_empty() {
                stack.push("..");
            }
        } else {
            stack.push(seg);
        }
    }

    let joined = format!("{prefix}{}", stack.join("/"));
    if is_win {
        joined.replace('/', "\\")
    } else {
        joined
    }
}

/// Computes path from `from` to `to` (mirrors `path.relative(from, to)`), returning forward-slash
/// segments. Returns `None` if on different Windows drives.
pub fn relative_fwd(from: &str, to: &str, is_win: bool) -> Option<String> {
    let a = resolve_path_str(from, None, is_win).replace('\\', "/");
    let b = resolve_path_str(to, None, is_win).replace('\\', "/");

    let da = drive_prefix(&a);
    let db = drive_prefix(&b);
    if is_win && da.as_deref().map(|x| x.to_ascii_lowercase()) != db.as_deref().map(|x| x.to_ascii_lowercase()) {
        return None;
    }

    let a_rest = da.as_ref().map(|_| &a[2..]).unwrap_or(&a);
    let b_rest = db.as_ref().map(|_| &b[2..]).unwrap_or(&b);
    let a_segs: Vec<&str> = a_rest.split('/').filter(|x| !x.is_empty()).collect();
    let b_segs: Vec<&str> = b_rest.split('/').filter(|x| !x.is_empty()).collect();

    let mut common = 0usize;
    while common < a_segs.len() && common < b_segs.len() {
        let eq = if is_win {
            a_segs[common].eq_ignore_ascii_case(b_segs[common])
        } else {
            a_segs[common] == b_segs[common]
        };
        if !eq {
            break;
        }
        common += 1;
    }

    let mut out: Vec<&str> = vec![".."; a_segs.len().saturating_sub(common)];
    for seg in &b_segs[common..] {
        out.push(seg);
    }
    Some(out.join("/"))
}

pub(crate) fn linked(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

pub fn norm_key(p: &str, is_win: bool) -> String {
    let s = resolve_path_str(p, None, is_win)
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_string();
    if is_win {
        s.to_ascii_lowercase()
    } else {
        s
    }
}

pub fn dir_within(child: &str, parent: &str, is_win: bool) -> bool {
    let a = norm_key(child, is_win);
    let b = norm_key(parent, is_win);
    a == b || a.starts_with(&format!("{b}/"))
}

pub fn path_dirname(p: &str, is_win: bool) -> String {
    let resolved = resolve_path_str(p, None, is_win).replace('\\', "/");
    let trimmed = resolved.trim_end_matches('/');
    if let Some(idx) = trimmed.rfind('/') {
        let head = &trimmed[..idx];
        if head.is_empty() {
            return if is_win { "\\".to_string() } else { "/".to_string() };
        }
        if head.len() == 2 && head.as_bytes()[1] == b':' {
            return if is_win {
                format!("{head}\\")
            } else {
                format!("{head}/")
            };
        }
        if is_win {
            head.replace('/', "\\")
        } else {
            head.to_string()
        }
    } else {
        resolved
    }
}

pub fn path_basename(p: &str) -> String {
    let trimmed = p.replace('\\', "/");
    let trimmed = trimmed.trim_end_matches('/');
    trimmed.rsplit('/').next().unwrap_or("").to_string()
}

/// Resolves a shell path word to an absolute path, or `None` if dynamic/unplaceable.
/// Mirrors `server/prohibit-match.js:placeWord`.
pub fn place_word(word: &str, cwd: Option<&str>, home_dir: &str, is_win: bool) -> Option<String> {
    let mut s: String = word.chars().filter(|&c| c != NUL).collect();
    if s.is_empty() || has_var_text(&s) || s == "-" {
        return None;
    }
    // Git Bash writes C:\Users\... as /c/Users/... on Windows.
    if is_win {
        let bytes = s.as_bytes();
        if bytes.len() >= 2
            && bytes[0] == b'/'
            && bytes[1].is_ascii_alphabetic()
            && (bytes.len() == 2 || bytes[2] == b'/')
        {
            let drive = bytes[1] as char;
            let rest = &s[2..];
            s = if rest.is_empty() {
                format!("{drive}:/")
            } else {
                format!("{drive}:{rest}")
            };
        }
    }
    if s == "~" || s.starts_with("~/") || s.starts_with("~\\") {
        let tail = s[1..].trim_start_matches(['/', '\\']);
        let hb = home_dir.replace('\\', "/");
        s = if tail.is_empty() {
            hb
        } else if hb.ends_with('/') {
            format!("{hb}{tail}")
        } else {
            format!("{hb}/{tail}")
        };
    }
    s = slashes(&s);
    if is_abs_str(&s) {
        return Some(resolve_path_str(&s, None, is_win));
    }
    cwd.map(|c| resolve_path_str(&s, Some(c), is_win))
}

pub fn glob_to_regex(pat: &str, case_insensitive: bool) -> Option<Regex> {
    let mut re = String::with_capacity(pat.len() * 2 + 8);
    if case_insensitive {
        re.push_str("(?i)");
    }
    re.push('^');
    for ch in pat.chars() {
        match ch {
            '*' => re.push_str(".*"),
            '?' => re.push('.'),
            '.' | '+' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\' => {
                re.push('\\');
                re.push(ch);
            }
            _ => re.push(ch),
        }
    }
    re.push('$');
    Regex::new(&re).ok()
}

pub fn path_pattern_regex(pat: &str) -> Option<Regex> {
    let chars: Vec<char> = pat.chars().collect();
    let mut re = String::with_capacity(pat.len() * 2 + 16);
    re.push_str("(?i)^");
    let mut k = 0usize;
    while k < chars.len() {
        let ch = chars[k];
        if ch == '*' && k + 1 < chars.len() && chars[k + 1] == '*' {
            if k + 2 < chars.len() && chars[k + 2] == '/' {
                re.push_str("(?:.*/)?");
                k += 3;
                continue;
            }
            re.push_str(".*");
            k += 2;
            continue;
        }
        match ch {
            '*' => re.push_str("[^/]*"),
            '?' => re.push_str("[^/]"),
            '.' | '+' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\' => {
                re.push('\\');
                re.push(ch);
            }
            _ => re.push(ch),
        }
        k += 1;
    }
    re.push_str("(?:/.*)?$");
    Regex::new(&re).ok()
}

fn is_abs_pattern(pat: &str) -> bool {
    let b = pat.as_bytes();
    pat.starts_with('/')
        || pat.starts_with("~/")
        || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'/')
}

/// Mirrors `server/prohibit-match.js:pathMatches`.
pub fn path_matches(
    pattern: &str,
    abs: Option<&str>,
    root: Option<&str>,
    rel: Option<&str>,
    home_dir: &str,
    is_win: bool,
) -> bool {
    let mut pat = slashes(pattern.trim());
    if let Some(stripped) = pat.strip_prefix("./") {
        pat = stripped.to_string();
    }
    if pat.is_empty() {
        return false;
    }
    if let Some(after_tilde) = pat.strip_prefix("~/") {
        let hb = slashes(home_dir);
        pat = if hb.ends_with('/') {
            format!("{hb}{after_tilde}")
        } else {
            format!("{hb}/{after_tilde}")
        };
    }
    let trimmed = pat.trim_end_matches('/');
    let name_only = !trimmed.contains('/');
    let Some(re) = path_pattern_regex(trimmed) else {
        return false;
    };

    if let Some(a_raw) = abs {
        let a = slashes(&resolve_path_str(a_raw, None, is_win));
        if is_abs_pattern(&pat) {
            return re.is_match(&a);
        }
        let inside = root.and_then(|r| relative_fwd(r, a_raw, is_win));
        let within = inside.as_deref().is_some_and(|ins| {
            !ins.is_empty() && !ins.starts_with("../") && ins != ".." && !is_abs_str(ins)
        });
        if name_only {
            if within {
                if let Some(ins) = inside.as_deref() {
                    return ins.split('/').any(|seg| re.is_match(seg));
                }
            }
            let base = a.rsplit('/').next().unwrap_or("");
            return re.is_match(base);
        }
        return within && inside.as_deref().is_some_and(|ins| re.is_match(ins));
    }

    if let Some(r_raw) = rel {
        let mut r = slashes(r_raw);
        while r.starts_with("./") || r.starts_with("../") {
            if let Some(x) = r.strip_prefix("./") {
                r = x.to_string();
            } else if let Some(x) = r.strip_prefix("../") {
                r = x.to_string();
            }
        }
        if name_only {
            return r.split('/').any(|seg| re.is_match(seg));
        }
        if is_abs_pattern(&pat) {
            return false;
        }
        return re.is_match(&r);
    }

    false
}

pub fn anchor_of(pattern: &str) -> Option<String> {
    let mut pat = slashes(pattern.trim());
    if let Some(s) = pat.strip_prefix("./") {
        pat = s.to_string();
    }
    while let Some(s) = pat.strip_prefix("**/") {
        pat = s.to_string();
    }
    let lit = pat.split(['*', '?']).next().unwrap_or("");
    if lit.len() >= 3 {
        Some(lit.to_ascii_lowercase())
    } else {
        None
    }
}

pub fn text_has_anchor(text: &str, anchor: &str, whole: bool) -> bool {
    let t = slashes(text).to_ascii_lowercase();
    let bytes = t.as_bytes();
    let mut from = 0usize;
    while let Some(pos) = t[from..].find(anchor) {
        let at = from + pos;
        let end = at + anchor.len();
        if !whole || end >= bytes.len() {
            return true;
        }
        let next = bytes[end];
        let is_word = next.is_ascii_alphanumeric() || next == b'_' || next == b'.' || next == b'-';
        if !is_word {
            return true;
        }
        from = at + 1;
    }
    false
}

pub fn common_dir_of(git_dir: &str, is_win: bool) -> String {
    let cd_path = Path::new(git_dir).join("commondir");
    if let Ok(content) = fs::read_to_string(&cd_path) {
        let trimmed = content.trim();
        if !trimmed.is_empty() {
            return norm_key(&resolve_path_str(trimmed, Some(git_dir), is_win), is_win);
        }
    }
    norm_key(git_dir, is_win)
}

pub fn repo_of(dir: &str, is_win: bool) -> Option<String> {
    let mut cur = PathBuf::from(resolve_path_str(dir, None, is_win));
    for _ in 0..64 {
        let dot = cur.join(".git");
        if let Ok(meta) = fs::metadata(&dot) {
            if meta.is_dir() {
                return Some(common_dir_of(&dot.to_string_lossy(), is_win));
            }
            if meta.is_file() {
                if let Ok(text) = fs::read_to_string(&dot) {
                    static GITDIR_RE: OnceLock<Regex> = OnceLock::new();
                    let re = GITDIR_RE.get_or_init(|| Regex::new(r"gitdir:\s*(.+)").expect("gitdir re"));
                    if let Some(caps) = re.captures(&text) {
                        let target = caps[1].trim();
                        let resolved = resolve_path_str(target, Some(&cur.to_string_lossy()), is_win);
                        return Some(common_dir_of(&resolved, is_win));
                    }
                }
            }
        }
        let parent = cur.parent()?;
        if parent == cur {
            return None;
        }
        cur = parent.to_path_buf();
    }
    None
}

pub fn url_key(u: &str) -> String {
    let s = u.trim().to_ascii_lowercase();
    let s = s.trim_end_matches('/');
    s.strip_suffix(".git").unwrap_or(s).to_string()
}

pub fn remotes_of(git_dir: &str) -> Vec<String> {
    let cfg = Path::new(git_dir).join("config");
    let Ok(text) = fs::read_to_string(&cfg) else {
        return Vec::new();
    };
    static URL_RE: OnceLock<Regex> = OnceLock::new();
    let re = URL_RE.get_or_init(|| Regex::new(r"(?m)^\s*url\s*=\s*(.+?)\s*$").expect("url re"));
    re.captures_iter(&text)
        .map(|c| c[1].to_string())
        .collect()
}

pub fn shown_path(abs: &str, root: Option<&str>, is_win: bool) -> String {
    if let Some(r) = root {
        if let Some(rel) = relative_fwd(r, abs, is_win) {
            if !rel.is_empty() && !rel.starts_with("../") && rel != ".." && !is_abs_str(&rel) {
                return rel;
            }
        }
    }
    slashes(abs)
}

pub fn real_or_lexical(p: &str, is_win: bool) -> String {
    let lex = resolve_path_str(p, None, is_win);
    if let Ok(canon) = fs::canonicalize(&lex) {
        let s = canon.to_string_lossy().into_owned();
        if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{unc}");
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
        return s;
    }
    lex
}

/// Follow links in the existing part of a path, including for a new output.
pub fn real_through_parent(abs: &str, is_win: bool) -> Option<String> {
    let target = Path::new(abs);
    let mut parent = target;
    while !parent.exists() {
        parent = parent.parent()?;
    }
    let real = real_or_lexical(&parent.to_string_lossy(), is_win);
    let resolved = Path::new(&real).join(target.strip_prefix(parent).ok()?);
    Some(resolved.to_string_lossy().into_owned())
}

/// Checks if a remote/target string is a remote URL (`https://...`, `git@host:path`).
pub fn is_remote_url(u: &str) -> bool {
    static PROTO_RE: OnceLock<Regex> = OnceLock::new();
    static SCP_RE: OnceLock<Regex> = OnceLock::new();
    let proto = PROTO_RE.get_or_init(|| Regex::new(r"(?i)^[a-z][\w+.-]*://").expect("proto re"));
    let scp = SCP_RE.get_or_init(|| Regex::new(r"^[\w.-]+@[^:/]+:").expect("scp re"));
    proto.is_match(u) || scp.is_match(u)
}

pub fn dedup_strings(list: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(list.len());
    for item in list {
        if seen.insert(item.clone()) {
            out.push(item);
        }
    }
    out
}

/// Helper to keep `std::path::Component` referenced only when needed.
#[allow(dead_code)]
fn _path_has_prefix(p: &Path) -> bool {
    matches!(p.components().next(), Some(Component::Prefix(_)))
}
