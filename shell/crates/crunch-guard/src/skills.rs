//! Home-skills write guard (`server/skills/guard.js`).

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;

use crate::matcher::{
    code_writes, command_writes_from_parsed, inline_paths, inline_transfer_code, joined_path,
    powershell_paths, ps_file_call, replace_var_in_form, CommandWrites, VarProg, VarWord, WordEntry,
};
use crate::parser::parse_command;
use crate::paths::{
    dir_within, is_abs_str, norm_key, path_basename, path_dirname, place_word, real_or_lexical,
    real_through_parent, resolve_path_str, slashes, NUL,
};
use crate::types::{Assign, AssignVal, Operation, ParsedCommand, SkillsHit};
use crate::write_cmds::looks_like_powershell;

mod scratch;

#[derive(Clone)]
pub struct SkillsConfig {
    pub data_dir: String,
    pub skills_dir: String,
    pub links_root: String,
    pub home_dir: String,
    pub is_win: bool,
}

impl SkillsConfig {
    fn data_name(&self) -> String {
        path_basename(&self.data_dir).to_ascii_lowercase()
    }

    fn roots(&self) -> [String; 2] {
        [
            norm_key(&self.skills_dir, self.is_win),
            norm_key(&self.links_root, self.is_win),
        ]
    }

    fn inside_home(&self, abs: &str) -> bool {
        let a = norm_key(abs, self.is_win);
        self.roots()
            .iter()
            .any(|r| a == *r || a.starts_with(&format!("{r}/")))
    }

    fn in_scratch(&self, abs: &str) -> bool {
        dir_within(abs, &format!("{}/scratch", self.data_dir), self.is_win)
    }

    fn writes_home(&self, abs: &str) -> bool {
        self.inside_home(abs) || (self.in_scratch(abs) && self.linked_home(abs).is_some())
    }

    fn linked_home(&self, abs: &str) -> Option<String> {
        if !dir_within(abs, &self.data_dir, self.is_win) {
            return None;
        }
        // Follow the data root even before the skills folder has been created.
        let roots = [&self.skills_dir, &self.links_root]
            .map(|r| (r, real_through_parent(r, self.is_win).unwrap_or_else(|| r.clone())));
        // A second link inside skill-links can lead back out to a repo skill.
        for p in std::path::Path::new(abs).ancestors() {
            let p = p.to_string_lossy();
            if norm_key(&p, self.is_win) == norm_key(&self.data_dir, self.is_win) {
                break;
            }
            let Some(real) = real_through_parent(&p, self.is_win) else { break };
            if let Some((dir, _)) = roots.iter().find(|(_, r)| dir_within(&real, r, self.is_win)) {
                return Some((*dir).clone());
            }
            if norm_key(&real, self.is_win) == norm_key(&p, self.is_win) {
                break;
            }
        }
        None
    }

    // A shell can follow a scratch link before ".." removes it in place_word.
    fn linked_parent(&self, text: &str, cwd: Option<&str>) -> Option<String> {
        if !text.contains("..") {
            return None;
        }
        let target = crate::matcher::scratch_parent_target(text, cwd, &self.data_dir, &self.home_dir, self.is_win);
        if let Some(dir) = target {
            if self.inside_home(&dir) {
                return Some(dir);
            }
            if let Some(linked) = self.linked_home(&dir) {
                return Some(linked);
            }
        }
        let parts: Vec<_> = text.split(['/', '\\']).collect();
        for (i, part) in parts.iter().enumerate() {
            if *part != ".." {
                continue;
            }
            let prefix = if i == 0 { ".".to_string() } else { parts[..i].join("/") };
            if let Some(dir) = place_word(&prefix, cwd, &self.home_dir, self.is_win) {
                if self.in_scratch(&dir) && self.writes_home(&dir) {
                    return Some(dir);
                }
            }
        }
        None
    }

    // Check the known directory even if the output filename is dynamic.
    fn scratch_target(&self, text: &str, cwd: Option<&str>) -> bool {
        let fixed = match text.find(['$', '%', '`']) {
            Some(i) => &text[..text[..i].rfind(['/', '\\']).map_or(0, |j| j + 1)],
            None => text,
        };
        let fixed = if fixed.is_empty() { "." } else { fixed };
        if self.linked_parent(fixed, cwd).is_some() {
            return true;
        }
        let Some(abs) = place_word(fixed, cwd, &self.home_dir, self.is_win) else { return false };
        if self.in_scratch(&abs) {
            return self.writes_home(&abs);
        }
        // A joined path or a preceding "cd link/.." can leave scratch.
        self.inside_home(&abs) || (cwd.is_some_and(|c| dir_within(c, &self.data_dir, self.is_win))
            && self.linked_home(&abs).is_some())
    }

    fn names_home(&self, text: &str) -> bool {
        static SEPS: OnceLock<Regex> = OnceLock::new();
        let t = SEPS.get_or_init(|| Regex::new(r"[\\/]+").unwrap()).replace_all(text, "/");
        let low = if self.is_win {
            t.to_ascii_lowercase()
        } else {
            t.to_string()
        };
        for r in self.roots() {
            if matches_with_end(&low, &r) {
                return true;
            }
        }
        let low_all = t.to_ascii_lowercase();
        let nm = self.data_name();
        matches_with_end(&low_all, &format!("{nm}/skills"))
            || matches_with_end(&low_all, &format!("{nm}/skill-links"))
    }

