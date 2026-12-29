//! DOCX header/footer table row mark serializer matching `header/table-mark.ts` (#3902).

use std::collections::HashMap;
use std::fmt::Write as _;

use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::parse_paragraph_xml_with_rels;
use crate::docx::sections::hf_run_format_mark;
use crate::docx::styles::{ParsedStyles, twips_pt, w_attr};
use crate::docx::types::DocxRunStyle;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;

const CELL_BREAK: &str = "\u{E00C}";
const CELL_TAB: &str = "\u{E00D}";

fn margin_side(xml: &str, sides: &[&str]) -> Option<f64> {
    for side in sides {
        if let Some(blk) = find_tag_blocks(xml, side).into_iter().next()
            && let Some(v) = w_attr(split_block(blk).0, "w")
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v >= 0.0)
        {
            return Some(v / 20.0);
        }
    }
    None
}

fn format_num(v: f64) -> String {
    if (v - v.round()).abs() < 1e-6 {
        format!("{}", v.round())
    } else {
        format!("{v}")
    }
}

fn parse_edges(borders_xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    for side in ["top", "bottom", "left", "right", "insideH", "insideV"] {
        let Some(blk) = find_tag_blocks(borders_xml, side).into_iter().next() else {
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
        out.push(format!("{side}:{color}:{}", format_num(size)));
    }
    out
}

fn cell_vmerge(tc_pr: &str) -> &'static str {
    let Some(vm) = find_tag_blocks(tc_pr, "vMerge").into_iter().next() else {
        return "";
    };
    let val = w_attr(split_block(vm).0, "val");
    if val == Some("restart") { "r" } else { "c" }
}

fn cell_spec(tc_pr: &str, tbl_margins: &str) -> String {
    let own = find_tag_blocks(tc_pr, "tcMar")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let side = |names: &[&str], fallback: f64| {
        margin_side(own, names)
            .or_else(|| margin_side(tbl_margins, names))
            .unwrap_or(fallback)
    };
    let fill = find_tag_blocks(tc_pr, "shd")
        .into_iter()
        .next()
        .and_then(|b| w_attr(split_block(b).0, "fill"))
        .filter(|c| c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit()))
        .map_or_else(String::new, str::to_ascii_lowercase);
    let v_align = find_tag_blocks(tc_pr, "vAlign")
        .into_iter()
        .next()
        .and_then(|b| w_attr(split_block(b).0, "val"))
        .unwrap_or("");
    let left = format_num(side(&["left", "start"], 5.4));
    let right = format_num(side(&["right", "end"], 5.4));
    let top = format_num(side(&["top"], 2.0));
    let bottom = format_num(side(&["bottom"], 2.0));
    let vm = cell_vmerge(tc_pr);
    format!("{fill}:{left}:{right}:{v_align}:{top}:{bottom}:{vm}")
}

fn cell_runs_text(
    tc_body: &str,
    styles: &ParsedStyles,
    rels: &HashMap<String, SheetRel>,
) -> String {
    let base_style = DocxRunStyle::default();
    let mut numbering = DocxNumbering::default();
    let mut run_count = 0usize;
    let mut para_strs = Vec::new();
    for p_blk in find_tag_blocks(tc_body, "p") {
        let p_xml = p_blk
            .replace("<w:tab/>", CELL_TAB)
            .replace("<w:ptab/>", CELL_TAB);
        let p = parse_paragraph_xml_with_rels(
            &p_xml,
            styles,
            &mut numbering,
            rels,
            &mut run_count,
            50_000,
        );
        let ppr = find_tag_blocks(split_block(p_blk).1, "pPr")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        let jc = find_tag_blocks(ppr, "jc")
            .into_iter()
            .next()
            .and_then(|b| w_attr(split_block(b).0, "val"))
            .unwrap_or("");
        let (before, after) =
            find_tag_blocks(ppr, "spacing")
                .into_iter()
                .next()
                .map_or((0.0, 0.0), |b| {
                    let a = split_block(b).0;
                    (
                        twips_pt(a, "before").unwrap_or(0.0),
                        twips_pt(a, "after").unwrap_or(0.0),
                    )
                });
        let mut s = String::new();
        if !jc.is_empty() || before > 0.0 || after > 0.0 {
            let _ = write!(
                s,
                "\u{E00A}~{jc}:{}:{}\u{E00B}",
                format_num(before),
                format_num(after)
            );
        }
        for r in &p.runs {
            let chunk = r.style.page_field.as_deref().unwrap_or(&r.text);
            if let Some(mark) = hf_run_format_mark(r, &base_style) {
                s.push_str(&mark);
                s.push_str(chunk);
                s.push_str("\u{E005}\u{E006}");
            } else {
                s.push_str(chunk);
            }
        }
        para_strs.push(s);
    }
    para_strs.join(CELL_BREAK)
}

#[must_use]
pub(crate) fn format_hf_table_rows(
    tbl_xml: &str,
    styles: &ParsedStyles,
    rels: &HashMap<String, SheetRel>,
) -> Vec<String> {
    let body = split_block(tbl_xml).1;
    let grid: Vec<f64> = find_tag_blocks(body, "tblGrid")
        .into_iter()
        .next()
        .map_or_else(Vec::new, |g| {
            find_tag_blocks(split_block(g).1, "gridCol")
                .into_iter()
                .filter_map(|c| w_attr(split_block(c).0, "w")?.parse::<f64>().ok())
                .collect()
        });
    let borders_xml = find_tag_blocks(body, "tblBorders")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let edges = parse_edges(borders_xml);
    let tbl_margins = find_tag_blocks(body, "tblCellMar")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);

    let mut row_lines = Vec::new();
    for tr_blk in find_tag_blocks(body, "tr") {
        let tr_body = split_block(tr_blk).1;
        let mut col = 0usize;
        let mut widths = Vec::new();
        let mut specs = Vec::new();
        let mut cells_text = Vec::new();
        for tc_blk in find_tag_blocks(tr_body, "tc") {
            let cell_body = split_block(tc_blk).1;
            let tc_pr = find_tag_blocks(cell_body, "tcPr")
                .into_iter()
                .next()
                .map_or("", |b| split_block(b).1);
            let span = find_tag_blocks(tc_pr, "gridSpan")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val")?.parse::<usize>().ok())
                .unwrap_or(1)
                .max(1);
            let w: f64 = grid.iter().skip(col).take(span).copied().sum::<f64>() / 20.0;
            col += span;
            widths.push(format_num(w));
            specs.push(cell_spec(tc_pr, tbl_margins));
            cells_text.push(cell_runs_text(cell_body, styles, rels));
        }
        let mark = if grid.is_empty() {
            String::new()
        } else {
            format!(
                "\u{E00A}{}|{}|{}\u{E00B}",
                widths.join(","),
                edges.join(","),
                specs.join(",")
            )
        };
        row_lines.push(format!("{mark}{}", cells_text.join("\t")));
    }
    row_lines
}
