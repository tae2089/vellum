use vellum_core::annotation::{Annotation, AnnotationKind, AnnotationStatus, Color, Point, Rect};
use vellum_core::xfdf::{
    export_xfdf, import_xfdf, import_xfdf_with_page_size, import_xfdf_with_report,
};

fn rect() -> Rect {
    Rect {
        x: 0.1,
        y: 0.2,
        width: 0.3,
        height: 0.1,
    }
}

fn red() -> Color {
    Color {
        r: 220,
        g: 38,
        b: 38,
        a: 255,
    }
}

fn assert_extended_shapes(imported: &[Annotation], list: &[Annotation]) {
    assert_eq!(imported[1].kind, list[1].kind);
    assert_eq!(imported[2].kind, list[2].kind);
    match &imported[3].kind {
        AnnotationKind::Arrow {
            start,
            end,
            stroke_width,
            ..
        } => {
            assert!((start.x - 0.1).abs() < 1e-4 && (start.y - 0.1).abs() < 1e-4);
            assert!((end.x - 0.5).abs() < 1e-4 && (end.y - 0.4).abs() < 1e-4);
            assert!((stroke_width - 0.003).abs() < 1e-5);
        }
        other => panic!("expected Arrow, got {other:?}"),
    }
    match &imported[4].kind {
        AnnotationKind::Cloud { stroke_width } => {
            assert!((stroke_width - 0.004).abs() < 1e-5);
        }
        other => panic!("expected Cloud, got {other:?}"),
    }
    match &imported[5].kind {
        AnnotationKind::Polygon {
            vertices,
            stroke_width,
            closed,
        } => {
            assert!(*closed && vertices.len() == 3 && (stroke_width - 0.003).abs() < 1e-5);
            assert!((vertices[0].x - 0.1).abs() < 1e-4 && (vertices[0].y - 0.1).abs() < 1e-4);
            assert!((vertices[2].x - 0.25).abs() < 1e-4 && (vertices[2].y - 0.3).abs() < 1e-4);
        }
        other => panic!("expected Polygon, got {other:?}"),
    }
    match &imported[6].kind {
        AnnotationKind::Callout { text, anchor, knee } => {
            assert_eq!(text, "주석 설명");
            assert!((anchor.x - 0.1).abs() < 1e-4 && (anchor.y - 0.1).abs() < 1e-4);
            assert!((knee.x - 0.2).abs() < 1e-4 && (knee.y - 0.15).abs() < 1e-4);
        }
        other => panic!("expected Callout, got {other:?}"),
    }
}

#[test]
fn roundtrips_review_metadata_stamps_watermarks_and_extended_shapes() {
    let mut reply = Annotation::new(
        0,
        rect(),
        red(),
        AnnotationKind::Note {
            contents: "검토 답글".to_string(),
        },
    );
    reply.in_reply_to = Some("parent-1".to_string());
    reply.status = Some(AnnotationStatus::Accepted);

    let list = vec![
        reply,
        Annotation::new(
            0,
            rect(),
            red(),
            AnnotationKind::Stamp {
                label: "APPROVED".to_string(),
                image_data_url: None,
                rotation_deg: None,
            },
        ),
        Annotation::new(
            0,
            rect(),
            red(),
            AnnotationKind::Watermark {
                text: "CONFIDENTIAL".to_string(),
                opacity: 0.25,
                rotation_deg: -30.0,
            },
        ),
        Annotation::new(
            0,
            rect(),
            red(),
            AnnotationKind::Arrow {
                start: Point { x: 0.1, y: 0.1 },
                end: Point { x: 0.5, y: 0.4 },
                stroke_width: 0.003,
                head: None,
                tail: None,
            },
        ),
        Annotation::new(
            0,
            rect(),
            red(),
            AnnotationKind::Cloud {
                stroke_width: 0.004,
            },
        ),
        Annotation::new(
            0,
            rect(),
            red(),
            AnnotationKind::Polygon {
                vertices: vec![
                    Point { x: 0.1, y: 0.1 },
                    Point { x: 0.4, y: 0.1 },
                    Point { x: 0.25, y: 0.3 },
                ],
                stroke_width: 0.003,
                closed: true,
            },
        ),
        Annotation::new(
            0,
            rect(),
            red(),
            AnnotationKind::Callout {
                text: "주석 설명".to_string(),
                anchor: Point { x: 0.1, y: 0.1 },
                knee: Point { x: 0.2, y: 0.15 },
            },
        ),
    ];

    let json = serde_json::to_string(&list).expect("json serialize");
    let from_json: Vec<Annotation> = serde_json::from_str(&json).expect("json deserialize");
    assert_eq!(from_json, list);

    let xfdf = export_xfdf(&list);
    let imported = import_xfdf(&xfdf).expect("import extended xfdf");
    assert_eq!(imported.len(), list.len());
    assert_eq!(imported[0].in_reply_to.as_deref(), Some("parent-1"));
    assert_eq!(imported[0].status, Some(AnnotationStatus::Accepted));
    assert_extended_shapes(&imported, &list);
}

