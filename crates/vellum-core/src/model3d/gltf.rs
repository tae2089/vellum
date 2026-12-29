//! glTF 2.0 JSON and GLB binary parsers emitting `ParsedMesh3d` (#1300, #1502, #3936).

use std::collections::HashMap;

use serde_json::Value;

use super::gltf_accessors::validate_gltf_extensions;
use super::gltf_prim::GltfMeshParts;
use super::gltf_scene::populate_gltf_mesh_parts;
use super::{
    Mesh3dData, Model3dError, Model3dLimits, ParsedMesh3d, assert_3d_limits, compute_bounds,
};

pub const GLTF_GEOMETRY_WARNING: &str =
    "Some glTF geometry was skipped because the mesh data is incomplete.";
pub const GLTF_IMAGES_WARNING: &str =
    "The glTF model references external images that are unavailable.";
pub const GLTF_UNSUPPORTED_MATERIAL_WARNING: &str = "Some glTF material properties (such as textures or shading maps) are unsupported and were ignored.";

const GLB_MAGIC: u32 = 0x4654_6c67; // "glTF"
const CHUNK_JSON: u32 = 0x4e4f_534a; // "JSON"
const CHUNK_BIN: u32 = 0x004e_4942; // "BIN\0"
const MAX_DISPLAY_NAME_UNITS: usize = 120;

pub(crate) fn push_warning(warnings: &mut Vec<String>, msg: &str) {
    if !warnings.iter().any(|existing| existing == msg) {
        warnings.push(msg.to_owned());
    }
}

fn is_bidi_or_control(ch: char) -> bool {
    let code = ch as u32;
    code <= 0x1f
        || (0x7f..=0x9f).contains(&code)
        || matches!(code, 0x061c | 0x200e | 0x200f)
        || (0x202a..=0x202e).contains(&code)
        || (0x2066..=0x2069).contains(&code)
}

fn sanitize_leaf_display_name(uri: &str) -> String {
    let path = uri.split(['?', '#']).next().unwrap_or("");
    let leaf = path.rsplit(['/', '\\']).next().unwrap_or("");
    let mut cleaned = String::with_capacity(leaf.len());
    let mut prev_ws = true;
    for ch in leaf.chars() {
        if is_bidi_or_control(ch) {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_ws {
                cleaned.push(' ');
                prev_ws = true;
            }
        } else {
            cleaned.push(ch);
            prev_ws = false;
        }
    }
    let trimmed = cleaned.trim();
    let normalized = if trimmed.is_empty() {
        "document"
    } else {
        trimmed
    };
    let units: usize = normalized.chars().map(char::len_utf16).sum();
    if units <= MAX_DISPLAY_NAME_UNITS {
        return normalized.to_owned();
    }
    let mut out = String::new();
    let mut used = 0_usize;
    let budget = MAX_DISPLAY_NAME_UNITS - 1;
    for ch in normalized.chars() {
        let len = ch.len_utf16();
        if used + len > budget {
            break;
        }
        out.push(ch);
        used += len;
    }
    let short = out.trim_end();
    format!("{short}\u{2026}")
}

