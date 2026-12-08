use std::collections::{HashMap, VecDeque};
use std::ffi::{OsStr, OsString};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, WaitTimeoutResult};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crunch_proc::{SessionPipeReader, SessionProcess, SessionStdin};
use deno_task_shell::parser::{self, CommandInner, PipelineInner, Sequence};
use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use serde::{Deserialize, Serialize};

use crate::ast::{literal_word_text, preprocess_command};
use crate::engine;
use crate::output;
use crate::policy::{AccessPolicy, PathAccess};

const MAX_SESSION_BUF_BYTES: usize = 1024 * 1024;
const DEFAULT_WAIT_FOR_TIMEOUT_MS: u64 = 10_000;
const MAX_WAIT_FOR_TIMEOUT_MS: u64 = 30_000;
const MAX_WAIT_MS: u64 = 10_000;
const SHUTDOWN_PIPE_DRAIN_MS: u64 = 250;

#[derive(Clone, Debug, Default, Deserialize)]
pub struct SessionParams {
    pub action: String,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub cmd: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub input: Option<String>,
    #[serde(default)]
    pub wait_ms: Option<u64>,
    #[serde(default)]
    pub wait_for: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub policy: Option<AccessPolicy>,
    #[serde(default)]
    pub turn_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SessionResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    pub text: String,
    pub exited: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched: Option<bool>,
}

fn lock_unpoisoned<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn wait_timeout_unpoisoned<'a, T>(
    cvar: &Condvar,
    guard: MutexGuard<'a, T>,
    dur: Duration,
) -> (MutexGuard<'a, T>, WaitTimeoutResult) {
    cvar.wait_timeout(guard, dur)
        .unwrap_or_else(|e| e.into_inner())
}

enum WaitForSpec {
    Port(u16),
    Regex(RegexMatcher),
}

fn parse_wait_for(raw: &str) -> Result<WaitForSpec, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("wait_for cannot be empty".to_string());
    }
    if let Some(port_s) = trimmed.strip_prefix("port:") {
        let port: u16 = port_s
            .trim()
            .parse()
            .map_err(|_| format!("invalid port in wait_for: '{trimmed}'"))?;
        if port == 0 {
            return Err("wait_for port must be > 0".to_string());
        }
        return Ok(WaitForSpec::Port(port));
    }
    let matcher = RegexMatcherBuilder::new()
        .build(trimmed)
        .map_err(|e| format!("invalid wait_for regex '{trimmed}': {e}"))?;
    Ok(WaitForSpec::Regex(matcher))
}

fn port_is_ready(port: u16) -> bool {
    let v4 = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    if TcpStream::connect_timeout(&v4, Duration::from_millis(60)).is_ok() {
        return true;
    }
    let v6 = SocketAddr::from((Ipv6Addr::LOCALHOST, port));
    TcpStream::connect_timeout(&v6, Duration::from_millis(60)).is_ok()
}

struct SessionOutputState {
    buf: VecDeque<u8>,
    exited: bool,
    exit_code: Option<i32>,
    stdout_eof: bool,
    stderr_eof: bool,
    generation: u64,
}

impl SessionOutputState {
    fn is_finished(&self) -> bool {
        self.exited && self.stdout_eof && self.stderr_eof
    }

    fn push_bytes(&mut self, data: &[u8]) {
        if !data.is_empty() {
            self.generation = self.generation.wrapping_add(1);
        }
        for &b in data {
            if self.buf.len() >= MAX_SESSION_BUF_BYTES {
                self.buf.pop_front();
            }
            self.buf.push_back(b);
        }
    }

    fn snapshot_string(&self) -> String {
        if self.buf.is_empty() {
            return String::new();
        }
        let mut bytes = Vec::with_capacity(self.buf.len());
        let (a, b) = self.buf.as_slices();
        bytes.extend_from_slice(a);
        bytes.extend_from_slice(b);
        String::from_utf8_lossy(&bytes).into_owned()
    }