    fn names_data(&self, text: &str) -> bool {
        let t = text.replace('\\', "/");
        let low = if self.is_win {
            t.to_ascii_lowercase()
        } else {
            t.clone()
        };
        let data = norm_key(&self.data_dir, self.is_win);
        let mut forms = vec![data.clone()];
        let b = data.as_bytes();
        if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
            let drv = (b[0] as char).to_ascii_lowercase();
            forms.push(format!("/{drv}{}", &data[2..]));
        }
        let has_full = forms.iter().any(|r| matches_with_end(&low, r));
        let low_all = t.to_ascii_lowercase();
        let nm = self.data_name();
        let has_name = find_data_name_mentions(&low_all, &nm).next().is_some();
        if !has_full && !has_name {
            return false;
        }
        if has_dotdot(&t) {
            return true;
        }
        let mut saw = false;
        for end_idx in find_data_name_mentions(&low_all, &nm) {
            saw = true;
            let after = &low_all[end_idx..];
            let sub = extract_following_segment(after);
            match sub {
                Some("scratch" | "worktrees" | "gamemaster" | "partners") => {}
                _ => return true,
            }
        }
        !saw
    }

    fn deep_absolute(&self, text: &str) -> bool {
        let t = text.replace('\\', "/");
        let b = t.as_bytes();
        let root_len = if self.is_win {
            if b.len() >= 3
                && b[2] == b'/'
                && ((b[0].is_ascii_alphabetic() && b[1] == b':')
                    || (b[0] == b'/' && b[1].is_ascii_alphabetic()))
            {
                3
            } else {
                return false;
            }
        } else if t.starts_with('/') {
            1
        } else {
            return false;
        };
        let needle = format!("/{}/", self.data_name());
        match t.to_ascii_lowercase().find(&needle) {
            None => true,
            Some(at) => at + 1 > root_len,
        }
    }

    fn home_base(&self, text: &str) -> bool {
        let t = text.replace('\\', "/");
        if home_words_re().is_match(&t) {
            return true;
        }
        // Check `~` with boundary
        if tilde_home_match(&t) {
            return true;
        }
        let low = t.to_ascii_lowercase();
        let parent = path_dirname(&self.data_dir, self.is_win)
            .replace('\\', "/")
            .to_ascii_lowercase();
        let mut forms = vec![parent.clone()];
        let pb = parent.as_bytes();
        if pb.len() >= 2 && pb[0].is_ascii_alphabetic() && pb[1] == b':' {
            let drv = (pb[0] as char).to_ascii_lowercase();
            forms.push(format!("/{drv}{}", &parent[2..]));
        }
        for p in forms {
            if p.is_empty() {
                continue;
            }
            let mut from = 0usize;
            while let Some(pos) = low[from..].find(&p) {
                let at = from + pos;
                let after = &low[at + p.len()..];
                let after = after.strip_prefix('/').unwrap_or(after);
                let next = after.chars().next();
                if next.is_none()
                    || next.is_some_and(|c| {
                        c.is_whitespace()
                            || matches!(c, '"' | '\'' | ';' | '|' | '&' | ')' | ',' | '$' | '%')
                    })
                {
                    return true;
                }
                from = at + 1;
            }
        }
        false
    }
}

fn is_end_boundary(ch: Option<char>) -> bool {
    match ch {
        None => true,
        Some(c) => {
            c.is_whitespace()
                || matches!(
                    c,
                    '/' | '"' | '\'' | ';' | '|' | '&' | ')' | ',' | '*' | '?' | '`' | '$' | '}'
                )
        }
    }
}

fn matches_with_end(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut from = 0usize;
    while let Some(pos) = haystack[from..].find(needle) {
        let at = from + pos;
        let next = haystack[at + needle.len()..].chars().next();
        if is_end_boundary(next) {
            return true;
        }
        from = at + 1;
    }
    false
}

fn find_data_name_mentions<'a>(low: &'a str, name: &'a str) -> impl Iterator<Item = usize> + 'a {
    let mut hits = Vec::new();
    if !name.is_empty() {
        let mut from = 0usize;
        while let Some(pos) = low[from..].find(name) {
            let at = from + pos;
            let prev_ok = if at == 0 {
                true
            } else {
                low[..at].chars().next_back().is_some_and(|c| {
                    c.is_whitespace()
                        || matches!(c, '"' | '\'' | '=' | '(' | ':' | '/' | '~')
                })
            };
            let end = at + name.len();
            let next_ok = is_end_boundary(low[end..].chars().next());
            if prev_ok && next_ok {
                hits.push(end);
            }
            from = at + 1;
        }
    }
    hits.into_iter()
}

fn extract_following_segment(after: &str) -> Option<&str> {
    let rest = after.strip_prefix('/')?;
    let mut len = 0usize;
    for ch in rest.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            len += ch.len_utf8();
        } else {
            break;
        }
    }
    if len == 0 {
        return None;
    }
    let next = rest[len..].chars().next();
    if is_end_boundary(next) {
        Some(&rest[..len])
    } else {
        None
    }
}

fn has_dotdot(t: &str) -> bool {
    let mut from = 0usize;
    while let Some(pos) = t[from..].find("..") {
        let at = from + pos;
        let prev_ok = if at == 0 {
            true
        } else {
            t[..at].chars().next_back().is_some_and(|c| {
                c.is_whitespace()
                    || matches!(c, '\\' | '/' | '"' | '\'' | ';' | '|' | '&' | '(' | ',' | '=')
            })
        };
        let end = at + 2;
        let next = t[end..].chars().next();
        let next_ok = is_end_boundary(next) || next == Some('\\');
        if prev_ok && next_ok {
            return true;
        }
        from = at + 1;
    }
    false
}

fn has_skill_word(t: &str) -> bool {
    let low = t.to_ascii_lowercase();
    for kw in ["skills", "skill-links"] {
        let mut from = 0usize;
        while let Some(pos) = low[from..].find(kw) {
            let at = from + pos;
            let prev_ok = if at == 0 {
                true
            } else {
                low[..at].chars().next_back().is_some_and(|c| {
                    c.is_whitespace()
                        || matches!(c, '\\' | '/' | '"' | '\'' | ';' | '|' | '&' | '(' | ',' | '=')
                })
            };
            let end = at + kw.len();
            let next = low[end..].chars().next();
            let next_ok = is_end_boundary(next) || next == Some('\\');
            if prev_ok && next_ok {
                return true;
            }
            from = at + 1;
        }
    }
    false
}

