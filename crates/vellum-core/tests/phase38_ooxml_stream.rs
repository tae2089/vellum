use std::fmt::Write;

use vellum_core::{
    DocxStreamBlock, parse_docx_stream_xml, parse_pptx_stream_xml, parse_xlsx_shared_strings_xml,
    parse_xlsx_sheet_xml,
};

#[test]
fn parses_shared_strings_skipping_phonetic_runs() {
    let xml = r#"<sst><si><t>합계</t><rPh sb="0" eb="1"><t>hap</t></rPh></si><si><r><t>매출 &amp; 이익</t></r></si></sst>"#;
    let ss = parse_xlsx_shared_strings_xml(xml).expect("shared strings");
    assert_eq!(ss, vec!["합계", "매출 & 이익"]);
}

#[test]
fn parses_sheet_cells_merges_auto_index_and_budget() {
    let ss = vec!["항목".to_string(), "금액".to_string()];
    let xml = r#"<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c t="s"><v>1</v></c></row>
      <row><c t="inlineStr"><is><t>테스트</t></is></c><c s="2"><f>SUM(B3:B4)</f><v>42</v></c><c t="b"><v>1</v></c></row>
    </sheetData><mergeCells><mergeCell ref="A1:C1"/></mergeCells></worksheet>"#;
    let sheet = parse_xlsx_sheet_xml(xml, &ss, 100).expect("sheet");
    assert_eq!(sheet.rows, 2);
    assert_eq!(sheet.cols, 3);
    assert_eq!(sheet.merges.len(), 1);
    assert_eq!(sheet.cells[0].value, "항목");
    assert_eq!(sheet.cells[1].cell_ref, "B1");
    assert_eq!(sheet.cells[1].value, "금액");
    assert_eq!(sheet.cells[2].value, "테스트");
    assert_eq!(sheet.cells[3].formula.as_deref(), Some("SUM(B3:B4)"));
    assert_eq!(sheet.cells[3].style_index, Some(2));
    assert_eq!(sheet.cells[4].value, "TRUE");

    let capped = parse_xlsx_sheet_xml(xml, &ss, 2).expect("capped");
    assert!(capped.truncated_cells);
    assert_eq!(capped.cells.len(), 2);
    assert_eq!(capped.omitted_cell_count, 3);
}

#[test]
fn streams_large_korean_xlsx_docx_and_pptx_without_loss() {
    let mut sheet_xml = String::from("<worksheet><sheetData>");
    for r in 1..=2_000 {
        let _ = write!(
            sheet_xml,
            r#"<row r="{r}"><c r="A{r}" t="s"><v>0</v></c><c r="B{r}"><v>{r}</v></c></row>"#
        );
    }
    sheet_xml.push_str("</sheetData></worksheet>");
    let ss = vec!["매출액".to_string()];
    let sheet = parse_xlsx_sheet_xml(&sheet_xml, &ss, 10_000).expect("large xlsx");
    assert_eq!(sheet.rows, 2_000);
    assert_eq!(sheet.cells.len(), 4_000);
    assert!(!sheet.truncated_cells);

    let mut docx_xml = String::from("<w:document><w:body>");
    for i in 0..500 {
        let _ = write!(
            docx_xml,
            r"<w:p><w:r><w:t>문단 {i} 한글 테스트</w:t></w:r></w:p>"
        );
    }
    docx_xml.push_str("</w:body></w:document>");
    let doc = parse_docx_stream_xml("large.docx", &docx_xml).expect("large docx");
    assert_eq!(doc.blocks.len(), 500);
    assert!(matches!(doc.blocks[0], DocxStreamBlock::Paragraph { .. }));

    let mut pptx_xml = String::from("<p:sld><p:cSld><p:spTree>");
    for i in 0..100 {
        let _ = write!(
            pptx_xml,
            r#"<p:sp><p:spPr><a:xfrm><a:off x="0" y="{}"/><a:ext cx="1270000" cy="254000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>항목 {i}</a:t></a:r></a:p></p:txBody></p:sp>"#,
            i * 127_000
        );
    }
    pptx_xml.push_str("</p:spTree></p:cSld></p:sld>");
    let slide = parse_pptx_stream_xml(1, &pptx_xml).expect("large pptx");
    assert_eq!(slide.text_boxes.len(), 100);
}
