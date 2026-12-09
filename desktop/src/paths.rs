//! Runtime binary, resource, data-directory, and macOS PATH resolution for the desktop shell.

use std::borrow::Cow;
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// Safely strips the Windows verbatim path prefix (`\\?\C:\...` -> `C:\...`,
/// `\\?\UNC\server\share\...` -> `\\server\share\...`) when the resulting path is
/// valid for standard Win32 APIs and Node.js (`fs.realpathSync`).
///
/// Preserves the verbatim prefix whenever stripping could break Windows path rules
/// (paths longer than 255 UTF-16 code units, device/volume paths like `\\?\Volume{...}`,
/// `.`/`..` segments, trailing spaces/dots, illegal chars, or reserved device names).
pub fn strip_windows_verbatim_prefix(raw: &str) -> Cow<'_, str> {
    let Some(rest) = raw.strip_prefix(r"\\?\") else {
        return Cow::Borrowed(raw);
    };

    let candidate: String = if rest.len() >= 4
        && rest[..3].eq_ignore_ascii_case("UNC")
        && rest.as_bytes()[3] == b'\\'
    {
        let unc_rest = &rest[4..];
        if unc_rest.is_empty() {
            return Cow::Borrowed(raw);
        }
        format!(r"\\{unc_rest}")
    } else {
        let bytes = rest.as_bytes();
        if bytes.len() >= 2
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes.len() == 2 || bytes[2] == b'\\' || bytes[2] == b'/')
        {
            rest.to_string()
        } else {
            // Device/volume/pipe paths (e.g. \\?\Volume{...}\) must never be stripped.
            return Cow::Borrowed(raw);
        }
    };

    if is_safe_win32_non_verbatim(&candidate) {
        Cow::Owned(candidate)
    } else {
        Cow::Borrowed(raw)
    }
}

