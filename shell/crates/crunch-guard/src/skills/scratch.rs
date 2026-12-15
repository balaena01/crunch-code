//! Separate a proven session directory creation from independent skill reads.
use super::GuardCtx;
use crate::paths::{is_abs_str, linked, norm_key};
use regex::Regex;
use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

fn session_child(ctx: &GuardCtx<'_>, child: &str) -> bool {
    let Some(root) = ctx.vars.get("CRUNCH_SCRATCH") else {
        return false;
    };
    let win = ctx.cfg.is_win;
    let base = Path::new(root);
    let expected = format!("{}/scratch", norm_key(&ctx.cfg.data_dir, win));
    if !is_abs_str(root)
        || !base.parent().is_some_and(|p| norm_key(&p.to_string_lossy(), win) == expected)
        || root.split(['/', '\\']).any(|p| matches!(p, "." | ".."))
        || !base.ancestors().all(|p| {
            p.symlink_metadata().is_ok_and(|m| m.is_dir() && !linked(&m))
        })
    {
        return false;
    }
    let mut target = base.to_owned();
    for part in child.split(['/', '\\']) {
        if part.is_empty() || part.ends_with('.') {
            return false;
        }
        target.push(part);
        match target.symlink_metadata() {
            Ok(m) if m.is_dir() && !linked(&m) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            _ => return false,
        }
    }
    !ctx.cfg.writes_home(&target.to_string_lossy())
}

// Prove the entire PowerShell body, not individual matching lines in an
// unknown program. Only single bindings preceding the write are eligible.
pub(super) fn only_directory_creation(text: &str, ctx: &GuardCtx<'_>) -> bool {
    if !text.is_ascii() || !text.to_ascii_lowercase().contains("::createdirectory") {
        return false;
    }
    if text != ctx.command {
        let mut outer = ctx.parsed.units.iter().filter(|u| u.via.is_empty());
        let Some(u) = outer.next() else { return false };
        let [opt, body] = u.args.as_slice() else { return false };
        if outer.next().is_some()
            || !matches!(u.prog.as_str(), "pwsh" | "powershell")
            || !opt.text.eq_ignore_ascii_case("-command")
            || body.text != text
            || !body.subs.is_empty()
        {
            return false;
        }
    }
    static BIND: OnceLock<Regex> = OnceLock::new();
    static CREATE: OnceLock<Regex> = OnceLock::new();
    let bind = BIND.get_or_init(|| Regex::new(
        r#"(?i)^\$([a-z_]\w*)\s*=\s*Join-Path\s+\$(HOME|env:CRUNCH_SCRATCH)\s+(?:'([\w./\\-]+)'|"([\w./\\-]+)")$"#
    ).unwrap());
    let create = CREATE.get_or_init(|| Regex::new(
        r"(?i)^\[(?:System\.)?IO\.Directory\]::CreateDirectory\(\s*\$(\w+)\s*\)(?:\s*\|\s*Out-Null)?$"
    ).unwrap());
    let mut bindings = HashMap::new();
    let mut created = false;
    let mut read = false;
    for line in text.split([';', '\n']).map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(m) = bind.captures(line) {
            let name = m[1].to_ascii_lowercase();
            let child = m.get(3).or_else(|| m.get(4)).unwrap().as_str();
            if created || name == "home" || child.contains("..")
                || bindings.insert(name, (m[2].eq_ignore_ascii_case("home"), child)).is_some()
            {
                return false;
            }
        } else if let Some(m) = create.captures(line) {
            let Some((false, child)) = bindings.get(&m[1].to_ascii_lowercase()) else {
                return false;
            };
            if created || !session_child(ctx, child) {
                return false;
            }
            created = true;
        } else {
            // No output arguments, substitutions, redirections or unknown runners.
            let words: Vec<_> = line.split_ascii_whitespace().collect();
            let input = match words.as_slice() {
                ["node", "--check", file] if file.bytes().all(|b| b.is_ascii_alphanumeric()
                    || b"._/-".contains(&b)) => continue,
                ["node", input] | ["node", input, "--css-only"] => input,
                ["node", input, "--scratch", dir] if dir.eq_ignore_ascii_case("$env:CRUNCH_SCRATCH") => input,
                [cmd, input] if cmd.eq_ignore_ascii_case("Get-Content") => input,
                _ => return false,
            };
            let Some(name) = input.strip_prefix('$') else { return false };
            if !created || !matches!(bindings.get(&name.to_ascii_lowercase()), Some((true, _))) {
                return false;
            }
            read = true;
        }
    }
    created && read
}
