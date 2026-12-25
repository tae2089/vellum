//! Single-pass streaming DXF entity parser (`LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, `TEXT`).

use std::collections::BTreeSet;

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
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DxfStreamEntity {
    Line {
        layer: String,
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
    },
    Circle {
        layer: String,
        cx: f64,
        cy: f64,
        r: f64,
    },
    Arc {
        layer: String,
        cx: f64,
        cy: f64,
        r: f64,
        start_deg: f64,
        end_deg: f64,
    },
    LwPolyline {
        layer: String,
        points: Vec<DxfPoint>,
        closed: bool,
    },
    Text {
        layer: String,
        x: f64,
        y: f64,
        height: f64,
        text: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DxfStreamDocument {
    pub entities: Vec<DxfStreamEntity>,
    pub layers: Vec<String>,
    pub truncated: bool,
}

#[derive(Default)]
struct EntityBuilder {
    kind: String,
    layer: String,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    r: f64,
    start_deg: f64,
    end_deg: f64,
    height: f64,
    text: String,
    closed: bool,
    points: Vec<DxfPoint>,
    pending_x: Option<f64>,
}

impl EntityBuilder {
    fn reset(&mut self, kind: &str) {
        self.kind.clear();
        self.kind.push_str(kind);
        self.layer.clear();
        self.layer.push('0');
        self.x1 = 0.0;
        self.y1 = 0.0;
        self.x2 = 0.0;
        self.y2 = 0.0;
        self.r = 0.0;
        self.start_deg = 0.0;
        self.end_deg = 360.0;
        self.height = 10.0;
        self.text.clear();
        self.closed = false;
        self.points.clear();
        self.pending_x = None;
    }

    fn apply_pair(&mut self, code: i32, val: &str) {
        match code {
            8 => {
                self.layer.clear();
                self.layer.push_str(if val.is_empty() { "0" } else { val });
            }
            10 => {
                if let Ok(v) = val.parse::<f64>() {
                    if self.kind == "LWPOLYLINE" {
                        self.pending_x = Some(v);
                    } else {
                        self.x1 = v;
                    }
                }
            }
            20 => {
                if let Ok(v) = val.parse::<f64>() {
                    if self.kind == "LWPOLYLINE" {
                        if let Some(x) = self.pending_x.take() {
                            self.points.push(DxfPoint { x, y: v });
                        }
                    } else {
                        self.y1 = v;
                    }
                }
            }
            11 => {
                if let Ok(v) = val.parse::<f64>() {
                    self.x2 = v;
                }
            }
            21 => {
                if let Ok(v) = val.parse::<f64>() {
                    self.y2 = v;
                }
            }
            40 => {
                if let Ok(v) = val.parse::<f64>() {
                    if self.kind == "TEXT" || self.kind == "MTEXT" {
                        self.height = v;
                    } else {
                        self.r = v;
                    }
                }
            }
            50 => {
                if let Ok(v) = val.parse::<f64>() {
                    self.start_deg = v;
                }
            }
            51 => {
                if let Ok(v) = val.parse::<f64>() {
                    self.end_deg = v;
                }
            }
            70 => {
                if let Ok(flags) = val.parse::<u32>() {
                    self.closed = (flags & 1) != 0;
                }
            }
            1 => {
                self.text.push_str(val);
            }
            _ => {}
        }
    }

    fn flush(&mut self) -> Option<DxfStreamEntity> {
        let layer = std::mem::take(&mut self.layer);
        let entity = match self.kind.as_str() {
            "LINE" => Some(DxfStreamEntity::Line {
                layer,
                x1: self.x1,
                y1: self.y1,
                x2: self.x2,
                y2: self.y2,
            }),
            "CIRCLE" => Some(DxfStreamEntity::Circle {
                layer,
                cx: self.x1,
                cy: self.y1,
                r: self.r,
            }),
            "ARC" => Some(DxfStreamEntity::Arc {
                layer,
                cx: self.x1,
                cy: self.y1,
                r: self.r,
                start_deg: self.start_deg,
                end_deg: self.end_deg,
            }),
            "LWPOLYLINE" if !self.points.is_empty() => Some(DxfStreamEntity::LwPolyline {
                layer,
                points: std::mem::take(&mut self.points),
                closed: self.closed,
            }),
            "TEXT" | "MTEXT" if !self.text.is_empty() => Some(DxfStreamEntity::Text {
                layer,
                x: self.x1,
                y: self.y1,
                height: self.height,
                text: std::mem::take(&mut self.text),
            }),
            _ => None,
        };
        self.kind.clear();
        entity
    }
}

/// Streams DXF ASCII group-code pairs into typed CAD entities and sorted layer names.
pub fn parse_dxf_stream(input: &str) -> Result<DxfStreamDocument, DxfStreamError> {
    let mut lines = input.lines();
    let mut entities = Vec::new();
    let mut layer_set = BTreeSet::new();
    let mut truncated = false;
    let mut in_entities = !input.contains("ENTITIES");
    let mut builder = EntityBuilder::default();

    while let Some(code_line) = lines.next() {
        let Some(val_line) = lines.next() else {
            break;
        };
        let Ok(code) = code_line.trim().parse::<i32>() else {
            continue;
        };
        let val = val_line.trim();
        if code == 2 && val == "ENTITIES" {
            in_entities = true;
            continue;
        }
        if !in_entities {
            continue;
        }
        if code == 0 {
            if let Some(entity) = builder.flush() {
                if entities.len() >= MAX_DXF_ENTITIES {
                    truncated = true;
                    break;
                }
                let layer = match &entity {
                    DxfStreamEntity::Line { layer, .. }
                    | DxfStreamEntity::Circle { layer, .. }
                    | DxfStreamEntity::Arc { layer, .. }
                    | DxfStreamEntity::LwPolyline { layer, .. }
                    | DxfStreamEntity::Text { layer, .. } => layer.clone(),
                };
                layer_set.insert(layer);
                entities.push(entity);
            }
            if val == "ENDSEC" || val == "EOF" {
                break;
            }
            builder.reset(val);
        } else if !builder.kind.is_empty() {
            builder.apply_pair(code, val);
        }
    }
    if let Some(entity) = builder.flush()
        && entities.len() < MAX_DXF_ENTITIES
    {
        let layer = match &entity {
            DxfStreamEntity::Line { layer, .. }
            | DxfStreamEntity::Circle { layer, .. }
            | DxfStreamEntity::Arc { layer, .. }
            | DxfStreamEntity::LwPolyline { layer, .. }
            | DxfStreamEntity::Text { layer, .. } => layer.clone(),
        };
        layer_set.insert(layer);
        entities.push(entity);
    }

    Ok(DxfStreamDocument {
        entities,
        layers: layer_set.into_iter().collect(),
        truncated,
    })
}
