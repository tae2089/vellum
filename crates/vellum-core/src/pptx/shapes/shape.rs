//! `p:sp`: a text box with its shape, or a line as a connector (#667).

use crate::pptx::shapes::connector::parse_connector;
use crate::pptx::shapes::paint::{Paint, shape_props};
use crate::pptx::shapes::placeholder::{
    PhRef, inherited_box, inherited_edges, own_box, placeholder_paint, placeholder_ref,
};
use crate::pptx::shapes::{SlideWalkOut, Walk};
use crate::pptx::shapes_geom::{BoxPt, DEFAULT_BOX, GroupTransform, Turn, parse_turn};
use crate::pptx::text::parse_rich_paragraphs;
use crate::pptx::text::run::link;
use crate::pptx::text::xml::{attr, attrs, body, child};
use crate::pptx::text_props::parse_body_props;
use crate::pptx::types::{
    PptxConnector, PptxShapeLink, PptxSlideBackgroundFill, PptxSlideElement, PptxTextBox,
};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

/// The box a shape, picture or frame takes on the slide (#1025).
pub(super) fn resolve_box(walk: &Walk<'_>, shape: &str, group: &GroupTransform) -> BoxPt {
    if let Some(own) = own_box(shape) {
        return group.map(own);
    }
    placeholder_ref(shape)
        .and_then(|ph| inherited_box(walk.placeholders, &ph))
        .unwrap_or_else(|| group.map(DEFAULT_BOX))
}

fn turn_of(shape: &str) -> Turn {
    child(shape_props(shape), "xfrm").map_or_else(Turn::default, parse_turn)
}

/// The turn of a shape on the slide as the three model fields.
pub(super) fn turned(turn: Turn) -> (Option<f64>, Option<bool>, Option<bool>) {
    (
        Some(turn.rot).filter(|r| *r != 0.0),
        turn.flip_h.then_some(true),
        turn.flip_v.then_some(true),
    )
}

fn is_line(shape: &str) -> bool {
    child(shape_props(shape), "prstGeom")
        .and_then(|g| attr(g, "prst"))
        .is_some_and(|p| p == "line" || p == "lineInv")
}

fn line_has_stroke(shape: &str) -> bool {
    child(shape_props(shape), "ln").is_none_or(|ln| child(body(ln), "noFill").is_none())
}

pub(super) fn push_connector(
    walk: &Walk<'_>,
    shape: &str,
    group: &GroupTransform,
    out: &mut SlideWalkOut<'_>,
) {
    let place = resolve_box(walk, shape, group);
    let (rot, flip_h, flip_v) = turned(group.turn(turn_of(shape)));
    let connector = PptxConnector {
        x: place.x,
        y: place.y,
        width: place.w,
        height: place.h,
        rot,
        flip_h,
        flip_v,
        ..parse_connector(shape, walk.theme)
    };
    out.connectors.push(connector.clone());
    out.elements
        .push(PptxSlideElement::Connector(Box::new(connector)));
}

fn object_link(walk: &Walk<'_>, shape: &str) -> PptxShapeLink {
    let found = find_tag_blocks(shape, "cNvPr")
        .into_iter()
        .next()
        .map_or_else(Default::default, |c| link(body(c), walk.rels));
    PptxShapeLink {
        tooltip: found.tooltip,
        hyperlink: found.hyperlink,
        dest_slide_path: found.dest_slide_path,
        dest_slide_index: None,
    }
}