fn home_words_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?i)\$\{?HOME\b|\$env:(HOME|USERPROFILE|HOMEDRIVE|HOMEPATH)\b|%(USERPROFILE|HOMEPATH|HOMEDRIVE|HOME)%|\$\{?USERPROFILE\b|homedir|expanduser|Path\.home|GetFolderPath|getenv\(\s*['"](HOME|USERPROFILE)|environ(\.get\(|\[)\s*['"](HOME|USERPROFILE)|env\.(HOME|USERPROFILE)\b"#).expect("home_words")
    })
}

fn tilde_home_match(t: &str) -> bool {
    let mut from = 0usize;
    while let Some(pos) = t[from..].find('~') {
        let at = from + pos;
        let prev_ok = if at == 0 {
            true
        } else {
            t[..at].chars().next_back().is_some_and(|c| {
                c.is_whitespace()
                    || matches!(c, '"' | '\'' | '=' | '(' | ':' | ';' | '|' | '&' | ',')
            })
        };
        let next = t[at + 1..].chars().next();
        let next_ok = next.is_none()
            || next.is_some_and(|c| {
                c.is_whitespace()
                    || matches!(c, '\\' | '/' | '"' | '\'' | ';' | '|' | '&' | ')' | ',')
            });
        if prev_ok && next_ok {
            return true;
        }
        from = at + 1;
    }
    false
}

fn plain(t: &str) -> bool {
    !t.contains(['$', '%', '~'])
}

fn is_not_var(low: &str) -> bool {
    matches!(
        low,
        "null"
            | "true"
            | "false"
            | "lastexitcode"
            | "erroractionpreference"
            | "psversiontable"
            | "psscriptroot"
            | "pid"
            | "matches"
            | "args"
            | "input"
            | "pscmdlet"
            | "iswindows"
            | "islinux"
            | "ismacos"
    )
}

fn vars_in(text: &str) -> Vec<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?|%([A-Za-z_][A-Za-z0-9_]*)%").expect("vars_in")
    });
    re.captures_iter(text)
        .filter_map(|c| c.get(1).or_else(|| c.get(2)).map(|m| m.as_str().to_string()))
        .filter(|n| !is_not_var(&n.to_ascii_lowercase()))
        .collect()
}

struct GuardCtx<'a> {
    cfg: &'a SkillsConfig,
    parsed: &'a ParsedCommand,
    home_base: bool,
    cwds: &'a [Option<String>],
    ps: bool,
    command: &'a str,
    cwd: Option<&'a str>,
    vars: &'a HashMap<String, String>,
}

fn elsewhere(wd: &WordEntry, ctx: &GuardCtx<'_>) -> bool {
    if wd.abs.is_empty() || !wd.abs.iter().all(|a| !ctx.cfg.inside_home(a)) {
        return false;
    }
    if wd.script || (ctx.cfg.deep_absolute(&wd.text) && ctx.cfg.deep_absolute(&wd.alt)) {
        return true;
    }
    !is_abs_str(&wd.text)
        && !is_abs_str(&wd.alt)
        && plain(&wd.text)
        && !wd.dir_opt
        && !ctx.home_base
}

fn value_elsewhere(v: Option<&AssignVal>, ctx: &GuardCtx<'_>) -> bool {
    let Some(val) = v else {
        return false;
    };
    if !plain(&val.text) || !plain(&val.alt) {
        return false;
    }
    if ctx.cfg.deep_absolute(&val.text) && ctx.cfg.deep_absolute(&val.alt) {
        return [val.text.as_str(), val.alt.as_str()].iter().all(|t| {
            place_word(t, None, &ctx.cfg.home_dir, ctx.cfg.is_win)
                .is_some_and(|a| !ctx.cfg.inside_home(&a))
        });
    }
    if is_abs_str(&val.text)
        || is_abs_str(&val.alt)
        || ctx.home_base
        || ctx.cwds.is_empty()
        || ctx.cwds.iter().any(|c| c.is_none())
    {
        return false;
    }
    ctx.cwds.iter().all(|c| {
        let c_ref = c.as_deref();
        [val.text.as_str(), val.alt.as_str()].iter().all(|t| {
            place_word(t, c_ref, &ctx.cfg.home_dir, ctx.cfg.is_win)
                .is_some_and(|a| !ctx.cfg.inside_home(&a))
        })
    })
}

fn named_left(command: &str, w: &CommandWrites, ctx: &GuardCtx<'_>) -> bool {
    let mut found: HashMap<String, HashSet<String>> = HashMap::new();
    for wd in &w.words {
        if ctx.cfg.names_home(&wd.text) && elsewhere(wd, ctx) {
            found
                .entry(wd.text.clone())
                .or_default()
                .insert(wd.src.clone());
        }
    }
    for a in &w.assigns {
        for v in a.vals.iter().flatten() {
            if ctx.cfg.names_home(&v.text) && value_elsewhere(Some(v), ctx) {
                found
                    .entry(v.text.clone())
                    .or_default()
                    .insert(a.src.clone());
            }
        }
    }
    let mut left: String = command
        .chars()
        .filter(|&c| c != '"' && c != '\'')
        .collect();
    for (text, srcs) in &found {
        for _ in 0..srcs.len() {
            let Some(at) = left.find(text.as_str()) else {
                break;
            };
            left.replace_range(at..at + text.len(), "");
        }
    }
    ctx.cfg.names_home(&left)
}

