//! `p:pic`: the bitmap, its crop, corrections and link. Its frame is painted by the shape code.

use std::collections::HashMap;

use serde::Serialize;

use crate::pptx::media::{PptxImage, PptxSrcRect};
use crate::pptx::paint_types::{PptxPictureBrush, PptxShapeLink, PptxSides};
use crate::pptx::shapes_geom::{BoxPt, DEFAULT_BOX, read_box_from_xfrm};
use crate::pptx::text::run::link;
use crate::pptx::text::xml::{attr, attrs, body, child, children};
use crate::pptx::theme::PptxThemeColors;
use crate::pptx::theme::color::{percent, resolve_drawing_color};
use crate::pptx::theme::fill::{parse_picture_tile, sides};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

/// A color of a recoloring effect, in bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PptxPaintColor {
    pub rgb: [u8; 3],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alpha: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PptxPictureEffect {
    Gray,
    Lum {
        bright: f64,
        contrast: f64,
    },
    Duo {
        low: [u8; 3],
        high: [u8; 3],
    },
    #[serde(rename_all = "camelCase")]
    Change {
        from: PptxPaintColor,
        to: PptxPaintColor,
        use_alpha: bool,
    },
    Replace {
        to: PptxPaintColor,
    },
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn byte(value: &str) -> Option<u8> {
    let v = value.trim().parse::<f64>().ok()?;
    Some(v.round().clamp(0.0, 255.0) as u8)
}

fn paint_color(xml: &str, theme: &PptxThemeColors) -> Option<PptxPaintColor> {
    let css = resolve_drawing_color(xml, theme)?;
    if let Some(rest) = css.strip_prefix("rgba(") {
        let mut parts = rest.strip_suffix(')')?.split(',');
        let rgb = [
            byte(parts.next()?)?,
            byte(parts.next()?)?,
            byte(parts.next()?)?,
        ];
        let alpha = parts.next()?.trim().parse::<f64>().ok()? * 255.0;
        return Some(PptxPaintColor {
            rgb,
            alpha: byte(&alpha.to_string()),
        });
    }
    let value = u32::from_str_radix(css.strip_prefix('#')?, 16).ok()?;
    let [_, r, g, b] = value.to_be_bytes();
    Some(PptxPaintColor {
        rgb: [r, g, b],
        alpha: None,
    })
}

fn opaque(xml: &str, theme: &PptxThemeColors) -> Option<[u8; 3]> {
    paint_color(xml, theme)
        .filter(|c| c.alpha.is_none())
        .map(|c| c.rgb)
}

fn signed(element: &str, key: &str) -> f64 {
    percent(find_attr(attrs(element), key))
        .unwrap_or(0.0)
        .clamp(-1.0, 1.0)
}

fn effect(name: &str, node: &str, theme: &PptxThemeColors) -> Option<PptxPictureEffect> {
    Some(match name {
        "grayscl" => PptxPictureEffect::Gray,
        "lum" => PptxPictureEffect::Lum {
            bright: signed(node, "bright"),
            contrast: signed(node, "contrast"),
        },
        "clrChange" => {
            let color = |tag| paint_color(body(child(body(node), tag)?), theme);
            PptxPictureEffect::Change {
                from: color("clrFrom")?,
                to: color("clrTo")?,
                use_alpha: !matches!(find_attr(attrs(node), "useA"), Some("0" | "false")),
            }
        }
        "clrRepl" => PptxPictureEffect::Replace {
            to: paint_color(body(node), theme)?,
        },
        "duotone" => {
            let mut colors = children(body(node)).into_iter().map(|c| opaque(c.1, theme));
            PptxPictureEffect::Duo {
                low: colors.next()??,
                high: colors.next()??,
            }
        }
        _ => return None,
    })
}

/// The `a:stretch/a:fillRect` of a `blipFill`, when it moves a side.
fn fill_rect(blip_fill: &str) -> Option<PptxSides> {
    let rect = child(body(child(blip_fill, "stretch")?), "fillRect")?;
    Some(sides(rect, 0.0)).filter(moved)
}

fn moved(s: &PptxSides) -> bool {
    [s.l, s.t, s.r, s.b].iter().any(|v| *v != 0.0)
}

fn src_rect(blip_fill: &str) -> Option<PptxSides> {
    let rect = sides(child(blip_fill, "srcRect")?, 0.0);
    Some(rect).filter(|r| moved(r) && r.l + r.r < 1.0 && r.t + r.b < 1.0)
}

fn opacity(blip_fill: &str) -> Option<f64> {
    let alpha = find_tag_blocks(blip_fill, "alphaModFix")
        .into_iter()
        .next()?;
    find_attr(attrs(alpha), "amt")
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map(|v| (v / 100_000.0).clamp(0.0, 1.0))
}

/// The embedded target of the blip in `blip_fill`; linked pictures are never loaded.
fn embedded<'a>(blip_fill: &str, rels: &'a HashMap<String, SheetRel>) -> Option<&'a str> {
    let id = attr(child(blip_fill, "blip")?, "r:embed")?;
    rels.get(&id)
        .filter(|r| !r.is_external)
        .map(|r| r.target.as_str())
}

