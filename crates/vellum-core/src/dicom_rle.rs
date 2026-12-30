//! Pure-Rust DICOM RLE Lossless (`1.2.840.10008.1.2.5`) PackBits frame decoder.
//! Zero external dependencies, zero `unsafe`, bounded expansion ratio.

fn read_u32_le(bytes: &[u8], off: usize) -> Result<u32, &'static str> {
    let slice = bytes.get(off..off + 4).ok_or("header offset OOB")?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// Decodes a single DICOM PackBits RLE segment (PS3.5 Annex G) into `expected_len` bytes.
pub fn decode_dicom_rle_segment(
    bytes: &[u8],
    start: usize,
    end: usize,
    expected_len: usize,
) -> Vec<u8> {
    let mut out = vec![0u8; expected_len];
    let limit = end.min(bytes.len());
    let mut src = start;
    let mut dst = 0usize;
    while src < limit && dst < expected_len {
        let n = i8::from_ne_bytes([bytes[src]]);
        src += 1;
        if n >= 0 {
            let count = (usize::from(n.unsigned_abs()) + 1)
                .min(limit.saturating_sub(src))
                .min(expected_len - dst);
            out[dst..dst + count].copy_from_slice(&bytes[src..src + count]);
            src += count;
            dst += count;
        } else if n > -128 {
            let repeat = (1 - i32::from(n)).max(0);
            let count = usize::try_from(repeat).unwrap_or(0).min(expected_len - dst);
            let val = bytes.get(src).copied().unwrap_or(0);
            src += 1;
            out[dst..dst + count].fill(val);
            dst += count;
        }
    }
    out
}

fn pack_rle_segments(
    segments: &[Vec<u8>],
    expected_total: usize,
    pixel_count: usize,
    bytes_per_sample: usize,
    samples_per_pixel: usize,
) -> Vec<u8> {
    let mut out = vec![0u8; expected_total];
    // DICOM PS3.5 Annex G: segments ordered by sample `s`, then MSB (`b=0`) to LSB (`b=bps-1`).
    // Write tightly packed little-endian raw pixel bytes.
    for p in 0..pixel_count {
        for s in 0..samples_per_pixel {
            let pixel_sample_base = (p * samples_per_pixel + s) * bytes_per_sample;
            for b in 0..bytes_per_sample {
                let seg_idx = s * bytes_per_sample + b;
                let le_off = pixel_sample_base + (bytes_per_sample - 1 - b);
                let val = segments
                    .get(seg_idx)
                    .and_then(|seg| seg.get(p).copied())
                    .unwrap_or(0);
                if let Some(slot) = out.get_mut(le_off) {
                    *slot = val;
                }
            }
        }
    }
    out
}

