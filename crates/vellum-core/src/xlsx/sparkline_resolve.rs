//! Workbook-level sparkline value resolution across sheets and `definedNames` (#3874).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::sparkline::{ParsedSparkline, json_num, parse_range_ref};
use crate::xlsx::types::{XlsxCell, XlsxSheetModel};
use crate::xlsx::workbook_xml::defined_name_key;

const MAX_SPARKLINE_CELLS: usize = 1000;

fn cell_numeric(c: Option<&XlsxCell>) -> Value {
    let Some(cell) = c else {
        return Value::Null;
    };
    if let Some(n) = cell.raw_numeric_value
        && n.is_finite()
    {
        return json_num(n);
    }
    let trimmed = cell.value.trim();
    if trimmed.is_empty() {
        return Value::Null;
    }
    trimmed
        .replace(',', "")
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
        .map_or(Value::Null, json_num)
}

fn is_col_hidden(sh: &XlsxSheetModel, col: u32) -> bool {
    if let Some(hc) = &sh.hidden_cols
        && hc.contains(&col)
    {
        return true;
    }
    sh.hidden_col_ranges
        .as_ref()
        .is_some_and(|rs| rs.iter().any(|r| col >= r.min_col && col <= r.max_col))
}

/// The cells of a range row by row, each with whether its row or column is hidden.
pub(crate) fn range_cells(
    sh: &XlsxSheetModel,
    sr: u32,
    sc: u32,
    er: u32,
    ec: u32,
) -> impl Iterator<Item = (Option<&XlsxCell>, bool)> {
    (sr..=er).flat_map(move |r| {
        let row_hidden = sh.hidden_rows.as_ref().is_some_and(|hr| hr.contains(&r));
        (sc..=ec).map(move |c| {
            let cell = sh
                .cells
                .get_rc(r, c)
                .or_else(|| sh.hidden_cells.as_ref().and_then(|h| h.get_rc(r, c)));
            (cell, row_hidden || is_col_hidden(sh, c))
        })
    })
}

fn read_range_slots(
    sh: &XlsxSheetModel,
    sr: u32,
    sc: u32,
    er: u32,
    ec: u32,
    display_hidden: bool,
) -> Vec<Value> {
    range_cells(sh, sr, sc, er, ec)
        .filter(|(_, hidden)| display_hidden || !hidden)
        .map(|(cell, _)| cell_numeric(cell))
        .collect()
}

pub(crate) fn resolve_source_range(
    source: &str,
    sheet_name: &str,
    defined_names: &HashMap<String, String>,
) -> Option<(Option<String>, u32, u32, u32, u32)> {
    let mut cur = source.trim().trim_start_matches('=').to_string();
    for _ in 0..8 {
        if let Some(r) = parse_range_ref(&cur) {
            return Some(r);
        }
        let local_key = defined_name_key(sheet_name, &cur);
        let global_key = defined_name_key("", &cur);
        let next = defined_names
            .get(&local_key)
            .or_else(|| defined_names.get(&global_key))?;
        cur = next.trim().trim_start_matches('=').to_string();
    }
    None
}

/// Resolves sparkline values across all parsed sheets using cell values and `definedNames`.
#[allow(clippy::implicit_hasher)]
pub fn resolve_workbook_sparklines(
    sheets: &mut [XlsxSheetModel],
    raw_per_sheet: Vec<Vec<ParsedSparkline>>,
    defined_names: &HashMap<String, String>,
    warnings: &mut Vec<String>,
) {
    let name_to_idx: HashMap<String, usize> = sheets
        .iter()
        .enumerate()
        .map(|(i, s)| (s.name.to_lowercase(), i))
        .collect();

    for (idx, list) in raw_per_sheet.into_iter().enumerate() {
        if list.is_empty() {
            continue;
        }
        let sheet_name = sheets[idx].name.clone();
        let mut unresolved = Vec::new();
        let mut json_list = Vec::with_capacity(list.len());
        for sp in list {
            let values = if let Some((ref_sh, sr, sc, er, ec)) =
                resolve_source_range(&sp.source, &sheet_name, defined_names)
            {
                let area = usize::try_from(er.saturating_sub(sr) + 1)
                    .unwrap_or(usize::MAX)
                    .saturating_mul(
                        usize::try_from(ec.saturating_sub(sc) + 1).unwrap_or(usize::MAX),
                    );
                let target_idx = match ref_sh {
                    Some(n) => name_to_idx.get(&n.to_lowercase()).copied(),
                    None => Some(idx),
                };
                if let Some(t_idx) = target_idx
                    && area <= MAX_SPARKLINE_CELLS
                {
                    read_range_slots(&sheets[t_idx], sr, sc, er, ec, sp.display_hidden)
                } else {
                    unresolved.push(sp.source.clone());
                    Vec::new()
                }
            } else {
                unresolved.push(sp.source.clone());
                Vec::new()
            };
            let mut obj = Map::new();
            obj.insert("row".into(), Value::Number(sp.row.into()));
            obj.insert("col".into(), Value::Number(sp.col.into()));
            obj.insert("type".into(), Value::String(sp.kind));
            obj.insert("values".into(), Value::Array(values));
            obj.insert("source".into(), Value::String(sp.source));
            obj.insert("displayHidden".into(), Value::Bool(sp.display_hidden));
            obj.insert("style".into(), sp.style);
            json_list.push(Value::Object(obj));
        }
        if !unresolved.is_empty() {
            let sample: String = unresolved[0].chars().take(80).collect();
            warnings.push(format!(
                "Sheet \"{sheet_name}\": {} sparkline(s) not drawn because the data range cannot be read (e.g. \"{sample}\").",
                unresolved.len()
            ));
        }
        if !json_list.is_empty() {
            sheets[idx].sparklines = Some(json_list);
        }
    }
}
