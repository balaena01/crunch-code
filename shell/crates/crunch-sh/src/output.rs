use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DEFAULT_RUN_MAX_OUTPUT_BYTES: usize = 16_384;
pub const DEFAULT_BATCH_MAX_OUTPUT_BYTES: usize = 8_800;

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
        || low.contains("error")
        || low.contains("panic")
        || low.contains("warning:")
        || low.contains("traceback")
        || low.contains("assertion")
}

fn is_build_chatter(trimmed: &str) -> bool {
    !is_critical_line(trimmed)
        && (trimmed.starts_with("Compiling ")
            || trimmed.starts_with("Downloading ")
            || trimmed.starts_with("Downloaded ")
            || trimmed.starts_with("Updating ")
            || trimmed.starts_with("Fresh ")
            || trimmed.starts_with("Checking "))
}

fn is_passing_test_line(trimmed: &str) -> bool {
    !is_critical_line(trimmed)
        && ((trimmed.starts_with("test ") && trimmed.ends_with("... ok"))
            || trimmed.starts_with("PASS ")
            || trimmed.starts_with("✓ "))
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
    joined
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

pub fn save_spill_file(spill_dir: &Path, text: &str) -> Result<PathBuf, std::io::Error> {
    std::fs::create_dir_all(spill_dir)?;
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let seq = OVERFLOW_SEQ.fetch_add(1, Ordering::Relaxed);
    let save_path = spill_dir.join(format!("crunch-sh-out-{ms}-{seq}.txt"));
    std::fs::write(&save_path, text.as_bytes())?;
    Ok(save_path)
}

pub struct CappedText {
    pub text: String,
    pub spilled_path: Option<PathBuf>,
}

/// Caps output to `max_bytes` (0 = unlimited). When overflowing and `spill_dir`
/// (typically `CRUNCH_SCRATCH`) is provided, saves the full output there instead of `%TEMP%`.
pub fn cap_output(text: String, max_bytes: usize, spill_dir: Option<&Path>) -> CappedText {
    if max_bytes == 0 || text.len() <= max_bytes {
        return CappedText {
            text,
            spilled_path: None,
        };
    }

    let spilled_path = spill_dir.and_then(|d| save_spill_file(d, &text).ok());
    let notice = match &spilled_path {
        Some(p) => format!(
            "\n... [output capped at {max_bytes} B of {} B; full output saved to: {}]\n",
            text.len(),
            p.display()
        ),
        None => format!(
            "\n... [output capped at {max_bytes} B of {} B]\n",
            text.len()
        ),
    };

    if notice.len() >= max_bytes {
        return CappedText {
            text: truncate_utf8_fence_safe(&text, max_bytes),
            spilled_path,
        };
    }

    let avail = max_bytes - notice.len();
    let head_budget = (avail * 6) / 10;
    let tail_budget = avail - head_budget;

    let head = truncate_utf8_fence_safe(&text, head_budget);
    let tail_start_raw = text.len().saturating_sub(tail_budget);
    let mut tail_start = tail_start_raw;
    while tail_start < text.len() && !text.is_char_boundary(tail_start) {
        tail_start += 1;
    }
    let tail = &text[tail_start..];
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
}
