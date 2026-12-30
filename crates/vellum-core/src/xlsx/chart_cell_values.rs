//! Workbook-level ranges: sparklines, and charts saved without value caches (#4534).

use std::collections::HashMap;
use std::fmt::Write as _;

use serde_json::Value;

use crate::xlsx::drawing_anchor::{Tag, tags};
use crate::xlsx::sparkline::ParsedSparkline;
use crate::xlsx::sparkline_resolve::{
    range_cells, resolve_source_range, resolve_workbook_sparklines,
};
use crate::xlsx::types::{XlsxCell, XlsxSheetModel};
use crate::xml_entities::{InvalidXmlCharPolicy, decode_xml_entities};
use crate::xml_stream::{attr_value, local_name};

/// The chart reader's own limit for one series.
const MAX_REFERENCE_CELLS: u64 = 10_000;
/// Cells all charts of a workbook may read, so a small file cannot expand without bound.
const MAX_WORKBOOK_CELLS: u64 = 500_000;

/// Reads the cells sparklines and charts refer to, once every sheet is parsed.
pub(crate) fn resolve_workbook_ranges(
    sheets: &mut [XlsxSheetModel],
    raw_sparklines: Vec<Vec<ParsedSparkline>>,
    defined_names: &HashMap<String, String>,
    warnings: &mut Vec<String>,
) {
    resolve_workbook_sparklines(sheets, raw_sparklines, defined_names, warnings);
    let mut budget = MAX_WORKBOOK_CELLS;
    for idx in 0..sheets.len() {
        let mut charts = sheets[idx].charts.take();
        for chart in charts.iter_mut().flatten() {
            let Some(Value::String(xml)) = chart.get_mut("chartXml") else {
                continue;
            };
            let mut unresolved = Vec::new();
            let filled = fill_missing_caches(xml, |formula, usage| {
                let cells =
                    reference_cells(formula, usage, sheets, idx, defined_names, &mut budget);
                if cells.is_none() {
                    unresolved.push(formula.to_string());
                }
                cells
            });
            if let Some(filled) = filled {
                *xml = filled;
            }
            if let Some(first) = unresolved.first() {
                let sample: String = first.chars().take(80).collect();
                warnings.push(format!(
                    "Sheet \"{}\": {} chart data range(s) cannot be read (e.g. \"{sample}\").",
                    sheets[idx].name,
                    unresolved.len()
                ));
            }
        }
        sheets[idx].charts = charts;
    }
}

/// Where a chart uses a reference, and whether it leaves hidden cells out.
#[derive(Clone, Copy)]
struct ReferenceUse {
    in_categories: bool,
    visible_only: bool,
}

/// The cells of a referenced range in order, and whether each one is hidden.
type ReferenceCells<'a> = Vec<(Option<&'a XlsxCell>, bool)>;

fn reference_cells<'a>(
    formula: &str,
    usage: ReferenceUse,
    sheets: &'a [XlsxSheetModel],
    own_sheet: usize,
    defined_names: &HashMap<String, String>,
    budget: &mut u64,
) -> Option<ReferenceCells<'a>> {
    let (sheet, r1, c1, r2, c2) =
        resolve_source_range(formula, &sheets[own_sheet].name, defined_names)?;
    // Categories several columns wide are levels, which one flat list cannot say.
    if usage.in_categories && r1 != r2 && c1 != c2 {
        return None;
    }
    let sheet = match sheet {
        Some(name) => sheets
            .iter()
            .find(|s| s.name.to_lowercase() == name.to_lowercase())?,
        None => &sheets[own_sheet],
    };
    // Parsing drops the cells of hidden rows, so a chart that plots them has no values to show.
    let hidden_rows = sheet.hidden_rows.as_deref().unwrap_or_default();
    if !usage.visible_only && hidden_rows.iter().any(|row| (r1..=r2).contains(row)) {
        return None;
    }
    let count = u64::from(r2 - r1 + 1) * u64::from(c2 - c1 + 1);
    if count > MAX_REFERENCE_CELLS || count > *budget {
        return None;
    }
    *budget -= count;
    Some(range_cells(sheet, r1, c1, r2, c2).collect())
}

