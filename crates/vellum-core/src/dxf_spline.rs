//! DXF `SPLINE` builder (rational NURBS De Boor evaluation + Catmull-Rom fit-point fallback).

use crate::dxf_stream::{DxfPoint, DxfStreamEntity};
use crate::dxf_types::parse_true_color;

pub(crate) const MAX_DXF_SPLINE_CONTROL_POINTS: usize = 2_048;
pub(crate) const MAX_DXF_SPLINE_KNOTS: usize = 2_056;
pub(crate) const MAX_DXF_SPLINE_FIT_POINTS: usize = 2_048;
pub(crate) const MAX_DXF_SPLINE_SAMPLES: usize = 4_096;

#[derive(Default)]
pub(crate) struct SplineBuilder {
    pub layer: String,
    pub color_index: Option<i32>,
    pub true_color: Option<u32>,
    degree: usize,
    flags: u32,
    knots: Vec<f64>,
    weights: Vec<f64>,
    control: Vec<DxfPoint>,
    fit: Vec<DxfPoint>,
    px: Option<f64>,
    fx: Option<f64>,
    control_capped: bool,
    knots_capped: bool,
    fit_capped: bool,
}

impl SplineBuilder {
    pub fn reset(&mut self) {
        self.layer.clear();
        self.layer.push('0');
        self.color_index = None;
        self.true_color = None;
        self.degree = 3;
        self.flags = 0;
        self.knots.clear();
        self.weights.clear();
        self.control.clear();
        self.fit.clear();
        self.px = None;
        self.fx = None;
        self.control_capped = false;
        self.knots_capped = false;
        self.fit_capped = false;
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
        if code == 420 {
            if let Some(tc) = parse_true_color(val) {
                self.true_color = Some(tc);
            }
            return;
        }
        let Ok(v) = val.parse::<f64>() else { return };
        match code {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            70 => self.flags = v.max(0.0) as u32,
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            71 => self.degree = (v.trunc() as usize).clamp(1, 5),
            40 => {
                if self.knots.len() < MAX_DXF_SPLINE_KNOTS {
                    self.knots.push(v);
                } else {
                    self.knots_capped = true;
                }
            }
            41 => {
                if self.weights.len() < MAX_DXF_SPLINE_CONTROL_POINTS {
                    self.weights.push(v);
                }
            }
            10 => self.px = Some(v),
            20 => {
                if let Some(x) = self.px.take() {
                    if self.control.len() < MAX_DXF_SPLINE_CONTROL_POINTS {
                        self.control.push(DxfPoint { x, y: v });
                    } else {
                        self.control_capped = true;
                    }
                }
            }
            11 => self.fx = Some(v),
            21 => {
                if let Some(x) = self.fx.take() {
                    if self.fit.len() < MAX_DXF_SPLINE_FIT_POINTS {
                        self.fit.push(DxfPoint { x, y: v });
                    } else {
                        self.fit_capped = true;
                    }
                }
            }
            _ => {}
        }
    }

    pub fn flush(&mut self, warnings: &mut Vec<String>) -> Option<DxfStreamEntity> {
        if self.control_capped {
            warnings.push(format!(
                "DXF SPLINE control points capped at {MAX_DXF_SPLINE_CONTROL_POINTS}."
            ));
        }
        if self.knots_capped {
            warnings.push(format!(
                "DXF SPLINE knots capped at {MAX_DXF_SPLINE_KNOTS}."
            ));
        }
        if self.fit_capped {
            warnings.push(format!(
                "DXF SPLINE fit points capped at {MAX_DXF_SPLINE_FIT_POINTS}."
            ));
        }
        let points = tessellate_spline(
            self.degree,
            &self.knots,
            &self.control,
            &self.weights,
            &self.fit,
            warnings,
        );
        if points.len() < 2 {
            return None;
        }
        Some(DxfStreamEntity::LwPolyline {
            layer: std::mem::take(&mut self.layer),
            color_index: self.color_index,
            true_color: self.true_color,
            points,
            closed: (self.flags & 1) != 0,
        })
    }
}

fn find_knot_span(degree: usize, n: usize, t: f64, knots: &[f64]) -> usize {
    if t >= knots.get(n + 1).copied().unwrap_or(f64::INFINITY) {
        return n;
    }
    if t <= knots.get(degree).copied().unwrap_or(f64::NEG_INFINITY) {
        return degree;
    }
    let mut low = degree;
    let mut high = n;
    while low <= high {
        let mid = usize::midpoint(low, high);
        if t < knots.get(mid).copied().unwrap_or(f64::NEG_INFINITY) {
            if mid == 0 {
                break;
            }
            high = mid - 1;
        } else if t >= knots.get(mid + 1).copied().unwrap_or(f64::INFINITY) {
            low = mid + 1;
        } else {
            return mid;
        }
    }
    low.clamp(degree, n)
}

