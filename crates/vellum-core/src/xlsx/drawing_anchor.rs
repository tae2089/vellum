//! Drawing anchor geometry (`twoCellAnchor`, `oneCellAnchor`, `absoluteAnchor`) and bounds (#3874).

use serde_json::{Map, Value};

use crate::xlsx::types::XlsxSheetModel;
use crate::xlsx_stream::{XLSX_MAX_COLS, XLSX_MAX_ROWS};
use crate::xml_stream::{XmlStreamTokenizer, XmlToken, find_attr, local_name};

const EMU_PER_PX: f64 = 9525.0;
pub(crate) const DEFAULT_COL_PX: f64 = 104.0;
pub(crate) const DEFAULT_ROW_PX: f64 = 26.0;
const XLSX_MAX_ANCHOR_EMPTY_PAGES: u32 = 10;

#[derive(Debug, Clone, Default)]
pub struct AnchorGeom {
    pub from_col: i64,
    pub from_row: i64,
    pub to_col: i64,
    pub to_row: i64,
    pub from_col_off_px: Option<i64>,
    pub from_row_off_px: Option<i64>,
    pub to_col_off_px: Option<i64>,
    pub to_row_off_px: Option<i64>,
    pub width_px: Option<i64>,
    pub height_px: Option<i64>,
    pub abs_x: Option<i64>,
    pub abs_y: Option<i64>,
    pub out_of_bounds: bool,
}

impl AnchorGeom {
    #[must_use]
    pub fn within_excel_bounds(&self) -> bool {
        let mc = i64::from(XLSX_MAX_COLS);
        let mr = i64::from(XLSX_MAX_ROWS);
        !self.out_of_bounds
            && self.from_col >= 0
            && self.from_col < mc
            && self.to_col >= 0
            && self.to_col < mc
            && self.from_row >= 0
            && self.from_row < mr
            && self.to_row >= 0
            && self.to_row < mr
    }

    pub fn write_into(&self, m: &mut Map<String, Value>) {
        m.insert("fromCol".into(), Value::Number(self.from_col.into()));
        m.insert("fromRow".into(), Value::Number(self.from_row.into()));
        m.insert("toCol".into(), Value::Number(self.to_col.into()));
        m.insert("toRow".into(), Value::Number(self.to_row.into()));
        if let Some(v) = self.from_col_off_px {
            m.insert("fromColOffPx".into(), Value::Number(v.into()));
        }
        if let Some(v) = self.from_row_off_px {
            m.insert("fromRowOffPx".into(), Value::Number(v.into()));
        }
        if let Some(v) = self.to_col_off_px {
            m.insert("toColOffPx".into(), Value::Number(v.into()));
        }
        if let Some(v) = self.to_row_off_px {
            m.insert("toRowOffPx".into(), Value::Number(v.into()));
        }
        if let Some(v) = self.width_px {
            m.insert("widthPx".into(), Value::Number(v.into()));
        }
        if let Some(v) = self.height_px {
            m.insert("heightPx".into(), Value::Number(v.into()));
        }
        if let Some(v) = self.abs_x {
            m.insert("absX".into(), Value::Number(v.into()));
        }
        if let Some(v) = self.abs_y {
            m.insert("absY".into(), Value::Number(v.into()));
        }
    }
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn emu_to_px(raw: &str) -> i64 {
    let v = raw.trim().parse::<f64>().unwrap_or(0.0);
    if v.is_finite() && v > 0.0 {
        (v / EMU_PER_PX).round().max(0.0) as i64
    } else {
        0
    }
}

/// One tag of an XML fragment.
pub(crate) struct Tag<'a> {
    pub name: &'a str,
    pub attrs: &'a str,
    pub closing: bool,
    pub self_closing: bool,
    pub end: usize,
}

/// Every tag of a fragment with the byte it starts at.
pub(crate) fn tags(xml: &str) -> impl Iterator<Item = (usize, Tag<'_>)> {
    let mut at = 0;
    std::iter::from_fn(move || {
        loop {
            let start = at + xml[at..].find('<')?;
            if let Some(after) = crate::xml_tag_scan::skip_xml_non_element(xml, start) {
                at = after;
                continue;
            }
            let gt = crate::xml_tag_scan::find_xml_tag_end(xml, start)?;
            let end = gt + 1;
            at = end;
            let inner = &xml[start + 1..gt];
            let closing = inner.starts_with('/');
            let text = inner.trim_start_matches('/');
            let name_end = text
                .find(|c: char| c.is_ascii_whitespace() || c == '/')
                .unwrap_or(text.len());
            let tag = Tag {
                name: &text[..name_end],
                attrs: &text[name_end..],
                closing,
                self_closing: !closing && inner.trim_end().ends_with('/'),
                end,
            };
            return Some((start, tag));
        }
    })
}

