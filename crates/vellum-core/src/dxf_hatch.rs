//! DXF `HATCH` boundary loop, CW/CCW arc, SOLID fill, and bounded even-odd scanline parser
//! matching `packages/core/src/adapters/dxf-hatch.ts`.

use std::f64::consts::PI;

use crate::dxf_hatch_fill::{
    HATCH_COORD_LIMIT_WARNING, build_hatch_fill_lines, has_valid_hatch_coords, is_valid_arc_params,
    push_warning_once,
};
use crate::dxf_stream::{DxfPoint, DxfStreamEntity};
use crate::dxf_types::parse_true_color;

// Hatches are flattened before viewport scale is known, so the error is measured
// in drawing units. Keep the existing per-edge work cap and angular detail floor.
const HATCH_ARC_CHORD_TOLERANCE: f64 = 0.5;
const MAX_HATCH_ARC_SEGMENTS: usize = 48;
const HATCH_ARC_SEGMENT_WARNING: &str =
    "DXF hatch arc segment limit (48) reached. The curve may exceed the chord tolerance.";

fn hatch_arc_steps(radius: f64, sweep: f64) -> f64 {
    // Chord sagitta is 2r sin²(θ/4). This form stays precise for large radii.
    let quarter_angle = (HATCH_ARC_CHORD_TOLERANCE / (2.0 * radius))
        .min(1.0)
        .sqrt()
        .asin();
    let by_tolerance = (sweep.to_radians() / (4.0 * quarter_angle)).ceil();
    (sweep / 15.0).round().max(12.0).max(by_tolerance)
}

#[derive(Default)]
pub(crate) struct HatchBuilder {
    pub layer: String,
    pub color_index: Option<i32>,
    pub true_color: Option<u32>,
    loops: Vec<Vec<DxfPoint>>,
    current: Vec<DxfPoint>,
    expected_verts: Option<usize>,
    edge_mode: bool,
    edge_type: i32,
    px: Option<f64>,
    py: Option<f64>,
    px2: Option<f64>,
    py2: Option<f64>,
    arc_radius: Option<f64>,
    arc_start_deg: f64,
    arc_end_deg: Option<f64>,
    arc_ccw: bool,
    angle_deg: f64,
    scale: f64,
    pattern_name: String,
    solid_flag: Option<i32>,
    warnings: Vec<String>,
    in_seed: bool,
}

impl HatchBuilder {
    pub fn reset(&mut self) {
        self.layer.clear();
        self.layer.push('0');
        self.color_index = None;
        self.true_color = None;
        self.loops.clear();
        self.current.clear();
        self.expected_verts = None;
        self.edge_mode = false;
        self.edge_type = 0;
        self.reset_arc_state();
        self.angle_deg = 45.0;
        self.scale = 1.0;
        self.pattern_name.clear();
        self.solid_flag = None;
        self.warnings.clear();
        self.in_seed = false;
    }

    fn reset_arc_state(&mut self) {
        self.px = None;
        self.py = None;
        self.px2 = None;
        self.py2 = None;
        self.arc_radius = None;
        self.arc_start_deg = 0.0;
        self.arc_end_deg = None;
        self.arc_ccw = true;
    }

    fn flush_line_edge(&mut self, include_end: bool) {
        let (x1, y1, x2, y2) = (self.px, self.py, self.px2, self.py2);
        self.reset_arc_state();
        if let (Some(x1), Some(y1), Some(x2), Some(y2)) = (x1, y1, x2, y2) {
            if self
                .current
                .last()
                .is_none_or(|p| (p.x - x1).hypot(p.y - y1) > 1e-9)
            {
                self.current.push(DxfPoint { x: x1, y: y1 });
            }
            if include_end && (x1 - x2).hypot(y1 - y2) > 1e-9 {
                self.current.push(DxfPoint { x: x2, y: y2 });
            }
        }
    }

