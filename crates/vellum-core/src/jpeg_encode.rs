//! Pure-Rust baseline JFIF/SOF0 JPEG encoder (zero `unsafe`) for PDFium scan redaction (#3990).

use crate::jpeg_tables::{
    AC_CHROMA_BITS, AC_CHROMA_VALS, AC_LUMA_BITS, AC_LUMA_VALS, BitWriter, DC_CHROMA_BITS,
    DC_CHROMA_VALS, DC_LUMA_BITS, DC_LUMA_VALS, HuffTable, STD_CHROMA_Q, STD_LUMA_Q, ZIGZAG,
    build_dct_cos_table, scale_quant_table, write_headers,
};

/// How chroma is sampled and how blackened edges are kept clean.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JpegDetail {
    /// 4:2:0 chroma: the smallest output, but colour can bleed up to 16px into a blackened box.
    Subsampled,
    /// 4:4:4 chroma, so nothing bleeds past its own 8x8 block. Blocks that
    /// a black edge crosses keep all their chroma detail; the others keep about as much as 4:2:0.
    CleanBlackEdges,
}

/// Chroma frequencies kept per axis in a 4:4:4 block with no black edge. Half of them carry the
/// same detail as 4:2:0, so the retry spends its extra bits only where bleeding matters.
const SMOOTH_CHROMA_FREQS: usize = 4;

/// Fits the chroma table to 4:4:4, which codes four times as many chroma blocks. Every block uses the
/// low frequencies, so widening those steps is what keeps the file small, at no more error than 4:2:0.
/// Only black-edge blocks use the high ones, so finer steps there cost little and stop colour error
/// from tinting the black pixels.
fn fit_full_chroma_steps(table: &mut [u8; 64]) {
    for (i, step) in table.iter_mut().enumerate() {
        *step = if (i / 8).max(i % 8) < SMOOTH_CHROMA_FREQS {
            step.saturating_add(*step / 2)
        } else {
            (*step / 4).max(1)
        };
    }
}

fn category_and_bits(val: i32) -> (u8, u16) {
    let abs = val.unsigned_abs();
    let cat = u8::try_from(32 - abs.leading_zeros()).unwrap_or(0);
    if val >= 0 {
        (cat, u16::try_from(abs).unwrap_or(0))
    } else {
        let mask = (1u32 << cat) - 1;
        let encoded = mask.saturating_sub(abs);
        (cat, u16::try_from(encoded).unwrap_or(0))
    }
}

#[inline]
fn read_bgr_pixel(
    pixels: &[u8],
    stride: usize,
    bpp: usize,
    px: usize,
    py: usize,
) -> (f32, f32, f32) {
    let off = py * stride + px * bpp;
    if bpp == 1 {
        let gray = f32::from(pixels[off]);
        return (gray, gray, gray);
    }
    let blue = f32::from(pixels[off]);
    let green = f32::from(pixels[off + 1]);
    let red = f32::from(pixels[off + 2]);
    (red, green, blue)
}

#[inline]
fn round_to_i32(val: f32) -> i32 {
    // Clamp well inside i32 range so conversion is exact and trap-free.
    #[allow(clippy::cast_possible_truncation)]
    {
        val.round().clamp(-32_767.0, 32_767.0) as i32
    }
}

fn dct_quantize_block(
    block: &[f32; 64],
    cos_t: &[[f32; 8]; 8],
    quant: &[u8; 64],
    kept_freqs: usize,
    out: &mut [i32; 64],
) {
    let mut tmp = [0.0f32; 64];
    for row in 0..8 {
        let r_off = row * 8;
        for (u, cu) in cos_t.iter().enumerate() {
            let mut sum = 0.0f32;
            for (x, &c) in cu.iter().enumerate() {
                sum += block[r_off + x] * c;
            }
            tmp[r_off + u] = sum;
        }
    }
    for (v, cv) in cos_t.iter().enumerate() {
        for u in 0..8 {
            let mut sum = 0.0f32;
            for (y, &c) in cv.iter().enumerate() {
                sum += tmp[y * 8 + u] * c;
            }
            let idx = v * 8 + u;
            if u.max(v) >= kept_freqs {
                out[idx] = 0;
                continue;
            }
            // Baseline Huffman tables cannot code anything larger.
            out[idx] = round_to_i32(sum / f32::from(quant[idx])).clamp(-1023, 1023);
        }
    }
}

