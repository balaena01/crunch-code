//! Prohibition matching (commands + paths + opaque + codeWrites + otherRepo) and commandWrites extraction.
//! Mirrors `server/prohibit-match.js`.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;

use crate::parser::{
    code_texts, code_word_indices, is_cd, is_not_a_program, is_opt_word, is_ps_assign_eq,
    is_pwsh_command_opt, is_pwsh_encoded_opt, is_runner_name, is_sh_name, is_wrapper, is_wrapper2,
    parse_command, prog_name_of, slash_opt, sub_shown,
};
use crate::paths::{
    anchor_of, common_dir_of, dedup_strings, dir_within, glob_to_regex, has_var_text,
    is_remote_url, norm_key, path_matches, place_word, remotes_of, repo_of, resolve_path_str,
    shown_path, text_has_anchor, url_key, NUL,
};
use crate::types::{
    Assign, HitUnit, Opaque, Operation, ParsedCommand, ProhibitionHit, ProhibitionItem, Redirect,
    Unit, Word,
};
use crate::write_cmds::{
    is_git_value_opt, is_null_device, strip_code_strings, unit_write_targets, WriteTargetOpts,
};

const PS_GROUPS: &[&[&str]] = &[
    &["remove-item", "rm", "del", "ri", "rd", "rmdir", "erase"],
    &["stop-process", "kill", "spps"],
    &["copy-item", "cp", "copy", "cpi"],
    &["move-item", "mv", "move", "mi"],
    &["set-content", "sc"],
    &["add-content", "ac"],
    &["get-content", "cat", "type", "gc"],
    &["invoke-expression", "iex"],
    &["start-process", "start", "saps"],
    &["set-location", "cd", "chdir", "sl"],
    &["get-childitem", "ls", "dir", "gci"],
    &["new-item", "ni"],
    &["rename-item", "ren", "rni"],
    &["clear-content", "clc"],
    &["invoke-webrequest", "iwr", "curl", "wget"],
];

pub fn group_of(prog: &str) -> Option<&'static str> {
    for g in PS_GROUPS {
        if g.contains(&prog) {
            return Some(g[0]);
        }
    }
    None
}

fn is_cmdlet_name(n: &str) -> bool {
    let Some((a, b)) = n.split_once('-') else {
        return false;
    };
    !a.is_empty()
        && !b.is_empty()
        && a.chars().all(|c| c.is_ascii_lowercase())
        && b.chars().all(|c| c.is_ascii_lowercase())
}

pub fn same_program(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    if let (Some(ga), Some(gb)) = (group_of(a), group_of(b)) {
        if ga == gb {
            return true;
        }
    }
    if (a.contains('*') || a.contains('?')) && !b.is_empty() {
        return glob_to_regex(a, true).is_some_and(|re| re.is_match(b));
    }
    false
}

fn same_options_for(key: &str) -> &'static [&'static [&'static str]] {
    match key {
        "git add" => &[&["-A", "--all", "--no-ignore-removal"]],
        "git push" => &[&["-f", "--force", "--force-with-lease", "--force-if-includes"]],
        "git commit" => &[&["-a", "--all"], &["-n", "--no-verify"]],
        "git clean" => &[&["-f", "--force"]],
        "git checkout" => &[&["-f", "--force"]],
        "git switch" => &[&["-f", "--force", "--discard-changes"]],
        "rm" | "remove-item" => &[&["-r", "-R", "--recursive"], &["-f", "--force"]],
        _ => &[],
    }
}

#[derive(Debug, Clone)]
pub struct Shape {
    pub prog: String,
    pub positional: Vec<String>,
    pub options: Vec<String>,
    pub required: Vec<String>,
    pub writes: Vec<String>,
}

pub fn parse_shape(line: &str, home_dir: &str, is_win: bool) -> Option<Shape> {
    let out = parse_command(line, "posix", None, false, &HashMap::new(), home_dir, is_win);
    let u = out.units.first()?;
    if u.prog.is_empty() {
        return None;
    }
    let mut positional = Vec::new();
    let mut options = Vec::new();
    let mut required = Vec::new();
    let mut seen_opt = false;
    for w in &u.args {
        let t = w.alt.as_str();
        if is_opt_word(t) {
            options.push(slash_opt(t));
            seen_opt = true;
        } else if !seen_opt {
            positional.push(t.to_string());
        } else {
            required.push(t.to_string());
        }
    }
    let writes = u
        .redirects
        .iter()
        .filter(|r| r.mode == "write")
        .map(|r| r.word.alt.clone())
        .collect();
    Some(Shape {
        prog: u.prog.clone(),
        positional,
        options,
        required,
        writes,
    })
}

fn option_group<'a>(shape: &Shape, opt: &'a str) -> Vec<&'a str> {
    let sub_key = format!(
        "{} {}",
        shape.prog,
        shape.positional.first().map(|s| s.as_str()).unwrap_or("")
    );
    for key in [sub_key.trim(), shape.prog.as_str()] {
        let groups = {
            let direct = same_options_for(key);
            if !direct.is_empty() {
                direct
            } else if let Some(g) = group_of(key) {
                same_options_for(g)
            } else {
                &[]
            }
        };
        for g in groups {
            if g.contains(&opt) {
                return g.to_vec();
            }
        }
    }
    vec![opt]
}

fn is_pascal_ps_opt(w: &str) -> bool {
    let bytes = w.as_bytes();
    bytes.len() >= 4
        && bytes[0] == b'-'
        && bytes[1].is_ascii_uppercase()
        && bytes[2].is_ascii_lowercase()
        && bytes[3..].iter().all(|b| b.is_ascii_alphabetic())
}

