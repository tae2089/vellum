//! Strip decoding (Uncompressed, PackBits, LZW, CCITT) and pixel conversion (Gray, 1-bpp,
//! Palette, RGB, RGBA, CMYK) for `tiff_dicom.rs` (`#4073`).

use super::{MediaDecoderError, TiffIfdMeta};
use crate::tiff_ccitt::decode_tiff_ccitt;
use crate::tiff_lzw::decode_tiff_lzw;

pub(super) fn decode_packbits(
    src: &[u8],
    expected_len: usize,
) -> Result<Vec<u8>, MediaDecoderError> {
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

pub(super) fn decode_strips(
    bytes: &[u8],
    meta: &TiffIfdMeta,
    row_bytes: usize,
    expected_raw: usize,
) -> Result<Vec<u8>, MediaDecoderError> {
    let rps = meta
        .rows_per_strip
        .map_or(meta.height as usize, |r| {
            (r as usize).min(meta.height as usize)
        })
        .max(1);
    let mut raw = Vec::with_capacity(expected_raw);
    for (idx, &strip_off) in meta.offsets.iter().enumerate() {
        let remaining = expected_raw.saturating_sub(raw.len());
        if remaining == 0 {
            break;
        }
        let strip_rows = if meta.planar == 2 {
            let strips_per_plane = (meta.height as usize).div_ceil(rps);
            let row_start = (idx % strips_per_plane) * rps;
            (meta.height as usize).saturating_sub(row_start).min(rps)
        } else {
            let row_start = idx * rps;
            (meta.height as usize).saturating_sub(row_start).min(rps)
        };
        let strip_budget = if meta.planar == 2 && meta.offsets.len() == 1 {
            remaining
        } else {
            strip_rows
                .checked_mul(row_bytes)
                .map_or(remaining, |v| v.min(remaining))
        };
        let len = meta.byte_counts.get(idx).copied().unwrap_or(0) as usize;
        let s = strip_off as usize;
        let end = s
            .checked_add(len)
            .ok_or(MediaDecoderError::TruncatedPayload)?;
        let strip = bytes
            .get(s..end)
            .ok_or(MediaDecoderError::TruncatedPayload)?;
        let decoded = match meta.compression {
            1 => {
                let keep = strip.len().min(strip_budget);
                raw.extend_from_slice(&strip[..keep]);
                continue;
            }
            32773 => decode_packbits(strip, strip_budget)?,
            5 => decode_tiff_lzw(strip, strip_budget)
                .map_err(|_| MediaDecoderError::TruncatedPayload)?,
            2..=4 => {
                let flags = u32::from(meta.compression == 4);
                let fill = u8::try_from(meta.fill_order).unwrap_or(1);
                decode_tiff_ccitt(strip, meta.width as usize, strip_rows.max(1), flags, fill)
                    .map_err(|_| MediaDecoderError::TruncatedPayload)?
            }
            c => return Err(MediaDecoderError::UnsupportedCompression(c)),
        };
        let keep = decoded.len().min(strip_budget);
        raw.extend_from_slice(&decoded[..keep]);
    }
    if raw.len() < expected_raw {
        return Err(MediaDecoderError::TruncatedPayload);
    }
    Ok(raw)
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
pub(super) fn convert_to_rgba(
    raw: &[u8],
    meta: &TiffIfdMeta,
    pixels: usize,
    samples: usize,
    bps: u32,
) -> Result<Vec<u8>, MediaDecoderError> {
    if matches!(meta.photometric, 6 | 8..=10) {
        return Err(MediaDecoderError::UnsupportedPhotometric(meta.photometric));
    }
    let mut rgba = Vec::with_capacity(pixels * 4);
    if bps == 1 {
        let row_bytes = (meta.width as usize).div_ceil(8);
        let invert = meta.photometric == 0;
        for y in 0..(meta.height as usize) {
            let row_base = y * row_bytes;
            for x in 0..(meta.width as usize) {
                let byte = raw.get(row_base + (x >> 3)).copied().unwrap_or(0);
                let bit = (byte >> (7 - (x & 7))) & 1;
                let g = if invert {
                    if bit != 0 { 0 } else { 255 }
                } else if bit != 0 {
                    255
                } else {
                    0
                };
                rgba.extend_from_slice(&[g, g, g, 255]);
            }
        }
        return Ok(rgba);
    }
    let sample_at = |px: usize, s: usize| -> u8 {
        if meta.planar == 2 {
            raw[s * pixels + px]
        } else {
            raw[px * samples + s]
        }
    };
    match meta.photometric {
        3 => {
            if meta.color_map.len() < 3 * 256 {
                return Err(MediaDecoderError::InvalidTagCount(320));
            }
            for px in 0..pixels {
                let idx = usize::from(sample_at(px, 0));
                let r = (meta.color_map[idx] >> 8) as u8;
                let g = (meta.color_map[256 + idx] >> 8) as u8;
                let b = (meta.color_map[512 + idx] >> 8) as u8;
                rgba.extend_from_slice(&[r, g, b, 255]);
            }
        }
        5 if samples == 4 => {
            for px in 0..pixels {
                let cyan = f32::from(sample_at(px, 0)) / 255.0;
                let magenta = f32::from(sample_at(px, 1)) / 255.0;
                let yellow = f32::from(sample_at(px, 2)) / 255.0;
                let black = f32::from(sample_at(px, 3)) / 255.0;
                let red = ((1.0 - cyan) * (1.0 - black) * 255.0)
                    .round()
                    .clamp(0.0, 255.0) as u8;
                let green = ((1.0 - magenta) * (1.0 - black) * 255.0)
                    .round()
                    .clamp(0.0, 255.0) as u8;
                let blue = ((1.0 - yellow) * (1.0 - black) * 255.0)
                    .round()
                    .clamp(0.0, 255.0) as u8;
                rgba.extend_from_slice(&[red, green, blue, 255]);
            }
        }
        _ => {
            let invert = samples == 1 && meta.photometric == 0;
            for px in 0..pixels {
                match samples {
                    1 => {
                        let g = if invert {
                            255 - sample_at(px, 0)
                        } else {
                            sample_at(px, 0)
                        };
                        rgba.extend_from_slice(&[g, g, g, 255]);
                    }
                    3 => rgba.extend_from_slice(&[
                        sample_at(px, 0),
                        sample_at(px, 1),
                        sample_at(px, 2),
                        255,
                    ]),
                    _ => rgba.extend_from_slice(&[
                        sample_at(px, 0),
                        sample_at(px, 1),
                        sample_at(px, 2),
                        sample_at(px, 3),
                    ]),
                }
            }
        }
    }
    Ok(rgba)
}
