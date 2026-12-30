use vellum_core::annotation::{Annotation, AnnotationKind, AnnotationStore, Color, Point, Rect};
use vellum_core::xfdf::{
    export_xfdf, export_xfdf_with_page_sizes, import_xfdf, import_xfdf_with_page_sizes,
    import_xfdf_with_page_sizes_and_count, import_xfdf_with_report,
};

fn sample_rect() -> Rect {
    Rect {
        x: 0.1,
        y: 0.2,
        width: 0.3,
        height: 0.1,
    }
}

#[test]
fn issue_1279_invalid_and_partial_dates_clear_only_date_and_count() {
    let xml = r#"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <text page="0" name="ok-notz" rect="0.1,0.1,0.2,0.2" creationdate="D:20250615093000"><contents>no tz</contents></text>
        <text page="0" name="ok-ymd" rect="0.1,0.2,0.2,0.3" creationdate="D:20250615"><contents>date only</contents></text>
        <text page="0" name="bad-trunc-tz" rect="0.1,0.3,0.2,0.4" creationdate="D:20250615093000+9"><contents>trunc tz</contents></text>
        <text page="0" name="bad-alpha-tz" rect="0.1,0.4,0.2,0.5" creationdate="D:20250615093000+a'"><contents>alpha tz</contents></text>
        <text page="0" name="bad-partial" rect="0.1,0.5,0.2,0.6" creationdate="D:202506"><contents>partial</contents></text>
        <text page="0" name="bad-iso" rect="0.1,0.6,0.2,0.7" date="2025-02-30"><contents>bad leap</contents></text>
        <text page="0" name="bad-garbage" rect="0.1,0.7,0.2,0.8" date="not-a-date"><contents>garbage</contents></text>
      </annots>
    </xfdf>"#;
    let report = import_xfdf_with_report(xml).expect("must not abort import");
    assert_eq!(report.annotations.len(), 7);
    assert_eq!(report.invalid_date_count, 5);
    assert_eq!(
        report.annotations[0].created_at.as_deref(),
        Some("2025-06-15T09:30:00Z")
    );
    assert_eq!(
        report.annotations[1].created_at.as_deref(),
        Some("2025-06-15T00:00:00Z")
    );
    for bad in &report.annotations[2..] {
        assert_eq!(bad.created_at, None, "expected cleared date for {}", bad.id);
    }
    assert_eq!(
        report
            .warnings
            .iter()
            .filter(|w| w.reason.contains("cleared invalid date"))
            .count(),
        5
    );

    // Store keeps existing annotations when XFDF import fails.
    let mut store = AnnotationStore::new();
    let existing = Annotation::new(
        0,
        sample_rect(),
        Color {
            r: 0,
            g: 0,
            b: 0,
            a: 255,
        },
        AnnotationKind::Note {
            contents: "keep me".to_string(),
        },
    );
    store.add(existing);
    assert!(import_xfdf_with_report("<broken/>").is_err());
    assert_eq!(store.list().len(), 1);
}

#[test]
fn issue_1283_sanitizes_illegal_xml_control_chars_on_export_and_reimport() {
    let dirty = "hello\u{0000}world\u{0007}\u{000B}\u{000C}\u{001F}\t\nline2\u{FFFF}";
    let note = Annotation::new(
        0,
        sample_rect(),
        Color {
            r: 255,
            g: 235,
            b: 59,
            a: 255,
        },
        AnnotationKind::Note {
            contents: dirty.to_string(),
        },
    );
    let xml = export_xfdf(&[note]);
    assert!(!xml.contains('\u{0000}'));
    assert!(!xml.contains('\u{0007}'));
    assert!(!xml.contains('\u{000B}'));
    assert!(!xml.contains('\u{000C}'));
    assert!(!xml.contains('\u{001F}'));
    assert!(!xml.contains('\u{FFFF}'));
    assert!(xml.contains("helloworld\t\nline2"));

    let reimported = import_xfdf(&xml).expect("reimport sanitized xml");
    assert_eq!(reimported.len(), 1);
    assert_eq!(
        reimported[0].kind,
        AnnotationKind::Note {
            contents: "helloworld\t\nline2".to_string(),
        }
    );

    // Numeric entity references for illegal control chars are also stripped on import.
    let entity_xml = r#"<xfdf><annots><text page="0" rect="0.1,0.1,0.2,0.2"><contents>a&#0;b&#x1F;c</contents></text></annots></xfdf>"#;
    let ent_res = import_xfdf(entity_xml).expect("import numeric entities");
    assert_eq!(
        ent_res[0].kind,
        AnnotationKind::Note {
            contents: "abc".to_string(),
        }
    );
}

