//! Shared merge deduplication and per-sheet merged-cell cap enforcement (#1392).
//! Mirrors TypeScript `filterAndCapSheetMerges` in `packages/core/src/adapters/xlsx/xlsx-merge-caps.ts`.

use std::collections::HashSet;

use crate::xlsx_stream_types::XlsxStreamMerge;

pub const XLSX_MAX_MERGE_SPAN_CELLS: usize = 50_000;
pub const XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET: usize = 200_000;

#[derive(Debug, Default)]
pub struct FilteredSheetMerges {
    pub merges: Vec<XlsxStreamMerge>,
    pub total_merged_cells: usize,
    pub omitted_merge_count: usize,
    pub overlapping_merge_count: usize,
}

fn find_first_active_end_at_or_after(active: &[XlsxStreamMerge], col: u32) -> usize {
    let mut lo = 0usize;
    let mut hi = active.len();
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        if active[mid].end_col < col {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    lo
}

fn compute_effective_merge_span(m: &XlsxStreamMerge, max_single_span: usize) -> usize {
    let rows = m.end_row.saturating_sub(m.start_row).saturating_add(1) as usize;
    let cols = m.end_col.saturating_sub(m.start_col).saturating_add(1) as usize;
    rows.saturating_mul(cols).min(max_single_span)
}

/// Deduplicates exact/overlapping merge ranges and enforces per-sheet merge count
/// and total effective merged-cell caps (#1392).
#[must_use]
pub fn filter_and_cap_merges(
    candidates: Vec<XlsxStreamMerge>,
    max_merges: usize,
    max_merged_cells: usize,
    max_single_span: usize,
) -> FilteredSheetMerges {
    let mut omitted_merge_count = candidates.len().saturating_sub(max_merges);
    let mut overlapping_merge_count = 0usize;
    let mut seen_exact = HashSet::new();
    let mut unique: Vec<(XlsxStreamMerge, usize)> = Vec::new();

    for (orig_idx, m) in candidates.into_iter().take(max_merges).enumerate() {
        let key = (m.start_row, m.start_col, m.end_row, m.end_col);
        if !seen_exact.insert(key) {
            overlapping_merge_count += 1;
            continue;
        }
        unique.push((m, orig_idx));
    }

    unique.sort_by_key(|(m, orig_idx)| (m.start_row, m.start_col, *orig_idx));

    let mut merges = Vec::new();
    let mut active: Vec<XlsxStreamMerge> = Vec::new();
    let mut total_merged_cells = 0usize;

    for (cur, _) in unique {
        active.retain(|a| a.end_row >= cur.start_row);
        let idx = find_first_active_end_at_or_after(&active, cur.start_col);
        if let Some(hit) = active.get(idx)
            && hit.start_col <= cur.end_col
        {
            overlapping_merge_count += 1;
            continue;
        }
        let effective_span = compute_effective_merge_span(&cur, max_single_span);
        if merges.len() >= max_merges
            || total_merged_cells.saturating_add(effective_span) > max_merged_cells
        {
            omitted_merge_count += 1;
            continue;
        }
        total_merged_cells += effective_span;
        merges.push(cur.clone());
        active.insert(idx, cur);
    }

    FilteredSheetMerges {
        merges,
        total_merged_cells,
        omitted_merge_count,
        overlapping_merge_count,
    }
}

pub fn parse_merge_ref(
    raw: &str,
    max_rows: u32,
    max_cols: u32,
    parse_ref: impl Fn(&str) -> (u32, u32),
) -> Option<XlsxStreamMerge> {
    let (a, b) = raw.split_once(':')?;
    let (r1, c1) = parse_ref(a);
    let (r2, c2) = parse_ref(b);
    let end_row = r1.max(r2);
    let end_col = c1.max(c2);
    if end_row >= max_rows || end_col >= max_cols {
        return None;
    }
    Some(XlsxStreamMerge {
        start_row: r1.min(r2),
        start_col: c1.min(c2),
        end_row,
        end_col,
    })
}
