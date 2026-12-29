//! What a placeholder takes from the layout and the master: box, paint and effects.

use std::collections::HashMap;
use std::rc::Rc;

use crate::pptx::shapes::effects::{effect_source, outer_shadow};
use crate::pptx::shapes::paint::{Paint, Rels, dash_style, line_width, shape_paint, shape_props};
use crate::pptx::shapes_geom::{BoxPt, read_box_from_xfrm};
use crate::pptx::text::xml::{attr, attrs, body, child, children};
use crate::pptx::theme::PptxThemeColors;
use crate::pptx::types::{PptxEdgeEffects, PptxShadow};
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

/// The first shape of one part that answers to a key.
#[derive(Debug, Clone)]
pub struct Slot {
    xml: Rc<str>,
    rels: Rc<Rels>,
    box_pt: Option<BoxPt>,
}

#[derive(Debug, Clone, Default)]
pub struct PlaceholderEntry {
    layout: Option<Slot>,
    master: Option<Slot>,
}

/// Placeholder shapes of the layout and the master by `idx` and by type.
pub type Placeholders = HashMap<String, PlaceholderEntry>;

#[derive(Debug, Clone)]
pub(crate) struct PhRef {
    pub kind: Option<String>,
    pub idx: Option<String>,
}

pub(crate) fn placeholder_ref(shape: &str) -> Option<PhRef> {
    let ph = find_tag_blocks(shape, "ph").into_iter().next()?;
    let idx = attr(ph, "idx").filter(|i| !i.is_empty());
    let kind = attr(ph, "type").or_else(|| idx.is_none().then(|| "body".to_string()));
    Some(PhRef { kind, idx })
}

/// The transform of a shape: `None` when it has neither offset nor extent.
pub(crate) fn own_box(shape: &str) -> Option<BoxPt> {
    let xfrm = child(shape_props(shape), "xfrm").or_else(|| child(shape, "xfrm"))?;
    read_box_from_xfrm(body(xfrm))
}

/// Adds the placeholder shapes of one part.
fn collect(part_xml: &str, rels: &Rels, master: bool, map: &mut Placeholders) {
    let rels = Rc::new(rels.clone());
    for sp in find_tag_blocks(part_xml, "sp") {
        let shape = body(sp);
        let Some(ph) = placeholder_ref(shape) else {
            continue;
        };
        let slot = Slot {
            xml: Rc::from(shape),
            rels: Rc::clone(&rels),
            box_pt: own_box(shape),
        };
        let keys = [
            ph.idx.map(|i| format!("idx:{i}")),
            ph.kind.map(|k| format!("type:{k}")),
        ];
        for key in keys.into_iter().flatten() {
            let entry = map.entry(key).or_default();
            let held = if master {
                &mut entry.master
            } else {
                &mut entry.layout
            };
            match held {
                Some(held) => held.box_pt = held.box_pt.or(slot.box_pt),
                None => *held = Some(slot.clone()),
            }
        }
    }
}

#[must_use]
pub(crate) fn collect_master(part_xml: &str, rels: &Rels) -> Placeholders {
    let mut map = Placeholders::new();
    collect(part_xml, rels, true, &mut map);
    map
}

/// The master's placeholders with the layout's own beside them.
#[must_use]
pub(crate) fn collect_layout(part_xml: &str, rels: &Rels, mut map: Placeholders) -> Placeholders {
    collect(part_xml, rels, false, &mut map);
    map
}

fn find<'a, T>(
    map: &'a Placeholders,
    ph: &PhRef,
    pick: impl Fn(&'a PlaceholderEntry) -> Option<T>,
) -> Option<T> {
    let alias = match ph.kind.as_deref() {
        Some("ctrTitle") => Some("type:title"),
        Some("subTitle") => Some("type:body"),
        _ => None,
    };
    [
        ph.idx.as_ref().map(|i| format!("idx:{i}")),
        ph.kind.as_ref().map(|k| format!("type:{k}")),
        alias.map(str::to_string),
    ]
    .into_iter()
    .flatten()
    .find_map(|key| map.get(&key).and_then(&pick))
}

pub(crate) fn inherited_box(map: &Placeholders, ph: &PhRef) -> Option<BoxPt> {
    find(map, ph, |e| e.layout.as_ref()?.box_pt)
        .or_else(|| find(map, ph, |e| e.master.as_ref()?.box_pt))
}

/// The layout's and the master's shape for a placeholder.
fn ancestors<'a>(map: &'a Placeholders, ph: &PhRef) -> [Option<&'a Slot>; 2] {
    let layout = find(map, ph, |e| e.layout.as_ref());
    let kind = ph
        .kind
        .clone()
        .or_else(|| placeholder_ref(&layout?.xml)?.kind);
    let master = find(
        map,
        &PhRef {
            kind,
            idx: ph.idx.clone(),
        },
        |e| e.master.as_ref(),
    );
    [layout, master]
}

fn states_fill(shape: &str) -> bool {
    let style = child(shape, "style").map_or("", body);
    child(style, "fillRef").is_some()
        || children(shape_props(shape)).iter().any(|(name, _)| {
            matches!(
                *name,
                "noFill" | "solidFill" | "gradFill" | "blipFill" | "pattFill" | "grpFill"
            )
        })
}

