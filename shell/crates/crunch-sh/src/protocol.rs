use std::collections::HashMap;
use std::io::{self, Write};
use std::sync::{Arc, Mutex};

use crunch_proc::AbortHandle;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::Notify;

use crate::ast;
use crate::cache::WorkspaceCache;
use crate::engine::{self, BatchParams, RunParams};
use crate::session::{SessionManager, SessionParams};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub const BUILTIN_NAMES: &[&str] = &[
    "cd", "pwd", "echo", "export", "unset", "true", "false", "test", "[", "exit", "sleep", ":",
    "rg", "grep", "fd", "find", "cat", "ls", "wc", "head", "tail", "stat", "du", "slice",
    "outline", "smart_digest", "probe", "sort", "uniq", "cut", "tr", "nl", "diff", "xargs", "tee",
    "printf", "which", "env", "basename", "dirname", "realpath", "sed", "jq", "awk", "mkdir",
    "rm", "cp", "mv", "touch",
];

#[derive(Deserialize)]
struct RpcRequest {
    #[serde(default)]
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Deserialize)]
struct InspectParams {
    cmd: String,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    env_vars: Option<HashMap<String, String>>,
}

#[derive(Deserialize)]
struct CancelParams {
    #[serde(default)]
    request_id: Option<Value>,
    #[serde(default)]
    turn_id: Option<String>,
}

#[derive(Deserialize)]
struct FsMeasureParams {
    path: String,
    #[serde(default)]
    max: Option<usize>,
}

#[derive(Deserialize)]
struct FsPathParams {
    path: String,
}

#[derive(Deserialize)]
struct FsWatchPollParams {
    watch_id: u64,
    #[serde(default)]
    since_ms: u64,
}

#[derive(Deserialize)]
struct FsWatchStopParams {
    watch_id: u64,
}

struct ActiveRun {
    turn_id: Option<String>,
    abort: AbortHandle,
    notify: Arc<Notify>,
}

pub fn hello_payload() -> Value {
    let platform = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    json!({
        "ok": true,
        "engine": "crunch-sh",
        "version": VERSION,
        "platform": platform,
        "builtins": BUILTIN_NAMES,
        "features": ["ndjson", "inspect", "evaluate_guard", "crunch_fs", "crunch_img", "run", "run_batch", "dag", "session", "cancel", "wrap", "policy", "cache", "batch_timeout", "search_limits", "preview", "session_cursor", "session_direct", "literal_index"],
    })
}

fn id_key(id: &Value) -> String {
    match id {
        Value::String(s) => format!("s:{s}"),
        Value::Number(n) => format!("n:{n}"),
        other => other.to_string(),
    }
}

fn write_line(out_lock: &Mutex<io::Stdout>, val: &Value) {
    if let Ok(mut guard) = out_lock.lock() {
        if let Ok(line) = serde_json::to_string(val) {
            let _ = writeln!(guard, "{line}");
            let _ = guard.flush();
        }
    }
}

