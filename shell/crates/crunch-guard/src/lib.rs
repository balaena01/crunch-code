//! `crunch-guard`: unified Rust command-parsing, prohibition, write-fence,
//! key-file, and home-skills guard engine for Crunch Code.
//!
//! Designed as a standalone library crate so both the resident `crunch-sh` NDJSON
//! daemon (`evaluate_guard` RPC) and a future in-process Rust server can call it directly.

pub mod fence;
pub mod keyfiles;
pub mod matcher;
pub mod parser;
pub mod paths;
pub mod skills;
pub mod types;
pub mod write_cmds;

use std::path::PathBuf;

pub use types::{
    Assign, AssignVal, EvaluateRequest, EvaluateResult, FenceResult, HitUnit, KeyHit, Opaque,
    Operation, ParsedCommand, ProhibitionHit, ProhibitionItem, Redirect, SkillsHit, Unit, Word,
};

/// Evaluates all requested guard checks (prohibitions, write fence, home skills, key files)
/// in a single pass.
pub fn evaluate_guard(req: &EvaluateRequest) -> EvaluateResult {
    let t0 = std::time::Instant::now();
    let home_dir = req
        .home_dir
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(paths::default_home_dir);
    let is_win = paths::is_win_platform(req.platform.as_deref());

    let dialect = req.op.dialect.as_deref().unwrap_or("both");
    let cmd_str = req.op.command.as_deref().unwrap_or("");
    let is_cmd = req.op.kind == "command" && !cmd_str.is_empty();

    let need_follow = is_cmd
        && (req.check_skills
            || req.check_keys
            || req
                .items
                .iter()
                .any(|it| it.commands.iter().any(|c| c.to_ascii_lowercase().starts_with("git"))));

    let need_plain = is_cmd
        && (!req.items.is_empty()
            || !req.fence_dirs.is_empty()
            || (req.include_parsed && !need_follow));

    // Parse once for standard checks (follow_vars=false) and lazily once for follow_vars=true
    // when git prohibition items, skills guard, or key guard require variable-following.
    let parsed_plain = if need_plain {
        Some(parser::parse_command(
            cmd_str,
            dialect,
            req.op.cwd.as_deref(),
            req.follow_vars,
            &req.op.vars,
            &home_dir,
            is_win,
        ))
    } else {
        None
    };

    let parsed_follow = if need_follow {
        if req.follow_vars && parsed_plain.is_some() {
            parsed_plain.clone()
        } else {
            Some(parser::parse_command(
                cmd_str,
                dialect,
                req.op.cwd.as_deref(),
                true,
                &req.op.vars,
                &home_dir,
                is_win,
            ))
        }
    } else {
        None
    };

    let prohibitions = matcher::match_operation(
        &req.op,
        parsed_plain.as_ref(),
        parsed_follow.as_ref(),
        &req.items,
        req.root.as_deref(),
        req.home.as_deref(),
        &home_dir,
        is_win,
    );

    let fence = if !req.fence_dirs.is_empty() {
        if let Some(ref p) = parsed_plain {
            fence::fence_writes(p, req.op.cwd.as_deref(), &req.fence_dirs, &home_dir, is_win)
        } else {
            None
        }
    } else {
        None
    };

    let data_dir = req.data_dir.clone().unwrap_or_else(|| {
        PathBuf::from(&home_dir)
            .join(".crunch-code")
            .to_string_lossy()
            .into_owned()
    });
    let alternate = parsed_follow.as_ref()
        .filter(|p| (req.check_skills || req.check_keys)
            && (cmd_str.contains("..") || cmd_str.contains("::") || p.opaque.iter().any(|o| o.code)
                || p.units.iter().any(|u| u.prog == "join-path" || u.assign)))
        .and_then(|p| matcher::scratch_guard_paths(p, &req.op, &data_dir, &home_dir, is_win));
    let guard_parsed = alternate.as_ref().or(parsed_follow.as_ref());
    let skills = if req.check_skills {
        let skills_dir = req.skills_dir.clone().unwrap_or_else(|| {
            PathBuf::from(&data_dir)
                .join("skills")
                .to_string_lossy()
                .into_owned()
        });
        let links_root = req.links_root.clone().unwrap_or_else(|| {
            PathBuf::from(&data_dir)
                .join("skill-links")
                .to_string_lossy()
                .into_owned()
        });
        let cfg = skills::SkillsConfig {
            data_dir,
            skills_dir,
            links_root,
            home_dir: home_dir.clone(),
            is_win,
        };
        skills::skills_home_write(&req.op, guard_parsed, &cfg)
    } else {
        None
    };

    let keys = if req.check_keys {
        let off_limits = if req.off_limits.is_empty() {
            req.data_dir.clone().into_iter().collect()
        } else {
            req.off_limits.clone()
        };
        let off_limits_except = if req.off_limits_except.is_empty() {
            if let Some(ref dd) = req.data_dir {
                ["worktrees", "scratch", "skills", "skill-links", "gamemaster", "partners"]
                    .iter()
                    .map(|s| PathBuf::from(dd).join(s).to_string_lossy().into_owned())
                    .collect()
            } else {
                Vec::new()
            }
        } else {
            req.off_limits_except.clone()
        };
        keyfiles::check_keys(
            &req.op,
            guard_parsed,
            &off_limits,
            &off_limits_except,
            &home_dir,
            is_win,
        )
    } else {
        None
    };

    let deno_ast_valid = parsed_plain
        .as_ref()
        .or(parsed_follow.as_ref())
        .is_some_and(|p| p.deno_ast_valid);

    EvaluateResult {
        prohibitions,
        fence,
        skills,
        keys,
        deno_ast_valid,
        timing_us: t0.elapsed().as_micros() as u64,
        parsed: if req.include_parsed {
            parsed_follow.or(parsed_plain)
        } else {
            None
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn win_req(cmd: &str, dialect: &str) -> EvaluateRequest {
        EvaluateRequest {
            op: Operation {
                kind: "command".to_string(),
                command: Some(cmd.to_string()),
                dialect: Some(dialect.to_string()),
                cwd: Some("C:/work/repo".to_string()),
                vars: HashMap::from([(
                    "CRUNCH_SCRATCH".to_string(),
                    "C:/Users/me/.crunch-code/scratch/abc123".to_string(),
                )]),
                ..Default::default()
            },
            root: Some("C:/work/repo".to_string()),
            home: Some("C:/work/repo".to_string()),
            data_dir: Some("C:/Users/me/.crunch-code".to_string()),
            skills_dir: Some("C:/Users/me/.crunch-code/skills".to_string()),
            links_root: Some("C:/Users/me/.crunch-code/skill-links".to_string()),
            off_limits: vec!["C:/Users/me/.crunch-code".to_string()],
            home_dir: Some("C:/Users/me".to_string()),
            platform: Some("win32".to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn matches_git_add_all_and_ignores_dry_run() {
        let item = ProhibitionItem {
            id: "no-add-a".to_string(),
            text: "do not git add -A".to_string(),
            commands: vec!["git add -A".to_string()],
            ..Default::default()
        };
        let mut r1 = win_req("git add --all", "posix");
        r1.items = vec![item.clone()];
        assert_eq!(evaluate_guard(&r1).prohibitions.len(), 1);

        let mut r2 = win_req("git add -A --dry-run", "posix");
        r2.items = vec![item];
        assert!(evaluate_guard(&r2).prohibitions.is_empty());
    }

    #[test]
    fn guards_protected_paths_and_ignores_reads_when_reads_false() {
        let item = ProhibitionItem {
            id: "builtin:instructions".to_string(),
            text: "Do not edit AGENTS.md".to_string(),
            builtin: true,
            paths: vec!["AGENTS.md".to_string()],
            reads: false,
            ..Default::default()
        };
        let mut r_read = win_req("cat AGENTS.md", "posix");
        r_read.items = vec![item.clone()];
        assert!(evaluate_guard(&r_read).prohibitions.is_empty());

        let mut r_write = win_req("echo hi >> AGENTS.md", "posix");
        r_write.items = vec![item];
        let out = evaluate_guard(&r_write);
        assert_eq!(out.prohibitions.len(), 1);
        assert_eq!(out.prohibitions[0].kind, "path");
    }

    #[test]
    fn guards_key_files_and_allows_listing_pipeline() {
        let mut r_cat = win_req("cat ~/.crunch-code/config.json", "posix");
        r_cat.check_keys = true;
        assert!(evaluate_guard(&r_cat).keys.is_some());

        let mut r_ls = win_req("ls ~/.crunch-code | sort | head -n 5", "posix");
        r_ls.check_keys = true;
        assert!(evaluate_guard(&r_ls).keys.is_none());
    }

    #[test]
    fn scratch_media_and_cleanup_only_flag_key_access() {
        let media = r#"ffprobe -v error "C:/Users/me/.crunch-code/scratch/abc123/out/movie.mp4" && ffmpeg -i "C:/Users/me/.crunch-code/scratch/abc123/out/movie.mp4" -f hash - && node -e 'const dir="C:/Users/me/.crunch-code/scratch/abc123/out"; const inputs=files.map(f=>dir+"/"+f); spawnSync("ffmpeg",[...inputs, "$label",dir+"/sheet.png"])'"#;
        let cleanup = r#"pwsh -Command '$root = (Resolve-Path $env:CRUNCH_SCRATCH).ProviderPath; if ($root -ne "C:\\Users\\me\\.crunch-code\\scratch\\abc123") { throw "bad root" }; Remove-Item -LiteralPath $root/ci -Recurse -Force'"#;
        let mut failures = Vec::new();
        let spread = r#"node -e 'const dir="C:/Users/me/.crunch-code/scratch/abc123"; const fn=(...args)=>Math.max(...args); const opts={...defaults,dir,label:"$label"}'"#;
        for (cmd, dialect) in [(media, "posix"), (cleanup, "pwsh"), (spread, "posix")] {
            let mut r = win_req(cmd, dialect);
            r.check_keys = true;
            if let Some(hit) = evaluate_guard(&r).keys {
                failures.push(hit.word);
            }
            for suffix in ["config.json", "run/test.json", "equipments/demo/env.json", "scratch/abc123/../../config.json"] {
                r.op.command = Some(format!("{cmd}; cat C:/Users/me/.crunch-code/{suffix}"));
                assert!(evaluate_guard(&r).keys.is_some(), "{suffix}");
            }
        }
        assert!(failures.is_empty(), "{failures:?}");
    }

    #[test]
    #[cfg(unix)]
    fn scratch_link_to_key_folder_is_not_an_exception() {
        use std::fs;
        let base = std::env::temp_dir().canonicalize().unwrap().join(format!("guard-link-{}", std::process::id()));
        let data = base.join(".crunch-code");
        let scratch = data.join("scratch");
        fs::create_dir(&base).unwrap();
        let storage = base.join("storage");
        fs::create_dir(&storage).unwrap();
        std::os::unix::fs::symlink(&storage, &data).unwrap();
        fs::create_dir_all(&scratch).unwrap();
        fs::create_dir(data.join("run")).unwrap();
        std::os::unix::fs::symlink(&data, scratch.join("linked")).unwrap();
        for target in ["linked/run/new.json", "linked/config.json"] {
            let req = EvaluateRequest {
                op: Operation {
                    kind: "command".into(),
                    command: Some(format!("cat \"{}\"", scratch.join(target).display())),
                    dialect: Some("posix".into()),
                    ..Default::default()
                },
                check_keys: true,
                data_dir: Some(data.to_string_lossy().into_owned()),
                ..Default::default()
            };
            assert!(evaluate_guard(&req).keys.is_some(), "{target}");
        }
        fs::create_dir(data.join("skills")).unwrap();
        let req = EvaluateRequest {
            op: Operation {
                kind: "command".into(),
                command: Some(format!("echo x > \"{}\"", scratch.join("linked/skills/new.txt").display())),
                dialect: Some("posix".into()),
                ..Default::default()
            },
            check_skills: true,
            data_dir: Some(data.to_string_lossy().into_owned()),
            ..Default::default()
        };
        assert!(evaluate_guard(&req).skills.is_some());
        let mut relative = req;
        relative.op.cwd = Some(scratch.to_string_lossy().into_owned());
        relative.op.command = Some("echo x > linked/skills/new.txt".into());
        assert!(evaluate_guard(&relative).skills.is_some());
        relative.op.command = Some(r#"echo x > "linked/skills/$name""#.into());
        assert!(evaluate_guard(&relative).skills.is_some());
        relative.op.command = Some(r#"node -e 'require("fs").writeFileSync("linked/skills/new.txt","x")'"#.into());
        assert!(evaluate_guard(&relative).skills.is_some());
        relative.op.command = Some("cat linked/skills/new.txt".into());
        assert!(evaluate_guard(&relative).skills.is_none());
        fs::create_dir(data.join("skills/demo")).unwrap();
        std::os::unix::fs::symlink(data.join("skills/demo"), scratch.join("alias")).unwrap();
        fs::create_dir(data.join("worktrees")).unwrap();
        std::os::unix::fs::symlink(data.join("worktrees"), scratch.join("hop")).unwrap();
        for cmd in [
            "echo x > alias/../new.txt",
            "cd alias && echo x > ../new.txt",
            "$unknown alias/test",
            "echo x > hop/../skills/demo/new.txt",
            "cd hop/.. && echo x > skills/demo/new.txt",
            r#"node -e 'process.chdir("alias");fs.writeFileSync("new.txt","x")'"#,
            r#"python -c 'open(os.path.join("alias","new.txt"),"w")'"#,
        ] {
            relative.op.command = Some(cmd.into());
            assert!(evaluate_guard(&relative).skills.is_some(), "{cmd}");
        }
        relative.check_keys = true;
        relative.op.command = Some("cat hop/../config.json".into());
        assert!(evaluate_guard(&relative).keys.is_some());
        relative.op.command = Some(r#"python -c 'open(os.path.join("alias","file"),"r")'"#.into());
        assert!(evaluate_guard(&relative).skills.is_none());
        relative.op.command = Some("cat alias/../new.txt > new.txt".into());
        assert!(evaluate_guard(&relative).skills.is_none());
        // The first write can create the protected folder under a linked data root.
        relative.op.command = Some("mkdir -p linked/skill-links/turn".into());
        assert!(evaluate_guard(&relative).skills.is_some());
        fs::create_dir(data.join("skill-links")).unwrap();
        fs::create_dir(base.join("repo")).unwrap();
        std::os::unix::fs::symlink(base.join("repo"), data.join("skill-links/entry")).unwrap();
        relative.op.command = Some("echo x > linked/skill-links/entry/new.txt".into());
        assert!(evaluate_guard(&relative).skills.is_some());
        relative.op.cwd = Some(scratch.join("linked/skills").to_string_lossy().into_owned());
        relative.op.command = Some(r#"echo x > "$output""#.into());
        assert!(evaluate_guard(&relative).skills.is_some());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn relative_writes_from_scratch() {
        let mut req = win_req("echo x > ../../skills/demo/new.txt", "posix");
        req.op.cwd = req.op.vars.get("CRUNCH_SCRATCH").cloned();
        req.check_skills = true;
        assert!(evaluate_guard(&req).skills.is_some());
        req.op.command = Some("echo x > ordinary/new.txt".into());
        assert!(evaluate_guard(&req).skills.is_none());
        req.op.kind = "write".into();
        req.op.paths = vec!["../../skill-links/demo/new.txt".into()];
        assert!(evaluate_guard(&req).skills.is_some());
    }

    #[test]
    fn powershell_scratch_and_skill_script() {
        let setup = r#"$lab=Join-Path $env:CRUNCH_SCRATCH "finish167"; if ($lab -ne "C:\\Users\\me\\.crunch-code\\scratch\\abc123\\finish167") { throw "wrong folder" }; $env:CRUNCH_DATA_DIR="$lab\data"; $env:CRUNCH_BROWSER_PROFILES="$lab\browser-profiles"; $env:USERPROFILE="$lab\home";"#;
        let script = "C:/Users/me/.crunch-code/skill-links/turn/.claude/skills/demo/scripts/scenario.mjs";
        let invoke = format!(r#"& $r "{script}" --port 3944"#);
        let run = format!(r#"$r="node"; {invoke}"#);
        let check = |body: &str| {
            let mut req = win_req(&format!(r#"pwsh.exe -Command '{setup} {body}'"#), "posix");
            req.check_keys = true;
            req.check_skills = true;
            evaluate_guard(&req)
        };
        for body in [
            r#"$r="node"; & $r "$lab\driver.mjs" --screen"#.to_string(),
            format!(r#"node "{script}""#),
            run.clone(),
            run.replace('/', r"\\"),
            run.replace("/scripts/", "/./scripts/"),
            format!("$r=(Get-Command node).Source; {invoke}"),
            format!(r#"$env:TMP=Join-Path $lab "tmp"; $env:LOCALAPPDATA="$lab\local"; {run}"#),
        ] {
            let result = check(&body);
            assert!(result.keys.is_none() && result.skills.is_none(), "{body}");
        }
        for body in [
            invoke.clone(),
            invoke.replace('/', r"\\"),
            invoke.replace("/skill-links/", "//skill-links//"),
            format!("$r=$env:UNKNOWN; {invoke}"),
            format!("$false && {run}"),
            format!("Set-Alias node Remove-Item; {run}"),
            format!("Invoke-Expression $unknown; {run}"),
            format!(r#"$env:Path="$lab"; {run}"#),
            format!(r#"$env:NODE_OPTIONS="--trace-warnings"; {run}"#),
            format!(r#"$env:TEMP="$lab" + $unknown; {run}"#),
            format!(r#"$env:TEMP="test” | Set-Alias node Remove-Item | echo “end"; {run}"#),
            format!(r#"$env:TEMP="$lab\..\..\..\skills"; {run}"#),
            format!(r#"$env:TMP=Join-Path $lab "tmp" -Resolve; {run}"#),
            format!(r#"if ($flag -eq $other) {{throw "unknown"}}; {run}"#),
            run.replace("demo/", "検査/"),
            run.replace("scenario.mjs", "検査.mjs"),
            run.replace("scenario.mjs", "K.mjs"),
            format!("{run} 検査"),
            format!(r#"$r="Remove-Item"; {invoke}"#),
            format!("{run} --out $unknown"),
            format!("{run} > {script}"),
            format!("{run}; Remove-Item {script}"),
            format!(r#"{run}; [IO.File]::Delete("{script}")"#),
            run.replace("scripts/", "scripts/../scripts/"),
        ] {
            assert!(check(&body).skills.is_some(), "{body}");
        }
        assert!(check(&format!("{run}; Get-Content ~/.crunch-code/config.json")).keys.is_some());
        let wrapper = format!(r#"pwsh -NoProfile -NonInteractive -Command '{setup} {run}; exit $LASTEXITCODE'"#);
        let mut req = win_req(&wrapper, "posix");
        req.check_skills = true;
        assert!(evaluate_guard(&req).skills.is_none());
        req.op.command = Some(format!("PATH=./tmp {wrapper}"));
        assert!(evaluate_guard(&req).skills.is_some());
        req.op.command = Some(wrapper.replace("-Command", "-WorkingDirectory elsewhere -Command"));
        assert!(evaluate_guard(&req).skills.is_some());
    }

    #[test]
    fn guards_home_skills_and_allows_scratch_and_repo_skills() {
        let mut r_rm = win_req("rm -rf ~/.crunch-code/skills/demo", "posix");
        r_rm.check_skills = true;
        assert!(evaluate_guard(&r_rm).skills.is_some());

        let mut r_run = win_req(
            r#"node "C:\Users\me\.crunch-code\skills\demo\run.mjs" .; Write-Host "code=$LASTEXITCODE""#,
            "both",
        );
        r_run.check_skills = true;
        assert!(evaluate_guard(&r_run).skills.is_none());
    }

    #[test]
    fn fence_blocks_outside_writes_and_allows_inside_writes() {
        let mut r_out = win_req("echo x > src/app.js", "posix");
        r_out.fence_dirs = vec!["C:/Users/me/.crunch-code/scratch/abc123".to_string()];
        let res_out = evaluate_guard(&r_out);
        assert!(res_out.fence.is_some());

        let mut r_in = win_req("echo x > $CRUNCH_SCRATCH/draft.txt", "posix");
        r_in.fence_dirs = vec!["C:/Users/me/.crunch-code/scratch/abc123".to_string()];
        let res_in = evaluate_guard(&r_in);
        assert!(res_in.fence.is_none());
    }
}
