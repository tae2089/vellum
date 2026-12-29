//! DOCX `w:tbl` parser: grid widths, merges, borders, shading, margins, repeat header, cell floats (#3891).

use std::collections::HashMap;

use crate::docx::direct_body_blocks;
use crate::docx::media::collect_media_paths_from_runs;
use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::{DocxParaEnv, parse_paragraph_xml_full};
use crate::docx::run_effects::parse_shading_fill_and_pattern;
use crate::docx::shapes::parse_drawing_shapes;
use crate::docx::styles::{
    DocxStyleDef, ParsedStyles, parse_toggle, resolve_table_style, twips_pt, w_attr,
};
use crate::docx::table_borders::{
    direct_children, parse_margins, parse_raw_borders, parse_table_float_props,
    raw_to_table_borders, resolve_cell_borders,
};
use crate::docx::table_types::{
    DocxCellMediaBlock, DocxNestedTable, DocxRowHeight, DocxRowSetting, DocxTable, DocxTableCell,
    PlacedCellMedia,
};
use crate::docx::types::DocxParseError;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;

const MAX_TABLE_DEPTH: usize = 8;
const DOCX_MAX_GRID_SPAN: usize = 64;

pub(crate) struct TableParseEnv<'a> {
    pub styles: &'a ParsedStyles,
    pub numbering: &'a mut DocxNumbering,
    pub rels: &'a HashMap<String, SheetRel>,
    pub num_rels: Option<&'a HashMap<String, SheetRel>>,
    pub existing_media: Option<&'a [String]>,
    pub auto_space_pt: f64,
    pub run_count: &'a mut usize,
    pub max_runs: usize,
    pub warnings: &'a mut Vec<String>,
    pub media_paths: &'a mut Vec<String>,
}

pub(crate) fn parse_table_xml(
    tbl_xml: &str,
    styles: &ParsedStyles,
    numbering: &mut DocxNumbering,
    run_count: &mut usize,
    max_runs: usize,
    depth: usize,
) -> Result<DocxTable, DocxParseError> {
    let empty_rels = HashMap::new();
    let mut warnings = Vec::new();
    let mut media_paths = Vec::new();
    let mut env = TableParseEnv {
        styles,
        numbering,
        rels: &empty_rels,
        num_rels: None,
        existing_media: None,
        auto_space_pt: 14.0,
        run_count,
        max_runs,
        warnings: &mut warnings,
        media_paths: &mut media_paths,
    };
    parse_table_xml_full(tbl_xml, &mut env, depth)
}

