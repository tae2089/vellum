//! PPTX table and table-style parser (`p:graphicFrame` -> `a:tbl`) (#3885).

use std::collections::HashMap;

use crate::pptx::shapes::BoxPt;
use crate::pptx::shapes_geom::{parse_emu_pt, read_box_from_xfrm};
pub use crate::pptx::table_types::{
    PptxRunOverride, PptxTable, PptxTableBorderSide, PptxTableBorders, PptxTableCell,
    PptxTablePalette,
};
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color, split_block};
use crate::pptx::types::{PptxParagraph, PptxRun};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::{decode_entities_bounded, find_attr};

#[must_use]
pub fn parse_table_styles_xml(
    xml: &str,
    theme: &PptxThemeColors,
) -> HashMap<String, PptxTablePalette> {
    let mut map = HashMap::new();
    for st in find_tag_blocks(xml, "tblStyle") {
        let (attrs, body) = split_block(st);
        let Some(id) = find_attr(attrs, "styleId") else {
            continue;
        };
        let fill_of = |tag: &str| {
            find_tag_blocks(body, tag)
                .into_iter()
                .next()
                .and_then(|b| {
                    find_tag_blocks(split_block(b).1, "solidFill")
                        .into_iter()
                        .next()
                })
                .and_then(|f| resolve_drawing_color(split_block(f).1, theme))
        };
        let text_of = |tag: &str| {
            find_tag_blocks(body, tag)
                .into_iter()
                .next()
                .and_then(|b| {
                    find_tag_blocks(split_block(b).1, "tcTxStyle")
                        .into_iter()
                        .next()
                })
                .and_then(|t| resolve_drawing_color(split_block(t).1, theme))
        };
        let border_color = find_tag_blocks(body, "wholeTbl")
            .into_iter()
            .next()
            .and_then(|b| find_tag_blocks(split_block(b).1, "ln").into_iter().next())
            .and_then(|ln| resolve_drawing_color(split_block(ln).1, theme));
        map.insert(
            id.to_ascii_lowercase(),
            PptxTablePalette {
                header_fill: fill_of("firstRow"),
                header_text: text_of("firstRow"),
                band_fill: fill_of("band1H"),
                body_fill: fill_of("wholeTbl"),
                border_color,
            },
        );
    }
    map
}

#[allow(clippy::option_option)]
fn parse_border_side(
    tc_pr_body: &str,
    tag: &str,
    theme: &PptxThemeColors,
) -> Option<Option<PptxTableBorderSide>> {
    let ln = find_tag_blocks(tc_pr_body, tag).into_iter().next()?;
    let (attrs, body) = split_block(ln);
    if !find_tag_blocks(body, "noFill").is_empty() {
        return Some(None);
    }
    let width = parse_emu_pt(attrs, "w").unwrap_or(1.0);
    let color = resolve_drawing_color(body, theme)?;
    Some(Some(PptxTableBorderSide { color, width }))
}

