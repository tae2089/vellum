use vellum_core::{DxfStreamEntity, parse_dxf_stream};

#[test]
fn parses_blocks_insert_ellipse_spline_hatch_and_camel_case_json() {
    let dxf = "\
0\nSECTION\n2\nBLOCKS\n\
0\nBLOCK\n2\nBOX\n10\n0\n20\n0\n\
0\nLINE\n8\n0\n62\n3\n10\n0\n20\n0\n11\n10\n21\n0\n\
0\nENDBLK\n\
0\nENDSEC\n\
0\nSECTION\n2\nENTITIES\n\
0\nINSERT\n8\nSTRUCT\n2\nBOX\n10\n100\n20\n200\n41\n2\n42\n2\n50\n90\n\
0\nELLIPSE\n8\nCURVE\n62\n5\n10\n10\n20\n20\n11\n30\n21\n0\n40\n0.5\n41\n0\n42\n6.283185\n\
0\nSPLINE\n8\nCURVE\n70\n0\n71\n3\n11\n0\n21\n0\n11\n10\n21\n20\n11\n20\n21\n0\n\
0\nHATCH\n8\nFILL\n62\n1\n92\n2\n93\n4\n10\n0\n20\n0\n10\n100\n20\n0\n10\n100\n20\n100\n10\n0\n20\n100\n98\n1\n\
0\nENDSEC\n0\nEOF\n";

    let doc = parse_dxf_stream(dxf).expect("parse full dxf");
    assert!(!doc.truncated);
    assert!(doc.layers.contains(&"STRUCT".to_string()));
    assert!(doc.layers.contains(&"CURVE".to_string()));
    assert!(doc.layers.contains(&"FILL".to_string()));

    // First entity: INSERT of BOX scaled 2x rotated 90deg at (100, 200) -> (100,200) to (100,220)
    match &doc.entities[0] {
        DxfStreamEntity::Line {
            layer,
            color_index,
            x1,
            y1,
            x2,
            y2,
            ..
        } => {
            assert_eq!(layer, "STRUCT");
            assert_eq!(*color_index, Some(3));
            assert!((*x1 - 100.0).abs() < 1e-6 && (*y1 - 200.0).abs() < 1e-6);
            assert!((*x2 - 100.0).abs() < 1e-6 && (*y2 - 220.0).abs() < 1e-6);
        }
        other => panic!("expected transformed line, got {other:?}"),
    }

    // Second entity: ELLIPSE
    assert!(matches!(
        &doc.entities[1],
        DxfStreamEntity::Ellipse {
            color_index: Some(5),
            ..
        }
    ));

    // Third entity: SPLINE tessellated to lwpolyline
    assert!(matches!(
        &doc.entities[2],
        DxfStreamEntity::LwPolyline { points, .. } if points.len() > 4
    ));

    // HATCH emitted outer loop + fill lines
    assert!(doc.entities.len() > 5);

    // Verify camelCase JSON field serialization
    let json = serde_json::to_string(&doc).expect("json");
    assert!(json.contains("\"colorIndex\""));
    assert!(json.contains("\"majorX\""));
    assert!(json.contains("\"startParam\""));
    assert!(json.contains("\"kind\":\"lwpolyline\""));
    assert!(!json.contains("\"lwPolyline\""));
    assert!(!json.contains("\"color_index\""));
    assert!(!json.contains("\"major_x\""));
}
