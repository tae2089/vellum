//! Typed DXF streaming AST entities, errors, and limits.

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const MAX_DXF_ENTITIES: usize = 200_000;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum DxfStreamError {
    #[error("DXF entity count exceeds limit ({0})")]
    EntityLimitExceeded(usize),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DxfPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DxfStreamEntity {
    Line {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
    },
    Circle {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        cx: f64,
        cy: f64,
        r: f64,
    },
    Arc {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        cx: f64,
        cy: f64,
        r: f64,
        start_deg: f64,
        end_deg: f64,
    },
    Ellipse {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        cx: f64,
        cy: f64,
        major_x: f64,
        major_y: f64,
        ratio: f64,
        start_param: f64,
        end_param: f64,
    },
    #[serde(rename = "lwpolyline")]
    LwPolyline {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        points: Vec<DxfPoint>,
        closed: bool,
    },
    Hatch {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        loops: Vec<Vec<DxfPoint>>,
        solid: bool,
    },
    Text {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        x: f64,
        y: f64,
        height: f64,
        text: String,
    },
}

impl DxfStreamEntity {
    #[must_use]
    pub fn layer(&self) -> &str {
        match self {
            Self::Line { layer, .. }
            | Self::Circle { layer, .. }
            | Self::Arc { layer, .. }
            | Self::Ellipse { layer, .. }
            | Self::LwPolyline { layer, .. }
            | Self::Hatch { layer, .. }
            | Self::Text { layer, .. } => layer,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DxfStreamDocument {
    pub entities: Vec<DxfStreamEntity>,
    pub layers: Vec<String>,
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}