/// Runs the resident NDJSON server over stdin/stdout.
/// Supports concurrent `run` requests and immediate `cancel` by `request_id` or `turn_id`.
pub async fn serve_ndjson() -> Result<(), String> {
    let stdin = tokio::io::stdin();
    let mut lines = BufReader::new(stdin).lines();
    let stdout = Arc::new(Mutex::new(io::stdout()));
    let active: Arc<Mutex<HashMap<String, ActiveRun>>> = Arc::new(Mutex::new(HashMap::new()));
    let sessions = Arc::new(SessionManager::new());
    let cache = WorkspaceCache::new();
    let watches = Arc::new(crunch_fs::WatchRegistry::new());

    while let Ok(Some(line)) = lines.next_line().await {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: RpcRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(e) => {
                write_line(
                    &stdout,
                    &json!({ "id": Value::Null, "ok": false, "error": format!("invalid json: {e}") }),
                );
                continue;
            }
        };

        match req.method.as_str() {
            "hello" => {
                let mut payload = hello_payload();
                if let Some(obj) = payload.as_object_mut() {
                    obj.insert("id".to_string(), req.id);
                }
                write_line(&stdout, &payload);
            }
            "cache_stats" => {
                write_line(
                    &stdout,
                    &json!({ "id": req.id, "ok": true, "result": cache.stats() }),
                );
            }
            "evaluate_guard" => {
                let parsed: Result<crunch_guard::EvaluateRequest, _> =
                    serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => {
                        let res = crunch_guard::evaluate_guard(&p);
                        write_line(
                            &stdout,
                            &json!({ "id": req.id, "ok": true, "result": res }),
                        );
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad evaluate_guard params: {e}") }),
                    ),
                }
            }
            "fs_disk_free" => {
                let parsed: Result<FsPathParams, _> = serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => {
                        let res = crunch_fs::disk_free(std::path::Path::new(&p.path));
                        write_line(&stdout, &json!({ "id": req.id, "ok": true, "result": res }));
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad fs_disk_free params: {e}") }),
                    ),
                }
            }
            "fs_measure" => {
                let parsed: Result<FsMeasureParams, _> = serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => {
                        let req_id = req.id.clone();
                        let stdout_c = stdout.clone();
                        tokio::spawn(async move {
                            let res = tokio::task::spawn_blocking(move || {
                                crunch_fs::measure_dir(
                                    std::path::Path::new(&p.path),
                                    p.max.unwrap_or(crunch_fs::DEFAULT_WALK_MAX),
                                )
                            })
                            .await;
                            match res {
                                Ok(out) => write_line(&stdout_c, &json!({ "id": req_id, "ok": true, "result": out })),
                                Err(e) => write_line(&stdout_c, &json!({ "id": req_id, "ok": false, "error": format!("fs_measure task error: {e}") })),
                            }
                        });
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad fs_measure params: {e}") }),
                    ),
                }
            }
            "fs_hash_files" => {
                let parsed: Result<crunch_fs::HashFilesRequest, _> =
                    serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => {
                        let req_id = req.id.clone();
                        let stdout_c = stdout.clone();
                        tokio::spawn(async move {
                            let res = tokio::task::spawn_blocking(move || crunch_fs::hash_files(&p)).await;
                            match res {
                                Ok(out) => write_line(&stdout_c, &json!({ "id": req_id, "ok": true, "result": out })),
                                Err(e) => write_line(&stdout_c, &json!({ "id": req_id, "ok": false, "error": format!("fs_hash_files task error: {e}") })),
                            }
                        });
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad fs_hash_files params: {e}") }),
                    ),
                }
            }
            "fs_scan_tree" => {
                let parsed: Result<crunch_fs::ScanTreeRequest, _> =
                    serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => {
                        let req_id = req.id.clone();
                        let stdout_c = stdout.clone();
                        tokio::spawn(async move {
                            let res = tokio::task::spawn_blocking(move || crunch_fs::scan_tree(&p)).await;
                            match res {
                                Ok(out) => write_line(&stdout_c, &json!({ "id": req_id, "ok": true, "result": out })),
                                Err(e) => write_line(&stdout_c, &json!({ "id": req_id, "ok": false, "error": format!("fs_scan_tree task error: {e}") })),
                            }
                        });
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad fs_scan_tree params: {e}") }),
                    ),
                }
            }
            "fs_watch_start" => {
                let parsed: Result<FsPathParams, _> = serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => match watches.start(std::path::Path::new(&p.path)) {
                        Ok(watch_id) => write_line(
                            &stdout,
                            &json!({ "id": req.id, "ok": true, "result": { "watch_id": watch_id } }),
                        ),
                        Err(e) => write_line(&stdout, &json!({ "id": req.id, "ok": false, "error": e })),
                    },
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad fs_watch_start params: {e}") }),
                    ),
                }
            }
            "fs_watch_poll" => {
                let parsed: Result<FsWatchPollParams, _> = serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => match watches.poll(p.watch_id, p.since_ms) {
                        Some(events) => write_line(
                            &stdout,
                            &json!({ "id": req.id, "ok": true, "result": { "events": events, "active": true } }),
                        ),
                        None => write_line(
                            &stdout,
                            &json!({ "id": req.id, "ok": true, "result": { "events": [], "active": false } }),
                        ),
                    },
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad fs_watch_poll params: {e}") }),
                    ),
                }
            }
            "fs_watch_stop" => {
                let parsed: Result<FsWatchStopParams, _> = serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => {
                        let stopped = watches.stop(p.watch_id);
                        write_line(
                            &stdout,
                            &json!({ "id": req.id, "ok": true, "result": { "stopped": stopped } }),
                        );
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad fs_watch_stop params: {e}") }),
                    ),
                }
            }
            "img_cutout_file" => {
                let parsed: Result<crunch_img::CutoutFileRequest, _> =
                    serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => {
                        let req_id = req.id.clone();
                        let stdout_c = stdout.clone();
                        tokio::spawn(async move {
                            let res = tokio::task::spawn_blocking(move || crunch_img::cutout_file(&p))
                                .await
                                .unwrap_or_else(|e| Err(format!("img_cutout_file task error: {e}")));
                            match res {
                                Ok(out) => write_line(&stdout_c, &json!({ "id": req_id, "ok": true, "result": out })),
                                Err(e) => write_line(&stdout_c, &json!({ "id": req_id, "ok": false, "error": e })),
                            }
                        });
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad img_cutout_file params: {e}") }),
                    ),
                }
            }
            "img_decode_file" => {
                let parsed: Result<crunch_img::DecodeFileRequest, _> =
                    serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => {
                        let req_id = req.id.clone();
                        let stdout_c = stdout.clone();
                        tokio::spawn(async move {
                            let res = tokio::task::spawn_blocking(move || crunch_img::decode_file(&p))
                                .await
                                .unwrap_or_else(|e| Err(format!("img_decode_file task error: {e}")));
                            match res {
                                Ok(out) => write_line(&stdout_c, &json!({ "id": req_id, "ok": true, "result": out })),
                                Err(e) => write_line(&stdout_c, &json!({ "id": req_id, "ok": false, "error": e })),
                            }
                        });
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad img_decode_file params: {e}") }),
                    ),
                }
            }
            "img_import_character" => {
                let parsed: Result<crunch_img::ImportCharacterRequest, _> =
                    serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => {
                        let req_id = req.id.clone();
                        let stdout_c = stdout.clone();
                        tokio::spawn(async move {
                            let res = tokio::task::spawn_blocking(move || crunch_img::import_character(&p))
                                .await
                                .unwrap_or_else(|e| Err(format!("img_import_character task error: {e}")));
                            match res {
                                Ok(out) => write_line(&stdout_c, &json!({ "id": req_id, "ok": true, "result": out })),
                                Err(e) => write_line(&stdout_c, &json!({ "id": req_id, "ok": false, "error": e })),
                            }
                        });
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad img_import_character params: {e}") }),
                    ),
                }
            }
            "inspect" => {
                let parsed: Result<InspectParams, _> = serde_json::from_value(req.params);
                match parsed {
                    Ok(p) => match engine::resolve_cwd(p.cwd.as_deref())
                        .and_then(|cwd| ast::inspect_command(&p.cmd, &cwd, p.env_vars.as_ref()))
                    {
                        Ok((_, info)) => write_line(
                            &stdout,
                            &json!({ "id": req.id, "ok": true, "result": info }),
                        ),
                        Err(e) => write_line(
                            &stdout,
                            &json!({ "id": req.id, "ok": false, "error": e }),
                        ),
                    },
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad inspect params: {e}") }),
                    ),
                }
            }
            "cancel" => {
                let parsed: CancelParams =
                    serde_json::from_value(req.params).unwrap_or(CancelParams {
                        request_id: None,
                        turn_id: None,
                    });
                let mut killed = 0usize;
                if let Ok(mut map) = active.lock() {
                    let target_key = parsed.request_id.as_ref().map(id_key);
                    let matching_keys: Vec<String> = map
                        .iter()
                        .filter(|(k, v)| {
                            let by_id = target_key.as_ref().is_some_and(|tk| tk == *k);
                            let by_turn = parsed
                                .turn_id
                                .as_ref()
                                .is_some_and(|tid| v.turn_id.as_deref() == Some(tid.as_str()));
                            let all = target_key.is_none() && parsed.turn_id.is_none();
                            by_id || by_turn || all
                        })
                        .map(|(k, _)| k.clone())
                        .collect();
                    for k in matching_keys {
                        if let Some(entry) = map.remove(&k) {
                            entry.abort.trigger();
                            entry.notify.notify_waiters();
                            killed += 1;
                        }
                    }
                }
                if let Some(ref tid) = parsed.turn_id {
                    killed += sessions.kill_by_turn(tid);
                } else if parsed.request_id.is_none() {
                    killed += sessions.kill_all();
                }
                write_line(
                    &stdout,
                    &json!({ "id": req.id, "ok": true, "killed": killed }),
                );
            }
            "run_batch" => {
                let parsed: Result<BatchParams, _> = serde_json::from_value(req.params);
                match parsed {
                    Ok(params) => {
                        let req_id = req.id.clone();
                        let key = id_key(&req_id);
                        let abort = AbortHandle::new();
                        let notify = Arc::new(Notify::new());
                        if let Ok(mut map) = active.lock() {
                            map.insert(
                                key.clone(),
                                ActiveRun {
                                    turn_id: params.turn_id.clone(),
                                    abort: abort.clone(),
                                    notify: notify.clone(),
                                },
                            );
                        }
                        let active_c = active.clone();
                        let stdout_c = stdout.clone();
                        let cache_c = cache.clone();
                        tokio::spawn(async move {
                            let res = engine::run_batch_with_cache(params, abort, notify, cache_c).await;
                            if let Ok(mut map) = active_c.lock() {
                                map.remove(&key);
                            }
                            match res {
                                Ok(out) => write_line(
                                    &stdout_c,
                                    &json!({ "id": req_id, "ok": true, "result": out }),
                                ),
                                Err(e) => write_line(
                                    &stdout_c,
                                    &json!({ "id": req_id, "ok": false, "error": e }),
                                ),
                            }
                        });
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad run_batch params: {e}") }),
                    ),
                }
            }
            "session" => {
                let parsed: Result<SessionParams, _> = serde_json::from_value(req.params);
                match parsed {
                    Ok(params) => {
                        let req_id = req.id.clone();
                        let sessions_c = sessions.clone();
                        let stdout_c = stdout.clone();
                        tokio::spawn(async move {
                            let res = tokio::task::spawn_blocking(move || sessions_c.handle(params))
                                .await
                                .unwrap_or_else(|e| Err(format!("session task error: {e}")));
                            match res {
                                Ok(out) => write_line(
                                    &stdout_c,
                                    &json!({ "id": req_id, "ok": true, "result": out }),
                                ),
                                Err(e) => write_line(
                                    &stdout_c,
                                    &json!({ "id": req_id, "ok": false, "error": e }),
                                ),
                            }
                        });
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad session params: {e}") }),
                    ),
                }
            }
            "run" => {
                let parsed: Result<RunParams, _> = serde_json::from_value(req.params);
                match parsed {
                    Ok(params) => {
                        let req_id = req.id.clone();
                        let key = id_key(&req_id);
                        let abort = AbortHandle::new();
                        let notify = Arc::new(Notify::new());
                        if let Ok(mut map) = active.lock() {
                            map.insert(
                                key.clone(),
                                ActiveRun {
                                    turn_id: params.turn_id.clone(),
                                    abort: abort.clone(),
                                    notify: notify.clone(),
                                },
                            );
                        }
                        let active_c = active.clone();
                        let stdout_c = stdout.clone();
                        let cache_c = cache.clone();
                        let sessions_c = sessions.clone();
                        tokio::spawn(async move {
                            let res = engine::run_command_with_detach(
                                params,
                                abort,
                                notify,
                                cache_c,
                                sessions_c,
                            )
                            .await;
                            if let Ok(mut map) = active_c.lock() {
                                map.remove(&key);
                            }
                            write_line(
                                &stdout_c,
                                &json!({ "id": req_id, "ok": true, "result": res }),
                            );
                        });
                    }
                    Err(e) => write_line(
                        &stdout,
                        &json!({ "id": req.id, "ok": false, "error": format!("bad run params: {e}") }),
                    ),
                }
            }
            other => {
                write_line(
                    &stdout,
                    &json!({ "id": req.id, "ok": false, "error": format!("unknown method: {other}") }),
                );
            }
        }
    }

    // Stdin closed: cancel all running commands and active sessions cleanly before exiting.
    if let Ok(mut map) = active.lock() {
        for (_, entry) in map.drain() {
            entry.abort.trigger();
            entry.notify.notify_waiters();
        }
    }
    sessions.kill_all();
    watches.stop_all();
    Ok(())
}