    fn drain_string(&mut self) -> String {
        if self.buf.is_empty() {
            return String::new();
        }
        let bytes: Vec<u8> = self.buf.drain(..).collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

struct LiveSession {
    pid: u32,
    turn_id: Option<String>,
    proc: SessionProcess,
    stdin: Arc<Mutex<Option<SessionStdin>>>,
    shared: Arc<(Mutex<SessionOutputState>, Condvar)>,
    watch_thread: Option<JoinHandle<()>>,
    reader_threads: Vec<JoinHandle<()>>,
}

impl LiveSession {
    fn shutdown(mut self) {
        if let Ok(mut guard) = self.stdin.lock() {
            let _ = guard.take();
        }
        self.proc.terminate();
        if let Some(watch_th) = self.watch_thread.take() {
            let _ = watch_th.join();
        }
        // Wait briefly for stdout/stderr reader threads to hit EOF after termination.
        // If a Unix setsid() grandchild still holds an inherited pipe fd open, detach
        // the reader threads rather than hanging session kill / cancel forever.
        let (lock, cvar) = &*self.shared;
        let deadline = Instant::now() + Duration::from_millis(SHUTDOWN_PIPE_DRAIN_MS);
        let mut g = lock_unpoisoned(lock);
        while !(g.stdout_eof && g.stderr_eof) {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let (ng, res) = wait_timeout_unpoisoned(cvar, g, deadline.duration_since(now));
            g = ng;
            if res.timed_out() {
                break;
            }
        }
        let pipes_closed = g.stdout_eof && g.stderr_eof;
        drop(g);
        if pipes_closed {
            for th in self.reader_threads.drain(..) {
                let _ = th.join();
            }
        }
    }
}

pub struct SessionManager {
    sessions: Mutex<HashMap<String, LiveSession>>,
    next_id: AtomicU64,
}

impl Default for SessionManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        }
    }

    pub fn handle(&self, params: SessionParams) -> Result<SessionResponse, String> {
        match params.action.as_str() {
            "start" => self.start(params),
            "read" => self.read(params),
            "write" => self.write(params),
            "kill" => self.kill(params),
            other => Err(format!(
                "unknown session action '{other}' (expected: start, read, write, kill)"
            )),
        }
    }

    fn start(&self, params: SessionParams) -> Result<SessionResponse, String> {
        let cmd = params
            .cmd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "session start requires `cmd`".to_string())?;

        // Validate wait_for before spawning anything.
        let wait_spec = match params.wait_for.as_deref() {
            Some(spec) => Some(parse_wait_for(spec)?),
            None => None,
        };

        let policy = params.policy.unwrap_or_default();
        let cwd = engine::resolve_cwd(params.cwd.as_deref())?;
        let cwd = policy.check_abs_path(&cwd, PathAccess::List)?;
        if !cwd.is_dir() {
            return Err(format!("session cwd is not a directory: {}", cwd.display()));
        }

        let mut env = crunch_proc::cached_process_env();
        if let Some(ref extra) = params.env {
            for (k, v) in extra {
                #[cfg(windows)]
                {
                    let stale = env
                        .keys()
                        .find(|existing| existing.to_string_lossy().eq_ignore_ascii_case(k))
                        .cloned();
                    if let Some(sk) = stale {
                        env.remove(&sk);
                    }
                }
                env.insert(OsString::from(k), OsString::from(v));
            }
        }

        let mut proc = spawn_session_command(cmd, &cwd, &env)?;
        let pid = proc.pid;
        let (stdin_w, stdout_r, stderr_r, waiter) = proc
            .take_io()
            .ok_or_else(|| "failed to acquire session stdio handles".to_string())?;

        let shared = Arc::new((
            Mutex::new(SessionOutputState {
                buf: VecDeque::with_capacity(4096),
                exited: false,
                exit_code: None,
                stdout_eof: false,
                stderr_eof: false,
                generation: 0,
            }),
            Condvar::new(),
        ));

        let out_th = spawn_reader_thread(stdout_r, shared.clone(), true);
        let err_th = spawn_reader_thread(stderr_r, shared.clone(), false);
        let shared_w = shared.clone();
        let watch_th = thread::spawn(move || {
            let code = waiter.wait_exit();
            let (lock, cvar) = &*shared_w;
            let mut g = lock_unpoisoned(lock);
            g.exited = true;
            g.exit_code = Some(code);
            cvar.notify_all();
        });

        let id = format!("s{}", self.next_id.fetch_add(1, Ordering::Relaxed));
        let session = LiveSession {
            pid,
            turn_id: params.turn_id,
            proc,
            stdin: Arc::new(Mutex::new(Some(stdin_w))),
            shared: shared.clone(),
            watch_thread: Some(watch_th),
            reader_threads: vec![out_th, err_th],
        };
        lock_unpoisoned(&self.sessions).insert(id.clone(), session);

        let wait_timeout = params
            .timeout_ms
            .or(params.wait_ms)
            .unwrap_or(DEFAULT_WAIT_FOR_TIMEOUT_MS)
            .min(MAX_WAIT_FOR_TIMEOUT_MS);

        let matched = if let Some(ref spec) = wait_spec {
            Some(wait_for_condition(&shared, spec, Duration::from_millis(wait_timeout)))
        } else if let Some(wms) = params.wait_ms {
            wait_briefly(&shared, Duration::from_millis(wms.min(MAX_WAIT_MS)));
            None
        } else {
            None
        };

        let (text, exited, exit_code) = drain_session_state(&shared);
        Ok(SessionResponse {
            id: Some(id),
            pid: Some(pid),
            text: output::strip_ansi(&text),
            exited,
            exit_code,
            matched,
        })
    }

    fn read(&self, params: SessionParams) -> Result<SessionResponse, String> {
        let id = params
            .id
            .as_deref()
            .ok_or_else(|| "session read requires `id`".to_string())?;
        let shared = {
            let map = lock_unpoisoned(&self.sessions);
            map.get(id)
                .ok_or_else(|| format!("unknown session id '{id}'"))?
                .shared
                .clone()
        };

        let matched = if let Some(ref wf) = params.wait_for {
            let spec = parse_wait_for(wf)?;
            let timeout = params
                .timeout_ms
                .or(params.wait_ms)
                .unwrap_or(DEFAULT_WAIT_FOR_TIMEOUT_MS)
                .min(MAX_WAIT_FOR_TIMEOUT_MS);
            Some(wait_for_condition(&shared, &spec, Duration::from_millis(timeout)))
        } else if let Some(wms) = params.wait_ms {
            wait_briefly(&shared, Duration::from_millis(wms.min(MAX_WAIT_MS)));
            None
        } else {
            None
        };

        let (text, exited, exit_code) = drain_session_state(&shared);
        Ok(SessionResponse {
            id: Some(id.to_string()),
            pid: None,
            text: output::strip_ansi(&text),
            exited,
            exit_code,
            matched,
        })
    }

    fn write(&self, params: SessionParams) -> Result<SessionResponse, String> {
        let id = params
            .id
            .as_deref()
            .ok_or_else(|| "session write requires `id`".to_string())?;
        let input = params
            .input
            .as_deref()
            .ok_or_else(|| "session write requires `input`".to_string())?;

        let (stdin_arc, shared) = {
            let map = lock_unpoisoned(&self.sessions);
            let s = map
                .get(id)
                .ok_or_else(|| format!("unknown session id '{id}'"))?;
            (s.stdin.clone(), s.shared.clone())
        };

        {
            let mut guard = lock_unpoisoned(&stdin_arc);
            let writer = guard
                .as_mut()
                .ok_or_else(|| format!("session '{id}' stdin is closed"))?;
            writer.write_all(input.as_bytes())?;
        }

        let matched = if let Some(ref wf) = params.wait_for {
            let spec = parse_wait_for(wf)?;
            let timeout = params
                .timeout_ms
                .or(params.wait_ms)
                .unwrap_or(DEFAULT_WAIT_FOR_TIMEOUT_MS)
                .min(MAX_WAIT_FOR_TIMEOUT_MS);
            Some(wait_for_condition(&shared, &spec, Duration::from_millis(timeout)))
        } else if let Some(wms) = params.wait_ms {
            wait_briefly(&shared, Duration::from_millis(wms.min(MAX_WAIT_MS)));
            None
        } else {
            None
        };

        let (text, exited, exit_code) = drain_session_state(&shared);
        Ok(SessionResponse {
            id: Some(id.to_string()),
            pid: None,
            text: output::strip_ansi(&text),
            exited,
            exit_code,
            matched,
        })
    }

    fn kill(&self, params: SessionParams) -> Result<SessionResponse, String> {
        let id = params
            .id
            .as_deref()
            .ok_or_else(|| "session kill requires `id`".to_string())?;
        let removed = lock_unpoisoned(&self.sessions).remove(id);
        let Some(sess) = removed else {
            return Err(format!("unknown session id '{id}'"));
        };
        let pid = sess.pid;
        let shared = sess.shared.clone();
        sess.shutdown();
        let (text, _, exit_code) = drain_session_state(&shared);
        Ok(SessionResponse {
            id: Some(id.to_string()),
            pid: Some(pid),
            text: output::strip_ansi(&text),
            exited: true,
            exit_code,
            matched: None,
        })
    }

    /// Terminates all sessions belonging to `turn_id` and returns how many were stopped.
    pub fn kill_by_turn(&self, turn_id: &str) -> usize {
        let to_kill: Vec<LiveSession> = {
            let mut map = lock_unpoisoned(&self.sessions);
            let ids: Vec<String> = map
                .iter()
                .filter(|(_, s)| s.turn_id.as_deref() == Some(turn_id))
                .map(|(k, _)| k.clone())
                .collect();
            ids.into_iter().filter_map(|id| map.remove(&id)).collect()
        };
        let n = to_kill.len();
        for s in to_kill {
            s.shutdown();
        }
        n
    }

    /// Terminates all active sessions (used on shutdown / cancel-all).
    pub fn kill_all(&self) -> usize {
        let all: Vec<LiveSession> = {
            let mut map = lock_unpoisoned(&self.sessions);
            map.drain().map(|(_, s)| s).collect()
        };
        let n = all.len();
        for s in all {
            s.shutdown();
        }
        n
    }
}

