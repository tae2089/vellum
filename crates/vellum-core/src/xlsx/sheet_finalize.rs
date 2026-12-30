//! Worksheet accumulator & finalization helpers for `sheet.rs` (#3872, #3875).

use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::xlsx::cell_map::XlsxCellMap;
use crate::xlsx::cf::CfState;
use crate::xlsx::links::RawHyperlink;
use crate::xlsx::print::PrintCapture;
use crate::xlsx::print_apply::apply_print_capture;
use crate::xlsx::sheet_cell::CellAcc;

#[derive(Debug)]
pub struct SheetParseBudgets {
    pub remaining_cells: usize,
    pub used_cell_chars: usize,
    pub max_cell_chars: usize,
}

#[derive(Debug)]
pub struct ParsedSheetResult {
    pub sheet: XlsxSheetModel,
    pub hidden_row_count: usize,
    pub hidden_col_count: usize,
    pub omitted_cells: usize,
    pub omitted_merges: usize,
    pub overlapping_merges: usize,
    pub invalid_print_area: bool,
    pub raw_links: Vec<RawHyperlink>,
    pub table_part_rids: Vec<String>,
    pub pivot_part_rids: Vec<String>,
    pub drawing_rids: Vec<String>,
    pub picture_rid: Option<String>,
    pub legacy_drawing_rid: Option<String>,
    pub legacy_hf_rid: Option<String>,
    pub control_refs: Vec<(String, String)>,
    pub cell_vms: Vec<(u32, u32, usize)>,
    pub sparklines: Vec<crate::xlsx::sparkline::ParsedSparkline>,
}
use crate::xlsx::sheet_meta::{
    ColMetaState, apply_no_row_fit, apply_zero_height_default, attach_col_meta,
};
use crate::xlsx::sheet_warnings::add_default_band_style;
use crate::xlsx::sparkline::SparklineState;
use crate::xlsx::styles::ParsedStyles;
use crate::xlsx::types::{XlsxBandStyle, XlsxSheetModel};
use crate::xlsx_merge_caps::{
    XLSX_MAX_MERGE_SPAN_CELLS, XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET, filter_and_cap_merges,
};
use crate::xlsx_stream::XLSX_MAX_MERGES_PER_SHEET;
use crate::xlsx_stream_types::XlsxStreamMerge;

#[derive(Default)]
#[allow(clippy::struct_excessive_bools)]
pub(crate) struct SheetAcc {
    pub col_meta: ColMetaState,
    pub cf: CfState,
    pub print: PrintCapture,
    pub sparklines: SparklineState,
    pub raw_links: Vec<RawHyperlink>,
    pub table_part_rids: Vec<String>,
    pub pivot_part_rids: Vec<String>,
    pub drawing_rids: Vec<String>,
    pub picture_rid: Option<String>,
    pub legacy_drawing_rid: Option<String>,
    pub legacy_hf_rid: Option<String>,
    pub control_refs: Vec<(String, String)>,
    pub cell_vms: Vec<(u32, u32, usize)>,
    pub omitted_cells: usize,
    pub hidden_rows: BTreeSet<u32>,
    pub stored_rows: BTreeSet<u32>,
    pub custom_height_rows: BTreeSet<u32>,
    pub row_heights: BTreeMap<String, u32>,
    pub row_styles: BTreeMap<String, XlsxBandStyle>,
    pub hidden_cells: XlsxCellMap,
    pub raw_merges: Vec<XlsxStreamMerge>,
    pub zero_height_default: bool,
    pub in_row: bool,
    pub row_hidden: bool,
    pub current_row: u32,
    pub next_row: u32,
    pub next_col: u32,
    pub max_row: u32,
    pub max_col: u32,
    pub has_visible_cell: bool,
    pub cell_acc: CellAcc,
    pub entity_budget: usize,
}

#[allow(clippy::implicit_hasher)]
pub(crate) fn finalize_sheet_acc(
    mut sheet: XlsxSheetModel,
    mut a: SheetAcc,
    styles: &ParsedStyles,
    defined_names: &HashMap<String, String>,
    date1904: bool,
) -> ParsedSheetResult {
    let hidden_col_count = a.col_meta.finalize_hidden_ranges();
    let merge_res = filter_and_cap_merges(
        a.raw_merges,
        XLSX_MAX_MERGES_PER_SHEET,
        XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET,
        XLSX_MAX_MERGE_SPAN_CELLS,
    );
    for m in &merge_res.merges {
        a.max_row = a.max_row.max(m.end_row);
        a.max_col = a.max_col.max(m.end_col);
        a.has_visible_cell = true;
    }
    if a.has_visible_cell {
        let max_styled_row = a
            .row_heights
            .keys()
            .chain(a.row_styles.keys())
            .filter_map(|k| k.parse::<u32>().ok())
            .filter(|&r| r <= a.max_row.saturating_add(400))
            .max()
            .unwrap_or(a.max_row);
        a.max_row = a.max_row.max(max_styled_row);
    }
    sheet.rows = u32::from(a.has_visible_cell) * (a.max_row + 1);
    sheet.cols = u32::from(a.has_visible_cell) * (a.max_col + 1);
    if a.zero_height_default {
        apply_zero_height_default(sheet.rows, &a.stored_rows, &mut a.hidden_rows);
    }
    sheet.merges = merge_res.merges;
    apply_no_row_fit(&mut sheet, &a.custom_height_rows);
    attach_col_meta(&mut sheet, a.col_meta);
    add_default_band_style(&mut sheet, styles.xfs.first());
    if a.omitted_cells > 0 {
        sheet.truncated_cells = Some(true);
        sheet.omitted_cell_count = Some(a.omitted_cells);
    }
    sheet.row_heights = (!a.row_heights.is_empty()).then_some(a.row_heights);
    sheet.hidden_rows =
        (!a.hidden_rows.is_empty()).then(|| a.hidden_rows.iter().copied().collect());
    sheet.row_styles = (!a.row_styles.is_empty()).then_some(a.row_styles);
    sheet.hidden_cells = (!a.hidden_cells.is_empty()).then_some(a.hidden_cells);
    let cf_rules = a.cf.finalize();
    sheet.conditional_rules = (!cf_rules.is_empty()).then_some(cf_rules);
    if !styles.dxfs.is_empty() {
        sheet.dxfs = Some(styles.dxfs.clone());
        sheet.date1904 = Some(date1904);
    }
    let sparklines = a.sparklines.finalize();
    for sp in &sparklines {
        sheet.rows = sheet.rows.max(sp.row + 1);
        sheet.cols = sheet.cols.max(sp.col + 1);
    }
    let invalid_print_area =
        apply_print_capture(&a.print, &mut sheet, defined_names, &styles.theme_slots);
    ParsedSheetResult {
        hidden_row_count: a.hidden_rows.len(),
        hidden_col_count,
        omitted_cells: a.omitted_cells,
        omitted_merges: merge_res.omitted_merge_count,
        overlapping_merges: merge_res.overlapping_merge_count,
        invalid_print_area,
        sheet,
        raw_links: a.raw_links,
        table_part_rids: a.table_part_rids,
        pivot_part_rids: a.pivot_part_rids,
        drawing_rids: a.drawing_rids,
        picture_rid: a.picture_rid,
        legacy_drawing_rid: a.legacy_drawing_rid,
        legacy_hf_rid: a.legacy_hf_rid,
        control_refs: a.control_refs,
        cell_vms: a.cell_vms,
        sparklines,
    }
}
