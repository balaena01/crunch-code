//! Sidecar process supervisor built on `crunch_proc::AppJob`.
//!
//! Responsibilities:
//! - Spawns the Node server inside the application-wide Job Object (Windows) or process group (Unix)
//!   so crashing or force-killing the desktop shell never leaves Node, `crunch-sh`, or AI CLIs behind.
//! - Parses `{"crunch":"supervisor",...}` lines on stdout (`ready`, `restarted`, `lock_busy`, `quitting`).
//! - Tracks self-restart PID handoff so the old server's exit is not treated as an unexpected crash.
//! - Writes redacted stdout/stderr to a rotating log file under `DATA_DIR/logs/desktop-server.log`.
//! - Performs graceful shutdown (`quit` on stdin or `DATA_DIR/run/quit-<pid>` after self-restart),
//!   waiting up to 5 seconds before terminating the entire Job Object.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crunch_proc::{AppJob, SessionStdin};

use crate::paths::{normalize_runtime_path, RuntimePaths};
use crate::protocol::{filter_pem_line, generate_boot_secret, parse_supervisor_line, redact_log_line, SupervisorEvent};

const LOG_ROTATE_BYTES: u64 = 5 * 1024 * 1024;
const STDERR_TAIL_LINES: usize = 8;
const STDERR_SUMMARY_LINES: usize = 4;
const STDERR_SUMMARY_MAX_CHARS: usize = 400;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerState {
    Starting,
    Ready {
        url: String,
        pid: u32,
        boot_id: String,
    },
    LockBusy {
        pid: Option<u32>,
        port: Option<u16>,
    },
    Exited {
        code: i32,
        stderr_summary: String,
        log_file: String,
    },
    Stopped,
}

struct SharedState {
    state: ServerState,
    initial_pid: u32,
    current_pid: u32,
    restarted: bool,
    stopping: bool,
    install_watcher_started: bool,
}

/// Owns the application-wide `AppJob` and the supervised Node server lifecycle.
pub struct SidecarSupervisor {
    paths: RuntimePaths,
    job: Arc<AppJob>,
    stdin: Mutex<Option<SessionStdin>>,
    shared: Arc<(Mutex<SharedState>, Condvar)>,
    #[allow(dead_code)]
    boot_secret: String,
}

