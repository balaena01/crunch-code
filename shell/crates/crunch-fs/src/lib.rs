//! `crunch-fs`: standalone filesystem scanning, SHA-1 snapshotting, recursive directory
//! watching, tree size measurement, and native drive free-space queries for Crunch Code.

pub mod outcome;
pub mod sha1;
pub mod storage;

pub use outcome::{
    hash_files, scan_tree, CachedEntry, FileStateEntry, HashFilesRequest, HashFilesResult,
    ScanTreeRequest, ScanTreeResult, WatchEventEntry, WatchRegistry, DEFAULT_BIG_BYTES,
};
pub use sha1::{sha1_digest, sha1_hex};
pub use storage::{disk_free, measure_dir, DiskFreeResult, MeasureResult, DEFAULT_WALK_MAX};

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::Duration;

    fn temp_dir(tag: &str) -> PathBuf {
        let base = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let d = base.join(format!("crunch_fs_test_{tag}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn measure_dir_counts_files_bytes_and_cut_limit() {
        let d = temp_dir("measure");
        fs::create_dir_all(d.join("sub")).unwrap();
        fs::write(d.join("a.txt"), b"hello").unwrap();
        fs::write(d.join("sub").join("b.txt"), b"world!").unwrap();

        let m = measure_dir(&d, 100);
        assert_eq!(m.files, 2);
        assert_eq!(m.bytes, 11);
        assert!(!m.cut);
        assert!(m.newest > 0);

        let cut_m = measure_dir(&d, 1);
        assert!(cut_m.cut);

        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn disk_free_returns_positive_bytes_without_shell() {
        let d = temp_dir("diskfree");
        let df = disk_free(&d).expect("disk_free should return Some on local path");
        assert!(df.total > 0);
        assert!(df.free <= df.total);
        assert!(!df.drive.is_empty());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn hash_files_hashes_caches_and_stores_blobs() {
        let d = temp_dir("hash");
        let blobs = d.join("blobs");
        fs::write(d.join("a.txt"), b"abc").unwrap();

        let req1 = HashFilesRequest {
            top: d.to_string_lossy().into_owned(),
            rels: vec!["a.txt".to_string(), "missing.txt".to_string()],
            store: true,
            blobs_dir: Some(blobs.to_string_lossy().into_owned()),
            ..Default::default()
        };
        let r1 = hash_files(&req1);
        assert_eq!(r1.hashed, 1);
        assert_eq!(r1.files.len(), 2);
        assert_eq!(
            r1.files[0].hash.as_deref(),
            Some("a9993e364706816aba3e25717850c26c9cd0d89d")
        );
        assert!(r1.files[0].stored);
        assert!(r1.files[1].absent);
        assert!(blobs.join("a9").join("a9993e364706816aba3e25717850c26c9cd0d89d").exists());

        // Second pass with cache hits skips re-reading.
        let mut cache = std::collections::HashMap::new();
        cache.insert(
            "a.txt".to_string(),
            CachedEntry {
                stamp: r1.files[0].stamp.clone().unwrap(),
                hash: r1.files[0].hash.clone().unwrap(),
                stored: true,
            },
        );
        let req2 = HashFilesRequest {
            cache,
            ..req1
        };
        let r2 = hash_files(&req2);
        assert_eq!(r2.hashed, 0);
        assert_eq!(r2.cached_hits, 1);

        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn scan_tree_skips_excluded_dirs_and_flags_big_files() {
        let d = temp_dir("scan");
        fs::create_dir_all(d.join("node_modules").join("pkg")).unwrap();
        fs::write(d.join("node_modules").join("pkg").join("x.js"), b"ignored").unwrap();
        fs::write(d.join("ok.txt"), b"1234").unwrap();
        fs::write(d.join("big.bin"), vec![0u8; 200]).unwrap();

        let res = scan_tree(&ScanTreeRequest {
            top: d.to_string_lossy().into_owned(),
            exclude_dirs: vec!["node_modules".to_string()],
            exclude_files: vec![],
            big_bytes: Some(100),
            max_files: Some(100),
            max_bytes: Some(10_000),
            include_files: true,
        });
        assert_eq!(res.files, 2);
        assert_eq!(res.bytes, 4);
        assert_eq!(res.big_files, vec!["big.bin".to_string()]);
        assert!(!res.over_files && !res.over_bytes);

        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn watch_registry_receives_file_change_event() {
        let d = temp_dir("watch");
        let reg = WatchRegistry::new();
        let wid = reg.start(&d).expect("watcher should start");
        fs::write(d.join("ping.txt"), b"hi").unwrap();
        let mut seen = false;
        for _ in 0..30 {
            if let Some(evs) = reg.poll(wid, 0) {
                if evs.iter().any(|e| e.rel == "ping.txt") {
                    seen = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(seen, "expected watcher to observe ping.txt");
        assert!(reg.stop(wid));
        let _ = fs::remove_dir_all(&d);
    }
}
