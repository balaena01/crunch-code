//! Whitelist-based command write-target classification and inline code string masking.
//! Mirrors `server/write-cmds.js`.

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;

use crate::types::{Redirect, Unit, Word};

pub fn is_null_device(s: &str) -> bool {
    s.eq_ignore_ascii_case("/dev/null")
        || s.eq_ignore_ascii_case("nul")
        || s.eq_ignore_ascii_case("$null")
}

pub fn is_write_all(name: &str) -> bool {
    matches!(
        name,
        "rm" | "del"
            | "erase"
            | "rd"
            | "rmdir"
            | "remove-item"
            | "ri"
            | "mkdir"
            | "md"
            | "touch"
            | "tee"
            | "mv"
            | "move"
            | "move-item"
            | "mi"
            | "ren"
            | "rename"
            | "rename-item"
            | "rni"
            | "truncate"
            | "shred"
            | "chmod"
            | "chown"
            | "chgrp"
            | "attrib"
            | "icacls"
            | "setfacl"
            | "chattr"
            | "cacls"
            | "xcacls"
            | "set-acl"
            | "takeown"
            | "mklink"
            | "split"
            | "clear-content"
            | "clc"
    )
}

pub fn is_write_last(name: &str) -> bool {
    matches!(
        name,
        "cp" | "copy" | "copy-item" | "cpi" | "xcopy" | "rsync" | "scp" | "ln" | "install"
    )
}

pub fn is_write_first(name: &str) -> bool {
    matches!(
        name,
        "new-item" | "ni" | "set-content" | "sc" | "add-content" | "ac" | "out-file"
    )
}

pub fn is_ps_pipe_writer(name: &str) -> bool {
    matches!(
        name,
        "remove-item"
            | "rm"
            | "del"
            | "ri"
            | "rd"
            | "rmdir"
            | "erase"
            | "copy-item"
            | "cp"
            | "copy"
            | "cpi"
            | "move-item"
            | "mv"
            | "move"
            | "mi"
            | "rename-item"
            | "ren"
            | "rni"
            | "clear-content"
            | "clc"
            | "set-content"
            | "sc"
            | "add-content"
            | "ac"
            | "out-file"
            | "new-item"
            | "ni"
    )
}

pub fn is_cmd_switches(name: &str) -> bool {
    matches!(
        name,
        "del" | "erase"
            | "rd"
            | "rmdir"
            | "md"
            | "mkdir"
            | "copy"
            | "xcopy"
            | "robocopy"
            | "move"
            | "ren"
            | "rename"
            | "attrib"
            | "icacls"
            | "mklink"
    )
}

pub fn is_read_git(sub: &str) -> bool {
    matches!(
        sub,
        "status"
            | "log"
            | "diff"
            | "show"
            | "blame"
            | "ls-files"
            | "ls-tree"
            | "grep"
            | "rev-parse"
            | "cat-file"
            | "describe"
            | "shortlog"
            | "whatchanged"
            | "annotate"
            | "rev-list"
            | "show-ref"
            | "for-each-ref"
            | "help"
            | "version"
            | "--version"
            | "check-ignore"
            | "check-attr"
            | "merge-base"
            | "name-rev"
            | "cherry"
            | "range-diff"
            | "count-objects"
            | "var"
            | "diff-tree"
            | "diff-index"
            | "diff-files"
            | "ls-remote"
    )
}

pub fn is_git_write_files(sub: &str) -> bool {
    matches!(sub, "checkout" | "restore" | "rm" | "mv" | "clean" | "reset")
}

pub fn is_git_value_opt(opt: &str) -> bool {
    matches!(
        opt,
        "-C" | "-c"
            | "--git-dir"
            | "--work-tree"
            | "--namespace"
            | "--exec-path"
            | "--config-env"
            | "--super-prefix"
            | "--attr-source"
    )
}

pub fn is_packager(name: &str) -> bool {
    matches!(name, "npm" | "pnpm" | "yarn" | "bun")
}

pub fn is_package_write(sub: &str) -> bool {
    matches!(
        sub,
        "install"
            | "i"
            | "add"
            | "remove"
            | "rm"
            | "r"
            | "uninstall"
            | "un"
            | "unlink"
            | "update"
            | "up"
            | "upgrade"
            | "ci"
            | "init"
            | "create"
            | "link"
            | "ln"
            | "prune"
            | "dedupe"
            | "ddp"
            | "version"
            | "pkg"
            | "set-script"
            | "import"
    )
}

