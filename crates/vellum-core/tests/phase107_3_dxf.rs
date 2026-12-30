use std::fmt::Write as _;
use vellum_core::{DxfStreamEntity, parse_dxf_stream};

fn wrap_entities(body: &str) -> String {
    format!("0\nSECTION\n2\nENTITIES\n{body}0\nENDSEC\n0\nEOF\n")
}

fn wrap_spline(
    degree: usize,
    knots: impl IntoIterator<Item = f64>,
    control: &[(f64, f64)],
) -> String {
    let mut body = format!("0\nSPLINE\n71\n{degree}\n");
    for knot in knots {
        writeln!(body, "40\n{knot}").expect("write knot");
    }
    for (x, y) in control {
        writeln!(body, "10\n{x}\n20\n{y}").expect("write control point");
    }
    wrap_entities(&body)
}

#[test]
fn preserves_small_and_repeated_spline_knot_boundaries_4091() {
    type SplineFixture<'a> = (usize, &'a [f64], &'a [(f64, f64)]);
    let fixtures: [SplineFixture<'_>; 3] = [
        (
            1,
            &[0., 0., 0.001, 1., 1.],
            &[(0., 0.), (0., 100.), (1., 0.)],
        ),
        (
            2,
            &[0., 0., 0., 0.001, 0.001, 1., 1., 1.],
            &[(0., 0.), (0., 20.), (0., 100.), (0.25, 20.), (1., 0.)],
        ),
        (1, &[0., 0., 1e-12, 1e-12], &[(0., 0.), (1., 100.)]),
    ];
    for (degree, knots, control) in fixtures {
        let doc = parse_dxf_stream(&wrap_spline(degree, knots.iter().copied(), control))
            .expect("parse spline with short or repeated knots");
        let DxfStreamEntity::LwPolyline { points, .. } = &doc.entities[0] else {
            panic!("expected tessellated SPLINE");
        };
        let (end_x, end_y) = control[control.len() - 1];
        assert!(points[0].x.abs() < f64::EPSILON && points[0].y.abs() < f64::EPSILON);
        let end = points.last().expect("tessellated endpoint");
        assert!((end.x - end_x).abs() < f64::EPSILON && (end.y - end_y).abs() < f64::EPSILON);
        let peak_x = if control.len() == 2 { 1.0 } else { 0.0 };
        let peaks = points
            .iter()
            .filter(|p| (p.x - peak_x).abs() < f64::EPSILON && (p.y - 100.0).abs() < f64::EPSILON);
        assert_eq!(peaks.count(), 1);
    }
}

#[test]
fn keeps_every_degree_one_corner_under_spline_sample_cap_4091() {
    let controls = 530;
    let knots = std::iter::once(0.0)
        .chain((0..controls).map(|i| f64::from(i * i)))
        .chain(std::iter::once(f64::from((controls - 1) * (controls - 1))));
    let control: Vec<_> = (0..controls)
        .map(|i| (f64::from(i), f64::from(i % 2)))
        .collect();
    let doc = parse_dxf_stream(&wrap_spline(1, knots, &control)).expect("parse capped spline");
    let DxfStreamEntity::LwPolyline { points, .. } = &doc.entities[0] else {
        panic!("expected tessellated SPLINE");
    };
    assert!(points.len() <= 4_097);
    for (x, y) in control {
        assert!(
            points
                .iter()
                .any(|p| (p.x - x).abs() < f64::EPSILON && (p.y - y).abs() < f64::EPSILON)
        );
    }
    assert!(
        doc.warnings
            .iter()
            .any(|w| w == "DXF SPLINE curve samples capped at 4096.")
    );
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
