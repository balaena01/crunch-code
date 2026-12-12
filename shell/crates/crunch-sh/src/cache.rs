use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

use crunch_proc::AbortHandle;
use ignore::WalkBuilder;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;

use crate::policy::{lexical_clean, strip_verbatim_prefix, AccessPolicy, PathAccess};

pub const MAX_FILE_CACHE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_SINGLE_FILE_BYTES: usize = 512 * 1024;
pub const MAX_TREE_ENTRIES: usize = 50_000;
// Byte and entry budgets alone do not limit empty files or empty trees.
const MAX_CACHED_FILES: usize = 16_384;
const MAX_CACHED_TREES: usize = 128;
const MAX_WATCHED_ROOTS: usize = 64;

#[derive(Clone, Debug)]
pub struct TreeEntry {
    pub abs_path: PathBuf,
    pub is_dir: bool,
    pub is_file: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct CacheStats {
    pub file_hits: u64,
    pub parent_reuses: u64,
    pub file_misses: u64,
    pub tree_hits: u64,
    pub tree_misses: u64,
    pub file_bytes: usize,
    pub literal_index_bytes: usize,
    pub literal_skips: u64,
    pub file_count: usize,
    pub tree_entries: usize,
    pub invalidations: u64,
    pub watched_roots: usize,
}

struct FileEntry {
    bytes: Arc<Vec<u8>>,
    literals: Option<Arc<OnceLock<Trigrams>>>,
    mtime: Option<SystemTime>,
    len: u64,
    tick: u64,
}

// A 512-byte membership filter only for hot files >= 8 KiB. The 64 MiB file
// cache bounds the bitsets to 4 MiB. Eviction and invalidation drop them together.
struct Trigrams([u64; 64]);

impl Trigrams {
    fn bit(bytes: &[u8]) -> (usize, u64) {
        let key = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], 0]);
        let index = (key.wrapping_mul(0x9e37_79b1) >> 20) as usize;
        (index / 64, 1 << (index % 64))
    }

    fn new(bytes: &[u8]) -> Self {
        let mut bits = [0u64; 64];
        for chunk in bytes.windows(3) {
            let (word, mask) = Self::bit(chunk);
            bits[word] |= mask;
        }
        Self(bits)
    }

    fn may_contain(&self, needle: &[u8]) -> bool {
        // Checking a subset bounds the cost for long literals. Every candidate is
        // still verified by grep-searcher, including collisions and word boundaries.
        needle.windows(3).take(64).all(|chunk| {
            let (word, mask) = Self::bit(chunk);
            self.0[word] & mask != 0
        })
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct TreeOptions {
    pub show_hidden: bool,
    pub respect_ignore: bool,
    pub max_depth: Option<usize>,
    pub skip_dirs: Vec<String>,
    pub exclusions: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct TreeKey {
    root_key: String,
    options: TreeOptions,
    // A resident process can serve callers with different exclusions.
    off_limits: Vec<PathBuf>,
    exceptions: Vec<PathBuf>,
    key_files: Vec<String>,
}

#[derive(Default)]
struct TreeSnapshot {
    entries: Vec<TreeEntry>,
    // File content changes are checked separately. These stamps cover membership
    // changes while a create/remove/rename event is still in the OS notification queue.
    stamps: Vec<(PathBuf, SystemTime, u64)>,
}

impl TreeSnapshot {
    fn len(&self) -> usize {
        self.entries.len()
    }

    fn record_dir(&mut self, dir: &Path, respect_ignore: bool) -> std::io::Result<()> {
        let meta = fs::metadata(dir)?;
        self.stamps
            .push((dir.to_owned(), meta.modified()?, meta.len()));
        if respect_ignore {
            for name in [".ignore", ".gitignore"] {
                let file = dir.join(name);
                match fs::metadata(&file) {
                    Ok(meta) => self.stamps.push((file, meta.modified()?, meta.len())),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e),
                }
            }
        }
        Ok(())
    }

    fn current(&self, abort: &AbortHandle) -> bool {
        self.stamps.iter().all(|(path, time, len)| {
            !abort.is_aborted()
                && fs::metadata(path)
                    .is_ok_and(|meta| meta.len() == *len && meta.modified().ok() == Some(*time))
        })
    }
}

struct TreeCacheEntry {
    root_key: String,
    entries: Arc<TreeSnapshot>,
    tick: u64,
}

#[derive(Default)]
struct CacheInner {
    tick: u64,
    generation: u64,
    files: BTreeMap<String, FileEntry>,
    file_lru: BTreeMap<u64, String>,
    file_bytes: usize,
    trees: HashMap<TreeKey, TreeCacheEntry>,
    tree_entries: usize,
    watched_roots: VecDeque<(String, PathBuf)>,
    file_hits: u64,
    parent_reuses: u64,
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
    key_from_clean_path(&cleaned)
}

// Paths returned by check_for_cache are already canonical and prefix-stripped.
// Avoid walking and allocating all their components again for each lookup.
fn key_from_clean_path(cleaned: &Path) -> String {
    #[cfg(windows)]
    let s = cleaned.to_string_lossy().replace('\\', "/");
    #[cfg(not(windows))]
    let s = cleaned.to_string_lossy();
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
            .any(|(root, _)| path_is_within(root, path_key))
    }

    fn remove_file(&mut self, key: &str) -> bool {
        let Some(entry) = self.files.remove(key) else {
            return false;
        };
        self.file_lru.remove(&entry.tick);
        self.file_bytes -= entry.bytes.len();
        true
    }

    fn touch_file(&mut self, key: &str) {
        let tick = self.next_tick();
        if let Some(entry) = self.files.get_mut(key) {
            if let Some(name) = self.file_lru.remove(&entry.tick) {
                self.file_lru.insert(tick, name);
            }
            entry.tick = tick;
        }
    }

    fn invalidate_key(&mut self, target_key: &str) {
        // Even an empty cache can have a read or a walk in flight.
        self.generation = self.generation.wrapping_add(1);
        let mut removed = self.remove_file(target_key);
        // All descendants of this directory form a contiguous range.
        let prefix = format!("{}/", target_key.trim_end_matches('/'));
        let matching_files: Vec<_> = self
            .files
            .range(prefix.clone()..)
            .take_while(|(k, _)| k.starts_with(&prefix))
            .map(|(k, _)| k.clone())
            .collect();
        for k in matching_files {
            removed |= self.remove_file(&k);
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

    fn invalidate_data(&mut self, key: &str) {
        // Content-only updates do not change directory membership, except ignore rules.
        let file_name = key.rsplit('/').next().unwrap_or("");
        if matches!(
            file_name,
            ".ignore" | ".gitignore" | ".git" | "exclude" | ".rgignore"
        ) {
            self.invalidate_key(key);
        } else {
            self.generation = self.generation.wrapping_add(1);
            if self.remove_file(key) {
                self.invalidations += 1;
            }
        }
    }

    fn clear(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.files.clear();
        self.file_lru.clear();
        self.file_bytes = 0;
        self.trees.clear();
        self.tree_entries = 0;
        self.invalidations += 1;
    }

    fn insert_file(
        &mut self,
        key: String,
        bytes: Arc<Vec<u8>>,
        mtime: Option<SystemTime>,
        len: u64,
    ) {
        if bytes.len() > MAX_SINGLE_FILE_BYTES {
            return;
        }
        self.remove_file(&key);
        while self.file_bytes + bytes.len() > MAX_FILE_CACHE_BYTES
            || self.files.len() >= MAX_CACHED_FILES
        {
            let Some((_, oldest_key)) = self.file_lru.pop_first() else {
                break;
            };
            self.remove_file(&oldest_key);
        }
        let tick = self.next_tick();
        self.file_bytes += bytes.len();
        self.file_lru.insert(tick, key.clone());
        self.files.insert(
            key,
            FileEntry {
                bytes,
                literals: None,
                mtime,
                len,
                tick,
            },
        );
    }

    fn insert_tree(&mut self, key: TreeKey, entries: Arc<TreeSnapshot>) {
        if entries.len() > MAX_TREE_ENTRIES {
            return;
        }
        if let Some(old) = self.trees.remove(&key) {
            self.tree_entries = self.tree_entries.saturating_sub(old.entries.len());
        }
        while self.tree_entries + entries.len() > MAX_TREE_ENTRIES
            || self.trees.len() >= MAX_CACHED_TREES
        {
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

pub enum SearchInput {
    Bytes(Arc<Vec<u8>>),
    Stream(Box<dyn std::io::Read>),
    KnownAbsent,
}

enum FileLookup {
    Hit(SearchInput),
    Miss(Option<u64>),
}

#[cfg(windows)]
mod windows;

pub struct WorkspaceCache {
    inner: Arc<Mutex<CacheInner>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    tree_limit: usize,
    literal_skips: AtomicU64,
}

impl WorkspaceCache {
    pub fn new() -> Arc<Self> {
        let inner = Arc::new(Mutex::new(CacheInner::default()));
        let inner_cb = Arc::clone(&inner);
        let watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            let data_only = res.as_ref().is_ok_and(|ev| {
                matches!(
                    ev.kind,
                    EventKind::Modify(notify::event::ModifyKind::Data(_))
                )
            });
            let keys: Option<Vec<String>> = match res {
                Ok(ev) if !ev.need_rescan() => {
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
                _ => None,
            };
            let Ok(mut guard) = inner_cb.lock() else {
                return;
            };
            match keys {
                Some(list) => {
                    for k in list {
                        if data_only {
                            guard.invalidate_data(&k);
                        } else {
                            guard.invalidate_key(&k);
                        }
                    }
                }
                None => guard.clear(),
            }
        })
        .ok();
        Arc::new(Self {
            inner,
            watcher: Mutex::new(watcher),
            tree_limit: MAX_TREE_ENTRIES,
            literal_skips: AtomicU64::new(0),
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
        // Serialize registrations, but never hold the cache lock while calling notify.
        let evicted = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            if guard.is_watched(&key) {
                return;
            }
            if guard.watched_roots.len() >= MAX_WATCHED_ROOTS {
                guard.watched_roots.pop_front().map(|(old, dir)| {
                    guard.invalidate_key(&old);
                    dir
                })
            } else {
                None
            }
        };
        if let Some(old) = evicted {
            let _ = watcher.unwatch(&old);
        }
        if watcher.watch(&canon, RecursiveMode::Recursive).is_ok() {
            if let Ok(mut guard) = self.inner.lock() {
                guard.watched_roots.push_back((key, canon));
            }
        }
    }

    fn watch_root_for(&self, path: &Path, key: &str, policy: &AccessPolicy) {
        if let Ok(guard) = self.inner.lock() {
            if guard.is_watched(key) {
                return;
            }
        }
        if let Some(ref ws) = policy.workspace {
            let ws_canon = canonical_best_effort(ws);
            let ws_key = norm_key(&ws_canon);
            if path_is_within(&ws_key, key) && policy.is_cacheable_path(&ws_canon) {
                self.ensure_watched(&ws_canon);
                return;
            }
        }
        let dir = if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        };
        if policy.is_cacheable_path(dir) {
            self.ensure_watched(dir);
        }
    }

    pub fn read_file(&self, path: &Path, policy: &AccessPolicy) -> Result<Arc<Vec<u8>>, String> {
        match self.load_input(path, policy, false, None)? {
            SearchInput::Bytes(bytes) => Ok(bytes),
            _ => unreachable!("buffered reads always return bytes"),
        }
    }

    pub fn search_input(
        &self,
        path: &Path,
        policy: &AccessPolicy,
        literal: Option<&str>,
    ) -> Result<SearchInput, String> {
        self.load_input(path, policy, true, literal)
    }

    pub fn search_files<'a>(
        &'a self,
        policy: &'a AccessPolicy,
        literal: Option<&'a str>,
    ) -> impl FnMut(&Path) -> Result<SearchInput, String> + 'a {
        #[cfg(windows)]
        let mut siblings = self
            .inner
            .lock()
            .is_ok_and(|cache| !cache.files.is_empty())
            .then(windows::Siblings::default);
        move |path| {
            #[cfg(windows)]
            if let Some(siblings) = siblings.as_mut() {
                let key = key_from_clean_path(path);
                // Membership is only a hint. Release the lock before I/O or another lookup.
                let registered = self
                    .inner
                    .lock()
                    .is_ok_and(|cache| cache.files.contains_key(&key));
                if !registered {
                    return self.search_input(path, policy, literal);
                }
                if let Some(meta) = siblings.metadata(path, policy) {
                    if let FileLookup::Hit(hit) = self.lookup_file(&key, Some(&meta), literal, true)
                    {
                        return Ok(hit);
                    }
                }
            }
            // All reads, including stale hits and streams, resolve the full path.
            self.search_input(path, policy, literal)
        }
    }

    fn lookup_file(
        &self,
        key: &str,
        meta: Option<&fs::Metadata>,
        literal: Option<&str>,
        reused_parent: bool,
    ) -> FileLookup {
        let Ok(mut guard) = self.inner.lock() else {
            return FileLookup::Miss(None);
        };
        let entry = guard.files.get_mut(key);
        let present = entry.is_some();
        let Some(entry) = entry.filter(|entry| {
            meta.is_some_and(|m| {
                entry.mtime.is_some() && m.len() == entry.len && m.modified().ok() == entry.mtime
            })
        }) else {
            // Only the fully resolved lookup can evict or count a miss. Take
            // the generation under the same lock so a later save prevents insertion.
            if !reused_parent {
                if present {
                    guard.invalidate_key(key);
                }
                guard.file_misses += 1;
            }
            return FileLookup::Miss(Some(guard.generation));
        };
        let bytes = Arc::clone(&entry.bytes);
        let index = literal
            .filter(|s| {
                s.len() >= 3 && !s.contains(['\n', '\r', '\u{fffd}'])
                    && bytes.len() >= 8192
                    // BOM-based transcoding can introduce bytes absent from the raw input.
                    && !bytes.starts_with(b"\xff\xfe") && !bytes.starts_with(b"\xfe\xff")
            })
            .map(|s| (entry.literals.get_or_insert_with(Arc::default).clone(), s));
        guard.touch_file(key);
        guard.file_hits += 1;
        guard.parent_reuses += u64::from(reused_parent);
        drop(guard);
        if let Some((index, needle)) = index {
            let bits = index.get_or_init(|| Trigrams::new(&bytes));
            if !bits.may_contain(needle.as_bytes()) {
                self.literal_skips.fetch_add(1, Ordering::Relaxed);
                return FileLookup::Hit(SearchInput::KnownAbsent);
            }
        }
        FileLookup::Hit(SearchInput::Bytes(bytes))
    }

    fn load_input(
        &self,
        path: &Path,
        policy: &AccessPolicy,
        stream_large: bool,
        literal: Option<&str>,
    ) -> Result<SearchInput, String> {
        // Check metadata outside the shared lock, including on watched roots. A
        // notification may not have arrived yet when searching immediately after a save.
        let (clean, cacheable) = policy.check_for_cache(path, PathAccess::Read)?;
        let meta = fs::metadata(&clean).ok();
        if stream_large
            && meta
                .as_ref()
                .is_some_and(|m| m.len() > MAX_SINGLE_FILE_BYTES as u64)
        {
            let file = fs::File::open(&clean)
                .map_err(|e| format!("failed to open {}: {e}", clean.display()))?;
            return Ok(SearchInput::Stream(Box::new(file)));
        }
        if clean.to_str().is_none() || !cacheable {
            let raw =
                fs::read(&clean).map_err(|e| format!("failed to read {}: {e}", clean.display()))?;
            return Ok(SearchInput::Bytes(Arc::new(raw)));
        }

        let key = key_from_clean_path(&clean);
        let generation = match self.lookup_file(&key, meta.as_ref(), literal, false) {
            FileLookup::Hit(hit) => return Ok(hit),
            FileLookup::Miss(generation) => generation,
        };

        // Only a miss can need a new watch. Evicting a root invalidates its files.
        self.watch_root_for(&clean, &key, policy);
        let raw =
            fs::read(&clean).map_err(|e| format!("failed to read {}: {e}", clean.display()))?;
        let arc = Arc::new(raw);
        if arc.len() <= MAX_SINGLE_FILE_BYTES && policy.is_cacheable_path(&clean) {
            if let Ok(mut guard) = self.inner.lock() {
                let len = meta.as_ref().map(|m| m.len()).unwrap_or(arc.len() as u64);
                let mtime = meta.and_then(|m| m.modified().ok());
                if generation == Some(guard.generation) {
                    guard.insert_file(key, Arc::clone(&arc), mtime, len);
                }
            }
        }
        Ok(SearchInput::Bytes(arc))
    }

    /// Visit all eligible entries. The cache budget must never limit search results.
    /// A partial traversal (cancel, read error or early stop) is never cached.
    pub fn walk_tree(
        &self,
        root: &Path,
        options: &TreeOptions,
        policy: &AccessPolicy,
        abort: &AbortHandle,
        mut visit: impl FnMut(&TreeEntry) -> bool,
    ) -> Result<(), String> {
        let (clean, permitted) = policy.check_for_cache(root, PathAccess::List)?;
        if !clean.is_dir() {
            return Err("search root is not a directory or does not exist".into());
        }
        let cacheable = clean.to_str().is_some() && permitted;
        let root_key = key_from_clean_path(&clean);
        if cacheable {
            self.watch_root_for(&clean, &root_key, policy);
        }
        let tkey = TreeKey {
            root_key,
            options: options.clone(),
            off_limits: policy.off_limits.clone(),
            exceptions: policy.off_limits_except.clone(),
            key_files: policy.key_files.clone(),
        };
        let mut generation = None;
        let mut snapshot = None;
        if cacheable {
            if let Ok(mut guard) = self.inner.lock() {
                if guard.is_watched(&tkey.root_key) {
                    generation = Some(guard.generation);
                    let tick = guard.next_tick();
                    if let Some(entry) = guard.trees.get_mut(&tkey) {
                        entry.tick = tick;
                        snapshot = Some(Arc::clone(&entry.entries));
                    }
                }
            }
        }
        // No filesystem calls under the cache mutex.
        if snapshot.as_ref().is_some_and(|s| !s.current(abort)) {
            snapshot = None;
            if let Ok(mut guard) = self.inner.lock() {
                guard.invalidate_key(&tkey.root_key);
                generation = Some(guard.generation);
            }
        }
        if cacheable {
            if let Ok(mut guard) = self.inner.lock() {
                if generation != Some(guard.generation) {
                    snapshot = None;
                }
                if snapshot.is_some() {
                    guard.tree_hits += 1;
                } else {
                    guard.tree_misses += 1;
                }
            }
        }
        if let Some(snapshot) = snapshot {
            for entry in &snapshot.entries {
                if abort.is_aborted() {
                    return Err("search cancelled".into());
                }
                if !visit(entry) {
                    break;
                }
            }
            return Ok(());
        }

        let mut wb = WalkBuilder::new(&clean);
        let respect = options.respect_ignore;
        wb.hidden(!options.show_hidden)
            .git_ignore(respect)
            .git_global(respect)
            .git_exclude(respect)
            .ignore(respect)
            .max_depth(options.max_depth)
            .follow_links(false)
            .sort_by_file_name(|a, b| a.cmp(b));
        if !options.exclusions.is_empty() {
            let mut builder = ignore::overrides::OverrideBuilder::new(&clean);
            for glob in &options.exclusions {
                builder
                    .add(&format!("!{glob}"))
                    .map_err(|e| format!("invalid exclusion: {e}"))?;
            }
            wb.overrides(builder.build().map_err(|e| e.to_string())?);
        }
        if !options.skip_dirs.is_empty() {
            let skip = options.skip_dirs.clone();
            wb.filter_entry(move |e| {
                e.depth() == 0
                    || !e.file_type().is_some_and(|t| t.is_dir())
                    || !skip.iter().any(|name| e.file_name() == name.as_str())
            });
        }

        let mut entries = generation.map(|_| TreeSnapshot::default());
        if entries
            .as_mut()
            .is_some_and(|s| s.record_dir(&clean, respect).is_err())
        {
            entries = None;
        }
        let mut errors = 0usize;
        for item in wb.build() {
            if abort.is_aborted() {
                return Err("search cancelled".into());
            }
            let Ok(dent) = item else {
                errors += 1;
                continue;
            };
            if dent.error().is_some() {
                errors += 1;
            }
            if dent.depth() == 0 || !policy.is_cacheable_path(dent.path()) {
                continue;
            }
            let ft = dent.file_type();
            let entry = TreeEntry {
                abs_path: dent.path().to_path_buf(),
                is_dir: ft.is_some_and(|t| t.is_dir()),
                is_file: ft.is_some_and(|t| t.is_file()),
            };
            if !visit(&entry) {
                entries = None;
                break;
            }
            if let Some(saved) = &mut entries {
                if saved.len() < self.tree_limit
                    && (!entry.is_dir || saved.record_dir(&entry.abs_path, respect).is_ok())
                {
                    saved.entries.push(entry);
                } else {
                    // Drop the incomplete snapshot, not the rest of the walk.
                    entries = None;
                }
            }
        }
        if errors != 0 {
            return Err(format!(
                "incomplete search: {errors} directory or ignore-file errors"
            ));
        }
        if let (Some(saved), Ok(mut guard)) = (entries, self.inner.lock()) {
            if generation == Some(guard.generation) && guard.is_watched(&tkey.root_key) {
                guard.insert_tree(tkey, Arc::new(saved));
            }
        }
        Ok(())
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
            parent_reuses: guard.parent_reuses,
            file_misses: guard.file_misses,
            tree_hits: guard.tree_hits,
            tree_misses: guard.tree_misses,
            file_bytes: guard.file_bytes,
            literal_index_bytes: guard
                .files
                .values()
                .filter(|e| e.literals.is_some())
                .count()
                * std::mem::size_of::<Trigrams>(),
            literal_skips: self.literal_skips.load(Ordering::Relaxed),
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
    fn sh_plus_lru_and_content_invalidation_are_bounded() {
        let mut cache = CacheInner::default();
        for name in ["root/a", "root/b", "root/c", "root-2/a"] {
            cache.insert_file(name.to_string(), Arc::new(vec![0; 10]), None, 10);
        }
        cache.touch_file("root/a");
        assert_eq!(cache.file_lru.first_key_value().unwrap().1, "root/b");
        let key = TreeKey {
            root_key: "root".into(),
            options: TreeOptions {
                respect_ignore: true,
                ..Default::default()
            },
            off_limits: vec![],
            exceptions: vec![],
            key_files: vec![],
        };
        cache.insert_tree(key, Arc::new(TreeSnapshot::default()));
        cache.invalidate_data("root/b");
        assert_eq!(cache.trees.len(), 1);
        assert_eq!(cache.file_bytes, 30);
        cache.invalidate_data("root/.gitignore");
        assert!(cache.trees.is_empty());
        cache.invalidate_key("root");
        assert_eq!(cache.file_bytes, 10);
        assert_eq!(cache.file_lru.len(), 1);
        assert!(cache.files.contains_key("root-2/a"));
        cache.clear();
        assert!(cache.file_lru.is_empty());
    }

    #[test]
    fn sh_plus_tree_checks_nested_changes_before_watch_delivery() {
        let dir = test_temp_dir("tree_changes");
        let sub = dir.join("nested");
        fs::create_dir(&sub).unwrap();
        fs::write(sub.join("old"), "first").unwrap();
        fs::write(sub.join(".ignore"), "hidden\n").unwrap();
        let cache = WorkspaceCache::new();
        // Simulate queued notifications without relying on the OS delivery schedule.
        cache
            .inner
            .lock()
            .unwrap()
            .watched_roots
            .push_back((norm_key(&canonical_best_effort(&dir)), dir.clone()));
        let options = TreeOptions {
            respect_ignore: true,
            ..Default::default()
        };
        let list = || {
            let mut files = Vec::new();
            cache
                .walk_tree(
                    &dir,
                    &options,
                    &AccessPolicy::default(),
                    &AbortHandle::new(),
                    |entry| {
                        if entry.is_file {
                            files.push(entry.abs_path.file_name().unwrap().to_owned());
                        }
                        true
                    },
                )
                .unwrap();
            files
        };
        assert_eq!(list(), ["old"]);
        assert_eq!(list(), ["old"]);
        assert_eq!(cache.stats().tree_hits, 1);
        thread::sleep(Duration::from_millis(20));
        fs::write(sub.join("new"), "second").unwrap();
        assert_eq!(list(), ["new", "old"]);
        fs::write(sub.join(".ignore"), "old\n").unwrap();
        assert_eq!(list(), ["new"]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn sh_plus_immediate_save_is_seen_without_waiting_for_notifications() {
        // TEMP can use an 8.3 alias even when the walker returns long paths.
        let dir = strip_verbatim_prefix(&fs::canonicalize(test_temp_dir("immediate")).unwrap());
        let cache = WorkspaceCache::new();
        // Exercise metadata validation even when no OS event has been delivered.
        cache.watcher.lock().unwrap().take();
        let data = dir.join("synthetic-data");
        fs::create_dir(&data).unwrap();
        let policy: AccessPolicy = serde_json::from_value(serde_json::json!({
            "workspace": dir, "off_limits": [data], "off_limits_except": [data.join("scratch")]
        }))
        .unwrap();
        let sibling = dir.join("first.txt");
        let file = dir.join("data");
        fs::write(&sibling, "sibling").unwrap();
        fs::write(&file, "first").unwrap();
        cache.read_file(&sibling, &policy).unwrap();
        assert_eq!(&*cache.read_file(&file, &policy).unwrap(), b"first");
        let mut open = cache.search_files(&policy, None);
        open(&sibling).unwrap();
        let SearchInput::Bytes(first) = open(&file).unwrap() else {
            panic!("expected cached bytes");
        };
        assert_eq!(&**first, b"first");
        assert_eq!(cache.stats().file_hits, 2);
        #[cfg(windows)]
        assert_eq!(cache.stats().parent_reuses, 1);
        fs::write(&file, "changed").unwrap();
        let SearchInput::Bytes(changed) = open(&file).unwrap() else {
            panic!("expected updated bytes");
        };
        assert_eq!(&**changed, b"changed");
        assert_eq!(cache.stats().file_misses, 3);
        assert_eq!(&*cache.read_file(&file, &policy).unwrap(), b"changed");
        fs::remove_file(&file).unwrap();
        assert!(open(&file).is_err());
        assert!(cache.read_file(&file, &policy).is_err());
        #[cfg(windows)]
        assert_eq!(cache.stats().parent_reuses, 1);
        let _ = fs::remove_dir_all(dir);
    }

    #[cfg(windows)]
    #[test]
    fn sh_plus_siblings_recheck_the_child_and_data_exceptions() {
        let dir = strip_verbatim_prefix(&fs::canonicalize(test_temp_dir("siblings")).unwrap());
        let data = dir.join("synthetic-data");
        fs::create_dir(&data).unwrap();
        let first = dir.join("first.txt");
        let ordinary = dir.join("second.txt");
        let blocked = dir.join("blocked.txt");
        let excepted = data.join("allowed.txt");
        let key = data.join("config.json");
        for file in [&first, &ordinary, &blocked, &excepted, &key] {
            fs::write(file, "synthetic fixture").unwrap();
        }
        let mut policy: AccessPolicy = serde_json::from_value(serde_json::json!({
            "workspace": dir, "off_limits": [data], "off_limits_except": [data]
        }))
        .unwrap();
        let cache = WorkspaceCache::new();
        cache.watcher.lock().unwrap().take();
        // Warm the child before a later request protects just this file.
        for file in [&ordinary, &blocked, &excepted] {
            cache.read_file(file, &policy).unwrap();
        }
        policy.off_limits.push(blocked.clone());
        let mut siblings = windows::Siblings::default();
        assert!(siblings.metadata(&first, &policy).is_none());
        assert!(siblings.metadata(&ordinary, &policy).is_some());
        assert!(siblings.metadata(&blocked, &policy).is_none());
        for ambiguous in [
            dir.join(".").join("second.txt"),
            data.join("..").join("second.txt"),
            dir.join("second.txt:stream"),
            dir.join("SECOND~1.TXT"),
        ] {
            assert!(siblings.metadata(&ambiguous, &policy).is_none());
        }
        let mut missing = policy.clone();
        missing.off_limits.push(dir.join("missing"));
        assert!(siblings.metadata(&ordinary, &missing).is_some());
        missing.off_limits.push(dir.join("missing").join("unknown"));
        assert!(siblings.metadata(&ordinary, &missing).is_none());
        assert!(siblings.metadata(&key, &policy).is_none());
        assert!(siblings.metadata(&excepted, &policy).is_none());

        let mut open = cache.search_files(&policy, None);
        // A cold file must not resolve the parent for the next cached sibling.
        open(&first).unwrap();
        open(&ordinary).unwrap();
        assert_eq!(cache.stats().parent_reuses, 0);
        open(&first).unwrap();
        assert_eq!(cache.stats().parent_reuses, 1);
        assert!(!policy.is_cacheable_path(&blocked));
        // An off-limits non-key is readable, but it must bypass even a warm entry.
        let before = cache.stats();
        open(&blocked).unwrap();
        assert_eq!(cache.stats().file_hits, before.file_hits);
        assert_eq!(cache.stats().file_misses, before.file_misses);
        open(&excepted).unwrap();
        assert_eq!(cache.stats().file_hits, before.file_hits + 1);
        assert!(open(&key).is_err_and(|e| e.contains("blocked by policy: key file")));
        assert_eq!(cache.stats().parent_reuses, 1);

        // Permission to read the synthetic key still grants no cache access.
        let mut permitted = policy.clone();
        permitted.allow_keys = true;
        let mut read = cache.search_files(&permitted, None);
        read(&excepted).unwrap();
        let before = cache.stats();
        read(&key).unwrap();
        read(&key).unwrap();
        let after = cache.stats();
        assert_eq!(after.file_count, before.file_count);
        assert_eq!(after.file_hits, before.file_hits);
        assert_eq!(after.file_misses, before.file_misses);
        assert_eq!(after.parent_reuses, before.parent_reuses);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn walk_budget_does_not_limit_results_or_cache_partial_walks() {
        let ws = test_temp_dir("walk_limit");
        for i in 0..7 {
            fs::write(ws.join(format!("{i}.txt")), b"data").unwrap();
        }
        let policy = AccessPolicy {
            workspace: Some(ws.clone()),
            ..Default::default()
        };
        let mut cache = WorkspaceCache::new();
        let abort = AbortHandle::new();
        let options = TreeOptions::default();
        Arc::get_mut(&mut cache).unwrap().tree_limit = 6;
        for _ in 0..2 {
            let mut count = 0;
            cache
                .walk_tree(&ws, &options, &policy, &abort, |_| {
                    count += 1;
                    true
                })
                .unwrap();
            assert_eq!(count, 7);
            assert_eq!(cache.stats().tree_entries, 0);
        }
        Arc::get_mut(&mut cache).unwrap().tree_limit = 7;
        cache
            .walk_tree(&ws, &options, &policy, &abort, |_| false)
            .unwrap();
        assert_eq!(cache.stats().tree_entries, 0);
        cache
            .walk_tree(&ws, &options, &policy, &abort, |_| {
                cache.invalidate_path(&ws);
                true
            })
            .unwrap();
        assert_eq!(cache.stats().tree_entries, 0);
        abort.trigger();
        assert!(cache
            .walk_tree(&ws, &options, &policy, &abort, |_| true)
            .is_err());
        drop(cache);
        let _ = fs::remove_dir_all(ws);
    }

    #[cfg(windows)]
    #[test]
    fn sh_plus_siblings_reject_retargeted_junctions_and_file_links() {
        let dir = strip_verbatim_prefix(&fs::canonicalize(test_temp_dir("retarget")).unwrap());
        let view = dir.join("view");
        let source = view.join("nested");
        let data = dir.join("fixture").join("nested");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&data).unwrap();
        let seed = source.join("first.txt");
        let child = source.join("config.json");
        let key = data.join("config.json");
        for file in [&seed, &child, &key] {
            fs::write(file, "synthetic fixture").unwrap();
        }
        let policy: AccessPolicy = serde_json::from_value(serde_json::json!({
            "workspace": dir, "off_limits": [data], "off_limits_except": [data]
        }))
        .unwrap();
        let cache = WorkspaceCache::new();
        cache.watcher.lock().unwrap().take();
        cache.read_file(&seed, &policy).unwrap();
        cache.read_file(&child, &policy).unwrap();
        let mut open = cache.search_files(&policy, None);
        open(&seed).unwrap();
        let mut siblings = windows::Siblings::default();
        assert!(siblings.metadata(&seed, &policy).is_none());
        assert!(siblings.metadata(&child, &policy).is_some());

        let key_target = fs::canonicalize(&key).unwrap();
        let link = source.join("link.txt");
        match std::os::windows::fs::symlink_file(&key, &link) {
            Ok(()) => {
                assert_eq!(fs::canonicalize(&link).unwrap(), key_target);
                assert!(siblings.metadata(&link, &policy).is_none());
                assert!(open(&link).is_err_and(|e| e.contains("blocked by policy: key file")));
                fs::remove_file(&link).unwrap();
            }
            // Creating symlinks can require developer mode. Junctions do not.
            Err(e) if e.raw_os_error() == Some(1314) => {
                eprintln!("Skipping the file symlink case: the OS denied symlink creation");
            }
            Err(e) => panic!("failed to create a fixture symlink: {e}"),
        }

        // Replace an ancestor above the already resolved parent. This must fail
        // even before a watcher can report the change.
        fs::rename(&view, dir.join("original")).unwrap();
        let result = std::process::Command::new("cmd.exe")
            .current_dir(&dir)
            .args(["/d", "/c", "mklink", "/J", "view", "fixture"])
            .output()
            .unwrap();
        assert!(result.status.success());
        assert_eq!(fs::canonicalize(&child).unwrap(), key_target);
        assert!(siblings.metadata(&child, &policy).is_none());
        assert!(open(&child).is_err_and(|e| e.contains("blocked by policy: key file")));
        assert_eq!(cache.stats().parent_reuses, 0);

        // The policy root itself can be an alias of an ordinary-looking path.
        let mut alias = policy.clone();
        alias.off_limits = vec![source];
        assert!(!alias.outside_data_roots(&key));
        assert!(cache.search_files(&alias, None)(&key)
            .is_err_and(|e| e.contains("blocked by policy: key file")));
        fs::remove_dir(view).unwrap();
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn sh_plus_key_file_exclusion_bypasses_lookup_and_storage() {
        let dir = test_temp_dir("key_exclusion");
        let data = dir.join("synthetic-data");
        fs::create_dir_all(&data).unwrap();
        let key = data.join("config.json");
        let ordinary = data.join("ordinary.txt");
        fs::write(&key, b"synthetic fixture\n").unwrap();
        fs::write(&ordinary, b"ordinary fixture\n").unwrap();

        // Deserialize the same defaults as the protocol. Allow this directory's
        // ordinary files so only the key rule can exclude the protected fixture.
        let mut policy: AccessPolicy = serde_json::from_value(serde_json::json!({
            "workspace": dir, "off_limits": [data], "off_limits_except": [data]
        }))
        .unwrap();
        let cache = WorkspaceCache::new();
        // Keep admission deterministic. The process-level test uses real watchers.
        cache.watcher.lock().unwrap().take();
        assert!(policy.is_key_path(&key));
        assert!(cache.read_file(&key, &policy).is_err());
        assert!(cache.search_files(&policy, None)(&key).is_err());
        policy.allow_keys = true;
        assert!(!policy.is_cacheable_path(&key));
        assert!(policy.is_cacheable_path(&ordinary));
        let key_id = norm_key(&canonical_best_effort(&key));
        for _ in 0..2 {
            assert_eq!(
                &**cache.read_file(&key, &policy).unwrap(),
                b"synthetic fixture\n"
            );
            let SearchInput::Bytes(bytes) = cache.search_files(&policy, None)(&key).unwrap() else {
                panic!("expected a small synthetic file");
            };
            assert_eq!(&**bytes, b"synthetic fixture\n");
            let inner = cache.inner.lock().unwrap();
            assert!(!inner.files.contains_key(&key_id));
            assert_eq!(
                (inner.file_hits, inner.file_misses, inner.file_bytes),
                (0, 0, 0)
            );
        }
        let first = cache.read_file(&ordinary, &policy).unwrap();
        let second = cache.read_file(&ordinary, &policy).unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        drop(cache);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn cache_hits_invalidate_on_external_write() {
        let dir = test_temp_dir("basic");
        let ws = dir.join("ws");
        fs::create_dir_all(&ws).unwrap();
        let f = ws.join("a.txt");
        fs::write(&f, "hello v1\n").unwrap();

        let policy = AccessPolicy {
            workspace: Some(ws.clone()),
            ..Default::default()
        };

        let cache = WorkspaceCache::new();
        let b1 = cache.read_file(&f, &policy).unwrap();
        assert_eq!(&*b1, b"hello v1\n");
        let b2 = cache.read_file(&f, &policy).unwrap();
        assert_eq!(&*b2, b"hello v1\n");
        assert!(cache.stats().file_hits >= 1);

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
