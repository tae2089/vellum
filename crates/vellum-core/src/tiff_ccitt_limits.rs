//! Shared linear decode limits, overflow-safe helpers, and deterministic work counters (#1557).
//! Exact parity with `packages/core/src/adapters/tiff-ccitt-limits.ts`.

/// Maximum Huffman/mode symbols decoded per CCITT row: `width * 4 + 64`.
pub const MAX_CCITT_ROW_STEP_FACTOR: usize = 4;
pub const MAX_CCITT_ROW_STEP_OVERHEAD: usize = 64;
/// Maximum makeup codes permitted within a single CCITT run: `width / 64 + 4`.
pub const MAX_CCITT_MAKEUP_DIVISOR: usize = 64;
pub const MAX_CCITT_MAKEUP_OVERHEAD: usize = 4;
/// Maximum bits scanned while seeking a Group 3 EOL marker per row: `width * 16 + 256`.
pub const MAX_CCITT_EOL_BITS_FACTOR: usize = 16;
pub const MAX_CCITT_EOL_BITS_OVERHEAD: usize = 256;
/// Maximum decoded output size for a single CCITT strip/image (128 MiB).
pub const MAX_CCITT_OUTPUT_BYTES: usize = 128 * 1024 * 1024;

/// Returns the per-row Huffman/mode step cap (exact parity with TS `maxCcittRowSteps`).
#[must_use]
pub const fn max_ccitt_row_steps(width: usize) -> usize {
    width
        .saturating_mul(MAX_CCITT_ROW_STEP_FACTOR)
        .saturating_add(MAX_CCITT_ROW_STEP_OVERHEAD)
}

/// Returns the per-run makeup code cap (exact parity with TS `maxCcittRunMakeups`).
#[must_use]
pub const fn max_ccitt_run_makeups(width: usize) -> usize {
    (width / MAX_CCITT_MAKEUP_DIVISOR).saturating_add(MAX_CCITT_MAKEUP_OVERHEAD)
}

/// Returns the per-row EOL bit scan cap (exact parity with TS `maxCcittEolBits`).
#[must_use]
pub const fn max_ccitt_eol_bits(width: usize) -> usize {
    width
        .saturating_mul(MAX_CCITT_EOL_BITS_FACTOR)
        .saturating_add(MAX_CCITT_EOL_BITS_OVERHEAD)
}

/// Deterministic work counters emitted by `decode_tiff_ccitt_with_stats`.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct CcittDecodeStats {
    pub rows_decoded: usize,
    pub row_steps: usize,
    pub bits_read: usize,
    pub ref_scans: usize,
    pub eol_bits: usize,
    pub pixels_filled: usize,
    pub max_row_steps_used: usize,
}

impl CcittDecodeStats {
    #[must_use]
    pub const fn total_work(&self) -> usize {
        self.row_steps
            .saturating_add(self.ref_scans)
            .saturating_add(self.eol_bits)
            .saturating_add(self.pixels_filled)
    }
}

pub(super) struct RowBudget {
    pub(super) max_steps: usize,
    pub(super) max_run_makeups: usize,
    pub(super) max_eol_bits: usize,
    used_steps: usize,
}

impl RowBudget {
    pub(super) const fn new(width: usize) -> Self {
        Self {
            max_steps: max_ccitt_row_steps(width),
            max_run_makeups: max_ccitt_run_makeups(width),
            max_eol_bits: max_ccitt_eol_bits(width),
            used_steps: 0,
        }
    }

    pub(super) fn reset_row(&mut self) {
        self.used_steps = 0;
    }

    pub(super) fn consume_step(
        &mut self,
        stats: &mut CcittDecodeStats,
    ) -> Result<(), &'static str> {
        if self.used_steps >= self.max_steps {
            return Err("CCITT row work limit exceeded");
        }
        self.used_steps += 1;
        stats.row_steps = stats.row_steps.saturating_add(1);
        if self.used_steps > stats.max_row_steps_used {
            stats.max_row_steps_used = self.used_steps;
        }
        Ok(())
    }
}

/// 2-slot per-color reference run cache ensuring each pixel of `ref_line` is scanned at most once.
pub(super) struct RefRunCache {
    runs: [(usize, usize); 2],
}

impl RefRunCache {
    pub(super) const fn new() -> Self {
        Self { runs: [(0, 0); 2] }
    }

    pub(super) fn find_next_change(
        &mut self,
        ref_line: &[u8],
        start: usize,
        width: usize,
        target_color: u8,
        stats: &mut CcittDecodeStats,
    ) -> usize {
        if start >= width || ref_line[start] != target_color {
            return start.min(width);
        }
        let slot = usize::from(target_color & 1);
        let (cached_start, cached_end) = self.runs[slot];
        if start >= cached_start && start < cached_end {
            return cached_end;
        }
        let mut idx = start;
        while idx < width && ref_line[idx] == target_color {
            if idx == cached_start && cached_end > cached_start {
                idx = cached_end;
                break;
            }
            idx += 1;
            stats.ref_scans = stats.ref_scans.saturating_add(1);
        }
        self.runs[slot] = (start, idx);
        idx
    }
}