pub fn ps_path_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^-(path|literalpath|lp|filepath|destination|outfile|newname)$")
            .expect("ps_path")
    })
}

pub fn ps_value_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^-(value|encoding|itemtype|type|name|filter|include|exclude|inputobject|delimiter|width|credential|stream|erroraction|ea|warningaction|informationaction|outvariable|pipelinevariable)$").expect("ps_value")
    })
}

pub fn write_value_opts_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(--out|--output|--output-file|--output-dir|--dest|--destination|--save|-outfile|-destination)$").expect("write_value_opts")
    })
}

/// Heuristic: does a command line look like PowerShell? Mirrors `PS_LOOK` in `server/write-cmds.js`.
pub fn looks_like_powershell(cmd: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"\b(Get|Set|New|Remove|Select|Where|ForEach|Test|Join|Split|Out|Write|Invoke|Copy|Move|Resolve|Measure|Sort|Format|Rename|ConvertTo|ConvertFrom|Compare|Start|Stop|Push|Pop)-(?:Item|Content|ChildItem|Location|Process|Path|Host|Output|Null|String|File|Object|WebRequest|RestMethod|CimInstance|PSDrive|FileHash|Date|Json|Table|List|Wide|Custom|Acl|NetTCPConnection)\b|\$_\b|\$PSItem\b|\$env:|\$LASTEXITCODE\b|\$ErrorActionPreference\b|-ErrorAction\b|-OutFile\b|-LiteralPath\b|@\(|@['\x22]\r?\n").expect("ps_look")
    });
    if re.is_match(cmd) {
        return true;
    }
    // Check `$var = ...` (not `==` or `=~`), without lookahead.
    static PS_VAR_EQ: OnceLock<Regex> = OnceLock::new();
    let ve = PS_VAR_EQ.get_or_init(|| Regex::new(r"\$[A-Za-z_]\w*\s*=").expect("ps_var_eq"));
    for m in ve.find_iter(cmd) {
        let after = cmd.as_bytes().get(m.end()).copied();
        if after != Some(b'=') && after != Some(b'~') {
            return true;
        }
    }
    false
}

#[derive(Debug, Clone)]
pub struct WriteTarget {
    pub word: Word,
    pub kind: &'static str,
    pub from: Option<Option<String>>,
}

