//! Print area, print titles, and `printSettings` application onto `XlsxSheetModel` (#3873).

use std::collections::{BTreeMap, HashMap};

use crate::xlsx::print::PrintCapture;
use crate::xlsx::types::XlsxSheetModel;
use crate::xlsx::types_extra::{XlsxHeaderFooter, XlsxHeaderFooterPair, XlsxPrintArea};
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_ROWS, parse_cell_ref};

#[derive(Default, serde::Serialize)]
struct ParsedArea {
    #[serde(skip_serializing_if = "Option::is_none")]
    cols: Option<(u32, u32)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rows: Option<(u32, u32)>,
}

fn split_area_part(s: &str) -> Option<(&str, &str)> {
    let col_end = s.bytes().take_while(u8::is_ascii_alphabetic).count();
    let (col, row) = (&s[..col_end], &s[col_end..]);
    if col.len() > 3 || row.len() > 7 || !row.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((col, row))
}

fn parse_print_area_item(raw: &str) -> Option<ParsedArea> {
    if !raw.matches('\'').count().is_multiple_of(2) {
        return None;
    }
    let tail = raw.rsplit('!').next().unwrap_or(raw);
    let cleaned: String = tail
        .chars()
        .filter(|&c| c != '$' && !c.is_whitespace())
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    let mut parts = cleaned.split(':');
    let a = parts.next()?;
    let b = parts.next().unwrap_or(a);
    if parts.next().is_some() {
        return None;
    }
    let (col_a, row_a) = split_area_part(a)?;
    let (col_b, row_b) = split_area_part(b)?;
    if col_a.is_empty() != col_b.is_empty() || row_a.is_empty() != row_b.is_empty() {
        return None;
    }
    let mut area = ParsedArea::default();
    if !col_a.is_empty() {
        let ca = parse_cell_ref(&format!("{col_a}1")).1;
        let cb = parse_cell_ref(&format!("{col_b}1")).1;
        if ca.max(cb) >= XLSX_MAX_COLS {
            return None;
        }
        area.cols = Some((ca.min(cb), ca.max(cb)));
    }
    if !row_a.is_empty() {
        let ra: u32 = row_a.parse().ok()?;
        let rb: u32 = row_b.parse().ok()?;
        if ra.min(rb) == 0 || ra.max(rb) > XLSX_MAX_ROWS {
            return None;
        }
        area.rows = Some(((ra - 1).min(rb - 1), (ra - 1).max(rb - 1)));
    }
    (area.cols.is_some() || area.rows.is_some()).then_some(area)
}

fn split_print_refs(list: &str) -> impl Iterator<Item = &str> {
    let mut in_quote = false;
    list.split(move |ch| {
        if ch == '\'' {
            in_quote = !in_quote;
        }
        ch == ',' && !in_quote
    })
}

fn parse_print_areas(list: &str) -> (Vec<ParsedArea>, bool) {
    let mut invalid = false;
    let areas: Vec<_> = split_print_refs(list)
        .filter(|reference| !reference.is_empty())
        .filter_map(|reference| {
            let area = parse_print_area_item(reference);
            invalid |= area.is_none();
            area
        })
        .collect();
    invalid |= areas.is_empty() && !list.is_empty();
    (areas, invalid)
}

fn print_ref_owner(reference: &str) -> Option<String> {
    let (owner, _) = reference.rsplit_once('!')?;
    Some(owner.trim().trim_matches('\'').replace("''", "'"))
}

fn built_in_name<'a>(
    names: &'a HashMap<String, String>,
    sheet_name: &str,
    name: &str,
) -> Option<&'a str> {
    let local_key = crate::xlsx::workbook_xml::defined_name_key(sheet_name, name);
    if let Some(v) = names.get(&local_key) {
        return Some(v.as_str());
    }
    let shared_key = crate::xlsx::workbook_xml::defined_name_key("", name);
    let shared = names.get(&shared_key)?;
    print_ref_owner(shared)
        .is_none_or(|owner| owner.eq_ignore_ascii_case(sheet_name))
        .then_some(shared.as_str())
}

fn print_titles(names: &HashMap<String, String>, sheet_name: &str) -> Vec<ParsedArea> {
    let local_key = format!("{sheet_name}!_xlnm.print_titles").to_ascii_lowercase();
    if let Some(local) = names.get(&local_key) {
        return split_print_refs(local)
            .filter_map(parse_print_area_item)
            .collect();
    }
    names
        .get("!_xlnm.print_titles")
        .into_iter()
        .flat_map(|shared| split_print_refs(shared))
        .filter(|reference| {
            print_ref_owner(reference).is_some_and(|owner| owner.eq_ignore_ascii_case(sheet_name))
        })
        .filter_map(parse_print_area_item)
        .collect()
}

