//! Parse search flags before opening files. Never swallow unknown flags or their operands.
use crate::cache::TreeOptions;
use grep_searcher::Encoding;
use ignore::types::{Types, TypesBuilder};

/// Internal bounds for the host grep tool, separate from per-file rg -m.
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(default)]
pub struct SearchLimits {
    pub skip_dirs: Vec<String>,
    pub max_results: Option<u64>,
    pub preview_chars: Option<usize>,
}

#[derive(Default)]
pub struct RgArgs {
    pub tree: TreeOptions,
    pub patterns: Vec<String>,
    pub paths: Vec<String>,
    pub globs: Vec<String>,
    pub types: Option<Types>,
    pub encoding: Option<Encoding>,
    pub ignore_case: bool,
    pub smart_case: bool,
    pub fixed: bool,
    pub literal_index: bool,
    pub word: bool,
    pub invert: bool,
    pub line_numbers: bool,
    pub files: bool,
    pub null: bool,
    pub names_only: bool,
    pub count: bool,
    pub max_count: Option<u64>,
    pub before: usize,
    pub after: usize,
    pub text: bool,
    pub only_matching: bool,
    pub no_filename: bool,
    pub json: bool,
    pub preview_chars: Option<usize>,
    pub help: bool,
}

#[derive(Default)]
pub struct FdArgs {
    pub tree: TreeOptions,
    pub files: bool,
    pub dirs: bool,
    pub null: bool,
    pub absolute: bool,
    pub max_results: Option<usize>,
    pub extensions: Vec<String>,
    pub positional: Vec<String>,
    pub ignore_case: Option<bool>,
    pub fixed: bool,
    pub help: bool,
}

fn parse_options(
    args: &[String],
    with_value: &[&str],
    mut option: impl FnMut(&str, &str) -> Result<(), String>,
) -> Result<Vec<String>, String> {
    let mut positional = Vec::new();
    let mut it = args.iter();
    while let Some(s) = it.next() {
        if s == "--" {
            positional.extend(it.cloned());
            break;
        }
        if s == "-" || !s.starts_with('-') {
            positional.push(s.clone());
            continue;
        }
        let mut next_value = |flag: &str| {
            it.next()
                .map(String::as_str)
                .ok_or_else(|| format!("{flag} requires a value"))
        };
        if s.starts_with("--") {
            let (flag, inline) = s
                .split_once('=')
                .map_or((s.as_str(), None), |(k, v)| (k, Some(v)));
            if with_value.contains(&flag) {
                option(
                    flag,
                    match inline {
                        Some(v) => v,
                        None => next_value(flag)?,
                    },
                )?;
            } else if inline.is_some() {
                return Err(format!("unsupported option or value: {flag}"));
            } else {
                option(flag, "")?;
            }
        } else {
            for (i, ch) in s.char_indices().skip(1) {
                let flag = format!("-{ch}");
                if with_value.contains(&flag.as_str()) {
                    let tail = &s[i + ch.len_utf8()..];
                    option(
                        &flag,
                        if tail.is_empty() {
                            next_value(&flag)?
                        } else {
                            tail
                        },
                    )?;
                    break;
                }
                option(&flag, "")?;
            }
        }
    }
    Ok(positional)
}

fn number(flag: &str, raw: &str) -> Result<usize, String> {
    raw.parse()
        .map_err(|_| format!("{flag} requires a non-negative integer"))
}

pub const RG_VALUES: &[&str] = &[
    "-e",
    "--regexp",
    "-g",
    "--glob",
    "-m",
    "--max-count",
    "-A",
    "--after-context",
    "-B",
    "--before-context",
    "-C",
    "--context",
    "-t",
    "--type",
    "-T",
    "--type-not",
    "-E",
    "--encoding",
    "--max-depth",
];
pub const FD_VALUES: &[&str] = &[
    "-t",
    "--type",
    "-e",
    "--extension",
    "-d",
    "--max-depth",
    "-E",
    "--exclude",
    "--max-results",
];

