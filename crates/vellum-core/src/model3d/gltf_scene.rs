//! glTF 2.0 scene graph traversal and depth/visit/cycle limits (#1230, #1285, #3936).

use std::collections::HashSet;

use serde_json::Value;

use super::gltf::{GLTF_GEOMETRY_WARNING, push_warning};
use super::gltf_prim::{
    GltfMeshParts, IDENTITY_MAT4, append_gltf_primitive, multiply_mat4, node_local_matrix,
};
use super::{Model3dError, Model3dLimits};

pub use super::gltf_prim::GltfMeshParts as MeshParts;

/// Maximum total glTF scene nodes visited during traversal (including empty nodes, #1285).
pub const MAX_GLTF_NODE_VISITS: usize = 10_000;
/// Maximum glTF scene graph nesting depth (#1285).
pub const MAX_GLTF_NODE_DEPTH: usize = 64;

struct TraversalState {
    visiting: HashSet<usize>,
    visited: HashSet<usize>,
    visited_count: usize,
}

fn validate_node_index(
    val: &Value,
    node_count: usize,
    context: &str,
) -> Result<usize, Model3dError> {
    if let Some(u) = val.as_u64()
        && let Ok(idx) = usize::try_from(u)
        && idx < node_count
    {
        return Ok(idx);
    }
    Err(Model3dError::open_failed(format!(
        "Invalid glTF node index {val} in {context}."
    )))
}

fn resolve_orphan_roots(nodes: &[Value]) -> Result<Vec<usize>, Model3dError> {
    let mut children = HashSet::new();
    for (i, node) in nodes.iter().enumerate() {
        if !node.is_object() {
            return Err(Model3dError::open_failed(format!(
                "Invalid glTF node entry at index {i}."
            )));
        }
        if let Some(ch_val) = node.get("children") {
            let Some(ch_arr) = ch_val.as_array() else {
                return Err(Model3dError::open_failed(format!(
                    "Invalid glTF node children array at index {i}."
                )));
            };
            let ctx = format!("node {i}.children");
            for child in ch_arr {
                children.insert(validate_node_index(child, nodes.len(), &ctx)?);
            }
        }
    }
    let roots: Vec<usize> = (0..nodes.len()).filter(|i| !children.contains(i)).collect();
    if !nodes.is_empty() && roots.is_empty() {
        return Err(Model3dError::open_failed(
            "glTF scene contains a cyclic node reference.",
        ));
    }
    Ok(roots)
}

fn resolve_root_nodes(
    doc: &Value,
    nodes: &[Value],
    warnings: &mut Vec<String>,
) -> Result<Vec<usize>, Model3dError> {
    if let Some(scenes_val) = doc.get("scenes") {
        let Some(scenes) = scenes_val.as_array() else {
            return Err(Model3dError::open_failed("Invalid glTF scenes array."));
        };
        let scene_idx = match doc.get("scene") {
            None | Some(Value::Null) => 0_usize,
            Some(v) => {
                if let Some(idx) = v.as_u64().and_then(|u| usize::try_from(u).ok()) {
                    idx
                } else {
                    push_warning(warnings, GLTF_GEOMETRY_WARNING);
                    return Ok(Vec::new());
                }
            }
        };
        let Some(active) = scenes.get(scene_idx).filter(|v| v.is_object()) else {
            push_warning(warnings, GLTF_GEOMETRY_WARNING);
            return Ok(Vec::new());
        };
        let Some(nodes_val) = active.get("nodes") else {
            return Ok(Vec::new());
        };
        let Some(arr) = nodes_val.as_array() else {
            return Err(Model3dError::open_failed(format!(
                "Invalid glTF scene nodes array at scene {scene_idx}."
            )));
        };
        let mut out = Vec::with_capacity(arr.len());
        for val in arr {
            out.push(validate_node_index(val, nodes.len(), "scene graph")?);
        }
        return Ok(out);
    }
    resolve_orphan_roots(nodes)
}

