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
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crunch_proc::{AppJob, SessionStdin};

use crate::paths::RuntimePaths;
use crate::protocol::{generate_boot_secret, parse_supervisor_line, redact_log_line, SupervisorEvent};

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
            let log_file_c = log_file.clone();
            let log_lock_c = log_lock.clone();
            let cb = callback.clone();
            thread::spawn(move || {
                let mut buf = [0u8; 4096];
                let mut line_acc = String::new();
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
                            handle_supervisor_event(&shared_c, &ev);
                            cb(ev);
                        } else if !trimmed.is_empty() {
                            append_log_line(&log_file_c, &log_lock_c, "OUT", trimmed);
                        }
                    }
                }
                let rem = line_acc.trim();
                if !rem.is_empty() {
                    if let Some(ev) = parse_supervisor_line(rem) {
                        handle_supervisor_event(&shared_c, &ev);
                        cb(ev);
                    } else {
                        append_log_line(&log_file_c, &log_lock_c, "OUT", rem);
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
                            append_log_line(&log_file_c, &log_lock_c, "ERR", trimmed);
                            record_stderr_tail(&tail_c, trimmed);
                        }
                    }
                }
                let rem = line_acc.trim();
                if !rem.is_empty() {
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

fn handle_supervisor_event(shared: &Arc<(Mutex<SharedState>, Condvar)>, ev: &SupervisorEvent) {
    let (lock, cvar) = &**shared;
    let Ok(mut st) = lock.lock() else {
        return;
    };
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
        | SupervisorEvent::Exited { .. } => {}
    }
    cvar.notify_all();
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
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(log_file) {
        let _ = writeln!(f, "[{tag}] {clean}");
    }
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
}
