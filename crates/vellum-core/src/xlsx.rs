//! Full Rust XLSX workbook parser: ZIP -> workbook/styles/sharedStrings/sheets (#3872, #3873).

pub mod binary;
pub mod binary_meta;
pub mod cf;
pub mod cf_x14;
pub mod chart;
pub mod chart_series;
pub mod colors;
pub mod comments;
pub mod drawing;
pub mod drawing_anchor;
pub mod drawing_shape;
pub mod links;
pub mod media;
pub mod numfmt;
pub mod numfmt_date;
pub mod numfmt_round;
pub mod print;
pub mod print_apply;
pub mod shared_strings;
pub mod sheet;
pub mod sheet_cell;
pub mod sheet_meta;
pub mod sparkline;
pub mod sparkline_resolve;
pub mod styles;
pub mod styles_dxf;
pub mod styles_handlers;
pub mod styles_parts;
pub mod table_presets;
pub mod table_presets_medium;
pub mod table_style_resolve;
pub mod tables;
pub mod types;
pub mod types_extra;
pub mod workbook_xml;
pub mod zip;

use std::collections::HashMap;

use crate::xlsx::comments::apply_sheet_comments;
use crate::xlsx::drawing::apply_sheet_drawing;
use crate::xlsx::links::{
    apply_sheet_hyperlinks, parse_sheet_rels, resolve_workbook_internal_links,
};
use crate::xlsx::media::{collect_unrenderable_media_warnings, read_workbook_media};
use crate::xlsx::shared_strings::{
    ParsedSharedStrings, XLSX_MAX_SHARED_STRINGS_CHARS, parse_shared_strings_full,
};
use crate::xlsx::sheet::{SheetParseBudgets, parse_xlsx_worksheet};
use crate::xlsx::sparkline::ParsedSparkline;
use crate::xlsx::sparkline_resolve::resolve_workbook_sparklines;
use crate::xlsx::styles::parse_xlsx_styles;
use crate::xlsx::tables::apply_xlsx_tables;
use crate::xlsx::types::{XlsxHiddenSummary, XlsxParseError, XlsxParseOptions, XlsxWorkbookModel};
pub use crate::xlsx::workbook_xml::XLSX_MAX_SHEETS;
use crate::xlsx::workbook_xml::{parse_workbook_rels, parse_workbook_xml};
use crate::xlsx::zip::{
    ZIP_MAX_TOTAL_BYTES, ZipEntryMeta, ZipReadBudget, list_zip_entries, read_zip_entry_text,
};
use crate::xlsx_stream::XLSX_MAX_TOTAL_CELLS;

pub const XLSX_MAX_TOTAL_CELL_CHARS: usize = 10_000_000;
const THREADED_COMMENTS_WARNING: &str =
    "Threaded comments are not shown yet; legacy notes are still displayed.";

fn find_entry<'a>(entries: &'a [ZipEntryMeta], path: &str) -> Option<&'a ZipEntryMeta> {
    entries.iter().find(|e| e.name.eq_ignore_ascii_case(path))
}

fn sheet_rels_path(sheet_path: &str) -> (String, String) {
    match sheet_path.rsplit_once('/') {
        Some((dir, file)) => (dir.to_string(), format!("{dir}/_rels/{file}.rels")),
        None => (String::new(), format!("_rels/{sheet_path}.rels")),
    }
}

fn derive_title(file_name: &str) -> String {
    let base = file_name.rsplit(['/', '\\']).next().unwrap_or(file_name);
    base.strip_suffix(".xlsx")
        .or_else(|| base.strip_suffix(".XLSX"))
        .unwrap_or(base)
        .to_string()
}

