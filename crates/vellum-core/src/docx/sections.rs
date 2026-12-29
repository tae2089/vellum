//! DOCX section properties (`w:sectPr`), columns, page/line numbering, and headers/footers (#3892).

use std::collections::HashMap;

use crate::docx::direct_body_blocks;
use crate::docx::header_table::format_hf_table_rows;
use crate::docx::note_labels::extract_header_watermark;
use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::parse_paragraph_xml_with_rels;
use crate::docx::styles::{ParsedStyles, parse_border_edge, parse_toggle, twips_pt, w_attr};
use crate::docx::tables::parse_table_xml;
use crate::docx::types::{
    DocxBlock, DocxHeaderFooterSet, DocxLineNumbering, DocxPageSetup, DocxParagraphBorders,
};
use crate::pptx::ancestors::read_text_opt;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget};
use crate::xml_stream::find_attr;

pub(crate) const PAGE_FIELD_TOKEN: &str = "\u{E000}PAGE\u{E001}";

fn header_border_mark(p_blk: &str) -> Option<String> {
    let ppr = find_tag_blocks(split_block(p_blk).1, "pPr")
        .into_iter()
        .next()?;
    let pbdr = find_tag_blocks(split_block(ppr).1, "pBdr")
        .into_iter()
        .next()?;
    let body = split_block(pbdr).1;
    let mut parts = Vec::new();
    for side in ["top", "bottom", "left", "right"] {
        let Some(blk) = find_tag_blocks(body, side).into_iter().next() else {
            continue;
        };
        let attrs = split_block(blk).0;
        if matches!(w_attr(attrs, "val"), Some("none" | "nil")) {
            continue;
        }
        let color = w_attr(attrs, "color")
            .filter(|c| c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit()))
            .map_or_else(|| "000000".to_string(), str::to_ascii_lowercase);
        let size = w_attr(attrs, "sz")
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| *v > 0.0)
            .unwrap_or(4.0)
            / 8.0;
        parts.push(format!("{side}:{color}:{size}"));
    }
    (!parts.is_empty()).then(|| format!("\u{E00A}|{}\u{E00B}", parts.join(",")))
}

pub(crate) fn hf_run_format_mark(
    r: &crate::docx::types::DocxRun,
    base: &crate::docx::types::DocxRunStyle,
) -> Option<String> {
    let b = if r.style.bold { "1" } else { "" };
    let i = if r.style.italic { "1" } else { "" };
    let u = if r.style.underline { "1" } else { "" };
    let color = if r.style.color == base.color {
        String::new()
    } else {
        r.style.color.trim_start_matches('#').to_ascii_lowercase()
    };
    let size = if (r.style.font_size - base.font_size).abs() > f64::EPSILON {
        format!("{}", r.style.font_size)
    } else {
        String::new()
    };
    let spec = format!("{b};{i};{u};{color};{size}");
    (spec != ";;;;").then(|| format!("\u{E005}{spec}\u{E006}"))
}

fn parse_hf_part(
    xml: &str,
    styles: &ParsedStyles,
    rels: &HashMap<String, SheetRel>,
) -> (String, String, Vec<DocxBlock>) {
    let mut numbering = DocxNumbering::default();
    let mut run_count = 0usize;
    let mut blocks = Vec::new();
    let mut texts = Vec::new();
    let mut default_align = "left".to_string();
    let base_style = crate::docx::types::DocxRunStyle::default();
    let body_xml = find_tag_blocks(xml, "hdr")
        .into_iter()
        .next()
        .or_else(|| find_tag_blocks(xml, "ftr").into_iter().next())
        .map_or(xml, |b| split_block(b).1);

    for (kind, blk) in direct_body_blocks(body_xml) {
        if kind == "tbl" {
            if let Ok(tbl) = parse_table_xml(blk, styles, &mut numbering, &mut run_count, 50_000, 0)
            {
                blocks.push(DocxBlock::Table(Box::new(tbl)));
            }
            texts.extend(format_hf_table_rows(blk, styles, rels));
            continue;
        }
        if kind != "p" {
            continue;
        }
        let p = parse_paragraph_xml_with_rels(
            blk,
            styles,
            &mut numbering,
            rels,
            &mut run_count,
            50_000,
        );
        if blocks.is_empty() {
            default_align.clone_from(&p.align);
        }
        let mut line = String::new();
        for r in &p.runs {
            let chunk = r.style.page_field.as_deref().unwrap_or(&r.text);
            if let Some(mark) = hf_run_format_mark(r, &base_style) {
                line.push_str(&mark);
                line.push_str(chunk);
                line.push_str("\u{E005}\u{E006}");
            } else {
                line.push_str(chunk);
            }
        }
        if let Some(bdr) = header_border_mark(blk) {
            line.push_str(&bdr);
        }
        if !line.is_empty() {
            texts.push(line);
        }
        blocks.push(DocxBlock::Paragraph(p));
    }
    (texts.join("\n"), default_align, blocks)
}