fn spawn_reader_thread(
    mut reader: SessionPipeReader,
    shared: Arc<(Mutex<SessionOutputState>, Condvar)>,
    is_stdout: bool,
) -> JoinHandle<()> {
    thread::spawn(move || {
        let mut buf = [0u8; 8 * 1024];
        loop {
            let n = reader.read_chunk(&mut buf);
            if n == 0 {
                break;
            }
            let (lock, cvar) = &*shared;
            let mut g = lock_unpoisoned(lock);
            g.push_bytes(&buf[..n]);
            cvar.notify_all();
        }
        let (lock, cvar) = &*shared;
        let mut g = lock_unpoisoned(lock);
        if is_stdout {
            g.stdout_eof = true;
        } else {
            g.stderr_eof = true;
        }
        cvar.notify_all();
    })
}

fn wait_briefly(shared: &Arc<(Mutex<SessionOutputState>, Condvar)>, max_wait: Duration) {
    let deadline = Instant::now() + max_wait;
    let (lock, cvar) = &**shared;
    let mut g = lock_unpoisoned(lock);
    let initial_gen = g.generation;
    while g.buf.is_empty() && g.generation == initial_gen && !g.is_finished() {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let (ng, res) = wait_timeout_unpoisoned(cvar, g, deadline.duration_since(now));
        g = ng;
        if res.timed_out() {
            break;
        }
    }
}

