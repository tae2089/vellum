//! DOCX `w:tbl` parser: grid widths, merges, borders, shading, margins, repeat header, nested tables (#3891).

use crate::docx::direct_body_blocks;
use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::parse_paragraph_xml;
use crate::docx::styles::{ParsedStyles, twips_pt, w_attr};
use crate::docx::types::{
    DocxCellMargins, DocxNestedTable, DocxRowHeight, DocxTable, DocxTableBorderSide,
    DocxTableBorders, DocxTableCell,
};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

const MAX_TABLE_DEPTH: usize = 8;

fn normalize_hex(raw: &str) -> Option<String> {
    let s = raw.trim().trim_start_matches('#');
    if s.eq_ignore_ascii_case("auto") || s.len() != 6 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(format!("#{}", s.to_ascii_lowercase()))
}

fn parse_side(blk: &str) -> Option<DocxTableBorderSide> {
    let attrs = split_block(blk).0;
    let style = w_attr(attrs, "val")?;
    if style == "none" || style == "nil" {
        return None;
    }
    let size_pt = w_attr(attrs, "sz")
        .and_then(|s| s.parse::<f64>().ok())
        .map_or(0.5, |v| (v / 8.0).max(0.25));
    let color = w_attr(attrs, "color")
        .and_then(normalize_hex)
        .unwrap_or_else(|| "#111827".to_string());
    Some(DocxTableBorderSide {
        style: style.to_string(),
        color,
        size_pt,
    })
}

fn parse_borders(parent_body: &str, tag: &str) -> Option<DocxTableBorders> {
    let bdr = find_tag_blocks(parent_body, tag).into_iter().next()?;
    let body = split_block(bdr).1;
    let side = |t: &str| {
        find_tag_blocks(body, t)
            .into_iter()
            .next()
            .and_then(parse_side)
    };
    let out = DocxTableBorders {
        top: side("top"),
        bottom: side("bottom"),
        left: side("left").or_else(|| side("start")),
        right: side("right").or_else(|| side("end")),
    };
    (out.top.is_some() || out.bottom.is_some() || out.left.is_some() || out.right.is_some())
        .then_some(out)
}

fn parse_margins(parent_body: &str, tag: &str) -> Option<DocxCellMargins> {
    let blk = find_tag_blocks(parent_body, tag).into_iter().next()?;
    let body = split_block(blk).1;
    let side = |t: &str| {
        find_tag_blocks(body, t)
            .into_iter()
            .next()
            .and_then(|b| twips_pt(split_block(b).0, "w"))
    };
    let m = DocxCellMargins {
        top: side("top"),
        bottom: side("bottom"),
        left: side("left").or_else(|| side("start")),
        right: side("right").or_else(|| side("end")),
    };
    (m.top.is_some() || m.bottom.is_some() || m.left.is_some() || m.right.is_some()).then_some(m)
}

/// Returns direct child XML elements matching `local_name` without descending into nested tables.
fn direct_children<'a>(xml: &'a str, local_name: &str) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while cursor < xml.len() {
        let Some(rel) = xml[cursor..].find('<') else {
            break;
        };
        let start = cursor + rel;
        if xml[start..].starts_with("</") || xml[start..].starts_with("<?") {
            cursor = xml[start..].find('>').map_or(xml.len(), |g| start + g + 1);
            continue;
        }
        if xml[start..].starts_with("<!--") {
            cursor = xml[start..]
                .find("-->")
                .map_or(xml.len(), |g| start + g + 3);
            continue;
        }
        let Some(gt) = xml[start..].find('>') else {
            break;
        };
        let head = &xml[start + 1..start + gt];
        let full = head
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("");
        let local = full.rsplit(':').next().unwrap_or(full);
        if head.ends_with('/') {
            if local == local_name {
                out.push(&xml[start..=start + gt]);
            }
            cursor = start + gt + 1;
            continue;
        }
        let open_pat = format!("<{full}");
        let close_pat = format!("</{full}>");
        let mut depth = 1usize;
        let mut scan = start + gt + 1;
        let mut end = xml.len();
        while depth > 0 && scan < xml.len() {
            let next_o = xml[scan..].find(&open_pat).map(|i| scan + i);
            let next_c = xml[scan..].find(&close_pat).map(|i| scan + i);
            match (next_o, next_c) {
                (Some(o), Some(c)) if o < c => {
                    let after = xml.as_bytes().get(o + open_pat.len()).copied();
                    if matches!(after, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/')) {
                        let o_gt = xml[o..].find('>').map_or(xml.len(), |g| o + g);
                        if !xml[o..o_gt].ends_with('/') {
                            depth += 1;
                        }
                        scan = o_gt + 1;
                    } else {
                        scan = o + open_pat.len();
                    }
                }
                (_, Some(c)) => {
                    depth -= 1;
                    if depth == 0 {
                        end = c + close_pat.len();
                        break;
                    }
                    scan = c + close_pat.len();
                }
                _ => break,
            }
        }
        if local == local_name {
            out.push(&xml[start..end]);
        }
        cursor = end;
    }
    out
}

#[allow(clippy::fn_params_excessive_bools)]
fn merge_edge_borders(
    cell_bdr: Option<DocxTableBorders>,
    tbl_bdr: Option<&DocxTableBorders>,
    is_top: bool,
    is_bottom: bool,
    is_left: bool,
    is_right: bool,
) -> Option<DocxTableBorders> {
    let mut b = cell_bdr.unwrap_or_default();
    if let Some(tb) = tbl_bdr {
        if is_top && b.top.is_none() {
            b.top.clone_from(&tb.top);
        }
        if is_bottom && b.bottom.is_none() {
            b.bottom.clone_from(&tb.bottom);
        }
        if is_left && b.left.is_none() {
            b.left.clone_from(&tb.left);
        }
        if is_right && b.right.is_none() {
            b.right.clone_from(&tb.right);
        }
    }
    (b.top.is_some() || b.bottom.is_some() || b.left.is_some() || b.right.is_some()).then_some(b)
}