fn encode_block(
    bw: &mut BitWriter,
    zz_in: &[i32; 64],
    prev_dc: &mut i32,
    dc_huff: &HuffTable,
    ac_huff: &HuffTable,
) {
    let dc = zz_in[0];
    let diff = dc - *prev_dc;
    *prev_dc = dc;
    let (dc_cat, dc_bits) = category_and_bits(diff);
    let (h_code, h_len) = dc_huff.get(dc_cat);
    bw.write_bits(h_code, h_len);
    bw.write_bits(dc_bits, dc_cat);

    let mut zero_run = 0u8;
    for &zi in &ZIGZAG[1..] {
        let ac = zz_in[zi];
        if ac == 0 {
            zero_run += 1;
            continue;
        }
        while zero_run >= 16 {
            let (z_code, z_len) = ac_huff.get(0xf0);
            bw.write_bits(z_code, z_len);
            zero_run -= 16;
        }
        let (ac_cat, ac_bits) = category_and_bits(ac);
        let sym = (zero_run << 4) | ac_cat;
        let (a_code, a_len) = ac_huff.get(sym);
        bw.write_bits(a_code, a_len);
        bw.write_bits(ac_bits, ac_cat);
        zero_run = 0;
    }
    if zero_run > 0 {
        let (eob_code, eob_len) = ac_huff.get(0x00);
        bw.write_bits(eob_code, eob_len);
    }
}

struct EncoderCtx<'a> {
    pixels: &'a [u8],
    width: usize,
    height: usize,
    stride: usize,
    bpp: usize,
    cos_t: [[f32; 8]; 8],
    q_luma: [u8; 64],
    q_chroma: [u8; 64],
    dc_luma: HuffTable,
    ac_luma: HuffTable,
    dc_chroma: HuffTable,
    ac_chroma: HuffTable,
}

fn fill_luma_block(ctx: &EncoderCtx<'_>, x0: usize, y0: usize, block: &mut [f32; 64]) {
    let max_x = ctx.width - 1;
    let max_y = ctx.height - 1;
    for dy in 0..8 {
        let py = (y0 + dy).min(max_y);
        for dx in 0..8 {
            let px = (x0 + dx).min(max_x);
            let (r, g, b) = read_bgr_pixel(ctx.pixels, ctx.stride, ctx.bpp, px, py);
            block[dy * 8 + dx] = 0.299 * r + 0.587 * g + 0.114 * b - 128.0;
        }
    }
}

fn fill_chroma_blocks(
    ctx: &EncoderCtx<'_>,
    mcu_x: usize,
    mcu_y: usize,
    cb: &mut [f32; 64],
    cr: &mut [f32; 64],
) {
    let max_x = ctx.width - 1;
    let max_y = ctx.height - 1;
    for dy in 0..8 {
        let py0 = (mcu_y + dy * 2).min(max_y);
        let py1 = (mcu_y + dy * 2 + 1).min(max_y);
        for dx in 0..8 {
            let px0 = (mcu_x + dx * 2).min(max_x);
            let px1 = (mcu_x + dx * 2 + 1).min(max_x);
            let p00 = read_bgr_pixel(ctx.pixels, ctx.stride, ctx.bpp, px0, py0);
            let p10 = read_bgr_pixel(ctx.pixels, ctx.stride, ctx.bpp, px1, py0);
            let p01 = read_bgr_pixel(ctx.pixels, ctx.stride, ctx.bpp, px0, py1);
            let p11 = read_bgr_pixel(ctx.pixels, ctx.stride, ctx.bpp, px1, py1);
            let r = (p00.0 + p10.0 + p01.0 + p11.0) * 0.25;
            let g = (p00.1 + p10.1 + p01.1 + p11.1) * 0.25;
            let b = (p00.2 + p10.2 + p01.2 + p11.2) * 0.25;
            cb[dy * 8 + dx] = -0.168_736 * r - 0.331_264 * g + 0.5 * b;
            cr[dy * 8 + dx] = 0.5 * r - 0.418_688 * g - 0.081_312 * b;
        }
    }
}

