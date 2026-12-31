//! Charts saved without value caches read the cells they refer to (#4534).

use vellum_core::xlsx::parse_xlsx_workbook;
use vellum_core::xlsx::types::XlsxParseOptions;

fn build_stored_zip(entries: &[(&str, &str)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut directory = Vec::new();
    for &(name, data) in entries {
        let offset = u32::try_from(out.len()).expect("zip offset");
        let size = u32::try_from(data.len()).expect("entry size").to_le_bytes();
        let name_len = u16::try_from(name.len()).expect("name len").to_le_bytes();
        // Version, flags, method, time, date and CRC, then both sizes and the name length.
        let mut common = vec![20, 0];
        common.extend_from_slice(&[0; 12]);
        common.extend_from_slice(&size);
        common.extend_from_slice(&size);
        common.extend_from_slice(&name_len);
        out.extend_from_slice(b"PK\x03\x04");
        out.extend_from_slice(&common);
        out.extend_from_slice(&[0; 2]);
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(data.as_bytes());
        directory.extend_from_slice(b"PK\x01\x02\x14\x00");
        directory.extend_from_slice(&common);
        directory.extend_from_slice(&[0; 12]);
        directory.extend_from_slice(&offset.to_le_bytes());
        directory.extend_from_slice(name.as_bytes());
    }
    let start = u32::try_from(out.len()).expect("directory offset");
    let size = u32::try_from(directory.len()).expect("directory size");
    let count = u16::try_from(entries.len())
        .expect("entry count")
        .to_le_bytes();
    out.extend_from_slice(&directory);
    out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
    out.extend_from_slice(&count);
    out.extend_from_slice(&count);
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&start.to_le_bytes());
    out.extend_from_slice(&[0; 2]);
    out
}

const SHEET_ROWS: &str = r#"
<row r="1"><c r="A1" t="inlineStr"><is><t>Quarter</t></is></c><c r="B1" t="inlineStr"><is><t>R&amp;D</t></is></c></row>
<row r="2"><c r="A2" t="inlineStr"><is><t>Q1</t></is></c><c r="B2"><v>1234.5</v></c><c r="C2"><v>8</v></c></row>
<row r="3"><c r="A3" t="inlineStr"><is><t>Q2</t></is></c><c r="C3"><v>9</v></c></row>
<row r="4" hidden="1"><c r="A4" t="inlineStr"><is><t>Q3</t></is></c><c r="B4"><v>7</v></c></row>
<row r="5"><c r="A5" t="inlineStr"><is><t>Q4</t></is></c><c r="B5"><v>-3</v></c></row>"#;

