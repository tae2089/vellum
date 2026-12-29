//! Integration tests for Rust PPTX tables and table styles (#3885).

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
fn parses_table_merges_borders_fills_vertical_text_and_style_palette() {
    let slide = br#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:graphicFrame>
      <p:xfrm><a:off x="457200" y="381000"/><a:ext cx="4572000" cy="1524000"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>
        <a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{ABC}</a:tableStyleId></a:tblPr>
        <a:tblGrid><a:gridCol w="1524000"/><a:gridCol w="1524000"/><a:gridCol w="1524000"/></a:tblGrid>
        <a:tr h="508000">
          <a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>H1</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="DBEAFE"/></a:solidFill><a:lnB w="12700"><a:solidFill><a:srgbClr val="1E3A8A"/></a:solidFill></a:lnB></a:tcPr></a:tc>
          <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
          <a:tc rowSpan="2"><a:txBody><a:p><a:r><a:t>V</a:t></a:r></a:p></a:txBody><a:tcPr vert="vert270"/></a:tc>
        </a:tr>
        <a:tr h="508000">
          <a:tc><a:txBody><a:p><a:r><a:t>A2</a:t></a:r></a:p></a:txBody></a:tc>
          <a:tc><a:txBody><a:p><a:r><a:t>B2</a:t></a:r></a:p></a:txBody></a:tc>
          <a:tc vMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
        </a:tr>
      </a:tbl></a:graphicData></a:graphic>
    </p:graphicFrame></p:spTree></p:cSld></p:sld>"#;
    let styles = br#"<a:tblStyleLst xmlns:a="a"><a:tblStyle styleId="{ABC}"><a:firstRow><a:tcStyle><a:fill><a:solidFill><a:srgbClr val="2563EB"/></a:solidFill></a:fill></a:tcStyle></a:firstRow></a:tblStyle></a:tblStyleLst>"#;
    let zip = build_stored_zip(&[
        (
            "ppt/presentation.xml",
            br#"<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#,
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            br#"<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>"#,
        ),
        ("ppt/tableStyles.xml", styles),
        ("ppt/slides/slide1.xml", slide),
    ]);
    let pres = parse_pptx_archive(&zip, "t.pptx", &PptxParseOptions::default()).expect("parse");
    let tbl = &pres.slides[0].tables[0];
    assert_eq!(tbl.col_widths.as_deref(), Some(&[120.0, 120.0, 120.0][..]));
    assert_eq!(tbl.row_heights.as_deref(), Some(&[40.0, 40.0][..]));
    assert_eq!(tbl.first_row, Some(true));
    assert_eq!(tbl.band_row, Some(true));
    assert_eq!(tbl.custom_style, Some(true));
    assert_eq!(tbl.cells[0][2].fill_color.as_deref(), Some("#2563eb"));
    assert_ne!(tbl.cells[1][0].fill_color.as_deref(), Some("#2563eb"));
    assert_eq!(tbl.cells[0][0].col_span, Some(2));
    assert_eq!(tbl.cells[0][0].fill_color.as_deref(), Some("#dbeafe"));
    assert_eq!(tbl.cells[0][0].border_color.as_deref(), Some("#1e3a8a"));
    assert_eq!(tbl.cells[0][1].h_merge, Some(true));
    assert_eq!(tbl.cells[0][2].row_span, Some(2));
    assert_eq!(tbl.cells[0][2].vert.as_deref(), Some("vert270"));
    assert_eq!(tbl.cells[1][2].v_merge, Some(true));
}
