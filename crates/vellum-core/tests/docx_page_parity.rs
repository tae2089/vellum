//! Parity of the DOCX parts this owner reads with the TypeScript parser (#3939).

use vellum_core::docx::parse_docx_archive;
use vellum_core::docx::types::{DocxDocumentModel, DocxParseError, DocxParseOptions};

fn build_stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in entries {
        let offset = u32::try_from(out.len()).expect("zip offset");
        let name_bytes = name.as_bytes();
        let name_len = u16::try_from(name_bytes.len()).expect("name len");
        let data_len = u32::try_from(data.len()).expect("data len");
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&data_len.to_le_bytes());
        central.extend_from_slice(&data_len.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }
    let cd_offset = u32::try_from(out.len()).expect("cd offset");
    let cd_size = u32::try_from(central.len()).expect("cd size");
    let count = u16::try_from(entries.len()).expect("entry count");
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn parse(body: &str, parts: &[(&str, &[u8])]) -> Result<DocxDocumentModel, DocxParseError> {
    let document =
        format!(r#"<w:document xmlns:w="w" xmlns:r="r"><w:body>{body}</w:body></w:document>"#);
    let mut entries: Vec<(&str, &[u8])> = vec![("word/document.xml", document.as_bytes())];
    entries.extend_from_slice(parts);
    parse_docx_archive(
        &build_stored_zip(&entries),
        "a.docx",
        &DocxParseOptions::default(),
    )
}

#[test]
fn keeps_every_picture_part_without_new_warnings() {
    let doc = parse(
        "<w:p/>",
        &[
            ("word/media/header-only.png", b"png".as_slice()),
            ("word/Media/unused.wmf", b"wmf".as_slice()),
        ],
    )
    .expect("parses");
    assert_eq!(doc.media.len(), 2);
    assert!(doc.warnings.is_none());
}

#[test]
fn fails_on_a_picture_part_over_the_read_limit() {
    let huge = vec![0u8; 33 * 1024 * 1024];
    let error =
        parse("<w:p/>", &[("word/media/huge.png", huge.as_slice())]).expect_err("over the limit");
    assert_eq!(error.code, "DOCUMENT_OPEN_FAILED");
}

#[test]
fn reads_section_settings_the_renderer_needs() {
    let settings: &[u8] = br#"<w:settings><w:gutterAtTop/><w:mirrorMargins/><w:footnotePr><w:numRestart w:val="eachPage"/></w:footnotePr></w:settings>"#;
    let body = r#"<w:p/><w:sectPr><w:pgMar w:top="1440" w:left="1440" w:gutter="720"/><w:cols w:equalWidth="0"><w:col w:w="2000" w:space="400"/><w:col w:w="3000"/></w:cols><w:docGrid w:type="lines" w:linePitch="800"/><w:pgBorders w:offsetFrom="page"><w:top w:val="wave" w:space="24"/></w:pgBorders></w:sectPr>"#;
    let doc = parse(body, &[("word/settings.xml", settings)]).expect("parses");
    let setup = &doc.page_setup;
    assert!((setup.margin_left - 72.0).abs() < 1e-9);
    assert!((setup.margin_top - 108.0).abs() < 1e-9);
    assert_eq!(setup.gutter_pt, Some(0.0));
    assert_eq!(setup.mirror_margins, Some(true));
    assert_eq!(setup.footnote_each_page, Some(true));
    assert_eq!(setup.column_count, Some(2));
    assert_eq!(setup.line_pitch, Some(40.0));
    let borders = setup.border_settings.as_ref().expect("borders");
    assert_eq!(borders.offset_from, "page");
    assert_eq!(
        borders.sides.top.as_ref().map(|s| s.style.as_str()),
        Some("wave")
    );
}

#[test]
fn reads_header_templates_with_links_fields_and_tables() {
    let header: &[u8] = br#"<w:hdr><w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Left</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Right</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:hyperlink r:id="x"><w:r><w:t>site</w:t></w:r></w:hyperlink><w:r><w:ptab w:alignment="right"/><w:t xml:space="preserve"> </w:t></w:r><w:fldSimple w:instr="STYLEREF &quot;Heading 1&quot;"><w:r><w:t>STALE</w:t></w:r></w:fldSimple></w:p></w:hdr>"#;
    let rels: &[u8] =
        br#"<Relationships><Relationship Id="h" Target="header1.xml"/></Relationships>"#;
    let link: &[u8] = br#"<Relationships><Relationship Id="x" Target="https://example.com" TargetMode="External"/></Relationships>"#;
    let body = r#"<w:p/><w:sectPr><w:headerReference w:type="default" r:id="h"/></w:sectPr>"#;
    let doc = parse(
        body,
        &[
            ("word/_rels/document.xml.rels", rels),
            ("word/header1.xml", header),
            ("word/_rels/header1.xml.rels", link),
        ],
    )
    .expect("parses");
    let headers = &doc.page_setup.headers;
    let text = &headers.default_text;
    assert!(text.contains("Left\t"), "{text:?}");
    assert!(text.contains("\u{E002}https://example.com\u{E003}site\u{E002}\u{E003}"));
    assert!(text.contains("\u{E000}STYLE:Heading 1\u{E001}"));
    assert!(!text.contains("STALE"));
    let tabs = headers.tabs.as_ref().and_then(|t| t.default.as_ref());
    assert_eq!(tabs.expect("tabs").len(), 2);
}

#[test]
fn a_note_paragraph_with_a_deleted_mark_joins_the_next() {
    let notes: &[u8] = br#"<w:footnotes><w:footnote w:id="1"><w:p><w:pPr><w:rPr><w:del w:id="1"/></w:rPr></w:pPr><w:r><w:t xml:space="preserve">joined </w:t></w:r></w:p><w:p><w:r><w:t>together</w:t></w:r></w:p></w:footnote></w:footnotes>"#;
    let doc = parse("<w:p/>", &[("word/footnotes.xml", notes)]).expect("parses");
    let note = &doc.footnotes.as_ref().expect("notes")[0];
    assert_eq!(note.text, "joined together");
    assert!(note.runs.is_none());
}

fn math_runs(math: &str) -> Vec<(String, String, bool)> {
    let body = format!("<w:p><m:oMath>{math}</m:oMath></w:p>");
    let doc = parse(&body, &[]).expect("parses");
    let vellum_core::docx::types::DocxBlock::Paragraph(paragraph) = &doc.blocks[0] else {
        panic!("a paragraph");
    };
    paragraph
        .runs
        .iter()
        .map(|run| {
            (
                run.text.clone(),
                run.style.color.clone(),
                run.style.math.is_some(),
            )
        })
        .collect()
}

#[test]
fn writes_math_as_linear_text_with_stacked_fractions() {
    let text = |s: &str| format!("<m:r><m:t>{s}</m:t></m:r>");
    let fraction =
        |num: &str, den: &str| format!("<m:f><m:num>{num}</m:num><m:den>{den}</m:den></m:f>");
    let nested = format!(
        "<m:d><m:e>{}</m:e></m:d>",
        fraction(&fraction(&text("a"), &text("b")), &text("c"))
    );
    let runs = math_runs(&nested);
    assert_eq!(runs[0].0, "(((a/b)/c))");
    assert!(runs[0].2);
    let root = format!(
        "<m:rad><m:deg>{}</m:deg><m:e>{}</m:e></m:rad>",
        text("3"),
        text("x")
    );
    assert_eq!(math_runs(&root)[0].0, "³√(x)");
}

#[test]
fn keeps_the_formatting_of_each_math_run() {
    let runs = math_runs(
        r#"<m:r><w:rPr><w:color w:val="FF0000"/></w:rPr><m:t>x+</m:t></m:r><m:r><m:rPr><m:scr m:val="double-struck"/></m:rPr><m:t>R</m:t></m:r>"#,
    );
    let shown: Vec<(&str, &str)> = runs.iter().map(|r| (r.0.as_str(), r.1.as_str())).collect();
    assert_eq!(shown, [("x+", "#ff0000"), ("ℝ", "#111827")]);
}

#[test]
fn omml_escaped_ampersand_does_not_color_the_generated_script_operator() {
    let a = "<m:r><m:t>a</m:t></m:r>";
    let b = "<m:r><m:t>b</m:t></m:r>";
    let amp = r#"<m:r><w:rPr><w:color w:val="FF0000"/></w:rPr><m:t>&amp;</m:t></m:r>"#;
    for (math, following) in [
        (format!("{a}{amp}{b}"), "b"),
        (
            format!("{a}<m:sSup><m:e>{amp}</m:e><m:sup>{b}</m:sup></m:sSup>"),
            "^b",
        ),
    ] {
        let style = math_runs(&math);
        let runs: Vec<_> = style.iter().map(|r| (r.0.as_str(), r.1.as_str())).collect();
        assert_eq!(
            runs,
            [("a", "#111827"), ("&", "#ff0000"), (following, "#111827")]
        );
    }
    let styled = format!("<m:sSup><m:e>{amp}</m:e><m:sup>{amp}</m:sup></m:sSup>");
    let uniform = math_runs(&styled);
    assert_eq!(uniform[0].0, "&^&");
    assert_eq!(uniform[0].1, "#ff0000");
    assert_eq!(uniform.len(), 1);
}

#[test]
fn omml_hide_properties_do_not_contribute_runs_or_fraction_layout() {
    let r = |text: &str| format!("<m:r><m:t>{text}</m:t></m:r>");
    let math = format!(
        r#"<m:rad><m:radPr><m:degHide m:val='&#49;'/></m:radPr><m:deg>{}</m:deg><m:e>{}</m:e></m:rad><m:nary><m:naryPr><m:chr m:val="∑"/><m:subHide/><m:supHide m:val="0"/></m:naryPr><m:sub>{}</m:sub><m:sup>{}</m:sup><m:e>{}</m:e></m:nary>"#,
        r("3"),
        r("x"),
        r("i=1"),
        r("n"),
        r("y")
    );
    assert_eq!(math_runs(&math)[0].0, "√(x)∑^n y");
    let fraction = format!("<m:f><m:num>{math}</m:num><m:den>{}</m:den></m:f>", r("z"));
    let runs = math_runs(&fraction);
    assert_eq!(runs[0].0, "(√(x)∑^n y/z)");
    assert!(runs[0].2);
}

#[test]
fn nary_text_distinguishes_compound_body_from_following_term() {
    let r = |text: &str| format!("<m:r><m:t>{text}</m:t></m:r>");
    let sum = |body: &str, sub: &str| {
        format!(
            r#"<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>{sub}</m:sub><m:e>{body}</m:e></m:nary>"#
        )
    };
    assert_eq!(math_runs(&sum(&r("x+y"), &r("i=1")))[0].0, "∑_(i=1) (x+y)");
    assert_eq!(math_runs(&(sum(&r("x"), "") + &r("+y")))[0].0, "∑ x+y");
    assert_eq!(
        math_runs(&sum(&r("(x+y)"), &r("(i=1)")))[0].0,
        "∑_(i=1) (x+y)"
    );
    assert_eq!(math_runs(&sum(&r("−x"), &r("i")))[0].0, "∑_i (−x)");
}

#[test]
fn omml_scripts_group_displayed_graphemes() {
    let r = |text: &str| format!("<m:r><m:t>{text}</m:t></m:r>");
    for (exponent, expected) in [("𝑛", "x^𝑛"), ("n&#x302;", "x^n\u{302}"), ("n+1", "x^(n+1)")]
    {
        let math = format!(
            "<m:sSup><m:e>{}</m:e><m:sup>{}</m:sup></m:sSup>",
            r("x"),
            r(exponent)
        );
        assert_eq!(math_runs(&math)[0].0, expected);
    }
    let combined = format!(
        "<m:sSubSup><m:e>{}</m:e><m:sub>{}{}</m:sub><m:sup>{}</m:sup></m:sSubSup>",
        r("x"),
        r("i"),
        r("&#x302;"),
        r("𝑛")
    );
    assert_eq!(math_runs(&combined)[0].0, "x_i\u{302}^𝑛");
}

#[test]
fn omml_normal_text_switch_respects_explicit_math_style() {
    for (props, expected) in [
        ("", (true, false)),
        ("<m:nor/>", (false, false)),
        (
            "<!-- <m:nor/> --><m:ctrlPr><m:nor/></m:ctrlPr>",
            (true, false),
        ),
        (r#"<m:nor m:val="1"/>"#, (false, false)),
        (r#"<m:nor m:val="0"/>"#, (true, false)),
        (r#"<m:nor m:val="false"/>"#, (true, false)),
        (r#"<m:nor m:val="&#48;"/>"#, (true, false)),
        (
            r#"<m:nor m:val="false"/><m:sty m:val="p"/>"#,
            (false, false),
        ),
        (r#"<m:nor m:val="false"/><m:sty m:val="b"/>"#, (false, true)),
        (r#"<m:nor m:val="false"/><m:sty m:val="bi"/>"#, (true, true)),
        (r#"<m:nor m:val="true"/><m:sty m:val="bi"/>"#, (false, true)),
    ] {
        let body =
            format!("<w:p><m:oMath><m:r><m:rPr>{props}</m:rPr><m:t>x</m:t></m:r></m:oMath></w:p>");
        let doc = parse(&body, &[]).expect("parses");
        let vellum_core::docx::types::DocxBlock::Paragraph(paragraph) = &doc.blocks[0] else {
            panic!("a paragraph");
        };
        let style = &paragraph.runs[0].style;
        assert_eq!((style.italic, style.bold), expected, "{props}");
    }
}
