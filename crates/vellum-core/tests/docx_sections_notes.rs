//! Integration tests for Rust DOCX multi-section, headers/footers, notes, comments, fields, and links (#3892).

use vellum_core::docx::parse_docx_archive;
use vellum_core::docx::types::{DocxBlock, DocxParseOptions};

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

#[test]
fn parses_multi_section_headers_footers_notes_comments_and_links() {
    let doc = r#"<w:document xmlns:w="w" xmlns:r="r"><w:body>
      <w:p><w:bookmarkStart w:id="0" w:name="s1"/><w:r><w:t>Body </w:t></w:r><w:hyperlink r:id="rIdExt" w:tooltip="Docs"><w:r><w:t>Link</w:t></w:r></w:hyperlink><w:r><w:footnoteReference w:id="1"/></w:r><w:bookmarkEnd w:id="0"/></w:p>
      <w:p><w:hyperlink w:anchor="s1"><w:r><w:t>Jump</w:t></w:r></w:hyperlink><w:r><w:endnoteReference w:id="1"/></w:r></w:p>
      <w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:cols w:num="2" w:space="720"/><w:headerReference w:type="default" r:id="rIdH1"/><w:footerReference w:type="default" r:id="rIdF1"/><w:lnNumType w:countBy="1" w:start="1" w:restart="newPage"/></w:sectPr></w:pPr></w:p>
      <w:p><w:r><w:t>Sec2</w:t></w:r></w:p>
      <w:sectPr><w:pgSz w:w="16838" w:h="11906"/><w:pgNumType w:start="5"/></w:sectPr>
    </w:body></w:document>"#;
    let rels = br#"<Relationships>
      <Relationship Id="rIdExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>
      <Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
      <Relationship Id="rIdF1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
    </Relationships>"#;
    let zip = build_stored_zip(&[
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", rels),
        ("word/header1.xml", br#"<w:hdr xmlns:w="w"><w:p><w:r><w:t>HDR</w:t></w:r></w:p></w:hdr>"#),
        ("word/footer1.xml", br#"<w:ftr xmlns:w="w"><w:p><w:r><w:t>P </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>"#),
        ("word/footnotes.xml", br#"<w:footnotes xmlns:w="w"><w:footnote w:id="1"><w:p><w:r><w:t>FN1</w:t></w:r></w:p></w:footnote></w:footnotes>"#),
        ("word/endnotes.xml", br#"<w:endnotes xmlns:w="w"><w:endnote w:id="1"><w:p><w:r><w:t>EN1</w:t></w:r></w:p></w:endnote></w:endnotes>"#),
        ("word/comments.xml", br#"<w:comments xmlns:w="w"><w:comment w:id="0" w:author="A"><w:p><w:r><w:t>CM</w:t></w:r></w:p></w:comment></w:comments>"#),
    ]);
    let parsed = parse_docx_archive(&zip, "s.docx", &DocxParseOptions::default()).expect("parse");
    assert_eq!(parsed.page_setup.column_count, Some(2));
    assert_eq!(parsed.header_text, "HDR");
    assert_eq!(parsed.footer_text, "P \u{E000}PAGE\u{E001}");
    assert_eq!(parsed.footnotes.as_ref().expect("fn")[0].text, "FN1");
    assert_eq!(parsed.endnotes.as_ref().expect("en")[0].text, "EN1");
    assert_eq!(parsed.comments[0].author, "A");
    assert!(matches!(parsed.blocks[3], DocxBlock::SectionBreak(_)));
    if let DocxBlock::SectionBreak(sb) = &parsed.blocks[3] {
        assert_eq!(sb.page_setup.page_number_start, Some(5));
        assert_eq!(sb.page_setup.headers.default_text, "HDR");
    }
}
