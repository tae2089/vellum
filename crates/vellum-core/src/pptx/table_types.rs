//! Serde types for PPTX tables and table-style palettes (#3885).

use serde::Serialize;

use crate::pptx::types::PptxParagraph;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxTableBorderSide {
    pub color: String,
    pub width: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxTableBorders {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<Option<PptxTableBorderSide>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<Option<PptxTableBorderSide>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top: Option<Option<PptxTableBorderSide>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bottom: Option<Option<PptxTableBorderSide>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxRunOverride {
    pub has_bold: bool,
    pub has_color: bool,
    pub has_font_size: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxTableCell {
    pub text: String,
    pub paragraphs: Vec<PptxParagraph>,
    pub run_overrides: Vec<Vec<PptxRunOverride>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub borders: Option<PptxTableBorders>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col_span: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_span: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub h_merge: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub v_merge: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vert: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxTablePalette {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_fill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub band_fill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_fill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_color: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxTable {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rows: Vec<Vec<String>>,
    pub cells: Vec<Vec<PptxTableCell>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col_widths: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_heights: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rtl: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_row: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_row: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_col: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_col: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub band_row: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub band_col: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table_style_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table_style_palette: Option<PptxTablePalette>,
}
