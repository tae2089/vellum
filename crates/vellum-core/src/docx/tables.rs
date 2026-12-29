//! DOCX `w:tbl` parser: grid widths, merges, table styles, borders, shading and margins (#3891).

mod cell;
mod props;
mod style;
mod xml;

use std::collections::HashMap;

use crate::docx::numbering::DocxNumbering;
use crate::docx::styles::ParsedStyles;
use crate::docx::table_borders::{direct_children, parse_raw_borders, raw_to_table_borders};
use crate::docx::table_types::{DocxTable, DocxTableCell};
use crate::docx::types::DocxParseError;
use crate::pptx::theme::split_block;
use crate::xlsx::links::SheetRel;
use cell::{TableContext, parse_row};
use props::RowProps;
use style::TableStyle;
use xml::{align, child, current, toggle, val};

const MAX_TABLE_ROWS: usize = 10_000;
const MAX_TABLE_COLS: usize = 64;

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

pub(crate) fn parse_table_xml_full(
    tbl_xml: &str,
    env: &mut TableParseEnv<'_>,
    depth: usize,
) -> Result<DocxTable, DocxParseError> {
    parse_table(tbl_xml, env, depth, &mut Vec::new())
}

/// `pending` carries the bookmarks no run has taken yet, through the whole table.
fn parse_table(
    tbl_xml: &str,
    env: &mut TableParseEnv<'_>,
    depth: usize,
    pending: &mut Vec<String>,
) -> Result<DocxTable, DocxParseError> {
    let tbl_body = split_block(tbl_xml).1;
    let tbl_pr_xml = current(child(tbl_body, "tblPr"));
    let tbl_pr: &str = &tbl_pr_xml;
    let style_id = val(tbl_pr, "tblStyle");
    let styles = env.styles;
    let style = style_id.and_then(|id| {
        TableStyle::resolve(id, |id| styles.table_style_xml.get(id).map(String::as_str))
    });
    let look = TableStyle::look(style.as_ref(), tbl_pr);
    let raw_borders = parse_raw_borders(tbl_pr, "tblBorders");
    let col_widths: Vec<f64> = xml::grid_widths(child(tbl_body, "tblGrid"));

    let rows_xml: Vec<&str> = direct_children(tbl_body, "tr")
        .into_iter()
        .map(|tr| split_block(tr).1)
        .filter(|tr| props::is_visible_row(tr))
        .collect();
    if rows_xml.len() > MAX_TABLE_ROWS {
        return Err(DocxParseError::document_open_failed(format!(
            "DOCX table rows exceed {MAX_TABLE_ROWS}."
        )));
    }
    let context = TableContext {
        style_id,
        style,
        look,
        legacy_border: style::border_summary(child(tbl_pr, "tblBorders")),
        last_row: rows_xml.len().saturating_sub(1),
        total_cols: col_widths.len().max(1),
        depth,
    };
    let table_props = RowProps {
        has_borders: xml::first(tbl_pr, "tblBorders").is_some(),
        borders: raw_borders.clone(),
        margins: props::margins(tbl_pr, "tblCellMar", None),
        ..RowProps::default()
    };

    let mut rows: Vec<Vec<DocxTableCell>> = Vec::new();
    let mut row_heights = Vec::new();
    let mut row_grid_before = Vec::new();
    let mut row_aligns = Vec::new();
    let mut row_settings = Vec::new();
    let mut header_row_count = 0usize;
    let mut leading_header = true;
    for (r, tr_body) in rows_xml.iter().enumerate() {
        let tr_pr = current(child(tr_body, "trPr"));
        let grid_before = val(&tr_pr, "gridBefore")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(0)
            .min(MAX_TABLE_COLS);
        let row = props::row_props(&rows_xml, r, &table_props);
        let cells = parse_row(tr_body, r, grid_before, &context, &row, env, pending)?;
        if cells.is_empty() {
            continue;
        }
        rows.push(cells);
        row_heights.push(props::row_height(&tr_pr));
        row_grid_before.push(grid_before);
        let (row_align, settings) = props::row_placement(tr_body, &tr_pr);
        row_aligns.push(row_align);
        row_settings.push(settings);
        if leading_header && toggle(&tr_pr, "tblHeader") == Some(true) {
            header_row_count += 1;
        } else {
            leading_header = false;
        }
    }

    Ok(DocxTable {
        kind: "table",
        width_ratio: props::width_ratio(tbl_pr),
        fixed_layout: (xml::attr(tbl_pr, "tblLayout", "type") == Some("fixed")).then_some(true),
        col_widths,
        rows,
        bidi_visual: toggle(tbl_pr, "bidiVisual").unwrap_or(false),
        style_id: style_id.map(str::to_string),
        first_row: look.first_row.then_some(true),
        band_row: look.band_row.then_some(true),
        header_row_count: (header_row_count > 0).then_some(header_row_count),
        align: align(val(tbl_pr, "jc")),
        indent_pt: props::table_indent(tbl_pr),
        row_heights: row_heights
            .iter()
            .any(Option::is_some)
            .then_some(row_heights),
        row_grid_before: row_grid_before
            .iter()
            .any(|&v| v > 0)
            .then_some(row_grid_before),
        row_aligns: row_aligns.iter().any(Option::is_some).then_some(row_aligns),
        row_settings: row_settings
            .iter()
            .any(Option::is_some)
            .then_some(row_settings),
        floating: props::float_props(tbl_pr),
        cell_spacing: props::cell_spacing(tbl_pr),
        borders: raw_to_table_borders(raw_borders.as_ref()),
    })
}
