//! DrawingML and imported HTML model parity regressions (#3939).

use vellum_core::docx::parse_docx_archive;
use vellum_core::docx::types::{DocxBlock, DocxDocumentModel, DocxParseError, DocxParseOptions};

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

fn parse(body: &str, parts: &[(&str, &[u8])]) -> Result<DocxDocumentModel, DocxParseError> {
    let document =
        format!(r#"<w:document xmlns:w="w" xmlns:r="r"><w:body>{body}</w:body></w:document>"#);
    let mut entries: Vec<(&str, &[u8])> = vec![("word/document.xml", document.as_bytes())];
    entries.extend_from_slice(parts);
    parse_docx_archive(
        &build_stored_zip(&entries),
        "a.docx",
        &DocxParseOptions::default(),
    )
}

fn model(body: &str, parts: &[(&str, &[u8])]) -> serde_json::Value {
    serde_json::to_value(parse(body, parts).expect("parses")).expect("model is JSON")
}

fn find_kind<'a>(value: &'a serde_json::Value, kind: &str) -> Option<&'a serde_json::Value> {
    if value.get("kind").is_some_and(|v| v == kind) {
        return Some(value);
    }
    match value {
        serde_json::Value::Array(values) => values.iter().find_map(|v| find_kind(v, kind)),
        serde_json::Value::Object(values) => values.values().find_map(|v| find_kind(v, kind)),
        _ => None,
    }
}

#[test]
fn unpainted_table_box_uses_the_height_of_its_own_section() {
    let box_paragraph = |height_pt, paint: &str| {
        let emu = height_pt * 12_700;
        format!(
            r#"<w:p><w:r><w:drawing><wp:anchor><wp:extent cx="1270000" cy="{emu}"/><wps:wsp><wps:spPr><a:prstGeom prst="rect"/>{paint}</wps:spPr><wps:txbx><w:txbxContent><w:tbl><w:tr><w:tc><w:p><w:r><w:t>table cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/></w:txbxContent></wps:txbx></wps:wsp></wp:anchor></w:drawing></w:r></w:p>"#
        )
    };
    let section = |height, orientation: &str| {
        format!(
            r#"<w:sectPr><w:pgSz w:w="12240" w:h="{height}" w:orient="{orientation}"/><w:pgMar w:top="1440" w:bottom="1440"/></w:sectPr>"#
        )
    };
    let tall = section(20_160, "portrait");
    let short = section(11_520, "portrait");
    let landscape = section(20_160, "landscape");
    let paint = r#"<a:solidFill><a:srgbClr val="ff0000"/></a:solidFill>"#;
    let body = format!(
        "{}<w:p><w:pPr>{tall}</w:pPr></w:p>{}{}{short}",
        box_paragraph(792, ""),
        box_paragraph(648, ""),
        box_paragraph(648, paint),
    );
    let ending_paragraph =
        box_paragraph(648, "").replacen("<w:p>", &format!("<w:p><w:pPr>{short}</w:pPr>"), 1);
    for (xml, expected) in [
        (body, vec!["shape", "sectionBreak", "table", "shape"]),
        (
            format!("{}{landscape}", box_paragraph(648, "")),
            vec!["table"],
        ),
        (
            format!("{ending_paragraph}{tall}"),
            vec!["table", "sectionBreak"],
        ),
    ] {
        let doc = model(&xml, &[]);
        let kinds: Vec<_> = doc["blocks"]
            .as_array()
            .expect("body blocks")
            .iter()
            .filter_map(|block| block["kind"].as_str())
            .filter(|kind| matches!(*kind, "table" | "shape" | "sectionBreak"))
            .collect();
        assert_eq!(kinds, expected);
    }
}

