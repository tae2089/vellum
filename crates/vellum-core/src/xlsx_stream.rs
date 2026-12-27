//! Streaming byte-slice XLSX XML parser (`sharedStrings.xml` and `sheet*.xml`).

pub use crate::xlsx_merge_caps::{
    XLSX_MAX_MERGE_SPAN_CELLS, XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET,
};
use crate::xlsx_merge_caps::{filter_and_cap_merges, parse_merge_ref};
pub use crate::xlsx_stream_types::{XlsxStreamCell, XlsxStreamMerge, XlsxStreamSheet};
use crate::xml_stream::{
    XmlStreamError, XmlStreamTokenizer, XmlToken, decode_entities_bounded, find_attr, local_name,
};

pub const XLSX_MAX_ROWS: u32 = 1_048_576;
pub const XLSX_MAX_COLS: u32 = 16_384;
pub const XLSX_MAX_TOTAL_CELLS: usize = 200_000;
pub const XLSX_MAX_MERGES_PER_SHEET: usize = 20_000;
pub const XLSX_MAX_SHARED_STRINGS: usize = 500_000;

#[must_use]
pub fn col_index_to_letters(col: u32) -> String {
    let mut num = col + 1;
    let mut bytes = Vec::with_capacity(4);
    while num > 0 {
        let rem = (num - 1) % 26;
        bytes.push(b'A' + rem as u8);
        num = (num - 1) / 26;
    }
    bytes.reverse();
    String::from_utf8(bytes).unwrap_or_else(|_| "A".to_string())
}

#[must_use]
pub fn parse_cell_ref(cell_ref: &str) -> (u32, u32) {
    let trimmed = cell_ref.trim();
    let mut col: u32 = 0;
    let mut row: u32 = 0;
    let mut in_digits = false;
    for b in trimmed.bytes() {
        if !in_digits && b.is_ascii_alphabetic() {
            let v = u32::from(b.to_ascii_uppercase() - b'A' + 1);
            col = col.saturating_mul(26).saturating_add(v);
        } else if b.is_ascii_digit() {
            in_digits = true;
            row = row.saturating_mul(10).saturating_add(u32::from(b - b'0'));
        } else {
            break;
        }
    }
    (row.saturating_sub(1), col.saturating_sub(1))
}

/// Streams `xl/sharedStrings.xml`, skipping phonetic runs (`<rPh>`) and capping total strings.
pub fn parse_xlsx_shared_strings_xml(xml: &str) -> Result<Vec<String>, XmlStreamError> {
    let mut tok = XmlStreamTokenizer::new(xml)?;
    let mut strings = Vec::new();
    let mut in_si = false;
    let mut in_t = false;
    let mut rph_depth = 0usize;
    let mut current = String::new();
    let mut entity_budget = 0usize;

    while let Some(token) = tok.next_token()? {
        match token {
            XmlToken::StartElement {
                name, self_closing, ..
            } => match local_name(name) {
                "si" if strings.len() < XLSX_MAX_SHARED_STRINGS => {
                    if self_closing {
                        strings.push(String::new());
                    } else {
                        in_si = true;
                        current.clear();
                    }
                }
                "rPh" if in_si && !self_closing => rph_depth += 1,
                "t" if in_si && rph_depth == 0 && !self_closing => in_t = true,
                _ => {}
            },
            XmlToken::EndElement { name } => match local_name(name) {
                "si" if in_si => {
                    strings.push(std::mem::take(&mut current));
                    in_si = false;
                    in_t = false;
                    rph_depth = 0;
                }
                "rPh" if rph_depth > 0 => rph_depth -= 1,
                "t" => in_t = false,
                _ => {}
            },
            XmlToken::Text(t) if in_si && in_t && rph_depth == 0 => {
                current.push_str(&decode_entities_bounded(t, &mut entity_budget)?);
            }
            XmlToken::CData(t) if in_si && in_t && rph_depth == 0 => {
                current.push_str(t);
            }
            _ => {}
        }
    }
    Ok(strings)
}

#[derive(Default, PartialEq, Eq)]
enum CellSection {
    #[default]
    None,
    Value,
    Formula,
    InlineText,
}

#[derive(Default)]
struct CellBuilder {
    active: bool,
    row: u32,
    col: u32,
    cell_ref: String,
    raw_type: String,
    style_index: Option<u32>,
    val_buf: String,
    inline_buf: String,
    formula_buf: String,
    in_inline: bool,
    section: CellSection,
    rph_depth: usize,
}