fn wait_for_condition(
    shared: &Arc<(Mutex<SessionOutputState>, Condvar)>,
    spec: &WaitForSpec,
    max_wait: Duration,
) -> bool {
    let deadline = Instant::now() + max_wait;
    match spec {
        WaitForSpec::Port(port) => loop {
            if port_is_ready(*port) {
                return true;
            }
            {
                let (lock, _) = &**shared;
                let g = lock_unpoisoned(lock);
                if g.is_finished() {
                    return port_is_ready(*port);
                }
            }
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            thread::sleep(Duration::from_millis(25).min(deadline.duration_since(now)));
        },
        WaitForSpec::Regex(matcher) => {
            let (lock, cvar) = &**shared;
            let mut g = lock_unpoisoned(lock);
            loop {
                let snap = g.snapshot_string();
                if matcher.is_match(snap.as_bytes()).unwrap_or(false) {
                    return true;
                }
                if g.is_finished() {
                    return false;
                }
                let now = Instant::now();
                if now >= deadline {
                    return false;
                }
                let (ng, res) = wait_timeout_unpoisoned(cvar, g, deadline.duration_since(now));
                g = ng;
                if res.timed_out() {
                    let final_snap = g.snapshot_string();
                    return matcher.is_match(final_snap.as_bytes()).unwrap_or(false);
                }
            }
        }
    }
}

fn drain_session_state(shared: &Arc<(Mutex<SessionOutputState>, Condvar)>) -> (String, bool, Option<i32>) {
    let (lock, _) = &**shared;
    let mut g = lock_unpoisoned(lock);
    let text = g.drain_string();
    (text, g.exited, g.exit_code)
}

fn spawn_session_command(
    cmd: &str,
    cwd: &Path,
    env: &HashMap<OsString, OsString>,
) -> Result<SessionProcess, String> {
    let normalized = preprocess_command(cmd);
    if let Ok(list) = parser::parse(&normalized) {
        if list.items.len() == 1 {
            if let Sequence::Pipeline(p) = &list.items[0].sequence {
                if let PipelineInner::Command(c) = &p.inner {
                    if c.redirect.is_none() {
                        if let CommandInner::Simple(s) = &c.inner {
                            if s.env_vars.is_empty() && !s.args.is_empty() {
                                let literals: Option<Vec<String>> = s
                                    .args
                                    .iter()
                                    .map(|w| literal_word_text(w, None))
                                    .collect();
                                if let Some(parts) = literals {
                                    if let Ok(exe) = crunch_proc::resolve_executable(
                                        OsStr::new(&parts[0]),
                                        cwd,
                                        env,
                                    ) {
                                        let args: Vec<OsString> =
                                            parts[1..].iter().map(OsString::from).collect();
                                        return SessionProcess::spawn(&exe, &args, cwd, env);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    SessionProcess::spawn_shell_raw(cmd, cwd, env)
}
