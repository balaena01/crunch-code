use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

fn bin_path() -> &'static str {
    env!("CARGO_BIN_EXE_crunch-sh")
}

fn scratch_dir(tag: &str) -> PathBuf {
    let base = std::env::var_os("CRUNCH_SCRATCH")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join(format!("crunch_sh_p1a_{tag}_{}", std::process::id()));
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

struct NdjsonClient {
    child: Child,
    stdin: ChildStdin,
    reader: BufReader<ChildStdout>,
    next_id: u64,
}

impl NdjsonClient {
    fn start() -> Self {
        let mut child = Command::new(bin_path())
            .arg("serve")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn crunch-sh serve");
        let stdin = child.stdin.take().unwrap();
        let reader = BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            stdin,
            reader,
            next_id: 1,
        }
    }

    fn send(&mut self, method: &str, params: Value) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        writeln!(
            self.stdin,
            "{}",
            json!({ "id": id, "method": method, "params": params })
        )
        .unwrap();
        self.stdin.flush().unwrap();
        id
    }

    fn recv(&mut self) -> Value {
        let mut line = String::new();
        let n = self.reader.read_line(&mut line).unwrap();
        assert!(n > 0, "unexpected EOF from crunch-sh serve");
        serde_json::from_str(line.trim()).expect("valid json line")
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        let id = self.send(method, params);
        let resp = self.recv();
        assert_eq!(resp["id"], id);
        resp
    }

    fn close(mut self) {
        drop(self.stdin);
        let st = self.child.wait().unwrap();
        assert!(st.success());
    }
}

