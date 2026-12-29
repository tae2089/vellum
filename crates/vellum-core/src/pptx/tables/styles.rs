use std::collections::HashMap;
use std::sync::Arc;

use crate::pptx::shapes::effects::reference;
use crate::pptx::table_types::{PptxTable, PptxTableBorderSide, PptxTablePalette};
use crate::pptx::text::xml::{attrs, body, child, children};
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color};
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

use super::paint::{CellFill, apply_background, border, cell_fill};

pub(crate) fn read_table_styles_xml(
    xml: &str,
    rels: HashMap<String, SheetRel>,
) -> HashMap<String, PptxTablePalette> {
    let images = Arc::new(
        rels.into_iter()
            .filter(|(_, rel)| !rel.is_external)
            .map(|(id, rel)| (id, rel.target))
            .collect(),
    );
    let list = child(xml, "tblStyleLst").map_or(xml, body);
    children(list)
        .into_iter()
        .filter(|(name, _)| *name == "tblStyle")
        .filter_map(|(_, style)| {
            let id = find_attr(attrs(style), "styleId")?.trim();
            if id.is_empty() {
                return None;
            }
            Some((
                id.to_ascii_lowercase(),
                PptxTablePalette {
                    style_xml: Some(body(style).into()),
                    style_images: Some(Arc::clone(&images)),
                    ..PptxTablePalette::default()
                },
            ))
        })
        .collect()
}

pub(super) fn default_palette() -> PptxTablePalette {
    PptxTablePalette {
        header_fill: Some("#dbeafe".into()),
        header_text: Some("#0f172a".into()),
        band_fill: Some("#f1f5f9".into()),
        default_fill: Some("#ffffff".into()),
        border_color: Some("#cbd5e1".into()),
        ..PptxTablePalette::default()
    }
}

const REGIONS: [&str; 13] = [
    "wholeTbl", "band1H", "band2H", "band1V", "band2V", "firstCol", "lastCol", "firstRow",
    "lastRow", "nwCell", "neCell", "swCell", "seCell",
];

#[derive(Default)]
struct Region {
    fill: Option<CellFill>,
    color: Option<String>,
    bold: Option<bool>,
    #[allow(clippy::option_option)] // missing vs explicit no-fill vs a painted edge
    edges: [Option<Option<PptxTableBorderSide>>; 6],
}

fn read_region(xml: &str, theme: &PptxThemeColors, rels: &HashMap<String, SheetRel>) -> Region {
    let text = child(xml, "tcTxStyle");
    let style = child(xml, "tcStyle").map_or("", body);
    let borders = child(style, "tcBdr").map_or("", body);
    let edges = ["left", "right", "top", "bottom", "insideH", "insideV"].map(|tag| {
        let edge = body(child(borders, tag)?);
        if child(edge, "ln").is_some() {
            return border(edge, "ln", theme);
        }
        let format = reference(edge, "lnRef", theme).1?;
        border(&format.xml, "ln", &format.theme)
    });
    let fill = if let Some(inline) = child(style, "fill") {
        cell_fill(body(inline), theme, rels)
    } else {
        reference(style, "fillRef", theme)
            .1
            .and_then(|format| cell_fill(&format.xml, &format.theme, &format.theme.format_rels))
    };
    let bold = match text.and_then(|node| find_attr(attrs(node), "b")) {
        Some("on" | "1" | "true") => Some(true),
        Some("off" | "0" | "false") => Some(false),
        _ => None,
    };
    Region {
        fill,
        color: text.and_then(|node| resolve_drawing_color(body(node), theme)),
        bold,
        edges,
    }
}

#[derive(Copy, Clone)]
struct At {
    row: usize,
    col: usize,
    last_row: usize,
    last_col: usize,
}

