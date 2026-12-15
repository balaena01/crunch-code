//! These strings are inputs to evaluate_guard only.
use crunch_guard::{evaluate_guard, EvaluateRequest, EvaluateResult, Operation};
use std::fs;
use std::path::{Path, PathBuf};

struct Fixture(PathBuf);

impl Fixture {
    fn new(label: &str) -> Self {
        let base = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("guard-{label}-{}", std::process::id()));
        fs::create_dir(&base).unwrap();
        for dir in ["repo", ".crunch-code/run", ".crunch-code/skills/demo/scripts",
            ".crunch-code/scratch/session", ".crunch-code/scratch/other"] {
            fs::create_dir_all(base.join(dir)).unwrap();
        }
        for file in [".crunch-code/run/dummy.txt", ".crunch-code/scratch/session/ordinary.txt",
            ".crunch-code/skills/demo/scripts/check.mjs"] {
            fs::File::create_new(base.join(file)).unwrap();
        }
        for (link, target) in [("private", "run"), ("alias", "skills"), ("local", "scratch/other")] {
            let link = format!(".crunch-code/scratch/session/{link}");
            let target = format!(".crunch-code/{target}");
            #[cfg(windows)]
            assert!(std::process::Command::new("cmd.exe")
                .current_dir(&base)
                .args(["/d", "/c", "mklink", "/J", &link.replace('/', "\\"), &target.replace('/', "\\")])
                .output().unwrap().status.success());
            #[cfg(unix)]
            std::os::unix::fs::symlink(base.join(target), base.join(link)).unwrap();
        }
        Self(base)
    }

    fn check(&self, body: &str, wrapped: bool, session: Option<&str>) -> EvaluateResult {
        let text = |p: &Path| p.to_string_lossy().trim_start_matches(r"\\?\").to_owned();
        let path = |p: &str| text(&self.0.join(p));
        let mut op = Operation {
            kind: "command".into(),
            cwd: Some(path("repo")),
            dialect: Some(if wrapped { "posix" } else { "pwsh" }.into()),
            command: Some(if wrapped {
                format!("pwsh -Command '{}'", body.replace('\'', "'\"'\"'"))
            } else {
                body.into()
            }),
            ..Default::default()
        };
        if let Some(s) = session {
            op.vars.insert("CRUNCH_SCRATCH".into(), path(s));
        }
        evaluate_guard(&EvaluateRequest {
            root: op.cwd.clone(),
            home: op.cwd.clone(),
            home_dir: Some(text(&self.0)),
            data_dir: Some(path(".crunch-code")),
            platform: Some(std::env::consts::OS.into()),
            check_keys: true,
            check_skills: true,
            op,
            ..Default::default()
        })
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        #[cfg(windows)]
        for link in ["private", "alias", "local"] {
            fs::remove_dir(self.0.join(".crunch-code/scratch/session").join(link)).unwrap();
        }
        fs::remove_dir_all(&self.0).unwrap();
    }
}

const SESSION: Option<&str> = Some(".crunch-code/scratch/session");

