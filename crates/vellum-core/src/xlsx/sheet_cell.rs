//! Cell accumulator, style projection, and budget tracking for worksheet parsing (#3872).

use std::collections::BTreeMap;

use crate::xlsx::numfmt::{format_xlsx_number, format_xlsx_text};
use crate::xlsx::numfmt_date::parse_iso_date_to_serial;
use crate::xlsx::shared_strings::{ParsedSharedStrings, unescape_ooxml_hex};
use crate::xlsx::sheet_meta::ColMetaState;
use crate::xlsx::styles::{ParsedStyles, XlsxStyleInfo};
use crate::xlsx::types::{XlsxCell, XlsxParseError, XlsxSheetModel};
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_ROWS, col_index_to_letters, parse_cell_ref};
use crate::xml_stream::find_attr;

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
    pub raw_links: Vec<crate::xlsx::links::RawHyperlink>,
    pub table_part_rids: Vec<String>,
    pub drawing_rids: Vec<String>,
    pub sparklines: Vec<crate::xlsx::sparkline::ParsedSparkline>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) enum CellPart {
    #[default]
    None,
    Value,
    Formula,
    InlineText,
}

#[derive(Debug, Default)]
pub(crate) struct CellAcc {
    pub active: bool,
    pub row: u32,
    pub col: u32,
    pub cell_ref: String,
    pub raw_type: String,
    pub style_idx: usize,
    pub val_buf: String,
    pub has_val_tag: bool,
    pub formula_buf: String,
    pub has_formula: bool,
    pub inline_buf: String,
    pub rph_depth: usize,
    pub part: CellPart,
}

impl CellAcc {
    pub(crate) fn begin(
        &mut self,
        attrs: &str,
        row_idx: u32,
        fallback_col: u32,
    ) -> Result<(), XlsxParseError> {
        let cell_ref = find_attr(attrs, "r").map_or_else(
            || format!("{}{}", col_index_to_letters(fallback_col), row_idx + 1),
            str::to_string,
        );
        let (row, col) = parse_cell_ref(&cell_ref);
        if row >= XLSX_MAX_ROWS || col >= XLSX_MAX_COLS {
            return Err(XlsxParseError::document_open_failed(format!(
                "XLSX cell \"{cell_ref}\" exceeds Excel row/column limits."
            )));
        }
        let raw_type = match find_attr(attrs, "t") {
            Some("s") => "s",
            Some("b") => "b",
            Some("str") => "str",
            Some("inlineStr") => "inlineStr",
            Some("d") => "d",
            Some("e") => "e",
            _ => "n",
        };
        let style_idx = find_attr(attrs, "s")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        self.active = true;
        self.row = row;
        self.col = col;
        self.cell_ref = cell_ref;
        self.raw_type = raw_type.to_string();
        self.style_idx = style_idx;
        self.val_buf.clear();
        self.has_val_tag = false;
        self.formula_buf.clear();
        self.has_formula = false;
        self.inline_buf.clear();
        self.rph_depth = 0;
        self.part = CellPart::None;
        Ok(())
    }

    pub(crate) fn push_text(
        &mut self,
        t: &str,
        is_cdata: bool,
        entity_budget: &mut usize,
    ) -> Result<(), XlsxParseError> {
        if !self.active {
            return Ok(());
        }
        let s = if is_cdata {
            std::borrow::Cow::Borrowed(t)
        } else {
            std::borrow::Cow::Owned(
                crate::xml_stream::decode_entities_bounded(t, entity_budget)
                    .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?,
            )
        };
        match self.part {
            CellPart::Value => self.val_buf.push_str(&s),
            CellPart::Formula => self.formula_buf.push_str(&s),
            CellPart::InlineText if self.rph_depth == 0 => self.inline_buf.push_str(&s),
            _ => {}
        }
        Ok(())
    }

    pub(crate) fn finish(
        &mut self,
        shared: &ParsedSharedStrings,
        styles: &ParsedStyles,
        date1904: bool,
    ) -> XlsxCell {
        self.active = false;
        self.part = CellPart::None;
        let style = styles.xfs.get(self.style_idx);
        let num_fmt_id = style.and_then(|s| s.num_fmt_id);

        let mut shared_string_index = None;
        let raw_value = match self.raw_type.as_str() {
            "inlineStr" => unescape_ooxml_hex(&self.inline_buf),
            "s" => {
                if let Ok(idx) = self.val_buf.trim().parse::<usize>() {
                    shared_string_index = Some(idx);
                    shared.strings.get(idx).cloned().unwrap_or_default()
                } else {
                    String::new()
                }
            }
            "b" => match self.val_buf.trim().to_ascii_lowercase().as_str() {
                "1" | "true" => "TRUE".to_string(),
                "0" | "false" => "FALSE".to_string(),
                _ => String::new(),
            },
            _ => self.val_buf.clone(),
        };
        let safe_raw = if self.raw_type == "n" && raw_value.trim().is_empty() {
            String::new()
        } else {
            raw_value
        };
        let has_cached_value = if self.raw_type == "inlineStr" {
            !safe_raw.is_empty()
        } else {
            self.has_val_tag && !self.val_buf.trim().is_empty()
        };

        let date_serial = if self.raw_type == "d" {
            parse_iso_date_to_serial(&safe_raw, date1904)
        } else {
            None
        };
        let (value, fmt_color, runs) = format_cell_value(
            &self.raw_type,
            &safe_raw,
            date_serial,
            num_fmt_id,
            shared_string_index,
            shared,
            styles,
            date1904,
        );

        let raw_numeric_value = if self.raw_type == "n" && !safe_raw.is_empty() {
            safe_raw
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
        } else {
            date_serial.filter(|v| v.is_finite())
        };
        let general_format = if self.raw_type == "n" {
            let is_gen = num_fmt_id.is_none()
                || num_fmt_id
                    .and_then(|id| styles.custom_formats.get(&id))
                    .is_some_and(|c| c.eq_ignore_ascii_case("general"));
            is_gen.then_some(true)
        } else {
            None
        };
        let is_checkbox = self.raw_type == "b" && style.is_some_and(|s| s.checkbox);

        let mut cell = XlsxCell {
            row: self.row,
            col: self.col,
            cell_ref: std::mem::take(&mut self.cell_ref),
            value,
            raw_type: std::mem::take(&mut self.raw_type),
            shared_string_index,
            raw_numeric_value,
            formula: self
                .has_formula
                .then(|| self.formula_buf.trim().to_string())
                .filter(|f| !f.is_empty()),
            has_cached_value: Some(has_cached_value),
            general_format,
            checkbox: is_checkbox.then_some(true),
            runs,
            ..Default::default()
        };
        if let Some(st) = style {
            apply_style_to_cell(&mut cell, st);
        }
        if let Some(c) = fmt_color {
            cell.color = Some(c);
        }
        cell
    }
}