/// Decodes an encapsulated DICOM RLE Lossless frame buffer into tightly packed
/// little-endian raw pixel bytes, matching `dicom-rle.ts::decodeDicomRleFrame`.
pub fn decode_dicom_rle_frame(
    rle: &[u8],
    width: usize,
    height: usize,
    bits_allocated: usize,
    samples_per_pixel: usize,
) -> Result<Vec<u8>, &'static str> {
    if rle.len() < 64 {
        return Err("DICOM RLE header shorter than 64 bytes");
    }
    if width == 0 || height == 0 || samples_per_pixel == 0 || samples_per_pixel > 4 {
        return Err("invalid DICOM RLE dimensions");
    }
    let num_segments = (read_u32_le(rle, 0)? as usize).min(15);
    let bytes_per_sample = (bits_allocated >> 3).max(1);
    let pixel_count = width.checked_mul(height).ok_or("pixel count overflow")?;
    let expected_total = pixel_count
        .checked_mul(bytes_per_sample)
        .and_then(|v| v.checked_mul(samples_per_pixel))
        .ok_or("expected total overflow")?;
    if num_segments == 0 {
        return Ok(vec![0u8; expected_total]);
    }
    let payload_bytes = rle.len().saturating_sub(64);
    let safe_cap = payload_bytes.saturating_mul(128).saturating_add(128);
    if expected_total > safe_cap {
        return Err("DICOM RLE expansion ratio exceeded");
    }
    let mut offsets = Vec::with_capacity(num_segments);
    for i in 0..num_segments {
        offsets.push(read_u32_le(rle, 4 + i * 4)? as usize);
    }
    let mut segments = Vec::with_capacity(num_segments);
    for i in 0..num_segments {
        let start = offsets[i];
        let end = if i + 1 < num_segments {
            offsets[i + 1]
        } else {
            rle.len()
        };
        segments.push(decode_dicom_rle_segment(rle, start, end, pixel_count));
    }
    Ok(pack_rle_segments(
        &segments,
        expected_total,
        pixel_count,
        bytes_per_sample,
        samples_per_pixel,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_rle_frame(segments: &[&[u8]]) -> Vec<u8> {
        let mut out = vec![0u8; 64];
        let count = u32::try_from(segments.len()).expect("seg count");
        out[0..4].copy_from_slice(&count.to_le_bytes());
        let mut offset = 64u32;
        for (i, seg) in segments.iter().enumerate() {
            out[4 + i * 4..8 + i * 4].copy_from_slice(&offset.to_le_bytes());
            out.extend_from_slice(seg);
            offset += u32::try_from(seg.len()).expect("seg len");
        }
        out
    }

    #[test]
    fn decodes_16bit_mono_msb_lsb_rle_frame() {
        // 4 pixels: MSB = [0x12, 0x12, 0x34, 0x56], LSB = [0x01, 0x02, 0x03, 0x04]
        let msb = [0xffu8, 0x12, 0x01, 0x34, 0x56]; // repeat 0x12 x2, literal 0x34, 0x56
        let lsb = [0x03u8, 0x01, 0x02, 0x03, 0x04]; // literal 4 bytes
        let frame = build_rle_frame(&[&msb, &lsb]);
        let decoded = decode_dicom_rle_frame(&frame, 2, 2, 16, 1).expect("16bit");
        assert_eq!(
            decoded,
            vec![0x01, 0x12, 0x02, 0x12, 0x03, 0x34, 0x04, 0x56]
        );
    }

    #[test]
    fn decodes_8bit_rgb_planar_to_interleaved() {
        let r = [0xfeu8, 10]; // repeat 10 x3
        let g = [0x02u8, 20, 21, 22];
        let b = [0xfeu8, 30];
        let frame = build_rle_frame(&[&r, &g, &b]);
        let decoded = decode_dicom_rle_frame(&frame, 3, 1, 8, 3).expect("rgb");
        assert_eq!(decoded, vec![10, 20, 30, 10, 21, 30, 10, 22, 30]);
    }

    #[test]
    fn decodes_16bit_rgb_and_32bit_mono_general_planes() {
        let frame_rgb16 = build_rle_frame(&[
            &[0x00, 0x11], // R MSB
            &[0x00, 0x22], // R LSB
            &[0x00, 0x33], // G MSB
            &[0x00, 0x44], // G LSB
            &[0x00, 0x55], // B MSB
            &[0x00, 0x66], // B LSB
        ]);
        assert_eq!(
            decode_dicom_rle_frame(&frame_rgb16, 1, 1, 16, 3).expect("rgb16"),
            vec![0x22, 0x11, 0x44, 0x33, 0x66, 0x55]
        );

        let frame_m32 =
            build_rle_frame(&[&[0x00, 0xAA], &[0x00, 0xBB], &[0x00, 0xCC], &[0x00, 0xDD]]);
        assert_eq!(
            decode_dicom_rle_frame(&frame_m32, 1, 1, 32, 1).expect("mono32"),
            vec![0xDD, 0xCC, 0xBB, 0xAA]
        );
    }
}
