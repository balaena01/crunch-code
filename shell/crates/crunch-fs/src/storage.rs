//! Directory size/file-count measurement and native drive free-space queries
//! (Win32 `GetDiskFreeSpaceExW` on Windows, `statvfs` on Unix — no PowerShell or `df`).

use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

pub const DEFAULT_WALK_MAX: usize = 500_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeasureResult {
    pub bytes: u64,
    pub files: u64,
    pub newest: u64,
    pub cut: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskFreeResult {
    pub drive: String,
    pub free: u64,
    pub total: u64,
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Measures a directory tree's total bytes, regular file count, and newest mtime (ms).
/// Matches `server/storage.js` `measure(dir, { max })`: symlinks and junctions are
/// never followed and their own size is not counted.
pub fn measure_dir(dir: &Path, max_entries: usize) -> MeasureResult {
    let limit = if max_entries == 0 {
        DEFAULT_WALK_MAX
    } else {
        max_entries
    };
    let mut bytes: u64 = 0;
    let mut files: u64 = 0;
    let mut newest: u64 = 0;
    let mut seen: usize = 0;
    let mut cut = false;

    let mut stack = vec![dir.to_path_buf()];
    while let Some(cur) = stack.pop() {
        if cut {
            break;
        }
        let Ok(rd) = fs::read_dir(&cur) else {
            continue;
        };
        for entry_res in rd {
            seen += 1;
            if seen > limit {
                cut = true;
                break;
            }
            let Ok(entry) = entry_res else {
                continue;
            };
            // On Windows, `entry.metadata()` reads cached `WIN32_FIND_DATAW` directly from
            // `FindNextFileW` with zero extra kernel syscalls (and includes reparse attributes).
            // On Unix, `entry.file_type()` uses `d_type` without statting symlinks/dirs.
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
                let Ok(st) = entry.metadata() else {
                    continue;
                };
                if (st.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
                    || st.file_type().is_symlink()
                {
                    continue;
                }
                if st.is_dir() {
                    stack.push(entry.path());
                } else {
                    bytes = bytes.saturating_add(st.len());
                    files += 1;
                    let mt = mtime_ms(&st);
                    if mt > newest {
                        newest = mt;
                    }
                }
            }
            #[cfg(not(windows))]
            {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                let p = entry.path();
                if ft.is_dir() {
                    stack.push(p);
                } else if let Ok(st) = fs::symlink_metadata(&p) {
                    if st.file_type().is_symlink() {
                        continue;
                    }
                    bytes = bytes.saturating_add(st.len());
                    files += 1;
                    let mt = mtime_ms(&st);
                    if mt > newest {
                        newest = mt;
                    }
                }
            }
        }
    }

    if let Ok(st) = fs::metadata(dir) {
        let mt = mtime_ms(&st);
        if mt > newest {
            newest = mt;
        }
    }

    MeasureResult {
        bytes,
        files,
        newest,
        cut,
    }
}

/// Queries free and total bytes on the drive holding `dir`.
/// Windows uses Win32 `GetDiskFreeSpaceExW` directly (zero PowerShell spawn).
/// Unix uses `libc::statvfs` directly (zero `df` spawn).
pub fn disk_free(dir: &Path) -> Option<DiskFreeResult> {
    #[cfg(windows)]
    {
        disk_free_windows(dir)
    }
    #[cfg(unix)]
    {
        disk_free_unix(dir)
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = dir;
        None
    }
}

#[cfg(windows)]
fn disk_free_windows(dir: &Path) -> Option<DiskFreeResult> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let abs = if dir.is_absolute() {
        dir.to_path_buf()
    } else {
        std::env::current_dir().ok()?.join(dir)
    };
    let s = abs.to_string_lossy();
    let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
    let b = stripped.as_bytes();
    if b.len() < 2 || !b[0].is_ascii_alphabetic() || b[1] != b':' {
        // Network share (\\server\share) or non-drive path: matches storage.js returning null.
        return None;
    }
    let drive_letter = (b[0] as char).to_ascii_uppercase();
    let drive = format!("{drive_letter}:");
    let root = format!("{drive_letter}:\\");
    let wide: Vec<u16> = OsStr::new(&root)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let mut avail: u64 = 0;
    let mut total: u64 = 0;
    let mut total_free: u64 = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut avail as *mut u64,
            &mut total as *mut u64,
            &mut total_free as *mut u64,
        )
    };
    if ok == 0 || total == 0 {
        return None;
    }
    Some(DiskFreeResult {
        drive,
        free: avail,
        total,
    })
}

#[cfg(unix)]
fn disk_free_unix(dir: &Path) -> Option<DiskFreeResult> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let mut target = if dir.is_absolute() {
        dir.to_path_buf()
    } else {
        std::env::current_dir().ok()?.join(dir)
    };
    while !target.exists() {
        if let Some(p) = target.parent() {
            target = p.to_path_buf();
        } else {
            break;
        }
    }
    let c_path = CString::new(target.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut st) };
    if rc != 0 {
        return None;
    }
    let unit = if st.f_frsize > 0 {
        st.f_frsize as u64
    } else {
        st.f_bsize as u64
    };
    let total = (st.f_blocks as u64).saturating_mul(unit);
    let free = (st.f_bavail as u64).saturating_mul(unit);
    if total == 0 {
        return None;
    }
    Some(DiskFreeResult {
        drive: "/".to_string(),
        free,
        total,
    })
}
