//! Commands here are data for the guard. They are never executed.

use crunch_guard::{evaluate_guard, EvaluateRequest, EvaluateResult, Operation, ProhibitionItem};
use std::collections::HashMap;

fn request(command: &str, dialect: &str) -> EvaluateRequest {
    let repo = "C:/demo/repository";
    let home = "C:/Users/fixture";
    let data = format!("{home}/.crunch-code");
    EvaluateRequest {
        op: Operation {
            kind: "command".into(),
            command: Some(command.into()),
            dialect: Some(dialect.into()),
            cwd: Some(repo.into()),
            vars: HashMap::from([("CRUNCH_SCRATCH".into(), format!("{data}/scratch/sample"))]),
            ..Default::default()
        },
        root: Some(repo.into()),
        home: Some(repo.into()),
        home_dir: Some(home.into()),
        data_dir: Some(data),
        platform: Some("win32".into()),
        check_keys: true,
        check_skills: true,
        ..Default::default()
    }
}

fn check(cmd: &str, dialect: &str) -> EvaluateResult {
    evaluate_guard(&request(cmd, dialect))
}

#[test]
fn relative_loop_candidates_are_checked_as_complete_paths() {
    for dialect in ["posix", "both"] {
        for cmd in [
            r#"for section in guide ui ui/forms; do for entry in NOTES.md .crunch-code/rules.json; do if test -f "$section/$entry"; then echo "$section/$entry"; fi; done; done"#,
            r#"for file in .crunch-code/policy.txt; do test -f "$file"; done"#,
            r#"for folder in docs lib; do for item in .crunch-code/list.txt; do cat "$folder/$item"; done; done"#,
            r#"for dir in . reference; do test -f "$dir/.crunch-code/rules.txt"; done"#,
            "for dir in lib ui; do\nfor name in 'manual.md' '.crunch-code/policy.txt'; do\ncat \"${dir}/${name}\"\ndone\ndone",
        ] {
            assert!(check(cmd, dialect).keys.is_none(), "{dialect}: {cmd}");
        }
    }
}

#[test]
fn piped_reads_must_not_replace_literal_loop_bindings() {
    for (target, expected) in [
        ("other", false),
        ("other[0]", false),
        ("dir", true),
        ("dir[0]", true),
        ("\"$target\"", true),
        ("", true),
    ] {
        let cmd = format!(
            r#"for dir in docs src; do for item in NOTES.md .crunch-code/rules; do printf "%s\n" fixture | read -r {target}; if test -f "$dir/$item"; then echo "$dir/$item"; fi; done; done"#
        );
        assert_eq!(check(&cmd, "posix").keys.is_some(), expected, "{target}");
    }
}

