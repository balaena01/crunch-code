//! Supervisor control protocol (`CRUNCH_SUPERVISOR=desktop`) and boot-secret helpers.

use serde::Deserialize;

/// Structured control events emitted by `server/index.js` and `server/restart.js`
/// on stdout as single-line JSON with `"crunch": "supervisor"`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SupervisorEvent {
    Ready {
        host: String,
        port: u16,
        pid: u32,
        boot_id: String,
        url: String,
    },
    Restarted {
        pid: u32,
        boot_id: String,
    },
    Quitting {
        reason: String,
        pid: u32,
    },
    LockBusy {
        pid: Option<u32>,
        port: Option<u16>,
        data_dir: String,
    },
    Pong {
        pid: u32,
        boot_id: String,
    },
    /// Request from the supervised Node server to launch a SHA-256-verified desktop installer.
    InstallUpdate {
        version: String,
        path: String,
        sha256: String,
    },
    /// Synthetic supervisor event emitted when the supervised Node process exits unexpectedly.
    Exited {
        pid: u32,
        code: i32,
        stderr_summary: String,
        log_file: String,
    },
}

#[derive(Deserialize)]
struct RawEnvelope {
    crunch: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    host: Option<String>,
    port: Option<u16>,
    pid: Option<u32>,
    #[serde(rename = "bootId")]
    boot_id: Option<String>,
    url: Option<String>,
    reason: Option<String>,
    #[serde(rename = "dataDir")]
    data_dir: Option<String>,
    version: Option<String>,
    path: Option<String>,
    sha256: Option<String>,
}

/// Parses one stdout line from the Node server. Returns `None` for normal log lines.
pub fn parse_supervisor_line(line: &str) -> Option<SupervisorEvent> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') || !trimmed.contains("\"supervisor\"") {
        return None;
    }
    let env: RawEnvelope = serde_json::from_str(trimmed).ok()?;
    if env.crunch.as_deref() != Some("supervisor") {
        return None;
    }
    match env.kind.as_deref()? {
        "ready" => {
            let port = env.port?;
            let host = env.host.unwrap_or_else(|| "127.0.0.1".to_string());
            let pid = env.pid.unwrap_or(0);
            let boot_id = env.boot_id.unwrap_or_default();
            let url = env.url.unwrap_or_else(|| format!("http://{host}:{port}"));
            Some(SupervisorEvent::Ready {
                host,
                port,
                pid,
                boot_id,
                url,
            })
        }
        "restarted" => Some(SupervisorEvent::Restarted {
            pid: env.pid?,
            boot_id: env.boot_id.unwrap_or_default(),
        }),
        "quitting" => Some(SupervisorEvent::Quitting {
            reason: env.reason.unwrap_or_default(),
            pid: env.pid.unwrap_or(0),
        }),
        "lock_busy" => Some(SupervisorEvent::LockBusy {
            pid: env.pid,
            port: env.port,
            data_dir: env.data_dir.unwrap_or_default(),
        }),
        "pong" => Some(SupervisorEvent::Pong {
            pid: env.pid.unwrap_or(0),
            boot_id: env.boot_id.unwrap_or_default(),
        }),
        "install_update" => {
            let path = env.path?.trim().to_string();
            let sha256 = env.sha256?.trim().to_ascii_lowercase();
            if path.is_empty()
                || sha256.len() != 64
                || !sha256.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return None;
            }
            Some(SupervisorEvent::InstallUpdate {
                version: env.version.unwrap_or_default(),
                path,
                sha256,
            })
        }
        _ => None,
    }
}

/// Foundation for R7 (strong desktop page pass): generates a 32-byte random hex secret
/// kept strictly in memory (never written to disk, env, or logs).
pub fn generate_boot_secret() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("CSPRNG failed: {e}"))?;
    let mut out = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    Ok(out)
}

