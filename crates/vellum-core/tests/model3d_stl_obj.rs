//! Unit tests for pure-Rust Binary/ASCII STL and OBJ parsers (#3934).

use vellum_core::model3d::{
    MAX_OBJ_FACE_VERTICES, Model3dErrorKind, Model3dLimits, parse_obj_mesh, parse_stl_mesh,
};

fn make_binary_stl(tris: &[[[f32; 3]; 3]], header: &[u8]) -> Vec<u8> {
    let mut out = vec![0_u8; 84 + tris.len() * 50];
    let copy_len = header.len().min(80);
    out[..copy_len].copy_from_slice(&header[..copy_len]);
    let count_u32 = u32::try_from(tris.len()).unwrap_or(0);
    out[80..84].copy_from_slice(&count_u32.to_le_bytes());
    for (i, tri) in tris.iter().enumerate() {
        let base = 84 + i * 50;
        for (v, pt) in tri.iter().enumerate() {
            let p = base + 12 + v * 12;
            out[p..p + 4].copy_from_slice(&pt[0].to_le_bytes());
            out[p + 4..p + 8].copy_from_slice(&pt[1].to_le_bytes());
            out[p + 8..p + 12].copy_from_slice(&pt[2].to_le_bytes());
        }
    }
    out
}

#[test]
fn parses_binary_stl_and_solid_header_binary_stl() {
    let tri = [[[0.0_f32, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]];
    let plain = make_binary_stl(&tri, b"binary part");
    let Ok(mesh) = parse_stl_mesh(&plain, Model3dLimits::default()) else {
        panic!("expected binary STL to parse");
    };
    assert_eq!(mesh.vertex_count(), 3);
    assert_eq!(mesh.face_count(), 1);
    assert_eq!(mesh.indices, vec![0, 1, 2]);
    assert!((mesh.center[0] - 0.5).abs() < 1e-6);

    let solid_bin = make_binary_stl(&tri, b"solid facet endsolid");
    let Ok(mesh2) = parse_stl_mesh(&solid_bin, Model3dLimits::default()) else {
        panic!("expected solid-prefixed binary STL to parse");
    };
    assert_eq!(mesh2.face_count(), 1);
    assert_eq!(mesh2.vertex_count(), 3);
}

#[test]
fn rejects_spoofed_count_before_truncation_in_binary_stl() {
    let mut spoofed = vec![0_u8; 84];
    spoofed[80..84].copy_from_slice(&9_000_000_u32.to_le_bytes());
    let Err(err) = parse_stl_mesh(&spoofed, Model3dLimits::default()) else {
        panic!("expected spoofed triangle count to fail");
    };
    assert_eq!(err.kind, Model3dErrorKind::DocumentOpenFailed);
    assert!(err.message.contains("exceeds limit"));

    let mut truncated = vec![0_u8; 84 + 10];
    truncated[80..84].copy_from_slice(&1_u32.to_le_bytes());
    let Err(err2) = parse_stl_mesh(&truncated, Model3dLimits::default()) else {
        panic!("expected truncated binary STL to fail");
    };
    assert!(
        err2.message
            .contains("Corrupted or truncated binary STL file")
    );
    assert!(err2.message.contains("expected 134 bytes, got 94"));
}

#[test]
fn parses_ascii_stl_including_multiple_vertices_per_line() {
    let ascii = b"solid tri
      facet normal 0 0 1
        outer loop
          vertex 0 0 0 vertex 2 0 0 vertex 0 2 0
        endloop
      endfacet
    endsolid tri";
    let Ok(mesh) = parse_stl_mesh(ascii, Model3dLimits::default()) else {
        panic!("expected ASCII STL to parse");
    };
    assert_eq!(mesh.vertex_count(), 3);
    assert_eq!(mesh.face_count(), 1);
    assert!((mesh.center[0] - 1.0).abs() < 1e-6);
    assert!((mesh.center[1] - 1.0).abs() < 1e-6);
}

#[test]
fn parses_obj_quad_negative_indices_and_line_continuations() {
    let obj = b"# comment\n\
        v 0 0 0\n\
        v 1 0 0\n\
        v 1 1 0\n\
        v 0 1 0\n\
        vn 0 0 1\n\
        f 1/1/1 2//1 \\\n\
        -2 -1\n";
    let Ok(mesh) = parse_obj_mesh(obj, Model3dLimits::default()) else {
        panic!("expected OBJ to parse");
    };
    assert_eq!(mesh.vertex_count(), 4);
    assert_eq!(mesh.face_count(), 2);
    assert_eq!(mesh.indices, vec![0, 1, 2, 0, 2, 3]);
    assert!((mesh.center[0] - 0.5).abs() < 1e-6);
    assert!((mesh.center[1] - 0.5).abs() < 1e-6);
}

#[test]
fn ear_clips_concave_obj_polygon_without_filling_cutout() {
    // U-shaped concave polygon where centroid/gap around (1.5, 1.5) must stay empty.
    let obj = b"\
        v 0 0 0\n\
        v 3 0 0\n\
        v 3 2 0\n\
        v 2 2 0\n\
        v 2 1 0\n\
        v 1 1 0\n\
        v 1 2 0\n\
        v 0 2 0\n\
        f 1 2 3 4 5 6 7 8\n";
    let Ok(mesh) = parse_obj_mesh(obj, Model3dLimits::default()) else {
        panic!("expected concave OBJ to parse");
    };
    assert_eq!(mesh.face_count(), 6);
    let px = 1.5_f64;
    let py = 1.5_f64;
    for tri in mesh.indices.as_chunks::<3>().0 {
        let a = mesh.vertex(tri[0] as usize);
        let b = mesh.vertex(tri[1] as usize);
        let c = mesh.vertex(tri[2] as usize);
        let o1 = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
        let o2 = (c[0] - b[0]) * (py - b[1]) - (c[1] - b[1]) * (px - b[0]);
        let o3 = (a[0] - c[0]) * (py - c[1]) - (a[1] - c[1]) * (px - c[0]);
        let inside = o1 > 1e-9 && o2 > 1e-9 && o3 > 1e-9;
        assert!(!inside, "triangle filled concave cutout");
    }
}

#[test]
fn enforces_obj_face_vertex_cap_even_for_invalid_tokens() {
    let mut spam = String::from("v 0 0 0\nv 1 0 0\nv 0 1 0\nf ");
    for _ in 0..=10 {
        spam.push_str("999 ");
    }
    let limits = Model3dLimits {
        max_obj_face_vertices: 10,
        ..Model3dLimits::default()
    };
    let Err(err) = parse_obj_mesh(spam.as_bytes(), limits) else {
        panic!("expected spam face to exceed limit");
    };
    assert_eq!(err.kind, Model3dErrorKind::DocumentOpenFailed);
    assert_eq!(err.message, "OBJ face vertex count exceeds limit (10).");

    let mut default_over = String::from("v 0 0 0\nv 1 0 0\nv 0 1 0\nf ");
    for _ in 0..=MAX_OBJ_FACE_VERTICES {
        default_over.push_str("1 ");
    }
    let Err(err2) = parse_obj_mesh(default_over.as_bytes(), Model3dLimits::default()) else {
        panic!("expected default face cap to trigger");
    };
    assert!(err2.message.contains(&MAX_OBJ_FACE_VERTICES.to_string()));
}

#[test]
fn enforces_byte_vertex_and_face_limits() {
    let small_bytes = Model3dLimits {
        max_bytes: 5,
        ..Model3dLimits::default()
    };
    let Err(err) = parse_obj_mesh(b"v 0 0 0", small_bytes) else {
        panic!("expected byte limit error");
    };
    assert_eq!(err.message, "3D model size (7 bytes) exceeds limit (5).");

    let small_verts = Model3dLimits {
        max_vertices: 2,
        ..Model3dLimits::default()
    };
    let Err(err2) = parse_obj_mesh(b"v 0 0 0\nv 1 0 0\nv 0 1 0\n", small_verts) else {
        panic!("expected vertex limit error");
    };
    assert_eq!(err2.message, "3D model vertex count (3) exceeds limit (2).");
}

#[test]
fn parses_ascii_stl_with_facets_beyond_the_previous_probe() {
    let head = "solid long\n";
    let facet = "facet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid long\n";
    for offset in [511, 512, 513, head.len() + 510, 8_192] {
        let text = format!("{head}{}{facet}", " ".repeat(offset - head.len()));
        let mesh = parse_stl_mesh(text.as_bytes(), Model3dLimits::default())
            .unwrap_or_else(|err| panic!("expected ASCII STL at byte {offset}: {}", err.message));
        assert_eq!(mesh.indices, [0, 1, 2]);
        assert_eq!(
            mesh.positions,
            [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]
        );
    }
}

#[test]
fn rejects_truncated_binary_stl_with_ascii_syntax_in_its_header() {
    let tri = [[[0.0_f32, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]];
    let bytes = make_binary_stl(&tri, b"solid misleading\nfacet normal 0 0 1\n");
    let err = parse_stl_mesh(&bytes[..94], Model3dLimits::default())
        .expect_err("binary records are truncated despite the header text");
    assert!(err.message.contains("expected 134 bytes, got 94"));
}
