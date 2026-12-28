//! Single-pass streaming worksheet XML parser (`xl/worksheets/sheet*.xml`) (#3872, #3873).

use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::xlsx::cf::CfState;
use crate::xlsx::links::{RawHyperlink, parse_raw_hyperlink};
use crate::xlsx::print::PrintCapture;
use crate::xlsx::print_apply::apply_print_capture;
use crate::xlsx::shared_strings::ParsedSharedStrings;
use crate::xlsx::sheet_cell::{CellAcc, CellPart, commit_cell};
pub use crate::xlsx::sheet_cell::{ParsedSheetResult, SheetParseBudgets};
use crate::xlsx::sheet_meta::{
    ColMetaState, apply_no_row_fit, apply_sheet_format_pr, apply_sheet_view_attrs,
    apply_zero_height_default, attach_col_meta, is_truthy_attr, row_height_px,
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

#[derive(Default)]
#[allow(clippy::struct_excessive_bools)]
struct SheetAcc {
    col_meta: ColMetaState,
    cf: CfState,
    print: PrintCapture,
    raw_links: Vec<RawHyperlink>,
    table_part_rids: Vec<String>,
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

struct SheetParseState<'a> {
    name: &'a str,
    shared: &'a ParsedSharedStrings,
    styles: &'a ParsedStyles,
    defined_names: &'a HashMap<String, String>,
    date1904: bool,
    sheet: XlsxSheetModel,
    acc: SheetAcc,
}

impl<'a> SheetParseState<'a> {
    fn new(
        name: &'a str,
        shared: &'a ParsedSharedStrings,
        styles: &'a ParsedStyles,
        defined_names: &'a HashMap<String, String>,
        date1904: bool,
    ) -> Self {
        Self {
            name,
            shared,
            styles,
            defined_names,
            date1904,
            sheet: XlsxSheetModel {
                name: name.to_string(),
                table_styles: styles.table_styles.clone(),
                ..Default::default()
            },
            acc: SheetAcc::default(),
        }
    }

    fn handle_row_start(&mut self, attrs: &str, self_closing: bool) -> Result<(), XlsxParseError> {
        let r_idx = find_attr(attrs, "r")
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&r| r > 0)
            .map_or(self.acc.next_row, |r| r - 1);
        if r_idx >= XLSX_MAX_ROWS {
            return Err(XlsxParseError::document_open_failed(format!(
                "XLSX row index {} exceeds Excel limit.",
                r_idx + 1
            )));
        }
        self.acc.current_row = r_idx;
        self.acc.next_row = r_idx + 1;
        self.acc.next_col = 0;
        self.acc.stored_rows.insert(r_idx);
        let ht_opt = find_attr(attrs, "ht").and_then(|s| s.parse::<f64>().ok());
        self.acc.row_hidden = ht_opt == Some(0.0) || is_truthy_attr(find_attr(attrs, "hidden"));
        if let Some(ht) = ht_opt
            && ht > 0.0
            && ht.is_finite()
        {
            if is_truthy_attr(find_attr(attrs, "customHeight")) {
                self.acc.custom_height_rows.insert(r_idx);
            }
            if !self.acc.row_hidden {
                self.acc
                    .row_heights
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
            self.acc.row_styles.insert(r_idx.to_string(), band);
        }
        if self.acc.row_hidden {
            self.acc.hidden_rows.insert(r_idx);
        }
        self.acc.in_row = !self_closing;
        Ok(())
    }

    fn finish_and_commit_cell(
        &mut self,
        budgets: &mut SheetParseBudgets,
    ) -> Result<(), XlsxParseError> {
        let cell = self
            .acc
            .cell_acc
            .finish(self.shared, self.styles, self.date1904);
        commit_cell(
            cell,
            self.name,
            &self.acc.col_meta,
            &mut self.sheet.cells,
            &mut self.acc.hidden_cells,
            &mut self.acc.max_row,
            &mut self.acc.max_col,
            &mut self.acc.has_visible_cell,
            budgets,
        )
    }

    fn handle_start(
        &mut self,
        full_name: &str,
        ln: &str,
        attrs: &str,
        self_closing: bool,
        budgets: &mut SheetParseBudgets,
    ) -> Result<(), XlsxParseError> {
        if self.acc.print.in_custom_views() || ln == "customSheetViews" {
            self.acc.print.handle_start(ln, attrs, self_closing);
            return Ok(());
        }
        if self.acc.cf.is_active()
            || ln == "conditionalFormatting"
            || ln == "conditionalFormattings"
        {
            self.acc.cf.handle_start(
                full_name,
                ln,
                attrs,
                self_closing,
                &self.styles.theme_slots,
                &self.styles.indexed_colors,
            );
            return Ok(());
        }
        match ln {
            "sheetView" => {
                apply_sheet_view_attrs(&mut self.sheet, attrs, &self.styles.indexed_colors);
            }
            "sheetFormatPr" => {
                self.acc.zero_height_default = apply_sheet_format_pr(&mut self.sheet, attrs);
            }
            "col" => self.acc.col_meta.record_col(attrs, &self.styles.xfs),
            "row" => self.handle_row_start(attrs, self_closing)?,
            "c" if self.acc.in_row && !self.acc.row_hidden => {
                if budgets.remaining_cells == 0 {
                    return Ok(());
                }
                self.acc
                    .cell_acc
                    .begin(attrs, self.acc.current_row, self.acc.next_col)?;
                self.acc.next_col = self.acc.cell_acc.col + 1;
                if self_closing {
                    self.finish_and_commit_cell(budgets)?;
                }
            }
            "v" if self.acc.cell_acc.active && !self_closing => {
                self.acc.cell_acc.has_val_tag = true;
                self.acc.cell_acc.part = CellPart::Value;
            }
            "f" if self.acc.cell_acc.active => {
                self.acc.cell_acc.has_formula = true;
                if !self_closing {
                    self.acc.cell_acc.part = CellPart::Formula;
                }
            }
            "rPh" if self.acc.cell_acc.active && !self_closing => self.acc.cell_acc.rph_depth += 1,
            "t" if self.acc.cell_acc.active
                && self.acc.cell_acc.rph_depth == 0
                && !self_closing =>
            {
                self.acc.cell_acc.part = CellPart::InlineText;
            }
            "mergeCell" => {
                if let Some(ref_attr) = find_attr(attrs, "ref")
                    && let Some(m) =
                        parse_merge_ref(ref_attr, XLSX_MAX_ROWS, XLSX_MAX_COLS, parse_cell_ref)
                {
                    self.acc.raw_merges.push(m);
                }
            }
            "hyperlink" => {
                if let Some(link) = parse_raw_hyperlink(attrs, &mut self.acc.entity_budget) {
                    self.acc.raw_links.push(link);
                }
            }
            "tablePart" => {
                if let Some(id) = find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id")) {
                    self.acc.table_part_rids.push(id.to_string());
                }
            }
            "pane" | "rowBreaks" | "colBreaks" | "brk" | "pageSetUpPr" | "pageSetup"
            | "pageMargins" | "printOptions" | "headerFooter" | "oddHeader" | "oddFooter"
            | "evenHeader" | "evenFooter" | "firstHeader" | "firstFooter" => {
                self.acc.print.handle_start(ln, attrs, self_closing);
            }
            _ => {}
        }
        Ok(())
    }

    fn handle_end(
        &mut self,
        ln: &str,
        budgets: &mut SheetParseBudgets,
    ) -> Result<(), XlsxParseError> {
        if self.acc.print.in_custom_views() {
            self.acc.print.handle_end(ln);
        } else if self.acc.cf.is_active() {
            self.acc.cf.handle_end(ln);
        } else {
            match ln {
                "row" => {
                    self.acc.in_row = false;
                    self.acc.row_hidden = false;
                    self.acc.cell_acc.active = false;
                }
                "c" if self.acc.cell_acc.active => self.finish_and_commit_cell(budgets)?,
                "rPh" if self.acc.cell_acc.rph_depth > 0 => self.acc.cell_acc.rph_depth -= 1,
                "v" | "f" | "t" if self.acc.cell_acc.active => {
                    self.acc.cell_acc.part = CellPart::None;
                }
                "rowBreaks" | "colBreaks" | "headerFooter" | "oddHeader" | "oddFooter"
                | "evenHeader" | "evenFooter" | "firstHeader" | "firstFooter" => {
                    self.acc.print.handle_end(ln);
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn handle_text(&mut self, t: &str, is_cdata: bool) -> Result<(), XlsxParseError> {
        if self.acc.cf.is_active() {
            if !is_cdata {
                self.acc.cf.handle_text(t, &mut self.acc.entity_budget);
            }
            return Ok(());
        }
        if self.acc.print.wants_text() {
            self.acc
                .print
                .handle_text(t, is_cdata, &mut self.acc.entity_budget);
            return Ok(());
        }
        if !self.acc.cell_acc.active {
            return Ok(());
        }
        let s = if is_cdata {
            std::borrow::Cow::Borrowed(t)
        } else {
            std::borrow::Cow::Owned(
                decode_entities_bounded(t, &mut self.acc.entity_budget)
                    .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?,
            )
        };
        match self.acc.cell_acc.part {
            CellPart::Value => self.acc.cell_acc.val_buf.push_str(&s),
            CellPart::Formula => self.acc.cell_acc.formula_buf.push_str(&s),
            CellPart::InlineText if self.acc.cell_acc.rph_depth == 0 => {
                self.acc.cell_acc.inline_buf.push_str(&s);
            }
            _ => {}
        }
        Ok(())
    }

    fn finalize(mut self) -> ParsedSheetResult {
        let mut a = self.acc;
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
        self.sheet.rows = u32::from(a.has_visible_cell) * (a.max_row + 1);
        self.sheet.cols = u32::from(a.has_visible_cell) * (a.max_col + 1);
        if a.zero_height_default {
            apply_zero_height_default(self.sheet.rows, &a.stored_rows, &mut a.hidden_rows);
        }
        apply_no_row_fit(&mut self.sheet, &a.custom_height_rows);

        let s = &mut self.sheet;
        s.merges = merge_res.merges;
        attach_col_meta(s, a.col_meta);
        s.row_heights = (!a.row_heights.is_empty()).then_some(a.row_heights);
        s.hidden_rows =
            (!a.hidden_rows.is_empty()).then(|| a.hidden_rows.iter().copied().collect());
        s.row_styles = (!a.row_styles.is_empty()).then_some(a.row_styles);
        s.hidden_cells = (!a.hidden_cells.is_empty()).then_some(a.hidden_cells);
        let cf_rules = a.cf.finalize();
        s.conditional_rules = (!cf_rules.is_empty()).then_some(cf_rules);
        if !self.styles.dxfs.is_empty() {
            s.dxfs = Some(self.styles.dxfs.clone());
            s.date1904 = Some(self.date1904);
        }
        apply_print_capture(&a.print, s, self.defined_names, &self.styles.theme_slots);
        ParsedSheetResult {
            hidden_row_count: a.hidden_rows.len(),
            hidden_col_count,
            sheet: self.sheet,
            raw_links: a.raw_links,
            table_part_rids: a.table_part_rids,
        }
    }
}

#[allow(clippy::implicit_hasher, clippy::too_many_lines)]
pub fn parse_xlsx_worksheet(
    name: &str,
    xml: &str,
    shared: &ParsedSharedStrings,
    styles: &ParsedStyles,
    defined_names: &HashMap<String, String>,
    date1904: bool,
    budgets: &mut SheetParseBudgets,
) -> Result<ParsedSheetResult, XlsxParseError> {
    let mut tok = XmlStreamTokenizer::new(xml)
        .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?;
    let mut st = SheetParseState::new(name, shared, styles, defined_names, date1904);

    while let Some(token) = tok
        .next_token()
        .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?
    {
        match token {
            XmlToken::StartElement {
                name: tag_name,
                attrs_raw: attrs,
                self_closing,
            } => {
                st.handle_start(tag_name, local_name(tag_name), attrs, self_closing, budgets)?;
            }
            XmlToken::EndElement { name: tag_name } => {
                st.handle_end(local_name(tag_name), budgets)?;
            }
            XmlToken::Text(t) => st.handle_text(t, false)?,
            XmlToken::CData(t) => st.handle_text(t, true)?,
        }
    }

    Ok(st.finalize())
}
