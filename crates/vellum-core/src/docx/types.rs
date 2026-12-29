//! Serde-serializable DOCX document model matching `DocxParsedDocument` (#3890).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DocxParseError {
    pub code: &'static str,
    pub message: String,
}

impl DocxParseError {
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
pub struct DocxParseOptions {
    pub max_runs: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxBorderEdge {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    pub color: String,
    pub size_pt: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraphBorders {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top: Option<DocxBorderEdge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bottom: Option<DocxBorderEdge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<DocxBorderEdge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<DocxBorderEdge>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxRuby {
    pub text: String,
    pub font_size: f64,
    pub raise: f64,
    pub color: String,
    pub font_family: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxPictureStyle {
    pub gray: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxImageBlock {
    pub kind: &'static str,
    pub media_path: String,
    pub width_pt: f64,
    pub height_pt: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub floating: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picture_style: Option<DocxPictureStyle>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxChartRef {
    pub kind: &'static str,
    pub width_pt: f64,
    pub height_pt: f64,
    pub chart_xml: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
pub struct DocxRunStyle {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub font_size: f64,
    pub color: String,
    pub highlight: Option<String>,
    pub font_family: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub east_asia_font_family: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inline: Option<DocxImageBlock>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ruby: Option<DocxRuby>,
}

impl Default for DocxRunStyle {
    fn default() -> Self {
        Self {
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            font_size: 10.0,
            color: "#111827".to_string(),
            highlight: None,
            font_family: "sans-serif".to_string(),
            east_asia_font_family: None,
            page_field: None,
            inline: None,
            ruby: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxRun {
    pub text: String,
    pub style: DocxRunStyle,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tooltip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bookmarks: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footnote_ref_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endnote_ref_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraph {
    pub kind: &'static str,
    pub runs: Vec<DocxRun>,
    pub heading_level: Option<usize>,
    pub align: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style_id: Option<String>,
    pub indent_left: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_line_indent: Option<f64>,
    pub space_before: f64,
    pub space_after: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_space_after: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub borders: Option<DocxParagraphBorders>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker: Option<String>,
    pub default_tab_stop_pt: f64,
    pub default_font_size: f64,
    pub default_font_family: String,
    pub kinsoku: bool,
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

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxHeaderFooterBlocks {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<Vec<DocxParagraph>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first: Option<Vec<DocxParagraph>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub even: Option<Vec<DocxParagraph>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxHeaderFooterSet {
    pub default_text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub even_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocks: Option<DocxHeaderFooterBlocks>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxLineNumbering {
    pub count_by: usize,
    pub start: usize,
    pub distance: f64,
    pub restart: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxPageSetup {
    pub width_pt: f64,
    pub height_pt: f64,
    pub margin_top: f64,
    pub margin_right: f64,
    pub margin_bottom: f64,
    pub margin_left: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column_gap: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_number_start: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_numbering: Option<DocxLineNumbering>,
    pub headers: DocxHeaderFooterSet,
    pub footers: DocxHeaderFooterSet,
}

impl Default for DocxPageSetup {
    fn default() -> Self {
        Self {
            width_pt: 595.0,
            height_pt: 842.0,
            margin_top: 54.0,
            margin_right: 54.0,
            margin_bottom: 54.0,
            margin_left: 54.0,
            column_count: None,
            column_gap: None,
            page_number_start: None,
            line_numbering: None,
            headers: DocxHeaderFooterSet::default(),
            footers: DocxHeaderFooterSet::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxSectionBreak {
    pub kind: &'static str,
    pub page_setup: DocxPageSetup,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxPageBreak {
    pub kind: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum DocxBlock {
    Paragraph(DocxParagraph),
    Table(Box<DocxTable>),
    Image(DocxImageBlock),
    Chart(DocxChartRef),
    PageBreak(DocxPageBreak),
    SectionBreak(DocxSectionBreak),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxFootnote {
    pub id: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runs: Option<Vec<DocxRun>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxComment {
    pub id: String,
    pub author: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxDocumentModel {
    pub title: String,
    pub add_paragraph_spacing: bool,
    pub page_setup: DocxPageSetup,
    pub blocks: Vec<DocxBlock>,
    pub header_text: String,
    pub footer_text: String,
    pub headers: DocxHeaderFooterSet,
    pub footers: DocxHeaderFooterSet,
    #[serde(skip)]
    pub media: BTreeMap<String, Vec<u8>>,
    pub comments: Vec<DocxComment>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footnotes: Option<Vec<DocxFootnote>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endnotes: Option<Vec<DocxFootnote>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warnings: Option<Vec<String>>,
    pub parser_path: &'static str,
}