/// A `c:numRef` or `c:strRef` being read.
struct OpenReference<'a> {
    tag: &'a str,
    in_categories: bool,
    formula_start: usize,
    formula: Option<(&'a str, usize)>,
    has_cache: bool,
}

/// Adds a cache to each reference that has none. `None` when nothing had to be added.
fn fill_missing_caches<'a>(
    xml: &str,
    mut read: impl FnMut(&str, ReferenceUse) -> Option<ReferenceCells<'a>>,
) -> Option<String> {
    let opening =
        |name: &str| tags(xml).find(|(_, tag)| !tag.closing && local_name(tag.name) == name);
    let visible_only = opening("plotVisOnly").is_none_or(|(_, tag)| is_on(&tag));
    // A date axis places its categories by serial number; any other axis shows the cell's text.
    let date_axis = opening("dateAx").is_some();
    let mut out = String::new();
    let mut copied = 0;
    let mut in_categories = false;
    let mut open: Option<OpenReference> = None;
    for (start, tag) in tags(xml) {
        match (local_name(tag.name), tag.closing) {
            ("cat", closing) => in_categories = !closing && !tag.self_closing,
            ("numRef" | "strRef", false) if !tag.self_closing => {
                open = Some(OpenReference {
                    tag: tag.name,
                    in_categories,
                    formula_start: 0,
                    formula: None,
                    has_cache: false,
                });
            }
            ("numRef" | "strRef", true) => {
                let Some(reference) = open.take().filter(|r| !r.has_cache) else {
                    continue;
                };
                let Some((formula, end)) = reference.formula else {
                    continue;
                };
                let formula = decode_xml_entities(formula, InvalidXmlCharPolicy::Strip);
                let Some(range) = read(
                    &formula,
                    ReferenceUse {
                        in_categories: reference.in_categories,
                        visible_only,
                    },
                ) else {
                    continue;
                };
                out.push_str(&xml[copied..end]);
                push_cache(&mut out, &reference, &range, visible_only, date_axis);
                copied = end;
            }
            ("f", closing) => {
                if let Some(reference) = open.as_mut() {
                    if closing {
                        reference.formula = Some((&xml[reference.formula_start..start], tag.end));
                    } else {
                        reference.formula_start = tag.end;
                    }
                }
            }
            ("numCache" | "strCache", _) => {
                if let Some(reference) = open.as_mut() {
                    reference.has_cache = true;
                }
            }
            _ => {}
        }
    }
    if copied == 0 {
        return None;
    }
    out.push_str(&xml[copied..]);
    Some(out)
}

fn is_on(tag: &Tag) -> bool {
    !matches!(attr_value(tag.attrs, "val").as_deref(), Some("0" | "false"))
}

fn push_cache(
    out: &mut String,
    reference: &OpenReference,
    range: &[(Option<&XlsxCell>, bool)],
    visible_only: bool,
    date_axis: bool,
) {
    let prefix = &reference.tag[..reference.tag.len() - local_name(reference.tag).len()];
    let numeric = local_name(reference.tag) == "numRef";
    let cache = if numeric { "numCache" } else { "strCache" };
    let as_text = !numeric || (reference.in_categories && !date_axis);
    let mut points = String::new();
    let mut count = 0;
    for (cell, hidden) in range {
        if *hidden && visible_only {
            continue;
        }
        if let Some(value) = cell.and_then(|cell| point_value(cell, as_text)) {
            let _ = write!(
                points,
                "<{prefix}pt idx=\"{count}\"><{prefix}v>{value}</{prefix}v></{prefix}pt>"
            );
        }
        count += 1;
    }
    let _ = write!(
        out,
        "<{prefix}{cache}><{prefix}ptCount val=\"{count}\"/>{points}</{prefix}{cache}>"
    );
}

fn point_value(cell: &XlsxCell, as_text: bool) -> Option<String> {
    if as_text {
        (!cell.value.is_empty()).then(|| crate::xfdf::style::escape_xml(&cell.value))
    } else {
        cell.raw_numeric_value.map(|number| number.to_string())
    }
}
