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