    fn flush_ellipse_edge(&mut self) {
        let (cx, cy, mx, my, ratio) = (self.px, self.py, self.px2, self.py2, self.arc_radius);
        let (start_deg, end_deg, ccw) = (
            self.arc_start_deg,
            self.arc_end_deg.unwrap_or(360.0),
            self.arc_ccw,
        );
        self.reset_arc_state();
        let (Some(cx), Some(cy), Some(mx), Some(my)) = (cx, cy, mx, my) else {
            return;
        };
        let r = ratio.unwrap_or(1.0).clamp(1e-4, 1.0);
        let mut sweep = end_deg - start_deg;
        if sweep <= 0.0 {
            sweep += 360.0;
        }
        let sweep = sweep.min(360.0);
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let steps = (sweep / 15.0).round().clamp(12.0, 48.0) as usize;
        let dir = if ccw { 1.0 } else { -1.0 };
        let (min_x, min_y) = (-my * r, mx * r);
        for i in 0..=steps {
            #[allow(clippy::cast_precision_loss)]
            let rad = (start_deg + dir * sweep * (i as f64) / (steps as f64)) * PI / 180.0;
            let (sin, cos) = rad.sin_cos();
            self.current.push(DxfPoint {
                x: cx + mx * cos + min_x * sin,
                y: cy + my * cos + min_y * sin,
            });
        }
    }

    fn flush_active_edge(&mut self, next_edge: Option<i32>) {
        if !self.edge_mode {
            return;
        }
        match self.edge_type {
            1 => self.flush_line_edge(next_edge != Some(2)),
            2 => self.flush_arc_edge(),
            3 => self.flush_ellipse_edge(),
            _ => {}
        }
    }

    fn flush_arc_edge(&mut self) {
        let (cx, cy, r) = (self.px, self.py, self.arc_radius);
        let (start_deg, end_deg, ccw) = (
            self.arc_start_deg,
            self.arc_end_deg.unwrap_or(360.0),
            self.arc_ccw,
        );
        self.reset_arc_state();
        let (Some(cx), Some(cy), Some(r)) = (cx, cy, r) else {
            return;
        };
        if r <= 0.0 {
            return;
        }
        if !is_valid_arc_params(cx, cy, r, start_deg, end_deg) {
            push_warning_once(&mut self.warnings, HATCH_COORD_LIMIT_WARNING);
            return;
        }
        let span = end_deg - start_deg;
        let sweep = if span == 0.0 || span.abs() >= 360.0 {
            360.0
        } else {
            span.rem_euclid(360.0)
        };
        let requested_steps = hatch_arc_steps(r, sweep);
        #[allow(clippy::cast_precision_loss)]
        let cap = MAX_HATCH_ARC_SEGMENTS as f64;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let steps = requested_steps.min(cap) as usize;
        if requested_steps > cap {
            push_warning_once(&mut self.warnings, HATCH_ARC_SEGMENT_WARNING);
        }
        // DXF clockwise arcs (code 73=0) store negated angles and sweep clockwise (#1651).
        let start = (if ccw { start_deg } else { -start_deg }).rem_euclid(360.0);
        let dir = if ccw { 1.0 } else { -1.0 };
        for i in 0..=steps {
            #[allow(clippy::cast_precision_loss)]
            let deg = start + dir * sweep * (i as f64) / (steps as f64);
            let (sin, cos) = (deg * PI / 180.0).sin_cos();
            self.current.push(DxfPoint {
                x: cx + cos * r,
                y: cy + sin * r,
            });
        }
    }

    fn flush_loop(&mut self) {
        self.flush_active_edge(None);
        if self.current.len() >= 2 {
            self.loops.push(std::mem::take(&mut self.current));
        } else {
            self.current.clear();
        }
        self.expected_verts = None;
        self.edge_mode = false;
        self.edge_type = 0;
        self.reset_arc_state();
    }

    fn apply_edge_code(&mut self, code: i32, v: f64) -> bool {
        if code == 72 && self.edge_mode {
            #[allow(clippy::cast_possible_truncation)]
            let et = v as i32;
            self.flush_active_edge(Some(et));
            self.edge_type = et;
            return true;
        }
        if !self.edge_mode || !matches!(self.edge_type, 2 | 3) {
            return false;
        }
        match code {
            40 => {
                self.arc_radius = Some(v);
                true
            }
            50 => {
                self.arc_start_deg = v;
                true
            }
            51 => {
                self.arc_end_deg = Some(v);
                true
            }
            73 => {
                #[allow(clippy::cast_possible_truncation)]
                let flag = v as i32;
                self.arc_ccw = flag != 0;
                if self.arc_end_deg.is_some() {
                    self.flush_active_edge(None);
                }
                true
            }
            _ => false,
        }
    }

