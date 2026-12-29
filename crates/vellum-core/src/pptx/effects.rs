//! Effects of shapes the renderers cannot paint (#2449, #3739), and shapes painted like the slide.

use crate::pptx::slide_types::PptxSlide;
use crate::pptx::theme::split_block;
use crate::pptx::types::{PptxSlideBackgroundFill, PptxSlideElement, PptxTextBox};
use crate::xlsx::drawing_anchor::{find_tag_blocks, tags};
use crate::xml_stream::find_attr;

pub(crate) const UNSUPPORTED_EFFECTS_WARNING: &str =
    "Some PPTX shape effects such as shadows, glow, reflection or soft edges are not displayed.";

fn is_line_shape(shape: &str) -> bool {
    let preset = tags(shape).find(|(_, tag)| tag.name == "a:prstGeom");
    preset
        .and_then(|(_, tag)| find_attr(tag.attrs, "prst"))
        .is_some_and(|name| matches!(name, "line" | "lineInv"))
}

fn holds(xml: &str, names: &[&str]) -> bool {
    tags(xml).any(|(_, tag)| names.contains(&tag.name))
}

/// The effects a shape or a picture states for itself, where glow and soft edges are painted.
fn own_effects(shape: &str) -> Option<&str> {
    let props = *find_tag_blocks(shape, "spPr").first()?;
    let mut depth = 0usize;
    for (start, tag) in tags(split_block(props).1) {
        if tag.closing {
            depth = depth.saturating_sub(1);
            continue;
        }
        if depth == 0 && tag.name == "a:effectLst" {
            return find_tag_blocks(&split_block(props).1[start..], "effectLst")
                .first()
                .copied();
        }
        depth += usize::from(!tag.self_closing);
    }
    None
}

pub(crate) fn has_unsupported_effects(xml: &str) -> bool {
    const NEVER: [&str; 3] = ["a:outerShdw", "a:innerShdw", "a:reflection"];
    const EDGES: [&str; 2] = ["a:glow", "a:softEdge"];
    if !xml.contains("<a:effectLst") {
        return false;
    }
    let lists = find_tag_blocks(xml, "effectLst");
    if lists.iter().any(|list| holds(list, &NEVER)) {
        return true;
    }
    if !holds(xml, &EDGES) {
        return false;
    }
    let mut painted = Vec::new();
    for name in ["sp", "pic"] {
        for shape in find_tag_blocks(xml, name) {
            if name == "pic" || !is_line_shape(shape) {
                painted.extend(own_effects(shape).map(str::as_ptr));
            }
        }
    }
    lists
        .iter()
        .any(|list| holds(list, &EDGES) && !painted.contains(&list.as_ptr()))
}

/// Gives shapes with `useBgFill` the background of the slide they are on (#2576).
pub(crate) fn fill_with_background(slide: &mut PptxSlide, width: f64, height: f64) {
    let fill = PptxSlideBackgroundFill {
        width,
        height,
        color: slide.background_color.clone().unwrap_or_default(),
        gradient: slide.background_gradient.clone(),
        image_path: slide.background_image_path.clone(),
        image_tile: slide.background_image_tile.clone(),
    };
    let set = |shape: &mut PptxTextBox| {
        if let Some(own) = &mut shape.use_slide_background {
            own.clone_from(&fill);
        }
    };
    slide.text_boxes.iter_mut().for_each(set);
    for element in slide.elements.iter_mut().flatten() {
        if let PptxSlideElement::TextBox(shape) = element {
            set(shape);
        }
    }
}
