//! 8-bit non-interlaced PNG decoder and RGBA PNG encoder matching `server/characters/png.js`.

use std::io::{Read, Write};

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;

pub const PNG_SIG: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];

#[derive(Debug, Clone)]
pub struct RgbaImage {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

impl RgbaImage {
    pub fn blank(width: usize, height: usize) -> Self {
        Self {
            width,
            height,
            data: vec![0u8; width.saturating_mul(height).saturating_mul(4)],
        }
    }
}

fn read_u32_be(buf: &[u8], off: usize) -> Option<u32> {
    let slice = buf.get(off..off + 4)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

pub fn decode_png(buf: &[u8]) -> Result<RgbaImage, String> {
    if buf.len() < 8 || buf[0..8] != PNG_SIG {
        return Err("not a PNG".to_string());
    }
    let mut off = 8usize;
    let mut w = 0usize;
    let mut h = 0usize;
    let mut depth = 0u8;
    let mut color_type = 0u8;
    let mut interlace = 0u8;
    let mut palette: Option<&[u8]> = None;
    let mut trns: Option<&[u8]> = None;
    let mut idat = Vec::<u8>::new();

    while off + 12 <= buf.len() {
        let len = read_u32_be(buf, off).ok_or_else(|| "truncated PNG chunk".to_string())? as usize;
        let name = &buf[off + 4..off + 8];
        let data_start = off + 8;
        let data_end = data_start
            .checked_add(len)
            .ok_or_else(|| "PNG chunk length overflow".to_string())?;
        if data_end + 4 > buf.len() {
            return Err("truncated PNG chunk data".to_string());
        }
        let data = &buf[data_start..data_end];
        off = data_end + 4;

        match name {
            b"IHDR" => {
                if data.len() < 13 {
                    return Err("truncated IHDR".to_string());
                }
                w = read_u32_be(data, 0).unwrap_or(0) as usize;
                h = read_u32_be(data, 4).unwrap_or(0) as usize;
                depth = data[8];
                color_type = data[9];
                interlace = data[12];
            }
            b"PLTE" => palette = Some(data),
            b"tRNS" => trns = Some(data),
            b"IDAT" => idat.extend_from_slice(data),
            b"IEND" => break,
            _ => {}
        }
    }

    if depth != 8 {
        return Err(format!("PNG bit depth {depth} is not supported (8 only)"));
    }
    if interlace != 0 {
        return Err("interlaced PNGs are not supported".to_string());
    }
    let ch: usize = match color_type {
        0 => 1,
        2 => 3,
        3 => 1,
        4 => 2,
        6 => 4,
        _ => return Err(format!("PNG colour type {color_type} is not supported")),
    };
    if w == 0 || h == 0 {
        return Err("invalid PNG dimensions".to_string());
    }

    let mut decoder = ZlibDecoder::new(idat.as_slice());
    let mut raw = Vec::new();
    decoder
        .read_to_end(&mut raw)
        .map_err(|e| format!("PNG inflate error: {e}"))?;

    let stride = w.checked_mul(ch).ok_or_else(|| "PNG stride overflow".to_string())?;
    let expected_raw = h
        .checked_mul(stride + 1)
        .ok_or_else(|| "PNG raw size overflow".to_string())?;
    if raw.len() < expected_raw {
        return Err("PNG inflated data shorter than expected".to_string());
    }

    let mut px = vec![0u8; h * stride];
    for y in 0..h {
        let row_in = y * (stride + 1);
        let f = raw[row_in];
        let src = &raw[row_in + 1..row_in + 1 + stride];
        let row_off = y * stride;
        for x in 0..stride {
            let a = if x >= ch { px[row_off + x - ch] as i32 } else { 0 };
            let b = if y > 0 { px[row_off - stride + x] as i32 } else { 0 };
            let c = if y > 0 && x >= ch {
                px[row_off - stride + x - ch] as i32
            } else {
                0
            };
            let mut v = src[x] as i32;
            match f {
                1 => v += a,
                2 => v += b,
                3 => v += (a + b) >> 1,
                4 => {
                    let p = a + b - c;
                    let pa = (p - a).abs();
                    let pb = (p - b).abs();
                    let pc = (p - c).abs();
                    v += if pa <= pb && pa <= pc {
                        a
                    } else if pb <= pc {
                        b
                    } else {
                        c
                    };
                }
                _ => {}
            }
            px[row_off + x] = (v & 255) as u8;
        }
    }

    let npix = w * h;
    let mut out = vec![0u8; npix * 4];
    match color_type {
        6 => out.copy_from_slice(&px),
        2 => {
            for i in 0..npix {
                let s = i * 3;
                let d = i * 4;
                out[d] = px[s];
                out[d + 1] = px[s + 1];
                out[d + 2] = px[s + 2];
                out[d + 3] = 255;
            }
        }
        0 => {
            for (i, &v) in px.iter().enumerate().take(npix) {
                let d = i * 4;
                out[d] = v;
                out[d + 1] = v;
                out[d + 2] = v;
                out[d + 3] = 255;
            }
        }
        4 => {
            for i in 0..npix {
                let v = px[i * 2];
                let a = px[i * 2 + 1];
                let d = i * 4;
                out[d] = v;
                out[d + 1] = v;
                out[d + 2] = v;
                out[d + 3] = a;
            }
        }
        3 => {
            let pal = palette.ok_or_else(|| "indexed PNG missing PLTE".to_string())?;
            for (i, &idx) in px.iter().enumerate().take(npix) {
                let k = idx as usize;
                let d = i * 4;
                if k * 3 + 2 < pal.len() {
                    out[d] = pal[k * 3];
                    out[d + 1] = pal[k * 3 + 1];
                    out[d + 2] = pal[k * 3 + 2];
                }
                out[d + 3] = trns.and_then(|t| t.get(k).copied()).unwrap_or(255);
            }
        }
        _ => unreachable!(),
    }

    Ok(RgbaImage {
        width: w,
        height: h,
        data: out,
    })
}

fn crc32(bytes: &[u8]) -> u32 {
    static TABLE: std::sync::OnceLock<[u32; 256]> = std::sync::OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let mut t = [0u32; 256];
        for (n, slot) in t.iter_mut().enumerate() {
            let mut c = n as u32;
            for _ in 0..8 {
                c = if (c & 1) != 0 {
                    0xEDB8_8320 ^ (c >> 1)
                } else {
                    c >> 1
                };
            }
            *slot = c;
        }
        t
    });
    let mut c = 0xFFFF_FFFFu32;
    for &b in bytes {
        c = table[((c ^ b as u32) & 255) as usize] ^ (c >> 8);
    }
    c ^ 0xFFFF_FFFF
}