#[derive(Debug, Clone)]
pub struct UnitTargets {
    pub targets: Vec<WriteTarget>,
    pub reads: Vec<Word>,
    pub fed: bool,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct WriteTargetOpts {
    pub include_git: bool,
    pub include_packages: bool,
    pub include_generic_out: bool,
}

fn opt_values(args: &[Word], re: &Regex) -> Vec<Word> {
    let mut got = Vec::new();
    for k in 0..args.len() {
        let w = &args[k];
        let eq = w.alt.find('=');
        let key = match eq {
            Some(pos) if pos > 0 && w.alt.starts_with("--") => &w.alt[..pos],
            _ => w.alt.as_str(),
        };
        if !re.is_match(key) {
            continue;
        }
        if let Some(pos) = eq {
            if pos > 0 && w.alt.starts_with("--") {
                let text = w
                    .text
                    .find('=')
                    .map(|teq| w.text[teq + 1..].to_string())
                    .unwrap_or_else(|| w.alt[pos + 1..].to_string());
                got.push(Word {
                    text,
                    alt: w.alt[pos + 1..].to_string(),
                    quoted: false,
                    subs: w.subs.clone(),
                    blocks: 0,
                });
                continue;
            }
        }
        if let Some(next) = args.get(k + 1) {
            got.push(next.clone());
        }
    }
    got
}

fn word_of(s: &str) -> Word {
    Word {
        text: s.to_string(),
        alt: s.to_string(),
        quoted: false,
        subs: Vec::new(),
        blocks: 0,
    }
}

fn is_cmd_switch_opt(alt: &str) -> bool {
    let Some(rest) = alt.strip_prefix('/') else {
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

pub fn unit_write_targets<F>(unit: &Unit, opts: WriteTargetOpts, place_word: F) -> UnitTargets
where
    F: Fn(&str, Option<&str>) -> Option<String>,
{
    let mut targets: Vec<WriteTarget> = Vec::new();
    let mut reads: Vec<Word> = Vec::new();
    let mut fed = false;

    for r in &unit.redirects {
        match r {
            Redirect { mode, word, .. } if mode == "write" => {
                if !is_null_device(&word.alt) {
                    targets.push(WriteTarget {
                        word: word.clone(),
                        kind: "redirect",
                        from: None,
                    });
                }
            }
            Redirect { word, .. } => reads.push(word.clone()),
        }
    }

    let name = unit.prog.as_str();
    if name.is_empty() {
        return UnitTargets {
            targets,
            reads,
            fed,
        };
    }
    let args = &unit.args;
    let cmd_switch = is_cmd_switches(name);
    let is_opt = |w: &Word| {
        w.alt.starts_with('-')
            || w.alt.starts_with("//")
            || (cmd_switch && is_cmd_switch_opt(&w.alt))
    };
    let via_xargs = unit.via.iter().any(|v| v == "xargs" || v == "parallel");

    let mut positional: Vec<Word> = Vec::new();
    let mut opt_eq_reads: Vec<Word> = Vec::new();
    let mut k = 0usize;
    while k < args.len() {
        let w = &args[k];
        if ps_value_re().is_match(&w.alt) || ps_path_re().is_match(&w.alt) {
            k += 2;
            continue;
        }
        if !is_opt(w) {
            positional.push(w.clone());
        } else if w.alt.starts_with("--") {
            if let Some(eq) = w.alt.find('=') {
                let text = w
                    .text
                    .find('=')
                    .map(|teq| w.text[teq + 1..].to_string())
                    .unwrap_or_else(|| w.alt[eq + 1..].to_string());
                opt_eq_reads.push(Word {
                    text,
                    alt: w.alt[eq + 1..].to_string(),
                    quoted: false,
                    subs: w.subs.clone(),
                    blocks: 0,
                });
            }
        }
        k += 1;
    }

    let add_targets = |list: &[Word],
                       kind: &'static str,
                       from: Option<Option<String>>,
                       targets: &mut Vec<WriteTarget>,
                       fed: &mut bool| {
        if list.is_empty() && via_xargs {
            *fed = true;
        }
        for w in list {
            targets.push(WriteTarget {
                word: w.clone(),
                kind,
                from: from.clone(),
            });
        }
    };

    let mut handled = false;
    let ps_paths = opt_values(args, ps_path_re());
    if !ps_paths.is_empty() && (is_write_all(name) || is_write_last(name) || is_write_first(name)) {
        handled = true;
        if name == "copy-item" || name == "cpi" {
            static DEST_RE: OnceLock<Regex> = OnceLock::new();
            static SRC_RE: OnceLock<Regex> = OnceLock::new();
            let dests = opt_values(
                args,
                DEST_RE.get_or_init(|| Regex::new(r"(?i)^-(destination|dest)$").expect("dest")),
            );
            let srcs = opt_values(
                args,
                SRC_RE.get_or_init(|| Regex::new(r"(?i)^-(path|literalpath|lp)$").expect("src")),
            );
            reads.extend(srcs);
            if !dests.is_empty() {
                add_targets(&dests, "writes", None, &mut targets, &mut fed);
            } else if let Some(last) = positional.last() {
                add_targets(std::slice::from_ref(last), "writes", None, &mut targets, &mut fed);
            } else if via_xargs || unit.piped {
                fed = true;
            }
        } else {
            add_targets(&ps_paths, "writes", None, &mut targets, &mut fed);
            static DEST_ONLY: OnceLock<Regex> = OnceLock::new();
            let has_dest = !opt_values(
                args,
                DEST_ONLY.get_or_init(|| Regex::new(r"(?i)^-destination$").expect("dest only")),
            )
            .is_empty();
            if (name == "move-item" || name == "mi") && !has_dest {
                if let Some(last) = positional.last() {
                    add_targets(std::slice::from_ref(last), "writes", None, &mut targets, &mut fed);
                }
            }
        }
    } else if name == "tar" {
        handled = true;
        static TAR_F: OnceLock<Regex> = OnceLock::new();
        static TAR_C: OnceLock<Regex> = OnceLock::new();
        static TAR_X: OnceLock<Regex> = OnceLock::new();
        static TAR_CR: OnceLock<Regex> = OnceLock::new();
        let f_vals = opt_values(
            args,
            TAR_F.get_or_init(|| Regex::new(r"^(-f|--file)$").expect("tar_f")),
        );
        for w in &f_vals {
            targets.push(WriteTarget {
                word: w.clone(),
                kind: "writes",
                from: None,
            });
        }
        let into = opt_values(
            args,
            TAR_C.get_or_init(|| Regex::new(r"^(-C|--directory)$").expect("tar_c")),
        );
        let x_re = TAR_X.get_or_init(|| Regex::new(r"^(-[a-zA-Z]*x|--extract|--get|x[a-zA-Z]*)$").expect("tar_x"));
        if args.iter().any(|w| x_re.is_match(&w.alt)) {
            targets.push(WriteTarget {
                word: into.first().cloned().unwrap_or_else(|| word_of(".")),
                kind: "writes",
                from: None,
            });
        }
        let cr_re = TAR_CR.get_or_init(|| Regex::new(r"^(-[a-zA-Z]*c|--create|c[a-zA-Z]*)$").expect("tar_cr"));
        if args.iter().any(|w| cr_re.is_match(&w.alt)) && f_vals.is_empty() {
            add_targets(&positional, "writes", None, &mut targets, &mut fed);
        } else {
            reads.extend(positional.iter().cloned());
        }
    } else if is_write_all(name) {
        handled = true;
        add_targets(&positional, "writes", None, &mut targets, &mut fed);
    } else if is_write_last(name) {
        handled = true;
        static TDIR: OnceLock<Regex> = OnceLock::new();
        let tdir = opt_values(
            args,
            TDIR.get_or_init(|| Regex::new(r"^(-t|--target-directory)$").expect("tdir")),
        );
        if !tdir.is_empty() {
            add_targets(&tdir, "writes", None, &mut targets, &mut fed);
            reads.extend(positional.iter().cloned());
        } else if positional.len() > 1 {
            reads.extend(positional[..positional.len() - 1].iter().cloned());
            add_targets(
                &positional[positional.len() - 1..],
                "writes",
                None,
                &mut targets,
                &mut fed,
            );
        } else {
            add_targets(&positional, "writes", None, &mut targets, &mut fed);
        }
    } else if is_write_first(name) {
        handled = true;
        let first_slice = if positional.is_empty() {
            &[][..]
        } else {
            &positional[..1]
        };
        add_targets(first_slice, "writes", None, &mut targets, &mut fed);
        if positional.len() > 1 {
            reads.extend(positional[1..].iter().cloned());
        }
    } else if name == "robocopy" {
        handled = true;
        if let Some(p0) = positional.first() {
            reads.push(p0.clone());
        }
        if positional.len() >= 2 {
            add_targets(&positional[1..2], "writes", None, &mut targets, &mut fed);
        } else {
            add_targets(&[], "writes", None, &mut targets, &mut fed);
        }
    } else if name == "unzip" {
        handled = true;
        static UNZIP_D: OnceLock<Regex> = OnceLock::new();
        let d = opt_values(args, UNZIP_D.get_or_init(|| Regex::new(r"^-d$").expect("unzip_d")));
        targets.push(WriteTarget {
            word: d.first().cloned().unwrap_or_else(|| word_of(".")),
            kind: "writes",
            from: None,
        });
        reads.extend(positional.iter().cloned());
    } else if name == "patch" {
        handled = true;
        static PATCH_O: OnceLock<Regex> = OnceLock::new();
        let o = opt_values(
            args,
            PATCH_O.get_or_init(|| Regex::new(r"^(-o|--output|-d|--directory)$").expect("patch_o")),
        );
        targets.push(WriteTarget {
            word: o.first().cloned().unwrap_or_else(|| word_of(".")),
            kind: "writes",
            from: None,
        });
    } else if name == "dd" {
        handled = true;
        for w in args {
            if let Some(rest_alt) = w.alt.strip_prefix("of=") {
                let text = w
                    .text
                    .find('=')
                    .map(|idx| w.text[idx + 1..].to_string())
                    .unwrap_or_else(|| rest_alt.to_string());
                targets.push(WriteTarget {
                    word: Word {
                        text,
                        alt: rest_alt.to_string(),
                        quoted: false,
                        subs: w.subs.clone(),
                        blocks: 0,
                    },
                    kind: "writes",
                    from: None,
                });
            } else if let Some(rest_alt) = w.alt.strip_prefix("if=") {
                let text = w
                    .text
                    .find('=')
                    .map(|idx| w.text[idx + 1..].to_string())
                    .unwrap_or_else(|| rest_alt.to_string());
                reads.push(Word {
                    text,
                    alt: rest_alt.to_string(),
                    quoted: false,
                    subs: w.subs.clone(),
                    blocks: 0,
                });
            }
        }
    } else if (name == "sed" || name == "gsed")
        && args
            .iter()
            .any(|w| sed_in_place_re().is_match(&w.alt))
    {
        handled = true;
        static SED_SCRIPT: OnceLock<Regex> = OnceLock::new();
        let s_re = SED_SCRIPT.get_or_init(|| Regex::new(r"^(-e|--expression|-f|--file)(=|$)").expect("sed_s"));
        let has_script_opt = args.iter().any(|w| s_re.is_match(&w.alt));
        let slice = if has_script_opt {
            &positional[..]
        } else if positional.len() > 1 {
            &positional[1..]
        } else {
            &[][..]
        };
        add_targets(slice, "writes", None, &mut targets, &mut fed);
    } else if name == "perl" && args.iter().any(|w| perl_i_re().is_match(&w.alt)) {
        handled = true;
        static PERL_E: OnceLock<Regex> = OnceLock::new();
        let pe = PERL_E.get_or_init(|| Regex::new(r"^-[A-Za-z]*[eE]$").expect("perl_e"));
        let mut files = Vec::new();
        let mut idx = 0usize;
        while idx < args.len() {
            if pe.is_match(&args[idx].alt) {
                idx += 2;
                continue;
            }
            if !is_opt(&args[idx]) {
                files.push(args[idx].clone());
            }
            idx += 1;
        }
        add_targets(&files, "writes", None, &mut targets, &mut fed);
    } else if name == "sort" {
        static SORT_O: OnceLock<Regex> = OnceLock::new();
        let mut out = opt_values(
            args,
            SORT_O.get_or_init(|| Regex::new(r"^(-o|--output)$").expect("sort_o")),
        );
        for w in args {
            if w.alt.starts_with("-o") && w.alt.len() > 2 {
                out.push(Word {
                    text: w.text.get(2..).unwrap_or("").to_string(),
                    alt: w.alt[2..].to_string(),
                    quoted: false,
                    subs: w.subs.clone(),
                    blocks: 0,
                });
            }
        }
        if !out.is_empty() {
            handled = true;
            add_targets(&out, "writes", None, &mut targets, &mut fed);
        }
        reads.extend(positional.iter().cloned());
    } else if name == "uniq" {
        if positional.len() >= 2 {
            handled = true;
            reads.push(positional[0].clone());
            add_targets(&positional[1..2], "writes", None, &mut targets, &mut fed);
        } else {
            reads.extend(positional.iter().cloned());
        }
    } else if name == "find" {
        static FIND_FP: OnceLock<Regex> = OnceLock::new();
        let fprints = opt_values(
            args,
            FIND_FP.get_or_init(|| Regex::new(r"^-(fprint0?|fprintf|fls)$").expect("find_fp")),
        );
        let del = args.iter().any(|w| w.alt == "-delete");
        if del || !fprints.is_empty() {
            handled = true;
            if del {
                let mut roots = Vec::new();
                for w in args {
                    if w.alt.starts_with('-') || w.alt.starts_with('(') || w.alt.starts_with('!') {
                        break;
                    }
                    roots.push(w.clone());
                }
                if !roots.is_empty() {
                    add_targets(&roots, "writes", None, &mut targets, &mut fed);
                } else {
                    targets.push(WriteTarget {
                        word: word_of("."),
                        kind: "writes",
                        from: None,
                    });
                }
            }
            add_targets(&fprints, "writes", None, &mut targets, &mut fed);
        } else {
            reads.extend(positional.iter().cloned());
        }
    } else if name == "curl" {
        static CURL_O: OnceLock<Regex> = OnceLock::new();
        static CURL_D: OnceLock<Regex> = OnceLock::new();
        static CURL_R: OnceLock<Regex> = OnceLock::new();
        let out = opt_values(
            args,
            CURL_O.get_or_init(|| Regex::new(r"^(-o|--output)$").expect("curl_o")),
        );
        let dir = opt_values(
            args,
            CURL_D.get_or_init(|| Regex::new(r"^--output-dir$").expect("curl_d")),
        );
        let r_re = CURL_R.get_or_init(|| Regex::new(r"^(-[a-zA-Z]*O|--remote-name(-all)?)$").expect("curl_r"));
        let remote = args.iter().any(|w| r_re.is_match(&w.alt));
        if !out.is_empty() || remote {
            handled = true;
            add_targets(&out, "writes", None, &mut targets, &mut fed);
            if remote {
                targets.push(WriteTarget {
                    word: dir.first().cloned().unwrap_or_else(|| word_of(".")),
                    kind: "writes",
                    from: None,
                });
            }
        }
    } else if name == "wget" {
        handled = true;
        static WGET_O: OnceLock<Regex> = OnceLock::new();
        static WGET_P: OnceLock<Regex> = OnceLock::new();
        let o = opt_values(
            args,
            WGET_O.get_or_init(|| Regex::new(r"^(-O|--output-document)$").expect("wget_o")),
        );
        let d = opt_values(
            args,
            WGET_P.get_or_init(|| Regex::new(r"^(-P|--directory-prefix)$").expect("wget_p")),
        );
        if !o.is_empty() {
            add_targets(&o, "writes", None, &mut targets, &mut fed);
        } else {
            targets.push(WriteTarget {
                word: d.first().cloned().unwrap_or_else(|| word_of(".")),
                kind: "writes",
                from: None,
            });
        }
    } else if matches!(name, "invoke-webrequest" | "iwr" | "invoke-restmethod" | "irm") {
        handled = true;
        static IWR_O: OnceLock<Regex> = OnceLock::new();
        let out = opt_values(
            args,
            IWR_O.get_or_init(|| Regex::new(r"(?i)^-outfile$").expect("iwr_o")),
        );
        add_targets(&out, "writes", None, &mut targets, &mut fed);
    } else if name == "git" {
        let mut idx = 0usize;
        let mut dir = ".";
        while idx < args.len() && args[idx].alt.starts_with('-') {
            if args[idx].alt == "-C" {
                if let Some(next) = args.get(idx + 1) {
                    dir = next.text.as_str();
                }
            }
            idx += if is_git_value_opt(&args[idx].alt) { 2 } else { 1 };
        }
        let sub = args
            .get(idx)
            .map(|w| w.alt.to_ascii_lowercase())
            .unwrap_or_default();
        let into = if dir == "." {
            unit.cwd.clone()
        } else {
            place_word(dir, unit.cwd.as_deref())
        };
        static GIT_DIFF_OUT: OnceLock<Regex> = OnceLock::new();
        let diff_out = if sub == "diff" {
            opt_values(
                args,
                GIT_DIFF_OUT.get_or_init(|| Regex::new(r"^--output$").expect("git_diff_out")),
            )
        } else {
            Vec::new()
        };
        if !diff_out.is_empty() {
            handled = true;
            add_targets(&diff_out, "git", Some(into), &mut targets, &mut fed);
        } else if opts.include_git && !sub.is_empty() && !is_read_git(&sub) {
            handled = true;
            targets.push(WriteTarget {
                word: word_of(dir),
                kind: "git",
                from: None,
            });
        } else if is_git_write_files(&sub) {
            handled = true;
            let mut rest = Vec::new();
            let mut after_dash = false;
            for w in args.iter().skip(idx + 1) {
                if w.alt == "--" {
                    after_dash = true;
                    continue;
                }
                if after_dash || !is_opt(w) {
                    rest.push(w.clone());
                }
            }
            if !rest.is_empty() {
                add_targets(&rest, "writes", Some(into), &mut targets, &mut fed);
            } else if via_xargs {
                fed = true;
            }
        } else {
            reads.extend(positional.iter().cloned());
        }
    } else if opts.include_packages && is_packager(name) {
        let sub = positional
            .first()
            .map(|w| w.alt.to_ascii_lowercase())
            .unwrap_or_default();
        if (name == "yarn" && sub.is_empty()) || is_package_write(&sub) {
            handled = true;
            static PKG_AT: OnceLock<Regex> = OnceLock::new();
            let at = opt_values(
                args,
                PKG_AT.get_or_init(|| Regex::new(r"^(--prefix|-C|--dir|--cwd)$").expect("pkg_at")),
            );
            targets.push(WriteTarget {
                word: at.first().cloned().unwrap_or_else(|| word_of(".")),
                kind: "packages",
                from: None,
            });
        }
    } else {
        if opts.include_generic_out {
            let outs = opt_values(args, write_value_opts_re());
            if !outs.is_empty() {
                add_targets(&outs, "writes", None, &mut targets, &mut fed);
            }
        }
        reads.extend(positional.iter().cloned());
    }

    if !opt_eq_reads.is_empty() {
        let target_texts: HashSet<&str> = targets.iter().map(|t| t.word.text.as_str()).collect();
        for w in opt_eq_reads {
            if !target_texts.contains(w.text.as_str()) {
                reads.push(w);
            }
        }
    }

    let has_non_redir = targets.iter().any(|t| t.kind != "redirect");
    if unit.piped && is_ps_pipe_writer(name) && !has_non_redir {
        fed = true;
    }
    if via_xargs && handled && !has_non_redir {
        fed = true;
    }

    UnitTargets {
        targets,
        reads,
        fed,
    }
}

pub fn is_write_unit<F>(unit: &Unit, opts: WriteTargetOpts, place_word: F) -> bool
where
    F: Fn(&str, Option<&str>) -> Option<String>,
{
    let r = unit_write_targets(unit, opts, place_word);
    !r.targets.is_empty() || r.fed
}

fn sed_in_place_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(-[a-zA-Z]*i|--in-place)").expect("sed_i"))
}

fn perl_i_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^-[a-zA-Z]*i").expect("perl_i"))
}

/// Masks string literals and comments in inline script code (JS / Python / Perl / Ruby / PHP)
/// while preserving `require(...)` / `import(...)` / `from '...'` specifiers and `${...}` template code.
/// Mirrors `server/write-cmds.js:stripCodeStrings`.
pub fn strip_code_strings(code: &str) -> String {
    static KEEP_SPEC_RE: OnceLock<Regex> = OnceLock::new();
    let keep_spec = KEEP_SPEC_RE.get_or_init(|| {
        Regex::new(r"(?:require|import|createRequire\([^)]*\))\s*\(\s*$|\b(?:from|import)\s+$")
            .expect("keep_spec")
    });

    let chars: Vec<char> = code.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(code.len());
    let mut i = 0usize;

    while i < n {
        let c = chars[i];
        let next = chars.get(i + 1).copied();

        if (c == '/' && next == Some('/')) || c == '#' {
            while i < n && chars[i] != '\n' {
                i += 1;
            }
            out.push(' ');
            continue;
        }
        if c == '/' && next == Some('*') {
            i += 2;
            while i + 1 < n && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(n);
            out.push(' ');
            continue;
        }
        if (c == '"' || c == '\'')
            && chars.get(i + 1) == Some(&c)
            && chars.get(i + 2) == Some(&c)
        {
            i += 3;
            while i < n {
                if i + 2 < n && chars[i] == c && chars[i + 1] == c && chars[i + 2] == c {
                    i += 3;
                    break;
                }
                i += if chars[i] == '\\' { 2 } else { 1 };
            }
            out.push_str("\"\"");
            continue;
        }
        if c == '"' || c == '\'' || c == '`' {
            let q = c;
            let keep = q != '`' && keep_spec.is_match(&out);
            let start = i;
            i += 1;
            while i < n && chars[i] != q {
                if chars[i] == '\\' {
                    i = (i + 2).min(n);
                    continue;
                }
                if q == '`' && chars[i] == '$' && chars.get(i + 1) == Some(&'{') {
                    out.push(' ');
                    i += 2;
                    let mut depth = 1usize;
                    while i < n && depth > 0 {
                        if chars[i] == '{' {
                            depth += 1;
                        } else if chars[i] == '}' {
                            depth -= 1;
                        }
                        if depth > 0 {
                            out.push(chars[i]);
                        }
                        i += 1;
                    }
                    out.push(' ');
                    continue;
                }
                i += 1;
            }
            i = (i + 1).min(n);
            if keep {
                for &ch in &chars[start..i] {
                    out.push(ch);
                }
            } else {
                out.push_str("\"\"");
            }
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}
