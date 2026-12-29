//! What every Office part gets before it is parsed (#3939).

use vellum_core::xlsx::xml_normalize::normalize_office_xml;
use vellum_core::xml_stream::attr_value;

fn normalized(xml: &str) -> String {
    normalize_office_xml(xml.to_string())
}

#[test]
fn cdata_becomes_character_data() {
    assert_eq!(
        normalized("<t><![CDATA[a<b & c>d]]></t>"),
        "<t>a&lt;b &amp; c&gt;d</t>"
    );
    // Not inside a comment.
    let commented = "<a><!-- <![CDATA[x]]> --></a>";
    assert_eq!(normalized(commented), commented);
}

#[test]
fn other_prefixes_are_written_as_the_usual_ones() {
    let w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    let got = normalized(&format!(
        r#"<x:document xmlns:x="{w}"><x:p x:val="1" id="2"/></x:document>"#
    ));
    assert_eq!(
        got,
        format!(r#"<w:document xmlns:w="{w}" xmlns:x="{w}"><w:p w:val="1" id="2"/></w:document>"#)
    );
    // A default namespace, and a scope that ends.
    let a = "http://purl.oclc.org/ooxml/drawingml/main";
    let got = normalized(&format!(r#"<r><t xmlns="{a}"><u/></t><u/></r>"#));
    assert_eq!(
        got,
        format!(r#"<r><a:t xmlns:a="{a}" xmlns="{a}"><a:u/></a:t><u/></r>"#)
    );
}

#[test]
fn ordinary_and_broken_parts_stay_as_written() {
    for xml in [
        r#"<w:a xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>"#,
        r#"<x:a xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></x:b>"#,
        "<a><![CDATA[never ends",
    ] {
        assert_eq!(normalized(xml), xml);
    }
}

#[test]
fn attribute_values_can_be_read_decoded() {
    assert_eq!(
        attr_value(r#"w:name="A &amp;amp; B""#, "name").as_deref(),
        Some("A &amp; B")
    );
}