fn push_chunk(out: &mut Vec<u8>, name: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(name);
    out.extend_from_slice(data);
    let crc = crc32(&out[start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

pub fn encode_png(img: &RgbaImage) -> Result<Vec<u8>, String> {
    let w = img.width;
    let h = img.height;
    let expected = w
        .checked_mul(h)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| "PNG dimensions overflow".to_string())?;
    if img.data.len() < expected {
        return Err("RGBA buffer shorter than width*height*4".to_string());
    }

    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&(w as u32).to_be_bytes());
    ihdr[4..8].copy_from_slice(&(h as u32).to_be_bytes());
    ihdr[8] = 8;
    ihdr[9] = 6;

    let row_bytes = w * 4;
    let mut raw = Vec::with_capacity(h * (row_bytes + 1));
    for y in 0..h {
        raw.push(0);
        let off = y * row_bytes;
        raw.extend_from_slice(&img.data[off..off + row_bytes]);
    }

    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::best());
    encoder
        .write_all(&raw)
        .map_err(|e| format!("PNG deflate write error: {e}"))?;
    let idat = encoder
        .finish()
        .map_err(|e| format!("PNG deflate finish error: {e}"))?;

    let mut out = Vec::with_capacity(8 + 25 + 12 + idat.len() + 12);
    out.extend_from_slice(&PNG_SIG);
    push_chunk(&mut out, b"IHDR", &ihdr);
    push_chunk(&mut out, b"IDAT", &idat);
    push_chunk(&mut out, b"IEND", &[]);
    Ok(out)
}
