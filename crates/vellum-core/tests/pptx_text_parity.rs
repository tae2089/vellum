//! Slide text read the way the TypeScript parser read it (#3939).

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

use serde_json::{Value, json};
use vellum_core::pptx::parse_pptx_archive;
use vellum_core::pptx::types::PptxParseOptions;

/// The first text box of a one slide deck whose shape holds `body`.
fn text_box(body: &str) -> Value {
    let presentation = r#"<p:presentation><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>"#;
    let rels = r#"<Relationships><Relationship Id="r1" Type="x/slide" Target="slides/slide1.xml"/></Relationships>"#;
    let slide = format!(
        r#"<p:sld><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="2540000"/></a:xfrm></p:spPr><p:txBody>{body}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#
    );
    let zip = build_stored_zip(&[
        ("ppt/presentation.xml", presentation.as_bytes()),
        ("ppt/_rels/presentation.xml.rels", rels.as_bytes()),
        ("ppt/slides/slide1.xml", slide.as_bytes()),
    ]);
    let parsed =
        parse_pptx_archive(&zip, "text.pptx", &PptxParseOptions::default()).expect("parse");
    serde_json::to_value(&parsed.slides[0].text_boxes[0]).expect("json")
}

#[test]
fn levels_reach_runs_and_empty_paragraphs_stay() {
    let body = r#"<a:bodyPr rot="5400000"><a:normAutofit fontScale="50000"/></a:bodyPr><a:lstStyle><a:lvl1pPr marL="457200"><a:lnSpc><a:spcPct val="150%"/></a:lnSpc><a:defRPr sz="4000" b="1" cap="all"/></a:lvl1pPr></a:lstStyle><a:p><a:r><a:t>ab <![CDATA[& c]]></a:t></a:r><a:tab/></a:p><a:p><a:endParaRPr sz="1200"/></a:p>"#;
    let shape = text_box(body);
    let first = &shape["paragraphs"][0];
    assert_eq!(first["text"], "AB & C");
    assert_eq!(first["fontSize"], 20.0);
    assert_eq!(first["bold"], true);
    assert_eq!(first["marginLeft"], 36.0);
    assert_eq!(first["lineSpacingPct"], 1.5);
    assert_eq!(shape["paragraphs"][1]["text"], "");
    assert_eq!(shape["paragraphs"][1]["fontSize"], 12.0);
    assert_eq!(shape["bodyText"]["rotation"], 90.0);
}

