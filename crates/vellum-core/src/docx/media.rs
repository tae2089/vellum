//! DOCX inline/floating images, charts (`c:chart`), OMML math (`m:oMath`), and ruby (`w:ruby`) (#3893).

use std::collections::HashMap;

use crate::docx::inline_types::{DocxPictureBorder, DocxPictureCrop};
use crate::docx::shapes::parse_anchor;
use crate::docx::styles::normalize_hex;
use crate::docx::types::{DocxBlock, DocxImageBlock, DocxPictureStyle, DocxRun};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::{SheetRel, is_safe_external_url};
use crate::xml_stream::find_attr;

const EMU_PER_PT: f64 = 12_700.0;

fn parse_emu_pt(attrs: &str, key: &str) -> Option<f64> {
    find_attr(attrs, key)
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| v / EMU_PER_PT)
}

fn first_attrs<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    find_tag_blocks(xml, name)
        .first()
        .map(|tag| split_block(tag).0)
}

fn finite_attr(attrs: &str, key: &str) -> Option<f64> {
    find_attr(attrs, key)?
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
}

pub(crate) fn drawing_is_hidden(xml: &str) -> bool {
    first_attrs(xml, "docPr")
        .and_then(|attrs| find_attr(attrs, "hidden"))
        .is_some_and(|value| matches!(value, "1" | "true" | "on"))
}

fn parse_picture_crop(xml: &str) -> Option<DocxPictureCrop> {
    let attrs = first_attrs(xml, "srcRect")?;
    let read = |key| finite_attr(attrs, key).unwrap_or(0.0) / 100_000.0;
    let (l, t, r, b) = (read("l"), read("t"), read("r"), read("b"));
    (l + r < 1.0 && t + b < 1.0 && [l, t, r, b].iter().any(|n| *n != 0.0))
        .then_some(DocxPictureCrop { l, t, r, b })
}

fn parse_picture_border(props: &str) -> Option<DocxPictureBorder> {
    let (attrs, body) = find_tag_blocks(props, "ln")
        .first()
        .map(|tag| split_block(tag))?;
    if !find_tag_blocks(body, "noFill").is_empty() {
        return None;
    }
    let color = first_attrs(body, "srgbClr")
        .and_then(|color| find_attr(color, "val"))
        .and_then(normalize_hex)
        .unwrap_or_else(|| "#000000".to_string());
    let width = find_attr(attrs, "w").map_or(9525.0 / EMU_PER_PT, |_| {
        parse_emu_pt(attrs, "w").unwrap_or(1.0)
    });
    Some(DocxPictureBorder { color, width })
}

fn parse_picture_style(xml: &str, rels: &HashMap<String, SheetRel>) -> DocxPictureStyle {
    let props = find_tag_blocks(xml, "spPr")
        .first()
        .map_or("", |tag| split_block(tag).1);
    let xfrm = first_attrs(props, "xfrm").unwrap_or("");
    let flag = |key| matches!(find_attr(xfrm, key), Some("1" | "true"));
    let href = first_attrs(xml, "hlinkClick")
        .and_then(|attrs| find_attr(attrs, "r:id"))
        .and_then(|id| rels.get(id))
        .map(|rel| &rel.target)
        .filter(|target| is_safe_external_url(target))
        .cloned();
    DocxPictureStyle {
        gray: !find_tag_blocks(xml, "grayscl").is_empty(),
        href,
        rot: finite_attr(xfrm, "rot")
            .filter(|n| *n != 0.0)
            .map(|n| n / 60_000.0),
        flip_h: flag("flipH"),
        flip_v: flag("flipV"),
        opacity: first_attrs(xml, "alphaModFix")
            .and_then(|attrs| finite_attr(attrs, "amt"))
            .filter(|n| *n < 100_000.0)
            .map(|n| n.max(0.0) / 100_000.0),
        crop: parse_picture_crop(xml),
        border: parse_picture_border(props),
    }
}

