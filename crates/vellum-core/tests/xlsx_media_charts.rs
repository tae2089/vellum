//! Integration tests for #3874: Rust XLSX images, shapes, charts, sparklines, and media buffers.

use vellum_core::xlsx::binary::parse_xlsx_workbook_binary;
use vellum_core::xlsx::parse_xlsx_workbook;
use vellum_core::xlsx::types::XlsxParseOptions;

const MIN_PNG: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
    0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
];

fn build_stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut cd = Vec::new();
    for &(name, data) in entries {
        let name_b = name.as_bytes();
        let lfh_off = u32::try_from(out.len()).expect("zip offset");
        let size = u32::try_from(data.len()).expect("zip entry size");
        let name_len = u16::try_from(name_b.len()).expect("name len");
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_b);
        out.extend_from_slice(data);

        cd.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        cd.extend_from_slice(&20u16.to_le_bytes());
        cd.extend_from_slice(&20u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u32.to_le_bytes());
        cd.extend_from_slice(&0u32.to_le_bytes());
        cd.extend_from_slice(&size.to_le_bytes());
        cd.extend_from_slice(&size.to_le_bytes());
        cd.extend_from_slice(&name_len.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&0u32.to_le_bytes());
        cd.extend_from_slice(&lfh_off.to_le_bytes());
        cd.extend_from_slice(name_b);
    }
    let cd_off = u32::try_from(out.len()).expect("cd offset");
    let cd_len = u32::try_from(cd.len()).expect("cd len");
    let count = u16::try_from(entries.len()).expect("entry count");
    out.extend_from_slice(&cd);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_len.to_le_bytes());
    out.extend_from_slice(&cd_off.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[test]
fn parses_images_shapes_charts_sparklines_and_keeps_media_out_of_json() {
    let wb = br#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><definedNames><definedName name="TrendData">Data!$A$1:$C$1</definedName></definedNames><sheets><sheet name="Visuals" sheetId="1" r:id="rId1"/><sheet name="Data" sheetId="2" r:id="rId2"/></sheets></workbook>"#;
    let wb_rels = br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>"#;
    let s1 = br#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><drawing r:id="rIdDraw1"/><extLst><ext uri="{05C60535-1F16-4fd2-B633-F4F36F0B64E0}"><x14:sparklineGroups><x14:sparklineGroup type="column" negative="1"><x14:colorSeries rgb="FF1D4ED8"/><x14:sparklines><x14:sparkline><xm:f>TrendData</xm:f><xm:sqref>B1</xm:sqref></x14:sparkline></x14:sparklines></x14:sparklineGroup></x14:sparklineGroups></ext></extLst></worksheet>"#;
    let s2 = br#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>5</v></c><c r="B1"><v>-3</v></c><c r="C1"><v>9</v></c></row></sheetData></worksheet>"#;
    let s1_rels = br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdDraw1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>"#;
    let draw1 = br#"<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
      <xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="Logo"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rIdImg1"/></xdr:blipFill><xdr:spPr><a:xfrm rot="5400000" flipH="1"/></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>
      <xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>6</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>8</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:sp><xdr:nvSpPr><xdr:cNvPr id="2" name="Box"/></xdr:nvSpPr><xdr:spPr><a:prstGeom prst="roundRect"/><a:solidFill><a:srgbClr val="FEF08A"/></a:solidFill></xdr:spPr><xdr:txBody><a:p><a:r><a:rPr b="1"/><a:t>Hello</a:t></a:r></a:p></xdr:txBody></xdr:sp><xdr:clientData/></xdr:twoCellAnchor>
      <xdr:twoCellAnchor><xdr:from><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>7</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>8</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rIdChart1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>
    </xdr:wsDr>"#;
    let draw1_rels = br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/><Relationship Id="rIdChart1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>"#;
    let chart_xml = br#"<?xml version="1.0"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>Sales</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:lineChart><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>Q1</c:v></c:tx><c:val><c:numLit><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numLit></c:val></c:ser></c:lineChart></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>"#;

    let zip = build_stored_zip(&[
        ("xl/workbook.xml", wb),
        ("xl/_rels/workbook.xml.rels", wb_rels),
        ("xl/worksheets/sheet1.xml", s1),
        ("xl/worksheets/sheet2.xml", s2),
        ("xl/worksheets/_rels/sheet1.xml.rels", s1_rels),
        ("xl/drawings/drawing1.xml", draw1),
        ("xl/drawings/_rels/drawing1.xml.rels", draw1_rels),
        ("xl/media/image1.png", MIN_PNG),
        ("xl/charts/chart1.xml", chart_xml),
    ]);

    let parsed = parse_xlsx_workbook(&zip, "demo.xlsx", &XlsxParseOptions::default())
        .expect("workbook should parse");
    assert_eq!(
        parsed.media.get("xl/media/image1.png").map(Vec::as_slice),
        Some(MIN_PNG)
    );
    let sh = &parsed.sheets[0];
    let imgs = sh.images.as_ref().expect("images");
    assert_eq!(imgs.len(), 1);
    assert_eq!(imgs[0]["style"]["rot"], 90);
    assert_eq!(imgs[0]["style"]["flipH"], true);

    let shapes = sh.shapes.as_ref().expect("shapes");
    assert_eq!(shapes.len(), 1);
    // The DrawingML itself is read by the reader DOCX and PPTX share.
    let shape_xml = shapes[0]["shapeXml"].as_str().expect("shape XML");
    assert!(shape_xml.starts_with("<xdr:wsDr ") && shape_xml.contains("Hello"));

    let charts = sh.charts.as_ref().expect("charts");
    assert_eq!(charts.len(), 1);
    assert_eq!(charts[0]["chartPath"], "xl/charts/chart1.xml");
    let chart_xml = charts[0]["chartXml"].as_str().expect("chart XML");
    assert!(chart_xml.contains("<c:lineChart>"));
    assert_eq!(parsed.theme_slots.len(), 12);

    let sparks = sh.sparklines.as_ref().expect("sparklines");
    assert_eq!(sparks.len(), 1);
    assert_eq!(sparks[0]["type"], "column");
    assert_eq!(sparks[0]["values"], serde_json::json!([5, -3, 9]));
    assert_eq!(sparks[0]["style"]["negativeColor"], "#dc2626");

    // Verify VXW1 binary frame keeps raw media bytes outside JSON metadata.
    let bin = parse_xlsx_workbook_binary(&zip, "demo.xlsx", &XlsxParseOptions::default());
    assert_eq!(&bin[..4], b"VXW1");
    let meta_len = u32::from_le_bytes([bin[4], bin[5], bin[6], bin[7]]) as usize;
    let meta_json = std::str::from_utf8(&bin[12..12 + meta_len]).expect("meta utf8");
    assert!(meta_json.contains("mediaEntries"));
    assert!(bin.ends_with(MIN_PNG));
}

#[test]
fn warns_on_emf_and_rejects_oversized_media_entry() {
    let wb = br#"<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
    let wb_rels = br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#;
    let s1 = br#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData/><drawing r:id="rIdDraw1"/></worksheet>"#;
    let s1_rels = br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdDraw1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>"#;
    let draw1 = br#"<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:pic><xdr:blipFill><a:blip r:embed="rIdImg1"/></xdr:blipFill></xdr:pic><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>"#;
    let draw1_rels = br#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/vector.emf"/></Relationships>"#;
    let zip = build_stored_zip(&[
        ("xl/workbook.xml", wb),
        ("xl/_rels/workbook.xml.rels", wb_rels),
        ("xl/worksheets/sheet1.xml", s1),
        ("xl/worksheets/_rels/sheet1.xml.rels", s1_rels),
        ("xl/drawings/drawing1.xml", draw1),
        ("xl/drawings/_rels/drawing1.xml.rels", draw1_rels),
        ("xl/media/vector.emf", &[0u8; 44]),
    ]);
    let parsed = parse_xlsx_workbook(&zip, "emf.xlsx", &XlsxParseOptions::default())
        .expect("emf workbook should parse with warning");
    let warnings = parsed.warnings.unwrap_or_default();
    assert!(
        warnings
            .iter()
            .any(|w| w.contains("Unsupported EMF image format")),
        "expected EMF warning, got {warnings:?}"
    );

    // Forge central directory entry claiming 40 MiB (> 32 MiB ZIP_MAX_ENTRY_BYTES).
    let mut oversized =
        build_stored_zip(&[("xl/workbook.xml", wb), ("xl/media/huge.png", &[0u8; 4])]);
    let cd_pos = oversized
        .windows(4)
        .rposition(|w| w == 0x0201_4b50u32.to_le_bytes())
        .expect("cd entry");
    oversized[cd_pos + 24..cd_pos + 28].copy_from_slice(&(40u32 * 1024 * 1024).to_le_bytes());
    let err = parse_xlsx_workbook(&oversized, "huge.xlsx", &XlsxParseOptions::default())
        .expect_err("oversized media should fail");
    assert_eq!(err.code, "DOCUMENT_OPEN_FAILED");
}