#[test]
fn linked_picture_keeps_its_box_and_embedded_picture_style() {
    let rels = br#"<Relationships><Relationship Id="link" TargetMode="External" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.test/"/></Relationships>"#;
    let body = r#"<w:p><w:r><w:drawing><wp:inline><wp:docPr name="not alt"><a:hlinkClick r:id="link"/></wp:docPr><pic:pic><pic:blipFill><a:blip r:link="remote"><a:grayscl/><a:alphaModFix amt="50000"/></a:blip><a:srcRect l="25000"/></pic:blipFill><pic:spPr><a:xfrm flipH="1" rot="5400000"/><a:ln w="12700"><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></a:ln></pic:spPr></pic:pic></wp:inline></w:drawing></w:r></w:p>"#;
    let doc = model(body, &[("word/_rels/document.xml.rels", rels)]);
    let image = find_kind(&doc["blocks"], "image").expect("picture placeholder");
    assert_eq!(image["mediaPath"], "linked-image");
    assert_eq!(image["widthPt"], 180.0);
    assert!(image.get("alt").is_none());
    assert_eq!(image["pictureStyle"]["gray"], true);
    assert_eq!(image["pictureStyle"]["opacity"], 0.5);
    assert_eq!(image["pictureStyle"]["flipH"], true);
    assert_eq!(image["pictureStyle"]["rot"], 90.0);
    assert_eq!(image["pictureStyle"]["crop"]["l"], 0.25);
    assert_eq!(image["pictureStyle"]["border"]["color"], "#ff0000");
    assert_eq!(image["pictureStyle"]["href"], "https://example.test/");
}

#[test]
fn anchor_keeps_polygon_and_wrap_side() {
    let body = r#"<w:p><w:r><w:drawing><wp:anchor distL="25400"><wp:extent cx="1016000" cy="508000"/><wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH><wp:wrapThrough wrapText="left"><wp:wrapPolygon><wp:start x="0" y="0"/><wp:lineTo x="21600" y="0"/><wp:lineTo x="21600" y="10800"/></wp:wrapPolygon></wp:wrapThrough><a:blip r:embed="missing"/></wp:anchor></w:drawing></w:r></w:p>"#;
    let doc = model(body, &[]);
    let image = find_kind(&doc["blocks"], "image").expect("floating picture");
    let anchor = &image["anchor"];
    assert_eq!(image["mediaPath"], "missing-image");
    assert_eq!(anchor["relative"], "margin");
    assert_eq!(anchor["align"], "center");
    assert_eq!(anchor["wrapText"], "left");
    assert_eq!(anchor["through"], true);
    assert_eq!(anchor["left"], 2.0);
    assert_eq!(
        anchor["outline"],
        serde_json::json!([[0.0, 0.0], [1.0, 0.0], [1.0, 0.5]])
    );
}

#[test]
fn textbox_reads_vertical_mode_without_extension_dimensions() {
    let body = r#"<w:p><w:r><w:drawing><wp:anchor><wp:extent cx="1270000" cy="635000"/><wps:wsp><wps:spPr><a:extLst><a:ext cx="2" cy="3"><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></a:ext></a:extLst><a:ln w="25400"><a:solidFill><a:srgbClr val="33bb33"/></a:solidFill></a:ln></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>First</w:t><w:br/><w:t>Second</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr vert="vert270"><a:spAutoFit/></wps:bodyPr></wps:wsp></wp:anchor></w:drawing></w:r></w:p>"#;
    let doc = model(body, &[]);
    let shape = find_kind(&doc["blocks"], "shape").expect("textbox shape");
    assert_eq!(shape["widthPt"], 100.0);
    assert!(shape.get("fill").is_none());
    assert_eq!(shape["stroke"], "#33bb33");
    assert_eq!(shape["strokeWidth"], 2.0);
    assert_eq!(shape["text"], "FirstSecond");
    assert_eq!(
        shape["textbox"]["paragraphs"]
            .as_array()
            .expect("lines")
            .len(),
        2
    );
    assert!(
        shape["textbox"]["paragraphs"][0]
            .get("defaultFontSize")
            .is_none()
    );
    assert_eq!(shape["textbox"]["vertical"]["direction"], "btLr");
    assert_eq!(shape["textbox"]["autoFit"], true);
}