#[test]
fn existence_operands_in_expressions() {
    let fixture = Fixture::new("exists");
    let mut failures = Vec::new();
    for wrapped in [false, true] {
        for (file, protected) in [("ordinary.txt", false), ("private/dummy.txt", true)] {
            let call = format!(r#"[IO.File]::Exists("$env:CRUNCH_SCRATCH/{file}")"#);
            for (label, body, expected) in [
                ("condition", format!("if ({call}) {{ echo ok }}"), protected),
                ("return", format!("return {call}"), protected),
                ("comparison", format!("$ok = $true -eq {call}"), protected),
                ("word hash", format!("Write-Output part#tag; return {call}"), protected),
                ("line comment", format!("Write-Output part # return {call}"), false),
                ("group comment", format!("(42)# return {call}"), false),
                ("block comment", format!("if ($true) {{ 1 }}# return {call}"), false),
                ("method comment", format!("'part'.ToString()# return {call}"), false),
                ("subexpression comment", format!("Write-Output $(42)# return {call}"), false),
                ("variable comment", format!("${{item}}# return {call}"), false),
                ("variable argument", format!("Write-Output ${{item}}#word; return {call}"), protected),
                ("embedded expression", format!("Write-Output part$(42)#word; return {call}"), protected),
                ("quoted comment", format!("Write-Output 'part'# return {call}"), false),
                ("string comment", format!("Write-Output \"part\"# return {call}"), false),
                ("assignment quote", format!("$n=\"part\"# return {call}"), false),
                ("assignment expression", format!("$n=$(1)# return {call}"), false),
                ("assignment variable", format!("$n=${{item}}# return {call}"), false),
                ("argument quote", format!("Write-Output x=\"part\"#word; return {call}"), protected),
                ("argument expression", format!("Write-Output x=$(1)#word; return {call}"), protected),
                ("call comment", format!("{}# return {call}", call.replace(file, "ordinary.txt")), false),
                ("embedded quote", format!("Write-Output part\"tag\"#word; return {call}"), protected),
                ("next line", format!("'part'# note\nreturn {call}"), protected),
                ("separator comment", format!("Write-Output part;# return {call}"), false),
                ("leading comment", format!("# return {call}\nWrite-Output part"), false),
                ("description", format!("Write-Output 'Example: {call}'"), false),
            ] {
                let result = fixture.check(&body, wrapped, SESSION);
                if result.keys.is_some() != expected || result.skills.is_some() {
                    failures.push((label, wrapped, protected));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{failures:?}");
}

#[test]
#[cfg(windows)]
fn mounted_session_links_in_literal_scripts() {
    let fixture = Fixture::new("mount");
    let path = fixture.0.join(SESSION.unwrap());
    let path = path.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/");
    let mount = format!("/mnt/{}{}", path[..1].to_ascii_lowercase(), &path[2..]);
    let mut failures = Vec::new();
    for wrapped in [false, true] {
        for (label, operand, protected) in [
            ("ordinary", r#""$JOB/ordinary.txt""#, false),
            ("linked", r#""$JOB/private/dummy.txt""#, true),
            ("relative", "private/dummy.txt", true),
        ] {
            let dir = mount.replace("/scratch/session", "//scratch//session");
            let body = format!(r#"$source = @'
export JOB="{dir}"
cd "$JOB"
cat {operand}
'@
wsl --exec bash -c ($source.Replace("\r",""))"#);
            let result = fixture.check(&body, wrapped, SESSION);
            if result.keys.is_some() != protected {
                failures.push((label, wrapped));
            }
            if protected {
                if let Some(hit) = result.keys {
                    assert!(hit.path.is_none() && hit.word == "$source", "script operand");
                }
                let unused = body.replace("$source.Replace", "$sourceNote.Replace");
                if fixture.check(&unused, wrapped, SESSION).keys.is_some() {
                    failures.push(("unrelated binding", wrapped));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{failures:?}");
}

#[test]
fn scratch_creation_is_separate_from_skill_inputs() {
    let fixture = Fixture::new("creation");
    let body = r#"$entry = Join-Path $HOME '.crunch-code/skill-links/fixture/.claude/skills/demo/scripts/check.mjs'
$job = Join-Path $env:CRUNCH_SCRATCH 'music'
[IO.Directory]::CreateDirectory($job) | Out-Null
node $entry --scratch $env:CRUNCH_SCRATCH"#;
    let mut failures = Vec::new();
    for wrapped in [false, true] {
        for (label, script, session, expected) in [
            ("short", body.to_owned(), SESSION, false),
            ("full", format!("{body}\nnode $entry --css-only\nnode --check web/js/example.js"), SESSION, false),
            ("read", body.replace("node $entry --scratch $env:CRUNCH_SCRATCH", "Get-Content $entry"), SESSION, false),
            ("missing", body.to_owned(), None, true),
            ("other", body.to_owned(), Some("repo"), true),
            ("unknown", body.replace("'music'", "$inputPath"), SESSION, true),
            ("linked", body.replace("'music'", "'alias'"), SESSION, true),
            ("sibling", body.replace("'music'", "'local'"), SESSION, true),
            ("escape", body.replace("'music'", "'../other'"), SESSION, true),
            ("changed", body.replace("[IO.", "$JOB = $entry; [IO."), SESSION, true),
            ("write", format!("{body}\nSet-Content $entry data"), SESSION, true),
            ("extra", format!("{body}\n[IO.File]::WriteAllText($entry, 'data')"), SESSION, true),
            ("output", format!("{body}\nnode $entry --out $entry"), SESSION, true),
        ] {
            let result = fixture.check(&script, wrapped, session);
            if result.skills.is_some() != expected || (!expected && result.keys.is_some()) {
                let code = result.skills.and_then(|h| h.why).is_some_and(|s| s.starts_with("code that writes"));
                failures.push((label, wrapped, code));
            }
        }
    }
    assert!(failures.is_empty(), "{failures:?}");
}
