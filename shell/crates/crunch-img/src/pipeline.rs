//! Full character pixel-art processing pipeline matching `server/characters/pipeline.js`:
//! grid detection (`pixel_size`), block/area downsampling, weighted k-means palette reduction,
//! Bayer 1-bit preview, compare sheet generation, and end-to-end `import_character`.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::backdrop::{backdrop_issues, mask_of};
use crate::png::{decode_png, encode_png, RgbaImage};

const PORTRAIT_CELL: usize = 48;
const PORTRAIT_HEAD: f64 = 56.0;
const BAYER: [u8; 16] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

const CUTIN_KEYS: [&str; 4] = ["go", "win", "peak", "oops"];

struct AnimSpec {
    name: &'static str,
    frames: usize,
    fps: usize,
    loop_anim: bool,
    hold: bool,
    float_anim: bool,
}

const ANIMS: [AnimSpec; 8] = [
    AnimSpec { name: "idle", frames: 4, fps: 6, loop_anim: true, hold: false, float_anim: false },
    AnimSpec { name: "run", frames: 6, fps: 12, loop_anim: true, hold: false, float_anim: false },
    AnimSpec { name: "attack", frames: 4, fps: 12, loop_anim: false, hold: false, float_anim: false },
    AnimSpec { name: "cast", frames: 4, fps: 10, loop_anim: false, hold: false, float_anim: false },
    AnimSpec { name: "wait", frames: 4, fps: 4, loop_anim: true, hold: false, float_anim: false },
    AnimSpec { name: "hit", frames: 2, fps: 10, loop_anim: false, hold: false, float_anim: true },
    AnimSpec { name: "down", frames: 4, fps: 8, loop_anim: false, hold: true, float_anim: false },
    AnimSpec { name: "win", frames: 4, fps: 8, loop_anim: false, hold: true, float_anim: true },
];

const FACE_KEYS: [&str; 9] = [
    "normal", "blink", "watch", "think", "work", "you", "done", "fail", "peak",
];