#[allow(clippy::too_many_arguments)]
fn load_hf_set(
    sect_pr_xml: &str,
    ref_tag: &str,
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    doc_rels: &HashMap<String, SheetRel>,
    styles: &ParsedStyles,
    budget: &mut ZipReadBudget,
    inherited: Option<&DocxHeaderFooterSet>,
) -> DocxHeaderFooterSet {
    let refs = find_tag_blocks(sect_pr_xml, ref_tag);
    if refs.is_empty() {
        return inherited.cloned().unwrap_or_default();
    }
    let title_pg = parse_toggle(sect_pr_xml, "titlePg") == Some(true);
    let mut set = inherited.cloned().unwrap_or_default();
    let mut blocks = set.blocks.take().unwrap_or_default();
    let mut loaded_any = false;

    for r_blk in &refs {
        let attrs = split_block(r_blk).0;
        let kind = w_attr(attrs, "type").unwrap_or("default");
        let Some(rid) = find_attr(attrs, "r:id").or_else(|| find_attr(attrs, "id")) else {
            continue;
        };
        let Some(rel) = doc_rels.get(rid).filter(|r| !r.is_external) else {
            continue;
        };
        let Some(part_xml) = read_text_opt(bytes, entries, &rel.target, budget) else {
            continue;
        };
        if ref_tag == "headerReference"
            && let Some(wm) = extract_header_watermark(&part_xml)
        {
            set.watermark = Some(wm);
        }
        let (text, align, paras) = parse_hf_part(&part_xml, styles, doc_rels);
        loaded_any = true;
        match kind {
            "first" => {
                set.first_text = Some(text);
                if !paras.is_empty() {
                    blocks.first = Some(paras);
                }
            }
            "even" => {
                set.even_text = Some(text);
                if !paras.is_empty() {
                    blocks.even = Some(paras);
                }
            }
            _ => {
                set.default_text = text;
                set.default_align = Some(align);
                if !paras.is_empty() {
                    blocks.default = Some(paras);
                }
            }
        }
    }
    if title_pg {
        set.different_first_page = Some(true);
    } else if !refs.is_empty() {
        set.different_first_page = None;
    }
    if loaded_any || title_pg || !set.default_text.is_empty() || set.first_text.is_some() {
        let has_blocks =
            blocks.default.is_some() || blocks.first.is_some() || blocks.even.is_some();
        if has_blocks {
            set.blocks = Some(blocks);
        }
        set
    } else {
        inherited.cloned().unwrap_or_default()
    }
}

pub(crate) fn parse_page_background(doc_xml: &str, settings_xml: Option<&str>) -> Option<String> {
    let s_xml = settings_xml?;
    let show = find_tag_blocks(s_xml, "displayBackgroundShape")
        .into_iter()
        .next()
        .is_some_and(|b| !matches!(w_attr(split_block(b).0, "val"), Some("0" | "false" | "off")));
    if !show {
        return None;
    }
    let bg = find_tag_blocks(doc_xml, "background").into_iter().next()?;
    w_attr(split_block(bg).0, "color")
        .filter(|c| c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|c| format!("#{c}"))
}

