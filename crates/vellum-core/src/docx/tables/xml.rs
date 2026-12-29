//! The XML reading rules of the table parser: measures, toggles, colours and direct children.

use crate::docx::styles::{normalize_hex, strip_tag_block, w_attr};
use crate::docx::table_borders::direct_children;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

/// Attributes and body of the first `tag` anywhere in `xml`.
pub(super) fn first<'a>(xml: &'a str, tag: &str) -> Option<(&'a str, &'a str)> {
    find_tag_blocks(xml, tag)
        .into_iter()
        .next()
        .map(split_block)
}

/// Body of the first direct child `tag`; a nested table never supplies it.
pub(super) fn child<'a>(xml: &'a str, tag: &str) -> &'a str {
    direct_children(xml, tag)
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1)
}

/// `xml` without the previous properties kept under change tracking.
pub(super) fn current(xml: &str) -> String {
    ["tblPrChange", "trPrChange", "tcPrChange", "pPrChange"]
        .iter()
        .fold(xml.to_string(), |xml, tag| {
            strip_tag_block(&xml, tag).into_owned()
        })
}

/// An attribute of the first `tag`.
pub(super) fn attr<'a>(xml: &'a str, tag: &str, name: &str) -> Option<&'a str> {
    first(xml, tag).and_then(|(a, _)| w_attr(a, name))
}

pub(super) fn val<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    attr(xml, tag, "val")
}

pub(super) fn is_on(value: Option<&str>) -> bool {
    !value.is_some_and(|v| {
        ["false", "0", "none", "off"]
            .iter()
            .any(|off| v.eq_ignore_ascii_case(off))
    })
}

/// `None` when the element is absent.
pub(super) fn toggle(xml: &str, tag: &str) -> Option<bool> {
    first(xml, tag).map(|(a, _)| is_on(w_attr(a, "val")))
}

/// Twips from a plain number or a universal measure such as `2.54cm`.
pub(super) fn measure(raw: &str) -> Option<f64> {
    let raw = raw.trim();
    let units = [
        ("mm", 72.0 / 25.4),
        ("cm", 72.0 / 2.54),
        ("in", 72.0),
        ("pt", 1.0),
        ("pc", 12.0),
        ("pi", 12.0),
    ];
    for (unit, points) in units {
        if let Some(number) = raw.strip_suffix(unit) {
            let number: f64 = number.trim().parse().ok()?;
            return Some(number * points * 20.0).filter(|v| v.is_finite());
        }
    }
    let end = raw
        .char_indices()
        .find(|&(i, c)| !(c.is_ascii_digit() || (i == 0 && c == '-')))
        .map_or(raw.len(), |(i, _)| i);
    raw.get(..end)?
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
}

/// The measure in `name` of the attributes, in points.
pub(super) fn points(attrs: &str, name: &str) -> Option<f64> {
    w_attr(attrs, name).and_then(measure).map(|v| v / 20.0)
}

pub(super) fn hex(value: Option<&str>) -> Option<String> {
    value
        .filter(|v| !v.eq_ignore_ascii_case("auto"))
        .and_then(normalize_hex)
}

pub(super) fn align(value: Option<&str>) -> Option<String> {
    let align = match value?.to_ascii_lowercase().as_str() {
        "center" => "center",
        "right" | "end" => "right",
        "both" => "justify",
        "distribute" => "distribute",
        "left" | "start" => "left",
        _ => return None,
    };
    Some(align.to_string())
}

/// The column widths of `w:tblGrid`; a column without one gets 120pt.
pub(super) fn grid_widths(grid: &str) -> Vec<f64> {
    find_tag_blocks(grid, "gridCol")
        .into_iter()
        .map(|col| {
            points(split_block(col).0, "w")
                .filter(|width| *width > 0.0)
                .unwrap_or(120.0)
        })
        .collect()
}