impl SidecarSupervisor {
    /// Spawns the Node sidecar inside a fresh `AppJob` and starts log/event reader threads.
    pub fn start<F>(paths: RuntimePaths, on_event: F) -> Result<Arc<Self>, String>
    where
        F: Fn(SupervisorEvent) + Send + Sync + 'static,
    {
        let job = Arc::new(AppJob::new()?);
        let boot_secret = generate_boot_secret()?;
        // Remove any stale update-install trigger left by a previous crashed run.
        let _ = fs::remove_file(paths.data_dir.join("run").join("install-update.json"));
        let env = paths.build_child_env();
        let args = vec![paths.server_entry.as_os_str().to_os_string()];
        let child = job.spawn_piped(&paths.node_bin, &args, &paths.server_cwd, &env)?;
        let initial_pid = child.pid;

        let shared = Arc::new((
            Mutex::new(SharedState {
                state: ServerState::Starting,
                initial_pid,
                current_pid: initial_pid,
                restarted: false,
                stopping: false,
                install_watcher_started: false,
            }),
            Condvar::new(),
        ));

        let log_file = paths.data_dir.join("logs").join("desktop-server.log");
        let log_lock = Arc::new(Mutex::new(()));
        let callback = Arc::new(on_event);
        let stderr_tail: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
        let stderr_done: Arc<(Mutex<bool>, Condvar)> = Arc::new((Mutex::new(false), Condvar::new()));

        // Stdout reader: parses supervisor control messages and appends normal lines to the rotating log.
        {
            let mut stdout = child.stdout;
            let shared_c = shared.clone();
            let data_dir_c = paths.data_dir.clone();
            let log_file_c = log_file.clone();
            let log_lock_c = log_lock.clone();
            let cb = callback.clone();
            thread::spawn(move || {
                let mut buf = [0u8; 4096];
                let mut line_acc = String::new();
                let mut in_pem = false;
                let dispatch = |ev: SupervisorEvent| {
                    let start_watcher = handle_supervisor_event(&shared_c, &ev);
                    if start_watcher {
                        spawn_install_signal_watcher(
                            data_dir_c.clone(),
                            shared_c.clone(),
                            cb.clone(),
                        );
                    }
                    cb(ev);
                };
                loop {
                    let n = stdout.read_chunk(&mut buf);
                    if n == 0 {
                        break;
                    }
                    line_acc.push_str(&String::from_utf8_lossy(&buf[..n]));
                    while let Some(pos) = line_acc.find('\n') {
                        let line: String = line_acc.drain(..=pos).collect();
                        let trimmed = line.trim_end_matches(['\r', '\n']);
                        if let Some(ev) = parse_supervisor_line(trimmed) {
                            dispatch(ev);
                        } else if !trimmed.is_empty() {
                            append_log_line(&log_file_c, &log_lock_c, "OUT", filter_pem_line(trimmed, &mut in_pem));
                        }
                    }
                }
                let rem = line_acc.trim();
                if !rem.is_empty() {
                    if let Some(ev) = parse_supervisor_line(rem) {
                        dispatch(ev);
                    } else {
                        append_log_line(&log_file_c, &log_lock_c, "OUT", filter_pem_line(rem, &mut in_pem));
                    }
                }
            });
        }

        // Stderr reader: writes redacted error output to the rotating log and keeps a small tail
        // for splash-screen error reporting if the sidecar exits unexpectedly.
        {
            let mut stderr = child.stderr;
            let log_file_c = log_file.clone();
            let log_lock_c = log_lock.clone();
            let tail_c = stderr_tail.clone();
            let done_c = stderr_done.clone();
            thread::spawn(move || {
                let mut buf = [0u8; 4096];
                let mut line_acc = String::new();
                let mut in_pem = false;
                loop {
                    let n = stderr.read_chunk(&mut buf);
                    if n == 0 {
                        break;
                    }
                    line_acc.push_str(&String::from_utf8_lossy(&buf[..n]));
                    while let Some(pos) = line_acc.find('\n') {
                        let line: String = line_acc.drain(..=pos).collect();
                        let trimmed = line.trim_end_matches(['\r', '\n']);
                        if !trimmed.is_empty() {
                            let trimmed = filter_pem_line(trimmed, &mut in_pem);
                            append_log_line(&log_file_c, &log_lock_c, "ERR", trimmed);
                            record_stderr_tail(&tail_c, trimmed);
                        }
                    }
                }
                let rem = line_acc.trim();
                if !rem.is_empty() {
                    let rem = filter_pem_line(rem, &mut in_pem);
                    append_log_line(&log_file_c, &log_lock_c, "ERR", rem);
                    record_stderr_tail(&tail_c, rem);
                }
                if let Ok(mut finished) = done_c.0.lock() {
                    *finished = true;
                    done_c.1.notify_all();
                }
            });
        }

        // Initial process exit watcher: ignores normal handover exit after `restarted` was received.
        {
            let waiter = child.waiter;
            let shared_c = shared.clone();
            let log_file_c = log_file;
            let log_lock_c = log_lock;
            let tail_c = stderr_tail;
            let done_c = stderr_done;
            let cb = callback;
            thread::spawn(move || {
                let code = waiter.wait_exit();
                // Allow the stderr pipe reader a brief window to flush final error lines before summarizing.
                wait_stderr_drain(&done_c, Duration::from_millis(250));
                let summary = format_stderr_summary(&tail_c);
                let log_path_str = log_file_c.to_string_lossy().into_owned();

                let mut emit_exited: Option<SupervisorEvent> = None;
                let (lock, cvar) = &*shared_c;
                if let Ok(mut st) = lock.lock() {
                    if st.restarted {
                        append_log_line(
                            &log_file_c,
                            &log_lock_c,
                            "SYS",
                            &format!(
                                "initial server pid {} exited cleanly after handover to pid {}",
                                st.initial_pid, st.current_pid
                            ),
                        );
                    } else if !st.stopping {
                        if !matches!(st.state, ServerState::LockBusy { .. }) {
                            st.state = ServerState::Exited {
                                code,
                                stderr_summary: summary.clone(),
                                log_file: log_path_str.clone(),
                            };
                            emit_exited = Some(SupervisorEvent::Exited {
                                pid: st.initial_pid,
                                code,
                                stderr_summary: summary,
                                log_file: log_path_str,
                            });
                        }
                        append_log_line(
                            &log_file_c,
                            &log_lock_c,
                            "SYS",
                            &format!("server pid {} exited with code {code}", st.initial_pid),
                        );
                    }
                    cvar.notify_all();
                }
                if let Some(ev) = emit_exited {
                    cb(ev);
                }
            });
        }

        Ok(Arc::new(Self {
            paths,
            job,
            stdin: Mutex::new(Some(child.stdin)),
            shared,
            boot_secret,
        }))
    }

