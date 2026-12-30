//! Full Rust XLSX workbook parser: ZIP -> workbook/styles/sharedStrings/sheets (#3872, #3873).

pub mod binary;
pub mod binary_meta;
pub mod cell_map;
pub mod cf;
pub mod cf_x14;
mod chart_cell_values;
mod chart_part;
pub mod colors;
pub mod comments;
pub mod controls;
pub mod drawing;
pub mod drawing_anchor;
mod drawing_group;
pub mod drawing_shape;
pub mod header_pictures;
pub mod in_cell_images;
pub mod links;
pub mod links_resolve;
pub mod media;
pub mod numfmt;
mod numfmt_body;
pub mod numfmt_date;
mod numfmt_date_name_data;
mod numfmt_date_names;
pub mod numfmt_elapsed;
mod numfmt_locale;
pub mod numfmt_round;
pub mod numfmt_section;
pub mod pivot;
pub mod pivot_grid;
pub mod pivot_presets;
pub mod print;
pub mod print_apply;
pub mod shared_strings;
pub mod sheet;
pub mod sheet_cell;
pub mod sheet_finalize;
pub mod sheet_meta;
pub mod sheet_warnings;
pub mod smartart;
pub mod smartart_process;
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
pub mod xml_normalize;
pub mod zip;

use std::collections::HashMap;

use crate::xlsx::chart_cell_values::resolve_workbook_ranges;
use crate::xlsx::comments::apply_sheet_comments;
use crate::xlsx::controls::apply_sheet_controls;
use crate::xlsx::drawing::apply_sheet_drawing;
use crate::xlsx::header_pictures::apply_header_footer_pictures;
use crate::xlsx::in_cell_images::{apply_in_cell_images, read_in_cell_image_catalog};
use crate::xlsx::links::{
    apply_sheet_hyperlinks, parse_sheet_rels, resolve_workbook_internal_links,
};
use crate::xlsx::media::{collect_unrenderable_media_warnings, read_workbook_media};
use crate::xlsx::pivot::apply_pivot_styles;
use crate::xlsx::shared_strings::{
    ParsedSharedStrings, XLSX_MAX_SHARED_STRINGS_CHARS, parse_shared_strings_full,
};
use crate::xlsx::sheet::{SheetParseBudgets, parse_xlsx_worksheet};
use crate::xlsx::sheet_warnings::{
    apply_sheet_background, collect_cf_warnings, collect_formula_result_warnings,
    collect_merge_warnings, collect_print_area_warning,
};
use crate::xlsx::sparkline::ParsedSparkline;
use crate::xlsx::styles::parse_xlsx_styles;
use crate::xlsx::tables::apply_xlsx_tables;
use crate::xlsx::types::{XlsxHiddenSummary, XlsxParseError, XlsxParseOptions, XlsxWorkbookModel};
pub use crate::xlsx::workbook_xml::XLSX_MAX_SHEETS;
use crate::xlsx::workbook_xml::parse_workbook_xml;
use crate::xlsx::zip::{
    ZIP_MAX_TOTAL_BYTES, ZipEntryMeta, ZipReadBudget, list_zip_entries, read_zip_entry_text,
};
use crate::xlsx_stream::XLSX_MAX_TOTAL_CELLS;

const XLSX_MAX_CELLS_PER_SHEET: usize = 200_000;
pub const XLSX_MAX_TOTAL_CELL_CHARS: usize = 10_000_000;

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

