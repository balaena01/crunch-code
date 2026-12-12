//! Shared streaming readers. Only unencoded regular files may be read backwards.
use std::collections::VecDeque;
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write};

use deno_task_shell::{ExecuteResult, ShellCommandContext, ShellPipeWriter};
use encoding_rs::Encoding;
use encoding_rs_io::DecodeReaderBytesBuilder;
use futures::future::LocalBoxFuture;
use futures::FutureExt;

use crate::builtins::{arg_strings, ExecCtx, PipeReadAdapter};
use crate::builtins_read::{parse_slice_spec, SLICE_HELP};
use crate::policy::PathAccess;

const BLOCK: usize = 16 * 1024;

struct Writer(ShellPipeWriter);

impl Write for Writer {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.0.write_all(data)?;
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(crate) struct CheckedReader<'a, R>(pub R, pub &'a ExecCtx);

impl<R: Read> Read for CheckedReader<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.1.abort.is_aborted() {
            return Err(io::Error::other("cancelled"));
        }
        self.0.read(buf)
    }
}

#[derive(Clone, Copy)]
enum Selection {
    All,
    Numbered,
    First(usize),
    Last(usize),
    From(usize),
    Range(usize, usize),
}

struct Options {
    select: Selection,
    bytes: bool,
    files: Vec<String>,
    quiet: bool,
    encoding: Option<&'static Encoding>,
    decode: bool,
    help: bool,
}

impl Options {
    fn parse(name: &str, args: &[String]) -> Result<Self, String> {
        let mut opts = Self {
            select: match name {
                "head" => Selection::First(10),
                "tail" => Selection::Last(10),
                _ => Selection::All,
            },
            bytes: false,
            files: Vec::new(),
            quiet: !matches!(name, "head" | "tail"),
            encoding: None,
            decode: false,
            help: false,
        };
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            let s = arg.as_str();
            if s == "--" {
                opts.files.extend(args.cloned());
                break;
            } else if s == "--help" || (s == "-h" && name == "slice") {
                opts.help = true;
                return Ok(opts);
            } else if s == "--encoding" || s.starts_with("--encoding=") {
                let label = s
                    .strip_prefix("--encoding=")
                    .or_else(|| args.next().map(String::as_str))
                    .ok_or("--encoding requires a name")?;
                opts.decode = true;
                opts.encoding = crate::search_args::encoding(label)?;
            } else if name == "cat" && matches!(s, "-n" | "--number") {
                opts.select = Selection::Numbered;
            } else if matches!(name, "head" | "tail") && s.starts_with('-') && s != "-" {
                if matches!(s, "-q" | "--quiet" | "--silent") {
                    opts.quiet = true;
                    continue;
                }
                opts.bytes = s.starts_with("-c") || s.starts_with("--bytes");
                let raw = match s {
                    "-n" | "--lines" | "-c" | "--bytes" => {
                        args.next().ok_or("missing count")?.as_str()
                    }
                    _ => s
                        .strip_prefix("--lines=")
                        .or_else(|| s.strip_prefix("--bytes="))
                        .or_else(|| s.strip_prefix("-n"))
                        .or_else(|| s.strip_prefix("-c"))
                        .unwrap_or(&s[1..]),
                };
                let count = if name == "tail"
                    && (s.starts_with("-n")
                        || s.starts_with("-c")
                        || s.starts_with("--lines")
                        || s.starts_with("--bytes"))
                {
                    raw.strip_prefix('-').unwrap_or(raw)
                } else {
                    raw
                };
                let n = count
                    .parse::<usize>()
                    .map_err(|_| format!("invalid count or option: {s}"))?;
                opts.select = if name == "head" {
                    Selection::First(n)
                } else if raw.starts_with('+') {
                    Selection::From(n.saturating_sub(1))
                } else {
                    Selection::Last(n)
                };
            } else {
                opts.files.push(arg.clone());
            }
        }
        if name == "slice" {
            let (file, start, end) = parse_slice_spec(&opts.files)?;
            opts.files = vec![file];
            opts.select = Selection::Range(start, end);
        } else if opts.files.is_empty() {
            opts.files.push("-".into());
        }
        Ok(opts)
    }
}

