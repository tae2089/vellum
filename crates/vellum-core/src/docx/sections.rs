//! DOCX section properties (`w:sectPr`), columns, page/line numbering, and headers/footers (#3892).

pub(crate) mod header_marks;
pub(crate) mod header_template;
pub(crate) mod header_text;
pub(crate) mod math_linear;
pub(crate) mod math_text;
pub(crate) mod note_text;
pub(crate) mod settings;

use std::collections::HashMap;

use crate::docx::direct_body_blocks;
use crate::docx::note_labels::extract_header_watermark;
use crate::docx::numbering::DocxNumbering;
use crate::docx::page_types::{HeaderSet, HeaderTabs};
use crate::docx::para_text::strip_alternate_content;
use crate::docx::paragraphs::{DocxParaEnv, parse_paragraph_blocks};
use crate::docx::sections::header_template::{Entry, header_entry};
use crate::docx::sections::settings::{measure_pt, unequal_columns};
use crate::docx::styles::{ParsedStyles, parse_border_edge, parse_toggle, w_attr};
use crate::docx::tables::{TableParseEnv, parse_table_xml_full};
use crate::docx::types::{DocxBlock, DocxLineNumbering, DocxPageSetup, DocxParagraphBorders};
use crate::pptx::ancestors::{part_rels_path, read_text_opt};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::{SheetRel, parse_sheet_rels};
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget};
use crate::xml_stream::find_attr;

use settings::apply_section_settings;

/// An attribute that turns something on when it is present and not switched off.
fn parse_toggle_value(value: Option<&str>) -> bool {
    value.is_some_and(|v| !matches!(v, "0" | "false" | "off" | "none"))
}

/// The most runs one header or footer part is read with.
const MAX_PART_RUNS: usize = 50_000;

fn line_numbering(a: &str) -> Option<DocxLineNumbering> {
    let count = |key| w_attr(a, key).and_then(|v| v.parse::<usize>().ok());
    let count_by = count("countBy").unwrap_or(1);
    let restart = w_attr(a, "restart")
        .filter(|v| matches!(*v, "continuous" | "newSection"))
        .unwrap_or("newPage");
    (count_by > 0).then(|| DocxLineNumbering {
        count_by,
        start: count("start").unwrap_or(1),
        distance: measure_pt(a, "distance")
            .filter(|v| *v >= 0.0)
            .unwrap_or(9.0),
        restart: restart.to_string(),
    })
}

/// What a header or footer part is read with besides its own relationships.
struct PartEnv<'a> {
    styles: &'a ParsedStyles,
    existing_media: &'a [String],
    auto_space_pt: f64,
}

/// The paragraphs and tables of a part as blocks, read like the body to measure and draw them.
/// Its warnings are not those of the document.
fn part_blocks(xml: &str, part: &PartEnv<'_>, rels: &HashMap<String, SheetRel>) -> Vec<DocxBlock> {
    let mut numbering = DocxNumbering::default();
    let mut run_count = 0usize;
    let (mut warnings, mut media_paths, mut pending) = (Vec::new(), Vec::new(), Vec::new());
    let mut blocks = Vec::new();
    let body = find_tag_blocks(xml, "hdr")
        .into_iter()
        .next()
        .or_else(|| find_tag_blocks(xml, "ftr").into_iter().next())
        .map_or(xml, |b| split_block(b).1);
    for (kind, blk) in direct_body_blocks(body) {
        if kind == "tbl" {
            let mut env = TableParseEnv {
                styles: part.styles,
                numbering: &mut numbering,
                rels,
                num_rels: None,
                existing_media: Some(part.existing_media),
                auto_space_pt: part.auto_space_pt,
                run_count: &mut run_count,
                max_runs: MAX_PART_RUNS,
                warnings: &mut warnings,
                media_paths: &mut media_paths,
            };
            if let Ok(table) = parse_table_xml_full(blk, &mut env, 0) {
                blocks.push(DocxBlock::Table(Box::new(table)));
            }
        } else if kind == "p" {
            let mut env = DocxParaEnv {
                styles: part.styles,
                table_style: None,
                numbering: &mut numbering,
                rels,
                num_rels: None,
                existing_media: Some(part.existing_media),
                auto_space_pt: part.auto_space_pt,
                run_count: &mut run_count,
                max_runs: MAX_PART_RUNS,
                warnings: &mut warnings,
            };
            blocks.extend(parse_paragraph_blocks(blk, &mut env, &mut pending));
        }
    }
    blocks
}

