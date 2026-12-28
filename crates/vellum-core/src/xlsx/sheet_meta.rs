//! Worksheet metadata helpers: column widths, hidden column ranges, view flags, and row fit (#3872).

use std::collections::{BTreeMap, BTreeSet};

use crate::xlsx::styles::XlsxStyleInfo;
use crate::xlsx::types::{
    XlsxBandStyle, XlsxColHiddenRange, XlsxColStyleRange, XlsxColWidthRange, XlsxSheetModel,
};
use crate::xlsx_stream::XLSX_MAX_COLS;
use crate::xml_stream::find_attr;

const MAX_COL_CHARS: f64 = 255.0;
const PX_PER_CHAR: f64 = 7.5;
const PX_PER_POINT: f64 = 1.333;

#[must_use]
pub fn is_truthy_attr(val: Option<&str>) -> bool {
    matches!(
        val.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("1" | "true")
    )
}

#[must_use]
pub fn is_falsy_attr(val: Option<&str>) -> bool {
    matches!(
        val.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("0" | "false")
    )
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn clamp_px(v: f64, min_px: f64) -> u32 {
    v.round().clamp(min_px, f64::from(u32::MAX)) as u32
}

#[must_use]
pub fn column_width_px(chars: f64) -> u32 {
    let narrow = (chars * 8.0).round().min(48.0);
    let wide = (chars.min(MAX_COL_CHARS) * PX_PER_CHAR).round();
    clamp_px(narrow.max(wide), 1.0)
}

#[must_use]
pub fn row_height_px(points: f64) -> u32 {
    clamp_px(points * PX_PER_POINT, 1.0)
}

#[derive(Debug, Default)]
pub struct ColMetaState {
    pub widths: BTreeMap<String, u32>,
    pub width_ranges: Vec<XlsxColWidthRange>,
    pub hidden_cols: BTreeSet<u32>,
    pub hidden_ranges: Vec<XlsxColHiddenRange>,
    pub col_styles: BTreeMap<String, XlsxBandStyle>,
    pub col_style_ranges: Vec<XlsxColStyleRange>,
}

impl ColMetaState {
    pub fn record_col(&mut self, attrs: &str, xfs: &[XlsxStyleInfo]) {
        let min = find_attr(attrs, "min")
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0);
        let max_raw = find_attr(attrs, "max")
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(min);
        let max = max_raw.min(XLSX_MAX_COLS);
        if min == 0 || max < min {
            return;
        }
        let min_col = min - 1;
        let max_col = max - 1;
        let width_opt = find_attr(attrs, "width").and_then(|s| s.parse::<f64>().ok());
        let is_hidden = width_opt == Some(0.0) || is_truthy_attr(find_attr(attrs, "hidden"));
        if is_hidden {
            if max_col - min_col <= 64 {
                for c in min_col..=max_col {
                    self.hidden_cols.insert(c);
                }
            } else {
                self.hidden_ranges
                    .push(XlsxColHiddenRange { min_col, max_col });
            }
        } else if let Some(w) = width_opt
            && w > 0.0
            && w.is_finite()
        {
            let px = column_width_px(w);
            if max_col - min_col <= 64 {
                for c in min_col..=max_col {
                    self.widths.insert(c.to_string(), px);
                }
            } else {
                self.width_ranges.push(XlsxColWidthRange {
                    min_col,
                    max_col,
                    width: px,
                });
            }
        }
        if let Some(s_idx) = find_attr(attrs, "style").and_then(|s| s.parse::<usize>().ok())
            && let Some(band) = xfs.get(s_idx).and_then(XlsxStyleInfo::to_band_style)
        {
            if max_col - min_col <= 64 {
                for c in min_col..=max_col {
                    self.col_styles.insert(c.to_string(), band.clone());
                }
            } else {
                self.col_style_ranges.push(XlsxColStyleRange {
                    min_col,
                    max_col,
                    style: band,
                });
            }
        }
    }

    pub fn finalize_hidden_ranges(&mut self) -> usize {
        if self.hidden_ranges.len() > 1 {
            self.hidden_ranges.sort_by_key(|r| (r.min_col, r.max_col));
            let mut merged: Vec<XlsxColHiddenRange> = Vec::with_capacity(self.hidden_ranges.len());
            for r in self.hidden_ranges.drain(..) {
                if let Some(last) = merged.last_mut()
                    && r.min_col <= last.max_col + 1
                {
                    last.max_col = last.max_col.max(r.max_col);
                    continue;
                }
                merged.push(r);
            }
            self.hidden_ranges = merged;
        }
        let mut count = self.hidden_cols.len();
        for r in &self.hidden_ranges {
            let mut span = (r.max_col - r.min_col + 1) as usize;
            for &c in &self.hidden_cols {
                if c >= r.min_col && c <= r.max_col {
                    span = span.saturating_sub(1);
                }
            }
            count += span;
        }
        count
    }

    #[must_use]
    pub fn is_col_hidden(&self, col: u32) -> bool {
        if self.hidden_cols.contains(&col) {
            return true;
        }
        self.hidden_ranges
            .iter()
            .any(|r| col >= r.min_col && col <= r.max_col)
    }
}

