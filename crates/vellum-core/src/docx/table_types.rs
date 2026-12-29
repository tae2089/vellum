//! Serde-serializable DOCX table model types (#3891).

use serde::Serialize;

use crate::docx::inline_types::{DocxChartRef, DocxImageBlock};
use crate::docx::run_effects::DocxShadingPattern;
use crate::docx::shapes::DocxShapeBlock;
use crate::docx::types::DocxParagraph;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTableFloatProps {
    pub x_pt: f64,
    pub y_pt: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_overlap: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x_spec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y_spec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub horz_anchor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vert_anchor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left_from_text_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right_from_text_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_from_text_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bottom_from_text_pt: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
#[allow(clippy::large_enum_variant)]
pub enum DocxCellMediaBlock {
    Image(DocxImageBlock),
    Shape(Box<DocxShapeBlock>),
    Chart(DocxChartRef),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacedCellMedia {
    #[serde(flatten)]
    pub block: DocxCellMediaBlock,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent_right_pt: Option<f64>,
    pub before: usize,
}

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagonal_down: Option<DocxTableBorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagonal_up: Option<DocxTableBorderSide>,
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

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxRowSetting {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell_spacing: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cant_split: Option<bool>,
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
    pub media: Option<Vec<PlacedCellMedia>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nested_tables: Option<Vec<DocxNestedTable>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub v_merge: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shading: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shading_pattern: Option<DocxShadingPattern>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub v_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width_share: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fit_text: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_wrap: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hide_mark: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTable {
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width_ratio: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_row: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub band_row: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_aligns: Option<Vec<Option<String>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell_spacing: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixed_layout: Option<bool>,
    pub col_widths: Vec<f64>,
    pub rows: Vec<Vec<DocxTableCell>>,
    pub bidi_visual: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_row_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_heights: Option<Vec<Option<DocxRowHeight>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_grid_before: Option<Vec<usize>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_settings: Option<Vec<Option<DocxRowSetting>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub floating: Option<DocxTableFloatProps>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub borders: Option<DocxTableBorders>,
}