    pub fn state(&self) -> ServerState {
        self.shared
            .0
            .lock()
            .map(|g| g.state.clone())
            .unwrap_or(ServerState::Stopped)
    }

    pub fn current_pid(&self) -> u32 {
        self.shared.0.lock().map(|g| g.current_pid).unwrap_or(0)
    }

    pub fn base_url(&self) -> String {
        match self.state() {
            ServerState::Ready { url, .. } => url,
            _ => self.paths.base_url(),
        }
    }

    pub fn active_job_pids(&self) -> Vec<u32> {
        self.job.active_pids()
    }

    pub fn data_dir(&self) -> &Path {
        &self.paths.data_dir
    }

    /// Waits until the server emits `ready`, `lock_busy`, or exits, up to `timeout`.
    pub fn wait_until_ready(&self, timeout: Duration) -> ServerState {
        let deadline = Instant::now() + timeout;
        let (lock, cvar) = &*self.shared;
        let mut guard = match lock.lock() {
            Ok(g) => g,
            Err(_) => return ServerState::Stopped,
        };
        while matches!(guard.state, ServerState::Starting) {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let wait = deadline.saturating_duration_since(now);
            let Ok((next, _)) = cvar.wait_timeout(guard, wait) else {
                return ServerState::Stopped;
            };
            guard = next;
        }
        guard.state.clone()
    }

