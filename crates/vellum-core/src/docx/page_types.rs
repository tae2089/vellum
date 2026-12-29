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
    pub headers: HeaderSet,
    pub footers: HeaderSet,
    /// The binding gutter, already part of a margin (#2476).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gutter_pt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<DocxColumn>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_settings: Option<BorderSettings>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_pitch: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table_grid: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mirror_margins: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footnote_start: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endnote_start: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footnote_restart: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footnote_each_page: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footnote_beneath_text: Option<bool>,
    /// Link targets of the note parts by relationship ID (#2591).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footnote_links: Option<BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endnote_links: Option<BTreeMap<String, String>>,
}

/// A header tab stop; `relative` stops (`w:ptab`) measure `posPt` in text widths.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderTab {
    pub pos_pt: f64,
    pub align: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leader: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative: Option<bool>,
}

/// Tab stops per line of each header text (#2510).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct HeaderTabs {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<Vec<Vec<HeaderTab>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first: Option<Vec<Vec<HeaderTab>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub even: Option<Vec<Vec<HeaderTab>>>,
}

/// The headers or footers of a section.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderSet {
    #[serde(flatten)]
    pub set: DocxHeaderFooterSet,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub even_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tabs: Option<HeaderTabs>,
    /// Some shapes or embedded objects of these parts are not shown (#2511).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub omitted: Option<bool>,
}

impl std::ops::Deref for HeaderSet {
    type Target = DocxHeaderFooterSet;
    fn deref(&self) -> &DocxHeaderFooterSet {
        &self.set
    }
}

impl std::ops::DerefMut for HeaderSet {
    fn deref_mut(&mut self) -> &mut DocxHeaderFooterSet {
        &mut self.set
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DocxColumn {
    pub width: f64,
    pub space: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BorderSide {
    pub style: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space: Option<f64>,
}

/// The sides of `w:pgBorders` that are stated, under their names.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BorderSides {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top: Option<BorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bottom: Option<BorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<BorderSide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<BorderSide>,
}

impl From<[Option<BorderSide>; 4]> for BorderSides {
    fn from([top, bottom, left, right]: [Option<BorderSide>; 4]) -> Self {
        Self {
            top,
            bottom,
            left,
            right,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BorderSettings {
    pub offset_from: String,
    pub sides: BorderSides,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display: Option<String>,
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
            headers: HeaderSet::default(),
            footers: HeaderSet::default(),
            gutter_pt: None,
            columns: None,
            border_settings: None,
            line_pitch: None,
            table_grid: None,
            mirror_margins: None,
            footnote_start: None,
            endnote_start: None,
            footnote_restart: None,
            footnote_each_page: None,
            footnote_beneath_text: None,
            footnote_links: None,
            endnote_links: None,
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
    pub runs: Option<Vec<NoteRun>>,
    /// The blocks of a note with a table, its cells apart (#3418).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grid: Option<Vec<NoteBlock>>,
}

/// A run of note text, with the link and page field layout resolves.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteRun {
    #[serde(flatten)]
    pub run: DocxRun,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_field: Option<String>,
}

impl std::ops::Deref for NoteRun {
    type Target = DocxRun;
    fn deref(&self) -> &DocxRun {
        &self.run
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum NoteBlock {
    Text {
        runs: Vec<NoteRun>,
    },
    Table {
        widths: Vec<f64>,
        rows: Vec<Vec<Vec<NoteRun>>>,
    },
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
    pub headers: HeaderSet,
    pub footers: HeaderSet,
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
