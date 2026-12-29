//! Integration tests for Rust PPTX rich text, East Asian fonts, RTL, bullets, body props, and links (#3884).

use vellum_core::pptx::parse_pptx_archive;
use vellum_core::pptx::types::PptxParseOptions;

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
fn parses_korean_ea_font_rtl_bullets_wordart_and_links() {
    let slide1 = r#"<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree><p:sp>
      <p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="6000000" cy="3000000"/></a:xfrm></p:spPr>
      <p:txBody>
        <a:bodyPr lIns="91440" tIns="45720" rIns="91440" bIns="45720" numCol="2" anchor="ctr" vert="vert"><a:prstTxWarp prst="textArchUp"/></a:bodyPr>
        <a:p><a:pPr algn="ctr" rtl="1" marL="127000" indent="-63500"><a:lnSpc><a:spcPct val="120000"/></a:lnSpc><a:spcBef><a:spcPts val="600"/></a:spcBef><a:tabLst><a:tab pos="914400" algn="r"/></a:tabLst></a:pPr>
          <a:r><a:rPr sz="2400" b="1" i="1" u="sng" strike="sngStrike"><a:solidFill><a:srgbClr val="1E40AF"/></a:solidFill><a:latin typeface="Calibri"/><a:ea typeface="Malgun Gothic"/></a:rPr><a:t>한글 Rich </a:t></a:r>
          <a:r><a:rPr sz="1800"><a:hlinkClick r:id="rIdExt"/></a:rPr><a:t>Docs</a:t></a:r>
        </a:p>
        <a:p><a:pPr lvl="0"><a:buClr><a:srgbClr val="DC2626"/></a:buClr><a:buChar char="•"/></a:pPr><a:r><a:t>불릿</a:t></a:r></a:p>
        <a:p><a:pPr lvl="0"><a:buAutoNum type="arabicPeriod" startAt="1"/></a:pPr><a:r><a:rPr><a:hlinkClick r:id="rIdJump" action="ppaction://hlinksldjump"/></a:rPr><a:t>이동</a:t></a:r></a:p>
        <a:p><a:pPr lvl="0"><a:buAutoNum type="arabicPeriod" startAt="1"/></a:pPr><a:r><a:t>둘째</a:t></a:r></a:p>
      </p:txBody>
    </p:sp></p:spTree></p:cSld></p:sld>"#;
    let zip = build_stored_zip(&[
        (
            "ppt/presentation.xml",
            br#"<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>"#,
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            br#"<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>"#,
        ),
        ("ppt/slides/slide1.xml", slide1.as_bytes()),
        (
            "ppt/slides/_rels/slide1.xml.rels",
            br#"<Relationships>
              <Relationship Id="rIdExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>
              <Relationship Id="rIdJump" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide2.xml"/>
            </Relationships>"#,
        ),
        (
            "ppt/slides/slide2.xml",
            br#"<p:sld xmlns:p="p"><p:cSld><p:spTree/></p:cSld></p:sld>"#,
        ),
    ]);
    let pres = parse_pptx_archive(&zip, "rich.pptx", &PptxParseOptions::default()).expect("parse");
    let tb = &pres.slides[0].text_boxes[0];
    assert_eq!(tb.num_col, Some(2));
    assert_eq!(tb.anchor.as_deref(), Some("ctr"));
    assert_eq!(tb.vert.as_deref(), Some("vert"));
    assert_eq!(
        tb.body_text.as_ref().and_then(|b| b.warp_preset.as_deref()),
        Some("textArchUp")
    );
    let p0 = &tb.paragraphs[0];
    assert_eq!(p0.rtl, Some(true));
    assert_eq!(p0.align, "center");
    assert_eq!(p0.space_before, Some(6.0));
    assert_eq!(p0.line_spacing_pct, Some(1.2));
    let runs = p0.runs.as_ref().expect("runs");
    assert_eq!(runs[0].east_asia_font.as_deref(), Some("Malgun Gothic"));
    assert_eq!(runs[0].italic, Some(true));
    assert_eq!(runs[0].strike, Some(true));
    assert_eq!(runs[1].hyperlink.as_deref(), Some("https://example.com"));
    assert_eq!(tb.paragraphs[1].list_marker.as_deref(), Some("•"));
    assert_eq!(tb.paragraphs[1].bullet_color.as_deref(), Some("#dc2626"));
    assert_eq!(tb.paragraphs[2].list_marker.as_deref(), Some("1."));
    assert_eq!(
        tb.paragraphs[2].runs.as_ref().expect("r")[0].dest_slide_index,
        Some(1)
    );
    assert_eq!(tb.paragraphs[3].list_marker.as_deref(), Some("2."));
}
