//! DOCX textbox content (`w:txbxContent`) parser with embedded table markers (#2594, #2596).

use std::collections::HashMap;

use serde::Serialize;

use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::parse_paragraph_xml_with_rels;
use crate::docx::shapes::{DocxTextboxContent, DocxTextboxInsets, DocxTextboxVertical};
use crate::docx::styles::{ParsedStyles, twips_pt, w_attr};
use crate::docx::tables::{TableParseEnv, parse_table_xml_full};
use crate::docx::types::{DocxImageBlock, DocxParagraph, DocxRun, DocxRunStyle, DocxTabStop};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

const EMU_PER_PT: f64 = 12_700.0;

/// A line of textbox content takes its layout from the box, not the document paragraph mark.
/// It still keeps list decorations produced by the shared numbering engine (#3904).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTextboxParagraph {
    pub kind: &'static str,
    pub heading_level: Option<usize>,
    pub align: String,
    pub indent_left: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent_right: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_line_indent: Option<f64>,
    pub space_before: f64,
    pub space_after: f64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub off_grid: bool,
    pub runs: Vec<DocxRun>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tabs: Option<Vec<DocxTabStop>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker_image: Option<DocxImageBlock>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker_style: Option<DocxRunStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_suffix: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_marker_align: Option<&'static str>,
}

fn textbox_paragraph(p: DocxParagraph, ppr: &str) -> DocxTextboxParagraph {
    let list = p.list_marker.is_some() || p.list_marker_image.is_some();
    let spacing = find_tag_blocks(ppr, "spacing")
        .into_iter()
        .next()
        .map_or("", |tag| split_block(tag).0);
    let off_grid = find_tag_blocks(ppr, "snapToGrid")
        .into_iter()
        .next()
        .and_then(|tag| w_attr(split_block(tag).0, "val"))
        .is_some_and(|value| matches!(value, "0" | "false" | "off"));
    DocxTextboxParagraph {
        kind: "paragraph",
        heading_level: None,
        align: if list || !find_tag_blocks(ppr, "jc").is_empty() {
            p.align
        } else {
            "left".to_string()
        },
        indent_left: if list { p.indent_left.max(14.0) } else { 0.0 },
        indent_right: p.indent_right.filter(|_| list),
        first_line_indent: p.first_line_indent.filter(|_| list),
        space_before: twips_pt(spacing, "before").unwrap_or(0.0),
        space_after: twips_pt(spacing, "after").unwrap_or(0.0),
        off_grid,
        runs: p.runs,
        tabs: p.tabs,
        list_marker: p.list_marker,
        list_marker_image: p.list_marker_image,
        list_marker_style: p.list_marker_style,
        list_suffix: p.list_suffix.filter(|_| list),
        list_marker_align: p.list_marker_align.filter(|_| list),
    }
}

fn emu_pt(raw: Option<&str>, fallback: f64) -> f64 {
    raw.and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map_or(fallback, |v| v / EMU_PER_PT)
}

fn parse_tab_stops(ppr_body: &str) -> Option<Vec<DocxTabStop>> {
    let tabs_blk = find_tag_blocks(ppr_body, "tabs").into_iter().next()?;
    let mut out = Vec::new();
    for tab in find_tag_blocks(split_block(tabs_blk).1, "tab") {
        let a = split_block(tab).0;
        let val = w_attr(a, "val").unwrap_or("left");
        if val == "clear" {
            continue;
        }
        let Some(pos_pt) = twips_pt(a, "pos") else {
            continue;
        };
        let align = match val {
            "center" | "right" | "decimal" => val,
            _ => "left",
        }
        .to_string();
        out.push(DocxTabStop {
            bar: None,
            pos_pt,
            align,
            leader: None,
        });
    }
    (!out.is_empty()).then_some(out)
}

fn default_tab_stops() -> Vec<DocxTabStop> {
    (1..=16)
        .map(|i| DocxTabStop {
            bar: None,
            pos_pt: f64::from(i) * 36.0,
            align: "left".to_string(),
            leader: None,
        })
        .collect()
}

