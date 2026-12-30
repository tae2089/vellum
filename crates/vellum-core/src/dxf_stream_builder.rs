//! Streaming DXF entity builder extracted from `dxf_stream.rs` to keep modules concise.

use std::f64::consts::PI;

use crate::dxf_hatch::HatchBuilder;
use crate::dxf_polyline::PolylineBuilder;
use crate::dxf_spline::SplineBuilder;
use crate::dxf_types::{DxfInsertRef, DxfPoint, DxfStreamEntity, RawDxfItem, parse_true_color};

const MAX_DXF_TEXT_BYTES: usize = 8_192 * 4;

#[derive(Default)]
pub(crate) struct EntityBuilder {
    pub kind: String,
    layer: String,
    color_index: Option<i32>,
    true_color: Option<u32>,
    name: String,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    r: f64,
    sx: f64,
    sy: f64,
    has_sx: bool,
    has_sy: bool,
    col_count: usize,
    row_count: usize,
    col_spacing: f64,
    row_spacing: f64,
    start_deg: f64,
    end_deg: f64,
    height: f64,
    text: String,
    text_truncated_count: usize,
    closed: bool,
    points: Vec<DxfPoint>,
    bulges: Vec<f64>,
    pending_x: Option<f64>,
    spline: SplineBuilder,
    hatch: HatchBuilder,
    pub polyline: PolylineBuilder,
}

impl EntityBuilder {
    pub fn reset(&mut self, kind: &str) {
        self.kind.clear();
        self.kind.push_str(kind);
        self.layer.clear();
        self.layer.push('0');
        self.color_index = None;
        self.true_color = None;
        self.name.clear();
        self.x1 = 0.0;
        self.y1 = 0.0;
        self.x2 = 0.0;
        self.y2 = 0.0;
        self.r = 0.0;
        self.sx = 1.0;
        self.sy = 1.0;
        self.has_sx = false;
        self.has_sy = false;
        self.col_count = 1;
        self.row_count = 1;
        self.col_spacing = 0.0;
        self.row_spacing = 0.0;
        self.start_deg = 0.0;
        self.end_deg = 360.0;
        self.height = 10.0;
        self.text.clear();
        self.text_truncated_count = 0;
        self.closed = false;
        self.points.clear();
        self.bulges.clear();
        self.pending_x = None;
        if kind == "SPLINE" {
            self.spline.reset();
        } else if kind == "HATCH" {
            self.hatch.reset();
        } else if kind == "POLYLINE" {
            self.polyline.start();
        }
    }

    pub fn apply_pair(&mut self, code: i32, val: &str) {
        if self.kind == "SPLINE" {
            self.spline.apply_pair(code, val);
            return;
        }
        if self.kind == "HATCH" {
            self.hatch.apply_pair(code, val);
            return;
        }
        if self.kind == "POLYLINE" {
            self.polyline.apply_pair(code, val);
            return;
        }
        match code {
            1 | 3 => self.push_text_chunk(val),
            2 => self.name = val.to_string(),
            8 => {
                self.layer.clear();
                self.layer.push_str(if val.is_empty() { "0" } else { val });
            }
            62 => self.color_index = val.parse::<i32>().ok(),
            420 => {
                if let Some(tc) = parse_true_color(val) {
                    self.true_color = Some(tc);
                }
            }
            10 => self.apply_x1(val),
            20 => self.apply_y1(val),
            11 => self.x2 = val.parse().unwrap_or(self.x2),
            21 => self.y2 = val.parse().unwrap_or(self.y2),
            40 => {
                if let Ok(v) = val.parse::<f64>() {
                    if self.kind == "TEXT" || self.kind == "MTEXT" {
                        self.height = v;
                    } else {
                        self.r = v;
                    }
                }
            }
            41 => {
                if let Ok(v) = val.parse::<f64>() {
                    self.sx = v;
                    self.has_sx = true;
                }
            }
            42 => {
                if let Ok(v) = val.parse::<f64>()
                    && v.is_finite()
                {
                    if self.kind == "LWPOLYLINE" {
                        if let Some(last) = self.bulges.last_mut() {
                            *last = v;
                        }
                    } else {
                        self.sy = v;
                        self.has_sy = true;
                    }
                }
            }
            44 => self.col_spacing = val.parse().unwrap_or(self.col_spacing),
            45 => self.row_spacing = val.parse().unwrap_or(self.row_spacing),
            50 => self.start_deg = val.parse().unwrap_or(self.start_deg),
            51 => self.end_deg = val.parse().unwrap_or(self.end_deg),
            70 => {
                if let Ok(flags) = val.parse::<usize>() {
                    if self.kind == "INSERT" {
                        self.col_count = flags.max(1);
                    } else {
                        self.closed = (flags & 1) != 0;
                    }
                }
            }
            71 if self.kind == "INSERT" => {
                self.row_count = val.parse::<usize>().unwrap_or(1).max(1);
            }
            _ => {}
        }
    }

    fn push_text_chunk(&mut self, val: &str) {
        let rem = MAX_DXF_TEXT_BYTES.saturating_sub(self.text.len());
        if rem == 0 {
            self.text_truncated_count += 1;
        } else if val.len() > rem {
            let end = val.floor_char_boundary(rem);
            self.text.push_str(&val[..end]);
            self.text_truncated_count += 1;
        } else {
            self.text.push_str(val);
        }
    }

    fn apply_x1(&mut self, val: &str) {
        if let Ok(v) = val.parse::<f64>() {
            if self.kind == "LWPOLYLINE" {
                self.pending_x = Some(v);
            } else {
                self.x1 = v;
            }
        }
    }

