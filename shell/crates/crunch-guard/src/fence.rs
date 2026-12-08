//! Skill-session write fence (`server/fence.js`).

use std::sync::OnceLock;

use regex::Regex;

use crate::matcher::code_writes;
use crate::paths::{dedup_strings, dir_within, place_word, resolve_path_str, NUL};
use crate::types::{FenceResult, ParsedCommand};
use crate::write_cmds::{unit_write_targets, WriteTargetOpts};

fn extract_quoted_path_strings(code: &str) -> Vec<String> {
    static PATHISH: OnceLock<Regex> = OnceLock::new();
    let pathish = PATHISH
        .get_or_init(|| Regex::new(r"[\\/]|^\.{0,2}[\w.-]*\.[A-Za-z0-9]{1,8}$").expect("pathish"));

    let chars: Vec<char> = code.chars().collect();
    let n = chars.len();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < n {
        let q = chars[i];
        if q == '\'' || q == '"' || q == '`' {
            i += 1;
            let mut val = String::new();
            let mut closed = false;
            let mut count = 0usize;
            while i < n && chars[i] != '\n' {
                if chars[i] == q {
                    closed = true;
                    i += 1;
                    break;
                }
                if chars[i] == '\\' && i + 1 < n {
                    val.push(chars[i]);
                    val.push(chars[i + 1]);
                    i += 2;
                    count += 2;
                } else {
                    val.push(chars[i]);
                    i += 1;
                    count += 1;
                }
                if count > 400 {
                    break;
                }
            }
            if closed && !val.is_empty() && count <= 400 && pathish.is_match(&val) {
                out.push(val);
            }
        } else {
            i += 1;
        }
    }
    out
}

pub fn fence_writes(
    parsed: &ParsedCommand,
    cwd: Option<&str>,
    dirs: &[String],
    home_dir: &str,
    is_win: bool,
) -> Option<FenceResult> {
    if dirs.is_empty() {
        return None;
    }
    let mut out: Vec<String> = Vec::new();
    let mut why: Option<&'static str> = None;
    let mut unknown = false;

    let mut note = |w: &'static str| {
        if why.is_none() || why == Some("unknown") {
            why = Some(w);
        }
    };

    let inside = |p: &str| dirs.iter().any(|d| dir_within(p, d, is_win));

    let mut target = |text: &str, from: Option<&str>, kind: &'static str, unk: &mut bool| {
        let abs = if text.contains(NUL) {
            None
        } else {
            place_word(text, from, home_dir, is_win)
        };
        let Some(abs_path) = abs else {
            *unk = true;
            return;
        };
        if !inside(&abs_path) {
            out.push(abs_path);
            note(kind);
        }
    };

    for u in &parsed.units {
        if u.assign {
            continue;
        }
        let res = unit_write_targets(
            u,
            WriteTargetOpts {
                include_git: true,
                include_packages: true,
                include_generic_out: false,
            },
            |w, c| place_word(w, c, home_dir, is_win),
        );
        if res.fed {
            unknown = true;
        }
        for t in res.targets {
            let from = match &t.from {
                Some(opt) => opt.as_deref(),
                None => u.cwd.as_deref(),
            };
            target(&t.word.text, from, t.kind, &mut unknown);
        }
    }

    let fallback_cwd = cwd.map(|c| resolve_path_str(c, None, is_win));
    for o in &parsed.opaque {
        if !o.code || !code_writes(&o.text) {
            continue;
        }
        let from = o.cwd.as_deref().or(fallback_cwd.as_deref());
        let found = extract_quoted_path_strings(&o.text);
        if found.is_empty() {
            unknown = true;
            continue;
        }
        for p in found {
            target(&p, from, "code", &mut unknown);
        }
    }

    if out.is_empty() && !unknown {
        return None;
    }
    let paths = dedup_strings(out);
    let final_why = if !paths.is_empty() {
        why.unwrap_or("writes")
    } else {
        "unknown"
    };
    Some(FenceResult {
        paths,
        why: final_why.to_string(),
    })
}
