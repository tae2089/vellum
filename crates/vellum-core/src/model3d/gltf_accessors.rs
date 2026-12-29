//! glTF 2.0 extension validation and accessor decoding (quantization, stride, sparse) (#1501, #1698, #3936).

use serde_json::Value;

use super::gltf_sparse::{
    checked_sparse_target, json_isize, json_usize, read_unsigned_scalar, resolve_sparse_slices,
    sparse_index_byte_size,
};
use super::{Model3dError, Model3dLimits, assert_3d_limits};

/// Validates that all `extensionsRequired` entries are supported (#1501, #1502).
pub fn validate_gltf_extensions(extensions_required: Option<&[Value]>) -> Result<(), Model3dError> {
    let Some(list) = extensions_required else {
        return Ok(());
    };
    for ext in list {
        if let Some(name) = ext.as_str()
            && name != "KHR_mesh_quantization"
        {
            return Err(Model3dError::open_failed(format!(
                "Unsupported required glTF extension: \"{name}\"."
            )));
        }
    }
    Ok(())
}

fn component_byte_size(component_type: u64) -> Result<usize, Model3dError> {
    match component_type {
        5126 | 5125 => Ok(4),
        5122 | 5123 => Ok(2),
        5120 | 5121 => Ok(1),
        _ => Err(Model3dError::open_failed(format!(
            "Unsupported glTF accessor componentType: {component_type}."
        ))),
    }
}

fn read_scalar(bytes: &[u8], offset: usize, component_type: u64, normalized: bool) -> f64 {
    match component_type {
        5126 => f64::from(f32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ])),
        5120 => {
            let v = f64::from(i8::from_le_bytes([bytes[offset]]));
            if normalized { (v / 127.0).max(-1.0) } else { v }
        }
        5121 => {
            let v = f64::from(bytes[offset]);
            if normalized { v / 255.0 } else { v }
        }
        5122 => {
            let v = f64::from(i16::from_le_bytes([bytes[offset], bytes[offset + 1]]));
            if normalized {
                (v / 32_767.0).max(-1.0)
            } else {
                v
            }
        }
        5123 => {
            let v = f64::from(u16::from_le_bytes([bytes[offset], bytes[offset + 1]]));
            if normalized { v / 65_535.0 } else { v }
        }
        _ => 0.0,
    }
}

fn resolve_base_slice<'a>(
    accessor: &Value,
    views: &[Value],
    buffers: &'a [Vec<u8>],
    default_stride: usize,
) -> Option<(&'a [u8], usize, usize, usize)> {
    let view = views.get(json_usize(accessor.get("bufferView"))?)?;
    let raw = buffers.get(json_usize(view.get("buffer"))?)?;
    let view_offset = json_isize(view.get("byteOffset")).unwrap_or(0);
    let acc_offset = json_isize(accessor.get("byteOffset")).unwrap_or(0);
    if view_offset < 0 {
        return None;
    }
    let vo = view_offset.unsigned_abs();
    let base_signed = view_offset.checked_add(acc_offset)?;
    if base_signed < 0 {
        return None;
    }
    let base = base_signed.unsigned_abs();
    if base < vo {
        return None;
    }
    let view_length = json_usize(view.get("byteLength")).unwrap_or(0);
    let end = raw.len().min(vo.saturating_add(view_length));
    let stride = json_usize(view.get("byteStride"))
        .filter(|&s| s >= default_stride)
        .unwrap_or(default_stride);
    Some((raw.as_slice(), base, end, stride))
}

fn parse_accessor_count(accessor: &Value) -> Result<usize, Model3dError> {
    let Some(n) = accessor.get("count").and_then(Value::as_i64) else {
        return Err(Model3dError::open_failed(format!(
            "Invalid glTF accessor count: {}.",
            accessor.get("count").unwrap_or(&Value::Null)
        )));
    };
    usize::try_from(n)
        .map_err(|_| Model3dError::open_failed(format!("Invalid glTF accessor count: {n}.")))
}

