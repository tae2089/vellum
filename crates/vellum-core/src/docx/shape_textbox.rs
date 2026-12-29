//! DOCX textbox content (`w:txbxContent`) parser with embedded table markers (#2594, #2596).

use std::collections::HashMap;

use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::parse_paragraph_xml_with_rels;
use crate::docx::shapes::{DocxTextboxContent, DocxTextboxInsets, DocxTextboxVertical};
use crate::docx::styles::{ParsedStyles, twips_pt, w_attr};
use crate::docx::tables::{TableParseEnv, parse_table_xml_full};
use crate::docx::types::{DocxParagraph, DocxTabStop};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

const EMU_PER_PT: f64 = 12_700.0;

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

fn split_at_breaks(mut p: DocxParagraph, out: &mut Vec<DocxParagraph>) {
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
        if let Some(color) = color
            && find_tag_blocks(p_blk, "color").is_empty()
        {
            for run in &mut p.runs {
                if run.style.color == "#111827" {
                    color.clone_into(&mut run.style.color);
                }
            }
        }
        if p.runs.iter().any(|r| r.text.contains('\t')) {
            let ppr = find_tag_blocks(split_block(p_blk).1, "pPr")
                .into_iter()
                .next()
                .map_or("", |b| split_block(b).1);
            p.tabs = parse_tab_stops(ppr).or_else(|| Some(default_tab_stops()));
        }
        if p.list_marker.is_some() && p.indent_left < 14.0 {
            p.indent_left = 14.0;
        }
        split_at_breaks(p, &mut paragraphs);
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