#[derive(Debug, Clone, Copy)]
pub struct GridFit {
    pub p: usize,
    pub phase: usize,
    pub score: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct BBox {
    pub x0: usize,
    pub y0: usize,
    pub x1: usize,
    pub y1: usize,
}

pub fn pixel_size(img: &RgbaImage, mask: &[u8]) -> GridFit {
    let w = img.width;
    let h = img.height;
    let data = &img.data;
    let mut edges: Vec<usize> = Vec::new();
    let mut y = 0usize;
    while y < h {
        for x in 1..w {
            let i = y * w + x;
            if mask[i] == 0 && mask[i - 1] == 0 {
                continue;
            }
            let a = i * 4;
            let b = (i - 1) * 4;
            let d = if mask[i] != mask[i - 1] {
                999
            } else {
                (data[a] as i32 - data[b] as i32).abs()
                    + (data[a + 1] as i32 - data[b + 1] as i32).abs()
                    + (data[a + 2] as i32 - data[b + 2] as i32).abs()
            };
            if d > 60 {
                edges.push(x);
            }
        }
        y += 3;
    }
    if edges.len() < 50 {
        return GridFit {
            p: ((w as f64 / 128.0).round() as usize).max(1),
            phase: 0,
            score: 0.0,
        };
    }
    let mut best: Vec<GridFit> = Vec::with_capacity(46);
    for p in 3..=48 {
        let mut hist = vec![0usize; p];
        for &x in &edges {
            hist[x % p] += 1;
        }
        let mut top = 0.0f64;
        let mut phase = 0usize;
        for k in 0..p {
            let s = hist[k] as f64
                + hist[(k + 1) % p] as f64 * 0.5
                + hist[(k + p - 1) % p] as f64 * 0.5;
            if s > top {
                top = s;
                phase = k;
            }
        }
        best.push(GridFit {
            p,
            phase,
            score: top / edges.len() as f64,
        });
    }
    let max_score = best.iter().map(|b| b.score).fold(0.0f64, f64::max);
    let mut cand: Vec<GridFit> = best
        .into_iter()
        .filter(|b| b.score >= max_score * 0.9)
        .collect();
    cand.sort_by_key(|a| std::cmp::Reverse(a.p));
    cand[0]
}

#[allow(clippy::too_many_arguments)]
pub fn downsample(
    img: &RgbaImage,
    mask: &[u8],
    p: usize,
    phase: usize,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
) -> RgbaImage {
    let w = img.width;
    let h = img.height;
    let data = &img.data;
    let pf = p as f64;
    let phf = phase as f64;
    let ax0 = ((x0 - phf) / pf).ceil() as isize;
    let ay0 = ((y0 - phf) / pf).ceil() as isize;
    let aw = (((x1 - phf) / pf).floor() as isize - ax0).max(0) as usize;
    let ah = (((y1 - phf) / pf).floor() as isize - ay0).max(0) as usize;
    let mut out = RgbaImage::blank(aw.max(1), ah.max(1));
    let m = ((pf * 0.2).floor() as isize).max(1);

    let mut counts: HashMap<u16, [u64; 4]> = HashMap::new();
    for ay in 0..ah {
        for ax in 0..aw {
            let bx = (phf + (ax0 + ax as isize) as f64 * pf).round() as isize;
            let by = (phf + (ay0 + ay as isize) as f64 * pf).round() as isize;
            counts.clear();
            let mut opaque = 0usize;
            let mut total = 0usize;
            for y in (by + m)..(by + p as isize - m) {
                for x in (bx + m)..(bx + p as isize - m) {
                    if x < 0 || y < 0 || x >= w as isize || y >= h as isize {
                        continue;
                    }
                    total += 1;
                    let i = (y as usize) * w + (x as usize);
                    if mask[i] == 0 {
                        continue;
                    }
                    opaque += 1;
                    let r = data[i * 4];
                    let g = data[i * 4 + 1];
                    let b = data[i * 4 + 2];
                    let k = (((r >> 3) as u16) << 10) | (((g >> 3) as u16) << 5) | ((b >> 3) as u16);
                    let e = counts.entry(k).or_insert([0; 4]);
                    e[0] += 1;
                    e[1] += r as u64;
                    e[2] += g as u64;
                    e[3] += b as u64;
                }
            }
            if total == 0 || (opaque as f64) < (total as f64) * 0.5 {
                continue;
            }
            let Some(top) = counts.values().max_by_key(|c| c[0]) else {
                continue;
            };
            let o = (ay * out.width + ax) * 4;
            out.data[o] = (top[1] as f64 / top[0] as f64).round().clamp(0.0, 255.0) as u8;
            out.data[o + 1] = (top[2] as f64 / top[0] as f64).round().clamp(0.0, 255.0) as u8;
            out.data[o + 2] = (top[3] as f64 / top[0] as f64).round().clamp(0.0, 255.0) as u8;
            out.data[o + 3] = 255;
        }
    }
    out
}

pub fn downsample_area(
    img: &RgbaImage,
    mask: &[u8],
    p: f64,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
) -> RgbaImage {
    let w = img.width;
    let h = img.height;
    let data = &img.data;
    let aw = (((x1 - x0) / p).floor() as usize).max(1);
    let ah = (((y1 - y0) / p).floor() as usize).max(1);
    let mut out = RgbaImage::blank(aw, ah);

    for ay in 0..ah {
        for ax in 0..aw {
            let bx0 = (x0 + ax as f64 * p).round().max(0.0) as usize;
            let by0 = (y0 + ay as f64 * p).round().max(0.0) as usize;
            let bx1 = ((x0 + (ax + 1) as f64 * p).round().max(0.0) as usize).min(w);
            let by1 = ((y0 + (ay + 1) as f64 * p).round().max(0.0) as usize).min(h);
            let mut total = 0usize;
            let mut opaque = 0usize;
            let mut dark = [0u64; 4];
            let mut light = [0u64; 4];
            for y in by0..by1 {
                for x in bx0..bx1 {
                    total += 1;
                    let i = y * w + x;
                    if mask[i] == 0 {
                        continue;
                    }
                    opaque += 1;
                    let r = data[i * 4];
                    let g = data[i * 4 + 1];
                    let b = data[i * 4 + 2];
                    let lum = 0.2126 * r as f64 + 0.7152 * g as f64 + 0.0722 * b as f64;
                    let acc = if lum < 60.0 { &mut dark } else { &mut light };
                    acc[0] += 1;
                    acc[1] += r as u64;
                    acc[2] += g as u64;
                    acc[3] += b as u64;
                }
            }
            if total == 0 || (opaque as f64) < (total as f64) * 0.45 {
                continue;
            }
            let use_arr = if (dark[0] as f64) >= (opaque as f64) * 0.3 || light[0] == 0 {
                dark
            } else {
                light
            };
            let o = (ay * aw + ax) * 4;
            out.data[o] = (use_arr[1] as f64 / use_arr[0] as f64).round().clamp(0.0, 255.0) as u8;
            out.data[o + 1] =
                (use_arr[2] as f64 / use_arr[0] as f64).round().clamp(0.0, 255.0) as u8;
            out.data[o + 2] =
                (use_arr[3] as f64 / use_arr[0] as f64).round().clamp(0.0, 255.0) as u8;
            out.data[o + 3] = 255;
        }
    }
    out
}

#[inline]
fn color_dist(a: [f64; 3], b: [f64; 3]) -> f64 {
    let dr = a[0] - b[0];
    let dg = a[1] - b[1];
    let db = a[2] - b[2];
    dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11
}

pub fn reduce_palette(images: &mut [&mut RgbaImage], k: usize) -> usize {
    let mut pts: Vec<[f64; 3]> = Vec::new();
    for im in images.iter() {
        let mut i = 0;
        while i < im.data.len() {
            if im.data[i + 3] != 0 {
                pts.push([im.data[i] as f64, im.data[i + 1] as f64, im.data[i + 2] as f64]);
            }
            i += 4;
        }
    }
    if pts.is_empty() {
        return 0;
    }

    let mut freq: BTreeMap<u16, (usize, [f64; 3])> = BTreeMap::new();
    for &p in &pts {
        let key = ((((p[0] as u8) >> 4) as u16) << 8)
            | ((((p[1] as u8) >> 4) as u16) << 4)
            | (((p[2] as u8) >> 4) as u16);
        let e = freq.entry(key).or_insert((0, [0.0; 3]));
        e.0 += 1;
        e.1[0] += p[0];
        e.1[1] += p[1];
        e.1[2] += p[2];
    }

    struct Grp {
        n: usize,
        c: [f64; 3],
    }
    let mut groups: Vec<Grp> = freq
        .into_values()
        .map(|(n, s)| Grp {
            n,
            c: [s[0] / n as f64, s[1] / n as f64, s[2] / n as f64],
        })
        .collect();
    groups.sort_by_key(|a| std::cmp::Reverse(a.n));

    let mut cents: Vec<[f64; 3]> = vec![groups[0].c];
    let mut min_d: Vec<f64> = groups.iter().map(|g| color_dist(g.c, groups[0].c)).collect();
    let target = k.min(groups.len());
    while cents.len() < target {
        let mut bi: Option<usize> = None;
        let mut bs = -1.0f64;
        for (i, g) in groups.iter().enumerate() {
            let s = min_d[i] * (g.n as f64).sqrt();
            if s > bs {
                bs = s;
                bi = Some(i);
            }
        }
        let Some(idx) = bi else {
            break;
        };
        if bs <= 0.0 {
            break;
        }
        let picked = groups[idx].c;
        cents.push(picked);
        for (i, g) in groups.iter().enumerate() {
            let d = color_dist(g.c, picked);
            if d < min_d[i] {
                min_d[i] = d;
            }
        }
    }

    let near = |p: [f64; 3], cents: &[[f64; 3]]| -> usize {
        let mut bi = 0usize;
        let mut bd = f64::INFINITY;
        for (i, &c) in cents.iter().enumerate() {
            let d = color_dist(p, c);
            if d < bd {
                bd = d;
                bi = i;
            }
        }
        bi
    };

    for _ in 0..8 {
        let mut sums = vec![[0.0f64; 4]; cents.len()];
        for &p in &pts {
            let idx = near(p, &cents);
            sums[idx][0] += p[0];
            sums[idx][1] += p[1];
            sums[idx][2] += p[2];
            sums[idx][3] += 1.0;
        }
        for (c, s) in cents.iter_mut().zip(sums.iter()) {
            if s[3] > 0.0 {
                *c = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
            }
        }
    }

    for im in images.iter_mut() {
        let mut i = 0;
        while i < im.data.len() {
            if im.data[i + 3] != 0 {
                let c = cents[near(
                    [im.data[i] as f64, im.data[i + 1] as f64, im.data[i + 2] as f64],
                    &cents,
                )];
                im.data[i] = c[0].round().clamp(0.0, 255.0) as u8;
                im.data[i + 1] = c[1].round().clamp(0.0, 255.0) as u8;
                im.data[i + 2] = c[2].round().clamp(0.0, 255.0) as u8;
            }
            i += 4;
        }
    }
    cents.len()
}

pub fn bbox(im: &RgbaImage) -> Option<BBox> {
    let mut x0 = im.width;
    let mut y0 = im.height;
    let mut x1: isize = -1;
    let mut y1: isize = -1;
    for y in 0..im.height {
        for x in 0..im.width {
            if im.data[(y * im.width + x) * 4 + 3] != 0 {
                if x < x0 {
                    x0 = x;
                }
                if (x as isize) > x1 {
                    x1 = x as isize;
                }
                if y < y0 {
                    y0 = y;
                }
                if (y as isize) > y1 {
                    y1 = y as isize;
                }
            }
        }
    }
    if x1 < 0 {
        None
    } else {
        Some(BBox {
            x0,
            y0,
            x1: x1 as usize,
            y1: y1 as usize,
        })
    }
}

pub fn blit(src: &RgbaImage, dst: &mut RgbaImage, dx: isize, dy: isize) {
    for y in 0..src.height {
        let ty = y as isize + dy;
        if ty < 0 || ty >= dst.height as isize {
            continue;
        }
        let tyu = ty as usize;
        for x in 0..src.width {
            let s = (y * src.width + x) * 4;
            if src.data[s + 3] == 0 {
                continue;
            }
            let tx = x as isize + dx;
            if tx < 0 || tx >= dst.width as isize {
                continue;
            }
            let d = (tyu * dst.width + tx as usize) * 4;
            dst.data[d..d + 4].copy_from_slice(&src.data[s..s + 4]);
        }
    }
}

pub fn crop(im: &RgbaImage, b: BBox, pad: usize) -> RgbaImage {
    let mut out = RgbaImage::blank(
        b.x1 - b.x0 + 1 + pad * 2,
        b.y1 - b.y0 + 1 + pad * 2,
    );
    blit(
        im,
        &mut out,
        pad as isize - b.x0 as isize,
        pad as isize - b.y0 as isize,
    );
    out
}

pub fn scale_nearest(im: &RgbaImage, n: usize) -> RgbaImage {
    let mut out = RgbaImage::blank(im.width * n, im.height * n);
    for y in 0..out.height {
        let sy = y / n;
        for x in 0..out.width {
            let sx = x / n;
            let s = (sy * im.width + sx) * 4;
            let d = (y * out.width + x) * 4;
            out.data[d..d + 4].copy_from_slice(&im.data[s..s + 4]);
        }
    }
    out
}

pub fn mono(im: &RgbaImage) -> RgbaImage {
    let mut out = RgbaImage::blank(im.width, im.height);
    for y in 0..im.height {
        for x in 0..im.width {
            let i = (y * im.width + x) * 4;
            if im.data[i + 3] == 0 {
                continue;
            }
            let lum = (0.2126 * im.data[i] as f64
                + 0.7152 * im.data[i + 1] as f64
                + 0.0722 * im.data[i + 2] as f64)
                / 255.0;
            let t = ((lum - 0.06) * 1.18).clamp(0.0, 1.0);
            let thresh = (BAYER[((y & 3) << 2) | (x & 3)] as f64 + 0.5) / 16.0;
            let v: u8 = if t > thresh { 241 } else { 14 };
            out.data[i] = v;
            out.data[i + 1] = v;
            out.data[i + 2] = v;
            out.data[i + 3] = 255;
        }
    }
    out
}

fn crop_to(img: &RgbaImage, b: [isize; 4], target_h: usize) -> RgbaImage {
    let x = b[0].clamp(0, img.width.saturating_sub(1) as isize) as usize;
    let y = b[1].clamp(0, img.height.saturating_sub(1) as isize) as usize;
    let w = (b[2].max(1) as usize).min(img.width.saturating_sub(x).max(1));
    let h = (b[3].max(1) as usize).min(img.height.saturating_sub(y).max(1));
    let k = target_h as f64 / h as f64;
    let ow = ((w as f64 * k).round() as usize).max(1);
    let mut out = RgbaImage::blank(ow, target_h);
    for oy in 0..target_h {
        let sy = y + ((oy as f64 / k) as usize).min(h - 1);
        for ox in 0..ow {
            let sx = x + ((ox as f64 / k) as usize).min(w - 1);
            let s = (sy * img.width + sx) * 4;
            let d = (oy * ow + ox) * 4;
            let a = img.data[s + 3] as f64 / 255.0;
            out.data[d] = (img.data[s] as f64 * a + 22.0 * (1.0 - a)).round().clamp(0.0, 255.0) as u8;
            out.data[d + 1] =
                (img.data[s + 1] as f64 * a + 24.0 * (1.0 - a)).round().clamp(0.0, 255.0) as u8;
            out.data[d + 2] =
                (img.data[s + 2] as f64 * a + 30.0 * (1.0 - a)).round().clamp(0.0, 255.0) as u8;
            out.data[d + 3] = 255;
        }
    }
    out
}

fn latest_raw(dir: &Path, asset: &str) -> Option<PathBuf> {
    let raw = dir.join("raw");
    let rd = fs::read_dir(&raw).ok()?;
    let prefix = asset;
    let mut best: Option<(u64, PathBuf)> = None;
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".png") || !name.starts_with(prefix) {
            continue;
        }
        let stem = &name[prefix.len()..name.len() - 4];
        let v = if stem.is_empty() {
            1u64
        } else if let Some(rest) = stem.strip_prefix("-v") {
            match rest.parse::<u64>() {
                Ok(n) => n,
                Err(_) => continue,
            }
        } else {
            continue;
        };
        if best.as_ref().is_none_or(|(bv, _)| v > *bv) {
            best = Some((v, entry.path()));
        }
    }
    best.map(|(_, p)| p)
}