#[allow(clippy::too_many_lines, clippy::similar_names)]
pub(crate) fn parse_table_xml_full(
    tbl_xml: &str,
    env: &mut TableParseEnv<'_>,
    depth: usize,
) -> Result<DocxTable, DocxParseError> {
    let tbl_body = split_block(tbl_xml).1;
    let tbl_pr = direct_children(tbl_body, "tblPr")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let bidi_visual = !find_tag_blocks(tbl_pr, "bidiVisual").is_empty();
    let fixed_layout = find_tag_blocks(tbl_pr, "tblLayout")
        .into_iter()
        .next()
        .is_some_and(|b| w_attr(split_block(b).0, "type") == Some("fixed"))
        .then_some(true);
    let tbl_style_id = find_tag_blocks(tbl_pr, "tblStyle")
        .into_iter()
        .next()
        .and_then(|b| w_attr(split_block(b).0, "val"));
    let tbl_style: Option<DocxStyleDef> = resolve_table_style(env.styles, tbl_style_id);
    let tbl_extra = tbl_style_id.and_then(|id| env.styles.table_style_regions.get(id));
    let use_first_row = tbl_extra
        .is_some_and(|e| e.first_row_rpr.is_some() || e.first_row_shading.is_some())
        && find_tag_blocks(tbl_pr, "tblLook")
            .into_iter()
            .next()
            .is_none_or(|b| !matches!(w_attr(split_block(b).0, "firstRow"), Some("0" | "false")));
    let raw_tbl_borders = parse_raw_borders(tbl_pr, "tblBorders")
        .or_else(|| tbl_extra.and_then(|e| e.tbl_borders.clone()));
    let tbl_borders = raw_to_table_borders(raw_tbl_borders.as_ref());
    let tbl_margins = parse_margins(tbl_pr, "tblCellMar");
    let align = find_tag_blocks(tbl_pr, "jc")
        .into_iter()
        .next()
        .and_then(|b| match w_attr(split_block(b).0, "val") {
            Some("center") => Some("center".to_string()),
            Some("right" | "end") => Some("right".to_string()),
            Some("left" | "start") => Some("left".to_string()),
            _ => None,
        });
    let indent_pt = find_tag_blocks(tbl_pr, "tblInd")
        .into_iter()
        .next()
        .and_then(|b| twips_pt(split_block(b).0, "w"));
    let floating = parse_table_float_props(tbl_pr);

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
    let mut row_grid_before: Vec<usize> = Vec::with_capacity(row_count);
    let mut row_settings: Vec<Option<DocxRowSetting>> = Vec::with_capacity(row_count);
    let mut rows = Vec::with_capacity(row_count);

    for (r_idx, tr_xml) in raw_rows.into_iter().enumerate() {
        let tr_body = split_block(tr_xml).1;
        let tr_pr = direct_children(tr_body, "trPr")
            .into_iter()
            .next()
            .map_or("", |b| split_block(b).1);
        let is_hdr = parse_toggle(tr_pr, "tblHeader") == Some(true);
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
        let gb = find_tag_blocks(tr_pr, "gridBefore")
            .into_iter()
            .next()
            .and_then(|b| w_attr(split_block(b).0, "val")?.parse::<usize>().ok())
            .unwrap_or(0);
        row_grid_before.push(gb);
        let cant_split = (parse_toggle(tr_pr, "cantSplit") == Some(true)).then_some(true);
        row_settings.push(cant_split.map(|cs| DocxRowSetting {
            cant_split: Some(cs),
            ..DocxRowSetting::default()
        }));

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
            if col_span > DOCX_MAX_GRID_SPAN {
                return Err(DocxParseError::document_open_failed(format!(
                    "DOCX gridSpan exceeds {DOCX_MAX_GRID_SPAN}."
                )));
            }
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
            let (shading_raw, shading_pattern) = parse_shading_fill_and_pattern(tc_pr);
            let shading = shading_raw.or_else(|| {
                (r_idx == 0 && use_first_row)
                    .then(|| tbl_extra.and_then(|e| e.first_row_shading.clone()))
                    .flatten()
            });
            let row_style: Option<DocxStyleDef> = if r_idx == 0
                && use_first_row
                && let Some(fr_rpr) = tbl_extra.and_then(|e| e.first_row_rpr.as_ref())
            {
                let mut merged = tbl_style.clone().unwrap_or_default();
                merged.apply_rpr_over(fr_rpr);
                Some(merged)
            } else {
                None
            };
            let cell_tbl_style = row_style.as_ref().or(tbl_style.as_ref());
            let text_direction = find_tag_blocks(tc_pr, "textDirection")
                .into_iter()
                .next()
                .and_then(|b| w_attr(split_block(b).0, "val").map(str::to_string));
            let no_wrap = (parse_toggle(tc_pr, "noWrap") == Some(true)).then_some(true);
            let hide_mark = (parse_toggle(tc_pr, "hideMark") == Some(true)).then_some(true);
            let raw_cell_bdr = parse_raw_borders(tc_pr, "tcBorders");
            let borders = resolve_cell_borders(
                raw_cell_bdr.as_ref(),
                raw_tbl_borders.as_ref(),
                r_idx == 0,
                r_idx + 1 == row_count,
                c_idx == 0,
                c_idx + 1 == cell_count,
            );
            let first_vis = borders.as_ref().and_then(|b| {
                [&b.top, &b.bottom, &b.left, &b.right]
                    .into_iter()
                    .flatten()
                    .find(|s| !matches!(s.style.as_str(), "none" | "nil"))
            });
            let border_color = first_vis.map(|s| s.color.clone());
            let border_size_pt = first_vis.map(|s| s.size_pt);
            let margins = parse_margins(tc_pr, "tcMar").or_else(|| tbl_margins.clone());

            let mut paragraphs = Vec::new();
            let mut media = Vec::new();
            let mut nested_tables = Vec::new();
            for (kind, blk) in direct_body_blocks(tc_body) {
                if kind == "p" {
                    let shapes = parse_drawing_shapes(
                        blk,
                        env.styles,
                        env.numbering,
                        env.rels,
                        env.run_count,
                        env.max_runs,
                    );
                    let mut p_env = DocxParaEnv {
                        styles: env.styles,
                        table_style: cell_tbl_style,
                        numbering: env.numbering,
                        rels: env.rels,
                        num_rels: env.num_rels,
                        existing_media: env.existing_media,
                        auto_space_pt: env.auto_space_pt,
                        run_count: env.run_count,
                        max_runs: env.max_runs,
                        warnings: env.warnings,
                    };
                    let mut p = parse_paragraph_xml_full(blk, &mut p_env);
                    if let Some(img) = &p.list_marker_image {
                        env.media_paths.push(img.media_path.clone());
                    }
                    collect_media_paths_from_runs(&p.runs, env.media_paths);
                    let before = paragraphs.len();
                    let p_align = (p.align != "left").then(|| p.align.clone());
                    for sh in shapes {
                        media.push(PlacedCellMedia {
                            block: DocxCellMediaBlock::Shape(Box::new(sh)),
                            align: p_align.clone(),
                            indent_pt: (p.indent_left > 0.0).then_some(p.indent_left),
                            indent_right_pt: p.indent_right,
                            before,
                        });
                    }
                    p.runs.retain(|r| {
                        if let Some(crate::docx::types::DocxInlineMedia::Image(img)) =
                            &r.style.inline
                            && img.floating == Some(true)
                        {
                            media.push(PlacedCellMedia {
                                block: DocxCellMediaBlock::Image(img.clone()),
                                align: p_align.clone(),
                                indent_pt: (p.indent_left > 0.0).then_some(p.indent_left),
                                indent_right_pt: p.indent_right,
                                before,
                            });
                            return false;
                        }
                        true
                    });
                    if !p.runs.is_empty() || media.iter().all(|m| m.before != before) {
                        paragraphs.push(p);
                    }
                } else if kind == "tbl" && depth < MAX_TABLE_DEPTH {
                    let tbl = parse_table_xml_full(blk, env, depth + 1)?;
                    nested_tables.push(DocxNestedTable {
                        before: paragraphs.len(),
                        table: tbl,
                    });
                }
            }
            row_cells.push(DocxTableCell {
                col_span,
                paragraphs,
                media: (!media.is_empty()).then_some(media),
                nested_tables: (!nested_tables.is_empty()).then_some(nested_tables),
                v_merge,
                shading,
                shading_pattern,
                border_color,
                border_size_pt,
                borders,
                margins,
                text_direction,
                no_wrap,
                hide_mark,
            });
        }
        rows.push(row_cells);
    }

    let has_rh = row_heights.iter().any(Option::is_some);
    let has_gb = row_grid_before.iter().any(|&v| v > 0);
    let has_rs = row_settings.iter().any(Option::is_some);
    Ok(DocxTable {
        kind: "table",
        fixed_layout,
        col_widths,
        rows,
        bidi_visual,
        header_row_count: (header_row_count > 0).then_some(header_row_count),
        align,
        indent_pt,
        row_heights: has_rh.then_some(row_heights),
        row_grid_before: has_gb.then_some(row_grid_before),
        row_settings: has_rs.then_some(row_settings),
        floating,
        borders: tbl_borders,
    })
}
