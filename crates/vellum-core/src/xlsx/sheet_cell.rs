//! Cell accumulator, style projection, and budget tracking for worksheet parsing (#3872).

use std::borrow::Cow;

use crate::xlsx::cell_map::XlsxCellMap;
use crate::xlsx::numfmt::{FormattedValue, format_xlsx_number_val_locale, format_xlsx_text_locale};
use crate::xlsx::numfmt_elapsed::parse_iso_date_to_serial;
use crate::xlsx::shared_strings::{ParsedSharedStrings, unescape_ooxml_hex};
use crate::xlsx::sheet_meta::ColMetaState;
use crate::xlsx::styles::{ParsedStyles, XlsxStyleInfo};
use crate::xlsx::types::{XlsxCell, XlsxParseError};
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_ROWS, col_index_to_letters, parse_cell_ref};
use crate::xml_stream::find_attr;

pub use crate::xlsx::sheet_finalize::{ParsedSheetResult, SheetParseBudgets};

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) enum CellPart {
    #[default]
    None,
    Value,
    Formula,
    InlineText,
}

#[derive(Debug, Default)]
#[allow(clippy::struct_excessive_bools)]
pub(crate) struct CellAcc {
    pub active: bool,
    pub row: u32,
    pub col: u32,
    pub raw_type: &'static str,
    pub style_idx: usize,
    pub val_buf: String,
    pub has_val_tag: bool,
    pub formula_buf: String,
    pub has_formula: bool,
    pub inline_buf: String,
    pub inline_runs: Vec<crate::xlsx::types::XlsxTextRun>,
    pub cur_inline_run: Option<crate::xlsx::types::XlsxTextRun>,
    pub in_inline_r: bool,
    pub in_inline_rpr: bool,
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
        let (row, col) = match find_attr(attrs, "r") {
            Some(r) => parse_cell_ref(r),
            None => (row_idx, fallback_col),
        };
        if row >= XLSX_MAX_ROWS || col >= XLSX_MAX_COLS {
            let cell_ref = find_attr(attrs, "r").map_or_else(
                || format!("{}{}", col_index_to_letters(fallback_col), row_idx + 1),
                str::to_string,
            );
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
        self.raw_type = raw_type;
        self.style_idx = style_idx;
        self.val_buf.clear();
        self.has_val_tag = false;
        self.formula_buf.clear();
        self.has_formula = false;
        self.inline_buf.clear();
        self.inline_runs.clear();
        self.cur_inline_run = None;
        self.in_inline_r = false;
        self.in_inline_rpr = false;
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
        let s = if is_cdata || !t.contains('&') {
            Cow::Borrowed(t)
        } else {
            Cow::Owned(
                crate::xml_stream::decode_entities_bounded(t, entity_budget)
                    .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?,
            )
        };
        match self.part {
            CellPart::Value => self.val_buf.push_str(&s),
            CellPart::Formula => self.formula_buf.push_str(&s),
            CellPart::InlineText if self.rph_depth == 0 => {
                self.inline_buf.push_str(&s);
                if let Some(run) = self.cur_inline_run.as_mut() {
                    run.text.push_str(&s);
                }
            }
            _ => {}
        }
        Ok(())
    }

    #[allow(clippy::too_many_lines)]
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
        let raw_value = match self.raw_type {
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
        } else if self.raw_type == "str" {
            self.has_val_tag
        } else {
            self.has_val_tag && !self.val_buf.trim().is_empty()
        };

