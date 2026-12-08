//! Baseline and extended sequential Huffman JPEG decoder matching `server/characters/jpeg.js`.
//! 8-bit, grey or YCbCr/Adobe RGB, any chroma subsampling, restart markers.
//! Progressive, lossless, and arithmetic-coded JPEGs return `None`.

use std::sync::OnceLock;

use crate::png::{decode_png, RgbaImage};

const ZIGZAG: [usize; 64] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
    13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59,
    52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

#[derive(Clone)]
struct HuffmanTable {
    maxcode: [i32; 18],
    mincode: [i32; 17],
    valptr: [usize; 17],
    symbols: Vec<u8>,
}

fn build_huffman(counts: &[u8], symbols: &[u8]) -> HuffmanTable {
    let mut maxcode = [-1i32; 18];
    let mut mincode = [0i32; 17];
    let mut valptr = [0usize; 17];
    let mut code = 0i32;
    let mut k = 0usize;
    for len in 1..=16 {
        valptr[len] = k;
        mincode[len] = code;
        let cnt = counts[len - 1] as i32;
        code += cnt;
        k += cnt as usize;
        if cnt > 0 {
            maxcode[len] = code - 1;
        }
        code <<= 1;
    }
    HuffmanTable {
        maxcode,
        mincode,
        valptr,
        symbols: symbols.to_vec(),
    }
}

fn cos_table() -> &'static [f64; 64] {
    static COS: OnceLock<[f64; 64]> = OnceLock::new();
    COS.get_or_init(|| {
        let mut t = [0.0f64; 64];
        for x in 0..8 {
            for u in 0..8 {
                let scale = if u == 0 {
                    std::f64::consts::FRAC_1_SQRT_2
                } else {
                    1.0
                };
                t[x * 8 + u] =
                    scale * (((2 * x + 1) * u) as f64 * std::f64::consts::PI / 16.0).cos();
            }
        }
        t
    })
}

fn idct(block: &[f64; 64], out: &mut [u8], off: usize, stride: usize) {
    let cos = cos_table();
    let mut tmp = [0.0f64; 64];
    for y in 0..8 {
        for x in 0..8 {
            let mut s = 0.0;
            for u in 0..8 {
                s += cos[x * 8 + u] * block[y * 8 + u];
            }
            tmp[y * 8 + x] = s * 0.5;
        }
    }
    for x in 0..8 {
        for y in 0..8 {
            let mut s = 0.0;
            for v in 0..8 {
                s += cos[y * 8 + v] * tmp[v * 8 + x];
            }
            let val = (s * 0.5 + 128.0).round();
            out[off + y * stride + x] = val.clamp(0.0, 255.0) as u8;
        }
    }
}

struct Component {
    id: u8,
    h: usize,
    v: usize,
    tq: usize,
    bx: usize,
    by: usize,
    stride: usize,
    plane: Option<Vec<u8>>,
    dc_idx: usize,
    ac_idx: usize,
    pred: i32,
}

struct Frame {
    width: usize,
    height: usize,
    comps: Vec<Component>,
}

struct BitReader<'a> {
    buf: &'a [u8],
    p: usize,
    bits: u8,
    nbits: u8,
}

impl<'a> BitReader<'a> {
    fn read_bit(&mut self) -> i32 {
        if self.nbits == 0 {
            let mut b = if self.p < self.buf.len() {
                let v = self.buf[self.p];
                self.p += 1;
                v
            } else {
                0
            };
            if b == 0xff {
                if self.buf.get(self.p) == Some(&0) {
                    self.p += 1;
                } else {
                    b = 0;
                }
            }
            self.bits = b;
            self.nbits = 8;
        }
        self.nbits -= 1;
        ((self.bits >> self.nbits) & 1) as i32
    }

    fn receive(&mut self, n: usize) -> i32 {
        let mut v = 0i32;
        for _ in 0..n {
            v = (v << 1) | self.read_bit();
        }
        v
    }

    fn decode_huff(&mut self, t: &HuffmanTable) -> u8 {
        let mut code = 0i32;
        for len in 1..=16 {
            code = (code << 1) | self.read_bit();
            if t.maxcode[len] >= 0 && code <= t.maxcode[len] {
                let idx = t.valptr[len] + (code - t.mincode[len]) as usize;
                return *t.symbols.get(idx).unwrap_or(&0);
            }
        }
        0
    }
}

