use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::{OsStr, OsString};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, WaitTimeoutResult};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crunch_proc::{AbortHandle, ProcessSignal, SessionPipeReader, SessionProcess, SessionStdin};
use deno_task_shell::parser::{self, CommandInner, PipelineInner, Sequence};
use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use serde::{Deserialize, Serialize};

use crate::ast::{literal_word_text, preprocess_command};
use crate::engine;
use crate::output;
use crate::policy::{AccessPolicy, PathAccess};

const MAX_SESSION_BUF_BYTES: usize = 1024 * 1024;
pub const DEFAULT_WAIT_FOR_TIMEOUT_MS: u64 = 30_000;
pub const MAX_WAIT_FOR_TIMEOUT_MS: u64 = 120_000;
const MAX_WAIT_MS: u64 = 120_000;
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
    #[serde(default)]
    pub ids: Option<Vec<String>>,
    #[serde(default)]
    pub tail_lines: Option<usize>,
    #[serde(default)]
    pub grep: Option<String>,
    #[serde(default)]
    pub signal: Option<String>,
    #[serde(default)]
    pub eof: Option<bool>,
    #[serde(default)]
    pub peek: bool,
    #[serde(default)]
    pub direct: bool,
    #[serde(default)]
    pub cursor: Option<u64>,
    #[serde(default)]
    pub max_bytes: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SessionSummary {
    pub id: String,
    pub pid: u32,
    pub cmd: String,
    pub cwd: String,
    pub exited: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    pub buf_bytes: usize,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sessions: Option<Vec<SessionSummary>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signal_note: Option<String>,
    #[serde(flatten)]
    progress: ReadProgress,
}

#[derive(Clone, Debug, Default, Serialize)]
struct ReadProgress {
    #[serde(skip_serializing_if = "Option::is_none")]
    next_cursor: Option<u64>,
    dropped_bytes: u64,
    read_bytes: usize,
    has_more: bool,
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

#[derive(Default)]
struct SessionOutputState {
    buf: VecDeque<u8>,
    exited: bool,
    exit_code: Option<i32>,
    stdout_eof: bool,
    stderr_eof: bool,
    generation: u64,
    next_cursor: u64,
    consumed: u64,
}

impl SessionOutputState {
    fn is_finished(&self) -> bool {
        self.exited && self.stdout_eof && self.stderr_eof
    }

    fn push_text(&mut self, data: &str) {
        if data.is_empty() {
            return;
        }
        self.generation = self.generation.wrapping_add(1);
        self.next_cursor += data.len() as u64;
        let skip = data.len().saturating_sub(MAX_SESSION_BUF_BYTES);
        let keep = &data[data.ceil_char_boundary(skip)..];
        let remove = (self.buf.len() + keep.len()).saturating_sub(MAX_SESSION_BUF_BYTES);
        self.buf.drain(..remove);
        while self.buf.front().is_some_and(|byte| byte & 0xc0 == 0x80) {
            self.buf.pop_front();
        }
        self.buf.extend(keep.as_bytes());
    }

    fn base(&self) -> u64 {
        self.next_cursor - self.buf.len() as u64
    }

    fn offset(&self, cursor: Option<u64>) -> Result<usize, String> {
        let Some(cursor) = cursor else { return Ok(0) };
        if cursor > self.next_cursor {
            return Err("cursor is past the end of the session log".into());
        }
        let index = cursor.saturating_sub(self.base()) as usize;
        if self.buf.get(index).is_some_and(|byte| byte & 0xc0 == 0x80) {
            return Err("cursor is inside a UTF-8 character".into());
        }
        Ok(index)
    }