pub fn find_tag_blocks<'a>(xml: &'a str, target_local: &str) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut open = xml.len();
    for (start, tag) in tags(xml) {
        if local_name(tag.name) != target_local {
            continue;
        }
        if tag.closing {
            depth = depth.saturating_sub(1);
            if depth == 0 && open < start {
                out.push(&xml[open..tag.end]);
                open = xml.len();
            }
        } else if tag.self_closing {
            if depth == 0 {
                out.push(&xml[start..tag.end]);
            }
        } else {
            if depth == 0 {
                open = start;
            }
            depth += 1;
        }
    }
    out
}

#[derive(Default)]
struct CoordPart {
    present: bool,
    col: i64,
    row: i64,
    col_off_px: i64,
    row_off_px: i64,
}

#[allow(clippy::too_many_lines)]
#[allow(clippy::cast_precision_loss)]
pub fn parse_anchor_geom(anchor_xml: &str, is_absolute: bool) -> AnchorGeom {
    let mut from = CoordPart::default();
    let mut to = CoordPart::default();
    let mut ext: Option<(i64, i64)> = None;
    let mut pos: Option<(f64, f64)> = None;
    let mut section = 0u8;
    let mut field = 0u8;
    let mut buf = String::new();

    if let Ok(mut tok) = XmlStreamTokenizer::new(anchor_xml) {
        while let Ok(Some(token)) = tok.next_token() {
            match token {
                XmlToken::StartElement {
                    name,
                    attrs_raw: attrs,
                    self_closing,
                } => match local_name(name) {
                    "from" if !self_closing => {
                        section = 1;
                        from.present = true;
                    }
                    "to" if !self_closing => {
                        section = 2;
                        to.present = true;
                    }
                    "col" if section > 0 && !self_closing => {
                        field = 1;
                        buf.clear();
                    }
                    "colOff" if section > 0 && !self_closing => {
                        field = 2;
                        buf.clear();
                    }
                    "row" if section > 0 && !self_closing => {
                        field = 3;
                        buf.clear();
                    }
                    "rowOff" if section > 0 && !self_closing => {
                        field = 4;
                        buf.clear();
                    }
                    "ext" if ext.is_none() => {
                        let cx = find_attr(attrs, "cx")
                            .and_then(|s| s.parse::<f64>().ok())
                            .unwrap_or(0.0);
                        let cy = find_attr(attrs, "cy")
                            .and_then(|s| s.parse::<f64>().ok())
                            .unwrap_or(0.0);
                        if cx.is_finite() && cy.is_finite() && cx > 0.0 && cy > 0.0 {
                            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                            let w = ((cx / EMU_PER_PX).round().max(8.0)) as i64;
                            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                            let h = ((cy / EMU_PER_PX).round().max(8.0)) as i64;
                            ext = Some((w, h));
                        }
                    }
                    "pos" if is_absolute && pos.is_none() => {
                        let x = find_attr(attrs, "x")
                            .and_then(|s| s.parse::<f64>().ok())
                            .unwrap_or(0.0);
                        let y = find_attr(attrs, "y")
                            .and_then(|s| s.parse::<f64>().ok())
                            .unwrap_or(0.0);
                        pos = Some((x, y));
                    }
                    _ => {}
                },
                XmlToken::Text(t) if field > 0 => buf.push_str(t),
                XmlToken::EndElement { name } => match local_name(name) {
                    "from" | "to" => {
                        section = 0;
                        field = 0;
                    }
                    "col" | "colOff" | "row" | "rowOff" if field > 0 => {
                        let target = if section == 1 { &mut from } else { &mut to };
                        match field {
                            1 => target.col = buf.trim().parse::<i64>().unwrap_or(0),
                            2 => target.col_off_px = emu_to_px(&buf),
                            3 => target.row = buf.trim().parse::<i64>().unwrap_or(0),
                            4 => target.row_off_px = emu_to_px(&buf),
                            _ => {}
                        }
                        field = 0;
                    }
                    _ => {}
                },
                _ => {}
            }
        }
    }

    if is_absolute {
        let (rx, ry) = pos.unwrap_or((0.0, 0.0));
        let finite = rx.is_finite() && ry.is_finite() && rx >= 0.0 && ry >= 0.0;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let abs_x = if finite {
            (rx / EMU_PER_PX).round() as i64
        } else {
            0
        };
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let abs_y = if finite {
            (ry / EMU_PER_PX).round() as i64
        } else {
            0
        };
        let (w, h) = ext.unwrap_or((120, 80));
        #[allow(clippy::cast_possible_truncation)]
        let to_col = ((((abs_x as f64) + (w as f64)) / DEFAULT_COL_PX).ceil() as i64 - 1).max(0);
        #[allow(clippy::cast_possible_truncation)]
        let to_row = ((((abs_y as f64) + (h as f64)) / DEFAULT_ROW_PX).ceil() as i64 - 1).max(0);
        let oob =
            !finite || to_col >= i64::from(XLSX_MAX_COLS) || to_row >= i64::from(XLSX_MAX_ROWS);
        return AnchorGeom {
            from_col: 0,
            from_row: 0,
            to_col,
            to_row,
            width_px: Some(w),
            height_px: Some(h),
            abs_x: Some(abs_x),
            abs_y: Some(abs_y),
            out_of_bounds: oob,
            ..Default::default()
        };
    }

    let (to_col, to_row) = if to.present {
        (from.col.max(to.col), from.row.max(to.row))
    } else {
        let (w, h) = ext.unwrap_or((160, 120));
        #[allow(clippy::cast_possible_truncation)]
        let dc =
            ((((w as f64) + (from.col_off_px as f64)) / DEFAULT_COL_PX).ceil() as i64 - 1).max(0);
        #[allow(clippy::cast_possible_truncation)]
        let dr =
            ((((h as f64) + (from.row_off_px as f64)) / DEFAULT_ROW_PX).ceil() as i64 - 1).max(0);
        (from.col + dc, from.row + dr)
    };
    let mc = i64::from(XLSX_MAX_COLS);
    let mr = i64::from(XLSX_MAX_ROWS);
    let oob = from.col < 0
        || from.col >= mc
        || from.row < 0
        || from.row >= mr
        || to_col < 0
        || to_col >= mc
        || to_row < 0
        || to_row >= mr
        || (to.present && (to.col < 0 || to.col >= mc || to.row < 0 || to.row >= mr));

    AnchorGeom {
        from_col: from.col,
        from_row: from.row,
        to_col,
        to_row,
        from_col_off_px: (from.col_off_px > 0).then_some(from.col_off_px),
        from_row_off_px: (from.row_off_px > 0).then_some(from.row_off_px),
        to_col_off_px: to.present.then_some(to.col_off_px),
        to_row_off_px: to.present.then_some(to.row_off_px),
        width_px: (!to.present).then(|| ext.map(|e| e.0)).flatten(),
        height_px: (!to.present).then(|| ext.map(|e| e.1)).flatten(),
        abs_x: None,
        abs_y: None,
        out_of_bounds: oob,
    }
}

