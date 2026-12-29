//! DOCX inline/floating images, charts (`c:chart`), OMML math (`m:oMath`), and ruby (`w:ruby`) (#3893).

use std::collections::HashMap;

use crate::docx::paragraphs::extract_run_text;
use crate::docx::shapes::parse_anchor;
use crate::docx::types::{
    DocxChartRef, DocxImageBlock, DocxPictureStyle, DocxRuby, DocxRun, DocxRunStyle,
};
use crate::pptx::ancestors::read_text_opt;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget};
use crate::xml_stream::find_attr;

const EMU_PER_PT: f64 = 12_700.0;

fn parse_emu_pt(attrs: &str, key: &str) -> Option<f64> {
    find_attr(attrs, key)
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| v / EMU_PER_PT)
}

pub(crate) fn parse_drawing_image(
    r_body: &str,
    rels: &HashMap<String, SheetRel>,
) -> Option<DocxImageBlock> {
    let drawing = find_tag_blocks(r_body, "drawing").into_iter().next()?;
    let d_body = split_block(drawing).1;
    let is_floating = !find_tag_blocks(d_body, "anchor").is_empty();
    let c_body = find_tag_blocks(d_body, if is_floating { "anchor" } else { "inline" })
        .into_iter()
        .next()
        .map_or(d_body, |c| split_block(c).1);
    let blip = find_tag_blocks(c_body, "blip").into_iter().next()?;
    let (blip_attrs, blip_body) = split_block(blip);
    let rid = find_attr(blip_attrs, "r:embed").or_else(|| find_attr(blip_attrs, "embed"))?;
    let rel = rels.get(rid).filter(|r| !r.is_external)?;
    let (width_pt, height_pt) =
        find_tag_blocks(c_body, "extent")
            .into_iter()
            .next()
            .map_or((100.0, 100.0), |e| {
                let a = split_block(e).0;
                (
                    parse_emu_pt(a, "cx").unwrap_or(100.0),
                    parse_emu_pt(a, "cy").unwrap_or(100.0),
                )
            });
    let alt = find_tag_blocks(c_body, "docPr")
        .into_iter()
        .next()
        .and_then(|dp| {
            let a = split_block(dp).0;
            find_attr(a, "descr")
                .or_else(|| find_attr(a, "name"))
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    let gray = !find_tag_blocks(blip_body, "grayscl").is_empty();
    let anchor = is_floating.then(|| parse_anchor(d_body)).flatten();
    Some(DocxImageBlock {
        kind: "image",
        media_path: rel.target.clone(),
        width_pt,
        height_pt,
        alt,
        floating: is_floating.then_some(true),
        anchor,
        align: None,
        picture_style: Some(DocxPictureStyle { gray, href: None }),
        keep_inline: false,
    })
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

pub(crate) fn extract_para_chart(
    p_xml: &str,
    rels: &HashMap<String, SheetRel>,
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    budget: &mut ZipReadBudget,
) -> Option<DocxChartRef> {
    let chart_blk = find_tag_blocks(p_xml, "chart").into_iter().next()?;
    let rid = find_attr(split_block(chart_blk).0, "r:id")?;
    let rel = rels.get(rid).filter(|r| !r.is_external)?;
    let chart_xml = read_text_opt(bytes, entries, &rel.target, budget)?;
    let (width_pt, height_pt) =
        find_tag_blocks(p_xml, "extent")
            .into_iter()
            .next()
            .map_or((300.0, 200.0), |e| {
                let a = split_block(e).0;
                (
                    parse_emu_pt(a, "cx").unwrap_or(300.0),
                    parse_emu_pt(a, "cy").unwrap_or(200.0),
                )
            });
    let align = find_tag_blocks(split_block(p_xml).1, "pPr")
        .into_iter()
        .next()
        .and_then(|ppr| find_tag_blocks(split_block(ppr).1, "jc").into_iter().next())
        .and_then(|jc| {
            match find_attr(split_block(jc).0, "w:val")
                .or_else(|| find_attr(split_block(jc).0, "val"))
            {
                Some("center") => Some("center".to_string()),
                Some("right" | "end") => Some("right".to_string()),
                Some("both") => Some("justify".to_string()),
                Some("distribute") => Some("distribute".to_string()),
                _ => None,
            }
        });
    Some(DocxChartRef {
        kind: "chart",
        width_pt,
        height_pt,
        chart_xml,
        chart_path: Some(rel.target.clone()),
        align,
    })
}

pub(crate) fn parse_ruby_run(
    ruby_xml: &str,
    base_style: &DocxRunStyle,
    decode_budget: &mut usize,
) -> Option<DocxRun> {
    let body = split_block(ruby_xml).1;
    let rt_xml = find_tag_blocks(body, "rt")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let base_xml = find_tag_blocks(body, "rubyBase")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let mut rt_text = String::new();
    for r in find_tag_blocks(rt_xml, "r") {
        rt_text.push_str(&extract_run_text(split_block(r).1, decode_budget));
    }
    let mut base_text = String::new();
    for r in find_tag_blocks(base_xml, "r") {
        base_text.push_str(&extract_run_text(split_block(r).1, decode_budget));
    }
    if base_text.is_empty() {
        return None;
    }
    let mut st = base_style.clone();
    if !rt_text.is_empty() {
        st.ruby = Some(DocxRuby {
            text: rt_text,
            font_size: base_style.font_size * 0.5,
            raise: base_style.font_size * 1.1,
            color: base_style.color.clone(),
            font_family: base_style.font_family.clone(),
        });
    }
    Some(DocxRun {
        text: base_text,
        style: st,
        hyperlink: None,
        tooltip: None,
        bookmarks: None,
        footnote_ref_id: None,
        endnote_ref_id: None,
    })
}

pub(crate) fn collect_media_paths_from_runs(runs: &[DocxRun], out: &mut Vec<String>) {
    for r in runs {
        if let Some(crate::docx::types::DocxInlineMedia::Image(img)) = &r.style.inline {
            out.push(img.media_path.clone());
        }
    }
}