pub(crate) fn parse_picture(xml: &str, rels: &HashMap<String, SheetRel>) -> Option<DocxImageBlock> {
    let blip_attrs = first_attrs(xml, "blip")?;
    if drawing_is_hidden(xml) {
        return None;
    }
    let rid = find_attr(blip_attrs, "r:embed").or_else(|| find_attr(blip_attrs, "embed"));
    let media_path = if let Some(rid) = rid.filter(|id| !id.is_empty()) {
        rels.get(rid).filter(|r| !r.is_external).map_or_else(
            || "missing-image".to_string(),
            |r| r.target.trim_start_matches('/').to_string(),
        )
    } else {
        find_attr(blip_attrs, "r:link").filter(|link| !link.is_empty())?;
        "linked-image".to_string()
    };
    let extent = first_attrs(xml, "extent").unwrap_or("");
    let anchor = parse_anchor(xml);
    Some(DocxImageBlock {
        kind: "image",
        media_path,
        width_pt: parse_emu_pt(extent, "cx").unwrap_or(180.0),
        height_pt: parse_emu_pt(extent, "cy").unwrap_or(110.0),
        alt: first_attrs(xml, "docPr")
            .and_then(|attrs| find_attr(attrs, "descr"))
            .map(str::to_string),
        floating: anchor.as_ref().map(|_| true),
        anchor,
        align: None,
        picture_style: Some(parse_picture_style(xml, rels)),
        keep_inline: false,
    })
}

pub(crate) fn parse_drawing_image(
    r_body: &str,
    rels: &HashMap<String, SheetRel>,
) -> Option<DocxImageBlock> {
    let drawing = find_tag_blocks(r_body, "drawing").into_iter().next()?;
    let xml = split_block(drawing).1;
    let mut picture = parse_picture(xml, rels)?;
    picture.keep_inline = picture.anchor.is_none() && !find_tag_blocks(xml, "inline").is_empty();
    Some(picture)
}

fn parse_css_len_pt(style: &str, prop: &str) -> Option<f64> {
    let lower = style.to_ascii_lowercase();
    let needle = format!("{prop}:");
    let mut rest = &lower[..];
    while let Some(pos) = rest.find(&needle) {
        let prev_ok = pos == 0 || matches!(rest.as_bytes()[pos - 1], b';' | b' ' | b'\t' | b'\n');
        let after = rest[pos + needle.len()..].trim_start();
        if prev_ok {
            let end = after
                .find(|c: char| !c.is_ascii_digit() && c != '.')
                .unwrap_or(after.len());
            let num = after[..end].parse::<f64>().ok()?;
            let unit = after[end..].trim_start();
            return Some(if unit.starts_with("in") {
                num * 72.0
            } else if unit.starts_with("px") {
                num * 0.75
            } else if unit.starts_with("cm") {
                num * 28.346_456_7
            } else if unit.starts_with("mm") {
                num * 2.834_645_67
            } else {
                num
            });
        }
        rest = after;
    }
    None
}

pub(crate) fn parse_vml_image(
    xml: &str,
    rels: &HashMap<String, SheetRel>,
) -> Option<DocxImageBlock> {
    let img = find_tag_blocks(xml, "imagedata").into_iter().next()?;
    let ia = split_block(img).0;
    let rid = find_attr(ia, "r:id")
        .or_else(|| find_attr(ia, "o:relid"))
        .or_else(|| find_attr(ia, "id"))?;
    let rel = rels.get(rid).filter(|r| !r.is_external)?;
    let (width_pt, height_pt) = find_tag_blocks(xml, "shape")
        .into_iter()
        .next()
        .and_then(|sh| find_attr(split_block(sh).0, "style"))
        .map_or((100.0, 60.0), |st| {
            (
                parse_css_len_pt(st, "width").unwrap_or(100.0),
                parse_css_len_pt(st, "height").unwrap_or(60.0),
            )
        });
    Some(DocxImageBlock {
        kind: "image",
        media_path: rel.target.trim_start_matches('/').to_string(),
        width_pt,
        height_pt,
        alt: None,
        floating: None,
        anchor: None,
        align: None,
        picture_style: None,
        keep_inline: true,
    })
}

/// Reads the parts of the charts; one whose part is missing is left out.
pub(crate) fn read_charts(
    blocks: &mut Vec<DocxBlock>,
    read: &mut dyn FnMut(&str) -> Option<String>,
) {
    blocks.retain_mut(|block| {
        let DocxBlock::Chart(chart) = block else {
            return true;
        };
        let xml = chart.chart_path.as_deref().and_then(&mut *read);
        chart.chart_xml = xml.unwrap_or_default();
        !chart.chart_xml.is_empty()
    });
}

pub(crate) fn collect_media_paths_from_runs(runs: &[DocxRun], out: &mut Vec<String>) {
    for r in runs {
        if let Some(crate::docx::types::DocxInlineMedia::Image(img)) = &r.style.inline {
            out.push(img.media_path.clone());
        }
    }
}
