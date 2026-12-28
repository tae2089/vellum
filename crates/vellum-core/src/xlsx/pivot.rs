//! Pivot table styling (`xl/pivotTables/pivotTable*.xml`) over cached worksheet cells (#2495, #3875).

use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::pivot_grid::{
    apply_band_to_cell, apply_edges, merge_dxf, pivot_flag, pivot_offset, read_items, split_block,
    stripe_layer, transpose_borders,
};
use crate::xlsx::pivot_presets::resolve_pivot_bands;
use crate::xlsx::sparkline::parse_range_ref;
use crate::xlsx::types::{XlsxCell, XlsxCellBorders, XlsxSheetModel};
use crate::xlsx::types_extra::{XlsxDxfStyle, XlsxTableStyle};
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget, read_zip_entry_text};
use crate::xlsx_stream::col_index_to_letters;
use crate::xml_stream::find_attr;

const MAX_STYLED_PIVOT_CELLS: usize = 50_000;

type PivotLayer = (String, (u32, u32, u32, u32), bool);

#[allow(clippy::too_many_lines, clippy::similar_names)]
fn style_one_pivot(
    xml: &str,
    sheet: &mut XlsxSheetModel,
    theme: &[String],
    remaining: usize,
) -> usize {
    let Some(piv_blk) = find_tag_blocks(xml, "pivotTableDefinition")
        .into_iter()
        .next()
    else {
        return 0;
    };
    let (piv_attrs, piv_body) = split_block(piv_blk);
    let loc_attrs = find_tag_blocks(piv_body, "location")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).0);
    let Some((ref_sh, sr, sc, er, ec)) = find_attr(loc_attrs, "ref").and_then(parse_range_ref)
    else {
        return 0;
    };
    if ref_sh.is_some() || er >= sheet.rows || ec >= sheet.cols {
        return 0;
    }
    let Some(info_blk) = find_tag_blocks(piv_body, "pivotTableStyleInfo")
        .into_iter()
        .next()
    else {
        return 0;
    };
    let info_attrs = split_block(info_blk).0;
    let style_name = find_attr(info_attrs, "name")
        .or_else(|| {
            sheet
                .table_styles
                .as_ref()
                .and_then(|ts| ts.default_pivot_name.as_deref())
        })
        .unwrap_or("PivotStyleLight16")
        .to_string();
    let custom = sheet
        .table_styles
        .as_ref()
        .and_then(|ts| ts.custom.get(&style_name.to_ascii_lowercase()))
        .cloned();
    let table_style = if let Some(c) = custom {
        c
    } else if let Some(elements) = resolve_pivot_bands(&style_name, theme) {
        XlsxTableStyle {
            elements,
            stripe_sizes: BTreeMap::default(),
        }
    } else {
        return 0;
    };

    let area = (sr, sc, er, ec);
    let width = (ec - sc + 1) as usize;
    let total_cells = ((er - sr + 1) as usize).saturating_mul(width);
    if total_cells > remaining {
        return 0;
    }

    let rows = read_items(piv_body, "rowItems");
    let cols = read_items(piv_body, "colItems");
    let data_sr = (er + 1).min(sr + pivot_offset(loc_attrs, "firstDataRow", 1));
    let data_sc = (ec + 1).min(sc + pivot_offset(loc_attrs, "firstDataCol", 1));
    let header_sr = sr + pivot_offset(loc_attrs, "firstHeaderRow", 0);
    let total_row = data_sr <= er
        && pivot_flag(piv_attrs, "colGrandTotals", true)
        && (rows.is_empty() || rows.get((er - data_sr) as usize).is_some_and(|it| it.grand));
    let total_col = data_sc <= ec
        && pivot_flag(piv_attrs, "rowGrandTotals", true)
        && cols.get((ec - data_sc) as usize).is_some_and(|it| it.grand);
    let data_er = er.saturating_sub(u32::from(total_row));
    let data_ec = ec.saturating_sub(u32::from(total_col));
    let show_headers = pivot_flag(info_attrs, "showColHeaders", true);
    let show_row_stripes = pivot_flag(info_attrs, "showRowStripes", false);
    let show_col_stripes = pivot_flag(info_attrs, "showColStripes", false);
    let normal_color = sheet
        .table_styles
        .as_ref()
        .and_then(|ts| ts.normal_color.clone());

    for row in sr..=er {
        for col in sc..=ec {
            let mut layers: Vec<PivotLayer> = vec![("wholeTable".to_string(), area, false)];
            if row >= data_sr && row <= data_er && col <= data_ec {
                if show_col_stripes && col >= data_sc {
                    let (r_name, r_box) = stripe_layer(
                        &table_style,
                        (data_sr, data_sc, data_er, data_ec),
                        false,
                        col,
                    );
                    layers.push((r_name, r_box, false));
                }
                if show_row_stripes {
                    let (r_name, r_box) =
                        stripe_layer(&table_style, (data_sr, sc, data_er, data_ec), true, row);
                    layers.push((r_name, r_box, false));
                }
            }
            if row >= data_sr
                && col >= data_sc
                && let Some(sub) = cols.get((col - data_sc) as usize).and_then(|i| i.subtotal)
            {
                layers.push((format!("{sub}SubtotalColumn"), (sr, col, er, col), false));
            }
            if row >= data_sr
                && let Some(sub) = rows.get((row - data_sr) as usize).and_then(|i| i.subtotal)
            {
                layers.push((format!("{sub}SubtotalRow"), (row, sc, row, ec), false));
            }
            if show_headers && row >= header_sr && row < data_sr {
                layers.push(("headerRow".to_string(), (row, sc, row, ec), false));
            }
            if total_col && col == ec && row >= data_sr {
                if table_style.elements.contains_key("lastColumn") {
                    layers.push(("lastColumn".to_string(), (sr, col, er, col), false));
                } else {
                    layers.push(("totalRow".to_string(), (sr, col, er, col), true));
                }
            }
            if total_row && row == er {
                layers.push(("totalRow".to_string(), (row, sc, row, ec), false));
            }

            let mut resolved = XlsxDxfStyle::default();
            let mut edges = XlsxCellBorders::default();
            let mut any = false;
            for (role, box_r, do_transpose) in layers {
                let Some(fmt) = table_style.elements.get(&role) else {
                    continue;
                };
                any = true;
                merge_dxf(&mut resolved, fmt);
                if let Some(b) = &fmt.borders {
                    let eff = if do_transpose {
                        transpose_borders(b)
                    } else {
                        b.clone()
                    };
                    apply_edges(&mut edges, box_r, row, col, &eff);
                }
            }
            if !any {
                continue;
            }
            if edges.has_any_side() {
                resolved.borders = Some(edges);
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
            apply_band_to_cell(cell, &resolved, normal_color.as_deref());
        }
    }
    total_cells
}

