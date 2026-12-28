//! Pivot table grid helpers: item parsing, stripe layers, DXF/border merging (#2495, #3875).

use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::types::{XlsxCell, XlsxCellBorders};
use crate::xlsx::types_extra::{XlsxDxfStyle, XlsxTableStyle};
use crate::xml_stream::find_attr;

pub(crate) fn split_block(block: &str) -> (&str, &str) {
    let Some(gt) = block.find('>') else {
        return ("", "");
    };
    let head = &block[..gt];
    let attrs = head
        .find(|c: char| c.is_ascii_whitespace())
        .map_or("", |i| &head[i..]);
    let rest = &block[gt + 1..];
    let body = rest.rfind("</").map_or("", |end| &rest[..end]);
    (attrs, body)
}

pub(crate) fn pivot_flag(attrs: &str, name: &str, default: bool) -> bool {
    match find_attr(attrs, name) {
        None => default,
        Some(v) => v != "0" && !v.eq_ignore_ascii_case("false"),
    }
}

pub(crate) fn pivot_offset(attrs: &str, name: &str, default: u32) -> u32 {
    find_attr(attrs, name)
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(default)
}

#[derive(Clone, Copy)]
pub(crate) struct PivotItem {
    pub subtotal: Option<&'static str>,
    pub grand: bool,
}

pub(crate) fn read_items(body: &str, root: &str) -> Vec<PivotItem> {
    let Some(blk) = find_tag_blocks(body, root).into_iter().next() else {
        return Vec::new();
    };
    let (_, inner) = split_block(blk);
    find_tag_blocks(inner, "i")
        .into_iter()
        .map(|b| {
            let a = split_block(b).0;
            let kind = find_attr(a, "t").unwrap_or("data");
            if kind == "grand" {
                return PivotItem {
                    subtotal: None,
                    grand: true,
                };
            }
            let is_sub = matches!(
                kind,
                "default"
                    | "sum"
                    | "countA"
                    | "avg"
                    | "max"
                    | "min"
                    | "product"
                    | "count"
                    | "stdDev"
                    | "stdDevP"
                    | "var"
                    | "varP"
            );
            let sub = if is_sub {
                match pivot_offset(a, "r", 0).min(2) {
                    0 => Some("first"),
                    1 => Some("second"),
                    _ => Some("third"),
                }
            } else {
                None
            };
            PivotItem {
                subtotal: sub,
                grand: false,
            }
        })
        .collect()
}

pub(crate) fn transpose_borders(b: &XlsxCellBorders) -> XlsxCellBorders {
    XlsxCellBorders {
        left: b.top.clone(),
        right: b.bottom.clone(),
        top: b.left.clone(),
        bottom: b.right.clone(),
        horizontal: b.vertical.clone(),
        vertical: b.horizontal.clone(),
        ..Default::default()
    }
}

pub(crate) fn apply_edges(
    out: &mut XlsxCellBorders,
    box_r: (u32, u32, u32, u32),
    row: u32,
    col: u32,
    b: &XlsxCellBorders,
) {
    if row == box_r.0
        && let Some(t) = &b.top
    {
        out.top = Some(t.clone());
    }
    if row == box_r.2 {
        if let Some(bt) = &b.bottom {
            out.bottom = Some(bt.clone());
        }
    } else if let Some(h) = &b.horizontal {
        out.bottom = Some(h.clone());
    }
    if col == box_r.1
        && let Some(l) = &b.left
    {
        out.left = Some(l.clone());
    }
    if col == box_r.3 {
        if let Some(r) = &b.right {
            out.right = Some(r.clone());
        }
    } else if let Some(v) = &b.vertical {
        out.right = Some(v.clone());
    }
}

pub(crate) fn merge_dxf(acc: &mut XlsxDxfStyle, src: &XlsxDxfStyle) {
    if src.fill.is_some() {
        acc.fill.clone_from(&src.fill);
    }
    if src.color.is_some() {
        acc.color.clone_from(&src.color);
    }
    if src.bold.is_some() {
        acc.bold = src.bold;
    }
    if src.italic.is_some() {
        acc.italic = src.italic;
    }
    if src.strike.is_some() {
        acc.strike = src.strike;
    }
    if src.underline.is_some() {
        acc.underline.clone_from(&src.underline);
    }
}

pub(crate) fn apply_band_to_cell(
    cell: &mut XlsxCell,
    style: &XlsxDxfStyle,
    normal_color: Option<&str>,
) {
    if style.fill.is_some()
        && cell.fill.is_none()
        && cell.gradient_fill.is_none()
        && cell.pattern_fill.is_none()
    {
        cell.fill.clone_from(&style.fill);
    }
    if style.color.is_some() && (cell.color.is_none() || cell.color.as_deref() == normal_color) {
        cell.color.clone_from(&style.color);
    }
    if cell.bold.is_none() {
        cell.bold = style.bold;
    }
    if cell.italic.is_none() {
        cell.italic = style.italic;
    }
    if cell.strike.is_none() {
        cell.strike = style.strike;
    }
    if cell.underline.is_none() {
        cell.underline.clone_from(&style.underline);
    }
    if let Some(sb) = &style.borders
        && sb.has_any_side()
    {
        let cb = cell.borders.get_or_insert_with(XlsxCellBorders::default);
        if cb.left.is_none() && sb.left.is_some() {
            cb.left.clone_from(&sb.left);
        }
        if cb.right.is_none() && sb.right.is_some() {
            cb.right.clone_from(&sb.right);
        }
        if cb.top.is_none() && sb.top.is_some() {
            cb.top.clone_from(&sb.top);
        }
        if cb.bottom.is_none() && sb.bottom.is_some() {
            cb.bottom.clone_from(&sb.bottom);
        }
    }
}

pub(crate) fn stripe_layer(
    style: &XlsxTableStyle,
    area: (u32, u32, u32, u32),
    is_row: bool,
    idx: u32,
) -> (String, (u32, u32, u32, u32)) {
    let (from, last) = if is_row {
        (area.0, area.2)
    } else {
        (area.1, area.3)
    };
    let (k1, k2) = if is_row {
        ("firstRowStripe", "secondRowStripe")
    } else {
        ("firstColumnStripe", "secondColumnStripe")
    };
    let first = style.stripe_sizes.get(k1).copied().unwrap_or(1).max(1);
    let second = style.stripe_sizes.get(k2).copied().unwrap_or(1).max(1);
    let step = idx.saturating_sub(from);
    let at = step % (first + second);
    let cycle = idx - at;
    let even = at < first;
    let start = if even { cycle } else { cycle + first };
    let end = last.min(start + (if even { first } else { second }) - 1);
    let role = if even { k1 } else { k2 }.to_string();
    let box_r = if is_row {
        (start, area.1, end, area.3)
    } else {
        (area.0, start, area.2, end)
    };
    (role, box_r)
}