impl CellBuilder {
    fn reset_for(&mut self, attrs_raw: &str, fallback_row: u32, fallback_col: u32) {
        self.active = true;
        if let Some(ref_attr) = find_attr(attrs_raw, "r") {
            let (r, c) = parse_cell_ref(ref_attr);
            self.row = r;
            self.col = c;
            self.cell_ref = ref_attr.to_string();
        } else {
            self.row = fallback_row;
            self.col = fallback_col;
            self.cell_ref = format!("{}{}", col_index_to_letters(fallback_col), fallback_row + 1);
        }
        let t_attr = find_attr(attrs_raw, "t").unwrap_or("n");
        self.raw_type = match t_attr {
            "s" | "b" | "str" | "inlineStr" => t_attr.to_string(),
            _ => "n".to_string(),
        };
        self.style_index = find_attr(attrs_raw, "s").and_then(|s| s.parse::<u32>().ok());
        self.val_buf.clear();
        self.inline_buf.clear();
        self.formula_buf.clear();
        self.in_inline = false;
        self.section = CellSection::None;
        self.rph_depth = 0;
    }

    fn push_text(&mut self, text: &str) {
        match self.section {
            CellSection::Value => self.val_buf.push_str(text),
            CellSection::Formula => self.formula_buf.push_str(text),
            CellSection::InlineText if self.in_inline && self.rph_depth == 0 => {
                self.inline_buf.push_str(text);
            }
            CellSection::None | CellSection::InlineText => {}
        }
    }

    fn finish(&mut self, shared_strings: &[String]) -> XlsxStreamCell {
        self.active = false;
        let value = if self.raw_type == "inlineStr" {
            std::mem::take(&mut self.inline_buf)
        } else if self.raw_type == "s" {
            let idx = self.val_buf.trim().parse::<usize>().ok();
            idx.and_then(|i| shared_strings.get(i))
                .cloned()
                .unwrap_or_default()
        } else if self.raw_type == "b" {
            if self.val_buf.trim() == "1" {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        } else {
            std::mem::take(&mut self.val_buf)
        };
        let formula_trimmed = self.formula_buf.trim();
        let formula = if formula_trimmed.is_empty() {
            None
        } else {
            Some(formula_trimmed.to_string())
        };
        XlsxStreamCell {
            row: self.row,
            col: self.col,
            cell_ref: std::mem::take(&mut self.cell_ref),
            value,
            raw_type: std::mem::take(&mut self.raw_type),
            style_index: self.style_index.take(),
            formula,
        }
    }
}

struct SheetCursor {
    cell_cap: usize,
    cells: Vec<XlsxStreamCell>,
    merges: Vec<XlsxStreamMerge>,
    hidden_rows: Vec<u32>,
    row_heights: Vec<(u32, u32)>,
    skip_row: bool,
    entity_budget: usize,
    current_row: u32,
    next_row: u32,
    next_col: u32,
    max_row: u32,
    max_col: u32,
    truncated_cells: bool,
    omitted_cell_count: usize,
    omitted_merge_count: usize,
    cell: CellBuilder,
}

impl SheetCursor {
    fn on_start(&mut self, name: &str, attrs_raw: &str, self_closing: bool) {
        match local_name(name) {
            "row" => {
                let parsed = find_attr(attrs_raw, "r")
                    .and_then(|s| s.parse::<u32>().ok())
                    .filter(|&r| r > 0);
                self.current_row = parsed.map_or(self.next_row, |r| r - 1);
                self.next_row = self.current_row.saturating_add(1);
                self.next_col = 0;
                let hidden = find_attr(attrs_raw, "hidden")
                    .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
                self.skip_row = hidden && !self_closing;
                if hidden {
                    self.hidden_rows.push(self.current_row);
                } else if let Some(ht) = find_attr(attrs_raw, "ht")
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|&v| v.is_finite() && v > 0.0)
                {
                    let px = (ht * 1.333).round().max(16.0);
                    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                    self.row_heights.push((self.current_row, px as u32));
                }
            }
            "c" if self.skip_row => {}
            "c" if !self_closing && self.current_row < XLSX_MAX_ROWS => {
                self.cell
                    .reset_for(attrs_raw, self.current_row, self.next_col);
                self.next_col = self.cell.col.saturating_add(1);
            }
            "c" if self_closing && self.current_row < XLSX_MAX_ROWS => {
                self.cell
                    .reset_for(attrs_raw, self.current_row, self.next_col);
                self.next_col = self.cell.col.saturating_add(1);
                if self.cell.style_index.is_some() {
                    let finished = self.cell.finish(&[]);
                    if finished.col < XLSX_MAX_COLS {
                        self.max_row = self.max_row.max(finished.row + 1);
                        self.max_col = self.max_col.max(finished.col + 1);
                        if self.cells.len() < self.cell_cap {
                            self.cells.push(finished);
                        } else {
                            self.truncated_cells = true;
                            self.omitted_cell_count += 1;
                        }
                    }
                } else {
                    self.cell.active = false;
                }
            }
            "v" if self.cell.active && !self_closing => self.cell.section = CellSection::Value,
            "f" if self.cell.active && !self_closing => self.cell.section = CellSection::Formula,
            "is" if self.cell.active && !self_closing => self.cell.in_inline = true,
            "rPh" if self.cell.in_inline && !self_closing => self.cell.rph_depth += 1,
            "t" if self.cell.in_inline && self.cell.rph_depth == 0 && !self_closing => {
                self.cell.section = CellSection::InlineText;
            }
            "mergeCell" => {
                if self.merges.len() >= XLSX_MAX_MERGES_PER_SHEET {
                    self.omitted_merge_count += 1;
                } else if let Some(m) = find_attr(attrs_raw, "ref")
                    .and_then(|r| parse_merge_ref(r, XLSX_MAX_ROWS, XLSX_MAX_COLS, parse_cell_ref))
                {
                    self.merges.push(m);
                }
            }
            _ => {}
        }
    }