pub const RG_HELP: &str = "Usage: rg [OPTIONS] PATTERN [PATH ...] | rg --files [PATH ...]
  -e PATTERN  -F  -i/-s/-S  -w  -v  -n/-N  -l  -c  -o  -I  -a  -m N  -A/-B/-C N
  -g GLOB  -t TYPE  -T TYPE  --max-depth N  --hidden  --no-ignore  -E ENCODING
  --json (match and context records)  -0/--null (file lists)
  --literal-index (cached, case-sensitive -F searches with one pattern)
";
pub const FD_HELP: &str = "Usage: fd [OPTIONS] [PATTERN] [PATH ...]
  -H/--hidden  -I/--no-ignore  -t f|d  -e EXT  -d DEPTH  -i/-s  -F/--fixed-strings\n  -E/--exclude GLOB  --max-results N  -a/--absolute-path  -0/--print0
";

pub fn encoding(value: &str) -> Result<Option<&'static encoding_rs::Encoding>, String> {
    let label = value.trim().to_ascii_lowercase();
    let label = match label.as_str() {
        "auto" => return Ok(None),
        "cp932" | "windows-31j" | "sjis" => "shift_jis",
        label => label,
    };
    encoding_rs::Encoding::for_label_no_replacement(label.as_bytes())
        .map(Some)
        .ok_or_else(|| format!("unknown encoding: {value}"))
}

impl RgArgs {
    pub fn parse(args: &[String]) -> Result<Self, String> {
        let mut a = Self {
            line_numbers: true,
            ..Default::default()
        };
        a.tree.respect_ignore = true;
        let mut types = None;
        let mut unrestricted = 0;
        let mut paths = parse_options(args, RG_VALUES, |flag, value| {
            match flag {
                "--help" | "-h" => a.help = true,
                "--files" => a.files = true,
                "-0" | "--null" => a.null = true,
                "-i" | "--ignore-case" => {
                    a.ignore_case = true;
                    a.smart_case = false;
                }
                "-s" | "--case-sensitive" => {
                    a.ignore_case = false;
                    a.smart_case = false;
                }
                "-S" | "--smart-case" => {
                    a.smart_case = true;
                    a.ignore_case = false;
                }
                "--literal-index" => a.literal_index = true,
                "-F" | "--fixed-strings" => a.fixed = true,
                "-n" | "--line-number" => a.line_numbers = true,
                "-N" | "--no-line-number" => a.line_numbers = false,
                "-l" | "--files-with-matches" => a.names_only = true,
                "-c" | "--count" => a.count = true,
                "-v" | "--invert-match" => a.invert = true,
                "-w" | "--word-regexp" => a.word = true,
                "-o" | "--only-matching" => a.only_matching = true,
                "-I" | "--no-filename" => a.no_filename = true,
                "-H" | "--with-filename" => a.no_filename = false,
                "--json" => a.json = true,
                "--hidden" => a.tree.show_hidden = true,
                "--no-ignore" => a.tree.respect_ignore = false,
                "-a" | "--text" => a.text = true,
                "-u" | "--unrestricted" => {
                    unrestricted += 1;
                    a.tree.respect_ignore = false;
                    if unrestricted >= 2 {
                        a.tree.show_hidden = true;
                    }
                    if unrestricted >= 3 {
                        a.text = true;
                    }
                }
                "-e" | "--regexp" => a.patterns.push(value.into()),
                "-g" | "--glob" => {
                    if matches!(value, "" | "!") {
                        return Err("empty glob".into());
                    }
                    a.globs.push(value.into());
                }
                "-m" | "--max-count" => a.max_count = Some(number(flag, value)? as u64),
                "-A" | "--after-context" => a.after = number(flag, value)?,
                "-B" | "--before-context" => a.before = number(flag, value)?,
                "-C" | "--context" => {
                    a.before = number(flag, value)?;
                    a.after = a.before;
                }
                "--max-depth" => a.tree.max_depth = Some(number(flag, value)?),
                "-t" | "--type" | "-T" | "--type-not" => {
                    let builder = types.get_or_insert_with(|| {
                        let mut b = TypesBuilder::new();
                        b.add_defaults();
                        b
                    });
                    if matches!(flag, "-t" | "--type") {
                        builder.select(value);
                    } else {
                        builder.negate(value);
                    }
                }
                "-E" | "--encoding" => {
                    a.encoding = encoding(value)?
                        .map(|enc| {
                            Encoding::new(enc.name())
                                .map_err(|_| format!("unknown encoding: {value}"))
                        })
                        .transpose()?;
                }
                _ => return Err(format!("unsupported option: {flag} (see rg --help)")),
            }
            Ok(())
        })?;
        if a.help {
            return Ok(a);
        }
        if a.files
            && (!a.patterns.is_empty()
                || a.names_only
                || a.count
                || a.only_matching
                || a.json
                || a.max_count.is_some()
                || a.before != 0
                || a.after != 0
                || a.invert
                || a.encoding.is_some()
                || a.word
                || a.fixed
                || a.ignore_case
                || a.smart_case)
        {
            return Err("--files cannot be combined with match options".into());
        }
        if a.only_matching && (a.names_only || a.count || a.invert || a.before != 0 || a.after != 0)
        {
            return Err("--only-matching cannot be combined with -l, -c, -v or context".into());
        }
        if a.count && a.names_only {
            return Err("--count cannot be combined with --files-with-matches".into());
        }
        if a.null && !(a.files || a.names_only) {
            return Err("--null requires --files or --files-with-matches".into());
        }
        if a.globs.iter().all(|g| g.starts_with('!')) {
            // A later positive glob could re-include a path, so only push pure exclusions down.
            a.tree.exclusions = a.globs.iter().map(|g| g[1..].to_owned()).collect();
        }
        if a.json && (a.count || a.names_only || a.only_matching || a.no_filename) {
            return Err("--json cannot be combined with -c, -l, -o or -I".into());
        }
        if a.patterns.is_empty() && !a.files {
            if paths.is_empty() {
                return Err("missing search pattern".into());
            }
            a.patterns.push(paths.remove(0));
        }
        if a.literal_index
            && (!a.fixed
                || a.patterns.len() != 1
                || a.ignore_case
                || a.smart_case
                || a.invert
                || a.encoding.is_some())
        {
            return Err("--literal-index requires one case-sensitive -F pattern without -v or explicit decoding".into());
        }
        a.types = types
            .map(|b| b.build())
            .transpose()
            .map_err(|e| e.to_string())?;
        a.paths = paths;
        Ok(a)
    }
}

