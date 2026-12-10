#![cfg(unix)]

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::{
    AbortHandle, ExternalResult, ProcessSignal, SessionPipeReader, SessionStdin, SessionWaiter,
};

const ORPHAN_DRAIN_MS: u64 = 150;
const KILL_GRACE_MS: u64 = 200;

pub fn resolve_executable(
    cmd_name: &OsStr,
    cwd: &Path,
    env: &HashMap<OsString, OsString>,
) -> Result<PathBuf, String> {
    let raw = cmd_name.to_string_lossy();
    if raw.contains('/') {
        let p = PathBuf::from(cmd_name);
        let cand = if p.is_absolute() { p } else { cwd.join(p) };
        if cand.is_file() {
            return Ok(cand);
        }
        return Err(format!("{}: command not found", raw));
    }
    let path_var = env.get(OsStr::new("PATH")).map(|v| v.as_os_str());
    which::which_in(cmd_name, path_var, cwd)
        .map_err(|e| format!("{}: command not found ({})", raw, e))
}

fn kill_process_group(pgid: i32) {
    if pgid <= 0 {
        return;
    }
    unsafe {
        libc::kill(-pgid, libc::SIGTERM);
    }
    thread::sleep(Duration::from_millis(KILL_GRACE_MS));
    unsafe {
        libc::kill(-pgid, libc::SIGKILL);
    }
}

