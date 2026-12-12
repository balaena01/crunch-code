mod ast;
mod builtins;
mod builtins_ext;
mod builtins_fs;
mod builtins_probe;
mod builtins_read;
mod builtins_text;
mod cache;
mod capture;
mod engine;
mod output;
mod policy;
mod protocol;
mod read_stream;
mod search_args;
mod session;

use std::ffi::OsString;
use std::sync::Arc;

use crunch_proc::AbortHandle;
use tokio::sync::Notify;

fn main() {
    let args: Vec<OsString> = std::env::args_os().collect();

    // Early branch BEFORE tokio initialization for isolated Windows CTRL_BREAK_EVENT delivery.
    #[cfg(windows)]
    if args.get(1).and_then(|s| s.to_str()) == Some("__send-break") {
        let pid = args
            .get(2)
            .and_then(|s| s.to_str())
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0);
        std::process::exit(crunch_proc::deliver_ctrl_break_to_pid(pid));
    }

    // Early branch BEFORE tokio initialization for `crunch-sh wrap -- <exe> <args...>`.
    // Keeps startup latency minimal (< 10 ms) and passes stdio through unchanged.
    if args.get(1).and_then(|s| s.to_str()) == Some("wrap") {
        let mut idx = 2usize;
        if args.get(idx).and_then(|s| s.to_str()) == Some("--") {
            idx += 1;
        }
        let Some(prog) = args.get(idx) else {
            eprintln!("usage: crunch-sh wrap -- <executable> [args...]");
            std::process::exit(2);
        };
        let child_args = &args[idx + 1..];
        match crunch_proc::run_wrap_passthrough(prog, child_args) {
            Ok(code) => std::process::exit(code),
            Err(e) => {
                eprintln!("crunch-sh wrap error: {e}");
                std::process::exit(1);
            }
        }
    }

    let sub = args
        .get(1)
        .and_then(|s| s.to_str())
        .unwrap_or("serve")
        .to_string();
    match sub.as_str() {
        "--version" | "-V" => {
            println!("crunch-sh {}", protocol::VERSION);
            return;
        }
        "hello" => {
            println!("{}", protocol::hello_payload());
            return;
        }
        "img" => {
            use std::io::{Read, Write};
            let op = args
                .get(2)
                .and_then(|s| s.to_str())
                .unwrap_or("");
            match op {
                "import-character" => {
                    let raw = if let Some(arg) = args.get(3) {
                        arg.to_string_lossy().into_owned()
                    } else {
                        let mut buf = String::new();
                        if let Err(e) = std::io::stdin().read_to_string(&mut buf) {
                            eprintln!("stdin read error: {e}");
                            std::process::exit(2);
                        }
                        buf
                    };
                    match serde_json::from_str::<crunch_img::ImportCharacterRequest>(&raw)
                        .map_err(|e| format!("bad json: {e}"))
                        .and_then(|req| crunch_img::import_character(&req))
                    {
                        Ok(res) => {
                            println!(
                                "{}",
                                serde_json::to_string(&res).unwrap_or_else(|_| "{}".to_string())
                            );
                        }
                        Err(e) => {
                            eprintln!("{e}");
                            std::process::exit(1);
                        }
                    }
                }
                "decode-png" | "decode-jpeg" => {
                    let mut buf = Vec::new();
                    if let Err(e) = std::io::stdin().read_to_end(&mut buf) {
                        eprintln!("stdin read error: {e}");
                        std::process::exit(2);
                    }
                    let img = if op == "decode-png" {
                        crunch_img::decode_png(&buf)
                    } else {
                        crunch_img::decode_jpeg(&buf).ok_or_else(|| "invalid jpeg".to_string())
                    };
                    match img {
                        Ok(im) => {
                            let mut out = std::io::stdout().lock();
                            let _ = out.write_all(&(im.width as u32).to_le_bytes());
                            let _ = out.write_all(&(im.height as u32).to_le_bytes());
                            let _ = out.write_all(&im.data);
                            let _ = out.flush();
                        }
                        Err(e) => {
                            eprintln!("{e}");
                            std::process::exit(1);
                        }
                    }
                }
                "encode-png" => {
                    let mut buf = Vec::new();
                    if let Err(e) = std::io::stdin().read_to_end(&mut buf) {
                        eprintln!("stdin read error: {e}");
                        std::process::exit(2);
                    }
                    if buf.len() < 8 {
                        eprintln!("truncated header");
                        std::process::exit(2);
                    }
                    let w = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
                    let h = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]) as usize;
                    let im = crunch_img::RgbaImage {
                        width: w,
                        height: h,
                        data: buf[8..].to_vec(),
                    };
                    match crunch_img::encode_png(&im) {
                        Ok(png) => {
                            let mut out = std::io::stdout().lock();
                            let _ = out.write_all(&png);
                            let _ = out.flush();
                        }
                        Err(e) => {
                            eprintln!("{e}");
                            std::process::exit(1);
                        }
                    }
                }
                "mask" => {
                    let cols = args
                        .get(3)
                        .and_then(|s| s.to_str())
                        .and_then(|s| s.parse::<usize>().ok())
                        .unwrap_or(1);
                    let rows = args
                        .get(4)
                        .and_then(|s| s.to_str())
                        .and_then(|s| s.parse::<usize>().ok())
                        .unwrap_or(1);
                    let mut buf = Vec::new();
                    if let Err(e) = std::io::stdin().read_to_end(&mut buf) {
                        eprintln!("stdin read error: {e}");
                        std::process::exit(2);
                    }
                    if buf.len() < 8 {
                        eprintln!("truncated header");
                        std::process::exit(2);
                    }
                    let w = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
                    let h = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]) as usize;
                    let im = crunch_img::RgbaImage {
                        width: w,
                        height: h,
                        data: buf[8..].to_vec(),
                    };
                    let mask = crunch_img::mask_of(&im, cols, rows);
                    let mut out = std::io::stdout().lock();
                    let _ = out.write_all(&mask);
                    let _ = out.flush();
                }
                _ => {
                    eprintln!("usage: crunch-sh img <import-character|decode-png|decode-jpeg|encode-png|mask>");
                    std::process::exit(2);
                }
            }
            return;
        }
        "guard" => {
            use std::io::Read;
            let raw = if let Some(arg) = args.get(2) {
                arg.to_string_lossy().into_owned()
            } else {
                let mut buf = String::new();
                if let Err(e) = std::io::stdin().read_to_string(&mut buf) {
                    eprintln!("failed to read stdin: {e}");
                    std::process::exit(2);
                }
                buf
            };
            match serde_json::from_str::<crunch_guard::EvaluateRequest>(&raw) {
                Ok(req) => {
                    let res = crunch_guard::evaluate_guard(&req);
                    println!(
                        "{}",
                        serde_json::to_string(&res).unwrap_or_else(|_| "{}".to_string())
                    );
                }
                Err(e) => {
                    eprintln!("bad guard json: {e}");
                    std::process::exit(2);
                }
            }
            return;
        }
        "inspect" => {
            let Some(cmd) = args.get(2).map(|s| s.to_string_lossy().into_owned()) else {
                eprintln!("usage: crunch-sh inspect <cmd> [--cwd <dir>]");
                std::process::exit(2);
            };
            let mut cwd: Option<String> = None;
            let mut i = 3usize;
            while i < args.len() {
                if args[i].to_string_lossy() == "--cwd" {
                    i += 1;
                    cwd = args.get(i).map(|s| s.to_string_lossy().into_owned());
                }
                i += 1;
            }
            match engine::resolve_cwd(cwd.as_deref())
                .and_then(|c| ast::inspect_command(&cmd, &c, None))
            {
                Ok((_, info)) => {
                    println!(
                        "{}",
                        serde_json::to_string(&info).unwrap_or_else(|_| "{}".to_string())
                    );
                }
                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(2);
                }
            }
            return;
        }
        _ => {}
    }

    let rt = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("failed to start runtime: {e}");
            std::process::exit(1);
        }
    };

    let code = rt.block_on(async move {
        match sub.as_str() {
            "serve" => {
                if let Err(e) = protocol::serve_ndjson().await {
                    eprintln!("serve error: {e}");
                    return 1;
                }
                0
            }
            "run" => {
                let Some(cmd) = args.get(2).map(|s| s.to_string_lossy().into_owned()) else {
                    eprintln!("usage: crunch-sh run <cmd> [--cwd <dir>] [--timeout-ms <ms>]");
                    return 2;
                };
                let mut cwd = None;
                let mut timeout_ms = None;
                let mut compact = false;
                let mut i = 3usize;
                while i < args.len() {
                    match args[i].to_string_lossy().as_ref() {
                        "--cwd" => {
                            i += 1;
                            cwd = args.get(i).map(|s| s.to_string_lossy().into_owned());
                        }
                        "--timeout-ms" => {
                            i += 1;
                            timeout_ms = args
                                .get(i)
                                .and_then(|s| s.to_string_lossy().parse::<u64>().ok());
                        }
                        "--compact" => compact = true,
                        _ => {}
                    }
                    i += 1;
                }
                let params = engine::RunParams {
                    cmd,
                    cwd,
                    timeout_ms,
                    compact: Some(compact),
                    ..Default::default()
                };
                let res = engine::run_command(params, AbortHandle::new(), Arc::new(Notify::new())).await;
                print!("{}", res.text);
                res.exit_code
            }
            other => {
                eprintln!("unknown subcommand '{other}' (expected: serve, run, inspect, guard, img, hello, wrap)");
                2
            }
        }
    });

    if code != 0 {
        std::process::exit(code);
    }
}

