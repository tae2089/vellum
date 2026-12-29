//! Serde-serializable DOCX table model types (#3891).

use serde::Serialize;

use crate::docx::types::DocxParagraph;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTableBorderSide {
    pub style: String,
    pub color: String,
    pub size_pt: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTableBorders {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top: Option<DocxTableBorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bottom: Option<DocxTableBorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<DocxTableBorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<DocxTableBorderSide>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxCellMargins {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bottom: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxRowHeight {
    pub height_pt: f64,
    pub rule: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxNestedTable {
    pub before: usize,
    pub table: DocxTable,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTableCell {
    pub col_span: usize,
    pub paragraphs: Vec<DocxParagraph>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nested_tables: Option<Vec<DocxNestedTable>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub v_merge: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shading: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_size_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub borders: Option<DocxTableBorders>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub margins: Option<DocxCellMargins>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_direction: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTable {
    pub kind: &'static str,
    pub col_widths: Vec<f64>,
    pub rows: Vec<Vec<DocxTableCell>>,
    pub bidi_visual: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_row_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_heights: Option<Vec<Option<DocxRowHeight>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub borders: Option<DocxTableBorders>,
}