    fn chunk(
        &mut self,
        cursor: Option<u64>,
        limit: Option<usize>,
        peek: bool,
    ) -> Result<(String, ReadProgress), String> {
        let start = self.offset(cursor)?;
        let base = self.base();
        let dropped_bytes = base.saturating_sub(cursor.unwrap_or(self.consumed));
        let mut stop = start
            .saturating_add(limit.unwrap_or(usize::MAX))
            .min(self.buf.len());
        while stop > start && self.buf.get(stop).is_some_and(|byte| byte & 0xc0 == 0x80) {
            stop -= 1;
        }
        if stop == start && start < self.buf.len() {
            return Err("max_bytes is too small for the next UTF-8 character".into());
        }
        let next_cursor = base + stop as u64;
        let text = String::from_utf8_lossy(&self.buf.make_contiguous()[start..stop]).into_owned();
        if !peek {
            self.buf.drain(..stop);
            self.consumed = next_cursor;
        }
        Ok((
            text,
            ReadProgress {
                next_cursor: Some(next_cursor),
                dropped_bytes,
                read_bytes: stop - start,
                has_more: next_cursor < self.next_cursor,
            },
        ))
    }
}

struct LiveSession {
    pid: u32,
    cmd: String,
    cwd: String,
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

pub struct DetachRunResult {
    pub text: String,
    pub exit_code: i32,
    pub timed_out: bool,
    pub detached: Option<(String, u32)>,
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
            "list" => self.list(params),
            "read" => self.read(params),
            "write" => self.write(params),
            "signal" => self.signal(params),
            "kill" => self.kill(params),
            other => Err(format!(
                "unknown session action '{other}' (expected: start, list, read, write, signal, kill)"
            )),
        }
    }

    fn list(&self, params: SessionParams) -> Result<SessionResponse, String> {
        let allow_ids: Option<HashSet<String>> = params.ids.map(|v| v.into_iter().collect());
        let snapshot: Vec<_> = {
            let map = lock_unpoisoned(&self.sessions);
            map.iter()
                .filter(|(id, _)| {
                    allow_ids
                        .as_ref()
                        .is_none_or(|set| set.contains(id.as_str()))
                })
                .map(|(id, s)| {
                    (
                        id.clone(),
                        s.pid,
                        s.cmd.clone(),
                        s.cwd.clone(),
                        s.shared.clone(),
                    )
                })
                .collect()
        };

        let mut list: Vec<SessionSummary> = snapshot
            .into_iter()
            .map(|(id, pid, cmd, cwd, shared)| {
                let (lock, _) = &*shared;
                let g = lock_unpoisoned(lock);
                SessionSummary {
                    id,
                    pid,
                    cmd,
                    cwd,
                    exited: g.is_finished(),
                    exit_code: g.exit_code,
                    buf_bytes: g.buf.len(),
                }
            })
            .collect();

        list.sort_by(|a, b| {
            let na = a.id.strip_prefix('s').and_then(|s| s.parse::<u64>().ok());
            let nb = b.id.strip_prefix('s').and_then(|s| s.parse::<u64>().ok());
            na.cmp(&nb).then_with(|| a.id.cmp(&b.id))
        });

        let text = if list.is_empty() {
            String::new()
        } else {
            list.iter()
                .map(|s| {
                    let state = if s.exited {
                        format!("exit {}", s.exit_code.unwrap_or(0))
                    } else {
                        "running".to_string()
                    };
                    format!(
                        "{} pid={} ({}) buf={}B cwd={} cmd={}",
                        s.id, s.pid, state, s.buf_bytes, s.cwd, s.cmd
                    )
                })
                .collect::<Vec<_>>()
                .join("\n")
        };

        Ok(SessionResponse {
            id: None,
            pid: None,
            text,
            exited: false,
            exit_code: None,
            matched: None,
            sessions: Some(list),
            signal_note: None,
            progress: ReadProgress::default(),
        })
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

        let env = build_session_env(params.env.as_ref());

        let mut proc = spawn_session_command(cmd, &cwd, &env, params.env.as_ref(), params.direct)?;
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
                next_cursor: 0,
                consumed: 0,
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
            cmd: cmd.to_string(),
            cwd: cwd.to_string_lossy().replace('\\', "/"),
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
            Some(wait_for_condition(
                &shared,
                spec,
                Duration::from_millis(wait_timeout),
                None,
            ))
        } else if let Some(wms) = params.wait_ms {
            wait_briefly(&shared, Duration::from_millis(wms.min(MAX_WAIT_MS)), None);
            None
        } else {
            None
        };

