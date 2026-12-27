//! Pure-Rust CCITT T.4 (Group 3 1D/2D) and T.6 (Group 4 2D MMR) bilevel fax decoder.
//! Exact parity with `packages/core/src/adapters/tiff-ccitt.ts` (#1557).

#[path = "tiff_ccitt_limits.rs"]
mod limits;
#[path = "tiff_ccitt_tables.rs"]
mod tables;

pub use limits::{
    CcittDecodeStats, MAX_CCITT_EOL_BITS_FACTOR, MAX_CCITT_EOL_BITS_OVERHEAD,
    MAX_CCITT_MAKEUP_DIVISOR, MAX_CCITT_MAKEUP_OVERHEAD, MAX_CCITT_OUTPUT_BYTES,
    MAX_CCITT_ROW_STEP_FACTOR, MAX_CCITT_ROW_STEP_OVERHEAD, max_ccitt_eol_bits,
    max_ccitt_row_steps, max_ccitt_run_makeups,
};
use limits::{RefRunCache, RowBudget};
use tables::{BLACK_CODES, MODE_CODES, TrieNode, VERTICAL_DELTAS, WHITE_CODES, build_trie};

struct BitReader<'a> {
    src: &'a [u8],
    pos: usize,
    end: usize,
}

impl BitReader<'_> {
    fn read_bit(&mut self, stats: &mut CcittDecodeStats) -> i8 {
        if self.pos >= self.end {
            return -1;
        }
        let b = self.src.get(self.pos >> 3).copied().unwrap_or(0);
        let bit = (b >> (7 - (self.pos & 7))) & 1;
        self.pos += 1;
        stats.bits_read = stats.bits_read.saturating_add(1);
        i8::try_from(bit).unwrap_or(-1)
    }

    fn decode_trie(
        &mut self,
        trie: &[TrieNode],
        budget: &mut RowBudget,
        stats: &mut CcittDecodeStats,
    ) -> Result<i16, &'static str> {
        budget.consume_step(stats)?;
        let mut idx = 0usize;
        loop {
            let bit = self.read_bit(stats);
            if bit < 0 {
                return Ok(-1);
            }
            let next = if bit == 0 { trie[idx].z } else { trie[idx].o };
            if next == 0 {
                return Err("corrupt CCITT fax bitstream");
            }
            idx = usize::from(next);
            if trie[idx].has_val {
                return Ok(trie[idx].val);
            }
        }
    }

    fn read_run_length(
        &mut self,
        white: &[TrieNode],
        black: &[TrieNode],
        is_white: bool,
        remaining: usize,
        budget: &mut RowBudget,
        stats: &mut CcittDecodeStats,
    ) -> Result<Option<usize>, &'static str> {
        let trie = if is_white { white } else { black };
        let mut total = 0usize;
        let mut makeups = 0usize;
        loop {
            let v = self.decode_trie(trie, budget, stats)?;
            if v < 0 {
                return Ok(None);
            }
            let v_u = usize::try_from(v).unwrap_or(0);
            total = if total >= remaining.saturating_sub(v_u) {
                remaining
            } else {
                total.saturating_add(v_u)
            };
            if v < 64 {
                return Ok(Some(total));
            }
            makeups += 1;
            if makeups > budget.max_run_makeups {
                return Err("CCITT run makeup limit exceeded");
            }
        }
    }

    fn seek_eol(
        &mut self,
        max_bits: usize,
        stats: &mut CcittDecodeStats,
    ) -> Result<(), &'static str> {
        let mut zeros = 0usize;
        let mut scanned = 0usize;
        while self.pos < self.end {
            if scanned >= max_bits {
                return Err("CCITT EOL search limit exceeded");
            }
            let bit = self.read_bit(stats);
            scanned += 1;
            stats.eol_bits = stats.eol_bits.saturating_add(1);
            if bit == 0 {
                zeros += 1;
            } else if bit == 1 && zeros >= 11 {
                break;
            } else {
                zeros = 0;
            }
        }
        Ok(())
    }
}