/// What one kind of header or footer (`default`, `first`, `even`) reads as.
struct Part {
    entry: Entry,
    blocks: Vec<DocxBlock>,
}

/// The headers or footers of one `w:sectPr`; what it does not name is that of the section
/// before it.
#[allow(clippy::too_many_arguments)]
fn load_hf_set(
    sect_pr_xml: &str,
    ref_tag: &str,
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    doc_rels: &HashMap<String, SheetRel>,
    part: &PartEnv<'_>,
    styles_xml: &str,
    budget: &mut ZipReadBudget,
    previous: Option<&HeaderSet>,
) -> HeaderSet {
    let mut set = previous.cloned().unwrap_or_default();
    let mut found: [Option<Part>; 3] = [None, None, None];
    let mut watermark = None;
    for reference in find_tag_blocks(sect_pr_xml, ref_tag) {
        let attrs = split_block(reference).0;
        let Some(rel) = find_attr(attrs, "r:id")
            .or_else(|| find_attr(attrs, "id"))
            .and_then(|id| doc_rels.get(id))
            .filter(|r| !r.is_external)
        else {
            continue;
        };
        let Some(raw) = read_text_opt(bytes, entries, &rel.target, budget) else {
            continue;
        };
        let xml = strip_alternate_content(&raw);
        let (dir, rels_path) = part_rels_path(&rel.target);
        let rels = read_text_opt(bytes, entries, &rels_path, budget)
            .map_or_default(|r| parse_sheet_rels(&r, &dir));
        if watermark.is_none() && ref_tag == "headerReference" {
            watermark = extract_header_watermark(&raw);
        }
        let kind = match w_attr(attrs, "type").unwrap_or("default") {
            "first" => 1,
            "even" => 2,
            _ => 0,
        };
        if found[kind].is_none() {
            found[kind] = Some(Part {
                entry: header_entry(&xml, styles_xml, &rels),
                blocks: part_blocks(&xml, part, &rels),
            });
        }
    }
    merge_parts(&mut set, found);
    set.different_first_page = (parse_toggle(sect_pr_xml, "titlePg") == Some(true)).then_some(true);
    if watermark.is_some() {
        set.watermark = watermark;
    }
    set
}