    /// Requests graceful shutdown (`quit` over stdin, or `DATA_DIR/run/quit-<pid>` if self-restarted),
    /// waits up to `grace` for every process in the Job Object to exit, then force-terminates the Job.
    pub fn shutdown_graceful(&self, grace: Duration) {
        let (restarted, cur_pid) = {
            let (lock, cvar) = &*self.shared;
            let Ok(mut st) = lock.lock() else {
                self.job.terminate_all();
                return;
            };
            if st.stopping {
                return;
            }
            st.stopping = true;
            st.state = ServerState::Stopped;
            cvar.notify_all();
            (st.restarted, st.current_pid)
        };

        if !restarted {
            if let Ok(mut guard) = self.stdin.lock() {
                if let Some(ref mut stdin) = *guard {
                    let _ = stdin.write_all(b"quit\n");
                }
                // Drop stdin pipe so EOF also signals shutdown if `quit` was missed.
                *guard = None;
            }
        } else {
            signal_restarted_process(&self.paths.data_dir, cur_pid);
        }

        let deadline = Instant::now() + grace;
        while Instant::now() < deadline {
            if self.job.active_pids().is_empty() {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }

        // Grace window elapsed: reap Node, crunch-sh, and all descendant CLIs at once.
        self.job.terminate_all();
    }
}

impl Drop for SidecarSupervisor {
    fn drop(&mut self) {
        self.shutdown_graceful(Duration::from_secs(2));
    }
}

fn handle_supervisor_event(
    shared: &Arc<(Mutex<SharedState>, Condvar)>,
    ev: &SupervisorEvent,
) -> bool {
    let (lock, cvar) = &**shared;
    let Ok(mut st) = lock.lock() else {
        return false;
    };
    let mut start_install_watcher = false;
    match ev {
        SupervisorEvent::Ready {
            url, pid, boot_id, ..
        } => {
            if *pid > 0 {
                st.current_pid = *pid;
            }
            st.state = ServerState::Ready {
                url: url.clone(),
                pid: st.current_pid,
                boot_id: boot_id.clone(),
            };
        }
        SupervisorEvent::Restarted { pid, boot_id } => {
            st.restarted = true;
            st.current_pid = *pid;
            if !st.install_watcher_started {
                st.install_watcher_started = true;
                start_install_watcher = true;
            }
            if let ServerState::Ready { ref url, .. } = st.state {
                st.state = ServerState::Ready {
                    url: url.clone(),
                    pid: *pid,
                    boot_id: boot_id.clone(),
                };
            }
        }
        SupervisorEvent::LockBusy { pid, port, .. } => {
            st.state = ServerState::LockBusy {
                pid: *pid,
                port: *port,
            };
        }
        SupervisorEvent::Quitting { .. }
        | SupervisorEvent::Pong { .. }
        | SupervisorEvent::InstallUpdate { .. }
        | SupervisorEvent::Exited { .. } => {}
    }
    cvar.notify_all();
    start_install_watcher
}

#[derive(serde::Deserialize)]
struct InstallSignalFile {
    #[serde(default)]
    version: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    pid: u32,
}

/// After a self-restart (`server/restart.js`), the replacement Node server's stdout writes to
/// `logs/server-restart.log` instead of Tauri's stdout pipe. Watch `DATA_DIR/run/install-update.json`
/// so in-app updates still hand off cleanly after a self-restart.
fn spawn_install_signal_watcher<F>(
    data_dir: PathBuf,
    shared: Arc<(Mutex<SharedState>, Condvar)>,
    cb: Arc<F>,
) where
    F: Fn(SupervisorEvent) + Send + Sync + 'static,
{
    thread::spawn(move || {
        let signal_path = data_dir.join("run").join("install-update.json");
        loop {
            let (stopping, cur_pid) = match shared.0.lock() {
                Ok(st) => (st.stopping, st.current_pid),
                Err(_) => return,
            };
            if stopping {
                return;
            }
            if let Ok(raw) = fs::read_to_string(&signal_path) {
                let _ = fs::remove_file(&signal_path);
                if let Ok(sig) = serde_json::from_str::<InstallSignalFile>(&raw) {
                    let sha = sig.sha256.trim().to_ascii_lowercase();
                    let p = sig.path.trim().to_string();
                    if sig.pid == cur_pid
                        && !p.is_empty()
                        && sha.len() == 64
                        && sha.bytes().all(|b| b.is_ascii_hexdigit())
                    {
                        cb(SupervisorEvent::InstallUpdate {
                            version: sig.version,
                            path: p,
                            sha256: sha,
                        });
                        return;
                    }
                }
            }
            thread::sleep(Duration::from_millis(500));
        }
    });
}

/// Outcome of stopping an already-running Crunch Code instance via `DATA_DIR/server.lock`.
#[derive(Debug, Clone, Default)]
pub struct StopRunningReport {
    pub found: bool,
    pub pid: Option<u32>,
    pub supervisor_pid: Option<u32>,
    pub stopped_gracefully: bool,
    pub forced: bool,
}

#[derive(serde::Deserialize)]
struct ServerLockFile {
    #[serde(default)]
    pid: Option<u32>,
    #[serde(default, rename = "supervisorPid")]
    supervisor_pid: Option<u32>,
}

/// Checks whether a specific numeric PID is alive (never searches by process name or command line).
pub fn pid_is_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return false;
        }
        let mut code: u32 = 0;
        let ok = unsafe { GetExitCodeProcess(handle, &mut code as *mut u32) };
        unsafe {
            CloseHandle(handle);
        }
        ok != 0 && code == STILL_ACTIVE as u32
    }
    #[cfg(unix)]
    {
        unsafe { libc::kill(pid as i32, 0) == 0 }
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = pid;
        false
    }
}

fn terminate_exact_pid(pid: u32) -> bool {
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
        let handle = unsafe { OpenProcess(PROCESS_TERMINATE, 0, pid) };
        if handle.is_null() {
            return false;
        }
        let ok = unsafe { TerminateProcess(handle, 1) };
        unsafe {
            CloseHandle(handle);
        }
        ok != 0
    }
    #[cfg(unix)]
    {
        unsafe { libc::kill(pid as i32, libc::SIGTERM) == 0 }
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = pid;
        false
    }
}

