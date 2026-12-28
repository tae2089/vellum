//! Metadata & style-projection helpers for `VXW1` binary serialization (#3872, #3873).

use std::collections::BTreeMap;

use serde::Serialize;

use crate::xlsx::cell_map::XlsxCellMap;
use crate::xlsx::types::{
    XlsxBandStyle, XlsxCell, XlsxColHiddenRange, XlsxColStyleRange, XlsxColWidthRange,
    XlsxHiddenSummary, XlsxSheetModel, XlsxTextRun,
};
use crate::xlsx::types_extra::{
    XlsxConditionalRule, XlsxDxfStyle, XlsxFrozenPane, XlsxPrintArea, XlsxTableStyleCatalog,
};
use crate::xlsx_stream_types::XlsxStreamMerge;

fn insert_ser<T: Serialize>(
    map: &mut serde_json::Map<String, serde_json::Value>,
    key: &str,
    val: Option<&T>,
) {
    if let Some(v) = val
        && let Ok(j) = serde_json::to_value(v)
    {
        map.insert(key.to_string(), j);
    }
}

pub(crate) fn cell_style_value(c: &XlsxCell) -> Option<serde_json::Value> {
    let mut m = serde_json::Map::new();
    insert_ser(&mut m, "bold", c.bold.as_ref());
    insert_ser(&mut m, "italic", c.italic.as_ref());
    insert_ser(&mut m, "underline", c.underline.as_ref());
    insert_ser(&mut m, "strike", c.strike.as_ref());
    insert_ser(&mut m, "wrapText", c.wrap_text.as_ref());
    insert_ser(&mut m, "fill", c.fill.as_ref());
    insert_ser(&mut m, "gradientFill", c.gradient_fill.as_ref());
    insert_ser(&mut m, "patternFill", c.pattern_fill.as_ref());
    insert_ser(&mut m, "color", c.color.as_ref());
    insert_ser(&mut m, "fontSize", c.font_size.as_ref());
    insert_ser(&mut m, "fontName", c.font_name.as_deref().as_ref());
    insert_ser(&mut m, "align", c.align.as_ref());
    insert_ser(&mut m, "specialAlign", c.special_align.as_ref());
    insert_ser(&mut m, "vertAlign", c.vert_align.as_ref());
    insert_ser(&mut m, "vertSpread", c.vert_spread.as_ref());
    insert_ser(&mut m, "readingRtl", c.reading_rtl.as_ref());
    insert_ser(&mut m, "textRotation", c.text_rotation.as_ref());
    insert_ser(&mut m, "indent", c.indent.as_ref());
    insert_ser(&mut m, "shrinkToFit", c.shrink_to_fit.as_ref());
    insert_ser(&mut m, "fontVertAlign", c.font_vert_align.as_ref());
    insert_ser(&mut m, "borders", c.borders.as_ref());
    (!m.is_empty()).then_some(serde_json::Value::Object(m))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BinSheetMeta<'a> {
    pub name: &'a str,
    pub rows: u32,
    pub cols: u32,
    pub merges: &'a [XlsxStreamMerge],
    pub col_widths: &'a BTreeMap<String, u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col_width_ranges: &'a Option<Vec<XlsxColWidthRange>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_heights: &'a Option<BTreeMap<String, u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_rows: &'a Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_cols: &'a Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_col_ranges: &'a Option<Vec<XlsxColHiddenRange>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_styles: &'a Option<BTreeMap<String, XlsxBandStyle>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col_styles: &'a Option<BTreeMap<String, XlsxBandStyle>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col_style_ranges: &'a Option<Vec<XlsxColStyleRange>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grid_color: &'a Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_zeros: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_formulas: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_grid_lines: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_row_col_headers: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right_to_left: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_col_width: &'a Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_row_height: &'a Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table_styles: &'a Option<XlsxTableStyleCatalog>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conditional_rules: &'a Option<Vec<XlsxConditionalRule>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dxfs: &'a Option<Vec<XlsxDxfStyle>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date1904: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_row_breaks: &'a Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_col_breaks: &'a Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub print_area: &'a Option<XlsxPrintArea>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frozen_pane: &'a Option<XlsxFrozenPane>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_only_cells: &'a Option<Vec<XlsxCell>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chart_sheet: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background_picture: &'a Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_cell_images: &'a Option<BTreeMap<String, BTreeMap<String, String>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub controls: &'a Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated_cells: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub omitted_cell_count: &'a Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: &'a Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shapes: &'a Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub charts: &'a Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sparklines: &'a Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell_extras: Option<BTreeMap<String, serde_json::Value>>,
    pub print_settings: &'a BTreeMap<String, serde_json::Value>,
    pub visible_cell_count: usize,
    pub hidden_cell_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BinMediaEntry<'a> {
    pub path: &'a str,
    pub offset: usize,
    pub length: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BinOkMeta<'a> {
    pub ok: bool,
    pub title: &'a str,
    pub theme_slots: &'a [String],
    pub hidden_summary: &'a XlsxHiddenSummary,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shared_strings: &'a Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warnings: &'a Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_entries: Option<Vec<BinMediaEntry<'a>>>,
    pub styles: Vec<serde_json::Value>,
    pub runs_table: Vec<Vec<XlsxTextRun>>,
    pub sheets: Vec<BinSheetMeta<'a>>,
}

