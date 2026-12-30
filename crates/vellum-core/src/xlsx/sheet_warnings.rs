//! Worksheet-level warnings, default band styles, background picture, and merge/CF/formula checks (#3875).

use std::collections::HashMap;

use crate::xlsx::links::SheetRel;
use crate::xlsx::styles::XlsxStyleInfo;
use crate::xlsx::types::{XlsxCell, XlsxColStyleRange, XlsxSheetModel};
use crate::xlsx::types_extra::XlsxConditionalRule;
use crate::xlsx::zip::ZipEntryMeta;

pub const XLSX_SHEET_BACKGROUND_WARNING: &str =
    "A worksheet background picture could not be displayed.";
pub const XLSX_CF_FORMULA_TRUNCATED_WARNING: &str =
    "Some conditional formatting formulas were truncated because they exceeded the length limit.";
const MAX_XLSX_CF_FORMULA_CHARS: usize = 1024;
const MAX_SAFE_COL: u32 = u32::MAX;

fn push_unique(warnings: &mut Vec<String>, msg: String) {
    if !warnings.iter().any(|w| w == &msg) {
        warnings.push(msg);
    }
}

pub fn collect_print_area_warning(invalid_area: bool, warnings: &mut Vec<String>) {
    if invalid_area {
        push_unique(warnings, "An invalid XLSX print area was ignored.".into());
    }
}

/// Appends the workbook's default cell style (`cellXfs[0]`) as the final fallback column range (#3477).
pub fn add_default_band_style(sheet: &mut XlsxSheetModel, xf0: Option<&XlsxStyleInfo>) {
    let Some(style) = xf0.and_then(XlsxStyleInfo::to_band_style) else {
        return;
    };
    let ranges = sheet.col_style_ranges.get_or_insert_with(Vec::new);
    ranges.push(XlsxColStyleRange {
        min_col: 0,
        max_col: MAX_SAFE_COL,
        style,
    });
}

/// Collects merge cap and overlap warnings matching TS `collectMergeCapWarnings` (#1392).
pub fn collect_merge_warnings(
    sheet_name: &str,
    omitted: usize,
    overlapping: usize,
    warnings: &mut Vec<String>,
) {
    if overlapping > 0 {
        push_unique(
            warnings,
            format!(
                "Sheet \"{sheet_name}\" skipped {overlapping} duplicate or overlapping merge range(s)."
            ),
        );
    }
    if omitted > 0 {
        push_unique(
            warnings,
            format!(
                "Sheet \"{sheet_name}\" truncated: omitted {omitted} merge range(s) beyond sheet merge cap."
            ),
        );
    }
}

fn is_simple_cf_expr(formula: &str) -> bool {
    let s = formula.trim().trim_start_matches('=').trim();
    let bytes = s.as_bytes();
    let mut i = 0usize;
    if bytes.get(i) == Some(&b'$') {
        i += 1;
    }
    let col_start = i;
    while bytes.get(i).is_some_and(u8::is_ascii_alphabetic) {
        i += 1;
    }
    if i == col_start || i - col_start > 3 {
        return false;
    }
    if bytes.get(i) == Some(&b'$') {
        i += 1;
    }
    let row_start = i;
    while bytes.get(i).is_some_and(u8::is_ascii_digit) {
        i += 1;
    }
    if i == row_start {
        return false;
    }
    while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
        i += 1;
    }
    let rest = &s[i..];
    let after_op = rest
        .strip_prefix(">=")
        .or_else(|| rest.strip_prefix("<="))
        .or_else(|| rest.strip_prefix("<>"))
        .or_else(|| rest.strip_prefix('>'))
        .or_else(|| rest.strip_prefix('<'))
        .or_else(|| rest.strip_prefix('='))
        .map(str::trim);
    let Some(rhs) = after_op else {
        return false;
    };
    if rhs.starts_with('"') && rhs.ends_with('"') && rhs.len() >= 2 {
        return !rhs[1..rhs.len() - 1].contains('"');
    }
    let num = rhs.strip_prefix('-').unwrap_or(rhs);
    if num.is_empty() {
        return false;
    }
    let mut parts = num.split('.');
    let Some(int_part) = parts.next() else {
        return false;
    };
    if int_part.is_empty() || !int_part.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    match parts.next() {
        None => true,
        Some(frac) => {
            !frac.is_empty() && frac.bytes().all(|b| b.is_ascii_digit()) && parts.next().is_none()
        }
    }
}

