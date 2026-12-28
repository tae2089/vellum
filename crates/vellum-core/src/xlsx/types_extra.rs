//! Extended XLSX model types for conditional formatting, tables, print settings,
//! hyperlinks, and comments (#3873).

use std::collections::BTreeMap;

use serde::Serialize;

use crate::xlsx::types::{XlsxCellBorders, XlsxUnderline};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct XlsxDxfNumFmt {
    pub id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxDxfStyle {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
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
    pub font_vert_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub borders: Option<XlsxCellBorders>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub num_fmt: Option<XlsxDxfNumFmt>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxTableStyle {
    pub elements: BTreeMap<String, XlsxDxfStyle>,
    pub stripe_sizes: BTreeMap<String, u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxTableStyleCatalog {
    pub custom: BTreeMap<String, XlsxTableStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_pivot_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub normal_color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCfThreshold {
    #[serde(rename = "type")]
    pub kind: String,
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gte: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCfExtendedBar {
    pub gradient: bool,
    pub direction: String,
    pub axis_position: String,
    pub axis_color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub negative_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub negative_border_color: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCfBarDetails {
    pub min_length: f64,
    pub max_length: f64,
    pub hide_value: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extended: Option<XlsxCfExtendedBar>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCfDetails {
    pub thresholds: Vec<XlsxCfThreshold>,
    pub colors: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bar: Option<XlsxCfBarDetails>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxConditionalRule {
    pub sqref: String,
    #[serde(rename = "type")]
    pub rule_type: String,
    pub colors: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub formulas: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dxf_id: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop_if_true: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<XlsxCfDetails>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxComment {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCellRef {
    pub row: u32,
    pub col: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxPrintArea {
    pub start_row: u32,
    pub start_col: u32,
    pub end_row: u32,
    pub end_col: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFrozenPane {
    pub rows: u32,
    pub columns: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxHeaderFooterPair {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footer: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxHeaderFooter {
    pub odd: XlsxHeaderFooterPair,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub even: Option<XlsxHeaderFooterPair>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first: Option<XlsxHeaderFooterPair>,
    pub header_margin: f64,
    pub footer_margin: f64,
    pub scale_with_doc: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align_with_margins: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub theme_slots: Option<Vec<String>>,
}
