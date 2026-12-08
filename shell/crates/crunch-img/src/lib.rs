//! `crunch-img`: standalone PNG/JPEG codec, backdrop cutout segmentation, palette quantization,
//! and character sprite import pipeline for Crunch Code.

pub mod backdrop;
pub mod jpeg;
pub mod pipeline;
pub mod png;

use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

pub use backdrop::{backdrop_issues, backdrop_mask, mask_of};
pub use jpeg::{decode_image, decode_jpeg};
pub use pipeline::{
    bbox, blit, crop, downsample, downsample_area, import_character, mono, pixel_size,
    reduce_palette, scale_nearest, BBox, GridFit, ImportCharacterRequest, ImportCharacterResult,
};
pub use png::{decode_png, encode_png, RgbaImage};

#[derive(Debug, Clone, Deserialize)]
pub struct CutoutFileRequest {
    pub path: String,
    #[serde(default)]
    pub out_png: Option<String>,
    #[serde(default = "default_one")]
    pub cols: usize,
    #[serde(default = "default_one")]
    pub rows: usize,
}

fn default_one() -> usize {
    1
}

#[derive(Debug, Clone, Serialize)]
pub struct CutoutFileResult {
    pub width: usize,
    pub height: usize,
    pub foreground_pixels: usize,
    pub total_pixels: usize,
    pub issues: Vec<String>,
    pub elapsed_us: u64,
}

/// Decodes a PNG or JPEG file from disk, computes the backdrop mask and issues,
/// and optionally writes a cutout RGBA PNG (with backdrop alpha zeroed) to `out_png`.
pub fn cutout_file(req: &CutoutFileRequest) -> Result<CutoutFileResult, String> {
    let t0 = std::time::Instant::now();
    let bytes = fs::read(Path::new(&req.path))
        .map_err(|e| format!("read {}: {e}", req.path))?;
    let mut img = decode_image(&bytes)?;
    let mask = mask_of(&img, req.cols, req.rows);
    let issues = backdrop_issues(img.width, img.height, &mask);
    let fg: usize = mask.iter().map(|&v| v as usize).sum();
    let total = img.width * img.height;

    if let Some(ref out_path) = req.out_png {
        for (i, &m) in mask.iter().enumerate() {
            if m == 0 {
                img.data[i * 4 + 3] = 0;
            }
        }
        let out_bytes = encode_png(&img)?;
        if let Some(parent) = Path::new(out_path).parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(out_path, out_bytes).map_err(|e| format!("write {out_path}: {e}"))?;
    }

    Ok(CutoutFileResult {
        width: img.width,
        height: img.height,
        foreground_pixels: fg,
        total_pixels: total,
        issues,
        elapsed_us: t0.elapsed().as_micros() as u64,
    })
}