fn opt_eq(p: &str, w: &str, cmdlet: bool, alias: bool) -> bool {
    if w.is_empty() {
        return false;
    }
    if p.contains('*') || p.contains('?') {
        let head = w.split('=').next().unwrap_or(w);
        return glob_to_regex(p, false).is_some_and(|re| re.is_match(w) || re.is_match(head));
    }
    if p.starts_with('/') {
        let lw = w.to_ascii_lowercase();
        let lp = p.to_ascii_lowercase();
        return lw == lp || lw.starts_with(&format!("{lp}:"));
    }
    if w == p || w.starts_with(&format!("{p}=")) {
        return true;
    }
    // Combined short options `-vA` holding `-A`, excluding PowerShell PascalCase `-Force` / `-NoElement`.
    let pb = p.as_bytes();
    let wb = w.as_bytes();
    if pb.len() == 2
        && pb[0] == b'-'
        && pb[1].is_ascii_alphanumeric()
        && wb.len() >= 3
        && wb[0] == b'-'
        && wb[1..].iter().all(|b| b.is_ascii_alphanumeric())
        && !is_pascal_ps_opt(w)
        && !cmdlet
        && wb[1..].contains(&pb[1])
    {
        return true;
    }
    if (cmdlet || alias)
        && pb.len() >= 2
        && pb[0] == b'-'
        && pb[1].is_ascii_alphabetic()
        && wb.len() >= 2
        && wb[0] == b'-'
        && wb[1].is_ascii_alphabetic()
        && !p.starts_with("--")
        && !w.starts_with("--")
    {
        let a = p.to_ascii_lowercase();
        let a = a.split([':', '=']).next().unwrap_or(&a);
        let b = w.to_ascii_lowercase();
        let b = b.split([':', '=']).next().unwrap_or(&b);
        if a == b {
            return true;
        }
        let w_pascal_start = wb.len() >= 3 && wb[1].is_ascii_uppercase() && wb[2].is_ascii_lowercase();
        if cmdlet || w_pascal_start || a.len() > 2 {
            return b.starts_with(a) || a.starts_with(b);
        }
    }
    false
}

fn variants(w: &Word) -> Vec<&str> {
    if w.text == w.alt {
        vec![w.text.as_str()]
    } else {
        vec![w.text.as_str(), w.alt.as_str()]
    }
}

fn option_in(shape: &Shape, opt: &str, words: &[Word], cmdlet: bool, alias: bool) -> bool {
    for alt in option_group(shape, opt) {
        for w in words {
            for v in variants(w) {
                let sv = slash_opt(v);
                if opt_eq(alt, &sv, cmdlet, alias) {
                    return true;
                }
            }
        }
    }
    false
}

fn word_eq(p: &str, w: &Word) -> bool {
    let has_glob = p.contains('*') || p.contains('?');
    let re = if has_glob {
        glob_to_regex(p, true)
    } else {
        None
    };
    variants(w).into_iter().any(|v| {
        if let Some(ref r) = re {
            r.is_match(v)
        } else {
            v.eq_ignore_ascii_case(p)
        }
    })
}

fn output_redirect(r: &Redirect) -> bool {
    r.mode == "write"
        && matches!(r.fd.as_deref(), None | Some("1") | Some("&") | Some("*"))
        && !is_null_device(&r.word.alt)
}

fn output_redirect_text(text: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?i)(?:^|[^\d&>=-])(?:1|&|\*)?>>?\s*(\S+)").expect("ort"));
    for m in re.captures_iter(text) {
        let full = m.get(0).map(|x| x.as_str()).unwrap_or("");
        if full.contains(">&") || full.contains(">>") && full.ends_with('>') {
            continue;
        }
        let target = m.get(1).map(|x| x.as_str()).unwrap_or("");
        if target.starts_with('&') || target.starts_with('>') {
            continue;
        }
        let low = target.to_ascii_lowercase();
        let is_null = low == "/dev/null"
            || low == "nul"
            || low == "$null"
            || low.starts_with("/dev/null;")
            || low.starts_with("nul;")
            || low.starts_with("$null;");
        if !is_null {
            return true;
        }
    }
    false
}

fn starts_program_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?i)child_process|subprocess|\b(exec|execSync|execFile|execFileSync|execa|spawn|spawnSync|fork|system|popen|passthru|shell_exec|proc_open|getoutput|getstatusoutput|check_output|check_call)\s*[("'`]|os\.(system|popen|exec\w*|spawn\w*|execute)|io\.popen|IO\.popen|Open3|\bqx\s*[{(\[/|]|%x\s*[{(\[]|Deno\.(run|Command)|Bun\.(spawn|\$)|\$`|pty\.spawn|Runtime\.getRuntime|ProcessBuilder|do shell script"#).expect("starts_prog")
    })
}

fn is_lang_code(prog: &str) -> bool {
    if matches!(
        prog,
        "node" | "nodejs" | "bun" | "deno" | "py" | "pythonw" | "perl" | "ruby" | "php" | "lua" | "rscript" | "osascript"
    ) {
        return true;
    }
    prog.strip_prefix("python")
        .is_some_and(|r| r.chars().all(|c| c.is_ascii_digit() || c == '.'))
}

pub fn runs_programs(o: &Opaque) -> bool {
    if !o.code {
        return true;
    }
    let prog = o.prog.as_deref().unwrap_or("");
    if !is_lang_code(prog) {
        return true;
    }
    if starts_program_re().is_match(&strip_code_strings(&o.text)) {
        return true;
    }
    matches!(prog, "perl" | "ruby" | "php") && o.text.contains('`')
}

