//! DOCX inline/floating images, charts (`c:chart`), OMML math (`m:oMath`), and ruby (`w:ruby`) (#3893).

use std::collections::HashMap;

use crate::docx::inline_types::{DocxPictureBorder, DocxPictureCrop};
use crate::docx::shapes::parse_anchor;
use crate::docx::styles::normalize_hex;
use crate::docx::table_types::DocxCellMediaBlock;
use crate::docx::types::{DocxBlock, DocxImageBlock, DocxPictureStyle, DocxRun};
use crate::docx::types::{DocxChartRef, DocxTable};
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
        .and_then(|rel| {
            let target = rel.target.as_str();
            if is_safe_external_url(target) {
                Some(target)
            } else if !rel.is_external {
                // Relationship paths are canonicalized relative to their part. A fragment refers
                // to the current document, so it must not retain the prepended part directory.
                target
                    .rsplit('/')
                    .next()
                    .filter(|part| part.starts_with('#') && part.len() > 1)
            } else {
                None
            }
        })
        .map(str::to_string);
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

fn css_value<'a>(style: &'a str, prop: &str) -> Option<&'a str> {
    style
        .split(';')
        .filter_map(|item| item.split_once(':'))
        .find_map(|(key, value)| key.trim().eq_ignore_ascii_case(prop).then(|| value.trim()))
}

fn parse_css_len_pt(style: &str, prop: &str) -> Option<f64> {
    let value = css_value(style, prop)?;
    let end = value
        .find(|c: char| !c.is_ascii_digit() && c != '.')
        .unwrap_or(value.len());
    let num = value[..end].parse::<f64>().ok()?;
    let points = match value[end..].trim().to_ascii_lowercase().as_str() {
        "in" => num * 72.0,
        "px" => num * 0.75,
        "cm" => num * 72.0 / 2.54,
        "mm" => num * 72.0 / 25.4,
        _ => num,
    };
    (points.is_finite() && points > 0.0).then_some(points)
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
    let shape = first_attrs(xml, "shape");
    let style = shape.and_then(|a| find_attr(a, "style")).unwrap_or("");
    let width_pt = parse_css_len_pt(style, "width").unwrap_or(180.0);
    let height_pt = parse_css_len_pt(style, "height").unwrap_or(120.0);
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
        keep_inline: shape.is_some()
            && !css_value(style, "position")
                .is_some_and(|value| value.eq_ignore_ascii_case("absolute")),
    })
}

/// Reads the part of a chart; false when it is missing.
fn read_chart(chart: &mut DocxChartRef, read: &mut dyn FnMut(&str) -> Option<String>) -> bool {
    let xml = chart.chart_path.as_deref().and_then(read);
    chart.chart_xml = xml.unwrap_or_default();
    !chart.chart_xml.is_empty()
}

fn read_table_charts(table: &mut DocxTable, read: &mut dyn FnMut(&str) -> Option<String>) {
    for cell in table.rows.iter_mut().flatten() {
        if let Some(media) = &mut cell.media {
            media.retain_mut(|placed| match &mut placed.block {
                DocxCellMediaBlock::Chart(chart) => read_chart(chart, read),
                _ => true,
            });
        }
        for nested in cell.nested_tables.iter_mut().flatten() {
            read_table_charts(&mut nested.table, read);
        }
    }
}

/// Reads the parts of all charts; one whose part is missing is left out.
pub(crate) fn read_charts(
    blocks: &mut Vec<DocxBlock>,
    read: &mut dyn FnMut(&str) -> Option<String>,
) {
    blocks.retain_mut(|block| match block {
        DocxBlock::Chart(chart) => read_chart(chart, read),
        DocxBlock::Table(table) => {
            read_table_charts(table, read);
            true
        }
        _ => true,
    });
}

pub(crate) fn collect_media_paths_from_runs(runs: &[DocxRun], out: &mut Vec<String>) {
    for r in runs {
        if let Some(crate::docx::types::DocxInlineMedia::Image(img)) = &r.style.inline {
            out.push(img.media_path.clone());
        }
    }
}
