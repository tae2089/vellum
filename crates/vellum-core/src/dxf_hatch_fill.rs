//! Bounded even-odd scanline fill & coordinate guards for DXF `HATCH` entities (#831, #1512),
//! matching `packages/core/src/adapters/dxf-hatch-fill.ts`.

use std::f64::consts::PI;

use crate::dxf_stream::{DxfPoint, DxfStreamEntity};

/// Maximum absolute coordinate magnitude supported for DXF hatch fill (#1512).
pub const MAX_DXF_HATCH_COORD: f64 = 1e9;
/// Maximum scanline iterations permitted when generating DXF hatch fill lines (#1512, #4054).
pub const MAX_DXF_HATCH_FILL_ITERATIONS: usize = 8192;
/// Maximum number of fill line segments emitted for a single DXF hatch (#1512, #4054).
pub const MAX_DXF_HATCH_FILL_LINES: usize = 4096;

pub(crate) const HATCH_COORD_LIMIT_WARNING: &str =
    "DXF hatch coordinates exceed supported limit (1e9); fill skipped.";
const HATCH_ITER_LIMIT_WARNING: &str =
    "DXF hatch fill iteration limit (8192) reached; fill truncated.";

pub(crate) fn push_warning_once(warnings: &mut Vec<String>, msg: &str) {
    if !warnings.iter().any(|w| w == msg) {
        warnings.push(msg.to_string());
    }
}

pub(crate) fn has_valid_hatch_coords(loops: &[Vec<DxfPoint>]) -> bool {
    loops.iter().all(|loop_pts| {
        loop_pts.iter().all(|p| {
            p.x.is_finite()
                && p.y.is_finite()
                && p.x.abs() <= MAX_DXF_HATCH_COORD
                && p.y.abs() <= MAX_DXF_HATCH_COORD
        })
    })
}

pub(crate) fn is_valid_arc_params(cx: f64, cy: f64, r: f64, start: f64, end: f64) -> bool {
    cx.is_finite()
        && cy.is_finite()
        && r.is_finite()
        && start.is_finite()
        && end.is_finite()
        && cx.abs() <= MAX_DXF_HATCH_COORD
        && cy.abs() <= MAX_DXF_HATCH_COORD
        && r <= MAX_DXF_HATCH_COORD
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
            let x = a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x);
            if x.is_finite() {
                xs.push(x);
            }
        }
    }
    xs
}

/// Runs bounded even-odd scanline fill across pre-rotated hatch loops (#831, #1512).
#[allow(clippy::too_many_arguments)]
pub fn scan_hatch_fill_lines(
    rot_loops: &[Vec<DxfPoint>],
    min_y: f64,
    max_y: f64,
    step: f64,
    ic: f64,
    is: f64,
    layer: &str,
    color_index: Option<i32>,
    warnings: &mut Vec<String>,
) -> Vec<DxfStreamEntity> {
    if !step.is_finite() || step <= 0.0 {
        push_warning_once(warnings, HATCH_COORD_LIMIT_WARNING);
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut y = min_y + step * 0.5;
    let mut iter = 0usize;
    while y < max_y && out.len() < MAX_DXF_HATCH_FILL_LINES {
        if iter >= MAX_DXF_HATCH_FILL_ITERATIONS {
            push_warning_once(warnings, HATCH_ITER_LIMIT_WARNING);
            break;
        }
        iter += 1;
        let mut xs = Vec::new();
        for l in rot_loops {
            xs.extend(scanline_intersections_x(l, y));
        }
        xs.sort_by(f64::total_cmp);
        let mut k = 0;
        while k + 1 < xs.len() && out.len() < MAX_DXF_HATCH_FILL_LINES {
            let (x1, x2) = (xs[k], xs[k + 1]);
            out.push(DxfStreamEntity::Line {
                layer: layer.to_string(),
                color_index,
                true_color: None,
                x1: x1 * ic - y * is,
                y1: x1 * is + y * ic,
                x2: x2 * ic - y * is,
                y2: x2 * is + y * ic,
            });
            k += 2;
        }
        let next_y = y + step;
        if !next_y.is_finite() || next_y <= y {
            break;
        }
        y = next_y;
    }
    out
}

pub(crate) fn build_hatch_fill_lines(
    loops: &[Vec<DxfPoint>],
    angle_deg: f64,
    spacing: f64,
    layer: &str,
    color_index: Option<i32>,
    warnings: &mut Vec<String>,
) -> Vec<DxfStreamEntity> {
    if loops.is_empty() {
        return Vec::new();
    }
    if !has_valid_hatch_coords(loops) {
        push_warning_once(warnings, HATCH_COORD_LIMIT_WARNING);
        return Vec::new();
    }
    let safe_angle = if angle_deg.is_finite() {
        angle_deg
    } else {
        45.0
    };
    let rad = -safe_angle * PI / 180.0;
    let (s, c) = rad.sin_cos();
    let (is, ic) = (-rad).sin_cos();
    let rot_loops: Vec<Vec<DxfPoint>> = loops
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
    let (span_x, span_y) = (max_x - min_x, max_y - min_y);
    if !span_x.is_finite() || !span_y.is_finite() {
        push_warning_once(warnings, HATCH_COORD_LIMIT_WARNING);
        return Vec::new();
    }
    let safe_spacing = if spacing.is_finite() && spacing > 0.0 {
        spacing
    } else {
        4.0
    };
    #[allow(clippy::cast_precision_loss)]
    let max_lines = MAX_DXF_HATCH_FILL_LINES as f64;
    let step = safe_spacing.max(span_x.max(span_y).max(1.0) / max_lines);
    scan_hatch_fill_lines(
        &rot_loops,
        min_y,
        max_y,
        step,
        ic,
        is,
        layer,
        color_index,
        warnings,
    )
}
