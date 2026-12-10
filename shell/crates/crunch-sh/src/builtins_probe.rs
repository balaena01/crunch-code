use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::atomic::Ordering;
use std::thread;
use std::time::{Duration, Instant};

use deno_task_shell::{ExecuteResult, ShellCommand, ShellCommandContext};
use futures::future::LocalBoxFuture;
use futures::FutureExt;

use crate::builtins::{arg_strings, write_pipes_async, ExecCtx};

const DEFAULT_TIMEOUT_MS: u64 = 3_000;
const MAX_TIMEOUT_MS: u64 = 30_000;
const MAX_WAIT_MS: u64 = 60_000;
const DEFAULT_INTERVAL_MS: u64 = 150;
const MAX_INTERVAL_MS: u64 = 5_000;
const DEFAULT_MAX_BODY_BYTES: usize = 512;
const MAX_BODY_BYTES: usize = 8_192;
const MAX_HEADER_BYTES: usize = 16 * 1024;

pub const PROBE_HELP: &str = "\
Usage: probe [options] <url|host:port|port>

Lightweight localhost-only HTTP/1.1 (GET/HEAD) and TCP reachability probe.
Only loopback targets (127.0.0.1, localhost, [::1]) are permitted.
HTTP redirects are never followed (Location header is printed instead).

Options:
  -X, --method <GET|HEAD>  HTTP method (default: GET)
      --tcp                TCP connect check only (skip HTTP request)
      --timeout <ms>       Per-attempt connect/read timeout in ms (default: 3000, max: 30000)
      --wait <ms>          Poll until reachable or deadline in ms (default: 0, max: 60000)
      --interval <ms>      Poll interval in ms when --wait is set (default: 150, max: 5000)
      --max-body <bytes>   Max HTTP body excerpt bytes (default: 512, max: 8192)
  -h, --help               Show this help
";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProbeMode {
    HttpGet,
    HttpHead,
    Tcp,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LoopbackHost {
    Localhost,
    Ip(IpAddr),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ProbeTarget {
    pub host: LoopbackHost,
    pub host_header: String,
    pub port: u16,
    pub path: String,
    pub mode: ProbeMode,
    pub display_url: String,
}

fn validate_loopback_host(host: &str) -> Result<LoopbackHost, String> {
    if host.is_empty() {
        return Err("probe: empty host (loopback only)".to_string());
    }
    if host.contains('@') || host.contains('\\') || host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("probe: refused target '{host}' (loopback only)"));
    }
    if host.eq_ignore_ascii_case("localhost") {
        return Ok(LoopbackHost::Localhost);
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if ip.is_loopback() {
            return Ok(LoopbackHost::Ip(ip));
        }
        return Err(format!(
            "probe: refused non-loopback address '{host}' (only 127.0.0.1, localhost, ::1 are allowed)"
        ));
    }
    Err(format!(
        "probe: refused non-loopback host '{host}' (only 127.0.0.1, localhost, ::1 are allowed)"
    ))
}

fn parse_port(raw: &str) -> Result<u16, String> {
    let p: u16 = raw
        .parse()
        .map_err(|_| format!("probe: invalid port '{raw}'"))?;
    if p == 0 {
        return Err("probe: port 0 is not allowed".to_string());
    }
    Ok(p)
}

