//! DOCX table border resolution (`insideH`/`insideV`, explicit `none`/`nil`) (#1463, #1584).

use crate::docx::styles::{normalize_hex, w_attr};
use crate::docx::table_types::{DocxTableBorderSide, DocxTableBorders};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

#[derive(Debug, Clone, Default)]
pub(crate) struct RawTableBorders {
    pub top: Option<DocxTableBorderSide>,
    pub bottom: Option<DocxTableBorderSide>,
    pub left: Option<DocxTableBorderSide>,
    pub right: Option<DocxTableBorderSide>,
    pub diagonal_down: Option<DocxTableBorderSide>,
    pub diagonal_up: Option<DocxTableBorderSide>,
    pub inside_h: Option<DocxTableBorderSide>,
    pub inside_v: Option<DocxTableBorderSide>,
}

impl RawTableBorders {
    /// These sides, and `base` for the ones not given.
    pub(crate) fn over(mut self, base: Option<&Self>) -> Self {
        let Some(base) = base else {
            return self;
        };
        macro_rules! fill {
            ($($f:ident),*) => {$(if self.$f.is_none() {
                self.$f.clone_from(&base.$f);
            })*};
        }
        fill!(
            top,
            bottom,
            left,
            right,
            diagonal_down,
            diagonal_up,
            inside_h,
            inside_v
        );
        self
    }
}

const STYLES: [(&str, &str); 9] = [
    ("triple", "triple"),
    ("wave", "wave"),
    ("doublewave", "doubleWave"),
    ("threedemboss", "emboss"),
    ("threedengrave", "engrave"),
    ("outset", "outset"),
    ("inset", "inset"),
    ("dotdash", "dashDot"),
    ("dotdotdash", "dashDotDot"),
];

/// The line styles the renderer draws, from a `w:val` of `ST_Border`.
fn border_style(raw: Option<&str>) -> &'static str {
    let val = raw.map_or_else(|| "single".to_string(), str::to_ascii_lowercase);
    if let Some((_, style)) = STYLES.iter().find(|(name, _)| *name == val) {
        return style;
    }
    match val.as_str() {
        "none" => "none",
        "nil" => "nil",
        // "thinThickThin..." also starts with "thinThick", so the longer name goes first.
        v if v.starts_with("thinthickthin") => "thinThickThin",
        v if v.starts_with("thinthick") => "thinThick",
        v if v.starts_with("thickthin") => "thickThin",
        v if v.contains("double") => "double",
        "dashdotstroked" => "dashed",
        v if v.contains("dot") => "dotted",
        v if v.contains("dash") => "dashed",
        _ => "single",
    }
}

fn parse_side(blk: &str) -> DocxTableBorderSide {
    let attrs = split_block(blk).0;
    let style = border_style(w_attr(attrs, "val"));
    if matches!(style, "none" | "nil") {
        return DocxTableBorderSide {
            style: style.to_string(),
            color: "transparent".to_string(),
            size_pt: 0.0,
        };
    }
    let size_pt = w_attr(attrs, "sz")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
        .map_or(0.75, |v| (v / 8.0).max(0.5));
    let color = w_attr(attrs, "color")
        .and_then(normalize_hex)
        .unwrap_or_else(|| "#111827".to_string());
    DocxTableBorderSide {
        style: style.to_string(),
        color,
        size_pt,
    }
}

pub(crate) fn is_visible(side: &DocxTableBorderSide) -> bool {
    !matches!(side.style.as_str(), "none" | "nil") && side.size_pt > 0.0
}

/// The sides of the first `tag`; `None` when it gives none.
pub(crate) fn parse_raw_borders(parent_body: &str, tag: &str) -> Option<RawTableBorders> {
    let bdr = find_tag_blocks(parent_body, tag).into_iter().next()?;
    let body = split_block(bdr).1;
    let side = |t: &str| find_tag_blocks(body, t).into_iter().next().map(parse_side);
    let raw = RawTableBorders {
        top: side("top"),
        bottom: side("bottom"),
        left: side("left").or_else(|| side("start")),
        right: side("right").or_else(|| side("end")),
        diagonal_down: side("tl2br"),
        diagonal_up: side("tr2bl"),
        inside_h: side("insideH"),
        inside_v: side("insideV"),
    };
    let any = [
        &raw.top,
        &raw.bottom,
        &raw.left,
        &raw.right,
        &raw.diagonal_down,
        &raw.diagonal_up,
        &raw.inside_h,
        &raw.inside_v,
    ]
    .into_iter()
    .any(Option::is_some);
    any.then_some(raw)
}

pub(crate) fn raw_to_table_borders(raw: Option<&RawTableBorders>) -> Option<DocxTableBorders> {
    let r = raw?;
    let b = DocxTableBorders {
        top: r.top.clone(),
        bottom: r.bottom.clone(),
        left: r.left.clone(),
        right: r.right.clone(),
        ..DocxTableBorders::default()
    };
    (b.top.is_some() || b.bottom.is_some() || b.left.is_some() || b.right.is_some()).then_some(b)
}

/// Whether a cell lies on each outer edge of the table.
#[derive(Clone, Copy)]
#[allow(clippy::struct_excessive_bools)]
pub(crate) struct OuterEdges {
    pub top: bool,
    pub bottom: bool,
    pub left: bool,
    pub right: bool,
}

/// A cell's own sides over the row exception's edges over the table's.
pub(crate) fn resolve_cell_borders(
    cell: Option<&RawTableBorders>,
    table: Option<&RawTableBorders>,
    row_edges: &RawTableBorders,
    at: OuterEdges,
) -> DocxTableBorders {
    let none = RawTableBorders::default();
    let cell = cell.unwrap_or(&none);
    let table = table.unwrap_or(&none);
    let pick =
        |outer: bool, edge: &Option<DocxTableBorderSide>, inside: &Option<DocxTableBorderSide>| {
            if outer { edge.clone() } else { inside.clone() }
        };
    DocxTableBorders {
        top: cell
            .top
            .clone()
            .or_else(|| row_edges.top.clone())
            .or_else(|| pick(at.top, &table.top, &table.inside_h)),
        bottom: cell
            .bottom
            .clone()
            .or_else(|| row_edges.bottom.clone())
            .or_else(|| pick(at.bottom, &table.bottom, &table.inside_h)),
        left: cell
            .left
            .clone()
            .or_else(|| pick(at.left, &table.left, &table.inside_v)),
        right: cell
            .right
            .clone()
            .or_else(|| pick(at.right, &table.right, &table.inside_v)),
        diagonal_down: cell.diagonal_down.clone(),
        diagonal_up: cell.diagonal_up.clone(),
    }
}

/// Returns direct child XML elements matching `local_name` without descending into nested tables.
pub(crate) fn direct_children<'a>(xml: &'a str, local_name: &str) -> Vec<&'a str> {
    crate::xml_tag_scan::direct_xml_children(xml)
        .into_iter()
        .filter_map(|(_, local, slice)| (local == local_name).then_some(slice))
        .collect()
}
