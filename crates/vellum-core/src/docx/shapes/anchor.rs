use serde::Serialize;

use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::{find_tag_blocks, tags};
use crate::xml_stream::{find_attr, local_name};

use super::EMU_PER_PT;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxAnchorVertical {
    pub relative: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    pub offset: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxAnchor {
    pub relative: String,
    pub align: String,
    pub offset: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vertical: Option<DocxAnchorVertical>,
    pub wrap: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wrap_text: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline: Option<Vec<[f64; 2]>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub through: bool,
    pub behind: bool,
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
}

fn emu_pt(raw: Option<&str>, fallback: f64) -> f64 {
    raw.and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map_or(fallback, |v| v / EMU_PER_PT)
}

fn anchor_wrap_side(xml: &str) -> Option<&'static str> {
    let value = tags(xml)
        .filter(|(_, tag)| !tag.closing)
        .find(|(_, tag)| {
            matches!(
                local_name(tag.name),
                "wrapSquare" | "wrapTight" | "wrapThrough"
            )
        })
        .and_then(|(_, tag)| find_attr(tag.attrs, "wrapText"))?;
    match value {
        "bothSides" => Some("bothSides"),
        "left" => Some("left"),
        "right" => Some("right"),
        "largest" => Some("largest"),
        _ => None,
    }
}

fn anchor_outline(xml: &str) -> (Option<Vec<[f64; 2]>>, bool) {
    let through = find_tag_blocks(xml, "wrapThrough").into_iter().next();
    let wrap = through.or_else(|| find_tag_blocks(xml, "wrapTight").into_iter().next());
    let Some(polygon) = wrap.and_then(|xml| find_tag_blocks(xml, "wrapPolygon").into_iter().next())
    else {
        return (None, false);
    };
    let points: Vec<_> = tags(polygon)
        .filter(|(_, tag)| !tag.closing && matches!(local_name(tag.name), "start" | "lineTo"))
        .map(|(_, tag)| {
            let coord = |key| {
                find_attr(tag.attrs, key)
                    .and_then(|value| value.parse::<f64>().ok())
                    .filter(|value| value.is_finite())
                    .unwrap_or(0.0)
                    / 21_600.0
            };
            [coord("x"), coord("y")]
        })
        .collect();
    if points.len() >= 3 {
        (Some(points), through.is_some())
    } else {
        (None, false)
    }
}

pub(crate) fn parse_anchor(xml: &str) -> Option<DocxAnchor> {
    let anc = find_tag_blocks(xml, "anchor").into_iter().next()?;
    let (anc_attrs, anc_body) = split_block(anc);
    let pos_h = find_tag_blocks(anc_body, "positionH").into_iter().next();
    let (h_attrs, h_body) = pos_h.map_or(("", ""), split_block);
    let h_offset_blk = find_tag_blocks(h_body, "posOffset").into_iter().next();
    let h_align = find_tag_blocks(h_body, "align")
        .into_iter()
        .next()
        .map_or_else(
            || {
                if h_offset_blk.is_some() {
                    "offset".to_string()
                } else {
                    "right".to_string()
                }
            },
            |b| split_block(b).1.trim().to_string(),
        );
    let h_offset = h_offset_blk.map_or(0.0, |b| emu_pt(Some(split_block(b).1.trim()), 0.0));
    let vertical = find_tag_blocks(anc_body, "positionV")
        .into_iter()
        .next()
        .map(|v| {
            let (va, vb) = split_block(v);
            let align = find_tag_blocks(vb, "align")
                .into_iter()
                .next()
                .map(|b| split_block(b).1.trim().to_string())
                .filter(|s| !s.is_empty());
            let offset = find_tag_blocks(vb, "posOffset")
                .into_iter()
                .next()
                .map_or(0.0, |b| emu_pt(Some(split_block(b).1.trim()), 0.0));
            DocxAnchorVertical {
                relative: find_attr(va, "relativeFrom")
                    .unwrap_or("paragraph")
                    .to_string(),
                align,
                offset,
            }
        });
    let wrap = if anc_body.contains("wrapNone") {
        "none"
    } else if anc_body.contains("wrapTopAndBottom") {
        "topBottom"
    } else {
        "square"
    };
    let (outline, through) = anchor_outline(anc_body);
    let behind =
        find_attr(anc_attrs, "behindDoc").is_some_and(|v| matches!(v, "1" | "true" | "on"));
    Some(DocxAnchor {
        relative: find_attr(h_attrs, "relativeFrom")
            .unwrap_or("column")
            .to_string(),
        align: h_align,
        offset: h_offset,
        vertical,
        wrap,
        wrap_text: anchor_wrap_side(anc_body),
        outline,
        through,
        behind,
        left: emu_pt(find_attr(anc_attrs, "distL"), 10.0),
        right: emu_pt(find_attr(anc_attrs, "distR"), 10.0),
        top: emu_pt(find_attr(anc_attrs, "distT"), 0.0),
        bottom: emu_pt(find_attr(anc_attrs, "distB"), 6.0),
    })
}