/// The picture painted under the foreground bitmap, stated among the shape properties.
fn brush(properties: &str, rels: &HashMap<String, SheetRel>) -> Option<PptxPictureBrush> {
    let element = child(properties, "blipFill")?;
    let inner = body(element);
    Some(PptxPictureBrush {
        path: embedded(inner, rels)?.to_string(),
        tile: parse_picture_tile(element),
        src_rect: src_rect(inner),
        fill_rect: fill_rect(inner),
        opacity: opacity(inner),
    })
}

/// The frame of a missing picture keeps its description as its label.
fn unavailable(non_visual: &str) -> String {
    let label = ["descr", "name"]
        .iter()
        .find_map(|key| attr(non_visual, key).filter(|v| !v.is_empty()))
        .unwrap_or_default();
    let label: String = label
        .replace(['\\', '/', ':'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(160)
        .collect();
    let label = if label.is_empty() { "Picture" } else { &label };
    format!("pptx-image-unavailable:/{label}")
}

fn shape_link(non_visual: &str, rels: &HashMap<String, SheetRel>) -> PptxShapeLink {
    let found = link(body(non_visual), rels);
    PptxShapeLink {
        tooltip: found.tooltip,
        hyperlink: found.hyperlink,
        dest_slide_path: found.dest_slide_path,
        dest_slide_index: None,
    }
}

/// The picture of the content of a `p:pic`, and the box it states itself.
pub(crate) fn parse_pic(
    pic_body: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) -> Option<(BoxPt, PptxImage)> {
    let properties = child(pic_body, "spPr").map_or("", body);
    let raw_box = child(properties, "xfrm")
        .and_then(|x| read_box_from_xfrm(body(x)))
        .unwrap_or(DEFAULT_BOX);
    let foreground = body(child(pic_body, "blipFill")?);
    let blip = child(foreground, "blip")?;
    let non_visual = find_tag_blocks(pic_body, "cNvPr")
        .into_iter()
        .next()
        .unwrap_or("<p:cNvPr/>");
    let media_path = embedded(foreground, rels)
        .filter(|t| !t.contains("://"))
        .map_or_else(|| unavailable(non_visual), str::to_string);
    let corrections: Vec<_> = children(body(blip))
        .into_iter()
        .filter_map(|(name, node)| effect(name, node, theme))
        .collect();
    Some((
        raw_box,
        PptxImage {
            x: raw_box.x,
            y: raw_box.y,
            width: raw_box.w,
            height: raw_box.h,
            media_path,
            src_rect: src_rect(foreground).map(|s| PptxSrcRect {
                l: s.l,
                t: s.t,
                r: s.r,
                b: s.b,
            }),
            opacity: opacity(foreground),
            corrections: (!corrections.is_empty()).then_some(corrections),
            fill_rect: fill_rect(foreground),
            fill_image: brush(properties, rels),
            link: shape_link(non_visual, rels),
            ..PptxImage::default()
        },
    ))
}
