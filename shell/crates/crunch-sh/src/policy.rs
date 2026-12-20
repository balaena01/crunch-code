use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

pub use crunch_guard::keyfiles::KEY_FILES as DEFAULT_KEY_FILES;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(dead_code)]
pub enum PathAccess {
    Read,
    List,
    Write,
    Unlink,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct AccessPolicy {
    #[serde(default)]
    pub workspace: Option<PathBuf>,
    #[serde(default)]
    pub extra_roots: Vec<PathBuf>,
    #[serde(default)]
    pub off_limits: Vec<PathBuf>,
    #[serde(default)]
    pub off_limits_except: Vec<PathBuf>,
    #[serde(default = "default_key_files")]
    pub key_files: Vec<String>,
    #[serde(default)]
    pub write_fence: Option<Vec<PathBuf>>,
    #[serde(default)]
    pub allow_keys: bool,
}

fn default_key_files() -> Vec<String> {
    DEFAULT_KEY_FILES.iter().map(|s| (*s).to_string()).collect()
}

/// Strips Windows `\\?\` / `\\?\UNC\` extended-length prefixes (case-insensitive, `/` or `\`).
#[cfg(any(windows, test))]
pub fn strip_verbatim_prefix_str(s: &str) -> String {
    if let Some(head) = s.get(..8) {
        if head.eq_ignore_ascii_case(r"\\?\UNC\") || head.eq_ignore_ascii_case("//?/UNC/") {
            let rest = s[8..].trim_start_matches(['\\', '/']);
            return format!(r"\\{rest}");
        }
    }
    if let Some(rest) = s.strip_prefix(r"\\?\").or_else(|| s.strip_prefix("//?/")) {
        return rest.to_string();
    }
    s.to_string()
}

/// Strips Windows `\\?\` extended-length prefixes into normal paths.
pub fn strip_verbatim_prefix(p: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(strip_verbatim_prefix_str(&p.to_string_lossy()))
    }
    #[cfg(not(windows))]
    {
        p.to_path_buf()
    }
}

/// Normalizes a Windows path string: preserves UNC prefixes (`\\wsl.localhost\...`, `\\wsl$\...`,
/// `//wsl.localhost/...`, `\\?\UNC\...`), converts MSYS `/c/foo` drive paths, and converts `/`.
#[cfg(any(windows, test))]
pub fn normalize_windows_path_str(raw: &str) -> String {
    let stripped = strip_verbatim_prefix_str(raw.trim());
    let bytes = stripped.as_bytes();

    // Preserve UNC prefix (`\\server\share\...` or `//server/share/...`, including WSL UNC paths).
    if stripped.starts_with(r"\\") || stripped.starts_with("//") {
        let rest = stripped[2..].trim_start_matches(['\\', '/']);
        let mut out = String::with_capacity(rest.len() + 2);
        out.push_str(r"\\");
        let mut prev_sep = false;
        for ch in rest.chars() {
            if ch == '/' || ch == '\\' {
                if !prev_sep {
                    out.push('\\');
                    prev_sep = true;
                }
            } else {
                out.push(ch);
                prev_sep = false;
            }
        }
        return out;
    }

    if bytes.len() >= 2 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() {
        if bytes.len() == 2 {
            let drive = (bytes[1] as char).to_ascii_uppercase();
            return format!("{drive}:\\");
        }
        if bytes[2] == b'/' {
            let drive = (bytes[1] as char).to_ascii_uppercase();
            let rest = stripped[3..].replace('/', "\\");
            return format!("{drive}:\\{rest}");
        }
    }

    stripped.replace('/', "\\")
}

/// Normalizes MSYS/Git-Bash paths (`/c/foo`), WSL UNC paths, and slashes on Windows.
/// Leaves POSIX paths untouched on Unix/macOS.
pub fn normalize_platform_path(raw: &str) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(normalize_windows_path_str(raw))
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(raw.trim())
    }
}

/// Resolves a raw path string against `cwd`.
pub fn resolve_arg_path(cwd: &Path, raw: &str) -> PathBuf {
    let p = normalize_platform_path(raw);
    if p.is_absolute() || matches!(p.components().next(), Some(Component::Prefix(_))) {
        p
    } else {
        cwd.join(p)
    }
}

