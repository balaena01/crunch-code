use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DEFAULT_RUN_MAX_OUTPUT_BYTES: usize = 16_384;
pub const DEFAULT_BATCH_MAX_OUTPUT_BYTES: usize = 8_800;
pub const DEFAULT_MAX_LINE_BYTES: usize = 4_096;

static OVERFLOW_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn floor_char_boundary(s: &str, max_bytes: usize) -> usize {
    if max_bytes >= s.len() {
        return s.len();
    }
    let mut idx = max_bytes;
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

/// Strips ANSI CSI and OSC escape sequences while preserving UTF-8 text.
pub fn strip_ansi(input: &str) -> String {
    if !input.as_bytes().contains(&0x1b) {
        return input.to_string();
    }
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b {
            if i + 1 >= bytes.len() {
                break;
            }
            match bytes[i + 1] {
                b'[' => {
                    let mut j = i + 2;
                    while j < bytes.len() && (0x20..=0x3f).contains(&bytes[j]) {
                        j += 1;
                    }
                    i = if j < bytes.len() && (0x40..=0x7e).contains(&bytes[j]) {
                        j + 1
                    } else {
                        j
                    };
                }
                b']' => {
                    let mut j = i + 2;
                    let mut closed = false;
                    while j < bytes.len() {
                        if bytes[j] == 0x07 {
                            j += 1;
                            closed = true;
                            break;
                        }
                        if bytes[j] == 0x1b && j + 1 < bytes.len() && bytes[j + 1] == b'\\' {
                            j += 2;
                            closed = true;
                            break;
                        }
                        if bytes[j] == b'\n' {
                            break;
                        }
                        j += 1;
                    }
                    i = if closed { j } else { i + 2 };
                }
                b1 => {
                    if (0x20..=0x2f).contains(&b1) {
                        let mut j = i + 2;
                        while j < bytes.len() && (0x20..=0x2f).contains(&bytes[j]) {
                            j += 1;
                        }
                        if j < bytes.len() && (0x30..=0x7e).contains(&bytes[j]) {
                            j += 1;
                        }
                        i = j;
                    } else if (0x30..=0x7e).contains(&b1) {
                        i += 2;
                    } else {
                        i += 1;
                    }
                }
            }
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned())
}

fn is_critical_line(trimmed: &str) -> bool {
    let low = trimmed.to_ascii_lowercase();
    low.contains("failed")
        || low.contains("fail")
        || low.contains("error")
        || low.contains("panic")
        || low.contains("warning")
        || low.contains("traceback")
        || low.contains("assertion")
        || low.contains("stack trace")
        || low.contains("not ok")
        || low.contains("exception")
}

fn is_summary_line(trimmed: &str) -> bool {
    trimmed.starts_with("test result:")
        || trimmed.starts_with("Tests:")
        || trimmed.starts_with("Test Suites:")
        || trimmed.starts_with("ℹ ")
        || trimmed.starts_with("# ")
        || (trimmed.starts_with("===") && trimmed.ends_with("==="))
        || trimmed.starts_with("Summary")
}

fn is_tap_ok_line(trimmed: &str) -> bool {
    let Some(rest) = trimmed.strip_prefix("ok ") else {
        return false;
    };
    let digits = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits == 0 {
        return false;
    }
    let after = &rest[digits..];
    after.is_empty() || after.starts_with(" - ") || after.starts_with(' ')
}

fn is_pytest_passed_line(trimmed: &str) -> bool {
    let Some(idx) = trimmed.find(" PASSED") else {
        return false;
    };
    let head = &trimmed[..idx];
    if !(head.contains("::") || head.contains(".py")) {
        return false;
    }
    let tail = trimmed[idx + " PASSED".len()..].trim();
    tail.is_empty() || tail.starts_with('[')
}

pub(crate) fn is_build_chatter(trimmed: &str) -> bool {
    !is_critical_line(trimmed)
        && !is_summary_line(trimmed)
        && (trimmed.starts_with("Compiling ")
            || trimmed.starts_with("Downloading ")
            || trimmed.starts_with("Downloaded ")
            || trimmed.starts_with("Updating ")
            || trimmed.starts_with("Fresh ")
            || trimmed.starts_with("Checking "))
}

pub(crate) fn is_passing_test_line(trimmed: &str) -> bool {
    if is_critical_line(trimmed) || is_summary_line(trimmed) {
        return false;
    }
    (trimmed.starts_with("test ") && trimmed.ends_with("... ok"))
        || trimmed.starts_with("PASS ")
        || trimmed.starts_with("✓ ")
        || trimmed.starts_with("✔ ")
        || trimmed.starts_with("--- PASS:")
        || is_tap_ok_line(trimmed)
        || is_pytest_passed_line(trimmed)
}

fn split_line_eol(seg: &str) -> (&str, &str) {
    if let Some(body) = seg.strip_suffix("\r\n") {
        (body, "\r\n")
    } else if let Some(body) = seg.strip_suffix('\n') {
        (body, "\n")
    } else {
        (seg, "")
    }
}

fn has_line_over(input: &str, max_line_bytes: usize) -> bool {
    if max_line_bytes == 0 {
        return false;
    }
    input
        .split_inclusive('\n')
        .any(|seg| split_line_eol(seg).0.len() > max_line_bytes)
}

/// Truncates individual lines exceeding `max_line_bytes` (UTF-8 safe) so a single
/// minified JS or base64 line cannot consume the inline output budget and hide tail errors.
pub fn cap_long_lines(input: &str, max_line_bytes: usize) -> String {
    if max_line_bytes == 0 || !has_line_over(input, max_line_bytes) {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len().min(DEFAULT_RUN_MAX_OUTPUT_BYTES * 2));
    for seg in input.split_inclusive('\n') {
        let (body, eol) = split_line_eol(seg);
        if body.len() <= max_line_bytes {
            out.push_str(seg);
        } else {
            let marker = format!(" ... [line truncated, {} bytes]", body.len());
            let prefix_budget = max_line_bytes.saturating_sub(marker.len());
            let cut = floor_char_boundary(body, prefix_budget);
            out.push_str(&body[..cut]);
            out.push_str(&marker);
            out.push_str(eol);
        }
    }
    out
}

/// Folds repetitive compile/test chatter and exact duplicate lines while keeping all errors.
pub fn fold_compact(input: &str) -> String {
    let lines: Vec<&str> = input.lines().collect();
    if lines.is_empty() {
        return String::new();
    }
    let mut out = Vec::with_capacity(lines.len());
    let mut i = 0;
    while i < lines.len() {
        if is_build_chatter(lines[i].trim()) {
            let start = i;
            while i < lines.len() && is_build_chatter(lines[i].trim()) {
                i += 1;
            }
            let count = i - start;
            if count > 4 {
                out.push(format!("[folded {count} build lines]"));
            } else {
                for l in &lines[start..i] {
                    out.push((*l).to_string());
                }
            }
            continue;
        }
        if is_passing_test_line(lines[i].trim()) {
            let start = i;
            while i < lines.len() && is_passing_test_line(lines[i].trim()) {
                i += 1;
            }
            let count = i - start;
            if count > 5 {
                out.push(format!("[folded {count} passing test lines]"));
            } else {
                for l in &lines[start..i] {
                    out.push((*l).to_string());
                }
            }
            continue;
        }
        let line = lines[i];
        let mut rep = 1;
        while i + rep < lines.len() && lines[i + rep] == line {
            rep += 1;
        }
        out.push(line.to_string());
        if rep > 2 {
            out.push(format!("... [repeated {} more times]", rep - 1));
        } else if rep == 2 {
            out.push(line.to_string());
        }
        i += rep;
    }
    let mut joined = out.join("\n");
    if input.ends_with('\n') && !joined.ends_with('\n') {
        joined.push('\n');
    }
    cap_long_lines(&joined, DEFAULT_MAX_LINE_BYTES)
}

fn fence_marker(line: &str) -> Option<(u8, usize)> {
    let trimmed = line.trim_start_matches(' ');
    if line.len() - trimmed.len() > 3 {
        return None;
    }
    let first = *trimmed.as_bytes().first()?;
    if first != b'`' && first != b'~' {
        return None;
    }
    let count = trimmed.bytes().take_while(|&b| b == first).count();
    (count >= 3).then_some((first, count))
}

#[derive(Default)]
struct FenceTracker {
    active: Option<(u8, usize)>,
}

impl FenceTracker {
    fn feed(&mut self, line: &str) {
        let clean = line.trim_end_matches('\r');
        if let Some((fc, flen)) = self.active {
            if let Some((c, len)) = fence_marker(clean) {
                let after = clean.trim_start_matches(' ')[len..].trim();
                if c == fc && len >= flen && after.is_empty() {
                    self.active = None;
                }
            }
            return;
        }
        if let Some((fc, flen)) = fence_marker(clean) {
            if fc == b'`' && clean.trim_start_matches(' ')[flen..].contains('`') {
                return;
            }
            self.active = Some((fc, flen));
        }
    }

    fn closing_fence(&self) -> Option<String> {
        self.active
            .map(|(fc, flen)| std::iter::repeat_n(fc as char, flen).collect())
    }
}

pub fn truncate_utf8_fence_safe(text: &str, max_bytes: usize) -> String {
    if max_bytes == 0 || text.is_empty() {
        return String::new();
    }
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut limit = max_bytes;
    for _ in 0..3 {
        let cut = floor_char_boundary(text, limit);
        let snapped = text[..cut]
            .rfind('\n')
            .filter(|&nl| nl >= cut / 3)
            .unwrap_or(cut);
        let prefix = text[..snapped].trim_end_matches('\r');
        let mut ft = FenceTracker::default();
        for l in prefix.lines() {
            ft.feed(l);
        }
        if let Some(close) = ft.closing_fence() {
            let need = close.len() + 1;
            if prefix.len() + need <= max_bytes {
                return format!("{prefix}\n{close}");
            }
            if max_bytes > need {
                limit = max_bytes - need;
                continue;
            }
            return text[..floor_char_boundary(text, max_bytes)].to_string();
        }
        return prefix.to_string();
    }
    text[..floor_char_boundary(text, max_bytes)].to_string()
}

pub fn new_spill_file(spill_dir: &Path) -> std::io::Result<(PathBuf, std::fs::File)> {
    std::fs::create_dir_all(spill_dir)?;
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let seq = OVERFLOW_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let path = spill_dir.join(format!("crunch-sh-out-{ms}-{pid}-{seq}.txt"));
    let mut options = std::fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    Ok((path.clone(), options.open(path)?))
}

pub fn write_spill(
    spill_dir: &Path,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> std::io::Result<PathBuf> {
    use std::io::Write;
    let (path, mut file) = new_spill_file(spill_dir)?;
    if let Err(e) = write(&mut file).and_then(|_| file.flush()) {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(e);
    }
    Ok(path)
}

pub fn save_spill_file(spill_dir: &Path, text: &str) -> Result<PathBuf, std::io::Error> {
    use std::io::Write;
    write_spill(spill_dir, |file| file.write_all(text.as_bytes()))
}

pub struct CappedText {
    pub text: String,
    pub spilled_path: Option<PathBuf>,
}

/// Caps output to `max_bytes` (0 = unlimited). When overflowing and `spill_dir`
/// (typically `CRUNCH_SCRATCH`) is provided, saves the full output there instead of `%TEMP%`.
pub fn cap_output(text: String, max_bytes: usize, spill_dir: Option<&Path>) -> CappedText {
    if max_bytes == 0 {
        return CappedText {
            text,
            spilled_path: None,
        };
    }

    let has_long = has_line_over(&text, DEFAULT_MAX_LINE_BYTES);
    if text.len() <= max_bytes && !has_long {
        return CappedText {
            text,
            spilled_path: None,
        };
    }

    let orig_len = text.len();
    let spilled_path = spill_dir.and_then(|d| save_spill_file(d, &text).ok());
    cap_preview(text, max_bytes, orig_len, spilled_path)
}

// The caller may have already streamed the middle of a long output to disk.
pub fn cap_preview(
    text: String,
    max_bytes: usize,
    orig_len: usize,
    spilled_path: Option<PathBuf>,
) -> CappedText {
    let has_long = has_line_over(&text, DEFAULT_MAX_LINE_BYTES);
    let work = if has_long {
        cap_long_lines(&text, DEFAULT_MAX_LINE_BYTES)
    } else {
        text
    };

    if work.len() <= max_bytes {
        if let Some(ref p) = spilled_path {
            let note = format!(
                "\n... [output shortened; full output ({orig_len} B) saved to: {}]\n",
                p.display()
            );
            if work.len() + note.len() <= max_bytes {
                return CappedText {
                    text: format!("{work}{note}"),
                    spilled_path,
                };
            }
        }
        return CappedText {
            text: work,
            spilled_path,
        };
    }

    let notice = match &spilled_path {
        Some(p) => format!(
            "\n... [output capped at {max_bytes} B of {orig_len} B; full output saved to: {}]\n",
            p.display()
        ),
        None => format!("\n... [output capped at {max_bytes} B of {orig_len} B]\n",),
    };

    if notice.len() >= max_bytes {
        return CappedText {
            text: truncate_utf8_fence_safe(&work, max_bytes),
            spilled_path,
        };
    }

    let avail = max_bytes - notice.len();
    let head_budget = (avail * 6) / 10;
    let tail_budget = avail - head_budget;

    let head = truncate_utf8_fence_safe(&work, head_budget);
    let tail_start_raw = work.len().saturating_sub(tail_budget);
    let mut tail_start = tail_start_raw;
    while tail_start < work.len() && !work.is_char_boundary(tail_start) {
        tail_start += 1;
    }
    let tail = &work[tail_start..];
    let combined = format!("{head}{notice}{tail}");
    let final_text = if combined.len() <= max_bytes {
        combined
    } else {
        truncate_utf8_fence_safe(&combined, max_bytes)
    };

    CappedText {
        text: final_text,
        spilled_path,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spill_writes_only_to_configured_scratch_dir() {
        let scratch = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = scratch.join(format!("crunch_sh_spill_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        let large: String = (0..500)
            .map(|i| format!("LINE_{i:04}_ABCDEFGHIJKLMNOPQRSTUVWXYZ\n"))
            .collect();
        let capped = cap_output(large.clone(), 2048, Some(&dir));
        assert!(capped.text.len() <= 2048);
        let sp = capped.spilled_path.expect("spilled file should exist");
        assert!(sp.starts_with(&dir));
        assert_eq!(std::fs::read_to_string(&sp).unwrap(), large);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn strip_ansi_preserves_utf8() {
        let raw = "\x1b[31mエラー\x1b[0m: 日本語テスト\n";
        assert_eq!(strip_ansi(raw), "エラー: 日本語テスト\n");
    }

    #[test]
    fn fence_safe_truncation_closes_open_fence() {
        let md = "```rust\nfn main() {\n    println!(\"hello\");\n}\n```\n";
        let cut = truncate_utf8_fence_safe(md, 26);
        assert!(cut.len() <= 26);
        assert!(cut.ends_with("```"));
    }

    #[test]
    fn fold_compact_folds_multi_runner_pass_lines_and_keeps_errors_and_summaries() {
        let mut raw = String::new();
        for i in 1..=8 {
            raw.push_str(&format!("✔ node test case {i} (1.2ms)\n"));
        }
        raw.push_str("ℹ pass 8\n");
        for i in 1..=7 {
            raw.push_str(&format!("ok {i} - tap case {i}\n"));
        }
        raw.push_str("not ok 8 - tap broken case\n");
        for i in 1..=7 {
            raw.push_str(&format!("tests/test_app.py::test_case_{i} PASSED [ 10%]\n"));
        }
        raw.push_str("tests/test_app.py::test_bad FAILED\n");
        raw.push_str("AssertionError: expected 1 == 2\n");
        raw.push_str("=== 7 passed, 1 failed in 0.42s ===\n");
        for i in 1..=7 {
            raw.push_str(&format!("--- PASS: TestCase{i} (0.00s)\n"));
        }
        raw.push_str("warning: unused variable x\n");
        raw.push_str("Traceback (most recent call last):\n");
        raw.push_str("Stack trace:\n");
        raw.push_str("panic: runtime error\n");

        let folded = fold_compact(&raw);
        assert!(folded.contains("[folded 8 passing test lines]"));
        assert!(folded.contains("[folded 7 passing test lines]"));
        assert!(folded.contains("ℹ pass 8"));
        assert!(folded.contains("not ok 8 - tap broken case"));
        assert!(folded.contains("tests/test_app.py::test_bad FAILED"));
        assert!(folded.contains("AssertionError: expected 1 == 2"));
        assert!(folded.contains("=== 7 passed, 1 failed in 0.42s ==="));
        assert!(folded.contains("warning: unused variable x"));
        assert!(folded.contains("Traceback (most recent call last):"));
        assert!(folded.contains("Stack trace:"));
        assert!(folded.contains("panic: runtime error"));
    }

    #[test]
    fn cap_long_lines_truncates_minified_line_and_preserves_tail_error() {
        let scratch = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = scratch.join(format!("crunch_sh_longline_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        let minified = "x".repeat(40_000);
        let input = format!("{minified}\nReferenceError: boom at app.js:1\n");
        let capped = cap_output(input.clone(), DEFAULT_RUN_MAX_OUTPUT_BYTES, Some(&dir));

        assert!(capped.text.len() <= DEFAULT_RUN_MAX_OUTPUT_BYTES);
        assert!(capped.text.contains("[line truncated, 40000 bytes]"));
        assert!(capped.text.contains("ReferenceError: boom at app.js:1"));
        let sp = capped.spilled_path.expect("spilled file should preserve raw full text");
        assert_eq!(std::fs::read_to_string(&sp).unwrap(), input);

        // Short normal error lines remain completely intact.
        let normal = "error: cannot find value `x`\n".to_string();
        let kept = cap_output(normal.clone(), DEFAULT_RUN_MAX_OUTPUT_BYTES, Some(&dir));
        assert_eq!(kept.text, normal);
        assert!(kept.spilled_path.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cap_long_lines_handles_multibyte_utf8_safely() {
        let long_ja = "あ".repeat(2000); // 6000 bytes
        let out = cap_long_lines(&format!("{long_ja}\nshort\n"), DEFAULT_MAX_LINE_BYTES);
        assert!(out.contains("[line truncated, 6000 bytes]"));
        assert!(out.ends_with("\nshort\n"));
        let first_line = out.lines().next().unwrap();
        assert!(first_line.len() <= DEFAULT_MAX_LINE_BYTES);
    }
}
