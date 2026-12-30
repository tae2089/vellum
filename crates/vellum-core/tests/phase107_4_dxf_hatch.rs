use vellum_core::{
    DxfPoint, DxfStreamEntity, MAX_DXF_HATCH_COORD, MAX_DXF_HATCH_FILL_ITERATIONS,
    MAX_DXF_HATCH_FILL_LINES, parse_dxf_stream, scan_hatch_fill_lines,
};

fn build_semicircle_hatch(ccw_flag: i32, start_deg: f64, end_deg: f64) -> String {
    format!(
        "0\nSECTION\n2\nENTITIES\n\
0\nHATCH\n8\nFILL\n62\n1\n\
92\n1\n\
72\n1\n10\n-10\n20\n0\n11\n10\n21\n0\n\
72\n2\n10\n0\n20\n0\n40\n10\n50\n{start_deg}\n51\n{end_deg}\n73\n{ccw_flag}\n\
98\n1\n10\n0\n20\n5\n\
0\nENDSEC\n0\nEOF\n"
    )
}

fn build_rect_with_hole(solid_flag: Option<i32>, pattern_name: &str) -> String {
    let flag_pair = solid_flag.map_or_default(|f| format!("70\n{f}\n"));
    format!(
        "0\nSECTION\n2\nENTITIES\n\
0\nHATCH\n8\nWALL\n62\n1\n2\n{pattern_name}\n{flag_pair}\
92\n3\n93\n4\n10\n0\n20\n0\n10\n100\n20\n0\n10\n100\n20\n100\n10\n0\n20\n100\n\
92\n18\n93\n4\n10\n30\n20\n30\n10\n70\n20\n30\n10\n70\n20\n70\n10\n30\n20\n70\n\
98\n1\n10\n10\n20\n10\n\
0\nENDSEC\n0\nEOF\n"
    )
}

#[test]
fn cw_hatch_arc_matches_ccw_top_semicircle() {
    let cw = parse_dxf_stream(&build_semicircle_hatch(0, 180.0, 360.0)).expect("cw parse");
    let ccw = parse_dxf_stream(&build_semicircle_hatch(1, 0.0, 180.0)).expect("ccw parse");

    let clockwise_pts = cw
        .entities
        .iter()
        .find_map(|e| match e {
            DxfStreamEntity::LwPolyline { points, .. } => Some(points),
            _ => None,
        })
        .expect("cw loop");
    let counter_pts = ccw
        .entities
        .iter()
        .find_map(|e| match e {
            DxfStreamEntity::LwPolyline { points, .. } => Some(points),
            _ => None,
        })
        .expect("ccw loop");

    let lo_cw = clockwise_pts
        .iter()
        .map(|p| p.y)
        .fold(f64::INFINITY, f64::min);
    let hi_cw = clockwise_pts
        .iter()
        .map(|p| p.y)
        .fold(f64::NEG_INFINITY, f64::max);
    let min_y_counter = counter_pts
        .iter()
        .map(|p| p.y)
        .fold(f64::INFINITY, f64::min);
    let max_y_counter = counter_pts
        .iter()
        .map(|p| p.y)
        .fold(f64::NEG_INFINITY, f64::max);
    assert!((lo_cw - 0.0).abs() < 1e-6);
    assert!((hi_cw - 10.0).abs() < 1e-6);
    assert!((min_y_counter - 0.0).abs() < 1e-6);
    assert!((max_y_counter - 10.0).abs() < 1e-6);

    let cw_arc = &clockwise_pts[1..];
    let ccw_arc_rev: Vec<&DxfPoint> = counter_pts[1..].iter().rev().collect();
    assert_eq!(cw_arc.len(), ccw_arc_rev.len());
    for (a, b) in cw_arc.iter().zip(ccw_arc_rev.iter()) {
        assert!((a.x - b.x).abs() < 1e-6);
        assert!((a.y - b.y).abs() < 1e-6);
    }
}

#[test]
fn solid_hatch_preserves_holes_and_distinguishes_pattern() {
    let solid = parse_dxf_stream(&build_rect_with_hole(Some(1), "SOLID")).expect("solid");
    assert_eq!(solid.warnings, Vec::<String>::new());
    let solid_hatches: Vec<_> = solid
        .entities
        .iter()
        .filter(|e| matches!(e, DxfStreamEntity::Hatch { .. }))
        .collect();
    let solid_lines = solid
        .entities
        .iter()
        .filter(|e| matches!(e, DxfStreamEntity::Line { .. }))
        .count();
    assert_eq!(solid_hatches.len(), 1);
    assert_eq!(solid_lines, 0);
    match solid_hatches[0] {
        DxfStreamEntity::Hatch { loops, solid, .. } => {
            assert!(*solid);
            assert_eq!(loops.len(), 2);
        }
        _ => unreachable!(),
    }

    let json = serde_json::to_string(&solid).expect("json");
    assert!(json.contains("\"kind\":\"hatch\""));
    assert!(json.contains("\"solid\":true"));

    // Pattern SOLID with omitted flag 70 also treated as solid
    let implicit_solid = parse_dxf_stream(&build_rect_with_hole(None, "SOLID")).expect("implicit");
    assert!(
        implicit_solid
            .entities
            .iter()
            .any(|e| matches!(e, DxfStreamEntity::Hatch { solid: true, .. }))
    );

    // Pattern hatch (70=0) emits fill lines and no Hatch entity
    let pattern = parse_dxf_stream(&build_rect_with_hole(Some(0), "ANSI31")).expect("pattern");
    assert!(
        !pattern
            .entities
            .iter()
            .any(|e| matches!(e, DxfStreamEntity::Hatch { .. }))
    );
    assert!(
        pattern
            .entities
            .iter()
            .filter(|e| matches!(e, DxfStreamEntity::Line { .. }))
            .count()
            > 2
    );
}

