//! Compact binary (`VXW1`) serializer for `XlsxWorkbookModel` (#3872, #3873).
//! Deduplicates cell styles into a style table and packs cell records as 48-byte binary structs
//! + a single UTF-8 string pool (indexed by UTF-16 offsets) to keep WASM->JS transfer < 20%.

use std::collections::HashMap;

use crate::xlsx::binary_meta::{
    BinErrMeta, BinMediaEntry, BinOkMeta, build_sheet_meta, cell_style_value,
};
use crate::xlsx::cell_map::XlsxCellMap;
use crate::xlsx::parse_xlsx_workbook;
use crate::xlsx::types::{
    XlsxCell, XlsxCellBorders, XlsxParseOptions, XlsxPatternFill, XlsxTextRun, XlsxUnderline,
    XlsxWorkbookModel,
};

const MAGIC: [u8; 4] = *b"VXW1";
const RECORD_BYTES: usize = 48;

struct StrPool {
    buf: String,
    utf16_len: u32,
}

impl StrPool {
    fn with_capacity(cap: usize) -> Self {
        Self {
            buf: String::with_capacity(cap),
            utf16_len: 0,
        }
    }

    fn push(&mut self, s: &str) -> (u32, u32) {
        if s.is_empty() {
            return (0, 0);
        }
        let off = self.utf16_len;
        let count = if s.is_ascii() {
            s.len()
        } else {
            s.encode_utf16().count()
        };
        let len = u32::try_from(count).unwrap_or(0);
        self.buf.push_str(s);
        self.utf16_len = self.utf16_len.saturating_add(len);
        (off, len)
    }
}

#[derive(PartialEq, Eq, Hash)]
struct CellStyleKey<'a> {
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<&'a XlsxUnderline>,
    strike: Option<bool>,
    wrap_text: Option<bool>,
    fill: Option<&'a str>,
    pattern_fill: Option<&'a XlsxPatternFill>,
    color: Option<&'a str>,
    font_size_bits: Option<u64>,
    font_name: Option<&'a str>,
    align: Option<&'a str>,
    special_align: Option<&'a str>,
    vert_align: Option<&'a str>,
    vert_spread: Option<&'a str>,
    reading_rtl: Option<bool>,
    text_rotation: Option<i32>,
    indent: Option<i32>,
    shrink_to_fit: Option<bool>,
    font_vert_align: Option<&'a str>,
    borders: Option<&'a XlsxCellBorders>,
}

impl<'a> CellStyleKey<'a> {
    fn from_cell(c: &'a XlsxCell) -> Option<Self> {
        if c.gradient_fill.is_some() {
            return None;
        }
        Some(Self {
            bold: c.bold,
            italic: c.italic,
            underline: c.underline.as_ref(),
            strike: c.strike,
            wrap_text: c.wrap_text,
            fill: c.fill.as_deref(),
            pattern_fill: c.pattern_fill.as_ref(),
            color: c.color.as_deref(),
            font_size_bits: c.font_size.map(f64::to_bits),
            font_name: c.font_name.as_deref(),
            align: c.align.as_deref(),
            special_align: c.special_align.as_deref(),
            vert_align: c.vert_align.as_deref(),
            vert_spread: c.vert_spread.as_deref(),
            reading_rtl: c.reading_rtl,
            text_rotation: c.text_rotation,
            indent: c.indent,
            shrink_to_fit: c.shrink_to_fit,
            font_vert_align: c.font_vert_align.as_deref(),
            borders: c.borders.as_ref(),
        })
    }
}

struct StyleTable<'a> {
    fast: HashMap<CellStyleKey<'a>, i32>,
    slow: HashMap<String, i32>,
    styles: Vec<serde_json::Value>,
}

impl<'a> StyleTable<'a> {
    fn new() -> Self {
        Self {
            fast: HashMap::new(),
            slow: HashMap::new(),
            styles: Vec::new(),
        }
    }

