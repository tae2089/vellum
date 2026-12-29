//! PPTX table and table-style parser (`p:graphicFrame` -> `a:tbl`) (#3885).

mod cell_text;
mod paint;
mod palette;
mod styles;

use std::collections::HashMap;

use crate::pptx::shapes::BoxPt;
use crate::pptx::shapes_geom::{parse_emu_pt, read_box_from_xfrm};
pub use crate::pptx::table_types::{
    PptxRunOverride, PptxTable, PptxTableBorderSide, PptxTableBorders, PptxTableCell,
    PptxTablePalette,
};
use crate::pptx::text::xml::{body, child, flag};
use crate::pptx::text_types::PptxBoxInsets;
use crate::pptx::theme::{PptxThemeColors, resolve_drawing_color, split_block};
use crate::xlsx::links::SheetRel;

use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

use cell_text::parse_cell_paragraphs;
pub(crate) use cell_text::table_run_overrides;
use paint::direct_cell_paint;
use styles::apply_table_style;

pub(crate) fn read_table_styles(
    bytes: &[u8],
    entries: &[crate::xlsx::zip::ZipEntryMeta],
    budget: &mut crate::xlsx::zip::ZipReadBudget,
) -> HashMap<String, PptxTablePalette> {
    use crate::pptx::ancestors::read_text_opt;
    let Some(xml) = read_text_opt(bytes, entries, "ppt/tableStyles.xml", budget) else {
        return HashMap::new();
    };
    let rels = read_text_opt(bytes, entries, "ppt/_rels/tableStyles.xml.rels", budget)
        .map_or_else(HashMap::new, |xml| {
            crate::xlsx::links::parse_sheet_rels(&xml, "ppt")
        });
    styles::read_table_styles_xml(&xml, rels)
}

pub(crate) fn collect_table_media(tables: &[PptxTable], media: &mut Vec<String>) {
    for table in tables {
        if let Some(image) = &table.background_image {
            media.push(image.path.to_ascii_lowercase());
        }
        for cell in table.cells.iter().flatten() {
            if let Some(path) = &cell.fill_image_path {
                media.push(path.to_ascii_lowercase());
            }
            for p in &cell.paragraphs {
                if let Some(path) = &p.bullet_image_path {
                    media.push(path.to_ascii_lowercase());
                }
            }
        }
    }
}

fn cell_text_meta(cell: &mut PptxTableCell, xml: &str, properties: &str, theme: &PptxThemeColors) {
    let [left, right, top, bottom] = ["marL", "marR", "marT", "marB"].map(|key| {
        parse_emu_pt(properties, key)
            .filter(|n| n.is_finite())
            .map(|n| n.max(0.0))
    });
    if left.is_some() || right.is_some() || top.is_some() || bottom.is_some() {
        cell.insets = Some(PptxBoxInsets {
            left: left.unwrap_or(5.0),
            right: right.unwrap_or(5.0),
            top: top.unwrap_or(5.0),
            bottom: bottom.unwrap_or(5.0),
        });
    }
    if let Some(attrs) = find_tag_blocks(xml, "pPr")
        .first()
        .map(|p| split_block(p).0)
    {
        cell.align = match find_attr(attrs, "algn") {
            Some("ctr") => Some("center".into()),
            Some("r") => Some("right".into()),
            Some("l") => Some("left".into()),
            _ => None,
        };
    }
    if let Some(run) = find_tag_blocks(xml, "rPr").first() {
        let (attrs, inner) = split_block(run);
        cell.font_size = find_attr(attrs, "sz")
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|n| n.is_finite() && *n > 0.0)
            .map(|n| n / 100.0);
        cell.bold = flag(find_attr(attrs, "b"));
        cell.italic = flag(find_attr(attrs, "i"));
        cell.color = child(inner, "solidFill").and_then(|b| resolve_drawing_color(body(b), theme));
    }
}

