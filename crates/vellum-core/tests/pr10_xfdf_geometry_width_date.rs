use vellum_core::PdfPageGeometry;
use vellum_core::annotation::{Annotation, AnnotationKind, Color, Point, Rect};
use vellum_core::xfdf::{
    export_xfdf_with_page_geometry, export_xfdf_with_page_sizes, import_xfdf_with_page_sizes,
};

fn red() -> Color {
    Color {
        r: 255,
        g: 0,
        b: 0,
        a: 255,
    }
}

#[test]
fn xfdf_1021_normalizes_point_widths_and_exports_points() {
    let xml = r##"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <square page="0" name="sq1" rect="100,600,300,700" color="#FF0000" width="2"/>
        <ink page="0" name="ik1" rect="100,600,300,700" color="#FF0000"><inklist><gesture>100,600;200,650</gesture></inklist></ink>
      </annots>
    </xfdf>"##;
    let res = import_xfdf_with_page_sizes(xml, &[(600.0, 800.0)]).expect("import");
    assert_eq!(res.annotations.len(), 2);
    match &res.annotations[0].kind {
        AnnotationKind::Rectangle { stroke_width, .. } => {
            assert!(
                (*stroke_width - (2.0 / 600.0)).abs() < 1e-5,
                "got {stroke_width}"
            );
        }
        other => panic!("expected Rectangle, got {other:?}"),
    }
    match &res.annotations[1].kind {
        AnnotationKind::Ink { stroke_width, .. } => {
            assert!(
                (*stroke_width - (2.0 / 600.0)).abs() < 1e-5,
                "got {stroke_width}"
            );
        }
        other => panic!("expected Ink, got {other:?}"),
    }
    let exported = export_xfdf_with_page_sizes(&res.annotations, &[(600.0, 800.0)]);
    assert!(
        exported.contains("width=\"2.0000\""),
        "exported:\n{exported}"
    );

    // Legacy ratio < 1.0 still imports intact and exports in PDF points.
    let legacy = Annotation::new(
        0,
        Rect {
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.1,
        },
        red(),
        AnnotationKind::Rectangle {
            stroke_width: 0.004,
            fill: None,
        },
    );
    let leg_xfdf = export_xfdf_with_page_sizes(&[legacy], &[(600.0, 800.0)]);
    assert!(leg_xfdf.contains("width=\"2.4000\""), "got:\n{leg_xfdf}");
    let re = import_xfdf_with_page_sizes(&leg_xfdf, &[(600.0, 800.0)]).expect("reimport");
    match &re.annotations[0].kind {
        AnnotationKind::Rectangle { stroke_width, .. } => {
            assert!((*stroke_width - 0.004).abs() < 1e-5);
        }
        other => panic!("expected Rectangle, got {other:?}"),
    }
}

#[test]
fn xfdf_1029_exports_exact_pdf_rect_for_rotation_and_cropbox() {
    let annot = Annotation::new(
        0,
        Rect {
            x: 0.2,
            y: 0.2,
            width: 0.3,
            height: 0.1,
        },
        red(),
        AnnotationKind::Rectangle {
            stroke_width: 0.004,
            fill: None,
        },
    );
    let normal = export_xfdf_with_page_geometry(
        std::slice::from_ref(&annot),
        &[PdfPageGeometry {
            crop_box: [0.0, 0.0, 600.0, 800.0],
            rotation: 0,
        }],
    );
    assert!(
        normal.contains("rect=\"120.0000,560.0000,300.0000,640.0000\""),
        "{normal}"
    );

    let rot90 = export_xfdf_with_page_geometry(
        std::slice::from_ref(&annot),
        &[PdfPageGeometry {
            crop_box: [0.0, 0.0, 600.0, 800.0],
            rotation: 90,
        }],
    );
    assert!(
        rot90.contains("rect=\"120.0000,160.0000,180.0000,400.0000\""),
        "{rot90}"
    );

    let cropped = export_xfdf_with_page_geometry(
        std::slice::from_ref(&annot),
        &[PdfPageGeometry {
            crop_box: [100.0, 100.0, 500.0, 700.0],
            rotation: 0,
        }],
    );
    assert!(
        cropped.contains("rect=\"180.0000,520.0000,300.0000,580.0000\""),
        "{cropped}"
    );
}

#[test]
fn xfdf_1032_preserves_timezone_redact_contents_and_cdata() {
    let xml = r#"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <text page="0" name="n1" rect="0.1,0.1,0.2,0.2" creationdate="D:20240305093000+09'00'"><contents><![CDATA[a<b]]></contents></text>
        <redact page="0" name="r1" rect="0.2,0.2,0.4,0.3"><contents>대외비</contents></redact>
      </annots>
    </xfdf>"#;
    let res = import_xfdf_with_page_sizes(xml, &[(600.0, 800.0)]).expect("import");
    assert_eq!(res.annotations.len(), 2);
    assert_eq!(
        res.annotations[0].created_at.as_deref(),
        Some("2024-03-05T09:30:00+09:00")
    );
    assert_eq!(
        res.annotations[0].kind,
        AnnotationKind::Note {
            contents: "a<b".to_string()
        }
    );
    assert_eq!(
        res.annotations[1].kind,
        AnnotationKind::Redact {
            overlay_text: Some("대외비".to_string()),
            applied: false,
        }
    );
    let exported = export_xfdf_with_page_sizes(&res.annotations, &[(600.0, 800.0)]);
    assert!(
        exported.contains("creationdate=\"D:20240305093000+09&apos;00&apos;\""),
        "{exported}"
    );
    assert!(
        exported.contains("<contents>대외비</contents>"),
        "{exported}"
    );
    assert!(
        exported.contains("<contents>a&lt;b</contents>"),
        "{exported}"
    );
    // Ensure arrow point export doesn't panic on custom geometry.
    let arrow = Annotation::new(
        0,
        Rect {
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.2,
        },
        red(),
        AnnotationKind::Arrow {
            start: Point { x: 0.1, y: 0.1 },
            end: Point { x: 0.3, y: 0.3 },
            stroke_width: 0.004,
            head: None,
            tail: None,
        },
    );
    let a_out = export_xfdf_with_page_sizes(&[arrow], &[(600.0, 800.0)]);
    assert!(a_out.contains("width=\"2.4000\""), "{a_out}");
}
