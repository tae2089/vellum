//! Unit tests for pure-Rust glTF 2.0 JSON and GLB parsers (#3936).

use std::collections::HashMap;
use std::collections::hash_map::RandomState;

use serde_json::json;
use vellum_core::model3d::gltf_scene::{MAX_GLTF_NODE_DEPTH, MAX_GLTF_NODE_VISITS};
use vellum_core::model3d::{
    GLTF_GEOMETRY_WARNING, GLTF_IMAGES_WARNING, GLTF_UNSUPPORTED_MATERIAL_WARNING,
    Model3dErrorKind, Model3dLimits, parse_glb_mesh, parse_gltf_json_mesh, parse_model3d_bytes,
};

fn b64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i];
        let b1 = input.get(i + 1).copied().unwrap_or(0);
        let b2 = input.get(i + 2).copied().unwrap_or(0);
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if i + 1 < input.len() {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

fn data_uri(bytes: &[u8]) -> String {
    format!("data:application/octet-stream;base64,{}", b64_encode(bytes))
}

fn f32_bytes(vals: &[f32]) -> Vec<u8> {
    vals.iter().flat_map(|v| v.to_le_bytes()).collect()
}

fn parse_no_ext(
    bytes: &[u8],
) -> Result<vellum_core::model3d::ParsedMesh3d, vellum_core::model3d::Model3dError> {
    parse_gltf_json_mesh::<RandomState>(bytes, None, Model3dLimits::default())
}

fn make_glb(json_str: &str, bin: &[u8]) -> Vec<u8> {
    let mut json_padded = json_str.as_bytes().to_vec();
    while !json_padded.len().is_multiple_of(4) {
        json_padded.push(b' ');
    }
    let mut bin_padded = bin.to_vec();
    while !bin_padded.len().is_multiple_of(4) {
        bin_padded.push(0);
    }
    let total = 12 + 8 + json_padded.len() + 8 + bin_padded.len();
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(&0x4654_6c67_u32.to_le_bytes());
    out.extend_from_slice(&2_u32.to_le_bytes());
    out.extend_from_slice(&(u32::try_from(total).unwrap_or(0)).to_le_bytes());
    out.extend_from_slice(&(u32::try_from(json_padded.len()).unwrap_or(0)).to_le_bytes());
    out.extend_from_slice(&0x4e4f_534a_u32.to_le_bytes());
    out.extend_from_slice(&json_padded);
    out.extend_from_slice(&(u32::try_from(bin_padded.len()).unwrap_or(0)).to_le_bytes());
    out.extend_from_slice(&0x004e_4942_u32.to_le_bytes());
    out.extend_from_slice(&bin_padded);
    out
}

#[test]
fn parses_glb_and_rejects_named_external_buffer_uri() {
    let tri = f32_bytes(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
    let gltf = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "byteLength": tri.len() }],
        "bufferViews": [{ "buffer": 0, "byteLength": tri.len() }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    });
    let glb = make_glb(&gltf.to_string(), &tri);
    let Ok(parsed) = parse_glb_mesh(&glb, Model3dLimits::default()) else {
        panic!("expected GLB to parse");
    };
    assert_eq!(parsed.mesh.face_count(), 1);
    assert_eq!(parsed.warnings, Vec::<String>::new());

    let external_uri = "https://example.test/private/parts.bin?secret=1#frag";
    let gltf_ext = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "uri": external_uri, "byteLength": tri.len() }],
        "bufferViews": [{ "buffer": 0, "byteLength": tri.len() }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    });
    let glb_ext = make_glb(&gltf_ext.to_string(), &tri);
    let Err(err) = parse_glb_mesh(&glb_ext, Model3dLimits::default()) else {
        panic!("expected GLB with named external buffer URI to fail");
    };
    assert_eq!(err.kind, Model3dErrorKind::GltfResourceMissing);
    assert_eq!(err.message, "Missing external glTF buffer: \"parts.bin\".");

    let mut ext = HashMap::new();
    ext.insert(external_uri.to_owned(), tri);
    let Ok(with_ext) = parse_gltf_json_mesh(
        gltf_ext.to_string().as_bytes(),
        Some(&ext),
        Model3dLimits::default(),
    ) else {
        panic!("expected external buffer map to resolve");
    };
    assert_eq!(with_ext.mesh.face_count(), 1);
}