#[allow(clippy::similar_names, clippy::too_many_lines)]
fn parse_cell_paragraphs(
    tc_body: &str,
    theme: &PptxThemeColors,
) -> (String, Vec<PptxParagraph>, Vec<Vec<PptxRunOverride>>) {
    let mut paragraphs = Vec::new();
    let mut run_overrides = Vec::new();
    let mut cell_texts = Vec::new();
    let mut budget = 0usize;
    let tx_body = find_tag_blocks(tc_body, "txBody")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);

    for p_blk in find_tag_blocks(tx_body, "p") {
        let p_body = split_block(p_blk).1;
        let ppr_attrs = find_tag_blocks(p_body, "pPr")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).0);
        let align = match find_attr(ppr_attrs, "algn") {
            Some("ctr") => "center",
            Some("r") => "right",
            _ => "left",
        }
        .to_string();
        let mut runs = Vec::new();
        let mut overrides = Vec::new();
        let mut p_text = String::new();
        for (tag, r_blk) in crate::docx::paragraphs::direct_inline_children(p_body) {
            if tag != "r" && tag != "fld" {
                continue;
            }
            let r_body = split_block(r_blk).1;
            let t_raw = find_tag_blocks(r_body, "t")
                .into_iter()
                .next()
                .map_or("", |b| split_block(b).1);
            let text =
                decode_entities_bounded(t_raw, &mut budget).unwrap_or_else(|_| t_raw.to_string());
            if text.is_empty() {
                continue;
            }
            let (rpr_attrs, rpr_body) = find_tag_blocks(r_body, "rPr")
                .into_iter()
                .next()
                .map_or(("", ""), split_block);
            let sz_raw = find_attr(rpr_attrs, "sz").and_then(|s| s.parse::<f64>().ok());
            let b_raw = find_attr(rpr_attrs, "b");
            let col_raw = resolve_drawing_color(rpr_body, theme);
            let has_font_size = sz_raw.is_some();
            let has_bold = b_raw.is_some();
            let has_color = col_raw.is_some();
            let font_size = sz_raw.map_or(11.0, |v| v / 100.0);
            let bold = b_raw.is_some_and(|v| v == "1" || v == "true");
            let color = col_raw.unwrap_or_else(|| "#0f172a".to_string());
            p_text.push_str(&text);
            overrides.push(PptxRunOverride {
                has_bold,
                has_color,
                has_font_size,
            });
            runs.push(PptxRun {
                text,
                font_size,
                bold,
                italic: find_attr(rpr_attrs, "i")
                    .is_some_and(|v| v == "1" || v == "true")
                    .then_some(true),
                underline: None,
                strike: None,
                baseline: None,
                font_family: None,
                east_asia_font: None,
                cs_font: None,
                color,
                hyperlink: None,
                dest_slide_path: None,
                dest_slide_index: None,
            });
        }
        let first_fs = runs.first().map_or(11.0, |r| r.font_size);
        let first_b = runs.first().is_some_and(|r| r.bold);
        let first_c = runs
            .first()
            .map_or_else(|| "#0f172a".to_string(), |r| r.color.clone());
        cell_texts.push(p_text.clone());
        paragraphs.push(PptxParagraph {
            text: p_text,
            font_size: first_fs,
            bold: first_b,
            color: first_c,
            align,
            runs: Some(runs),
            list_marker: None,
            bullet_color: None,
            bullet_font_size: None,
            bullet_image_path: None,
            margin_left: None,
            indent: None,
            line_spacing_pct: None,
            line_spacing_pts: None,
            space_before: None,
            space_after: None,
            tab_stops: None,
            rtl: None,
            warning: None,
        });
        run_overrides.push(overrides);
    }
    (cell_texts.join("\n"), paragraphs, run_overrides)
}

