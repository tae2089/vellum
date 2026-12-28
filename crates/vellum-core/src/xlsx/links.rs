//! XLSX hyperlinks (sheet `<hyperlinks>`, `HYPERLINK(...)` formulas, internal target
//! resolution) and sheet `.rels` parser (#3873).

use std::collections::HashMap;

use crate::xlsx::types::{XlsxCell, XlsxSheetModel, XlsxUnderline};
use crate::xlsx::types_extra::XlsxCellRef;
use crate::xlsx::zip::normalize_zip_path;
use crate::xlsx_stream::{col_index_to_letters, parse_cell_ref};
use crate::xml_stream::{
    XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

const LINK_COLOR: &str = "#2563eb";
const MAX_NAME_HOPS: usize = 8;

#[derive(Debug, Clone)]
pub struct SheetRel {
    pub target: String,
    pub rel_type: String,
    pub is_external: bool,
}

pub fn parse_sheet_rels(xml: &str, sheet_dir: &str) -> HashMap<String, SheetRel> {
    let mut map = HashMap::new();
    let Ok(mut tok) = XmlStreamTokenizer::new(xml) else {
        return map;
    };
    let mut entity_budget = 0usize;
    while let Ok(Some(token)) = tok.next_token() {
        if let XmlToken::StartElement {
            name,
            attrs_raw: attrs,
            ..
        } = token
            && local_name(name) == "Relationship"
            && let (Some(id), Some(raw_target)) =
                (find_attr(attrs, "Id"), find_attr(attrs, "Target"))
        {
            let target_dec = decode_entities_bounded(raw_target, &mut entity_budget)
                .unwrap_or_else(|_| raw_target.to_string());
            let is_external =
                find_attr(attrs, "TargetMode").is_some_and(|m| m.eq_ignore_ascii_case("external"));
            let rel_type = find_attr(attrs, "Type").unwrap_or("").to_string();
            let target = if is_external {
                target_dec
            } else {
                normalize_zip_path(sheet_dir, &target_dec)
            };
            map.insert(
                id.to_string(),
                SheetRel {
                    target,
                    rel_type,
                    is_external,
                },
            );
        }
    }
    map
}

#[derive(Debug, Clone)]
pub struct RawHyperlink {
    pub ref_str: String,
    pub r_id: Option<String>,
    pub location: Option<String>,
    pub tooltip: Option<String>,
    pub display: Option<String>,
}

pub(crate) fn parse_raw_hyperlink(attrs: &str, entity_budget: &mut usize) -> Option<RawHyperlink> {
    let ref_str = find_attr(attrs, "ref")?.to_string();
    let dec = |k: &str, budget: &mut usize| -> Option<String> {
        let v = find_attr(attrs, k)?;
        Some(decode_entities_bounded(v, budget).unwrap_or_else(|_| v.to_string()))
    };
    let r_id = find_attr(attrs, "r:id")
        .or_else(|| find_attr(attrs, "id"))
        .map(str::to_string);
    Some(RawHyperlink {
        ref_str,
        r_id,
        location: dec("location", entity_budget),
        tooltip: dec("tooltip", entity_budget),
        display: dec("display", entity_budget),
    })
}

#[must_use]
pub fn is_safe_external_url(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")
}

fn sanitize_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    (!trimmed.is_empty() && is_safe_external_url(trimmed)).then(|| trimmed.to_string())
}

fn parse_hyperlink_formula(formula: &str) -> Option<(String, Option<String>)> {
    let trimmed = formula.trim().trim_start_matches('=').trim();
    let rest = trimmed
        .get(..9)
        .filter(|p| p.eq_ignore_ascii_case("hyperlink"))
        .map(|_| trimmed[9..].trim())?;
    let inner = rest.strip_prefix('(')?.strip_suffix(')')?.trim();
    let mut chars = inner.chars().peekable();
    let read_str = |it: &mut std::iter::Peekable<std::str::Chars<'_>>| -> Option<String> {
        while it.peek().is_some_and(|c| c.is_whitespace()) {
            it.next();
        }
        if it.next()? != '"' {
            return None;
        }
        let mut out = String::new();
        while let Some(c) = it.next() {
            if c == '"' {
                if it.peek() == Some(&'"') {
                    it.next();
                    out.push('"');
                } else {
                    return Some(out);
                }
            } else {
                out.push(c);
            }
        }
        None
    };
    let url = read_str(&mut chars)?;
    while chars.peek().is_some_and(|c| c.is_whitespace()) {
        chars.next();
    }
    let label = if chars.peek() == Some(&',') {
        chars.next();
        let lbl = read_str(&mut chars)?;
        while chars.peek().is_some_and(|c| c.is_whitespace()) {
            chars.next();
        }
        if chars.peek().is_some() {
            return None;
        }
        Some(lbl)
    } else if chars.peek().is_none() {
        None
    } else {
        return None;
    };
    Some((url, label))
}

pub(crate) fn try_parse_cell_ref(raw: &str) -> Option<(u32, u32)> {
    let s = raw.trim();
    let col_end = s.bytes().take_while(u8::is_ascii_alphabetic).count();
    if col_end == 0 || col_end > 3 {
        return None;
    }
    let row_part = &s[col_end..];
    if row_part.is_empty()
        || row_part.len() > 7
        || !row_part.bytes().all(|b| b.is_ascii_digit())
        || row_part.parse::<u32>().ok().unwrap_or(0) == 0
    {
        return None;
    }
    Some(parse_cell_ref(s))
}

