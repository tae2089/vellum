//! DXF 2D affine block expansion (`BLOCKS`/`INSERT`).

use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::PI;

use crate::dxf_affine::{Affine2D, tessellate_arc, tessellate_ellipse, transform_angle};
use crate::dxf_stream::{DxfStreamEntity, MAX_DXF_ENTITIES};
pub(crate) use crate::dxf_types::{DxfBlockDef, RawDxfItem};

const MAX_INSERT_DEPTH: usize = 16;
const MAX_ARRAY_INSTANCES: usize = 4096;
pub(crate) const MAX_BLOCK_EXPANSIONS: usize = 150_000;
pub(crate) const MAX_EXPANDED_POINTS: usize = 500_000;

struct ExpandBudget {
    expansions: usize,
    points: usize,
}

fn count_entity_points(e: &DxfStreamEntity) -> usize {
    match e {
        DxfStreamEntity::Line { .. } => 2,
        DxfStreamEntity::LwPolyline { points, .. } => points.len(),
        DxfStreamEntity::Hatch { loops, .. } => loops.iter().map(Vec::len).sum(),
        _ => 1,
    }
}

fn pick_layer(own: &str, fallback: Option<&str>) -> String {
    if !own.is_empty() && own != "0" {
        own.to_string()
    } else {
        fallback.unwrap_or("0").to_string()
    }
}

fn transform_entity(
    e: &DxfStreamEntity,
    m: Affine2D,
    fallback_layer: Option<&str>,
) -> DxfStreamEntity {
    transform_entity_inner(e, m, fallback_layer).with_true_color(e.true_color())
}