fn fill_full_chroma_blocks(
    ctx: &EncoderCtx<'_>,
    x0: usize,
    y0: usize,
    cb: &mut [f32; 64],
    cr: &mut [f32; 64],
) {
    for dy in 0..8 {
        let py = (y0 + dy).min(ctx.height - 1);
        for dx in 0..8 {
            let px = (x0 + dx).min(ctx.width - 1);
            let (r, g, b) = read_bgr_pixel(ctx.pixels, ctx.stride, ctx.bpp, px, py);
            cb[dy * 8 + dx] = -0.168_736 * r - 0.331_264 * g + 0.5 * b;
            cr[dy * 8 + dx] = 0.5 * r - 0.418_688 * g - 0.081_312 * b;
        }
    }
}

/// True when the 8x8 block holds both pure-black and other pixels, as at a blackened box's edge.
fn has_black_edge(ctx: &EncoderCtx<'_>, x0: usize, y0: usize) -> bool {
    let (mut black, mut other) = (false, false);
    for y in y0..(y0 + 8).min(ctx.height) {
        for x in x0..(x0 + 8).min(ctx.width) {
            let off = y * ctx.stride + x * ctx.bpp;
            let is_black = ctx.pixels[off..off + ctx.bpp.min(3)]
                .iter()
                .all(|&v| v == 0);
            black |= is_black;
            other |= !is_black;
        }
        if black && other {
            return true;
        }
    }
    false
}

