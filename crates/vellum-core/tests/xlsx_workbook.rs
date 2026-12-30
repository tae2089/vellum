//! Integration tests for full Rust XLSX workbook parser (#3872).

use std::collections::HashMap;
use std::fmt::Write as _;

use vellum_core::xlsx::colors::default_indexed_colors;
use vellum_core::xlsx::numfmt::{format_xlsx_number, format_xlsx_text, round_decimal_half_up};
use vellum_core::xlsx::parse_xlsx_workbook;
use vellum_core::xlsx::types::XlsxParseOptions;

fn build_stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in entries {
        let offset = u32::try_from(out.len()).expect("zip offset");
        let name_bytes = name.as_bytes();
        let name_len = u16::try_from(name_bytes.len()).expect("name len");
        let data_len = u32::try_from(data.len()).expect("data len");

        // Local file header
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // stored
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // crc
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        // Central directory header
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

    // End of central directory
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
fn parses_cells_styles_rich_text_and_merges() {
    let workbook = br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <sheets>
        <sheet name="Main" sheetId="1" r:id="rId1"/>
        <sheet name="Secret" sheetId="2" state="hidden" r:id="rId2"/>
      </sheets>
    </workbook>"#;
    let rels =
        br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
    </Relationships>"#;
    let styles = br##"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00;[Red](#,##0.00)"/></numFmts>
      <fonts count="2">
        <font><sz val="11"/><name val="Calibri"/></font>
        <font><b/><i/><sz val="14"/><color rgb="FF112233"/><name val="Arial"/></font>
      </fonts>
      <fills count="3">
        <fill><patternFill patternType="none"/></fill>
        <fill><patternFill patternType="gray125"/></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill>
      </fills>
      <borders count="2">
        <border/>
        <border><bottom style="thin"><color rgb="FF000000"/></bottom></border>
      </borders>
      <cellXfs count="3">
        <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
        <xf numFmtId="164" fontId="1" fillId="2" borderId="1"><alignment horizontal="center" wrapText="1"/></xf>
        <xf numFmtId="14" fontId="0" fillId="0" borderId="0"/>
      </cellXfs>
    </styleSheet>"##;
    let shared = br#"<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>Hello_x000A_World</t></si>
      <si><r><rPr><b/></rPr><t>Bold</t></r><r><t> Plain</t></r></si>
    </sst>"#;
    let sheet1 = br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetViews><sheetView showGridLines="0"/></sheetViews>
      <cols>
        <col min="1" max="1" width="20"/>
        <col min="3" max="3" hidden="1"/>
      </cols>
      <sheetData>
        <row r="1" ht="30" customHeight="1">
          <c r="A1" t="s" s="1"><v>1</v></c>
          <c r="B1" s="1"><v>-1234.565</v></c>
          <c r="C1"><v>99</v></c>
        </row>
        <row r="2" hidden="1"><c r="A2"><v>42</v></c></row>
        <row r="3">
          <c r="A3" s="2"><f>DATE(2024,1,15)</f><v>45306</v></c>
          <c r="B3" t="s"><v>0</v></c>
        </row>
      </sheetData>
      <mergeCells count="1"><mergeCell ref="A1:A1"/></mergeCells>
    </worksheet>"#;

    let zip = build_stored_zip(&[
        ("xl/workbook.xml", workbook),
        ("xl/_rels/workbook.xml.rels", rels),
        ("xl/styles.xml", styles),
        ("xl/sharedStrings.xml", shared),
        ("xl/worksheets/sheet1.xml", sheet1),
    ]);

    let parsed = parse_xlsx_workbook(&zip, "report.xlsx", &XlsxParseOptions::default())
        .expect("workbook should parse");
    assert_eq!(parsed.title, "report");
    assert_eq!(parsed.sheets.len(), 1);
    assert_eq!(parsed.hidden_summary.hidden_sheets, vec!["Secret"]);
    assert_eq!(parsed.hidden_summary.hidden_row_count, 1);
    assert_eq!(parsed.hidden_summary.hidden_col_count, 1);

    let sh = &parsed.sheets[0];
    assert_eq!(sh.show_grid_lines, Some(false));
    let a1 = sh.cells.get("0:0").expect("A1");
    assert_eq!(a1.value, "Bold Plain");
    assert_eq!(a1.bold, Some(true));
    assert_eq!(a1.fill.as_deref(), Some("#ffff00"));
    assert_eq!(a1.no_row_fit, Some(true));
    assert_eq!(a1.runs.as_ref().map(Vec::len), Some(2));

    let b1 = sh.cells.get("0:1").expect("B1");
    assert_eq!(b1.value, "(1,234.57)");
    assert_eq!(b1.color.as_deref(), Some("#ff0000"));

    let a3 = sh.cells.get("2:0").expect("A3");
    assert_eq!(a3.value, "2024-01-15");
    assert_eq!(a3.formula.as_deref(), Some("DATE(2024,1,15)"));

    let b3 = sh.cells.get("2:1").expect("B3");
    assert_eq!(b3.value, "Hello\nWorld");

    assert!(
        sh.hidden_cells
            .as_ref()
            .is_some_and(|m| m.contains_key("0:2"))
    );
}

#[test]
fn handles_numfmt_half_up_and_1904_dates() {
    assert_eq!(
        round_decimal_half_up(2.345, 2),
        ("2".to_string(), "35".to_string())
    );
    let idx = default_indexed_colors();
    let custom = HashMap::from([(165u32, r#"@"님""#.to_string())]);
    assert_eq!(
        format_xlsx_text("홍길동", Some(165), &custom, &idx).text,
        "홍길동님"
    );

    let d1900 = format_xlsx_number("45306", Some(14), &custom, false, &idx);
    assert_eq!(d1900.text, "2024-01-15");
    let d1904 = format_xlsx_number("43844", Some(14), &custom, true, &idx);
    assert_eq!(d1904.text, "2024-01-15");
}

#[test]
fn number_format_separates_only_unconsumed_semicolons() {
    let render = |value, code: &str| {
        format_xlsx_number(
            value,
            Some(164),
            &HashMap::from([(164, code.to_string())]),
            false,
            &[],
        )
    };
    let escaped = r#"0\;" kg";[Red](0)"#;
    assert_eq!(render("2", escaped).text, "2; kg");
    let negative = render("-2", escaped);
    assert_eq!(negative.text, "(2)");
    assert_eq!(negative.color.as_deref(), Some("#ff0000"));

    for (code, positive) in [
        (r"0\\;(0)", "2\\"),
        (r#"0\";(0)"#, "2\""),
        (r#"0";";(0)"#, "2;"),
        ("0_;;(0)", "2"),
    ] {
        assert_eq!(render("2", code).text, positive, "{code}");
        assert_eq!(render("-2", code).text, "(2)", "{code}");
    }
    let fill = render("2", "0*;;(0)");
    assert_eq!(fill.text, "2");
    assert_eq!(fill.fill.map(|v| (v.at, v.ch)), Some((1, ";".into())));
    assert_eq!(render("-2", "0*;;(0)").text, "(2)");

    for code in [r#"0\;;(0);"none";"Name: "@"#, r#"0;(0);"none";"Name: "@"#] {
        assert_eq!(render("-2", code).text, "(2)");
        assert_eq!(render("0", code).text, "none");
        let formats = HashMap::from([(164, code.to_string())]);
        assert_eq!(
            format_xlsx_text("Ada", Some(164), &formats, &[]).text,
            "Name: Ada"
        );
    }
}

#[test]
fn elapsed_date_formats_ignore_quoted_and_escaped_brackets() {
    for (value, code, shown) in [
        ("45100", r#"yyyy-mm-dd "[h]""#, "2023-06-23 [h]"),
        ("2", r#"0 "[h]""#, "2 [h]"),
        ("2", r"0 \[\h\]", "2 [h]"),
        ("1.5", "[h]:mm:ss", "36:00:00"),
        ("1.5", "[M]", "2160"),
        ("1.5", "[ss]", "129600"),
        ("1.5", r#"[h] "[m]""#, "36 [m]"),
    ] {
        let custom = HashMap::from([(164, code.to_string())]);
        let actual = format_xlsx_number(value, Some(164), &custom, false, &[]);
        assert_eq!(actual.text, shown, "{value} with {code}");
    }
}

#[test]
fn dbnum1_localizes_only_generated_numbers() {
    for (value, code, shown) in [
        ("2", r#"0 "[DBNum1]""#, "2 [DBNum1]"),
        ("2", r"0 \[DBNum\1\]", "2 [DBNum1]"),
        ("2", r#"[DBNum1]0 "100""#, "二 100"),
        (
            "2",
            r#"[dbnum1]"A1:"General "G/標準 100""#,
            "A1:二 G/標準 100",
        ),
        ("123", r#"[DBNum1]0"-42-"00"#, "一-42-二十三"),
        ("1.5", r#"[DBNum1]# ?/?" 100""#, "一 一/二 100"),
        (
            "45100",
            r#"[DBNum1][$-411]yyyy"年"m"月"d"日 100""#,
            "二千二十三年六月二十三日 100",
        ),
        ("1.5", r#"[DBNum1][h]:mm:ss" 100""#, "三十六:〇:〇 100"),
    ] {
        let custom = HashMap::from([(164, code.to_string())]);
        assert_eq!(
            format_xlsx_number(value, Some(164), &custom, false, &[]).text,
            shown,
            "{value} with {code}",
        );
    }
}

#[test]
fn date_formats_read_mixed_case_meridiem_tokens() {
    for (value, code, shown) in [
        ("0", "h:mm Am/Pm", "12:00 AM"),
        ("0.5", "h:mm aM/PM", "12:00 PM"),
        ("0.75", "h:mm Am/Pm", "6:00 PM"),
        ("0.75", "h:mm AM/pm", "6:00 PM"),
        ("0.75", "h:mm am/pm", "6:00 pm"),
        ("0.75", "h:mm a/P", "6:00 P"),
        ("0.75", "h:mm a/p", "6:00 p"),
        ("0.75", "[$-412]h:mm Am/Pm", "6:00 오후"),
        ("0.75", r#"h:mm "Am/Pm""#, "18:00 Am/Pm"),
    ] {
        let custom = HashMap::from([(164, code.to_string())]);
        assert_eq!(
            format_xlsx_number(value, Some(164), &custom, false, &[]).text,
            shown,
            "{value} with {code}",
        );
    }
}

#[test]
fn date_formats_stop_at_the_last_calendar_day() {
    for (date1904, next_day) in [(false, 2_958_466.0), (true, 2_957_004.0)] {
        let show = |serial: f64, code: &str| {
            let formats = HashMap::from([(164, code.to_string())]);
            format_xlsx_number(&serial.to_string(), Some(164), &formats, date1904, &[]).text
        };
        assert_eq!(show(next_day - 1.0, "yyyy-mm-dd"), "9999-12-31");
        assert_eq!(
            show(next_day - 0.75 / 86_400.0, "yyyy-mm-dd hh:mm:ss"),
            "9999-12-31 23:59:59",
        );
        assert_eq!(
            show(next_day - 0.001 / 86_400.0, "yyyy-mm-dd hh:mm:ss.000"),
            "9999-12-31 23:59:59.999",
        );
        assert_eq!(
            show(next_day - 0.000_125 / 86_400.0, "yyyy-mm-dd hh:mm:ss.000"),
            "####"
        );
        assert_eq!(show(next_day - 0.000_001, "yyyy-mm-dd hh:mm:ss"), "####");
        assert_eq!(show(next_day, "yyyy-mm-dd"), "####");
        if date1904 {
            assert_eq!(show(-next_day, "yyyy-mm-dd"), "####");
            assert_eq!(show(next_day, "[h]"), "70968096");
        }
    }
}

#[test]
fn rejects_invalid_zip_and_limits() {
    let err = parse_xlsx_workbook(b"not-a-zip", "bad.xlsx", &XlsxParseOptions::default())
        .expect_err("invalid zip must fail");
    assert_eq!(err.code, "DOCUMENT_OPEN_FAILED");

    let mut sheets_xml = String::from(
        r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>"#,
    );
    for i in 1..=101 {
        let _ = write!(
            sheets_xml,
            r#"<sheet name="S{i}" sheetId="{i}" r:id="rId{i}"/>"#
        );
    }
    sheets_xml.push_str("</sheets></workbook>");
    let zip = build_stored_zip(&[("xl/workbook.xml", sheets_xml.as_bytes())]);
    let err = parse_xlsx_workbook(&zip, "many.xlsx", &XlsxParseOptions::default())
        .expect_err("too many sheets must fail");
    assert_eq!(err.code, "DOCUMENT_OPEN_FAILED");

    let oob_sheet = br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="XFE1"><v>1</v></c></row></sheetData></worksheet>"#;
    let wb = br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
    let rels = br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#;
    let oob_zip = build_stored_zip(&[
        ("xl/workbook.xml", wb),
        ("xl/_rels/workbook.xml.rels", rels),
        ("xl/worksheets/sheet1.xml", oob_sheet),
    ]);
    let err = parse_xlsx_workbook(&oob_zip, "oob.xlsx", &XlsxParseOptions::default())
        .expect_err("oob cell must fail");
    assert_eq!(err.code, "DOCUMENT_OPEN_FAILED");

    let budget_sheet = br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>1234567890</t></is></c></row></sheetData></worksheet>"#;
    let budget_zip = build_stored_zip(&[
        ("xl/workbook.xml", wb),
        ("xl/_rels/workbook.xml.rels", rels),
        ("xl/worksheets/sheet1.xml", budget_sheet),
    ]);
    let err = parse_xlsx_workbook(
        &budget_zip,
        "budget.xlsx",
        &XlsxParseOptions {
            max_total_cell_chars: Some(5),
            max_shared_strings_chars: None,
            ..Default::default()
        },
    )
    .expect_err("char budget exceeded must fail");
    assert_eq!(err.code, "DOCUMENT_OPEN_FAILED");
}

#[test]
fn combines_valid_print_rectangles_and_workbook_titles_with_one_warning() {
    let workbook = br#"<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">S!$D$8:$E$9,S!$XFE$1:$XFF$2,S!$D$12:$E$13,S!$A$0:$B$2</definedName><definedName name="_xlnm.Print_Titles">S!$1:$2,S!$A:$B</definedName></definedNames></workbook>"#;
    let rels = br#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#;
    let sheet = b"<worksheet><sheetData/></worksheet>";
    let zip = build_stored_zip(&[
        ("xl/workbook.xml", workbook),
        ("xl/_rels/workbook.xml.rels", rels),
        ("xl/worksheets/sheet1.xml", sheet),
    ]);
    let parsed = parse_xlsx_workbook(&zip, "areas.xlsx", &XlsxParseOptions::default())
        .expect("parses workbook");
    let sheet = &parsed.sheets[0];
    assert_eq!(
        sheet.print_settings.get("areas"),
        Some(&serde_json::json!([
            {"rows": [7, 8], "cols": [3, 4]},
            {"rows": [11, 12], "cols": [3, 4]}
        ]))
    );
    assert_eq!(
        sheet.print_settings.get("titleRows"),
        Some(&serde_json::json!([0, 1]))
    );
    assert_eq!(
        sheet.print_settings.get("titleCols"),
        Some(&serde_json::json!([0, 1]))
    );
    assert_eq!(
        parsed
            .warnings
            .iter()
            .flatten()
            .filter(|warning| warning.as_str() == "An invalid XLSX print area was ignored.")
            .count(),
        1
    );
    assert!(!sheet.print_settings.contains_key("cols"));
}

#[test]
fn assigns_workbook_print_title_references_to_their_sheets() {
    let rels = br#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="worksheets/sheet3.xml"/></Relationships>"#;
    let sheet = b"<worksheet><sheetData/></worksheet>";
    let parse = |names: &str| {
        let workbook = format!(
            r#"<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/><sheet name="Q1, O'Brien!" sheetId="2" r:id="rId2"/><sheet name="Unrelated" sheetId="3" r:id="rId3"/></sheets><definedNames>{names}</definedNames></workbook>"#
        );
        let zip = build_stored_zip(&[
            ("xl/workbook.xml", workbook.as_bytes()),
            ("xl/_rels/workbook.xml.rels", rels),
            ("xl/worksheets/sheet1.xml", sheet),
            ("xl/worksheets/sheet2.xml", sheet),
            ("xl/worksheets/sheet3.xml", sheet),
        ]);
        parse_xlsx_workbook(&zip, "titles.xlsx", &XlsxParseOptions::default())
            .expect("parses workbook")
            .sheets
            .into_iter()
            .map(|sheet| serde_json::json!(sheet.print_settings))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        parse(r#"<definedName name="_xlnm.Print_Titles">S!$1:$2,S!$A:$B</definedName>"#),
        vec![
            serde_json::json!({"titleRows": [0, 1], "titleCols": [0, 1]}),
            serde_json::json!({}),
            serde_json::json!({}),
        ]
    );
    assert_eq!(
        parse(
            r#"<definedName name="_xlnm.Print_Titles">S!$1:$2,'q1, O''Brien!'!$C:$D, S!$A:$B, 'q1, O''Brien!'!$3:$4</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">S!$5:$6</definedName>"#
        ),
        vec![
            serde_json::json!({"titleRows": [4, 5]}),
            serde_json::json!({"titleRows": [2, 3], "titleCols": [2, 3]}),
            serde_json::json!({}),
        ]
    );
}
