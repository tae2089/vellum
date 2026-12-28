//! XLSX table cell style layering and shared-edge reconciliation (#3873).

use crate::xlsx::types::{XlsxBorderSide, XlsxCell, XlsxCellBorders, XlsxUnderline};
use crate::xlsx::types_extra::{XlsxDxfStyle, XlsxTableStyle};

const ELEMENT_ORDER: &[&str] = &[
    "wholeTable",
    "firstColumnStripe",
    "secondColumnStripe",
    "firstRowStripe",
    "secondRowStripe",
    "lastColumn",
    "firstColumn",
    "headerRow",
    "totalRow",
    "firstHeaderCell",
    "lastHeaderCell",
    "firstTotalCell",
    "lastTotalCell",
];

#[derive(Debug, Clone, Copy)]
pub struct TableRegion {
    pub r0: u32,
    pub r1: u32,
    pub c0: u32,
    pub c1: u32,
    pub data_start: u32,
    pub data_end: u32,
}

#[derive(Debug, Clone, Copy)]
#[allow(clippy::struct_excessive_bools)]
pub struct TableOptions {
    pub row_stripes: bool,
    pub column_stripes: bool,
    pub first_column: bool,
    pub last_column: bool,
}

#[derive(Clone, Copy)]
struct Area {
    r0: u32,
    r1: u32,
    c0: u32,
    c1: u32,
}

#[derive(Debug, Default, Clone)]
pub struct RankedEdge {
    pub side: Option<XlsxBorderSide>,
    pub rank: usize,
}

#[derive(Debug, Default, Clone)]
pub struct TableCellFormat {
    pub fill: Option<String>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<XlsxUnderline>,
    pub strike: Option<bool>,
    pub color: Option<String>,
    pub top: Option<RankedEdge>,
    pub right: Option<RankedEdge>,
    pub bottom: Option<RankedEdge>,
    pub left: Option<RankedEdge>,
}

impl TableCellFormat {
    #[must_use]
    pub fn has_visible(&self) -> bool {
        self.fill.is_some()
            || self.bold == Some(true)
            || self.italic == Some(true)
            || self.underline.is_some()
            || self.strike == Some(true)
            || self.color.is_some()
            || self.top.is_some()
            || self.right.is_some()
            || self.bottom.is_some()
            || self.left.is_some()
    }
}

fn stripe_span(
    style: &XlsxTableStyle,
    first_key: &str,
    second_key: &str,
    is_first: bool,
    offset: u32,
) -> Option<(u32, u32)> {
    let first = style.stripe_sizes.get(first_key).copied().unwrap_or(1);
    let second = style.stripe_sizes.get(second_key).copied().unwrap_or(1);
    let total = first + second;
    if total == 0 {
        return None;
    }
    let cycle = (offset / total) * total;
    let start = if is_first { cycle } else { cycle + first };
    let len = if is_first { first } else { second };
    let end = start + len.saturating_sub(1);
    (offset >= start && offset <= end).then_some((start, end))
}

fn resolve_area(
    kind: &str,
    style: &XlsxTableStyle,
    t: TableRegion,
    o: TableOptions,
    row: u32,
    col: u32,
) -> Option<Area> {
    let has_header = t.data_start > t.r0;
    let has_total = t.data_end < t.r1;
    let header = Area {
        r0: t.r0,
        r1: t.data_start.wrapping_sub(1),
        c0: t.c0,
        c1: t.c1,
    };
    let total = Area {
        r0: t.data_end + 1,
        r1: t.r1,
        c0: t.c0,
        c1: t.c1,
    };
    match kind {
        "wholeTable" => Some(Area {
            r0: t.r0,
            r1: t.r1,
            c0: t.c0,
            c1: t.c1,
        }),
        "firstColumnStripe" | "secondColumnStripe" => {
            if !o.column_stripes || row < t.data_start || row > t.data_end {
                return None;
            }
            let (s, e) = stripe_span(
                style,
                "firstColumnStripe",
                "secondColumnStripe",
                kind == "firstColumnStripe",
                col - t.c0,
            )?;
            Some(Area {
                r0: t.data_start,
                r1: t.data_end,
                c0: t.c0 + s,
                c1: t.c1.min(t.c0 + e),
            })
        }
        "firstRowStripe" | "secondRowStripe" => {
            if !o.row_stripes || row < t.data_start || row > t.data_end {
                return None;
            }
            let (s, e) = stripe_span(
                style,
                "firstRowStripe",
                "secondRowStripe",
                kind == "firstRowStripe",
                row - t.data_start,
            )?;
            Some(Area {
                r0: t.data_start + s,
                r1: t.data_end.min(t.data_start + e),
                c0: t.c0,
                c1: t.c1,
            })
        }
        "lastColumn" => o.last_column.then_some(Area {
            r0: t.r0,
            r1: t.r1,
            c0: t.c1,
            c1: t.c1,
        }),
        "firstColumn" => o.first_column.then_some(Area {
            r0: t.r0,
            r1: t.r1,
            c0: t.c0,
            c1: t.c0,
        }),
        "headerRow" => has_header.then_some(header),
        "totalRow" => has_total.then_some(total),
        "firstHeaderCell" => (has_header && o.first_column).then_some(Area {
            c1: header.c0,
            ..header
        }),
        "lastHeaderCell" => (has_header && o.last_column).then_some(Area {
            c0: header.c1,
            ..header
        }),
        "firstTotalCell" => (has_total && o.first_column).then_some(Area {
            c1: total.c0,
            ..total
        }),
        "lastTotalCell" => (has_total && o.last_column).then_some(Area {
            c0: total.c1,
            ..total
        }),
        _ => None,
    }
}