fn read_boxes(raw_file: &Path) -> HashMap<String, [isize; 4]> {
    let mut boxes = HashMap::new();
    let s = raw_file.to_string_lossy();
    let Some(base) = s.strip_suffix(".png") else {
        return boxes;
    };
    for ext in [".check.txt", ".boxes.txt"] {
        let p = PathBuf::from(format!("{base}{ext}"));
        let Ok(txt) = fs::read_to_string(&p) else {
            continue;
        };
        for line in txt.lines() {
            let trimmed = line.trim();
            if trimmed.len() < 5 || !trimmed[..4].eq_ignore_ascii_case("box ") {
                continue;
            }
            let Some((left, right)) = trimmed[4..].split_once(':') else {
                continue;
            };
            let label = left.trim().to_ascii_lowercase();
            let nums: Vec<isize> = right
                .split(|c: char| c.is_ascii_whitespace() || c == ',')
                .filter(|t| !t.is_empty())
                .filter_map(|t| t.parse::<isize>().ok())
                .collect();
            if nums.len() >= 4 {
                boxes.insert(label, [nums[0], nums[1], nums[2], nums[3]]);
            }
        }
    }
    boxes
}

fn note_backdrop(raw_file: &Path, img: &RgbaImage, mask: &[u8]) -> usize {
    let lines = backdrop_issues(img.width, img.height, mask);
    let s = raw_file.to_string_lossy();
    if let Some(base) = s.strip_suffix(".png") {
        let out = PathBuf::from(format!("{base}.bg.txt"));
        if !lines.is_empty() {
            let _ = fs::write(&out, format!("{}\n", lines.join("\n")));
        } else {
            let _ = fs::remove_file(&out);
        }
    }
    lines.len()
}