fn pack_bilevel(line: &[u8], width: usize, out: &mut [u8], row_off: usize) {
    for (x, &px) in line.iter().enumerate().take(width) {
        if px != 0 {
            out[row_off + (x >> 3)] |= 1 << (7 - (x & 7));
        }
    }
}

fn decode_g3_line(
    r: &mut BitReader<'_>,
    cur: &mut [u8],
    width: usize,
    white: &[TrieNode],
    black: &[TrieNode],
    budget: &mut RowBudget,
    stats: &mut CcittDecodeStats,
) -> Result<(), &'static str> {
    cur.fill(0);
    let mut x = 0usize;
    let mut is_white = true;
    while x < width {
        let remaining = width - x;
        let Some(run) = r.read_run_length(white, black, is_white, remaining, budget, stats)? else {
            break;
        };
        let end = x.saturating_add(run).min(width);
        if !is_white && end > x {
            cur[x..end].fill(1);
            stats.pixels_filled = stats.pixels_filled.saturating_add(end - x);
        }
        x = end;
        is_white = !is_white;
    }
    Ok(())
}

fn find_b1(
    ref_line: &[u8],
    cache: &mut RefRunCache,
    a0: isize,
    color: u8,
    width: usize,
    stats: &mut CcittDecodeStats,
) -> usize {
    if a0 < 0 && ref_line.first().copied() == Some(1) && color == 0 {
        return 0;
    }
    let start_x = usize::try_from(a0.max(0)).unwrap_or(0);
    let start = if a0 >= 0 && start_x < width && ref_line[start_x] != color {
        cache.find_next_change(ref_line, start_x, width, 1 - color, stats)
    } else {
        start_x
    };
    cache.find_next_change(ref_line, start, width, color, stats)
}

#[allow(clippy::too_many_arguments)]
fn decode_g4_row(
    r: &mut BitReader<'_>,
    ref_line: &[u8],
    cur: &mut [u8],
    width: usize,
    white: &[TrieNode],
    black: &[TrieNode],
    modes: &[TrieNode],
    budget: &mut RowBudget,
    stats: &mut CcittDecodeStats,
) -> Result<(), &'static str> {
    cur.fill(0);
    let mut cache = RefRunCache::new();
    let mut a0: isize = -1;
    let mut color = 0u8;
    let width_i = isize::try_from(width).unwrap_or(isize::MAX);
    while a0 < width_i && r.pos < r.end {
        let mode = r.decode_trie(modes, budget, stats)?;
        if mode < 0 {
            break;
        }
        let start_x = usize::try_from(a0.max(0)).unwrap_or(0);
        let b1 = find_b1(ref_line, &mut cache, a0, color, width, stats);
        if mode == 0 {
            let b2 = cache
                .find_next_change(ref_line, b1, width, 1 - color, stats)
                .min(width);
            if color == 1 && b2 > start_x {
                cur[start_x..b2].fill(1);
                stats.pixels_filled = stats.pixels_filled.saturating_add(b2 - start_x);
            }
            a0 = isize::try_from(b2).unwrap_or(width_i);
        } else if mode == 1 {
            let r1 = r
                .read_run_length(white, black, color == 0, width - start_x, budget, stats)?
                .unwrap_or(0);
            let e1 = start_x.saturating_add(r1).min(width);
            if color == 1 && e1 > start_x {
                cur[start_x..e1].fill(1);
                stats.pixels_filled = stats.pixels_filled.saturating_add(e1 - start_x);
            }
            let r2 = r
                .read_run_length(white, black, color != 0, width - e1, budget, stats)?
                .unwrap_or(0);
            let e2 = e1.saturating_add(r2).min(width);
            if color == 0 && e2 > e1 {
                cur[e1..e2].fill(1);
                stats.pixels_filled = stats.pixels_filled.saturating_add(e2 - e1);
            }
            a0 = isize::try_from(e2).unwrap_or(width_i);
        } else {
            let delta = VERTICAL_DELTAS
                .get(usize::try_from(mode).unwrap_or(0))
                .copied()
                .unwrap_or(0);
            let b1_i = isize::try_from(b1).unwrap_or(width_i);
            let a1_i = b1_i
                .saturating_add(delta)
                .clamp(isize::try_from(start_x).unwrap_or(0), width_i);
            let a1 = usize::try_from(a1_i).unwrap_or(width);
            if color == 1 && a1 > start_x {
                cur[start_x..a1].fill(1);
                stats.pixels_filled = stats.pixels_filled.saturating_add(a1 - start_x);
            }
            a0 = a1_i;
            color = 1 - color;
        }
    }
    Ok(())
}

