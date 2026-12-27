use vellum_core::{DxfStreamEntity, parse_dxf_stream};

fn wrap_entities(body: &str) -> String {
    format!("0\nSECTION\n2\nENTITIES\n{body}0\nENDSEC\n0\nEOF\n")
}

#[test]
fn parses_true_color_420_and_deduplicates_layers_case_insensitively() {
    let dxf = wrap_entities(
        "0\nLINE\n8\nWALL\n62\n3\n420\n16711680\n10\n0\n20\n0\n11\n10\n21\n0\n\
         0\nLINE\n8\nwall\n62\n1\n10\n0\n20\n5\n11\n10\n21\n5\n",
    );
    let doc = parse_dxf_stream(&dxf).expect("dxf parse");
    assert_eq!(doc.entities.len(), 2);
    assert_eq!(doc.layers.len(), 1);
    assert!(doc.layers[0].eq_ignore_ascii_case("WALL"));
    match &doc.entities[0] {
        DxfStreamEntity::Line {
            color_index,
            true_color,
            ..
        } => {
            assert_eq!(*color_index, Some(3));
            assert_eq!(*true_color, Some(0x00ff_0000));
        }
        other => panic!("expected line, got {other:?}"),
    }
    let json = serde_json::to_string(&doc.entities[0]).expect("serialize");
    assert!(json.contains("\"trueColor\":16711680"));
}

#[test]
fn evaluates_rational_nurbs_spline_quarter_circle_on_radius_10() {
    let dxf = wrap_entities(
        "0\nSPLINE\n70\n4\n71\n2\n\
         40\n0\n40\n0\n40\n0\n40\n1\n40\n1\n40\n1\n\
         10\n10\n20\n0\n41\n1\n\
         10\n10\n20\n10\n41\n0.7071067811865476\n\
         10\n0\n20\n10\n41\n1\n",
    );
    let doc = parse_dxf_stream(&dxf).expect("dxf parse");
    assert_eq!(doc.entities.len(), 1);
    let DxfStreamEntity::LwPolyline { points, .. } = &doc.entities[0] else {
        panic!("expected lwpolyline from SPLINE");
    };
    assert!(points.len() >= 16);
    for p in points {
        let r = p.x.hypot(p.y);
        assert!(
            (r - 10.0).abs() < 1e-6,
            "point ({}, {}) radius={r}",
            p.x,
            p.y
        );
    }
}

#[test]
fn legacy_polyline_skips_frame_vertices_and_handles_polygon_and_polyface_meshes() {
    let dxf = wrap_entities(concat!(
        // Spline-fit POLYLINE: frame (flag 16) skipped, curve (flag 8) kept
        "0\nPOLYLINE\n8\nFIT\n70\n4\n",
        "0\nVERTEX\n70\n16\n10\n0\n20\n0\n",
        "0\nVERTEX\n70\n16\n10\n50\n20\n100\n",
        "0\nVERTEX\n70\n16\n10\n100\n20\n0\n",
        "0\nVERTEX\n70\n8\n10\n0\n20\n0\n",
        "0\nVERTEX\n70\n8\n10\n50\n20\n50\n",
        "0\nVERTEX\n70\n8\n10\n100\n20\n0\n",
        "0\nSEQEND\n",
        // 2x2 polygon mesh
        "0\nPOLYLINE\n8\nMESH\n70\n16\n71\n2\n72\n2\n",
        "0\nVERTEX\n70\n64\n10\n0\n20\n0\n",
        "0\nVERTEX\n70\n64\n10\n10\n20\n0\n",
        "0\nVERTEX\n70\n64\n10\n0\n20\n10\n",
        "0\nVERTEX\n70\n64\n10\n10\n20\n10\n",
        "0\nSEQEND\n",
        // Polyface triangle away from origin
        "0\nPOLYLINE\n8\nFACE\n70\n64\n",
        "0\nVERTEX\n70\n192\n10\n100\n20\n100\n",
        "0\nVERTEX\n70\n192\n10\n120\n20\n100\n",
        "0\nVERTEX\n70\n192\n10\n110\n20\n120\n",
        "0\nVERTEX\n70\n128\n10\n0\n20\n0\n71\n1\n72\n2\n73\n3\n",
        "0\nSEQEND\n",
    ));
    let doc = parse_dxf_stream(&dxf).expect("dxf parse");
    let fit: Vec<_> = doc.entities.iter().filter(|e| e.layer() == "FIT").collect();
    assert_eq!(fit.len(), 1);
    if let DxfStreamEntity::LwPolyline { points, .. } = fit[0] {
        assert_eq!(points.len(), 3);
        assert!((points[1].y - 50.0).abs() < 1e-9);
    } else {
        panic!("expected lwpolyline for FIT");
    }
    let mesh: Vec<_> = doc
        .entities
        .iter()
        .filter(|e| e.layer() == "MESH")
        .collect();
    assert_eq!(mesh.len(), 4);
    let face: Vec<_> = doc
        .entities
        .iter()
        .filter(|e| e.layer() == "FACE")
        .collect();
    assert_eq!(face.len(), 3);
    for e in face {
        if let DxfStreamEntity::Line { x1, y1, x2, y2, .. } = e {
            assert!(*x1 >= 100.0 && *y1 >= 100.0 && *x2 >= 100.0 && *y2 >= 100.0);
        } else {
            panic!("expected line for FACE edge");
        }
    }
}
