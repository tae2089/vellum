//! Integration tests for Rust PPTX slide structure, theme, master/layout, and shapes (#3883).

use std::fmt::Write as _;

use vellum_core::pptx::parse_pptx_archive;
use vellum_core::pptx::types::{PptxParseOptions, PptxSlideElement};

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

fn minimal_deck(extra: &[(&str, &[u8])]) -> Vec<u8> {
    let mut entries: Vec<(&str, &[u8])> = vec![
        (
            "ppt/presentation.xml",
            br#"<p:presentation xmlns:p="p" xmlns:r="r"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>"#,
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            br#"<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>"#,
        ),
        (
            "ppt/theme/theme1.xml",
            br#"<a:theme xmlns:a="a"><a:themeElements><a:clrScheme><a:dk1><a:srgbClr val="111827"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="DC2626"/></a:accent2></a:clrScheme></a:themeElements></a:theme>"#,
        ),
        (
            "ppt/slideMasters/slideMaster1.xml",
            br#"<p:sldMaster xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="M"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="254000" y="254000"/><a:ext cx="1270000" cy="381000"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr><p:txBody><a:p><a:r><a:rPr sz="1200" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>MASTER</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200" b="1"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle></p:txStyles></p:sldMaster>"#,
        ),
        (
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
            br#"<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>"#,
        ),
        (
            "ppt/slideLayouts/slideLayout1.xml",
            br#"<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="T"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="381000"/><a:ext cx="6858000" cy="914400"/></a:xfrm></p:spPr></p:sp></p:spTree></p:cSld></p:sldLayout>"#,
        ),
        (
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            br#"<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#,
        ),
        (
            "ppt/slides/slide1.xml",
            br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
              <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:p><a:r><a:t>Hello</a:t></a:r></a:p></p:txBody></p:sp>
              <p:grpSp><p:grpSpPr><a:xfrm><a:off x="254000" y="1270000"/><a:ext cx="2540000" cy="762000"/><a:chOff x="0" y="0"/><a:chExt cx="1270000" cy="381000"/></a:xfrm></p:grpSpPr>
                <p:sp><p:nvSpPr><p:cNvPr id="3" name="Child"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="127000" y="0"/><a:ext cx="635000" cy="381000"/></a:xfrm><a:prstGeom prst="rightArrow"/><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></p:spPr></p:sp>
              </p:grpSp>
              <p:cxnSp><p:nvCxnSpPr><p:cNvPr id="4" name="Line"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm><a:off x="127000" y="2540000"/><a:ext cx="1270000" cy="0"/></a:xfrm><a:prstGeom prst="line"/><a:ln w="19050"><a:solidFill><a:srgbClr val="334155"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></p:spPr></p:cxnSp>
            </p:spTree></p:cSld></p:sld>"#,
        ),
        (
            "ppt/slides/_rels/slide1.xml.rels",
            br#"<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#,
        ),
        (
            "ppt/slides/slide2.xml",
            br#"<p:sld xmlns:p="p" show="0"><p:cSld><p:spTree/></p:cSld></p:sld>"#,
        ),
    ];
    entries.extend_from_slice(extra);
    build_stored_zip(&entries)
}

#[test]
fn parses_master_layout_theme_group_connector_and_hidden_slide() {
    let zip = minimal_deck(&[]);
    let pres =
        parse_pptx_archive(&zip, "deck.pptx", &PptxParseOptions::default()).expect("parse pptx");
    assert_eq!(pres.parser_path, "wasm");
    assert!((pres.slide_width_pt - 720.0).abs() < 1e-6);
    assert!((pres.slide_height_pt - 405.0).abs() < 1e-6);
    assert_eq!(pres.slides.len(), 1);
    assert_eq!(
        pres.warnings.as_deref(),
        Some(&["Skipped 1 hidden slide(s).".to_string()][..])
    );

    let slide = &pres.slides[0];
    assert_eq!(slide.title, "Hello");
    assert_eq!(slide.text_boxes.len(), 3);
    assert_eq!(slide.text_boxes[0].fill_color.as_deref(), Some("#2563eb"));
    assert_eq!(slide.text_boxes[1].is_title, Some(true));
    assert!((slide.text_boxes[1].x - 36.0).abs() < 1e-6);
    assert_eq!(slide.text_boxes[1].paragraphs[0].font_size, 32.0);
    assert!(slide.text_boxes[1].paragraphs[0].bold);
    assert_eq!(slide.text_boxes[1].paragraphs[0].color, "#111827");

    // Group scale is 2x in X and Y, child offset (10, 0) -> (20 + 20, 100) = (40, 100), w=100, h=60
    let grouped = &slide.text_boxes[2];
    assert!((grouped.x - 40.0).abs() < 1e-6);
    assert!((grouped.y - 100.0).abs() < 1e-6);
    assert!((grouped.width - 100.0).abs() < 1e-6);
    assert!((grouped.height - 60.0).abs() < 1e-6);
    assert_eq!(grouped.fill_color.as_deref(), Some("#dc2626"));

    let connectors = slide.connectors.as_ref().expect("connectors");
    assert_eq!(connectors.len(), 1);
    assert_eq!(connectors[0].tail_end.as_deref(), Some("triangle"));
    let elements = slide.elements.as_ref().expect("elements");
    assert!(matches!(
        elements.last(),
        Some(PptxSlideElement::Connector(_))
    ));
}

#[test]
fn enforces_slide_and_shape_caps() {
    let zip = minimal_deck(&[]);
    let err = parse_pptx_archive(
        &zip,
        "deck.pptx",
        &PptxParseOptions {
            max_shapes: Some(2),
            ..Default::default()
        },
    )
    .expect_err("should exceed shape cap");
    assert_eq!(err.code, "DOCUMENT_OPEN_FAILED");

    let mut ids = String::new();
    let mut rels = String::new();
    let mut slides: Vec<(String, Vec<u8>)> = Vec::new();
    for i in 1..=513 {
        let _ = write!(ids, r#"<p:sldId id="{}" r:id="rId{i}"/>"#, 255 + i);
        let _ = write!(
            rels,
            r#"<Relationship Id="rId{i}" Target="slides/slide{i}.xml"/>"#
        );
        slides.push((
            format!("ppt/slides/slide{i}.xml"),
            b"<p:sld xmlns:p=\"p\"><p:cSld><p:spTree/></p:cSld></p:sld>".to_vec(),
        ));
    }
    let pres_xml = format!(
        r#"<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>{ids}</p:sldIdLst></p:presentation>"#
    );
    let rels_xml = format!(r"<Relationships>{rels}</Relationships>");
    let mut entries: Vec<(&str, &[u8])> = vec![
        ("ppt/presentation.xml", pres_xml.as_bytes()),
        ("ppt/_rels/presentation.xml.rels", rels_xml.as_bytes()),
    ];
    for (name, bytes) in &slides {
        entries.push((name.as_str(), bytes.as_slice()));
    }
    let big_zip = build_stored_zip(&entries);
    let err2 = parse_pptx_archive(&big_zip, "big.pptx", &PptxParseOptions::default())
        .expect_err("should exceed slide cap");
    assert_eq!(err2.code, "DOCUMENT_OPEN_FAILED");
}
