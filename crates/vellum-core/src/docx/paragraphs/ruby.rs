//! Phonetic guides: a base text with its reading above (#2495).

use crate::docx::styles::{DocxStyleDef, parse_rpr_style, run_style};
use crate::docx::types::{DocxRuby, DocxRunStyle};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::{find_tag_blocks, tags};
use crate::xml_stream::{InvalidXmlCharPolicy, attr_value, decode_xml_entities};

use super::child_body;

fn text_of(xml: &str) -> String {
    let parts = find_tag_blocks(xml, "t");
    let text = parts.into_iter().map(|t| split_block(t).1);
    text.map(|raw| decode_xml_entities(raw, InvalidXmlCharPolicy::Strip))
        .collect()
}

/// The text and the style of a `w:ruby` element.
pub(super) fn parse_ruby(
    body: &str,
    def: &DocxStyleDef,
    outer: &DocxRunStyle,
) -> (String, DocxRunStyle) {
    let (base, reading) = (child_body(body, "rubyBase"), child_body(body, "rt"));
    let mut own = def.clone();
    let mut style = outer.clone();
    let base_rpr = child_body(base, "rPr");
    if !base_rpr.is_empty() {
        own.apply_rpr_over(&parse_rpr_style(base_rpr));
        style = DocxRunStyle {
            direction_override: outer.direction_override.clone(),
            ..run_style(&own)
        };
    }
    let (text, annotation) = (text_of(base), text_of(reading));
    if text.is_empty() || annotation.is_empty() {
        let only = if text.is_empty() { annotation } else { text };
        return (only, style);
    }
    let props = child_body(body, "rubyPr");
    let half_points = |name: &str, fallback: f64| {
        let value = tags(props)
            .find(|(_, tag)| tag.name == name)
            .and_then(|(_, tag)| attr_value(tag.attrs, "w:val")?.parse::<f64>().ok());
        value
            .filter(|v| v.is_finite() && *v > 0.0)
            .map_or(fallback, |v| (v / 2.0).min(style.font_size * 3.0))
    };
    own.font_size = Some(style.font_size / 2.0);
    own.apply_rpr_over(&parse_rpr_style(child_body(reading, "rPr")));
    let small = run_style(&own);
    let ruby = DocxRuby {
        text: annotation,
        font_size: half_points("w:hps", small.font_size),
        raise: half_points("w:hpsRaise", style.font_size + 1.0),
        color: small.color,
        font_family: small.font_family,
    };
    style.ruby = Some(ruby);
    (text, style)
}