    fn intern(&mut self, cell: &'a XlsxCell) -> i32 {
        if let Some(key) = CellStyleKey::from_cell(cell) {
            if let Some(&idx) = self.fast.get(&key) {
                return idx;
            }
            let idx = match cell_style_value(cell) {
                None => -1,
                Some(val) => {
                    let i = i32::try_from(self.styles.len()).unwrap_or(-1);
                    self.styles.push(val);
                    i
                }
            };
            self.fast.insert(key, idx);
            return idx;
        }
        match cell_style_value(cell) {
            None => -1,
            Some(val) => {
                let key = val.to_string();
                if let Some(&idx) = self.slow.get(&key) {
                    idx
                } else {
                    let idx = i32::try_from(self.styles.len()).unwrap_or(-1);
                    self.styles.push(val);
                    self.slow.insert(key, idx);
                    idx
                }
            }
        }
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

fn push_cell_record<'a>(
    records: &mut Vec<u8>,
    cell: &'a XlsxCell,
    pool: &mut StrPool,
    style_table: &mut StyleTable<'a>,
    runs_table: &mut Vec<Vec<XlsxTextRun>>,
) {
    let style_idx = style_table.intern(cell);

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
    let (val_off, val_len) = match &cell.fill_text {
        // The fill character follows the value, and its place takes the upper half of the flags.
        Some(fill) if let Ok(at) = u16::try_from(fill.at) => {
            flags |= 1 << 12 | u32::from(at) << 16;
            let (off, len) = pool.push(&format!("{}{}", cell.value, fill.ch));
            let ch_len = u32::try_from(fill.ch.encode_utf16().count()).unwrap_or(0);
            (off, len.saturating_sub(ch_len))
        }
        _ => pool.push(&cell.value),
    };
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

    let mut rec = [0u8; RECORD_BYTES];
    rec[0..4].copy_from_slice(&cell.row.to_le_bytes());
    rec[4..8].copy_from_slice(&cell.col.to_le_bytes());
    rec[8..12].copy_from_slice(&flags.to_le_bytes());
    rec[12..16].copy_from_slice(&style_idx.to_le_bytes());
    rec[16..20].copy_from_slice(&ss_idx.to_le_bytes());
    rec[20..24].copy_from_slice(&val_off.to_le_bytes());
    rec[24..28].copy_from_slice(&val_len.to_le_bytes());
    rec[28..32].copy_from_slice(&f_off.to_le_bytes());
    rec[32..36].copy_from_slice(&f_len.to_le_bytes());
    rec[36..40].copy_from_slice(&runs_idx.to_le_bytes());
    rec[40..48].copy_from_slice(&raw_num.to_le_bytes());
    records.extend_from_slice(&rec);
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
        .map(|s| s.cells.len() + s.hidden_cells.as_ref().map_or(0, XlsxCellMap::len))
        .sum();
    let mut records = Vec::with_capacity(total_cells * RECORD_BYTES);
    let mut pool = StrPool::with_capacity(total_cells.saturating_mul(12));
    let mut style_table = StyleTable::new();
    let mut runs_table: Vec<Vec<XlsxTextRun>> = Vec::new();
    let mut sheet_metas = Vec::with_capacity(wb.sheets.len());

    for sh in &wb.sheets {
        sheet_metas.push(build_sheet_meta(sh));
        for cell in sh.cells.values() {
            push_cell_record(
                &mut records,
                cell,
                &mut pool,
                &mut style_table,
                &mut runs_table,
            );
        }
        if let Some(hidden) = &sh.hidden_cells {
            for cell in hidden.values() {
                push_cell_record(
                    &mut records,
                    cell,
                    &mut pool,
                    &mut style_table,
                    &mut runs_table,
                );
            }
        }
    }

    let mut media_entries = Vec::with_capacity(wb.media.len());
    let mut media_blob_len = 0usize;
    for (path, data) in &wb.media {
        media_entries.push(BinMediaEntry {
            path: path.as_str(),
            offset: media_blob_len,
            length: data.len(),
        });
        media_blob_len = media_blob_len.saturating_add(data.len());
    }

    let meta_bytes = match serde_json::to_vec(&BinOkMeta {
        ok: true,
        theme_slots: &wb.theme_slots,
        title: &wb.title,
        hidden_summary: &wb.hidden_summary,
        shared_strings: &wb.shared_strings,
        warnings: &wb.warnings,
        media_entries: (!media_entries.is_empty()).then_some(media_entries),
        styles: style_table.styles,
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

    let mut out = Vec::with_capacity(unaligned + pad + records.len() + media_blob_len);
    out.extend_from_slice(&MAGIC);
    out.extend_from_slice(&meta_len.to_le_bytes());
    out.extend_from_slice(&str_len.to_le_bytes());
    out.extend_from_slice(&meta_bytes);
    out.extend_from_slice(str_bytes);
    out.resize(unaligned + pad, 0);
    out.extend_from_slice(&records);
    for data in wb.media.values() {
        out.extend_from_slice(data);
    }
    out
}

#[derive(serde::Serialize)]
struct XlsxOkEnvelope<'a> {
    ok: bool,
    workbook: &'a XlsxWorkbookModel,
}

#[derive(serde::Serialize)]
struct XlsxErrEnvelope<'a> {
    ok: bool,
    code: &'static str,
    message: &'a str,
}

/// Parses raw `.xlsx` bytes directly into a JSON envelope string without intermediate `Value` DOM.
#[must_use]
pub fn parse_xlsx_workbook_json(
    bytes: &[u8],
    file_name: &str,
    options: &XlsxParseOptions,
) -> String {
    match parse_xlsx_workbook(bytes, file_name, options) {
        Ok(wb) => serde_json::to_string(&XlsxOkEnvelope {
            ok: true,
            workbook: &wb,
        })
        .unwrap_or_else(|e| {
            serde_json::to_string(&XlsxErrEnvelope {
                ok: false,
                code: "DOCUMENT_OPEN_FAILED",
                message: &e.to_string(),
            })
            .unwrap_or_default()
        }),
        Err(err) => serde_json::to_string(&XlsxErrEnvelope {
            ok: false,
            code: err.code,
            message: &err.message,
        })
        .unwrap_or_default(),
    }
}
