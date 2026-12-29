//! glTF 2.0 material `baseColorFactor` sRGB conversion and unsupported-feature warnings (#1697, #3936).

use serde_json::Value;

use super::gltf::{GLTF_GEOMETRY_WARNING, GLTF_UNSUPPORTED_MATERIAL_WARNING, push_warning};

/// Converts a linear glTF color channel in `[0, 1]` to an sRGB byte in `[0, 255]`.
#[must_use]
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
pub fn linear_to_srgb_byte(value: f64) -> u8 {
    let safe = if value.is_finite() { value } else { 1.0 };
    let clamped = safe.clamp(0.0, 1.0);
    let srgb = if clamped <= 0.003_130_8 {
        clamped * 12.92
    } else {
        1.055 * clamped.powf(1.0 / 2.4) - 0.055
    };
    (srgb.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn has_unsupported_material_features(mat: &Value) -> bool {
    if let Some(pbr) = mat.get("pbrMetallicRoughness").and_then(Value::as_object) {
        if pbr.contains_key("baseColorTexture") || pbr.contains_key("metallicRoughnessTexture") {
            return true;
        }
        if let Some(alpha) = pbr
            .get("baseColorFactor")
            .and_then(Value::as_array)
            .and_then(|arr| arr.get(3))
            .and_then(Value::as_f64)
            && alpha.is_finite()
            && alpha < 1.0
        {
            return true;
        }
    }
    if mat.get("normalTexture").is_some_and(|v| !v.is_null())
        || mat.get("occlusionTexture").is_some_and(|v| !v.is_null())
        || mat.get("emissiveTexture").is_some_and(|v| !v.is_null())
    {
        return true;
    }
    if mat
        .get("emissiveFactor")
        .and_then(Value::as_array)
        .is_some_and(|arr| {
            arr.iter()
                .filter_map(Value::as_f64)
                .any(|c| c.is_finite() && c > 0.0)
        })
    {
        return true;
    }
    if matches!(
        mat.get("alphaMode").and_then(Value::as_str),
        Some("BLEND" | "MASK")
    ) {
        return true;
    }
    mat.get("extensions")
        .and_then(Value::as_object)
        .is_some_and(|obj| !obj.is_empty())
}

/// Resolves a glTF primitive's `baseColorFactor` to an sRGB tuple and records warnings (#1697).
pub fn resolve_primitive_material_color(
    material_index: Option<usize>,
    materials: Option<&[Value]>,
    warnings: &mut Vec<String>,
) -> Option<[u8; 3]> {
    let idx = material_index?;
    let Some(mat) = materials.and_then(|m| m.get(idx)).filter(|v| v.is_object()) else {
        push_warning(warnings, GLTF_GEOMETRY_WARNING);
        return None;
    };
    if has_unsupported_material_features(mat) {
        push_warning(warnings, GLTF_UNSUPPORTED_MATERIAL_WARNING);
    }
    let factor = mat
        .get("pbrMetallicRoughness")
        .and_then(|p| p.get("baseColorFactor"))
        .and_then(Value::as_array)?;
    if factor.len() < 3 {
        return None;
    }
    let r = factor[0].as_f64()?;
    let g = factor[1].as_f64()?;
    let b = factor[2].as_f64()?;
    Some([
        linear_to_srgb_byte(r),
        linear_to_srgb_byte(g),
        linear_to_srgb_byte(b),
    ])
}
