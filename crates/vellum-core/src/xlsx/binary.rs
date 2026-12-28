//! Compact binary (`VXW1`) serializer for `XlsxWorkbookModel` (#3872).
//! Deduplicates cell styles into a style table and packs cell records as 48-byte binary structs
//! + a single UTF-8 string pool (indexed by UTF-16 offsets) to keep WASM->JS transfer < 20%.

use std::collections::HashMap;

use serde::Serialize;

use crate::xlsx::parse_xlsx_workbook;
use crate::xlsx::types::{
    XlsxBandStyle, XlsxCell, XlsxColHiddenRange, XlsxColStyleRange, XlsxColWidthRange,
    XlsxHiddenSummary, XlsxParseOptions, XlsxSheetModel, XlsxTableStyleCatalogStub, XlsxTextRun,
};
use crate::xlsx_stream_types::XlsxStreamMerge;

const MAGIC: [u8; 4] = *b"VXW1";
const RECORD_BYTES: usize = 48;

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

fn cell_style_value(c: &XlsxCell) -> Option<serde_json::Value> {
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
    insert_ser(&mut m, "fontName", c.font_name.as_ref());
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
struct BinSheetMeta<'a> {
    name: &'a str,
    rows: u32,
    cols: u32,
    merges: &'a [XlsxStreamMerge],
    col_widths: &'a std::collections::BTreeMap<String, u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    col_width_ranges: &'a Option<Vec<XlsxColWidthRange>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    row_heights: &'a Option<std::collections::BTreeMap<String, u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hidden_rows: &'a Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hidden_cols: &'a Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hidden_col_ranges: &'a Option<Vec<XlsxColHiddenRange>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    row_styles: &'a Option<std::collections::BTreeMap<String, XlsxBandStyle>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    col_styles: &'a Option<std::collections::BTreeMap<String, XlsxBandStyle>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    col_style_ranges: &'a Option<Vec<XlsxColStyleRange>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    grid_color: &'a Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    show_zeros: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    show_formulas: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    show_grid_lines: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    show_row_col_headers: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    right_to_left: &'a Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_col_width: &'a Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_row_height: &'a Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    table_styles: &'a Option<XlsxTableStyleCatalogStub>,
    print_settings: &'a std::collections::BTreeMap<String, serde_json::Value>,
    visible_cell_count: usize,
    hidden_cell_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BinOkMeta<'a> {
    ok: bool,
    title: &'a str,
    hidden_summary: &'a XlsxHiddenSummary,
    #[serde(skip_serializing_if = "Option::is_none")]
    shared_strings: &'a Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warnings: &'a Option<Vec<String>>,
    styles: Vec<serde_json::Value>,
    runs_table: Vec<Vec<XlsxTextRun>>,
    sheets: Vec<BinSheetMeta<'a>>,
}

#[derive(Serialize)]
struct BinErrMeta<'a> {
    ok: bool,
    code: &'static str,
    message: &'a str,
}

struct StrPool {
    buf: String,
    utf16_len: u32,
}

impl StrPool {
    fn new() -> Self {
        Self {
            buf: String::new(),
            utf16_len: 0,
        }
    }

    fn push(&mut self, s: &str) -> (u32, u32) {
        if s.is_empty() {
            return (0, 0);
        }
        let off = self.utf16_len;
        let len = u32::try_from(s.encode_utf16().count()).unwrap_or(0);
        self.buf.push_str(s);
        self.utf16_len = self.utf16_len.saturating_add(len);
        (off, len)
    }
}

fn raw_type_code(raw: &str) -> u32 {
    match raw {
        "s" => 1,
        "b" => 2,
        "str" => 3,
        "inlineStr" => 4,
        "d" => 5,
        "e" => 6,
        _ => 0,
    }
}

fn push_cell_record(
    records: &mut Vec<u8>,
    cell: &XlsxCell,
    pool: &mut StrPool,
    style_map: &mut HashMap<String, i32>,
    styles: &mut Vec<serde_json::Value>,
    runs_table: &mut Vec<Vec<XlsxTextRun>>,
) {
    let style_idx = match cell_style_value(cell) {
        None => -1i32,
        Some(val) => {
            let key = val.to_string();
            if let Some(&idx) = style_map.get(&key) {
                idx
            } else {
                let idx = i32::try_from(styles.len()).unwrap_or(-1);
                styles.push(val);
                style_map.insert(key, idx);
                idx
            }
        }
    };

    let mut flags = raw_type_code(&cell.raw_type);
    if cell.has_cached_value == Some(true) {
        flags |= 1 << 3;
    }
    if cell.general_format == Some(true) {
        flags |= 1 << 4;
    }
    if cell.no_row_fit == Some(true) {
        flags |= 1 << 5;
    }
    if cell.checkbox == Some(true) {
        flags |= 1 << 6;
    }
    let raw_num = if let Some(n) = cell.raw_numeric_value {
        flags |= 1 << 7;
        n
    } else {
        0.0
    };
    let ss_idx = if let Some(i) = cell.shared_string_index {
        flags |= 1 << 8;
        i32::try_from(i).unwrap_or(-1)
    } else {
        -1
    };
    let (val_off, val_len) = pool.push(&cell.value);
    let (f_off, f_len) = if let Some(f) = cell.formula.as_deref() {
        flags |= 1 << 9;
        pool.push(f)
    } else {
        (0, 0)
    };
    let runs_idx = if let Some(runs) = &cell.runs {
        flags |= 1 << 11;
        let idx = i32::try_from(runs_table.len()).unwrap_or(-1);
        runs_table.push(runs.clone());
        idx
    } else {
        -1
    };

    records.extend_from_slice(&cell.row.to_le_bytes());
    records.extend_from_slice(&cell.col.to_le_bytes());
    records.extend_from_slice(&flags.to_le_bytes());
    records.extend_from_slice(&style_idx.to_le_bytes());
    records.extend_from_slice(&ss_idx.to_le_bytes());
    records.extend_from_slice(&val_off.to_le_bytes());
    records.extend_from_slice(&val_len.to_le_bytes());
    records.extend_from_slice(&f_off.to_le_bytes());
    records.extend_from_slice(&f_len.to_le_bytes());
    records.extend_from_slice(&runs_idx.to_le_bytes());
    records.extend_from_slice(&raw_num.to_le_bytes());
}