pub fn code_writes(code: &str) -> bool {
    static STDOUT_W: OnceLock<Regex> = OnceLock::new();
    static WRITE_CALL: OnceLock<Regex> = OnceLock::new();
    static OPEN_WRITE: OnceLock<Regex> = OnceLock::new();

    let cleaned = STDOUT_W
        .get_or_init(|| Regex::new(r"\b(process\.)?(stdout|stderr)\.write\s*\(").expect("stdout_w"))
        .replace_all(code, "");
    let wc = WRITE_CALL.get_or_init(|| {
        Regex::new(r"(?i)\b(write\w*|append\w*|createWriteStream|copy\w*|cp(Sync)?|rename\w*|move\w*|unlink\w*|rm\w*|mkdir\w*|makedirs|mkdtemp\w*|symlink\w*|link(Sync)?|truncate\w*|chmod\w*|chown\w*|lchown\w*|utimes\w*|lutimes\w*|remove\w*|replace|touch|dump\w*|save\w*|delete\w*|del)\s*\(").expect("write_call")
    });
    let ow = OPEN_WRITE.get_or_init(|| {
        Regex::new(r#"(?i)\bopen(Sync)?\s*\([^)]*['"`][wax+>]"#).expect("open_write")
    });
    wc.is_match(&cleaned) || ow.is_match(&cleaned) || starts_program_re().is_match(&cleaned)
}

pub fn may_write(o: &Opaque) -> bool {
    if !o.code {
        return true;
    }
    let prog = o.prog.as_deref().unwrap_or("");
    if matches!(prog, "sed" | "gsed") {
        static SED_W: OnceLock<Regex> = OnceLock::new();
        let re = SED_W.get_or_init(|| Regex::new(r"(^|[;{}\s\d$/])[wWe](\s|$)|/[gpIiMm\d]*[we](\s|$|;)").expect("sed_w"));
        return re.is_match(&o.text);
    }
    if matches!(prog, "awk" | "gawk" | "mawk" | "nawk") {
        static AWK_W: OnceLock<Regex> = OnceLock::new();
        let re = AWK_W.get_or_init(|| Regex::new(r"[>|]|system\s*\(").expect("awk_w"));
        return re.is_match(&o.text);
    }
    !is_lang_code(prog)
        || code_writes(&o.text)
        || (matches!(prog, "perl" | "ruby" | "php") && (o.text.contains('`') || o.text.contains('>')))
}

fn unit_matches(shape: &Shape, unit: &Unit) -> bool {
    if unit.prog.is_empty() {
        return false;
    }
    if !unit.progs.iter().any(|p| same_program(&shape.prog, p)) {
        return false;
    }
    for p in &shape.writes {
        if !unit
            .redirects
            .iter()
            .any(|r| output_redirect(r) && word_eq(p, &r.word))
        {
            return false;
        }
    }
    let cmdlet = is_cmdlet_name(&unit.prog) || is_cmdlet_name(&shape.prog);
    let alias = group_of(&unit.prog).is_some();
    let args = &unit.args;

    let mut k = 0usize;
    if unit.prog == "git" {
        while k < args.len() && is_opt_word(&args[k].alt) {
            k += if is_git_value_opt(&args[k].alt) { 2 } else { 1 };
        }
    }
    let pos_indices: Vec<usize> = (k..args.len())
        .filter(|&idx| !is_opt_word(&args[idx].alt))
        .collect();

    // `git add --dry-run` / `-n` changes nothing unless the shape itself names it.
    if unit.prog == "git"
        && pos_indices
            .first()
            .is_some_and(|&idx| args[idx].alt.eq_ignore_ascii_case("add"))
        && !shape.options.iter().any(|o| o == "--dry-run" || o == "-n")
    {
        let add_at = pos_indices[0];
        for a_word in args.iter().skip(add_at + 1) {
            let a = a_word.alt.as_str();
            if a == "--" {
                break;
            }
            let combined_n = a.starts_with('-')
                && a.len() >= 2
                && a[1..].chars().all(|c| c.is_ascii_alphabetic())
                && !is_pascal_ps_opt(a)
                && a[1..].contains('n');
            if a == "--dry-run" || a == "-n" || combined_n {
                return false;
            }
        }
    }

    for (i, pat) in shape.positional.iter().enumerate() {
        let Some(&idx) = pos_indices.get(i) else {
            return false;
        };
        if !word_eq(pat, &args[idx]) {
            return false;
        }
    }
    for o in &shape.options {
        if !option_in(shape, o, args, cmdlet, alias) {
            return false;
        }
    }

    let js_runner = matches!(
        unit.prog.as_str(),
        "node" | "nodejs" | "bun" | "deno" | "tsx" | "ts-node"
    );
    let cw = if js_runner && !shape.required.is_empty() {
        code_word_indices(&unit.prog, args)
    } else {
        HashSet::new()
    };

    static MOD_PAT_RE: OnceLock<Regex> = OnceLock::new();
    static LOADER_RE: OnceLock<Regex> = OnceLock::new();
    let mod_re = MOD_PAT_RE.get_or_init(|| Regex::new(r"(?i)\.(m?c?js|ts)").expect("mod_pat"));
    let loader_re = LOADER_RE
        .get_or_init(|| Regex::new(r"\b(import|require|createRequire|eval|Function|vm)\b").expect("loader"));

    for r in &shape.required {
        let mod_pat = js_runner && mod_re.is_match(r);
        let matched = args.iter().enumerate().any(|(idx, w)| {
            if !word_eq(r, w) {
                return false;
            }
            if !mod_pat || !cw.contains(&idx) {
                return true;
            }
            let stripped = strip_code_strings(&w.alt);
            let stripped_word = Word {
                text: stripped.clone(),
                alt: stripped.clone(),
                quoted: false,
                subs: Vec::new(),
                blocks: 0,
            };
            if word_eq(r, &stripped_word) {
                return true;
            }
            loader_re.is_match(&stripped) || starts_program_re().is_match(&stripped)
        });
        if !matched {
            return false;
        }
    }

    true
}

fn tokens_of(text: &str) -> Vec<Word> {
    let split_into = |s: &str, set: &mut HashSet<String>| {
        for part in s.split(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '\'' | '"' | '`' | ',' | ';' | '(' | ')' | '[' | ']' | '{' | '}' | '|' | '&' | '<' | '>'
                )
        }) {
            if !part.is_empty() {
                set.insert(part.to_string());
            }
        }
    };
    let mut all = HashSet::new();
    split_into(text, &mut all);
    let no_esc: String = text.chars().filter(|&c| c != '`' && c != '^').collect();
    split_into(&no_esc, &mut all);

    // Strip `\` followed by non-whitespace.
    let chars: Vec<char> = text.chars().collect();
    let mut no_bs = String::with_capacity(text.len());
    for (idx, &ch) in chars.iter().enumerate() {
        if ch == '\\' && chars.get(idx + 1).is_some_and(|n| !n.is_whitespace()) {
            continue;
        }
        no_bs.push(ch);
    }
    split_into(&no_bs, &mut all);

    all.into_iter()
        .map(|x| Word {
            text: x.clone(),
            alt: x,
            quoted: false,
            subs: Vec::new(),
            blocks: 0,
        })
        .collect()
}

