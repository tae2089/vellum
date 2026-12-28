//! Single-pass streaming worksheet XML parser (`xl/worksheets/sheet*.xml`) (#3872).

use std::collections::{BTreeMap, BTreeSet};

use crate::xlsx::shared_strings::ParsedSharedStrings;
use crate::xlsx::sheet_cell::{CellAcc, CellPart, commit_cell};
pub use crate::xlsx::sheet_cell::{ParsedSheetResult, SheetParseBudgets};
use crate::xlsx::sheet_meta::{
    ColMetaState, apply_no_row_fit, apply_sheet_format_pr, apply_sheet_view_attrs, is_truthy_attr,
    row_height_px,
};
use crate::xlsx::styles::{ParsedStyles, XlsxStyleInfo};
use crate::xlsx::types::{XlsxBandStyle, XlsxCell, XlsxParseError, XlsxSheetModel};
use crate::xlsx_merge_caps::{
    XLSX_MAX_MERGE_SPAN_CELLS, XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET, filter_and_cap_merges,
    parse_merge_ref,
};
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_MERGES_PER_SHEET, XLSX_MAX_ROWS, parse_cell_ref};
use crate::xlsx_stream_types::XlsxStreamMerge;
use crate::xml_stream::{
    XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

#[allow(clippy::struct_excessive_bools)]
struct SheetParseState<'a> {
    name: &'a str,
    shared: &'a ParsedSharedStrings,
    styles: &'a ParsedStyles,
    date1904: bool,
    sheet: XlsxSheetModel,
    col_meta: ColMetaState,
    hidden_rows: BTreeSet<u32>,
    stored_rows: BTreeSet<u32>,
    custom_height_rows: BTreeSet<u32>,
    row_heights: BTreeMap<String, u32>,
    row_styles: BTreeMap<String, XlsxBandStyle>,
    hidden_cells: BTreeMap<String, XlsxCell>,
    raw_merges: Vec<XlsxStreamMerge>,
    zero_height_default: bool,
    in_row: bool,
    row_hidden: bool,
    current_row: u32,
    next_row: u32,
    next_col: u32,
    max_row: u32,
    max_col: u32,
    has_visible_cell: bool,
    cell_acc: CellAcc,
    entity_budget: usize,
}