#[test]
fn hatch_fill_enforces_same_coord_and_iteration_caps_as_ts() {
    assert!((MAX_DXF_HATCH_COORD - 1e9).abs() < 1e-3);
    assert_eq!(MAX_DXF_HATCH_FILL_ITERATIONS, 8192);
    assert_eq!(MAX_DXF_HATCH_FILL_LINES, 4096);

    let huge = "0\nSECTION\n2\nENTITIES\n\
0\nHATCH\n92\n2\n93\n4\n\
10\n1e18\n20\n1e18\n10\n1000000000000000010\n20\n1e18\n\
10\n1000000000000000010\n20\n1000000000000000010\n10\n1e18\n20\n1000000000000000010\n\
0\nENDSEC\n0\nEOF\n";
    let doc = parse_dxf_stream(huge).expect("huge");
    assert!(
        !doc.entities
            .iter()
            .any(|e| matches!(e, DxfStreamEntity::Line { .. }))
    );
    assert!(
        doc.warnings
            .iter()
            .any(|w| w == "DXF hatch coordinates exceed supported limit (1e9); fill skipped.")
    );

    let huge_solid = "0\nSECTION\n2\nENTITIES\n\
0\nHATCH\n2\nSOLID\n70\n1\n92\n2\n93\n4\n\
10\n0\n20\n0\n10\n2e9\n20\n0\n10\n2e9\n20\n10\n10\n0\n20\n10\n\
0\nENDSEC\n0\nEOF\n";
    let doc_solid = parse_dxf_stream(huge_solid).expect("huge solid");
    assert!(
        !doc_solid
            .entities
            .iter()
            .any(|e| matches!(e, DxfStreamEntity::Hatch { .. }))
    );
    assert!(
        doc_solid
            .warnings
            .iter()
            .any(|w| w == "DXF hatch coordinates exceed supported limit (1e9); fill skipped.")
    );

    let mut iter_warnings = Vec::new();
    let capped = scan_hatch_fill_lines(
        &[],
        0.0,
        10_000.0,
        1.0,
        1.0,
        0.0,
        "0",
        None,
        &mut iter_warnings,
    );
    assert_eq!(capped, Vec::<DxfStreamEntity>::new());
    assert!(
        iter_warnings
            .iter()
            .any(|w| w == "DXF hatch fill iteration limit (8192) reached; fill truncated.")
    );

    let mut stall_warnings = Vec::new();
    let stalled = scan_hatch_fill_lines(
        &[],
        1e18,
        1e18 + 1000.0,
        1.0,
        1.0,
        0.0,
        "0",
        None,
        &mut stall_warnings,
    );
    assert_eq!(stalled, Vec::<DxfStreamEntity>::new());
    assert_eq!(stall_warnings, Vec::<String>::new());
}

fn build_circular_hatch(radius: f64, end_angle: i32, ccw: u8) -> String {
    format!(
        "0\nSECTION\n2\nENTITIES\n0\nHATCH\n2\nSOLID\n70\n1\n92\n1\n93\n1\n\
72\n2\n10\n0\n20\n0\n40\n{radius}\n50\n0\n51\n{end_angle}\n73\n{ccw}\n97\n0\n\
0\nENDSEC\n0\nEOF\n"
    )
}

fn max_chord_error(points: &[DxfPoint], radius: f64) -> f64 {
    points.windows(2).fold(0.0_f64, |worst, chord| {
        let x = f64::midpoint(chord[0].x, chord[1].x);
        let y = f64::midpoint(chord[0].y, chord[1].y);
        worst.max(radius - x.hypot(y))
    })
}

#[test]
fn circular_hatch_samples_to_tolerance_at_multiple_radii_and_directions() {
    for (radius, angle, ccw, point_count) in [
        (10.0, 360, 1, 25),
        (100.0, 360, 1, 33),
        (1000.0, 90, 1, 26),
        (1000.0, 90, 0, 26),
    ] {
        let doc = parse_dxf_stream(&build_circular_hatch(radius, angle, ccw)).expect("hatch");
        let points = doc
            .entities
            .iter()
            .find_map(|entity| match entity {
                DxfStreamEntity::Hatch { loops, .. } => loops.first(),
                _ => None,
            })
            .expect("circular boundary");
        assert_eq!(points.len(), point_count);
        assert!(max_chord_error(points, radius) <= 0.5);
        assert_eq!(doc.warnings, Vec::<String>::new());
        if angle == 90 {
            let end = points.last().expect("arc gets end point");
            let expected_y = if ccw == 0 { -radius } else { radius };
            assert!(end.x.abs() < 1e-9);
            assert!((end.y - expected_y).abs() < 1e-9);
        }
    }
}

#[test]
fn circular_hatch_caps_segment_count_and_warns_when_tolerance_cannot_be_met() {
    for radius in [1000.0, MAX_DXF_HATCH_COORD] {
        let doc = parse_dxf_stream(&build_circular_hatch(radius, 360, 1)).expect("hatch");
        let points = doc
            .entities
            .iter()
            .find_map(|entity| match entity {
                DxfStreamEntity::Hatch { loops, .. } => loops.first(),
                _ => None,
            })
            .expect("circular boundary");
        assert_eq!(points.len(), 49);
        assert!(
            (max_chord_error(points, radius)
                - radius * (1.0 - (std::f64::consts::PI / 48.0).cos()))
            .abs()
                < 1e-5
        );
        assert_eq!(doc.warnings.len(), 1);
        assert!(doc.warnings[0].contains("arc segment limit (48)"));
    }
}