fn apply_dxf_fields(out: &mut TableCellFormat, fmt: &XlsxDxfStyle) {
    if fmt.fill.is_some() {
        out.fill.clone_from(&fmt.fill);
    }
    if fmt.bold.is_some() {
        out.bold = fmt.bold;
    }
    if fmt.italic.is_some() {
        out.italic = fmt.italic;
    }
    if fmt.underline.is_some() {
        out.underline.clone_from(&fmt.underline);
    }
    if fmt.strike.is_some() {
        out.strike = fmt.strike;
    }
    if fmt.color.is_some() {
        out.color.clone_from(&fmt.color);
    }
}

pub fn resolve_table_cell_format(
    style: &XlsxTableStyle,
    region: TableRegion,
    options: TableOptions,
    row: u32,
    col: u32,
) -> TableCellFormat {
    let mut out = TableCellFormat::default();
    for (rank, &kind) in ELEMENT_ORDER.iter().enumerate() {
        let Some(fmt) = style.elements.get(kind) else {
            continue;
        };
        let Some(area) = resolve_area(kind, style, region, options, row, col) else {
            continue;
        };
        if row < area.r0 || row > area.r1 || col < area.c0 || col > area.c1 {
            continue;
        }
        apply_dxf_fields(&mut out, fmt);
        if let Some(b) = fmt.borders.as_ref() {
            let top = if row == area.r0 {
                &b.top
            } else {
                &b.horizontal
            };
            let bottom = if row == area.r1 {
                &b.bottom
            } else {
                &b.horizontal
            };
            let left = if col == area.c0 { &b.left } else { &b.vertical };
            let right = if col == area.c1 {
                &b.right
            } else {
                &b.vertical
            };
            if top.is_some() {
                out.top = Some(RankedEdge {
                    side: top.clone(),
                    rank,
                });
            }
            if right.is_some() {
                out.right = Some(RankedEdge {
                    side: right.clone(),
                    rank,
                });
            }
            if bottom.is_some() {
                out.bottom = Some(RankedEdge {
                    side: bottom.clone(),
                    rank,
                });
            }
            if left.is_some() {
                out.left = Some(RankedEdge {
                    side: left.clone(),
                    rank,
                });
            }
        }
    }
    out
}

pub fn reconcile_edge(a: &mut Option<RankedEdge>, b: &mut Option<RankedEdge>) {
    let winner = match (a.as_ref(), b.as_ref()) {
        (Some(ea), Some(eb)) => Some(if eb.rank > ea.rank {
            eb.clone()
        } else {
            ea.clone()
        }),
        (Some(ea), None) => Some(ea.clone()),
        (None, Some(eb)) => Some(eb.clone()),
        (None, None) => None,
    };
    if let Some(w) = winner {
        *a = Some(w.clone());
        *b = Some(w);
    }
}

pub fn apply_format_to_cell(
    cell: &mut XlsxCell,
    fmt: &TableCellFormat,
    normal_color: Option<&str>,
) {
    if cell.fill.is_none() && cell.gradient_fill.is_none() && cell.pattern_fill.is_none() {
        cell.fill.clone_from(&fmt.fill);
    }
    if cell.bold.is_none() && fmt.bold == Some(true) {
        cell.bold = Some(true);
    }
    if cell.italic.is_none() && fmt.italic == Some(true) {
        cell.italic = Some(true);
    }
    if cell.underline.is_none() {
        cell.underline.clone_from(&fmt.underline);
    }
    if cell.strike.is_none() && fmt.strike == Some(true) {
        cell.strike = Some(true);
    }
    if fmt.color.is_some() && (cell.color.is_none() || cell.color.as_deref() == normal_color) {
        cell.color.clone_from(&fmt.color);
    }
    let has_edges = [&fmt.top, &fmt.right, &fmt.bottom, &fmt.left]
        .iter()
        .any(|e| e.as_ref().and_then(|r| r.side.as_ref()).is_some());
    if has_edges {
        let borders = cell.borders.get_or_insert_with(XlsxCellBorders::default);
        if borders.top.is_none()
            && let Some(e) = fmt.top.as_ref()
        {
            borders.top.clone_from(&e.side);
        }
        if borders.right.is_none()
            && let Some(e) = fmt.right.as_ref()
        {
            borders.right.clone_from(&e.side);
        }
        if borders.bottom.is_none()
            && let Some(e) = fmt.bottom.as_ref()
        {
            borders.bottom.clone_from(&e.side);
        }
        if borders.left.is_none()
            && let Some(e) = fmt.left.as_ref()
        {
            borders.left.clone_from(&e.side);
        }
    }
}