impl SheetParseState<'_> {
    fn handle_row_start(&mut self, attrs: &str, self_closing: bool) -> Result<(), XlsxParseError> {
        let r_idx = find_attr(attrs, "r")
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&r| r > 0)
            .map_or(self.next_row, |r| r - 1);
        if r_idx >= XLSX_MAX_ROWS {
            return Err(XlsxParseError::document_open_failed(format!(
                "XLSX row index {} exceeds Excel limit.",
                r_idx + 1
            )));
        }
        self.current_row = r_idx;
        self.next_row = r_idx + 1;
        self.next_col = 0;
        self.stored_rows.insert(r_idx);
        let ht_opt = find_attr(attrs, "ht").and_then(|s| s.parse::<f64>().ok());
        self.row_hidden = ht_opt == Some(0.0) || is_truthy_attr(find_attr(attrs, "hidden"));
        if let Some(ht) = ht_opt
            && ht > 0.0
            && ht.is_finite()
        {
            if is_truthy_attr(find_attr(attrs, "customHeight")) {
                self.custom_height_rows.insert(r_idx);
            }
            if !self.row_hidden {
                self.row_heights
                    .insert(r_idx.to_string(), row_height_px(ht));
            }
        }
        if is_truthy_attr(find_attr(attrs, "customFormat"))
            && let Some(s_idx) = find_attr(attrs, "s").and_then(|s| s.parse::<usize>().ok())
            && let Some(band) = self
                .styles
                .xfs
                .get(s_idx)
                .and_then(XlsxStyleInfo::to_band_style)
        {
            self.row_styles.insert(r_idx.to_string(), band);
        }
        if self.row_hidden {
            self.hidden_rows.insert(r_idx);
        }
        self.in_row = !self_closing;
        Ok(())
    }

    fn finish_and_commit_cell(
        &mut self,
        budgets: &mut SheetParseBudgets,
    ) -> Result<(), XlsxParseError> {
        let cell = self
            .cell_acc
            .finish(self.shared, self.styles, self.date1904);
        commit_cell(
            cell,
            self.name,
            &self.col_meta,
            &mut self.sheet.cells,
            &mut self.hidden_cells,
            &mut self.max_row,
            &mut self.max_col,
            &mut self.has_visible_cell,
            budgets,
        )
    }

    fn handle_start(
        &mut self,
        ln: &str,
        attrs: &str,
        self_closing: bool,
        budgets: &mut SheetParseBudgets,
    ) -> Result<(), XlsxParseError> {
        match ln {
            "sheetView" => {
                apply_sheet_view_attrs(&mut self.sheet, attrs, &self.styles.indexed_colors);
            }
            "sheetFormatPr" => {
                self.zero_height_default = apply_sheet_format_pr(&mut self.sheet, attrs);
            }
            "col" => self.col_meta.record_col(attrs, &self.styles.xfs),
            "row" => self.handle_row_start(attrs, self_closing)?,
            "c" if self.in_row && !self.row_hidden => {
                if budgets.remaining_cells == 0 {
                    return Ok(());
                }
                self.cell_acc
                    .begin(attrs, self.current_row, self.next_col)?;
                self.next_col = self.cell_acc.col + 1;
                if self_closing {
                    self.finish_and_commit_cell(budgets)?;
                }
            }
            "v" if self.cell_acc.active && !self_closing => {
                self.cell_acc.has_val_tag = true;
                self.cell_acc.part = CellPart::Value;
            }
            "f" if self.cell_acc.active => {
                self.cell_acc.has_formula = true;
                if !self_closing {
                    self.cell_acc.part = CellPart::Formula;
                }
            }
            "rPh" if self.cell_acc.active && !self_closing => self.cell_acc.rph_depth += 1,
            "t" if self.cell_acc.active && self.cell_acc.rph_depth == 0 && !self_closing => {
                self.cell_acc.part = CellPart::InlineText;
            }
            "mergeCell" => {
                if let Some(ref_attr) = find_attr(attrs, "ref")
                    && let Some(m) =
                        parse_merge_ref(ref_attr, XLSX_MAX_ROWS, XLSX_MAX_COLS, parse_cell_ref)
                {
                    self.raw_merges.push(m);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn finalize(mut self) -> ParsedSheetResult {
        let hidden_col_count = self.col_meta.finalize_hidden_ranges();
        let merge_res = filter_and_cap_merges(
            self.raw_merges,
            XLSX_MAX_MERGES_PER_SHEET,
            XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET,
            XLSX_MAX_MERGE_SPAN_CELLS,
        );
        for m in &merge_res.merges {
            self.max_row = self.max_row.max(m.end_row);
            self.max_col = self.max_col.max(m.end_col);
            self.has_visible_cell = true;
        }

        self.sheet.rows = if self.has_visible_cell {
            self.max_row + 1
        } else {
            0
        };
        self.sheet.cols = if self.has_visible_cell {
            self.max_col + 1
        } else {
            0
        };
        if self.zero_height_default {
            for r in 0..self.sheet.rows {
                if !self.stored_rows.contains(&r) {
                    self.hidden_rows.insert(r);
                }
            }
        }
        apply_no_row_fit(&mut self.sheet, &self.custom_height_rows);

        self.sheet.merges = merge_res.merges;
        self.sheet.col_widths = self.col_meta.widths;
        if !self.col_meta.width_ranges.is_empty() {
            self.sheet.col_width_ranges = Some(self.col_meta.width_ranges);
        }
        if !self.row_heights.is_empty() {
            self.sheet.row_heights = Some(self.row_heights);
        }
        if !self.hidden_rows.is_empty() {
            self.sheet.hidden_rows = Some(self.hidden_rows.iter().copied().collect());
        }
        if !self.col_meta.hidden_cols.is_empty() {
            self.sheet.hidden_cols = Some(self.col_meta.hidden_cols.iter().copied().collect());
        }
        if !self.col_meta.hidden_ranges.is_empty() {
            self.sheet.hidden_col_ranges = Some(self.col_meta.hidden_ranges);
        }
        if !self.row_styles.is_empty() {
            self.sheet.row_styles = Some(self.row_styles);
        }
        if !self.col_meta.col_styles.is_empty() {
            self.sheet.col_styles = Some(self.col_meta.col_styles);
        }
        if !self.col_meta.col_style_ranges.is_empty() {
            self.sheet.col_style_ranges = Some(self.col_meta.col_style_ranges);
        }
        if !self.hidden_cells.is_empty() {
            self.sheet.hidden_cells = Some(self.hidden_cells);
        }

        ParsedSheetResult {
            hidden_row_count: self.hidden_rows.len(),
            hidden_col_count,
            sheet: self.sheet,
        }
    }
}

pub fn parse_xlsx_worksheet(
    name: &str,
    xml: &str,
    shared: &ParsedSharedStrings,
    styles: &ParsedStyles,
    date1904: bool,
    budgets: &mut SheetParseBudgets,
) -> Result<ParsedSheetResult, XlsxParseError> {
    let mut tok = XmlStreamTokenizer::new(xml)
        .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?;
    let mut st = SheetParseState {
        name,
        shared,
        styles,
        date1904,
        sheet: XlsxSheetModel {
            name: name.to_string(),
            table_styles: styles.table_styles.clone(),
            ..Default::default()
        },
        col_meta: ColMetaState::default(),
        hidden_rows: BTreeSet::new(),
        stored_rows: BTreeSet::new(),
        custom_height_rows: BTreeSet::new(),
        row_heights: BTreeMap::new(),
        row_styles: BTreeMap::new(),
        hidden_cells: BTreeMap::new(),
        raw_merges: Vec::new(),
        zero_height_default: false,
        in_row: false,
        row_hidden: false,
        current_row: 0,
        next_row: 0,
        next_col: 0,
        max_row: 0,
        max_col: 0,
        has_visible_cell: false,
        cell_acc: CellAcc::default(),
        entity_budget: 0,
    };

    while let Some(token) = tok
        .next_token()
        .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?
    {
        match token {
            XmlToken::StartElement {
                name: tag_name,
                attrs_raw: attrs,
                self_closing,
            } => st.handle_start(local_name(tag_name), attrs, self_closing, budgets)?,
            XmlToken::EndElement { name: tag_name } => match local_name(tag_name) {
                "row" => {
                    st.in_row = false;
                    st.row_hidden = false;
                    st.cell_acc.active = false;
                }
                "c" if st.cell_acc.active => st.finish_and_commit_cell(budgets)?,
                "rPh" if st.cell_acc.rph_depth > 0 => st.cell_acc.rph_depth -= 1,
                "v" | "f" | "t" if st.cell_acc.active => st.cell_acc.part = CellPart::None,
                _ => {}
            },
            XmlToken::Text(t) if st.cell_acc.active => {
                let decoded = decode_entities_bounded(t, &mut st.entity_budget)
                    .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?;
                match st.cell_acc.part {
                    CellPart::Value => st.cell_acc.val_buf.push_str(&decoded),
                    CellPart::Formula => st.cell_acc.formula_buf.push_str(&decoded),
                    CellPart::InlineText if st.cell_acc.rph_depth == 0 => {
                        st.cell_acc.inline_buf.push_str(&decoded);
                    }
                    _ => {}
                }
            }
            XmlToken::CData(t) if st.cell_acc.active => match st.cell_acc.part {
                CellPart::Value => st.cell_acc.val_buf.push_str(t),
                CellPart::Formula => st.cell_acc.formula_buf.push_str(t),
                CellPart::InlineText if st.cell_acc.rph_depth == 0 => {
                    st.cell_acc.inline_buf.push_str(t);
                }
                _ => {}
            },
            _ => {}
        }
    }

    Ok(st.finalize())
}
