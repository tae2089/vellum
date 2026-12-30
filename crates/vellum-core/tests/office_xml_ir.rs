use std::fmt::Write;

use vellum_core::{OfficeBlock, OfficeFormat, parse_docx_xml, parse_hwpx_xml};

#[test]
fn parses_korean_hwpx_paragraphs_tables_and_entities() {
    let xml = r#"
    <hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">
      <hp:p><hp:run><hp:t>안녕하세요 &amp; Vellum &#x2605;</hp:t></hp:run></hp:p>
      <hp:tbl>
        <hp:tr>
          <hp:tc><hp:subList><hp:p><hp:run><hp:t>항목</hp:t></hp:run></hp:p></hp:subList></hp:tc>
          <hp:tc><hp:subList><hp:p><hp:run><hp:t>값</hp:t></hp:run></hp:p></hp:subList></hp:tc>
        </hp:tr>
        <hp:tr>
          <hp:tc><hp:subList><hp:p><hp:run><hp:t>문서</hp:t></hp:run></hp:p></hp:subList></hp:tc>
          <hp:tc><hp:subList><hp:p><hp:run><hp:t>한글 HWPX</hp:t></hp:run></hp:p></hp:subList></hp:tc>
        </hp:tr>
      </hp:tbl>
      <hp:p><hp:run><hp:t>마지막 단락</hp:t></hp:run></hp:p>
    </hs:sec>"#;

    let ir = parse_hwpx_xml("sample.hwpx", xml);
    assert_eq!(ir.format, OfficeFormat::Hwpx);
    assert_eq!(ir.pages.len(), 1);
    assert_eq!(ir.pages[0].blocks.len(), 4);
    assert_eq!(
        ir.pages[0].blocks[0],
        OfficeBlock::Paragraph {
            text: "안녕하세요 & Vellum ★".to_string(),
        }
    );
    assert_eq!(
        ir.pages[0].blocks[1],
        OfficeBlock::TableRow {
            cells: vec!["항목".to_string(), "값".to_string()],
        }
    );
    assert_eq!(
        ir.pages[0].blocks[3],
        OfficeBlock::Paragraph {
            text: "마지막 단락".to_string(),
        }
    );
}

#[test]
fn parses_docx_headings_tables_and_paginates() {
    let mut xml = String::from(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Vellum 사양서</w:t></w:r></w:p>
          <w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>하위 제목</w:t></w:r></w:p>
          <w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
    );
    for i in 0..30 {
        let _ = write!(xml, "<w:p><w:r><w:t>본문 {i}</w:t></w:r></w:p>");
    }
    xml.push_str(
        "<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>새 페이지</w:t></w:r></w:p></w:body></w:document>",
    );

    let ir = parse_docx_xml("spec.docx", &xml);
    assert_eq!(ir.format, OfficeFormat::Docx);
    assert_eq!(ir.pages.len(), 3);
    assert_eq!(
        ir.pages[0].blocks[0],
        OfficeBlock::Heading {
            level: 1,
            text: "Vellum 사양서".to_string(),
        }
    );
    assert_eq!(
        ir.pages[0].blocks[1],
        OfficeBlock::Heading {
            level: 2,
            text: "하위 제목".to_string(),
        }
    );
    assert_eq!(
        ir.pages[0].blocks[2],
        OfficeBlock::TableRow {
            cells: vec!["A".to_string(), "B".to_string()],
        }
    );
    assert_eq!(
        ir.pages[2].blocks[0],
        OfficeBlock::Paragraph {
            text: "새 페이지".to_string(),
        }
    );
}
