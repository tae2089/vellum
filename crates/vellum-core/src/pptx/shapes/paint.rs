//! Fill and outline of a shape, a connector or a picture (#1456, #1676).

use std::collections::HashMap;

use crate::pptx::paint_types::{PptxAdjustments, PptxStrokeGeometry};
use crate::pptx::shapes::effects::{Format, StyleRefs, style_refs};
use crate::pptx::shapes_geom::parse_custom_geom;
use crate::pptx::slide_types::PptxPictureTile;
use crate::pptx::text::xml::{attr, attrs, body, child, children};
use crate::pptx::theme::color::percent;
use crate::pptx::theme::{
    PptxThemeColors, parse_gradient_fill, parse_pattern_fill, parse_picture_tile,
    resolve_drawing_color,
};
use crate::pptx::types::{
    PptxCustomGeom, PptxDashStyle, PptxGradientFill, PptxPatternFill, PptxShadow,
};
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

pub(crate) type Rels = HashMap<String, SheetRel>;

#[derive(Debug, Clone, Default)]
pub(crate) struct Fill {
    pub color: Option<String>,
    pub gradient: Option<PptxGradientFill>,
    pub pattern: Option<PptxPatternFill>,
    pub image_path: Option<String>,
    pub image_tile: Option<PptxPictureTile>,
}