fn parse_range_bounds(ref_str: &str) -> Option<(u32, u32, u32, u32)> {
    let mut parts = ref_str.split(':');
    let a = try_parse_cell_ref(parts.next()?)?;
    let b = parts.next().and_then(try_parse_cell_ref).unwrap_or(a);
    Some((a.0.min(b.0), a.0.max(b.0), a.1.min(b.1), a.1.max(b.1)))
}

fn style_as_link(cell: &mut XlsxCell) {
    if cell.color.is_none() {
        cell.color = Some(LINK_COLOR.to_string());
    }
    if cell.underline.is_none() {
        cell.underline = Some(XlsxUnderline::Bool(true));
    }
}

#[allow(clippy::implicit_hasher)]
pub fn apply_sheet_hyperlinks(
    sheet: &mut XlsxSheetModel,
    raw_links: &[RawHyperlink],
    rels: &HashMap<String, SheetRel>,
) {
    let mut link_only = Vec::new();
    for link in raw_links {
        let url = link
            .r_id
            .as_deref()
            .and_then(|id| rels.get(id))
            .filter(|r| r.is_external)
            .and_then(|r| sanitize_url(&r.target));
        let location = link
            .location
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if url.is_none() && location.is_none() {
            continue;
        }
        let Some((r0, r1, c0, c1)) = parse_range_bounds(&link.ref_str) else {
            continue;
        };
        let span = ((r1 - r0 + 1) as usize).saturating_mul((c1 - c0 + 1) as usize);
        if span > 10_000 {
            continue;
        }
        for row in r0..=r1 {
            for col in c0..=c1 {
                let key = format!("{row}:{col}");
                if !sheet.cells.contains_key(&key) {
                    let display = link
                        .display
                        .as_deref()
                        .or(url.as_deref())
                        .or(location.as_deref())
                        .unwrap_or("");
                    if display.is_empty() {
                        continue;
                    }
                    sheet.cells.insert(
                        key.clone(),
                        XlsxCell {
                            row,
                            col,
                            cell_ref: format!("{}{}", col_index_to_letters(col), row + 1),
                            value: display.to_string(),
                            raw_type: "s".to_string(),
                            ..Default::default()
                        },
                    );
                    link_only.push(key.clone());
                    sheet.rows = sheet.rows.max(row + 1);
                    sheet.cols = sheet.cols.max(col + 1);
                }
                if let Some(cell) = sheet.cells.get_mut(&key) {
                    if let Some(u) = &url {
                        cell.hyperlink = Some(u.clone());
                    } else if let Some(loc) = &location {
                        cell.hyperlink_location = Some(loc.clone());
                    }
                    if let Some(tip) = &link.tooltip
                        && !tip.is_empty()
                    {
                        cell.hyperlink_tooltip = Some(tip.clone());
                    }
                    style_as_link(cell);
                }
            }
        }
    }
    if !link_only.is_empty() {
        sheet.link_only_cells = Some(link_only);
    }

    for cell in sheet.cells.values_mut() {
        if cell.hyperlink.is_some() || cell.hyperlink_location.is_some() {
            continue;
        }
        let Some(formula) = cell.formula.as_deref() else {
            continue;
        };
        let Some((raw_target, label)) = parse_hyperlink_formula(formula) else {
            continue;
        };
        if let Some(u) = sanitize_url(&raw_target) {
            cell.hyperlink = Some(u);
        } else if let Some(loc) = raw_target.strip_prefix('#')
            && !loc.trim().is_empty()
        {
            cell.hyperlink_location = Some(loc.trim().to_string());
        } else {
            continue;
        }
        if cell.value.is_empty() {
            cell.value = label.unwrap_or(raw_target);
        }
        style_as_link(cell);
    }
}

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
    let first = cell_part.split(':').next()?;
    let cleaned: String = first.chars().filter(|&c| c != '$').collect();
    let (row, col) = try_parse_cell_ref(&cleaned)?;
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
            .get(&format!("{scope}!{name}").to_ascii_lowercase())
            .or_else(|| defined_names.get(&format!("!{name}").to_ascii_lowercase()))?;
        text.clone_from(next);
    }
    None
}

#[allow(clippy::implicit_hasher)]
pub fn resolve_workbook_internal_links(
    sheets: &mut [XlsxSheetModel],
    defined_names: &HashMap<String, String>,
) {
    let sheet_index: HashMap<String, usize> = sheets
        .iter()
        .enumerate()
        .map(|(i, s)| (s.name.to_ascii_lowercase(), i))
        .collect();
    for (idx, sh) in sheets.iter_mut().enumerate() {
        let cur_name = sh.name.clone();
        for cell in sh.cells.values_mut() {
            let Some(loc) = cell.hyperlink_location.as_deref() else {
                continue;
            };
            let Some((target_sheet, row, col)) =
                resolve_internal_location(loc, &cur_name, defined_names)
            else {
                continue;
            };
            let target_idx = match target_sheet {
                Some(ref name) => sheet_index.get(&name.to_ascii_lowercase()).copied(),
                None => Some(idx),
            };
            if let Some(ti) = target_idx {
                cell.hyperlink_sheet_index = Some(ti);
                cell.hyperlink_cell = Some(XlsxCellRef { row, col });
            }
        }
    }
}