    fn apply_y1(&mut self, val: &str) {
        if let Ok(v) = val.parse::<f64>() {
            if self.kind == "LWPOLYLINE" {
                if let Some(x) = self.pending_x.take() {
                    self.points.push(DxfPoint { x, y: v });
                    self.bulges.push(0.0);
                }
            } else {
                self.y1 = v;
            }
        }
    }

    fn take_insert_ref(&mut self, layer: String) -> DxfInsertRef {
        DxfInsertRef {
            block_name: std::mem::take(&mut self.name),
            layer,
            x: self.x1,
            y: self.y1,
            scale_x: if self.has_sx { self.sx } else { 1.0 },
            scale_y: if self.has_sy { self.sy } else { 1.0 },
            rotation_deg: self.start_deg,
            col_count: self.col_count,
            row_count: self.row_count,
            col_spacing: self.col_spacing,
            row_spacing: self.row_spacing,
        }
    }

    pub fn flush(&mut self, warnings: &mut Vec<String>) -> Vec<RawDxfItem> {
        let kind = std::mem::take(&mut self.kind);
        let layer = std::mem::take(&mut self.layer);
        let color_index = self.color_index;
        let true_color = self.true_color;
        let entity = match kind.as_str() {
            "POLYLINE" => {
                return self
                    .polyline
                    .flush(warnings)
                    .into_iter()
                    .map(RawDxfItem::Entity)
                    .collect();
            }
            "SPLINE" => {
                return self
                    .spline
                    .flush(warnings)
                    .into_iter()
                    .map(RawDxfItem::Entity)
                    .collect();
            }
            "HATCH" => {
                let (items, hatch_warnings) = self.hatch.flush();
                warnings.extend(hatch_warnings);
                return items.into_iter().map(RawDxfItem::Entity).collect();
            }
            "LINE" => DxfStreamEntity::Line {
                layer,
                color_index,
                true_color,
                x1: self.x1,
                y1: self.y1,
                x2: self.x2,
                y2: self.y2,
            },
            "CIRCLE" => DxfStreamEntity::Circle {
                layer,
                color_index,
                true_color,
                cx: self.x1,
                cy: self.y1,
                r: self.r,
            },
            "ARC" => DxfStreamEntity::Arc {
                layer,
                color_index,
                true_color,
                cx: self.x1,
                cy: self.y1,
                r: self.r,
                start_deg: self.start_deg,
                end_deg: self.end_deg,
            },
            "ELLIPSE" if self.x2.hypot(self.y2) > 0.0 => DxfStreamEntity::Ellipse {
                layer,
                color_index,
                true_color,
                cx: self.x1,
                cy: self.y1,
                major_x: self.x2,
                major_y: self.y2,
                ratio: if self.r > 0.0 { self.r } else { 1.0 },
                start_param: if self.has_sx { self.sx } else { 0.0 },
                end_param: if self.has_sy { self.sy } else { PI * 2.0 },
            },
            "LWPOLYLINE" if !self.points.is_empty() => DxfStreamEntity::LwPolyline {
                layer,
                color_index,
                true_color,
                points: tessellate_bulges(&self.points, &self.bulges, self.closed),
                closed: self.closed,
            },
            "TEXT" | "MTEXT" if !self.text.is_empty() => {
                if self.text_truncated_count > 0 {
                    warnings.push(format!(
                        "DXF {kind} text exceeded maximum length and was truncated."
                    ));
                }
                DxfStreamEntity::Text {
                    layer,
                    color_index,
                    true_color,
                    x: self.x1,
                    y: self.y1,
                    height: self.height,
                    text: std::mem::take(&mut self.text),
                }
            }
            "INSERT" if !self.name.is_empty() => {
                return vec![RawDxfItem::Insert(self.take_insert_ref(layer))];
            }
            _ => return Vec::new(),
        };
        vec![RawDxfItem::Entity(entity)]
    }
}

fn tessellate_bulges(points: &[DxfPoint], bulges: &[f64], closed: bool) -> Vec<DxfPoint> {
    if !bulges.iter().any(|b| b.abs() > 1e-6) || points.len() < 2 {
        return points.to_vec();
    }
    let segs = if closed {
        points.len()
    } else {
        points.len() - 1
    };
    let mut out = Vec::with_capacity(points.len());
    for i in 0..segs {
        let a = &points[i];
        let b = &points[(i + 1) % points.len()];
        out.push(a.clone());
        let bulge = bulges.get(i).copied().unwrap_or(0.0);
        if bulge.abs() <= 1e-6 {
            continue;
        }
        let chord = (b.x - a.x).hypot(b.y - a.y);
        if chord <= 1e-9 {
            continue;
        }
        let theta = 4.0 * bulge.atan();
        let radius = chord / (2.0 * (theta * 0.5).sin().abs().max(1e-9));
        let mid_x = f64::midpoint(a.x, b.x);
        let mid_y = f64::midpoint(a.y, b.y);
        let d = radius * (theta * 0.5).cos();
        let dir = if bulge >= 0.0 { 1.0 } else { -1.0 };
        let (nx, ny) = (-(b.y - a.y) / chord, (b.x - a.x) / chord);
        let (cx, cy) = (mid_x + nx * d * dir, mid_y + ny * d * dir);
        let start_ang = (a.y - cy).atan2(a.x - cx);
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let steps = (theta.abs() / (PI / 12.0)).ceil().clamp(4.0, 24.0) as usize;
        for s in 1..steps {
            #[allow(clippy::cast_precision_loss)]
            let ang = start_ang + theta * (s as f64) / (steps as f64);
            let (sin_v, cos_v) = ang.sin_cos();
            out.push(DxfPoint {
                x: cx + cos_v * radius,
                y: cy + sin_v * radius,
            });
        }
    }
    if !closed && let Some(last) = points.last() {
        out.push(last.clone());
    }
    out
}