fn split_authority_host_port(authority: &str, default_port: Option<u16>) -> Result<(String, u16), String> {
    if authority.is_empty() {
        return Err("probe: missing host in target".to_string());
    }
    if authority.contains('@') {
        return Err("probe: refused target containing userinfo '@' (loopback only)".to_string());
    }
    if authority.contains('\\') || authority.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("probe: invalid characters in target authority".to_string());
    }

    if let Some(rest) = authority.strip_prefix('[') {
        let Some(end) = rest.find(']') else {
            return Err(format!("probe: malformed IPv6 bracket in '{authority}'"));
        };
        let host = &rest[..end];
        let tail = &rest[end + 1..];
        let port = if tail.is_empty() {
            default_port.ok_or_else(|| format!("probe: missing port in '{authority}'"))?
        } else if let Some(p_str) = tail.strip_prefix(':') {
            parse_port(p_str)?
        } else {
            return Err(format!("probe: malformed host:port '{authority}'"));
        };
        return Ok((host.to_string(), port));
    }

    // Bare `::1` without brackets (only valid when no port suffix is attached)
    if authority == "::1" {
        let port = default_port.ok_or_else(|| "probe: missing port for ::1 (use [::1]:<port>)".to_string())?;
        return Ok(("::1".to_string(), port));
    }

    let colon_count = authority.bytes().filter(|&b| b == b':').count();
    if colon_count == 0 {
        let port = default_port.ok_or_else(|| format!("probe: missing port in '{authority}'"))?;
        return Ok((authority.to_string(), port));
    }
    if colon_count == 1 {
        let (h, p_str) = authority.split_once(':').unwrap();
        let port = parse_port(p_str)?;
        return Ok((h.to_string(), port));
    }
    Err(format!(
        "probe: ambiguous IPv6 address '{authority}' (wrap IPv6 host in brackets, e.g. [::1]:8080)"
    ))
}

pub(crate) fn parse_loopback_target(raw: &str, method: ProbeMode) -> Result<ProbeTarget, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("probe: missing target (try `probe --help`)".to_string());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("probe: target must not contain whitespace or control characters".to_string());
    }

    // Allow bare port shorthand like `probe 3943` -> `127.0.0.1:3943`
    if trimmed.bytes().all(|b| b.is_ascii_digit()) {
        let port = parse_port(trimmed)?;
        let display_url = if method == ProbeMode::Tcp {
            format!("tcp://127.0.0.1:{port}")
        } else {
            format!("http://127.0.0.1:{port}/")
        };
        return Ok(ProbeTarget {
            host: LoopbackHost::Ip(IpAddr::V4(Ipv4Addr::LOCALHOST)),
            host_header: format!("127.0.0.1:{port}"),
            port,
            path: "/".to_string(),
            mode: method,
            display_url,
        });
    }

    let (mode, rest, default_port) = if let Some((scheme, after)) = trimmed.split_once("://") {
        let scheme_low = scheme.to_ascii_lowercase();
        match scheme_low.as_str() {
            "http" => (method, after, Some(80u16)),
            "tcp" => (ProbeMode::Tcp, after, None),
            "https" => {
                return Err(
                    "probe: https is not supported (localhost HTTP/1.1 and TCP only)".to_string(),
                );
            }
            _ => {
                return Err(format!(
                    "probe: unsupported scheme '{scheme}' (only http:// and tcp:// on loopback are allowed)"
                ));
            }
        }
    } else {
        (method, trimmed, None)
    };

    // Strip any fragment `#...`, then split authority vs path/query.
    let before_frag = rest.split_once('#').map(|(a, _)| a).unwrap_or(rest);
    let split_idx = before_frag.find(['/', '?']).unwrap_or(before_frag.len());
    let authority = &before_frag[..split_idx];
    let path_part = &before_frag[split_idx..];

    let (host_str, port) = split_authority_host_port(authority, default_port)?;
    let host = validate_loopback_host(&host_str)?;

    let path = if path_part.is_empty() {
        "/".to_string()
    } else if path_part.starts_with('?') {
        format!("/{path_part}")
    } else {
        path_part.to_string()
    };

    let host_disp = match host {
        LoopbackHost::Localhost => "localhost".to_string(),
        LoopbackHost::Ip(IpAddr::V4(v4)) => v4.to_string(),
        LoopbackHost::Ip(IpAddr::V6(v6)) => format!("[{v6}]"),
    };
    let host_header = if port == 80 && mode != ProbeMode::Tcp {
        host_disp.clone()
    } else {
        format!("{host_disp}:{port}")
    };
    let display_url = if mode == ProbeMode::Tcp {
        format!("tcp://{host_disp}:{port}")
    } else {
        format!("http://{host_disp}:{port}{path}")
    };

    Ok(ProbeTarget {
        host,
        host_header,
        port,
        path,
        mode,
        display_url,
    })
}