fn region_order(flags: [bool; 6], at: At) -> impl Iterator<Item = usize> {
    let [fr, lr, fc, lc, band_row, band_col] = flags;
    let first_r = fr && at.row == 0;
    let last_r = lr && at.row == at.last_row;
    let first_c = fc && at.col == 0;
    let last_c = lc && at.col == at.last_col;
    [
        Some(0),
        (band_col && !first_c && !last_c)
            .then_some(3 + (at.col.saturating_sub(usize::from(fc))) % 2),
        (band_row && !first_r && !last_r)
            .then_some(1 + (at.row.saturating_sub(usize::from(fr))) % 2),
        first_c.then_some(5),
        last_c.then_some(6),
        first_r.then_some(7),
        last_r.then_some(8),
        (first_r && first_c).then_some(9),
        (first_r && last_c).then_some(10),
        (last_r && first_c).then_some(11),
        (last_r && last_c).then_some(12),
    ]
    .into_iter()
    .flatten()
}

fn edge_indices(index: usize, at: At) -> [usize; 4] {
    let single_row = index >= 7;
    let single_col = matches!(index, 5 | 6 | 9..=12);
    [
        if single_col || at.col == 0 { 0 } else { 5 },
        if single_col || at.col == at.last_col {
            1
        } else {
            5
        },
        if single_row || at.row == 0 { 2 } else { 4 },
        if single_row || at.row == at.last_row {
            3
        } else {
            4
        },
    ]
}

fn apply_regions(
    table: &mut PptxTable,
    style: &str,
    theme: &PptxThemeColors,
    rels: &HashMap<String, SheetRel>,
) {
    let formats =
        REGIONS.map(|name| child(style, name).map(|block| read_region(body(block), theme, rels)));
    let flags = [
        table.first_row,
        table.last_row,
        table.first_col,
        table.last_col,
        table.band_row,
        table.band_col,
    ]
    .map(|v| v == Some(true));
    let last_row = table.cells.len().saturating_sub(1);
    let last_col = table
        .cells
        .iter()
        .map(Vec::len)
        .max()
        .unwrap_or(0)
        .saturating_sub(1);
    for (row, cells) in table.cells.iter_mut().enumerate() {
        for (col, cell) in cells.iter_mut().enumerate() {
            let at = At {
                row,
                col,
                last_row,
                last_col,
            };
            let mut fill = None;
            let mut edges = [None, None, None, None];
            cell.style_bold = Some(false);
            for idx in region_order(flags, at) {
                let Some(region) = formats.get(idx).and_then(Option::as_ref) else {
                    continue;
                };
                fill = region.fill.as_ref().or(fill);
                if let Some(b) = region.bold {
                    cell.style_bold = Some(b);
                }
                if let Some(color) = &region.color {
                    cell.style_text_color = Some(color.clone());
                }
                for (slot, e) in edges.iter_mut().zip(edge_indices(idx, at)) {
                    if let Some(edge) = region.edges.get(e).and_then(Option::as_ref) {
                        *slot = Some(edge.clone());
                    }
                }
            }
            if cell.no_fill.is_none()
                && cell.fill_color.is_none()
                && cell.fill_gradient.is_none()
                && cell.fill_image_path.is_none()
                && let Some(fill) = fill
            {
                fill.clone().apply(cell);
            }
            let [left, right, top, bottom] = edges;
            if left.is_some() || right.is_some() || top.is_some() || bottom.is_some() {
                let dst = cell.borders.get_or_insert_with(Default::default);
                dst.left = dst.left.take().or(left);
                dst.right = dst.right.take().or(right);
                dst.top = dst.top.take().or(top);
                dst.bottom = dst.bottom.take().or(bottom);
            }
        }
    }
}

pub(super) fn apply_table_style(
    table: &mut PptxTable,
    properties: &str,
    theme: &PptxThemeColors,
    catalog: &HashMap<String, PptxTablePalette>,
    rels: &HashMap<String, SheetRel>,
) {
    let inline = child(properties, "tableStyle").map(body);
    let saved = table
        .table_style_id
        .as_deref()
        .and_then(|id| catalog.get(&id.to_ascii_lowercase()));
    let xml = inline.or_else(|| saved.and_then(|s| s.style_xml.as_deref()));
    let images = inline
        .is_none()
        .then(|| saved.and_then(|s| s.style_images.as_deref()))
        .flatten();
    apply_background(table, properties, xml, theme, rels, images);
    if let Some(style) = xml {
        table.custom_style = Some(true);
        apply_regions(table, style, theme, rels);
    }
}