fn extend(v: i32, n: usize) -> i32 {
    if n > 0 && v < (1 << (n - 1)) {
        v - (1 << n) + 1
    } else {
        v
    }
}

#[allow(clippy::too_many_arguments)]
fn decode_scan(
    buf: &[u8],
    start: usize,
    frame: &mut Frame,
    scomp_indices: &[usize],
    qt: &[Option<[i32; 64]>],
    dc: &[Option<HuffmanTable>],
    ac: &[Option<HuffmanTable>],
    restart: usize,
) -> usize {
    let hmax = frame.comps.iter().map(|c| c.h).max().unwrap_or(1);
    let vmax = frame.comps.iter().map(|c| c.v).max().unwrap_or(1);
    let mcus_x = frame.width.div_ceil(8 * hmax);
    let mcus_y = frame.height.div_ceil(8 * vmax);

    for c in &mut frame.comps {
        if c.plane.is_none() {
            c.bx = mcus_x * c.h;
            c.by = mcus_y * c.v;
            c.stride = c.bx * 8;
            c.plane = Some(vec![0u8; c.stride * c.by * 8]);
        }
    }

    for &ci in scomp_indices {
        frame.comps[ci].pred = 0;
    }

    let mut br = BitReader {
        buf,
        p: start,
        bits: 0,
        nbits: 0,
    };
    let mut block = [0.0f64; 64];

    let decode_block = |br: &mut BitReader<'_>, c: &mut Component, bx: usize, by: usize, block: &mut [f64; 64]| {
        block.fill(0.0);
        let q = qt[c.tq].as_ref().expect("qt checked");
        let dc_t = dc[c.dc_idx].as_ref().expect("dc checked");
        let ac_t = ac[c.ac_idx].as_ref().expect("ac checked");
        let t = br.decode_huff(dc_t) as usize;
        if t > 0 {
            let v = br.receive(t);
            c.pred += extend(v, t);
        }
        block[0] = (c.pred * q[0]) as f64;
        let mut k = 1usize;
        while k < 64 {
            let rs = br.decode_huff(ac_t);
            let r = (rs >> 4) as usize;
            let s = (rs & 15) as usize;
            if s == 0 {
                if r != 15 {
                    break;
                }
                k += 16;
                continue;
            }
            k += r;
            if k > 63 {
                break;
            }
            let v = br.receive(s);
            block[ZIGZAG[k]] = (extend(v, s) * q[k]) as f64;
            k += 1;
        }
        if bx < c.bx && by < c.by {
            if let Some(ref mut plane) = c.plane {
                idct(block, plane, by * 8 * c.stride + bx * 8, c.stride);
            }
        }
    };

    let resync = |br: &mut BitReader<'_>, frame: &mut Frame| {
        br.nbits = 0;
        while br.p + 1 < br.buf.len()
            && !(br.buf[br.p] == 0xff && (0xd0..=0xd7).contains(&br.buf[br.p + 1]))
        {
            br.p += 1;
        }
        if br.p + 1 < br.buf.len() {
            br.p += 2;
        }
        for &ci in scomp_indices {
            frame.comps[ci].pred = 0;
        }
    };

    let mut n = 0usize;
    if scomp_indices.len() == 1 {
        let ci = scomp_indices[0];
        let bw = (frame.width * frame.comps[ci].h).div_ceil(hmax).div_ceil(8);
        let bh = (frame.height * frame.comps[ci].v).div_ceil(vmax).div_ceil(8);
        for by in 0..bh {
            for bx in 0..bw {
                if restart > 0 && n > 0 && n.is_multiple_of(restart) {
                    resync(&mut br, frame);
                }
                decode_block(&mut br, &mut frame.comps[ci], bx, by, &mut block);
                n += 1;
            }
        }
    } else {
        for my in 0..mcus_y {
            for mx in 0..mcus_x {
                if restart > 0 && n > 0 && n.is_multiple_of(restart) {
                    resync(&mut br, frame);
                }
                for &ci in scomp_indices {
                    let ch = frame.comps[ci].h;
                    let cv = frame.comps[ci].v;
                    for v in 0..cv {
                        for h in 0..ch {
                            decode_block(
                                &mut br,
                                &mut frame.comps[ci],
                                mx * ch + h,
                                my * cv + v,
                                &mut block,
                            );
                        }
                    }
                }
                n += 1;
            }
        }
    }

    while br.p + 1 < buf.len()
        && !(buf[br.p] == 0xff && buf[br.p + 1] != 0 && !(0xd0..=0xd7).contains(&buf[br.p + 1]))
    {
        br.p += 1;
    }
    br.p
}

