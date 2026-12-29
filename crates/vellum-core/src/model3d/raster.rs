//! Software per-pixel Z-buffer rasterizer with Lambert shading and budget fallback (#1606, #1697).

use std::borrow::Cow;

use crate::model3d::clip::clip_mesh_by_plane;
use crate::model3d::{
    ClipPlane3d, FallbackReason, HARD_MAX_RASTER_PIXELS, Mesh3dData, RenderBudget, RenderStats,
    rotate_point_3d,
};

const BG_RGBA: [u8; 4] = [15, 23, 42, 255];

/// Reusable per-handle scratch memory to avoid 38 MB TypedArray reallocations across frames.
#[derive(Debug, Default)]
pub struct RasterScratch {
    pub pixels: Vec<u8>,
    pub z_buf: Vec<f32>,
    pub transformed: Vec<[f64; 3]>,
}

fn round_u8(v: f64) -> u8 {
    // Match JS `Math.round` (round half toward +infinity) for positive values in [0, 255].
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let out = (v + 0.5).floor().clamp(0.0, 255.0) as u8;
    out
}

fn compute_face_rgba(
    p0: [f64; 3],
    p1: [f64; 3],
    p2: [f64; 3],
    color: Option<[u8; 3]>,
) -> ([u8; 4], [u8; 4]) {
    let ux = p1[0] - p0[0];
    let uy = p1[1] - p0[1];
    let uz = p1[2] - p0[2];
    let vx = p2[0] - p0[0];
    let vy = p2[1] - p0[1];
    let vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    let n_len_sq = nx * nx + ny * ny + nz * nz;
    let n_len = if n_len_sq > 0.0 { n_len_sq.sqrt() } else { 1.0 };
    let shade = ((nx * 0.35 + ny * 0.45 + nz * 0.82).abs() / n_len).clamp(0.18, 1.0);
    let rgb = match color {
        Some([r, g, b]) => [
            round_u8(f64::from(r) * shade),
            round_u8(f64::from(g) * shade),
            round_u8(f64::from(b) * shade),
        ],
        None => [
            round_u8(56.0 + shade * 145.0),
            round_u8(115.0 + shade * 115.0),
            round_u8(190.0 + shade * 60.0),
        ],
    };
    let fill = [rgb[0], rgb[1], rgb[2], 255];
    let edge = [
        round_u8(f64::from(rgb[0]) * 0.48 + 15.0 * 0.52),
        round_u8(f64::from(rgb[1]) * 0.48 + 23.0 * 0.52),
        round_u8(f64::from(rgb[2]) * 0.48 + 42.0 * 0.52),
        255,
    ];
    (fill, edge)
}

#[allow(
    clippy::too_many_arguments,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss
)]
fn rasterize_triangle(
    pixels: &mut [u8],
    z_buf: &mut [f32],
    w: usize,
    h: usize,
    s0: (f64, f64, f64),
    s1: (f64, f64, f64),
    s2: (f64, f64, f64),
    fill: [u8; 4],
    edge: [u8; 4],
    remaining_steps: &mut u64,
    steps_used: &mut u64,
) -> bool {
    let area = (s1.0 - s0.0) * (s2.1 - s0.1) - (s2.0 - s0.0) * (s1.1 - s0.1);
    let abs_area = area.abs();
    if abs_area < 1e-4 {
        return true;
    }
    let wf = w as f64;
    let hf = h as f64;
    let min_x = s0.0.min(s1.0).min(s2.0).floor().max(0.0);
    let max_x = s0.0.max(s1.0).max(s2.0).ceil().min(wf - 1.0);
    let min_y = s0.1.min(s1.1).min(s2.1).floor().max(0.0);
    let max_y = s0.1.max(s1.1).max(s2.1).ceil().min(hf - 1.0);
    if max_x < min_x || max_y < min_y {
        return true;
    }
    let x0 = min_x as usize;
    let x1 = max_x as usize;
    let y0 = min_y as usize;
    let y1 = max_y as usize;
    let box_area = ((x1 - x0 + 1) as u64).saturating_mul((y1 - y0 + 1) as u64);
    if box_area > *remaining_steps {
        return false;
    }
    let inv_area = 1.0 / area;
    let edge_eps = (1.15 / abs_area.sqrt()).max(0.001);

    // Incremental edge function deltas avoid 4 multiplies per pixel.
    let a0 = (s1.1 - s2.1) * inv_area;
    let b0 = (s2.0 - s1.0) * inv_area;
    let a1 = (s2.1 - s0.1) * inv_area;
    let b1 = (s0.0 - s2.0) * inv_area;
    let origin_x = x0 as f64 + 0.5;
    let origin_y = y0 as f64 + 0.5;
    let mut w0_row =
        ((s1.0 - origin_x) * (s2.1 - origin_y) - (s2.0 - origin_x) * (s1.1 - origin_y)) * inv_area;
    let mut w1_row =
        ((s2.0 - origin_x) * (s0.1 - origin_y) - (s0.0 - origin_x) * (s2.1 - origin_y)) * inv_area;

    for py in y0..=y1 {
        let mut w0 = w0_row;
        let mut w1 = w1_row;
        let row_base = py * w;
        for px in x0..=x1 {
            let w2 = 1.0 - w0 - w1;
            if w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 {
                let z = (w0 * s0.2 + w1 * s1.2 + w2 * s2.2) as f32;
                let idx = row_base + px;
                if z > z_buf[idx] {
                    z_buf[idx] = z;
                    let off = idx * 4;
                    let rgba = if w0 < edge_eps || w1 < edge_eps || w2 < edge_eps {
                        edge
                    } else {
                        fill
                    };
                    pixels[off..off + 4].copy_from_slice(&rgba);
                }
            }
            w0 += a0;
            w1 += a1;
        }
        w0_row += b0;
        w1_row += b1;
    }
    *steps_used = steps_used.saturating_add(box_area);
    *remaining_steps -= box_area;
    true
}

