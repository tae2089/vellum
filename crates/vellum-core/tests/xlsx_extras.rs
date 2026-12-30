//! Integration tests for `#3873` XLSX conditional formatting, tables, print settings,
//! hyperlinks, and legacy comments.

use vellum_core::xlsx::parse_xlsx_workbook;
use vellum_core::xlsx::types::XlsxParseOptions;

fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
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
    let count = u16::try_from(entries.len()).expect("count");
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
fn print_area_distinguishes_missing_and_invalid_coordinates() {
    let cases = [
        ("$A$0:$B$2", None, true),
        ("$XFE$1:$XFF$2", None, true),
        ("$A$1048577", None, true),
        ("$A:$B$2", None, true),
        ("$A:$B", Some((0, 0, 1_048_575, 1)), false),
        ("$1:$2", Some((0, 0, 1, 16_383)), false),
        (
            "$XFD$1048576",
            Some((1_048_575, 16_383, 1_048_575, 16_383)),
            false,
        ),
        ("$A$1:$B$2,Report!$A$0", Some((0, 0, 1, 1)), true),
    ];
    for (reference, expected_area, invalid) in cases {
        let wb = format!(
            r#"<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Report!{reference}</definedName></definedNames></workbook>"#
        );
        let bytes = build_zip(&[
            ("xl/workbook.xml", wb.as_bytes()),
            (
                "xl/worksheets/sheet1.xml",
                b"<worksheet><sheetData/></worksheet>",
            ),
        ]);
        let wb = parse_xlsx_workbook(&bytes, "print.xlsx", &XlsxParseOptions::default())
            .expect("parse print area");
        let area = wb.sheets[0]
            .print_area
            .as_ref()
            .map(|area| (area.start_row, area.start_col, area.end_row, area.end_col));
        assert_eq!(area, expected_area, "{reference}");
        let warned = wb.warnings.as_ref().is_some_and(|warnings| {
            warnings
                .iter()
                .any(|warning| warning == "An invalid XLSX print area was ignored.")
        });
        assert_eq!(warned, invalid, "{reference}");
    }
}

