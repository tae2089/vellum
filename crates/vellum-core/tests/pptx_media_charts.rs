//! Integration tests for Rust PPTX images, binary media payload, charts, and comments (#3886).

use vellum_core::pptx::types::PptxParseOptions;
use vellum_core::pptx::{parse_pptx_archive, parse_pptx_archive_binary};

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
fn parses_images_binary_media_charts_and_comments() {
    let png_bytes: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    ];
    let slide = br#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r" xmlns:c="c"><p:cSld><p:spTree>
      <p:pic>
        <p:blipFill><a:blip r:embed="rIdImg"><a:alphaModFix amt="80000"/><a:grayscl/></a:blip><a:srcRect l="10000" t="0" r="10000" b="0"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="5334000" y="381000"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr>
      </p:pic>
      <p:graphicFrame>
        <p:xfrm><a:off x="457200" y="2159000"/><a:ext cx="5080000" cy="2540000"/></p:xfrm>
        <a:graphic><a:graphicData><c:chart r:id="rIdChart"/></a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree></p:cSld></p:sld>"#;
    let zip = build_stored_zip(&[
        (
            "ppt/presentation.xml",
            br#"<p:presentation xmlns:p="p" xmlns:r="r"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#,
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            br#"<Relationships>
              <Relationship Id="rId1" Target="slides/slide1.xml"/>
              <Relationship Id="rIdA" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors" Target="commentAuthors.xml"/>
            </Relationships>"#,
        ),
        (
            "ppt/commentAuthors.xml",
            br#"<p:cmAuthorLst xmlns:p="p"><p:cmAuthor id="1" name="Reviewer"/></p:cmAuthorLst>"#,
        ),
        (
            "ppt/comments/comment1.xml",
            "<p:cmLst xmlns:p=\"p\"><p:cm authorId=\"1\" dt=\"2026-12-29T00:00:00\"><p:pos x=\"1200\" y=\"800\"/><p:text>검토 메모</p:text></p:cm></p:cmLst>".as_bytes(),
        ),
        ("ppt/media/image1.png", png_bytes),
        ("ppt/charts/chart1.xml", br#"<c:chartSpace xmlns:c="c"><c:chart/></c:chartSpace>"#),
        ("ppt/slides/slide1.xml", slide),
        (
            "ppt/slides/_rels/slide1.xml.rels",
            br#"<Relationships>
              <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
              <Relationship Id="rIdChart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
              <Relationship Id="rIdCm" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments/comment1.xml"/>
            </Relationships>"#,
        ),
    ]);
    let pres = parse_pptx_archive(&zip, "m.pptx", &PptxParseOptions::default()).expect("parse");
    assert_eq!(
        pres.media.get("ppt/media/image1.png").map(Vec::as_slice),
        Some(png_bytes)
    );
    let s = &pres.slides[0];
    assert_eq!(s.images.len(), 1);
    assert_eq!(s.images[0].opacity, Some(0.8));
    assert_eq!(s.images[0].src_rect.as_ref().map(|r| r.l), Some(0.1));
    assert_eq!(s.charts.as_ref().map(Vec::len), Some(1));
    let cm = &s.comments.as_ref().expect("comments")[0];
    assert_eq!(cm.author.as_deref(), Some("Reviewer"));
    assert_eq!(cm.kind.contents, "검토 메모");

    // Verify binary VPW1 frame appends media bytes outside JSON.
    let bin = parse_pptx_archive_binary(&zip, "m.pptx", &PptxParseOptions::default());
    assert_eq!(&bin[..4], b"VPW1");
    let meta_len = u32::from_le_bytes([bin[4], bin[5], bin[6], bin[7]]) as usize;
    let count_off = 8 + meta_len;
    assert_eq!(
        u32::from_le_bytes([
            bin[count_off],
            bin[count_off + 1],
            bin[count_off + 2],
            bin[count_off + 3],
        ]),
        1
    );
}