#[test]
fn handles_quantization_sparse_accessors_and_unsupported_extensions() {
    let draco = json!({
        "asset": { "version": "2.0" },
        "extensionsRequired": ["KHR_draco_mesh_compression"],
        "meshes": []
    });
    let Err(err) = parse_no_ext(draco.to_string().as_bytes()) else {
        panic!("expected draco extension rejection");
    };
    assert_eq!(err.kind, Model3dErrorKind::DocumentOpenFailed);
    assert!(err.message.contains("KHR_draco_mesh_compression"));

    // Normalized i16 positions with byteStride 8 + KHR_mesh_quantization
    let mut raw = vec![0_u8; 24];
    raw[8..10].copy_from_slice(&32_767_i16.to_le_bytes());
    raw[18..20].copy_from_slice(&32_767_i16.to_le_bytes());
    let quant = json!({
        "asset": { "version": "2.0" },
        "extensionsRequired": ["KHR_mesh_quantization"],
        "buffers": [{ "uri": data_uri(&raw), "byteLength": raw.len() }],
        "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": raw.len(), "byteStride": 8 }],
        "accessors": [{ "bufferView": 0, "componentType": 5122, "normalized": true, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    });
    let Ok(parsed_q) = parse_no_ext(quant.to_string().as_bytes()) else {
        panic!("expected quantized glTF to parse");
    };
    assert!((parsed_q.mesh.vertex(1)[0] - 1.0).abs() < 1e-4);
    assert!((parsed_q.mesh.vertex(2)[1] - 1.0).abs() < 1e-4);

    // Sparse positions with omitted base bufferView
    let mut sparse_bin = Vec::new();
    sparse_bin.extend_from_slice(&[1_u8, 2, 0]); // indices (padded later by offset)
    let val_off = sparse_bin.len();
    sparse_bin.extend_from_slice(&f32_bytes(&[2.0, 0.0, 0.0, 0.0, 3.0, 0.0]));
    let sparse_doc = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "uri": data_uri(&sparse_bin), "byteLength": sparse_bin.len() }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": 0, "byteLength": 2 },
            { "buffer": 0, "byteOffset": val_off, "byteLength": 24 }
        ],
        "accessors": [{
            "componentType": 5126,
            "count": 3,
            "type": "VEC3",
            "sparse": {
                "count": 2,
                "indices": { "bufferView": 0, "componentType": 5121 },
                "values": { "bufferView": 1 }
            }
        }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }]
    });
    let Ok(parsed_s) = parse_no_ext(sparse_doc.to_string().as_bytes()) else {
        panic!("expected sparse glTF to parse");
    };
    assert!((parsed_s.mesh.vertex(0)[0]).abs() < 1e-6);
    assert!((parsed_s.mesh.vertex(1)[0] - 2.0).abs() < 1e-6);
    assert!((parsed_s.mesh.vertex(2)[1] - 3.0).abs() < 1e-6);
}