#[test]
fn skips_unsupported_tags_and_handles_comments_entities_and_gt_in_attrs() {
    let xml = r##"<?xml version="1.0" encoding="UTF-8"?>
<xfdf xmlns="http://ns.adobe.com/xfdf/">
  <annots>
    <!-- Leading XML comment -->
    <circle page="0" rect="0.1,0.1,0.2,0.2" color="#FF0000" />
    <text page="0" rect="0.1,0.2,0.3,0.4" title="a > b" color="#FFEB3B"><contents>&#xAC00;&#45208; &amp; &#65;</contents></text>
    <!-- Trailing comment -->
  </annots>
</xfdf>"##;

    let report = import_xfdf_with_report(xml).expect("import with skipped circle");
    assert_eq!(report.skipped.len(), 1);
    assert_eq!(report.skipped[0].tag, "circle");
    assert_eq!(report.annotations.len(), 1);
    assert_eq!(report.annotations[0].author.as_deref(), Some("a > b"));
    assert_eq!(
        report.annotations[0].kind,
        AnnotationKind::Note {
            contents: "가나 & A".to_string(),
        }
    );

    let via_compat = import_xfdf(xml).expect("import_xfdf compat");
    assert_eq!(via_compat.len(), 1);
}

#[test]
fn imports_measurement_xfdf_without_rect_and_normalizes_pdf_coords() {
    let meas_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">
  <annots>
    <line name="m1" page="0" subject="measurement:distance" title="10.00 mm">
      <measure scale="10" unit="mm" value="10.0000"/>
      <vertices>0.10,0.20;0.50,0.60</vertices>
    </line>
    <polyline name="m2" page="0" subject="measurement:perimeter" title="20.00 mm">
      <measure scale="10" unit="mm" value="20.0000"/>
      <vertices>0.10,0.20;0.50,0.60;0.70,0.20</vertices>
    </polyline>
    <polygon name="m3" page="0" subject="measurement:area" title="30.00 mm2">
      <measure scale="10" unit="mm" value="30.0000"/>
      <vertices>0.10,0.20;0.50,0.60;0.70,0.20</vertices>
    </polygon>
  </annots>
</xfdf>"#;

    let meas = import_xfdf(meas_xml).expect("import measurement xfdf");
    assert_eq!(meas.len(), 3);
    assert!(matches!(meas[0].kind, AnnotationKind::Arrow { .. }));
    assert!(matches!(meas[1].kind, AnnotationKind::Polygon { .. }));
    assert!(matches!(meas[2].kind, AnnotationKind::Polygon { .. }));
    assert!((meas[0].rect.x - 0.1).abs() < 1e-4);
    assert!((meas[0].rect.width - 0.4).abs() < 1e-4);

    let pdf_coord_xml = r##"<xfdf><annots>
      <text page="0" rect="100,700,200,720" color="#FFEB3B"><contents>PDF coords</contents></text>
    </annots></xfdf>"##;
    let norm = import_xfdf_with_page_size(pdf_coord_xml, 612.0, 792.0)
        .expect("normalize pdf coords")
        .annotations;
    assert_eq!(norm.len(), 1);
    assert!((norm[0].rect.x - (100.0 / 612.0)).abs() < 1e-4);
    assert!((norm[0].rect.y - (72.0 / 792.0)).abs() < 1e-4);
    assert!((norm[0].rect.width - (100.0 / 612.0)).abs() < 1e-4);
    assert!((norm[0].rect.height - (20.0 / 792.0)).abs() < 1e-4);
}