fn b64_val(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn decode_base64(input: &[u8]) -> Result<Vec<u8>, Model3dError> {
    let mut filtered = Vec::with_capacity(input.len());
    for &b in input {
        if !b.is_ascii_whitespace() {
            filtered.push(b);
        }
    }
    let mut out = Vec::with_capacity((filtered.len() / 4) * 3);
    let mut i = 0;
    while i < filtered.len() {
        let c0 = filtered[i];
        let c1 = filtered.get(i + 1).copied().unwrap_or(b'=');
        let c2 = filtered.get(i + 2).copied().unwrap_or(b'=');
        let c3 = filtered.get(i + 3).copied().unwrap_or(b'=');
        let v0 = b64_val(c0)
            .ok_or_else(|| Model3dError::open_failed("Invalid base64 data in glTF data URI."))?;
        let v1 = b64_val(c1)
            .ok_or_else(|| Model3dError::open_failed("Invalid base64 data in glTF data URI."))?;
        out.push((v0 << 2) | (v1 >> 4));
        if c2 != b'=' {
            let v2 = b64_val(c2).ok_or_else(|| {
                Model3dError::open_failed("Invalid base64 data in glTF data URI.")
            })?;
            out.push(((v1 & 0x0f) << 4) | (v2 >> 2));
            if c3 != b'=' {
                let v3 = b64_val(c3).ok_or_else(|| {
                    Model3dError::open_failed("Invalid base64 data in glTF data URI.")
                })?;
                out.push(((v2 & 0x03) << 6) | v3);
            }
        }
        i += 4;
    }
    Ok(out)
}

fn decode_data_uri(uri: &str, limits: Model3dLimits) -> Result<Option<Vec<u8>>, Model3dError> {
    let marker = ";base64,";
    let Some(idx) = uri.find(marker) else {
        return Ok(None);
    };
    if !uri.starts_with("data:") {
        return Ok(None);
    }
    let b64 = &uri[idx + marker.length_hint()..];
    if b64.len().saturating_mul(3).div_ceil(4) > limits.max_bytes {
        assert_3d_limits(limits.max_bytes.saturating_add(1), 0, 0, limits)?;
    }
    decode_base64(b64.as_bytes()).map(Some)
}

trait StrLenHint {
    fn length_hint(&self) -> usize;
}

impl StrLenHint for str {
    fn length_hint(&self) -> usize {
        self.len()
    }
}

fn resolve_gltf_buffers<S: std::hash::BuildHasher>(
    doc: &Value,
    bin_chunk: Option<&[u8]>,
    external_buffers: Option<&HashMap<String, Vec<u8>, S>>,
    limits: Model3dLimits,
) -> Result<Vec<Vec<u8>>, Model3dError> {
    let Some(list) = doc.get("buffers").and_then(Value::as_array) else {
        return Ok(Vec::new());
    };
    let mut resolved = Vec::with_capacity(list.len());
    for buf in list {
        let uri = buf
            .get("uri")
            .and_then(Value::as_str)
            .filter(|u| !u.is_empty());
        let Some(uri) = uri else {
            resolved.push(bin_chunk.map_or_else(Vec::new, <[u8]>::to_vec));
            continue;
        };
        if let Some(inline) = decode_data_uri(uri, limits)? {
            resolved.push(inline);
            continue;
        }
        if let Some(ext) = external_buffers.and_then(|map| map.get(uri)) {
            resolved.push(ext.clone());
            continue;
        }
        let name = sanitize_leaf_display_name(uri);
        return Err(Model3dError::resource_missing(format!(
            "Missing external glTF buffer: \"{name}\"."
        )));
    }
    Ok(resolved)
}

fn build_mesh_from_gltf<S: std::hash::BuildHasher>(
    doc: &Value,
    bin_chunk: Option<&[u8]>,
    external_buffers: Option<&HashMap<String, Vec<u8>, S>>,
    limits: Model3dLimits,
) -> Result<ParsedMesh3d, Model3dError> {
    let ext_req = doc
        .get("extensionsRequired")
        .and_then(Value::as_array)
        .map(Vec::as_slice);
    validate_gltf_extensions(ext_req)?;
    let buffers = resolve_gltf_buffers(doc, bin_chunk, external_buffers, limits)?;
    let mut parts = GltfMeshParts::default();
    if doc
        .get("images")
        .and_then(Value::as_array)
        .is_some_and(|images| {
            images.iter().any(|img| {
                img.get("uri")
                    .and_then(Value::as_str)
                    .is_some_and(|u| !u.is_empty() && !u.starts_with("data:"))
            })
        })
    {
        push_warning(&mut parts.warnings, GLTF_IMAGES_WARNING);
    }
    if doc
        .get("textures")
        .and_then(Value::as_array)
        .is_some_and(|t| !t.is_empty())
    {
        push_warning(&mut parts.warnings, GLTF_UNSUPPORTED_MATERIAL_WARNING);
    }
    if doc
        .get("buffers")
        .and_then(Value::as_array)
        .is_some_and(|list| {
            list.iter().enumerate().any(|(i, buf)| {
                let declared = buf
                    .get("byteLength")
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok())
                    .unwrap_or(0);
                let actual = buffers.get(i).map_or(0, Vec::len);
                declared > actual
            })
        })
    {
        push_warning(&mut parts.warnings, GLTF_GEOMETRY_WARNING);
    }
    populate_gltf_mesh_parts(doc, &buffers, &mut parts, limits)?;
    let (center, radius) = compute_bounds(&parts.positions);
    let mesh = Mesh3dData {
        positions: parts.positions,
        indices: parts.indices,
        face_colors: parts.has_any_color.then_some(parts.face_colors),
        center,
        radius,
    };
    Ok(ParsedMesh3d {
        mesh,
        warnings: parts.warnings,
    })
}

/// Checks whether raw bytes start with the glTF 2.0 binary (`.glb`) magic header.
#[must_use]
pub fn is_glb_magic(bytes: &[u8]) -> bool {
    bytes.len() >= 12 && u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) == GLB_MAGIC
}

/// Parses a binary glTF 2.0 (`.glb`) asset into `ParsedMesh3d`.
pub fn parse_glb_mesh(bytes: &[u8], limits: Model3dLimits) -> Result<ParsedMesh3d, Model3dError> {
    assert_3d_limits(bytes.len(), 0, 0, limits)?;
    if !is_glb_magic(bytes) {
        return Err(Model3dError::open_failed(
            "Invalid GLB file: missing glTF magic header.",
        ));
    }
    let declared_len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    let total_len = bytes.len().min(declared_len);
    let mut offset = 12_usize;
    let mut doc: Option<Value> = None;
    let mut bin_chunk: Option<&[u8]> = None;
    while offset.saturating_add(8) <= total_len {
        let chunk_len = u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]) as usize;
        let chunk_type = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]);
        let start = offset + 8;
        let end = total_len.min(start.saturating_add(chunk_len));
        if chunk_type == CHUNK_JSON {
            let parsed: Value = serde_json::from_slice(&bytes[start..end])
                .map_err(|e| Model3dError::open_failed(format!("Invalid GLB JSON chunk: {e}")))?;
            doc = Some(parsed);
        } else if chunk_type == CHUNK_BIN {
            bin_chunk = Some(&bytes[start..end]);
        }
        offset = start.saturating_add(chunk_len);
    }
    let Some(doc) = doc else {
        return Err(Model3dError::open_failed(
            "Invalid GLB file: JSON chunk not found.",
        ));
    };
    build_mesh_from_gltf::<std::collections::hash_map::RandomState>(&doc, bin_chunk, None, limits)
}

/// Parses a glTF 2.0 JSON (`.gltf`) asset supporting embedded data URIs or external buffers.
pub fn parse_gltf_json_mesh<S: std::hash::BuildHasher>(
    json_bytes: &[u8],
    external_buffers: Option<&HashMap<String, Vec<u8>, S>>,
    limits: Model3dLimits,
) -> Result<ParsedMesh3d, Model3dError> {
    assert_3d_limits(json_bytes.len(), 0, 0, limits)?;
    let doc: Value = serde_json::from_slice(json_bytes)
        .map_err(|e| Model3dError::open_failed(format!("Invalid glTF JSON: {e}")))?;
    build_mesh_from_gltf(&doc, None, external_buffers, limits)
}