        let (text, exited, exit_code, progress) = drain_session_state(&shared);
        if exited {
            lock_unpoisoned(&self.sessions).remove(&id);
        }
        Ok(SessionResponse {
            id: Some(id),
            pid: Some(pid),
            text: output::strip_ansi(&text),
            exited,
            exit_code,
            matched,
            sessions: None,
            signal_note: None,
            progress,
        })
    }

    fn read(&self, params: SessionParams) -> Result<SessionResponse, String> {
        let id = params
            .id
            .as_deref()
            .ok_or_else(|| "session read requires `id`".to_string())?;
        // Validate grep regex before waiting or draining buffered output.
        let grep_matcher = match params.grep.as_deref() {
            Some(pat) if !pat.is_empty() => Some(
                RegexMatcherBuilder::new()
                    .build(pat)
                    .map_err(|e| format!("invalid grep regex '{pat}': {e}"))?,
            ),
            _ => None,
        };
        let shared = {
            let map = lock_unpoisoned(&self.sessions);
            map.get(id)
                .ok_or_else(|| format!("unknown session id '{id}'"))?
                .shared
                .clone()
        };

        let peek = params.peek || params.cursor.is_some() || params.max_bytes.is_some();
        lock_unpoisoned(&shared.0).offset(params.cursor)?;
        if params.max_bytes == Some(0) {
            return Err("max_bytes must be positive".into());
        }
        let matched = if let Some(ref wf) = params.wait_for {
            let spec = parse_wait_for(wf)?;
            let timeout = params
                .timeout_ms
                .or(params.wait_ms)
                .unwrap_or(DEFAULT_WAIT_FOR_TIMEOUT_MS)
                .min(MAX_WAIT_FOR_TIMEOUT_MS);
            Some(wait_for_condition(
                &shared,
                &spec,
                Duration::from_millis(timeout),
                params.cursor,
            ))
        } else if let Some(wms) = params.wait_ms {
            wait_briefly(
                &shared,
                Duration::from_millis(wms.min(MAX_WAIT_MS)),
                params.cursor,
            );
            None
        } else {
            None
        };

        let (text, exited, exit_code, progress) = {
            let mut state = lock_unpoisoned(&shared.0);
            let (text, progress) = state.chunk(params.cursor, params.max_bytes, peek)?;
            (text, state.is_finished(), state.exit_code, progress)
        };
        if exited && !peek {
            lock_unpoisoned(&self.sessions).remove(id);
        }
        let stripped = output::strip_ansi(&text);
        let filtered = filter_session_output(&stripped, grep_matcher.as_ref(), params.tail_lines);
        Ok(SessionResponse {
            id: Some(id.to_string()),
            pid: None,
            text: filtered,
            exited,
            exit_code,
            matched,
            sessions: None,
            signal_note: None,
            progress,
        })
    }

    fn write(&self, params: SessionParams) -> Result<SessionResponse, String> {
        let id = params
            .id
            .as_deref()
            .ok_or_else(|| "session write requires `id`".to_string())?;
        let wait_spec = params.wait_for.as_deref().map(parse_wait_for).transpose()?;
        let close_eof = params.eof.unwrap_or(false);
        let input = params.input.as_deref();
        if input.is_none() && !close_eof {
            return Err("session write requires `input` (or `eof: true`)".to_string());
        }

        let (stdin_arc, shared) = {
            let map = lock_unpoisoned(&self.sessions);
            let s = map
                .get(id)
                .ok_or_else(|| format!("unknown session id '{id}'"))?;
            (s.stdin.clone(), s.shared.clone())
        };

        {
            let mut guard = lock_unpoisoned(&stdin_arc);
            if let Some(data) = input {
                let writer = guard
                    .as_mut()
                    .ok_or_else(|| format!("session '{id}' stdin is closed"))?;
                writer.write_all(data.as_bytes())?;
            }
            if close_eof {
                let _ = guard.take();
            }
        }

        let matched = if let Some(spec) = wait_spec {
            let timeout = params
                .timeout_ms
                .or(params.wait_ms)
                .unwrap_or(DEFAULT_WAIT_FOR_TIMEOUT_MS)
                .min(MAX_WAIT_FOR_TIMEOUT_MS);
            Some(wait_for_condition(
                &shared,
                &spec,
                Duration::from_millis(timeout),
                None,
            ))
        } else if let Some(wms) = params.wait_ms {
            wait_briefly(&shared, Duration::from_millis(wms.min(MAX_WAIT_MS)), None);
            None
        } else {
            None
        };

        let (text, exited, exit_code, progress) = drain_session_state(&shared);
        if exited {
            lock_unpoisoned(&self.sessions).remove(id);
        }
        Ok(SessionResponse {
            id: Some(id.to_string()),
            pid: None,
            text: output::strip_ansi(&text),
            exited,
            exit_code,
            matched,
            sessions: None,
            signal_note: None,
            progress,
        })
    }

    fn signal(&self, params: SessionParams) -> Result<SessionResponse, String> {
        let id = params
            .id
            .as_deref()
            .ok_or_else(|| "session signal requires `id`".to_string())?;
        let wait_spec = params.wait_for.as_deref().map(parse_wait_for).transpose()?;
        let sig_raw = params.signal.as_deref().unwrap_or("SIGINT").trim();
        let sig = parse_process_signal(sig_raw)?;

        let (note, shared, pid) = {
            let map = lock_unpoisoned(&self.sessions);
            let s = map
                .get(id)
                .ok_or_else(|| format!("unknown session id '{id}'"))?;
            let note = s.proc.send_signal(sig)?;
            (note, s.shared.clone(), s.pid)
        };

        let wait_ms = params
            .timeout_ms
            .or(params.wait_ms)
            .unwrap_or(200)
            .min(MAX_WAIT_FOR_TIMEOUT_MS);
        let matched = if let Some(spec) = wait_spec {
            Some(wait_for_condition(
                &shared,
                &spec,
                Duration::from_millis(wait_ms),
                None,
            ))
        } else if wait_ms > 0 {
            wait_for_exit_or_timeout(&shared, Duration::from_millis(wait_ms));
            None
        } else {
            None
        };

        let (text, exited, exit_code, progress) = drain_session_state(&shared);
        if exited {
            lock_unpoisoned(&self.sessions).remove(id);
        }
        Ok(SessionResponse {
            id: Some(id.to_string()),
            pid: Some(pid),
            text: output::strip_ansi(&text),
            exited,
            exit_code,
            matched,
            sessions: None,
            signal_note: Some(note),
            progress,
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
        let (text, _, exit_code, progress) = drain_session_state(&shared);
        Ok(SessionResponse {
            id: Some(id.to_string()),
            pid: Some(pid),
            text: output::strip_ansi(&text),
            exited: true,
            exit_code,
            matched: None,
            sessions: None,
            signal_note: None,
            progress,
        })
    }

    /// Runs an external command and waits up to `timeout` for completion.
    /// If it finishes before `timeout`, cleans up and returns `(text, exit_code, None)`.
    /// If `abort` fires, terminates immediately and returns `(partial_text, 124, None)`.
    /// If `timeout` expires while still running, promotes the live process into this
    /// `SessionManager` without killing it and returns `(partial_text, 124, Some((id, pid)))`.
    #[allow(clippy::too_many_arguments)]
    pub fn run_or_detach(
        &self,
        cmd: &str,
        cwd: &Path,
        extra_env: Option<&HashMap<String, String>>,
        turn_id: Option<String>,
        timeout: Duration,
        abort: &AbortHandle,
    ) -> Result<DetachRunResult, String> {
        let env = build_session_env(extra_env);
        let mut proc = spawn_session_command(cmd, cwd, &env, extra_env, false)?;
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
                next_cursor: 0,
                consumed: 0,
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

        let live = LiveSession {
            pid,
            cmd: cmd.to_string(),
            cwd: cwd.to_string_lossy().replace('\\', "/"),
            turn_id,
            proc,
            stdin: Arc::new(Mutex::new(Some(stdin_w))),
            shared: shared.clone(),
            watch_thread: Some(watch_th),
            reader_threads: vec![out_th, err_th],
        };

        let deadline = Instant::now() + timeout;
        let mut aborted = false;
        let finished = {
            let (lock, cvar) = &*shared;
            let mut g = lock_unpoisoned(lock);
            loop {
                if g.is_finished() {
                    break true;
                }
                if abort.is_aborted() {
                    aborted = true;
                    break false;
                }
                let now = Instant::now();
                if now >= deadline {
                    break false;
                }
                let slice = Duration::from_millis(25).min(deadline.duration_since(now));
                let (ng, _) = wait_timeout_unpoisoned(cvar, g, slice);
                g = ng;
            }
        };

        if finished {
            live.shutdown();
            let (text, _, exit_code, _) = drain_session_state(&shared);
            return Ok(DetachRunResult {
                text,
                exit_code: exit_code.unwrap_or(0),
                timed_out: false,
                detached: None,
            });
        }

        if aborted {
            live.shutdown();
            let (text, _, _, _) = drain_session_state(&shared);
            return Ok(DetachRunResult {
                text,
                exit_code: 124,
                timed_out: true,
                detached: None,
            });
        }

        // Timed out while still running: promote to a live background session without killing it.
        let id = format!("s{}", self.next_id.fetch_add(1, Ordering::Relaxed));
        lock_unpoisoned(&self.sessions).insert(id.clone(), live);
        let (text, _, _, _) = drain_session_state(&shared);
        Ok(DetachRunResult {
            text,
            exit_code: 124,
            timed_out: true,
            detached: Some((id, pid)),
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
        // Each pipe can split a character independently. Decode before merging them.
        let mut buf = [0u8; 8 * 1024];
        let mut carry = 0;
        let mut escape = crate::capture::Escape::default();
        loop {
            let n = reader.read_chunk(&mut buf[carry..]);
            let end = carry + n;
            let cut = if n == 0 {
                end
            } else {
                crate::capture::complete_utf8_len(&buf[..end])
            };
            let text = String::from_utf8_lossy(&buf[..cut]);
            let clean = escape.clean(&text);
            if !clean.is_empty() {
                let (lock, cvar) = &*shared;
                lock_unpoisoned(lock).push_text(&clean);
                cvar.notify_all();
            }
            if n == 0 {
                break;
            }
            buf.copy_within(cut..end, 0);
            carry = end - cut;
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

fn wait_briefly(
    shared: &Arc<(Mutex<SessionOutputState>, Condvar)>,
    max_wait: Duration,
    cursor: Option<u64>,
) {
    let deadline = Instant::now() + max_wait;
    let (lock, cvar) = &**shared;
    let mut g = lock_unpoisoned(lock);
    let initial_gen = g.generation;
    while cursor.map_or(g.buf.is_empty(), |c| c == g.next_cursor)
        && g.generation == initial_gen
        && !g.is_finished()
    {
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
    cursor: Option<u64>,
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
                let start = g.offset(cursor).unwrap_or(0);
                if matcher
                    .is_match(&g.buf.make_contiguous()[start..])
                    .unwrap_or(false)
                {
                    return true;
                }
                let now = Instant::now();
                if g.is_finished() || now >= deadline {
                    return false;
                }
                let (ng, _) = wait_timeout_unpoisoned(cvar, g, deadline.duration_since(now));
                g = ng;
            }
        }
    }
}

fn parse_process_signal(raw: &str) -> Result<ProcessSignal, String> {
    match raw.to_ascii_uppercase().as_str() {
        "SIGINT" | "INT" | "2" => Ok(ProcessSignal::SigInt),
        "SIGTERM" | "TERM" | "15" => Ok(ProcessSignal::SigTerm),
        "SIGKILL" | "KILL" | "9" => Ok(ProcessSignal::SigKill),
        other => Err(format!(
            "unsupported signal '{other}' (expected: SIGINT, SIGTERM, SIGKILL)"
        )),
    }
}

fn build_session_env(extra: Option<&HashMap<String, String>>) -> HashMap<OsString, OsString> {
    let mut env = crunch_proc::cached_process_env();
    if let Some(map) = extra {
        for (k, v) in map {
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
    // Lightweight unbuffered hint for piped Python processes (never overrides explicit user env).
    let has_py_unbuf = env
        .keys()
        .any(|k| k.to_string_lossy().eq_ignore_ascii_case("PYTHONUNBUFFERED"));
    if !has_py_unbuf {
        env.insert(OsString::from("PYTHONUNBUFFERED"), OsString::from("1"));
    }
    env
}

fn wait_for_exit_or_timeout(
    shared: &Arc<(Mutex<SessionOutputState>, Condvar)>,
    max_wait: Duration,
) {
    let deadline = Instant::now() + max_wait;
    let (lock, cvar) = &**shared;
    let mut g = lock_unpoisoned(lock);
    while !g.is_finished() {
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

fn filter_session_output(
    text: &str,
    grep_matcher: Option<&RegexMatcher>,
    tail_lines: Option<usize>,
) -> String {
    if grep_matcher.is_none() && tail_lines.is_none() {
        return text.to_string();
    }
    let had_trailing_nl = text.ends_with('\n');
    let mut lines: Vec<&str> = text
        .lines()
        .rev()
        .filter(|l| grep_matcher.is_none_or(|m| m.is_match(l.as_bytes()).unwrap_or(false)))
        .take(tail_lines.unwrap_or(usize::MAX))
        .collect();
    lines.reverse();
    if lines.is_empty() {
        return String::new();
    }
    let mut out = lines.join("\n");
    if had_trailing_nl {
        out.push('\n');
    }
    out
}

fn drain_session_state(
    shared: &Arc<(Mutex<SessionOutputState>, Condvar)>,
) -> (String, bool, Option<i32>, ReadProgress) {
    let mut g = lock_unpoisoned(&shared.0);
    let (text, progress) = g
        .chunk(None, None, false)
        .expect("an unrestricted drain is always valid");
    (text, g.is_finished(), g.exit_code, progress)
}

#[cfg(test)]
#[test]
fn sh_plus_session_cursor_boundaries_and_overflow() {
    let mut state = SessionOutputState::default();
    state.push_text("日a");
    assert!(state.chunk(Some(1), None, true).is_err());
    assert!(state.chunk(Some(5), None, true).is_err());
    let (first, page) = state.chunk(None, Some(3), true).unwrap();
    assert_eq!(first, "日");
    assert_eq!(page.next_cursor, Some(3));
    assert!(page.has_more);
    assert_eq!(state.chunk(page.next_cursor, None, true).unwrap().0, "a");
    assert_eq!(state.chunk(None, None, false).unwrap().0, "日a");
    assert_eq!(state.chunk(None, None, false).unwrap().0, "");
    state.push_text("開");
    state.push_text(&"a".repeat(MAX_SESSION_BUF_BYTES - 1));
    let (text, page) = state.chunk(None, Some(4), true).unwrap();
    assert_eq!(text, "aaaa");
    assert_eq!(page.dropped_bytes, 3);
    assert_eq!(page.next_cursor, Some(11));
}

// Resolve exactly one foreground command without another shell interpreting its arguments.
// Use only the variables the caller supplied to inspection, never a second environment lookup.
fn simple_argv(
    cmd: &str,
    vars: Option<&HashMap<String, String>>,
    strict: bool,
) -> Option<Vec<String>> {
    let list = parser::parse(&preprocess_command(cmd)).ok()?;
    let [item] = list.items.as_slice() else {
        return None;
    };
    let Sequence::Pipeline(pipeline) = &item.sequence else {
        return None;
    };
    let PipelineInner::Command(command) = &pipeline.inner else {
        return None;
    };
    let CommandInner::Simple(simple) = &command.inner else {
        return None;
    };
    if item.is_async
        || pipeline.negated
        || command.redirect.is_some()
        || !simple.env_vars.is_empty()
    {
        return None;
    }
    let (program, args) = simple.args.split_first()?;
    let mut argv = vec![literal_word_text(program, None)?];
    for word in args {
        for part in word.parts() {
            match part {
                // Unquoted variables may be split into several words by the shell.
                parser::WordPart::Variable(_) => return None,
                parser::WordPart::Text(s) if strict && s.contains(['*', '?', '[']) => return None,
                _ => {}
            }
        }
        argv.push(literal_word_text(word, vars)?);
    }
    Some(argv)
}

fn spawn_session_command(
    cmd: &str,
    cwd: &Path,
    env: &HashMap<OsString, OsString>,
    vars: Option<&HashMap<String, String>>,
    direct: bool,
) -> Result<SessionProcess, String> {
    if let Some(parts) = simple_argv(cmd, vars, direct) {
        if let Ok(exe) = crunch_proc::resolve_executable(OsStr::new(&parts[0]), cwd, env) {
            #[cfg(windows)]
            if direct
                && exe
                    .extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("cmd") || s.eq_ignore_ascii_case("bat"))
            {
                return Err(
                    "session direct mode requires a native executable, not a batch file".into(),
                );
            }
            let args: Vec<OsString> = parts[1..].iter().map(OsString::from).collect();
            return SessionProcess::spawn(&exe, &args, cwd, env);
        }
    }
    if direct {
        return Err(
            "session direct mode needs one executable and simple arguments. No shell was started."
                .into(),
        );
    }
    SessionProcess::spawn_shell_raw(cmd, cwd, env)
}
