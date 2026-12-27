use vellum_core::{
    InvalidXmlCharPolicy, MAX_XML_ENTITY_EXPANSIONS, MAX_XML_ENTITY_LEN, XmlStreamError,
    decode_entities_bounded, decode_xml_entities, decode_xml_entities_with_stats, import_xfdf,
    office::{OfficeBlock, parse_docx_xml, parse_hwpx_xml},
};

#[test]
fn bounds_entity_search_window_and_preserves_unparseable_sequences() {
    let over_named = format!("&{};", "a".repeat(MAX_XML_ENTITY_LEN + 1));
    let over_dec = format!("&#{};", "1".repeat(MAX_XML_ENTITY_LEN));
    let over_hex = format!("&#x{};", "f".repeat(MAX_XML_ENTITY_LEN));
    assert_eq!(
        decode_xml_entities(&over_named, InvalidXmlCharPolicy::Strip),
        over_named
    );
    assert_eq!(
        decode_xml_entities(&over_dec, InvalidXmlCharPolicy::Strip),
        over_dec
    );
    assert_eq!(
        decode_xml_entities(&over_hex, InvalidXmlCharPolicy::Strip),
        over_hex
    );

    let malformed = "&bogus; &#; &#x; &#+65; &#xZZ; &#9999999999; A & B && &";
    assert_eq!(
        decode_xml_entities(malformed, InvalidXmlCharPolicy::KeepLiteral),
        malformed
    );
    assert_eq!(
        decode_xml_entities(malformed, InvalidXmlCharPolicy::Strip),
        malformed
    );

    let trailing = format!("&{};", "z".repeat(4_000));
    let (decoded, scanned) =
        decode_xml_entities_with_stats(&trailing, None, InvalidXmlCharPolicy::KeepLiteral)
            .expect("decode");
    assert_eq!(decoded, trailing);
    assert!(scanned <= trailing.len() + MAX_XML_ENTITY_LEN + 2);
}

#[test]
fn decodes_valid_entities_once_across_shared_office_and_xfdf_paths() {
    // Single-pass guarantee: `&amp;#x2605;` must NOT double-decode to `★`.
    let hwpx = "<hs:sec><hp:p><hp:run><hp:t>&amp;#x2605; &amp; &#xD55C;&#44544; &lt;ok&gt; &amp; &bad;</hp:t></hp:run></hp:p></hs:sec>";
    let hwpx_ir = parse_hwpx_xml("t.hwpx", hwpx);
    assert_eq!(
        hwpx_ir.pages[0].blocks[0],
        OfficeBlock::Paragraph {
            text: "&#x2605; & 한글 <ok> & &bad;".to_string(),
        }
    );

    let docx = "<w:document><w:body><w:p><w:r><w:t>&amp;#65; &#x2605; A &amp; B</w:t></w:r></w:p></w:body></w:document>";
    let docx_ir = parse_docx_xml("t.docx", docx);
    assert_eq!(
        docx_ir.pages[0].blocks[0],
        OfficeBlock::Paragraph {
            text: "&#65; ★ A & B".to_string(),
        }
    );

    let xfdf = r#"<xfdf><annots><text page="0" rect="0.1,0.1,0.2,0.2"><contents>&amp;#x2605; &#xAC00; &bad;</contents></text></annots></xfdf>"#;
    let annots = import_xfdf(xfdf).expect("xfdf");
    assert_eq!(annots.len(), 1);
    let text = match &annots[0].kind {
        vellum_core::AnnotationKind::Note { contents } => contents.as_str(),
        _ => "",
    };
    assert_eq!(text, "&#x2605; 가 &bad;");

    let mut budget = 0;
    assert_eq!(
        decode_entities_bounded("&amp;#x2605; &#x2605; &#0;", &mut budget).expect("bounded"),
        "&#x2605; ★ &#0;"
    );
    assert_eq!(budget, 2);

    let mut overflow = MAX_XML_ENTITY_EXPANSIONS;
    assert_eq!(
        decode_entities_bounded("&amp;", &mut overflow),
        Err(XmlStreamError::EntityLimitExceeded(
            MAX_XML_ENTITY_EXPANSIONS
        ))
    );
}

#[test]
fn entity_decoder_work_scales_linearly_on_malformed_inputs() {
    let n = 4_000usize;
    let over_len = format!("&#{};", "9".repeat(MAX_XML_ENTITY_LEN + 4));
    let patterns: Vec<(String, String)> = vec![
        ("&".repeat(n), "&".repeat(n * 2)),
        ("&#".repeat(n), "&#".repeat(n * 2)),
        ("&bogus".repeat(n), "&bogus".repeat(n * 2)),
        (over_len.repeat(n / 4), over_len.repeat(n / 2)),
    ];

    for (small, large) in patterns {
        let (_, s1) =
            decode_xml_entities_with_stats(&small, None, InvalidXmlCharPolicy::KeepLiteral)
                .expect("small");
        let (_, s2) =
            decode_xml_entities_with_stats(&large, None, InvalidXmlCharPolicy::KeepLiteral)
                .expect("large");
        assert!(
            s2 * 100 >= s1 * 195 && s2 * 100 <= s1 * 205,
            "expected linear 2x ratio within [1.95, 2.05], got {s1} -> {s2}"
        );
    }
}