#[test]
#[allow(clippy::too_many_lines)]
fn parses_cf_x14_tables_and_print_settings_ignoring_custom_views() {
    let wb_xml = r#"<?xml version="1.0"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets>
  <definedNames>
    <definedName name="_xlnm.Print_Area" localSheetId="0">Report!$A$1:$B$3</definedName>
    <definedName name="_xlnm.Print_Titles" localSheetId="0">Report!$1:$1</definedName>
  </definedNames>
</workbook>"#;
    let wb_rels = r#"<?xml version="1.0"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>"#;
    let styles_xml = r#"<?xml version="1.0"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="11"/><color rgb="FF111111"/></font></fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill>
  </fills>
  <borders count="1"><border/></borders>
  <cellXfs count="2">
    <xf fontId="0" fillId="0" borderId="0"/>
    <xf fontId="0" fillId="1" borderId="0"/>
  </cellXfs>
  <dxfs count="2">
    <dxf><fill><patternFill><bgColor rgb="FFFEE2E2"/></patternFill></fill><font><b val="0"/></font></dxf>
    <dxf><fill><patternFill><bgColor rgb="FFDBEAFE"/></patternFill></fill><font><b/></font></dxf>
  </dxfs>
  <tableStyles count="1" defaultTableStyle="CustomBlue">
    <tableStyle name="CustomBlue" count="1">
      <tableStyleElement type="headerRow" dxfId="1"/>
    </tableStyle>
  </tableStyles>
</styleSheet>"#;
    let sheet_xml = r#"<?xml version="1.0"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
           xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
           xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"
           xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">
  <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane xSplit="1" ySplit="1" topLeftCell="B2" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr" s="1"><is><t>Header</t></is></c><c r="B1" t="inlineStr"><is><t>Val</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>Item</t></is></c><c r="B2"><v>75</v></c></row>
  </sheetData>
  <conditionalFormatting sqref="B2:B3">
    <cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>50</formula></cfRule>
    <cfRule type="dataBar" priority="2">
      <dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF2563EB"/></dataBar>
      <extLst><ext><x14:id>{ABC-123}</x14:id></ext></extLst>
    </cfRule>
  </conditionalFormatting>
  <printOptions headings="1" gridLines="1"/>
  <pageMargins left="0.5" right="0.5" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
  <pageSetup paperSize="9" orientation="landscape" pageOrder="overThenDown" fitToWidth="1" fitToHeight="0"/>
  <headerFooter><oddHeader>&amp;CQuarterly Report</oddHeader></headerFooter>
  <rowBreaks count="1"><brk id="2" man="1"/></rowBreaks>
  <colBreaks count="1"><brk id="1" man="1"/></colBreaks>
  <customSheetViews>
    <customSheetView guid="{0000}">
      <pageSetup orientation="portrait"/>
      <rowBreaks count="1"><brk id="99" man="1"/></rowBreaks>
    </customSheetView>
  </customSheetViews>
  <tableParts count="1"><tablePart r:id="rIdT1"/></tableParts>
  <extLst>
    <ext>
      <x14:conditionalFormattings>
        <x14:conditionalFormatting>
          <x14:cfRule type="dataBar" id="{ABC-123}">
            <x14:dataBar gradient="0" axisPosition="midpoint">
              <x14:cfvo type="autoMin"/>
              <x14:cfvo type="autoMax"/>
              <x14:fillColor rgb="FF1D4ED8"/>
              <x14:negativeFillColor rgb="FFEF4444"/>
            </x14:dataBar>
          </x14:cfRule>
          <xm:sqref>B2:B3</xm:sqref>
        </x14:conditionalFormatting>
      </x14:conditionalFormattings>
    </ext>
  </extLst>
</worksheet>"#;
    let sheet_rels = r#"<?xml version="1.0"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdT1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/>
</Relationships>"#;
    let table_xml = r#"<?xml version="1.0"?>
<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ref="A1:B2" headerRowCount="1">
  <tableStyleInfo name="CustomBlue" showRowStripes="1"/>
</table>"#;

    let bytes = build_zip(&[
        ("xl/workbook.xml", wb_xml.as_bytes()),
        ("xl/_rels/workbook.xml.rels", wb_rels.as_bytes()),
        ("xl/styles.xml", styles_xml.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet_xml.as_bytes()),
        ("xl/worksheets/_rels/sheet1.xml.rels", sheet_rels.as_bytes()),
        ("xl/tables/table1.xml", table_xml.as_bytes()),
    ]);

    let wb =
        parse_xlsx_workbook(&bytes, "report.xlsx", &XlsxParseOptions::default()).expect("parse");
    let sh = &wb.sheets[0];

    // Custom table style applied to B1, but explicit yellow fill on A1 preserved.
    assert_eq!(sh.cells["0:0"].fill.as_deref(), Some("#ffff00"));
    assert_eq!(sh.cells["0:0"].bold, Some(true));
    assert_eq!(sh.cells["0:1"].fill.as_deref(), Some("#dbeafe"));
    assert_eq!(sh.cells["0:1"].bold, Some(true));

    // CF + x14 extended dataBar merged by GUID.
    let rules = sh.conditional_rules.as_ref().expect("cf rules");
    assert_eq!(rules.len(), 2);
    assert_eq!(rules[0].rule_type, "cellIs");
    assert_eq!(rules[0].dxf_id, Some(0));
    let bar_det = rules[1].details.as_ref().expect("dataBar details");
    assert_eq!(bar_det.colors, vec!["#1d4ed8".to_string()]);
    assert_eq!(
        bar_det
            .bar
            .as_ref()
            .and_then(|b| b.extended.as_ref())
            .and_then(|e| e.negative_color.as_deref()),
        Some("#ef4444")
    );

    // DXF differential bold=false preserved.
    let dxfs = sh.dxfs.as_ref().expect("dxfs");
    assert_eq!(dxfs[0].bold, Some(false));
    assert_eq!(sh.date1904, Some(false));

    // Print settings & customSheetViews ignored.
    assert_eq!(sh.manual_row_breaks.as_deref(), Some(&[2][..]));
    assert_eq!(sh.manual_col_breaks.as_deref(), Some(&[1][..]));
    assert_eq!(
        sh.print_settings.get("orientation"),
        Some(&serde_json::json!("landscape"))
    );
    assert_eq!(
        sh.print_settings.get("paperSize"),
        Some(&serde_json::json!("a4"))
    );
    assert_eq!(
        sh.print_settings.get("fitToPages"),
        Some(&serde_json::json!({"width": 1, "height": 0}))
    );
    assert!(sh.print_settings.contains_key("headerFooter"));
    assert_eq!(sh.frozen_pane.map(|f| (f.rows, f.columns)), Some((1, 1)));
}

