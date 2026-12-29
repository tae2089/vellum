//! The cells of one row: merges, style regions, borders and content.

use super::props::{self, RowProps};
use super::style::{self, CellPosition, Pattern, Region, TableLook, TableStyle};
use super::xml::{align, child, current, first, points, toggle, val};
use super::{MAX_TABLE_COLS, TableParseEnv, parse_table};
use crate::docx::direct_body_blocks;
use crate::docx::media::collect_media_paths_from_runs;
use crate::docx::paragraphs::{DocxParaEnv, parse_paragraph_blocks};
use crate::docx::styles::{DocxStyleDef, ParsedStyles, resolve_table_style, w_attr};
use crate::docx::table_borders::{
    OuterEdges, direct_children, is_visible, parse_raw_borders, resolve_cell_borders,
};
use crate::docx::table_types::{
    DocxCellMediaBlock, DocxNestedTable, DocxTableCell, PlacedCellMedia,
};
use crate::docx::types::{DocxBlock, DocxParagraph, DocxParseError};
use crate::pptx::theme::split_block;

const MAX_TABLE_DEPTH: usize = 8;
const MAX_GRID_SPAN: usize = 64;
const MAX_STYLE_DEPTH: usize = 16;

/// What every cell of a table shares.
pub(super) struct TableContext<'a> {
    pub style_id: Option<&'a str>,
    pub style: Option<TableStyle>,
    pub look: TableLook,
    pub legacy_border: (Option<String>, Option<f64>),
    pub last_row: usize,
    pub total_cols: usize,
    pub depth: usize,
}

fn span_error() -> DocxParseError {
    DocxParseError::document_open_failed(format!("DOCX gridSpan exceeds {MAX_GRID_SPAN}."))
}

/// `(body, span)` of the shown cells, with `w:hMerge` continuations joined to their owner.
fn horizontal_cells(tr_body: &str) -> Result<Vec<(&str, usize)>, DocxParseError> {
    let mut out: Vec<(&str, usize)> = Vec::new();
    let mut merging = false;
    for tc in direct_children(tr_body, "tc") {
        let body = split_block(tc).1;
        let tc_pr_xml = current(child(body, "tcPr"));
        let tc_pr: &str = &tc_pr_xml;
        // A cell deleted under change tracking is not part of the shown table.
        if first(tc_pr, "cellDel").is_some() {
            continue;
        }
        let span = val(tc_pr, "gridSpan")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(1)
            .max(1);
        if span > MAX_GRID_SPAN {
            return Err(span_error());
        }
        let merge = first(tc_pr, "hMerge").map(|(a, _)| w_attr(a, "val").unwrap_or("continue"));
        if merge == Some("continue")
            && merging
            && let Some(owner) = out.last_mut()
        {
            owner.1 = owner.1.saturating_add(span);
            if owner.1 > MAX_GRID_SPAN {
                return Err(span_error());
            }
            continue;
        }
        merging = merge == Some("restart");
        out.push((body, span));
    }
    Ok(out)
}

pub(super) fn parse_row(
    tr_body: &str,
    row: usize,
    grid_before: usize,
    table: &TableContext<'_>,
    props: &RowProps,
    env: &mut TableParseEnv<'_>,
    pending: &mut Vec<String>,
) -> Result<Vec<DocxTableCell>, DocxParseError> {
    let mut column = grid_before;
    let mut cells = Vec::new();
    for (body, span) in horizontal_cells(tr_body)? {
        let at = CellPosition {
            row,
            last_row: table.last_row,
            col_start: column,
            col_end: column.saturating_add(span),
            total_cols: table.total_cols,
        };
        column = at.col_end;
        if column > MAX_TABLE_COLS {
            return Err(DocxParseError::document_open_failed(format!(
                "DOCX table cols exceed {MAX_TABLE_COLS}."
            )));
        }
        cells.push(parse_cell(body, span, at, table, props, env, pending)?);
    }
    Ok(cells)
}

