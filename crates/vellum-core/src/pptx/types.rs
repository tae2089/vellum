//! Serde-serializable PPTX presentation model matching `PptxParsedPresentation` (#3883).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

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
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxGradientStop {
    pub pos: f64,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxGradientFill {
    pub angle_deg: f64,
    pub stops: Vec<PptxGradientStop>,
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

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxCustomPath {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub w: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub h: Option<f64>,
    pub commands: Vec<PptxPathCommand>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxCustomGeom {
    pub paths: Vec<PptxCustomPath>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxTabStop {
    pub pos_pt: f64,
    pub align: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxBoxInsets {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxBodyText {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warp_preset: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxRun {
    pub text: String,
    pub font_size: f64,
    pub bold: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strike: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub baseline: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub east_asia_font: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cs_font: Option<String>,
    pub color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hyperlink: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dest_slide_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dest_slide_index: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxParagraph {
    pub text: String,
    pub font_size: f64,
    pub bold: bool,
    pub color: String,
    pub align: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runs: Option<Vec<PptxRun>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bullet_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bullet_font_size: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bullet_image_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub margin_left: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_spacing_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_spacing_pts: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_before: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_after: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_stops: Option<Vec<PptxTabStop>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rtl: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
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
    pub dash_style: Option<String>,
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
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxConnector {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub connector_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_end: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tail_end: Option<String>,
}

use crate::pptx::embedded_media::PptxEmbeddedMedia;
use crate::pptx::media::{PptxChartRef, PptxComment, PptxImage};
use crate::pptx::tables::PptxTable;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", content = "item", rename_all = "camelCase")]
pub enum PptxSlideElement {
    TextBox(Box<PptxTextBox>),
    Connector(PptxConnector),
    Image(PptxImage),
    Table(Box<PptxTable>),
    Chart(PptxChartRef),
}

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