#[test]
#[allow(clippy::too_many_lines)]
fn parses_hyperlinks_formula_links_comments_and_threaded_warning() {
    let wb_xml = r#"<?xml version="1.0"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Main" sheetId="1" r:id="rId1"/>
    <sheet name="Target" sheetId="2" r:id="rId2"/>
  </sheets>
  <definedNames>
    <definedName name="JumpDest">Target!$C$4</definedName>
  </definedNames>
</workbook>"#;
    let wb_rels = r#"<?xml version="1.0"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>"#;
    let sheet1 = r#"<?xml version="1.0"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
           xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>Docs</t></is></c>
      <c r="B1" t="inlineStr"><is><t>Jump</t></is></c>
      <c r="C1" t="str"><f>HYPERLINK("https://example.org/spec","Spec")</f><v>Spec</v></c>
    </row>
  </sheetData>
  <hyperlinks>
    <hyperlink ref="A1" r:id="rIdL1" tooltip="Open docs"/>
    <hyperlink ref="B1" location="JumpDest"/>
    <hyperlink ref="D1" r:id="rIdL1" display="Blank Link"/>
  </hyperlinks>
</worksheet>"#;
    let sheet2 = r#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>"#;
    let sheet1_rels = r#"<?xml version="1.0"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdL1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/docs" TargetMode="External"/>
  <Relationship Id="rIdC1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/>
  <Relationship Id="rIdTC1" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="../threadedComments/threadedComment1.xml"/>
</Relationships>"#;
    let comments1 = r#"<?xml version="1.0"?>
<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <authors><author>Reviewer</author></authors>
  <commentList>
    <comment ref="A1" authorId="0"><text><t>Check link target</t></text></comment>
  </commentList>
</comments>"#;

    let bytes = build_zip(&[
        ("xl/workbook.xml", wb_xml.as_bytes()),
        ("xl/_rels/workbook.xml.rels", wb_rels.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet1.as_bytes()),
        ("xl/worksheets/sheet2.xml", sheet2.as_bytes()),
        (
            "xl/worksheets/_rels/sheet1.xml.rels",
            sheet1_rels.as_bytes(),
        ),
        ("xl/comments1.xml", comments1.as_bytes()),
    ]);

    let wb =
        parse_xlsx_workbook(&bytes, "links.xlsx", &XlsxParseOptions::default()).expect("parse");
    let sh = &wb.sheets[0];

    assert_eq!(
        sh.cells["0:0"].hyperlink.as_deref(),
        Some("https://example.org/docs")
    );
    assert_eq!(
        sh.cells["0:0"].hyperlink_tooltip.as_deref(),
        Some("Open docs")
    );
    assert_eq!(
        sh.cells["0:0"]
            .comment
            .as_ref()
            .and_then(|c| c.author.as_deref()),
        Some("Reviewer")
    );
    assert_eq!(
        sh.cells["0:0"].comment.as_ref().map(|c| c.text.as_str()),
        Some("Check link target")
    );

    // Defined name indirection JumpDest -> Target!$C$4 (sheet 1, row 3, col 2)
    assert_eq!(sh.cells["0:1"].hyperlink_sheet_index, Some(1));
    assert_eq!(
        sh.cells["0:1"].hyperlink_cell.map(|c| (c.row, c.col)),
        Some((3, 2))
    );

    // HYPERLINK(...) formula literal
    assert_eq!(
        sh.cells["0:2"].hyperlink.as_deref(),
        Some("https://example.org/spec")
    );

    // Blank link-only cell D1 (kept in link_only_cells, not in data cells)
    assert!(!sh.cells.contains_key("0:3"));
    let blank = sh.link_only_cells.as_deref().expect("link_only_cells");
    assert_eq!(blank.len(), 1);
    assert_eq!((blank[0].row, blank[0].col), (0, 3));
    assert_eq!(
        blank[0].hyperlink.as_deref(),
        Some("https://example.org/docs")
    );

    // Threaded comments warning
    assert!(
        wb.warnings
            .as_ref()
            .is_some_and(|w| w.iter().any(|s| s.contains("threaded comments")))
    );
}

#[test]
fn internal_links_match_unicode_sheet_and_local_defined_names() {
    let workbook = r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
        xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Лист" sheetId="1" r:id="rId1"/>
        <sheet name="été" sheetId="2" r:id="rId2"/>
        <sheet name="О'Брайен" sheetId="3" r:id="rId3"/></sheets>
        <definedNames><definedName name="Résumé" localSheetId="0">'О''БРАЙЕН'!$B$4</definedName>
        <definedName name="_xlnm.Print_Area" localSheetId="0">Лист!$A$1:$C$10</definedName></definedNames>
        </workbook>"#;
    let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
        <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
        </Relationships>"#;
    let source = r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
        <row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1"><v>3</v></c></row>
        </sheetData><hyperlinks><hyperlink ref="A1" location="ÉTÉ!A1"/>
        <hyperlink ref="B1" location="'о''брайен'!C2"/>
        <hyperlink ref="C1" location="RÉSUMÉ"/></hyperlinks></worksheet>"#;
    let empty = b"<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData/></worksheet>";
    let bytes = build_zip(&[
        ("xl/workbook.xml", workbook.as_bytes()),
        ("xl/_rels/workbook.xml.rels", rels.as_bytes()),
        ("xl/worksheets/sheet1.xml", source.as_bytes()),
        ("xl/worksheets/sheet2.xml", empty),
        ("xl/worksheets/sheet3.xml", empty),
    ]);
    let workbook = parse_xlsx_workbook(&bytes, "unicode-links.xlsx", &XlsxParseOptions::default())
        .expect("parse");
    let cells = &workbook.sheets[0].cells;
    for (address, sheet, row, col) in [("0:0", 1, 0, 0), ("0:1", 2, 1, 2), ("0:2", 2, 3, 1)] {
        let cell = &cells[address];
        assert_eq!(cell.hyperlink_sheet_index, Some(sheet), "{address}");
        assert_eq!(
            cell.hyperlink_cell.map(|target| (target.row, target.col)),
            Some((row, col))
        );
    }
    assert_eq!(workbook.sheets[1].name, "été");
    assert_eq!(workbook.sheets[2].name, "О'Брайен");
    let area = workbook.sheets[0]
        .print_area
        .as_ref()
        .expect("local print area");
    assert_eq!((area.end_row, area.end_col), (9, 2));
}
