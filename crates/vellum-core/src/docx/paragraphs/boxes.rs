//! Text boxes that hold a table but paint nothing: their content goes on in the body (#2596, #3546).

use std::borrow::Cow;

use crate::docx::numbering::DocxNumbering;
use crate::docx::paragraphs::DOCX_MAX_RUNS;
use crate::docx::sections::settings::section_page_geometry;
use crate::docx::shape_groups::DocxGroupItem;
use crate::docx::shapes::{DocxShapeBlock, parse_drawing_shapes};
use crate::docx::styles::ParsedStyles;
use crate::xlsx::drawing_anchor::{find_tag_blocks, tags};
use crate::xml_tag_scan::direct_xml_children;

use super::drawing::EMU_PER_PT;
use super::walk::element_end;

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

fn extent_height_pt(drawing: &str) -> Option<f64> {
    find_tag_blocks(drawing, "extent")
        .into_iter()
        .next()
        .and_then(|blk| {
            let raw = crate::xml_stream::find_attr(crate::pptx::theme::split_block(blk).0, "cy")?;
            let emu = raw.parse::<f64>().ok()?;
            emu.is_finite().then_some(emu / EMU_PER_PT)
        })
}

/// A floating box has a place of its own for its table, and a painted one is seen as a box.
fn stays(drawing: &str, styles: &ParsedStyles, body_height_pt: f64) -> bool {
    if !drawing.contains("wsp") {
        return false;
    }
    let has_anchor =
        tags(drawing).any(|(_, t)| !t.closing && crate::xml_stream::local_name(t.name) == "anchor");
    if has_anchor && extent_height_pt(drawing).is_none_or(|height| height <= body_height_pt) {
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
    if !body.contains("<w:txbxContent") {
        return Cow::Borrowed(body);
    }
    // Each sectPr describes the section that ends at its enclosing paragraph or at the body end.
    let sections = direct_xml_children(body)
        .into_iter()
        .filter_map(|(_, kind, block)| {
            let sect = match kind {
                "p" => paragraph_sect_pr(block)?,
                "sectPr" => block,
                _ => return None,
            };
            let end = block.as_ptr().addr() - body.as_ptr().addr() + block.len();
            Some((end, sect))
        })
        .chain(std::iter::once((body.len(), "")));

    let mut out = String::new();
    let mut start = 0;
    let mut copied = 0;
    for (end, sect) in sections {
        let page = section_page_geometry(sect);
        let height = (page.height_pt - page.margin_top - page.margin_bottom).max(0.0);
        if let Cow::Owned(rewritten) = open(&body[start..end], styles, 0, height) {
            out.push_str(&body[copied..start]);
            out.push_str(&rewritten);
            copied = end;
        }
        start = end;
    }
    if copied == 0 {
        return Cow::Borrowed(body);
    }
    out.push_str(&body[copied..]);
    Cow::Owned(out)
}

fn paragraph_sect_pr(paragraph: &str) -> Option<&str> {
    let properties = direct_xml_children(crate::pptx::theme::split_block(paragraph).1)
        .into_iter()
        .find(|(_, kind, _)| *kind == "pPr")?
        .2;
    direct_xml_children(crate::pptx::theme::split_block(properties).1)
        .into_iter()
        .find(|(_, kind, _)| *kind == "sectPr")
        .map(|(_, _, sect)| sect)
}

fn open<'a>(body: &'a str, styles: &ParsedStyles, depth: usize, height: f64) -> Cow<'a, str> {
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
        if let Some((mut outer, inner)) = split_paragraph(&body[start..at], styles, height) {
            out.push_str(&body[copied..start]);
            // A table opened out of the ending paragraph still belongs to that section.
            let closing_section = if depth == 0 {
                paragraph_sect_pr(&outer).map(|sect| {
                    let start = sect.as_ptr().addr() - outer.as_ptr().addr();
                    (start..start + sect.len(), sect.to_owned())
                })
            } else {
                None
            };
            if let Some((range, _)) = &closing_section {
                outer.replace_range(range.clone(), "");
            }
            let shown = tags(&outer).any(|(_, tag)| VISIBLE.contains(&tag.name));
            if shown {
                out.push_str(&outer);
            }
            for content in inner {
                out.push_str(&open(content, styles, depth + 1, height));
            }
            if let Some((_, sect)) = closing_section {
                out.push_str("<w:p><w:pPr>");
                out.push_str(&sect);
                out.push_str("</w:pPr></w:p>");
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
fn split_paragraph<'a>(
    xml: &'a str,
    styles: &ParsedStyles,
    height: f64,
) -> Option<(String, Vec<&'a str>)> {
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
        if contents.is_empty() || stays(drawing, styles, height) {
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
