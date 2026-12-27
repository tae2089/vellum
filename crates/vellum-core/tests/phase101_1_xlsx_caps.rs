use std::fmt::Write;

use vellum_core::{
    XLSX_MAX_MERGE_SPAN_CELLS, XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET, parse_xlsx_sheet_xml,
};

#[test]
fn deduplicates_overlapping_merges_and_caps_total_merged_cells() {
    assert_eq!(XLSX_MAX_MERGE_SPAN_CELLS, 50_000);
    assert_eq!(XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET, 200_000);

    let xml = r#"<worksheet><sheetData>
      <row r="1"><c r="A1"><v>1</v></c></row>
    </sheetData><mergeCells>
      <mergeCell ref="A1:AX1000"/>
      <mergeCell ref="A1:AX1000"/>
      <mergeCell ref="K501:BI1201"/>
      <mergeCell ref="A1001:AX2000"/>
      <mergeCell ref="A2001:AX3000"/>
      <mergeCell ref="A3001:AX4000"/>
      <mergeCell ref="A4001:AX5000"/>
    </mergeCells></worksheet>"#;

    let sheet = parse_xlsx_sheet_xml(xml, &[], 100).expect("sheet");
    assert_eq!(sheet.merges.len(), 4);
    assert_eq!(sheet.total_merged_cells, 200_000);
    assert_eq!(sheet.overlapping_merge_count, 2);
    assert_eq!(sheet.omitted_merge_count, 1);
    // Omitted merge A4001:AX5000 must not expand sheet row bounds
    assert_eq!(sheet.rows, 4_000);
}

#[test]
fn allows_single_full_column_merge_for_issue_298_parity() {
    let xml = r#"<worksheet><sheetData>
      <row r="1"><c r="A1"><v>42</v></c></row>
    </sheetData><mergeCells><mergeCell ref="A1:A1048576"/></mergeCells></worksheet>"#;
    let sheet = parse_xlsx_sheet_xml(xml, &[], 100).expect("full-col");
    assert_eq!(sheet.merges.len(), 1);
    assert_eq!(sheet.total_merged_cells, XLSX_MAX_MERGE_SPAN_CELLS);
    assert_eq!(sheet.omitted_merge_count, 0);
}

#[test]
fn counts_hidden_column_cells_against_cell_cap() {
    let mut xml =
        String::from(r#"<worksheet><cols><col min="1" max="1" hidden="1"/></cols><sheetData>"#);
    for r in 1..=6 {
        let _ = write!(
            xml,
            r#"<row r="{r}"><c r="A{r}"><v>{r}</v></c><c r="B{r}"><v>{r}</v></c></row>"#
        );
    }
    xml.push_str("</sheetData></worksheet>");

    // With max_cells = 5, hidden-col cells consume cap identically to visible cells
    let sheet = parse_xlsx_sheet_xml(&xml, &[], 5).expect("capped hidden cols");
    assert!(sheet.truncated_cells);
    assert_eq!(sheet.cells.len(), 5);
    assert_eq!(sheet.omitted_cell_count, 7);
}
