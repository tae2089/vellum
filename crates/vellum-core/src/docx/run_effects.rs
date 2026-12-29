//! DOCX run-level highlight, shading, pattern, character border, and East Asian layout (#3469, #3470).

use serde::Serialize;

use crate::docx::styles::{normalize_hex, parse_border_edge, w_attr};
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

pub(crate) fn parse_text_border(rpr_body: &str) -> Option<DocxBorderEdge> {
    let blk = find_tag_blocks(rpr_body, "bdr").into_iter().next()?;
    parse_border_edge(blk)
}

fn is_on_attr(attrs: &str, name: &str) -> bool {
    w_attr(attrs, name).is_some_and(|v| !matches!(v, "0" | "false" | "off" | "none"))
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
