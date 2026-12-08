//! Outcome-guard filesystem operations: fast SHA-1 file-state hashing + blob storage,
//! excluded tree scanning, and cross-platform recursive directory watching (`notify`).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::sha1::sha1_hex;

pub const DEFAULT_BIG_BYTES: u64 = 5 * 1024 * 1024;
const MAX_WATCH_EVENTS: usize = 20_000;
const TRIM_WATCH_EVENTS: usize = 5_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedEntry {
    pub stamp: String,
    pub hash: String,
    #[serde(default)]
    pub stored: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HashFilesRequest {
    pub top: String,
    pub rels: Vec<String>,
    #[serde(default)]
    pub store: bool,
    #[serde(default)]
    pub blobs_dir: Option<String>,
    #[serde(default)]
    pub big_bytes: Option<u64>,
    #[serde(default)]
    pub cache: HashMap<String, CachedEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileStateEntry {
    pub rel: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub absent: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub dir: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub link: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub big: Option<String>,
    #[serde(default)]
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stamp: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub stored: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HashFilesResult {
    pub files: Vec<FileStateEntry>,
    pub hashed: usize,
    pub cached_hits: usize,
    pub elapsed_us: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn file_stamp(meta: &fs::Metadata) -> String {
    let size = meta.len();
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    #[cfg(unix)]
    let ino: u64 = {
        use std::os::unix::fs::MetadataExt;
        meta.ino()
    };
    #[cfg(not(unix))]
    let ino: u64 = 0;
    format!("{size}:{mtime_ns}:{ino}")
}

fn put_blob(blobs_dir: &Path, hash: &str, buf: &[u8]) -> bool {
    if hash.len() < 2 {
        return false;
    }
    let dir = blobs_dir.join(&hash[..2]);
    let target = dir.join(hash);
    if target.exists() {
        // Touch mtime if possible; ignore errors if locked.
        let _ = touch_mtime(&target);
        return true;
    }
    if fs::create_dir_all(&dir).is_err() {
        return false;
    }
    let tmp = dir.join(format!("{hash}.{}.tmp", std::process::id()));
    if fs::write(&tmp, buf).is_err() {
        let _ = fs::remove_file(&tmp);
        return false;
    }
    if fs::rename(&tmp, &target).is_err() {
        // Another thread/process may have created the identical content-addressed blob.
        let _ = fs::remove_file(&tmp);
        return target.exists();
    }
    true
}

fn touch_mtime(path: &Path) -> std::io::Result<()> {
    let f = fs::OpenOptions::new().write(true).open(path)?;
    f.set_modified(SystemTime::now())
}

/// Computes `outcome.js`-compatible file states (SHA-1 hashes, big-file stamps, symlink hashes)
/// for a batch of relative paths, optionally storing content-addressed blobs under `blobs_dir`.
pub fn hash_files(req: &HashFilesRequest) -> HashFilesResult {
    let t0 = std::time::Instant::now();
    let top = Path::new(&req.top);
    let big_bytes = req.big_bytes.unwrap_or(DEFAULT_BIG_BYTES);
    let blobs_dir = req.blobs_dir.as_deref().map(Path::new);
    let mut files = Vec::with_capacity(req.rels.len());
    let mut hashed = 0usize;
    let mut cached_hits = 0usize;

    for rel in &req.rels {
        let abs = top.join(rel);
        let Ok(st) = fs::symlink_metadata(&abs) else {
            files.push(FileStateEntry {
                rel: rel.clone(),
                absent: true,
                dir: false,
                link: false,
                hash: None,
                big: None,
                size: 0,
                stamp: None,
                stored: false,
            });
            continue;
        };

        let ft = st.file_type();
        if ft.is_symlink() {
            match fs::read_link(&abs) {
                Ok(target) => {
                    let payload = format!("link:{}", target.to_string_lossy());
                    files.push(FileStateEntry {
                        rel: rel.clone(),
                        absent: false,
                        dir: false,
                        link: true,
                        hash: Some(sha1_hex(payload.as_bytes())),
                        big: None,
                        size: 0,
                        stamp: None,
                        stored: false,
                    });
                }
                Err(_) => {
                    files.push(FileStateEntry {
                        rel: rel.clone(),
                        absent: true,
                        dir: false,
                        link: false,
                        hash: None,
                        big: None,
                        size: 0,
                        stamp: None,
                        stored: false,
                    });
                }
            }
            continue;
        }

        if ft.is_dir() {
            files.push(FileStateEntry {
                rel: rel.clone(),
                absent: false,
                dir: true,
                link: false,
                hash: None,
                big: None,
                size: 0,
                stamp: None,
                stored: false,
            });
            continue;
        }

        let size = st.len();
        let stamp = file_stamp(&st);
        if size > big_bytes {
            files.push(FileStateEntry {
                rel: rel.clone(),
                absent: false,
                dir: false,
                link: false,
                hash: None,
                big: Some(stamp),
                size,
                stamp: None,
                stored: false,
            });
            continue;
        }

        if let Some(c) = req.cache.get(rel) {
            if c.stamp == stamp && (!req.store || c.stored) {
                cached_hits += 1;
                files.push(FileStateEntry {
                    rel: rel.clone(),
                    absent: false,
                    dir: false,
                    link: false,
                    hash: Some(c.hash.clone()),
                    big: None,
                    size,
                    stamp: Some(stamp),
                    stored: c.stored,
                });
                continue;
            }
        }

        let Ok(buf) = fs::read(&abs) else {
            files.push(FileStateEntry {
                rel: rel.clone(),
                absent: true,
                dir: false,
                link: false,
                hash: None,
                big: None,
                size: 0,
                stamp: None,
                stored: false,
            });
            continue;
        };

        let hash = sha1_hex(&buf);
        hashed += 1;
        let prev_stored = req
            .cache
            .get(rel)
            .is_some_and(|c| c.hash == hash && c.stored);
        let stored = if req.store && !prev_stored {
            blobs_dir.is_some_and(|b| put_blob(b, &hash, &buf))
        } else {
            prev_stored
        };

        files.push(FileStateEntry {
            rel: rel.clone(),
            absent: false,
            dir: false,
            link: false,
            hash: Some(hash),
            big: None,
            size,
            stamp: Some(stamp),
            stored,
        });
    }

    HashFilesResult {
        files,
        hashed,
        cached_hits,
        elapsed_us: t0.elapsed().as_micros() as u64,
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ScanTreeRequest {
    pub top: String,
    #[serde(default)]
    pub exclude_dirs: Vec<String>,
    #[serde(default)]
    pub exclude_files: Vec<String>,
    #[serde(default)]
    pub big_bytes: Option<u64>,
    #[serde(default)]
    pub max_files: Option<usize>,
    #[serde(default)]
    pub max_bytes: Option<u64>,
    #[serde(default)]
    pub include_files: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanTreeResult {
    pub files: usize,
    pub bytes: u64,
    pub big_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rels: Vec<String>,
    pub over_files: bool,
    pub over_bytes: bool,
    pub elapsed_us: u64,
}

fn matches_simple_glob(pattern: &str, name: &str) -> bool {
    if let Some(suffix) = pattern.strip_prefix('*') {
        name.ends_with(suffix)
    } else if let Some(prefix) = pattern.strip_suffix('*') {
        name.starts_with(prefix)
    } else {
        name == pattern
    }
}

/// Scans a directory tree while skipping excluded directory/file names (e.g. `node_modules`, `.git`),
/// collecting file count, total bytes of non-big files, and list of oversized files.
pub fn scan_tree(req: &ScanTreeRequest) -> ScanTreeResult {
    let t0 = std::time::Instant::now();
    let top = Path::new(&req.top);
    let big_bytes = req.big_bytes.unwrap_or(DEFAULT_BIG_BYTES);
    let max_files = req.max_files.unwrap_or(usize::MAX);
    let max_bytes = req.max_bytes.unwrap_or(u64::MAX);
    let ex_dirs: HashSet<String> = req
        .exclude_dirs
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();
    let ex_files: Vec<String> = req
        .exclude_files
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();

    let mut count = 0usize;
    let mut bytes = 0u64;
    let mut big_files = Vec::new();
    let mut rels = Vec::new();
    let mut over_files = false;
    let mut over_bytes = false;

    let mut it = WalkDir::new(top).follow_links(false).into_iter();
    while let Some(entry_res) = it.next() {
        let Ok(entry) = entry_res else {
            continue;
        };
        if entry.depth() == 0 {
            continue;
        }
        let name_low = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if entry.file_type().is_dir() {
            if ex_dirs.contains(&name_low) || name_low == ".git" {
                it.skip_current_dir();
            }
            continue;
        }
        if ex_files.iter().any(|p| matches_simple_glob(p, &name_low)) {
            continue;
        }
        count += 1;
        if count > max_files {
            over_files = true;
            break;
        }
        let rel = entry
            .path()
            .strip_prefix(top)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
        if sz > big_bytes {
            big_files.push(rel.clone());
        } else {
            bytes = bytes.saturating_add(sz);
            if bytes > max_bytes {
                over_bytes = true;
                break;
            }
        }
        if req.include_files {
            rels.push(rel);
        }
    }

    ScanTreeResult {
        files: count,
        bytes,
        big_files,
        rels,
        over_files,
        over_bytes,
        elapsed_us: t0.elapsed().as_micros() as u64,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchEventEntry {
    pub rel: String,
    pub at: u64,
}

struct WatchSlot {
    _watcher: RecommendedWatcher,
    events: Arc<Mutex<Vec<WatchEventEntry>>>,
}

/// Manages recursive `notify` watchers keyed by integer watch ID for the resident `crunch-sh` daemon.
#[derive(Default)]
pub struct WatchRegistry {
    next_id: Mutex<u64>,
    slots: Mutex<HashMap<u64, WatchSlot>>,
}

impl WatchRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn start(&self, dir: &Path) -> Result<u64, String> {
        let root = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
        let events: Arc<Mutex<Vec<WatchEventEntry>>> = Arc::new(Mutex::new(Vec::new()));
        let events_c = events.clone();
        let root_c = root.clone();
        let raw_root = dir.to_path_buf();

        let mut watcher = RecommendedWatcher::new(
            move |res: Result<Event, notify::Error>| {
                let Ok(ev) = res else {
                    return;
                };
                let at = now_ms();
                let Ok(mut buf) = events_c.lock() else {
                    return;
                };
                for p in ev.paths {
                    let rel = p
                        .strip_prefix(&root_c)
                        .or_else(|_| p.strip_prefix(&raw_root))
                        .ok()
                        .map(|r| r.to_string_lossy().replace('\\', "/"));
                    let Some(rel_s) = rel else {
                        continue;
                    };
                    if rel_s.is_empty() {
                        continue;
                    }
                    buf.push(WatchEventEntry { rel: rel_s, at });
                }
                if buf.len() > MAX_WATCH_EVENTS {
                    buf.drain(0..TRIM_WATCH_EVENTS);
                }
            },
            Config::default(),
        )
        .map_err(|e| format!("watch init failed: {e}"))?;

        watcher
            .watch(dir, RecursiveMode::Recursive)
            .map_err(|e| format!("watch start failed: {e}"))?;

        let mut nid = self.next_id.lock().map_err(|_| "lock poisoned".to_string())?;
        *nid += 1;
        let id = *nid;
        let mut map = self.slots.lock().map_err(|_| "lock poisoned".to_string())?;
        map.insert(
            id,
            WatchSlot {
                _watcher: watcher,
                events,
            },
        );
        Ok(id)
    }

    pub fn poll(&self, id: u64, since_ms: u64) -> Option<Vec<WatchEventEntry>> {
        let map = self.slots.lock().ok()?;
        let slot = map.get(&id)?;
        let buf = slot.events.lock().ok()?;
        let out = buf
            .iter()
            .filter(|e| e.at >= since_ms)
            .cloned()
            .collect();
        Some(out)
    }

    pub fn stop(&self, id: u64) -> bool {
        self.slots
            .lock()
            .ok()
            .and_then(|mut m| m.remove(&id))
            .is_some()
    }

    pub fn stop_all(&self) {
        if let Ok(mut m) = self.slots.lock() {
            m.clear();
        }
    }
}