fn resolve_loopback_addrs(target: &ProbeTarget) -> Vec<SocketAddr> {
    match target.host {
        LoopbackHost::Ip(ip) => vec![SocketAddr::new(ip, target.port)],
        LoopbackHost::Localhost => {
            let mut addrs: Vec<SocketAddr> = ("localhost", target.port)
                .to_socket_addrs()
                .ok()
                .map(|it| it.filter(|a| a.ip().is_loopback()).collect())
                .unwrap_or_default();
            let v4 = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), target.port);
            let v6 = SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), target.port);
            if !addrs.contains(&v4) {
                addrs.push(v4);
            }
            if !addrs.contains(&v6) {
                addrs.push(v6);
            }
            addrs
        }
    }
}

fn connect_loopback(target: &ProbeTarget, timeout: Duration) -> Result<(TcpStream, SocketAddr), String> {
    let addrs = resolve_loopback_addrs(target);
    let mut last_err = String::from("connection failed");
    for addr in addrs {
        if !addr.ip().is_loopback() {
            continue;
        }
        match TcpStream::connect_timeout(&addr, timeout) {
            Ok(stream) => {
                let _ = stream.set_read_timeout(Some(timeout));
                let _ = stream.set_write_timeout(Some(timeout));
                return Ok((stream, addr));
            }
            Err(e) => {
                last_err = e.to_string();
            }
        }
    }
    Err(last_err)
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4)
}

fn decode_chunked_excerpt(raw: &[u8], limit: usize) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < raw.len() && out.len() < limit {
        let crlf = raw[i..].windows(2).position(|w| w == b"\r\n")?;
        let size_line = std::str::from_utf8(&raw[i..i + crlf]).ok()?;
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(hex_part, 16).ok()?;
        i += crlf + 2;
        if chunk_len == 0 {
            break;
        }
        let avail = raw.len().saturating_sub(i);
        let take = chunk_len.min(avail).min(limit - out.len());
        out.extend_from_slice(&raw[i..i + take]);
        if avail < chunk_len {
            break;
        }
        i += chunk_len;
        if i + 2 <= raw.len() && &raw[i..i + 2] == b"\r\n" {
            i += 2;
        } else {
            break;
        }
    }
    Some(out)
}

fn sanitize_excerpt(bytes: &[u8], max_bytes: usize) -> (String, bool) {
    let slice = &bytes[..bytes.len().min(max_bytes)];
    if slice.contains(&0) {
        return (format!("<binary {} bytes>", bytes.len()), bytes.len() > max_bytes);
    }
    let s = String::from_utf8_lossy(slice).into_owned();
    (s, bytes.len() > max_bytes)
}