fn sure_value(name: &str, assigns: &[Assign], line: &str) -> Option<String> {
    let low = name.to_ascii_lowercase();
    let recs: Vec<&Assign> = assigns
        .iter()
        .filter(|a| a.names.iter().any(|x| x.to_ascii_lowercase() == low))
        .collect();
    if recs.is_empty() || recs.iter().any(|a| !a.sure || a.chain.is_some()) {
        return None;
    }
    let mut vals: HashSet<Option<String>> = HashSet::new();
    for a in &recs {
        let idx = a
            .names
            .iter()
            .position(|x| x.to_ascii_lowercase() == low)
            .unwrap_or(0);
        let item = a.vals.get(idx).and_then(|v| v.as_ref()).and_then(|v| {
            if v.text == v.alt
                && !v.text.is_empty()
                && !v.text.contains(['$', '%', '`', '*', '?', '[', ']', NUL])
            {
                Some(v.text.clone())
            } else {
                None
            }
        });
        vals.insert(item);
    }
    if vals.len() != 1 {
        return None;
    }
    let val = vals.into_iter().next().flatten()?;

    let esc = regex::escape(name);
    let set_re = Regex::new(&format!(
        r"(?i)(?:^|[\s;&|(])(?:(?:export|set|local|declare|typeset|readonly)\s+)?{esc}="
    ))
    .ok()?;
    let sets = set_re.find_iter(line).count();
    let other_arg = count_lead_arg(name, line);
    let other_plus = Regex::new(&format!(r"(?i)(?:^|[\s;&|(]){esc}\+="))
        .map(|re| re.find_iter(line).count())
        .unwrap_or(0);
    let other_br = Regex::new(&format!(r"(?i)\$\{{{esc}[^}}\w]"))
        .map(|re| re.find_iter(line).count())
        .unwrap_or(0);
    let other_ps = count_ps_eq(name, line);
    if sets != 1 || other_arg + other_plus + other_br + other_ps > 0 {
        return None;
    }
    let set_at = set_re.find(line)?.start();
    let use_at = find_var_use(name, line)?;
    if set_at < use_at {
        Some(val)
    } else {
        None
    }
}

fn count_lead_arg(name: &str, line: &str) -> usize {
    let esc = regex::escape(name);
    let Ok(re) = Regex::new(&format!(r"(?i)(?:^|[\s;&|(]){esc}")) else {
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
        ) {
            n += 1;
        }
    }
    n
}

fn count_ps_eq(name: &str, line: &str) -> usize {
    let esc = regex::escape(name);
    let Ok(re) = Regex::new(&format!(r"(?i)\${esc}\s*=")) else {
        return 0;
    };
    let mut n = 0usize;
    for m in re.find_iter(line) {
        if line.as_bytes().get(m.end()).copied() != Some(b'=') {
            n += 1;
        }
    }
    n
}

fn find_var_use(name: &str, line: &str) -> Option<usize> {
    let esc = regex::escape(name);
    let re = Regex::new(&format!(r"(?i)\$\{{{esc}\}}|\${esc}|%{esc}%")).ok()?;
    for m in re.find_iter(line) {
        let ms = m.as_str();
        if ms.starts_with('$') && !ms.starts_with("${") {
            let after = line.as_bytes().get(m.end()).copied();
            if after.is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_') {
                continue;
            }
        }
        return Some(m.start());
    }
    None
}

fn value_place(x: &VarWord, w: &CommandWrites, line: &str, cfg: &SkillsConfig) -> Option<String> {
    if x.sub {
        return None;
    }
    let names = vars_in(&x.text);
    if names.is_empty() {
        return None;
    }
    let mut out = x.text.clone();
    for n in &names {
        let v = sure_value(n, &w.assigns, line)?;
        out = replace_var_in_form(&out, &regex::escape(n), &v);
    }
    if out.contains(['$', '%', '`', NUL]) {
        None
    } else {
        place_word(&out, x.cwd.as_deref(), &cfg.home_dir, cfg.is_win)
    }
}

fn value_places(x: &VarWord, w: &CommandWrites, cfg: &SkillsConfig) -> Vec<String> {
    if x.sub {
        return Vec::new();
    }
    let mut forms = vec![x.text.clone()];
    for n in vars_in(&x.text) {
        let low = n.to_ascii_lowercase();
        let mut vals = Vec::new();
        let mut seen = HashSet::new();
        for a in &w.assigns {
            for (k, nm) in a.names.iter().enumerate() {
                if nm.to_ascii_lowercase() == low {
                    if let Some(Some(v)) = a.vals.get(k) {
                        if v.text == v.alt
                            && !v.text.is_empty()
                            && !v.text.contains(['$', '%', '`', '*', '?', '[', ']', NUL])
                            && seen.insert(v.text.clone())
                        {
                            vals.push(v.text.clone());
                        }
                    }
                }
            }
        }
        if vals.is_empty() {
            return Vec::new();
        }
        let esc = regex::escape(&n);
        let mut next = Vec::new();
        for f in &forms {
            for v in &vals {
                next.push(replace_var_in_form(f, &esc, v));
                if next.len() >= 16 {
                    break;
                }
            }
            if next.len() >= 16 {
                break;
            }
        }
        forms = next;
    }
    forms
        .into_iter()
        .filter(|f| !f.contains(['$', '%', '`', NUL]))
        .filter_map(|f| cfg.linked_parent(&f, x.cwd.as_deref())
            .or_else(|| place_word(&f, x.cwd.as_deref(), &cfg.home_dir, cfg.is_win)))
        .collect()
}

fn src_elsewhere(src: &str, ctx: &GuardCtx<'_>) -> bool {
    if ctx.cfg.home_base(src) || ctx.home_base || has_dotdot(src) {
        return false;
    }
    let refs: Vec<&str> = src
        .split(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '\'' | '"' | '`' | ',' | ';' | '(' | ')' | '[' | ']' | '{' | '}' | '|' | '&' | '<' | '>' | '='
                )
        })
        .filter(|t| !t.is_empty() && ctx.cfg.names_home(t))
        .collect();
    if refs.is_empty() {
        return false;
    }
    refs.iter().all(|&t| {
        if !plain(t) {
            return false;
        }
        if ctx.cfg.deep_absolute(t) {
            return place_word(t, None, &ctx.cfg.home_dir, ctx.cfg.is_win)
                .is_some_and(|a| !ctx.cfg.inside_home(&a));
        }
        if is_abs_str(t) || ctx.cwds.is_empty() || ctx.cwds.iter().any(|c| c.is_none()) {
            return false;
        }
        ctx.cwds.iter().all(|c| {
            place_word(t, c.as_deref(), &ctx.cfg.home_dir, ctx.cfg.is_win)
                .is_some_and(|a| !ctx.cfg.inside_home(&a))
        })
    })
}

