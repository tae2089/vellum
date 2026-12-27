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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        true_color: Option<u32>,
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
    },
    Circle {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        true_color: Option<u32>,
        cx: f64,
        cy: f64,
        r: f64,
    },
    Arc {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        true_color: Option<u32>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        true_color: Option<u32>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        true_color: Option<u32>,
        points: Vec<DxfPoint>,
        closed: bool,
    },
    Hatch {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        true_color: Option<u32>,
        loops: Vec<Vec<DxfPoint>>,
        solid: bool,
    },
    Text {
        layer: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        color_index: Option<i32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        true_color: Option<u32>,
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

    #[must_use]
    pub fn true_color(&self) -> Option<u32> {
        match self {
            Self::Line { true_color, .. }
            | Self::Circle { true_color, .. }
            | Self::Arc { true_color, .. }
            | Self::Ellipse { true_color, .. }
            | Self::LwPolyline { true_color, .. }
            | Self::Hatch { true_color, .. }
            | Self::Text { true_color, .. } => *true_color,
        }
    }

    #[must_use]
    pub fn with_true_color(mut self, tc: Option<u32>) -> Self {
        match &mut self {
            Self::Line { true_color, .. }
            | Self::Circle { true_color, .. }
            | Self::Arc { true_color, .. }
            | Self::Ellipse { true_color, .. }
            | Self::LwPolyline { true_color, .. }
            | Self::Hatch { true_color, .. }
            | Self::Text { true_color, .. } => *true_color = tc,
        }
        self
    }
}

/// Parses a DXF group code 420 24-bit RGB integer (`0..=0xFFFFFF`).
#[must_use]
pub(crate) fn parse_true_color(val: &str) -> Option<u32> {
    let tc = val.trim().parse::<u32>().ok()?;
    (tc <= 0x00ff_ffff).then_some(tc)
}

#[derive(Debug, Clone)]
pub(crate) struct DxfInsertRef {
    pub block_name: String,
    pub layer: String,
    pub x: f64,
    pub y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub rotation_deg: f64,
    pub col_count: usize,
    pub row_count: usize,
    pub col_spacing: f64,
    pub row_spacing: f64,
}

#[derive(Debug, Clone)]
pub(crate) enum RawDxfItem {
    Entity(DxfStreamEntity),
    Insert(DxfInsertRef),
}

#[derive(Debug, Clone, Default)]
pub(crate) struct DxfBlockDef {
    pub base_x: f64,
    pub base_y: f64,
    pub items: Vec<RawDxfItem>,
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
