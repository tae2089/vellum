//! PPTX table parity regressions (#3930).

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
fn resolves_table_regions_and_keeps_line_colors_out_of_cell_fills() {
    let slide = br#"<p:sld><p:cSld><p:spTree><p:graphicFrame>
      <p:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="1270000"/></p:xfrm>
      <a:graphic><a:graphicData><a:tbl>
        <a:tblPr firstRow="1" firstCol="1"><a:tableStyleId>{TEST}</a:tableStyleId></a:tblPr>
        <a:tr><a:tc><a:tcPr><a:lnL w="25400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:prstDash val="solid"/></a:lnL><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></a:tcPr></a:tc><a:tc/></a:tr>
        <a:tr><a:tc><a:tcPr><a:noFill/></a:tcPr></a:tc><a:tc/></a:tr>
      </a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>"#;
    let styles = br#"<a:tblStyleLst><a:tblStyle styleId="{TEST}">
      <a:tblBg><a:fill><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:fill></a:tblBg>
      <a:wholeTbl><a:tcStyle><a:fill><a:solidFill><a:srgbClr val="999999"/></a:solidFill></a:fill></a:tcStyle></a:wholeTbl>
      <a:firstRow><a:tcTxStyle b="on"><a:srgbClr val="448822"/></a:tcTxStyle></a:firstRow>
      <a:nwCell><a:tcTxStyle b="off"><a:srgbClr val="DDEEFF"/></a:tcTxStyle></a:nwCell>
    </a:tblStyle></a:tblStyleLst>"#;
    let zip = build_stored_zip(&[
        ("ppt/presentation.xml", b"<p:presentation/>"),
        ("ppt/slides/slide1.xml", slide),
        ("ppt/tableStyles.xml", styles),
    ]);
    let parsed =
        parse_pptx_archive(&zip, "test.pptx", &PptxParseOptions::default()).expect("parse");
    let table = &parsed.slides[0].tables[0];
    let cell = &table.cells[0][0];
    assert_eq!(table.background_color.as_deref(), Some("#112233"));
    assert_eq!(table.custom_style, Some(true));
    assert_eq!(cell.fill_color.as_deref(), Some("#0000ff"));
    assert_eq!(cell.border_color.as_deref(), Some("#ff0000"));
    assert_eq!(cell.style_bold, Some(false));
    assert_eq!(cell.style_text_color.as_deref(), Some("#ddeeff"));
    assert_eq!(table.cells[0][1].style_bold, Some(true));
    assert_eq!(table.cells[1][0].fill_color, None);
    assert_eq!(table.cells[1][0].no_fill, Some(true));
    assert_eq!(table.cells[1][1].fill_color.as_deref(), Some("#999999"));
}

#[test]
fn distinguishes_builtin_fallback_palette_and_resolves_table_run_defaults() {
    let slide = br#"<p:sld><p:cSld><p:spTree><p:graphicFrame>
      <p:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="1270000"/></p:xfrm>
      <a:graphic><a:graphicData><a:tbl>
        <a:tblPr firstRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr>
        <a:tr><a:tc><a:txBody><a:p><a:pPr algn="r"><a:defRPr sz="2000" b="1"/></a:pPr><a:r><a:t>Styled</a:t></a:r><a:r><a:rPr b="0"/><a:t> override</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
      </a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld>"#;
    for (theme, expected) in [
        (b"<a:theme/>".as_slice(), "#eff6ff"),
        (br#"<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="2563EB"/></a:accent1></a:clrScheme></a:themeElements></a:theme>"#.as_slice(), "#d3e0fb"),
    ] {
        let zip = build_stored_zip(&[("ppt/presentation.xml", b"<p:presentation/>"), ("ppt/slides/slide1.xml", slide), ("ppt/theme/theme1.xml", theme)]);
        let parsed = parse_pptx_archive(&zip, "test.pptx", &PptxParseOptions::default()).expect("parse");
        let table = &parsed.slides[0].tables[0];
        assert_eq!(table.table_style_palette.as_ref().and_then(|p| p.default_fill.as_deref()), Some(expected));
        let cell = &table.cells[0][0];
        let paragraph = &cell.paragraphs[0];
        let runs = paragraph.runs.as_ref().expect("styled runs");
        assert_eq!(paragraph.align, "right");
        assert!((runs[0].font_size - 20.0).abs() < f64::EPSILON);
        assert!(runs[0].bold);
        assert!(!runs[1].bold);
        assert!(cell.run_overrides[0][1].has_font_size);
    }
}