fn resolve_rels_target(
    rels: &HashMap<String, links::SheetRel>,
    type_suffix: &str,
    fallback: &str,
) -> String {
    rels.values()
        .find(|r| !r.is_external && r.rel_type.ends_with(type_suffix))
        .map_or_else(
            || fallback.to_string(),
            |r| r.target.trim_start_matches('/').to_string(),
        )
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
    let media = if options.defer_media {
        std::collections::BTreeMap::new()
    } else {
        read_workbook_media(bytes, &entries, &mut zip_budget)?
    };

    let root_rels_xml = match find_entry(&entries, "_rels/.rels") {
        Some(e) => read_zip_entry_text(bytes, e, &mut zip_budget)?,
        None => String::new(),
    };
    let root_rels = parse_sheet_rels(&root_rels_xml, "");
    let wb_path = resolve_rels_target(&root_rels, "/officeDocument", "xl/workbook.xml");
    let wb_entry = find_entry(&entries, &wb_path).ok_or_else(|| {
        XlsxParseError::document_open_failed("Missing xl/workbook.xml in XLSX archive.")
    })?;
    let wb_xml = read_zip_entry_text(bytes, wb_entry, &mut zip_budget)?;
    let wb_meta = parse_workbook_xml(&wb_xml)?;

    let (wb_dir, wb_rels_path) = sheet_rels_path(&wb_path);
    let rels_xml = match find_entry(&entries, &wb_rels_path) {
        Some(e) => read_zip_entry_text(bytes, e, &mut zip_budget)?,
        None => String::new(),
    };
    let wb_part_rels = parse_sheet_rels(&rels_xml, &wb_dir);

    let theme_path = resolve_rels_target(&wb_part_rels, "/theme", "xl/theme/theme1.xml");
    let theme_xml = match find_entry(&entries, &theme_path) {
        Some(e) => Some(read_zip_entry_text(bytes, e, &mut zip_budget)?),
        None => None,
    };
    let styles_path = resolve_rels_target(&wb_part_rels, "/styles", "xl/styles.xml");
    let styles_xml = match find_entry(&entries, &styles_path) {
        Some(e) => Some(read_zip_entry_text(bytes, e, &mut zip_budget)?),
        None => None,
    };
    let mut styles = parse_xlsx_styles(styles_xml.as_deref(), theme_xml.as_deref());
    styles.locale.clone_from(&options.locale);

    let max_ss_chars = options
        .max_shared_strings_chars
        .unwrap_or(XLSX_MAX_SHARED_STRINGS_CHARS);
    let ss_path = resolve_rels_target(&wb_part_rels, "/sharedStrings", "xl/sharedStrings.xml");
    let shared = match find_entry(&entries, &ss_path) {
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
    let rejected_numfmts = styles.rejected_num_fmts;
    if rejected_numfmts > 0 {
        warnings.push(format!(
            "Skipped {rejected_numfmts} number format(s) exceeding Excel limits (max length 255, max int/frac digits 30/30)."
        ));
    }
    let mut budgets = SheetParseBudgets {
        remaining_cells: XLSX_MAX_TOTAL_CELLS,
        used_cell_chars: 0,
        max_cell_chars: options
            .max_total_cell_chars
            .unwrap_or(XLSX_MAX_TOTAL_CELL_CHARS),
    };

    let mut sheets = Vec::new();
    let mut raw_sparklines: Vec<Vec<ParsedSparkline>> = Vec::new();
    let mut in_cell_catalog = None;
    let mut visible_sheet_count = 0usize;
    let visible_total = wb_meta.sheets.iter().filter(|s| !s.hidden).count().max(1);
    for (sheet_pos, sref) in wb_meta.sheets.iter().enumerate() {
        if sref.hidden {
            hidden_summary.hidden_sheets.push(sref.name.clone());
            continue;
        }
        visible_sheet_count += 1;
        let fallback_target = format!("xl/worksheets/sheet{}.xml", sheet_pos + 1);
        let target = wb_part_rels
            .get(&sref.r_id)
            .map_or(fallback_target.as_str(), |r| {
                r.target.trim_start_matches('/')
            });
        let Some(sheet_entry) = find_entry(&entries, target) else {
            continue;
        };
        let sheet_xml = read_zip_entry_text(bytes, sheet_entry, &mut zip_budget)?;
        let prev_remaining = budgets.remaining_cells;
        let remaining_sheets = visible_total.saturating_sub(visible_sheet_count);
        let sheet_cap = if remaining_sheets > 0 {
            XLSX_MAX_CELLS_PER_SHEET.min(prev_remaining.saturating_sub(remaining_sheets))
        } else {
            XLSX_MAX_CELLS_PER_SHEET.min(prev_remaining)
        };
        budgets.remaining_cells = sheet_cap;
        let mut parsed = parse_xlsx_worksheet(
            &sref.name,
            &sheet_xml,
            &shared,
            &styles,
            &wb_meta.defined_names,
            wb_meta.date1904,
            &mut budgets,
        )?;
        let consumed = sheet_cap.saturating_sub(budgets.remaining_cells);
        budgets.remaining_cells = prev_remaining.saturating_sub(consumed);
        collect_print_area_warning(parsed.invalid_print_area, &mut warnings);
        if parsed.omitted_cells > 0 {
            warnings.push(format!(
                "Sheet \"{}\" truncated: omitted {} cell(s) beyond display limit.",
                sref.name, parsed.omitted_cells
            ));
        }
        collect_merge_warnings(
            &sref.name,
            parsed.omitted_merges,
            parsed.overlapping_merges,
            &mut warnings,
        );
        if let Some(rules) = &parsed.sheet.conditional_rules {
            collect_cf_warnings(&sref.name, rules, &mut warnings);
        }
        collect_formula_result_warnings(&parsed.sheet, &mut warnings);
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
        apply_pivot_styles(
            bytes,
            &entries,
            &parsed.pivot_part_rids,
            &sheet_rels,
            &mut parsed.sheet,
            &styles.theme_slots,
            &mut zip_budget,
        );
        apply_sheet_hyperlinks(&mut parsed.sheet, &parsed.raw_links, &sheet_rels);
        apply_sheet_background(
            &mut parsed.sheet,
            parsed.picture_rid.as_deref(),
            &sheet_rels,
            &entries,
            &mut warnings,
        );
        apply_sheet_controls(
            bytes,
            &entries,
            &parsed.control_refs,
            parsed.legacy_drawing_rid.as_deref(),
            &sheet_rels,
            &mut parsed.sheet,
            &mut warnings,
            &mut zip_budget,
        );
        apply_header_footer_pictures(
            bytes,
            &entries,
            parsed.legacy_hf_rid.as_deref(),
            &sheet_rels,
            &mut parsed.sheet,
            &mut warnings,
            &mut zip_budget,
        );
        if !parsed.cell_vms.is_empty() {
            let cat = in_cell_catalog.get_or_insert_with(|| {
                read_in_cell_image_catalog(bytes, &entries, &mut zip_budget)
            });
            apply_in_cell_images(&mut parsed.sheet, &parsed.cell_vms, cat, &mut warnings);
        }
        let mut warned_threaded = false;
        for rel in sheet_rels.values() {
            if rel.rel_type.ends_with("/comments")
                && let Some(ce) = find_entry(&entries, &rel.target)
                && let Ok(cxml) = read_zip_entry_text(bytes, ce, &mut zip_budget)
            {
                apply_sheet_comments(&mut parsed.sheet, &cxml);
            } else if !warned_threaded
                && rel
                    .rel_type
                    .to_ascii_lowercase()
                    .contains("threadedcomment")
            {
                warned_threaded = true;
                warnings.push(format!(
                    "Sheet \"{}\" contains threaded comments which are not yet supported.",
                    sref.name
                ));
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
    resolve_workbook_ranges(
        &mut sheets,
        raw_sparklines,
        &wb_meta.defined_names,
        &mut warnings,
    );
    if !options.defer_media {
        let referenced_media: Vec<String> = sheets
            .iter()
            .flat_map(|s| s.images.iter().flatten())
            .filter_map(|img| img.get("mediaPath").and_then(serde_json::Value::as_str))
            .map(str::to_ascii_lowercase)
            .collect();
        collect_unrenderable_media_warnings(&referenced_media, &media, &mut warnings);
    }

    Ok(XlsxWorkbookModel {
        title: derive_title(file_name),
        sheets,
        hidden_summary,
        theme_slots: styles.theme_slots,
        shared_strings: (!shared.strings.is_empty()).then_some(shared.strings),
        media,
        warnings: (!warnings.is_empty()).then_some(warnings),
    })
}

pub use crate::xlsx::binary::parse_xlsx_workbook_json;