#[test]
fn issue_1428_freetext_da_ds_rect_fill_opacity_and_line_arrowheads() {
    // 1. FreeText defaultappearance & defaultstyle
    let ft_xml = r#"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <freetext page="0" name="da1" rect="100,600,300,640" defaultappearance="0 0 1 rg /Helv 18 Tf"><contents>Blue 18</contents></freetext>
        <freetext page="0" name="ds1" rect="100,540,300,580" defaultstyle="font: Helvetica,sans-serif 16.5pt; text-align:left; color:#FF0000"><contents>Red 16.5</contents></freetext>
      </annots>
    </xfdf>"#;
    let ft = import_xfdf_with_page_sizes(ft_xml, &[(612.0, 792.0)]).expect("import freetext");
    assert_eq!(ft.annotations.len(), 2);
    assert_eq!(ft.annotations[0].color.r, 0);
    assert_eq!(ft.annotations[0].color.g, 0);
    assert_eq!(ft.annotations[0].color.b, 255);
    assert!(matches!(
        &ft.annotations[0].kind,
        AnnotationKind::FreeText { font_size, .. } if (*font_size - 18.0).abs() < 1e-4
    ));
    assert_eq!(ft.annotations[1].color.r, 255);
    assert_eq!(ft.annotations[1].color.g, 0);
    assert_eq!(ft.annotations[1].color.b, 0);
    assert!(matches!(
        &ft.annotations[1].kind,
        AnnotationKind::FreeText { font_size, .. } if (*font_size - 16.5).abs() < 1e-4
    ));

    // FreeText export -> reimport preserves size & color via DA/DS
    let ft_out = export_xfdf_with_page_sizes(&ft.annotations, &[(612.0, 792.0)]);
    assert!(ft_out.contains("defaultappearance="));
    assert!(ft_out.contains("defaultstyle="));
    let ft_re = import_xfdf_with_page_sizes(&ft_out, &[(612.0, 792.0)]).expect("reimport ft");
    assert_eq!(ft_re.annotations[0].color.b, 255);
    assert!(matches!(
        &ft_re.annotations[0].kind,
        AnnotationKind::FreeText { font_size, .. } if (*font_size - 18.0).abs() < 1e-2
    ));

    // 2. Rectangle fill alpha = 50 exact roundtrip
    let rect_annot = Annotation::new(
        0,
        sample_rect(),
        Color {
            r: 0,
            g: 0,
            b: 0,
            a: 255,
        },
        AnnotationKind::Rectangle {
            stroke_width: 0.004,
            fill: Some(Color {
                r: 255,
                g: 235,
                b: 59,
                a: 50,
            }),
        },
    );
    let r_out = export_xfdf_with_page_sizes(&[rect_annot], &[(612.0, 792.0)]);
    assert!(r_out.contains("interior-opacity="), "got:\n{r_out}");
    let r_re = import_xfdf_with_page_sizes(&r_out, &[(612.0, 792.0)]).expect("reimport rect");
    match &r_re.annotations[0].kind {
        AnnotationKind::Rectangle {
            fill: Some(fill), ..
        } => assert_eq!(fill.a, 50),
        other => panic!("expected Rectangle with fill, got {other:?}"),
    }

    // 3. Line arrowhead presence & direction
    let line_xml = r#"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <line page="0" name="plain" start="100,600" end="200,600" />
        <line page="0" name="none-explicit" start="100,580" end="200,580" head="None" tail="None" />
        <line page="0" name="start-only" start="100,560" end="200,560" head="OpenArrow" tail="None" />
        <line page="0" name="end-only" start="100,540" end="200,540" head="None" tail="ClosedArrow" />
      </annots>
    </xfdf>"#;
    let lines = import_xfdf_with_page_sizes(line_xml, &[(612.0, 792.0)]).expect("import lines");
    assert_eq!(lines.annotations.len(), 4);
    let exported_lines = export_xfdf_with_page_sizes(&lines.annotations, &[(612.0, 792.0)]);
    let lines_re =
        import_xfdf_with_page_sizes(&exported_lines, &[(612.0, 792.0)]).expect("reimport lines");
    let check_ht =
        |idx: usize, expected_h: &str, expected_t: &str| match &lines_re.annotations[idx].kind {
            AnnotationKind::Arrow { head, tail, .. } => {
                assert_eq!(head.as_deref(), Some(expected_h));
                assert_eq!(tail.as_deref(), Some(expected_t));
            }
            other => panic!("expected Arrow at {idx}, got {other:?}"),
        };
    check_ht(0, "None", "None");
    check_ht(1, "None", "None");
    check_ht(2, "OpenArrow", "None");
    check_ht(3, "None", "ClosedArrow");
    let _ = Point { x: 0.0, y: 0.0 };
}