#[test]
fn nested_group_members_inherit_mirrored_position_and_turn() {
    let body = r#"<w:p><w:r><w:drawing><wp:anchor><wp:extent cx="2540000" cy="1270000"/><wpg:wgp><wpg:grpSpPr><a:xfrm flipH="1"><a:chExt cx="200" cy="100"/></a:xfrm></wpg:grpSpPr><wpg:grpSp><wpg:grpSpPr><a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="100" cy="100"/><a:chExt cx="100" cy="100"/></a:xfrm></wpg:grpSpPr><wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm><a:prstGeom prst="ellipse"/></wps:spPr></wps:wsp></wpg:grpSp></wpg:wgp></wp:anchor></w:drawing></w:r></w:p>"#;
    let doc = model(body, &[]);
    let group = find_kind(&doc["blocks"], "shape").expect("group");
    assert_eq!(group["shapeType"], "group");
    let member = &group["members"][0];
    assert_eq!(member["left"], 0.5);
    assert_eq!(member["width"], 0.5);
    assert_eq!(member["shape"]["shapeType"], "ellipse");
    assert_eq!(member["shape"]["flipH"], true);
    assert_eq!(member["shape"]["rot"], -90.0);
    assert!(member["shape"].get("anchor").is_none());
}

#[test]
fn shape_style_references_use_the_document_theme() {
    let theme = br#"<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="00aa00"/></a:accent1><a:accent2><a:srgbClr val="aa0055"/></a:accent2></a:clrScheme></a:themeElements></a:theme>"#;
    let body = r#"<w:p><w:r><w:drawing><wp:inline><wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:style><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:lnRef idx="1"><a:schemeClr val="accent2"/></a:lnRef></wps:style></wps:wsp></wp:inline></w:drawing></w:r></w:p>"#;
    let doc = model(body, &[("word/theme/theme1.xml", theme)]);
    let shape = find_kind(&doc["blocks"], "shape").expect("themed shape");
    assert_eq!(shape["fill"], "#00aa00");
    assert_eq!(shape["stroke"], "#aa0055");
}

#[test]
fn vml_dimensions_allow_spaced_declarations_and_default_missing_side() {
    let rels = br#"<Relationships><Relationship Id="data" Type="image" Target="media/legacy.png"/></Relationships>"#;
    let body = r#"<w:p><w:r><w:pict><v:shape style=" WiDth : 2in "><v:imagedata o:relid="data"/></v:shape></w:pict></w:r></w:p>"#;
    let doc = model(body, &[("word/_rels/document.xml.rels", rels)]);
    let image = find_kind(&doc["blocks"], "image").expect("VML image");
    assert_eq!(image["widthPt"], 144.0);
    assert_eq!(image["heightPt"], 120.0);
    assert_eq!(image["mediaPath"], "word/media/legacy.png");
}

#[test]
fn picture_bookmark_discards_the_relationship_directory() {
    let rels = br##"<Relationships><Relationship Id="go" Type="hyperlink" Target="#next"/></Relationships>"##;
    let body = r#"<w:p><w:r><w:drawing><wp:inline><wp:docPr><a:hlinkClick r:id="go"/></wp:docPr><a:blip r:embed="missing"/></wp:inline></w:drawing></w:r></w:p>"#;
    let doc = model(body, &[("word/_rels/document.xml.rels", rels)]);
    let image = find_kind(&doc["blocks"], "image").expect("image");
    assert_eq!(image["pictureStyle"]["href"], "#next");
}

