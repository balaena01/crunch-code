//! Backdrop segmentation (`mask_of`, `backdrop_mask`) and quality validation
//! (`backdrop_issues`) matching `server/characters/pipeline.js` 100%.

use std::collections::HashMap;

use crate::png::RgbaImage;

const STEP_MAX: i32 = 26;

#[inline]
fn step_rgb(data: &[u8], p: usize, q: usize) -> i32 {
    (data[p] as i32 - data[q] as i32).abs()
        + (data[p + 1] as i32 - data[q + 1] as i32).abs()
        + (data[p + 2] as i32 - data[q + 2] as i32).abs()
}

#[inline]
fn diff_color(data: &[u8], p: usize, c: [f64; 3]) -> f64 {
    (data[p] as f64 - c[0]).abs()
        + (data[p + 1] as f64 - c[1]).abs()
        + (data[p + 2] as f64 - c[2]).abs()
}

pub fn mask_of(img: &RgbaImage, cols: usize, rows: usize) -> Vec<u8> {
    let w = img.width;
    let h = img.height;
    let cols = cols.max(1);
    let rows = rows.max(1);
    let data = &img.data;
    let npix = w * h;
    let mut clear = 0usize;
    for i in 0..npix {
        if data[i * 4 + 3] < 128 {
            clear += 1;
        }
    }
    let alpha = (clear as f64) > (npix as f64) * 0.05;
    if !alpha {
        return backdrop_mask(img);
    }

    let mut mask = vec![0u8; npix];
    for i in 0..npix {
        mask[i] = if data[i * 4 + 3] >= 128 { 1 } else { 0 };
    }

    let mut stack: Vec<(usize, i32)> = Vec::new();
    let xs: Vec<usize> = (0..=cols)
        .map(|c| ((c * w) as f64 / cols as f64).round() as usize)
        .map(|x| x.min(w.saturating_sub(1)))
        .collect();
    let ys: Vec<usize> = (0..=rows)
        .map(|r| ((r * h) as f64 / rows as f64).round() as usize)
        .map(|y| y.min(h.saturating_sub(1)))
        .collect();

    let mut seed_edge = |pts: &[usize]| {
        let on = pts.iter().filter(|&&i| mask[i] != 0).count();
        if (on as f64) < (pts.len() as f64) * 0.7 {
            return;
        }
        for &i in pts {
            stack.push((i, -1));
        }
    };

    for &y in &ys {
        for c in 0..cols {
            let pts: Vec<usize> = (xs[c]..=xs[c + 1]).map(|x| y * w + x).collect();
            seed_edge(&pts);
        }
    }
    for &x in &xs {
        for r in 0..rows {
            let pts: Vec<usize> = (ys[r]..=ys[r + 1]).map(|y| y * w + x).collect();
            seed_edge(&pts);
        }
    }

    while let Some((i, from)) = stack.pop() {
        if mask[i] == 0 {
            continue;
        }
        if from >= 0 && step_rgb(data, i * 4, (from as usize) * 4) > STEP_MAX {
            continue;
        }
        mask[i] = 0;
        let x = i % w;
        let y = i / w;
        if x > 0 {
            stack.push((i - 1, i as i32));
        }
        if x + 1 < w {
            stack.push((i + 1, i as i32));
        }
        if y > 0 {
            stack.push((i - w, i as i32));
        }
        if y + 1 < h {
            stack.push((i + w, i as i32));
        }
    }
    mask
}