#[allow(clippy::too_many_lines, clippy::similar_names)]
pub(crate) fn parse_graphic_frame_table(
    gf_body: &str,
    theme: &PptxThemeColors,
    table_styles: &HashMap<String, PptxTablePalette>,
) -> Option<(BoxPt, PptxTable)> {
    let tbl_blk = find_tag_blocks(gf_body, "tbl").into_iter().next()?;
    let xfrm = find_tag_blocks(gf_body, "xfrm").into_iter().next()?;
    let raw_box = read_box_from_xfrm(split_block(xfrm).1)?;
    let tbl_body = split_block(tbl_blk).1;

    let (tbl_pr_attrs, tbl_pr_body) = find_tag_blocks(tbl_body, "tblPr")
        .into_iter()
        .next()
        .map_or(("", ""), split_block);
    let bool_flag = |name: &str| {
        find_attr(tbl_pr_attrs, name).map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
    };
    let table_style_id = find_tag_blocks(tbl_pr_body, "tableStyleId")
        .into_iter()
        .next()
        .map(|b| split_block(b).1.trim().to_string())
        .filter(|s| !s.is_empty());
    let table_style_palette = table_style_id
        .as_deref()
        .and_then(|id| table_styles.get(&id.to_ascii_lowercase()).cloned());

    let col_widths: Vec<f64> = find_tag_blocks(tbl_body, "tblGrid")
        .into_iter()
        .next()
        .map_or_else(Vec::new, |g| {
            find_tag_blocks(split_block(g).1, "gridCol")
                .into_iter()
                .filter_map(|c| parse_emu_pt(split_block(c).0, "w"))
                .collect()
        });

    let mut rows = Vec::new();
    let mut cells = Vec::new();
    let mut row_heights = Vec::new();
    for tr_blk in find_tag_blocks(tbl_body, "tr") {
        let (tr_attrs, tr_body) = split_block(tr_blk);
        if let Some(h) = parse_emu_pt(tr_attrs, "h") {
            row_heights.push(h);
        }
        let mut row_texts = Vec::new();
        let mut row_cells = Vec::new();
        for tc_blk in find_tag_blocks(tr_body, "tc") {
            let (tc_attrs, tc_body) = split_block(tc_blk);
            let col_span = find_attr(tc_attrs, "gridSpan")
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|n| *n > 1);
            let row_span = find_attr(tc_attrs, "rowSpan")
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|n| *n > 1);
            let h_merge = find_attr(tc_attrs, "hMerge")
                .is_some_and(|v| v == "1" || v == "true")
                .then_some(true);
            let v_merge = find_attr(tc_attrs, "vMerge")
                .is_some_and(|v| v == "1" || v == "true")
                .then_some(true);
            let (tc_pr_attrs, tc_pr_body) = find_tag_blocks(tc_body, "tcPr")
                .into_iter()
                .next()
                .map_or(("", ""), split_block);
            let fill_color = find_tag_blocks(tc_pr_body, "solidFill")
                .into_iter()
                .next()
                .and_then(|f| resolve_drawing_color(split_block(f).1, theme));
            let left = parse_border_side(tc_pr_body, "lnL", theme);
            let right = parse_border_side(tc_pr_body, "lnR", theme);
            let top = parse_border_side(tc_pr_body, "lnT", theme);
            let bottom = parse_border_side(tc_pr_body, "lnB", theme);
            let first_side = left
                .as_ref()
                .and_then(Option::as_ref)
                .or_else(|| right.as_ref().and_then(Option::as_ref))
                .or_else(|| top.as_ref().and_then(Option::as_ref))
                .or_else(|| bottom.as_ref().and_then(Option::as_ref));
            let border_color = first_side.map(|s| s.color.clone());
            let border_width = first_side.map(|s| s.width);
            let has_borders =
                left.is_some() || right.is_some() || top.is_some() || bottom.is_some();
            let borders = has_borders.then_some(PptxTableBorders {
                left,
                right,
                top,
                bottom,
            });
            let anchor = find_attr(tc_pr_attrs, "anchor")
                .filter(|v| matches!(*v, "t" | "ctr" | "b"))
                .map(str::to_string);
            let vert = find_attr(tc_pr_attrs, "vert")
                .filter(|v| *v != "horz")
                .map(str::to_string);
            let (text, paragraphs, run_overrides) = parse_cell_paragraphs(tc_body, theme);
            row_texts.push(text.clone());
            row_cells.push(PptxTableCell {
                text,
                paragraphs,
                run_overrides,
                fill_color,
                border_color,
                border_width,
                borders,
                col_span,
                row_span,
                h_merge,
                v_merge,
                anchor,
                vert,
            });
        }
        rows.push(row_texts);
        cells.push(row_cells);
    }

    let table = PptxTable {
        x: raw_box.x,
        y: raw_box.y,
        width: raw_box.w,
        height: raw_box.h,
        rows,
        cells,
        col_widths: (!col_widths.is_empty()).then_some(col_widths),
        row_heights: (!row_heights.is_empty()).then_some(row_heights),
        rtl: bool_flag("rtl").filter(|b| *b),
        first_row: bool_flag("firstRow").filter(|b| *b),
        last_row: bool_flag("lastRow").filter(|b| *b),
        first_col: bool_flag("firstCol").filter(|b| *b),
        last_col: bool_flag("lastCol").filter(|b| *b),
        band_row: bool_flag("bandRow").filter(|b| *b),
        band_col: bool_flag("bandCol").filter(|b| *b),
        table_style_id,
        table_style_palette,
    };
    Some((raw_box, table))
}
