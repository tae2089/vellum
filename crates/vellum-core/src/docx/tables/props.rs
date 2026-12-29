//! `w:tblPr`, `w:trPr`, `w:tblPrEx` and `w:tcPr` settings.

use super::xml::{align, attr, child, current, first, is_on, measure, points, toggle, val};
use crate::docx::styles::w_attr;
use crate::docx::table_borders::{RawTableBorders, is_visible, parse_raw_borders};
use crate::docx::table_types::{
    DocxCellMargins, DocxRowHeight, DocxRowSetting, DocxTableFloatProps,
};

/// Fiftieths of a percent, or a percentage written with its sign.
fn percent(raw: &str) -> Option<f64> {
    let raw = raw.trim();
    let share = match raw.strip_suffix('%') {
        Some(number) => number.trim().parse::<f64>().ok()? / 100.0,
        None => raw.parse::<f64>().ok()? / 5000.0,
    };
    (share.is_finite() && share > 0.0).then_some(share)
}

pub(super) fn width_ratio(tbl_pr: &str) -> Option<f64> {
    let (attrs, _) = first(tbl_pr, "tblW")?;
    if w_attr(attrs, "type") != Some("pct") {
        return None;
    }
    percent(w_attr(attrs, "w")?).map(|share| share.min(1.0))
}

pub(super) fn table_indent(xml: &str) -> Option<f64> {
    let (attrs, _) = first(xml, "tblInd")?;
    let kind = w_attr(attrs, "type").unwrap_or_default();
    if kind.eq_ignore_ascii_case("pct") || kind.eq_ignore_ascii_case("nil") {
        return None;
    }
    points(attrs, "w")
}

fn one_of(raw: Option<&str>, known: &[&str]) -> Option<String> {
    let raw = raw?;
    known.contains(&raw).then(|| raw.to_string())
}

pub(super) fn float_props(tbl_pr: &str) -> Option<DocxTableFloatProps> {
    let (attrs, _) = first(tbl_pr, "tblpPr")?;
    let anchor = |name| {
        let lower = w_attr(attrs, name).map(str::to_ascii_lowercase);
        one_of(lower.as_deref(), &["page", "margin", "text"])
    };
    let spec = |name, known: &[&str]| one_of(w_attr(attrs, name), known);
    Some(DocxTableFloatProps {
        x_pt: points(attrs, "tblpX").unwrap_or(0.0),
        y_pt: points(attrs, "tblpY").unwrap_or(0.0),
        no_overlap: (val(tbl_pr, "tblOverlap") == Some("never")).then_some(true),
        x_spec: spec(
            "tblpXSpec",
            &["left", "center", "right", "inside", "outside"],
        ),
        y_spec: spec(
            "tblpYSpec",
            &["top", "center", "bottom", "inside", "outside"],
        ),
        horz_anchor: anchor("horzAnchor"),
        vert_anchor: anchor("vertAnchor"),
        left_from_text_pt: points(attrs, "leftFromText"),
        right_from_text_pt: points(attrs, "rightFromText"),
        top_from_text_pt: points(attrs, "topFromText"),
        bottom_from_text_pt: points(attrs, "bottomFromText"),
    })
}

fn length(attrs: &str) -> Option<f64> {
    match w_attr(attrs, "type") {
        Some("nil") => Some(0.0),
        Some(kind) if kind != "dxa" => None,
        _ => points(attrs, "w").filter(|v| *v >= 0.0),
    }
}

/// The margins of `tag` over `base`, side by side.
pub(super) fn margins(
    xml: &str,
    tag: &str,
    base: Option<&DocxCellMargins>,
) -> Option<DocxCellMargins> {
    let Some((_, body)) = first(xml, tag) else {
        return base.cloned();
    };
    let mut out = base.cloned().unwrap_or_default();
    let side = |name| first(body, name).and_then(|(a, _)| length(a));
    out.top = side("top").or(out.top);
    out.bottom = side("bottom").or(out.bottom);
    out.left = side("start").or_else(|| side("left")).or(out.left);
    out.right = side("end").or_else(|| side("right")).or(out.right);
    Some(out)
}

pub(super) fn cell_spacing(xml: &str) -> Option<f64> {
    first(xml, "tblCellSpacing").and_then(|(a, _)| length(a))
}

pub(super) fn row_height(tr_pr: &str) -> Option<DocxRowHeight> {
    let (attrs, _) = first(tr_pr, "trHeight")?;
    let height_pt = points(attrs, "val").filter(|v| *v > 0.0)?;
    let rule = match w_attr(attrs, "hRule") {
        Some(r) if r.eq_ignore_ascii_case("exact") => "exact",
        Some(r) if r.eq_ignore_ascii_case("auto") => "auto",
        _ => "atLeast",
    };
    Some(DocxRowHeight {
        height_pt,
        rule: rule.to_string(),
    })
}

