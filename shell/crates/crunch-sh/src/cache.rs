use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use ignore::WalkBuilder;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;

use crate::policy::{lexical_clean, strip_verbatim_prefix, AccessPolicy, PathAccess};

pub const MAX_FILE_CACHE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_SINGLE_FILE_BYTES: usize = 512 * 1024;
pub const MAX_TREE_ENTRIES: usize = 50_000;

#[derive(Clone, Debug)]
pub struct TreeEntry {
    pub abs_path: PathBuf,
    pub is_dir: bool,
    pub is_file: bool,
    pub depth: usize,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct CacheStats {
    pub file_hits: u64,
    pub file_misses: u64,
    pub tree_hits: u64,
    pub tree_misses: u64,
    pub file_bytes: usize,
    pub file_count: usize,
    pub tree_entries: usize,
    pub invalidations: u64,
    pub watched_roots: usize,
}

struct FileEntry {
    bytes: Arc<Vec<u8>>,
    mtime: Option<SystemTime>,
    len: u64,
    tick: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct TreeKey {
    root_key: String,
    show_hidden: bool,
    respect_ignore: bool,
}

struct TreeCacheEntry {
    root_key: String,
    entries: Arc<Vec<TreeEntry>>,
    tick: u64,
}

#[derive(Default)]
struct CacheInner {
    tick: u64,
    files: HashMap<String, FileEntry>,
    file_bytes: usize,
    trees: HashMap<TreeKey, TreeCacheEntry>,
    tree_entries: usize,
    watched_roots: HashSet<String>,
    file_hits: u64,
    file_misses: u64,
    tree_hits: u64,
    tree_misses: u64,
    invalidations: u64,
}

fn canonical_best_effort(p: &Path) -> PathBuf {
    let cleaned = strip_verbatim_prefix(&lexical_clean(p));
    if let Ok(c) = fs::canonicalize(&cleaned) {
        return strip_verbatim_prefix(&c);
    }
    let mut cur = cleaned.as_path();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while let Some(name) = cur.file_name() {
        tail.push(name.to_os_string());
        let Some(parent) = cur.parent() else {
            break;
        };
        if parent.as_os_str().is_empty() {
            break;
        }
        if let Ok(canon_parent) = fs::canonicalize(parent) {
            let mut out = strip_verbatim_prefix(&canon_parent);
            for part in tail.into_iter().rev() {
                out.push(part);
            }
            return out;
        }
        cur = parent;
    }
    cleaned
}

fn norm_key(p: &Path) -> String {
    let cleaned = strip_verbatim_prefix(&lexical_clean(p));
    let s = cleaned.to_string_lossy().replace('\\', "/");
    let trimmed = s.trim_end_matches('/');
    #[cfg(windows)]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        if trimmed.is_empty() && s.starts_with('/') {
            "/".to_string()
        } else {
            trimmed.to_string()
        }
    }
}

fn path_is_within(parent_key: &str, child_key: &str) -> bool {
    if parent_key == child_key {
        return true;
    }
    if parent_key == "/" {
        return child_key.starts_with('/');
    }
    child_key
        .strip_prefix(parent_key)
        .is_some_and(|rest| rest.starts_with('/'))
}

impl CacheInner {
    fn next_tick(&mut self) -> u64 {
        self.tick = self.tick.wrapping_add(1);
        self.tick
    }

    fn is_watched(&self, path_key: &str) -> bool {
        self.watched_roots
            .iter()
            .any(|root| path_is_within(root, path_key))
    }