fn probe_once(
    target: &ProbeTarget,
    timeout: Duration,
    max_body: usize,
) -> Result<String, String> {
    let start = Instant::now();
    let (mut stream, addr) = connect_loopback(target, timeout)?;

    if target.mode == ProbeMode::Tcp {
        let ms = start.elapsed().as_millis();
        return Ok(format!("TCP OK {addr} ({ms}ms)\n"));
    }

    let method = match target.mode {
        ProbeMode::HttpGet => "GET",
        ProbeMode::HttpHead => "HEAD",
        ProbeMode::Tcp => unreachable!(),
    };
    let req = format!(
        "{method} {} HTTP/1.1\r\nHost: {}\r\nUser-Agent: crunch-sh-probe/0.1\r\nAccept: */*\r\nConnection: close\r\n\r\n",
        target.path, target.host_header
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("write failed: {e}"))?;
    let _ = stream.flush();

    let max_read = MAX_HEADER_BYTES + max_body.saturating_add(512);
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut header_end: Option<usize> = None;
    let mut content_length: Option<usize> = None;

    while buf.len() < max_read {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if header_end.is_none() {
                    if let Some(end) = find_header_end(&buf) {
                        header_end = Some(end);
                        let hdr_str = String::from_utf8_lossy(&buf[..end]);
                        for line in hdr_str.lines().skip(1) {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    content_length = v.trim().parse::<usize>().ok();
                                }
                            }
                        }
                        if target.mode == ProbeMode::HttpHead {
                            break;
                        }
                    } else if buf.len() > MAX_HEADER_BYTES {
                        return Err("response headers exceeded 16 KB limit".to_string());
                    }
                }
                if let Some(end) = header_end {
                    let body_have = buf.len().saturating_sub(end);
                    if body_have >= max_body.saturating_add(256) {
                        break;
                    }
                    if let Some(cl) = content_length {
                        if body_have >= cl {
                            break;
                        }
                    }
                }
            }
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                if header_end.is_some() {
                    break;
                }
                return Err(format!("read timed out: {e}"));
            }
            Err(e) => {
                if header_end.is_some() {
                    break;
                }
                return Err(format!("read failed: {e}"));
            }
        }
    }

    let elapsed_ms = start.elapsed().as_millis();
    let Some(end) = header_end else {
        return Err("invalid HTTP response (missing header terminator)".to_string());
    };
    let header_text = String::from_utf8_lossy(&buf[..end]);
    let mut lines = header_text.lines();
    let status_line = lines.next().unwrap_or("").trim_end_matches('\r');
    let status_display = status_line
        .split_once(' ')
        .map(|(_, rest)| rest.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(status_line);

    let mut content_type: Option<String> = None;
    let mut location: Option<String> = None;
    let mut chunked = false;
    for line in lines {
        let l = line.trim_end_matches('\r');
        if let Some((k, v)) = l.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            if key.eq_ignore_ascii_case("content-type") {
                content_type = Some(val.to_string());
            } else if key.eq_ignore_ascii_case("location") {
                location = Some(val.to_string());
            } else if key.eq_ignore_ascii_case("transfer-encoding")
                && val.to_ascii_lowercase().contains("chunked")
            {
                chunked = true;
            }
        }
    }

    let mut out = String::new();
    out.push_str(&format!("HTTP {status_display} ({elapsed_ms}ms)\n"));
    out.push_str(&format!("url: {}\n", target.display_url));
    if let Some(ct) = content_type {
        out.push_str(&format!("content-type: {ct}\n"));
    }
    if let Some(loc) = location {
        out.push_str(&format!("location: {loc} (not followed)\n"));
    }

    if target.mode != ProbeMode::HttpHead && max_body > 0 {
        let raw_body = &buf[end..];
        let decoded_buf;
        let body_bytes: &[u8] = if chunked {
            match decode_chunked_excerpt(raw_body, max_body.saturating_add(1)) {
                Some(d) => {
                    decoded_buf = d;
                    &decoded_buf
                }
                None => raw_body,
            }
        } else {
            raw_body
        };
        if !body_bytes.is_empty() {
            let (excerpt, truncated) = sanitize_excerpt(body_bytes, max_body);
            let total_hint = content_length
                .map(|cl| format!("{cl} B"))
                .unwrap_or_else(|| format!("{} B", body_bytes.len()));
            out.push_str(&format!("body ({total_hint}):\n"));
            out.push_str(&excerpt);
            if !excerpt.ends_with('\n') {
                out.push('\n');
            }
            if truncated || content_length.is_some_and(|cl| cl > max_body) {
                out.push_str(&format!("... [body excerpt capped at {max_body} B]\n"));
            }
        }
    }

    Ok(out)
}

pub struct ProbeCommand {
    pub ctx: ExecCtx,
}