/// Opens a workbook whose chart is on another sheet than its data, and returns the chart XML and warnings.
fn chart_xml(chart: &str) -> (String, Vec<String>) {
    let ns = r#"xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#;
    let rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    let rels = |body: &str| {
        format!(
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{body}</Relationships>"#
        )
    };
    let zip = build_stored_zip(&[
        (
            "xl/workbook.xml",
            &format!(
                r#"<workbook {ns}><sheets><sheet name="View" sheetId="1" r:id="rId1"/><sheet name="A &amp; B" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="Sales">'A &amp; B'!$C$2:$C$3</definedName></definedNames></workbook>"#
            ),
        ),
        (
            "xl/_rels/workbook.xml.rels",
            &rels(&format!(
                r#"<Relationship Id="rId1" Type="{rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{rel}/worksheet" Target="worksheets/sheet2.xml"/>"#
            )),
        ),
        (
            "xl/worksheets/sheet1.xml",
            &format!(r#"<worksheet {ns}><sheetData/><drawing r:id="rId1"/></worksheet>"#),
        ),
        (
            "xl/worksheets/_rels/sheet1.xml.rels",
            &rels(&format!(
                r#"<Relationship Id="rId1" Type="{rel}/drawing" Target="../drawings/drawing1.xml"/>"#
            )),
        ),
        (
            "xl/worksheets/sheet2.xml",
            &format!(
                r#"<worksheet {ns}><cols><col min="3" max="3" hidden="1"/></cols><sheetData>{SHEET_ROWS}</sheetData></worksheet>"#
            ),
        ),
        (
            "xl/drawings/drawing1.xml",
            r#"<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>5</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>9</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>"#,
        ),
        (
            "xl/drawings/_rels/drawing1.xml.rels",
            &rels(&format!(
                r#"<Relationship Id="rId1" Type="{rel}/chart" Target="../charts/chart1.xml"/>"#
            )),
        ),
        ("xl/charts/chart1.xml", chart),
    ]);
    let book =
        parse_xlsx_workbook(&zip, "book.xlsx", &XlsxParseOptions::default()).expect("workbook");
    let charts = book.sheets[0].charts.as_ref().expect("charts");
    let xml = charts[0]["chartXml"].as_str().expect("chart XML");
    (xml.to_string(), book.warnings.unwrap_or_default())
}

#[test]
fn fills_missing_caches_from_the_referenced_cells() {
    let (xml, warnings) = chart_xml(
        "<chartSpace><ser><tx><strRef><f>'A &amp; B'!B1</f></strRef></tx>\
         <cat><numRef><f>'A &amp; B'!$A$2:$A$5</f></numRef></cat>\
         <val><numRef><f>'A &amp; B'!$B$2:$B$5</f></numRef></val></ser></chartSpace>",
    );
    assert!(xml.contains(
        r#"</f><strCache><ptCount val="1"/><pt idx="0"><v>R&amp;D</v></pt></strCache></strRef>"#
    ));
    // The hidden row is left out, and the empty cell keeps its place without a point.
    assert!(xml.contains(
        r#"</f><numCache><ptCount val="3"/><pt idx="0"><v>Q1</v></pt><pt idx="1"><v>Q2</v></pt><pt idx="2"><v>Q4</v></pt></numCache></numRef></cat>"#
    ));
    assert!(xml.contains(
        r#"</f><numCache><ptCount val="3"/><pt idx="0"><v>1234.5</v></pt><pt idx="2"><v>-3</v></pt></numCache></numRef></val>"#
    ));
    assert!(warnings.is_empty(), "{warnings:?}");
}

#[test]
fn follows_defined_names_and_plots_hidden_cells_when_asked() {
    let (xml, warnings) = chart_xml(
        r#"<c:chartSpace><c:val><c:numRef><c:f>Sales</c:f></c:numRef></c:val><c:plotVisOnly val="0"/></c:chartSpace>"#,
    );
    assert!(xml.contains(
        r#"<c:f>Sales</c:f><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>8</c:v></c:pt><c:pt idx="1"><c:v>9</c:v></c:pt></c:numCache></c:numRef>"#
    ), "{xml} {warnings:?}");
}

#[test]
fn keeps_caches_the_file_already_has() {
    let chart = "<c:chartSpace><c:val><c:numRef><c:f>'A &amp; B'!$B$2:$B$5</c:f><c:numCache>\
                 <c:pt idx=\"0\"><c:v>99</c:v></c:pt></c:numCache></c:numRef></c:val></c:chartSpace>";
    assert_eq!(chart_xml(chart).0, chart);
}

#[test]
fn warns_when_a_reference_cannot_be_read() {
    let chart = "<c:chartSpace><c:val><c:numRef><c:f>[1]Other!$B$2:$B$5</c:f></c:numRef></c:val></c:chartSpace>";
    let (xml, warnings) = chart_xml(chart);
    assert_eq!(xml, chart);
    assert!(
        warnings
            .iter()
            .any(|w| w.contains("chart") && w.contains("[1]Other!$B$2:$B$5")),
        "{warnings:?}"
    );
}

#[test]
fn warns_instead_of_dropping_hidden_rows_the_chart_asks_for() {
    // Cells of hidden rows are not kept while parsing, so their values are unknown here.
    let chart = "<c:chartSpace><c:val><c:numRef><c:f>'A &amp; B'!$B$2:$B$5</c:f></c:numRef></c:val><c:plotVisOnly val=\"0\"/></c:chartSpace>";
    let (xml, warnings) = chart_xml(chart);
    assert_eq!(xml, chart);
    assert_eq!(warnings.len(), 1, "{warnings:?}");
}