pub fn backdrop_mask(img: &RgbaImage) -> Vec<u8> {
    let w = img.width;
    let h = img.height;
    let data = &img.data;
    let npix = w * h;
    let mut mask = vec![1u8; npix];
    if w == 0 || h == 0 {
        return mask;
    }

    let mut ring: Vec<usize> = Vec::with_capacity(2 * (w + h));
    for x in 0..w {
        ring.push(x);
    }
    for y in 1..h {
        ring.push(y * w + w - 1);
    }
    if h > 1 && w >= 2 {
        for x in (0..=w - 2).rev() {
            ring.push((h - 1) * w + x);
        }
    }
    if w > 1 && h >= 2 {
        for y in (1..=h - 2).rev() {
            ring.push(y * w);
        }
    }
    let n = ring.len();
    if n == 0 {
        return mask;
    }

    struct Bin {
        n: usize,
        r: f64,
        g: f64,
        b: f64,
    }
    let mut bins: HashMap<u16, Bin> = HashMap::new();
    for &i in &ring {
        let p = i * 4;
        let k = (((data[p] >> 4) as u16) << 8)
            | (((data[p + 1] >> 4) as u16) << 4)
            | ((data[p + 2] >> 4) as u16);
        let e = bins.entry(k).or_insert(Bin {
            n: 0,
            r: 0.0,
            g: 0.0,
            b: 0.0,
        });
        e.n += 1;
        e.r += data[p] as f64;
        e.g += data[p + 1] as f64;
        e.b += data[p + 2] as f64;
    }

    let mut bin_list: Vec<Bin> = bins.into_values().collect();
    bin_list.sort_by_key(|a| std::cmp::Reverse(a.n));

    struct Group {
        c: [f64; 3],
        n: usize,
    }
    let mut groups: Vec<Group> = Vec::new();
    for b in bin_list {
        let c = [b.r / b.n as f64, b.g / b.n as f64, b.b / b.n as f64];
        if let Some(g) = groups.iter_mut().find(|x| {
            (x.c[0] - c[0]).abs() + (x.c[1] - c[1]).abs() + (x.c[2] - c[2]).abs() <= 40.0
        }) {
            g.n += b.n;
        } else {
            groups.push(Group { c, n: b.n });
        }
    }
    groups.sort_by_key(|a| std::cmp::Reverse(a.n));

    let a_grp = groups.first();
    let b_grp = groups.get(1);

    let mut pair: Option<([f64; 3], [f64; 3])> = None;
    if let (Some(a), Some(b)) = (a_grp, b_grp) {
        if (a.n + b.n) as f64 >= n as f64 * 0.7 && (b.n as f64) >= n as f64 * 0.15 {
            let mut flips = 0usize;
            let mut last: u8 = 0;
            for &i in &ring {
                let p = i * 4;
                let s: u8 = if diff_color(data, p, a.c) <= 48.0 {
                    1
                } else if diff_color(data, p, b.c) <= 48.0 {
                    2
                } else {
                    0
                };
                if s != 0 && last != 0 && s != last {
                    flips += 1;
                }
                if s != 0 {
                    last = s;
                }
            }
            if flips >= 12 {
                pair = Some((a.c, b.c));
            }
        }
    }

    let in_pair = |p: usize| -> bool {
        let Some((c0, c1)) = pair else {
            return false;
        };
        for k in 0..3 {
            let v = data[p + k] as f64;
            let lo = c0[k].min(c1[k]) - 24.0;
            let hi = c0[k].max(c1[k]) + 24.0;
            if v < lo || v > hi {
                return false;
            }
        }
        true
    };

    let mut seed = vec![0u8; n];
    if a_grp.is_none_or(|a| (a.n as f64) < n as f64 * 0.2) {
        seed.fill(1);
    } else {
        let ac = a_grp.unwrap().c;
        for j in 0..n {
            let p = ring[j] * 4;
            if diff_color(data, p, ac) <= 48.0 || in_pair(p) {
                seed[j] = 1;
            }
        }
        let join = |a: usize, b: usize, seed: &mut [u8]| {
            if seed[a] == 0 && seed[b] != 0 {
                let pa = ring[a] * 4;
                let pb = ring[b] * 4;
                if step_rgb(data, pa, pb) <= STEP_MAX || (in_pair(pa) && in_pair(pb)) {
                    seed[a] = 1;
                }
            }
        };
        for j in 1..(2 * n) {
            join(j % n, (j - 1) % n, &mut seed);
        }
        if 2 * n >= 2 {
            for j in (0..=(2 * n - 2)).rev() {
                join(j % n, (j + 1) % n, &mut seed);
            }
        }
    }

    let mut stack: Vec<(usize, i32)> = Vec::with_capacity(n * 2);
    for j in 0..n {
        if seed[j] != 0 {
            stack.push((ring[j], -1));
        }
    }
    while let Some((i, from)) = stack.pop() {
        if mask[i] == 0 {
            continue;
        }
        if from >= 0 {
            let pi = i * 4;
            let pf = (from as usize) * 4;
            if step_rgb(data, pi, pf) > STEP_MAX && !(in_pair(pi) && in_pair(pf)) {
                continue;
            }
        }
        mask[i] = 0;
        let x = i % w;
        let y = i / w;
        if x > 0 {
            stack.push((i - 1, i as i32));
        }
        if x + 1 < w {
            stack.push((i + 1, i as i32));
        }
        if y > 0 {
            stack.push((i - w, i as i32));
        }
        if y + 1 < h {
            stack.push((i + w, i as i32));
        }
    }

    let key = a_grp.and_then(|a| {
        if (a.n as f64) < n as f64 * 0.4 {
            return None;
        }
        if a.c[0] >= 170.0 && a.c[2] >= 170.0 && a.c[1] <= 100.0 && (a.c[0] - a.c[2]).abs() <= 80.0
        {
            Some((1u8, a.c)) // magenta
        } else if a.c[1] >= 170.0 && a.c[0] <= 110.0 && a.c[2] <= 110.0 {
            Some((2u8, a.c)) // green
        } else {
            None
        }
    });

    if let Some((kind, ac)) = key {
        for (i, slot) in mask.iter_mut().enumerate() {
            if *slot != 0 && diff_color(data, i * 4, ac) <= 120.0 {
                *slot = 0;
            }
        }
        let mut fringe = Vec::new();
        for i in 0..npix {
            if mask[i] == 0 {
                continue;
            }
            let p = i * 4;
            let r = data[p] as i32;
            let g = data[p + 1] as i32;
            let b = data[p + 2] as i32;
            let tinted = if kind == 1 {
                r - g > 50 && b - g > 50
            } else {
                g - r > 50 && g - b > 50
            };
            if !tinted {
                continue;
            }
            let x = i % w;
            let y = i / w;
            if (x > 0 && mask[i - 1] == 0)
                || (x + 1 < w && mask[i + 1] == 0)
                || (y > 0 && mask[i - w] == 0)
                || (y + 1 < h && mask[i + w] == 0)
            {
                fringe.push(i);
            }
        }
        for i in fringe {
            mask[i] = 0;
        }
    }

    mask
}

