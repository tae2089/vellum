//! Sheet-aware anchor span computation and row-limit guards (`#3874`, `#4072`).

use super::{AnchorGeom, DEFAULT_COL_PX, DEFAULT_ROW_PX};
use crate::xlsx::types::XlsxSheetModel;
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_ROWS};

const XLSX_MAX_ANCHOR_EMPTY_PAGES: u32 = 10;

pub(super) fn span_end(
    start: i64,
    off_px: f64,
    span_px: f64,
    sheet: Option<&XlsxSheetModel>,
    is_col: bool,
) -> i64 {
    let mut rem = span_px + off_px;
    let mut idx = start.max(0);
    let max_idx = i64::from(if is_col { XLSX_MAX_COLS } else { XLSX_MAX_ROWS }) - 1;
    let default_px = if is_col {
        sheet
            .and_then(|s| s.default_col_width)
            .map_or(DEFAULT_COL_PX, f64::from)
    } else {
        sheet
            .and_then(|s| s.default_row_height)
            .map_or(DEFAULT_ROW_PX, f64::from)
    };
    while rem > 0.0 && idx < max_idx {
        let px = sheet
            .and_then(|s| {
                if is_col {
                    s.col_widths.get(&idx.to_string())
                } else {
                    s.row_heights.as_ref()?.get(&idx.to_string())
                }
            })
            .map_or(default_px, |&v| f64::from(v.max(1)));
        if rem <= px {
            break;
        }
        rem -= px;
        idx += 1;
    }
    idx
}

#[must_use]
pub fn compute_max_anchor_row(sheet: &XlsxSheetModel) -> u32 {
    let has_print = sheet.print_area.is_some()
        || sheet
            .manual_row_breaks
            .as_ref()
            .is_some_and(|b| !b.is_empty());
    let rows_per_page: u32 = if has_print { 40 } else { 400 };
    let content_pages = sheet.rows.max(1).div_ceil(rows_per_page);
    (content_pages.saturating_add(XLSX_MAX_ANCHOR_EMPTY_PAGES) * rows_per_page)
        .saturating_sub(1)
        .min(XLSX_MAX_ROWS - 1)
}

pub fn keep_anchor_for_sheet(
    sheet_name: &str,
    geom: &AnchorGeom,
    label: &str,
    max_row: u32,
    warnings: &mut Vec<String>,
) -> bool {
    if !geom.within_excel_bounds() {
        warnings.push(format!(
            "Sheet \"{sheet_name}\": skipped {label} outside Excel limits ({XLSX_MAX_COLS} cols, {XLSX_MAX_ROWS} rows)."
        ));
        return false;
    }
    if geom.from_row > i64::from(max_row) || geom.to_row > i64::from(max_row) {
        warnings.push(format!(
            "Sheet \"{sheet_name}\": skipped {label} at row {} (exceeds empty-page expansion cap at row {}).",
            geom.to_row + 1,
            max_row + 1
        ));
        return false;
    }
    true
}
