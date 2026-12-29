//! Integration tests for Rust DOCX inline/floating images, binary media buffer, charts, OMML, and ruby (#3893).

use vellum_core::docx::types::{DocxBlock, DocxParseOptions};
use vellum_core::docx::{parse_docx_archive, parse_docx_archive_binary};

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
fn parses_inline_floating_images_binary_media_charts_omml_and_ruby() {
    let png: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    ];
    let doc = "<w:document xmlns:w=\"w\" xmlns:r=\"r\" xmlns:wp=\"wp\" xmlns:a=\"a\" xmlns:c=\"c\" xmlns:m=\"m\"><w:body>
      <w:p>
        <w:r><w:drawing><wp:inline><wp:extent cx=\"914400\" cy=\"914400\"/><wp:docPr id=\"1\" name=\"Logo\" descr=\"로고\"/><a:graphic><a:graphicData><a:blip r:embed=\"rIdImg\"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>
        <m:oMath><m:r><m:t>E=mc^2</m:t></m:r></m:oMath>
        <w:ruby><w:rt><w:r><w:t>かんじ</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>漢字</w:t></w:r></w:rubyBase></w:ruby>
      </w:p>
      <w:p><w:r><w:drawing><wp:inline><wp:extent cx=\"3810000\" cy=\"2540000\"/><a:graphic><a:graphicData><c:chart r:id=\"rIdChart\"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
    </w:body></w:document>";
    let rels = br#"<Relationships>
      <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
      <Relationship Id="rIdChart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/>
    </Relationships>"#;
    let zip = build_stored_zip(&[
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", rels),
        ("word/media/image1.png", png),
        (
            "word/charts/chart1.xml",
            br#"<c:chartSpace xmlns:c="c"><c:chart/></c:chartSpace>"#,
        ),
    ]);
    let parsed = parse_docx_archive(&zip, "m.docx", &DocxParseOptions::default()).expect("parse");
    assert_eq!(
        parsed.media.get("word/media/image1.png").map(Vec::as_slice),
        Some(png)
    );
    let DocxBlock::Paragraph(p) = &parsed.blocks[0] else {
        panic!("expected para");
    };
    assert_eq!(p.runs.len(), 3);
    let Some(vellum_core::docx::types::DocxInlineMedia::Image(img)) = &p.runs[0].style.inline
    else {
        panic!("expected inline image");
    };
    assert_eq!(img.alt.as_deref(), Some("로고"));
    assert_eq!(p.runs[1].text, "E=mc^2");
    assert!(p.runs[1].style.italic);
    assert_eq!(p.runs[2].text, "漢字");
    assert_eq!(p.runs[2].style.ruby.as_ref().expect("ruby").text, "かんじ");
    assert!(matches!(parsed.blocks[1], DocxBlock::Chart(_)));

    let bin = parse_docx_archive_binary(&zip, "m.docx", &DocxParseOptions::default());
    assert_eq!(&bin[..4], b"VDW1");
    let meta_len = u32::from_le_bytes([bin[4], bin[5], bin[6], bin[7]]) as usize;
    let off = 8 + meta_len;
    assert_eq!(
        u32::from_le_bytes([bin[off], bin[off + 1], bin[off + 2], bin[off + 3]]),
        1
    );
}
