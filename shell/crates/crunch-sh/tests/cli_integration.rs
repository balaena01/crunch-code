use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

fn bin_path() -> &'static str {
    env!("CARGO_BIN_EXE_crunch-sh")
}

fn scratch_dir(tag: &str) -> PathBuf {
    let base = std::env::var_os("CRUNCH_SCRATCH")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join(format!("crunch_sh_cli_{tag}_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn pid_is_alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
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

#[test]
fn ndjson_serve_handles_hello_inspect_run_and_cancel() {
    let dir = scratch_dir("ndjson");
    let pid_file = dir.join("sleep_grandchild.pid");
    let script = dir.join("sleep_tree.mjs");
    std::fs::write(
        &script,
        format!(
            "import fs from 'node:fs';\nimport {{ spawn }} from 'node:child_process';\nconst c = spawn(process.execPath, ['-e', 'setTimeout(() => {{}}, 30000)'], {{ stdio: 'ignore' }});\nfs.writeFileSync({}, String(c.pid));\nsetTimeout(() => {{}}, 30000);\n",
            serde_json::to_string(&pid_file.to_string_lossy().into_owned()).unwrap()
        ),
    )
    .unwrap();

    let mut child = Command::new(bin_path())
        .arg("serve")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn crunch-sh serve");

    let mut stdin = child.stdin.take().unwrap();
    let mut reader = BufReader::new(child.stdout.take().unwrap());

    let mut send = |v: Value| {
        writeln!(stdin, "{v}").unwrap();
        stdin.flush().unwrap();
    };
    let mut recv = || -> Value {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        serde_json::from_str(line.trim()).expect("valid json line")
    };

    // 1. hello
    send(json!({ "id": 1, "method": "hello" }));
    let h = recv();
    assert_eq!(h["id"], 1);
    assert_eq!(h["ok"], true);
    assert_eq!(h["engine"], "crunch-sh");

    // 2. inspect
    send(json!({
        "id": 2,
        "method": "inspect",
        "params": { "cmd": "rg \"git push --force\" src", "cwd": dir }
    }));
    let ins = recv();
    assert_eq!(ins["id"], 2);
    assert_eq!(ins["ok"], true);
    assert_eq!(ins["result"]["read_only"], true);

    // 3. run builtin
    send(json!({
        "id": 3,
        "method": "run",
        "params": { "cmd": "echo ok", "cwd": dir }
    }));
    let run_res = recv();
    assert_eq!(run_res["id"], 3);
    assert_eq!(run_res["result"]["exit_code"], 0);
    assert_eq!(run_res["result"]["stdout"].as_str().unwrap().trim(), "ok");

    // 4. run external + cancel by turn_id
    send(json!({
        "id": 4,
        "method": "run",
        "params": {
            "turn_id": "t-cancel",
            "cmd": format!("node \"{}\"", script.to_string_lossy().replace('\\', "/")),
            "cwd": dir
        }
    }));
    for _ in 0..80 {
        if pid_file.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    send(json!({
        "id": 5,
        "method": "cancel",
        "params": { "turn_id": "t-cancel" }
    }));

    let r1 = recv();
    let r2 = recv();
    let (cancel_resp, run_resp) = if r1["id"] == 5 { (r1, r2) } else { (r2, r1) };
    assert_eq!(cancel_resp["ok"], true);
    assert_eq!(cancel_resp["killed"], 1);
    assert_eq!(run_resp["id"], 4);
    assert_eq!(run_resp["result"]["timed_out"], true);

    if let Ok(raw) = std::fs::read_to_string(&pid_file) {
        if let Ok(gpid) = raw.trim().parse::<u32>() {
            assert!(!pid_is_alive(gpid), "cancelled grandchild PID {gpid} still alive");
        }
    }

    drop(stdin);
    let status = child.wait().unwrap();
    assert!(status.success());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn wrap_passthrough_preserves_json_stdio_exit_code_and_kills_grandchildren() {
    let dir = scratch_dir("wrap");
    let pid_file = dir.join("wrap_grandchild.pid");
    let script = dir.join("fake_cli.mjs");
    std::fs::write(
        &script,
        format!(
            "import fs from 'node:fs';\nimport {{ spawn }} from 'node:child_process';\nconst c = spawn(process.execPath, ['-e', 'setTimeout(() => {{}}, 30000)'], {{ detached: process.platform === 'win32', stdio: 'ignore' }});\nc.unref();\nfs.writeFileSync({}, String(c.pid));\nconsole.log(JSON.stringify({{ type: 'init', ok: true }}));\nprocess.exit(42);\n",
            serde_json::to_string(&pid_file.to_string_lossy().into_owned()).unwrap()
        ),
    )
    .unwrap();

    let t0 = Instant::now();
    let out = Command::new(bin_path())
        .args(["wrap", "--", "node", &script.to_string_lossy()])
        .output()
        .expect("run crunch-sh wrap");
    assert!(t0.elapsed() < Duration::from_secs(5));
    assert_eq!(out.status.code(), Some(42));

    let line = String::from_utf8_lossy(&out.stdout);
    let parsed: Value = serde_json::from_str(line.trim()).expect("exact JSON line passed through");
    assert_eq!(parsed["type"], "init");
    assert_eq!(parsed["ok"], true);

    let gpid: u32 = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(
        !pid_is_alive(gpid),
        "grandchild PID {gpid} should be dead after wrap exited"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(windows)]
#[test]
fn wrap_force_kill_reaps_child_and_detached_grandchild() {
    let dir = scratch_dir("wrap_kill");
    let pid_file = dir.join("wrap_kill_grandchild.pid");
    let script = dir.join("long_cli.mjs");
    std::fs::write(
        &script,
        format!(
            "import fs from 'node:fs';\nimport {{ spawn }} from 'node:child_process';\nconst c = spawn(process.execPath, ['-e', 'setTimeout(() => {{}}, 30000)'], {{ detached: true, stdio: 'ignore' }});\nc.unref();\nfs.writeFileSync({}, String(c.pid));\nsetTimeout(() => {{}}, 30000);\n",
            serde_json::to_string(&pid_file.to_string_lossy().into_owned()).unwrap()
        ),
    )
    .unwrap();

    let mut child = Command::new(bin_path())
        .args(["wrap", "--", "node", &script.to_string_lossy()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn crunch-sh wrap");

    for _ in 0..80 {
        if pid_file.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    let gpid: u32 = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(pid_is_alive(gpid), "grandchild should be alive before kill");

    // Hard-kill crunch-sh wrap; OS closes Job Object handle (KILL_ON_JOB_CLOSE) -> kills child + grandchild.
    child.kill().unwrap();
    let _ = child.wait();
    std::thread::sleep(Duration::from_millis(100));

    assert!(
        !pid_is_alive(gpid),
        "grandchild PID {gpid} should be dead after wrap was killed"
    );

    let _ = std::fs::remove_dir_all(&dir);
}