/// Decodes CCITT Group 3 (`group4 = false`) or Group 4 (`group4 = true`) with deterministic work counters.
/// `flags`: bit 0 = `group4`, bit 1 = `has_eol`, bit 2 = `is_2d`.
pub fn decode_tiff_ccitt_with_stats(
    src: &[u8],
    width: usize,
    height: usize,
    flags: u32,
    fill_order: u8,
) -> Result<(Vec<u8>, CcittDecodeStats), &'static str> {
    if width == 0 || height == 0 {
        return Err("invalid CCITT dimensions");
    }
    let row_bytes = width.div_ceil(8);
    let out_len = row_bytes
        .checked_mul(height)
        .ok_or("CCITT output overflow")?;
    if out_len > MAX_CCITT_OUTPUT_BYTES {
        return Err("CCITT output overflow");
    }
    let owned = (fill_order == 2).then(|| src.iter().map(|b| b.reverse_bits()).collect::<Vec<_>>());
    let data = owned.as_deref().unwrap_or(src);
    let (white, black, modes) = (
        build_trie(WHITE_CODES),
        build_trie(BLACK_CODES),
        build_trie(MODE_CODES),
    );
    let (group4, has_eol, is_2d) = ((flags & 1) != 0, (flags & 2) != 0, (flags & 4) != 0);
    let mut out = vec![0u8; out_len];
    let mut r = BitReader {
        src: data,
        pos: 0,
        end: data.len().saturating_mul(8),
    };
    let (mut ref_line, mut cur) = (vec![0u8; width], vec![0u8; width]);
    let (mut budget, mut stats) = (RowBudget::new(width), CcittDecodeStats::default());
    for y in 0..height {
        budget.reset_row();
        if group4 {
            decode_g4_row(
                &mut r,
                &ref_line,
                &mut cur,
                width,
                &white,
                &black,
                &modes,
                &mut budget,
                &mut stats,
            )?;
        } else {
            if has_eol {
                r.seek_eol(budget.max_eol_bits, &mut stats)?;
            } else if (r.pos & 7) != 0 {
                r.pos += 8 - (r.pos & 7);
            }
            if !is_2d || r.read_bit(&mut stats) == 1 {
                decode_g3_line(
                    &mut r,
                    &mut cur,
                    width,
                    &white,
                    &black,
                    &mut budget,
                    &mut stats,
                )?;
            } else {
                decode_g4_row(
                    &mut r,
                    &ref_line,
                    &mut cur,
                    width,
                    &white,
                    &black,
                    &modes,
                    &mut budget,
                    &mut stats,
                )?;
            }
        }
        pack_bilevel(&cur, width, &mut out, y * row_bytes);
        std::mem::swap(&mut ref_line, &mut cur);
        stats.rows_decoded += 1;
    }
    Ok((out, stats))
}

/// Decodes CCITT Group 3 (`group4 = false`) or Group 4 (`group4 = true`) into packed 1-bpp bytes.
pub fn decode_tiff_ccitt(
    src: &[u8],
    width: usize,
    height: usize,
    flags: u32,
    fill_order: u8,
) -> Result<Vec<u8>, &'static str> {
    decode_tiff_ccitt_with_stats(src, width, height, flags, fill_order).map(|(out, _)| out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_g3_and_g4_single_row() {
        let g3 = [0b0111_1110u8, 0b1100_0000u8];
        assert_eq!(
            decode_tiff_ccitt(&g3, 8, 1, 0, 1).expect("g3"),
            vec![0b0011_0000u8]
        );
        let g4 = [0b1000_0000u8];
        assert_eq!(decode_tiff_ccitt(&g4, 8, 1, 1, 1).expect("g4"), vec![0x00]);
    }
}
