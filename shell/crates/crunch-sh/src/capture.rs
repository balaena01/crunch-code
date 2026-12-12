//! Drain each pipe independently. Preview requests keep a bounded prefix and suffix,
//! and optionally stream a complete, ANSI-free copy to the session scratch folder.
use std::fs::File;
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use crate::output::{self, CappedText};

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutputMode {
    #[default]
    Full,
    Preview,
}

#[derive(Clone)]
pub struct Config {
    pub mode: OutputMode,
    pub limit: usize,
    pub compact: bool,
    pub scratch: Option<PathBuf>,
}

#[derive(Default)]
struct Window {
    head: String,
    tail: String,
}

impl Window {
    fn push(&mut self, s: &str, limit: usize) {
        let split = if self.tail.is_empty() {
            s.floor_char_boundary(limit.saturating_sub(self.head.len()))
        } else {
            0
        };
        self.head.push_str(&s[..split]);
        self.tail.push_str(&s[split..]);
        if self.tail.len() > limit.saturating_mul(2) {
            let cut = self.tail.ceil_char_boundary(self.tail.len() - limit);
            self.tail.drain(..cut);
        }
    }

    fn finish(mut self) -> String {
        self.head.push_str(&self.tail);
        self.head
    }
}

#[derive(Default, PartialEq, Eq)]
enum Group {
    Build,
    Passing,
    #[default]
    Other,
}

// Store at most five example lines per run. Do not fold a diagnostic into passing chatter.
#[derive(Default)]
struct Folder {
    line: String,
    length: usize,
    group: Group,
    kept: Vec<String>,
    count: usize,
}

impl Folder {
    fn flush(&mut self, view: &mut Window, limit: usize) {
        match self.group {
            Group::Build if self.count > 4 => {
                view.push(&format!("[folded {} build lines]\n", self.count), limit)
            }
            Group::Passing if self.count > 5 => view.push(
                &format!("[folded {} passing test lines]\n", self.count),
                limit,
            ),
            Group::Other if self.count > 2 => {
                view.push(&self.kept[0], limit);
                view.push(
                    &format!("... [repeated {} more times]\n", self.count - 1),
                    limit,
                );
            }
            _ => {
                for line in &self.kept {
                    view.push(line, limit);
                }
            }
        }
        self.kept.clear();
        self.count = 0;
    }

    fn finish_line(&mut self, view: &mut Window, limit: usize) {
        let mut line = std::mem::take(&mut self.line);
        if self.length > line.len() {
            line.push_str(&format!(" ... [line truncated, {} bytes]\n", self.length));
        }
        self.length = 0;
        let group = if output::is_build_chatter(line.trim()) {
            Group::Build
        } else if output::is_passing_test_line(line.trim()) {
            Group::Passing
        } else {
            Group::Other
        };
        if self.group != group || (group == Group::Other && self.kept.first() != Some(&line)) {
            self.flush(view, limit);
        }
        self.group = group;
        self.count += 1;
        if self.kept.len() < 5 {
            self.kept.push(line);
        }
    }

    fn push(&mut self, s: &str, view: &mut Window, limit: usize) {
        for part in s.split_inclusive('\n') {
            self.length += part.len();
            let take = output::DEFAULT_MAX_LINE_BYTES.saturating_sub(self.line.len());
            self.line.push_str(&part[..part.floor_char_boundary(take)]);
            if part.ends_with('\n') {
                self.finish_line(view, limit);
            }
        }
    }
}

// Only retain an incomplete trailing character. Invalid sequences elsewhere are
// replaced immediately so that a bad byte cannot stall a reader.
pub fn complete_utf8_len(bytes: &[u8]) -> usize {
    if bytes.last().is_none_or(u8::is_ascii) {
        return bytes.len();
    }
    let start = bytes.len().saturating_sub(4);
    if let Some(offset) = bytes[start..].iter().rposition(|b| b & 0xc0 != 0x80) {
        let i = start + offset;
        if std::str::from_utf8(&bytes[i..]).is_err_and(|e| e.error_len().is_none()) {
            return i;
        }
    }
    bytes.len()
}

// Keep only parser state across chunk boundaries, including an unclosed OSC.
#[derive(Default)]
pub(crate) enum Escape {
    #[default]
    Text,
    Start,
    Csi,
    Intermediate,
    Osc,
    OscTerminator,
}

