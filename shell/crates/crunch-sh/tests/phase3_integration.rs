use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

fn bin_path() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_crunch-sh"))
}

fn scratch_dir(name: &str) -> PathBuf {
    let base = std::env::var_os("CRUNCH_SCRATCH")
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join(format!("crunch_sh_p3_{name}_{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

struct ServeClient {
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    reader: BufReader<std::process::ChildStdout>,
    next_id: u64,
}

impl ServeClient {
    fn spawn() -> Self {
        let mut child = Command::new(bin_path())
            .arg("serve")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn crunch-sh serve");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        Self {
            child,
            stdin,
            reader: BufReader::new(stdout),
            next_id: 1,
        }
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        let line = serde_json::to_string(&json!({ "id": id, "method": method, "params": params }))
            .unwrap();
        writeln!(self.stdin, "{line}").unwrap();
        self.stdin.flush().unwrap();
        let mut resp = String::new();
        self.reader.read_line(&mut resp).unwrap();
        serde_json::from_str(&resp).expect("valid json response")
    }
}

impl Drop for ServeClient {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn cache_warm_hits_auto_invalidation_and_key_file_exclusion() {
    let dir = scratch_dir("cache");
    let ws = dir.join("ws");
    let data = dir.join(".crunch-code");
    fs::create_dir_all(&ws).unwrap();
    fs::create_dir_all(&data).unwrap();

    for i in 0..40 {
        fs::write(
            ws.join(format!("mod_{i:02}.rs")),
            format!("pub fn func_{i}() -> usize {{ {i} }}\n// needle_{i}\n"),
        )
        .unwrap();
    }
    let key_file = data.join("config.json");
    fs::write(&key_file, "{\"apiKey\":\"top-secret\"}\n").unwrap();

    let mut srv = ServeClient::spawn();
    let policy = json!({
        "workspace": ws,
        "off_limits": [data],
        "allow_keys": false
    });

    // Cold rg + fd
    let r1 = srv.call(
        "run",
        json!({ "cmd": "rg needle_15 .", "cwd": ws, "policy": policy }),
    );
    assert_eq!(r1["result"]["exit_code"], 0);
    assert!(r1["result"]["stdout"].as_str().unwrap().contains("needle_15"));

    // Warm rg + fd should record tree_hits and file_hits
    let r2 = srv.call(
        "run",
        json!({ "cmd": "rg needle_15 .", "cwd": ws, "policy": policy }),
    );
    assert_eq!(r2["result"]["exit_code"], 0);
    let r3 = srv.call(
        "run",
        json!({ "cmd": "fd mod_15 .", "cwd": ws, "policy": policy }),
    );
    assert_eq!(r3["result"]["exit_code"], 0);
    let stats = srv.call("cache_stats", json!({}))["result"].clone();
    assert!(
        stats["file_hits"].as_u64().unwrap() > 0 && stats["tree_hits"].as_u64().unwrap() > 0,
        "expected cache hits: {stats}"
    );

    // Built-in sed -i invalidates cache synchronously
    let r_sed = srv.call(
        "run",
        json!({ "cmd": "sed -i 's/needle_15/updated_15/g' mod_15.rs", "cwd": ws, "policy": policy }),
    );
    assert_eq!(r_sed["result"]["exit_code"], 0);
    let r_cat = srv.call(
        "run",
        json!({ "cmd": "cat mod_15.rs", "cwd": ws, "policy": policy }),
    );
    assert!(r_cat["result"]["stdout"].as_str().unwrap().contains("updated_15"));

    // External modification invalidates cache via OS watcher
    let target = ws.join("mod_01.rs");
    fs::write(&target, "pub fn func_1() -> usize { 999 }\n// external_edit_marker\n").unwrap();
    let mut saw_external = false;
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        let rc = srv.call(
            "run",
            json!({ "cmd": "cat mod_01.rs", "cwd": ws, "policy": policy }),
        );
        if rc["result"]["stdout"]
            .as_str()
            .unwrap_or("")
            .contains("external_edit_marker")
        {
            saw_external = true;
            break;
        }
        thread::sleep(Duration::from_millis(40));
    }
    assert!(saw_external, "OS watcher must invalidate cached file on external edit");

    // Key file read with allow_keys=true must NEVER enter the cache
    let before_files = srv.call("cache_stats", json!({}))["result"]["file_count"]
        .as_u64()
        .unwrap();
    let policy_allow = json!({
        "workspace": ws,
        "off_limits": [data],
        "allow_keys": true
    });
    let rk = srv.call(
        "run",
        json!({
            "cmd": format!("cat \"{}\"", key_file.display().to_string().replace('\\', "/")),
            "cwd": ws,
            "policy": policy_allow
        }),
    );
    assert_eq!(rk["result"]["exit_code"], 0);
    let after_files = srv.call("cache_stats", json!({}))["result"]["file_count"]
        .as_u64()
        .unwrap();
    assert_eq!(before_files, after_files, "key file must never be cached");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn dag_batch_runs_dependencies_passes_out_and_file_vars_and_handles_after_any() {
    let dir = scratch_dir("dag");
    let ws = dir.join("ws");
    let scratch = dir.join("scratch");
    fs::create_dir_all(&ws).unwrap();
    fs::create_dir_all(&scratch).unwrap();

    let mut srv = ServeClient::spawn();
    let resp = srv.call(
        "run_batch",
        json!({
            "cwd": ws,
            "spill_dir": scratch,
            "jobs": [
                { "id": "gen", "cmd": "echo hello-dag-42" },
                { "id": "failjob", "cmd": "exit 2" },
                { "id": "use_out", "after": ["gen"], "cmd": "echo GOT=$OUT_gen" },
                { "id": "use_file", "after": ["gen"], "cmd": "cat \"$FILE_gen\"" },
                { "id": "skipped_job", "after": ["failjob"], "cmd": "echo should-not-run" },
                { "id": "cleanup", "after_any": ["failjob"], "cmd": "echo cleaned-up" }
            ]
        }),
    );
    assert_eq!(resp["ok"], true, "dag response: {resp}");
    let results = resp["result"]["results"].as_array().unwrap();
    assert_eq!(results.len(), 6);
    assert_eq!(results[0]["exit_code"], 0);
    assert_eq!(results[1]["exit_code"], 2);
    assert_eq!(results[2]["exit_code"], 0);
    assert!(results[2]["stdout"].as_str().unwrap().contains("GOT=hello-dag-42"));
    assert_eq!(results[3]["exit_code"], 0);
    assert!(results[3]["stdout"].as_str().unwrap().contains("hello-dag-42"));
    assert_eq!(results[4]["exit_code"], 125);
    assert!(results[4]["stderr"].as_str().unwrap().contains("skipped"));
    assert_eq!(results[5]["exit_code"], 0);
    assert!(results[5]["stdout"].as_str().unwrap().contains("cleaned-up"));

    // Cycle detection rejects before executing anything
    let cyc = srv.call(
        "run_batch",
        json!({
            "cwd": ws,
            "jobs": [
                { "id": "a", "after": ["b"], "cmd": "echo a" },
                { "id": "b", "after": ["a"], "cmd": "echo b" }
            ]
        }),
    );
    assert_eq!(cyc["ok"], false);
    assert!(cyc["error"].as_str().unwrap().contains("cycle"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn sed_jq_awk_outline_and_smart_digest_builtins_work_and_inspect_accurately() {
    let dir = scratch_dir("ext");
    let ws = dir.join("ws");
    fs::create_dir_all(&ws).unwrap();

    fs::write(ws.join("sample.txt"), "one 10\ntwo 20\nthree 30\n").unwrap();
    fs::write(
        ws.join("data.json"),
        r#"{"name":"crunch","items":[{"id":1,"ok":true},{"id":2,"ok":false},{"id":3,"ok":true}]}"#,
    )
    .unwrap();
    fs::write(
        ws.join("demo.rs"),
        "pub struct Foo { x: i32 }\npub async fn run_it() {}\nfn helper() {}\n",
    )
    .unwrap();
    fs::write(
        ws.join("notes.md"),
        "# Title\nintro\n## Section A\n```js\nconst x = 1;\n```\n## Section B\ntext\n",
    )
    .unwrap();
    fs::write(
        ws.join("patch.diff"),
        "diff --git a/a.rs b/a.rs\n--- a/a.rs\n+++ b/a.rs\n@@ -1,2 +1,3 @@\n-old\n+new1\n+new2\n",
    )
    .unwrap();
    fs::write(
        ws.join("build.log"),
        "Compiling app v0.1.0\nwarning: unused var\nerror[E0308]: mismatched types\nFinished failed\n",
    )
    .unwrap();

    let mut srv = ServeClient::spawn();

    // inspect classifies sed -i as NOT read_only, while sed -n / jq / awk / outline / smart_digest ARE read_only
    let i_sed_ro = srv.call("inspect", json!({ "cmd": "sed -n '1,2p' sample.txt", "cwd": ws }));
    assert_eq!(i_sed_ro["result"]["read_only"], true);
    let i_sed_w = srv.call("inspect", json!({ "cmd": "sed -i 's/one/ONE/' sample.txt", "cwd": ws }));
    assert_eq!(i_sed_w["result"]["read_only"], false);
    let i_jq = srv.call("inspect", json!({ "cmd": "jq -r '.name' data.json", "cwd": ws }));
    assert_eq!(i_jq["result"]["read_only"], true);
    let i_out = srv.call("inspect", json!({ "cmd": "outline demo.rs", "cwd": ws }));
    assert_eq!(i_out["result"]["read_only"], true);

    // sed
    let r_sed = srv.call("run", json!({ "cmd": "sed -n '2,3p' sample.txt", "cwd": ws }));
    assert_eq!(r_sed["result"]["exit_code"], 0);
    assert_eq!(r_sed["result"]["stdout"].as_str().unwrap(), "two 20\nthree 30\n");

    // jq
    let r_jq = srv.call(
        "run",
        json!({ "cmd": "jq -r '.items | map(select(.ok == true) | .id) | join(\",\")' data.json", "cwd": ws }),
    );
    assert_eq!(r_jq["result"]["exit_code"], 0);
    assert_eq!(r_jq["result"]["stdout"].as_str().unwrap().trim(), "1,3");

    // awk
    let r_awk = srv.call(
        "run",
        json!({ "cmd": "awk '{ sum += $2 } END { print sum }' sample.txt", "cwd": ws }),
    );
    assert_eq!(r_awk["result"]["exit_code"], 0);
    assert_eq!(r_awk["result"]["stdout"].as_str().unwrap().trim(), "60");

    // outline
    let r_out = srv.call("run", json!({ "cmd": "outline demo.rs", "cwd": ws }));
    assert_eq!(r_out["result"]["exit_code"], 0);
    let out_s = r_out["result"]["stdout"].as_str().unwrap();
    assert!(out_s.contains("pub struct Foo") && out_s.contains("pub async fn run_it"));

    // smart_digest across JSON / Markdown / Diff / BuildLog
    let d_json = srv.call("run", json!({ "cmd": "smart_digest data.json", "cwd": ws }));
    assert!(d_json["result"]["stdout"].as_str().unwrap().contains("[digest:json"));
    let d_md = srv.call("run", json!({ "cmd": "smart_digest notes.md", "cwd": ws }));
    assert!(d_md["result"]["stdout"].as_str().unwrap().contains("[digest:md") && d_md["result"]["stdout"].as_str().unwrap().contains("## Section A"));
    let d_diff = srv.call("run", json!({ "cmd": "smart_digest patch.diff", "cwd": ws }));
    assert!(d_diff["result"]["stdout"].as_str().unwrap().contains("[digest:diff") && d_diff["result"]["stdout"].as_str().unwrap().contains("+2 -1"));
    let d_log = srv.call("run", json!({ "cmd": "smart_digest build.log", "cwd": ws }));
    assert!(d_log["result"]["stdout"].as_str().unwrap().contains("[digest:log") && d_log["result"]["stdout"].as_str().unwrap().contains("E0308"));

    let _ = fs::remove_dir_all(&dir);
}