fn encode_err_frame(code: &'static str, message: &str) -> Vec<u8> {
    let meta = serde_json::to_vec(&BinErrMeta {
        ok: false,
        code,
        message,
    })
    .unwrap_or_default();
    let meta_len = u32::try_from(meta.len()).unwrap_or(0);
    let mut out = Vec::with_capacity(12 + meta.len());
    out.extend_from_slice(&MAGIC);
    out.extend_from_slice(&meta_len.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&meta);
    out
}

fn build_sheet_meta(sh: &XlsxSheetModel) -> BinSheetMeta<'_> {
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
        print_settings: &sh.print_settings,
        visible_cell_count: sh.cells.len(),
        hidden_cell_count: sh
            .hidden_cells
            .as_ref()
            .map_or(0, std::collections::BTreeMap::len),
    }
}

/// Parses an `.xlsx` archive into a compact `VXW1` binary frame for low-overhead WASM->JS transfer.
#[must_use]
pub fn parse_xlsx_workbook_binary(
    bytes: &[u8],
    file_name: &str,
    options: &XlsxParseOptions,
) -> Vec<u8> {
    let wb = match parse_xlsx_workbook(bytes, file_name, options) {
        Ok(wb) => wb,
        Err(err) => return encode_err_frame(err.code, &err.message),
    };

    let total_cells: usize = wb
        .sheets
        .iter()
        .map(|s| {
            s.cells.len()
                + s.hidden_cells
                    .as_ref()
                    .map_or(0, std::collections::BTreeMap::len)
        })
        .sum();
    let mut records = Vec::with_capacity(total_cells * RECORD_BYTES);
    let mut pool = StrPool::new();
    let mut style_map: HashMap<String, i32> = HashMap::new();
    let mut styles: Vec<serde_json::Value> = Vec::new();
    let mut runs_table: Vec<Vec<XlsxTextRun>> = Vec::new();
    let mut sheet_metas = Vec::with_capacity(wb.sheets.len());

    for sh in &wb.sheets {
        sheet_metas.push(build_sheet_meta(sh));
        for cell in sh.cells.values() {
            push_cell_record(
                &mut records,
                cell,
                &mut pool,
                &mut style_map,
                &mut styles,
                &mut runs_table,
            );
        }
        if let Some(hidden) = &sh.hidden_cells {
            for cell in hidden.values() {
                push_cell_record(
                    &mut records,
                    cell,
                    &mut pool,
                    &mut style_map,
                    &mut styles,
                    &mut runs_table,
                );
            }
        }
    }

    let meta_bytes = match serde_json::to_vec(&BinOkMeta {
        ok: true,
        title: &wb.title,
        hidden_summary: &wb.hidden_summary,
        shared_strings: &wb.shared_strings,
        warnings: &wb.warnings,
        styles,
        runs_table,
        sheets: sheet_metas,
    }) {
        Ok(b) => b,
        Err(e) => return encode_err_frame("DOCUMENT_OPEN_FAILED", &e.to_string()),
    };

    let str_bytes = pool.buf.as_bytes();
    let meta_len = u32::try_from(meta_bytes.len()).unwrap_or(0);
    let str_len = u32::try_from(str_bytes.len()).unwrap_or(0);
    let unaligned = 12 + meta_bytes.len() + str_bytes.len();
    let pad = (8 - (unaligned % 8)) % 8;

    let mut out = Vec::with_capacity(unaligned + pad + records.len());
    out.extend_from_slice(&MAGIC);
    out.extend_from_slice(&meta_len.to_le_bytes());
    out.extend_from_slice(&str_len.to_le_bytes());
    out.extend_from_slice(&meta_bytes);
    out.extend_from_slice(str_bytes);
    out.resize(unaligned + pad, 0);
    out.extend_from_slice(&records);
    out
}
