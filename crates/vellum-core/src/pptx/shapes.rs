//! PPTX shape tree walker: shapes, groups, connectors, pictures and frames (#3883).

mod connector;
pub(crate) mod effects;
pub(crate) mod paint;
pub(crate) mod placeholder;
mod shape;

use std::collections::HashMap;

use crate::pptx::media::{PptxChartRef, PptxImage, parse_graphic_frame_chart, parse_pic};
pub use crate::pptx::shape_styles::{
    MasterTxStyles, TxStyleDef, collect_placeholder_anchors, parse_master_tx_styles,
};
pub use crate::pptx::shapes_geom::{BoxPt, GroupTransform};
use crate::pptx::shapes_geom::{
    DEFAULT_BOX, direct_child_blocks, is_pptx_node_hidden, parse_turn, read_box_from_xfrm,
    unwrap_alternate_content_body,
};
use crate::pptx::tables::{PptxTable, PptxTablePalette, parse_graphic_frame_table};
use crate::pptx::text::xml::{body, child};
use crate::pptx::theme::{PptxThemeColors, split_block};
use crate::pptx::types::{PptxConnector, PptxParseError, PptxSlideElement, PptxTextBox};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xlsx::zip::{ZipEntryMeta, ZipReadBudget};
use crate::xml_stream::find_attr;
use paint::{Fill, fill_of};
pub use placeholder::Placeholders;

fn bump_shape(shape_count: &mut usize, max_shapes: usize) -> Result<(), PptxParseError> {
    *shape_count += 1;
    if *shape_count > max_shapes {
        return Err(PptxParseError::document_open_failed(format!(
            "PPTX shape count ({shape_count}) exceeds safety limit ({max_shapes})."
        )));
    }
    Ok(())
}

#[derive(Debug)]
pub struct SlideWalkOut<'a> {
    pub boxes: &'a mut Vec<PptxTextBox>,
    pub connectors: &'a mut Vec<PptxConnector>,
    pub images: &'a mut Vec<PptxImage>,
    pub tables: &'a mut Vec<PptxTable>,
    pub charts: &'a mut Vec<PptxChartRef>,
    pub elements: &'a mut Vec<PptxSlideElement>,
    pub zip_bytes: &'a [u8],
    pub zip_entries: &'a [ZipEntryMeta],
    pub budget: &'a mut ZipReadBudget,
    pub extra_media: &'a mut Vec<String>,
}

/// What stays the same over one shape tree.
pub(crate) struct Walk<'a> {
    theme: &'a PptxThemeColors,
    placeholders: &'a Placeholders,
    tx_styles: &'a MasterTxStyles,
    rels: &'a HashMap<String, SheetRel>,
    table_styles: &'a HashMap<String, PptxTablePalette>,
    skip_placeholders: bool,
    slide_number: usize,
    max_shapes: usize,
}

#[allow(clippy::too_many_arguments, clippy::implicit_hasher)]
pub fn walk_shape_tree(
    sp_tree_body: &str,
    transform: GroupTransform,
    theme: &PptxThemeColors,
    placeholders: &Placeholders,
    tx_styles: &MasterTxStyles,
    rels: &HashMap<String, SheetRel>,
    table_styles: &HashMap<String, PptxTablePalette>,
    skip_placeholders: bool,
    slide_number: usize,
    shape_count: &mut usize,
    max_shapes: usize,
    out: &mut SlideWalkOut<'_>,
) -> Result<(), PptxParseError> {
    let walk = Walk {
        theme,
        placeholders,
        tx_styles,
        rels,
        table_styles,
        skip_placeholders,
        slide_number,
        max_shapes,
    };
    walk_nodes(&walk, sp_tree_body, &transform, None, shape_count, out)
}

fn walk_nodes(
    walk: &Walk<'_>,
    tree: &str,
    group: &GroupTransform,
    group_fill: Option<&Fill>,
    shape_count: &mut usize,
    out: &mut SlideWalkOut<'_>,
) -> Result<(), PptxParseError> {
    for (kind, element) in direct_child_blocks(tree) {
        if kind == "AlternateContent" {
            let unwrapped = unwrap_alternate_content_body(element);
            walk_nodes(walk, unwrapped, group, group_fill, shape_count, out)?;
            continue;
        }
        let inner = split_block(element).1;
        if is_pptx_node_hidden(inner)
            || (kind == "sp"
                && walk.skip_placeholders
                && placeholder::placeholder_ref(inner).is_some())
        {
            continue;
        }
        match kind {
            "pic" => walk_picture(walk, inner, group, out),
            "graphicFrame" => walk_frame(walk, inner, group, out)?,
            "grpSp" => {
                bump_shape(shape_count, walk.max_shapes)?;
                walk_group(walk, inner, group, group_fill, shape_count, out)?;
            }
            "cxnSp" => {
                bump_shape(shape_count, walk.max_shapes)?;
                shape::push_connector(walk, inner, group, out);
            }
            _ => {
                bump_shape(shape_count, walk.max_shapes)?;
                shape::walk_shape(walk, element, group, group_fill, out);
            }
        }
    }
    Ok(())
}

