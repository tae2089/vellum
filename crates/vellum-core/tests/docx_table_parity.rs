//! Parity of DOCX tables with the TypeScript parser (#3939).

use vellum_core::docx::parse_docx_archive;
use vellum_core::docx::types::{DocxBlock, DocxDocumentModel, DocxParseOptions};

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

fn parse(body: &str, styles: &str) -> DocxDocumentModel {
    let document = format!(r#"<w:document xmlns:w="w"><w:body>{body}</w:body></w:document>"#);
    let styles = format!(r#"<w:styles xmlns:w="w">{styles}</w:styles>"#);
    parse_docx_archive(
        &build_stored_zip(&[
            ("word/document.xml", document.as_bytes()),
            ("word/styles.xml", styles.as_bytes()),
        ]),
        "a.docx",
        &DocxParseOptions::default(),
    )
    .expect("parses")
}

fn first_table(doc: &DocxDocumentModel) -> serde_json::Value {
    let table = doc
        .blocks
        .iter()
        .find(|b| matches!(b, DocxBlock::Table(_)))
        .expect("table");
    serde_json::to_value(table).expect("json")
}

#[test]
fn reads_cell_widths_row_rules_and_floating_placement() {
    let body = r#"<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="2500"/><w:tblpPr w:tblpXSpec="center" w:leftFromText="200"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="400"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr><w:p/></w:tc><w:tc><w:tcPr><w:tcW w:w="50%"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>"#;
    let table = first_table(&parse(body, ""));
    assert_eq!(table["widthRatio"], 0.5);
    assert_eq!(table["colWidths"], serde_json::json!([100.0, 120.0]));
    assert_eq!(table["rowHeights"][0]["rule"], "atLeast");
    assert_eq!(table["floating"]["xSpec"], "center");
    assert_eq!(table["floating"]["leftFromTextPt"], 10.0);
    assert_eq!(table["rows"][0][0]["widthPt"], 150.0);
    assert_eq!(table["rows"][0][0]["vAlign"], "center");
    assert_eq!(table["rows"][0][1]["widthShare"], 0.5);
}

#[test]
fn layers_conditional_regions_of_a_based_on_table_style() {
    let styles = r#"<w:style w:type="table" w:styleId="Base"><w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:fill="00FF00"/></w:tcPr></w:tblStylePr></w:style><w:style w:type="table" w:styleId="T"><w:basedOn w:val="Base"/><w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:fill="FF0000"/></w:tcPr></w:tblStylePr><w:tblStylePr w:type="nwCell"><w:tcPr><w:shd w:fill="0000FF"/></w:tcPr></w:tblStylePr></w:style>"#;
    let cell = "<w:tc><w:p/></w:tc>";
    let body = format!(
        r#"<w:tbl><w:tblPr><w:tblStyle w:val="T"/><w:tblLook w:firstRow="1" w:firstColumn="1"/></w:tblPr><w:tr>{cell}{cell}</w:tr><w:tr>{cell}{cell}</w:tr></w:tbl>"#
    );
    let table = first_table(&parse(&body, styles));
    assert_eq!(table["firstRow"], true);
    assert_eq!(table["rows"][0][0]["shading"], "#0000ff");
    assert_eq!(table["rows"][0][1]["shading"], "#ff0000");
    assert_eq!(table["rows"][1][1]["shading"], "#00ff00");
}

#[test]
fn merges_cells_and_ignores_tracked_properties() {
    let body = r#"<w:tbl><w:tr><w:tc><w:tcPr><w:hMerge w:val="restart"/></w:tcPr><w:p/></w:tc><w:tc><w:tcPr><w:hMerge/></w:tcPr><w:p/></w:tc><w:tc><w:tcPr><w:tcPrChange><w:tcPr><w:gridSpan w:val="3"/><w:vMerge/></w:tcPr></w:tcPrChange></w:tcPr><w:p/></w:tc></w:tr><w:tr><w:trPr><w:del/></w:trPr><w:tc><w:p/></w:tc></w:tr></w:tbl>"#;
    let table = first_table(&parse(body, ""));
    assert_eq!(table["rows"].as_array().map(Vec::len), Some(1));
    assert_eq!(table["rows"][0][0]["colSpan"], 2);
    assert_eq!(table["rows"][0][1]["colSpan"], 1);
    assert!(table["rows"][0][1].get("vMerge").is_none());
}