/// Collects unsupported conditional formatting warnings matching TS `collectCfWarnings` (#672).
pub fn collect_cf_warnings(
    sheet_name: &str,
    rules: &[XlsxConditionalRule],
    warnings: &mut Vec<String>,
) {
    for rule in rules {
        if rule.rule_type == "unsupported" {
            let raw = rule.raw_type.as_deref().unwrap_or("unknown");
            push_unique(
                warnings,
                format!(
                    "Sheet \"{sheet_name}\": unsupported conditional formatting rule \"{raw}\"."
                ),
            );
        } else if rule.rule_type == "cellIs"
            && let Some(op) = rule.operator.as_deref()
            && !matches!(
                op,
                "greaterThan"
                    | "greaterThanOrEqual"
                    | "lessThan"
                    | "lessThanOrEqual"
                    | "equal"
                    | "notEqual"
                    | "between"
                    | "notBetween"
            )
        {
            push_unique(
                warnings,
                format!(
                    "Sheet \"{sheet_name}\": unsupported conditional formatting operator \"{op}\"."
                ),
            );
        } else if rule.formulas.as_ref().is_some_and(|fs| {
            fs.iter()
                .any(|f| f.trim().len() > MAX_XLSX_CF_FORMULA_CHARS)
        }) {
            push_unique(warnings, XLSX_CF_FORMULA_TRUNCATED_WARNING.to_string());
        } else if rule.rule_type == "expression" {
            let f0 = rule
                .formulas
                .as_ref()
                .and_then(|fs| fs.first())
                .map_or("", String::as_str);
            if !is_simple_cf_expr(f0) {
                push_unique(
                    warnings,
                    format!(
                        "Sheet \"{sheet_name}\": unsupported conditional formatting expression \"{f0}\"."
                    ),
                );
            }
        }
    }
}

fn is_blank_formula_cell(cell: &XlsxCell) -> bool {
    if cell.formula.is_none() || !cell.value.is_empty() {
        return false;
    }
    let has_cached = cell
        .has_cached_value
        .unwrap_or_else(|| cell.raw_type == "str");
    !has_cached
}

/// Emits warning when formula cells have no saved cached value (#2494, #2656).
pub fn collect_formula_result_warnings(sheet: &XlsxSheetModel, warnings: &mut Vec<String>) {
    if sheet.show_formulas == Some(true) {
        return;
    }
    let blank = sheet
        .cells
        .values()
        .filter(|c| is_blank_formula_cell(c))
        .count();
    if blank > 0 {
        warnings.push(format!(
            "Sheet \"{}\": {blank} formula cell(s) have no saved result and are shown blank. Recalculate and save the file in a spreadsheet app to see them.",
            sheet.name
        ));
    }
}

/// Resolves `<picture r:id="..."/>` worksheet background to a canonical media entry or warns (#2473).
#[allow(clippy::implicit_hasher)]
pub fn apply_sheet_background(
    sheet: &mut XlsxSheetModel,
    picture_rid: Option<&str>,
    sheet_rels: &HashMap<String, SheetRel>,
    entries: &[ZipEntryMeta],
    warnings: &mut Vec<String>,
) {
    let Some(rid) = picture_rid else {
        return;
    };
    if let Some(rel) = sheet_rels.get(rid)
        && !rel.is_external
        && rel.target.to_ascii_lowercase().starts_with("xl/media/")
        && let Some(entry) = entries
            .iter()
            .find(|e| e.name.eq_ignore_ascii_case(&rel.target))
    {
        sheet.background_picture = Some(entry.name.clone());
        return;
    }
    push_unique(warnings, XLSX_SHEET_BACKGROUND_WARNING.to_string());
}