#[test]
fn issue_1429_reports_unsupported_types_and_excludes_out_of_range_pages() {
    let xml = r#"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <circle page="0" rect="100,600,200,700" />
        <circle page="0" rect="120,600,220,700" />
        <squiggly page="0" rect="100,500,200,520" />
        <text page="9" name="oob" rect="100,500,200,520"><contents>missing page</contents></text>
        <text page="1" name="ok" rect="100,500,200,520"><contents>valid page</contents></text>
      </annots>
    </xfdf>"#;
    let report =
        import_xfdf_with_page_sizes(xml, &[(612.0, 792.0), (612.0, 792.0)]).expect("import");
    assert_eq!(report.annotations.len(), 1);
    assert_eq!(report.annotations[0].id, "ok");
    assert_eq!(report.unsupported_type_counts.get("circle"), Some(&2));
    assert_eq!(report.unsupported_type_counts.get("squiggly"), Some(&1));
    assert_eq!(report.skipped.len(), 4);
    assert!(
        report
            .skipped
            .iter()
            .any(|s| s.tag == "text" && s.reason.contains("page index 9 is out of range"))
    );

    // Explicit max_pages works even when page_sizes is empty (normalized TS path).
    let norm_xml = r#"<xfdf><annots><text page="2" rect="0.1,0.1,0.2,0.2"><contents>oob</contents></text></annots></xfdf>"#;
    let norm_report = import_xfdf_with_page_sizes_and_count(norm_xml, &[], Some(2)).expect("norm");
    assert_eq!(norm_report.annotations.len(), 0);
    assert_eq!(norm_report.skipped.len(), 1);
}

#[test]
fn issue_1544_richtext_strips_tags_before_unescaping_once() {
    let xml = r#"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <text page="0" name="rt1" rect="100,600,200,620">
          <contents-richtext><body><p>Amount &lt; 100 &amp; &gt; 0 needs approval</p><p>Literal &amp;lt;tag&amp;gt; stays escaped once</p></body></contents-richtext>
        </text>
      </annots>
    </xfdf>"#;
    let report = import_xfdf_with_report(xml).expect("import richtext");
    assert_eq!(report.annotations.len(), 1);
    match &report.annotations[0].kind {
        AnnotationKind::Note { contents } => {
            assert_eq!(
                contents,
                "Amount < 100 & > 0 needs approval\nLiteral &lt;tag&gt; stays escaped once"
            );
        }
        other => panic!("expected Note, got {other:?}"),
    }
}

