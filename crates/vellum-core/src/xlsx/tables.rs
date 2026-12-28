//! XLSX table (`xl/tables/table*.xml`) parsing and cell style application (#3873).

use std::collections::HashMap;

use crate::xlsx::links::try_parse_cell_ref;
use crate::xlsx::table_presets::resolve_preset_table_style;
use crate::xlsx::table_style_resolve::{
    TableCellFormat, TableOptions, TableRegion, apply_format_to_cell, reconcile_edge,
    resolve_table_cell_format,
};
use crate::xlsx::types::{XlsxCell, XlsxSheetModel};
use crate::xlsx::types_extra::XlsxTableStyleCatalog;
use crate::xlsx_stream::col_index_to_letters;
use crate::xml_stream::{
    XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

const MAX_TABLE_CELLS: usize = 50_000;

fn is_truthy(val: Option<&str>) -> bool {
    matches!(
        val.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("1" | "true")
    )
}

fn parse_table_ref(ref_str: &str) -> Option<(u32, u32, u32, u32)> {
    let mut parts = ref_str.split(':');
    let a = try_parse_cell_ref(parts.next()?)?;
    let b = parts.next().and_then(try_parse_cell_ref).unwrap_or(a);
    Some((a.0.min(b.0), a.0.max(b.0), a.1.min(b.1), a.1.max(b.1)))
}

struct ParsedTableXml {
    region: TableRegion,
    style_name: Option<String>,
    options: TableOptions,
}

fn parse_table_xml(xml: &str) -> Option<ParsedTableXml> {
    let Ok(mut tok) = XmlStreamTokenizer::new(xml) else {
        return None;
    };
    let mut range: Option<(u32, u32, u32, u32)> = None;
    let mut header_rows: u32 = 1;
    let mut total_rows: u32 = 0;
    let mut style_name: Option<String> = None;
    let mut options = TableOptions {
        row_stripes: false,
        column_stripes: false,
        first_column: false,
        last_column: false,
    };
    let mut entity_budget = 0usize;

    while let Ok(Some(token)) = tok.next_token() {
        if let XmlToken::StartElement {
            name,
            attrs_raw: attrs,
            ..
        } = token
        {
            match local_name(name) {
                "table" => {
                    range = find_attr(attrs, "ref").and_then(parse_table_ref);
                    header_rows = find_attr(attrs, "headerRowCount")
                        .and_then(|s| s.parse::<u32>().ok())
                        .unwrap_or(1);
                    if is_truthy(find_attr(attrs, "totalsRowShown"))
                        || find_attr(attrs, "totalsRowCount").is_some()
                    {
                        total_rows = find_attr(attrs, "totalsRowCount")
                            .and_then(|s| s.parse::<u32>().ok())
                            .unwrap_or(0);
                    }
                }
                "tableStyleInfo" => {
                    style_name = find_attr(attrs, "name").map(|s| {
                        decode_entities_bounded(s, &mut entity_budget)
                            .unwrap_or_else(|_| s.to_string())
                    });
                    options = TableOptions {
                        row_stripes: is_truthy(find_attr(attrs, "showRowStripes")),
                        column_stripes: is_truthy(find_attr(attrs, "showColumnStripes")),
                        first_column: is_truthy(find_attr(attrs, "showFirstColumn")),
                        last_column: is_truthy(find_attr(attrs, "showLastColumn")),
                    };
                }
                _ => {}
            }
        }
    }

    let (r0, r1, c0, c1) = range?;
    let data_start = r0.saturating_add(header_rows).min(r1 + 1);
    let data_end = r1.saturating_sub(total_rows);
    Some(ParsedTableXml {
        region: TableRegion {
            r0,
            r1,
            c0,
            c1,
            data_start,
            data_end,
        },
        style_name,
        options,
    })
}

/// Applies all parsed table XMLs onto `sheet` without overriding explicit cell styles.
pub fn apply_xlsx_tables(
    sheet: &mut XlsxSheetModel,
    table_xmls: &[String],
    catalog: Option<&XlsxTableStyleCatalog>,
    theme_slots: &[String],
) {
    let normal_color = catalog.and_then(|c| c.normal_color.as_deref());
    for xml in table_xmls {
        let Some(parsed) = parse_table_xml(xml) else {
            continue;
        };
        let style_name = parsed
            .style_name
            .as_deref()
            .or_else(|| catalog.and_then(|c| c.default_name.as_deref()));
        let Some(name) = style_name else { continue };
        let style = catalog
            .and_then(|c| c.custom.get(&name.to_ascii_lowercase()).cloned())
            .or_else(|| resolve_preset_table_style(name, theme_slots));
        let Some(style) = style else { continue };

        let r = parsed.region;
        let count = ((r.r1 - r.r0 + 1) as usize).saturating_mul((r.c1 - r.c0 + 1) as usize);
        if count > MAX_TABLE_CELLS {
            continue;
        }
        let mut grid: HashMap<(u32, u32), TableCellFormat> = HashMap::with_capacity(count);
        for row in r.r0..=r.r1 {
            for col in r.c0..=r.c1 {
                grid.insert(
                    (row, col),
                    resolve_table_cell_format(&style, r, parsed.options, row, col),
                );
            }
        }
        for row in r.r0..=r.r1 {
            for col in r.c0..=r.c1 {
                if row < r.r1
                    && let Some(mut cur) = grid.remove(&(row, col))
                {
                    if let Some(below) = grid.get_mut(&(row + 1, col)) {
                        reconcile_edge(&mut cur.bottom, &mut below.top);
                    }
                    grid.insert((row, col), cur);
                }
                if col < r.c1
                    && let Some(mut cur) = grid.remove(&(row, col))
                {
                    if let Some(right) = grid.get_mut(&(row, col + 1)) {
                        reconcile_edge(&mut cur.right, &mut right.left);
                    }
                    grid.insert((row, col), cur);
                }
            }
        }
        for row in r.r0..=r.r1 {
            for col in r.c0..=r.c1 {
                let Some(fmt) = grid.get(&(row, col)) else {
                    continue;
                };
                if !fmt.has_visible() {
                    continue;
                }
                let key = format!("{row}:{col}");
                let cell = sheet.cells.entry(key).or_insert_with(|| XlsxCell {
                    row,
                    col,
                    cell_ref: format!("{}{}", col_index_to_letters(col), row + 1),
                    value: String::new(),
                    raw_type: "s".to_string(),
                    ..Default::default()
                });
                apply_format_to_cell(cell, fmt, normal_color);
                sheet.rows = sheet.rows.max(row + 1);
                sheet.cols = sheet.cols.max(col + 1);
            }
        }
    }
}