fn parse_cell(
    tc_body: &str,
    col_span: usize,
    at: CellPosition,
    table: &TableContext<'_>,
    props: &RowProps,
    env: &mut TableParseEnv<'_>,
    pending: &mut Vec<String>,
) -> Result<DocxTableCell, DocxParseError> {
    let tc_pr_xml = current(child(tc_body, "tcPr"));
    let tc_pr: &str = &tc_pr_xml;
    let region = table
        .style
        .as_ref()
        .map_or_else(Region::default, |s| s.cell(table.look, at));

    let own_pattern = style::shading_pattern(tc_pr);
    let shading_pattern = match own_pattern {
        Pattern::Unset => region.pattern.clone().value(),
        stated => stated.value(),
    };
    let inherited = props.shading.clone().or_else(|| region.shading.clone());
    let shading = cell_shading(tc_pr, inherited).filter(|s| !s.is_empty());

    let tc_borders = first(tc_pr, "tcBorders").map(|b| b.1);
    let borders = (props.has_borders || tc_borders.is_some()).then(|| {
        resolve_cell_borders(
            parse_raw_borders(tc_pr, "tcBorders").as_ref(),
            props.borders.as_ref(),
            &props.row_edges,
            OuterEdges {
                top: at.row == 0,
                bottom: at.row == at.last_row,
                left: at.col_start == 0,
                right: at.col_end >= at.total_cols,
            },
        )
    });
    let (border_color, border_size_pt) = if let Some(b) = &borders {
        let seen = [&b.top, &b.bottom, &b.left, &b.right]
            .into_iter()
            .flatten()
            .find(|side| is_visible(side));
        (seen.map(|s| s.color.clone()), seen.map(|s| s.size_pt))
    } else {
        let own = style::border_summary(tc_borders.unwrap_or_default());
        (
            own.0
                .or_else(|| table.legacy_border.0.clone())
                .or_else(|| region.border_color.clone()),
            own.1.or(table.legacy_border.1).or(region.border_size),
        )
    };

    let v_align = val(tc_pr, "vAlign")
        .map(str::to_string)
        .or_else(|| region.v_align.clone())
        .filter(|v| v == "center" || v == "bottom");
    let (width_pt, width_share) = props::cell_width(tc_pr);
    let on = |tag| toggle(tc_pr, tag).filter(|on| *on);
    let cell_style = cell_style(table, &region, env);
    let content = cell_content(tc_body, cell_style.as_ref(), table.depth, env, pending)?;
    Ok(DocxTableCell {
        col_span,
        paragraphs: content.paragraphs,
        media: (!content.media.is_empty()).then_some(content.media),
        nested_tables: (!content.nested.is_empty()).then_some(content.nested),
        v_merge: props::v_merge(tc_pr),
        shading,
        shading_pattern,
        border_color,
        border_size_pt,
        borders,
        margins: props::margins(tc_pr, "tcMar", props.margins.as_ref()),
        text_direction: props::text_direction(tc_pr),
        v_align,
        width_pt,
        width_share,
        no_wrap: on("noWrap"),
        hide_mark: on("hideMark"),
        fit_text: on("tcFitText"),
    })
}

/// A cell's own "no fill" beats the table style's colour.
fn cell_shading(tc_pr: &str, inherited: Option<String>) -> Option<String> {
    match style::shading_fill(tc_pr) {
        Some(fill) => Some(fill),
        None => inherited,
    }
}

/// The table style's text settings for this cell, ranked below the paragraph style.
fn cell_style(
    table: &TableContext<'_>,
    region: &Region,
    env: &TableParseEnv<'_>,
) -> Option<DocxStyleDef> {
    table.style.as_ref()?;
    let mut out = resolve_table_style(env.styles, table.style_id).unwrap_or_default();
    out.apply_over(&region.def);
    Some(out)
}

#[derive(Default)]
struct CellContent {
    paragraphs: Vec<DocxParagraph>,
    media: Vec<PlacedCellMedia>,
    nested: Vec<DocxNestedTable>,
}