#[allow(clippy::too_many_lines)]
fn transform_entity_inner(
    e: &DxfStreamEntity,
    m: Affine2D,
    fallback_layer: Option<&str>,
) -> DxfStreamEntity {
    let sx = m.a.hypot(m.b);
    let sy = m.c.hypot(m.d);
    let uniform = (sx - sy).abs() <= 1e-3;
    let det = m.a * m.d - m.b * m.c;
    let true_color = None;
    let layer_of = |l: &str| pick_layer(l, fallback_layer);
    let make_poly =
        |layer: String, color_index: Option<i32>, points, closed| DxfStreamEntity::LwPolyline {
            layer,
            color_index,
            true_color,
            points,
            closed,
        };
    match e {
        DxfStreamEntity::Line {
            layer,
            color_index,
            x1,
            y1,
            x2,
            y2,
            ..
        } => {
            let (p1, p2) = (m.apply(*x1, *y1), m.apply(*x2, *y2));
            DxfStreamEntity::Line {
                layer: layer_of(layer),
                color_index: *color_index,
                true_color,
                x1: p1.x,
                y1: p1.y,
                x2: p2.x,
                y2: p2.y,
            }
        }
        DxfStreamEntity::LwPolyline {
            layer,
            color_index,
            points,
            closed,
            ..
        } => make_poly(
            layer_of(layer),
            *color_index,
            points.iter().map(|p| m.apply(p.x, p.y)).collect(),
            *closed,
        ),
        DxfStreamEntity::Hatch {
            layer,
            color_index,
            loops,
            solid,
            ..
        } => {
            let mapped = loops
                .iter()
                .map(|pts| pts.iter().map(|p| m.apply(p.x, p.y)).collect())
                .collect();
            DxfStreamEntity::Hatch {
                layer: layer_of(layer),
                color_index: *color_index,
                true_color,
                loops: mapped,
                solid: *solid,
            }
        }
        DxfStreamEntity::Text {
            layer,
            color_index,
            x,
            y,
            height,
            text,
            ..
        } => {
            let p = m.apply(*x, *y);
            DxfStreamEntity::Text {
                layer: layer_of(layer),
                color_index: *color_index,
                true_color,
                x: p.x,
                y: p.y,
                height: *height * sy,
                text: text.clone(),
            }
        }
        DxfStreamEntity::Circle {
            layer,
            color_index,
            cx,
            cy,
            r,
            ..
        } => {
            let l = layer_of(layer);
            if uniform {
                let c = m.apply(*cx, *cy);
                DxfStreamEntity::Circle {
                    layer: l,
                    color_index: *color_index,
                    true_color,
                    cx: c.x,
                    cy: c.y,
                    r: *r * sx,
                }
            } else {
                make_poly(
                    l,
                    *color_index,
                    tessellate_arc(*cx, *cy, *r, 0.0, 360.0, m, true),
                    true,
                )
            }
        }
        DxfStreamEntity::Arc {
            layer,
            color_index,
            cx,
            cy,
            r,
            start_deg,
            end_deg,
            ..
        } => {
            let l = layer_of(layer);
            if uniform {
                let c = m.apply(*cx, *cy);
                let (sd, ed) = (transform_angle(*start_deg, m), transform_angle(*end_deg, m));
                DxfStreamEntity::Arc {
                    layer: l,
                    color_index: *color_index,
                    true_color,
                    cx: c.x,
                    cy: c.y,
                    r: *r * sx,
                    start_deg: if det < 0.0 { ed } else { sd },
                    end_deg: if det < 0.0 { sd } else { ed },
                }
            } else {
                make_poly(
                    l,
                    *color_index,
                    tessellate_arc(*cx, *cy, *r, *start_deg, *end_deg, m, false),
                    false,
                )
            }
        }
        DxfStreamEntity::Ellipse {
            layer,
            color_index,
            cx,
            cy,
            major_x,
            major_y,
            ratio,
            start_param,
            end_param,
            ..
        } => {
            let l = layer_of(layer);
            if m.is_identity() {
                DxfStreamEntity::Ellipse {
                    layer: l,
                    color_index: *color_index,
                    true_color,
                    cx: *cx,
                    cy: *cy,
                    major_x: *major_x,
                    major_y: *major_y,
                    ratio: *ratio,
                    start_param: *start_param,
                    end_param: *end_param,
                }
            } else {
                let (points, closed) = tessellate_ellipse(
                    *cx,
                    *cy,
                    *major_x,
                    *major_y,
                    *ratio,
                    *start_param,
                    *end_param,
                    m,
                );
                make_poly(l, *color_index, points, closed)
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn expand_recursive(
    items: &[RawDxfItem],
    blocks: &BTreeMap<String, DxfBlockDef>,
    matrix: Affine2D,
    fallback_layer: Option<&str>,
    out: &mut Vec<DxfStreamEntity>,
    stack: &mut BTreeSet<String>,
    depth: usize,
    truncated: &mut bool,
    budget: &mut ExpandBudget,
    warnings: &mut Vec<String>,
) {
    if depth > MAX_INSERT_DEPTH || *truncated {
        return;
    }
    for item in items {
        match item {
            RawDxfItem::Entity(e) => {
                if out.len() >= MAX_DXF_ENTITIES {
                    if !*truncated {
                        warnings.push(format!(
                            "DXF block expansion exceeds maximum allowed entity limit ({MAX_DXF_ENTITIES})."
                        ));
                    }
                    *truncated = true;
                    return;
                }
                let transformed = transform_entity(e, matrix, fallback_layer);
                budget.points = budget
                    .points
                    .saturating_add(count_entity_points(&transformed));
                if budget.points > MAX_EXPANDED_POINTS {
                    if !*truncated {
                        warnings.push(format!(
                            "DXF block expansion exceeds maximum allowed point limit ({MAX_EXPANDED_POINTS})."
                        ));
                    }
                    *truncated = true;
                    return;
                }
                out.push(transformed);
            }
            RawDxfItem::Insert(ins) => {
                let Some(def) = blocks.get(&ins.block_name) else {
                    continue;
                };
                if stack.contains(&ins.block_name) {
                    continue;
                }
                let cols = ins.col_count.max(1);
                let rows = ins.row_count.max(1);
                if cols.saturating_mul(rows) > MAX_ARRAY_INSTANCES {
                    warnings.push(format!(
                        "DXF array INSERT \"{}\" ({cols}x{rows}) capped at {MAX_ARRAY_INSTANCES} instances.",
                        ins.block_name
                    ));
                }
                let (rot_sin, rot_cos) = (ins.rotation_deg * PI / 180.0).sin_cos();
                let next_layer = if !ins.layer.is_empty() && ins.layer != "0" {
                    Some(ins.layer.as_str())
                } else {
                    fallback_layer
                };
                let mut emitted = 0usize;
                for r in 0..rows {
                    for c in 0..cols {
                        if emitted >= MAX_ARRAY_INSTANCES || *truncated {
                            break;
                        }
                        budget.expansions = budget.expansions.saturating_add(1);
                        if budget.expansions > MAX_BLOCK_EXPANSIONS {
                            warnings.push(format!(
                                "DXF block expansion exceeds maximum allowed expansion count ({MAX_BLOCK_EXPANSIONS})."
                            ));
                            *truncated = true;
                            return;
                        }
                        emitted += 1;
                        #[allow(clippy::cast_precision_loss)]
                        let lx = (c as f64) * ins.col_spacing;
                        #[allow(clippy::cast_precision_loss)]
                        let ly = (r as f64) * ins.row_spacing;
                        let ix = ins.x + lx * rot_cos - ly * rot_sin;
                        let iy = ins.y + lx * rot_sin + ly * rot_cos;
                        let child = Affine2D::from_insert(
                            ix,
                            iy,
                            ins.scale_x,
                            ins.scale_y,
                            ins.rotation_deg,
                            def.base_x,
                            def.base_y,
                        );
                        stack.insert(ins.block_name.clone());
                        expand_recursive(
                            &def.items,
                            blocks,
                            matrix.mul(child),
                            next_layer,
                            out,
                            stack,
                            depth + 1,
                            truncated,
                            budget,
                            warnings,
                        );
                        stack.remove(&ins.block_name);
                    }
                }
            }
        }
    }
}

pub(crate) fn expand_insert_items(
    items: &[RawDxfItem],
    blocks: &BTreeMap<String, DxfBlockDef>,
    warnings: &mut Vec<String>,
) -> (Vec<DxfStreamEntity>, bool) {
    let mut out = Vec::new();
    let mut stack = BTreeSet::new();
    let mut truncated = false;
    let mut budget = ExpandBudget {
        expansions: 0,
        points: 0,
    };
    expand_recursive(
        items,
        blocks,
        Affine2D::IDENTITY,
        None,
        &mut out,
        &mut stack,
        0,
        &mut truncated,
        &mut budget,
        warnings,
    );
    (out, truncated)
}