/// Redacts common bearer/token/key patterns before writing server output to the log file.
pub fn redact_log_line(line: &str) -> String {
    static SENSITIVE: std::sync::OnceLock<regex::RegexSet> = std::sync::OnceLock::new();
    let sensitive = SENSITIVE.get_or_init(|| {
        regex::RegexSet::new([
            r"(?i)bearer\s|sk-ant-|sk-proj-|ghp_|x-crunch-pass",
            r"\bsk-[A-Za-z0-9_-]{16,}",
            r"\b(?:xai-|github_pat_|glpat-|AIza)[A-Za-z0-9_-]{8,}",
            r"\b(?:AKIA|ASIA)[A-Z0-9]{16}",
            r"\b(?:npm_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{32,})",
            r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+",
            r"-----(?:BEGIN|END) (?:[A-Z0-9]+ )*PRIVATE KEY-----",
        ]).expect("valid log redaction patterns")
    });
    static ESCAPE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static FIELD: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static SAFE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let escape = ESCAPE.get_or_init(|| regex::Regex::new(r"\\+u00(0[9a-dA-D]|[2-7][0-9a-fA-F])").unwrap());
    let decoded = escape.replace_all(line, |caps: &regex::Captures<'_>| {
        (u8::from_str_radix(&caps[1], 16).unwrap() as char).to_string()
    });
    let field = FIELD.get_or_init(|| regex::Regex::new(
        r#"(?i)(?:authorization|cookie|secret|password(?:[_-]?hash)?|passwd|passphrase|passcode|db[_-]?pass|pwd|token|credential|jwt|(?:api|private|access|secret|signing|auth|master|encryption|service)[_-]?key)(?:\\*["'\x60])?(?:\s|\\+[nrt])*[:=]"#
    ).unwrap());
    // Only exempt complete scalar markers and simple schema declarations.
    let safe = SAFE.get_or_init(|| regex::Regex::new(
        r#"(?ix)^\s*(?:null|true|false|undefined|""|''|\{\s*"type"\s*:\s*"(?:string|integer|number|boolean)"\s*\}|["']?(?:\[(?:secret|redacted(?:_(?:password|token|secret|api_key|max_depth))?)\]|<secret_(?:env|password|api_key|token|cookie)_\d+>)["']?)\s*(?:$|[,}\]])"#
    ).unwrap());
    if sensitive.is_match(line) || sensitive.is_match(&decoded)
        || field.find_iter(&decoded).any(|m| !safe.is_match(&decoded[m.end()..])) {
        return "[redacted sensitive line]".to_string();
    }
    line.to_string()
}

