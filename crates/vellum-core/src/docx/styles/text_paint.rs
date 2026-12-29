//! Word 2010 text effects: solid and gradient fills and glow (#2491, #3720).

use serde::Serialize;

use crate::docx::styles::normalize_hex;
use crate::docx::styles::w_attr;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

const MAX_STOPS: usize = 16;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DocxTextGradientStop {
    pub at: f64,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DocxTextGradient {
    pub stops: Vec<DocxTextGradientStop>,
    pub angle: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxGlow {
    pub color: String,
    pub radius_pt: f64,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct TextPaint {
    pub fill: Option<String>,
    pub gradient: Option<DocxTextGradient>,
    pub glow: Option<DocxGlow>,
}

/// The first element with this exact qualified name, as attributes and body.
pub(crate) fn block<'a>(xml: &'a str, name: &str) -> Option<(&'a str, &'a str)> {
    let local = name.rsplit(':').next().unwrap_or(name);
    let open = format!("<{name}");
    find_tag_blocks(xml, local)
        .into_iter()
        .find(|b| {
            b.strip_prefix(open.as_str())
                .is_some_and(|rest| rest.starts_with([' ', '>', '/', '\t', '\r', '\n']))
        })
        .map(split_block)
}

fn number(attrs: &str, key: &str) -> Option<f64> {
    match find_attr(attrs, key) {
        Some(raw) => raw.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        None => Some(0.0),
    }
}

/// The colour of a stop, with `w14:alpha`, a transparency, as two more hex digits.
fn effect_color(xml: &str) -> Option<String> {
    let (attrs, body) = block(xml, "w14:srgbClr")?;
    let color = w_attr(attrs, "val")
        .or_else(|| find_attr(attrs, "w14:val"))
        .and_then(normalize_hex)?;
    let alpha = block(body, "w14:alpha").map_or("", |b| b.0);
    let thinned = number(alpha, "w14:val").unwrap_or(0.0) / 100_000.0;
    if thinned <= 0.0 || thinned > 1.0 {
        return Some(color);
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let opacity = ((1.0 - thinned) * 255.0).round() as u8;
    Some(format!("{color}{opacity:02x}"))
}

fn parse_gradient(fill: &str) -> Option<DocxTextGradient> {
    let body = block(fill, "w14:gradFill")?.1;
    let stops: Vec<_> = find_tag_blocks(body, "gs")
        .into_iter()
        .take(MAX_STOPS)
        .filter_map(|stop| {
            let (attrs, body) = split_block(stop);
            let at = number(attrs, "w14:pos")? / 100_000.0;
            (0.0..=1.0)
                .contains(&at)
                .then(|| effect_color(body).map(|color| DocxTextGradientStop { at, color }))?
        })
        .collect();
    let lin = block(body, "w14:lin").map_or("", |b| b.0);
    let angle = number(lin, "w14:ang").unwrap_or(0.0) / 60_000.0;
    (stops.len() >= 2).then_some(DocxTextGradient { stops, angle })
}

pub(crate) fn parse_text_paint(rpr: &str) -> TextPaint {
    if !rpr.contains("w14:") {
        return TextPaint::default();
    }
    let fill = block(rpr, "w14:textFill").map(|b| b.1);
    let glow = block(rpr, "w14:glow").and_then(|(attrs, body)| {
        Some(DocxGlow {
            color: effect_color(body)?,
            radius_pt: number(attrs, "w14:rad").unwrap_or(0.0) / 12_700.0,
        })
    });
    TextPaint {
        // A gradient is shown in its first colour where only one can be drawn.
        fill: fill.and_then(|xml| {
            let paint = block(xml, "w14:solidFill").or_else(|| block(xml, "w14:gradFill"))?;
            effect_color(paint.1)
        }),
        gradient: fill.and_then(parse_gradient),
        glow,
    }
}