    fn invalidate_key(&mut self, target_key: &str) {
        let mut removed = false;
        let matching_files: Vec<String> = self
            .files
            .keys()
            .filter(|k| path_is_within(target_key, k))
            .cloned()
            .collect();
        for k in matching_files {
            if let Some(entry) = self.files.remove(&k) {
                self.file_bytes = self.file_bytes.saturating_sub(entry.bytes.len());
                removed = true;
            }
        }
        let matching_trees: Vec<TreeKey> = self
            .trees
            .iter()
            .filter(|(_, v)| {
                path_is_within(&v.root_key, target_key) || path_is_within(target_key, &v.root_key)
            })
            .map(|(k, _)| k.clone())
            .collect();
        for k in matching_trees {
            if let Some(entry) = self.trees.remove(&k) {
                self.tree_entries = self.tree_entries.saturating_sub(entry.entries.len());
                removed = true;
            }
        }
        if removed {
            self.invalidations += 1;
        }
    }

    fn clear(&mut self) {
        self.files.clear();
        self.file_bytes = 0;
        self.trees.clear();
        self.tree_entries = 0;
        self.invalidations += 1;
    }

    fn insert_file(&mut self, key: String, bytes: Arc<Vec<u8>>, mtime: Option<SystemTime>, len: u64) {
        if bytes.len() > MAX_SINGLE_FILE_BYTES {
            return;
        }
        if let Some(old) = self.files.remove(&key) {
            self.file_bytes = self.file_bytes.saturating_sub(old.bytes.len());
        }
        while self.file_bytes + bytes.len() > MAX_FILE_CACHE_BYTES && !self.files.is_empty() {
            if let Some(oldest_key) = self
                .files
                .iter()
                .min_by_key(|(_, e)| e.tick)
                .map(|(k, _)| k.clone())
            {
                if let Some(evicted) = self.files.remove(&oldest_key) {
                    self.file_bytes = self.file_bytes.saturating_sub(evicted.bytes.len());
                }
            } else {
                break;
            }
        }
        let tick = self.next_tick();
        self.file_bytes += bytes.len();
        self.files.insert(
            key,
            FileEntry {
                bytes,
                mtime,
                len,
                tick,
            },
        );
    }

    fn insert_tree(&mut self, key: TreeKey, entries: Arc<Vec<TreeEntry>>) {
        if entries.len() > MAX_TREE_ENTRIES {
            return;
        }
        if let Some(old) = self.trees.remove(&key) {
            self.tree_entries = self.tree_entries.saturating_sub(old.entries.len());
        }
        while self.tree_entries + entries.len() > MAX_TREE_ENTRIES && !self.trees.is_empty() {
            if let Some(oldest_key) = self
                .trees
                .iter()
                .min_by_key(|(_, e)| e.tick)
                .map(|(k, _)| k.clone())
            {
                if let Some(evicted) = self.trees.remove(&oldest_key) {
                    self.tree_entries = self.tree_entries.saturating_sub(evicted.entries.len());
                }
            } else {
                break;
            }
        }
        let tick = self.next_tick();
        let root_key = key.root_key.clone();
        self.tree_entries += entries.len();
        self.trees.insert(
            key,
            TreeCacheEntry {
                root_key,
                entries,
                tick,
            },
        );
    }
}

pub struct WorkspaceCache {
    inner: Arc<Mutex<CacheInner>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
}

