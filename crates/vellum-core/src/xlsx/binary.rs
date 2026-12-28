//! Compact binary (`VXW1`) serializer for `XlsxWorkbookModel` (#3872, #3873).
//! Deduplicates cell styles into a style table and packs cell records as 48-byte binary structs
//! + a single UTF-8 string pool (indexed by UTF-16 offsets) to keep WASM->JS transfer < 20%.

use std::collections::{BTreeMap, HashMap};

use crate::xlsx::binary_meta::{
    BinErrMeta, BinMediaEntry, BinOkMeta, build_sheet_meta, cell_style_value,
};
use crate::xlsx::parse_xlsx_workbook;
use crate::xlsx::types::{XlsxCell, XlsxParseOptions, XlsxTextRun};

const MAGIC: [u8; 4] = *b"VXW1";
const RECORD_BYTES: usize = 48;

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
        .map(|s| s.cells.len() + s.hidden_cells.as_ref().map_or(0, BTreeMap::len))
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
        title: &wb.title,
        hidden_summary: &wb.hidden_summary,
        shared_strings: &wb.shared_strings,
        warnings: &wb.warnings,
        media_entries: (!media_entries.is_empty()).then_some(media_entries),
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
