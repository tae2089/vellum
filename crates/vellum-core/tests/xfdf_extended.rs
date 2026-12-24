use vellum_core::annotation::{Annotation, AnnotationKind, AnnotationStatus, Color, Point, Rect};
use vellum_core::xfdf::{export_xfdf, import_xfdf};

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
    assert_eq!(imported[1].kind, list[1].kind);
    assert_eq!(imported[2].kind, list[2].kind);
    assert_eq!(imported[3].kind, list[3].kind);
    assert_eq!(imported[4].kind, list[4].kind);
    assert_eq!(imported[5].kind, list[5].kind);
    assert_eq!(imported[6].kind, list[6].kind);
}