impl WorkspaceCache {
    pub fn new() -> Arc<Self> {
        let inner = Arc::new(Mutex::new(CacheInner::default()));
        let inner_cb = Arc::clone(&inner);
        let watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            let keys: Option<Vec<String>> = match res {
                Ok(ev) => {
                    if matches!(ev.kind, EventKind::Access(_)) {
                        return;
                    }
                    if ev.paths.is_empty() {
                        None
                    } else {
                        let mut out = Vec::with_capacity(ev.paths.len() * 2);
                        for p in &ev.paths {
                            let raw_k = norm_key(p);
                            let canon_k = norm_key(&canonical_best_effort(p));
                            out.push(raw_k.clone());
                            if canon_k != raw_k {
                                out.push(canon_k);
                            }
                        }
                        Some(out)
                    }
                }
                Err(_) => None,
            };
            let Ok(mut guard) = inner_cb.lock() else {
                return;
            };
            match keys {
                Some(list) => {
                    for k in list {
                        guard.invalidate_key(&k);
                    }
                }
                None => guard.clear(),
            }
        })
        .ok();
        Arc::new(Self {
            inner,
            watcher: Mutex::new(watcher),
        })
    }

    fn ensure_watched(&self, dir: &Path) {
        let canon = canonical_best_effort(dir);
        if !canon.is_dir() {
            return;
        }
        let key = norm_key(&canon);
        {
            let Ok(guard) = self.inner.lock() else {
                return;
            };
            if guard.is_watched(&key) {
                return;
            }
        }
        let Ok(mut w_guard) = self.watcher.lock() else {
            return;
        };
        let Some(watcher) = w_guard.as_mut() else {
            return;
        };
        if watcher.watch(&canon, RecursiveMode::Recursive).is_ok() {
            if let Ok(mut guard) = self.inner.lock() {
                guard.watched_roots.insert(key);
            }
        }
    }

    fn watch_root_for(&self, path: &Path, policy: &AccessPolicy) {
        let fast_key = norm_key(path);
        if let Ok(guard) = self.inner.lock() {
            if guard.is_watched(&fast_key) {
                return;
            }
        }
        let p_canon = canonical_best_effort(path);
        let p_key = norm_key(&p_canon);
        if let Some(ref ws) = policy.workspace {
            let ws_canon = canonical_best_effort(ws);
            let ws_key = norm_key(&ws_canon);
            if path_is_within(&ws_key, &p_key) && policy.is_cacheable_path(&ws_canon) {
                self.ensure_watched(&ws_canon);
                return;
            }
        }
        let dir = if p_canon.is_dir() {
            p_canon.as_path()
        } else {
            p_canon.parent().unwrap_or(p_canon.as_path())
        };
        if policy.is_cacheable_path(dir) {
            self.ensure_watched(dir);
        }
    }

    pub fn read_file(&self, path: &Path, policy: &AccessPolicy) -> Result<Arc<Vec<u8>>, String> {
        let clean = policy.check_abs_path(path, PathAccess::Read)?;
        if !policy.is_cacheable_path(&clean) {
            let raw = fs::read(&clean)
                .map_err(|e| format!("failed to read {}: {e}", clean.display()))?;
            return Ok(Arc::new(raw));
        }

        self.watch_root_for(&clean, policy);
        let key = norm_key(&clean);

        {
            if let Ok(mut guard) = self.inner.lock() {
                let watched = guard.is_watched(&key);
                let hit_data = guard.files.get(&key).map(|e| (Arc::clone(&e.bytes), e.mtime, e.len));
                if let Some((bytes, mtime, len)) = hit_data {
                    let valid = if watched {
                        true
                    } else {
                        fs::metadata(&clean)
                            .map(|m| m.len() == len && m.modified().ok() == mtime)
                            .unwrap_or(false)
                    };
                    if valid {
                        let tick = guard.next_tick();
                        if let Some(entry) = guard.files.get_mut(&key) {
                            entry.tick = tick;
                        }
                        guard.file_hits += 1;
                        return Ok(bytes);
                    }
                    guard.invalidate_key(&key);
                }
                guard.file_misses += 1;
            }
        }

        let meta = fs::metadata(&clean).ok();
        let raw = fs::read(&clean)
            .map_err(|e| format!("failed to read {}: {e}", clean.display()))?;
        let arc = Arc::new(raw);
        if arc.len() <= MAX_SINGLE_FILE_BYTES && policy.is_cacheable_path(&clean) {
            if let Ok(mut guard) = self.inner.lock() {
                let len = meta.as_ref().map(|m| m.len()).unwrap_or(arc.len() as u64);
                let mtime = meta.and_then(|m| m.modified().ok());
                guard.insert_file(key, Arc::clone(&arc), mtime, len);
            }
        }
        Ok(arc)
    }

    pub fn walk_tree(
        &self,
        root: &Path,
        show_hidden: bool,
        respect_ignore: bool,
        policy: &AccessPolicy,
    ) -> Result<Arc<Vec<TreeEntry>>, String> {
        let clean = policy.check_abs_path(root, PathAccess::List)?;
        let cacheable = policy.is_cacheable_path(&clean);
        if cacheable {
            self.watch_root_for(&clean, policy);
        }
        let tkey = TreeKey {
            root_key: norm_key(&clean),
            show_hidden,
            respect_ignore,
        };

        if cacheable {
            if let Ok(mut guard) = self.inner.lock() {
                let watched = guard.is_watched(&tkey.root_key);
                if watched {
                    if let Some(existing) = guard.trees.get(&tkey).map(|e| Arc::clone(&e.entries)) {
                        let tick = guard.next_tick();
                        if let Some(entry) = guard.trees.get_mut(&tkey) {
                            entry.tick = tick;
                        }
                        guard.tree_hits += 1;
                        return Ok(existing);
                    }
                }
                guard.tree_misses += 1;
            }
        }

        let mut wb = WalkBuilder::new(&clean);
        wb.hidden(!show_hidden)
            .git_ignore(respect_ignore)
            .git_global(respect_ignore)
            .git_exclude(respect_ignore)
            .ignore(respect_ignore)
            .follow_links(false);

        let mut entries = Vec::new();
        for dent in wb.build().flatten() {
            if dent.depth() == 0 {
                continue;
            }
            let p = dent.path();
            if policy.is_key_path(p) || !policy.is_cacheable_path(p) {
                continue;
            }
            let ft = dent.file_type();
            let is_dir = ft.as_ref().is_some_and(|t| t.is_dir());
            let is_file = ft.as_ref().is_some_and(|t| t.is_file());
            entries.push(TreeEntry {
                abs_path: p.to_path_buf(),
                is_dir,
                is_file,
                depth: dent.depth(),
            });
            if entries.len() >= MAX_TREE_ENTRIES {
                break;
            }
        }

        let arc = Arc::new(entries);
        if cacheable && arc.len() < MAX_TREE_ENTRIES {
            if let Ok(mut guard) = self.inner.lock() {
                if guard.is_watched(&tkey.root_key) {
                    guard.insert_tree(tkey, Arc::clone(&arc));
                }
            }
        }
        Ok(arc)
    }

    pub fn invalidate_path(&self, path: &Path) {
        let raw_key = norm_key(path);
        let canon_key = norm_key(&canonical_best_effort(path));
        if let Ok(mut guard) = self.inner.lock() {
            guard.invalidate_key(&raw_key);
            if canon_key != raw_key {
                guard.invalidate_key(&canon_key);
            }
        }
    }

    pub fn invalidate_under(&self, dir: &Path) {
        self.invalidate_path(dir);
    }

    pub fn stats(&self) -> CacheStats {
        let Ok(guard) = self.inner.lock() else {
            return CacheStats::default();
        };
        CacheStats {
            file_hits: guard.file_hits,
            file_misses: guard.file_misses,
            tree_hits: guard.tree_hits,
            tree_misses: guard.tree_misses,
            file_bytes: guard.file_bytes,
            file_count: guard.files.len(),
            tree_entries: guard.tree_entries,
            invalidations: guard.invalidations,
            watched_roots: guard.watched_roots.len(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use std::time::Duration;

    fn test_temp_dir(name: &str) -> PathBuf {
        let base = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join(format!("crunch_sh_cache_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn cache_hits_invalidate_on_external_write_and_never_caches_key_files() {
        let dir = test_temp_dir("basic");
        let ws = dir.join("ws");
        let data = dir.join(".crunch-code");
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&data).unwrap();
        let f = ws.join("a.txt");
        let key = data.join("config.json");
        fs::write(&f, "hello v1\n").unwrap();
        fs::write(&key, "{\"apiKey\":\"secret\"}\n").unwrap();

        let policy = AccessPolicy {
            workspace: Some(ws.clone()),
            off_limits: vec![data.clone()],
            allow_keys: true, // even with allow_keys, key files must NEVER enter cache
            ..Default::default()
        };

        let cache = WorkspaceCache::new();
        let b1 = cache.read_file(&f, &policy).unwrap();
        assert_eq!(&*b1, b"hello v1\n");
        let b2 = cache.read_file(&f, &policy).unwrap();
        assert_eq!(&*b2, b"hello v1\n");
        assert!(cache.stats().file_hits >= 1);

        // Key file read works (allow_keys=true) but NEVER enters cache.
        let before_count = cache.stats().file_count;
        let kb = cache.read_file(&key, &policy).unwrap();
        assert!(String::from_utf8_lossy(&kb).contains("secret"));
        assert_eq!(cache.stats().file_count, before_count);

        // External write invalidates cache automatically via OS watcher.
        fs::write(&f, "hello v2\n").unwrap();
        let mut saw_v2 = false;
        for _ in 0..40 {
            let b3 = cache.read_file(&f, &policy).unwrap();
            if &*b3 == b"hello v2\n" {
                saw_v2 = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(saw_v2, "cache should invalidate automatically on external write");

        // Explicit invalidation works synchronously.
        fs::write(&f, "hello v3\n").unwrap();
        cache.invalidate_path(&f);
        let b4 = cache.read_file(&f, &policy).unwrap();
        assert_eq!(&*b4, b"hello v3\n");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn canonical_best_effort_handles_deleted_and_nested_missing_paths() {
        let dir = test_temp_dir("canon_deleted");
        let ws = dir.join("ws");
        fs::create_dir_all(&ws).unwrap();
        let ws_canon = strip_verbatim_prefix(&fs::canonicalize(&ws).unwrap());

        let ghost = ws.join("missing_sub").join("deleted.txt");
        let resolved = canonical_best_effort(&ghost);
        assert_eq!(
            norm_key(&resolved),
            norm_key(&ws_canon.join("missing_sub").join("deleted.txt"))
        );

        let f = ws.join("gone.txt");
        fs::write(&f, "temp data\n").unwrap();
        let policy = AccessPolicy {
            workspace: Some(ws.clone()),
            ..Default::default()
        };
        let cache = WorkspaceCache::new();
        assert_eq!(&*cache.read_file(&f, &policy).unwrap(), b"temp data\n");
        assert_eq!(cache.stats().file_count, 1);

        // Delete the file before explicit invalidation: canonical_best_effort walks up to parent.
        fs::remove_file(&f).unwrap();
        cache.invalidate_path(&f);
        assert_eq!(cache.stats().file_count, 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn invalidate_path_and_watch_root_work_across_symlinked_paths() {
        use std::os::unix::fs::symlink;

        let dir = test_temp_dir("symlink_inv");
        let real_ws = dir.join("real_ws");
        let link_ws = dir.join("link_ws");
        fs::create_dir_all(&real_ws).unwrap();
        symlink(&real_ws, &link_ws).unwrap();

        let real_f = real_ws.join("note.txt");
        let link_f = link_ws.join("note.txt");
        fs::write(&real_f, "v1\n").unwrap();

        let policy = AccessPolicy {
            workspace: Some(link_ws.clone()),
            ..Default::default()
        };
        let cache = WorkspaceCache::new();
        assert_eq!(&*cache.read_file(&link_f, &policy).unwrap(), b"v1\n");
        assert_eq!(&*cache.read_file(&real_f, &policy).unwrap(), b"v1\n");
        assert!(cache.stats().file_hits >= 1);

        // Invalidate using the symlinked path: must drop the canonicalized cache entry.
        fs::write(&real_f, "v2\n").unwrap();
        cache.invalidate_path(&link_f);
        assert_eq!(&*cache.read_file(&link_f, &policy).unwrap(), b"v2\n");

        // Deleting through real path and invalidating through symlinked path also clears cache.
        fs::remove_file(&real_f).unwrap();
        cache.invalidate_path(&link_f);
        assert_eq!(cache.stats().file_count, 0);

        let _ = fs::remove_dir_all(&dir);
    }
}