#[allow(clippy::too_many_arguments)]
fn visit_gltf_node(
    node_index: usize,
    depth: usize,
    parent_matrix: &[f64; 16],
    doc: &Value,
    nodes: &[Value],
    buffers: &[Vec<u8>],
    parts: &mut GltfMeshParts,
    state: &mut TraversalState,
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    if depth > MAX_GLTF_NODE_DEPTH {
        return Err(Model3dError::open_failed(format!(
            "glTF scene node nesting depth exceeds limit ({MAX_GLTF_NODE_DEPTH})."
        )));
    }
    state.visited_count += 1;
    if state.visited_count > MAX_GLTF_NODE_VISITS {
        return Err(Model3dError::open_failed(format!(
            "glTF scene node visit count exceeds limit ({MAX_GLTF_NODE_VISITS})."
        )));
    }
    if state.visiting.contains(&node_index) {
        return Err(Model3dError::open_failed(format!(
            "glTF scene contains a cyclic node reference at index {node_index}."
        )));
    }
    if state.visited.contains(&node_index) {
        return Err(Model3dError::open_failed(format!(
            "glTF scene node {node_index} is referenced more than once."
        )));
    }
    let Some(node) = nodes.get(node_index).filter(|v| v.is_object()) else {
        return Err(Model3dError::open_failed(format!(
            "Invalid glTF node entry at index {node_index}."
        )));
    };
    state.visiting.insert(node_index);
    state.visited.insert(node_index);

    let world = multiply_mat4(parent_matrix, &node_local_matrix(node));
    if let Some(mesh_idx) = node
        .get("mesh")
        .and_then(Value::as_u64)
        .and_then(|u| usize::try_from(u).ok())
    {
        let mesh = doc
            .get("meshes")
            .and_then(Value::as_array)
            .and_then(|m| m.get(mesh_idx));
        let prims = mesh
            .and_then(|m| m.get("primitives"))
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        if prims.is_empty() {
            push_warning(&mut parts.warnings, GLTF_GEOMETRY_WARNING);
        }
        for prim in prims {
            append_gltf_primitive(prim, doc, buffers, parts, &world, limits)?;
        }
    }
    if let Some(ch_val) = node.get("children") {
        let Some(ch_arr) = ch_val.as_array() else {
            return Err(Model3dError::open_failed(format!(
                "Invalid glTF node children array at index {node_index}."
            )));
        };
        for child in ch_arr {
            let child_idx = validate_node_index(child, nodes.len(), "scene graph")?;
            visit_gltf_node(
                child_idx,
                depth + 1,
                &world,
                doc,
                nodes,
                buffers,
                parts,
                state,
                limits,
            )?;
        }
    }
    state.visiting.remove(&node_index);
    Ok(())
}

/// Traverses a glTF document's active scene (or meshes if no nodes exist) with strict caps.
pub fn populate_gltf_mesh_parts(
    doc: &Value,
    buffers: &[Vec<u8>],
    parts: &mut GltfMeshParts,
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    if let Some(nodes) = doc.get("nodes").and_then(Value::as_array)
        && !nodes.is_empty()
    {
        let roots = resolve_root_nodes(doc, nodes, &mut parts.warnings)?;
        let mut state = TraversalState {
            visiting: HashSet::new(),
            visited: HashSet::new(),
            visited_count: 0,
        };
        for root_idx in roots {
            visit_gltf_node(
                root_idx,
                0,
                &IDENTITY_MAT4,
                doc,
                nodes,
                buffers,
                parts,
                &mut state,
                limits,
            )?;
        }
        return Ok(());
    }
    if let Some(meshes) = doc.get("meshes").and_then(Value::as_array) {
        for mesh in meshes {
            let prims = mesh
                .get("primitives")
                .and_then(Value::as_array)
                .map_or(&[][..], Vec::as_slice);
            if prims.is_empty() {
                push_warning(&mut parts.warnings, GLTF_GEOMETRY_WARNING);
            }
            for prim in prims {
                append_gltf_primitive(prim, doc, buffers, parts, &IDENTITY_MAT4, limits)?;
            }
        }
    }
    Ok(())
}