#[test]
fn read_and_pipe_builtins_work_end_to_end() {
    let dir = scratch_dir("read_pipe");
    let sub = dir.join("sub");
    std::fs::create_dir_all(&sub).unwrap();
    std::fs::write(
        dir.join("lines.txt"),
        "line1 alpha\nline2 beta\nline3 alpha\nline4 gamma\nline5 delta\n",
    )
    .unwrap();
    std::fs::write(dir.join("lines2.txt"), "line1 alpha\nline2 BETA\nline3 alpha\nline4 gamma\nline5 delta\n").unwrap();
    std::fs::write(dir.join("nums.txt"), "10\n2\n2\n30\n1\n").unwrap();
    std::fs::write(dir.join("csv.txt"), "a,1,x\nb,2,y\nc,3,z\n").unwrap();
    std::fs::write(sub.join("note.md"), "hello from sub\n").unwrap();

    let mut cli = NdjsonClient::start();
    let cwd = dir.to_string_lossy().into_owned();

    let run = |cli: &mut NdjsonClient, cmd: &str| {
        let r = cli.call("run", json!({ "cmd": cmd, "cwd": cwd }));
        assert_eq!(r["ok"], true, "cmd failed: {cmd} -> {r}");
        r["result"].clone()
    };

    // grep
    let g = run(&mut cli, "grep -n alpha lines.txt");
    assert_eq!(g["exit_code"], 0);
    assert!(g["stdout"].as_str().unwrap().contains("1:line1 alpha"));
    assert!(g["stdout"].as_str().unwrap().contains("3:line3 alpha"));

    // find
    let f = run(&mut cli, "find . -name '*.md' -type f");
    assert_eq!(f["exit_code"], 0);
    assert!(f["stdout"].as_str().unwrap().contains("sub/note.md"));

    // find -delete rejected safely
    let f_del = run(&mut cli, "find . -delete");
    assert_ne!(f_del["exit_code"], 0);

    // head & tail
    let h = run(&mut cli, "head -n 2 lines.txt");
    assert_eq!(h["stdout"].as_str().unwrap(), "line1 alpha\nline2 beta\n");
    let t = run(&mut cli, "tail -n 2 lines.txt");
    assert_eq!(t["stdout"].as_str().unwrap(), "line4 gamma\nline5 delta\n");

    // slice
    let sl = run(&mut cli, "slice lines.txt:2-4");
    assert_eq!(sl["exit_code"], 0);
    let sl_out = sl["stdout"].as_str().unwrap();
    assert!(sl_out.contains("2: line2 beta"));
    assert!(sl_out.contains("4: line4 gamma"));
    assert!(!sl_out.contains("line1"));

    // stat & du
    let st = run(&mut cli, "stat lines.txt");
    assert_eq!(st["exit_code"], 0);
    assert!(st["stdout"].as_str().unwrap().contains("Type: regular file"));

    let du = run(&mut cli, "du -sb .");
    assert_eq!(du["exit_code"], 0);
    assert!(!du["stdout"].as_str().unwrap().trim().is_empty());

    // sort + uniq
    let su = run(&mut cli, "sort -n nums.txt | uniq -c");
    assert_eq!(su["exit_code"], 0);
    let su_out = su["stdout"].as_str().unwrap();
    assert!(su_out.contains("2 2"));
    assert!(su_out.contains("1 30"));

    // cut + tr
    let ct = run(&mut cli, "cut -d , -f 1,3 csv.txt | tr 'a-z' 'A-Z'");
    assert_eq!(ct["exit_code"], 0);
    assert_eq!(ct["stdout"].as_str().unwrap(), "A,X\nB,Y\nC,Z\n");

    // nl
    let nl = run(&mut cli, "nl -ba -w 2 -s ': ' nums.txt | head -n 2");
    assert_eq!(nl["stdout"].as_str().unwrap(), " 1: 10\n 2: 2\n");

    // diff
    let df = run(&mut cli, "diff -u lines.txt lines2.txt");
    assert_eq!(df["exit_code"], 1);
    let df_out = df["stdout"].as_str().unwrap();
    assert!(df_out.contains("-line2 beta"));
    assert!(df_out.contains("+line2 BETA"));

    // printf, basename, dirname, realpath, which, env
    let pf = run(&mut cli, "printf '%s=%d\\n' count 7");
    assert_eq!(pf["stdout"].as_str().unwrap(), "count=7\n");

    let bn = run(&mut cli, "basename /foo/bar/demo.rs .rs");
    assert_eq!(bn["stdout"].as_str().unwrap().trim(), "demo");

    let dn = run(&mut cli, "dirname /foo/bar/demo.rs");
    assert_eq!(dn["stdout"].as_str().unwrap().trim(), "/foo/bar");

    let rp = run(&mut cli, "realpath sub/note.md");
    assert_eq!(rp["exit_code"], 0);
    assert!(rp["stdout"].as_str().unwrap().contains("sub/note.md"));

    let wh = run(&mut cli, "which rg");
    assert_eq!(wh["exit_code"], 0);
    assert!(wh["stdout"].as_str().unwrap().contains("built-in"));

    let ev = run(&mut cli, "env TEST_VAR=hello printf '%s' ok");
    assert_eq!(ev["exit_code"], 0);
    assert_eq!(ev["stdout"].as_str().unwrap(), "ok");

    // xargs pipeline
    let xa = run(&mut cli, "fd -t f . | xargs wc -l");
    assert_eq!(xa["exit_code"], 0);
    assert!(xa["stdout"].as_str().unwrap().contains("total"));

    cli.close();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn guarded_fs_builtins_enforce_key_files_and_write_fence() {
    let dir = scratch_dir("fs_guard");
    let data = dir.join(".crunch-code");
    let scratch = data.join("scratch").join("s1");
    let repo = dir.join("repo");
    std::fs::create_dir_all(&scratch).unwrap();
    std::fs::create_dir_all(&repo).unwrap();
    std::fs::write(data.join("config.json"), r#"{"secret":"DO_NOT_READ"}"#).unwrap();
    std::fs::write(repo.join("keep.txt"), "keep\n").unwrap();

    let policy = json!({
        "workspace": repo,
        "extra_roots": [scratch],
        "off_limits": [data],
        "off_limits_except": [data.join("scratch")],
        "write_fence": [scratch],
        "allow_keys": false
    });

    let mut cli = NdjsonClient::start();
    let s_str = scratch.to_string_lossy().replace('\\', "/");
    let r_str = repo.to_string_lossy().replace('\\', "/");
    let k_str = data.join("config.json").to_string_lossy().replace('\\', "/");

    let run = |cli: &mut NdjsonClient, cmd: &str| {
        cli.call("run", json!({ "cmd": cmd, "cwd": repo, "policy": policy }))["result"].clone()
    };

    // Allowed inside write_fence: mkdir, touch, tee, cp, mv, rm
    assert_eq!(run(&mut cli, &format!("mkdir -p \"{s_str}/a/b\""))["exit_code"], 0);
    assert_eq!(run(&mut cli, &format!("touch \"{s_str}/a/b/f.txt\""))["exit_code"], 0);
    assert_eq!(
        run(&mut cli, &format!("echo hello | tee \"{s_str}/a/b/f.txt\""))["exit_code"],
        0
    );
    assert_eq!(
        run(&mut cli, &format!("cp \"{s_str}/a/b/f.txt\" \"{s_str}/a/copy.txt\""))["exit_code"],
        0
    );
    assert_eq!(
        run(&mut cli, &format!("mv \"{s_str}/a/copy.txt\" \"{s_str}/a/moved.txt\""))["exit_code"],
        0
    );
    assert!(scratch.join("a/moved.txt").exists());
    assert_eq!(run(&mut cli, &format!("rm -rf \"{s_str}/a\""))["exit_code"], 0);
    assert!(!scratch.join("a").exists());

    // Blocked outside write_fence (repo)
    assert_ne!(run(&mut cli, &format!("mkdir \"{r_str}/bad\""))["exit_code"], 0);
    assert_ne!(run(&mut cli, &format!("touch \"{r_str}/bad.txt\""))["exit_code"], 0);
    assert_ne!(run(&mut cli, &format!("echo x | tee \"{r_str}/bad.txt\""))["exit_code"], 0);
    assert_ne!(run(&mut cli, &format!("rm \"{r_str}/keep.txt\""))["exit_code"], 0);
    assert!(repo.join("keep.txt").exists());

    // Blocked on KEY_FILES (cp/mv/rm/touch/stat/grep)
    assert_ne!(run(&mut cli, &format!("cp \"{k_str}\" \"{s_str}/leaked.json\""))["exit_code"], 0);
    assert!(!scratch.join("leaked.json").exists());
    assert_ne!(run(&mut cli, &format!("rm \"{k_str}\""))["exit_code"], 0);
    assert!(data.join("config.json").exists());
    assert_ne!(run(&mut cli, &format!("stat \"{k_str}\""))["exit_code"], 0);

    cli.close();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn inspect_classifies_read_write_meta_accurately() {
    let dir = scratch_dir("inspect");
    let mut cli = NdjsonClient::start();

    let inspect = |cli: &mut NdjsonClient, cmd: &str| {
        let r = cli.call("inspect", json!({ "cmd": cmd, "cwd": dir }));
        assert_eq!(r["ok"], true);
        r["result"].clone()
    };

    // Pure read-only commands
    for cmd in [
        "grep -n foo a.txt",
        "find . -name '*.rs' -type f",
        "head -n 5 a.txt | tail -n 2",
        "slice a.txt:1-10",
        "stat a.txt",
        "du -sh .",
        "sort -n a.txt | uniq -c | cut -d ' ' -f 1",
        "diff -u a.txt b.txt",
        "fd -t f . | xargs wc -l",
        "basename /x/y.rs .rs",
        "dirname /x/y.rs",
        "realpath a.txt",
        "which rg",
        "env",
    ] {
        let res = inspect(&mut cli, cmd);
        assert_eq!(
            res["read_only"], true,
            "expected read_only=true for `{cmd}`, got: {res}"
        );
    }

    // Mutating / non-read-only commands
    for cmd in [
        "mkdir -p tmp/a",
        "rm -rf tmp",
        "cp a.txt b.txt",
        "mv a.txt b.txt",
        "touch new.txt",
        "echo hi | tee out.txt",
        "find . -delete",
        "sort -o sorted.txt a.txt",
        "fd -t f . | xargs rm",
        "env FOO=1 rm a.txt",
    ] {
        let res = inspect(&mut cli, cmd);
        assert_eq!(
            res["read_only"], false,
            "expected read_only=false for `{cmd}`, got: {res}"
        );
    }

    cli.close();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn run_batch_parallel_spill_fail_fast_and_cancel() {
    let dir = scratch_dir("batch");
    let spill = dir.join("spill");
    std::fs::create_dir_all(&spill).unwrap();
    std::fs::write(dir.join("big.txt"), "0123456789abcdef\n".repeat(1000)).unwrap();

    let mut cli = NdjsonClient::start();

    // 1. Parallel cmds + spill to CRUNCH_SCRATCH
    let r = cli.call(
        "run_batch",
        json!({
            "cmds": ["echo one", "cat big.txt", "echo three"],
            "cwd": dir,
            "max_output_bytes": 2048,
            "spill_dir": spill
        }),
    );
    assert_eq!(r["ok"], true);
    assert_eq!(r["result"]["failed_count"], 0);
    assert_eq!(r["result"]["results"].as_array().unwrap().len(), 3);
    let text = r["result"]["text"].as_str().unwrap();
    assert!(text.len() <= 2048);
    let sp = PathBuf::from(r["result"]["spilled_path"].as_str().unwrap());
    assert!(sp.starts_with(&spill));
    assert!(sp.exists());

    // 2. fail_fast stops remaining jobs
    let r_ff = cli.call(
        "run_batch",
        json!({
            "cmds": ["false", "sleep 5", "echo never"],
            "cwd": dir,
            "max_concurrency": 1,
            "fail_fast": true
        }),
    );
    assert_eq!(r_ff["ok"], true);
    assert!(r_ff["result"]["failed_count"].as_u64().unwrap() >= 1);
    assert_eq!(r_ff["result"]["results"][2]["exit_code"], 125);

    // 3. cancel by turn_id kills external batch children & grandchildren
    let pid_file = dir.join("batch_grand.pid");
    let script = dir.join("batch_sleep.mjs");
    std::fs::write(
        &script,
        format!(
            "import fs from 'node:fs';\nimport {{ spawn }} from 'node:child_process';\nconst c = spawn(process.execPath, ['-e', 'setTimeout(() => {{}}, 30000)'], {{ detached: process.platform === 'win32', stdio: 'ignore' }});\nc.unref();\nfs.writeFileSync({}, String(c.pid));\nsetTimeout(() => {{}}, 30000);\n",
            serde_json::to_string(&pid_file.to_string_lossy().into_owned()).unwrap()
        ),
    )
    .unwrap();

    let batch_id = cli.send(
        "run_batch",
        json!({
            "turn_id": "turn-batch-cancel",
            "cmds": [
                format!("node \"{}\"", script.to_string_lossy().replace('\\', "/")),
                "sleep 10"
            ],
            "cwd": dir
        }),
    );
    for _ in 0..80 {
        if pid_file.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    let cancel_id = cli.send("cancel", json!({ "turn_id": "turn-batch-cancel" }));
    let m1 = cli.recv();
    let m2 = cli.recv();
    let (c_msg, b_msg) = if m1["id"] == cancel_id { (m1, m2) } else { (m2, m1) };
    assert_eq!(c_msg["killed"], 1);
    assert_eq!(b_msg["id"], batch_id);
    if let Ok(raw) = std::fs::read_to_string(&pid_file) {
        if let Ok(gpid) = raw.trim().parse::<u32>() {
            assert!(!pid_is_alive(gpid), "batch grandchild PID {gpid} still alive");
        }
    }

    cli.close();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn session_repl_wait_for_port_and_kill_reaps_grandchildren() {
    let dir = scratch_dir("session");
    let mut cli = NdjsonClient::start();

    // 1. Interactive REPL with wait_for regex + write + read + kill
    let repl_script = dir.join("repl.mjs");
    std::fs::write(
        &repl_script,
        "import readline from 'node:readline';\nconsole.log('REPL_READY');\nconst rl = readline.createInterface({ input: process.stdin });\nrl.on('line', (l) => console.log('ECHO:' + l));\n",
    )
    .unwrap();

    let s1 = cli.call(
        "session",
        json!({
            "action": "start",
            "cmd": format!("node \"{}\"", repl_script.to_string_lossy().replace('\\', "/")),
            "cwd": dir,
            "wait_for": "REPL_READY",
            "timeout_ms": 5000
        }),
    );
    assert_eq!(s1["ok"], true);
    assert_eq!(s1["result"]["matched"], true);
    let sid = s1["result"]["id"].as_str().unwrap().to_string();

    let w1 = cli.call(
        "session",
        json!({
            "action": "write",
            "id": sid,
            "input": "hello-crunch\n",
            "wait_for": "ECHO:hello-crunch",
            "timeout_ms": 5000
        }),
    );
    assert_eq!(w1["ok"], true);
    assert_eq!(w1["result"]["matched"], true);
    assert!(w1["result"]["text"].as_str().unwrap().contains("ECHO:hello-crunch"));

    let k1 = cli.call("session", json!({ "action": "kill", "id": sid }));
    assert_eq!(k1["ok"], true);
    assert_eq!(k1["result"]["exited"], true);

    // 2. TCP server with wait_for: "port:<N>" + detached grandchild reaped on cancel(turn_id)
    let free_port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let pid_file = dir.join("srv_grand.pid");
    let srv_script = dir.join("srv.mjs");
    std::fs::write(
        &srv_script,
        format!(
            "import net from 'node:net';\nimport fs from 'node:fs';\nimport {{ spawn }} from 'node:child_process';\nconst g = spawn(process.execPath, ['-e', 'setTimeout(() => {{}}, 30000)'], {{ detached: process.platform === 'win32', stdio: 'ignore' }});\ng.unref();\nfs.writeFileSync({}, String(g.pid));\nconst s = net.createServer((sock) => sock.end('ok'));\ns.listen({free_port}, '127.0.0.1', () => console.log('LISTENING'));\n",
            serde_json::to_string(&pid_file.to_string_lossy().into_owned()).unwrap()
        ),
    )
    .unwrap();

    let t0 = Instant::now();
    let s2 = cli.call(
        "session",
        json!({
            "action": "start",
            "turn_id": "turn-srv",
            "cmd": format!("node \"{}\"", srv_script.to_string_lossy().replace('\\', "/")),
            "cwd": dir,
            "wait_for": format!("port:{free_port}"),
            "timeout_ms": 5000
        }),
    );
    assert_eq!(s2["ok"], true);
    assert_eq!(s2["result"]["matched"], true);
    assert!(t0.elapsed() < Duration::from_secs(5));

    let gpid: u32 = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(pid_is_alive(gpid), "session grandchild should be alive before cancel");

    let c = cli.call("cancel", json!({ "turn_id": "turn-srv" }));
    assert_eq!(c["ok"], true);
    assert_eq!(c["killed"], 1);
    std::thread::sleep(Duration::from_millis(100));
    assert!(
        !pid_is_alive(gpid),
        "session grandchild PID {gpid} should be dead after cancel(turn_id)"
    );

    cli.close();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn fold_compact_and_fence_truncation_work_via_run() {
    let dir = scratch_dir("compact");
    let mut log = String::new();
    for i in 0..8 {
        log.push_str(&format!("   Compiling crate_{i} v0.1.0\n"));
    }
    for i in 0..8 {
        log.push_str(&format!("test mod::case_{i} ... ok\n"));
    }
    log.push_str("error[E0308]: mismatched types\n");
    for _ in 0..5 {
        log.push_str("repeated warning line\n");
    }
    std::fs::write(dir.join("build.log"), &log).unwrap();

    let mut cli = NdjsonClient::start();
    let r = cli.call(
        "run",
        json!({
            "cmd": "cat build.log",
            "cwd": dir,
            "compact": true
        }),
    );
    assert_eq!(r["ok"], true);
    let out = r["result"]["text"].as_str().unwrap();
    assert!(out.contains("[folded 8 build lines]"));
    assert!(out.contains("[folded 8 passing test lines]"));
    assert!(out.contains("error[E0308]: mismatched types"));
    assert!(out.contains("[repeated 4 more times]"));

    cli.close();
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn session_kill_does_not_hang_when_setsid_grandchild_holds_pipe() {
    let dir = scratch_dir("session_setsid_pipe");
    let pid_file = dir.join("setsid_gc.pid");
    let script = dir.join("setsid_repl.mjs");
    std::fs::write(
        &script,
        format!(
            "import fs from 'node:fs';\nimport {{ spawn }} from 'node:child_process';\nconst g = spawn(process.execPath, ['-e', 'setTimeout(() => {{}}, 8000)'], {{ detached: true, stdio: 'inherit' }});\ng.unref();\nfs.writeFileSync({}, String(g.pid));\nconsole.log('SETSID_READY');\nsetInterval(() => {{}}, 1000);\n",
            serde_json::to_string(&pid_file.to_string_lossy().into_owned()).unwrap()
        ),
    )
    .unwrap();

    let mut cli = NdjsonClient::start();
    let s = cli.call(
        "session",
        json!({
            "action": "start",
            "cmd": format!("node \"{}\"", script.to_string_lossy()),
            "cwd": dir,
            "wait_for": "SETSID_READY",
            "timeout_ms": 5000
        }),
    );
    assert_eq!(s["ok"], true);
    assert_eq!(s["result"]["matched"], true);
    let sid = s["result"]["id"].as_str().unwrap().to_string();

    let gpid: u32 = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();

    let t0 = Instant::now();
    let k = cli.call("session", json!({ "action": "kill", "id": sid }));
    let elapsed = t0.elapsed();

    // Clean up our test's setsid grandchild before asserting.
    unsafe {
        libc::kill(gpid as i32, libc::SIGKILL);
    }

    assert_eq!(k["ok"], true);
    assert_eq!(k["result"]["exited"], true);
    assert!(
        elapsed < Duration::from_secs(3),
        "session kill hung for {:?} waiting on setsid pipe holder",
        elapsed
    );

    cli.close();
    let _ = std::fs::remove_dir_all(&dir);
}
