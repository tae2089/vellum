//! DXF `HATCH` boundary loop & even-odd scanline fill parser matching `dxf-hatch.ts`.

use std::f64::consts::PI;

use crate::dxf_stream::{DxfPoint, DxfStreamEntity};

#[derive(Default)]
pub(crate) struct HatchBuilder {
    pub layer: String,
    pub color_index: Option<i32>,
    loops: Vec<Vec<DxfPoint>>,
    current: Vec<DxfPoint>,
    expected_verts: Option<usize>,
    edge_mode: bool,
    edge_type: i32,
    px: Option<f64>,
    py: Option<f64>,
    arc_radius: Option<f64>,
    arc_start_deg: f64,
    arc_end_deg: f64,
    angle_deg: f64,
    scale: f64,
    in_seed: bool,
}

impl HatchBuilder {
    pub fn reset(&mut self) {
        self.layer.clear();
        self.layer.push('0');
        self.color_index = None;
        self.loops.clear();
        self.current.clear();
        self.expected_verts = None;
        self.edge_mode = false;
        self.edge_type = 0;
        self.px = None;
        self.py = None;
        self.arc_radius = None;
        self.arc_start_deg = 0.0;
        self.arc_end_deg = 360.0;
        self.angle_deg = 45.0;
        self.scale = 1.0;
        self.in_seed = false;
    }

    fn flush_arc_edge(&mut self) {
        let (Some(cx), Some(cy), Some(r)) = (self.px, self.py, self.arc_radius) else {
            return;
        };
        if r <= 0.0 {
            return;
        }
        let mut sweep = self.arc_end_deg - self.arc_start_deg;
        if sweep <= 0.0 {
            sweep += 360.0;
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let steps = (sweep / 15.0).round().clamp(12.0, 48.0) as usize;
        for i in 0..=steps {
            #[allow(clippy::cast_precision_loss)]
            let deg = self.arc_start_deg + sweep * (i as f64) / (steps as f64);
            let (sin, cos) = (deg * PI / 180.0).sin_cos();
            self.current.push(DxfPoint {
                x: cx + cos * r,
                y: cy + sin * r,
            });
        }
        self.px = None;
        self.py = None;
        self.arc_radius = None;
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
        self.px = None;
        self.py = None;
        self.arc_radius = None;
    }

    pub fn apply_pair(&mut self, code: i32, val: &str) {
        if code == 8 {
            self.layer.clear();
            self.layer.push_str(if val.is_empty() { "0" } else { val });
            return;
        }
        if code == 62 {
            self.color_index = val.parse::<i32>().ok();
            return;
        }
        let Ok(v) = val.parse::<f64>() else { return };
        match code {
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
            72 if self.edge_mode => {
                if self.edge_type == 2 {
                    self.flush_arc_edge();
                }
                #[allow(clippy::cast_possible_truncation)]
                let et = v as i32;
                self.edge_type = et;
            }
            40 if self.edge_type == 2 => self.arc_radius = Some(v),
            50 if self.edge_type == 2 => self.arc_start_deg = v,
            51 if self.edge_type == 2 => {
                self.arc_end_deg = v;
                self.flush_arc_edge();
            }
            10 if !self.in_seed => self.px = Some(v),
            20 if !self.in_seed => {
                if let Some(x) = self.px {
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
            _ => {}
        }
    }

    pub fn flush(&mut self) -> Vec<DxfStreamEntity> {
        self.flush_loop();
        let layer = std::mem::take(&mut self.layer);
        let color_index = self.color_index;
        let loops = std::mem::take(&mut self.loops);
        let mut out: Vec<DxfStreamEntity> = loops
            .iter()
            .map(|pts| DxfStreamEntity::LwPolyline {
                layer: layer.clone(),
                color_index,
                points: pts.clone(),
                closed: true,
            })
            .collect();
        let fill = build_hatch_fill_lines(
            &loops,
            self.angle_deg,
            (self.scale * 6.0).max(4.0),
            &layer,
            color_index,
        );
        out.extend(fill);
        out
    }
}

fn scanline_intersections_x(rot: &[DxfPoint], y: f64) -> Vec<f64> {
    let mut xs = Vec::new();
    for i in 0..rot.len() {
        let a = &rot[i];
        let b = &rot[(i + 1) % rot.len()];
        if (a.y - b.y).abs() < f64::EPSILON {
            continue;
        }
        if (a.y <= y && b.y > y) || (b.y <= y && a.y > y) {
            xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
        }
    }
    xs
}

fn build_hatch_fill_lines(
    loops: &[Vec<DxfPoint>],
    angle_deg: f64,
    spacing: f64,
    layer: &str,
    color_index: Option<i32>,
) -> Vec<DxfStreamEntity> {
    let valid: Vec<&Vec<DxfPoint>> = loops.iter().filter(|l| l.len() >= 3).collect();
    if valid.is_empty() {
        return Vec::new();
    }
    let rad = -angle_deg * PI / 180.0;
    let (s, c) = rad.sin_cos();
    let (is, ic) = (-rad).sin_cos();
    let rot_loops: Vec<Vec<DxfPoint>> = valid
        .iter()
        .map(|l| {
            l.iter()
                .map(|p| DxfPoint {
                    x: p.x * c - p.y * s,
                    y: p.x * s + p.y * c,
                })
                .collect()
        })
        .collect();
    let (mut min_x, mut max_x) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY);
    for l in &rot_loops {
        for p in l {
            min_x = min_x.min(p.x);
            max_x = max_x.max(p.x);
            min_y = min_y.min(p.y);
            max_y = max_y.max(p.y);
        }
    }
    let step = spacing.max((max_x - min_x).max(max_y - min_y).max(1.0) / 24.0);
    let mut out = Vec::new();
    let mut y = min_y + step * 0.5;
    while y < max_y && out.len() < 64 {
        let mut xs = Vec::new();
        for l in &rot_loops {
            xs.extend(scanline_intersections_x(l, y));
        }
        xs.sort_by(f64::total_cmp);
        let mut k = 0;
        while k + 1 < xs.len() {
            let (x1, x2) = (xs[k], xs[k + 1]);
            out.push(DxfStreamEntity::Line {
                layer: layer.to_string(),
                color_index,
                x1: x1 * ic - y * is,
                y1: x1 * is + y * ic,
                x2: x2 * ic - y * is,
                y2: x2 * is + y * ic,
            });
            k += 2;
        }
        y += step;
    }
    out
}
