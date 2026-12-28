//! Single-pass streaming worksheet XML parser (`xl/worksheets/sheet*.xml`) (#3872, #3873).

use std::collections::HashMap;

use crate::xlsx::links::parse_raw_hyperlink;
use crate::xlsx::shared_strings::ParsedSharedStrings;
use crate::xlsx::sheet_cell::{CellPart, commit_cell};
pub use crate::xlsx::sheet_cell::{ParsedSheetResult, SheetParseBudgets};
use crate::xlsx::sheet_finalize::{SheetAcc, finalize_sheet_acc};
use crate::xlsx::sheet_meta::{apply_row_attrs, apply_sheet_format_pr, apply_sheet_view_attrs};
use crate::xlsx::styles::ParsedStyles;
use crate::xlsx::types::{XlsxParseError, XlsxSheetModel};
use crate::xlsx_merge_caps::parse_merge_ref;
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_ROWS, parse_cell_ref};
use crate::xml_stream::{XmlStreamTokenizer, XmlToken, find_attr, local_name};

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
        xml_len: usize,
    ) -> Self {
        Self {
            name,
            shared,
            styles,
            defined_names,
            date1904,
            sheet: XlsxSheetModel {
                name: name.to_string(),
                cells: crate::xlsx::cell_map::XlsxCellMap::with_capacity(
                    (xml_len / 48).min(200_000),
                ),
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
        self.acc.row_hidden = apply_row_attrs(
            attrs,
            r_idx,
            &self.styles.xfs,
            &mut self.acc.custom_height_rows,
            &mut self.acc.row_heights,
            &mut self.acc.row_styles,
            &mut self.acc.hidden_rows,
        );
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

    #[allow(clippy::too_many_lines)]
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
        if self.acc.sparklines.is_active() || ln == "sparklineGroup" {
            self.acc.sparklines.handle_start(
                ln,
                attrs,
                self_closing,
                &self.styles.theme_slots,
                &self.styles.indexed_colors,
            );
            return Ok(());
        }
        match ln {
            "chartsheet" => self.sheet.chart_sheet = Some(true),
            "picture" if self.acc.picture_rid.is_none() => {
                self.acc.picture_rid = find_attr(attrs, "r:id")
                    .or_else(|| find_attr(attrs, "id"))
                    .map(str::to_string);
            }
            "legacyDrawing" if self.acc.legacy_drawing_rid.is_none() => {
                self.acc.legacy_drawing_rid = find_attr(attrs, "r:id")
                    .or_else(|| find_attr(attrs, "id"))
                    .map(str::to_string);
            }
            "legacyDrawingHF" if self.acc.legacy_hf_rid.is_none() => {
                self.acc.legacy_hf_rid = find_attr(attrs, "r:id")
                    .or_else(|| find_attr(attrs, "id"))
                    .map(str::to_string);
            }
            "control" => {
                if let Some(id) = find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id")) {
                    let name = find_attr(attrs, "name").unwrap_or("").to_string();
                    self.acc.control_refs.push((name, id.to_string()));
                }
            }
            "drawing" => {
                if let Some(id) = find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id")) {
                    self.acc.drawing_rids.push(id.to_string());
                }
            }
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
                    self.acc.omitted_cells += 1;
                    return Ok(());
                }
                self.acc
                    .cell_acc
                    .begin(attrs, self.acc.current_row, self.acc.next_col)?;
                if let Some(vm) = find_attr(attrs, "vm").and_then(|s| s.parse::<usize>().ok()) {
                    self.acc
                        .cell_vms
                        .push((self.acc.cell_acc.row, self.acc.cell_acc.col, vm));
                }
                self.acc.next_col = self.acc.cell_acc.col + 1;
                if self_closing {
                    self.finish_and_commit_cell(budgets)?;
                }
            }
            "v" if self.acc.cell_acc.active => {
                if !self_closing {
                    self.acc.cell_acc.has_val_tag = true;
                    self.acc.cell_acc.part = CellPart::Value;
                }
            }
            "f" if self.acc.cell_acc.active => {
                self.acc.cell_acc.has_formula = true;
                if !self_closing {
                    self.acc.cell_acc.part = CellPart::Formula;
                }
            }
            "r" if self.acc.cell_acc.active
                && self.acc.cell_acc.raw_type == "inlineStr"
                && !self_closing =>
            {
                self.acc.cell_acc.in_inline_r = true;
                self.acc.cell_acc.cur_inline_run = Some(crate::xlsx::types::XlsxTextRun::default());
            }
            "rPr" if self.acc.cell_acc.in_inline_r && !self_closing => {
                self.acc.cell_acc.in_inline_rpr = true;
            }
            "b" | "i" | "u" | "strike" | "sz" | "color" | "rFont" | "vertAlign"
                if self.acc.cell_acc.in_inline_rpr =>
            {
                if let Some(run) = self.acc.cell_acc.cur_inline_run.as_mut() {
                    crate::xlsx::shared_strings::apply_run_prop(
                        run,
                        ln,
                        attrs,
                        &self.styles.theme_slots,
                        &self.styles.indexed_colors,
                        &mut self.acc.entity_budget,
                    );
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
                if let Some(ref_attr) = find_attr(attrs, "ref") {
                    if let Some(m) =
                        parse_merge_ref(ref_attr, XLSX_MAX_ROWS, XLSX_MAX_COLS, parse_cell_ref)
                    {
                        self.acc.raw_merges.push(m);
                    } else if ref_attr.contains(':') {
                        return Err(XlsxParseError::document_open_failed(format!(
                            "XLSX merge range \"{ref_attr}\" exceeds Excel row/column limits."
                        )));
                    }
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
            "pivotTablePart" => {
                if let Some(id) = find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id")) {
                    self.acc.pivot_part_rids.push(id.to_string());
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
        } else if self.acc.sparklines.is_active() {
            self.acc.sparklines.handle_end(ln);
        } else {
            match ln {
                "row" => {
                    self.acc.in_row = false;
                    self.acc.row_hidden = false;
                    self.acc.cell_acc.active = false;
                }
                "c" if self.acc.cell_acc.active => self.finish_and_commit_cell(budgets)?,
                "r" if self.acc.cell_acc.in_inline_r => {
                    self.acc.cell_acc.in_inline_r = false;
                    self.acc.cell_acc.in_inline_rpr = false;
                    if let Some(run) = self.acc.cell_acc.cur_inline_run.take()
                        && !run.text.is_empty()
                    {
                        self.acc.cell_acc.inline_runs.push(run);
                    }
                }
                "rPr" if self.acc.cell_acc.in_inline_rpr => {
                    self.acc.cell_acc.in_inline_rpr = false;
                }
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
        if self.acc.sparklines.is_active() {
            if !is_cdata {
                self.acc
                    .sparklines
                    .handle_text(t, &mut self.acc.entity_budget);
            }
            return Ok(());
        }
        if self.acc.print.wants_text() {
            self.acc
                .print
                .handle_text(t, is_cdata, &mut self.acc.entity_budget);
            return Ok(());
        }
        self.acc
            .cell_acc
            .push_text(t, is_cdata, &mut self.acc.entity_budget)
    }

    fn finalize(self) -> ParsedSheetResult {
        finalize_sheet_acc(
            self.sheet,
            self.acc,
            self.styles,
            self.defined_names,
            self.date1904,
        )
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
    let mut st = SheetParseState::new(name, shared, styles, defined_names, date1904, xml.len());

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