/// Lexically cleans `.` and `..` without touching the filesystem.
pub fn lexical_clean(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !matches!(
                    out.components().next_back(),
                    None | Some(Component::RootDir) | Some(Component::Prefix(_))
                ) {
                    out.pop();
                }
            }
            Component::Normal(c) => out.push(c),
        }
    }
    out
}

/// Resolves symlinks and NTFS junctions by canonicalizing the deepest existing
/// ancestor and appending any remaining non-existent path components.
pub fn canonicalize_best_effort(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        lexical_clean(path)
    } else if let Ok(cwd) = std::env::current_dir() {
        lexical_clean(&cwd.join(path))
    } else {
        lexical_clean(path)
    };

    let mut cur = abs.as_path();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    loop {
        if let Ok(canon) = fs::canonicalize(cur) {
            let mut result = strip_verbatim_prefix(&canon);
            for part in tail.into_iter().rev() {
                result.push(part);
            }
            return lexical_clean(&result);
        }
        match (cur.parent(), cur.file_name()) {
            (Some(parent), Some(name)) if parent != cur => {
                tail.push(name.to_os_string());
                cur = parent;
            }
            _ => return abs,
        }
    }
}

fn segs_of_str(s: &str) -> Vec<String> {
    s.split(['/', '\\'])
        .filter(|seg| !seg.is_empty())
        .map(|seg| seg.to_string())
        .collect()
}

