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
    let data = dir.join("synthetic-data");
    fs::create_dir_all(&ws).unwrap();
    fs::create_dir_all(&data).unwrap();

    for i in 0..40 {
        fs::write(
            ws.join(format!("mod_{i:02}.rs")),
            format!("pub fn func_{i}() -> usize {{ {i} }}\n// needle_{i}\n"),
        )
        .unwrap();
    }
    fs::write(data.join("config.json"), "synthetic fixture\n").unwrap();
    fs::write(data.join("ordinary.txt"), "ordinary fixture\n").unwrap();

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
    #[cfg(windows)]
    assert!(
        stats["parent_reuses"].as_u64().unwrap() > 0,
        "expected warm sibling hits with an off-limits root: {stats}"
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

    // A fresh metadata check can see this edit before the watcher delivers its event.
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
    assert!(saw_external, "external edit must be visible");
    drop(srv);

    // Pending events for either edited module can evict unrelated entries. Use a
    // fresh process with no other cache traffic and no writes during these reads.
    let mut isolated = ServeClient::spawn();
    let mut fixture_policy = json!({
        "workspace": dir,
        "off_limits": [data],
        "off_limits_except": [data],
        "allow_keys": false
    });
    let denied = isolated.call(
        "run",
        json!({"cmd":"cat synthetic-data/config.json", "cwd":dir, "policy":fixture_policy}),
    );
    assert_ne!(denied["result"]["exit_code"], 0);
    assert_eq!(denied["result"]["stdout"], "");
    fixture_policy["allow_keys"] = json!(true);
    for _ in 0..2 {
        let read = isolated.call(
            "run",
            json!({"cmd":"cat synthetic-data/config.json", "cwd":dir, "policy":fixture_policy}),
        );
        assert_eq!(read["result"]["exit_code"], 0);
        assert_eq!(read["result"]["stdout"], "synthetic fixture\n");
        let stats = isolated.call("cache_stats", json!({}))["result"].clone();
        for field in ["file_count", "file_bytes", "file_hits", "file_misses"] {
            assert_eq!(stats[field], 0, "protected read touched {field}: {stats}");
        }
    }
    // The exception permits caching ordinary siblings, so blanket exclusion cannot pass.
    let ordinary = isolated.call(
        "run",
        json!({"cmd":"cat synthetic-data/ordinary.txt", "cwd":dir, "policy":fixture_policy}),
    );
    assert_eq!(ordinary["result"]["stdout"], "ordinary fixture\n");
    let stats = isolated.call("cache_stats", json!({}))["result"].clone();
    assert_eq!(
        stats["file_misses"], 1,
        "ordinary read skipped cache: {stats}"
    );
    drop(isolated);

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

    // --help / -h self-discovery on custom built-ins
    for (cmd, needle) in [
        ("outline --help", "Usage: outline"),
        ("outline -h", "--max-lines"),
        ("slice --help", "Usage: slice"),
        ("slice -h", "<file>:<start>-<end>"),
        ("smart_digest --help", "Usage: smart_digest"),
        ("smart_digest -h", "--format"),
    ] {
        let r = srv.call("run", json!({ "cmd": cmd, "cwd": ws }));
        assert_eq!(r["result"]["exit_code"], 0, "help failed for {cmd}: {r}");
        assert!(
            r["result"]["stdout"].as_str().unwrap().contains(needle),
            "expected '{needle}' in {cmd} output: {r}"
        );
    }

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn sh_plus_job_timeout_is_local_and_batch_deadline_cancels_queued_jobs() {
    let dir = scratch_dir("batch_timeout");
    let mut srv = ServeClient::spawn();
    for dag in [false, true] {
        let mut jobs = json!([
            {"cmd":"echo partial && sleep 2", "timeout_ms":100},
            {"cmd":"sleep 0.15 && echo finished"},
            {"cmd":"echo next"}
        ]);
        if dag {
            jobs[0]["id"] = json!("slow");
            jobs[2]["after_any"] = json!(["slow"]);
            jobs.as_array_mut()
                .unwrap()
                .push(json!({"cmd":"echo no", "after":["slow"]}));
        }
        let resp = srv.call(
            "run_batch",
            json!({
                "cwd":dir, "spill_dir":dir, "jobs":jobs, "max_concurrency":2, "timeout_ms":3000
            }),
        );
        let result = &resp["result"];
        assert_eq!(result["timed_out"], false, "{resp}");
        let rows = &result["results"];
        assert_eq!(rows[0]["exit_code"], 124, "{resp}");
        assert_eq!(rows[0]["timed_out"], true);
        assert_eq!(rows[0]["stdout"].as_str().unwrap().trim(), "partial");
        assert_eq!(rows[1]["exit_code"], 0);
        assert_eq!(rows[1]["stdout"].as_str().unwrap().trim(), "finished");
        assert_eq!(rows[2]["exit_code"], 0);
        if dag {
            assert_eq!(rows[3]["exit_code"], 125);
        }
    }
    for dag in [false, true] {
        for fail_fast in [false, true] {
            let cmd = if fail_fast { "exit 7" } else { "sleep 2" };
            let mut jobs = json!([{"cmd":cmd}, {"cmd":"echo late > late.txt"}]);
            if dag {
                jobs[0]["id"] = json!("first");
            }
            let resp = srv.call(
                "run_batch",
                json!({
                    "cwd":dir, "spill_dir":dir, "jobs":jobs, "max_concurrency":1,
                    "fail_fast":fail_fast, "batch_timeout_ms":if fail_fast { 3000 } else { 80 }
                }),
            );
            let result = &resp["result"];
            assert_eq!(result["timed_out"], !fail_fast, "{resp}");
            assert_eq!(result["results"][1]["exit_code"], 125, "{resp}");
            assert!(!dir.join("late.txt").exists());
        }
    }
    let collision = srv.call(
        "run_batch",
        json!({
            "cwd":dir, "jobs":[{"id":"a-b","cmd":"echo a"},{"id":"a_b","cmd":"echo b"}]
        }),
    );
    assert_eq!(collision["ok"], false);
    assert!(collision["error"].as_str().unwrap().contains("overwrite"));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn sh_plus_output_preserves_full_spills_and_prioritizes_failure() {
    let dir = scratch_dir("preview");
    let mut srv = ServeClient::spawn();
    let raw = format!(
        "{}日本語\n{}END\n",
        "a".repeat(16383),
        "test a ... ok\n".repeat(4000)
    );
    fs::write(dir.join("input"), &raw).unwrap();
    let run = srv.call(
        "run",
        json!({
            "cwd":dir, "cmd":"cat input && echo diagnostic >&2", "output_mode":"preview",
            "max_output_bytes":512, "spill_dir":dir
        }),
    );
    let result = &run["result"];
    assert_eq!(result["exit_code"], 0, "{}", result["text"]);
    assert!(result["text"].as_str().unwrap().len() <= 512);
    assert!(result["text"].as_str().unwrap().contains("diagnostic"));
    assert_eq!(result["stdout"], "");
    assert_eq!(result["stderr"], "");
    assert_eq!(result["raw_bytes"], raw.len() + "diagnostic\n".len());
    let full = fs::read_to_string(result["spilled_path"].as_str().unwrap()).unwrap();
    assert!(full == format!("{raw}[stderr]\ndiagnostic\n"));
    let run = srv.call(
        "run_batch",
        json!({
            "cwd":dir, "output_mode":"preview", "spill_dir":dir, "max_output_bytes":1024, "jobs":[
                {"cmd":"cat input", "max_output_bytes":300},
                {"cmd":"echo failure-detail && exit 8"},
                {"cmd":"cat input"}
            ]
        }),
    );
    let result = &run["result"];
    let text = result["text"].as_str().unwrap();
    assert!(
        text.len() <= 1024 && text.contains("failure-detail") && text.contains("0,8,0"),
        "{text}"
    );
    assert!(result["results"][0]["spilled_path"].is_string());
    assert!(result["results"][0]["stdout"] == "" && result["results"][0]["text"] == "");
    let full = fs::read_to_string(result["spilled_path"].as_str().unwrap()).unwrap();
    assert_eq!(full.matches(&raw).count(), 2);

    let run = srv.call("run_batch", json!({
        "cwd":dir, "output_mode":"preview", "spill_dir":dir, "max_output_bytes":4096, "compact":true, "jobs":[
            {"cmd":"cat input", "id":"gen", "max_output_bytes":512},
            {"cmd":"rg -c test \"$FILE_gen\"", "after":["gen"]}
        ]
    }));
    let result = &run["result"];
    let text = result["text"].as_str().unwrap();
    assert!(
        text.contains(":4000") && result["failed_count"] == 0,
        "{text}"
    );
    // A file cannot serve as a scratch directory. Do not run an 'after' job with missing input.
    let blocked = srv.call(
        "run_batch",
        json!({
            "cwd":dir, "output_mode":"preview", "spill_dir":dir.join("input"), "jobs":[
                {"cmd":"cat input", "id":"gen", "max_output_bytes":512},
                {"cmd":"echo bad > missing-input", "after":["gen"]}
            ]
        }),
    );
    assert_eq!(blocked["result"]["results"][0]["exit_code"], 1, "{blocked}");
    assert_eq!(blocked["result"]["results"][1]["exit_code"], 125);
    assert!(!dir.join("missing-input").exists());
    let run = srv.call("run", json!({
        "cwd":dir, "cmd":"cat input", "compact":true, "max_output_bytes":9000, "output_mode":"preview", "spill_dir":dir
    }));
    let text = run["result"]["text"].as_str().unwrap();
    assert!(text.contains("folded 4000") && text.contains("END"));
    assert!(fs::read_to_string(run["result"]["spilled_path"].as_str().unwrap()).unwrap() == raw);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn sh_plus_log_digest_counts_all_errors_and_retains_bounded_examples() {
    let dir = scratch_dir("log");
    let mut srv = ServeClient::spawn();
    let mut data = "[INFO] success\n".repeat(10000);
    for n in 1..=30 {
        data.push_str(&format!("error code {n}\r\n"));
    }
    data.push_str("warning: last");
    fs::write(dir.join("log"), data).unwrap();
    for cmd in [
        "smart_digest log",
        "cat log | smart_digest -f log",
        "cat log | smart_digest",
    ] {
        let r = srv.call("run", json!({"cwd":dir, "cmd":cmd}));
        let text = r["result"]["text"].as_str().unwrap();
        assert!(
            text.contains("10031 lines · 30 error lines · 1 warnings"),
            "{text}"
        );
        assert!(text.contains("L10025: error code 25"));
        assert!(!text.contains("error code 26"));
    }
    const BLOCK: usize = 16 * 1024;
    let data = format!(
        "{} errorless\n{} error: split 日本語\r\n{} warning\n{} fatal",
        "a".repeat(BLOCK - 6),
        "a".repeat(BLOCK * 7 - 3),
        "a".repeat(BLOCK - 4),
        "a".repeat(BLOCK - 6),
    );
    fs::write(dir.join("log"), data).unwrap();
    let r = srv.call("run", json!({"cwd":dir, "cmd":"smart_digest -f log log"}));
    let text = r["result"]["stdout"].as_str().unwrap();
    assert!(
        text.contains("4 lines · 2 error lines · 1 warnings"),
        "{text}"
    );
    assert!(text.contains("error: split 日本語") && text.contains("fatal"));
    assert!(text.len() < 9000);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn sh_plus_partial_reads_and_decoding() {
    let dir = scratch_dir("partial");
    let mut srv = ServeClient::spawn();
    let log = format!(
        "first\r\n{}penultimate\nlast",
        "other line\n".repeat(50_000)
    );
    fs::write(dir.join("long"), &log).unwrap();
    fs::write(dir.join("short"), "one\r\ntwo\r\nthree\r\n").unwrap();
    fs::write(dir.join("sjis"), [0x93u8, 0xfa, 0x96, 0x7b, 0x8c, 0xea, 10]).unwrap();
    let wide = "\u{feff}一行目\n二行目\n"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect::<Vec<_>>();
    fs::write(dir.join("utf16"), wide).unwrap();
    for (cmd, expected) in [
        ("head -n0 long", ""),
        ("head -n1 long", "first\r\n"),
        ("head -c3 long", "fir"),
        ("tail -c4 long", "last"),
        ("tail -n0 long", ""),
        ("tail -2 long", "penultimate\nlast"),
        ("tail -n +50002 long", "penultimate\nlast"),
        ("tail -n1 short", "three\r\n"),
        ("tail -n -1 short", "three\r\n"),
        (
            "cat -n short",
            "     1\tone\r\n     2\ttwo\r\n     3\tthree\r\n",
        ),
        ("cat short | tail -n2", "two\r\nthree\r\n"),
        ("cat short | tail -c3", "e\r\n"),
        ("cat long | head -1", "first\r\n"),
        ("slice long:1-2", "    1: first\n    2: other line\n"),
        ("slice long:50003-", "50003: last\n"),
        ("cat --encoding cp932 sjis", "日本語\n"),
        ("head --encoding=shift_jis -n1 sjis", "日本語\n"),
        ("tail --encoding auto -n1 utf16", "二行目\n"),
        ("slice --encoding utf-16le utf16:1", "    1: 一行目\n"),
        ("rg -E cp932 日本 sjis", "sjis:1:日本語\n"),
        ("rg -E auto 二 utf16", "utf16:2:二行目\n"),
    ] {
        let r = srv.call("run", json!({"cwd":dir, "cmd":cmd, "timeout_ms":4000}));
        assert_eq!(
            r["result"]["exit_code"], 0,
            "{cmd} {:?}",
            r["result"]["stderr"]
        );
        assert_eq!(r["result"]["stdout"], expected, "{cmd}");
    }
    let first = "x".repeat(8191);
    let second = "あ".repeat(8000);
    fs::write(dir.join("chunks"), format!("{first}\r\n{second}\nlast")).unwrap();
    for (cmd, expected) in [
        (
            "slice chunks:1-2",
            format!("    1: {first}\n    2: {second}\n"),
        ),
        (
            "cat -n chunks",
            format!("     1\t{first}\r\n     2\t{second}\n     3\tlast"),
        ),
    ] {
        let r = srv.call("run", json!({"cwd":dir, "cmd":cmd, "timeout_ms":4000}));
        assert_eq!(r["result"]["exit_code"], 0);
        assert!(r["result"]["stdout"].as_str() == Some(&expected), "{cmd}");
    }
    for cmd in [
        "cat --encoding xyz sjis",
        "head -n bad long",
        "rg -E xyz one short",
    ] {
        let r = srv.call("run", json!({"cwd":dir, "cmd":cmd}));
        assert_eq!(r["result"]["exit_code"], 2, "{cmd}");
    }
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn sh_plus_literal_index_checks_candidates_and_invalidates_with_contents() {
    let ws = scratch_dir("literal_filter");
    let path = ws.join("file");
    fs::write(&path, "abc\n".repeat(4096)).unwrap();
    let mut srv = ServeClient::spawn();
    let mut check = |cmd: &str, exit: i32, stdout: &str, skip: bool, index_bytes: u64| {
        let mut before = srv.call("cache_stats", json!({}))["result"].clone();
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            // Even the first search after a write must see the new contents.
            let r = srv.call("run", json!({"cmd":cmd, "cwd":ws}));
            assert_eq!(r["result"]["exit_code"], exit, "{r}");
            assert_eq!(r["result"]["stdout"], stdout, "{r}");
            let after = srv.call("cache_stats", json!({}))["result"].clone();
            let delta = |key: &str| after[key].as_u64().unwrap() - before[key].as_u64().unwrap();
            let hits = delta("file_hits");
            assert_eq!(hits + delta("file_misses"), 1, "{after}");
            let expected_skips = if skip { hits } else { 0 };
            assert_eq!(delta("literal_skips"), expected_skips, "{after}");

            // A notification can evict the file before lookup or even between a hit
            // and cache_stats. Check the index size on a hit that is still resident.
            if hits == 1 && after["file_count"] == 1 {
                assert_eq!(after["watched_roots"], 1, "{after}");
                assert_eq!(after["literal_index_bytes"], index_bytes, "{after}");
                break;
            }
            assert_eq!(after["literal_index_bytes"], 0, "{after}");
            assert!(Instant::now() < deadline, "no warm hit for {cmd}: {after}");
            before = after;
        }
    };
    let cmd = "rg --literal-index -F 日本 file";
    check(cmd, 1, "", true, 512);
    fs::write(&path, format!("{}日本語\n", "abc\n".repeat(4096))).unwrap();
    check(cmd, 0, "file:4097:日本語\n", false, 512);
    // All trigrams are present but the two words do not occur consecutively.
    fs::write(&path, "abcd bcde cdef\n".repeat(1024)).unwrap();
    check("rg --literal-index -F abcdef file", 1, "", false, 512);
    let utf16 = std::iter::once(0xfeffu16)
        .chain("abc\n".repeat(2000).encode_utf16())
        .chain("日本\n".encode_utf16())
        .flat_map(u16::to_le_bytes)
        .collect::<Vec<_>>();
    fs::write(&path, utf16).unwrap();
    check(cmd, 0, "file:2001:日本\n", false, 0);
    let _ = fs::remove_dir_all(ws);
}

#[test]
fn sh_plus_search_options_and_empty_input() {
    let ws = scratch_dir("search_flags");
    fs::create_dir(ws.join("sub")).unwrap();
    fs::write(ws.join("a.rs"), "needle1 needle2\n").unwrap();
    fs::write(ws.join("b.js"), "needle3\n").unwrap();
    fs::write(ws.join("sub/x.rs"), "needle4\n").unwrap();
    let mut srv = ServeClient::spawn();
    let mut run = |cmd: &str| srv.call("run", json!({"cmd":cmd, "cwd":ws}))["result"].clone();
    for (cmd, want) in [
        ("rg --files -t rust --max-depth 1", "a.rs\n"),
        ("rg --files -g '!*.js'", "a.rs\nsub/x.rs\n"),
        ("rg --files -g '!sub'", "a.rs\nb.js\n"),
        ("rg --files -0 -t rust", "a.rs\0sub/x.rs\0"),
        ("rg -l0 needle", "a.rs\0b.js\0sub/x.rs\0"),
        ("rg --files -T rust", "b.js\n"),
        ("rg --files --glob=*.rs sub", "sub/x.rs\n"),
        ("rg -INo 'needle[0-9]' a.rs", "needle1\nneedle2\n"),
        ("rg -l -e needle1 -e needle4", "a.rs\nsub/x.rs\n"),
        ("fd -tf -d1 -e rs", "a.rs\n"),
        ("fd --extension=js", "b.js\n"),
        ("fd -tf -E sub -0", "a.rs\0b.js\0"),
        ("fd -tf --max-results=1", "a.rs\n"),
        ("fd -tf", "a.rs\nb.js\nsub/x.rs\n"),
    ] {
        let r = run(cmd);
        assert_eq!(r["exit_code"], 0, "{cmd}: {r}");
        assert_eq!(r["stdout"], want, "{cmd}");
    }
    for cmd in [
        "rg --wrong needle",
        "rg -X needle",
        "rg -m nope needle",
        "rg --files -m 1",
        "rg -ov needle",
        "rg --literal-index -iF needle",
        "rg -l -c needle",
        "rg -g '!' needle",
        "rg -g",
        "rg -t notarealtype needle",
        "fd --wrong",
        "fd -x",
        "fd -t unknown",
        "fd -d junk",
    ] {
        let r = run(cmd);
        assert_eq!(r["exit_code"], 2, "{cmd}: {r}");
        assert!(!r["stderr"].as_str().unwrap().is_empty());
        assert_eq!(r["stdout"], "");
    }
    let piped = run("printf '' | rg needle");
    assert_eq!(piped["exit_code"], 1, "{piped}");
    assert_eq!(piped["stdout"], "");
    fs::write(ws.join("sample"), "first\nhit one\nnext\nhit two\nend\n").unwrap();
    for cmd in ["rg -m1 -A1 hit sample", "grep -n -m 1 -A 1 hit sample"] {
        let r = run(cmd);
        assert_eq!(r["exit_code"], 0, "{cmd}: {r}");
        let lines = r["stdout"].as_str().unwrap();
        assert!(
            lines.contains("hit one") && lines.contains("next") && !lines.contains("hit two"),
            "{cmd}: {lines}"
        );
    }
    let j = run("rg --json needle a.rs");
    let line: Value = serde_json::from_str(j["stdout"].as_str().unwrap().trim()).unwrap();
    assert_eq!(line["data"]["path"]["text"], "a.rs");
    assert_eq!(line["data"]["submatches"].as_array().unwrap().len(), 2);
    let bounded = srv.call(
        "run",
        json!({
            "cmd":"rg needle .", "cwd":ws, "search_limits":{"skip_dirs":["sub"],"max_results":1}
        }),
    );
    assert_eq!(bounded["result"]["stdout"], "a.rs:1:needle1 needle2\n");
    let full = srv.call(
        "run",
        json!({
            "cmd":"rg needle .", "cwd":ws, "search_limits":{"skip_dirs":["sub"]}
        }),
    );
    assert_eq!(
        full["result"]["stdout"],
        "a.rs:1:needle1 needle2\nb.js:1:needle3\n"
    );
    fs::write(ws.join("large"), "needle x\n".repeat(60000)).unwrap();
    for cmd in [
        "rg -c needle large",
        "cat large | rg -c needle",
        "grep -c needle large",
    ] {
        let r = srv.call("run", json!({"cmd":cmd,"cwd":ws}));
        assert!(
            r["result"]["stdout"].as_str().unwrap().ends_with("60000\n"),
            "{cmd}"
        );
    }
    let _ = fs::remove_dir_all(ws);
}

#[test]
fn grep_and_rg_context_flags_no_line_num_and_external_pipes_work() {
    let dir = scratch_dir("grep_rg");
    let ws = dir.join("ws");
    fs::create_dir_all(&ws).unwrap();

    let lines: String = (1..=15).map(|i| format!("line_{i:02}\n")).collect();
    fs::write(ws.join("lines.txt"), &lines).unwrap();

    let mut srv = ServeClient::spawn();

    // grep without -n works on a file
    let g_plain = srv.call("run", json!({ "cmd": "grep line_10 lines.txt", "cwd": ws }));
    assert_eq!(g_plain["result"]["exit_code"], 0, "grep plain: {g_plain}");
    assert_eq!(g_plain["result"]["stdout"].as_str().unwrap(), "line_10\n");

    // grep -B 8 -A 2 "line_10" lines.txt (spaced context args)
    let g_ctx = srv.call("run", json!({ "cmd": "grep -B 8 -A 2 \"line_10\" lines.txt", "cwd": ws }));
    assert_eq!(g_ctx["result"]["exit_code"], 0, "grep -B 8 -A 2: {g_ctx}");
    let g_ctx_out = g_ctx["result"]["stdout"].as_str().unwrap();
    assert!(g_ctx_out.contains("line_02\n") && !g_ctx_out.contains("line_01\n"), "before context: {g_ctx_out}");
    assert!(g_ctx_out.contains("line_10\n") && g_ctx_out.contains("line_12\n") && !g_ctx_out.contains("line_13\n"), "after context: {g_ctx_out}");

    // grep -n -C 1 (attached & spaced)
    let g_c = srv.call("run", json!({ "cmd": "grep -nC1 line_05 lines.txt", "cwd": ws }));
    assert_eq!(g_c["result"]["exit_code"], 0, "grep -nC1: {g_c}");
    assert_eq!(
        g_c["result"]["stdout"].as_str().unwrap(),
        "4-line_04\n5:line_05\n6-line_06\n"
    );

    // grep invalid context length fails cleanly with exit 2
    let g_bad = srv.call("run", json!({ "cmd": "grep -A notanum line_05 lines.txt", "cwd": ws }));
    assert_eq!(g_bad["result"]["exit_code"], 2);

    // rg -B 2 -A 1 and rg -N (no line number)
    let r_ctx = srv.call("run", json!({ "cmd": "rg -B 2 -A 1 line_05 lines.txt", "cwd": ws }));
    assert_eq!(r_ctx["result"]["exit_code"], 0, "rg -B 2 -A 1: {r_ctx}");
    assert_eq!(
        r_ctx["result"]["stdout"].as_str().unwrap(),
        "lines.txt-3-line_03\nlines.txt-4-line_04\nlines.txt:5:line_05\nlines.txt-6-line_06\n"
    );

    let r_nonum = srv.call("run", json!({ "cmd": "rg -N line_05 lines.txt", "cwd": ws }));
    assert_eq!(r_nonum["result"]["exit_code"], 0, "rg -N: {r_nonum}");
    assert_eq!(r_nonum["result"]["stdout"].as_str().unwrap(), "lines.txt:line_05\n");

    // External command piped into built-in grep (without -n) and rg (without explicit "-")
    let p_grep = srv.call(
        "run",
        json!({ "cmd": "node -e \"console.log('alpha\\nbeta\\ngamma')\" | grep \"beta\"", "cwd": ws }),
    );
    assert_eq!(p_grep["result"]["exit_code"], 0, "node | grep: {p_grep}");
    assert_eq!(p_grep["result"]["stdout"].as_str().unwrap().trim(), "beta");

    let p_rg = srv.call(
        "run",
        json!({ "cmd": "node -e \"console.log('alpha\\nbeta\\ngamma')\" | rg -N \"beta\"", "cwd": ws }),
    );
    assert_eq!(p_rg["result"]["exit_code"], 0, "node | rg -N: {p_rg}");
    assert_eq!(p_rg["result"]["stdout"].as_str().unwrap().trim(), "beta");

    // Large piped output (> 64 KB) from external command into built-in grep
    let p_big = srv.call(
        "run",
        json!({ "cmd": "node -e \"for (let i = 0; i < 4000; i++) console.log('row_' + i + '_payload_1234567890');\" | grep \"row_3999\"", "cwd": ws }),
    );
    assert_eq!(p_big["result"]["exit_code"], 0, "large node | grep: {p_big}");
    assert!(p_big["result"]["stdout"].as_str().unwrap().contains("row_3999_payload"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn session_list_and_read_filters_work_safely() {
    let dir = scratch_dir("sess_list");
    let ws = dir.join("ws");
    fs::create_dir_all(&ws).unwrap();

    let script = ws.join("emit.mjs");
    fs::write(
        &script,
        r#"import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const lines = createInterface({ input: process.stdin });
console.log('READY');
for await (const line of lines) {
  console.log(line);
  if (line === 'DONE') {
    while (!existsSync('release-batch')) await delay(10, undefined, { ref: false });
  }
}
"#,
    )
    .unwrap();
    let cmd = format!("node \"{}\"", script.display().to_string().replace('\\', "/"));

    let mut srv = ServeClient::spawn();
    let s1 = srv.call(
        "session",
        json!({ "action": "start", "cmd": cmd, "cwd": ws, "wait_for": r"READY\n", "timeout_ms": 8000 }),
    );
    assert_eq!(s1["ok"], true, "start s1: {s1}");
    assert_eq!(s1["result"]["matched"], true, "start s1: {s1}");
    let id1 = s1["result"]["id"].as_str().unwrap().to_string();

    let s2 = srv.call(
        "session",
        json!({ "action": "start", "cmd": cmd, "cwd": ws, "wait_for": r"READY\n", "timeout_ms": 8000 }),
    );
    assert_eq!(s2["ok"], true, "start s2: {s2}");
    assert_eq!(s2["result"]["matched"], true, "start s2: {s2}");
    let id2 = s2["result"]["id"].as_str().unwrap().to_string();

    // list all vs filtered by ids
    let list_all = srv.call("session", json!({ "action": "list" }));
    assert_eq!(list_all["ok"], true, "list all: {list_all}");
    let arr_all = list_all["result"]["sessions"].as_array().unwrap();
    assert_eq!(arr_all.len(), 2);
    assert!(arr_all[0]["pid"].as_u64().unwrap() > 0);
    assert_eq!(arr_all[0]["exited"], false);

    let list_one = srv.call("session", json!({ "action": "list", "ids": [id1] }));
    let arr_one = list_one["result"]["sessions"].as_array().unwrap();
    assert_eq!(arr_one.len(), 1);
    assert_eq!(arr_one[0]["id"], id1);

    // A write drains any output already received. Hold the second echo until it returns.
    let first = "INFO one\nWARN two\nERR first\nERR second\nERR third\nDONE\n";
    let w = srv.call(
        "session",
        json!({
            "action": "write",
            "id": id1,
            "input": first,
            "wait_for": r"DONE\n",
            "timeout_ms": 5000
        }),
    );
    assert_eq!(w["ok"], true, "write: {w}");
    assert_eq!(w["result"]["matched"], true, "first echo: {w}");
    assert_eq!(w["result"]["text"], first);

    let batch = "INFO a\nERR e1\nERR e2\nERR e3\nEND_MARK\n";
    let w2 = srv.call(
        "session",
        json!({ "action": "write", "id": id1, "input": batch }),
    );
    fs::write(ws.join("release-batch"), b"").unwrap();
    assert_eq!(w2["ok"], true, "write2: {w2}");
    assert_eq!(w2["result"]["text"], "", "premature echo: {w2}");

    // Confirm the entire batch is buffered before testing that a bad grep leaves it intact.
    let buffered = srv.call(
        "session",
        json!({ "action": "read", "id": id1, "peek": true, "wait_for": r"END_MARK\n", "timeout_ms": 5000 }),
    );
    assert_eq!(buffered["ok"], true, "peek: {buffered}");
    assert_eq!(buffered["result"]["matched"], true, "peek: {buffered}");
    assert_eq!(buffered["result"]["text"], batch);

    let bad_grep = srv.call(
        "session",
        json!({ "action": "read", "id": id1, "grep": "[invalid(" }),
    );
    assert_eq!(bad_grep["ok"], false, "invalid regex must return error: {bad_grep}");
    assert!(bad_grep["error"].as_str().unwrap().contains("invalid grep regex"));

    // Buffer should still be intact after invalid grep error
    let filtered = srv.call(
        "session",
        json!({ "action": "read", "id": id1, "wait_for": "END_MARK", "timeout_ms": 5000, "grep": "^ERR ", "tail_lines": 2 }),
    );
    assert_eq!(filtered["ok"], true, "filtered read: {filtered}");
    assert_eq!(filtered["result"]["matched"], true, "{filtered}");
    assert_eq!(filtered["result"]["read_bytes"], batch.len());
    assert_eq!(filtered["result"]["text"].as_str().unwrap(), "ERR e2\nERR e3\n");

    let _ = srv.call("session", json!({ "action": "kill", "id": id1 }));
    let _ = srv.call("session", json!({ "action": "kill", "id": id2 }));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn run_timeout_preserves_partial_output_and_detach_promotes_to_session() {
    let dir = scratch_dir("timeout_detach");
    let ws = dir.join("ws");
    fs::create_dir_all(&ws).unwrap();

    // Script 1: emits stdout + stderr immediately then sleeps long
    let slow_script = ws.join("slow.js");
    fs::write(
        &slow_script,
        "console.log('PARTIAL_OUT_1');\nconsole.error('PARTIAL_ERR_1');\nsetTimeout(() => {}, 20000);\n",
    )
    .unwrap();
    let slow_cmd = format!(
        "node \"{}\"",
        slow_script.display().to_string().replace('\\', "/")
    );

    // Script 2: emits BEFORE_DETACH, then emits AFTER_DETACH at 600ms, handles graceful stop
    let detach_script = ws.join("detach.js");
    fs::write(
        &detach_script,
        "const onSig = () => { console.log('GRACEFUL_STOP'); process.exit(0); };\nprocess.on('SIGINT', onSig);\nprocess.on('SIGBREAK', onSig);\nconsole.log('BEFORE_DETACH');\nsetTimeout(() => console.log('AFTER_DETACH'), 600);\nsetInterval(() => {}, 1000);\n",
    )
    .unwrap();
    let detach_cmd = format!(
        "node \"{}\"",
        detach_script.display().to_string().replace('\\', "/")
    );

    let mut srv = ServeClient::spawn();

    // (a) Default run timeout kills process AND preserves partial stdout/stderr
    let r_to = srv.call(
        "run",
        json!({ "cmd": slow_cmd, "cwd": ws, "timeout_ms": 400 }),
    );
    assert_eq!(r_to["ok"], true, "timeout run: {r_to}");
    assert_eq!(r_to["result"]["timed_out"], true);
    assert_eq!(r_to["result"]["exit_code"], 124);
    assert!(r_to["result"]["detached_session_id"].is_null());
    let to_text = r_to["result"]["text"].as_str().unwrap();
    assert!(
        to_text.contains("PARTIAL_OUT_1") && to_text.contains("PARTIAL_ERR_1"),
        "partial stdout/stderr must be preserved on timeout, got: {to_text:?}"
    );

    // (b) detach_on_timeout=true promotes still-running external command into session
    let r_det = srv.call(
        "run",
        json!({ "cmd": detach_cmd, "cwd": ws, "timeout_ms": 350, "detach_on_timeout": true }),
    );
    assert_eq!(r_det["ok"], true, "detach run: {r_det}");
    assert_eq!(r_det["result"]["timed_out"], true);
    let sid = r_det["result"]["detached_session_id"]
        .as_str()
        .expect("expected detached_session_id")
        .to_string();
    assert!(
        r_det["result"]["text"]
            .as_str()
            .unwrap()
            .contains("BEFORE_DETACH"),
        "detached run must return partial output before timeout: {r_det}"
    );

    // Continue reading from promoted session
    let r_read = srv.call(
        "session",
        json!({ "action": "read", "id": sid, "wait_for": "AFTER_DETACH", "timeout_ms": 5000 }),
    );
    assert_eq!(r_read["ok"], true, "read detached session: {r_read}");
    assert_eq!(r_read["result"]["matched"], true);
    assert!(r_read["result"]["text"]
        .as_str()
        .unwrap()
        .contains("AFTER_DETACH"));

    // Send SIGINT to promoted session safely (must not disturb test runner process)
    let r_sig = srv.call(
        "session",
        json!({ "action": "signal", "id": sid, "signal": "SIGINT", "timeout_ms": 2000 }),
    );
    assert_eq!(r_sig["ok"], true, "signal detached session: {r_sig}");
    assert_eq!(r_sig["result"]["exited"], true, "signal resp: {r_sig}");
    // Verify graceful handler actually ran when console/signal delivery succeeded
    let sig_note = r_sig["result"]["signal_note"].as_str().unwrap_or("");
    let sig_text = r_sig["result"]["text"].as_str().unwrap_or("");
    assert!(
        sig_text.contains("GRACEFUL_STOP") || sig_note.contains("terminated child job"),
        "expected graceful handler output or explicit fallback termination: {r_sig}"
    );

    // (c) detach_on_timeout=true on a fast command completes normally without detaching
    let r_fast = srv.call(
        "run",
        json!({ "cmd": "node -e \"console.log('FAST_OK')\"", "cwd": ws, "timeout_ms": 5000, "detach_on_timeout": true }),
    );
    assert_eq!(r_fast["ok"], true, "fast detach run: {r_fast}");
    assert_eq!(r_fast["result"]["exit_code"], 0);
    assert_eq!(r_fast["result"]["timed_out"], false);
    assert!(r_fast["result"]["detached_session_id"].is_null());
    assert!(r_fast["result"]["text"].as_str().unwrap().contains("FAST_OK"));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn session_write_eof_and_signal_validation_work() {
    let dir = scratch_dir("sess_eof");
    let ws = dir.join("ws");
    fs::create_dir_all(&ws).unwrap();

    let eof_script = ws.join("eof_reader.js");
    fs::write(
        &eof_script,
        "console.log('EOF_READY');\nlet acc = '';\nprocess.stdin.setEncoding('utf8');\nprocess.stdin.on('data', (c) => acc += c);\nprocess.stdin.on('end', () => { console.log('EOF_GOT:' + acc.trim()); });\n",
    )
    .unwrap();
    let cmd = format!(
        "node \"{}\"",
        eof_script.display().to_string().replace('\\', "/")
    );

    let mut srv = ServeClient::spawn();
    let s = srv.call(
        "session",
        json!({ "action": "start", "cmd": cmd, "cwd": ws, "wait_for": "EOF_READY", "timeout_ms": 8000 }),
    );
    assert_eq!(s["ok"], true, "start eof reader: {s}");
    let sid = s["result"]["id"].as_str().unwrap().to_string();

    // Invalid signal is rejected cleanly
    let bad_sig = srv.call(
        "session",
        json!({ "action": "signal", "id": sid, "signal": "SIGFOO" }),
    );
    assert_eq!(bad_sig["ok"], false);

    // write with eof=true closes stdin so the process emits EOF_GOT and exits
    let w = srv.call(
        "session",
        json!({
            "action": "write",
            "id": sid,
            "input": "hello-eof\n",
            "eof": true,
            "wait_for": "EOF_GOT:hello-eof",
            "timeout_ms": 5000
        }),
    );
    assert_eq!(w["ok"], true, "write eof: {w}");
    assert_eq!(w["result"]["matched"], true);
    assert!(w["result"]["text"]
        .as_str()
        .unwrap()
        .contains("EOF_GOT:hello-eof"));

    let _ = srv.call("session", json!({ "action": "kill", "id": sid }));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn outline_cross_directory_filters_exclusions_and_summary() {
    let dir = scratch_dir("outline_dir");
    let ws = dir.join("ws");
    fs::create_dir_all(ws.join(".git")).unwrap();
    fs::write(ws.join(".git/hooks.sh"), "from_git_dir() {}\n").unwrap();
    fs::create_dir_all(ws.join("src/deep/sub")).unwrap();
    fs::create_dir_all(ws.join("node_modules/pkg")).unwrap();
    fs::create_dir_all(ws.join("target/debug")).unwrap();
    fs::create_dir_all(ws.join("dist")).unwrap();
    fs::create_dir_all(ws.join("ignored_dir")).unwrap();

    fs::write(ws.join(".gitignore"), "ignored_dir/\n").unwrap();
    fs::write(
        ws.join("src/app.ts"),
        "export interface Config { port: number }\nexport const start = () => 1;\n",
    )
    .unwrap();
    fs::write(
        ws.join("src/deep/helper.py"),
        "class Worker:\n    pass\nasync def run_job():\n    return 1\n",
    )
    .unwrap();
    fs::write(
        ws.join("src/deep/sub/tool.sh"),
        "#!/usr/bin/env bash\nbuild_all() {\n  echo ok\n}\n",
    )
    .unwrap();
    fs::write(ws.join("config.toml"), "[server]\nport = 3943\n").unwrap();
    fs::write(
        ws.join("docs.md"),
        "# Guide\n```sh\n# fenced comment\n```\n## Usage\n",
    )
    .unwrap();
    fs::write(ws.join("node_modules/pkg/ignore.js"), "export function fromNodeModules() {}\n").unwrap();
    fs::write(ws.join("target/debug/ignore.rs"), "pub fn from_target() {}\n").unwrap();
    fs::write(ws.join("dist/bundle.js"), "export function fromDist() {}\n").unwrap();
    fs::write(ws.join("ignored_dir/skip.rs"), "pub fn from_gitignore() {}\n").unwrap();
    fs::write(ws.join("binary.dat"), b"fn fake()\0\x01\x02\x03").unwrap();

    let mut srv = ServeClient::spawn();
    let policy = json!({ "workspace": ws, "allow_keys": false });

    // --help advertises directory flags
    let r_help = srv.call("run", json!({ "cmd": "outline --help", "cwd": ws, "policy": policy }));
    assert_eq!(r_help["result"]["exit_code"], 0);
    let help_txt = r_help["result"]["stdout"].as_str().unwrap();
    assert!(help_txt.contains("--depth") && help_txt.contains("--max-files") && help_txt.contains("--ext") && help_txt.contains("--glob"));

    // Cross-directory outline respects exclusions & extracts multi-language symbols
    let r_all = srv.call("run", json!({ "cmd": "outline .", "cwd": ws, "policy": policy }));
    assert_eq!(r_all["result"]["exit_code"], 0, "outline .: {r_all}");
    let out_all = r_all["result"]["stdout"].as_str().unwrap();
    assert!(out_all.contains("export interface Config"), "{out_all}");
    assert!(out_all.contains("async def run_job"), "{out_all}");
    assert!(out_all.contains("build_all()"), "{out_all}");
    assert!(out_all.contains("[server]"), "{out_all}");
    assert!(out_all.contains("## Usage"), "{out_all}");
    assert!(!out_all.contains("fenced comment"), "{out_all}");
    assert!(!out_all.contains("fromNodeModules"), "{out_all}");
    assert!(!out_all.contains("from_target"), "{out_all}");
    assert!(!out_all.contains("fromDist"), "{out_all}");
    assert!(!out_all.contains("from_gitignore"), "{out_all}");
    assert!(!out_all.contains("from_git_dir"), "{out_all}");
    assert!(!out_all.contains("binary.dat"), "{out_all}");

    // --depth 2 excludes depth-3 tool.sh
    let r_depth = srv.call("run", json!({ "cmd": "outline --depth 2 .", "cwd": ws, "policy": policy }));
    assert_eq!(r_depth["result"]["exit_code"], 0);
    let out_depth = r_depth["result"]["stdout"].as_str().unwrap();
    assert!(out_depth.contains("export interface Config"), "{out_depth}");
    assert!(!out_depth.contains("build_all()"), "{out_depth}");

    // --ext filter
    let r_ext = srv.call("run", json!({ "cmd": "outline --ext py,sh .", "cwd": ws, "policy": policy }));
    assert_eq!(r_ext["result"]["exit_code"], 0);
    let out_ext = r_ext["result"]["stdout"].as_str().unwrap();
    assert!(out_ext.contains("run_job") && out_ext.contains("build_all"), "{out_ext}");
    assert!(!out_ext.contains("Config") && !out_ext.contains("[server]"), "{out_ext}");

    // --glob filter
    let r_glob = srv.call("run", json!({ "cmd": "outline --glob \"*.ts\" .", "cwd": ws, "policy": policy }));
    assert_eq!(r_glob["result"]["exit_code"], 0);
    let out_glob = r_glob["result"]["stdout"].as_str().unwrap();
    assert!(out_glob.contains("export interface Config"), "{out_glob}");
    assert!(!out_glob.contains("run_job"), "{out_glob}");

    // --max-files cap emits concise summary
    let r_cap = srv.call("run", json!({ "cmd": "outline --max-files 1 .", "cwd": ws, "policy": policy }));
    assert_eq!(r_cap["result"]["exit_code"], 0);
    let out_cap = r_cap["result"]["stdout"].as_str().unwrap();
    assert!(out_cap.contains("[outline: max-files reached;"), "{out_cap}");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn probe_loopback_http_tcp_wait_and_strict_security_rejections() {
    use std::io::Read;
    use std::net::TcpListener;

    let dir = scratch_dir("probe_int");
    let ws = dir.join("ws");
    fs::create_dir_all(&ws).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    let port = listener.local_addr().unwrap().port();
    let srv_thread = thread::spawn(move || {
        for _ in 0..4 {
            if let Ok((mut s, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let n = s.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    continue;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let resp = if req.starts_with("HEAD ") {
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 4\r\nConnection: close\r\n\r\n"
                } else if req.contains(" /redir ") {
                    "HTTP/1.1 302 Found\r\nLocation: http://example.com/blocked\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 14\r\nConnection: close\r\n\r\n{\"ready\":true}"
                };
                let _ = s.write_all(resp.as_bytes());
                let _ = s.flush();
            }
        }
    });

    let mut srv = ServeClient::spawn();
    let policy = json!({ "workspace": ws, "allow_keys": false });

    // --help
    let r_help = srv.call("run", json!({ "cmd": "probe --help", "cwd": ws, "policy": policy }));
    assert_eq!(r_help["result"]["exit_code"], 0);
    assert!(r_help["result"]["stdout"].as_str().unwrap().contains("loopback"));

    // HTTP GET
    let r_get = srv.call(
        "run",
        json!({ "cmd": format!("probe http://127.0.0.1:{port}/health"), "cwd": ws, "policy": policy }),
    );
    assert_eq!(r_get["result"]["exit_code"], 0, "probe GET: {r_get}");
    let get_txt = r_get["result"]["stdout"].as_str().unwrap();
    assert!(get_txt.contains("HTTP 200 OK") && get_txt.contains("application/json") && get_txt.contains("{\"ready\":true}"), "{get_txt}");
    assert!(r_get["result"]["raw_bytes"].as_u64().unwrap_or(0) > 0);

    // HTTP HEAD
    let r_head = srv.call(
        "run",
        json!({ "cmd": format!("probe -X HEAD http://127.0.0.1:{port}/health"), "cwd": ws, "policy": policy }),
    );
    assert_eq!(r_head["result"]["exit_code"], 0, "probe HEAD: {r_head}");
    assert!(r_head["result"]["stdout"].as_str().unwrap().contains("HTTP 200 OK"));

    // HTTP 302 (never follows redirect)
    let r_redir = srv.call(
        "run",
        json!({ "cmd": format!("probe http://127.0.0.1:{port}/redir"), "cwd": ws, "policy": policy }),
    );
    assert_eq!(r_redir["result"]["exit_code"], 0, "probe redir: {r_redir}");
    let redir_txt = r_redir["result"]["stdout"].as_str().unwrap();
    assert!(redir_txt.contains("HTTP 302 Found") && redir_txt.contains("http://example.com/blocked (not followed)"), "{redir_txt}");

    // TCP check
    let r_tcp = srv.call(
        "run",
        json!({ "cmd": format!("probe --tcp 127.0.0.1:{port}"), "cwd": ws, "policy": policy }),
    );
    assert_eq!(r_tcp["result"]["exit_code"], 0, "probe TCP: {r_tcp}");
    assert!(r_tcp["result"]["stdout"].as_str().unwrap().contains("TCP OK"));

    let _ = srv_thread.join();

    // --wait polling waits until a delayed server starts listening
    let tmp_l = TcpListener::bind("127.0.0.1:0").expect("pick free port");
    let delayed_port = tmp_l.local_addr().unwrap().port();
    drop(tmp_l);
    let delayed_thread = thread::spawn(move || {
        thread::sleep(Duration::from_millis(200));
        if let Ok(l) = TcpListener::bind(("127.0.0.1", delayed_port)) {
            if let Ok((mut s, _)) = l.accept() {
                let mut buf = [0u8; 512];
                let _ = s.read(&mut buf);
                let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK");
                let _ = s.flush();
            }
        }
    });
    let r_wait = srv.call(
        "run",
        json!({
            "cmd": format!("probe --wait 3000 --interval 50 http://127.0.0.1:{delayed_port}/ready"),
            "cwd": ws,
            "policy": policy
        }),
    );
    let _ = delayed_thread.join();
    assert_eq!(r_wait["result"]["exit_code"], 0, "probe --wait: {r_wait}");
    assert!(r_wait["result"]["stdout"].as_str().unwrap().contains("HTTP 200 OK"));

    // Security rejections: external, LAN, link-local, 0.0.0.0, spoofed auth/subdomain
    let forbidden = [
        "http://example.com/",
        "http://192.168.1.1:80/",
        "http://10.0.0.1:80/",
        "http://169.254.169.254/latest/meta-data/",
        "http://0.0.0.0:3943/",
        "http://localhost@evil.com/", // secret-scan: allow
        "http://127.0.0.1.evil.com/",
    ];
    for url in forbidden {
        let r = srv.call(
            "run",
            json!({ "cmd": format!("probe \"{url}\""), "cwd": ws, "policy": policy }),
        );
        assert_eq!(r["result"]["exit_code"], 2, "expected refusal for {url}: {r}");
        let err_txt = r["result"]["stderr"].as_str().unwrap_or("");
        assert!(err_txt.contains("refused"), "expected refused message for {url}: {err_txt}");
    }

    let _ = fs::remove_dir_all(&dir);
}
