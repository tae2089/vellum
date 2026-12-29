//! Paragraph properties of styles and paragraphs: borders, indents, spacing, frames (#2770, #2927).

use crate::docx::run_effects::{
    DocxDropCap, DocxLineSpacing, DocxParagraphFrame, parse_shading_fill_and_pattern,
};
use crate::docx::style_props::parse_int_attr;
use crate::docx::styles::tabs::parse_tabs;
use crate::docx::styles::{
    DocxStyleDef, normalize_hex, parse_measure, parse_toggle, parse_toggle_attr,
    strip_prop_changes, strip_tag_block, twips_pt, w_attr,
};
use crate::docx::types::{DocxBorderEdge, DocxParagraphBorders};
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;

/// The sides a `w:pBdr` mentions; an inner `None` removes the side a style gave (#2770).
#[derive(Debug, Clone, Default)]
#[allow(clippy::option_option)]
pub struct BorderPatch {
    top: Option<Option<DocxBorderEdge>>,
    bottom: Option<Option<DocxBorderEdge>>,
    left: Option<Option<DocxBorderEdge>>,
    right: Option<Option<DocxBorderEdge>>,
    between: Option<Option<DocxBorderEdge>>,
}

impl BorderPatch {
    pub(crate) fn apply_over(&mut self, other: &Self) {
        for (own, new) in [
            (&mut self.top, &other.top),
            (&mut self.bottom, &other.bottom),
            (&mut self.left, &other.left),
            (&mut self.right, &other.right),
            (&mut self.between, &other.between),
        ] {
            if new.is_some() {
                own.clone_from(new);
            }
        }
    }

    pub(crate) fn resolve(self) -> Option<DocxParagraphBorders> {
        let out = DocxParagraphBorders {
            top: self.top.flatten(),
            bottom: self.bottom.flatten(),
            left: self.left.flatten(),
            right: self.right.flatten(),
            between: self.between.flatten(),
        };
        (out != DocxParagraphBorders::default()).then_some(out)
    }
}

/// One border line; the gap to the text is read by paragraphs alone (#2855).
pub(crate) fn parse_border_edge(blk: &str) -> Option<DocxBorderEdge> {
    let attrs = split_block(blk).0;
    let val = w_attr(attrs, "val")?.to_ascii_lowercase();
    if matches!(val.as_str(), "" | "none" | "nil") {
        return None;
    }
    let eighths = parse_measure(w_attr(attrs, "sz").unwrap_or("4"), 8.0).filter(|v| *v > 0.0);
    Some(DocxBorderEdge {
        style: (val != "single").then_some(val),
        color: w_attr(attrs, "color")
            .and_then(normalize_hex)
            .unwrap_or_else(|| "#111827".to_string()),
        size_pt: eighths.map_or(0.75, |v| (v / 8.0).max(0.5)),
        space_pt: None,
    })
}

fn paragraph_edge(blk: &str) -> Option<DocxBorderEdge> {
    let space_pt = w_attr(split_block(blk).0, "space")
        .and_then(|raw| raw.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v >= 0.0);
    parse_border_edge(blk).map(|edge| DocxBorderEdge { space_pt, ..edge })
}

fn parse_p_borders(ppr_body: &str) -> BorderPatch {
    let Some(bdr) = find_tag_blocks(ppr_body, "pBdr").into_iter().next() else {
        return BorderPatch::default();
    };
    let body = split_block(bdr).1;
    let side = |tags: &[&str]| {
        tags.iter()
            .find_map(|tag| find_tag_blocks(body, tag).into_iter().next())
            .map(paragraph_edge)
    };
    BorderPatch {
        top: side(&["top"]),
        bottom: side(&["bottom"]),
        left: side(&["left", "start"]),
        right: side(&["right", "end"]),
        between: side(&["between"]),
    }
}

/// `start` and `end` change sides in a right-to-left paragraph.
pub(crate) fn parse_align(value: &str, bidi: bool) -> Option<&'static str> {
    Some(match value.to_ascii_lowercase().as_str() {
        "center" => "center",
        "start" if bidi => "right",
        "end" if bidi => "left",
        "left" | "start" => "left",
        "right" | "end" => "right",
        "both" => "justify",
        "distribute" => "distribute",
        _ => return None,
    })
}

fn parse_line_spacing(attrs: &str) -> Option<DocxLineSpacing> {
    let line = parse_measure(w_attr(attrs, "line")?, 20.0).filter(|v| *v > 0.0)?;
    let rule = match w_attr(attrs, "lineRule") {
        Some(rule) if rule.eq_ignore_ascii_case("exact") => "exact",
        Some(rule) if rule.eq_ignore_ascii_case("atLeast") => "atLeast",
        _ => "auto",
    };
    Some(DocxLineSpacing { line, rule })
}

fn parse_drop_cap(attrs: &str) -> Option<DocxDropCap> {
    let kind = w_attr(attrs, "dropCap")?.to_ascii_lowercase();
    if kind != "drop" && kind != "margin" {
        return None;
    }
    let lines = w_attr(attrs, "lines").and_then(|v| v.trim().parse::<usize>().ok());
    Some(DocxDropCap {
        lines: lines.filter(|n| *n > 0).unwrap_or(3),
    })
}