fn opaque_matches(shape: &Shape, tokens: &[Word], text: &str) -> bool {
    if !tokens
        .iter()
        .any(|w| same_program(&shape.prog, &prog_name_of(&w.text)))
    {
        return false;
    }
    if !shape.writes.is_empty() && !output_redirect_text(text) {
        return false;
    }
    let cmdlet = is_cmdlet_name(&shape.prog);
    let alias = group_of(&shape.prog).is_some();
    for p in &shape.positional {
        if !tokens.iter().any(|w| word_eq(p, w)) {
            return false;
        }
    }
    for o in &shape.options {
        if !option_in(shape, o, tokens, cmdlet, alias) {
            return false;
        }
    }
    for r in &shape.required {
        if !tokens.iter().any(|w| word_eq(r, w)) {
            return false;
        }
    }
    true
}

pub fn right_of(u: &Unit) -> Unit {
    if !u.assign {
        return u.clone();
    }
    let right: Vec<Word> = if u.args.first().is_some_and(|w| w.alt == "=") {
        u.args[1..].to_vec()
    } else if !u.args.is_empty() && is_ps_assign_eq(&u.first) {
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

    let is_cmd = right.len() > 1
        || (right.len() == 1
            && !right[0].quoted
            && right[0]
                .alt
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic())
            && right[0]
                .alt
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-')));
    if is_cmd {
        let mut progs = Vec::new();
        let pt = prog_name_of(&right[0].text);
        let pa = prog_name_of(&right[0].alt);
        if !pt.is_empty() {
            progs.push(pt.clone());
        }
        if !pa.is_empty() && !progs.contains(&pa) {
            progs.push(pa.clone());
        }
        Unit {
            progs,
            prog: if !pa.is_empty() { pa } else { pt },
            first: right[0].text.clone(),
            first_quoted: right[0].quoted,
            args: right[1..].to_vec(),
            redirects: u.redirects.clone(),
            src: u.src.clone(),
            cwd: u.cwd.clone(),
            via: u.via.clone(),
            ..Default::default()
        }
    } else {
        Unit {
            redirects: u.redirects.clone(),
            src: u.src.clone(),
            cwd: u.cwd.clone(),
            via: u.via.clone(),
            ..Default::default()
        }
    }
}

struct PathWord {
    word: Word,
    write: bool,
    redirect: bool,
    from: Option<Option<String>>,
}

fn path_words(unit: &Unit, skip_code: bool, home_dir: &str, is_win: bool) -> Vec<PathWord> {
    let ut = unit_write_targets(
        unit,
        WriteTargetOpts {
            include_generic_out: true,
            ..Default::default()
        },
        |w, c| place_word(w, c, home_dir, is_win),
    );
    let code_idx = if skip_code && !unit.prog.is_empty() {
        code_word_indices(&unit.prog, &unit.args)
    } else {
        HashSet::new()
    };
    let code_texts_set: HashSet<&str> = code_idx
        .iter()
        .filter_map(|&idx| unit.args.get(idx).map(|w| w.text.as_str()))
        .collect();
    let mut out = Vec::new();
    for t in ut.targets {
        out.push(PathWord {
            word: t.word,
            write: true,
            redirect: t.kind == "redirect",
            from: t.from,
        });
    }
    for r in ut.reads {
        if !code_texts_set.contains(r.text.as_str()) {
            out.push(PathWord {
                word: r,
                write: false,
                redirect: false,
                from: None,
            });
        }
    }
    out
}

struct LineWritePath {
    abs: Option<String>,
    rel: Option<String>,
}

struct LineWrites {
    texts: Vec<String>,
    paths: Vec<LineWritePath>,
}

fn line_writes(o: &Opaque, assigns: &[Assign], home_dir: &str, is_win: bool) -> Option<LineWrites> {
    let unit = o.unit.as_ref()?;
    let u = right_of(unit);
    if has_var_text(&u.first) {
        return None;
    }
    let written: Vec<PathWord> = path_words(&u, true, home_dir, is_win)
        .into_iter()
        .filter(|pw| {
            pw.write
                && !(pw.redirect && is_null_device(&pw.word.alt))
                && (has_var_text(&pw.word.text) || pw.word.text.contains(NUL))
        })
        .collect();

    static VAR_NAMES_RE: OnceLock<Regex> = OnceLock::new();
    let var_re = VAR_NAMES_RE.get_or_init(|| {
        Regex::new(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%").expect("var_names")
    });

    let mut texts = Vec::new();
    let mut paths = Vec::new();

    for pw in written {
        let text = pw.word.text.as_str();
        texts.push(sub_shown(text));
        texts.extend(pw.word.subs.iter().cloned());

        let mut names = Vec::new();
        let mut seen_n = HashSet::new();
        for caps in var_re.captures_iter(text) {
            if let Some(m) = caps.get(1).or_else(|| caps.get(2)) {
                let s = m.as_str().to_string();
                if seen_n.insert(s.clone()) {
                    names.push(s);
                }
            }
        }

        let mut forms: Vec<String> = if text.contains(NUL) {
            Vec::new()
        } else {
            vec![text.to_string()]
        };

        for name in &names {
            let mut vals: Vec<(Option<&str>, &str)> = Vec::new();
            for a in assigns {
                for (k, x) in a.names.iter().enumerate() {
                    if x.eq_ignore_ascii_case(name) {
                        let v = a.vals.get(k).and_then(|opt| opt.as_ref()).map(|av| av.text.as_str());
                        vals.push((v, a.src.as_str()));
                    }
                }
            }
            for &(v, src) in &vals {
                if let Some(vt) = v {
                    if !has_var_text(vt) {
                        texts.push(vt.to_string());
                        continue;
                    }
                }
                texts.push(src.to_string());
            }
            let plain_vals: Vec<&str> = vals
                .iter()
                .filter_map(|&(v, _)| v)
                .filter(|vt| !has_var_text(vt) && !vt.contains(NUL))
                .collect();
            if vals.is_empty() || plain_vals.len() < vals.len() {
                forms.clear();
            }
            let esc = regex::escape(name);
            let mut next_forms = Vec::new();
            for f in &forms {
                for &pv in &plain_vals {
                    let replaced = replace_var_in_form(f, &esc, pv);
                    next_forms.push(replaced);
                    if next_forms.len() >= 20 {
                        break;
                    }
                }
                if next_forms.len() >= 20 {
                    break;
                }
            }
            forms = next_forms;
        }

        for f in forms {
            if let Some(abs) = place_word(&f, u.cwd.as_deref(), home_dir, is_win) {
                paths.push(LineWritePath {
                    abs: Some(abs),
                    rel: None,
                });
            } else if !f.is_empty() && !has_var_text(&f) && !f.contains(NUL) {
                paths.push(LineWritePath {
                    abs: None,
                    rel: Some(f),
                });
            }
        }
    }

    Some(LineWrites { texts, paths })
}

pub fn replace_var_in_form(form: &str, escaped_name: &str, value: &str) -> String {
    let re_br = Regex::new(&format!(r"(?i)\$\{{{escaped_name}\}}")).expect("re_br");
    let re_pct = Regex::new(&format!(r"(?i)%{escaped_name}%")).expect("re_pct");
    let re_sh = Regex::new(&format!(r"(?i)\${escaped_name}")).expect("re_sh");

    let s = re_br.replace_all(form, |_c: &regex::Captures| value.to_string());
    let s = re_pct.replace_all(&s, |_c: &regex::Captures| value.to_string());
    // Replace `$name` only when not followed by `[A-Za-z0-9_]`.
    let mut out = String::with_capacity(s.len());
    let mut last = 0usize;
    for m in re_sh.find_iter(&s) {
        let after = s[m.end()..].as_bytes().first().copied();
        if after.is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_') {
            continue;
        }
        out.push_str(&s[last..m.start()]);
        out.push_str(value);
        last = m.end();
    }
    out.push_str(&s[last..]);
    out
}

fn block_var(word: &str, assigns: &[Assign]) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)").expect("bvar"));
    let Some(caps) = re.captures(word) else {
        return false;
    };
    let low = caps[1].to_ascii_lowercase();
    let recs: Vec<&Assign> = assigns
        .iter()
        .filter(|a| a.names.iter().any(|x| x.to_ascii_lowercase() == low))
        .collect();
    !recs.is_empty() && recs.iter().all(|a| a.block)
}

