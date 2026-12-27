use vellum_core::annotation::{Annotation, AnnotationKind, AnnotationStore, Color, Point, Rect};
use vellum_core::xfdf::{
    export_xfdf_with_page_sizes, import_xfdf_with_page_sizes, import_xfdf_with_report,
};

fn yellow() -> Color {
    Color {
        r: 255,
        g: 235,
        b: 59,
        a: 255,
    }
}

#[test]
fn xfdf_a4_and_mixed_page_sizes_export_pdf_points_and_keep_legacy_compat() {
    // #516: A4 (595.28 x 841.89) highlight at PDF y=750..770pt -> top-down y=(841.89-770)/841.89 ≈ 0.0854
    let a4 = (595.28_f32, 841.89_f32);
    let letter = (612.0_f32, 792.0_f32);
    let xml = r##"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <highlight page="0" name="h-a4" rect="100,750,200,770" coords="100,770,200,770,100,750,200,750" color="#FFEB3B" />
        <highlight page="1" name="h-letter" rect="100,750,200,770" coords="100,770,200,770,100,750,200,750" color="#FFEB3B" />
      </annots>
    </xfdf>"##;
    let report = import_xfdf_with_page_sizes(xml, &[a4, letter]).expect("mixed import");
    assert_eq!(report.annotations.len(), 2);
    assert!((report.annotations[0].rect.y - ((841.89 - 770.0) / 841.89)).abs() < 1e-3);
    assert!((report.annotations[1].rect.y - ((792.0 - 770.0) / 792.0)).abs() < 1e-3);

    // Exported XFDF must emit bottom-left PDF point coordinates, not 0..1 ratios.
    let exported = export_xfdf_with_page_sizes(&report.annotations, &[a4, letter]);
    assert!(
        exported.contains("100.0000,750.0000,200.0000,770.0000"),
        "got:\n{exported}"
    );

    // Legacy 0..1 XFDF must still import cleanly.
    let legacy = r##"<xfdf><annots><text page="0" name="old" rect="0.1634,0.0854,0.3,0.2" color="#FFEB3B"><contents>legacy</contents></text></annots></xfdf>"##;
    let legacy_res = import_xfdf_with_page_sizes(legacy, &[a4]).expect("legacy import");
    assert_eq!(legacy_res.annotations.len(), 1);
    assert!((legacy_res.annotations[0].rect.x - 0.1634).abs() < 1e-4);
    assert!((legacy_res.annotations[0].rect.y - 0.0854).abs() < 1e-4);
}

#[test]
fn merge_all_preserves_existing_updates_matching_id_and_undoes() {
    // #517
    let mut store = AnnotationStore::new();
    let mut a1 = Annotation::new(
        0,
        Rect {
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.1,
        },
        yellow(),
        AnnotationKind::Note {
            contents: "orig-1".to_string(),
        },
    );
    a1.id = "id-1".to_string();
    store.add(a1);

    let mut a1_updated = Annotation::new(
        0,
        Rect {
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.1,
        },
        yellow(),
        AnnotationKind::Note {
            contents: "updated-1".to_string(),
        },
    );
    a1_updated.id = "id-1".to_string();
    let mut a2 = Annotation::new(
        0,
        Rect {
            x: 0.5,
            y: 0.5,
            width: 0.1,
            height: 0.1,
        },
        yellow(),
        AnnotationKind::Note {
            contents: "new-2".to_string(),
        },
    );
    a2.id = "id-2".to_string();

    store.merge_all(vec![a1_updated, a2]);
    assert_eq!(store.list().len(), 2);
    assert!(
        matches!(&store.list()[0].kind, AnnotationKind::Note { contents } if contents == "updated-1")
    );
    assert_eq!(store.list()[1].id, "id-2");

    // Undo reverts entire merge in one step.
    assert!(store.undo());
    assert_eq!(store.list().len(), 1);
    assert!(
        matches!(&store.list()[0].kind, AnnotationKind::Note { contents } if contents == "orig-1")
    );

    // replace_all remains available as explicit opt-in.
    let mut only = Annotation::new(
        0,
        Rect {
            x: 0.2,
            y: 0.2,
            width: 0.1,
            height: 0.1,
        },
        yellow(),
        AnnotationKind::Note {
            contents: "only".to_string(),
        },
    );
    only.id = "id-only".to_string();
    store.replace_all(vec![only]);
    assert_eq!(store.list().len(), 1);
    assert_eq!(store.list()[0].id, "id-only");
}