    fn on_end(&mut self, name: &str, shared_strings: &[String]) {
        match local_name(name) {
            "c" if self.cell.active => {
                let finished = self.cell.finish(shared_strings);
                if finished.row < XLSX_MAX_ROWS && finished.col < XLSX_MAX_COLS {
                    self.max_row = self.max_row.max(finished.row + 1);
                    self.max_col = self.max_col.max(finished.col + 1);
                    if self.cells.len() < self.cell_cap {
                        self.cells.push(finished);
                    } else {
                        self.truncated_cells = true;
                        self.omitted_cell_count += 1;
                    }
                }
            }
            "v" | "f" | "t" => self.cell.section = CellSection::None,
            "is" => {
                self.cell.in_inline = false;
                self.cell.section = CellSection::None;
                self.cell.rph_depth = 0;
            }
            "rPh" if self.cell.rph_depth > 0 => self.cell.rph_depth -= 1,
            "row" => self.skip_row = false,
            _ => {}
        }
    }
}

/// Streams an XLSX worksheet XML (`xl/worksheets/sheet*.xml`) with cell/merge budget guards.
pub fn parse_xlsx_sheet_xml(
    xml: &str,
    shared_strings: &[String],
    max_cells: usize,
) -> Result<XlsxStreamSheet, XmlStreamError> {
    let cell_cap = if max_cells == 0 {
        XLSX_MAX_TOTAL_CELLS
    } else {
        max_cells.min(XLSX_MAX_TOTAL_CELLS)
    };
    let mut tok = XmlStreamTokenizer::new(xml)?;
    let mut cur = SheetCursor {
        cell_cap,
        cells: Vec::new(),
        merges: Vec::new(),
        hidden_rows: Vec::new(),
        row_heights: Vec::new(),
        skip_row: false,
        entity_budget: 0,
        current_row: 0,
        next_row: 0,
        next_col: 0,
        max_row: 0,
        max_col: 0,
        truncated_cells: false,
        omitted_cell_count: 0,
        omitted_merge_count: 0,
        cell: CellBuilder::default(),
    };
    while let Some(token) = tok.next_token()? {
        match token {
            XmlToken::StartElement {
                name,
                attrs_raw,
                self_closing,
            } => cur.on_start(name, attrs_raw, self_closing),
            XmlToken::EndElement { name } => cur.on_end(name, shared_strings),
            XmlToken::Text(t) if cur.cell.active && cur.cell.section != CellSection::None => {
                let decoded = decode_entities_bounded(t, &mut cur.entity_budget)?;
                cur.cell.push_text(&decoded);
            }
            XmlToken::CData(t) if cur.cell.active => cur.cell.push_text(t),
            XmlToken::Text(_) | XmlToken::CData(_) => {}
        }
    }
    let filtered = filter_and_cap_merges(
        cur.merges,
        XLSX_MAX_MERGES_PER_SHEET,
        XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET,
        XLSX_MAX_MERGE_SPAN_CELLS,
    );
    let rows = filtered
        .merges
        .iter()
        .fold(cur.max_row, |acc, m| acc.max(m.end_row + 1));
    let cols = filtered
        .merges
        .iter()
        .fold(cur.max_col, |acc, m| acc.max(m.end_col + 1));
    Ok(XlsxStreamSheet {
        rows,
        cols,
        cells: cur.cells,
        merges: filtered.merges,
        hidden_rows: cur.hidden_rows,
        row_heights: cur.row_heights,
        truncated_cells: cur.truncated_cells,
        omitted_cell_count: cur.omitted_cell_count,
        omitted_merge_count: cur.omitted_merge_count + filtered.omitted_merge_count,
        overlapping_merge_count: filtered.overlapping_merge_count,
        total_merged_cells: filtered.total_merged_cells,
    })
}