pub fn apply_sheet_view_attrs(sheet: &mut XlsxSheetModel, attrs: &str, indexed_colors: &[String]) {
    if is_falsy_attr(find_attr(attrs, "showZeros")) {
        sheet.show_zeros = Some(false);
    }
    if is_truthy_attr(find_attr(attrs, "showFormulas")) {
        sheet.show_formulas = Some(true);
    }
    if is_falsy_attr(find_attr(attrs, "showGridLines")) {
        sheet.show_grid_lines = Some(false);
    }
    if is_falsy_attr(find_attr(attrs, "showRowColHeaders")) {
        sheet.show_row_col_headers = Some(false);
    }
    if is_truthy_attr(find_attr(attrs, "rightToLeft")) {
        sheet.right_to_left = Some(true);
    }
    if is_falsy_attr(find_attr(attrs, "defaultGridColor"))
        && let Some(cid) = find_attr(attrs, "colorId").and_then(|s| s.parse::<usize>().ok())
        && cid < 64
    {
        sheet.grid_color = indexed_colors.get(cid).cloned();
    }
}

pub fn apply_sheet_format_pr(sheet: &mut XlsxSheetModel, attrs: &str) -> bool {
    if let Some(dcw) = find_attr(attrs, "defaultColWidth").and_then(|s| s.parse::<f64>().ok()) {
        if dcw > 0.0 && dcw.is_finite() {
            sheet.default_col_width = Some(column_width_px(dcw));
        }
    } else if let Some(base) = find_attr(attrs, "baseColWidth").and_then(|s| s.parse::<f64>().ok())
        && base > 0.0
        && base.is_finite()
    {
        sheet.default_col_width = Some(column_width_px(base + 5.0 / 7.0));
    }
    if let Some(drh) = find_attr(attrs, "defaultRowHeight").and_then(|s| s.parse::<f64>().ok())
        && drh > 0.0
        && drh.is_finite()
    {
        sheet.default_row_height = Some(clamp_px(drh * PX_PER_POINT, 16.0));
    }
    is_truthy_attr(find_attr(attrs, "zeroHeight"))
}

pub fn apply_no_row_fit(sheet: &mut XlsxSheetModel, custom_rows: &BTreeSet<u32>) {
    let merged: BTreeSet<(u32, u32)> = sheet
        .merges
        .iter()
        .map(|m| (m.start_row, m.start_col))
        .collect();
    if custom_rows.is_empty() && merged.is_empty() {
        return;
    }
    for cell in sheet.cells.values_mut() {
        if custom_rows.contains(&cell.row) || merged.contains(&(cell.row, cell.col)) {
            cell.no_row_fit = Some(true);
        }
    }
}

pub fn apply_zero_height_default(
    rows: u32,
    stored_rows: &BTreeSet<u32>,
    hidden_rows: &mut BTreeSet<u32>,
) {
    for r in 0..rows {
        if !stored_rows.contains(&r) {
            hidden_rows.insert(r);
        }
    }
}

pub fn apply_row_attrs(
    attrs: &str,
    r_idx: u32,
    xfs: &[XlsxStyleInfo],
    custom_height_rows: &mut BTreeSet<u32>,
    row_heights: &mut BTreeMap<String, u32>,
    row_styles: &mut BTreeMap<String, XlsxBandStyle>,
    hidden_rows: &mut BTreeSet<u32>,
) -> bool {
    let ht_opt = find_attr(attrs, "ht").and_then(|s| s.parse::<f64>().ok());
    let row_hidden = ht_opt == Some(0.0) || is_truthy_attr(find_attr(attrs, "hidden"));
    if let Some(ht) = ht_opt
        && ht > 0.0
        && ht.is_finite()
    {
        if is_truthy_attr(find_attr(attrs, "customHeight")) {
            custom_height_rows.insert(r_idx);
        }
        if !row_hidden {
            row_heights.insert(r_idx.to_string(), row_height_px(ht));
        }
    }
    if is_truthy_attr(find_attr(attrs, "customFormat"))
        && let Some(s_idx) = find_attr(attrs, "s").and_then(|s| s.parse::<usize>().ok())
        && let Some(band) = xfs.get(s_idx).and_then(XlsxStyleInfo::to_band_style)
    {
        row_styles.insert(r_idx.to_string(), band);
    }
    if row_hidden {
        hidden_rows.insert(r_idx);
    }
    row_hidden
}

pub fn attach_col_meta(sheet: &mut XlsxSheetModel, col_meta: ColMetaState) {
    sheet.col_widths = col_meta.widths;
    sheet.col_width_ranges = (!col_meta.width_ranges.is_empty()).then_some(col_meta.width_ranges);
    sheet.hidden_cols =
        (!col_meta.hidden_cols.is_empty()).then(|| col_meta.hidden_cols.iter().copied().collect());
    sheet.hidden_col_ranges =
        (!col_meta.hidden_ranges.is_empty()).then_some(col_meta.hidden_ranges);
    sheet.col_styles = (!col_meta.col_styles.is_empty()).then_some(col_meta.col_styles);
    sheet.col_style_ranges =
        (!col_meta.col_style_ranges.is_empty()).then_some(col_meta.col_style_ranges);
}