fn build_header_footer(cap: &PrintCapture, theme_slots: &[String]) -> Option<XlsxHeaderFooter> {
    let mk_pair = |h: &str, f: &str| XlsxHeaderFooterPair {
        header: (!h.is_empty()).then(|| h.to_string()),
        footer: (!f.is_empty()).then(|| f.to_string()),
    };
    let odd = mk_pair(&cap.odd_header, &cap.odd_footer);
    let even = cap
        .hf_different_odd_even
        .then(|| mk_pair(&cap.even_header, &cap.even_footer));
    let first = cap
        .hf_different_first
        .then(|| mk_pair(&cap.first_header, &cap.first_footer));
    let written = |s: &Option<String>| {
        s.as_deref().is_some_and(|code| {
            let stripped = code.replace("&L", "").replace("&C", "").replace("&R", "");
            !stripped.trim().is_empty()
        })
    };
    let has_any = [Some(&odd), even.as_ref(), first.as_ref()]
        .into_iter()
        .flatten()
        .any(|p| written(&p.header) || written(&p.footer));
    if !has_any {
        return None;
    }
    Some(XlsxHeaderFooter {
        odd,
        even,
        first,
        header_margin: if cap.has_margins {
            cap.margin_header
        } else {
            0.3
        },
        footer_margin: if cap.has_margins {
            cap.margin_footer
        } else {
            0.3
        },
        scale_with_doc: cap.hf_scale_with_doc,
        align_with_margins: Some(cap.hf_align_with_margins),
        theme_slots: Some(theme_slots.to_vec()),
    })
}

fn apply_print_areas(
    sheet: &mut XlsxSheetModel,
    settings: &mut BTreeMap<String, serde_json::Value>,
    areas: &[ParsedArea],
) {
    if let Some(area) = areas.last() {
        let (sr, er) = area.rows.unwrap_or((0, XLSX_MAX_ROWS - 1));
        let (sc, ec) = area.cols.unwrap_or((0, XLSX_MAX_COLS - 1));
        sheet.print_area = Some(XlsxPrintArea {
            start_row: sr,
            start_col: sc,
            end_row: er,
            end_col: ec,
        });
    }
    if areas.len() > 1 {
        settings.insert("areas".to_string(), serde_json::json!(areas));
    }
    if areas.len() == 1
        && let Some((c0, c1)) = areas[0].cols
    {
        settings.insert("cols".to_string(), serde_json::json!([c0, c1]));
    }
}

#[allow(clippy::implicit_hasher)]
pub fn apply_print_capture(
    cap: &PrintCapture,
    sheet: &mut XlsxSheetModel,
    defined_names: &HashMap<String, String>,
    theme_slots: &[String],
) -> bool {
    if let Some(fp) = cap.frozen_pane {
        sheet.frozen_pane = Some(fp);
    }
    if !cap.row_breaks.is_empty() {
        sheet.manual_row_breaks = Some(cap.row_breaks.iter().copied().collect());
    }
    if !cap.col_breaks.is_empty() {
        sheet.manual_col_breaks = Some(cap.col_breaks.iter().copied().collect());
    }
    let (areas, invalid_area) = built_in_name(defined_names, &sheet.name, "_xlnm.print_area")
        .map_or_default(parse_print_areas);
    let mut ps: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    apply_print_areas(sheet, &mut ps, &areas);
    let titles = print_titles(defined_names, &sheet.name);
    if let Some((a, b)) = titles
        .iter()
        .find_map(|t| t.cols.is_none().then_some(t.rows).flatten())
    {
        ps.insert("titleRows".to_string(), serde_json::json!([a, b]));
    }
    if let Some((a, b)) = titles
        .iter()
        .find_map(|t| t.rows.is_none().then_some(t.cols).flatten())
    {
        ps.insert("titleCols".to_string(), serde_json::json!([a, b]));
    }
    if cap.headings {
        ps.insert("headings".to_string(), serde_json::json!(true));
    }
    if cap.grid_lines {
        ps.insert("gridLines".to_string(), serde_json::json!(true));
    }
    if let Some(hf) = build_header_footer(cap, theme_slots) {
        ps.insert(
            "margins".to_string(),
            serde_json::json!({ "left": 0.7, "right": 0.7, "top": 0.75, "bottom": 0.75 }),
        );
        if let Ok(v) = serde_json::to_value(hf) {
            ps.insert("headerFooter".to_string(), v);
        }
        if cap.use_first_page_number
            && let Some(first) = cap.first_page_number
        {
            ps.insert("firstPageNumber".to_string(), serde_json::json!(first));
        }
    }
    if cap.fit_to_page {
        ps.insert(
            "fitToPages".to_string(),
            serde_json::json!({
                "width": cap.fit_to_width.unwrap_or(1),
                "height": cap.fit_to_height.unwrap_or(1),
            }),
        );
    } else if let Some(scale) = cap.scale
        && (10..=400).contains(&scale)
    {
        ps.insert(
            "scale".to_string(),
            serde_json::json!(f64::from(scale) / 100.0),
        );
    }
    if cap.has_margins {
        ps.insert(
            "margins".to_string(),
            serde_json::json!({
                "left": cap.margin_left,
                "right": cap.margin_right,
                "top": cap.margin_top,
                "bottom": cap.margin_bottom,
            }),
        );
    }
    if cap.page_order_over_then_down {
        ps.insert("overThenDown".to_string(), serde_json::json!(true));
    }
    if let Some(o) = &cap.orientation {
        ps.insert("orientation".to_string(), serde_json::json!(o));
    }
    if let Some(p) = cap.paper_size {
        ps.insert("paperSize".to_string(), serde_json::json!(p));
    }
    sheet.print_settings = ps;
    invalid_area
}