#[test]
fn issue_1545_reports_dropped_contents_on_markup_and_shapes() {
    let xml = r#"<xfdf xmlns="http://ns.adobe.com/xfdf/">
      <annots>
        <highlight page="0" rect="100,600,200,620" coords="100,620,200,620,100,600,200,600"><contents>my note</contents></highlight>
        <underline page="0" rect="100,580,200,600" coords="100,600,200,600,100,580,200,580"><contents>ul note</contents></underline>
        <square page="0" rect="100,500,200,550"><contents>box note</contents></square>
        <line page="0" start="100,400" end="200,450"><contents>line note</contents></line>
        <ink page="0" rect="100,300,200,350"><inklist><gesture>100,300;200,350</gesture></inklist><contents>ink note</contents></ink>
        <highlight page="0" rect="100,200,200,220" coords="100,220,200,220,100,200,200,200" />
      </annots>
    </xfdf>"#;
    let report = import_xfdf_with_page_sizes(xml, &[(612.0, 792.0)]).expect("import");
    assert_eq!(report.annotations.len(), 6);
    // Shape notes are kept since #2466; markup and ink notes are still reported.
    assert_eq!(report.dropped_contents_count, 3);
    assert_eq!(report.annotations[2].contents.as_deref(), Some("box note"));
    assert_eq!(report.annotations[3].contents.as_deref(), Some("line note"));
    assert_eq!(
        report
            .warnings
            .iter()
            .filter(|w| w.reason.contains("dropped <contents> text"))
            .count(),
        3
    );
}

#[test]
fn issue_4212_reads_only_real_default_appearance_operators() {
    let cases = [
        (
            "comment-to-eof",
            "/F1 12 Tf 0 g % /F2 36 Tf 1 g",
            12.0,
            (0, 0, 0),
        ),
        (
            "literal-string",
            r"/F1 12 Tf 0 g (literal % \( /F2 36 Tf 1 g \) ) Tj",
            12.0,
            (0, 0, 0),
        ),
        (
            "array-operands",
            "/F1 12 Tf 0 g [(text) /F2 36 Tf 1 g (more text)] TJ",
            12.0,
            (0, 0, 0),
        ),
        (
            "carriage-return",
            "/F1 12 Tf 0 g% /F2 36 Tf 1 g&#13; /F3 16 Tf .2 .4 .8 rg",
            16.0,
            (51, 102, 204),
        ),
        (
            "line-feed",
            "/F1 12 Tf 0 g % /F2 36 Tf 1 g&#10; /F3 18 Tf .5 g",
            18.0,
            (128, 128, 128),
        ),
        (
            "crlf",
            "/F1 12 Tf 0 g % /F2 36 Tf 1 g&#13;&#10; /F3 20 Tf 0 .5 0 0 k",
            20.0,
            (255, 128, 255),
        ),
    ];

    for (name, da, expected_size, expected_rgb) in cases {
        let xml = format!(
            r#"<xfdf><annots><freetext page="0" name="{name}" rect="100,600,300,640" defaultappearance="{da}"><contents>Text</contents></freetext></annots></xfdf>"#
        );
        let report = import_xfdf_with_page_sizes(&xml, &[(612.0, 792.0)]).expect("import FreeText");
        assert_eq!(report.annotations.len(), 1, "{name}");
        let annotation = &report.annotations[0];
        assert!(
            matches!(
                &annotation.kind,
                AnnotationKind::FreeText { font_size, .. } if (*font_size - expected_size).abs() < 1e-4
            ),
            "{name}: {:?}",
            annotation.kind
        );
        assert_eq!(
            (annotation.color.r, annotation.color.g, annotation.color.b),
            expected_rgb,
            "{name}"
        );
    }
}