#[must_use]
pub fn compute_max_anchor_row(sheet: &XlsxSheetModel) -> u32 {
    let has_print = sheet.print_area.is_some()
        || sheet
            .manual_row_breaks
            .as_ref()
            .is_some_and(|b| !b.is_empty());
    let rows_per_page: u32 = if has_print { 40 } else { 400 };
    let content_pages = sheet.rows.max(1).div_ceil(rows_per_page);
    (content_pages.saturating_add(XLSX_MAX_ANCHOR_EMPTY_PAGES) * rows_per_page)
        .saturating_sub(1)
        .min(XLSX_MAX_ROWS - 1)
}

pub fn keep_anchor_for_sheet(
    sheet_name: &str,
    geom: &AnchorGeom,
    label: &str,
    max_row: u32,
    warnings: &mut Vec<String>,
) -> bool {
    if !geom.within_excel_bounds() {
        warnings.push(format!(
            "Sheet \"{sheet_name}\": skipped {label} outside Excel limits ({XLSX_MAX_COLS} cols, {XLSX_MAX_ROWS} rows)."
        ));
        return false;
    }
    if geom.from_row > i64::from(max_row) || geom.to_row > i64::from(max_row) {
        warnings.push(format!(
            "Sheet \"{sheet_name}\": skipped {label} at row {} (exceeds empty-page expansion cap at row {}).",
            geom.to_row + 1,
            max_row + 1
        ));
        return false;
    }
    true
}