/// The fill the members of a group may take with `a:grpFill` (#1676).
fn group_paint(
    walk: &Walk<'_>,
    props: &str,
    inner: &GroupTransform,
    parent: Option<&Fill>,
) -> Option<Fill> {
    if child(props, "noFill").is_some() {
        return None;
    }
    let own = (child(props, "grpFill").is_none())
        .then(|| fill_of(props, walk.theme, Some(walk.rels)))
        .flatten();
    own.map(|mut fill| {
        if let Some(gradient) = &mut fill.gradient {
            let (rot, flip_h, flip_v) = (inner.rot, inner.flip_h, inner.flip_v);
            gradient.frame = Some(crate::pptx::types::PptxGradientFrame {
                x: inner.x,
                y: inner.y,
                width: inner.w,
                height: inner.h,
                rot: Some(rot),
                flip_h: Some(flip_h),
                flip_v: Some(flip_v),
            });
        }
        fill
    })
    .or_else(|| parent.cloned())
}

fn walk_group(
    walk: &Walk<'_>,
    group_body: &str,
    group: &GroupTransform,
    group_fill: Option<&Fill>,
    shape_count: &mut usize,
    out: &mut SlideWalkOut<'_>,
) -> Result<(), PptxParseError> {
    let props = child(group_body, "grpSpPr").map_or("", body);
    let inner =
        child(props, "xfrm").map_or(*group, |xfrm| group.compose(body(xfrm), parse_turn(xfrm)));
    let fill = group_paint(walk, props, &inner, group_fill);
    walk_nodes(walk, group_body, &inner, fill.as_ref(), shape_count, out)
}

fn push_image(img: PptxImage, out: &mut SlideWalkOut<'_>) {
    out.images.push(img.clone());
    out.elements.push(PptxSlideElement::Image(Box::new(img)));
}

fn walk_picture(
    walk: &Walk<'_>,
    picture: &str,
    group: &GroupTransform,
    out: &mut SlideWalkOut<'_>,
) {
    let Some((_, mut img)) = parse_pic(picture, walk.theme, walk.rels) else {
        return;
    };
    let place = shape::resolve_box(walk, picture, group);
    let turn = child(paint::shape_props(picture), "xfrm").map_or_else(Default::default, parse_turn);
    (img.x, img.y, img.width, img.height) = (place.x, place.y, place.w, place.h);
    (img.rot, img.flip_h, img.flip_v) = shape::turned(group.turn(turn));
    paint_picture(walk, picture, &mut img);
    push_image(img, out);
}

/// The geometry, fill, outline and edge effects of a picture's own shape.
fn paint_picture(walk: &Walk<'_>, picture: &str, img: &mut PptxImage) {
    let own = paint::shape_paint(picture, walk.theme, walk.rels, None);
    img.shape_type = own.shape_type;
    img.adjustments = own.adjustments;
    img.fill_color = own.fill.color;
    img.fill_gradient = own.fill.gradient;
    img.fill_pattern = own.fill.pattern;
    img.stroke_width = own.stroke.color.as_ref().and(own.stroke.width);
    img.stroke_color = own.stroke.color;
    img.stroke_gradient = own.stroke.gradient;
    img.double_stroke = own.stroke.double;
    img.stroke_geometry = own.stroke.geometry;
    img.dash_style = own.stroke.dash;
    img.edge_effects = placeholder::inherited_edges(picture, walk.theme, walk.placeholders);
}

/// A table, a chart, or the picture that stands in for an embedded object.
fn walk_frame(
    walk: &Walk<'_>,
    frame: &str,
    group: &GroupTransform,
    out: &mut SlideWalkOut<'_>,
) -> Result<(), PptxParseError> {
    if let Some((raw, mut table)) =
        parse_graphic_frame_table(frame, walk.theme, walk.table_styles, walk.rels)
    {
        let b = group.map(raw);
        (table.x, table.y, table.width, table.height) = (b.x, b.y, b.w, b.h);
        out.tables.push(table.clone());
        out.elements.push(PptxSlideElement::Table(Box::new(table)));
    } else if let Some((raw, mut chart)) = parse_graphic_frame_chart(
        frame,
        walk.rels,
        out.zip_bytes,
        out.zip_entries,
        out.budget,
        out.extra_media,
    )? {
        let b = group.map(raw);
        (chart.x, chart.y, chart.width, chart.height) = (b.x, b.y, b.w, b.h);
        out.charts.push(chart.clone());
        out.elements.push(PptxSlideElement::Chart(chart));
    } else if !find_tag_blocks(frame, "oleObj").is_empty()
        && let Some(blip) = find_tag_blocks(frame, "blip").into_iter().next()
        && let Some(rid) = find_attr(split_block(blip).0, "r:embed")
        && let Some(rel) = walk.rels.get(rid).filter(|r| !r.is_external)
    {
        let raw = find_tag_blocks(frame, "xfrm")
            .into_iter()
            .next()
            .and_then(|x| read_box_from_xfrm(split_block(x).1))
            .unwrap_or(DEFAULT_BOX);
        let b = group.map(raw);
        push_image(
            PptxImage {
                x: b.x,
                y: b.y,
                width: b.w,
                height: b.h,
                media_path: rel.target.clone(),
                ..PptxImage::default()
            },
            out,
        );
    }
    Ok(())
}