fn split_at_breaks(mut p: DocxTextboxParagraph, out: &mut Vec<DocxTextboxParagraph>) {
    let runs = std::mem::take(&mut p.runs);
    let mut current = Vec::new();
    for run in runs {
        for (i, text) in run.text.split('\n').enumerate() {
            if i != 0 {
                let mut line = p.clone();
                line.runs = std::mem::take(&mut current);
                line.space_after = 0.0;
                out.push(line);
                p.space_before = 0.0;
                p.list_marker = None;
                p.list_marker_image = None;
                p.list_marker_style = None;
            }
            if !text.is_empty() || run.style.inline.is_some() {
                let mut part = run.clone();
                part.text = text.to_string();
                current.push(part);
            }
        }
    }
    p.runs = current;
    out.push(p);
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn parse_textbox_content(
    wsp_body: &str,
    color: Option<&str>,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
    media_paths: &mut Vec<String>,
) -> Option<DocxTextboxContent> {
    let txbx = find_tag_blocks(wsp_body, "txbxContent")
        .into_iter()
        .next()?;
    let raw_content = split_block(txbx).1;
    let tbl_blocks: Vec<&str> = find_tag_blocks(raw_content, "tbl");
    let mut table_xml = Vec::with_capacity(tbl_blocks.len());
    let mut tables = Vec::with_capacity(tbl_blocks.len());
    let mut content = raw_content.to_string();
    let mut warnings = Vec::new();
    for (i, tb) in tbl_blocks.into_iter().enumerate() {
        table_xml.push(tb.to_string());
        let mut t_env = TableParseEnv {
            styles,
            numbering,
            rels,
            num_rels: None,
            existing_media: None,
            auto_space_pt: 14.0,
            run_count,
            max_runs,
            warnings: &mut warnings,
            media_paths,
        };
        if let Ok(parsed) = parse_table_xml_full(tb, &mut t_env, 0) {
            tables.push(parsed);
        }
        let marker = format!("<w:p><w:r><w:t>\u{E00E}{i}</w:t></w:r></w:p>");
        content = content.replacen(tb, &marker, 1);
    }
    let mut paragraphs = Vec::new();
    for p_blk in find_tag_blocks(&content, "p") {
        let mut p =
            parse_paragraph_xml_with_rels(p_blk, styles, numbering, rels, run_count, max_runs);
        if let Some(color) = color {
            for run in &mut p.runs {
                if run.style.uses_automatic_color() {
                    color.clone_into(&mut run.style.color);
                    run.style.color_source = Some(crate::docx::types::DocxRunColorSource::Shape);
                }
            }
        }
        let ppr = find_tag_blocks(split_block(p_blk).1, "pPr")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        if p.runs.iter().any(|r| r.text.contains('\t')) {
            p.tabs = parse_tab_stops(ppr).or_else(|| Some(default_tab_stops()));
        } else if p.list_marker.is_none() && p.list_marker_image.is_none() {
            p.tabs = None;
        }
        split_at_breaks(textbox_paragraph(p, ppr), &mut paragraphs);
    }
    if !paragraphs.iter().any(|p| !p.runs.is_empty()) {
        return None;
    }
    let body_pr = find_tag_blocks(wsp_body, "bodyPr")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).0);
    let insets = DocxTextboxInsets {
        left: emu_pt(find_attr(body_pr, "lIns"), 7.2),
        top: emu_pt(find_attr(body_pr, "tIns"), 3.6),
        right: emu_pt(find_attr(body_pr, "rIns"), 7.2),
        bottom: emu_pt(find_attr(body_pr, "bIns"), 3.6),
    };
    let anchor = match find_attr(body_pr, "anchor") {
        Some("ctr") => "ctr",
        Some("b") => "b",
        _ => "t",
    };
    let vert = find_attr(body_pr, "vert");
    let vertical = match vert {
        Some("eaVert" | "vert") => Some(DocxTextboxVertical {
            direction: "tbRl",
            sideways: vert == Some("vert"),
        }),
        Some("vert270") => Some(DocxTextboxVertical {
            direction: "btLr",
            sideways: false,
        }),
        _ => None,
    };
    let auto_fit = (!find_tag_blocks(wsp_body, "spAutoFit").is_empty()).then_some(true);
    Some(DocxTextboxContent {
        paragraphs,
        insets,
        anchor,
        auto_fit,
        vertical,
        stacked: vert == Some("wordArtVert"),
        table_xml,
        tables: (!tables.is_empty()).then_some(tables),
    })
}
