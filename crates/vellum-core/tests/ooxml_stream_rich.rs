use vellum_core::ooxml_stream::{DocxStreamBlock, parse_docx_stream_xml};

#[test]
fn parses_hyperlinks_ins_del_page_breaks_and_omath() {
    let xml = r#"<w:document><w:body>
      <w:p>
        <w:r><w:t>Before </w:t></w:r>
        <w:hyperlink r:id="rIdLink"><w:r><w:t>Click</w:t></w:r></w:hyperlink>
        <w:del><w:r><w:delText>Deleted</w:delText></w:r></w:del>
        <w:ins><w:r><w:t> Added</w:t></w:r></w:ins>
        <m:oMath><m:r><m:t>E=mc2</m:t></m:r></m:oMath>
        <w:r><w:br w:type="page"/></w:r>
        <w:r><w:t>After</w:t></w:r>
      </w:p>
    </w:body></w:document>"#;

    let doc = parse_docx_stream_xml("rich.docx", xml).expect("rich docx");
    assert_eq!(doc.blocks.len(), 3);

    match &doc.blocks[0] {
        DocxStreamBlock::Paragraph { runs, .. } => {
            assert_eq!(runs[0].text, "Before ");
            assert_eq!(runs[0].hyperlink_id, None);
            assert_eq!(runs[1].text, "Click");
            assert_eq!(runs[1].hyperlink_id.as_deref(), Some("rIdLink"));
            assert_eq!(runs[2].text, " Added");
            assert!(runs.iter().all(|r| !r.text.contains("Deleted")));
            let math = runs.iter().find(|r| r.text == "E=mc2").expect("math run");
            assert!(math.style.italic);
        }
        other => panic!("expected paragraph, got {other:?}"),
    }
    assert_eq!(doc.blocks[1], DocxStreamBlock::PageBreak);
    match &doc.blocks[2] {
        DocxStreamBlock::Paragraph { runs, .. } => assert_eq!(runs[0].text, "After"),
        other => panic!("expected trailing paragraph, got {other:?}"),
    }

    let json = serde_json::to_string(&doc).expect("serialize");
    assert!(json.contains("\"hyperlinkId\":\"rIdLink\""));
    assert!(json.contains("\"headingLevel\""));
    assert!(json.contains("\"imageRefs\""));
    assert!(json.contains("\"kind\":\"pageBreak\""));
}

#[test]
fn parses_docx_stream_formatting_tables_and_images() {
    let xml = r#"<w:document><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/></w:pPr>
        <w:r><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="1E293B"/></w:rPr><w:t>제목 한글</w:t></w:r>
        <w:r><w:drawing><a:blip r:embed="rId5"/></w:drawing></w:r>
      </w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>셀A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>셀B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    </w:body></w:document>"#;
    let doc = parse_docx_stream_xml("sample.docx", xml).expect("docx");
    assert_eq!(doc.blocks.len(), 2);
    match &doc.blocks[0] {
        DocxStreamBlock::Paragraph {
            runs,
            heading_level,
            align,
            image_refs,
            ..
        } => {
            assert_eq!(*heading_level, Some(1));
            assert_eq!(align, "center");
            assert_eq!(runs[0].text, "제목 한글");
            assert!(runs[0].style.bold);
            assert_eq!(runs[0].style.font_size, Some(16.0));
            assert_eq!(runs[0].style.color.as_deref(), Some("#1E293B"));
            assert_eq!(image_refs, &vec!["rId5".to_string()]);
        }
        other => panic!("expected paragraph, got {other:?}"),
    }
    assert_eq!(
        doc.blocks[1],
        DocxStreamBlock::Table {
            rows: vec![vec!["셀A".to_string(), "셀B".to_string()]]
        }
    );
}

#[test]
fn preserves_tabs_breaks_hyphens_empty_paras_indents_spacing_and_txbx_outer_text() {
    let xml = r#"<w:document><w:body>
      <w:p><w:pPr><w:ind w:left="1440"/><w:spacing w:before="360" w:after="240"/></w:pPr><w:r><w:t>10</w:t><w:tab/><w:t>20</w:t><w:br/><w:t>30</w:t></w:r></w:p>
      <w:p><w:r><w:t>A</w:t><w:noBreakHyphen/><w:t>B</w:t></w:r></w:p>
      <w:p></w:p>
      <w:p/>
      <w:p><w:r><w:t>FIRST</w:t><w:br w:type="page"/><w:t>SECOND</w:t></w:r></w:p>
      <w:p><w:r><w:t>BEFORE </w:t></w:r><w:txbxContent><w:p><w:r><w:t>BOXTEXT</w:t></w:r></w:p></w:txbxContent><w:r><w:t> AFTER</w:t></w:r></w:p>
    </w:body></w:document>"#;
    let doc = parse_docx_stream_xml("parity.docx", xml).expect("parity");
    match &doc.blocks[0] {
        DocxStreamBlock::Paragraph {
            runs,
            indent_left,
            space_before,
            space_after,
            ..
        } => {
            assert_eq!(runs[0].text, "10\t20\n30");
            assert_eq!(*indent_left, Some(72.0));
            assert_eq!(*space_before, Some(18.0));
            assert_eq!(*space_after, Some(12.0));
        }
        other => panic!("expected para 0, got {other:?}"),
    }
    match &doc.blocks[1] {
        DocxStreamBlock::Paragraph { runs, .. } => assert_eq!(runs[0].text, "A-B"),
        other => panic!("expected para 1, got {other:?}"),
    }
    assert!(matches!(&doc.blocks[2], DocxStreamBlock::Paragraph { runs, .. } if runs.is_empty()));
    assert!(matches!(&doc.blocks[3], DocxStreamBlock::Paragraph { runs, .. } if runs.is_empty()));
    assert!(
        matches!(&doc.blocks[4], DocxStreamBlock::Paragraph { runs, .. } if runs[0].text == "FIRST")
    );
    assert_eq!(doc.blocks[5], DocxStreamBlock::PageBreak);
    assert!(
        matches!(&doc.blocks[6], DocxStreamBlock::Paragraph { runs, .. } if runs[0].text == "SECOND")
    );
    match &doc.blocks[7] {
        DocxStreamBlock::Paragraph { runs, .. } => {
            let joined: String = runs.iter().map(|r| r.text.as_str()).collect();
            assert_eq!(joined, "BEFORE  AFTER");
        }
        other => panic!("expected outer para, got {other:?}"),
    }
}

#[test]
fn captures_drawing_extent_dimensions_per_image() {
    let xml = r#"<w:document><w:body>
      <w:p>
        <w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="1270000"/><a:blip r:embed="rId1"/></wp:inline></w:drawing></w:r>
        <w:r><w:drawing><wp:inline><a:blip r:embed="rId2"/></wp:inline></w:drawing></w:r>
      </w:p>
    </w:body></w:document>"#;
    let doc = parse_docx_stream_xml("imgs.docx", xml).expect("imgs");
    match &doc.blocks[0] {
        DocxStreamBlock::Paragraph {
            image_refs,
            image_sizes,
            ..
        } => {
            assert_eq!(image_refs, &vec!["rId1".to_string(), "rId2".to_string()]);
            assert_eq!(image_sizes, &vec![(100.0, 100.0), (360.0, 220.0)]);
        }
        other => panic!("expected para, got {other:?}"),
    }
}