        let date_serial = if self.raw_type == "d" {
            parse_iso_date_to_serial(&safe_raw, date1904)
        } else {
            None
        };
        let raw_numeric_value = if self.raw_type == "n" && !safe_raw.is_empty() {
            safe_raw
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
        } else {
            date_serial.filter(|v| v.is_finite())
        };
        let (shown, mut runs) = format_cell_value(
            self.raw_type,
            &safe_raw,
            raw_numeric_value,
            date_serial.is_some(),
            num_fmt_id,
            shared_string_index,
            shared,
            styles,
            date1904,
        );
        if runs.is_none()
            && self.raw_type == "inlineStr"
            && shown.text == safe_raw
            && !self.inline_runs.is_empty()
        {
            let mut finalized = std::mem::take(&mut self.inline_runs);
            for r in &mut finalized {
                r.text = unescape_ooxml_hex(&r.text);
            }
            if finalized.iter().any(has_run_style) {
                runs = Some(finalized);
            }
        }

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
            cell_ref: String::new(),
            value: shown.text,
            raw_type: Cow::Borrowed(self.raw_type),
            shared_string_index,
            raw_numeric_value,
            formula: self.has_formula.then(|| {
                let f = self.formula_buf.trim();
                if f.is_empty() {
                    "[shared]".to_string()
                } else {
                    f.to_string()
                }
            }),
            has_cached_value: Some(has_cached_value),
            general_format,
            fill_text: shown.fill,
            checkbox: is_checkbox.then_some(true),
            runs,
            ..Default::default()
        };
        if let Some(st) = style {
            apply_style_to_cell(&mut cell, st);
        }
        if let Some(c) = shown.color {
            cell.color = Some(c);
        }
        cell
    }
}

fn has_run_style(r: &crate::xlsx::types::XlsxTextRun) -> bool {
    r.bold.is_some()
        || r.italic.is_some()
        || r.underline.is_some()
        || r.strike.is_some()
        || r.color.is_some()
        || r.font_size.is_some()
        || r.font_name.is_some()
        || r.vert_align.is_some()
}

#[allow(clippy::too_many_arguments)]
fn format_cell_value(
    raw_type: &str,
    safe_raw: &str,
    numeric_value: Option<f64>,
    is_date_serial: bool,
    num_fmt_id: Option<u32>,
    shared_string_index: Option<usize>,
    shared: &ParsedSharedStrings,
    styles: &ParsedStyles,
    date1904: bool,
) -> (FormattedValue, Option<Vec<crate::xlsx::types::XlsxTextRun>>) {
    let plain = || FormattedValue {
        text: safe_raw.to_string(),
        ..Default::default()
    };
    if raw_type == "n" || is_date_serial {
        let Some(num) = numeric_value else {
            return (plain(), None);
        };
        let fmt_id = if is_date_serial {
            num_fmt_id.or(Some(14))
        } else {
            num_fmt_id
        };
        let shown = format_xlsx_number_val_locale(
            num,
            fmt_id,
            &styles.custom_formats,
            date1904,
            &styles.indexed_colors,
            styles.locale.as_deref(),
        );
        return (shown, None);
    }
    if !matches!(raw_type, "s" | "str" | "inlineStr") {
        return (plain(), None);
    }
    let shown = format_xlsx_text_locale(
        safe_raw,
        num_fmt_id,
        &styles.custom_formats,
        &styles.indexed_colors,
        styles.locale.as_deref(),
    );
    let runs = if shown.text == safe_raw && raw_type == "s" {
        shared_string_index.and_then(|idx| shared.runs.get(&idx).cloned())
    } else {
        None
    };
    (shown, runs)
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
    cells: &mut XlsxCellMap,
    hidden_cells: &mut XlsxCellMap,
    max_row: &mut u32,
    max_col: &mut u32,
    has_visible_cell: &mut bool,
    budgets: &mut SheetParseBudgets,
) -> Result<(), XlsxParseError> {
    let chars = if cell.value.is_ascii() {
        cell.value.len()
    } else {
        cell.value.encode_utf16().count()
    };
    let next_chars = budgets.used_cell_chars.saturating_add(chars);
    if next_chars > budgets.max_cell_chars {
        return Err(XlsxParseError::document_open_failed(format!(
            "XLSX total cell character count exceeds limit ({}) while reading sheet \"{sheet_name}\".",
            budgets.max_cell_chars
        )));
    }
    budgets.used_cell_chars = next_chars;
    budgets.remaining_cells = budgets.remaining_cells.saturating_sub(1);
    if col_meta.is_col_hidden(cell.col) {
        hidden_cells.insert_rc(cell.row, cell.col, cell);
    } else {
        *max_row = (*max_row).max(cell.row);
        *max_col = (*max_col).max(cell.col);
        *has_visible_cell = true;
        cells.insert_rc(cell.row, cell.col, cell);
    }
    Ok(())
}