// Ignore the final newline when counting backwards. Never allocate based on the user's count.
fn seek_tail(file: &mut File, count: usize, bytes: bool, ctx: &ExecCtx) -> io::Result<()> {
    let end = file.seek(SeekFrom::End(0))?;
    if count == 0 || bytes {
        file.seek(SeekFrom::Start(end.saturating_sub(count as u64)))?;
        return Ok(());
    }
    let mut buf = [0; BLOCK];
    let mut pos = end;
    let mut left = count;
    while pos > 0 {
        if ctx.abort.is_aborted() {
            return Err(io::Error::other("cancelled"));
        }
        let n = pos.min(BLOCK as u64) as usize;
        pos -= n as u64;
        file.seek(SeekFrom::Start(pos))?;
        file.read_exact(&mut buf[..n])?;
        for i in (0..n).rev() {
            let next = pos + i as u64 + 1;
            if buf[i] == b'\n' && next < end {
                left -= 1;
                if left == 0 {
                    file.seek(SeekFrom::Start(next))?;
                    return Ok(());
                }
            }
        }
    }
    file.rewind()
}

// Buffered inputs and transcoded streams cannot seek. Retain only the requested suffix.
fn tail_stream(
    mut reader: impl BufRead,
    out: &mut Writer,
    count: usize,
    bytes: bool,
) -> io::Result<()> {
    if count == 0 {
        return Ok(());
    }
    if bytes {
        let mut tail: VecDeque<u8> = VecDeque::new();
        loop {
            let part = reader.fill_buf()?;
            if part.is_empty() {
                break;
            }
            let n = part.len();
            let keep = &part[n.saturating_sub(count)..];
            tail.drain(..(tail.len() + keep.len()).saturating_sub(count));
            tail.extend(keep);
            reader.consume(n);
        }
        let (a, b) = tail.as_slices();
        out.write_all(a)?;
        return out.write_all(b);
    }
    let mut tail = VecDeque::new();
    let mut line = Vec::new();
    while reader.read_until(b'\n', &mut line)? != 0 {
        tail.push_back(line);
        line = if tail.len() > count {
            tail.pop_front().unwrap()
        } else {
            Vec::new()
        };
        line.clear();
    }
    for line in tail {
        out.write_all(&line)?;
    }
    Ok(())
}

// Number chunks as they arrive. Only slice normalizes CRLF and adds a final newline.
fn copy_numbered(
    mut reader: impl BufRead,
    out: &mut Writer,
    number: &mut usize,
    end: Option<usize>,
) -> io::Result<()> {
    let mut out = BufWriter::new(out);
    let mut start = true;
    let mut pending_cr = false;
    loop {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            break;
        }
        for part in chunk.split_inclusive(|&b| b == b'\n') {
            if start {
                if end.is_some_and(|last| *number > last) {
                    return out.flush();
                }
                if end.is_some() {
                    write!(out, "{number:>5}: ")?;
                } else {
                    write!(out, "{number:>6}\t")?;
                }
                *number = number.saturating_add(1);
            }
            start = part.ends_with(b"\n");
            if end.is_none() {
                out.write_all(part)?;
                continue;
            }
            if pending_cr && part != b"\n" {
                out.write_all(b"\r")?;
            }
            let body = part.strip_suffix(b"\n").unwrap_or(part);
            pending_cr = !start && body.ends_with(b"\r");
            out.write_all(body.strip_suffix(b"\r").unwrap_or(body))?;
            if start {
                out.write_all(b"\n")?;
                if end.is_some_and(|last| *number > last) {
                    return out.flush();
                }
            }
        }
        let used = chunk.len();
        reader.consume(used);
    }
    if pending_cr {
        out.write_all(b"\r")?;
    }
    if end.is_some() && !start {
        out.write_all(b"\n")?;
    }
    out.flush()
}

fn copy_selection(
    reader: &mut dyn Read,
    out: &mut Writer,
    select: Selection,
    bytes: bool,
    line_no: &mut usize,
) -> io::Result<()> {
    match select {
        Selection::All => {
            io::copy(reader, out)?;
        }
        Selection::First(n) if bytes => {
            io::copy(&mut reader.take(n as u64), out)?;
        }
        Selection::From(skip) if bytes => {
            io::copy(&mut reader.take(skip as u64), &mut io::sink())?;
            io::copy(reader, out)?;
        }
        Selection::Last(n) => tail_stream(BufReader::new(reader), out, n, bytes)?,
        Selection::First(n) => {
            let mut reader = BufReader::new(reader);
            let mut remaining = n;
            while remaining > 0 {
                let buf = reader.fill_buf()?;
                if buf.is_empty() {
                    break;
                }
                let mut take = buf.len();
                for (i, byte) in buf.iter().enumerate() {
                    if *byte == b'\n' {
                        remaining -= 1;
                        if remaining == 0 {
                            take = i + 1;
                            break;
                        }
                    }
                }
                out.write_all(&buf[..take])?;
                reader.consume(take);
            }
        }
        Selection::From(skip) | Selection::Range(skip, _) => {
            let mut reader = BufReader::new(reader);
            let skip = if matches!(select, Selection::Range(..)) {
                skip.saturating_sub(1)
            } else {
                skip
            };
            for _ in 0..skip {
                if reader.skip_until(b'\n')? == 0 {
                    return Ok(());
                }
            }
            if let Selection::Range(mut start, end) = select {
                copy_numbered(reader, out, &mut start, Some(end))?;
            } else {
                io::copy(&mut reader, out)?;
            }
        }
        Selection::Numbered => {
            copy_numbered(BufReader::new(reader), out, line_no, None)?;
        }
    }
    Ok(())
}