    fn apply_coord_code(&mut self, code: i32, v: f64) {
        if self.in_seed {
            return;
        }
        match code {
            10 => {
                if self.edge_mode && matches!(self.edge_type, 2 | 3) && self.arc_end_deg.is_some() {
                    self.flush_active_edge(None);
                }
                self.px = Some(v);
            }
            20 => {
                let Some(x) = self.px else { return };
                if self.edge_mode && matches!(self.edge_type, 1..=3) {
                    self.py = Some(v);
                } else if self
                    .expected_verts
                    .is_none_or(|cap| self.current.len() < cap)
                {
                    self.current.push(DxfPoint { x, y: v });
                    self.px = None;
                } else {
                    self.px = None;
                }
            }
            11 if self.edge_mode && matches!(self.edge_type, 1 | 3) => self.px2 = Some(v),
            21 if self.edge_mode && matches!(self.edge_type, 1 | 3) => {
                self.py2 = Some(v);
            }
            _ => {}
        }
    }

    pub fn apply_pair(&mut self, code: i32, val: &str) {
        match code {
            2 => {
                self.pattern_name = val.trim().to_ascii_uppercase();
                return;
            }
            8 => {
                self.layer.clear();
                self.layer.push_str(if val.is_empty() { "0" } else { val });
                return;
            }
            62 => {
                self.color_index = val.parse::<i32>().ok();
                return;
            }
            420 => {
                if let Some(tc) = parse_true_color(val) {
                    self.true_color = Some(tc);
                }
                return;
            }
            _ => {}
        }
        let Ok(v) = val.parse::<f64>() else { return };
        if !v.is_finite() {
            return;
        }
        match code {
            70 => {
                #[allow(clippy::cast_possible_truncation)]
                let flag = v as i32;
                self.solid_flag = Some(flag);
            }
            92 => {
                self.flush_loop();
                #[allow(clippy::cast_possible_truncation)]
                let flags = v as i32;
                self.edge_mode = (flags & 2) == 0;
                self.in_seed = false;
            }
            98 | 75 | 76 => {
                self.flush_loop();
                self.in_seed = true;
            }
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            93 => self.expected_verts = Some(v.max(0.0).floor() as usize),
            52 => self.angle_deg = v,
            41 if v > 0.0 => self.scale = v,
            _ if self.apply_edge_code(code, v) => {}
            _ => self.apply_coord_code(code, v),
        }
    }

    pub fn flush(&mut self) -> (Vec<DxfStreamEntity>, Vec<String>) {
        self.flush_loop();
        let layer = std::mem::take(&mut self.layer);
        let color_index = self.color_index;
        let true_color = self.true_color;
        let loops = std::mem::take(&mut self.loops);
        let mut warnings = std::mem::take(&mut self.warnings);
        let fill_loops: Vec<Vec<DxfPoint>> =
            loops.iter().filter(|l| l.len() >= 3).cloned().collect();
        let is_solid = match self.solid_flag {
            Some(flag) => flag == 1,
            None => self.pattern_name == "SOLID",
        };
        let mut out = Vec::new();
        if !fill_loops.is_empty() && !has_valid_hatch_coords(&fill_loops) {
            push_warning_once(&mut warnings, HATCH_COORD_LIMIT_WARNING);
        } else if is_solid && !fill_loops.is_empty() {
            out.push(DxfStreamEntity::Hatch {
                layer: layer.clone(),
                color_index,
                true_color,
                loops: fill_loops,
                solid: true,
            });
        } else if !fill_loops.is_empty() {
            let (mut min_x, mut max_x, mut min_y, mut max_y) = (
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
            );
            for l in &fill_loops {
                for p in l {
                    min_x = min_x.min(p.x);
                    max_x = max_x.max(p.x);
                    min_y = min_y.min(p.y);
                    max_y = max_y.max(p.y);
                }
            }
            let extent = (max_x - min_x).max(max_y - min_y).max(1e-6);
            let spacing = (self.scale * 6.0).min(extent * 0.5).max(extent / 256.0);
            out.extend(
                build_hatch_fill_lines(
                    &fill_loops,
                    self.angle_deg,
                    spacing,
                    &layer,
                    color_index,
                    &mut warnings,
                )
                .into_iter()
                .map(|e| e.with_true_color(true_color)),
            );
        }
        for pts in loops {
            out.push(DxfStreamEntity::LwPolyline {
                layer: layer.clone(),
                color_index,
                true_color,
                points: pts,
                closed: true,
            });
        }
        (out, warnings)
    }
}
