//! Header and footer tables become paragraphs of the template: one for each row, with a tab
//! stop at the start of every cell and the cell settings in a private mark (#3430, #3902).

use std::fmt::Write as _;

use crate::docx::sections::header_template::{attr_of, first_body, header_tabs_of, text_run};
use crate::docx::styles::w_attr;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

/// A tab inside a cell; the row's own tabs separate the cells (#3709).
const CELL_TAB: &str = "\u{E00D}";
/// Starts a new line inside a table cell.
const CELL_BREAK: &str = "\u{E00C}";

fn mark(value: &str) -> String {
    text_run(&format!("\u{E00A}{value}\u{E00B}"))
}

fn is_hex(value: &str) -> bool {
    value.len() == 6 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `side:color:size` for each visible border edge.
pub(crate) fn edges(borders: &str, sides: &[&str]) -> Vec<String> {
    sides
        .iter()
        .filter_map(|side| {
            let block = find_tag_blocks(borders, side).into_iter().next()?;
            let attrs = split_block(block).0;
            if matches!(w_attr(attrs, "val"), Some("none" | "nil")) {
                return None;
            }
            let color = w_attr(attrs, "color")
                .filter(|c| is_hex(c))
                .map_or_else(|| "000000".to_string(), str::to_ascii_lowercase);
            let size = w_attr(attrs, "sz")
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v != 0.0)
                .unwrap_or(4.0)
                / 8.0;
            Some(format!("{side}:{color}:{size}"))
        })
        .collect()
}

/// A side of `w:tcMar` or `w:tblCellMar`, in points.
fn margin(xml: &str, sides: &[&str]) -> Option<f64> {
    sides.iter().find_map(|side| {
        attr_of(xml, side, "w")
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| v / 20.0)
    })
}

/// `shading:left:right:vAlign:top:bottom:vMerge` of one cell (#3902).
fn cell_spec(tc_pr: &str, table_margins: &str) -> String {
    let own = first_body(tc_pr, "tcMar");
    let side = |names: &[&str], or| {
        margin(own, names)
            .or_else(|| margin(table_margins, names))
            .unwrap_or(or)
    };
    let fill = attr_of(tc_pr, "shd", "fill")
        .filter(|c| is_hex(c))
        .map_or_else(String::new, str::to_ascii_lowercase);
    let left = side(&["left", "start"], 5.4);
    let right = side(&["right", "end"], 5.4);
    // Text keeps 2pt of room under a border unless the table says otherwise.
    let top = side(&["top"], 2.0);
    let bottom = side(&["bottom"], 2.0);
    let merge = find_tag_blocks(tc_pr, "vMerge")
        .into_iter()
        .next()
        .map_or("", |block| {
            if w_attr(split_block(block).0, "val") == Some("restart") {
                "r"
            } else {
                "c"
            }
        });
    let v_align = attr_of(tc_pr, "vAlign", "val").unwrap_or("");
    format!("{fill}:{left}:{right}:{v_align}:{top}:{bottom}:{merge}")
}

/// The `w:jc`, spacing and tab stops of a cell paragraph, ahead of its runs.
fn paragraph_mark(body: &str) -> String {
    let ppr = first_body(body, "pPr");
    let points = |name| {
        attr_of(ppr, "spacing", name)
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .map_or(0.0, |v| v / 20.0)
    };
    let align = attr_of(ppr, "jc", "val").unwrap_or("");
    let (before, after) = (points("before"), points("after"));
    let mut stops = String::new();
    for stop in header_tabs_of(ppr) {
        let sep = if stops.is_empty() { "" } else { ";" };
        let _ = write!(stops, "{sep}{}@{}", stop.align, stop.pos_pt);
    }
    if align.is_empty() && before == 0.0 && after == 0.0 && stops.is_empty() {
        return String::new();
    }
    mark(&format!("~{align}:{before}:{after}:{stops}"))
}

/// Every run of a cell, its own tabs told apart from the row's.
fn cell_runs(cell: &str) -> String {
    let tab = format!("<w:t>{CELL_TAB}</w:t>");
    find_tag_blocks(cell, "p")
        .into_iter()
        .map(|paragraph| {
            let body = split_block(paragraph).1;
            let mut out = paragraph_mark(body);
            for run in find_tag_blocks(body, "r") {
                let mut run = run.to_string();
                for name in ["tab", "ptab"] {
                    for found in find_tag_blocks(&run.clone(), name) {
                        run = run.replace(found, &tab);
                    }
                }
                out.push_str(&run);
            }
            out
        })
        .collect::<Vec<_>>()
        .join(&text_run(CELL_BREAK))
}

fn row_paragraph(row: &str, grid: &[f64], lines: &[String], margins: &str) -> String {
    let mut column = 0usize;
    let mut widths = Vec::new();
    let mut specs = Vec::new();
    let mut runs = Vec::new();
    for cell in find_tag_blocks(row, "tc") {
        let body = split_block(cell).1;
        let tc_pr = first_body(body, "tcPr");
        let span = attr_of(tc_pr, "gridSpan", "val")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(1)
            .max(1);
        let width: f64 = grid.iter().skip(column).take(span).sum::<f64>() / 20.0;
        column = column.saturating_add(span);
        widths.push(width);
        specs.push(cell_spec(tc_pr, margins));
        runs.push(cell_runs(body));
    }
    let mut stops = String::new();
    let mut at = 0.0;
    for width in widths.iter().take(widths.len().saturating_sub(1)) {
        at += width * 20.0;
        let _ = write!(stops, r#"<w:tab w:val="left" w:pos="{at}"/>"#);
    }
    let table = if grid.is_empty() {
        String::new()
    } else {
        let widths: Vec<String> = widths.iter().map(ToString::to_string).collect();
        mark(&format!(
            "{}|{}|{}",
            widths.join(","),
            lines.join(","),
            specs.join(",")
        ))
    };
    let runs = runs.join("<w:r><w:tab/></w:r>");
    format!("<w:p><w:pPr><w:tabs>{stops}</w:tabs></w:pPr>{table}{runs}</w:p>")
}

/// The table as paragraphs, one for each row.
pub(crate) fn table_rows(table: &str) -> String {
    let body = split_block(table).1;
    let grid: Vec<f64> = find_tag_blocks(body, "gridCol")
        .into_iter()
        .filter_map(|col| w_attr(split_block(col).0, "w")?.parse::<f64>().ok())
        .collect();
    let lines = edges(
        first_body(body, "tblBorders"),
        &["top", "bottom", "left", "right", "insideH", "insideV"],
    );
    let margins = first_body(body, "tblCellMar");
    find_tag_blocks(body, "tr")
        .into_iter()
        .map(|row| row_paragraph(split_block(row).1, &grid, &lines, margins))
        .collect()
}