pub fn run_external<R: Read + Send + 'static>(
    program: &Path,
    args: &[OsString],
    cwd: &Path,
    env: &HashMap<OsString, OsString>,
    stdin_reader: Option<R>,
    deadline: Option<Instant>,
    abort: &AbortHandle,
) -> Result<ExternalResult, String> {
    run_external_streaming(
        program,
        args,
        cwd,
        env,
        stdin_reader,
        deadline,
        abort,
        |_| {},
        |_| {},
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_external_streaming<R, FOut, FErr>(
    program: &Path,
    args: &[OsString],
    cwd: &Path,
    env: &HashMap<OsString, OsString>,
    stdin_reader: Option<R>,
    deadline: Option<Instant>,
    abort: &AbortHandle,
    mut on_stdout: FOut,
    mut on_stderr: FErr,
) -> Result<ExternalResult, String>
where
    R: Read + Send + 'static,
    FOut: FnMut(&[u8]) + Send + 'static,
    FErr: FnMut(&[u8]) + Send + 'static,
{
    if abort.is_aborted() || deadline.is_some_and(|dl| Instant::now() >= dl) {
        return Ok(ExternalResult {
            stdout: Vec::new(),
            stderr: Vec::new(),
            exit_code: 124,
            reaped_helpers: 0,
            timed_out: true,
        });
    }

    let mut cmd = Command::new(program);
    cmd.args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(env)
        .stdin(if stdin_reader.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    unsafe {
        cmd.pre_exec(|| {
            if libc::setpgid(0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("spawn('{}') failed: {e}", program.display()))?;
    let pgid = child.id() as i32;

    let eof_state = Arc::new((Mutex::new((false, false)), Condvar::new()));
    let stdout_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
    let stderr_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
    let mut stdout_pipe = child.stdout.take().expect("stdout");
    let mut stderr_pipe = child.stderr.take().expect("stderr");
    let stdin_pipe = child.stdin.take();

    let eof_out = eof_state.clone();
    let out_sink = stdout_buf.clone();
    let stdout_thread = thread::spawn(move || {
        let mut chunk = [0u8; 16 * 1024];
        loop {
            match stdout_pipe.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let slice = &chunk[..n];
                    on_stdout(slice);
                    if let Ok(mut buf) = out_sink.lock() {
                        buf.extend_from_slice(slice);
                    }
                }
            }
        }
        let (lock, cvar) = &*eof_out;
        if let Ok(mut g) = lock.lock() {
            g.0 = true;
            cvar.notify_all();
        }
    });

    let eof_err = eof_state.clone();
    let err_sink = stderr_buf.clone();
    let stderr_thread = thread::spawn(move || {
        let mut chunk = [0u8; 16 * 1024];
        loop {
            match stderr_pipe.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let slice = &chunk[..n];
                    on_stderr(slice);
                    if let Ok(mut buf) = err_sink.lock() {
                        buf.extend_from_slice(slice);
                    }
                }
            }
        }
        let (lock, cvar) = &*eof_err;
        if let Ok(mut g) = lock.lock() {
            g.1 = true;
            cvar.notify_all();
        }
    });

    let stdin_thread = match (stdin_reader, stdin_pipe) {
        (Some(mut reader), Some(mut writer)) => Some(thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if writer.write_all(&buf[..n]).is_err() {
                            break;
                        }
                    }
                }
            }
            drop(writer);
        })),
        _ => None,
    };

    let wait_pipes = |ms: u64| -> bool {
        let (lock, cvar) = &*eof_state;
        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        let drain_deadline = Instant::now() + Duration::from_millis(ms);
        while !(guard.0 && guard.1) {
            let now = Instant::now();
            if now >= drain_deadline {
                break;
            }
            let (new_guard, wait_res) = cvar
                .wait_timeout(guard, drain_deadline.duration_since(now))
                .unwrap_or_else(|e| e.into_inner());
            guard = new_guard;
            if wait_res.timed_out() {
                break;
            }
        }
        guard.0 && guard.1
    };

    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if abort.is_aborted() || deadline.is_some_and(|dl| Instant::now() >= dl) {
                    timed_out = true;
                    break None;
                }
                thread::sleep(Duration::from_millis(5));
            }
            Err(_) => break None,
        }
    };

    let mut reaped_helpers = 0usize;
    let pipes_closed;
    let exit_code = if timed_out {
        kill_process_group(pgid);
        let _ = child.wait();
        pipes_closed = wait_pipes(ORPHAN_DRAIN_MS);
        124
    } else {
        let code = status
            .map(|st| {
                st.code()
                    .unwrap_or_else(|| 128 + st.signal().unwrap_or(1))
            })
            .unwrap_or(1);

        let closed_before_kill = wait_pipes(ORPHAN_DRAIN_MS);
        if !closed_before_kill {
            reaped_helpers = 1;
            kill_process_group(pgid);
            pipes_closed = wait_pipes(ORPHAN_DRAIN_MS);
        } else {
            pipes_closed = true;
            // Reap any lingering group members quietly.
            unsafe {
                if libc::kill(-pgid, 0) == 0 {
                    reaped_helpers = 1;
                    libc::kill(-pgid, libc::SIGTERM);
                }
            }
        }
        code
    };

    if pipes_closed {
        let _ = stdout_thread.join();
        let _ = stderr_thread.join();
    }
    let stdout = stdout_buf
        .lock()
        .map(|mut b| std::mem::take(&mut *b))
        .unwrap_or_default();
    let stderr = stderr_buf
        .lock()
        .map(|mut b| std::mem::take(&mut *b))
        .unwrap_or_default();
    drop(stdin_thread);

    Ok(ExternalResult {
        stdout,
        stderr,
        exit_code,
        reaped_helpers,
        timed_out,
    })
}

