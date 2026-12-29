//! Slides and the presentation model of the PPTX parser (#3883).

use std::collections::BTreeMap;

use serde::Serialize;

use crate::pptx::embedded_media::PptxEmbeddedMedia;
use crate::pptx::media::{PptxChartRef, PptxComment, PptxImage};
use crate::pptx::table_types::PptxTable;
use crate::pptx::types::{PptxConnector, PptxGradientFill, PptxSlideElement, PptxTextBox};

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxSlide {
    pub slide_index: usize,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_gradient: Option<PptxGradientFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_image_path: Option<String>,
    pub text_boxes: Vec<PptxTextBox>,
    pub images: Vec<PptxImage>,
    pub tables: Vec<PptxTable>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connectors: Option<Vec<PptxConnector>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elements: Option<Vec<PptxSlideElement>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub charts: Option<Vec<PptxChartRef>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comments: Option<Vec<PptxComment>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub embedded_media: Option<Vec<PptxEmbeddedMedia>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_unsupported_media: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxPresentationModel {
    pub title: String,
    pub slide_width_pt: f64,
    pub slide_height_pt: f64,
    pub slides: Vec<PptxSlide>,
    #[serde(skip)]
    pub media: BTreeMap<String, Vec<u8>>,
    pub parser_path: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warnings: Option<Vec<String>>,
}