#[allow(clippy::too_many_lines, clippy::similar_names)]
pub(crate) fn parse_table_xml(
    tbl_xml: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    run_count: &mut usize,
    max_runs: usize,
    depth: usize,
) -> DocxTable {
    let tbl_body = split_block(tbl_xml).1;
    let tbl_pr = direct_children(tbl_body, "tblPr")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let bidi_visual = !find_tag_blocks(tbl_pr, "bidiVisual").is_empty();
    let tbl_borders = parse_borders(tbl_pr, "tblBorders");
    let tbl_margins = parse_margins(tbl_pr, "tblCellMar");

    let col_widths: Vec<f64> = direct_children(tbl_body, "tblGrid")
        .into_iter()
        .next()
        .map_or_else(Vec::new, |g| {
            find_tag_blocks(split_block(g).1, "gridCol")
                .into_iter()
                .filter_map(|c| twips_pt(split_block(c).0, "w"))
                .collect()
        });

    let raw_rows = direct_children(tbl_body, "tr");
    let row_count = raw_rows.len();
    let mut header_row_count = 0usize;
    let mut still_header = true;
    let mut row_heights: Vec<Option<DocxRowHeight>> = Vec::with_capacity(row_count);
    let mut rows = Vec::with_capacity(row_count);

    for (r_idx, tr_xml) in raw_rows.into_iter().enumerate() {
        let tr_body = split_block(tr_xml).1;
        let tr_pr = direct_children(tr_body, "trPr")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        let is_hdr = !find_tag_blocks(tr_pr, "tblHeader").is_empty();
        if still_header && is_hdr {
            header_row_count += 1;
        } else {
            still_header = false;
        }
        let rh = find_tag_blocks(tr_pr, "trHeight")
            .into_iter()
            .next()
            .and_then(|b| {
                let a = split_block(b).0;
                let height_pt = twips_pt(a, "val")?;
                let rule = match w_attr(a, "hRule") {
                    Some("exact") => "exact",
                    Some("atLeast") => "atLeast",
                    _ => "auto",
                }
                .to_string();
                Some(DocxRowHeight { height_pt, rule })
            });
        row_heights.push(rh);

        let raw_cells = direct_children(tr_body, "tc");
        let cell_count = raw_cells.len();
        let mut row_cells = Vec::with_capacity(cell_count);
        for (c_idx, tc_xml) in raw_cells.into_iter().enumerate() {
            let tc_body = split_block(tc_xml).1;
            let tc_pr = direct_children(tc_body, "tcPr")
                .into_iter()
                .next()
                .map_or("", |b| split_block(b).1);
            let col_span = find_tag_blocks(tc_pr, "gridSpan")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val")?.parse::<usize>().ok())
                .unwrap_or(1)
                .max(1);
            let v_merge = find_tag_blocks(tc_pr, "vMerge")
                .into_iter()
                .next()
                .map(|b| {
                    if w_attr(split_block(b).0, "val") == Some("restart") {
                        "restart"
                    } else {
                        "continue"
                    }
                });
            let shading = find_tag_blocks(tc_pr, "shd")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "fill"))
                .and_then(normalize_hex);
            let text_direction = find_tag_blocks(tc_pr, "textDirection")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val").map(str::to_string));
            let cell_bdr = parse_borders(tc_pr, "tcBorders");
            let borders = merge_edge_borders(
                cell_bdr,
                tbl_borders.as_ref(),
                r_idx == 0,
                r_idx + 1 == row_count,
                c_idx == 0,
                c_idx + 1 == cell_count,
            );
            let first_side = borders.as_ref().and_then(|b| {
                b.top
                    .as_ref()
                    .or(b.bottom.as_ref())
                    .or(b.left.as_ref())
                    .or(b.right.as_ref())
            });
            let border_color = first_side.map(|s| s.color.clone());
            let border_size_pt = first_side.map(|s| s.size_pt);
            let margins = parse_margins(tc_pr, "tcMar").or_else(|| tbl_margins.clone());

            let mut paragraphs = Vec::new();
            let mut nested_tables = Vec::new();
            for (kind, blk) in direct_body_blocks(tc_body) {
                if kind == "p" {
                    paragraphs.push(parse_paragraph_xml(
                        blk, styles, numbering, run_count, max_runs,
                    ));
                } else if kind == "tbl" && depth < MAX_TABLE_DEPTH {
                    let tbl =
                        parse_table_xml(blk, styles, numbering, run_count, max_runs, depth + 1);
                    nested_tables.push(DocxNestedTable {
                        before: paragraphs.len(),
                        table: tbl,
                    });
                }
            }
            row_cells.push(DocxTableCell {
                col_span,
                paragraphs,
                nested_tables: (!nested_tables.is_empty()).then_some(nested_tables),
                v_merge,
                shading,
                border_color,
                border_size_pt,
                borders,
                margins,
                text_direction,
            });
        }
        rows.push(row_cells);
    }

    let has_rh = row_heights.iter().any(Option::is_some);
    DocxTable {
        kind: "table",
        col_widths,
        rows,
        bidi_visual,
        header_row_count: (header_row_count > 0).then_some(header_row_count),
        row_heights: has_rh.then_some(row_heights),
        borders: tbl_borders,
    }
}