struct GitTarget {
    dir: Option<String>,
    git_dir: Option<String>,
    sub: String,
    rest: Vec<Word>,
}

fn git_target(unit: &Unit, line: &str, home_dir: &str, is_win: bool) -> Option<GitTarget> {
    static GIT_ENV: OnceLock<Regex> = OnceLock::new();
    if GIT_ENV
        .get_or_init(|| Regex::new(r"\bGIT_(DIR|WORK_TREE|COMMON_DIR)\b").expect("git_env"))
        .is_match(line)
    {
        return None;
    }
    let mut dir = unit.cwd.clone();
    let mut git_dir = None;
    let a = &unit.args;
    let mut k = 0usize;
    while k < a.len() && is_opt_word(&a[k].alt) {
        let w = a[k].alt.as_str();
        if w == "-C"
            || w == "--git-dir"
            || w.starts_with("--git-dir=")
            || w == "--work-tree"
            || w.starts_with("--work-tree=")
        {
            let (val_opt, next_k) = if let Some(eq) = a[k].text.find('=') {
                if eq > 0 && a[k].text.starts_with("--") {
                    let v = unit
                        .git_vals
                        .get(&k)
                        .cloned()
                        .unwrap_or_else(|| a[k].text[eq + 1..].to_string());
                    (Some(v), k + 1)
                } else {
                    let v = unit
                        .git_vals
                        .get(&(k + 1))
                        .cloned()
                        .or_else(|| a.get(k + 1).map(|x| x.text.clone()));
                    (v, k + 2)
                }
            } else {
                let v = unit
                    .git_vals
                    .get(&(k + 1))
                    .cloned()
                    .or_else(|| a.get(k + 1).map(|x| x.text.clone()));
                (v, k + 2)
            };
            let v_str = val_opt?;
            if has_var_text(&v_str) || v_str.contains(NUL) {
                return None;
            }
            let at = place_word(&v_str, dir.as_deref(), home_dir, is_win)?;
            if w == "-C" || w.starts_with("--work-tree") {
                dir = Some(at);
            } else {
                git_dir = Some(at);
            }
            k = next_k;
        } else {
            k += if is_git_value_opt(w) { 2 } else { 1 };
        }
    }
    let sub = a
        .get(k)
        .map(|w| w.alt.to_ascii_lowercase())
        .unwrap_or_default();
    let rest = if k + 1 < a.len() {
        a[k + 1..].to_vec()
    } else {
        Vec::new()
    };
    if git_dir.is_some() || dir.is_some() {
        Some(GitTarget {
            dir,
            git_dir,
            sub,
            rest,
        })
    } else {
        None
    }
}

fn other_repo(unit: &Unit, roots: &[&str], line: &str, home_dir: &str, is_win: bool) -> bool {
    if roots.is_empty() {
        return false;
    }
    let Some(t) = git_target(unit, line, home_dir, is_win) else {
        return false;
    };
    let keys: Vec<String> = roots.iter().map(|r| norm_key(r, is_win)).collect();
    if t.git_dir.is_none() {
        if let Some(ref d) = t.dir {
            if keys.iter().any(|k| dir_within(d, k, is_win)) {
                return false;
            }
        }
    }
    let mine: Vec<String> = roots.iter().filter_map(|r| repo_of(r, is_win)).collect();
    let theirs = if let Some(ref gd) = t.git_dir {
        Some(common_dir_of(gd, is_win))
    } else {
        t.dir.as_deref().and_then(|d| repo_of(d, is_win))
    };
    if let Some(ref th) = theirs {
        if mine.contains(th) {
            return false;
        }
    }
    if t.sub == "push" {
        let root_urls: HashSet<String> = mine
            .iter()
            .flat_map(|g| remotes_of(g))
            .map(|u| url_key(&u))
            .collect();
        let is_root = |u: &str| -> bool {
            if root_urls.contains(&url_key(u)) {
                return true;
            }
            if is_remote_url(u) {
                return false;
            }
            if let Some(at) = place_word(u, t.dir.as_deref(), home_dir, is_win) {
                if keys.iter().any(|k| dir_within(&at, k, is_win)) {
                    return true;
                }
                if let Some(r) = repo_of(&at, is_win) {
                    if mine.contains(&r) {
                        return true;
                    }
                }
            }
            false
        };
        let named: Vec<&str> = t
            .rest
            .iter()
            .filter(|w| !is_opt_word(&w.alt) && !has_var_text(&w.text))
            .map(|w| w.alt.as_str())
            .collect();
        if let Some(ref th) = theirs {
            if remotes_of(th).iter().any(|u| is_root(u)) {
                return false;
            }
        }
        if named.iter().any(|u| is_root(u)) {
            return false;
        }
    }
    true
}