#[allow(clippy::too_many_lines, clippy::similar_names)]
pub(crate) fn parse_graphic_frame_table(
    gf_body: &str,
    theme: &PptxThemeColors,
    table_styles: &HashMap<String, PptxTablePalette>,
    rels: &HashMap<String, SheetRel>,
) -> Option<(BoxPt, PptxTable)> {
    let tbl_blk = find_tag_blocks(gf_body, "tbl").into_iter().next()?;
    let xfrm = find_tag_blocks(gf_body, "xfrm").into_iter().next()?;
    let raw_box = read_box_from_xfrm(split_block(xfrm).1)?;
    let tbl_body = split_block(tbl_blk).1;

    let (tbl_pr_attrs, tbl_pr_body) = find_tag_blocks(tbl_body, "tblPr")
        .into_iter()
        .next()
        .map_or(("", ""), split_block);
    let bool_flag = |name: &str| {
        find_attr(tbl_pr_attrs, name).map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
    };
    let table_style_id = find_tag_blocks(tbl_pr_body, "tableStyleId")
        .into_iter()
        .next()
        .map(|b| split_block(b).1.trim().to_string())
        .filter(|s| !s.is_empty());
    let (table_style_accent, table_style_palette) =
        table_style_id.as_deref().map_or((None, None), |id| {
            let (accent, palette) = palette::preset_palette(id, theme);
            (accent, Some(palette))
        });

    let col_widths: Vec<f64> = find_tag_blocks(tbl_body, "tblGrid")
        .into_iter()
        .next()
        .map_or_else(Vec::new, |g| {
            find_tag_blocks(split_block(g).1, "gridCol")
                .into_iter()
                .filter_map(|c| parse_emu_pt(split_block(c).0, "w"))
                .collect()
        });

    let mut rows = Vec::new();
    let mut cells = Vec::new();
    let mut row_heights = Vec::new();
    for tr_blk in find_tag_blocks(tbl_body, "tr") {
        let (tr_attrs, tr_body) = split_block(tr_blk);
        if let Some(h) = parse_emu_pt(tr_attrs, "h") {
            row_heights.push(h);
        }
        let mut row_texts = Vec::new();
        let mut row_cells = Vec::new();
        for tc_blk in find_tag_blocks(tr_body, "tc") {
            let (tc_attrs, tc_body) = split_block(tc_blk);
            let col_span = find_attr(tc_attrs, "gridSpan")
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|n| *n > 1);
            let row_span = find_attr(tc_attrs, "rowSpan")
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|n| *n > 1);
            let h_merge = find_attr(tc_attrs, "hMerge")
                .is_some_and(|v| v == "1" || v == "true")
                .then_some(true);
            let v_merge = find_attr(tc_attrs, "vMerge")
                .is_some_and(|v| v == "1" || v == "true")
                .then_some(true);
            let (tc_pr_attrs, tc_pr_body) = find_tag_blocks(tc_body, "tcPr")
                .into_iter()
                .next()
                .map_or(("", ""), split_block);
            let anchor = find_attr(tc_pr_attrs, "anchor")
                .filter(|v| matches!(*v, "t" | "ctr" | "b"))
                .map(str::to_string);
            let vert = find_attr(tc_pr_attrs, "vert")
                .filter(|v| *v != "horz")
                .map(str::to_string);
            let (text, paragraphs, run_overrides) = parse_cell_paragraphs(tc_body, theme, rels);
            row_texts.push(text.clone());
            let mut cell = PptxTableCell {
                text,
                paragraphs,
                run_overrides,
                col_span,
                row_span,
                h_merge,
                v_merge,
                anchor,
                vert,
                ..PptxTableCell::default()
            };
            direct_cell_paint(&mut cell, tc_pr_body, theme, rels);
            cell_text_meta(&mut cell, tc_body, tc_pr_attrs, theme);
            row_cells.push(cell);
        }
        rows.push(row_texts);
        cells.push(row_cells);
    }

    let mut table = PptxTable {
        x: raw_box.x,
        y: raw_box.y,
        width: raw_box.w,
        height: raw_box.h,
        rows,
        cells,
        col_widths: (!col_widths.is_empty()).then_some(col_widths),
        row_heights: (!row_heights.is_empty()).then_some(row_heights),
        rtl: bool_flag("rtl").filter(|b| *b),
        first_row: bool_flag("firstRow").filter(|b| *b),
        last_row: bool_flag("lastRow").filter(|b| *b),
        first_col: bool_flag("firstCol").filter(|b| *b),
        last_col: bool_flag("lastCol").filter(|b| *b),
        band_row: bool_flag("bandRow").filter(|b| *b),
        band_col: bool_flag("bandCol").filter(|b| *b),
        table_style_id,
        table_style_palette,
        table_style_accent,
        ..PptxTable::default()
    };
    apply_table_style(&mut table, tbl_pr_body, theme, table_styles, rels);
    Some((raw_box, table))
}