impl Fill {
    pub(crate) fn is_empty(&self) -> bool {
        self.color.is_none()
            && self.gradient.is_none()
            && self.pattern.is_none()
            && self.image_path.is_none()
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Stroke {
    pub color: Option<String>,
    pub width: Option<f64>,
    pub gradient: Option<PptxGradientFill>,
    pub double: Option<bool>,
    pub geometry: Option<PptxStrokeGeometry>,
    pub dash: Option<PptxDashStyle>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Paint {
    pub fill: Fill,
    pub stroke: Stroke,
    pub shadow: Option<PptxShadow>,
    pub shape_type: Option<String>,
    pub adjustments: Option<PptxAdjustments>,
    pub custom_geom: Option<PptxCustomGeom>,
    pub font_color: Option<String>,
}

/// The body of the `spPr` of a shape or a picture.
pub(crate) fn shape_props(shape: &str) -> &str {
    child(shape, "spPr").map_or("", body)
}

fn no_fill(xml: &str) -> bool {
    child(xml, "noFill").is_some()
}

/// The `a:solidFill` colour of `xml`, unless it says there is none.
pub(crate) fn solid_color(xml: &str, theme: &PptxThemeColors) -> Option<String> {
    if no_fill(xml) {
        return None;
    }
    resolve_drawing_color(body(child(xml, "solidFill")?), theme)
}

/// The fill the children of `xml` state, if any.
pub(crate) fn fill_of(xml: &str, theme: &PptxThemeColors, rels: Option<&Rels>) -> Option<Fill> {
    let gradient = child(xml, "gradFill").and_then(|g| parse_gradient_fill(g, theme));
    let blip_fill = child(xml, "blipFill");
    let image_path = blip_fill.and_then(|fill| {
        let id = attr(child(body(fill), "blip")?, "r:embed")?;
        let rel = rels?.get(&id).filter(|r| !r.is_external)?;
        Some(rel.target.clone())
    });
    let image_tile = blip_fill
        .filter(|_| image_path.is_some())
        .and_then(parse_picture_tile);
    let pattern = child(xml, "pattFill").and_then(|p| parse_pattern_fill(p, theme));
    let color = solid_color(xml, theme)
        .or_else(|| gradient.as_ref()?.stops.first().map(|s| s.color.clone()))
        .or_else(|| pattern.as_ref().map(|p| p.0.clone()));
    let fill = Fill {
        color,
        gradient,
        pattern: pattern.map(|p| p.1),
        image_path,
        image_tile,
    };
    (!fill.is_empty()).then_some(fill)
}

fn shape_fill(
    props: &str,
    theme: &PptxThemeColors,
    rels: &Rels,
    styles: &StyleRefs,
    group: Option<&Fill>,
) -> Fill {
    if no_fill(props) {
        return Fill::default();
    }
    if child(props, "grpFill").is_some()
        && let Some(group) = group
    {
        return group.clone();
    }
    if let Some(own) = fill_of(props, theme, Some(rels)) {
        return own;
    }
    if let Some(Format { xml, theme }) = &styles.fill_format {
        let inherited = fill_of(xml, theme, None);
        if inherited.is_some() || no_fill(xml) {
            return inherited.unwrap_or_default();
        }
    }
    Fill {
        color: styles.fill_color.clone(),
        ..Fill::default()
    }
}

fn ratio(raw: Option<&str>) -> Option<f64> {
    let token = raw?.trim();
    let number = token.strip_suffix('%').unwrap_or(token);
    let plain = number
        .bytes()
        .all(|b| b.is_ascii_digit() || b == b'.' || b == b'+');
    percent(Some(token)).filter(|_| plain)
}

/// A preset dash, or the dash and gap pairs of `a:custDash` in line widths.
pub(crate) fn dash_style(ln: &str, keep_solid: bool) -> Option<PptxDashStyle> {
    let inner = body(ln);
    if let Some(preset) = child(inner, "prstDash") {
        return attr(preset, "val")
            .filter(|v| !v.is_empty() && (keep_solid || v != "solid"))
            .map(PptxDashStyle::Preset);
    }
    let mut lengths = Vec::new();
    for (name, stop) in children(body(child(inner, "custDash")?)) {
        if name == "ds" {
            lengths.push(ratio(find_attr(attrs(stop), "d"))?);
            lengths.push(ratio(find_attr(attrs(stop), "sp"))?);
        }
    }
    lengths
        .iter()
        .any(|v| *v > 0.0)
        .then_some(PptxDashStyle::Lengths(lengths))
}

fn geometry(ln: &str) -> Option<PptxStrokeGeometry> {
    let joint = ["round", "bevel", "miter"]
        .into_iter()
        .find_map(|name| child(body(ln), name).map(|tag| (name, tag)));
    let inward = find_attr(attrs(ln), "algn") == Some("in");
    if joint.is_none() && !inward {
        return None;
    }
    let miter_limit = joint
        .filter(|(name, _)| *name == "miter")
        .and_then(|(_, tag)| percent(find_attr(attrs(tag), "lim")))
        .filter(|limit| *limit > 0.0);
    Some(PptxStrokeGeometry {
        join: joint.map(|(name, _)| name),
        miter_limit,
        inward: inward.then_some(true),
    })
}

/// The width of an `a:ln` in points; zero when it states none.
pub(crate) fn line_width(ln: &str) -> f64 {
    find_attr(attrs(ln), "w")
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map_or(0.0, |v| v / 12_700.0)
}

/// The outline an `a:ln` element gives, over a fallback colour and width.
fn stroke(
    ln: Option<&str>,
    theme: &PptxThemeColors,
    fallback: Option<&String>,
    inherited_width: f64,
) -> Stroke {
    let none = ln.is_some_and(|ln| no_fill(body(ln)));
    let gradient = ln
        .filter(|_| !none)
        .and_then(|ln| child(body(ln), "gradFill"))
        .and_then(|g| parse_gradient_fill(g, theme));
    let color = gradient
        .as_ref()
        .and_then(|g| g.stops.first().map(|s| s.color.clone()))
        .or_else(|| ln.and_then(|ln| solid_color(body(ln), theme)))
        .or_else(|| fallback.filter(|_| !none).cloned());
    let width = ln.map_or(0.0, line_width);
    Stroke {
        width: color.as_ref().map(|_| {
            if width > 0.0 {
                width.max(0.5)
            } else {
                inherited_width
            }
        }),
        color,
        gradient,
        double: (ln.and_then(|ln| find_attr(attrs(ln), "cmpd")) == Some("dbl")).then_some(true),
        geometry: ln.and_then(geometry),
        dash: ln.and_then(|ln| dash_style(ln, false)),
    }
}

/// The shape's own outline over the one its line style reference names.
fn shape_stroke(ln: Option<&str>, theme: &PptxThemeColors, refs: &StyleRefs) -> Stroke {
    let Some(format) = &refs.line_format else {
        return stroke(ln, theme, refs.stroke_color.as_ref(), 1.0);
    };
    let style_line = child(&format.xml, "ln");
    let inherited = stroke(style_line, &format.theme, refs.stroke_color.as_ref(), 1.0);
    let Some(ln) = ln else {
        return inherited;
    };
    if no_fill(body(ln)) {
        return Stroke::default();
    }
    let direct = stroke(
        Some(ln),
        theme,
        inherited.color.as_ref(),
        inherited.width.unwrap_or(1.0),
    );
    let solid = child(body(ln), "solidFill").is_some();
    let dash_stated = child(body(ln), "prstDash").is_some();
    Stroke {
        color: direct.color.or(inherited.color),
        width: direct.width.or(inherited.width),
        gradient: direct.gradient.or(inherited.gradient.filter(|_| !solid)),
        double: direct.double.or(inherited.double),
        geometry: direct.geometry.or(inherited.geometry),
        dash: direct.dash.or(inherited.dash.filter(|_| !dash_stated)),
    }
}

/// `adj`, `adj1` and `adj2` of a preset shape, as fractions.
fn adjustments(preset: &str) -> Option<PptxAdjustments> {
    let mut out = PptxAdjustments::new();
    for (name, guide) in children(body(child(body(preset), "avLst")?)) {
        let Some(key) = attr(guide, "name").filter(|_| name == "gd") else {
            continue;
        };
        if !matches!(key.as_str(), "adj" | "adj1" | "adj2") {
            continue;
        }
        let value = attr(guide, "fmla")
            .and_then(|f| f.trim().strip_prefix("val ")?.trim().parse::<i64>().ok());
        if let Some(value) = value {
            #[allow(clippy::cast_precision_loss)]
            out.insert(key, (value as f64 / 100_000.0).max(0.0));
        }
    }
    (!out.is_empty()).then_some(out)
}

/// Everything a `p:sp` or `p:pic` paints itself with, without placeholder ancestors.
pub(crate) fn shape_paint(
    shape: &str,
    theme: &PptxThemeColors,
    rels: &Rels,
    group: Option<&Fill>,
) -> Paint {
    let props = shape_props(shape);
    let custom_geom = parse_custom_geom(props);
    let preset = child(props, "prstGeom");
    let shape_type = if custom_geom.is_some() {
        Some("custom".to_string())
    } else {
        preset.and_then(|p| attr(p, "prst"))
    };
    let styles = style_refs(shape, theme);
    let shadow = child(props, "effectLst")
        .or_else(|| child(props, "effectDag"))
        .map_or_else(
            || styles.shadow.clone(),
            |effects| crate::pptx::shapes::effects::outer_shadow(body(effects), theme),
        );
    Paint {
        fill: shape_fill(props, theme, rels, &styles, group),
        stroke: shape_stroke(child(props, "ln"), theme, &styles),
        shape_type,
        adjustments: preset.and_then(adjustments),
        custom_geom,
        shadow,
        font_color: styles.font_color,
    }
}