#[test]
fn xfdf_richtext_polyline_open_and_dates_roundtrip_with_warnings() {
    // #518
    let xml = r#"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <freetext page="0" name="rt1" rect="0.1,0.1,0.4,0.2" creationdate="D:20261225093000Z">
          <contents-richtext><body><p>Hello <b>World</b></p><p>Line 2</p></body></contents-richtext>
        </freetext>
        <polyline page="0" name="pl1" rect="0.1,0.2,0.5,0.4" width="2.0">
          <vertices>0.1,0.2;0.3,0.4;0.5,0.2</vertices>
        </polyline>
        <text page="0" name="d1" rect="0.2,0.2,0.3,0.3" date="D:20261225101530+09'00'">
          <contents>dated note</contents>
        </text>
      </annots>
    </xfdf>"#;
    let report = import_xfdf_with_report(xml).expect("report");
    assert_eq!(report.annotations.len(), 3);
    assert!(
        !report.warnings.is_empty(),
        "expected warning for contents-richtext downgrade"
    );

    match &report.annotations[0].kind {
        AnnotationKind::FreeText { text, .. } => {
            assert!(text.contains("Hello World") && text.contains("Line 2"));
        }
        other => panic!("expected FreeText, got {other:?}"),
    }
    assert_eq!(
        report.annotations[0].created_at.as_deref(),
        Some("2026-12-25T09:30:00Z")
    );
    assert!(matches!(
        report.annotations[1].kind,
        AnnotationKind::Polygon { closed: false, .. }
    ));
    assert_eq!(
        report.annotations[2].created_at.as_deref(),
        Some("2026-12-25T10:15:30+09:00")
    );

    // Export preserves <polyline> and timestamps.
    let exported = export_xfdf_with_page_sizes(&report.annotations, &[(612.0, 792.0)]);
    assert!(
        exported.contains("<polyline "),
        "expected open polyline tag:\n{exported}"
    );
    assert!(exported.contains("creationdate=\"D:20261225093000Z\""));
}

#[test]
fn remap_for_rotate_page_transforms_rect_shapes_and_undo_history() {
    // #575
    let mut store = AnnotationStore::new();
    let r = Rect {
        x: 0.10,
        y: 0.10,
        width: 0.30,
        height: 0.10,
    };
    store.add(Annotation::new(
        0,
        r,
        yellow(),
        AnnotationKind::Rectangle {
            stroke_width: 2.0,
            fill: None,
        },
    ));
    store.add(Annotation::new(
        0,
        r,
        yellow(),
        AnnotationKind::Arrow {
            start: Point { x: 0.1, y: 0.2 },
            end: Point { x: 0.4, y: 0.2 },
            stroke_width: 2.0,
            head: None,
            tail: None,
        },
    ));
    store.add(Annotation::new(
        0,
        r,
        yellow(),
        AnnotationKind::Ink {
            strokes: vec![vec![Point { x: 0.1, y: 0.2 }]],
            stroke_width: 2.0,
        },
    ));
    store.add(Annotation::new(
        0,
        r,
        yellow(),
        AnnotationKind::Polygon {
            vertices: vec![Point { x: 0.1, y: 0.2 }],
            stroke_width: 2.0,
            closed: false,
        },
    ));
    store.add(Annotation::new(
        0,
        r,
        yellow(),
        AnnotationKind::Redact {
            overlay_text: None,
            applied: false,
        },
    ));

    store.remap_for_rotate_page(0, 90);
    let rot_r = store.list()[0].rect;
    assert!((rot_r.x - 0.80).abs() < 1e-4);
    assert!((rot_r.y - 0.10).abs() < 1e-4);
    assert!((rot_r.width - 0.10).abs() < 1e-4);
    assert!((rot_r.height - 0.30).abs() < 1e-4);

    if let AnnotationKind::Arrow { start, end, .. } = &store.list()[1].kind {
        assert!((start.x - 0.80).abs() < 1e-4 && (start.y - 0.10).abs() < 1e-4);
        assert!((end.x - 0.80).abs() < 1e-4 && (end.y - 0.40).abs() < 1e-4);
    } else {
        panic!("expected Arrow");
    }

    // 4 x 90° returns to original position.
    store.remap_for_rotate_page(0, 270);
    let back = store.list()[0].rect;
    assert!((back.x - 0.10).abs() < 1e-4 && (back.y - 0.10).abs() < 1e-4);
    assert!((back.width - 0.30).abs() < 1e-4 && (back.height - 0.10).abs() < 1e-4);

    // 180° flips both axes.
    store.remap_for_rotate_page(0, 180);
    let r180 = store.list()[0].rect;
    assert!((r180.x - 0.60).abs() < 1e-4 && (r180.y - 0.80).abs() < 1e-4);
}
