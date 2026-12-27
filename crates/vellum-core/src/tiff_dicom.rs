//! Multi-page TIFF lazy single-page decoder & DICOM 16-bit 65,536-entry Window/Level LUT.

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const MAX_TIFF_PAGES: usize = 1024;
pub const MAX_DECODE_PIXELS: usize = 32_000_000;
pub const MAX_DECODE_BYTES: usize = 128 * 1024 * 1024;
pub const MAX_TIFF_SAMPLES_PER_PIXEL: u32 = 4;
pub const MAX_TIFF_TAG_VALUES: usize = 65_536;
pub const MAX_TIFF_CHUNK_COUNT: usize = 65_536;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum MediaDecoderError {
    #[error("invalid or truncated TIFF header")]
    InvalidTiffHeader,
    #[error("TIFF page index out of range: {0}")]
    PageOutOfRange(usize),
    #[error("unsupported TIFF compression: {0}")]
    UnsupportedCompression(u32),
    #[error("unsupported TIFF SamplesPerPixel: {0}")]
    UnsupportedSamplesPerPixel(u32),
    #[error("unsupported TIFF BitsPerSample: {0}")]
    UnsupportedBitsPerSample(u32),
    #[error("image dimensions exceed pixel limit ({0})")]
    PixelLimitExceeded(usize),
    #[error("decoded byte size exceeds memory limit ({0})")]
    MemoryLimitExceeded(usize),
    #[error("invalid TIFF tile layout or dimensions")]
    InvalidTileLayout,
    #[error("invalid TIFF tag value count for tag {0}")]
    InvalidTagCount(u16),
    #[error("invalid or truncated image payload")]
    TruncatedPayload,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodedTiffPage {
    pub page_index: usize,
    pub page_count: usize,
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

fn read_u16(bytes: &[u8], off: usize, le: bool) -> Option<u16> {
    let s = bytes.get(off..off + 2)?;
    Some(if le {
        u16::from_le_bytes([s[0], s[1]])
    } else {
        u16::from_be_bytes([s[0], s[1]])
    })
}

fn read_u32(bytes: &[u8], off: usize, le: bool) -> Option<u32> {
    let s = bytes.get(off..off + 4)?;
    Some(if le {
        u32::from_le_bytes([s[0], s[1], s[2], s[3]])
    } else {
        u32::from_be_bytes([s[0], s[1], s[2], s[3]])
    })
}

fn read_tag_values(
    bytes: &[u8],
    entry_off: usize,
    le: bool,
    tag: u16,
    max_count: usize,
) -> Result<Vec<u32>, MediaDecoderError> {
    let field_type =
        read_u16(bytes, entry_off + 2, le).ok_or(MediaDecoderError::InvalidTiffHeader)?;
    let count =
        read_u32(bytes, entry_off + 4, le).ok_or(MediaDecoderError::InvalidTiffHeader)? as usize;
    if count > max_count {
        return Err(MediaDecoderError::InvalidTagCount(tag));
    }
    let elem_size = match field_type {
        1 => 1usize,
        3 => 2usize,
        4 => 4usize,
        _ => return Err(MediaDecoderError::InvalidTagCount(tag)),
    };
    let total = count
        .checked_mul(elem_size)
        .ok_or(MediaDecoderError::InvalidTagCount(tag))?;
    let data_off = if total <= 4 {
        entry_off + 8
    } else {
        read_u32(bytes, entry_off + 8, le).ok_or(MediaDecoderError::InvalidTiffHeader)? as usize
    };
    let end = data_off
        .checked_add(total)
        .ok_or(MediaDecoderError::InvalidTagCount(tag))?;
    if end > bytes.len() {
        return Err(MediaDecoderError::InvalidTagCount(tag));
    }
    let mut vals = Vec::with_capacity(count.min(4096));
    for i in 0..count {
        let step = i
            .checked_mul(elem_size)
            .ok_or(MediaDecoderError::InvalidTagCount(tag))?;
        let o = data_off
            .checked_add(step)
            .ok_or(MediaDecoderError::InvalidTagCount(tag))?;
        let v = match field_type {
            1 => u32::from(bytes[o]),
            3 => u32::from(read_u16(bytes, o, le).ok_or(MediaDecoderError::InvalidTiffHeader)?),
            _ => read_u32(bytes, o, le).ok_or(MediaDecoderError::InvalidTiffHeader)?,
        };
        vals.push(v);
    }
    Ok(vals)
}

fn decode_packbits(src: &[u8], expected_len: usize) -> Result<Vec<u8>, MediaDecoderError> {
    let mut out = Vec::with_capacity(expected_len);
    let mut i = 0usize;
    while i < src.len() && out.len() < expected_len {
        let hdr = src[i].cast_signed();
        i += 1;
        if hdr >= 0 {
            let count = usize::from(hdr.unsigned_abs()) + 1;
            let slice = src
                .get(i..i + count)
                .ok_or(MediaDecoderError::TruncatedPayload)?;
            let keep = count.min(expected_len - out.len());
            out.extend_from_slice(&slice[..keep]);
            i += count;
        } else if hdr > -128 {
            let count = usize::from(hdr.unsigned_abs()) + 1;
            let b = *src.get(i).ok_or(MediaDecoderError::TruncatedPayload)?;
            i += 1;
            let target = out.len().saturating_add(count).min(expected_len);
            out.resize(target, b);
        }
    }
    Ok(out)
}

struct TiffIfdMeta {
    width: u32,
    height: u32,
    compression: u32,
    samples: u32,
    bits_per_sample: Vec<u32>,
    rows_per_strip: Option<u32>,
    planar: u32,
    has_tile_tags: bool,
    tile_width: Option<u32>,
    tile_length: Option<u32>,
    offsets: Vec<u32>,
    byte_counts: Vec<u32>,
}

fn tag_max_count(tag: u16) -> Option<usize> {
    match tag {
        256 | 257 | 259 | 277 | 278 | 284 | 322 | 323 => Some(1),
        258 => Some(MAX_TIFF_SAMPLES_PER_PIXEL as usize),
        273 | 279 | 324 | 325 => Some(MAX_TIFF_CHUNK_COUNT),
        _ => None,
    }
}

fn parse_ifd(
    bytes: &[u8],
    ifd_off: usize,
    le: bool,
) -> Result<(TiffIfdMeta, usize), MediaDecoderError> {
    let count =
        usize::from(read_u16(bytes, ifd_off, le).ok_or(MediaDecoderError::InvalidTiffHeader)?);
    let mut meta = TiffIfdMeta {
        width: 0,
        height: 0,
        compression: 1,
        samples: 1,
        bits_per_sample: Vec::new(),
        rows_per_strip: None,
        planar: 1,
        has_tile_tags: false,
        tile_width: None,
        tile_length: None,
        offsets: Vec::new(),
        byte_counts: Vec::new(),
    };
    for i in 0..count {
        let e = ifd_off + 2 + i * 12;
        let tag = read_u16(bytes, e, le).ok_or(MediaDecoderError::InvalidTiffHeader)?;
        let Some(max_count) = tag_max_count(tag) else {
            continue;
        };
        let vals = read_tag_values(bytes, e, le, tag, max_count)?;
        match tag {
            256 => meta.width = vals.first().copied().unwrap_or(0),
            257 => meta.height = vals.first().copied().unwrap_or(0),
            258 => meta.bits_per_sample = vals,
            259 => meta.compression = vals.first().copied().unwrap_or(1),
            273 => meta.offsets = vals,
            277 => meta.samples = vals.first().copied().unwrap_or(1),
            278 => meta.rows_per_strip = vals.first().copied(),
            279 => meta.byte_counts = vals,
            284 => meta.planar = vals.first().copied().unwrap_or(1),
            322 => {
                meta.has_tile_tags = true;
                meta.tile_width = vals.first().copied();
            }
            323 => {
                meta.has_tile_tags = true;
                meta.tile_length = vals.first().copied();
            }
            324 | 325 => meta.has_tile_tags = true,
            _ => {}
        }
    }
    let next_ifd = read_u32(bytes, ifd_off + 2 + count * 12, le)
        .ok_or(MediaDecoderError::InvalidTiffHeader)? as usize;
    Ok((meta, next_ifd))
}

fn validate_ifd_budget(meta: &TiffIfdMeta) -> Result<(usize, usize, usize), MediaDecoderError> {
    if meta.has_tile_tags || meta.tile_width.is_some() || meta.tile_length.is_some() {
        return Err(MediaDecoderError::InvalidTileLayout);
    }
    if !matches!(meta.samples, 1 | 3 | 4) {
        return Err(MediaDecoderError::UnsupportedSamplesPerPixel(meta.samples));
    }
    if !meta.bits_per_sample.is_empty() {
        let bps = meta.bits_per_sample[0];
        if bps != 8 || meta.bits_per_sample.iter().any(|&v| v != bps) {
            return Err(MediaDecoderError::UnsupportedBitsPerSample(bps));
        }
        if meta.bits_per_sample.len() != 1 && meta.bits_per_sample.len() != meta.samples as usize {
            return Err(MediaDecoderError::InvalidTagCount(258));
        }
    }
    let pixels = (meta.width as usize)
        .checked_mul(meta.height as usize)
        .ok_or(MediaDecoderError::PixelLimitExceeded(MAX_DECODE_PIXELS))?;
    if meta.width == 0 || meta.height == 0 || pixels > MAX_DECODE_PIXELS {
        return Err(MediaDecoderError::PixelLimitExceeded(MAX_DECODE_PIXELS));
    }
    let samples = meta.samples as usize;
    let bytes_per_sample = 1usize;
    let expected_raw = pixels
        .checked_mul(samples)
        .and_then(|v| v.checked_mul(bytes_per_sample))
        .ok_or(MediaDecoderError::MemoryLimitExceeded(MAX_DECODE_BYTES))?;
    if expected_raw > MAX_DECODE_BYTES {
        return Err(MediaDecoderError::MemoryLimitExceeded(MAX_DECODE_BYTES));
    }
    let planes = if meta.planar == 2 { samples } else { 1 };
    let effective_rows = match meta.rows_per_strip {
        Some(0) => return Err(MediaDecoderError::InvalidTagCount(278)),
        Some(rps) => (rps as usize).min(meta.height as usize),
        None => 1usize,
    };
    let max_strips = (meta.height as usize)
        .div_ceil(effective_rows)
        .checked_mul(planes)
        .ok_or(MediaDecoderError::InvalidTagCount(273))?;
    if meta.offsets.len() > max_strips || meta.byte_counts.len() > max_strips {
        return Err(MediaDecoderError::InvalidTagCount(273));
    }
    Ok((pixels, samples, expected_raw))
}

/// Lazily decodes a single page from a multi-page TIFF (Uncompressed or PackBits).
pub fn decode_tiff_page(
    bytes: &[u8],
    page_index: usize,
) -> Result<DecodedTiffPage, MediaDecoderError> {
    if bytes.len() < 8 {
        return Err(MediaDecoderError::InvalidTiffHeader);
    }
    let le = match &bytes[..2] {
        b"II" => true,
        b"MM" => false,
        _ => return Err(MediaDecoderError::InvalidTiffHeader),
    };
    if read_u16(bytes, 2, le) != Some(42) {
        return Err(MediaDecoderError::InvalidTiffHeader);
    }
    let mut ifd_off = read_u32(bytes, 4, le).ok_or(MediaDecoderError::InvalidTiffHeader)? as usize;
    let mut ifd_offsets = Vec::new();
    while ifd_off != 0 && ifd_offsets.len() < MAX_TIFF_PAGES {
        if ifd_offsets.contains(&ifd_off) {
            break;
        }
        ifd_offsets.push(ifd_off);
        let (_, next) = parse_ifd(bytes, ifd_off, le)?;
        ifd_off = next;
    }
    let target_off = *ifd_offsets
        .get(page_index)
        .ok_or(MediaDecoderError::PageOutOfRange(page_index))?;
    let (meta, _) = parse_ifd(bytes, target_off, le)?;
    let (pixels, samples, expected_raw) = validate_ifd_budget(&meta)?;

    let mut raw = Vec::with_capacity(expected_raw);
    for (idx, &strip_off) in meta.offsets.iter().enumerate() {
        let remaining = expected_raw.saturating_sub(raw.len());
        if remaining == 0 {
            break;
        }
        let len = meta.byte_counts.get(idx).copied().unwrap_or(0) as usize;
        let s = strip_off as usize;
        let end = s
            .checked_add(len)
            .ok_or(MediaDecoderError::TruncatedPayload)?;
        let strip = bytes
            .get(s..end)
            .ok_or(MediaDecoderError::TruncatedPayload)?;
        match meta.compression {
            1 => {
                let keep = strip.len().min(remaining);
                raw.extend_from_slice(&strip[..keep]);
            }
            32773 => raw.extend_from_slice(&decode_packbits(strip, remaining)?),
            c => return Err(MediaDecoderError::UnsupportedCompression(c)),
        }
    }
    if raw.len() < expected_raw {
        return Err(MediaDecoderError::TruncatedPayload);
    }

    let mut rgba = Vec::with_capacity(pixels * 4);
    for px in 0..pixels {
        let base = px * samples;
        match samples {
            1 => {
                let g = raw[base];
                rgba.extend_from_slice(&[g, g, g, 255]);
            }
            3 => rgba.extend_from_slice(&[raw[base], raw[base + 1], raw[base + 2], 255]),
            _ => rgba.extend_from_slice(&[raw[base], raw[base + 1], raw[base + 2], raw[base + 3]]),
        }
    }
    Ok(DecodedTiffPage {
        page_index,
        page_count: ifd_offsets.len(),
        width: meta.width,
        height: meta.height,
        rgba,
    })
}

/// Applies a precomputed 65,536-entry 16-bit DICOM Window/Level LUT to produce RGBA bytes.
#[allow(
    clippy::too_many_arguments,
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
pub fn apply_dicom_lut16_rgba(
    pixels: &[u16],
    width: u32,
    height: u32,
    window_center: f64,
    window_width: f64,
    rescale_slope: f64,
    rescale_intercept: f64,
    monochrome1: bool,
) -> Result<Vec<u8>, MediaDecoderError> {
    let total = (width as usize)
        .checked_mul(height as usize)
        .ok_or(MediaDecoderError::PixelLimitExceeded(MAX_DECODE_PIXELS))?;
    if total > MAX_DECODE_PIXELS {
        return Err(MediaDecoderError::PixelLimitExceeded(MAX_DECODE_PIXELS));
    }
    if pixels.len() < total {
        return Err(MediaDecoderError::TruncatedPayload);
    }
    let ww = window_width.max(1.0);
    let low = window_center - ww / 2.0;
    let inv_ww = 255.0 / ww;
    let mut lut = vec![0u8; 65_536];
    for (idx, slot) in lut.iter_mut().enumerate() {
        let hu = (idx as f64) * rescale_slope + rescale_intercept;
        let mapped = ((hu - low) * inv_ww).round().clamp(0.0, 255.0) as u8;
        *slot = if monochrome1 { 255 - mapped } else { mapped };
    }
    let mut rgba = Vec::with_capacity(total * 4);
    for &p in &pixels[..total] {
        let g = lut[usize::from(p)];
        rgba.extend_from_slice(&[g, g, g, 255]);
    }
    Ok(rgba)
}
