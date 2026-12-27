//! Shared data types for streaming XLSX worksheet parsing.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxStreamCell {
    pub row: u32,
    pub col: u32,
    #[serde(rename = "ref")]
    pub cell_ref: String,
    pub value: String,
    pub raw_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style_index: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub formula: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxStreamMerge {
    pub start_row: u32,
    pub start_col: u32,
    pub end_row: u32,
    pub end_col: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxStreamSheet {
    pub rows: u32,
    pub cols: u32,
    pub cells: Vec<XlsxStreamCell>,
    pub merges: Vec<XlsxStreamMerge>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_rows: Vec<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub row_heights: Vec<(u32, u32)>,
    pub truncated_cells: bool,
    pub omitted_cell_count: usize,
    #[serde(default)]
    pub omitted_merge_count: usize,
    #[serde(default)]
    pub overlapping_merge_count: usize,
    #[serde(default)]
    pub total_merged_cells: usize,
}
