use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

#[cfg(windows)]
pub mod runner_win;

#[cfg(unix)]
pub mod runner_unix;

/// Signals supported by `SessionProcess::send_signal`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProcessSignal {
    SigInt,
    SigTerm,
    SigKill,
}

/// Result returned by `run_external`.
#[derive(Debug, Clone)]
pub struct ExternalResult {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub exit_code: i32,
    pub reaped_helpers: usize,
    pub timed_out: bool,
}

/// Cross-platform abort handle that wakes blocked process waits immediately.
#[derive(Clone)]
pub struct AbortHandle {
    flag: Arc<AtomicBool>,
    #[cfg(windows)]
    event: Option<Arc<runner_win::OwnedHandle>>,
}

impl AbortHandle {
    pub fn new() -> Self {
        Self {
            flag: Arc::new(AtomicBool::new(false)),
            #[cfg(windows)]
            event: runner_win::create_manual_reset_event().ok().map(Arc::new),
        }
    }

    pub fn trigger(&self) {
        self.flag.store(true, Ordering::Release);
        #[cfg(windows)]
        if let Some(ref ev) = self.event {
            runner_win::signal_event(ev);
        }
    }

    pub fn is_aborted(&self) -> bool {
        self.flag.load(Ordering::Acquire)
    }

    pub fn flag(&self) -> &AtomicBool {
        &self.flag
    }

    #[cfg(windows)]
    pub fn win_event(&self) -> Option<&runner_win::OwnedHandle> {
        self.event.as_deref()
    }
}

impl Default for AbortHandle {
    fn default() -> Self {
        Self::new()
    }
}

static ENV_CACHE: OnceLock<HashMap<OsString, OsString>> = OnceLock::new();

/// Returns a cached snapshot of the current process environment.
pub fn cached_process_env() -> HashMap<OsString, OsString> {
    ENV_CACHE
        .get_or_init(|| std::env::vars_os().collect())
        .clone()
}

/// Resolves an external executable name using `PATH` (and `PATHEXT` on Windows) and `cwd`.
pub fn resolve_executable(
    cmd_name: &OsStr,
    cwd: &Path,
    env: &HashMap<OsString, OsString>,
) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        runner_win::resolve_executable(cmd_name, cwd, env)
    }
    #[cfg(unix)]
    {
        runner_unix::resolve_executable(cmd_name, cwd, env)
    }
}

/// Runs an external executable with isolated handles, process-tree containment,
/// and the 150 ms anti-hang orphan-pipe watchdog, forwarding stdout/stderr chunks
/// to optional streaming callbacks as they arrive so partial output is never lost on timeout.
#[allow(clippy::too_many_arguments)]
pub fn run_external_streaming<R, FOut, FErr>(
    program: &Path,
    args: &[OsString],
    cwd: &Path,
    env: &HashMap<OsString, OsString>,
    stdin_reader: Option<R>,
    deadline: Option<Instant>,
    abort: &AbortHandle,
    on_stdout: FOut,
    on_stderr: FErr,
) -> Result<ExternalResult, String>
where
    R: Read + Send + 'static,
    FOut: FnMut(&[u8]) + Send + 'static,
    FErr: FnMut(&[u8]) + Send + 'static,
{
    #[cfg(windows)]
    {
        runner_win::run_external_streaming(
            program,
            args,
            cwd,
            env,
            stdin_reader,
            deadline,
            abort.flag(),
            abort.win_event(),
            on_stdout,
            on_stderr,
        )
    }
    #[cfg(unix)]
    {
        runner_unix::run_external_streaming(
            program,
            args,
            cwd,
            env,
            stdin_reader,
            deadline,
            abort,
            on_stdout,
            on_stderr,
        )
    }
}

/// Runs an external executable with isolated handles, process-tree containment,
/// and the 150 ms anti-hang orphan-pipe watchdog.
#[allow(clippy::too_many_arguments)]
pub fn run_external<R: Read + Send + 'static>(
    program: &Path,
    args: &[OsString],
    cwd: &Path,
    env: &HashMap<OsString, OsString>,
    stdin_reader: Option<R>,
    deadline: Option<Instant>,
    abort: &AbortHandle,
) -> Result<ExternalResult, String> {
    #[cfg(windows)]
    {
        runner_win::run_external(
            program,
            args,
            cwd,
            env,
            stdin_reader,
            deadline,
            abort.flag(),
            abort.win_event(),
        )
    }
    #[cfg(unix)]
    {
        runner_unix::run_external(program, args, cwd, env, stdin_reader, deadline, abort)
    }
}

/// Cross-platform live session process with Job Object (Windows) or process group (Unix)
/// ownership and direct pipe I/O.
pub struct SessionProcess {
    pub pid: u32,
    #[cfg(windows)]
    inner: runner_win::WinSessionProcess,
    #[cfg(unix)]
    inner: runner_unix::UnixSessionProcess,
}

impl SessionProcess {
    pub fn spawn(
        program: &Path,
        args: &[OsString],
        cwd: &Path,
        env: &HashMap<OsString, OsString>,
    ) -> Result<Self, String> {
        #[cfg(windows)]
        {
            let inner = runner_win::WinSessionProcess::spawn(program, args, cwd, env)?;
            Ok(Self {
                pid: inner.pid,
                inner,
            })
        }
        #[cfg(unix)]
        {
            let inner = runner_unix::UnixSessionProcess::spawn(program, args, cwd, env)?;
            Ok(Self {
                pid: inner.pid,
                inner,
            })
        }
    }