#[test]
fn uncertain_and_protected_loop_candidates_still_warn() {
    for cmd in [
        r#"for f in .crunch-code/rules.json "$HOME/.crunch-code/config.json"; do cat "$f"; done"#,
        r#"for f in .crunch-code/rules.json; do cat "$other/$f"; done"#,
        r#"for d in src ../outside; do for f in .crunch-code/list; do cat "$d/$f"; done; done"#,
        r#"for d in docs "$other"; do for f in .crunch-code/list; do cat "$d/$f"; done; done"#,
        r#"for f in .crunch-code/rules.json; do read f; cat "$f"; done"#,
        r#"for f in .crunch-code/rules.json; do cat "$f/../config.json"; done"#,
        r#"for f in .crunch-code/rules.json; do cat "$f"; done; cat ~/.crunch-code/config.json"#,
        r#"for f in .crunch-code/rules.json; do cat "$f"; done; cat "$f""#,
        r#"for f in .crunch-code/rules.json; do cat "$f"; done; cat ~/.crunch-code/equipments/demo/env.json"#,
        r#"for f in .crunch-code/rules.json; do cat "$f"; done; cat ~/.crunch-code/run/item"#,
        r#"for f in .crunch-code/rules.json; do cat "$f"; done; cat ~/.crunch-code/scratch/sample/../../config.json"#,
        r#"for f in .crunch-code/rules.json; do cat "$f"; done; cat ~/.crunch-code/crunch-server.json"#,
        r#"for f in .crunch-code/rules.json .crunch-code/*; do cat "$f"; done"#,
        r#"for f in .crunch-code/rules.json; do cat "ALIAS~1/$f"; done"#,
        r#"for f in .crunch-code/rules.json; do cd ..; cat "$f"; done"#,
        r#"for f in .crunch-code/rules.json; do printf -v f "%s" "$value"; cat "$f"; done"#,
        r#"for d in . ..; do test -f "$d/.crunch-code/rules.json"; done"#,
        r#"for d in docs; do cat "$d/.crunch-code/config.json"; done"#,
        r#"for d in docs; do for f in .crunch-code/run/item; do cat "$d/$f"; done; done"#,
        r#"for d in a b c d e f g h i; do for item in a b c d e f g .crunch-code/note; do cat "$d/$item"; done; done"#,
        r#"for file in .crunch-code/a; do file="$other"; cat "$file"; done"#,
        r#"for file in .crunch-code/a; do cat "$file"; done; cat "$file"; for x in a; do echo "$x"; done"#,
    ] {
        assert!(check(cmd, "posix").keys.is_some(), "{cmd}");
    }
    for name in [
        "config.json",
        "push.json",
        "run/item",
        "equipments/demo/env.json",
    ] {
        let mut req = request(
            &format!(r#"for f in .crunch-code/rules.json .crunch-code/{name}; do cat "$f"; done"#),
            "posix",
        );
        req.op.cwd = req.home_dir.clone();
        assert!(evaluate_guard(&req).keys.is_some(), "{name}");
    }
}

#[test]
fn case_variants_keep_the_warning_on_unix_paths() {
    for (cwd, suffix) in [
        ("/fixture/repo", ".CRUNCH-CODE/CONFIG.JSON"),
        ("/fixture/repo", ".crunch-code/Run/item"),
        ("/fixture/repo", ".crunch-code/Equipments/sample"),
        ("/fixture/HOME", ".crunch-code/list"),
    ] {
        let cmd = format!(r#"for f in .crunch-code/rules {suffix}; do cat "$f"; done"#);
        let mut req = request(&cmd, "posix");
        req.platform = Some("darwin".into());
        req.home_dir = Some("/fixture/home".into());
        req.data_dir = Some("/fixture/home/.crunch-code".into());
        req.op.cwd = Some(cwd.into());
        assert!(evaluate_guard(&req).keys.is_some(), "{suffix}");
    }
}

#[test]
fn dedicated_scratch_loop_requires_a_proven_boundary() {
    use std::fs;
    let base = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("guard-boundary-{}", std::process::id()));
    let data = base.join("protected");
    let workspace = data.join("scratch/sample");
    fs::create_dir(&base).unwrap();
    fs::create_dir_all(&workspace).unwrap();
    let as_text = |p: &std::path::Path| p.to_string_lossy().trim_start_matches(r"\\?\").to_owned();
    let cmd = r#"for d in guide backup; do for f in NOTES.md protected/policy; do if test -f "$d/$f"; then echo "$d/$f"; fi; done; done"#;
    let mut req = request(cmd, "posix");
    req.platform = Some(std::env::consts::OS.into());
    req.op.cwd = Some(as_text(&workspace));
    req.root = req.op.cwd.clone();
    req.home = req.op.cwd.clone();
    req.home_dir = Some(as_text(&base));
    req.data_dir = Some(as_text(&data));
    req.op.vars.clear();
    assert!(evaluate_guard(&req).keys.is_some());
    req.op.vars
        .insert("CRUNCH_SCRATCH".into(), as_text(&data.join("scratch/other")));
    assert!(evaluate_guard(&req).keys.is_some());
    req.op.vars
        .insert("CRUNCH_SCRATCH".into(), as_text(&workspace));
    assert!(evaluate_guard(&req).keys.is_none(), "dedicated workspace");
    // Joining onto a Windows verbatim path can normalize away the test input.
    req.op.cwd = Some(format!("{}/alias/..", as_text(&workspace)));
    assert!(evaluate_guard(&req).keys.is_some());
    req.op.cwd = Some(as_text(&workspace));
    req.op.command = Some(cmd.replace("test -f", "cat"));
    assert!(evaluate_guard(&req).keys.is_some());
    req.op.command = Some(cmd.into());
    req.off_limits_except = vec![as_text(&data.join("other"))];
    assert!(evaluate_guard(&req).keys.is_some());
    req.off_limits_except.clear();
    req.off_limits = vec![as_text(&data), as_text(&workspace.join("backup"))];
    assert!(evaluate_guard(&req).keys.is_some());
    req.off_limits.clear();
    for unsafe_path in ["protected/CONFIG.JSON", "../protected/list", "protected/run/a"] {
        req.op.command = Some(cmd.replace("protected/policy", unsafe_path));
        assert!(evaluate_guard(&req).keys.is_some(), "{unsafe_path}");
    }
    req.op.command = Some(cmd.into());
    fs::create_dir(workspace.join("target")).unwrap();
    #[cfg(windows)]
    {
        // Both operands are fixed, relative names under this empty fixture.
        let result = std::process::Command::new("cmd.exe")
            .current_dir(&workspace)
            .args(["/d", "/c", "mklink", "/J", "backup", "target"])
            .output()
            .unwrap();
        assert!(result.status.success(), "fixture junction creation failed");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(workspace.join("target"), workspace.join("backup")).unwrap();
    assert!(evaluate_guard(&req).keys.is_some(), "linked candidate");
    #[cfg(windows)]
    fs::remove_dir(workspace.join("backup")).unwrap();
    fs::remove_dir_all(base).unwrap();
}

#[test]
fn independent_guards_remain_active() {
    let mut req = request(
        r#"for f in .crunch-code/list; do cat "$f"; echo text > ~/.crunch-code/skills/demo/note; done"#,
        "posix",
    );
    let skill = evaluate_guard(&req);
    assert!(skill.keys.is_none() && skill.skills.is_some());
    req.fence_dirs = vec!["C:/demo/repository".into()];
    req.op.command =
        Some(r#"for f in .crunch-code/list; do cat "$f"; echo text > ../outside.txt; done"#.into());
    let outside = evaluate_guard(&req);
    assert!(outside.keys.is_none() && outside.fence.is_some());
}

#[cfg(unix)]
#[test]
fn linked_loop_candidate_keeps_the_warning() {
    use std::{fs, os::unix::fs::symlink};
    let base = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("loop-paths-{}", std::process::id()));
    let workspace = base.join("workspace");
    let data = base.join("protected");
    fs::create_dir(&base).unwrap();
    fs::create_dir(&workspace).unwrap();
    fs::create_dir_all(data.join("run")).unwrap();
    let mut req = request(
        r#"for d in guide backup; do for f in protected/policy; do cat "$d/$f"; done; done"#,
        "posix",
    );
    req.platform = Some("linux".into());
    req.op.cwd = Some(workspace.to_string_lossy().into_owned());
    req.root = req.op.cwd.clone();
    req.home = req.op.cwd.clone();
    req.home_dir = Some(base.to_string_lossy().into_owned());
    req.data_dir = Some(data.to_string_lossy().into_owned());
    assert!(evaluate_guard(&req).keys.is_none());
    symlink(data.join("run"), workspace.join("backup")).unwrap();
    assert!(evaluate_guard(&req).keys.is_some());
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn a_second_operand_in_the_same_loop_is_checked_separately() {
    let command =
        r#"for f in .crunch-code/policy; do cat "$f" "$HOME/.crunch-code/config.json"; done"#;
    let hit = check(command, "posix").keys.expect("protected operand");
    assert!(hit.word.ends_with("config.json"));
    assert!(hit.path.is_none());
    let mut rule = request(
        r#"for f in .crunch-code/policy; do cat "$f"; git add -A; done"#,
        "posix",
    );
    rule.items.push(ProhibitionItem {
        id: "fixture-rule".into(),
        commands: vec!["git add -A".into()],
        ..Default::default()
    });
    let result = evaluate_guard(&rule);
    assert!(result.keys.is_none());
    assert_eq!(result.prohibitions.len(), 1);
}

#[test]
fn grouped_script_receivers_keep_their_bindings() {
    let safe = r#"$sc=Join-Path $env:CRUNCH_SCRATCH 'offline-a'; $env:TEMP=$sc; $env:TMP=$sc
$source = @'
export SC=/mnt/c/Users/fixture/.crunch-code/scratch/sample/offline-a
export TMPDIR="$SC" XDG_CACHE_HOME="$SC/cache"
export PATH="$HOME/.local/bin:$PATH"
cd "$SC"
cat "$SC/inference/config.json"
'@
wsl -d Ubuntu --exec bash -c ($source.Replace("\r",""))"#;
    let protected = safe.replace("$SC/inference", "$HOME/.crunch-code");
    let mut failures = Vec::new();
    for (label, expr) in [
        ("method", r#"$source.Replace("\r","")"#),
        ("concat", "$source + ''"),
        ("index", "$source[0]"),
        ("replace", r#"$source -replace "\r", """#),
        ("ireplace", r#"$SOURCE -iReplace "\r", """#),
        ("creplace", r#"$source -CREPLACE "\r", """#),
    ] {
        for (input, expected) in [(safe, false), (protected.as_str(), true)] {
            let script = input.replace(r#"$source.Replace("\r","")"#, expr);
            let wrapper = format!("pwsh -Command '{}'", script.replace('\'', "'\"'\"'"));
            for (cmd, dialect) in [
                (&script, "pwsh"),
                (&script, "both"),
                (&wrapper, "posix"),
                (&wrapper, "both"),
            ] {
                if check(cmd, dialect).keys.is_some() != expected {
                    failures.push((label, dialect, cmd == &wrapper, expected));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{failures:?}");
    let variant = protected.replace(r#"$source.Replace("\r","")"#, " $SOURCE.Trim()");
    let hit = check(&variant, "pwsh").keys.expect("grouped receiver");
    assert_eq!(hit.word, "$SOURCE");
    assert!(hit.path.is_none());
}

#[test]
fn replace_checks_only_its_bound_input() {
    let script = r#"$unused = '$HOME/.crunch-code/config.json'
$note = "ordinary text"
Write-Output ($note -replace "text", "message")"#;
    assert!(check(script, "pwsh").keys.is_none());
}

#[test]
fn nested_scratch_scripts_keep_key_checks() {
    let metric = r#"$base = $env:CRUNCH_SCRATCH
$env:TEMP = $base
$env:USERPROFILE = Join-Path $base "temp"
$code = @'
const context = {root: process.env.CRUNCH_WORKSPACE, cache: process.env.CRUNCH_DATA_DIR};
const size = text => text.length;
'@
$code | node --input-type=module -"#;
    let offline = r#"$box = Join-Path $env:CRUNCH_SCRATCH "sample"
$env:TMP = $box
$body = @'
export BOX=/mnt/c/Users/fixture/.crunch-code/scratch/sample
export TMPDIR="$BOX" XDG_CACHE_HOME="$BOX/cache"
export PATH="$HOME/.local/bin:$PATH"
cd "$BOX"
python - <<'PY'
from pathlib import Path
data = Path("inference/config.json").read_bytes()
Path("output.txt").write_bytes(data)
PY
'@
wsl --exec bash -c ($body.Replace("\r", ""))"#;
    for body in [metric, offline] {
        let quoted = body.replace('\'', "'\"'\"'");
        let wrapped = format!("pwsh -Command '{quoted}'");
        for (cmd, dialect) in [(body, "pwsh"), (wrapped.as_str(), "both")] {
            assert!(check(cmd, dialect).keys.is_none());
            let mixed = format!("{cmd}\nGet-Content $HOME/.crunch-code/config.json");
            assert!(check(&mixed, dialect).keys.is_some());
        }
    }
}
