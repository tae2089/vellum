//! Pure-Rust bilinear image resampling and PNG row predictor reconstruction.
//! Zero external dependencies, zero `unsafe`, checked bounds.

/// Bilinearly resamples interleaved 8-bit image pixels (`channels` in `1..=4`).
/// Matches TS `bilinearDownsample` rounding (`floor(x + 0.5)` for non-negative values).
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
pub fn bilinear_downsample(
    src: &[u8],
    src_w: usize,
    src_h: usize,
    dst_w: usize,
    dst_h: usize,
    channels: usize,
) -> Result<Vec<u8>, &'static str> {
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 || !(1..=4).contains(&channels) {
        return Err("invalid downsample dimensions");
    }
    let src_needed = src_w
        .checked_mul(src_h)
        .and_then(|p| p.checked_mul(channels))
        .ok_or("src size overflow")?;
    if src.len() < src_needed {
        return Err("src buffer too short");
    }
    let dst_len = dst_w
        .checked_mul(dst_h)
        .and_then(|p| p.checked_mul(channels))
        .ok_or("dst size overflow")?;
    let mut out = vec![0u8; dst_len];
    let x_ratio = if src_w > 1 && dst_w > 1 {
        (src_w - 1) as f64 / (dst_w - 1) as f64
    } else {
        0.0
    };
    let y_ratio = if src_h > 1 && dst_h > 1 {
        (src_h - 1) as f64 / (dst_h - 1) as f64
    } else {
        0.0
    };
    for dy in 0..dst_h {
        let sy = dy as f64 * y_ratio;
        let y0 = sy.floor() as usize;
        let y1 = (y0 + 1).min(src_h - 1);
        let fy = sy - y0 as f64;
        for dx in 0..dst_w {
            let sx = dx as f64 * x_ratio;
            let x0 = sx.floor() as usize;
            let x1 = (x0 + 1).min(src_w - 1);
            let fx = sx - x0 as f64;
            let dst_off = (dy * dst_w + dx) * channels;
            let o00 = (y0 * src_w + x0) * channels;
            let o10 = (y0 * src_w + x1) * channels;
            let o01 = (y1 * src_w + x0) * channels;
            let o11 = (y1 * src_w + x1) * channels;
            for c in 0..channels {
                let p00 = f64::from(src[o00 + c]);
                let p10 = f64::from(src[o10 + c]);
                let p01 = f64::from(src[o01 + c]);
                let p11 = f64::from(src[o11 + c]);
                let top = p00 + (p10 - p00) * fx;
                let bot = p01 + (p11 - p01) * fx;
                let val = (top + (bot - top) * fy + 0.5).floor().clamp(0.0, 255.0);
                out[dst_off + c] = val as u8;
            }
        }
    }
    Ok(out)
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = i32::from(a) + i32::from(b) - i32::from(c);
    let pa = (p - i32::from(a)).abs();
    let pb = (p - i32::from(b)).abs();
    let pc = (p - i32::from(c)).abs();
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

/// Reverses PNG row prediction filters (0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth)
/// for interleaved 8-bpc images (`bpp = channels`).
pub fn unfilter_png_rows(
    raw: &[u8],
    width: usize,
    height: usize,
    channels: usize,
) -> Result<Vec<u8>, &'static str> {
    if width == 0 || height == 0 || !(1..=4).contains(&channels) {
        return Err("invalid png predictor dimensions");
    }
    let row_bytes = width.checked_mul(channels).ok_or("row bytes overflow")?;
    let stride = row_bytes.checked_add(1).ok_or("stride overflow")?;
    let needed = stride.checked_mul(height).ok_or("raw size overflow")?;
    if raw.len() < needed {
        return Err("png predictor buffer too short");
    }
    let out_len = row_bytes.checked_mul(height).ok_or("out size overflow")?;
    let mut out = vec![0u8; out_len];
    for y in 0..height {
        let src_row = y * stride;
        let filter = raw[src_row];
        if filter > 4 {
            return Err("invalid png filter byte");
        }
        let dst_row = y * row_bytes;
        let src = &raw[src_row + 1..src_row + 1 + row_bytes];
        for x in 0..row_bytes {
            let val = src[x];
            let a = if x >= channels {
                out[dst_row + x - channels]
            } else {
                0
            };
            let b = if y > 0 {
                out[dst_row - row_bytes + x]
            } else {
                0
            };
            let c = if y > 0 && x >= channels {
                out[dst_row - row_bytes + x - channels]
            } else {
                0
            };
            out[dst_row + x] = match filter {
                0 => val,
                1 => val.wrapping_add(a),
                2 => val.wrapping_add(b),
                3 => val.wrapping_add(u8::midpoint(a, b)),
                4 => val.wrapping_add(paeth(a, b, c)),
                _ => unreachable!(),
            };
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downsamples_rgb_and_grayscale() {
        let gray = vec![0, 100, 100, 200];
        let out_g = bilinear_downsample(&gray, 2, 2, 3, 3, 1).expect("gray");
        assert_eq!(out_g, vec![0, 50, 100, 50, 100, 150, 100, 150, 200]);

        let rgb = vec![
            0, 10, 20, 100, 110, 120, // row 0
            200, 210, 220, 250, 250, 250, // row 1
        ];
        let out_rgb = bilinear_downsample(&rgb, 2, 2, 1, 1, 3).expect("rgb");
        assert_eq!(out_rgb, vec![0, 10, 20]);
    }

    #[test]
    fn unfilters_all_five_png_filters_for_gray_and_rgb() {
        // 2x5 RGB rows: filters 0,1,2,3,4
        let width = 2usize;
        let height = 5usize;
        let channels = 3usize;
        let row_bytes = width * channels;
        let orig: Vec<u8> = (0..(row_bytes * height))
            .map(|i| u8::try_from((i * 37 + 13) % 251).expect("byte"))
            .collect();
        let mut encoded = Vec::with_capacity((row_bytes + 1) * height);
        for y in 0..height {
            let filter = u8::try_from(y).expect("filter");
            encoded.push(filter);
            for x in 0..row_bytes {
                let cur = orig[y * row_bytes + x];
                let a = if x >= channels {
                    orig[y * row_bytes + x - channels]
                } else {
                    0
                };
                let b = if y > 0 {
                    orig[(y - 1) * row_bytes + x]
                } else {
                    0
                };
                let c = if y > 0 && x >= channels {
                    orig[(y - 1) * row_bytes + x - channels]
                } else {
                    0
                };
                let pred = match filter {
                    0 => 0,
                    1 => a,
                    2 => b,
                    3 => u8::midpoint(a, b),
                    4 => paeth(a, b, c),
                    _ => unreachable!(),
                };
                encoded.push(cur.wrapping_sub(pred));
            }
        }
        let decoded = unfilter_png_rows(&encoded, width, height, channels).expect("unfilter rgb");
        assert_eq!(decoded, orig);

        let g_enc = vec![0, 10, 20, 1, 5, 3];
        let g_dec = unfilter_png_rows(&g_enc, 2, 2, 1).expect("unfilter gray");
        assert_eq!(g_dec, vec![10, 20, 5, 8]);
    }
}