fn cell_content(
    tc_body: &str,
    cell_style: Option<&DocxStyleDef>,
    depth: usize,
    env: &mut TableParseEnv<'_>,
    pending: &mut Vec<String>,
) -> Result<CellContent, DocxParseError> {
    let mut out = CellContent::default();
    for (kind, blk) in direct_body_blocks(tc_body) {
        if kind == "p" {
            cell_paragraph(blk, cell_style, &mut out, env, pending);
        } else if kind == "tbl" && depth < MAX_TABLE_DEPTH {
            let table = parse_table(blk, env, depth + 1, pending)?;
            out.nested.push(DocxNestedTable {
                before: out.paragraphs.len(),
                table,
            });
        }
    }
    Ok(out)
}

fn cell_paragraph(
    blk: &str,
    cell_style: Option<&DocxStyleDef>,
    out: &mut CellContent,
    env: &mut TableParseEnv<'_>,
    pending: &mut Vec<String>,
) {
    let mut p_env = DocxParaEnv {
        styles: env.styles,
        table_style: cell_style,
        numbering: env.numbering,
        rels: env.rels,
        num_rels: env.num_rels,
        existing_media: env.existing_media,
        auto_space_pt: env.auto_space_pt,
        run_count: env.run_count,
        max_runs: env.max_runs,
        warnings: env.warnings,
    };
    let blocks = parse_paragraph_blocks(blk, &mut p_env, pending);

    // Where the paragraph puts its pictures and shapes: what it states itself wins.
    let p_pr = child(split_block(blk).1, "pPr");
    let indent = first(p_pr, "ind").map_or("", |b| b.0);
    let side = |name, other| points(indent, name).or_else(|| points(indent, other));
    let own_align = align(val(p_pr, "jc"));
    let meta = blocks.iter().find_map(|block| match block {
        DocxBlock::Paragraph(p) => Some((p.align.clone(), p.indent_left, p.indent_right)),
        _ => None,
    });
    let (meta_align, meta_left, meta_right) = meta.unwrap_or_default();
    let style_align = Some(meta_align).filter(|a| !a.is_empty() && a != "left");
    let left = side("left", "start");
    let indent_right_pt = side("right", "end").or(meta_right);

    // Spacing the table style gives is not this viewer's own default.
    let style_spaced = cell_style.is_some_and(|style| style.space_after.is_some())
        && first(p_pr, "spacing").is_none_or(|(a, _)| w_attr(a, "after").is_none())
        && !style_sets_space_after(env.styles, val(p_pr, "pStyle"));

    for block in blocks {
        let (media, own, indent_pt) = match block {
            DocxBlock::Paragraph(mut p) => {
                if style_spaced {
                    p.default_space_after = Some(false);
                }
                if let Some(img) = &p.list_marker_image {
                    env.media_paths.push(img.media_path.clone());
                }
                collect_media_paths_from_runs(&p.runs, env.media_paths);
                out.paragraphs.push(p);
                continue;
            }
            DocxBlock::Image(mut img) => {
                let own = img.align.take();
                let indent = left.or((meta_left > 0.0).then_some(meta_left));
                (DocxCellMediaBlock::Image(img), own, indent)
            }
            // A shape carries its paragraph's indent even where that is zero.
            DocxBlock::Shape(shape) => (
                DocxCellMediaBlock::Shape(shape),
                None,
                left.or(Some(meta_left)),
            ),
            DocxBlock::Chart(mut chart) => {
                let own = chart.align.take();
                let indent = left.or((meta_left > 0.0).then_some(meta_left));
                (DocxCellMediaBlock::Chart(chart), own, indent)
            }
            // A page break inside a cell does not split the table.
            _ => continue,
        };
        out.media.push(PlacedCellMedia {
            block: media,
            align: own
                .or_else(|| own_align.clone())
                .or_else(|| style_align.clone()),
            indent_pt,
            indent_right_pt,
            before: out.paragraphs.len(),
        });
    }
}

/// Whether the paragraph style chain, without the document defaults, sets the space after.
fn style_sets_space_after(styles: &ParsedStyles, id: Option<&str>) -> bool {
    let mut next = id.or(styles.default_para_style.as_deref());
    for _ in 0..MAX_STYLE_DEPTH {
        let Some(def) = next.and_then(|id| styles.styles.get(id)) else {
            break;
        };
        if def.space_after.is_some() {
            return true;
        }
        next = def.based_on.as_deref();
    }
    false
}