impl FdArgs {
    pub fn parse(args: &[String]) -> Result<Self, String> {
        let mut a = Self::default();
        a.tree.respect_ignore = true;
        a.positional = parse_options(args, FD_VALUES, |flag, value| {
            match flag {
                "--help" | "-h" => a.help = true,
                "-H" | "--hidden" => a.tree.show_hidden = true,
                "-0" | "--print0" => a.null = true,
                "-a" | "--absolute-path" => a.absolute = true,
                "-E" | "--exclude" => {
                    if value.is_empty() {
                        return Err("empty exclusion".into());
                    }
                    a.tree.exclusions.push(value.into());
                }
                "--max-results" => a.max_results = Some(number(flag, value)?),
                "-I" | "--no-ignore" => a.tree.respect_ignore = false,
                "-F" | "--fixed-strings" => a.fixed = true,
                "-i" | "--ignore-case" => a.ignore_case = Some(true),
                "-s" | "--case-sensitive" => a.ignore_case = Some(false),
                "-t" | "--type" => match value {
                    "f" | "file" => a.files = true,
                    "d" | "directory" => a.dirs = true,
                    _ => return Err(format!("unsupported file type: {value}")),
                },
                "-e" | "--extension" => {
                    let ext = value.trim_start_matches('.');
                    if ext.is_empty() {
                        return Err("empty extension".into());
                    }
                    a.extensions.push(ext.to_ascii_lowercase());
                }
                "-d" | "--max-depth" => a.tree.max_depth = Some(number(flag, value)?),
                _ => return Err(format!("unsupported option: {flag} (see fd --help)")),
            }
            Ok(())
        })?;
        Ok(a)
    }
}