/// A shape as a text box; `text_only` for the label of a line.
fn text_box(
    walk: &Walk<'_>,
    shape: &str,
    group: &GroupTransform,
    group_fill: Option<&crate::pptx::shapes::paint::Fill>,
    text_only: bool,
    background: bool,
    out: &mut SlideWalkOut<'_>,
) -> Option<PptxTextBox> {
    let ph: Option<PhRef> = placeholder_ref(shape);
    let kind = ph
        .as_ref()
        .map(|p| p.kind.as_deref().unwrap_or("body").to_ascii_lowercase());
    let kind = kind.as_deref();
    let idx = ph.as_ref().and_then(|p| p.idx.as_deref());
    let mut paint = placeholder_paint(shape, walk.theme, walk.rels, walk.placeholders, group_fill);
    let font_color = paint.font_color.take();
    if text_only {
        paint = Paint::default();
    }
    let paragraphs = parse_rich_paragraphs(
        shape,
        walk.theme,
        kind,
        idx,
        walk.tx_styles,
        font_color.as_deref(),
        walk.rels,
        walk.slide_number,
    );
    for bullet in paragraphs
        .iter()
        .filter_map(|p| p.bullet_image_path.as_ref())
    {
        out.extra_media.push(bullet.to_ascii_lowercase());
    }
    let visible = paragraphs.iter().any(|p| !p.text.trim().is_empty());
    let link = object_link(walk, shape);
    if !visible
        && link.hyperlink.is_none()
        && link.dest_slide_path.is_none()
        && !background
        && paint.fill.is_empty()
        && paint.stroke.color.is_none()
        && paint.custom_geom.is_none()
    {
        return None;
    }
    if let Some(path) = &paint.fill.image_path {
        out.extra_media.push(path.to_ascii_lowercase());
    }
    let place = resolve_box(walk, shape, group);
    let (rot, flip_h, flip_v) = turned(group.turn(turn_of(shape)));
    let props = walk
        .tx_styles
        .placeholders
        .inherit_body(parse_body_props(shape), kind, idx);
    Some(PptxTextBox {
        x: place.x,
        y: place.y,
        width: place.w,
        height: place.h,
        paragraphs: if visible { paragraphs } else { Vec::new() },
        fill_color: paint.fill.color,
        fill_gradient: paint.fill.gradient,
        fill_pattern: paint.fill.pattern,
        fill_image_path: paint.fill.image_path,
        fill_image_tile: paint.fill.image_tile,
        stroke_color: paint.stroke.color,
        stroke_width: paint.stroke.width,
        stroke_gradient: paint.stroke.gradient,
        double_stroke: paint.stroke.double,
        stroke_geometry: paint.stroke.geometry,
        dash_style: paint.stroke.dash,
        shadow: paint.shadow,
        edge_effects: (!text_only)
            .then(|| inherited_edges(shape, walk.theme, walk.placeholders))
            .flatten(),
        // The slide's background is filled in once it is known.
        use_slide_background: background.then(PptxSlideBackgroundFill::default),
        shape_type: paint.shape_type,
        adjustments: paint.adjustments,
        custom_geom: paint.custom_geom,
        rot,
        flip_h,
        flip_v,
        link,
        insets: props.insets,
        anchor: props.anchor,
        vert: props.vert,
        num_col: props.num_col,
        no_wrap: props.no_wrap,
        font_scale: props.font_scale,
        body_text: props.body_text,
        is_title: matches!(kind, Some("title" | "ctrtitle")).then_some(true),
        ..PptxTextBox::default()
    })
}

/// `element` is the whole `p:sp`.
pub(super) fn walk_shape(
    walk: &Walk<'_>,
    element: &str,
    group: &GroupTransform,
    group_fill: Option<&crate::pptx::shapes::paint::Fill>,
    out: &mut SlideWalkOut<'_>,
) {
    let shape = body(element);
    let line = is_line(shape);
    if line && line_has_stroke(shape) {
        push_connector(walk, shape, group, out);
    }
    let background = !line && matches!(find_attr(attrs(element), "useBgFill"), Some("1" | "true"));
    if let Some(found) = text_box(walk, shape, group, group_fill, line, background, out) {
        out.boxes.push(found.clone());
        out.elements
            .push(PptxSlideElement::TextBox(Box::new(found)));
    }
}
