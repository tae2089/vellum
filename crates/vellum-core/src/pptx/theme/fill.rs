//! Gradient fills and picture tiles.

use crate::pptx::paint_types::{PptxGradientPath, PptxSides};
use crate::pptx::slide_types::PptxPictureTile;
use crate::pptx::theme::color::{percent, resolve_drawing_color};
use crate::pptx::theme::{PptxThemeColors, split_block};
use crate::pptx::types::{PptxGradientFill, PptxGradientStop};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

fn first<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    find_tag_blocks(xml, name).into_iter().next()
}

/// The four sides of `element`, `missing` where one is not written.
pub(crate) fn sides(element: &str, missing: f64) -> PptxSides {
    let attrs = split_block(element).0;
    let [l, t, r, b] =
        ["l", "t", "r", "b"].map(|s| percent(find_attr(attrs, s)).unwrap_or(missing));
    PptxSides { l, t, r, b }
}

fn flip(attrs: &str) -> Option<String> {
    find_attr(attrs, "flip")
        .filter(|v| matches!(*v, "x" | "y" | "xy"))
        .map(str::to_string)
}

fn path(body: &str) -> Option<PptxGradientPath> {
    let node = first(body, "path")?;
    let kind = match find_attr(split_block(node).0, "path")? {
        "circle" => "circle",
        "rect" => "rect",
        _ => return None,
    };
    let sides = first(split_block(node).1, "fillToRect")
        .map_or_else(|| sides("<a/>", 0.5), |rect| sides(rect, 0.5));
    Some(PptxGradientPath { kind, sides })
}

/// An `a:gradFill` element with its stops, direction, path and tiling (#1456).
#[must_use]
pub fn parse_gradient_fill(grad_xml: &str, theme: &PptxThemeColors) -> Option<PptxGradientFill> {
    let (header, body) = split_block(grad_xml);
    let mut stops: Vec<PptxGradientStop> = find_tag_blocks(body, "gs")
        .into_iter()
        .filter_map(|gs| {
            let (attrs, inner) = split_block(gs);
            let pos = percent(find_attr(attrs, "pos"))
                .unwrap_or(0.0)
                .clamp(0.0, 1.0);
            resolve_drawing_color(inner, theme).map(|color| PptxGradientStop { pos, color })
        })
        .collect();
    if stops.is_empty() {
        return None;
    }
    stops.sort_by(|a, b| a.pos.total_cmp(&b.pos));
    let angle_deg = first(body, "lin")
        .and_then(|l| find_attr(split_block(l).0, "ang"))
        .and_then(|a| a.parse::<f64>().ok())
        .filter(|a| a.is_finite())
        .map_or(0.0, |a| a / 60_000.0);
    let tile_rect = first(body, "tileRect")
        .map(|rect| sides(rect, 0.0))
        .filter(|r| {
            [r.l, r.t, r.r, r.b].iter().any(|v| *v != 0.0) && r.l + r.r < 1.0 && r.t + r.b < 1.0
        });
    Some(PptxGradientFill {
        angle_deg,
        stops,
        path: path(body),
        tile_rect,
        flip: flip(header),
        rot_with_shape: matches!(find_attr(header, "rotWithShape"), Some("0" | "false"))
            .then_some(false),
        ..PptxGradientFill::default()
    })
}

/// The `a:tile` of a `blipFill`.
#[must_use]
pub fn parse_picture_tile(blip_fill: &str) -> Option<PptxPictureTile> {
    let attrs = split_block(first(blip_fill, "tile")?).0;
    let scale = |key| {
        percent(find_attr(attrs, key))
            .filter(|v| *v > 0.0)
            .unwrap_or(1.0)
    };
    let offset = |key| {
        find_attr(attrs, key)
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .map_or(0.0, |v| v / 12_700.0)
    };
    let alignment = find_attr(attrs, "algn")
        .filter(|a| ["tl", "t", "tr", "l", "ctr", "r", "bl", "b", "br"].contains(a))
        .unwrap_or("tl")
        .to_string();
    Some(PptxPictureTile {
        scale_x: scale("sx"),
        scale_y: scale("sy"),
        offset_x: offset("tx"),
        offset_y: offset("ty"),
        alignment,
        flip: flip(attrs),
    })
}