/// Reads glTF `POSITION` accessors supporting quantization, `byteStride`, and `sparse` overrides (#1501, #1698).
pub fn read_gltf_positions(
    accessor: &Value,
    views: &[Value],
    buffers: &[Vec<u8>],
    limits: Model3dLimits,
) -> Result<Vec<[f64; 3]>, Model3dError> {
    let comp_type = accessor
        .get("componentType")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let comp_size = component_byte_size(comp_type)?;
    let normalized = accessor
        .get("normalized")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let vec_size = comp_size * 3;
    let has_bv = accessor.get("bufferView").is_some_and(|v| !v.is_null());
    let has_sparse = accessor.get("sparse").is_some_and(Value::is_object);
    let count = if has_bv || has_sparse {
        json_usize(accessor.get("count"))
    } else {
        Some(0)
    };
    let mut out = if !has_bv {
        if has_sparse {
            let c = parse_accessor_count(accessor)?;
            assert_3d_limits(0, c, 0, limits)?;
            vec![[0.0_f64; 3]; c]
        } else {
            Vec::new()
        }
    } else if let Some((raw, base, end, stride)) =
        resolve_base_slice(accessor, views, buffers, vec_size)
    {
        let c = count.unwrap_or(0);
        let mut pts = Vec::with_capacity(c.min(limits.max_vertices));
        for i in 0..c {
            let Some(off) = i.checked_mul(stride).and_then(|d| base.checked_add(d)) else {
                break;
            };
            if off.saturating_add(vec_size) > end {
                break;
            }
            pts.push([
                read_scalar(raw, off, comp_type, normalized),
                read_scalar(raw, off + comp_size, comp_type, normalized),
                read_scalar(raw, off + comp_size * 2, comp_type, normalized),
            ]);
        }
        pts
    } else {
        Vec::new()
    };

    if has_sparse {
        let c = count.unwrap_or_else(|| parse_accessor_count(accessor).unwrap_or(0));
        if let Some(slices) = resolve_sparse_slices(accessor, c, vec_size, views, buffers)? {
            for i in 0..slices.count {
                let target = checked_sparse_target(&slices, i, c)?;
                if target >= out.len() {
                    continue;
                }
                let off = slices.val_base + i * vec_size;
                out[target] = [
                    read_scalar(slices.val_bytes, off, comp_type, normalized),
                    read_scalar(slices.val_bytes, off + comp_size, comp_type, normalized),
                    read_scalar(slices.val_bytes, off + comp_size * 2, comp_type, normalized),
                ];
            }
        }
    }
    Ok(out)
}

/// Reads glTF `SCALAR` index accessors supporting `sparse` overrides and omitted base `bufferView` (#1698).
pub fn read_gltf_indices(
    accessor: &Value,
    views: &[Value],
    buffers: &[Vec<u8>],
    limits: Model3dLimits,
) -> Result<Vec<u32>, Model3dError> {
    let comp_type = accessor
        .get("componentType")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let comp_size = sparse_index_byte_size(comp_type)?;
    let has_bv = accessor.get("bufferView").is_some_and(|v| !v.is_null());
    let has_sparse = accessor.get("sparse").is_some_and(Value::is_object);
    let mut indices = if !has_bv {
        if has_sparse {
            let c = parse_accessor_count(accessor)?;
            if c > limits.max_faces.saturating_mul(3) {
                assert_3d_limits(0, 0, c.div_ceil(3), limits)?;
            }
            vec![0_u32; c]
        } else {
            Vec::new()
        }
    } else if let Some((raw, base, end, _)) =
        resolve_base_slice(accessor, views, buffers, comp_size)
    {
        let c = json_usize(accessor.get("count")).unwrap_or(0);
        let mut out = Vec::with_capacity(c.min(limits.max_faces.saturating_mul(3)));
        for i in 0..c {
            let Some(off) = i.checked_mul(comp_size).and_then(|d| base.checked_add(d)) else {
                break;
            };
            if off.saturating_add(comp_size) > end {
                break;
            }
            out.push(read_unsigned_scalar(raw, off, comp_type));
        }
        out
    } else {
        Vec::new()
    };

    if has_sparse {
        let c = json_usize(accessor.get("count")).unwrap_or(0);
        if let Some(slices) = resolve_sparse_slices(accessor, c, comp_size, views, buffers)? {
            for i in 0..slices.count {
                let target = checked_sparse_target(&slices, i, c)?;
                if target >= indices.len() {
                    continue;
                }
                indices[target] = read_unsigned_scalar(
                    slices.val_bytes,
                    slices.val_base + i * comp_size,
                    comp_type,
                );
            }
        }
    }
    Ok(indices)
}
