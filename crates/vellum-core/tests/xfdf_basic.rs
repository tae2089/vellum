use vellum_core::annotation::{Annotation, AnnotationKind, AnnotationStore, Color, Point, Rect};
use vellum_core::xfdf::{export_xfdf, import_xfdf};

fn sample_rect() -> Rect {
    Rect {
        x: 0.1,
        y: 0.2,
        width: 0.4,
        height: 0.15,
    }
}

#[test]
fn roundtrips_note_and_freetext_korean_xml() {
    let mut store = AnnotationStore::new();
    let rect = sample_rect();
    let yellow = Color {
        r: 255,
        g: 235,
        b: 59,
        a: 128,
    };
    let blue = Color {
        r: 33,
        g: 150,
        b: 243,
        a: 255,
    };

    let mut note = Annotation::new(
        0,
        rect,
        yellow,
        AnnotationKind::Note {
            contents: "한글 주석 & <ok> \"quoted\" 's'".to_string(),
        },
    );
    note.author = Some("작성자 <kim>".to_string());
    store.add(note);
    store.add(Annotation::new(
        0,
        rect,
        blue,
        AnnotationKind::FreeText {
            text: "자유 텍스트".to_string(),
            font_size: 14.0,
        },
    ));

    let imported = import_xfdf(&export_xfdf(store.list())).expect("import xfdf");
    assert_eq!(imported.len(), 2);
    assert_eq!(imported[0].author.as_deref(), Some("작성자 <kim>"));
    assert_eq!(
        imported[0].kind,
        AnnotationKind::Note {
            contents: "한글 주석 & <ok> \"quoted\" 's'".to_string(),
        }
    );
    assert_eq!(
        imported[1].kind,
        AnnotationKind::FreeText {
            text: "자유 텍스트".to_string(),
            font_size: 14.0,
        }
    );
}

#[test]
fn roundtrips_highlight_rect_and_ink() {
    let mut store = AnnotationStore::new();
    let rect = sample_rect();
    let yellow = Color {
        r: 255,
        g: 235,
        b: 59,
        a: 128,
    };
    let blue = Color {
        r: 33,
        g: 150,
        b: 243,
        a: 255,
    };

    store.add(Annotation::new(
        1,
        rect,
        yellow,
        AnnotationKind::Highlight { quads: vec![rect] },
    ));
    store.add(Annotation::new(
        1,
        rect,
        blue,
        AnnotationKind::Rectangle {
            stroke_width: 0.005,
            fill: Some(yellow),
        },
    ));
    store.add(Annotation::new(
        2,
        rect,
        blue,
        AnnotationKind::Ink {
            strokes: vec![vec![Point { x: 0.1, y: 0.2 }, Point { x: 0.3, y: 0.35 }]],
            stroke_width: 0.004,
        },
    ));

    let imported = import_xfdf(&export_xfdf(store.list())).expect("import xfdf");
    assert_eq!(imported.len(), 3);
    let AnnotationKind::Highlight { quads } = &imported[0].kind else {
        panic!("expected highlight");
    };
    assert_eq!(quads.len(), 1);
    assert!((quads[0].x - rect.x).abs() < 1e-4);
    assert!((quads[0].width - rect.width).abs() < 1e-4);
    assert!((quads[0].height - rect.height).abs() < 1e-4);
    assert_eq!(
        imported[1].kind,
        AnnotationKind::Rectangle {
            stroke_width: 0.005,
            fill: Some(Color {
                r: 255,
                g: 235,
                b: 59,
                a: 128,
            }),
        }
    );
    let AnnotationKind::Ink {
        strokes,
        stroke_width,
    } = &imported[2].kind
    else {
        panic!("expected ink");
    };
    assert!((stroke_width - 0.004).abs() < 1e-5);
    assert_eq!(strokes.len(), 1);
    assert_eq!(strokes[0].len(), 2);
    assert!((strokes[0][0].x - 0.1).abs() < 1e-4 && (strokes[0][0].y - 0.2).abs() < 1e-4);
    assert!((strokes[0][1].x - 0.3).abs() < 1e-4 && (strokes[0][1].y - 0.35).abs() < 1e-4);
}

#[test]
fn roundtrips_signature_image_data_url() {
    let mut store = AnnotationStore::new();
    let data_url = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==".to_string();
    store.add(Annotation::new(
        0,
        sample_rect(),
        Color {
            r: 0,
            g: 0,
            b: 0,
            a: 255,
        },
        AnnotationKind::Signature {
            image_data_url: Some(data_url.clone()),
        },
    ));
    let xfdf = export_xfdf(store.list());
    assert!(xfdf.contains("<stamp"));
    assert!(xfdf.contains("<imagedata>data:image/png;base64,"));
    let imported = import_xfdf(&xfdf).expect("import signature");
    assert_eq!(imported.len(), 1);
    assert_eq!(
        imported[0].kind,
        AnnotationKind::Signature {
            image_data_url: Some(data_url),
        }
    );
}

#[test]
fn rejects_unsafe_imagedata_urls_on_xfdf_import() {
    let xml = concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve"><annots>"#,
        r#"<stamp page="0" rect="0.1,0.1,0.3,0.2" name="s1"><imagedata>https://evil.example/leak.png</imagedata></stamp>"#,
        r#"<stamp page="0" rect="0.1,0.3,0.3,0.4" name="s2" icon="APPROVED"><imagedata>/same-origin</imagedata></stamp>"#,
        r#"</annots></xfdf>"#,
    );
    let imported = import_xfdf(xml).expect("import xfdf");
    assert_eq!(imported.len(), 2);
    assert_eq!(
        imported[0].kind,
        AnnotationKind::Signature {
            image_data_url: None
        }
    );
    assert_eq!(
        imported[1].kind,
        AnnotationKind::Stamp {
            label: "APPROVED".to_string(),
            image_data_url: None,
            rotation_deg: None,
        }
    );
}

#[test]
fn imports_empty_annots_and_rejects_invalid_xml() {
    let empty_self = r#"<?xml version="1.0"?><xfdf><annots/></xfdf>"#;
    let empty_pair = r#"<?xml version="1.0"?><xfdf><annots></annots></xfdf>"#;
    assert_eq!(import_xfdf(empty_self).expect("empty self").len(), 0);
    assert_eq!(import_xfdf(empty_pair).expect("empty pair").len(), 0);
    assert!(import_xfdf("<notxfdf/>").is_err());
    let missing_rect =
        vellum_core::import_xfdf_with_report(r#"<xfdf><annots><text page="0" /></annots></xfdf>"#)
            .expect("skips malformed annotation");
    assert_eq!(missing_rect.annotations, []);
    assert_eq!(missing_rect.skipped.len(), 1);
    let bad_page = vellum_core::import_xfdf_with_report(
        r#"<xfdf><annots><text page="abc" rect="0,0,1,1" /></annots></xfdf>"#,
    )
    .expect("skips invalid page attr");
    assert_eq!(bad_page.annotations, []);
    assert_eq!(bad_page.skipped.len(), 1);
}
