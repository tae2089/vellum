//! Slide text read the way the TypeScript parser read it (#3930).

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