// Each pipe has its own state. Never retain the contents of a multiline PEM.
pub fn filter_pem_line<'a>(line: &'a str, inside: &mut bool) -> &'a str {
    let marker = line.contains("PRIVATE KEY-----");
    let hide = *inside || (marker && line.contains("-----BEGIN "));
    *inside = hide && !(marker && line.contains("-----END "));
    if hide { "[redacted sensitive line]" } else { line }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_supervisor_events_and_ignores_plain_logs() {
        assert_eq!(parse_supervisor_line("  ◆ CRUNCH CODE"), None);
        assert_eq!(parse_supervisor_line("{\"type\":\"ready\"}"), None);

        let ready = parse_supervisor_line(
            r#"{"crunch":"supervisor","type":"ready","host":"127.0.0.1","port":3943,"pid":4242,"bootId":"abc123","url":"http://127.0.0.1:3943"}"#,
        );
        assert_eq!(
            ready,
            Some(SupervisorEvent::Ready {
                host: "127.0.0.1".to_string(),
                port: 3943,
                pid: 4242,
                boot_id: "abc123".to_string(),
                url: "http://127.0.0.1:3943".to_string(),
            })
        );

        let restarted = parse_supervisor_line(
            r#"{"crunch":"supervisor","type":"restarted","pid":9001,"bootId":"def456"}"#,
        );
        assert_eq!(
            restarted,
            Some(SupervisorEvent::Restarted {
                pid: 9001,
                boot_id: "def456".to_string(),
            })
        );

        let busy = parse_supervisor_line(
            r#"{"crunch":"supervisor","type":"lock_busy","pid":777,"port":3939,"dataDir":"C:/data"}"#,
        );
        assert_eq!(
            busy,
            Some(SupervisorEvent::LockBusy {
                pid: Some(777),
                port: Some(3939),
                data_dir: "C:/data".to_string(),
            })
        );

        let hash = "a".repeat(64);
        let install = parse_supervisor_line(&format!(
            r#"{{"crunch":"supervisor","type":"install_update","version":"0.4.0","path":"C:/data/updates/setup.exe","sha256":"{hash}"}}"#
        ));
        assert_eq!(
            install,
            Some(SupervisorEvent::InstallUpdate {
                version: "0.4.0".to_string(),
                path: "C:/data/updates/setup.exe".to_string(),
                sha256: hash,
            })
        );
        // Reject malformed SHA-256
        assert_eq!(
            parse_supervisor_line(
                r#"{"crunch":"supervisor","type":"install_update","version":"0.4.0","path":"C:/data/updates/setup.exe","sha256":"not-a-hash"}"#
            ),
            None
        );
    }

    #[test]
    fn generates_distinct_64_hex_boot_secrets() {
        let a = generate_boot_secret().expect("secret a");
        let b = generate_boot_secret().expect("secret b");
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn redacts_sensitive_log_lines() {
        for (prefix, length) in [
            ("sk-", 16), ("xai-", 32), ("AIza", 35), ("AKIA", 16), ("ASIA", 16),
            ("github_pat_", 40), ("glpat-", 20), ("npm_", 36), ("pypi-", 40),
        ] {
            assert_eq!(redact_log_line(&format!("{prefix}{}", "A".repeat(length))), "[redacted sensitive line]");
        }
        for line in ["eyJabc.abc.def", "Cookie: a", "Set-Cookie: b", "X-Api-Key: c",
            "X-Auth-Token: d", "Proxy-Authorization: e", "SECRET=x", "PASSWORD=x",
            "TOKEN=x", "API_KEY=x", concat!("-----BEGIN ", "RSA PRIVATE KEY-----")] {
            assert_eq!(redact_log_line(line), "[redacted sensitive line]");
        }
        assert_eq!(
            redact_log_line("Authorization: Bearer secret123"),
            "[redacted sensitive line]"
        );
        assert_eq!(redact_log_line("server listening on 3939"), "server listening on 3939");
        for name in ["password", "passwd", "pwd", "token", "secret", "apiKey", "api_key", "Cookie",
            "passphrase", "passcode", "dbPass", "master_key", "encryptionKey", "service_key", "passwordHash"] {
            let json = format!(r#"{{"{name}": "{}"}}"#, "a b");
            for line in [&json, &json.replace('"', "\\\"")] {
                assert_eq!(redact_log_line(line), "[redacted sensitive line]");
            }
            assert_eq!(redact_log_line(&format!("前 \x60{name}\x60: 12")), "[redacted sensitive line]");
        }
        for line in [r#"{"\u0070assword"\u003a 12}"#, "Cookie: [secret]; sid=x", "pwd=[secret]tail"] {
            assert_eq!(redact_log_line(line), "[redacted sensitive line]");
        }
        for space in [r"\u0009", r"\u000a", r"\u000b", r"\u000c", r"\u000d", r"\u000d\u000a"] {
            let line = format!(r#"前 {{"password"{space}:{space}12}}"#);
            assert_eq!(redact_log_line(&line), "[redacted sensitive line]");
        }
        for line in [r#"{"password": {"type": "string"}}"#, "pwd: [REDACTED_PASSWORD]",
            r#"{"token":"<SECRET_ENV_1>"}"#, "password: null", "password: false", "password: \"\""] {
            assert_eq!(redact_log_line(line), line);
        }
    }

    #[test]
    fn keeps_ordinary_package_terms() {
        for line in ["npm-run-all", "npm_package_version", "npm_config_registry", "pypi-publish"] {
            assert_eq!(redact_log_line(line), line);
        }
        for (prefix, length) in [("npm_", 29), ("pypi-", 31)] {
            let line = format!("{prefix}{}", "a".repeat(length));
            assert_eq!(redact_log_line(&line), line);
        }
    }

    #[test]
    fn hides_private_key_body_until_end_marker() {
        let mut inside = false;
        for line in [concat!("-----BEGIN ", "PRIVATE KEY-----"), "body", "-----END PRIVATE KEY-----"] {
            assert_eq!(filter_pem_line(line, &mut inside), "[redacted sensitive line]");
        }
        assert_eq!(filter_pem_line("ok", &mut inside), "ok");
    }
}
