//! Prove a relative path from literal POSIX loop bindings before falling back
//! to the data-directory name heuristic. Never execute or evaluate shell text.

use std::collections::HashMap;
use std::path::Path;

use crate::parser::{is_cd, is_popd};
use crate::paths::{is_abs_str, linked, norm_key, real_or_lexical};
use crate::types::{Assign, ParsedCommand};

type Bindings<'a> = HashMap<&'a str, Vec<&'a str>>;

fn unquote(raw: &str) -> &str {
    raw.strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .or_else(|| raw.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
        .unwrap_or(raw)
}

fn literal(path: &str) -> bool {
    path.split('/').all(|part| {
        part == "."
            || !part.is_empty()
                && !part.ends_with('.')
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
    })
}

// The parser flattens control flow. Only use complete lists from leading,
// nested loops whose bodies end together. Check the raw words against the
// assignments so a substitution or an extra assignment cannot look literal.
pub(super) fn bindings<'a>(src: &'a str, parsed: &ParsedCommand) -> Option<Bindings<'a>> {
    if !parsed.opaque.is_empty()
        || !parsed.funcs.is_empty()
        || parsed.units.iter().any(|u| {
            u.assign
                || !u.via.is_empty()
                || u.first.contains('$')
                || is_cd(&u.prog)
                || is_popd(&u.prog)
        })
    {
        return None;
    }
    let mut steps = src
        .split([';', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut vars = HashMap::new();
    let mut posix = parsed.assigns.iter().filter(|a| a.dialect == "posix");
    let mut cmd = parsed
        .assigns
        .iter()
        .filter(|a| a.dialect == "cmd")
        .peekable();
    let both = cmd.peek().is_some();
    let mut step = steps.next()?;
    loop {
        let mut words = step.split_ascii_whitespace();
        if !vars.is_empty() {
            if words.next()? != "do" {
                return None;
            }
            if words.clone().next().is_none() {
                step = steps.next()?;
                words = step.split_ascii_whitespace();
            }
        }
        if words.next()? != "for" {
            break;
        }
        let name = words.next()?;
        if words.next()? != "in" || steps.next_back()? != "done" {
            return None;
        }
        let mut values = Vec::new();
        for raw in words {
            let value = unquote(raw);
            let agrees = |a: &Assign| {
                let [Some(v)] = a.vals.as_slice() else {
                    return false;
                };
                // Auto mode also parses as CMD, which keeps single quotes.
                let text = if a.dialect == "cmd" {
                    unquote(&v.text)
                } else {
                    &v.text
                };
                a.src == step && a.names == [name] && v.text == v.alt && text == value
            };
            if !literal(value) || !agrees(posix.next()?) || (both && !agrees(cmd.next()?)) {
                return None;
            }
            values.push(value);
        }
        if values.is_empty() || vars.insert(name, values).is_some() {
            return None;
        }
        step = steps.next()?;
    }
    // A piped read can update the current shell. Only discount a single
    // literal destination that cannot replace a loop binding. Indexed and
    // implicit destinations may not have an assignment in the parser output.
    let mut independent = Vec::new();
    for unit in parsed.units.iter().filter(|u| u.prog == "read" && u.piped) {
        let target = match unit.args.as_slice() {
            [flag, word] if flag.text == "-r" && flag.alt == "-r" => word,
            [word] if !word.text.starts_with('-') => word,
            _ => return None,
        };
        let raw = target.text.as_str();
        let name = raw.strip_suffix(']').and_then(|s| s.split_once('['))
            .filter(|(_, i)| !i.is_empty() && i.bytes().all(|c| c.is_ascii_digit()))
            .map_or(raw, |(name, _)| name);
        if raw != target.alt || name.is_empty() || vars.contains_key(name)
            || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
        {
            return None;
        }
        independent.push((name, unit.src.as_str()));
    }
    // A bare name can be an output variable, not a pathname.
    if vars.is_empty()
        || posix.any(|a| {
            !matches!(a.vals.as_slice(), [None]) || !independent.iter().any(|&(name, src)| {
                a.names == [name] && a.src.rsplit(" | ").next() == Some(src)
            })
        })
        || cmd.next().is_some()
        || steps.any(|line| line.split_ascii_whitespace().any(|s| s == "done"))
        || parsed
            .units
            .iter()
            .flat_map(|u| &u.args)
            .any(|w| vars.contains_key(w.alt.as_str()) || vars.contains_key(w.text.as_str()))
    {
        return None;
    }
    Some(vars)
}

// Only the explicitly supplied session directory qualifies. Require the
// configured exception and an existing, link-free directory chain.
pub(super) fn scratch_parent(
    base: &str,
    scratch: &str,
    exceptions: &[String],
    win: bool,
) -> Option<String> {
    let key = norm_key(base, win);
    // Reject aliases and lexical cleanup (especially link/.. in the raw cwd).
    let exact = |p: &str| {
        let supplied = if win { p.replace('\\', "/") } else { p.to_owned() };
        let supplied = supplied.trim_end_matches('/');
        is_abs_str(p) && (supplied == key || win && supplied.eq_ignore_ascii_case(&key))
    };
    if !exact(base) || !exact(scratch) {
        return None;
    }
    let (parent, session) = key.rsplit_once('/')?;
    let root = parent.strip_suffix("/scratch")?;
    if session == "."
        || !literal(session)
        || !exceptions.iter().any(|p| norm_key(p, win) == parent)
        || !Path::new(base).ancestors().all(|p| {
            p.symlink_metadata().is_ok_and(|m| m.is_dir() && !linked(&m))
        })
    {
        return None;
    }
    Some(root.to_owned())
}

// Any link, unresolved filesystem error, or protected candidate keeps the
// original warning. A missing literal suffix cannot contain an existing link.
fn ordinary_path(base: &str, path: &str, abs: &str, names: &[String], win: bool) -> bool {
    let mut current = Path::new(base).to_owned();
    let mut missing = false;
    for part in path.split('/') {
        current.push(part);
        // Retain the warning for key-shaped relative suffixes even when
        // the caller has supplied a different working directory.
        if names.iter().any(|n| part.eq_ignore_ascii_case(n)) {
            let root = [norm_key(current.to_string_lossy().as_ref(), win).to_lowercase()];
            let candidate = norm_key(abs, win).to_lowercase();
            if super::key_shape_in(&root, &candidate, win).is_some()
                || super::holds_keys_in(&root, &candidate, win)
            {
                return false;
            }
        }
        if missing {
            continue;
        }
        match current.symlink_metadata() {
            Ok(meta) if linked(&meta) => return false,
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => missing = true,
            Err(_) => return false,
        }
    }
    true
}

pub(super) fn safe(
    form: &str,
    vars: &Bindings<'_>,
    base: &str,
    roots: (&[String], &[String]),
    scratch_parent: Option<&str>,
    names: &[String],
    win: bool,
) -> bool {
    // Bound both memory and filesystem work for nested lists.
    const LIMIT: usize = 64;
    if !is_abs_str(base)
        || roots.0.len() != roots.1.len()
        || super::home_words_match(form)
        || norm_key(base, win) != norm_key(&real_or_lexical(base, win), win)
    {
        return false;
    }
    let mut paths = vec![String::new()];
    for part in form.split('/') {
        let single = [part];
        let choices = if let Some(var) = part.strip_prefix('$') {
            let name = var
                .strip_prefix('{')
                .and_then(|s| s.strip_suffix('}'))
                .unwrap_or(var);
            let Some(list) = vars.get(name) else {
                return false;
            };
            list.as_slice()
        } else if literal(part) {
            &single
        } else {
            return false;
        };
        if paths.len() > LIMIT / choices.len() {
            return false;
        }
        let mut next = Vec::new();
        for prefix in paths {
            for choice in choices {
                if prefix.len() + choice.len() > 4096 {
                    return false;
                }
                next.push(if prefix.is_empty() {
                    choice.to_string()
                } else {
                    format!("{prefix}/{choice}")
                });
            }
        }
        paths = next;
    }
    paths.iter().all(|path| {
        let abs = format!("{base}/{path}");
        // Keep native path resolution, but never assume case-sensitive storage.
        let candidate = norm_key(&abs, win).to_lowercase();
        !roots.0.iter().zip(roots.1).any(|(root, real)| {
            let keys = [norm_key(root, win), norm_key(real, win)];
            if keys.iter().all(|k| Some(k.as_str()) == scratch_parent) {
                return false;
            }
            keys.iter().any(|key| {
                let folded = key.to_lowercase();
                candidate == folded || candidate.starts_with(&format!("{folded}/"))
            })
        }) && ordinary_path(base, path, &abs, names, win)
    })
}