#[cfg(test)]
mod integration_tests {
    use super::*;
    use crate::policy::{AccessPolicy, DEFAULT_KEY_FILES};
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    fn scratch_dir(tag: &str) -> PathBuf {
        let base = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join(format!("crunch_sh_it_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn builtins_rg_fd_cat_ls_wc_and_posix_pipeline_work() {
        let dir = scratch_dir("builtins");
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.txt"), "alpha beta\ngamma alpha\n").unwrap();
        std::fs::write(dir.join("sub/b.txt"), "alpha delta\n").unwrap();

        let run = |cmd: &str| {
            let cwd = dir.to_string_lossy().into_owned();
            let cmd_s = cmd.to_string();
            async move {
                engine::run_command(
                    engine::RunParams {
                        cmd: cmd_s,
                        cwd: Some(cwd),
                        ..Default::default()
                    },
                    AbortHandle::new(),
                    Arc::new(Notify::new()),
                )
                .await
            }
        };

        let r_echo = run("echo ok").await;
        assert_eq!(r_echo.exit_code, 0);
        assert_eq!(r_echo.stdout.trim(), "ok");
        assert!(r_echo.used_builtin && !r_echo.used_external);

        let r_rg = run("rg alpha . | wc -l").await;
        assert_eq!(r_rg.exit_code, 0);
        assert_eq!(r_rg.stdout.trim(), "3");
        assert!(r_rg.used_builtin && !r_rg.used_external);

        let r_fd = run("fd -t f . | wc -l").await;
        assert_eq!(r_fd.exit_code, 0);
        assert_eq!(r_fd.stdout.trim(), "2");

        let r_cat = run("cat a.txt | wc -w").await;
        assert_eq!(r_cat.exit_code, 0);
        assert_eq!(r_cat.stdout.trim(), "4");

        let r_ls = run("ls").await;
        assert_eq!(r_ls.exit_code, 0);
        assert!(r_ls.stdout.contains("a.txt"));
        assert!(r_ls.stdout.contains("sub/"));

        let r_test = run("[ -f a.txt ] && echo yes").await;
        assert_eq!(r_test.exit_code, 0);
        assert_eq!(r_test.stdout.trim(), "yes");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn policy_blocks_cat_rg_and_redirect_on_key_files_and_fence() {
        let dir = scratch_dir("policy");
        let data = dir.join(".crunch-code");
        let scratch = data.join("scratch").join("s1");
        let repo = dir.join("repo");
        std::fs::create_dir_all(&scratch).unwrap();
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::write(data.join("config.json"), r#"{"apiKey":"SECRET_VALUE"}"#).unwrap();
        std::fs::write(repo.join("normal.txt"), "hello\n").unwrap();

        let policy = AccessPolicy {
            workspace: Some(repo.clone()),
            extra_roots: vec![scratch.clone()],
            off_limits: vec![data.clone()],
            off_limits_except: vec![data.join("scratch")],
            key_files: DEFAULT_KEY_FILES.iter().map(|s| (*s).to_string()).collect(),
            write_fence: Some(vec![scratch.clone()]),
            allow_keys: false,
        };

        // Direct cat of key file is blocked.
        let r_cat = engine::run_command(
            engine::RunParams {
                cmd: format!("cat \"{}\"", data.join("config.json").to_string_lossy().replace('\\', "/")),
                cwd: Some(repo.to_string_lossy().into_owned()),
                policy: Some(policy.clone()),
                ..Default::default()
            },
            AbortHandle::new(),
            Arc::new(Notify::new()),
        )
        .await;
        assert_ne!(r_cat.exit_code, 0);
        assert!(!r_cat.stdout.contains("SECRET_VALUE"));

        // rg walking the parent directory skips key files automatically.
        let r_rg = engine::run_command(
            engine::RunParams {
                cmd: "rg SECRET_VALUE .".to_string(),
                cwd: Some(dir.to_string_lossy().into_owned()),
                policy: Some(policy.clone()),
                ..Default::default()
            },
            AbortHandle::new(),
            Arc::new(Notify::new()),
        )
        .await;
        assert_ne!(r_rg.exit_code, 0);
        assert!(!r_rg.stdout.contains("SECRET_VALUE"));

        // Redirect outside write_fence is blocked; inside write_fence succeeds.
        let r_fence_bad = engine::run_command(
            engine::RunParams {
                cmd: "echo hi > blocked.txt".to_string(),
                cwd: Some(repo.to_string_lossy().into_owned()),
                policy: Some(policy.clone()),
                ..Default::default()
            },
            AbortHandle::new(),
            Arc::new(Notify::new()),
        )
        .await;
        assert_ne!(r_fence_bad.exit_code, 0);
        assert!(!repo.join("blocked.txt").exists());

        let ok_file = scratch.join("allowed.txt");
        let r_fence_ok = engine::run_command(
            engine::RunParams {
                cmd: format!("echo hi > \"{}\"", ok_file.to_string_lossy().replace('\\', "/")),
                cwd: Some(repo.to_string_lossy().into_owned()),
                policy: Some(policy),
                ..Default::default()
            },
            AbortHandle::new(),
            Arc::new(Notify::new()),
        )
        .await;
        assert_eq!(r_fence_ok.exit_code, 0);
        assert!(ok_file.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn orphan_pipe_grandchild_is_reaped_fast_without_hang() {
        let dir = scratch_dir("orphan");
        let pid_file = dir.join("grandchild.pid");
        let script = dir.join("spawn_orphan.mjs");
        std::fs::write(
            &script,
            format!(
                "import fs from 'node:fs';\nimport {{ spawn }} from 'node:child_process';\nconst c = spawn(process.execPath, ['-e', 'setTimeout(() => {{}}, 30000)'], {{ detached: process.platform === 'win32', stdio: 'inherit' }});\nc.unref();\nfs.writeFileSync({}, String(c.pid));\nconsole.log('PARENT_READY');\nprocess.exit(0);\n",
                serde_json::to_string(&pid_file.to_string_lossy().into_owned()).unwrap()
            ),
        )
        .unwrap();

        let t0 = Instant::now();
        let res = engine::run_command(
            engine::RunParams {
                cmd: format!("node \"{}\"", script.to_string_lossy().replace('\\', "/")),
                cwd: Some(dir.to_string_lossy().into_owned()),
                timeout_ms: Some(10_000),
                ..Default::default()
            },
            AbortHandle::new(),
            Arc::new(Notify::new()),
        )
        .await;
        let elapsed = t0.elapsed();

        assert_eq!(res.exit_code, 0);
        assert!(res.stdout.contains("PARENT_READY"));
        assert!(
            elapsed < Duration::from_secs(3),
            "orphan pipe stalled for {:?}",
            elapsed
        );
        assert!(res.reaped_helpers >= 1, "expected surviving grandchild to be reaped");

        let gpid: u32 = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(
            !pid_is_alive(gpid),
            "grandchild PID {gpid} should have been terminated"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cancel_terminates_running_external_process_tree() {
        let dir = scratch_dir("cancel");
        let pid_file = dir.join("sleeper.pid");
        let script = dir.join("sleeper.mjs");
        std::fs::write(
            &script,
            format!(
                "import fs from 'node:fs';\nimport {{ spawn }} from 'node:child_process';\nconst c = spawn(process.execPath, ['-e', 'setTimeout(() => {{}}, 30000)'], {{ stdio: 'ignore' }});\nfs.writeFileSync({}, String(c.pid));\nsetTimeout(() => {{}}, 30000);\n",
                serde_json::to_string(&pid_file.to_string_lossy().into_owned()).unwrap()
            ),
        )
        .unwrap();

        let abort = AbortHandle::new();
        let notify = Arc::new(Notify::new());
        let abort_c = abort.clone();
        let notify_c = notify.clone();
        let pid_wait = pid_file.clone();

        tokio::spawn(async move {
            for _ in 0..80 {
                if pid_wait.exists() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            abort_c.trigger();
            notify_c.notify_waiters();
        });

        let t0 = Instant::now();
        let res = engine::run_command(
            engine::RunParams {
                cmd: format!("node \"{}\"", script.to_string_lossy().replace('\\', "/")),
                cwd: Some(dir.to_string_lossy().into_owned()),
                ..Default::default()
            },
            abort,
            notify,
        )
        .await;

        assert!(res.timed_out);
        assert_eq!(res.exit_code, 124);
        assert!(t0.elapsed() < Duration::from_secs(5));

        if let Ok(raw) = std::fs::read_to_string(&pid_file) {
            if let Ok(gpid) = raw.trim().parse::<u32>() {
                assert!(!pid_is_alive(gpid), "cancelled grandchild PID {gpid} still alive");
            }
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    fn pid_is_alive(pid: u32) -> bool {
        #[cfg(windows)]
        {
            use std::process::Command;
            let out = Command::new("tasklist")
                .args(["/FI", &format!("PID eq {pid}"), "/NH"])
                .output();
            match out {
                Ok(o) => String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()),
                Err(_) => false,
            }
        }
        #[cfg(unix)]
        {
            unsafe { libc::kill(pid as i32, 0) == 0 }
        }
    }
}
