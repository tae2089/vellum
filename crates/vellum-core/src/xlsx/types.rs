//! Serde-serializable XLSX workbook model matching `XlsxParsedWorkbook` (#3872).

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::xlsx::cell_map::XlsxCellMap;
use crate::xlsx::numfmt_section::XlsxFillText;
use crate::xlsx::types_extra::{
    XlsxCellRef, XlsxComment, XlsxConditionalRule, XlsxDxfStyle, XlsxFrozenPane, XlsxPrintArea,
    XlsxTableStyleCatalog,
};
use crate::xlsx_stream_types::XlsxStreamMerge;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct XlsxParseError {
    pub code: &'static str,
    pub message: String,
}

impl XlsxParseError {
    #[must_use]
    pub fn document_open_failed(message: impl Into<String>) -> Self {
        Self {
            code: "DOCUMENT_OPEN_FAILED",
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxParseOptions {
    pub max_total_cell_chars: Option<usize>,
    pub max_shared_strings_chars: Option<usize>,
    #[serde(default)]
    pub defer_media: bool,
    #[serde(default)]
    pub locale: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxBorderSide {
    pub style: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCellBorders {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top: Option<XlsxBorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<XlsxBorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bottom: Option<XlsxBorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<XlsxBorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagonal: Option<XlsxBorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagonal_up: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagonal_down: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub horizontal: Option<XlsxBorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vertical: Option<XlsxBorderSide>,
}

impl XlsxCellBorders {
    #[must_use]
    pub fn has_any_side(&self) -> bool {
        self.top.is_some()
            || self.right.is_some()
            || self.bottom.is_some()
            || self.left.is_some()
            || self.diagonal.is_some()
            || self.horizontal.is_some()
            || self.vertical.is_some()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxGradientStop {
    pub position: f64,
    pub color: String,
}

/// The inner rectangle a path gradient spreads from, as fractions of the cell (#2944).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct XlsxGradientBox {
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxGradientFill {
    pub degree: f64,
    pub stops: Vec<XlsxGradientStop>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<XlsxGradientBox>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxPatternFill {
    #[serde(rename = "type")]
    pub pattern_type: String,
    pub fg: String,
    pub bg: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxBandStyle {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gradient_fill: Option<XlsxGradientFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pattern_fill: Option<XlsxPatternFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub borders: Option<XlsxCellBorders>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(untagged)]
pub enum XlsxUnderline {
    Bool(bool),
    Named(String),
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxTextRun {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub underline: Option<XlsxUnderline>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strike: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vert_align: Option<String>,
}

#[allow(clippy::ref_option)]
fn serialize_opt_arc_str<S: serde::Serializer>(
    val: &Option<Arc<str>>,
    s: S,
) -> Result<S::Ok, S::Error> {
    match val {
        Some(arc) => s.serialize_str(arc),
        None => s.serialize_none(),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCell {
    pub row: u32,
    pub col: u32,
    #[serde(rename = "ref")]
    pub cell_ref: String,
    pub value: String,
    pub raw_type: Cow<'static, str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shared_string_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_numeric_value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub formula: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_cached_value: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub general_format: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_text: Option<XlsxFillText>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkbox: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_row_fit: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub underline: Option<XlsxUnderline>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strike: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wrap_text: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gradient_fill: Option<XlsxGradientFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pattern_fill: Option<XlsxPatternFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    #[serde(
        skip_serializing_if = "Option::is_none",
        serialize_with = "serialize_opt_arc_str"
    )]
    pub font_name: Option<Arc<str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub special_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vert_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vert_spread: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reading_rtl: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_rotation: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shrink_to_fit: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_vert_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub borders: Option<XlsxCellBorders>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runs: Option<Vec<XlsxTextRun>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink_location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink_tooltip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink_sheet_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink_cell: Option<XlsxCellRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<XlsxComment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxColWidthRange {
    pub min_col: u32,
    pub max_col: u32,
    pub width: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxColHiddenRange {
    pub min_col: u32,
    pub max_col: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxColStyleRange {
    pub min_col: u32,
    pub max_col: u32,
    pub style: XlsxBandStyle,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxHiddenSummary {
    pub hidden_sheets: Vec<String>,
    pub hidden_row_count: usize,
    pub hidden_col_count: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSheetModel {
    pub name: String,
    pub rows: u32,
    pub cols: u32,
    pub cells: XlsxCellMap,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_cells: Option<XlsxCellMap>,
    pub merges: Vec<XlsxStreamMerge>,
    pub col_widths: BTreeMap<String, u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col_width_ranges: Option<Vec<XlsxColWidthRange>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_heights: Option<BTreeMap<String, u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_rows: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_cols: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_col_ranges: Option<Vec<XlsxColHiddenRange>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_styles: Option<BTreeMap<String, XlsxBandStyle>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col_styles: Option<BTreeMap<String, XlsxBandStyle>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col_style_ranges: Option<Vec<XlsxColStyleRange>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grid_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_zeros: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_formulas: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_grid_lines: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_row_col_headers: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right_to_left: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_col_width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_row_height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table_styles: Option<XlsxTableStyleCatalog>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conditional_rules: Option<Vec<XlsxConditionalRule>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dxfs: Option<Vec<XlsxDxfStyle>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date1904: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_row_breaks: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_col_breaks: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub print_area: Option<XlsxPrintArea>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frozen_pane: Option<XlsxFrozenPane>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_only_cells: Option<Vec<XlsxCell>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chart_sheet: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_picture: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_cell_images: Option<BTreeMap<String, BTreeMap<String, String>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub controls: Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated_cells: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub omitted_cell_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shapes: Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub charts: Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sparklines: Option<Vec<serde_json::Value>>,
    pub print_settings: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxWorkbookModel {
    /// Theme colours charts and SmartArt refer to by scheme name.
    pub theme_slots: Vec<String>,
    pub title: String,
    pub sheets: Vec<XlsxSheetModel>,
    pub hidden_summary: XlsxHiddenSummary,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shared_strings: Option<Vec<String>>,
    /// Raw `xl/media/*` bytes — never serialized into JSON; transferred in a separate binary buffer.
    #[serde(skip)]
    pub media: BTreeMap<String, Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warnings: Option<Vec<String>>,
}
