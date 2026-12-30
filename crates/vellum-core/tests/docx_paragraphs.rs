//! Integration tests for Rust DOCX styles, numbering, revisions, and AlternateContent (#3890).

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
fn parses_styles_numbering_excludes_vanish_and_del_and_splits_cjk() {
    let styles = br#"<w:styles xmlns:w="w">
      <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Malgun Gothic"/><w:sz w:val="22"/><w:color w:val="1F2937"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:default="1" w:styleId="Normal"/>
      <w:style w:type="paragraph" w:styleId="Heading1"><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
    </w:styles>"#;
    let numbering = br#"<w:numbering xmlns:w="w">
      <w:abstractNum w:abstractNumId="1">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
    </w:numbering>"#;
    let doc = "<w:document xmlns:w=\"w\" xmlns:mc=\"mc\"><w:body>
      <w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr><w:r><w:t>제목 Title</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>HIDDEN</w:t></w:r><w:del><w:r><w:delText>DEL</w:delText></w:r></w:del><w:ins><w:r><w:t>KEEP</w:t></w:r></w:ins></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr></w:pPr><w:r><w:t>One</w:t></w:r></w:p>
      <w:p><mc:AlternateContent><mc:Choice Requires=\"wps\"><w:r><w:t>Choice</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>Fallback</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>
    </w:body></w:document>";
    let zip = build_stored_zip(&[
        ("word/document.xml", doc.as_bytes()),
        ("word/styles.xml", styles),
        ("word/numbering.xml", numbering),
    ]);
    let parsed =
        parse_docx_archive(&zip, "test.docx", &DocxParseOptions::default()).expect("parse");
    assert_eq!(parsed.blocks.len(), 4);
    let DocxBlock::Paragraph(h1) = &parsed.blocks[0] else {
        panic!("expected paragraph");
    };
    assert_eq!(h1.heading_level, Some(1));
    assert_eq!(h1.runs.len(), 2);
    assert_eq!(h1.runs[0].style.font_family, "Malgun Gothic");
    assert_eq!(h1.runs[1].style.font_family, "Calibri");

    let DocxBlock::Paragraph(rev) = &parsed.blocks[1] else {
        panic!("expected paragraph");
    };
    assert_eq!(rev.runs.len(), 1);
    assert_eq!(rev.runs[0].text, "KEEP");

    let DocxBlock::Paragraph(num) = &parsed.blocks[2] else {
        panic!("expected paragraph");
    };
    assert_eq!(num.list_marker.as_deref(), Some("1."));

    let DocxBlock::Paragraph(ac) = &parsed.blocks[3] else {
        panic!("expected paragraph");
    };
    assert_eq!(ac.runs[0].text, "Choice");
}

#[test]
fn preserves_explicit_default_like_color_on_dark_cell() {
    let styles = br#"<w:styles xmlns:w="w">
      <w:style w:type="paragraph" w:styleId="DarkInk">
        <w:rPr><w:color w:val="111827"/></w:rPr>
      </w:style>
    </w:styles>"#;
    let doc = br#"<w:document xmlns:w="w"><w:body>
      <w:tbl><w:tr><w:tc>
        <w:tcPr><w:shd w:val="clear" w:fill="000000"/></w:tcPr>
        <w:p><w:pPr><w:pStyle w:val="DarkInk"/></w:pPr>
          <w:r><w:t>Inherited</w:t></w:r>
          <w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>Reset auto</w:t></w:r>
          <w:r><w:rPr><w:color w:val="111827"/></w:rPr><w:t>Explicit</w:t></w:r>
        </w:p>
        <w:p><w:r><w:t>Default</w:t></w:r></w:p>
      </w:tc></w:tr></w:tbl>
    </w:body></w:document>"#;
    let zip = build_stored_zip(&[("word/document.xml", doc), ("word/styles.xml", styles)]);
    let parsed =
        parse_docx_archive(&zip, "contrast.docx", &DocxParseOptions::default()).expect("parse");
    let DocxBlock::Table(table) = &parsed.blocks[0] else {
        panic!("expected table");
    };
    let colors: Vec<(&str, &str)> = table.rows[0][0]
        .paragraphs
        .iter()
        .flat_map(|p| p.runs.iter())
        .map(|r| (r.text.as_str(), r.style.color.as_str()))
        .collect();
    assert_eq!(
        colors,
        [
            ("Inherited", "#111827"),
            ("Reset auto", "#ffffff"),
            ("Explicit", "#111827"),
            ("Default", "#ffffff"),
        ]
    );
}