#[test]
fn handles_primitive_modes_material_colors_and_warning_order() {
    let strip = f32_bytes(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0]);
    let doc = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "uri": data_uri(&strip), "byteLength": strip.len() }],
        "bufferViews": [{ "buffer": 0, "byteLength": strip.len() }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 4, "type": "VEC3" }],
        "images": [{ "uri": "https://example.test/tex.png" }],
        "materials": [{
            "pbrMetallicRoughness": { "baseColorFactor": [1.0, 0.0, 0.0, 1.0] },
            "alphaMode": "MASK"
        }],
        "meshes": [{
            "primitives": [
                { "attributes": { "POSITION": 0 }, "mode": 0 },
                { "attributes": { "POSITION": 0 }, "mode": 5, "material": 0 }
            ]
        }]
    });
    let Ok(parsed) = parse_no_ext(doc.to_string().as_bytes()) else {
        panic!("expected mixed-mode glTF to parse");
    };
    assert_eq!(parsed.mesh.indices, vec![0, 1, 2, 2, 1, 3]);
    assert_eq!(
        parsed.mesh.face_colors,
        Some(vec![Some([255, 0, 0]), Some([255, 0, 0])])
    );
    assert_eq!(
        parsed.warnings,
        vec![
            GLTF_IMAGES_WARNING.to_owned(),
            GLTF_GEOMETRY_WARNING.to_owned(),
            GLTF_UNSUPPORTED_MATERIAL_WARNING.to_owned(),
        ]
    );
}

#[test]
fn applies_scene_transforms_and_enforces_depth_visit_and_empty_checks() {
    let tri = f32_bytes(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
    let scene_doc = json!({
        "asset": { "version": "2.0" },
        "buffers": [{ "uri": data_uri(&tri), "byteLength": tri.len() }],
        "bufferViews": [{ "buffer": 0, "byteLength": tri.len() }],
        "accessors": [{ "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3" }],
        "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0 } }] }],
        "nodes": [
            { "translation": [10.0, 0.0, 0.0], "children": [1] },
            { "translation": [0.0, 5.0, 0.0], "mesh": 0 }
        ],
        "scene": 0,
        "scenes": [{ "nodes": [0] }]
    });
    let Ok(parsed) = parse_model3d_bytes(
        scene_doc.to_string().as_bytes(),
        "scene.gltf",
        "model/gltf+json",
        Model3dLimits::default(),
    ) else {
        panic!("expected scene glTF to parse");
    };
    assert!((parsed.mesh.vertex(0)[0] - 10.0).abs() < 1e-5);
    assert!((parsed.mesh.vertex(0)[1] - 5.0).abs() < 1e-5);

    // Depth limit
    let deep_nodes: Vec<_> = (0..=(MAX_GLTF_NODE_DEPTH + 1))
        .map(|i| {
            if i <= MAX_GLTF_NODE_DEPTH {
                json!({ "children": [i + 1] })
            } else {
                json!({})
            }
        })
        .collect();
    let deep_doc =
        json!({ "asset": { "version": "2.0" }, "nodes": deep_nodes, "scenes": [{ "nodes": [0] }] });
    let Err(depth_err) = parse_no_ext(deep_doc.to_string().as_bytes()) else {
        panic!("expected depth limit error");
    };
    assert!(depth_err.message.contains(&MAX_GLTF_NODE_DEPTH.to_string()));

    // Visit limit (empty nodes counted)
    let many_roots: Vec<_> = (0..=MAX_GLTF_NODE_VISITS).map(|_| json!({})).collect();
    let root_ids: Vec<usize> = (0..=MAX_GLTF_NODE_VISITS).collect();
    let visit_doc = json!({ "asset": { "version": "2.0" }, "nodes": many_roots, "scenes": [{ "nodes": root_ids }] });
    let Err(visit_err) = parse_no_ext(visit_doc.to_string().as_bytes()) else {
        panic!("expected visit limit error");
    };
    assert!(
        visit_err
            .message
            .contains(&MAX_GLTF_NODE_VISITS.to_string())
    );

    // Empty OBJ rejection in dispatch
    let Err(empty_err) =
        parse_model3d_bytes(b"hello", "empty.obj", "model/obj", Model3dLimits::default())
    else {
        panic!("expected empty mesh error");
    };
    assert_eq!(
        empty_err.message,
        "3D model \"empty.obj\" contains no renderable faces."
    );
}