#[derive(Serialize)]
pub(crate) struct BinErrMeta<'a> {
    pub ok: bool,
    pub code: &'static str,
    pub message: &'a str,
}

fn collect_cell_extras(sh: &XlsxSheetModel) -> Option<BTreeMap<String, serde_json::Value>> {
    let mut extras = BTreeMap::new();
    for c in sh.cells.values() {
        if c.hyperlink.is_none()
            && c.hyperlink_location.is_none()
            && c.hyperlink_tooltip.is_none()
            && c.hyperlink_sheet_index.is_none()
            && c.hyperlink_cell.is_none()
            && c.comment.is_none()
        {
            continue;
        }
        let mut m = serde_json::Map::new();
        insert_ser(&mut m, "hyperlink", c.hyperlink.as_ref());
        insert_ser(&mut m, "hyperlinkLocation", c.hyperlink_location.as_ref());
        insert_ser(&mut m, "hyperlinkTooltip", c.hyperlink_tooltip.as_ref());
        insert_ser(
            &mut m,
            "hyperlinkSheetIndex",
            c.hyperlink_sheet_index.as_ref(),
        );
        insert_ser(&mut m, "hyperlinkCell", c.hyperlink_cell.as_ref());
        insert_ser(&mut m, "comment", c.comment.as_ref());
        extras.insert(format!("{}:{}", c.row, c.col), serde_json::Value::Object(m));
    }
    (!extras.is_empty()).then_some(extras)
}

pub(crate) fn build_sheet_meta(sh: &XlsxSheetModel) -> BinSheetMeta<'_> {
    BinSheetMeta {
        name: &sh.name,
        rows: sh.rows,
        cols: sh.cols,
        merges: &sh.merges,
        col_widths: &sh.col_widths,
        col_width_ranges: &sh.col_width_ranges,
        row_heights: &sh.row_heights,
        hidden_rows: &sh.hidden_rows,
        hidden_cols: &sh.hidden_cols,
        hidden_col_ranges: &sh.hidden_col_ranges,
        row_styles: &sh.row_styles,
        col_styles: &sh.col_styles,
        col_style_ranges: &sh.col_style_ranges,
        grid_color: &sh.grid_color,
        show_zeros: &sh.show_zeros,
        show_formulas: &sh.show_formulas,
        show_grid_lines: &sh.show_grid_lines,
        show_row_col_headers: &sh.show_row_col_headers,
        right_to_left: &sh.right_to_left,
        default_col_width: &sh.default_col_width,
        default_row_height: &sh.default_row_height,
        table_styles: &sh.table_styles,
        conditional_rules: &sh.conditional_rules,
        dxfs: &sh.dxfs,
        date1904: &sh.date1904,
        manual_row_breaks: &sh.manual_row_breaks,
        manual_col_breaks: &sh.manual_col_breaks,
        print_area: &sh.print_area,
        frozen_pane: &sh.frozen_pane,
        link_only_cells: &sh.link_only_cells,
        chart_sheet: &sh.chart_sheet,
        background_picture: &sh.background_picture,
        in_cell_images: &sh.in_cell_images,
        controls: &sh.controls,
        truncated_cells: &sh.truncated_cells,
        omitted_cell_count: &sh.omitted_cell_count,
        images: &sh.images,
        shapes: &sh.shapes,
        charts: &sh.charts,
        sparklines: &sh.sparklines,
        cell_extras: collect_cell_extras(sh),
        print_settings: &sh.print_settings,
        visible_cell_count: sh.cells.len(),
        hidden_cell_count: sh.hidden_cells.as_ref().map_or(0, XlsxCellMap::len),
    }
}