pub fn run_wrap_passthrough(program: &OsStr, args: &[OsString]) -> Result<i32, String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    unsafe {
        cmd.pre_exec(|| {
            if libc::setpgid(0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("spawn('{}') failed: {e}", program.to_string_lossy()))?;
    let pgid = child.id() as i32;
    let status = child.wait().map_err(|e| format!("wait failed: {e}"))?;
    kill_process_group(pgid);
    Ok(status
        .code()
        .unwrap_or_else(|| 128 + status.signal().unwrap_or(1)))
}

pub struct UnixSessionProcess {
    pub pid: u32,
    pgid: i32,
    child: Option<std::process::Child>,
}

impl UnixSessionProcess {
    pub fn spawn(
        program: &Path,
        args: &[OsString],
        cwd: &Path,
        env: &HashMap<OsString, OsString>,
    ) -> Result<Self, String> {
        let mut cmd = Command::new(program);
        cmd.args(args)
            .current_dir(cwd)
            .env_clear()
            .envs(env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        unsafe {
            cmd.pre_exec(|| {
                if libc::setpgid(0, 0) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let child = cmd
            .spawn()
            .map_err(|e| format!("spawn('{}') failed: {e}", program.display()))?;
        let pid = child.id();
        Ok(Self {
            pid,
            pgid: pid as i32,
            child: Some(child),
        })
    }

    pub fn spawn_sh_raw(
        raw: &str,
        cwd: &Path,
        env: &HashMap<OsString, OsString>,
    ) -> Result<Self, String> {
        Self::spawn(
            Path::new("/bin/sh"),
            &[OsString::from("-c"), OsString::from(raw)],
            cwd,
            env,
        )
    }

    pub fn take_io(
        &mut self,
    ) -> Option<(SessionStdin, SessionPipeReader, SessionPipeReader, SessionWaiter)> {
        let mut child = self.child.take()?;
        let stdin = SessionStdin {
            file: child.stdin.take()?,
        };
        let stdout = SessionPipeReader {
            reader: Box::new(child.stdout.take()?),
        };
        let stderr = SessionPipeReader {
            reader: Box::new(child.stderr.take()?),
        };
        let waiter = SessionWaiter { child };
        Some((stdin, stdout, stderr, waiter))
    }

    pub fn send_signal(&self, sig: ProcessSignal) -> Result<String, String> {
        let (signum, label) = match sig {
            ProcessSignal::SigInt => (libc::SIGINT, "SIGINT"),
            ProcessSignal::SigTerm => (libc::SIGTERM, "SIGTERM"),
            ProcessSignal::SigKill => (libc::SIGKILL, "SIGKILL"),
        };
        if self.pgid > 0 {
            let rc = unsafe { libc::kill(-self.pgid, signum) };
            if rc == 0 {
                return Ok(format!("sent {label} to process group {}", self.pgid));
            }
        }
        let rc = unsafe { libc::kill(self.pid as i32, signum) };
        if rc == 0 {
            return Ok(format!("sent {label} to pid {}", self.pid));
        }
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() == Some(libc::ESRCH) {
            return Ok(format!("process {} already exited", self.pid));
        }
        Err(format!("failed to send {label} to pid {}: {err}", self.pid))
    }

    pub fn terminate(&self) {
        kill_process_group(self.pgid);
    }
}

/// Application-wide process-group tracker (Unix equivalent of `WinAppJob`).
pub struct UnixAppJob {
    pgids: Mutex<Vec<i32>>,
}

impl UnixAppJob {
    pub fn new() -> Result<Self, String> {
        Ok(Self {
            pgids: Mutex::new(Vec::new()),
        })
    }

    pub fn spawn_piped(
        &self,
        program: &Path,
        args: &[OsString],
        cwd: &Path,
        env: &HashMap<OsString, OsString>,
    ) -> Result<
        (
            u32,
            SessionStdin,
            SessionPipeReader,
            SessionPipeReader,
            SessionWaiter,
        ),
        String,
    > {
        let mut proc = UnixSessionProcess::spawn(program, args, cwd, env)?;
        let pid = proc.pid;
        if let Ok(mut g) = self.pgids.lock() {
            g.push(pid as i32);
        }
        let (stdin, stdout, stderr, waiter) = proc
            .take_io()
            .ok_or_else(|| "failed to acquire child stdio pipes".to_string())?;
        Ok((pid, stdin, stdout, stderr, waiter))
    }

    pub fn active_pids(&self) -> Vec<u32> {
        let Ok(g) = self.pgids.lock() else {
            return Vec::new();
        };
        g.iter()
            .copied()
            .filter(|&pgid| unsafe { libc::kill(pgid, 0) == 0 })
            .map(|p| p as u32)
            .collect()
    }

    pub fn terminate_all(&self) {
        let list: Vec<i32> = self
            .pgids
            .lock()
            .map(|mut g| std::mem::take(&mut *g))
            .unwrap_or_default();
        for pgid in list {
            kill_process_group(pgid);
        }
    }
}

impl Drop for UnixAppJob {
    fn drop(&mut self) {
        self.terminate_all();
    }
}