pub fn decode_jpeg(buf: &[u8]) -> Option<RgbaImage> {
    if buf.len() < 4 || buf[0] != 0xff || buf[1] != 0xd8 {
        return None;
    }
    let u16_at = |i: usize| -> Option<usize> {
        Some(((buf.get(i).copied()? as usize) << 8) | (*buf.get(i + 1)? as usize))
    };

    let mut qt: Vec<Option<[i32; 64]>> = vec![None; 16];
    let mut dc: Vec<Option<HuffmanTable>> = vec![None; 16];
    let mut ac: Vec<Option<HuffmanTable>> = vec![None; 16];
    let mut frame: Option<Frame> = None;
    let mut restart = 0usize;
    let mut adobe: Option<u8> = None;
    let mut p = 2usize;

    while p + 1 < buf.len() {
        if buf[p] != 0xff {
            p += 1;
            continue;
        }
        let marker = buf[p + 1];
        if marker == 0xff {
            p += 1;
            continue;
        }
        p += 2;
        if marker == 0xd8 || marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
            continue;
        }
        if marker == 0xd9 {
            break;
        }
        let len = u16_at(p)?;
        if len < 2 || p + len > buf.len() {
            return None;
        }
        let seg = p + 2;
        let end = p + len;

        match marker {
            0xdb => {
                let mut i = seg;
                while i < end {
                    let pq = buf[i] >> 4;
                    let idx = (buf[i] & 15) as usize;
                    let mut t = [0i32; 64];
                    if pq != 0 {
                        if i + 1 + 128 > end {
                            return None;
                        }
                        for (k, slot) in t.iter_mut().enumerate() {
                            *slot = u16_at(i + 1 + k * 2)? as i32;
                        }
                        i += 129;
                    } else {
                        if i + 1 + 64 > end {
                            return None;
                        }
                        for (k, slot) in t.iter_mut().enumerate() {
                            *slot = buf[i + 1 + k] as i32;
                        }
                        i += 65;
                    }
                    qt[idx] = Some(t);
                }
            }
            0xc0 | 0xc1 => {
                let precision = *buf.get(seg)?;
                let height = u16_at(seg + 1)?;
                let width = u16_at(seg + 3)?;
                let ncomp = *buf.get(seg + 5)? as usize;
                if precision != 8 || width == 0 || height == 0 || ncomp == 0 || ncomp == 2 || ncomp > 3 {
                    return None;
                }
                let mut comps = Vec::with_capacity(ncomp);
                for i in 0..ncomp {
                    let o = seg + 6 + i * 3;
                    let h = (buf[o + 1] >> 4) as usize;
                    let v = (buf[o + 1] & 15) as usize;
                    if h == 0 || v == 0 {
                        return None;
                    }
                    comps.push(Component {
                        id: buf[o],
                        h,
                        v,
                        tq: buf[o + 2] as usize,
                        bx: 0,
                        by: 0,
                        stride: 0,
                        plane: None,
                        dc_idx: 0,
                        ac_idx: 0,
                        pred: 0,
                    });
                }
                frame = Some(Frame {
                    width,
                    height,
                    comps,
                });
            }
            m if (0xc2..=0xcf).contains(&m) && m != 0xc4 && m != 0xc8 && m != 0xcc => {
                return None;
            }
            0xc4 => {
                let mut i = seg;
                while i < end {
                    if i + 17 > end {
                        return None;
                    }
                    let tc = buf[i] >> 4;
                    let th = (buf[i] & 15) as usize;
                    let counts = &buf[i + 1..i + 17];
                    let n: usize = counts.iter().map(|&c| c as usize).sum();
                    if i + 17 + n > end {
                        return None;
                    }
                    let table = build_huffman(counts, &buf[i + 17..i + 17 + n]);
                    if tc != 0 {
                        ac[th] = Some(table);
                    } else {
                        dc[th] = Some(table);
                    }
                    i += 17 + n;
                }
            }
            0xdd => {
                restart = u16_at(seg)?;
            }
            0xee => {
                if seg + 12 <= end && &buf[seg..seg + 5] == b"Adobe" {
                    adobe = Some(buf[seg + 11]);
                }
            }
            0xda => {
                let fr = frame.as_mut()?;
                let ns = *buf.get(seg)? as usize;
                let mut scomp_indices = Vec::with_capacity(ns);
                for i in 0..ns {
                    let cid = *buf.get(seg + 1 + i * 2)?;
                    let td_ta = *buf.get(seg + 2 + i * 2)?;
                    let dc_idx = (td_ta >> 4) as usize;
                    let ac_idx = (td_ta & 15) as usize;
                    let ci = fr.comps.iter().position(|c| c.id == cid)?;
                    if dc.get(dc_idx)?.is_none()
                        || ac.get(ac_idx)?.is_none()
                        || qt.get(fr.comps[ci].tq)?.is_none()
                    {
                        return None;
                    }
                    fr.comps[ci].dc_idx = dc_idx;
                    fr.comps[ci].ac_idx = ac_idx;
                    scomp_indices.push(ci);
                }
                p = decode_scan(buf, end, fr, &scomp_indices, &qt, &dc, &ac, restart);
                continue;
            }
            _ => {}
        }
        p = end;
    }

    let fr = frame?;
    if fr.comps.iter().any(|c| c.plane.is_none()) {
        return None;
    }
    let w = fr.width;
    let h = fr.height;
    let hmax = fr.comps.iter().map(|c| c.h).max().unwrap_or(1);
    let vmax = fr.comps.iter().map(|c| c.v).max().unwrap_or(1);
    let at = |c: &Component, x: usize, y: usize| -> u8 {
        let py = (y * c.v) / vmax;
        let px = (x * c.h) / hmax;
        c.plane.as_ref().unwrap()[py * c.stride + px]
    };

    let mut out = RgbaImage::blank(w, h);
    for y in 0..h {
        for x in 0..w {
            let o = (y * w + x) * 4;
            if fr.comps.len() == 3 {
                let yv = at(&fr.comps[0], x, y) as f64;
                let cb = at(&fr.comps[1], x, y) as f64 - 128.0;
                let cr = at(&fr.comps[2], x, y) as f64 - 128.0;
                if adobe == Some(0) {
                    out.data[o] = yv.clamp(0.0, 255.0).round() as u8;
                    out.data[o + 1] = (cb + 128.0).clamp(0.0, 255.0).round() as u8;
                    out.data[o + 2] = (cr + 128.0).clamp(0.0, 255.0).round() as u8;
                } else {
                    // Uint8ClampedArray rounds to nearest even / clamps 0..255.
                    out.data[o] = clamp_u8(yv + 1.402 * cr);
                    out.data[o + 1] = clamp_u8(yv - 0.344_136 * cb - 0.714_136 * cr);
                    out.data[o + 2] = clamp_u8(yv + 1.772 * cb);
                }
            } else {
                let v = at(&fr.comps[0], x, y);
                out.data[o] = v;
                out.data[o + 1] = v;
                out.data[o + 2] = v;
            }
            out.data[o + 3] = 255;
        }
    }
    Some(out)
}

fn clamp_u8(v: f64) -> u8 {
    if v <= 0.0 {
        0
    } else if v >= 255.0 {
        255
    } else {
        v.round() as u8
    }
}

pub fn decode_image(buf: &[u8]) -> Result<RgbaImage, String> {
    if buf.len() > 8 && buf[0] == 0x89 && buf[1] == 0x50 && buf[2] == 0x4e && buf[3] == 0x47 {
        return decode_png(buf);
    }
    if buf.len() > 3 && buf[0] == 0xff && buf[1] == 0xd8 {
        return decode_jpeg(buf).ok_or_else(|| "unsupported or invalid JPEG".to_string());
    }
    Err("unsupported image format".to_string())
}