fn is_safe_win32_non_verbatim(candidate: &str) -> bool {
    // Stay strictly below MAX_PATH (260) so long paths keep `\\?\`.
    if candidate.encode_utf16().count() > 255 {
        return false;
    }

    let tail = if let Some(unc) = candidate.strip_prefix(r"\\") {
        // Skip \\server\share prefix components (check only path segments under share).
        let mut parts = unc.split(['\\', '/']);
        let server = parts.next().unwrap_or("");
        let share = parts.next().unwrap_or("");
        if server.is_empty() || share.is_empty() {
            return false;
        }
        let consumed = 2 + server.len() + 1 + share.len();
        candidate.get(consumed..).unwrap_or("")
    } else {
        // Drive path C:\...
        candidate.get(2..).unwrap_or("")
    };

    for seg in tail.split(['\\', '/']) {
        if seg.is_empty() {
            continue;
        }
        if seg == "." || seg == ".." {
            return false;
        }
        if seg.ends_with(' ') || seg.ends_with('.') {
            return false;
        }
        if seg
            .chars()
            .any(|c| (c as u32) < 0x20 || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        {
            return false;
        }
        if is_windows_reserved_name(seg) {
            return false;
        }
    }
    true
}

fn is_windows_reserved_name(seg: &str) -> bool {
    let stem = seg.split('.').next().unwrap_or(seg);
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Normalizes a `Path` by stripping safe Windows verbatim (`\\?\`) prefixes.
/// No-op on non-Windows platforms.
pub fn normalize_runtime_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = path.to_str() {
            return PathBuf::from(strip_windows_verbatim_prefix(s).into_owned());
        }
    }
    path.to_path_buf()
}

/// Resolved runtime layout passed to the Node sidecar supervisor.
#[derive(Debug, Clone)]
pub struct RuntimePaths {
    pub node_bin: PathBuf,
    pub server_entry: PathBuf,
    pub server_cwd: PathBuf,
    pub crunch_sh_bin: Option<PathBuf>,
    pub kernel_bin: Option<PathBuf>,
    pub data_dir: PathBuf,
    pub host: String,
    pub port: u16,
}

impl RuntimePaths {
    /// Resolves paths using overrides, bundled resources (if present), or the repository layout.
    pub fn resolve(resource_dir: Option<&Path>) -> Result<Self, String> {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(normalize_runtime_path));
        let env_resource_dir = std::env::var("CRUNCH_RESOURCE_DIR")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(|s| normalize_runtime_path(Path::new(&s)));
        let norm_arg_resource_dir = resource_dir.map(normalize_runtime_path);
        let eff_resource_dir = env_resource_dir
            .as_deref()
            .or(norm_arg_resource_dir.as_deref());
        let repo_root = find_repo_root(exe_dir.as_deref()).map(|p| normalize_runtime_path(&p));

        let node_bin = normalize_runtime_path(&resolve_node_bin(exe_dir.as_deref(), eff_resource_dir)?);
        let server_entry = normalize_runtime_path(&resolve_server_entry(
            exe_dir.as_deref(),
            eff_resource_dir,
            repo_root.as_deref(),
        )?);
        let server_cwd = normalize_runtime_path(
            &server_entry
                .parent()
                .and_then(|p| p.parent())
                .map(Path::to_path_buf)
                .or_else(|| repo_root.clone())
                .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))),
        );

        let crunch_sh_bin = resolve_optional_bin(
            "CRUNCH_SH",
            exe_dir.as_deref(),
            eff_resource_dir,
            repo_root.as_deref(),
            if cfg!(windows) {
                "crunch-sh.exe"
            } else {
                "crunch-sh"
            },
            &["shell/target/release", "shell/target/debug"],
        )
        .map(|p| normalize_runtime_path(&p));

        let kernel_bin = resolve_optional_bin(
            "CRUNCH_KERNEL",
            exe_dir.as_deref(),
            eff_resource_dir,
            repo_root.as_deref(),
            if cfg!(windows) {
                "crunch-kernel.exe"
            } else {
                "crunch-kernel"
            },
            &["kernel/.lake/build/bin"],
        )
        .map(|p| normalize_runtime_path(&p));

        let data_dir = normalize_runtime_path(&resolve_data_dir());
        let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
        let port = std::env::var("PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
            .filter(|&p| p > 0)
            .unwrap_or(3939);

        Ok(Self {
            node_bin,
            server_entry,
            server_cwd,
            crunch_sh_bin,
            kernel_bin,
            data_dir,
            host,
            port,
        })
    }

    pub fn base_url(&self) -> String {
        let h = if self.host == "0.0.0.0" || self.host == "::" || self.host.is_empty() {
            "127.0.0.1"
        } else {
            self.host.as_str()
        };
        format!("http://{h}:{}", self.port)
    }

    /// Builds the child environment for the supervised Node server.
    pub fn build_child_env(&self) -> HashMap<OsString, OsString> {
        let mut env: HashMap<OsString, OsString> = std::env::vars_os().collect();
        env.insert(OsString::from("CRUNCH_SUPERVISOR"), OsString::from("desktop"));
        env.insert(
            OsString::from("CRUNCH_SUPERVISOR_PID"),
            OsString::from(std::process::id().to_string()),
        );
        env.insert(OsString::from("HOST"), OsString::from(&self.host));
        env.insert(OsString::from("PORT"), OsString::from(self.port.to_string()));
        env.insert(OsString::from("CRUNCH_DATA_DIR"), self.data_dir.as_os_str().to_os_string());
        if let Some(ref sh) = self.crunch_sh_bin {
            env.entry(OsString::from("CRUNCH_SH"))
                .or_insert_with(|| sh.as_os_str().to_os_string());
        }
        if let Some(ref k) = self.kernel_bin {
            env.entry(OsString::from("CRUNCH_KERNEL"))
                .or_insert_with(|| k.as_os_str().to_os_string());
        }

        // On macOS, Finder-launched apps inherit a minimal PATH without Homebrew/nvm/npm bins.
        #[cfg(target_os = "macos")]
        {
            if let Some(login_path) = read_macos_login_shell_path() {
                let current = env
                    .get(&OsString::from("PATH"))
                    .map(|v| v.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let merged = merge_path_lists(&login_path, &current, ':');
                env.insert(OsString::from("PATH"), OsString::from(merged));
            }
        }

        env
    }
}

pub fn resolve_data_dir() -> PathBuf {
    if let Ok(v) = std::env::var("CRUNCH_DATA_DIR") {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            return normalize_runtime_path(Path::new(trimmed));
        }
    }
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    normalize_runtime_path(&home.join(".crunch-code"))
}

fn find_repo_root(exe_dir: Option<&Path>) -> Option<PathBuf> {
    let mut seeds: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        seeds.push(cwd);
    }
    if let Some(d) = exe_dir {
        seeds.push(d.to_path_buf());
    }
    // Compile-time manifest parent (`<repo>/desktop` -> `<repo>`) for dev runs.
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    if let Some(parent) = manifest_dir.parent() {
        seeds.push(parent.to_path_buf());
    }

    for seed in seeds {
        let mut cur = seed.as_path();
        for _ in 0..8 {
            if cur.join("server").join("index.js").is_file() {
                return Some(cur.to_path_buf());
            }
            match cur.parent() {
                Some(p) if p != cur => cur = p,
                _ => break,
            }
        }
    }
    None
}

fn bundled_roots(exe_dir: Option<&Path>, resource_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for base in [resource_dir, exe_dir].into_iter().flatten() {
        roots.push(base.join("staged"));
        roots.push(base.to_path_buf());
    }
    roots
}

fn resolve_node_bin(exe_dir: Option<&Path>, resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    if let Ok(v) = std::env::var("CRUNCH_NODE_BIN") {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Ok(p);
            }
            return Err(format!("CRUNCH_NODE_BIN does not exist: {}", p.display()));
        }
    }

    let names: &[&str] = if cfg!(windows) {
        &["node.exe", "node-x86_64-pc-windows-msvc.exe"]
    } else if cfg!(target_os = "macos") {
        &[
            "node",
            "node-aarch64-apple-darwin",
            "node-x86_64-apple-darwin",
        ]
    } else {
        &["node", "node-x86_64-unknown-linux-gnu"]
    };

    for root in bundled_roots(exe_dir, resource_dir) {
        for sub in [root.join("binaries"), root] {
            for name in names {
                let cand = sub.join(name);
                if cand.is_file() {
                    return Ok(cand);
                }
            }
        }
    }

    // Development fallback: system `node` on PATH.
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let env: HashMap<OsString, OsString> = std::env::vars_os().collect();
    crunch_proc::resolve_executable(std::ffi::OsStr::new("node"), &cwd, &env)
        .map_err(|e| format!("could not find bundled or system node binary: {e}"))
}

fn resolve_server_entry(
    exe_dir: Option<&Path>,
    resource_dir: Option<&Path>,
    repo_root: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Ok(v) = std::env::var("CRUNCH_SERVER_ENTRY") {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Ok(p);
            }
            return Err(format!("CRUNCH_SERVER_ENTRY does not exist: {}", p.display()));
        }
    }
    for root in bundled_roots(exe_dir, resource_dir) {
        let bundled = root.join("server").join("index.js");
        if bundled.is_file() {
            return Ok(bundled);
        }
    }
    if let Some(root) = repo_root {
        let dev = root.join("server").join("index.js");
        if dev.is_file() {
            return Ok(dev);
        }
    }
    Err("could not locate server/index.js (set CRUNCH_SERVER_ENTRY or bundle resources)".to_string())
}

fn resolve_optional_bin(
    env_name: &str,
    exe_dir: Option<&Path>,
    resource_dir: Option<&Path>,
    repo_root: Option<&Path>,
    file_name: &str,
    repo_rel_dirs: &[&str],
) -> Option<PathBuf> {
    if let Ok(v) = std::env::var(env_name) {
        let trimmed = v.trim();
        if trimmed.eq_ignore_ascii_case("off") {
            return None;
        }
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    for root in bundled_roots(exe_dir, resource_dir) {
        for sub in [root.join("binaries"), root] {
            let cand = sub.join(file_name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    if let Some(root) = repo_root {
        for rel in repo_rel_dirs {
            let cand = root.join(rel).join(file_name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

/// Merges two delimiter-separated PATH strings without duplicates while preserving order.
pub fn merge_path_lists(primary: &str, secondary: &str, sep: char) -> String {
    let mut out: Vec<&str> = Vec::new();
    for part in primary.split(sep).chain(secondary.split(sep)) {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let exists = if cfg!(windows) {
            out.iter().any(|x| x.eq_ignore_ascii_case(trimmed))
        } else {
            out.contains(&trimmed)
        };
        if !exists {
            out.push(trimmed);
        }
    }
    out.join(&sep.to_string())
}

#[cfg(target_os = "macos")]
fn read_macos_login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let output = std::process::Command::new(&shell)
        .args(["-ilc", "printf %s \"$PATH\""])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_path_lists_deduplicating_entries() {
        let merged = merge_path_lists("/opt/homebrew/bin:/usr/local/bin", "/usr/bin:/usr/local/bin", ':');
        assert_eq!(merged, "/opt/homebrew/bin:/usr/local/bin:/usr/bin");
    }

    #[test]
    fn resolves_dev_repository_paths_successfully() {
        let resolved = RuntimePaths::resolve(None).expect("dev repo paths");
        assert!(resolved.node_bin.is_file());
        assert!(resolved.server_entry.is_file());
        assert!(resolved.server_entry.ends_with(Path::new("server").join("index.js")));
        assert!(resolved.base_url().starts_with("http://"));
    }

    #[test]
    fn resolves_bundled_staged_resource_layout_before_repo_fallback() {
        let base = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let res_dir = base.join(format!("crunch-desktop-paths-test-{}", std::process::id()));
        let staged = res_dir.join("staged");
        let _ = std::fs::remove_dir_all(&res_dir);
        std::fs::create_dir_all(staged.join("server")).unwrap();
        std::fs::create_dir_all(staged.join("binaries")).unwrap();

        let node_name = if cfg!(windows) { "node.exe" } else { "node" };
        let sh_name = if cfg!(windows) { "crunch-sh.exe" } else { "crunch-sh" };
        let k_name = if cfg!(windows) { "crunch-kernel.exe" } else { "crunch-kernel" };
        std::fs::write(staged.join("server").join("index.js"), b"// bundled").unwrap();
        std::fs::write(staged.join("binaries").join(node_name), b"node").unwrap();
        std::fs::write(staged.join("binaries").join(sh_name), b"sh").unwrap();
        std::fs::write(staged.join("binaries").join(k_name), b"kernel").unwrap();

        let resolved = RuntimePaths::resolve(Some(&res_dir)).expect("bundled paths");
        assert_eq!(resolved.node_bin, staged.join("binaries").join(node_name));
        assert_eq!(resolved.server_entry, staged.join("server").join("index.js"));
        assert_eq!(resolved.server_cwd, staged);
        assert_eq!(resolved.crunch_sh_bin, Some(staged.join("binaries").join(sh_name)));
        assert_eq!(resolved.kernel_bin, Some(staged.join("binaries").join(k_name)));

        let env = resolved.build_child_env();
        assert_eq!(
            env.get(&OsString::from("CRUNCH_SUPERVISOR")).and_then(|v| v.to_str()),
            Some("desktop")
        );
        assert!(env.contains_key(&OsString::from("CRUNCH_SUPERVISOR_PID")));
        assert_eq!(
            env.get(&OsString::from("CRUNCH_SH")),
            Some(&staged.join("binaries").join(sh_name).into_os_string())
        );
        assert_eq!(
            env.get(&OsString::from("CRUNCH_KERNEL")),
            Some(&staged.join("binaries").join(k_name).into_os_string())
        );

        let _ = std::fs::remove_dir_all(&res_dir);
    }

    #[test]
    fn strips_windows_verbatim_drive_and_unc_prefixes_safely() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\Users\Kujira\AppData\Local\Crunch Code\staged\server\index.js"),
            r"C:\Users\Kujira\AppData\Local\Crunch Code\staged\server\index.js"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\UNC\fileserver\share\crunch\staged"),
            r"\\fileserver\share\crunch\staged"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\unc\host\vol\app"),
            r"\\host\vol\app"
        );
        // Non-verbatim paths pass through unchanged.
        assert_eq!(
            strip_windows_verbatim_prefix(r"C:\Users\Kujira\app"),
            r"C:\Users\Kujira\app"
        );
        // Device / volume paths must NOT be stripped.
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\Volume{01234567-89ab-cdef}\file.txt"),
            r"\\?\Volume{01234567-89ab-cdef}\file.txt"
        );
        // Long paths (> 255 UTF-16 code units) must keep \\?\.
        let long_path = format!(r"\\?\C:\{}\index.js", "a".repeat(260));
        assert_eq!(strip_windows_verbatim_prefix(&long_path), long_path);
        // Reserved Win32 device names and trailing dots/spaces must keep \\?\.
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\dir\CON"),
            r"\\?\C:\dir\CON"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\dir\trailing."),
            r"\\?\C:\dir\trailing."
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\dir\..\escape"),
            r"\\?\C:\dir\..\escape"
        );
    }

    #[cfg(windows)]
    #[test]
    fn resolves_verbatim_windows_resource_dir_without_prefix() {
        let base = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let res_dir = normalize_runtime_path(
            &base.join(format!("crunch-desktop-verbatim-{}", std::process::id())),
        );
        let staged = res_dir.join("staged");
        let _ = std::fs::remove_dir_all(&res_dir);
        std::fs::create_dir_all(staged.join("server")).unwrap();
        std::fs::create_dir_all(staged.join("binaries")).unwrap();
        std::fs::write(staged.join("server").join("index.js"), b"// bundled").unwrap();
        std::fs::write(staged.join("binaries").join("node.exe"), b"node").unwrap();
        std::fs::write(staged.join("binaries").join("crunch-sh.exe"), b"sh").unwrap();

        let verbatim_arg = PathBuf::from(format!(r"\\?\{}", res_dir.display()));
        let resolved = RuntimePaths::resolve(Some(&verbatim_arg)).expect("resolve verbatim");
        for p in [
            &resolved.node_bin,
            &resolved.server_entry,
            &resolved.server_cwd,
            &resolved.data_dir,
        ] {
            let s = p.to_string_lossy();
            assert!(!s.starts_with(r"\\?\"), "path still had verbatim prefix: {s}");
        }
        let sh = resolved.crunch_sh_bin.as_ref().expect("crunch-sh resolved");
        assert!(!sh.to_string_lossy().starts_with(r"\\?\"));

        let _ = std::fs::remove_dir_all(&res_dir);
    }
}
