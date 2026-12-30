//! Sutherland-Hodgman axis-aligned section-plane clipper matching `model3d-gltf.ts` (#870).

use crate::model3d::{ClipAxis, ClipPlane3d, KeepSide, Mesh3dData};

fn push_unique(out: &mut Vec<[f64; 3]>, p: [f64; 3], dup_eps: f64) {
    if out.last().is_some_and(|prev| dist3(p, *prev) < dup_eps) {
        return;
    }
    out.push(p);
}

fn signed_distance(p: [f64; 3], plane: ClipPlane3d) -> f64 {
    let coord = match plane.axis {
        ClipAxis::X => p[0],
        ClipAxis::Y => p[1],
        ClipAxis::Z => p[2],
    };
    let sign = match plane.keep_side {
        KeepSide::Positive => 1.0,
        KeepSide::Negative => -1.0,
    };
    (coord - plane.position) * sign
}

fn lerp_vec3(a: [f64; 3], b: [f64; 3], t: f64) -> [f64; 3] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

fn dist3(a: [f64; 3], b: [f64; 3]) -> f64 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    let dz = a[2] - b[2];
    (dx * dx + dy * dy + dz * dz).sqrt()
}

fn triangle_area_twice(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> f64 {
    let ux = b[0] - a[0];
    let uy = b[1] - a[1];
    let uz = b[2] - a[2];
    let vx = c[0] - a[0];
    let vy = c[1] - a[1];
    let vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    (nx * nx + ny * ny + nz * nz).sqrt()
}

fn clip_triangle(poly: [[f64; 3]; 3], plane: ClipPlane3d, dup_eps: f64, out: &mut Vec<[f64; 3]>) {
    out.clear();
    for i in 0..3 {
        let cur = poly[i];
        let prev = poly[(i + 2) % 3];
        let dc = signed_distance(cur, plane);
        let dp = signed_distance(prev, plane);
        if dc >= 0.0 {
            if dp < 0.0 {
                push_unique(out, lerp_vec3(prev, cur, dp / (dp - dc)), dup_eps);
            }
            push_unique(out, cur, dup_eps);
        } else if dp >= 0.0 {
            push_unique(out, lerp_vec3(prev, cur, dp / (dp - dc)), dup_eps);
        }
    }
    if out.len() >= 2 && dist3(out[0], out[out.len() - 1]) < dup_eps {
        out.pop();
    }
}

/// Slices a `Mesh3dData` against an axis-aligned section plane, dropping zero-area faces
/// and preserving per-face colors plus original center/radius.
#[must_use]
#[allow(clippy::cast_possible_truncation)]
pub fn clip_mesh_by_plane(mesh: &Mesh3dData, plane: ClipPlane3d) -> Mesh3dData {
    let r = mesh.radius.max(1e-6);
    let dup_eps = (r * 1e-7).max(1e-12);
    let min_area_twice = (r * r * 1e-10).max(1e-18);
    let face_count = mesh.face_count();
    let mut positions = Vec::with_capacity(face_count.min(4096) * 3);
    let mut indices = Vec::with_capacity(face_count.min(4096) * 3);
    let mut face_colors = mesh
        .face_colors
        .as_ref()
        .map(|_| Vec::with_capacity(face_count.min(4096)));
    let mut poly = Vec::with_capacity(4);
    let mut kept_tris = Vec::with_capacity(2);

    for (face_idx, tri) in mesh.indices.as_chunks::<3>().0.iter().enumerate() {
        let p0 = mesh.vertex(tri[0] as usize);
        let p1 = mesh.vertex(tri[1] as usize);
        let p2 = mesh.vertex(tri[2] as usize);
        clip_triangle([p0, p1, p2], plane, dup_eps, &mut poly);
        if poly.len() < 3 {
            continue;
        }
        kept_tris.clear();
        for i in 1..(poly.len() - 1) {
            if triangle_area_twice(poly[0], poly[i], poly[i + 1]) > min_area_twice {
                kept_tris.push([0_u32, i as u32, (i + 1) as u32]);
            }
        }
        if kept_tris.is_empty() {
            continue;
        }
        let base = (positions.len() / 3) as u32;
        for v in &poly {
            positions.push(v[0] as f32);
            positions.push(v[1] as f32);
            positions.push(v[2] as f32);
        }
        let color = mesh.face_colors.as_ref().and_then(|c| c[face_idx]);
        for &[i0, i1, i2] in &kept_tris {
            indices.push(base + i0);
            indices.push(base + i1);
            indices.push(base + i2);
            if let Some(dst) = &mut face_colors {
                dst.push(color);
            }
        }
    }

    Mesh3dData {
        positions,
        indices,
        face_colors,
        center: mesh.center,
        radius: mesh.radius,
    }
}