pub fn execute(
    name: &'static str,
    ctx: ExecCtx,
    context: ShellCommandContext,
) -> LocalBoxFuture<'static, ExecuteResult> {
    ctx.stats
        .used_builtin
        .store(true, std::sync::atomic::Ordering::Relaxed);
    let args = arg_strings(&context.args);
    let cwd = context.state.cwd().clone();
    let mut stdin = PipeReadAdapter(context.stdin);
    let mut stdout = Writer(context.stdout);
    let mut stderr = Writer(context.stderr);
    async move {
        let code = tokio::task::spawn_blocking(move || {
            let opts = match Options::parse(name, &args) {
                Ok(opts) => opts,
                Err(e) => {
                    let _ = writeln!(stderr, "{name}: {e}");
                    return 2;
                }
            };
            if opts.help {
                if name == "slice" {
                    let _ = stdout.write_all(SLICE_HELP.as_bytes());
                } else {
                    let flags = if name == "cat" {
                        "[-n]"
                    } else {
                        "[-n N | -c N] [-q]"
                    };
                    let _ = writeln!(stdout, "Usage: {name} {flags} [--encoding NAME] [FILE ...]");
                }
                return 0;
            }
            let mut line_no = 1;
            let mut code = 0;
            for (i, path) in opts.files.iter().enumerate() {
                if ctx.abort.is_aborted() {
                    return 124;
                }
                let result = (|| -> io::Result<()> {
                    let mut selection = opts.select;
                    let mut file;
                    let data;
                    let mut slice;
                    let source: &mut dyn Read = if path == "-" && name != "slice" {
                        &mut stdin
                    } else {
                        let resolved = ctx
                            .policy
                            .check_path(&cwd, path, PathAccess::Read)
                            .map_err(io::Error::other)?;
                        let meta = std::fs::metadata(&resolved)?;
                        if name == "cat"
                            && meta.is_file()
                            && meta.len() <= crate::cache::MAX_SINGLE_FILE_BYTES as u64
                        {
                            data = ctx
                                .cache
                                .read_file(&resolved, &ctx.policy)
                                .map_err(io::Error::other)?;
                            slice = data.as_slice();
                            &mut slice
                        } else {
                            file = File::open(&resolved)?;
                            if let Selection::Last(n) = selection {
                                if !opts.decode && meta.is_file() && meta.len() != 0 {
                                    seek_tail(&mut file, n, opts.bytes, &ctx)?;
                                    selection = Selection::All;
                                }
                            }
                            &mut file
                        }
                    };
                    if !opts.quiet && opts.files.len() > 1 && path != "-" {
                        if i > 0 {
                            writeln!(stdout)?;
                        }
                        writeln!(stdout, "==> {path} <==")?;
                    }
                    let mut input = CheckedReader(source, &ctx);
                    if opts.decode {
                        let mut decoded = DecodeReaderBytesBuilder::new()
                            .encoding(opts.encoding)
                            .strip_bom(true)
                            .build(input);
                        copy_selection(
                            &mut decoded,
                            &mut stdout,
                            selection,
                            opts.bytes,
                            &mut line_no,
                        )
                    } else {
                        copy_selection(&mut input, &mut stdout, selection, opts.bytes, &mut line_no)
                    }
                })();
                if let Err(e) = result {
                    if e.kind() == io::ErrorKind::BrokenPipe {
                        break;
                    }
                    let _ = writeln!(stderr, "{name}: {path}: {e}");
                    code = 1;
                }
            }
            code
        })
        .await
        .unwrap_or(1);
        ExecuteResult::from_exit_code(code)
    }
    .boxed_local()
}