/// Encodes a PDFium bitmap (`bpp == 1` Gray, `bpp == 3` BGR, or `bpp == 4` BGRx/BGRA) into a
/// baseline JFIF/SOF0 JPEG (1-channel `DeviceGray` or 3-channel `YCbCr`, sampled per `detail`).
#[allow(clippy::too_many_arguments)]
pub fn encode_jpeg(
    pixels: &[u8],
    width: u32,
    height: u32,
    stride: u32,
    bpp: u8,
    grayscale: bool,
    quality: u8,
    detail: JpegDetail,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("JPEG dimensions must be non-zero.".to_string());
    }
    let w16 = u16::try_from(width).map_err(|_| "JPEG width exceeds 65535.".to_string())?;
    let h16 = u16::try_from(height).map_err(|_| "JPEG height exceeds 65535.".to_string())?;
    if !matches!(bpp, 1 | 3 | 4) {
        return Err(format!("Unsupported JPEG source bpp: {bpp}."));
    }
    let (w, h, s, b) = (
        width as usize,
        height as usize,
        stride as usize,
        usize::from(bpp),
    );
    let min_stride = w
        .checked_mul(b)
        .ok_or_else(|| "JPEG stride overflow.".to_string())?;
    let min_len = s
        .checked_mul(h)
        .ok_or_else(|| "JPEG buffer size overflow.".to_string())?;
    if s < min_stride || pixels.len() < min_len {
        return Err("JPEG source pixel buffer is smaller than width/height/stride.".to_string());
    }
    let gray = grayscale || bpp == 1;
    let subsampled = detail == JpegDetail::Subsampled;
    let mut q_chroma = scale_quant_table(&STD_CHROMA_Q, quality);
    if !subsampled {
        fit_full_chroma_steps(&mut q_chroma);
    }
    let ctx = EncoderCtx {
        pixels,
        width: w,
        height: h,
        stride: s,
        bpp: b,
        cos_t: build_dct_cos_table(),
        q_luma: scale_quant_table(&STD_LUMA_Q, quality),
        q_chroma,
        dc_luma: HuffTable::build(&DC_LUMA_BITS, &DC_LUMA_VALS),
        ac_luma: HuffTable::build(&AC_LUMA_BITS, &AC_LUMA_VALS),
        dc_chroma: HuffTable::build(&DC_CHROMA_BITS, &DC_CHROMA_VALS),
        ac_chroma: HuffTable::build(&AC_CHROMA_BITS, &AC_CHROMA_VALS),
    };
    let mut bw = BitWriter::new((w * h / 3).max(1024));
    let luma_sampling = if subsampled { 0x22 } else { 0x11 };
    write_headers(
        &mut bw.out,
        w16,
        h16,
        gray,
        luma_sampling,
        &ctx.q_luma,
        &ctx.q_chroma,
    );
    let (mut dc_luma, mut dc_blue, mut dc_red) = (0i32, 0i32, 0i32);
    let (mut block, mut chroma_blue, mut chroma_red, mut q_out) =
        ([0.0f32; 64], [0.0f32; 64], [0.0f32; 64], [0i32; 64]);
    let luma_blocks = if gray || !subsampled { 1 } else { 2 };
    for mcu_y in (0..h).step_by(luma_blocks * 8) {
        for mcu_x in (0..w).step_by(luma_blocks * 8) {
            let black_edge = !subsampled && has_black_edge(&ctx, mcu_x, mcu_y);
            for by in 0..luma_blocks {
                for bx in 0..luma_blocks {
                    fill_luma_block(&ctx, mcu_x + bx * 8, mcu_y + by * 8, &mut block);
                    dct_quantize_block(&block, &ctx.cos_t, &ctx.q_luma, 8, &mut q_out);
                    encode_block(&mut bw, &q_out, &mut dc_luma, &ctx.dc_luma, &ctx.ac_luma);
                }
            }
            if gray {
                continue;
            }
            if subsampled {
                fill_chroma_blocks(&ctx, mcu_x, mcu_y, &mut chroma_blue, &mut chroma_red);
            } else {
                fill_full_chroma_blocks(&ctx, mcu_x, mcu_y, &mut chroma_blue, &mut chroma_red);
            }
            let chroma_freqs = if subsampled || black_edge {
                8
            } else {
                SMOOTH_CHROMA_FREQS
            };
            for (plane, dc) in [(&chroma_blue, &mut dc_blue), (&chroma_red, &mut dc_red)] {
                dct_quantize_block(plane, &ctx.cos_t, &ctx.q_chroma, chroma_freqs, &mut q_out);
                encode_block(&mut bw, &q_out, dc, &ctx.dc_chroma, &ctx.ac_chroma);
            }
        }
    }
    bw.flush();
    bw.out.extend_from_slice(&[0xff, 0xd9]);
    Ok(bw.out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_color_and_grayscale_baseline_jpeg_with_edge_dimensions() {
        let (w, h) = (37u32, 29u32);
        let stride = w * 4;
        let mut bgra = vec![255u8; (stride * h) as usize];
        for y in 0..h {
            for x in 0..w {
                let off = (y * stride + x * 4) as usize;
                bgra[off] = u8::try_from((x * 7) % 256).unwrap_or(0);
                bgra[off + 1] = u8::try_from((y * 9) % 256).unwrap_or(0);
                bgra[off + 2] = u8::try_from((x * 3 + y * 5) % 256).unwrap_or(0);
                bgra[off + 3] = 255;
            }
        }
        let color = encode_jpeg(&bgra, w, h, stride, 4, false, 82, JpegDetail::Subsampled)
            .expect("color jpeg");
        assert!(color.starts_with(&[0xff, 0xd8, 0xff, 0xe0]));
        assert!(color.ends_with(&[0xff, 0xd9]));
        let sof_pos = color
            .windows(2)
            .position(|pair| pair == [0xff, 0xc0])
            .expect("sof0");
        assert_eq!(color[sof_pos + 9], 3);

        let gray = encode_jpeg(&bgra, w, h, stride, 4, true, 82, JpegDetail::Subsampled)
            .expect("gray jpeg");
        assert!(gray.starts_with(&[0xff, 0xd8, 0xff, 0xe0]));
        assert!(gray.ends_with(&[0xff, 0xd9]));
        let g_sof = gray
            .windows(2)
            .position(|pair| pair == [0xff, 0xc0])
            .expect("gray sof0");
        assert_eq!(gray[g_sof + 9], 1);
    }

    #[test]
    fn encodes_1bpp_gray_and_rejects_invalid_buffer() {
        let pixels = vec![128u8; 16 * 16];
        let jpg = encode_jpeg(&pixels, 16, 16, 16, 1, true, 80, JpegDetail::Subsampled)
            .expect("1bpp gray");
        assert!(jpg.starts_with(&[0xff, 0xd8]));
        assert!(jpg.ends_with(&[0xff, 0xd9]));
        assert!(encode_jpeg(&pixels, 32, 32, 32, 1, true, 80, JpegDetail::Subsampled).is_err());
        assert!(encode_jpeg(&pixels, 16, 16, 16, 2, true, 80, JpegDetail::Subsampled).is_err());
    }
}