#[allow(clippy::too_many_arguments)]
fn format_cell_value(
    raw_type: &str,
    safe_raw: &str,
    date_serial: Option<f64>,
    num_fmt_id: Option<u32>,
    shared_string_index: Option<usize>,
    shared: &ParsedSharedStrings,
    styles: &ParsedStyles,
    date1904: bool,
) -> (
    String,
    Option<String>,
    Option<Vec<crate::xlsx::types::XlsxTextRun>>,
) {
    if raw_type == "n" || date_serial.is_some() {
        let num_str = date_serial.map_or_else(|| safe_raw.to_string(), |d| d.to_string());
        let fmt_id = if date_serial.is_some() {
            num_fmt_id.or(Some(14))
        } else {
            num_fmt_id
        };
        let res = format_xlsx_number(
            &num_str,
            fmt_id,
            &styles.custom_formats,
            date1904,
            &styles.indexed_colors,
        );
        (res.text, res.color, None)
    } else if matches!(raw_type, "s" | "str" | "inlineStr") {
        let res = format_xlsx_text(
            safe_raw,
            num_fmt_id,
            &styles.custom_formats,
            &styles.indexed_colors,
        );
        let runs = if res.text == safe_raw && raw_type == "s" {
            shared_string_index.and_then(|idx| shared.runs.get(&idx).cloned())
        } else {
            None
        };
        (res.text, res.color, runs)
    } else {
        (safe_raw.to_string(), None, None)
    }
}

fn apply_style_to_cell(cell: &mut XlsxCell, st: &XlsxStyleInfo) {
    if st.bold {
        cell.bold = Some(true);
    }
    if st.italic {
        cell.italic = Some(true);
    }
    cell.underline.clone_from(&st.underline);
    if st.strike {
        cell.strike = Some(true);
    }
    if st.wrap_text {
        cell.wrap_text = Some(true);
    }
    cell.fill.clone_from(&st.fill);
    cell.gradient_fill.clone_from(&st.gradient_fill);
    cell.pattern_fill.clone_from(&st.pattern_fill);
    cell.color.clone_from(&st.color);
    cell.font_size = st.font_size;
    cell.font_name.clone_from(&st.font_name);
    cell.align.clone_from(&st.align);
    cell.special_align.clone_from(&st.special_align);
    cell.vert_align.clone_from(&st.vert_align);
    cell.vert_spread.clone_from(&st.vert_spread);
    if st.reading_rtl {
        cell.reading_rtl = Some(true);
    }
    cell.text_rotation = st.text_rotation;
    cell.indent = st.indent;
    if st.shrink_to_fit {
        cell.shrink_to_fit = Some(true);
    }
    cell.font_vert_align.clone_from(&st.font_vert_align);
    cell.borders.clone_from(&st.borders);
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn commit_cell(
    cell: XlsxCell,
    sheet_name: &str,
    col_meta: &ColMetaState,
    cells: &mut BTreeMap<String, XlsxCell>,
    hidden_cells: &mut BTreeMap<String, XlsxCell>,
    max_row: &mut u32,
    max_col: &mut u32,
    has_visible_cell: &mut bool,
    budgets: &mut SheetParseBudgets,
) -> Result<(), XlsxParseError> {
    let chars = cell.value.encode_utf16().count();
    let next_chars = budgets.used_cell_chars.saturating_add(chars);
    if next_chars > budgets.max_cell_chars {
        return Err(XlsxParseError::document_open_failed(format!(
            "XLSX total cell character count exceeds limit ({}) while reading sheet \"{sheet_name}\".",
            budgets.max_cell_chars
        )));
    }
    budgets.used_cell_chars = next_chars;
    budgets.remaining_cells = budgets.remaining_cells.saturating_sub(1);
    let key = format!("{}:{}", cell.row, cell.col);
    if col_meta.is_col_hidden(cell.col) {
        hidden_cells.insert(key, cell);
    } else {
        *max_row = (*max_row).max(cell.row);
        *max_col = (*max_col).max(cell.col);
        *has_visible_cell = true;
        cells.insert(key, cell);
    }
    Ok(())
}