impl ShellCommand for ProbeCommand {
    fn execute(&self, context: ShellCommandContext) -> LocalBoxFuture<'static, ExecuteResult> {
        self.ctx.stats.used_builtin.store(true, Ordering::Relaxed);
        let ctx = self.ctx.clone();
        async move {
            let args = arg_strings(&context.args);
            let stdout = context.stdout;
            let stderr = context.stderr;

            let (code, out, err) = tokio::task::spawn_blocking(move || {
                let mut method = ProbeMode::HttpGet;
                let mut force_tcp = false;
                let mut timeout_ms = DEFAULT_TIMEOUT_MS;
                let mut wait_ms = 0u64;
                let mut interval_ms = DEFAULT_INTERVAL_MS;
                let mut max_body = DEFAULT_MAX_BODY_BYTES;
                let mut target_arg: Option<String> = None;

                let mut i = 0usize;
                let mut after_dd = false;
                while i < args.len() {
                    let a = args[i].as_str();
                    if !after_dd && a == "--" {
                        after_dd = true;
                        i += 1;
                        continue;
                    }
                    if !after_dd && (a == "-h" || a == "--help") {
                        return (0, PROBE_HELP.as_bytes().to_vec(), Vec::new());
                    }
                    if !after_dd && a == "--tcp" {
                        force_tcp = true;
                    } else if !after_dd && (a == "-X" || a == "--method") {
                        i += 1;
                        let Some(v) = args.get(i) else {
                            return (2, Vec::new(), b"probe: --method requires GET or HEAD\n".to_vec());
                        };
                        match v.to_ascii_uppercase().as_str() {
                            "GET" => method = ProbeMode::HttpGet,
                            "HEAD" => method = ProbeMode::HttpHead,
                            _ => {
                                return (
                                    2,
                                    Vec::new(),
                                    format!("probe: unsupported method '{v}' (only GET and HEAD are allowed)\n").into_bytes(),
                                );
                            }
                        }
                    } else if !after_dd && a.starts_with("--method=") {
                        let v = a.strip_prefix("--method=").unwrap_or("");
                        match v.to_ascii_uppercase().as_str() {
                            "GET" => method = ProbeMode::HttpGet,
                            "HEAD" => method = ProbeMode::HttpHead,
                            _ => {
                                return (
                                    2,
                                    Vec::new(),
                                    format!("probe: unsupported method '{v}' (only GET and HEAD are allowed)\n").into_bytes(),
                                );
                            }
                        }
                    } else if !after_dd && a == "--timeout" {
                        i += 1;
                        let Some(v) = args.get(i) else {
                            return (2, Vec::new(), b"probe: --timeout requires milliseconds\n".to_vec());
                        };
                        timeout_ms = v.parse().unwrap_or(DEFAULT_TIMEOUT_MS).clamp(100, MAX_TIMEOUT_MS);
                    } else if !after_dd && a.starts_with("--timeout=") {
                        if let Some(v) = a.strip_prefix("--timeout=") {
                            timeout_ms = v.parse().unwrap_or(DEFAULT_TIMEOUT_MS).clamp(100, MAX_TIMEOUT_MS);
                        }
                    } else if !after_dd && a == "--wait" {
                        i += 1;
                        let Some(v) = args.get(i) else {
                            return (2, Vec::new(), b"probe: --wait requires milliseconds\n".to_vec());
                        };
                        wait_ms = v.parse().unwrap_or(0).min(MAX_WAIT_MS);
                    } else if !after_dd && a.starts_with("--wait=") {
                        if let Some(v) = a.strip_prefix("--wait=") {
                            wait_ms = v.parse().unwrap_or(0).min(MAX_WAIT_MS);
                        }
                    } else if !after_dd && a == "--interval" {
                        i += 1;
                        let Some(v) = args.get(i) else {
                            return (2, Vec::new(), b"probe: --interval requires milliseconds\n".to_vec());
                        };
                        interval_ms = v.parse().unwrap_or(DEFAULT_INTERVAL_MS).clamp(25, MAX_INTERVAL_MS);
                    } else if !after_dd && a.starts_with("--interval=") {
                        if let Some(v) = a.strip_prefix("--interval=") {
                            interval_ms = v.parse().unwrap_or(DEFAULT_INTERVAL_MS).clamp(25, MAX_INTERVAL_MS);
                        }
                    } else if !after_dd && a == "--max-body" {
                        i += 1;
                        let Some(v) = args.get(i) else {
                            return (2, Vec::new(), b"probe: --max-body requires bytes\n".to_vec());
                        };
                        max_body = v.parse().unwrap_or(DEFAULT_MAX_BODY_BYTES).min(MAX_BODY_BYTES);
                    } else if !after_dd && a.starts_with("--max-body=") {
                        if let Some(v) = a.strip_prefix("--max-body=") {
                            max_body = v.parse().unwrap_or(DEFAULT_MAX_BODY_BYTES).min(MAX_BODY_BYTES);
                        }
                    } else if !after_dd && a.starts_with('-') {
                        return (
                            2,
                            Vec::new(),
                            format!("probe: unknown option '{a}' (try `probe --help`)\n").into_bytes(),
                        );
                    } else if target_arg.is_none() {
                        target_arg = Some(args[i].clone());
                    } else {
                        return (
                            2,
                            Vec::new(),
                            b"probe: expected a single target URL or host:port\n".to_vec(),
                        );
                    }
                    i += 1;
                }

                let Some(raw_target) = target_arg else {
                    return (
                        2,
                        Vec::new(),
                        b"probe: missing target (try `probe --help`)\n".to_vec(),
                    );
                };

                let effective_mode = if force_tcp { ProbeMode::Tcp } else { method };
                let target = match parse_loopback_target(&raw_target, effective_mode) {
                    Ok(t) => t,
                    Err(msg) => return (2, Vec::new(), format!("{msg}\n").into_bytes()),
                };

                let deadline = Instant::now() + Duration::from_millis(wait_ms);
                let per_attempt = Duration::from_millis(timeout_ms);
                let poll_step = Duration::from_millis(interval_ms);
                let mut attempts = 0u32;

                loop {
                    if ctx.abort.is_aborted() {
                        return (130, Vec::new(), b"probe: aborted\n".to_vec());
                    }
                    attempts += 1;
                    let attempt_timeout = if wait_ms > 0 {
                        let rem = deadline.saturating_duration_since(Instant::now());
                        if rem.is_zero() {
                            per_attempt.min(Duration::from_millis(200))
                        } else {
                            per_attempt.min(rem)
                        }
                    } else {
                        per_attempt
                    };

                    match probe_once(&target, attempt_timeout, max_body) {
                        Ok(text) => return (0, text.into_bytes(), Vec::new()),
                        Err(e) => {
                            let now = Instant::now();
                            if wait_ms == 0 || now >= deadline {
                                let suffix = if wait_ms > 0 {
                                    format!(" (after {attempts} attempts over {wait_ms}ms)")
                                } else {
                                    String::new()
                                };
                                return (
                                    1,
                                    Vec::new(),
                                    format!("probe: {} failed{suffix}: {e}\n", target.display_url)
                                        .into_bytes(),
                                );
                            }
                            let sleep_dur = poll_step.min(deadline.saturating_duration_since(now));
                            thread::sleep(sleep_dur);
                        }
                    }
                }
            })
            .await
            .unwrap_or((1, Vec::new(), b"probe: internal error\n".to_vec()));

            write_pipes_async(stdout, stderr, out, err).await;
            ExecuteResult::from_exit_code(code)
        }
        .boxed_local()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn accepts_only_loopback_targets() {
        let t1 = parse_loopback_target("http://127.0.0.1:3943/api/config", ProbeMode::HttpGet)
            .expect("127.0.0.1 allowed");
        assert_eq!(t1.port, 3943);
        assert_eq!(t1.path, "/api/config");

        let t2 = parse_loopback_target("http://localhost:3000", ProbeMode::HttpHead)
            .expect("localhost allowed");
        assert_eq!(t2.host, LoopbackHost::Localhost);
        assert_eq!(t2.port, 3000);
        assert_eq!(t2.path, "/");

        let t3 = parse_loopback_target("http://[::1]:8080/health?v=1", ProbeMode::HttpGet)
            .expect("[::1] allowed");
        assert_eq!(t3.host, LoopbackHost::Ip(IpAddr::V6(Ipv6Addr::LOCALHOST)));
        assert_eq!(t3.port, 8080);
        assert_eq!(t3.path, "/health?v=1");

        let t4 = parse_loopback_target("tcp://127.0.0.1:5432", ProbeMode::HttpGet)
            .expect("tcp loopback allowed");
        assert_eq!(t4.mode, ProbeMode::Tcp);
        assert_eq!(t4.port, 5432);

        let t5 = parse_loopback_target("3943", ProbeMode::HttpGet).expect("bare port allowed");
        assert_eq!(t5.port, 3943);
    }

