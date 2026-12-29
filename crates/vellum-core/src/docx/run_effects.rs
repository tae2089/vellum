//! DOCX run-level highlight, shading, pattern, character border, and East Asian layout (#3469, #3470).

use serde::Serialize;

use crate::docx::styles::{is_on_value, normalize_hex, parse_border_edge, parse_measure, w_attr};
use crate::docx::types::DocxBorderEdge;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxShadingPattern {
    pub pattern: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxDirectionOverride {
    pub direction: &'static str,
    pub group: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxLineSpacing {
    pub line: f64,
    pub rule: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxDropCap {
    pub lines: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxWatermark {
    pub text: String,
    pub angle_deg: f64,
    pub color: String,
    pub opacity: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraphFrame {
    pub width: f64,
    pub height: f64,
    pub x: f64,
    pub y: f64,
    pub horizontal: String,
    pub vertical: String,
    pub horizontal_space: f64,
    pub vertical_space: f64,
    pub wrap: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x_align: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y_align: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxEastAsianLayout {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub combine: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brackets: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vert: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vert_compress: Option<bool>,
}

fn map_highlight_color(name: &str) -> Option<&'static str> {
    match name {
        "yellow" => Some("#ffff00"),
        "green" => Some("#00ff00"),
        "cyan" => Some("#00ffff"),
        "magenta" => Some("#ff00ff"),
        "blue" => Some("#0000ff"),
        "red" => Some("#ff0000"),
        "darkblue" => Some("#000080"),
        "darkcyan" => Some("#008080"),
        "darkgreen" => Some("#008000"),
        "darkmagenta" => Some("#800080"),
        "darkred" => Some("#800000"),
        "darkyellow" => Some("#808000"),
        "darkgray" => Some("#808080"),
        "lightgray" => Some("#c0c0c0"),
        "black" => Some("#000000"),
        "white" => Some("#ffffff"),
        _ => None,
    }
}

pub(crate) fn parse_highlight(rpr_body: &str) -> Option<String> {
    let hl = find_tag_blocks(rpr_body, "highlight").into_iter().next()?;
    let raw = w_attr(split_block(hl).0, "val")?.to_ascii_lowercase();
    Some(map_highlight_color(&raw).unwrap_or("").to_string())
}

pub(crate) fn parse_shading_fill_and_pattern(
    rpr_body: &str,
) -> (Option<String>, Option<DocxShadingPattern>) {
    let Some(shd) = find_tag_blocks(rpr_body, "shd").into_iter().next() else {
        return (None, None);
    };
    let attrs = split_block(shd).0;
    let fill_raw = w_attr(attrs, "fill").map(str::to_ascii_lowercase);
    let pat_raw = w_attr(attrs, "val").map(str::to_ascii_lowercase);
    let empty_fill = fill_raw
        .as_deref()
        .is_none_or(|f| f.is_empty() || f == "auto" || f == "none");
    let shading = if pat_raw.as_deref() == Some("nil")
        || (fill_raw.is_some() && empty_fill && pat_raw.as_deref().is_none_or(|p| p == "clear"))
    {
        Some(String::new())
    } else if !empty_fill {
        fill_raw.as_deref().and_then(normalize_hex)
    } else {
        None
    };
    let pattern = pat_raw
        .filter(|p| p != "clear" && p != "nil" && !p.is_empty())
        .map(|p| DocxShadingPattern {
            pattern: p,
            color: w_attr(attrs, "color")
                .and_then(normalize_hex)
                .unwrap_or_else(|| "#000000".to_string()),
        });
    (shading, pattern)
}

/// The inner `None` removes the border a style gave.
#[allow(clippy::option_option)]
pub(crate) fn parse_text_border(rpr_body: &str) -> Option<Option<DocxBorderEdge>> {
    let blk = find_tag_blocks(rpr_body, "bdr").into_iter().next()?;
    Some(parse_border_edge(blk))
}

fn is_on_attr(attrs: &str, name: &str) -> bool {
    w_attr(attrs, name).is_some_and(is_on_value)
}

pub(crate) fn parse_east_asian_layout(rpr_body: &str) -> Option<DocxEastAsianLayout> {
    let blk = find_tag_blocks(rpr_body, "eastAsianLayout")
        .into_iter()
        .next()?;
    let attrs = split_block(blk).0;
    let brackets = w_attr(attrs, "combineBrackets")
        .filter(|b| !b.is_empty() && *b != "none")
        .map(str::to_string);
    let combine = is_on_attr(attrs, "combine").then_some(true);
    let vert = is_on_attr(attrs, "vert").then_some(true);
    let vert_compress = is_on_attr(attrs, "vertCompress").then_some(true);
    Some(DocxEastAsianLayout {
        combine,
        brackets,
        vert,
        vert_compress,
    })
}

pub(crate) fn parse_underline_extra(
    rpr_body: &str,
) -> (Option<bool>, Option<String>, Option<String>) {
    let Some(u) = find_tag_blocks(rpr_body, "u").into_iter().next() else {
        return (None, None, None);
    };
    let a = split_block(u).0;
    let val = w_attr(a, "val").map(str::to_ascii_lowercase);
    if val.as_deref().is_some_and(|v| !is_on_value(v)) {
        return (Some(false), None, None);
    }
    let style = val.filter(|v| !v.is_empty() && v != "single");
    let color = w_attr(a, "color").and_then(normalize_hex);
    (Some(true), style, color)
}

/// A measure element such as `w:position`, `per_point` of whose units make a point.
pub(crate) fn parse_num_attr_scaled(rpr_body: &str, tag: &str, per_point: f64) -> Option<f64> {
    let blk = find_tag_blocks(rpr_body, tag).into_iter().next()?;
    parse_measure(w_attr(split_block(blk).0, "val")?, per_point).map(|v| v / per_point)
}

/// `Some("")` says there is no mark, which replaces the one a style gave.
pub(crate) fn parse_emphasis_mark(rpr_body: &str) -> Option<String> {
    let blk = find_tag_blocks(rpr_body, "em").into_iter().next()?;
    let v = w_attr(split_block(blk).0, "val")?.to_ascii_lowercase();
    Some(if v == "none" { String::new() } else { v })
}