#[derive(Clone, Copy)]
struct HomogeneousPoint {
    x: f64,
    y: f64,
    w: f64,
}

fn eval_de_boor(
    degree: usize,
    t: f64,
    control: &[DxfPoint],
    weights: &[f64],
    knots: &[f64],
) -> DxfPoint {
    let n = control.len() - 1;
    let span = find_knot_span(degree, n, t, knots);
    let use_weights = !weights.is_empty();
    let mut d: Vec<HomogeneousPoint> = (0..=degree)
        .map(|j| {
            let idx = span - degree + j;
            let pt = &control[idx];
            let raw_w = if use_weights {
                weights.get(idx).copied().unwrap_or(1.0)
            } else {
                1.0
            };
            let w = if raw_w.is_finite() && raw_w > 0.0 {
                raw_w
            } else {
                1.0
            };
            HomogeneousPoint {
                x: pt.x * w,
                y: pt.y * w,
                w,
            }
        })
        .collect();
    for r in 1..=degree {
        for j in (r..=degree).rev() {
            let kl = knots.get(j + span - degree).copied().unwrap_or(0.0);
            let kr = knots.get(j + 1 + span - r).copied().unwrap_or(1.0);
            let denom = kr - kl;
            let alpha = if denom > 0.0 { (t - kl) / denom } else { 0.0 };
            d[j] = HomogeneousPoint {
                x: (1.0 - alpha) * d[j - 1].x + alpha * d[j].x,
                y: (1.0 - alpha) * d[j - 1].y + alpha * d[j].y,
                w: (1.0 - alpha) * d[j - 1].w + alpha * d[j].w,
            };
        }
    }
    let last = d[degree];
    if last.w.abs() > 1e-12 {
        DxfPoint {
            x: last.x / last.w,
            y: last.y / last.w,
        }
    } else {
        DxfPoint {
            x: last.x,
            y: last.y,
        }
    }
}

fn sample_catmull_rom(pts: &[DxfPoint], segs: usize) -> Vec<DxfPoint> {
    if pts.len() < 3 {
        return pts.to_vec();
    }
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

fn spline_boundaries(knots: &[f64]) -> Vec<f64> {
    let mut boundaries = Vec::new();
    let mut previous = f64::NEG_INFINITY;
    for &knot in knots {
        if !knot.is_finite() || knot < previous {
            return Vec::new();
        }
        if knot > previous {
            boundaries.push(knot);
        }
        previous = knot;
    }
    boundaries
}

fn sample_spline_spans(
    boundaries: &[f64],
    steps: usize,
    evaluate: impl Fn(f64) -> DxfPoint,
) -> Vec<DxfPoint> {
    let mut points = Vec::with_capacity(steps + 1);
    let Some(&first) = boundaries.first() else {
        return points;
    };
    points.push(evaluate(first));
    let span_count = boundaries.len() - 1;
    let mut used = 0;
    for (index, pair) in boundaries.windows(2).enumerate() {
        let start = pair[0];
        let end = pair[1];
        // Allocate by span so a short knot interval gets the same attention as a long one.
        let prefix_steps = (index + 1) * steps / span_count;
        let divisions = prefix_steps - used;
        let mut previous = start;
        for j in 1..divisions {
            #[allow(clippy::cast_precision_loss)]
            let fraction = j as f64 / divisions as f64;
            let param = (1.0 - fraction) * start + fraction * end;
            if param > previous && param < end {
                points.push(evaluate(param));
                previous = param;
            }
        }
        points.push(evaluate(end));
        used = prefix_steps;
    }
    points
}

fn tessellate_spline(
    degree: usize,
    knots: &[f64],
    control: &[DxfPoint],
    weights: &[f64],
    fit: &[DxfPoint],
    warnings: &mut Vec<String>,
) -> Vec<DxfPoint> {
    if control.len() > degree && knots.len() > control.len() + degree {
        let boundaries = spline_boundaries(&knots[degree..=control.len()]);
        if boundaries.len() >= 2 {
            let raw_steps = (control.len() * 8).max(16);
            let steps = raw_steps.min(MAX_DXF_SPLINE_SAMPLES);
            if raw_steps > MAX_DXF_SPLINE_SAMPLES {
                warnings.push(format!(
                    "DXF SPLINE curve samples capped at {MAX_DXF_SPLINE_SAMPLES}."
                ));
            }
            return sample_spline_spans(&boundaries, steps, |param| {
                eval_de_boor(degree, param, control, weights, knots)
            });
        }
        warnings.push("DXF SPLINE knot domain is invalid; using fallback points.".to_string());
    }
    if fit.len() >= 2 {
        let segs = (MAX_DXF_SPLINE_SAMPLES / (fit.len() - 1)).clamp(1, 8);
        sample_catmull_rom(fit, segs)
    } else {
        control.to_vec()
    }
}
