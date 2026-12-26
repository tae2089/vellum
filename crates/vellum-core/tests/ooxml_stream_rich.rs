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
