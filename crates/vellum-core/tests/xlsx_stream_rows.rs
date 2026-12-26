use vellum_core::xlsx_stream::parse_xlsx_sheet_xml;

#[test]
fn tracks_hidden_rows_and_custom_row_heights() {
    let xml = r#"<worksheet><sheetData>
      <row r="1" ht="30"><c r="A1"><v>10</v></c></row>
      <row r="2" hidden="1"><c r="A2"><v>99</v></c></row>
      <row r="3" hidden="true"><c r="A3"><v>88</v></c></row>
      <row r="4" ht="10"><c r="A4"><v>20</v></c></row>
    </sheetData></worksheet>"#;

    let sheet = parse_xlsx_sheet_xml(xml, &[], 1000).expect("xlsx sheet");
    assert_eq!(sheet.cells.len(), 2);
    assert_eq!(sheet.cells[0].cell_ref, "A1");
    assert_eq!(sheet.cells[1].cell_ref, "A4");
    assert_eq!(sheet.hidden_rows, vec![1, 2]);
    assert_eq!(sheet.row_heights, vec![(0, 40), (3, 16)]);

    let json = serde_json::to_string(&sheet).expect("json");
    assert!(json.contains("\"hiddenRows\":[1,2]"));
    assert!(json.contains("\"rowHeights\":[[0,40],[3,16]]"));
}

#[test]
fn preserves_self_closing_empty_shared_strings_and_styled_cells() {
    let ss_xml = "<sst><si><t>홍길동</t></si><si/><si><t>승인</t></si><si><t>반려</t></si></sst>";
    let ss = vellum_core::xlsx_stream::parse_xlsx_shared_strings_xml(ss_xml).expect("parse ss");
    assert_eq!(ss, vec!["홍길동", "", "승인", "반려"]);

    let sheet_xml = r#"<worksheet><sheetData>
      <row r="3"><c r="A3"><v>101</v></c><c r="B3" s="1"/><c r="C3"><v>102</v></c></row>
      <row r="4"><c r="A4"><v>201</v></c><c r="B4" s="1"></c><c r="C4"><v>202</v></c></row>
    </sheetData></worksheet>"#;
    let sheet = parse_xlsx_sheet_xml(sheet_xml, &ss, 1000).expect("sheet");
    let b3 = sheet
        .cells
        .iter()
        .find(|c| c.cell_ref == "B3")
        .expect("B3 preserved");
    let b4 = sheet
        .cells
        .iter()
        .find(|c| c.cell_ref == "B4")
        .expect("B4 preserved");
    assert_eq!(b3.style_index, Some(1));
    assert_eq!(b4.style_index, Some(1));
    assert_eq!(b3.value, "");
    assert_eq!(b4.value, "");
}