impl Escape {
    pub(crate) fn clean<'a>(&mut self, input: &'a str) -> std::borrow::Cow<'a, str> {
        use Escape::*;
        if matches!(self, Text) && !input.as_bytes().contains(&27) {
            return std::borrow::Cow::Borrowed(input);
        }
        let mut clean = String::with_capacity(input.len());
        for c in input.chars() {
            *self = match (&*self, c) {
                (OscTerminator, '\\') | (Osc | OscTerminator, '\x07') => Text,
                (Osc | OscTerminator, '\x1b') => OscTerminator,
                (Osc | OscTerminator, x) if x != '\n' => Osc,
                (_, '\x1b') => Start,
                (Start, '[') => Csi,
                (Start, ']') => Osc,
                (Start | Intermediate, ' '..='/') => Intermediate,
                (Start | Intermediate, '0'..='~') => Text,
                (Csi, ' '..='?') => Csi,
                (Csi, '@'..='~') => Text,
                _ => {
                    clean.push(c);
                    Text
                }
            };
        }
        std::borrow::Cow::Owned(clean)
    }
}

#[derive(Default)]
pub struct Captured {
    raw: usize,
    size: usize,
    full: String,
    file: Option<PathBuf>,
    view: String,
    ends_lf: bool,
    lost: bool,
}

impl Captured {
    pub fn read(mut reader: impl Read, config: Config) -> io::Result<Self> {
        let mut result = Self::default();
        let limit = config.limit;
        let preview = config.mode == OutputMode::Preview && limit != 0;
        let mut window = Window::default();
        let mut folder = Folder::default();
        let mut writer: Option<BufWriter<File>> = None;
        let mut esc = Escape::default();
        let mut bytes = [0u8; 16384];
        let mut carry = 0;
        loop {
            let n = reader.read(&mut bytes[carry..])?;
            result.raw += n;
            let end = n + carry;
            let cut = if n == 0 {
                end
            } else {
                complete_utf8_len(&bytes[..end])
            };
            let text = String::from_utf8_lossy(&bytes[..cut]);
            let clean = esc.clean(&text);
            if !clean.is_empty() {
                result.size += clean.len();
                result.ends_lf = clean.ends_with('\n');
                if preview {
                    if config.compact {
                        folder.push(&clean, &mut window, limit);
                    } else {
                        window.push(&clean, limit);
                    }
                    if result.size > limit && writer.is_none() && !result.lost {
                        if let Some((path, file)) = config
                            .scratch
                            .as_deref()
                            .and_then(|dir| output::new_spill_file(dir).ok())
                        {
                            let mut w = BufWriter::new(file);
                            result.file = Some(path);
                            if w.write_all(result.full.as_bytes()).is_ok() {
                                writer = Some(w);
                            }
                        }
                        result.lost = writer.is_none();
                        result.full = String::new();
                    }
                }
                if let Some(w) = &mut writer {
                    if w.write_all(clean.as_bytes()).is_err() {
                        result.lost = true;
                    }
                } else if !result.lost {
                    result.full.push_str(&clean);
                }
            }
            if n == 0 {
                break;
            }
            bytes.copy_within(cut..end, 0);
            carry = end - cut;
        }
        if let Some(mut w) = writer {
            if w.flush().is_err() {
                result.lost = true;
            }
        }
        if result.lost {
            if let Some(path) = result.file.take() {
                let _ = std::fs::remove_file(path);
            }
        }
        if preview {
            if folder.length != 0 {
                folder.finish_line(&mut window, limit);
            }
            folder.flush(&mut window, limit);
            result.view = window.finish();
        }
        Ok(result)
    }

    fn write_to(&self, dest: &mut File) -> io::Result<()> {
        if self.lost {
            return Err(io::Error::other("output was not saved"));
        }
        match &self.file {
            Some(path) => {
                io::copy(&mut File::open(path)?, dest)?;
            }
            None => dest.write_all(self.full.as_bytes())?,
        }
        Ok(())
    }

    fn save_combined(&mut self, err: &mut Self, dir: &Path) -> io::Result<PathBuf> {
        if self.lost || err.lost {
            return Err(io::Error::other("output was not saved"));
        }
        let append = |file: &mut File| -> io::Result<()> {
            if self.size != 0 && !self.ends_lf {
                file.write_all(b"\n")?;
            }
            if err.size != 0 {
                if self.size != 0 {
                    file.write_all(b"[stderr]\n")?;
                }
                err.write_to(file)?;
                if !err.ends_lf {
                    file.write_all(b"\n")?;
                }
            }
            Ok(())
        };
        if let Some(path) = self.file.clone() {
            let mut file = File::options().append(true).open(&path)?;
            append(&mut file)?;
            file.flush()?;
            self.file = None;
            Ok(path)
        } else {
            output::write_spill(dir, |file| {
                self.write_to(file)?;
                append(file)
            })
        }
    }

