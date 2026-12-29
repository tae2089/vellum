//! DOCX drawing shape and textbox parser matching `docx-notes.ts`, `docx-anchor.ts`, `textbox.ts` (#3904).

use std::collections::HashMap;

use serde::Serialize;

use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::{
    parse_paragraph_xml_with_rels, strip_alternate_content, strip_deleted_revisions,
};
use crate::docx::styles::{ParsedStyles, normalize_hex, twips_pt, w_attr};
use crate::docx::types::{DocxParagraph, DocxTabStop};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

const EMU_PER_PT: f64 = 12_700.0;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxAnchorVertical {
    pub relative: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    pub offset: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxAnchor {
    pub relative: String,
    pub align: String,
    pub offset: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vertical: Option<DocxAnchorVertical>,
    pub wrap: &'static str,
    pub behind: bool,
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTextboxInsets {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxTextboxContent {
    pub paragraphs: Vec<DocxParagraph>,
    pub insets: DocxTextboxInsets,
    pub anchor: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_fit: Option<bool>,
    pub table_xml: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxShapeBlock {
    pub kind: &'static str,
    pub shape_type: String,
    pub width_pt: f64,
    pub height_pt: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stroke: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<DocxAnchor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub textbox: Option<DocxTextboxContent>,
}

fn emu_pt(raw: Option<&str>, fallback: f64) -> f64 {
    raw.and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map_or(fallback, |v| v / EMU_PER_PT)
}

fn parse_anchor(xml: &str) -> Option<DocxAnchor> {
    let anc = find_tag_blocks(xml, "anchor").into_iter().next()?;
    let (anc_attrs, anc_body) = split_block(anc);
    let pos_h = find_tag_blocks(anc_body, "positionH").into_iter().next();
    let (h_attrs, h_body) = pos_h.map_or(("", ""), split_block);
    let h_offset_blk = find_tag_blocks(h_body, "posOffset").into_iter().next();
    let h_align = find_tag_blocks(h_body, "align")
        .into_iter()
        .next()
        .map_or_else(
            || {
                if h_offset_blk.is_some() {
                    "offset".to_string()
                } else {
                    "right".to_string()
                }
            },
            |b| split_block(b).1.trim().to_string(),
        );
    let h_offset = h_offset_blk.map_or(0.0, |b| emu_pt(Some(split_block(b).1.trim()), 0.0));
    let vertical = find_tag_blocks(anc_body, "positionV")
        .into_iter()
        .next()
        .map(|v| {
            let (va, vb) = split_block(v);
            let align = find_tag_blocks(vb, "align")
                .into_iter()
                .next()
                .map(|b| split_block(b).1.trim().to_string())
                .filter(|s| !s.is_empty());
            let offset = find_tag_blocks(vb, "posOffset")
                .into_iter()
                .next()
                .map_or(0.0, |b| emu_pt(Some(split_block(b).1.trim()), 0.0));
            DocxAnchorVertical {
                relative: find_attr(va, "relativeFrom")
                    .unwrap_or("paragraph")
                    .to_string(),
                align,
                offset,
            }
        });
    let wrap = if anc_body.contains("wrapNone") {
        "none"
    } else if anc_body.contains("wrapTopAndBottom") {
        "topBottom"
    } else {
        "square"
    };
    let behind =
        find_attr(anc_attrs, "behindDoc").is_some_and(|v| matches!(v, "1" | "true" | "on"));
    Some(DocxAnchor {
        relative: find_attr(h_attrs, "relativeFrom")
            .unwrap_or("column")
            .to_string(),
        align: h_align,
        offset: h_offset,
        vertical,
        wrap,
        behind,
        left: emu_pt(find_attr(anc_attrs, "distL"), 10.0),
        right: emu_pt(find_attr(anc_attrs, "distR"), 10.0),
        top: emu_pt(find_attr(anc_attrs, "distT"), 0.0),
        bottom: emu_pt(find_attr(anc_attrs, "distB"), 6.0),
    })
}

fn solid_color(xml: &str) -> Option<String> {
    let solid = find_tag_blocks(xml, "solidFill").into_iter().next()?;
    let srgb = find_tag_blocks(split_block(solid).1, "srgbClr")
        .into_iter()
        .next()?;
    find_attr(split_block(srgb).0, "val").and_then(normalize_hex)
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
        out.push(DocxTabStop { pos_pt, align });
    }
    (!out.is_empty()).then_some(out)
}

fn default_tab_stops() -> Vec<DocxTabStop> {
    (1..=16)
        .map(|i| DocxTabStop {
            pos_pt: f64::from(i) * 36.0,
            align: "left".to_string(),
        })
        .collect()
}

fn parse_textbox_content(
    wsp_body: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
) -> Option<DocxTextboxContent> {
    let txbx = find_tag_blocks(wsp_body, "txbxContent")
        .into_iter()
        .next()?;
    let content = split_block(txbx).1;
    let mut paragraphs = Vec::new();
    for p_blk in find_tag_blocks(content, "p") {
        let normalized = p_blk
            .replace("<w:tab/>", "<w:t>\t</w:t>")
            .replace("<w:br/>", "<w:t>\n</w:t>");
        let mut p = parse_paragraph_xml_with_rels(
            &normalized,
            styles,
            numbering,
            rels,
            run_count,
            max_runs,
        );
        if p.runs.iter().any(|r| r.text.contains('\t')) {
            let ppr = find_tag_blocks(split_block(&normalized).1, "pPr")
                .into_iter()
                .next()
                .map_or("", |b| split_block(b).1);
            p.tabs = parse_tab_stops(ppr).or_else(|| Some(default_tab_stops()));
        }
        if p.list_marker.is_some() && p.indent_left < 14.0 {
            p.indent_left = 14.0;
        }
        paragraphs.push(p);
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
    let auto_fit = wsp_body.contains("spAutoFit").then_some(true);
    Some(DocxTextboxContent {
        paragraphs,
        insets,
        anchor,
        auto_fit,
        table_xml: Vec::new(),
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn parse_drawing_shapes(
    p_xml: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    rels: &HashMap<String, SheetRel>,
    run_count: &mut usize,
    max_runs: usize,
) -> Vec<DocxShapeBlock> {
    if !p_xml.contains("wsp") {
        return Vec::new();
    }
    let cleaned_ac = strip_alternate_content(p_xml);
    let cleaned = strip_deleted_revisions(&cleaned_ac);
    let mut out = Vec::new();
    for drawing in find_tag_blocks(&cleaned, "drawing") {
        let d_body = split_block(drawing).1;
        let Some(wsp) = find_tag_blocks(d_body, "wsp").into_iter().next() else {
            continue;
        };
        let wsp_body = split_block(wsp).1;
        let sp_pr = find_tag_blocks(wsp_body, "spPr")
            .into_iter()
            .next()
            .map_or(wsp_body, |b| split_block(b).1);
        let shape_type = find_tag_blocks(wsp_body, "prstGeom")
            .into_iter()
            .next()
            .and_then(|g| find_attr(split_block(g).0, "prst"))
            .unwrap_or("rect")
            .to_string();
        let extent = find_tag_blocks(d_body, "extent")
            .into_iter()
            .next()
            .or_else(|| find_tag_blocks(sp_pr, "ext").into_iter().next());
        let (width_pt, height_pt) = extent.map_or((120.0, 48.0), |e| {
            let a = split_block(e).0;
            (
                emu_pt(find_attr(a, "cx"), 120.0),
                emu_pt(find_attr(a, "cy"), 48.0),
            )
        });
        let fill = if sp_pr.contains("noFill") {
            None
        } else {
            solid_color(sp_pr)
        };
        let stroke = find_tag_blocks(sp_pr, "ln")
            .into_iter()
            .next()
            .and_then(|ln| solid_color(split_block(ln).1));
        let anchor = parse_anchor(d_body);
        let textbox = parse_textbox_content(wsp_body, styles, numbering, rels, run_count, max_runs);
        let text = textbox.as_ref().map(|tb| {
            tb.paragraphs
                .iter()
                .map(|p| p.runs.iter().map(|r| r.text.as_str()).collect::<String>())
                .collect::<Vec<_>>()
                .join("\n")
        });
        out.push(DocxShapeBlock {
            kind: "shape",
            shape_type,
            width_pt,
            height_pt,
            fill,
            stroke,
            text,
            anchor,
            textbox,
        });
    }
    out
}