fn seg_eq(a: &str, b: &str) -> bool {
    #[cfg(windows)]
    {
        a.eq_ignore_ascii_case(b)
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

fn pattern_seg_eq(pat: &str, seg: &str) -> bool {
    if pat == "*" {
        !seg.starts_with('.')
    } else {
        seg_eq(pat, seg)
    }
}

#[cfg(windows)]
fn is_unc_prefix(s: &str) -> bool {
    s.starts_with(r"\\") || s.starts_with("//")
}

/// Returns the relative segments of `abs` strictly inside or equal to `root`, or `None`.
fn segments_below(root: &Path, abs: &Path) -> Option<Vec<String>> {
    let r_str = strip_verbatim_prefix(&lexical_clean(root))
        .to_string_lossy()
        .into_owned();
    let a_str = strip_verbatim_prefix(&lexical_clean(abs))
        .to_string_lossy()
        .into_owned();
    #[cfg(windows)]
    if is_unc_prefix(&r_str) != is_unc_prefix(&a_str) {
        return None;
    }
    let r_segs = segs_of_str(&r_str);
    let a_segs = segs_of_str(&a_str);
    if a_segs.len() < r_segs.len() {
        return None;
    }
    for (rs, asg) in r_segs.iter().zip(a_segs.iter()) {
        if !seg_eq(rs, asg) {
            return None;
        }
    }
    Some(a_segs[r_segs.len()..].to_vec())
}

fn is_within(dir: &Path, candidate: &Path) -> bool {
    segments_below(dir, candidate).is_some()
}

impl AccessPolicy {
    // The caller verifies an ordinary path with no reparses. Check the full
    // child against both spellings of every root, even a single-file root.
    // All matches (including exceptions) go through check_for_cache instead.
    #[cfg(windows)]
    pub(crate) fn outside_data_roots(&self, path: &Path) -> bool {
        self.off_limits.iter().all(|root| {
            if !root.is_absolute() || root.to_str().is_none() || is_within(root, path) {
                return false;
            }
            // Refresh aliases on every hit. Unlike canonicalize_best_effort,
            // never infer that an inaccessible or dangling root is unrelated.
            let clean = lexical_clean(root);
            let real = match fs::canonicalize(&clean) {
                Ok(real) => real,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    // A separate data directory can leave the default home
                    // folder uncreated. Require a proven parent and no link.
                    let Some((parent, name)) = clean.parent().zip(clean.file_name()) else {
                        return false;
                    };
                    let Ok(real) = fs::canonicalize(parent) else {
                        return false;
                    };
                    if !fs::symlink_metadata(&clean)
                        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
                    {
                        return false;
                    }
                    real.join(name)
                }
                Err(_) => return false,
            };
            if real.to_str().is_none() {
                return false;
            }
            let real = strip_verbatim_prefix(&real);
            real == clean || !is_within(&real, path)
        })
    }

    // Compute key protection and cache exclusion together. Resolve every configured
    // root afresh for each lookup, including when it is a symlink or junction.
    fn data_match(&self, abs: &Path) -> (Option<String>, bool) {
        let mut inside = false;
        for root in &self.off_limits {
            let Some(segs) = segments_below(root, abs).or_else(|| {
                let real = canonicalize_best_effort(root);
                if real == *root {
                    None
                } else {
                    segments_below(&real, abs)
                }
            }) else {
                continue;
            };
            inside = true;
            if segs.is_empty() {
                continue;
            }
            for shape in &self.key_files {
                let is_folder = shape.ends_with('/');
                let ps = segs_of_str(shape);
                if ps.is_empty() {
                    continue;
                }
                let matched = if is_folder {
                    segs.len() >= ps.len()
                        && ps
                            .iter()
                            .zip(segs.iter())
                            .all(|(p, s)| pattern_seg_eq(p, s))
                } else {
                    segs.len() == ps.len()
                        && ps
                            .iter()
                            .zip(segs.iter())
                            .enumerate()
                            .all(|(i, (p, s))| {
                                pattern_seg_eq(p, s) || (i + 1 == ps.len()
                                    && crunch_guard::keyfiles::reaches_variant(s, p, cfg!(windows), false))
                            })
                };
                if matched {
                    return (Some(shape.clone()), true);
                }
            }
        }
        (None, inside)
    }

    /// Returns true when `path` (or its symlink/junction target) points to a protected key file/folder.
    pub fn is_key_path(&self, path: &Path) -> bool {
        if self.allow_keys {
            return false;
        }
        if self.data_match(path).0.is_some() {
            return true;
        }
        let real = canonicalize_best_effort(path);
        self.data_match(&real).0.is_some()
    }

    fn is_excepted(&self, abs: &Path) -> bool {
        self.off_limits_except
            .iter()
            .any(|e| is_within(e, abs) || is_within(&canonicalize_best_effort(e), abs))
    }

    fn data_restrictions(&self, lex: &Path, real: &Path) -> (Option<String>, bool) {
        let (key, inside) = self.data_match(lex);
        let blocked = inside && !self.is_excepted(lex);
        if key.is_some() || lex == real {
            return (key, blocked);
        }
        let (key, real_inside) = self.data_match(real);
        (key, blocked || (real_inside && !self.is_excepted(real)))
    }

    /// Returns false for any key file or non-excepted off-limits path (ignoring `allow_keys`),
    /// guaranteeing sensitive files are never placed into the in-memory cache.
    pub fn is_cacheable_path(&self, abs: &Path) -> bool {
        // Both tests below are scoped exclusively to off_limits roots.
        if self.off_limits.is_empty() {
            return true;
        }
        let (key, blocked) = self.data_restrictions(abs, &canonicalize_best_effort(abs));
        key.is_none() && !blocked
    }

    fn is_within_write_fence(&self, abs: &Path) -> bool {
        let Some(ref dirs) = self.write_fence else {
            return true;
        };
        if dirs.is_empty() {
            return false;
        }
        dirs.iter()
            .any(|d| is_within(d, abs) || is_within(&canonicalize_best_effort(d), abs))
    }

    /// Validates `raw` resolved from `cwd` for the requested `access` level.
    /// Checks both lexical and canonical (symlink / NTFS junction resolved) paths.
    pub fn check_path(&self, cwd: &Path, raw: &str, access: PathAccess) -> Result<PathBuf, String> {
        let candidate = lexical_clean(&resolve_arg_path(cwd, raw));
        self.check_abs_path(&candidate, access)
    }

    pub fn check_abs_path(&self, candidate: &Path, access: PathAccess) -> Result<PathBuf, String> {
        self.check_for_cache(candidate, access)
            .map(|(path, _)| path)
    }

    pub fn check_for_cache(
        &self,
        candidate: &Path,
        access: PathAccess,
    ) -> Result<(PathBuf, bool), String> {
        let lex = lexical_clean(candidate);
        let real = canonicalize_best_effort(&lex);
        let (key, blocked) = self.data_restrictions(&lex, &real);
        if !self.allow_keys {
            if let Some(ref shape) = key {
                return Err(format!(
                    "[blocked by policy: key file '{shape}' is protected]"
                ));
            }
        }

        if matches!(access, PathAccess::Write | PathAccess::Unlink) {
            if !self.is_within_write_fence(&lex) || !self.is_within_write_fence(&real) {
                return Err(format!(
                    "[blocked by write_fence: path '{}' is outside allowed write folders]",
                    lex.display()
                ));
            }
            if !self.allow_keys && blocked {
                return Err(format!(
                    "[blocked by policy: cannot modify off-limits data folder '{}']",
                    lex.display()
                ));
            }
        }

        Ok((real, key.is_none() && !blocked))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_base(name: &str) -> PathBuf {
        let scratch = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = scratch.join(format!("crunch_sh_policy_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn key_files_are_blocked_for_read_write_and_unlink() {
        let base = test_base("keys");
        let data = base.join(".crunch-code");
        let eq = data.join("equipments").join("github");
        let run_dir = data.join("run");
        let scratch = data.join("scratch").join("s1");
        fs::create_dir_all(&eq).unwrap();
        fs::create_dir_all(&run_dir).unwrap();
        fs::create_dir_all(&scratch).unwrap();
        fs::write(data.join("config.json"), "{}").unwrap();
        fs::write(eq.join("env.json"), "{}").unwrap();
        fs::write(run_dir.join("mcp-1.json"), "{}").unwrap();
        fs::write(scratch.join("ok.txt"), "hi").unwrap();

        let policy = AccessPolicy {
            workspace: Some(base.clone()),
            extra_roots: vec![scratch.clone()],
            off_limits: vec![data.clone()],
            off_limits_except: vec![data.join("scratch")],
            key_files: default_key_files(),
            write_fence: None,
            allow_keys: false,
        };

        for copy in ["config.json.broken-1", "push.json.1.tmp", "lab/taster-persona.txt"] {
            assert!(policy.check_abs_path(&data.join(copy), PathAccess::Read).is_err());
        }
        assert!(policy
            .check_abs_path(&data.join("config.json"), PathAccess::Read)
            .is_err());
        assert!(policy
            .check_abs_path(&eq.join("env.json"), PathAccess::Read)
            .is_err());
        assert!(policy
            .check_abs_path(&run_dir.join("mcp-1.json"), PathAccess::Read)
            .is_err());
        assert!(policy
            .check_abs_path(&data.join("config.json"), PathAccess::Write)
            .is_err());
        assert!(policy
            .check_abs_path(&data.join("config.json"), PathAccess::Unlink)
            .is_err());
        // Listing the data directory itself is allowed (ls/du), while reading key files is blocked.
        assert!(policy.check_abs_path(&data, PathAccess::List).is_ok());
        // Scratch exception is allowed for read and write.
        assert!(policy
            .check_abs_path(&scratch.join("ok.txt"), PathAccess::Read)
            .is_ok());
        assert!(policy
            .check_abs_path(&scratch.join("new.txt"), PathAccess::Write)
            .is_ok());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn write_fence_blocks_writes_outside_and_allows_inside() {
        let base = test_base("fence");
        let allowed = base.join("draft");
        let repo = base.join("repo");
        fs::create_dir_all(&allowed).unwrap();
        fs::create_dir_all(&repo).unwrap();

        let policy = AccessPolicy {
            workspace: Some(repo.clone()),
            write_fence: Some(vec![allowed.clone()]),
            ..Default::default()
        };

        assert!(policy
            .check_abs_path(&allowed.join("SKILL.md"), PathAccess::Write)
            .is_ok());
        assert!(policy
            .check_abs_path(&repo.join("README.md"), PathAccess::Write)
            .is_err());
        assert!(policy
            .check_abs_path(&repo.join("README.md"), PathAccess::Read)
            .is_ok());

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn ntfs_junction_to_key_folder_is_blocked() {
        let base = test_base("junction");
        let data = base.join(".crunch-code");
        let run_dir = data.join("run");
        let ws = base.join("ws");
        fs::create_dir_all(&run_dir).unwrap();
        fs::create_dir_all(&ws).unwrap();
        fs::write(run_dir.join("secret.json"), "secret").unwrap();

        let link = ws.join("sneaky_link");
        let status = std::process::Command::new("cmd.exe")
            .args([
                "/d",
                "/c",
                "mklink",
                "/J",
                &link.to_string_lossy(),
                &run_dir.to_string_lossy(),
            ])
            .status()
            .unwrap();
        assert!(status.success(), "mklink /J failed");

        let policy = AccessPolicy {
            workspace: Some(ws.clone()),
            off_limits: vec![data.clone()],
            off_limits_except: vec![],
            key_files: default_key_files(),
            write_fence: Some(vec![ws.clone()]),
            allow_keys: false,
            ..Default::default()
        };

        assert!(policy
            .check_abs_path(&link.join("secret.json"), PathAccess::Read)
            .is_err());
        assert!(policy
            .check_abs_path(&link.join("new.txt"), PathAccess::Write)
            .is_err());

        let _ = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "rmdir", &link.to_string_lossy()])
            .status();
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn windows_unc_and_wsl_path_normalization_preserves_prefix() {
        assert_eq!(strip_verbatim_prefix_str(r"\\?\C:\日本語"), r"C:\日本語");
        // Cross-platform unit tests for Windows UNC / WSL normalization helpers.
        assert_eq!(
            normalize_windows_path_str(r"\\wsl.localhost\Ubuntu\home\user"),
            r"\\wsl.localhost\Ubuntu\home\user"
        );
        assert_eq!(
            normalize_windows_path_str("//wsl.localhost/Ubuntu/home/user"),
            r"\\wsl.localhost\Ubuntu\home\user"
        );
        assert_eq!(
            normalize_windows_path_str(r"\\wsl$\Ubuntu-22.04\workspace\app"),
            r"\\wsl$\Ubuntu-22.04\workspace\app"
        );
        assert_eq!(
            normalize_windows_path_str("//wsl$/Ubuntu-22.04/workspace/app"),
            r"\\wsl$\Ubuntu-22.04\workspace\app"
        );
        assert_eq!(
            normalize_windows_path_str(r"\\?\UNC\wsl.localhost\Ubuntu\home"),
            r"\\wsl.localhost\Ubuntu\home"
        );
        assert_eq!(
            normalize_windows_path_str(r"\\?\unc\wsl$\Ubuntu\etc"),
            r"\\wsl$\Ubuntu\etc"
        );
        assert_eq!(
            normalize_windows_path_str("//?/UNC/wsl.localhost/Ubuntu//home///src"),
            r"\\wsl.localhost\Ubuntu\home\src"
        );
        assert_eq!(
            strip_verbatim_prefix_str(r"\\?\C:\Users\demo"),
            r"C:\Users\demo"
        );
        assert_eq!(normalize_windows_path_str("/c/Users/demo"), r"C:\Users\demo");

        #[cfg(not(windows))]
        {
            // POSIX paths must remain completely unchanged on Unix/macOS.
            assert_eq!(normalize_platform_path("/usr/local/bin"), PathBuf::from("/usr/local/bin"));
            assert_eq!(normalize_platform_path("//keep/posix"), PathBuf::from("//keep/posix"));
        }

        #[cfg(windows)]
        {
            let cwd = Path::new(r"\\wsl.localhost\Ubuntu\home\user");
            assert_eq!(
                lexical_clean(&resolve_arg_path(cwd, "../other/file.rs")),
                PathBuf::from(r"\\wsl.localhost\Ubuntu\home\other\file.rs")
            );
            assert_eq!(
                lexical_clean(&resolve_arg_path(Path::new(r"C:\repo"), "//wsl.localhost/Ubuntu/etc/hosts")),
                PathBuf::from(r"\\wsl.localhost\Ubuntu\etc\hosts")
            );
            assert!(is_within(
                Path::new(r"\\wsl.localhost\Ubuntu\home"),
                Path::new(r"\\?\UNC\wsl.localhost\Ubuntu\home\app\main.rs")
            ));
            assert!(!is_within(
                Path::new(r"\wsl.localhost\Ubuntu\home"),
                Path::new(r"\\wsl.localhost\Ubuntu\home\app")
            ));
        }
    }
}
