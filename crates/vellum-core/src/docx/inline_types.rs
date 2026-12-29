//! Serde-serializable DOCX inline border, ruby, image, and chart types (#3890).

use serde::Serialize;

use crate::docx::shapes::DocxAnchor;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxBorderEdge {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    pub color: String,
    pub size_pt: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_pt: Option<f64>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub between: Option<DocxBorderEdge>,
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
pub struct DocxPictureBorder {
    pub color: String,
    pub width: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DocxPictureCrop {
    pub l: f64,
    pub t: f64,
    pub r: f64,
    pub b: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxPictureStyle {
    pub gray: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rot: Option<f64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub flip_h: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub flip_v: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crop: Option<DocxPictureCrop>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border: Option<DocxPictureBorder>,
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
    pub anchor: Option<DocxAnchor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picture_style: Option<DocxPictureStyle>,
    #[serde(skip)]
    pub keep_inline: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxChartRef {
    pub kind: &'static str,
    pub width_pt: f64,
    pub height_pt: f64,
    pub chart_xml: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chart_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<DocxAnchor>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
#[allow(clippy::large_enum_variant)]
pub enum DocxInlineMedia {
    Image(DocxImageBlock),
    Shape(Box<crate::docx::shapes::DocxShapeBlock>),
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxHeaderFooterBlocks {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<Vec<crate::docx::types::DocxBlock>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first: Option<Vec<crate::docx::types::DocxBlock>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub even: Option<Vec<crate::docx::types::DocxBlock>>,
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
    pub different_first_page: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub different_odd_even: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub watermark: Option<crate::docx::run_effects::DocxWatermark>,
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
