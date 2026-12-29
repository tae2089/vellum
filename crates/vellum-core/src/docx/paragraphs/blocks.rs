//! The blocks a paragraph makes: its text, page breaks and the drawings beside it (#2658, #3722).

use crate::docx::paragraphs::walk::{Segment, Walker};
use crate::docx::paragraphs::{DocxParaEnv, paragraph_parts};
use crate::docx::types::{DocxBlock, DocxPageBreak, DocxParagraph};

/// What a paragraph holds besides its own properties.
#[derive(Default)]
pub(super) struct Content {
    pub segments: Vec<Segment>,
    pub extras: Vec<(bool, DocxBlock)>,
    pub bookmarks: Vec<String>,
}

impl Content {
    pub fn from_walker(walker: Walker<'_, '_>) -> Self {
        Self {
            segments: walker.segments,
            extras: walker.extras,
            bookmarks: walker.bookmarks,
        }
    }
}

fn floats(block: &DocxBlock) -> bool {
    match block {
        DocxBlock::Image(image) => image.floating == Some(true) || image.anchor.is_some(),
        DocxBlock::Shape(shape) => shape.anchor.is_some(),
        DocxBlock::Chart(chart) => chart.anchor.is_some(),
        _ => false,
    }
}

/// The text after a page break does not start the paragraph again.
fn continued(meta: &DocxParagraph) -> DocxParagraph {
    DocxParagraph {
        heading_level: None,
        space_before: 0.0,
        first_line_indent: None,
        list_marker: None,
        list_marker_align: None,
        list_marker_style: None,
        list_marker_image: None,
        page_break_before: None,
        drop_cap: None,
        ..meta.clone()
    }
}

fn aligned(mut block: DocxBlock, align: &str) -> DocxBlock {
    if align != "left" {
        match &mut block {
            DocxBlock::Image(image) if image.floating != Some(true) => {
                image.align = Some(align.to_string());
            }
            DocxBlock::Chart(chart) => chart.align = Some(align.to_string()),
            _ => {}
        }
    }
    block
}

/// Every block of one `w:p`. Bookmarks no run could take are added to `pending`.
pub(crate) fn parse_paragraph_blocks(
    p_xml: &str,
    env: &mut DocxParaEnv<'_>,
    pending: &mut Vec<String>,
) -> Vec<DocxBlock> {
    let (meta, content) = paragraph_parts(p_xml, env, std::mem::take(pending));
    *pending = content.bookmarks;
    let in_flow = content.extras.iter().any(|(_, block)| !floats(block));
    // Blocks before and after the first page break.
    let mut text = [Vec::new(), Vec::new()];
    let mut break_at = None;
    let mut first = true;
    for segment in content.segments {
        let part = usize::from(break_at.is_some());
        match segment {
            Segment::Runs(runs) => {
                let base = if first {
                    meta.clone()
                } else {
                    continued(&meta)
                };
                first = false;
                text[part].push(DocxBlock::Paragraph(DocxParagraph { runs, ..base }));
            }
            Segment::PageBreak => {
                let block = DocxBlock::PageBreak(DocxPageBreak { kind: "pageBreak" });
                if break_at.is_none() {
                    break_at = Some(block);
                } else {
                    text[1].push(block);
                }
            }
        }
    }
    // Drawings that float leave the line of their paragraph in place.
    let empty_line = break_at.is_none() && !in_flow;
    if first && (empty_line || meta.list_marker.is_some()) {
        text[usize::from(break_at.is_some())].push(DocxBlock::Paragraph(meta.clone()));
    }
    let mut extras = [Vec::new(), Vec::new()];
    for (after, block) in content.extras {
        extras[usize::from(after)].push(aligned(block, &meta.align));
    }
    let mut out = Vec::new();
    for (extras, blocks) in extras.into_iter().zip(text) {
        let (before, after): (Vec<_>, Vec<_>) = extras.into_iter().partition(floats);
        out.extend(before);
        out.extend(blocks);
        out.extend(after);
        out.extend(break_at.take());
    }
    out
}
