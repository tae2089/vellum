//! glTF 2.0 sparse accessor validation and slice resolution (#1698, #3936).

use serde_json::Value;

use super::Model3dError;

pub(crate) fn sparse_index_byte_size(component_type: u64) -> Result<usize, Model3dError> {
    match component_type {
        5121 => Ok(1),
        5123 => Ok(2),
        5125 => Ok(4),
        _ => Err(Model3dError::open_failed(format!(
            "Unsupported glTF sparse index componentType: {component_type}."
        ))),
    }
}

pub(crate) fn read_unsigned_scalar(bytes: &[u8], offset: usize, component_type: u64) -> u32 {
    match component_type {
        5125 => u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]),
        5123 => u32::from(u16::from_le_bytes([bytes[offset], bytes[offset + 1]])),
        _ => u32::from(bytes[offset]),
    }
}

pub(crate) fn json_usize(v: Option<&Value>) -> Option<usize> {
    v.and_then(Value::as_u64)
        .and_then(|u| usize::try_from(u).ok())
}

pub(crate) fn json_isize(v: Option<&Value>) -> Option<isize> {
    v.and_then(Value::as_i64)
        .and_then(|i| isize::try_from(i).ok())
}

pub(crate) struct SparseSlices<'a> {
    pub count: usize,
    pub idx_bytes: &'a [u8],
    pub idx_base: usize,
    pub idx_comp_size: usize,
    pub idx_comp_type: u64,
    pub val_bytes: &'a [u8],
    pub val_base: usize,
}

fn resolve_sparse_view_slice<'a>(
    buffer_view_index: Option<usize>,
    byte_offset: isize,
    required_bytes: usize,
    views: &[Value],
    buffers: &'a [Vec<u8>],
    label: &str,
) -> Result<(&'a [u8], usize), Model3dError> {
    let Some(view) = buffer_view_index.and_then(|i| views.get(i)) else {
        return Err(Model3dError::open_failed(format!(
            "glTF sparse {label} bufferView is missing."
        )));
    };
    let Some(raw) = json_usize(view.get("buffer")).and_then(|i| buffers.get(i)) else {
        return Err(Model3dError::open_failed(format!(
            "glTF sparse {label} buffer is missing."
        )));
    };
    let view_offset = json_isize(view.get("byteOffset")).unwrap_or(0);
    let view_length = json_usize(view.get("byteLength")).unwrap_or(0);
    if byte_offset < 0 || view_offset < 0 {
        return Err(Model3dError::open_failed(format!(
            "glTF sparse {label} exceed bufferView bounds."
        )));
    }
    let vo = view_offset.unsigned_abs();
    let ro = byte_offset.unsigned_abs();
    let base = vo.saturating_add(ro);
    let end = raw.len().min(vo.saturating_add(view_length));
    if base < vo || base.saturating_add(required_bytes) > end {
        return Err(Model3dError::open_failed(format!(
            "glTF sparse {label} exceed bufferView bounds."
        )));
    }
    Ok((raw.as_slice(), base))
}

pub(crate) fn resolve_sparse_slices<'a>(
    accessor: &Value,
    accessor_count: usize,
    value_elem_size: usize,
    views: &[Value],
    buffers: &'a [Vec<u8>],
) -> Result<Option<SparseSlices<'a>>, Model3dError> {
    let Some(sparse) = accessor.get("sparse").filter(|v| v.is_object()) else {
        return Ok(None);
    };
    let Some(raw_count) = sparse.get("count").and_then(Value::as_i64) else {
        return Err(Model3dError::open_failed(format!(
            "Invalid glTF sparse accessor count: {}.",
            sparse.get("count").unwrap_or(&Value::Null)
        )));
    };
    let Ok(count) = usize::try_from(raw_count) else {
        return Err(Model3dError::open_failed(format!(
            "Invalid glTF sparse accessor count: {raw_count}."
        )));
    };
    if count > accessor_count {
        return Err(Model3dError::open_failed(format!(
            "Invalid glTF sparse accessor count: {count}."
        )));
    }
    if count == 0 {
        return Ok(None);
    }
    let indices = sparse.get("indices").unwrap_or(&Value::Null);
    let values = sparse.get("values").unwrap_or(&Value::Null);
    let idx_comp_type = indices
        .get("componentType")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let idx_comp_size = sparse_index_byte_size(idx_comp_type)?;
    let (idx_bytes, idx_base) = resolve_sparse_view_slice(
        json_usize(indices.get("bufferView")),
        json_isize(indices.get("byteOffset")).unwrap_or(0),
        count.saturating_mul(idx_comp_size),
        views,
        buffers,
        "indices",
    )?;
    let (val_bytes, val_base) = resolve_sparse_view_slice(
        json_usize(values.get("bufferView")),
        json_isize(values.get("byteOffset")).unwrap_or(0),
        count.saturating_mul(value_elem_size),
        views,
        buffers,
        "values",
    )?;
    Ok(Some(SparseSlices {
        count,
        idx_bytes,
        idx_base,
        idx_comp_size,
        idx_comp_type,
        val_bytes,
        val_base,
    }))
}

pub(crate) fn checked_sparse_target(
    slices: &SparseSlices<'_>,
    entry_index: usize,
    accessor_count: usize,
) -> Result<usize, Model3dError> {
    let target = read_unsigned_scalar(
        slices.idx_bytes,
        slices.idx_base + entry_index * slices.idx_comp_size,
        slices.idx_comp_type,
    ) as usize;
    if target >= accessor_count {
        return Err(Model3dError::open_failed(format!(
            "glTF sparse index {target} exceeds accessor count ({accessor_count})."
        )));
    }
    Ok(target)
}