    fn cleanup(&mut self) {
        if let Some(path) = self.file.take() {
            let _ = std::fs::remove_file(path);
        }
    }

    pub fn finish(mut self, mut err: Self, cfg: &Config, dag_dir: Option<&Path>) -> Completed {
        let bytes = self.raw.saturating_add(err.raw);
        let preview = cfg.mode == OutputMode::Preview && cfg.limit != 0;
        let mut dag_path = None;
        let mut dag_prefix = String::new();
        if let Some(dir) = dag_dir {
            // The job file and environment variable must not include a truncation marker,
            // compacted output, stderr, or an extra trailing newline.
            dag_path = output::write_spill(dir, |file| self.write_to(file)).ok();
            if preview {
                if let Some(path) = &self.file {
                    if let Ok(file) = File::open(path) {
                        let mut prefix = Vec::new();
                        let _ = file.take(32 * 1024 + 4).read_to_end(&mut prefix);
                        dag_prefix = String::from_utf8_lossy(&prefix).into_owned();
                    }
                } else {
                    dag_prefix = self.full.clone();
                }
            }
        }

        let original_len = self.size
            + err.size
            + usize::from(self.size != 0 && !self.ends_lf)
            + usize::from(err.size != 0 && !err.ends_lf)
            + if self.size != 0 && err.size != 0 {
                "[stderr]\n".len()
            } else {
                0
            };
        let mut combined = String::new();
        for stream in [&self, &err] {
            if stream.size == 0 {
                continue;
            }
            if !combined.is_empty() {
                combined.push_str("[stderr]\n");
            }
            if preview {
                combined.push_str(&stream.view);
            } else if cfg.compact {
                combined.push_str(&output::fold_compact(&stream.full));
            } else {
                combined.push_str(&stream.full);
            }
            if !combined.ends_with('\n') {
                combined.push('\n');
            }
        }
        let shortened = original_len > cfg.limit
            || combined.len() < original_len
            || combined
                .lines()
                .any(|line| line.len() > output::DEFAULT_MAX_LINE_BYTES);
        let capped = if cfg.limit != 0 && shortened {
            let path = cfg
                .scratch
                .as_deref()
                .and_then(|dir| self.save_combined(&mut err, dir).ok());
            output::cap_preview(combined, cfg.limit, original_len, path)
        } else {
            output::cap_output(combined, cfg.limit, cfg.scratch.as_deref())
        };
        self.cleanup();
        err.cleanup();
        Completed {
            bytes,
            stdout: if cfg.mode == OutputMode::Full {
                self.full
            } else if preview {
                dag_prefix
            } else if dag_dir.is_some() {
                self.full
            } else {
                String::new()
            },
            stderr: if cfg.mode == OutputMode::Full {
                err.full
            } else {
                String::new()
            },
            capped,
            dag_path,
        }
    }
}

pub struct Completed {
    pub bytes: usize,
    pub stdout: String,
    pub stderr: String,
    pub capped: CappedText,
    pub dag_path: Option<PathBuf>,
}

#[cfg(test)]
mod tests {
    use super::*;

    struct OneByte<'a>(&'a [u8]);

    impl Read for OneByte<'_> {
        fn read(&mut self, dest: &mut [u8]) -> io::Result<usize> {
            self.0.read(&mut dest[..1])
        }
    }

    #[test]
    fn sh_plus_capture_split_utf8_and_escapes() {
        let src = "\x1b[34m日本\x1b[0m\x1b]0;title\x1b\\📁\n";
        for mode in [OutputMode::Full, OutputMode::Preview] {
            let config = Config {
                mode,
                limit: 1024,
                compact: true,
                scratch: None,
            };
            let stream = Captured::read(OneByte(src.as_bytes()), config.clone()).unwrap();
            let result = stream.finish(Captured::default(), &config, None);
            assert_eq!(result.capped.text, "日本📁\n");
            assert_eq!(result.bytes, src.len());
            let bad = Captured::read(OneByte(b"\xffok\xe3\x81"), config.clone()).unwrap();
            let result = bad.finish(Captured::default(), &config, None);
            assert_eq!(result.capped.text, "\u{fffd}ok\u{fffd}\n");
        }
    }
}