/// Decodes a PNG/JPEG file and converts it to RGBA PNG at `out_png` (returns width/height).
#[derive(Debug, Clone, Deserialize)]
pub struct DecodeFileRequest {
    pub path: String,
    #[serde(default)]
    pub out_rgba_path: Option<String>,
    #[serde(default)]
    pub out_png_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DecodeFileResult {
    pub width: usize,
    pub height: usize,
    pub elapsed_us: u64,
}

pub fn decode_file(req: &DecodeFileRequest) -> Result<DecodeFileResult, String> {
    let t0 = std::time::Instant::now();
    let bytes = fs::read(Path::new(&req.path))
        .map_err(|e| format!("read {}: {e}", req.path))?;
    let img = decode_image(&bytes)?;
    if let Some(ref p) = req.out_rgba_path {
        fs::write(p, &img.data).map_err(|e| format!("write {p}: {e}"))?;
    }
    if let Some(ref p) = req.out_png_path {
        let encoded = encode_png(&img)?;
        fs::write(p, encoded).map_err(|e| format!("write {p}: {e}"))?;
    }
    Ok(DecodeFileResult {
        width: img.width,
        height: img.height,
        elapsed_us: t0.elapsed().as_micros() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn png_roundtrip_preserves_rgba() {
        let mut im = RgbaImage::blank(16, 12);
        for y in 0..im.height {
            for x in 0..im.width {
                let o = (y * im.width + x) * 4;
                im.data[o] = (x * 15) as u8;
                im.data[o + 1] = (y * 20) as u8;
                im.data[o + 2] = 128;
                im.data[o + 3] = if (x + y) % 3 == 0 { 0 } else { 255 };
            }
        }
        let encoded = encode_png(&im).expect("encode png");
        let decoded = decode_png(&encoded).expect("decode png");
        assert_eq!(decoded.width, im.width);
        assert_eq!(decoded.height, im.height);
        assert_eq!(decoded.data, im.data);
    }

    #[test]
    fn backdrop_mask_removes_flat_magenta_and_hole() {
        let w = 128usize;
        let h = 128usize;
        let mut im = RgbaImage::blank(w, h);
        let cx = (w / 2) as f64;
        let cy = (h / 2) as f64;
        for y in 0..h {
            for x in 0..w {
                let d = ((x as f64 - cx).powi(2) + (y as f64 - cy).powi(2)).sqrt();
                let o = (y * w + x) * 4;
                if (20.0..=36.0).contains(&d) {
                    // Ring with magenta hole inside
                    im.data[o] = 20;
                    im.data[o + 1] = 24;
                    im.data[o + 2] = 60;
                } else {
                    im.data[o] = 252;
                    im.data[o + 1] = 6;
                    im.data[o + 2] = 248;
                }
                im.data[o + 3] = 255;
            }
        }
        let mask = mask_of(&im, 1, 1);
        let issues = backdrop_issues(w, h, &mask);
        assert!(issues.is_empty(), "unexpected issues: {issues:?}");
        // Center hole should be removed by magenta key colour rule.
        assert_eq!(mask[(h / 2) * w + (w / 2)], 0);
        // Ring body should survive.
        assert_eq!(mask[(h / 2) * w + (w / 2 + 28)], 1);
    }

    #[test]
    fn import_character_generates_cutin_and_manifest() {
        let base = std::env::var_os("CRUNCH_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join(format!("crunch_img_test_{}", std::process::id()));
        let out_dir = dir.join("out");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("raw")).unwrap();
        fs::write(
            dir.join("character.json"),
            r#"{"name":"TestChar","romaji":"testchar"}"#,
        )
        .unwrap();

        let mut raw = RgbaImage::blank(256, 256);
        for y in 0..256 {
            for x in 0..256 {
                let o = (y * 256 + x) * 4;
                if (64..192).contains(&x) && (64..192).contains(&y) {
                    let stripe = ((x / 4) + (y / 4)) % 2 == 0;
                    raw.data[o] = if stripe { 40 } else { 200 };
                    raw.data[o + 1] = if stripe { 80 } else { 180 };
                    raw.data[o + 2] = if stripe { 180 } else { 60 };
                    raw.data[o + 3] = 255;
                } else {
                    raw.data[o] = 255;
                    raw.data[o + 1] = 0;
                    raw.data[o + 2] = 255;
                    raw.data[o + 3] = 255;
                }
            }
        }
        fs::write(dir.join("raw").join("cutin-go.png"), encode_png(&raw).unwrap()).unwrap();

        let res = import_character(&ImportCharacterRequest {
            dir: dir.to_string_lossy().into_owned(),
            out_dir: out_dir.to_string_lossy().into_owned(),
            id: Some("testchar".to_string()),
            only: Some(vec!["cutin-go".to_string()]),
            target_height: Some(64),
        })
        .expect("import_character should succeed");

        assert_eq!(res.report.len(), 1);
        assert!(out_dir.join("cutin-go.png").exists());
        assert!(out_dir.join("character.json").exists());
        assert!(dir.join("preview.png").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
