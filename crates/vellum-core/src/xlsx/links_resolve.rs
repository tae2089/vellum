//! Internal workbook hyperlink target resolution across sheets and defined names (#3873).

use std::collections::HashMap;

use crate::xlsx::links::try_parse_cell_ref;
use crate::xlsx::types::{XlsxCell, XlsxSheetModel};
use crate::xlsx::types_extra::XlsxCellRef;
use crate::xlsx::workbook_xml::defined_name_key;
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_ROWS};

const MAX_NAME_HOPS: usize = 8;

fn parse_direct_range_ref(text: &str) -> Option<(Option<String>, u32, u32)> {
    let s = text.trim();
    let (sheet, cell_part) = if let Some(rest) = s.strip_prefix('\'') {
        let mut name = String::new();
        let mut chars = rest.chars().peekable();
        let mut closed = false;
        while let Some(c) = chars.next() {
            if c == '\'' {
                if chars.peek() == Some(&'\'') {
                    chars.next();
                    name.push('\'');
                } else {
                    closed = true;
                    break;
                }
            } else {
                name.push(c);
            }
        }
        if !closed || chars.next() != Some('!') {
            return None;
        }
        let rest_str: String = chars.collect();
        (Some(name), rest_str)
    } else if let Some((sh, rest)) = s.split_once('!') {
        (Some(sh.to_string()), rest.to_string())
    } else {
        (None, s.to_string())
    };
    let bounded_cell = |reference: &str| {
        let (row, col) = try_parse_cell_ref(&reference.replace('$', ""))?;
        (row < XLSX_MAX_ROWS && col < XLSX_MAX_COLS).then_some((row, col))
    };
    let mut refs = cell_part.split(':');
    let (row, col) = bounded_cell(refs.next()?)?;
    if let Some(end) = refs.next() {
        bounded_cell(end)?;
    }
    if refs.next().is_some() {
        return None;
    }
    Some((sheet, row, col))
}

fn resolve_internal_location(
    raw_loc: &str,
    current_sheet: &str,
    defined_names: &HashMap<String, String>,
) -> Option<(Option<String>, u32, u32)> {
    let mut text = raw_loc.trim().trim_start_matches('#').to_string();
    for _ in 0..MAX_NAME_HOPS {
        if let Some(res) = parse_direct_range_ref(&text) {
            return Some(res);
        }
        let (scope, name) = if let Some((sh, nm)) = text.split_once('!') {
            (
                sh.trim().trim_matches('\'').replace("''", "'"),
                nm.trim().to_string(),
            )
        } else {
            (current_sheet.to_string(), text.clone())
        };
        let next = defined_names
            .get(&defined_name_key(&scope, &name))
            .or_else(|| defined_names.get(&defined_name_key("", &name)))?;
        text.clone_from(next);
    }
    None
}

fn is_cell_hidden(sh: &XlsxSheetModel, row: u32, col: u32) -> bool {
    if sh.hidden_rows.as_ref().is_some_and(|hr| hr.contains(&row)) {
        return true;
    }
    if sh.hidden_cols.as_ref().is_some_and(|hc| hc.contains(&col)) {
        return true;
    }
    sh.hidden_col_ranges
        .as_ref()
        .is_some_and(|rs| rs.iter().any(|r| col >= r.min_col && col <= r.max_col))
}

#[allow(clippy::implicit_hasher)]
pub fn resolve_workbook_internal_links(
    sheets: &mut [XlsxSheetModel],
    defined_names: &HashMap<String, String>,
) {
    let sheet_index: HashMap<String, usize> = sheets
        .iter()
        .enumerate()
        .map(|(i, s)| (s.name.to_lowercase(), i))
        .collect();
    for (idx, sh) in sheets.iter_mut().enumerate() {
        let cur_name = sh.name.clone();
        let resolve_cell = |cell: &mut XlsxCell| {
            let Some(loc) = cell.hyperlink_location.as_deref() else {
                return;
            };
            let Some((target_sheet, row, col)) =
                resolve_internal_location(loc, &cur_name, defined_names)
            else {
                return;
            };
            let target_idx = match target_sheet {
                Some(ref name) => sheet_index.get(&name.to_lowercase()).copied(),
                None => Some(idx),
            };
            if let Some(ti) = target_idx {
                cell.hyperlink_sheet_index = Some(ti);
                cell.hyperlink_cell = Some(XlsxCellRef { row, col });
            }
        };
        for cell in sh.cells.values_mut() {
            resolve_cell(cell);
        }
        if let Some(raw_blank) = sh.link_only_cells.take() {
            let mut kept = Vec::new();
            for mut cell in raw_blank {
                if is_cell_hidden(sh, cell.row, cell.col) {
                    continue;
                }
                resolve_cell(&mut cell);
                if cell.hyperlink.is_none() && cell.hyperlink_sheet_index.is_none() {
                    continue;
                }
                sh.rows = sh.rows.max(cell.row + 1);
                sh.cols = sh.cols.max(cell.col + 1);
                kept.push(cell);
            }
            if !kept.is_empty() {
                sh.link_only_cells = Some(kept);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::parse_direct_range_ref;

    #[test]
    fn validates_both_internal_link_range_endpoints() {
        assert_eq!(
            parse_direct_range_ref("'Table'!$XFD$1048576"),
            Some((Some("Table".into()), 1_048_575, 16_383))
        );
        assert_eq!(
            parse_direct_range_ref("Table!$XFC$1048575:$XFD$1048576"),
            Some((Some("Table".into()), 1_048_574, 16_382))
        );
        for location in [
            "Table!XFE1",
            "Table!XFD1048577",
            "Table!A1:$XFE$1",
            "Table!A1:XFD1048577",
            "Table!A1:B2:C3",
        ] {
            assert!(parse_direct_range_ref(location).is_none(), "{location}");
        }
    }
}