/// Rasterizes `mesh` (optionally clipped by `clip`) into reusable `scratch` buffers.
#[allow(
    clippy::too_many_arguments,
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation
)]
pub fn rasterize_mesh_into(
    mesh: &Mesh3dData,
    scratch: &mut RasterScratch,
    rw: u32,
    rh: u32,
    yaw: f64,
    pitch: f64,
    zoom: f64,
    clip: Option<ClipPlane3d>,
    budget: RenderBudget,
) -> Result<RenderStats, &'static str> {
    let w = rw as usize;
    let h = rh as usize;
    let total_px = w.checked_mul(h).ok_or("raster pixel count overflow")?;
    if w == 0 || h == 0 || total_px > HARD_MAX_RASTER_PIXELS {
        return Err("raster dimensions out of allowed bounds");
    }

    let active: Cow<'_, Mesh3dData> = match clip {
        Some(plane) => Cow::Owned(clip_mesh_by_plane(mesh, plane)),
        None => Cow::Borrowed(mesh),
    };

    if active.face_count() > budget.max_faces {
        return Ok(RenderStats {
            raster_width: rw,
            raster_height: rh,
            faces_processed: 0,
            pixel_steps: 0,
            simplified: true,
            fallback_reason: Some(FallbackReason::Faces),
        });
    }

    let px_bytes = total_px
        .checked_mul(4)
        .ok_or("raster byte count overflow")?;
    scratch.pixels.resize(px_bytes, 0);
    for chunk in scratch.pixels.as_chunks_mut::<4>().0 {
        *chunk = BG_RGBA;
    }
    scratch.z_buf.resize(total_px, f32::NEG_INFINITY);
    scratch.z_buf.fill(f32::NEG_INFINITY);

    let vert_count = active.vertex_count();
    scratch.transformed.clear();
    scratch.transformed.reserve(vert_count);
    for chunk in active.positions.as_chunks::<3>().0 {
        let p = [
            f64::from(chunk[0]),
            f64::from(chunk[1]),
            f64::from(chunk[2]),
        ];
        scratch
            .transformed
            .push(rotate_point_3d(p, active.center, yaw, pitch));
    }

    let scale = (f64::from(rw.min(rh)) * 0.36 * zoom) / active.radius;
    let cx = f64::from(rw) * 0.5;
    let cy = f64::from(rh) * 0.5;
    let mut remaining_steps = budget.max_pixel_steps;
    let mut steps_used = 0_u64;
    let mut faces_processed = 0_u32;

    for (face_idx, tri) in active.indices.as_chunks::<3>().0.iter().enumerate() {
        let p0 = scratch.transformed[tri[0] as usize];
        let p1 = scratch.transformed[tri[1] as usize];
        let p2 = scratch.transformed[tri[2] as usize];
        let color = active.face_colors.as_ref().and_then(|c| c[face_idx]);
        let (fill, edge) = compute_face_rgba(p0, p1, p2, color);
        let ok = rasterize_triangle(
            &mut scratch.pixels,
            &mut scratch.z_buf,
            w,
            h,
            (cx + p0[0] * scale, cy - p0[1] * scale, p0[2]),
            (cx + p1[0] * scale, cy - p1[1] * scale, p1[2]),
            (cx + p2[0] * scale, cy - p2[1] * scale, p2[2]),
            fill,
            edge,
            &mut remaining_steps,
            &mut steps_used,
        );
        if !ok {
            return Ok(RenderStats {
                raster_width: rw,
                raster_height: rh,
                faces_processed,
                pixel_steps: steps_used,
                simplified: true,
                fallback_reason: Some(FallbackReason::PixelSteps),
            });
        }
        faces_processed = faces_processed.saturating_add(1);
    }

    Ok(RenderStats {
        raster_width: rw,
        raster_height: rh,
        faces_processed,
        pixel_steps: steps_used,
        simplified: false,
        fallback_reason: None,
    })
}