    #[test]
    fn rejects_external_lan_linklocal_unspecified_and_spoofed_targets() {
        let bad = [
            "http://example.com/",
            "http://example.com:8080/health",
            "http://192.168.1.1:3000/",
            "http://10.0.0.1:80/",
            "http://172.16.0.1:8080/",
            "http://169.254.169.254/latest/meta-data/",
            "http://0.0.0.0:3943/",
            "http://[::]:3943/",
            "http://localhost@evil.com/", // secret-scan: allow
            "http://127.0.0.1@evil.com:80/", // secret-scan: allow
            "http://user:pass@127.0.0.1:3943/",
            "http://127.0.0.1.evil.com/",
            "http://localhost.evil.com:3000/",
            "http://localhost\\@evil.com/",
            "https://127.0.0.1:3943/",
            "file:///etc/passwd",
            "http://127.0.0.1:0/",
            "http://127.0.0.1:3943/a\r\nX-Inject: 1",
            "192.168.0.10:8080",
            "10.1.2.3:80",
        ];
        for url in bad {
            let res = parse_loopback_target(url, ProbeMode::HttpGet);
            assert!(res.is_err(), "expected rejection for {url}, got {res:?}");
        }
    }

    #[test]
    fn probe_http_get_head_and_redirect_not_followed() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            for _ in 0..3 {
                if let Ok((mut s, _)) = listener.accept() {
                    let mut req_buf = [0u8; 1024];
                    let n = s.read(&mut req_buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&req_buf[..n]);
                    let resp = if req.starts_with("HEAD ") {
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 5\r\nConnection: close\r\n\r\n"
                    } else if req.contains(" /redir ") {
                        "HTTP/1.1 302 Found\r\nLocation: http://example.com/escape\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    } else {
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}"
                    };
                    let _ = s.write_all(resp.as_bytes());
                    let _ = s.flush();
                }
            }
        });

        let get_target =
            parse_loopback_target(&format!("http://127.0.0.1:{port}/api"), ProbeMode::HttpGet)
                .unwrap();
        let out_get = probe_once(&get_target, Duration::from_secs(2), 512).unwrap();
        assert!(out_get.contains("HTTP 200 OK"), "{out_get}");
        assert!(out_get.contains("content-type: application/json"), "{out_get}");
        assert!(out_get.contains("{\"ok\":true}"), "{out_get}");

        let head_target =
            parse_loopback_target(&format!("http://127.0.0.1:{port}/api"), ProbeMode::HttpHead)
                .unwrap();
        let out_head = probe_once(&head_target, Duration::from_secs(2), 512).unwrap();
        assert!(out_head.contains("HTTP 200 OK"), "{out_head}");
        assert!(!out_head.contains("body ("), "{out_head}");

        let redir_target =
            parse_loopback_target(&format!("http://127.0.0.1:{port}/redir"), ProbeMode::HttpGet)
                .unwrap();
        let out_redir = probe_once(&redir_target, Duration::from_secs(2), 512).unwrap();
        assert!(out_redir.contains("HTTP 302 Found"), "{out_redir}");
        assert!(
            out_redir.contains("location: http://example.com/escape (not followed)"),
            "{out_redir}"
        );

        let _ = server.join();
    }
}