fn compare_sheet(
    dir: &Path,
    sheet: &Value,
    raw_file: &Path,
    img: &RgbaImage,
    out_file: &Path,
    ref_cache: &mut HashMap<PathBuf, RgbaImage>,
) -> usize {
    let boxes = read_boxes(raw_file);
    let Some(cmp_arr) = sheet.get("compare").and_then(|v| v.as_array()) else {
        return 0;
    };
    let mut rows: Vec<(RgbaImage, RgbaImage)> = Vec::new();
    for c in cmp_arr {
        let Some(label) = c.get("label").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(ref_rel) = c.get("ref").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(box_arr) = c.get("box").and_then(|v| v.as_array()) else {
            continue;
        };
        if box_arr.len() < 4 {
            continue;
        }
        let ref_box = [
            box_arr[0].as_i64().unwrap_or(0) as isize,
            box_arr[1].as_i64().unwrap_or(0) as isize,
            box_arr[2].as_i64().unwrap_or(1) as isize,
            box_arr[3].as_i64().unwrap_or(1) as isize,
        ];
        let low = label.to_ascii_lowercase();
        let found = boxes.get(&low).copied().or_else(|| {
            boxes
                .iter()
                .find(|(k, _)| k.starts_with(&low))
                .map(|(_, &v)| v)
        });
        let Some(at) = found else {
            continue;
        };
        let ref_file = dir.join(ref_rel);
        if !ref_file.exists() {
            continue;
        }
        if !ref_cache.contains_key(&ref_file) {
            if let Ok(bytes) = fs::read(&ref_file) {
                if let Ok(dec) = decode_png(&bytes) {
                    ref_cache.insert(ref_file.clone(), dec);
                }
            }
        }
        let Some(ref_im) = ref_cache.get(&ref_file) else {
            continue;
        };
        let pad_n = 0.06;
        let padded = [
            (at[0] as f64 - pad_n * at[2] as f64).round() as isize,
            (at[1] as f64 - pad_n * at[3] as f64).round() as isize,
            (at[2] as f64 * (1.0 + 2.0 * pad_n)).round() as isize,
            (at[3] as f64 * (1.0 + 2.0 * pad_n)).round() as isize,
        ];
        rows.push((crop_to(ref_im, ref_box, 200), crop_to(img, padded, 200)));
    }
    if rows.is_empty() {
        return 0;
    }
    let w = rows
        .iter()
        .map(|(a, b)| a.width + b.width)
        .max()
        .unwrap_or(0)
        + 40;
    let mut out = RgbaImage::blank(w, rows.len() * 216 + 16);
    for px in out.data.as_chunks_mut::<4>().0 {
        px[0] = 40;
        px[1] = 42;
        px[2] = 50;
        px[3] = 255;
    }
    for (i, (a, b)) in rows.iter().enumerate() {
        let y = (12 + i * 216) as isize;
        blit(a, &mut out, 12, y);
        blit(b, &mut out, 28 + a.width as isize, y);
    }
    if let Some(parent) = out_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(encoded) = encode_png(&out) {
        let _ = fs::write(out_file, encoded);
    }
    rows.len()
}

