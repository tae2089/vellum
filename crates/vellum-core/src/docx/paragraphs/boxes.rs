//! Text boxes that hold a table but paint nothing: their content goes on in the body (#2596, #3546).

use std::borrow::Cow;

use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::DOCX_MAX_RUNS;
use crate::docx::shape_groups::DocxGroupItem;
use crate::docx::shapes::{DocxShapeBlock, parse_drawing_shapes};
use crate::docx::styles::ParsedStyles;
use crate::xlsx::drawing_anchor::{find_tag_blocks, tags};

use super::walk::element_end;

/// Approximate usable page body height (~10 in in EMUs = 9,144,000) above which a floating
/// text box cannot fit its table on a single page (#2596, #3546, #4054).
const MAX_BOX_BODY_EMU: i64 = 9_144_000;
const MAX_DEPTH: usize = 8;

const VISIBLE: [&str; 14] = [
    "w:t",
    "w:subDoc",
    "w:object",
    "w:drawing",
    "w:pict",
    "w:sym",
    "w:br",
    "w:tab",
    "w:hyperlink",
    "m:oMath",
    "w:footnoteReference",
    "w:endnoteReference",
    // A section ends with its paragraph, whatever that holds.
    "w:sectPr",
    "w:ruby",
];

/// A shape, or a member of a group, that shows a fill or a line.
fn paints(shape: &DocxShapeBlock) -> bool {
    let gradient = shape.style.as_ref().is_some_and(|s| s.gradient.is_some());
    let mut members = shape.members.iter().flatten();
    gradient
        || shape.fill.is_some()
        || shape.stroke.is_some()
        || members.any(|member| match &member.shape {
            DocxGroupItem::Shape(shape) => paints(shape),
            DocxGroupItem::Image(_) => false,
        })
}

fn extent_cy_emu(drawing: &str) -> Option<i64> {
    find_tag_blocks(drawing, "extent")
        .into_iter()
        .next()
        .and_then(|blk| {
            crate::xml_stream::find_attr(crate::pptx::theme::split_block(blk).0, "cy")
                .and_then(|s| s.parse::<i64>().ok())
        })
}

/// A floating box has a place of its own for its table, and a painted one is seen as a box.
fn stays(drawing: &str, styles: &ParsedStyles) -> bool {
    if !drawing.contains("wsp") {
        return false;
    }
    let has_anchor =
        tags(drawing).any(|(_, t)| !t.closing && crate::xml_stream::local_name(t.name) == "anchor");
    if has_anchor && extent_cy_emu(drawing).is_none_or(|cy| cy <= MAX_BOX_BODY_EMU) {
        return true;
    }
    let shapes = parse_drawing_shapes(
        drawing,
        styles,
        &mut DocxNumbering::default(),
        &std::collections::HashMap::new(),
        &mut 0,
        DOCX_MAX_RUNS,
    );
    shapes.iter().any(paints)
}

/// Moves the content of such boxes behind the paragraph they are in.
pub(crate) fn open_table_boxes<'a>(body: &'a str, styles: &ParsedStyles) -> Cow<'a, str> {
    open(body, styles, 0)
}

fn open<'a>(body: &'a str, styles: &ParsedStyles, depth: usize) -> Cow<'a, str> {
    if depth > MAX_DEPTH || !body.contains("<w:txbxContent") {
        return Cow::Borrowed(body);
    }
    let mut out = String::new();
    let mut copied = 0;
    let mut at = 0;
    while let Some((rel, tag)) = tags(&body[at..]).next() {
        let start = at + rel;
        at += tag.end;
        if tag.closing || tag.self_closing || !matches!(tag.name, "w:p" | "w:tbl") {
            continue;
        }
        at = element_end(body, start, tag.name);
        if tag.name == "w:tbl" {
            continue;
        }
        if let Some((outer, inner)) = split_paragraph(&body[start..at], styles) {
            out.push_str(&body[copied..start]);
            let shown = tags(&outer).any(|(_, tag)| VISIBLE.contains(&tag.name));
            if shown {
                out.push_str(&outer);
            }
            for content in inner {
                out.push_str(&open(content, styles, depth + 1));
            }
            copied = at;
        }
    }
    if copied == 0 {
        return Cow::Borrowed(body);
    }
    out.push_str(&body[copied..]);
    Cow::Owned(out)
}

/// The paragraph without the boxes, and what they hold.
fn split_paragraph<'a>(xml: &'a str, styles: &ParsedStyles) -> Option<(String, Vec<&'a str>)> {
    let mut outer = String::new();
    let mut inner = Vec::new();
    let mut copied = 0;
    let mut at = 0;
    while let Some((rel, tag)) = tags(&xml[at..]).next() {
        let start = at + rel;
        at += tag.end;
        if tag.closing || tag.self_closing || !matches!(tag.name, "w:drawing" | "w:pict") {
            continue;
        }
        at = element_end(xml, start, tag.name);
        let drawing = &xml[start..at];
        let boxes = find_tag_blocks(drawing, "txbxContent");
        let with_table = boxes
            .into_iter()
            .filter(|b| b.contains("<w:tbl>") || b.contains("<w:tbl "));
        let contents: Vec<&str> = with_table
            .map(|b| crate::pptx::theme::split_block(b).1)
            .collect();
        if contents.is_empty() || stays(drawing, styles) {
            continue;
        }
        outer.push_str(&xml[copied..start]);
        inner.extend(contents);
        copied = at;
    }
    if inner.is_empty() {
        return None;
    }
    outer.push_str(&xml[copied..]);
    Some((outer, inner))
}
