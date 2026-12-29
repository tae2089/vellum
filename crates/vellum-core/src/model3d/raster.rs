//! Software per-pixel Z-buffer rasterizer with Lambert shading and budget fallback (#1606, #1697).

use std::borrow::Cow;

use crate::model3d::clip::clip_mesh_by_plane;
use crate::model3d::{
    ClipPlane3d, FallbackReason, HARD_MAX_RASTER_PIXELS, Mesh3dData, RenderBudget, RenderStats,
    rotate_point_3d,
};

const BG_RGBA: [u8; 4] = [15, 23, 42, 255];
const BARY_EPS: f64 = -1e-4;

/// Reusable per-handle scratch memory to avoid 38 MB TypedArray reallocations across frames.
#[derive(Debug, Default)]
pub struct RasterScratch {
    pub pixels: Vec<u8>,
    pub z_buf: Vec<f32>,
    pub transformed: Vec<[f64; 3]>,
}

fn fill_slice_doubling<T: Copy>(slice: &mut [T], value: T) {
    let len = slice.len();
    if len == 0 {
        return;
    }
    let seed = len.min(64);
    for slot in &mut slice[..seed] {
        *slot = value;
    }
    let mut filled = seed;
    while filled < len {
        let copy_len = filled.min(len - filled);
        slice.copy_within(0..copy_len, filled);
        filled += copy_len;
    }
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

/// Intersects the linear half-space `val + slope * dx >= BARY_EPS` with `[lo, hi]`.
#[inline]
fn clip_halfspace_1d(lo: &mut f64, hi: &mut f64, val: f64, slope: f64) -> bool {
    let rhs = BARY_EPS - val;
    if slope > 0.0 {
        let bound = rhs / slope;
        if bound > *lo {
            *lo = bound;
        }
    } else if slope < 0.0 {
        let bound = rhs / slope;
        if bound < *hi {
            *hi = bound;
        }
    } else if val < BARY_EPS {
        return false;
    }
    *lo <= *hi
}

#[allow(
    clippy::too_many_arguments,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss
)]
fn rasterize_triangle(
    pixels_rgba: &mut [[u8; 4]],
    z_buf: &mut [f32],
    w: usize,
    s0: (f64, f64, f64),
    s1: (f64, f64, f64),
    s2: (f64, f64, f64),
    x0: usize,
    x1: usize,
    y0: usize,
    y1: usize,
    area: f64,
    fill: [u8; 4],
    edge: [u8; 4],
) {
    let inv_area = 1.0 / area;
    let eps_f = (1.15 / area.abs().sqrt()).max(0.001) as f32;
    let a0 = (s1.1 - s2.1) * inv_area;
    let b0 = (s2.0 - s1.0) * inv_area;
    let a1 = (s2.1 - s0.1) * inv_area;
    let b1 = (s0.0 - s2.0) * inv_area;
    let a2 = -(a0 + a1);
    let a0f = a0 as f32;
    let a1f = a1 as f32;
    let dz_dx = (a0 * s0.2 + a1 * s1.2 + a2 * s2.2) as f32;
    let max_dx = x1 - x0;
    let max_dxf = max_dx as f64;
    let origin_x = x0 as f64 + 0.5;
    let origin_y = y0 as f64 + 0.5;
    let mut w0_row =
        ((s1.0 - origin_x) * (s2.1 - origin_y) - (s2.0 - origin_x) * (s1.1 - origin_y)) * inv_area;
    let mut w1_row =
        ((s2.0 - origin_x) * (s0.1 - origin_y) - (s0.0 - origin_x) * (s2.1 - origin_y)) * inv_area;

    for py in y0..=y1 {
        let mut lo = 0.0_f64;
        let mut hi = max_dxf;
        let w2_row = 1.0 - w0_row - w1_row;
        if clip_halfspace_1d(&mut lo, &mut hi, w0_row, a0)
            && clip_halfspace_1d(&mut lo, &mut hi, w1_row, a1)
            && clip_halfspace_1d(&mut lo, &mut hi, w2_row, a2)
        {
            let lo_idx = (lo.ceil().max(0.0) as usize).min(max_dx);
            let hi_idx = (hi.floor().min(max_dxf).max(0.0) as usize).min(max_dx);
            let start_dx = lo_idx.saturating_sub(1);
            let end_dx = (hi_idx + 1).min(max_dx);
            let sdxf = start_dx as f64;
            let w0_start = w0_row + a0 * sdxf;
            let w1_start = w1_row + a1 * sdxf;
            let mut w0 = w0_start as f32;
            let mut w1 = w1_start as f32;
            let mut z =
                (w0_start * s0.2 + w1_start * s1.2 + (1.0 - w0_start - w1_start) * s2.2) as f32;
            let row_start = py * w + x0 + start_dx;
            let row_end = py * w + x0 + end_dx;
            for (z_cell, px_cell) in z_buf[row_start..=row_end]
                .iter_mut()
                .zip(&mut pixels_rgba[row_start..=row_end])
            {
                let w2 = 1.0 - w0 - w1;
                if w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 && z > *z_cell {
                    *z_cell = z;
                    *px_cell = if w0 < eps_f || w1 < eps_f || w2 < eps_f {
                        edge
                    } else {
                        fill
                    };
                }
                w0 += a0f;
                w1 += a1f;
                z += dz_dx;
            }
        }
        w0_row += b0;
        w1_row += b1;
    }
}