/// A positioned frame. Without `w:w` the width is 0, for layout to size from the text (#2927).
fn parse_frame(attrs: &str) -> DocxParagraphFrame {
    let points = |key: &str| twips_pt(attrs, key);
    let one_of = |key: &str, names: &[&str]| {
        w_attr(attrs, key)
            .filter(|v| names.contains(v))
            .map(str::to_string)
    };
    DocxParagraphFrame {
        width: points("w").unwrap_or(0.0).max(0.0),
        height: points("h").unwrap_or(0.0).max(0.0),
        x: points("x").unwrap_or(0.0),
        y: points("y").unwrap_or(0.0),
        horizontal: one_of("hAnchor", &["page", "text"]).unwrap_or_else(|| "margin".into()),
        vertical: one_of("vAnchor", &["page", "margin"]).unwrap_or_else(|| "text".into()),
        horizontal_space: points("hSpace").unwrap_or(6.0).max(0.0),
        vertical_space: points("vSpace").unwrap_or(4.0).max(0.0),
        wrap: w_attr(attrs, "wrap") != Some("none"),
        x_align: one_of("xAlign", &["left", "center", "right", "inside", "outside"]),
        y_align: one_of("yAlign", &["top", "center", "bottom", "inside", "outside"]),
    }
}

fn parse_text_alignment(attrs: &str) -> Option<&'static str> {
    let value = w_attr(attrs, "val")?;
    ["top", "center", "bottom", "baseline", "auto"]
        .into_iter()
        .find(|name| *name == value)
}

pub(crate) fn parse_ppr_style(ppr_body_raw: &str) -> DocxStyleDef {
    let no_chg = strip_prop_changes(ppr_body_raw);
    let clean = strip_tag_block(&no_chg, "rPr");
    let ppr = clean.as_ref();
    let toggle = |tag: &str| parse_toggle(ppr, tag);
    let attrs = |tag: &str| {
        find_tag_blocks(ppr, tag)
            .into_iter()
            .next()
            .map(|b| split_block(b).0)
    };
    let bidi = toggle("bidi");
    let spacing = attrs("spacing").unwrap_or("");
    let ind = attrs("ind").unwrap_or("");
    let either = |a: &str, b: &str| parse_int_attr(ind, a).or_else(|| parse_int_attr(ind, b));
    let frame = attrs("framePr");
    let drop_cap = frame.and_then(parse_drop_cap);
    let (shading, pattern) = parse_shading_fill_and_pattern(ppr);
    let num_pr = find_tag_blocks(ppr, "numPr")
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1);
    let num_val = |tag: &str| {
        find_tag_blocks(num_pr, tag)
            .into_iter()
            .next()
            .and_then(|b| w_attr(split_block(b).0, "val"))
    };
    DocxStyleDef {
        align: attrs("jc")
            .and_then(|a| parse_align(w_attr(a, "val")?, bidi == Some(true)))
            .map(str::to_string),
        bidi,
        space_before: twips_pt(spacing, "before"),
        space_after: twips_pt(spacing, "after"),
        before_lines: parse_int_attr(spacing, "beforeLines"),
        after_lines: parse_int_attr(spacing, "afterLines"),
        before_autospacing: parse_toggle_attr(spacing, "beforeAutospacing"),
        after_autospacing: parse_toggle_attr(spacing, "afterAutospacing"),
        line_spacing: parse_line_spacing(spacing),
        indent_left: twips_pt(ind, "left").or_else(|| twips_pt(ind, "start")),
        indent_right: twips_pt(ind, "right").or_else(|| twips_pt(ind, "end")),
        first_line_indent: twips_pt(ind, "firstLine")
            .or_else(|| twips_pt(ind, "hanging").map(|h| -h)),
        indent_left_chars: either("leftChars", "startChars"),
        indent_right_chars: either("rightChars", "endChars"),
        first_line_chars: parse_int_attr(ind, "firstLineChars"),
        hanging_chars: parse_int_attr(ind, "hangingChars"),
        keep_next: toggle("keepNext"),
        keep_lines: toggle("keepLines"),
        contextual_spacing: toggle("contextualSpacing"),
        page_break_before: toggle("pageBreakBefore"),
        word_wrap: toggle("wordWrap"),
        widow_control: toggle("widowControl"),
        auto_space_de: toggle("autoSpaceDE"),
        auto_space_dn: toggle("autoSpaceDN"),
        suppress_line_numbers: toggle("suppressLineNumbers"),
        text_alignment: attrs("textAlignment").and_then(parse_text_alignment),
        frame: frame.filter(|_| drop_cap.is_none()).map(parse_frame),
        drop_cap,
        has_p_shading: attrs("shd").is_some(),
        p_shading: shading,
        p_shading_pattern: pattern,
        borders: parse_p_borders(ppr),
        tabs: parse_tabs(ppr),
        num_id: num_val("numId").map(str::to_string),
        ilvl: num_val("ilvl").and_then(|v| v.trim().parse().ok()),
        ..Default::default()
    }
}