/// A row deleted under change tracking or marked hidden is not shown.
pub(super) fn is_visible_row(tr_body: &str) -> bool {
    let tr_pr = current(child(tr_body, "trPr"));
    first(&tr_pr, "del").is_none() && !toggle(&tr_pr, "hidden").unwrap_or(false)
}

/// Where a row stands and how it splits, from its `w:tblPrEx` and `w:trPr`.
pub(super) fn row_placement(
    tr_body: &str,
    tr_pr: &str,
) -> (Option<String>, Option<DocxRowSetting>) {
    let exception = child(tr_body, "tblPrEx");
    let own = align(val(tr_pr, "jc")).or_else(|| align(val(exception, "jc")));
    let indent_pt = table_indent(exception);
    let spacing = cell_spacing(exception);
    let cant_split = toggle(tr_pr, "cantSplit").filter(|on| *on);
    let any = indent_pt.is_some() || spacing.is_some() || cant_split.is_some();
    let settings = any.then_some(DocxRowSetting {
        indent_pt,
        cell_spacing: spacing,
        cant_split,
    });
    (own, settings)
}

/// The table properties a row uses.
#[derive(Clone, Default)]
pub(super) struct RowProps {
    pub borders: Option<RawTableBorders>,
    pub has_borders: bool,
    pub margins: Option<DocxCellMargins>,
    pub shading: Option<String>,
    /// Top and bottom edges a row exception sets, over the table's.
    pub row_edges: RawTableBorders,
}

/// `table` with the `w:tblPrEx` of row `r` and of its neighbours applied.
pub(super) fn row_props(rows: &[&str], r: usize, table: &RowProps) -> RowProps {
    let exception = |i: Option<usize>| {
        i.and_then(|i| rows.get(i))
            .map_or("", |row| child(row, "tblPrEx"))
    };
    let (above, own, below) = (
        exception(r.checked_sub(1)),
        exception(Some(r)),
        exception(r.checked_add(1)),
    );
    let mut out = table.clone();
    if above.is_empty() && own.is_empty() && below.is_empty() {
        return out;
    }
    let borders = parse_raw_borders(own, "tblBorders");
    // A neighbour's visible edge wins the shared line, so it is not painted over.
    let shared = |xml, bottom: bool| {
        parse_raw_borders(xml, "tblBorders")
            .and_then(|b| if bottom { b.bottom } else { b.top })
            .filter(is_visible)
    };
    out.row_edges.top = borders
        .as_ref()
        .and_then(|b| b.top.clone())
        .or_else(|| shared(above, true));
    out.row_edges.bottom = borders
        .as_ref()
        .and_then(|b| b.bottom.clone())
        .or_else(|| shared(below, false));
    if let Some(shading) = super::style::shading_fill(own).filter(|s| !s.is_empty()) {
        out.shading = Some(shading);
    }
    out.margins = margins(own, "tblCellMar", table.margins.as_ref());
    if let Some(borders) = borders {
        out.borders = Some(borders.over(table.borders.as_ref()));
        out.has_borders = true;
    }
    out
}

/// `(widthPt, widthShare)` of `w:tcW`.
pub(super) fn cell_width(tc_pr: &str) -> (Option<f64>, Option<f64>) {
    let Some((attrs, _)) = first(tc_pr, "tcW") else {
        return (None, None);
    };
    let kind = w_attr(attrs, "type");
    let raw = w_attr(attrs, "w").unwrap_or_default();
    if kind == Some("pct") || raw.ends_with('%') {
        return (None, percent(raw).filter(|share| *share <= 1.0));
    }
    if kind.is_some_and(|k| k != "dxa") {
        return (None, None);
    }
    let width = measure(raw).filter(|v| *v > 0.0).map(|v| v / 20.0);
    (width, None)
}

pub(super) fn text_direction(tc_pr: &str) -> Option<String> {
    let dir = match val(tc_pr, "textDirection")?.to_ascii_lowercase().as_str() {
        "btlr" => "btLr",
        "tbrl" | "tbrlv" => "tbRl",
        "tblrv" | "lrtbv" => "tbLrV",
        _ => return None,
    };
    Some(dir.to_string())
}

pub(super) fn v_merge(tc_pr: &str) -> Option<&'static str> {
    let (attrs, _) = first(tc_pr, "vMerge")?;
    let restart = w_attr(attrs, "val").is_some_and(|v| v.eq_ignore_ascii_case("restart"));
    Some(if restart { "restart" } else { "continue" })
}

/// Whether `w:tblLook` states `name`, else its bit of the legacy mask, else `defined`.
pub(super) fn look_flag(tbl_pr: &str, name: &str, bit: u32, defined: bool, inverted: bool) -> bool {
    if let Some(value) = attr(tbl_pr, "tblLook", name) {
        return is_on(Some(value)) != inverted;
    }
    match val(tbl_pr, "tblLook").and_then(|v| u32::from_str_radix(v, 16).ok()) {
        Some(mask) => (mask & bit != 0) != inverted,
        None => defined,
    }
}