    pub fn spawn_shell_raw(
        cmd: &str,
        cwd: &Path,
        env: &HashMap<OsString, OsString>,
    ) -> Result<Self, String> {
        #[cfg(windows)]
        {
            let inner = runner_win::WinSessionProcess::spawn_cmd_raw(cmd, cwd, env)?;
            Ok(Self {
                pid: inner.pid,
                inner,
            })
        }
        #[cfg(unix)]
        {
            let inner = runner_unix::UnixSessionProcess::spawn_sh_raw(cmd, cwd, env)?;
            Ok(Self {
                pid: inner.pid,
                inner,
            })
        }
    }

    pub fn take_io(
        &mut self,
    ) -> Option<(SessionStdin, SessionPipeReader, SessionPipeReader, SessionWaiter)> {
        self.inner.take_io()
    }

    pub fn send_signal(&self, sig: ProcessSignal) -> Result<String, String> {
        self.inner.send_signal(sig)
    }

    pub fn terminate(&self) {
        self.inner.terminate();
    }
}

pub struct SessionStdin {
    #[cfg(windows)]
    handle: runner_win::OwnedHandle,
    #[cfg(unix)]
    file: std::process::ChildStdin,
}

impl SessionStdin {
    pub fn write_all(&mut self, data: &[u8]) -> Result<(), String> {
        #[cfg(windows)]
        {
            runner_win::write_all_handle(&self.handle, data)
        }
        #[cfg(unix)]
        {
            use std::io::Write;
            self.file
                .write_all(data)
                .map_err(|e| format!("stdin write failed: {e}"))?;
            let _ = self.file.flush();
            Ok(())
        }
    }
}

pub struct SessionPipeReader {
    #[cfg(windows)]
    handle: runner_win::OwnedHandle,
    #[cfg(unix)]
    reader: Box<dyn Read + Send>,
}

impl SessionPipeReader {
    pub fn read_chunk(&mut self, buf: &mut [u8]) -> usize {
        #[cfg(windows)]
        {
            runner_win::read_pipe_chunk(&self.handle, buf)
        }
        #[cfg(unix)]
        {
            self.reader.read(buf).unwrap_or(0)
        }
    }
}

pub struct SessionWaiter {
    #[cfg(windows)]
    process: runner_win::OwnedHandle,
    #[cfg(unix)]
    child: std::process::Child,
}

impl SessionWaiter {
    #[allow(unused_mut)]
    pub fn wait_exit(mut self) -> i32 {
        #[cfg(windows)]
        {
            runner_win::wait_process_exit(&self.process)
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            match self.child.wait() {
                Ok(st) => st
                    .code()
                    .unwrap_or_else(|| 128 + st.signal().unwrap_or(1)),
                Err(_) => 1,
            }
        }
    }
}

#[cfg(windows)]
pub fn deliver_ctrl_break_to_pid(target_pid: u32) -> i32 {
    runner_win::deliver_ctrl_break_to_pid(target_pid)
}

/// Launches a child process inside a Job Object (Windows) or process group (Unix),
/// passing through stdio unchanged, and exits with the child's exit code while
/// guaranteeing all descendants terminate on exit or wrapper death.
pub fn run_wrap_passthrough(program: &OsStr, args: &[OsString]) -> Result<i32, String> {
    #[cfg(windows)]
    {
        runner_win::run_wrap_passthrough(program, args)
    }
    #[cfg(unix)]
    {
        runner_unix::run_wrap_passthrough(program, args)
    }
}

/// A supervised child process spawned inside an [`AppJob`].
pub struct SupervisedChild {
    pub pid: u32,
    pub stdin: SessionStdin,
    pub stdout: SessionPipeReader,
    pub stderr: SessionPipeReader,
    pub waiter: SessionWaiter,
}

/// Application-wide process-tree container used by the desktop shell to own
/// the Node sidecar and all of its descendant processes (CLIs, MCP servers, `crunch-sh`).
/// On Windows this is backed by a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
pub struct AppJob {
    #[cfg(windows)]
    inner: runner_win::WinAppJob,
    #[cfg(unix)]
    inner: runner_unix::UnixAppJob,
}

impl AppJob {
    pub fn new() -> Result<Self, String> {
        #[cfg(windows)]
        {
            Ok(Self {
                inner: runner_win::WinAppJob::new()?,
            })
        }
        #[cfg(unix)]
        {
            Ok(Self {
                inner: runner_unix::UnixAppJob::new()?,
            })
        }
    }

    pub fn spawn_piped(
        &self,
        program: &Path,
        args: &[OsString],
        cwd: &Path,
        env: &HashMap<OsString, OsString>,
    ) -> Result<SupervisedChild, String> {
        let (pid, stdin, stdout, stderr, waiter) =
            self.inner.spawn_piped(program, args, cwd, env)?;
        Ok(SupervisedChild {
            pid,
            stdin,
            stdout,
            stderr,
            waiter,
        })
    }

    pub fn active_pids(&self) -> Vec<u32> {
        self.inner.active_pids()
    }

    pub fn terminate_all(&self) {
        self.inner.terminate_all();
    }
}
