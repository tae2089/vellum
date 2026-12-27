use std::fmt::Write as _;

use vellum_core::{DxfStreamEntity, parse_dxf_stream};

#[test]
fn caps_empty_block_expansion_bomb_and_warns() {
    let mut blocks = String::from("0\nBLOCK\n2\nB0\n10\n0\n20\n0\n0\nENDBLK\n");
    for i in 1..=7 {
        let _ = write!(blocks, "0\nBLOCK\n2\nB{i}\n10\n0\n20\n0\n");
        for _ in 0..8 {
            let _ = write!(blocks, "0\nINSERT\n2\nB{}\n10\n0\n20\n0\n", i - 1);
        }
        blocks.push_str("0\nENDBLK\n");
    }
    let dxf = format!(
        "0\nSECTION\n2\nBLOCKS\n{blocks}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nB7\n10\n0\n20\n0\n0\nENDSEC\n0\nEOF"
    );
    let doc = parse_dxf_stream(&dxf).expect("empty bomb should stop safely");
    assert!(doc.truncated);
    assert!(doc.warnings.iter().any(|w| w.contains("expansion count")));
}

#[test]
fn caps_expanded_points_and_keeps_normal_nested_blocks() {
    let mut poly = String::from("0\nLWPOLYLINE\n70\n0\n");
    for i in 0..1000 {
        let _ = write!(poly, "10\n{i}\n20\n{}\n", i % 10);
    }
    let bomb = format!(
        "0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nP\n10\n0\n20\n0\n{poly}0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nP\n10\n0\n20\n0\n70\n600\n71\n1\n44\n1\n0\nENDSEC\n0\nEOF"
    );
    let doc = parse_dxf_stream(&bomb).expect("point bomb should stop safely");
    assert!(doc.truncated);
    assert!(doc.warnings.iter().any(|w| w.contains("point limit")));

    let normal = "0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nLEAF\n10\n0\n20\n0\n0\nLINE\n10\n0\n20\n0\n11\n5\n21\n0\n0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nLEAF\n10\n0\n20\n0\n70\n3\n71\n2\n44\n10\n45\n5\n0\nENDSEC\n0\nEOF";
    let ok = parse_dxf_stream(normal).expect("normal array");
    assert!(!ok.truncated);
    assert_eq!(ok.entities.len(), 6);
    assert_eq!(ok.warnings, Vec::<String>::new());
}

#[test]
fn caps_spline_control_points_knots_and_text_with_warnings() {
    let mut dxf = String::from("0\nSECTION\n2\nENTITIES\n0\nSPLINE\n71\n3\n");
    for i in 0..2070 {
        let _ = write!(dxf, "40\n{i}\n");
    }
    for i in 0..2060 {
        let _ = write!(dxf, "10\n{i}\n20\n{}\n", f64::from(i % 7));
    }
    dxf.push_str("0\nTEXT\n10\n0\n20\n0\n40\n4\n1\n");
    dxf.push_str(&"X".repeat(40_000));
    dxf.push_str("\n0\nENDSEC\n0\nEOF");

    let doc = parse_dxf_stream(&dxf).expect("capped spline and text");
    let spline = doc
        .entities
        .iter()
        .find(|e| matches!(e, DxfStreamEntity::LwPolyline { .. }));
    if let Some(DxfStreamEntity::LwPolyline { points, .. }) = spline {
        assert!(points.len() <= 4097);
    } else {
        panic!("expected tessellated spline");
    }
    assert!(
        doc.warnings
            .iter()
            .any(|w| w.contains("control points capped"))
    );
    assert!(doc.warnings.iter().any(|w| w.contains("knots capped")));
    assert!(
        doc.warnings
            .iter()
            .any(|w| w.contains("exceeded maximum length"))
    );
}
