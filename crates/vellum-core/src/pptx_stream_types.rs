//! Shared data types and geometry transforms for streaming PPTX slide parsing.

use serde::{Deserialize, Serialize};

pub(crate) const EMU_PER_PT: f64 = 12_700.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStreamCrop {
    pub l: f64,
    pub t: f64,
    pub r: f64,
    pub b: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStreamTextBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub paragraphs: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStreamTable {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rows: Vec<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStreamImage {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub embed_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub src_rect: Option<PptxStreamCrop>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStreamConnector {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub stroke_color: String,
    pub stroke_width: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStreamSlide {
    pub slide_index: u32,
    pub text_boxes: Vec<PptxStreamTextBox>,
    pub tables: Vec<PptxStreamTable>,
    pub images: Vec<PptxStreamImage>,
    pub connectors: Vec<PptxStreamConnector>,
}

pub(crate) fn emu_to_pt(raw: Option<&str>) -> f64 {
    raw.and_then(|s| s.parse::<f64>().ok())
        .map_or(0.0, |v| v / EMU_PER_PT)
}

pub(crate) fn crop_unit(raw: Option<&str>) -> f64 {
    raw.and_then(|s| s.parse::<f64>().ok())
        .map_or(0.0, |v| (v / 100_000.0).clamp(0.0, 1.0))
}

#[derive(Default, Clone, Copy)]
pub(crate) struct GroupTransform {
    pub off_x: f64,
    pub off_y: f64,
    pub ext_w: f64,
    pub ext_h: f64,
    pub ch_off_x: f64,
    pub ch_off_y: f64,
    pub ch_ext_w: f64,
    pub ch_ext_h: f64,
}

impl GroupTransform {
    pub(crate) fn apply(self, rect: (f64, f64, f64, f64)) -> (f64, f64, f64, f64) {
        let sx = if self.ch_ext_w > 0.0 && self.ext_w > 0.0 {
            self.ext_w / self.ch_ext_w
        } else {
            1.0
        };
        let sy = if self.ch_ext_h > 0.0 && self.ext_h > 0.0 {
            self.ext_h / self.ch_ext_h
        } else {
            1.0
        };
        (
            self.off_x + (rect.0 - self.ch_off_x) * sx,
            self.off_y + (rect.1 - self.ch_off_y) * sy,
            rect.2 * sx,
            rect.3 * sy,
        )
    }
}