/// Gracefully stops an already-running Crunch Code desktop server using ONLY the exact PID(s)
/// recorded in `DATA_DIR/server.lock`. Used by NSIS `NSIS_HOOK_PREINSTALL` / `NSIS_HOOK_PREUNINSTALL`
/// (`crunch-desktop.exe --stop-running`) so sidecar binaries (`node.exe`, `crunch-sh.exe`) are
/// released cleanly before file replacement.
pub fn stop_running_from_lock(data_dir: &Path, grace: Duration) -> StopRunningReport {
    let lock_path = data_dir.join("server.lock");
    let Ok(raw) = fs::read_to_string(&lock_path) else {
        return StopRunningReport::default();
    };
    let Ok(lock) = serde_json::from_str::<ServerLockFile>(&raw) else {
        return StopRunningReport::default();
    };
    let Some(pid) = lock.pid.filter(|&p| p > 0 && p != std::process::id()) else {
        return StopRunningReport::default();
    };
    let sup_pid = lock
        .supervisor_pid
        .filter(|&p| p > 0 && p != std::process::id() && p != pid);

    let mut report = StopRunningReport {
        found: true,
        pid: Some(pid),
        supervisor_pid: sup_pid,
        stopped_gracefully: false,
        forced: false,
    };

    if !pid_is_alive(pid) {
        if let Some(sp) = sup_pid {
            if pid_is_alive(sp) {
                let _ = terminate_exact_pid(sp);
                report.forced = true;
            }
        }
        let _ = fs::remove_file(&lock_path);
        report.stopped_gracefully = true;
        return report;
    }

    // Ask the running server to flush sessions and exit cleanly via DATA_DIR/run/quit-<pid>.
    signal_restarted_process(data_dir, pid);

    let deadline = Instant::now() + grace;
    while Instant::now() < deadline {
        let server_done = !pid_is_alive(pid);
        let sup_done = sup_pid.is_none_or(|sp| !pid_is_alive(sp));
        if server_done && sup_done {
            report.stopped_gracefully = true;
            return report;
        }
        thread::sleep(Duration::from_millis(50));
    }

    // Grace period elapsed: terminate ONLY the exact PID(s) recorded in server.lock.
    if pid_is_alive(pid) {
        let _ = terminate_exact_pid(pid);
        report.forced = true;
    }
    if let Some(sp) = sup_pid {
        if pid_is_alive(sp) {
            let _ = terminate_exact_pid(sp);
            report.forced = true;
        }
    }
    let post = Instant::now() + Duration::from_secs(2);
    while Instant::now() < post {
        if !pid_is_alive(pid) && sup_pid.is_none_or(|sp| !pid_is_alive(sp)) {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    if !pid_is_alive(pid) {
        let _ = fs::remove_file(&lock_path);
    }
    report
}

fn signal_restarted_process(data_dir: &Path, pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(unix)]
    {
        unsafe {
            libc::kill(pid as i32, libc::SIGTERM);
        }
    }
    let run_dir = data_dir.join("run");
    let _ = fs::create_dir_all(&run_dir);
    let signal_file = run_dir.join(format!("quit-{pid}"));
    let _ = fs::write(&signal_file, b"quit\n");
}

fn record_stderr_tail(tail: &Mutex<VecDeque<String>>, raw_line: &str) {
    let clean = redact_log_line(raw_line).trim().to_string();
    if clean.is_empty() {
        return;
    }
    if let Ok(mut buf) = tail.lock() {
        if buf.len() >= STDERR_TAIL_LINES {
            buf.pop_front();
        }
        buf.push_back(clean);
    }
}

fn wait_stderr_drain(done: &(Mutex<bool>, Condvar), timeout: Duration) {
    let deadline = Instant::now() + timeout;
    let Ok(mut guard) = done.0.lock() else {
        return;
    };
    while !*guard {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let Ok((next, _)) = done.1.wait_timeout(guard, deadline.saturating_duration_since(now))
        else {
            break;
        };
        guard = next;
    }
}

fn format_stderr_summary(tail: &Mutex<VecDeque<String>>) -> String {
    let Ok(buf) = tail.lock() else {
        return String::new();
    };
    if buf.is_empty() {
        return String::new();
    }
    let start = buf.len().saturating_sub(STDERR_SUMMARY_LINES);
    let joined: String = buf
        .iter()
        .skip(start)
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    if joined.chars().count() > STDERR_SUMMARY_MAX_CHARS {
        let clipped: String = joined.chars().take(STDERR_SUMMARY_MAX_CHARS).collect();
        format!("{clipped}…")
    } else {
        joined
    }
}

fn append_log_line(log_file: &Path, lock: &Mutex<()>, tag: &str, raw_line: &str) {
    let Ok(_g) = lock.lock() else {
        return;
    };
    if let Some(parent) = log_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(meta) = fs::metadata(log_file) {
        if meta.len() >= LOG_ROTATE_BYTES {
            let rotated = PathBuf::from(format!("{}.1", log_file.display()));
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(log_file, &rotated);
        }
    }
    let clean = redact_log_line(raw_line);
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    if let Ok(mut f) = options.open(log_file) {
        let _ = writeln!(f, "[{tag}] {clean}");
    }
}

/// Pure-Rust streaming SHA-256 (FIPS 180-4) so desktop verifies downloaded installers
/// without adding external crate dependencies to Cargo.toml.
struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Sha256 {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
                0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    fn compress(state: &mut [u32; 8], block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
        for (i, &wi) in w.iter().enumerate() {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(wi);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let need = 64 - self.buf_len;
            if data.len() < need {
                self.buf[self.buf_len..self.buf_len + data.len()].copy_from_slice(data);
                self.buf_len += data.len();
                return;
            }
            self.buf[self.buf_len..64].copy_from_slice(&data[..need]);
            let block = self.buf;
            Self::compress(&mut self.state, &block);
            self.buf_len = 0;
            data = &data[need..];
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            Self::compress(&mut self.state, &block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            Self::compress(&mut self.state, &block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        Self::compress(&mut self.state, &block);
        let mut out = String::with_capacity(64);
        for word in self.state {
            use std::fmt::Write as _;
            let _ = write!(&mut out, "{word:08x}");
        }
        out
    }
}

/// Computes the lowercase hex SHA-256 digest of a file on disk.
pub fn sha256_file_hex(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| format!("read {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize_hex())
}

/// Defense-in-depth validation before launching a downloaded update installer:
/// 1. `expected_sha256` must be 64 hex chars.
/// 2. Canonical `installer_path` must be a regular file strictly inside canonical `DATA_DIR/updates/`.
/// 3. On Windows, the filename must end in `.exe`.
/// 4. On-disk SHA-256 must exactly match `expected_sha256`.
pub fn validate_update_installer(
    data_dir: &Path,
    installer_path: &Path,
    expected_sha256: &str,
) -> Result<PathBuf, String> {
    let expected = expected_sha256.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid expected SHA-256".to_string());
    }
    let updates_dir = data_dir.join("updates");
    let canon_updates = fs::canonicalize(&updates_dir)
        .map_err(|e| format!("updates folder unavailable: {e}"))?;
    let canon_file = fs::canonicalize(installer_path)
        .map_err(|e| format!("installer file unavailable: {e}"))?;
    if !canon_file.starts_with(&canon_updates) {
        return Err("installer path escapes DATA_DIR/updates".to_string());
    }
    let meta = fs::metadata(&canon_file).map_err(|e| format!("installer metadata failed: {e}"))?;
    if !meta.is_file() || meta.len() == 0 {
        return Err("installer is not a non-empty file".to_string());
    }
    #[cfg(windows)]
    {
        let is_exe = canon_file
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("exe"));
        if !is_exe {
            return Err("installer must have .exe extension".to_string());
        }
    }
    let actual = sha256_file_hex(&canon_file)?;
    if actual != expected {
        return Err("installer SHA-256 mismatch".to_string());
    }
    Ok(normalize_runtime_path(&canon_file))
}

/// Launches a validated installer directly (no shell, outside `AppJob`) so it survives Tauri exit.
pub fn launch_detached_installer(installer_path: &Path) -> Result<u32, String> {
    let mut cmd = std::process::Command::new(installer_path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NEW_PROCESS_GROUP keeps the installer independent while still showing its GUI window.
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP);
    }
    let child = cmd
        .spawn()
        .map_err(|e| format!("failed to launch installer: {e}"))?;
    Ok(child.id())
}

/// Helper used by tray/browser open without spawning a shell.
pub fn open_url_in_browser(url: &str) {
    if !url.starts_with("http://127.0.0.1:") && !url.starts_with("http://localhost:") {
        return;
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", url])
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(url).spawn();
    }
}

/// Converts a command string list for diagnostic display without leaking secrets.
#[allow(dead_code)]
pub fn describe_command(program: &Path, args: &[OsString]) -> String {
    format!(
        "{} ({} arg(s))",
        program.file_name().and_then(|s| s.to_str()).unwrap_or("node"),
        args.len()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn pick_free_port() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind free port");
        listener.local_addr().expect("local addr").port()
    }

    #[test]
    fn supervisor_starts_node_server_receives_ready_and_quits_cleanly() {
        let base = RuntimePaths::resolve(None).expect("resolve dev paths");
        let port = pick_free_port();
        let tmp = std::env::temp_dir().join(format!(
            "crunch-desktop-sup-test-{}-{}",
            std::process::id(),
            port
        ));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).expect("mkdir tmp");

        let paths = RuntimePaths {
            node_bin: base.node_bin,
            server_entry: base.server_entry,
            server_cwd: base.server_cwd,
            crunch_sh_bin: base.crunch_sh_bin,
            kernel_bin: base.kernel_bin,
            data_dir: tmp.clone(),
            host: "127.0.0.1".to_string(),
            port,
        };

        // Ensure mock provider & no external fetches during test.
        std::env::set_var("CRUNCH_PROVIDER", "mock");
        std::env::set_var("CRUNCH_KERNEL_FETCH", "off");
        std::env::set_var("CRUNCH_UPDATE_CHECK", "off");

        let sup = SidecarSupervisor::start(paths, |_| {}).expect("start sidecar supervisor");
        let state = sup.wait_until_ready(Duration::from_secs(15));
        match state {
            ServerState::Ready { url, pid, .. } => {
                assert_eq!(url, format!("http://127.0.0.1:{port}"));
                assert!(pid > 0);
            }
            other => {
                sup.shutdown_graceful(Duration::from_secs(2));
                let _ = fs::remove_dir_all(&tmp);
                panic!("expected ServerState::Ready, got {other:?}");
            }
        }

        // Server lock file should exist while running.
        assert!(tmp.join("server.lock").is_file());

        // Graceful quit via stdin should stop every process inside the Job Object and remove server.lock.
        sup.shutdown_graceful(Duration::from_secs(5));
        assert!(
            sup.active_job_pids().is_empty(),
            "expected 0 surviving processes in AppJob after shutdown"
        );
        assert!(
            !tmp.join("server.lock").exists(),
            "expected server.lock to be removed on graceful shutdown"
        );
        assert!(tmp.join("logs").join("desktop-server.log").is_file());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn stop_running_from_lock_stops_supervised_server_gracefully_without_process_scan() {
        let base = RuntimePaths::resolve(None).expect("resolve dev paths");
        let port = pick_free_port();
        let scratch = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let tmp = scratch.join(format!(
            "crunch-desktop-stop-lock-{}-{}",
            std::process::id(),
            port
        ));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).expect("mkdir tmp");

        let paths = RuntimePaths {
            node_bin: base.node_bin,
            server_entry: base.server_entry,
            server_cwd: base.server_cwd,
            crunch_sh_bin: base.crunch_sh_bin,
            kernel_bin: base.kernel_bin,
            data_dir: tmp.clone(),
            host: "127.0.0.1".to_string(),
            port,
        };

        std::env::set_var("CRUNCH_PROVIDER", "mock");
        std::env::set_var("CRUNCH_KERNEL_FETCH", "off");
        std::env::set_var("CRUNCH_UPDATE_CHECK", "off");

        let sup = SidecarSupervisor::start(paths, |_| {}).expect("start supervisor");
        let state = sup.wait_until_ready(Duration::from_secs(15));
        let server_pid = match state {
            ServerState::Ready { pid, .. } => pid,
            other => {
                sup.shutdown_graceful(Duration::from_secs(2));
                let _ = fs::remove_dir_all(&tmp);
                panic!("expected Ready, got {other:?}");
            }
        };
        assert!(tmp.join("server.lock").is_file());
        assert!(pid_is_alive(server_pid));

        let rep = stop_running_from_lock(&tmp, Duration::from_secs(6));
        assert!(rep.found);
        assert_eq!(rep.pid, Some(server_pid));
        assert!(rep.stopped_gracefully && !rep.forced);
        assert!(!pid_is_alive(server_pid));
        assert!(!tmp.join("server.lock").exists());

        sup.shutdown_graceful(Duration::from_secs(2));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn supervisor_emits_exited_event_with_stderr_summary_on_early_crash() {
        let base = RuntimePaths::resolve(None).expect("resolve dev paths");
        let port = pick_free_port();
        let scratch = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let tmp = scratch.join(format!(
            "crunch-desktop-crash-test-{}-{}",
            std::process::id(),
            port
        ));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).expect("mkdir tmp");

        let crash_script = tmp.join("crash-entry.mjs");
        fs::write(
            &crash_script,
            "console.error('Error: EISDIR simulated crash');\nconsole.error('Node.js simulated');\nprocess.exit(42);\n",
        )
        .expect("write crash script");

        let paths = RuntimePaths {
            node_bin: base.node_bin,
            server_entry: crash_script,
            server_cwd: tmp.clone(),
            crunch_sh_bin: None,
            kernel_bin: None,
            data_dir: tmp.clone(),
            host: "127.0.0.1".to_string(),
            port,
        };

        let received: Arc<Mutex<Vec<SupervisorEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let rec_c = received.clone();
        let sup = SidecarSupervisor::start(paths, move |ev| {
            if let Ok(mut list) = rec_c.lock() {
                list.push(ev);
            }
        })
        .expect("start crashing sidecar");

        let state = sup.wait_until_ready(Duration::from_secs(10));
        match state {
            ServerState::Exited {
                code,
                stderr_summary,
                log_file,
            } => {
                assert_eq!(code, 42);
                assert!(
                    stderr_summary.contains("EISDIR simulated crash"),
                    "unexpected stderr summary: {stderr_summary}"
                );
                assert!(log_file.ends_with("desktop-server.log"));
                assert!(Path::new(&log_file).is_file());
            }
            other => {
                sup.shutdown_graceful(Duration::from_secs(1));
                let _ = fs::remove_dir_all(&tmp);
                panic!("expected ServerState::Exited, got {other:?}");
            }
        }

        // Wait briefly for the callback thread to finish pushing the Exited event.
        let mut saw_cb = false;
        for _ in 0..40 {
            if received
                .lock()
                .map(|v| {
                    v.iter().any(|ev| {
                        matches!(
                            ev,
                            SupervisorEvent::Exited { code: 42, stderr_summary, .. }
                                if stderr_summary.contains("EISDIR simulated crash")
                        )
                    })
                })
                .unwrap_or(false)
            {
                saw_cb = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(saw_cb, "expected SupervisorEvent::Exited callback");

        sup.shutdown_graceful(Duration::from_secs(1));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn sha256_matches_nist_vectors_and_files() {
        let mut h_empty = Sha256::new();
        h_empty.update(b"");
        assert_eq!(
            h_empty.finalize_hex(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );

        let mut h_abc = Sha256::new();
        h_abc.update(b"abc");
        assert_eq!(
            h_abc.finalize_hex(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        let scratch = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let tmp = scratch.join(format!("crunch-desktop-sha-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).expect("mkdir tmp");
        let f = tmp.join("sample.bin");
        fs::write(&f, b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")
            .expect("write sample");
        assert_eq!(
            sha256_file_hex(&f).expect("sha256_file_hex"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn validate_update_installer_accepts_valid_and_rejects_traversal_and_mismatch() {
        let scratch = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let tmp = scratch.join(format!("crunch-desktop-val-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let updates = tmp.join("updates");
        fs::create_dir_all(&updates).expect("mkdir updates");

        let ok_exe = updates.join("CrunchCode-0.4.0-setup.exe");
        fs::write(&ok_exe, b"fake-nsis-payload").expect("write ok exe");
        let expected = sha256_file_hex(&ok_exe).expect("hash ok exe");

        // Valid file inside DATA_DIR/updates with matching SHA-256 succeeds and strips \\?\
        let verified = validate_update_installer(&tmp, &ok_exe, &expected)
            .expect("valid installer should pass");
        assert!(!verified.to_string_lossy().starts_with(r"\\?\"));

        // Mismatched SHA-256 fails
        let bad_hash = "0".repeat(64);
        assert!(validate_update_installer(&tmp, &ok_exe, &bad_hash).is_err());

        // Path outside DATA_DIR/updates (path traversal) fails even with matching SHA-256
        let outside = tmp.join("outside.exe");
        fs::write(&outside, b"fake-nsis-payload").expect("write outside exe");
        assert!(validate_update_installer(&tmp, &outside, &expected).is_err());

        let _ = fs::remove_dir_all(&tmp);
    }
}
