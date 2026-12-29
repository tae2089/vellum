//! Paint of PPTX shapes, lines and pictures: gradients, tiles, dashes, effects (#3883).

use std::collections::BTreeMap;

use serde::Serialize;

use crate::pptx::slide_types::PptxPictureTile;
use crate::pptx::types::PptxGradientFill;

/// `adj`, `adj1`, … of a preset shape.
pub type PptxAdjustments = BTreeMap<String, f64>;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
/// Fractions of the sides.
pub struct PptxSides {
    pub l: f64,
    pub t: f64,
    pub r: f64,
    pub b: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxGradientPath {
    /// `circle` or `rect`.
    pub kind: &'static str,
    #[serde(flatten)]
    pub sides: PptxSides,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
/// The box a gradient of a group runs over.
pub struct PptxGradientFrame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rot: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip_h: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip_v: Option<bool>,
}

/// A dash preset, or dash and gap lengths relative to the line width.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum PptxDashStyle {
    Preset(String),
    Lengths(Vec<f64>),
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxShadow {
    pub color: String,
    pub offset_x: f64,
    pub offset_y: f64,
    pub blur: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxGlow {
    pub color: String,
    pub radius: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxEdgeEffects {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub glow: Option<PptxGlow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub soft_edge: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxStrokeGeometry {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub join: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub miter_limit: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inward: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxLineEndSize {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub length: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxPictureBrush {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tile: Option<PptxPictureTile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub src_rect: Option<PptxSides>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_rect: Option<PptxSides>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
/// The slide background as the fill of a shape (`useBgFill`).
pub struct PptxSlideBackgroundFill {
    pub width: f64,
    pub height: f64,
    pub color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gradient: Option<PptxGradientFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_tile: Option<PptxPictureTile>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
/// Where a click on a shape or a picture leads.
pub struct PptxShapeLink {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tooltip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dest_slide_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dest_slide_index: Option<usize>,
}
