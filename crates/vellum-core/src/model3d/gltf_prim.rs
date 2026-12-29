//! glTF 2.0 4x4 matrix math and primitive triangle decoding (#1229, #3936).

use serde_json::Value;

use super::gltf::{GLTF_GEOMETRY_WARNING, push_warning};
use super::gltf_accessors::{read_gltf_indices, read_gltf_positions};
use super::gltf_material::resolve_primitive_material_color;
use super::{Model3dError, Model3dLimits, assert_3d_limits};

const MODE_TRIANGLES: u64 = 4;
const MODE_TRIANGLE_STRIP: u64 = 5;
const MODE_TRIANGLE_FAN: u64 = 6;

pub(crate) const IDENTITY_MAT4: [f64; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

#[derive(Debug, Default)]
pub struct GltfMeshParts {
    pub positions: Vec<f32>,
    pub indices: Vec<u32>,
    pub face_colors: Vec<Option<[u8; 3]>>,
    pub has_any_color: bool,
    pub warnings: Vec<String>,
}

pub(crate) fn multiply_mat4(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut out = [0.0_f64; 16];
    for col in 0..4 {
        for row in 0..4 {
            let mut sum = 0.0_f64;
            for k in 0..4 {
                sum += a[k * 4 + row] * b[col * 4 + k];
            }
            out[col * 4 + row] = sum;
        }
    }
    out
}

fn mat4_from_trs(trans: [f64; 3], quat: [f64; 4], scale: [f64; 3]) -> [f64; 16] {
    let [qx, qy, qz, qw] = quat;
    let [sx, sy, sz] = scale;
    let (x2, y2, z2) = (qx + qx, qy + qy, qz + qz);
    let (xx, xy, xz) = (qx * x2, qx * y2, qx * z2);
    let (yy, yz, zz) = (qy * y2, qy * z2, qz * z2);
    let (wx, wy, wz) = (qw * x2, qw * y2, qw * z2);
    [
        (1.0 - (yy + zz)) * sx,
        (xy + wz) * sx,
        (xz - wy) * sx,
        0.0,
        (xy - wz) * sy,
        (1.0 - (xx + zz)) * sy,
        (yz + wx) * sy,
        0.0,
        (xz + wy) * sz,
        (yz - wx) * sz,
        (1.0 - (xx + yy)) * sz,
        0.0,
        trans[0],
        trans[1],
        trans[2],
        1.0,
    ]
}

pub(crate) fn node_local_matrix(node: &Value) -> [f64; 16] {
    if let Some(arr) = node.get("matrix").and_then(Value::as_array)
        && arr.len() == 16
    {
        let mut m = [0.0_f64; 16];
        for (slot, val) in m.iter_mut().zip(arr) {
            *slot = val.as_f64().unwrap_or(0.0);
        }
        return m;
    }
    let rf = |key: &str, idx: usize, def: f64| {
        node.get(key)
            .and_then(Value::as_array)
            .and_then(|a| a.get(idx))
            .and_then(Value::as_f64)
            .unwrap_or(def)
    };
    mat4_from_trs(
        [
            rf("translation", 0, 0.0),
            rf("translation", 1, 0.0),
            rf("translation", 2, 0.0),
        ],
        [
            rf("rotation", 0, 0.0),
            rf("rotation", 1, 0.0),
            rf("rotation", 2, 0.0),
            rf("rotation", 3, 1.0),
        ],
        [
            rf("scale", 0, 1.0),
            rf("scale", 1, 1.0),
            rf("scale", 2, 1.0),
        ],
    )
}

fn transform_vec3(pt: [f64; 3], mat: &[f64; 16]) -> [f64; 3] {
    let [px, py, pz] = pt;
    [
        mat[0] * px + mat[4] * py + mat[8] * pz + mat[12],
        mat[1] * px + mat[5] * py + mat[9] * pz + mat[13],
        mat[2] * px + mat[6] * py + mat[10] * pz + mat[14],
    ]
}

#[allow(clippy::too_many_arguments)]
fn push_checked_triangle(
    parts: &mut GltfMeshParts,
    base: u32,
    vert_count: u32,
    a: u32,
    b: u32,
    c: u32,
    face_color: Option<[u8; 3]>,
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    if a >= vert_count || b >= vert_count || c >= vert_count {
        push_warning(&mut parts.warnings, GLTF_GEOMETRY_WARNING);
        return Ok(());
    }
    let cur_faces = parts.indices.len() / 3;
    if cur_faces >= limits.max_faces {
        assert_3d_limits(0, parts.positions.len() / 3, cur_faces + 1, limits)?;
    }
    parts.indices.push(base + a);
    parts.indices.push(base + b);
    parts.indices.push(base + c);
    parts.face_colors.push(face_color);
    if face_color.is_some() {
        parts.has_any_color = true;
    }
    Ok(())
}

fn append_triangle_sequence(
    parts: &mut GltfMeshParts,
    mode: u64,
    indices: Option<&[u32]>,
    vert_count: u32,
    base: u32,
    face_color: Option<[u8; 3]>,
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    let len = indices.map_or(vert_count as usize, <[u32]>::len);
    let at = |i: usize| -> u32 {
        indices.map_or_else(
            || u32::try_from(i).unwrap_or(vert_count),
            |slice| slice.get(i).copied().unwrap_or(vert_count),
        )
    };
    if mode == MODE_TRIANGLES {
        if !len.is_multiple_of(3) {
            push_warning(&mut parts.warnings, GLTF_GEOMETRY_WARNING);
        }
        let mut i = 0;
        while i + 2 < len {
            push_checked_triangle(
                parts,
                base,
                vert_count,
                at(i),
                at(i + 1),
                at(i + 2),
                face_color,
                limits,
            )?;
            i += 3;
        }
        return Ok(());
    }
    if len < 3 {
        if len > 0 || indices.is_none() {
            push_warning(&mut parts.warnings, GLTF_GEOMETRY_WARNING);
        }
        return Ok(());
    }
    if mode == MODE_TRIANGLE_STRIP {
        for i in 0..(len - 2) {
            let (a, b, c) = (at(i), at(i + 1), at(i + 2));
            if i.is_multiple_of(2) {
                push_checked_triangle(parts, base, vert_count, a, b, c, face_color, limits)?;
            } else {
                push_checked_triangle(parts, base, vert_count, b, a, c, face_color, limits)?;
            }
        }
        return Ok(());
    }
    let pivot = at(0);
    for i in 1..(len - 1) {
        push_checked_triangle(
            parts,
            base,
            vert_count,
            pivot,
            at(i),
            at(i + 1),
            face_color,
            limits,
        )?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn append_primitive_indices(
    prim: &Value,
    mode: u64,
    vert_count: u32,
    base_vertex: u32,
    accessors: &[Value],
    views: &[Value],
    buffers: &[Vec<u8>],
    parts: &mut GltfMeshParts,
    face_color: Option<[u8; 3]>,
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    if let Some(idx_val) = prim.get("indices").filter(|v| !v.is_null()) {
        let idx_acc = idx_val
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .and_then(|i| accessors.get(i));
        let indices = match idx_acc {
            Some(acc) => read_gltf_indices(acc, views, buffers, limits)?,
            None => Vec::new(),
        };
        let expected = idx_acc
            .and_then(|a| a.get("count"))
            .and_then(Value::as_u64)
            .and_then(|n| usize::try_from(n).ok());
        if indices.is_empty() || expected != Some(indices.len()) {
            push_warning(&mut parts.warnings, GLTF_GEOMETRY_WARNING);
        }
        return append_triangle_sequence(
            parts,
            mode,
            Some(&indices),
            vert_count,
            base_vertex,
            face_color,
            limits,
        );
    }
    append_triangle_sequence(
        parts,
        mode,
        None,
        vert_count,
        base_vertex,
        face_color,
        limits,
    )
}

#[allow(clippy::cast_possible_truncation)]
pub(crate) fn append_gltf_primitive(
    prim: &Value,
    doc: &Value,
    buffers: &[Vec<u8>],
    parts: &mut GltfMeshParts,
    world_matrix: &[f64; 16],
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    let mode = prim
        .get("mode")
        .and_then(Value::as_u64)
        .unwrap_or(MODE_TRIANGLES);
    if !matches!(
        mode,
        MODE_TRIANGLES | MODE_TRIANGLE_STRIP | MODE_TRIANGLE_FAN
    ) {
        push_warning(&mut parts.warnings, GLTF_GEOMETRY_WARNING);
        return Ok(());
    }
    let accessors = doc
        .get("accessors")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    let views = doc
        .get("bufferViews")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    let pos_idx = prim
        .get("attributes")
        .and_then(|a| a.get("POSITION"))
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok());
    let Some(pos_acc) = pos_idx.and_then(|i| accessors.get(i)) else {
        push_warning(&mut parts.warnings, GLTF_GEOMETRY_WARNING);
        return Ok(());
    };
    let mat_idx = prim
        .get("material")
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok());
    let materials = doc
        .get("materials")
        .and_then(Value::as_array)
        .map(Vec::as_slice);
    let face_color = resolve_primitive_material_color(mat_idx, materials, &mut parts.warnings);
    let base_vertex = u32::try_from(parts.positions.len() / 3)
        .map_err(|_| Model3dError::open_failed("3D model vertex index overflow."))?;
    let pts = read_gltf_positions(pos_acc, views, buffers, limits)?;
    let declared_count = pos_acc
        .get("count")
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok());
    if pts.is_empty() || declared_count != Some(pts.len()) {
        push_warning(&mut parts.warnings, GLTF_GEOMETRY_WARNING);
    }
    let is_identity = *world_matrix == IDENTITY_MAT4;
    parts.positions.reserve(pts.len().saturating_mul(3));
    for pt in &pts {
        let p = if is_identity {
            *pt
        } else {
            transform_vec3(*pt, world_matrix)
        };
        parts.positions.push(p[0] as f32);
        parts.positions.push(p[1] as f32);
        parts.positions.push(p[2] as f32);
    }
    assert_3d_limits(
        0,
        parts.positions.len() / 3,
        parts.indices.len() / 3,
        limits,
    )?;
    let vert_count = u32::try_from(pts.len())
        .map_err(|_| Model3dError::open_failed("3D model vertex index overflow."))?;
    append_primitive_indices(
        prim,
        mode,
        vert_count,
        base_vertex,
        accessors,
        views,
        buffers,
        parts,
        face_color,
        limits,
    )?;
    assert_3d_limits(
        0,
        parts.positions.len() / 3,
        parts.indices.len() / 3,
        limits,
    )?;
    Ok(())
}