#[test]
fn alt_chunk_uses_normal_body_parsing_and_only_imports_internal_parts() {
    let body = r#"<w:p><w:r><w:t>Before</w:t></w:r></w:p><w:altChunk r:id="html"/><w:altChunk r:id="plain"/><w:altChunk r:id="remote"/><w:p><w:r><w:t>After</w:t></w:r></w:p>"#;
    let rels = br#"<Relationships><Relationship Id="html" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="fragment.xhtml"/><Relationship Id="plain" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="plain.txt"/><Relationship Id="remote" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" TargetMode="External" Target="fragment.xhtml"/></Relationships>"#;
    let html = br#"<html><head><style>p.alert {color: #135; font-weight: bold}</style><title>Hidden</title></head><body><p class="alert">Formatted <em>run</em></p><table><tr><td style="background: orange">outer<table><tr><td>inner</td></tr></table></td></tr></table></body></html>"#;
    let doc = model(
        body,
        &[
            ("word/_rels/document.xml.rels", rels),
            ("fragment.xhtml", html),
            ("word/fragment.xhtml", b"<p>shadowed</p>".as_slice()),
            ("word/plain.txt", b"A < B & C"),
        ],
    );
    let blocks = doc["blocks"].as_array().expect("body blocks");
    assert_eq!(blocks[0]["runs"][0]["text"], "Before");
    assert_eq!(blocks[1]["runs"][0]["text"], "Formatted ");
    assert_eq!(blocks[1]["runs"][0]["style"]["color"], "#113355");
    assert_eq!(blocks[1]["runs"][0]["style"]["bold"], true);
    assert_eq!(blocks[1]["runs"][1]["style"]["italic"], true);
    let table = &blocks[2];
    assert_eq!(table["kind"], "table");
    assert!(find_kind(&table["rows"], "table").is_some());
    assert_eq!(blocks[3]["runs"][0]["text"], "A < B & C");
    assert_eq!(blocks[4]["runs"][0]["text"], "After");
    assert_eq!(
        doc["warnings"][0],
        "Unsupported DOCX altChunk (fragment.xhtml) omitted."
    );
}

#[test]
fn a_paragraph_does_not_take_the_properties_of_its_text_box() {
    let inner = r#"<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:line="480" w:lineRule="auto"/></w:pPr><w:r><w:t>inside</w:t></w:r></w:p>"#;
    let xml = format!(
        r#"<w:document><w:body><w:p><w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="381000"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent>{inner}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r><w:r><w:t>outside</w:t></w:r></w:p></w:body></w:document>"#
    );
    let zip = build_stored_zip(&[("word/document.xml", xml.as_bytes())]);
    let model = parse_docx_archive(&zip, "a.docx", &DocxParseOptions::default()).expect("parses");
    let DocxBlock::Paragraph(outer) = &model.blocks[0] else {
        panic!("expected a paragraph");
    };
    assert_eq!(
        outer.runs.last().map(|run| run.text.as_str()),
        Some("outside")
    );
    assert_eq!(outer.align, "left");
    assert!(outer.line_spacing.is_none());
}

#[test]
fn text_box_theme_color_only_applies_to_automatic_text() {
    let styles = br#"<w:styles xmlns:w="w"><w:style w:type="paragraph" w:styleId="DarkInk">
      <w:rPr><w:color w:val="111827"/></w:rPr>
    </w:style></w:styles>"#;
    let body = r#"<w:p><w:r><w:drawing><wp:anchor><wp:extent cx="1270000" cy="635000"/>
      <wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="000000"/></a:solidFill></wps:spPr>
        <wps:style><a:fontRef idx="minor"><a:srgbClr val="FFFFFF"/></a:fontRef></wps:style>
        <wps:txbx><w:txbxContent><w:p><w:pPr><w:pStyle w:val="DarkInk"/></w:pPr>
          <w:r><w:t>Inherited</w:t></w:r>
          <w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>Automatic</w:t></w:r>
          <w:r><w:rPr><w:color w:val="111827"/></w:rPr><w:t>Explicit</w:t></w:r>
        </w:p></w:txbxContent></wps:txbx>
      </wps:wsp>
    </wp:anchor></w:drawing></w:r></w:p>"#;
    let doc = model(body, &[("word/styles.xml", styles)]);
    let shape = find_kind(&doc["blocks"], "shape").expect("textbox shape");
    let runs = shape["textbox"]["paragraphs"][0]["runs"]
        .as_array()
        .expect("textbox runs");
    assert_eq!(runs.len(), 3);
    assert_eq!(runs[0]["style"]["color"], "#111827");
    assert_eq!(runs[1]["style"]["color"], "#ffffff");
    assert_eq!(runs[2]["style"]["color"], "#111827");
}
