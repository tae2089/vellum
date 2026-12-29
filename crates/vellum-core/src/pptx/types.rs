//! Serde-serializable PPTX presentation model matching `PptxParsedPresentation` (#3883).

use serde::{Deserialize, Serialize};

pub use crate::pptx::paint_types::{
    PptxAdjustments, PptxDashStyle, PptxEdgeEffects, PptxGlow, PptxGradientFrame, PptxGradientPath,
    PptxLineEndSize, PptxPictureBrush, PptxShadow, PptxShapeLink, PptxSides,
    PptxSlideBackgroundFill, PptxStrokeGeometry,
};
pub use crate::pptx::slide_types::PptxPictureTile;
pub use crate::pptx::slide_types::{PptxPresentationModel, PptxSlide};
pub use crate::pptx::text_types::{
    PptxBodyText, PptxBoxInsets, PptxParagraph, PptxRun, PptxTabStop,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PptxParseError {
    pub code: &'static str,
    pub message: String,
}

impl PptxParseError {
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
pub struct PptxParseOptions {
    pub max_shapes: Option<usize>,
    #[serde(default)]
    pub defer_media: bool,
    #[serde(default)]
    pub media_sizes: std::collections::HashMap<String, u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxGradientStop {
    pub pos: f64,
    pub color: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxGradientFill {
    pub angle_deg: f64,
    pub stops: Vec<PptxGradientStop>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame: Option<PptxGradientFrame>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rot_with_shape: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tile_rect: Option<PptxSides>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<PptxGradientPath>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxPatternFill {
    pub preset: String,
    pub fg_color: String,
    pub bg_color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "cmd", rename_all = "camelCase")]
pub enum PptxPathCommand {
    MoveTo {
        x: f64,
        y: f64,
    },
    LnTo {
        x: f64,
        y: f64,
    },
    CubicBezTo {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
        x: f64,
        y: f64,
    },
    QuadBezTo {
        x1: f64,
        y1: f64,
        x: f64,
        y: f64,
    },
    #[serde(rename_all = "camelCase")]
    ArcTo {
        w_r: f64,
        h_r: f64,
        st_ang: f64,
        sw_ang: f64,
    },
    Close,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxCustomPath {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub w: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub h: Option<f64>,
    pub commands: Vec<PptxPathCommand>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxCustomGeom {
    pub paths: Vec<PptxCustomPath>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxTextBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub paragraphs: Vec<PptxParagraph>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_gradient: Option<PptxGradientFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_pattern: Option<PptxPatternFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_image_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dash_style: Option<PptxDashStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rot: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shape_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_geom: Option<PptxCustomGeom>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub insets: Option<PptxBoxInsets>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vert: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub num_col: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_wrap: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_scale: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_text: Option<PptxBodyText>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_title: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_image_tone: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill_image_tile: Option<PptxPictureTile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_gradient: Option<PptxGradientFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub double_stroke: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_geometry: Option<PptxStrokeGeometry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip_h: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip_v: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adjustments: Option<PptxAdjustments>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shadow: Option<PptxShadow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edge_effects: Option<PptxEdgeEffects>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_slide_background: Option<PptxSlideBackgroundFill>,
    #[serde(flatten)]
    pub link: PptxShapeLink,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxConnector {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connector_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_end: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tail_end: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dash_style: Option<PptxDashStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_gradient: Option<PptxGradientFill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rot: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip_h: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flip_v: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adjustments: Option<PptxAdjustments>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_end_size: Option<PptxLineEndSize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tail_end_size: Option<PptxLineEndSize>,
}

use crate::pptx::media::{PptxChartRef, PptxImage};
use crate::pptx::tables::PptxTable;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", content = "item", rename_all = "camelCase")]
pub enum PptxSlideElement {
    TextBox(Box<PptxTextBox>),
    Connector(Box<PptxConnector>),
    Image(Box<PptxImage>),
    Table(Box<PptxTable>),
    Chart(PptxChartRef),
}