fn states_geometry(shape: &str) -> bool {
    let props = shape_props(shape);
    child(props, "prstGeom").is_some() || child(props, "custGeom").is_some()
}

/// Lays the outline of one level over what the levels above it gave.
fn merge_outline(out: &mut Paint, shape: &str, own: &Paint) {
    let style = child(shape, "style").map_or("", body);
    if child(style, "lnRef").is_some() {
        out.stroke = own.stroke.clone();
        return;
    }
    let Some(ln) = child(shape_props(shape), "ln") else {
        return;
    };
    if child(body(ln), "noFill").is_some() {
        out.stroke = crate::pptx::shapes::paint::Stroke::default();
        return;
    }
    let stroke = &mut out.stroke;
    if own.stroke.color.is_some() {
        stroke.color.clone_from(&own.stroke.color);
        stroke.gradient.clone_from(&own.stroke.gradient);
    }
    let width = line_width(ln);
    if width > 0.0 {
        stroke.width = Some(width.max(0.5));
    } else {
        stroke.width = stroke.width.or(own.stroke.width);
    }
    match dash_style(ln, true) {
        Some(crate::pptx::types::PptxDashStyle::Preset(v)) if v == "solid" => stroke.dash = None,
        Some(dash) => stroke.dash = Some(dash),
        None => {}
    }
    match find_attr(attrs(ln), "cmpd") {
        Some("dbl") => stroke.double = Some(true),
        Some(_) => stroke.double = None,
        None => {}
    }
    if let Some(geometry) = &own.stroke.geometry {
        let held = stroke.geometry.take().unwrap_or_default();
        stroke.geometry = Some(crate::pptx::paint_types::PptxStrokeGeometry {
            join: geometry.join.or(held.join),
            miter_limit: geometry.miter_limit.or(held.miter_limit),
            inward: geometry.inward.or(held.inward),
        });
    }
}

fn merge_shadow(
    held: Option<PptxShadow>,
    shape: &str,
    own: Option<&PptxShadow>,
    theme: &PptxThemeColors,
) -> Option<PptxShadow> {
    let props = shape_props(shape);
    if let Some(effects) = child(props, "effectLst").or_else(|| child(props, "effectDag")) {
        return outer_shadow(body(effects), theme);
    }
    let style = child(shape, "style").map_or("", body);
    if child(style, "effectRef").is_some() {
        own.cloned()
    } else {
        held
    }
}

/// The paint of a shape, inherited from its layout and master when it is a placeholder.
pub(crate) fn placeholder_paint(
    shape: &str,
    theme: &PptxThemeColors,
    rels: &Rels,
    map: &Placeholders,
    group: Option<&crate::pptx::shapes::paint::Fill>,
) -> Paint {
    let direct = shape_paint(shape, theme, rels, group);
    let Some(ph) = placeholder_ref(shape) else {
        return direct;
    };
    let [layout, master] = ancestors(map, &ph);
    if layout.is_none() && master.is_none() {
        return direct;
    }
    let paint = |slot: Option<&'_ Slot>| {
        slot.map(|s| (Rc::clone(&s.xml), shape_paint(&s.xml, theme, &s.rels, None)))
    };
    let levels: Vec<(Rc<str>, Paint)> = [paint(layout), paint(master)]
        .into_iter()
        .flatten()
        .collect();
    let mut nearest = std::iter::once((shape, &direct))
        .chain(levels.iter().map(|(xml, paint)| (xml.as_ref(), paint)));
    let fill = if states_fill(shape) {
        direct.fill.clone()
    } else {
        nearest
            .clone()
            .find(|(xml, _)| states_fill(xml))
            .map(|(_, paint)| paint.fill.clone())
            .or_else(|| levels.last().map(|l| l.1.fill.clone()))
            .unwrap_or_default()
    };
    let geometry = nearest.find(|(xml, _)| states_geometry(xml)).map_or_else(
        || levels.last().map_or(&direct, |l| &l.1),
        |(_, paint)| paint,
    );
    let mut out = Paint {
        fill,
        shape_type: geometry.shape_type.clone(),
        adjustments: geometry.adjustments.clone(),
        custom_geom: geometry.custom_geom.clone(),
        font_color: direct.font_color.clone(),
        ..Paint::default()
    };
    let farthest_first = levels
        .iter()
        .rev()
        .map(|(xml, paint)| (xml.as_ref(), paint))
        .chain(std::iter::once((shape, &direct)));
    for (xml, paint) in farthest_first {
        merge_outline(&mut out, xml, paint);
        out.shadow = merge_shadow(out.shadow.take(), xml, paint.shadow.as_ref(), theme);
    }
    out
}

/// Glow and soft edge: the nearest level that states an effect list decides.
pub(crate) fn inherited_edges(
    shape: &str,
    theme: &PptxThemeColors,
    map: &Placeholders,
) -> Option<PptxEdgeEffects> {
    let source = effect_source(shape, theme).or_else(|| {
        let ph = placeholder_ref(shape)?;
        ancestors(map, &ph)
            .into_iter()
            .flatten()
            .find_map(|slot| effect_source(&slot.xml, theme))
    })?;
    crate::pptx::shapes::effects::edge_effects(&source)
}
