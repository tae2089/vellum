//! DXF `HATCH` boundary loop, CW/CCW arc, SOLID fill, and bounded even-odd scanline parser
//! matching `packages/core/src/adapters/dxf-hatch.ts`.

use std::f64::consts::PI;

use crate::dxf_hatch_fill::{
    HATCH_COORD_LIMIT_WARNING, build_hatch_fill_lines, has_valid_hatch_coords, is_valid_arc_params,
    push_warning_once,
};
use crate::dxf_stream::{DxfPoint, DxfStreamEntity};
use crate::dxf_types::parse_true_color;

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
        self.arc_radius = None;
        self.arc_start_deg = 0.0;
        self.arc_end_deg = None;
        self.arc_ccw = true;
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
        let mut sweep = end_deg - start_deg;
        if sweep <= 0.0 {
            sweep += 360.0;
        }
        if sweep > 360.0 {
            sweep = 360.0;
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let steps = (sweep / 15.0).round().clamp(12.0, 48.0) as usize;
        // DXF clockwise arcs (code 73=0) store negated angles and sweep clockwise (#1651).
        let start = if ccw { start_deg } else { -start_deg };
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
        if self.edge_mode && self.edge_type == 2 {
            self.flush_arc_edge();
        }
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
            if self.edge_type == 2 {
                self.flush_arc_edge();
            }
            #[allow(clippy::cast_possible_truncation)]
            let et = v as i32;
            self.edge_type = et;
            return true;
        }
        if !self.edge_mode || self.edge_type != 2 {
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
                    self.flush_arc_edge();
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
        if code == 10 {
            if self.edge_mode && self.edge_type == 2 && self.arc_end_deg.is_some() {
                self.flush_arc_edge();
            }
            self.px = Some(v);
            return;
        }
        if code == 20
            && let Some(x) = self.px
        {
            if self.edge_mode && self.edge_type == 2 {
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
            out.extend(
                build_hatch_fill_lines(
                    &fill_loops,
                    self.angle_deg,
                    (self.scale * 6.0).max(4.0),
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