/// Rasterizes `mesh` (optionally clipped by `clip`) into reusable `scratch` buffers.
#[allow(
    clippy::too_many_arguments,
    clippy::too_many_lines,
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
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
    let pixels_rgba = scratch.pixels.as_chunks_mut::<4>().0;
    fill_slice_doubling(pixels_rgba, BG_RGBA);
    scratch.z_buf.resize(total_px, f32::NEG_INFINITY);
    fill_slice_doubling(&mut scratch.z_buf, f32::NEG_INFINITY);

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

    let wf = w as f64;
    let hf = h as f64;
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
        let s0 = (cx + p0[0] * scale, cy - p0[1] * scale, p0[2]);
        let s1 = (cx + p1[0] * scale, cy - p1[1] * scale, p1[2]);
        let s2 = (cx + p2[0] * scale, cy - p2[1] * scale, p2[2]);
        let area = (s1.0 - s0.0) * (s2.1 - s0.1) - (s2.0 - s0.0) * (s1.1 - s0.1);
        if area.abs() >= 1e-4 {
            let min_x = s0.0.min(s1.0).min(s2.0).floor().max(0.0);
            let max_x = s0.0.max(s1.0).max(s2.0).ceil().min(wf - 1.0);
            let min_y = s0.1.min(s1.1).min(s2.1).floor().max(0.0);
            let max_y = s0.1.max(s1.1).max(s2.1).ceil().min(hf - 1.0);
            if max_x >= min_x && max_y >= min_y {
                let x0 = min_x as usize;
                let x1 = max_x as usize;
                let y0 = min_y as usize;
                let y1 = max_y as usize;
                let box_area = ((x1 - x0 + 1) as u64).saturating_mul((y1 - y0 + 1) as u64);
                if box_area > remaining_steps {
                    return Ok(RenderStats {
                        raster_width: rw,
                        raster_height: rh,
                        faces_processed,
                        pixel_steps: steps_used,
                        simplified: true,
                        fallback_reason: Some(FallbackReason::PixelSteps),
                    });
                }
                let color = active.face_colors.as_ref().and_then(|c| c[face_idx]);
                let (fill, edge) = compute_face_rgba(p0, p1, p2, color);
                rasterize_triangle(
                    pixels_rgba,
                    &mut scratch.z_buf,
                    w,
                    s0,
                    s1,
                    s2,
                    x0,
                    x1,
                    y0,
                    y1,
                    area,
                    fill,
                    edge,
                );
                steps_used = steps_used.saturating_add(box_area);
                remaining_steps -= box_area;
            }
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