/// Parses an entire `.xlsx` archive from raw bytes into `XlsxWorkbookModel`.
#[allow(clippy::too_many_lines)]
pub fn parse_xlsx_workbook(
    bytes: &[u8],
    file_name: &str,
    options: &XlsxParseOptions,
) -> Result<XlsxWorkbookModel, XlsxParseError> {
    let entries = list_zip_entries(bytes)?;
    let mut zip_budget = ZipReadBudget::new(ZIP_MAX_TOTAL_BYTES);
    let media = read_workbook_media(bytes, &entries, &mut zip_budget)?;

    let wb_entry = find_entry(&entries, "xl/workbook.xml").ok_or_else(|| {
        XlsxParseError::document_open_failed("Missing xl/workbook.xml in XLSX archive.")
    })?;
    let wb_xml = read_zip_entry_text(bytes, wb_entry, &mut zip_budget)?;
    let wb_meta = parse_workbook_xml(&wb_xml)?;

    let rels_xml = match find_entry(&entries, "xl/_rels/workbook.xml.rels") {
        Some(e) => read_zip_entry_text(bytes, e, &mut zip_budget)?,
        None => String::new(),
    };
    let rels = parse_workbook_rels(&rels_xml);

    let theme_xml = match find_entry(&entries, "xl/theme/theme1.xml") {
        Some(e) => Some(read_zip_entry_text(bytes, e, &mut zip_budget)?),
        None => None,
    };
    let styles_xml = match find_entry(&entries, "xl/styles.xml") {
        Some(e) => Some(read_zip_entry_text(bytes, e, &mut zip_budget)?),
        None => None,
    };
    let styles = parse_xlsx_styles(styles_xml.as_deref(), theme_xml.as_deref());

    let max_ss_chars = options
        .max_shared_strings_chars
        .unwrap_or(XLSX_MAX_SHARED_STRINGS_CHARS);
    let shared = match find_entry(&entries, "xl/sharedStrings.xml") {
        Some(e) => {
            let ss_xml = read_zip_entry_text(bytes, e, &mut zip_budget)?;
            parse_shared_strings_full(
                &ss_xml,
                &styles.theme_slots,
                &styles.indexed_colors,
                max_ss_chars,
            )?
        }
        None => ParsedSharedStrings::default(),
    };

    let mut hidden_summary = XlsxHiddenSummary::default();
    let mut warnings: Vec<String> = Vec::new();
    let mut budgets = SheetParseBudgets {
        remaining_cells: XLSX_MAX_TOTAL_CELLS,
        used_cell_chars: 0,
        max_cell_chars: options
            .max_total_cell_chars
            .unwrap_or(XLSX_MAX_TOTAL_CELL_CHARS),
    };

    let mut sheets = Vec::new();
    let mut raw_sparklines: Vec<Vec<ParsedSparkline>> = Vec::new();
    for sref in &wb_meta.sheets {
        if sref.hidden {
            hidden_summary.hidden_sheets.push(sref.name.clone());
            continue;
        }
        let Some(target) = rels.get(&sref.r_id) else {
            continue;
        };
        let Some(sheet_entry) = find_entry(&entries, target) else {
            continue;
        };
        let sheet_xml = read_zip_entry_text(bytes, sheet_entry, &mut zip_budget)?;
        let mut parsed = parse_xlsx_worksheet(
            &sref.name,
            &sheet_xml,
            &shared,
            &styles,
            &wb_meta.defined_names,
            wb_meta.date1904,
            &mut budgets,
        )?;
        let (sheet_dir, rels_path) = sheet_rels_path(target);
        let sheet_rels = match find_entry(&entries, &rels_path) {
            Some(re) => {
                let s_rels_xml = read_zip_entry_text(bytes, re, &mut zip_budget)?;
                parse_sheet_rels(&s_rels_xml, &sheet_dir)
            }
            None => HashMap::new(),
        };
        if !parsed.table_part_rids.is_empty() {
            let mut table_xmls = Vec::new();
            for rid in &parsed.table_part_rids {
                if let Some(rel) = sheet_rels.get(rid)
                    && let Some(te) = find_entry(&entries, &rel.target)
                    && let Ok(txml) = read_zip_entry_text(bytes, te, &mut zip_budget)
                {
                    table_xmls.push(txml);
                }
            }
            apply_xlsx_tables(
                &mut parsed.sheet,
                &table_xmls,
                styles.table_styles.as_ref(),
                &styles.theme_slots,
            );
        }
        apply_sheet_hyperlinks(&mut parsed.sheet, &parsed.raw_links, &sheet_rels);
        for rel in sheet_rels.values() {
            if rel.rel_type.ends_with("/comments")
                && let Some(ce) = find_entry(&entries, &rel.target)
                && let Ok(cxml) = read_zip_entry_text(bytes, ce, &mut zip_budget)
            {
                apply_sheet_comments(&mut parsed.sheet, &cxml);
            } else if rel
                .rel_type
                .to_ascii_lowercase()
                .contains("threadedcomment")
                && !warnings.iter().any(|w| w == THREADED_COMMENTS_WARNING)
            {
                warnings.push(THREADED_COMMENTS_WARNING.to_string());
            }
        }
        for rid in &parsed.drawing_rids {
            if let Some(rel) = sheet_rels.get(rid) {
                apply_sheet_drawing(
                    bytes,
                    &entries,
                    &rel.target,
                    &mut parsed.sheet,
                    &styles.theme_slots,
                    &mut warnings,
                    &mut zip_budget,
                );
            } else {
                warnings.push(format!("Drawing XML missing: {rid}"));
            }
        }
        hidden_summary.hidden_row_count += parsed.hidden_row_count;
        hidden_summary.hidden_col_count += parsed.hidden_col_count;
        raw_sparklines.push(parsed.sparklines);
        sheets.push(parsed.sheet);
    }

    resolve_workbook_internal_links(&mut sheets, &wb_meta.defined_names);
    resolve_workbook_sparklines(
        &mut sheets,
        raw_sparklines,
        &wb_meta.defined_names,
        &mut warnings,
    );
    let referenced_media: Vec<String> = sheets
        .iter()
        .flat_map(|s| s.images.iter().flatten())
        .filter_map(|img| img.get("mediaPath").and_then(serde_json::Value::as_str))
        .map(str::to_ascii_lowercase)
        .collect();
    collect_unrenderable_media_warnings(&referenced_media, &media, &mut warnings);

    Ok(XlsxWorkbookModel {
        title: derive_title(file_name),
        sheets,
        hidden_summary,
        shared_strings: (!shared.strings.is_empty()).then_some(shared.strings),
        media,
        warnings: (!warnings.is_empty()).then_some(warnings),
    })
}

#[derive(serde::Serialize)]
struct XlsxOkEnvelope<'a> {
    ok: bool,
    workbook: &'a XlsxWorkbookModel,
}

#[derive(serde::Serialize)]
struct XlsxErrEnvelope<'a> {
    ok: bool,
    code: &'static str,
    message: &'a str,
}

/// Parses raw `.xlsx` bytes directly into a JSON envelope string without intermediate `Value` DOM.
#[must_use]
pub fn parse_xlsx_workbook_json(
    bytes: &[u8],
    file_name: &str,
    options: &XlsxParseOptions,
) -> String {
    match parse_xlsx_workbook(bytes, file_name, options) {
        Ok(wb) => serde_json::to_string(&XlsxOkEnvelope {
            ok: true,
            workbook: &wb,
        })
        .unwrap_or_else(|e| {
            serde_json::to_string(&XlsxErrEnvelope {
                ok: false,
                code: "DOCUMENT_OPEN_FAILED",
                message: &e.to_string(),
            })
            .unwrap_or_default()
        }),
        Err(err) => serde_json::to_string(&XlsxErrEnvelope {
            ok: false,
            code: err.code,
            message: &err.message,
        })
        .unwrap_or_default(),
    }
}