#[derive(Debug, Clone, Deserialize)]
pub struct ImportCharacterRequest {
    pub dir: String,
    pub out_dir: String,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub only: Option<Vec<String>>,
    #[serde(default)]
    pub target_height: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportCharacterResult {
    pub report: Vec<String>,
    pub out: String,
    pub manifest: Value,
    pub elapsed_us: u64,
}

#[inline]
fn js_round(v: f64) -> isize {
    (v + 0.5).floor() as isize
}

fn want_asset(only: &Option<Vec<String>>, name: &str) -> bool {
    let Some(list) = only else {
        return true;
    };
    list.iter()
        .any(|o| name == o || name.starts_with(&format!("{o}-")) || o.starts_with(&format!("{name}-")))
}

struct PreviewItem {
    kind: &'static str,
    art: RgbaImage,
}

struct FrameCrop {
    art: RgbaImage,
    b: BBox,
}

struct ArenaEntry {
    anim_idx: usize,
    got: Vec<Option<FrameCrop>>,
    file_name: String,
    p: f64,
    size: String,
    bg_left: usize,
}

pub fn import_character(req: &ImportCharacterRequest) -> Result<ImportCharacterResult, String> {
    let t0 = std::time::Instant::now();
    let dir = Path::new(&req.dir);
    let out_dir = Path::new(&req.out_dir);
    let target_height = req.target_height.unwrap_or(64).max(1) as f64;
    let id = req.id.clone().unwrap_or_else(|| {
        dir.file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "character".to_string())
    });

    let sheet_path = dir.join("character.json");
    let sheet_txt = fs::read_to_string(&sheet_path)
        .map_err(|_| format!("no character.json in {}", dir.display()))?;
    let sheet: Value =
        serde_json::from_str(&sheet_txt).map_err(|e| format!("invalid character.json: {e}"))?;

    fs::create_dir_all(out_dir).map_err(|e| format!("mkdir outDir failed: {e}"))?;