fn merge_parts(set: &mut HeaderSet, found: [Option<Part>; 3]) {
    let mut tabs = set.tabs.take().unwrap_or_default();
    let mut blocks = set.blocks.take().unwrap_or_default();
    let [default, first, even] = found;
    let mut omitted = set.omitted == Some(true);
    if let Some(Part { entry, blocks: own }) = default {
        omitted |= entry.omitted;
        tabs.default = entry.tabs;
        set.default_align = Some(entry.align);
        set.default_text = entry.text;
        blocks.default = Some(own).filter(|b| !b.is_empty()).or(blocks.default);
    }
    if let Some(Part { entry, blocks: own }) = first {
        omitted |= entry.omitted;
        tabs.first = entry.tabs;
        set.first_align = Some(entry.align);
        set.first_text = Some(entry.text);
        blocks.first = Some(own).filter(|b| !b.is_empty()).or(blocks.first);
    }
    if let Some(Part { entry, blocks: own }) = even {
        omitted |= entry.omitted;
        tabs.even = entry.tabs;
        set.even_align = Some(entry.align);
        set.even_text = Some(entry.text);
        blocks.even = Some(own).filter(|b| !b.is_empty()).or(blocks.even);
    }
    set.omitted = omitted.then_some(true);
    set.tabs = Some(tabs).filter(|t| *t != HeaderTabs::default());
    if blocks.default.is_some() || blocks.first.is_some() || blocks.even.is_some() {
        set.blocks = Some(blocks);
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
    settings_xml: Option<&str>,
) -> DocxPageSetup {
    let styles_path = doc_rels
        .values()
        .find(|rel| !rel.is_external && rel.rel_type.ends_with("/styles"))
        .map_or_else(
            || "word/styles.xml".to_string(),
            |rel| rel.target.trim_start_matches('/').to_string(),
        );
    let styles_xml = read_text_opt(bytes, entries, &styles_path, budget).unwrap_or_default();
    let styles_xml = styles_xml.as_str();
    let mut ps = DocxPageSetup::default();
    // Only positive sizes and margins replace the defaults.
    let positive = |a: &str, key| measure_pt(a, key).filter(|v| *v > 0.0);
    if let Some(pg_sz) = find_tag_blocks(sect_pr_xml, "pgSz").into_iter().next() {
        let a = split_block(pg_sz).0;
        ps.width_pt = positive(a, "w").unwrap_or(ps.width_pt);
        ps.height_pt = positive(a, "h").unwrap_or(ps.height_pt);
        if w_attr(a, "orient").is_some_and(|o| o.eq_ignore_ascii_case("landscape"))
            && ps.width_pt < ps.height_pt
        {
            std::mem::swap(&mut ps.width_pt, &mut ps.height_pt);
        }
    }
    if let Some(pg_mar) = find_tag_blocks(sect_pr_xml, "pgMar").into_iter().next() {
        let a = split_block(pg_mar).0;
        ps.margin_top = positive(a, "top").unwrap_or(ps.margin_top);
        ps.margin_right = positive(a, "right").unwrap_or(ps.margin_right);
        ps.margin_bottom = positive(a, "bottom").unwrap_or(ps.margin_bottom);
        ps.margin_left = positive(a, "left").unwrap_or(ps.margin_left);
        ps.gutter_pt = positive(a, "gutter");
        ps.margin_left += ps.gutter_pt.unwrap_or(0.0);
        ps.header_distance = measure_pt(a, "header").filter(|&v| v >= 0.0);
        ps.footer_distance = measure_pt(a, "footer").filter(|&v| v >= 0.0);
    }
    if let Some(cols) = find_tag_blocks(sect_pr_xml, "cols").into_iter().next() {
        let a = split_block(cols).0;
        let num = w_attr(a, "num")
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|n| *n > 1);
        ps.column_count = num;
        if num.is_some() {
            ps.column_gap = measure_pt(a, "space").filter(|v| *v >= 0.0);
        }
        if parse_toggle_value(w_attr(a, "sep")) {
            ps.column_separator = Some(true);
        }
        ps.columns = unequal_columns(cols);
        if let Some(columns) = &ps.columns {
            ps.column_count = Some(columns.len());
        }
    }
    if let Some(pn) = find_tag_blocks(sect_pr_xml, "pgNumType").into_iter().next() {
        let a = split_block(pn).0;
        ps.page_number_start = w_attr(a, "start")
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|n| *n > 0);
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
        // The struct also describes paragraph borders, which have more edges than a page.
        #[allow(clippy::needless_update)]
        let borders = DocxParagraphBorders {
            top: edge("top"),
            bottom: edge("bottom"),
            left: edge("left"),
            right: edge("right"),
            ..DocxParagraphBorders::default()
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
        ps.v_align = match val.to_ascii_lowercase().as_str() {
            val @ ("center" | "bottom" | "top") => Some(val.to_string()),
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
    ps.line_numbering = find_tag_blocks(sect_pr_xml, "lnNumType")
        .into_iter()
        .next()
        .and_then(|ln| line_numbering(split_block(ln).0));
    let existing_media: Vec<String> = entries
        .iter()
        .map(|e| e.name.trim_start_matches('/').to_string())
        .collect();
    let legacy_auto_space =
        settings_xml.is_some_and(|x| x.contains("doNotUseHTMLParagraphAutoSpacing"));
    let part = PartEnv {
        styles,
        existing_media: &existing_media,
        auto_space_pt: if legacy_auto_space { 5.0 } else { 14.0 },
    };
    ps.headers = load_hf_set(
        sect_pr_xml,
        "headerReference",
        bytes,
        entries,
        doc_rels,
        &part,
        styles_xml,
        budget,
        inherited.map(|p| &p.headers),
    );
    ps.footers = load_hf_set(
        sect_pr_xml,
        "footerReference",
        bytes,
        entries,
        doc_rels,
        &part,
        styles_xml,
        budget,
        inherited.map(|p| &p.footers),
    );
    apply_section_settings(&mut ps, sect_pr_xml, settings_xml.unwrap_or_default());
    ps
}
