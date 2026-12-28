//! Full Rust XLSX workbook parser: ZIP -> workbook/styles/sharedStrings/sheets (#3872).

pub mod binary;
pub mod colors;
pub mod numfmt;
pub mod numfmt_date;
pub mod numfmt_round;
pub mod shared_strings;
pub mod sheet;
pub mod sheet_cell;
pub mod sheet_meta;
pub mod styles;
pub mod styles_parts;
pub mod types;
pub mod zip;

use std::collections::HashMap;

use crate::xlsx::shared_strings::{
    ParsedSharedStrings, XLSX_MAX_SHARED_STRINGS_CHARS, parse_shared_strings_full,
};
use crate::xlsx::sheet::{SheetParseBudgets, parse_xlsx_worksheet};
use crate::xlsx::styles::parse_xlsx_styles;
use crate::xlsx::types::{XlsxHiddenSummary, XlsxParseError, XlsxParseOptions, XlsxWorkbookModel};
use crate::xlsx::zip::{
    ZIP_MAX_TOTAL_BYTES, ZipEntryMeta, ZipReadBudget, list_zip_entries, normalize_zip_path,
    read_zip_entry_text,
};
use crate::xlsx_stream::XLSX_MAX_TOTAL_CELLS;
use crate::xml_stream::{
    XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

pub const XLSX_MAX_SHEETS: usize = 100;
pub const XLSX_MAX_TOTAL_CELL_CHARS: usize = 10_000_000;

struct WorkbookSheetRef {
    name: String,
    r_id: String,
    hidden: bool,
}

struct WorkbookMeta {
    date1904: bool,
    sheets: Vec<WorkbookSheetRef>,
}

fn parse_workbook_xml(xml: &str) -> Result<WorkbookMeta, XlsxParseError> {
    let mut tok = XmlStreamTokenizer::new(xml)
        .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?;
    let mut date1904 = false;
    let mut sheets = Vec::new();
    let mut entity_budget = 0usize;

    while let Some(token) = tok
        .next_token()
        .map_err(|e| XlsxParseError::document_open_failed(e.to_string()))?
    {
        if let XmlToken::StartElement {
            name,
            attrs_raw: attrs,
            ..
        } = token
        {
            match local_name(name) {
                "workbookPr" => {
                    date1904 = matches!(
                        find_attr(attrs, "date1904")
                            .map(str::trim)
                            .map(str::to_ascii_lowercase)
                            .as_deref(),
                        Some("1" | "true")
                    );
                }
                "sheet" => {
                    let raw_name = find_attr(attrs, "name").unwrap_or("Sheet");
                    let decoded_name = decode_entities_bounded(raw_name, &mut entity_budget)
                        .unwrap_or_else(|_| raw_name.to_string());
                    let r_id = find_attr(attrs, "r:id")
                        .or_else(|| find_attr(attrs, "id"))
                        .unwrap_or("")
                        .to_string();
                    let state = find_attr(attrs, "state").map_or_default(str::to_ascii_lowercase);
                    let hidden = state == "hidden" || state == "veryhidden";
                    sheets.push(WorkbookSheetRef {
                        name: decoded_name,
                        r_id,
                        hidden,
                    });
                }
                _ => {}
            }
        }
    }
    if sheets.len() > XLSX_MAX_SHEETS {
        return Err(XlsxParseError::document_open_failed(format!(
            "XLSX workbook contains {} sheets (limit: {XLSX_MAX_SHEETS}).",
            sheets.len()
        )));
    }
    Ok(WorkbookMeta { date1904, sheets })
}

fn parse_workbook_rels(xml: &str) -> HashMap<String, String> {
    let mut rels = HashMap::new();
    let Ok(mut tok) = XmlStreamTokenizer::new(xml) else {
        return rels;
    };
    while let Ok(Some(token)) = tok.next_token() {
        if let XmlToken::StartElement {
            name,
            attrs_raw: attrs,
            ..
        } = token
            && local_name(name) == "Relationship"
            && let (Some(id), Some(target)) = (find_attr(attrs, "Id"), find_attr(attrs, "Target"))
        {
            rels.insert(id.to_string(), normalize_zip_path("xl", target));
        }
    }
    rels
}

fn find_entry<'a>(entries: &'a [ZipEntryMeta], path: &str) -> Option<&'a ZipEntryMeta> {
    entries.iter().find(|e| e.name.eq_ignore_ascii_case(path))
}

fn derive_title(file_name: &str) -> String {
    let base = file_name.rsplit(['/', '\\']).next().unwrap_or(file_name);
    base.strip_suffix(".xlsx")
        .or_else(|| base.strip_suffix(".XLSX"))
        .unwrap_or(base)
        .to_string()
}

/// Parses an entire `.xlsx` archive from raw bytes into `XlsxWorkbookModel`.
pub fn parse_xlsx_workbook(
    bytes: &[u8],
    file_name: &str,
    options: &XlsxParseOptions,
) -> Result<XlsxWorkbookModel, XlsxParseError> {
    let entries = list_zip_entries(bytes)?;
    let mut zip_budget = ZipReadBudget::new(ZIP_MAX_TOTAL_BYTES);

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
    let mut budgets = SheetParseBudgets {
        remaining_cells: XLSX_MAX_TOTAL_CELLS,
        used_cell_chars: 0,
        max_cell_chars: options
            .max_total_cell_chars
            .unwrap_or(XLSX_MAX_TOTAL_CELL_CHARS),
    };

    let mut sheets = Vec::new();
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
        let parsed = parse_xlsx_worksheet(
            &sref.name,
            &sheet_xml,
            &shared,
            &styles,
            wb_meta.date1904,
            &mut budgets,
        )?;
        hidden_summary.hidden_row_count += parsed.hidden_row_count;
        hidden_summary.hidden_col_count += parsed.hidden_col_count;
        sheets.push(parsed.sheet);
    }

    Ok(XlsxWorkbookModel {
        title: derive_title(file_name),
        sheets,
        hidden_summary,
        shared_strings: (!shared.strings.is_empty()).then_some(shared.strings),
        warnings: None,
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