/// Applies cached pivot-table visual styles referenced by a worksheet's `.rels` (#2495).
#[allow(clippy::implicit_hasher, clippy::too_many_arguments)]
pub fn apply_pivot_styles(
    bytes: &[u8],
    entries: &[ZipEntryMeta],
    pivot_part_rids: &[String],
    sheet_rels: &HashMap<String, SheetRel>,
    sheet: &mut XlsxSheetModel,
    theme_slots: &[String],
    zip_budget: &mut ZipReadBudget,
) {
    let mut ids: BTreeSet<&str> = pivot_part_rids.iter().map(String::as_str).collect();
    for (id, rel) in sheet_rels {
        if !rel.is_external && rel.rel_type.ends_with("/pivotTable") {
            ids.insert(id.as_str());
        }
    }
    if ids.is_empty() {
        return;
    }
    let mut remaining = MAX_STYLED_PIVOT_CELLS;
    for id in ids {
        let Some(rel) = sheet_rels.get(id).filter(|r| !r.is_external) else {
            continue;
        };
        let Some(entry) = entries
            .iter()
            .find(|e| e.name.eq_ignore_ascii_case(&rel.target))
        else {
            continue;
        };
        let Ok(xml) = read_zip_entry_text(bytes, entry, zip_budget) else {
            continue;
        };
        remaining = remaining.saturating_sub(style_one_pivot(&xml, sheet, theme_slots, remaining));
        if remaining == 0 {
            break;
        }
    }
}