    let before: Value = fs::read_to_string(out_dir.join("character.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));

    let mut cutins_map: Map<String, Value> = before
        .get("cutins")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    let mut arena_val: Value = before.get("arena").cloned().unwrap_or(Value::Null);
    let mut portrait_val: Option<Value> = before.get("portrait").cloned();

    let mut report: Vec<String> = Vec::new();
    let mut previews: Vec<PreviewItem> = Vec::new();
    let mut ref_cache: HashMap<PathBuf, RgbaImage> = HashMap::new();

    // 1. Cut-ins
    for k in CUTIN_KEYS {
        let asset_name = format!("cutin-{k}");
        if !want_asset(&req.only, &asset_name) {
            continue;
        }
        let Some(f) = latest_raw(dir, &asset_name) else {
            continue;
        };
        let bytes = fs::read(&f).map_err(|e| format!("read {}: {e}", f.display()))?;
        let img = decode_png(&bytes)?;
        let mask = mask_of(&img, 1, 1);
        let bg_left = note_backdrop(&f, &img, &mask);
        let g = pixel_size(&img, &mask);
        let art0 = downsample(&img, &mask, g.p, g.phase, 0.0, 0.0, img.width as f64, img.height as f64);
        let Some(b) = bbox(&art0) else {
            continue;
        };
        let mut art = crop(&art0, b, 1);
        let colors = reduce_palette(&mut [&mut art], 32);
        let out_name = format!("cutin-{k}.png");
        fs::write(out_dir.join(&out_name), encode_png(&art)?)
            .map_err(|e| format!("write {out_name}: {e}"))?;
        cutins_map.insert(k.to_string(), Value::String(out_name.clone()));
        let parts = compare_sheet(
            dir,
            &sheet,
            &f,
            &img,
            &dir.join("compare").join(&out_name),
            &mut ref_cache,
        );
        let fname = f
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let cmp_str = if parts > 0 {
            format!("compare: {parts} parts")
        } else {
            "compare: no boxes (run locate)".to_string()
        };
        let bg_str = if bg_left > 0 {
            " · BACKGROUND LEFT (redraw)"
        } else {
            ""
        };
        report.push(format!(
            "cutin-{k}: {fname} {}×{} → {}×{} art px (pixel {}px, grid fit {}%, {colors} colours) · {cmp_str}{bg_str}",
            img.width,
            img.height,
            art.width,
            art.height,
            g.p,
            (g.score * 100.0) as i64
        ));
        previews.push(PreviewItem { kind: "cutin", art });
    }

    // 2. Arena sprite sheets
    let mut frames: Vec<ArenaEntry> = Vec::new();
    if want_asset(&req.only, "arena") {
        for (anim_idx, a) in ANIMS.iter().enumerate() {
            let asset_name = format!("arena-{}", a.name);
            let Some(f) = latest_raw(dir, &asset_name) else {
                continue;
            };
            let bytes = fs::read(&f).map_err(|e| format!("read {}: {e}", f.display()))?;
            let img = decode_png(&bytes)?;
            let mask = mask_of(&img, 3, 2);
            let bg_left = note_backdrop(&f, &img, &mask);
            let cw = img.width as f64 / 3.0;
            let ch = img.height as f64 / 2.0;
            let mut heights: Vec<usize> = Vec::new();
            for i in 0..a.frames {
                let cx = ((i % 3) as f64 * cw).round() as usize;
                let cy = ((i / 3) as f64 * ch).round() as usize;
                let max_y = ((cy as f64 + ch).ceil() as usize).min(img.height);
                let max_x = ((cx as f64 + cw).ceil() as usize).min(img.width);
                let mut top: isize = -1;
                let mut bottom: isize = -1;
                for y in cy..max_y {
                    let mut any = false;
                    for x in cx..max_x {
                        if mask[y * img.width + x] != 0 {
                            any = true;
                            break;
                        }
                    }
                    if any {
                        if top < 0 {
                            top = y as isize;
                        }
                        bottom = y as isize;
                    }
                }
                if top >= 0 {
                    heights.push((bottom - top + 1) as usize);
                }
            }
            heights.sort_unstable();
            let med_h = if heights.is_empty() {
                ch * 0.6
            } else {
                heights[heights.len() >> 1] as f64
            };
            let p = (med_h / target_height).max(2.0);
            let mut got = Vec::with_capacity(a.frames);
            for i in 0..a.frames {
                let cx = (i % 3) as f64 * cw;
                let cy = (i / 3) as f64 * ch;
                let art = downsample_area(&img, &mask, p, cx, cy, cx + cw, cy + ch);
                got.push(bbox(&art).map(|b| FrameCrop {
                    art: crop(&art, b, 0),
                    b,
                }));
            }
            frames.push(ArenaEntry {
                anim_idx,
                got,
                file_name: f
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                p,
                size: format!("{}×{}", img.width, img.height),
                bg_left,
            });
        }
    }

    if !frames.is_empty() {
        {
            let mut all_refs: Vec<&mut RgbaImage> = Vec::new();
            for f in &mut frames {
                for slot in &mut f.got {
                    if let Some(fc) = slot.as_mut() {
                        all_refs.push(&mut fc.art);
                    }
                }
            }
            reduce_palette(&mut all_refs, 24);
        }
        let max_w = frames
            .iter()
            .flat_map(|f| f.got.iter().flatten().map(|x| x.art.width))
            .max()
            .unwrap_or(1);
        let max_h = frames
            .iter()
            .flat_map(|f| f.got.iter().flatten().map(|x| x.art.height))
            .max()
            .unwrap_or(1);
        let cell = (max_w.max(max_h) + 8).div_ceil(8) * 8;
        let feet = cell - 4;
        let cols = 6usize;
        let mut sheet_img = RgbaImage::blank(cell * cols, cell * ANIMS.len());
        let mut rows_json: Vec<Value> = Vec::with_capacity(ANIMS.len());

        for (r, a) in ANIMS.iter().enumerate() {
            let found = frames.iter().find(|f| f.anim_idx == r);
            rows_json.push(json!({
                "name": a.name,
                "frames": if found.is_some() { a.frames } else { 0 },
                "fps": a.fps,
                "loop": a.loop_anim,
                "hold": a.hold,
            }));
            let Some(entry) = found else {
                continue;
            };
            let lowest = entry
                .got
                .iter()
                .flatten()
                .map(|x| x.b.y1)
                .max()
                .unwrap_or(0);
            for (i, slot) in entry.got.iter().enumerate() {
                let Some(x) = slot else {
                    continue;
                };
                let im = &x.art;
                let mut sx = 0usize;
                let mut n = 0usize;
                let y_start = (im.height as f64 * 0.65).floor() as usize;
                for y in y_start..im.height {
                    for xx in 0..im.width {
                        if im.data[(y * im.width + xx) * 4 + 3] != 0 {
                            sx += xx;
                            n += 1;
                        }
                    }
                }
                let centre = if n > 0 {
                    sx as f64 / n as f64
                } else {
                    im.width as f64 / 2.0
                };
                let dx = js_round(cell as f64 / 2.0 - centre);
                let dy = if a.float_anim {
                    feet as isize - im.height as isize - (lowest as isize - x.b.y1 as isize)
                } else {
                    feet as isize - im.height as isize
                };
                let mut tile = RgbaImage::blank(cell, cell);
                blit(im, &mut tile, dx, dy);
                blit(&tile, &mut sheet_img, (i * cell) as isize, (r * cell) as isize);
            }
            let bg_str = if entry.bg_left > 0 {
                " · BACKGROUND LEFT (redraw)"
            } else {
                ""
            };
            let ok_cnt = entry.got.iter().filter(|x| x.is_some()).count();
            report.push(format!(
                "arena-{}: {} {} → {ok_cnt}/{} frames (1 art pixel = {:.1}px){bg_str}",
                a.name, entry.file_name, entry.size, a.frames, entry.p
            ));
        }

        fs::write(out_dir.join("arena.png"), encode_png(&sheet_img)?)
            .map_err(|e| format!("write arena.png: {e}"))?;
        let idle_or_first = frames
            .iter()
            .find(|f| ANIMS[f.anim_idx].name == "idle")
            .unwrap_or(&frames[0]);
        let mut stand: Vec<usize> = idle_or_first
            .got
            .iter()
            .flatten()
            .map(|x| x.art.height)
            .collect();
        stand.sort_unstable();
        let figure = stand.get(stand.len() >> 1).copied().unwrap_or(0);
        arena_val = json!({
            "file": "arena.png",
            "cell": cell,
            "cols": cols,
            "feet": feet,
            "figure": figure,
            "facing": "right",
            "rows": rows_json,
        });

        for (r, a) in ANIMS.iter().enumerate() {
            if !frames.iter().any(|f| f.anim_idx == r) {
                continue;
            }
            let mut row = RgbaImage::blank(cell * a.frames, cell);
            blit(&sheet_img, &mut row, 0, -((r * cell) as isize));
            previews.push(PreviewItem { kind: "arena", art: row });
        }
    }

    // 3. Portrait (3x3 -> 9x1 strip)
    if want_asset(&req.only, "portrait") {
        if let Some(pf) = latest_raw(dir, "portrait") {
            let bytes = fs::read(&pf).map_err(|e| format!("read {}: {e}", pf.display()))?;
            let img = decode_png(&bytes)?;
            let mask = mask_of(&img, 3, 3);
            let bg_left = note_backdrop(&pf, &img, &mask);
            let cw = img.width as f64 / 3.0;
            let ch = img.height as f64 / 3.0;
            let mut hs: Vec<usize> = Vec::new();
            let mut cells: Vec<(usize, usize)> = Vec::with_capacity(FACE_KEYS.len());
            for i in 0..FACE_KEYS.len() {
                let cx = ((i % 3) as f64 * cw).round() as usize;
                let cy = ((i / 3) as f64 * ch).round() as usize;
                let max_y = ((cy as f64 + ch).ceil() as usize).min(img.height);
                let max_x = ((cx as f64 + cw).ceil() as usize).min(img.width);
                let mut top: isize = -1;
                let mut bottom: isize = -1;
                for y in cy..max_y {
                    let mut any = false;
                    for x in cx..max_x {
                        if mask[y * img.width + x] != 0 {
                            any = true;
                            break;
                        }
                    }
                    if any {
                        if top < 0 {
                            top = y as isize;
                        }
                        bottom = y as isize;
                    }
                }
                cells.push((cx, cy));
                if top >= 0 {
                    hs.push((bottom - top + 1) as usize);
                }
            }
            hs.sort_unstable();
            let med_h = if hs.is_empty() {
                ch * 0.8
            } else {
                hs[hs.len() >> 1] as f64
            };
            let p = (med_h / PORTRAIT_HEAD).max(2.0);
            let mut got: Vec<Option<FrameCrop>> = cells
                .iter()
                .map(|&(cx, cy)| {
                    let art = downsample_area(
                        &img,
                        &mask,
                        p,
                        cx as f64,
                        cy as f64,
                        cx as f64 + cw,
                        cy as f64 + ch,
                    );
                    bbox(&art).map(|b| FrameCrop {
                        art: crop(&art, b, 0),
                        b,
                    })
                })
                .collect();
            let ok_count = got.iter().filter(|x| x.is_some()).count();
            if ok_count > 0 {
                {
                    let mut refs: Vec<&mut RgbaImage> =
                        got.iter_mut().flatten().map(|x| &mut x.art).collect();
                    reduce_palette(&mut refs, 32);
                }
                let mut cxs: Vec<f64> = got
                    .iter()
                    .flatten()
                    .map(|x| (x.b.x0 + x.b.x1) as f64 / 2.0)
                    .collect();
                cxs.sort_by(|a, b| a.total_cmp(b));
                let cxm = cxs[cxs.len() >> 1];

                let mut bys: Vec<usize> = got.iter().flatten().map(|x| x.b.y1).collect();
                bys.sort_unstable();
                let bym = bys[bys.len() >> 1] as f64;

                let c = PORTRAIT_CELL;
                let sx = js_round(c as f64 / 2.0 - cxm);
                let sy = js_round(c as f64 - 1.0 - bym + 5.0);
                let mut strip = RgbaImage::blank(c * FACE_KEYS.len(), c);
                for (i, slot) in got.iter().enumerate() {
                    let Some(x) = slot else {
                        continue;
                    };
                    let mut tile = RgbaImage::blank(c, c);
                    blit(&x.art, &mut tile, x.b.x0 as isize + sx, x.b.y0 as isize + sy);
                    blit(&tile, &mut strip, (i * c) as isize, 0);
                }
                fs::write(out_dir.join("portrait.png"), encode_png(&strip)?)
                    .map_err(|e| format!("write portrait.png: {e}"))?;
                portrait_val = Some(json!({
                    "file": "portrait.png",
                    "cell": c,
                    "faces": FACE_KEYS,
                }));
                previews.push(PreviewItem {
                    kind: "portrait",
                    art: strip,
                });
                let fname = pf
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let bg_str = if bg_left > 0 {
                    " · BACKGROUND LEFT (redraw)"
                } else {
                    ""
                };
                report.push(format!(
                    "portrait: {fname} {}×{} → {ok_count}/{} faces (1 art pixel = {p:.1}px){bg_str}",
                    img.width,
                    img.height,
                    FACE_KEYS.len()
                ));
            }
        }
    }

    // 4. Write character.json manifest
    let mut manifest_obj = Map::new();
    manifest_obj.insert("id".to_string(), Value::String(id));
    manifest_obj.insert(
        "name".to_string(),
        sheet.get("name").cloned().unwrap_or(Value::String(String::new())),
    );
    manifest_obj.insert(
        "romaji".to_string(),
        sheet
            .get("romaji")
            .cloned()
            .unwrap_or(Value::String(String::new())),
    );
    manifest_obj.insert("cutins".to_string(), Value::Object(cutins_map));
    manifest_obj.insert("arena".to_string(), arena_val);
    if let Some(pv) = portrait_val {
        manifest_obj.insert("portrait".to_string(), pv);
    }
    let manifest = Value::Object(manifest_obj);
    let manifest_txt = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("serialize manifest: {e}"))?;
    fs::write(out_dir.join("character.json"), format!("{manifest_txt}\n"))
        .map_err(|e| format!("write character.json: {e}"))?;

    // 5. Preview sheet
    if !previews.is_empty() {
        let mut parts: Vec<RgbaImage> = Vec::with_capacity(previews.len() * 2);
        for p in &previews {
            let k = if p.kind == "cutin" { 2 } else { 3 };
            parts.push(scale_nearest(&p.art, k));
            parts.push(scale_nearest(&mono(&p.art), k));
        }
        let w = parts.iter().map(|p| p.width).max().unwrap_or(0) + 16;
        let mut h = 8usize;
        for p in &parts {
            h += p.height + 8;
        }
        let mut pv = RgbaImage::blank(w, h);
        for px in pv.data.as_chunks_mut::<4>().0 {
            px[0] = 22;
            px[1] = 24;
            px[2] = 30;
            px[3] = 255;
        }
        let mut y = 8isize;
        for p in &parts {
            blit(p, &mut pv, 8, y);
            y += p.height as isize + 8;
        }
        fs::write(dir.join("preview.png"), encode_png(&pv)?)
            .map_err(|e| format!("write preview.png: {e}"))?;
    }

    Ok(ImportCharacterResult {
        report,
        out: out_dir.to_string_lossy().into_owned(),
        manifest,
        elapsed_us: t0.elapsed().as_micros() as u64,
    })
}