fn calls_var(command: &str, n: &str) -> bool {
    let esc = regex::escape(n);
    Regex::new(&format!(
        r#"(?i)(^|[\s;|&({{])(&|\.|iex|Invoke-Expression)\s+["']?\$\{{?{esc}\b"#
    ))
    .is_ok_and(|re| re.is_match(command))
}

fn reads_file_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(^|[\s|;&(])(cat|head|tail|type|gc|get-content|less|more|tac|sed|awk|jq|sort|uniq|cut|grep|rg|findstr|select-string|xargs)\b|<").expect("reads_file")
    })
}

// Match the entire decoded prefix, including any syntax between parsed units.
// Keep this grammar and the permitted environment names in sync with safeScriptSetup.
fn safe_script_setup(text: &str) -> bool {
    // PowerShell also treats smart quotes as delimiters.
    if has_dotdot(text) || text.chars().any(|c| matches!(c, '\u{2018}'..='\u{201f}')) {
        return false;
    }
    static ASSIGN: OnceLock<Regex> = OnceLock::new();
    static VALUE: OnceLock<Regex> = OnceLock::new();
    static GUARD: OnceLock<Regex> = OnceLock::new();
    const VAR: &str = r"((?:env:)?[a-z0-9_]+)";
    const LITERAL: &str = r#"(?:"[^"$]+"|'[^'$]+')"#;
    let assignment = ASSIGN.get_or_init(|| Regex::new(concat!(
        r"^\$([a-z_][a-z0-9_]*|env:(?:temp|tmp|tmpdir|home|userprofile|appdata|localappdata|",
        r"codex_home|crunch_(?:data_dir|browser_profiles|claude_bin|codex_bin)))\s*=\s*(.+)$"
    )).unwrap());
    let value = VALUE.get_or_init(|| Regex::new(&format!(
        r#"^(?:(?:join-path\s+\${VAR}\s+)?{LITERAL}|\${VAR}|"\${VAR}(?:[\\/][^"$]+)?")$"#
    )).unwrap());
    let guard = GUARD.get_or_init(|| Regex::new(&format!(
        r"^if\s*\(\s*(?:\$([a-z0-9_]+)|\[(?:system\.)?io\.path\]::getfullpath\(\$([a-z0-9_]+)\))\s+-[ci]?ne\s+{LITERAL}\s*\)\s*\{{\s*throw\s+{LITERAL}\s*\}}$"
    )).unwrap());
    let text = text.to_ascii_lowercase();
    let mut known = HashSet::from(["env:crunch_scratch"]);
    for s in text.split([';', '\n']).map(str::trim).filter(|s| !s.is_empty()) {
        // The only captures in a guard or a value are variable references.
        let defined = |m: &regex::Captures<'_>| {
            m.iter().skip(1).flatten().all(|v| known.contains(v.as_str()))
        };
        if let Some(m) = guard.captures(s) {
            if !defined(&m) {
                return false;
            }
            continue;
        }
        let Some(a) = assignment.captures(s) else { return false };
        if !value.captures(&a[2]).is_some_and(|m| defined(&m)) {
            return false;
        }
        known.insert(a.get(1).unwrap().as_str());
    }
    true
}

