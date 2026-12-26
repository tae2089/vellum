//! DXF `SPLINE` builder (De Boor B-spline evaluation + Catmull-Rom fit-point fallback).

use crate::dxf_stream::{DxfPoint, DxfStreamEntity};

#[derive(Default)]
pub(crate) struct SplineBuilder {
    pub layer: String,
    pub color_index: Option<i32>,
    degree: usize,
    flags: u32,
    knots: Vec<f64>,
    control: Vec<DxfPoint>,
    fit: Vec<DxfPoint>,
    px: Option<f64>,
    fx: Option<f64>,
}

impl SplineBuilder {
    pub fn reset(&mut self) {
        self.layer.clear();
        self.layer.push('0');
        self.color_index = None;
        self.degree = 3;
        self.flags = 0;
        self.knots.clear();
        self.control.clear();
        self.fit.clear();
        self.px = None;
        self.fx = None;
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
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            70 => self.flags = v.max(0.0) as u32,
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            71 => self.degree = (v.trunc() as usize).clamp(1, 5),
            40 => self.knots.push(v),
            10 => self.px = Some(v),
            20 => {
                if let Some(x) = self.px.take() {
                    self.control.push(DxfPoint { x, y: v });
                }
            }
            11 => self.fx = Some(v),
            21 => {
                if let Some(x) = self.fx.take() {
                    self.fit.push(DxfPoint { x, y: v });
                }
            }
            _ => {}
        }
    }

    pub fn flush(&mut self) -> Option<DxfStreamEntity> {
        let points = tessellate_spline(self.degree, &self.knots, &self.control, &self.fit);
        if points.len() < 2 {
            return None;
        }
        Some(DxfStreamEntity::LwPolyline {
            layer: std::mem::take(&mut self.layer),
            color_index: self.color_index,
            points,
            closed: (self.flags & 1) != 0,
        })
    }
}

fn eval_de_boor(degree: usize, t: f64, control: &[DxfPoint], knots: &[f64]) -> DxfPoint {
    let n = control.len() - 1;
    let mut span = degree;
    while span < n && knots.get(span + 1).copied().unwrap_or(f64::INFINITY) <= t {
        span += 1;
    }
    let mut d: Vec<DxfPoint> = (0..=degree)
        .map(|j| control[span - degree + j].clone())
        .collect();
    for r in 1..=degree {
        for j in (r..=degree).rev() {
            let kl = knots.get(j + span - degree).copied().unwrap_or(0.0);
            let kr = knots.get(j + 1 + span - r).copied().unwrap_or(1.0);
            let denom = kr - kl;
            let alpha = if denom.abs() > 1e-9 {
                (t - kl) / denom
            } else {
                0.0
            };
            d[j] = DxfPoint {
                x: (1.0 - alpha) * d[j - 1].x + alpha * d[j].x,
                y: (1.0 - alpha) * d[j - 1].y + alpha * d[j].y,
            };
        }
    }
    d[degree].clone()
}

fn sample_catmull_rom(pts: &[DxfPoint]) -> Vec<DxfPoint> {
    if pts.len() < 3 {
        return pts.to_vec();
    }
    let segs = 8usize;
    let mut out = Vec::with_capacity((pts.len() - 1) * segs + 1);
    for i in 0..(pts.len() - 1) {
        let p0 = &pts[i.saturating_sub(1)];
        let p1 = &pts[i];
        let p2 = &pts[i + 1];
        let p3 = &pts[(i + 2).min(pts.len() - 1)];
        for s in 0..segs {
            #[allow(clippy::cast_precision_loss)]
            let t = (s as f64) / (segs as f64);
            let t2 = t * t;
            let t3 = t2 * t;
            let x = 0.5
                * (2.0 * p1.x
                    + (-p0.x + p2.x) * t
                    + (2.0 * p0.x - 5.0 * p1.x + 4.0 * p2.x - p3.x) * t2
                    + (-p0.x + 3.0 * p1.x - 3.0 * p2.x + p3.x) * t3);
            let y = 0.5
                * (2.0 * p1.y
                    + (-p0.y + p2.y) * t
                    + (2.0 * p0.y - 5.0 * p1.y + 4.0 * p2.y - p3.y) * t2
                    + (-p0.y + 3.0 * p1.y - 3.0 * p2.y + p3.y) * t3);
            out.push(DxfPoint { x, y });
        }
    }
    if let Some(last) = pts.last() {
        out.push(last.clone());
    }
    out
}

fn tessellate_spline(
    degree: usize,
    knots: &[f64],
    control: &[DxfPoint],
    fit: &[DxfPoint],
) -> Vec<DxfPoint> {
    if control.len() > degree && knots.len() > control.len() + degree {
        let t_min = knots[degree];
        let t_max = knots[control.len()];
        let steps = (control.len() * 8).max(16);
        let mut pts = Vec::with_capacity(steps + 1);
        for i in 0..=steps {
            #[allow(clippy::cast_precision_loss)]
            let t = t_min + (t_max - t_min) * (i as f64) / (steps as f64);
            let param = if i == steps { t_max - 1e-9 } else { t };
            pts.push(eval_de_boor(degree, param, control, knots));
        }
        pts
    } else if fit.len() >= 2 {
        sample_catmull_rom(fit)
    } else {
        control.to_vec()
    }
}