#[test]
fn issue_4213_converts_css_pixel_font_sizes_to_pdf_points() {
    let cases = [
        ("font-size:16px", "", 12.0),
        ("font-size:20pt; font-size:16pX", "", 12.0),
        ("font-size:16pt", "", 16.0),
        ("font-size:16Pt", "", 16.0),
        ("font-size:16", "", 16.0),
        ("font:italic 24Px Helvetica", "", 18.0),
        ("font:700 Helvetica", "", 12.0),
        ("font-size:9pt; font-size:16em", "", 9.0),
        ("font-size:9pt; font-size:16 px", "", 9.0),
        ("font-size:9pt; font-size:16.px", "", 9.0),
        ("font-size:9pt; font-size:0px", "", 9.0),
        ("font-size:16px", r#"defaultappearance="/F1 18 Tf""#, 18.0),
        ("font-size:16px", r#"fontsize="19""#, 19.0),
    ];
    for (style, attrs, expected_size) in cases {
        let xml = format!(
            r#"<xfdf><annots><freetext page="0" name="size" rect="0.1,0.1,0.4,0.2" defaultstyle="{style}" {attrs}><contents>Text</contents></freetext></annots></xfdf>"#
        );
        let annotations = import_xfdf(&xml).expect("import FreeText");
        assert_eq!(annotations.len(), 1);
        assert!(
            matches!(
                &annotations[0].kind,
                AnnotationKind::FreeText { font_size, .. } if (*font_size - expected_size).abs() < 1e-4
            ),
            "{style} {attrs}: {:?}",
            annotations[0].kind
        );
    }
}

#[test]
fn issue_4214_keeps_css_font_size_separate_from_line_height_and_family() {
    let cases = [
        ("font:italic 18pt/1.2 Helvetica", "", 18.0),
        ("font:italic 18pt/24pt Helvetica", "", 18.0),
        ("font:italic 18pt / 24pt Helvetica", "", 18.0),
        ("font:italic 18pt/* gap */ / 24pt Helvetica", "", 18.0),
        ("font:italic 24pX/32px 'Studio / Family'", "", 18.0),
        (
            "font:italic 18pt / calc(24pt / 2) 'Studio 36pt Family'",
            "",
            18.0,
        ),
        (
            "font:italic 18pt 'Family; font-size:42pt; Studio'",
            "",
            18.0,
        ),
        (r"font:'Studio \' / Family' 17pt", "", 17.0),
        ("font: Helvetica,sans-serif 17pt; color:#008000", "", 17.0),
        (
            "font-size:9pt; font:italic medium / 24pt Helvetica",
            "",
            9.0,
        ),
        (
            "font:italic 18pt/24pt Helvetica",
            r#"defaultappearance="/F1 20 Tf""#,
            20.0,
        ),
        (
            "font:italic 18pt/24pt Helvetica",
            r#"defaultappearance="/F1 20 Tf" fontsize="22""#,
            22.0,
        ),
    ];
    for (style, attrs, expected_size) in cases {
        let xml = format!(
            r#"<xfdf><annots><freetext page="0" name="size" rect="0.1,0.1,0.4,0.2" defaultstyle="{style}" {attrs}><contents>Text</contents></freetext></annots></xfdf>"#
        );
        let annotations = import_xfdf(&xml).expect("import FreeText");
        assert_eq!(annotations.len(), 1);
        assert!(
            matches!(
                &annotations[0].kind,
                AnnotationKind::FreeText { font_size, .. } if (*font_size - expected_size).abs() < 1e-4
            ),
            "{style} {attrs}: {:?}",
            annotations[0].kind
        );
    }
}

#[test]
fn issue_4216_reads_css_rgb_percentages_with_existing_color_precedence() {
    let cases = [
        ("rgb(100%,0%,0%)", "", (255, 0, 0)),
        ("RGB(0%, 50%, 100%)", "", (0, 128, 255)),
        ("rgb(-25%,49.9%,125%)", "", (0, 127, 255)),
        ("rgb(255,0,0)", "", (255, 0, 0)),
        ("rgb(-1,127.5,260)", "", (0, 128, 255)),
        ("#1a3", "", (17, 170, 51)),
        ("#12ab34", "", (18, 171, 52)),
        ("rgb(100%,0%,0%)", r##"color="#123456""##, (255, 0, 0)),
        (
            "rgb(100%,0%,0%)",
            r##"defaultappearance="0 1 0 rg" color="#123456""##,
            (0, 255, 0),
        ),
    ];
    for (css_color, attrs, expected) in cases {
        let xml = format!(
            r#"<xfdf><annots><freetext page="0" name="color" rect="0.1,0.1,0.4,0.2" defaultstyle="color:{css_color}" {attrs}><contents>Text</contents></freetext></annots></xfdf>"#
        );
        let annotations = import_xfdf(&xml).expect("import FreeText");
        assert_eq!(annotations.len(), 1);
        let c = annotations[0].color;
        assert_eq!((c.r, c.g, c.b), expected, "{css_color} {attrs}");
        assert_eq!(c.a, 255);
    }
}

#[test]
fn issue_4216_invalid_or_unsupported_rgb_syntax_keeps_fallback_color() {
    let cases = [
        "rgb(100em,0%,0%)",
        "rgb(100%,0,0%)",
        "rgb(100,0%,0)",
        "rgb(NaN%,0%,0%)",
        "rgb(100%,0%,1e999%)",
        "rgb(100%,0%,Infinity%)",
        "rgb(100.%,0%,0%)",
        "rgb(100 %,0%,0%)",
        "rgb(100% 0% 0%)",
        "rgb(100%,0%,0%,1)",
        "rgba(100%,0%,0%,1)",
    ];
    for css_color in cases {
        let xml = format!(
            r##"<xfdf><annots><freetext page="0" name="color" rect="0.1,0.1,0.4,0.2" color="#123456" defaultstyle="color:{css_color}"><contents>Text</contents></freetext></annots></xfdf>"##
        );
        let annotations = import_xfdf(&xml).expect("import FreeText");
        let c = annotations[0].color;
        assert_eq!((c.r, c.g, c.b, c.a), (18, 52, 86, 255), "{css_color}");
    }
}