// Mirror boundScriptCall in server/skills/guard.js. A PowerShell variable can
// name a runner, but only a single, adjacent binding proves what it runs here.
fn bound_script_call(vp: &VarProg, w: &CommandWrites, ctx: &GuardCtx<'_>) -> bool {
    if !vp.call_op || !vp.pipe_from.is_empty() || !w.paths.is_empty() || !w.rels.is_empty()
        || !w.var_words.is_empty() || !w.others.is_empty() || !w.codes.is_empty()
        || !ctx.parsed.funcs.is_empty()
    {
        return false;
    }
    let Some(name) = vp.text.strip_prefix('$') else { return false };
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return false;
    }
    let Some((script, args)) = vp.args.split_first() else { return false };
    static SCRIPT: OnceLock<Regex> = OnceLock::new();
    let script_re = SCRIPT.get_or_init(|| Regex::new(r"(?i)^[\p{L}\p{N}_ .:/\\-]+\.[cm]?js$").unwrap());
    if !is_abs_str(script) || !ctx.cfg.inside_home(script) || has_dotdot(script)
        || !script_re.is_match(script)
        || args.iter().any(|s| s.is_empty() || !s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-')))
    {
        return false;
    }
    static TAIL: OnceLock<Regex> = OnceLock::new();
    // JS \w is ASCII. Only the suffix is restricted, not the parent path.
    let tail_re = TAIL.get_or_init(|| Regex::new(r"(?i-u)/skills/[\w-]+/scripts/[\w.-]+$").unwrap());
    let path = norm_key(script, ctx.cfg.is_win);
    let Some(tail) = tail_re.find(&path) else { return false };
    if let Some(real) = real_through_parent(script, ctx.cfg.is_win) {
        let root = |dir: &str| norm_key(&real_or_lexical(dir, ctx.cfg.is_win), ctx.cfg.is_win);
        let real = norm_key(&real, ctx.cfg.is_win);
        if real != path && real != root(&ctx.cfg.data_dir) + tail.as_str()
            && !ctx.cwd.is_some_and(|cwd| real == root(cwd) + "/.crunch-code" + tail.as_str())
        {
            return false;
        }
    }
    let body = match vp.via.as_slice() {
        [] => ctx.command,
        [v] if matches!(v.as_str(), "pwsh -Command" | "powershell -Command") => {
            let mut outer = ctx.parsed.units.iter().filter(|u| u.via.is_empty());
            let Some(u) = outer.next() else { return false };
            let [flags @ .., opt, arg] = u.args.as_slice() else { return false };
            if outer.next().is_some() || !opt.alt.eq_ignore_ascii_case("-command") {
                return false;
            }
            if w.assigns.iter().any(|a| a.dialect != "pwsh")
                || flags.iter().any(|f| !matches!(
                    f.alt.to_ascii_lowercase().as_str(), "-noprofile" | "-nologo" | "-noninteractive"
                ))
            {
                return false;
            }
            arg.text.as_str()
        }
        _ => return false,
    };
    // Leave any other use of the skill path to the conservative check below.
    let Some(call) = ctx.parsed.units.iter().find(|u| u.call_op && u.first == vp.text) else {
        return false;
    };
    static END: OnceLock<Regex> = OnceLock::new();
    let end = END.get_or_init(|| Regex::new(r"(?i);(\s*exit\s+\$LASTEXITCODE)?$").unwrap());
    let line = end.replace(body.trim_end(), "");
    let Some(before) = line.trim_end().strip_suffix(&call.src) else { return false };
    if call.src.is_empty() || ctx.cfg.names_home(before) {
        return false;
    }
    let mut bindings = w.assigns.iter().filter(|a| a.names.iter().any(|n| n.eq_ignore_ascii_case(name)));
    let Some(a) = bindings.next() else { return false };
    static BINDING: OnceLock<Regex> = OnceLock::new();
    let binding = BINDING.get_or_init(|| Regex::new(
        r#"(?i-u)^\$\w+\s*=\s*(?:"node(?:\.exe)?"|'node(?:\.exe)?'|\(Get-Command\s+node(?:\.exe)?\)\.Source)$"#
    ).unwrap());
    if bindings.next().is_some() || a.dialect != "pwsh" || !a.ps || !binding.is_match(&a.src)
        || body.contains(['#', '`'])
    {
        return false;
    }
    let Ok(last) = Regex::new(&format!(r"(?:^|;)\s*{}\s*[;\n]\s*$", regex::escape(&a.src))) else {
        return false;
    };
    Regex::new(&format!(r"(?i-u)\${name}\b")).is_ok_and(|re| re.find_iter(body).count() == 2)
        && last.find(before).is_some_and(|m| safe_script_setup(&before[..m.start()]))
}

#[derive(Clone)]
struct TrackedVal {
    text: String,
    alt: String,
    block: bool,
}

