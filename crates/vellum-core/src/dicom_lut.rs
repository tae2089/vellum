//! DICOM 16-bit 65,536-entry Window/Level LUT with signed `PixelRepresentation` & `BitsStored` support.

use crate::tiff_dicom::{MAX_DECODE_PIXELS, MediaDecoderError};

/// Applies a precomputed 65,536-entry 16-bit DICOM Window/Level LUT to produce RGBA bytes.
/// Supports unsigned (`pixel_representation == 0`) and signed (`1`) values masked by `bits_stored`.
#[allow(
    clippy::too_many_arguments,
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
pub fn apply_dicom_lut16_rgba_ex(
    pixels: &[u16],
    width: u32,
    height: u32,
    window_center: f64,
    window_width: f64,
    rescale_slope: f64,
    rescale_intercept: f64,
    monochrome1: bool,
    pixel_representation: u16,
    bits_stored: u16,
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
    let bits = bits_stored.clamp(1, 16);
    let mask = if bits == 16 {
        u16::MAX
    } else {
        (1u16 << bits) - 1
    };
    let shift = 16 - bits;
    let ww = window_width.max(1.0);
    let low = window_center - ww / 2.0;
    let inv_ww = 255.0 / ww;
    let mut lut = vec![0u8; 65_536];
    for (idx, slot) in lut.iter_mut().enumerate() {
        let masked = (idx as u16) & mask;
        let sample = if pixel_representation == 1 {
            f64::from(((masked << shift).cast_signed()) >> shift)
        } else {
            f64::from(masked)
        };
        let hu = sample * rescale_slope + rescale_intercept;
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

/// Applies a precomputed 65,536-entry unsigned 16-bit DICOM Window/Level LUT to produce RGBA bytes.
#[allow(clippy::too_many_arguments)]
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
    apply_dicom_lut16_rgba_ex(
        pixels,
        width,
        height,
        window_center,
        window_width,
        rescale_slope,
        rescale_intercept,
        monochrome1,
        0,
        16,
    )
}