pub fn backdrop_issues(width: usize, height: usize, mask: &[u8]) -> Vec<String> {
    let b = ((width.min(height) as f64 * 0.06).round() as usize).max(4);
    let pct = |f: f64| format!("{}%", (f * 100.0).round() as i64);
    let count = |x0: usize, y0: usize, x1: usize, y1: usize| -> (usize, usize) {
        let mut on = 0usize;
        for y in y0..y1.min(height) {
            for x in x0..x1.min(width) {
                on += mask[y * width + x] as usize;
            }
        }
        let area = x1.saturating_sub(x0) * y1.saturating_sub(y0);
        (on, area.max(1))
    };
    let parts = [
        ("top", count(0, 0, width, b)),
        ("bottom", count(0, height.saturating_sub(b), width, height)),
        ("left", count(0, b, b, height.saturating_sub(b))),
        ("right", count(width.saturating_sub(b), b, width, height.saturating_sub(b))),
    ];
    let band_on: usize = parts.iter().map(|(_, (on, _))| *on).sum();
    let band_n: usize = parts.iter().map(|(_, (_, n))| *n).sum();
    let covered: Vec<(&str, f64)> = parts
        .iter()
        .filter_map(|&(k, (on, n))| {
            let f = on as f64 / n as f64;
            if f > 0.35 {
                Some((k, f))
            } else {
                None
            }
        })
        .collect();

    let all: usize = mask.iter().map(|&v| v as usize).sum();
    let mut out = Vec::new();
    let band_ratio = band_on as f64 / band_n.max(1) as f64;
    if covered.len() >= 2 || band_ratio > 0.5 {
        let cov_str = if covered.is_empty() {
            "—".to_string()
        } else {
            covered
                .iter()
                .map(|(k, f)| format!("{k} {}", pct(*f)))
                .collect::<Vec<_>>()
                .join(", ")
        };
        out.push(format!(
            "BG. WRONG (background left): the background is still there around the picture (outer band {} covered; {cov_str}). Redraw it on one flat colour, or with real transparency.",
            pct(band_ratio)
        ));
    }
    let total = (width * height).max(1) as f64;
    if (all as f64) < total * 0.015 {
        out.push(format!(
            "BG. WRONG (character lost): almost nothing was left after the background was taken out ({} of the picture): the background is probably close to the character's outline colour. Redraw it on one flat colour the character does not use.",
            pct(all as f64 / total)
        ));
    }
    out
}