fn unplaced(w: &CommandWrites, named: bool, ctx: &GuardCtx<'_>) -> Option<String> {
    let mut given: HashSet<String> = HashSet::new();
    let mut home: HashSet<String> = HashSet::new();
    let mut data_vars: HashSet<String> = HashSet::new();
    let mut cut: HashSet<String> = HashSet::new();
    let mut values: HashMap<String, Vec<Option<TrackedVal>>> = HashMap::new();

    // Join-Path is not a write. Track the expression only if its result
    // is written directly or through a variable.
    let mut joins = HashSet::new();
    let mut paths = HashMap::new();
    for u in &ctx.parsed.units {
        if joined_path(u, &mut paths).is_some_and(|p| {
            powershell_paths(&p, ctx.parsed, ctx.vars, ctx.cfg.is_win).iter()
                .any(|path| ctx.cfg.scratch_target(path, u.cwd.as_deref()))
        }) {
            joins.insert(u.src.trim());
        }
    }

    for a in &w.assigns {
        for (k, n) in a.names.iter().enumerate() {
            let low = n.to_ascii_lowercase();
            given.insert(low.clone());
            if joins.contains(a.src.trim()) {
                home.insert(low.clone());
            }
            let v = a.vals.get(k).and_then(|x| x.as_ref());
            let tracked = v.map(|av| TrackedVal {
                text: av.text.clone(),
                alt: av.alt.clone(),
                block: a.block,
            });
            values.entry(low.clone()).or_default().push(tracked);
            if ctx.cfg.names_home(&a.src) {
                cut.insert(low.clone());
                if !value_elsewhere(v, ctx) && !src_elsewhere(&a.src, ctx) {
                    home.insert(low);
                }
            } else if ctx.cfg.names_data(&a.src) {
                data_vars.insert(low.clone());
                if has_skill_word(&a.src) {
                    home.insert(low);
                }
            }
        }
    }

    for _ in 0..4 {
        let mut changed = false;
        for a in &w.assigns {
            let used: Vec<String> = vars_in(&a.src)
                .into_iter()
                .map(|x| x.to_ascii_lowercase())
                .collect();
            let hits_home = used.iter().any(|u| home.contains(u))
                || (used.iter().any(|u| data_vars.contains(u)) && has_skill_word(&a.src));
            let hits_data = used.iter().any(|u| data_vars.contains(u));
            for n in &a.names {
                let low = n.to_ascii_lowercase();
                if hits_home && home.insert(low.clone()) {
                    changed = true;
                }
                if hits_data && data_vars.insert(low) {
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }

    static CARVE_RE: OnceLock<Regex> = OnceLock::new();
    let carve_re = CARVE_RE.get_or_init(|| Regex::new(r"\$\{([A-Za-z_][A-Za-z0-9_]*)[#%/]").expect("carve"));
    let carved = |text: &str| -> bool {
        carve_re
            .captures_iter(text)
            .any(|c| cut.contains(&c[1].to_ascii_lowercase()))
    };
    let holds_home = |text: &str| -> bool {
        ctx.cfg.names_home(text)
            || carved(text)
            || vars_in(text).into_iter().any(|n| {
                let low = n.to_ascii_lowercase();
                home.contains(&low) || (data_vars.contains(&low) && has_skill_word(text))
            })
    };
    let data_root = norm_key(&ctx.cfg.data_dir, ctx.cfg.is_win);
    let pipe_holds_home = |pipe_from: &[String], cwd: Option<&str>| -> bool {
        pipe_from.iter().any(|s| {
            holds_home(s)
                || (ctx.cfg.names_data(s) && has_skill_word(s))
                || (cwd.is_some_and(|c| norm_key(c, ctx.cfg.is_win) == data_root)
                    && has_skill_word(s))
        })
    };
    let tainted_block_call = w
        .block_calls
        .iter()
        .any(|bc| bc.args.iter().any(|a| holds_home(a)));
    let sub_home = |x: &VarWord| -> bool {
        x.subs
            .iter()
            .any(|t| joins.contains(t.trim()) || holds_home(t) || (named && reads_file_re().is_match(t)))
            || (x.subs.is_empty() && named)
    };

    if let Some(word) = w.var_words.iter().find(|x| {
        if value_place(x, w, ctx.command, ctx.cfg).is_some() {
            return false;
        }
        if holds_home(&x.text) || x.cwd.as_deref().is_some_and(|c| ctx.cfg.writes_home(c))
            || ctx.cfg.scratch_target(&x.text, x.cwd.as_deref().or(ctx.cwd))
        {
            return true;
        }
        if x.sub && sub_home(x) {
            return true;
        }
        let used: Vec<String> = vars_in(&x.text)
            .into_iter()
            .map(|n| n.to_ascii_lowercase())
            .collect();
        if used.iter().any(|n| n == "_" || n == "psitem")
            && pipe_holds_home(&x.pipe_from, x.cwd.as_deref())
        {
            return true;
        }
        if tainted_block_call
            && x.via.iter().any(|v| v == "{ }")
            && used.iter().any(|n| !given.contains(n))
        {
            return true;
        }
        false
    }) {
        return Some(format!("a word written: {}", word.text));
    }

    let prog_home = |vp: &VarProg| -> bool {
        let Some(n) = vars_in(&vp.text).into_iter().next() else {
            return false;
        };
        let low = n.to_ascii_lowercase();
        let ran_by = vp
            .via
            .iter()
            .any(|v| !matches!(v.as_str(), "( )" | "{ }" | "$( )" | "` `"));
        if ctx.ps && !ran_by && !vp.call_op && !calls_var(ctx.command, &n) {
            return false;
        }
        let home_arg = || vp.args.iter().any(|a| {
            holds_home(a) || ctx.cwds.iter().any(|c| ctx.cfg.scratch_target(a, c.as_deref()))
        });
        if !given.contains(&low) {
            return home_arg() || pipe_holds_home(&vp.pipe_from, None);
        }
        let vals = values.get(&low).map(|v| v.as_slice()).unwrap_or(&[]);
        if !vals.is_empty()
            && vals
                .iter()
                .all(|v| v.as_ref().is_some_and(|tv| tv.block))
        {
            return false;
        }
        if bound_script_call(vp, w, ctx) {
            return false;
        }
        let one_word = |v: &Option<TrackedVal>| -> bool {
            let Some(tv) = v else {
                return false;
            };
            !tv.text.trim().chars().any(char::is_whitespace)
                && !tv.alt.trim().chars().any(char::is_whitespace)
                && !ctx.cfg.names_home(&tv.text)
                && !ctx.cfg.names_home(&tv.alt)
                && !carved(&tv.text)
                && !vars_in(&tv.text)
                    .into_iter()
                    .any(|m| home.contains(&m.to_ascii_lowercase()))
        };
        if !vals.is_empty() && vals.iter().all(one_word) {
            return home_arg();
        }
        if vals.iter().any(|v| match v {
            None => true,
            Some(tv) => !plain(&tv.text) || !plain(&tv.alt),
        }) {
            return home.contains(&low) || home_arg();
        }
        vals.iter().any(|v| {
            let Some(tv) = v else {
                return false;
            };
            if !tv.alt.trim().chars().any(char::is_whitespace) {
                return false;
            }
            let mut parts = vec![tv.alt.clone()];
            parts.extend(vp.args.iter().cloned());
            let sub_op = Operation {
                kind: "command".to_string(),
                command: Some(parts.join(" ")),
                dialect: Some("posix".to_string()),
                cwd: ctx.cwd.map(str::to_string),
                vars: ctx.vars.clone(),
                ..Default::default()
            };
            skills_home_write(&sub_op, None, ctx.cfg).is_some()
        })
    };

    if let Some(prog) = w.var_progs.iter().find(|vp| prog_home(vp)) {
        return Some(format!("a program in a variable: {}", prog.text));
    }

    if let Some(fed_hit) = w.fed.iter().find(|f| {
        if f.cwd.as_deref().is_some_and(|c| ctx.cfg.writes_home(c)) {
            return true;
        }
        if !f.pipe_from.is_empty() {
            return pipe_holds_home(&f.pipe_from, f.cwd.as_deref());
        }
        named || (ctx.cfg.names_data(ctx.command) && has_skill_word(ctx.command))
    }) {
        return Some(format!("a program xargs feeds: {}", fed_hit.prog));
    }

    let cd_tainted = w
        .cd_targets
        .iter()
        .any(|c| holds_home(&c.text) || ctx.cfg.names_data(&c.text));
    if let Some(rel_hit) = w.rels.iter().find(|r| {
        ctx.cfg.names_home(r)
            || (has_skill_word(r) && (ctx.cfg.names_data(ctx.command) || named))
            || cd_tainted
    }) {
        return Some(format!("a path after cd to a folder not known: {rel_hit}"));
    }

    let uses_home = |text: &str| -> bool {
        home.iter().any(|n| {
            Regex::new(&format!(r"(?i)\b{}\b", regex::escape(n)))
                .is_ok_and(|re| re.is_match(text))
        })
    };

    if let Some(code) = w.codes.iter().find(|c| {
        if !code_writes(&c.text) {
            return false;
        }
        // Only discharge the whole-code heuristic. Independent write paths,
        // variable destinations and other opaque blocks still apply.
        if !c.cwd.as_deref().is_some_and(|d| ctx.cfg.writes_home(d))
            && scratch::only_directory_creation(&c.text, ctx)
        {
            return false;
        }
        let text = inline_transfer_code(&c.text, true);
        if ctx.cfg.names_home(&text) || uses_home(&text) || carved(&text)
            || c.cwd.as_deref().is_some_and(|d| ctx.cfg.writes_home(d))
        {
            return true;
        }
        let ps = ps_file_call(&text);
        let Some(cwd) = c.cwd.as_deref().filter(|d| ps || dir_within(d, &ctx.cfg.data_dir, ctx.cfg.is_win)) else { return false };
        for p in inline_paths(&text, true) {
            if ctx.cfg.scratch_target(&p, Some(cwd))
                || (ps && p.starts_with('$') && powershell_paths(&p, ctx.parsed, ctx.vars, ctx.cfg.is_win)
                    .iter().skip(1).any(|s| ctx.cfg.scratch_target(s, Some(cwd))))
            {
                return true;
            }
        }
        static LITERAL: OnceLock<Regex> = OnceLock::new();
        let literal = LITERAL.get_or_init(|| Regex::new(r#"["'`]([^"'`\r\n]+)["'`]"#).unwrap());
        literal.captures_iter(&text).any(|m| {
            m[1].contains(['/', '\\']) && ctx.cfg.scratch_target(&m[1], Some(cwd))
        })
    }) {
        let preview: String = code.text.chars().take(80).collect();
        return Some(format!("code that writes: {preview}"));
    }

    if let Some(other) = w
        .others
        .iter()
        .find(|t| ctx.cfg.names_home(t) || uses_home(t))
    {
        let preview: String = other.chars().take(80).collect();
        return Some(format!("text that can't be read: {preview}"));
    }

    None
}

pub fn skills_home_write(
    op: &Operation,
    parsed: Option<&ParsedCommand>,
    cfg: &SkillsConfig,
) -> Option<SkillsHit> {
    if op.kind == "write" {
        let hit: Vec<String> = op
            .paths
            .iter()
            .map(|p| cfg.linked_parent(p, op.cwd.as_deref())
                .unwrap_or_else(|| resolve_path_str(p, op.cwd.as_deref(), cfg.is_win)))
            .filter(|p| cfg.writes_home(p))
            .collect();
        return if hit.is_empty() {
            None
        } else {
            Some(SkillsHit {
                paths: hit,
                why: None,
            })
        };
    }

    if op.kind != "command" {
        return None;
    }
    let command = op.command.as_deref().unwrap_or("");
    if command.is_empty() {
        return None;
    }

    let names = cfg.names_home(command);
    let via_vars = op.vars.keys().any(|k| {
        let esc = regex::escape(k);
        if let Ok(re) = Regex::new(&format!(r"(?i)\$\{{?(?:env:)?{esc}|%{esc}%")) {
            for m in re.find_iter(command) {
                let ms = m.as_str();
                if ms.starts_with('%') {
                    return true;
                }
                let after = command.as_bytes().get(m.end()).copied();
                if !after.is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_') {
                    return true;
                }
            }
        }
        false
    });
    // A relative write through a scratch link need not name either folder.
    if !names && !via_vars && !cfg.names_data(command)
        && !slashes(command).to_ascii_lowercase().contains("/scratch/")
        && !op.cwd.as_deref().is_some_and(|c| cfg.in_scratch(c) || cfg.inside_home(c))
    {
        return None;
    }

    let owned_parsed;
    let p = match parsed {
        Some(existing) => existing,
        None => {
            owned_parsed = parse_command(
                command,
                op.dialect.as_deref().unwrap_or("both"),
                op.cwd.as_deref(),
                true,
                &op.vars,
                &cfg.home_dir,
                cfg.is_win,
            );
            &owned_parsed
        }
    };

    let w = command_writes_from_parsed(p, op.cwd.as_deref(), &cfg.home_dir, cfg.is_win);
    let mut hit: Vec<String> = w
        .paths
        .iter()
        .filter(|abs| cfg.writes_home(abs))
        .cloned()
        .collect();
    for wd in w.words.iter().filter(|wd| wd.write) {
        if let Some(dir) = cfg.linked_parent(&wd.text, wd.cwd.as_deref())
            .or_else(|| cfg.linked_parent(&wd.alt, wd.cwd.as_deref()))
        {
            hit.push(dir);
        }
    }
    if let Some(cwd) = op.cwd.as_deref().filter(|_| !w.rels.is_empty()) {
        let from_home = cfg.writes_home(cwd);
        for r in &w.rels {
            let abs = resolve_path_str(r, Some(cwd), cfg.is_win);
            if from_home || cfg.writes_home(&abs) || cfg.linked_parent(r, Some(cwd)).is_some() {
                hit.push(abs);
            }
        }
    }
    for x in &w.var_words {
        for place in value_places(x, &w, cfg) {
            if cfg.writes_home(&place) {
                hit.push(place);
            }
        }
    }
    if !hit.is_empty() {
        return Some(SkillsHit {
            paths: hit,
            why: Some("path".to_string()),
        });
    }

    let ctx = GuardCtx {
        cfg,
        parsed: p,
        home_base: cfg.home_base(command),
        cwds: &w.cwds,
        ps: looks_like_powershell(command),
        command,
        cwd: op.cwd.as_deref(),
        vars: &op.vars,
    };
    let left_named = named_left(command, &w, &ctx);
    let why = unplaced(&w, left_named, &ctx)?;
    Some(SkillsHit {
        paths: vec![cfg.skills_dir.clone()],
        why: Some(why),
    })
}