#[allow(
    clippy::too_many_arguments,
    clippy::implicit_hasher,
    clippy::too_many_lines
)]
pub(crate) fn parse_sect_pr_full(
    sect_pr_xml: &str,
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    doc_rels: &HashMap<String, SheetRel>,
    styles: &ParsedStyles,
    budget: &mut ZipReadBudget,
    inherited: Option<&DocxPageSetup>,
) -> DocxPageSetup {
    let mut ps = DocxPageSetup::default();
    if let Some(pg_sz) = find_tag_blocks(sect_pr_xml, "pgSz").into_iter().next() {
        let a = split_block(pg_sz).0;
        if let Some(w) = twips_pt(a, "w") {
            ps.width_pt = w;
        }
        if let Some(h) = twips_pt(a, "h") {
            ps.height_pt = h;
        }
    }
    if let Some(pg_mar) = find_tag_blocks(sect_pr_xml, "pgMar").into_iter().next() {
        let a = split_block(pg_mar).0;
        if let Some(v) = twips_pt(a, "top") {
            ps.margin_top = v;
        }
        if let Some(v) = twips_pt(a, "right") {
            ps.margin_right = v;
        }
        if let Some(v) = twips_pt(a, "bottom") {
            ps.margin_bottom = v;
        }
        if let Some(v) = twips_pt(a, "left") {
            ps.margin_left = v;
        }
        ps.header_distance = twips_pt(a, "header").filter(|&v| v >= 0.0);
        ps.footer_distance = twips_pt(a, "footer").filter(|&v| v >= 0.0);
    }
    if let Some(cols) = find_tag_blocks(sect_pr_xml, "cols").into_iter().next() {
        let a = split_block(cols).0;
        let num = w_attr(a, "num")
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|n| *n > 1);
        ps.column_count = num;
        if num.is_some() {
            ps.column_gap = twips_pt(a, "space");
            if matches!(w_attr(a, "sep"), Some("1" | "true")) {
                ps.column_separator = Some(true);
            }
        }
    }
    if let Some(pn) = find_tag_blocks(sect_pr_xml, "pgNumType").into_iter().next() {
        let a = split_block(pn).0;
        ps.page_number_start = w_attr(a, "start").and_then(|v| v.parse::<usize>().ok());
        ps.page_number_format = w_attr(a, "fmt")
            .filter(|v| !v.is_empty())
            .map(str::to_string);
    }
    if let Some(pb) = find_tag_blocks(sect_pr_xml, "pgBorders").into_iter().next() {
        let b_body = split_block(pb).1;
        let edge = |t: &str| {
            find_tag_blocks(b_body, t)
                .into_iter()
                .next()
                .and_then(parse_border_edge)
        };
        let borders = DocxParagraphBorders {
            top: edge("top"),
            bottom: edge("bottom"),
            left: edge("left").or_else(|| edge("start")),
            right: edge("right").or_else(|| edge("end")),
        };
        if borders.top.is_some()
            || borders.bottom.is_some()
            || borders.left.is_some()
            || borders.right.is_some()
        {
            ps.page_borders = Some(borders);
        }
    }
    if let Some(va) = find_tag_blocks(sect_pr_xml, "vAlign").into_iter().next()
        && let Some(val) = w_attr(split_block(va).0, "val")
    {
        ps.v_align = match val {
            "center" | "bottom" | "top" => Some(val.to_string()),
            _ => None,
        };
    }
    for (tag, target) in [
        ("footnotePr", &mut ps.footnote_format),
        ("endnotePr", &mut ps.endnote_format),
    ] {
        if let Some(np) = find_tag_blocks(sect_pr_xml, tag).into_iter().next()
            && let Some(nf) = find_tag_blocks(split_block(np).1, "numFmt")
                .into_iter()
                .next()
            && let Some(fmt) = w_attr(split_block(nf).0, "val")
        {
            *target = Some(fmt.to_string());
        }
    }
    if let Some(ln) = find_tag_blocks(sect_pr_xml, "lnNumType").into_iter().next() {
        let a = split_block(ln).0;
        let count_by = w_attr(a, "countBy")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(1)
            .max(1);
        let start = w_attr(a, "start")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(1);
        let distance = twips_pt(a, "distance").unwrap_or(9.0);
        let restart = w_attr(a, "restart").unwrap_or("newPage").to_string();
        ps.line_numbering = Some(DocxLineNumbering {
            count_by,
            start,
            distance,
            restart,
        });
    }
    ps.headers = load_hf_set(
        sect_pr_xml,
        "headerReference",
        bytes,
        entries,
        doc_rels,
        styles,
        budget,
        inherited.map(|p| &p.headers),
    );
    ps.footers = load_hf_set(
        sect_pr_xml,
        "footerReference",
        bytes,
        entries,
        doc_rels,
        styles,
        budget,
        inherited.map(|p| &p.footers),
    );
    ps
}
