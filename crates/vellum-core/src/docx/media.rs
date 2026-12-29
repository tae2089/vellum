//! DOCX inline/floating images, charts (`c:chart`), OMML math (`m:oMath`), and ruby (`w:ruby`) (#3893).

use std::collections::HashMap;

use crate::docx::paragraphs::extract_run_text;
use crate::docx::types::{
    DocxChartRef, DocxImageBlock, DocxPictureStyle, DocxRuby, DocxRun, DocxRunStyle,
};
use crate::pptx::ancestors::read_text_opt;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget};
use crate::xml_stream::{decode_entities_bounded, find_attr};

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
    let container = find_tag_blocks(d_body, if is_floating { "anchor" } else { "inline" })
        .into_iter()
        .next()?;
    let c_body = split_block(container).1;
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
    Some(DocxImageBlock {
        kind: "image",
        media_path: rel.target.clone(),
        width_pt,
        height_pt,
        alt,
        floating: is_floating.then_some(true),
        picture_style: Some(DocxPictureStyle { gray }),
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
    Some(DocxChartRef {
        kind: "chart",
        width_pt,
        height_pt,
        chart_xml,
    })
}

pub(crate) fn parse_omml_run(
    omath_xml: &str,
    base_style: &DocxRunStyle,
    decode_budget: &mut usize,
) -> Option<DocxRun> {
    let mut text = String::new();
    for t_blk in find_tag_blocks(split_block(omath_xml).1, "t") {
        let raw = split_block(t_blk).1;
        text.push_str(
            &decode_entities_bounded(raw, decode_budget).unwrap_or_else(|_| raw.to_string()),
        );
    }
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut st = base_style.clone();
    st.italic = true;
    Some(DocxRun {
        text: trimmed.to_string(),
        style: st,
        hyperlink: None,
        tooltip: None,
        bookmarks: None,
        footnote_ref_id: None,
        endnote_ref_id: None,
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
        if let Some(img) = &r.style.inline {
            out.push(img.media_path.clone());
        }
    }
}
