//! Page setup, notes and the document model of the DOCX parser (#3892).

use std::collections::BTreeMap;

use serde::Serialize;

use crate::docx::inline_types::{DocxHeaderFooterSet, DocxLineNumbering, DocxParagraphBorders};
use crate::docx::types::{DocxBlock, DocxRun};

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
    pub header_distance: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footer_distance: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column_gap: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column_separator: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_number_start: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_number_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_borders: Option<DocxParagraphBorders>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub v_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footnote_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endnote_format: Option<String>,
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
            header_distance: None,
            footer_distance: None,
            column_count: None,
            column_gap: None,
            column_separator: None,
            page_number_start: None,
            page_number_format: None,
            page_borders: None,
            v_align: None,
            footnote_format: None,
            endnote_format: None,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub continuous: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxPageBreak {
    pub kind: &'static str,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_background: Option<String>,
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