#[test]
fn numbers_restart_and_use_other_scripts() {
    let item = |ppr: &str| format!("<a:p><a:pPr>{ppr}</a:pPr><a:r><a:t>x</a:t></a:r></a:p>");
    let auto = |kind: &str| format!(r#"<a:buAutoNum type="{kind}"/>"#);
    let body = [
        item(r#"<a:buAutoNum type="arabicPeriod" startAt="10"/>"#),
        item(&auto("arabicPeriod")),
        item(&auto("arabic1Minus")),
        item(&auto("ea1ChsPeriod")),
        item(&auto("klingonPeriod")),
    ]
    .concat();
    let shape = text_box(&body);
    let markers: Vec<_> = (0..5)
        .map(|i| shape["paragraphs"][i]["listMarker"].clone())
        .collect();
    assert_eq!(
        markers,
        [
            json!("10."),
            json!("11."),
            json!("أ-"),
            json!("一."),
            json!("1.")
        ]
    );
    assert!(shape["paragraphs"][4]["warning"].is_string());
}

#[test]
fn a_fraction_is_one_line_of_text_with_a_stacked_form() {
    let r = |text: &str| format!("<m:r><m:t>{text}</m:t></m:r>");
    let body = format!(
        "<a:p><a14:m><m:oMath><m:f><m:num>{}</m:num><m:den>{}</m:den></m:f></m:oMath></a14:m></a:p>",
        r("a+b"),
        r("c")
    );
    let run = &text_box(&body)["paragraphs"][0]["runs"][0];
    assert_eq!(run["text"], "((a+b)/c)");
    assert_eq!(
        run["math"],
        json!([{"num": ["a+b"], "den": ["c"], "bar": true}])
    );
}

#[test]
fn colors_apply_their_modifiers_in_written_order() {
    use vellum_core::pptx::theme::{PptxThemeColors, resolve_drawing_color};
    let theme = PptxThemeColors::with_defaults();
    let color = |xml: &str| resolve_drawing_color(xml, &theme).expect("color");
    assert_eq!(color(r#"<a:prstClr val="dkRed"/>"#), "#8b0000");
    assert_eq!(color(r#"<a:sysClr val="window"/>"#), "#ffffff");
    assert_eq!(
        color(r#"<a:srgbClr val="FF0000"><a:alpha val="50%"/></a:srgbClr>"#),
        "rgba(255, 0, 0, 0.5)"
    );
    assert_eq!(color(r#"<a:scrgbClr r="100000" g="0" b="0"/>"#), "#ff0000");
    assert_eq!(
        color(r#"<a:srgbClr val="000000"><a:tint val="50000"/></a:srgbClr>"#),
        "#bcbcbc"
    );
}

#[test]
fn a_picture_keeps_its_crop_effects_and_link() {
    let presentation = r#"<p:presentation><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>"#;
    let rels = r#"<Relationships><Relationship Id="r1" Type="x/slide" Target="slides/slide1.xml"/></Relationships>"#;
    let slide = r#"<p:sld><p:cSld><p:spTree><p:pic><p:nvPicPr><p:cNvPr id="2" name="Photo"><a:hlinkClick r:id="r9"/></p:cNvPr></p:nvPicPr><p:blipFill><a:blip r:embed="r2"><a:duotone><a:prstClr val="black"/><a:prstClr val="white"/></a:duotone></a:blip><a:srcRect l="10000"/></p:blipFill><p:spPr><a:xfrm flipH="1"><a:off x="0" y="0"/><a:ext cx="12700" cy="12700"/></a:xfrm></p:spPr></p:pic></p:spTree></p:cSld></p:sld>"#;
    let slide_rels = r#"<Relationships><Relationship Id="r9" Type="x/hyperlink" Target="https://example.com" TargetMode="External"/></Relationships>"#;
    let zip = build_stored_zip(&[
        ("ppt/presentation.xml", presentation.as_bytes()),
        ("ppt/_rels/presentation.xml.rels", rels.as_bytes()),
        ("ppt/slides/slide1.xml", slide.as_bytes()),
        ("ppt/slides/_rels/slide1.xml.rels", slide_rels.as_bytes()),
    ]);
    let parsed = parse_pptx_archive(&zip, "pic.pptx", &PptxParseOptions::default()).expect("parse");
    let image = serde_json::to_value(&parsed.slides[0].images[0]).expect("json");
    assert_eq!(image["mediaPath"], "pptx-image-unavailable:/Photo");
    assert_eq!(image["srcRect"]["l"], 0.1);
    assert_eq!(image["corrections"][0]["kind"], "duo");
    assert_eq!(image["hyperlink"], "https://example.com");
    assert_eq!(
        image["corrections"],
        json!([{"kind": "duo", "low": [0, 0, 0], "high": [255, 255, 255]}])
    );
}

#[test]
fn omml_preserves_only_visible_arguments_in_text_and_stacked_fraction() {
    let r = |text: &str| format!("<m:r><m:t>{text}</m:t></m:r>");
    let body = format!(
        r#"<a:p><a14:m><m:oMath><m:f><m:num><m:rad><m:radPr><m:degHide m:val='false'/></m:radPr><m:deg>{}</m:deg><m:e>{}</m:e></m:rad><m:nary><m:naryPr><m:chr m:val="∫"/><m:subHide m:val="0"/><m:supHide m:val="on"/></m:naryPr><m:sub>{}</m:sub><m:sup>{}</m:sup><m:e>{}</m:e></m:nary></m:num><m:den>{}</m:den></m:f></m:oMath></a14:m></a:p>"#,
        r("3"),
        r("x"),
        r("a"),
        r("b"),
        r("y"),
        r("z")
    );
    let run = &text_box(&body)["paragraphs"][0]["runs"][0];
    assert_eq!(run["text"], "(³√(x)∫_a y/z)");
    assert_eq!(
        run["math"],
        json!([{"num": ["³√(x)∫_a y"], "den": ["z"], "bar": true}])
    );
}

#[test]
fn nary_precedence_is_preserved_in_stacked_fraction_text() {
    let r = |text: &str| format!("<m:r><m:t>{text}</m:t></m:r>");
    let body = format!(
        "<a:p><a14:m><m:oMath><m:nary><m:e><m:f><m:num>{}</m:num><m:den>{}</m:den></m:f>{}</m:e><m:sup>{}</m:sup></m:nary></m:oMath></a14:m></a:p>",
        r("a"),
        r("b"),
        r("+y"),
        r("n+1"),
    );
    let out = text_box(&body);
    let run = &out["paragraphs"][0]["runs"][0];
    assert_eq!(run["text"], "∫^(n+1) ((a/b)+y)");
    assert_eq!(
        run["math"],
        json!(["∫^(n+1) (", {"num": ["a"], "den": ["b"], "bar": true}, "+y)"])
    );
}

#[test]
fn omml_scripts_group_displayed_graphemes_in_stack_items() {
    let r = |text: &str| format!("<m:r><m:t>{text}</m:t></m:r>");
    let script = format!(
        "<m:sSubSup><m:e>{}</m:e><m:sub>{}</m:sub><m:sup>{}</m:sup></m:sSubSup>",
        r("x"),
        r("i&#x302;"),
        r("𝑛")
    );
    let nary = format!(
        "<m:nary><m:sup>{}</m:sup><m:e>{}</m:e></m:nary>",
        r("n&#x302;"),
        r("x")
    );
    let body = format!(
        "<a:p><a14:m><m:oMath><m:f><m:num>{script}{nary}</m:num><m:den>{}</m:den></m:f></m:oMath></a14:m></a:p>",
        r("y")
    );
    let run = &text_box(&body)["paragraphs"][0]["runs"][0];
    assert_eq!(run["text"], "(x_i\u{302}^𝑛∫^n\u{302} x/y)");
    assert_eq!(
        run["math"],
        json!([{"num": ["x_i\u{302}^𝑛∫^n\u{302} x"], "den": ["y"], "bar": true}])
    );
}

/// The first run color of a shape with a white `fontRef`, in a deck whose default text is black.
fn styled_run_color(placeholder: &str, list_style: &str, run_props: &str) -> Value {
    let presentation = r#"<p:presentation><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:defRPr></a:lvl1pPr></p:defaultTextStyle></p:presentation>"#;
    let rels = r#"<Relationships><Relationship Id="r1" Type="x/slide" Target="slides/slide1.xml"/></Relationships>"#;
    let slide_rels = r#"<Relationships><Relationship Id="r1" Type="x/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#;
    let layout_rels = r#"<Relationships><Relationship Id="r1" Type="x/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#;
    let slide = format!(
        r#"<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr>{placeholder}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="2540000"/></a:xfrm></p:spPr><p:style><a:fontRef idx="minor"><a:srgbClr val="FFFFFF"/></a:fontRef></p:style><p:txBody><a:bodyPr/><a:lstStyle>{list_style}</a:lstStyle><a:p><a:r><a:rPr>{run_props}</a:rPr><a:t>x</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#
    );
    let zip = build_stored_zip(&[
        ("ppt/presentation.xml", presentation.as_bytes()),
        ("ppt/_rels/presentation.xml.rels", rels.as_bytes()),
        ("ppt/slides/slide1.xml", slide.as_bytes()),
        ("ppt/slides/_rels/slide1.xml.rels", slide_rels.as_bytes()),
        ("ppt/slideLayouts/slideLayout1.xml", b"<p:sldLayout/>"),
        (
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            layout_rels.as_bytes(),
        ),
        ("ppt/slideMasters/slideMaster1.xml", b"<p:sldMaster/>"),
    ]);
    let parsed =
        parse_pptx_archive(&zip, "style.pptx", &PptxParseOptions::default()).expect("parse");
    let shape = serde_json::to_value(&parsed.slides[0].text_boxes[0]).expect("json");
    shape["paragraphs"][0]["runs"][0]["color"].clone()
}

#[test]
fn a_shape_style_color_replaces_the_document_default() {
    assert_eq!(styled_run_color("", "", ""), "#ffffff");
}

#[test]
fn list_and_run_colors_replace_the_shape_style_color() {
    let red = r#"<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>"#;
    let list = format!("<a:lvl1pPr><a:defRPr>{red}</a:defRPr></a:lvl1pPr>");
    assert_eq!(styled_run_color("", &list, ""), "#ff0000");
    assert_eq!(styled_run_color("", "", red), "#ff0000");
}

#[test]
fn a_placeholder_keeps_its_inherited_color_over_the_shape_style() {
    assert_eq!(
        styled_run_color(r#"<p:ph type="body" idx="1"/>"#, "", ""),
        "#000000"
    );
}
