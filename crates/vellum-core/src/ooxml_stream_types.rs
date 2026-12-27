//! Shared data types and tiny attribute helpers for the streaming DOCX parser.

use serde::{Deserialize, Serialize};

use crate::xml_stream::find_attr;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
pub struct StreamRunStyle {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamRun {
    pub text: String,
    pub style: StreamRunStyle,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DocxStreamBlock {
    Paragraph {
        runs: Vec<StreamRun>,
        heading_level: Option<u8>,
        align: String,
        image_refs: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        image_sizes: Vec<(f64, f64)>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        indent_left: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        first_line_indent: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        space_before: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        space_after: Option<f64>,
    },
    Table {
        rows: Vec<Vec<String>>,
    },
    PageBreak,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxStreamDocument {
    pub title: String,
    pub blocks: Vec<DocxStreamBlock>,
    pub truncated: bool,
}

pub(crate) fn parse_docx_heading(val: &str) -> Option<u8> {
    let lower = val.trim().to_ascii_lowercase();
    if lower == "title" {
        return Some(1);
    }
    if lower == "subtitle" {
        return Some(2);
    }
    lower
        .strip_prefix("heading")
        .and_then(|s| s.trim().parse::<u8>().ok())
        .map(|d| d.clamp(1, 6))
}

pub(crate) fn is_toggle_on(attrs_raw: &str) -> bool {
    !matches!(
        find_attr(attrs_raw, "val")
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("0" | "false" | "none")
    )
}

pub(crate) fn parse_twips_pt(attrs_raw: &str, name: &str) -> Option<f64> {
    find_attr(attrs_raw, name)
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map(|tw| tw / 20.0)
}

pub(crate) fn parse_emu_pt(attrs_raw: &str, name: &str) -> Option<f64> {
    find_attr(attrs_raw, name)
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|emu| (emu / 12_700.0 * 100.0).round() / 100.0)
}

#[derive(Default, PartialEq, Eq)]
pub(crate) enum TextPos {
    #[default]
    Outside,
    InParagraph,
    InRun,
    InText,
}

#[derive(Default, PartialEq, Eq)]
pub(crate) enum TablePos {
    #[default]
    Outside,
    InRow,
    InCell,
}

pub(crate) fn empty_paragraph_block() -> DocxStreamBlock {
    DocxStreamBlock::Paragraph {
        runs: Vec::new(),
        heading_level: None,
        align: "left".to_string(),
        image_refs: Vec::new(),
        image_sizes: Vec::new(),
        indent_left: None,
        first_line_indent: None,
        space_before: None,
        space_after: None,
    }
}