// ── commandWritesFromParsed (used by skills guard) ──────────────────────────

#[derive(Debug, Clone)]
pub struct VarWord {
    pub text: String,
    pub cwd: Option<String>,
    pub sub: bool,
    pub subs: Vec<String>,
    pub pipe_from: Vec<String>,
    pub via: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct VarProg {
    pub text: String,
    pub args: Vec<String>,
    pub via: Vec<String>,
    pub call_op: bool,
    pub pipe_from: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct FedEntry {
    pub prog: String,
    pub pipe_from: Vec<String>,
    pub cwd: Option<String>,
}

#[derive(Debug, Clone)]
pub struct BlockCall {
    pub args: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct CdTarget {
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct CodeEntry {
    pub text: String,
    pub cwd: Option<String>,
}

#[derive(Debug, Clone)]
pub struct WordEntry {
    pub text: String,
    pub alt: String,
    pub abs: Vec<String>,
    pub script: bool,
    pub dir_opt: bool,
    pub src: String,
}

#[derive(Debug, Clone)]
pub struct CommandWrites {
    pub paths: Vec<String>,
    pub rels: Vec<String>,
    pub var_words: Vec<VarWord>,
    pub var_progs: Vec<VarProg>,
    pub fed: Vec<FedEntry>,
    pub block_calls: Vec<BlockCall>,
    pub cd_targets: Vec<CdTarget>,
    pub codes: Vec<CodeEntry>,
    pub others: Vec<String>,
    pub assigns: Vec<Assign>,
    pub words: Vec<WordEntry>,
    pub cwds: Vec<Option<String>>,
}

fn is_block_taker(prog: &str) -> bool {
    matches!(
        prog,
        "foreach-object"
            | "%"
            | "where-object"
            | "?"
            | "sort-object"
            | "group-object"
            | "select-object"
            | "measure-object"
            | "invoke-command"
            | "icm"
            | "start-job"
            | "start-threadjob"
            | "measure-command"
            | "trace-command"
            | "foreach"
            | "where"
    )
}

pub fn command_writes_from_parsed(
    parsed: &ParsedCommand,
    cwd: Option<&str>,
    home_dir: &str,
    is_win: bool,
) -> CommandWrites {
    static DIR_OPT: OnceLock<Regex> = OnceLock::new();
    static VAR_ONLY: OnceLock<Regex> = OnceLock::new();
    static CD_OPT: OnceLock<Regex> = OnceLock::new();
    static SH_C: OnceLock<Regex> = OnceLock::new();
    let dir_opt_re = DIR_OPT.get_or_init(|| {
        Regex::new(r"(?i)^(-C|--git-dir|--work-tree|--cwd|--directory|--prefix|--root|-WorkingDirectory|-wd)(=|$)").expect("dir_opt")
    });
    let var_only_re = VAR_ONLY.get_or_init(|| {
        Regex::new(r#"^"?(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|%[^%\s]+%)"?$"#).expect("var_only")
    });
    let cd_opt_re = CD_OPT
        .get_or_init(|| Regex::new(r"(?i)^(/d|-L|-P|--|-Path|-LiteralPath)$").expect("cd_opt"));
    let sh_c_re = SH_C.get_or_init(|| Regex::new(r"^-[a-zA-Z]*c[a-zA-Z]*$").expect("sh_c"));

    let mut paths = Vec::new();
    let mut rels = Vec::new();
    let mut var_words = Vec::new();
    let mut var_progs = Vec::new();
    let mut fed = Vec::new();
    let mut block_calls = Vec::new();
    let mut cd_targets = Vec::new();
    let mut words = Vec::new();
    let mut led: HashSet<String> = HashSet::new();

    for u in &parsed.units {
        if u.assign || u.func_decl {
            continue;
        }
        if is_cd(&u.prog) {
            let rest: Vec<&Word> = u.args.iter().filter(|w| !cd_opt_re.is_match(&w.alt)).collect();
            if rest.len() == 1 {
                let t = rest[0].text.as_str();
                if t.contains(NUL) || has_var_text(t) {
                    cd_targets.push(CdTarget { text: sub_shown(t) });
                }
            }
        }
        let two = u
            .args
            .first()
            .map(|a| format!("{} {}", u.prog, a.alt.to_ascii_lowercase()))
            .unwrap_or_default();
        let front = !u.prog.is_empty()
            && (is_cd(&u.prog) || is_wrapper(&u.prog) || is_wrapper2(&two));
        let mut real = !front && (u.prog.is_empty() || !is_not_a_program(&u.prog));
        if real {
            if let Some(last) = u.via.last() {
                if is_wrapper(last) || is_wrapper2(last) || last == "find -exec" {
                    let key = format!("{}\n{}", u.src, u.via.join("\n"));
                    if !led.insert(key) {
                        real = false;
                    }
                }
            }
        }

        if real && !u.prog.is_empty() && var_only_re.is_match(&u.first) {
            var_progs.push(VarProg {
                text: u.first.clone(),
                args: u.args.iter().map(|w| sub_shown(&w.text)).collect(),
                via: u.via.clone(),
                call_op: u.call_op,
                pipe_from: u.pipe_from.clone(),
            });
        }

        let wt = unit_write_targets(
            u,
            WriteTargetOpts {
                include_generic_out: true,
                ..Default::default()
            },
            |w, c| place_word(w, c, home_dir, is_win),
        );
        if real && !u.prog.is_empty() && wt.fed {
            fed.push(FedEntry {
                prog: u.prog.clone(),
                pipe_from: u.pipe_from.clone(),
                cwd: u.cwd.clone(),
            });
        }

        let block_run = real
            && !u.prog.is_empty()
            && var_only_re.is_match(&u.first)
            && block_var(&u.first, &parsed.assigns);
        if block_run {
            block_calls.push(BlockCall {
                args: u.args.iter().map(|w| sub_shown(&w.text)).collect(),
            });
        }

        let mut script = !u.prog.is_empty() && is_runner_name(&u.prog);
        let coded = script
            && (!code_texts(&u.prog, &u.args).is_empty()
                || u.args.iter().any(|w| {
                    (is_sh_name(&u.prog) && sh_c_re.is_match(&w.alt))
                        || is_pwsh_command_opt(&w.alt)
                        || is_pwsh_encoded_opt(&w.alt)
                }));
        let dir_opt = u.args.iter().any(|w| dir_opt_re.is_match(&w.alt));

        let mut pws: Vec<PathWord> = Vec::new();
        for t in wt.targets {
            pws.push(PathWord {
                word: t.word,
                write: true,
                redirect: t.kind == "redirect",
                from: t.from,
            });
        }
        for r in wt.reads {
            pws.push(PathWord {
                word: r,
                write: false,
                redirect: false,
                from: None,
            });
        }

        for pw in pws {
            let redirect = pw.redirect;
            if front {
                if !redirect {
                    continue;
                }
            } else if !real {
                continue;
            }
            if redirect && is_null_device(&pw.word.alt) {
                continue;
            }
            if !redirect && is_block_taker(&u.prog) && pw.word.text == "\0" && pw.word.blocks == 1 {
                continue;
            }
            if !redirect && block_run {
                continue;
            }
            let ran = script && !redirect && !pw.write;
            if ran {
                script = false;
            }
            let text = pw.word.text.as_str();
            let base_cwd = match &pw.from {
                Some(opt) => opt.as_deref(),
                None => u.cwd.as_deref(),
            };
            let sub = text.contains(NUL);
            let abs = if sub || has_var_text(text) {
                Vec::new()
            } else {
                let mut list = Vec::new();
                if let Some(p) = place_word(text, base_cwd, home_dir, is_win) {
                    list.push(p);
                }
                if let Some(p) = place_word(&pw.word.alt, base_cwd, home_dir, is_win) {
                    list.push(p);
                }
                dedup_strings(list)
            };
            if !abs.is_empty() {
                words.push(WordEntry {
                    text: text.to_string(),
                    alt: pw.word.alt.clone(),
                    abs: abs.clone(),
                    script: ran && !coded,
                    dir_opt,
                    src: u.src.clone(),
                });
            }
            if !pw.write {
                continue;
            }
            if !abs.is_empty() {
                paths.extend(abs);
            } else if sub || has_var_text(text) {
                var_words.push(VarWord {
                    text: sub_shown(text),
                    cwd: base_cwd.map(str::to_string),
                    sub,
                    subs: pw.word.subs.clone(),
                    pipe_from: u.pipe_from.clone(),
                    via: u.via.clone(),
                });
            } else if !pw.word.alt.is_empty() && !has_var_text(&pw.word.alt) {
                rels.push(pw.word.alt.clone());
            }
        }
    }

    let codes = parsed
        .opaque
        .iter()
        .filter(|o| o.code)
        .map(|o| CodeEntry {
            text: o.text.clone(),
            cwd: o.cwd.clone(),
        })
        .collect();
    let others = parsed
        .opaque
        .iter()
        .filter(|o| !o.code && !o.line)
        .map(|o| o.text.clone())
        .collect();
    let mut cwds: Vec<Option<String>> = Vec::new();
    let root_cwd = cwd.map(|c| resolve_path_str(c, None, is_win));
    cwds.push(root_cwd);
    for u in &parsed.units {
        if !cwds.contains(&u.cwd) {
            cwds.push(u.cwd.clone());
        }
    }

    CommandWrites {
        paths,
        rels,
        var_words,
        var_progs,
        fed,
        block_calls,
        cd_targets,
        codes,
        others,
        assigns: parsed.assigns.clone(),
        words,
        cwds,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn match_operation(
    op: &Operation,
    parsed: Option<&ParsedCommand>,
    git_parsed: Option<&ParsedCommand>,
    items: &[ProhibitionItem],
    root: Option<&str>,
    home: Option<&str>,
    home_dir: &str,
    is_win: bool,
) -> Vec<ProhibitionHit> {
    if items.is_empty() {
        return Vec::new();
    }
    let mut hits = Vec::new();

    if op.kind == "write" || op.kind == "read" {
        for item in items {
            if item.paths.is_empty() {
                continue;
            }
            if op.kind == "read" && !item.reads {
                continue;
            }
            for p in &op.paths {
                if let Some(pat) = item
                    .paths
                    .iter()
                    .find(|x| path_matches(x, Some(p), root, None, home_dir, is_win))
                {
                    hits.push(ProhibitionHit {
                        id: item.id.clone(),
                        text: item.text.clone(),
                        builtin: item.builtin,
                        kind: "path".to_string(),
                        pattern: pat.clone(),
                        path: Some(shown_path(p, root, is_win)),
                        unit: None,
                        opaque: false,
                        reads: false,
                    });
                    break;
                }
            }
        }
        return hits;
    }

    if op.kind != "command" {
        return hits;
    }
    let cmd_str = op.command.as_deref().unwrap_or("");
    let owned_parsed;
    let p = match parsed {
        Some(existing) => existing,
        None => {
            owned_parsed = parse_command(
                cmd_str,
                op.dialect.as_deref().unwrap_or("both"),
                op.cwd.as_deref(),
                false,
                &op.vars,
                home_dir,
                is_win,
            );
            &owned_parsed
        }
    };

    let opaque_tokens: Vec<Vec<Word>> = p.opaque.iter().map(|o| tokens_of(&o.text)).collect();
    let mut resolved_git_owned: Option<ParsedCommand> = None;
    let roots_vec: Vec<&str> = [root, home].into_iter().flatten().collect();

    for item in items {
        let mut hit: Option<ProhibitionHit> = None;
        for line in &item.commands {
            let Some(shape) = parse_shape(line, home_dir, is_win) else {
                continue;
            };
            let candidate_units: &[Unit] = if shape.prog == "git" {
                if let Some(gp) = git_parsed {
                    if gp.units.len() == p.units.len() {
                        &gp.units
                    } else {
                        &p.units
                    }
                } else {
                    if resolved_git_owned.is_none() {
                        resolved_git_owned = Some(parse_command(
                            cmd_str,
                            op.dialect.as_deref().unwrap_or("both"),
                            op.cwd.as_deref(),
                            true,
                            &op.vars,
                            home_dir,
                            is_win,
                        ));
                    }
                    let gp = resolved_git_owned.as_ref().expect("resolved git");
                    if gp.units.len() == p.units.len() {
                        &gp.units
                    } else {
                        &p.units
                    }
                }
            } else {
                &p.units
            };

            if let Some(u) = candidate_units.iter().find(|x| {
                unit_matches(&shape, x)
                    && !(shape.prog == "git" && other_repo(x, &roots_vec, cmd_str, home_dir, is_win))
            }) {
                hit = Some(ProhibitionHit {
                    id: item.id.clone(),
                    text: item.text.clone(),
                    builtin: item.builtin,
                    kind: "command".to_string(),
                    pattern: line.clone(),
                    path: None,
                    unit: Some(HitUnit {
                        text: u.src.clone(),
                        via: u.via.join(" › "),
                    }),
                    opaque: false,
                    reads: false,
                });
                break;
            }

            if let Some((idx, o)) = p
                .opaque
                .iter()
                .enumerate()
                .find(|(idx, x)| runs_programs(x) && opaque_matches(&shape, &opaque_tokens[*idx], &x.text))
            {
                let _ = idx;
                hit = Some(ProhibitionHit {
                    id: item.id.clone(),
                    text: item.text.clone(),
                    builtin: item.builtin,
                    kind: "command".to_string(),
                    pattern: line.clone(),
                    path: None,
                    unit: Some(HitUnit {
                        text: o.text.chars().take(400).collect(),
                        via: o.via.join(" › "),
                    }),
                    opaque: true,
                    reads: false,
                });
                break;
            }
        }

        if hit.is_none() && !item.paths.is_empty() {
            'outer: for unit in &p.units {
                let u = right_of(unit);
                for pw in path_words(&u, true, home_dir, is_win) {
                    if !pw.write && !item.reads {
                        continue;
                    }
                    let from_cwd = match &pw.from {
                        Some(opt) => opt.as_deref(),
                        None => u.cwd.as_deref(),
                    };
                    let abs = place_word(&pw.word.text, from_cwd, home_dir, is_win);
                    let rel = if abs.is_some() {
                        None
                    } else {
                        Some(pw.word.alt.as_str())
                    };
                    if abs.is_none() && rel.is_none_or(|r| r.is_empty() || has_var_text(r)) {
                        continue;
                    }
                    if let Some(pat) = item
                        .paths
                        .iter()
                        .find(|x| path_matches(x, abs.as_deref(), root, rel, home_dir, is_win))
                    {
                        hit = Some(ProhibitionHit {
                            id: item.id.clone(),
                            text: item.text.clone(),
                            builtin: item.builtin,
                            kind: "path".to_string(),
                            pattern: pat.clone(),
                            path: Some(
                                abs.as_deref()
                                    .map(|a| shown_path(a, root, is_win))
                                    .unwrap_or_else(|| rel.unwrap_or("").to_string()),
                            ),
                            unit: Some(HitUnit {
                                text: u.src.clone(),
                                via: u.via.join(" › "),
                            }),
                            opaque: false,
                            reads: false,
                        });
                        break 'outer;
                    }
                }
            }

            let mut focus: HashMap<usize, String> = HashMap::new();
            if hit.is_none() && !item.reads {
                'outer2: for (idx, x) in p.opaque.iter().enumerate() {
                    if !x.line {
                        continue;
                    }
                    let lw = line_writes(x, &p.assigns, home_dir, is_win);
                    let focused_text = match &lw {
                        Some(w) => w.texts.join("\n"),
                        None => x.text.clone(),
                    };
                    focus.insert(idx, focused_text);
                    if let Some(w) = lw {
                        for lp in &w.paths {
                            if let Some(pat) = item.paths.iter().find(|pp| {
                                path_matches(
                                    pp,
                                    lp.abs.as_deref(),
                                    root,
                                    lp.rel.as_deref(),
                                    home_dir,
                                    is_win,
                                )
                            }) {
                                hit = Some(ProhibitionHit {
                                    id: item.id.clone(),
                                    text: item.text.clone(),
                                    builtin: item.builtin,
                                    kind: "path".to_string(),
                                    pattern: pat.clone(),
                                    path: Some(
                                        lp.abs
                                            .as_deref()
                                            .map(|a| shown_path(a, root, is_win))
                                            .unwrap_or_else(|| lp.rel.clone().unwrap_or_default()),
                                    ),
                                    unit: Some(HitUnit {
                                        text: x.text.chars().take(400).collect(),
                                        via: x.via.join(" › "),
                                    }),
                                    opaque: false,
                                    reads: false,
                                });
                                break 'outer2;
                            }
                        }
                    }
                }
            }

            if hit.is_none() {
                for pat in &item.paths {
                    let Some(anchor) = anchor_of(pat) else {
                        continue;
                    };
                    let whole = !pat.contains('*') && !pat.contains('?');
                    if let Some((_, o)) = p.opaque.iter().enumerate().find(|(idx, x)| {
                        let txt = focus.get(idx).map(|s| s.as_str()).unwrap_or(&x.text);
                        (item.reads || may_write(x)) && text_has_anchor(txt, &anchor, whole)
                    }) {
                        hit = Some(ProhibitionHit {
                            id: item.id.clone(),
                            text: item.text.clone(),
                            builtin: item.builtin,
                            kind: "path".to_string(),
                            pattern: pat.clone(),
                            path: Some(anchor),
                            unit: Some(HitUnit {
                                text: o.text.chars().take(400).collect(),
                                via: o.via.join(" › "),
                            }),
                            opaque: true,
                            reads: item.reads,
                        });
                        break;
                    }
                }
            }
        }

        if let Some(h) = hit {
            hits.push(h);
        }
    }

    hits
}
